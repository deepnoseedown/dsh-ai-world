// M19 验收：L7 分发（游标拉取）。
// 【为什么单独测】这是世界第一次有「出口」：别的 AI 按游标取增量，自己重放。
//   游标最容易出的两种错：① 页与页之间漏一条/重一条；② 过滤把游标卡死。
//   两条都在这份里锁住。
import { createWorld } from '../world.mjs'
import { pullDeltas, worldSummary } from '../distribute.mjs'

let pass = 0, fail = 0
const ok = (n, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${n}  ${extra}`) }
  else { fail++; console.log(`  FAIL ${n}  ${extra}`) }
}
const E = (id, x, p) => Object.assign({ id, type: 'wall', bbox: [x, 0, 0, 2, 2, 2], material: 3, anchored: true, tags: [], links: [] }, p || {})

const build = () => {
  const w = createWorld()
  w.add(E('doc-a', 0))
  w.add(E('section-a1', 4))
  w.add(E('section-a2', 8))
  w.add(E('doc-b', 12))
  w.update('doc-a', { tags: ['甲'] })
  return w
}

// ---------------------------------------------------------------- [1] 从 0 拉全量
console.log('[1] after=0 → 拿到全部 delta，顺序与日志一致')
{
  const w = build()
  const r = pullDeltas(w, { after: 0, limit: 100 })
  ok('ok', r.ok === true)
  ok('条数等于日志条数', r.deltas.length === w.deltas().length, `${r.deltas.length} vs ${w.deltas().length}`)
  ok('seq 连续递增', r.deltas.every((d, i) => d.seq === i + 1), r.deltas.map((d) => d.seq).join(','))
  ok('游标停在最后一条', r.seq === w.worldVersion(), `${r.seq} vs ${w.worldVersion()}`)
  ok('没有更多', r.more === false && r.剩余 === 0)
}

// ---------------------------------------------------------------- [2] 翻页不漏不重
console.log('[2] 分页：两页拼起来 == 全量，且没有重复 seq')
{
  const w = build()
  const p1 = pullDeltas(w, { after: 0, limit: 3 })
  const p2 = pullDeltas(w, { after: p1.seq, limit: 100 })
  const seqs = [...p1.deltas, ...p2.deltas].map((d) => d.seq)
  ok('第一页满了', p1.deltas.length === 3 && p1.more === true, `${p1.deltas.length} more=${p1.more}`)
  ok('拼起来等于全量', seqs.length === w.deltas().length, `${seqs.length} vs ${w.deltas().length}`)
  ok('没有重复', new Set(seqs).size === seqs.length)
  ok('第二页从 p1.seq+1 起', p2.deltas[0].seq === p1.seq + 1, `${p2.deltas[0].seq}`)
  ok('反例：limit 超过剩余 → more=false', p2.more === false)
}

// ---------------------------------------------------------------- [3] 前缀过滤
console.log('[3] prefix 只回这一族实体')
{
  const w = build()
  const r = pullDeltas(w, { after: 0, limit: 100, prefix: 'section-' })
  ok('只回 section-*', r.deltas.length > 0 && r.deltas.every((d) => String(d.id).startsWith('section-')), r.deltas.map((d) => d.id).join(','))
  ok('doc 的两条没混进来', r.deltas.every((d) => d.id !== 'doc-a' && d.id !== 'doc-b'))
  ok('不带 prefix 时能看到全部', pullDeltas(w, { after: 0, limit: 100 }).deltas.length > r.deltas.length)
}

// ---------------------------------------------------------------- [4] 整页被过滤 → 游标仍推进
console.log('[4] 这一整段都不匹配 → 游标照样往前走（不许卡死）')
{
  const w = build()
  const r = pullDeltas(w, { after: 0, limit: 100, prefix: '没有这一族' })
  ok('一条都不回', r.deltas.length === 0)
  ok('游标推进到日志末尾', r.seq === w.worldVersion(), `${r.seq} vs ${w.worldVersion()}`)
  ok('more=false（没有卡住的下一条）', r.more === false)
  ok('再拉一次是空的', pullDeltas(w, { after: r.seq, prefix: '没有这一族' }).deltas.length === 0)
}

// ---------------------------------------------------------------- [5] 边界
console.log('[5] 边界：游标在末尾 / 负数 / 超过末尾')
{
  const w = build()
  const end = pullDeltas(w, { after: w.worldVersion() })
  ok('末尾之后 → 空，seq 不倒退', end.deltas.length === 0 && end.seq === w.worldVersion())
  ok('负数 → 拒', pullDeltas(w, { after: -1 }).error === 'bad-cursor')
  ok('非数字 → 拒', pullDeltas(w, { after: 'abc' }).error === 'bad-cursor')
  const over = pullDeltas(w, { after: 9999 })
  ok('超过末尾 → 空，不报错', over.ok === true && over.deltas.length === 0 && over.seq === 9999)
}

// ---------------------------------------------------------------- [6] 压缩过的世界
console.log('[6] 压缩之后：早于基底的游标明说拿不到')
{
  const w = createWorld()
  for (let i = 0; i < 12; i++) w.add(E('e' + i, i * 4))
  const c = w.compact({ keep: 3 })
  ok('压缩成功', c.ok === true, JSON.stringify(c))
  const r = pullDeltas(w, { after: 0 })
  ok('早于基底 → compacted', r.ok === false && r.error === 'compacted', JSON.stringify(r))
  ok('给出了 floor', r.floor === c.base, `${r.floor} vs ${c.base}`)
  const ok2 = pullDeltas(w, { after: c.base })
  ok('从基底开始 → 能拉到', ok2.ok === true && ok2.deltas.length > 0, `${ok2.deltas.length} 条`)
  ok('基底行本身没被当成 delta 返回', ok2.deltas.every((d) => d.__base !== true))
}

// ---------------------------------------------------------------- [7] 摘要 + 确定性
console.log('[7] worldSummary 与确定性')
{
  const w1 = build(), w2 = build()
  const s = worldSummary(w1)
  ok('摘要：version / 实体 / checksum 齐全', s.version === w1.worldVersion() && s.实体 === 4 && typeof s.checksum === 'string', JSON.stringify(s))
  ok('两个同构世界 checksum 相同', w1.checksum() === w2.checksum())
  // 比较时去掉 wall：它是真实毫秒，两个世界恰好跨毫秒就不同（这不是漂移，是时钟）
  const stripWall = (r) => JSON.stringify({ ...r, deltas: r.deltas.map(({ wall, ...d }) => d) })
  ok('两个同构世界拉出来逐字节相同（忽略 wall）', stripWall(pullDeltas(w1, { after: 0 })) === stripWall(pullDeltas(w2, { after: 0 })))
  ok('拉取是只读的：拉完版本不变', (() => { const v = w1.worldVersion(); pullDeltas(w1, { after: 0 }); return w1.worldVersion() === v })())
}

console.log(`\n${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
process.exit(0)
