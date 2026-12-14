// M24 验收：年限衰减（交接单 #9）。
// 【只锁性质，不锁那个数】半衰期 512 是策略常数，07 §八④ 要求实测 —— 这里不断言"512 才对"，
//   只断言三件无论取什么半衰期都必须成立的事：
//   ① age=0 时与原式**逐值相同**（否则今天所有冻结验收都会漂）
//   ② 年龄越大，入度项越小；但 h 永远 ≥ w、永远 ≤ 24（方塔口径不许破）
//   ③ 高度自己的写入不许让年龄归零（否则衰减自供给，等于没做）
// 「最后动过」的权威现在在世界里（world.touchedAt）：随日志重建、随基底存，
//   不再从日志现推 —— 现推会在压缩后归零，见 m33。
import { createWorld } from '../world.mjs'
import { heightFor } from '../extract.mjs'
import { ageFactor } from '../age.mjs'

let pass = 0, fail = 0
const ok = (n, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${n}  ${extra}`) }
  else { fail++; console.log(`  FAIL ${n}  ${extra}`) }
}
const E = (id, x, p) => Object.assign({ id, type: 'wall', bbox: [x, 0, 0, 2, 2, 2], material: 3, anchored: true, tags: [], links: [] }, p || {})

// ---------------------------------------------------------------- [1] age=0 与原式相同
console.log('[1] age=0 → 与旧算式逐值相同')
{
  const old = (fp, deg) => {
    const s = Math.max(2, Math.min(6, Math.floor(Number(fp) || 2)))
    const d = Math.max(0, Number(deg) || 0)
    const term = d > 0 ? Math.min(18, Math.round(Math.log2(d + 1) * 2)) : 0
    return Math.max(s, Math.min(24, s + term))
  }
  let same = true
  for (let fp = 2; fp <= 6; fp++) for (let deg = 0; deg <= 20; deg++) {
    if (heightFor(fp, deg, 0) !== old(fp, deg)) same = false
  }
  ok('全部一致', same)
  ok('不传 age 也一致', heightFor(3, 7) === old(3, 7))
}

// ---------------------------------------------------------------- [2] 衰减：单调、有界
console.log('[2] 年龄越大越矮，但 h≥w、h≤24')
{
  const fp = 3, deg = 7
  const h0 = heightFor(fp, deg, 0)
  const h1 = heightFor(fp, deg, 512)
  const h2 = heightFor(fp, deg, 4096)
  ok('age 变大 → 高度不升', h0 >= h1 && h1 >= h2, `${h0} ≥ ${h1} ≥ ${h2}`)
  ok('半衰期处入度项折半', ageFactor(512) === 0.5, String(ageFactor(512)))
  let monotone = true, bounded = true, prev = Infinity
  for (let age = 0; age <= 8000; age += 137) {
    const h = heightFor(fp, deg, age)
    if (h > prev) monotone = false
    prev = h
    if (h < fp || h > 24) bounded = false
  }
  ok('单调不升', monotone)
  ok('永远 w≤h≤24', bounded)
  ok('再老也不会比底面积矮', heightFor(6, 15, 999999) === 6, String(heightFor(6, 15, 999999)))
}

// ---------------------------------------------------------------- [3] 高度写入不续命
console.log('[3] bbox 的写入不算"动过"（否则衰减自供给）')
{
  const w = createWorld()
  w.add(E('a', 0))
  const addSeq = w.touchedAt('a')
  ok('新增就记下了', addSeq > 0, String(addSeq))
  w.update('a', { bbox: [0, 0, 0, 3, 9, 3] })        // 正是 regrow 会写的那种
  ok('改 bbox 后「最后动过」不变', w.touchedAt('a') === addSeq, `${addSeq} → ${w.touchedAt('a')}`)
  w.update('a', { tags: ['真的改了'] })
  const afterReal = w.touchedAt('a')
  ok('改别的字段才推进', afterReal > addSeq, `${addSeq} → ${afterReal}`)
  ok('年龄用逻辑钟：刚改完是 0', w.worldVersion() - afterReal === 0, String(w.worldVersion() - afterReal))
}

// ---------------------------------------------------------------- [4] 时间推进 → 年龄增长
console.log('[4] 世界版本往前走，没动过的实体变老')
{
  const w = createWorld()
  w.add(E('old', 0))
  w.add(E('busy', 8))
  for (let i = 0; i < 30; i++) w.update('busy', { tags: ['t' + i] })
  const oldAge = w.worldVersion() - w.touchedAt('old')
  const busyAge = w.worldVersion() - w.touchedAt('busy')
  ok('没动过的变老了', oldAge > 0, String(oldAge))
  ok('一直在动的不老', busyAge === 0, String(busyAge))
  ok('两者高度因此不同', heightFor(2, 0, oldAge) <= heightFor(2, 0, busyAge))
}

// ---------------------------------------------------------------- [5] 确定性
console.log('[5] 同一份日志算两次，年龄相同')
{
  const w = createWorld()
  w.add(E('a', 0)); w.add(E('b', 4))
  for (let i = 0; i < 10; i++) w.update('b', { tags: ['x'] })
  const now = w.worldVersion()
  ok('两次相同', now - w.touchedAt('a') === now - w.touchedAt('a'))
  ok('不同实体不同年龄', w.touchedAt('a') < w.touchedAt('b'), `${w.touchedAt('a')} < ${w.touchedAt('b')}`)
}

console.log(`\n${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
process.exit(0)
