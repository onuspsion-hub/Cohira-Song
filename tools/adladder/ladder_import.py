#!/usr/bin/env python3
"""ladder_import.py - import Productivity Suite .rll XML into our program model.

Parses real AutomationDirect .rll files and maps them onto our simplified
model. Two on-disk schemas exist in the wild (both decoded from the corpus):

  NEW (adcXmlRll*)  - <Program> / <rungs> / <elements> /
                      <instruction xsi:type="adcInstNO"> ... <name>
  OLD (PascalCase)  - <Program> / <Rung> / <Element> /
                      <adc-inst_-nO> (lowercase-first mnemonic) ... <tag-name>

We detect the format automatically and normalize both to a common intermediate,
then build our model. The original instruction type is preserved in a
`rawType` field on every element so re-export stays faithful.

Key schema facts learned from the corpus:
  * Rungs are grouped by rung number; parallel branches are separate rung
    blocks sharing the same number but with subRungNumber 1..N.
  * subRung 0 is the main series path (contacts -> output).
  * subRung 1..N are parallel contact branches (OR), e.g. a seal-in.
  * elementType 1 = structural wire/routing element (skipped).
  * elementType 0 = instruction element.
  * Contacts: NO/NC/NOE/NCE   Coils: OUT/SET/RST
  * Counter:  SCNT (presetValue -> constText)   Timers: TMR/STMR
  * Compare:  COMP (operand + compareTarget + compareType 0..5)
  * Math:     MATH (formula[] fragments + output)
  * Anything else maps to a generic "BLOCK" kind, preserving rawType.
"""
import xml.etree.ElementTree as ET

XSI = "{http://www.w3.org/2001/XMLSchema-instance}"

CONTACT_TYPES = {"NO", "NC", "NOE", "NCE"}
COIL_TYPES = {"OUT", "SET", "RST"}
SKIP_TYPES = {"NULL", "END", "NOP"}

# canonical raw mnemonic -> our model kind
INST_KIND = {
    "NO": "NO", "NC": "NC", "NOE": "NOE", "NCE": "NCE",
    "OUT": "OUT", "SET": "SET", "RST": "RST",
    "TMR": "TMR", "STMR": "TMR",
    "SCNT": "CNT",
    "COMP": "COMP",
    "MATH": "MATH",
    "CPY": "CPY", "MWX": "MWX", "MRX": "MRX", "PRTXT": "PRTXT",
    "PKS": "PKS", "PKB": "PKB", "UNPKS": "UNPKS", "UNPKB": "UNPKB",
    "INCDEC": "INCDEC", "SCALE": "SCALE", "SCALEN": "SCALEN",
    "AIN": "AIN", "AFL": "AFL", "AFILL": "AFILL", "ASTAT": "ASTAT",
    "CNTRL": "CNTRL", "CPC": "CPC", "CPE": "CPE", "CHG": "CHG",
    "DBN": "DBN", "FOR": "FOR", "NEXT": "NEXT", "CALL": "CALL",
    "TIME": "TIME", "TSYN": "TSYN", "SPOS": "SPOS", "VMW": "VMW",
}

COMP_OP = {0: "EQ", 1: "NE", 2: "GT", 3: "GE", 4: "LT", 5: "LE"}


# ── new-format helpers (adcXmlRll*) ────────────────────────────────────────
def _new_raw_type(inst):
    return inst.get(XSI + "type", "").replace("adcInst", "")


def _new_name(inst, path="operand/data"):
    n = inst.find(path)
    return (n.findtext("name") or "").strip() if n is not None else ""


def _new_const(inst, path):
    n = inst.find(path)
    if n is None:
        return ""
    ct = n.findtext("constText")
    if ct is not None:
        return ct.strip()
    return (n.findtext("name") or "").strip()


def _new_math_formula(inst):
    parts = []
    for f in inst.findall("formula"):
        t = f.get(XSI + "type", "")
        if "string" in t:
            parts.append(f.text or "")
        else:
            parts.append("[" + (_new_name(f, "data") or "") + "]")
    return "".join(parts).strip()


# ── old-format helpers (PascalCase) ─────────────────────────────────────────
def _old_raw_type(inst):
    # tag looks like "adc-inst_-nO"; strip prefix and uppercase -> "NO"
    return inst.tag.replace("adc-inst_-", "").upper()


def _find_ci(inst, path):
    """Case-insensitive child traversal (old format uses PascalCase)."""
    node = inst
    for part in path.split("/"):
        nxt = None
        for ch in node:
            if ch.tag.lower() == part.lower():
                nxt = ch
                break
        if nxt is None:
            return None
        node = nxt
    return node


def _old_name(inst, path="Operand/Data"):
    n = _find_ci(inst, path)
    if n is None:
        return ""
    return (n.findtext("tag-name") or "").strip()


def _old_const(inst, path):
    n = _find_ci(inst, path)
    if n is None:
        return ""
    ct = n.findtext("ConstText")
    if ct is not None:
        return ct.strip()
    return (n.findtext("tag-name") or "").strip()


def _old_math_formula(inst):
    parts = []
    for f in inst.findall("Formula"):
        t = f.get(XSI + "type", "")
        if "string" in t.lower():
            parts.append(f.text or "")
        else:
            parts.append("[" + (_old_name(f, "Data") or "") + "]")
    return "".join(parts).strip()


def _coerce_num(v):
    """Coerce a numeric string to int/float, else return as-is."""
    if isinstance(v, (int, float)):
        return v
    s = str(v).strip()
    if not s:
        return ""
    try:
        return int(s)
    except ValueError:
        try:
            return float(s)
        except ValueError:
            return v


# ── shared element builder ──────────────────────────────────────────────────
def _to_element(raw, ctx):
    """ctx is a dict of extraction callables: name, const, math_formula."""
    kind = INST_KIND.get(raw, "BLOCK")
    e = {"kind": kind, "rawType": raw}
    if kind in CONTACT_TYPES | COIL_TYPES:
        e["tag"] = ctx["name"]()
    elif kind == "TMR":
        e["tag"] = (ctx["name"]("currentValue/data")
                    or ctx["name"]("gtPresetBit/data")
                    or ctx["name"]())
        e["preset"] = _coerce_num(ctx["const"]("presetValue/data"))
    elif kind == "CNT":
        e["tag"] = (ctx["name"]("currentValue/data")
                    or ctx["name"]("doneBit/data")
                    or ctx["name"]())
        e["preset"] = _coerce_num(ctx["const"]("presetValue/data"))
    elif kind == "COMP":
        e["a"] = ctx["name"]()
        e["b"] = ctx["const"]("compareTarget/data") or ctx["name"]("compareTarget/data")
        try:
            e["op"] = COMP_OP.get(int(ctx["compareType"]()), "EQ")
        except (ValueError, TypeError):
            e["op"] = "EQ"
    elif kind == "MATH":
        e["dest"] = ctx["name"]("output/data")
        e["formula"] = ctx["math_formula"]()
    else:
        e["label"] = ctx["name"]() or raw
    return e


def _detect_format(root):
    if root.find(".//rungs") is not None:
        return "new"
    if root.find(".//Rung") is not None:
        return "old"
    return None


def _parse_new(root):
    rungs = root.findall(".//rungs")
    groups = {}
    order = []
    for r in rungs:
        rn = int(r.findtext("rungNumber") or "0")
        sr = int(r.findtext("subRungNumber") or "0")
        comment = (r.findtext("comment") or "").strip()
        contacts, outputs = [], []
        for el in r.findall("elements"):
            if (el.findtext("elementType") or "0") == "1":
                continue
            inst = el.find("instruction")
            if inst is None:
                continue
            raw = _new_raw_type(inst)
            if raw in SKIP_TYPES:
                continue
            ctx = {
                "name": lambda p="operand/data", i=inst: _new_name(i, p),
                "const": lambda p, i=inst: _new_const(i, p),
                "math_formula": lambda i=inst: _new_math_formula(i),
                "compareType": lambda i=inst: (i.findtext("compareType") or "0"),
            }
            e = _to_element(raw, ctx)
            (contacts if e["kind"] in CONTACT_TYPES else outputs).append(e)
        groups.setdefault(rn, {"comment": comment, "main": None, "branches": []})
        order.append(rn) if rn not in order else None
        if sr == 0:
            groups[rn]["main"] = {"contacts": contacts, "outputs": outputs}
        else:
            groups[rn]["branches"].append({"contacts": contacts, "outputs": outputs})
    return groups, order


def _parse_old(root):
    rungs = root.findall(".//Rung")
    groups = {}
    order = []
    for r in rungs:
        rn = int(r.findtext("RungNumber") or "0")
        sr = int(r.findtext("SubRungNumber") or "0")
        comment = (r.findtext("RungComment") or "").strip()
        contacts, outputs = [], []
        for el in r.findall("Element"):
            if (el.findtext("ElementType") or "0") == "1":
                continue
            inst = None
            for ch in el:
                if ch.tag.startswith("adc-inst_-"):
                    inst = ch
                    break
            if inst is None:
                continue
            raw = _old_raw_type(inst)
            if raw in SKIP_TYPES:
                continue
            ctx = {
                "name": lambda p="Operand/Data", i=inst: _old_name(i, p),
                "const": lambda p, i=inst: _old_const(i, p),
                "math_formula": lambda i=inst: _old_math_formula(i),
                "compareType": lambda i=inst: (i.findtext("CompareType") or "0"),
            }
            e = _to_element(raw, ctx)
            (contacts if e["kind"] in CONTACT_TYPES else outputs).append(e)
        groups.setdefault(rn, {"comment": comment, "main": None, "branches": []})
        order.append(rn) if rn not in order else None
        if sr == 0:
            groups[rn]["main"] = {"contacts": contacts, "outputs": outputs}
        else:
            groups[rn]["branches"].append({"contacts": contacts, "outputs": outputs})
    return groups, order


def _assemble(groups, order):
    prog_rungs = []
    for rn in order:
        g = groups[rn]
        main = g["main"] or {"contacts": [], "outputs": []}
        # branches carrying their own output become separate rungs
        for br in g["branches"]:
            if br["outputs"]:
                prog_rungs.append({
                    "comment": g["comment"], "logic": br["contacts"],
                    "outputs": br["outputs"],
                })
        or_branches = [br["contacts"] for br in g["branches"] if not br["outputs"]]
        or_branches = [b for b in or_branches if b]
        if or_branches:
            combined = [main["contacts"]] + or_branches
            combined = [b for b in combined if b]
            logic = [{"or": combined}] if len(combined) > 1 else combined[0]
        else:
            logic = main["contacts"]
        if not logic and not main["outputs"]:
            continue  # drop empty/END rungs
        prog_rungs.append({
            "comment": g["comment"], "logic": logic, "outputs": main["outputs"],
        })
    return prog_rungs


def import_rll(xml_text, name="imported", controller="PROD3000"):
    """Parse .rll XML (new or old schema) into a program dict.

    Returns {"ok": True, "program": {...}} or {"error": "..."}.
    """
    try:
        root = ET.fromstring(xml_text)
    except ET.ParseError as e:
        return {"error": f"XML parse error: {e}"}

    fmt = _detect_format(root)
    if fmt is None:
        return {"error": "unrecognized .rll format (no <rungs> or <Rung> blocks)"}

    if fmt == "new":
        groups, order = _parse_new(root)
    else:
        groups, order = _parse_old(root)

    if not order:
        return {"error": "no rungs found"}

    prog_rungs = _assemble(groups, order)
    return {"ok": True, "program": {
        "name": name, "controller": controller, "rungs": prog_rungs,
    }}
