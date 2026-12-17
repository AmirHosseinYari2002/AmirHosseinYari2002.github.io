// TRACE · Task C — unit tests of core.js (no dependencies):  node trace-task-c/tests/core.test.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const C = require('../core.js');

const ROOT = path.join(__dirname, '..');
const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/items.json'), 'utf8'));
const key = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/practice_key.json'), 'utf8'));
let n = 0;
function test(name, fn) { fn(); n++; console.log('ok  ' + name); }

test('fixture items validate', () => {
  const v = C.validateItems(fixture);
  assert.strictEqual(v.items.length, 3);
  assert.deepStrictEqual(v.study.block_size, 12);
});

test('unknown fields are dropped, forbidden fields refused, missing fields named', () => {
  const d = JSON.parse(JSON.stringify(fixture));
  d.items[0].extra_note = 'secret';
  assert.ok(!('extra_note' in C.validateItems(d).items[0]));
  d.items[0].model = 'GPT';
  assert.throws(() => C.validateItems(d), /T-D1.*"model".*blinding/);
  const e = JSON.parse(JSON.stringify(fixture));
  delete e.items[2].claims;
  assert.throws(() => C.validateItems(e), /Item "T-R1": missing field "claims"/);
  const f = JSON.parse(JSON.stringify(fixture));
  delete f.items[1].earlier_checks;
  assert.throws(() => C.validateItems(f), /T-K1.*earlier_checks/);
});

test('practice order is doubt, check, revision', () => {
  const v = C.validateItems(fixture);
  const s = C.buildSequence(v.items.slice().reverse(), 'math', 1, false);
  assert.deepStrictEqual(s.map(e => e.item_id), ['T-D1', 'T-K1', 'T-R1']);
  assert.ok(s.every(e => e.practice));
});

test('scored test mode: one scored block', () => {
  const v = C.validateItems(fixture);
  const s = C.buildSequence(v.items, 'math', 1, true);
  assert.strictEqual(s.length, 3);
  assert.ok(s.every(e => !e.practice && e.block_count === 1 && e.block_len === 3));
});

// Acceptance 9: 84 items in one domain -> 7 scored blocks of 12 in block order, doubt/check blocks first.
function synthetic() {
  const seg = (i, t) => ({ idx: i, text: t });
  const items = [];
  let k = 0;
  const mk = (type, block) => {
    const it = { item_id: 'X' + (1000 + k++), type, domain: 'math', practice: false, block, problem: { text: 'p', gold_answer: '1' },
      context_before: [seg(1, 'a'), seg(2, 'b')], anchor: [seg(3, 'c')] };
    if (type === 'doubt') it.context_after = [seg(4, 'd')];
    if (type === 'check') { it.target = [2]; it.earlier_checks = []; }
    if (type === 'revision') { it.claims = { prior: 'x', revised: 'y' }; it.propagation = k % 3 ? { question: 'q', value_prior: 'a', value_revised: 'b', later_segments: [seg(4, 'd')] } : null; }
    return it;
  };
  // blocks numbered so that revision blocks are NOT last in number order: 1,2 revision; 3,4 doubt/check; 5 revision; 6,7 doubt/check... -> need 4 dc blocks (48) and 3 rev blocks (36)
  const plan = { 1: 'rev', 2: 'dc', 3: 'rev', 4: 'dc', 5: 'dc', 6: 'rev', 7: 'dc' };
  Object.keys(plan).forEach(b => {
    for (let i = 0; i < 12; i++) items.push(mk(plan[b] === 'rev' ? 'revision' : (i % 2 ? 'check' : 'doubt'), Number(b)));
  });
  for (const t of ['revision', 'check', 'doubt']) { const it = mk(t, 0); it.practice = true; items.push(it); }
  return { study: fixture.study, items };
}
test('84 items -> 7 blocks of 12, doubt/check blocks first, in block order', () => {
  const v = C.validateItems(synthetic());
  const s = C.buildSequence(v.items, 'math', 101, false);
  assert.strictEqual(s.length, 87);
  assert.deepStrictEqual(s.slice(0, 3).map(e => e.type), ['doubt', 'check', 'revision']);
  const scored = s.filter(e => !e.practice);
  assert.strictEqual(scored.length, 84);
  const blocks = [];
  scored.forEach(e => { if (blocks[blocks.length - 1] !== e.block) blocks.push(e.block); });
  assert.deepStrictEqual(blocks, [2, 4, 5, 7, 1, 3, 6]);
  blocks.forEach(b => assert.strictEqual(scored.filter(e => e.block === b).length, 12));
  assert.ok(scored.every(e => e.block_count === 7));
  // same seed, same order; another seed, another order within blocks
  assert.deepStrictEqual(C.buildSequence(v.items, 'math', 101, false).map(e => e.item_id), s.map(e => e.item_id));
  assert.notDeepStrictEqual(C.buildSequence(v.items, 'math', 102, false).map(e => e.item_id), s.map(e => e.item_id));
  assert.deepStrictEqual(C.blockWarnings(v.items, 'math', 12), []);
});

test('stage machine follows Section 6', () => {
  const v = C.validateItems(fixture);
  const [D1, K1, R1] = v.items;
  assert.strictEqual(C.nextStage(D1, 1, { is_doubt: 'no' }), null);
  assert.strictEqual(C.nextStage(D1, 1, { is_doubt: 'yes', target_segments: [3] }), 2);
  assert.strictEqual(C.nextStage(D1, 2, { is_doubt: 'yes', response_type: 'none' }), null);
  assert.strictEqual(C.nextStage(D1, 2, { is_doubt: 'yes', response_type: 'check' }), 3);
  assert.ok(!C.stageComplete(D1, 2, { is_doubt: 'yes', response_type: 'check' }));
  assert.ok(C.stageComplete(D1, 2, { is_doubt: 'yes', response_type: 'none' }));
  assert.strictEqual(C.nextStage(K1, 2, { justified_reasons: ['none'], is_check: 'no' }), null);
  assert.strictEqual(C.nextStage(R1, 3, { is_revision: 'yes' }), 4);
  const noProp = Object.assign({}, R1, { propagation: null });
  assert.strictEqual(C.nextStage(noProp, 3, { is_revision: 'yes' }), null);
  assert.ok(!C.stageComplete(R1, 4, { is_revision: 'yes', question_ok: 'yes' }));
  assert.ok(C.stageComplete(R1, 4, { is_revision: 'yes', question_ok: 'yes', dependent_segments: [] }));
  assert.ok(!C.stageComplete(R1, 4, { is_revision: 'yes', question_ok: 'yes', dependent_segments: [7], use_value: {} }));
  assert.ok(C.stageComplete(R1, 4, { is_revision: 'yes', question_ok: 'yes', dependent_segments: [7], use_value: { 7: 'revised' } }));
  const n = C.normalizeAnswers(D1, { is_doubt: 'no', target_segments: [3] });
  assert.deepStrictEqual(n, { is_doubt: 'no', target_segments: null, response_type: null, response_segments: null, substantive: null, redundant: null });
});

test('practice key answers are complete and valid', () => {
  const v = C.validateItems(fixture);
  const byId = {};
  v.items.forEach(it => { byId[it.item_id] = it; });
  const records = {};
  v.items.forEach((it, i) => {
    const ans = {};
    C.FIELDS[it.type].forEach(f => { if (key[it.item_id][f] !== undefined) ans[f] = key[it.item_id][f]; });
    records[it.item_id] = { item_id: it.item_id, type: it.type, practice: true, position: i + 1, completed: true, answers: ans, seconds: 10, stage_seconds: { 1: 10 } };
  });
  const ex = C.buildExport({ annotator_id: 'T1', domain: 'math', study_id: 's', items_version: 'v', items_sha256: 'a'.repeat(64), started_at: new Date().toISOString() }, records, byId);
  assert.deepStrictEqual(C.validateExport(ex, byId), []);
  assert.strictEqual(ex.responses[0].truth_seconds, null);
});

test('adjudication: agreed questions are final, dependents follow the parent, sources are right', () => {
  const v = C.validateItems(fixture);
  const D1 = v.items[0];
  const X = { is_doubt: 'yes', target_segments: [3], response_type: 'check', response_segments: [5], substantive: 'yes', redundant: 'no' };
  const Y = { is_doubt: 'no', target_segments: null, response_type: null, response_segments: null, substantive: null, redundant: null };
  let r = C.resolveItem(D1, X, Y, {});
  assert.deepStrictEqual(r.pending.map(p => p.field), ['is_doubt']);
  r = C.resolveItem(D1, X, Y, { is_doubt: { value: 'no', note: 'n' } });
  assert.ok(r.complete);
  assert.strictEqual(r.final.target_segments, null);
  assert.strictEqual(r.source.is_doubt, 'adjudicated');
  assert.strictEqual(r.source.target_segments, 'adjudicated');
  assert.strictEqual(r.notes.is_doubt, 'n');
  r = C.resolveItem(D1, X, Y, { is_doubt: { value: 'yes' } });
  assert.deepStrictEqual(r.pending.map(p => p.field), ['target_segments', 'response_type']);
  r = C.resolveItem(D1, X, Y, { is_doubt: { value: 'yes' }, target_segments: { value: [3] }, response_type: { value: 'check' }, response_segments: { value: [5] },
    substantive: { value: 'yes' }, redundant: { value: 'no' } });
  assert.ok(r.complete);
  assert.deepStrictEqual(r.final, X);
  const same = C.resolveItem(D1, X, C.clone(X), {});
  assert.ok(same.complete && Object.values(same.source).every(s => s === 'agreed'));
});

test('adjudication of use_value per segment', () => {
  const v = C.validateItems(fixture);
  const R1 = v.items[2];
  const base = { is_revision: 'yes', prior_faithful: 'yes', revised_faithful: 'yes', relation: 'contradict', truth_prior: 'false', truth_revised: 'true', question_ok: 'yes', dependent_segments: [7] };
  const X = Object.assign({}, base, { use_value: { 7: 'revised' } }), Y = Object.assign({}, base, { use_value: { 7: 'prior' } });
  let r = C.resolveItem(R1, X, Y, {});
  assert.deepStrictEqual(r.pending.map(p => p.field), ['use_value.7']);
  r = C.resolveItem(R1, X, Y, { 'use_value.7': { value: 'revised' } });
  assert.ok(r.complete);
  assert.deepStrictEqual(r.final.use_value, { 7: 'revised' });
  assert.strictEqual(r.source.use_value, 'adjudicated');
  assert.strictEqual(r.source.relation, 'agreed');
  const g = C.buildGold({ domain: 'math', study_id: 's', items_version: 'v', items_sha256: 'x' }, [R1], { 'T-R1': r });
  assert.strictEqual(g.n_pending, 0);
  assert.strictEqual(g.items[0].source.use_value, 'adjudicated');
});

console.log('\n' + n + ' tests passed');
