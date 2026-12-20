# LibreOffice Bridge API Reference


**Paths:** Examples use `<export_dir>/...` as a placeholder for a directory that exists on the
current machine (e.g. a workspace folder, or the user's Documents). Replace it with a real
absolute path appropriate for the OS — do not write to `/tmp`, which does not exist on Windows.

## Document Operations

### `create_document(doc_type="writer")`
Create a new blank document.

**Parameters:**
- `doc_type` (str): One of `"writer"`, `"calc"`, `"impress"`, `"draw"`

**Returns:** `str` — confirmation message

**Example:**
```python
create_document('writer')   # Blank text document
create_document('calc')     # Blank spreadsheet
create_document('impress')  # Blank presentation
```

---

### `open_document(path)`
Open an existing document. Auto-detects format from extension.

**Parameters:**
- `path` (str): Absolute or relative file path

**Returns:** `str` — confirmation message

**Example:**
```python
open_document('<export_dir>/report.odt')
open_document('<export_dir>/report.docx')
open_document('<export_dir>/data.xlsx')
```

---

### `import_document(path, filter_name=None)`
Open a foreign-format document with an explicit filter hint. Use when auto-detection fails.

**Parameters:**
- `path` (str): File path
- `filter_name` (str, optional): UNO filter name (see Filter Names below)

**Returns:** `str` — confirmation message

**Example:**
```python
import_document('<export_dir>/legacy.doc', 'MS Word 97')
import_document('<export_dir>/data.csv', 'Text - txt - csv (StarCalc)')
```

---

### `insert_document(path)`
Insert another document into the current cursor position.

**Parameters:**
- `path` (str): File path of document to insert

**Returns:** `str` — confirmation message

**Example:**
```python
insert_document('<export_dir>/section2.odt')  # Merges section2 into current doc
```

---

### `save_document(path=None)`
Save the active document. If `path` is given, performs Save As.

**Parameters:**
- `path` (str, optional): Target path for Save As

**Returns:** `str` — confirmation message

**Example:**
```python
save_document()                          # Save in place
save_document('<export_dir>/backup.odt')         # Save As
save_document('<export_dir>/backup.docx')        # Auto-converts format
```

---

### `close_document()`
Close the active document.

**Returns:** `str` — confirmation message

---

## Text Editing (Writer)

### `write_text(text_content)`
Insert text at the end of the document.

**Parameters:**
- `text_content` (str): Text to insert

**Returns:** `str` — character count inserted

**Example:**
```python
write_text("Hello World")
write_text("\n\nThis is a new paragraph.")
```

---

### `get_document_text()`
Extract all plain text from the active document.

**Returns:** `str` — full document text

**Critical:** The AI must call this before editing to "see" the document.

**Example:**
```python
text = get_document_text()
# Returns: "Hello World\n\nThis is a new paragraph."
```

---

### `get_formatted_text()`
Extract text with full formatting as structured data.

**Returns:** `dict` with structure:
```python
{
  "paragraphs": [
    {
      "text": "Hello World",
      "alignment": "center",
      "runs": [
        {
          "text": "Hello ",
          "bold": False,
          "italic": False,
          "size": 12,
          "color": "#000000",
          "font": "Liberation Serif"
        },
        {
          "text": "World",
          "bold": True,
          "italic": False,
          "size": 12,
          "color": "#FF0000",
          "font": "Liberation Serif"
        }
      ]
    }
  ]
}
```

**Alignment values:** `"left"`, `"right"`, `"center"`, `"justify"`

**Color format:** `"#RRGGBB"` hex string

**Example:**
```python
fmt = get_formatted_text()
for para in fmt['paragraphs']:
    print(f"Paragraph: {para['text']}")
    for run in para['runs']:
        if run['bold']:
            print(f"  Bold text: {run['text']}")
```

---

### `get_paragraph(index)`
Extract text of a specific paragraph by index (0-based).

**Parameters:**
- `index` (int): Paragraph index

**Returns:** `str` or `None` if index out of range

**Example:**
```python
para_0 = get_paragraph(0)  # First paragraph
para_1 = get_paragraph(1)  # Second paragraph
```

---

### `get_selection()`
Extract currently selected text.

**Returns:** `str` — selected text, or empty string if nothing selected

**Example:**
```python
selected = get_selection()
if selected:
    print(f"User selected: {selected}")
```

---

## Spreadsheet (Calc)

### `set_cell_value(sheet_name, col, row, value)`
Set a cell value.

**Parameters:**
- `sheet_name` (str): Sheet name (e.g., `"Sheet1"`)
- `col` (int): Column index (0-based, A=0)
- `row` (int): Row index (0-based)
- `value` (str): Value to set (formulas as strings, e.g., `"=SUM(A1:A2)"`)

**Returns:** `str` — confirmation

**Example:**
```python
set_cell_value('Sheet1', 0, 0, 'Revenue')      # A1
set_cell_value('Sheet1', 1, 0, '1000')          # B1
set_cell_value('Sheet1', 2, 0, '=SUM(A1:B1)')  # C1 formula
```

---

### `get_cell_value(sheet_name, col, row)`
Read a cell value.

**Parameters:**
- `sheet_name` (str): Sheet name
- `col` (int): Column index
- `row` (int): Row index

**Returns:** `str` — cell content as string

**Example:**
```python
val = get_cell_value('Sheet1', 0, 0)  # Read A1
```

---

### `list_sheets()`
Return list of sheet names.

**Returns:** `list[str]`

**Example:**
```python
sheets = list_sheets()  # ['Sheet1', 'Sheet2']
```

---

## Export

### `export_pdf(path)`
Export active document as PDF.

**Parameters:**
- `path` (str): Output file path

**Returns:** `str` — confirmation

**Example:**
```python
export_pdf('<export_dir>/report.pdf')
```

---

### `export_docx(path)`
Export active document as DOCX.

**Parameters:**
- `path` (str): Output file path

**Returns:** `str` — confirmation

**Example:**
```python
export_docx('<export_dir>/report.docx')
```

---

## Window Control

### `bring_to_front()`
Bring LibreOffice window to foreground.

**Returns:** `str` — confirmation

---

### `set_window_geometry(x, y, w, h)`
Move/resize the LibreOffice window.

**Parameters:**
- `x`, `y` (int): Screen position in pixels
- `w`, `h` (int): Width and height in pixels

**Returns:** `str` — confirmation

**Example:**
```python
set_window_geometry(100, 100, 800, 600)
```

---

### `is_window_visible()`
Check if LibreOffice window is visible.

**Returns:** `bool`

---

## Filter Names

Common UNO filter names for `import_document()` and `save_document()`:

| Format | Filter Name |
|--------|-------------|
| ODT (Writer) | `writer8` |
| DOCX | `MS Word 2007 XML` |
| DOC (legacy) | `MS Word 97` |
| PDF | `writer_pdf_Export` |
| ODS (Calc) | `calc8` |
| XLSX | `MS Excel 2007 XML` |
| XLS (legacy) | `MS Excel 97` |
| ODP (Impress) | `impress8` |
| PPTX | `Impress MS PowerPoint 2007 XML` |
| HTML | `HTML:UTF8` |
| RTF | `Rich Text Format` |
| CSV | `Text - txt - csv (StarCalc)` |
| TXT | `Text` |

---

## Error Handling

All functions return strings on success. On failure, they raise `RuntimeError` with a descriptive message.

Common errors:
- `"Not connected to LibreOffice"` — Bridge hasn't connected yet
- `"No active document"` — Call `create_document()` or `open_document()` first
- `"LibreOffice not found"` — soffice not installed or not on PATH

---

## UNO Service Names

For advanced use (accessed via `_desktop` and `_local_context`):

| Service | Purpose |
|---------|---------|
| `com.sun.star.frame.Desktop` | Document management |
| `com.sun.star.document.FilterFactory` | Filter enumeration |
| `com.sun.star.beans.Introspection` | Object introspection |
| `com.sun.star.script.provider.ScriptProvider` | Macro execution |

---

## Internal References

The following are available in the bridge namespace for advanced scripting:

- `_desktop` — `com.sun.star.frame.Desktop` instance
- `_local_context` — UNO component context

**Example advanced use:**
```python
# List all available filters
ff = _local_context.ServiceManager.createInstance("com.sun.star.document.FilterFactory")
names = ff.getElementNames()
```
