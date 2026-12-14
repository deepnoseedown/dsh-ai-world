// 子功能：名册（Agent Team 的 roster 那一半，搬进世界）
// 为什么要有：跨任交接时，"现在谁手上拿着哪张单、几点到期"没人答得出来——榜上只有标签，
//   工作史里只有流水。这个工具把两者合起来，一句话答。
// 契约 v1：只读（world 是 readOnlyView），不给 ctx；装：subfeature {act:"install", 名:"名册", 模块:"roster.mjs"}
import { readFileSync } from 'node:fs'
import { 算箱 } from './box.mjs'

export const needs = ['moduleUrl', 'defaultDir', 'worldFor']

const 编号of = (t) => String(t).replace(/^(待|领|完)[-－]\s*/, '').split(/[:：]/)[0].trim()
// BH1：域的六类（按子系统，不按活的性质）。域是派生的，不建存储；工位用 专长域:<六类之一> 标注入驻方向。
//   老标签 专长:<方法名>（事实核对/攻击视角…）照读：方法是方法，不是域，靠下面这张映射兜底。
// 【2026-12-13 lead7】第七域「解释器」：工位区立起来后，内核/验收/库文档/世界桥/派活 五个位都挂这一域。
//   不认它的话，归域() 会把「专长域:解释器」兜底成 派活，名册上五个位全显示派活——入住的人看不出自己归哪条线。
const 六域 = ['程序', '知识段', '壳网', '派活', '布局', '验证账', '解释器']
const 归域 = (s) => {
  const t = String(s || '').trim()
  if (六域.includes(t)) return t
  if (/^解释器|main\.c|qiyuan/.test(t)) return '解释器'
  if (/派活|名册|意见箱|租约|编号|工位/.test(t)) return '派活'
  if (/事实核对|审计|攻击|验|裁定|settle|attest/i.test(t)) return '验证账'
  if (/读世界|世界|知识|抽取|准入|段|标签/.test(t)) return '知识段'
  if (/变异|程序|场|力晶|库/.test(t)) return '程序'
  if (/布局|坐标|place|格/i.test(t)) return '布局'
  if (/壳网|派生|导入/.test(t)) return '壳网'
  return '派活'
}
const 租约 = (t) => {
  const m = /^领[-－]\s*([^:：]+)[:：]\s*(\d{6,})(?:[:：]([\s\S]*))?$/.exec(String(t))
  return m ? { 编号: m[1].trim(), 截止: Number(m[2]), 余下: (m[3] || '').trim() } : null
}

export function createFeature(host) {
  const 世界 = async (dir) => {
    const mods = { world: await import(host.moduleUrl('world.mjs')) }
    return host.worldFor(dir, mods)
  }
  // 「谁」只在工作史里：领取那一刻记的一行 动作:领。同编号取最后一条。
  const 读史 = (dir) => {
    const m = new Map()
    let 行 = []
    try { 行 = readFileSync(String(dir) + '/_工作史.jsonl', 'utf8').split(/\r?\n/).filter(Boolean) } catch (error) { return m }
    for (const l of 行) {
      try {
        const r = JSON.parse(l)
        if (r && r.编号 && r.助手) m.set(String(r.编号).toUpperCase(), String(r.助手))
      } catch (error) { /* 坏行跳过 */ }
    }
    return m
  }

  // 对账：世界有两本账——工作史（谁领了什么）与榜上标签（什么还没交）。
  //   2026-12-12 第5任：这两本账从来没比过。第一次比就抓到 A20——史里领了、榜上单没了、也没有回收。
  //   这就是"两条路走到同一个形状"之后的第一个自然产物：**两份账互为判据**，不用再等谁想起来。
  const 读史明细 = (dir) => {
    const m = new Map()
    let 行 = []
    try { 行 = readFileSync(String(dir) + '/_工作史.jsonl', 'utf8').split(/\r?\n/).filter(Boolean) } catch (error) { return m }
    for (const l of 行) {
      try {
        const r = JSON.parse(l)
        const 号 = String(r && r.编号 || '').toUpperCase()
        if (!号) continue
        m.set(号, { 动作: String(r.动作 || (r.结论 ? '交' : '?')), ts: String(r.ts || '') })
      } catch (error) { /* 坏行跳过 */ }
    }
    return m
  }
  return {
    name: 'roster',
    version: 2,
    tools: [{
      name: 'sf_roster',
      description: '看任务名册（只读）：各工位上还挂着哪些 待-、哪些 领- 被人拿着、几点到期、谁拿的。',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '世界存档目录，默认工作区' },
          limit: { type: 'number', description: '每类最多回几条，默认 50' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const dir = String(a.dir || '').trim() || host.defaultDir()
        if (!dir) return { ok: false, error: '没有世界目录（传 dir）' }
        const world = await 世界(dir)
        const t0 = Date.now()
        const 史 = 读史(dir)
        const now秒 = Math.floor(Date.now() / 1000)
        const 待领 = []
        const 在做 = []
        const 名册 = []
        const 域计 = new Map()
        let 工位数 = 0
        let 退役数 = 0   // 【2026-12-14 lead8】解释器4/5 撤位后标 退役:，名册不该再把它们列成现役
        for (const e of (world.list() || [])) {
          if (!e || e.removed) continue
          const ts = (e.tags || []).map(String)
          if (!ts.includes('子榜')) continue
          // 退役标记的实际写法是 `状态:已退役 2026-12-14 三工位改版`（解释器4/5）。
          //   ⚠ 只认「标签开头就是退役/状态:已退役」，否则解释器0 那条「结构2:…4世界桥与5派活已退役」
          //   会把在任的领导位也判成退役（实测第一次就误伤，名册少了 0 号）。
          if (ts.some((t) => /^(状态[:：]\s*)?已退役|^退役(?:$|[:：])/.test(t))) { 退役数 += 1; continue }
          工位数 += 1
          // 名册不是从任务算出来的，是工位上本来就写着的：常驻:<名> + 专长:<说明>。
          //   2026-12-12 用户纠正：团队一般固定 6 个子代理、不是一聊就丢；所以他们"在不在"应该读这里，
          //   而不是去猜工作史。心跳能答"还活着吗"，这张表只能答"这个人存在、专长是什么"——后一半就够交接用。
          const 常驻 = (ts.find((t) => /^常驻[:：]/.test(t)) || '').replace(/^常驻[:：]\s*/, '').trim()
          // ③ BH1：先读 专长域:<六类>；老 专长:<方法名> 照读但按方法映射兜底（事实核对是方法，不是域）。
          const 域原 = ((ts.find((t) => /^专长域[:：]/.test(t)) || '').replace(/^专长域[:：]\s*/, '').trim()
            || (ts.find((t) => /^专长[:：]/.test(t)) || '').replace(/^专长[:：]\s*/, '').trim())
          const 域名 = 归域(域原)
          // 【2026-12-13 lead7】工位的「包」入口：文件/工具箱/设计稿只能靠标签塞路径，入住的人不知道先读哪份。
          //   规约：子榜实体上一条 包:<实体 id 或相对路径>；名册原样带回，缺了就是 null（不猜）。
          const 包 = (ts.find((t) => /^包[:：]/.test(t)) || '').replace(/^包[:：]\s*/, '').trim() || null
          名册.push({ 工位: String(e.id), 常驻: 常驻 || null, 专长域: 域名, 专长原文: 域原 || null, ...(包 ? { 包 } : {}) })
          // ② BH1：按域计——各域手上（领-）/待办（待-）各几条。域来自工位标注，派生量，不落存储。
          域计.set(域名, 域计.get(域名) || { 待: 0, 领: 0 })
          for (const t of ts) {
            if (/^待[-－]/.test(t)) {
              域计.get(域名).待 += 1
               const 编号 = 编号of(t)
              待领.push({ 工位: String(e.id), 编号, 余下: String(t).replace(/^(待|领)[-－]\s*/, '').replace(/^([^:：]+)[:：]?\s*/, '').trim(), 谁: 史.get(编号.toUpperCase()) || null })
            } else if (/^领[-－]/.test(t)) {
              域计.get(域名).领 += 1
              const L = 租约(t)
              在做.push({
                工位: String(e.id), 编号: L ? L.编号 : 编号of(t),
                谁: 史.get(编号of(t).toUpperCase()) || null,
                余下: L ? L.余下 : '',
                到期: L ? L.截止 : null,
                剩余秒: L ? L.截止 - now秒 : null,
                过期: L ? (L.截止 - now秒) <= 0 : null,
              })
            }
          }
        }
        const limit = Math.max(1, Math.min(200, Math.trunc(Number(a.limit)) || 50))
        // 在做＝全世界未过期的 领-E（不再依赖子榜上的 待-/领-）
        // 【2026-12-13 lead7】「在做」原来 工位 恒为 null：租约里写的是助手名（isolated-link / lead7），
        //   没人把它对回工位，于是名册上永远看不出「哪张单压在哪个位」。这里建三路对照：
        //   工位 id、去掉 子榜· 的短名、该位的 常驻 名——三条都认。
        const 工位名表 = new Map()
        for (const g of 名册) {
          工位名表.set(String(g.工位), g.工位)
          工位名表.set(String(g.工位).replace(/^子榜[·.]\s*/, ''), g.工位)
          if (g.常驻) 工位名表.set(String(g.常驻), g.工位)
        }
        for (const e of (world.list() || [])) {
          if (!e || e.removed) continue
          for (const t of (e.tags || []).map(String)) {
            const L = 租约(t)
            if (!L || !/^E\d{6}$/.test(L.编号)) continue
            if (L.截止 - now秒 <= 0) continue
            const 余 = String(L.余下 || '')
            // 写域/依赖挂在租约尾巴上（｜写:…｜依:…）
            const 找 = (re) => (re.exec(余) || [])[1] || null
            const 净余 = 余.replace(/｜写:[^｜]*/g, '').replace(/｜依:[^｜]*/g, '').trim()
            const 谁名 = (余.split(/[:：]/)[0] || '').trim()
            // 助手名允许带位前缀（「工位2·slim-577」），先整名对、再按 · 前的位名对。
            // 署名里的 · 会被 作者署名() 换成 _（标签分隔符），所以前缀切分要把 _ 也算上：
            //   「工位2·scan」进标签后是「工位2_scan」，不切 _ 就永远对不回工位。
            const 工位 = 工位名表.get(谁名) || 工位名表.get(String(谁名).split(/[·._]/)[0]) || null
            在做.push({
              实体: String(e.id), 工位, 编号: L.编号,
              谁: 谁名 || null,
              余下: 净余.split(/[:：]/).slice(1).join(':').trim(),
              写域: 找(/｜写:([^｜]*)/), 依赖: 找(/｜依:([^｜]*)/),
              到期: L.截止, 剩余秒: L.截止 - now秒, 过期: false,
            })
          }
        }
        // 同一编号会被两条路各记一次：去重，优先带「实体」的
        在做.sort((x, y) => (y.实体 ? 1 : 0) - (x.实体 ? 1 : 0))
        // 箱汇总数全量 意·（含在办）；与 sf_意见箱 的差＝在办
        const 箱数 = { 解释器: 0, 世界侧: 0 }
        for (const e of (world.list() || [])) {
          if (!e || e.removed) continue
          for (const t of (e.tags || []).map(String)) {
            if (!t.startsWith('意·')) continue
            const cm = /^意·[^·]*·[^·]*·([\s\S]*)$/.exec(t)
            if (cm) 箱数[算箱(cm[1], String(e.id), String(e.type || ''))] += 1
          }
        }
        const 见号 = new Set()
        const 在做唯一 = 在做.filter((x) => {
          const k = String(x.编号)
          if (见号.has(k)) return false
          见号.add(k)
          return true
        })
        return {
          ok: true,
          dir,
          耗时ms: Date.now() - t0,
          工位数, 退役位: 退役数,
          在做: 在做唯一.slice(0, limit),
          名册: 名册.slice(0, limit),
          // 【2026-12-13 第6任】待办已废：待领/域计/按域计 三样恒为 0，删掉不留假字段。
          合计: { 在做: 在做唯一.length },
          箱汇总: Object.entries(箱数).map(([k, v]) => k + ' ' + v).join(' · '),
          口径: '队列＝意见箱（待办已废）：在做＝全世界未过期的 领-E，按编号去重；「谁」取自租约里的助手段。只读，不判断对错。',
        }
      },
    }, {
      name: 'sf_reconcile',
      description: '两本账对账（只读）：工作史 vs 榜上标签。报「只领未还／有完无史／领-过期未回收／待-无实体」四类。',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '世界存档目录，默认工作区' },
          limit: { type: 'number', description: '每类最多回几条，默认 20' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const dir = String(a.dir || '').trim() || host.defaultDir()
        if (!dir) return { ok: false, error: '没有世界目录（传 dir）' }
        const world = await 世界(dir)
        const t0 = Date.now()
        const 史 = 读史明细(dir)
        const now秒 = Math.floor(Date.now() / 1000)
        // 短号：与 index.js:52 / inbox.mjs 同算法（FNV-1a → E+6）。三处必须同源，否则对不上号。
        const 短号 = (t) => {
          let h = 0x811c9dc5
          for (const ch of String(t || '')) { h ^= ch.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0 }
          return 'E' + String(h % 1000000).padStart(6, '0')
        }
        const 意号 = new Set()      // 还在箱里的意见短号（领了但没过期时 意· 也还在）
        const 领E = []              // {实体, 编号, 截止, 过期}
        const 完E = new Set()
        const 完文 = []
        // 语言缺口＝「解释器」箱条数（吾语转正的 KPI，降一条是修一条）
        let 语言缺口 = 0
        for (const e of (world.list() || [])) {
          if (!e || e.removed) continue
          const id = String(e.id)
          for (const t of (e.tags || []).map(String)) {
            if (/^意[·:：]/.test(t)) {
              意号.add(短号(t))
              const cm = /^意·[^·]*·[^·]*·([\s\S]*)$/.exec(t)
              if (cm && 算箱(cm[1], id, String(e.type || '')) === '解释器') 语言缺口 += 1
            } else if (/^领[-－]/.test(t)) {
              const L = 租约(t)
              if (L && /^E\d{6}$/.test(L.编号)) 领E.push({ 实体: id, 编号: L.编号, 截止: L.截止, 过期: L.截止 - now秒 <= 0 })
            } else if (/^完[-－]/.test(t)) {
              完E.add(编号of(t))
              完文.push({ 工位: id, 文本: String(t) })
            }
          }
        }
        // 结论质量：种子 出厂·140条.md L1003–1013「对账越紧，假账越纯」——
        //   两本账（史 vs 榜）平了，不等于结论能当判据。这里只量一件事：结论里有没有**可复算的数**或**可查的址**。
        const 有址 = (s) => /(\.md|\.mjs|\.wu|\.js|\.jsonl|\.json|index\.js|:\d+|L\d+|第\d+行)/.test(s)
        const 质 = { 可复算: [], 可查址: [], 只有断言: [] }
        for (const x of 完文) {
          const 体 = String(x.文本).replace(/^完[-－]\s*[^:：]*[:：]?\s*/, '')
          // 【2026-12-14 lead8】36 字是随手填的，比交活上限 80 还短一半：结论被腰斩后想看清得再去 source，
          //   多花一趟。改成 80，与口径同宽（交活 ≤80），不新增调用。
          const 标 = { 工位: x.工位, 结论: 体.slice(0, 80) }
          if (/\d/.test(体)) 质.可复算.push(标)
          else if (有址(体)) 质.可查址.push(标)
          else 质.只有断言.push(标)
        }
        // ① 领后无痕：史里领过 E 号，全世界既无同号 意· 也无 完-E（单丢了）
        const 领后无痕 = []
        for (const [号, v] of 史) {
          if (v.动作 !== '领') continue
          if (!/^E\d{6}$/.test(号)) continue
          if (意号.has(号) || 完E.has(号)) continue
          领后无痕.push({ 编号: 号, 领于: v.ts })
        }
        // ② 有完无史：完- 有、工作史没有 ⟹ 两次写入之间崩了（应当恒 0）
        const 有完无史 = [...完E].filter((号) => !史.has(号))
        // ③ 逾期未回箱：租约过期了同号 意· 还在 ⟹ 三处扫描漏了一次（应当恒 0，tick 会补）
        const 逾期未回箱 = 领E.filter((x) => x.过期 && 意号.has(x.编号)).map((x) => ({ 实体: x.实体, 编号: x.编号, 剩余秒: x.截止 - now秒 }))
        // ④ 孤儿租约：领-E 在、同号 意· 没了、也没有 完-E ⟹ 意见被永久隐藏（最危险的一类）
        const 孤儿租约 = 领E.filter((x) => !意号.has(x.编号) && !完E.has(x.编号)).map((x) => ({ 实体: x.实体, 编号: x.编号, 剩余秒: x.截止 - now秒 }))
        // ⑤ 【2026-12-13 第6任·种子警告「加规→生新乱」】规矩只加一条（结前必须交），旁边不放第二条闸；
        //   用测量盯住绕过口：工作史里 结·未交 的条数。这个数一涨，说明有人在绕交活——那时该改流程，不是再加闸。
        let 未交结 = 0
        try {
          const 行 = readFileSync(String(dir) + '/_工作史.jsonl', 'utf8').split(/\r?\n/).filter(Boolean)
          for (const l of 行) {
            try { const r = JSON.parse(l); if (r && String(r['动作']) === '结·未交') 未交结 += 1 } catch (error) { /* 坏行跳过 */ }
          }
        } catch (error) { /* 没史文件就不报 */ }
        const lim = Math.max(1, Math.min(100, Math.trunc(Number(a.limit)) || 20))
        return {
          ok: true, dir,
          耗时ms: Date.now() - t0,
          领后无痕: 领后无痕.slice(0, lim),
          有完无史: 有完无史.slice(0, lim),
          逾期未回箱: 逾期未回箱.slice(0, lim),
          孤儿租约: 孤儿租约.slice(0, lim),
          合计: { 领后无痕: 领后无痕.length, 有完无史: 有完无史.length, 逾期未回箱: 逾期未回箱.length, 孤儿租约: 孤儿租约.length },
          未交结,
          语言缺口,
          结论质量: {
            可复算: 质.可复算.length, 可查址: 质.可查址.length, 只有断言: 质.只有断言.length,
            只有断言的样本: 质.只有断言.slice(0, 5),
            口径: '可复算＝结论里带数字（能被人重算一遍）；可查址＝带文件/行号（能去翻）；只有断言＝两者都没有，只能信。',
          },
          口径: '待办已废（2026-12-13）：队列＝意见箱。四类＝领后无痕（史里领过E、箱里没意见也没完）／有完无史（半写）／逾期未回箱（过期租约没清）／孤儿租约（租约在、意见没了——永久隐藏）。短号与 index.js、inbox.mjs 同算法。'
            // s2 实测：领后无痕只数 E 号，老编号（Z1/T70/AU1/R6*…）不在口径内——它们的领-是待办时代的，别拿这个数当全量。
            + '⚠ 只数 E 号：老编号（Z1/T70/AU1/R6* 等）的领-行不在本口径内。',
        }
      },
    }],
  }
}
