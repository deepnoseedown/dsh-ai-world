// 子功能：交接单（sf_handover）—— 只读现算，给下一任一张 ≤15 行、每项带来源的交接单。
// 来源：E866028「交接靠人写必然漏 今晚三件该写的都没写」；判据：新人照单能独立接着干不用问人。
// 契约：只读（world.list() 遍历 + 读 <dir>/_工作史.jsonl）；不写世界、不写文件、不改别的模块。
// 口径：①我是谁/专长域 ②上一代最后交活（_工作史.jsonl 的完-E 行，最近3条）③未处理意见/在办（意·/领- 计数与最老3条）
//       ④关键入口/路径（从该工位实体的链现找，不写死实体名）⑤近期账/交接实体指针。每项带来源（实体 id / 工作史行号 / 链）。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { 短号 as 公共短号 } from './box.mjs'

export const needs = ['moduleUrl', 'defaultDir', 'worldFor']

const 截 = (s, n) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}
const 标签值 = (tags, re) => {
  const t = (tags || []).map(String).find((x) => re.test(x))
  return t ? t.replace(re, '').trim() : null
}
const 日期 = (id) => {
  const m = /(\d{4}-\d{2}-\d{2})/.exec(String(id))
  return m ? m[1] : ''
}
const 链目标 = (l) => String((l && (l.to ?? l[0])) ?? '')
const 链种类 = (l) => String((l && (l.kind ?? l[1])) ?? 'ref')
const 是过程 = (e) => (e.tags || []).map(String).includes('过程·不入召回')

export function createFeature(host) {
  return {
    name: 'handover',
    version: 1,
    tools: [{
      name: 'sf_handover',
      description: '交接单（只读）：给一个工位现算一份 ≤15 行交接单——①我是谁/专长域 ②上一代最后交活（_工作史.jsonl 完-E 最近3条）③未处理意见/在办（意·/领- 计数与最老3条）④关键入口/路径（从该工位实体的链现找，不写死）⑤近期账/交接实体指针；每项带来源（实体 id / 工作史行号 / 链）。用途：交接靠人写必然漏；判据：新人照单能独立接着干不用问人。',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '世界存档目录，默认工作区' },
          工位: { type: 'string', description: '工位 id 或短名（默认 子榜·工位7），如 子榜·工位7 / 工位7 / 7 / 子榜·解释器0' },
        },
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object' },
        render: (a, v) => [{ type: 'text', text: (v && typeof v.文本 === 'string') ? v.文本 : JSON.stringify(v) }],
      },
      async execute(args) {
        const a = args || {}
        const dir = String(a.dir || '').trim() || host.defaultDir()
        if (!dir) return { ok: false, error: '没有世界目录（传 dir）' }
        let world
        try {
          world = await host.worldFor(dir, { world: await import(host.moduleUrl('world.mjs')) })
        } catch (error) {
          return { ok: false, error: '打不开世界：' + ((error && error.message) || String(error)) }
        }
        const 全部 = (world.list() || []).filter((e) => e && !e.removed)
        const byId = new Map(全部.map((e) => [String(e.id), e]))
        const 想 = String(a['工位'] || '子榜·工位7').trim() || '子榜·工位7'

        // 解析工位实体：精确 id → 补 子榜·/工位 前缀 → 唯一尾名；找不到就明说，不猜。
        let 我 = byId.get(想) || null
        if (!我) {
          const 候名 = []
          if (!/^子榜[·.]/.test(想)) 候名.push('子榜·' + 想)
          if (/^\d+$/.test(想)) 候名.push('子榜·工位' + 想)
          if (/^工位\d+$/.test(想)) 候名.push('子榜·' + 想)
          for (const c of 候名) { if (byId.has(c)) { 我 = byId.get(c); break } }
        }
        if (!我) {
          const 候 = 全部.filter((e) => { const id = String(e.id); return id.endsWith('·' + 想) || id.endsWith('·工位' + 想) })
          if (候.length === 1) 我 = 候[0]
        }
        if (!我) return { ok: false, dir, 工位: 想, error: '找不到工位实体：' + 想 + '（世界活实体 ' + 全部.length + ' 条）' }

        const 我id = String(我.id)
        const tags = (我.tags || []).map(String)
        const 短 = 我id.replace(/^子榜[·.]\s*/, '') // 工位7
        const 行 = []
        const 版 = (typeof world.worldVersion === 'function') ? world.worldVersion() : '?'
        行.push('交接单·' + 我id + '｜世界v' + 版 + '｜现算')

        // ① 我是谁 / 专长域（取自工位实体标签）
        const 常驻 = 标签值(tags, /^常驻[:：]\s*/)
        const 专长域 = 标签值(tags, /^专长域[:：]\s*/)
        const 专长 = 标签值(tags, /^专长[:：]\s*/) || 标签值(tags, /^专精[:：]\s*/)
        const 包 = 标签值(tags, /^包[:：]\s*/)
        const 身份 = ['常驻 ' + (常驻 || '缺[未]'), '专长域 ' + (专长域 || '缺[未]')]
        if (专长) 身份.push('专长 ' + 截(专长, 30))
        if (包) 身份.push('包 ' + 截(包, 24))
        行.push('① 我: ' + 我id + '｜' + 身份.join('｜') + ' [源:实体 ' + 我id + ' 标签 常驻/专长域/专长或专精/包]')

        // ② 上一代最后交活：_工作史.jsonl 里带「结论」的完-E 行，按本工位筛，取最近 3 条；无本工位记录则退全队并标明。
        const 史路 = join(dir, '_工作史.jsonl')
        let 史行 = []
        try { 史行 = readFileSync(史路, 'utf8').split(/\r?\n/) } catch (error) { 史行 = [] }
        const 交 = []
        for (let i = 0; i < 史行.length; i += 1) {
          const raw = 史行[i]
          if (!raw || !raw.trim()) continue
          let r
          try { r = JSON.parse(raw) } catch (error) { continue }
          if (!r || typeof r.结论 !== 'string' || !r.结论.trim()) continue
          const 助手 = String(r.助手 || '')
          const 数 = /^工位(\d+)$/.exec(短)
          const 本工位 = 助手.includes(短) || (!!数 && new RegExp('(^|[^0-9])lead' + 数[1] + '([^0-9]|$)|(^|[^0-9])' + 数[1] + 'lead([^0-9]|$)', 'i').test(助手))
          交.push({
            行号: i + 1,
            ts: String(r.ts || r.时间 || ''),
            编号: String(r.编号 || '').replace(/^完[-－]\s*/, ''),
            助手,
            结论: r.结论.trim(),
            本工位,
          })
        }
        let 选交 = 交.filter((x) => x.本工位)
        let 交范围 = '本工位'
        if (!选交.length) { 选交 = 交; 交范围 = '全队（本工位无记录）' }
        选交 = 选交.slice(-3).reverse()
        行.push('② 上一代最后交活（_工作史.jsonl 完-E，' + 交范围 + '，最近' + 选交.length + '条）:')
        if (!选交.length) 行.push('  - 缺[未]：_工作史.jsonl 里没有带结论的交活行 [源:' + 史路 + ' 读不到或无记录]')
        for (const x of 选交) {
          const 号 = x.编号 || ((x.结论.match(/^(完[-－][^:：\s]+)/) || [])[1] || '').replace(/^完[-－]\s*/, '')
          const 文 = x.结论.replace(/^完[-－][^:：\s]*[:：]?\s*/, '')
          行.push('  - 完-' + (号 || '?') + ' · ' + (x.助手 || '?') + ' · ' + String(x.ts).replace('T', ' ').slice(0, 16) + ' · ' + 截(文, 64) + ' [源:_工作史.jsonl L' + x.行号 + ']')
        }

        // ③ 未处理意见 / 在办：意· 全量（含在办）+ 未过期 领- 按编号去重；最老 3 条 = 按标签存序前 3 条不在办的 意·。
        const now秒 = Math.floor(Date.now() / 1000)
        const 意们 = []
        const 计实体 = new Map()
        for (const e of 全部) {
          const ts = (e.tags || []).map(String)
          for (const t of ts) {
            if (!t.startsWith('意·')) continue
            const m = /^意·[^·]*·[^·]*·([\s\S]*)$/.exec(t)
            const 文 = m ? m[1] : t.slice(2)
            意们.push({ 实体: String(e.id), 标签: t, 文, 编号: 公共短号(t, 'E') })
            计实体.set(String(e.id), (计实体.get(String(e.id)) || 0) + 1)
          }
        }
        const 在办集 = new Set()
        for (const e of 全部) {
          for (const t of (e.tags || []).map(String)) {
            const m = /^领[-－]\s*([^:：]+)[:：]\s*(\d{6,})/.exec(t)
            if (m && Number(m[2]) > now秒) 在办集.add(m[1].trim())
          }
        }
        const 计源 = [...计实体.entries()].map(([id, n]) => id + '×' + n).join('、') || '无'
        行.push('③ 箱: 意· ' + 意们.length + '条（在办领- ' + 在办集.size + '条，未过期按编号去重） [源:实体 ' + 计源 + ' 标签 意·；活实体 领- 标签]')
        const 最老 = 意们.filter((x) => !在办集.has(x.编号)).slice(0, 3)
        if (!最老.length) {
          行.push('  - 最老: 无未办意见（意· ' + 意们.length + '条' + (在办集.size ? '，均在办' : '') + '） [源:实体 ' + 计源 + ' 标签 意·]')
        } else {
          for (const x of 最老) 行.push('  - ' + x.编号 + ' · ' + x.实体 + ' · ' + 截(x.文, 36) + ' [源:实体 ' + x.实体 + ' 标签 意·]')
        }

        // ④ 关键入口/路径：从本工位实体的出链/入链里现找 路径·/工具箱·/须知·/规矩·/判据·/索引·/工具图· 类实体，不写死 id。
        const 入口候 = []
        const 见 = new Set()
        for (const l of (我.links || [])) {
          const to = 链目标(l)
          const t = byId.get(to)
          if (!t || 是过程(t) || 见.has(to)) continue
          if (!/^(路径|工具箱|须知|规矩|判据|索引|工具图)[·:：]/.test(to)) continue
          见.add(to)
          入口候.push({ id: to, 源: '链 ' + 我id + '→' + 链种类(l) })
        }
        for (const e of 全部) {
          if (是过程(e)) continue
          for (const l of (e.links || [])) {
            if (链目标(l) !== 我id) continue
            const from = String(e.id)
            if (!/^(路径|工具箱|须知|规矩|判据|索引|工具图)[·:：]/.test(from) || 见.has(from)) continue
            见.add(from)
            入口候.push({ id: from, 源: '链 ' + from + '→' + 我id + '(' + 链种类(l) + ')' })
          }
        }
        const 入口序 = (id) => (/^路径[·:：]/.test(id) ? 0 : /总目录/.test(id) ? 1 : /^须知[·:：]/.test(id) ? 2 : /^工具箱[·:：]/.test(id) ? 3 : 4)
        入口候.sort((x, y) => 入口序(x.id) - 入口序(y.id))
        const 入口 = 入口候.slice(0, 5)
        行.push('④ 关键入口/路径: ' + (入口.length
          ? 入口.map((x) => x.id + '[源:' + x.源 + ']').join(' · ')
          : '缺[未]：该工位实体上没挂 路径/工具箱/须知 类链 [源:实体 ' + 我id + ' links]'))

        // 2026-12-20 E155345：世界OS 入口进交接单——原来只在 wire_ask 里，新助手冷启找不到。
        const os实体 = 全部.find((e) => String(e.id) === '世界OS·初阶' || (e.tags || []).map(String).includes('世界操作系统'))
        if (os实体) {
          const ots = (os实体.tags || []).map(String)
          const 入 = 标签值(ots, /^入口[:：]\s*/)
          const 手 = 标签值(ots, /^手册[:：]\s*/)
          const 序 = 标签值(ots, /^操作序[:：]\s*/)
          行.push('世界OS: ' + os实体.id + '｜入口: ' + 截(入 || 'wire_ask {问:"世界OS由哪些部件组成"}', 50)
            + (手 ? '｜手册 ' + 截(手, 24) : '') + (序 ? '｜操作序 ' + 截(序, 40) : '')
            + '｜点火 sf_os_tick｜现态 wire_ask 问「世界OS现在什么状态」 [源:实体 ' + os实体.id + ' 标签 入口/手册/操作序]')
        }

        // ⑤ 近期账/交接实体指针：交接·（id 含本工位名，新的在前）→ 本工位 contains 的 账/索引/需求/做成/发现 → 其它 id 含工位名的同类。
        const 指针 = []
        const 见2 = new Set()
        const 加针 = (id, 源) => {
          const t = byId.get(id)
          if (!t || 是过程(t) || 见2.has(id)) return
          if (!/^(交接|账|索引|需求|做成|发现)[·:：]/.test(id)) return
          见2.add(id)
          指针.push({ id, 源 })
        }
        const 期降 = (x, y) => (日期(y) > 日期(x) ? 1 : 日期(y) < 日期(x) ? -1 : (String(x) < String(y) ? -1 : String(x) > String(y) ? 1 : 0))
        const A = 全部.filter((e) => /^交接[·:：]/.test(String(e.id)) && String(e.id).includes(短) && !是过程(e))
          .map((e) => String(e.id)).sort(期降)
        for (const id of A) 加针(id, '实体 ' + id + ' 前缀交接·含工位名')
        const B = []
        for (const l of (我.links || [])) {
          const to = 链目标(l)
          if (链种类(l) === 'contains' && /^(账|索引|需求|做成|发现)[·:：]/.test(to)) B.push(to)
        }
        B.sort(期降)
        for (const id of B) 加针(id, '链 ' + 我id + '→contains')
        const C = 全部.filter((e) => {
          const id = String(e.id)
          return id.includes(短) && /^(账|索引|需求|做成|发现)[·:：]/.test(id) && !是过程(e)
        }).map((e) => String(e.id)).sort(期降)
        for (const id of C) 加针(id, '实体 ' + id + ' 含工位名')
        const 针 = 指针.slice(0, 5)
        行.push('⑤ 近期账/交接指针: ' + (针.length
          ? 针.map((x) => x.id + '[源:' + x.源 + ']').join(' · ')
          : '缺[未]：世界无相关 交接·/账· 实体 [源:world.list 活实体 id 前缀]'))

        行.push('口径: 只读现算；意·=未结意见全量(含在办)；最老=按标签存序前3条不在办；在办=未过期领-按编号去重；指针取 交接·优先→本工位contains→含工位名 前5。')
        const 文本 = 行.slice(0, 15).join('\n')
        return { ok: true, dir, 工位: 我id, 行数: 行.length, 文本 }
      },
    }],
  }
}

export default createFeature
