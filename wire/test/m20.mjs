// M20 验收：压缩的自动调度。
// 【为什么单独测】压缩本身 m16 已经锁了（世界不变、折数据不折锚、回不到就明说）。
//   这里只测「什么时候折」和「折了之后调度器自己会不会失控」：
//   ① 没到阈值不许折（否则每次 save 都在重写历史）
//   ② 折完必须立刻低于阈值（否则下一次又折，摊销比失效）
//   ③ 判定只看逻辑量（同样的世界跑两次，折与不折必须一致）
import { createWorld } from '../world.mjs'
import { runAll } from '../checkers.mjs'
import { plan, autoCompact, POLICY } from '../compact-policy.mjs'

let pass = 0, fail = 0
const ok = (n, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${n}  ${extra}`) }
  else { fail++; console.log(`  FAIL ${n}  ${extra}`) }
}
const E = (id, x) => ({ id, type: 'wall', bbox: [x, 0, 0, 2, 2, 2], material: 3, anchored: true, tags: [], links: [] })

// 造一个 update 密集的世界：每个实体反复改，日志涨得快（m16 实测这类能压 ~10x）
const churn = (w, rounds, n = 4) => {
  for (let r = 0; r < rounds; r++) {
    for (let i = 0; i < n; i++) w.update('e' + i, { tags: ['t' + r] })
  }
}

// ---------------------------------------------------------------- [1] 没到阈值不折
console.log('[1] 日志还短 → 不折')
{
  const w = createWorld({ anchorEvery: 64 })
  for (let i = 0; i < 4; i++) w.add(E('e' + i, i * 4))
  const p = plan(w)
  ok('plan 说别折', p.fold === false, p.reason)
  ok('阈值 = keep × ratio', p.threshold === POLICY.keep * POLICY.ratio, String(p.threshold))
  const r = autoCompact(w)
  ok('autoCompact 不动世界', r.compacted === false && w.base() === null)
  ok('checksum 不变', r.ok === true)
}

// ---------------------------------------------------------------- [2] 到阈值就折
console.log('[2] 日志超阈值 → 折，且世界完全不变')
{
  const w = createWorld({ anchorEvery: 64 })
  for (let i = 0; i < 4; i++) w.add(E('e' + i, i * 4))
  churn(w, 140)                       // 4 实体 × 140 轮 × 2 条 ≈ 1100+ 条
  const before = { cs: w.checksum(), v: w.worldVersion(), n: w.stats().deltas }
  ok('日志确实超了阈值', before.n > POLICY.keep * POLICY.ratio, `${before.n} 条`)
  const r = autoCompact(w)
  ok('折了', r.compacted === true && r.ok === true, JSON.stringify({ 折叠: r.折叠, 保留: r.保留 }))
  ok('checksum 不变', w.checksum() === before.cs, `${before.cs} → ${w.checksum()}`)
  ok('版本号不变', w.worldVersion() === before.v)
  ok('日志变短了', w.stats().deltas < before.n, `${before.n} → ${w.stats().deltas}`)
  ok('六闸仍然干净', runAll(w).violated.length === 0, JSON.stringify(runAll(w).violated.slice(0, 3)))
}

// ---------------------------------------------------------------- [3] 折完立刻低于阈值（摊销不失控）
console.log('[3] 折完马上再问一次 → 不该再折')
{
  const w = createWorld({ anchorEvery: 64 })
  for (let i = 0; i < 4; i++) w.add(E('e' + i, i * 4))
  churn(w, 140)
  const first = autoCompact(w)
  const second = autoCompact(w)
  ok('第一次折了', first.compacted === true)
  ok('第二次不折', second.compacted === false, second.reason)
  ok('保留条数 ≈ keep', w.stats().deltas <= POLICY.keep + 2, String(w.stats().deltas))
}

// ---------------------------------------------------------------- [4] 锚：不折锚，只封存
console.log('[4] 锚不折：早于基底的锚标 sealed，晚于的还能验')
{
  const w = createWorld({ anchorEvery: 16 })
  for (let i = 0; i < 4; i++) w.add(E('e' + i, i * 4))
  churn(w, 60)                        // 打出一串锚
  const nAnchor = w.anchors().length
  ok('有锚', nAnchor > 2, `${nAnchor} 个`)
  const r = autoCompact(w, { keep: 32 })
  ok('折了', r.compacted === true)
  const v = w.verifyAnchors()
  ok('锚一个不少', w.anchors().length === nAnchor, `${nAnchor} → ${w.anchors().length}`)
  ok('没有 mismatch（封存不算不符）', v.mismatches.length === 0, JSON.stringify(v.mismatches.slice(0, 2)))
  ok('有封存锚', v.sealed > 0, `sealed=${v.sealed} checked=${v.checked}`)
}

// ---------------------------------------------------------------- [5] 折过之后回不到那么早
console.log('[5] 基底之前：replayTo / pull 都要明说拿不到')
{
  const w = createWorld({ anchorEvery: 64 })
  for (let i = 0; i < 4; i++) w.add(E('e' + i, i * 4))
  churn(w, 140)
  const r = autoCompact(w)
  const floor = r.base
  ok('replayTo(0) → compacted', w.replayTo(0).error === 'compacted')
  ok('replayTo(floor) → 能回', w.replayTo(floor).ok === true)
  ok('floor 之后仍可回放', w.replayTo(w.worldVersion()).ok === true)
}

// ---------------------------------------------------------------- [6] 确定性：同样的世界两次判定一致
console.log('[6] 判定只看逻辑量：两个同构世界，折与不折一致')
{
  const build = () => {
    const w = createWorld({ anchorEvery: 64 })
    for (let i = 0; i < 4; i++) w.add(E('e' + i, i * 4))
    churn(w, 140)
    return w
  }
  const a = build(), b = build()
  ok('plan 结论一致', plan(a).fold === plan(b).fold)
  ok('折出来的基底 seq 一致', autoCompact(a).base === autoCompact(b).base)
  ok('折后 checksum 一致', a.checksum() === b.checksum(), a.checksum() + ' vs ' + b.checksum())
}

// ---------------------------------------------------------------- [7] 参数可调
console.log('[7] ratio 可调：ratio=1 时很小就折（给测试/极端场景用）')
{
  const w = createWorld({ anchorEvery: 64 })
  for (let i = 0; i < 4; i++) w.add(E('e' + i, i * 4))
  churn(w, 20)                        // 4 × 20 × 2 + 4 ≈ 164 条，低于默认阈值 256
  ok('默认不折', plan(w).fold === false, plan(w).reason)
  ok('ratio=1 且 keep=8 → 折', autoCompact(w, { keep: 8, ratio: 1 }).compacted === true)
}

console.log(`\n${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
process.exit(0)
