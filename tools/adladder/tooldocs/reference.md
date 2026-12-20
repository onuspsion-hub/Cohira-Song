# AD Ladder — Instruction Reference

Full vocabulary for building programs. Drive the tool via `ladder.*` methods.

## Controllers

| id | discrete I/O | data memory |
|----|--------------|-------------|
| CLICK | X (input), Y (output), C (internal bit) | DS/DD/DF/DH |
| DOMORE | X/Y | D/R/N/WX/WY |
| PROD3000 | tags | 32-bit tags |

## Element kinds

### Contacts (logic path — series)
- `NO`  normally-open contact — `{"kind":"NO","tag":"X1"}`
- `NC`  normally-closed contact
- `NOE` normally-open, rising-edge
- `NCE` normally-closed, falling-edge

### Coils (outputs)
- `OUT`  energize — `{"kind":"OUT","tag":"Y1"}`
- `SET`  latch on
- `RST`  latch off

### Blocks (outputs)
- `TMR`  timer — `{"kind":"TMR","tag":"T1","preset":100,"timebase":"ms"}`
- `CNT`  counter — `{"kind":"CNT","tag":"C1","preset":5}`
- `COMP` compare — `{"kind":"COMP","a":"V2000","op":"EQ","b":100}`
  - op: EQ, NE, GT, GE, LT, LE
- `ADD`/`SUB`/`MUL`/`DIV` math — `{"kind":"ADD","a":"V2000","b":1,"dest":"V2001"}`

### OR branches (parallel logic)
```json
{"or": [
  [ {"kind":"NO","tag":"X1"}, {"kind":"NO","tag":"X2"} ],
  [ {"kind":"NO","tag":"X3"} ]
]}
```
This means: (X1 AND X2) OR (X3).

## Rung structure
```json
{
  "comment": "start motor when both safe",
  "logic":  [ {"kind":"NO","tag":"X1"}, {"kind":"NO","tag":"X2"} ],
  "outputs":[ {"kind":"OUT","tag":"Y1"} ]
}
```
- `logic`  = contacts in series (and at most one `{"or":...}` branch).
- `outputs` = coils and blocks, drawn in parallel to the right rail.

## Methods
`ladder.new_program(name, controller)` → `ladder.add_rung(name, comment, logic, outputs)`
→ `ladder.render(name)` (shows in webview). Inspect with `ladder.get_program(name)`.
Export `.rll` XML with `ladder.export_rll(name)`.

## Import (.rll → program)

`ladder.import_rll(xml, name, controller)` parses a real Productivity Suite
`.rll` file into our model and saves it. Two on-disk schemas are supported:

- **new** (`adcXmlRll*`): `<rungs>` / `<instruction xsi:type="adcInstNO">`
- **old** (PascalCase): `<Rung>` / `<adc-inst_-nO>`

Format is auto-detected. Imported programs preserve the original instruction
type in a `rawType` field so re-export stays faithful. The full corpus
vocabulary is recognized (44 instruction types); unknown instructions become
generic `BLOCK` kinds that still round-trip.

Round-trip is lossless for: contacts, coils, timers (TMR/STMR), counters
(SCNT), comparisons (COMP), and math (MATH). OR branches are reconstructed
from `subRungNumber` 1..N.

```
ladder.import_rll(xml_string, "my_program", "PROD3000")
```

Then `ladder.render("my_program")` to view the imported diagram.

## Decoding CLICK .ckp files (read-only)

The native CLICK program format is `.ckp` — a proprietary binary container
(not XML). The decoder reverse-engineers its *structure* from real
AutomationDirect example files:

```
ladder.decode_ckp(path)
```

Returns:
- `project_name` — from the RTF title (fallback: filename)
- `sections` — SC-PRJ / SC-NICK / SC-DVIEW / SC-SCR / SC-CMORE layout
- `tags` — the SC-CMORE tag list (`name,type,address`), e.g. `Button 1,DISCRETE,X001`
- `rung_comments` — RTF rung comments converted to plain text
- `instructions` — the CLICK mnemonics used (ContactNO, Out, Tmr, Cnt, Compare, Copy, Math, Edge, For, Next, Call, Return, End, RD, SD, …)
- `operand_vocabulary` — the X/Y/C/T/DS/DD/DF/DH/TD addresses referenced

This is **read-only by design**: the .ckp byte-level spec (checksum/guid, exact
instruction operand binding) is not published by AutomationDirect, so we decode
what is unambiguous and never emit a .ckp that a PLC might reject.

## .ckp vs .rll — which format?

| | `.rll` | `.ckp` |
|---|---|---|
| Product line | Productivity Suite (P2000/P3000) | CLICK |
| Format | XML | proprietary binary |
| Tool support | `export_rll` / `import_rll` | `decode_ckp` (read-only) |

To run an IMM program on a CLICK CPU, transcribe the rungs into Click software
using the tag documentation + the rung comments.
