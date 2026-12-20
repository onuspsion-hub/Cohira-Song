#!/usr/bin/env python3
"""test_rpc.py — end-to-end smoke test for the DocSmith JSON-RPC server.

Boots the real server on a free port with a throwaway output directory, then
exercises the HTTP JSON-RPC surface, the validator, all three renderers, and
the guardrails.

Usage:
    python test_rpc.py
"""

import json
import os
import socket
import sys
import tempfile
import threading
import time
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

_TMP = tempfile.mkdtemp(prefix="docsmith-test-")
os.environ["DOCSMITH_OUTPUT_DIR"] = _TMP

PASS = 0
FAIL = 0


def check(label, cond):
    global PASS, FAIL
    if cond:
        PASS += 1
        print(f"  ok   {label}")
    else:
        FAIL += 1
        print(f"  FAIL {label}")


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


def rpc(port, method, params=None, rid=1):
    body = json.dumps({"jsonrpc": "2.0", "id": rid, "method": method,
                       "params": params or {}}).encode()
    req = urllib.request.Request(
        f"http://127.0.0.1:{port}/", data=body,
        headers={"Content-Type": "application/json"}, method="POST")
    with urllib.request.urlopen(req, timeout=20) as resp:
        return json.loads(resp.read())


def action(port, name, params=None):
    return rpc(port, "docsmith.execute", {"action": name, "params": params or {}})


# ── a valid draft for incident_postmortem (380-word floor) ───────────────────

GOOD = {
    "incident_summary": (
        "On 2026-02-11 at 14:20 UTC the checkout API began returning 503 "
        "responses to 38% of requests. The cause was connection pool "
        "exhaustion: a worker-tier scale-out on 2026-02-04 tripled the number "
        "of concurrent database connections while the pool size in "
        "config/database.yaml stayed at 20. The condition persisted for 21 "
        "minutes until the pool size was raised. No data was lost and no "
        "payment was double-charged."
    ),
    "impact": (
        "38% of checkout requests failed between 14:20 and 14:41 UTC. "
        "Approximately 4,100 customers saw an error page. 312 of them retried "
        "and succeeded; 47 abandoned the cart. No orders were lost because the "
        "failure happened before the payment authorisation step. Support "
        "received 61 tickets over the following two days, all resolved."
    ),
    "timeline": (
        "| Time | Event | Source |\n"
        "| --- | --- | --- |\n"
        "| 14:20 UTC | 503 rate crosses 30% | Alertmanager |\n"
        "| 14:26 UTC | On-call acknowledges | PagerDuty |\n"
        "| 14:38 UTC | Pool exhaustion identified | Grafana |\n"
        "| 14:41 UTC | Pool size raised to 60 | Deploy log |"
    ),
    "root_cause_analysis": (
        "The connection pool was sized at 20 when the service was written for "
        "a single worker instance. Release 4.2 on 2026-02-04 scaled the worker "
        "tier to three instances, each opening its own 20-connection pool, so "
        "the database received 60 concurrent connections against a hard limit "
        "of 50. Connections queued, request handling exceeded the 5 second "
        "timeout, and the 503s followed. The sizing was never revisited because "
        "the pool size lives in a configuration file that the scale-out "
        "runbook does not reference."
    ),
    "contributing_factors": (
        "The scale-out runbook has no step that reviews connection pool sizing. "
        "There was no alert on connection count, only on request error rate, so "
        "the condition was detected by its symptom rather than its cause. The "
        "database connection limit of 50 was documented only in the provider "
        "console and not in the service repository."
    ),
    "detection_and_response": (
        "Detection came from the 503-rate alert at 14:20 UTC, within 90 seconds "
        "of the first failure. The on-call acknowledged at 14:26 and correlated "
        "the error rate with connection metrics at 14:38. The fix was a "
        "configuration change applied at 14:41 without a restart. Response was "
        "within the 30 minute target; detection was within the 2 minute target."
    ),
    "corrective_actions": (
        "| Action | Owner | Due Date | Status |\n"
        "| --- | --- | --- | --- |\n"
        "| Add connection-count alert at 80% of the provider limit | R. Okafor | 2026-02-18 | Open |\n"
        "| Add a pool-sizing review step to the scale-out runbook | M. Adeyemi | 2026-02-25 | Open |\n"
        "| Document the database connection limit in the service repository | R. Okafor | 2026-02-18 | Open |"
    ),
    "lessons_learned": (
        "Capacity changes that alter concurrency must be treated as schema "
        "changes: they need a review step, not just a deploy. The gap here was "
        "not engineering judgement but process — nobody was asked to think about "
        "pool sizing during a scale-out, and no signal existed to prompt them. "
        "Alerting on the cause rather than only the symptom would have surfaced "
        "this before any customer was affected."
    ),
}

# a deliberately broken draft: wrong columns, a placeholder, a short section
BAD = {
    "incident_summary": "It broke. [TBD]",
    "impact": "Some people were affected.",
    "timeline": "We had an incident at 2pm and then we fixed it later on.",
    "root_cause_analysis": "Human error.",
    "contributing_factors": "N/A",
    "detection_and_response": "We noticed.",
    "corrective_actions": "Be more careful next time.",
    "lessons_learned": "Lessons were learned.",
}


def main():
    import app as rpc_app

    port = free_port()
    t = threading.Thread(target=rpc_app.serve, args=(port,), daemon=True)
    t.start()

    for _ in range(60):
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.5):
                break
        except OSError:
            time.sleep(0.1)

    print(f"server on port {port}\n")

    # ── JSON-RPC core ────────────────────────────────────────────────────────
    print("json-rpc:")
    ping = rpc(port, "rpc.ping")
    check("rpc.ping", ping.get("result", {}).get("pong") is True)

    disc = rpc(port, "rpc.discover")
    names = [m["name"] for m in disc["result"]["methods"]]
    check("rpc.discover lists execute", "docsmith.execute" in names)
    check("rpc.discover advertises http only",
          disc["result"].get("transport") == ["http"])

    acts = rpc(port, "docsmith.list_actions")["result"]
    check("list_actions has the 5 actions",
          set(acts) >= {"list_templates", "get_template_info",
                        "validate_draft", "render_document"})

    unknown = rpc(port, "nope.method")
    check("unknown method -> -32601", unknown["error"]["code"] == -32601)

    bad_params = rpc(port, "docsmith.execute", {"nope": 1})
    check("missing action -> -32602", bad_params["error"]["code"] == -32602)

    # ── list_templates ───────────────────────────────────────────────────────
    print("list_templates:")
    lt = action(port, "list_templates")["result"]
    check("32 templates", lt["count"] == 32)
    check("every entry has doc + lines",
          all("doc" in r and "lines" in r for r in lt["templates"]))
    payload_chars = len(json.dumps(lt, indent=2))
    check(f"payload {payload_chars} chars < 7500 (SONG inline limit)",
          payload_chars < 7500)

    cats = action(port, "list_templates", {"category": "comms"})["result"]
    check("category filter works", cats["count"] == 6)
    bad_cat = action(port, "list_templates", {"category": "nope"})["result"]
    check("unknown category -> error + hint", "error" in bad_cat and "hint" in bad_cat)

    # ── get_template_info ────────────────────────────────────────────────────
    print("get_template_info:")
    info = action(port, "get_template_info", {"template_id": "incident_postmortem"})["result"]
    check("required_sections present", len(info["required_sections"]) == 8)
    check("skeleton keys == required sections",
          set(info["skeleton"].keys()) == set(info["required_sections"]))
    check("required_tables carry columns",
          all(t["columns"] for t in info["required_tables"]))
    check("intake questions present", len(info["mandatory_intake_questions"]) >= 4)
    check("blueprint_lines present", "blueprint_lines" in info)

    bad_tid = action(port, "get_template_info", {"template_id": "nope"})["result"]
    check("unknown template -> error + all ids",
          "error" in bad_tid and len(bad_tid.get("template_ids", [])) == 32)

    # ── validate_draft ───────────────────────────────────────────────────────
    print("validate_draft:")
    v = action(port, "validate_draft",
               {"template_id": "incident_postmortem", "sections": GOOD})["result"]
    check("good draft validates", v.get("valid") is True)

    v = action(port, "validate_draft",
               {"template_id": "incident_postmortem", "sections": BAD})["result"]
    check("bad draft rejected", v.get("valid") is False)
    check("bad draft has error + hint", "error" in v and "hint" in v)
    # Checks run keys -> tables -> placeholders -> length, so the most
    # fundamental problem comes back first. The bad draft is missing a table
    # before it has a placeholder.
    check("most-fundamental error first (table before placeholder)",
          "pipe table" in v["error"])

    # With the tables fixed, the placeholder is the next thing to surface.
    placeholder_only = dict(GOOD)
    placeholder_only["impact"] = GOOD["impact"] + " [TBD]"
    v = action(port, "validate_draft",
               {"template_id": "incident_postmortem",
                "sections": placeholder_only})["result"]
    check("placeholder named in the error",
          v.get("valid") is False and "[TBD]" in v["error"])

    # unknown key
    v = action(port, "validate_draft", {
        "template_id": "incident_postmortem",
        "sections": {**GOOD, "summary": "x"},
    })["result"]
    check("unknown key rejected", v.get("valid") is False and "summary" in v["error"])
    check("unknown key error lists valid keys", "valid_keys" in v)

    # missing required section
    partial = dict(GOOD)
    del partial["impact"]
    v = action(port, "validate_draft",
               {"template_id": "incident_postmortem", "sections": partial})["result"]
    check("missing section rejected", v.get("valid") is False and "impact" in v["error"])

    # wrong columns
    wrong = dict(GOOD)
    wrong["timeline"] = "| When | What |\n| --- | --- |\n| 14:20 | broke |"
    v = action(port, "validate_draft",
               {"template_id": "incident_postmortem", "sections": wrong})["result"]
    check("wrong columns rejected", v.get("valid") is False)
    check("wrong columns shows expected", "expected_columns" in v)

    # no table at all
    notable = dict(GOOD)
    notable["timeline"] = "Something happened at 14:20 and then we fixed it."
    v = action(port, "validate_draft",
               {"template_id": "incident_postmortem", "sections": notable})["result"]
    check("missing table rejected", v.get("valid") is False and "pipe table" in v["error"])

    # too short
    short = dict(GOOD)
    short["impact"] = "It was bad."
    v = action(port, "validate_draft",
               {"template_id": "incident_postmortem", "sections": short})["result"]
    check("short section rejected", v.get("valid") is False and "too short" in v["error"])

    # ── render_document ──────────────────────────────────────────────────────
    print("render_document:")

    # refuses an invalid draft (md so the docx probe can't mask the verdict)
    r = action(port, "render_document", {
        "template_id": "incident_postmortem", "title": "Bad",
        "sections": BAD, "format": "md",
    })["result"]
    check("invalid draft blocked", r.get("valid") is False and "path" not in r)

    for fmt in ("md", "html", "docx"):
        r = action(port, "render_document", {
            "template_id": "incident_postmortem",
            "title": "Checkout API outage",
            "metadata": {"author": "R. Okafor", "date": "2026-02-12",
                         "document_id": "INC-2026-004", "status": "Final"},
            "sections": GOOD,
            "format": fmt,
        })["result"]
        if r.get("ok"):
            p = Path(r["path"])
            check(f"{fmt} rendered -> {p.name}", p.exists() and p.stat().st_size > 500)
            check(f"{fmt} word_count reported", r["word_count"] > 300)
            check(f"{fmt} sections_rendered == 8", r["sections_rendered"] == 8)
        else:
            # docx may be unavailable; that is a valid degraded state
            if fmt == "docx" and "alternative" in r:
                print(f"  skip docx unavailable: {r['error']}")
            else:
                check(f"{fmt} rendered", False)

    # html content sanity
    r = action(port, "render_document", {
        "template_id": "incident_postmortem", "title": "HTML check",
        "sections": GOOD, "format": "html", "filename": "check.html",
    })["result"]
    html = Path(r["path"]).read_text(encoding="utf-8")
    check("html is self-contained (inline style)", "<style>" in html)
    check("html has a real <table>", "<table" in html and "<thead>" in html)
    check("html escapes properly", "<script" not in html)

    # empty metadata fields omitted
    r = action(port, "render_document", {
        "template_id": "cover_letter", "title": "Empty meta check",
        "metadata": {"author": "A. Person", "date": "", "document_id": ""},
        "sections": {
            "hook_role_fit": (
                "Your Staff Engineer role on the payments platform is the first "
                "posting I have seen that puts reconciliation reliability in the "
                "title. I have spent the last four years doing exactly that: at "
                "Northgate I rebuilt the reconciliation pipeline that closes 1.2 "
                "million transactions a night with zero missed closes."
            ),
            "quantified_achievements": (
                "| Achievement | Metric | Relevance |\n"
                "| --- | --- | --- |\n"
                "| Rebuilt nightly reconciliation pipeline | 1.2M transactions per night | Core requirement |"
            ),
            "company_mission_alignment": (
                "Your public engineering notes describe the settlement rewrite as "
                "a reliability problem rather than a latency one. That matches how "
                "I have approached the same class of system for four years, and it "
                "is the reason I am applying to this team specifically. The part I "
                "want to work on is the reconciliation edge: the cases where the "
                "ledger and the processor disagree and someone has to decide which "
                "one is right."
            ),
            "call_to_action": (
                "I would welcome a conversation in the next two weeks and can "
                "start within one month of an offer. The best way to reach me is "
                "the email address on my application; I can also walk through the "
                "Northgate reconciliation design if that would be useful."
            ),
        },
        "format": "md", "filename": "meta.md",
    })["result"]
    md = Path(r["path"]).read_text(encoding="utf-8")
    check("empty metadata omitted", "Document ID" not in md and "Status" not in md)
    check("non-empty metadata kept", "A. Person" in md)

    # force overrides validation
    r = action(port, "render_document", {
        "template_id": "incident_postmortem", "title": "Forced",
        "sections": BAD, "format": "md", "filename": "forced.md", "force": True,
    })["result"]
    check("force writes an invalid draft", r.get("ok") is True and r.get("forced") is True)

    # filename sanitisation
    r = action(port, "render_document", {
        "template_id": "incident_postmortem", "title": "Sanitise",
        "sections": GOOD, "format": "md", "filename": 'bad<>:"|?*name.md',
    })["result"]
    check("filename sanitised", r.get("ok") and "<" not in Path(r["path"]).name)

    # path traversal attempt
    r = action(port, "render_document", {
        "template_id": "incident_postmortem", "title": "Escape",
        "sections": GOOD, "format": "md", "filename": "../../escaped.md",
    })["result"]
    check("path traversal confined",
          r.get("ok") and Path(r["path"]).parent == Path(_TMP))

    # unknown format
    r = action(port, "render_document", {
        "template_id": "incident_postmortem", "sections": GOOD, "format": "pdf",
    })["result"]
    check("unknown format -> error + hint", "error" in r and "hint" in r)

    # unknown action
    r = action(port, "frobnicate")["result"]
    check("unknown action -> error + actions", "error" in r and "actions" in r)

    # ── the document library (UI + model share this) ─────────────────────────
    print("library:")
    ld = action(port, "list_documents")["result"]
    check("list_documents lists what we rendered", ld["count"] >= 1)
    check("each row has stem + formats + editable",
          all("stem" in d and "formats" in d and "editable" in d
              for d in ld["documents"]))
    check("rendered docs are editable (sidecar written)",
          any(d["editable"] for d in ld["documents"]))

    # the incident_postmortem html render from earlier has a sidecar
    stem = next(d["stem"] for d in ld["documents"]
                if d["template_id"] == "incident_postmortem"
                and "html" in d["formats"])
    od = action(port, "open_document", {"stem": stem})["result"]
    check("open_document returns the source", "sections" in od)
    check("open_document returns section_meta for the UI",
          "section_meta" in od and len(od["section_meta"]) == 8)
    check("section_meta carries table columns",
          any(m["table"] and m["columns"] for m in od["section_meta"]))
    check("open_document has the sidecar metadata",
          od.get("template_id") == "incident_postmortem" and od.get("editable"))

    # edit and save
    edited = dict(od["sections"])
    edited["incident_summary"] = edited["incident_summary"].replace(
        "38% of requests", "41% of requests")
    sv = action(port, "save_document", {"stem": stem, "sections": edited})["result"]
    check("save_document succeeds", sv.get("ok") is True)
    check("save_document reports the path", Path(sv["path"]).exists())
    od2 = action(port, "open_document", {"stem": stem})["result"]
    check("edit persisted to the sidecar",
          "41% of requests" in od2["sections"]["incident_summary"])

    # a save that breaks the schema is rejected the same way the model's is
    broken = dict(od["sections"])
    broken["timeline"] = "we had an outage and then we fixed it"
    bv = action(port, "save_document", {"stem": stem, "sections": broken})["result"]
    check("invalid save rejected with a hint",
          bv.get("valid") is False and "hint" in bv and "pipe table" in bv["error"])
    od3 = action(port, "open_document", {"stem": stem})["result"]
    check("rejected save did not change the document",
          "we had an outage" not in od3["sections"]["timeline"])

    # traversal on the stem
    tv = action(port, "open_document", {"stem": "../../etc/passwd"})["result"]
    check("stem traversal rejected", "error" in tv and "sections" not in tv)

    # unknown stem
    uv = action(port, "open_document", {"stem": "no-such-stem"})["result"]
    check("unknown stem -> error + hint", "error" in uv and "hint" in uv)

    # ── the UI itself is served ──────────────────────────────────────────────
    print("ui:")
    for path, needle in (("/", b"DocSmith"), ("/app.js", b"/api/documents"),
                         ("/styles.css", b"--accent")):
        try:
            with urllib.request.urlopen(
                    f"http://127.0.0.1:{port}{path}", timeout=10) as resp:
                body = resp.read()
                check(f"GET {path} serves the UI", resp.status == 200 and needle in body)
        except Exception as e:
            check(f"GET {path} serves the UI", False)

    try:
        with urllib.request.urlopen(
                f"http://127.0.0.1:{port}/api/documents", timeout=10) as resp:
            payload = json.loads(resp.read())
            check("GET /api/documents", "documents" in payload)
    except Exception:
        check("GET /api/documents", False)

    try:
        with urllib.request.urlopen(
                f"http://127.0.0.1:{port}/doc/{stem}", timeout=10) as resp:
            body = resp.read()
            check("GET /doc/<stem> serves the rendered html",
                  resp.status == 200 and b"<html" in body.lower())
    except Exception:
        check("GET /doc/<stem> serves the rendered html", False)

    try:
        urllib.request.urlopen(f"http://127.0.0.1:{port}/../app.py", timeout=10)
        check("static path traversal blocked", False)
    except urllib.error.HTTPError as e:
        check("static path traversal blocked", e.code in (403, 404))

    # ── education templates ──────────────────────────────────────────────────
    print("education:")
    edu = action(port, "list_templates", {"category": "education"})["result"]
    check("5 education templates", edu["count"] == 5)
    check("education ids present",
          {d["id"] for d in edu["templates"]} ==
          {"lab_report", "book_report", "research_paper",
           "presentation_outline", "short_answer"})
    check("education blueprint doc",
          all(d["doc"] == "tool-docsmith-07-education.md"
              for d in edu["templates"]))

    # a good lab report validates and renders
    LAB = {
        "question": (
            "Do dry beans gain mass when soaked in water for 48 hours?"
        ),
        "hypothesis": (
            "I think the beans will gain mass because water moves into the "
            "bean through its seed coat. If that is right, the beans will "
            "weigh more after soaking than before."
        ),
        "materials": (
            "| Item | Quantity | Notes |\n| --- | --- | --- |\n"
            "| Dried beans | 6 | Same variety |\n"
            "| Kitchen scale | 1 | Reads to 0.1 g |"
        ),
        "method": (
            "| Step | What Was Done |\n| --- | --- |\n"
            "| 1 | Weighed each dry bean and recorded the mass |\n"
            "| 2 | Soaked all six in 200 ml of tap water for 48 hours |\n"
            "| 3 | Blotted dry and weighed each bean again |"
        ),
        "observations": (
            "| Measurement | Value | Unit | Notes |\n| --- | --- | --- | --- |\n"
            "| Mean mass at start | 12.4 | g | Dry, room temperature |\n"
            "| Mean mass after 48h | 15.1 | g | Soft, slightly wrinkled |"
        ),
        "analysis": (
            "The mean mass rose from 12.4 g to 15.1 g, a gain of 2.7 g or "
            "about 22% of the starting mass. All six beans gained mass, and "
            "none lost any. That is consistent with the hypothesis: water "
            "entered the bean through the seed coat. The beans were also "
            "visibly larger and softer after soaking, which supports the same "
            "explanation."
        ),
        "conclusion": (
            "The hypothesis was supported. Beans soaked for 48 hours gained "
            "about 22% of their starting mass. This was one trial with six "
            "beans, so the result should be checked with more beans and a "
            "longer soaking time before it is treated as general."
        ),
    }
    v = action(port, "validate_draft",
               {"template_id": "lab_report", "sections": LAB})["result"]
    check("good lab report validates", v.get("valid") is True)

    r = action(port, "render_document", {
        "template_id": "lab_report", "title": "Bean soaking experiment",
        "metadata": {"author": "A. Student", "date": "2026-03-02"},
        "sections": LAB, "format": "html",
    })["result"]
    check("lab report renders", r.get("ok") is True and Path(r["path"]).exists())

    # an invented measurement with no unit is rejected
    bad_obs = dict(LAB)
    bad_obs["observations"] = (
        "| Measurement | Value | Unit | Notes |\n| --- | --- | --- | --- |\n"
        "| Weight | 15 | - | It got heavier |"
    )
    v = action(port, "validate_draft",
               {"template_id": "lab_report", "sections": bad_obs})["result"]
    check("education draft still validated (placeholder cell rejected)",
          v.get("valid") is False)

    # short_answer: the low floor means a short correct answer passes
    SA = {
        "question": "What is the area of a rectangle 4.5 m by 3.2 m?",
        "answer": "The area is 14.4 square metres.",
        "working": (
            "Area = length x width = 4.5 m x 3.2 m = 14.4 m squared."
        ),
        "explanation": (
            "The answer is in square metres because area multiplies two "
            "lengths together. Estimating 4 x 3 = 12 confirms 14.4 is "
            "the right order of magnitude."
        ),
    }
    v = action(port, "validate_draft",
               {"template_id": "short_answer", "sections": SA})["result"]
    check("short_answer accepts a genuinely short answer",
          v.get("valid") is True)

    # ── self_check ───────────────────────────────────────────────────────────
    print("self_check:")
    sc = action(port, "self_check")["result"]
    check("self_check ok", sc.get("ok") is True)
    check("32 blueprints found", sc.get("blueprints_found") == 32)
    check("8 tooldocs", sc.get("tooldocs_count") == 8)

    # ── docx availability is reported honestly ───────────────────────────────
    print("docx probe:")
    info = action(port, "get_template_info", {"template_id": "sop"})["result"]
    check("docx_available reported", "docx_available" in info)

    print(f"\n{PASS} passed, {FAIL} failed")
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
