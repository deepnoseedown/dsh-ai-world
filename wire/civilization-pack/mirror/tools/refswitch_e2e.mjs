// 认知参照系切换器·端到端（2026-12-28，候选未验）：库层 × 判定层 一次走通
// 用法：node refswitch_e2e.mjs [--out 路径]
// 流程：16 条入册 → 8 轮 检索/预判/反馈 → 强度变化 → 用库内 history 判对象对（preMatch 来自真实记录，非自指）
import { newLib, predict, feedback, judgePair, stats, saveLib } from './refswitch_lib.mjs';
import { RATERS, NAMES } from './refswitch_data.mjs';
import { pearson } from './refswitch_v3.mjs';

const args = process.argv.slice(2);
const oi = args.indexOf('--out');
const out = oi >= 0 ? args[oi + 1] : 'E:\\DeepSeek 工作区\\_tmp\\refswitch-cal\\lib_session.json';

const lib = newLib();
const seq = [
  { q: 'e', id: '3', fb: '正确' }, { q: 'f', id: '2', fb: '正确' },
  { q: 'e', id: '7', fb: '正确' }, { q: 'f', id: '10', fb: '正确' },
  { q: 'e', id: '4', fb: '错误' }, { q: 'f', id: '9', fb: '正确' },
  { q: 'e', id: '1', fb: '正确' }, { q: 'f', id: '6', fb: '正确' },
];
for (const s of seq) { const p = predict(lib, RATERS[s.q][s.id]); feedback(lib, p.index, s.fb); }
console.log('终态：' + JSON.stringify(stats(lib)));

console.log('\n== 用库内 history 判对象对（a→b；预判匹配来自历史记录，非手传） ==');
for (const [a, b] of [['2', '3'], ['10', '7'], ['1', '2'], ['3', '8'], ['4', '10']]) {
  const j = judgePair(lib, a, b);
  console.log(a + ' ' + NAMES[a] + ' → ' + b + ' ' + NAMES[b] + ' ｜ 似 ' + j.sim.toFixed(3) + ' ｜ 预判匹配=' + j.preMatch + ' ｜ 桥=' + j.tier + ' ｜ ' + j.merge + (j.path ? ' ｜ 中转 ' + j.path.product.toFixed(3) + ' ' + (j.path.walkable ? '可走' : '不可走') : ''));
}
// 历史中「非自指」的预判匹配命中：记录 scene 与 A（≠ predict）相似 >0.7
let hits = 0, changes = 0;
for (const h of lib.history) for (const a of Object.keys(lib.entries)) {
  if (a === h.predict) continue;
  const sim = pearson(lib.entries[a].vec, h.scene);
  if (sim > 0.7) { hits++; const r = pearson(lib.entries[a].vec, lib.entries[h.predict].vec); if (r > 0.45 && r <= 0.60) changes++; }
}
console.log('\n历史非自指预判匹配命中：' + hits + ' 对；其中落在 (0.45,0.60] 会改判为预判跳的：' + changes + ' 对');
saveLib(lib, out);
console.log('库已存：' + out);
