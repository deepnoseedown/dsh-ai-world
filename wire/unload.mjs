// L2 卸载序（07 §六·补 L145–152 / 交接单 #5）
//
// 07 原序：离块 → 标 dirty → 写 delta 与日志 → 存快照 → 释放运行时缓存 → 保留持久资产。
//
// 【为什么这里不写 chunk delta】07 自己有两处口径打架，按更硬的那一条执行：
//   §六·补 说卸载要「写 delta 与日志」；§六·补三 说 chunk 是**存储单位不是拓扑单位**、
//   切分按坐标网格「可确定性重算」。可确定性重算的键没有必要落日志 ——
//   一旦写进 delta，它就是"第二个写入口"（§七·补 L163：能派生就别给默认）。
//   而且 A 契约 15 字段里没有 chunk 域，写它等于加字段，按 §七·补 的判据
//   「缺它是否致硬门误判」→ 否（六闸没有一个依赖 chunk 归属）→ 不拒收。
//   结论：**归属永远派生，卸载序只做三件可验的事**：
//     ① 标 dirty —— 从日志推「哪些块自某个游标之后被改过」，不新增状态
//     ② 存快照 —— 该块内容的 checksum，卸载/重载后必须一模一样
//     ③ 释放可见集 —— 只改可见性，绝不删数据（chk_asset_detached 守着这条）
//
// 真正的"运行时缓存释放"（物理网格 / 渲染缓冲）不在这里：
//   本世界没有独立的物理缓存，渲染层每次从实体重算。等有了缓存再挂，不先造一个空壳。

import { mainChunkOf } from './chunk.mjs'
import { resolveDeps } from './deps.mjs'

// 标 dirty：自 since 之后被改过的实体，按主块归类。
// 【为什么用日志推】dirty 是"最近变过"，是状态不是意图；单存一份标记就得自己维护失效。
export function dirtyChunks(world, since = 0) {
  const out = new Map()
  for (const d of world.deltas()) {
    if (d.seq <= since) continue
    const e = world.get(d.id)
    if (!e) continue                      // 墓碑（remove）的主块仍能算，但内容没了，不算脏读对象
    let key = null
    try { key = mainChunkOf(e) } catch (error) { key = null }
    if (!key) continue
    if (!out.has(key)) out.set(key, new Set())
    out.get(key).add(String(d.id))
  }
  const keys = [...out.keys()].sort()
  return { 块: keys.map((k) => ({ key: k, 改过: [...out.get(k)].sort() })), 共: keys.length }
}

// 一个块的快照：内容 checksum + id 列表。卸载前拍，重载后对。
export function snapshotOf(world, key) {
  const k = String(key)
  const ids = (world.chunks() || {})[k]
  if (!ids) return null
  const m = new Map()
  for (const id of ids) m.set(String(id), world.get(String(id)))
  return {
    key: k,
    实体: ids.length,
    // 复用世界的同一条聚合口径（按 id 排序 + 逐实体 checksum），不另写一套
    checksum: world.checksumOfState(m, world.worldVersion()),
    ids: ids.slice(),
  }
}

function snapshotAll(world) {
  return Object.keys(world.chunks() || {}).sort().map((k) => snapshotOf(world, k))
}

// 卸载一批块：先拍快照，再只翻可见集。不写 delta、不动版本、不改 checksum。
export function unloadChunks(world, keys) {
  const want = [...new Set((Array.isArray(keys) ? keys : [keys]).map(String))]
  const all = Object.keys(world.chunks() || {})
  const unknown = want.filter((k) => !all.includes(k))
  if (unknown.length) return { ok: false, error: 'unknown-chunk', unknown, 可用: all.slice(0, 10) }
  if (!want.length) return { ok: false, error: 'empty', message: '没给要卸载的块' }

  const snaps = want.map((k) => snapshotOf(world, k))
  const before = world.loadedStats()
  const keep = all.filter((k) => !want.includes(k))
  const after = world.setLoadedChunks(keep)
  return {
    ok: true, 卸载: want, 快照: snaps, 之前: before, 可见: after,
    // 这三条是"卸载只改可见性"的可验形式
    版本不变: world.worldVersion(),
    checksum: world.checksum(),
  }
}

// 重载：把块加回可见集，并且**对快照** —— 内容变过就明说，不悄悄放行。
export function reloadChunks(world, keys, snaps) {
  const want = [...new Set((Array.isArray(keys) ? keys : [keys]).map(String))]
  const all = Object.keys(world.chunks() || {})
  const unknown = want.filter((k) => !all.includes(k))
  if (unknown.length) return { ok: false, error: 'unknown-chunk', unknown }
  const cur = world.loadedKeys()
  const next = cur === null ? want.slice() : [...new Set([...cur, ...want])]
  const after = world.setLoadedChunks(next)
  // 对快照：只在调用方给了快照时做（它才是"卸载那一刻"的凭据）
  const mismatches = []
  for (const s of (Array.isArray(snaps) ? snaps : [])) {
    if (!want.includes(String(s.key))) continue
    const now = snapshotOf(world, s.key)
    if (!now || now.checksum !== s.checksum) mismatches.push({ key: s.key, 期望: s.checksum, 实际: now && now.checksum })
  }
  // 【重载顺手对引用】快照只证明"本块内容没变"，证不了"它指向的那些东西还在"。
  //   两跳解析放在这里，是因为"重载"正是外部引用的解析时刻。
  const 悬空 = []
  for (const k of want) {
    const d = resolveDeps(world, k)
    if (d.ok && d.悬空.length) 悬空.push({ key: k, ids: d.悬空 })
  }
  return { ok: true, 重载: want, 可见: after, 不符: mismatches, 悬空 }
}

// 全部卸载 / 全部重载 —— 两个端点，方便验证"可见集空了但持久真相还在"
export function unloadAll(world) {
  const all = Object.keys(world.chunks() || {})
  const snaps = snapshotAll(world)
  const after = world.setLoadedChunks([])
  return { ok: true, 快照: snaps, 可见: after }
}

export function loadAll(world) {
  return { ok: true, 可见: world.setLoadedChunks(null) }
}
