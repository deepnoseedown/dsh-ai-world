// M8 验收：chunk 级加载/卸载（只改可见集）＋ 分块导出/导入。
// 判据：卸载若动了持久真相（checksum/版本/日志/不删数据）⟹ 加载器在偷偷写数据 ⟹ 进程必须非 0 退出。
// 口径：持久真相 ＝ 实体表 ＋ delta 日志；「加载/卸载」只改 list()/query() 的可见集合。
// 注意：六检查器现在用 world.all()（持久全集）当存活集，所以卸载态下也能跑 validate，不会误报悬空。
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { createWorld } from '../world.mjs'
import { mainChunkOf } from '../chunk.mjs'
import { validate } from '../checkers.mjs'

let pass = 0, fail = 0
const ok = (n, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${n}  ${extra}`) }
  else { fail++; console.log(`  FAIL ${n}  ${extra}`) }
}

// 默认实体都是接地的，避免撞上 anchored 规则（这里测的不是规则）
const E = (id, bbox, extra) => Object.assign({ id, type: 'wall', bbox, material: 3, anchored: true }, extra || {})
const idsOf = (w) => w.list().map((e) => String(e.id)).sort().join(',')

console.log('[1] 加载集只决定可见性：list 少了、get 还在')
const w1 = createWorld()
w1.add(E('a1', [0, 0, 0, 2, 1, 2]))
w1.add(E('b1', [100, 0, 0, 2, 1, 2]))
const kA = mainChunkOf(w1.get('a1')), kB = mainChunkOf(w1.get('b1'))
ok('两个实体分属两个 chunk', kA === '0,0,0' && kB === '1,0,0', `${kA} | ${kB}`)
ok('默认加载集 = null：list 全见', w1.list().length === 2 && w1.loadedStats().hidden === 0 && w1.loadedStats().chunks === 2)
const st1 = w1.setLoadedChunks([kA])
ok('setLoadedChunks([A]) 后 list 只剩 A', idsOf(w1) === 'a1', idsOf(w1))
ok('get(B) 仍非 null（卸载不删数据）', w1.get('b1') !== null && w1.get('b1').bbox[0] === 100)
ok('isLoaded(A)=true / isLoaded(B)=false', w1.isLoaded('a1') === true && w1.isLoaded('b1') === false)
ok('loadedStats = {chunks:1, entities:1, hidden:1}', JSON.stringify(st1) === '{"chunks":1,"entities":1,"hidden":1}', JSON.stringify(st1))
// 反例 1：查不存在的 id → false，不抛错
ok('反例：isLoaded 不存在的 id → false，不抛错', w1.isLoaded('ghost') === false)
// 反例 2：墓碑即使在已加载块内也不可见（visibility ≠ 存活）
w1.add(E('dead1', [4, 0, 0, 1, 1, 1])); w1.remove('dead1')
ok('反例：墓碑在已加载块内也不可见', w1.isLoaded('dead1') === false && !w1.list().some((e) => e.id === 'dead1'))
// 反例 3：null = 全加载，恢复默认
const st1b = w1.setLoadedChunks(null)
ok('反例：setLoadedChunks(null) 恢复全加载', idsOf(w1) === 'a1,b1' && w1.isLoaded('b1') === true && st1b.hidden === 0, idsOf(w1))

console.log('[2] 卸载零副作用：checksum / 版本号 / delta 条数都不动')
const w2 = createWorld()
w2.add(E('a2', [0, 0, 0, 1, 1, 1]))
w2.add(E('b2', [100, 0, 0, 1, 1, 1]))
const sum2 = w2.checksum(), ver2 = w2.worldVersion(), n2 = w2.deltas().length
w2.setLoadedChunks(['0,0,0'])
ok('卸载一块后 checksum 不变', w2.checksum() === sum2, `${sum2} vs ${w2.checksum()}`)
ok('卸载一块后版本号不变', w2.worldVersion() === ver2, `v${ver2} vs v${w2.worldVersion()}`)
ok('卸载一块后 delta 条数不变', w2.deltas().length === n2, `${n2} vs ${w2.deltas().length}`)
w2.setLoadedChunks([])
ok('全部卸载后 checksum 仍不变', w2.checksum() === sum2)
ok('全部卸载后版本/日志仍不变', w2.worldVersion() === ver2 && w2.deltas().length === n2)
ok('全部卸载后 list 为空但本体都在', w2.list().length === 0 && w2.get('a2') !== null && w2.get('b2') !== null)
// 反例：真写一条 delta，三样都必须跟着变 —— 证明上面的「不变」不是假装通过
const w2b = createWorld()
w2b.add(E('a2', [0, 0, 0, 1, 1, 1]))
const sum2b = w2b.checksum(), ver2b = w2b.worldVersion(), n2b = w2b.deltas().length
w2b.update('a2', { material: 9 })
ok('反例：真 update 后 checksum 变', w2b.checksum() !== sum2b, `${sum2b} → ${w2b.checksum()}`)
ok('反例：真 update 后版本与日志各 +2（字段条 + 版本条）', w2b.worldVersion() === ver2b + 2 && w2b.deltas().length === n2b + 2, `v${ver2b}→v${w2b.worldVersion()}`)
// 来回切加载集，持久真相不变
w2.setLoadedChunks(['0,0,0'])
w2.setLoadedChunks(null)
ok('加载集来回切换后 checksum 仍等于初值', w2.checksum() === sum2)

console.log('[3] query 只统计可见集；chunks() 永远按全量分组')
const w3 = createWorld()
w3.add(E('a3', [0, 0, 0, 1, 1, 1]))
w3.add(E('c3', [10, 0, 10, 1, 1, 1]))
w3.add(E('b3', [100, 0, 0, 1, 1, 1], { type: 'floor' }))
const gAll = JSON.stringify(w3.chunks())
const qAll = w3.query()
ok('全加载时 query count=3', qAll.count === 3 && qAll.types.wall === 2 && qAll.types.floor === 1, `count=${qAll.count}`)
w3.setLoadedChunks(['0,0,0'])
const q3 = w3.query()
ok('卸载后 query count 只算可见（2）', q3.count === 2, `count=${q3.count}`)
ok('卸载后 types 只算可见（floor 消失）', q3.types.wall === 2 && q3.types.floor === undefined, JSON.stringify(q3.types))
ok('卸载后 ids 不含卸载块的 b3', !q3.ids.includes('b3') && q3.ids.includes('a3') && q3.ids.includes('c3'), JSON.stringify(q3.ids))
ok('chunks() 仍按全量分组（含 b3）', (w3.chunks()['1,0,0'] || []).includes('b3'), JSON.stringify(w3.chunks()))
ok('chunks() 与卸载前逐字一致（只读、不受加载集影响）', JSON.stringify(w3.chunks()) === gAll)
ok('反例：恢复全加载后 query count 回到 3', (w3.setLoadedChunks(null), w3.query().count === 3))

console.log('[4] exportChunk → 清空 → importChunk：checksum 必须回到导出前')
const w4 = createWorld()
w4.add(E('k1', [0, 0, 0, 2, 1, 2], { tags: ['块A'] }))
w4.add(E('k2', [10, 0, 10, 2, 2, 2], { material: 7 }))
const sum4 = w4.checksum(), ver4 = w4.worldVersion(), n4 = w4.deltas().length
const p4 = w4.exportChunk('0,0,0')
ok('exportChunk 只含本块实体（含 key）', p4.key === '0,0,0' && p4.entities.map((e) => e.id).sort().join(',') === 'k1,k2', JSON.stringify(p4.entities.map((e) => e.id)))
ok('exportChunk 是只读：checksum/版本/日志不变', w4.checksum() === sum4 && w4.worldVersion() === ver4 && w4.deltas().length === n4)
ok('exportChunk 返回副本：改返回值不动世界', (() => {
  const c = w4.exportChunk('0,0,0')
  c.entities[0].material = 99
  return w4.get(c.entities[0].id).material !== 99 && w4.checksum() === sum4
})())
// 「清空」= 一个干净的空世界；先立反例：空世界 checksum 必须与导出前不同，后面相等才不是假过
const w4b = createWorld()
ok('反例：空世界 checksum 与导出前不等', w4b.checksum() !== sum4, `${w4b.checksum()} vs ${sum4}`)
const imp4 = w4b.importChunk(p4)
ok('importChunk 装回 2 个（added=2, skipped=0）', imp4.added === 2 && imp4.skipped === 0, JSON.stringify(imp4))
ok('export→清空→import 后 checksum 与导出前相同', w4b.checksum() === sum4, `${sum4} vs ${w4b.checksum()}`)
ok('装回后字段原样（bbox/材质/tags）',
  JSON.stringify(w4b.get('k2').bbox) === JSON.stringify([10, 0, 10, 2, 2, 2])
  && w4b.get('k2').material === 7
  && (w4b.get('k1').tags || []).includes('块A'))
ok('装回后世界版本号也回到导出前', w4b.worldVersion() === ver4, `v${w4b.worldVersion()} vs v${ver4}`)

console.log('[5] importChunk 重复装入：added=0、skipped=n、不覆盖')
const w5 = w4b
w5.update('k1', { material: 9 })
const mat5 = w5.get('k1').material
const sum5 = w5.checksum(), ver5 = w5.worldVersion(), n5 = w5.deltas().length
const imp5 = w5.importChunk(p4)
ok('重复装入：added=0、skipped=2', imp5.added === 0 && imp5.skipped === 2, JSON.stringify(imp5))
ok('已存在的实体不被覆盖（update 过的材质保留）', w5.get('k1').material === mat5 && mat5 === 9, `material=${w5.get('k1').material}`)
ok('重复装入零副作用：checksum/版本/日志不变',
  w5.checksum() === sum5 && w5.worldVersion() === ver5 && w5.deltas().length === n5)
// 反例 1：新世界首次装入 added 真的是 2（added 不是永远 0）
const w5b = createWorld()
const imp5b = w5b.importChunk(p4)
ok('反例：新世界首次装入 added=2、skipped=0', imp5b.added === 2 && imp5b.skipped === 0, JSON.stringify(imp5b))
ok('反例：空 payload 装回 0 个，不抛错', (() => {
  const r = w5b.importChunk({ key: 'x', entities: [] })
  return r.added === 0 && r.skipped === 0
})())
// 反例 2：墓碑 id 也算「已存在」，不许借导入复活
const w5c = createWorld()
w5c.add(E('d5', [0, 0, 0, 1, 1, 1]))
w5c.remove('d5')
const r5c = w5c.importChunk({ entities: [E('d5', [0, 0, 0, 1, 1, 1])] })
ok('反例：墓碑 id 也 skipped=1，不复活', r5c.added === 0 && r5c.skipped === 1 && wc5Removed(w5c), JSON.stringify(r5c))
function wc5Removed(w) { return w.get('d5') !== null && w.get('d5').removed === true }

console.log('[6] 跨块实体：归主块；卸载主块后别处的引用仍能落回本体')
const w6 = createWorld()
w6.add(E('cross', [60, 0, 0, 10, 1, 1]))
w6.add(E('other', [100, 0, 0, 2, 1, 2], { type: 'floor', links: [{ to: 'cross', kind: 'support' }] }))
ok('跨块实体 mainChunkOf 归主块（0,0,0）', mainChunkOf(w6.get('cross')) === '0,0,0', mainChunkOf(w6.get('cross')))
ok('chunks() 里跨块实体只在主块出现一次', (w6.chunks()['0,0,0'] || []).includes('cross') && !(w6.chunks()['1,0,0'] || []).includes('cross'), JSON.stringify(w6.chunks()))
const p6 = w6.exportChunk('0,0,0')
ok('跨块实体在主块导出里，并标进 refs（别块只存引用）', p6.entities.some((e) => e.id === 'cross') && p6.refs.includes('cross'), JSON.stringify(p6.refs))
ok('别块导出不含它（引用不冒充本体）', !w6.exportChunk('1,0,0').entities.some((e) => e.id === 'cross'))
w6.setLoadedChunks(['1,0,0'])                                  // 只留别的块 ⟹ 主块被卸下
ok('卸载主块后 list 里没有它', !w6.list().some((e) => e.id === 'cross') && w6.list().some((e) => e.id === 'other'), idsOf(w6))
ok('卸载主块后 get(cross) 仍非 null（引用能落回本体）', w6.get('cross') !== null && w6.get('cross').bbox[0] === 60)
ok('别处的引用仍可查：query({linkTo:"cross"}) 命中 other', (() => {
  const q = w6.query({ linkTo: 'cross' })
  return q.count === 1 && q.ids[0] === 'other'
})(), JSON.stringify(w6.query({ linkTo: 'cross' })))
ok('引用不冒充本体：isLoaded(cross)=false，chunks() 仍全量', w6.isLoaded('cross') === false && (w6.chunks()['0,0,0'] || []).includes('cross'))
ok('反例：加载主块后 cross 回到可见集', (w6.setLoadedChunks(['0,0,0']), w6.list().some((e) => e.id === 'cross')))
ok('恢复全加载后硬门全过（卸载没留下违反）', (w6.setLoadedChunks(null), validate(w6).violated.length === 0), JSON.stringify(validate(w6).violated))

// [6b] 卸载态也必须能跑检查器 —— 这是「假警报」的专项：
// 目标被卸载了但它真实存在，检查器若用 list() 当存活集就会报悬空；
// 这正是「假警报比不报警更糟」那条规矩要防的东西。
w6.setLoadedChunks(['9,9,9'])               // 卸载几乎全部
const unloadedViolated = validate(w6).violated
ok('卸载态下不出现悬空引用假警报', !unloadedViolated.some((v) => v.check === 'chk_ref_restore'), JSON.stringify(unloadedViolated))
ok('反例对照：真删掉目标后必须报悬空', (() => {
  const w7 = createWorld()
  // 先 add dst 再 add src：ref_exists 规则要求"目标已存在"（前向引用要显式给 pending）
  w7.add(E('dst', [10, 0, 0, 2, 2, 2]))
  w7.add(E('src', [0, 0, 0, 2, 2, 2], { links: [{ to: 'dst', kind: 'ref' }] }))
  w7.remove('dst')
  return validate(w7).violated.some((v) => v.check === 'chk_ref_restore')
})(), '真删了就该报')
w6.setLoadedChunks(null)                    // 复原，别影响后面的回归

console.log('[7] 回归：m1~m7 必须仍然全绿')
const HERE = path.dirname(fileURLToPath(import.meta.url))
for (const n of [1, 2, 3, 4, 5, 6, 7]) {
  const r = spawnSync(process.execPath, [path.join(HERE, `m${n}.mjs`)], { encoding: 'utf8' })
  const out = (r.stdout || '') + (r.stderr || '')
  const line = (out.match(/^\d+ pass, \d+ fail$/m) || [''])[0]
  ok(`m${n}.mjs 仍然全绿`, r.status === 0 && /0 fail$/.test(line), `${line || '无汇总行'} exit=${r.status}`)
}

console.log(`\n${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
process.exit(0)
