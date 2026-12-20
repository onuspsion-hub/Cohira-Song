# DocSmith — Developer Notes

For anyone extending DocSmith. Read `README.md` first for what it is; this is
how it is put together and what will break if you are careless.

---

## 1. The shape of the thing

```
web/              the panel: index.html, app.js, styles.css. No framework.
  │
app.py            one port, two front doors:
  │                 POST /        JSON-RPC 2.0 (the model)
  │                 GET  /api/*   the library (the human's panel)
  │                 GET  /doc/*   a rendered HTML document (the preview iframe)
  │                 GET  /        the panel
  └─ docsmith.py    the action table. Knows nothing about HTTP.
       ├─ templates.py   schemas.json + a scan of tooldocs/. Read-only data.
       ├─ validate.py    a pure function: (template_id, sections) -> verdict
       ├─ library.py     the output dir: scan, read/write source sidecars
       └─ render_*.py    a pure function: (template_id, title, metadata, sections) -> bytes
            └─ paths.py  destination + filename.
```

Three properties are worth preserving:

**`validate.py` and the renderers are pure.** They take dicts and return dicts
or bytes. They do not read the filesystem except `templates.py` at import
time. That is why `test_rpc.py` can exercise them without a server, and why
the DOCX renderer can be tested by importing it in isolation.

**Disk writes live in `paths.py` and `library.py`.** `paths.py` decides
*where*; `library.py` manages the output directory's *contents* (scanning,
sidecars). If you find yourself calling `open(..., 'w')` anywhere else, stop.

**The panel has no second implementation.** Every `/api/*` route calls the
same `docsmith.*` function the model calls. If you add behaviour, add it to
the action and call the action from the route — never duplicate a rule in
JavaScript. A UI that validates differently from the model is worse than no
UI, because the human would be editing against a contract the model doesn't
share.

---

## 2. `schemas.json` is the contract

Everything derives from it: the validator's rules, the `get_template_info`
skeleton, the `list_templates` payload, and (by hand) the blueprints in
`tooldocs/`.

One template:

```jsonc
"incident_postmortem": {
  "name": "Incident Postmortem (RCA)",
  "category": "ops",                    // business | ops | tech | sales | comms
  "doc": "tool-docsmith-02-ops-quality-compliance.md",
  "description": "Timeline, root cause, impact, corrective actions",
  "mandatory_intake_questions": ["...", "..."],
  "sections": [
    {
      "key": "timeline",                // the dict key the model must use
      "title": "Timeline",              // the heading in the rendered document
      "required": true,
      "min_words": 20,
      "table": true,
      "columns": ["Time", "Event", "Source"]   // [] when table is false
    }
  ],
  "limits": { "min_total_words": 380, "max_total_words": 3000 }
}
```

**`sections` is ordered.** That order is the document order in all three
renderers. Do not sort it.

**`columns` is empty unless `table` is true.** `self_check` enforces this both
ways (a table section with fewer than 2 columns is an error).

---

## 3. Adding a template

Five steps. Do them in this order — writing the blueprint first is how the two
drift apart.

### 3.1 Add the entry to `schemas.json`

Pick the category, which fixes the blueprint file:

| category | blueprint file |
|---|---|
| `business` | `tooldocs/01-business-finance.md` |
| `ops` | `tooldocs/02-ops-quality-compliance.md` |
| `tech` | `tooldocs/03-tech-engineering.md` |
| `sales` | `tooldocs/04-sales-grants-governance.md` |
| `comms` | `tooldocs/06-everyday-comms-letters.md` |

Section keys: lowercase, `snake_case`, stable — they are the API. A key is
forever; a title is not.

Set `min_words` per section, then set `min_total_words` at or above the sum of
the required sections' minimums. (`self_check` will tell you if you got this
wrong — that check caught two mistakes during the initial build.)

### 3.2 Add the blueprint to the right `tooldocs/` file

The heading format is a **contract** with `templates.py`:

```markdown
## incident_postmortem — Incident Postmortem (RCA)
```

`## `, then the exact `template_id`, then anything. `_HEADING` in
`templates.py` is `^##\s+([a-z0-9_]+)\b`, so:

- **`## ` must be followed by the template id** — not by a human title.
- Do not use `## ` for anything else in a blueprint file that could be mistaken
  for a template id. `self_check` flags orphan headings that contain an
  underscore, but it cannot catch every collision.
- The em-dash suffix is decorative. Only the id is parsed.

Every blueprint has the same five parts, and reviewers should hold that line
because a small model copies what it sees:

1. **Template ID & purpose** — one sentence.
2. **Mandatory intake questions** — verbatim from `schemas.json`.
3. **Ordered section keys** — matching `schemas.json` 1:1, in order.
4. **Section-by-section makeup** — a table: key / min words / content / forbidden.
5. **Good vs. Bad** — a concrete snippet of each. Both halves. Showing only
   the good example does not teach the failure mode.

### 3.3 Add a row to the router index

`tooldocs/00-router-index.md` has two lookup tables (by what the user said, by
situation) and one table of every template with its line range. Add the
template to all three.

The line-range table uses `{{L:template_id}}` placeholders, filled from the
same scanner `templates.py` uses:

```python
import re, sys
sys.path.insert(0, "tools/docsmith")
import templates as T

p = "tools/docsmith/tooldocs/00-router-index.md"
t = open(p, encoding="utf-8").read()
t = re.sub(r"\{\{L:([a-z0-9_]+)\}\}",
           lambda m: f"{T.blueprint_location(m.group(1))['start']}-{T.blueprint_location(m.group(1))['end']}",
           t)
open(p, "w", encoding="utf-8").write(t)
```

**Run this after editing any blueprint**, not just when adding a template —
inserting a paragraph above a heading shifts every range below it.

### 3.4 Re-run the checks

```bash
python test_rpc.py
```

and

```json
{"action": "self_check", "params": {}}
```

`self_check` returns `ok: false` with a `problems` list if the schema and the
blueprints disagree. That is the whole point of it — run it in CI.

### 3.5 Check the payload budget

`list_templates` must serialize to **under 8000 chars**. Above that, SONG's
JSON-RPC manager (`packages/song/src/main/jsonRpcManager.js:544`) stashes the
result into a CodeView workspace instead of returning it inline, and the model
**never sees the template list** — it gets a stub telling it to `cv_find`.

The test asserts `< 7500`. Currently **7326 for 32 templates** — the headroom
is nearly gone. The next template added will breach it, so treat this as the
point to slim the row shape (drop `desc`, or return `lines` only on request)
rather than raising the assertion. `test_rpc.py` is what will tell you.

---

## 3b. The document library and the source sidecar

This is the piece that makes human editing possible, and it is worth
understanding before touching either the panel or `render_document`.

### Why a sidecar

A `.docx` cannot be reliably round-tripped back to `sections`. An HTML render
is lossy the other way. So a render writes a **sibling JSON file** holding
exactly what produced it:

```
2026-12-15_executive_memo_email_support-backlog.html
2026-12-15_executive_memo_email_support-backlog.source.json
```

```jsonc
{
  "docsmith": 1,
  "template_id": "executive_memo_email",
  "title": "Support backlog requires two temporary hires",
  "metadata": { "author": "R. Okafor", "date": "2026-04-08" },
  "sections": { "bluf": "...", "key_context_data": "...", "decision_needed": "..." },
  "formats": ["html", "docx"],          // merged across renders
  "created": "2026-12-15T20:01:20",
  "updated": "2026-12-15T20:01:20"
}
```

`sections` is the authoritative editable source. **The sidecar, not the
rendered file, is what the UI edits.** Re-rendering reads it, validates, and
writes both the render and the updated sidecar.

`library.write_source()` **merges** rather than replaces — rendering the same
stem as `.docx` after `.html` must not lose `formats` or `created`.

### The stem is the identity

One document = one **stem**, and a stem may have several formats:

```
<stem>.html   <stem>.docx   <stem>.md   <stem>.source.json
```

`library._scan()` groups the output directory by stem. That is why the panel
lists one row per document, not one row per file.

**Callers pass a stem, never a path.** `library.find()` looks the stem up in a
scan; it never joins it to a path. A stem containing `..` or a separator simply
does not match anything. This is the confinement mechanism for the whole
library — do not add a function that takes a path.

### Documents without a sidecar

Anything rendered before the panel existed has no `.source.json`. Those show as
`editable: false`. **They still appear in the list** — pretending they don't
exist would be worse. The panel shows a read-only banner and disables Edit.
`open_document` and `save_document` both refuse with a hint to re-render.

---

## 3c. The panel

### The routes

`app.py` serves one port with two front doors:

| Route | Method | Handler |
|---|---|---|
| `/` | GET | `_serve_static("index.html")` — the panel |
| `/health` | GET | JSON liveness |
| `/api/documents` | GET | `docsmith.list_documents()` |
| `/api/document/<stem>` | GET | `docsmith.open_document(stem)` |
| `/api/save` | POST | `docsmith.save_document(...)` |
| `/doc/<stem>` | GET | the rendered HTML — the preview iframe source |
| anything else under `/api/` | | 404 JSON |

`_library_response()` is the single place that maps `/api/*` to actions. **It
calls the same functions the model calls.** Do not add validation or
transformation here — if the UI needs a rule, the rule belongs in the action.

### Preview vs. edit

The panel has two modes:

- **Preview** — an `<iframe>` pointing at `/doc/<stem>`, which serves the
  rendered HTML file straight from the output directory. It is the actual
  document, not a reconstruction.
- **Edit** — one `<textarea>` per section, in `section_meta` order, plus title
  and author/date fields.

`section_meta` comes from `open_document` — it is the schema's section list
with `title`, `table`, `columns` and `min_words`. **The textarea order is the
schema order**, not the dict's key order, so the editor reads like the document.

The table hint in the section header (`table: Decision | Owner | Deadline`)
exists because that is the mistake a human makes as readily as a model — the
columns are required and the validator will reject a table that doesn't match.

### Save

`POST /api/save` → `docsmith.save_document()` → **the same `V.validate()`**.
On failure the panel shows the error and the `hint` in a banner and writes
nothing. That is deliberate: a human editing a table can break it just as
easily as a model can, and the guardrail should not have a back door.

`format` is chosen in the top bar before saving — that is how you get a `.docx`
of a document that was originally `.html`.

### Polling, not WebSocket

`app.js` polls `/api/documents` every 1500 ms. Rendering is instantaneous and
documents change only when the model renders or the human saves, so there is no
stream worth a socket. It also keeps `requirements.txt` at one line — pulling
in `websockets` for a refresh would be the wrong trade.

**A new document takes focus.** `knownStems` holds the stems seen so far; on
each poll, anything in the list that is not in that set is a new arrival (the
API is newest-first, so `arrivals[0]` is the newest). When one appears the panel
switches to preview and calls `selectDoc` on it — so you watch a document the
model just created land in the pane rather than having to click for it.

`knownStems` is seeded on the first poll, and again by `refreshDocs`, so
documents that already existed when the panel opened are never treated as
arrivals.

Three rules in the poll:

1. **If `dirty` (unsaved edits), skip everything.** Never clobber a human's
   in-progress work — a new arrival will not steal focus mid-edit.
2. **A new arrival wins over a re-render.** If the model both created a document
   and updated the current one, the new one takes focus.
3. **Otherwise, if the current document's `mtime` changed, reload it** — the
   model re-rendered it. In preview mode that means refreshing the iframe; in
   edit mode, re-reading the editor.

If you add state to the panel, make sure the poll respects it.

### Editing alongside the model

The `systemPrompt` tells the model the panel exists and that the human may edit
after it renders. The instruction that matters:

> Before revising a document the user has touched, call `open_document(stem)`
> to read the CURRENT source rather than assuming it still matches what you
> wrote.

That is the whole concurrency story for now. It is a **convention, not a lock**
— see the invariants table in §11 for what is not enforced.

---

## 4. Adding an action

Actions live in one dict in `docsmith.py`:

```python
ACTIONS = {
    "list_templates": list_templates,
    "get_template_info": get_template_info,
    "validate_draft": validate_draft,
    "render_document": render_document,
    "list_documents": list_documents,
    "open_document": open_document,
    "save_document": save_document,
    "self_check": self_check,
}
```

Add the function, add it to `ACTIONS`, and it is callable — `execute()`
dispatches by name and `list_actions()` reads the dict.

Two conventions:

**Recoverable failures return `{"error": ..., "hint": ...}`.** Do not raise,
and do not use a JSON-RPC `error` for something the model can fix by trying
again. `_err()` builds the shape:

```python
def _err(message: str, hint: str = "", **extra) -> dict:
    out = {"error": message}
    if hint:
        out["hint"] = hint
    out.update(extra)
    return out
```

**JSON-RPC `error` is for protocol faults only** — unknown method (`-32601`),
missing `action` (`-32602`). That distinction is in `app.py:handle_jsonrpc`.

If you add an action that the model should know about, **tell it in the
`systemPrompt`** in `bridge_context.json`, under "How to Learn More". An action
the model does not know exists is an action that does not exist.

---

## 5. Changing the validator

The checks run in a fixed order in `validate.validate()`:

```python
for check in (_check_keys, _check_tables, _check_placeholders, _check_length):
```

**The order is the design.** Keys first, then tables, then placeholders, then
length. A small model handed five problems at once fixes none of them, so the
first failure returns immediately with a hint specific enough to act on.

If you add a check, think about where it belongs in that sequence — it should
come before anything that would be a consequence of it. A missing section is
more fundamental than a wrong table in a section that exists.

Every check returns either `None` (pass) or the dict from `_fail()`. A `hint`
is **not optional** — a rejection without a fix is a dead end for the model.

### Table parsing

`find_tables()` is the one piece worth understanding before you touch it:

```python
_TABLE_SEP = re.compile(r"^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$")
```

A table is a line containing `|` **followed immediately by a separator row**.
Without the separator it is just text that happens to contain pipes — which is
exactly the failure mode you are trying to catch. `find_tables` returns
`{header, rows, start}`; `render_html.py` and `render_docx.py` both use it to
skip the raw table lines while walking the section, so **do not change its
return shape** without updating both.

Column comparison is via `_norm_col()` — lowercase, non-alphanumerics to
spaces. That is deliberate: capitalisation is not checked, word choice and
order are.

### The "one of these is not like the other" check

`_check_placeholders` also rejects a table cell that is *only* `N/A`, `TBD`, a
dash, and similar (`_BARE_NA`). This is the same problem as a `[TBD]`
placeholder in disguise — a cell reading "N/A" is an unfinished thought. The
hint tells the model to write what is actually true instead.

---

## 6. Adding a renderer

A renderer is a module with one function:

```python
def render(template_id: str, title: str, metadata: dict | None, sections: dict) -> bytes
```

`render_md.py` and `render_html.py` return bytes; `render_docx.py` returns
bytes too (it saves into a `BytesIO`). Then:

1. Add the format to `FORMATS` in `docsmith.py`.
2. Add a branch in `render_document()`.
3. Add the extension to `paths.build_filename()`'s `ext` map.
4. Add it to the `format` description in `systemPrompt`.

### What all three renderers must agree on

- **Section order** — from `spec["sections"]`, not from the dict's key order.
- **Empty sections are skipped**, not rendered as a heading with nothing under it.
- **Metadata rows** come from `render_md.metadata_rows()` — the shared helper
  that drops empty fields. Use it; do not reimplement it.
- **Heading levels shift by one.** The section title takes the top slot
  (Heading 1 in DOCX, `<h2>` in HTML), so `## ` inside a section becomes
  Heading 2 / `<h3>`, and `### ` becomes Heading 3 / `<h4>`.
  **This was a real bug** — `###` was landing on Heading 2 and `##` would have
  collided with the section title. If you add a renderer, match this mapping.
- **The first line of a section may be a heading.** If it is, that heading is
  the section title and the schema title is not emitted — otherwise you get a
  duplicate.

### The DOCX renderer specifically

python-docx has no public API for three of the things the output needs, so
`render_docx.py` writes raw XML:

| Feature | Helper | Mechanism |
|---|---|---|
| Header row shading | `_shade_cell()` | `w:shd` on `tcPr` |
| Cell padding | `_set_cell_padding()` | `w:tcMar` on `tcPr` |
| Repeating header row | `_set_repeat_header()` | `w:tblHeader` on `trPr` |
| Page number in footer | `_add_page_number_footer()` | `w:fldSimple` with `instr="PAGE"` |
| Table borders | `_set_table_borders()` | `w:tblBorders` on `tblPr` |

If you change one of these, **verify by unzipping the `.docx` and reading
`word/document.xml`** — a passing test that only checks the file exists will
not tell you the shading is gone:

```python
import zipfile
with zipfile.ZipFile(path) as z:
    doc = z.read("word/document.xml").decode("utf-8")
    assert "F2F5F8" in doc          # header shading
    assert "w:tcMar" in doc         # cell padding
    assert "tblHeader" in doc       # repeating header
    assert "PAGE" in z.read("word/footer1.xml").decode("utf-8")
```

Also worth re-reading the document with python-docx and walking
`document.element.body.iterchildren()` — that is how the heading-level bug was
found. Paragraph styles are visible there in a way they are not in the XML blob.

**`_add_runs()`** handles inline markdown. Note the regex:

```python
_BOLD_ITALIC = re.compile(r"(\*\*\*.+?\*\*\*|\*\*.+?\*\*|(?<!\*)\*(?!\s).+?(?<!\s)\*(?!\*))")
```

The lookbehind/lookahead on the single-asterisk branch stop `*italic*` from
matching inside `**bold**`. If you add strikethrough or links, extend the
alternation and keep the ordering (longest marker first).

---

## 7. Gotchas that cost time

**Double-escaped regex inside an f-string.** This was a real bug in
`render_html.py`:

```python
out.append(f"<li>{_inline(re.sub(r'^[-*+]\\s+', '', stripped))}</li>")
#                                   ^^^^ in a raw string inside an f-string,
#                                        \\s is a literal backslash-backslash-s
```

The list markers were not stripped and the HTML came out as `<li>- item</li>`.
**Do the substitution outside the f-string**, into a named variable. This class
of bug passes a test that only checks `<li>` exists.

**Windows reserved device names.** A file called `con.docx` cannot be created
on Windows at all, regardless of extension. `paths._WINDOWS_RESERVED` handles
`CON`, `PRN`, `AUX`, `NUL`, `COM1-9`, `LPT1-9`.

**Trailing dots and spaces.** Windows silently strips them, so the name you
report is not the name on disk. `sanitize_filename` strips them first.

**Path traversal.** `filename="../../escaped.md"` is a legitimate input from a
model that does not understand paths. `sanitize_filename` replaces `/` and `\`
with `-`, so the result stays in the output directory. The test asserts
`Path(r["path"]).parent == Path(output_dir)`.

**Probe-result discipline.** `docx_available()` distinguishes three outcomes:
available, absent (`ImportError`), and *could not check* (import raised
something else — usually an lxml load failure). The third is **never**
collapsed into the second. This is the central finding of
`tools_windows_compat.md`: a probe that cannot run must report its own
inability, not a conclusion about the user's machine.

**`_DOCX_STATE` is cached.** `docx_available()` probes once and memoises. If
you install python-docx while the server is running, restart the tool.

---

## 8. Testing

```bash
python test_rpc.py
```

73 checks. It boots the real server on a free port with a throwaway
`DOCSMITH_OUTPUT_DIR` (via `tempfile.mkdtemp`) so it never touches the user's
Documents folder. The pattern is copied from `tools/aimail/test_rpc.py`.

What it covers:

- JSON-RPC: ping, discover, unknown method (`-32601`), missing action (`-32602`).
- `list_templates`: count, shape, **the 7500-char budget**, category filter.
- `get_template_info`: skeleton keys == required sections, columns present,
  unknown template returns all 32 ids.
- `validate_draft`: every check — good draft passes; unknown key, missing
  section, wrong columns, no table, too-short section, placeholder each reject
  with a hint; and **the ordering** (table error before placeholder error).
- `render_document`: invalid draft blocked, all three formats, HTML
  self-contained and escaped, empty metadata omitted, `force` overrides,
  filename sanitised, path traversal confined, unknown format, unknown action.
- `library`: `list_documents` shape, sidecar written, `open_document` returns
  `sections` + `section_meta` (with table columns), edit persists across
  `save_document`, **a save that breaks the schema is rejected with a hint and
  leaves the document unchanged**, stem traversal rejected, unknown stem.
- `ui`: `/` `/app.js` `/styles.css` served, `/api/documents`, `/doc/<stem>`
  serves the rendered HTML, static path traversal blocked.
- `self_check`: 32 blueprints, 8 tooldocs.

**`test_rpc.py` is excluded from the `.songtool` package** by
`scripts/package-tool.mjs` (`/^test_.*\.py$/i`). Keep the naming convention.

If you add a test, prefer asserting on **behaviour** over shape. "The bad draft
is rejected" is worth less than "the bad draft is rejected *and the error names
the missing table*" — the hint is the product.

---

## 9. Packaging

```bash
node scripts/package-tool.mjs docsmith
```

Writes `tools/docsmith.songtool` (gzipped tar, 21 files). The script excludes
`__pycache__`, `test_*.py`, `.pyc`, `.songtool`, `.zip`, `.git`.

**`plan.md`, `README.md` and this file ship in the package.** That is
deliberate and harmless — none of them is in `tooldocs/`, so SONG never
auto-loads them into CodeView and the model never sees them. If you want them
out, move them to `pre_release/` before packaging.

**`tooldocs/` must stay flat.** SONG builds the CodeView workspace name as
`tool-{toolId}-{relativePath with / → -}`
(`packages/song/src/main/ipcSync.js:102`). A subdirectory would produce
`tool-docsmith-sub-01-business.md` and every doc reference in the prompt would
be wrong. Flat.

---

## 10. How SONG actually consumes this

Worth knowing before you change anything about the manifest or the prompt.

| What | Where |
|---|---|
| Manifest read, validated, port resolved | `packages/song/src/main/toolInstaller.js` |
| Launch command built: `"<venv-python>" "<entry>" --port <n>` | `toolInstaller.js:310` |
| JSON-RPC endpoint registered at `http://127.0.0.1:<port>` | `toolInstaller.js:363` |
| `tooldocs/` scanned → `cv_open("tool-docsmith-<file>")` | `ipcSync.js:67-131` |
| Tool names listed to the model each request | `chatView.js:830-858` |
| `systemPrompt` injected | `renderer/tool/toolState.js:113-176` |
| Tool results > 8000 chars stashed | `jsonRpcManager.js:544` |
| HTTP timeout | `jsonRpcManager.js:628` (30 s) |

Three consequences:

1. **`systemPrompt` is a section, not the whole prompt.** SONG prepends a team
   preamble and wraps ours with Tool/ID/Description/Capabilities/Quick
   start/Pre-check. Write it as a self-contained section.
2. **SONG tells the model the tooldoc *names*, not their line counts.** That is
   why `list_templates` carries `lines` — it is the only way the model learns
   where a blueprint is.
3. **The port.** 7350 is inside SONG's 7331–7431 range, not reserved
   (`{7330, 7333, 7334}`), and free at the time of writing. In use elsewhere:
   7331 aiweb, 7332 blender, 7335 comfyui/mtc, 7336 aimail/go2tv,
   7337 audacity/hope-replay/libreoffice, 7338 obs, 7339 jupyter/unreal,
   7340 mocapanything, 7341 vocal, 7342 codeview, 7371 adladder, 8000 bambuddy.
   If it collides, SONG auto-assigns a free port and passes it via `--port` —
   nothing here hardcodes it.

---

## 11. The invariants

Things that are true today and that will silently mislead a model if you break
them.

| Invariant | Enforced by | If broken |
|---|---|---|
| Every `schemas.json` template has a `## <id>` heading in `tooldocs/` | `self_check` | `list_templates` omits `lines`; the model guesses a range |
| No orphan `## <id>` heading without a schema entry | `self_check` (for ids with `_`) | A blueprint nobody can reach |
| `min_total_words` ≥ the sum of required section minimums | `self_check` | A document can never validate |
| Table sections have ≥ 2 columns, and only they have columns | `self_check` | Validator cannot check the table it requires |
| `list_templates` < 8000 chars | `test_rpc.py` asserts < 7500 | **The model never sees the template list** |
| Blueprint line ranges are computed, not stored | `templates.py` | The model reads the wrong section, confidently |
| Disk writes live in `paths.py` and `library.py` | convention | Sanitisation gets bypassed somewhere |
| Recoverable failures return `{"error", "hint"}` | convention | The model has no way to self-correct |
| `tooldocs/` is flat | convention | Every doc reference in the prompt is wrong |
| A renderer never raises for a valid draft | convention | A traceback reaches the model |
| The panel calls the same actions as the model | `_library_response` | Human and model edit against different rules |
| Library callers pass a **stem**, never a path | `library.find` | Path traversal into the filesystem |
| `render_document` writes a sidecar | `library.write_source` | The document is not editable in the panel |
| A rejected save writes nothing | `save_document` returns before `write_bytes` | A broken edit lands on disk |
| A render never overwrites an existing file | `paths.unique_path` | The model silently clobbers the human's edit |

**What is *not* enforced — the one real gap.** There is no lock on a document.
The panel skips its poll while you have unsaved edits, so the model
re-rendering in the background cannot clobber the editor; but if the model
re-renders while you are *not* editing, and then you save, your save wins and
the model's version is lost. The mitigation today is the `systemPrompt`
instruction to call `open_document` before revising a document the user has
touched. If that proves insufficient, the fix is an `expected_updated`
optimistic-concurrency check in `save_document` (compare the sidecar's
`updated` timestamp against the one the editor loaded) — the field is already
there for it.

---

## 12. If you want to go further

Ideas that came up and were deliberately left out, with the reason:

- **PDF output.** No. `html` + browser print covers it without a C-compiled
  dependency. The named platforms break on weasyprint/wkhtmltopdf/pycairo.
- **Async jobs + WebSocket push.** Not needed — rendering is milliseconds and
  SONG's timeout is 30 s. The panel polls every 1.5 s instead of holding a
  socket. The blender/comfyui pattern would be complexity for nothing.
- **A pure-stdlib OOXML writer.** Feasible (a `.docx` is a zip of XML), and it
  would remove the `lxml` dependency and unlock Android. Not worth building
  until a platform actually needs it.
- **Template inheritance** (a `sop` that is a `policy_document` plus a
  procedure section). Would save prose but complicates `self_check` and the
  1:1 blueprint mapping. The current redundancy is cheaper than the abstraction.

And the one thing no amount of code settles: **whether a small model actually
obeys the 4-step loop and the intake gate.** The loop, the gate, and the hint
contract are the best design I have for it. The first real test is a 7B model
asked for a cover letter with no name supplied — and the thing to watch is
whether it asks, or invents.
