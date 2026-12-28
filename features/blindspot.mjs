// 子功能：盲区自诊（sf_blindspot）—— 回答「我看不见什么」，每条必须举证「为什么看不到」。
//
// 判官三条（七元语）：
//   ① 空的举证责任在判定者：判「看不见」须拿得出可算证据；
//   ② 缺分二元：验得到→未（可查未查）｜验不到→盲（确认看不见）；
//   ③ 举证必须照址：给数、给 id、给口径。
// 所以本工具只收「带证据」的候选；举不出证的只进 缺[未]，不计入盲区。
//
// 数据源（全只读、现算，不写死名单）：
//   A 主题词表盲：<dir>/_主题待补.json 里 型=盲 的条目（型=未/无型 → 缺[未]）
//   B 坐标盲：_坐标轴.json × _坐标.json × axes.mjs 的 axesOf/cellKey
//       空格子 = 词表有这一格、世界 0 条（缺这一类）
//       薄格   = 成员 ≤2（有格名没结构；同 insight.mjs:397-406 的盲区信号）
//       无坐标 = 进不了格子（axesOf 空 → cellKey=null → 未归类兜底）
//   C 链盲：孤岛（入0出0）与 死角（入0出>0，取 sf_gaps 口径）
//   D 证据盲：sf_gaps 的空表（某类实体缺必备标签）与判据缺位（有 .wu 无 .cases）
//
// 契约：只读。不改世界、不写文件。
export const needs = ['moduleUrl', 'defaultDir', 'worldFor', 'readAxisVocab', 'readAxisCoords']

const 截 = (s, n) => { const t = String(s == null ? '' : s); return t.length > n ? t.slice(0, n) + '…' : t }
const 前缀 = (id) => {
  const m = /^([^·\-]{1,10})[·\-]/.exec(String(id))
  return m ? m[1] : String(id).slice(0, 6)
}
const 错文 = (error) => String((error && error.message) || error)

export function createFeature(host) {
  return {
    name: 'blindspot',
    version: 1,
    tools: [{
      name: 'sf_blindspot',
      description: '盲区自诊（只读）：从世界现态算「我看不见什么」，每条带「为什么看不到」的可算证据——①主题词表盲（_主题待补.json 型=盲）②坐标空格/薄格/无坐标 ③链上孤岛/死角 ④sf_gaps 空表/判据缺位。举不出证的只记 缺[未]，不硬判盲。输出紧凑 top N + 计数；计数同时报 原始数｜豁免后数 与口径版本，并分列 缺判据｜判据不适用。',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '世界目录，默认工作区' },
          top: { type: 'number', description: '最多列几条候选，默认 8，上限 50（给 只类 时上限 200）' },
          阈值: { type: 'number', description: '空表判定的标签覆盖率阈值（0–1），默认 0.5，传给 sf_gaps' },
          只类: { type: 'array', items: { type: 'string' }, description: '只回这些类的候选（先筛后 top；如 ["空表","判据缺位"]）' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const dir = String(a.dir || '').trim() || host.defaultDir()
        if (!dir) return { ok: false, error: '没有世界目录（传 dir）' }
        const 只类 = (Array.isArray(a['只类']) ? a['只类'] : (a['只类'] ? [a['只类']] : [])).map((s) => String(s || '').trim()).filter(Boolean)
        const topN = Math.max(1, Math.min(只类.length ? 200 : 50, Number.isFinite(Number(a.top)) ? Math.floor(Number(a.top)) : 8))
        const 阈 = Number.isFinite(Number(a['阈值'])) ? Math.max(0, Math.min(1, Number(a['阈值']))) : 0.5
        const fs = await import('node:fs')
        const { join } = await import('node:path')

        let world
        try {
          world = await host.worldFor(dir, { world: await import(host.moduleUrl('world.mjs')) })
        } catch (error) {
          return { ok: false, error: '打不开世界：' + 错文(error) }
        }
        const 全 = (typeof world.all === 'function' ? (world.all() || []) : (world.list() || []))
          .filter((e) => e && !e.removed && String((e && e.type) || '') !== 'plate')
        let 世界版本 = null
        try { 世界版本 = typeof world.worldVersion === 'function' ? world.worldVersion() : null } catch (error) { 世界版本 = null }

        const 缺未 = []
        const 候选 = []

        // ---------- A 主题词表盲：_主题待补.json 里 型=盲 才算盲，其余只记 缺[未]
        let 待补盲 = []
        let 待补未 = []
        let 待补自记 = null
        try {
          const p = join(dir, '_主题待补.json')
          if (fs.existsSync(p)) {
            const j = JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''))
            const 条目 = Array.isArray(j && j.条目) ? j.条目 : []
            for (const r of 条目) {
              const 问 = String((r && r.问) || '').trim()
              if (!问) continue
              if (String((r && r.型) || '') === '盲') 待补盲.push(问)
              else 待补未.push({ 问, 型: String((r && r.型) || '未标') })
            }
            待补自记 = { 累计: Number(j && j.累计) || 0, 已丢: Number(j && j.已丢) || 0, 现存: 条目.length }
          }
        } catch (error) {
          缺未.push({ 类: '主题词表·待补账', 说明: '_主题待补.json 读不了或不是合法 JSON：' + 错文(error) })
        }
        for (const 问 of 待补盲) {
          候选.push({
            类: '主题词表·已证盲', 对象: '问句「' + 截(问, 30) + '」', 数: 1,
            为什么看不到: '主题词表没有能接住这个问句的条目（_主题待补.json 记 型=盲）',
            证据: '_主题待补.json 条目 型=盲（原文引用；谁举的证文件里没带）',
            样例: [截(问, 30)],
          })
        }
        if (待补未.length) {
          const 型分布 = {}
          for (const x of 待补未) 型分布[x.型] = (型分布[x.型] || 0) + 1
          缺未.push({
            类: '主题词表·待补问句', 数: 待补未.length,
            样例: 待补未.slice(0, 3).map((x) => 截(x.问, 30)),
            型分布,
            说明: '型=未/未标：检索落空只证明没查到，未举证为盲 → 只记 缺[未]，不计入盲区',
          })
        }

        // ---------- axes 模块（固定区判定与坐标同源；模块拿不到则坐标类整体记 缺[未]）
        let ax = null
        try { ax = await import(host.moduleUrl('axes.mjs')) } catch (error) { ax = null }

        // ---------- B 坐标盲：空格 / 薄格 / 无坐标
        let 坐标 = null
        if (!ax) {
          缺未.push({ 类: '坐标盲区', 说明: 'axes.mjs 加载失败 → 空格/薄格/无坐标判不了，记 缺[未]' })
        } else {
          try {
            const vocab = typeof host.readAxisVocab === 'function' ? host.readAxisVocab(dir, ax.parseVocabulary) : null
            const coords = typeof host.readAxisCoords === 'function' ? host.readAxisCoords(dir) : null
            if (!vocab || typeof ax.hasVocab !== 'function' || !ax.hasVocab(vocab)) {
              缺未.push({ 类: '坐标盲区', 说明: '读不到 _坐标轴.json 词表（缺失/空/坏）→ 空格、薄格、无坐标判不了，记 缺[未]' })
            } else if (!coords) {
              缺未.push({ 类: '坐标盲区', 说明: '读不到 _坐标.json 逐条坐标（缺失/坏 JSON）→ 无坐标判定记 缺[未]' })
            } else {
              const cellMap = new Map()
              const missPref = new Map()
              const missEx = new Map()
              let fixed = 0
              let half = 0
              for (const e of 全) {
                if (ax.是固定区(e)) { fixed += 1; continue }
                const k = ax.cellKey(ax.axesOf(e, vocab, coords), vocab)
                if (!k) {
                  const p = 前缀(e.id)
                  missPref.set(p, (missPref.get(p) || 0) + 1)
                  if (!missEx.has(p)) missEx.set(p, [])
                  if (missEx.get(p).length < 3) missEx.get(p).push(String(e.id))
                  continue
                }
                if (k.includes('?')) half += 1
                if (!cellMap.has(k)) cellMap.set(k, [])
                cellMap.get(k).push(String(e.id))
              }
              const 全部格 = ax.allCells(vocab)
              const 空格 = 全部格.filter((k) => !cellMap.has(k))
              const 薄 = [...cellMap.entries()].filter(([, ids]) => ids.length <= 2)
                .sort((x, y) => x[1].length - y[1].length || (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0))
              const 无坐标总数 = [...missPref.values()].reduce((s, n) => s + n, 0)
              坐标 = { 格子总数: 全部格.length, 占用格子: cellMap.size, 空格, 薄格数: 薄.length, 薄格: 薄, 半格: half, 固定区: fixed, 无坐标总数, 无坐标分组: [...missPref.entries()].sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1)), 无坐标样例: missEx }

              for (const k of 空格) {
                候选.push({
                  类: '坐标空格', 对象: k, 数: 0,
                  为什么看不到: '词表里有这一格（断×界），但世界 ' + 全.length + ' 条里没有一条坐标落进来 → 缺这一类',
                  证据: '_坐标轴.json 声明了此格；_坐标.json + tags 的 axesOf 无成员',
                  样例: [],
                })
              }
              for (const [k, ids] of 薄) {
                候选.push({
                  类: '坐标薄格', 对象: k, 数: ids.length,
                  为什么看不到: '仅 ' + ids.length + ' 条成员（≤2）：只有格名与名单，读不到该类结构/共识',
                  证据: 'axesOf/cellKey 实算落此格 ' + ids.length + ' 条',
                  样例: ids.slice(0, 3),
                  仍可: '按 id/标签直搜',
                })
              }
              for (const [p, n] of 坐标.无坐标分组) {
                候选.push({
                  类: '无坐标', 对象: p + '（' + n + ' 条）', 数: n,
                  为什么看不到: '无坐标、未归类兜底：_坐标.json 无键、tags 无词表轴值 → axesOf 空 → 按格位/坐标查不到',
                  证据: 'axesOf=∅ 实算；同前缀 ' + n + ' 条/全库无坐标 ' + 无坐标总数 + ' 条',
                  样例: (missEx.get(p) || []).slice(0, 3),
                  仍可: '按 id/标签直搜',
                })
              }
              if (half > 0) {
                候选.push({
                  类: '半格', 对象: '缺一条轴的坐标', 数: half,
                  为什么看不到: '坐标只给了部分轴（格键含 ?）→ 落在半格，这一类的完整坐标看不到',
                  证据: 'cellKey 含 ? 的实体 ' + half + ' 条',
                  样例: [],
                })
              }
            }
          } catch (error) {
            缺未.push({ 类: '坐标盲区', 说明: '坐标计算失败：' + 错文(error) })
          }
        }

        // ---------- C 链盲：孤岛（入0出0，排固定区）
        let 孤岛总数 = 0
        try {
          const 入 = new Map()
          const 出 = new Map()
          for (const e of 全) {
            const ls = Array.isArray(e.links) ? e.links : []
            出.set(String(e.id), ls.length)
            for (const l of ls) if (l && l.to) 入.set(String(l.to), (入.get(String(l.to)) || 0) + 1)
          }
          const isoPref = new Map()
          const isoEx = new Map()
          for (const e of 全) {
            if (ax && typeof ax.是固定区 === 'function' && ax.是固定区(e)) continue
            const id = String(e.id)
            if ((入.get(id) || 0) === 0 && (出.get(id) || 0) === 0) {
              孤岛总数 += 1
              const p = 前缀(id)
              isoPref.set(p, (isoPref.get(p) || 0) + 1)
              if (!isoEx.has(p)) isoEx.set(p, [])
              if (isoEx.get(p).length < 3) isoEx.get(p).push(id)
            }
          }
          for (const [p, n] of [...isoPref.entries()].sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1))) {
            候选.push({
              类: '孤岛', 对象: p + '（' + n + ' 条）', 数: n,
              为什么看不到: '链上不可达：入0出0，沿链/拓扑遍历走不到它（仅按 id/标签直搜可见）',
              证据: '实算入度=0且出度=0（排固定区）；同前缀 ' + n + ' 条/孤岛共 ' + 孤岛总数 + ' 条',
              样例: (isoEx.get(p) || []).slice(0, 3),
              仍可: '按 id/标签直搜',
            })
          }
        } catch (error) {
          缺未.push({ 类: '链盲·孤岛', 说明: '链入度/出度算不了：' + 错文(error) })
        }

        // ---------- D 证据盲：复用 sf_gaps（空表 / 死角 / 判据缺位 / 索引断供）
        let 缺口 = null
        try {
          const gapsMod = await import(new URL('./gaps.mjs', import.meta.url).href + '?t=' + Date.now())
          const gf = typeof gapsMod.createFeature === 'function' ? gapsMod.createFeature(host)
            : (typeof gapsMod.default === 'function' ? gapsMod.default(host) : null)
          const gt = gf && Array.isArray(gf.tools) ? gf.tools[0] : null
          if (gt && typeof gt.execute === 'function') {
            const r = await gt.execute({ dir, 阈值: 阈, 列表: 200 })
            if (r && r.ok === false) 缺未.push({ 类: '空表/死角/判据缺位', 说明: 'sf_gaps 返回失败：' + String(r.error || '') })
            else if (r) 缺口 = r
          } else {
            缺未.push({ 类: '空表/死角/判据缺位', 说明: 'gaps.mjs 没有可调用的工具' })
          }
        } catch (error) {
          缺未.push({ 类: '空表/死角/判据缺位', 说明: '调 sf_gaps 失败：' + 错文(error) })
        }

        if (缺口) {
          const 阈文 = Math.round(阈 * 100) + '%'
          for (const x of (缺口.空表 || [])) {
            候选.push({
              类: '空表', 对象: x.前缀 + '·缺「' + x.缺标签 + '」', 数: Number(x.组大小) || 0,
              为什么看不到: x.组大小 + ' 条里带「' + x.缺标签 + '」标签仅 ' + x.覆盖 + '（<阈' + 阈文 + '）→ 其余读不到该标签证据',
              证据: '覆盖率 ' + x.覆盖 + '；sf_gaps 空表；该归 ' + x.该归,
              样例: Array.isArray(x.样例) ? x.样例.slice(0, 3) : [],
              仍可: '按 id/标签直搜',
            })
          }
          const 死角数 = Number(缺口.死角 && 缺口.死角.数) || 0
          if (死角数 > 0) {
            候选.push({
              类: '死角', 对象: '入链0·出链>0', 数: 死角数,
              为什么看不到: '入0出>0：它指着别人、没人指着它 → 沿链从别处走不到它',
              证据: 'sf_gaps 死角口径（排固定区）' + 死角数 + ' 条',
              样例: ((缺口.死角 && 缺口.死角.样例) || []).slice(0, 3).map((x) => String((x && x.id) || x)),
              仍可: '从它出发沿链可达',
            })
          }
          const 索引断供 = Array.isArray(缺口.索引断供) ? 缺口.索引断供 : []
          if (索引断供.length) {
            候选.push({
              类: '索引断供', 对象: '索引类实体有 ref 出链却入链 0', 数: 索引断供.length,
              为什么看不到: '索引指着别人、没人指着索引 → 沿链走不到索引',
              证据: 'sf_gaps 索引断供 ' + 索引断供.length + ' 条',
              样例: 索引断供.slice(0, 3).map((x) => String((x && x.id) || x)),
            })
          }
          const 缺位 = 缺口.判据缺位 || {}
          const 程序数 = Number(缺位.程序) || 0
          const 有用例 = Number(缺位.有用例文件) || 0
          const 无外部用例 = Math.max(0, 程序数 - 有用例)
          // 【2026-12-21 工位7·lead16·核心工程4】分列：缺判据（真缺口） vs 判据不适用（已标 无判据:原因）
          const 缺数 = 缺位.缺判据 !== undefined ? Number(缺位.缺判据) || 0 : 无外部用例
          const 不适用数 = Number(缺位.判据不适用) || 0
          if (缺数 > 0) {
            let 缺例样例 = []
            if (Array.isArray(缺位.缺判据样例) && 缺位.缺判据样例.length) {
              缺例样例 = 缺位.缺判据样例.slice(0, 3).map((x) => String((x && x.程序) || x))
            } else {
              try {
                const wus = fs.readdirSync(join(dir, 'progs')).filter((f) => f.endsWith('.wu'))
                let caseSet = new Set()
                try { caseSet = new Set(fs.readdirSync(join(dir, 'cases')).filter((f) => f.endsWith('.cases')).map((f) => f.replace(/\.cases$/, ''))) } catch (error) { caseSet = new Set() }
                缺例样例 = wus.filter((f) => !caseSet.has(f.replace(/\.wu$/, ''))).map((f) => f.replace(/\.wu$/, '')).slice(0, 3)
              } catch (error) { 缺例样例 = [] }
            }
            候选.push({
              类: '判据缺位', 对象: 'progs/*.wu 无 cases/*.cases（缺判据，不含判据不适用）', 数: 缺数,
              为什么看不到: '缺本体系直证：' + 程序数 + ' 程序仅 ' + 有用例 + ' 有外部用例（缺判据 ' + 缺数 + '，判据不适用 ' + 不适用数 + '；缺位 ' + String(缺位.缺位率 || '?') + '）→ 跑得通也看不到它对不对',
              证据: 'progs ' + 程序数 + '、同名 .cases ' + 有用例 + '；缺判据 ' + 缺数 + '｜判据不适用 ' + 不适用数 + '；sf_gaps 口径',
              样例: 缺例样例,
              仍可: '看程序输出',
            })
          }
        }

        // ---------- 排序 + 紧凑输出
        候选.sort((x, y) => (y.数 - x.数) || String(x.类).localeCompare(String(y.类)) || String(x.对象).localeCompare(String(y.对象)))
        // 先筛后截：只类 在 top 之前筛（否则混合排序的 top 50 里只剩 23 条 空表/判据缺位）
        const 出候选 = 只类.length ? 候选.filter((x) => 只类.includes(String(x.类))) : 候选
        const 原始空表差 = 缺口 && 缺口.原始数 && 缺口.豁免后数
          ? Math.max(0, (Number(缺口.原始数.空表项) || 0) - (Number(缺口.豁免后数.空表项) || 0)) : 0
        const 原始候选总数 = 缺口 ? 候选.length + 原始空表差 : null
        const 计数 = {
          主题待补_已证盲: 待补盲.length,
          主题待补_缺未: 待补未.length,
          坐标_空格: 坐标 ? 坐标.空格.length : null,
          坐标_薄格: 坐标 ? 坐标.薄格数 : null,
          坐标_半格: 坐标 ? 坐标.半格 : null,
          无坐标: 坐标 ? 坐标.无坐标总数 : null,
          孤岛: 孤岛总数,
          死角: 缺口 ? Number((缺口.死角 && 缺口.死角.数) || 0) : null,
          空表项: 缺口 ? (缺口.空表 || []).length : null,
          空表项_原始: 缺口 && 缺口.原始数 ? Number(缺口.原始数.空表项) : null,
          空表项_豁免后: 缺口 && 缺口.豁免后数 ? Number(缺口.豁免后数.空表项) : null,
          缺口数_原始: 缺口 && 缺口.原始数 ? Number(缺口.原始数.缺口数) : null,
          缺口数_豁免后: 缺口 && 缺口.豁免后数 ? Number(缺口.豁免后数.缺口数) : null,
          判据缺位_程序: 缺口 ? Number((缺口.判据缺位 && 缺口.判据缺位.程序) || 0) : null,
          判据缺位_无外部用例: 缺口 ? Math.max(0, Number((缺口.判据缺位 && 缺口.判据缺位.程序) || 0) - Number((缺口.判据缺位 && 缺口.判据缺位.有用例文件) || 0)) : null,
          判据缺位_缺: 缺口 ? (缺口.判据缺位 && 缺口.判据缺位.缺判据 !== undefined ? Number(缺口.判据缺位.缺判据) || 0 : Math.max(0, Number((缺口.判据缺位 && 缺口.判据缺位.程序) || 0) - Number((缺口.判据缺位 && 缺口.判据缺位.有用例文件) || 0))) : null,
          判据不适用: 缺口 ? Number((缺口.判据缺位 && 缺口.判据缺位.判据不适用) || 0) : null,
          索引断供: 缺口 ? (缺口.索引断供 || []).length : null,
          固定区不参与判: 坐标 ? 坐标.固定区 : null,
          缺未条数: 缺未.length,
        }
        if (全.length === 0) return { ok: false, error: '0 实体：dir 不是世界目录（试传 dir=知识大陆 的绝对路径）', dir }
        return {
          ok: true, dir, 世界版本, 实体: 全.length,
          口径版本: 缺口 ? (缺口.口径版本 || null) : null,
          原始数: 缺口 ? { ...(缺口.原始数 || {}), 候选总数: 原始候选总数 } : null,
          豁免后数: 缺口 ? { ...(缺口.豁免后数 || {}), 候选总数: 候选.length } : null,
          豁免: 缺口 ? (缺口.豁免 || null) : null,
          判据分列: 缺口 && 缺口.判据缺位 ? {
            缺判据: Number(缺口.判据缺位.缺判据) || 0,
            判据不适用: Number(缺口.判据缺位.判据不适用) || 0,
            缺判据样例: Array.isArray(缺口.判据缺位.缺判据样例) ? 缺口.判据缺位.缺判据样例 : [],
            判据不适用样例: Array.isArray(缺口.判据缺位.判据不适用样例) ? 缺口.判据缺位.判据不适用样例 : [],
            标注版本: 缺口.判据缺位.标注版本 || null,
          } : null,
          计数,
          top: 出候选.slice(0, topN),
          候选总数: 候选.length,
          ...(只类.length ? { 只类, 筛后候选数: 出候选.length } : {}),
          ...(坐标 && 坐标.空格.length ? { 坐标盲区格: 坐标.空格.slice(0, Math.min(topN, 50)) } : {}),
          ...(坐标 && 坐标.薄格.length ? { 薄格最薄: 坐标.薄格.slice(0, Math.min(topN, 5)).map(([格, ids]) => 格 + '×' + ids.length) } : {}),
          ...(缺未.length ? { 缺未: 缺未.slice(0, Math.min(topN, 50)) } : {}),
          ...(待补自记 ? { 主题待补自记: 待补自记 } : {}),
          口径: '只读。盲区须带可算证据：孤岛/死角=链上不可达；无坐标=axesOf空；空格/薄格=有格无成员或≤2条；空表=标签覆盖<阈；判据缺位=有.wu无.cases；主题盲=_主题待补.json型=盲。举不出证的只进 缺[未]。双计数：原始数｜豁免后数（口径版本来自 sf_gaps 的 口径豁免表）。',
        }
      },
    }],
  }
}

export default createFeature
