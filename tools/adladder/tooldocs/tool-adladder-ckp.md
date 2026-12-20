# CLICK `.ckp` Decoder — format documentation

## What a `.ckp` file is

`.ckp` is the **native CLICK programming software project format**. Unlike the
Productivity Suite's `.rll` (which is XML), `.ckp` is a **proprietary binary
container**. AutomationDirect has never published its byte-level spec, so this
document records what we reverse-engineered from the ~30 real `.ckp` files in
the corpus — *not* an official spec.

## Container structure

```
magic:  "%24"  (4 bytes: 0x34 0x32 0x25 ... i.e. "%24")
header: a 32-bit offset/length table (first ~52 bytes)
sections: each begins with an 8-byte ASCII marker + a 16-byte fixed header
```

Sections, in order:

| marker   | offset-table word | contents |
|----------|-------------------|----------|
| `SC-PRJ` | —                  | project header + a **project GUID/hash block** (opaque, not interpreted) |
| `SC-NICK`| —                  | project nickname (UTF-16LE) |
| `SC-DVIEW`| —                 | view/metadata (opaque) |
| `SC-SCR` | `word[11]` (offset), `word[12]` (length) | **the ladder program** |
| `SC-CMORE`| —                 | tag/comment list (ASCII CSV) |

The offset table is *little-endian 32-bit words*. We do **not** rely on it —
the decoder scans for section markers directly, which is robust to table
layout differences across file versions.

## SC-SCR (the ladder program)

Contains two interleaved things:

1. **Rung comments** — embedded as **RTF** (`{\rtf1\ansi...\viewkind4...}`)
   blobs. We strip RTF control words to recover plain text.

2. **Instructions** — each mnemonic is a **length-prefixed UTF-16LE string**:
   ```
   [len byte] [UTF-16LE bytes...] [null terminator byte]
   ```
   The length byte counts the UTF-16LE payload **plus** the null terminator,
   so payload length is always `len - 1` (an even number of bytes).

   Example: `ContactNO` = 9 chars → 18 bytes + 1 null → length byte `0x13` (19).

   Operands (`X001`, `Y001`, `C1`, `T1`, `DS1`, `TD1`, …) are encoded the same
   way, immediately following their instruction.

## Instruction vocabulary (observed)

`ContactNO`, `ContactNC`, `Out`, `Set`, `Rst`, `Tmr`, `Cnt`, `Compare`,
`Copy`, `Math`, `Edge`, `For`, `Next`, `Call`, `Return`, `End`,
`RD`, `SD` (receive/send data for serial + Modbus), `SubCalc`,
`SubConvertAll`, `SubStaticText`.

## SC-CMORE (tag list)

Plain **ASCII CSV**, one tag per line:

```
name,TYPE,address
Button 1,DISCRETE,X001
Timer Done Latch,DISCRETE,C1
Button Hold Time,DISCRETE,T1
_Always_ON,DISCRETE,SC1
```

Types include `DISCRETE` (X/Y/C/T/SC), plus register types (`SIGNED_INT_16`,
`SIGNED_INT_32`, `FLOAT`, …) for DS/DD/DF/DH/TD addresses. Note the CLICK
system bits (`_Always_ON`, `_1st_SCAN`, `_10ms_Clock`, … SC1…SC121) are listed
here too.

## Timer semantics (from AutomationDirect's CLICK help)

- Timers are **ON-delay** by default; the timer bit `Tn` = "done".
- Set-point **unit** is a dropdown (ms / sec / min / hour / day) — *not* a
  numeric timebase code.
- Timer number `T1` auto-maps its current value to register **TD1** (T2→TD2).

## What the decoder does NOT do (on purpose)

- **No writing** — we never emit a `.ckp`. The project GUID/hash field and the
  exact instruction→operand byte binding are unverified, so a hand-built file
  could be rejected by the PLC (CLICK reports `_Project_File_Error` /
  `_Project_File_Ver_Error` for bad files).
- **No grid-position reconstruction** — the visual rung layout (row/column
  coordinates) is present but only partially decoded; it's surfaced as opaque.

## API

```python
import ckp_decoder
result = ckp_decoder.decode_file("program.ckp")
# result = {
#   project_name, sections, tags, rung_comments,
#   instructions, operand_vocabulary, ...
# }
```

Over the tool's JSON-RPC: `ladder.decode_ckp(path)`.
