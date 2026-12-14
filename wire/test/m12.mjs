// M12 验收：回放到任意 seq（replayTo）。
// 判据：回放必须是「真的回到过去」，不是近似——拿同样前 N 次操作建一个参照世界，
//      回放到第 N 条的 checksum 必须和它逐字节相等。不相等就是回放规则和正常路径分叉了。
// 另外三条边界：纯只读、超界当全量、非法输入不猜。
import { createWorld } from '../world.mjs'

let pass = 0, fail = 0
const ok = (n, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${n}  ${extra}`) }
  else { fail++; console.log(`  FAIL ${n}  ${extra}`) }
}

const E = (id, bbox) => ({ id, type: 'wall', bbox, material: 3, anchored: true })
const box = (x) => [x, 0, 0, 2, 2, 2]

// ---------------------------------------------------------------- [1] 空与越界
console.log('[1] 空世界 / 越界 / 非法输入')
{
  const w = createWorld()
  const a = w.replayTo(0)
  ok('空世界回放到 0：零实体', a.ok && a.entities.length === 0, JSON.stringify(a.entities.length))
  ok('空世界回放到 0：版本 0', a.version === 0)
  ok('空世界回放到 999：仍取当前版本 0（不报错）', (() => { const b = w.replayTo(999); return b.ok && b.version === 0 })())
  ok('非法 seq -1 → 报错，不猜', w.replayTo(-1).ok === false && w.replayTo(-1).error === 'bad-seq')
  ok('非法 seq NaN → 报错', w.replayTo(NaN).ok === false)
  ok('反例：合法 seq 不许被拒', w.replayTo(0).ok === true)
}

// ---------------------------------------------------------------- [2] 只读
console.log('[2] 回放是纯只读：活世界一个数都不许变')
{
  const w = createWorld()
  w.add(E('a', box(0)))
  w.add(E('b', box(10)))
  w.update('a', { material: 7 })
  const cs0 = w.checksum(), v0 = w.worldVersion(), n0 = w.deltas().length
  w.replayTo(1)
  w.replayTo(v0)
  ok('回放后 checksum 不变', w.checksum() === cs0, `${cs0} → ${w.checksum()}`)
  ok('回放后版本号不变', w.worldVersion() === v0, `${v0} → ${w.worldVersion()}`)
  ok('回放后日志条数不变', w.deltas().length === n0, `${n0} → ${w.deltas().length}`)
  ok('反例：真改一次必须让 checksum 变', (w.update('b', { material: 4 }), w.checksum() !== cs0))
}

// ---------------------------------------------------------------- [3] 回放 == 参照世界（最硬的一条）
console.log('[3] 回放到第 N 条 == 用同样前 N 次操作建的参照世界')
{
  const w = createWorld()
  w.add(E('a', box(0)))                    // seq 1
  const s1 = w.worldVersion()
  w.add(E('b', box(10)))                   // seq 2
  const s2 = w.worldVersion()
  w.update('a', { material: 7 })           // seq 3..4（material + version）
  w.add(E('c', box(20)))

  const ref1 = createWorld(); ref1.add(E('a', box(0)))
  const ref2 = createWorld()
  ref2.add(E('a', box(0))); ref2.add(E('b', box(10)))

  const r1 = w.replayTo(s1), r2 = w.replayTo(s2)
  ok('回放到 1：checksum == 参照世界', r1.checksum === ref1.checksum(), `${r1.checksum} vs ${ref1.checksum()}`)
  ok('回放到 2：checksum == 参照世界', r2.checksum === ref2.checksum(), `${r2.checksum} vs ${ref2.checksum()}`)
  ok('回放到 2：只有两个实体', r2.entities.length === 2, JSON.stringify(r2.entities.map((e) => e.id)))
  ok('回放到末条 == 活世界', w.replayTo(w.worldVersion()).checksum === w.checksum())
  ok('反例：回放到 1 与活世界必须不同', r1.checksum !== w.checksum())

  // 中间态必须是"那时"的样子，不是"现在去掉几个"
  const mid = w.replayTo(s2).entities.find((e) => e.id === 'a')
  ok('回放到 2 时 a 的 material 还是旧值 3', mid.material === 3, '实际 ' + mid.material)
  // 【类型也要一样】checksum 只比字符串，比不出 '3' 和 3 的差别。
  // 回放出来的实体必须和活世界同一类型，否则算术会静默变成字符串拼接。
  ok('回放出来的 material 是数字类型，不是字符串', typeof mid.material === 'number', typeof mid.material)
  ok('回放出来的 bbox 是数字数组', Array.isArray(mid.bbox) && mid.bbox.every((n) => typeof n === 'number'), JSON.stringify(mid.bbox))
  ok('反例：回放到末条时 a 的 material 已改', w.replayTo(w.worldVersion()).entities.find((e) => e.id === 'a').material === 7)
}

// ---------------------------------------------------------------- [4] 删除是墓碑
console.log('[4] 删除后回放：删前有、删后无')
{
  const w = createWorld()
  w.add(E('keep', box(0)))
  w.add(E('gone', box(10)))
  const beforeDel = w.worldVersion()
  w.remove('gone', { 维护: true })
  const afterDel = w.worldVersion()

  const b = w.replayTo(beforeDel), a = w.replayTo(afterDel)
  ok('删前回放：两个都在', b.entities.length === 2, JSON.stringify(b.entities.map((e) => e.id)))
  ok('删后回放：只剩一个', a.entities.length === 1 && a.entities[0].id === 'keep', JSON.stringify(a.entities.map((e) => e.id)))
  ok('删后回放：墓碑被计数但不出现在 entities 里', a.removed === 1, '实际 ' + a.removed)
  ok('反例：删前回放的墓碑数必须是 0', b.removed === 0)
}

// ---------------------------------------------------------------- [5] 回放到 0 == 从未发生
console.log('[5] 回放到 0 等价于"这件事从未发生"')
{
  const w = createWorld()
  w.add(E('x', box(0)))
  w.update('x', { material: 9 })
  const r = w.replayTo(0)
  ok('回放到 0：零实体', r.entities.length === 0)
  ok('回放到 0：版本 0', r.version === 0)
  const empty = createWorld()
  ok('回放到 0 的 checksum == 空世界 checksum', r.checksum === empty.checksum(), `${r.checksum} vs ${empty.checksum()}`)
}

// ---------------------------------------------------------------- [6] 游标订阅（多 agent 共享总线）
console.log('[6] 游标订阅：两个 agent 各带各的 seq，互不干扰')
{
  const w = createWorld()
  w.add(E('a', box(0)))                 // seq 1
  w.add(E('b', box(10)))                // seq 2

  // agent A 从 0 开始读，agent B 从当前版本开始等
  const a0 = w.subscribe(0)
  ok('从 0 读：拿到全部 2 条', a0.ok && a0.deltas.length === 2, '实际 ' + a0.deltas.length)
  ok('游标推进到 2', a0.seq === 2, '实际 ' + a0.seq)
  ok('没有更多', a0.more === false)

  const b0 = w.subscribe(w.worldVersion())
  ok('从当前版本读：空', b0.deltas.length === 0)
  ok('空读时游标不倒退', b0.seq === w.worldVersion(), `${b0.seq}`)

  // 之后发生一次改动
  w.update('a', { material: 7 })         // seq 3..4
  const a1 = w.subscribe(a0.seq)
  const b1 = w.subscribe(b0.seq)
  ok('A 只拿到新增的两条', a1.deltas.length === 2, '实际 ' + a1.deltas.length)
  ok('B 同样拿到这两条（各自读，不消耗）', b1.deltas.length === a1.deltas.length)
  ok('两条都是 a 的改动', a1.deltas.every((d) => d.id === 'a'), JSON.stringify(a1.deltas.map((d) => d.field)))
  ok('新游标 = 4', a1.seq === 4, '实际 ' + a1.seq)

  // 截断：limit 只限制本次返回，不丢数据
  const c = w.subscribe(0, { limit: 1 })
  ok('limit=1 只回一条', c.deltas.length === 1 && c.more === true, `len=${c.deltas.length} more=${c.more}`)
  ok('剩余条数正确', c.remaining === 3, '实际 ' + c.remaining)
  ok('反例：limit 不改变日志本身', w.deltas().length === 4, '实际 ' + w.deltas().length)

  ok('非法 seq → 报错', w.subscribe(-5).ok === false && w.subscribe(-5).error === 'bad-seq')
}

console.log(`\n${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
process.exit(0)
