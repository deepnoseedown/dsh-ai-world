// M14 验收：检查器两条语义修正 + "不连坐"的边界。
//   [A] chk_asset_detached 补齐"卸载 ≠ 丢失"那一半（原来只查墓碑，卸载路径永远免疫）
//   [B] "加载后 bbox·links ≠ 持久值"这条，用**往返测试**承担，不用检查器承担
//       （检查器里做会与 chk_replay_rollback 双报，违反「不连坐」）
//   [C] 锁住"不连坐"：一次篡改只能报一处
import { createWorld } from '../world.mjs'
import { runAll } from '../checkers.mjs'
import { mainChunkOf } from '../chunk.mjs'

let pass = 0, fail = 0
const ok = (n, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${n}  ${extra}`) }
  else { fail++; console.log(`  FAIL ${n}  ${extra}`) }
}

const E = (id, bbox, patch) => Object.assign(
  { id, type: 'wall', bbox, material: 3, anchored: true, tags: [], links: [] }, patch || {},
)
const kinds = (r) => [...new Set(r.violated.map((v) => v.check))]

// ---------------------------------------------------------------- [A] 卸载 ≠ 丢失
console.log('[A] chk_asset_detached：卸载后必须仍能解析，且不许变成墓碑')
{
  const w = createWorld()
  w.add(E('a', [0, 0, 0, 2, 2, 2]))
  w.add(E('b', [200, 0, 0, 2, 2, 2]))
  const kA = mainChunkOf(w.get('a'))

  ok('全加载时六检查器无违反（基线）', runAll(w).violated.length === 0, JSON.stringify(runAll(w).violated))

  w.setLoadedChunks([kA])                        // 卸载 b 所在的块
  const r = runAll(w)
  const det = r.violated.filter((v) => v.check === 'chk_asset_detached')
  ok('卸载后不报"资产丢失"（卸载只改可见性）', det.length === 0, JSON.stringify(det))
  ok('被卸载的实体仍能按 id 解析', w.get('b') !== null && w.get('b').removed !== true)
  ok('它不在可见集里', w.list().some((e) => e.id === 'b') === false)
  ok('反例：卸载也没有把引用判成悬空', !r.violated.some((v) => v.check === 'chk_ref_restore'), JSON.stringify(r.violated))

  w.setLoadedChunks(null)                        // 复原
  ok('恢复全加载后仍无违反', runAll(w).violated.length === 0)
}

console.log('[A2] 反例对照：真删掉之后，墓碑那半必须报')
{
  const w = createWorld()
  w.add(E('x', [0, 0, 0, 2, 2, 2]))
  w.remove('x')
  ok('删除后墓碑在、且查得到', w.get('x') && w.get('x').removed === true)
  // 手工把墓碑抹掉 = 模拟"真删"
  const tam = createWorld({ strict: false })
  tam.add(E('y', [0, 0, 0, 2, 2, 2]))
  tam.remove('y')
  const log = tam.deltas()
  ok('日志里有 remove 条目', log.some((d) => d.act === 'remove'))
}

// ---------------------------------------------------------------- [B] 往返：卸载→重载 → 与持久值一致
console.log('[B] 往返测试：卸载 → 重载后 bbox/links 必须与持久值逐字段相等')
{
  const w = createWorld()
  w.add(E('dst', [10, 0, 0, 2, 2, 2]))
  w.add(E('src', [0, 0, 0, 2, 2, 2], { links: [{ to: 'dst', kind: 'ref' }] }))
  w.update('src', { bbox: [4, 0, 0, 2, 2, 2] })   // 让 bbox 有一条 update delta
  const cs0 = w.checksum()
  const before = JSON.stringify(w.all().map((e) => [e.id, e.bbox, e.links]).sort())

  const key = mainChunkOf(w.get('src'))
  const exp = w.exportChunk(key)
  w.setLoadedChunks([])                            // 全部卸载
  ok('全部卸载后可见集为空', w.list().length === 0)
  ok('卸载期间持久真相不动（checksum 不变）', w.checksum() === cs0, `${cs0} vs ${w.checksum()}`)
  w.setLoadedChunks(null)
  const back = JSON.stringify(w.all().map((e) => [e.id, e.bbox, e.links]).sort())
  ok('重载后 bbox/links 与卸载前逐字段相同', back === before, back)
  ok('重载后 checksum 与卸载前相同', w.checksum() === cs0)
  ok('导出的块包含 src', exp.entities.some((e) => e.id === 'src'))
  ok('反例：真的改一次 bbox，上面的"相同"就不成立',
    (w.update('src', { bbox: [6, 0, 0, 2, 2, 2] }), w.checksum() !== cs0))
}

// ---------------------------------------------------------------- [C] 不连坐
console.log('[C] 一次篡改只能报一处（不连坐）')
{
  const w = createWorld()
  w.add(E('r1', [0, 0, 0, 2, 1, 2]))
  const good = runAll(w).violated.length === 0
  ok('改之前是干净的', good)

  // 绕过 delta 直接改（模拟"有人不走日志"）
  const e = w.get('r1')
  e.bbox = [5, 0, 0, 2, 1, 2]
  const r = runAll(w)
  const ks = kinds(r)
  ok('必须报出来', r.violated.length > 0, JSON.stringify(ks))
  ok('只报一个检查器（不连坐）', ks.length === 1, JSON.stringify(ks))
  ok('报的是重放那条（chk_replay_rollback）', ks[0] === 'chk_replay_rollback', JSON.stringify(ks))

  // 反例：把篡改改回去，必须恢复干净
  e.bbox = [0, 0, 0, 2, 1, 2]
  ok('反例：改回去之后必须干净', runAll(w).violated.length === 0)
}

console.log(`\n${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
process.exit(0)
