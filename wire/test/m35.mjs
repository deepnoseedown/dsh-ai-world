// M35 验收：压缩必须保住墓碑（回归）。
// 【现场】压缩后第一次 save 必然被 chk_replay_rollback 拦下，报
//   「重放 checksum=c864… ≠ 当前 fac4…（日志推不出当前状态）」。
// 根因是三处手拼基底行各自漂了：
//   ① compact 不记墓碑名单 ⟹ 重放时墓碑"复活"，110 活实体重放成 176
//   ② exportLog 手拼的基底行少了 removed ⟹ 检查器那条重放路径看不见墓碑
//   ③ load 重建 base 时不复制 removed ⟹ 读回来又丢
// 判据：
//   ① 压缩前后 checksum 不变
//   ② 压缩后 replayTo 与当前一致（实体数也一致）
//   ③ 压缩后六闸全绿（chk_replay_rollback 是最先炸的那个）
//   ④ 存盘 → 读回，checksum 仍不变
//   ⑤ 二次压缩不重复吃墓碑
import { createWorld } from '../world.mjs'
import { runAll } from '../checkers.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

let pass = 0, fail = 0
const ok = (n, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${n}  ${extra}`) }
  else { fail++; console.log(`  FAIL ${n}  ${extra}`) }
}
const E = (id, x) => ({ id, type: 'section', bbox: [x, 0, 0, 2, 2, 2], material: 3, anchored: true, tags: [], links: [] })

function build() {
  const w = createWorld()
  for (let i = 0; i < 6; i++) w.add(E('live-' + i, i * 10))
  for (let i = 0; i < 4; i++) w.add(E('dead-' + i, 100 + i * 10))
  for (let i = 0; i < 4; i++) w.remove('dead-' + i, { 维护: true })          // 4 个墓碑
  for (let i = 0; i < 20; i++) w.update('live-0', { tags: ['t' + i] })
  return w
}

// ---------------------------------------------------------------- [1] 压缩前后一致
console.log('[1] 压缩：checksum 不变、重放一致、六闸全绿')
{
  const w = build()
  const before = w.checksum()
  const liveBefore = w.all().length
  ok('压缩前 6 个活实体', liveBefore === 6, String(liveBefore))
  const c = w.compact({ keep: 8 })
  ok('压缩成功', c.ok === true, JSON.stringify({ base: c.base, 折叠: c.折叠, 保留: c.保留 }))
  ok('压缩后 checksum 不变', w.checksum() === before, `${before} → ${w.checksum()}`)
  const rp = w.replayTo(w.worldVersion())
  ok('重放 checksum 一致', rp.checksum === w.checksum(), `${rp.checksum} vs ${w.checksum()}`)
  ok('重放实体数一致（墓碑没复活）', rp.entities.length === liveBefore, `${rp.entities.length} vs ${liveBefore}`)
  const res = runAll(w)
  ok('六闸 0 违反', res.violated.length === 0, res.violated.map((v) => v.check).join(','))
  // 【死数据不进快照】checksum 只算活实体（口径已改），所以墓碑只该留 id、不该留内容。
  const base = w.base()
  // base() 给的是 {seq, entities: <数量>, checksum}，不是实体数组
  ok('快照里只有活实体（死数据不进快照）', base.entities === liveBefore, `${base.entities} vs ${liveBefore}`)
  ok('墓碑数正确（6 活 + 4 死）', w.tombstones() === 4, String(w.tombstones()))
  ok('删掉的 id 不会被重放复活', w.replayTo(w.worldVersion()).entities.length === liveBefore)
}

// ---------------------------------------------------------------- [2] 存盘读回
console.log('[2] 压缩 → 存盘 → 读回：checksum 不变')
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wire-m35-'))
  const file = path.join(dir, 'w.log')
  const w = build()
  const before = w.checksum()
  w.compact({ keep: 8 })
  w.save(file)
  const w2 = createWorld()
  w2.load(file)
  ok('读回 checksum 相同', w2.checksum() === before, `${before} → ${w2.checksum()}`)
  ok('读回活实体 6 个', w2.all().length === 6, String(w2.all().length))
  ok('读回六闸 0 违反', runAll(w2).violated.length === 0, runAll(w2).violated.map((v) => v.check).join(','))
  fs.rmSync(dir, { recursive: true, force: true })
}

// ---------------------------------------------------------------- [3] 二次压缩
console.log('[3] 二次压缩：墓碑不重复吃、checksum 不漂')
{
  const w = build()
  const before = w.checksum()
  w.compact({ keep: 12 })
  w.update('live-1', { tags: ['再加一条'] })
  const afterEdit = w.checksum()
  const c2 = w.compact({ keep: 4 })
  ok('二次压缩成功', c2.ok === true, JSON.stringify({ base: c2.base }))
  ok('checksum 保持在编辑后那个值', w.checksum() === afterEdit, `${before} → ${afterEdit} → ${w.checksum()}`)
  ok('重放仍一致', w.replayTo(w.worldVersion()).checksum === w.checksum())
  ok('六闸仍全绿', runAll(w).violated.length === 0, runAll(w).violated.map((v) => v.check).join(','))
}

console.log(`\n${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
process.exit(0)
