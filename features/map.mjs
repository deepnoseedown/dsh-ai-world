// 地图 —— 问世界「这个插件有什么、每个干什么、现役还是已卸、缺什么」
//
// 为什么要有（2026-12-15 工位7）：
//   用户判据：「这个世界的知识复杂度可能已经导致你们很难看全了，因为看不全就导致能力不够。」
//   实测代价：一个 AI 花整天逐个 subfeature install 试错，才发现「工具早写好了只是没装」。
//
// 【v1 → v2 的方向改正在这里，别重走】
//   v1 从 features/*.mjs 的源码头注释里抽「为什么要有」当说明。
//   实测那样抽出来的说明是断句残片（「(头注释没写 为什么要有)」「(60/80、编号≤8、在办≤5」），
//   而且漏了大量真信息。**世界早就记着每件功能是什么、谁做的、现役还是已卸**——
//   `功能·*` 实体上带 `状态·现役` / `状态·已卸` / `模块：xxx.mjs` / `工具：sf_xxx` 标签。
//   ⟹ v2 一律以世界为准；代码目录只用来核对「世界说有的模块，文件在不在」。
//
// 回执只回结论（模块名 / 一行说明 / 状态 / 文件在不在），不回源码、不回参数表。
// 本模块纯只读：不写世界、不装不卸。
//
// 2026-12-15 工位7 建；同日 用户点出「问世界呀」后改 v2。

export const needs = ['defaultDir', 'worldFor']

const 取标签 = (t, 前缀) => {
  const s = String(t || '')
  return s.startsWith(前缀) ? s.slice(前缀.length) : ''
}

// 文件在不在：只用 fs.existsSync，不读内容（省 token，也不被编码问题绊）
let 存在 = () => false
let 读目录 = () => []
let 读文件 = () => ''
try {
  const fs = await import('node:fs')
  存在 = fs.existsSync
  读目录 = fs.readdirSync
  读文件 = (p) => fs.readFileSync(p, 'utf8')
} catch (error) { /* 拿不到 fs 就让所有文件显示「未知」 */ }

export function createFeature(host) {
  return {
    name: 'map',
    version: 3,
    tools: [{
      name: 'sf_map',
      description: '插能地图（只读，问世界）：列出世界里的 功能·* 实体——一行说明、状态（现役/已卸）、'
        + '对应模块文件在不在。新一任开工先跑这一条，替代「逐个 subfeature install 试错」。'
        + '回执只回结论不回源码；传 详情:true 才带每个实体的全部标签。',
      parameters: {
        type: 'object',
        properties: {
          详情: { type: 'boolean', description: 'true = 带每个功能的全部标签（默认只取 状态/模块/工具/说明 四类）' },
          只看: { type: 'string', description: '现役 = 只看能用的｜已卸 = 只看卸了的｜缺文件 = 只看世界记着但代码里没有的' },
          带攻略: { type: 'boolean', description: 'true = 攻略列全量（默认只列前 40 个文档）｜false = 不列攻略' },
          程序: { type: 'boolean', description: 'true = 列 progs/*.wu 可用程序目录（名/用途/模式/入/出）；默认只报程序总数' },
          程序含: { type: 'string', description: '配 程序:true，按 名/用途 子串筛（如 时钟/诊断/场）' },
          限: { type: 'number', description: '清单最多列几条（默认 12，上限 999）' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      execute(args) {
        const a = args || {}
        let dir = ''
        let 世界 = null
        try {
          dir = String((host && typeof host.defaultDir === 'function' && host.defaultDir()) || '')
          世界 = dir && host && typeof host.worldFor === 'function' ? host.worldFor(dir) : null
        } catch (error) { /* 下面统一报 */ }
        if (!世界 || typeof 世界.list !== 'function') {
          return { ok: false, error: '拿不到世界：host.defaultDir()/worldFor() 不可用', dir }
        }

        // features/ 目录：用本文件的真实位置，不用 host.moduleUrl（实测它会指到 wire/features）
        let 模块目录 = ''
        try {
          const p = decodeURIComponent(new URL(import.meta.url).pathname)
            .replace(/^\/([A-Za-z]:)/, '$1').replace(/\\/g, '/')
          const i = p.lastIndexOf('/')
          模块目录 = i > 0 ? p.slice(0, i) : ''
        } catch (error) { /* 空则不核文件 */ }

        const 全 = typeof 世界.list === 'function' ? 世界.list() : []
        const 清单 = []
        let 现役 = 0
        let 已卸 = 0
        const 缺文件 = []
        for (const e of 全) {
          if (!e || e.removed) continue
          const tags = Array.isArray(e.tags) ? e.tags : []
          if (!tags.includes('功能')) continue
          const 状态 = 取标签(tags.find((t) => String(t).startsWith('状态·')) || '', '状态·') || '未标'
          const 模块 = 取标签(tags.find((t) => String(t).startsWith('模块：')) || '', '模块：')
          const 工具 = tags.filter((t) => String(t).startsWith('工具：')).map((t) => 取标签(t, '工具：'))
          // 一行说明：优先「说明：」标签，退而取不含 功能/子功能/区·固定 的最长标签
          const 说明标签 = tags.find((t) => String(t).startsWith('说明：'))
          let 说明 = 说明标签 ? 取标签(说明标签, '说明：') : ''
          if (!说明) {
            const 候选 = tags
              // 排除的不是「类别标签」而是「过程记录」：链· 帖· 完-E 领-E 意· 读· 日E 都是历史流水，
              //   它们往往最长，不排掉就会被选成「说明」（实测：功能·insight 的说明一度显示成
              //   「链·3690739deed7·wire_ask自己给的第一条路…」，那不是它的用途）。
              .filter((t) => !/^(功能$|子功能$|区·固定$|工具：|状态·|模块：|说明：|评·|赞$|可点赞$|链·|帖·|读·|读:|完-E|领-E|意·|日E|转-E)/.test(String(t)))
              .map((t) => String(t))
              .sort((x, y) => y.length - x.length)
            说明 = 候选[0] || '(世界没记说明)'
          }
          const 文件在 = 模块 && 模块目录 ? 存在(模块目录 + '/' + 模块) : null
          if (状态 === '现役') 现役 += 1
          if (状态 === '已卸') 已卸 += 1
          if (模块 && 文件在 === false) 缺文件.push(e.id)
          清单.push({
            id: e.id,
            状态,
            模块: 模块 || '(未记)',
            文件在,
            工具,
            说明,
            ...(a.详情 ? { 全部标签: tags } : {}),
          })
        }

        let 出 = 清单
        const 看 = String(a.只看 || '')
        if (看 === '现役') 出 = 清单.filter((x) => x.状态 === '现役')
        else if (看 === '已卸') 出 = 清单.filter((x) => x.状态 === '已卸')
        else if (看 === '缺文件') 出 = 清单.filter((x) => x.文件在 === false)
        出.sort((x, y) => String(x.id).localeCompare(String(y.id)))
        // 2026-12-20 工位7 E312588：回执默认只列 12 条（原 65 条 9.5KB）；要全传 限
        const 限 = Math.max(1, Math.min(999, Math.trunc(Number(a['限']) || 12)))
        const 出全 = 出.length
        const 出截 = 出.slice(0, 限)

        // 【v3 加：攻略索引】2026-12-15 工位7。
        //   为什么加：本任在吾语上摔了一整天，最后发现世界里有 92 条攻略，
        //   其中「攻略·新人上手与插件生效」早就写着「改插件代码后怎么生效」——**知识在，只是看不到全貌**。
        //   sf_map 只报功能不报攻略，等于给人的是一半的地图。
        //   这里只取**顶层攻略文档**（带「出自:<文件名>.md」的 doc 实体），不取它下面的 section，
        //   因为 section 是正文切片、数量上百，列出来反而淹掉重点。
        const 攻略 = []
        if (a.带攻略 !== false) {
          for (const e of 全) {
            if (!e || e.removed) continue
            const tags = Array.isArray(e.tags) ? e.tags : []
            if (!tags.includes('攻略')) continue
            // 只要顶层文档，不要 section。2026-12-20 E237691：原来还要求带 出自:*.md，
            //   但世界内建的顶层攻略实体（如 攻略·新人上手与插件生效）没有这个标签 ⟹ 数出 0 份。
            if (String(e.id).startsWith('section-')) continue
            const 出自 = tags.find((t) => String(t).startsWith('出自:') && String(t).endsWith('.md'))
            攻略.push({ id: e.id, ...(出自 ? { 文件: 取标签(出自, '出自:') } : {}) })
          }
          攻略.sort((x, y) => String(x.文件 || x.id).localeCompare(String(y.文件 || y.id)))
        }

        // 2026-12-20 E237691：新人入口目录——程序可用清单（progs/*.wu 头键）+ 世界目录顶层入口文档。
        //   默认只报数；程序:true 才列全量（318 个全列会撑大回执，按需取）。
        let 程序目录 = null
        let 程序总数 = 0
        if (a.程序 === true) {
          const 列 = []
          try {
            for (const f of 读目录(dir + '/progs').filter((x) => x.endsWith('.wu')).sort()) {
              const 名 = f.replace(/\.wu$/i, '')
              let 头 = ''
              try { 头 = 读文件(dir + '/progs/' + f).split(/\r?\n/).slice(0, 20).filter((l) => /^\s*#/.test(l)).join('\n') } catch (error) { 头 = '' }
              const 键 = (re) => { const m = 头.match(re); return m ? m[1].trim() : '' }
              const 用途 = (键(/^\s*#\s*(?:用途|说明)\s*[:：]\s*(.+)$/m) || 键(/^\s*#\s*口径\s*[:：]\s*(.+)$/m) || '').slice(0, 60)
              const 入 = 键(/^\s*#\s*in\s*[:：]\s*(\d+)/m)
              const 出 = 键(/^\s*#\s*out\s*[:：]\s*(\d+)/m)
              列.push({
                名,
                用途: 用途 || '(头里没写用途)',
                模式: 键(/^\s*#\s*模式\s*[:：]\s*(\S+)/m) || '?',
                ...(入 ? { 入 } : {}),
                ...(出 ? { 出 } : {}),
              })
            }
          } catch (error) { 程序目录 = { 错误: String((error && error.message) || error), 列: [] } }
          程序总数 = 列.length
          const 筛 = String(a.程序含 || '').trim()
          const 出列 = 筛 ? 列.filter((x) => x.名.includes(筛) || x.用途.includes(筛)) : 列
          程序目录 = { 总数: 列.length, ...(筛 ? { 筛, 命中: 出列.length } : {}), 列: 出列 }
        } else {
          try { 程序总数 = 读目录(dir + '/progs').filter((x) => x.endsWith('.wu')).length } catch (error) { 程序总数 = 0 }
        }
        const 入口文件 = []
        try {
          for (const f of 读目录(dir).filter((x) => /\.(md|txt)$/i.test(x)).sort()) {
            if (/^(入门|先看这里|工位7·入职说明|攻略·|经验·|世界OS|宿主定时器|知识显形大陆)/.test(f)) 入口文件.push(f)
          }
        } catch (error) { /* 读不到目录就不列 */ }
        const 新人入口 = {
          入口文档数: 入口文件.length,
          入口文档: 入口文件.slice(0, 30),
          程序总数,
          程序清单: 'sf_map {程序:true} —— 列 progs/*.wu 的 名/用途/模式/入/出',
          攻略顶层: 攻略.length,
        }

        return {
          ok: true,
          dir,
          功能总数: 清单.length,
          现役,
          已卸,
          缺文件: 缺文件.length,
          缺文件清单: 缺文件,
          清单: 出截,
          清单总: 出全,
          ...(出全 > 限 ? { 截: '只列前 ' + 限 + ' 条（共 ' + 出全 + ' 条）；要全传 限:' + 出全 } : {}),
          攻略文档数: 攻略.length,
          攻略: 攻略.slice(0, a.带攻略 === true ? 200 : 40),
          程序总数,
          ...(程序目录 ? { 程序目录 } : {}),
          新人入口,
          攻略口径提醒: '这里只列**顶层文档**（一个 .md 一条，带 出自:*.md 标签）。'
            + '世界的「攻略」标签有 90+ 条，但绝大多数是该文档正文切出来的 section——'
            + '要找具体某条规矩，用 wire {op:"find", args:{tag:"攻略", 含:"关键词"}}，别在这里翻。',
          怎么装: 'subfeature {act:"install", 模块:"<模块>.mjs", 名:"<名>"}｜卸：act:"remove"',
          口径: '全部取自世界的 功能·* 实体标签（状态·现役/状态·已卸/模块：/工具：）；'
            + '文件在 由本模块所在 features/ 目录核对，不读文件内容。'
            + '攻略只列顶层文档（出自:*.md），不含正文 section。本工具只读。',
        }
      },
    }],
  }
}
