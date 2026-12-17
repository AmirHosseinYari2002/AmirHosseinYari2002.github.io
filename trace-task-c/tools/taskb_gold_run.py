#!/usr/bin/env python3
"""Make a reasoning-anatomy run whose labels are the Task B GOLD action labels.

Input: a finished Task B package run (`anatomy relabel --segments <gold spans> --label-only-segments`, v1.8.14):
inside the 36 study windows its segments ARE the adjudicated human gold segments, labelled by a judge. This script
copies that run and, for every window segment, replaces the judge's label by the gold label (agreed or adjudicated),
then reseals stage 05_semantics with the package's own ledger (`seal_stage`), so every package command that reads
the run validates it as usual. Nothing else changes: the trace text, segmentation, configuration and stages 00-04
are identical to the source run.

The gold records carry the gold label as `family` / `action_code`, `annotation_source: "human_gold"` and no
`label_tests` (the package then treats INSPECT segments as assessing, as for older runs).

    python taskb_gold_run.py --source-run <run> --run-dir <new run> --traces traces.js --gold taskB_gold_labels.json

Prints a JSON summary. Needs the reasoning-anatomy package (v1.8.14) importable.
"""
import argparse
import json
import re
import shutil
import sys
from pathlib import Path

LABELS = ("CONSTRUCT", "INSPECT", "REVISE", "REDIRECT", "NONACTION")
STAGE = "05_semantics"


def read_traces_js(path):
    raw = Path(path).read_text(encoding="utf-8")
    k = raw.index("window.TRACES = ") + len("window.TRACES = ")
    src = json.loads(re.search(r"window\.TASKB_SOURCE = (\{.*?\});", raw).group(1))
    return json.loads(raw[k: raw.rindex(";")]), src


def nonspace(text, a, b):
    return sum(1 for ch in text[a:b] if not ch.isspace())


def map_windows(ledger, windows):
    """window id -> (trace_id, [package event id per website segment]) for the windows of this run."""
    from reasoning_anatomy.annotation import planned_events
    texts = {tid: rec["completion_text"] for tid, rec in ledger.iter_records("02_natural")}
    by_trace = {}
    for unit_id, (seg, _pid) in planned_events(ledger).items():
        by_trace.setdefault(seg.trace_id, []).append((unit_id, seg))
    out = {}
    for w in windows:
        hits = [(tid, t.find(w["text"])) for tid, t in texts.items() if w["text"] in t]
        if not hits:
            continue
        if len(hits) > 1 or texts[hits[0][0]].count(w["text"]) != 1:
            raise SystemExit(f"{w['id']}: the window text is not unique in this run")
        tid, base = hits[0]
        comp = texts[tid]
        ws = [(base + a, base + b) for _, a, b in w["segs"]]
        parts = [[] for _ in ws]
        end = base + len(w["text"])
        for unit_id, seg in by_trace.get(tid, []):
            if seg.char_end <= base or seg.char_start >= end:
                continue
            ov = [nonspace(comp, max(seg.char_start, a), min(seg.char_end, b)) if seg.char_start < b and seg.char_end > a else 0
                  for a, b in ws]
            if max(ov) == 0:
                continue
            parts[ov.index(max(ov))].append(unit_id)
        bad = [k for k, p in enumerate(parts) if len(p) != 1]
        if bad:
            raise SystemExit(f"{w['id']}: website segment(s) {bad} are not exactly one package segment "
                             "(the source run does not hold the gold segments)")
        out[w["id"]] = (tid, [p[0] for p in parts])
    return out


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--source-run", type=Path, required=True)
    ap.add_argument("--run-dir", type=Path, required=True)
    ap.add_argument("--traces", type=Path, required=True, help="Task B platform/traces.js (gold segments)")
    ap.add_argument("--gold", type=Path, required=True, help="Task B human_labels/taskB_gold_labels.json")
    args = ap.parse_args(argv)
    from reasoning_anatomy.ledger import RunLedger, atomic_write_text
    from reasoning_anatomy.ids import file_digest

    windows, src = read_traces_js(args.traces)
    gold = json.loads(args.gold.read_text(encoding="utf-8"))
    if gold.get("format") != "trace-task-b/gold-labels/v1":
        raise SystemExit("not a Task B gold-labels file")
    if not gold.get("complete"):
        raise SystemExit("the gold labels are not complete (pending segments): finish the adjudication first")
    if gold["segmentation"]["judge"] != src["judge"]:
        raise SystemExit("the gold labels and traces.js use different segmentations")
    gw = {w["id"]: w for w in gold["windows"]}
    for w in windows:
        g = gw.get(w["id"])
        if g is None or g["seg_sha256"] != w["seg_sha256"] or len(g["gold"]) != len(w["segs"]):
            raise SystemExit(f"{w['id']}: gold labels and traces.js segments differ")

    if args.run_dir.exists():
        raise SystemExit(f"{args.run_dir} exists: remove it first (the gold run is always rebuilt from the source)")
    shutil.copytree(args.source_run, args.run_dir, ignore=shutil.ignore_patterns("run.lock", "*.sqlite3-shm"))
    ledger = RunLedger(args.run_dir)
    try:
        ledger.validate_stage(STAGE)
        mapping = map_windows(ledger, windows)
        conn = ledger.connection
        counts, sources, changed = {}, {}, 0
        new_records = {}
        for wid, (tid, units) in mapping.items():
            g = gw[wid]
            for k, unit_id in enumerate(units):
                label, source = g["gold"][k], g["source"][k]
                if label not in LABELS:
                    raise SystemExit(f"{wid} segment {k}: gold label {label!r}")
                row = conn.execute("SELECT state FROM units WHERE stage=? AND unit_id=?", (STAGE, unit_id)).fetchone()
                if row is None or row["state"] != "COMMITTED":
                    raise SystemExit(f"{wid} segment {k}: no label record in the source run")
                old = ledger.load_unit(STAGE, unit_id)
                rec = {key: v for key, v in old.items() if key not in ("label_tests",)}
                rec.update({"action_code": label, "family": label, "annotation_source": "human_gold",
                            "status": "SUCCESS", "gold_source": source, "judge_label": old.get("family")})
                if old.get("family") != label:
                    changed += 1
                new_records[unit_id] = rec
                counts[label] = counts.get(label, 0) + 1
                sources[source] = sources.get(source, 0) + 1
        if not new_records:
            raise SystemExit("no study window is in this run")
        # Re-open the stage, rewrite the window records through the ledger's record layout, seal again.
        with conn:
            conn.execute("UPDATE stages SET state='RUNNING',snapshot_id=NULL,ended_at=NULL WHERE stage=?", (STAGE,))
        for unit_id, rec in new_records.items():
            row = conn.execute("SELECT record_path FROM units WHERE stage=? AND unit_id=?", (STAGE, unit_id)).fetchone()
            path = args.run_dir / row["record_path"]
            atomic_write_text(path, json.dumps(rec, ensure_ascii=False, sort_keys=True, indent=2) + "\n")
            with conn:
                conn.execute("UPDATE units SET record_sha256=?,status='SUCCESS',error_category=NULL WHERE stage=? AND unit_id=?",
                             (file_digest(path), STAGE, unit_id))
        for f in ("SEALED", "manifest.json"):
            (args.run_dir / "stages" / STAGE / f).unlink(missing_ok=True)
        snapshot = ledger.seal_stage(STAGE)
        ledger.validate_stage(STAGE)
        summary = {"status": "completed", "run_dir": str(args.run_dir), "windows": sorted(mapping),
                   "gold_segments": len(new_records), "labels": counts, "gold_sources": sources,
                   "labels_changed_from_judge": changed, "snapshot_05_semantics": snapshot}
        (args.run_dir / "taskb_gold_labels.json").write_text(json.dumps(summary, indent=1))
        print(json.dumps(summary))
    finally:
        ledger.close()


if __name__ == "__main__":
    sys.exit(main())
