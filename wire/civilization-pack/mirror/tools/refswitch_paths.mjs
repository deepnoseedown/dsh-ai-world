// 认知参照系切换器·多跳中转路径（2026-12-28，候选未验）：复算 16 对象图上的可走中转路径
// 用法：node refswitch_paths.mjs
// 判：中转档＝直连 Pearson ≤ 0.30；可走＝bestPath 的每边 >0.30 且乘积 >0.30 且 >直连
import { AVG, NAMES } from './refswitch_data.mjs';
import { pearson, bestPath, T } from './refswitch_v3.mjs';

const ids = Object.keys(AVG);
const trans = [], walk = [], noPath = [], lowProd = [];
for (const a of ids) for (const b of ids) {
  if (a >= b) continue;
  const r = pearson(AVG[a], AVG[b]);
  if (r > T.试探跳) continue;
  trans.push({ a, b, r });
  const p = bestPath(a, b, AVG);
  if (!p) { noPath.push({ a, b, r }); continue; }
  if (p.product > T.边 && p.product > r) walk.push({ a, b, r, p }); else lowProd.push({ a, b, r, p });
}
walk.sort((x, y) => y.p.product - x.p.product);
const byH = {}; for (const x of walk) byH[x.p.hops] = (byH[x.p.hops] || 0) + 1;
console.log('无序对 120｜中转档（g/h 平均向量，直连≤0.30）' + trans.length + ' 对｜可走 ' + walk.length + ' 对｜不可走 ' + (noPath.length + lowProd.length) + ' 对（无路径 ' + noPath.length + '＋有路径但乘积≤0.30 ' + lowProd.length + '）');
console.log('可走按跳数：' + JSON.stringify(byH));
console.log('== 可走前列（按乘积） ==');
for (const x of walk.slice(0, 8)) {
  const path = x.p.path;
  const edges = []; for (let i = 0; i < path.length - 1; i++) edges.push(pearson(AVG[path[i]], AVG[path[i + 1]]).toFixed(3));
  console.log(NAMES[x.a] + '↔' + NAMES[x.b] + ' 直连 ' + x.r.toFixed(3) + ' → ' + path.map(k => NAMES[k] || k).join('→') + ' ｜ 边 ' + edges.join('/') + ' ｜ 乘积 ' + x.p.product.toFixed(3) + ' ｜ 跳 ' + x.p.hops);
}
// 孤立节点：与其余全无边（直连全≤0.30 且无路径）
const iso = ids.filter(k => noPath.filter(x => x.a === k || x.b === k).length === ids.length - 1);
console.log('孤立节点（与其他 15 个全无路径）：' + iso.map(k => k + ' ' + NAMES[k]).join('；'));
