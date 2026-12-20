#!/usr/bin/env python3
"""
song_bridge.py — KairoBridge-compatible TCP bridge server for Python programs.

Drop this single file into any Python project to make it controllable by the
Song AI shell. Song connects on the configured port, sends Python code strings,
and this server executes them in the program's live namespace and returns the
result.

Protocol (line-delimited JSON, same as KairoBridge):
  Request:  {"id": N, "code": "any_python_expression_or_statement"}
            {"ping": true}
            {"save_context": {...manifest...}}
  Response: {"id": N, "result": "repr(value)", "stdout": "...", "error": null}
            {"alive": true, "port": N, "context": {...} or null}
            {"saved": true, "path": "/path/to/bridge_context.json"}

Namespace helpers injected automatically:
  _song_window()   — returns the main QWidget/Tk root/wx Frame
  _song_app        — the application object (QApplication, Tk root, wx.App…)

Usage — minimal::

    from song_bridge import SongBridge
    bridge = SongBridge(namespace=globals(), port=DEFAULT_PORT)
    bridge.start()       # non-blocking daemon thread

Usage — PyQt5/6 with Qt timer (safe for widget access from Song)::

    bridge = SongBridge(
        namespace=globals(),
        port=DEFAULT_PORT,
        use_qt_timer=True,   # routes execution to the Qt main thread
    )
    bridge.start()

Usage — specify the main window so Song's built-in position/show/hide
commands work without a custom codegen::

    bridge = SongBridge(
        namespace=globals(),
        port=DEFAULT_PORT,
        main_window=my_window,   # any QWidget / Tk root / wx.Frame
        use_qt_timer=True,
    )
    bridge.start()

Dynamic ports:
    Song allocates bridge ports dynamically starting at 7330 and keeps
    reservations persistent per tool. Pass the assigned port to SongBridge,
    or set SONG_BRIDGE_PORT in the environment and read it during startup.

Copyright (c) 2026 Song Project Contributors
MIT License
"""

from __future__ import annotations

import json
import os
import queue
import socket
import sys
import threading
import time
import traceback
import uuid
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
from typing import Any, Callable, Optional

# ── Constants ───────────────────────────────────────────────────────────────

DEFAULT_HOST: str = "127.0.0.1"
DEFAULT_PORT: int = 7330  # Song allocates from this base using next-available.
# Reservations persist per tool until removal.
BEACON_PORT: int = 7399  # UDP port — Song / orchestrator listens here
CONTEXT_FILE: str = "bridge_context.json"

# ── SongBridge ──────────────────────────────────────────────────────────────


class SongBridge:
    """
    Embedded TCP control server. Listens for Song's JSON commands, executes
    them in the application's live namespace, and returns structured results.

    Thread safety
    ─────────────
    PyQt6 / PyQt5 apps: pass ``use_qt_timer=True``.
        Commands are queued and drained by a QTimer on the Qt main thread —
        safe for all widget operations.

    Non-Qt apps: commands run directly in the bridge thread. Safe for data
        inspection; avoid mutating GUI state without your own lock.

    Tkinter apps: use ``use_tk_after=True`` with ``tk_root=<root widget>``.
        Commands are scheduled via root.after() on the Tk event loop thread.
    """

    def __init__(
        self,
        namespace: dict,
        port: int = DEFAULT_PORT,
        host: str = DEFAULT_HOST,
        *,
        main_window: Any = None,
        use_qt_timer: bool = False,
        timer_interval_ms: int = 50,
        use_tk_after: bool = False,
        tk_root: Any = None,
        context_dir: Optional[str] = None,
        service_id: Optional[str] = None,
        context: Optional[dict] = None,
    ) -> None:
        """
        Args:
            namespace:         Live Python namespace. Pass ``globals()`` from
                               your main module.
            port:              TCP port Song will connect to. Default: 7330.
                               In Song, ports are dynamically allocated
                               per tool from the 7330+ range.
            host:              Bind address. Default: 127.0.0.1 (loopback only).
            main_window:       The application's primary window widget. Injected
                               as ``_song_app`` and ``_song_window()`` in the
                               namespace so Song's built-in position/show/hide
                               commands work without a custom codegen.
            use_qt_timer:      True for PyQt5/PyQt6 apps. Drains the command
                               queue via a QTimer on the main thread.
            timer_interval_ms: QTimer / Tk-after polling interval. Default 50ms.
            use_tk_after:      True for Tkinter apps. Drains via root.after().
            tk_root:           Tkinter root widget (required when use_tk_after).
            context_dir:       Directory for bridge_context.json. Defaults to
                               the current working directory.
            service_id:        Stable UUID for this bridge instance. Auto-
                               generated if not provided.
            context:           Pre-built context manifest dict. Takes precedence
                               over any file saved in context_dir.
        """
        self._ns: dict = dict(namespace)
        self._port = port
        self._host = host
        self._use_qt = use_qt_timer
        self._use_tk = use_tk_after
        self._tk_root = tk_root
        self._timer_ms = timer_interval_ms
        self._queue: queue.Queue = queue.Queue()
        self._running = False
        self._qt_timer = None
        self._context_dir = Path(context_dir) if context_dir else Path.cwd()
        self._context: Optional[dict] = None
        self._service_id = service_id or str(uuid.uuid4())
        self._ready = False  # App is alive but may not be fully initialized yet

        # Inject window helpers into the namespace
        # Only inject if main_window is provided OR if using Qt timer (safe access)
        # This prevents auto-detection from finding Qt windows when not using Qt timer,
        # which would cause threading errors when Song tries to access them
        self._main_window = main_window
        if main_window is not None or use_qt_timer:
            self._inject_helpers()

        # Load persisted context, then override with caller-supplied context
        self._load_context()
        if context is not None:
            self._context = context

    # ── Namespace helpers ────────────────────────────────────────────────────

    def _inject_helpers(self) -> None:
        """
        Inject ``_song_window()`` and ``_song_app`` into the bridge namespace.

        ``_song_window()`` is what Song's default codegens call to get the main
        window for setGeometry / show / hide. If main_window was not provided,
        we try to auto-detect it from common frameworks.
        """
        bridge_self = self

        def _song_window():
            """Return the application's primary window widget."""
            if bridge_self._main_window is not None:
                return bridge_self._main_window
            # Auto-detect: try PyQt/PySide
            for qt_mod in (
                "PyQt6.QtWidgets",
                "PyQt5.QtWidgets",
                "PySide6.QtWidgets",
                "PySide2.QtWidgets",
            ):
                if qt_mod in sys.modules:
                    mod = sys.modules[qt_mod]
                    app = mod.QApplication.instance()
                    if app:
                        windows = [w for w in app.topLevelWidgets() if w.isVisible()]
                        if not windows:
                            continue
                        # If there's only one visible window, return it
                        if len(windows) == 1:
                            return windows[0]
                        # Multiple windows: use heuristics to pick the right one
                        # 1. Look for a window with a title containing "Browser" or "Web"
                        for w in windows:
                            title = getattr(w, 'windowTitle', lambda: '')()
                            if any(kw in title.lower() for kw in ('browser', 'web')):
                                return w
                        # 2. Look for a window that contains a QWebEngineView
                        for w in windows:
                            for child in w.findChildren(type(w)):
                                if 'WebEngine' in type(child).__name__:
                                    return w
                        # 3. Return the largest window (most likely the main one)
                        return max(windows, key=lambda w: w.geometry().width() * w.geometry().height())
            # Auto-detect: Tkinter
            import tkinter as _tk

            tk_root = getattr(_tk, "_default_root", None)
            if tk_root is not None:
                return tk_root
            raise RuntimeError(
                "_song_window(): no main_window provided and could not "
                "auto-detect one. Pass main_window= to SongBridge()."
            )

        self._ns["_song_window"] = _song_window
        self._ns["_song_app"] = self._main_window  # may be None initially
        self._ns["_song_bridge"] = self  # bridge itself accessible

    # ── Context manifest ─────────────────────────────────────────────────────

    def save_context(self, manifest: dict) -> str:
        """Save a context manifest so Song / AI agents know what the app offers."""
        self._context_dir.mkdir(parents=True, exist_ok=True)
        path = self._context_dir / CONTEXT_FILE
        manifest.setdefault("_bridge_version", "0.3.0")
        manifest["_service_id"] = self._service_id
        with open(path, "w") as f:
            json.dump(manifest, f, indent=2)
        self._context = manifest
        print(f"[SongBridge] Context saved: {path}")
        return str(path)

    def get_context(self) -> Optional[dict]:
        """Return the current context manifest, or None."""
        return self._context

    def _load_context(self) -> None:
        path = self._context_dir / CONTEXT_FILE
        if path.exists():
            try:
                with open(path) as f:
                    self._context = json.load(f)
                if isinstance(self._context, dict):
                    saved_id = self._context.get("_service_id")
                    if saved_id:
                        self._service_id = saved_id
                    print(
                        f"[SongBridge] Context loaded: "
                        f"{self._context.get('application', 'unknown')}"
                    )
            except Exception as e:
                print(f"[SongBridge] Warning: failed to load context — {e}")

    # ── Self-registration beacon ─────────────────────────────────────────────

    def _send_beacon(self, ready: bool = False) -> None:
        """
        Broadcast a UDP beacon on loopback so Song's orchestrator auto-discovers
        this bridge. Fire-and-forget; bridge works fine if this fails.

        Args:
            ready: If True, the app has fully initialized. If False, the bridge
                   is alive but the app may still be starting up (e.g. Playwright
                   launching, JVM warming up). Song uses this to know when to
                   start sending commands.
        """
        beacon = {
            "type": "bridge_register",
            "service_id": self._service_id,
            "port": self._port,
            "host": self._host,
            "application": (self._context or {}).get("application", "Unknown"),
            "description": (self._context or {}).get("description", ""),
            "ready": ready,
            "context": self._context,
        }
        try:
            sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            sock.sendto(json.dumps(beacon).encode(), ("127.0.0.1", BEACON_PORT))
            sock.close()
        except Exception as e:
            print(f"[SongBridge] Warning: beacon send failed — {e}")

    def _beacon_loop(self) -> None:
        """
        Periodic beacon sender. Sends every 5 seconds per the spec:
        'SHOULD also send on a 5-second interval for apps with delayed startup.'

        The ready flag is read from self._ready each time, so if the app
        initializes after the bridge starts, subsequent beacons will reflect that.
        """
        while self._running:
            time.sleep(5)
            self._send_beacon(ready=self._ready)

    def mark_ready(self) -> None:
        """
        Mark the application as fully initialized and ready for commands.

        Call this AFTER your app has finished its slow startup (e.g. Playwright
        launched, database connected, etc). This will mark the bridge as ready
        and send an immediate beacon so Song doesn't have to wait for the
        periodic 5-second cycle.

        For apps that start instantly, this is called automatically at the end
        of start(). For slow-starting apps, the app code should call this
        once initialization is complete.
        """
        self._ready = True
        self._send_beacon(ready=True)
        print(f"[SongBridge] Application marked ready on port {self._port}")

    # ── Lifecycle ────────────────────────────────────────────────────────────

    def start(self) -> "SongBridge":
        """
        Start the bridge server. Non-blocking — runs in a daemon thread.
        Returns self for chaining.

        Raises RuntimeError if the port is already in use.
        """
        # Pre-flight port check
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                probe.bind((self._host, self._port))
            except OSError as exc:
                raise RuntimeError(
                    f"SongBridge: port {self._port} on {self._host} is already "
                    f"in use — is another bridge running? ({exc})"
                ) from exc

        self._running = True
        t = threading.Thread(target=self._serve, daemon=True, name="SongBridge")
        t.start()

        # Start the periodic beacon loop (spec: send every 5s for delayed-startup apps)
        beacon_thread = threading.Thread(target=self._beacon_loop, daemon=True, name="SongBridge-Beacon")
        beacon_thread.start()

        if self._use_qt:
            self._install_qt_timer()
        elif self._use_tk and self._tk_root:
            self._install_tk_after()

        status = (
            f"  context: {self._context.get('application', 'unknown')}"
            if self._context
            else "  no context loaded"
        )
        print(f"[SongBridge] Listening on {self._host}:{self._port}{status}")

        # Send initial beacon (ready=False — app may still be starting up)
        self._send_beacon(ready=self._ready)
        return self

    def stop(self) -> None:
        """Stop accepting new connections. In-flight requests complete normally."""
        self._running = False
        if self._qt_timer is not None:
            try:
                self._qt_timer.stop()
            except Exception:
                pass

    # ── Qt timer integration ─────────────────────────────────────────────────

    def _install_qt_timer(self) -> None:
        """Install a QTimer to drain the command queue on the Qt main thread."""
        candidates = []
        for mod_name in (
            "PyQt6.QtCore",
            "PyQt5.QtCore",
            "PySide6.QtCore",
            "PySide2.QtCore",
        ):
            if mod_name in sys.modules:
                candidates.insert(0, mod_name)  # prefer already-loaded
        candidates += [
            m
            for m in (
                "PyQt6.QtCore",
                "PyQt5.QtCore",
                "PySide6.QtCore",
                "PySide2.QtCore",
            )
            if m not in candidates
        ]

        for mod_name in candidates:
            try:
                mod = __import__(mod_name, fromlist=["QTimer"])
                self._qt_timer = mod.QTimer()
                self._qt_timer.setInterval(self._timer_ms)
                self._qt_timer.timeout.connect(self._drain_queue)
                self._qt_timer.start()
                print(f"[SongBridge] Qt timer installed via {mod_name}")
                return
            except Exception:
                continue

        print(
            "[SongBridge] Warning: use_qt_timer=True but no Qt binding found. "
            "Commands will execute in bridge thread (unsafe for widget ops)."
        )

    # ── Tkinter after integration ─────────────────────────────────────────────

    def _install_tk_after(self) -> None:
        """Schedule periodic queue draining via Tk's after() mechanism."""

        def _poll():
            self._drain_queue()
            if self._running:
                self._tk_root.after(self._timer_ms, _poll)

        self._tk_root.after(self._timer_ms, _poll)
        print("[SongBridge] Tkinter after() polling installed.")

    # ── Queue drain ──────────────────────────────────────────────────────────

    def _drain_queue(self) -> None:
        """Called on the main thread (Qt or Tk). Execute all queued commands."""
        try:
            while True:
                code, holder, event = self._queue.get_nowait()
                self._execute(code, holder)
                event.set()
        except queue.Empty:
            pass

    # ── Execution core ───────────────────────────────────────────────────────

    def _serialize_result(self, result) -> Optional[str]:
        """Serialize result per spec: structured values → JSON, primitives → str, None → null."""
        if result is None:
            return None
        if isinstance(result, (dict, list)):
            try:
                return json.dumps(result)
            except (TypeError, ValueError):
                # Fallback for unserializable types (e.g. custom objects)
                return repr(result)
        if isinstance(result, (str, int, float, bool)):
            return str(result)
        # Fallback for any other type
        return repr(result)

    def _execute(self, code: str, holder: list) -> None:
        """Execute code in the app's namespace. Captures stdout and exceptions."""
        buf = StringIO()
        try:
            with redirect_stdout(buf):
                try:
                    result = eval(code, self._ns)  # expression
                except SyntaxError:
                    exec(code, self._ns)  # statement(s)
                    result = None
            holder.append(
                {
                    "result": self._serialize_result(result),
                    "stdout": buf.getvalue(),
                    "error": None,
                }
            )
        except Exception:
            holder.append(
                {
                    "result": None,
                    "stdout": buf.getvalue(),
                    "error": traceback.format_exc(),
                }
            )

    def _run(self, code: str) -> dict:
        """Route execution through Qt/Tk queue or run directly."""
        holder: list = []
        if self._use_qt or (self._use_tk and self._tk_root):
            event = threading.Event()
            self._queue.put((code, holder, event))
            if not event.wait(timeout=15):
                return {
                    "result": None,
                    "stdout": "",
                    "error": "Timeout: main thread did not respond within 15s",
                }
        else:
            self._execute(code, holder)
        return (
            holder[0]
            if holder
            else {"result": None, "stdout": "", "error": "No result produced"}
        )

    # ── TCP server ───────────────────────────────────────────────────────────

    def _serve(self) -> None:
        """TCP server loop. One handler thread per connection."""
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as srv:
            srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                srv.bind((self._host, self._port))
            except OSError as e:
                print(
                    f"[SongBridge] ERROR: cannot bind {self._host}:{self._port} — {e}"
                )
                return
            srv.listen(5)
            srv.settimeout(1.0)
            while self._running:
                try:
                    conn, _ = srv.accept()
                except socket.timeout:
                    continue
                threading.Thread(
                    target=self._handle,
                    args=(conn,),
                    daemon=True,
                ).start()

    def _handle(self, conn: socket.socket) -> None:
        """
        Read one JSON request per connection, execute, send JSON response.

        KEY FIX over original KairoBridge:
        If the request contains an "id" field, it is echoed back in the
        response so Song's bridgeController.js can route concurrent responses
        by ID rather than by arrival order.

        Request types:
          {"id": N, "code": "..."}          → execute code, return result
          {"ping": true}                    → alive status + context
          {"save_context": {...}}           → persist context manifest
        """
        with conn:
            try:
                raw = b""
                while not raw.endswith(b"\n"):
                    chunk = conn.recv(65536)
                    if not chunk:
                        break
                    raw += chunk

                if not raw.strip():
                    return

                req = json.loads(raw.decode("utf-8"))
                req_id = req.get("id")  # may be None for legacy clients

                # ── Ping ──────────────────────────────────────────────────
                if req.get("ping"):
                    response: dict = {
                        "alive": True,
                        "port": self._port,
                        "service_id": self._service_id,
                        "context": self._context,
                    }

                # ── Save context ─────────────────────────────────────────
                elif "save_context" in req:
                    try:
                        path = self.save_context(req["save_context"])
                        response = {"saved": True, "path": path}
                    except Exception as e:
                        response = {"saved": False, "error": str(e)}

                # ── Execute code ─────────────────────────────────────────
                else:
                    code = req.get("code", "")
                    response = self._run(code)

                # Echo the request id back so Song can route by id
                if req_id is not None:
                    response["id"] = req_id

                conn.sendall((json.dumps(response) + "\n").encode("utf-8"))

            except json.JSONDecodeError as e:
                err = (
                    json.dumps(
                        {
                            "result": None,
                            "stdout": "",
                            "error": f"JSON parse error: {e}",
                        }
                    )
                    + "\n"
                )
                try:
                    conn.sendall(err.encode("utf-8"))
                except Exception:
                    pass
            except Exception as e:
                err = json.dumps({"result": None, "stdout": "", "error": str(e)}) + "\n"
                try:
                    conn.sendall(err.encode("utf-8"))
                except Exception:
                    pass


# ── Convenience factory functions ────────────────────────────────────────────


def start_bridge(
    namespace: dict,
    port: int = DEFAULT_PORT,
    main_window: Any = None,
    use_qt_timer: bool = False,
    **kwargs: Any,
) -> SongBridge:
    """
    Create and start a SongBridge in one call.

    Args:
        namespace:   Pass globals() from your main module.
        port:        TCP port to listen on. Default: 7330.
                 In Song, this is typically a dynamically assigned
                 per-tool port from the 7330+ range.
        main_window: Primary window widget. Enables Song position/show/hide.
        use_qt_timer: True for PyQt5/PyQt6 apps.

    Returns:
        The running SongBridge instance.
    """
    bridge = SongBridge(
        namespace=namespace,
        port=port,
        main_window=main_window,
        use_qt_timer=use_qt_timer,
        **kwargs,
    )
    return bridge.start()


# ── Standalone test / demo ────────────────────────────────────────────────────

if __name__ == "__main__":
    import argparse

    env_port = int(os.getenv("SONG_BRIDGE_PORT", str(DEFAULT_PORT)))
    parser = argparse.ArgumentParser(description="SongBridge standalone test server")
    parser.add_argument(
        "--port",
        type=int,
        default=env_port,
        help=(f"Port to listen on (default: SONG_BRIDGE_PORT or {DEFAULT_PORT})"),
    )
    parser.add_argument(
        "--host", default=DEFAULT_HOST, help=f"Bind address (default {DEFAULT_HOST})"
    )
    args = parser.parse_args()

    print("SongBridge standalone test server")
    print(f"  Port : {args.port}")
    print(f"  Host : {args.host}")
    print(f"  Namespace contains: {list(dir())}")
    print("Send a command with:")
    print(f'  echo \'{{"id":1,"code":"1+1"}}\' | nc {args.host} {args.port}')
    print("Press Ctrl-C to stop.\n")

    bridge = SongBridge(
        namespace={"__name__": "__bridge__"},
        port=args.port,
        host=args.host,
    )
    bridge.start()

    try:
        import time

        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        bridge.stop()
        print("\n[SongBridge] Stopped.")
