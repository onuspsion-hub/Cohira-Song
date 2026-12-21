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
#   2. setWindowFlags() (which is how the titlebar is removed) HIDES a visible
#      window and makes Qt recreate the native window, so the geometry set
#      before it is lost.
# So the order has to be: strip the frame -> show() -> re-apply the geometry.
# With FramelessWindowHint set the frame margins are zero, so the client rect
# is exactly the outer rect and the panel bounds match pixel for pixel.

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

    def _outer():
        """Current outer rect as (x, y, w, h), or None."""
        try:
            f = win.frameGeometry()
            return f.x(), f.y(), f.width(), f.height()
        except Exception:  # noqa: BLE001
            return None

    win.setGeometry(tx, ty, tw, th)
    _pump()

    for _ in range(4):
        cur = _outer()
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

    return _outer() or (tx, ty, tw, th)


def _frame_margins(win):
    """Return (left, top, right, bottom) frame margins of *win*."""
    try:
        g = win.geometry()
        f = win.frameGeometry()
        return (g.left() - f.left(), g.top() - f.top(),
                f.right() - g.right(), f.bottom() - g.bottom())
    except Exception:  # noqa: BLE001
        return (0, 0, 0, 0)


def _set_flag(win, flag, enabled):
    """Set or clear a Qt.WindowType flag, keeping the window visible.

    NOTE: setWindowFlags() destroys and recreates the native window. Apply
    several flags in ONE call where possible (see _set_flags).
    """
    _set_flags(win, [(flag, enabled)])


def _set_flags(win, pairs):
    """Apply several (flag, enabled) pairs in a single setWindowFlags call.

    One call means one native-window recreation, not one per flag.
    """
    flags = win.windowFlags()
    for flag, enabled in pairs:
        if enabled:
            flags |= flag
        else:
            flags &= ~flag
    win.setWindowFlags(flags)   # NB: this hides a visible window
    win.show()                  # ...so show it again
    try:
        from qtpy.QtWidgets import QApplication
        QApplication.processEvents()
    except Exception:  # noqa: BLE001
        pass


def _win_set_position(plugin, x=0, y=0, width=1024, height=768):
    """Move and resize the Spyder window (outer rect = the given bounds)."""
    win = _main_window(plugin)
    if win is None:
        return {"success": False, "error": "No main window"}
    try:
        left, top, right, bottom = _frame_margins(win)
        # Compensate for whatever frame is currently on: grow the client rect
        # by the margins so the OUTER rect lands on the requested bounds.
        _apply_bounds(win, x + left, y + top,
                      max(1, width - left - right),
                      max(1, height - top - bottom))
        g = win.frameGeometry()
        return {"success": True, "x": g.x(), "y": g.y(),
                "width": g.width(), "height": g.height()}
    except Exception as exc:  # noqa: BLE001
        return {"success": False, "error": f"{type(exc).__name__}: {exc}"}


def _win_get_geometry(plugin):
    """Return the Spyder window's outer rect."""
    win = _main_window(plugin)
    if win is None:
        return {"success": False, "error": "No main window"}
    try:
        g = win.frameGeometry()
        return {"success": True, "x": g.x(), "y": g.y(),
                "width": g.width(), "height": g.height()}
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


def _ewmh_set_above(win_id, enabled):
    """Add/remove _NET_WM_STATE_ABOVE via an EWMH client message.

    Qt's setWindowFlags(WindowStaysOnTopHint) DESTROYS and recreates the
    native window: the X window id changes and the WM briefly marks it
    _NET_WM_STATE_DEMANDS_ATTENTION. That is why SONG's blur handler used to
    be a no-op — toggling on every focus change was a visible flicker.

    An EWMH client message changes the same state IN PLACE (same window id,
    no recreation, no focus steal), so the toggle becomes cheap enough to do
    on every focus change.

    Returns True if the message was sent, False if X11/EWMH is unavailable
    (Wayland, macOS, Windows) so the caller can fall back to Qt.
    """
    import ctypes
    import ctypes.util

    lib = ctypes.util.find_library("X11")
    if not lib:
        return False
    try:
        x11 = ctypes.CDLL(lib)
    except OSError:
        return False

    class _ClientMessage(ctypes.Structure):
        _fields_ = [
            ("type", ctypes.c_int),
            ("serial", ctypes.c_ulong),
            ("send_event", ctypes.c_int),
            ("display", ctypes.c_void_p),
            ("window", ctypes.c_ulong),
            ("message_type", ctypes.c_ulong),
            ("format", ctypes.c_int),
            ("data", ctypes.c_long * 5),
        ]

    class _Event(ctypes.Union):
        _fields_ = [("xclient", _ClientMessage), ("pad", ctypes.c_long * 24)]

    x11.XOpenDisplay.restype = ctypes.c_void_p
    x11.XOpenDisplay.argtypes = [ctypes.c_char_p]
    x11.XDefaultRootWindow.restype = ctypes.c_ulong
    x11.XDefaultRootWindow.argtypes = [ctypes.c_void_p]
    x11.XInternAtom.restype = ctypes.c_ulong
    x11.XInternAtom.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int]
    x11.XSendEvent.restype = ctypes.c_int
    x11.XSendEvent.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.c_int,
                               ctypes.c_long, ctypes.POINTER(_Event)]
    x11.XSync.argtypes = [ctypes.c_void_p, ctypes.c_int]
    x11.XCloseDisplay.argtypes = [ctypes.c_void_p]
    x11.XCloseDisplay.restype = ctypes.c_int

    dpy = x11.XOpenDisplay(None)
    if not dpy:
        return False
    try:
        root = x11.XDefaultRootWindow(dpy)
        net_wm_state = x11.XInternAtom(dpy, b"_NET_WM_STATE", 0)
        above = x11.XInternAtom(dpy, b"_NET_WM_STATE_ABOVE", 0)
        ev = _Event()
        ev.xclient.type = 33            # ClientMessage
        ev.xclient.serial = 0
        ev.xclient.send_event = 1       # True
        ev.xclient.display = dpy
        ev.xclient.window = int(win_id)
        ev.xclient.message_type = net_wm_state
        ev.xclient.format = 32
        ev.xclient.data[0] = 1 if enabled else 0   # _NET_WM_STATE_ADD / _REMOVE
        ev.xclient.data[1] = above
        ev.xclient.data[2] = 0
        ev.xclient.data[3] = 2          # source indication: pager/application
        ev.xclient.data[4] = 0
        # SubstructureRedirectMask | SubstructureNotifyMask
        x11.XSendEvent(dpy, root, 0, 0xFFFFFF, ctypes.byref(ev))
        x11.XSync(dpy, 0)
        return True
    finally:
        x11.XCloseDisplay(dpy)


def _win32_set_topmost(hwnd, enabled):
    """Set/clear WS_EX_TOPMOST via SetWindowPos, in place (Windows).

    The Windows equivalent of the EWMH path: SetWindowPos with HWND_TOPMOST /
    HWND_NOTOPMOST changes the z-order without recreating the window, whereas
    Qt's setWindowFlags(WindowStaysOnTopHint) destroys and rebuilds it.

    Returns True if the call was made, False if this is not Windows.
    """
    import sys

    if sys.platform != "win32":
        return False
    try:
        import ctypes

        HWND_TOPMOST = -1
        HWND_NOTOPMOST = -2
        SWP_NOSIZE = 0x0001
        SWP_NOMOVE = 0x0002
        SWP_NOACTIVATE = 0x0010
        flags = SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE
        insert_after = HWND_TOPMOST if enabled else HWND_NOTOPMOST

        user32 = ctypes.windll.user32
        # Explicit argtypes: HWND is a pointer-sized integer on 64-bit Windows,
        # and the magic HWND_TOPMOST/-NOTOPMOST values are negative sentinels.
        user32.SetWindowPos.argtypes = [
            ctypes.c_void_p, ctypes.c_void_p,
            ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
            ctypes.c_uint,
        ]
        user32.SetWindowPos.restype = ctypes.c_int
        ok = user32.SetWindowPos(
            ctypes.c_void_p(int(hwnd)), ctypes.c_void_p(insert_after),
            0, 0, 0, 0, flags,
        )
        return bool(ok)
    except Exception:  # noqa: BLE001
        return False


def _win_set_always_on_top(plugin, enabled=True):
    """Keep the Spyder window above other windows.

    Prefers an in-place toggle — EWMH on X11, SetWindowPos on Windows — so
    repeated focus-driven toggles don't recreate the native window. Falls back
    to Qt's WindowStaysOnTopHint where neither applies (macOS, Wayland).
    """
    import sys

    from qtpy.QtCore import Qt
    win = _main_window(plugin)
    if win is None:
        return {"success": False, "error": "No main window"}
    try:
        enabled = bool(enabled)
        used = "qt"
        try:
            win_id = int(win.winId())
        except Exception:  # noqa: BLE001
            win_id = None
        if win_id and sys.platform == "win32" and _win32_set_topmost(win_id, enabled):
            used = "win32"
        elif win_id and _ewmh_set_above(win_id, enabled):
            used = "ewmh"
        else:
            _set_flag(win, Qt.WindowStaysOnTopHint, enabled)
        return {"success": True, "always_on_top": enabled, "via": used}
    except Exception as exc:  # noqa: BLE001
        return {"success": False, "error": f"{type(exc).__name__}: {exc}"}


def _win_embed(plugin, x=0, y=0, width=1024, height=768,
               frameless=True, alwaysOnTop=True):
    """Configure the window for SONG panel embedding.

    Strip the frame first, then re-apply the geometry — see the FIXUP note
    above: the frame changes the margins and setWindowFlags() resets the
    window, so positioning before the strip would be wrong.
    """
    from qtpy.QtCore import Qt
    win = _main_window(plugin)
    if win is None:
        return {"success": False, "error": "No main window"}
    try:
        # 1. Strip the frame (one setWindowFlags call: it recreates the window).
        #    always-on-top is applied afterwards via EWMH where available, so
        #    it does not need to be part of this flag change.
        _set_flag(win, Qt.FramelessWindowHint, bool(frameless))
        # 2. ... then show and place it, now that the margins are settled.
        win.show()
        try:
            win.raise_()
            win.activateWindow()
        except Exception:  # noqa: BLE001
            pass
        # 3. With no frame, the client rect IS the outer rect: no compensation.
        _apply_bounds(win, x, y, width, height)
        # 4. Stacking state last: EWMH does it in place (no recreation).
        if alwaysOnTop:
            _win_set_always_on_top(plugin, True)
        g = win.frameGeometry()
        return {
            "success": True,
            "embed_config": {
                "x": g.x(), "y": g.y(), "width": g.width(), "height": g.height(),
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
        # One flag change: restoring decorations and clearing the stacking
        # hint in the same setWindowFlags call (each call recreates the window).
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
    "window_set_decorations": _win_set_decorations,
    "window_set_always_on_top": _win_set_always_on_top,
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
            "window.embed", "window.set_position", "window.set_decorations",
            "window.set_always_on_top", "window.release",
        ],
        "spyder.execute": _execute,
        "spyder.list_actions": _list_actions,
        # Window control (used by SONG's native embedding bridge)
        "window.embed": lambda **kw: _win_embed(plugin, **kw),
        "window.set_position": lambda **kw: _win_set_position(plugin, **kw),
        "window.set_decorations": lambda **kw: _win_set_decorations(plugin, **kw),
        "window.set_always_on_top": lambda **kw: _win_set_always_on_top(plugin, **kw),
        "window.release": lambda **kw: _win_release(plugin, **kw),
    }
