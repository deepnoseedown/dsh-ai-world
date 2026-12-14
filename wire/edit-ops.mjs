// 单条实体的改 / 删 —— 交接单 #3 缺的那个入口。
// 为什么要有：wire_place 是「整片重摆」，wire_link 只会加关系。
//   想把一条挪走、改个标签、删掉，之前只能整片重来（位置和关系一起重算）。
// 口径（和 wire_link / wire_source 一致）：id 优先，标签原文次之。
// 所有写入都走 world.update / world.remove —— 唯一写入口，留 delta、可重放、可回滚。
//
// 两条不能让步的判据：
//   ① 删一条之前先看有没有人引用它。悬空关系比没有关系更糟（同 wire_link 的拒收理由）。
//   ② force 才允许连带清引用；清不掉（例如对方会因此变成悬空且孤立）就整体不删 ——
//      宁可什么都没发生，也不要留下半个坏世界。

const linkTo = (l) => String(l && (l.to !== undefined ? l.to : l[0]))

// 寻址：id 精确 → 标签原文精确 → 都没有就说清楚。
// 多个同名标签不许替调用方挑（挑错一次就是改错一条知识）。
export function resolveEntityId(world, v) {
  const s = String(v === undefined || v === null ? '' : v).trim()
  if (!s) return { ok: false, error: 'empty', message: '要一个实体 id 或标签' }
  const e = world.get(s)
  if (e && !e.removed) return { ok: true, id: String(e.id), by: 'id' }
  const hits = world.all().filter((x) => (x.tags || []).some((t) => String(t) === s))
  if (hits.length === 1) return { ok: true, id: String(hits[0].id), by: 'tag' }
  if (hits.length > 1) {
    return {
      ok: false, error: 'ambiguous',
      message: `标签「${s}」命中 ${hits.length} 条，请用 id 指定`,
      candidates: hits.slice(0, 5).map((x) => ({ id: String(x.id), tags: (x.tags || []).slice(0, 4) })),
    }
  }
  return { ok: false, error: 'not-found', message: '找不到：' + s }
}

// 谁在指向它。删之前必须知道这个。
export function referrersOf(world, id) {
  const out = []
  for (const e of world.all()) {
    if (String(e.id) === String(id)) continue
    if ((e.links || []).some((l) => linkTo(l) === String(id))) out.push(String(e.id))
  }
  return out.sort()
}

// 改一批字段。patch 的合法性由 world.update 判（只读字段、未知字段、四条规则都在那里）。
export function editEntity(world, spec = {}) {
  const r = resolveEntityId(world, spec.id)
  if (!r.ok) return { ok: false, ...r }
  const patch = spec.patch && typeof spec.patch === 'object' ? spec.patch : {}
  const keys = Object.keys(patch)
  if (!keys.length) return { ok: false, error: 'empty-patch', message: 'patch 是空的，没有要改的字段', id: r.id }
    // 维护模式要能穿透到 world.mjs 的免疫闸：世界内容低于历史最高下限时，只有显式 维护 才放行
    const u = world.update(r.id, patch, { 维护: spec.维护 === true })
  if (!u.success) {
    return {
      ok: false, id: r.id, error: u.error_code, message: u.message,
      violated: u.violated_constraints || [], suggested_fix: u.suggested_fix || null,
    }
  }
  return {
    ok: true, id: r.id, by: r.by, 改了: keys,
    version: world.worldVersion(), checksum: world.checksum(),
  }
}

// 删一条（墓碑）。被引用时默认拒；force 才连带清引用。
export function removeEntity(world, spec = {}) {
  const r = resolveEntityId(world, spec.id)
  if (!r.ok) return { ok: false, ...r }
  const refs = referrersOf(world, r.id)
  if (refs.length > 0 && spec.force !== true) {
    return {
      ok: false, id: r.id, error: 'referenced',
      message: `${refs.length} 条实体指向它；先 wire_link 改关系，或 force:true 连带清掉`,
      被引用: refs,
    }
  }
  // 先清引用、再删。任一步失败就整体停 —— 不留「引用清了一半、本体还在」的中间态。
  const cleared = []
  for (const from of refs) {
    const e = world.get(from)
    const next = (e.links || []).filter((l) => linkTo(l) !== r.id)
    const u = world.update(from, { links: next })
    if (!u.success) {
      return {
        ok: false, id: r.id, error: 'unlink-failed', from,
        message: `${from} 的引用清不掉：${u.message}`,
        violated: u.violated_constraints || [],
      }
    }
    cleared.push(from)
  }
    const d = world.remove(r.id, { 维护: spec.维护 === true })
  if (!d.success) return { ok: false, id: r.id, error: d.error_code, message: d.message }
  return {
    ok: true, id: r.id, by: r.by, 墓碑: true, 清掉引用: cleared,
    version: world.worldVersion(), checksum: world.checksum(),
  }
}
