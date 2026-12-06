/* TRACE · Task C — DOM helpers shared by the annotator site (app.js) and the admin page (admin.js). */
(function () {
  'use strict';
  const C = window.TaskC;

  // h('div.cls#id', {attrs}, children...) — every text child is inserted as text, never as HTML.
  function h(sel, attrs) {
    const m = String(sel).match(/^([a-z0-9]+)?((?:[.#][\w-]+)*)$/i) || [];
    const el = document.createElement(m[1] || 'div');
    (m[2] || '').replace(/([.#])([\w-]+)/g, function (_, t, n) { if (t === '.') el.classList.add(n); else el.id = n; return ''; });
    let kids = Array.prototype.slice.call(arguments, 2);
    if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) { kids.unshift(attrs); attrs = null; }
    if (attrs) Object.keys(attrs).forEach(function (k) {
      const v = attrs[k];
      if (v === null || v === undefined || v === false) return;
      if (k === 'class') el.className += (el.className ? ' ' : '') + v;
      else if (k === 'text') el.textContent = v;
      else if (k.slice(0, 2) === 'on' && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'dataset') Object.keys(v).forEach(function (d) { el.dataset[d] = v[d]; });
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, v);
    });
    append(el, kids);
    return el;
  }
  function append(el, kids) {
    kids.forEach(function (k) {
      if (k === null || k === undefined || k === false) return;
      if (Array.isArray(k)) append(el, k);
      else el.appendChild(k instanceof Node ? k : document.createTextNode(String(k)));
    });
  }

  // Mathematics: $...$, \\(...\\) inline and $$...$$, \\[...\\] display, rendered with the bundled KaTeX. Plain text is left as it is.
  function math(el) {
    if (!el || typeof window.renderMathInElement !== 'function') return el;
    try {
      window.renderMathInElement(el, {
        delimiters: [{ left: '$$', right: '$$', display: true }, { left: '\\[', right: '\\]', display: true },
          { left: '\\(', right: '\\)', display: false }, { left: '$', right: '$', display: false }],
        throwOnError: false, ignoredTags: ['script', 'noscript', 'style', 'textarea', 'pre', 'code', 'option', 'input']
      });
    } catch (e) { /* keep the plain text */ }
    return el;
  }
  function mtext(sel, text) { return math(h(sel, { text: text })); }

  // A small Markdown renderer for guidelines.md: headings, paragraphs, lists, block quotes, rules, **bold**, *italic*,
  // `code` and [links](url). HTML in the file is shown as text.
  function markdown(src) {
    const esc = function (s) { return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); };
    const inline = function (s) {
      const codes = [];
      s = esc(s).replace(/`([^`]+)`/g, function (_, c) { codes.push(c); return '\u0000' + (codes.length - 1) + '\u0000'; });
      s = s.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>')
        .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+|[\w./#-]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
      return s.replace(/\u0000(\d+)\u0000/g, function (_, i) { return '<code>' + codes[Number(i)] + '</code>'; });
    };
    const lines = String(src || '').replace(/\r\n?/g, '\n').split('\n');
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const l = lines[i];
      if (!l.trim()) { i++; continue; }
      let m;
      if ((m = l.match(/^(#{1,6})\s+(.*)$/))) { const n = Math.min(6, m[1].length + 1); out.push('<h' + n + '>' + inline(m[2]) + '</h' + n + '>'); i++; continue; }
      if (/^(-{3,}|\*{3,})\s*$/.test(l)) { out.push('<hr>'); i++; continue; }
      if (/^>\s?/.test(l)) {
        const q = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) { q.push(lines[i].replace(/^>\s?/, '')); i++; }
        out.push('<blockquote>' + markdown(q.join('\n')) + '</blockquote>'); continue;
      }
      if (/^\s*([-*+]|\d+[.)])\s+/.test(l)) {
        const ordered = /^\s*\d+[.)]\s+/.test(l);
        const items = [];
        while (i < lines.length && lines[i].trim()) {
          const li = lines[i];
          if (/^\s*([-*+]|\d+[.)])\s+/.test(li) && !/^\s{4,}/.test(li) && (!/^\s{2,}/.test(li) || !items.length)) items.push(li.replace(/^\s*([-*+]|\d+[.)])\s+/, ''));
          else if (/^\s{2,}([-*+]|\d+[.)])\s+/.test(li)) items[items.length - 1] += '\n' + li.trim();
          else items[items.length - 1] += ' ' + li.trim();
          i++;
        }
        const tag = ordered ? 'ol' : 'ul';
        out.push('<' + tag + '>' + items.map(function (t) {
          const parts = t.split('\n');
          const head = inline(parts.shift());
          return '<li>' + head + (parts.length ? markdown(parts.join('\n')) : '') + '</li>';
        }).join('') + '</' + tag + '>');
        continue;
      }
      const p = [];
      while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|>|\s*([-*+]|\d+[.)])\s+|-{3,}\s*$)/.test(lines[i])) { p.push(lines[i].trim()); i++; }
      out.push('<p>' + inline(p.join(' ')) + '</p>');
    }
    return out.join('\n');
  }

  async function sha256Hex(buf) {
    const d = await crypto.subtle.digest('SHA-256', typeof buf === 'string' ? new TextEncoder().encode(buf) : buf);
    return Array.prototype.map.call(new Uint8Array(d), function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }

  async function fetchText(url) {
    const r = await fetch(url, { cache: 'no-cache' });
    if (!r.ok) throw new Error('Could not load ' + url + ' (HTTP ' + r.status + ').');
    return r.text();
  }
  async function fetchJson(url) {
    const t = await fetchText(url);
    try { return JSON.parse(t); } catch (e) { throw new Error(url + ' is not valid JSON: ' + e.message); }
  }
  // Loads and validates items.json; returns {study, items, byId, sha256}.
  async function loadItems(url) {
    const r = await fetch(url, { cache: 'no-cache' });
    if (!r.ok) throw new Error('Could not load ' + url + ' (HTTP ' + r.status + ').');
    const buf = await r.arrayBuffer();
    let data;
    try { data = JSON.parse(new TextDecoder('utf-8').decode(buf)); } catch (e) { throw new Error(url + ' is not valid JSON: ' + e.message); }
    const v = C.validateItems(data);
    const byId = {};
    v.items.forEach(function (it) { byId[it.item_id] = it; });
    return { study: v.study, items: v.items, byId: byId, sha256: await sha256Hex(buf) };
  }

  // Display of a stored answer value.
  function optLabel(Q, type, field, v) {
    const q = (Q[type] || {})[field] || {};
    if (q.options && q.options[v]) return q.options[v][0];
    if (Q.options && Q.options[v]) return Q.options[v];
    return String(v).replace(/_/g, ' ');
  }
  function fmtValue(Q, type, field, v) {
    if (v === null || v === undefined) return '—';
    const kd = C.kindOf(field);
    if (kd === 'choice') return optLabel(Q, type, field, v);
    if (kd === 'multi') return v.map(function (x) { return optLabel(Q, type, field, x); }).join(', ');
    if (kd === 'segments' || kd === 'later') {
      if (!v.length) return (Q.revision.dependent_segments.none || 'none');
      if (v.length === 1 && v[0] === 'approach') return (Q.doubt.target_segments.approach || 'the approach as a whole').toLowerCase();
      return (v.length > 1 ? 'Segments ' : 'Segment ') + v.slice().sort(function (a, b) { return a - b; }).join(', ');
    }
    if (kd === 'usevalue') {
      const k = Object.keys(v);
      if (!k.length) return '—';
      return k.sort(function (a, b) { return a - b; }).map(function (i) { return 'Segment ' + i + ': ' + v[i]; }).join('; ');
    }
    return String(v);
  }
  function qText(Q, type, field) {
    const q = (Q[type] || {})[field];
    return q ? q.text : field;
  }
  function optionsOf(Q, type, field) {
    const q = (Q[type] || {})[field] || {};
    return C.VALUES[field].map(function (v) {
      const o = q.options && q.options[v];
      return { value: v, label: o ? o[0] : optLabel(Q, type, field, v), desc: o ? o[1] : '' };
    });
  }

  function download(name, obj) {
    const blob = new Blob([typeof obj === 'string' ? obj : JSON.stringify(obj, null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }

  let toastT = null;
  function toast(msg, ms) {
    let t = document.getElementById('toast');
    if (!t) { t = h('div.toast#toast', { role: 'status', 'aria-live': 'polite' }); document.body.appendChild(t); }
    t.textContent = msg;
    t.classList.add('on');
    clearTimeout(toastT);
    toastT = setTimeout(function () { t.classList.remove('on'); }, ms || 2600);
  }

  // POST to the Apps Script backend. Plain-text body keeps the request "simple" (no CORS preflight).
  async function api(url, body, timeoutMs) {
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const t = ctl ? setTimeout(function () { ctl.abort(); }, timeoutMs || 30000) : null;
    try {
      const res = await fetch(url, { method: 'POST', body: JSON.stringify(body), signal: ctl ? ctl.signal : undefined, redirect: 'follow' });
      const data = await res.json();
      return data;
    } finally { if (t) clearTimeout(t); }
  }

  // guidelines.md = an introduction, then one section per step: "## doubt 1 · Title" (type, step number, title).
  const TYPE_TITLE = { doubt: 'Doubt item', check: 'Check item', revision: 'Revision item' };
  function splitGuide(src) {
    const lines = String(src || '').split('\n'), intro = [], steps = {}, order = [];
    let curKey = null;
    lines.forEach(function (ln) {
      const m = /^##\s+(doubt|check|revision)\s+(\d+)\b\s*[·:\-–—]?\s*(.*)$/.exec(ln);
      if (m) {
        curKey = m[1] + '-' + m[2];
        steps[curKey] = { type: m[1], stage: Number(m[2]), title: m[3].trim(), lines: [] };
        order.push(curKey); return;
      }
      (curKey ? steps[curKey].lines : intro).push(ln);
    });
    const out = { introHtml: markdown(intro.join('\n')), steps: {}, allHtml: '' };
    order.forEach(function (k) {
      const s = steps[k];
      s.label = TYPE_TITLE[s.type] + ' · Step ' + s.stage + (s.title ? ' — ' + s.title : '');
      s.html = markdown(s.lines.join('\n'));
      delete s.lines;
      out.steps[k] = s;
      const esc = s.label.replace(/&/g, '&amp;').replace(/</g, '&lt;');
      out.allHtml += '<h3 class="gstep">' + esc + '</h3>' + s.html;
    });
    return out;
  }

  window.TaskUI = {
    splitGuide: splitGuide,
    h: h, math: math, mtext: mtext, markdown: markdown, sha256Hex: sha256Hex, fetchText: fetchText, fetchJson: fetchJson,
    loadItems: loadItems, fmtValue: fmtValue, optLabel: optLabel, optionsOf: optionsOf, qText: qText, download: download,
    toast: toast, api: api
  };
})();
