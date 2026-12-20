# LibreOffice Bridge — Practical Examples


**Paths:** Examples use `<export_dir>/...` as a placeholder for a directory that exists on the
current machine (e.g. a workspace folder, or the user's Documents). Replace it with a real
absolute path appropriate for the OS — do not write to `/tmp`, which does not exist on Windows.

## EXAMPLE 1 — Create and Save a Writer Document

```python
create_document('writer')
write_text("Project Report\n\n")
write_text("This document outlines the Q3 objectives.\n")
write_text("Key milestones include:\n")
write_text("- Launch beta version\n")
write_text("- User testing phase\n")
write_text("- Production release\n\n")
write_text("Prepared by the Engineering Team.")
bring_to_front()
save_document('<export_dir>/project_report.odt')
```

---

## EXAMPLE 2 — Build a Spreadsheet with Formulas

```python
create_document('calc')

# Headers
set_cell_value('Sheet1', 0, 0, 'Item')
set_cell_value('Sheet1', 1, 0, 'Q1')
set_cell_value('Sheet1', 2, 0, 'Q2')
set_cell_value('Sheet1', 3, 0, 'Total')

# Data rows
set_cell_value('Sheet1', 0, 1, 'Revenue')
set_cell_value('Sheet1', 1, 1, '10000')
set_cell_value('Sheet1', 2, 1, '15000')
set_cell_value('Sheet1', 3, 1, '=B2+C2')

set_cell_value('Sheet1', 0, 2, 'Expenses')
set_cell_value('Sheet1', 1, 2, '5000')
set_cell_value('Sheet1', 2, 2, '7000')
set_cell_value('Sheet1', 3, 2, '=B3+C3')

set_cell_value('Sheet1', 0, 3, 'Profit')
set_cell_value('Sheet1', 1, 3, '=B2-B3')
set_cell_value('Sheet1', 2, 3, '=C2-C3')
set_cell_value('Sheet1', 3, 3, '=D2-D3')

bring_to_front()
save_document('<export_dir>/budget.ods')
```

---

## EXAMPLE 3 — Convert ODT to PDF

```python
# Open existing document
open_document('<export_dir>/project_report.odt')

# Export as PDF
export_pdf('<export_dir>/project_report.pdf')

# Also export as DOCX for sharing
export_docx('<export_dir>/project_report.docx')

print("Conversion complete")
```

---

## EXAMPLE 4 — Batch Convert Files

```python
import os

files_to_convert = [
    '<export_dir>/doc1.odt',
    '<export_dir>/doc2.odt',
    '<export_dir>/doc3.odt',
]

for filepath in files_to_convert:
    if os.path.exists(filepath):
        open_document(filepath)
        pdf_path = filepath.replace('.odt', '.pdf')
        export_pdf(pdf_path)
        print(f"Converted: {filepath} -> {pdf_path}")
    else:
        print(f"Skipped (not found): {filepath}")

print("Batch conversion complete")
```

---

## EXAMPLE 5 — Extract and Analyze Text

```python
# Open a document
open_document('<export_dir>/project_report.odt')

# Read all text
text = get_document_text()
print(f"Document length: {len(text)} characters")
print(f"Word count: {len(text.split())}")

# Read formatted version to see styling
fmt = get_formatted_text()
for i, para in enumerate(fmt['paragraphs']):
    print(f"\nParagraph {i}: {para['alignment']}")
    print(f"  Text: {para['text'][:80]}...")
    for run in para['runs']:
        if run['bold'] or run['italic']:
            style = []
            if run['bold']: style.append('bold')
            if run['italic']: style.append('italic')
            print(f"  Styled run: {run['text'][:40]} ({', '.join(style)})")
```

---

## EXAMPLE 6 — Create a Presentation Slide

```python
create_document('impress')

# Note: Impress slide manipulation requires lower-level UNO
# This example shows the basic document creation
# For full slide control, use _desktop and UNO services directly

# Save the blank presentation
save_document('<export_dir>/presentation.odp')
bring_to_front()
```

---

## EXAMPLE 7 — Position LibreOffice Window Beside SONG

```python
# Create a document
create_document('writer')
write_text("Positioned document")

# Position window to the right of a 1920x1080 screen
# Assuming SONG is on the left half (0,0 to 960,1080)
set_window_geometry(960, 100, 900, 800)
bring_to_front()

# Verify visibility
visible = is_window_visible()
print(f"Window visible: {visible}")
```

---

## EXAMPLE 8 — Read Before Editing Workflow

```python
# Open existing document
open_document('<export_dir>/project_report.odt')

# CRITICAL: Read first
text = get_document_text()
print("Current content:")
print(text)

# Now make targeted edits
if "Q3" in text:
    write_text("\n\nUpdated for Q4: Goals have been revised.")

# Re-read to verify
new_text = get_document_text()
print("\nUpdated content:")
print(new_text)

save_document()
```

---

## EXAMPLE 9 — Import a Foreign Format

```python
# Import a legacy Word document with explicit filter
import_document('<export_dir>/legacy_report.doc', 'MS Word 97')

# Read the imported content
text = get_document_text()
print(f"Imported {len(text)} characters")

# Save as modern format
save_document('<export_dir>/legacy_report_converted.odt')
```

---

## EXAMPLE 10 — Merge Documents

```python
# Open the main document
open_document('<export_dir>/chapter1.odt')

# Insert chapter 2 at the end
write_text("\n\n")  # Add spacing
insert_document('<export_dir>/chapter2.odt')

# Insert chapter 3
write_text("\n\n")
insert_document('<export_dir>/chapter3.odt')

# Save merged result
save_document('<export_dir>/complete_book.odt')
print("Documents merged successfully")
```

---

## EXAMPLE 11 — Get User Selection

```python
open_document('<export_dir>/project_report.odt')
bring_to_front()

# Ask user to select text in LibreOffice
# Then read what they selected
selected = get_selection()
if selected:
    print(f"User selected: {selected}")
    # AI can now act on the selection
else:
    print("No text selected. Please select text in LibreOffice.")
```

---

## TIPS FOR THE AI

1. **Always read first:** Call `get_document_text()` before editing.
2. **Check for open document:** If functions error with "No active document", create or open one.
3. **Use formatted text for styling:** Call `get_formatted_text()` when you need to know about bold, italic, colors, or alignment.
4. **Save frequently:** `save_document()` is cheap — use it after significant changes.
5. **Window positioning:** Call `bring_to_front()` after `create_document()` so the user sees the new document.
6. **Spreadsheet formulas:** Pass formulas as strings: `set_cell_value('Sheet1', 0, 0, '=SUM(A1:A10)')`
7. **Batch operations:** Open → process → save → close for each file in a loop.
