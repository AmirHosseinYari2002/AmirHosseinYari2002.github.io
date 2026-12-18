// TRACE · Task C — end-to-end test of the acceptance checklist (Section 12) in headless Chromium.
//   node trace-task-c/tests/e2e.js          (needs the `playwright` package and a Chromium for it)
// Runs the site in local-only mode (config.js apiUrl empty) from a throw-away static server.
'use strict';
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { chromium } = require('playwright');
const C = require('../core.js');

const ROOT = path.join(__dirname, '..');
const OUT = process.env.E2E_OUT || fs.mkdtempSync(path.join(require('os').tmpdir(), 'taskc-'));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.md': 'text/markdown', '.woff2': 'font/woff2' };
const items = C.validateItems(JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/items.json'), 'utf8')));
const byId = {};
items.items.forEach(it => { byId[it.item_id] = it; });
const KEY = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/practice_key.json'), 'utf8'));
const external = [];

function serve() {
  return new Promise(res => {
    const srv = http.createServer((req, rsp) => {
      const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'index.html');
      if (!p.startsWith(ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { rsp.writeHead(404); rsp.end(); return; }
      rsp.writeHead(200, { 'Content-Type': TYPES[path.extname(p)] || 'application/octet-stream' });
      // local-only mode: never call the real backend from a test; always the test fixtures (tests/fixtures)
      if (path.basename(p) === 'config.js') { rsp.end(fs.readFileSync(p, 'utf8').replace(/apiUrl:\s*'[^']*'/, "apiUrl: ''").replace(/'data\/(items|practice_key|assignments|trajectories)\.json'/g, "'tests/fixtures/$1.json'")); return; }
      fs.createReadStream(p).pipe(rsp);
    }).listen(0, () => res(srv));
  });
}
let n = 0;
const ok = m => { n++; console.log('ok  ' + m); };

async function page(browser, base) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 860 }, acceptDownloads: true });
  const p = await ctx.newPage();
  p.on('pageerror', e => { throw new Error('page error: ' + e.message); });
  p.on('request', r => { if (!r.url().startsWith(base)) external.push(r.url()); });
  return p;
}
const field = (p, f) => p.locator('#qpanel .stage:not(.locked) .q[data-field="' + f + '"]');
// The step guidance opens by itself the first time a step is reached; dismiss it before interacting.
async function guideAway(p) {
  if (await p.locator('#stepGuide[open]').count()) { await p.click('#sgOk'); await p.waitForSelector('#stepGuide:not([open])', { state: 'attached' }); }
}
async function opt(p, f, v) { await guideAway(p); await field(p, f).locator('button.opt[data-v="' + v + '"]').click(); }
async function seg(p, idx) { await guideAway(p); await p.locator('#trace .sg.pick[data-idx="' + idx + '"]').click(); }
async function nextStep(p) { await guideAway(p); await p.locator('#nextBtn:not([disabled])').click(); }
async function type(p) { return (await p.textContent('#ibType')).split(' ')[0].toLowerCase(); }
// Transition screens; the question screen needs the "clear to me" tick first.
async function screenGo(p) {
  if (await p.locator('#probAck').count()) {
    assert.ok(await p.locator('#screenGo[disabled]').count(), 'question screen can be passed without the tick');
    await p.check('#probAck');
  }
  await p.click('#screenGo');
}
async function login(p, base, code, q) {
  await p.goto(base + 'index.html' + (q || ''));
  await p.fill('#inCode', code);
  await p.click('#signinBtn');
  await p.waitForSelector('#v-guide:not([hidden])');
  await p.check('#agree');
  await p.click('#guideNext');
}

// Answers of the practice key, entered through the interface; checks the staged reveal on the way.
async function answerKey(p, t) {
  const html = () => p.content();
  if (t === 'doubt') {
    let s = await html();
    assert.ok(!s.includes('16 - 20 + 6') && !s.includes('quadratic formula') && !s.includes('(x - 2)(x - 3)'), 'D1 stage 1 shows context_after');
    ok('doubt item: segments 5–8 are not in the page at stage 1 (acceptance 3)');
    assert.strictEqual(await p.locator('#stepGuide[open]').count(), 1, 'step guidance does not open on the first item');
    assert.ok((await p.textContent('#sgTitle')).startsWith('Doubt item · Step 1'));
    assert.ok((await p.textContent('#sgBody')).includes('voice a doubt'));
    assert.ok(!(await p.textContent('#guideHost')).includes('Substantive'), 'the start page still holds every step');
    await p.keyboard.press('Escape');
    assert.strictEqual(await p.locator('#stepGuide[open]').count(), 0);
    await p.click('#guideBtn');
    assert.ok((await p.textContent('#sgTitle')).startsWith('Doubt item · Step 1'));
    await guideAway(p);
    ok('step guidance opens once at the first doubt item, closes with Esc, and the Guidance button opens it again');
    assert.strictEqual(await p.locator('#ibTime, .ib-time').count(), 0, 'item timer is shown');
    assert.strictEqual(await p.locator('button.approach').count(), 0, 'approach option is shown');
    await opt(p, 'is_doubt', 'yes');
    await seg(p, 2);
    await seg(p, 3);
    assert.strictEqual(await p.locator('#trace .sg.sel').count(), 1, 'more than one doubted segment selected');
    assert.strictEqual(await p.locator('#trace .sg.sel[data-idx="3"]').count(), 1);
    ok('no timer, no "approach as a whole"; a second click replaces the selected segment');
    await p.keyboard.press('Enter');
    await p.waitForSelector('.q[data-field="response_type"]');
    assert.ok((await p.textContent('#sgTitle')).startsWith('Doubt item · Step 2'), 'step 2 guidance not shown');
    assert.ok((await html()).includes('16 - 20 + 6'));
    await opt(p, 'response_type', 'check');
    await seg(p, 5);
    await nextStep(p);
    await opt(p, 'substantive', 'yes');
    await opt(p, 'redundant', 'no');
    await nextStep(p);
  } else if (t === 'check') {
    let s = await html();
    assert.ok(s.includes('16 - 20 + 6'), 'K1 stage 1 hides the check episode');
    assert.strictEqual(await p.locator('#trace .sg.target[data-idx="3"]').count(), 1);
    assert.strictEqual(await p.locator('#trace .sg.anchor[data-idx="5"]').count(), 1);
    assert.ok((await p.textContent('#sgTitle')).startsWith('Check item · Step 1'));
    ok('check item: prefix and check episode shown together at stage 1, target and episode highlighted (acceptance 2, as changed)');
    await opt(p, 'justified_reasons', 'voiced_doubt');
    await nextStep(p);
    assert.ok((await html()).includes('16 - 20 + 6'));
    await guideAway(p);
    await p.keyboard.press('1'); // is_check = yes (keyboard)
    await p.keyboard.press('1'); // substantive = yes
    await p.keyboard.press('Enter');
    await p.waitForSelector('.q[data-field="redundant"]');
    await opt(p, 'redundant', 'no');
    await nextStep(p);
  } else {
    const gold = 'Gold answer';
    assert.ok(!(await html()).includes(gold) && !(await html()).includes('{2, 3}'));
    await opt(p, 'is_revision', 'yes');
    await nextStep(p);
    assert.ok(!(await html()).includes('{2, 3}'), 'gold shown at stage 2');
    assert.ok((await html()).includes('Prior claim'));
    await opt(p, 'prior_faithful', 'yes');
    await opt(p, 'revised_faithful', 'yes');
    await opt(p, 'relation', 'contradict');
    await nextStep(p);
    assert.ok((await html()).includes('{2, 3}'), 'gold not shown at stage 3');
    assert.strictEqual(await p.locator('#countdown, .countdown, #limitPrompt').count(), 0, 'truth countdown is shown');
    assert.ok((await html()).includes('textbooks'));
    assert.ok((await html()).includes('according to your own knowledge'));
    assert.ok((await html()).includes('do not use any AI assistant'.replace('do', 'Do')));
    await opt(p, 'truth_prior', 'false');
    await opt(p, 'truth_revised', 'true');
    await nextStep(p);
    assert.ok(!(await html()).includes('{2, 3}'), 'gold still shown at stage 4');
    await guideAway(p);
    const cb = p.locator('#trace .sg.later[data-idx="7"] input[type=checkbox]');
    assert.strictEqual(await cb.count(), 1);
    assert.strictEqual(await p.locator('#trace .uv').count(), 0);
    await cb.check();
    await p.waitForSelector('#trace .sg.later[data-idx="7"] .uv');
    ok('revision item: gold only at stage 3; stage 4 lists segment 7 with a checkbox and asks for a value once ticked (acceptance 4)');
    await p.locator('#trace .sg.later[data-idx="7"] .uv button[data-v="revised"]').click();
    await opt(p, 'question_ok', 'yes');
    await nextStep(p);
  }
}

(async () => {
  const srv = await serve();
  const base = 'http://localhost:' + srv.address().port + '/';
  const browser = await chromium.launch();

  /* ---------------- 1. T1: practice with feedback, export (acceptance 1–4) */
  let p = await page(browser, base);
  await login(p, base, 'test1');
  let dl = null;
  await p.waitForSelector('#v-screen:not([hidden])');
  const qs = await p.textContent('#screenHost');
  assert.ok(qs.includes('Read the question and the AI’s reasoning') && qs.includes('may be correct or incorrect') && !qs.includes('{2, 3}'), 'question screen before the first item');
  assert.ok(await p.locator('#screenHost .trajseg').count() === 7 && qs.includes('16 - 20 + 6'), 'reasoning not on the question screen');
  assert.ok(qs.includes('Later reasoning not shown (segments 8–8)') && await p.locator('#screenHost .gold .katex').count() === 1, 'gap marker or final answer missing');
  await screenGo(p);
  ok('question screen (question + the AI reasoning the items use, gaps marked, its final answer, "clear to me" tick required) before the first item of a question');
  for (const id of ['T-D1', 'T-K1', 'T-R1']) {
    while (await p.locator('#v-screen:not([hidden])').count()) await screenGo(p);
    await p.waitForSelector('#v-item:not([hidden])');
    const t = await type(p);
    assert.strictEqual(t, byId[id].type, 'practice order');
    await answerKey(p, t);
    await p.waitForSelector('#v-feedback:not([hidden])');
    const bad = await p.locator('table.fb tr.bad').count(), good = await p.locator('table.fb tr.ok').count();
    assert.strictEqual(bad, 0, id + ' feedback shows a mismatch');
    assert.ok(good >= 4);
    assert.ok((await p.textContent('#feedbackHost')).includes(KEY[id].feedback.slice(0, 30)));
    if (id === 'T-D1') await p.screenshot({ path: path.join(OUT, 'feedback.png'), fullPage: true });
    if (id === 'T-R1') dl = p.waitForEvent('download');
    await p.click('#feedbackGo');
  }
  ok('T1 completes the three practice items; feedback matches the practice key');
  const typeset = await p.evaluate(() => {
    const d = document.createElement('div');
    d.textContent = 'Inline $x^2 - 5x + 6$, \\(\\frac{a}{b}\\) and display \\[\\sqrt{2}\\] but plain x^2 stays.';
    document.body.appendChild(d); window.TaskUI.math(d);
    return { katex: d.querySelectorAll('.katex').length, text: d.textContent.includes('plain x^2 stays') };
  });
  assert.deepStrictEqual(typeset, { katex: 3, text: true });
  ok('LaTeX in $…$, \\(…\\) and \\[…\\] is typeset by KaTeX; plain text is left as it is');
  await p.waitForSelector('#v-finish:not([hidden])');
  const file = path.join(OUT, 'T1.json');
  await (await dl).saveAs(file);
  const ex1 = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.strictEqual(ex1.problems.length, 1); assert.ok(/^Q[0-9a-f]{12}$/.test(ex1.problems[0].problem_id) && ex1.problems[0].seconds >= 0 && ex1.problems[0].first_item_id === 'T-D1');
  ok('export lists the question acknowledgements (problem_id, time, seconds, note)');
  assert.deepStrictEqual(C.validateExport(ex1, byId), []);
  assert.strictEqual(ex1.responses.length, 3);
  ex1.responses.forEach(r => {
    Object.keys(KEY[r.item_id]).filter(k => k !== 'feedback').forEach(k => assert.ok(C.equalValues(r.answers[k], KEY[r.item_id][k]), r.item_id + '.' + k));
    assert.strictEqual(r.practice, true);
  });
  assert.strictEqual(ex1.responses[2].truth_capped, false);
  assert.ok(typeof ex1.responses[2].truth_seconds === 'number');
  ok('export validates against Section 8.3 and equals the practice key (acceptance 1)');
  await p.context().close();

  /* ---------------- 2. test mode, T2: resume mid-item, "no" ends items (acceptance 5, 6) */
  p = await page(browser, base);
  await login(p, base, 'test2', '?scored=1');
  let seen = 0;
  while (seen < 3) {
    await p.waitForSelector('#v-item:not([hidden]), #v-screen:not([hidden])');
    if (await p.locator('#v-screen:not([hidden])').count()) { await screenGo(p); continue; }
    const t = await type(p);
    if (t === 'doubt') {
      await opt(p, 'is_doubt', 'yes');
      await seg(p, 2);
      await nextStep(p);
      await p.waitForSelector('.q[data-field="response_type"]');
      await p.reload();
      await p.waitForSelector('#v-item:not([hidden])');
      assert.strictEqual(await p.locator('.stage.locked .q[data-field="is_doubt"] button.opt.on[data-v="yes"]').count(), 1);
      assert.strictEqual(await p.locator('.stage.locked button.opt[disabled]').count() > 0, true);
      assert.strictEqual(await p.locator('#trace .sg.sel[data-idx="2"]').count(), 1);
      assert.strictEqual(await p.locator('.stage:not(.locked) .q[data-field="response_type"]').count(), 1);
      ok('reload mid-item resumes at the same stage with earlier answers intact and locked (acceptance 6)');
      await opt(p, 'response_type', 'check');
      await seg(p, 5);
      await nextStep(p);
      await opt(p, 'substantive', 'yes');
      await opt(p, 'redundant', 'yes');
      await nextStep(p);
    } else if (t === 'check') {
      await opt(p, 'justified_reasons', 'risky_step');
      await nextStep(p);
      await opt(p, 'is_check', 'no');
      assert.strictEqual(await p.locator('.q[data-field="substantive"]').count(), 0);
      assert.ok((await p.textContent('#nextBtn')).includes('Finish item'));
      await nextStep(p);
    } else {
      await opt(p, 'is_revision', 'no');
      await nextStep(p);
    }
    seen++;
  }
  await p.waitForSelector('#v-screen:not([hidden])');
  assert.ok((await p.textContent('#screenHost')).includes('Block 1 of 1 is done'));
  ok('test mode (?scored=1): the three items form one scored block followed by a break screen');
  const dl2 = p.waitForEvent('download');
  await screenGo(p);
  await p.waitForSelector('#v-finish:not([hidden])');
  const file2 = path.join(OUT, 'T2.scored-test.json');
  await (await dl2).saveAs(file2);
  const ex2 = JSON.parse(fs.readFileSync(file2, 'utf8'));
  assert.deepStrictEqual(C.validateExport(ex2, byId), []);
  const r2 = Object.fromEntries(ex2.responses.map(r => [r.item_id, r]));
  assert.deepStrictEqual(r2['T-R1'].answers, { is_revision: 'no', prior_faithful: null, revised_faithful: null, relation: null, truth_prior: null,
    truth_revised: null, question_ok: null, dependent_segments: null, use_value: null });
  assert.strictEqual(r2['T-R1'].truth_seconds, null);
  assert.strictEqual(r2['T-K1'].answers.substantive, null);
  assert.strictEqual(r2['T-K1'].answers.redundant, null);
  assert.ok(ex2.responses.every(r => r.practice === false));
  ok('answering "no" ends the item and stores the remaining fields as null (acceptance 5)');
  await p.context().close();

  /* ---------------- 3. test mode, T1 (key answers) */
  p = await page(browser, base);
  await login(p, base, 'test1', '?scored=1');
  seen = 0;
  while (seen < 3) {
    await p.waitForSelector('#v-item:not([hidden]), #v-screen:not([hidden])');
    if (await p.locator('#v-screen:not([hidden])').count()) { await screenGo(p); continue; }
    await answerKey(p, await type(p));
    seen++;
  }
  await p.waitForSelector('#v-screen:not([hidden])');
  const dl3 = p.waitForEvent('download');
  await screenGo(p);
  const file3 = path.join(OUT, 'T1.scored-test.json');
  await (await dl3).saveAs(file3);
  await p.context().close();

  /* ---------------- 4. admin: blind adjudication and gold (acceptance 7) */
  p = await page(browser, base);
  await p.goto(base + 'admin.html');
  await p.fill('#adminCode', 'test-admin');
  await p.click('#gateForm button[type=submit]');
  await p.waitForSelector('#main:not([hidden])');
  await p.check('input[name=ses][value=scored-test]');
  await p.setInputFiles('#fileIn', [file2, file3]);
  await p.waitForFunction(() => document.getElementById('dataNote').textContent.includes('T2'));
  assert.ok((await p.textContent('#progressTable')).includes('finished'));
  await p.click('#adjDomains button.btn.primary');
  await p.waitForSelector('#adjWork:not([hidden]) .adjitem');
  for (let guard = 0; guard < 60; guard++) {
    const work = await p.textContent('#adjWork');
    assert.ok(!/T1|T2/.test(work), 'adjudication view shows annotator IDs');
    const open = p.locator('#adjWork .adjcard:not(.decided)');
    if (!(await open.count())) {
      const next = p.locator('#adjWork .adjitem:not(.done)');
      if (!(await next.count())) break;
      await next.first().click();
      continue;
    }
    const c = open.first();
    const take = c.locator('button', { hasText: /^Answer [XY]$/ });
    await take.first().click();
    await p.locator('#adjWork .adjcard:not(.decided)').first().locator('button', { hasText: 'Save decision' }).click();
  }
  await p.screenshot({ path: path.join(OUT, 'adjudication.png'), fullPage: true });
  ok('adjudication queue hides who answered what (acceptance 7)');
  const dl4 = p.waitForEvent('download');
  await p.locator('#adjDomains button', { hasText: 'Download gold/' }).click();
  const gfile = path.join(OUT, 'gold-math.json');
  await (await dl4).saveAs(gfile);
  const gold = JSON.parse(fs.readFileSync(gfile, 'utf8'));
  assert.strictEqual(gold.n_pending, 0);
  const ex3 = JSON.parse(fs.readFileSync(file3, 'utf8'));
  const a1 = Object.fromEntries(ex3.responses.map(r => [r.item_id, r.answers]));
  const a2 = Object.fromEntries(ex2.responses.map(r => [r.item_id, r.answers]));
  gold.items.forEach(g => {
    Object.keys(g.answers).forEach(f => {
      const agree = C.equalValues(a1[g.item_id][f], a2[g.item_id][f]) || (a1[g.item_id][f] === null && a2[g.item_id][f] === null);
      assert.ok(['agreed', 'adjudicated'].includes(g.source[f]), 'source of ' + g.item_id + '.' + f);
      if (agree && g.source[f] === 'agreed') assert.ok(C.equalValues(g.answers[f], a1[g.item_id][f]) || g.answers[f] === null);
      if (!agree) assert.strictEqual(g.source[f], 'adjudicated', g.item_id + '.' + f);
    });
    const it = byId[g.item_id];
    C.FIELDS[it.type].forEach(f => { if (!C.applicable(it, f, g.answers)) assert.strictEqual(g.answers[f], null); });
  });
  assert.strictEqual(gold.items.find(g => g.item_id === 'T-K1').source.substantive !== undefined, true);
  ok('gold export has the correct source values and dependent fields follow their parent (acceptance 7)');
  await p.context().close();

  /* ---------------- 5. blinding of the deployed files (acceptance 8) */
  const deployed = [];
  (function walk(d) {
    fs.readdirSync(d).forEach(f => {
      const q = path.join(d, f);
      if (['backend', 'tools', 'tests', 'private', 'README.md', 'lib'].includes(path.relative(ROOT, q))) return;
      if (fs.statSync(q).isDirectory()) walk(q); else deployed.push(q);
    });
  })(ROOT);
  const modelNames = /\b(GPT-?\d|gpt-oss|Gemini|Nemotron|Phi-4|Qwen|DeepSeek|claude-|GEM|NEM|PHI|QWN|DSR)\b/;
  deployed.filter(f => /\.(json|md|html)$/.test(f)).forEach(f => {
    const s = fs.readFileSync(f, 'utf8');
    assert.ok(!modelNames.test(s), 'model name in ' + f);
  });
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/items.json'), 'utf8'));
  raw.items.forEach(it => C.FORBIDDEN.forEach(k => assert.ok(!(k in it), k + ' in items.json')));
  ok('no model name, trace code, correctness label or judge verdict in the deployed data files (acceptance 8)');

  assert.deepStrictEqual(external, [], 'external requests: ' + external.join(', '));
  ok('no request leaves the site (KaTeX and fonts are bundled)');
  await browser.close();
  srv.close();
  console.log('\n' + n + ' checks passed · files in ' + OUT);
})().catch(e => { console.error(e); process.exit(1); });
