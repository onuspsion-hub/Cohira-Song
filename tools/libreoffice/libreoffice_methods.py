# -*- coding: utf-8 -*-
"""
libreoffice_methods.py — LibreOffice UNO API wrappers for the SONG JSON-RPC bridge.

Every wrapper returns a structured dict:
    {"success": bool, "result": any, "error": str or None}

A single unified entry point `libreoffice.execute(action, params)` dispatches to
these wrappers, so SONG sees ONE tool instead of 20+ individual methods.

LibreOffice is controlled via UNO (pyuno) from an external Python process, so
there is no GUI main-thread constraint — UNO calls are remote procedure calls
over a socket and are safe to invoke from the HTTP worker thread.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional

# ── UNO connection state (shared with the launcher) ──
_desktop = None
_local_context = None


def _ensure_uno_path():
    """Add LibreOffice's bundled pyuno path to sys.path if needed.

    pyuno ships inside LibreOffice's own program directory. On Windows that is
    next to soffice.exe; on macOS it is inside the app bundle; on Linux it is
    one of the well-known program directories.
    """
    import sys as _sys

    candidates = []

    # Derive from the resolved soffice path (SONG injects SOFFICE_PATH).
    soffice = os.environ.get("SOFFICE_PATH")
    if soffice:
        program = Path(soffice).resolve().parent
        candidates.append(str(program))

    if _sys.platform.startswith("win"):
        candidates += [
            r"C:\Program Files\LibreOffice\program",
            r"C:\Program Files (x86)\LibreOffice\program",
        ]
    elif _sys.platform == "darwin":
        candidates += [
            "/Applications/LibreOffice.app/Contents/Resources/python",
            "/Applications/LibreOffice.app/Contents/Resources",
        ]
    else:
        candidates += [
            "/usr/lib/python3/dist-packages",
            "/usr/lib/libreoffice/program",
            "/usr/lib64/libreoffice/program",
            "/opt/libreoffice/program",
        ]

    for p in candidates:
        if p not in _sys.path and Path(p).exists():
            _sys.path.insert(0, p)


def connect(port: int = 2002, host: str = "localhost") -> None:
    """Connect to a running soffice instance via UNO/pyuno."""
    global _desktop, _local_context

    _ensure_uno_path()

    # Try officehelper first (simpler API)
    try:
        import officehelper
        _local_context = officehelper.bootstrap()
        smgr = _local_context.ServiceManager
        _desktop = smgr.createInstanceWithContext("com.sun.star.frame.Desktop", _local_context)
        return
    except ImportError:
        pass
    except Exception:
        pass

    # Fall back to manual UNO resolver
    import uno
    _local_context = uno.getComponentContext()
    resolver = _local_context.ServiceManager.createInstanceWithContext(
        "com.sun.star.bridge.UnoUrlResolver", _local_context)
    url = f"uno:socket,host={host},port={port};urp;StarOffice.ComponentContext"
    ctx = resolver.resolve(url)
    smgr = ctx.ServiceManager
    _desktop = smgr.createInstanceWithContext("com.sun.star.frame.Desktop", ctx)


# ═══════════════════════════════════════════════════════════════════════════════
#  RESULT HELPERS
# ═══════════════════════════════════════════════════════════════════════════════

def _ok(result: Any = None) -> dict:
    return {"success": True, "result": result, "error": None}


def _err(msg: str) -> dict:
    return {"success": False, "result": None, "error": msg}


# ═══════════════════════════════════════════════════════════════════════════════
#  UNO HELPERS
# ═══════════════════════════════════════════════════════════════════════════════

def _get_active_doc():
    """Return the currently active document component."""
    if _desktop is None:
        raise RuntimeError("Not connected to LibreOffice")
    doc = _desktop.getCurrentComponent()
    if doc is None:
        raise RuntimeError("No active document")
    return doc


def _make_props(**kwargs):
    """Build a tuple of PropertyValue for UNO calls."""
    from com.sun.star.beans import PropertyValue
    props = []
    for k, v in kwargs.items():
        p = PropertyValue()
        p.Name = k
        p.Value = v
        props.append(p)
    return tuple(props)


def _get_window():
    """Get the UNO window of the active frame."""
    if _desktop is None:
        return None
    frame = _desktop.getCurrentFrame()
    if frame is None:
        return None
    return frame.getContainerWindow()


# ═══════════════════════════════════════════════════════════════════════════════
#  DOCUMENT OPERATIONS
# ═══════════════════════════════════════════════════════════════════════════════

def create_document(doc_type: str = "writer") -> dict:
    """Create a new blank document (writer, calc, impress, or draw)."""
    try:
        factories = {
            "writer": "private:factory/swriter",
            "calc": "private:factory/scalc",
            "impress": "private:factory/simpress",
            "draw": "private:factory/sdraw",
        }
        url = factories.get(doc_type, factories["writer"])
        _desktop.loadComponentFromURL(url, "_blank", 0, ())
        return _ok({"doc_type": doc_type})
    except Exception as e:
        return _err(str(e))


def open_document(path: str) -> dict:
    """Open an existing document (any format). Auto-detects filter."""
    try:
        abs_path = Path(path).resolve().as_uri()
        _desktop.loadComponentFromURL(abs_path, "_blank", 0, ())
        return _ok({"path": path})
    except Exception as e:
        return _err(str(e))


def import_document(path: str, filter_name: Optional[str] = None) -> dict:
    """Open a foreign-format document with an explicit filter hint."""
    try:
        abs_path = Path(path).resolve().as_uri()
        if filter_name:
            props = _make_props(FilterName=filter_name)
            _desktop.loadComponentFromURL(abs_path, "_blank", 0, props)
        else:
            _desktop.loadComponentFromURL(abs_path, "_blank", 0, ())
        return _ok({"path": path})
    except Exception as e:
        return _err(str(e))


def insert_document(path: str) -> dict:
    """Insert another document into the current cursor position."""
    try:
        doc = _get_active_doc()
        text = doc.getText()
        cursor = text.createTextCursor()
        abs_path = Path(path).resolve().as_uri()
        text.insertDocumentFromURL(cursor, abs_path, ())
        return _ok({"path": path})
    except Exception as e:
        return _err(str(e))


def save_document(path: Optional[str] = None) -> dict:
    """Save the active document. If path given, save-as."""
    try:
        doc = _get_active_doc()
        if path:
            abs_path = Path(path).resolve().as_uri()
            doc.storeToURL(abs_path, ())
            return _ok({"path": path})
        else:
            doc.store()
            return _ok({"saved": True})
    except Exception as e:
        return _err(str(e))


def close_document() -> dict:
    """Close the active document."""
    try:
        doc = _get_active_doc()
        doc.close(True)
        return _ok({"closed": True})
    except Exception as e:
        return _err(str(e))


# ═══════════════════════════════════════════════════════════════════════════════
#  TEXT EDITING (Writer)
# ═══════════════════════════════════════════════════════════════════════════════

def write_text(text_content: str) -> dict:
    """Insert text at the current cursor position."""
    try:
        doc = _get_active_doc()
        text = doc.getText()
        cursor = text.getEnd()
        text.insertString(cursor, text_content, 0)
        return _ok({"inserted": len(text_content)})
    except Exception as e:
        return _err(str(e))


def get_document_text() -> dict:
    """Extract all plain text from the active document."""
    try:
        doc = _get_active_doc()
        text = doc.getText()
        return _ok(text.getString())
    except Exception as e:
        return _err(str(e))


def get_formatted_text() -> dict:
    """Extract text with formatting as structured data."""
    try:
        doc = _get_active_doc()
        text = doc.getText()
        enum = text.createEnumeration()
        paragraphs = []

        while enum.hasMoreElements():
            para = enum.nextElement()
            para_data = {"text": "", "alignment": "left", "runs": []}

            try:
                align = para.getPropertyValue("ParaAdjust")
                aligns = {0: "left", 1: "right", 2: "center", 3: "justify"}
                para_data["alignment"] = aligns.get(align, "left")
            except Exception:
                pass

            para_enum = para.createEnumeration()
            while para_enum.hasMoreElements():
                portion = para_enum.nextElement()
                run_text = portion.getString()
                if not run_text:
                    continue

                run = {"text": run_text}
                try:
                    run["bold"] = portion.getPropertyValue("CharWeight") >= 150.0
                except Exception:
                    run["bold"] = False
                try:
                    run["italic"] = portion.getPropertyValue("CharPosture") == 2
                except Exception:
                    run["italic"] = False
                try:
                    run["size"] = portion.getPropertyValue("CharHeight")
                except Exception:
                    run["size"] = 12
                try:
                    color = portion.getPropertyValue("CharColor")
                    run["color"] = f"#{color & 0xFFFFFF:06X}"
                except Exception:
                    run["color"] = "#000000"
                try:
                    run["font"] = portion.getPropertyValue("CharFontName")
                except Exception:
                    run["font"] = ""

                para_data["runs"].append(run)
                para_data["text"] += run_text

            paragraphs.append(para_data)

        return _ok({"paragraphs": paragraphs})
    except Exception as e:
        return _err(str(e))


def get_paragraph(index: int) -> dict:
    """Extract text of a specific paragraph by index."""
    try:
        doc = _get_active_doc()
        text = doc.getText()
        enum = text.createEnumeration()
        i = 0
        while enum.hasMoreElements():
            para = enum.nextElement()
            if i == index:
                return _ok(para.getString())
            i += 1
        return _ok(None)
    except Exception as e:
        return _err(str(e))


def get_selection() -> dict:
    """Extract currently selected text."""
    try:
        doc = _get_active_doc()
        controller = doc.getCurrentController()
        selection = controller.getSelection()
        return _ok(selection.getString())
    except Exception as e:
        return _err(str(e))


# ═══════════════════════════════════════════════════════════════════════════════
#  SPREADSHEET (Calc)
# ═══════════════════════════════════════════════════════════════════════════════

def set_cell_value(sheet_name: str, col: int, row: int, value: str) -> dict:
    """Set a cell value in a Calc spreadsheet."""
    try:
        doc = _get_active_doc()
        sheets = doc.getSheets()
        sheet = sheets.getByName(sheet_name)
        cell = sheet.getCellByPosition(col, row)
        cell.setString(str(value))
        return _ok({"sheet": sheet_name, "col": col, "row": row, "value": str(value)})
    except Exception as e:
        return _err(str(e))


def get_cell_value(sheet_name: str, col: int, row: int) -> dict:
    """Read a cell value from a Calc spreadsheet."""
    try:
        doc = _get_active_doc()
        sheets = doc.getSheets()
        sheet = sheets.getByName(sheet_name)
        cell = sheet.getCellByPosition(col, row)
        return _ok(cell.getString())
    except Exception as e:
        return _err(str(e))


def list_sheets() -> dict:
    """Return list of sheet names in the active Calc document."""
    try:
        doc = _get_active_doc()
        sheets = doc.getSheets()
        names = []
        for i in range(sheets.getCount()):
            names.append(sheets.getByIndex(i).getName())
        return _ok(names)
    except Exception as e:
        return _err(str(e))


# ═══════════════════════════════════════════════════════════════════════════════
#  EXPORT
# ═══════════════════════════════════════════════════════════════════════════════

def export_pdf(path: str) -> dict:
    """Export the active document as PDF."""
    try:
        doc = _get_active_doc()
        abs_path = Path(path).resolve().as_uri()
        props = _make_props(FilterName="writer_pdf_Export", Overwrite=True)
        doc.storeToURL(abs_path, props)
        return _ok({"path": path, "format": "PDF"})
    except Exception as e:
        return _err(str(e))


def export_docx(path: str) -> dict:
    """Export the active document as DOCX."""
    try:
        doc = _get_active_doc()
        abs_path = Path(path).resolve().as_uri()
        props = _make_props(FilterName="MS Word 2007 XML", Overwrite=True)
        doc.storeToURL(abs_path, props)
        return _ok({"path": path, "format": "DOCX"})
    except Exception as e:
        return _err(str(e))


# ═══════════════════════════════════════════════════════════════════════════════
#  WINDOW CONTROL (for SONG panel embedding)
# ═══════════════════════════════════════════════════════════════════════════════

def window_get_geometry() -> dict:
    """Get the LibreOffice window geometry."""
    try:
        win = _get_window()
        if win is None:
            return _err("No window available")
        rect = win.getPosSize()
        return _ok({"x": rect.X, "y": rect.Y, "width": rect.Width, "height": rect.Height})
    except Exception as e:
        return _err(str(e))


def window_set_position(x: int = 0, y: int = 0, width: int = 1024, height: int = 768) -> dict:
    """Move and resize the LibreOffice window."""
    try:
        win = _get_window()
        if win is None:
            return _err("No window available")
        win.setPosSize(int(x), int(y), int(width), int(height), 15)
        return _ok({"x": x, "y": y, "width": width, "height": height})
    except Exception as e:
        return _err(str(e))


def window_set_decorations(hidden: bool = False) -> dict:
    """Show or hide window decorations (no-op — UNO does not expose this)."""
    return _ok({"decorations_hidden": hidden, "note": "UNO does not expose window decorations"})


def window_set_always_on_top(enabled: bool = True) -> dict:
    """Keep the window on top (no-op — UNO does not expose this)."""
    return _ok({"always_on_top": enabled, "note": "UNO does not expose always-on-top"})


def window_embed(x: int = 0, y: int = 0, width: int = 1024, height: int = 768,
                 frameless: bool = True, alwaysOnTop: bool = True) -> dict:
    """Configure the window for panel embedding (position + bring to front)."""
    result = {"success": True, "embed_config": {
        "x": x, "y": y, "width": width, "height": height,
        "frameless": frameless, "alwaysOnTop": alwaysOnTop,
    }}
    pos = window_set_position(x, y, width, height)
    if not pos.get("success"):
        result["position_error"] = pos.get("error")
    try:
        win = _get_window()
        if win is not None:
            win.toFront()
    except Exception as e:
        result["focus_error"] = str(e)
    return result


def window_release() -> dict:
    """Restore the window to normal state (no-op for LibreOffice)."""
    return _ok({"released": True})


def bring_to_front() -> dict:
    """Bring the LibreOffice window to the foreground."""
    try:
        win = _get_window()
        if win is None:
            return _err("No window available")
        win.toFront()
        return _ok({"action": "bring_to_front"})
    except Exception as e:
        return _err(str(e))


def is_window_visible() -> dict:
    """Check if the LibreOffice window is visible."""
    try:
        win = _get_window()
        if win is None:
            return _ok(False)
        return _ok(win.isVisible())
    except Exception as e:
        return _err(str(e))


# ═══════════════════════════════════════════════════════════════════════════════
#  UNIFIED EXECUTION DISPATCHER
# ═══════════════════════════════════════════════════════════════════════════════

_ALL_METHODS = None


def _get_all_methods_cached():
    """Return the full method table, building it once and caching."""
    global _ALL_METHODS
    if _ALL_METHODS is None:
        _ALL_METHODS = get_all_methods()
    return _ALL_METHODS


def execute(action, params=None):
    """Unified entry point for all LibreOffice operations.

    This is the single method exposed to SONG. The LLM (or a human) calls it
    with an `action` name and a `params` dict, and it dispatches to the
    correct wrapper function.

    Args:
        action: The operation name, e.g. "create_document", "write_text", "get_document_text".
                May be given with or without the "libreoffice." prefix.
        params: Optional dict of keyword arguments for the action.

    Returns:
        The result of the action, or a structured error dict.
    """
    if params is None:
        params = {}

    if not isinstance(action, str) or not action:
        return {
            "error": "Invalid action: must be a non-empty string",
            "hint": "Call libreoffice.list_actions to see available operations",
        }

    action = action.strip()
    if action.startswith("libreoffice."):
        action = action[len("libreoffice."):]

    methods = _get_all_methods_cached()

    fn = methods.get("libreoffice." + action)
    if fn is None:
        fn = methods.get(action)

    if fn is None:
        suggestions = [m[len("libreoffice."):] for m in methods if m.startswith("libreoffice.")]
        close = [s for s in suggestions if action in s or s in action][:5]
        hint = f"Unknown action '{action}'."
        if close:
            hint += f" Did you mean: {', '.join(close)}?"
        else:
            hint += " Call libreoffice.list_actions to see all available operations."
        return {"error": f"Unknown action: {action}", "hint": hint}

    try:
        if isinstance(params, dict):
            return fn(**params)
        elif isinstance(params, (list, tuple)):
            return fn(*params)
        else:
            return fn(params)
    except TypeError as e:
        return {
            "error": f"Invalid parameters for '{action}': {e}",
            "hint": "Check the parameter names and types in the reference docs",
        }
    except Exception as e:
        return {
            "error": f"{type(e).__name__}: {e}",
            "action": action,
            "hint": "See libreoffice_reference.md for correct usage",
        }


def list_actions():
    """Return a list of all available action names (without the 'libreoffice.' prefix)."""
    methods = _get_all_methods_cached()
    return sorted(m[len("libreoffice."):] for m in methods if m.startswith("libreoffice."))


def get_all_methods():
    """Return a dict of {method_name: callable} for JSON-RPC registration."""
    return {
        # Document operations
        "libreoffice.create_document": create_document,
        "libreoffice.open_document": open_document,
        "libreoffice.import_document": import_document,
        "libreoffice.insert_document": insert_document,
        "libreoffice.save_document": save_document,
        "libreoffice.close_document": close_document,
        # Text editing (Writer)
        "libreoffice.write_text": write_text,
        "libreoffice.get_document_text": get_document_text,
        "libreoffice.get_formatted_text": get_formatted_text,
        "libreoffice.get_paragraph": get_paragraph,
        "libreoffice.get_selection": get_selection,
        # Spreadsheet (Calc)
        "libreoffice.set_cell_value": set_cell_value,
        "libreoffice.get_cell_value": get_cell_value,
        "libreoffice.list_sheets": list_sheets,
        # Export
        "libreoffice.export_pdf": export_pdf,
        "libreoffice.export_docx": export_docx,
        # Window control
        "libreoffice.bring_to_front": bring_to_front,
        "libreoffice.is_window_visible": is_window_visible,
        "libreoffice.window.get_geometry": window_get_geometry,
        "libreoffice.window.set_position": window_set_position,
        "libreoffice.window.set_decorations": window_set_decorations,
        "libreoffice.window.set_always_on_top": window_set_always_on_top,
        "libreoffice.window.embed": window_embed,
        "libreoffice.window.release": window_release,
    }


def get_public_methods():
    """Return the public JSON-RPC method table exposed to SONG.

    This is intentionally a SINGLE method (`libreoffice.execute`) plus a few
    meta/helper methods, so SONG shows ONE tool entry instead of 20+.

    Window-control methods are also exposed (without the "libreoffice." prefix)
    so SONG's native-embedding bridge can dock/undock the LibreOffice window.
    """
    return {
        "libreoffice.execute": execute,
        "libreoffice.list_actions": list_actions,
        # Window control (used by SONG's native embedding bridge)
        "window.set_position": window_set_position,
        "window.set_decorations": window_set_decorations,
        "window.set_always_on_top": window_set_always_on_top,
        "window.embed": window_embed,
        "window.release": window_release,
    }
