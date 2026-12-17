# TRACE · Task A: annotation platform (window design)

The annotator site for **Part A → Part B** of `taskA_human_validation.ipynb`. Annotators segment short
**windows** (about 2,600 characters) of model reasoning from scratch, in their own random order, and the
researcher page exports one file per annotator in exactly the format Part B reads.

| File | Purpose |
|---|---|
| `index.html`, `app.js`, `styles.css` | Annotator site: email sign-in → guidelines → warm-up (2 passages with feedback) → study windows |
| `adjudicate.html` | Adjudicator page: blind decisions on the disputed boundaries (see *Adjudication* below) |
| `admin.html` | Researcher page: add annotators and their slot, progress, workload & cost estimate, reopen a window, export `A1.json`, `A2.json`, … |
| `data/items.json`, `data/assignments.json` | Copied from `TaskA/platform/` (written by Part A); `assignments.json` gives both annotators A1's order (see below). Nothing that un-blinds an item is here |
| `config.js` | Backend URL, contact email, dry-run banner |
| `backend/Code.gs` | Google Apps Script backend (Google Sheet: Annotators, Windows, Events, Corrections) |

## What the annotator sees

* The problem (sidebar), the preceding text **greyed out** (context only) and the window to segment.
* A CUT can be placed before any **unit**: a word or a punctuation mark (`\w+|[^\w\s]`, the notebook's
  `UNIT_RE`). The positions come from `unit_starts` in `items.json`, so every CUT is already snapped.
* Windows open **one at a time, in the order of `assignments.json` for the annotator's slot**.
  A submitted window is locked and the next one opens.
* **No practice windows.** The warm-up (two short passages checked against a reference) is the only
  practice. Part A still writes `N_PRACTICE` practice items; the site skips every item with
  `"practice": true` and Part B never reads them, so the notebook needs no change.
* No model, outcome, answer, judge CUTs or active time are ever shown. Item IDs are the random IDs from Part A.

## The study sample (two stages)

`data/` holds the **frozen stage-1 sample**: Part A of the notebook with `EXPECTED_MODELS = 5`
(GEM, GPT, NEM, PHI, QWN): 30 study windows, one per model × domain × outcome, on 30 distinct problems.
Annotation runs on these windows; they never change.

**Adding DeepSeek later (stage 2).** Run sections 0 and A1 and then cell **A5** of the notebook with
`APPEND_MODEL` = DeepSeek's code. A5 verifies the frozen files, draws DeepSeek's 6 windows by a rule fixed in
advance (one per domain × outcome, problems not yet used, positions 2/2/2, seed `"20261115-append-<code>"`),
and appends them to `items.json`, `key.csv` and to the end of each annotator's order. Then copy
`TaskA/platform/items.json` and `assignments.json` here. Nothing else changes:

* `config.js` has a fixed `datasetId` (`taskA-study-1`), so every saved annotation stays attached when windows
  are added. Never change it during the study.
* Annotators who already finished see the new windows open at the end of their list; the researcher page and
  exports count them automatically.

Never copy anything from `TaskA/private/`.

**Stage 2 done (2026-11-19):** DeepSeek-R1-Distill-Qwen-32B (`DSR`) was appended with A5: 6 windows (W418, W779,
W355, W883, W316, W176), one per domain × outcome, on problems not used before, at the end of every annotator's
order. The study now has 36 windows per annotator; the first 30 and their order are unchanged.

**One shared window order (2026-11-21):** both annotators now see the windows in the same order, A1's order (A2 used
its own random order before). This lets inter-annotator agreement grow window by window as both progress.
`data/assignments.json` therefore differs from `TaskA/platform/assignments.json` as Part A wrote it: `A2` = `A1`
(same 39 items, practice first). Saved annotations are unaffected (they are stored per item); a window A2 already
submitted stays submitted, and A2 continues with the first window of the shared order that is not submitted yet.
Report this deviation from the per-annotator random order with the study design.

**Six more windows (2026-12-15):** W375, W371, W628, W482, W530, W102 (one per model, two per domain, on problems not
used before) were appended at the end of the shared order. **The study has 42 windows per annotator from then on**, and
every figure on the researcher page (inter-annotator agreement, corrections, adjudication totals, the gold file and
human–LLM agreement) covers all 42. The first 36 windows, their order and every saved annotation are unchanged.
`TaskA/private/key.csv` lists all 42 windows (the 6 with stage `append-2026-12-15`; never copied here).

## Backend

1. Open the Google Sheet behind the web app → Extensions → Apps Script. Replace the code with `backend/Code.gs`.
   (Needed for researcher corrections and adjudication; until then those sections are read-only or unavailable.)
2. Deploy → Manage deployments → Edit (pencil) → Version: **New version** → Deploy. The URL stays the same.
   (First-time setup: run `setup` once to print the admin key, then Deploy → New deployment → Web app,
   Execute as **Me**, access **Anyone**, and put the `/exec` URL in `config.js`.)
3. The sheets migrate themselves on the next request: `Windows` and `Events` are created and a `slot` column is
   added to `Annotators`. Existing rows are kept; the old `Annotations`/`Log` sheets are no longer used.

## Researcher page

* **Annotators:** add each annotator's email and **slot** (`A1`, `A2`, … = the keys of `assignments.json`).
  The slot fixes their window order and the name of their export file. One active annotator per slot.
* **Progress:** % done with a progress bar, warm-up, windows submitted, flags, active time, median minutes
  per window, last activity, estimated time remaining and cost so far. Per-window details and **Reopen**.
* **Workload & cost estimate:** words to segment and to read per window, estimated time per annotator and
  total cost from editable assumptions (speeds, overhead, onboarding, buffer, hourly rate); it can switch to
  the annotators' observed speed once windows are submitted.
* **Export for Part B:** *Download A1.json*, *A2.json*:
  `[{"item_id": "W123", "cuts": [412, 980], "flags": [{"offset": 980, "note": "…"}], "seconds": 431}, …]`
  (study windows only, submitted only, CUTs as character offsets in `window_text`). Save them in
  `TaskA/annotations/` and run Part B. The page warns when a file is incomplete.
* **Review & correct segmentations:** every annotator's submitted segmentation of a window side by side (shared
  order, markers coloured by whether the other annotator cut within 3 units). **Correct** opens a researcher
  correction of a submitted window (click a word to add or remove a CUT before it, undo, note). Saving appends a row
  to the **Corrections** sheet: corrected CUTs, a copy of the annotator's submitted CUTs and version, who, when and
  why. The annotator's record (`Windows`), their history (`Events`) and their own view are never changed; every
  correction and every *Revert to original* is kept (append-only), and the full history can be downloaded. If an
  annotator re-submits a window after it was corrected (after *Reopen*), the old correction is flagged out of date
  and no longer applied.
  * The live agreement uses the **corrected data** by default (a correction where one exists, otherwise the
    submission) and recomputes as soon as a correction is saved or reverted; *original submissions only* is an option.
  * The Part B export (`A1.json`, …) stays the annotators' original submissions. *Download A1.corrected.json* gives the
    corrected layer (same format plus `corrected` and `correction_revision`; keep it apart, e.g. in
    `TaskA/annotations_corrected/`, or use it as `A1.json` in a separate Part B run).
  * Report inter-annotator reliability on the original submissions; describe corrected data as researcher-adjudicated.
* **Adjudication:** resolves the boundaries on which the two annotators still disagree, by a blind adjudicator.
  * Add the adjudicator under *Annotators* with the role **Adjudicator** (no slot). They sign in on `adjudicate.html`
    and cannot annotate; annotators cannot open the adjudication.
  * **Prepare adjudication** freezes the set from the annotators' final segmentations (submissions with the researcher
    corrections): CUTs both made are fixed; every position cut by only one of them becomes a disputed position under a
    random id (sheet `AdjItems`). The adjudicator never sees who made a CUT, nor anything from the LLM judges.
  * For each disputed position the adjudicator chooses *Cut*, *No cut* or *Ambiguous* with a reason (and an optional
    note). Decisions are appended to the `Adjudications` sheet; the latest per position counts. A window can be
    prepared again only until the first decision on it is saved.
  * Windows submitted after an earlier preparation (e.g. the 6 windows appended on 2026-12-15) are added by clicking
    **Prepare adjudication** again: it takes only the windows that are not in the set yet (both annotators must have submitted them; the others can be prepared later) and stores them as
    a new snapshot. A window belongs to the latest snapshot holding it; a window whose snapshot has a decision is never
    prepared again, so windows that are already adjudicated and their decisions stay exactly as they are. The adjudicator
    sees the new windows at the end of the list, and the agreed/disputed totals cover all 42 windows. Needs the updated `backend/Code.gs` (Deploy → Manage deployments → Edit →
    New version); the existing sheets are read as they are.
  * The researcher page shows progress per adjudicator and, with two adjudicators, their agreement (percentage and
    Cohen's κ, cut vs not cut). **Download gold segmentation** gives `gold.json` (every study window,
    42) in the Part B format: the fixed CUTs
    plus the positions decided *Cut* (ambiguous: no CUT by default, or CUT); **Download adjudication log** gives every
    decision. Annotators' records and corrections are never changed.
* *Download every record* gives an archive of the dataset (drafts, timestamps, window SHA-1s that
  match `key.csv`'s `window_sha1`).
* **Agreement (live):** inter-annotator and human–LLM agreement, recomputed from the submitted windows on every
  load or refresh (optionally every 2 minutes). `metrics.js` is a line-by-line port of Part B of the notebook
  (segeval Boundary Similarity with n_t = 3, κ_B, π_B, α, F1 exact / within 3 units, Pk, WindowDiff, bootstrap CIs,
  chance floor, preregistered verdicts, judge non-inferiority J1 and per-model check J2, Alternative Annotator Test,
  strata, model-ranking Spearman ρ); it reproduces the notebook's values to floating-point precision, except that
  bootstrap CIs and the chance floor use a different random-number generator (third-decimal differences).
  Report the numbers Part B prints.
  **Human–LLM agreement is computed only against the adjudicated gold**, never against the annotators or their
  average: each judge is scored on the windows whose disputed positions the selected adjudicator has all decided (the
  gold is built exactly like `gold.json`, same ambiguous rule), with κ_B, π_B, α, B, F1, precision/recall within 3
  units, Pk, WindowDiff, edit breakdown, B by model and the model-ranking ρ against the gold. Judges are ranked by κ_B
  vs gold, with a paired-bootstrap CI of the gap to the best judge. Each annotator against the same gold is shown
  for reference only (the gold contains every CUT both annotators made). To load the judges, use `TaskA/private/key.csv` and
  `TaskA/judges/*.jsonl` with the file picker: they are read and kept only in that browser (checked against the
  window SHA-1s), never uploaded and never part of this site.

Active time counts only while a window is open in the foreground and the annotator was active in the last minute.
