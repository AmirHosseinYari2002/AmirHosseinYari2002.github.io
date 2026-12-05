/**
 * TRACE · Task C — Google Apps Script backend (quality validation of measures A–D).
 *
 * Setup (once):
 *   1. Create a Google Sheet (e.g. "TRACE Task C"). Extensions → Apps Script. Paste this file as Code.gs and
 *      backend/Assignments.gs (written by tools/make_assignments.py) as a second file, Assignments.gs.
 *   2. Run `setup` once from the editor and accept the permissions (Sheets, and Drive for the exports).
 *   3. Deploy → New deployment → Web app. Execute as: Me. Who has access: Anyone.
 *      Copy the /exec URL into trace-task-c/config.js (apiUrl).
 *   After any change to Code.gs or Assignments.gs: Deploy → Manage deployments → Edit → Version: New version → Deploy.
 *
 * Who can sign in: the annotators in ASSIGNMENTS (Assignments.gs). Every request carries the access code, and the server
 * checks sha256(salt + ":" + code) against the stored hash; the admin pages check the admin code the same way.
 *
 * Sheets (created by setup or on first use):
 *   Sessions      — one row per (annotator, session): progress state of the annotator's browser (no answers)
 *   Responses     — one row per (annotator, session, item): the latest response record (answers, timing, flag, comment)
 *   Events        — append-only log (open, stage, complete, reopen, show earlier reasoning, export, finish)
 *   Exports       — one row per export written at the end of a block or of the session
 *   Adjudications — append-only adjudication decisions (the latest per item and question counts)
 * session is "main" for the study and "scored-test" for the ?scored=1 test mode; the two never mix.
 *
 * Exports on Google Drive (optional): when a folder is set on the admin page, every block-end and final export is written
 * to <folder>/annotations/<annotator_id>.json (test mode: <annotator_id>.scored-test.json), overwritten each time (Drive keeps
 * the earlier versions), and "Save gold to Drive" writes <folder>/gold/<domain>.json. The account that deploys the script
 * needs edit access to the folder.
 */

const SERVICE = 'trace-task-c';
const VERSION = 1;
const CELL_MAX = 49000; // Google Sheets limit is 50,000 characters per cell
const SESSIONS = ['main', 'scored-test'];
const SHEETS = {
  sessions: ['annotator_id', 'session', 'domain', 'study_id', 'items_version', 'items_sha256', 'platform_version', 'started_at',
    'updated_at', 'finished_at', 'n_completed', 'state_json', 'server_updated'],
  responses: ['annotator_id', 'session', 'item_id', 'type', 'practice', 'position', 'completed', 'reopened', 'flag', 'seconds',
    'response_json', 'server_updated'],
  events: ['server_ts', 'annotator_id', 'session', 'client_ts', 'type', 'item_id', 'detail_json'],
  exports: ['server_ts', 'annotator_id', 'session', 'kind', 'n_responses', 'n_completed', 'sha256', 'where', 'file_id'],
  adjudications: ['server_ts', 'session', 'domain', 'item_id', 'field', 'value_json', 'note', 'by']
};

function setup() {
  Object.keys(SHEETS).forEach(sheet_);
  DriveApp.getRootFolder(); // asks for the Drive permission used by the exports
  Logger.log('Task C backend ready. Annotators: ' + ASSIGNMENTS.annotators.map(function (a) { return a.annotator_id; }).join(', '));
}

/* ------------------------------------------------------------------ helpers */
function cap_(k) { return k.charAt(0).toUpperCase() + k.slice(1); }
function sheet_(k) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(cap_(k));
  if (!sh) { sh = ss.insertSheet(cap_(k)); sh.appendRow(SHEETS[k]); sh.setFrozenRows(1); }
  return sh;
}
function out_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function now_() { return new Date().toISOString(); }
function parse_(s, d) { try { return s ? JSON.parse(s) : d; } catch (e) { return d; } }
function sha256_(s) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8)
    .map(function (b) { return ((b + 256) % 256).toString(16).padStart(2, '0'); }).join('');
}
function rows_(k) {
  const v = sheet_(k).getDataRange().getValues();
  const head = v.shift().map(String);
  return v.map(function (r, i) {
    const o = { _row: i + 2 };
    head.forEach(function (h, j) { o[h] = r[j] instanceof Date ? r[j].toISOString() : r[j]; });
    return o;
  });
}
// Strings are written with a leading apostrophe so that Sheets stores them as text (an item_id such as "1-2" would
// otherwise become a date). Sheets strips the apostrophe when the value is read back.
function rowValues_(k, o) {
  return SHEETS[k].map(function (h) {
    const v = o[h];
    if (v === undefined || v === null) return '';
    return typeof v === 'string' && v !== '' ? "'" + v : v;
  });
}
function cell_(s) { s = String(s); return s.length > CELL_MAX ? s.slice(0, CELL_MAX) : s; }
function session_(s) { return SESSIONS.indexOf(s) >= 0 ? s : 'main'; }

function doGet() { return out_({ ok: true, service: SERVICE, version: VERSION }); }

function doPost(e) {
  let body;
  try { body = JSON.parse(e.postData.contents); } catch (err) { return out_({ ok: false, error: 'bad_json' }); }
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(25000);
    const a = String(body.action || '');
    if (a.indexOf('admin_') === 0) {
      if (!adminOk_(body.admin_code)) return out_({ ok: false, error: 'auth' });
      return out_(admin_(a, body));
    }
    const who = annotator_(body.annotator_id, body.code);
    if (!who) return out_({ ok: false, error: 'auth' });
    const ses = session_(body.session);
    if (a === 'login') return out_(login_(who, ses));
    if (a === 'save') return out_(save_(who, ses, body));
    if (a === 'export') return out_(export_(who, ses, body));
    return out_({ ok: false, error: 'unknown_action' });
  } catch (err) {
    return out_({ ok: false, error: 'server', detail: String(err) });
  } finally {
    try { lock.releaseLock(); } catch (e2) { /* ignore */ }
  }
}

/* ------------------------------------------------------------------ authentication */
function annotator_(id, code) {
  const a = ASSIGNMENTS.annotators.filter(function (x) { return x.annotator_id === String(id || ''); })[0];
  if (!a || !code) return null;
  return sha256_(a.salt + ':' + String(code)) === a.access_code_sha256 ? a : null;
}
function adminOk_(code) {
  return !!code && sha256_(ASSIGNMENTS.admin_salt + ':' + String(code)) === ASSIGNMENTS.admin_code_sha256;
}

/* ------------------------------------------------------------------ annotator actions */
function login_(who, ses) {
  const s = rows_('sessions').filter(function (r) { return r.annotator_id === who.annotator_id && r.session === ses; })[0];
  const responses = rows_('responses').filter(function (r) { return r.annotator_id === who.annotator_id && r.session === ses; })
    .map(function (r) { return parse_(r.response_json, null); }).filter(function (x) { return x; });
  const state = s ? parse_(s.state_json, null) : null;
  return { ok: true, service: SERVICE, version: VERSION, annotator_id: who.annotator_id, domain: who.domain, state: state, responses: responses };
}

function save_(who, ses, body) {
  const ts = now_();
  const st = body.state || {};
  const resp = (body.responses || []).filter(function (r) { return r && typeof r.item_id === 'string' && r.item_id; });
  // responses: upsert by (annotator, session, item)
  if (resp.length) {
    const sh = sheet_('responses');
    const rows = rows_('responses');
    const at = {};
    rows.forEach(function (r) { if (r.annotator_id === who.annotator_id && r.session === ses) at[r.item_id] = r._row; });
    resp.forEach(function (r) {
      let json = JSON.stringify(r);
      if (json.length > CELL_MAX) { r._scratch = String(r._scratch || '').slice(0, 2000); r.comment = String(r.comment || '').slice(0, 4000); json = JSON.stringify(r); }
      const o = { annotator_id: who.annotator_id, session: ses, item_id: r.item_id, type: String(r.type || ''), practice: !!r.practice,
        position: Number(r.position) || 0, completed: !!r.completed, reopened: !!r.reopened, flag: !!r.flag, seconds: Math.round(Number(r.seconds) || 0),
        response_json: cell_(json), server_updated: ts };
      if (at[r.item_id]) sh.getRange(at[r.item_id], 1, 1, SHEETS.responses.length).setValues([rowValues_('responses', o)]);
      else { sh.appendRow(rowValues_('responses', o)); at[r.item_id] = sh.getLastRow(); }
    });
  }
  // session state
  const nDone = rows_('responses').filter(function (r) { return r.annotator_id === who.annotator_id && r.session === ses && r.completed === true; }).length;
  const so = { annotator_id: who.annotator_id, session: ses, domain: who.domain, study_id: st.study_id, items_version: st.items_version,
    items_sha256: st.items_sha256, platform_version: st.platform_version, started_at: st.started_at, updated_at: st.updated_at,
    finished_at: st.finished_at || '', n_completed: nDone, state_json: cell_(JSON.stringify(st)), server_updated: ts };
  const ssh = sheet_('sessions');
  const ex = rows_('sessions').filter(function (r) { return r.annotator_id === who.annotator_id && r.session === ses; })[0];
  if (ex) ssh.getRange(ex._row, 1, 1, SHEETS.sessions.length).setValues([rowValues_('sessions', so)]);
  else ssh.appendRow(rowValues_('sessions', so));
  // events (append-only)
  const ev = (body.events || []).slice(0, 500).map(function (x) {
    return rowValues_('events', { server_ts: ts, annotator_id: who.annotator_id, session: ses, client_ts: String(x.ts || ''), type: String(x.type || ''),
      item_id: String(x.item_id || ''), detail_json: x.detail ? cell_(JSON.stringify(x.detail)) : '' });
  });
  if (ev.length) { const esh = sheet_('events'); esh.getRange(esh.getLastRow() + 1, 1, ev.length, SHEETS.events.length).setValues(ev); }
  return { ok: true, server_updated: ts, n_completed: nDone };
}

function export_(who, ses, body) {
  const ex = body.export || {};
  if (ex.annotator_id !== who.annotator_id) return { ok: false, error: 'wrong_annotator' };
  const text = JSON.stringify(ex, null, 1);
  let where = 'sheet', fileId = '';
  const dir = driveDir_('annotations');
  if (dir) {
    const name = who.annotator_id + (ses === 'scored-test' ? '.scored-test' : '') + '.json';
    fileId = writeFile_(dir, name, text);
    where = 'drive';
  }
  const resp = ex.responses || [];
  sheet_('exports').appendRow(rowValues_('exports', { server_ts: now_(), annotator_id: who.annotator_id, session: ses, kind: String(body.kind || ''),
    n_responses: resp.length, n_completed: resp.filter(function (r) { return r.completed; }).length, sha256: sha256_(text), where: where, file_id: fileId }));
  sheet_('events').appendRow(rowValues_('events', { server_ts: now_(), annotator_id: who.annotator_id, session: ses, client_ts: '', type: 'export',
    item_id: '', detail_json: JSON.stringify({ kind: body.kind, where: where }) }));
  return { ok: true, where: where };
}

/* ------------------------------------------------------------------ Drive */
function driveDir_(sub) {
  const id = PropertiesService.getScriptProperties().getProperty('DRIVE_FOLDER_ID');
  if (!id) return null;
  try {
    const root = DriveApp.getFolderById(id);
    const it = root.getFoldersByName(sub);
    return it.hasNext() ? it.next() : root.createFolder(sub);
  } catch (e) { return null; }
}
function writeFile_(dir, name, text) {
  const it = dir.getFilesByName(name);
  if (it.hasNext()) { const f = it.next(); f.setContent(text); return f.getId(); }
  return dir.createFile(name, text, 'application/json').getId();
}
function folderId_(v) { const m = String(v || '').match(/[-\w]{25,}/); return m ? m[0] : ''; }

/* ------------------------------------------------------------------ admin */
function admin_(a, body) {
  const ses = session_(body.session);
  if (a === 'admin_ping') return { ok: true, service: SERVICE, version: VERSION, drive_folder: PropertiesService.getScriptProperties().getProperty('DRIVE_FOLDER_ID') || '' };
  if (a === 'admin_progress') {
    const sessions = rows_('sessions').filter(function (r) { return r.session === ses; }).map(function (r) {
      const st = parse_(r.state_json, {}) || {};
      return { annotator_id: r.annotator_id, domain: r.domain, study_id: r.study_id, items_version: r.items_version, items_sha256: r.items_sha256,
        platform_version: r.platform_version, started_at: r.started_at, updated_at: r.updated_at, finished_at: r.finished_at,
        server_updated: r.server_updated, n_completed: r.n_completed, pos: st.pos, cur: st.cur, reopening: st.reopening };
    });
    const responses = rows_('responses').filter(function (r) { return r.session === ses; }).map(function (r) {
      const o = parse_(r.response_json, null);
      if (o) { o._annotator_id = r.annotator_id; o._server_updated = r.server_updated; delete o._scratch; }
      return o;
    }).filter(function (x) { return x; });
    const exports = rows_('exports').filter(function (r) { return r.session === ses; }).map(function (r) { delete r._row; return r; });
    return { ok: true, sessions: sessions, responses: responses, exports: exports, server_time: now_() };
  }
  if (a === 'admin_adj_load') {
    return { ok: true, decisions: rows_('adjudications').filter(function (r) { return r.session === ses && r.domain === String(body.domain || ''); })
      .map(function (r) { return { ts: r.server_ts, item_id: r.item_id, field: r.field, value: parse_(r.value_json, null), note: r.note, cleared: r.value_json === '' }; }) };
  }
  if (a === 'admin_adj_save') {
    const ts = now_();
    const list = (body.decisions || []).slice(0, 200).map(function (d) {
      return rowValues_('adjudications', { server_ts: ts, session: ses, domain: String(body.domain || ''), item_id: String(d.item_id || ''),
        field: String(d.field || ''), value_json: d.value === null || d.value === undefined ? '' : cell_(JSON.stringify(d.value)),
        note: cell_(String(d.note || '').slice(0, 4000)), by: 'admin' });
    });
    if (list.length) { const sh = sheet_('adjudications'); sh.getRange(sh.getLastRow() + 1, 1, list.length, SHEETS.adjudications.length).setValues(list); }
    return { ok: true, saved: list.length, ts: ts };
  }
  if (a === 'admin_set_drive') {
    const id = folderId_(body.folder);
    if (!id) return { ok: false, error: 'bad_folder' };
    try { DriveApp.getFolderById(id).getName(); } catch (e) { return { ok: false, error: 'no_access', detail: String(e) }; }
    PropertiesService.getScriptProperties().setProperty('DRIVE_FOLDER_ID', id);
    return { ok: true, drive_folder: id };
  }
  if (a === 'admin_save_gold') {
    const dir = driveDir_('gold');
    if (!dir) return { ok: false, error: 'no_drive_folder' };
    const g = body.gold || {};
    const name = String(g.domain || 'domain') + (ses === 'scored-test' ? '.scored-test' : '') + '.json';
    return { ok: true, file_id: writeFile_(dir, name, JSON.stringify(g, null, 1)) };
  }
  return { ok: false, error: 'unknown_action' };
}
