# TRACE · Task B: action labels on the adjudicated human (gold) segments

Annotators label the segments of the **42 Task A study windows** (36, plus 6 appended on 2026-12-15) as segmented by the **adjudicated human gold
segmentation** of Task A (`TaskA/gold/`: two annotators' independent segmentations, agreed corrections, and a blind
adjudication of the 254 disputed positions; 1,030 CUTs). Every segment gets exactly one action: CONSTRUCT, INSPECT,
REVISE, REDIRECT or NONACTION. **1,314 segments** in total: 1,066 in the first 36 windows and 248 in the 6 windows
appended on 2026-12-15 (W375, W371, W628, W482, W530, W102; Windows 37–42 on the site). The first 36 windows and their
segments are unchanged, so all earlier labels, corrections and adjudication decisions stay valid; annotators who
finished see 6 new windows to label. Hosted at `https://<your-site>/trace-task-b/`.

Until 2026-12-01 the segments were Gemini 3.8 Flash's (947 segments). Labels do not transfer between segmentations;
see *Changing the segmentation* below.

| File | Purpose |
|---|---|
| `index.html`, `app.js`, `styles.css` | Annotator site: email sign-in → handbook → practice → 42 windows, one at a time |
| `admin.html` | Researcher page: progress of every annotator (with cost so far / remaining), access to Task B, workload & cost estimate, reopen a window, export |
| `traces.js` | The windows and their human gold segment boundaries (generated; no model, outcome or labels) |
| `config.js` | Backend URL and contact email |
| `backend/Code.gs` | Google Apps Script backend (Google Sheet: Annotators, Annotations, Log), version 5 |
| `tools/build_segments.py` | Regenerates `traces.js` |
| `metrics.js` | Agreement statistics for the researcher page (α, κ, π, AC1, per-label agreement, window bootstrap, claims H / J1 / J2, alt-test, strata); runs in the browser and in Node |
| `notebooks/taskB_judge_study.ipynb` | Colab notebook: candidate judges label the gold segments through the package (`anatomy relabel --segments`), cost, `TaskB/judges/<judge>.json` |
| `analysis/task_b_agreement.py` | Offline agreement report (human–human, optionally one judge) |

## The data

`traces.js` is built from three files:

* `trace-task-a/data/items.json` (= `TaskA/platform/items.json`, frozen): the problem, the grey context before the
  window and the window text, for every window;
* `TaskA/gold/gold_units.json`: the gold CUTs per window as unit indices (`{"human_gold": {item_id: [...]}}`);
* `trace-task-a/data/assignments.json`: the shared window order (slot `A1`), as in Task A. Practice items are skipped.

A segment runs from one gold CUT to the next. The first segment starts at the window start, so it can continue an
operation that began in the grey context; the handbook tells annotators to label what that segment itself does.

```bash
python3 trace-task-b/tools/build_segments.py \
    trace-task-a/data/items.json gold/gold_units.json trace-task-a/data/assignments.json \
    trace-task-b/traces.js --judge human_gold
```

The built file was checked against all three gold files: every window's CUTs equal `gold.json`, every segment's span
and text equal `gold_segments.json`, and every window hash matches; window texts, context, problems and order are
unchanged.

## Changing the segmentation

Each saved row belongs to one annotator, one window **and one segmentation of it** (`seg_sha256`). Backend version 5
loads, saves, locks, reopens and reports progress per segmentation, and the browser keeps drafts per segmentation, so
after the segments change:

* work on the earlier segments stays in its own rows, untouched, and is never loaded into, mixed with or locking the
  new segments; every window starts fresh;
* the researcher page counts, shows and exports only rows on the current segments and says how many earlier rows are
  kept aside;
* judge files made on other segments are refused by the researcher page (a judge must label the same segments).

The site refuses to start (“Task B is being updated”) until the backend reports version 5, so the two can never be
mixed. **After changing `backend/Code.gs`, deploy a new version** (see *Backend*).

**Judges.** The earlier judge study labelled the Gemini 3.8 Flash segments; those results are archived (see the judge
notebook) and the judges label the gold segments through `anatomy relabel --segments` (v1.8.14).

## How annotators work

* Windows open **one at a time, in the shared order**; after a submit the next window opens automatically.
  A locked window cannot be opened by URL.
* Each window shows the problem, the **grey context** (read only, not labeled) and the numbered segments.
  The active segment is highlighted and shown in the labeling panel with the end of the previous segment.
* Keys: `1`–`5` label · `J`/`→` next · `K`/`←` previous · `N` next unresolved · `F` flag · `0` clear · `Ctrl/⌘+Z` undo · `G` guide.
  With auto-advance on (default), choosing a label moves to the next segment.
* **Flag** a segment with a reason (*label uncertain*, *segmentation issue*, *other*), optional plausible labels and a
  required note; the label can be kept as tentative or left empty for adjudication.
* A window can be submitted only when every segment has a label or an explained flag (also checked by the server).
  Submitted windows are locked until reopened from `admin.html`.
* Annotators never see word counts, time estimates, active time, the model or the outcome.

## Who can sign in

**Only the email addresses in `ANNOTATORS` at the top of `backend/Code.gs`** (case does not matter):

```js
const ANNOTATORS = [
  'ahyari2002@gmail.com',
  'aliyari1380@gmail.com'
];
```

Every sign-in, save and submit is checked against this list; any other email gets "not registered". To change who
takes part, edit the list (and `annotators` in `config.js`, which the researcher page shows) and deploy a new version.
**Block** on the researcher page keeps one of them out without deleting their data; **Allow** undoes it.

## Researcher page

Enter the **admin key** (printed by `setup`; also Project Settings → Script Properties → `ADMIN_KEY`) and press
**Load progress**.

* **Progress** (top of the page; until the key is accepted it says what to do): per annotator: % done, windows
  submitted, labels, flags, active time, median per window, last activity, estimated time and cost remaining (at the
  annotator's own pace once 3 windows are in), cost so far; "has not opened Task B yet" before the first window.
  Totals: windows submitted, cost so far, estimated cost remaining, projected total cost. Per-window details and
  **Reopen**. **Refresh now**, or refresh every minute.
* **Annotators:** the two emails, whether they can sign in, first sign-in, Block / Allow.
* **Workload & cost estimate** (works before you enter the admin key). Per window:
  words of window text ÷ reading speed + segments × seconds per label + problem and grey-context words ÷ context
  reading speed + overhead. Plus onboarding (handbook + practice) and a buffer, times the hourly rate and the number
  of annotators. Defaults: 150 words/min, 6 s per label, 250 words/min context, 1 min overhead, 30 min onboarding,
  10 % buffer, 10 USD/h, 2 annotators → about 5 h 40 min and 56.68 USD per annotator, 113 USD for two. Every
  assumption is editable and remembered in the browser; a per-window table shows time and cost per window.
  Once windows are submitted, the observed pace appears and can replace the time per label.
* **Download all labels (JSON):** format `trace-task-b/v2`, current windows only (rows from the earlier full-trace
  version of Task B stay in the sheet but are not exported). Per annotator × window: `labels` (one per segment, in
  order; `null` = unlabeled), `flags` (`seg`, `reason`, `alts`, `note`), `dwell_ms` per segment, `active_ms`, status,
  and the text and segmentation hashes. Also includes `corrections` (the full correction history).
* **Review & correct labels:** both annotators' submitted labels per segment, side by side in the shared order, with
  their flags and notes, the previous segment, and the problem and grey context. Filter to disagreements, a type of
  disagreement (e.g. `CONSTRUCT ↔ INSPECT`, with counts) or corrected segments, for one window or all windows.
  **Correct** stores a researcher correction of one label as a new row in the append-only `Corrections` sheet (with the
  original label, the submission version it refers to, a note and who made it); **Revert** adds a row restoring the
  original. The annotator's submission, the Log and their own view never change. A correction made before the window
  was reopened and submitted again is shown as out of date and not applied. The judges' labels are not shown here.
  **Download corrected labels (JSON)** and **Save corrected labels to Drive** write the same file,
  `trace-task-b/human-labels/v1`, with the corrected labels only: per window `segment_ids`, `labels` per annotator
  (the submission with your corrections applied) and `agreed` (the label where both agree after correction, else
  `null`). **Save to Drive:** paste the Drive folder link once (e.g. `Reasoning Behavior/TaskB`); the backend writes
  `<folder>/human_labels/taskB_human_labels.json` (one file, overwritten; earlier versions stay in Drive's version
  history). With *update the Drive file after every correction* checked, each saved correction or revert updates it.
  The **Agreement** section has a *Data* switch: the corrected labels (default; the version used for the study) or the
  original submissions (outdated, for reference only).
* **Adjudication & gold labels:** a third person, the **adjudicator**, decides the final label of every segment where the
  two annotators' corrected labels differ.
  1. Type the adjudicator's email under *Adjudicators* and press **Save** (stored in Script Properties → `ADJUDICATORS`;
     the two Task B annotators are refused).
  2. Press **Prepare adjudication from the corrected labels**. The page sends, for every window both annotators
     submitted, the agreed labels and the disputed segments (with the two proposed labels, unattributed). The backend
     freezes this set in the `AdjItems` sheet. Pressing it again (backend version 9) adds a new round with the windows
     that are not in the set yet, e.g. the 6 appended windows once both annotators submitted them; a window whose round
     already has a decision is **frozen** and never sent again, so earlier decisions are kept. Windows of a round
     without any decision are replaced with the current corrected labels. Later corrections of frozen windows are
     reported but do not change the set.
  3. Send the adjudicator https://amirhosseinyari2002.github.io/trace-task-b/adjudicate.html. They sign in with that
     email and, per window, see the problem, the context, the agreed labels and the numbered disputed segments. For each
     dispute they choose one of the five labels (the two proposed ones are marked; any label is allowed), optionally with a
     reason and a note; a decision counts once a label is chosen. They never see who proposed which label, the annotators' flags or notes, or anything from the judges.
     Every decision is a new row in the append-only `Adjudications` sheet; the latest per segment counts.
  4. The section shows progress per adjudicator, how often they kept one of the annotators' labels, agreement between two
     adjudicators (% and Cohen's κ / Krippendorff's α) if you add a second one, the gold label distribution and, once
     judge files are loaded in **Agreement**, each judge against the gold labels (accuracy, macro-F1, κ, per-label F1).
  **Gold file:** *Download gold labels* or **Save gold labels to Drive** (`<folder>/human_labels/taskB_gold_labels.json`,
  overwritten, same folder as the human labels; with the checkbox on it is updated on every load / refresh when new
  decisions arrive). Format `trace-task-b/gold-labels/v1`: per window `segment_ids`, `gold` (the final label per segment),
  `source` (`agreed`, `adjudicated` or `pending`), `annotator_labels` (the corrected labels the set was built from) and
  `adjudications` (dispute id, segment, candidates, label, reason, note, time). Top level: `adjudicator`, `n_gold`,
  `n_agreed`, `n_adjudicated`, `n_pending`, `n_study_windows`, `complete` (all study windows prepared and decided). Use this file for all later analyses. *Download adjudication log*
  saves the frozen set and every decision, including changed ones.

## Backend

After changing `backend/Code.gs`: open the Task B Google Sheet → Extensions → Apps Script, replace all the code, save,
then Deploy → Manage deployments → Edit (pencil) → Version: **New version** → Deploy. The URL stays the same, so
`config.js` does not change. Existing data is kept; the Annotators sheet gets two extra columns on the next request. The `Corrections` sheet
(backend version 6) is created automatically the first time the researcher page loads. Backend version 7 writes the
human labels to Google Drive and needs the Drive permission: after pasting it, run `setup` once in the editor and accept
the Drive permission, then deploy a new version. The account that owns the script needs edit access to the folder.
Backend version 8 adds adjudication (the `AdjItems` and `Adjudications` sheets are created on first use); paste it and
deploy a new version, no `setup` run needed. Backend version 9 lets *Prepare adjudication* add windows in later
rounds (the adjudicator page shows the union; each decision is stored with its window's round); paste it and deploy a
new version, no `setup` run needed.

## Agreement on the researcher page (live)

The **Agreement** section is recomputed on every *Load progress* / refresh from the windows **both** annotators have
submitted, so it grows window by window. Unit: one segment; a segment flagged without a label is missing.

* **Inter-annotator:** Krippendorff's α (nominal, primary), Cohen's κ, Scott's π, Gwet's AC1, raw agreement, each
  with a 95% percentile bootstrap CI over **windows** (2,000 resamples, seed 20261115); per label: counts, positive
  specific agreement with CI, one-vs-rest κ; the confusion matrix. **Claim H:** α ≥ 0.80 and one-sided 95% lower bound
  ≥ 0.667 (thresholds in `metrics.js`, `PREREG`; fix them before looking at judge results).
* **Judges:** load `TaskB/judges/*.json` (from the notebook) and `TaskA/private/key.csv` under *Agreement → Judges*;
  they stay in the browser and are never uploaded. Per judge: α / κ / AC1 / raw agreement against each annotator
  (mean), Δ = judge α − annotator α with a paired window bootstrap (**J1**: one-sided 95% lower bound > −0.05),
  accuracy, macro-F1 and per-label F1 against the labels both annotators agree on, the Alternative Annotator Test
  (supporting evidence; little power with two annotators), **J2** (no creator model with an α gap below −0.10;
  needs key.csv), cost of the run. **VALIDATED** = H + J1 + J2; the best validated judge (highest α) is named.
* With key.csv: label shares per creator model (annotators vs each judge, Spearman ρ of the model ranking) and α per
  model, domain, outcome and window position.
* **Download all metrics (JSON)** saves everything shown.

`metrics.js` was checked against `krippendorff` and scikit-learn (α with missing values for 2 and 3 coders, κ,
macro-F1) to floating-point precision.

## The judge notebook (labels the gold segments exactly as the package)

`notebooks/taskB_judge_study.ipynb` (Colab; a copy is in `TaskB/notebooks/` on Drive) never segments or prompts a
model itself; it only runs **reasoning-anatomy v1.8.14** (`Reasoning Behavior/reasoning-anatomy-v1.8.14.zip`).

For each judge and creator model it runs `anatomy relabel --source-run TaskA/judge_study/g3.8-flash/<MODEL>
--segments gold_segments/<MODEL>.json --label-only-segments` (plus `--allow-unresolved-segments` when the run has
unresolved boundaries outside the windows):

* the run's own segmentation is replayed exactly; inside each study window its cuts are replaced by the gold cuts
  (v1.8.13, `IMPORTED_SEGMENTED`); outside the windows nothing changes and those segments are only context;
* the package's own `05_semantics` labels only the gold segments, with the prompt, earlier context (the whole trace,
  including the text before the window), referenced-setup context, COMMIT and answer-section rules, validation,
  retries and receipts of the real pipeline (about 1,320 requests per judge for the 42 windows);
* the package reports `imported_segments_check: passed` (outside the windows identical to the Task A run, inside
  exactly the gold cuts; gold boundaries inside a native token are moved to the nearest token boundary and counted),
  and the export maps onto the website's segments one-to-one (checked).

Section 3 moves the earlier results on the Gemini 3.8 Flash segments (judge files, runs, exports, `costs.csv`,
`excluded.json`, the review PDF and the old `platform/traces.js`) to `TaskB/archive/gemini38_segments/` and copies the
current (gold) `traces.js` from the site. Runs are checkpointed to Drive every 3 minutes and resume after a disconnect.
Outputs: `judge_study/gold_segments/`, `judge_study/labels/<judge>/<MODEL>/` (`export.json`, `run.tar.gz`,
`imported_check.json`), `judge_study/costs.csv`, `judges/<judge>.json` (format `trace-task-b-judge/v3`).

**GPT judges through OpenRouter.** The package's OpenAI judge (Responses API, strict JSON schema) only calls
`api.openai.com`. A cell in section 2 makes four small, idempotent edits to the installed package (accept OpenRouter
slugs such as `openai/gpt-6.2-sol`; an optional endpoint and extra request fields from `ANATOMY_OPENAI_RESPONSES_URL` /
`ANATOMY_OPENAI_EXTRA_BODY`). `run_judge` sets those two variables only for a judge with `"transport": "openrouter"`,
which sends the same request to `https://openrouter.ai/api/v1/responses`, pinned to OpenAI's own endpoint
(`provider.order = ["openai"]`, no fallbacks, `require_parameters`). Prompt, schema, protocol and validation are
unchanged; Gemini and Claude judges are unaffected. Needs the Colab secret `OPENROUTER_API_KEY`. The judge file records
the transport. Judge `gpt-6.2-sol`: reasoning effort low, no temperature, USD 2 / 10 per 1M tokens (cached input is
not deducted, so the notebook's cost is an upper bound).

**The 6 windows appended on 2026-12-15.** Gemini 3.8 Flash segmented them in Task A runs of their own
(`TaskA/judge_study/g3.8-flash/append-2026-12-15/<MODEL>/`, or `.../S1/<MODEL>/` before Task A's cell 6c). The notebook
labels them with the same command from those runs (`gold_segments/append-2026-12-15/<MODEL>.json`,
`labels/<judge>/append-2026-12-15/<MODEL>/`; costs.csv model code `<MODEL>@append-2026-12-15`). A judge that already
labeled the 36 windows only runs these 6 (one per creator model, 248 segments; about $1.70 for the five judges at the
36-window cost per segment), then `judges/<judge>.json` is rewritten with all 42 windows (the 36-window file is kept
in `judges/archive/36-windows/`). Section 3 replaces `TaskB/platform/traces.js` with the site's 42-window file after
checking the first 36 windows are identical (the old file goes to `TaskB/platform/archive/`). The key is
`TaskA/private/key.csv` (42 rows after Task A's cell 6c), or the 36-row key plus `key_S1.csv` before it.

## Judge review PDF (researcher only)

`analysis/judge_review_report.py` writes a Task A-style review of the judges' decisions: judges (settings, coverage, label
shares, requests, tokens, cost), agreement between judges (raw agreement, Cohen's κ, Krippendorff's α with window
bootstrap CIs, all-judge α / Fleiss κ, confusion matrices), agreement by stratum and label shares per creator model, then
one page per window with every segment and each judge's label (unanimous / majority / all-different marked).

```bash
python3 trace-task-b/analysis/judge_review_report.py trace-task-b/traces.js key.csv costs.csv review.html \
    judges/claude-haiku-5.5-think.json judges/g3.5-flash-lite.json judges/g3.8-flash.json
node trace-task-b/analysis/judge_review_pdf.js "$PWD/review.html" taskB_judge_review.pdf   # Playwright + Chromium
```

It shows the model, the outcome and the judges' labels: keep it away from annotators, and do not read the window
pages before your own annotation is submitted.

## Agreement

```bash
python3 trace-task-b/analysis/task_b_agreement.py \
    --traces trace-task-b/traces.js \
    --annotations task-b_labels_YYYY-MM-DD.json \
    --out task_b_results
```

Krippendorff's α, Fleiss' κ, pairwise Cohen's κ and % agreement (pooled and per window), label distribution per
annotator, all flags. When an LLM labels the same segments, pass `--ai-labels file.json`
(`{"W875": ["CONSTRUCT", ...], ...}`, one label per segment in order) to add AI vs each human, AI vs the human
majority with a confusion matrix, mean AI–human vs human–human κ with a bootstrap CI, and leave-one-out.
