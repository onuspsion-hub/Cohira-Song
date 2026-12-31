# -*- coding: utf-8 -*-
"""
methods.py — action dispatcher for the SONG Spyder bridge.

Exposes a unified ``spyder.execute(action, params)`` entry point plus a
``spyder.list_actions`` helper. Each action reaches into Spyder's plugins
(editor, ipython_console, variable_explorer, debugger, profiler, explorer)
via the plugin's ``get_plugin(name)`` accessor.

All functions here run on the Qt main thread (marshalled by the bridge), so
they may touch Spyder widgets directly.
"""

from __future__ import annotations

import json
import re
import time
from typing import Any, Dict, List, Optional

# Jupyter tracebacks arrive with ANSI colour escapes; strip them for the model.
_ANSI_RE = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")


# ---------------------------------------------------------------------------
# Plugin access helpers
# ---------------------------------------------------------------------------

def _editor(plugin):
    return plugin.get_plugin("editor", error=False)


def _console(plugin):
    return plugin.get_plugin("ipython_console", error=False)


def _variable_explorer(plugin):
    return plugin.get_plugin("variable_explorer", error=False)


def _debugger(plugin):
    return plugin.get_plugin("debugger", error=False)


def _profiler(plugin):
    return plugin.get_plugin("profiler", error=False)


def _explorer(plugin):
    return plugin.get_plugin("explorer", error=False)


def _current_shell(plugin):
    console = _console(plugin)
    if console is None:
        return None
    try:
        return console.get_current_shellwidget()
    except Exception:
        return None


def _current_editor(plugin):
    editor = _editor(plugin)
    if editor is None:
        return None
    try:
        return editor.get_current_editor()
    except Exception:
        return None


# ---------------------------------------------------------------------------
# Editor actions
# ---------------------------------------------------------------------------

def _editor_open_file(plugin, filename=None, path=None, line=None):
    """Open a file in the editor.

    Editor.open_file is an unimplemented abstract method in Spyder 6 (it
    raises NotImplementedError); Editor.load(filenames=[...]) is the real API.
    """
    editor = _editor(plugin)
    if editor is None:
        return {"error": "Editor plugin not available"}
    target = filename or path
    if not target:
        return {"error": "filename required"}
    import os

    if not os.path.isfile(target):
        return {"error": f"No such file: {target}"}
    try:
        editor.load(filenames=[target], goto=line)
    except Exception as exc:  # noqa: BLE001
        return {"error": f"{type(exc).__name__}: {exc}"}
    return {"success": True, "filename": target}


def _editor_get_text(plugin, filename=None):
    editor = _editor(plugin)
    if editor is None:
        return {"error": "Editor plugin not available"}
    if filename:
        codeeditor = editor.get_codeeditor_for_filename(filename)
        if codeeditor is None:
            return {"error": f"File not open: {filename}"}
    else:
        codeeditor = editor.get_current_editor()
    if codeeditor is None:
        return {"error": "No editor open"}
    # Spyder 6's CodeEditor.get_text(from, to) takes two positions ('sof'/'eof'
    # or offsets). toPlainText() is the plain whole-document accessor.
    return {"filename": editor.get_current_filename(), "text": codeeditor.toPlainText()}


def _editor_set_text(plugin, text=None, filename=None):
    editor = _editor(plugin)
    if editor is None:
        return {"error": "Editor plugin not available"}
    if text is None:
        return {"error": "text required"}
    if filename:
        codeeditor = editor.get_codeeditor_for_filename(filename)
        if codeeditor is None:
            return {"error": f"File not open: {filename}"}
    else:
        codeeditor = editor.get_current_editor()
    if codeeditor is None:
        return {"error": "No editor open"}
    codeeditor.set_text(text)
    return {"success": True, "filename": editor.get_current_filename()}


def _editor_save(plugin, filename=None, path=None):
    """Save the current editor.

    NEVER let Spyder open its "Save file" dialog: that is a modal dialog on the
    Qt main thread, and because every bridge call is marshalled onto that same
    thread, a dialog left waiting blocks the whole bridge until someone clicks
    it (the HTTP request just times out). EditorStack.save() calls save_as() ->
    select_savename() whenever the buffer has no file on disk yet, so an
    untitled buffer would hang us. Guard that case and ask for a `path` instead.
    """
    editor = _editor(plugin)
    if editor is None:
        return {"error": "Editor plugin not available"}
    if filename:
        codeeditor = editor.get_codeeditor_for_filename(filename)
        if codeeditor is None:
            return {"error": f"File not open: {filename}"}
        editor.set_current_filename(filename)

    current = editor.get_current_filename()
    import os

    if not current:
        return {"error": "No editor open"}

    if not os.path.isfile(current):
        # Untitled buffer: saving would pop the modal Save-As dialog.
        target = path or filename
        if not target:
            return {
                "error": (
                    f"'{current}' has never been written to disk, so saving it "
                    "would open Spyder's modal Save-As dialog (which would block "
                    "the bridge). Pass path='<full path>' to save it there, or "
                    "use set_text + open_file on a real file."
                ),
                "untitled": True,
                "filename": current,
            }
        return _editor_save_as(plugin, target)

    ok = editor.save()
    return {"success": bool(ok), "filename": editor.get_current_filename()}


def _editor_save_as(plugin, target):
    """Write the current buffer to *target* without any dialog."""
    editor = _editor(plugin)
    if editor is None:
        return {"error": "Editor plugin not available"}
    codeeditor = editor.get_current_editor()
    if codeeditor is None:
        return {"error": "No editor open"}
    import os

    try:
        text = codeeditor.toPlainText()
        with open(target, "w", encoding="utf-8") as fh:
            fh.write(text)
    except OSError as exc:
        return {"error": f"Could not write {target}: {exc}"}

    # Point the editor at the new file so later save() calls write in place.
    try:
        editor.load(filenames=[target])
    except Exception:
        pass
    return {"success": True, "filename": target, "saved_as": True}


def _editor_get_cursor(plugin):
    codeeditor = _current_editor(plugin)
    if codeeditor is None:
        return {"error": "No editor open"}
    # get_position() takes a subject ('cursor'|'sol'|'eol'|'sof'|'eof').
    # The column is derived from the block-local position, since Spyder only
    # exposes the absolute offset.
    line = codeeditor.get_cursor_line_number()
    position = codeeditor.get_position("cursor")
    column = position - codeeditor.get_position("sol")
    return {"line": line, "column": column, "position": position}


def _editor_set_cursor(plugin, line=None, column=None):
    codeeditor = _current_editor(plugin)
    if codeeditor is None:
        return {"error": "No editor open"}
    line = int(line or 1)
    column = int(column or 0)
    # set_cursor_position() takes a single absolute offset, not (line, column).
    # go_to_line() already accepts a start_column, so use it — it goes through
    # Spyder's own text_helper and keeps decorations in sync.
    codeeditor.go_to_line(line, start_column=column)
    return {"success": True, "line": line, "column": column}


def _editor_go_to_line(plugin, line=None):
    codeeditor = _current_editor(plugin)
    if codeeditor is None:
        return {"error": "No editor open"}
    codeeditor.go_to_line(int(line or 1))
    return {"success": True, "line": int(line or 1)}


def _editor_get_selection(plugin):
    codeeditor = _current_editor(plugin)
    if codeeditor is None:
        return {"error": "No editor open"}
    return {"selection": codeeditor.get_selected_text()}


def _editor_get_filenames(plugin):
    editor = _editor(plugin)
    if editor is None:
        return {"error": "Editor plugin not available"}
    return {"filenames": editor.get_filenames()}


def _editor_new_file(plugin, filename=None):
    editor = _editor(plugin)
    if editor is None:
        return {"error": "Editor plugin not available"}
    editor.new(filename)
    return {"success": True, "filename": editor.get_current_filename()}


# ---------------------------------------------------------------------------
# Console actions
# ---------------------------------------------------------------------------

class _IOPubCollector:
    """Collects the iopub messages belonging to one kernel execution.

    Qtconsole's kernel client uses ``QtZMQSocketChannel``, which has NO
    ``get_msg()``: the ioloop thread emits a Qt signal ``message_received(msg)``
    instead and the widgets consume it. A blocking ``get_msg()`` loop therefore
    raises ``AttributeError`` on every iteration, and because it runs on the Qt
    main thread it also freezes the UI for the whole timeout. That is what made
    ``execute`` hang for 60 s and then return an empty result.

    Instead: connect to that signal, run the code, and spin a *nested*
    ``QEventLoop`` until the kernel reports ``status: idle`` for our message id
    (or the timeout fires). The nested loop keeps the UI responsive and lets
    qtconsole's own handlers display the output normally.
    """

    def __init__(self, channel):
        self._channel = channel
        self._msg_id = None
        self._text = []
        self._result = None
        self._data = None
        self._error = None
        self._idle = False

    def _on_message(self, msg):
        try:
            if msg.get("parent_header", {}).get("msg_id") != self._msg_id:
                return
            msg_type = msg.get("msg_type")
            content = msg.get("content", {}) or {}
            if msg_type == "stream":
                self._text.append(content.get("text", ""))
            elif msg_type == "execute_result":
                data = content.get("data", {}) or {}
                self._result = data
                plain = data.get("text/plain")
                if plain:
                    self._text.append(plain)
            elif msg_type == "display_data":
                self._data = content.get("data", {}) or {}
            elif msg_type == "error":
                tb = content.get("traceback") or []
                # The traceback is ANSI-coloured; strip the escapes so the model
                # gets readable text.
                self._error = "\n".join(_ANSI_RE.sub("", line) for line in tb)
            elif msg_type == "status" and content.get("execution_state") == "idle":
                self._idle = True
        except Exception:  # noqa: BLE001 - never let a slot kill the loop
            pass

    def run(self, msg_id, timeout=60.0):
        """Wait for ``msg_id`` to finish and return the collected result dict."""
        from qtpy.QtCore import QEventLoop, QTimer

        self._msg_id = msg_id
        loop = QEventLoop()
        self._channel.message_received.connect(self._on_message)
        # Single-shot watchdog: stops the nested loop if the kernel never
        # reports idle (dead kernel, a cell waiting on input(), ...).
        timer = QTimer()
        timer.setSingleShot(True)
        timer.timeout.connect(loop.quit)

        def _check_idle(_msg=None):
            if self._idle:
                loop.quit()

        # Re-check after every message; cheap and avoids quitting too early.
        self._channel.message_received.connect(_check_idle)
        try:
            timer.start(int(max(0.0, float(timeout)) * 1000))
            if not self._idle:
                loop.exec_()
        finally:
            timer.stop()
            try:
                self._channel.message_received.disconnect(self._on_message)
                self._channel.message_received.disconnect(_check_idle)
            except (TypeError, RuntimeError):
                pass

        out = {
            "text": "".join(self._text),
            "result": self._result,
            "data": self._data,
            "error": self._error,
        }
        if not self._idle:
            out["timed_out"] = True
            out["hint"] = (
                f"No completion after {timeout}s. The kernel may be busy, "
                "dead, or waiting for input(). Try restart_kernel()."
            )
        return out


def _console_execute(plugin, code=None, silent=False, timeout=60.0):
    shell = _current_shell(plugin)
    if shell is None:
        return {"error": "No IPython console available. Start one first."}
    if not code:
        return {"error": "code required"}
    client = shell.kernel_client
    if client is None:
        return {"error": "No kernel client"}
    iopub = client.iopub_channel
    if iopub is None:
        return {"error": "No iopub channel"}
    collector = _IOPubCollector(iopub)
    msg_id = client.execute(str(code), silent=bool(silent))
    return collector.run(msg_id, timeout=float(timeout))


def _console_get_value(plugin, name=None):
    shell = _current_shell(plugin)
    if shell is None:
        return {"error": "No IPython console available"}
    if not name:
        return {"error": "name required"}
    # get_value is async (returns via callback), so read the repr through a
    # silent execute instead. Print it directly: json.dumps(repr(x)) left the
    # JSON quotes on the value ("[1, 2, 3]" instead of [1, 2, 3]).
    code = f"print(repr({name}))"
    out = _console_execute(plugin, code=code, silent=True)
    if out.get("error"):
        return out
    text = out.get("text", "").strip()
    return {"name": name, "repr": text}


def _console_restart(plugin):
    console = _console(plugin)
    if console is None:
        return {"error": "IPython console plugin not available"}
    # ask_before_restart=True (the default) pops a modal "Restart kernel?"
    # dialog, which would block the Qt main thread and therefore the bridge.
    try:
        console.get_widget().restart_kernel(ask_before_restart=False)
    except TypeError:
        console.restart_kernel()
    return {"success": True}


def _console_run_file(plugin, filename=None, wdir=None, args="",
                      post_mortem=False, method=None):
    """Run a file in the console.

    IPythonConsole.run_script(filename, wdir, ...) requires wdir; Spyder uses
    it as the working directory of the run, and passes it to the %run magic.
    """
    console = _console(plugin)
    if console is None:
        return {"error": "IPython console plugin not available"}
    if not filename:
        return {"error": "filename required"}
    import os

    if not wdir:
        wdir = os.path.dirname(os.path.abspath(filename))
    try:
        console.run_script(
            filename, wdir, args=args, post_mortem=post_mortem,
            current_client=True, clear_variables=False,
            console_namespace=False, method=method,
        )
    except Exception as exc:  # noqa: BLE001
        return {"error": f"{type(exc).__name__}: {exc}"}
    return {"success": True, "filename": filename, "wdir": wdir}


def _console_run_cell(plugin):
    """Run the cell under the cursor.

    Spyder 6's IPythonConsole.run_cell(code, cell_name, filename, method) needs
    all three args and, for a Spyder kernel, sends `%runcell -i <n> <file>` —
    which re-reads the file from disk and so fails for an unsaved buffer.
    execute_code() runs the code we already extracted, which works either way.
    """
    console = _console(plugin)
    if console is None:
        return {"error": "IPython console plugin not available"}
    codeeditor = _current_editor(plugin)
    if codeeditor is None:
        return {"error": "No editor open"}
    editor = _editor(plugin)
    filename = editor.get_current_filename() if editor is not None else ""
    try:
        code, _block, _off, _col = codeeditor.get_cell_as_executable_code()
    except Exception as exc:  # noqa: BLE001
        return {"error": f"Could not read the current cell: {exc}"}
    if not code or not code.strip():
        return {"error": "No cell found at the cursor"}
    try:
        console.execute_code(code)
    except Exception as exc:  # noqa: BLE001
        return {"error": f"{type(exc).__name__}: {exc}"}
    return {"success": True, "filename": filename, "code": code[:200]}


def _console_run_selection(plugin):
    """Run the selected text in the console (run_selection needs the lines)."""
    console = _console(plugin)
    if console is None:
        return {"error": "IPython console plugin not available"}
    codeeditor = _current_editor(plugin)
    if codeeditor is None:
        return {"error": "No editor open"}
    lines = codeeditor.get_selected_text()
    if not lines or not lines.strip():
        return {"error": "No selection in the editor"}
    try:
        console.run_selection(lines)
    except Exception as exc:  # noqa: BLE001
        return {"error": f"{type(exc).__name__}: {exc}"}
    return {"success": True, "code": lines[:200]}


# ---------------------------------------------------------------------------
# Variable explorer actions
# ---------------------------------------------------------------------------

def _vars_list(plugin):
    shell = _current_shell(plugin)
    if shell is None:
        return {"error": "No IPython console available"}
    out = _console_execute(
        plugin,
        code="import json; print(json.dumps({k: type(v).__name__ for k, v in globals().items() if not k.startswith('_')}))",
        silent=True,
    )
    if out.get("error"):
        return out
    try:
        variables = json.loads(out.get("text", "{}"))
    except Exception:
        variables = {}
    return {"variables": variables}


def _vars_get(plugin, name=None):
    if not name:
        return {"error": "name required"}
    return _console_get_value(plugin, name=name)


def _vars_set(plugin, name=None, value=None):
    shell = _current_shell(plugin)
    if shell is None:
        return {"error": "No IPython console available"}
    if not name:
        return {"error": "name required"}
    if value is None:
        return {"error": "value required"}
    code = f"{name} = {value}"
    out = _console_execute(plugin, code=code, silent=True)
    if out.get("error"):
        return {"error": out["error"]}
    if out.get("timed_out"):
        return out
    return {"success": True, "name": name}


def _vars_refresh(plugin):
    ve = _variable_explorer(plugin)
    if ve is None:
        return {"error": "Variable explorer plugin not available"}
    widget = ve.current_widget()
    if widget is None:
        return {"error": "No variable explorer widget"}
    widget.refresh_namespacebrowser()
    return {"success": True}


# ---------------------------------------------------------------------------
# Debugger actions
# ---------------------------------------------------------------------------

def _debug_file(plugin, filename=None, wdir=None):
    """Start debugging a file.

    Spyder 6's Debugger.debug_file() takes a RunConfiguration + execution
    parameters, not a filename. The supported way to start a debug run from
    code is IPythonConsole.run_script(..., method='debugfile'), which is what
    Spyder's own "Debug file" action ends up doing.
    """
    console = _console(plugin)
    if console is None:
        return {"error": "IPython console plugin not available"}
    if not filename:
        debugger = _debugger(plugin)
        filename = debugger.get_current_filename() if debugger else None
    if not filename:
        return {"error": "filename required"}
    import os

    if not wdir:
        wdir = os.path.dirname(os.path.abspath(filename))
    try:
        console.run_script(filename, wdir, method="debugfile")
    except Exception as exc:  # noqa: BLE001
        return {"error": f"{type(exc).__name__}: {exc}"}
    return {"success": True, "filename": filename}


def _debug_command(plugin, command=None):
    debugger = _debugger(plugin)
    if debugger is None:
        return {"error": "Debugger plugin not available"}
    if not command:
        return {"error": "command required (e.g. 'continue', 'next', 'step', 'return', 'quit')"}
    widget = debugger.get_widget()
    if widget is None:
        return {"error": "No debugger widget"}
    widget.debug_command(command)
    return {"success": True, "command": command}


def _debug_state(plugin):
    debugger = _debugger(plugin)
    if debugger is None:
        return {"error": "Debugger plugin not available"}
    widget = debugger.get_widget()
    if widget is None:
        return {"error": "No debugger widget"}
    return {"state": widget.get_pdb_state()}


def _debug_breakpoints(plugin):
    debugger = _debugger(plugin)
    if debugger is None:
        return {"error": "Debugger plugin not available"}
    widget = debugger.get_widget()
    if widget is None:
        return {"error": "No debugger widget"}
    return {"breakpoints": widget.list_breakpoints()}


def _debug_set_breakpoint(plugin, line=None, filename=None, condition=None):
    editor = _editor(plugin)
    if editor is None:
        return {"error": "Editor plugin not available"}
    if filename:
        codeeditor = editor.get_codeeditor_for_filename(filename)
        if codeeditor is None:
            return {"error": f"File not open: {filename}"}
    else:
        codeeditor = editor.get_current_editor()
    if codeeditor is None:
        return {"error": "No editor open"}
    mgr = getattr(codeeditor, "breakpoints_manager", None)
    if mgr is None:
        return {"error": "Breakpoints manager not available"}
    mgr.toogle_breakpoint(line_number=int(line) if line else None, condition=condition)
    return {"success": True, "breakpoints": mgr.get_breakpoints()}


def _debug_clear_breakpoints(plugin):
    editor = _editor(plugin)
    if editor is None:
        return {"error": "Editor plugin not available"}
    codeeditor = editor.get_current_editor()
    if codeeditor is None:
        return {"error": "No editor open"}
    mgr = getattr(codeeditor, "breakpoints_manager", None)
    if mgr is None:
        return {"error": "Breakpoints manager not available"}
    mgr.clear_breakpoints()
    return {"success": True}


# ---------------------------------------------------------------------------
# Profiler actions
# ---------------------------------------------------------------------------

def _profile_file(plugin, filename=None, wdir=None):
    """Profile a file.

    Like debug_file(), Spyder 6's Profiler.profile_file() takes a
    RunConfiguration, not a filename — go through run_script(method='profilefile').
    """
    console = _console(plugin)
    if console is None:
        return {"error": "IPython console plugin not available"}
    if not filename:
        profiler = _profiler(plugin)
        filename = profiler.get_current_filename() if profiler else None
    if not filename:
        return {"error": "filename required"}
    import os

    if not wdir:
        wdir = os.path.dirname(os.path.abspath(filename))
    try:
        console.run_script(filename, wdir, method="profilefile")
    except Exception as exc:  # noqa: BLE001
        return {"error": f"{type(exc).__name__}: {exc}"}
    return {"success": True, "filename": filename}


# ---------------------------------------------------------------------------
# Explorer (files) actions
# ---------------------------------------------------------------------------

def _files_current_dir(plugin):
    explorer = _explorer(plugin)
    if explorer is None:
        return {"error": "Explorer plugin not available"}
    return {"folder": explorer.get_current_folder()}


def _files_refresh(plugin):
    explorer = _explorer(plugin)
    if explorer is None:
        return {"error": "Explorer plugin not available"}
    explorer.refresh()
    return {"success": True}
# ---------------------------------------------------------------------------
# Window control — SONG native-embedding contract
# ---------------------------------------------------------------------------
# SONG docks a native (Qt) tool by calling these JSON-RPC methods on the
# endpoint:
#   window.embed            {x, y, width, height, frameless, alwaysOnTop}
#   window.set_position     {x, y, width, height}
#   window.set_decorations  {hidden}
#   window.set_always_on_top {enabled}
#   window.release          {}
# (see song_public/packages/song/src/main/nativeEmbedding.js)
#
# THE FIXUP. Naively calling setGeometry(x, y, w, h) is not enough, for two
# reasons:
#   1. setGeometry() sets the CLIENT rect, not the outer frame. While the
#      titlebar is still on, the window lands lower than asked for and its
#      outer height exceeds `height` by the titlebar height.
#   2. The frame margins are not stable straight after a flag change: the
#      window manager needs a round trip before it reports the new frame
#      extents, so a single setGeometry() can land off by the titlebar height.
# So: set the flags first, then apply the geometry and converge on the
# measured outer rect. With FramelessWindowHint set the frame margins are
# zero, so the client rect is exactly the outer rect.
#
# FLAGS ARE SET IN PLACE. _set_flags uses QWindow.setFlags() on the window
# handle, which changes the flag on the EXISTING native window (portable:
# X11, Windows, macOS). QWidget.setWindowFlags() would destroy and recreate
# the native window — new X id, focus steal — and that is what made an
# earlier focus-driven always-on-top toggle flicker. The widget-level call is
# kept only as a fallback when there is no window handle yet.

def _main_window(plugin):
    """Return Spyder's MainWindow (the QMainWindow we embed), or None."""
    try:
        return plugin.main
    except Exception:  # noqa: BLE001
        return None


def _apply_bounds(win, x, y, width, height):
    """Move/resize *win* so its OUTER rect is exactly (x, y, width, height).

    The caller must already have the frame state it wants: with the frame on,
    Qt adds the frame margins outside the client rect we set here.

    The frame margins are NOT stable straight after a setWindowFlags() call:
    the window manager needs a round trip before it reports the new frame
    extents, so a single setGeometry() lands off by the titlebar height (32px
    here). So measure the result and correct the delta, a few times, until the
    outer rect converges.
    """
    from qtpy.QtWidgets import QApplication

    tx, ty = int(x), int(y)
    tw, th = max(1, int(width)), max(1, int(height))

    # A maximized/fullscreen window ignores setGeometry: normalise first.
    try:
        if win.isFullScreen() or win.isMaximized():
            win.showNormal()
    except Exception:  # noqa: BLE001
        pass

    def _pump():
        try:
            QApplication.processEvents()
        except Exception:  # noqa: BLE001
            pass

    win.setGeometry(tx, ty, tw, th)
    _pump()

    for _ in range(4):
        cur = _outer_rect(win)
        if cur is None:
            break
        cx, cy, cw, ch = cur
        dx, dy = tx - cx, ty - cy
        dw, dh = tw - cw, th - ch
        if abs(dx) <= 1 and abs(dy) <= 1 and abs(dw) <= 1 and abs(dh) <= 1:
            break
        # Adjust the client rect by the measured error.
        g = win.geometry()
        win.setGeometry(g.x() + dx, g.y() + dy,
                        max(1, g.width() + dw), max(1, g.height() + dh))
        _pump()

    return _outer_rect(win) or (tx, ty, tw, th)


def _is_frameless(win):
    """True if the window currently has no frame (titlebar / borders)."""
    try:
        from qtpy.QtCore import Qt
        handle = _window_handle(win)
        if handle is not None and bool(handle.flags() & Qt.FramelessWindowHint):
            return True
        return bool(win.windowFlags() & Qt.FramelessWindowHint)
    except Exception:  # noqa: BLE001
        return False


def _frame_margins(win):
    """Return (left, top, right, bottom) frame margins of *win*.

    A frameless window has NO margins — and Qt's frameGeometry() does not know
    that: it keeps subtracting the frame it had before the frame was stripped
    (32px top here), forever. Trusting it puts the window a titlebar too low
    (and too short) on every placement. So short-circuit to zeros when the
    window is frameless and only ask Qt when there really is a frame.
    """
    if _is_frameless(win):
        return (0, 0, 0, 0)
    try:
        g = win.geometry()
        f = win.frameGeometry()
        return (g.left() - f.left(), g.top() - f.top(),
                f.right() - g.right(), f.bottom() - g.bottom())
    except Exception:  # noqa: BLE001
        return (0, 0, 0, 0)


def _outer_rect(win):
    """Current outer rect as (x, y, width, height), or None.

    Frameless: the client rect IS the outer rect, and geometry() is exact
    (frameGeometry() is stale). Framed: frameGeometry() adds the margins.
    """
    try:
        if _is_frameless(win):
            g = win.geometry()
            return g.x(), g.y(), g.width(), g.height()
        f = win.frameGeometry()
        return f.x(), f.y(), f.width(), f.height()
    except Exception:  # noqa: BLE001
        return None


def _window_handle(win):
    """Return the QWindow for *win*, creating it if needed, or None.

    The QWindow is what we set flags on: QWindow.setFlags() changes the flag on
    the EXISTING native window, whereas QWidget.setWindowFlags() destroys and
    recreates it (new X window id, focus steal). See _set_flags.
    """
    try:
        handle = win.windowHandle()
    except Exception:  # noqa: BLE001
        return None
    if handle is not None:
        return handle
    # The handle only exists once the widget has a native window.
    try:
        win.createWinId()
    except Exception:  # noqa: BLE001
        pass
    try:
        return win.windowHandle()
    except Exception:  # noqa: BLE001
        return None


def _set_flags(win, pairs):
    """Apply several (flag, enabled) pairs to the window, IN PLACE.

    Uses QWindow.setFlags() when a handle is available: that changes the flags
    on the existing native window, so the window is not recreated and focus is
    not stolen. QWidget.setWindowFlags() does recreate it (it tears down and
    rebuilds the native window), which is why it is only the fallback here.

    NB: the widget and its QWindow keep SEPARATE flag sets — after a
    QWindow.setFlags() the widget's own windowFlags() is stale. So every flag
    change must go through here; mixing in a widget-level setWindowFlags()
    would rebuild from the stale copy and silently drop these flags.
    """
    from qtpy.QtWidgets import QApplication

    handle = _window_handle(win)
    if handle is not None:
        try:
            current_flags = handle.flags()
            flags = current_flags
            for flag, enabled in pairs:
                if enabled:
                    flags |= flag
                else:
                    flags &= ~flag
            if flags == current_flags:
                return
            handle.setFlags(flags)
            QApplication.processEvents()
            return
        except Exception:  # noqa: BLE001
            pass  # fall through to the widget-level path

    current_flags = win.windowFlags()
    flags = current_flags
    for flag, enabled in pairs:
        if enabled:
            flags |= flag
        else:
            flags &= ~flag
    if flags == current_flags:
        return
    win.setWindowFlags(flags)   # recreates the native window
    win.show()                  # ...so show it again
    QApplication.processEvents()


def _set_flag(win, flag, enabled):
    """Set or clear a single Qt.WindowType flag, in place (see _set_flags)."""
    _set_flags(win, [(flag, enabled)])


def _win_set_position(plugin, x=0, y=0, width=1024, height=768):
    """Move and resize the Spyder window (outer rect = the given bounds)."""
    win = _main_window(plugin)
    if win is None:
        return {"success": False, "error": "No main window"}
    try:
        # Window managers may ignore setGeometry() while maximized, fullscreen,
        # or minimized; normalize first so the requested bounds take effect.
        if win.isMaximized() or win.isFullScreen() or win.isMinimized():
            win.showNormal()
        # _apply_bounds already converges on the OUTER rect, compensating for
        # whatever frame is on. Do NOT pre-compensate here as well: adding the
        # frame margins before it made the window land a titlebar too low.
        _apply_bounds(win, x, y, width, height)
        ox, oy, ow, oh = _outer_rect(win) or (x, y, width, height)
        return {"success": True, "x": ox, "y": oy, "width": ow, "height": oh}
    except Exception as exc:  # noqa: BLE001
        return {"success": False, "error": f"{type(exc).__name__}: {exc}"}


def _win_get_geometry(plugin):
    """Return the Spyder window's outer rect."""
    win = _main_window(plugin)
    if win is None:
        return {"success": False, "error": "No main window"}
    try:
        ox, oy, ow, oh = _outer_rect(win) or (0, 0, 0, 0)
        return {"success": True, "x": ox, "y": oy, "width": ow, "height": oh}
    except Exception as exc:  # noqa: BLE001
        return {"success": False, "error": f"{type(exc).__name__}: {exc}"}


def _win_set_decorations(plugin, hidden=False):
    """Hide or restore the window decorations (titlebar / borders)."""
    from qtpy.QtCore import Qt
    win = _main_window(plugin)
    if win is None:
        return {"success": False, "error": "No main window"}
    try:
        _set_flag(win, Qt.FramelessWindowHint, bool(hidden))
        return {"success": True, "decorations_hidden": bool(hidden)}
    except Exception as exc:  # noqa: BLE001
        return {"success": False, "error": f"{type(exc).__name__}: {exc}"}


def _win_set_always_on_top(plugin, enabled=True):
    """Keep the Spyder window above other windows.

    Uses Qt's own QWindow.setFlags(WindowStaysOnTopHint) — portable across
    X11, Windows and macOS — which changes the flag on the EXISTING native
    window. No per-platform code, no window recreation, no focus steal.

    (QWidget.setWindowFlags() would destroy and recreate the native window;
    that is what made an earlier attempt flicker on every focus change.)
    """
    from qtpy.QtCore import Qt
    win = _main_window(plugin)
    if win is None:
        return {"success": False, "error": "No main window"}
    try:
        enabled = bool(enabled)
        _set_flags(win, [(Qt.WindowStaysOnTopHint, enabled)])
        # Clearing the hint removes _NET_WM_STATE_ABOVE, but many window
        # managers do not re-stack the window downward until forced; lower()/
        # raise_() forces that re-stack so the tool actually drops below the
        # app the user switched to.
        try:
            if enabled:
                win.raise_()
            else:
                win.lower()
        except Exception:  # noqa: BLE001
            pass
        return {"success": True, "always_on_top": enabled, "via": "qt"}
    except Exception as exc:  # noqa: BLE001
        return {"success": False, "error": f"{type(exc).__name__}: {exc}"}



def _win_set_visible(plugin, visible=True):
    """Show or hide the Spyder main window using portable Qt calls."""
    win = _main_window(plugin)
    if win is None:
        return {"success": False, "error": "No main window"}
    try:
        visible = bool(visible)
        if visible:
            if win.isMinimized():
                win.showNormal()
            else:
                win.show()
        else:
            win.hide()
        return {"success": True, "visible": visible}
    except Exception as exc:  # noqa: BLE001
        return {"success": False, "error": f"{type(exc).__name__}: {exc}"}


def _win_set_minimized(plugin, minimized=True):
    """Minimize or restore the Spyder main window using portable Qt calls.

    The docked window is frameless, so hiding it is visually identical to
    minimizing. hide()/show() is also more reliable than
    showMinimized()/showNormal(), which on some window managers leave a
    frameless window stuck in the WM's hidden state.
    """
    win = _main_window(plugin)
    if win is None:
        return {"success": False, "error": "No main window"}
    try:
        minimized = bool(minimized)
        if minimized:
            win.hide()
        else:
            win.show()
        return {"success": True, "minimized": minimized}
    except Exception as exc:  # noqa: BLE001
        return {"success": False, "error": f"{type(exc).__name__}: {exc}"}


def _win_get_state(plugin):
    """Return the Spyder main window's portable Qt state."""
    from qtpy.QtCore import Qt
    win = _main_window(plugin)
    if win is None:
        return {"success": False, "error": "No main window"}
    try:
        ox, oy, ow, oh = _outer_rect(win) or (0, 0, 0, 0)
        handle = _window_handle(win)
        flags = handle.flags() if handle is not None else win.windowFlags()
        return {
            "success": True,
            "visible": bool(win.isVisible()),
            "minimized": bool(win.isMinimized()),
            "maximized": bool(win.isMaximized()),
            "fullscreen": bool(win.isFullScreen()),
            "active": bool(win.isActiveWindow()),
            "frameless": bool(flags & Qt.FramelessWindowHint),
            "always_on_top": bool(flags & Qt.WindowStaysOnTopHint),
            "geometry": {"x": ox, "y": oy, "width": ow, "height": oh},
        }
    except Exception as exc:  # noqa: BLE001
        return {"success": False, "error": f"{type(exc).__name__}: {exc}"}


def _win_embed(plugin, x=0, y=0, width=1024, height=768,
               frameless=True, alwaysOnTop=True):
    """Configure the window for SONG panel embedding.

    Frame and stacking are set in ONE in-place QWindow flag change, then the
    geometry is applied. With no frame the client rect IS the outer rect, so
    the bounds land exactly; _apply_bounds still converges in case the frame
    is left on.
    """
    from qtpy.QtCore import Qt
    win = _main_window(plugin)
    if win is None:
        return {"success": False, "error": "No main window"}
    try:
        if win.isMaximized() or win.isFullScreen() or win.isMinimized():
            win.showNormal()
        # 1. Frame + stacking together, in place (no window recreation).
        _set_flags(win, [(Qt.FramelessWindowHint, bool(frameless)),
                         (Qt.WindowStaysOnTopHint, bool(alwaysOnTop))])
        win.show()
        try:
            win.raise_()
            win.activateWindow()
        except Exception:  # noqa: BLE001
            pass
        # 2. Place it; converges on the measured outer rect.
        _apply_bounds(win, x, y, width, height)
        ox, oy, ow, oh = _outer_rect(win) or (x, y, width, height)
        return {
            "success": True,
            "embed_config": {
                "x": ox, "y": oy, "width": ow, "height": oh,
                "frameless": bool(frameless), "alwaysOnTop": bool(alwaysOnTop),
            },
            "frame_margins": list(_frame_margins(win)),
        }
    except Exception as exc:  # noqa: BLE001
        return {"success": False, "error": f"{type(exc).__name__}: {exc}"}


def _win_release(plugin):
    """Undo embedding: restore decorations and normal stacking."""
    from qtpy.QtCore import Qt
    win = _main_window(plugin)
    if win is None:
        return {"success": False, "error": "No main window"}
    try:
        # One in-place flag change: decorations back, stacking hint cleared.
        _set_flags(win, [(Qt.FramelessWindowHint, False),
                         (Qt.WindowStaysOnTopHint, False)])
        win.show()
        try:
            win.raise_()
            win.activateWindow()
        except Exception:  # noqa: BLE001
            pass
        return {"success": True, "released": True}
    except Exception as exc:  # noqa: BLE001
        return {"success": False, "error": f"{type(exc).__name__}: {exc}"}


# ---------------------------------------------------------------------------
# Action table
# ---------------------------------------------------------------------------

_ACTIONS: Dict[str, Any] = {
    # editor
    "open_file": _editor_open_file,
    "get_text": _editor_get_text,
    "set_text": _editor_set_text,
    "save": _editor_save,
    "get_cursor": _editor_get_cursor,
    "set_cursor": _editor_set_cursor,
    "go_to_line": _editor_go_to_line,
    "get_selection": _editor_get_selection,
    "get_filenames": _editor_get_filenames,
    "new_file": _editor_new_file,
    # console
    "execute": _console_execute,
    "get_value": _console_get_value,
    "restart_kernel": _console_restart,
    "run_file": _console_run_file,
    "run_cell": _console_run_cell,
    "run_selection": _console_run_selection,
    # variables
    "list_variables": _vars_list,
    "get_variable": _vars_get,
    "set_variable": _vars_set,
    "refresh_variables": _vars_refresh,
    # debugger
    "debug_file": _debug_file,
    "debug_command": _debug_command,
    "debug_state": _debug_state,
    "list_breakpoints": _debug_breakpoints,
    "set_breakpoint": _debug_set_breakpoint,
    "clear_breakpoints": _debug_clear_breakpoints,
    # profiler
    "profile_file": _profile_file,
    # files
    "get_current_dir": _files_current_dir,
    "refresh_files": _files_refresh,
    # window control (same handlers SONG's native-embedding bridge calls)
    "window_embed": _win_embed,
    "window_set_position": _win_set_position,
    "window_get_geometry": _win_get_geometry,
    "window_get_state": _win_get_state,
    "window_set_decorations": _win_set_decorations,
    "window_set_always_on_top": _win_set_always_on_top,
    "window_set_visible": _win_set_visible,
    "window_set_minimized": _win_set_minimized,
    "window_release": _win_release,
}


def list_actions():
    """Return the list of available action names."""
    return sorted(_ACTIONS.keys())


def execute(plugin, action, params=None):
    """Execute an action against Spyder. Returns a JSON-serializable result."""
    params = params or {}
    if not isinstance(params, dict):
        return {"error": "params must be an object"}
    fn = _ACTIONS.get(action)
    if fn is None:
        return {"error": f"Unknown action: {action}", "available": list_actions()}
    try:
        return fn(plugin, **params)
    except Exception as e:  # noqa: BLE001
        import traceback
        return {"error": f"{type(e).__name__}: {e}", "traceback": traceback.format_exc()}


def build_method_table(plugin):
    """Build the {method_name: callable} table registered on the server."""

    def _execute(action=None, params=None):
        return execute(plugin, action, params)

    def _list_actions():
        return list_actions()

    def _ping():
        return {"pong": True, "server": "spyder-jsonrpc", "version": "1.0.0"}

    def _discover():
        return {
            "methods": [
                {
                    "name": "spyder.execute",
                    "description": (
                        "Execute a Spyder operation. Single entry point for driving "
                        "the editor, IPython console, variable explorer, debugger, "
                        "profiler, and file explorer. Call spyder.list_actions to see "
                        "every action."
                    ),
                    "params": {
                        "type": "object",
                        "properties": {
                            "action": {"type": "string"},
                            "params": {"type": "object"},
                        },
                        "required": ["action"],
                    },
                },
                {"name": "spyder.list_actions", "description": "List every available action name.", "params": {"type": "object", "properties": {}}},
                {
                    "name": "window.embed",
                    "description": (
                        "Configure the Spyder window for SONG panel embedding: "
                        "remove the titlebar, keep it on top and place it at the "
                        "given bounds. Geometry is re-applied after the frame is "
                        "removed, so the outer rect matches the bounds exactly."
                    ),
                    "params": {
                        "type": "object",
                        "properties": {
                            "x": {"type": "number"},
                            "y": {"type": "number"},
                            "width": {"type": "number"},
                            "height": {"type": "number"},
                            "frameless": {"type": "boolean"},
                            "alwaysOnTop": {"type": "boolean"},
                        },
                    },
                },
                {
                    "name": "window.set_position",
                    "description": "Move and resize the Spyder window (outer rect = given bounds).",
                    "params": {
                        "type": "object",
                        "properties": {
                            "x": {"type": "number"},
                            "y": {"type": "number"},
                            "width": {"type": "number"},
                            "height": {"type": "number"},
                        },
                        "required": ["x", "y", "width", "height"],
                    },
                },
                {
                    "name": "window.set_decorations",
                    "description": "Hide or restore the Spyder window titlebar and borders.",
                    "params": {
                        "type": "object",
                        "properties": {"hidden": {"type": "boolean"}},
                    },
                },
                {
                    "name": "window.set_always_on_top",
                    "description": "Keep the Spyder window above other windows.",
                    "params": {
                        "type": "object",
                        "properties": {"enabled": {"type": "boolean"}},
                    },
                },
                {
                    "name": "window.set_visible",
                    "description": "Show or hide the Spyder main window.",
                    "params": {
                        "type": "object",
                        "properties": {"visible": {"type": "boolean"}},
                    },
                },
                {
                    "name": "window.set_minimized",
                    "description": "Minimize or restore the Spyder main window.",
                    "params": {
                        "type": "object",
                        "properties": {"minimized": {"type": "boolean"}},
                    },
                },
                {
                    "name": "window.get_state",
                    "description": "Return the Spyder main window state (visible, minimized, maximized, fullscreen, active, frameless, always_on_top, geometry).",
                    "params": {"type": "object", "properties": {}},
                },
                {
                    "name": "window.get_geometry",
                    "description": "Return the Spyder main window outer rect.",
                    "params": {"type": "object", "properties": {}},
                },
                {
                    "name": "window.release",
                    "description": "Undo embedding: restore decorations and normal stacking.",
                    "params": {"type": "object", "properties": {}},
                },
            ],
            "transport": ["http"],
        }

    return {
        "rpc.ping": _ping,
        "rpc.discover": _discover,
        "rpc.list_methods": lambda: [
            "rpc.ping", "rpc.discover", "rpc.list_methods",
            "spyder.execute", "spyder.list_actions",
            "window.embed", "window.get_geometry", "window.get_state",
            "window.set_position", "window.set_decorations",
            "window.set_always_on_top", "window.set_visible",
            "window.set_minimized", "window.release",
        ],
        "spyder.execute": _execute,
        "spyder.list_actions": _list_actions,
        # Window control (used by SONG's native embedding bridge)
        "window.embed": lambda **kw: _win_embed(plugin, **kw),
        "window.get_geometry": lambda: _win_get_geometry(plugin),
        "window.get_state": lambda: _win_get_state(plugin),
        "window.set_position": lambda **kw: _win_set_position(plugin, **kw),
        "window.set_decorations": lambda **kw: _win_set_decorations(plugin, **kw),
        "window.set_always_on_top": lambda **kw: _win_set_always_on_top(plugin, **kw),
        "window.set_visible": lambda **kw: _win_set_visible(plugin, **kw),
        "window.set_minimized": lambda **kw: _win_set_minimized(plugin, **kw),
        "window.release": lambda **kw: _win_release(plugin),
    }
