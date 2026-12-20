#!/usr/bin/env python3
"""ladder_model.py - AD Ladder program model + SVG renderer.

Represents an AutomationDirect-style ladder program as plain Python dicts and
renders it to SVG. Deliberately dependency-free (pure stdlib) so the tool has
no pip requirements.

The element vocabulary mirrors what we decoded from AutomationDirect's real
.rll XML in the corpus work: contacts (NO/NC/NOE/NCE), coils (OUT/SET/RST),
blocks (TMR/CNT/COMP/MATH), and OR branches.
"""
import json
import html
import os
import re

BASE = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(BASE, "data")
os.makedirs(DATA_DIR, exist_ok=True)

CONTROLLERS = {
    "CLICK":   {"discrete": "X/Y",  "memory": "C/DS/DD/DF/DH", "analog": "onboard"},
    "DOMORE":  {"discrete": "X/Y",  "memory": "D/R/N/WX/WY",   "analog": "WX/WY"},
    "PROD3000":{"discrete": "discrete tags", "memory": "32-bit tags", "analog": "tags"},
}

# Instruction mnemonic -> friendly label (for the coil/block box).
INSTR_LABEL = {
    "NO": "NO", "NC": "NC", "NOE": "NOE", "NCE": "NCE",
    "OUT": "OUT", "SET": "SET", "RST": "RST",
    "TMR": "TMR", "CNT": "CNT",
    "COMP": "COMP", "ADD": "ADD", "SUB": "SUB", "MUL": "MUL", "DIV": "DIV",
}

CONTACT_KINDS = {"NO", "NC", "NOE", "NCE"}
COIL_KINDS = {"OUT", "SET", "RST"}
BLOCK_KINDS = {"TMR", "CNT", "COMP", "ADD", "SUB", "MUL", "DIV"}

# Additional instruction kinds decoded from the corpus (imported programs keep
# these as generic blocks; they round-trip via their `rawType`).
GENERIC_KINDS = {
    "CPY", "MWX", "MRX", "PRTXT", "PKS", "PKB", "UNPKS", "UNPKB",
    "INCDEC", "SCALE", "SCALEN", "AIN", "AFL", "AFILL", "ASTAT",
    "CNTRL", "CPC", "CPE", "CHG", "DBN", "FOR", "NEXT", "CALL",
    "TIME", "TSYN", "SPOS", "VMW", "MATH", "BLOCK",
}
VALID_KINDS = CONTACT_KINDS | COIL_KINDS | BLOCK_KINDS | GENERIC_KINDS


# ── validation ─────────────────────────────────────────────────────────────
def _err(msg):
    return {"error": msg}


def validate_element(e):
    """Validate a single element dict. Returns (None or error)."""
    if not isinstance(e, dict):
        return "element must be a dict"
    if "or" in e:
        if len(e) != 1:
            return "an OR branch dict must contain only the 'or' key"
        branches = e["or"]
        if not isinstance(branches, list) or not branches:
            return "'or' must be a non-empty list of branches"
        for br in branches:
            if not isinstance(br, list):
                return "each OR branch must be a list of elements"
            for sub in br:
                if "or" in sub:
                    return "nested OR branches are not supported (flatten them)"
                err = validate_element(sub)
                if err:
                    return err
        return None
    kind = e.get("kind")
    if kind not in VALID_KINDS:
        return f"unknown kind {kind!r}; valid: {sorted(VALID_KINDS)}"
    if kind in CONTACT_KINDS:
        if not e.get("tag"):
            return f"{kind} contact needs a 'tag'"
    elif kind in COIL_KINDS:
        if not e.get("tag"):
            return f"{kind} coil needs a 'tag'"
    elif kind == "TMR":
        if not e.get("tag"):
            return "TMR needs a 'tag'"
        if not isinstance(e.get("preset"), (int, float)):
            return "TMR needs a numeric 'preset'"
    elif kind == "CNT":
        if not e.get("tag"):
            return "CNT needs a 'tag'"
        if not isinstance(e.get("preset"), (int, float)):
            return "CNT needs a numeric 'preset'"
    elif kind == "COMP":
        if e.get("a") is None or e.get("b") is None:
            return "COMP needs 'a', 'op', 'b'"
        if e.get("op") not in ("EQ", "NE", "GT", "GE", "LT", "LE"):
            return "COMP op must be one of EQ/NE/GT/GE/LT/LE"
    elif kind in ("ADD", "SUB", "MUL", "DIV"):
        if e.get("dest") is None:
            return f"{kind} needs a 'dest' tag"
    return None


def validate_rung(rung):
    if not isinstance(rung, dict):
        return "rung must be a dict"
    logic = rung.get("logic", [])
    outputs = rung.get("outputs", [])
    if not isinstance(logic, list):
        return "'logic' must be a list"
    if not isinstance(outputs, list):
        return "'outputs' must be a list"
    if not logic and not outputs:
        return "rung needs at least one logic element or output"
    for e in logic:
        err = validate_element(e)
        if err:
            return f"logic: {err}"
    if not outputs:
        return "rung needs at least one output"
    for e in outputs:
        err = validate_element(e)
        if err:
            return f"output: {err}"
        if e.get("kind") in CONTACT_KINDS:
            return "a contact cannot be an output"
    return None


# ── program store ──────────────────────────────────────────────────────────
def _program_path(name):
    safe = re.sub(r"[^A-Za-z0-9_-]", "_", name)
    return os.path.join(DATA_DIR, safe + ".json")


def list_programs():
    out = []
    for fn in sorted(os.listdir(DATA_DIR)):
        if fn.endswith(".json"):
            try:
                p = json.load(open(os.path.join(DATA_DIR, fn)))
                out.append({
                    "name": p.get("name", fn[:-5]),
                    "controller": p.get("controller", "?"),
                    "rungs": len(p.get("rungs", [])),
                })
            except Exception:
                out.append({"name": fn[:-5], "controller": "?", "rungs": "?"})
    return out


def get_program(name):
    p = _program_path(name)
    if not os.path.exists(p):
        return _err(f"no program named {name!r}")
    return json.load(open(p))


def new_program(name, controller="CLICK"):
    if controller not in CONTROLLERS:
        return _err(f"unknown controller {controller!r}; valid: {sorted(CONTROLLERS)}")
    p = _program_path(name)
    prog = {"name": name, "controller": controller, "rungs": []}
    json.dump(prog, open(p, "w"), indent=2)
    return {"ok": True, "name": name, "controller": controller, "path": p}


def save_program(prog):
    """Persist a program dict (used by import_rll). Returns ok/error."""
    name = prog.get("name")
    if not name:
        return {"error": "program needs a 'name'"}
    # validate rungs
    for r in prog.get("rungs", []):
        err = validate_rung(r)
        if err:
            return {"error": f"rung: {err}"}
    p = _program_path(name)
    prog.setdefault("controller", "PROD3000")
    prog.setdefault("rungs", [])
    json.dump(prog, open(p, "w"), indent=2)
    return {"ok": True, "name": name, "controller": prog["controller"],
            "rungs": len(prog["rungs"]), "path": p}


def add_rung(name, comment="", logic=None, outputs=None):
    p = _program_path(name)
    if not os.path.exists(p):
        return _err(f"no program named {name!r}; call new_program first")
    prog = json.load(open(p))
    rung = {"comment": comment or "", "logic": logic or [], "outputs": outputs or []}
    err = validate_rung(rung)
    if err:
        return _err(err)
    rung["index"] = len(prog["rungs"])
    prog["rungs"].append(rung)
    json.dump(prog, open(p, "w"), indent=2)
    return {"ok": True, "rung": rung["index"], "total_rungs": len(prog["rungs"])}


def delete_program(name):
    p = _program_path(name)
    if not os.path.exists(p):
        return _err(f"no program named {name!r}")
    os.remove(p)
    return {"ok": True, "deleted": name}
