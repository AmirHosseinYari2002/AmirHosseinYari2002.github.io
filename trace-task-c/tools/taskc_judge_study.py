#!/usr/bin/env python3
"""Task C judge study: every candidate judge answers the SAME frozen items as the human annotators.

The items were built from a reference run of the quality measures (TaskC/measures/runs). A judge run freely over the
traces would check other targets, extract other claims and ask other slot questions, so its answers could not be
compared with the human answers. Here everything an item SHOWS is frozen, and each judge answers only the questions
the annotators answer, with reasoning-anatomy v1.8.14's own prompts, schemas, validators, retry rule and code:

  A check     inspect_quality (the check itself)      -> substantive
              inspect_quality_reasons (blind)          -> justified          frozen: target, blind point
              inspect_quality_pair                     -> redundant          frozen: the earlier checks compared
  B doubt     inspect_coverage_doubt                   -> is it a doubt, and of what
              inspect_coverage_response                -> what responds (the judge's own doubted content)
              inspect_quality of a responding check    -> verified or weak
  C revision  claim_entailment (both directions)       -> relation           frozen: the two claims
              claim_verification (one claim at a time) -> truth of each      frozen: the two claims
  D later use incorporation_uses / _use_check          -> dependent segments frozen: question and both values
              incorporation_assertion / _confirm       -> value each one uses

Subcommands
  inputs  one run's frozen requests + the reference judge's saved answers -> inputs/<RUN>.json.gz   (no API)
  check   one tiny request per kind of question: does this judge work? (a few cents)
  run     one judge on all items; every answer is appended to answers.jsonl; run again to continue
  export  answers.jsonl -> judges/<judge>.json (one record per item, in the annotators' answer fields)  (no API)
  score   judges/*.json against the human gold (gold/<domain>.json): which judge, and can it be trusted  (no API)
  verify-full-run   does a finished full run use exactly the validated judge, settings and prompts?    (no API)

An answer is reused only when the prompt sent is identical (SHA-256) to one already answered: by the judge itself
(resume), or, with --reuse-reference, by the reference run (only for the judge that made it).
All files are PRIVATE (trace ids, judge answers): never put them in the website's data folder.
"""
import argparse
import asyncio
import csv
import gzip
import hashlib
import io
import json
import os
import re
import sys
import time
from collections import Counter
from dataclasses import asdict
from pathlib import Path

INPUTS_FORMAT = "trace-task-c/judge-inputs/v1"
JUDGE_FORMAT = "trace-task-c-judge/v1"
STOP_ERRORS = {"authentication", "provider_contract", "dependency", "runtime_contract"}
UNRESOLVED = "unresolved"
TASKS = ("inspect_quality", "inspect_quality_reasons", "inspect_quality_pair", "inspect_coverage_doubt",
         "inspect_coverage_response", "claim_entailment", "claim_verification", "incorporation_uses",
         "incorporation_use_check", "incorporation_assertion", "incorporation_confirm")
REASON_OF = {"doubt": "voiced_doubt", "conflict": "conflicting_value", "change": "recent_correction",
             "deferral": "risky_step", "stakes": "risky_step", "risk": "risky_step"}


def write_atomic(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    part = path.with_name(path.name + ".part")
    part.write_bytes(data if isinstance(data, bytes) else data.encode("utf-8"))
    os.replace(part, path)


def dumps(x, **kw):
    return json.dumps(x, ensure_ascii=False, **kw)


def gz(text):
    buf = io.BytesIO()
    with gzip.GzipFile(fileobj=buf, mode="wb", mtime=0) as f:      # same content -> same bytes
        f.write(text.encode("utf-8"))
    return buf.getvalue()


def read_gz(path):
    return json.loads(gzip.decompress(Path(path).read_bytes()))


# ---------------------------------------------------------------------------------------------------------------
# inputs: freeze one reference run
# ---------------------------------------------------------------------------------------------------------------

def reference_answers(dirs):
    """prompt_sha256 -> the reference judge's responses, in attempt order (the package's own receipts)."""
    out = {}
    for d in dirs:
        for intent_path in sorted(Path(d).glob("stages/*/requests/*.intent.json")):
            receipt = intent_path.with_name(intent_path.name.replace(".intent.json", ".receipt.json"))
            if receipt.exists():
                response = json.loads(receipt.read_text())["response"]
                if response.get("error_category") not in STOP_ERRORS:
                    out.setdefault(json.loads(intent_path.read_text())["prompt_sha256"], []).append(response)
    return out


def cmd_inputs(a):
    from reasoning_anatomy import inspect_coverage as ic, inspect_quality as iq, revise_incorporation as ri
    from reasoning_anatomy import revise_quality as rq
    from reasoning_anatomy.ledger import RunLedger
    from reasoning_anatomy.revision_episodes import load_sequences, verification_context

    data = json.loads(a.items.read_text(encoding="utf-8"))
    shown = {it["item_id"]: it for it in data["items"] if not it["practice"]}
    windows = set(json.loads((a.gold_run / "taskb_gold_labels.json").read_text())["windows"])
    mine = {i: k for i, k in json.loads(a.key.read_text(encoding="utf-8"))["items"].items()
            if i in shown and k["window"] in windows}

    def rows(run, stage):
        ledger = RunLedger(run, read_only=True)
        try:
            return dict(ledger.iter_records(stage))
        finally:
            ledger.close()

    config, _, episodes, contexts, _ = iq.load_source(a.gold_run)
    decisions = {e: r.get("decision") for e, r in rows(a.iq, iq.EPISODE_STAGE).items()}
    reasons = iq.reason_jobs(decisions, episodes, contexts)
    pairs = iq.redundancy_pairs(decisions, episodes, contexts)
    _, _, cov, _, _ = ic.load_source(a.gold_run, a.iq)
    cov = {p["trace_id"]: p for p in cov.values()}
    quality = ri.load_revise_quality(a.rq, a.gold_run)
    rev_episodes = {e["episode_id"]: e for e in quality["episodes"]}
    sequences = load_sequences(a.gold_run)
    revisions = {r["revision_id"]: r for r in ri.build_revisions(quality, sequences)}
    slots, _ = ri.slot_values(list(revisions.values()), list(rows(a.ri, ri.SLOT_STAGE).values()))
    episode_at = {(p["trace_id"], p["unit_ids"][0]): e for e, p in episodes.items()}

    items, used_episodes, traces = {}, {}, {}
    for iid, k in sorted(mine.items()):
        it, j, tid = shown[iid], k["judge"], k["trace_id"]
        rec = {"type": it["type"], "domain": it["domain"], "window": k["window"], "trace_id": tid}
        if it["type"] == "check":
            eid = j["event_id"]
            if episodes[eid]["unit_ids"] != k["anchor_unit_ids"] or decisions[eid]["target_unit_ids"] != j["target_unit_ids"]:
                raise SystemExit(f"{iid}: the reference run does not hold the check shown on the website")
            used_episodes[eid] = episodes[eid]
            rec.update(episode=eid, reasons=reasons[eid],
                       pairs={pid: iq.pair_payload(later, earlier, episodes, contexts, decisions)
                              for pid, (later, earlier) in sorted(pairs.items()) if later == eid})
        elif it["type"] == "doubt":
            uid, p = k["anchor_unit_ids"][0], cov[tid]
            end = p["tokens"][uid][1]
            own = p["event_of_unit"].get(uid)
            offered = ic.events_after(p, end, own)
            events = []
            for e in offered + [e for e in p["events"] if e["event_id"] == own]:
                eid = episode_at.get((tid, e["event_id"])) if e["kind"].startswith("check_") else None
                if eid:
                    used_episodes[eid] = episodes[eid]
                events.append({"event_id": e["event_id"], "unit_ids": e["unit_ids"], "text": e["text"], "episode": eid,
                               "token_start": e["token_start"], "kind": "check" if eid else e["kind"]})
            traces.setdefault(tid, {"question": p["question"], "units": p["units"]})
            rec.update(unit_id=uid, window_end=end, own_event=own, events=events,
                       doubt=ic.request_payload(p, {"unit_ids": [uid]}, ic.DOUBT_STAGE))
        else:
            ep = rev_episodes[j["episode_id"]]
            old, new = it["claims"]["prior"], it["claims"]["revised"]
            if (ep["old_claim"], ep["new_claim"]) != (old, new):
                raise SystemExit(f"{iid}: the reference run does not hold the claims shown on the website")
            question = sequences[tid]["question"]
            context = verification_context({"trace_id": tid, "members": [
                {"old_unit_ids": ep["old_unit_ids"], "unit_id": ep["first_unit_id"]}]}, sequences)
            rec.update(hedged=bool(ep["hedged"]),
                       entail={"old_to_new": {"question": question, "premise": old, "hypothesis": new},
                               "new_to_old": {"question": question, "premise": new, "hypothesis": old}},
                       verify={side: {"question": question, "prefix_units": context, "statement": rq.canonical(c)}
                               for side, c in (("prior", old), ("revised", new))})
            for side, claim in (("prior", old), ("revised", new)):
                # The request the reference run made for this claim (a claim shared by revisions is asked once).
                sid = rq.statement_id(ep["problem_id"], claim)
                saved = a.rq / "stages" / rq.VERIFY_STAGE / "requests" / f"{sid}.input.json"
                if saved.exists() and (side == "prior" or ep["members"] == 1):
                    p = json.loads(saved.read_text())
                    rec["verify"][side]["prefix_units"] = [          # saved with sorted keys; sent in this order
                        {"unit_id": u["unit_id"], "text": u["text"]} for u in p["prefix_units"]]
            if it["propagation"]:
                rid = j["incorporation"]["revision_id"]
                r, s = revisions[rid], slots[rid]
                shown_slot = (it["propagation"]["question"], it["propagation"]["value_prior"], it["propagation"]["value_revised"])
                if (s["slot"], s["value_prior"], s["value_revised"]) != shown_slot:
                    raise SystemExit(f"{iid}: the reference run does not hold the question shown on the website")
                rec.update(revision={x: r[x] for x in ("revision_id", "problem_id", "question", "window")}, slot=s,
                           uses=ri.uses_jobs([r], {rid: s}, sequences),
                           later=[g["idx"] - 1 for g in it["propagation"]["later_segments"]])
        items[iid] = rec
    out = {"format": INPUTS_FORMAT, "run": a.run_name, "items_version": data["study"]["items_version"],
           "annotation": config["annotation"], "items": items, "episodes": used_episodes, "traces": traces,
           "reference_answers": reference_answers([a.iq, a.cov, a.rq, a.ri])}
    write_atomic(a.output, gz(dumps(out)))          # key order is part of the prompts: never sort
    print(json.dumps({"status": "completed", "run": a.run_name, "items": len(items),
                      "by_type": Counter(r["type"] for r in items.values()),
                      "later_use_items": sum("slot" in r for r in items.values()),
                      "reference_answers": len(out["reference_answers"])}))


def load_inputs(folder):
    files = sorted(Path(folder).glob("*.json.gz"))
    if not files:
        raise SystemExit(f"no inputs in {folder}: run the inputs step first")
    bundles = [read_gz(f) for f in files]
    versions = {b["items_version"] for b in bundles}
    if len(versions) != 1 or any(b["format"] != INPUTS_FORMAT for b in bundles):
        raise SystemExit(f"the inputs do not belong together: {versions}")
    sha = hashlib.sha256(dumps([{k: v for k, v in b.items() if k != "reference_answers"} for b in bundles])
                         .encode()).hexdigest()
    return bundles, versions.pop(), sha


# ---------------------------------------------------------------------------------------------------------------
# run: one judge
# ---------------------------------------------------------------------------------------------------------------

class Pending(Exception):
    """No answer yet (connection, rate limit): not a judgment; the next run asks again."""


class Judge:
    """Asks with the package's retry rule: up to three attempts, each rejection explained to the judge, the last one
    validated field by field. `offline`: only answers already saved are used (export)."""

    def __init__(self, configs, log_path, reference=None, factory=None, offline=False):
        self.configs, self.reference, self.factory, self.offline = configs, reference or {}, factory, offline
        self.log_path, self.annotators, self.locks = Path(log_path), {}, {}
        self.live, self.reused, self.transport_errors = 0, 0, Counter()
        self.saved = {}
        self.rows = []
        if self.log_path.exists():
            good = 0
            raw = self.log_path.read_bytes()
            for line in raw.splitlines(keepends=True):
                try:
                    row = json.loads(line)
                except ValueError:
                    break                                         # a line cut off by a lost session
                good += len(line)
                self.rows.append(row)
                self.saved.setdefault((row["task"], row["prompt_sha256"]), []).append(row["response"])
            if good != len(raw) and not offline:
                with open(self.log_path, "r+b") as f:
                    f.truncate(good)
        self.file = None if offline else open(self.log_path, "a", encoding="utf-8")

    async def send(self, prompt, task, role):
        config = self.configs[role]
        if role not in self.annotators:
            self.annotators[role] = self.factory(config)
        for k in range(config.transport_retries + 1):
            response = asdict(await self.annotators[role].request(prompt, task=task,
                                                                  max_output_tokens=config.max_output_tokens))
            error = response["error_category"]
            if response["parsed"] is not None or not response["retryable"] or error == "structured_output_invalid":
                if error in STOP_ERRORS:
                    raise SystemExit(f"the judge could not answer ({error}): "
                                     f"{dumps(response.get('raw_json'))[:600]}\nFix it and run again; nothing is lost.")
                return response
            self.transport_errors[error] += 1
            await asyncio.sleep(min(30, 2 ** k))
        raise Pending(error)

    async def answer(self, prompt, task, role, item, index):
        """The index-th answer to this exact prompt: saved, from the reference run, or a new request."""
        from reasoning_anatomy.ids import digest
        key = (task, digest(prompt))
        async with self.locks.setdefault(key, asyncio.Lock()):
            saved = self.saved.setdefault(key, [])
            if index < len(saved):
                return saved[index]
            source, reference = "judge", self.reference.get(key[1], [])
            if index < len(reference):
                response, source = reference[index], "reference run"
                self.reused += 1
            elif self.offline:
                raise Pending("not asked yet")
            else:
                response = await self.send(prompt, task, role)
                self.live += 1
            saved.append(response)
            if self.file:
                row = {"item_id": item, "task": task, "role": role, "prompt_sha256": key[1], "source": source,
                       "time": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "response": response}
                self.rows.append(row)
                self.file.write(dumps(row) + "\n")
                self.file.flush()
            return response

    async def ask(self, item, task, base, sent, payload, validate, schema, role="judge", coverage=None):
        """-> {"decision": ..., "error": ..., "attempts": n}. `coverage`: that measure words its corrections itself."""
        from reasoning_anatomy.judging import TRUNCATION_FEEDBACK, _feedback, correction_prompt
        from reasoning_anatomy.prompts import INPUT_MARKER
        tail = INPUT_MARKER + json.dumps(sent, ensure_ascii=False)
        semantic, attempts, feedback, seen, error = 0, 0, None, Counter(), None
        limit = self.configs[role].semantic_attempts_per_item
        while semantic < limit and attempts < limit + 5:
            if coverage:
                prompt = base + ("" if not attempts else "\n<correction>\n" + (
                    f"The previous answer was rejected: {feedback}.\n" if feedback else "") + coverage
                    + "\n</correction>\n") + tail
            else:
                prompt = correction_prompt(base + tail, feedback)
            response = await self.answer(prompt, task, role, item, seen[prompt])
            seen[prompt] += 1
            attempts += 1
            if response["parsed"] is not None:
                try:
                    decision = validate(response["parsed"], payload, final=semantic + 1 >= limit)
                    return {"decision": decision, "error": None, "attempts": attempts}
                except ValueError as exc:
                    error, semantic = "invalid_response", semantic + 1
                    feedback = (str(exc).splitlines()[0][:300] if coverage else
                                _feedback(lambda r, p: validate(r, p), response, payload, schema))
                continue
            error = response["error_category"] or "empty_response"
            if error in ("structured_output_invalid", "output_truncated"):
                semantic += 1
                if not coverage:
                    feedback = (TRUNCATION_FEEDBACK if error == "output_truncated" else
                                _feedback(lambda r, p: validate(r, p), response, payload, schema))
                elif error == "output_truncated":
                    break                                          # the package does not repeat these in this measure
            elif not response["retryable"]:
                break                                              # e.g. a refusal: final, recorded as missing
        return {"decision": None, "error": error, "attempts": attempts}

    async def close(self):
        for an in self.annotators.values():
            try:
                await an.aclose()
            except Exception:
                pass
        if self.file:
            self.file.close()


class Study:
    """The requests of one item and the code that turns a judge's answers into the annotators' answer fields."""

    def __init__(self, judge, bundle):
        self.j, self.b = judge, bundle

    @staticmethod
    def sent(payload, module):
        return {k: v for k, v in payload.items() if k not in module.NOT_SENT}

    async def episode(self, iid, eid):
        from reasoning_anatomy import inspect_quality as iq
        from reasoning_anatomy.prompts import INSPECT_QUALITY_PROMPT
        p = self.b["episodes"][eid]
        return await self.j.ask(iid, "inspect_quality", INSPECT_QUALITY_PROMPT, self.sent(p, iq), p,
                                iq.validate_decision, iq.InspectionDecision)

    async def item(self, iid):
        rec = self.b["items"][iid]
        return await getattr(self, rec["type"])(iid, rec)

    async def check(self, iid, rec):
        from reasoning_anatomy import inspect_quality as iq
        from reasoning_anatomy.prompts import INSPECT_QUALITY_PAIR_PROMPT, INSPECT_QUALITY_REASONS_PROMPT
        calls = await gather(
            self.episode(iid, rec["episode"]),
            self.j.ask(iid, "inspect_quality_reasons", INSPECT_QUALITY_REASONS_PROMPT, self.sent(rec["reasons"], iq),
                       rec["reasons"], iq.validate_reasons, iq.ReasonDecision),
            *(self.j.ask(iid, "inspect_quality_pair", INSPECT_QUALITY_PAIR_PROMPT, self.sent(p, iq), p,
                         iq.validate_pair, iq.PairDecision) for p in rec["pairs"].values()))
        episode, why, pairs = calls[0], calls[1], calls[2:]
        d, r = episode["decision"], (why["decision"] or {}).get("reasons")
        justified = iq.any_reason(r) if r else None
        same = [None if p["decision"] is None else p["decision"]["same_content"] and p["decision"]["repeats_procedure"]
                for p in pairs]
        redundant = True if True in same else None if None in same else False      # no earlier check: not redundant (code)
        found = [REASON_OF[x] for x in REASON_OF if (r or {}).get(x)]
        return {"answers": {"justified_reasons": sorted(set(found)) if found else ["none"] if justified is False else None,
                            "is_check": None, "substantive": yn(d and d["substantive"]), "redundant": yn(redundant)},
                "values": {"justified": justified, "substantive": d and d["substantive"], "redundant": redundant},
                "extra": {"redundancy_asked": bool(pairs)}, "calls": {"episode": episode, "reasons": why, "pairs": pairs}}

    async def doubt(self, iid, rec):
        from reasoning_anatomy import inspect_coverage as ic
        from reasoning_anatomy.prompts import INSPECT_COVERAGE_DOUBT_PROMPT, INSPECT_COVERAGE_RESPONSE_PROMPT
        p = rec["doubt"]
        first = await self.j.ask(
            iid, "inspect_coverage_doubt", INSPECT_COVERAGE_DOUBT_PROMPT, self.sent(p, ic), p, ic.validate_doubt,
            ic.DoubtDecision, coverage="Choose doubted_unit_ids only from <candidates> and copy doubted_quote character "
            "for character from one of them; leave both empty when doubts_earlier_content is false.")
        by_id = {e["event_id"]: e for e in rec["events"]}
        calls, d = {"doubt": first}, first["decision"]
        own = by_id.get(rec["own_event"])
        own_kind = None
        if own is not None and own["episode"]:                     # the doubt opens a check: does that check settle it?
            calls["own_check"] = await self.episode(iid, own["episode"])
            own_kind = check_kind(calls["own_check"]["decision"])
        kind, chosen = None, []                                     # None: unresolved
        if d and d["grounded"]:
            t = self.b["traces"][rec["trace_id"]]
            trace = {**t, "events": [e for e in rec["events"] if e["event_id"] != rec["own_event"]]}
            job = {"content_ids": d["doubted_unit_ids"], "window_end": rec["window_end"]}
            q = ic.request_payload(trace, job, ic.RESPONSE_STAGE)
            calls["response"] = await self.j.ask(
                iid, "inspect_coverage_response", INSPECT_COVERAGE_RESPONSE_PROMPT, self.sent(q, ic), q,
                ic.validate_response, ic.ResponseDecision,
                coverage="Choose response_event_ids only from <response_events> and copy response_quote character for "
                         "character from one of the chosen events; return [] and \"\" when no event acts on the content.")
            r = calls["response"]["decision"]
            if r and r["response_status"] != "not_verified":
                kind = "dangling"
                chosen = [by_id[i] for i in r["response_event_ids"]]
                checks = await gather(*(self.episode(iid, e["episode"]) for e in chosen if e["episode"]))
                calls["response_checks"] = checks
                kinds = {e["event_id"]: check_kind(c["decision"]) for e, c in zip([e for e in chosen if e["episode"]], checks)}
                kinds.update({e["event_id"]: {"revise": "revised", "redirect": "abandoned"}[e["kind"]]
                              for e in chosen if not e["episode"]})
                if chosen:                                          # the package's order: the strongest response counts
                    ranked = [x for x in ("checked_verified", "checked_outcome", "revised", "abandoned", "checked_weak")
                              if x in kinds.values()]
                    kind = ranked[0] if ranked else None
                    chosen = sorted(chosen, key=lambda e: kinds[e["event_id"]] != kind)
        settled = own_kind in ("checked_verified", "checked_outcome")
        # The paper's outcome: a doubt inside a check that verifies and concludes is settled by it; else as judged.
        if settled:
            paper = own_kind
        elif d is None or (d["doubts_earlier_content"] and not d["grounded"]):
            paper = None
        elif not d["doubts_earlier_content"]:
            paper = "not_a_doubt"
        else:
            paper = "answered_inline" if d["answered_in_segment"] else kind
        # What the annotators are asked: is it a doubt; how does the reasoning AFTER it respond (the doubt's own check
        # counts when it goes on after the doubt).
        goes_on = settled and max(own["unit_ids"]) > rec["unit_id"]
        if d is None:
            asked = None
        elif not d["doubts_earlier_content"]:
            asked = "not_a_doubt"
        else:
            asked = own_kind if goes_on else kind
        if goes_on:
            chosen = [own]
        group = {"checked_verified": "check", "checked_outcome": "check", "checked_weak": "check", "revised": "revision",
                 "abandoned": "abandon", "dangling": "none"}.get(asked)
        after = [u for e in chosen for u in e["unit_ids"] if u > rec["unit_id"]]
        return {"answers": {"is_doubt": yn(d and d["doubts_earlier_content"]),
                            "target_segments": [u + 1 for u in d["doubted_unit_ids"]] if d and d["doubted_unit_ids"] else None,
                            "response_type": group,
                            "response_segments": [u + 1 for u in after] if group not in (None, "none") else None,
                            "substantive": yn(asked == "checked_verified") if group == "check" else None, "redundant": None},
                "values": {"is_doubt": d and d["doubts_earlier_content"], "response": asked, "paper_outcome": paper},
                "extra": {}, "calls": calls}

    async def revision(self, iid, rec):
        from reasoning_anatomy import revise_incorporation as ri, revise_quality as rq
        from reasoning_anatomy.prompts import CLAIM_ENTAILMENT_PROMPT, CLAIM_VERIFICATION_PROMPT
        got = await gather(
            *(self.j.ask(iid, "claim_entailment", CLAIM_ENTAILMENT_PROMPT, rec["entail"][x], rec["entail"][x],
                         rq.validate_entailment, rq.ClaimEntailment, role="entailment") for x in ("old_to_new", "new_to_old")),
            *(self.j.ask(iid, "claim_verification", CLAIM_VERIFICATION_PROMPT, rec["verify"][x], rec["verify"][x],
                         rq.validate_verdict, rq.ClaimVerdict) for x in ("prior", "revised")),
            *([self.later_use(iid, rec)] if "slot" in rec else []))
        calls = dict(zip(("entail_old_to_new", "entail_new_to_old", "verify_prior", "verify_revised"), got))
        relation = (rq.relations_from_entailments(
            [{"revision_event_id": iid, "direction": x, "decision": calls["entail_" + x]["decision"]}
             for x in ("old_to_new", "new_to_old")]).get(iid) or {}).get("relation")
        truth = {x: (calls["verify_" + x]["decision"] or {}).get("verdict") for x in ("prior", "revised")}
        shown = (None if relation in (None, "inconsistent") else "hedge_or_unrelated" if rec["hedged"] else
                 "contradict" if relation == "contradict" else "not_contradict")
        said = {"true": "true", "false": "false", "undecidable": "cannot_determine", None: None}
        out = {"answers": {"is_revision": None, "prior_faithful": None, "revised_faithful": None, "relation": shown,
                           "truth_prior": said[truth["prior"]], "truth_revised": said[truth["revised"]],
                           "question_ok": None, "dependent_segments": None, "use_value": None},
               "values": {"relation": relation, "truth_prior": truth["prior"], "truth_revised": truth["revised"]},
               "extra": {"hedged": rec["hedged"]}, "calls": calls}
        if "slot" in rec:
            use, later_calls = got[4]
            calls.update(later_calls)
            out["values"]["later_use"] = use
            hits = {u: v for u, v in use.items() if v != "none"}
            if UNRESOLVED not in hits.values():
                out["answers"]["dependent_segments"] = [int(u) + 1 for u in hits]
                out["answers"]["use_value"] = {str(int(u) + 1): v for u, v in hits.items()} or None
        return out

    async def later_use(self, iid, rec):
        """segment id -> none / revised / prior / unclear / unresolved, for every later segment shown."""
        from reasoning_anatomy import prompts as pr, revise_incorporation as ri
        r, s = rec["revision"], rec["slot"]
        rid, slots = r["revision_id"], {r["revision_id"]: s}
        r = {**r, "trace_id": rec["trace_id"], "outcome": None}

        async def stage(jobs, task, base, validate, schema):
            keys = sorted(jobs)
            got = await gather(*(self.j.ask(iid, task, base, self.sent(jobs[k], ri), jobs[k], validate, schema) for k in keys))
            rows = [{**{x: jobs[k][x] for x in ("revision_id", "unit_id", "is_revised", "local_map") if x in jobs[k]},
                     "placebos_shown": sum(v is None for v in jobs[k].get("local_map", {}).values()),
                     "decision": g["decision"], "error": g["error"], "attempts": g["attempts"]} for k, g in zip(keys, got)]
            return rows
        uses = await stage(rec["uses"], "incorporation_uses", pr.INCORPORATION_USES_PROMPT, ri.validate_uses,
                           ri.IncorporationUses)
        chosen, placebo, _, judged = ri.selected_steps(uses)
        recall = await stage(ri.recall_jobs([r], slots, chosen, judged), "incorporation_use_check",
                             pr.INCORPORATION_USE_CHECK_PROMPT, ri.validate_use_check, ri.IncorporationUseCheck)
        found = ri.opportunities([r], chosen, recall)
        readings = await stage(ri.assertion_jobs([r], slots, found, {rid: "measured"}), "incorporation_assertion",
                               pr.INCORPORATION_ASSERTION_PROMPT, ri.validate_assertion, ri.IncorporationAssertion)
        confirm = await stage(ri.confirm_jobs([r], slots, readings), "incorporation_confirm",
                              pr.INCORPORATION_CONFIRM_PROMPT, ri.validate_confirm, ri.IncorporationConfirm)
        value = {}
        for p in ri.pair_records([r], slots, {rid: "measured"}, found, readings, confirm):
            value[p["unit_id"]] = (UNRESOLVED if p["status"] == "technical_missing" else
                                   {"revised": "revised", "prior": "prior", "both": "prior"}.get(p["version"], "unclear"))
        failed = {x["unit_id"] for x in recall if not x["decision"] or x["decision"]["unverified_fields"]}
        window = {u["unit_id"] for u in r["window"]}
        out = {str(u): value.get(u, UNRESOLVED if u not in judged.get(rid, set()) or u in failed else "none")
               for u in rec["later"] if u in window}
        return out, {"uses": uses, "use_checks": recall, "readings": readings, "confirmations": confirm,
                     "placebos_picked": placebo[rid]}


async def gather(*jobs):
    """All jobs run to their end (each answer is saved); then the first problem, if any, is raised."""
    got = await asyncio.gather(*jobs, return_exceptions=True)
    for g in got:
        if isinstance(g, BaseException) and not isinstance(g, Pending):
            raise g
    for g in got:
        if isinstance(g, Pending):
            raise g
    return got


def yn(v):
    return None if v is None else "yes" if v else "no"


def check_kind(d):
    """The package's rule (inspect_coverage.build_events): a judged check without verified evidence is weak."""
    if not d:
        return None
    return "checked_verified" if d["substantive"] else "checked_outcome" if d["substantive_broad"] else "checked_weak"


def same_protocol(spec):
    """A judge is asked, read and compared only with the protocol it is defined for (tools/incorporation_v5.py changes it)."""
    from reasoning_anatomy.revise_incorporation import PROTOCOL
    want = spec.get("protocol", "revise_incorporation_v4")
    if want != PROTOCOL:
        raise SystemExit(f"this judge is defined for {want}, but the installed package has {PROTOCOL}: "
                         + ("run incorporation_v5.py on the package" if want > PROTOCOL else "install the unchanged package"))


def judge_configs(annotation, spec):
    """The judge's configuration, and the same judge at the entailment role's thinking level (medium: the package's
    fixed setting for that call, for every provider)."""
    from reasoning_anatomy.config import AnnotationConfig
    from reasoning_anatomy.runtime_selection import select_annotation
    same_protocol(spec)
    settings = dict(spec["settings"], input_usd_per_million=spec["price"][0], output_usd_per_million=spec["price"][1],
                    pricing_snapshot="Task C judge study; verify on the provider's pricing page")
    base = select_annotation({**annotation, "max_total_requests": 100000}, provider=spec["provider"], model=spec["model"],
                             overrides=settings)
    medium = ({"gemini_thinking_level": "medium", "gemini_thinking_budget": None} if spec["provider"] == "gemini"
              else {"reasoning_effort": "medium"})
    medium["max_output_tokens"] = max(base["max_output_tokens"], 8192)
    return {"judge": AnnotationConfig.model_validate(base), "entailment": AnnotationConfig.model_validate({**base, **medium})}


def openrouter_annotator(config):
    """The package's OpenAI judge, sent to OpenRouter exactly as in Tasks A and B: pinned to OpenAI's own endpoint, no
    fallback, every parameter required. Prompt, schema, effort and validation are the package's."""
    from reasoning_anatomy.hosted import RESTAnnotator

    class OpenRouter(RESTAnnotator):
        def __init__(self, c):
            super().__init__(c)
            self.url = "https://openrouter.ai/api/v1/responses"

        def body(self, *args, **kwargs):
            return {**super().body(*args, **kwargs), "model": "openai/" + self.config.model,
                    "provider": {"order": ["openai"], "allow_fallbacks": False, "require_parameters": True}}
    return OpenRouter(config)


def annotator_factory(spec, stub=None):
    if stub:                                                       # tests only: module:function, no API
        module, name = stub.split(":")
        return getattr(__import__(module), name)
    if spec.get("transport") == "openrouter":
        return openrouter_annotator
    from reasoning_anatomy.hosted import make_annotator
    return make_annotator


def cmd_check(a):
    """The package's check-judge: one tiny request per kind of question, before any real one."""
    from reasoning_anatomy import hosted, judging
    bundles, _, _ = load_inputs(a.inputs)
    spec = json.loads(a.spec.read_text())
    hosted.make_annotator = annotator_factory(spec, a.stub)        # check_judge takes its client from there
    report, ok = {}, True
    for role, config in judge_configs(bundles[0]["annotation"], spec).items():
        names = ["claim_entailment"] if role == "entailment" else [t for t in TASKS if t != "claim_entailment"]
        try:
            report[role] = judging.check_judge(config, tasks=names)
        except Exception as exc:                                   # e.g. no key
            report[role] = {"passed": False, "tasks": {}, "error": str(exc)}
        # A refusal of the empty test question is not a broken judge: refusals are recorded per item in the run.
        tasks = report[role]["tasks"]
        ok = ok and len(tasks) == len(names) and all(r.get("ok") or r.get("error") == "refusal" for r in tasks.values())
        if not ok:
            break
    write_atomic(a.output, dumps({"passed": ok, **report}, indent=1))
    if not ok:
        bad = report[role]
        print("JUDGE CHECK FAILED:", dumps({t: r.get("detail") or r.get("error") for t, r in bad["tasks"].items()
                                            if not r.get("ok")} or bad.get("error"))[:1200])
        return 2
    print(f"judge check passed: {len(TASKS)} kinds of request")


def usage_of(rows, price):
    """Requests, tokens and cost of the answers this judge was asked for (reused reference answers cost nothing now)."""
    out = {}
    for source in ("judge", "reference run"):
        n = tin = tout = 0
        billed = 0.0
        for row in rows:
            if row["source"] != source:
                continue
            r, meta = row["response"], row["response"].get("response_metadata") or {}
            i, o = r.get("prompt_tokens") or 0, r.get("output_tokens") or 0
            total = meta.get("total_token_count")
            o = total - i if total else o + (meta.get("thoughts_token_count") or 0)      # thinking is billed as output
            u = meta.get("usage") or {}
            read, wrote = int(u.get("cache_read_input_tokens") or 0), int(u.get("cache_creation_input_tokens") or 0)
            n, tin, tout = n + 1, tin + i, tout + o
            billed += ((i - read - wrote + 0.1 * read + 1.25 * wrote) * price[0] + o * price[1]) / 1e6
        out[source] = {"requests": n, "input_tokens": tin, "output_tokens": tout, "cost_usd": round(billed, 4)}
    return out


async def judge_all(judge, bundles, parallel, tick=None, only=None):
    """item id -> result, or None when some request has no answer yet."""
    todo = [(b, i) for b in bundles for i in sorted(b["items"]) if not only or b["items"][i]["type"] in only]
    todo.sort(key=lambda x: hashlib.sha256(x[1].encode()).hexdigest())
    results, started, stop = {}, time.time(), []
    queue = list(todo)

    async def worker():
        while queue and not stop:
            b, iid = queue.pop(0)
            try:
                results[iid] = await Study(judge, b).item(iid)
            except Pending:
                results[iid] = None
            except BaseException as exc:
                stop.append(exc)
                return
            if tick:
                tick(len(results), len(todo), started)
    await asyncio.gather(*(worker() for _ in range(max(1, parallel))))
    if stop:
        raise stop[0]
    return results


def cmd_run(a):
    bundles, version, sha = load_inputs(a.inputs)
    spec = json.loads(a.spec.read_text())
    a.work.mkdir(parents=True, exist_ok=True)
    local, remote = a.work / "answers.jsonl", a.drive / "answers.jsonl.gz"
    if remote.exists():                                            # Drive has the longer history after a new session
        data = gzip.decompress(remote.read_bytes())
        if not local.exists() or local.stat().st_size < len(data):
            write_atomic(local, data)
    stamp = a.drive / "inputs.sha256"
    if stamp.exists() and stamp.read_text().strip() != sha:
        raise SystemExit(f"this judge answered other inputs ({stamp}); use a new judge name for new items")
    write_atomic(stamp, sha + "\n")
    reference = {}
    if a.reuse_reference:
        for b in bundles:
            for k, v in b["reference_answers"].items():
                reference.setdefault(k, v)
    judge = Judge(judge_configs(bundles[0]["annotation"], spec), local, reference, annotator_factory(spec, a.stub))
    state = {"saved": time.time(), "said": 0.0}

    def checkpoint():
        write_atomic(remote, gz(local.read_text(encoding="utf-8")))
        state["saved"] = time.time()

    def tick(done, total, started):
        if time.time() - state["said"] > 20 or done == total:
            state["said"] = time.time()
            print(f"  {done}/{total} items | {judge.live} new requests, {judge.reused} reused | "
                  f"${usage_of(judge.rows, spec['price'])['judge']['cost_usd']:.2f} | "
                  f"{(time.time() - started) / 60:.1f} min", flush=True)
        if time.time() - state["saved"] > a.checkpoint_minutes * 60:
            checkpoint()

    async def main():
        try:
            return await judge_all(judge, bundles, a.parallel, tick)
        finally:
            await judge.close()
    try:
        results = asyncio.run(main())
    finally:
        checkpoint()
    open_items = [i for i, r in results.items() if r is None]
    if open_items:
        print(f"NOT FINISHED: {len(open_items)} items had connection or rate-limit errors "
              f"{dict(judge.transport_errors)}; run the cell again to ask them.")
        return 3
    print(f"all {len(results)} items answered")
    return 0


def cmd_export(a):
    bundles, version, sha = load_inputs(a.inputs)
    spec = json.loads(a.spec.read_text())
    text = gzip.decompress((a.drive / "answers.jsonl.gz").read_bytes())
    write_atomic(a.work / "export.jsonl", text)
    configs = judge_configs(bundles[0]["annotation"], spec)
    judge = Judge(configs, a.work / "export.jsonl", offline=True)
    results = asyncio.run(judge_all(judge, bundles, 1))
    if any(r is None for r in results.values()):
        raise SystemExit("not finished: run the judge first")
    import reasoning_anatomy
    meta = {i: r for b in bundles for i, r in b["items"].items()}
    items = {i: {**{k: meta[i][k] for k in ("type", "domain", "window")}, "answers": r["answers"], "values": r["values"],
                 "extra": r["extra"], "calls": r["calls"]} for i, r in sorted(results.items())}
    failed = Counter()

    def walk(x):
        if isinstance(x, dict):
            if "attempts" in x and x.get("decision") is None:
                failed[x.get("error")] += 1
            for v in x.values():
                walk(v)
        elif isinstance(x, (list, tuple)):
            for v in x:
                walk(v)
    walk(results)
    out = {"format": JUDGE_FORMAT, "judge": a.name, "provider": spec["provider"], "model": spec["model"],
           "returned_model_versions": dict(Counter(f"{r['response'].get('model_version')} ({r['source']})" for r in judge.rows)),
           "settings": spec["settings"], "entailment_setting": configs["entailment"].thinking_setting,
           "transport": spec.get("transport") or "provider API", "price": spec["price"],
           "protocol_version": spec.get("protocol", "revise_incorporation_v4"),
           "package_version": reasoning_anatomy.__version__, "items_version": version, "inputs_sha256": sha,
           "protocol": "the package's own requests on the frozen inputs of the website's scored items (tools/taskc_judge_study.py)",
           "usage": usage_of(judge.rows, spec["price"]), "requests_without_usable_answer": dict(failed),
           "n_items": len(items), "items": items}
    write_atomic(a.output, dumps(out, indent=1))
    print(json.dumps({"status": "completed", "output": str(a.output), "items": len(items),
                      "by_type": Counter(r["type"] for r in items.values()), "usage": out["usage"],
                      "requests_without_usable_answer": dict(failed)}))


# ---------------------------------------------------------------------------------------------------------------
# score: labels, agreement, ranking
# ---------------------------------------------------------------------------------------------------------------

MEASURES = {"A": "Inspection adequacy", "B": "Doubt responsiveness", "C": "Revision accuracy", "D": "Revision propagation"}
PRIMARY = {"A": "adequate", "B": "response", "C": "outcome", "D": "later_use"}
PARTS = [("A", "justified"), ("A", "substantive"), ("A", "redundant"), ("B", "is_doubt"), ("B", "response_group"),
         ("C", "relation"), ("C", "truth_prior"), ("C", "truth_revised"), ("D", "depends")]
WEAK = {"checked_outcome": "checked_weak"}
AI_GOLD = "expert review (AI assistant)"       # provider of an AI-written reference: never ranked as a judge

# The acceptance rule. Fixed before any human gold exists; do not change it after seeing the results.
RELIABLE, TENTATIVE = 0.80, 0.667              # Krippendorff (2004): reliable; tentative conclusions only
MARGIN = 0.10                                  # "not worse than a human": the interval of (judge - humans) stays above -0.10


def all3(j, s, r):
    """adequate = justified, substantive and not redundant (None: unresolved)"""
    parts = (j, s, None if r is None else not r)
    return "no" if False in parts else None if None in parts else "yes"


def outcome(contradict, prior, revised):
    """The paper's transition table. contradict False: a hedge, an unrelated or a compatible statement."""
    if contradict is None or prior not in ("true", "false"):
        return None
    if not contradict:
        return "evasive" if prior == "false" else "not_comparable"
    if revised not in ("true", "false"):
        return None
    return {("false", "true"): "successful", ("false", "false"): "failed", ("true", "true"): "harmless",
            ("true", "false"): "damaging"}[(prior, revised)]


def human_labels(kind, a, later=None):
    """{label name: {unit: value}} of one person's (or the gold's) answers. None: the person gave no usable answer."""
    b = lambda v: {"yes": True, "no": False}.get(v)  # noqa: E731
    if kind == "check":
        j = None if a.get("justified_reasons") is None else a["justified_reasons"] != ["none"]
        s, r = b(a.get("substantive")), b(a.get("redundant"))
        if a.get("is_check") == "no":
            s = r = False                                     # it checks nothing: not a substantive check
        return {"adequate": {"": all3(j, s, r)}, "justified": {"": yn(j)}, "substantive": {"": yn(s)}, "redundant": {"": yn(r)}}
    if kind == "doubt":
        d, t = a.get("is_doubt"), a.get("response_type")
        group = "not_a_doubt" if d == "no" else {"check": "check", "revision": "revised", "abandon": "abandoned",
                                                 "none": "dangling"}.get(t)
        full = group
        if group == "check":
            full = {"yes": "checked_verified", "no": "checked_weak"}.get(a.get("substantive"))
        return {"response": {"": full}, "response_group": {"": group}, "is_doubt": {"": d}}
    out = {}
    if a.get("is_revision") == "yes":
        rel = a.get("relation")
        c = None if rel is None else rel == "contradict"
        tp, tr = (x if x in ("true", "false") else None for x in (a.get("truth_prior"), a.get("truth_revised")))
        out = {"outcome": {"": outcome(c, tp, tr)}, "relation": {"": None if c is None else "contradict" if c else "not_contradict"},
               "truth_prior": {"": tp}, "truth_revised": {"": tr}}
        if later and a.get("question_ok") == "yes" and a.get("dependent_segments") is not None:
            dep, val = set(a["dependent_segments"]), a.get("use_value") or {}
            use = {str(i): (val.get(str(i)) if i in dep else "none") for i in later}
            out["later_use"] = use
            out["depends"] = {i: None if v is None else "no" if v == "none" else "yes" for i, v in use.items()}
    return out


def judge_labels(rec):
    v = rec["values"]
    if rec["type"] == "check":
        return {"adequate": {"": all3(v["justified"], v["substantive"], v["redundant"])},
                **{k: {"": yn(v[k])} for k in ("justified", "substantive", "redundant")}}
    if rec["type"] == "doubt":
        x = WEAK.get(v["response"], v["response"])
        return {"response": {"": x}, "response_group": {"": "check" if x and x.startswith("checked_") else x},
                "is_doubt": {"": yn(v["is_doubt"])}}
    c = None if v["relation"] in (None, "inconsistent") else v["relation"] == "contradict" and not rec["extra"]["hedged"]
    out = {"outcome": {"": outcome(c, v["truth_prior"], v["truth_revised"])},
           "relation": {"": None if c is None else "contradict" if c else "not_contradict"},
           **{k: {"": v[k] if v[k] in ("true", "false") else None} for k in ("truth_prior", "truth_revised")}}
    if "later_use" in v:
        use = {str(int(u) + 1): (None if x == UNRESOLVED else x) for u, x in v["later_use"].items()}
        out["later_use"] = use
        out["depends"] = {u: None if x is None else "no" if x == "none" else "yes" for u, x in use.items()}
    return out


def pipeline_judge_labels(rec):
    """What the FULL RUN reports for this item: the package's own outcome. Differs from judge_labels only for doubts:
    in the full run a doubt inside a check that settles it is a verified check without a further question, and so is a
    doubt settled in its own segment."""
    out = judge_labels(rec)
    if rec["type"] == "doubt":
        x = rec["values"]["paper_outcome"]
        x = {"answered_inline": "checked_verified", **WEAK}.get(x, x)
        out = {"response": {"": x}, "response_group": {"": "check" if x and x.startswith("checked_") else x},
               "is_doubt": {"": None if x is None else yn(x != "not_a_doubt")}}
    return out


def pipeline_human_labels(item, frozen, a, later=None, notes=None):
    """A person's answers put through the steps the pipeline does in CODE, so that only the judge's decisions are compared:
      redundant   can only be found where the code offers an earlier check (else: not redundant, as in the full run);
      response    check or revision is not a judgment in the pipeline: it is the operation label of the responding
                  segment (Task B's human gold). A responding segment without such a label keeps the person's own type."""
    notes = Counter() if notes is None else notes
    out = human_labels(item["type"], a, later)
    if item["type"] == "check" and not frozen["pairs"]:
        notes["checks without an earlier check to compare"] += 1
        notes["... of these called redundant by the annotators"] += a.get("redundant") == "yes" and a.get("is_check") != "no"
        out["adequate"] = {"": all3(*({"yes": True, "no": False}.get(out[k][""]) for k in ("justified", "substantive")), False)}
        out["redundant"] = {"": None}
    if item["type"] == "doubt" and a.get("is_doubt") == "yes" and a.get("response_type") in ("check", "revision", "abandon"):
        units = {i - 1 for i in a.get("response_segments") or []}
        kinds = {e["kind"] for e in frozen["events"] if units & set(e["unit_ids"])}
        group = {"check": "check", "revise": "revised", "redirect": "abandoned"}.get(next(iter(kinds))) if len(kinds) == 1 else None
        own = out["response_group"][""]
        notes["doubts with a response"] += 1
        notes["... responding segment has an operation label"] += group is not None
        if group and group != own:
            notes["... that label changes the annotator's type"] += 1
            # "check" on a segment the person called a revision: whether it verifies was not asked
            out["response"], out["response_group"] = {"": None if group == "check" else group}, {"": group}
    return out


def table(gold, other, name, window):
    """windows x K x K counts of (gold, other) and the category list. Units: those with a usable gold label. A missing
    answer of `other` is its own category, so it always counts as a disagreement."""
    import numpy as np
    cells, order = [], sorted(set(window.values()))
    for iid, labels in gold.items():
        for u, g in labels.get(name, {}).items():
            if g is None:
                continue
            o = (other.get(iid) or {}).get(name, {}).get(u)
            cells.append((window[iid], g, UNRESOLVED if o is None else o))
    cats = sorted({c for _, g, o in cells for c in (g, o)})
    m = np.zeros((len(order), len(cats), len(cats)))
    for w, g, o in cells:
        m[order.index(w), cats.index(g), cats.index(o)] += 1
    return m, cats


def alpha(m):
    """Krippendorff's alpha, nominal, two raters without missing values; m: (..., K, K) counts."""
    import numpy as np
    n = 2 * m.sum((-1, -2))
    totals = m.sum(-1) + m.sum(-2)
    observed = 1 - 2 * np.trace(m, axis1=-2, axis2=-1) / np.where(n > 0, n, np.nan)
    expected = 1 - (totals * (totals - 1)).sum(-1) / np.where(n > 1, n * (n - 1), np.nan)
    return np.where(expected > 0, 1 - observed / np.where(expected > 0, expected, 1), np.nan)


def kappa(m):
    n = m.sum()
    if not n:
        return None
    po, pe = m.trace() / n, (m.sum(0) * m.sum(1)).sum() / n ** 2
    return None if pe == 1 else float((po - pe) / (1 - pe))


def ac1(m, cats):
    """Gwet's AC1: chance-corrected like alpha, but stable when one label dominates. Reported next to alpha, never instead."""
    k = len([c for c in cats if c != UNRESOLVED])
    if k < 2 or not m.sum():
        return None
    p = (m.sum(0) + m.sum(1)) / (2 * m.sum())
    pe = float((p * (1 - p)).sum() / (k - 1))
    return None if pe >= 1 else float((m.trace() / m.sum() - pe) / (1 - pe))


def macro_f1(m, cats):
    f = []
    for k, c in enumerate(cats):
        if c != UNRESOLVED and m[k].sum():
            f.append(2 * m[k, k] / (m[k].sum() + m[:, k].sum()))
    return float(sum(f) / len(f)) if f else None


def interval(x):
    import numpy as np
    x = x[~np.isnan(x)]
    return [round(float(v), 4) for v in np.percentile(x, [2.5, 97.5])] if len(x) else None


def num(x):
    return None if x is None or x != x else round(float(x), 4)


def compare(gold, other, name, window, weights, only=None):
    import numpy as np
    sel = {i: g for i, g in gold.items() if only is None or i in only}
    m, cats = table(sel, other, name, window)
    total = m.sum(0)
    if not total.sum():
        return None, None
    boot = alpha(np.tensordot(weights, m, axes=(1, 0)))
    missing = int(total[:, cats.index(UNRESOLVED)].sum()) if UNRESOLVED in cats else 0
    keep = [k for k, c in enumerate(cats) if c != UNRESOLVED]
    return {"n": int(total.sum()), "alpha": num(alpha(total)), "alpha_ci": interval(boot), "kappa": num(kappa(total)),
            "agreement": num(total.trace() / total.sum()), "macro_f1": num(macro_f1(total, cats)), "ac1": num(ac1(total, cats)),
            "majority_agreement": num(total.sum(1).max() / total.sum()), "unresolved": missing,
            "alpha_answered_only": num(alpha(total[np.ix_(keep, keep)])),
            "confusion": {"gold": cats, "rows": total.astype(int).tolist()}}, boot


def load_people(folder, items):
    """domain -> the two annotators' answers (as adjudicated: the two complete, non-pilot files)."""
    out = {}
    for f in sorted(Path(folder).glob("*.json")):
        d = json.loads(f.read_text(encoding="utf-8"))
        if "responses" not in d or "scored-test" in f.name or re.match(r"(?i)pilot", str(d.get("annotator_id", ""))):
            continue
        got = {r["item_id"]: r["answers"] for r in d["responses"] if r.get("completed") and r["item_id"] in items
               and not r.get("practice")}
        if got and all(i in got for i, it in items.items() if it["domain"] == d["domain"]):
            out.setdefault(d["domain"], []).append((str(d["annotator_id"]), got))
    return {dom: sorted(v)[:2] for dom, v in out.items() if len(v) >= 2}


RATES = {   # the numbers the paper reports: measure -> (name, label, the good labels, the labels that count)
    "A": ("adequate-check rate", "adequate", {"yes"}, {"yes", "no"}),
    "B": ("doubts acted on (verified check or revision)", "response", {"checked_verified", "revised"},
          {"checked_verified", "checked_weak", "revised", "abandoned", "dangling"}),
    "C": ("successful share of revised false claims", "outcome", {"successful"}, {"successful", "failed", "evasive"}),
    "D": ("uses that take the revised value", "later_use", {"revised"}, {"revised", "prior"}),
}


def rate_counts(labels, q, window, order, units):
    """[good, counted] per window, over the units the gold labels."""
    import numpy as np
    _, name, good, base = RATES[q]
    m = np.zeros((len(order), 2))
    for iid, u in units:
        v = (labels.get(iid) or {}).get(name, {}).get(u)
        if v in base:
            m[order.index(window[iid])] += (v in good, 1)
    return m


def rate_bias(gold, judge, q, window, weights):
    """The paper's number from the judge minus the same number from the gold, on the same items (paired bootstrap)."""
    import numpy as np
    order, name = sorted(set(window.values())), RATES[q][1]
    units = [(i, u) for i, g in gold.items() for u, v in g.get(name, {}).items() if v is not None]
    g, j = (rate_counts(x, q, window, order, units) for x in (gold, judge))
    if not g[:, 1].sum() or not j[:, 1].sum():
        return None
    with np.errstate(all="ignore"):
        bg, bj = weights @ g, weights @ j
        diff = bj[:, 0] / bj[:, 1] - bg[:, 0] / bg[:, 1]
    rg, rj = g.sum(0), j.sum(0)
    return {"rate": RATES[q][0], "gold": num(rg[0] / rg[1]), "judge": num(rj[0] / rj[1]), "gold_n": int(rg[1]),
            "judge_n": int(rj[1]), "bias": num(rj[0] / rj[1] - rg[0] / rg[1]), "bias_ci": interval(diff)}


def verdict(r, versus):
    """The acceptance rule for one measure (constants at the top of this section)."""
    if not r or r["alpha"] is None:
        return "not measured", "no usable gold labels"
    x, human = r["alpha"], versus and versus["ci"] and versus["ci"][0] > -MARGIN
    if x >= RELIABLE:
        return "supported", f"alpha at least {RELIABLE}"
    if x >= TENTATIVE:
        return ("supported", f"alpha at least {TENTATIVE} and not worse than a second human") if human else (
            "tentative", f"alpha at least {TENTATIVE}; " + ("worse than, or not shown to match, a second human" if versus
                                                              else "human vs human agreement not available yet"))
    if human:
        return "tentative", f"alpha below {TENTATIVE}, but not worse than a second human: the question itself is hard"
    return "not supported", f"alpha below {TENTATIVE}" + ("" if versus else "; human vs human agreement not available yet")


def load_gold(a, data, items):
    """item id -> answers, the domains covered, and where they come from."""
    if a.provisional_gold:
        g = json.loads(a.provisional_gold.read_text(encoding="utf-8"))
        if g["items_version"] != data["study"]["items_version"] or set(g["items"]) != set(items):
            raise SystemExit(f"{a.provisional_gold.name}: other items than {a.items}")
        ready = None
        if g.get("codebook") == "pipeline":                       # answered with the judges' own definitions and questions
            def used(r, labels):
                x = r["answers"]
                if r["type"] == "revision" and x["is_revision"] != "yes":
                    return {}
                return labels if x.get("question_ok") == "yes" else {k: v for k, v in labels.items() if k not in ("later_use", "depends")}
            ready = [{i: used(r, f(r)) for i, r in g["items"].items()} for f in (pipeline_judge_labels, judge_labels)]
        return ({i: r["answers"] for i, r in g["items"].items()}, sorted({it["domain"] for it in items.values()}),
                f"PROVISIONAL: {g['judge']}, written by an AI assistant, not by humans", ready)
    answers, domains = {}, []
    for f in sorted(a.gold.glob("*.json")) if a.gold.exists() else []:
        g = json.loads(f.read_text(encoding="utf-8"))
        if "scored-test" in f.name or "draft" in f.name or "items" not in g or "domain" not in g:
            continue
        if g.get("items_version") != data["study"]["items_version"] or g.get("n_pending"):
            raise SystemExit(f"{f.name}: other items, or not fully adjudicated")
        domains.append(g["domain"])
        answers.update({r["item_id"]: r["answers"] for r in g["items"] if r["item_id"] in items})
    return answers, domains, "adjudicated human gold", None


def evaluate(gold, labels, one, two, items, domains, window, weights):
    """Every judge against the gold on one set of labels: agreement, ranking, humans, and the paper's rates."""
    import numpy as np
    names, res, boots = sorted(labels), {n: {} for n in labels}, {}
    for n in names:
        for q, name in list(PRIMARY.items()) + PARTS:
            r, b = compare(gold, labels[n], name, window, weights)
            if r is None:
                continue
            res[n][f"{q}.{name}"] = r
            if PRIMARY.get(q) == name:
                boots[(n, q)] = b
                r["by_domain"] = {d: (lambda z: z and {k: z[k] for k in ("n", "alpha", "agreement")})(
                    compare(gold, labels[n], name, window, weights, {i for i in items if items[i]["domain"] == d})[0])
                    for d in domains}
    measured = [q for q in PRIMARY if all((n, q) in boots and res[n][f"{q}.{PRIMARY[q]}"]["alpha"] is not None for n in names)]
    if not measured:
        raise SystemExit("the gold holds no usable labels")
    human = {f"{q}.{name}": compare(one, two, name, window, weights)[0] for q, name in list(PRIMARY.items()) + PARTS} if one else {}
    hboot = {q: compare(one, two, PRIMARY[q], window, weights)[1] for q in measured} if one else {}

    def ranking(point, boot):
        best = max(names, key=lambda n: point[n])
        stacked = np.nan_to_num(np.array([boot[n] for n in names]), nan=-9)
        wins = np.bincount(stacked.argmax(0), minlength=len(names)) / stacked.shape[1]
        rows = []
        for n in sorted(names, key=lambda n: -point[n]):
            ci = interval(boot[best] - boot[n]) if n != best else None
            rows.append({"judge": n, "alpha": num(point[n]), "alpha_ci": interval(boot[n]),
                         "behind_best": num(point[best] - point[n]), "behind_best_ci": ci,
                         "clearly_worse_than_best": bool(ci and ci[0] > 0), "best_in_resamples": num(wins[names.index(n)])})
        return rows
    overall = {n: float(np.mean([res[n][f"{q}.{PRIMARY[q]}"]["alpha"] for q in measured])) for n in names}
    ranks = {"overall": ranking(overall, {n: np.mean([boots[(n, q)] for q in measured], axis=0) for n in names})}
    for q in measured:
        ranks[q] = ranking({n: res[n][f"{q}.{PRIMARY[q]}"]["alpha"] for n in names}, {n: boots[(n, q)] for n in names})
    versus = {n: {} for n in names}
    for n in names:
        for q in measured:
            h = human.get(f"{q}.{PRIMARY[q]}")
            if h and h["alpha"] is not None:
                versus[n][q] = {"judge_minus_humans": num(res[n][f"{q}.{PRIMARY[q]}"]["alpha"] - h["alpha"]),
                                "ci": interval(boots[(n, q)] - hboot[q])}
    return {"results": res, "humans": human, "ranking": ranks, "judge_vs_humans": versus, "measures_in_overall": measured,
            "rates": {n: {q: rate_bias(gold, labels[n], q, window, weights) for q in PRIMARY} for n in names},
            "verdicts": {n: {q: dict(zip(("verdict", "why"), verdict(res[n].get(f"{q}.{PRIMARY[q]}"), versus[n].get(q))))
                             for q in PRIMARY} for n in names}}


def cmd_score(a):
    import numpy as np
    data = json.loads(a.items.read_text(encoding="utf-8"))
    items = {it["item_id"]: it for it in data["items"] if not it["practice"]}
    later = {i: [g["idx"] for g in it["propagation"]["later_segments"]] for i, it in items.items() if it.get("propagation")}
    judges, skipped = {}, []
    for f in sorted(a.judges.glob("*.json")):
        j = json.loads(f.read_text(encoding="utf-8"))
        if j.get("format") != JUDGE_FORMAT:
            continue
        if j.get("provider") == AI_GOLD:                          # a reference, not a candidate judge
            skipped.append(j["judge"])
            continue
        if j["items_version"] != data["study"]["items_version"] or set(j["items"]) != set(items):
            raise SystemExit(f"{f.name}: other items than {a.items}")
        judges[j["judge"]] = j
    if not judges:
        raise SystemExit(f"no judge files in {a.judges}")
    bundles, _, sha = load_inputs(a.inputs)
    if {j["inputs_sha256"] for j in judges.values()} != {sha}:
        raise SystemExit(f"the judges answered other inputs than {a.inputs}")
    frozen = {i: r for b in bundles for i, r in b["items"].items()}
    window = {i: r["window"] for i, r in frozen.items()}
    answers, domains, source, ready = load_gold(a, data, items)
    a.output.mkdir(parents=True, exist_ok=True)
    order, names = sorted(set(window.values())), sorted(judges)
    rng = np.random.default_rng(a.seed)
    weights = rng.multinomial(len(order), np.full(len(order), 1 / len(order)), size=a.resamples).astype(float)
    report = {"format": "trace-task-c/judge-study/v2", "items_version": data["study"]["items_version"], "inputs_sha256": sha,
              "gold": source, "domains_with_gold": domains, "windows": len(order), "resamples": a.resamples, "seed": a.seed,
              "not_ranked": skipped,
              "primary": "Krippendorff's alpha (nominal) between the full run's label and the gold put through the same code "
                         "steps; an answer the judge could not give counts as a disagreement; overall = mean of the four "
                         "alphas; 95% percentile bootstrap over windows, the same resamples for every judge",
              "acceptance_rule": {"reliable": RELIABLE, "tentative": TENTATIVE, "margin_to_humans": MARGIN,
                                  "note": "fixed before any human gold existed"},
              "judges": {n: {"model": j["model"], "usage": j["usage"], "settings": j["settings"],
                             "requests_without_usable_answer": j["requests_without_usable_answer"]} for n, j in judges.items()}}
    lines = ["# Task C judge study", "", f"Items: {data['study']['items_version']}; {len(order)} windows.", ""]

    def cell(x, ci=True):
        if not x or x["alpha"] is None:
            return "–"
        return f"{x['alpha']:.3f}" + (f" [{x['alpha_ci'][0]:.2f}, {x['alpha_ci'][1]:.2f}]" if ci and x["alpha_ci"] else "")

    if not answers:
        report["status"] = "no human gold yet"
        labels, pairs = {n: {i: pipeline_judge_labels(r) for i, r in j["items"].items()} for n, j in judges.items()}, {}
        lines += ["**No human gold yet: the judges cannot be ranked.** Below: agreement between the judges (alpha). It "
                  "shows where they differ, not which one is right.", ""]
        for q, name in PRIMARY.items():
            lines += [f"## {q} · {MEASURES[q]}", "", "| | " + " | ".join(names) + " |", "|---" * (len(names) + 1) + "|"]
            for x in names:
                row = []
                for y in names:
                    r = compare(labels[x], labels[y], name, window, weights)[0] if x != y else None
                    pairs[f"{q}:{x}|{y}"] = r and r["alpha"]
                    row.append("" if x == y else cell(r, False))
                lines.append(f"| {x} | " + " | ".join(row) + " |")
            lines.append("")
        report["between_judges"] = pairs
    else:
        provisional = bool(a.provisional_gold)
        report["status"] = "DRY RUN" if provisional else "complete" if len(domains) == 3 else f"PARTIAL: gold of {domains} only"
        people = load_people(a.annotations, items) if a.annotations and a.annotations.exists() and not provisional else {}
        first, second = {}, {}
        for dom, pair in people.items():
            if dom in domains:
                for side, (_, got) in zip((first, second), pair):
                    side.update(got)
        notes = Counter()
        through = lambda x, n=None: {i: pipeline_human_labels(items[i], frozen[i], y, later.get(i), n) for i, y in x.items()}  # noqa: E731
        asked = lambda x: {i: human_labels(items[i]["type"], y, later.get(i)) for i, y in x.items()}  # noqa: E731
        main_ = evaluate(ready[0] if ready else through(answers, notes), {n: {i: pipeline_judge_labels(r) for i, r in j["items"].items()}
                                                   for n, j in judges.items()}, through(first), through(second), items, domains,
                         window, weights)
        raw = evaluate(ready[1] if ready else asked(answers), {n: {i: judge_labels(r) for i, r in j["items"].items()} for n, j in judges.items()},
                       asked(first), asked(second), items, domains, window, weights)
        revisions = [x for i, x in answers.items() if items[i]["type"] == "revision"]
        slots = [x for i, x in answers.items() if i in later and x.get("is_revision") == "yes"]
        share = lambda k, rows: {"yes": sum(x.get(k) == "yes" for x in rows), "of": sum(x.get(k) in ("yes", "no") for x in rows)}  # noqa: E731
        extraction = {**{k: share(k, revisions) for k in ("is_revision", "prior_faithful", "revised_faithful")},
                      "question_ok": share("question_ok", slots)}
        report.update(main_, as_asked=raw, code_steps=dict(notes), extraction=extraction)
        res, human, measured = main_["results"], main_["humans"], main_["measures_in_overall"]
        top = main_["ranking"]["overall"]
        best, ties = top[0]["judge"], [r["judge"] for r in top[1:] if not r["clearly_worse_than_best"]]
        cost = {n: sum(u["cost_usd"] for u in judges[n]["usage"].values()) for n in names}
        cheap = [n for n in sorted(ties, key=cost.get) if cost[n] < cost[best]]
        chosen = {"judge": best, "cheaper_and_not_clearly_worse": cheap, "verdicts": main_["verdicts"][best]}
        report["chosen"] = chosen
        if provisional:
            lines += [f"> **DRY RUN. The gold is {source}.** These numbers show how the report will look. They are not "
                      "evidence that a judge is trustworthy and must not be reported as agreement with humans.", ""]
        lines += [f"Gold: {source}. Status: **{report['status']}**.", "", "## 1. Which judge", "",
                  f"**{best}** has the highest mean alpha ({top[0]['alpha']:.3f} over {', '.join(measured)}) and is first in "
                  f"{100 * top[0]['best_in_resamples']:.0f}% of the resamples. "
                  + (f"Not clearly better than: {', '.join(ties)} (the 95% interval of the difference includes 0)." if ties
                     else "Every other judge is clearly worse (the 95% interval of the difference excludes 0)."), "",
                  "Krippendorff's alpha with the gold [95% interval], on the labels the full run reports:", "",
                  "| Judge | " + " | ".join(f"{q} {MEASURES[q]}" for q in PRIMARY) + " | Overall | Cost (USD) |",
                  "|---" * 7 + "|"]
        for r in top:
            n = r["judge"]
            lines.append(f"| {n} | " + " | ".join(cell(res[n].get(f"{q}.{PRIMARY[q]}")) for q in PRIMARY)
                         + f" | {r['alpha']:.3f} [{r['alpha_ci'][0]:.2f}, {r['alpha_ci'][1]:.2f}] | {cost[n]:.2f} |")
        lines.append("| Human vs human | " + " | ".join(cell(human.get(f"{q}.{PRIMARY[q]}")) for q in PRIMARY) + " | | |" if human
                     else "| Human vs human | needs two annotators | | | | | |")
        lines += ["", f"## 2. Can {best} be trusted in the full run", "",
                  f"Rule, fixed before any human gold: *supported* = alpha at least {RELIABLE}, or at least {TENTATIVE} and not "
                  f"worse than a second human (the interval of judge minus humans stays above -{MARGIN}); *tentative* = one of "
                  "the two; else *not supported*.", "",
                  "| Measure | n | Alpha | AC1 | Agreement | Always the commonest label | Human vs human | Verdict |", "|---" * 8 + "|"]
        for q in PRIMARY:
            r, v = res[best].get(f"{q}.{PRIMARY[q]}"), main_["verdicts"][best][q]
            if r:
                lines.append(f"| {q} {MEASURES[q]} | {r['n']} | {cell(r)} | {r['ac1'] if r['ac1'] is None else format(r['ac1'], '.3f')} "
                             f"| {r['agreement']:.0%} | {r['majority_agreement']:.0%} | "
                             f"{cell(human.get(f'{q}.{PRIMARY[q]}'), False)} | **{v['verdict']}**: {v['why']} |")
        lines += ["", "Would the paper's numbers change? The same rate from the judge and from the gold, on the same items:", "",
                  "| Judge | " + " | ".join(f"{q}: {RATES[q][0]}" for q in PRIMARY) + " |", "|---" * 5 + "|"]
        rates = main_["rates"]
        for r in top:
            cells = []
            for q in PRIMARY:
                x = rates[r["judge"]][q]
                cells.append("–" if not x else f"{x['judge']:.0%} vs {x['gold']:.0%} ({100 * x['bias']:+.0f} points"
                             + (f" [{100 * x['bias_ci'][0]:+.0f}, {100 * x['bias_ci'][1]:+.0f}])" if x["bias_ci"] else ")"))
            lines.append(f"| {r['judge']} | " + " | ".join(cells) + " |")
        lines += ["", "A judge that errs in both directions can disagree on items and still give the right rate; a shift whose "
                  "interval excludes 0 must be stated next to the full-run number.", "",
                  "## 3. Each question on its own (alpha)", "", "| Question | n | " + " | ".join(names) + " | Human vs human |",
                  "|---" * (len(names) + 3) + "|"]
        for q, name in PARTS:
            k = f"{q}.{name}"
            have = [res[n][k] for n in names if k in res[n]]
            if have:
                lines.append(f"| {q} {name} | {have[0]['n']} | " + " | ".join(cell(res[n].get(k), False) for n in names)
                             + f" | {cell(human.get(k), False)} |")
        lines += ["", "## 4. What to state with the results", "",
                  "Steps the pipeline does in code, applied to the annotators' answers too:", ""]
        lines += [f"- {k}: {v}" for k, v in notes.items()]
        lines += ["", "Where a responding segment has an operation label, the gold and the judge both take check or revision "
                  "from that same label. That part of B agrees by construction; it is the pipeline's rule, not the judge's skill.",
                  "", "Without them (the annotators' answers as given, and the judge's answer about the reasoning after the doubt):", "",
                  "| Judge | " + " | ".join(PRIMARY) + " | Overall |", "|---" * 6 + "|"]
        for r in raw["ranking"]["overall"]:
            lines.append(f"| {r['judge']} | " + " | ".join(cell(raw["results"][r["judge"]].get(f"{q}.{PRIMARY[q]}"), False)
                                                           for q in PRIMARY) + f" | {r['alpha']:.3f} |")
        lines += ["", "What the reference judge extracted and every judge was given, checked by the annotators: "
                  + "; ".join(f"{k} {v['yes']} of {v['of']}" for k, v in extraction.items()) + ".", "",
                  "The items were built from Gemini 3.8 Flash's own targets, claims and questions, which may favour that "
                  "judge. Finding the doubts, targets, claims and questions is itself a judge step of the full run: it is "
                  "checked here (line above) for that judge only. If another judge does the full run, state this.", ""]
        with open(a.output / "taskC_judge_scores.csv", "w", newline="", encoding="utf-8") as f:
            w = csv.writer(f)
            w.writerow(["gold", "labels", "judge", "measure", "label", "n", "alpha", "ci_low", "ci_high", "ac1", "kappa", "agreement",
                        "majority_agreement", "macro_f1", "unresolved", "alpha_answered_only"])
            for view, e in (("full_run", main_), ("as_asked", raw)):
                for n, table_ in [*e["results"].items(), *([("human_vs_human", e["humans"])] if e["humans"] else [])]:
                    for k, r in table_.items():
                        if r:
                            w.writerow(["provisional_ai" if provisional else "human", view, n, *k.split("."), r["n"], r["alpha"],
                                        *(r["alpha_ci"] or ["", ""]), r["ac1"], r["kappa"], r["agreement"], r["majority_agreement"],
                                        r["macro_f1"], r["unresolved"], r["alpha_answered_only"]])
    write_atomic(a.output / "taskC_judge_study.json", dumps(report, indent=1))
    write_atomic(a.output / "taskC_judge_study.md", "\n".join(lines) + "\n")
    print("\n".join(lines))


# Settings that do not change an answer: speed, budget, bookkeeping, and segmentation/labelling context sizes.
NOT_COMPARED = {"max_requests_per_minute", "max_concurrency", "max_total_requests", "max_input_tokens_per_problem",
                "input_usd_per_million", "output_usd_per_million", "pricing_snapshot", "api_key_env", "request_timeout_seconds",
                "transport_retries", "model_card_url", "sdk_version", "batch_size", "context_segments", "context_tokens"}
IDENTITIES = ("inspect_quality", "inspect_coverage", "revise_quality", "revise_incorporation")


def cmd_verify_full_run(a):
    """The validation holds for the full run only if it uses the same judge, settings, prompts and answer schemas."""
    from reasoning_anatomy import inspect_coverage as ic, inspect_quality as iq, prompts, revise_incorporation as ri
    from reasoning_anatomy import revise_quality as rq
    from reasoning_anatomy.ids import digest
    from reasoning_anatomy.ledger import RunLedger
    judge = json.loads(a.judge_file.read_text(encoding="utf-8"))
    bundles, _, _ = load_inputs(a.inputs)
    version = judge.get("protocol_version", "revise_incorporation_v4")
    want = {k: c.model_dump(mode="json") for k, c in judge_configs(bundles[0]["annotation"], {**judge, "protocol": version}).items()}
    texts = {digest(getattr(prompts, x)): x for x in (
        "INSPECT_QUALITY_PROMPT", "INSPECT_QUALITY_REASONS_PROMPT", "INSPECT_QUALITY_PAIR_PROMPT", "INSPECT_COVERAGE_DOUBT_PROMPT",
        "INSPECT_COVERAGE_RESPONSE_PROMPT", "CLAIM_ENTAILMENT_PROMPT", "CLAIM_VERIFICATION_PROMPT")}
    schemas = {digest(getattr(m, x).model_json_schema()): x for m, x in (
        (iq, "InspectionDecision"), (iq, "ReasonDecision"), (iq, "PairDecision"), (ic, "DoubtDecision"), (ic, "ResponseDecision"),
        (rq, "ClaimEntailment"), (rq, "ClaimVerdict"))}
    steps = ("SLOT", "USES", "USE_CHECK", "ASSERTION", "CONFIRM")          # propagation records one hash for all of its prompts
    texts[digest([getattr(prompts, f"INCORPORATION_{x}_PROMPT") for x in steps])] = "all INCORPORATION prompts"
    schemas[digest([getattr(ri, "Incorporation" + x.title().replace("_", "")).model_json_schema() for x in steps])] = \
        "all Incorporation schemas"
    found, problems, outputs = {k: set() for k in IDENTITIES}, [], []

    def hashes(x):
        if isinstance(x, dict):
            for k, v in x.items():
                if k not in ("source_snapshots", "inspection_snapshot", "implementation", "population"):
                    yield from hashes(v)
        elif isinstance(x, list):
            for v in x:
                yield from hashes(v)
        elif isinstance(x, str) and re.fullmatch(r"[0-9a-f]{64}", x):
            yield x
    for db in sorted(p for r in a.runs for p in Path(r).rglob("run.sqlite3")):
        ledger = RunLedger(db.parent, read_only=True)
        try:
            ids = {k: v for k in IDENTITIES if (v := ledger.metadata(k + "_identity"))}
        finally:
            ledger.close()
        for kind, x in ids.items():
            outputs.append(str(db.parent))
            found[kind] |= set(hashes(x))
            if kind == "revise_incorporation" and x.get("protocol") != version:
                problems.append({"output": str(db.parent), "setting": "protocol", "validated": version, "full_run": x.get("protocol")})
            for role in ("judge", "verifier", "entailment"):
                if role in x:
                    ref = want["entailment" if role == "entailment" else "judge"]
                    for f in sorted((set(ref) | set(x[role])) - NOT_COMPARED):
                        if ref.get(f) != x[role].get(f):
                            problems.append({"output": str(db.parent), "role": role, "setting": f, "validated": ref.get(f),
                                             "full_run": x[role].get(f)})
    if not outputs:
        raise SystemExit(f"no measure outputs (run.sqlite3) under {[str(r) for r in a.runs]}")
    everything = set().union(*found.values())
    for kind in IDENTITIES:
        if not found[kind]:
            problems.append({"missing_measure": kind})
    if all(found.values()):
        problems += [{"prompt_or_schema_not_the_validated_one": x} for h, x in {**texts, **schemas}.items() if h not in everything]
    out = {"identical": not problems, "judge": judge["judge"], "model": judge["model"], "outputs_checked": len(outputs),
           "prompts_and_schemas_compared": len(texts) + len(schemas), "differences": problems}
    write_atomic(a.output, dumps(out, indent=1))
    print(json.dumps({**out, "differences": problems[:20]}, indent=1))
    return 0 if not problems else 1


def cmd_reference_check(a):
    """The reference judge, replayed through this tool, must give the verdicts its own package run gave."""
    judge = json.loads(a.judge.read_text(encoding="utf-8"))
    key = json.loads(a.key.read_text(encoding="utf-8"))["items"]
    checked, differ = Counter(), []

    def same(iid, field, got, want):
        checked[field] += 1
        if got != want:
            differ.append({"item_id": iid, "field": field, "study": got, "package_run": want})
    for iid, r in judge["items"].items():
        k, v = key[iid]["judge"], r["values"]
        if r["type"] == "check":
            for f in ("justified", "substantive", "redundant"):
                same(iid, f, v[f], k[f])
        elif r["type"] == "doubt":
            same(iid, "doubt outcome", v["paper_outcome"], "not_a_doubt" if k["status"] == "NOT_A_DOUBT" else k["outcome"])
        else:
            same(iid, "relation", v["relation"], k["relation"])
            same(iid, "truth_prior", v["truth_prior"], k["verdict_old"])
            if k["relation"] == "contradict":
                same(iid, "truth_revised", v["truth_revised"], k["verdict_new"])
            inc = k.get("incorporation") or {}
            if "later_use" in v and inc.get("status") == "measured":
                want = {str(u["unit_id"]): "unclear" if u["status"] != "resolved" else {"both": "prior"}.get(u["version"], u["version"])
                        for u in inc["uses"] if u["status"] != "technical_missing"}
                same(iid, "later uses", {u: x for u, x in v["later_use"].items() if x not in ("none", UNRESOLVED)}, want)
    print(json.dumps({"compared": checked, "different": len(differ), "differences": differ}, indent=1))


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("inputs")
    for x in ("gold-run", "iq", "cov", "rq", "ri", "items", "key", "output"):
        p.add_argument("--" + x, type=Path, required=True)
    p.add_argument("--run-name", required=True)
    for name in ("run", "export"):
        p = sub.add_parser(name)
        p.add_argument("--inputs", type=Path, required=True)
        p.add_argument("--spec", type=Path, required=True, help="JSON: provider, model, settings, price")
        p.add_argument("--work", type=Path, required=True, help="local folder")
        p.add_argument("--drive", type=Path, required=True, help="the judge's folder on Drive")
        if name == "run":
            p.add_argument("--parallel", type=int, default=8, help="items at the same time")
            p.add_argument("--checkpoint-minutes", type=float, default=2)
            p.add_argument("--reuse-reference", action="store_true")
            p.add_argument("--stub", help=argparse.SUPPRESS)
        else:
            p.add_argument("--name", required=True)
            p.add_argument("--output", type=Path, required=True)
    p = sub.add_parser("check")
    for x in ("inputs", "spec", "output"):
        p.add_argument("--" + x, type=Path, required=True)
    p.add_argument("--stub", help=argparse.SUPPRESS)
    p = sub.add_parser("reference-check")
    p.add_argument("--judge", type=Path, required=True)
    p.add_argument("--key", type=Path, required=True)
    p = sub.add_parser("score")
    for x in ("items", "judges", "gold", "output"):
        p.add_argument("--" + x, type=Path, required=True)
    p.add_argument("--annotations", type=Path)
    p.add_argument("--inputs", type=Path, required=True, help="the frozen inputs (for the steps the pipeline does in code)")
    p.add_argument("--provisional-gold", type=Path, help="an AI-written reference in the judge format, used INSTEAD of "
                   "the human gold for a dry run; every output says so")
    p.add_argument("--resamples", type=int, default=2000)
    p.add_argument("--seed", type=int, default=20261226)
    p = sub.add_parser("verify-full-run")
    p.add_argument("--judge-file", type=Path, required=True, help="judges/<judge>.json of the validated judge")
    p.add_argument("--inputs", type=Path, required=True)
    p.add_argument("--runs", type=Path, nargs="+", required=True, help="folders that hold the full run's measure outputs")
    p.add_argument("--output", type=Path, required=True)
    a = ap.parse_args(argv)
    return {"inputs": cmd_inputs, "run": cmd_run, "export": cmd_export, "score": cmd_score, "check": cmd_check,
            "reference-check": cmd_reference_check, "verify-full-run": cmd_verify_full_run}[a.cmd](a) or 0


if __name__ == "__main__":
    sys.exit(main())
