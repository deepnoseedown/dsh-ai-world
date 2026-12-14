// wire_lens —— 把已经算出来的十二维投影摊开给人看。
//
// 为什么现在才加：lenses.mjs 早就在算（承接/辐射/互指/龄/动/密度/孤立/完备/跨块/体量/多样/稳定），
// 但没有任何工具能读到它 ⟹ 数据在内存里算了没人问得着。三个冷启动体验官同时撞到的洞
// （「只回孤立:45 不给名单」「没有任何工具能按维度排序」）就是它。
//
// 只读：不写世界、不改页面。

export function registerWireLens(ctx, deps) {
  const { wireWorldDir, wireModuleUrl, placeWorldFor } = deps
  return ctx.tools.register({
    name: 'wire_lens',
    description:
      '十二维体检分：wsort entities by a computed lens (承前/辐射/互指/龄/动/密度/孤立/完备/跨块/体量/多样/稳定). '
      + 'Returns id + first tag + the chosen lens value, sorted. Answers "which entities should I look at first" '
      + 'with names, not just a count. Read-only.',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: '世界存档目录，默认 知识大陆' },
        lens: { type: 'string', description: '按哪一维排序，默认 孤立；可填 承接/辐射/互指/龄/动/密度/孤立/完备/跨块/体量/多样/稳定' },
        order: { type: 'string', enum: ['desc', 'asc'], description: 'desc=值大的在前（默认）｜asc=小的在前' },
        limit: { type: 'number', description: '返回几条，默认 20' },
        full: { type: 'boolean', description: 'true = 每条带上全部十二维，不只一维' },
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
      const want = String(a.lens || '孤立').trim()
      const idx = names.indexOf(want)
      if (idx < 0) {
        return { ok: false, error: '没有这一维：' + want, 可用维度: names.slice() }
      }
      const order = a.order === 'asc' ? 'asc' : 'desc'
      const limit = Math.max(1, Math.min(500, Math.trunc(Number(a.limit) || 20)))

      // 【2026-12-14 lead8 修】知识种/种Of 原来声明在下面的 for 体内，但后面算 inDeg 的循环在体外用它们
      //   ⟹ ReferenceError: 知识种 is not defined，整个 wire_lens 工具直接不可用（今天实测才发现）。
      //   提到最外层，两处共用一份。
      const 知识种 = new Set(['ref', 'derives', 'constrains', 'overturn'])
      const 种Of = (l) => String((l && l.kind) ?? (l && l[1]) ?? '')
      const rows = []
      for (const e of list) {
        let vec = null
        try {
          vec = mods.lenses.lensVector(e, mods.lenses.graphContext(world))
        } catch (error) {
          vec = null
        }
        if (!Array.isArray(vec)) continue
        // 度数：并列时的次序依据。实测「孤立」维 44 条全是 1.0 —— 只按该维排，
        //   出来的名单是随机的，等于没排。并列时用度数（出+入）当第二键才有信息量。
        // 【2026-12-13 lead7】第二键也必须只数知识边：承接/辐射/孤立 三维已改成知识口径，
        //   并列键若还把 contains/归格/赞 算进来，就会把「19 条归格」的场实体顶到孤立榜前面——
        //   等于口径改了一半（半翻）。知识边种类与 wire/lenses.mjs 的 KNOW_KINDS 保持一致。
        const outDeg = (e.links || []).filter((l) => 知识种.has(种Of(l))).length
        const row = {
          id: e.id,
          标签: (Array.isArray(e.tags) && e.tags[0]) || '',
          值: vec[idx],
          _out: outDeg,
        }
        if (a.full === true) row.十二维 = names.map((n, k) => n + '=' + vec[k])
        rows.push(row)
      }
      if (!rows.length) return { ok: false, error: 'lensVector 对全部实体都返回空 —— 十二维此刻不可用' }

      // 入链也算进度数（此前只看 e.links 长度＝出链，会把纯汇点算成 0）；同样只数知识边。
      const inDeg = new Map()
      for (const e of list) {
        for (const l of e.links || []) {
          if (!知识种.has(种Of(l))) continue
          const to = l && l.to
          if (to != null) inDeg.set(String(to), (inDeg.get(String(to)) || 0) + 1)
        }
      }
      for (const r of rows) r._deg = r._out + (inDeg.get(String(r.id)) || 0)

      rows.sort((x, y) => {
        const d = Number(x.值) - Number(y.值)
        return (order === 'asc' ? d : -d)
          || (order === 'asc' ? y._deg - x._deg : x._deg - y._deg)
          || String(x.id).localeCompare(String(y.id))
      })

      // 并列有多严重：第一名那个值被多少条共享。并列数超过返回条数一半时，明说。
      const topVal = rows[0] && rows[0].值
      const topTies = rows.filter((r) => Number(r.值) === Number(topVal)).length
      const listed = rows.slice(0, limit)
      const forOut = listed.map((r) => ({ id: r.id, 标签: r.标签, 值: r.值, 度: r._deg, ...(r.十二维 ? { 十二维: r.十二维 } : {}) }))

      return {
        ok: true, dir, 实体数: list.length, 维度: want, 顺序: order,
        可用维度: names.slice(), 共: rows.length,
        并列: topTies,
        榜: forOut,
        ...(topTies > listed.length
          ? { 提示: `该维第一名有 ${topTies} 条并列（共 ${rows.length}），已用度数做次序；要按关系找 hub 请直接用 wire_degree` }
          : {}),
      }
    },
  })
}
