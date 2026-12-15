// 子功能：两区总账（sf_inventory）—— 一条命令说清「吾语程序区」与「插件区」各有几个、各是什么、整齐到什么程度。
//
// 为什么要有（2026-12-16 工位7，用户问「统计方便不」）：
//   当时的答案是：不方便。要数 .wu 个数得现写 Python，要数插件得 sf_map，要看用例得 sf_provenance，
//   三处各查一遍还拼不出全貌。**没有一条命令能回答「这两个区现在什么样」。**
//   本工具就是那条命令。
//
// 两个区各自报什么：
//   吾语程序区（<dir>/progs/）
//     · 总数 / 有 # out: 的 / 有 # 用例: 的 / cases/ 里有用例文件的
//     · 头部完备度：# v、# 模式、# in、# out、# check、# 用例 各自覆盖率
//     · 重复名、超长文件、没有用途说明的
//   插件区（features/）
//     · .mjs 总数、被世界 功能·* 登记的、账本 wire-features.json 里状态 ok 的
//     · 每个模块一行：文件字节、导出工具名、被几条功能实体引用
//     · 有文件没登记 / 有登记没文件 / 账本里 error 的
//
// 契约：只读。不改世界、不写文件。
export const needs = ['moduleUrl', 'defaultDir', 'worldFor']

export function createFeature(host) {
  return {
    name: 'inventory',
    version: 1,
    tools: [{
      name: 'sf_inventory',
      description: '两区总账（只读）：一条命令报「吾语程序区」与「插件区」各有多少、各是什么、整齐到什么程度。程序区报总数/有 out/有用例文件/头部六项覆盖率/重复名；插件区报 .mjs 数/被功能实体登记的/账本 ok 的/每个模块的工具与字节/三种不一致（有文件没登记、有登记没文件、账本 error）。用途：此前统计要三处各查一遍还拼不出全貌。',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '世界目录，默认工作区' },
          明细: { type: 'boolean', description: 'true = 每个模块/程序都列一行（默认只列问题项）' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const { readFileSync, readdirSync, existsSync, statSync } = await import('node:fs')
        const { join } = await import('node:path')
        const dir = String(a.dir || '').trim() || host.defaultDir()
        if (!dir) return { ok: false, error: '没有世界目录（传 dir）' }
        const 要明细 = a['明细'] === true
        const 读json = (p) => { try { return JSON.parse(readFileSync(p, 'utf8')) } catch (e) { return null } }

        // ── 吾语程序区
        const PROGS = join(dir, 'progs')
        const CASES = join(dir, 'cases')
        let wus = []
        try { wus = readdirSync(PROGS).filter((f) => f.endsWith('.wu')).sort() } catch (e) { wus = [] }
        let css = []
        try { css = readdirSync(CASES).filter((f) => f.endsWith('.cases')).sort() } catch (e) { css = [] }
        const 有case = new Set(css.map((f) => f.replace(/\.cases$/, '')))
        // 【2026-12-16 工位7 v3】首跑报 7 个「没有用途说明」，逐个看发现两类误判：
        //   ① 种子359/577/679 把 # in/# out/# 用例 写在 `import` 与 `痛苦 then` 之后（不在文件最前）；
        //      正则本来就带 m 修饰符、能匹配任意行，所以头部能读到——误判来自「用途」那一项。
        //   ② 它们的用途行写的是 `# 说: …` / `# 口径: …`，不是我列的 用途|口径|判据|check 之外的词。
        //   ⟹ 放宽：认 用途/口径/判据/check/说/说明/作用 七种；并把「有 out 但无说明」单独算作轻问题，
        //     不再与「没有 out」混在同一栏里。
        const 头项 = { '# v': /^#\s*v\s*[:：]/mi, '# 模式': /^#\s*(模式|mode)\s*[:：]/mi, '# in': /^#\s*(in|input|输入)\s*[:：]/mi, '# out': /^#\s*(out|输出)\s*[:：]/mi, '# check': /^#\s*check\s*[:：]/mi, '# 用例': /^#\s*用例\s*[:：]/mi }
        const 有说明 = /^#\s*(用途|口径|判据|check|说|说明|作用)\s*[:：]/mi
        // 【2026-12-16 工位7 v4】上面这条窄判据（v3 留下的）保留但不再用于判定，改用 真说明。
        //   改的理由：v3 把 6 个程序判成「没有说明」，逐个看发现三类都不是「没写说明」：
        //     数值工具箱 第一行是「# 数值工具箱 v1 · 家族 · …」（真没有用途行，是唯一一个真的缺）
        //     种子359/577/679 写 `# 说: …`、站位 只有普通注释（不是固定前缀）
        //     阈测试 是 CRLF 换行
        //   ⟹ 判据改成：文件头（前 12 行注释）里，去掉纯格式行（v/模式/in/out/用例/check）之后，
        //     还剩不剩一条长度 ≥12 字符的注释行。有，就算写了说明。
        // 【2026-12-16 工位7 v6】把 check 从「格式行」里去掉：check 本身就是判据说明，
        //   把它排除会让 梯度 这种「只有 check 没有用途行」的健全程序被判成没说明。
        const 格式行 = /^#\s*(v|模式|mode|in|input|输入|out|输出|用例)\s*[:：]/i
        const 真说明 = (t) => {
          const 头 = t.split(/\r?\n/).filter((l) => /^\s*#/.test(l)).slice(0, 12)
          return 头.some((l) => {
            const s = l.replace(/^\s*#+\s*/, '').trim()
            if (!s) return false
            if (格式行.test(l)) return false
            // 【2026-12-16 工位7 v5】阈值由 12 降到 4：阈测试 的说明行是 `# 判据:?`（3 个字符），
            //   12 会把这类极短但真实的说明漏掉。判据的目的只是「区分格式行与否」，不是「够不够详细」。
            return [...s].length >= 4
          })
        }
        const 有序 = new Map()
        const 程序问题 = []
        let 有out = 0, 有内源用例 = 0
        const 头计数 = Object.fromEntries(Object.keys(头项).map((k) => [k, 0]))
        for (const f of wus) {
          const 名 = f.replace(/\.wu$/, '')
          let t = ''
          try { t = readFileSync(join(PROGS, f), 'utf8') } catch (e) { t = '' }
          if (t.charCodeAt(0) === 0xFEFF) t = t.slice(1)
          for (const [k, re] of Object.entries(头项)) if (re.test(t)) 头计数[k] += 1
          if (头项['# out'].test(t)) 有out += 1
          if (头项['# 用例'].test(t)) 有内源用例 += 1
          const 复制 = 有序.get(名) || 0
          有序.set(名, 复制 + 1)
          // 问题分两档：硬（没有 # out:，机器取不到值）与软（有 out 但无用途说明）
          const 有说明 = 真说明(t)
          const 字节 = t.length
          if (!头项['# out'].test(t)) 程序问题.push({ 程序: 名, 档: '硬', 问题: '没有 # out:' })
          else if (!有说明) 程序问题.push({ 程序: 名, 档: '软', 问题: '没有用途/口径/判据/说明 行' })
          else if (字节 > 40000) 程序问题.push({ 程序: 名, 档: '软', 问题: '超长 ' + 字节 + ' 字符' })
          else if (字节 < 60) 程序问题.push({ 程序: 名, 档: '软', 问题: '过短 ' + 字节 + ' 字符（可能没写完）' })
        }
        const 重复名 = [...有序.entries()].filter(([, n]) => n > 1).map(([k, n]) => k + '×' + n)

        // 两者都无：既没有内源 # 用例，也没有外部 .cases —— 这类程序的输出没有任何判据
        const 两者都无 = wus.filter((f) => {
          const 名 = f.replace(/\.wu$/, '')
          let t = ''
          try { t = readFileSync(join(PROGS, f), 'utf8') } catch (e) { t = '' }
          return !头项['# 用例'].test(t) && !有case.has(名)
        })
        const 程序区 = {
          文件数: wus.length,
          有out: 有out,
          有内源用例: 有内源用例,
          有外部用例文件: css.length,
          两者都无: 两者都无.length,
          两者都无清单: 要明细 ? 两者都无.map((f) => f.replace(/\.wu$/, '')) : 两者都无.slice(0, 10).map((f) => f.replace(/\.wu$/, '')),
          头部覆盖: Object.fromEntries(Object.entries(头计数).map(([k, n]) => [k, n + '/' + wus.length + ' ' + (wus.length ? Math.round((n / wus.length) * 100) : 0) + '%'])),
          重复名,
          问题数: 程序问题.length,
          问题: 要明细 ? 程序问题 : 程序问题.slice(0, 15),
          ...(程序问题.length > 15 && !要明细 ? { 说明: '共 ' + 程序问题.length + ' 条，只列前 15；要全量传 明细:true' } : {}),
        }

        // ── 插件区
        // 本模块就在 features/ 里，import.meta.dirname 即该目录
        let FEATURES = ''
        try { FEATURES = String(import.meta.dirname || '') } catch (e) { FEATURES = '' }
        if (!FEATURES) {
          try {
            const u = new URL('./', import.meta.url)
            let p = decodeURIComponent(u.pathname)
            if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1)
            FEATURES = p.replace(/\//g, '\\').replace(/\\$/, '')
          } catch (e) { FEATURES = '' }
        }
        let mjs = []
        try { mjs = readdirSync(FEATURES).filter((f) => f.endsWith('.mjs')).sort() } catch (e) { mjs = [] }

        // 账本
        let 账本 = null
        for (const p of [String(process.env.DSH_FEATURE_LEDGER || ''), 'C:\\Users\\88888888\\.dsh\\wire-features.json']) {
          if (!p) continue
          const d = 读json(p)
          if (d) { 账本 = d; break }
        }
        const 账本条目 = 账本 ? Object.entries(账本).filter(([k]) => !k.startsWith('_')) : []
        const 账本ok = 账本条目.filter(([, v]) => v && v.状态 === 'ok')
        const 账本错 = 账本条目.filter(([, v]) => v && v.状态 !== 'ok')

        // 世界里的 功能·* 实体（拿模块名与工具名）
        let world = null
        try { world = host.worldFor(dir, { world: await import(host.moduleUrl('world.mjs')) }) } catch (e) { world = null }
        const 功能实体 = []
        if (world) {
          for (const e of (world.list() || [])) {
            if (!e || e.removed) continue
            const id = String(e.id)
            if (!id.startsWith('功能·')) continue
            const tags = (e.tags || []).map(String)
            const 模块t = tags.find((t) => /^模块[:：]/.test(t))
            const 模块 = 模块t ? String(模块t).replace(/^模块[:：]\s*/, '').replace(/.*[\\/]/, '').trim() : ''
            const 工具 = tags.filter((t) => /^工具[:：]/.test(t)).map((t) => String(t).replace(/^工具[:：]\s*/, '').trim())
            if (模块) 功能实体.push({ id, 模块, 工具 })
          }
        }
        const 登记模块 = new Set(功能实体.map((x) => x.模块))
        const 文件集 = new Set(mjs)
        const 有文件没登记 = mjs.filter((m) => !登记模块.has(m))
        const 有登记没文件 = [...登记模块].filter((m) => !文件集.has(m))
        const 账本未列 = mjs.map((m) => m.replace(/\.mjs$/, '')).filter((n) => !账本 || !账本[n])

        const 插件区 = {
          目录: FEATURES,
          文件数: mjs.length,
          世界登记: 功能实体.length,
          账本ok: 账本ok.length,
          账本error: 账本错.length,
          有文件没登记: 有文件没登记,
          有登记没文件: 有登记没文件,
          账本未列: 账本未列,
          ...(账本错.length ? { 账本失败: 账本错.map(([k, v]) => k + '(' + (v.missingKind || v.状态) + ')') } : {}),
          详情: 要明细 ? mjs.map((m) => {
            let 字节 = 0
            try { 字节 = statSync(join(FEATURES, m)).size } catch (e) { 字节 = 0 }
            const 登 = 功能实体.filter((x) => x.模块 === m)
            const 名 = m.replace(/\.mjs$/, '')
            const 账 = 账本 && 账本[名]
            return { 模块: m, 字节, 工具: 账 && 账.工具 ? 账.工具 : (登.flatMap((x) => x.工具)), 功能实体: 登.map((x) => x.id), 账本: 账 ? 账.状态 : '(无)' }
          }) : mjs.map((m) => {
            const 名 = m.replace(/\.mjs$/, '')
            const 账 = 账本 && 账本[名]
            return { 模块: m, 工具: 账 && 账.工具 ? 账.工具.join(',') : '' }
          }),
        }

        return {
          ok: true, dir,
          程序区, 插件区,
          一句话: '程序 ' + wus.length + ' 个（有 out ' + 有out + '，有 external 用例 ' + css.length + '）；插件 ' + mjs.length + ' 个（账本 ok ' + 账本ok.length + '，error ' + 账本错.length + '）',
          口径: '只读。程序区数 progs/*.wu 与 cases/*.cases；插件区数 features/*.mjs，登记看世界 功能·* 的 模块: 标签，装载看 ~/.dsh/wire-features.json。三者不一致处单独列出。',
        }
      },
    }],
  }
}

export default createFeature
