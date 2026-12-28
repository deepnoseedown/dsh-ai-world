// 边界引用与两跳解析（07 §六·补三 L176–184 / 交接单 #6）
//
// 07 原话：跨块实体归主块，其余块只存引用；边界引用写进 delta，加载时两跳解析。
//
// 【这里做的和没做的，先分清】
//   没做：真正的分块加载（实体从内存里消失）。现在的模型是全量常驻 ——
//         chk_asset_detached 要求 all() 随时查得到，把实体真移出内存就等于破闸。
//         没有"真正加载"，"加载时两跳解析"就没有发生点。
//   做了：把跨块引用显式算出来（它由 bbox 与 links 确定性派生，不需要落 delta），
//         并给出每条引用的解析状态。有了它，重载一块时能对账：
//         哪些引用还接得上、哪些已经断了 —— 而不是等六闸事后报警。
//
// 【为什么不写进 delta】和 P4 同一条理由：chunk 归属与引用面都由实体自身可确定性重算。
//   写进日志 = 第二个写入口（07 §七·补 L163）。真正需要落盘的只有实体本身。

import { mainChunkOf } from './chunk.mjs'

const linkTo = (l) => String(l && (l.to !== undefined ? l.to : l[0]))

// 本块实体指向、但**不住在**本块的 id。
// 这是"两跳"的第一跳：从本块跳出去。第二跳在 resolveDeps 里（按 owner 块查持久表）。
export function externalDeps(world, key) {
  const k = String(key)
  const table = world.chunks() || {}
  const own = new Set(table[k] || [])
  if (!own.size) return { ok: false, error: 'unknown-chunk', 可用: Object.keys(table).slice(0, 10) }

  const out = new Map()   // to -> { id, 来自: Set<from>, kind: Set<kind> }
  for (const id of own) {
    const e = world.get(id)
    if (!e) continue
    for (const l of (e.links || [])) {
      const to = linkTo(l)
      if (own.has(to)) continue
      if (!out.has(to)) out.set(to, { id: to, 来自: new Set(), kind: new Set() })
      out.get(to).来自.add(String(id))
      out.get(to).kind.add(String(l.kind ?? 'ref'))
    }
  }
  const deps = [...out.values()]
    .map((d) => ({ id: d.id, 来自: [...d.来自].sort(), kind: [...d.kind].sort() }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return { ok: true, key: k, 本块: own.size, deps }
}

// 第二跳：对每条外部引用给出状态。
//   local      —— 就在本块里（不该出现在 externalDeps，防御性保留）
//   external   —— 存在，住在别的块（第二跳解析成功）
//   missing    —— 查不到（墓碑或从来没存在过）⟹ 悬空，必须报
export function resolveDeps(world, key) {
  const r = externalDeps(world, key)
  if (!r.ok) return r
  const detail = r.deps.map((d) => {
    const e = world.get(d.id)
    if (!e || e.removed) return { ...d, 状态: 'missing', owner: null }
    let owner = null
    try { owner = mainChunkOf(e) } catch (error) { owner = null }
    return { ...d, 状态: owner === r.key ? 'local' : 'external', owner }
  })
  const missing = detail.filter((d) => d.状态 === 'missing').map((d) => d.id)
  return { ok: true, key: r.key, deps: detail, 悬空: missing }
}
