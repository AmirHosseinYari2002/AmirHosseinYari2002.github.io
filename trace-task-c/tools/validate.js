#!/usr/bin/env node
// TRACE · Task C — check study files before deploying, with the same code the site uses.
//   node trace-task-c/tools/validate.js data/items.json                       items file + block order per domain
//   node trace-task-c/tools/validate.js data/items.json annotations/M1.json   also check exports against Section 8.3
'use strict';
const fs = require('fs');
const path = require('path');
const C = require('../core.js');

const args = process.argv.slice(2);
if (!args.length) { console.error('usage: validate.js items.json [export.json ...]'); process.exit(2); }
let v;
try { v = C.validateItems(JSON.parse(fs.readFileSync(args[0], 'utf8'))); }
catch (e) { console.error('items.json is NOT valid:\n  ' + (e.problems || [e.message]).join('\n  ')); process.exit(1); }
const byId = {};
v.items.forEach(it => { byId[it.item_id] = it; });
console.log(`items.json OK: ${v.study.study_id} · ${v.study.items_version} · ${v.items.length} items`);
let bad = 0;
C.DOMAINS.forEach(dom => {
  const its = v.items.filter(it => it.domain === dom);
  if (!its.length) return;
  const seq = C.buildSequence(v.items, dom, 1, false);
  const sc = seq.filter(e => !e.practice);
  const blocks = [];
  sc.forEach(e => { if (blocks[blocks.length - 1] !== e.block) blocks.push(e.block); });
  const count = t => sc.filter(e => e.type === t).length;
  console.log(`  ${dom}: ${seq.length - sc.length} practice (${seq.filter(e => e.practice).map(e => e.type).join(', ')}), ` +
    `${sc.length} scored (doubt ${count('doubt')}, check ${count('check')}, revision ${count('revision')}, ` +
    `${its.filter(it => !it.practice && it.type === 'revision' && it.propagation).length} with propagation); blocks in order: ${blocks.join(' → ') || '—'}`);
  C.blockWarnings(v.items, dom, v.study.block_size).forEach(w => console.log('    warning: ' + w));
});
args.slice(1).forEach(f => {
  const ex = JSON.parse(fs.readFileSync(f, 'utf8'));
  const p = C.validateExport(ex, byId);
  if (p.length) { bad++; console.log(`${path.basename(f)}: ${p.length} problem(s)\n  ` + p.join('\n  ')); }
  else console.log(`${path.basename(f)}: valid export (${ex.annotator_id}, ${ex.responses.length} responses, ${ex.responses.filter(r => r.completed).length} completed)`);
});
process.exit(bad ? 1 : 0);
