#!/usr/bin/env python3
"""ladder_export.py - export to Productivity Suite .rll XML (new adcXmlRll* schema).

Faithful export built from the decoded corpus. Emits the real instruction
vocabulary (adcInstNO/NC/NOE/NCE, OUT/SET/RST, TMR, SCNT, COMP, MATH, ...)
with the correct operand shapes. Round-trips generic blocks (imported from
real files) via their preserved `rawType`.

The .rll schema facts this relies on (decoded from AutomationDirect examples):
  * Contacts/coils:  <operand><data xsi:type="tagStub"><name>...
  * Timers (TMR):    currentValue/gtPresetBit (tagStub) + presetValue (adcConstTag)
  * Counters (SCNT): currentValue/doneBit (tagStub) + presetValue (adcConstTag)
  * Compare (COMP):  operand (tagStub) + compareTarget (const/tag) + compareType 0..5
  * Math (MATH):     formula[] fragments + output (tagStub)
  * Layout (elementType=1) is omitted; instructions are serialized in position
    order, which Productivity Suite re-flows on import.
"""
import html
import uuid

# canonical kind -> adcInst type
INST_TYPE = {
    "NO": "adcInstNO", "NC": "adcInstNC", "NOE": "adcInstNOE", "NCE": "adcInstNCE",
    "OUT": "adcInstOUT", "SET": "adcInstSET", "RST": "adcInstRST",
    "TMR": "adcInstTMR", "CNT": "adcInstSCNT", "COMP": "adcInstCOMP",
    "MATH": "adcInstMATH",
    "CPY": "adcInstCPY", "MWX": "adcInstMWX", "MRX": "adcInstMRX",
    "PRTXT": "adcInstPRTXT", "PKS": "adcInstPKS", "PKB": "adcInstPKB",
    "UNPKS": "adcInstUNPKS", "UNPKB": "adcInstUNPKB",
    "INCDEC": "adcInstINCDEC", "SCALE": "adcInstSCALE", "SCALEN": "adcInstSCALEN",
    "AIN": "adcInstAIN", "AFL": "adcInstAFL", "AFILL": "adcInstAFILL",
    "ASTAT": "adcInstASTAT", "CNTRL": "adcInstCNTRL", "CPC": "adcInstCPC",
    "CPE": "adcInstCPE", "CHG": "adcInstCHG", "DBN": "adcInstDBN",
    "FOR": "adcInstFOR", "NEXT": "adcInstNEXT", "CALL": "adcInstCALL",
    "TIME": "adcInstTIME", "TSYN": "adcInstTSYN", "SPOS": "adcInstSPOS",
    "VMW": "adcInstVMW",
}

COMPARE_TYPE = {"EQ": 0, "NE": 1, "GT": 2, "GE": 3, "LT": 4, "LE": 5}

_uid = lambda: "SWR-%06d" % (uuid.uuid4().int % 1000000)


def _tag_stub(name, typ=151):
    return (
        '<data xsi:type="tagStub">'
        f'<ID>{_uid()}</ID>'
        f'<name>{html.escape(str(name))}</name>'
        f'<type>{typ}</type>'
        '</data>'
    )


def _const_tag(value):
    v = str(value)
    return (
        '<data xsi:type="adcConstTag">'
        '<comment/>'
        '<dataType>43</dataType>'
        '<selectFlag>false</selectFlag>'
        '<structureElement>false</structureElement>'
        f'<tagName>CONSTS32-{_uid()}</tagName>'
        f'<constText>{html.escape(v)}</constText>'
        '<constValue xsi:type="adcInt32">'
        '<remoteAccess>false</remoteAccess>'
        f'<value>{html.escape(v)}</value>'
        '</constValue>'
        '<defaultFormat>Decimal</defaultFormat>'
        '</data>'
    )


def _operand(data_xml):
    return f'<operand>{data_xml}<dataType>0</dataType><enabled>true</enabled></operand>'


def _value_field(field, data_xml):
    return f'<{field}>{data_xml}<dataType>9</dataType><enabled>true</enabled></{field}>'


def _common():
    return ("<comment/><inUse>true</inUse>"
            '<indexTagNameMap xsi:type="map"><type>java.util.HashMap</type></indexTagNameMap>'
            "<isEnabled>true</isEnabled><isValid>true</isValid>")


def _structure_name():
    return ('<structureName><data xsi:type="xs:string"/><dataType>0</dataType>'
            '<enabled>true</enabled></structureName><usingStructure>false</usingStructure>')


def _instruction(elem):
    kind = elem.get("kind")
    raw = elem.get("rawType")
    itype = "adcInst" + (raw if raw else kind) if raw else INST_TYPE.get(kind, "adcInstNOP")
    inner = [_common()]
    tag = elem.get("tag", "")

    if kind in ("NO", "NC", "NOE", "NCE"):
        inner.append(_operand(_tag_stub(tag)))
        if kind in ("NOE", "NCE"):
            inner.append("<edgeType>0</edgeType>")
    elif kind in ("OUT", "SET", "RST"):
        inner.append(_operand(_tag_stub(tag)))
        inner.append("<oneShot>false</oneShot>")
    elif kind == "TMR":
        inner.append(_value_field("currentValue", _tag_stub(tag)))
        inner.append(_value_field("gtPresetBit", _tag_stub(tag + "Done", 14)))
        inner.append(_value_field("presetValue", _const_tag(elem.get("preset", ""))))
        inner.append("<reset>false</reset><resetAutomatically>false</resetAutomatically>")
        inner.append(_value_field("resetValue", _const_tag(0)))
        tb = {"ms": 0, "s": 1, "m": 2, "h": 3}.get(elem.get("timebase", "s"), 1)
        inner.append(f"<timeBase>{tb}</timeBase><timeDown>false</timeDown><timeUp>false</timeUp>")
    elif kind == "CNT":
        inner.append(_value_field("currentValue", _tag_stub(tag)))
        inner.append(_value_field("doneBit", _tag_stub(tag + "Done", 14)))
        inner.append(_value_field("presetValue", _const_tag(elem.get("preset", ""))))
        inner.append("<reset>false</reset><enable>false</enable><oneShot>true</oneShot>")
    elif kind == "COMP":
        inner.append(_operand(_tag_stub(elem.get("a", ""))))
        b = elem.get("b", "")
        b_xml = _const_tag(b)
        inner.append(f'<compareTarget>{b_xml}<dataType>9</dataType><enabled>true</enabled></compareTarget>')
        inner.append(f'<compareType>{COMPARE_TYPE.get(elem.get("op", "EQ"), 0)}</compareType>')
    elif kind == "MATH":
        formula = elem.get("formula", "")
        dest = elem.get("dest", "")
        # formula fragments: split on [tag] placeholders, else single output ref
        if formula:
            import re as _re
            parts = _re.split(r"(\[[^\]]*\])", formula)
            for p in parts:
                if not p:
                    continue
                if p.startswith("[") and p.endswith("]"):
                    tag = p[1:-1]
                    inner.append(f'<formula xsi:type="adcDataOperand">{_tag_stub(tag)}'
                                 '<dataType>0</dataType><enabled>true</enabled></formula>')
                else:
                    inner.append(f'<formula xsi:type="xs:string">{html.escape(p)}</formula>')
        else:
            inner.append(f'<formula xsi:type="adcDataOperand">{_tag_stub(dest)}'
                         '<dataType>0</dataType><enabled>true</enabled></formula>')
        inner.append(f'<output>{_tag_stub(dest)}<dataType>0</dataType><enabled>true</enabled></output>')
        inner.append("<enable>false</enable>")
    else:
        # generic block: minimal faithful body using rawType
        if tag:
            inner.append(_operand(_tag_stub(tag)))

    inner.append("<rungPlacements>1</rungPlacements>")
    inner.append(_structure_name())
    return f'<instruction xsi:type="{itype}">{"".join(inner)}</instruction>'


def _element(elem, pos):
    return (
        '<elements xsi:type="adcXmlRllElement">'
        '<elementType>0</elementType>'
        + _instruction(elem)
        + '<subType>0</subType>'
        f'<position>{pos}</position>'
        '<repeat>0</repeat>'
        '</elements>'
    )


def _rung_block(comment, seq, rung_no, sub_no):
    parts = [f'<comment>{html.escape(comment)}</comment>',
             "<disabled>false</disabled>"]
    for pos, e in enumerate(seq):
        parts.append(_element(e, pos))
    return (f'<rungs xsi:type="adcXmlRllRung">{"".join(parts)}'
            f'<rungNumber>{rung_no}</rungNumber>'
            f'<subRungNumber>{sub_no}</subRungNumber></rungs>')


def _rung(rung, rung_no):
    blocks = []
    logic = rung.get("logic", [])
    outputs = rung.get("outputs", [])
    comment = rung.get("comment", "")

    # split logic into main series + OR branches
    main = []
    branches = []
    for elem in logic:
        if "or" in elem:
            brs = elem["or"]
            if brs:
                main.extend(brs[0])       # first branch is the main path
                branches.extend(brs[1:])  # rest are parallel
        else:
            main.append(elem)

    blocks.append(_rung_block(comment, main + outputs, rung_no, 0))
    for bi, br in enumerate(branches, start=1):
        blocks.append(_rung_block("", br, rung_no, bi))
    return "\n".join(blocks)


def export_rll(prog):
    rungs = prog.get("rungs", [])
    body = [ _rung(r, i) for i, r in enumerate(rungs) ]
    return ('<?xml version="1.0" ?>\n'
            '<Program xmlns:xs="http://www.w3.org/2001/XMLSchema" '
            'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">\n'
            + "\n".join(body) +
            '\n</Program>')
