#!/usr/bin/env python3
"""Build Task C trajectories.json: the full AI reasoning of every question, shown on the question screen.

    python3 build_trajectories.py --measures measures/*.json --key private/key.json --items data/items.json \
        --out data/trajectories.json

One trajectory per question (problem). Keys are the site's question ids (core.js problemId of the problem text), so
items.json does not change. Segments keep the item numbering (package segment id + 1). Holds only the question
text and the reasoning text: no model, trace id, verdict or label (blinding).
"""
import argparse
import json
import sys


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
    by_problem = {}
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
    out = {}
    for pid, ref in by_problem.items():
        t = traces[ref]
        segs = [{"idx": s["id"] + 1, "text": s["text"].strip()} for s in sorted(t["segments"], key=lambda s: s["tok"][0])
                if s["text"].strip()]
        out[pid] = {"segments": segs}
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
    print(f"{len(n)} trajectories, {sum(len(t['segments']) for t in n.values())} segments -> {a.out}")


if __name__ == "__main__":
    sys.exit(main())
