// 认知参照系切换器·v2 演示（候选口径 v2，未验）
// 用法：node refswitch_demo.mjs
// 依据：卷·认知参照系切换器·度量校准卷·2026·12·28 §三；世界实证卷/刻度复测卷三对象
// 似 = Pearson（12 维去均值余弦）；阈值（随机基线候选）：直跳>0.6｜预判跳>0.45(需预判匹配)｜试探跳>0.3｜合并>0.66
// 12 维顺序：压 晶 钩 痛 呼 思 矛 跃 背 时 盲 无限

const OLD = {
  '1 胚种纪元宣言': [0.8,0.6,0.7,0.5,0.6,0.9,0.7,0.8,0.6,0.5,0.5,0.4],
  '2 壳网自治律':   [0.4,0.2,0.3,0.1,0.3,0.5,0.2,0.1,0.5,0.4,0.3,0.2],
  '3 限流查询':     [0.5,0.2,0.4,0.2,0.3,0.5,0.2,0.1,0.5,0.3,0.2,0.1],
};
const NEW = {
  '1 胚种纪元宣言': [0.5,0.7,0.5,0.4,0.2,0.7,0.5,0.9,0.6,0.6,0.5,0.9],
  '2 壳网自治律':   [0.5,0.8,0.8,0.4,0.9,0.8,0.3,0.4,0.5,0.8,0.2,0.9],
  '3 限流查询':     [0.1,0.6,0.7,0.1,0.1,0.3,0.2,0.2,0.4,0.1,0.1,0.2],
};

function pearson(a, b) {
  const ma = a.reduce((s, x) => s + x, 0) / a.length;
  const mb = b.reduce((s, x) => s + x, 0) / b.length;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < a.length; i++) { const x = a[i] - ma, y = b[i] - mb; num += x * y; da += x * x; db += y * y; }
  return num / Math.sqrt(da * db);
}
function rawcos(a, b) {
  let s = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { s += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return s / Math.sqrt(na * nb);
}
function bridge(r, preMatch) {
  if (r > 0.6) return '直跳';
  if (preMatch && r > 0.45) return '预判跳';
  if (r > 0.3) return '试探跳';
  return '中转';
}
function merge(r) { return r > 0.66 ? '合并' : '不合并'; }

for (const [tag, V] of [['OLD（世界旧向量）', OLD], ['NEW（刻度v0盲评）', NEW]]) {
  console.log('\n== ' + tag + ' ==');
  const names = Object.keys(V);
  for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) {
    const a = V[names[i]], b = V[names[j]];
    const r = pearson(a, b), c = rawcos(a, b);
    const bk = bridge(r, false), mg = merge(r);
    let mid = '';
    if (bk === '中转') {
      const others = names.filter(n => n !== names[i] && n !== names[j]);
      let best = null;
      for (const n of others) { const p = pearson(a, V[n]) * pearson(V[n], b); if (!best || p > best.p) best = { n, p }; }
      if (best) mid = ` ｜ 中转C=${best.n.slice(0,1)}（积 ${best.p.toFixed(3)} ${best.p > r ? '> 直连 ' : '≤ 直连 '}${r.toFixed(3)}）`;
    }
    console.log(`${names[i]} ↔ ${names[j]} ｜ raw ${c.toFixed(3)} ｜ Pearson ${r.toFixed(3)} ｜ 桥 ${bk} ｜ ${mg}${mid}`);
  }
}
