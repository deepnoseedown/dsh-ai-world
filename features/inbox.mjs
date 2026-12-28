// 子功能：意见箱（AV1）—— 让队列一眼能看：总数/分类/建议工位/最老 5 条；可选 分派 只打印建议单。
// 为什么要有：意见箱里 30+ 条没人看得见（用户不知道有这么多），而处置办法本来就写在类别里。
// 契约：纯读（world 只读视图），不派活、不写世界；分派 只打印"该转成什么 待- 单"，落地由领导者做。
// 【默认只回 5 条可派】（BA1）一轮最多领 5 条——不是防偷懒，是让判据在 5 条内撞出来；
//   批量会把一个错误一次摊到几十条上（第六代就是这么把 28 段白结的）。要更多得显式传 limit（上限 20）。
// 装：subfeature {act:"install", 名:"inbox", 模块:"inbox.mjs"}
export const needs = ['moduleUrl', 'defaultDir', 'worldFor']

import { readFileSync } from 'node:fs'
import { 算域, 算箱, 短号 as 公共短号 } from './box.mjs' 

// 类别 → 工位（只建议，不自动派）：坏→1、缺→3、难用→4、其他→7
const 工位表 = { 坏: '1', 缺: '3', 难用: '4', 其他: '7' }

// 【2026-12-15 lead9·意见箱升级：自动归类 / 自动去重 / 自动过期】
//   用户判据：「任务箱其实是一个自动打标签机器……意见箱不能只是一个功能，应该是一个完善的程序，
//   可以不断升级的程序。」三件事都放在这里，规则集中、可单点改，不再散在 index.js 各处。
//
// ① 自动归类：意见正文自带类前缀（`解释器:` / `基建债:` / `收尾:` / `验行号闸:` …）就取它当类；
//    没有前缀才退回 算箱() 的启发式。这样「解释器:」与「解释器0:」不会再被前两字切成两类。
const 类前缀 = (文) => {
  const m = /^\s*([\u4e00-\u9fa5A-Za-z0-9]{2,8})\s*[:：]/.exec(String(文 || ''))
  return m ? m[1] : ''
}

// ② 自动去重：同一条知识常被挂两处（plugin-audit + 某工位板）。指纹只取「正文去掉前缀后」的
//    归一化结果，同内容不同挂点 → 同一指纹。只**标注**重复，不删——删要人点头。
const 指纹 = (文) => String(文 || '')
  .replace(/^[\u4e00-\u9fa5A-Za-z0-9]{2,8}\s*[:：]\s*/, '')   // 去类前缀
  .replace(/[\s，。；、：:·,.;]/g, '')
  .slice(0, 60)

// ③ 自动过期：正文里点名了一个已交活的编号（`E123456` 且榜上有 完-E123456）→ 视为「已做」。
//    只从队列里隐去并单列，不删标签（证据还在）。
const 提号 = (文) => {
  const m = String(文 || '').match(/E(\d{6})/g) || []
  return m.map((x) => x.slice(1))
}

export function createFeature(host) {
  const 世界 = async (dir) => {
    const mods = { world: await import(host.moduleUrl('world.mjs')) }
    return host.worldFor(dir, mods)
  }
  return {
    name: 'inbox',
    version: 1,
    tools: [{
      name: 'sf_inbox',
      description: '意见箱（只读）：报总数与按类别（缺/坏/难用/其他）分、每类建议工位（坏→1 缺→3 难用→4 其他→7，只建议不派）、最老 5 条（实体 id + 意见前 30 字，传 全文:true 给全文）；可选 分派:{编号或片段,工位} 仅打印该转成什么 待-<编号> 单，不写世界。',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '世界存档目录，默认工作区' },
          limit: { type: 'number', description: '最老几条，默认 5' },
          全文: { type: 'boolean', description: 'true = 每条给意见全文，不再截到 30 字（默认截断会逼人去 wire_source 实体，多花一趟）' },
          箱: { type: 'string', enum: ['解释器', '吾语', '插件底', '数据'], description: '只回这一箱（箱=交给谁，与域正交）：解释器=要人转给解释器维护助手｜吾语=要熟吾语程序的人｜插件底=要能手改 index.js/wire/features 的人｜数据=标签/出处/文档/坐标。不给=全给' },
          线: { type: 'string', enum: ['语言', '场程序', '未分线'], description: '只在 吾语 箱里有意义：语言=改 main.c/库/三件套 才解决（归解释器侧）｜场程序=改 progs/*.wu 或世界实体才解决（归世界侧）｜未分线=还没打 线: 标签的。绑定写法：实体上 线:语言 管该实体全部意见，线:语言·E123456 只绑那一条' },
          工位: { type: 'string', description: '只看落到这个工位筐里的（如 "7" / "工位7" / "子榜·工位7" / "解释器5"）。每个工位面前一个筐：接单的人先取自己的筐，再动别的。不给=全给' },
          create: { type: 'boolean', description: 'true 且 确认:true 时把选中的那条意见真的挂成 待-<编号> 单（编号=意见短哈希 E+6 位，被占用就顺延）；不给 确认 只打印预览' },
          确认: { type: 'boolean', description: 'create 写世界的身份闸：只认布尔 true' },
          分派: {
            type: 'object',
            properties: {
              编号或片段: { type: 'string', description: '编号（如 AV1）或意见里的片段' },
              工位: { type: 'number', description: '指定工位（不给就按类别建议）' },
            },
            additionalProperties: false,
          },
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
        // 标签形态：意·<助手短名>·<类别>·<≤40字意见>；类别缺失/不认识的按「其他」。
        let 列 = []
        // 【2026-12-13 第6任·时效】日<E号>:<unix秒> 是写入时盖的戳（原本世界不存时间戳）。
        //   有戳的按戳排，没戳的（老意见）ts=0 排最前——它们确实更老。
        const 日表 = new Map()
        let 序 = 0
        for (const e of (world.list() || [])) {
          if (!e || e.removed) continue
          const ts = (e.tags || []).map(String)
          for (const t of ts) {
            const dm = /^日(E\d{6}):(\d+)$/.exec(t)
            if (dm) { 日表.set(dm[1], Number(dm[2])); continue }
            const m = /^意[·:：]([^·:：]+)[·:：]([^·:：]*)[·:：]([\s\S]*)$/.exec(t)
            if (!m) continue
            const 类别原文 = String(m[2] || '').trim()
            const 类别 = 工位表[类别原文] ? 类别原文 : '其他'
            列.push({ 序: 序++, 实体: String(e.id), 类型: String(e.type || ''), 助手: m[1].trim(), 类别, 意见: String(m[3] || '').trim(), 标签: t })
          }
        }
        // ② BE1：箱里过滤在办——每条 意· 算同一个短哈希 E+6；存在未过期 领-E<号> 的就跳过不显示，单独报「在办 N 条」。
        //   实现来自 box.mjs 的 短号（全仓唯一一份），不再就地抄。
        const 箱短号 = (t) => 公共短号(t, 'E')
        // 按 日 戳排序：老意见（无戳）在前，新意见在后；同戳保持原顺序（Array.sort 稳定）。
        列.sort((a, b) => (日表.get(箱短号(a.标签)) || 0) - (日表.get(箱短号(b.标签)) || 0))
        const 在办号 = new Set()
        for (const e of (world.list() || [])) {
          if (!e || e.removed) continue
          for (const t of (e.tags || []).map(String)) {
            const m2 = /^领[-－]\s*(E\d{6})[:：]\s*(\d{6,})/.exec(t)
            if (m2 && Number(m2[2]) * 1000 > Date.now()) 在办号.add(m2[1])
          }
        }
        const 显示列 = 列.filter((x) => !在办号.has(箱短号(x.标签)))
        const 在办数 = 列.length - 显示列.length
        列 = 显示列
        // 【2026-12-15 lead9·升级②③】自动归类（类前缀）+ 自动去重（指纹）+ 自动过期（点名号已完）
        //   ① 类：有前缀用前缀，没有才用原类别
        //   ② 去重：同指纹多条 → 保留最早一条，其余进 重复 清单（不删标签）
        //   ③ 过期：正文点的 E 号已经有 完-E → 进 已做 清单，从队列隐去
        for (const x of 列) {
          const p = 类前缀(x.意见)
          if (p) x.类 = p
          x.指纹 = 指纹(x.意见)
        }
        const 完号集 = new Set()
        // 【2026-12-15 lead9·转单不算做完】`转-E<号>` 是「推给别人」，不能进 完号集，
        //   否则「已做」这条规则会把转出去的单也当成做完了。
        const 转号集 = new Set()
        for (const e of (world.list() || [])) {
          if (!e || e.removed) continue
          for (const t of (e.tags || []).map(String)) {
            const m4 = /^完[-－]\s*E(\d{6})/.exec(t)
            if (m4) 完号集.add(m4[1])
            const m5 = /^转[-－]\s*E(\d{6})/.exec(t)
            if (m5) 转号集.add(m5[1])
          }
        }
        const 已做 = []
        const 去重后 = []
        const 见指纹 = new Map()   // 指纹 → 代表条
        const 重复 = []
        for (const x of 列) {
          const 已做号 = 提号(x.意见).find((n) => 完号集.has(n))
          if (已做号) { 已做.push({ 编号: 已做号, 意见: x.意见.slice(0, 40) }); continue }
          const 代 = 见指纹.get(x.指纹)
          if (代) { 重复.push({ 重复于: 代.编号, 意见: x.意见.slice(0, 40) }); continue }
          x.编号 = 箱短号(x.标签)
          见指纹.set(x.指纹, x)
          去重后.push(x)
        }
        列 = 去重后
        // 【2026-12-14 lead8·解释器0 提议的收件规矩】拒-<编号>:<理由·归谁>
        //   拒不是不干，是把「该谁干」钉下来：①不是改 main.c/各种库sss 能解决的 → 指到具体位
        //   ②重复或已有答案 → 指原单号 ③形态不合理 → 给替代方案。
        //   拒过的从箱里隐去（不再回箱），30 天后自动回箱（没人接就得重新看见）。
        const 拒表 = new Map()   // E号 → {理由, 秒}
        for (const e of (world.list() || [])) {
          if (!e || e.removed) continue
          for (const t of (e.tags || []).map(String)) {
            const m3 = /^拒[-－]\s*(E\d{6})[:：]\s*(\d{6,})?[:：]?\s*([\s\S]*)$/.exec(t)
            if (m3) 拒表.set(m3[1], { 理由: String(m3[3] || '').trim(), 秒: Number(m3[2] || 0) })
          }
        }
        const 现在秒 = Math.floor(Date.now() / 1000)
        const 被拒 = []
        const 留列 = []
        for (const x of 列) {
          const 号 = 箱短号(x.标签)
          const r = 拒表.get(号)
          if (r && (!r.秒 || 现在秒 - r.秒 < 30 * 86400)) { 被拒.push({ 编号: 号, 意见: x.意见.slice(0, 40), 理由: r.理由 }); continue }
          留列.push(x)
        }
        列 = 留列
        // 【2026-12-13 lead7·解释器侧提的分线】吾语箱不拆箱，只加一条「线」：
        //   线:语言 = 改 main.c/各种库sss/三件套 才解决；线:场程序 = 改 progs/*.wu 或世界实体才解决。
        //   绑定方式二选一：实体上 线:<值> 管这个实体的全部意见；或 线:<值>·E<6位> 只绑那一条（同一实体挂多条意见时必须用后者）。
        const 线表 = new Map()   // 短号 → 线
        const 线粗 = new Map()   // 实体 → 线（粗粒度）
        for (const e of (world.list() || [])) {
          if (!e || e.removed) continue
          for (const t of (e.tags || []).map(String)) {
            const m = /^线[:：]\s*(语言|场程序)(?:\s*[·:：]\s*(E\d{6}))?$/.exec(t)
            if (!m) continue
            if (m[2]) 线表.set(m[2], m[1])
            else 线粗.set(String(e.id), m[1])
          }
        }
        for (const x of 列) x.线 = 线表.get(箱短号(x.标签)) || 线粗.get(x.实体) || null
        // 箱分布先按全量算（筛不筛都报），再按 箱 过滤
        // 【2026-12-14 lead8·两箱】解释器 / 世界侧；吾语·插件底·数据 降为标签，不再当箱。
        const 箱数 = { 解释器: 0, 世界侧: 0 }
        for (const x of 列) 箱数[箱(x)] += 1
        const 线数 = { 语言: 0, 场程序: 0, 未分线: 0 }
        for (const x of 列) if (箱(x) === '世界侧') 线数[x.线 || '未分线'] += 1
        const 箱名 = String(a['箱'] || '').trim()
        if (箱名 && !(箱名 in 箱数)) return { ok: false, dir, error: '箱 只认 解释器/世界侧（吾语·插件底·数据 已降为标签）', 箱汇总: Object.entries(箱数).map(([k, v]) => k + ' ' + v).join(' · ') }
        if (箱名) 列 = 列.filter((x) => 箱(x) === 箱名)
        const 线名 = String(a['线'] || '').trim()
        if (线名 && !['语言', '场程序', '未分线'].includes(线名)) return { ok: false, dir, error: '线 只认 语言 / 场程序 / 未分线', 线汇总: Object.entries(线数).map(([k, v]) => k + ' ' + v).join(' · ') }
        if (线名) 列 = 列.filter((x) => (x.线 || '未分线') === 线名)
        // 【2026-12-13 lead7·用户定】每个工位面前必须有一个筐，接单人只从自己的筐里取。
        //   入参宽容：7 / 工位7 / 子榜·工位7 / 解释器5 都认；比对用 建议工位 的全名。
        //   ⚠ 过滤放在这里会踩 TDZ（建议工位/工位全名 都在下面才初始化），所以只记下参数，真正过滤挪到工位全名定义之后。
        const 工位名 = String(a['工位'] || '').trim()
        const 全局列 = 列.slice()
        // ③ BD1：建议工位按实体类型优先：plugin-audit→7、（功能·* / type=feature）→7、section→3，其余再按类别映射。
        const 建议工位 = (x) => {
          // 【2026-12-13 第6任·建议工位跟着专长域走】原来按类别投（坏→1 缺→3 难用→4），
          //   与工位的 专长域 冲突：一条「知识段·缺」被建议给工位3（壳网），对口的人却是工位4。
          //   现在先按域映射到专长域对应的工位（1验证账 2程序 3壳网 4知识段 5布局 7派活），
          //   域判不出（罕见）才退回类别表。
          // 【2026-12-13 lead7】解释器区的六位立起来后，解释器箱不再投给世界侧派活位：
          // 【2026-12-14 lead8·解释器位瘦身】解释器5（派活）与解释器4（世界桥）撤位后，
          //   解释器箱的「收箱分单」移到世界侧派活位（工位7）；解释器侧只留 内核/库与索引/验收 三位。
          //   不能再写死指向 子榜·解释器5——那一撤，箱子就悬空了。
          if (x && 箱(x) === '解释器') return '子榜·工位7'
          const d = 域(x)
          const 域工位 = { 验证账: '1', 程序: '2', 壳网: '3', 知识段: '4', 布局: '5', 派活: '7' }
          if (域工位[d]) return 域工位[d]
          return 工位表[(x && x.类别) || '其他'] || '7'
        }
        const 建议依据 = (x) => {
          // 依据跟着新判据说：建议工位现在由「域」决定，回执就不再拿实体类型冒充理由。
          return '域:' + 域(x)
        }
        // 建议工位统一出「全名」：解释器箱给 子榜·解释器5，其余仍按 子榜·工位N。
        // ⚠ 用函数声明不用 const 箭头：工位过滤在它上面就要调它，const 会踩 TDZ（实测报
        //   "Cannot access '工位全名' before initialization"）。声明会提升。
        function 工位全名(x) {
          const w = 建议工位(x)
          return String(w).startsWith('子榜·') ? String(w) : '子榜·工位' + w
        }
        // 工位筐：到这里两个函数都已就绪，可以真过滤了（TDZ 顺序见上面两条注释）。
        if (工位名) {
          const 归一 = (s) => {
            const t = String(s || '').trim().replace(/\s+/g, '')
            if (!t) return ''
            if (/^子榜/.test(t)) return t
            if (/^\d+$/.test(t)) return '子榜·工位' + t
            if (/^(工位|解释器)\d+$/.test(t)) return '子榜·' + t
            return t
          }
          const 想 = 归一(工位名)
          列 = 列.filter((x) => 归一(工位全名(x)) === 想)
        }
        // 2026-12-20 E179564：工位视图的统计只算本筐；全局数另放 全局 块，不再把 本筐总数 与 全局箱汇总 混放。
        const 分类 = { 缺: 0, 坏: 0, 难用: 0, 其他: 0 }
        for (const x of 列) 分类[x.类别] += 1
        const 按前缀 = {}
        for (const x of 列) {
          const k = x.类 || '(无前缀)'
          按前缀[k] = (按前缀[k] || 0) + 1
        }
        const 域组 = new Map()
        for (const x of 列) {
          const d = 域(x)
          if (!域组.has(d)) 域组.set(d, { 域: d, 条数: 0, 类别: {} })
          const g = 域组.get(d)
          g.条数 += 1
          g.类别[x.类别] = (g.类别[x.类别] || 0) + 1
        }
        const 域明细 = [...域组.values()].sort((a, b) => b.条数 - a.条数)
        const 域汇总 = 域明细.map((g) => g.域 + ' ' + g.条数).join(' · ')
        const 本箱数 = { 解释器: 0, 世界侧: 0 }
        for (const x of 列) 本箱数[箱(x)] += 1
        const 本线数 = { 语言: 0, 场程序: 0, 未分线: 0 }
        for (const x of 列) if (箱(x) === '世界侧') 本线数[x.线 || '未分线'] += 1
        let 全局 = null
        if (工位名) {
          const g箱 = { 解释器: 0, 世界侧: 0 }
          for (const x of 全局列) g箱[箱(x)] += 1
          const g域 = new Map()
          for (const x of 全局列) {
            const d = 域(x)
            if (!g域.has(d)) g域.set(d, { 域: d, 条数: 0 })
            g域.get(d).条数 += 1
          }
          const g域明细 = [...g域.values()].sort((a, b) => b.条数 - a.条数)
          全局 = {
            未处理: 全局列.length,
            箱汇总: Object.entries(g箱).map(([k, v]) => k + ' ' + v).join(' · '),
            域汇总: g域明细.map((g) => g.域 + ' ' + g.条数).join(' · '),
            说明: '全局=未按工位切（箱/线过滤后）',
          }
        }
        // 域（BH1）按子系统六类（顶掉 BG1 的按活性质划分）：先看意见正文关键词，实体类型兜底；域是派生的，不落存储。
        // 用函数声明（hoisted）：域汇总在它上方就要调它，const 箭头会踩 TDZ。
        // 【2026-12-13 第6任·一份口径】域与箱的实现搬到 features/box.mjs，名册也要用——抄两份必然漂。
        //   这里保留函数声明（hoisted），因为箱汇总在它上方就要调它。
        function 域(x) {
          return 算域(x && x.意见, x && x.实体, x && x.类型)
        }
        // 【2026-12-13 第6任】箱＝「交给谁」，和域正交：域决定改哪份代码/守哪套口径，箱决定该谁动手。
        //   拆箱不拆存储：队列仍然只有 意· 一处，箱是读侧算出来的，44 条存量一个字节不改。
        //   优先级：解释器 > 吾语 > 插件底 > 数据——越靠前的技能越不可替代（解释器侧要人转，吾语要熟手）。
        function 箱(x) {
          return 算箱(x && x.意见, x && x.实体, x && x.类型)
        }
        // 【2026-12-13 用户问"每个工位面前有没有任务框"】给一个按工位切的视图：
        //   传 工位:7（或 子榜·工位7）只回该工位的条目；不传就全给。框是算出来的，不额外存标签。
        const 只要工位 = String(a['工位'] || '').trim()
        const 视图 = 只要工位 ? 列.filter((x) => String(工位全名(x)).includes(只要工位)) : 列
        const 工位组 = new Map()
        for (const x of 视图) {
          const w = 工位全名(x)
          if (!工位组.has(w)) 工位组.set(w, { 工位: w, 条数: 0, 依据: new Set() })
          const g = 工位组.get(w)
          g.条数 += 1
          g.依据.add(建议依据(x))
        }
        const 建议 = [...工位组.values()].map((g) => ({ 工位: g.工位, 条数: g.条数, 依据: [...g.依据].join('+') }))
        //【BA1】默认 5 条可派；给了 limit 按它（上限 20，超了截到 20 并说明）。
        const 默认条数 = 5
        const 硬上限 = 20
        const 要几 = Math.max(1, Math.min(硬上限, Math.trunc(Number(a.limit)) || 默认条数))
        //【2026-12-14 lead8】全文:true 时给整条意见：默认 30 字会逼调用方再 wire_source 一趟（多一次读取+多一次工具调用）。
        const 全文 = a['全文'] === true
        const 本轮 = 视图.slice(0, 要几).map((x) => ({
          实体: x.实体, 类别: x.类别, 域: 域(x), 箱: 箱(x),
          ...(x.线 ? { 线: x.线 } : {}),
          建议工位: 工位全名(x),
          ...(全文 ? { 意见: x.意见 } : { 意见前30: x.意见.slice(0, 30) }),
          // 【2026-12-14 lead8·用户判据】筐是「看」的地方，不是「存」的地方：一条活只有一个存放点＝
          //   那条 意· 所在的实体。领- 必须写回同一个实体，否则按「同实体同编号」配对不上，交活报无来源。
          //   所以每条回执直接附一条可跑的领单命令，功能 填本行的 实体，不填工位名（工位只是视图）。
          领取: 'wire_complain {功能:"' + x.实体 + '", 助手:"<工位N·名>", 意见:"领-' + 箱短号(x.标签) + '"}',
        }))
        const 还有 = Math.max(0, 视图.length - 本轮.length)
        const 截断 = Number(a.limit) > 硬上限 ? ('limit 最多 ' + 硬上限 + ' 条，已截到 ' + 硬上限) : null
        // ④ 分派：只算“该转成什么 待- 单”，一个字都不写世界。
        let 分派 = null
        const 参 = a['分派']
        if (参 && (String(参['编号或片段'] || '').trim() || Number(参['工位']) > 0)) {
          const 键 = String(参['编号或片段'] || '').trim()
          const 命中 = 键 ? 列.filter((x) => x.意见.includes(键) || x.实体.includes(键)) : []
          const 用 = 命中[0] || null
          const 编号像 = /^[A-Za-z]{1,4}\d{1,4}$/.test(键)
          const 工位 = Number(参['工位']) > 0 ? String(Math.trunc(Number(参['工位']))) : 建议工位(用 || { 类别: '其他' })
          const 编号 = 编号像 ? 键 : (用 ? '' : 键)
          const 结论 = (用 ? 用.意见 : 键).slice(0, 40)
          const 标签 = '待-' + (编号 || '<编号>') + ':' + 结论
          分派 = {
            命中: 命中.slice(0, 5).map((x) => ({ 实体: x.实体, 类别: x.类别, 意见: x.意见.slice(0, 40) })),
            建议工位: 工位全名(用 || { 类别: '其他' }),
            // 【2026-12-13】待办已废：分派不再产 待-，只产“谁去领、怎么领”。
            领取: 用 ? ('wire_complain {功能:"' + 用.实体 + '", 助手:"<名字>", 意见:"领-' + 用.意见.slice(0, 20) + '"}') : null,
            说明: '只打印；队列就是意见箱，接单人按片段领，不挂单（本工具不写世界）。',
          }
        }
        // ② BD1：create + 确认 才真挂 待-<编号>；编号=意见短哈希 E+6（与 领-E 同源，稳定），占用就顺延换号。
        //   ⚠ 子功能拿到的 world 是只读视图（index.js:7589-7602 readOnlyView）：写不了就退回成一条可直接跑的命令，别假装挂上了。
        let 创建 = null
        if (a.create === true) {
          const 参分 = a['分派'] || {}
          const 键分 = String(参分['编号或片段'] || '').trim()
          const 候选 = 键分 ? 列.filter((x) => x.意见.includes(键分) || x.实体.includes(键分)) : 列
          if (!候选.length) 创建 = { ok: false, error: 'create 没找到可挂的意见（给 分派:{编号或片段} 指一条）' }
          else if (候选.length > 1) 创建 = { ok: false, error: '命中 ' + 候选.length + ' 条，create 要唯一命中；给更具体的片段' }
          else {
            const 中 = 候选[0]
            const 工 = Number(参分['工位']) > 0 ? String(Math.trunc(Number(参分['工位']))) : 建议工位(中)
            const 榜名 = '子榜·工位' + 工
            let h = 0x811c9dc5
            // 【2026-12-13 lead7】create 的号必须与 领(index.js:8267)/结(:8701) 同源：那两处哈希的是整条 意· 标签。
            //   原来哈希 中.意见（正文），印出来的号 一律对不上 ⟹ 完-<印的号> 交活能过、结单必报「没有交活记录」，
            //   且同号 领-E 释放不掉，把全队 5 件在办额度占死。实测：正文 E026350 / 整标签 E745281。
            for (const ch of 中.标签) { h ^= ch.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0 }
            let 号 = 'E' + String(h % 1000000).padStart(6, '0')
            const 占用 = (n) => {
              for (const e of (world.list() || [])) {
                if (!e || e.removed) continue
                for (const t of (e.tags || []).map(String)) {
                  const m = /^(待|领|完)[-－]\s*([^:：]+)/.exec(t)
                  if (m && String(m[2]).trim() === n) return true
                }
              }
              return false
            }
            let 换号 = 0
            while (占用(号) && 换号 < 30) { 号 = 'E' + String((Number(号.slice(1)) + 1) % 1000000).padStart(6, '0'); 换号 += 1 }
            // 【2026-12-13 第6任·用户裁定】待办机制取消：这里不再挂 待-。
            //   意见本身就是队列——回执只给「转给谁、怎么领、怎么交」，不写世界一个字节。
            创建 = {
              ok: true, 只打印: true, 工位: 榜名, 编号: 号,
              领取: 'wire_complain {功能:"' + 中.实体 + '", 助手:"<你的名字>", 意见:"领-' + 中.意见.slice(0, 20) + '"}',
              交活: '完-' + 号 + ':<结论 ≤80 字，带数或址>',
              提示: '待- 已废：意见留在箱里，接单人直接按片段领；这张单不需要再挂。',
            }
          }
        }
        // 解释器箱最费人的一步是「得有人把它手转过去」：直接给可复制的转交块（一行一条，最多 20 行）。
        const 转交 = (箱名 === '解释器' && 列.length) ? {
          条数: 列.length,
          // 【2026-12-13 lead7·解释器工位区】不再等「人手工转交」：直接点名解释器侧派活位接单。
          //   领取仍走同一条 领-<片段>，与六个工位同一套，子代理不用另学。
          接手: '子榜·工位7（世界侧·派活，代收解释器箱再分给内核/库与索引/验收）',
          领取: 'wire_complain {功能:"' + (列[0] || {}).实体 + '", 助手:"<工位7·派活>", 意见:"领-' + String((列[0] || {}).意见 || '').slice(0, 20) + '"}',
          行: 列.slice(0, 20).map((x) => '- ' + x.意见.slice(0, 40) + '（' + x.实体 + '）'),
          ...(列.length > 20 ? { 还有: 列.length - 20 } : {}),
        } : null
        // 【2026-12-13 第6任】已处理：结单即删，箱里永远看不到吞吐——只能从工作史数。
        //   这里只读数一下「动作:结」的行数（总数 + 近 24h），用于回答"这机制到底有没有在转"。
        let 已处理 = null
        try {
          const 行 = readFileSync(String(dir) + '/_工作史.jsonl', 'utf8').split(/\r?\n/).filter(Boolean)
          let 总 = 0, 近 = 0
          const 界 = Date.now() - 86400 * 1000
          for (const l of 行) {
            let r; try { r = JSON.parse(l) } catch (error) { continue }
            if (!r || String(r.动作) !== '结') continue
            总 += 1
            const t = Date.parse(String(r.ts || ''))
            if (Number.isFinite(t) && t >= 界) 近 += 1
          }
          已处理 = { 总, 近24h: 近 }
        } catch (error) { 已处理 = null }
        return {
          ok: true, dir,
          耗时ms: Date.now() - t0,
          总数: 列.length,
          总数口径: 工位名 ? '工位筐（全局未处理见 全局）' : '全局未处理',
          ...(工位名 ? { 我筐: { 工位: 工位名, 条数: 列.length } } : {}),
          ...(全局 ? { 全局 } : {}),
          已处理,
          在办: 在办数,
          ...(被拒.length ? { 已拒: 被拒.length, 拒行: 被拒.slice(0, 10) } : {}),
          箱汇总: Object.entries(本箱数).map(([k, v]) => k + ' ' + v).join(' · ')
            + '（吾语分线 ' + Object.entries(本线数).map(([k, v]) => k + ' ' + v).join(' · ') + '）',
          ...(箱名 ? { 箱: 箱名 } : {}),
          ...(转交 ? { 转交 } : {}),
          域汇总,
          域: 域明细,
          分类,
          按前缀,
          ...(已做.length ? { 已做: 已做.length, 已做行: 已做.slice(0, 10) } : {}),
          ...(转号集.size ? { 已转出: 转号集.size, 转出说明: '转-E 是推给别人，不算做完；对应的 意· 仍在本轮里' } : {}),
          ...(重复.length ? { 重复: 重复.length, 重复行: 重复.slice(0, 10) } : {}),
          建议,
          本轮,
          还有,
          ...(截断 ? { 截断 } : {}),
          提示: 截断 || ((在办数 ? '在办 ' + 在办数 + ' 条已隐藏；' : '') + (还有 > 0 ? '还有 ' + 还有 + ' 条，要更多传 limit（默认 5，上限 20）' : '本轮已清空，箱里没有更多')),
          分派,
          ...(创建 ? { 创建 } : {}),
          口径: '只读：扫实体 tags 里 意· 开头的意见；「本轮」按 日<E号> 时间戳排序（老意见无戳排前），再按实体+标签顺序；类别缺失/不认识的归「其他」；建议工位＝按域落到专长工位（验证账1 程序2 壳网3 知识段4 布局5 派活7），只建议不派活；默认只回 5 条可派，多要传 limit（上限 20）。',
        }
      },
    }, {
      // 2026-12-20 E044470：单条意见进展一屏（谁接/到哪步/等多久）——只读，合并四工具信息。
      name: 'sf_progress',
      description: '单条意见进展一屏（只读）：给 编号:"E123456" 一次看 谁接/到哪步/等多久（意· + 领-E + 完-E + 报·E + _工作史.jsonl 合并；不写世界）。',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '世界存档目录，默认工作区' },
          编号: { type: 'string', description: '意见编号，如 E351958（也认 351958 / 小写）' },
          limit: { type: 'number', description: '时间线最多几条，默认 8（上限 30）' },
        },
        required: ['编号'],
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const dir = String(a.dir || '').trim() || host.defaultDir()
        if (!dir) return { ok: false, error: '没有世界目录（传 dir）' }
        const m0 = /E?\s*(\d{6})/.exec(String(a['编号'] || a['E号'] || '').trim().toUpperCase())
        if (!m0) return { ok: false, error: '编号 形如 E123456（收到 ' + String(a['编号'] || '') + '）' }
        const 号 = 'E' + m0[1]
        const world = await 世界(dir)
        const now秒 = Math.floor(Date.now() / 1000)
        const all = (world.list() || []).filter((e) => e && !e.removed)
        let 意见 = null
        let 日秒 = null
        let 领 = null
        let 完 = null
        const 报 = []
        for (const e of all) {
          const ts = (e.tags || []).map(String)
          for (const t of ts) {
            if (t.startsWith('意·') && 公共短号(t, 'E') === 号) {
              const m = /^意·([^·]*)·([^·]*)·([\s\S]*)$/.exec(t)
              意见 = { 实体: String(e.id), 作者: m ? m[1] : '', 类别: m ? m[2] : '其他', 正文: m ? m[3] : t.slice(2) }
            }
            const 日m = new RegExp('^日' + 号 + '[:：](\\d+)$').exec(t)
            if (日m) 日秒 = Number(日m[1])
            const 领m = new RegExp('^领[-－]\\s*' + 号 + '\\s*[:：]\\s*(\\d+)\\s*[:：]\\s*([^:：｜|]*)\\s*[:：]?\\s*([\\s\\S]*)$').exec(t)
            if (领m) 领 = { 助手: String(领m[2] || '').trim(), 截止秒: Number(领m[1]), 目标: String(领m[3] || '').trim() }
            const 完m = new RegExp('^完[-－]\\s*' + 号 + '\\s*[:：]?\\s*([\\s\\S]*)$').exec(t)
            if (完m) 完 = { 实体: String(e.id), 结论: String(完m[1] || '').trim() }
            const 报m = /^报[·:：]\s*(E\d{6})[·:：]\s*(\d{6,})[·:：]\s*([\s\S]*)$/.exec(t)
            if (报m && 报m[1] === 号) 报.push({ 秒: Number(报m[2]), 内容: String(报m[3] || '') })
          }
        }
        // _工作史.jsonl：编号 === 号 的最近 limit 条（ts/编号/助手/结论）
        const 史 = []
        try {
          const 行们 = readFileSync(String(dir) + '/_工作史.jsonl', 'utf8').split(/\r?\n/).filter(Boolean)
          for (let i = 0; i < 行们.length; i += 1) {
            if (!行们[i].includes(号)) continue
            try {
              const j = JSON.parse(行们[i])
              if (j && String(j.编号 || '') === 号) {
                史.push({ 行: i + 1, ts: String(j.ts || ''), 动作: String(j.结论 || '').startsWith('完-') ? '交活' : '记录', 助手: String(j.助手 || ''), 结论: String(j.结论 || '').slice(0, 120) })
              }
            } catch (error) { /* 坏行跳过 */ }
          }
        } catch (error) { /* 无史 */ }
        const n = Math.max(1, Math.min(30, Math.trunc(Number(a.limit)) || 8))
        const 写域 = 领 ? ((/写[:：]\s*([^｜|]+)/.exec(领.目标) || [])[1] || '').trim() : ''
        const 状态 = 完 ? '已交活' : (领 && 领.截止秒 > now秒 ? '在办' : (意见 ? '待领' : '已结/已删'))
        const 事件 = [
          ...史.map((x) => ({ ts: x.ts, 动作: x.动作, 助手: x.助手, 内容: x.结论 })),
          ...报.map((x) => ({ ts: new Date(x.秒 * 1000).toISOString(), 动作: '报窗', 助手: '', 内容: x.内容.slice(0, 80) })),
        ].sort((x, y) => String(x.ts || '').localeCompare(String(y.ts || ''))).slice(-n)
        return {
          ok: true, dir, 编号: 号, 状态,
          意见: 意见 ? { 实体: 意见.实体, 作者: 意见.作者, 类别: 意见.类别, 正文: 意见.正文.slice(0, 160) } : null,
          谁接: 领 ? { 助手: 领.助手, 到期秒: 领.截止秒, 到期于: new Date(领.截止秒 * 1000).toISOString(), 剩余分钟: Math.max(0, Math.round((领.截止秒 - now秒) / 60)), 过期: 领.截止秒 <= now秒, ...(写域 ? { 写域 } : {}) } : null,
          交活: 完 ? { 结论: 完.结论.slice(0, 160) } : null,
          等多久: 日秒 ? { 提出秒: 日秒, 提出于: new Date(日秒 * 1000).toISOString(), 已等分钟: Math.max(0, Math.round((now秒 - 日秒) / 60)), 已等小时: Number(((now秒 - 日秒) / 3600).toFixed(1)) } : null,
          最近报: 报.slice(-3).map((x) => ({ 秒: x.秒, 内容: x.内容.slice(0, 80) })),
          时间线: 事件,
          口径: '只读：世界 tags（意·/领-E/完-E/日E/报·E）+ _工作史.jsonl；不写世界',
        }
      },
    }],
  }
}

export default createFeature