// 子功能：编年史检索（sf_chronicle）—— 按关键词查出「某能力什么时候出现的」。
//
// 为什么要有（原意见 E737934）：
//   编年史是一条实体上的 149 条 `纪·日期·内容` 标签。wire find 能按词命中，但它：
//     · 不排序（世界按写入顺序给，不是按日期）；
//     · 不聚合（问「这一天世界发生了什么」得自己过滤）；
//     · 不区分「规格/规矩」标签与真正的纪（头两条是指引，不是纪）。
//   2026-12-16 实测：chronicle-world 共 149 条标签，其中 `纪·` 开头的 145 条，日期从 2026-12-07 到 2026-12-16。
//
// 四种问法（都只读）：
//   ① 关键词 → 命中的纪，按日期升序（某能力什么时候出现）
//   ② 日期 → 这一天的全部纪（哪天世界变成了什么样）
//   ③ 无参 → 按日期聚合计数（哪些天长得最快）
//   ④ 能力清单 → 用 能力 正则粗筛「第一次出现」的那一条
//
// 契约：只读。不改世界、不写文件。
export const needs = ['moduleUrl', 'defaultDir', 'worldFor']

const 纪 = /^纪[·:：]\s*(\d{4}-\d{2}-\d{2})\s*[·:：]\s*(.+)$/

export function createFeature(host) {
  return {
    name: 'chronicle',
    version: 1,
    tools: [{
      name: 'sf_chronicle',
      description: '编年史检索（只读）：把 chronicle-world 上 145 条 `纪·日期·内容` 摊平，支持四种问法——①给 关键词 回命中的纪（按日期升序，答「某能力什么时候出现」）②给 日期 回那一天的全部纪 ③无参回按日期聚合的计数（哪几天长得最快）④给 能力 回粗筛出的首次出现。用途：编年史无法检索——wire find 能命中但不排序、不聚合、分不出「写纪规格」与真正的纪。',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '世界目录，默认工作区' },
          关键词: { type: 'string', description: '按词查：命中的纪按日期升序回' },
          日期: { type: 'string', description: '按日查：如 2026-12-12，回那一天全部纪' },
          能力: { type: 'string', description: '粗筛某项能力首次出现（正则片段，如 快排|递归|嵌套循环）' },
          limit: { type: 'number', description: '最多回几条，默认 20' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const dir = String(a.dir || '').trim() || host.defaultDir()
        if (!dir) return { ok: false, error: '没有世界目录（传 dir）' }
        const lim = Math.max(1, Math.min(200, Math.trunc(Number(a.limit)) || 20))
        let world
        try {
          world = host.worldFor(dir, { world: await import(host.moduleUrl('world.mjs')) })
        } catch (error) {
          return { ok: false, error: '打不开世界：' + ((error && error.message) || String(error)) }
        }
        const 全 = (world.list() || []).filter((e) => e && !e.removed)
        const ch = 全.find((e) => String(e.id) === 'chronicle-world')
        if (!ch) return { ok: false, error: '找不到 chronicle-world（世界的编年史实体）' }
        const tags = (ch.tags || []).map(String)

        // 摊平：只要形如 纪·YYYY-MM-DD·正文 的
        const 条 = []
        let 无关标签 = 0
        for (const t of tags) {
          const m = 纪.exec(t)
          if (m) 条.push({ 日期: m[1], 内容: m[2] })
          else 无关标签 += 1
        }
        条.sort((x, y) => x.日期.localeCompare(y.日期))

        // ③ 无参：按日期聚合
        if (!a['关键词'] && !a['日期'] && !a['能力']) {
          const 组 = new Map()
          for (const x of 条) 组.set(x.日期, (组.get(x.日期) || 0) + 1)
          const 按日 = [...组.entries()].sort((x, y) => x[0].localeCompare(y[0]))
          return {
            ok: true, dir,
            纪总数: 条.length,
            非纪标签: 无关标签,
            起: 条.length ? 条[0].日期 : null,
            止: 条.length ? 条[条.length - 1].日期 : null,
            按日期: 按日.map(([d, n]) => ({ 日期: d, 条数: n })),
            最多的一天: 按日.slice().sort((x, y) => y[1] - x[1]).slice(0, 3).map(([d, n]) => d + '(' + n + ')'),
            提示: '要查某个能力什么时候出现，传 关键词:"快排"；要某一天全貌，传 日期:"2026-12-12"。',
            口径: '只读。只认 纪·YYYY-MM-DD·正文 形式；头部的 写纪规格/写纪规矩 是规矩不算纪，计进 非纪标签。',
          }
        }

        // ① 关键词
        if (a['关键词']) {
          const kw = String(a['关键词'])
          const 中 = 条.filter((x) => x.内容.includes(kw))
          return {
            ok: true, dir, 关键词: kw, 命中: 中.length,
            首次出现: 中.length ? 中[0] : null,
            最近一次: 中.length ? 中[中.length - 1] : null,
            按日期升序: 中.slice(0, lim),
            ...(中.length > lim ? { 截断: '共 ' + 中.length + ' 条，只列前 ' + lim } : {}),
            口径: '只读。按字面包含匹配（不改词、不同义），日期升序。',
          }
        }

        // ② 日期
        if (a['日期']) {
          const d = String(a['日期']).trim()
          const 中 = 条.filter((x) => x.日期 === d)
          return {
            ok: true, dir, 日期: d, 条数: 中.length,
            纪: 中.slice(0, lim).map((x) => x.内容),
            ...(中.length ? {} : { 提示: '这一天没有纪。附近有纪的日期：' + [...new Set(条.map((x) => x.日期))].slice(-5).join(' / ') }),
            口径: '只读。日期须写成 YYYY-MM-DD，精确匹配。',
          }
        }

        // ④ 能力粗筛
        const 片 = String(a['能力'])
        let re = null
        try { re = new RegExp(片, 'i') } catch (error) { re = null }
        if (!re) return { ok: false, error: '能力 不是合法正则：' + 片 }
        const 中 = 条.filter((x) => re.test(x.内容))
        return {
          ok: true, dir, 能力: 片, 命中: 中.length,
          首次出现: 中.length ? 中[0] : null,
          全部: 中.slice(0, lim),
          口径: '只读。正则粗筛；首次出现＝按日期升序的第一条，不代表那是「实现」而非「设想」，要人读那句。',
        }
      },
    }],
  }
}

export default createFeature
