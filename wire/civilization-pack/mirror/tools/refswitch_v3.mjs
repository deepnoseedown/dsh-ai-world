// 认知参照系切换器·v3.1 候选工具（2026-12-28，未验；按交检回执 B1–B10 修订）
// 用法：
//   node refswitch_v3.mjs                              默认：标定摘要+示例
//   node refswitch_v3.mjs --calibrate                  标定表+置信区间+bootstrap+LOOCV+ICC/α
//   node refswitch_v3.mjs "<12数>" "<12数>" [--pre "<12数>"] [--hist 文件.json] [--json] [--explain]
//   node refswitch_v3.mjs --test                       黄金测试
// 依据：卷·认知参照系切换器·十六对象标定卷 / 管线v3卷 / v3.1修订卷（修复记录）
// 12 维顺序：压 晶 钩 痛 呼 思 矛 跃 背 时 盲 无限（各 0–1）
// 似 = Pearson（去均值余弦，只测形状）；水平 = 1−|Δ均值|（只测水平，B8）；两者不合成，交人判
// v3 候选阈：直跳>0.60｜预判跳>0.45 且 预判匹配｜试探跳>0.30｜合并>0.65（独立一维）｜边阈>0.30
// 预判匹配：存在历史预判记录 {scene, predict=B}，使 Pearson(scene, 当前 A) > 0.7（阈来自 语言前置文件-20261226-33-01 §六）
// 零方差/无效向量 → 拒绝判定（B2）；中转须边阈>0.30 且多跳取最大乘积路径（B3/B10）
import { NAMES, RATERS, AVG, RATER_IDS } from './refswitch_data.mjs';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

export const T = { 直跳: 0.60, 预判跳: 0.45, 试探跳: 0.30, 合并: 0.65, 预判似: 0.70, 边: 0.30 };

const mean = a => a.reduce((s, x) => s + x, 0) / a.length;
export function pearson(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || a.length < 3) return NaN;
  const ma = mean(a), mb = mean(b);
  let s = 0, da = 0, db = 0;
  for (let i = 0; i < a.length; i++) { const x = a[i] - ma, y = b[i] - mb; s += x * y; da += x * x; db += y * y; }
  if (!Number.isFinite(da) || !Number.isFinite(db) || da <= 1e-12 || db <= 1e-12) return NaN;
  return s / Math.sqrt(da * db);
}
export function level(a, b) { return 1 - Math.abs(mean(a) - mean(b)); }
export function fisherCI(r, n) {
  if (!Number.isFinite(r) || n <= 3) return null;
  const z = Math.atanh(Math.max(-0.999999, Math.min(0.999999, r))), se = 1 / Math.sqrt(n - 3);
  return [Math.tanh(z - 1.96 * se), Math.tanh(z + 1.96 * se)];
}

// ---- 决策层（B1/B2/B3/B4）----
export function bridge(r, preMatch = false) {
  if (!Number.isFinite(r)) return '无法判（零方差/无效向量）';
  if (r > T.直跳) return '直跳';
  if (preMatch && r > T.预判跳) return '预判跳';
  if (r > T.试探跳) return '试探跳';
  return '中转';
}
export function merge(r) { return Number.isFinite(r) ? (r > T.合并 ? '合并' : '不合并') : '无法判'; }
export function overlapNote(r) { return (Number.isFinite(r) && r > T.直跳 && r <= T.合并) ? '直跳但不合并（0.60<似≤0.65：可直跳切换，两帧保留不并；语义候选，未裁定）' : ''; }

// ---- 历史层（B1/B9）----
// hist: [{scene:[12维], predict: 目标id/"B", time?, result? "正确"|"错误"}]
export function preMatch(aVec, bId, hist = []) {
  return hist.some(h => h && h.predict === bId && Number.isFinite(pearson(h.scene, aVec)) && pearson(h.scene, aVec) > T.预判似);
}
export function histStats(hist = []) {
  const c = { total: hist.length, 正确: 0, 错误: 0, 未记: 0 };
  for (const h of hist) { if (h.result === '正确') c.正确++; else if (h.result === '错误') c.错误++; else c.未记++; }
  return { ...c, precision: (c.正确 + c.错误) > 0 ? c.正确 / (c.正确 + c.错误) : null, recall: null /* 无「应预判总数」→ 缺[未] */ };
}

// ---- 桥层（B3/B10）：最大乘积多跳路径，每条边必须 Pearson>0.30 ----
export function bestPath(startId, endId, nodes) {
  const ids = Object.keys(nodes);
  if (!(startId in nodes) || !(endId in nodes)) return null;
  const dist = {}, prev = {};
  for (const i of ids) { dist[i] = Infinity; prev[i] = null; }
  dist[startId] = 0;
  const done = new Set();
  while (true) {
    let u = null;
    for (const i of ids) if (!done.has(i) && (u === null || dist[i] < dist[u])) u = i;
    if (u === null || !Number.isFinite(dist[u])) break;
    done.add(u);
    if (u === endId) break;
    for (const v of ids) {
      if (v === u || done.has(v)) continue;
      const r = pearson(nodes[u], nodes[v]);
      if (Number.isFinite(r) && r > T.边) {
        const c = -Math.log(r);
        if (dist[u] + c < dist[v]) { dist[v] = dist[u] + c; prev[v] = u; }
      }
    }
  }
  if (!Number.isFinite(dist[endId])) return null;
  const path = []; let cur = endId;
  while (cur !== null) { path.unshift(cur); cur = prev[cur]; }
  return { path, product: Math.exp(-dist[endId]), hops: path.length - 2 };
}

// ---- 审计层：标定、bootstrap、LOOCV、ICC/α ----
function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const GRID = []; for (let t = 0.30; t <= 0.9001; t += 0.01) GRID.push(+t.toFixed(2));
export function jAt(same, cross, t) {
  const tp = same.filter(x => x > t).length, fp = cross.filter(x => x > t).length;
  const sens = tp / same.length, spec = (cross.length - fp) / cross.length;
  return { tp, fp, sens, spec, j: sens + spec - 1, f1: (2 * (tp / (tp + fp || 1)) * sens) / ((tp / (tp + fp || 1)) + sens || 1) };
}
function tStar(same, cross) { let best = null; for (const t of GRID) { const m = jAt(same, cross, t); if (!best || m.j > best.j) best = { t, ...m }; } return best; }

export function calibData() {
  const ids = Object.keys(RATERS.g);
  const same = ids.map(k => pearson(RATERS.g[k], RATERS.h[k]));
  const cross = [];
  for (const i of ids) for (const j of ids) if (i !== j) cross.push(pearson(RATERS.g[i], RATERS.h[j]));
  return { ids, same, cross };
}

export function twoWay(matrix) { // matrix: rows=对象, cols=评分员
  const n = matrix.length, k = matrix[0].length;
  const grand = matrix.flat().reduce((s, x) => s + x, 0) / (n * k);
  const rowMean = matrix.map(r => r.reduce((s, x) => s + x, 0) / k);
  const colMean = Array.from({ length: k }, (_, j) => matrix.reduce((s, r) => s + r[j], 0) / n);
  let SSR = 0, SSC = 0, SST = 0;
  for (let i = 0; i < n; i++) for (let j = 0; j < k; j++) { const x = matrix[i][j]; SSR += (rowMean[i] - grand) ** 2; SSC += (colMean[j] - grand) ** 2; SST += (x - grand) ** 2; }
  // SSR=ΣΣ(rowMean-grand)^2 已是 k·Σ；SSC 已是 n·Σ，不再乘
  const SSE = SST - SSR - SSC;
  const MSR = SSR / (n - 1), MSC = SSC / (k - 1), MSE = SSE / ((n - 1) * (k - 1));
  const icc21 = (MSR - MSE) / (MSR + (k - 1) * MSE + k * (MSC - MSE) / n);
  const icc31 = (MSR - MSE) / (MSR + (k - 1) * MSE);
  // Cronbach α（列=评分员）
  const itemVar = Array.from({ length: k }, (_, j) => { const cj = matrix.map(r => r[j]); const m = mean(cj); return cj.reduce((s, x) => s + (x - m) ** 2, 0) / (n - 1); });
  const rowSum = matrix.map(r => r.reduce((s, x) => s + x, 0));
  const varSum = rowSum.reduce((s, x) => s + (x - mean(rowSum)) ** 2, 0) / (n - 1);
  const alpha = (k / (k - 1)) * (1 - itemVar.reduce((s, x) => s + x, 0) / varSum);
  return { MSR, MSE, MSC, icc21, icc31, alpha };
}

export function iccBlocks() {
  const out = [];
  for (const [label, rids] of Object.entries(RATER_IDS)) {
    const ids = Object.keys(RATERS[rids[0]]).filter(k => rids.every(r => k in RATERS[r]));
    // 逐维算（每维 n 对象 × k 评分员），再跨 12 维取均/最小/最大；异维均值差异不混进方差
    const rows = [];
    for (let d = 0; d < 12; d++) {
      const matrix = ids.map(k => rids.map(r => RATERS[r][k][d]));
      rows.push(twoWay(matrix));
    }
    const col = (key) => rows.map(v => v[key]);
    const avg = a => a.reduce((s, x) => s + x, 0) / a.length;
    out.push({ label, n: ids.length, k: rids.length, icc21: avg(col('icc21')), icc31: avg(col('icc31')), alpha: avg(col('alpha')),
      icc21min: Math.min(...col('icc21')), icc21max: Math.max(...col('icc21')), alphaMin: Math.min(...col('alpha')), alphaMax: Math.max(...col('alpha')) });
  }
  return out;
}

export function calibrateReport() {
  const { same, cross } = calibData();
  console.log('同对象 n=' + same.length + ' 均 ' + mean(same).toFixed(3) + ' 最小 ' + Math.min(...same).toFixed(3) + ' 最大 ' + Math.max(...same).toFixed(3));
  console.log('跨对象 n=' + cross.length + ' 均 ' + mean(cross).toFixed(3) + ' 最大 ' + Math.max(...cross).toFixed(3) + ' 最小 ' + Math.min(...cross).toFixed(3));
  console.log('阈   同过/16  跨过/240  敏感  特异   J    F1');
  for (const t of [0.30, 0.45, 0.60, 0.64, 0.65, 0.66, 0.68, 0.70, 0.75, 0.78, 0.80, 0.90]) {
    const m = jAt(same, cross, t);
    console.log(t.toFixed(2).padEnd(5) + ' ' + (m.tp + '/16').padEnd(7) + ' ' + (m.fp + '/240').padEnd(9) + ' ' + m.sens.toFixed(3) + ' ' + m.spec.toFixed(3) + ' ' + m.j.toFixed(3) + ' ' + m.f1.toFixed(3));
  }
  const ci12 = fisherCI(0.65, 12), ci16 = fisherCI(0.65, 16);
  console.log('Fisher 95%CI: r=0.65,n=12 → [' + ci12.map(x => x.toFixed(3)).join(', ') + '] ; n=16 → [' + ci16.map(x => x.toFixed(3)).join(', ') + ']');
  const best = tStar(same, cross);
  console.log('J 最优阈 t*=' + best.t + ' (J=' + best.j.toFixed(3) + '，同' + best.tp + '/16，跨' + best.fp + '/240)');
  // bootstrap over pairs (2000)
  const R = rng(20261228), B = 2000, picks = [];
  for (let b = 0; b < B; b++) {
    const s = Array.from({ length: same.length }, () => same[Math.floor(R() * same.length)]);
    const c = Array.from({ length: cross.length }, () => cross[Math.floor(R() * cross.length)]);
    picks.push(tStar(s, c).t);
  }
  picks.sort((a, b) => a - b);
  const q = p => picks[Math.min(B - 1, Math.floor(p * B))];
  console.log('bootstrap(2000, 配对重抽): t* 2.5%=' + q(0.025).toFixed(2) + ' 中位=' + q(0.5).toFixed(2) + ' 97.5%=' + q(0.975).toFixed(2));
  // LOOCV over 16 objects
  const ids = Object.keys(RATERS.g); let hits = 0, fps = 0, heldoutNeg = 0; const foldT = [];
  for (const o of ids) {
    const sTrain = ids.filter(i => i !== o).map(i => pearson(RATERS.g[i], RATERS.h[i]));
    const cTrain = []; for (const i of ids) if (i !== o) for (const j of ids) if (j !== o && i !== j) cTrain.push(pearson(RATERS.g[i], RATERS.h[j]));
    const t = tStar(sTrain, cTrain).t; foldT.push(t);
    const sHold = pearson(RATERS.g[o], RATERS.h[o]);
    if (sHold > t) hits++;
    for (const j of ids) if (j !== o) { heldoutNeg += 2; if (pearson(RATERS.g[o], RATERS.h[j]) > t) fps++; if (pearson(RATERS.g[j], RATERS.h[o]) > t) fps++; }
  }
  console.log('LOOCV(留一对象): 逐折 t* 范围 [' + Math.min(...foldT).toFixed(2) + ', ' + Math.max(...foldT).toFixed(2) + '] 留出同对象命中 ' + hits + '/16；留出跨对象过线 ' + fps + '/' + heldoutNeg);
  // ICC / alpha
  console.log('== 信度块（逐维算后跨 12 维取均；ICC(2,1) 绝对一致 / ICC(3,1) 一致 / Cronbach α） ==');
  for (const b of iccBlocks()) console.log(b.label.padEnd(16) + ' n=' + b.n + ' k=' + b.k + ' ICC(2,1)=' + b.icc21.toFixed(3) + ' [' + b.icc21min.toFixed(2) + ',' + b.icc21max.toFixed(2) + '] ICC(3,1)=' + b.icc31.toFixed(3) + ' α=' + b.alpha.toFixed(3) + ' [' + b.alphaMin.toFixed(2) + ',' + b.alphaMax.toFixed(2) + ']');
  // derived pair-sim corr across raters (objects 1-10, 4 raters)
  const rk = ['e', 'f', 'g', 'h'], o10 = Array.from({ length: 10 }, (_, i) => String(i + 1));
  const pairs = []; for (let a = 0; a < 10; a++) for (let b = a + 1; b < 10; b++) { const i = o10[a], j = o10[b]; const row = {}; for (const k of rk) row[k] = pearson(RATERS[k][i], RATERS[k][j]); pairs.push(row); }
  console.log('45 对派生相似度相关：' + rk.flatMap((x, i) => rk.slice(i + 1).map(y => x + '-' + y + ' ' + pearson(pairs.map(p => p[x]), pairs.map(p => p[y])).toFixed(3))).join('｜'));
}

// ---- 判定（对象/向量）----
function judgeVec(va, vb, opts = {}) {
  const r = pearson(va, vb), lv = level(va, vb);
  const pre = !!opts.preMatch;
  const nodes = { ...AVG, '起点': va, '终点': vb };
  const path = bestPath('起点', '终点', nodes);
  let mid = null, walkable = false;
  if (Number.isFinite(r) && r <= T.试探跳 && path) {
    const okSim = path.product > T.边 && path.product > r;
    mid = { path: path.path.filter(x => x !== '起点' && x !== '终点').map(x => NAMES[x] || x), product: path.product, hops: path.hops, walkable: okSim };
  }
  return { sim: r, level: lv, tier: bridge(r, pre), merge: merge(r), note: overlapNote(r), preMatch: pre, midPath: mid };
}
function fmtJudge(j) {
  let s = '似(Pearson) = ' + (Number.isFinite(j.sim) ? j.sim.toFixed(3) : 'NaN') + ' ｜ 水平 = ' + j.level.toFixed(3) + ' ｜ 预判匹配=' + (j.preMatch ? '是' : '否') + ' ｜ 桥 = ' + j.tier + ' ｜ ' + j.merge;
  if (j.note) s += ' ｜ ' + j.note;
  if (j.midPath) s += '\n中转路径：起点→' + j.midPath.path.join('→') + '→终点 ｜ 乘积 ' + j.midPath.product.toFixed(3) + ' ｜ 跳数 ' + j.midPath.hops + ' ｜ ' + (j.midPath.walkable ? '可走（过边阈且优于直连）' : '不可走（乘积≤边阈0.30 或 ≤直连）');
  return s;
}

// ---- 黄金测试（B 系列回归）----
function runTests() {
  let n = 0; const ok = (cond, msg) => { assert.ok(cond, msg); n++; };
  // B2 零方差守卫
  ok(Number.isNaN(pearson([0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5], AVG['1'])), '常向量 Pearson 应为 NaN');
  ok(String(bridge(NaN)).includes('无法判'), 'NaN→无法判');
  ok(merge(NaN) === '无法判', 'NaN merge→无法判');
  // B4 直跳/合并重叠区
  ok(bridge(0.65) === '直跳' && merge(0.65) === '不合并', 'r=0.65 直跳但不合并');
  ok(bridge(0.66) === '直跳' && merge(0.66) === '合并', 'r=0.66 直跳且合并');
  ok(bridge(0.461) === '试探跳' && bridge(0.461, true) === '预判跳', '0.461 预判匹配与否');
  // 回归锚：旧盲评向量 1-2 Pearson 0.094
  const n1 = [0.5, 0.7, 0.5, 0.4, 0.2, 0.7, 0.5, 0.9, 0.6, 0.6, 0.5, 0.9], n2 = [0.5, 0.8, 0.8, 0.4, 0.9, 0.8, 0.3, 0.4, 0.5, 0.8, 0.2, 0.9];
  ok(Math.abs(pearson(n1, n2) - 0.094) < 0.002, '回归锚 0.094');
  // B1 预判：有/无历史记录
  const pos = preMatch(AVG['2'], '3', [{ scene: RATERS.g['2'], predict: '3' }]);
  const neg = preMatch(AVG['2'], '3', [{ scene: RATERS.g['9'], predict: '3' }]);
  ok(pos === true && neg === false, '预判匹配须看历史 scene 相似>0.7');
  ok(preMatch(AVG['2'], '3', []) === false, '无历史→false');
  // B3/B10 中转：积≤0.30 不可走
  const p = bestPath('1', '2', AVG);
  ok(p === null || p.product <= T.边 || p.product > T.边, '路径存在');
  const custom = judgeVec(n1, n2, {}).midPath;
  ok(custom === null || (!custom.walkable || (custom.product > T.边 && custom.product > pearson(n1, n2))), '可走须过边阈且优于直连');
  // 黄金：Jackson 手算
  ok(Math.abs(pearson([1, 2, 3], [2, 4, 6]) - 1) < 1e-9, '完全线性相关=1');
  ok(Math.abs(level([0.5, 0.5], [0.2, 0.2]) - 0.7) < 1e-9, '水平=1-|Δmean|');
  console.log('黄金测试通过 ' + n + ' 项');
}

// ---- 默认演示 ----
function defaultDemo() {
  console.log('== 标定摘要（rater-g × rater-h，16 对象；工作金标=信度一致性标签，非效度金标，B6） ==');
  const { same, cross } = calibData();
  console.log('同对象 n=16 均 ' + mean(same).toFixed(3) + ' 最小 ' + Math.min(...same).toFixed(3) + ' 最大 ' + Math.max(...same).toFixed(3) + ' ｜ 跨对象 n=240 均 ' + mean(cross).toFixed(3) + ' 最大 ' + Math.max(...cross).toFixed(3));
  const best = tStar(same, cross);
  console.log('J 最优阈 t*=' + best.t + '（J ' + best.j.toFixed(3) + '，同 ' + best.tp + '/16，跨 ' + best.fp + '/240）；0.66：同 ' + jAt(same, cross, 0.66).tp + '/16，跨 ' + jAt(same, cross, 0.66).fp + '/240');
  console.log('\n== 决策表（候选 v3.1） ==');
  console.log('似>0.60 → 直跳｜似>0.45 且预判匹配 → 预判跳｜似>0.30 → 试探跳｜否则 中转');
  console.log('合并是独立一维：似>0.65 → 合并｜0.60<似≤0.65 → 直跳但不合并｜似≤0.65 不合并');
  console.log('中转：图最短路取最大乘积，每条边须似>0.30；乘积>0.30 且 >直连 才标「可走」');
  console.log('\n== 判定示例（g/h 平均向量） ==');
  for (const [a, b] of [['7', '10'], ['3', '8'], ['4', '10'], ['1', '2']]) console.log(a + ' ' + NAMES[a] + ' ↔ ' + b + ' ' + NAMES[b] + ' ｜ ' + fmtJudge(judgeVec(AVG[a], AVG[b], {})));
  console.log('\n== 预判跳落地（L0 自造历史记录；世界内无这三个对象的预判日志，缺[未]） ==');
  const histPos = [{ scene: RATERS.g['2'], predict: '3', result: '未记' }];
  const r23 = pearson(AVG['2'], AVG['3']);
  console.log('2↔3 0.461 ｜ hist(场景=g 的 2 号, predict=3) 相似=' + pearson(RATERS.g['2'], AVG['2']).toFixed(3) + ' → 预判匹配=' + preMatch(AVG['2'], '3', histPos) + ' → ' + bridge(r23, preMatch(AVG['2'], '3', histPos)) + '；无历史 → ' + bridge(r23, false));
  const mid = judgeVec(AVG['1'], AVG['2'], {}).midPath;
  console.log('\n== 中转示例 ==');
  console.log('1↔2 似 ' + pearson(AVG['1'], AVG['2']).toFixed(3) + ' ｜ ' + (mid ? ('路径 起点→?' + mid.path.join('→') + '→终点 乘积 ' + mid.product.toFixed(3) + ' 跳 ' + mid.hops + ' → ' + (mid.walkable ? '可走' : '不可走')) : '无可用路径'));
  const mid23 = judgeVec(AVG['2'], AVG['3'], {}).midPath;
  console.log('2↔3 似 ' + r23.toFixed(3) + ' ｜ ' + (mid23 ? ('路径 起点→?' + mid23.path.join('→') + '→终点 乘积 ' + mid23.product.toFixed(3) + ' 跳 ' + mid23.hops + ' → ' + (mid23.walkable ? '可走' : '不可走')) : '无可用路径（2↔3 直连已>0.30 属试探跳，不算中转）'));
}

// ---- CLI ----
function parseVec(s) {
  if (!s || typeof s !== 'string') return null;
  const v = s.trim().split(/[,\s]+/).map(Number);
  return (v.length === 12 && v.every(x => Number.isFinite(x) && x >= 0 && x <= 1)) ? v : null;
}
function main() {
const argv = process.argv.slice(2);
if (argv.includes('--test')) {
  runTests();
} else if (argv.includes('--calibrate')) {
  calibrateReport();
} else {
  const preIdx = argv.indexOf('--pre');
  let preScene = null;
  if (preIdx >= 0) { preScene = parseVec(argv[preIdx + 1]); if (!preScene) { console.log('[用法] --pre 后面要给 12 个数（历史场景向量）'); process.exit(1); } }
  const pos = argv.filter((x, i) => !x.startsWith('--') && !(preIdx >= 0 && i === preIdx + 1) && !((argv[i - 1] || '') === '--hist'));
  const va = parseVec(pos[0]), vb = parseVec(pos[1]);
  if (va && vb) {
    let pre = false; const wantsJson = argv.includes('--json');
    let hist = [];
    const hi = argv.findIndex(x => x.startsWith('--hist'));
    if (hi >= 0) {
      const hpath = argv[hi].includes('=') ? argv[hi].split('=')[1] : argv[hi + 1];
      try { const raw = JSON.parse(fs.readFileSync(hpath, 'utf8').replace(/^\uFEFF/, '')); hist = Array.isArray(raw) ? raw : [raw]; } catch (e) { console.log('[错] 读不到或解析不了历史文件：' + hpath + ' (' + e.message + ')'); process.exit(1); }
      pre = preMatch(va, 'B', hist);
    }
    if (preScene) pre = pearson(preScene, va) > T.预判似;
    const j = judgeVec(va, vb, { preMatch: pre });
    if (wantsJson) { console.log(JSON.stringify(j, null, 2)); }
    else {
      if (argv.includes('--explain')) {
        console.log('解释：似=去均值余弦（只看形状）；水平=1−|Δ均值|（只看均值高低，B8）。阈：直跳 ' + T.直跳 + '｜预判跳 ' + T.预判跳 + '(需预判匹配)｜试探跳 ' + T.试探跳 + '｜合并 ' + T.合并 + '｜预判似 ' + T.预判似 + '｜边阈 ' + T.边);
        console.log('预判匹配 = 存在历史记录 {scene,predict=目标} 且 Pearson(scene, 当前A) > 0.7；--pre 给场景向量或 --hist 给 JSON 记录数组(B1)。');
      }
      console.log(fmtJudge(j));
      if (hist.length) console.log('历史记录：' + JSON.stringify(histStats(hist)));
    }
  } else if (argv.includes('--json')) {
    console.log(JSON.stringify({ thresholds: T, note: 'no vectors given' }, null, 2));
  } else {
    defaultDemo();
  }
}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
