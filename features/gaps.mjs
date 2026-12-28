// 子功能：缺口自诊（sf_gaps）—— 不问「我哪里错了」，问「哪里空着没人管」。
//
// 为什么这是开创而不是又一个检查器：
//   今晚已有的检查器（sf_handoff / sf_continuity / sf_letter_audit）都要**人先想到要查什么**。
//   本任撞了七个洞，每一个都是先撞上、再手写一个工具——世界不会告诉人它哪里缺。
//   这一件反过来：**扫全量，按“某种东西应当存在却不存在”找空位**，并算出该归哪个工位。
//
// 判据（全部可算，不带主观评价）：
//   ① 空表：某一类实体（按 id 前缀分组）里，某个必备标签的覆盖率 < 阈值。
//   ② 死角：入链 0 且出链 > 0 —— 它指着别人，没人指着它。
//   ③ 只偿不还：有 ref 出链、却没有任何入链的结构性枢纽缺失（在索引类实体上出现即报警）。
//   ④ 判据缺位：progs/ 里有 .wu 但 cases/ 里没有对应 .cases 的比例。
//   每条缺口给出「该归哪个工位」——靠世界现成的域映射，不靠猜。
//
// 契约：只读。不写世界、不改文件。只回数与名单，不回正文。
import { readFileSync as 读表文件, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join as 拼路径 } from 'node:path'

export const needs = ['moduleUrl', 'defaultDir', 'worldFor']

// 【2026-12-21 工位7·lead16·核心工程2】口径豁免表：规则从 JSON 读，不再硬编码在空表循环里。
//   先看 <dir>/_口径豁免.json（世界可覆盖），没有就用插件随带的 features/口径豁免.json。
const 内置豁免表 = fileURLToPath(new URL('./口径豁免.json', import.meta.url))
const 串数组 = (v) => Array.isArray(v) ? v.map(String) : (v == null ? [] : [String(v)])
function 读口径豁免表(dir) {
  const 候选 = []
  if (dir) 候选.push(拼路径(String(dir), '_口径豁免.json'))
  候选.push(内置豁免表)
  const 告警 = []
  for (const f of 候选) {
    let 在 = false
    try { 在 = existsSync(f) } catch (error) { 在 = false }
    if (!在) { if (f === 内置豁免表) 告警.push(f + '：不存在'); continue }
    try {
      const j = JSON.parse(读表文件(f, 'utf8').replace(/^\uFEFF/, ''))
      if (j && Array.isArray(j.规则)) return { 表: j, 来源: f, 版本: String(j.口径版本 || '未标版本'), ...(告警.length ? { 告警 } : {}) }
      告警.push(f + '：没有 规则 数组')
    } catch (error) { 告警.push(f + '：' + String((error && error.message) || error)) }
  }
  return { 表: null, 来源: null, 版本: null, 告警 }
}

// 【2026-12-21 工位7·lead16·核心工程4】判据标注表：程序名 → 无判据:原因。
//   前缀 待补· 仍算缺判据；其余（不适用·…）算判据不适用。程序头 # 无判据: 优先（在 ④ 里读）。
const 内置判据不适用 = fileURLToPath(new URL('./判据不适用.json', import.meta.url))
function 读判据不适用(dir) {
  const 条目 = {}
  let 版本 = '未标版本'
  const 来源 = []
  const 载 = (f) => {
    try {
      const j = JSON.parse(读表文件(f, 'utf8').replace(/^\uFEFF/, ''))
      if (j && j.条目 && typeof j.条目 === 'object') {
        for (const [k, v] of Object.entries(j.条目)) 条目[String(k)] = String(v == null ? '' : v)
        if (j.口径版本) 版本 = String(j.口径版本)
        来源.push(f)
      }
    } catch (error) { /* 表坏了当没有 */ }
  }
  try { if (existsSync(内置判据不适用)) 载(内置判据不适用) } catch (error) { /* 无内置表 */ }
  try { const w = dir ? 拼路径(String(dir), '_判据不适用.json') : ''; if (w && existsSync(w)) 载(w) } catch (error) { /* 无世界覆盖 */ }
  return { 条目, 版本, 来源: 来源.join(' + ') }
}

// 世界现成的工位→域映射（来源：工具箱·总目录 / 六域对照）
// 【2026-12-16 工位7】v1 首跑 56 条空表全报「未定」——映射只认中文标签，
//   而世界的实体前缀是 section/assistant/格长/信号/格偏。归口靠前缀+标签两头认，不靠猜。
const 域到工位 = (标签, 前缀) => {
  const s = String(标签 || '') + ' ' + String(前缀 || '')
  // 【2026-12-16 工位7 v4】剩 26 条未定全是结构性实体——它们不该按「知识必备标签」要求，
  //   硬报它们缺判据/状态是没有意义的。归成「不归工位」的分类说明，比塞给某个工位诚实。
  if (/^(碑|墓园|坞|plugin)$/.test(String(前缀 || ''))) return '不归工位·是历史碑与坞'
  if (/^(工具箱|须知|路径|规矩|判据|法|收工闸|交接|索引|工具总表|开创|做成|发现|负结论|知|账)$/.test(String(前缀 || ''))) return '不归工位·是结构件（按自身类型判据即可）'
  if (/^(待办|任务|支|被动|f2|意|帖|完|领)$/.test(String(前缀 || ''))) return '不归工位·是过程件（待办/任务/分支）'
  if (/^生$/.test(String(前缀 || ''))) return '不归工位·是生命场派生件（按 程序:生命 自身判据）'
  if (/^app$|程序盒子|应用/.test(String(前缀 || ''))) return '工位2·程序'
  if (/^功能$|子功能/.test(String(前缀 || ''))) return '不归工位·是插件子功能'
  if (/^子榜$/.test(String(前缀 || ''))) return '不归工位·是工位本身'
  if (/^(距|距2|格场|代种|偏|层)$/.test(String(前缀 || ''))) return '工位5·布局'
  if (/section|段|标题|知识段|md\b/.test(s)) return '工位4·知识段'
  if (/assistant|助手|人/.test(s)) return '不归工位·是助手实体'
  if (/格长|格偏|信号|场|层|偏/.test(s)) return '工位5·布局'
  if (/验证|账/.test(s)) return '工位1·验证账'
  if (/程序|prog|\.wu|用例|case/.test(s)) return '工位2·程序'
  if (/壳网|shell/.test(s)) return '工位3·壳网'
  if (/布局|bbox|坐标|重叠/.test(s)) return '工位5·布局'
  if (/派活|意见|信箱|信/.test(s)) return '工位7·派活'
  return '未定'
}

export function createFeature(host) {
  return {
    name: 'gaps',
    version: 1,
    tools: [{
      name: 'sf_gaps',
      description: '缺口自诊（只读）：扫世界，按「某种东西应当存在却不存在」找空位，并算出该归哪个工位。四类——①空表：某类实体必备标签覆盖率低于阈值；②死角：入链0而出链>0（它指着别人、没人指着它）；③索引类实体断供；④判据缺位：有 .wu 无 .cases 的比例。同时报 原始数｜豁免后数，带口径版本（豁免规则在 features/口径豁免.json，世界可用 _口径豁免.json 覆盖）。④判据缺位按 features/判据不适用.json 分列 缺判据/判据不适用（程序头 # 无判据: 优先，世界可用 _判据不适用.json 覆盖）。',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '世界目录，默认工作区' },
          阈值: { type: 'number', description: '覆盖率低于此值算空表（0–1），默认 0.5' },
          列表: { type: 'number', description: '每类最多列几条样例，默认 10' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const dir = String(a.dir || '').trim() || host.defaultDir()
        if (!dir) return { ok: false, error: '没有世界目录（传 dir）' }
        const 阈 = Number.isFinite(Number(a['阈值'])) ? Math.max(0, Math.min(1, Number(a['阈值']))) : 0.5
        const 列 = Math.max(1, Math.min(200, Math.trunc(Number(a['列表'])) || 10))
        let world
        try {
          world = host.worldFor(dir, { world: await import(host.moduleUrl('world.mjs')) })
        } catch (error) {
          return { ok: false, error: '打不开世界：' + ((error && error.message) || String(error)) }
        }
        const 全 = (world.list() || []).filter((e) => e && !e.removed)
        const 入 = new Map(), 出 = new Map()
        for (const e of 全) {
          const ls = Array.isArray(e.links) ? e.links : []
          出.set(String(e.id), ls.length)
          for (const l of ls) if (l && l.to) 入.set(String(l.to), (入.get(String(l.to)) || 0) + 1)
        }
        const 前缀 = (id) => {
          const m = /^([^·\-]{1,10})[·\-]/.exec(String(id))
          return m ? m[1] : String(id).slice(0, 6)
        }
        // 按前缀分组
        const 组 = new Map()
        for (const e of 全) {
          const p = 前缀(e.id)
          if (!组.has(p)) 组.set(p, [])
          组.get(p).push(e)
        }

        // ① 空表：组内某类核心标签的覆盖率
        //   「核心标签」= 这组里出现率最高、且被视为必备的那几个（依据 / 来源 / 状态 / 判据 / 链）
        const 必备 = ['判据', '状态', '来源', '依据', '终点']
        const 程序有判据 = new Set()
        try {
          const { readdirSync: 读目, readFileSync: 读文 } = await import('node:fs')
          const { join: 拼 } = await import('node:path')
          for (const f of 读目(拼(dir, 'progs')).filter((x) => x.endsWith('.wu'))) {
            try { if (/^#\s*用例/m.test(读文(拼(dir, 'progs', f), 'utf8'))) 程序有判据.add(f.replace(/\.wu$/, '')) } catch (error) { /* 单文件读不了跳过 */ }
          }
        } catch (error) { /* 无 progs 目录 */ }
        const 豁免读 = 读口径豁免表(dir)
        if (!豁免读.表) return { ok: false, error: '口径豁免表读不到/不合法：' + (豁免读.告警 || []).join('；') }
        const 豁免版本 = 豁免读.版本
        const 豁免规则 = 豁免读.表.规则
        const 空表 = []
        const 原始空表 = []
        const 豁免命中 = { 规则: {}, 组: [], 成员数: 0 }
        for (const r of 豁免规则) 豁免命中.规则[String(r.id || '未命名')] = 0
        const 空表判定 = (组员, p) => {
          const out = []
          for (const k of 必备) {
            const 有 = 组员.filter((e) => (e.tags || []).map(String).some((t) => t.startsWith(k)) || (k === '判据' && p === 'app' && 程序有判据.has(String(e.id).replace(/^app-/, '')))).length
            const 覆 = 有 / 组员.length
            if (覆 < 阈) {
              out.push({
                前缀: p, 组大小: 组员.length, 缺标签: k, 覆盖: Math.round(覆 * 100) + '%',
                该归: 域到工位(k, p),
                样例: 组员.slice(0, 3).map((e) => String(e.id)),
              })
            }
          }
          return out
        }
        for (const [p, 组员全部] of 组) {
          if (组员全部.length < 3) continue
          // 原始数：不套任何豁免规则（派生组/场格子也在内），给「原始｜豁免后」对照
          原始空表.push(...空表判定(组员全部, p))
          // 组级豁免（读表；如 生-* 生命场派生组）
          let 组命中 = null
          for (const r of 豁免规则) {
            if (String(r.作用域 || '') !== '组') continue
            const 前 = 串数组(r.前缀)
            if (前.length && !前.includes(p)) continue
            const 需 = 串数组(r.组内需有标签)
            if (需.length && !组员全部.some((e) => (e.tags || []).map(String).some((t) => 需.some((w) => t === w || t.startsWith(w))))) continue
            组命中 = r
            const id = String(r.id || '未命名')
            豁免命中.规则[id] = (豁免命中.规则[id] || 0) + 1
            break
          }
          if (组命中) { 豁免命中.组.push({ 前缀: p, 组大小: 组员全部.length, 规则: String(组命中.id || '') }); continue }
          // 成员级豁免（读表；如 场格子 tags 场·/格场·/程序:/自用:）
          const 组员 = []
          let 剔除 = 0
          for (const e of 组员全部) {
            let 命中 = null
            for (const r of 豁免规则) {
              if (String(r.作用域 || '') !== '成员') continue
              const 前 = 串数组(r.标签前缀)
              if (前.length && (e.tags || []).map(String).some((t) => 前.some((w) => t.startsWith(w)))) { 命中 = r; break }
            }
            if (命中) {
              剔除 += 1
              const id = String(命中.id || '未命名')
              豁免命中.规则[id] = (豁免命中.规则[id] || 0) + 1
            } else 组员.push(e)
          }
          豁免命中.成员数 += 剔除
          if (组员.length < 3) continue
          空表.push(...空表判定(组员, p))
        }
        // 只留每组最严重的两条，避免刷屏
        const 收空表 = (原) => {
          const 收 = []
          const 已用 = new Map()
          for (const x of 原.sort((x, y) => y.组大小 - x.组大小)) {
            const n = 已用.get(x.前缀) || 0
            if (n >= 2) continue
            已用.set(x.前缀, n + 1)
            收.push(x)
          }
          return 收
        }
        const 空表收 = 收空表(空表)
        const 原始空表收 = 收空表(原始空表)

        // ② 死角：入 0 且出 > 0
        const 死角 = []
        for (const e of 全) {
          const id = String(e.id)
          if ((入.get(id) || 0) === 0 && (出.get(id) || 0) > 0) {
            if (/^(区·固定|plugin-|碑·|墓园|assistant-|坞)/.test(id)) continue
            死角.push({ id, 出: 出.get(id) })
          }
        }

        // ③ 索引类实体断供：id 含 索引 的实体，ref 数 > 0 但没有任何入链
        const 索引断供 = []
        for (const e of 全) {
          const id = String(e.id)
          if (!/索引|索引表|总表/.test(id)) continue
          const nRef = (Array.isArray(e.links) ? e.links : []).filter((l) => l && l.kind === 'ref').length
          if (nRef > 0 && (入.get(id) || 0) === 0) 索引断供.push({ id, ref: nRef })
        }

        // ④ 判据缺位：progs/ 有 .wu 无 cases/；再分 缺判据 vs 判据不适用
        //   【2026-12-21 工位7·lead16·核心工程4】标注优先级：程序头 `# 无判据: 原因` > <dir>/_判据不适用.json > features/判据不适用.json。
        //   原因前缀 待补· 仍算缺判据；其余（不适用·…）算判据不适用；没标 = 缺判据。
        let 有程序 = 0, 有用例文件 = 0
        const 缺判据清单 = [], 判据不适用清单 = []
        const 判据标注 = 读判据不适用(dir)
        try {
          const { readdirSync } = await import('node:fs')
          const { join } = await import('node:path')
          const wus = readdirSync(join(dir, 'progs')).filter((f) => f.endsWith('.wu'))
          let css = []
          try { css = readdirSync(join(dir, 'cases')).filter((f) => f.endsWith('.cases')) } catch (error) { css = [] }
          const 有case = new Set(css.map((f) => f.replace(/\.cases$/, '')))
          有程序 = wus.length
          有用例文件 = wus.filter((f) => 有case.has(f.replace(/\.wu$/, ''))).length
          for (const f of wus) {
            const n = f.replace(/\.wu$/, '')
            if (有case.has(n)) continue
            let 原因 = ''
            try {
              const t = 读表文件(join(dir, 'progs', f), 'utf8').replace(/^\uFEFF/, '')
              const m = /^#\s*无判据\s*[:：]\s*(.+)$/mi.exec(t)
              if (m) 原因 = m[1].trim()
            } catch (error) { /* 读不到程序头就查表 */ }
            if (!原因) 原因 = String(判据标注.条目[n] || '')
            原因 = 原因.replace(/^无判据\s*[:：]\s*/, '').trim()
            if (原因 && !/^待补/.test(原因)) 判据不适用清单.push({ 程序: n, 原因 })
            else 缺判据清单.push({ 程序: n, ...(原因 ? { 原因 } : {}) })
          }
        } catch (error) { /* progs 读不到 */ }
        const 缺例数 = 缺判据清单.length
        const 判据缺位 = 有程序 ? Math.round((缺例数 / 有程序) * 100) + '%' : '0%'

        const 缺口数 = 空表收.length + 死角.length + 索引断供.length + (缺例数 > 0 ? 1 : 0)
        const 原始缺口数 = 原始空表收.length + 死角.length + 索引断供.length + (缺例数 > 0 ? 1 : 0)
        const 原始数 = { 缺口数: 原始缺口数, 空表项: 原始空表收.length, 死角: 死角.length, 索引断供: 索引断供.length, 判据缺位缺: 缺例数 }
        const 豁免后数 = { 缺口数, 空表项: 空表收.length, 死角: 死角.length, 索引断供: 索引断供.length, 判据缺位缺: 缺例数 }
        return {
          ok: true, dir, 缺口数,
          口径版本: 豁免版本,
          原始数, 豁免后数,
          豁免: { 版本: 豁免版本, 表来源: 豁免读.来源, 规则数: 豁免规则.length, 命中: 豁免命中, ...(豁免读.告警 ? { 告警: 豁免读.告警 } : {}) },
          空表: 空表收.slice(0, 列),
          死角: { 数: 死角.length, 样例: 死角.slice(0, 列) },
          索引断供: 索引断供.slice(0, 列),
          判据缺位: { 程序: 有程序, 有用例文件, 缺位率: 判据缺位, 该归: 域到工位('程序 用例'), 缺判据: 缺判据清单.length, 判据不适用: 判据不适用清单.length, 缺判据样例: 缺判据清单.slice(0, 10), 判据不适用样例: 判据不适用清单.slice(0, 10), 标注版本: 判据标注.版本, 标注表来源: 判据标注.来源 || null },
          归口汇总: (() => {
            const m = new Map()
            const 加 = (k) => m.set(k, (m.get(k) || 0) + 1)
            for (const x of 空表收) 加(x.该归)
            if (死角.length) 加('未定·需人判')
            if (索引断供.length) 加('工位4·知识段')
            if (缺例数 > 0) 加('工位2·程序')
            return [...m.entries()].sort((x, y) => y[1] - x[1])
          })(),
          判据: '空表=某类实体必备标签覆盖率<阈值；死角=它指着别人、没人指着它；索引断供=索引有 ref 出链却无人引用；判据缺位=有程序无用例文件。四条都不评价好坏，只报空位与归口。',
          口径: '只读。归口用世界现成的六域对照（工位1验证账·2程序·3壳网·4知识段·5布局·7派活），不猜。每条缺口都能指到具体 id，不列正文。原始数=未套任何豁免；豁免后数=按 口径豁免表 剔派生件（生-* 生命场派生组、场格子）后的真缺口；口径版本=' + 豁免版本 + '。',
        }
      },
    }],
  }
}

export default createFeature
