#!/usr/bin/env python3
"""Build Task C trajectories.json: the AI reasoning of every question, shown on the question screen.

    python3 build_trajectories.py --measures measures/*.json --key private/key.json --items data/items.json \
        --out data/trajectories.json

One trajectory per question (problem). Keys are the site's question ids (core.js problemId of the problem text), so
items.json does not change. Only the stretch of reasoning the question's items are drawn from is kept (from the first to
the last segment any item shows); the parts before and after are replaced by gap markers, and the AI's final answer
(the last \\boxed{} near the end, or a bare number as the last segment; null if the reasoning stops before one) is kept. Segments keep the item numbering (package segment id + 1). Holds only the question
text and the reasoning text: no model, trace id, verdict or label (blinding).
"""
import argparse
import json
import re
import sys

BOX = re.compile(r"\\boxed\{((?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*)\}")


def shown_ids(item):
    """Segment numbers an item shows (context, anchor, episodes, later segments)."""
    out = set()

    def walk(x):
        if isinstance(x, dict):
            if "idx" in x and "text" in x:
                out.add(x["idx"])
            for v in x.values():
                walk(v)
        elif isinstance(x, list):
            for v in x:
                walk(v)
    walk({k: v for k, v in item.items() if k != "problem"})
    return out


def final_answer(segs):
    for s in reversed(segs[-15:]):
        b = [x for x in BOX.findall(s["text"]) if x.strip()]
        if b:
            return b[-1].strip()
    last = segs[-1]["text"].strip() if segs else ""
    return last if re.fullmatch(r"[-+]?\d[\d.,]*", last) else None


def problem_id(text):
    """Same as core.js problemId: FNV-1a and djb2 over the UTF-16 code units of the problem text."""
    data = text.encode("utf-16-le")
    h1, h2 = 0x811C9DC5, 5381
    for i in range(0, len(data), 2):
        c = data[i] | (data[i + 1] << 8)
        h1 = ((h1 ^ c) * 16777619) & 0xFFFFFFFF
        h2 = (h2 * 33 + c) & 0xFFFFFFFF
    return "Q%08x%s" % (h1, ("%08x" % h2)[:4])


def build(measures_files, key, items):
    traces = {}
    for path in measures_files:
        m = json.load(open(path, encoding="utf-8"))
        model = (m.get("meta") or {}).get("model_code")
        for tid, t in m["traces"].items():
            traces[(model, tid)] = t
    by_problem, ids = {}, {}
    for it in items["items"]:
        k = key.get(it["item_id"])
        if k is None:
            raise SystemExit(f"{it['item_id']}: not in key.json")
        pid = problem_id(it["problem"]["text"])
        ref = (k["model"], k["trace_id"])
        if ref not in traces:
            raise SystemExit(f"{it['item_id']}: its trace is in none of the measures files")
        if by_problem.setdefault(pid, ref) != ref:
            raise SystemExit(f"question {pid} has items from two different trajectories")
        ids.setdefault(pid, set()).update(shown_ids(it))
    out = {}
    for pid, ref in by_problem.items():
        t = traces[ref]
        segs = [{"idx": s["id"] + 1, "text": s["text"].strip()} for s in sorted(t["segments"], key=lambda s: s["tok"][0])
                if s["text"].strip()]
        lo, hi = min(ids[pid]), max(ids[pid])
        before = [s for s in segs if s["idx"] < lo]
        inside = [s for s in segs if lo <= s["idx"] <= hi]
        after = [s for s in segs if s["idx"] > hi]
        parts = ([{"gap": [before[0]["idx"], before[-1]["idx"]]}] if before else []) + inside + \
                ([{"gap": [after[0]["idx"], after[-1]["idx"]]}] if after else [])
        out[pid] = {"parts": parts, "final_answer": final_answer(segs), "total_segments": len(segs)}
    return {"items_version": items["study"]["items_version"], "trajectories": dict(sorted(out.items()))}


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--measures", nargs="+", required=True)
    ap.add_argument("--key", required=True, help="private/key.json written by build_items.py")
    ap.add_argument("--items", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args(argv)
    key = json.load(open(a.key, encoding="utf-8"))
    key = key.get("items", key)
    items = json.load(open(a.items, encoding="utf-8"))
    data = build(a.measures, key, items)
    with open(a.out, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    n = data["trajectories"]
    kept = sum(1 for t in n.values() for x in t["parts"] if "idx" in x)
    print(f"{len(n)} trajectories, {kept} of {sum(t['total_segments'] for t in n.values())} segments kept -> {a.out}")


if __name__ == "__main__":
    sys.exit(main())
