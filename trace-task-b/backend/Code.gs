/**
 * TRACE · Task B — Google Apps Script backend (action labels for fixed segments).
 *
 * Setup (once):
 *   1. Create a new Google Sheet (e.g. "TRACE Task B"). Extensions → Apps Script. Paste this file as Code.gs.
 *   2. Run `setup` once from the editor (authorize when asked). It creates the sheets
 *      and prints the ADMIN KEY in the execution log (also stored in Script Properties).
 *   3. Deploy → New deployment → Web app. Execute as: Me. Who has access: Anyone.
 *      Copy the /exec URL into trace-task-b/config.js (apiUrl).
 *
 * Who can sign in: ONLY the email addresses in ANNOTATORS below (case does not matter). Every sign-in, save and
 * submit is checked against this list. To change who can take part, edit the list and deploy a new version.
 * The researcher page can still Block / Allow one of these annotators.
 *
 * Sheets:
 *   Annotators  — email, active (false = blocked), created_at (first sign-in); one row per annotator who signed in
 *   Annotations — latest state per (annotator, trace): labels, flags, status
 *   Log         — append-only history (every submit stores the full payload)
 *   Corrections — append-only researcher corrections of single labels in SUBMITTED windows (researcher page,
 *                 "Review & correct labels"). Every save or revert adds one row; the annotator's row in Annotations,
 *                 the Log and the annotator's own view are never changed. A correction refers to the submission
 *                 version it was made on (original_version); if the annotator re-submits, it no longer applies.
 *
 *   AdjItems    — the frozen adjudication set (researcher page, "Adjudication → Prepare"): one row per window with the
 *                 labels both annotators agree on (after the researcher's corrections) and the disputed segments, each
 *                 under a random id with the two proposed labels (no annotator names). The annotators' labels are kept
 *                 in labels_json for the record and are never sent to the adjudicator. Preparing again adds a new
 *                 snapshot with the windows not yet frozen (e.g. windows added to the study later); a window belongs to
 *                 the latest snapshot holding it, and a window whose snapshot has any decision is frozen: it is never
 *                 prepared again, so every decision refers to the set the adjudicator saw (version 9).
 *   Adjudications — append-only decisions of the adjudicator(s): the final label of a disputed segment, a reason and
 *                 an optional note. The latest row per (snapshot, adjudicator, dispute) is the current decision.
 *
 * Adjudicators (third annotators) sign in on adjudicate.html. Who may adjudicate is set on the researcher page and kept in
 * Script Properties (ADJUDICATORS); an address in ANNOTATORS can never adjudicate, and an adjudicator cannot annotate.
 *
 * Human labels on Google Drive (researcher page, "Save corrected labels to Drive"): the page builds the corrected labels
 * and this script writes them to <folder>/human_labels/taskB_human_labels.json (one file, overwritten; Drive keeps the
 * earlier versions under File → Version history). The folder is set once from the researcher page and kept in Script
 * Properties (DRIVE_FOLDER_ID). The gold labels (agreed + adjudicated, "Adjudication → Save gold labels to Drive") go
 * to <folder>/human_labels/taskB_gold_labels.json the same way. Writing to Drive needs the Drive permission: after pasting a new version of this file,
 * run `setup` once from the editor and accept the Drive permission, then deploy a new version.
 */

const LABELS = ['CONSTRUCT', 'INSPECT', 'REVISE', 'REDIRECT', 'NONACTION'];
const REASONS = ['label_uncertain', 'segmentation_issue', 'other'];
const SHEETS = {
  annotators: ['annotator_id', 'access_code', 'name', 'active', 'created_at'],
  annotations: ['annotator_id', 'trace_id', 'status', 'labels_json', 'flags_json', 'n_segments', 'n_labeled', 'n_flags', 'n_unresolved',
    'active_ms', 'dwell_json', 'text_sha256', 'seg_sha256', 'client_updated', 'server_updated', 'submitted_at', 'version', 'meta_json'],
  log: ['server_ts', 'annotator_id', 'trace_id', 'action', 'status', 'n_labeled', 'n_flags', 'payload_json'],
  corrections: ['server_ts', 'annotator_id', 'trace_id', 'seg_sha256', 'seg', 'revision', 'action', 'label', 'original_label',
    'original_version', 'original_submitted_at', 'note', 'corrected_by'],
  adjItems: ['snapshot_id', 'created_at', 'trace_id', 'seg_sha256', 'agreed_json', 'disputes_json', 'labels_json', 'source'],
  adjudications: ['server_ts', 'snapshot_id', 'trace_id', 'seg_sha256', 'dispute_id', 'seg', 'adjudicator_id', 'label', 'reason', 'note']
};
const VERSION = 9;
const HUMAN_LABELS_DIR = 'human_labels';
const HUMAN_LABELS_FILE = 'taskB_human_labels.json';
const GOLD_LABELS_FILE = 'taskB_gold_labels.json';
const DRIVE_FILES = { 'trace-task-b/human-labels/v1': HUMAN_LABELS_FILE, 'trace-task-b/gold-labels/v1': GOLD_LABELS_FILE };
const CELL_MAX = 49000; // Google Sheets limit is 50,000 characters per cell
// The only annotators who can sign in to Task B.
const ANNOTATORS = [
  'ahyari2002@gmail.com',
  'aliyari1380@gmail.com'
];
const ANNOTATOR_COLS = ['annotator_id', 'access_code', 'name', 'active', 'created_at', 'source', 'slot'];

function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(SHEETS).forEach(function (k) {
    const name = cap_(k);
    let sh = ss.getSheetByName(name);
    if (!sh) sh = ss.insertSheet(name);
    if (sh.getLastRow() === 0) { sh.appendRow(SHEETS[k]); sh.setFrozenRows(1); }
  });
  ensureAnnotatorCols_();
  const props = PropertiesService.getScriptProperties();
  let key = props.getProperty('ADMIN_KEY');
  if (!key) { key = Utilities.getUuid().replace(/-/g, ''); props.setProperty('ADMIN_KEY', key); }
  Logger.log('ADMIN KEY: ' + key);
  DriveApp.getRootFolder();   // asks for the Drive permission used by "Save corrected labels to Drive"
}

function folderId_(v) {
  const m = String(v || '').match(/[-\w]{25,}/);
  return m ? m[0] : '';
}
function driveTarget_() {
  const id = PropertiesService.getScriptProperties().getProperty('DRIVE_FOLDER_ID');
  if (!id) return null;
  const root = DriveApp.getFolderById(id);
  const it = root.getFoldersByName(HUMAN_LABELS_DIR);
  return { root: root, dir: it.hasNext() ? it.next() : null };
}

function cap_(k) { return k.charAt(0).toUpperCase() + k.slice(1); }
const LATE_SHEETS = ['corrections', 'adjItems', 'adjudications'];   // created on first use, no new `setup` run needed
function sheet_(k) { return SpreadsheetApp.getActiveSpreadsheet().getSheetByName(cap_(k)); }
function out_(obj) { return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON); }
function now_() { return new Date().toISOString(); }
function parse_(s, d) { try { return s ? JSON.parse(s) : d; } catch (e) { return d; } }

// Creates a sheet that an older deployment did not have (e.g. Corrections), so no new `setup` run is needed.
function ensureSheet_(k) {
  let sh = sheet_(k);
  if (!sh) { sh = SpreadsheetApp.getActiveSpreadsheet().insertSheet(cap_(k)); sh.appendRow(SHEETS[k]); sh.setFrozenRows(1); }
  return sh;
}

function rows_(k) {
  const sh = LATE_SHEETS.indexOf(k) >= 0 ? ensureSheet_(k) : sheet_(k);
  const v = sh.getDataRange().getValues();
  const head = v.shift();
  // Sheets may turn ISO timestamps into Date objects; read them back as ISO text.
  return v.map(function (r, i) { const o = { _row: i + 2 }; head.forEach(function (h, j) { o[h] = r[j] instanceof Date ? r[j].toISOString() : r[j]; }); return o; });
}

function doGet() { return out_({ ok: true, service: 'trace-task-b', version: VERSION }); }

function doPost(e) {
  let body;
  try { body = JSON.parse(e.postData.contents); } catch (err) { return out_({ ok: false, error: 'bad_json' }); }
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    ensureAnnotatorCols_();
    const a = body.action;
    if (a && a.indexOf('admin_') === 0) return out_(admin_(body));
    if (a && a.indexOf('adj_') === 0) return out_(adj_(body));
    const who = auth_(body.annotator_id);
    if (!who || who.error) return out_({ ok: false, error: who ? who.error : 'auth' });
    if (a === 'login') return out_({ ok: true, service: 'trace-task-b', version: VERSION, name: who.name, progress: progress_(who.annotator_id, body.segs), practiced: practiced_(who.annotator_id) });
    if (a === 'load') return out_(load_(who.annotator_id, body.trace_id, body.seg_sha256));
    if (a === 'save') return out_(save_(who.annotator_id, body, false));
    if (a === 'submit') return out_(save_(who.annotator_id, body, true));
    if (a === 'practice') { log_(who.annotator_id, 'practice', 'practice', 'done', body.hit || 0, 0, body); return out_({ ok: true }); }
    return out_({ ok: false, error: 'unknown_action' });
  } catch (err) {
    return out_({ ok: false, error: 'server', detail: String(err) });
  } finally {
    try { lock.releaseLock(); } catch (e2) {}
  }
}

function normEmail_(e) { return String(e || '').trim().toLowerCase(); }
function isEmail_(e) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 120; }

function isActive_(r) { return !(r.active === false || String(r.active).toLowerCase() === 'false'); }

// Older sheets have only the first five Annotators columns: add `source` and `slot`.
function ensureAnnotatorCols_() {
  const sh = sheet_('annotators');
  const head = sh.getRange(1, 1, 1, Math.max(1, sh.getLastColumn())).getValues()[0].map(String);
  ANNOTATOR_COLS.forEach(function (c) { if (head.indexOf(c) < 0) { head.push(c); sh.getRange(1, head.length).setValue(c); } });
}
function addAnnotator_(o) {
  const sh = sheet_('annotators');
  const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
  sh.appendRow(head.map(function (h) { return o[h] === undefined ? '' : o[h]; }));
}

function allowed_() { return ANNOTATORS.map(normEmail_); }

// Returns the annotator or {error: 'auth'}: the email must be in ANNOTATORS and not blocked on the researcher page.
// The first sign-in adds a row to the Annotators sheet (so the researcher page shows when they started).
function auth_(id) {
  id = normEmail_(id);
  if (!id || allowed_().indexOf(id) < 0) return { error: 'auth' };
  const r = rows_('annotators').filter(function (x) { return normEmail_(x.annotator_id) === id; })[0];
  if (r && !isActive_(r)) return { error: 'auth' };
  if (!r) addAnnotator_({ annotator_id: id, name: '', active: true, created_at: now_(), source: 'list' });
  return { annotator_id: id, name: r ? r.name : '' };
}

// A row belongs to one annotator, one window and one segmentation of it (seg_sha256). When the segments of a window
// change (e.g. Gemini 3.8 Flash -> adjudicated human gold), work on the earlier segments stays in its own rows,
// untouched, and is never loaded into, mixed with or locking the new segments.
function find_(id, traceId, seg) {
  seg = String(seg || '');
  return rows_('annotations').filter(function (x) { return x.annotator_id === id && x.trace_id === traceId && String(x.seg_sha256 || '') === seg; })[0];
}

function progress_(id, segs) {
  // segs: {trace_id: seg_sha256} of the windows the site shows now; rows on other segmentations are left out
  const p = {};
  rows_('annotations').forEach(function (x) {
    if (x.annotator_id === id && segs && segs[x.trace_id] === String(x.seg_sha256 || '')) p[x.trace_id] = { status: x.status, n_labeled: x.n_labeled, n_flags: x.n_flags, n_unresolved: x.n_unresolved, server_updated: x.server_updated, version: x.version };
  });
  return p;
}

function practiced_(id) {
  return rows_('log').some(function (x) { return x.annotator_id === id && x.action === 'practice'; });
}

function load_(id, traceId, seg) {
  const r = find_(id, traceId, seg);
  if (!r) return { ok: true, found: false };
  return { ok: true, found: true, status: r.status, labels: parse_(r.labels_json, []), flags: parse_(r.flags_json, []), dwell_ms: parse_(r.dwell_json, []),
    active_ms: Number(r.active_ms) || 0, client_updated: r.client_updated, version: Number(r.version) || 0 };
}

function clean_(body) {
  const n = Math.max(0, Math.min(5000, Number(body.n_segments) || 0));
  const labels = [];
  for (let i = 0; i < n; i++) { const l = (body.labels || [])[i]; labels.push(LABELS.indexOf(l) >= 0 ? l : null); }
  const seen = {};
  const flags = (body.flags || []).map(function (f) {
    return { seg: Number(f.seg), segment_id: Number(f.segment_id), reason: REASONS.indexOf(f.reason) >= 0 ? f.reason : 'other',
      alts: (f.alts || []).filter(function (x) { return LABELS.indexOf(x) >= 0; }), note: String(f.note || '').slice(0, 1500), created: String(f.created || '') };
  }).filter(function (f) { if (!(isFinite(f.seg) && f.seg >= 0 && f.seg < n && f.note) || seen[f.seg]) return false; seen[f.seg] = 1; return true; });
  const dwell = [];
  for (let j = 0; j < n; j++) dwell.push(Math.max(0, Math.round(Number((body.dwell_ms || [])[j]) || 0)));
  let unresolved = 0;
  for (let k = 0; k < n; k++) if (!labels[k] && !seen[k]) unresolved++;
  return { n: n, labels: labels, flags: flags, dwell: dwell, n_labeled: labels.filter(function (x) { return x; }).length, unresolved: unresolved };
}

function fit_(obj) { const s = JSON.stringify(obj); return s.length <= CELL_MAX ? s : ''; }

function save_(id, body, submit) {
  const traceId = String(body.trace_id || '');
  if (!traceId) return { ok: false, error: 'no_trace' };
  if (!body.seg_sha256) return { ok: false, error: 'no_segmentation' };
  const c = clean_(body);
  if (submit && (c.unresolved > 0 || c.n === 0)) return { ok: false, error: 'incomplete', n_unresolved: c.unresolved };
  const sh = sheet_('annotations');
  const r = find_(id, traceId, body.seg_sha256);
  if (r && r.status === 'submitted') return { ok: false, error: 'locked', status: 'submitted' };
  const version = (r ? Number(r.version) || 0 : 0) + 1;
  const status = submit ? 'submitted' : (r && r.status === 'reopened' ? 'reopened' : 'draft');
  let flagsJson = JSON.stringify(c.flags);
  if (flagsJson.length > CELL_MAX) { c.flags.forEach(function (f) { f.note = f.note.slice(0, 300); }); flagsJson = JSON.stringify(c.flags); }
  const row = [id, traceId, status, JSON.stringify(c.labels), flagsJson, c.n, c.n_labeled, c.flags.length, c.unresolved,
    Number(body.active_ms) || 0, fit_(c.dwell), String(body.text_sha256 || ''), String(body.seg_sha256 || ''), String(body.client_updated || ''),
    now_(), submit ? now_() : (r ? r.submitted_at : ''), version, fit_(body.meta || {})];
  if (r) sh.getRange(r._row, 1, 1, row.length).setValues([row]); else sh.appendRow(row);
  let payload = null;
  if (submit) {
    payload = { labels: c.labels, flags: c.flags, dwell_ms: c.dwell, active_ms: body.active_ms, seg_sha256: body.seg_sha256, meta: body.meta };
    if (JSON.stringify(payload).length > CELL_MAX) delete payload.dwell_ms;
    if (JSON.stringify(payload).length > CELL_MAX) payload = { labels: c.labels, note: 'flags omitted from log (too long); see Annotations sheet' };
  }
  log_(id, traceId, submit ? 'submit' : 'save', status, c.n_labeled, c.flags.length, payload);
  return { ok: true, status: status, version: version, server_updated: now_() };
}

function log_(id, traceId, action, status, nLab, nFlags, payload) {
  sheet_('log').appendRow([now_(), id, traceId, action, status, nLab, nFlags, payload ? JSON.stringify(payload).slice(0, CELL_MAX) : '']);
}

// ---------------- adjudication ----------------
function adjudicators_() {
  const v = parse_(PropertiesService.getScriptProperties().getProperty('ADJUDICATORS'), []);
  return (Array.isArray(v) ? v : []).map(normEmail_).filter(function (x) { return isEmail_(x) && allowed_().indexOf(x) < 0; });
}
// The adjudication set: per window, its row in the latest snapshot holding it. snapshot_id is the latest snapshot (it
// changes whenever the researcher prepares again, so an open adjudication page reloads); frozen = the window's snapshot
// has a decision. decisionsOf_ returns the decisions that belong to the set (their window's own snapshot).
function activeSnapshot_() {
  const rows = rows_('adjItems');
  if (!rows.length) return null;
  const decided = {};
  rows_('adjudications').forEach(function (x) { decided[String(x.snapshot_id)] = true; });
  const by = {};
  rows.forEach(function (x) { const t = String(x.trace_id); if (!by[t] || String(x.snapshot_id) >= String(by[t].snapshot_id)) by[t] = x; });
  const items = Object.keys(by).map(function (t) { return by[t]; }).sort(function (a, b) { return a._row - b._row; });
  items.forEach(function (x) { x.frozen = !!decided[String(x.snapshot_id)]; });
  const sids = items.map(function (x) { return String(x.snapshot_id); }).filter(function (x, i, arr) { return arr.indexOf(x) === i; }).sort();
  return { snapshot_id: rows.map(function (x) { return String(x.snapshot_id); }).sort().pop(), snapshots: sids, items: items };
}
function decisionsOf_(snap, filter) {
  if (!snap) return [];
  const own = {};
  snap.items.forEach(function (x) { own[String(x.trace_id)] = String(x.snapshot_id); });
  return rows_('adjudications').filter(function (x) { return own[String(x.trace_id)] === String(x.snapshot_id) && (!filter || filter(x)); });
}
// Adjudicator actions. The adjudicator sees the agreed labels and, for each disputed segment, the labels the two annotators
// proposed (sorted, without names); never who proposed which, the annotators' flags or notes, or anything from the judges.
function adj_(body) {
  const id = normEmail_(body.annotator_id);
  if (allowed_().indexOf(id) >= 0) return { ok: false, error: 'not_adjudicator' };
  if (adjudicators_().indexOf(id) < 0) return { ok: false, error: 'auth' };
  const a = body.action, snap = activeSnapshot_();
  if (a === 'adj_login') return { ok: true, service: 'trace-task-b', version: VERSION };
  if (a === 'adj_load') {
    if (!snap) return { ok: true, snapshot_id: null, items: [], decisions: {} };
    const dec = {};
    decisionsOf_(snap, function (x) { return normEmail_(x.adjudicator_id) === id; }).forEach(function (x) {
      dec[x.dispute_id] = { label: x.label, reason: x.reason, note: x.note, server_ts: x.server_ts };   // later rows win
    });
    return { ok: true, snapshot_id: snap.snapshot_id, decisions: dec, items: snap.items.map(function (x) {
      return { trace_id: String(x.trace_id), seg_sha256: String(x.seg_sha256), agreed: parse_(x.agreed_json, []), disputes: parse_(x.disputes_json, []) }; }) };
  }
  if (a === 'adj_decide') {
    if (!snap || String(body.snapshot_id) !== snap.snapshot_id) return { ok: false, error: 'snapshot_changed' };
    if (LABELS.indexOf(body.label) < 0) return { ok: false, error: 'bad_label' };
    const it = snap.items.filter(function (x) { return String(x.trace_id) === String(body.trace_id); })[0];
    const d = it && parse_(it.disputes_json, []).filter(function (x) { return x.id === String(body.dispute_id); })[0];
    if (!d) return { ok: false, error: 'not_found' };
    sheet_('adjudications').appendRow([now_(), String(it.snapshot_id), String(it.trace_id), String(it.seg_sha256), d.id, d.seg, id, body.label,
      String(body.reason || '').slice(0, 120), String(body.note || '').slice(0, 2000)]);
    return { ok: true, server_ts: now_() };
  }
  return { ok: false, error: 'unknown_action' };
}

// ---------------- researcher ----------------
function admin_(body) {
  const key = PropertiesService.getScriptProperties().getProperty('ADMIN_KEY');
  if (!key || body.admin_key !== key) return { ok: false, error: 'auth' };
  const a = body.action;
  if (a === 'admin_overview') {
    return {
      ok: true, version: VERSION, allowed: allowed_(), adjudicators: adjudicators_(),
      annotators: rows_('annotators').map(function (x) { return { annotator_id: normEmail_(x.annotator_id), name: x.name, active: isActive_(x), created_at: x.created_at, source: String(x.source || ''), slot: String(x.slot || '') }; }),
      annotations: rows_('annotations').map(function (x) { return { annotator_id: x.annotator_id, trace_id: x.trace_id, status: x.status, n_segments: x.n_segments, n_labeled: x.n_labeled, n_flags: x.n_flags, n_unresolved: x.n_unresolved, active_ms: x.active_ms, server_updated: x.server_updated, submitted_at: x.submitted_at, version: x.version, seg_sha256: String(x.seg_sha256 || '') }; })
    };
  }
  if (a === 'admin_set_active') {
    // Block or allow one of the ANNOTATORS in Task B. Blocking someone who never signed in adds a blocked row.
    const id = normEmail_(body.annotator_id);
    if (allowed_().indexOf(id) < 0) return { ok: false, error: 'not_found' };
    const r = rows_('annotators').filter(function (x) { return normEmail_(x.annotator_id) === id; })[0];
    if (!r) { if (!body.active) addAnnotator_({ annotator_id: id, name: '', active: false, created_at: now_(), source: 'list' }); return { ok: true }; }
    sheet_('annotators').getRange(r._row, 4).setValue(!!body.active);
    return { ok: true };
  }
  if (a === 'admin_reopen') {
    const r = find_(normEmail_(body.annotator_id), String(body.trace_id), body.seg_sha256);
    if (!r) return { ok: false, error: 'not_found' };
    sheet_('annotations').getRange(r._row, 3).setValue('reopened');
    log_(r.annotator_id, r.trace_id, 'reopen', 'reopened', r.n_labeled, r.n_flags, null);
    return { ok: true };
  }
  if (a === 'admin_correct_label' || a === 'admin_revert_label') {
    // Corrects ONE label of a SUBMITTED window as a new, separate record; the annotator's row is only read.
    const id = normEmail_(body.annotator_id), traceId = String(body.trace_id || ''), seg = String(body.seg_sha256 || '');
    const r = find_(id, traceId, seg);
    if (!r) return { ok: false, error: 'not_found' };
    if (r.status !== 'submitted') return { ok: false, error: 'not_submitted' };
    const labels = parse_(r.labels_json, []), i = Number(body.seg);
    if (!(isFinite(i) && i >= 0 && i < labels.length && Math.floor(i) === i)) return { ok: false, error: 'bad_segment' };
    const revert = a === 'admin_revert_label';
    if (!revert && LABELS.indexOf(body.label) < 0) return { ok: false, error: 'bad_label' };
    const prev = rows_('corrections').filter(function (x) { return normEmail_(x.annotator_id) === id && x.trace_id === traceId && String(x.seg_sha256) === seg && Number(x.seg) === i; });
    const rev = prev.length + 1;
    sheet_('corrections').appendRow([now_(), id, traceId, seg, i, rev, revert ? 'revert' : 'correct', revert ? (labels[i] || '') : body.label,
      labels[i] || '', r.version, r.submitted_at, String(body.note || '').slice(0, 2000), String(body.corrected_by || '').slice(0, 120)]);
    return { ok: true, revision: rev };
  }
  if (a === 'admin_corrections') {
    // The full, append-only correction history (oldest first).
    return { ok: true, corrections: rows_('corrections').map(function (x) {
      return { server_ts: x.server_ts, annotator_id: normEmail_(x.annotator_id), trace_id: String(x.trace_id), seg_sha256: String(x.seg_sha256 || ''),
        seg: Number(x.seg), revision: Number(x.revision) || 0, action: x.action, label: x.label, original_label: x.original_label,
        original_version: x.original_version, original_submitted_at: x.original_submitted_at, note: x.note, corrected_by: x.corrected_by };
    }) };
  }
  if (a === 'admin_set_adjudicators') {
    // Who may adjudicate (third annotators). Annotators in ANNOTATORS are refused.
    const list = (body.adjudicators || []).map(normEmail_).filter(function (x, i, arr) { return x && arr.indexOf(x) === i; });
    const bad = list.filter(function (x) { return !isEmail_(x) || allowed_().indexOf(x) >= 0; });
    if (bad.length) return { ok: false, error: 'bad_adjudicator', detail: bad.join(', ') };
    PropertiesService.getScriptProperties().setProperty('ADJUDICATORS', JSON.stringify(list));
    return { ok: true, adjudicators: list };
  }
  if (a === 'admin_adj_prepare') {
    // Freezes the adjudication set computed by the researcher page from the corrected labels, as a new snapshot. Windows
    // whose snapshot already has a decision are frozen and skipped; the others are added or replaced.
    const snap = activeSnapshot_(), frozen = {};
    if (snap) snap.items.forEach(function (x) { if (x.frozen) frozen[String(x.trace_id)] = true; });
    const all = body.items || [], sid = now_();
    const items = all.filter(function (it) { return !frozen[String(it.trace_id)]; });
    if (!items.length) return { ok: false, error: all.length ? 'has_decisions' : 'no_items' };
    const sh = sheet_('adjItems');
    items.forEach(function (it) {
      const disputes = (it.disputes || []).map(function (d) {
        return { id: String(d.id), seg: Number(d.seg), cands: (d.cands || []).filter(function (x) { return LABELS.indexOf(x) >= 0; }) }; });
      const agreed = (it.agreed || []).map(function (x) { return LABELS.indexOf(x) >= 0 ? x : null; });
      sh.appendRow([sid, sid, String(it.trace_id), String(it.seg_sha256), JSON.stringify(agreed), JSON.stringify(disputes), fit_(it.labels || {}), String(body.source || '').slice(0, 200)]);
    });
    return { ok: true, snapshot_id: sid, added: items.length, skipped_frozen: all.length - items.length };
  }
  if (a === 'admin_adj_status') {
    const snap = activeSnapshot_();
    return { ok: true, snapshot_id: snap ? snap.snapshot_id : null, snapshots: snap ? snap.snapshots : [], adjudicators: adjudicators_(),
      items: snap ? snap.items.map(function (x) { return { trace_id: String(x.trace_id), seg_sha256: String(x.seg_sha256), agreed: parse_(x.agreed_json, []),
        disputes: parse_(x.disputes_json, []), labels: parse_(x.labels_json, {}), source: x.source, snapshot_id: String(x.snapshot_id), frozen: x.frozen }; }) : [],
      decisions: decisionsOf_(snap).map(function (x) {
        return { server_ts: x.server_ts, trace_id: String(x.trace_id), dispute_id: x.dispute_id, seg: Number(x.seg), adjudicator_id: normEmail_(x.adjudicator_id),
          label: x.label, reason: x.reason, note: x.note }; }) };
  }
  if (a === 'admin_drive_status') {
    try {
      const t = driveTarget_();
      if (!t) return { ok: true, folder: null };
      const info = function (name) { const f = t.dir ? t.dir.getFilesByName(name) : null, file = f && f.hasNext() ? f.next() : null;
        return file ? { url: file.getUrl(), updated: file.getLastUpdated().toISOString() } : null; };
      return { ok: true, folder: { id: t.root.getId(), name: t.root.getName(), url: t.root.getUrl() }, file: info(HUMAN_LABELS_FILE), gold: info(GOLD_LABELS_FILE) };
    } catch (err) { return { ok: false, error: 'drive', detail: String(err) }; }
  }
  if (a === 'admin_save_human_labels') {
    // Writes the corrected labels (or the gold labels) built by the researcher page to Drive. Nothing in the sheets changes.
    try {
      const props = PropertiesService.getScriptProperties();
      if (body.folder) {
        const id = folderId_(body.folder);
        if (!id) return { ok: false, error: 'bad_folder' };
        DriveApp.getFolderById(id).getName();   // throws if this account cannot open it
        props.setProperty('DRIVE_FOLDER_ID', id);
      }
      const t = driveTarget_();
      if (!t) return { ok: false, error: 'no_folder' };
      const content = String(body.content || '');
      let parsed; try { parsed = JSON.parse(content); } catch (e) { return { ok: false, error: 'bad_json' }; }
      const name = parsed && DRIVE_FILES[parsed.format];
      if (!name) return { ok: false, error: 'bad_format' };
      const dir = t.dir || t.root.createFolder(HUMAN_LABELS_DIR);
      const it = dir.getFilesByName(name);
      const file = it.hasNext() ? it.next() : dir.createFile(name, content, 'application/json');
      if (file.getBlob().getDataAsString() !== content) file.setContent(content);
      log_('researcher', '', name === GOLD_LABELS_FILE ? 'save_gold_labels' : 'save_human_labels', 'drive', parsed.n_labels || parsed.n_gold || 0, 0,
        { file: file.getId(), windows: (parsed.windows || []).length, n_corrected_labels: parsed.n_corrected_labels, n_adjudicated: parsed.n_adjudicated });
      return { ok: true, name: name, url: file.getUrl(), updated: file.getLastUpdated().toISOString(), folder: { id: t.root.getId(), name: t.root.getName(), url: t.root.getUrl() } };
    } catch (err) { return { ok: false, error: 'drive', detail: String(err) }; }
  }
  if (a === 'admin_export') {
    return {
      ok: true, exported_at: now_(), format: 'trace-task-b/v1',
      annotations: rows_('annotations').map(function (x) {
        return { annotator_id: x.annotator_id, trace_id: x.trace_id, status: x.status, labels: parse_(x.labels_json, []), flags: parse_(x.flags_json, []),
          dwell_ms: parse_(x.dwell_json, []), active_ms: Number(x.active_ms) || 0, n_segments: Number(x.n_segments) || 0,
          text_sha256: x.text_sha256, seg_sha256: x.seg_sha256, submitted_at: x.submitted_at, server_updated: x.server_updated, version: x.version };
      })
    };
  }
  return { ok: false, error: 'unknown_action' };
}
