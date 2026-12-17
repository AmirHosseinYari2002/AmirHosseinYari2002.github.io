#!/usr/bin/env python3
"""Build Task C items.json from the measures files of the Task B gold-label runs.

    python3 build_items.py --measures measures/*.json --benchmark benchmark.csv \
        --items ../data/items.json --private ../private/taskc

Population (every judge output whose anchor lies in a study window, i.e. on the adjudicated gold segments):
  doubt     every candidate doubt of inspect-coverage (the annotator first answers whether it is a doubt)
  check     every check episode of inspect-quality; target = the judge's linked target, or ["approach"] when the
            judge linked none; episodes whose judgment failed are left out (listed in the key)
  revision  every revision episode of revise-quality with both claims; propagation from revise-incorporation
            when the revision has a slot, values and a window of later steps

Segments are numbered by their position in the trace (package segment id + 1). context_before holds the
CONTEXT segments before the anchor, extended back to every segment the item names (target, earlier checks).
Blocks per domain: one practice item of each type (block 0), then the doubt and check items shuffled into blocks of
--block-size, then the revision items in their own blocks. The order is fixed by --seed. --max-per-type caps the scored
items of a type per domain (a sample spread evenly over the windows; revisions with a propagation block first); the
items left out are listed in the key.

Writes items.json (no model, trace, verdict or judge answer: blinding) and, in --private, key.json (item -> trace,
model, window, the judge's answers, the gold labels of the anchor) and practice_key_template.json (fill in the
expected answers and feedback, then copy it to data/practice_key.json).
"""
import argparse
import csv
import glob
import hashlib
import json
import sys
from pathlib import Path

CONTEXT = 30            # segments before the anchor (the judges see 30 as well)
AFTER_TOKENS = 800      # doubt items: following reasoning shown (the coverage judge's response window)
AFTER_MIN, AFTER_MAX = 3, 20
DOMAINS = ("math", "physics", "chemistry")


def h(*parts):
    return hashlib.sha256(json.dumps(parts, sort_keys=True).encode()).hexdigest()


def load_benchmark(path):
    csv.field_size_limit(10 ** 8)
    return {r["uid"]: r for r in csv.DictReader(open(path, encoding="utf-8"))}


def gold_answer(b):
    ans = (b.get("answer") or "").strip()
    unit = (b.get("unit") or "").strip()
    if not ans:
        return None
    return ans + (" " + unit if unit else "")


class Trace:
    def __init__(self, tid, t):
        self.tid, self.t = tid, t
        self.segs = t["segments"]
        self.pos = {s["id"]: i for i, s in enumerate(self.segs)}

    def seg(self, sid):
        s = self.segs[self.pos[sid]]
        return {"idx": sid + 1, "text": s["text"].strip()}

    def nonempty(self, ids):
        return [i for i in ids if i in self.pos and self.segs[self.pos[i]]["text"].strip()]

    def before(self, first_id, need=()):
        start = self.pos[first_id]
        lo = max(0, start - CONTEXT)
        for n in need:
            if n in self.pos:
                lo = min(lo, self.pos[n])
        return [self.seg(s["id"]) for s in self.segs[lo:start] if s["text"].strip()]

    def after(self, last_id, need=()):
        i = self.pos[last_id]
        end_tok = self.segs[i]["tok"][1]
        out, need = [], set(need)
        for s in self.segs[i + 1:]:
            within = s["tok"][0] < end_tok + AFTER_TOKENS
            if (len(out) >= AFTER_MAX or not within) and len(out) >= AFTER_MIN and not need:
                break
            if s["text"].strip():
                out.append(self.seg(s["id"]))
            need.discard(s["id"])
        return out

    def window_of(self, sid):
        return self.segs[self.pos[sid]]["window"] if sid in self.pos else None

    def gold(self, sid):
        return self.segs[self.pos[sid]]["gold"] if sid in self.pos else None


def build(measures_files, bench, block_size=12, seed="taskc-1", items_version=None, study_id="quality-validation",
          max_per_type=None):
    items, key, excluded = [], {}, []
    for path in sorted(measures_files):
        m = json.load(open(path, encoding="utf-8"))
        if m.get("format") != "trace-task-c/measures/v1":
            raise SystemExit(f"{path}: not a Task C measures file")
        model = (m.get("meta") or {}).get("model_code") or Path(path).stem
        traces = {tid: Trace(tid, t) for tid, t in m["traces"].items()}

        def base(tr, kind, anchor_ids):
            b = bench.get(tr.t["problem_id"])
            if b is None:
                raise SystemExit(f"{tr.t['problem_id']}: not in the benchmark file")
            if b["domain"] not in DOMAINS:
                raise SystemExit(f"{tr.t['problem_id']}: domain {b['domain']!r}")
            problem = {"text": tr.t["question"].strip()}
            ga = gold_answer(b)
            if ga:
                problem["gold_answer"] = ga
            iid = "C-" + h(kind, tr.tid, anchor_ids)[:10]
            return iid, {"item_id": iid, "type": kind, "domain": b["domain"], "practice": False, "block": 1,
                         "problem": problem}

        for c in m["checks"]:
            tr = traces.get(c["trace_id"])
            if tr is None or not c["unit_ids"] or tr.window_of(c["unit_ids"][0]) is None:
                continue
            if c.get("status") != "SUCCESS" or c.get("target_status") in (None, "not_verified"):
                excluded.append({"type": "check", "model": model, "trace_id": c["trace_id"], "unit_ids": c["unit_ids"],
                                 "reason": f"judgment {c.get('status')} / target {c.get('target_status')}"})
                continue
            targets = tr.nonempty(c["target_unit_ids"]) if c["target_status"] == "linked" else []
            earlier = [tr.nonempty(ep) for ep in c["compared_with"]]
            earlier = [ep for ep in earlier if ep and min(ep) < c["unit_ids"][0]]
            need = targets + [u for ep in earlier for u in ep]
            iid, it = base(tr, "check", c["unit_ids"])
            it["context_before"] = tr.before(c["unit_ids"][0], need)
            it["target"] = [t + 1 for t in targets] if targets else ["approach"]
            it["anchor"] = [tr.seg(u) for u in tr.nonempty(c["unit_ids"])]
            it["earlier_checks"] = [[u + 1 for u in ep] for ep in earlier]
            items.append(it)
            key[iid] = {"model": model, "trace_id": c["trace_id"], "window": tr.window_of(c["unit_ids"][0]),
                        "anchor_unit_ids": c["unit_ids"], "anchor_gold": [tr.gold(u) for u in c["unit_ids"]],
                        "judge_measure": "inspect_quality", "judge": {**c["judge"], "target_status": c["target_status"],
                        "target_unit_ids": c["target_unit_ids"], "event_id": c["event_id"],
                        "repeats": c.get("repeats")}}

        for d in m["doubts"]:
            tr = traces.get(d["trace_id"])
            if tr is None or tr.window_of(d["unit_id"]) is None:
                continue
            j = d["judge"]
            resp = [u for group in d.get("response_unit_ids") or [] for u in group]
            need_before = tr.nonempty(j.get("doubted_unit_ids") or [])
            iid, it = base(tr, "doubt", [d["unit_id"]])
            it["context_before"] = tr.before(d["unit_id"], [u for u in need_before if u < d["unit_id"]])
            it["anchor"] = [tr.seg(d["unit_id"])]
            it["context_after"] = tr.after(d["unit_id"], [u for u in resp if u > d["unit_id"]])
            items.append(it)
            key[iid] = {"model": model, "trace_id": d["trace_id"], "window": tr.window_of(d["unit_id"]),
                        "anchor_unit_ids": [d["unit_id"]], "anchor_gold": [tr.gold(d["unit_id"])],
                        "judge_measure": "inspect_coverage", "judge": {**j, "response_unit_ids": d.get("response_unit_ids")}}

        for r in m["revisions"]:
            tr = traces.get(r["trace_id"])
            if tr is None or tr.window_of(r["first_unit_id"]) is None:
                continue
            if not (r.get("old_claim") and r.get("new_claim")):
                excluded.append({"type": "revision", "model": model, "trace_id": r["trace_id"],
                                 "unit_ids": r["member_unit_ids"], "reason": "no prior or no revised claim (judge)"})
                continue
            span = [s["id"] for s in tr.segs[tr.pos[r["first_unit_id"]]: tr.pos[r["last_unit_id"]] + 1]]
            iid, it = base(tr, "revision", r["member_unit_ids"])
            it["context_before"] = tr.before(r["first_unit_id"], tr.nonempty(r.get("old_unit_ids") or []))
            it["anchor"] = [tr.seg(u) for u in tr.nonempty(span)]
            it["claims"] = {"prior": r["old_claim"], "revised": r["new_claim"]}
            inc = r.get("incorporation") or {}
            prop = None
            if inc.get("slot") and inc.get("value_prior") and inc.get("value_revised") and \
                    inc.get("window_first_unit") is not None and inc.get("window_last_unit") is not None:
                a, b = tr.pos.get(int(inc["window_first_unit"])), tr.pos.get(int(inc["window_last_unit"]))
                if a is not None and b is not None and b >= a:
                    later = [tr.seg(s["id"]) for s in tr.segs[a:b + 1]
                             if s["text"].strip() and s["id"] > r["last_unit_id"]]
                    if later:
                        prop = {"question": inc["slot"], "value_prior": inc["value_prior"],
                                "value_revised": inc["value_revised"], "later_segments": later}
            it["propagation"] = prop
            items.append(it)
            key[iid] = {"model": model, "trace_id": r["trace_id"], "window": tr.window_of(r["first_unit_id"]),
                        "anchor_unit_ids": span, "anchor_gold": [tr.gold(u) for u in span],
                        "judge_measure": "revise_quality+revise_incorporation",
                        "judge": {**r["judge"], "episode_id": r["episode_id"], "old_unit_ids": r.get("old_unit_ids"),
                                  "incorporation": r.get("incorporation")}}

    # blocks per domain
    practice_template = {}
    for dom in DOMAINS:
        mine = [it for it in items if it["domain"] == dom]
        if not mine:
            continue
        used_windows = set()
        for kind in ("doubt", "check", "revision"):
            pool = sorted((it for it in mine if it["type"] == kind), key=lambda it: h(seed, "practice", it["item_id"]))
            if len(pool) < 2:   # never spend the only scored item of a type on practice
                continue
            pick = next((it for it in pool if key[it["item_id"]]["window"] not in used_windows), pool[0])
            pick["practice"], pick["block"] = True, 0
            used_windows.add(key[pick["item_id"]]["window"])
            practice_template[pick["item_id"]] = {"feedback": ""}
        for kind, cap in (max_per_type or {}).items():   # optional sample: spread evenly over the windows
            pool = [it for it in mine if it["type"] == kind and not it["practice"]]
            if cap is None or len(pool) <= cap:
                continue
            by_win = {}
            for it in sorted(pool, key=lambda it: (it.get("propagation") is None, h(seed, "sample", it["item_id"]))):
                by_win.setdefault(key[it["item_id"]]["window"], []).append(it)
            wins = sorted(by_win, key=lambda w: h(seed, "window", w))
            chosen = []
            while len(chosen) < cap:
                for w in wins:
                    if by_win[w] and len(chosen) < cap:
                        chosen.append(by_win[w].pop(0))
            drop = {it["item_id"] for it in pool} - {it["item_id"] for it in chosen}
            for it in pool:
                if it["item_id"] in drop:
                    k = key.pop(it["item_id"])
                    excluded.append({"type": kind, "model": k["model"], "trace_id": k["trace_id"],
                                     "unit_ids": k["anchor_unit_ids"], "reason": f"not sampled (at most {cap} per domain)"})
            items[:] = [it for it in items if it["item_id"] not in drop]
            mine = [it for it in mine if it["item_id"] not in drop]
        dc = sorted((it for it in mine if not it["practice"] and it["type"] != "revision"),
                    key=lambda it: h(seed, "order", it["item_id"]))
        rv = sorted((it for it in mine if not it["practice"] and it["type"] == "revision"),
                    key=lambda it: h(seed, "order", it["item_id"]))
        block = 0
        for group in (dc, rv):
            for k, it in enumerate(group):
                if k % block_size == 0:
                    block += 1
                it["block"] = block
    order = {"doubt": 0, "check": 1, "revision": 2}
    items.sort(key=lambda it: (DOMAINS.index(it["domain"]), it["block"], order[it["type"]], it["item_id"]))
    version = items_version or ("taskb-gold-" + h([it["item_id"] for it in items])[:8])
    data = {"study": {"study_id": study_id, "items_version": version, "block_size": block_size,
                      "truth_cap_seconds": 480, "context_collapse_chars": 1500},
            "items": items}
    return data, key, excluded, practice_template


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--measures", nargs="+", required=True)
    ap.add_argument("--benchmark", required=True)
    ap.add_argument("--items", type=Path, required=True)
    ap.add_argument("--private", type=Path, required=True)
    ap.add_argument("--block-size", type=int, default=12)
    ap.add_argument("--seed", default="taskc-1")
    ap.add_argument("--items-version")
    ap.add_argument("--max-per-type", default="",
                    help="scored items per domain and type, e.g. doubt=24,check=24,revision=36 (default: all)")
    args = ap.parse_args(argv)
    caps = {k: int(v) for k, v in (x.split("=") for x in args.max_per_type.split(",") if x)}
    if set(caps) - {"doubt", "check", "revision"}:
        raise SystemExit("--max-per-type: types are doubt, check, revision")
    files = [f for pat in args.measures for f in (glob.glob(pat) or [pat])]
    data, key, excluded, practice = build(files, load_benchmark(args.benchmark), args.block_size, args.seed,
                                          args.items_version, max_per_type=caps)
    args.items.parent.mkdir(parents=True, exist_ok=True)
    args.items.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    args.private.mkdir(parents=True, exist_ok=True)
    (args.private / "key.json").write_text(json.dumps({"items_version": data["study"]["items_version"], "items": key,
                                                       "excluded": excluded}, ensure_ascii=False, indent=1))
    (args.private / "practice_key_template.json").write_text(json.dumps(practice, indent=1))
    counts = {}
    for it in data["items"]:
        c = counts.setdefault(it["domain"], {})
        k = it["type"] + (" (practice)" if it["practice"] else "")
        c[k] = c.get(k, 0) + 1
        c["blocks"] = max(c.get("blocks", 0), it["block"])
    print(json.dumps({"items": len(data["items"]), "by_domain": counts, "excluded": len(excluded),
                      "items_version": data["study"]["items_version"]}, indent=1))


if __name__ == "__main__":
    sys.exit(main())
