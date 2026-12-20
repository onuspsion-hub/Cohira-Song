# LibreOffice Song Tool

A SONG-integrated bridge for [LibreOffice](https://www.libreoffice.org/) — the open-source office suite with word processing, spreadsheets, presentations, and document conversion. Control LibreOffice programmatically via JSON-RPC 2.0 HTTP, with all commands executing through UNO on LibreOffice's main thread.

**Verified against:** LibreOffice 24.x (Linux Flatpak / system package)

---

## Architecture

```
SONG (JSON-RPC client)
    │
    ▼ HTTP :7330+
libreoffice_bridge.py  ←── SONG child process (this tool)
    │
    ├─ Launches soffice subprocess with UNO socket acceptor
    │
    ▼ TCP :2002 (UNO)
LibreOffice (soffice)  ←── Runs as visible window
    │
    ▼ Python eval() via pyuno
UNO API (com.sun.star.*)
```

**Single process, dual connection:**
1. `libreoffice_bridge.py` — SONG's entry point. Starts LibreOffice with a UNO socket acceptor, connects via pyuno, and exposes a JSON-RPC HTTP server.
2. LibreOffice — The actual office suite. Runs as a visible window. The bridge sends Python code that executes UNO commands on the GUI thread.

---

## File Structure

```
libreoffice_song_tool/
│
├── libreoffice_bridge.py      # SONG entry point — JSON-RPC HTTP server + LibreOffice launcher + UNO wrapper functions
├── song_bridge.py             # Generic KairoBridge-compatible TCP bridge (reused from other tools)
│
├── requirements.txt           # Python dependencies (none strictly required; optional unotools)
├── bridge_context.json         # SONG bridge context manifest (auto-loaded)
│
└── tooldocs/
    ├── README.md              # This file
    ├── libreoffice_reference.md    # Complete API reference (all 20+ functions)
    └── libreoffice_examples.md     # 11 verified example workflows
```

---

## Prerequisites

- **LibreOffice** must be installed system-wide (not a portable install)
- The `soffice` executable must be discoverable at a standard location or on PATH:

| Platform | Typical Path |
|----------|-------------|
| Linux (apt/dnf) | `/usr/lib/libreoffice/program/soffice` |
| Linux (Flatpak) | `/var/lib/flatpak/app/org.libreoffice.LibreOffice/...` |
| macOS | `/Applications/LibreOffice.app/Contents/MacOS/soffice` |
| Windows | `C:\Program Files\LibreOffice\program\soffice.exe` |

**Install LibreOffice:**
```bash
# Linux
sudo apt install libreoffice        # Debian/Ubuntu
sudo dnf install libreoffice        # Fedora

# macOS
brew install --cask libreoffice

# Windows
# Download from https://www.libreoffice.org/
```

---

## Installation

No installation required for the bridge itself — SONG launches `libreoffice_bridge.py` as a child process. Just ensure LibreOffice is installed and the tool directory is registered with SONG.

### Register with SONG

The `libreoffice_bridge.py` file is SONG's entry point. Ensure SONG's tool registry points to it:

```json
{
  "application": "LibreOffice",
  "id": "libreoffice",
  "entry": "libreoffice_bridge.py"
}
```

SONG will launch the adapter as a child process. The adapter then:
1. Finds the `soffice` executable
2. Launches LibreOffice with a UNO socket acceptor on port 2002
3. Connects via pyuno
4. Starts its own JSON-RPC HTTP server on the assigned SONG port

---

## API Overview

All wrapper functions return a string on success or raise `RuntimeError` on failure.

### Document Operations
- `create_document(doc_type="writer")` — Create blank document (`writer`, `calc`, `impress`, `draw`)
- `open_document(path)` — Open existing document (auto-detects format)
- `import_document(path, filter_name=None)` — Open with explicit filter hint
- `insert_document(path)` — Insert another document at cursor position
- `save_document(path=None)` — Save in place or Save As
- `close_document()` — Close active document

### Text Editing (Writer)
- `write_text(text_content)` — Insert text at current cursor position
- `get_document_text()` — Extract all plain text (**critical: read before editing**)
- `get_formatted_text()` — Extract text with full formatting (alignment, bold, italic, font, size, color)
- `get_paragraph(index)` — Get text of specific paragraph (0-based)
- `get_selection()` — Get currently selected text

### Spreadsheet (Calc)
- `set_cell_value(sheet_name, col, row, value)` — Set cell value (formulas as strings)
- `get_cell_value(sheet_name, col, row)` — Read cell value
- `list_sheets()` — Get all sheet names

### Export
- `export_pdf(path)` — Export as PDF
- `export_docx(path)` — Export as DOCX

### Window Control
- `bring_to_front()` — Focus LibreOffice window
- `set_window_geometry(x, y, w, h)` — Move/resize window
- `is_window_visible()` — Check visibility

### Raw Execution
- `execute_code(code)` — Execute arbitrary Python in LibreOffice's namespace

See `tooldocs/libreoffice_reference.md` for full signatures and `tooldocs/libreoffice_examples.md` for 11 verified workflows.

---

## Critical Rules

1. **Always read first** — You are blind to the document. Call `get_document_text()` before every edit.
2. **Create or open before editing** — Functions error with "No active document" if nothing is open.
3. **Save frequently** — `save_document()` is cheap. Use it after significant changes.
4. **Spreadsheet formulas are strings** — Pass `=SUM(A1:A10)` as a string to `set_cell_value()`.
5. **Window positioning** — Call `bring_to_front()` after `create_document()` so the user sees the new document.
6. **UNO services** — Advanced users can access `_desktop` and `_local_context` for direct UNO scripting.

---

## Ports & Environment

| Variable | Default | Purpose |
|----------|---------|---------|
| `SONG_BRIDGE_PORT` | 7330+ | JSON-RPC HTTP server (adapter → SONG, dynamically assigned) |
| `UNO_PORT` | 2002 | Internal UNO socket (adapter → LibreOffice) |
| `SOFFICE_PATH` | auto-detected | Path to `soffice` executable |

The adapter monitors the LibreOffice process. If LibreOffice crashes, the adapter exits and SONG restarts it.

---

## Troubleshooting

### "LibreOffice not found"
- Install LibreOffice or set `SOFFICE_PATH` environment variable
- Check that `soffice` is at one of the standard paths listed above

### "Connection refused" or "soffice did not open UNO socket"
- Wait 5–10 seconds after activation for LibreOffice to start
- Check if port 2002 is already in use: `lsof -i :2002`
- Kill any stale soffice processes: `pkill soffice`

### "No active document"
- Call `create_document()` or `open_document()` before editing

### Window doesn't appear
- Ensure soffice isn't already running with `--headless`
- The bridge launches in visible mode (no `--headless` flag)

### Changes not visible
- The AI may not have re-read the document — ask it to `get_document_text()` first
- Remember: you are blind to the document. Always read before editing.

### Permission denied (Linux)
- Ensure LibreOffice is installed for your user
- Flatpak/Snap may need additional permissions to access files

---

## Supported Formats

**Open/Save:** ODT, DOCX, ODS, XLSX, ODP, PPTX, RTF, HTML, TXT, CSV  
**Export:** PDF, DOCX, XLSX, PPTX  
**Import:** Any format LibreOffice supports (100+ formats)

---

## Development

### Testing the Bridge Locally

```bash
cd /path/to/libreoffice_song_tool
python3 -c "
import libreoffice_bridge as lb
print('Module loaded successfully')
print('Functions:', [n for n in dir(lb) if not n.startswith('_')])
"
```

### Testing UNO Connection

The wrapper functions require LibreOffice to be running. They can be tested by:
1. Starting LibreOffice manually with UNO acceptor:
   ```bash
   soffice --accept='socket,host=localhost,port=2002;urp;' --norestore --nologo
   ```
2. Running `libreoffice_bridge.py` directly
3. Connecting to the JSON-RPC HTTP endpoint

### Regenerating Documentation

The `tooldocs/` Markdown files are the source of truth for the SONG system prompt. Update them when adding new wrapper functions, then update `bridge_context.json` to reflect the new API.

---

## License

Same as the SONG project. LibreOffice itself is licensed under MPLv2 / LGPLv3+.
