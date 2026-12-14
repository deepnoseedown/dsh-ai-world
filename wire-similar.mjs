// wire_similar —— 给孤立实体找「可连的对象」，并说明依据。
//
// 为什么需要它：110 个实体只有 48 条链、45 个孤立；而十二维里承接/辐射/互指全靠链算 ⟹
// 关系维全为 0，「按关系找知识」这件事在链长出来之前无从谈起（实测见蓝图第九节修正）。
//
// 做法：在**当前可用的**那几维上算欧氏距离，找最近的 k 个，回 id + 标签 + 距离 + 用了哪几维。
// 不用壳网 near_neighbor：十二维还没写进 twelve_elephant，那边现在的距离没有依据。
//
// 只读：不建链、不写世界。

export function registerWireSimilar(ctx, deps) {
  const { wireWorldDir, wireModuleUrl, placeWorldFor } = deps
  return ctx.tools.register({
    name: 'wire_similar',
    description:
      'Find candidate link targets for isolated entities: nearest neighbours in the computed lens space. '
      + 'Returns id + first tag + distance + which dimensions were actually usable. '
      + 'Read-only — it proposes pairs, it does not create links. '
      + 'Use it before wire_link when you need a reason to connect two entities.',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: '世界存档目录，默认 知识大陆' },
        id: { type: 'string', description: '只给这一个实体找候选；不给则只看孤立实体' },
        plan: { type: 'number', description: '返回几对（默认 15）' },
        onlyIsolated: { type: 'boolean', description: '只从零度实体里选（默认 true）' },
      },
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args) {
      const a = args || {}
      let dir = String(a.dir || '').trim()
      if (!dir) dir = wireWorldDir(ctx)
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }
      let mods = null
      try {
        mods = {
          world: await import(wireModuleUrl('world.mjs')),
          checkers: await import(wireModuleUrl('checkers.mjs')),
          extract: await import(wireModuleUrl('extract.mjs')),
          lenses: await import(wireModuleUrl('lenses.mjs')),
        }
      } catch (error) {
        return { ok: false, error: 'wire modules failed to load: ' + ((error && error.message) || error) }
      }
      const world = placeWorldFor(dir, mods)
      const list = (world.list() || []).filter((e) => e && !e.removed)
      if (!list.length) return { ok: false, dir, error: '这个世界还是空的：先 wire_place' }

      const names = mods.lenses.LENS_NAMES
      const ctxGraph = mods.lenses.graphContext(world)
      const inDeg = new Map()
      for (const e of list) for (const l of e.links || []) {
        const to = l && l.to
        if (to != null) inDeg.set(String(to), (inDeg.get(String(to)) || 0) + 1)
      }
      const degOf = (e) => (e.links || []).length + (inDeg.get(String(e.id)) || 0)

      // 只保留**真的有区分度**的维度：全表同值的维度不参与距离，否则它只是噪声。
      const vecs = new Map()
      for (const e of list) {
        const v = mods.lenses.lensVector(e, ctxGraph)
        if (Array.isArray(v)) vecs.set(String(e.id), v)
      }
      if (!vecs.size) return { ok: false, error: 'lensVector 全空 —— 十二维此刻不可用' }
      const usable = []
      for (let k = 0; k < names.length; k++) {
        const vals = [...vecs.values()].map((v) => Number(v[k]))
        const lo = Math.min(...vals), hi = Math.max(...vals)
        if (Number.isFinite(lo) && Number.isFinite(hi) && hi - lo > 1e-9) usable.push(k)
      }

      const wantId = a.id ? String(a.id) : null
      const onlyIsolated = a.onlyIsolated !== false
      // 固定区（坞/功能条目/碑/待办）不进相似池：它们同构是设计，不是重复，合并它们没有意义
      const 是固定区 = (e) => (e.tags || []).map(String).includes('区·固定')
      const pool = list.filter((e) => vecs.has(String(e.id)) && !是固定区(e))
      const sources = wantId
        ? pool.filter((e) => String(e.id) === wantId)
        : pool.filter((e) => (onlyIsolated ? degOf(e) === 0 : true))
      if (!sources.length) return { ok: false, error: wantId ? '没有这个实体：' + wantId : '没有零度实体' }

      const dist = (x, y) => {
        let s = 0
        for (const k of usable) { const d = Number(x[k]) - Number(y[k]); s += d * d }
        return Math.sqrt(s)
      }
      const plan = Math.max(1, Math.min(200, Math.trunc(Number(a.plan) || 15)))
      // 【为什么主依据不是十二维】实测：45 个零度实体里很多实体的十二维向量**完全相同**，
      //   最近邻距离是 0.0000 —— 用这个建链，等于把长得一样的两个东西强行连起来。
      //   宿主能读 tags（只有吾语读不到字符串），所以先用标签重合当主依据，十二维只作平局时的次序。
      // 【泛词不算相似】2026-12-11 实测：5 对候选里 3 对是「判据 × 判据」「边界 × 边界」——
      //   它们标签重合 1、距离 0，看着像一对，其实只是共用了一个分类词。
      //   泛词表是"任何实体都可能带"的词；它们不进 token，也不构成"相似"的依据。
      const 泛词 = new Set([
        '判据', '边界', '界', '补', '规则', '未经复核', 'ai', '攻略', '功能', '坞', '子功能',
        '助手', '待办', '状态', '笔记', '其他', '提示', '说明', '原则', '公理', '策略',
        // 第二批：系统标签与设施共用词（实测把「两个坞」「两个 links 模块」判成相似）
        '区', '固定', '工具', 'wire', 'sf', '模块', '已结算', '验', '晶', '结算', '判断', '子',
      ])
      const tokensOf = (e) => {
        const out = new Set()
        for (const t of e.tags || []) {
          for (const w of String(t).toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
            // 纯数字不算词：`验:2/mask/19/0` 这类记账标签会把两件无关的东西凑成"相似"
            if (w && !泛词.has(w) && !/^\d+$/.test(w)) out.add(w)
          }
        }
        return out
      }
      const toks = new Map()
      for (const e of pool) toks.set(String(e.id), tokensOf(e))
      const jaccard = (a1, b1) => {
        if (!a1.size || !b1.size) return 0
        let inter = 0
        for (const w of a1) if (b1.has(w)) inter += 1
        return inter / (a1.size + b1.size - inter)
      }
      const sharedOf = (a1, b1) => [...a1].filter((w) => b1.has(w)).slice(0, 6)
      const pairs = []
      for (const src of sources) {
        const sv = vecs.get(String(src.id))
        const st = toks.get(String(src.id))
        const cands = []
        for (const other of pool) {
          if (String(other.id) === String(src.id)) continue
          const ot = toks.get(String(other.id))
          const j = jaccard(st, ot)
          if (j <= 0) continue
          const d = dist(sv, vecs.get(String(other.id)))
          cands.push({ other, j, d })
        }
        cands.sort((x, y) => (y.j - x.j) || (x.d - y.d))
        const best = cands[0]
        if (best) pairs.push({
          from: src.id, from标签: (src.tags && src.tags[0]) || '',
          to: best.other.id, to标签: (best.other.tags && best.other.tags[0]) || '',
          标签重合: Number(best.j.toFixed(3)),
          共享: sharedOf(st, toks.get(String(best.other.id))),
          距: Number(best.d.toFixed(4)),
        })
      }
      pairs.sort((x, y) => (y.标签重合 - x.标签重合) || (x.距 - y.距))
      // 【去重与过滤】实测两个毛病：
      //   ① 同一对会正反各列一次（A→B 和 B→A 都进榜），看着像两条证据，其实是一条；
      //   ② 已经连过的对还在推荐 —— 推荐一个已有关系等于浪费调用。
      const linked = new Set()
      for (const e of list) {
        for (const l of e.links || []) {
          const to = l && l.to
          if (to != null) {
            const a1 = String(e.id), b1 = String(to)
            linked.add(a1 < b1 ? a1 + '|' + b1 : b1 + '|' + a1)
          }
        }
      }
      const seen = new Set()
      const filtered = []
      let 已有关系 = 0
      for (const p of pairs) {
        const a1 = String(p.from), b1 = String(p.to)
        const key = a1 < b1 ? a1 + '|' + b1 : b1 + '|' + a1
        if (linked.has(key)) { 已有关系 += 1; continue }
        if (seen.has(key)) continue
        seen.add(key)
        filtered.push(p)
      }
      return {
        ok: true, dir, 实体数: list.length,
        可用维度: usable.map((k) => names[k]),
        未参与维度: names.filter((n, k) => !usable.includes(k)),
        源: sources.length, 已有关系跳过: 已有关系, 候选对: filtered.slice(0, plan),
      依据: '主=标签重合(Jaccard，已排除泛词：判据/边界/规则/AI/攻略…)，次=十二维距离；两者都为 0 的对不列出',
        提示: '十二维当前分辨率不足（多数实体向量相同、距离为 0），所以它只做平局次序；链建起来后应重算',
      }
    },
  })
}
