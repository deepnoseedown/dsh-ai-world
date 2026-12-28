// M33 验收：压缩不许把年龄折掉（回归）。
// 【这条是实测撞出来的】线上世界一次纯 tags 修改，让另外两个实体变矮了 1 格；
//   同一次写入压缩前算 h=4、压缩后算 h=5。
//   根因：年龄曾经是「从日志现推」——压缩把 base 之前的 delta 折掉，推出来变成 0，
//   老实体突然变年轻 → 高度跳回去。
//   现在「最后动过」是世界自己的派生状态（world.touchedAt）：随日志重放重建、随基底存。
// 判据：
//   ① 压缩前后，同一实体的 age 相同
//   ② 存盘 → 读回，age 相同
//   ③ 压缩后再写一笔，没动过的实体年龄只增不减
import { createWorld } from '../world.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

let pass = 0, fail = 0
const ok = (n, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${n}  ${extra}`) }
  else { fail++; console.log(`  FAIL ${n}  ${extra}`) }
}
const E = (id, x, p) => Object.assign({ id, type: 'wall', bbox: [x, 0, 0, 2, 2, 2], material: 3, anchored: true, tags: [], links: [] }, p || {})
const ageOf = (w, id) => w.worldVersion() - w.touchedAt(id)

// ---------------------------------------------------------------- [1] 压缩前后 age 不变
console.log('[1] 压缩：年龄不重置')
{
  const w = createWorld()
  w.add(E('old', 0))
  w.add(E('busy', 8))
  for (let i = 0; i < 12; i++) w.update('busy', { tags: ['t' + i] })   // 让 old 变老
  const before = ageOf(w, 'old')
  ok('old 已经老了', before > 0, String(before))
  const c = w.compact({ keep: 6 })
  ok('压缩成功', c.ok === true, JSON.stringify(c))
  ok('压缩后 age 不变', ageOf(w, 'old') === before, `${before} → ${ageOf(w, 'old')}`)
  ok('busy 仍然是 0 岁', ageOf(w, 'busy') === 0, String(ageOf(w, 'busy')))
}

// ---------------------------------------------------------------- [2] 存盘 → 读回 age 不变
console.log('[2] 存盘 → 读回：age 不变（基底带 touched）')
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wire-touch-'))
  const file = path.join(dir, 'w.log')
  const w = createWorld()
  w.add(E('old', 0)); w.add(E('busy', 8))
  for (let i = 0; i < 12; i++) w.update('busy', { tags: ['t' + i] })
  w.compact({ keep: 6 })
  const before = ageOf(w, 'old')
  w.save(file)
  const w2 = createWorld()
  w2.load(file)
  ok('读回后 age 相同', ageOf(w2, 'old') === before, `${before} → ${ageOf(w2, 'old')}`)
  ok('读回后 busy 仍 0 岁', ageOf(w2, 'busy') === 0, String(ageOf(w2, 'busy')))
  fs.rmSync(dir, { recursive: true, force: true })
}

// ---------------------------------------------------------------- [3] 压缩后再写，年龄只增
console.log('[3] 压缩后再写一笔：没动过的实体只会更老，不会变年轻')
{
  const w = createWorld()
  w.add(E('old', 0)); w.add(E('busy', 8))
  for (let i = 0; i < 12; i++) w.update('busy', { tags: ['t' + i] })
  w.compact({ keep: 6 })
  const a1 = ageOf(w, 'old')
  w.update('busy', { tags: ['再改一次'] })
  const a2 = ageOf(w, 'old')
  ok('年龄不减', a2 >= a1, `${a1} → ${a2}`)
}

// ---------------------------------------------------------------- [4] 反例：纯 bbox 写入不许续命
console.log('[4] 反例：只写 bbox 的业务（regrow 就是这种）不能让年龄归零')
{
  const w = createWorld()
  w.add(E('a', 0))
  const t1 = w.touchedAt('a')
  w.update('a', { bbox: [0, 0, 0, 2, 9, 2] })
  ok('touched 没动', w.touchedAt('a') === t1, `${t1} → ${w.touchedAt('a')}`)
  w.update('a', { tags: ['真要改'] })
  ok('改真字段才推进', w.touchedAt('a') > t1)
}

// ---------------------------------------------------------------- [5] 确定性
console.log('[5] 两个同构世界：压缩后 age 逐值相同')
{
  const build = () => {
    const w = createWorld()
    w.add(E('x', 0)); w.add(E('y', 8))
    for (let i = 0; i < 10; i++) w.update('y', { tags: ['t' + i] })
    w.compact({ keep: 5 })
    return w
  }
  const a = build(), b = build()
  ok('age 相同', ageOf(a, 'x') === ageOf(b, 'x'), `${ageOf(a, 'x')} vs ${ageOf(b, 'x')}`)
  ok('touchedAt 相同', a.touchedAt('x') === b.touchedAt('x'))
}

console.log(`\n${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
process.exit(0)
