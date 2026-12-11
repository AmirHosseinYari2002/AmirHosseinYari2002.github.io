#!/usr/bin/env python3
"""Export the four measure outputs of one gold-label run as a Task C measures file (PRIVATE: judge verdicts).

Inputs (all from reasoning-anatomy v1.8.14, on the run made by taskb_gold_run.py):
  --source-run    the gold-label run
  --iq            anatomy inspect-quality output        (check episodes: target, earlier checks, S / J / R)
  --cov           anatomy inspect-coverage output       (candidate doubts: doubted content, responses)
  --rq            anatomy revise-quality output         (revision episodes: prior and revised claims, truth)
  --ri            anatomy revise-incorporation output   (slot question, values, later uses)
  --traces        Task B platform/traces.js             (the study windows and their gold segments)

Output (--output): JSON with every segment of the traces (id, tokens, text, gold label, window), and the checks,
doubts and revisions the judges produced, in package segment ids. build_items.py turns these files into items.json.
The file names judge verdicts and trace IDs: keep it private (never in the website's data folder).
"""
import argparse
import csv
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from taskb_gold_run import map_windows, read_traces_js  # noqa: E402

FORMAT = "trace-task-c/measures/v1"


def ints(v):
    if v in (None, ""):
        return []
    return [int(x) for x in (json.loads(v) if isinstance(v, str) else v)]


def opt(v, kind=str):
    if v in (None, ""):
        return None
    if kind is bool:
        return {"True": True, "False": False, "true": True, "false": False}.get(v, v) if isinstance(v, str) else bool(v)
    if kind is int:
        return int(v)
    return v


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    for a in ("source-run", "iq", "cov", "rq", "ri", "traces", "output"):
        ap.add_argument("--" + a, type=Path, required=True)
    ap.add_argument("--meta", default="{}", help="JSON object stored as `meta` (model code, judge settings)")
    args = ap.parse_args(argv)
    import reasoning_anatomy
    from reasoning_anatomy.annotation import planned_events
    from reasoning_anatomy.ledger import RunLedger

    windows, src = read_traces_js(args.traces)
    ledger = RunLedger(args.source_run, read_only=True)
    try:
        ledger.validate_stage("05_semantics")
        mapping = map_windows(ledger, windows)
        problems = {pid: p for pid, p in ledger.iter_records("01_cohort") if pid != "__frame__"}
        labels = {(e["trace_id"], e["segment_id"]): e for _, e in ledger.iter_records("05_semantics")}
        segs, seg_of_event = {}, {}
        for event_id, (seg, pid) in planned_events(ledger).items():
            seg_of_event[event_id] = seg.segment_id
            segs.setdefault(seg.trace_id, {"problem_id": pid, "segments": []})["segments"].append(seg)
    finally:
        ledger.close()
    in_window = {}
    for wid, (tid, units) in mapping.items():
        for k, event_id in enumerate(units):
            in_window[(tid, seg_of_event[event_id])] = (wid, k)
    traces = {}
    for tid, t in segs.items():
        if not any(m[0] == tid for m in mapping.values()):
            continue
        rows = []
        for s in sorted(t["segments"], key=lambda s: s.token_start):
            e = labels.get((tid, s.segment_id)) or {}
            w = in_window.get((tid, s.segment_id))
            gold = e.get("family") if e.get("annotation_source") == "human_gold" else None
            rows.append({"id": s.segment_id, "tok": [s.token_start, s.token_end], "text": s.text,
                         "section": e.get("section", "reasoning"), "gold": gold,
                         "window": w[0] if w else None, "wseg": w[1] if w else None})
        pid = t["problem_id"]
        traces[tid] = {"problem_id": pid, "question": problems[pid]["question"],
                       "windows": sorted(w for w, m in mapping.items() if m[0] == tid), "segments": rows}

    # INSPECT Quality: check episodes
    q = RunLedger(args.iq, read_only=True)
    try:
        recs = [r for _, r in q.iter_records("inspect_quality")]
    finally:
        q.close()
    units_of = {r["event_id"]: r["unit_ids"] for r in recs}
    episode_of = {(r["trace_id"], r["unit_ids"][0]): r["unit_ids"] for r in recs}
    checks = []
    for r in recs:
        if r["trace_id"] not in traces:
            continue
        d = r.get("decision") or {}
        checks.append({
            "event_id": r["event_id"], "trace_id": r["trace_id"], "unit_ids": r["unit_ids"], "status": r["status"],
            "target_status": d.get("target_status"), "target_unit_ids": d.get("target_unit_ids") or [],
            "compared_with": [units_of.get(e, []) for e in d.get("compared_with") or []],
            "judge": {k: d.get(k) for k in ("justified", "justification_reasons", "justified_cues", "substantive",
                                            "substantive_broad", "redundant", "redundancy_testable", "verdict",
                                            "procedure_kind", "procedure_unit_ids", "reaches_verdict", "warranted")},
            "repeats": [units_of.get(e, []) for e in d.get("repeats") or []]})

    # INSPECT Coverage: candidate doubts
    doubts = []
    for line in (args.cov / "inspect_coverage_diagnostics.jsonl").read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        r = json.loads(line)
        if r["trace_id"] not in traces:
            continue
        resp_units = [episode_of.get((r["trace_id"], e), [e]) for e in r.get("response_event_ids") or []]
        doubts.append({"trace_id": r["trace_id"], "unit_id": r["candidate_unit_id"],
                       "judge": {k: r.get(k) for k in ("status", "resolution", "eligible", "doubted_unit_ids",
                                                       "response_event_ids", "outcome", "outcome_corroborated",
                                                       "verdict", "lag_tokens")},
                       "response_unit_ids": resp_units})

    # REVISE Quality episodes + REVISE Incorporation
    inc = json.loads((args.ri / "revise_incorporation.json").read_text(encoding="utf-8"))
    revs = inc.get("revisions") or []
    revs = list(revs.values()) if isinstance(revs, dict) else revs
    by_episode = {r.get("episode_id"): r for r in revs}
    pairs = {}
    pf = args.ri / "incorporation_pairs.csv"
    if pf.exists():
        for p in csv.DictReader(pf.open(encoding="utf-8")):
            pairs.setdefault(p["revision_id"], []).append(
                {"unit_id": opt(p["unit_id"], int), "version": opt(p.get("version")), "status": opt(p.get("status")),
                 "I": opt(p.get("I"), int) if p.get("I") not in (None, "") else None})
    revisions = []
    for e in csv.DictReader((args.rq / "revise_quality_episodes.csv").open(encoding="utf-8")):
        if e["trace_id"] not in traces:
            continue
        r = by_episode.get(e["episode_id"])
        incorporation = None
        if r is not None:
            incorporation = {"revision_id": r["revision_id"], "status": r.get("status"), "slot": r.get("slot"),
                             "value_prior": r.get("value_prior"), "value_revised": r.get("value_revised"),
                             "window_first_unit": r.get("window_first_unit"),
                             "window_last_unit": r.get("window_last_unit"),
                             "uses": pairs.get(r["revision_id"], [])}
        revisions.append({
            "episode_id": e["episode_id"], "trace_id": e["trace_id"], "member_unit_ids": ints(e["member_unit_ids"]),
            "first_unit_id": int(e["first_unit_id"]), "last_unit_id": int(e["last_unit_id"]),
            "old_unit_ids": ints(e["old_unit_ids"]), "old_claim": opt(e["old_claim"]), "new_claim": opt(e["new_claim"]),
            "judge": {"status": e["status"], "link_status": opt(e["link_status"]), "withdrawal": opt(e["withdrawal"], bool),
                      "hedged": opt(e["hedged"], bool), "relation": opt(e["relation"]),
                      "verdict_old": opt(e["verdict_old"]), "verdict_new": opt(e["verdict_new"]),
                      "outcome": opt(e["outcome"])},
            "incorporation": incorporation})

    out = {"format": FORMAT, "package_version": reasoning_anatomy.__version__, "segmentation": src,
           "meta": json.loads(args.meta), "traces": traces, "checks": checks, "doubts": doubts, "revisions": revisions}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
    print(json.dumps({"status": "completed", "output": str(args.output), "traces": len(traces),
                      "windows": sum(len(t["windows"]) for t in traces.values()), "checks": len(checks),
                      "doubts": len(doubts), "revisions": len(revisions)}))


if __name__ == "__main__":
    sys.exit(main())
