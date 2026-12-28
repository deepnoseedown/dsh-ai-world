// M29 验收：按语义坐标铺开（词表与坐标都来自数据，插件不自带词）。
// 判据：
//   ① 格子名就是坐标，空格子不铺
//   ② 进不了坐标的进杂项环，排最后
//   ③ 打乱输入顺序，坐标逐字节不变
//   ④ AI 显式 groups 优先；没有词表 → 退回目录
import { layoutBySemantics, districtBands } from '../semantic-layout.mjs'
import { parseVocabulary } from '../axes.mjs'

let pass = 0, fail = 0
const ok = (n, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${n}  ${extra}`) }
  else { fail++; console.log(`  FAIL ${n}  ${extra}`) }
}
const VOCAB = parseVocabulary('色：红 绿\n形：方 圆')
const COORDS = { a: ['色:红', '形:方'], b: ['色:红', '形:方'], c: ['色:绿', '形:圆'] }
const E = (id, file) => ({ id, type: 'section', tags: [id], bbox: [0, 0, 0, 2, 2, 2], material: 3, anchored: true, links: [], file: file || '' })
const key = (es) => es.slice().sort((x, y) => (x.id < y.id ? -1 : 1)).map((e) => `${e.id}@${e.bbox.join(',')}`).join('|')

// ---------------------------------------------------------------- [1] 格子 = 街区
console.log('[1] 按坐标：街区名就是坐标格')
{
  const src = [E('a'), E('b'), E('c'), E('d')]
  const laid = layoutBySemantics(src, { 按坐标: true, vocab: VOCAB, coords: COORDS })
  const bands = districtBands(src, { 按坐标: true, vocab: VOCAB, coords: COORDS })
  ok('2 个有东西的格 + 杂项环', laid.stats.districts === 3, String(laid.stats.districts))
  ok('格子名是坐标', bands.some((x) => x.名 === '红/方') && bands.some((x) => x.名 === '绿/圆'), JSON.stringify(bands.map((x) => x.名)))
  ok('d 没坐标 → 杂项环', bands.some((x) => x.未归类), JSON.stringify(bands.map((x) => x.名)))
  ok('空格子没被铺出来', !bands.some((x) => x.名 === '绿/方'))
}

// ---------------------------------------------------------------- [2] 位置真的分开
console.log('[2] 不同格子的实体落在不同地方')
{
  const laid = layoutBySemantics([E('a'), E('c')], { 按坐标: true, vocab: VOCAB, coords: COORDS })
  const pa = laid.entities.find((e) => e.id === 'a').bbox
  const pc = laid.entities.find((e) => e.id === 'c').bbox
  ok('x/z 不同', pa[0] !== pc[0] || pa[2] !== pc[2], `${pa} vs ${pc}`)
  ok('贴地', pa[1] === 0 && pc[1] === 0)
}

// ---------------------------------------------------------------- [3] 顺序无关
console.log('[3] 打乱输入 → 坐标逐字节相同')
{
  const src = [E('a'), E('b'), E('c'), E('d')]
  const l1 = layoutBySemantics(src, { 按坐标: true, vocab: VOCAB, coords: COORDS })
  const l2 = layoutBySemantics([src[3], src[1], src[2], src[0]], { 按坐标: true, vocab: VOCAB, coords: COORDS })
  ok('两次布局逐字节相同', key(l1.entities) === key(l2.entities), key(l1.entities).slice(0, 60))
}

// ---------------------------------------------------------------- [4] AI groups 优先
console.log('[4] 给了 groups → 坐标让位')
{
  const src = [E('a'), E('c')]
  const bands = districtBands(src, { 按坐标: true, vocab: VOCAB, coords: COORDS, groups: { 手排: ['a'] } })
  ok('用的是 AI 的街区名', bands.some((x) => x.名 === '手排'), JSON.stringify(bands.map((x) => x.名)))
  ok('坐标名不再出现', !bands.some((x) => x.名 === '红/方'))
  ok('剩下的进未归类', bands.some((x) => x.未归类))
}

// ---------------------------------------------------------------- [5] 反例：没有词表
console.log('[5] 没有词表 → 即使传了按坐标也退回目录')
{
  const src = [E('a', 'dir1/a.md'), E('c', 'dir2/c.md')]
  const bands = districtBands(src, { 按坐标: true, coords: COORDS })   // 缺 vocab
  ok('按目录分组', bands.some((x) => x.名 === 'dir1') && bands.some((x) => x.名 === 'dir2'), JSON.stringify(bands.map((x) => x.名)))
  ok('没有坐标名', !bands.some((x) => String(x.名).includes('/')))
}

console.log(`\n${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
process.exit(0)
