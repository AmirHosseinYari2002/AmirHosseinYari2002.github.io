#!/usr/bin/env python3
"""Tests of tools/build_items.py on a small synthetic measures file:  python3 trace-task-c/tests/build_items_test.py"""
import csv
import json
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
import build_items  # noqa: E402

FORBIDDEN = ("model", "trace_id", "judge", "verdict", "substantive", "window", "unit_id")


def trace(tid, pid, n=60, win=(20, 50)):
    segs = [{"id": i, "tok": [i * 20, i * 20 + 20], "text": f"step {i} of {tid}: $x_{i}$", "section": "reasoning",
             "gold": "INSPECT" if win[0] <= i < win[1] and i % 5 == 0 else ("CONSTRUCT" if win[0] <= i < win[1] else None),
             "window": f"W{tid}" if win[0] <= i < win[1] else None, "wseg": i - win[0] if win[0] <= i < win[1] else None}
            for i in range(n)]
    return {"problem_id": pid, "question": f"Problem {pid}?", "windows": [f"W{tid}"], "segments": segs}


def measures(tid, pid):
    checks = [{"event_id": f"e{u}", "trace_id": tid, "unit_ids": [u], "status": "SUCCESS",
               "target_status": "linked" if u % 2 else "none", "target_unit_ids": [u - 3] if u % 2 else [],
               "compared_with": [[u - 10]] if u > 30 else [], "judge": {"verdict": "ok"}, "repeats": []}
              for u in range(21, 50, 3)]
    checks.append({"event_id": "bad", "trace_id": tid, "unit_ids": [25], "status": "SUCCESS", "target_status": "not_verified",
                   "target_unit_ids": [], "compared_with": [], "judge": {}, "repeats": []})
    checks.append({"event_id": "out", "trace_id": tid, "unit_ids": [5], "status": "SUCCESS", "target_status": "none",
                   "target_unit_ids": [], "compared_with": [], "judge": {}, "repeats": []})   # outside the window
    doubts = [{"trace_id": tid, "unit_id": u, "judge": {"status": "ELIGIBLE", "doubted_unit_ids": [u - 2]},
               "response_unit_ids": [[u + 1]]} for u in range(22, 50, 4)]
    revisions = [{"episode_id": f"r{u}", "trace_id": tid, "member_unit_ids": [u], "first_unit_id": u, "last_unit_id": u,
                  "old_unit_ids": [u - 4], "old_claim": "x = 1", "new_claim": "x = 2", "judge": {"outcome": "ok"},
                  "incorporation": {"slot": "Value of x", "value_prior": "1", "value_revised": "2",
                                    "window_first_unit": u + 1, "window_last_unit": u + 4} if u % 2 else None}
                 for u in (24, 33, 41)]
    revisions.append({**revisions[0], "episode_id": "noclaim", "member_unit_ids": [44], "first_unit_id": 44,
                      "last_unit_id": 44, "old_claim": None})
    return {"format": "trace-task-c/measures/v1", "meta": {"model_code": "M" + tid}, "traces": {tid: trace(tid, pid)},
            "checks": checks, "doubts": doubts, "revisions": revisions}


def main():
    tmp = Path(tempfile.mkdtemp())
    bench = tmp / "benchmark.csv"
    with open(bench, "w", newline="") as f:
        w = csv.DictWriter(f, ["uid", "domain", "question", "answer", "unit"])
        w.writeheader()
        for uid, dom in (("p1", "math"), ("p2", "math"), ("p3", "physics"), ("p4", "chemistry")):
            w.writerow({"uid": uid, "domain": dom, "question": "", "answer": "42", "unit": "J" if dom == "physics" else ""})
    files = []
    for k, pid in enumerate(("p1", "p2", "p3", "p4")):
        p = tmp / f"m{k}.json"
        p.write_text(json.dumps(measures(f"t{k}", pid)))
        files.append(str(p))
    data, key, excluded, practice = build_items.build(files, build_items.load_benchmark(bench), block_size=5)
    items = data["items"]
    n = 0

    def ok(msg):
        nonlocal n
        n += 1
        print("ok  " + msg)

    assert len(items) == 4 * (10 + 7 + 3) and len(excluded) == 4 * 2, (len(items), len(excluded))
    ok("every in-window check, doubt and revision is an item; not_verified checks and claimless revisions are excluded")
    for it in items:
        assert not set(FORBIDDEN) & set(it), it.keys()
        assert it["item_id"] in key and key[it["item_id"]]["window"]
    ok("items carry no model, trace, window or judge field; the private key maps every item")
    c = next(it for it in items if it["type"] == "check" and it["target"] != ["approach"])
    assert all(t < c["anchor"][0]["idx"] for t in c["target"])
    assert set(c["target"]) <= {s["idx"] for s in c["context_before"]}
    assert all(set(ep) <= {s["idx"] for s in c["context_before"]} for ep in c["earlier_checks"])
    assert any(it["type"] == "check" and it["target"] == ["approach"] for it in items)
    ok("check targets and earlier checks are segments shown in the context (idx = segment id + 1); none -> approach")
    d = next(it for it in items if it["type"] == "doubt")
    assert d["context_after"] and d["context_after"][0]["idx"] == d["anchor"][0]["idx"] + 1
    ok("doubt items show the following reasoning")
    rv = [it for it in items if it["type"] == "revision"]
    assert any(it["propagation"] and it["propagation"]["later_segments"] for it in rv)
    assert any(it["propagation"] is None for it in rv)
    ok("revision propagation from the incorporation slot, else null")
    for dom in ("math", "physics", "chemistry"):
        pr = [it for it in items if it["domain"] == dom and it["practice"]]
        assert sorted(it["type"] for it in pr) == ["check", "doubt", "revision"], (dom, pr)
        assert all(it["block"] == 0 for it in pr)
        scored = [it for it in items if it["domain"] == dom and not it["practice"]]
        rblocks = {it["block"] for it in scored if it["type"] == "revision"}
        oblocks = {it["block"] for it in scored if it["type"] != "revision"}
        assert max(oblocks) < min(rblocks)
    assert set(practice) == {it["item_id"] for it in items if it["practice"]}
    ok("one practice item per type and domain; doubt/check blocks before revision blocks; practice key template")
    data2 = build_items.build(files, build_items.load_benchmark(bench), block_size=5)[0]
    assert data2 == data
    ok("deterministic")
    capped, ckey, cexcl, _ = build_items.build(files, build_items.load_benchmark(bench), block_size=5,
                                               max_per_type={"doubt": 3, "check": 4})
    for dom in ("math", "physics", "chemistry"):
        sc = [it for it in capped["items"] if it["domain"] == dom and not it["practice"]]
        n_d, n_c = sum(it["type"] == "doubt" for it in sc), sum(it["type"] == "check" for it in sc)
        assert n_d == 3 and n_c == 4, (dom, n_d, n_c)
    wins = {ckey[it["item_id"]]["window"] for it in capped["items"] if it["domain"] == "math" and it["type"] == "check"}
    assert len(wins) == 2, wins          # math has two windows: the sample takes from both
    assert len(cexcl) > len(excluded) and set(ckey) == {it["item_id"] for it in capped["items"]}
    ok("--max-per-type samples evenly over the windows and lists the rest in the key")
    out = tmp / "items.json"
    out.write_text(json.dumps(data))
    r = subprocess.run(["node", str(ROOT / "tools/validate.js"), str(out)], capture_output=True, text=True)
    assert r.returncode == 0, r.stdout + r.stderr
    ok("items.json passes the site's validator")
    print(f"\n{n} tests passed")


if __name__ == "__main__":
    main()
