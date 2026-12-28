// 认知参照系切换器·库层 v0（2026-12-28，候选未验）——让切换器「能记」
// 世界先例：929-961-20261226-27-01 #954 强度元规则（被引用×0.1＋查询命中×0.05−年龄衰减 e^(−轮/1000)；>2.0 分裂；<0.1 休眠；热>0.5/冷0.3–0.5/冻<0.3）
//            #949 试探壳（初始强度 0.3、新颖度>0.7；命中≥2 且点赞≥1→0.6 转正；3 轮未命中→0.1 休眠）
//            L0 改动（自造，标候选）：一切入 0.5（语言-16 初始 0.5 记忆）；命中+0.05、被引用/预判正确+0.1；每 100 轮未访问×0.99；休眠<0.1 不参与检索
// 文件：JSON {version, rounds, entries:{id:{id,name,vec,cites,hits,strength,lastRound,probe?}}, history:[{round,scene,predict,result,time}]}
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { AVG, NAMES, RATERS } from './refswitch_data.mjs';
import { pearson, bridge, merge, preMatch, bestPath, T } from './refswitch_v3.mjs';

export function newLib() {
  const entries = {};
  for (const k of Object.keys(AVG)) entries[k] = { id: k, name: NAMES[k], vec: AVG[k].slice(), cites: 0, hits: 0, strength: 0.5, lastRound: 0, likes: 0, promoted: false, decayPeriods: 0 };
  return { version: 1, rounds: 0, entries, history: [] };
}
export function stateOf(s) { return s > 0.5 ? '热' : (s >= 0.3 ? '冷' : '冻'); }

// 检索：返回 top-k（休眠<0.1 不参与）；每个命中强度+0.05、hits+1、lastRound=当前轮
export function retrieve(lib, vec, k = 3) {
  const arr = Object.values(lib.entries).filter(e => e.strength >= 0.1);
  const scored = arr.map(e => ({ e, sim: pearson(e.vec, vec) })).filter(x => Number.isFinite(x.sim)).sort((a, b) => b.sim - a.sim).slice(0, k);
  lib.rounds++;
  for (const x of scored) { x.e.hits++; x.e.strength += 0.05; x.e.lastRound = lib.rounds; x.e.decayPeriods = 0; }
  return scored.map(x => ({ id: x.e.id, name: x.e.name, sim: +x.sim.toFixed(3), tier: bridge(x.sim, false), merge: merge(x.sim), strength: +x.e.strength.toFixed(3), state: stateOf(x.e.strength) }));
}
// 预判：检索 top-1，记一条历史（result 未记）；之后用 feedback 回填 正确/错误
export function predict(lib, sceneVec) {
  const top = retrieve(lib, sceneVec, 1)[0];
  const rec = { round: lib.rounds, scene: sceneVec.map(x => +x.toFixed(4)), predict: top ? top.id : null, result: '未记', time: new Date().toISOString() };
  lib.history.push(rec);
  decay(lib);
  return { top, record: rec, index: lib.history.length - 1 };
}
// 点赞 + 转正（照 #949：命中≥2 且 点赞≥1 → 强度升至 0.6、标 promoted）——L0 候选
export function like(lib, id) { const e = lib.entries[id]; if (!e) return null; e.likes = (e.likes || 0) + 1; return e.likes; }
export function promote(lib) {
  const out = [];
  for (const e of Object.values(lib.entries)) if (!e.promoted && e.hits >= 2 && (e.likes || 0) >= 1) { e.strength = Math.max(e.strength, 0.6); e.promoted = true; out.push(e.id); }
  return out;
}
// 分裂（#954：强度>2.0 分裂）原文未给细则（子代向量/强度/父本走向）→ 只列可分裂，不造动作（缺[未]）
export function splitReady(lib) { return Object.values(lib.entries).filter(e => e.strength > 2.0).map(e => e.id); }
// 判定一条库内路径：似/桥档/合并/中转；预判匹配来自库自己的 history（B9：非自指，按记录）
export function judgePair(lib, aId, bId) {
  const A = lib.entries[aId], B = lib.entries[bId];
  if (!A || !B) return null;
  const r = pearson(A.vec, B.vec);
  const pre = preMatch(A.vec, bId, lib.history);
  const nodes = {}; for (const [id, e] of Object.entries(lib.entries)) nodes[id] = e.vec;
  let mid = null;
  if (Number.isFinite(r) && r <= T.试探跳) {
    const p = bestPath(aId, bId, nodes);
    if (p) mid = { path: p.path, product: +p.product.toFixed(3), hops: p.hops, walkable: p.product > T.边 && p.product > r };
  }
  return { a: aId, b: bId, sim: +r.toFixed(3), tier: bridge(r, pre), merge: merge(r), preMatch: pre, path: mid };
}
// 反馈：正确→相关壳强度+0.1、cites+1（照 22-01/33-01「⏣[预判正确]? 路径强度+0.1」）；错误→生成补偿壳（试探壳，强度 0.3）
export function feedback(lib, index, result) {
  const rec = lib.history[index];
  if (!rec) return null;
  rec.result = result;
  if (result === '正确' && rec.predict && lib.entries[rec.predict]) { const e = lib.entries[rec.predict]; e.strength += 0.1; e.cites += 1; }
  if (result === '错误') {
    const id = '补偿-' + (Object.keys(lib.entries).length + 1);
    lib.entries[id] = { id, name: '补偿试探壳·' + lib.rounds, vec: rec.scene.slice(), cites: 0, hits: 0, strength: 0.3, lastRound: lib.rounds, likes: 0, promoted: false, decayPeriods: 0, probe: true };
  }
  return rec;
}
// 衰减：每 100 轮未访问 ×0.99（照 #954；按未访问轮期记账 decayPeriods，跨多轮期不重复乘、不漏乘）
export function decay(lib) {
  let n = 0;
  for (const e of Object.values(lib.entries)) {
    const periods = Math.floor((lib.rounds - e.lastRound) / 100), done = e.decayPeriods || 0;
    if (periods > done) { e.strength *= Math.pow(0.99, periods - done); e.decayPeriods = periods; n++; }
  }
  return n;
}
export function stats(lib) {
  const es = Object.values(lib.entries);
  const ok = lib.history.filter(h => h.result === '正确').length, bad = lib.history.filter(h => h.result === '错误').length;
  return { rounds: lib.rounds, entries: es.length, 热: es.filter(e => stateOf(e.strength) === '热').length, 冷: es.filter(e => stateOf(e.strength) === '冷').length, 冻: es.filter(e => stateOf(e.strength) === '冻').length, 休眠: es.filter(e => e.strength < 0.1).length, 可分裂: es.filter(e => e.strength > 2.0).length, 已转正: es.filter(e => e.promoted).length, 预判: lib.history.length, 正确: ok, 错误: bad, 未记: lib.history.length - ok - bad, precision: (ok + bad) > 0 ? +(ok / (ok + bad)).toFixed(3) : null };
}
export function saveLib(lib, path) { fs.writeFileSync(path, JSON.stringify(lib, null, 1), 'utf8'); }
export function loadLib(path) { return JSON.parse(fs.readFileSync(path, 'utf8').replace(/^\uFEFF/, '')); }

// ---- 演示：8 轮会话（查询用 rater-e/f 的原始向量当「新输入」，库用 g/h 平均向量）----
export const DEMO = { done: false };

export function runDemo(outPath) {
  const lib = newLib();
  console.log('== 库层 v0 演示（候选，L0） ==');
  console.log('初始：' + JSON.stringify(stats(lib)));
  // 查询序列：新输入用 e/f 的原始向量（与库向量不同源→非自指）
  const seq = [
    { q: 'e', id: '3', fb: '正确' },
    { q: 'f', id: '2', fb: '正确' },
    { q: 'e', id: '7', fb: '正确' },
    { q: 'f', id: '10', fb: '正确' },
    { q: 'e', id: '4', fb: '错误' },   // 故意记错一次 → 看补偿壳
    { q: 'f', id: '9', fb: '正确' },
    { q: 'e', id: '1', fb: '正确' },
    { q: 'f', id: '6', fb: '正确' },
  ];
  const R = RATERS;
  for (let i = 0; i < seq.length; i++) {
    const s = seq[i];
    const scene = R[s.q][s.id];
    const p = predict(lib, scene);
    feedback(lib, p.index, s.fb);
    console.log('轮' + (i + 1) + ' 输入=' + s.q + '·' + NAMES[s.id] + ' → 预判 top1=' + p.record.predict + ' ' + (NAMES[p.record.predict] || '') + '（似 ' + p.top.sim.toFixed(3) + '，' + p.top.tier + '）→ 反馈=' + s.fb);
  }
  decay(lib);
  console.log('终态：' + JSON.stringify(stats(lib)));
  const probe = Object.values(lib.entries).filter(e => e.probe);
  console.log('补偿壳：' + probe.map(e => e.id + ' 强度' + e.strength.toFixed(2) + '（' + stateOf(e.strength) + '）').join('；'));
  saveLib(lib, outPath);
  console.log('库已存：' + outPath + '（含 history ' + lib.history.length + ' 条，可另存 history 作 --hist 输入）');
  DEMO.done = true;
  return lib;
}

// ---- 库层黄金测试 ----
export function runLibTests() {
  let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
  const lib = newLib();
  ok(Object.keys(lib.entries).length === 16, '16 条入册');
  const r = retrieve(lib, AVG['2'], 1); ok(r[0].id === '2', 'top1 自检索=2');
  ok(lib.entries['2'].hits === 1 && Math.abs(lib.entries['2'].strength - 0.55) < 1e-9, '命中 +0.05');
  const p = predict(lib, RATERS.e['3']); feedback(lib, p.index, '正确');
  ok(Math.abs(lib.entries['3'].strength - (0.5 + 0.05 + 0.1)) < 1e-9 && lib.entries['3'].cites === 1, '正确 +0.1 & cites');
  const p2 = predict(lib, RATERS.e['4']); feedback(lib, p2.index, '错误');
  const probe = Object.values(lib.entries).find(e => e.probe);
  ok(probe && Math.abs(probe.strength - 0.3) < 1e-9, '错误→补偿壳 0.3');
  retrieve(lib, AVG['1'], 1); retrieve(lib, AVG['1'], 1);
  like(lib, '1'); const pr = promote(lib);
  ok(pr.includes('1') && Math.abs(lib.entries['1'].strength - 0.6) < 1e-9 && lib.entries['1'].promoted, '转正：命中≥2+赞≥1→0.6');
  const lib2 = newLib(); retrieve(lib2, AVG['6'], 1); const s0 = lib2.entries['6'].strength;
  lib2.rounds = 101; decay(lib2);
  ok(Math.abs(lib2.entries['6'].strength - s0 * 0.99) < 1e-9, '100 轮未访问 ×0.99');
  lib2.rounds = 201; decay(lib2);
  ok(Math.abs(lib2.entries['6'].strength - s0 * 0.99 * 0.99) < 1e-9, '第 2 个 100 轮再 ×0.99');
  const lib3 = newLib(); lib3.entries['9'].strength = 0.05;
  const r3 = retrieve(lib3, AVG['9'], 1); ok(r3[0].id !== '9', '休眠<0.1 不参与检索');
  console.log('库层黄金测试通过 ' + n + ' 项');
  return n;
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--test')) { runLibTests(); return; }
  const oi = args.indexOf('--out');
  const out = oi >= 0 ? args[oi + 1] : 'E:\\DeepSeek 工作区\\_tmp\\refswitch-cal\\lib_session.json';
  runDemo(out);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
