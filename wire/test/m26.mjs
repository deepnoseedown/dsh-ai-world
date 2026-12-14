// M26 验收：L6 闭环「读」的那一端。
// 【为什么单独测】以前 wire_query 只回文本侧数字：AI 摆完、连完，再 query 一次看到的还是
//   改造前的自己（07 四·补三「两个世界」的读侧）。现在两栏并列 + 对账，
//   三条判据必须各自成立，且不许互相冒充：
//   ① 世界侧只出结论，不出实体清单
//   ② 差数能分辨"AI 写进去的链"与"没进世界的链"
//   ③ 墓碑 / 塔 / 块 / 锚 数的是世界，不是文本
import { createWorld } from '../world.mjs'
import { textSide, worldDigest, reconcile } from '../digest.mjs'

let pass = 0, fail = 0
const ok = (n, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${n}  ${extra}`) }
  else { fail++; console.log(`  FAIL ${n}  ${extra}`) }
}
const addAll = (w) => { w.add(TEXT[1]); w.add(TEXT[2]); w.add(TEXT[0]) }   // 依赖序：被引用的先加
const E = (id, x, p) => Object.assign({ id, type: 'wall', bbox: [x, 0, 0, 2, 2, 2], material: 3, anchored: true, tags: [], links: [] }, p || {})

// 文本侧：3 个实体、1 条链（文档里写的那条）
const TEXT = [
  E('a', 0, { links: [{ to: 'b', kind: 'ref' }] }),
  E('b', 4),
  E('c', 8),
]

// ---------------------------------------------------------------- [1] 文本侧
console.log('[1] 文本侧：数实体与链')
{
  const t = textSide(TEXT)
  ok('实体 3', t.实体 === 3, String(t.实体))
  ok('链 1', t.链 === 1, String(t.链))
  ok('空输入不炸', textSide([]).实体 === 0 && textSide(null).实体 === 0)
}

// ---------------------------------------------------------------- [2] 世界侧：只剩结论
console.log('[2] 世界侧：版本/链/墓碑/塔/块/锚，不出 id 清单')
{
  const w = createWorld({ anchorEvery: 4 })
  addAll(w)
  const d = worldDigest(w)
  ok('实体 3', d.实体 === 3, String(d.实体))
  ok('链 1', d.链 === 1, String(d.链))
  // 孤立：a→b 两端都挂着，c 一条边都没有 → 1 条孤立
  ok('孤立 1（c 没有任何边）', d.孤立 === 1, String(d.孤立))
  ok('有版本与 checksum', typeof d.版本 === 'number' && typeof d.checksum === 'string', JSON.stringify({ v: d.版本, c: d.checksum }))
  ok('没有把 id 清单带出来', !Array.isArray(d.ids) && !Array.isArray(d.实体清单), Object.keys(d).join(','))
  ok('打锚后锚数 > 0', (() => { w.add(E('d', 12)); return worldDigest(w).锚 >= 1 })(), String(worldDigest(w).锚))
}

// ---------------------------------------------------------------- [3] 对账：AI 写进去的链
console.log('[3] 世界链 > 文本链 → 点名"AI 写进去的链"')
{
  const w = createWorld()
  addAll(w)
  w.update('c', { links: [{ to: 'a', kind: 'derives' }] })   // AI 写的，文本里没有
  const r = reconcile(TEXT, worldDigest(w))
  ok('世界链 2 / 文本链 1', r.世界链 === 2 && r.文本链 === 1, JSON.stringify({ w: r.世界链, t: r.文本链 }))
  ok('链差 +1', r.链差 === 1)
  ok('说明点名了 AI 写的链', r.说明.some((s) => /AI 用 wire_link/.test(s)), r.说明.join(' | '))
}

// ---------------------------------------------------------------- [4] 反例：文本里有、世界没有
console.log('[4] 文本链 > 世界链 → 点名"没进世界的链"')
{
  const w = createWorld()
  w.add(E('a', 0)); w.add(E('b', 4))          // 世界里 a、b 之间没有链
  const r = reconcile(TEXT, worldDigest(w))
  ok('链差 -1', r.链差 === -1, JSON.stringify({ w: r.世界链, t: r.文本链 }))
  ok('说明点名了没进世界', r.说明.some((s) => /没进世界/.test(s)), r.说明.join(' | '))
  ok('实体差也报了（世界少 c）', r.实体差 === -1 && r.说明.some((s) => /少/.test(s)), r.说明.join(' | '))
}

// ---------------------------------------------------------------- [5] 墓碑与塔数的是世界
console.log('[5] 墓碑 / 塔：来自世界，不是文本')
{
  const w = createWorld()
  w.add(E('boss', 0))
  w.add(E('dep', 20, { links: [{ to: 'boss', kind: 'ref' }] }))
  w.add(E('gone', 40))
  w.remove('gone')
  const d = worldDigest(w)
  ok('墓碑 1', d.墓碑 === 1, String(d.墓碑))
  ok('实体只剩 2（墓碑不算活）', d.实体 === 2, String(d.实体))
  // 入度 1 的目标按高度公式会长高：这里手动模拟世界的写入结果
  w.update('boss', { bbox: [0, 0, 0, 2, 6, 2] })
  ok('塔 1（h≥5）', worldDigest(w).塔 === 1, String(worldDigest(w).塔))
}

// ---------------------------------------------------------------- [6] 一致时不多话
console.log('[6] 两边一致 → 没有解释噪音')
{
  const w = createWorld()
  addAll(w)
  const r = reconcile(TEXT, worldDigest(w))
  ok('差都为 0', r.实体差 === 0 && r.链差 === 0)
  ok('说明为空', r.说明.length === 0, JSON.stringify(r.说明))
}

console.log(`\n${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
process.exit(0)
