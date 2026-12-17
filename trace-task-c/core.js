/* TRACE · Task C — core logic shared by the annotator site, the admin page and the Node tests.
 * No DOM access here: item validation, the item sequence (practice, blocks, seeded order), the stage machine
 * of each item type, answer normalisation, the export record and adjudication / gold building.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TaskC = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const PLATFORM_VERSION = 'task-c/1.0.0';
  const TYPES = ['doubt', 'check', 'revision'];
  const DOMAINS = ['math', 'physics', 'chemistry'];

  // Answer fields per item type, in question order (Section 6). Every export carries all of them (null = not shown).
  const FIELDS = {
    doubt: ['is_doubt', 'target_segments', 'response_type', 'response_segments', 'substantive', 'redundant'],
    check: ['justified_reasons', 'is_check', 'substantive', 'redundant'],
    revision: ['is_revision', 'prior_faithful', 'revised_faithful', 'relation', 'truth_prior', 'truth_revised',
      'question_ok', 'dependent_segments', 'use_value']
  };
  // Questions per stage. A stage is shown only when stageShown() says so.
  const STAGES = {
    doubt: { 1: ['is_doubt', 'target_segments'], 2: ['response_type', 'response_segments'], 3: ['substantive', 'redundant'] },
    check: { 1: ['justified_reasons'], 2: ['is_check', 'substantive'], 3: ['redundant'] },
    revision: { 1: ['is_revision'], 2: ['prior_faithful', 'revised_faithful', 'relation'], 3: ['truth_prior', 'truth_revised'],
      4: ['question_ok', 'dependent_segments', 'use_value'] }
  };
  // Allowed values of the choice questions.
  const VALUES = {
    is_doubt: ['yes', 'no'], is_check: ['yes', 'no'], is_revision: ['yes', 'no'],
    substantive: ['yes', 'no'], redundant: ['yes', 'no'],
    prior_faithful: ['yes', 'no'], revised_faithful: ['yes', 'no'], question_ok: ['yes', 'no'],
    response_type: ['check', 'revision', 'abandon', 'none', 'cannot_determine'],
    relation: ['contradict', 'not_contradict', 'hedge_or_unrelated'],
    truth_prior: ['true', 'false', 'cannot_determine'], truth_revised: ['true', 'false', 'cannot_determine'],
    justified_reasons: ['voiced_doubt', 'conflicting_value', 'recent_correction', 'risky_step', 'none'],
    use_value: ['revised', 'prior', 'unclear']
  };
  const KIND = {
    target_segments: 'segments', response_segments: 'segments', dependent_segments: 'later', justified_reasons: 'multi', use_value: 'usevalue'
  };
  const kindOf = function (f) { return KIND[f] || 'choice'; };
  const NO_RESPONSE = ['none', 'cannot_determine'];
  // Answered with exactly one segment, as the LLM judge names one segment.
  const SINGLE = ['target_segments', 'response_segments'];

  // Keys that would un-blind an item. An items file that carries one of them is refused (Section 4, rule 2).
  const FORBIDDEN = ['model', 'model_name', 'trace_code', 'trace_id', 'correct', 'correctness', 'trace_correct', 'is_correct',
    'judge', 'judges', 'verdict', 'verdicts', 'judge_verdict', 'justified', 'substantive', 'redundant', 'response_type',
    'truth', 'truth_prior', 'truth_revised', 'outcome', 'revision_outcome', 'uses', 'use_value', 'sampling_probability', 'label'];

  /* ------------------------------------------------------------ helpers */
  function isObj(x) { return x !== null && typeof x === 'object' && !Array.isArray(x); }
  function isInt(x) { return typeof x === 'number' && isFinite(x) && Math.floor(x) === x; }
  function isStr(x) { return typeof x === 'string'; }

  function sortedKey(arr) { return arr.map(String).sort().join('\u0001'); }
  function equalValues(a, b) {
    if (a === b) return true;
    if (a === null || b === null || a === undefined || b === undefined) return false;
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && sortedKey(a) === sortedKey(b);
    if (isObj(a) && isObj(b)) {
      const ka = Object.keys(a), kb = Object.keys(b);
      if (ka.length !== kb.length) return false;
      return ka.every(function (k) { return Object.prototype.hasOwnProperty.call(b, k) && equalValues(a[k], b[k]); });
    }
    return String(a) === String(b);
  }
  function clone(x) { return x === undefined ? undefined : JSON.parse(JSON.stringify(x)); }

  // Deterministic PRNG (mulberry32) and a string hash, so a seed always gives the same order.
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function hashStr(s) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
    return h >>> 0;
  }
  function seededShuffle(arr, seedStr) {
    const a = arr.slice(), rnd = mulberry32(hashStr(seedStr));
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); const t = a[i]; a[i] = a[j]; a[j] = t; }
    return a;
  }

  /* ------------------------------------------------------------ validation (Section 8.1) */
  function validateItems(data) {
    const errs = [];
    const where = function (it, i) { return 'Item ' + (it && isStr(it.item_id) && it.item_id ? '"' + it.item_id + '"' : '#' + (i + 1)); };
    if (!isObj(data)) throw validationError(['The items file is not a JSON object.']);
    const s = data.study;
    const study = {};
    if (!isObj(s)) errs.push('The items file has no "study" object.');
    else {
      if (!isStr(s.study_id) || !s.study_id) errs.push('study: missing field "study_id".'); else study.study_id = s.study_id;
      if (!isStr(s.items_version) || !s.items_version) errs.push('study: missing field "items_version".'); else study.items_version = s.items_version;
      [['block_size', 12], ['truth_cap_seconds', 480], ['context_collapse_chars', 1500]].forEach(function (p) {
        if (s[p[0]] === undefined) errs.push('study: missing field "' + p[0] + '".');
        else if (!(typeof s[p[0]] === 'number' && s[p[0]] > 0)) errs.push('study: "' + p[0] + '" must be a positive number.');
        else study[p[0]] = s[p[0]];
      });
    }
    if (!Array.isArray(data.items)) { errs.push('The items file has no "items" array.'); throw validationError(errs); }
    const seen = {};
    const items = [];
    data.items.forEach(function (it, i) {
      const w = where(it, i);
      if (!isObj(it)) { errs.push(w + ': is not an object.'); return; }
      const e0 = errs.length;
      const forb = Object.keys(it).filter(function (k) { return FORBIDDEN.indexOf(k) >= 0; });
      if (forb.length) errs.push(w + ': contains "' + forb.join('", "') + '", which must never be in items.json (blinding).');
      if (!isStr(it.item_id) || !it.item_id) errs.push(w + ': missing field "item_id".');
      else if (seen[it.item_id]) errs.push(w + ': item_id is used twice.');
      else seen[it.item_id] = 1;
      if (TYPES.indexOf(it.type) < 0) errs.push(w + ': missing or invalid field "type" (doubt, check or revision).');
      if (DOMAINS.indexOf(it.domain) < 0) errs.push(w + ': missing or invalid field "domain" (' + DOMAINS.join(', ') + ').');
      if (typeof it.practice !== 'boolean') errs.push(w + ': missing field "practice" (true or false).');
      if (!isInt(it.block) || it.block < 0) errs.push(w + ': missing field "block" (an integer, 0 for practice).');
      else if (it.practice === true && it.block !== 0) errs.push(w + ': practice items must have block 0.');
      else if (it.practice === false && it.block < 1) errs.push(w + ': scored items must have block 1 or higher.');
      const p = it.problem;
      if (!isObj(p)) errs.push(w + ': missing field "problem".');
      else {
        if (!isStr(p.text)) errs.push(w + ': missing field "problem.text".');
        const pf = Object.keys(p).filter(function (k) { return FORBIDDEN.indexOf(k) >= 0; });
        if (pf.length) errs.push(w + ': problem contains "' + pf.join('", "') + '", which must never be in items.json (blinding).');
        ['gold_answer', 'reference_solution'].forEach(function (k) { if (p[k] !== undefined && p[k] !== null && !isStr(p[k])) errs.push(w + ': "problem.' + k + '" must be text.'); });
      }
      segList(it, 'context_before', w, errs, false);
      segList(it, 'anchor', w, errs, true);
      if (it.type === 'doubt') segList(it, 'context_after', w, errs, false);
      if (it.type === 'check') {
        const before = Array.isArray(it.context_before) ? it.context_before.map(function (x) { return x && x.idx; }) : [];
        if (!Array.isArray(it.target) || !it.target.length) errs.push(w + ': missing field "target".');
        else if (!(it.target.length === 1 && it.target[0] === 'approach')) {
          it.target.forEach(function (t) {
            if (!isInt(t)) errs.push(w + ': "target" must hold segment numbers or ["approach"].');
            else if (before.indexOf(t) < 0) errs.push(w + ': target segment ' + t + ' is not in context_before.');
          });
        }
        if (!Array.isArray(it.earlier_checks)) errs.push(w + ': missing field "earlier_checks" (use [] when there are none).');
        else it.earlier_checks.forEach(function (ep, k) {
          if (!Array.isArray(ep) || !ep.length || !ep.every(isInt)) errs.push(w + ': earlier_checks[' + k + '] must be a list of segment numbers.');
          else ep.forEach(function (t) { if (before.indexOf(t) < 0) errs.push(w + ': earlier check segment ' + t + ' is not in context_before.'); });
        });
      }
      if (it.type === 'revision') {
        const c = it.claims;
        if (!isObj(c)) errs.push(w + ': missing field "claims".');
        else {
          if (!isStr(c.prior) || !c.prior) errs.push(w + ': missing field "claims.prior".');
          if (!isStr(c.revised) || !c.revised) errs.push(w + ': missing field "claims.revised".');
        }
        if (it.propagation === undefined) errs.push(w + ': missing field "propagation" (use null when there is none).');
        else if (it.propagation !== null) {
          const pr = it.propagation;
          if (!isObj(pr)) errs.push(w + ': "propagation" must be null or an object.');
          else {
            ['question', 'value_prior', 'value_revised'].forEach(function (k) { if (!isStr(pr[k]) || !pr[k]) errs.push(w + ': missing field "propagation.' + k + '".'); });
            if (!Array.isArray(pr.later_segments) || !pr.later_segments.length) errs.push(w + ': missing field "propagation.later_segments".');
            else segList(pr, 'later_segments', w + ' (propagation)', errs, true);
          }
        }
      }
      if (errs.length === e0) items.push(cleanItem(it));
    });
    if (errs.length) throw validationError(errs);
    return { study: study, items: items };
  }
  function segList(obj, key, w, errs, nonEmpty) {
    const v = obj[key];
    if (!Array.isArray(v)) { errs.push(w + ': missing field "' + key + '".'); return; }
    if (nonEmpty && !v.length) errs.push(w + ': "' + key + '" is empty.');
    v.forEach(function (sg, k) {
      if (!isObj(sg)) errs.push(w + ': ' + key + '[' + k + '] is not a segment {idx, text}.');
      else {
        if (!isInt(sg.idx)) errs.push(w + ': ' + key + '[' + k + '] is missing "idx".');
        if (!isStr(sg.text)) errs.push(w + ': ' + key + '[' + k + '] is missing "text".');
      }
    });
  }
  function validationError(list) { const e = new Error(list.join('\n')); e.problems = list; return e; }
  // Copies only the fields the platform knows; unknown fields are dropped so they are never displayed.
  function cleanItem(it) {
    const seg = function (s) { return { idx: s.idx, text: s.text }; };
    const o = {
      item_id: it.item_id, type: it.type, domain: it.domain, practice: it.practice, block: it.block,
      problem: { text: it.problem.text },
      context_before: it.context_before.map(seg), anchor: it.anchor.map(seg)
    };
    if (isStr(it.problem.gold_answer) && it.problem.gold_answer) o.problem.gold_answer = it.problem.gold_answer;
    if (isStr(it.problem.reference_solution) && it.problem.reference_solution) o.problem.reference_solution = it.problem.reference_solution;
    if (it.type === 'doubt') o.context_after = it.context_after.map(seg);
    if (it.type === 'check') { o.target = it.target.slice(); o.earlier_checks = it.earlier_checks.map(function (e) { return e.slice(); }); }
    if (it.type === 'revision') {
      o.claims = { prior: it.claims.prior, revised: it.claims.revised };
      o.propagation = it.propagation ? {
        question: it.propagation.question, value_prior: it.propagation.value_prior, value_revised: it.propagation.value_revised,
        later_segments: it.propagation.later_segments.map(seg)
      } : null;
    }
    return o;
  }

  /* ------------------------------------------------------------ sequence (Sections 2 and 5) */
  // Returns the order in which one annotator sees the items of a domain:
  //   practice items (doubt, check, revision), then the scored blocks: every block holding a doubt or check item first,
  //   then the revision-only blocks, each group in block order; within a block a seeded shuffle.
  // scoredTest (?scored=1): the domain's practice items are treated as one scored block (block "T"), for testing.
  function buildSequence(items, domain, seed, scoredTest) {
    const mine = items.filter(function (it) { return it.domain === domain; });
    const typeRank = function (t) { return TYPES.indexOf(t); };
    let practice = mine.filter(function (it) { return it.practice; });
    let scored = mine.filter(function (it) { return !it.practice; }).map(function (it) { return { it: it, block: it.block }; });
    if (scoredTest) {
      scored = practice.map(function (it) { return { it: it, block: 0 }; }).concat(scored);
      practice = [];
    }
    practice = practice.map(function (it, i) { return { it: it, i: i }; })
      .sort(function (a, b) { return typeRank(a.it.type) - typeRank(b.it.type) || a.i - b.i; })
      .map(function (x) { return x.it; });
    const byBlock = {};
    scored.forEach(function (x) { (byBlock[x.block] = byBlock[x.block] || []).push(x.it); });
    const blockNums = Object.keys(byBlock).map(Number).sort(function (a, b) { return a - b; });
    const isRev = function (b) { return byBlock[b].every(function (it) { return it.type === 'revision'; }); };
    const ordered = blockNums.filter(function (b) { return !isRev(b); }).concat(blockNums.filter(isRev));
    const seq = [];
    practice.forEach(function (it, i) {
      seq.push({ item_id: it.item_id, type: it.type, practice: true, block: 0, block_pos: 0, block_count: 0, in_block: i + 1, block_len: practice.length });
    });
    ordered.forEach(function (b, bi) {
      const ids = byBlock[b].map(function (it) { return it.item_id; }).sort();
      const shuffled = seededShuffle(ids, String(seed) + '|' + domain + '|block|' + b);
      const typeOf = {};
      byBlock[b].forEach(function (it) { typeOf[it.item_id] = it.type; });
      shuffled.forEach(function (id, k) {
        seq.push({ item_id: id, type: typeOf[id], practice: false, block: b, block_pos: bi + 1, block_count: ordered.length,
          in_block: k + 1, block_len: shuffled.length, revision_block: isRev(b) });
      });
    });
    seq.forEach(function (e, i) { e.position = i + 1; });
    return seq;
  }
  function blockWarnings(items, domain, blockSize) {
    const w = [];
    const by = {};
    items.filter(function (it) { return it.domain === domain && !it.practice; }).forEach(function (it) { (by[it.block] = by[it.block] || []).push(it); });
    Object.keys(by).forEach(function (b) {
      if (by[b].length !== blockSize) w.push('Block ' + b + ' of ' + domain + ' has ' + by[b].length + ' items (block_size is ' + blockSize + ').');
      const t = by[b].map(function (it) { return it.type; });
      if (t.indexOf('revision') >= 0 && t.some(function (x) { return x !== 'revision'; })) w.push('Block ' + b + ' of ' + domain + ' mixes revision and doubt/check items; it is placed with the doubt/check blocks.');
    });
    return w;
  }

  /* ------------------------------------------------------------ stage machine (Section 6) */
  // Whether a question is asked, given the answers so far. The same rule decides which fields are null in the export
  // and which fields follow their parent in the gold file.
  function applicable(item, field, a) {
    a = a || {};
    switch (item.type) {
      case 'doubt':
        if (field === 'is_doubt') return true;
        if (a.is_doubt !== 'yes') return false;
        if (field === 'target_segments' || field === 'response_type') return true;
        if (field === 'response_segments') return !!a.response_type && NO_RESPONSE.indexOf(a.response_type) < 0;
        if (field === 'substantive' || field === 'redundant') return a.response_type === 'check';
        return false;
      case 'check':
        if (field === 'justified_reasons' || field === 'is_check') return true;
        if (field === 'substantive' || field === 'redundant') return a.is_check === 'yes';
        return false;
      case 'revision':
        if (field === 'is_revision') return true;
        if (a.is_revision !== 'yes') return false;
        if (['prior_faithful', 'revised_faithful', 'relation', 'truth_prior', 'truth_revised'].indexOf(field) >= 0) return true;
        if (!item.propagation) return false;
        if (field === 'question_ok' || field === 'dependent_segments') return true;
        if (field === 'use_value') return Array.isArray(a.dependent_segments) && a.dependent_segments.length > 0;
        return false;
    }
    return false;
  }
  function stageOf(type, field) {
    const st = STAGES[type];
    for (const k in st) if (st[k].indexOf(field) >= 0) return Number(k);
    return null;
  }
  function stageNumbers(type) { return Object.keys(STAGES[type]).map(Number); }
  // A stage is shown when at least one of its questions applies.
  function stageShown(item, stage, a) {
    const q = STAGES[item.type][stage];
    return !!q && q.some(function (f) { return applicable(item, f, a); });
  }
  function nextStage(item, stage, a) {
    const nums = stageNumbers(item.type);
    for (let i = 0; i < nums.length; i++) if (nums[i] > stage && stageShown(item, nums[i], a)) return nums[i];
    return null;
  }
  // Stages shown so far plus those still possible; used only for display ("Step 1 of 3").
  function stageCount(item, a) {
    const o = Object.assign({}, a);
    const dflt = function (k, v) { if (o[k] === null || o[k] === undefined) o[k] = v; };
    if (item.type === 'doubt') { dflt('is_doubt', 'yes'); dflt('response_type', 'check'); }
    if (item.type === 'check') dflt('is_check', 'yes');
    if (item.type === 'revision') dflt('is_revision', 'yes');
    return stageNumbers(item.type).filter(function (s) { return s === 1 || stageShown(item, s, o); }).length;
  }
  function answered(item, field, a) {
    const v = a[field];
    switch (kindOf(field)) {
      case 'choice': return v !== null && v !== undefined && VALUES[field].indexOf(v) >= 0;
      case 'multi': return Array.isArray(v) && v.length > 0;
      case 'segments': return Array.isArray(v) && v.length === 1 && isInt(v[0]);
      case 'later': return Array.isArray(v); // [] is a valid answer only after "none depend on it" was ticked
      case 'usevalue': {
        const dep = a.dependent_segments || [];
        return isObj(v) && dep.every(function (idx) { return VALUES.use_value.indexOf(v[String(idx)]) >= 0; });
      }
    }
    return false;
  }
  function stageComplete(item, stage, a) {
    return STAGES[item.type][stage].every(function (f) { return !applicable(item, f, a) || answered(item, f, a); });
  }
  // All fields of the type; fields that do not apply are null (Section 8.3: not shown = null, not omitted).
  function normalizeAnswers(item, a) {
    const out = {};
    FIELDS[item.type].forEach(function (f) {
      if (!applicable(item, f, a) || a[f] === undefined) { out[f] = null; return; }
      let v = clone(a[f]);
      if (f === 'use_value' && isObj(v)) {
        const keep = {};
        (a.dependent_segments || []).forEach(function (idx) { if (v[String(idx)] !== undefined) keep[String(idx)] = v[String(idx)]; });
        v = keep;
      }
      if (Array.isArray(v) && v.every(function (x) { return typeof x === 'number'; })) v.sort(function (x, y) { return x - y; });
      out[f] = v === undefined ? null : v;
    });
    return out;
  }

  /* ------------------------------------------------------------ export (Section 8.3) */
  const RESPONSE_KEYS = ['item_id', 'type', 'practice', 'position', 'completed', 'answers', 'seconds', 'stage_seconds',
    'opened_earlier_context', 'truth_seconds', 'truth_capped', 'flag', 'comment', 'reopened'];
  function exportResponse(rec, item) {
    const o = {};
    RESPONSE_KEYS.forEach(function (k) { o[k] = rec[k] === undefined ? null : clone(rec[k]); });
    o.answers = normalizeAnswers(item, rec.answers || {});
    o.seconds = Math.round(Number(rec.seconds) || 0);
    const ss = {};
    Object.keys(rec.stage_seconds || {}).sort().forEach(function (k) { ss[k] = Math.round(Number(rec.stage_seconds[k]) || 0); });
    o.stage_seconds = ss;
    o.opened_earlier_context = !!rec.opened_earlier_context;
    o.flag = !!rec.flag;
    o.comment = String(rec.comment || '');
    o.reopened = !!rec.reopened;
    o.completed = !!rec.completed;
    if (item.type !== 'revision') { o.truth_seconds = null; o.truth_capped = null; }
    return o;
  }
  // A short stable id of an item's problem (the same question text gives the same id), e.g. "Q3f2a9c1d".
  function problemId(it) {
    const s = String((it && it.problem && it.problem.text) || '');
    let h1 = 0x811c9dc5, h2 = 5381;
    for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 16777619) >>> 0; h2 = (Math.imul(h2, 33) + c) >>> 0; }
    return 'Q' + h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0').slice(0, 4);
  }
  function buildExport(meta, records, itemsById) {
    const responses = Object.keys(records).map(function (id) { return records[id]; })
      .filter(function (r) { return itemsById[r.item_id]; })
      .sort(function (a, b) { return a.position - b.position; })
      .map(function (r) { return exportResponse(r, itemsById[r.item_id]); });
    return {
      annotator_id: meta.annotator_id, domain: meta.domain, study_id: meta.study_id, items_version: meta.items_version,
      items_sha256: meta.items_sha256, platform_version: meta.platform_version || PLATFORM_VERSION,
      started_at: meta.started_at, exported_at: meta.exported_at || new Date().toISOString(),
      problems: meta.problems || [], responses: responses
    };
  }
  // Checks an export against Section 8.3. Returns a list of problems (empty = valid).
  function validateExport(ex, itemsById) {
    const p = [];
    const top = ['annotator_id', 'domain', 'study_id', 'items_version', 'items_sha256', 'platform_version', 'started_at', 'exported_at', 'responses'];
    if (!isObj(ex)) return ['not an object'];
    top.forEach(function (k) { if (ex[k] === undefined) p.push('missing "' + k + '"'); });
    if (!/^[0-9a-f]{64}$/.test(String(ex.items_sha256 || ''))) p.push('items_sha256 is not a SHA-256 hex digest');
    ['started_at', 'exported_at'].forEach(function (k) { if (isNaN(Date.parse(ex[k]))) p.push(k + ' is not an ISO-8601 time'); });
    (ex.responses || []).forEach(function (r) {
      const w = 'response ' + r.item_id + ': ';
      RESPONSE_KEYS.forEach(function (k) { if (r[k] === undefined) p.push(w + 'missing "' + k + '"'); });
      const it = itemsById && itemsById[r.item_id];
      if (itemsById && !it) { p.push(w + 'unknown item'); return; }
      if (!TYPES.includes(r.type)) p.push(w + 'bad type');
      const fields = FIELDS[r.type] || [];
      const keys = Object.keys(r.answers || {});
      fields.forEach(function (f) { if (!(f in (r.answers || {}))) p.push(w + 'answers lacks "' + f + '"'); });
      keys.forEach(function (k) { if (fields.indexOf(k) < 0) p.push(w + 'answers has unknown field "' + k + '"'); });
      fields.forEach(function (f) {
        const v = (r.answers || {})[f];
        if (v === null || v === undefined) return;
        const kd = kindOf(f);
        if (kd === 'choice' && VALUES[f].indexOf(v) < 0) p.push(w + f + ' has invalid value ' + JSON.stringify(v));
        if (kd === 'multi' && !(Array.isArray(v) && v.every(function (x) { return VALUES[f].indexOf(x) >= 0; }))) p.push(w + f + ' has invalid values');
        if (kd === 'segments' && !(Array.isArray(v) && v.length === 1 && isInt(v[0]))) p.push(w + f + ' must be an array holding one idx');
        if (kd === 'later' && !(Array.isArray(v) && v.every(isInt))) p.push(w + f + ' must be an array of idx');
        if (kd === 'usevalue' && !(isObj(v) && Object.keys(v).every(function (k) { return /^\d+$/.test(k) && VALUES.use_value.indexOf(v[k]) >= 0; }))) p.push(w + 'use_value must map idx strings to revised/prior/unclear');
      });
      if (it && r.completed) {
        FIELDS[it.type].forEach(function (f) {
          const app = applicable(it, f, r.answers);
          if (!app && r.answers[f] !== null) p.push(w + f + ' should be null (question not shown)');
          if (app && !answered(it, f, r.answers)) p.push(w + f + ' should be answered');
        });
      }
      if (typeof r.seconds !== 'number') p.push(w + 'seconds must be a number');
      if (!isObj(r.stage_seconds)) p.push(w + 'stage_seconds must be an object');
    });
    return p;
  }

  /* ------------------------------------------------------------ adjudication and gold (Section 9) */
  // ansX, ansY: the two annotators' normalised answers to one item. decisions: { field or "use_value.<idx>": {value, note} }.
  // Returns {final, source, notes, pending: [{field, x, y}], complete}.
  function resolveItem(item, ansX, ansY, decisions) {
    decisions = decisions || {};
    const final = {}, source = {}, notes = {}, pending = [];
    FIELDS[item.type].forEach(function (f) {
      const x = ansX ? ansX[f] : null, y = ansY ? ansY[f] : null;
      if (!applicable(item, f, final)) {
        final[f] = null;
        source[f] = equalValues(x, y) || (x === null && y === null) ? 'agreed' : 'adjudicated';
        return;
      }
      if (f === 'use_value') {
        const obj = {};
        let allAgreed = true, any = false;
        (final.dependent_segments || []).forEach(function (idx) {
          const k = String(idx);
          const xv = x && x[k] !== undefined ? x[k] : null, yv = y && y[k] !== undefined ? y[k] : null;
          if (xv !== null && xv === yv) { obj[k] = xv; return; }
          allAgreed = false;
          const d = decisions['use_value.' + k];
          if (d && VALUES.use_value.indexOf(d.value) >= 0) { obj[k] = d.value; if (d.note) notes['use_value.' + k] = d.note; }
          else { any = true; pending.push({ field: 'use_value.' + k, idx: idx, x: xv, y: yv }); }
        });
        final.use_value = any ? null : obj;
        source.use_value = allAgreed ? 'agreed' : 'adjudicated';
        if (any) source.use_value = 'pending';
        return;
      }
      if (x !== null && x !== undefined && equalValues(x, y)) { final[f] = clone(x); source[f] = 'agreed'; return; }
      const d = decisions[f];
      if (d && validValue(item, f, d.value, final)) {
        final[f] = clone(d.value); source[f] = 'adjudicated';
        if (d.note) notes[f] = d.note;
        return;
      }
      final[f] = null; source[f] = 'pending';
      pending.push({ field: f, x: x === undefined ? null : x, y: y === undefined ? null : y });
    });
    return { final: final, source: source, notes: notes, pending: pending, complete: pending.length === 0 };
  }
  function validValue(item, f, v, a) {
    const kd = kindOf(f);
    if (kd === 'choice') return VALUES[f].indexOf(v) >= 0;
    if (kd === 'multi') return Array.isArray(v) && v.length > 0 && v.every(function (x) { return VALUES[f].indexOf(x) >= 0; }) && (v.indexOf('none') < 0 || v.length === 1);
    if (kd === 'segments') {
      if (!Array.isArray(v) || v.length !== 1) return false;
      const pool = (f === 'target_segments' ? item.context_before : item.context_after || []).map(function (s) { return s.idx; });
      return v.every(function (x) { return pool.indexOf(x) >= 0; });
    }
    if (kd === 'later') {
      const pool = item.propagation ? item.propagation.later_segments.map(function (s) { return s.idx; }) : [];
      return Array.isArray(v) && v.every(function (x) { return pool.indexOf(x) >= 0; });
    }
    return false;
  }
  function buildGold(meta, items, resolved) {
    return {
      domain: meta.domain, study_id: meta.study_id, items_version: meta.items_version, items_sha256: meta.items_sha256,
      platform_version: PLATFORM_VERSION, created_at: new Date().toISOString(),
      n_items: items.length,
      n_pending: items.filter(function (it) { return !resolved[it.item_id].complete; }).length,
      items: items.map(function (it) {
        const r = resolved[it.item_id];
        return { item_id: it.item_id, type: it.type, answers: r.final, source: r.source, notes: r.notes };
      })
    };
  }

  /* ------------------------------------------------------------ misc */
  function median(arr) {
    const a = arr.filter(function (x) { return typeof x === 'number' && isFinite(x); }).sort(function (x, y) { return x - y; });
    if (!a.length) return null;
    const m = Math.floor(a.length / 2);
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  }
  function fmtDuration(sec) {
    sec = Math.max(0, Math.round(sec || 0));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    if (h) return h + ' h ' + String(m).padStart(2, '0') + ' min';
    if (m) return m + ' min ' + String(s).padStart(2, '0') + ' s';
    return s + ' s';
  }
  function fmtClock(sec) {
    sec = Math.max(0, Math.round(sec || 0));
    const m = Math.floor(sec / 60), s = sec % 60;
    return m + ':' + String(s).padStart(2, '0');
  }

  return {
    PLATFORM_VERSION: PLATFORM_VERSION, problemId: problemId, TYPES: TYPES, DOMAINS: DOMAINS, FIELDS: FIELDS, STAGES: STAGES, VALUES: VALUES,
    FORBIDDEN: FORBIDDEN, SINGLE: SINGLE, kindOf: kindOf, equalValues: equalValues, clone: clone, hashStr: hashStr, seededShuffle: seededShuffle,
    validateItems: validateItems, buildSequence: buildSequence, blockWarnings: blockWarnings,
    applicable: applicable, stageOf: stageOf, stageNumbers: stageNumbers, stageShown: stageShown, nextStage: nextStage,
    stageCount: stageCount, answered: answered, stageComplete: stageComplete, normalizeAnswers: normalizeAnswers,
    exportResponse: exportResponse, buildExport: buildExport, validateExport: validateExport,
    resolveItem: resolveItem, validValue: validValue, buildGold: buildGold,
    median: median, fmtDuration: fmtDuration, fmtClock: fmtClock
  };
});
