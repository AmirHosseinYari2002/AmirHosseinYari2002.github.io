/* TRACE · Task C — admin page: progress, completeness, blind adjudication, gold export. */
(function () {
  'use strict';
  const C = window.TaskC, U = window.TaskUI, h = U.h;
  const CFG = window.TASK_CONFIG || {};
  const API = String(CFG.apiUrl || '').trim();
  const FILES = Object.assign({ items: 'data/items.json', assignments: 'data/assignments.json', questions: 'data/questions.json' }, CFG.files || {});
  const PLANNED = { doubt: 180, check: 180, revision: 300, propagation: 150 }; // seconds (Section 2)
  const TYPE_NAME = { doubt: 'Doubt', check: 'Check', revision: 'Revision' };

  let D = null, CODE = null, SES = 'main';
  const DATA = { 'main': {}, 'scored-test': {} }; // session -> annotator_id -> {ex, source, last, finished}
  let ADJ = null;
  let refreshT = null;
  const $ = function (id) { return document.getElementById(id); };

  async function boot() {
    try {
      const r = await Promise.all([U.loadItems(FILES.items), U.fetchJson(FILES.assignments), U.fetchJson(FILES.questions)]);
      D = r[0]; D.assignments = r[1]; D.Q = r[2];
    } catch (e) {
      $('gate').appendChild(h('div.note.err.errlist', h('p', 'The study files could not be loaded:'),
        h('ul', ((e && e.problems) || [String(e.message || e)]).map(function (l) { return h('li', l); }))));
      return;
    }
    $('gateForm').addEventListener('submit', unlock);
    const saved = sessionStorage.getItem('taskc:admin');
    if (saved) { $('adminCode').value = saved; unlock(); }
  }

  async function unlock(ev) {
    if (ev) ev.preventDefault();
    const code = $('adminCode').value.trim();
    const note = $('gateNote');
    note.hidden = true;
    if (await U.sha256Hex(D.assignments.admin_salt + ':' + code) !== D.assignments.admin_code_sha256) {
      note.textContent = 'Wrong admin code.'; note.hidden = false; sessionStorage.removeItem('taskc:admin'); return;
    }
    CODE = code;
    sessionStorage.setItem('taskc:admin', code);
    $('gate').hidden = true; $('main').hidden = false; $('adminNav').hidden = false;
    wire();
    renderFiles();
    renderAll();
    if (API) loadServer();
    else $('dataNote').textContent = 'Local-only mode (no apiUrl in config.js): load the annotators’ export files (DEMO1.json, …).';
  }

  function wire() {
    document.querySelectorAll('input[name=ses]').forEach(function (r) {
      r.addEventListener('change', function () { SES = r.value; ADJ = null; $('adjWork').hidden = true; renderAll(); if (API) loadServer(); });
    });
    $('loadServer').disabled = !API;
    $('loadServer').title = API ? '' : 'No apiUrl in config.js';
    $('loadServer').addEventListener('click', loadServer);
    $('fileIn').addEventListener('change', loadFiles);
    $('autoRefresh').addEventListener('change', function () {
      clearInterval(refreshT);
      if ($('autoRefresh').checked && API) refreshT = setInterval(loadServer, 60000);
    });
    $('lockBtn').addEventListener('click', function () { sessionStorage.removeItem('taskc:admin'); location.reload(); });
    document.querySelectorAll('[data-jump]').forEach(function (b) { b.addEventListener('click', function () { $(b.dataset.jump).scrollIntoView({ behavior: 'smooth' }); }); });
    if (API) {
      $('driveHost').hidden = false;
      $('driveSave').addEventListener('click', async function () {
        const r = await U.api(API, { action: 'admin_set_drive', admin_code: CODE, folder: $('driveIn').value });
        $('driveNote').textContent = r && r.ok ? 'Saved: exports go to this folder.' : 'Not saved: ' + (r && (r.detail || r.error));
      });
      U.api(API, { action: 'admin_ping', admin_code: CODE }).then(function (r) {
        if (r && r.ok && r.drive_folder) $('driveNote').textContent = 'Current folder id: ' + r.drive_folder;
        if (r && !r.ok) $('dataNote').textContent = 'The server refused the admin code (' + r.error + '). Check that Assignments.gs matches assignments.json.';
      }).catch(function () { /* shown by loadServer */ });
    }
  }

  /* ============================================================ data */
  async function loadServer() {
    if (!API) return;
    $('dataNote').textContent = 'Loading from the server…';
    try {
      const r = await U.api(API, { action: 'admin_progress', admin_code: CODE, session: SES }, 60000);
      if (!r || !r.ok) throw new Error(r && (r.detail || r.error) || 'no response');
      const recs = {};
      r.responses.forEach(function (x) { (recs[x._annotator_id] = recs[x._annotator_id] || {})[x.item_id] = x; });
      r.sessions.forEach(function (s) {
        const mine = recs[s.annotator_id] || {};
        const ex = C.buildExport({ annotator_id: s.annotator_id, domain: s.domain, study_id: s.study_id, items_version: s.items_version,
          items_sha256: s.items_sha256, platform_version: s.platform_version, started_at: s.started_at, exported_at: r.server_time }, mine, D.byId);
        let last = s.server_updated;
        Object.keys(mine).forEach(function (k) { if (String(mine[k]._server_updated) > String(last)) last = mine[k]._server_updated; });
        DATA[SES][s.annotator_id] = { ex: ex, source: 'server', last: last, finished: s.finished_at || '',
          exports: r.exports.filter(function (e) { return e.annotator_id === s.annotator_id; }) };
      });
      $('dataNote').textContent = 'Loaded from the server at ' + new Date().toLocaleTimeString() + ' · ' + r.sessions.length + ' annotator session(s).';
    } catch (e) {
      $('dataNote').textContent = 'Could not load from the server: ' + (e.message || e);
    }
    renderAll();
  }
  async function loadFiles() {
    const files = Array.prototype.slice.call($('fileIn').files || []);
    const msgs = [];
    for (const f of files) {
      try {
        const ex = JSON.parse(await f.text());
        const problems = C.validateExport(ex, D.byId);
        if (ex.items_sha256 && ex.items_sha256 !== D.sha256) problems.unshift('it was made on a different items.json (items_sha256 differs)');
        DATA[SES][ex.annotator_id] = { ex: ex, source: 'file ' + f.name, last: ex.exported_at, finished: '' };
        msgs.push(f.name + ' → ' + ex.annotator_id + (problems.length ? ' (warning: ' + problems.slice(0, 3).join('; ') + (problems.length > 3 ? '; …' : '') + ')' : ' ✓'));
      } catch (e) { msgs.push(f.name + ': not a valid export (' + e.message + ')'); }
    }
    $('fileIn').value = '';
    $('dataNote').textContent = 'Loaded into the ' + (SES === 'main' ? 'study' : 'test-mode') + ' session: ' + msgs.join(' · ');
    if (ADJ) openAdj(ADJ.domain); else renderAll();
  }

  /* ============================================================ derived */
  function annotators() {
    const list = (D.assignments.annotators || []).map(function (a) { return { annotator_id: a.annotator_id, domain: a.domain, seed: a.seed }; });
    Object.keys(DATA[SES]).forEach(function (id) {
      if (!list.some(function (a) { return a.annotator_id === id; })) list.push({ annotator_id: id, domain: DATA[SES][id].ex.domain, seed: 0, extra: true });
    });
    return list;
  }
  function domains() {
    const out = [];
    annotators().forEach(function (a) { if (out.indexOf(a.domain) < 0) out.push(a.domain); });
    return out;
  }
  function seq(a) { return C.buildSequence(D.items, a.domain, a.seed, SES === 'scored-test'); }
  function scoredItems(domain) {
    return C.buildSequence(D.items, domain, 0, SES === 'scored-test').filter(function (e) { return !e.practice; })
      .map(function (e) { return D.byId[e.item_id]; }).sort(function (x, y) { return x.block - y.block || (x.item_id < y.item_id ? -1 : 1); });
  }
  function respMap(id) {
    const d = DATA[SES][id];
    const m = {};
    if (d) d.ex.responses.forEach(function (r) { m[r.item_id] = r; });
    return m;
  }
  function finishedAll(id, domain) {
    const m = respMap(id);
    const items = scoredItems(domain);
    return items.length > 0 && items.every(function (it) { return m[it.item_id] && m[it.item_id].completed; });
  }

  /* ============================================================ render */
  function renderAll() {
    renderProgress();
    renderCompleteness();
    renderAdjDomains();
  }

  function renderProgress() {
    const t = $('progressTable');
    t.innerHTML = '';
    t.appendChild(h('thead', h('tr', ['Annotator', 'Domain', 'Practice', 'Doubt', 'Check', 'Revision', 'Time worked', 'Median per item (D / K / R)',
      'Flags · reopened', 'Last activity', 'Projected', 'Export'].map(function (x) { return h('th', x); }))));
    const tb = h('tbody');
    annotators().forEach(function (a) {
      const d = DATA[SES][a.annotator_id];
      const s = seq(a);
      const m = respMap(a.annotator_id);
      const cnt = function (pred) {
        const all = s.filter(pred);
        return all.filter(function (e) { return m[e.item_id] && m[e.item_id].completed; }).length + ' / ' + all.length;
      };
      const done = function (e) { return m[e.item_id] && m[e.item_id].completed; };
      const med = {};
      ['doubt', 'check', 'revision'].forEach(function (ty) {
        const xs = s.filter(function (e) { return !e.practice && e.type === ty && done(e); }).map(function (e) { return m[e.item_id].seconds; });
        med[ty] = { v: C.median(xs), n: xs.length };
      });
      let left = 0;
      s.filter(function (e) { return !e.practice && !done(e); }).forEach(function (e) {
        const it = D.byId[e.item_id];
        const own = med[e.type];
        let est = own.n >= 3 ? own.v : PLANNED[e.type] + (it.type === 'revision' && it.propagation ? PLANNED.propagation : 0);
        if (m[e.item_id]) est = Math.max(0, est - (m[e.item_id].seconds || 0));
        left += est;
      });
      const worked = Object.keys(m).reduce(function (x, k) { return x + (m[k].seconds || 0); }, 0);
      const flags = Object.keys(m).filter(function (k) { return m[k].flag; }).length, reo = Object.keys(m).filter(function (k) { return m[k].reopened; }).length;
      const allDone = s.length && s.every(done);
      const finishAt = new Date(Date.now() + left * 1000);
      tb.appendChild(h('tr',
        h('td', h('b', a.annotator_id), a.extra ? h('span.small.muted', ' (not in assignments.json)') : null),
        h('td', a.domain),
        h('td', cnt(function (e) { return e.practice; })),
        h('td', cnt(function (e) { return !e.practice && e.type === 'doubt'; })),
        h('td', cnt(function (e) { return !e.practice && e.type === 'check'; })),
        h('td', cnt(function (e) { return !e.practice && e.type === 'revision'; })),
        h('td', d ? C.fmtDuration(worked) : '—'),
        h('td', ['doubt', 'check', 'revision'].map(function (ty) { return med[ty].v === null ? '—' : C.fmtClock(med[ty].v); }).join(' / ')),
        h('td', d ? flags + ' · ' + reo : '—'),
        h('td', d ? fmtTime(d.last) : h('span.muted', 'no data')),
        h('td', !d ? '—' : allDone ? h('span.ok', 'finished') : C.fmtDuration(left) + ' left · ~' + finishAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })),
        h('td', d ? h('button.btn.sm', { type: 'button', onclick: function () { U.download(a.annotator_id + (SES === 'scored-test' ? '.scored-test' : '') + '.json', d.ex); } }, 'Download') : '—')));
    });
    t.appendChild(tb);
  }
  function fmtTime(s) { if (!s) return '—'; const d = new Date(s); return isNaN(d) ? String(s) : d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); }

  function renderCompleteness() {
    const host = $('completeHost');
    host.innerHTML = '';
    domains().forEach(function (dom) {
      const who = annotators().filter(function (a) { return a.domain === dom; });
      const items = scoredItems(dom);
      const missing = items.filter(function (it) { return who.some(function (a) { const r = respMap(a.annotator_id)[it.item_id]; return !(r && r.completed); }); });
      const card = h('div.card.pad.domcard', h('h3', dom + ' · ' + items.length + ' scored items · annotators ' + who.map(function (a) { return a.annotator_id; }).join(', ')));
      const noData = who.filter(function (a) { return !DATA[SES][a.annotator_id]; });
      if (noData.length) card.appendChild(h('p.small.warn-ink', 'No data loaded for ' + noData.map(function (a) { return a.annotator_id; }).join(', ') + '.'));
      if (!missing.length) card.appendChild(h('p.ok', 'Every item is completed by every annotator of this domain.'));
      else {
        card.appendChild(h('p.small', missing.length + ' item(s) not completed by all annotators:'));
        card.appendChild(h('table.adm.compact', h('thead', h('tr', h('th', 'Item'), h('th', 'Type'), h('th', 'Block'), h('th', 'Completed by'))),
          h('tbody', missing.map(function (it) {
            const by = who.filter(function (a) { const r = respMap(a.annotator_id)[it.item_id]; return r && r.completed; }).map(function (a) { return a.annotator_id; });
            return h('tr', h('td', it.item_id), h('td', it.type), h('td', SES === 'scored-test' && it.practice ? 'test' : String(it.block)), h('td', by.length ? by.join(', ') : h('span.muted', 'nobody')));
          }))));
      }
      host.appendChild(card);
    });
  }

  /* ============================================================ adjudication */
  function pairOf(dom) { return annotators().filter(function (a) { return a.domain === dom && !a.extra; }).slice(0, 2); }
  function decisionsKey(dom) { return 'taskc:adj:' + D.study.study_id + ':' + SES + ':' + dom; }
  function swapKey(dom) { return 'taskc:adjxy:' + D.study.study_id + ':' + SES + ':' + dom; }
  function loadLocal(k) { try { return JSON.parse(localStorage.getItem(k) || '{}') || {}; } catch (e) { return {}; } }

  function renderAdjDomains() {
    const host = $('adjDomains');
    host.innerHTML = '';
    domains().forEach(function (dom) {
      const pair = pairOf(dom);
      const ready = pair.length === 2 && pair.every(function (a) { return finishedAll(a.annotator_id, dom); });
      const card = h('div.card.pad.domcard');
      card.appendChild(h('h3', dom));
      if (pair.length < 2) card.appendChild(h('p.small.muted', 'This domain needs two annotators.'));
      else if (!ready) card.appendChild(h('p.small.muted', 'Not available yet: both annotators must complete every scored item (see Completeness).'));
      else {
        const st = adjStats(dom, pair);
        card.appendChild(h('p.small', st.items + ' items · ' + st.disputed + ' with a disagreement · ' + st.pending + ' question(s) still to decide.'));
        card.appendChild(h('div.row',
          h('button.btn.primary', { type: 'button', onclick: function () { openAdj(dom); } }, 'Open adjudication'),
          goldButtons(dom, pair, st)));
      }
      host.appendChild(card);
    });
  }
  function answersFor(id) {
    const m = respMap(id), out = {};
    Object.keys(m).forEach(function (k) { out[k] = m[k].answers; });
    return out;
  }
  function adjStats(dom, pair) {
    const items = scoredItems(dom), A = answersFor(pair[0].annotator_id), B = answersFor(pair[1].annotator_id);
    const dec = loadLocal(decisionsKey(dom));
    let disputed = 0, pending = 0;
    const resolved = {};
    items.forEach(function (it) {
      const base = C.resolveItem(it, A[it.item_id], B[it.item_id], {});
      if (base.pending.length) disputed++;
      const r = C.resolveItem(it, A[it.item_id], B[it.item_id], dec[it.item_id] || {});
      resolved[it.item_id] = r;
      pending += r.pending.length;
    });
    return { items: items.length, disputed: disputed, pending: pending, resolved: resolved, itemList: items };
  }
  function goldButtons(dom, pair, st) {
    const name = dom + (SES === 'scored-test' ? '.scored-test' : '') + '.json';
    const meta = { domain: dom, study_id: D.study.study_id, items_version: D.study.items_version, items_sha256: D.sha256 };
    const make = function () { return C.buildGold(meta, st.itemList, st.resolved); };
    const btns = [h('button.btn', { type: 'button', disabled: st.pending > 0, title: st.pending ? 'Decide every open question first' : '',
      onclick: function () { U.download(name, make()); } }, 'Download gold/' + name)];
    if (st.pending > 0) btns.push(h('button.link', { type: 'button', onclick: function () { U.download(name.replace('.json', '.draft.json'), make()); } }, 'download a draft (' + st.pending + ' open)'));
    if (API) btns.push(h('button.btn', { type: 'button', disabled: st.pending > 0, onclick: async function (ev) {
      const b = ev.currentTarget; b.disabled = true;
      const r = await U.api(API, { action: 'admin_save_gold', admin_code: CODE, session: SES, gold: make() });
      U.toast(r && r.ok ? 'Gold saved to Drive.' : 'Not saved: ' + (r && r.error));
      b.disabled = false;
    } }, 'Save gold to Drive'));
    return btns;
  }

  async function openAdj(dom) {
    const pair = pairOf(dom);
    const swap = loadLocal(swapKey(dom));
    const items = scoredItems(dom);
    let changed = false;
    items.forEach(function (it) { if (swap[it.item_id] === undefined) { swap[it.item_id] = Math.random() < 0.5; changed = true; } });
    if (changed) localStorage.setItem(swapKey(dom), JSON.stringify(swap));
    const dec = loadLocal(decisionsKey(dom));
    if (API) {
      try {
        const r = await U.api(API, { action: 'admin_adj_load', admin_code: CODE, session: SES, domain: dom });
        if (r && r.ok) {
          r.decisions.sort(function (a, b) { return String(a.ts) < String(b.ts) ? -1 : 1; }).forEach(function (d) {
            const cur = (dec[d.item_id] || {})[d.field];
            if (cur && String(cur.ts || '') > String(d.ts)) return;
            dec[d.item_id] = dec[d.item_id] || {};
            if (d.cleared) delete dec[d.item_id][d.field];
            else dec[d.item_id][d.field] = { value: d.value, note: d.note || '', ts: d.ts };
          });
          localStorage.setItem(decisionsKey(dom), JSON.stringify(dec));
        }
      } catch (e) { U.toast('Could not load saved decisions from the server; using this browser’s copy.'); }
    }
    const A = answersFor(pair[0].annotator_id), B = answersFor(pair[1].annotator_id);
    ADJ = { domain: dom, items: items, A: A, B: B, swap: swap, dec: dec, cur: null, draft: {}, editField: null };
    const disputed = items.filter(function (it) { return C.resolveItem(it, A[it.item_id], B[it.item_id], {}).pending.length; });
    ADJ.queue = disputed;
    ADJ.cur = (disputed.filter(function (it) { return resolve(it).pending.length; })[0] || disputed[0] || {}).item_id || null;
    $('adjWork').hidden = false;
    renderAdj();
    $('adjWork').scrollIntoView({ behavior: 'smooth' });
  }
  function XY(it) {
    const a = ADJ.A[it.item_id], b = ADJ.B[it.item_id];
    return ADJ.swap[it.item_id] ? { x: b, y: a } : { x: a, y: b };
  }
  function resolve(it) { const p = XY(it); return C.resolveItem(it, p.x, p.y, ADJ.dec[it.item_id] || {}); }

  function saveDecision(it, field, value, note) {
    const d = ADJ.dec[it.item_id] = ADJ.dec[it.item_id] || {};
    const ts = new Date().toISOString();
    if (value === null) delete d[field]; else d[field] = { value: value, note: note || '', ts: ts };
    localStorage.setItem(decisionsKey(ADJ.domain), JSON.stringify(ADJ.dec));
    if (API) {
      U.api(API, { action: 'admin_adj_save', admin_code: CODE, session: SES, domain: ADJ.domain,
        decisions: [{ item_id: it.item_id, field: field, value: value, note: note || '' }] })
        .then(function (r) { if (!r || !r.ok) U.toast('Decision kept in this browser; the server did not save it.'); })
        .catch(function () { U.toast('Decision kept in this browser; the server could not be reached.'); });
    }
    delete ADJ.draft[field];
    if (ADJ.editField === field) ADJ.editField = null;
    renderAdj();
    renderAdjDomains();
  }

  function renderAdj() {
    const host = $('adjWork');
    host.innerHTML = '';
    const bar = h('div.row.between.adjbar', h('h3', 'Adjudication · ' + ADJ.domain + (SES === 'scored-test' ? ' · test mode' : '')),
      h('button.btn.sm', { type: 'button', onclick: function () { ADJ = null; host.hidden = true; renderAdjDomains(); } }, 'Close'));
    host.appendChild(bar);
    if (!ADJ.queue.length) { host.appendChild(h('p.ok', 'The two annotators agree on every question of every item. The gold file needs no decisions.')); return; }
    const list = h('div.adjlist.card');
    ADJ.queue.forEach(function (it, i) {
      const r = resolve(it);
      list.appendChild(h('button.adjitem' + (it.item_id === ADJ.cur ? '.on' : '') + (r.pending.length ? '' : '.done'), { type: 'button',
        onclick: function () { ADJ.cur = it.item_id; ADJ.draft = {}; ADJ.editField = null; renderAdj(); } },
        h('span', (i + 1) + '. ' + it.item_id), h('span.small', TYPE_NAME[it.type] + ' · ' + (r.pending.length ? r.pending.length + ' open' : 'decided'))));
    });
    const it = D.byId[ADJ.cur];
    const grid = h('div.adjgrid', list, it ? adjItem(it) : h('p', 'Choose an item.'));
    host.appendChild(grid);
    U.math(host);
  }

  function adjItem(it) {
    const p = XY(it), r = resolve(it), base = C.resolveItem(it, p.x, p.y, {});
    const disputedFields = base.pending.map(function (q) { return q.field; });
    // fields still open now, and fields decided by the adjudicator (so that a decision can be changed)
    const cards = [];
    C.FIELDS[it.type].forEach(function (f) {
      if (f === 'use_value') {
        const open = r.pending.filter(function (q) { return q.field.indexOf('use_value.') === 0; });
        const decided = Object.keys(ADJ.dec[it.item_id] || {}).filter(function (k) { return k.indexOf('use_value.') === 0 && (r.final.dependent_segments || []).indexOf(Number(k.split('.')[1])) >= 0; });
        open.forEach(function (q) { cards.push(card(it, q.field, q.x, q.y, null)); });
        decided.forEach(function (k) {
          if (open.some(function (q) { return q.field === k; })) return;
          const idx = k.split('.')[1];
          cards.push(card(it, k, p.x && p.x.use_value ? p.x.use_value[idx] || null : null, p.y && p.y.use_value ? p.y.use_value[idx] || null : null, ADJ.dec[it.item_id][k]));
        });
        return;
      }
      const pend = r.pending.filter(function (q) { return q.field === f; })[0];
      if (pend) cards.push(card(it, f, pend.x, pend.y, null));
      else if (r.source[f] === 'adjudicated' && ADJ.dec[it.item_id] && ADJ.dec[it.item_id][f] && C.applicable(it, f, r.final)) {
        cards.push(card(it, f, p.x ? p.x[f] : null, p.y ? p.y[f] : null, ADJ.dec[it.item_id][f]));
      }
    });
    const agreed = C.FIELDS[it.type].filter(function (f) { return r.source[f] === 'agreed' && r.final[f] !== null; }).length;
    return h('div.adjmain',
      h('div.card.pad', h('p.cap', 'Problem'), U.mtext('div.problem-text.flush', it.problem.text),
        it.type === 'revision' ? h('div.res', h('p.cap', 'Gold answer'), U.mtext('div.gold', it.problem.gold_answer || '(not given)')) : null,
        it.type === 'revision' && it.problem.reference_solution ? h('details.res', h('summary', 'Reference solution'), U.mtext('div.refsol', it.problem.reference_solution)) : null),
      h('div.adjcols',
        h('div.card.trace', fullTrace(it, p, r, disputedFields)),
        h('div.adjq', h('p.small.muted', agreed + ' question(s) agreed and final (not shown). ' + (r.pending.length ? r.pending.length + ' open.' : 'All decided.')),
          cards.length ? cards : h('p.ok', 'Nothing left to decide on this item.'))));
  }

  // The item with every stage revealed; X / Y selections of the disputed segment questions and the final selection being edited.
  function fullTrace(it, p, r, disputed) {
    const frag = h('div');
    const marks = function (f, idx) {
      if (disputed.indexOf(f) < 0) return null;
      const inX = p.x && Array.isArray(p.x[f]) && p.x[f].indexOf(idx) >= 0, inY = p.y && Array.isArray(p.y[f]) && p.y[f].indexOf(idx) >= 0;
      return (inX || inY) ? h('span.xy', inX ? h('b.mx', 'X') : null, inY ? h('b.my', 'Y') : null) : null;
    };
    const editing = function (f, idx) { return ADJ.editField === f && Array.isArray(ADJ.draft[f]) && ADJ.draft[f].indexOf(idx) >= 0; };
    const seg = function (s, cls, f, label) {
      const el = h('div.sg' + (cls.length ? '.' + cls.join('.') : '') + (f && editing(f, s.idx) ? '.final' : '') + (f && ADJ.editField === f ? '.pick' : ''),
        { 'data-idx': String(s.idx) }, h('div.sgn', 'Segment ' + s.idx, label ? h('span.sgl', label) : null, f ? marks(f, s.idx) : null), h('div.sgt', { text: s.text }));
      if (f && ADJ.editField === f) el.addEventListener('click', function () { toggleDraft(f, s.idx); });
      return el;
    };
    const legendItems = [['anchor', it.type === 'check' ? 'check episode' : 'highlighted segment']];
    if (it.type === 'check') legendItems.push(['target', 'target'], ['earlier', 'earlier check']);
    legendItems.push(['x', 'Answer X'], ['y', 'Answer Y']);
    frag.appendChild(h('div.legend', legendItems.map(function (e) { return h('span', h('i.sw.' + e[0]), e[1]); }), h('span', h('i.sw.final'), 'final selection (editing)')));
    if (it.type === 'doubt') {
      it.context_before.forEach(function (s) { frag.appendChild(seg(s, ['ctx'], 'target_segments')); });
      it.anchor.forEach(function (s) { frag.appendChild(seg(s, ['anchor'], null, 'doubt')); });
      frag.appendChild(h('p.sep', 'Following reasoning'));
      it.context_after.forEach(function (s) { frag.appendChild(seg(s, ['aft'], 'response_segments')); });
      const ap = ['x', 'y'].filter(function (k) { const v = p[k] && p[k].target_segments; return v && v[0] === 'approach'; });
      if (ap.length) frag.appendChild(h('p.small', 'Answer ' + ap.join(' and ').toUpperCase() + ': the approach as a whole is doubted.'));
    }
    if (it.type === 'check') {
      const tgt = it.target[0] === 'approach' ? [] : it.target, earlier = [].concat.apply([], it.earlier_checks);
      if (!tgt.length) frag.appendChild(h('div.notice', D.Q.check.notice_approach));
      it.context_before.forEach(function (s) {
        frag.appendChild(seg(s, ['ctx', tgt.indexOf(s.idx) >= 0 ? 'target' : '', earlier.indexOf(s.idx) >= 0 ? 'earlier' : ''].filter(Boolean), null,
          tgt.indexOf(s.idx) >= 0 ? 'target' : earlier.indexOf(s.idx) >= 0 ? 'earlier check' : ''));
      });
      it.anchor.forEach(function (s) { frag.appendChild(seg(s, ['anchor'], null, 'check')); });
    }
    if (it.type === 'revision') {
      it.context_before.forEach(function (s) { frag.appendChild(seg(s, ['ctx'], null)); });
      it.anchor.forEach(function (s) { frag.appendChild(seg(s, ['anchor'], null, 'revision')); });
      const R = D.Q.revision;
      frag.appendChild(h('div.box.claims', h('div.claim', h('p.cap', R.prior_label), U.mtext('p.ct', it.claims.prior)),
        h('div.claim', h('p.cap', R.revised_label), U.mtext('p.ct', it.claims.revised))));
      if (it.propagation) {
        const P = it.propagation;
        frag.appendChild(h('div.box.propbox', h('p.cap', R.propagation_title), U.mtext('p.pq', P.question),
          h('div.vals', h('div', h('span.vl', R.value_prior_label), U.mtext('span.vv', P.value_prior)), h('div', h('span.vl', R.value_revised_label), U.mtext('span.vv', P.value_revised)))));
        frag.appendChild(h('p.sep', 'Later reasoning'));
        P.later_segments.forEach(function (s) {
          const el = seg(s, ['later'], 'dependent_segments');
          const uvx = p.x && p.x.use_value ? p.x.use_value[String(s.idx)] : null, uvy = p.y && p.y.use_value ? p.y.use_value[String(s.idx)] : null;
          if (uvx || uvy) el.appendChild(h('div.xy.uvxy', uvx ? h('span', h('b.mx', 'X'), ' uses ' + uvx) : null, uvy ? h('span', h('b.my', 'Y'), ' uses ' + uvy) : null));
          frag.appendChild(el);
        });
      }
    }
    return frag;
  }
  function toggleDraft(f, idx) {
    let arr = Array.isArray(ADJ.draft[f]) ? ADJ.draft[f].filter(function (x) { return x !== 'approach'; }) : [];
    const i = arr.indexOf(idx);
    if (i >= 0) arr.splice(i, 1); else arr.push(idx);
    ADJ.draft[f] = arr.sort(function (a, b) { return a - b; });
    renderAdj();
  }

  // One decision card: the question, Answer X, Answer Y, and the final answer (X, Y or another option) with a note.
  function card(it, field, x, y, decided) {
    const base = field.indexOf('use_value.') === 0 ? 'use_value' : field;
    const kd = C.kindOf(base);
    const idx = base === 'use_value' ? field.split('.')[1] : null;
    const fmt = function (v) {
      if (base === 'use_value') return v === null || v === undefined ? '—' : U.optLabel(D.Q, it.type, 'use_value', v);
      return U.fmtValue(D.Q, it.type, base, v);
    };
    if (!(field in ADJ.draft)) ADJ.draft[field] = decided ? C.clone(decided.value) : undefined;
    const draft = ADJ.draft[field];
    const box = h('div.card.adjcard' + (decided ? '.decided' : ''));
    box.appendChild(h('p.qt', base === 'use_value' ? 'Segment ' + idx + ': ' + U.qText(D.Q, 'revision', 'use_value') : U.qText(D.Q, it.type, base)));
    box.appendChild(h('div.xyrow', h('div.ans.ax', h('span.cap', 'Answer X'), h('span', fmt(x))), h('div.ans.ay', h('span.cap', 'Answer Y'), h('span', fmt(y)))));
    const set = function (v) { ADJ.draft[field] = v; renderAdj(); };
    const take = h('div.row.tight');
    if (x !== null && x !== undefined) take.appendChild(h('button.btn.sm' + (C.equalValues(draft, x) ? '.picked' : ''), { type: 'button', onclick: function () { set(C.clone(x)); } }, 'Answer X'));
    if (y !== null && y !== undefined) take.appendChild(h('button.btn.sm' + (C.equalValues(draft, y) ? '.picked' : ''), { type: 'button', onclick: function () { set(C.clone(y)); } }, 'Answer Y'));
    box.appendChild(take);
    if (kd === 'choice' || base === 'use_value') {
      const vals = C.VALUES[base];
      box.appendChild(h('div.other', h('span.small.muted', 'Final answer: '), vals.map(function (v) {
        return h('button.chip' + (draft === v ? '.on' : ''), { type: 'button', onclick: function () { set(v); } }, base === 'use_value' ? U.optLabel(D.Q, 'revision', 'use_value', v) : U.optLabel(D.Q, it.type, base, v));
      })));
    } else if (kd === 'multi') {
      const cur = Array.isArray(draft) ? draft : [];
      box.appendChild(h('div.other', h('span.small.muted', 'Final answer: '), C.VALUES[base].map(function (v) {
        return h('button.chip' + (cur.indexOf(v) >= 0 ? '.on' : ''), { type: 'button', onclick: function () {
          let a = cur.slice();
          const i = a.indexOf(v);
          if (i >= 0) a.splice(i, 1); else if (v === 'none') a = ['none']; else { a = a.filter(function (z) { return z !== 'none'; }); a.push(v); }
          set(a);
        } }, U.optLabel(D.Q, it.type, base, v));
      })));
    } else {
      // segment selections: edit on the trace
      const on = ADJ.editField === field;
      box.appendChild(h('div.other',
        h('span.small', 'Final: ' + (draft === undefined ? '—' : U.fmtValue(D.Q, it.type, base, draft))),
        h('button.btn.sm' + (on ? '.picked' : ''), { type: 'button', onclick: function () {
          ADJ.editField = on ? null : field;
          if (!on && !Array.isArray(ADJ.draft[field])) ADJ.draft[field] = [];
          renderAdj();
        } }, on ? 'Stop editing on the trace' : 'Edit the selection on the trace'),
        base === 'target_segments' ? h('button.chip' + (Array.isArray(draft) && draft[0] === 'approach' ? '.on' : ''), { type: 'button', onclick: function () { set(['approach']); } }, D.Q.doubt.target_segments.approach) : null,
        base === 'dependent_segments' ? h('button.chip' + (Array.isArray(draft) && !draft.length ? '.on' : ''), { type: 'button', onclick: function () { ADJ.editField = null; set([]); } }, D.Q.revision.dependent_segments.none) : null));
    }
    const note = h('input', { type: 'text', placeholder: 'Note (optional)' });
    note.value = decided ? decided.note || '' : '';
    const r = resolve(it);
    const valid = draft !== undefined && (base === 'use_value' ? C.VALUES.use_value.indexOf(draft) >= 0 : C.validValue(it, base, draft, r.final));
    box.appendChild(h('div.row.tight', note,
      h('button.btn.sm.primary', { type: 'button', disabled: !valid, onclick: function () { saveDecision(it, field, C.clone(draft), note.value); } }, decided ? 'Update decision' : 'Save decision'),
      decided ? h('button.link', { type: 'button', onclick: function () { saveDecision(it, field, null, ''); } }, 'Clear') : null));
    if (decided) box.appendChild(h('p.small.muted', 'Decided: ' + fmt(decided.value) + (decided.note ? ' · ' + decided.note : '')));
    return box;
  }

  /* ============================================================ study files */
  function renderFiles() {
    const host = $('filesHost');
    host.innerHTML = '';
    host.appendChild(h('p', h('b', 'items.json: '), D.study.study_id + ' · version ' + D.study.items_version + ' · ' + D.items.length + ' items · sha256 ', h('code', D.sha256.slice(0, 16) + '…')));
    const rows = [];
    C.DOMAINS.forEach(function (dom) {
      const its = D.items.filter(function (it) { return it.domain === dom; });
      if (!its.length) return;
      const by = function (pred) { return its.filter(pred).length; };
      const s = C.buildSequence(D.items, dom, 0, false).filter(function (e) { return !e.practice; });
      const blocks = [];
      s.forEach(function (e) { if (blocks.indexOf(e.block) < 0) blocks.push(e.block); });
      rows.push(h('tr', h('td', dom), h('td', String(by(function (i) { return i.practice; }))),
        h('td', String(by(function (i) { return !i.practice && i.type === 'doubt'; }))), h('td', String(by(function (i) { return !i.practice && i.type === 'check'; }))),
        h('td', String(by(function (i) { return !i.practice && i.type === 'revision'; })) + ' (' + by(function (i) { return !i.practice && i.type === 'revision' && i.propagation; }) + ' with propagation)'),
        h('td', blocks.length ? blocks.join(' → ') : '—')));
      C.blockWarnings(D.items, dom, D.study.block_size).forEach(function (w) { rows.push(h('tr.warnrow', h('td', { colspan: '6' }, '⚠ ' + w))); });
    });
    host.appendChild(h('table.adm.compact', h('thead', h('tr', ['Domain', 'Practice', 'Doubt', 'Check', 'Revision', 'Block order'].map(function (x) { return h('th', x); }))), h('tbody', rows)));
    host.appendChild(h('p.small.muted', 'Block order: blocks holding doubt or check items first, then revision-only blocks, each in block-number order; the order inside a block is shuffled per annotator (seed in assignments.json).'));
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
