// M21 验收：L2 卸载序（标 dirty → 快照 → 释放可见集）。
// 【为什么单独测】m8 只验了"导出/导入 chunk"，那条路上根本没有卸载。
//   这里验的是三条硬要求：
//   ① 卸载只改可见性：版本、checksum、持久全集都不许变（硬门 chk_asset_detached）
//   ② 快照必须能对：卸载前拍的块 checksum，重载后一模一样；中途改过就要报不符
//   ③ dirty 从日志推，不新增状态；没改过的块不许标脏
import { createWorld } from '../world.mjs'
import { runAll } from '../checkers.mjs'
import { mainChunkOf } from '../chunk.mjs'
import { dirtyChunks, snapshotOf, unloadChunks, reloadChunks, unloadAll, loadAll } from '../unload.mjs'

let pass = 0, fail = 0
const ok = (n, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${n}  ${extra}`) }
  else { fail++; console.log(`  FAIL ${n}  ${extra}`) }
}
const E = (id, x, p) => Object.assign({ id, type: 'wall', bbox: [x, 0, 0, 2, 2, 2], material: 3, anchored: true, tags: [], links: [] }, p || {})

// 两个块：x=0 在块 0，x=128 在块 2（CHUNK=64）
const build = () => {
  const w = createWorld({ anchorEvery: 64 })
  w.add(E('a0', 0)); w.add(E('a1', 6))
  w.add(E('b0', 128)); w.add(E('b1', 134))
  return w
}

// ---------------------------------------------------------------- [1] dirty 从日志推
console.log('[1] 标 dirty：改过的块才脏')
{
  const w = build()
  const k = mainChunkOf(w.get('a0'))
  ok('两个块', Object.keys(w.chunks()).length === 2, Object.keys(w.chunks()).join(' | '))
  const cursor = w.worldVersion()          // add 也是"改过"，所以游标要从 add 之后算
  w.update('a0', { tags: ['甲'] })
  const d = dirtyChunks(w, cursor)
  ok('只报一个块', d.共 === 1, JSON.stringify(d.块))
  ok('报的就是被改的那个块', d.块[0].key === k, `${d.块[0].key} vs ${k}`)
  ok('点名了实体', JSON.stringify(d.块[0].改过) === JSON.stringify(['a0']))
  const d2 = dirtyChunks(w, 999)
  ok('游标到末尾 → 没有脏块', d2.共 === 0)
}

// ---------------------------------------------------------------- [2] 卸载只改可见性
console.log('[2] 卸载：可见集少了它，持久真相一个字没动')
{
  const w = build()
  const k = mainChunkOf(w.get('a0'))
  const cs0 = w.checksum(), v0 = w.worldVersion(), n0 = w.deltas().length, all0 = w.all().length
  const r = unloadChunks(w, [k])
  ok('卸载成功', r.ok === true, JSON.stringify(r.可见))
  ok('可见集少了 2 个', r.可见.entities === 2 && r.可见.hidden === 2, JSON.stringify(r.可见))
  ok('checksum 不变', w.checksum() === cs0)
  ok('版本不变', w.worldVersion() === v0)
  ok('日志没多一条', w.deltas().length === n0)
  ok('持久全集不变', w.all().length === all0)
  ok('按 id 照样查得到', w.get('a0') && !w.get('a0').removed)
  ok('list() 里没有它', w.list().every((e) => e.id !== 'a0'))
  ok('六闸干净', runAll(w).violated.length === 0, JSON.stringify(runAll(w).violated.slice(0, 2)))
}

// ---------------------------------------------------------------- [3] 反例：不存在的块
console.log('[3] 卸载一个不存在的块 → 拒，并列出可用的')
{
  const w = build()
  const r = unloadChunks(w, ['99,99,99'])
  ok('拒', r.ok === false && r.error === 'unknown-chunk')
  ok('给出可用块', Array.isArray(r.可用) && r.可用.length === 2)
  ok('世界没被碰', w.loadedStats().hidden === 0)
}

// ---------------------------------------------------------------- [4] 快照对得上
console.log('[4] 快照：卸载前的块 checksum，重载后必须一模一样')
{
  const w = build()
  const k = mainChunkOf(w.get('a0'))
  const snap = snapshotOf(w, k)
  ok('快照有内容', snap && snap.实体 === 2 && typeof snap.checksum === 'string', JSON.stringify({ 实体: snap.实体, checksum: snap.checksum }))
  const un = unloadChunks(w, [k])
  const re = reloadChunks(w, [k], un.快照)
  ok('重载成功', re.ok === true)
  ok('重载后没有不符', re.不符.length === 0, JSON.stringify(re.不符))
  ok('可见集回到 4 个', re.可见.entities === 4, JSON.stringify(re.可见))
}

// ---------------------------------------------------------------- [5] 反例：卸载后改内容 → 重载对快照必须报不符
console.log('[5] 卸载期间内容被改过 → 重载报不符（不许悄悄放行）')
{
  const w = build()
  const k = mainChunkOf(w.get('a0'))
  const un = unloadChunks(w, [k])
  // 世界还在内存里，外部仍可写（这正是"卸载 ≠ 只读"的意思，也是快照要管的事）
  w.update('a0', { tags: ['改过'] })
  const re = reloadChunks(w, [k], un.快照)
  ok('重载成功但报不符', re.ok === true && re.不符.length === 1, JSON.stringify(re.不符))
  ok('点名是哪一块', re.不符[0].key === k)
}

// ---------------------------------------------------------------- [6] 全卸载 / 全重载
console.log('[6] 全卸载：可见集空，持久真相在；全重载恢复')
{
  const w = build()
  const cs0 = w.checksum()
  const u = unloadAll(w)
  ok('可见集空了', u.可见.entities === 0 && u.可见.hidden === 4, JSON.stringify(u.可见))
  ok('持久全集还在', w.all().length === 4)
  ok('checksum 不变', w.checksum() === cs0)
  ok('六闸仍然干净', runAll(w).violated.length === 0)
  const l = loadAll(w)
  ok('全重载 → 4 个可见', l.可见.entities === 4, JSON.stringify(l.可见))
  ok('快照全部对得上', unloadAll(w).快照.length === 2)
}

// ---------------------------------------------------------------- [7] 卸载后导出/导入不受影响
console.log('[7] 卸载态下 exportChunk 仍然拿到全量（导出不是卸载）')
{
  const w = build()
  const k = mainChunkOf(w.get('a0'))
  unloadChunks(w, [k])
  const ex = w.exportChunk(k)
  ok('导出拿到 2 个实体', ex.entities.length === 2, String(ex.entities.length))
}

console.log(`\n${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
process.exit(0)
