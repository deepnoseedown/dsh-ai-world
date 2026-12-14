// L6 闭环的「读」这一端（07 §四 L73–76 / 四·补三「两个世界」的读侧）
//
// 问题：wire_query 以前只回**文本侧**的数字 —— 它现场重抽目录，完全不读宿主世界。
//   于是 AI 用 wire_place 摆完、wire_link 连完，再 query 一次，看到的还是改造前的自己。
//   写侧修过（路由复用同一个世界），读侧没修 —— 闭环只闭了一半。
//
// 这里不替换文本侧，而是**两栏并列**：
//   文本侧 = 抽取出什么（街区名、结构、能摆什么）
//   世界侧 = 现在是什么（版本、链、墓碑、塔、块、锚）
//   对账   = 两边差在哪。差数本身就是信息：世界链 > 文本链，说明有 AI 写进去的关系。
//
// 【为什么不直接用世界算街区】街区名不存在于契约里（15 字段没有它），
//   位置只是 bbox。丢掉名字去聚簇，等于给 AI 一堆"街区 A/B/C"——比没有更糟。
//   所以名字仍由文本侧提供，世界侧只出"事实"。

const linkCount = (e) => (e.links || []).length

// 【地台不是知识】为了让"哪一格有东西、哪一格是洞"肉眼可见，每个占用的格子底下铺一块地台。
// 它是**渲染用的地面**，不是实体：不计入实体数、不计入链、不算塔、不算孤立，
// 也不参与坐标矩阵（它没有标签）。
// 判据只有一条：type === 'plate'。别的任何东西都别想借这个口子溜进"不算数"。
export const isPlate = (e) => String((e && e.type) || '') === 'plate'

export function textSide(entities) {
  const rows = Array.isArray(entities) ? entities : []
  let links = 0
  for (const e of rows) links += linkCount(e)
  return { 实体: rows.length, 链: links }
}

// 世界侧事实：只出结论，不出实体清单（1060 个 id 会撑爆上下文）
export function worldDigest(world) {
  // 地台不进任何计数（见 isPlate 的注释）
  const all = world.all().filter((e) => !isPlate(e))
  let links = 0
  let towers = 0
  // 孤立 = 没有任何入边也没有任何出边。这是"世界基本盘"最该先看见的一个数：
  //   一个全是孤立点的世界，摆得再整齐也只是一排柜子，不是网。
  const linked = new Set()
  for (const e of all) {
    links += linkCount(e)
    // 塔 = 被依赖到长高的那些（h≥5 是高度公式里"入度≥1"的档位）
    if (Number((e.bbox || [])[4]) >= 5) towers += 1
    for (const l of (e.links || [])) {
      linked.add(String(e.id))
      linked.add(String(l && (l.to !== undefined ? l.to : l[0])))
    }
  }
  const isolated = all.filter((e) => !linked.has(String(e.id))).length
  // 【2026-12-13 lead7】这里原来只有一个「孤立」（无任何边），而 wire_lens 的「孤立」是
  //   「无任何知识边」——两个数名字一样、口径不同，读的人必然把它们当同一个。
  //   不改老字段（对账在用），并列一个 孤立_知识，再把口径写进回执。
  const 知识种 = new Set(['ref', 'derives', 'constrains', 'overturn'])
  const 知识连 = new Set()
  for (const e of all) {
    for (const l of (e.links || [])) {
      const k = String((l && l.kind) ?? (l && l[1]) ?? '')
      if (!知识种.has(k)) continue
      知识连.add(String(e.id))
      知识连.add(String(l && (l.to !== undefined ? l.to : l[0])))
    }
  }
  const 孤立_知识 = all.filter((e) => !知识连.has(String(e.id))).length
  // 【墓碑要问世界，不能只数日志】压缩会把 remove 条目折进基底，数日志会数成 0，
  //   而世界其实还有一堆死 id。世界自己知道（base.removed + 未压缩的墓碑实体）。
  let removed = 0
  if (typeof world.tombstones === 'function') removed = world.tombstones()
  else for (const d of world.deltas()) if (d.act === 'remove') removed += 1
  let chunks = 0
  try { chunks = Object.keys(world.chunks()).length } catch (error) { chunks = 0 }
  let anchors = 0
  try { anchors = typeof world.anchors === 'function' ? world.anchors().length : 0 } catch (error) { anchors = 0 }
  return {
    版本: world.worldVersion(),
    checksum: world.checksum(),
    实体: all.length,
    链: links,
    墓碑: removed,
    塔: towers,
    孤立: isolated,
    孤立_知识: 孤立_知识,
    孤立口径: '孤立=无任何边；孤立_知识=无任何知识边(ref/derives/constrains/overturn)。wire_lens 的「孤立」用后者，两者不可混读。',
    chunk: chunks,
    锚: anchors,
    base: typeof world.base === 'function' && world.base() ? world.base().seq : null,
  }
}

// 对账：两边差在哪，差数是什么意思。
// 差 = 世界 − 文本。链差 > 0 ⟹ 有 AI 写进去的关系（文本里不存在）；
// 实体差 > 0 ⟹ 世界里有文本抽不出来的实体（例如 AI 直接 add 的）。
export function reconcile(entities, digest) {
  const t = textSide(entities)
  const 实体差 = digest.实体 - t.实体
  const 链差 = digest.链 - t.链
  const 说明 = []
  if (链差 > 0) 说明.push(`世界上有 ${链差} 条文本里没有的链（AI 用 wire_link 写进去的）`)
  if (链差 < 0) 说明.push(`文本里有 ${-链差} 条链没进世界（可能是悬空引用被拒）`)
  if (实体差 > 0) 说明.push(`世界上多 ${实体差} 个实体（文本抽不出来：AI 直接 add 的）`)
  if (实体差 < 0) 说明.push(`世界上少 ${-实体差} 个实体（被删成墓碑或没入册）`)
  return { 文本实体: t.实体, 世界实体: digest.实体, 实体差, 文本链: t.链, 世界链: digest.链, 链差, 说明 }
}
