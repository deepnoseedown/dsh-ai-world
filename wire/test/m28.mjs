// M28 验收：语义坐标机制（**词表由数据给，插件不自带一个词**）。
// 【为什么用假词表】轴名与取值属于具体知识体系（可能是用户私域语言）。
//   插件里写死任何轴名 = 把别人的词表随包分发。所以这份测试只用 `色/形` 这种
//   与任何真实体系无关的假词，验的是机制：解析、寻址、算格、数空格。
// 判据：
//   ① 词表两种写法都认（纯文本 / JSON）；空或坏 → null（调用方据此退回目录）
//   ② 坐标只认词表里有的轴与值；读不到就是没有，不猜
//   ③ 空格子 = 盲区，可数、可复现；进不了坐标的进杂项
import { parseVocabulary, axesOf, cellKey, allCells, matrix, groupByCell, hasVocab } from '../axes.mjs'

let pass = 0, fail = 0
const ok = (n, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${n}  ${extra}`) }
  else { fail++; console.log(`  FAIL ${n}  ${extra}`) }
}
const VOCAB = parseVocabulary('色：红 绿 蓝\n形：方 圆')
const COORDS = {
  甲: ['色:红', '形:方'],
  乙: ['色:绿', '形:圆'],
  // 丙 故意不给坐标
}
const E = (id, tags) => ({ id, type: 'section', tags: tags || [], file: '' })

// ---------------------------------------------------------------- [1] 词表解析
console.log('[1] 词表：两种写法都认，空/坏 → null')
{
  ok('纯文本解析', hasVocab(VOCAB) && VOCAB.轴.get('色').length === 3 && VOCAB.轴.get('形').length === 2)
  ok('顺序 = 声明序', VOCAB.顺序.join(',') === '色,形', VOCAB.顺序.join(','))
  const j = parseVocabulary('{"轴":{"A":["1","2"],"B":["x"]}}')
  ok('JSON 解析', hasVocab(j) && j.轴.get('A').length === 2)
  ok('空串 → null', parseVocabulary('') === null)
  ok('坏 JSON → null', parseVocabulary('{不是json') === null)
  ok('只有注释 → null', parseVocabulary('# 没有词表') === null)
}

// ---------------------------------------------------------------- [2] 坐标寻址
console.log('[2] 坐标：按标签或 id 查，只认词表里的值')
{
  ok('按标签命中', axesOf(E('x', ['甲']), VOCAB, COORDS).色 === '红', JSON.stringify(axesOf(E('x', ['甲']), VOCAB, COORDS)))
  ok('按 id 命中', axesOf(E('乙', []), VOCAB, COORDS).色 === '绿')
  ok('没表 → 空坐标', JSON.stringify(axesOf(E('x', ['甲']), VOCAB, null)) === '{}')
  ok('没词表 → 空坐标', JSON.stringify(axesOf(E('x', ['甲']), null, COORDS)) === '{}')
  ok('不在表里的实体 → 空坐标', JSON.stringify(axesOf(E('x', ['陌生']), VOCAB, COORDS)) === '{}')
  // 词表里没有的轴/值一律不认
  const bad = { 甲: ['色:紫', '音:高'] }
  ok('非法值不认', JSON.stringify(axesOf(E('x', ['甲']), VOCAB, bad)) === '{}')
}

// ---------------------------------------------------------------- [3] 格子键与格子全集
console.log('[3] 格子：双轴 / 半轴 / 无；全集 = 各轴取值数相乘')
{
  ok('双轴', cellKey({ 色: '红', 形: '方' }, VOCAB) === '红/方')
  ok('缺一轴', cellKey({ 色: '红' }, VOCAB) === '红/?')
  ok('全缺 → null', cellKey({}, VOCAB) === null)
  ok('格子总数 3×2', allCells(VOCAB).length === 6, String(allCells(VOCAB).length))
  ok('格子名按声明序', allCells(VOCAB)[0] === '红/方', allCells(VOCAB).slice(0, 3).join(' '))
}

// ---------------------------------------------------------------- [4] 矩阵 = 盲区
console.log('[4] 数矩阵：占几格、空几格、几条进不去')
{
  const m = matrix([E('x', ['甲']), E('y', ['乙']), E('z', ['丙'])], VOCAB, COORDS)
  ok('实体 3', m.实体 === 3)
  ok('占用 2 格', m.占用格子 === 2, String(m.占用格子))
  ok('空 4 格', m.空格子 === 4, String(m.空格子))
  ok('进不去 1 条', m.进不了格子 === 1, String(m.进不了格子))
  ok('盲区清单不含已占格', !m.盲区.includes('红/方') && !m.盲区.includes('绿/圆'))
  ok('盲区总数照实报', m.盲区总数 === 4)
  ok('词表顺序也报出来', m.词表.join(',') === '色,形')
}

// ---------------------------------------------------------------- [5] 布局分组
console.log('[5] 分组：只出有东西的格；杂项环单列；顺序与输入无关')
{
  const list = [E('a', ['甲']), E('b', ['乙']), E('c', ['丙'])]
  const g1 = groupByCell(list, VOCAB, COORDS)
  ok('两格 + 杂项', g1.格子.length === 2 && g1.杂项.length === 1, `${g1.格子.length}/${g1.杂项.length}`)
  ok('顺序按声明序（红/方 在 绿/圆 前）', g1.格子[0].格 === '红/方' && g1.格子[1].格 === '绿/圆')
  const g2 = groupByCell([list[2], list[1], list[0]], VOCAB, COORDS)
  ok('打乱输入 → 顺序不变', JSON.stringify(g2.格子.map((x) => x.格)) === JSON.stringify(g1.格子.map((x) => x.格)))
}

console.log(`\n${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
process.exit(0)
