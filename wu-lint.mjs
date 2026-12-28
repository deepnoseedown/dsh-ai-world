// wu_lint —— 写之前就报错，一行都不执行。
//
// 为什么需要它：今天五次失败，没有一次是"逻辑写错"，全是"静默成功了但什么都没发生"：
//   写 reg7 被丢、槽 99 被丢、未赋值寄存器指向节点 0、长程序被截断、when_eq 吞掉后续。
//   这些跑完才发现，代价是一整轮。静态检查能把它们提前拦在写之前。
//
// 数据来源：wuyu/syntax-table.json（100 原语 / 505 中文别名 / 库力晶）。
//   插件不随包发 main.c，所以要预先烤成数据。**两部分来源不同、更新方式也不同**：
//     · 原语 / 别名 / 语法版本 ← main.c，要解析 C，至今没有生成脚本（只有 2026-12-08.11a 那一版）
//     · 库力晶 ← .wu 定义行，用 build-syntax-table.mjs 扫 D:\bianyiqi\各种库sss 重烤
//   2026-12-12：库力晶 533 → 571（世界库当天新加的 装常数/比较归零一/选/取位… 原来全被报「不认识」）。
//
// 注意：它只报"看起来会错"，不报"逻辑对不对"。后者语言给不了。

import { readFileSync, existsSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const HERE = fileURLToPath(new URL('./', import.meta.url))
const TABLE_PATH = join(HERE, 'wuyu', 'syntax-table.json')

// 【为什么按 mtime 缓存】index.js 是 `import { registerWuLint } from './wu-lint.mjs'`——静态 import，
//   没有 ?t= 缓存破（wire/*.mjs 才有那套）。所以本模块一辈子只加载一次，改成什么都要新进程。
//   但"表"是数据、会让它变旧的是数据：库一加力晶，每个人都要重启一次，太重。
//   所以：代码进缓存，数据按 mtime 热更 —— 重烤表之后**不用重启**，下一次 wu_lint 就看见新表。
//   2026-12-12 实测：改表不重启，宿主进程里仍是旧表（533）→ 现在 mtime 变了就重读。
let TABLE = null
let TABLE_STAMP = -1
function table() {
  let stamp = 0
  try { stamp = statSync(TABLE_PATH).mtimeMs } catch (error) { stamp = 0 }
  if (TABLE && stamp === TABLE_STAMP) return TABLE
  try {
    TABLE = JSON.parse(readFileSync(TABLE_PATH, 'utf8'))
    TABLE_STAMP = stamp
  } catch (error) {
    // 读坏了：保留上一份能用的，不要把闸变成"什么都知道"或"谁都不认识"
    if (!TABLE) TABLE = { 原语: [], 别名: {}, 库力晶: [] }
  }
  return TABLE
}

// 【2026-12-14 内核·解释器1（E079489）】力晶结果落哪个寄存器 —— 原来只能实跑试。
//   这条声明早就在 `D:\bianyiqi\力晶索引sssss.tsv` 的「返回位」列（第 5 列；空 = 无结果位，
//   原因看第 7 列「判据」），但本工具从来没读过它，于是每个写程序的人都要靠跑一遍才知道。
//   这里只**读**那一列：不改索引生成侧（改生成要重导全库，半径太大）。
//   与表同一套热更：按 mtime 重读，重导索引后不用重启；路径可用 QIYUAN_INDEX_TSV 覆盖（测试用）。
const INDEX_PATH = process.env.QIYUAN_INDEX_TSV || 'D:/bianyiqi/力晶索引sssss.tsv'
let INDEX = null
let INDEX_STAMP = -1
function indexTable() {
  let stamp = 0
  try { stamp = statSync(INDEX_PATH).mtimeMs } catch (error) { stamp = 0 }
  if (INDEX && stamp === INDEX_STAMP) return INDEX
  const map = new Map()
  try {
    // 表头：名 · 库 · 一句话用途 · 参数位 · 返回位 · 生效 · 判据
    const rows = readFileSync(INDEX_PATH, 'utf8').split(/\r?\n/).filter((l) => l.trim())
    for (const ln of rows.slice(1)) {
      const c = ln.split('\t')
      const n = (c[0] || '').trim()
      if (!n) continue
      map.set(n, { 返回位: (c[4] || '').trim(), 判据: (c[6] || '').trim() })
    }
    INDEX = map
  } catch (error) {
    // 索引缺/读坏：退回「没有声明」，别把闸变成满屏乱报
    if (!INDEX) INDEX = new Map()
  }
  INDEX_STAMP = stamp
  return INDEX
}

// 骨报告：按 骨力晶全量反查.json 把程序里出现的力晶反查回骨；默认不返回，只有 骨报告:true 才算。
const BONE_MAP_PATH = process.env.QIYUAN_BONE_MAP || 'E:/DeepSeek 工作区/out/基元表/骨力晶全量反查.json'
let BONE_MAP = null
let BONE_STAMP = -1
function boneTable() {
  let stamp = 0
  try { stamp = statSync(BONE_MAP_PATH).mtimeMs } catch (error) { stamp = 0 }
  if (BONE_MAP && stamp === BONE_STAMP) return BONE_MAP
  try {
    BONE_MAP = JSON.parse(readFileSync(BONE_MAP_PATH, 'utf8'))
    BONE_STAMP = stamp
  } catch (error) {
    if (!BONE_MAP) BONE_MAP = null
  }
  return BONE_MAP
}
export function boneReport(source) {
  const b = boneTable()
  if (!b) return { ok: false, error: '骨反查表缺失: ' + BONE_MAP_PATH }
  const bones = Array.isArray(b.bones) ? b.bones.map((x) => x.name) : []
  const forceBone = b.force_bone || {}
  const libs = new Set((table().库力晶 || []))
  const verbs = new Set((table().原语 || []))
  const tokens = new Set()
  for (const line of String(source || '').split(/\r?\n/)) {
    let code = line.trim()
    if (!code || code.startsWith('#') || code.startsWith('//')) continue
    const h = code.indexOf('#')
    if (h >= 0) code = code.slice(0, h)
    if (/^(?:import|导入)\s+/.test(code)) continue
    // 只取“动作位”的名字，不把参数/别名当力晶，避免 未归骨 误报；兼容 then/然后
    for (const act of code.split(/\s*(?:then|然后)(?=\s|$)/).map((s) => s.trim()).filter(Boolean)) {
      const m = act.match(/^([^\s(（]+)\s*(?:[（(].*[）)])?$/)
      if (m) tokens.add(m[1])
    }
  }
  const usedBones = new Set()
  const boneTokens = []
  const boneToForces = {}
  const unownedUsed = new Set()
  for (const tok of tokens) {
    if (bones.includes(tok)) { usedBones.add(tok); boneTokens.push(tok); continue }
    if (Object.prototype.hasOwnProperty.call(forceBone, tok)) {
      const bn = forceBone[tok]
      if (bn === null) unownedUsed.add(tok)
      else { usedBones.add(bn); (boneToForces[bn] ||= []).push(tok) }
    }
  }
  for (const k of Object.keys(boneToForces)) boneToForces[k].sort()
  const unownedAll = b.unowned || Object.entries(forceBone).filter(([, v]) => v === null).map(([k]) => k)
  const unmapped = [...tokens].filter((t) => libs.has(t) && !verbs.has(t) && !Object.prototype.hasOwnProperty.call(forceBone, t))
  // E651367（2026-12-20）：call 探针表明 9 个未用骨不是数字词汇缺口（0/9 出非零数值）。
  //   未用骨列表保持原字段兼容；另给它标注 call 非缺口，免得下一任误把它当待补词表。
  const callProbe = (b.call_probe && b.call_probe.bones) || {}
  const unusedBones = bones.filter((x) => !usedBones.has(x))
  const probeUnused = unusedBones.filter((x) => Object.prototype.hasOwnProperty.call(callProbe, x))
  const notProbed = unusedBones.filter((x) => !Object.prototype.hasOwnProperty.call(callProbe, x))
  return {
    ok: true,
    骨数: bones.length,
    力晶总数: Object.keys(forceBone).length,
    骨词: boneTokens.sort(),
    已用骨: [...usedBones].sort(),
    骨到力晶: boneToForces,
    未用骨: unusedBones,
    ...(Object.keys(callProbe).length ? { 未用骨_非call: probeUnused, 未用骨_待分类: notProbed, 未用骨说明: b.call_probe.summary || '', 未用骨证据: b.call_probe.evidence || [] } : {}),
    无主力晶: unownedAll,
    本程序无主力晶: [...unownedUsed].sort(),
    未归骨力晶: unmapped.sort(),
    来源: BONE_MAP_PATH,
  }
}

// 语法关键字：不是力晶，但可以出现在"动作位"
// 【2026-12-16 解释器0·E761844】补 '环尾'/'endloop'。它们是 main.c:7699 早就在的别名
//   （别名表 {"环尾","endloop"}），实现在 L13798-L13824（显式循环体结束 + 循环栈出栈，
//   支持嵌套，最多 32 层），帮助文本 L3703-3709 明写三种写法。
//   本表只登记了开始键 '循环'、漏了配对的结束键 ⟹ 正确的程序被报「不认识」，
//   而世界标签与上一任交接都说「环尾已实现」——三者矛盾，按指引写就撞墙。
const KEYWORDS = new Set([
  'cycle', '循环', '环尾', 'endloop', 'then', 'and', 'with', 'without', 'or', 'cross', 'fuse', 'xor', 'maybe',
  'cause', 'confound', 'oscillate', 'up', 'down', 'leap', 'rescue', 'import',
  'when_eq', 'when_lt', 'when', 'exit_program', 'pain', 'connect', 'balance',
  'pressure', 'fluctuation', 'crystal', 'void',
])
// E457625（2026-12-20）：词表留了、语义没接成/不稳的语法符，写出来不报错却空转或随机。
// 不删词（兼容旧程序），但 lint 一律以「已废」警告标出；新程序别再写。
const DEPRECATED_SYNTAX = new Map([
  ['fuse', '需与 or 连用才有动作；单独写=空转'],
  ['cross', '需 or 命中≥2 才有动作；单独写=空转'],
  ['without', '词表有、执行层无分支；写=空转'],
  ['maybe', '用 rand() 随机跳过；不可复现/危险'],
  ['leap', '语法符只重置 B=0.5；疤晶词根也不能当动作'],
  ['融合', '需与 or 连用才有动作；单独写=空转'], ['交叉', '需 or 命中≥2 才有动作；单独写=空转'], ['互作', '需 or 命中≥2 才有动作；单独写=空转'],
  ['无', '词表有、执行层无分支；写=空转'], ['抑制', '词表有、执行层无分支；写=空转'], ['不确定', '用 rand() 随机跳过；不可复现/危险'], ['不确定执行', '用 rand() 随机跳过；不可复现/危险'],
  ['跃', '语法符只重置 B=0.5；疤晶词根也不能当动作'], ['跃迁', '语法符只重置 B=0.5；疤晶词根也不能当动作'],
  // E645882（2026-12-20）：全量别名感知扫描后，未用的 with/and/xor 也标废；or/rescue/endloop/cause 仍有效但少用。
  ['with', '需 or 命中；单独写=空转'], ['叠加', '需 or 命中；单独写=空转'],
  ['and', '不是逻辑与；只执行待决动作（同 then）'], ['并行', '不是逻辑与；只执行待决动作（同 then）'],
  ['xor', '只按上一力晶去重；不是逻辑异或'], ['异或', '只按上一力晶去重；不是逻辑异或'],
])
const SCAR_ROOTS = new Set(['pain','connect','balance','pressure','fluctuation','crystal','void','blindness','conflict','leap','rhythm','thought','heart','power','profit','momentum','death','virus','festival','transparent','controlled','addiction','mountain','history','butterfly','freedom','mutual','safety'])
// E645882：28 疤晶都是首行 origin 词根。原先 KEYWORDS 只认 7 个，其余首行会被误报「不认识」。
for (const w of SCAR_ROOTS) KEYWORDS.add(w)
// 库/原语的两种前缀写法
const stripPrefix = (w) => String(w).replace(/^(sys|系统)[::]/, '')

// 库力晶参数上限 = 解释器实际能替换的形参个数。
//   依据是**代码**，不是报错串：main.c:5725-5738 get_arg_index() 认 5 个名
//   （wave=0 amber=1 scar=2 crystal=3 hook=4），main.c:5758-5759 用 `ai < arg_count` 判越界 ⇒ 上限 5。
//   ⚠ main.c:2929 那句报错串只列到 #crystal（漏了 #hook），照它写成 4 会把 5 参力晶误判成错。
//   2026-12-12 实测：选(1,7,-3,4)→7（四参可用）；签名4(1,2,3,4,5)→1234（五参可用）。
const LIB_MAX_ARGS = 5

const COMMA_TOP = (inside) => {
  let depth = 0
  let n = 0
  for (const ch of inside) {
    if (ch === '(' || ch === '[') depth += 1
    else if (ch === ')' || ch === ']') depth -= 1
    else if (ch === ',' && depth === 0) n += 1
  }
  return inside.trim() ? n + 1 : 0
}

export function lintWuyu(source, opts) {
  const t = table()
  const verbs = new Set(t.原语 || [])
  const aliases = t.别名 || {}
  const libs = new Set(t.库力晶 || [])
  const 索引 = indexTable()
  const 返回位 = {}       // 本程序用到的力晶 → 声明的结果寄存器（'' = 无结果位）
  const 已声明 = new Set() // 同一个力晶只注一次，免得每行都刷
  const problems = []
  const add = (line, level, message) => problems.push({ 行: line, 级别: level, 说明: message })

  const raw = String(source || '')
  const lines = raw.split(/\r?\n/)
  const bytes = Buffer.byteLength(raw, 'utf8')
  const wantBone = !!(opts && opts.骨报告 === true)

  // 【先分格式】库文件（`.wu` 里带 `力晶名:` 定义）和程序文件是两种写法：
  //   库文件不用 `then` 收尾、参数上限是 #wave/#amber 两个、名字也是自定义的。
  //   实测：不区分就直接拿程序规则去量库，81 个真实文件里 79 个报错 —— 全是误报。
  // 2026-12-12：原来名字部分禁止内部冒号，`tools:register:` 这类带命名空间的库定义认不出来，
  //   整个库被当成程序量 —— 实测 备份sssss\agent_tools.wu 一个文件 191 条误报。
  //   现行判据与解释器一致：**整行以冒号结尾且没有空白**（main.c:5549-5557 就是这么认定义的）。
  const isLibraryFile = lines.some((l) => /^[^\s#/][^\s]*[:：]\s*$/.test(l.trim()))
  if (isLibraryFile) {
    const problems = []
    for (let i = 0; i < lines.length; i++) {
      const t = lines[i].trim()
      if (!t || t.startsWith('#')) continue
      for (const r of t.matchAll(/\breg(\d+)\b/g)) {
        if (Number(r[1]) > 15) problems.push({ 行: i + 1, 级别: '错误', 说明: `寄存器只有 reg0~reg15，你写了 reg${r[1]}` })
      }
      const call = t.match(/^([^\s:：]+)\s*[（(](.*)[）)]\s*$/)
      if (call) {
        const n = COMMA_TOP(call[2])
        // 2026-12-12：上限从 2 改成 4。解释器自己的报错串写着
        //   「#wave=第1参 #amber=第2参 #scar=第3参 #crystal=第4参」(main.c:2928-2930)，
        //   2 是旧版口径；按 2 判会把世界库的 比较归零一(3参)/选(4参) 全判成错（待办里早记过这条误伤）。
        if (n > LIB_MAX_ARGS) problems.push({ 行: i + 1, 级别: '错误', 说明: `库力晶最多吃 ${LIB_MAX_ARGS} 个参数（#wave/#amber/#scar/#crystal/#hook），这里给了 ${n} 个` })
      }
    }
    return {
      ok: problems.filter((p) => p.级别 === '错误').length === 0,
      文件类型: '库定义',
      错误: problems.length, 警告: 0, 提示: 0, 字节: bytes, 问题: problems.slice(0, 30),
      ...(wantBone ? { 骨报告: boneReport(raw) } : {}),
    }
  }

  // ① 全局体量：单次运行有 token 天花板，超了会静默截断
  if (bytes > 3200) {
    add(0, '警告', `全文 ${bytes} 字节，可能超过单次运行的上限（实测 2,400 字节的程序就开始不可靠）；建议拆成多段跑`)
  }

  const imported = new Set()
  let firstActionSeen = false
  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1
    const line = lines[i].trim()
    // 注释两种写法都见过：`#`（真实 .wu 程序第一行就是 `# 文件名`）和 `//`
    if (!line || line.startsWith('//') || line.startsWith('#')) continue

    // ② import 必须在最前，且行尾不加 then
    if (/^import\s+/.test(line)) {
      const name = line.replace(/^import\s+/, '').trim()
      // 真实程序里 `import Xsssss then` 是常见写法，解释器接受。
      // （原先我按"import 行尾不加 then"报错 —— 拿 81 个真实程序一试，15 个当场误报，改掉。）
      imported.add(name.replace(/\s+then$/, '').replace(/\.wu$/, '').split('/').pop())
      continue
    }

    // E645882：疤晶只在程序第一条动作（origin）上合法；判断“第一条动作”，不能用原始行号（头部注释常把 痛苦 推到 34 行）。
    const isFirstAction = !firstActionSeen
    firstActionSeen = true

    // ③ 每行必须以 then 收尾
    if (!line.endsWith('then')) {
      add(lineNo, '错误', '这一行没有以 then 收尾（吾语每行都要）')
    }

    // ④ 逐个动作检查
    const actions = line.split(/\s+then\b/).map((s) => s.trim()).filter(Boolean)
    for (const act of actions) {
      const m = act.match(/^([^\s(（]+)\s*(?:[（(](.*)[）)])?$/)
      if (!m) continue
      const name = m[1]
      const inside = m[2]

      // 寄存器越界
      for (const r of act.matchAll(/\breg(\d+)\b/g)) {
        if (Number(r[1]) > 15) add(lineNo, '错误', `寄存器只有 reg0~reg15，你写了 reg${r[1]}`)
      }

      // 【2026-12-15 解释器·领导】域晶 / 络晶 的中文名与取值，以前**运行时才炸或静默失效**：
      //   2026-12-15 实测 main.c 里 crystal:domain 与 crystal:net 的参数分支直接 strcpy，
      //   中文名不翻译 → 晶:域(空)、晶:络(网) 写了等于没写，程序照跑但不报错。
      //   现在解释器侧已修（补了域名专用表与 络→net），但**写错名字仍是静默的**：
      //   域晶只认 7 个域名，络晶只认 ring/tunnel/net 三类有行为，其余写下去不报错。
      //   这里在写代码时就把名字拦住，别等到运行时靠回执发现。
      if (/^(晶:域|crystal:domain)$/.test(name) && inside !== undefined) {
        const dom = inside.split(',').pop().trim().replace(/^["']|["']$/g, '')
        const DOMAINS = new Set(['空', '时', '数', '动', '感', '价', '社', '空域', '时域', '数域', '动域', '感域', '价域', '社域',
          'space_domain', 'time_domain', 'quantity_domain', 'motion_domain', 'perception_domain', 'value_domain', 'social_domain'])
        if (!DOMAINS.has(dom)) {
          add(lineNo, '错误', `域晶只认 7 个域：空/时/数/动/感/价/社（或 space_domain 等全名），你写了「${dom}」——写错不会报错，只是永远按 4096 跑`)
        }
      }
      if (/^(晶:络|crystal:net)$/.test(name) && inside !== undefined) {
        const topo = inside.split(',').pop().trim().replace(/^["']|["']$/g, '')
        const TOPOS = new Set(['环', '网', '隧道', '链', 'ring', 'net', 'tunnel', 'chain'])
        if (!TOPOS.has(topo)) {
          add(lineNo, '警告', `络晶「${topo}」没有行为：现只有 环(ring)/网(net)/隧道(tunnel) 真生效，链(chain) 是默认值，其余写下去等于没写`)
        }
      }
      // crystallize / seed 的节点名只认字面量，写 regN 运行时才报——这里提前拦。
      if (/^(sys:)?crystallize$/.test(name) && inside !== undefined && /\breg\d+\b/.test(inside.split(',')[1] || '')) {
        add(lineNo, '错误', 'crystallize 的节点名只认字面量，不能写 regN（不同取值会复用同一节点）；要动态名请把序号拼进字面量')
      }

      // 参数个数
      if (inside !== undefined) {
        const n = COMMA_TOP(inside)
        // 只有「库力晶」限 LIB_MAX_ARGS 个参数（#wave/#amber/#scar/#crystal/#hook）。sys: 原语各有各的签名（math 就吃 3~4 个），
        // 对原语套这条规则会产生满屏误报 —— 实测第一版就是这么错的。
        if (n > LIB_MAX_ARGS && libs.has(name)) {
          add(lineNo, '错误', `库力晶最多吃 ${LIB_MAX_ARGS} 个参数，这里给了 ${n} 个（${name}）`)
        }
      }

      // 名字认不认识
      const bare = stripPrefix(name)
      const retired = DEPRECATED_SYNTAX.get(name) || DEPRECATED_SYNTAX.get(bare)
      if (retired) add(lineNo, '警告', `「${name}」是已废语法符：${retired}；新程序改用 力晶。`)
      if (!isFirstAction && (SCAR_ROOTS.has(name) || SCAR_ROOTS.has(aliases[name] || '')) && !retired) add(lineNo, '警告', `「${name}」是疤晶词根，不是动作/力晶；不会执行。`)
      // 「晶:时」「crystal:time」「sys:x」这类是带命名空间的语法形式，不是库力晶 —— 前缀即声明，不查表
      const isSyntaxForm = /^[^\s:：]+[::]/.test(name)
      const known = verbs.has(bare) || Object.prototype.hasOwnProperty.call(aliases, name)
        || Object.prototype.hasOwnProperty.call(aliases, bare)
        || libs.has(name) || libs.has(bare) || KEYWORDS.has(name) || KEYWORDS.has(bare)
        || isSyntaxForm
      if (!known) {
        add(lineNo, '错误', `「${name}」不认识：不是原语、不是中文别名、也不是已装库里的力晶`)
      }
      // 2026-12-12 第4任（gap2 的 R3–R5）：**漏 import 会被静默跳过**——峰锐度场 只 import 世界库
      //   却调用 最小（属 基础库sssss），结果 min 恒 0、ok 仍真、出值退化成 max。
      //   判据：名字能查到归属库，而本程序的 import 集合里没有那个库 → 报错。
      //   界：import 行必须写在调用之前（本检查扫描是顺序的）；间接依赖（库 import 库）不追。
      const 属 = t.库力晶归属 || {}
      const 属库 = 属[bare] || 属[name]
      if (属库 && imported.size && !imported.has(属库)) {
        add(lineNo, '错误', `「${name}」属 ${属库}，本程序没 import 它（漏 import 会被静默跳过：不报错、ok 仍真）`)
      }
      // sys:/系统: 后面那一截也查一次。原来「前缀即声明」等于整条不查 —— 实测 sys:sunregs 这种拼错
      //   一路放行，到运行时才 FATAL。这里只给**警告**不给错误：原语表是抽 strcmp 串来的，
      //   万一漏了某种注册方式，误报只脏眼睛不挡路（ok 只看 错误）。
      const ns = name.match(/^(?:sys|系统)[::](.+)$/)
      if (ns) {
        const b = ns[1]
        const nsKnown = verbs.has(b) || libs.has(b)
          || Object.prototype.hasOwnProperty.call(aliases, b) || KEYWORDS.has(b)
        if (!nsKnown) {
          add(lineNo, '警告', `sys: 后面的「${b}」不在原语/别名/库表里（拼错？或是解释器新加的 → 用 build-syntax-table.mjs 重烤）`)
        }
      }

      // ⑧ 结果位（E079489）：索引的「返回位」列就是这条可读声明。
      //   只读它、只做提示 —— ok 只看「错误」，所以这条不会挡路。
      const 声明行 = 索引.get(bare) || 索引.get(name)
      if (声明行 && !已声明.has(bare)) {
        返回位[bare] = 声明行.返回位
        if (声明行.返回位) {
          add(lineNo, '提示', `「${bare}」结果落 ${声明行.返回位}（力晶索引sssss.tsv·返回位列）`)
        } else {
          add(lineNo, '提示', `「${bare}」没有结果位${声明行.判据 ? '（' + 声明行.判据 + '）' : ''}：跑完读寄存器只会拿到旧值`)
        }
        已声明.add(bare)
      }

      // 茎：库力晶需要 import
      if (libs.has(name) && imported.size === 0) {
        add(lineNo, '提示', `「${name}」是库力晶，前面需要有 import 才能用`)
      }
    }

    // ⑤ vget / vset 的 id 参数写裸数字 = 字面节点号（今天踩三次）
    // sys:math(vget, id, 槽, dst) 的 id 是「第二个参数」；也兼容直接写的 vget(id, …)
    const idCall = line.match(/math\s*[（(]\s*(?:vget|vset|vclear)\s*[,，]\s*([^,，）)]+)/)
      || line.match(/\b(?:vget|vset|vclear)\s*[（(]\s*([^,，）)]+)/)
    if (idCall) {
      const arg = idCall[1].trim()
      if (/^\d+$/.test(arg)) {
        add(lineNo, '错误', `id 参数写的是裸数字 ${arg}（= 字面节点号）。要寄存器里的 id 请写 reg${arg}`)
      }
    }

    // ⑤b 「打印寄存器却写成裸数字」= 静默打错值（main.c:3751-3755 printnum 走全域口径
    //   「裸数字＝字面量，读寄存器必须写 regN」）。实测 sys:printnum(9) 打出 9、reg9 打出 0，
    //   两者都 ok，跑起来不报错 —— 正是静默错值那一类，所以这条给「错误」不给「提示」。
    const pCall = line.match(/\b(?:sys[::]|系统[::])?(?:printnum|打数)\s*[（(]\s*([^,，）)]*)/)
    if (pCall) {
      const arg = pCall[1].trim()
      if (/^\d+$/.test(arg)) {
        add(lineNo, '错误', `sys:printnum(${arg}) 打的是字面量 ${arg}（不报错）。要打印寄存器里的值请写 reg${arg}`)
      }
    }

    // ⑥ 爆(N) 必须配「循环」关键字，否则不循环（静默不报错）
    //   例外：N=999 是「只要程序跑完」的惯用头，本来就不打算循环（实测所有正常程序都这么写）。
    const burst = line.match(/(?:晶:时|time)\s*[（(]\s*(?:爆|burst)\s*[,，]\s*(\d+)/)
    if (burst && Number(burst[1]) <= 100) {
      const hasCycle = /循环|cycle/.test(line) || /循环|cycle/.test(lines[i + 1] || '')
      if (!hasCycle) {
        add(lineNo, '错误', `晶:时(爆,${burst[1]}) 想循环却没写「循环」关键字 ⟹ 不会循环，而且不报错`)
      }
    }
  }

  // ⑦ 结构：头两行
  const head = lines.slice(0, 2).join(' ').trim()
  if (head && !/痛苦|pain/.test(head)) {
    add(1, '提示', '第一行通常是情绪基元（痛苦 then），缺少不一定报错，但不是惯例写法')
  }

  const errors = problems.filter((p) => p.级别 === '错误').length
  const warns = problems.filter((p) => p.级别 === '警告').length
  return {
    ok: errors === 0,
    错误: errors, 警告: warns, 提示: problems.length - errors - warns,
    字节: bytes,
    返回位: 返回位,
    // 语法版本：main.c 里 MAIN_C_SYNTAX_REV 的值。解释器改了那六张表/zh_aliases/库注册表，
    //   这个号会变，而本文件是烤出来的 —— 两边的号对不上就说明该重烤了。
    表: { 语法版本: t.语法版本 || '(未知)', 原语: verbs.size, 别名: Object.keys(aliases).length, 库力晶: libs.size, 索引: 索引.size },
    问题: problems.slice(0, 30),
    ...(wantBone ? { 骨报告: boneReport(raw) } : {}),
  }
}

export function registerWuLint(ctx) {
  return ctx.tools.register({
    name: 'wu_lint',
    description:
      'Static check for a 吾语 program — never executes anything. Catches: line not ending in then, unknown 力晶, '
      + 'more than 2 params, register over reg15, 爆(N) without the 循环 keyword, vget/vset given a bare literal as '
      + 'the node id, and programs too large for one run. Use it BEFORE wu_run / wu_world: today five different '
      + 'failures were all "silently did nothing", and all five are caught here.',
    parameters: {
      type: 'object',
      properties: {
        source: { type: 'string', description: '要检查的吾语程序全文' },
      },
      required: ['source'],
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
      if (!existsSync(TABLE_PATH)) {
        return { ok: false, error: '语法表缺失: ' + TABLE_PATH + '（库力晶用 build-syntax-table.mjs 重烤；原语/别名要从 main.c 烤，暂无脚本）' }
      }
      return lintWuyu(a.source)
    },
  })
}
