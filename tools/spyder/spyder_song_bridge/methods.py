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
import time
from typing import Any, Dict, List, Optional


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

def _editor_open_file(plugin, filename=None, path=None):
    editor = _editor(plugin)
    if editor is None:
        return {"error": "Editor plugin not available"}
    target = filename or path
    if not target:
        return {"error": "filename required"}
    editor.open_file(target)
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
    return {"filename": editor.get_current_filename(), "text": codeeditor.get_text()}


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


def _editor_save(plugin, filename=None):
    editor = _editor(plugin)
    if editor is None:
        return {"error": "Editor plugin not available"}
    if filename:
        codeeditor = editor.get_codeeditor_for_filename(filename)
        if codeeditor is None:
            return {"error": f"File not open: {filename}"}
        editor.set_current_filename(filename)
    editor.save()
    return {"success": True, "filename": editor.get_current_filename()}


def _editor_get_cursor(plugin):
    codeeditor = _current_editor(plugin)
    if codeeditor is None:
        return {"error": "No editor open"}
    return {"line": codeeditor.get_cursor_line_number(), "position": codeeditor.get_position()}


def _editor_set_cursor(plugin, line=None, column=None):
    codeeditor = _current_editor(plugin)
    if codeeditor is None:
        return {"error": "No editor open"}
    line = int(line or 1)
    column = int(column or 0)
    codeeditor.set_cursor_position(line, column)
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

def _collect_iopub(shell, msg_id, timeout=60.0):
    """Collect iopub messages for a kernel execute until status idle."""
    client = shell.kernel_client
    if client is None:
        return {"error": "No kernel client"}
    iopub = client.iopub_channel
    deadline = time.time() + timeout
    text_parts = []
    result = None
    error = None
    data = None
    while time.time() < deadline:
        try:
            msg = iopub.get_msg(timeout=1.0)
        except Exception:
            continue
        if msg.get("parent_header", {}).get("msg_id") != msg_id:
            continue
        msg_type = msg.get("msg_type")
        content = msg.get("content", {})
        if msg_type == "stream":
            text_parts.append(content.get("text", ""))
        elif msg_type == "execute_result":
            result = content.get("data", {})
            text_parts.append(content.get("data", {}).get("text/plain", ""))
        elif msg_type == "display_data":
            data = content.get("data", {})
        elif msg_type == "error":
            error = "\n".join(content.get("traceback", []))
        elif msg_type == "status" and content.get("execution_state") == "idle":
            break
    return {
        "text": "".join(text_parts),
        "result": result,
        "data": data,
        "error": error,
    }


def _console_execute(plugin, code=None, silent=False, timeout=60.0):
    shell = _current_shell(plugin)
    if shell is None:
        return {"error": "No IPython console available. Start one first."}
    if not code:
        return {"error": "code required"}
    client = shell.kernel_client
    if client is None:
        return {"error": "No kernel client"}
    msg_id = client.execute(str(code), silent=bool(silent))
    return _collect_iopub(shell, msg_id, timeout=float(timeout))


def _console_get_value(plugin, name=None):
    shell = _current_shell(plugin)
    if shell is None:
        return {"error": "No IPython console available"}
    if not name:
        return {"error": "name required"}
    # get_value is async (returns via callback); use silent_execute + repr instead
    # for a synchronous, reliable read.
    code = f"import json; print(json.dumps(repr({name})))"
    out = _console_execute(plugin, code=code, silent=True)
    if out.get("error"):
        return out
    text = out.get("text", "").strip()
    return {"name": name, "repr": text}


def _console_restart(plugin):
    console = _console(plugin)
    if console is None:
        return {"error": "IPython console plugin not available"}
    console.restart_kernel()
    return {"success": True}


def _console_run_file(plugin, filename=None):
    console = _console(plugin)
    if console is None:
        return {"error": "IPython console plugin not available"}
    if not filename:
        return {"error": "filename required"}
    console.run_script(filename)
    return {"success": True, "filename": filename}


def _console_run_cell(plugin):
    console = _console(plugin)
    if console is None:
        return {"error": "IPython console plugin not available"}
    console.run_cell()
    return {"success": True}


def _console_run_selection(plugin):
    console = _console(plugin)
    if console is None:
        return {"error": "IPython console plugin not available"}
    console.run_selection()
    return {"success": True}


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
    return _console_execute(plugin, code=code, silent=True)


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

def _debug_file(plugin, filename=None):
    debugger = _debugger(plugin)
    if debugger is None:
        return {"error": "Debugger plugin not available"}
    if not filename:
        filename = debugger.get_current_filename()
    if not filename:
        return {"error": "filename required"}
    debugger.debug_file(filename)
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

def _profile_file(plugin, filename=None):
    profiler = _profiler(plugin)
    if profiler is None:
        return {"error": "Profiler plugin not available"}
    if not filename:
        filename = profiler.get_current_filename()
    if not filename:
        return {"error": "filename required"}
    profiler.profile_file(filename)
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
            ],
            "transport": ["http"],
        }

    return {
        "rpc.ping": _ping,
        "rpc.discover": _discover,
        "rpc.list_methods": lambda: ["rpc.ping", "rpc.discover", "rpc.list_methods", "spyder.execute", "spyder.list_actions"],
        "spyder.execute": _execute,
        "spyder.list_actions": _list_actions,
    }
