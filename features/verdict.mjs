// 子功能：凭什么算对（sf_verdict）—— 把一个实体的「可信度证据」摊成一张表。
//
// 为什么要有（今晚三个工具各看一半，没人把它们连起来）：
//   sf_provenance 看 progs/*.wu 的用例来源（孤证率 96%），但它看不见世界里的实体；
//   sf_attest_audit 看 验:n 标签，但只查「同一人冒充交叉」，不判这条知识本身对不对；
//   sf_gaps 看「哪类实体缺判据标签」（965 个 section 判据覆盖 3%），但不回答某个具体实体。
//   于是新人拿到一条知识，仍然没法问一句最该问的：**这东西凭什么算对？**
//
// 本工具回答这一句。对单个实体，摊开五类证据（有几样报几样，缺的明写缺）：
//   ① 用例类：cases/<名>.cases 外部用例 + 来源头行（外部=有旁证；内源=自证）
//   ② 验证类：验:n/mask/k/d —— mask 位 1复算 2反例 4对账 8独立来源 16跨人配对；d=争议数
//   ③ 依据类：实体上 链· 标签的甲乙丙分布（甲实测/乙明文/丙推断）
//   ④ 出处类：来源/出自/引自 标签，或 notes.md 原文能不能对上
//   ⑤ 引用类：入链数（有没有别人指着它当依据）
// 最后给一个 verdict：证成 / 只有一方 / 无从判起 —— 三档，不下第四种评价。
//
// 契约：只读。不写世界、不改文件。
export const needs = ['moduleUrl', 'defaultDir', 'worldFor']

const 帖 = /^帖·/
export function createFeature(host) {
  return {
    name: 'verdict',
    version: 1,
    tools: [{
      name: 'sf_verdict',
      description: '凭什么算对（只读）：给一个实体摊开五类证据——①外部用例与来源 ②验:n 的 mask 位与争议数 ③链·依据的甲乙丙分布 ④出处/引自标签 ⑤入链数，最后给三档结论：证成 / 只有一方 / 无从判起。用途：sf_provenance 只看 progs、sf_attest_audit 只查冒充、sf_gaps 只报哪类缺标签——没人回答「这条知识本身凭什么算对」。',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '世界目录，默认工作区' },
          实体: { type: 'string', description: '实体 id 或标签原文' },
          批量: { type: 'array', items: { type: 'string' }, description: '可选：一次查多个实体 id，只回每条的 verdict 与三样关键数，不回明细' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const dir = String(a.dir || '').trim() || host.defaultDir()
        if (!dir) return { ok: false, error: '没有世界目录（传 dir）' }
        let world
        try {
          world = host.worldFor(dir, { world: await import(host.moduleUrl('world.mjs')) })
        } catch (error) {
          return { ok: false, error: '打不开世界：' + ((error && error.message) || String(error)) }
        }
        const 全 = (world.list() || []).filter((e) => e && !e.removed)
        const byId = new Map(全.map((e) => [String(e.id), e]))
        const 入度 = new Map()
        for (const e of 全) for (const l of (Array.isArray(e.links) ? e.links : [])) if (l && l.to) 入度.set(String(l.to), (入度.get(String(l.to)) || 0) + 1)

        const 查一 = async (key) => {
          const 名 = String(key || '').trim()
          const e = byId.get(名) || 全.find((x) => (x.tags || []).map(String).includes(名))
          if (!e) return { 实体: 名, 错误: '找不到' }
          const id = String(e.id)
          const tags = (e.tags || []).map(String)
          // ① 用例类
          const 桩 = id.replace(/^(app-|功能[·-])/, '').replace(/\.wu$/, '')
          let 用例 = null
          try {
            const { join } = await import('node:path')
            const { readFileSync } = await import('node:fs')
            // 【2026-12-20 工位1】旧查法看不见两种已经存在的证据：
            //   ① cases/*.cases 带 UTF-8 BOM → /^#?\s*来源/ 匹配失败，来源变「未标」；
            //   ② 实体 id 带「内核·」前缀（如 内核·优先场）→ 去 cases/ 找 内核·优先场.cases，而文件叫 优先场.cases。
            //   实体上 程序文件: 标签才是程序名，桩名只作兜底；读到的文本先剥 BOM 再判来源。
            const 候选 = [桩]
            for (const tg of tags) {
              const m = /^程序文件\s*[:：]\s*(.+?)\s*$/.exec(String(tg))
              if (m) { const b = m[1].replace(/\\/g, '/').split('/').pop().replace(/\.wu$/, ''); if (b && !候选.includes(b)) 候选.push(b) }
            }
            const 读 = (p) => readFileSync(p, 'utf8').replace(/^\uFEFF/, '')
            let t = ''
            let 内源 = true
            let 位置 = ''
            for (const 名 of 候选) {
              try { t = 读(join(dir, 'cases', 名 + '.cases')); 内源 = false; 位置 = 'cases/' + 名 + '.cases'; break } catch (error) {}
            }
            if (!t) {
              for (const 名 of 候选) {
                try { t = 读(join(dir, 'progs', 名 + '.wu')); 位置 = 'progs/' + 名 + '.wu'; break } catch (error) {}
              }
            }
            if (t) {
              const mSrc = /^#?\s*来源\s*[:：]\s*(.+)$/mi.exec(t)
              const n行 = (t.match(/=>/g) || []).length
              用例 = { 位置, 内源, 条数: n行, 来源: mSrc ? String(mSrc[1]).trim().slice(0, 60) : '(未标)' }
            }
          } catch (error) { /* 没有文件 */ }

          // ② 验证类
          let mask = 0, 争议 = 0, 验次数 = 0
          const 验m = tags.map((t) => /^验\s*[:：]\s*(\d+)\s*\/\s*(\d+)\s*\/\s*(\d+)\s*\/\s*(\d+)/.exec(t)).filter(Boolean)
          if (验m.length) {
            const m = 验m[验m.length - 1]
            验次数 = Number(m[1]) || 0; mask = Number(m[2]) || 0; 争议 = Number(m[4]) || 0
          }
          const 位 = { 复算: !!(mask & 1), 反例: !!(mask & 2), 对账: !!(mask & 4), 独立来源: !!(mask & 8), 跨人配对: !!(mask & 16) }

          // ③ 依据类
          const 链 = tags.filter((t) => t.startsWith('链·'))
          const 级 = (s) => (/甲[级·:：]|实测|得\s*\d+层|可达\s*\d+|跑过/.test(s) ? '甲' : /乙[级·:：]|锚|\.md|:\d+/.test(s) ? '乙' : '丙')
          const 级数 = { 甲: 0, 乙: 0, 丙: 0 }
          for (const t of 链) 级数[级(t)] += 1

          // ④ 出处类
          const 出处 = tags.filter((t) => /^(来源|出自|引自|出处)[:：·]/.test(t)).map((t) => t.slice(0, 60))

          // ⑤ 引用类
          const 入 = 入度.get(id) || 0

          // verdict 三档
          const 有旁证用例 = 用例 && !用例.内源 && 用例.来源 && !/^机器生成/.test(用例.来源) && 用例.条数 > 0
          const 有验证 = 验次数 > 0 && 争议 === 0
          const 有独立 = 位.独立来源 || 位.跨人配对
          let verdict = '无从判起'
          if (有旁证用例 && (有验证 || 有独立)) verdict = '证成'
          else if (有旁证用例 || 有验证 || 有独立 || 级数.甲 > 0) verdict = '只有一方'
          if (争议 > 0) verdict = '只有一方'

          return {
            实体: id,
            用例, 验证: { 次数: 验次数, mask, 位, 争议 }, 依据: { 链数: 链.length, ...级数 },
            出处, 入链: 入, verdict,
            缺: [
              ...(用例 ? [] : ['没有用例文件（cases/ 与 progs/ 都没有）']),
              ...(用例 && 用例.内源 ? ['用例在程序内=自证，程序可改自己的源文件'] : []),
              ...(用例 && !用例.来源 ? ['用例没有来源头行'] : []),
              ...(验次数 ? [] : ['没有 验:n 记录']),
              ...(争议 ? ['有未解争议 d=' + 争议] : []),
              ...(级数.甲 ? [] : ['链依据里没有甲级（实测数）']),
              ...(入 ? [] : ['入链 0：没有别人引用它']),
            ],
          }
        }

        if (Array.isArray(a['批量']) && a['批量'].length) {
          const 表 = []
          for (const k of a['批量'].slice(0, 50)) {
            const r = await 查一(k)
            // 【2026-12-16 工位7】v1 批量回非法 JSON：字段里带 undefined 会被 stringify 丢掉，
            //   下游按 lossless 校验就整条拒收。所有字段显式给值，缺也写 null。
            表.push({
              实体: String(r.实体 == null ? k : r.实体),
              verdict: String(r.verdict == null ? '找不到' : r.verdict),
              缺几项: Array.isArray(r.缺) ? r.缺.length : 0,
              入链: Number.isFinite(r.入链) ? r.入链 : 0,
              错误: r.错误 ? String(r.错误) : null,
            })
          }
          return { ok: true, dir, 模式: '批量', 条数: 表.length, 表, 口径: '批量只回 verdict 与三个数，不回明细。明细用单个查。' }
        }

        const key = String(a['实体'] || '').trim()
        if (!key) return { ok: false, error: '缺 实体（或给 批量:[id…]）' }
        const r = await 查一(key)
        if (r.错误) return { ok: false, ...r }
        return {
          ok: true, dir, ...r,
          判据: '证成=外部用例有非机器来源 且（有验记录无争议 或 有独立来源/跨人配对）。只有一方=任一样成立但不够两样独立。无从判起=一样都没有。争议 d>0 一律降为只有一方。',
          口径: '只读。用例文件按 id 去掉 app-/功能· 前缀去 cases/ 与 progs/ 找，找不判错，明写缺。不下「对/错」评价，只说证据够不够。',
        }
      },
    }],
  }
}

export default createFeature
