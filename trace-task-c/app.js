/* TRACE · Task C — annotator site.
 * Flow: access code → instructions → practice (with feedback) → scored blocks (breaks, revision intro) → finish.
 * Strict staged reveal: the DOM is rebuilt from the session state on every change and only ever contains the text of
 * the stages reached so far. Answers of completed stages are locked.
 */
(function () {
  'use strict';
  const C = window.TaskC, U = window.TaskUI, h = U.h;
  const CFG = window.TASK_CONFIG || {};
  const API = String(CFG.apiUrl || '').trim();
  const FILES = Object.assign({ items: 'data/items.json', assignments: 'data/assignments.json', questions: 'data/questions.json',
    guidelines: 'data/guidelines.md', practiceKey: 'data/practice_key.json',
    trajectories: 'data/trajectories.json' }, CFG.files || {});
  const params = new URLSearchParams(location.search);
  const SESSION = params.get('scored') === '1' ? 'scored-test' : 'main';
  const LOGIN_KEY = 'taskc:login:' + SESSION;
  // Data epoch (config.js): saved progress of another epoch, in this browser or on the server, is ignored (a fresh start).
  const EPOCH = String(CFG.dataEpoch || '');
  const TYPE_NAME = { doubt: 'Doubt item', check: 'Check item', revision: 'Revision item' };

  let D = null;          // loaded data: study, items, byId, sha256, assignments, Q, guide (intro + step guidance), key
  let ME = null;         // {annotator_id, domain, seed, code}
  let S = null;          // session state (persisted)
  let SEQ = [], POS = {};
  let view = 'loading';
  let activeField = null;
  let dirty = {}, pendingEvents = [], saveTimer = null, saving = false, saveErr = false, lastRemoteTick = 0;

  const $ = function (id) { return document.getElementById(id); };
  // Element.append would insert null as the text "null"
  const put = function (el) { Array.prototype.slice.call(arguments, 1).forEach(function (k) { if (k !== null && k !== undefined && k !== false) el.append(k); }); };
  const now = function () { return new Date().toISOString(); };

  /* =========================================================== boot */
  async function boot() {
    try {
      const res = await Promise.all([
        U.loadItems(FILES.items), U.fetchJson(FILES.assignments), U.fetchJson(FILES.questions), U.fetchText(FILES.guidelines),
        fetch(FILES.practiceKey, { cache: 'no-cache' }).then(function (r) { return r.ok ? r.json() : {}; }).catch(function () { return {}; }),
        fetch(FILES.trajectories, { cache: 'no-cache' }).then(function (r) { return r.ok ? r.json() : {}; }).catch(function () { return {}; })
      ]);
      D = res[0];
      D.assignments = res[1]; D.Q = res[2]; D.guide = U.splitGuide(res[3]); D.key = res[4] || {};
      D.traj = (res[5] && res[5].trajectories) || {};
    } catch (e) {
      showError(e);
      return;
    }
    if (CFG.contactEmail) document.querySelectorAll('.contact').forEach(function (el) { el.textContent = 'Questions? ' + CFG.contactEmail; });
    if (SESSION === 'scored-test') $('testBanner').hidden = false;
    if (!API) $('localBanner').hidden = false;
    wire();
    const saved = readJson(localStorage.getItem(LOGIN_KEY));
    if (saved && saved.annotator_id && saved.code) {
      const a = findAnnotator(saved.annotator_id);
      if (a) { await start(Object.assign({}, a, { code: saved.code }), true); return; }
    }
    show('signin');
  }
  function showError(e) {
    const box = $('errorBox');
    box.innerHTML = '';
    const lines = (e && e.problems) ? e.problems : [String(e && e.message || e)];
    box.appendChild(h('p', 'The study files could not be loaded. Please tell the researcher; nothing you do here is lost.'));
    box.appendChild(h('ul', lines.slice(0, 40).map(function (l) { return h('li', l); })));
    if (lines.length > 40) box.appendChild(h('p.muted', '… and ' + (lines.length - 40) + ' more.'));
    show('error');
  }
  function readJson(s) { try { return s ? JSON.parse(s) : null; } catch (e) { return null; } }
  function findAnnotator(id) { return (D.assignments.annotators || []).filter(function (a) { return a.annotator_id === id; })[0] || null; }

  /* =========================================================== sign in */
  async function signIn(ev) {
    ev.preventDefault();
    const code = $('inCode').value.trim();
    const note = $('signinNote');
    note.hidden = true;
    if (!code) return;
    $('signinBtn').disabled = true;
    let match = null;
    for (const a of (D.assignments.annotators || [])) {
      if (await U.sha256Hex(a.salt + ':' + code) === a.access_code_sha256) { match = a; break; }
    }
    $('signinBtn').disabled = false;
    if (!match) { note.textContent = 'This access code is not valid. Check it and try again, or ask the researcher.'; note.className = 'note err'; note.hidden = false; return; }
    await start(Object.assign({}, match, { code: code }), false);
  }

  async function start(a, resumed) {
    ME = a;
    SEQ = C.buildSequence(D.items, a.domain, a.seed, SESSION === 'scored-test');
    POS = {};
    SEQ.forEach(function (e, i) { POS[e.item_id] = i; });
    const local = readJson(localStorage.getItem(stateKey()));
    S = local && local.annotator_id === a.annotator_id && String(local.epoch || '') === EPOCH ? local : null;
    if (API) {
      show('loading');
      $('loadingMsg').textContent = 'Signing in…';
      try {
        const r = await U.api(API, { action: 'login', annotator_id: a.annotator_id, code: a.code, session: SESSION });
        if (!r || !r.ok) {
          if (r && r.error === 'auth') {
            localStorage.removeItem(LOGIN_KEY);
            ME = null;
            show('signin');
            const note = $('signinNote');
            note.textContent = 'The server did not accept this access code. Ask the researcher.'; note.className = 'note err'; note.hidden = false;
            return;
          }
          throw new Error(r && (r.detail || r.error) || 'no response');
        }
        if (r.state && String(r.state.epoch || '') === EPOCH && (!S || String(r.state.updated_at || '') > String(S.updated_at || ''))) {
          S = r.state;
          S.responses = {};
          (r.responses || []).forEach(function (x) { S.responses[x.item_id] = x; });
        } else if (S) {
          Object.keys(S.responses || {}).forEach(function (id) { dirty[id] = 1; });
          dirty._state = 1;
        }
      } catch (e) {
        U.toast('Could not reach the server; your work is kept in this browser and will be sent when the connection is back.', 6000);
        saveErr = true;
      }
    }
    if (!S) {
      S = { v: 1, epoch: EPOCH, annotator_id: a.annotator_id, domain: a.domain, session: SESSION, started_at: now(), updated_at: now(),
        pos: 0, cur: null, paused: null, reopening: null, seen: {}, instructions_done: false, feedback_for: null,
        finished_at: null, exports: {}, problems: {}, responses: {} };
      dirty._state = 1;
      pendingEvents.push({ ts: now(), type: 'start', item_id: '' });
    }
    S.study_id = D.study.study_id; S.items_version = D.study.items_version; S.items_sha256 = D.sha256; S.platform_version = C.PLATFORM_VERSION;
    localStorage.setItem(LOGIN_KEY, JSON.stringify({ annotator_id: a.annotator_id, code: a.code }));
    $('whoChip').textContent = a.annotator_id + ' · ' + a.domain;
    $('topnav').hidden = false;
    persist();
    route();
    if (resumed && S.cur) U.toast('Welcome back. You continue where you left off.');
  }
  function stateKey() { return 'taskc:' + (EPOCH ? EPOCH + ':' : '') + D.study.study_id + ':' + SESSION + ':' + ME.annotator_id; }

  /* =========================================================== persistence */
  function persist(ids) {
    if (!S) return;
    S.updated_at = now();
    try { localStorage.setItem(stateKey(), JSON.stringify(S)); } catch (e) { U.toast('This browser could not store your answers. Download them now.'); }
    dirty._state = 1;
    (ids || (S.cur ? [S.cur] : [])).forEach(function (id) { if (id) dirty[id] = 1; });
    queueSave(1500);
    saveState();
  }
  function queueSave(ms) {
    if (!API) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, ms);
  }
  function statePart() {
    const o = {};
    Object.keys(S).forEach(function (k) { if (k !== 'responses') o[k] = S[k]; });
    return o;
  }
  function payload(set) {
    const ids = Object.keys(set || dirty).filter(function (k) { return k !== '_state' && S.responses[k]; });
    return { action: 'save', annotator_id: ME.annotator_id, code: ME.code, session: SESSION, domain: ME.domain, state: statePart(),
      responses: ids.map(function (id) { return S.responses[id]; }), events: pendingEvents.slice() };
  }
  async function flush() {
    if (!API || !ME || saving) return;
    if (!Object.keys(dirty).length && !pendingEvents.length) return;
    saving = true;
    const sent = dirty, evs = pendingEvents.length;
    dirty = {};
    saveState();
    try {
      const body = payload(sent);
      const r = await U.api(API, body);
      if (!r || !r.ok) throw new Error(r && r.error || 'save failed');
      pendingEvents.splice(0, evs);
      saveErr = false;
    } catch (e) {
      Object.keys(sent).forEach(function (k) { dirty[k] = 1; });
      saveErr = true;
      setTimeout(flush, 10000);
    } finally {
      saving = false;
      saveState();
      if (Object.keys(dirty).length && !saveErr) queueSave(800);
    }
  }
  function saveState() {
    const el = $('saveState');
    if (!el) return;
    if (!API) { el.textContent = 'Saved in this browser'; el.className = 'save'; return; }
    if (saveErr) { el.textContent = 'Not saved to the server yet · retrying'; el.className = 'save err'; return; }
    el.textContent = saving || Object.keys(dirty).length ? 'Saving…' : 'All answers saved';
    el.className = 'save';
  }
  function logEvent(type, itemId, detail) { pendingEvents.push({ ts: now(), type: type, item_id: itemId || '', detail: detail || null }); }

  function buildExportNow() {
    return C.buildExport({ annotator_id: ME.annotator_id, domain: ME.domain, study_id: D.study.study_id, items_version: D.study.items_version,
      items_sha256: D.sha256, platform_version: C.PLATFORM_VERSION, started_at: S.started_at, exported_at: now(),
      problems: Object.keys(S.problems || {}).map(function (k) { return S.problems[k]; }) }, S.responses, D.byId);
  }
  function exportName() { return ME.annotator_id + (SESSION === 'scored-test' ? '.scored-test' : '') + '.json'; }
  function downloadMine() { U.download(exportName(), buildExportNow()); }
  // Writes the full export to durable storage (end of every block and of the session).
  async function doExport(kind) {
    const ex = buildExportNow();
    S.exports = S.exports || {};
    if (!API) {
      S.exports[kind] = { at: now(), ok: true, where: 'browser' };
      persist([]);
      return { ok: true, where: 'browser' };
    }
    await flush();
    try {
      const r = await U.api(API, { action: 'export', annotator_id: ME.annotator_id, code: ME.code, session: SESSION, kind: kind, export: ex }, 60000);
      if (!r || !r.ok) throw new Error(r && r.error || 'export failed');
      S.exports[kind] = { at: now(), ok: true, where: r.where || 'server' };
      persist([]);
      return { ok: true, where: r.where || 'server' };
    } catch (e) {
      S.exports[kind] = { at: now(), ok: false, error: String(e.message || e) };
      persist([]);
      return { ok: false, error: String(e.message || e) };
    }
  }

  /* =========================================================== routing */
  function show(v) {
    view = v;
    if (v !== 'screen' && $('screenHost')) $('screenHost').innerHTML = '';
    document.body.dataset.view = v;
    document.querySelectorAll('main > .view').forEach(function (s) { s.hidden = s.id !== 'v-' + v; });
    if (v !== 'item') $('itembar').hidden = true;
  }
  function route() {
    if (!ME) return show('signin');
    if (!S.instructions_done) return renderGuide();
    if (S.feedback_for && D.byId[S.feedback_for]) return renderFeedback();
    if (S.cur && D.byId[S.cur]) return renderItem();
    S.cur = null;
    if (S.pos >= SEQ.length) {
      const last = SEQ[SEQ.length - 1];
      if (last && !last.practice && !S.seen['break-' + last.block]) return renderScreen({ kind: 'break', key: 'break-' + last.block, prev: last, last: true });
      return renderFinish();
    }
    const scr = pendingScreen(S.pos);
    if (scr) return renderScreen(scr);
    openItem(SEQ[S.pos]);
    renderItem();
  }
  function pendingScreen(i) {
    const e = SEQ[i], prev = SEQ[i - 1];
    if (prev && !prev.practice && prev.block !== e.block && !S.seen['break-' + prev.block]) return { kind: 'break', key: 'break-' + prev.block, prev: prev };
    const hasPractice = SEQ.some(function (x) { return x.practice; });
    if (!e.practice && hasPractice && (!prev || prev.practice) && !S.seen['scored-intro']) return { kind: 'scored-intro', key: 'scored-intro' };
    if (!e.practice && e.type === 'revision' && !S.seen['revision-intro'] &&
      SEQ.slice(0, i).some(function (x) { return !x.practice && x.type !== 'revision'; })) return { kind: 'revision-intro', key: 'revision-intro' };
    // the first item of every question: read the question and its answer, and confirm that both are clear
    const pid = C.problemId(D.byId[e.item_id]);
    if (!(S.problems = S.problems || {})[pid]) return { kind: 'problem', key: 'problem-' + pid, pid: pid, it: D.byId[e.item_id] };
    return null;
  }
  function openItem(e) {
    S.cur = e.item_id;
    if (!S.responses[e.item_id]) {
      S.responses[e.item_id] = { item_id: e.item_id, type: e.type, practice: e.practice, position: e.position, completed: false,
        answers: {}, seconds: 0, stage_seconds: {}, opened_earlier_context: false, truth_seconds: null, truth_capped: null,
        flag: false, comment: '', reopened: false, _stage: 1, _expanded: false, _scratch: '', _opened_at: now() };
      logEvent('open', e.item_id);
    }
    activeField = null;
    persist([e.item_id]);
  }

  /* =========================================================== instructions */
  function renderGuide() {
    show('guide');
    const host = $('guideHost');
    if (!host.dataset.done) { host.innerHTML = D.guide.introHtml; U.math(host); host.dataset.done = '1'; }
    const hasPractice = SEQ.some(function (x) { return x.practice; });
    $('guideNextLabel').textContent = hasPractice ? 'Continue to practice' : 'Continue to the items';
    $('guideMeta').textContent = 'Signed in as ' + ME.annotator_id + ' · domain: ' + ME.domain + ' · ' +
      SEQ.filter(function (x) { return x.practice; }).length + ' practice items, ' + SEQ.filter(function (x) { return !x.practice; }).length + ' scored items.';
    window.scrollTo(0, 0);
  }

  /* =========================================================== transition screens */
  function renderScreen(scr) {
    show('screen');
    const host = $('screenHost');
    host.innerHTML = '';
    const go = h('button.btn.primary#screenGo', { type: 'button', onclick: function () { if (scr.onGo) return scr.onGo(); S.seen[scr.key] = true; persist([]); route(); } }, 'Continue', arrow());
    const done = scoredDone(), total = SEQ.filter(function (x) { return !x.practice; }).length;
    if (scr.kind === 'break') {
      put(host, 
        h('p.eyebrow', 'Break'),
        h('h1.h1', 'Block ' + scr.prev.block_pos + ' of ' + scr.prev.block_count + ' is done.'),
        h('p.lede', scr.last ? 'That was the last block. Continue to save your answers and finish.' :
          'Take a short break if you like. Your answers are saved.'),
        stats([['Items done', done], ['Items left', total - done]]),
        exportLine(), h('div.row', go));
    } else if (scr.kind === 'scored-intro') {
      put(host, 
        h('p.eyebrow', 'Practice complete'),
        h('h1.h1', 'The scored items start now.'),
        h('p.lede', 'From here on there is no feedback. The items come in blocks of ' + D.study.block_size + ', with a break screen after each block. ' +
          'Answer each step from what you can see at that moment; earlier steps are locked once you move on.'),
        stats([['Scored items', total], ['Blocks', (SEQ.filter(function (x) { return !x.practice; })[0] || {}).block_count || 0]]),
        h('div.row', go));
    } else if (scr.kind === 'problem') {
      const all = [], shownAt = Date.now();
      SEQ.forEach(function (x) { const q = C.problemId(D.byId[x.item_id]); if (all.indexOf(q) < 0) all.push(q); });
      const nItems = SEQ.filter(function (x) { return C.problemId(D.byId[x.item_id]) === scr.pid; }).length;
      const T = D.traj[scr.pid] || {}, parts = T.parts || [];
      const ack = h('input#probAck', { type: 'checkbox', onchange: function () { go.disabled = !ack.checked; } });
      const note = h('textarea#probNote', { rows: 3, maxlength: 2000, placeholder: 'Optional: anything in the question or the reasoning that is unclear to you' });
      go.disabled = true;
      scr.onGo = function () {
        if (!ack.checked) return;
        const rec = { problem_id: scr.pid, acknowledged_at: now(), seconds: Math.round((Date.now() - shownAt) / 1000), note: note.value.trim(),
          first_item_id: scr.it.item_id, n_items: nItems };
        S.problems[scr.pid] = rec;
        logEvent('problem_ack', scr.it.item_id, rec);
        persist([]); route();
      };
      put(host,
        h('p.eyebrow', 'Question ' + (all.indexOf(scr.pid) + 1) + ' of ' + all.length),
        h('h1.h1', 'Read the question and the AI’s reasoning'),
        h('p.lede', 'An AI model answered this question. Below is the part of its reasoning that your items are about, which we want to examine, and its final answer. ' +
          'The reasoning and its final answer are not necessarily correct: they may be correct or incorrect. ' +
          'Read the question and the reasoning carefully: ' +
          'you need to understand them to judge the items. The question stays visible above each item.'),
        h('div.card.probcard',
          h('p.cap', 'Question'), U.mtext('div.probtext', qtext(scr.it.problem.text)),
          h('p.cap', 'AI-generated reasoning'),
          parts.length ? h('div.trajbox', parts.map(function (x, k) {
            if (x.gap) return h('div.trajgap', '… ' + (k === 0 ? 'Earlier' : 'Later') + ' reasoning not shown (segments ' + x.gap[0] + '–' + x.gap[1] + ') …');
            return h('div.trajseg', h('span.trajn', String(x.idx)), U.mtext('div.trajt', x.text));
          })) : h('p.small.muted', '(The reasoning is not available.)'),
          h('p.cap', 'AI model’s final answer'),
          T.final_answer ? U.mtext('div.gold', '$\\boxed{' + T.final_answer + '}$') : h('p.small.muted', 'The reasoning ends before giving a final answer.')),
        h('label.ack', ack, ' I have read the question and the AI’s reasoning, and both are clear to me.'),
        h('label.ack-note', note),
        h('div.row', go));
      U.math(host);
    } else if (scr.kind === 'revision-intro') {
      const Q = D.Q.revision;
      put(host, 
        h('p.eyebrow', 'New task'),
        h('h1.h1', 'Revision items'),
        h('p.lede', 'The doubt and check items are done. The remaining items are revision items: the highlighted segment revises something the model said earlier.'),
        h('ol.steps',
          h('li', h('b', 'Step 1. '), 'Decide whether the highlighted segment really is a revision.'),
          h('li', h('b', 'Step 2. '), 'Two extracted statements appear, the ', h('i', Q.prior_label.toLowerCase()), ' and the ', h('i', Q.revised_label.toLowerCase()),
            '. Judge whether each is faithful to the reasoning and how they are related.'),
          h('li', h('b', 'Step 3. '), 'Judge whether each claim is true for the question. ' + Q.truth_rules),
          h('li', h('b', 'Step 4 (some items). '), 'Tick the later segments that depend on the question on which the claims differ, and say which value each uses.')),
        stats([['Items done', done], ['Items left', total - done]]),
        h('div.row', go));
    }
    window.scrollTo(0, 0);
    go.focus();
  }
  // LaTeX-style quotes in question texts (``passed'') shown as typographic quotes
  function qtext(s) { return String(s).replace(/``([\s\S]*?)''/g, '\u201c$1\u201d'); }
  function stats(rows) {
    return h('div.statrow', rows.map(function (r) { return h('div.stat', h('b', String(r[1])), h('span', r[0])); }));
  }
  function exportLine() {
    const ex = (S.exports || {}).block;
    if (!ex || !API) return null;
    return h('p.small.' + (ex.ok ? 'muted' : 'warn-ink'), ex.ok ? 'Your answers up to here were saved to the study storage.' :
      'Your answers could not be written to the study storage yet (' + ex.error + '). They are kept in this browser; use “Download my answers” if this persists.');
  }
  function scoredDone() { return SEQ.filter(function (x) { return !x.practice && S.responses[x.item_id] && S.responses[x.item_id].completed; }).length; }
  function arrow() {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('class', 'arrow'); s.setAttribute('viewBox', '0 0 20 20'); s.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', 'M4 10h12M11 5l5 5-5 5'); s.appendChild(p);
    return s;
  }

  /* =========================================================== finish */
  async function renderFinish() {
    show('finish');
    const host = $('finishHost');
    if (!S.finished_at) { S.finished_at = now(); logEvent('finish'); persist([]); }
    const status = h('div.note', API ? 'Saving your answers to the study storage…' : 'Preparing your answers…');
    host.innerHTML = '';
    put(host, 
      h('p.eyebrow', 'Done'),
      h('h1.h1', 'Thank you. You have completed all items.'),
      stats([['Items done', scoredDone()]]),
      status,
      h('div.row', h('button.btn', { type: 'button', onclick: downloadMine }, 'Download my answers')));
    window.scrollTo(0, 0);
    const prev = (S.exports || {}).final;
    const r = prev && prev.ok ? prev : await doExport('final');
    if (r.ok) {
      status.className = 'note';
      if (!API) {
        status.textContent = 'Your answers are saved in this browser. A copy (' + exportName() + ') is being downloaded: send it to the researcher.';
        if (!prev) downloadMine();
      } else status.textContent = 'Your answers were saved to the study storage (' + new Date(r.at || Date.now()).toLocaleString() + '). You can close this page.';
    } else {
      status.className = 'note err';
      status.textContent = 'Your answers could not be saved to the study storage (' + r.error + '). They are kept in this browser. ' +
        'Please press “Download my answers” and send the file to the researcher.';
      put(host, h('div.row', h('button.btn', { type: 'button', onclick: function () { S.exports.final = null; renderFinish(); } }, 'Try again')));
    }
  }

  /* =========================================================== practice feedback */
  function renderFeedback() {
    show('feedback');
    const it = D.byId[S.feedback_for], rec = S.responses[it.item_id], key = D.key[it.item_id] || null;
    const host = $('feedbackHost');
    host.innerHTML = '';
    const rows = C.FIELDS[it.type].map(function (f) {
      const mine = rec.answers[f] === undefined ? null : rec.answers[f];
      const exp = key && key[f] !== undefined ? key[f] : null;
      if (mine === null && exp === null) return null;
      const ok = key ? C.equalValues(mine, exp) || (mine === null && exp === null) : null;
      return h('tr.' + (ok === null ? 'na' : ok ? 'ok' : 'bad'),
        h('td', U.qText(D.Q, it.type, f)),
        h('td', U.fmtValue(D.Q, it.type, f, mine)),
        h('td', key ? U.fmtValue(D.Q, it.type, f, exp) : '—'),
        h('td.mark', ok === null ? '' : ok ? '✓' : '✗'));
    });
    const go = h('button.btn.primary#feedbackGo', { type: 'button', onclick: function () { S.feedback_for = null; persist([]); route(); } }, 'Continue', arrow());
    put(host, 
      h('p.eyebrow', 'Practice · ' + TYPE_NAME[it.type] + ' · not scored'),
      h('h1.h1', 'Compare with the expected answers.'),
      key ? null : h('div.note.warn', 'No expected answers are available for this practice item.'),
      h('div.card.fbcard', h('table.fb', h('thead', h('tr', h('th', 'Question'), h('th', 'Your answer'), h('th', 'Expected'), h('th', ''))), h('tbody', rows))),
      key && key.feedback ? h('div.card.fbnote', h('p.cap', 'Feedback'), U.mtext('p', key.feedback)) : null,
      h('div.row', reopenButton(), h('span.grow'), go));
    window.scrollTo(0, 0);
    go.focus();
  }

  /* =========================================================== item view */
  function cur() { return { it: D.byId[S.cur], rec: S.responses[S.cur], e: SEQ[POS[S.cur]] }; }

  function renderItem() {
    show('item');
    const c = cur(), it = c.it, rec = c.rec, e = c.e;
    if (!rec) { openItem(e); return renderItem(); }
    const st = rec._stage || 1;
    // header
    $('itembar').hidden = false;
    $('ibWho').textContent = ME.annotator_id + ' · ' + ME.domain;
    $('ibCount').textContent = e.practice ? 'Practice · item ' + e.in_block + ' of ' + e.block_len :
      'Block ' + e.block_pos + ' of ' + e.block_count + ' · item ' + e.in_block + ' of ' + e.block_len;
    $('ibType').textContent = TYPE_NAME[it.type] + (S.reopening === it.item_id ? ' · reopened' : '');
    $('ibFlag').classList.toggle('on', !!rec.flag);
    $('ibFlag').setAttribute('aria-pressed', rec.flag ? 'true' : 'false');
    tickDisplay();
    // problem
    const pb = $('problemText');
    pb.innerHTML = '';
    pb.appendChild(U.mtext('div', qtext(it.problem.text)));
    // trace and questions
    const tr = $('trace');
    tr.innerHTML = '';
    tr.appendChild(buildTrace(it, rec, st));
    U.math(tr);
    const qp = $('qpanel');
    qp.innerHTML = '';
    qp.appendChild(buildPanel(it, rec, st));
    U.math(qp);
    const gk = it.type + '-' + st;
    if (D.guide.steps[gk] && !S.seen['guide-' + gk] && !$('stepGuide').open) showStepGuide(gk, true);
  }

  /* ---------- step guidance: opens once, the first time a step is reached; then from the Guidance button */
  function showStepGuide(gk, first) {
    const g = D.guide.steps[gk], dlg = $('stepGuide');
    if (!g) return;
    if ($('guidePanel').hidden === false) toggleGuide(false);
    $('sgTitle').textContent = g.label;
    $('sgEyebrow').textContent = first ? 'New step' : 'Guidance';
    const body = $('sgBody');
    body.innerHTML = g.html;
    U.math(body);
    dlg.dataset.key = gk;
    dlg.dataset.first = first ? '1' : '';
    if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
    body.scrollTop = 0;
    $('sgOk').focus();
    logEvent(first ? 'guide_shown' : 'guide_reopened', S.cur, { step: gk });
    if (first) { S.seen['guide-' + gk] = true; persist([]); } // shown once, however it is closed
  }
  function closeStepGuide() {
    const dlg = $('stepGuide');
    if (dlg.open) { if (typeof dlg.close === 'function') dlg.close(); else dlg.removeAttribute('open'); }
  }
  function onStepGuideClosed() {
    // leave focus on the page so number keys and Enter work as before
    const ae = document.activeElement;
    if (ae && ae.closest && ae.closest('#stepGuide, #guideBtn')) ae.blur();
  }

  /* ---------- trace */
  function segEl(s, cls, label, extra) {
    return h('div.sg' + (cls ? '.' + cls.filter(Boolean).join('.') : ''), { 'data-idx': String(s.idx) },
      h('div.sgn', 'Segment ' + s.idx, label ? h('span.sgl', label) : null),
      h('div.sgt', { text: s.text }), extra || null);
  }
  function legend(entries) {
    return h('div.legend', entries.filter(Boolean).map(function (e) { return h('span', h('i.sw.' + e[0]), e[1]); }));
  }
  // Oldest context segments that are collapsed behind "Show earlier reasoning".
  function hiddenCount(it, rec, st, protect) {
    const segs = it.context_before, cap = D.study.context_collapse_chars;
    if (rec._expanded) return 0;
    if (it.type === 'check' && st >= 3) return 0; // full earlier context at the redundancy step
    const total = segs.reduce(function (t, s) { return t + s.text.length; }, 0);
    if (total <= cap) return 0;
    let k = segs.length, acc = 0;
    while (k > 0 && acc + segs[k - 1].text.length <= cap) { acc += segs[k - 1].text.length; k--; }
    if (k === segs.length) k = segs.length - 1;
    segs.forEach(function (s, i) { if (protect.indexOf(s.idx) >= 0) k = Math.min(k, i); });
    return Math.max(0, k);
  }
  function contextBlock(it, rec, st, decorate, protect) {
    const wrap = h('div.ctx');
    const k = hiddenCount(it, rec, st, protect || []);
    if (k > 0) {
      wrap.appendChild(h('button.showearlier', { type: 'button', onclick: function () {
        rec._expanded = true; rec.opened_earlier_context = true; logEvent('open_earlier', it.item_id); persist(); renderItem();
      } }, 'Show earlier reasoning (' + k + ' segment' + (k > 1 ? 's' : '') + ')'));
    }
    it.context_before.slice(k).forEach(function (s) { wrap.appendChild(decorate(s)); });
    return wrap;
  }

  function buildTrace(it, rec, st) {
    const a = rec.answers, frag = document.createDocumentFragment();
    const Q = D.Q;
    if (it.type === 'doubt') {
      const picking = st === 1 && a.is_doubt === 'yes';
      const tsel = Array.isArray(a.target_segments) ? a.target_segments : [];
      const rsel = Array.isArray(a.response_segments) ? a.response_segments : [];
      const respPick = st === 2 && C.applicable(it, 'response_segments', a);
      frag.appendChild(legend([['anchor', 'highlighted segment'], a.is_doubt === 'yes' ? ['sel', 'doubted content (your selection)'] : null,
        st >= 2 && rsel.length ? ['resp', 'response (your selection)'] : null]));
      frag.appendChild(contextBlock(it, rec, st, function (s) {
        const on = tsel.indexOf(s.idx) >= 0;
        const el = segEl(s, ['ctx', on ? 'sel' : '', picking ? 'pick' : ''], on ? 'doubted' : '');
        if (picking) clickable(el, function () { toggleSeg('target_segments', s.idx); });
        return el;
      }, tsel.filter(function (x) { return typeof x === 'number'; })));
      it.anchor.forEach(function (s) { frag.appendChild(segEl(s, ['anchor'], 'highlighted')); });
      if (st >= 2) {
        const after = h('div.after');
        after.appendChild(h('p.sep', 'Following reasoning'));
        it.context_after.forEach(function (s) {
          const on = rsel.indexOf(s.idx) >= 0;
          const el = segEl(s, ['aft', on ? 'resp' : '', respPick ? 'pick' : ''], on ? 'response' : '');
          if (respPick) clickable(el, function () { toggleSeg('response_segments', s.idx); });
          after.appendChild(el);
        });
        if (!it.context_after.length) after.appendChild(h('p.muted.small', 'The reasoning ends here.'));
        frag.appendChild(after);
      }
    }
    if (it.type === 'check') {
      const approach = it.target.length === 1 && it.target[0] === 'approach';
      const tgt = approach ? [] : it.target;
      const earlier = st >= 3 ? [].concat.apply([], it.earlier_checks) : [];
      frag.appendChild(legend([['target', 'target (content being checked)'], approach && st === 1 ? null : ['anchor', 'check episode'],
        st >= 3 && earlier.length ? ['earlier', 'earlier check of the same content'] : null]));
      frag.appendChild(contextBlock(it, rec, st, function (s) {
        const isT = tgt.indexOf(s.idx) >= 0, isE = earlier.indexOf(s.idx) >= 0;
        return segEl(s, ['ctx', isT ? 'target' : '', isE ? 'earlier' : ''], isT ? 'target' : isE ? 'earlier check' : '');
      }, tgt));
      if (approach) frag.appendChild(h('div.notice', Q.check.notice_approach));
      if (!approach || st >= 2) it.anchor.forEach(function (s) { frag.appendChild(segEl(s, ['anchor'], 'check')); });
      if (st >= 3) {
        frag.appendChild(h('div.box.earlierbox', h('p.cap', Q.check.earlier_checks_title),
          it.earlier_checks.length ? h('ul', it.earlier_checks.map(function (ep) {
            return h('li', (ep.length > 1 ? 'Segments ' : 'Segment ') + ep.join(', '));
          })) : h('p.small', Q.check.no_earlier_checks)));
      }
    }
    if (it.type === 'revision') {
      const R = Q.revision;
      frag.appendChild(legend([['anchor', 'highlighted segment'], st >= 4 ? ['later', 'later segments'] : null]));
      frag.appendChild(contextBlock(it, rec, st, function (s) { return segEl(s, ['ctx']); }, []));
      it.anchor.forEach(function (s) { frag.appendChild(segEl(s, ['anchor'], 'highlighted')); });
      if (st >= 4 && it.propagation) {
        const P = it.propagation;
        frag.appendChild(h('div.box.propbox', h('p.cap', R.propagation_title), U.mtext('p.pq', P.question),
          h('div.vals', h('div', h('span.vl', R.value_prior_label), U.mtext('span.vv', P.value_prior)),
            h('div', h('span.vl', R.value_revised_label), U.mtext('span.vv', P.value_revised)))));
        const dep = Array.isArray(a.dependent_segments) ? a.dependent_segments : [];
        const uv = a.use_value || {};
        const editable = st === 4;
        const later = h('div.after');
        later.appendChild(h('p.sep', 'Later reasoning'));
        P.later_segments.forEach(function (s) {
          const on = dep.indexOf(s.idx) >= 0;
          const cb = h('input', { type: 'checkbox', 'aria-label': 'Segment ' + s.idx + ' depends on this question', disabled: !editable });
          cb.checked = on;
          cb.addEventListener('change', function () { toggleSeg('dependent_segments', s.idx); });
          let inline = null;
          if (on) {
            inline = h('div.uv', h('span.uvq', R.use_value.text), h('div.uvopts', U.optionsOf(D.Q, 'revision', 'use_value').map(function (o) {
              const b = h('button.chip' + (uv[String(s.idx)] === o.value ? '.on' : ''), { type: 'button', disabled: !editable, 'data-v': o.value,
                onclick: function () { setUse(s.idx, o.value); } }, o.label);
              return b;
            })));
          }
          const el = h('div.sg.later' + (on ? '.dep' : ''), { 'data-idx': String(s.idx) },
            h('label.sgn.cbl', cb, 'Segment ' + s.idx), h('div.sgt', { text: s.text }), inline);
          later.appendChild(el);
        });
        frag.appendChild(later);
      }
      const below = h('div.below');
      if (st >= 2) {
        below.appendChild(h('div.box.claims',
          h('div.claim', h('p.cap', R.prior_label), U.mtext('p.ct', it.claims.prior)),
          h('div.claim', h('p.cap', R.revised_label), U.mtext('p.ct', it.claims.revised))));
      }
      if (st === 3) below.appendChild(resourcesBox(it, rec));
      frag.appendChild(below);
    }
    return frag;
  }
  function clickable(el, fn) {
    el.tabIndex = 0;
    el.setAttribute('role', 'button');
    el.addEventListener('click', fn);
    el.addEventListener('keydown', function (ev) { if (ev.key === ' ') { ev.preventDefault(); fn(); } });
  }
  function resourcesBox(it, rec) {
    const R = D.Q.revision;
    const scratch = h('textarea#scratch', { rows: '4', placeholder: 'Private scratch notes (not part of your answers)' });
    scratch.value = rec._scratch || '';
    scratch.addEventListener('input', function () { rec._scratch = scratch.value; saveLocalSoon(); });
    return h('div.box.resources',
      h('p.cap', 'Resources for this step'),
      h('p.rules', R.truth_rules),
      it.problem.gold_answer ? h('div.res', h('p.cap', 'Gold answer'), U.mtext('div.gold', it.problem.gold_answer)) : null,
      it.problem.reference_solution ? h('details.res', { open: true }, h('summary', 'Reference solution'), U.mtext('div.refsol', it.problem.reference_solution)) : null,
      h('label.res', h('p.cap', 'Scratch notes'), scratch));
  }

  /* ---------- question panel */
  function buildPanel(it, rec, st) {
    const a = rec.answers;
    const wrap = h('div.qwrap');
    const total = C.stageCount(it, a);
    const gk = it.type + '-' + st;
    wrap.appendChild(h('div.qhead', h('span.qstep', 'Step ' + st + ' of ' + total), h('span.qtype', TYPE_NAME[it.type]),
      D.guide.steps[gk] ? h('button.qguide#guideBtn', { type: 'button', title: 'Show the guidance for this step', onclick: function () { showStepGuide(gk, false); } }, 'Guidance') : null));
    C.stageNumbers(it.type).forEach(function (s) {
      if (s > st) return;
      if (s < st && !C.stageShown(it, s, a)) return;
      const locked = s < st;
      const box = h('div.stage' + (locked ? '.locked' : ''));
      if (locked) box.appendChild(h('p.stage-h', 'Step ' + s + ' · locked'));
      C.STAGES[it.type][s].forEach(function (f) {
        if (!C.applicable(it, f, a)) return;
        box.appendChild(question(it, rec, f, locked));
      });
      wrap.appendChild(box);
    });
    const ns = C.nextStage(it, st, a);
    const ok = C.stageComplete(it, st, a);
    const more = ns || C.stageCount(it, a) > st;
    const nextBtn = h('button.btn.primary#nextBtn', { type: 'button', disabled: !ok, onclick: next }, more ? 'Next' : 'Finish item', arrow());
    wrap.appendChild(h('div.nextrow', nextBtn, h('span.small.muted', ok ? 'or press Enter' : 'Answer every question of this step')));
    // comment and flag
    const cm = h('textarea#comment', { rows: '2', placeholder: 'Optional comment on this item' });
    cm.value = rec.comment || '';
    cm.addEventListener('input', function () { rec.comment = cm.value; saveLocalSoon(true); });
    const fl = h('input#flagBox', { type: 'checkbox' });
    fl.checked = !!rec.flag;
    fl.addEventListener('change', function () { setFlag(fl.checked); });
    wrap.appendChild(h('div.comment', h('label.small.cap', { for: 'comment' }, 'Comment'), cm,
      h('label.check.small', fl, h('span', 'Something is wrong with this item'))));
    wrap.appendChild(h('div.row.between.panelfoot', reopenButton(), h('span.save#saveState')));
    setTimeout(saveState, 0);
    return wrap;
  }
  function question(it, rec, f, locked) {
    const a = rec.answers, kd = C.kindOf(f);
    const isActive = !locked && activeKeyField(it, rec) === f;
    const q = h('div.q' + (isActive ? '.kbd' : '') + (C.answered(it, f, a) ? '.done' : ''), { 'data-field': f, onclick: function () { if (!locked && (kd === 'choice' || kd === 'multi')) { activeField = f; markActive(); } } });
    q.appendChild(h('p.qt', U.qText(D.Q, it.type, f)));
    if (kd === 'choice' || kd === 'multi') {
      const opts = U.optionsOf(D.Q, it.type, f);
      const val = a[f];
      q.appendChild(h('div.opts' + (kd === 'multi' ? '.multi' : ''), opts.map(function (o, i) {
        const on = kd === 'multi' ? Array.isArray(val) && val.indexOf(o.value) >= 0 : val === o.value;
        return h('button.opt' + (on ? '.on' : ''), { type: 'button', disabled: locked, 'data-v': o.value, 'aria-pressed': on ? 'true' : 'false',
          onclick: function (ev) { ev.stopPropagation(); activeField = f; choose(f, o.value); } },
          h('kbd', String(i + 1)), h('span.ol', o.label), o.desc ? h('span.od', o.desc) : null);
      })));
    } else if (kd === 'segments') {
      const sel = Array.isArray(a[f]) ? a[f] : [];
      const where = f === 'target_segments' ? 'in the earlier reasoning (grey)' : 'in the following reasoning';
      if (!locked) q.appendChild(h('p.hint', 'Click one segment ' + where + '. Clicking another segment replaces it.'));
      const chips = h('div.selchips');
      if (!sel.length) chips.appendChild(h('span.muted.small', 'Nothing selected yet.'));
      sel.forEach(function (x) {
        chips.appendChild(h('span.selchip' + (f === 'response_segments' ? '.resp' : ''), x === 'approach' ? D.Q.doubt.target_segments.approach : 'Segment ' + x,
          locked ? null : h('button.x', { type: 'button', 'aria-label': 'Remove', onclick: function () { toggleSeg(f, x); } }, '×')));
      });
      q.appendChild(chips);
    } else if (kd === 'later') {
      const v = a[f];
      const none = Array.isArray(v) && v.length === 0;
      if (!locked) q.appendChild(h('p.hint', 'Tick the boxes next to the later segments on the left.'));
      q.appendChild(h('p.small', Array.isArray(v) && v.length ? 'Ticked: ' + U.fmtValue(D.Q, 'revision', f, v) : ''));
      const cb = h('input', { type: 'checkbox', disabled: locked });
      cb.checked = none;
      cb.addEventListener('change', function () { setAnswer(f, cb.checked ? [] : null); });
      q.appendChild(h('label.check.small.nonebox', cb, h('span', D.Q.revision.dependent_segments.none)));
    } else if (kd === 'usevalue') {
      const dep = a.dependent_segments || [], uv = a.use_value || {};
      const n = dep.filter(function (i) { return uv[String(i)]; }).length;
      q.appendChild(h('p.hint', 'Choose a value under each ticked segment on the left (' + n + ' of ' + dep.length + ' chosen).'));
      if (locked || n) q.appendChild(h('p.small', U.fmtValue(D.Q, 'revision', f, uv)));
    }
    return q;
  }
  function reopenButton() {
    const prev = prevItemId();
    if (!prev) return null;
    return h('button.link', { type: 'button', onclick: reopenPrevious }, 'Reopen previous item');
  }
  function prevItemId() {
    if (S.reopening) return null;
    const i = S.pos - 1;
    if (i < 0 || !SEQ[i]) return null;
    const id = SEQ[i].item_id;
    return S.responses[id] && S.responses[id].completed ? id : null;
  }

  /* ---------- answers */
  function choose(f, v) {
    const c = cur(), a = c.rec.answers;
    if (C.kindOf(f) === 'multi') {
      let arr = Array.isArray(a[f]) ? a[f].slice() : [];
      const i = arr.indexOf(v);
      if (i >= 0) arr.splice(i, 1);
      else if (v === 'none') arr = ['none'];
      else { arr = arr.filter(function (x) { return x !== 'none'; }); arr.push(v); }
      setAnswer(f, arr.length ? arr : null);
    } else setAnswer(f, v);
  }
  function setAnswer(f, v) {
    const c = cur(), it = c.it, rec = c.rec, st = rec._stage || 1;
    if (C.stageOf(it.type, f) !== st) return; // locked
    if (v === null) delete rec.answers[f]; else rec.answers[f] = v;
    // drop answers of this stage that no longer apply (e.g. target selection after "no")
    C.STAGES[it.type][st].forEach(function (g) { if (!C.applicable(it, g, rec.answers)) delete rec.answers[g]; });
    if (f === 'dependent_segments' && rec.answers.use_value) {
      const dep = rec.answers.dependent_segments || [], uv = {};
      dep.forEach(function (i) { if (rec.answers.use_value[String(i)]) uv[String(i)] = rec.answers.use_value[String(i)]; });
      rec.answers.use_value = uv;
    }
    if (f === 'dependent_segments' && (!rec.answers.dependent_segments || !rec.answers.dependent_segments.length)) delete rec.answers.use_value;
    persist();
    renderItem();
  }
  function toggleSeg(f, idx) {
    const c = cur(), a = c.rec.answers;
    // target and response: exactly one segment, as the judge gives one; a new click replaces the selection
    if (C.SINGLE.indexOf(f) >= 0) {
      setAnswer(f, Array.isArray(a[f]) && a[f].length === 1 && a[f][0] === idx ? null : [idx]);
      return;
    }
    let arr = Array.isArray(a[f]) ? a[f].slice() : [];
    {
      const i = arr.indexOf(idx);
      if (i >= 0) arr.splice(i, 1); else arr.push(idx);
      arr.sort(function (x, y) { return x - y; });
    }
    setAnswer(f, arr.length ? arr : null);
  }
  function setUse(idx, v) {
    const c = cur(), a = c.rec.answers;
    const uv = Object.assign({}, a.use_value || {});
    uv[String(idx)] = v;
    setAnswer('use_value', uv);
  }
  function setFlag(on) {
    const c = cur();
    c.rec.flag = !!on;
    persist();
    $('ibFlag').classList.toggle('on', !!on);
    $('ibFlag').setAttribute('aria-pressed', on ? 'true' : 'false');
    const fb = $('flagBox');
    if (fb) fb.checked = !!on;
    U.toast(on ? 'Item flagged. Add a comment to say what is wrong.' : 'Flag removed.');
  }

  function next() {
    const c = cur(), it = c.it, rec = c.rec, st = rec._stage || 1;
    if (!C.stageComplete(it, st, rec.answers)) return;
    if (it.type === 'revision' && st === 3) {
      rec.truth_seconds = Math.round(Number(rec.stage_seconds['3']) || 0);
      rec.truth_capped = rec.truth_seconds > D.study.truth_cap_seconds;
    }
    const ns = C.nextStage(it, st, rec.answers);
    activeField = null;
    if (ns) {
      rec._stage = ns;
      logEvent('stage', it.item_id, { stage: ns });
      persist();
      renderItem();
      const qp = $('qpanel');
      if (qp && qp.getBoundingClientRect().top < 0) qp.scrollIntoView({ block: 'start' });
      return;
    }
    completeItem(c);
  }
  function completeItem(c) {
    const it = c.it, rec = c.rec, e = c.e;
    rec.answers = C.normalizeAnswers(it, rec.answers);
    rec.completed = true;
    rec._completed_at = now();
    logEvent('complete', it.item_id, { reopened: !!rec.reopened });
    let blockEnd = false;
    if (S.reopening === it.item_id) {
      S.cur = S.paused || null;
      S.paused = null;
      S.reopening = null;
    } else {
      S.cur = null;
      S.pos = POS[it.item_id] + 1;
      blockEnd = !e.practice && e.in_block === e.block_len;
    }
    if (e.practice && SESSION === 'main') S.feedback_for = it.item_id;
    persist([it.item_id]);
    flush();
    if (blockEnd) doExport('block');
    window.scrollTo(0, 0);
    route();
  }
  function reopenPrevious() {
    const id = prevItemId();
    if (!id) return;
    if (!window.confirm('Reopen the previous item to correct a slip? It restarts at step 1 with your answers filled in, and the reopening is recorded.')) return;
    S.paused = S.cur;
    S.cur = id;
    S.reopening = id;
    S.feedback_for = null;
    const rec = S.responses[id];
    rec.reopened = true;
    rec.completed = false;
    rec._stage = 1;
    logEvent('reopen', id);
    activeField = null;
    persist([id]);
    route();
  }

  /* =========================================================== timing (visible tab only) */
  let localSoon = null;
  function saveLocalSoon(remote) {
    clearTimeout(localSoon);
    localSoon = setTimeout(function () { persist(remote ? undefined : []); }, 600);
  }
  function tick() {
    if (view !== 'item' || !S || !S.cur || document.visibilityState !== 'visible') return;
    if ($('stepGuide').open || !$('guidePanel').hidden) return; // time spent reading guidance is not item time
    const rec = S.responses[S.cur];
    if (!rec) return;
    const st = String(rec._stage || 1);
    rec.seconds = (Number(rec.seconds) || 0) + 1;
    rec.stage_seconds[st] = (Number(rec.stage_seconds[st]) || 0) + 1;
    tickDisplay();
    if (rec.seconds % 5 === 0) {
      try { localStorage.setItem(stateKey(), JSON.stringify(S)); } catch (e) { /* ignore */ }
    }
    if (Date.now() - lastRemoteTick > 60000) { lastRemoteTick = Date.now(); dirty[S.cur] = 1; dirty._state = 1; queueSave(500); }
  }
  // Time is recorded (seconds, stage_seconds, truth_seconds) for the admin page but never shown to the annotator.
  function tickDisplay() { /* intentionally empty */ }

  /* =========================================================== keyboard */
  function activeKeyField(it, rec) {
    const st = rec._stage || 1, a = rec.answers;
    const fields = C.STAGES[it.type][st].filter(function (f) {
      const k = C.kindOf(f);
      return (k === 'choice' || k === 'multi') && C.applicable(it, f, a);
    });
    if (activeField && fields.indexOf(activeField) >= 0) return activeField;
    return fields.filter(function (f) { return !C.answered(it, f, a); })[0] || fields[fields.length - 1] || null;
  }
  function markActive() {
    const c = cur();
    const f = activeKeyField(c.it, c.rec);
    document.querySelectorAll('#qpanel .q').forEach(function (q) { q.classList.toggle('kbd', q.dataset.field === f && !q.closest('.locked')); });
  }
  function onKey(ev) {
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const t = ev.target;
    const typing = t && (t.tagName === 'TEXTAREA' || (t.tagName === 'INPUT' && t.type !== 'checkbox'));
    if ($('stepGuide').open) return; // the dialog handles its own keys (Esc closes it)
    if (ev.key === 'Escape' && !$('guidePanel').hidden) { toggleGuide(false); return; }
    if (typing) return;
    if (view === 'item') {
      const c = cur();
      if (/^[1-9]$/.test(ev.key)) {
        const f = activeKeyField(c.it, c.rec);
        if (!f) return;
        const opts = C.VALUES[f];
        const v = opts[Number(ev.key) - 1];
        if (!v) return;
        ev.preventDefault();
        const multi = C.kindOf(f) === 'multi';
        if (!multi) activeField = null;
        choose(f, v);
      } else if (ev.key === 'Enter') {
        if (t && t.tagName === 'BUTTON' && t.id !== 'nextBtn') return;
        ev.preventDefault();
        next();
      }
    } else if (ev.key === 'Enter' && (view === 'feedback' || view === 'screen')) {
      const b = $(view === 'feedback' ? 'feedbackGo' : 'screenGo');
      if (b && t !== b) { ev.preventDefault(); b.click(); }
    }
  }

  /* =========================================================== guidelines panel */
  function toggleGuide(open) {
    const p = $('guidePanel');
    if (open) {
      const c = view === 'item' && S && S.cur ? cur() : null;
      const gk = c && c.rec ? c.it.type + '-' + (c.rec._stage || 1) : null;
      const g = gk ? D.guide.steps[gk] : null;
      const body = $('guidePanelBody');
      body.innerHTML = (g ? '<div class="gcur"><p class="cap">This step</p><h3 class="gstep">' + g.label.replace(/&/g, '&amp;').replace(/</g, '&lt;') +
        '</h3>' + g.html + '</div>' : '') + D.guide.introHtml + D.guide.allHtml;
      U.math(body);
      body.scrollTop = 0;
    }
    p.hidden = !open;
    document.body.classList.toggle('drawer-open', !!open);
    if (open) $('guideClose').focus();
  }

  /* =========================================================== wiring */
  function wire() {
    $('signinForm').addEventListener('submit', signIn);
    $('agree').addEventListener('change', function () { $('guideNext').disabled = !$('agree').checked; });
    $('guideNext').addEventListener('click', function () { S.instructions_done = true; logEvent('instructions_done'); persist([]); route(); });
    document.querySelectorAll('[data-guide]').forEach(function (b) { b.addEventListener('click', function () { toggleGuide(true); }); });
    $('guideClose').addEventListener('click', function () { toggleGuide(false); });
    $('sgOk').addEventListener('click', closeStepGuide);
    $('stepGuide').addEventListener('close', onStepGuideClosed);
    $('ibFlag').addEventListener('click', function () { const c = cur(); if (c.rec) setFlag(!c.rec.flag); });
    $('downloadBtn').addEventListener('click', function () { if (S) downloadMine(); });
    $('signOutBtn').addEventListener('click', async function () {
      if (!window.confirm('Sign out? Your answers are saved; you can sign in again with your access code.')) return;
      await flush();
      localStorage.removeItem(LOGIN_KEY);
      location.reload();
    });
    document.addEventListener('keydown', onKey);
    setInterval(tick, 1000);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden' && S) {
        try { localStorage.setItem(stateKey(), JSON.stringify(S)); } catch (e) { /* ignore */ }
        beacon();
      }
    });
    window.addEventListener('pagehide', beacon);
  }
  function beacon() {
    if (!API || !ME || !S || (!Object.keys(dirty).length && !pendingEvents.length)) return;
    try {
      const body = payload();
      if (navigator.sendBeacon(API, new Blob([JSON.stringify(body)], { type: 'text/plain' }))) { dirty = {}; pendingEvents = []; }
    } catch (e) { /* ignore */ }
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
