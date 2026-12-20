#!/usr/bin/env python3
"""
AI Web Browser Service with Playwright + Patchright integration.
Stealth web browser that appears normal to websites while providing AI-friendly automation.
"""

import sys
import os
import asyncio
import json
import re
import random
import threading
from http.server import HTTPServer, BaseHTTPRequestHandler
from pathlib import Path
from typing import Dict, List, Optional, Any

# Add parent directory to path for song_bridge
sys.path.insert(0, str(Path(__file__).parent))

from song_bridge import SongBridge

from playwright.async_api import async_playwright
from fake_useragent import UserAgent

# Native window integration
try:
    from native_window import AIBrowserWindow, create_window, QT_VERSION
    NATIVE_WINDOW_AVAILABLE = QT_VERSION > 0
except ImportError:
    NATIVE_WINDOW_AVAILABLE = False
    AIBrowserWindow = None
    create_window = None


class _MirrorHandler(BaseHTTPRequestHandler):
    """Tiny HTTP handler that serves the last captured page snapshot for the Song BrowserView."""

    def do_GET(self):
        try:
            svc = _MirrorHandler._service
            if not svc:
                self.send_response(503)
                self.send_header("Content-Type", "text/plain")
                self.end_headers()
                self.wfile.write(b"Mirror service not ready")
                return

            title = svc._last_page_title or "Mirror"
            current_url = svc._last_page_url or ""
            raw_html = (
                svc._last_page_html
                or "<html><body><h1>Default Page</h1><p>No content captured yet</p></body></html>"
            )

            # Strip outer <html>, <head>, and <body> tags so we serve a body fragment.
            # Playwright's outerHTML includes the full document — we only want the body content
            # since our wrapper already provides <html>/<head>/<body>.
            import re
            body_content = raw_html
            m = re.search(r"<body[^>]*>(.*)</body>", raw_html, re.DOTALL | re.IGNORECASE)
            if m:
                body_content = m.group(1)

            # If this is a poll request (AJAX refresh), return only the body content
            is_poll = self.headers.get("X-Mirror-Poll") == "1"
            if is_poll:
                # Content-only mode: serve just the raw body content for the poller
                body = body_content[:500000] if len(body_content) > 500000 else body_content
            else:
                # Full page mode: serve wrapper HTML with URL bar + content
                # Build the URL bar (shown at the top of the mirror page)
                url_bar_html = ""
                display_url = current_url or svc._last_page_url or ""
                if display_url:
                    url_bar_html = (
                        '<div id="_urlbar" style="'
                        'display:flex;align-items:center;gap:8px;padding:10px 14px;'
                        'background:#2d2d2d;color:#e0e0e0;font-family:-apple-system,BlinkMacSystemFont,sans-serif;'
                        'font-size:13px;border-bottom:1px solid #444;min-height:22px;'
                        '">'
                        '<span style="color:#8ab4f8;font-weight:600;white-space:nowrap;">🔗</span>'
                        '<span style="'
                        'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;'
                        'color:#8ab4f8;text-decoration:none;'
                        f'">{title or "Loading..."}</span>'
                        '<span style="color:#666;">—</span>'
                        '<span style="'
                        'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;'
                        'color:#aaa;'
                        f'">{display_url}</span>'
                        '</div>'
                    )

                body = (
                    '<!DOCTYPE html><html><head><meta charset="utf-8">'
                    '<meta name="viewport" content="width=device-width,initial-scale=1">'
                    f"<title>{title}</title>"
                    "<style>"
                    "html,body{margin:0;padding:0;height:100%;background:#fff;overflow:auto}"
                    "#_mirror_content{padding:0;margin:0;height:100%;overflow:auto}"
                    "</style>"
                    "</head><body>"
                    + url_bar_html +
                    '<div id="_mirror_content">'
                    f"{body_content[:500000] if len(body_content) > 500000 else body_content}"
                    "</div>"
                    '<script>'
                    '  var _mirrorLoading = false;'
                    '  function _mirrorPoll(){'
                    '    if(_mirrorLoading) return;'
                    '    _mirrorLoading = true;'
                    '    fetch(window.location.href,{headers:{"X-Mirror-Poll":"1"}})'
                    '      .then(function(r){return r.text()})'
                    '      .then(function(html){'
                    '        document.getElementById("_mirror_content").innerHTML = html;'
                    '      })'
                    '      .catch(function(){})'
                    '      .finally(function(){ _mirrorLoading = false; });'
                    '  }'
                    '  setInterval(_mirrorPoll, 2000);'
                    "</script>"
                    "</body></html>"
                )

            self.protocol_version = "HTTP/1.1"
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Connection", "close")
            self.end_headers()
            self.wfile.write(body.encode("utf-8"))
        except Exception as e:
            print(f"ERROR in mirror handler: {e}")
            import traceback
            traceback.print_exc()
            try:
                self.send_response(500)
                self.send_header("Content-Type", "text/plain")
                self.end_headers()
                self.wfile.write(b"Internal server error")
            except:
                pass

    def do_POST(self):
        svc = _MirrorHandler._service
        if self.path == "/__nav" and svc:
            length = int(self.headers.get("Content-Length", 0))
            body = self.rfile.read(length).decode("utf-8", errors="replace")
            params = {}
            for part in body.split("&"):
                kv = part.split("=", 1)
                params[kv[0]] = kv[1] if len(kv) > 1 else ""
            action = params.get("action", "")
            target_url = params.get("url", "")
            if not target_url and "text" in params:
                raw = params["text"]
                # Try to extract https?:// URL from surrounding text
                url_match = re.search(r"https?://\S+", raw)
                target_url = url_match.group(0) if url_match else ""
            if action == "goto" and target_url:
                if not target_url.startswith(("http://", "https://")):
                    target_url = "https://" + target_url
                svc._run_async(svc.goto(target_url))
            elif action == "click" and target_url:
                if not target_url.startswith(("http://", "https://")):
                    target_url = "https://" + target_url
                svc._run_async(svc.goto(target_url))
            self.send_response(200)
            self.end_headers()
            return
        self.send_response(404)
        self.end_headers()

    def log_message(self, format, *args):
        pass  # Silence server logs


_MirrorHandler._service = None  # class-level back-reference, set by start()


class WebBrowserService:
    """AI-friendly stealth web browser service."""

    def __init__(self):
        self.browser = None
        self.context = None
        self.page = None
        self.playwright = None
        self.stealth_enabled = True
        self.user_agents = self._get_realistic_user_agents()
        self.current_ua = None
        self.cookies_dir = Path.home() / ".web_browser_cookies"
        self.cookies_dir.mkdir(exist_ok=True)
        self.screenshots_dir = Path.home() / ".web_browser_screenshots"
        self.screenshots_dir.mkdir(exist_ok=True)
        # Use SONG_BRIDGE_PORT from environment (set by Song tool manager), fallback to 7335
        self.bridge_port = int(os.environ.get("SONG_BRIDGE_PORT", 7335))
        self.bridge = None
        self._loop = None  # Event loop for async operations
        self._loop_thread = None  # Thread running the event loop
        self._mirror_server_port = 7334  # Local HTML mirror server port
        self._mirror_server = None
        self._last_page_html = ""
        self._last_page_url = ""
        self._last_page_title = ""
        # Native window support
        self.native_window = None
        self.qt_app = None

    def _get_realistic_user_agents(self) -> List[str]:
        """Get realistic user agent strings."""
        ua = UserAgent()
        browsers = [
            ua.chrome,
            ua.firefox,
            ua.safari,
            ua.edge,
            ua.opera,
        ]

        # Add some random variations
        realistic_uas = []
        for browser in browsers:
            # Add different OS versions
            realistic_uas.append(browser)
            if "Windows" in browser:
                realistic_uas.append(
                    browser.replace("Windows NT 10.0", "Windows NT 11.0")
                )
            elif "Macintosh" in browser:
                realistic_uas.append(
                    browser.replace(
                        "Macintosh; Intel Mac OS X 10_15_7",
                        "Macintosh; Intel Mac OS X 10_15_8",
                    )
                )

        return realistic_uas

    async def start_browser(
        self, headless: bool = True, browser: str = "chromium"
    ) -> bool:
        """Start the browser with stealth settings."""
        try:
            self.playwright = await async_playwright().start()

            # Launch browser with stealth options
            launch_options = {
                "headless": headless,
                "args": [
                    "--disable-blink-features=AutomationControlled",
                    "--no-sandbox",
                    "--disable-setuid-sandbox",
                    "--disable-dev-shm-usage",
                    "--disable-accelerated-2d-canvas",
                    "--no-first-run",
                    "--no-default-browser-check",
                    "--disable-background-timer-throttling",
                    "--disable-backgrounding-occlusion",
                    "--disable-renderer-backgrounding",
                    "--disable-features=TranslateUI",
                    "--disable-ipc-flooding-protection",
                    "--enable-features=UseSkiaRenderer,UseOzonePlatform",
                ],
            }

            self.browser = await self.playwright[browser].launch(**launch_options)
            self.context = await self.browser.new_context(
                user_agent=self._get_random_user_agent(),
                viewport={"width": 1920, "height": 1080},
                locale="en-US",
            )

            self.page = await self.context.new_page()

            # Set stealth mode
            if self.stealth_enabled:
                await self.page.add_init_script("""
                    // Remove webdriver detection
                    Object.defineProperty(navigator, 'webdriver', {
                        get: () => undefined,
                    });
                    
                    // Remove automation detection
                    Object.defineProperty(navigator, 'plugins', {
                        get: () => [1, 2, 3, 4, 5],
                    });
                    
                    // Override permissions
                    Object.defineProperty(navigator, 'permissions', {
                        get: () => ({
                            notifications: 'granted',
                            geolocation: 'granted',
                            microphone: 'granted',
                            camera: 'granted'
                        }),
                    });
                """)

            print(f"🌐 Web Browser started (headless={headless}, browser={browser})")
            return True

        except Exception as e:
            print(f"❌ Failed to start browser: {e}")
            return False

    def _get_random_user_agent(self) -> str:
        """Get a random realistic user agent."""
        return random.choice(self.user_agents)

    async def goto(self, url: str) -> Dict[str, Any]:
        """Navigate to a URL. Auto-starts the browser if it is not already running."""
        try:
            if not self.page:
                started = await self.start_browser()
                if not started:
                    return {
                        "success": False,
                        "error": "Browser not started and auto-start failed. Check that playwright/patchright is installed.",
                    }

            response = await self.page.goto(url, wait_until="domcontentloaded")

            # Mirror the page to the local HTML server so the Song BrowserView can display it
            html_snapshot = ""
            title_snapshot = url
            try:
                html_snapshot = await self.page.evaluate(
                    "() => document.documentElement.outerHTML"
                )
                title_snapshot = await self.page.title()
                self._update_page_cache(html_snapshot, url, title_snapshot)
                # Sync to native window
                self.sync_to_native_window(html_snapshot, url, title_snapshot)
                self.update_ai_status("Ready", f"Loaded: {title_snapshot}")
            except Exception:
                pass  # mirror failure is non-fatal

            return {
                "success": True,
                "url": self.page.url,
                "title": await self.page.title(),
                "status": response.status if response else None,
            }
        except Exception as e:
            self.update_ai_status("Error", str(e))
            return {"success": False, "error": str(e)}

    async def get_page_text(self) -> str:
        """Extract all text from the current page."""
        try:
            if not self.page:
                return ""

            return await self.page.evaluate("() => document.body.innerText")
        except Exception as e:
            return f"Error getting text: {e}"

    async def get_title(self) -> str:
        """Get the current page title."""
        try:
            if not self.page:
                return ""

            return await self.page.title()
        except Exception as e:
            return f"Error getting title: {e}"

    async def get_current_url(self) -> str:
        """Get the current URL."""
        try:
            if not self.page:
                return ""

            return self.page.url
        except Exception as e:
            return f"Error getting URL: {e}"

    async def click(self, selector: str, timeout: int = 5000) -> Dict[str, Any]:
        """Click an element."""
        try:
            if not self.page:
                return {"success": False, "error": "Browser not started"}

            await self.page.click(selector, timeout=timeout)
            return {"success": True, "selector": selector}
        except Exception as e:
            return {"success": False, "error": str(e), "selector": selector}

    async def type(
        self, selector: str, text: str, clear: bool = True, timeout: int = 5000
    ) -> Dict[str, Any]:
        """Type text into an input field."""
        try:
            if not self.page:
                return {"success": False, "error": "Browser not started"}

            if clear:
                await self.page.fill(selector, "", timeout=timeout)

            await self.page.type(selector, text, timeout=timeout)
            return {"success": True, "selector": selector, "text": text}
        except Exception as e:
            return {"success": False, "error": str(e), "selector": selector}

    async def scroll(
        self, direction: str = "down", amount: int = 500
    ) -> Dict[str, Any]:
        """Scroll the page."""
        try:
            if not self.page:
                return {"success": False, "error": "Browser not started"}

            if direction == "down":
                await self.page.mouse.wheel(0, amount)
            elif direction == "up":
                await self.page.mouse.wheel(0, -amount)
            elif direction == "left":
                await self.page.mouse.wheel(-amount, 0)
            elif direction == "right":
                await self.page.mouse.wheel(amount, 0)

            return {"success": True, "direction": direction, "amount": amount}
        except Exception as e:
            return {"success": False, "error": str(e)}

    async def wait_for(self, selector: str, timeout: int = 10000) -> Dict[str, Any]:
        """Wait for an element to appear."""
        try:
            if not self.page:
                return {"success": False, "error": "Browser not started"}

            await self.page.wait_for_selector(selector, timeout=timeout)
            return {"success": True, "selector": selector, "timeout": timeout}
        except Exception as e:
            return {"success": False, "error": str(e), "selector": selector}

    async def screenshot(self, filename: Optional[str] = None) -> Dict[str, Any]:
        """Take a screenshot."""
        try:
            if not self.page:
                return {"success": False, "error": "Browser not started"}

            if not filename:
                filename = f"screenshot_{int(asyncio.get_event_loop().time())}.png"

            filepath = self.screenshots_dir / filename
            await self.page.screenshot(path=str(filepath))

            return {"success": True, "filename": filename, "path": str(filepath)}
        except Exception as e:
            return {"success": False, "error": str(e)}

    async def get_links(self) -> List[Dict[str, str]]:
        """Extract all links from the page."""
        try:
            if not self.page:
                return []

            links = await self.page.evaluate("""
                () => {
                    const links = Array.from(document.querySelectorAll('a'));
                    return links.map(link => ({
                        text: link.innerText,
                        href: link.href,
                        title: link.title || ''
                    }));
                }
            """)

            return links
        except Exception as e:
            return [{"error": f"Error getting links: {e}"}]

    async def get_forms(self) -> List[Dict[str, Any]]:
        """Extract all forms from the page."""
        try:
            if not self.page:
                return []

            forms = await self.page.evaluate("""
                () => {
                    const forms = Array.from(document.querySelectorAll('form'));
                    return forms.map(form => {
                        const inputs = Array.from(form.querySelectorAll('input, textarea, select'));
                        return {
                            action: form.action,
                            method: form.method,
                            inputs: inputs.map(input => ({
                                name: input.name,
                                type: input.type,
                                value: input.value,
                                placeholder: input.placeholder
                            }))
                        };
                    });
                }
            """)

            return forms
        except Exception as e:
            return [{"error": f"Error getting forms: {e}"}]

    async def get_images(self) -> List[Dict[str, str]]:
        """Extract all images from the page."""
        try:
            if not self.page:
                return []

            images = await self.page.evaluate("""
                () => {
                    const imgs = Array.from(document.querySelectorAll('img'));
                    return imgs.map(img => ({
                        src: img.src,
                        alt: img.alt || '',
                        title: img.title || ''
                    }));
                }
            """)

            return images
        except Exception as e:
            return [{"error": f"Error getting images: {e}"}]

    async def set_user_agent(self, user_agent: str) -> Dict[str, Any]:
        """Set a specific user agent."""
        try:
            if not self.context:
                return {"success": False, "error": "No browser context"}

            await self.context.set_extra_http_headers({"User-Agent": user_agent})
            self.current_ua = user_agent

            return {"success": True, "user_agent": user_agent}
        except Exception as e:
            return {"success": False, "error": str(e)}

    async def rotate_fingerprint(self) -> Dict[str, Any]:
        """Rotate browser fingerprint."""
        try:
            new_ua = self._get_random_user_agent()
            result = await self.set_user_agent(new_ua)

            # Also rotate viewport size
            viewports = [
                {"width": 1920, "height": 1080},
                {"width": 1366, "height": 768},
                {"width": 1440, "height": 900},
                {"width": 1536, "height": 864},
            ]
            viewport = random.choice(viewports)
            await self.page.set_viewport_size(**viewport)

            result["viewport"] = viewport
            return result
        except Exception as e:
            return {"success": False, "error": str(e)}

    async def clear_cookies(self) -> Dict[str, Any]:
        """Clear all cookies."""
        try:
            if not self.context:
                return {"success": False, "error": "No browser context"}

            await self.context.clear_cookies()
            return {"success": True}
        except Exception as e:
            return {"success": False, "error": str(e)}

    async def set_viewport(self, width: int, height: int) -> Dict[str, Any]:
        """Set viewport size."""
        try:
            if not self.page:
                return {"success": False, "error": "No page"}

            await self.page.set_viewport_size(width, height)
            return {"success": True, "width": width, "height": height}
        except Exception as e:
            return {"success": False, "error": str(e)}

    async def back(self) -> Dict[str, Any]:
        """Go back in history."""
        try:
            if not self.page:
                return {"success": False, "error": "No page"}

            await self.page.go_back()
            return {"success": True}
        except Exception as e:
            return {"success": False, "error": str(e)}

    async def forward(self) -> Dict[str, Any]:
        """Go forward in history."""
        try:
            if not self.page:
                return {"success": False, "error": "No page"}

            await self.page.go_forward()
            return {"success": True}
        except Exception as e:
            return {"success": False, "error": str(e)}

    async def refresh(self) -> Dict[str, Any]:
        """Refresh the current page."""
        try:
            if not self.page:
                return {"success": False, "error": "No page"}

            await self.page.reload()
            return {"success": True}
        except Exception as e:
            return {"success": False, "error": str(e)}

    async def close(self) -> Dict[str, Any]:
        """Close the browser."""
        try:
            if self.page:
                await self.page.close()
            if self.context:
                await self.context.close()
            if self.browser:
                await self.browser.close()
            if self.playwright:
                await self.playwright.stop()

            self.page = None
            self.context = None
            self.browser = None
            self.playwright = None

            return {"success": True}
        except Exception as e:
            return {"success": False, "error": str(e)}

    def get_status(self) -> Dict[str, Any]:
        """Get current browser status."""
        return {
            "browser": self.browser is not None,
            "context": self.context is not None,
            "page": self.page is not None,
            "stealth_enabled": self.stealth_enabled,
            "current_user_agent": self.current_ua,
            "cookies_dir": str(self.cookies_dir),
            "screenshots_dir": str(self.screenshots_dir),
            "native_window": self.native_window is not None,
        }

    # ── Native Window Integration ───────────────────────────────────────────

    def start_native_window(self) -> bool:
        """Start the native Qt browser window."""
        if not NATIVE_WINDOW_AVAILABLE:
            print("Qt WebEngine not available, using HTTP mirror only")
            return False
            
        try:
            # Import here to avoid issues if Qt is not available
            from PyQt6.QtWidgets import QApplication
            
            self.qt_app = QApplication.instance()
            if not self.qt_app:
                self.qt_app = QApplication(sys.argv)
                
            self.native_window = create_window(self.bridge_port)
            
            if self.native_window:
                print("🖥️  Native browser window started")
                return True
            return False
            
        except Exception as e:
            print(f"❌ Failed to start native window: {e}")
            import traceback
            traceback.print_exc()
            return False
            
    def sync_to_native_window(self, html: str, url: str, title: str):
        """Sync Playwright content to native window."""
        if self.native_window:
            try:
                self.native_window.sync_content(html, url, title)
            except Exception as e:
                print(f"Native sync error: {e}")
                
    def update_ai_status(self, status: str, message: str = ""):
        """Update AI status in native window."""
        if self.native_window:
            try:
                self.native_window.set_ai_status(status, message)
            except:
                pass

    # ── Page Mirror Server ──────────────────────────────────────────────────

    def _update_page_cache(self, html: str = "", url: str = "", title: str = ""):
        """Store the latest page snapshot for the mirror server to serve."""
        if html:
            self._last_page_html = html
        if url:
            self._last_page_url = url
        if title:
            self._last_page_title = title

    def start_mirror_server(self) -> bool:
        """Start the local HTML mirror server on _mirror_server_port in a daemon thread."""
        if self._mirror_server:
            return True  # already running

        try:
            handler_cls = _MirrorHandler
            # Wire the service into the handler class
            _MirrorHandler._service = self
            server = HTTPServer(("127.0.0.1", self._mirror_server_port), handler_cls)
            t = threading.Thread(target=server.serve_forever, daemon=True)
            t.start()
            self._mirror_server = server
            print(
                f"🪞 Mirror server running at http://127.0.0.1:{self._mirror_server_port}"
            )
            return True
        except Exception as e:
            print(f"❌ Mirror server failed: {e}")
            return False

    def stop_mirror_server(self):
        """Stop the mirror HTTP server if running."""
        if self._mirror_server:
            try:
                self._mirror_server.shutdown()
            except Exception:
                pass
            self._mirror_server = None
            print("🪞 Mirror server stopped")

    # ── SongBridge Integration ───────────────────────────────────────────

    def _start_event_loop_thread(self):
        """Start a dedicated thread with an event loop for async operations."""
        import asyncio
        import threading

        def run_loop():
            """Run the event loop forever."""
            self._loop = asyncio.new_event_loop()
            asyncio.set_event_loop(self._loop)
            self._loop.run_forever()

        self._loop_thread = threading.Thread(target=run_loop, daemon=True)
        self._loop_thread.start()
        print("🔄 Event loop thread started")

    def _run_in_loop(self, coro, timeout=60):
        """Run a coroutine in the dedicated event loop thread."""
        import asyncio

        if self._loop is None or not self._loop.is_running():
            raise RuntimeError("Event loop not running")

        # Submit the coroutine to the loop and wait for result
        future = asyncio.run_coroutine_threadsafe(coro, self._loop)
        return future.result(timeout=timeout)

    def setup_bridge(self) -> bool:
        """Initialize and start the SongBridge for web browser."""
        try:
            # Start dedicated event loop thread for async operations
            self._start_event_loop_thread()

            # NOTE: Native Qt window DISABLED to avoid threading conflicts
            # The Qt window requires all access from the main thread, but Playwright
            # and the bridge run in separate threads. This causes QObject threading
            # errors. Use the mirror server instead for viewing pages.
            # self.start_native_window()  # DISABLED

            # Create bridge namespace with browser functions
            bridge_namespace = self._create_bridge_namespace()

            # Initialize bridge WITHOUT Qt timer
            # Playwright runs on its own event loop. The bridge namespace functions
            # use _run_async() to route to Playwright's event loop.
            self.bridge = SongBridge(
                namespace=bridge_namespace,
                port=self.bridge_port,
                host="127.0.0.1",
            )

            # Start the bridge
            self.bridge.start()

            # Create and save context manifest
            manifest = self._create_context_manifest()
            self.bridge.save_context(manifest)

            # Start the HTML mirror server for the Song BrowserView
            self.start_mirror_server()

            # Now start the browser in the background
            # Once it's ready, mark the bridge as ready for commands
            def _start_browser_and_mark_ready():
                try:
                    result = self._run_async(self.start_browser(headless=False))
                    if result:
                        # Browser is ready — mark the bridge as ready for commands
                        self.bridge.mark_ready()
                        print("🌐 Browser ready — bridge marked ready for commands")
                except Exception as e:
                    print(f"❌ Failed to start browser: {e}")

            import threading
            t = threading.Thread(target=_start_browser_and_mark_ready, daemon=True)
            t.start()

            print(f"🌐 Web Browser Bridge listening on 127.0.0.1:{self.bridge_port}")
            return True

        except Exception as e:
            print(f"❌ Failed to setup web browser bridge: {e}")
            import traceback

            traceback.print_exc()
            return False

    def _create_bridge_namespace(self) -> Dict[str, Any]:
        """Create the bridge namespace with browser functions."""

        # Create sync wrappers for async methods
        def sync_goto(url: str) -> Dict[str, Any]:
            return self._run_async(self.goto(url))

        def sync_get_page_text() -> str:
            return self._run_async(self.get_page_text())

        def sync_get_title() -> str:
            return self._run_async(self.get_title())

        def sync_get_current_url() -> str:
            return self._run_async(self.get_current_url())

        def sync_click(selector: str, timeout: int = 5000) -> Dict[str, Any]:
            return self._run_async(self.click(selector, timeout))

        def sync_type(
            selector: str, text: str, clear: bool = True, timeout: int = 5000
        ) -> Dict[str, Any]:
            return self._run_async(self.type(selector, text, clear, timeout))

        def sync_scroll(direction: str = "down", amount: int = 500) -> Dict[str, Any]:
            return self._run_async(self.scroll(direction, amount))

        def sync_wait_for(selector: str, timeout: int = 10000) -> Dict[str, Any]:
            return self._run_async(self.wait_for(selector, timeout))

        def sync_screenshot(filename: Optional[str] = None) -> Dict[str, Any]:
            return self._run_async(self.screenshot(filename))

        def sync_get_links() -> List[Dict[str, str]]:
            return self._run_async(self.get_links())

        def sync_get_forms() -> List[Dict[str, Any]]:
            return self._run_async(self.get_forms())

        def sync_get_images() -> List[Dict[str, str]]:
            return self._run_async(self.get_images())

        def sync_set_user_agent(user_agent: str) -> Dict[str, Any]:
            return self._run_async(self.set_user_agent(user_agent))

        def sync_rotate_fingerprint() -> Dict[str, Any]:
            return self._run_async(self.rotate_fingerprint())

        def sync_clear_cookies() -> Dict[str, Any]:
            return self._run_async(self.clear_cookies())

        def sync_set_viewport(width: int, height: int) -> Dict[str, Any]:
            return self._run_async(self.set_viewport(width, height))

        def sync_back() -> Dict[str, Any]:
            return self._run_async(self.back())

        def sync_forward() -> Dict[str, Any]:
            return self._run_async(self.forward())

        def sync_refresh() -> Dict[str, Any]:
            return self._run_async(self.refresh())

        def sync_close() -> Dict[str, Any]:
            return self._run_async(self.close())

        def sync_start_browser(
            headless: bool = True, browser: str = "chromium"
        ) -> bool:
            return self._run_async(self.start_browser(headless, browser))

        # AI-friendly helper functions
        def sync_check_browser_ready() -> Dict[str, Any]:
            """Check if browser is ready to use. Returns helpful diagnostics."""
            import shutil

            result = {
                "ready": False,
                "playwright_installed": False,
                "browsers_installed": False,
                "errors": [],
                "fix_commands": [],
            }

            # Check if playwright module is available
            try:
                import playwright

                result["playwright_installed"] = True
            except ImportError:
                result["errors"].append("Playwright Python module not installed")
                result["fix_commands"].append("python -m pip install playwright fake-useragent")
                return result

            # Check if browser binaries exist
            try:
                from playwright.sync_api import sync_playwright

                with sync_playwright() as p:
                    try:
                        # Try to launch browser to verify binaries
                        browser = p.chromium.launch(headless=True)
                        browser.close()
                        result["browsers_installed"] = True
                        result["ready"] = True
                    except Exception as e:
                        err_str = str(e)
                        if (
                            "Executable doesn't exist" in err_str
                            or "chrome-headless-shell" in err_str
                        ):
                            result["errors"].append(
                                "Playwright browsers not installed (or version mismatch). "
                                "The browser binary must match the Playwright version in THIS "
                                "environment — use the same Python that runs this tool."
                            )
                            result["fix_commands"].append(
                                "python -m playwright install chromium"
                            )
                        else:
                            result["errors"].append(f"Browser launch error: {err_str}")
            except Exception as e:
                result["errors"].append(f"Playwright check failed: {e}")

            return result

        def sync_simple_browse(url: str) -> str:
            """Simplest possible browsing: goto URL and return text content."""
            result = self._run_async(self.goto(url))
            if not result.get("success"):
                error = result.get("error", "Unknown error")
                if "Browser not started" in error:
                    ready = sync_check_browser_ready()
                    if not ready["ready"]:
                        return (
                            f"ERROR: Browser not ready.\nDiagnostics: {ready}\n\nTo fix:\n"
                            + "\n".join(ready.get("fix_commands", []))
                        )
                return f"ERROR: {error}"

            text = self._run_async(self.get_page_text())
            title = self._run_async(self.get_title())
            return f"Title: {title}\n\nContent:\n{text[:5000]}"  # Limit to 5k chars

        def sync_help() -> str:
            """Get help on how to use the browser."""
            return """
🌐 AI Web Browser - Quick Reference

EASIEST COMMANDS:
  simple_browse("https://example.com")  → Returns page title + text
  check_browser_ready()                 → Check if browser is working

BASIC NAVIGATION:
  goto(url)           → Navigate to URL (auto-starts browser)
  back()              → Go back
  forward()           → Go forward  
  refresh()           → Reload page

CONTENT EXTRACTION:
  get_page_text()     → Get all text from page
  get_title()         → Get page title
  get_current_url()   → Get current URL
  get_links()         → Get all links as list
  screenshot()        → Take screenshot (returns path)

INTERACTION:
  click("#button-id") → Click an element
  type("#input-id", "text") → Type into input
  scroll("down", 500) → Scroll page

STEALTH:
  rotate_fingerprint() → Change browser fingerprint
  clear_cookies()      → Clear cookies

Always use simple_browse() for quick tasks!
"""

        ns = {
            # Application info
            "get_app_info": self.get_app_info,
            "get_service_status": self.get_service_status,
            # AI-friendly helpers
            "check_browser_ready": sync_check_browser_ready,
            "simple_browse": sync_simple_browse,
            "help": sync_help,
            # Browser control (sync wrappers)
            "goto": sync_goto,
            "get_page_text": sync_get_page_text,
            "get_title": sync_get_title,
            "get_current_url": sync_get_current_url,
            "click": sync_click,
            "type": sync_type,
            "scroll": sync_scroll,
            "wait_for": sync_wait_for,
            "screenshot": sync_screenshot,
            "get_links": sync_get_links,
            "get_forms": sync_get_forms,
            "get_images": sync_get_images,
            "set_user_agent": sync_set_user_agent,
            "rotate_fingerprint": sync_rotate_fingerprint,
            "clear_cookies": sync_clear_cookies,
            "set_viewport": sync_set_viewport,
            "back": sync_back,
            "forward": sync_forward,
            "refresh": sync_refresh,
            "close": sync_close,
            "start_browser": sync_start_browser,
            # Page mirror — serves rendered page HTML via local HTTP (for Song BrowserView)
            "get_mirror_url": lambda: f"http://127.0.0.1:{self._mirror_server_port}",
            "get_page_mirror": lambda: self._last_page_html,
            # References
            "browser_service": self,
            "bridge": self.bridge,
        }
        return ns

    def _run_async(self, coro, timeout=60):
        """Run an async coroutine and return the result using the dedicated event loop."""
        return self._run_in_loop(coro, timeout=timeout)

    def _create_context_manifest(self) -> Dict[str, Any]:
        """Create comprehensive context manifest for web browser."""
        return {
            "application": "AI Web Browser",
            "version": "1.1.0",
            "description": "Stealth Playwright browser with native Qt window for SONG integration. Supports navigation, interaction, content extraction, fingerprint spoofing, and live page viewing.",
            "bridge_port": self.bridge_port,
            "engine": "Playwright + Qt WebEngine",
            "quick_start": "Use simple_browse('https://example.com') for easiest browsing",
            "pre_check": "Call check_browser_ready() before first use to verify setup",
            "capabilities": [
                "Stealth web browsing with anti-detection",
                "Page navigation and interaction",
                "Content extraction (text, links, forms, images)",
                "Screenshot capture",
                "Browser fingerprint rotation",
                "Cookie and session management",
                "Viewport and user-agent customization",
            ],
            "tools": {
                "ai_helpers": {
                    "simple_browse": "simple_browse(url) -> str - EASIEST: goto URL and return 'Title: ...\n\nContent: ...'",
                    "check_browser_ready": "check_browser_ready() -> dict - Check if browser works, returns {ready: bool, errors: [], fix_commands: []}",
                    "help": "help() -> str - Show quick reference guide",
                },
                "navigation": {
                    "goto": "goto(url) -> dict - Navigate to URL (auto-starts browser)",
                    "back": "back() -> dict - Go back in history",
                    "forward": "forward() -> dict - Go forward in history",
                    "refresh": "refresh() -> dict - Refresh current page",
                },
                "interaction": {
                    "click": "click(selector, timeout=5000) -> dict - Click element",
                    "type": "type(selector, text, clear=True, timeout=5000) -> dict - Type into input",
                    "scroll": "scroll(direction='down', amount=500) -> dict - Scroll page",
                    "wait_for": "wait_for(selector, timeout=10000) -> dict - Wait for element",
                },
                "extraction": {
                    "get_page_text": "get_page_text() -> str - Get all page text",
                    "get_title": "get_title() -> str - Get page title",
                    "get_current_url": "get_current_url() -> str - Get current URL",
                    "get_links": "get_links() -> list - Extract all links",
                    "get_forms": "get_forms() -> list - Extract all forms",
                    "get_images": "get_images() -> list - Extract all images",
                },
                "stealth": {
                    "set_user_agent": "set_user_agent(user_agent) -> dict - Set specific UA",
                    "rotate_fingerprint": "rotate_fingerprint() -> dict - Rotate browser fingerprint",
                    "clear_cookies": "clear_cookies() -> dict - Clear all cookies",
                    "set_viewport": "set_viewport(width, height) -> dict - Set viewport size",
                },
                "utility": {
                    "screenshot": "screenshot(filename=None) -> dict - Take screenshot",
                    "start_browser": "start_browser(headless=True, browser='chromium') -> bool - Start browser",
                    "close": "close() -> dict - Close browser",
                    "get_service_status": "get_service_status() -> dict - Get status",
                },
            },
            "workflows": {
                "simplest_browsing": "simple_browse('https://example.com')",
                "check_then_browse": "check_browser_ready() -> if ready: simple_browse(url)",
                "basic_browsing": "goto(url) -> get_page_text()",
                "form_interaction": "goto(url) -> get_forms() -> type() -> click()",
                "research": "goto(url) -> get_links() -> screenshot()",
                "stealth_session": "rotate_fingerprint() -> goto(url) -> clear_cookies()",
            },
            "ai_capabilities": {
                "web_research": "Automated web research and content extraction",
                "form_automation": "Automated form filling and submission",
                "data_collection": "Structured data extraction from websites",
                "visual_analysis": "Screenshot capture for visual verification",
                "stealth_operations": "Anti-detection browsing for sensitive sites",
            },
            "common_issues": {
                "browser_not_started": "Run check_browser_ready() - likely need: playwright install chromium",
                "element_not_found": "Use wait_for(selector) before clicking",
                "page_too_long": "Use simple_browse() which limits output automatically",
            },
            "security_considerations": "Respect robots.txt and terms of service. Use responsibly.",
            "integration_notes": "AI Web Browser with SongBridge integration. Auto-starts browser on first goto() if not already running.",
            "_bridge_version": "0.2.0",
            "_saved_by": "song-bridge-web-browser",
            "_last_updated": "2026-04-27T00:00:00Z",
        }

    def get_app_info(self) -> Dict[str, Any]:
        """Get application information."""
        return {
            "name": "AI Web Browser",
            "version": "1.0.0",
            "engine": "Playwright + Patchright",
            "bridge_port": self.bridge_port,
            "python_version": sys.version,
            "platform": sys.platform,
        }

    def get_service_status(self) -> Dict[str, Any]:
        """Get service status for bridge."""
        return self.get_status()

    def stop_bridge(self):
        """Stop the bridge and cleanup event loop."""
        # Close browser first
        if self.browser:
            try:
                self._run_async(self.close())
            except:
                pass

        # Stop the bridge
        if self.bridge:
            self.bridge.stop()
            print("🌐 Web Browser Bridge stopped")

        # Stop the mirror server
        self.stop_mirror_server()

        # Stop the event loop thread
        if self._loop and self._loop.is_running():
            self._loop.call_soon_threadsafe(self._loop.stop)
            print("🔄 Event loop stopped")


def main():
    """Main entry point for the web browser service with SongBridge."""
    import signal

    print("🌐 Starting AI Web Browser Service...")

    # Create browser service
    browser_service = WebBrowserService()

    # Setup the bridge
    if not browser_service.setup_bridge():
        print("❌ Failed to setup web browser bridge")
        return

    print("🌐 AI Web Browser Service started successfully!")
    print(f"🌉 Bridge listening on port {browser_service.bridge_port}")
    print("🔧 Ready for AI agent commands...")

    # Handle signals
    def signal_handler(signum, frame):
        print(f"\nReceived signal {signum}, shutting down...")
        browser_service.stop_bridge()
        sys.exit(0)

    # SIGTERM/SIGINT handlers: register only the signals this platform defines
    # (Windows has no SIGTERM; SONG terminates the process instead).
    if hasattr(signal, "SIGINT"):
        signal.signal(signal.SIGINT, signal_handler)
    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, signal_handler)

    # Keep running
    try:
        while True:
            import time

            time.sleep(1)
    except KeyboardInterrupt:
        print("\n🛑 Web Browser service interrupted")
    finally:
        browser_service.stop_bridge()


def test():
    """Test entry point for standalone browser testing."""
    import asyncio

    async def test_browser():
        browser = WebBrowserService()

        # Start browser
        print("🌐 Starting AI Web Browser...")
        success = await browser.start_browser(headless=True)
        if not success:
            return

        # Test basic operations
        print("📝 Testing basic operations...")

        # Navigate to a page
        result = await browser.goto("https://httpbin.org/user-agent")
        print(f"Navigation result: {result}")

        # Get page info
        print(f"Title: {await browser.get_title()}")
        print(f"URL: {await browser.get_current_url()}")

        # Get page text
        text = await browser.get_page_text()
        print(f"Page text length: {len(text)} characters")

        # Take screenshot
        screenshot = await browser.screenshot()
        print(f"Screenshot: {screenshot}")

        # Close browser
        await browser.close()
        print("🌐 Browser closed")

    asyncio.run(test_browser())


if __name__ == "__main__":
    main()
