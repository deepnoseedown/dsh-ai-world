// 「夺回」（07 §十一·补 3 / 交接单 #8）
//
// 07 原话：主体要能说"这条不是我要的"，就必须能看见并退回某个时刻。
//   已有：delta 日志、锚、replayTo(seq) —— 都是**只读**的。
//   缺的：把世界真的改回去。
//
// 【为什么是追加补偿，不是回滚日志】日志不可变（07 §七·补 L156）：删旧条目 = 改历史字节，
//   重放后 checksum 立刻对不上。所以"退回去"只能靠**再写一批相反的 delta** ——
//   这正是建造侧 undo 的口径：一步操作 = 一批可回放的补偿。
//
// 三条边界（写清，免得以后被当 bug 修）：
//   ① 只退字段与存在性，不"复活"墓碑。`remove` 之后按 id 加的入口不存在（add 会 duplicate_id），
//      所以碰到"目标里活着、现在已删"的实体，明说 blocked，不硬做半截。
//   ② 补偿也走 add/update/remove，所以规则照跑；任一条被拒 → 整批回滚（world.edit 保证）。
//   ③ 删一个实体前，先把指向它的 links 从存活实体上摘掉 —— 否则补偿本身造出悬空引用。
//      这正是 removeEntity(force) 的同一条判据。

const FIELDS = ['type', 'bbox', 'tags', 'material', 'anchored', 'links', 'vertices', 'edges', 'faces']
const same = (a, b) => JSON.stringify(a === undefined ? null : a) === JSON.stringify(b === undefined ? null : b)
const linkTo = (l) => String(l && (l.to !== undefined ? l.to : l[0]))

// 只算不改：把"现在"和"seq 那一刻"的差算成一批补偿操作。
export function planRevert(world, seq) {
  const r = world.replayTo(seq)
  if (!r.ok) return r
  const target = new Map(r.entities.map((e) => [String(e.id), e]))
  const cur = new Map(world.all().map((e) => [String(e.id), e]))
  const blocked = []
  const updates = []
  const removes = []

  for (const [id, t] of target) {
    const c = cur.get(id)
    if (!c) {
      // 目标里活着、现在已是墓碑：复活没有入口，明说而不是硬改
      blocked.push({ id, why: '现在是墓碑，复活没有写入口（add 会 duplicate_id）' })
      continue
    }
    const patch = {}
    for (const f of FIELDS) if (!same(c[f], t[f])) patch[f] = t[f]
    if (Object.keys(patch).length) updates.push({ op: 'update', id, patch })
  }
  for (const [id] of cur) if (!target.has(id)) removes.push({ op: 'remove', id })

  // ① 先摘引用：被删的那些，从存活实体的 links 里去掉
  const dying = new Set(removes.map((o) => o.id))
  const stripped = []
  if (dying.size) {
    for (const [id, c] of cur) {
      if (dying.has(id)) continue
      const links = c.links || []
      const next = links.filter((l) => !dying.has(linkTo(l)))
      if (next.length !== links.length) {
        stripped.push({ id, 摘掉: links.length - next.length })
        updates.push({ op: 'update', id, patch: { links: next } })
      }
    }
  }
  // ② 再删；③ 最后还原字段（顺序保证：删之前，引用已经不在别人身上了）
  const ops = [...updates.filter((o) => o.patch && o.patch.links !== undefined && dying.size), ...removes,
    ...updates.filter((o) => !(o.patch && o.patch.links !== undefined && dying.size))]
  return {
    ok: true, seq: r.seq, 目标checksum: r.checksum,
    ops, blocked, 摘掉引用: stripped,
    计划: { 改: updates.length, 删: removes.length },
  }
}

// 真改：整批走 world.edit（全成或全不动）。
export function applyRevert(world, seq) {
  const p = planRevert(world, seq)
  if (!p.ok) return p
  if (!p.ops.length) {
    return { ok: true, seq: p.seq, 计划: p.计划, blocked: p.blocked, applied: 0, note: '已经是那个状态，什么都没写' }
  }
  const r = world.edit(p.ops)
  if (!r.success) return { ok: false, seq: p.seq, error: r.error_code, message: r.message, violated: r.violated_constraints, blocked: p.blocked }
  return {
    ok: true, seq: p.seq, 计划: p.计划, 摘掉引用: p.摘掉引用, blocked: p.blocked,
    applied: r.applied, 版本: world.worldVersion(), checksum: world.checksum(),
  }
}
