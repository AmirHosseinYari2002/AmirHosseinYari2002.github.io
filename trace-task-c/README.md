# TRACE · Task C: quality validation of measures A–D

Annotators validate the LLM judges behind four reasoning-quality measures of the paper: **A** inspection adequacy,
**B** doubt responsiveness, **C** revision accuracy and **D** revision propagation (E uses no judge and is out of scope).
They read short excerpts of segmented traces, answer a fixed, staged sequence of questions, and the site exports their
answers with timing. Hosted at `https://<your-site>/trace-task-c/`; researcher page at `…/trace-task-c/admin.html`.

**This build runs on the real study items** (`items_version` `taskb-gold-41cc6055`, 228 items: 3 practice + 74 scored
in math, 3 + 70 in physics, 3 + 75 in chemistry), built from the **Task B gold data** (adjudicated gold segments and
labels): see [Real items from the Task B gold data](#real-items-from-the-task-b-gold-data). Annotators: `M1`, `M2`
(math), `P1`, `P2` (physics), `C1`, `C2` (chemistry) and `PILOT`, `PILOT2` (math, platform checks); their codes are in `private/access_codes.csv`
(git-ignored, never deployed).

| File | Purpose |
|---|---|
| `index.html`, `app.js`, `styles.css` | Annotator site: access code → instructions → practice with feedback → scored blocks → finish |
| `admin.html`, `admin.js`, `admin.css` | Researcher page: progress, completeness, blind adjudication, gold export |
| `core.js` | Shared logic (validation, item order, stage rules, export, adjudication); also runs in Node |
| `ui.js` | Shared DOM helpers (KaTeX, Markdown, hashing) |
| `config.js` | Backend URL, contact e-mail, data file paths |
| `data/items.json` | The study items (real Task B gold data) |
| `data/trajectories.json` | The AI reasoning of each question (the stretch the items use) and its final answer, shown on the question screen (`tools/build_trajectories.py`) |
| `data/assignments.json` | Annotators, domains, seeds and **salted hashes** of the access codes and admin code |
| `data/questions.json` | Wording of every question, option and notice (edit here, not in code) |
| `data/guidelines.md` | Short introduction + guidance for each step of each item type (placeholder) |
| `data/practice_key.json` | Expected answers and feedback of the practice items (the only answer file the site loads) |
| `lib/` | KaTeX 0.16 and the fonts, bundled: the site makes no external request except to the backend |
| `backend/Code.gs`, `backend/Assignments.gs` | Google Apps Script backend (Google Sheet), as for Task A/B |
| `tools/make_assignments.py` | Writes `assignments.json` and `Assignments.gs` from a list of annotators |
| `tools/validate.js` | Checks `items.json` (and exports) before deploying |
| `tools/taskC_measures.ipynb` | Colab: runs the four measures on the Task B gold data and builds `items.json` |
| `tools/taskb_gold_run.py`, `tools/taskc_export_measures.py`, `tools/build_items.py` | The notebook's steps (embedded in it) |
| `tools/taskC_judge_study.ipynb` | Colab: the paper's five LLM judges answer the scored items; every answer is saved to Drive; ranks them against the human gold |
| `tools/taskc_judge_study.py` | Its tool: `inputs` (freeze), `check`, `run`, `export`, `reference-check`, `score`, `verify-full-run` (embedded in the notebook) |
| `tools/taskc_anatomy.py` | The package's command line, with independent judge requests sent in parallel (same requests and records) |
| `tests/` | `fixtures/` (small test-only items, practice key and assignments), `core.test.js` (Node), `e2e.js` (Playwright): the acceptance checklist; `build_items_test.py`, `judge_score_test.py` |

## Test mode and saved data

* `index.html?scored=1` is a **test mode** for the researcher: the practice items are answered without feedback as one
  scored block, followed by the study blocks. Test-mode answers are stored apart from the study (session `scored-test`,
  export `<ID>.scored-test.json`), and the admin page has a *Test mode* switch to view them. Use the `PILOT` code.
* Every answer is saved to the Google Sheet behind the backend (sheets *Sessions*, *Responses*, *Events*, *Exports*,
  *Adjudications*). With a Drive folder set on the admin page, every block-end and final export is also written to
  `<folder>/annotations/<ID>.json` and *Save gold to Drive* writes `<folder>/gold/<domain>.json`: these JSON files are
  the input for the analyses.
* With `apiUrl` empty in `config.js` the site runs in **local-only mode** (answers stay in the browser and are
  downloaded by hand); the study uses the backend.

## What the annotator sees

1. **Access code** (no account, no e-mail). The code maps to an annotator ID and a domain.
2. **A short introduction** (the part of `guidelines.md` before the first step section), then a consent tick
   (“without any AI assistant”). There is no long guideline up front: **the guidance of each step opens by itself the
   first time the annotator reaches that step** (e.g. *Doubt item · Step 2*), in a dialog closed with *Got it* or Esc.
   It opens once per step for each annotator (recorded in the session state, logged as `guide_shown`). Afterwards the
   **Guidance** button above the questions shows the current step again (`guide_reopened`), and **Guidelines** in the
   top bar opens a side panel with the current step first, then the introduction and every step.
   **Question screen**: before the first item of each question (problem), the annotator reads the question and the
   part of the AI model's reasoning that the items use, with gap markers for the rest, and its final answer (`data/trajectories.json`, one per question), told that it is AI-generated,
   that we want to examine it, and that it and its final answer may be correct or incorrect. No reference answer is
   shown anywhere. The annotator ticks “I have read the question and the AI’s reasoning, and both are clear to me”
   (Continue stays disabled until then); an optional box takes anything unclear. Each acknowledgement (`problem_id`,
   time, seconds on the screen, note) is in the export's `problems` list, in the *Events* sheet (`problem_ack`) and in
   the session state. Note: having read the whole reasoning, the annotator knows what comes after each item's anchor
   (the staged reveal inside an item is kept, but it no longer hides the later reasoning from them).
3. **Practice**: the domain's practice items in the order doubt, check, revision. After each, the annotator's answers
   are shown next to the practice key with the feedback text. Practice answers are stored with `practice: true`.
4. **Scored items**, block by block: blocks with doubt/check items first, then revision-only blocks, each group in
   block-number order; inside a block a shuffle seeded by the annotator's `seed` (so a resumed session keeps its order).
   A screen introduces the scored items after practice, and a mandatory screen introduces the revision task before the
   first revision item.
5. A **break screen** after every block (items done, items left), then the **finish** screen, which
   writes the export and confirms it was saved.

Item screen: header (annotator, domain, block and item counter, Guidelines, Flag); the problem (KaTeX renders
`$…$`, `\(…\)`, `$$…$$` and `\[…\]` as typeset formulas; plain text is shown as it is); the trace as numbered segments (“Segment 4”) with greyed context, the anchor in
amber, the target / doubted content in blue, earlier checks in violet, the selected response in green, with a legend;
the questions of the current step on the right. Earlier context longer than `context_collapse_chars` is collapsed
behind *Show earlier reasoning* (logged as `opened_earlier_context`). Number keys choose options of the active question,
Enter moves to the next step. Every item has a comment box and the flag “Something is wrong with this item”.

**Staged reveal is strict.** The page is rebuilt from the saved state on every change and contains only the text of the
steps reached so far: in a doubt item the following reasoning is not in the page at step 1; in a check item the target
and the check episode are shown together from step 1, and the annotator looks in the reasoning before the check for the
reason to check (a change from Section 6.3 of the specification, which hid the episode at step 1; for a target
`["approach"]` the episode still appears at step 2); in a revision item step 3 shows the scratch notes (and a gold answer only if the data has one: the study data has
none; no time limit is shown). Answers of completed steps are
locked. Answering *no* to `is_doubt`, `is_check` or `is_revision` ends the item; fields that were not asked are `null`.
Step 4 of a revision item appears whenever the item has a propagation block.

Annotators never see a timer or their work time. Time is still recorded, counting only while the tab is visible
and not while the step guidance or the Guidelines panel is open
(`seconds`, `stage_seconds`, `truth_seconds`; `truth_capped` = the truth step took longer than `truth_cap_seconds`,
which nobody is told), and shown on the admin page. Answers are
saved after every click (browser, then server); closing the browser and signing in again resumes at the same item and
step. **Reopen previous item** restarts the item just finished at step 1 with its answers filled in, and records
`reopened: true`. **Download my answers** is always in the top bar.

Never shown: the model, the trace code, whether the trace was correct, any judge verdict, other annotators' answers.
`items.json` must not contain them: the site refuses an items file with keys such as `model`, `judge`, `verdict`,
`substantive`, `truth_prior` (list `FORBIDDEN` in `core.js`) and ignores any other unknown field. Note that the gold
answer is in `items.json` itself (the site only shows it at step 3); a determined annotator could open the file.

## Real items from the Task B gold data

The items are the quality judges' own inputs, on the **adjudicated human gold data of Task B** (42 windows, 1,314 gold
segments, 84 of them REVISE; labels agreed or adjudicated). `tools/taskC_measures.ipynb` (Colab; reads and writes the
project folder on Drive, `Reasoning Behavior/`):

1. for each Task B run on the gold segments (per creator model: `TaskB/judge_study/labels/g3.8-flash/<MODEL>/run.tar.gz`
   for the first 36 windows and `…/g3.8-flash/append-2026-12-15/<MODEL>/run.tar.gz` for the 6 appended windows), copies
   the run and replaces the labels inside its windows by the **gold labels** (`taskb_gold_run.py`; the package reseals
   the stage). The notebook checks that every window of `traces.js` is in exactly one run;
2. runs reasoning-anatomy **v1.8.14** `inspect-quality`, `inspect-coverage`, `revise-quality` and `revise-incorporation`
   on it (checkpointed to Drive; set `JUDGE_MODEL`/`JUDGE_SETTINGS` to the paper's quality judge). v1.8.14 sends
   these requests one at a time (more than a day for the ~6,000 requests); `taskc_anatomy.py` runs the package's own
   stage code on shards of the independent jobs through one judge client (at most 8 requests in flight), so every
   prompt, request file and record is the package's own. A sequential and a parallel run gave identical reports, also
   after an interrupt and resume. Three Task B runs are measured at a time (`RUNS_AT_ONCE`);
3. exports the outputs to `TaskC/measures/<MODEL>[@<group>].json` (**private**: verdicts; `taskc_export_measures.py`);
4. builds the items (`build_items.py`): `TaskC/site/items.json` and the private `TaskC/private/key.json`.

Every doubt candidate, check and revision whose anchor is in a study window is a candidate item (checks whose target
the judge could not settle and revisions without a prior or revised claim are listed in the key as excluded).

**Sample (stratified).** Per domain: one practice item of each type from a different window (block 0), then
**27 doubt and 27 check items** sampled evenly over the domain's 14 windows, and **every revision** (revisions with a
propagation block first): 81 doubt + 81 check + all revisions (about 43–81) ≈ 205–245 scored items, about 6 h per
annotator and about 36 person-hours for six annotators. Doubt and check items are mixed in blocks of 12, revision items
follow in their own blocks. The items left out of the sample are listed in the private key. The sample is set by
`MAX_PER_TYPE = "doubt=27,check=27"` in the notebook (`--max-per-type` of `build_items.py`; empty = every item, about
440–480 items and 60 person-hours) and fixed by `ITEMS_SEED`.

Segments are numbered by their position in the whole trace; an item shows the 30 segments before its anchor, more when
its target or earlier checks lie further back; a doubt item shows the reasoning up to ~800 tokens after it (at least to
the judge's response). Problem text from the trace; no answer is included.

Then copy `TaskC/site/items.json` to `data/items.json`, write the practice key (your own expected answers for the
practice items listed in `TaskC/private/practice_key_template.json`) to `data/practice_key.json`, and make real
assignments (below).

## Judge study: which LLM judge agrees best with the annotators

`tools/taskC_judge_study.ipynb` (Colab) compares the paper's judges on the 219 scored items.

- **Same questions for everyone.** The items show what the reference judge extracted (a check's target, two claims, a
  question and its two values). These are frozen, and every judge answers the package's own prompts about them. The
  reference judge's saved answers are reused only where the prompt is identical (SHA-256).
- **Stored on Drive (private):** `TaskC/judge_study/<judge>/answers.jsonl.gz` (every raw answer), `TaskC/judges/<judge>.json`
  (one record per item, in the annotators' answer fields), `TaskC/judge_study/costs.csv`, `TaskC/reports/`.
- **Score:** Krippendorff's alpha with the adjudicated gold for each measure (A adequate; B response to the doubt; C
  outcome of the revision; D value used by each later segment), mean over the four, 95% bootstrap over windows with
  paired differences. An answer the judge could not give counts as a disagreement.
- **Same rules as the full run.** The labels compared are the ones the full run reports. The annotators' answers go through
  the steps the package does in code: a check is redundant only if the code found an earlier check, and a doubt is answered
  by a check or a revision according to the operation label of the responding segment. The answers as given are reported too.
- **Acceptance rule, fixed before any human gold:** *supported* = alpha at least 0.80, or at least 0.667 and not worse than
  a second human (margin 0.10); *tentative* = one of the two; otherwise *not supported*. Do not change it after seeing results.
- **Full-run check:** `verify-full-run` reads a finished run and compares judge, settings, prompts and answer schemas with
  the validated ones. The validation holds for the full run only when it says `identical: true`.
- **Same definitions for people and judges.** The guidance and question wording follow the codebook part of the judge prompts
  (a reason to check, a substantive check, a use of the revised question, a doubt settled by its own check). Change one only
  together with the other.
- **Protocol version 5 of revision propagation:** `tools/incorporation_v5.py <package folder>` changes the package in place: no work
  note before the answer (it caused provider refusals), and correctly rounded numbers count as the value. Run it on the package of
  the judge validation **and** of the full run. The tool refuses to mix versions, and `verify-full-run` compares them.
- **Protocol version 16 of inspection quality (prepared, not yet part of the notebook):** `tools/inspect_quality_v16.py <package folder>`
  accepts a check's verdict quoted from any shown segment after the check. Version 15 looked only in the check and in the segments the
  judge listed as its procedure, so correctly quoted conclusions became missing answers. No prompt changes. Like version 5 above, it
  must be applied to the package of the judge validation **and** of the full run.
- **Dry run:** `--provisional-gold <file>` scores against an AI-written reference and marks every output as such. A file with
  `"codebook": "pipeline"` was answered with the judges' own definitions; its labels are used as they are. It tests the
  analysis. It is not human agreement and must not be reported as such.
- **Limit:** the items come from the reference judge's own extraction, which may favour it. Report this with the results.

## Replacing the data

* **items.json** — copy the real file to `data/items.json` (format: Section 8.1 of the build specification). Check it:

  ```bash
  node trace-task-c/tools/validate.js trace-task-c/data/items.json
  ```

  It prints the counts and the block order per domain or a readable error
  naming the item and the missing field; the site shows the same errors. Change `items_version` whenever the content
  changes: exports carry it and the SHA-256 of the file as loaded.
* **assignments.json** — never write access codes in plain text. Run

  ```bash
  python3 trace-task-c/tools/make_assignments.py --annotator M1:math --annotator M2:math --annotator P1:physics --annotator P2:physics --annotator C1:chemistry --annotator C2:chemistry
  ```

  It writes `data/assignments.json` and `backend/Assignments.gs` (salted SHA-256 hashes only) and prints the plain codes,
  also saved to `private/access_codes.csv` (git-ignored). `ID:DOMAIN:SEED:CODE` fixes a seed or a code. Paste
  `Assignments.gs` into the Apps Script project and deploy a new version. Codes are random 12-character strings
  (admin: 20); do not shorten them, the hashes are public.
* **guidelines.md** — replace `data/guidelines.md`. Everything before the first step heading is the introduction; each
  step starts with a heading `## <type> <step> · <title>`, e.g. `## doubt 2 · How is the doubt answered?` (types `doubt`,
  `check`, `revision`; steps as in the questions: doubt 1–3, check 1–3, revision 1–4). A step without a section simply
  has no guidance dialog. Headings, paragraphs, lists, block quotes, bold/italic, `code`, links and `$…$` mathematics
  are rendered.
* **practice key** — `data/practice_key.json`, keyed by the practice items' `item_id` (all domains in one file): the
  expected value of each answer field, plus `feedback`.
* **Question wording** — `data/questions.json`.

Never deploy `private/key.csv` (item → trace code, model, correctness, sampling probability, judge verdicts) or the
sampling manifest; `.gitignore` excludes `private/`, `key.csv` and `sampling_manifest*`.

## Deploying

1. **Backend** (as for Task A/B). Create a Google Sheet → Extensions → Apps Script. Paste `backend/Code.gs` as `Code.gs`
   and `backend/Assignments.gs` as `Assignments.gs`. Run `setup` once (accept the Sheets and Drive permissions).
   Deploy → New deployment → Web app, Execute as **Me**, access **Anyone**. Put the `/exec` URL in `config.js` (`apiUrl`).
   After any change to either file: Deploy → Manage deployments → Edit → Version: **New version** → Deploy.
2. **Site**: commit and push; GitHub Pages serves `trace-task-c/` (the README, `backend/`, `tools/`, `tests/` and
   `private/` are excluded in `_config.yml`).
3. Optional: on the admin page, *Study files → Exports on Google Drive*, paste a folder link. Exports are then also written
   as files on Drive (below).

Sheets: `Sessions` (one row per annotator and session: progress state), `Responses` (one row per annotator, session and
item: the latest response), `Events` (append-only: open, step, complete, reopen, show earlier reasoning, export, finish),
`Exports`, `Adjudications` (append-only; the latest decision per item and question counts).

## Exports

**Annotation export** (Section 8.3): `annotations/<annotator_id>.json`, written to durable storage at the end of every
block and at the end of the session (Google Sheet always; Drive folder `annotations/` when set; test mode:
`<annotator_id>.scored-test.json`). Get it from

* the admin page, *Progress → Download* (built from the Sheet at that moment), or the Drive folder;
* the annotator's *Download my answers* button (fallback; in local-only mode the finish screen downloads it).

`answers` holds every field of the item type, `null` for questions not shown; `target_segments` and `response_segments` hold exactly
one idx (`[3]`), because the judge names one segment; `dependent_segments` may hold several; `use_value` maps idx strings to `revised` / `prior` / `unclear`. The platform
does not derive verified/weak checks or revision outcomes; the analysis does.

```bash
node trace-task-c/tools/validate.js trace-task-c/data/items.json annotations/M1.json annotations/M2.json
```

## Admin page

Enter the admin code; *Load from server* (or *Load export files…*); choose *Study* or *Test mode*.

* **Progress**: per annotator, practice and scored items done by type, time worked, median time per item type, flags and
  reopened items, last activity, projected time left and finishing time (own medians after 3 items of a type, otherwise
  the planned 3 / 3 / 5 min + 2.5 min per propagation step), and the export.
* **Completeness**: items not completed by both annotators of a domain.
* **Adjudication** (per domain, once both annotators completed every scored item): for each item and each question on
  which the answers differ, the item with every step revealed, the two answers as **Answer X** and **Answer Y** in a random
  order per item (no annotator IDs), and the final answer: X, Y or another option, with a note. Segment selections are
  shown as X / Y marks and edited on the trace. Questions on which they agree are final and not shown. A decision on a
  parent question (e.g. `is_doubt = no`) makes its dependent questions `null`. Decisions are kept in the browser and the
  `Adjudications` sheet.
* **Gold export**: `gold/<domain>.json` — per item the final `answers`, a `source` per question (`agreed` or
  `adjudicated`) and the adjudicator's `notes`. Enabled when no question is open (a draft can be downloaded earlier);
  *Save gold to Drive* writes it to `gold/` in the Drive folder.
* **Study files**: counts per domain, block order and warnings (block sizes, mixed blocks).

## Tests

```bash
node trace-task-c/tests/core.test.js     # validation, block order for 84 items, stage rules, adjudication and gold
node trace-task-c/tests/e2e.js           # acceptance checklist in headless Chromium (needs playwright)
python3 trace-task-c/tests/build_items_test.py   # items from a synthetic measures file
python3 trace-task-c/tests/judge_score_test.py   # rules of the judge study: labels, acceptance rule (needs numpy)
```

The tests use `tests/fixtures/` (three small items in domain `math`; annotators `T1`/`T2`, codes `test1`/`test2`, admin
`test-admin`; the e2e server points `config.js` there and never calls the backend), so they pass whatever `data/items.json` holds.

`e2e.js` runs T1 through the practice (staged reveal, feedback = practice key, export valid), T2 in test mode
(reload mid-item resumes locked, “no” ends items with nulls), both annotators' exports through the blind adjudication
to a gold file with correct sources, and checks that no data file names a model or carries a verdict and that no
request leaves the site.

## Open points (Section 14 of the specification)

The site only displays what `items.json` contains. Points that were open before the real items: how
doubts are detected and how far after a doubt the response is searched (length of `context_after`); whether
`earlier_checks` lists every earlier check of the target (it must not be filled only when the judge said “redundant”);
scoring of non-contradicting claim pairs in C; the definition of a risky step (offered as `risky_step`; it also covers postponed checks and important results); and a timing
pilot (about ten items per type; the admin page's medians per type show it).
