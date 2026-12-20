# AI Web Browser — JSON-RPC Server

Stealth Playwright-based web browser with a JSON-RPC 2.0 interface. Designed for SONG tool integration but usable from any JSON-RPC client.

## Architecture

```
┌─────────────┐     JSON-RPC      ┌──────────────┐     Playwright    ┌──────────┐
│   SONG /    │ ─────────────────→ │  rpc_server  │ ────────────────→ │ Chromium │
│   Client    │    Port 9001       │   (Python)   │   (headless)      │ (stealth)│
└─────────────┘                    └──────────────┘                   └──────────┘
                                          │
                                          ↓ HTTP
                                   ┌──────────────┐
                                   │ Mirror Server│  Port 7334
                                   │ (page cache) │  (human-readable HTML)
                                   └──────────────┘
```

## Setup

```bash
# Install Python dependencies
pip install playwright fake-useragent

# Install browser binaries
playwright install chromium
```

## Running

```bash
# Start the JSON-RPC server
python3 rpc_server.py

# Or with custom ports
python3 rpc_server.py --port 9000 --browser-port 7335
```

The server runs until interrupted (Ctrl+C). It auto-starts the browser on first navigation.

## Testing

```bash
# Start the server in one terminal
python3 rpc_server.py

# In another terminal, run the test suite
python3 test_rpc.py
```

## JSON-RPC Methods

All methods are prefixed with `browser.` (e.g. `browser.goto`).

### AI Helpers
| Method | Description |
|--------|-------------|
| `browser.check_browser_ready()` | Check if browser works. Returns diagnostics + fix commands |
| `browser.simple_browse(url)` | Easiest workflow: goto URL, return title + text |
| `browser.help()` | Show quick reference |

### Navigation
| Method | Description |
|--------|-------------|
| `browser.goto(url)` | Navigate to URL (auto-starts browser if needed) |
| `browser.back()` | Go back |
| `browser.forward()` | Go forward |
| `browser.refresh()` | Reload page |

### Interaction
| Method | Description |
|--------|-------------|
| `browser.click(selector, timeout=5000)` | Click element by CSS selector |
| `browser.type(selector, text, clear=true, timeout=5000)` | Type into input field |
| `browser.scroll(direction="down", amount=500)` | Scroll page |
| `browser.wait_for(selector, timeout=10000)` | Wait for element to appear |

### Content Extraction
| Method | Description |
|--------|-------------|
| `browser.get_page_text()` | Get all visible text from page |
| `browser.get_title()` | Get page title |
| `browser.get_current_url()` | Get current URL |
| `browser.get_links()` | Extract all links (href + text) |
| `browser.get_forms()` | Extract all forms (inputs, actions) |
| `browser.get_images()` | Extract all images (src + alt) |

### Stealth / Utility
| Method | Description |
|--------|-------------|
| `browser.set_user_agent(user_agent)` | Set custom user agent |
| `browser.rotate_fingerprint()` | Rotate to new random fingerprint |
| `browser.clear_cookies()` | Clear all cookies |
| `browser.set_viewport(width, height)` | Set browser viewport |
| `browser.screenshot(filename?)` | Take PNG screenshot |
| `browser.start_browser(headless=true, browser="chromium")` | Manually start browser |
| `browser.close()` | Close browser and stop mirror server |

### Mirror Server
| Method | Description |
|--------|-------------|
| `browser.get_mirror_url()` | Get mirror server URL (`http://127.0.0.1:7334`) |
| `browser.get_page_mirror()` | Get current page HTML from cache |

## Example Workflows

### Simplest browsing
```json
{"jsonrpc":"2.0","method":"browser.simple_browse","params":{"url":"https://example.com"},"id":1}
```

### Check then browse
```json
{"jsonrpc":"2.0","method":"browser.check_browser_ready","params":{},"id":1}
{"jsonrpc":"2.0","method":"browser.simple_browse","params":{"url":"https://example.com"},"id":2}
```

### Form interaction
```json
{"jsonrpc":"2.0","method":"browser.goto","params":{"url":"https://example.com/login"},"id":1}
{"jsonrpc":"2.0","method":"browser.type","params":{"selector":"#username","text":"user"},"id":2}
{"jsonrpc":"2.0","method":"browser.type","params":{"selector":"#password","text":"pass"},"id":3}
{"jsonrpc":"2.0","method":"browser.click","params":{"selector":"#submit"},"id":4}
```

### Screenshot + mirror
```json
{"jsonrpc":"2.0","method":"browser.goto","params":{"url":"https://news.google.com"},"id":1}
{"jsonrpc":"2.0","method":"browser.screenshot","params":{"filename":"news.png"},"id":2}
{"jsonrpc":"2.0","method":"browser.get_mirror_url","params":{},"id":3}
```

## Files

| File | Purpose |
|------|---------|
| `rpc_server.py` | JSON-RPC 2.0 server (entry point) |
| `manifest.json` | SONG tool manifest |
| `test_rpc.py` | Test suite |
| `README.md` | This file |

## Stealth Features

- **Patchright** — patched Playwright that evades bot detection
- **Realistic user agents** — rotated from fake-useragent library
- **Viewport & locale spoofing** — appears as a real desktop browser
- **Fingerprint rotation** — randomize on demand

## Notes

- The browser runs **headless** by default (no GUI window)
- The **mirror server** (port 7334) serves a human-readable HTML snapshot of the last page — useful for debugging
- Screenshots are saved to `~/.web_browser_screenshots/`
- Cookies persist in `~/.web_browser_cookies/`
