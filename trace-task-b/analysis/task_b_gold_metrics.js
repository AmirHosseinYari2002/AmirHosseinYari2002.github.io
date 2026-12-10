#!/usr/bin/env node
/* TRACE · Task B — LLM judges against the adjudicated GOLD action labels (researcher only).
 *
 * usage: node task_b_gold_metrics.js GOLD_JSON KEY_CSV OUT_JSON JUDGE_JSON...
 *   GOLD_JSON   TaskB/human_labels/taskB_gold_labels.json (format trace-task-b/gold-labels/v1, from admin.html)
 *   KEY_CSV     TaskA/private/key.csv (creator model, domain, outcome, position per window; never published)
 *   JUDGE_JSON  TaskB/judges/<judge>.json written by notebooks/taskB_judge_study.ipynb
 *
 * Reference = gold label (rows of every confusion matrix); a segment without a gold label (pending) or without a
 * judge label is left out. Same statistics code, seed and bootstrap as the researcher page (metrics.js): 95% CIs
 * are percentile bootstraps over WINDOWS (2,000 resamples, seed 20261115), because segments of a window are not
 * independent; paired differences use the same resamples for both sides.
 */
'use strict';
const fs = require('fs'), path = require('path');
const MX = require(path.join(__dirname, '..', 'metrics.js'));
const L = MX.LABELS, SEED = MX.SEED, NB = MX.N_BOOT;
const [GOLD, KEY, OUT, ...JF] = process.argv.slice(2);
if (!JF.length) { console.error('usage: node task_b_gold_metrics.js GOLD_JSON KEY_CSV OUT_JSON JUDGE_JSON...'); process.exit(2); }

const G = JSON.parse(fs.readFileSync(GOLD, 'utf8'));
if (G.format !== 'trace-task-b/gold-labels/v1') throw new Error('not a gold-labels file');
const W = G.windows, ids = W.map(w => w.id), WBY = Object.fromEntries(W.map(w => [w.id, w]));
const gold = Object.fromEntries(W.map(w => [w.id, w.gold.map(x => (L.includes(x) ? x : null))]));
const src = Object.fromEntries(W.map(w => [w.id, w.source]));
const ANN = G.annotators;
const human = Object.fromEntries(ANN.map(a => [a, Object.fromEntries(W.map(w => [w.id, (w.annotator_labels[a] || []).map(x => (L.includes(x) ? x : null))]))]));

// key.csv (researcher only)
function parseCsv(t) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < t.length; i++) { const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && t[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c; }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const h = rows.shift(); return rows.filter(r => r.length > 1).map(r => Object.fromEntries(h.map((k, i) => [k.trim(), (r[i] || '').trim()])));
}
const META = {};
parseCsv(fs.readFileSync(KEY, 'utf8')).forEach(r => { if (WBY[r.item_id] && String(r.practice).toLowerCase() !== 'true')
  META[r.item_id] = { model: r.model_code, domain: r.domain, outcome: String(r.correct).toLowerCase() === 'true' ? 'correct' : 'incorrect', position: r.position }; });
const missingMeta = ids.filter(i => !META[i]);

// judges
const J = {}, JINFO = {};
JF.forEach(f => { const d = JSON.parse(fs.readFileSync(f, 'utf8')), lab = {};
  ids.forEach(i => { const w = WBY[i], x = d.labels && d.labels[i];
    if (!Array.isArray(x) || x.length !== w.n_segments || (d.seg_sha256 && d.seg_sha256[i] !== w.seg_sha256)) throw new Error(d.judge + ': ' + i + ' does not match the gold segments');
    lab[i] = x.map(v => (L.includes(v) ? v : null)); });
  J[d.judge] = lab; JINFO[d.judge] = { model: d.model, provider: d.provider, package_version: d.package_version, cost_usd: d.cost_usd, created: d.created }; });
const JN = Object.keys(J);

// majority vote of all judges (ties -> null, i.e. abstain)
const vote = {};
ids.forEach(i => { vote[i] = gold[i].map((_, s) => { const c = {}; JN.forEach(n => { const v = J[n][i][s]; if (v) c[v] = (c[v] || 0) + 1; });
  const best = Object.entries(c).sort((a, b) => b[1] - a[1]); return best.length && (best.length === 1 || best[0][1] > best[1][1]) ? best[0][0] : null; }); });

// ---------------------------------------------------------------- helpers
const BI = MX.bootIdx(ids.length, NB, SEED);
const ci = v => MX.ci(v.filter(x => x === x));
const mask = (lab, keep) => Object.fromEntries(ids.map(i => [i, lab[i].map((x, s) => (keep(i, s) ? x : null))]));
const onlyAgreed = lab => mask(lab, (i, s) => src[i][s] === 'agreed');
const onlyAdj = lab => mask(lab, (i, s) => src[i][s] === 'adjudicated');
const take = (P, row) => row.map(k => P[k]);
function score(pred, ref, sub) {          // ref = rows; sub: optional subset of window ids
  const use = sub || ids, P = use.map(i => MX.confusion(ref[i], pred[i])), C = MX.sumC(P), st = MX.statsC(C);
  let nPred = 0, nRef = 0; use.forEach(i => ref[i].forEach((x, s) => { if (x) { nRef++; if (pred[i][s]) nPred++; } }));
  const wf1 = st.n ? L.reduce((t, l) => t + (st.per_label[l].f1 === st.per_label[l].f1 ? st.per_label[l].f1 * st.per_label[l].n_a : 0), 0) / st.n : NaN;
  return { P, C, st, coverage: nRef ? nPred / nRef : NaN, weighted_f1: wf1 };
}
const KEYS = ['po', 'kappa', 'alpha', 'pi', 'ac1', 'macro_f1'];
function withCI(pred, ref) {
  const s = score(pred, ref), boots = {};
  KEYS.forEach(k => { boots[k] = BI.map(row => MX.statsC(MX.sumC(take(s.P, row)))[k]); });
  const perLabel = {};
  L.forEach(l => { const p = s.st.per_label[l];
    perLabel[l] = { support: p.n_a, predicted: p.n_b, precision: p.precision, recall: p.recall, f1: p.f1,
      f1_ci: ci(BI.map(row => MX.statsC(MX.sumC(take(s.P, row))).per_label[l].f1)) }; });
  return { n: s.st.n, coverage: s.coverage, accuracy: s.st.po, kappa: s.st.kappa, alpha: s.st.alpha, pi: s.st.pi, ac1: s.st.ac1,
    macro_f1: s.st.macro_f1, weighted_f1: s.weighted_f1,
    ci: Object.fromEntries(KEYS.map(k => [k === 'po' ? 'accuracy' : k, ci(boots[k])])), per_label: perLabel,
    confusion: { rows: 'gold', cols: 'predicted', labels: L, matrix: s.C }, _P: s.P, _boots: boots };
}
const strip = o => { const c = Object.assign({}, o); delete c._P; delete c._boots; return c; };

// ---------------------------------------------------------------- 1. gold set
const dist = lab => { const d = Object.fromEntries(L.map(l => [l, 0])); let n = 0; ids.forEach(i => lab[i].forEach(x => { if (x) { d[x]++; n++; } })); return { n, counts: d, shares: Object.fromEntries(L.map(l => [l, n ? d[l] / n : NaN])) }; };
const nSrc = { agreed: 0, adjudicated: 0, pending: 0 }; ids.forEach(i => src[i].forEach(s => { nSrc[s]++; }));
const adjRows = W.flatMap(w => w.adjudications.map(a => Object.assign({ window: w.id }, a)));
const adjDecided = adjRows.filter(a => a.label);
const adjKept = adjDecided.filter(a => (a.candidates || []).includes(a.label)).length;
const adjBy = {}; adjDecided.forEach(a => { const k = (a.candidates || []).join(' ↔ ') + ' → ' + a.label; adjBy[k] = (adjBy[k] || 0) + 1; });
const goldInfo = { file_created_at: G.created_at, snapshot_id: G.snapshot_id, adjudicator_present: !!G.adjudicator, n_windows: ids.length,
  n_segments: G.n_segments, n_gold: G.n_gold, n_agreed: nSrc.agreed, n_adjudicated: nSrc.adjudicated, n_pending: nSrc.pending, complete: nSrc.pending === 0,
  pending: adjRows.filter(a => !a.label).map(a => ({ window: a.window, segment: a.seg, candidates: a.candidates })),
  adjudication: { disputes: adjRows.length, decided: adjDecided.length, with_reason: adjDecided.filter(a => a.reason).length,
    kept_an_annotator_label: adjKept, chose_a_third_label: adjDecided.length - adjKept, outcomes: adjBy },
  label_distribution: dist(gold) };

// ---------------------------------------------------------------- 2. each annotator against gold (reference only: gold is built from them)
const annVsGold = {}; ANN.forEach((a, k) => { const r = withCI(human[a], gold), adj = score(onlyAdj(human[a]), gold);
  annVsGold['annotator_' + (k + 1)] = Object.assign(strip(r), { adjudicated_segments: { n: adj.st.n, accuracy: adj.st.po } }); });

// ---------------------------------------------------------------- 3. judges against gold
const R = {}; const preds = Object.assign({}, J, { 'majority-vote': vote });
Object.keys(preds).forEach(n => {
  const r = withCI(preds[n], gold);
  const ag = score(onlyAgreed(preds[n]), gold), ad = score(onlyAdj(preds[n]), gold);
  const dAd = (() => { const P = ad.P; return { n: ad.st.n, accuracy: ad.st.po, accuracy_ci: ci(BI.map(row => MX.statsC(MX.sumC(take(P, row))).po)) }; })();
  R[n] = Object.assign(r, { agreed_segments: { n: ag.st.n, accuracy: ag.st.po, kappa: ag.st.kappa, macro_f1: ag.st.macro_f1 }, adjudicated_segments: dAd, label_distribution: dist(preds[n]) });
});
// ranking and paired differences against the best judge (by alpha)
const rank = JN.slice().sort((a, b) => R[b].alpha - R[a].alpha), best = rank[0];
const paired = {};
JN.filter(n => n !== best).forEach(n => { const d = {};
  ['po', 'alpha', 'macro_f1'].forEach(k => { const v = R[best]._boots[k].map((x, b) => x - R[n]._boots[k][b]).filter(x => x === x);
    d[k === 'po' ? 'accuracy' : k] = { diff: (k === 'po' ? R[best].accuracy : R[best][k]) - (k === 'po' ? R[n].accuracy : R[n][k]), ci: MX.ci(v), p_one_sided: v.filter(x => x <= 0).length / v.length }; });
  paired[best + ' − ' + n] = d; });
// judge vs gold alpha compared with human-human alpha on the same windows (corrected labels)
const PHH = ids.map(i => MX.confusion(human[ANN[0]][i], human[ANN[1]][i])), hh = MX.statsC(MX.sumC(PHH));
const hhBoot = BI.map(row => MX.statsC(MX.sumC(take(PHH, row))).alpha);
const vsHH = {}; Object.keys(R).forEach(n => { const v = R[n]._boots.alpha.map((x, b) => x - hhBoot[b]).filter(x => x === x);
  vsHH[n] = { judge_gold_alpha: R[n].alpha, human_human_alpha: hh.alpha, diff: R[n].alpha - hh.alpha, ci: MX.ci(v), lower_one_sided_95: MX.lower1(v) }; });

// ---------------------------------------------------------------- 4. strata (key.csv)
const strata = {};
['model', 'domain', 'outcome', 'position'].forEach(f => {
  const groups = {}; ids.forEach(i => { const g = META[i] && META[i][f]; if (g) (groups[g] = groups[g] || []).push(i); });
  strata[f] = {};
  Object.keys(groups).sort().forEach(g => { const sub = groups[g], row = { windows: sub.length };
    const hs = MX.statsC(MX.sumC(sub.map(i => MX.confusion(human[ANN[0]][i], human[ANN[1]][i]))));
    row.human_human = { alpha: hs.alpha, accuracy: hs.po };
    row.gold_segments = sub.reduce((t, i) => t + gold[i].filter(Boolean).length, 0);
    row.adjudicated_share = sub.reduce((t, i) => t + src[i].filter(x => x === 'adjudicated').length, 0) / row.gold_segments;
    row.judges = {}; Object.keys(preds).forEach(n => { const s = score(preds[n], gold, sub).st; row.judges[n] = { n: s.n, accuracy: s.po, kappa: s.kappa, alpha: s.alpha, macro_f1: s.macro_f1 }; });
    strata[f][g] = row; });
  // per judge: worst group gap in alpha vs the judge's overall alpha
});
const worstModel = {}; Object.keys(preds).forEach(n => { const m = strata.model, ks = Object.keys(m);
  const w = ks.reduce((a, b) => (m[b].judges[n].alpha < m[a].judges[n].alpha ? b : a));
  worstModel[n] = { model: w, alpha: m[w].judges[n].alpha, gap_to_overall: m[w].judges[n].alpha - R[n].alpha }; });

// ---------------------------------------------------------------- 5. judges among themselves
const jj = {}; JN.forEach((a, x) => JN.forEach((b, y) => { if (y <= x) return; const s = MX.statsC(MX.sumC(ids.map(i => MX.confusion(J[a][i], J[b][i])))); jj[a + ' ↔ ' + b] = { accuracy: s.po, kappa: s.kappa, alpha: s.alpha }; }));
const jjAlpha = MX.alphaMulti(JN.map(n => J[n]), ids);
// error overlap: segments every judge gets wrong
let allWrong = 0, anyRight = 0, nn = 0; const allWrongBy = {};
ids.forEach(i => gold[i].forEach((g, s) => { if (!g) return; nn++; const ok = JN.filter(n => J[n][i][s] === g).length; if (ok === 0) { allWrong++; const k = src[i][s]; allWrongBy[k] = (allWrongBy[k] || 0) + 1; } else anyRight++; }));

// ---------------------------------------------------------------- write
const out = {
  format: 'trace-task-b/gold-metrics/v1', created_at: new Date().toISOString(),
  description: 'LLM judges (reasoning-anatomy package, gold segments) against the adjudicated Task B gold action labels. Rows of every confusion matrix = gold. ' +
    'CIs: 95% percentile bootstrap over windows (' + NB + ' resamples, seed ' + SEED + '). Segments without a gold or judge label are left out. ' +
    'annotators_vs_gold is a reference only: the gold labels are built from the annotators\' labels, so their agreement with gold is inflated by construction.',
  inputs: { gold: path.basename(GOLD), key: path.basename(KEY), judges: JINFO, windows_without_key: missingMeta },
  labels: L, gold: goldInfo,
  human_human_corrected: { alpha: hh.alpha, kappa: hh.kappa, accuracy: hh.po, alpha_ci: ci(hhBoot) },
  judges_vs_gold: Object.fromEntries(Object.keys(R).map(n => [n, strip(R[n])])),
  ranking_by_alpha: rank, paired_differences_vs_best: paired, judge_gold_alpha_minus_human_human_alpha: vsHH,
  annotators_vs_gold: annVsGold, strata, worst_creator_model: worstModel,
  judges_among_themselves: { pairs: jj, krippendorff_alpha_all_judges: jjAlpha, segments_all_judges_wrong: allWrong, of: nn, all_wrong_by_source: allWrongBy }
};
fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
console.log('wrote', OUT);
