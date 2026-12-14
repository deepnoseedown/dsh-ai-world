// 十二维投影：把每个实体投影成 12 个 [0,1] 的分量。
//
// 【为什么是投影而不是分类】一个实体不"属于某一维"，而是"这几个方向各能看见多少"。
//   所以输出是 12 个分量，而不是一个标签。下游怎么用这 12 个数（命名、排序、检索）
//   完全由用户的数据决定 —— 插件只保证它们可复现。
//
// 【为什么不写维度名】维度名属于用户的知识体系，插件里一个字都不该出现。
//   这里只定义 12 个**投影方向**（对世界可观测量的纯函数），名字由用户数据给。
//
// 【为什么用可观测量】这些量世界都有、都确定性：出入度、互指、龄、修改次数、
//   邻居密度、跨块、完备度。算不出的方向一律不假装 —— 它们不出现在这张表里。
//
// 12 个方向（中性命名，不含任何体系词）：
//   0 承接 被依赖程度        1 辐射 指向别处
//   2 互指 双向边（互相指）   3 龄   多久没动
//   4 动   改过多少次        5 密度 邻居并集占上限
//   6 孤立 没有任何邻居       7 完备 三要素是否齐
//   8 跨块 几何跨 chunk       9 体量 体积归一
//  10 多样 关系种类数        11 稳定 动的反面

import { chunksOfBbox } from './chunk.mjs'

const MAX_NEIGHBORS = 8          // 邻居上限：由宿主记忆图的结构决定，不是随便取的
const HALF = 512                 // 与年龄同一个半衰期口径
// 【2026-12-13 lead7】知识边 vs 结构边。孤立只该看知识边：
//   结构边（contains 归格 待办 赞 succeeds）说的是「谁装着谁/谁赞过谁」，不是「谁引用谁」。
//   实测反例：格长-5-8 入边 19 条全是 归格、零知识边，却被算成高入度；section 有 18 条出向 ref 就被判「不孤立」，
//   而它一条入边都没有——「没被任何人引用」这件事在旧口径里表达不出来。
const KNOW_KINDS = new Set(['ref', 'derives', 'constrains', 'overturn'])
const kindOf = (l) => String((l && l.kind) ?? (l && l[1]) ?? '')
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x)
const sat = (n) => clamp01(Number(n) / (Number(n) + 1))   // n/(n+1)：无上限、单调、落 [0,1)

export const LENS_NAMES = ['承接', '辐射', '互指', '龄', '动', '密度', '孤立', '完备', '跨块', '体量', '多样', '稳定']
export const LENS_COUNT = LENS_NAMES.length

const linkTo = (l) => String(l && (l.to !== undefined ? l.to : l[0]))

// 图上下文：一次算好，避免每个实体重复扫全表
export function graphContext(world) {
  const all = world.all()
  const indeg = new Map()
  const out = new Map()
  const inKnow = new Map()   // 目标 id → Set(知识边的来源 id)
  for (const e of all) {
    const id = String(e.id)
    const outs = (e.links || []).map(linkTo)
    out.set(id, outs)
    for (const to of outs) indeg.set(to, (indeg.get(to) || 0) + 1)
    for (const l of e.links || []) {
      if (!KNOW_KINDS.has(kindOf(l))) continue
      const to = linkTo(l)
      if (!inKnow.has(to)) inKnow.set(to, new Set())
      inKnow.get(to).add(id)
    }
  }
  return { all, indeg, out, inKnow, now: world.worldVersion() }
}

// 单个实体的 12 维向量。纯函数：同样的世界 + 同样的实体 = 同样的 12 个数。
export function lensVector(e, ctx) {
  const id = String(e.id)
  const outs = (ctx.out && ctx.out.get(id)) || (e.links || []).map(linkTo)
  const ins = []
  for (const [from, list] of ctx.out || []) if (list.includes(id)) ins.push(from)
  const indeg = ins.length
  const outdeg = outs.length
  // 互指：我指向它、它也指向我
  let mutual = 0
  for (const to of outs) {
    const back = (ctx.out && ctx.out.get(String(to))) || []
    if (back.includes(id)) mutual += 1
  }
  const neighbors = new Set([...outs, ...ins])
  // 知识邻居：出向按 kind 筛，入向来自 ctx.inKnow（无 kind 就退化成空，不冒充有边）
  const 知识出 = new Set()
  for (const l of (e.links || [])) if (KNOW_KINDS.has(kindOf(l))) 知识出.add(linkTo(l))
  const 知识入 = (ctx.inKnow && ctx.inKnow.get(id)) || new Set()
  const 知识邻 = new Set([...知识出, ...知识入])
  const age = Math.max(0, Number(ctx.now || 0) - Number((ctx.touchedAt && ctx.touchedAt(id)) || ctx.now || 0))
  const edits = Math.max(0, Number(e.version || 1) - 1)
  let span = 1
  try { span = chunksOfBbox(e.bbox || [0, 0, 0, 1, 1, 1]).length } catch (error) { span = 1 }
  const b = e.bbox || []
  const vol = Math.max(0, Number(b[3]) || 0) * Math.max(0, Number(b[4]) || 0) * Math.max(0, Number(b[5]) || 0)
  const kinds = new Set((e.links || []).map((l) => String((l && l.kind) ?? (l && l[1]) ?? '')))
  if (kinds.has('')) kinds.delete('')
  // 【2026-12-14 lead8】完备维主值仍是三要素齐/3（122 条并列 0.667），加 ≤0.04 标签厚度细项破并列。
  const complete = Math.min(1,
    ((Array.isArray(e.tags) && e.tags.length ? 1 : 0)
      + ((e.links || []).length ? 1 : 0)
      + (Array.isArray(b) && b.length === 6 ? 1 : 0)) / 3
    + 0.04 * Math.min(1, ((Array.isArray(e.tags) && e.tags.length) || 0) / 12))
  const 动 = clamp01(1 - Math.exp(-edits / 8))
  return [
    // 【2026-12-13 lead7】承接/辐射同样只数知识边：结构边（归格·contains·赞·待办）是摆放噪声，
    //   算进来就会出现「格长-5-8 入边 19 条全是归格、承接 0.95 排全榜第 4」这种假 hub。
    sat(知识入.size),                                              // 0 承接
    sat(知识出.size),                                              // 1 辐射
    outdeg ? clamp01(mutual / outdeg) : 0,                        // 2 互指
    clamp01(1 - Math.exp(-age / HALF)),                           // 3 龄
    动,                                                           // 4 动
    clamp01(neighbors.size / MAX_NEIGHBORS),                      // 5 密度
    // 6 孤立（只数知识边，结构边不算接上）。有知识边按 1/(1+n) 分档。
    //   【2026-12-14 lead8】零知识边原来一律给 1（1062/1387 并列 1.0）⟹ 改按结构邻居数 1/(1+0.05n) 轻分档。
    // v3【2026-12-14 lead8】仍 902/1388 并列 1.0 ⟹ 再叠标签厚度与改动次数，权重 ≤0.05，只破并列不改排序语义。
    (知识邻.size === 0
      ? clamp01(1 / (1 + 0.05 * neighbors.size + 0.01 * ((Array.isArray(e.tags) && e.tags.length) || 0) + 0.0005 * Math.max(0, Number(e.version || 1) - 1)))
      : clamp01(1 / (1 + 知识邻.size))),
    clamp01(complete),                                            // 7 完备
    span > 1 ? 1 : 0,                                             // 8 跨块
    clamp01(Math.log1p(vol) / Math.log1p(6 * 24 * 6)),            // 9 体量（上限 = 方塔最大）
    sat(kinds.size),                                              // 10 多样
    clamp01(1 - 动),                                              // 11 稳定
  ]
}

export function lensOf(world, id) {
  const ctx = graphContext(world)
  ctx.touchedAt = typeof world.touchedAt === 'function' ? world.touchedAt : null
  const e = world.get(String(id))
  if (!e) return null
  return lensVector(e, ctx)
}

// 批量：一次建图，全部实体
export function lensAll(world) {
  const ctx = graphContext(world)
  ctx.touchedAt = typeof world.touchedAt === 'function' ? world.touchedAt : null
  return world.all().map((e) => ({ id: String(e.id), 向量: lensVector(e, ctx) }))
}
