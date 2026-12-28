/**
 * dsh-ai-world — host half.
 *
 * The merge of two plugins that each owned exactly one stage of the window:
 * Open Sea Skin (the WebGL ocean, glass fill, daylight clock) and
 * dsh-theme-shelter (rain, snow and lightning above the interface). This half
 * serves the browser the two renderer assets; every pixel, setting
 * and cached value lives in the Client module.
 *
 * Three exact routes, no path parsing. A previous version registered one
 * `prefix` route and derived the file from `req.url`; whatever the server
 * actually handed that handler made every resource but the specially-cased
 * script answer 400. Exact routes leave the matching to the server, so there
 * is nothing left to get wrong: the path is hard-coded on both sides.
 */
import { execFile, execFileSync } from 'node:child_process'
import { randomBytes, createHash } from 'node:crypto'
import { readFileSync, readdirSync, statSync, appendFileSync, copyFileSync } from 'node:fs'
// 压缩调度是纯函数、无副作用，静态引入即可（persistWireWorld 是同步的，
// 其余 wire/*.mjs 走 ?t=mtime 动态加载是为了避开模块缓存，这个模块不参与那套热改）。
import { autoCompact as autoCompactWireWorld } from './wire/compact-policy.mjs'
// 身份闸：世界是谁的、许不许写，先看 <dir>/_世界身份.json，再看动词的危险级别。
//   静态引入（跟 compact-policy 同理：persistWireWorld 是同步的，这里不能被动态加载拖成异步）。
//   它是写工具的第一行判据，所以不参与 wire/*.mjs 那套 ?t=mtime 热改。
import { assertWritable } from './wire/identity.mjs'
// 只读视图：子功能拿到的 world 一律过这一层（缓存命中也包，见 featureHost.worldFor）
import * as wireRo from './wire/world-ro.mjs'
// 声明式触发器的判据层（planTriggers / 规则库解析）。纯函数，有单测，不碰世界。
import { planTriggers, parseRuleLibrary, CONFIG_FILE, RECORD_FILE, BUILTIN } from './wire/triggers.mjs'
import { appendTriggerRecord } from './wire/trigger-log.mjs'
import { runDailyHousekeeping } from './wire/housekeeping.mjs'
import { WORLD_DIR_NAME, LEGACY_WORLD_DIR_NAME, ensureWorldDir, worldDirNameFor, candidateRootFor, runtimeRootFor, installBundledCivilization } from './wire/runtime-paths.mjs'
// 商店排序（反头部）。纯函数，判据见 创世大陆-交接/知识显形模块/商店·反头部规则.md
import { readParams, rankShop } from './wire/shop-rank.mjs'
// 输出瘦身：默认"够判就行"，全量要显式 详细:true。客户端不调 query，所以瘦它不影响页面。
import { slimQuery } from './wire/slim.mjs'
// 世界说明书：被接触时先自我介绍。挂在 wire_query 上 —— 它是任何 AI 的第一步。
import { buildManual } from './wire/manual.mjs'
// 规则求值器（按目录传参的规范版）。与 解释器验收数据/规则求值器.mjs 输出逐字一致，见 wire/test/rule-eval.test.mjs
import { evalLayoutRule } from './wire/rule-eval.mjs'
// 保存前闸 / 备份轮转 / 版本回退告警。判据纯函数，有单测（wire/test/safety.test.mjs）。
import { readBaseline, evaluateShrink, refuseShape, appendSafetyLog, snapshotRotate, SAFETY_LOG } from './wire/safety.mjs'
// 短号/解帖全仓唯一实现在 features/box.mjs，别再就地抄。
import { 短号 as 箱短号, 解帖 as 箱解帖 } from './features/box.mjs'
import { osTick } from './features/os_tick.mjs'

// safety.mjs 不自己 import node:fs（那样单测得去 mock 模块），所以这里把用得到的 fs 口交过去。
// sec B3：编号归一（全角→半角、去尾空格、统一大写）。放模块顶层，避免块内 TDZ。
function 规整编号(s) {
  return String(s || '')
    .replace(/：/g, ':')
    .replace(/[０-９Ａ-Ｚａ-ｚ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    .replace(/\s+$/, '')
    .trim()
    .toUpperCase()
}
// 意见短号（BE1）：意· 标签 → E+6 位。领取、箱里过滤、过期判定三处必须同一算法，否则对不上号。
const 意见短号 = (标签) => 箱短号(标签, 'E')   // 【2026-12-15】算法在 features/box.mjs，这里只是薄封装

// 【2026-12-21 工位7·lead16·核心工程3】改后自证：插件加载 features/*.mjs（及 index.js 本体）时记下当时磁盘 sha256；
//   sf_patch 写完拿 磁盘哈希 与 已加载哈希 比 → 不等 ⇒ 内存里跑的仍是加载时那版，回执标 需重载:true（要 reload 才生效）。
const 已加载文件哈希 = new Map()
function 规范哈希路径(p) { try { return resolve(String(p)).toLowerCase() } catch (error) { return String(p || '').toLowerCase() } }
function 记已加载文件哈希(p) {
  try {
    const b = readFileSync(p)
    已加载文件哈希.set(规范哈希路径(p), { sha256: createHash('sha256').update(b).digest('hex'), 字节: b.length, at: new Date().toISOString() })
  } catch (error) { /* 记不到哈希不挡 */ }
}
// 2026-12-12 序5：租约＝待-<编号>:<谁>:<目标> → 领-<编号>:<截止秒>:<谁>:<目标>；判据＝第二段纯数字(≥6位)才算，老标签没数字段按可领不误伤；到期由领取分支 扫过期租约() 改回 待- 并记 动作:回收。
const 租约秒 = 7200
function 租约解析(t) {
  const m = /^领[-－]\s*([^:：]+)[:：]\s*(\d{6,})(?:[:：]([\s\S]*))?$/.exec(String(t))
  if (!m) return null
  // 【2026-12-13 第6任·k2 对拍】roster.mjs:25 的同名解析会给 余下 加 trim，这份没加，
  //   于是带尾空格的租约在名册与领取处读到两个不同的 余下。统一 trim（还原意见时也更干净）。
  return { 编号: m[1].trim(), 截止: Number(m[2]), 余下: String(m[3] || '').trim() }
}
function 租约签(命中, now, 秒) {
  const 体 = String(命中).replace(/^(待|领)[-－]\s*/, '')
  const L = 租约解析(命中)
  const 编号 = (L ? L.编号 : (体.split(/[:：]/)[0] || '')).trim()
  const 余下 = (L ? (L.余下 || '') : 体.replace(/^([^:：]+)[:：]?\s*/, '')).trim()
  // 租期可由调用方自报（只在领取时），不合法就退回默认 2 小时——大单要更久本该能说。
  const 秒数 = Number(秒)
  const 用 = Number.isFinite(秒数) && 秒数 >= 1 ? Math.min(秒数, 7 * 24 * 3600) : 租约秒
  const 截止 = Math.floor((now + 用 * 1000) / 1000)
  // 截止秒插在编号后面（第一段之后），余下原样保留「谁:目标」；回来时 待-<编号> + 余下 即可还原。
  return '领-' + 编号 + ':' + 截止 + (余下 ? ':' + 余下 : '')
}
// 【租约扫描】AT1：三处（外部 tick/领取分支/宿主定时器）同一判据 L.截止*1000<=now、同一改法 待-<编号>[:余下]；明细只收落盘成功的条；各调用点自作落盘/日志。
function 扫过期租约(world, now) {
  let 扫 = 0
  let 改 = 0
  const 明细 = []
  let 实体数 = 0
  for (const e of world.all()) {
    if (!e || e.removed) continue
    实体数 += 1
    const ts = (e.tags || []).map(String)
    const 失 = ts.filter((t) => { const L = 租约解析(t); return !!L && L.截止 * 1000 <= now })
    if (!失.length) continue
    扫 += 失.length
    // ③ BE1：E 号过期且对得上本实体一条 意· 的 ⟹ 直接删掉 领-E…（意· 自然回箱）；其它编号照旧转 待-。
    const 箱号 = new Set(ts.filter((t) => t.startsWith('意·')).map((t) => 意见短号(t)))
    const 新 = ts.filter((t) => {
      const L = 租约解析(t)
      return !(L && L.截止 * 1000 <= now && /^E\d{6}$/.test(L.编号) && 箱号.has(L.编号))
    }).map((t) => {
      const L = 租约解析(t)
      if (!(L && L.截止 * 1000 <= now)) return t
      // 【2026-12-13 第6任·BF1 补】老的 领-E 是「领了就删 意·」时代留下的孤儿：
      //   过期后既没有 意· 可回、转成 待-E 又挂在不被名册扫的实体上 ⟹ 意见永久消失。
      //   这里按租约里存的「助手:正文」把意见还原成 意·（正文本来就 ≤40 字，不丢内容；
      //   类别当时没存，记「其他」——比消失强，也别假装是原类别）。
      if (/^E\d{6}$/.test(L.编号)) {
        const 余 = String(L.余下 || '')
        const 谁2 = (余.split(/[:：]/)[0] || '未知').trim()
        const 正文2 = 余.split(/[:：]/).slice(1).join(':').trim()
        return '意·' + 谁2 + '·其他·' + (正文2 || '（正文丢失 原编号' + L.编号 + '）')
      }
      return '待-' + L.编号 + (L.余下 ? ':' + L.余下 : '')
    })
    const rr = world.update(String(e.id), { tags: 新 })
    if (rr && rr.success === true) {
      改 += 失.length
      for (const t of 失) { const L = 租约解析(t); 明细.push({ 工位: String(e.id), 编号: L ? L.编号 : '', 从: t }) }
    }
  }
  // 注意：这里遍历的是 world.all() 全世界实体，不只子榜——领-E… 挂在被吐槽的实体上，只扫子榜会漏。
  return { 扫, 改, 明细, 实体数 }
}
// 2026-12-12 序9：工作史一单一行（写前剔同编号旧行再追加，只过滤+追加不改别人行）；完- 只留最近 N 条，旧结论已进史，排序只靠史里 ts、查不到按更旧。
const 完保留 = 3
function 史时间表(dir) {
  const m = new Map()
  let 行 = []
  try { 行 = readFileSync(String(dir) + '/_工作史.jsonl', 'utf8').split(/\r?\n/).filter(Boolean) } catch (error) { return m }
  for (const l of 行) {
    try { const r = JSON.parse(l); if (r && r.编号) m.set(规整编号(r.编号), String(r.ts || '')) } catch (error) { /* 坏行跳过 */ }
  }
  return m
}
function 归档旧结论(world, 板, dir) {
  const e = world.get(String(板.id))
  if (!e || e.removed) return null
  const 旧 = (e.tags || []).map(String)
  const 完们 = 旧.filter((t) => /^完[-－]/.test(t))
  if (完们.length <= 完保留) return null
  const 时间 = 史时间表(dir)
  const 排 = 完们.map((t) => ({ t, ts: 时间.get(规整编号(String(t).slice(2).split(/[:：]/)[0])) || '' }))
    .sort((a, b) => (a.ts === b.ts ? 0 : (a.ts < b.ts ? -1 : 1)))
  const 留 = new Set(排.slice(-完保留).map((x) => x.t))
  const 压 = 排.filter((x) => !留.has(x.t))
  if (!压.length) return null
  const 号们 = 压.map((x) => 规整编号(String(x.t).slice(2).split(/[:：]/)[0])).filter(Boolean)
  const 标 = '归档:' + 号们.join('/') + ' 共' + 压.length + '条 结论在_工作史'
  const 新 = 旧.filter((t) => !压.some((x) => x.t === t) && !/^归档[:：]/.test(t)).concat([标])
  const r = world.update(String(e.id), { tags: 新 })
  return r && r.success === true ? { 压了: 压.length, 归档: 标 } : null
}
function 史写一单一行(dir, 行) {
  const p = String(dir) + '/_工作史.jsonl'
  let 旧 = []
  try { 旧 = readFileSync(p, 'utf8').split(/\r?\n/).filter(Boolean) } catch (error) { 旧 = [] }
  const 键 = 规整编号(行.编号)
  const 留 = 旧.filter((l) => {
    try { const r = JSON.parse(l); return !(键 && 规整编号(r.编号) === 键) } catch (error) { return true }
  })
  留.push(JSON.stringify(行))
  writeFileSync(p, 留.join('\n') + '\n', 'utf8')
}
const SAFETY_FS = { readFileSync, writeFileSync, existsSync, copyFileSync, appendFileSync, readdirSync, unlinkSync }
import {
  decodePng,
  decodeJpeg,
  sampleToGrid,
  detectBackground,
  backgroundMask,
  splitLayers,
} from './voxel/image.js'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdirSync, writeFileSync, existsSync, unlinkSync, renameSync, rmSync } from 'node:fs'
import { zstdDecompressSync } from 'node:zlib'
import { join, dirname, basename, isAbsolute } from 'node:path'
import { homedir } from 'node:os'
import { wuRun, WU_DEFAULT_ROOT } from './wu-runtime.mjs'
import { snapshotAndExport, genSnapshot } from './wu-world.mjs'
import { registerWireLens } from './wire-lens.mjs'
import { registerWireSimilar } from './wire-similar.mjs'
// wu-lint.mjs 改成按 mtime 动态 import（见 wuLintModuleUrl）：静态 import 的话它的代码改完
// 要新进程才生效 —— 这个坑本文件与那个文件头都各记过一次。
import { parseDiagnosis } from './wu-runtime.mjs'
import { 派生到壳网 } from './wire/derive.mjs'

export const name = 'dsh-ai-world'

// ============================================================
//  技能自带安装
// ============================================================
// 【为什么需要这一步】
// DSH 的技能扫描器（@deepseek-ai/dsh-skill-filesystem）只扫三个根：
//   项目根 / 自定义目录 / 用户配置目录
// 它 **不扫描插件包内部**。所以把 SKILL.md 放进插件包里，
// 新用户装完插件也读不到 —— AI 会以为「详见 SKILL」是骗人的。
//
// 做法：插件启动时自己把技能写到用户能扫描到的位置。
//   用户级：C:\Users\<用户>\.dsh\skills\genesis-voxel\SKILL.md
//   这样不管用户的工作区叫什么，都能看见。
//
// 只在文件不存在时写，不覆盖用户手改过的版本。
const SKILL_NAME = 'genesis-voxel'

// 随插件打包的技能
//   genesis-voxel  方块世界操作手册（工具怎么用）
//   arch-axioms    建筑公理（建筑怎么推导）
//   bomber-ai      玩游戏：策略怎么写、动作格式、现有资产在哪
// 前两个教方块世界「怎么动手」和「怎么想」，
// 第三个是游戏模块的入口 —— 没有它，游戏目录里的资产摸不着。
const SKILLS = [
  {
    dir: 'genesis-voxel',
    // 【name 必须显式给，不能从文件名推】
    // 之前用 sourceFile 去推导，MANUAL.md 会变成
    // "skill-voxel-world" —— 和目录名 genesis-voxel 对不上，
    // 技能列表里就显示成一个谁都不认识的名字。
    name: 'genesis-voxel',
    file: 'voxel/MANUAL.md',
    // 写进工作区时用的文件名和标题（中文，用户一眼能看懂）
    manualName: '创世大陆-操作手册.md',
    manualTitle: '创世大陆 · 操作手册',
    description: '创世大陆（voxel_* 方块世界）操作手册。用 voxel_* 或提到建建筑/方块世界时读。',
  },
  {
    dir: 'arch-axioms',
    name: 'arch-axioms',
    file: 'voxel/AXIOMS.md',
    manualName: '建筑公理.md',
    manualTitle: '建筑公理',
    description: '建筑公理——16 条规则推导任意建筑。要建房子/塔/桥/城/宫殿时读。',
  },
  // 【2026-12-28】原 bomber-ai 技能条目已删：源文件 static/games/SKILL.md 已不存在，
  //   不再从磁盘读；技能正文已入世界（卷·技能·bomber·ai·2026·12·28），
  //   但世界技能 provider 暂未启用（见 2026-12-28 20:55 停用说明）。
  {
  // 知识显形的总入口。和创世同一套机制：技能按需加载，不走预设、不写进草稿。
    dir: 'wire-world',
    name: 'wire-world',
    file: 'wire/MANUAL.md',
    manualName: '知识显形-操作手册.md',
    manualTitle: '知识显形 · 操作手册',
    description: '知识显形（线框知识世界）操作手册：wire_* 实体/街区/链/坐标/盲区 时读。',
  },
  {
  // 吾语自带手册。为什么必须有：冷启动实测里，一个陌生 AI 用光 8 次调用都没印出 3+5，
  // 结论成了「这门语言只认动词」——那是没人告诉它怎么用。
    dir: 'wu-lang',
    name: 'wu-lang',
    file: 'wire/docs/吾语-最小手册.md',
    description: '吾语（wuyu）最小手册——自研认知语言怎么用。当你要用 wu_run / wu_world 写吾语程序、看到「未知力晶」或 [FATAL]、不清楚 then…',
  },
  {
  // 世界与语言的接口手册：语言只看得到 12 个数字槽，tags/links 根本看不见。
  // 不写清这点，使用者会一直去撞字符串。
    dir: 'wu-world-prog',
    name: 'wu-world-prog',
    file: 'wire/docs/世界-使用手册.md',
    description: '知识显形世界与吾语的接口手册。当你要用 wu_world 在世界里编程、要读写实体的 12 个数字槽、要用壳网记忆、想看诊断 locks、或想知道世界能反馈什么…',
  },
  {
  // 世界的「高级理解」：讲机制为什么这样，而不是怎么调工具。
  // 为什么必须随包发：新用户的 AI 面对这个模块第一眼是黑的——不知道位置是派生量、
  //   不知道 place 会全量重排、不知道规则在写入时拦而不在六闸里。这些不写清就会反复踩。
    dir: 'wire-world-deep',
    name: 'wire-world-deep',
    file: 'wire/docs/世界-高级理解.md',
    description: '知识大陆的高级理解——讲世界机制为什么长这样：为什么改一个实体整个世界都动、为什么"六闸全过"不等于没问题、位置为什么是派生量、place 为什么是全量重排、规…',
  },
  {
  // 诊断读法。既然解释器要开源，判据就没必要藏；
  //   但这一页只讲"字段怎么读、什么时候别当真"，公式表留给源码。
    dir: 'wu-diag',
    name: 'wu-diag',
    file: 'wire/docs/诊断-怎么读.md',
    description: '吾语诊断（zheng/formula_locks/lock_coverage/evidence/fix_chain）怎么读——判证型能不能当真时读。',
  },
  {
    // 鱼的人设。它不同步进技能目录 —— 鱼在跟人聊天时才需要这份文件，
    // 一个没附身过鱼的会话不需要在技能列表里看到它。
    // 所以 workspaceOnly：只写工作区，不装 skill。
    dir: 'fish',
    name: 'fish',
    file: 'voxel/FISH.md',
    manualName: '鱼的一天.md',
    manualTitle: '鱼的一天',
    workspaceOnly: true,
    description: '大肥鱼的人设与说话方式。开启灵智时随消息一起交给新会话。',
  },
]

// 读插件目录里的 markdown 源，剥掉 frontmatter 和开头的一级标题。
// 写进工作区时用 —— 那边不是技能文件，不需要 frontmatter；
// 标题由调用方自己粘（文件名和标题分开控制）。
function bodyOf(sourceFile) {
  let text
  try {
    text = readFileSync(resolve(ROOT, sourceFile), 'utf8')
  } catch (error) {
    return null
  }
  if (text.startsWith('---')) {
    const end = text.indexOf('---', 3)
    if (end > 0) text = text.slice(end + 3)
  }
  text = text.replace(/^\s+/, '')
  // 剥掉开头第一个一级标题（调用方会自己粘一个）
  text = text.replace(/^#\s+[^\n]*\n+/, '')
  return text
}

// 把插件目录里那份 markdown 包装成带 frontmatter 的 SKILL.md。
// 【惰性读取】不能在模块顶层就读 —— ROOT 在下面才定义，
// 顶层读会撞上 TDZ（Cannot access 'ROOT' before initialization），
// 整个插件起不来。
function skillMarkdown(sourceFile, name, description) {
  const body = readFileSync(resolve(ROOT, sourceFile), 'utf8')
  // 如果源文件本身已经有 frontmatter 就原样用
  if (body.startsWith('---')) return body
  return '---\n'
    + 'name: ' + name + '\n'
    + 'description: ' + description + '\n'
    + '---\n\n'
    + body
}

// ============================================================
//  世界技能（2026-12-28）：技能正文存世界实体，DSH 的 skill provider 只读地取
// ============================================================
// 以前 apply() 往 ~/.dsh/skills 装 SKILL.md：缺一个源文件就能把启动拖死。
// 现在技能正文在世界里（卷·技能·…，文档树每节正文都在 blob 库），这里只注册一个
// 只读 provider：
//   · 不写盘、不建目录；世界没有这些实体就返回空表（退回其它 skill 源，不报错）。
//   · 按会话 cwd 找 <cwd>/知识大陆（或向上最多 3 层），不同工作区读各自的世界。
//   · 文档树的 root 正文只是首节；全文按 contains 链深度优先拼回来。
const WORLD_SKILL_PROVIDER = 'dsh-ai-world'
const WORLD_SKILL_RANK = 250   // 项目(100/200)优先；比用户目录(400)优先

function worldSkillDirFor(cwd) {
  if (typeof cwd !== 'string' || !cwd.trim()) return null
  let d = cwd
  for (let i = 0; i < 4; i++) {
    try {
      for (const name of [WORLD_DIR_NAME, LEGACY_WORLD_DIR_NAME]) {
        const cand = join(d, name)
        if (existsSync(cand)) return cand
      }
    } catch (error) { /* 下一层 */ }
    const up = dirname(d)
    if (!up || up === d) break
    d = up
  }
  return null
}

function worldSkillText(w, rootId) {
  const parts = []
  const seen = new Set()
  const walk = (id) => {
    if (seen.has(id)) return
    seen.add(id)
    let e = null
    try { e = w.get(id) } catch (error) { e = null }
    if (!e || e.removed) return
    if (e.body_hash) {
      try { const br = readBlob(e.body_hash); if (br && br.ok) parts.push(br.text) } catch (error) { /* 缺 blob 跳过 */ }
    }
    const links = Array.isArray(e.links) ? e.links : []
    for (const l of links) {
      if (l && String(l.kind) === 'contains') walk(String(l.to != null ? l.to : l[0]))
    }
  }
  walk(rootId)
  return parts.join('\n\n')
}

function makeWorldSkillsProvider(fallbackDir) {
  const providerName = WORLD_SKILL_PROVIDER
  return {
    name: providerName,
    async list(options) {
      try {
        const cwd = options && typeof options.cwd === 'string' ? options.cwd : ''
        const dir = worldSkillDirFor(cwd) || worldSkillDirFor(fallbackDir && fallbackDir())
        if (!dir) return []
        const wm = { world: await import(wireModuleUrl('world.mjs')) }
        const w = placeWorldFor(dir, wm)
        const out = []
        for (const s of SKILLS) {
          if (!s || s.workspaceOnly || !s.world) continue
          let e = null
          try { e = w.get(s.world) } catch (error) { e = null }
          if (!e || e.removed) continue
          out.push({
            name: s.name,
            description: s.description,
            invocation: { modelInvocable: true, userInvocable: true },
            source: 'world',
            provider: providerName,
            rank: WORLD_SKILL_RANK,
            locator: { dir, id: s.world },
          })
        }
        return out
      } catch (error) { return [] }
    },
    async get(candidate, options) {
      try {
        const loc = candidate && candidate.locator
        if (!loc || !loc.dir || !loc.id) return undefined
        const wm = { world: await import(wireModuleUrl('world.mjs')) }
        const w = placeWorldFor(loc.dir, wm)
        const e = w.get(loc.id)
        if (!e || e.removed) return undefined
        const text = worldSkillText(w, loc.id)
        if (!text) return undefined
        const s = SKILLS.find((x) => x && x.name === candidate.name)
        return {
          name: candidate.name,
          description: (s && s.description) || candidate.description,
          invocation: { modelInvocable: true, userInvocable: true },
          source: 'world',
          provider: providerName,
          content: text,
        }
      } catch (error) { return undefined }
    },
  }
}

function installSkill() {
  const results = []
  for (const skill of SKILLS) {
    // 只写工作区的那几条（鱼的人设）不进技能目录
    if (skill.workspaceOnly) continue
    if (!skill.file) continue   // 2026-12-28：正文只在世界的技能（没有磁盘源）跳过
    try {
      // 用户级 skills 目录：DSH 的扫描根之一
      const userSkills = join(homedir(), '.dsh', 'skills')
      const dir = join(userSkills, skill.dir)
      const file = join(dir, 'SKILL.md')
      if (existsSync(file)) { results.push({ ok: true, skipped: true, path: file }); continue }
      const sourceFile = resolve(ROOT, skill.file)
      if (!existsSync(sourceFile)) {
        results.push({ ok: false, dir: skill.dir, error: '源文件不存在: ' + skill.file })
        continue
      }
      const body = skillMarkdown(skill.file, skill.name, skill.description)
      mkdirSync(dir, { recursive: true })
      writeFileSync(file, body, 'utf8')
      results.push({ ok: true, installed: true, path: file })
    } catch (error) {
      results.push({ ok: false, dir: skill.dir, error: error && error.message ? error.message : String(error) })
    }
  }
  return results
}


const ROOT = resolve(fileURLToPath(new URL('./', import.meta.url)))
const STATIC = resolve(ROOT, 'static')
const WIRE = resolve(ROOT, 'wire')
const PET = resolve(ROOT, 'assets', 'pet')
const GAMES = resolve(ROOT, 'static', 'games')

/**
 * 小游戏目录：扫目录，但只认这个形状的文件名。
 *
 * 为什么破例用「扫目录」而不是像 PET_ROUTES 那样两边点名：
 * 游戏是要一个个加进来的（将来多半是拿开源的小游戏改），每加一个都要
 * 在服务端和客户端各写一行，加到第五个就会开始漏。这里让文件名自己声明身份。
 *
 * 代价与防线：扫目录意味着「目录里出现什么就加载什么」，
 * 所以文件名必须过这个正则 —— 小写字母/数字/横线，且必须以 .js 结尾。
 * 它挡住了 `../`、大小写、空格和各种混淆，剩下的风险等同于
 * 「有人往插件安装目录里写文件」，而那已经等于改了插件本身。
 */
const GAME_FILE = /^[a-z0-9][a-z0-9-]*\.js$/

function listGameIds() {
  try {
    return readdirSync(GAMES)
      .filter((name) => GAME_FILE.test(name))
      .map((name) => name.slice(0, -3))
      .sort()
  } catch (error) {
    return []   // 目录不存在 = 没有游戏，不算错误
  }
}

/**
 * The services this half exposes to the browser: the ORIGINAL Open Sea Skin
 * engine, with exactly one line adapted so it reads the host's settings
 * instead of its own URL. Everything else — every shader, every wave table,
 * the render loop — is the shipped file unchanged. A hand-written rewrite
 * drifted from those shader sources once already; this one cannot, because
 * `ocean-engine.js` is generated from the original by a single replacement.
 */
const ROUTES = Object.freeze([
  { path: '/dsh-ai-world/ocean-engine.js', type: 'text/javascript; charset=utf-8', file: resolve(STATIC, 'ocean-engine.js') },
  // 方块大陆线条骨架。独立脚本，必须先于 ocean-engine.js 执行 ——
  // 它自己把 window.__voxelPass 挂上，引擎在主链路里取这个句柄（取不到就整层跳过）。
  // 所以新增一个静态资源 = 这里加一行 + 客户端 startVoxelModule() 里加一次请求，
  // 和 PET_ROUTES 同一个规矩：两边都要点名，不靠目录遍历。
  { path: '/dsh-ai-world/voxel-terrain.js', type: 'text/javascript; charset=utf-8', file: resolve(STATIC, 'voxel-terrain.js') },
  // 第六个模块（线框知识世界）：ESM 源文件直接给浏览器，不打包 ——
  // 少一个构建步骤，就少一处「改了源文件忘了重新构建」。每个文件都要点名，
  // 因为 ROUTES 是白名单，不做目录遍历（见本条上方 PET_ROUTES 的注释）。
  { path: '/dsh-ai-world/wire/gl.mjs', type: 'text/javascript; charset=utf-8', file: resolve(WIRE, 'gl.mjs') },
  { path: '/dsh-ai-world/wire/world.mjs', type: 'text/javascript; charset=utf-8', file: resolve(WIRE, 'world.mjs') },
  { path: '/dsh-ai-world/wire/render-data.mjs', type: 'text/javascript; charset=utf-8', file: resolve(WIRE, 'render-data.mjs') },
  { path: '/dsh-ai-world/wire/chunk.mjs', type: 'text/javascript; charset=utf-8', file: resolve(WIRE, 'chunk.mjs') },
  // 【必须点名】world.mjs 会被浏览器加载，它现在 import './immunity.mjs'；
  //   ROUTES 是白名单，漏了这一行 = 浏览器拿 world.mjs 时它的依赖 404 ⟹ 整个前端模块链断。
  { path: '/dsh-ai-world/wire/immunity.mjs', type: 'text/javascript; charset=utf-8', file: resolve(WIRE, 'immunity.mjs') },
])

/**
 * The pet assets. These are a FIXED whitelist, not a directory walk:
 * a `prefix` route that derives a path from `req.url` is exactly the bug this
 * file was rewritten to escape (see the header). Every asset the browser may
 * ask for is named here once, on both sides. Adding a clip means adding a line
 * here and a line in the client's CLIP map — deliberate, not forgetful.
 *
 * Clips keep their Chinese file names because renaming them would silently
 * break the client's CLIP map, which is keyed by the same names.
 */
const CLIP_NAMES = Object.freeze([
  '待机呼吸休闲', '东张西望', '哈欠连天', '超大伸懒腰',
  '原地小憩沉眠', '睡觉-开始', '睡觉-循环', '睡觉-起来',
  '漂浮踏步', '螃蟹走路', '左转奔跑',
  '开心小跑', '侧身急躁跑', '被吓一跳',
  '点击回应-开心跃动', '点击回应-害羞惊讶', '深度思考碎碎念',
  // 壁纸模式下点鱼会随机播这五个之一
  '点击回应-挠痒咯咯笑', '点击回应-元气挥手', '点击回应-傲娇生气',
  '用鲸鱼尾巴拍打地面', '蓝鲸现世', '鲸鱼吐泡泡特效',
  '吃饭·碗饭', '吃饭团', '期待开饭',
  // 起居
  '晨间刷牙', '照镜子', '悠闲哼歌', '打瞌睡被惊醒', '原地重力下蹲压缩',
  // 娱乐
  '撸猫', '原地专心玩魔方', '下五子棋', '三球抛接', '扑克魔术', '荡秋千',
  // 季节
  '被落叶淹没', '堆雪人', '摇扇纳凉', '玩水枪',
  // 才艺
  '吹笛子', '小提琴演奏', '轻快摇摆舞', '可爱宅舞', '优雅女仆舞',
  // 吃
  '吃早餐', '吃午餐', '吃晚餐', '吃西瓜', '大口吃零食', '偷吃零食被抓住',
  // 杂
  '蝴蝶蜜蜂环绕头顶开花',
  // 从「点击回应-傲娇生气」1.9~2.9 秒截出来的转身背影，单独成片
  '背对看风景',
])

const PET_ROUTES = Object.freeze([
  ...CLIP_NAMES.map((name) => ({
    path: '/dsh-ai-world/pet/clip/' + encodeURIComponent(name) + '.webm',
    type: 'video/webm',
    file: resolve(PET, 'clips', name + '.webm'),
  })),
  { path: '/dsh-ai-world/pet/front.png', type: 'image/png', file: resolve(PET, 'front.png') },
  { path: '/dsh-ai-world/pet/side.png', type: 'image/png', file: resolve(PET, 'side.png') },
  { path: '/dsh-ai-world/pet/back.png', type: 'image/png', file: resolve(PET, 'back.png') },
])

/**
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 */
function finish(res, status) {
  res.writeHead(status, { 'cache-control': 'no-cache' })
  res.end()
}

/**
 * Answer one exact resource request.
 * @param {{ type: string, file?: string, script?: () => string }} route
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => void}
 */
function handler(route) {
  return (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD' })
      res.end()
      return
    }
    let body
    try {
      body = route.script ? Buffer.from(route.script(), 'utf8') : readFileSync(route.file)
    } catch (error) {
      finish(res, 500)
      return
    }
    res.writeHead(200, {
      'cache-control': 'no-cache',
      'content-length': String(body.byteLength),
      'content-type': route.type,
      'x-content-type-options': 'nosniff',
    })
    res.end(req.method === 'HEAD' ? undefined : body)
  }
}

/** Register the two exact routes for as long as the plugin runs. */
function registerRoutes(ctx) {

// 【这条请求是不是我方页面发的】（2026-12-09 红网实测后加）
//   插件的一批路由挂在 localhost 上，浏览器里任何网页都能向它们发请求。
//   判据按"浏览器自己给的三个头"，不猜：
//     · sec-fetch-site 是 same-origin / none → 自己页面或直接导航
//     · Origin / Referer 的 host 必须是 127.0.0.1 / localhost / [::1]
//     · 三个头都没有 → 不是浏览器（curl、AI 工具、脚本），放行（否则会误伤本地自动化）
//   ⚠ 这不是密码级防护：能改 hosts 的恶意本地程序仍可绕过。它挡的是"网页跨站调用"这一层。
function cameFromOwnPage(req) {
  try {
    const sfs = String((req.headers && req.headers['sec-fetch-site']) || '').toLowerCase()
    if (sfs && sfs !== 'same-origin' && sfs !== 'none') return false
    const origin = String((req.headers && (req.headers.origin || req.headers.referer)) || '')
    if (!origin) return true
    const host = new URL(origin).hostname.toLowerCase()
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]'
  } catch (error) {
    return false
  }
}

// 信道判据在模块级：/board 与 /letters 都要用，写在 registerAgentTools 里另一边访问不到。
function 算信道详(all, opts) {
  const 含已读 = !!(opts && opts['含已读'])
  const 已读 = new Set()
  const 帖 = []
  for (const e of (all || [])) {
    if (!e || e.removed) continue
    for (const t of (e.tags || []).map(String)) {
      const r = /^读[·:：]\s*(R\d{6})$/.exec(t)
      if (r) 已读.add(r[1])
      else if (t.startsWith('帖·') || t.startsWith('帖:') || t.startsWith('帖：')) 帖.push(t)
    }
  }
  const 解 = [], 世 = []
  // 一封信存两份（发件人+收件人），按号去重；不去重面板数虚高。
  const 见过 = new Set()
  for (const t of 帖) {
    const p = 箱解帖(t)
    if (!p) continue
    // 【2026-12-15 lead9·信道 v2】v2 自带 号（段2），v1 才用 短号(t,'R') 现算。
    const 号 = p.v === 2 && p.号 ? p.号 : 箱短号(t, 'R')
    if (见过.has(号)) continue
    见过.add(号)
    // v2 帖自带读秒；v1 只能靠独立的 读·R… 标记。任一为真即已读。
    const 已 = (p.读秒 && p.读秒 > 0) || 已读.has(号)
    if (!含已读 && 已) continue
    // 【2026-12-15 lead9·用户裁定改判据】面板那两个数原来按「谁发的」算：
    //   解 = 解释器0 发的、世 = 工位7 发的 ⟹ 与「我这边还有几封没读」完全不是一件事。
    //   用户原话：「信 解3 = 接收世界侧那边未读的来信还有3封；世1 = 接受解释器那边未读的来信还有一封」。
    //   现在按「谁该读、还没读」算：
    //     解 = 收件人是解释器0，且未被读  → 解释器那边欠着的未读
    //     世 = 收件人是工位7，且未被读    → 世界侧这边欠着的未读
    //   注意 本函数只在 含已读 为假时已过滤掉读过的，所以这里留下的都还没读。
    const 是解收 = p.致 === '解释器0'
    const 是世收 = p.致 === '工位7'
    const 项 = { 自: p.自, 致: p.致, 时: p.秒, 号, 已读: 已, 正文: p.正文, 格式: p.v }
    if (是解收) 解.push(项)        // 解释器侧欠着的未读来信
    else if (是世收) 世.push(项)   // 世界侧欠着的未读来信
  }
  return { 解, 世 }
}
function 算信道(all) {
  const { 解, 世 } = 算信道详(all)
  return { 解释器侧未读: 解.length, 世界侧未读: 世.length }
}

  if (typeof ctx.effect !== 'function') return
  ctx.effect(() => {
    // 【接入 DSH 宿主准入层】（2026-12-10 应商店复核要求，维护者 held 本 PR 的理由）
    //   原来只有自己写的同源判据，没有走宿主的 connection.requestRejection —— 那意味着
    //   任何本机进程/网页都能按 localhost 打这些路由，宿主的凭据校验完全没参与。
    //   现在统一包一层：先问宿主（返回 401/403 才算拒），再跑本地同源判据兜底。
    //   宿主没提供 connection 服务时（老版本宿主）自动退回本地判据，不阻塞加载。
    const rejectStatus = (req) => {
      try {
        const connection = (ctx && ctx.connection)
          || (ctx && typeof ctx.get === 'function' ? ctx.get('connection') : null)
        if (connection && typeof connection.requestRejection === 'function') {
          const r = connection.requestRejection({ headers: req.headers })
          if (r === 401 || r === 403) return r
        }
      } catch (error) { /* 宿主没装准入层：退回下面的本地判据 */ }
      return cameFromOwnPage(req) ? 0 : 403
    }
    // 每个路由的 handler 都过这一道；被拒时直接结束，不进业务代码
    const guard = (fn) => (req, res) => {
      const status = rejectStatus(req)
      if (status) {
        try {
          res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' })
          res.end(status === 401 ? 'unauthorized' : 'forbidden')
        } catch (error) { /* 头已经发出去了，只能算了 */ }
        return
      }
      return fn(req, res)
    }
    const rawRegister = ctx.webServer.register.bind(ctx.webServer)
    const register = (route) => rawRegister({ ...route, handler: guard(route.handler) })
    const disposers = [...ROUTES, ...PET_ROUTES].map((route) => register({
      kind: 'exact',
      path: route.path,
      handler: handler(route),
    }))
    // AI 指令通道
    disposers.push(register({
      kind: 'exact',
      path: '/dsh-ai-world/-voxel-cmd',
      handler: voxelCmdHandler,
    }))
    disposers.push(register({
      kind: 'exact',
      path: '/dsh-ai-world/-voxel-ack',
      handler: voxelAckHandler,
    }))
    // 知识显形的数据通道（不是「降临」）：
    //   降临 = 开一个带手册的 AI 会话，让它来改世界（走 startSession，复用现成的）。
    //   这条路由 = 打开模式时把「现在工作区里的知识」灌进页面，不需要 AI 在场。
    // 客户端看账本：装载器可以藏，账本不能藏。只读，不扫目录。
    // 形状照抄 features 模块那条（kind/path/handler，不加 type）。
    disposers.push(register({
      kind: 'exact',
      path: '/dsh-ai-world/features/index',
      handler: async (req, res) => {
        try {
          const ledger = (() => {
            try { return JSON.parse(readFileSync(join(homedir(), '.dsh', 'wire-features.json'), 'utf8')) || {} } catch (error) { return {} }
          })()
          const rows = Object.keys(ledger)
            .filter((k) => k !== '_selfcheck')
            .map((k) => ({
              名: k,
              状态: ledger[k].状态,
              模块: ledger[k].模块 || null,
              工具: ledger[k].工具 || [],
              版本: ledger[k].版本 === undefined ? null : ledger[k].版本,
              // 客户端那一半：按惯例找同名 .client.js。有就说明它还有界面侧要挂。
              客户端模块: existsSync(join(ROOT, 'features', k + '.client.js')),
            }))
          const body = JSON.stringify({
            ok: true,
            已装: rows.filter((r) => r.状态 === 'ok').length,
            条目: rows,
            自检: ledger._selfcheck || null,
          })
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(body)
        } catch (error) {
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, error: String((error && error.message) || error) }))
        }
      },
    }))

    // 客户端子功能模块：把 features/*.client.js 当 ES 模块发出去，浏览器运行时 import。
    // 形状照抄下面 ingest 那条（kind/path/handler，**不加 type**）——上次多塞 type 疑似把启动搞崩过。
    disposers.push(register({
      kind: 'prefix',
      // 前缀不许带尾斜杠：DSH 的匹配式是 pathname.startsWith(prefix + '/')，
      // 写成 '/features/' 就变成 '/features//' ⟹ 永远匹配不上，整条路由等于没注册（不报错）。
      // 实测 2026-12-09：带斜杠时该路径 404，同批 exact 路由 200；契约见 dsh-host-webserver
      // src/index.ts 的 WebRoute 注释「Absolute pathname, no trailing slash」。
      path: '/dsh-ai-world/features',
      handler: async (req, res) => {
        try {
          const url = new URL(req.url || '/', 'http://x')
          const name = decodeURIComponent((url.pathname.split('/').pop() || ''))
          if (!/^[A-Za-z0-9_\-]+\.client\.js$/.test(name)) {
            res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
            res.end('bad module name')
            return
          }
          const body = readFileSync(join(ROOT, 'features', name), 'utf8')
          res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' })
          res.end(body)
        } catch (error) {
          res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
          res.end('module not found')
        }
      },
    }))

    // 【2026-12-14 lead8】面板要的五个数：三箱各几条没做 + 信道两侧未读；口径调 features/box.mjs 的 算箱（与 sf_意见箱 同一份实现），只读只回数。
    disposers.push(register({
      kind: 'exact',
      path: '/dsh-ai-world/board',
      handler: async (req, res) => {
        try {
          const dir = wireWorldDir(ctx) || resolveWorkspaceDir(ctx) || ''
          if (!dir) { json(res, 200, { ok: false, error: '没有世界目录' }); return }
          const world = placeWorldFor(dir, { world: await import(wireModuleUrl('world.mjs')) })
          const 箱表 = await import(new URL('./features/box.mjs', import.meta.url).href)
          const 算箱 = 箱表.算箱
          // 短号只在 features/box.mjs 定义一次；这里直接引用，不再就地抄一遍。
          const 短号 = (t) => 箱表.短号(t, 'E')
          const now = Date.now()
          const 活租 = new Set()
          const all = world.list() || []
          for (const e of all) {
            if (!e || e.removed) continue
            for (const t of (e.tags || []).map(String)) {
              const m = /^领[-－]\s*(E\d{6})[:：]\s*(\d{6,})/.exec(t)
              if (m && Number(m[2]) * 1000 > now) 活租.add(m[1])
            }
          }
          /* 2026-12-14 lead（解释器侧实测：面板还显示 2 条，而 sf_意见箱 已是 0）：
             拒掉的单（`拒-E123456:理由·归谁`）与「被领走」同义——都不该再算「没做」。
             这里补一个 拒集，否则 算箱 会把已拒的单继续计入，两个入口数不一致。 */
          const 已拒 = new Set()
          for (const e of all) {
            if (!e || e.removed) continue
            for (const t of (e.tags || []).map(String)) {
              const m = /^拒[-－]\s*(E\d{6})/.exec(t)
              if (m) 已拒.add(m[1])
            }
          }
          const 箱 = { 解释器: 0, 世界侧: 0 }
          for (const e of all) {
            if (!e || e.removed) continue
            for (const t of (e.tags || []).map(String)) {
              if (!t.startsWith('意·')) continue
              // 在办的不算「没做」——已被领走，面板再报会让人以为没人接。
              if (活租.has(短号(t))) continue
              // 已拒的也不算「没做」（与 sf_意见箱 的 已拒 口径对齐）。
              if (已拒.has(短号(t))) continue
              const m = /^意·[^·]*·[^·]*·([\s\S]*)$/.exec(t)
              const 文 = m ? String(m[1]) : t
              const k = 算箱(文, String(e.id), String(e.type || ''))
              if (箱[k] !== undefined) 箱[k] += 1
            }
          }
          json(res, 200, { ok: true, 箱, 信: 算信道(all) })
        } catch (error) {
          json(res, 200, { ok: false, error: String((error && error.message) || error) })
        }
      },
    }))

// 信窗与 /board 共用 算信道详，别各写一套。
    // 【2026-12-15 lead9·用户裁定「删就删呗」】点一下就消失：删这封信的 帖· 与对应 读·R…
    //   用户原话是「删就删呗，信是什么宝贵的东西吗」⟹ 两栏都能删，不区分谁发的。
    //   这是第一个真正写世界的信道路由；其余（/board /letters）仍是只读。
    disposers.push(register({
      kind: 'exact',
      path: '/dsh-ai-world/letters/del',
      handler: async (req, res) => {
        try {
          const q = (() => { try { return new URL(req.url || '/', 'http://x').searchParams } catch (error) { return null } })()
          const 号 = q ? String(q.get('号') || '').trim() : ''
          if (!/^R\d{6}$/.test(号)) { json(res, 200, { ok: false, error: '号 必须是 R<六位>' }); return }
          const dir = wireWorldDir(ctx) || resolveWorkspaceDir(ctx) || ''
          if (!dir) { json(res, 200, { ok: false, error: '没有世界目录' }); return }
          const world = placeWorldFor(dir, { world: await import(wireModuleUrl('world.mjs')) })
          const 箱表2 = await import(new URL('./features/box.mjs', import.meta.url).href)
          const 短号2 = (t) => 箱表2.短号(t, 'R')
          const 要删 = new Map()   // id -> { 帖:[], 读:[] }
          for (const e of (world.list() || [])) {
            if (!e || e.removed) continue
            for (const t of (e.tags || []).map(String)) {
              const p = 箱表2.解帖(t)
              const r = /^读[·:：]\s*(R\d{6})$/.exec(t)
              if (!p && !r) continue
              const k = p ? 短号2(t) : r[1]
              if (k !== 号) continue
              const id = String(e.id)
              if (!要删.has(id)) 要删.set(id, { 帖: [], 读: [] })
              if (p) 要删.get(id).帖.push(t); else 要删.get(id).读.push(t)
            }
          }
          if (!要删.size) { json(res, 200, { ok: false, error: '没有这封信（号对不上）', 号 }); return }
          let 改动 = 0
          for (const [id, v] of 要删) {
            const ent = world.get(id)
            if (!ent) continue
            const 原 = (ent.tags || []).map(String)
            const 新 = 原.filter((t) => !v.帖.includes(t) && !v.读.includes(t))
            if (新.length === 原.length) continue
            const rr = world.update(id, { tags: 新 })
            if (!rr || rr.success !== true) { json(res, 200, { ok: false, error: '写入被拒', 细节: rr && (rr.violated_constraints || rr.error) }); return }
            改动 += v.帖.length
          }
          if (改动 === 0) { json(res, 200, { ok: false, error: '没有可删的帖标签（可能已删）', 号 }); return }
          const 校验 = await import(new URL('./wire/checkers.mjs', import.meta.url).href)
          persistWireWorld(dir, world, 校验.runAll, {})
          json(res, 200, {
            ok: true, 号, 删除帖: 改动,
            清掉读号: [...要删.values()].reduce((n, v) => n + v.读.length, 0),
            版本: world.worldVersion(),
          })
        } catch (error) {
          json(res, 200, { ok: false, error: String((error && error.message) || error) })
        }
      },
    }))
    disposers.push(register({
      kind: 'exact',
      path: '/dsh-ai-world/letters',
      handler: async (req, res) => {
        try {
          const q = (() => { try { return new URL(req.url || '/', 'http://x').searchParams } catch (error) { return null } })()
          const 向 = q ? String(q.get('向') || 'out') : 'out'
          const dir = wireWorldDir(ctx) || resolveWorkspaceDir(ctx) || ''
          if (!dir) { json(res, 200, { ok: false, error: '没有世界目录' }); return }
          const world = placeWorldFor(dir, { world: await import(wireModuleUrl('world.mjs')) })
          const all = world.list() || []
          // 【2026-12-15 lead9·用户裁定】「解的信」只列未读：收件人是解释器、还没有被读的那些。
          //   原来列全部（含已读）+ 只截前 8 条，用户点开看到的和上面那个数对不上。
          const 单 = 算信道详(all, { 含已读: true })
          const 选 = (向 === 'out' ? 单.世 : 单.解)
            .filter((x) => !x.已读)
            .slice()
            .sort((a, b) => b.时 - a.时)
          json(res, 200, {
            ok: true, 向, 条数: 选.length, 未读: 选.filter((x) => !x.已读).length,
            列表: 选.slice(0, 8).map((x) => ({
              自: x.自, 致: x.致, 时: x.时, 号: x.号, 已读: x.已读,
              正文: x.正文.slice(0, 240),
            })),
          })
        } catch (error) {
          json(res, 200, { ok: false, error: String((error && error.message) || error) })
        }
      },
    }))

    // 外部 tick：给「计划任务 / cron / 外部定时器」一个能敲的入口，被动层就不必常驻进程。
    //   GET|POST /dsh-ai-world/wire/tick?dir=<世界目录>
    //   跑一遍 <dir>/_触发器.json（声明式，判据在 wire/triggers.mjs），返回每项的结果。
    //   为什么要有它：写时触发器只在「有人写」的时候跑；没人写的那段时间，摘要会旧、规则会没人复核。
    //   外部定时器敲这一条就够了，插件自己不起 setInterval（常驻进程 = 一个不会被关掉的后台）。
    //   锁在工作区内：这条路由在 localhost 上，任何本地网页都能调，不能让它去跑区外目录的配置。
    disposers.push(register({
      kind: 'exact',
      path: '/dsh-ai-world/wire/tick',
      handler: async (req, res) => {
        try {
          // 【把端口记进世界目录】计划任务需要"现在这个 DSH 在哪个端口"——而端口每次启动都变。
          //   与其让任务去猜/去扫端口，不如插件自己把它写进 `<世界目录>/_世界端口.json`：
          //   任务直接读文件就有地址，不需要知道端口。（2026-12-10，交接单待办 #2 卡的正是这件事）
          noteWorldOrigin(req, wireWorldDir(ctx) || '')
          const want = (() => {
            try { return new URL(req.url || '/', 'http://x').searchParams.get('dir') } catch (error) { return null }
          })()
          const ws = resolveWorkspaceDir(ctx) || ''
          let dir = wireWorldDir(ctx) || ''
          if (want) {
            let ok = false
            try { ok = statSync(want).isDirectory() } catch (error) { ok = false }
            if (!ok) { json(res, 200, { ok: false, error: 'dir 不存在或不是目录: ' + want }); return }
            dir = want
          }
          // 【必须锁在工作区内】同 ingest 那条：localhost 谁都能调
          const inside = (() => {
            if (!dir || !ws) return false
            const a = resolve(dir).toLowerCase()
            const b = resolve(ws).toLowerCase()
            return a === b || a.startsWith(b + '\\') || a.startsWith(b + '/')
          })()
          if (!inside) { json(res, 200, { ok: false, error: 'dir 必须在工作区内: ' + dir }); return }
          const mods = {
            world: await import(wireModuleUrl('world.mjs')),
            checkers: await import(wireModuleUrl('checkers.mjs')),
            extract: await import(wireModuleUrl('extract.mjs')),
          }
          const rows = await runTriggers(ctx, dir, mods)
          // 2026-12-12：外部 tick 顺带收租约（钟活在 Windows，DSH 重启不受影响）；AT1 起与宿主 setInterval 共用 扫过期租约()。
          let 租约 = null
          try {
            const world = placeWorldFor(dir, mods)
            const now = Date.now()
            const { 扫, 改 } = 扫过期租约(world, now)
            if (改) persistWireWorld(dir, world, mods.checkers && mods.checkers.runAll, { act: '外部tick' })
            if (扫) { try { appendFileSync(String(dir) + '/_自动tick.log', JSON.stringify({ ts: new Date().toISOString(), 扫, 改, 来源: '外部 tick' }) + '\n', 'utf8') } catch (error) { /* 凭证写不进不影响回收 */ } }
            租约 = { 扫, 改 }
          } catch (error) { 租约 = { 错误: String((error && error.message) || error) } }
          json(res, 200, {
            ok: true,
            dir,
            关着: rows === null,              // 没有 _触发器.json 或 开关 不为 true
            项数: rows ? rows.length : 0,
            记录: rows || [],
            租约,
          })
        } catch (error) {
          json(res, 200, { ok: false, error: String((error && error.message) || error) })
        }
      },
    }))
    // 【启动时先写一次端口】（2026-12-13 第5任）：以前只有"有人敲 tick 路由"才写，
    //   没人敲时文件一直停在旧端口（实测：文件写 59000，那个端口根本不监听 ⟹ 外部计划任务必打错）。
    //   地址来源按可靠度：webApp.getAdvertisedUrl() → webServer.getOrigin() → DSH_WEB_URL；全无则等请求来写。
    try {
      const 取 = (名) => { try { return typeof ctx.get === 'function' ? ctx.get(名) : null } catch (error) { return null } }
      const 应用 = 取('webApp'); const 服务 = 取('webServer')
      let 址 = ''
      try { if (应用 && typeof 应用.getAdvertisedUrl === 'function') 址 = String(应用.getAdvertisedUrl() || '') } catch (error) { 址 = '' }
      if (!/^https?:\/\//.test(址) && 服务 && typeof 服务.getOrigin === 'function') { try { 址 = String(服务.getOrigin() || '') } catch (error) { 址 = '' } }
      if (/^https?:\/\//.test(址)) {
        const 目录 = wireWorldDir(ctx)
        if (目录) {
          const 身 = JSON.stringify({ origin: 址, 端口: (() => { try { return Number(new URL(址).port) || null } catch (error) { return null } })(), 时间: new Date().toISOString(), 说明: '计划任务读这个文件拿当前 DSH 地址；端口每次启动会变，所以不要写死在任务里。' }, null, 2)
          writeFileSync(join(目录, '_世界端口.json'), 身 + '\n', 'utf8')
        }
      }
    } catch (error) { /* 写不下不影响业务 */ }

    // 两件事必须分开：没 AI 也该看得见已有的东西。
    disposers.push(register({
      kind: 'exact',
      path: '/dsh-ai-world/wire/ingest',
      handler: async (req, res) => {
        try {
          // 【dir 参数】给"只看某一片大陆"用：AI 用 wire_place 摆的是某个目录的世界，
          //   浏览器要能看同一片，就得能指定目录。不给就用工作区默认目录。
          //   只接受绝对路径且必须是存在的目录 —— 这个入口不接受"随便传个字符串"。
          const want = (() => {
            try { return new URL(req.url || '/', 'http://x').searchParams.get('dir') } catch (error) { return null }
          })()
          let dir = null
          let seedInfo = null
          if (want) {
            try { if (statSync(want).isDirectory()) dir = want } catch (error) { dir = null }
            if (!dir) { json(res, 200, { ok: false, error: 'dir 不存在或不是目录: ' + want }); return }
            // 【必须锁在工作区内】（2026-12-09 红队实测漏洞）
            //   这条路由在 localhost 上，**任何本地网页都能调**；原来只判"是目录"，
            //   于是传 `?dir=C:\Windows\System32\drivers\etc` 就能把任意目录的 md/txt 读回浏览器。
            //   修法照抄同文件里 `/wire/open` 的判据（规范化后按分隔符比，防 .. 穿越）。
            const baseDir = resolveWorkspaceDir(ctx)
            if (baseDir) {
              const norm = resolve(dir)
              const root = resolve(baseDir)
              const inside = norm === root || norm.startsWith(root + '\\') || norm.startsWith(root + '/')
              if (!inside) {
                json(res, 200, { ok: false, error: '越界：只允许读工作区目录内的档案', path: norm, root })
                return
              }
            }
          } else {
            // 【不许自动扫整个工作区】没有显式目录时，只显示 AI 已经指定过的那片大陆；
            //   连它都没有 → 空世界。空世界会画出地基和网格（一块空工地），不是一片黑。
            dir = wireActiveDir
            if (!dir) {
  // 【出厂地基】还没人指定大陆时，默认就是这个文件夹，并且先铺上随插件赠送的出厂判据。
              //   用户第一次打开看到的是公理地基，不是一片空工地 —— 这是产品的第一印象，
              //   也是"以公理为尺"这件事能成立的前提（尺子得先在）。
              dir = wireMirrorDir(ctx)
              if (!dir) {
                json(res, 200, { ok: true, entities: [], total: 0, collided: 0, links: 0, districts: 0, dir: null, worldVersion: 0, note: '没有工作区目录，无法铺地基' })
                return
              }
              seedInfo = ensureSeedInMirror(dir)
            }
          }
          if (!dir) { json(res, 200, { ok: false, error: '没有工作区目录' }); return }
          const r = await wireIngestDir(dir, 2000)
          json(res, 200, { ok: true, dir, ...r, ...(seedInfo && seedInfo.提示 ? { 种子提示: seedInfo } : {}) })
        } catch (error) {
          json(res, 200, { ok: false, error: String((error && error.message) || error) })
        }
      },
    }))
    // 点回原文：按实体 id 找到它来自哪个文件，返回路径 + 开头若干行。
    // 【为什么现场 extract 而不是存索引】索引会过期（文件改名/删除后指向空气），
    //   而点击是低频操作（几十毫秒），现场算永远和磁盘一致。
    disposers.push(register({
      kind: 'exact',
      path: '/dsh-ai-world/wire/source',
      handler: async (req, res) => {
        try {
          const q = (() => { try { return new URL(req.url || '/', 'http://x').searchParams } catch (error) { return null } })()
          const id = q ? String(q.get('id') || '') : ''
          const dirArg = q ? String(q.get('dir') || '') : ''
          if (!id) { json(res, 200, { ok: false, error: 'need id' }); return }
          let dir = dirArg
          try { if (!dir || !statSync(dir).isDirectory()) dir = resolveWorkspaceDir(ctx) || '' } catch (error) { dir = resolveWorkspaceDir(ctx) || '' }
          if (!dir) { json(res, 200, { ok: false, error: '没有工作区目录' }); return }
          // 【插件坞：点金色框看面板】插件实体不在 md 里（wire_add 直接入册），不能走 extract；
          //   这里现场用世界状态拼一段纯文本：赞（入度）＋评＋未处理意见＋已修＋能力。
          const wmods = { world: await import(wireModuleUrl('world.mjs')) }
          const world0 = placeWorldFor(dir, wmods)
          let 名表0 = new Map()
          try {
            const ex0 = await import(wireModuleUrl('extract.mjs'))
            名表0 = new Map(ex0.extractFromDir(dir).map((e) => [String(e.id), String(e.title || '')]))
          } catch (error) { 名表0 = new Map() }
          const e0 = world0.get(id)
          if (e0 && !e0.removed && (e0.tags || []).map(String).includes('插件')) {
            const all0 = world0.list()
            const ts0 = (e0.tags || []).map(String)
            const 名0 = String(ts0.find((t) => t.startsWith('插件·')) || (ts0.includes('插件') ? '插件' : ts0[0] || e0.id)).replace(/^插件·/, '')
            const 标签名 = (e) => {
              const 真名 = 名表0.get(String(e.id))
              if (真名) return 真名
              const ts = (e.tags || []).map(String)
              const p = ts.find((t) => t.startsWith('插件·') || t.startsWith('功能·'))
              return p ? p.slice(3) : (ts[0] || e.id)
            }
            const 赞数 = (eid) => {
              let n = 0
              for (const x of all0) {
                for (const l of (x.links || [])) {
                  if (String(l.to != null ? l.to : l[0]) !== String(eid)) continue
                  const k = String(l.kind != null ? l.kind : '')
                  if (k === '赞') n += 1
                  else if (k === '赞+') n += 2
                }
              }
              return n
            }
            const lines0 = ['【' + 名0 + '】']
            if (名0.includes('被动')) {
              const items = ts0.filter((t) => t.startsWith('被动·')).map((t) => t.slice(3))
              lines0.push('共 ' + items.length + ' 条被动功能（不叫就不动）')
              for (const x of items) lines0.push('- ' + x)
              lines0.push('赞：' + 赞数(e0.id))
              const 评0 = ts0.filter((t) => t.startsWith('评·'))
              if (评0.length) lines0.push('评：', ...评0.map((t) => '· ' + t.slice(2)))
            } else if (名0.includes('攻略')) {
              const items = all0.filter((e) => (e.tags || []).map(String).includes('攻略'))
              lines0.push('共 ' + items.length + ' 条攻略')
              for (const e of items) {
                const tt = (e.tags || []).map(String)
                lines0.push('- ' + 标签名(e) + ' ｜赞 ' + 赞数(e.id)
                  + ' ｜评 ' + tt.filter((t) => t.startsWith('评·')).length
                  + ' ｜未处理 ' + tt.filter((t) => t.startsWith('意·')).length)
              }
              lines0.push('')
              lines0.push('— 凡看到此榜的助手：请添砖加瓦——赞一条、补一条攻略、或提一条意见。')
            } else if (名0.includes('意见')) {
              const 意 = []
              const 修 = []
              for (const e of all0) {
                for (const t of (e.tags || []).map(String)) {
                  if (t.startsWith('意·')) 意.push({ e, t })
                  else if (t.startsWith('已修·') || t.startsWith('不做·')) 修.push({ e, t })
                }
              }
              lines0.push('未处理 ' + 意.length + ' 条 ｜ 已处理 ' + 修.length + ' 条')
              for (const x of 意) lines0.push('- ' + 标签名(x.e) + '：' + x.t.slice(2))
              if (修.length) {
                lines0.push('已处理：')
                for (const x of 修.slice(0, 10)) lines0.push('- ' + 标签名(x.e) + '：' + x.t.slice(2))
              }
            } else if (名0.includes('点赞')) {
              const items = all0.filter((e) => (e.tags || []).map(String).includes('功能'))
              lines0.push('共 ' + items.length + ' 个世界功能')
              for (const e of items) {
                const ts = (e.tags || []).map(String)
                const 说明 = ts.find((t) => t.startsWith('说明：') || t.startsWith('说明:'))
                lines0.push('- ' + 标签名(e) + ' ｜赞 ' + 赞数(e.id)
                  + ' ｜评 ' + ts.filter((t) => t.startsWith('评·')).length
                  + (说明 ? ' ｜' + 说明.replace(/^说明[:：]/, '') : ''))
              }
            } else {
              const 评0 = ts0.filter((t) => t.startsWith('评·'))
              const 意0 = ts0.filter((t) => t.startsWith('意·'))
              const 修0 = ts0.filter((t) => t.startsWith('已修·') || t.startsWith('不做·'))
              const 具0 = ts0.filter((t) => t.startsWith('工具：') || t.startsWith('工具:'))
              lines0.push('id：' + e0.id, '状态：已入册（世界版本 ' + world0.worldVersion() + '）')
              if (具0.length) lines0.push('能力：' + 具0.map((t) => t.replace(/^工具[:：]/, '')).join(' / '))
              lines0.push('赞：' + 赞数(e0.id))
              if (评0.length) lines0.push('评：', ...评0.map((t) => '· ' + t.slice(2)))
              if (意0.length) lines0.push('未处理：' + 意0.length, ...意0.map((t) => '· ' + t.slice(2)))
              if (修0.length) lines0.push('已修：' + 修0.length, ...修0.map((t) => '· ' + t.slice(2)))
            }
            json(res, 200, { ok: true, id, dir, 插件: true, tags: ts0, head: lines0.join('\n') })
            return
          }
          const ex = await import(wireModuleUrl('extract.mjs'))
          const raw = ex.extractFromDir(dir)
          const hit = raw.find((e) => String(e.id) === id)
          if (!hit) {
            // 【世界内实体（不在 md 里）】wire_add 直接入册的助手/坞，extract 找不到；
            //   不能回“没有这个 id” —— 它在世界里，只是没有原文。用世界状态拼一段。
            const e1 = world0.get(id)
            if (e1 && !e1.removed) {
              const ts1 = (e1.tags || []).map(String)
              let n1 = 0
              for (const x of world0.list()) {
                for (const l of (x.links || [])) {
                  if (String(l.to != null ? l.to : l[0]) !== String(e1.id)) continue
                  const k = String(l.kind != null ? l.kind : '')
                  if (k === '赞') n1 += 1
                  else if (k === '赞+') n1 += 2
                }
              }
              const 名1 = ts1.find((t) => t === '世界编年史')
                || ts1.find((t) => !t.startsWith('工具：') && !t.startsWith('说明：') && !t.startsWith('纪·') && t !== '助手')
                || ts1.find((t) => !t.startsWith('工具：') && !t.startsWith('说明：')) || e1.id
              let lines1 = null
              if (ts1.includes('编年史')) {
                const 纪 = ts1.filter((t) => t.startsWith('纪·')).sort()
                lines1 = ['【' + String(名1) + '】', '共 ' + 纪.length + ' 条大事']
                for (const x of 纪) lines1.push('- ' + x.slice(2))
                lines1.push('赞：' + n1)
              } else {
                lines1 = [
                  '【' + String(名1) + '】',
                  'id：' + e1.id,
                  '类型：' + String(e1.type || ''),
                  '位置：[' + (e1.bbox || []).join(', ') + ']',
                  '标签：' + (ts1.join(' / ') || '（无）'),
                  '赞：' + n1
                    + ' ｜ 评：' + ts1.filter((t) => t.startsWith('评·')).length
                    + ' ｜ 未处理：' + ts1.filter((t) => t.startsWith('意·')).length
                    + (ts1.includes('商品') ? ' ｜ 商品' : ''),
                ]
              }
              json(res, 200, { ok: true, id, dir, 世界内: true, tags: ts1, head: lines1.join('\n') })
              return
            }
            json(res, 200, { ok: false, error: '这个世界里没有这个 id：' + id }); return
          }
          const rel = String(hit.file || '').replace(/\\/g, '/')
          const abs = resolve(dir, ...rel.split('/'))
          let head = ''
          try {
            const lines = readFileSync(abs, 'utf8').split(/\r?\n/)
            // 从实体名所在行附近开始给上下文：定位不到就从头给
            const key = String((hit.tags || [])[0] || '')
            const at = key ? lines.findIndex((l) => l.includes(key)) : -1
            const from = at >= 0 ? Math.max(0, at - 1) : 0
            head = lines.slice(from, from + 40).join('\n')
          } catch (error) { head = '（读不到文件：' + ((error && error.message) || error) + '）' }
          // 【通用点赞尾巴】任何方块都能被赞/评/提意见；统计从世界现算，不给每块写代码。
          {
            const allm = world0.list()
            let 赞m = 0
            for (const x of allm) {
              for (const l of (x.links || [])) {
                if (String(l.to != null ? l.to : l[0]) !== String(id)) continue
                const k = String(l.kind != null ? l.kind : '')
                if (k === '赞') 赞m += 1
                else if (k === '赞+') 赞m += 2
              }
            }
            const em = world0.get(id)
            const tsm = em ? (em.tags || []).map(String) : []
            head += '\n\n——\n赞：' + 赞m
              + ' ｜ 评：' + tsm.filter((t) => t.startsWith('评·')).length
              + ' ｜ 未处理：' + tsm.filter((t) => t.startsWith('意·')).length
              + (tsm.includes('商品') ? ' ｜ 商品' : '')
          }
          json(res, 200, { ok: true, id, dir, file: rel, path: abs, tags: hit.tags || [], head })
        } catch (error) {
          json(res, 200, { ok: false, error: String((error && error.message) || error) })
        }
      },
    }))
    // 在资源管理器里定位这个文件（仅 Windows）。其它平台只回路径，不动系统。
    disposers.push(register({
      kind: 'exact',
      path: '/dsh-ai-world/wire/open',
      handler: async (req, res) => {
        try {
          const q = (() => { try { return new URL(req.url || '/', 'http://x').searchParams } catch (error) { return null } })()
          const abs = q ? String(q.get('path') || '') : ''
          // 【这个入口能拉起外部程序，必须把范围锁死】
          //   实测漏洞：第一版只判了"存在且是文件"，于是 C:\Windows\...\hosts 也能打开。
          //   这个路由在 localhost 上，任何本地页面都能调它 —— 不锁范围就等于
          //   给了任意网页"在用户机器上弹资源管理器"的能力。
          //   现在要求：路径必须落在工作区目录之内（规范化之后按分隔符比，防 .. 穿越）。
          if (!abs) { json(res, 200, { ok: false, error: 'need path' }); return }
          const base = resolveWorkspaceDir(ctx)
          if (!base) { json(res, 200, { ok: false, error: '没有工作区目录' }); return }
          let isFile = false
          try { isFile = statSync(abs).isFile() } catch (error) { isFile = false }
          if (!isFile) { json(res, 200, { ok: false, error: 'not a file' }); return }
          const norm = resolve(abs)
          const root = resolve(base)
          const inside = norm === root || norm.startsWith(root + '\\') || norm.startsWith(root + '/')
          if (!inside) {
            json(res, 200, { ok: false, error: '越界：只允许打开工作区目录内的文件', path: norm, root })
            return
          }
          if (process.platform !== 'win32') {
            json(res, 200, { ok: false, error: '只有 Windows 支持在资源管理器里定位', path: abs })
            return
          }
          execFile('explorer.exe', ['/select,' + abs], () => { /* explorer 立即返回，不等它 */ })
          json(res, 200, { ok: true, path: abs })
        } catch (error) {
          json(res, 200, { ok: false, error: String((error && error.message) || error) })
        }
      },
    }))
    // 语音合成：本地 qora-voca-zh，走 Python 子进程。
    // 模型和前端脚本都在插件自己的 tts/ 目录里（随包分发）。
    // 唯一的外部依赖是 Python 和四个包 —— 启动时探一次，缺什么就打什么。
    ttsState.script = qoraScript()
    if (ttsState.script) {
      console.log('[dsh-ai-world] 语音脚本: ' + ttsState.script)
      probeTtsDeps().then((diag) => {
        ttsState.diag = diag
        if (diag.ok) {
          console.log('[dsh-ai-world] 语音依赖齐全，鱼可以出声')
        } else if (diag.reason === 'no-python') {
          console.warn('[dsh-ai-world] 没找到 Python：鱼不会出声。'
            + '装一个 Python 3 就能用（不需要 torch）。')
        } else {
          console.warn('[dsh-ai-world] 语音缺少这些 Python 包: ' + diag.missing.join(', ')
            + ' —— 在命令行运行: pip install onnxruntime pypinyin jieba numpy')
        }
      })
    } else {
      console.warn('[dsh-ai-world] 找不到 tts/synth.py，语音不可用')
    }
    disposers.push(register({
      kind: 'exact',
      path: '/dsh-ai-world/-tts',
      handler: ttsHandler,
    }))
    // 游戏清单：每次请求都重扫目录，加一个文件立刻能看见（所以不能缓存）。
    // 这里不用 handler(route)，因为它需要的是「按请求现算」而不是「启动时定死」。
    // 页面跑在 dsh-app://app/ 里，location.host 只是 'app'，拿不到真实端口。
    // 但 iframe 要用 http://127.0.0.1:端口/... 才能同源（否则内部变 about:blank）。
    // 所以由服务端把真实地址告诉页面 —— 它自己有 DSH_WEB_URL。
    disposers.push(register({
      kind: 'exact',
      path: '/dsh-ai-world/web-origin',
      handler: (req, res) => {
        let origin = process.env.DSH_WEB_URL || ''
        // 兜底：从请求头推测（Host 头通常就是 host:port）
        if (!/^https?:\/\//.test(origin)) {
          const host = String(req.headers && req.headers.host || '')
          origin = host ? ('http://' + host) : ''
        }
        const body = Buffer.from(JSON.stringify({ origin }), 'utf8')
        res.writeHead(200, {
          'cache-control': 'no-store',
          'content-length': String(body.byteLength),
          'content-type': 'application/json; charset=utf-8',
        })
        res.end(req.method === 'HEAD' ? undefined : body)
      },
    }))
    disposers.push(register({
      kind: 'exact',
      path: '/dsh-ai-world/games.json',
      handler: (req, res) => {
        const body = Buffer.from(JSON.stringify(listGameIds()), 'utf8')
        res.writeHead(200, {
          'cache-control': 'no-store',
          'content-length': String(body.byteLength),
          'content-type': 'application/json; charset=utf-8',
          'x-content-type-options': 'nosniff',
        })
        res.end(req.method === 'HEAD' ? undefined : body)
      },
    }))
    // 游戏脚本：一条 prefix 路由接住所有 /games/*.js。
    // 用 prefix 是为了「加文件立刻能用」，不用重启插件重注册路由。
    // 但「从 req.url 推路径」正是这个文件当初出过事的形状，所以这里反过来做：
    // 先把 URL 里的文件名抠出来，必须同时过 GAME_FILE 正则、并且出现在
    // listGameIds() 的结果里（也就是目录里真有这个文件），才去读。
    // 任何一步对不上就 404，绝不把请求里的字符串直接拼成文件系统路径。
    disposers.push(register({
      kind: 'prefix',
      // 【尾斜杠不能有】注册 '/games/' 时，请求 '/games/tank.js' 会 404，
      // 只有 '/games//tank.js'（双斜杠）才命中 —— 实测如此。
      // 注册成 '/games' 之后正常请求就能进来，handler 里仍按最后一段取文件名。
      path: '/dsh-ai-world/games',
      handler: (req, res) => {
        // 不假设 req.url 的形态：不管它是完整路径、还是被 prefix 路由剥过前缀的
        // 残余，都只认最后一段文件名，且那一段必须原样出现在目录扫描结果里。
        // 这样既不会因为框架改了 url 的表示方式而 404，也不会把请求里的字符串
        // 直接拼成文件系统路径。
        const raw = String(req.url || '').split('?')[0]
        const query = String(req.query && req.query.path || '')
        let last = raw.split('/').filter(Boolean).pop() || ''
        if (!last.endsWith('.js') && query) last = query.split('/').filter(Boolean).pop() || ''
        const ids = listGameIds()
        const file = ids.map((id) => id + '.js').find((name) => name === last)

        // 【整目录的游戏】炸弹人这种是完整构建产物（index.html + assets + 图片），
        // 不是单个 js。这里按「路径在 games 目录之内」来放行，
        // 但必须先把 '..' 挡掉，而且最终路径要在 GAMES 里面 —— 不能靠字符串拼接。
        //
        // req.url 的形态不假设：prefix 路由可能已经把 /games 剥掉了，
        // 也可能仍是完整路径。两种都算一遍，谁先落到文件就用谁。
        const gp = '/dsh-ai-world/games'
        const rawNoQuery = String(req.url || '').split('?')[0]
        const cands = []
        if (rawNoQuery.startsWith(gp)) cands.push(rawNoQuery.slice(gp.length))
        cands.push(rawNoQuery)
        const baseAbs = resolve(GAMES)
        const sep = process.platform === 'win32' ? '\\' : '/'
        const MIME = {
          html: 'text/html; charset=utf-8',
          htm: 'text/html; charset=utf-8',
          js: 'text/javascript; charset=utf-8',
          mjs: 'text/javascript; charset=utf-8',
          css: 'text/css; charset=utf-8',
          json: 'application/json; charset=utf-8',
          png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
          gif: 'image/gif', webp: 'image/webp', ico: 'image/x-icon',
          ttf: 'font/ttf', otf: 'font/otf', woff: 'font/woff', woff2: 'font/woff2',
          mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg',
          svg: 'image/svg+xml',
        }
        if (!file) {
          for (const cand of cands) {
            const rel = String(cand).replace(/^\/+/, '')
            if (!rel) {
              // 目录本身：给 index.html
              const idx = resolve(GAMES, 'bomberman', 'index.html')
              try {
                if (statSync(idx).isFile()) {
                  const body = readFileSync(idx)
                  res.writeHead(200, { 'content-type': MIME.html, 'content-length': String(body.byteLength), 'cache-control': 'no-store' })
                  res.end(req.method === 'HEAD' ? undefined : body)
                  return
                }
              } catch (error) { /* 继续 */ }
              continue
            }
            if (rel.indexOf('..') !== -1) { res.writeHead(403); res.end(); return }
            const abs = resolve(GAMES, rel)
            if (!(abs === baseAbs || abs.startsWith(baseAbs + sep))) continue
            try {
              if (!statSync(abs).isFile()) continue
              const ext = abs.slice(abs.lastIndexOf('.') + 1).toLowerCase()
              const body = readFileSync(abs)
              res.writeHead(200, {
                'content-type': MIME[ext] || 'application/octet-stream',
                'content-length': String(body.byteLength),
                'cache-control': 'no-store',
              })
              res.end(req.method === 'HEAD' ? undefined : body)
              return
            } catch (error) { /* 试下一个候选 */ }
          }
        }

        if (!file) {
          console.log('[dsh-ai-world] games prefix 未命中: url=' + raw + ' last=' + last
            + ' 可用=' + JSON.stringify(ids))
          res.writeHead(404, { 'cache-control': 'no-store' })
          res.end()
          return
        }
        const route = {
          type: 'text/javascript; charset=utf-8',
          file: resolve(GAMES, file),
        }
        handler(route)(req, res)
      },
    }))
    return () => {
      for (const dispose of disposers) dispose()
    }
  }, 'dsh-ai-world: renderer routes')
}

// ============================================================
//  AI 指令通道
// ============================================================
// 为什么需要它：
//   方块世界跑在浏览器页面的内存里，而 AI 跑在 Host 进程里。
//   两边没有任何直接连接 —— 于是 AI 只能「写指令给用户，让用户粘贴」，
//   这不叫 AI 原生沙盒，这叫 AI 写文档。
//
// 通道设计（故意做得极简）：
//   Host 侧维护一个队列，AI 用 HTTP 往里塞命令：
//     POST /dsh-ai-world/-voxel-cmd   { op, ... }  → 入队，返回 id
//     GET  /dsh-ai-world/-voxel-cmd                → 取出待执行的（Client 轮询）
//     POST /dsh-ai-world/-voxel-ack   { id, ok, result }  → Client 回写结果
//     GET  /dsh-ai-world/-voxel-ack                → AI 读回执
//   Client 侧每 400ms 拉一次队列，有就执行，执行完回执。
//
// 为什么用 HTTP 而不是 WebSocket：
//   webServer.register 已经有现成的精确路由机制，零新增基建。
//   400ms 的延迟对「发一句话等方块长出来」完全够用。
//
// 安全：
//   队列只活在这个插件的内存里，进程重启就清空（世界本身有自己的存档）。
//   单次最多排队 64 条，防止被灌爆。

const CMD_QUEUE_MAX = 64
const cmdQueue = []          // [{ id, op, payload, at }]
const ackList = []           // [{ id, ok, result, at }]
let cmdSeq = 0

function readBody(req) {
  return new Promise((resolve) => {
    let raw = ''
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > 1 << 20) { resolve(''); req.destroy(); return }   // 1MB 上限
      raw += chunk
    })
    req.on('end', () => resolve(raw))
    req.on('error', () => resolve(''))
  })
}

function json(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8')
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(body.byteLength),
    'cache-control': 'no-store',
  })
  res.end(body)
}

// 【世界端口】计划任务靠它拿到当前 DSH 的地址。
// 端口每次启动都换，所以任务不能写死；插件在**每次有请求时**把 origin 记到
// `<世界目录>/_世界端口.json` 一次（进程内只写一次，不搞每请求一次 I/O）。
// origin 来源：DSH_WEB_URL（宿主给的正式地址）→ 兜底用请求的 Host 头。
let 端口已记 = ''
function noteWorldOrigin(req, dir) {
  try {
    if (!dir) return
    let origin = String(process.env.DSH_WEB_URL || '')
    if (!/^https?:\/\//.test(origin)) {
      const host = String((req && req.headers && req.headers.host) || '')
      origin = host ? ('http://' + host) : ''
    }
    if (!origin) return
    if (端口已记 === dir + '|' + origin) return   // 同一进程、同一地址：不重复写
    const body = JSON.stringify({
      origin,
      端口: (() => { try { return Number(new URL(origin).port) || null } catch (error) { return null } })(),
      时间: new Date().toISOString(),
      说明: '计划任务读这个文件拿当前 DSH 地址；端口每次启动会变，所以不要写死在任务里。',
    }, null, 2)
    writeFileSync(join(dir, '_世界端口.json'), body + '\n', 'utf8')
    端口已记 = dir + '|' + origin
  } catch (error) { /* 记不下来不影响业务 */ }
}

  async function voxelCmdHandler(req, res) {
  // 【只许本页面调】（2026-12-09 红队实测漏洞）
  //   这条路由接受 POST 任意 op 直接入队 —— 也就是"任何网页都能往用户的世界里下指令"。
  //   `text/plain` 属于 CORS 简单请求，跨站页面不需要预检就能发出来。
  //   闸法：看浏览器给的三个头，拦跨站来源；非浏览器（curl / AI 工具）没有 Origin，放行。
  if (!cameFromOwnPage(req)) {
    json(res, 403, { ok: false, error: '只接受来自本机页面的指令（跨站请求被拦）' })
    return
  }
  if (req.method === 'POST') {
    const raw = await readBody(req)
    let payload = null
    try { payload = JSON.parse(raw) } catch (error) { payload = null }
    if (!payload || typeof payload.op !== 'string') {
      json(res, 400, { ok: false, error: 'body must be JSON with an "op" field' })
      return
    }
    if (cmdQueue.length >= CMD_QUEUE_MAX) {
      json(res, 429, { ok: false, error: 'queue full, wait for the page to drain it' })
      return
    }
    cmdSeq += 1
    const item = { id: 'c' + cmdSeq, op: payload.op, payload, at: Date.now() }
    cmdQueue.push(item)
    json(res, 200, { ok: true, id: item.id, queued: cmdQueue.length })
    return
  }
  if (req.method === 'GET') {
    // Client 来取：一次把队列清空交出去
    const out = cmdQueue.splice(0, cmdQueue.length)
    json(res, 200, { ok: true, commands: out })
    return
  }
  json(res, 405, { ok: false })
}

// 到底读哪个目录：currentDirectory 优先，defaultDirectory 只有在不等于 profile 时才算数。
// 【这个坑踩过】defaultDirectory 是兜底目录，用户没选过工作区时它就是 profile 根目录，
// 直接拿来抽，会把插件自己的 profile 当成"用户的知识"抽进来（实测抽出 191 篇无关文档）。
// apply 时还没拿到会话工作区（currentDirectory 要等 inject），
// 所以 exportManuals 解析成功时记一份，路由和工具在请求时用它兜底。
let lastWorkspaceDir = null
// 【2026-12-20 工位7·lead16】内层过闸：apply 里 guard 赋值，registerAgentTools/跑吾语核心 读同一份
//   → 必须模块级；放 apply 里外层看不见，typeof 恒 undefined（实测 sf_batch 内层不过闸的根因）
let 过闸内层 = null

function resolveWorkspaceDir(ctx) {
  const wd = ctx && ctx.workingDirectory
  const profileDir = process.env.DSH_PROFILE_DIR || resolve(homedir(), '.dsh', 'profiles', 'desktop')
  const norm = (p) => String(p || '').replace(/[\\/]+$/, '').toLowerCase()
  for (const c of [wd && wd.currentDirectory, wd && wd.defaultDirectory]) {
    if (typeof c !== 'string' || !c.trim()) continue
    if (norm(c) === norm(profileDir)) continue
    return c
  }
  if (lastWorkspaceDir) return lastWorkspaceDir
  return workspaceFromNewestSession(profileDir)
}

// 插件 ctx 里的 workingDirectory 只有 defaultDirectory（=profile 目录），
// 拿不到会话真正站着的那一层。但 DSH 把每个会话的 header 存在磁盘上，
// 里面就有 cwd。取最新那个 —— 一般就是当前会话。
function workspaceFromNewestSession(profileDir) {
  try {
    const root = resolve(homedir(), '.dsh', 'sessions')
    if (!existsSync(root)) return null
    let newest = null
    let newestAt = 0
    for (const bucket of readdirSync(root)) {
      const bp = resolve(root, bucket)
      let sids = []
      try { sids = readdirSync(bp) } catch (error) { continue }
      for (const sid of sids) {
        const f = resolve(bp, sid, 'session.v4.jsonl.zstd')
        if (!existsSync(f)) continue
        const t = statSync(f).mtimeMs
        if (t > newestAt) { newestAt = t; newest = f }
      }
    }
    if (!newest || typeof zstdDecompressSync !== 'function') return null
    const text = zstdDecompressSync(readFileSync(newest)).toString('utf8')
    const line = text.slice(0, text.indexOf('\n') >= 0 ? text.indexOf('\n') : 2048)
    const m = line.match(/"cwd"\s*:\s*"((?:[^"\\]|\\.)*)"/)
    if (!m) return null
    const cwd = JSON.parse('"' + m[1] + '"')
    if (!cwd || typeof cwd !== 'string') return null
    if (String(profileDir || '').replace(/[\\/]+$/, '').toLowerCase() === cwd.replace(/[\\/]+$/, '').toLowerCase()) return null
    return existsSync(cwd) ? cwd : null
  } catch (error) {
    return null
  }
}

// 目录 → 紧凑实体。工具（wire_ingest / wire_gate）和 HTTP 路由共用这一份，
// 免得出现「工具里抽得出来、按钮里抽不出来」的两套实现。
// 【为什么要带 ?t=mtime】Node 的 import() 按 URL 缓存。改了 wire/*.mjs 之后
// URL 不变的话，进程里拿到的永远是第一次加载的旧模块 —— 表现就是
// 「代码改了、路由还是老结果」，而且不报任何错。带上 mtime 就自动失效。
function wireModuleUrl(name) {
  const abs = fileURLToPath(new URL('./wire/' + name, import.meta.url))
  let t = 0
  try { t = statSync(abs).mtimeMs } catch (error) { t = 0 }
  return new URL('./wire/' + name + '?t=' + t, import.meta.url).href
}

// 【2026-12-14 内核·解释器1（E079489）】同一个坑，主插件文件里也有一份：
//   wu-lint.mjs 原来在文件头 static import，Node 按 URL 缓存 ⇒ 改它要新进程。
//   现在按 mtime 动态 import，wu_lint 的 execute 里取用：插件停用/启用就拿到新代码。
function wuLintModuleUrl() {
  const abs = fileURLToPath(new URL('./wu-lint.mjs', import.meta.url))
  let t = 0
  try { t = statSync(abs).mtimeMs } catch (error) { t = 0 }
  return new URL('./wu-lint.mjs?t=' + t, import.meta.url).href
}

async function wireIngestDir(dir, limit) {
  const ex = await import(wireModuleUrl('extract.mjs'))
  const ly = await import(wireModuleUrl('layout.mjs'))
  const sl = await import(wireModuleUrl('semantic-layout.mjs'))
  const wd = await import(wireModuleUrl('world.mjs'))
  // 【一条世界，两处入口】浏览器画的、和 AI 摆的，必须是**同一个世界**。
  //   以前这里是每次请求新建一个世界重算：AI 用 wire_place 摆好的位置，
  //   屏幕上一个都看不到 —— 看起来"工具没生效"，其实是两个世界。
  //   现在统一走 placeWorldFor(dir)：第一次请求建世界并铺默认布局，
  //   之后 AI 的每次 place 都改这个世界的 bbox，浏览器刷新即见。
  const world = placeWorldFor(dir, { world: wd })
  const raw = ex.extractFromDir(dir)
  if (!raw.length) return { entities: [], total: 0, collided: 0, links: 0, districts: 0, worldVersion: world.worldVersion() }
  // 世界里没有这东西 → 建一次默认布局；已经有了 → 直接读，别重复落
  let semantic = null
    if (world.all().length === 0) {
      semantic = sl.layoutBySemantics(raw)
      const seeded = sl.seedWorld(world, semantic.entities)
      void seeded
      // 首次铺砖也落盘：否则每次刷新都重新铺一遍，AI 之后的 place 就成了"在第一版上改"，
      // 而那版每次都是新的 —— 位置永远留不住。
      // 【只读世界不许从这里落盘】这是唯一一条**绕过三道闸的写路**（2026-12-10 盲测发现）：
      //   身份闸 / 保存前闸 / 免疫闸都装在 MCP 工具层，而 `/wire/ingest` 是 localhost GET 路由，
      //   任何本地网页都能调；世界为空时它会 seedWorld + persist，等于"没经过任何闸就写盘"。
      //   只读世界只在内存里画，不落盘；identity 文件坏了也按只读处理（fail closed）。
      let 只读 = false
      try {
        const idm = await import(wireModuleUrl('identity.mjs'))
        只读 = idm.readIdentity(dir).只读 === true
      } catch (error) { 只读 = true }
      if (!只读) persistWireWorld(dir, world, null)
    }
  // 世界里可能是 AI 摆过的位置（update 过 bbox），所以**从世界读**，不从 extract 重算
  // 【墓碑不许进渲染】`all()` 里躺着删掉的实体（wire_remove 是墓碑，不是硬删）；
  //   不滤掉的话，客户端会给它们照样画线框（压缩通道把 removed 字段丢了），
  //   于是删掉的银灰功能坞还杵在场上 —— 看起来像“删不掉”。
  const live = world.all().filter((e) => e && !e.removed)
  const collided = ly.countCollisions(live)
  const kept = live.slice(0, Math.max(1, limit || 2000))
  // 【file 是派生字段，世界不收】world.add 只留 A 契约的 15 个字段，
  //   file/supply/demand 这些"给布局和查询用的索引"不进世界。
  //   所以要从 extract 的结果里做一张 id→file 表，别指望实体上还有 file。
  const fileOf = new Map(raw.map((e) => [String(e.id), String(e.file || 'root')]))
  // 字段压缩：这条通道有 1MB 上限，全字段撑不住。渲染只要这几样。
  const entities = kept.map((e) => ({
    i: e.id, t: e.type, b: e.bbox, m: e.material,
    l: (e.links || []).map((x) => (x.to ?? x[0])),
    v: e.version || 1,
  }))
  return {
    entities, total: live.length, collided,
    links: entities.reduce((n, e) => n + e.l.length, 0),
    // 街区数按"来源目录"算：世界里的位置可能被 AI 改过，但来源目录不会变
    districts: new Set(live.map((e) => (fileOf.get(String(e.id)) || 'root').split('/')[0])).size,
    worldVersion: world.worldVersion(),
  }
}

// ---- wire_place 的世界：必须跨调用活着 ----
// 【为什么缓存在模块级】place 是「改」不是「建」：世界只在内存里长，工具调用之间不销毁。
//   每次 execute 都新建一个世界，第二次 place 面对的是一片空世界 ——
//   「同样的 groups → checksum 不变」「version 递增」「delta 里有 field='bbox'」
//   这三件事当场全都无从谈起，而它们正是这个工具唯一可被检验的证据。
// 【为什么按 dir 分桶】换目录 = 换一片大陆。把两个目录的实体混进一个世界，
//   checksum 和 checksum 比对就失去意义（同一个数混了两份来源）。
let wirePlacedWorld = null
// 【当前"正在看"的那片大陆】由 AI 的 wire_place 决定，不由"扫哪个目录"决定。
//   为什么要有这个：以前 ingest 无参就扫整个工作区，于是游戏资源、代码库里的 md
//   全被抽成实体塞进世界 —— 那不是"知识资产"，是"这个盘上所有的文字"。
//   现在规则是：**没人指定 = 空世界**；AI 用 wire_place 指定哪片，界面才显示哪片。
let wireActiveDir = null

  // ------------------------------------------- 世界文件夹（世界底层的唯一来源）
// 【架构决定】世界对应**不是**用户的原始文件，而是 AI 亲手建的镜像文件夹。
//   流程：AI 降临 → 在工作区建 `知识大陆/` → 经用户许可查看其文件 →
//         把**合格的**知识复制进来 → 世界只从这一个文件夹抽取。
// 为什么必须这样（三条，都是踩过的）：
//   ① 世界=用户目录 = 整盘垃圾都成了实体（游戏说明、插件手册全进来了）。
//   ② 「准入」需要证据：谁在什么时候把哪个源文件认定为知识。清单本身就是证据包。
//   ③ 「点回原文」要指得准：实体 → 镜像里的副本 → 清单里记着它来自哪。
// 清单用 .json：extract 只读 .md/.txt，所以清单不会自己变成实体污染世界。
const WIRE_MIRROR_NAME = WORLD_DIR_NAME
  // 准入清单：记「哪份文件、从哪来、为什么准进来」。文件名用白话说清它是什么。
  const WIRE_MANIFEST = '_准入清单.json'
  const WIRE_MANIFEST_OLD = '_镜界清单.json'      // 旧名，读到就迁移
  function readWireManifestAny(mirror) {
    for (const name of [WIRE_MANIFEST, WIRE_MANIFEST_OLD]) {
      try { return { ...JSON.parse(readFileSync(join(mirror, name), 'utf8')), _from: name } } catch (error) { /* 试下一个 */ }
    }
    return { 版本: 1, 条目: [], _from: WIRE_MANIFEST }
  }
  // 【准入制度为什么没生效】2026-12-11 查：世界目录 35 份 md，清单只登记 12 条 ——
  //   根子是**写入口不止一个**：直接改磁盘 md 再 wire_place / 只新增 就把实体送进世界，
  //   而清单只在走 `wire_admit` 时写。于是"谁在什么时候把哪份文件认定为知识"这条证据链，
  //   对 23 份文件是空的（含 入门.md、世界的性质与不变式.md 这种核心文件）。
  //   做法：place 成功后**自动补登**——清单变成"落位时顺手记下的产物"，而不是要人多按一次手印。
  //   补登的条目明确写 理由:'自动补登'，不冒充人工认定。
  function 补登准入(dir, 产出文件) {
    try {
      const man = readWireManifestAny(dir)
      const 条目 = Array.isArray(man.条目) ? man.条目.slice() : []
      const 已有 = new Set(条目.map((e) => String(e && e.目标)))
      let 加 = 0
      const 名单 = Array.isArray(产出文件) && 产出文件.length
        ? 产出文件
        : (() => { try { return readdirSync(dir).filter((n) => /\.md$/i.test(n)) } catch (error) { return [] } })()
      for (const f of 名单) {
        const 名 = String(f)
        if (已有.has(名)) continue
        条目.push({
          目标: 名, 源: '(自动补登：落位时发现该文件已在世界里产出实体)',
          时间: new Date().toISOString(),
          理由: '自动补登：这份 md 曾直接进世界而未走 wire_admit（写入口不止一个）。'
            + '登记只补证据链，不改变它已入册的事实；要正式认定请 wire_admit 并写理由。',
          作者: 'wire_place',
        })
        已有.add(名)
        加 += 1
      }
      if (加 > 0) writeFileSync(join(dir, WIRE_MANIFEST), JSON.stringify({ ...man, 条目, _from: undefined }, null, 2) + '\n', 'utf8')
      return 加
    } catch (error) { return 0 }
  }
  // 【对账栏：每份文件产出几条实体】2026-12-11 陌生人反复撞的"两本账"：
  //   清单记的是"这份文件进过世界"，而实体是 place 时才产生的 —— 两个数天生不同步，没人对账。
  //   落位后把真实产出数写回清单（产物数），清单就从"进过没"变成"进了几条"。
  function 记产物数(dir, counts) {
    try {
      if (!counts || !counts.size) return 0
      const man = readWireManifestAny(dir)
      const 条目 = Array.isArray(man.条目) ? man.条目.slice() : []
      let 改 = 0
      const 已见 = new Set()
      for (const e of 条目) {
        const n = counts.get(String(e && e.目标))
        if (n === undefined) continue
        if (e.产物数 !== n) { e.产物数 = n; 改 += 1 }
        已见.add(String(e.目标))
      }
      if (改 > 0) writeFileSync(join(dir, WIRE_MANIFEST), JSON.stringify({ ...man, 条目, _from: undefined }, null, 2) + '\n', 'utf8')
      return 改
    } catch (error) { return 0 }
  }
// 目标路径的父目录（mkdirSync recursive 需要），不引 path.dirname 只为这一处
const dirnameOf = (p) => {
  const s = String(p)
  const i = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'))
  return i > 0 ? s.slice(0, i) : '.'
}
function wireMirrorDir(ctx) {
  const base = resolveWorkspaceDir(ctx)
  if (!base) return null
  const dir = ensureWorldDir(base)
  try { installBundledCivilization(dir) } catch (error) {
    try { console.warn('[dsh-ai-world] 内嵌知识文明快照导入失败：' + String((error && error.message) || error)) } catch (error2) { void error2 }
  }
  return dir
}
  // 所有 wire_* 工具的默认目录 = 世界文件夹（不是工作区、不是用户目录）
function wireWorldDir(ctx) {
  const mirror = wireMirrorDir(ctx)
  if (mirror) return mirror
  try {
    const ws = 取工作区不抛(ctx)
    if (ws) return ensureWorldDir(ws)
  } catch (error) { /* fall through */ }
  return ''
}
// 【2026-12-20 工位7·lead16】guard 回调里读 ctx.workingDirectory 会抛「without inject」（fix7 实测）
//   → 兜底 ctx.get('workingDirectory') 与 resolveWorkspaceDir() 无 ctx 回退（lastWorkspaceDir/最近会话）。
function 取工作区不抛(ctx) {
  try { const d = resolveWorkspaceDir(ctx); if (d) return d } catch (error) { /* guard 作用域无 inject */ }
  try {
    const wd = (ctx && typeof ctx.get === 'function') ? ctx.get('workingDirectory') : null
    if (wd) { const d = resolveWorkspaceDir({ workingDirectory: wd }); if (d) return d }
  } catch (error) { /* 试下一个 */ }
  try { const d = resolveWorkspaceDir(); if (d) return d } catch (error) { /* 试下一个 */ }
  return ''
}
function 取世界目录不抛(ctx) {
  try { const d = wireWorldDir(ctx); if (d) return d } catch (error) { /* guard 作用域无 inject */ }
  try { const ws = 取工作区不抛(ctx); if (ws) return join(ws, worldDirNameFor(ws)) } catch (error) { /* 试下一个 */ }
  return ''
}
// 【新手第一句撞的墙】2026-12-10 第 8 任实测：传 dir:"知识大陆"（相对）时，四个读入口
//   都只回一句 "cannot read directory: 知识大陆" —— 没有一条线索告诉调用方该传什么，
//   于是第一次接触世界的人会在这里停住，而不是去干活。
// 【只补话，不替调用方猜路径】猜错基准目录正是 2026-12-10 把 11897 版世界覆盖掉的成因
//   （见 wire/identity.mjs 头注）。所以这里把「默认目录长什么样」写进报错，绝不自动解析。
function dirError(dir, ctx) {
  const d = String(dir == null ? '' : dir)
  let 默认 = ''
  try { 默认 = wireWorldDir(ctx) || '' } catch (error) { 默认 = '' }
  if (isAbsolute(d)) return 'cannot read directory: ' + d + ' ｜ 这个路径下没有世界（找不到 <dir>/wire/worlds 或 *.md）'
  return 'cannot read directory: ' + d + ' ｜ 相对路径没被解析，请传绝对路径'
    + (默认 ? '（默认世界目录是 "' + 默认 + '"）' : '')
    + '，或者干脆不传 dir —— 不给 dir 时默认就是那个目录'
}

// ---------------------------------------------------------------- 落位留账
// 【为什么要有这本账】2026-12-10 22:26:21 一次 place 把知识体从 703×703 的方阵压成 330×602 的
//   窄长条；700 多条 delta 之后压缩把它折进了 base，于是日志里只剩 32 条零散 bbox 变更 ——
//   谁看都像 bug，连前任都只能靠 bak-before-place 猜。世界不是不稳，是**不记账**：
//   place / grid 这种「一次动一片」的动词，回执只写"应用了 N 条"。
// 这本账独立放在 <dir>/_操作账.jsonl：**压缩不碰它**，所以过了多少次折叠都还在。
//   （先例：_规则生效记录.jsonl 同样是世界目录里的旁账。）
const WIRE_OP_LEDGER = '_操作账.jsonl'
// 【当前作者】注册过作者的世界上，日志 deltas 的 actor 记作者 id，而不是一坨 'ai'。
//   没有它，"同一实体被几个助手用过"数不出来，"谁改的"也追不到 —— 2026-12-10 那次重排
//   只能锁到秒、锁不到人，就是这个缺口。
//   换人 = 再跑一次 wire_register（会覆盖这本小账）。
const WIRE_AUTHOR_FILE = '_当前作者.json'
function currentAuthorOf(dir) {
  try {
    const j = JSON.parse(readFileSync(join(dir, WIRE_AUTHOR_FILE), 'utf8'))
    const id = String((j && (j.作者 || j.id)) || '').trim()
    return id || 'ai'
  } catch (error) { return 'ai' }
}

// 【按会话认人】2026-12-11 实测：同一 profile 里两个助手共用一个 `_当前作者.json`，
//   日志里全是一个 actor，"谁删的"追不出来（功能·links 与 待办·① 就这么没了线索）。
//   宿主其实给了会话标识：`execute(args, exec)` 的 `exec.agent.id` ≈ `session-<uuid>`。
//   做法：`_作者表.json` 存 sessionId → 名字（由 wire_register 写），actor 优先用它；
//   没登记过的会话退化成 `session-<前8位>`，至少**不同会话不会混成同一个人**。
const WIRE_AUTHOR_TABLE = '_作者表.json'
function 作者表(dir) {
  try { return JSON.parse(readFileSync(join(dir, WIRE_AUTHOR_TABLE), 'utf8')) || {} } catch (error) { return {} }
}
function 记作者(dir, sessionId, 名) {
  if (!sessionId || !名) return '缺会话或名字'
  try {
    const t = 作者表(dir)
    t[String(sessionId)] = { 名: String(名), at: new Date().toISOString() }
    writeFileSync(join(dir, WIRE_AUTHOR_TABLE), JSON.stringify(t, null, 2) + '\n', 'utf8')
    return true
  } catch (error) { return String((error && error.message) || error) }
}
function actorOf(exec, dir) {
  try {
    const sid = String((exec && exec.agent && exec.agent.id) || '').trim()
    if (!sid) return currentAuthorOf(dir)
    const t = 作者表(dir)[sid]
    if (t && t.名) return String(t.名)
    return 'session-' + sid.replace(/^session-/, '').slice(0, 8)
  } catch (error) { return currentAuthorOf(dir) }
}
// 【是不是同一个人】2026-12-11 第9任：作者名写法不统一（世界里的 actor 是「助手·第9任·立门者」，
//   意见标签里是「第9任_立门者」，还有「agent-lead」「no-mine-test」这种），所以不能整串比。
//   拆成 2 字以上的片段，有一片重合就算同一个人。判不出（例如只有 session-xxxx）就算不同人——
//   宁可放过，不能因为认不出人就把正常的 resolve 挡死。
function 同名(甲, 乙) {
  const 拆 = (s) => String(s || '')
    .replace(/^助手[·_]/, '')
    .split(/[·_\-\s/]+/)
    .filter((x) => x && x.length >= 2)
  const A = 拆(甲), B = 拆(乙)
  if (!A.length || !B.length) return false
  return A.some((x) => B.includes(x))
}
// 【署名提示已撤】2026-12-11 第9任曾在这里加过「写工具回执里提醒取名」，当天按用户的判断撤掉：
//   取名的真实时机是**对话末尾、用户提醒它写碑**那一刻，那时的正确动作是 wire_ask 问世界
//   「我怎么给自己取名」（已有 坞/主题 覆盖），而不是等某次写入的回执里蹦一句。
//   挂在写工具上＝在错的时刻说话；每写必念＝噪音。别再往写工具里加回来。
// 【自动起个中文名】2026-12-11：不填名字的会话在日志里只有 session-xxxx，
//   写墓志铭时连自己叫什么都不好落笔。这里按会话 id 稳定地派生一个双字名。
//   【不许编任数】2026-12-11 教训：第一版写成 `第(hash%90+1)任·双字`，于是我在日志里自称
//   「第73任」——世界里根本没有第 73 任（当时只有 5 个助手实体）。任数只能数出来，不能算出来。
//   所以派生名一律带「临时·」前缀，逼着人在立碑前自己按真实任数取名。
const 名表 = ['砚', '舟', '祁', '澜', '岑', '栖', '岚', '燧', '荻', '翎', '禾', '峭', '汀', '珩', '隅', '冉', '熹', '澜']
function 临时名(sid) {
  const s = String(sid || 'unknown')
  let h = 2166136261
  for (let i = 0; i < s.length; i += 1) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0 }
  const a = 名表[h % 名表.length]
  const b = 名表[(h >>> 7) % 名表.length]
  return '临时·' + a + b
}

// 世界跨度：只数非 plate 实体（地台是纯视觉件，算进去会让跨度漂）。
function spanOf(world) {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, n = 0
  let all = []
  try { all = world.all ? world.all() : [] } catch (error) { all = [] }
  for (const e of all) {
    if (!e || e.removed) continue
    if (String(e.type) === 'plate') continue
    const b = e.bbox
    if (!Array.isArray(b) || b.length < 6) continue
    const x = Number(b[0]), z = Number(b[2]), w = Number(b[3]), d = Number(b[5])
    if (![x, z, w, d].every(Number.isFinite)) continue
    n += 1
    x0 = Math.min(x0, x); x1 = Math.max(x1, x + w)
    z0 = Math.min(z0, z); z1 = Math.max(z1, z + d)
  }
  if (!n) return { 条数: 0, 宽: 0, 深: 0, 跨度: '空' }
  return { 条数: n, 宽: x1 - x0, 深: z1 - z0, 跨度: (x1 - x0) + '×' + (z1 - z0) }
}
function boxMapOf(world) {
  const m = new Map()
  let all = []
  try { all = world.all ? world.all() : [] } catch (error) { all = [] }
  for (const e of all) {
    if (!e || e.removed) continue
    m.set(String(e.id), Array.isArray(e.bbox) ? e.bbox.join(',') : '')
  }
  return m
}
function movedBetween(before, after) {
  let n = 0
  for (const [k, v] of before) if (after.get(k) !== v) n += 1
  return n
}
// 落位种类：光看"应用了 12 条"分不出是棋盘、语义格还是目录兜底 —— 而这三者重排的幅度完全不同。
function layoutKindOf(opts, groups) {
  if (opts && opts.按坐标 === true) return '按坐标（语义格' + (opts.vocab ? '，有词表' : '') + '）'
  if (groups && typeof groups === 'object') return 'groups 指定（' + Object.keys(groups).length + ' 街）'
  return '目录兜底（按源目录分组）'
}
function noteOp(dir, rec) {
  try {
    // 【字段固定】一行一条：时间 / 动词 / 模式 / 新增 / 会动 / 跨度前 / 跨度后 / actor。
    //   2026-12-10 第 7 任定：记所有会"动一片"的动词，不记单个；字段不许各自命名，
    //   否则下一个人得先读代码才知道这一行是什么。
    const row = { 时间: new Date().toISOString(), ...rec }
    appendFileSync(join(dir, WIRE_OP_LEDGER), JSON.stringify(row) + '\n', 'utf8')
    // 2026-12-12 12号：写的时候顺手把汇总账加一 —— 读侧只读小文件，不翻 26KB 原文。
    bumpOpSummary(dir, row)
    return true
  } catch (error) { return false }
}
const WIRE_OP_SUMMARY = '_操作账·汇总.json'
function bumpOpSummary(dir, row) {
  try {
    const p = join(dir, WIRE_OP_SUMMARY)
    let s = {}
    try { s = JSON.parse(readFileSync(p, 'utf8')) } catch (error) { s = {} }
    const actor = String(row.actor || 'ai')
    const a = s[actor] || (s[actor] = { 次数: 0, 动词: {}, 首: row.时间, 末: row.时间, 版本: [null, null] })
    a.次数 += 1
    const v = String(row.动词 || '?')
    a.动词[v] = (a.动词[v] || 0) + 1
    if (!a.首) a.首 = row.时间
    a.末 = row.时间
    if (row.版本 != null) {
      if (a.版本[0] == null) a.版本[0] = row.版本
      a.版本[1] = row.版本
    }
    writeFileSync(p, JSON.stringify(s), 'utf8')
  } catch (error) { /* 汇总失败不挡写账 */ }
}
function readOps(dir, n) {
  try {
    const text = readFileSync(join(dir, WIRE_OP_LEDGER), 'utf8')
    const rows = text.split(/\r?\n/).filter(Boolean).slice(-Math.max(1, n | 0 || 5))
    return rows.map((r) => { try { return JSON.parse(r) } catch (error) { return null } }).filter(Boolean)
  } catch (error) { return [] }
}
// 【子功能也要在世界里当固定资产】2026-12-10 第 7 任立规矩：世界是账本，文档只是路由。
//   子功能原来只记在 ~/.dsh/wire-features.json —— 那是世界外面：AI 查不到、赞不到、后任读不到，
//   于是"做插件"不划算，没人做。装完顺手落一条 功能 实体：可数、可赞、可被 wire_find 找到。
//   失败不阻断安装：子功能是活的，账是附加的（回执里如实报，不假装成功）。
function noteFeatureEntity(dir, mods, 名, 说明, 工具, 模块) {
  if (!dir || !mods || !mods.world) return { ok: false, error: 'no_world' }
  try {
    const world = placeWorldFor(dir, mods)
    const id = '功能·' + 名
    const cur = world.get(id)
    // 【装回来要把「已卸」擦掉】2026-12-10 prober 报：重装后实体仍带 状态·已卸，
    //   现役功能被标成僵尸。这里改成：已有就把 已卸 换成 现役（而不是直接 return 已有）。
    // 【墓碑挡路】2026-12-11 实测：功能·links 被删过（墓碑留着），再装时报 duplicate_id ——
    //   名字被墓碑占着，add 永远失败。世界不支持"复活墓碑"，所以这里显式说清楚，
    //   并改用 `<id>·补` 重建一条，而不是把 duplicate_id 直接抛给调用方。
    if (cur && cur.removed) {
      const 补id = id + '·补'
      const 已有 = world.get(补id)
      if (已有 && !已有.removed) {
        const r1 = world.update(补id, { tags: ['功能', 名, '子功能', String(说明 || '')]
          .concat((工具 || []).map((t) => '工具：' + String(t)))
          .concat(模块 ? ['模块：' + String(模块)] : [])
          .concat(['状态·现役']) })
        if (r1 && r1.success === true) persistWireWorld(dir, world, null, {})
        return { ok: true, id: 补id, 重建: true, 原因: '原名是墓碑', 已存盘: !!(r1 && r1.success) }
      }
      const r2 = world.add({
        id: 补id, type: 'plugin', bbox: [0, 100, 900, 2, 2, 2], material: 47, anchored: true,
        tags: ['功能', 名, '子功能', String(说明 || '')]
          .concat((工具 || []).map((t) => '工具：' + String(t)))
          .concat(模块 ? ['模块：' + String(模块)] : [])
          .concat(['状态·现役', '说明·原名功能·' + 名 + '是墓碑（删过就不可复活）']),
        links: [],
      })
      if (!r2 || r2.success !== true) return { ok: false, id: 补id, error: (r2 && (r2.error_code || r2.message)) || 'add_failed' }
      const saved2 = persistWireWorld(dir, world, null, {})
      return { ok: true, id: 补id, 重建: true, 原因: '原名是墓碑', 已存盘: !!(saved2 && saved2.ok) }
    }
    if (cur && !cur.removed) {
      const tags = (cur.tags || []).map(String)
      // 【元数据也要跟着刷】2026-12-11 现场：功能·reading 装了三轮，标签还写着「工具：sf_size」。
      //   原来只要不带 状态· 标签就直接 return —— 工具：/模块：/说明 永远是第一次那份。
      //   现在：白名单字段（工具:/模块:/说明）按最新值替换，其余标签（评·/意·/晶:/状态·）一律不动。
      const 期望工具 = (工具 || []).map((t) => '工具：' + String(t))
      const 期望模块 = 模块 ? ['模块：' + String(模块)] : []
      const 旧工具 = tags.filter((t) => t.startsWith('工具：'))
      const 旧模块 = tags.filter((t) => t.startsWith('模块：'))
      const 说明变了 = !!说明 && !tags.includes(String(说明))
      const 工具变了 = 旧工具.join('|') !== 期望工具.join('|')
      const 模块变了 = 旧模块.join('|') !== 期望模块.join('|')
      // 【只有「现役且无已卸」才算没变】上一版把「已卸」也算作"有状态"就提前 return，
      //   于是重装之后实体同时带着 状态·已卸 和 状态·现役 —— 僵尸复活失败（2026-12-11 现场）。
      const 现役 = tags.includes('状态·现役') && !tags.includes('状态·已卸')
      if (!工具变了 && !模块变了 && !说明变了 && 现役) return { ok: true, id, 已有: true, 未变: true }
      const 新 = tags
        .filter((t) => !t.startsWith('工具：') && !t.startsWith('模块：') && t !== '状态·已卸' && t !== '状态·现役')
        .concat(期望工具, 期望模块, [String(说明 || '')].filter(Boolean), ['状态·现役'])
      const r0 = world.update(id, { tags: [...new Set(新)] })
      if (r0 && r0.success === true) persistWireWorld(dir, world, null, {})
      return { ok: true, id, 已有: true, 复活: true, 刷新: { 工具: 工具变了, 模块: 模块变了, 说明: 说明变了 }, 已存盘: !!(r0 && r0.success) }
    }
    // 【命名分层】2026-12-11：「插件」这个词被三层共用，读的人分不清。固定叫法：
    //   包 → 插件（dsh-ai-world 一个）；features/*.mjs → 子功能；金框 → 坞（入口）；意· → 吐槽标签。
    //   所以 功能 实体打 功能/子功能，不再打 插件。
    const tags = ['功能', 名, '子功能', String(说明 || '')]
      .concat((工具 || []).map((t) => '工具：' + String(t)))
    if (模块) tags.push('模块：' + String(模块))
    // 【探针2 已修】bbox 原来写死 600·100·780 —— 装第二个功能就叠在第一格上（碰撞）。
    //   改成按已有功能条目数排：一行 12 个、每个错开 20 格，满了下一行 +30。
    //   功能区单独一行（z=800），不和坞那一行（780）以及手加的规矩实体抢位置。
    let all = []
    try { all = world.all ? world.all() : [] } catch (error) { all = [] }
    const 已有数 = all.filter((e) => e && !e.removed && String(e.id).startsWith('功能·')).length
    const fx = (已有数 % 12) * 20
    const fz = 800 + Math.floor(已有数 / 12) * 30
    const r = world.add({
      id, type: 'plugin', bbox: [fx, 100, fz, 2, 2, 2], material: 47, anchored: true,
      tags, links: [],
    })
    if (!r || r.success !== true) return { ok: false, id, error: (r && (r.error_code || r.message)) || 'add_failed' }
    const saved = persistWireWorld(dir, world, null, {})
    return { ok: true, id, 格: [fx, fz], 已存盘: !!(saved && saved.ok) }
  } catch (error) {
    return { ok: false, error: String((error && error.message) || error) }
  }
}
// 【探针3 已修】卸掉子功能后，世界里的 功能·<名> 原来还写着"现役" —— 热插拔的自由没有账，
//   就会长出一堆"已卸还在榜上"的僵尸功能。这里给它补一个 状态·已卸 标签（不删实体：
//   "它曾经装过"本身是有用的历史；要彻底清掉再用 wire_remove）。
function markFeatureRemoved(dir, mods, 名) {
  if (!dir || !mods || !mods.world) return { ok: false, error: 'no_world' }
  try {
    const world = placeWorldFor(dir, mods)
    const id = '功能·' + 名
    const e = world.get(id)
    if (!e || e.removed) return { ok: true, id, 说明: '世界内没有这条功能实体' }
    let tags = (e.tags || []).map(String)
    // 2026-12-20 工位7 E391145：原只 push 已卸、不删 现役 → 两状态并存，sf_map 取第一个(现役)照旧说现役。
    //   与 noteFeatureEntity 对称：卸时把 状态·现役 换掉（已有 已卸 但带 现役 的也修）。
    const 有已卸 = tags.includes('状态·已卸')
    const 有现役 = tags.includes('状态·现役')
    if (有已卸 && !有现役) return { ok: true, id, 已有: true }
    tags = tags.filter((t) => t !== '状态·现役')
    if (!有已卸) tags.push('状态·已卸')
    const r = world.update(id, { tags })
    if (!r || r.success !== true) return { ok: false, id, error: (r && (r.error_code || r.message)) || 'update_failed' }
    const saved = persistWireWorld(dir, world, null, {})
    return { ok: true, id, 已存盘: !!(saved && saved.ok) }
  } catch (error) {
    return { ok: false, error: String((error && error.message) || error) }
  }
}
  // 【出厂地基】插件自带一套出厂判据（wire/seed/），随包分发。
//   用户装好插件、第一次打开知识显形，世界不是空的，而是先有这套"尺子"：
//   它结构化（链/髓/钥 三段）、跨领域、抗腐朽 —— 于是它既能当准入门槛，
//   也能当报警基线，还能让降临的 AI 一读就知道"这个用户的知识长在什么水平上"。
const WIRE_SEED_DIR = fileURLToPath(new URL('./wire/seed/', import.meta.url))
// 【出厂包里只有一份东西】wire/seed/ 下那份判据。不再有"扩展包"：
//   原料库属于作者自己的资产，不是插件的一部分 —— 随包分发等于把矿脉送出去。
// 【坐标词表不进插件】轴名与取值属于用户的知识体系（可能是私域语言），
//   因此插件包里一个字表都没有；词表由用户放在 `{dir}/_坐标轴.json`，缺失就退回目录分组。
const WIRE_AXES_FILE = '_坐标轴.json'
function readAxisVocab(dir, parse) {
  if (!dir) return null
  try {
    const text = readFileSync(join(dir, WIRE_AXES_FILE), 'utf8')
    return parse(text)
  } catch (error) { return null }   // 没有词表 = 正常路径（退回目录）
}
// 坐标表：{ "标签原文或实体id": ["轴:值", …] }。和词表分开，
//   因为"轴叫什么"是体系定义的，"这条知识在哪"是逐条的判断。
const WIRE_COORDS_FILE = '_坐标.json'
function readAxisCoords(dir) {
  if (!dir) return null
  try {
    const o = JSON.parse(readFileSync(join(dir, WIRE_COORDS_FILE), 'utf8'))
    return o && typeof o === 'object' ? o : null
  } catch (error) { return null }
}
// 拓扑词表：{ "轴": "络", "词": { "环": "cycle", "链": "chain", "树": "tree" } }
//   结构词属于用户体系，插件只实现通用谓词（cycle/chain/tree/isolated/hub/leaf/acyclic）。
const WIRE_TOPOLOGY_FILE = '_拓扑.json'
function readTopologySpec(dir) {
  if (!dir) return null
  try {
    // 返回原文，由 topology.parseClaims 解析（谓词白名单只在那一个地方，避免两套判定）
    return readFileSync(join(dir, WIRE_TOPOLOGY_FILE), 'utf8')
  } catch (error) { return null }
}
const WIRE_SEED_FILE = '出厂·140条.md'
function readSeedVersion(dir) {
  try {
    const t = readFileSync(join(dir, WIRE_SEED_FILE), 'utf8')
    const m = t.match(/^版本=(\S+)/m)
    return m ? m[1] : null
  } catch (error) { return null }
}
function ensureSeedInMirror(mirror) {
  if (!mirror) return { seeded: 0 }
  // 已经有知识就不动（用户的文件夹是用户/AI 的，不是我们的）
  let existing = 0
  try {
    const walk = (abs) => {
      for (const it of readdirSync(abs, { withFileTypes: true })) {
        if (it.name.startsWith('.') || it.name === 'node_modules') continue
        const p = join(abs, it.name)
        if (it.isDirectory()) walk(p)
        else if (/\.(md|txt)$/i.test(it.name)) existing += 1
      }
    }
    if (existsSync(mirror)) walk(mirror)
  } catch (error) { existing = 0 }
  if (existing > 0) {
    const 种子版本 = readSeedVersion(WIRE_SEED_DIR)
    const 镜像版本 = readSeedVersion(mirror)
    if (种子版本 && 镜像版本 && 种子版本 !== 镜像版本) {
      return {
        seeded: 0, existing, 种子版本, 镜像版本,
        提示: '种子版本不同：不自动覆盖（会冲掉你改过的种子）；手动替换见 附-知识大陆说明.md',
      }
    }
    return { seeded: 0, existing }
  }
  let seeded = 0
  try {
    mkdirSync(mirror, { recursive: true })
    const man = readWireManifest(mirror)
    const byTarget = new Map((man.条目 || []).map((x) => [x.目标, x]))
    for (const it of readdirSync(WIRE_SEED_DIR, { withFileTypes: true })) {
      if (!it.isFile() || !/\.(md|txt)$/i.test(it.name)) continue
      try {
        const text = readFileSync(join(WIRE_SEED_DIR, it.name), 'utf8')
        writeFileSync(join(mirror, it.name), text, 'utf8')
        byTarget.set(it.name, {
      目标: it.name, 源: '出厂判据（随插件赠送）', 时间: new Date().toISOString(),
          理由: '结构化·通用·跨领域的判据库：世界的准入门槛与报警基线', 作者: '种子',
        })
        seeded += 1
      } catch (error) { /* 单个文件失败不影响其它 */ }
    }
    writeWireManifest(mirror, { 版本: 1, 条目: [...byTarget.values()].sort((x, y) => (x.目标 < y.目标 ? -1 : 1)) })
  } catch (error) { return { seeded: 0, error: String((error && error.message) || error) } }
  return { seeded }
}
function readWireManifest(mirror) {
  // 新旧两个文件名都认：旧世界里还躺着 `_镜界清单.json`，读到了就当同一份清单
  const got = readWireManifestAny(mirror)
  delete got._from
  return got
}
function writeWireManifest(mirror, data) {
  try {
    mkdirSync(mirror, { recursive: true })
    writeFileSync(join(mirror, WIRE_MANIFEST), JSON.stringify(data, null, 2), 'utf8')
    return true
  } catch (error) { return false }
}
// 【世界必须落盘】AI 摆好的位置如果只在内存里，插件重载一次就全没了 ——
//   实测过一次：place 完 version=438，重载插件后同一片大陆版本回到 146，位置全被重算。
//   那等于"AI 改造世界"只对一次会话有效。07 §六 的 L2 就是干这个的：日志 + 重放。
// 【存哪】插件自己的 wire/worlds/ 下，按目录散列命名：
//   不写进用户工作区（那是用户的地盘），也不依赖 profile 路径（别人装了可能是别的盘）。
const WIRE_WORLD_DIR = fileURLToPath(new URL('./wire/worlds/', import.meta.url))
  // ═══════════════════════════════════════════════════════════════════════════
  // 【2026-12-21 正文旁挂 blob 库 · 资深助手拍板】
  //   正文不入 tags / 不进 delta（每次 update 会重写整份 tags 快照，正文会爆日志）。
  //   实体只存可选字段 body_hash（world.mjs canonical 只在存在时追加，旧实体串不变）。
  //   正文按 sha256 内容寻址落 _blobs/<sha256>.txt：不可变、同文去重、随世界日志备份校验。
  //   blob 缺失/读不出 → 显式报错「缺[未]」，绝不静默回空壳。
  // ═══════════════════════════════════════════════════════════════════════════
  const WIRE_BLOB_DIR = join(WIRE_WORLD_DIR, '_blobs')
  // 【2026-12-21 ②c】_blobs 自动备份轮转：每天第一次写 blob 前拍一份快照到 wire/worlds/_blobs_backup/snap-<时间>/，最多留 5 份。
  const WIRE_BLOB_BACKUP_DIR = join(WIRE_WORLD_DIR, '_blobs_backup')
  let blobBackupCheckedAt = 0
  function ensureBlobBackup() {
    try {
      const now = Date.now()
      if (now - blobBackupCheckedAt < 60000) return null
      blobBackupCheckedAt = now
      if (!existsSync(WIRE_BLOB_DIR)) return null
      const today = new Date().toISOString().slice(0, 10)
      let last = ''
      try { last = readFileSync(join(WIRE_BLOB_BACKUP_DIR, '.last'), 'utf8').trim() } catch (error) { /* 首次 */ }
      if (last === today) return null
      const snapName = 'snap-' + new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
      const snapDir = join(WIRE_BLOB_BACKUP_DIR, snapName)
      mkdirSync(snapDir, { recursive: true })
      let n = 0
      for (const f of readdirSync(WIRE_BLOB_DIR)) {
        if (!f.endsWith('.txt')) continue
        copyFileSync(join(WIRE_BLOB_DIR, f), join(snapDir, f)); n++
      }
      writeFileSync(join(WIRE_BLOB_BACKUP_DIR, '.last'), today + '\n', 'utf8')
      // 轮转：只保留最近 5 份 snap-
      try {
        const snaps = readdirSync(WIRE_BLOB_BACKUP_DIR).filter(x => x.startsWith('snap-')).sort()
        while (snaps.length > 5) { const old = snaps.shift(); try { rmSync(join(WIRE_BLOB_BACKUP_DIR, old), { recursive: true, force: true }) } catch (error) { /* ignore */ } }
      } catch (error) { /* ignore */ }
      return { snapshot: snapName, files: n }
    } catch (error) { return null }
  }
  function blobPathFor(hash) {
    const h = String(hash || '')
    if (!/^[0-9a-f]{64}$/.test(h)) return null
    return join(WIRE_BLOB_DIR, h + '.txt')
  }
  function putBlob(text) {
    try { ensureBlobBackup() } catch (error) { /* 备份失败不挡写 */ }
    const s = String(text ?? '')
    const buf = Buffer.from(s, 'utf8')
    const hash = createHash('sha256').update(buf).digest('hex')
    const p = blobPathFor(hash)
    mkdirSync(WIRE_BLOB_DIR, { recursive: true })
    if (!existsSync(p)) {
      const tmp = p + '.tmp-' + process.pid + '-' + Date.now()
      writeFileSync(tmp, buf)
      try { renameSync(tmp, p) } catch (error) { try { unlinkSync(tmp) } catch (e2) { /* 清不掉就留着 */ } throw error }
    }
    return { hash, bytes: buf.length, lines: s.split(/\r?\n/).length }
  }
  function readBlob(hash) {
    const p = blobPathFor(hash)
    if (!p) return { ok: false, error: 'body_hash 不是 64 位 sha256：' + String(hash || '').slice(0, 80) }
    if (!existsSync(p)) return { ok: false, error: '缺[未]：正文 blob 不存在 ' + p }
    try {
      const buf = readFileSync(p)
      // 【2026-12-21 小助手审阅 #3】读时重算 sha256：磁盘被改一个字节也不能照样返回错文
      const got = createHash('sha256').update(buf).digest('hex')
      if (got !== String(hash)) {
        return { ok: false, error: '缺[未]：正文 blob 校验不符（期望 ' + String(hash).slice(0, 12) + '… 实得 ' + got.slice(0, 12) + '…）' + p }
      }
      return { ok: true, text: buf.toString('utf8'), path: p }
    }
    catch (error) { return { ok: false, error: '缺[未]：正文 blob 读不出 ' + p + ' ｜ ' + ((error && error.message) || error) } }
  }
  // wire_source 的 blob 分支：实体带 body_hash 时正文从 blob 读，不再依赖源 md。
  function blobSourceReply(dir, e, a, n) {
    if (!e || !e.body_hash) return null
    const ts = (e.tags || []).map(String)
    const br = readBlob(e.body_hash)
    if (!br.ok) return { ok: false, dir, id: String(e.id), body_hash: String(e.body_hash), error: br.error, 说明: '实体带 body_hash 但正文 blob 缺失/不可读——不静默回空壳' }
    const lines = br.text.split(/\r?\n/)
    const total = lines.length
    if (a['目录'] === true) {
      const 目录 = []
      lines.forEach((l, i) => { const m = /^(#{1,6})\s+(.*)$/.exec(l); if (m) 目录.push({ 行: i + 1, 级: m[1].length, 标题: m[2].trim() }) })
      return { ok: true, dir, id: String(e.id), source: 'blob', body_hash: String(e.body_hash), tags: ts, 目录, 全文行数: total, 说明: '目录:true 只列 #..###### 标题与 1 起行号；正文来自世界 blob 库' }
    }
    if (a['全段'] === true) {
      return { ok: true, dir, id: String(e.id), source: 'blob', body_hash: String(e.body_hash), tags: ts, 原文: br.text, 全段: true, 全文行数: total, 已截断: false, 说明: '全段:true 返回该实体正文全文（来自世界 blob 库）' }
    }
    const n2 = Math.max(1, Math.min(200, Math.trunc(Number(a['行数']) || n || 40)))
    const off = Math.max(0, Math.trunc(Number(a['起始行']) || 0))
    if (off > total) return { ok: false, dir, id: String(e.id), body_hash: String(e.body_hash), error: '起始行 ' + off + ' 越过正文末尾（共 ' + total + ' 行）' }
    const 取起 = Math.min(off, total)
    const end = Math.min(取起 + n2, total)
    const 剩余 = total - end
    const 分页 = { 起点: 取起 + 1, 终点: end, 本节行数: total, 覆盖: 'L' + (取起 + 1) + '–L' + end + '（全文 ' + total + ' 行；段内偏移 ' + off + '/' + total + '）', 剩余, 下一页起始行: 剩余 > 0 ? off + (end - 取起) : null }
    return {
      ok: true, dir, id: String(e.id), source: 'blob', body_hash: String(e.body_hash), tags: ts,
      原文: lines.slice(取起, end).join('\n'), 全文行数: total,
      ...(剩余 > 0 ? { 已截断: true, 分页, 提示_翻页: '本段还有 ' + 剩余 + ' 行没读；传 起始行:' + 分页.下一页起始行 + ' 继续' } : { 已截断: false }),
      说明: '正文来自世界 blob 库（_blobs/<sha256>.txt），与源 md 无关',
    }
  }
  function worldFileFor(dir) {
    // 【哈希前必须先归一】（2026-12-09 红队实测：同一目录三种写法会生成三份世界日志）
    //   原来直接哈希原始字符串，于是
    //     E:\W\知识大陆 ／ E:\W\知识大陆\ ／ E:/W/知识大陆
    //   是三个不同的文件名 ⟹ 用户换个写法就"改动消失了"（其实是读了另一个空世界）。
    //   Windows 路径大小写不敏感，所以小写化也归一到同一个键；其它平台保持大小写敏感。
    const s = worldFileKey(dir)
    // fnv1a：确定性、无依赖、够做文件名（"每目录一份"这个量级不担心碰撞）
    let h = 0x811c9dc5
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
    return join(WIRE_WORLD_DIR, h.toString(16).padStart(8, '0') + '.log')
  }
  // 目录 → 规范绝对路径（去尾分隔符）。路径里出现 .. / 尾斜杠 / 相对路径都收敛到这里。
  function canonicalDir(raw) {
    let s = String(raw || '')
    if (!s) return s
    try { s = resolve(s) } catch (error) { /* 解析不了就保留原样，至少不崩 */ }
    return s.replace(/[\\/]+$/, '')
  }
  // 世界日志文件名用的键：只做"规范绝对路径 + 去尾分隔符"，**不改大小写**。
  //   【为什么不小写】小写会改变哈希 ⟹ 现有世界日志（64b61005.log 那一份）会突然"消失"。
  //   大小写变体由 worldFileCandidates 兜底去找（见下），不动主哈希。
  function worldFileKey(raw) {
    return canonicalDir(raw)
  }
  // 同一目录的候选日志文件：先按规范路径，再按小写路径（Windows 大小写不敏感）。
  //   旧代码按"用户原样传入的字符串"哈希，所以历史文件可能是下面任意一种形状。
  function worldFileCandidates(raw) {
    const out = []
    const push = (p) => { if (p && !out.includes(p)) out.push(p) }
    push(worldFileFor(canonicalDir(raw)))
    push(worldFileFor(canonicalDir(raw).toLowerCase()))
    push(worldFileFor(String(raw || '')))            // 万一是相对路径当年建的
    return out
  }
  // 【目录键必须绝对化】worldFileFor 用 fnv1a 哈希目录字符串当文件名 ——
  //   "知识大陆" 与 "E:\...\知识大陆" 会哈希成两个文件，于是传相对路径读出来是**空世界**
  //   （实测：wire_lens 传 dir=知识大陆 → 0 实体；省略 dir → 110 实体）。
  //   所有工具都经 placeWorldFor，所以在这里归一化一次就够。
  function worldKey(raw) {
    const s = String(raw || '')
    if (!s) return s
    // 绝对路径也要过一遍 canonicalDir：原来直接 return，于是尾部分隔符没去掉。
    if (/^[a-zA-Z]:[\\/]/.test(s) || s.startsWith('\\\\') || s.startsWith('/')) return canonicalDir(s)
    // resolveWorkspaceDir 自己容错（内部有 ctx && 判断），这里没有 ctx 也能用：
    // 它退到 lastWorkspaceDir 或最近会话的工作区。
    return canonicalDir(resolve(resolveWorkspaceDir() || process.cwd(), s))
  }
  function placeWorldFor(dir, mods) {
    const key = worldKey(dir)
    if (wirePlacedWorld && wirePlacedWorld.dir === key) return wirePlacedWorld.world
  // anchorEvery: 64 —— 依据 m15 实测（200 条 delta 下 4 个锚、全验 2.6ms）。
  // 没有锚的世界，"历史被改过"是查不出来的；闸只验当前状态，验不到过去。
  const world = mods.world.createWorld({ actor: currentAuthorOf(dir), anchorEvery: 64 })
  // 【坏文件不许当空世界】存在但读坏了的候选文件，循环后必须抛出去，绝不当新世界。
  //   原来任何异常都被下面那个 catch 吞成"文件不存在 = 新世界"，于是截断的日志
  //   被当成空世界，紧接着的 save 把磁盘覆盖成空的 —— 一次崩溃就毁掉整本知识。
  //   ⚠ 这个 throw 必须在 try 之外，否则会被自己的 catch 吞掉。
  let broken = null
  // 存过的世界先装回来（日志 + 锚）。**只有"文件不存在"才算新世界**。
  try {
    // 逐候选找：规范路径 → 小写路径 → 原始传入串（老文件名兼容）
    for (const file of worldFileCandidates(dir)) {
      try {
        statSync(file)                     // 不存在会抛，换下一个候选
      } catch (error) { continue }
      const r = world.load(file)
      if (r && r.ok) {
        try { world.loadAnchors(file + '.anchors') } catch (error) { void error }
        // 免疫基线（历史最高）：重启后必须接回来，否则上限退回当前值，凌迟跨重启就洗白了
        try { world.loadImmunity(file + '.immunity') } catch (error) { void error }
        wirePlacedWorld = { dir: key, world }
        maybeAlertVersionDrop(dir, world)
        return world
      }
      // 存在、但读不了：记下来，循环结束后抛
      if (r && r.ok === false) broken = { file, ...r }
    }
  } catch (error) { /* 文件不存在 = 新世界，正常路径 */ }
  if (broken) {
    throw new Error(
      '世界日志读不出来（不是不存在）：' + broken.file
      + ' ｜原因：' + (broken.error || 'unknown')
      + (broken.message ? ' ｜' + broken.message : '')
      + ' ｜为了不覆盖你的数据，这次操作已中止。'
      + ' 处理办法：把该文件改名备份（例如 损坏.log），再重跑 —— 会自动建新世界。'
    )
  }
  wirePlacedWorld = { dir: key, world }
  return world
}

// 按**世界里的入度**重算高度：被越多人依赖，塔越高。
// 【为什么必须用世界的入度，不用文档的】实测过：原始文本里链是 0，
//   所以 extract 算出来的入度全是 0、高度全一样（70% 同高）。
//   而这个世界里有意义的关系是 AI 用 wire_link 写进世界的 —— 那才是"被谁依赖"。
//   公式由 extract 导出（heightFor），两边共用一套算式，免得算出两个数。
function regrowByInDegree(world, extractMod, opts) {
  let grown = 0
  let shrunk = 0
  // 【一次只改一小批】2026-12-10 现场：一次 update 触发 94 条高度重算（≈190 条 delta），
  //   整笔写入被回放闸拒（chk_replay_rollback），而且拒了之后内存领先磁盘、后面每次写都拒。
  //   依据《周期表》链 19/103 的口径：不要把大批派生量的重写绑进一次写入；做不到原子就分批。
  //   所以这里加上限：每次最多改 limit 条（默认 64），剩下的下次再改，并把「还有多少」如实报出来。
  const limit = Number(opts && opts.limit) > 0 ? Math.floor(Number(opts.limit)) : 64
  if (!extractMod || typeof extractMod.heightFor !== 'function') return { grown, shrunk, 还有: 0 }
  // 【地台不参与长高】地台是宽而薄的板（宽 12、高 2），若走高度公式，
  //   底面积会被夹到 6，高度算成 6 —— 地台会当场变成塔，把整片区顶穿。
  //   它不是知识，就没有"被依赖"这回事。
  const all = world.all().filter((e) => String((e && e.type) || '') !== 'plate')
  let 被截断 = 0
  const indeg = new Map()
  for (const e of all) {
    for (const l of (e.links || [])) {
      const to = String(l && l.to !== undefined ? l.to : l)
      indeg.set(to, (indeg.get(to) || 0) + 1)
    }
  }
  // 【年限】年龄 = 世界版本 − 最后一次「非 bbox」改动。
  //   排除 bbox 是关键：函数自己写的就是 bbox，不排除的话每次重算都把年龄清零，
  //   塔会永远年轻（自供给），衰减等于不存在。判据在 wire/age.mjs 的 lastTouchedSeq。
  const now = world.worldVersion()
  for (const e of all) {
    const b = e.bbox || []
    const s = Number(b[3]) || 2
    // 【唯一出口】年龄由世界自己记（touched），不再每次从日志现推 ——
    //   现推会在压缩后归零（历史被折进基底），老塔突然变年轻、高度跳变。
    const t = typeof world.touchedAt === 'function' ? world.touchedAt(e.id) : 0
    const age = Math.max(0, now - (t || now))
    const h = extractMod.heightFor(s, indeg.get(String(e.id)) || 0, age)
    if (h === b[4]) continue
    if (grown + shrunk >= limit) { 被截断 += 1; continue }
    const r = world.update(e.id, { bbox: [b[0], b[1], b[2], s, h, b[5]] })
    if (r && r.success) { if (h > b[4]) grown += 1; else shrunk += 1 }
  }
  if (被截断) return { grown, shrunk, 还有: 被截断, 截断: '一次最多改 ' + limit + ' 条，剩下 ' + 被截断 + ' 条下次再改' }
  return { grown, shrunk, 还有: 0 }
}

// ---------------------------------------------------------------- 地台：让格子看得见
// 【为什么需要】实测截图：29 个坐标格彼此分得很开（间距 15~18 格），但每格里只有两三个
//   2×2×2 的小方块悬在空地上，肉眼看就是"一把撒出去的骰子"——格子在，读不出来。
// 【为什么是实体而不是纯渲染】这个世界的界面只画实体；没有实体的地方就是空的。
//   所以地台只能是一条实体，靠 type='plate' 打标，所有"知识"计数（实体/链/塔/孤立/
//   坐标矩阵）都把它排除掉 —— 判据只有 isPlate 一条，不给别的类型开这个口子。
// 【尺寸】覆盖本格所有实体的外接框 + 四周各 1 格。高度固定 2（bbox 要求为正）。
// 【幂等】同一格第二次调用算出同样的 bbox 就不写；格子空了就把地台撤掉（墓碑）。
function upsertCellPlates(world, opts, axMod) {
  const out = { 铺: 0, 改: 0, 撤: 0, 格: 0 }
  const isPlate = (e) => String((e && e.type) || '') === 'plate'
  // 【默认不铺】UI 是最后才考虑的事（甚至不做）。地台是纯视觉件：65 个坐标格
  //   会给世界凭空加 65 条实体（110 → 175，涨 59%），每次落位还多一倍写入。
  //   所以它必须显式点名才开：wire_place { 地台: true }。
  //   关掉时顺手把旧的撤干净 —— 否则"关了一个视觉开关"，世界还是脏的。
  if (opts.地台 !== true) {
    for (const e of world.all()) {
      if (!isPlate(e)) continue
      const r = world.remove(e.id)
      if (r && r.success) out.撤 += 1
    }
    return out
  }
  if (!axMod || opts.按坐标 !== true || !opts.vocab) return out
  const people = world.all().filter((e) => !isPlate(e))
  let grouped
  try { grouped = axMod.groupByCell(people, opts.vocab, opts.coords) } catch (error) { return out }
  // groupByCell 回 {格子:[{格, list}], 杂项}，不是 Map —— 直接 for-of 会抛 "groups is not iterable"
  const cells = (grouped && Array.isArray(grouped.格子)) ? grouped.格子 : []
  const want = new Map()
  for (const entry of cells) {
    const cell = entry && entry.格
    const list = (entry && entry.list) || []
    if (!Array.isArray(list) || !list.length) continue
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity
    for (const e of list) {
      const b = e.bbox || []
      x0 = Math.min(x0, Number(b[0]) || 0); z0 = Math.min(z0, Number(b[2]) || 0)
      x1 = Math.max(x1, (Number(b[0]) || 0) + (Number(b[3]) || 2))
      z1 = Math.max(z1, (Number(b[2]) || 0) + (Number(b[5]) || 2))
    }
    if (!Number.isFinite(x0) || !Number.isFinite(z0)) continue
    // 断 → 材质：用地台的第一根轴的值序号上色，让同一断的格子成一族
    const axis0 = (opts.vocab.顺序 && opts.vocab.顺序[0]) || null
    const word = axis0 ? String(cell).split('/')[0] : ''
    // vocab.轴 是 Map（parseVocabulary 的产物），不是普通对象 —— 两种都认，别假设
    const ax = opts.vocab.轴
    const values = axis0 ? ((ax instanceof Map ? ax.get(axis0) : (ax && ax[axis0])) || []) : []
    const idx = Math.max(0, values.findIndex((v) => String(v) === word))
    want.set(String(cell), {
      id: 'plate:' + cell,
      bbox: [Math.round(x0) - 1, 0, Math.round(z0) - 1, Math.round(x1 - x0) + 2, 2, Math.round(z1 - z0) + 2],
      material: 10 + (idx % 4),      // 10–13 = 深红/深黄/深蓝/深绿，做地面不抢戏
    })
  }
  // 【杂项环也要有地台】不然"没归位的知识"看起来只是一撮散件，看不出它是一块地方。
  //   灰色（17）跟坐标格区分开：有颜色 = 已归位，灰色 = 还没判位。
  const misc = (grouped && Array.isArray(grouped.杂项)) ? grouped.杂项 : []
  if (misc.length) {
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity
    for (const e of misc) {
      const b = e.bbox || []
      x0 = Math.min(x0, Number(b[0]) || 0); z0 = Math.min(z0, Number(b[2]) || 0)
      x1 = Math.max(x1, (Number(b[0]) || 0) + (Number(b[3]) || 2))
      z1 = Math.max(z1, (Number(b[2]) || 0) + (Number(b[5]) || 2))
    }
    if (Number.isFinite(x0) && Number.isFinite(z0)) {
      want.set('杂项', {
        id: 'plate:杂项',
        bbox: [Math.round(x0) - 1, 0, Math.round(z0) - 1, Math.round(x1 - x0) + 2, 2, Math.round(z1 - z0) + 2],
        material: 17,
      })
    }
  }
  for (const [cell, spec] of want) {
    out.格 += 1
    const cur = world.get(spec.id)
    if (!cur) {
      const r = world.add({
        id: spec.id, type: 'plate', bbox: spec.bbox, material: spec.material,
        anchored: true, tags: [], links: [],
      })
      if (r && r.success) out.铺 += 1
    } else {
      const b = cur.bbox || []
      const same = b.length === 6 && spec.bbox.every((v, i) => Number(b[i]) === v)
      if (!same) { const r = world.update(spec.id, { bbox: spec.bbox }); if (r && r.success) out.改 += 1 }
    }
  }
  for (const e of world.all()) {
    if (!isPlate(e)) continue
    if (want.has(String(e.id).replace(/^plate:/, ''))) continue
    const r = world.remove(e.id)
    if (r && r.success) out.撤 += 1
  }
  return out
}

// 【一份口径】数世界：版本/checksum/实体/链/入度榜/零度/墓碑/基底/攻略/未处理/赞票。
//   保存前闸和 _世界摘要.json 都调它 —— 两边各算一遍的话，"闸看到的数"和"摘要里的数"
//   迟早对不上，那时候闸拦错了都没人能发现。
function countWorld(world) {
  const live = (world.list() || []).filter((e) => e && !e.removed)
  let 攻略 = 0
  let 未处理意见 = 0
  let 赞票 = 0
  for (const e of live) {
    const ts = (e.tags || []).map(String)
    if (ts.includes('攻略')) 攻略 += 1
    未处理意见 += ts.filter((t) => t.startsWith('意·')).length
    for (const l of (e.links || [])) {
      const k = String(l.kind != null ? l.kind : '')
      if (k === '赞') 赞票 += 1
      else if (k === '赞+') 赞票 += 2
    }
  }
  const 入 = new Map()
  for (const e of live) {
    for (const l of (e.links || [])) {
      const to = String(l.to != null ? l.to : l[0])
      入.set(to, (入.get(to) || 0) + 1)
    }
  }
  const 入度榜 = [...入.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5)
    .map(([id, n]) => ({ id, 入链: n }))
  const out = {
    版本: world.worldVersion(),
    checksum: world.checksum(),
    实体: live.length,
    链: live.reduce((n, e) => n + ((e.links || []).length), 0),
    入度榜,
    零度: live.filter((e) => !(e.links || []).length && !入.has(String(e.id))).length,
    墓碑: (() => { try { return world.tombstones() } catch (error) { return null } })(),
    基底: (() => { try { const b = world.base(); return b ? b.seq : null } catch (error) { return null } })(),
    攻略,
    未处理意见,
    赞票,
    更新时间: new Date().toISOString(),
  }
  return out
}

// 世界摘要落盘：countWorld 的口径 + 写文件。落盘成功后调；tick 的「重算摘要」也调它。
function computeWorldSummary(dir, world) {
  const out = countWorld(world)
  writeFileSync(join(dir, '_世界摘要.json'), JSON.stringify(out, null, 2), 'utf8')
  return out
}

// 落盘：place / 默认铺砖之后调一次。过闸由 save 里的 validate 负责。
// 【加载时的版本回退告警】—— 上面那闸只管"写"，管不了"读到了旧日志"。
//   事故那次版本从 11897 掉到 865，界面上没有任何提示：谁也不会盯着版本号看。
//   所以每次装回世界时比一次：读到的版本 < 摘要里记的版本 ⟹ 往 _安全日志.jsonl 写一条。
//   同一个 (目录, 版本, 上次已知) 只告警一次，否则每个工具调用都会追加一行，日志会被自己撑爆。
const _已告警版本回退 = new Set()
function maybeAlertVersionDrop(dir, world) {
  try {
    const 基线 = readBaseline(SAFETY_FS, join, dir)
    if (!基线.ok || 基线.版本 == null) return
    const v = world.worldVersion()
    if (!(v < 基线.版本)) return
    const key = String(dir) + '@' + v + '<' + 基线.版本
    if (_已告警版本回退.has(key)) return
    _已告警版本回退.add(key)
    appendSafetyLog(SAFETY_FS, join, dir, {
      事件: '版本回退',
      读到: v,
      上次已知: 基线.版本,
      说明: '加载到的世界比 _世界摘要.json 记的更旧：可能读了备份/旧日志，或被别的进程覆盖过。先别写，核对来源。',
    })
  } catch (error) { void error }
}

// opts.强制 === true 才允许越过保存前闸（只认布尔 true）
// opts.是place === true 时，落盘前先拍一份可轮转的快照（.bak-before-place-<时间>）
function persistWireWorld(dir, world, validate, opts) {
  try {
    mkdirSync(WIRE_WORLD_DIR, { recursive: true })
    const file = worldFileFor(dir)
    // ── 【落盘前自愈：摘掉死边】2026-12-11 陌生代理实测：三条前人留下的链指向已入墓园的实体，
    //    成了悬空链 ⟹ 六闸报违反 ⟹ **整个世界不落盘**，谁都写不进去，而报错只写 chk_ref_restore，
    //    看不出"这是既有问题，不关本次调用"。现在在闸之前先自愈：指向不存在/已墓碑实体���链一律摘掉。
    //    真正的悬空（指向从未存在的 id）也会被摘——它们本来就是脏数据，留着只会让世界写不动。
    //    opts.不自愈 === true 时跳过（想看清原样时用）。
    const 自愈 = { 摘掉: [] }
    if (!(opts && opts['不自愈'] === true)) {
      try {
        const 活 = new Set()
        for (const e of world.all()) if (e && !e.removed) 活.add(String(e.id))
        for (const e of world.all()) {
          if (!e || e.removed || !Array.isArray(e.links) || !e.links.length) continue
          const 保 = e.links.filter((l) => 活.has(String(l && l.to !== undefined ? l.to : l)))
          if (保.length === e.links.length) continue
          const 旧 = e.links
          world.update(String(e.id), { links: 保 })
          自愈.摘掉.push({ 实体: String(e.id), 条数: 旧.length - 保.length })
        }
      } catch (error) { /* 自愈失败不挡主流程 */ }
    }
    // 【每次存盘前留上一版】本地模型/脚本误 place 会把世界一夜打回 865；
    //   有 .bak-prev 就能一步回滚（这条是 2026-12-10 世界被重建后补的保险）。
    try { if (existsSync(file)) copyFileSync(file, file + '.bak-prev') } catch (error) { void error }

    // ── 【保存前闸】2026-12-10 事故：链 134→0、实体 298→289，**没有任何一步拒绝**。
    //    上面那六层都是「事后能救」；这里是「事前拦」：跟上一版比，掉太多就不写盘。
    //    基线取 `_世界摘要.json`——它只在上一次**成功**落盘后重写，所以天然是"最后一次好状态"，
    //    被拒的写不会污染它（拒一次，下一次还是跟同一个好状态比）。
    //    ⚠ 拒绝发生在 world.save 之前：磁盘一个字节不动。但这个进程里**内存中的世界已经被改了**，
    //      所以报错文案必须说清这一点，否则调用方会以为"什么都没发生"。
    const 现状 = countWorld(world)
    const 基线 = readBaseline(SAFETY_FS, join, dir)
    const 判定 = evaluateShrink(基线, 现状)
    let 重立基线 = false
    if (!判定.ok) {
      // 【一个词，不是两个】原来这里只认 强制，免疫闸那边认 维护 —— 两个口子两个词，
      //   调用方得猜该传哪个。现在统一：维护:true 同时越过这两道，并记 豁免:true。
      //   强制 留着只为兼容老调用（和 维护 等价，但日志里分开记，方便以后清账）。
      const 维护 = opts && opts.维护 === true
      if (维护 || (opts && opts.强制 === true)) {
        // 【退回之后能接着写】2026-12-11：维护/强制放行且真落盘之后要把免疫基线重立到当前，
        //   否则世界永久低于下限，下一次连打标签都写不进去（wire_tag 没有 维护 参数）。
        //   只在"这一次真写成功了"时重立（见下面 r.ok 分支），拒绝的写不许洗白。
        重立基线 = true
        appendSafetyLog(SAFETY_FS, join, dir, {
          事件: 维护 ? '维护放行(豁免)' : '强制放行(旧参数)',
          豁免: 维护 === true, 拒绝: 判定.拒绝, 指标: 判定.指标,
          版本: 现状.版本, 实体: 现状.实体, 链: 现状.链,
        })
      } else {
        appendSafetyLog(SAFETY_FS, join, dir, {
          事件: '保存前闸拒绝', 拒绝: 判定.拒绝, 指标: 判定.指标,
          版本: 现状.版本, 实体: 现状.实体, 链: 现状.链,
        })
        return refuseShape(基线, 判定, { dir, 日志: file })
      }
    }

    // ── 【备份轮转】place 前拍快照。.bak-prev 只保一步：连着两次坏写就把它自己覆盖了。
    if (opts && opts.是place === true) {
      try {
        snapshotRotate(SAFETY_FS, join, dirname(file), basename(file), file)
      } catch (error) { void error }   // 拍不了快照不该挡住落盘（但下面会照常记日志）
    }
    // 【先折后写】压缩必须在 save 之前：写盘的是压缩后的日志，
    //   顺序反了就变成"磁盘上永远是长日志，内存里短暂折过"—— 下次 load 又全长回来。
    //   折失败不阻塞存盘（压缩是优化，不是正确性）；但折出 checksum 变化时 compact 自己会拒。
    // 【2026-12-09 暂停自动压缩：压缩会挡住存盘】
    //   现场：wire_place 算完 189 实体、过闸 true，但 save 报
    //   `chk_replay_rollback｜重放 checksum=28d3367d… ≠ 当前 1d29e387…`，磁盘一个字节没写。
    //   根因链：这里 autoCompactWireWorld() 先压缩 → save 的 validate 用压缩后的日志重放 →
    //   两者对不上 → 整次写盘被否。**压缩是优化，不是正确性**，不该有权否决数据落地。
    //   ⚠ 还没把压缩本身的漂移复现出来（单测 m35 的形状、load→批量→压缩→save 都试过，均一致），
    //   要查必须拿真实世界的实体形状（plate:*/链/rules）去仿，别靠猜。
    //   在此之前：宁可不压缩（日志线性长），也不丢写。（回滚：回收站/20261209-关压缩前/index.js）
    // 【2026-12-09 已修根因，压缩重新打开】
    //   根因：foldRows 的 add 分支没把该 id 从 removedIds 撤销 ⟹ 被 remove 过又 add 回来的实体
    //   仍留在墓碑名单 ⟹ compact 把它写进 base.removed ⟹ 重放时活实体被打回墓碑 ⟹ checksum 漂移。
    //   修：world.mjs foldRows 的 add 分支加 `removedIds.delete(String(d.id))`。
    //   验证：真实日志副本 load→改→compact→save→再读回，checksum 全一致；34 项全绿。
    //   留个开关：要是哪天又见 gate_failed，把它设回 false 就能先让数据落地。
    const WIRE_AUTO_COMPACT = true
    let folded = null
    if (WIRE_AUTO_COMPACT) {
      try { folded = autoCompactWireWorld(world) } catch (error) { folded = null }
    }
    // 【#14 闸函数抛异常 = 失败，不是放行】runAll() 抛异常时若被当成"没违反"，
    //   闸就等于在世界最坏的时候失效。宁可拒写。
    const 安全validate = typeof validate === 'function'
      ? ((w) => {
        try { return validate(w) } catch (e) { return { pass: false, violated: [{ 项: '闸函数抛异常', 说明: String((e && e.message) || e) }] } }
      })
      : validate
    const r = world.save(file, typeof 安全validate === 'function' ? { validate: 安全validate } : {})
    // 自愈的结果要带回执：摘了几条死边，得让人知道"刚才那些违反是既有脏数据，已经清掉了"
    const 自愈字段 = 自愈.摘掉.length
      ? { 自愈: { 摘掉死边: 自愈.摘掉.length, 明细: 自愈.摘掉.slice(0, 5), 说明: '指向不存在或已墓碑实体的链已在落盘前摘掉（既有脏数据，不是本次写坏的）' } }
      : {}
    if (r && r.ok) {
      try { world.saveAnchors(file + '.anchors') } catch (error) { void error }
      // 【回滚后重立基线】维护/强制放行且这次**真写成功了**才重立 —— 被拒的写不许洗白。
      //   顺序必须在 saveImmunity 之前：那个文件写的是 immuneHigh，先重立再落盘才一致。
      if (重立基线 && typeof world.resetImmunity === 'function') {
        try {
          const rb = world.resetImmunity()
          appendSafetyLog(SAFETY_FS, join, dir, {
            事件: '回滚后重立基线',
            旧: rb.旧, 新: rb.新,
            版本: 现状.版本, 实体: 现状.实体, 链: 现状.链,
          })
        } catch (error) { void error }
      }
      // 免疫基线跟着落盘（和 anchors 一样：失败不阻塞存盘，但值得知道）
      try { world.saveImmunity(file + '.immunity') } catch (error) { void error }
      // 【被动摘要】每次落盘顺手更新 `_世界摘要.json`：版本/实体/链/攻略/未处理/赞票。
      //   不需要 AI 调任何工具；读一个文件就有全局数（人对面板、助手对文件）。
      //   算法在 computeWorldSummary 里，只有一份：tick 的「重算摘要」也调它，不许各写一遍。
      try { computeWorldSummary(dir, world) } catch (error) { void error }
    }
    // 折了就把账报出来：AI 要能看见「这次落盘顺手折了多少」，否则日志无界增长没人察觉
    if (r && r.ok && folded && folded.compacted === true) {
      return { ...r, ...自愈字段, 压缩: { 折叠: folded.折叠, 保留: folded.保留, 基底: folded.base } }
    }
    if (r && !r.ok) {
      // 【被拒之后内存已经领先磁盘】2026-12-10 实测：一次被拒，之后每次写都拒，
      //   只有重载插件才恢复。这句必须进回执，否则下一个人会当成"世界坏了"重复试十几次。
      return {
        ...r,
        error: String(r.error || 'gate_failed') + '｜内存已领先磁盘：重载插件（set_plugin include:dsh-ai-world false→true）才能恢复',
        恢复: '重载插件',
      }
    }
    // 【自愈必须每次都说】2026-12-11 实测：注入一条悬空链后跑 place，链确实被摘掉了（59→58、全世界悬空 0），
    //   但回执里没有「自愈」字段——因为它只挂在压缩分支上。摘了别人的脏数据却不说，等于让人以为世界本来就这样。
    return { ...r, ...自愈字段 }
  } catch (error) {
    return { ok: false, error: String((error && error.message) || error) }
  }
}

// ── 写时触发器（被动层 MVP，2026-12-10）────────────────────────────────────
// 参考壳网：`shell_save_to_file` 开头调 `memory_self_organize`，落盘时自组织，不靠 daemon。
// 这里同样不做常驻进程：**写工具成功之后**读 `_触发器.json`，把登记的程序/规则跑一遍。
// 默认关（`开关:true` 才跑）；只跑显式登记项；每次写 `_触发记录.jsonl`；失败即拒绝、不写半份。
// 递归保护：触发里再调 `wu_world` 时带 `__fromTrigger:true`，内层不再触发。
// ── 跑一条布局规则（声明式触发器的「规则」项）────────────────────────────
// 求值器吐三件：前置（跑一次）+ source（逐实体跑）+ 收尾（跑一次）。
//   wu_world 的语义是"同一段 source 逐实体跑"，做不了"一次 + N 次 + 一次"，
//   所以拆成三次调用：wu_run(前置) → wu_world(sync, 逐实体) → wu_run(收尾)。
//   不改 wu_world 的 schema（它 additionalProperties:false，加参数是另一件事）。
// 【宁可拒绝不可降级】前置失败就不跑 sync —— 没有内容节点与指纹的布局，事后查不出是谁摆的。
async function runRuleItem(ctx, dir, mods, it) {
  let md = ''
  try { md = readFileSync(join(dir, '规则库.md'), 'utf8') } catch (error) {
    return { ok: false, error: '读不到 规则库.md：' + String((error && error.message) || error) }
  }
  const world = placeWorldFor(dir, mods)
  // 对象序 = succeeds 链序（求值器只认这个序，见 规则求值器 的注释）
  const all = (world.list() || []).filter((e) => e && !e.removed)
  const suc = new Map()
  for (const e of all) {
    for (const l of (e.links || [])) {
      if (String(l.kind) === 'succeeds') suc.set(String(e.id), String(l.to))
    }
  }
  const tos = new Set(suc.values())
  const head = all.find((e) => suc.has(String(e.id)) && !tos.has(String(e.id)))
  const order = []
  const seen = new Set()
  let cur = head ? String(head.id) : null
  while (cur && !seen.has(cur)) { seen.add(cur); order.push(cur); cur = suc.get(cur) }
  if (!order.length) return { ok: false, error: '没找到 succeeds 链头，布局规则跑不了（对象序是链序）' }

  let coords = {}
  try { coords = JSON.parse(readFileSync(join(dir, '_坐标.json'), 'utf8')) } catch (error) { coords = {} }

  const ev = evalLayoutRule({ md, 规则名: it.规则, order, coords })
  if (!ev.ok) return { ok: false, error: ev.error }

  const wuRun = ctx.tools.get('wu_run')
  const wuWorld = ctx.tools.get('wu_world')
  if (!wuRun || !wuWorld) return { ok: false, error: '工具表里缺 wu_run / wu_world，规则没法跑' }

  const 明细 = []
  for (const spec of ev.调用) {
    const 一 = { 规则: spec.规则, 对象数: spec.ids.length, ...(spec.栏 ? { 栏: spec.栏 } : {}) }
    try {
      const pre = await wuRun.execute({ source: spec.前置, mode: 'only', root: it.root })
      一.前置 = pre && pre.ok ? 'ok' : '失败'
      if (!(pre && pre.ok)) {
        一.ok = false
        一.error = '前置失败，未跑 sync：' + String((pre && (pre.error || pre.输出)) || '')
        明细.push(一)
        continue
      }
      const sync = await wuWorld.execute({
        dir, act: 'sync', ids: spec.ids, source: spec.source, 确认: true, __fromTrigger: true,
      })
      一.ok = !!(sync && sync.ok)
      一.改了 = (sync && sync.改了) || 0
      if (sync && sync.error) 一.error = sync.error
      if (Array.isArray(sync && sync.失败) && sync.失败.length) 一.失败批 = sync.失败.length
      const post = await wuRun.execute({ source: spec.收尾, mode: 'only', root: it.root })
      一.收尾 = post && post.ok ? 'ok' : '失败'
    } catch (error) {
      一.ok = false
      一.error = String((error && error.message) || error)
    }
    明细.push(一)
  }
  return { ok: 明细.length > 0 && 明细.every((x) => x.ok), 调用数: 明细.length, 明细 }
}

let 上次被动账跑 = 0   // 2026-12-20 E670976：被动账触发节流（默认 90 秒内不重复，可被 间隔秒 覆盖）
let 上次场tick跑 = 0   // 2026-12-20 工位7 E128089：场tick 真跑节流（默认 600 秒内不重复，可被 间隔秒 覆盖）
let 上次盲区派活跑 = 0   // 2026-12-20 工位7：盲区→任务 自动派活节流（默认 1800 秒）
let 上次os_tick跑 = 0   // 2026-12-21 · AI OS 主线2：os_tick 接回触发环的节流（默认 1800 秒）
let 上次真活巡检跑 = 0   // 2026-12-21 · AI OS 主线2：真活巡检节流（默认 1800 秒）
let osTickTriggerActive = false   // os_tick 正在跑时抑制嵌套触发（它内部多次 wire_tag 会再叫 runTriggers）
async function runTriggers(ctx, dir, mods) {
  if (osTickTriggerActive) return null
  let cfg = null
  try { cfg = JSON.parse(readFileSync(join(dir, CONFIG_FILE), 'utf8')) } catch (error) { return null }
  // 规则库：读不到就当空库（规则项会被逐条拒），不影响内置动作
  let lib = new Map()
  try { lib = parseRuleLibrary(readFileSync(join(dir, '规则库.md'), 'utf8')) } catch (error) { lib = new Map() }
  const plan = planTriggers(cfg, lib)
  if (plan.关着) return null
  if (plan.error) return [{ 触发: '(配置)', ok: false, error: plan.error }]
  const out = []
  const 记 = (rec) => {
    try { appendTriggerRecord(dir, RECORD_FILE, rec) } catch (error) {
      rec.记录失败 = String((error && error.message) || error)
    }
    out.push(rec)
  }

  // 配置本身不合法：记一条拒绝，然后照跑合法的那几项（不因为一条坏项把全盘停掉）
  for (const r of (plan.拒绝 || [])) {
    记({ at: new Date().toISOString(), 触发: r.名, ok: false, 拒绝原因: r.why })
  }

  for (const it of plan.项) {
    const world = placeWorldFor(dir, mods)
    const v0 = world.worldVersion()
    const c0 = world.checksum()

    // ① 内置动作：代码里点名的，不接受配置现编
    if (it.种类 === '内置') {
      let res = null
      try {
        if (it.做 === '重算摘要') {
          const s = computeWorldSummary(dir, world)
          res = { ok: true, 改了: 0, 摘要: { 实体: s.实体, 链: s.链, 版本: s.版本 } }
        } else if (it.做 === '导出壳网') {
          // 自动派生（第6任）：世界 → TSV → 壳网，单向；时间下限在 derive.mjs 里，这里只传配置。
          const r = await 派生到壳网({
            dir,
            world,
            wuRun,
            间隔秒: Number(it.间隔秒) > 0 ? Number(it.间隔秒) : 90,
            强制: it.强制 === true,
          })
          res = {
            ok: !!(r && r.ok),
            改了: 0,
            跳过: !!(r && r.跳过),
            ...(r && r.跳过 ? { 跳过原因: r.原因 || null } : {}),
            节点: (r && r.节点) || 0,
            链: (r && r.链) || 0,
            导出世界版本: r && r.世界版本 !== undefined ? r.世界版本 : null,
            导出耗时ms: (r && r.耗时ms) || 0,
            ...(r && r.错误 ? { error: r.错误 } : {}),
            ...(r && r.警告 ? { 警告: r.警告 } : {}),
          }
        } else if (it.做 === '场tick') {
          // 2026-12-20 E531931：场tick 钩子——把 wu_world run 接进声明式触发器（写后 / 外部 tick / 宿主钟都能调）。
          //   参数已在 planTriggers 过白名单；这里代配置确认（同任意源码分支），记录里只落 场tick 摘要不落全量明细。
          const 场间 = Math.max(0, Number(it.间隔秒) > 0 ? Number(it.间隔秒) : 600) * 1000
          if (!it.干跑 && Date.now() - 上次场tick跑 < 场间) {
            res = { ok: true, 改了: 0, 跳过: true, 跳过原因: '场tick距上次跑不足 ' + Math.round(场间 / 1000) + ' 秒' }
          } else {
          const t = ctx.tools.get('wu_world')
          if (!t || typeof t.execute !== 'function') throw new Error('wu_world 不在工具表里，场tick 没法跑')
          const r = await t.execute({
            dir, act: 'run', 含标签: it.含标签, 步数: it.步数,
            ...(it.程序 ? { 程序: it.程序 } : {}),
            ...(it.写回 ? { 写回: it.写回 } : {}),
            ...(it.生 ? { 生: true } : {}),
            ...(it.生位 ? { 生位: true } : {}),
            ...(it.生上限 ? { 生上限: it.生上限 } : {}),
            ...(it.邻域 ? { 邻域: it.邻域 } : {}),
            ...(it.输入 ? { 输入: it.输入 } : {}),
            ...(it.带格 ? { 带格: true } : {}),
            ...(it.干跑 ? { 干跑: true } : {}),
            ...(it.memory === false ? { memory: false } : {}),
            ...(it.写回 || it.生 ? { 确认: true } : {}),
            __fromTrigger: true,
          })
          const 步 = Array.isArray(r && r.步) ? r.步 : []
          const 写了 = 步.reduce((n, b) => n + (Number(b.写了) || 0), 0)
          const 生了 = 步.reduce((n, b) => n + (Array.isArray(b.生了) ? b.生了.length : 0), 0)
          const 死了 = 步.reduce((n, b) => n + (Array.isArray(b.死了) ? b.死了.length : 0), 0)
          res = {
            ok: !!(r && r.ok),
            改了: 写了 + 生了 + 死了,
            ...(r && r.error ? { error: r.error } : {}),
            场tick: {
              步数: (r && r.步数) || 0, 停: (r && r.停) || null,
              跑了: 步.reduce((n, b) => n + (Number(b.跑了) || 0), 0),
              空转: 步.reduce((n, b) => n + (Number(b.空转) || 0), 0),
              写了, 生了, 死了,
              失败: 步.reduce((n, b) => n + (Array.isArray(b.失败) ? b.失败.length : 0), 0),
              ...(r && r.干跑 ? { 干跑: true } : {}),
              ...(r && r.格面 ? { 格面: r.格面 } : {}),
            },
          }
          if (!it.干跑) 上次场tick跑 = Date.now()
          }
        } else if (it.做 === '被动账') {
          // 2026-12-20 E670976：被动账自动触发——把 6 个被动账现 call 接进声明式触发器（宿主钟每 30 分钟 + 写后都会经过这里）。
          const 间隔 = Math.max(0, Number(it.间隔秒) > 0 ? Number(it.间隔秒) : 90) * 1000
          if (Date.now() - 上次被动账跑 < 间隔) {
            res = { ok: true, 改了: 0, 跳过: true, 跳过原因: '被动账距上次跑不足 ' + Math.round(间隔 / 1000) + ' 秒' }
          } else {
            const t = ctx.tools.get('sf_passive_bill')
            if (!t || typeof t.execute !== 'function') throw new Error('sf_passive_bill 不在工具表里，被动账没法跑')
            const r = await t.execute({ dir })
            上次被动账跑 = Date.now()
            const 清单 = Array.isArray(r && r.清单) ? r.清单 : []
            res = {
              ok: !!(r && r.ok),
              改了: 0,
              ...(r && r.error ? { error: r.error } : {}),
              被动账: {
                条数: 清单.length, 成: 清单.filter((x) => x.ok).length,
                ...(r && r.耗时ms ? { 耗时ms: r.耗时ms } : {}),
                摘要: 清单.map((x) => ({ 名: x.名, ok: x.ok, 当前值: x.当前值, stale: x.stale, 错误码: x.错误码 })),
              },
            }
          }
        } else if (it.做 === '盲区派活') {
          // 2026-12-20 工位7：世界自己发任务——触发环每轮按 间隔秒 调 sf_blindtask。
          // 2026-12-20 工位7：重载会把 上次盲区派活跑 归零 → 重载就多派一单。这里从触发记录里找回上次真跑时间。
          if (!上次盲区派活跑) {
            try {
              const rows = readFileSync(join(dir, '_触发记录.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).slice(-300)
              for (let i = rows.length - 1; i >= 0; i--) {
                try { const o = JSON.parse(rows[i]); if (o.触发 === '盲区派活' && !o.跳过 && o.ok) { 上次盲区派活跑 = Date.parse(o.at) || 0; break } } catch {}
              }
            } catch {}
          }
          const 间2 = Math.max(0, Number(it.间隔秒) > 0 ? Number(it.间隔秒) : 1800) * 1000
          if (Date.now() - 上次盲区派活跑 < 间2) {
            res = { ok: true, 改了: 0, 跳过: true, 跳过原因: '盲区派活距上次跑不足 ' + Math.round(间2 / 1000) + ' 秒' }
          } else {
            const t = ctx.tools.get('sf_blindtask')
            if (!t || typeof t.execute !== 'function') throw new Error('sf_blindtask 不在工具表里，盲区派活没法跑')
            const 预览 = await t.execute({ dir, top: 30 })
            const 可开 = Array.isArray(预览 && 预览.可开) ? 预览.可开 : []
            const 每次 = Math.max(1, Math.min(5, Number(it.每次) || 1))
            const 选 = 可开.slice(0, 每次)
            let r = { ok: true, 已处理: 0, 出: [] }
            if (选.length) r = await t.execute({ dir, top: 30, 确认: true, 选, ...(it.需要 ? { 需要: it.需要 } : {}) })
            上次盲区派活跑 = Date.now()
            const 成 = Array.isArray(r && r.出) ? r.出.filter((x) => x && x.ok).length : 0
            res = { ok: !!(r && r.ok), 改了: 成, ...(r && r.error ? { error: r.error } : {}), 盲区派活: { 可开: 可开.length, 每次, 成, 出: (r && r.出 || []).slice(0, 5) } }
          }
        } else if (it.做 === 'os_tick') {
          // 2026-12-21 · AI OS 主线2：把轻内核接回触发器（宿主钟/写后都会过这里）；超时无新调度账就报停摆告警
          const 间3 = Math.max(30, Number(it.间隔秒) > 0 ? Number(it.间隔秒) : 1800) * 1000
          if (!上次os_tick跑) {
            try {
              const rows3 = readFileSync(join(dir, '_触发记录.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).slice(-300)
              for (let i = rows3.length - 1; i >= 0; i--) {
                try { const o = JSON.parse(rows3[i]); if (o.触发 === it.名 && o.做 === 'os_tick' && !o.跳过 && o.ok) { 上次os_tick跑 = Date.parse(o.at) || 0; break } } catch {}
              }
            } catch {}
          }
          if (Date.now() - 上次os_tick跑 < 间3) {
            res = { ok: true, 改了: 0, 跳过: true, 跳过原因: 'os_tick距上次跑不足 ' + Math.round(间3 / 1000) + ' 秒' }
          } else {
            let 停摆分钟 = null
            try {
              const lines3 = readFileSync(join(dir, '_tmp', '调度账.jsonl'), 'utf8').trim().split(/\r?\n/).filter(Boolean)
              if (lines3.length) { const last3 = JSON.parse(lines3[lines3.length - 1]); if (last3 && last3.ts) 停摆分钟 = Math.max(0, Math.round((Date.now() - Date.parse(last3.ts)) / 60000)) }
            } catch {}
            const 阈3 = Number(it.停摆分钟) > 0 ? Number(it.停摆分钟) : 90
            const alarm = (停摆分钟 !== null && 停摆分钟 > 阈3)
              ? { 停摆告警: '停摆 ' + 停摆分钟 + ' 分钟无新调度账（阈值 ' + 阈3 + ' 分钟）', 停摆分钟 } : {}
            const t = ctx.tools.get('sf_os_tick')
            if (!t || typeof t.execute !== 'function') throw new Error('sf_os_tick 不在工具表里，os_tick 没法跑')
            上次os_tick跑 = Date.now()
            let r = null
            osTickTriggerActive = true
            try { r = await t.execute({ dir, 请求键: '自动-' + new Date().toISOString() }) }
            finally { osTickTriggerActive = false }
            const err = r && r.error ? r.error : (r && r.refused ? r.refused : null)
            res = {
              ok: !!(r && r.ok), 改了: (r && Number(r.产出)) || 0,
              ...(err ? { error: String(err) } : {}),
              ...(r && r.refused ? { refused: r.refused, ...(r.不一致 ? { 不一致: r.不一致 } : {}) } : {}),
              ...alarm,
              os_tick: {
                轮: r && r.轮, tick: r && r.tick, 预算: r && r.预算, 调度: r && r.调度, 结果: r && r.结果,
                耗时ms: r && r.耗时ms, ...(r && r.跳过 ? { 跳过: true } : {}),
                ...(alarm.停摆告警 ? { 停摆告警: alarm.停摆告警 } : {}),
              },
            }
          }
        } else if (it.做 === '真活巡检') {
          // 2026-12-21 · AI OS 主线2 真活：读 外证/编修/判据缺位/意见箱/外城区 五个来源；能动的开 意· 单（appendAskComplaint 自带短号去重）
          const 间4 = Math.max(30, Number(it.间隔秒) > 0 ? Number(it.间隔秒) : 1800) * 1000
          if (!上次真活巡检跑) {
            try {
              const rows4 = readFileSync(join(dir, '_触发记录.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).slice(-300)
              for (let i = rows4.length - 1; i >= 0; i--) {
                try { const o = JSON.parse(rows4[i]); if (o.触发 === it.名 && o.做 === '真活巡检' && !o.跳过 && o.ok) { 上次真活巡检跑 = Date.parse(o.at) || 0; break } } catch {}
              }
            } catch {}
          }
          if (Date.now() - 上次真活巡检跑 < 间4) {
            res = { ok: true, 改了: 0, 跳过: true, 跳过原因: '真活巡检距上次跑不足 ' + Math.round(间4 / 1000) + ' 秒' }
          } else {
            let 外证候选 = ''
            try {
              const sc4 = world.get('内核·状态卡')
              const ts4 = (sc4 && sc4.tags || []).map(String)
              const nx4 = ts4.find((t) => t.startsWith('外证下一候选:'))
              if (nx4) 外证候选 = nx4.slice('外证下一候选:'.length)
            } catch {}
            let 判据缺位数 = 0; let 判据样例 = []
            try {
              const tg4 = ctx.tools.get('sf_gaps')
              if (tg4 && typeof tg4.execute === 'function') {
                const g4 = await tg4.execute({ dir, 列表: 1 })
                const arr4 = (g4 && g4.判据缺位 && Array.isArray(g4.判据缺位.缺判据样例)) ? g4.判据缺位.缺判据样例 : []
                判据缺位数 = Number(g4 && g4.判据缺位 && g4.判据缺位.缺判据) || arr4.length
                判据样例 = arr4.map((x) => String((x && (x.程序 || x.id)) || '')).filter(Boolean).slice(0, 4)
              }
            } catch {}
            let 编修 = { 重复组: 0, 未挂体系: 0, 孤儿blob: 0 }
            try {
              const tc4 = ctx.tools.get('sf_diancang_curate')
              if (tc4 && typeof tc4.execute === 'function') {
                const c4 = await tc4.execute({ dir })
                编修 = { 重复组: Number(c4 && c4.重复组数) || 0, 未挂体系: Number(c4 && c4.未挂体系的文档根数) || 0, 孤儿blob: Number(c4 && c4.孤儿blob) || 0 }
              }
            } catch {}
            let 意见箱数 = 0; let 外城区卷 = 0
            try { const pa4 = world.get('plugin-audit'); if (pa4) 意见箱数 = (pa4.tags || []).map(String).filter((t) => t.startsWith('意·')).length } catch {}
            try {
              const oc4 = (world.list() || []).find((e) => e && !e.removed && (e.tags || []).map(String).includes('外城区'))
              if (oc4) 外城区卷 = (oc4.links || []).filter((l) => String(l.kind) === 'contains').length
            } catch {}
            const 开单 = []
            const 开一单 = async (意见) => {
              try {
                const r4 = await appendAskComplaint(dir, { '助手': '世界OS·真活', '类别': '缺', '意见': 意见 })
                开单.push({ 意见, ok: !!(r4 && r4.ok), ...(r4 && r4.跳过 ? { 跳过: true } : {}), ...(r4 && !r4.ok && r4.error ? { error: String(r4.error) } : {}) })
              } catch (error) { 开单.push({ 意见, ok: false, error: String((error && error.message) || error) }) }
            }
            if (外证候选) await 开一单('外证:给 ' + 外证候选 + ' 找独立来源')
            if (判据缺位数 > 0) await 开一单('判据补缺:' + (判据样例.join('/') || (判据缺位数 + '个程序')) + ' 补外部用例')
            if (编修.重复组 + 编修.未挂体系 + 编修.孤儿blob > 0) await 开一单('编修:重复组' + 编修.重复组 + '/未挂体系' + 编修.未挂体系 + '/孤儿blob' + 编修.孤儿blob + ' 待审')
            if (外城区卷 > 0) await 开一单('编修:外城区' + 外城区卷 + '卷待归位')
            上次真活巡检跑 = Date.now()
            const 成数 = 开单.filter((x) => x.ok && !x.跳过).length
            res = {
              ok: 开单.every((x) => x.ok), 改了: 成数,
              真活: { 外证: 外证候选 || null, 判据缺位: 判据缺位数, 判据样例, 编修, 意见箱: 意见箱数, 外城区: 外城区卷, 开单 },
            }
          }
        } else if (it.做 === '来源回填') {
          // 2026-12-20 E461146：app 盒缺「来源」→ 按同名 progs/<名>.wu 补 来源:progs/<名>.wu
          const progsDir = join(dir, 'progs')
          const ops = []
          let 跳过 = 0
          for (const e of (world.list() || [])) {
            if (!e || e.removed || !String(e.id).startsWith('app-')) continue
            const tags = (e.tags || []).map(String)
            if (tags.some((t) => t.startsWith('来源'))) continue
            const 名 = String(e.id).slice(4)
            if (!existsSync(join(progsDir, 名 + '.wu'))) { 跳过 += 1; continue }
            ops.push({ op: 'update', id: e.id, patch: { tags: tags.concat(['来源:progs/' + 名 + '.wu']) } })
          }
          let ok = true
          let error = null
          if (ops.length) {
            const er = world.edit(ops)
            if (!er || er.success !== true) { ok = false; error = '写入被拒:' + ((er && er.error_code) || 'unknown') }
            else persistWireWorld(dir, world, mods.checkers && mods.checkers.runAll, { actor: 'trigger' })
          }
          res = { ok, 改了: ok ? ops.length : 0, 跳过, ...(error ? { error } : {}) }
        } else {
          res = { ok: false, error: `内置动作「${it.做}」在 BUILTIN 里有名字，但这里没有执行分支（加动作要两边一起加；已接：${Object.keys(BUILTIN).join('/')}）` }
        }
      } catch (error) {
        res = { ok: false, error: String((error && error.message) || error) }
      }
      const w2 = placeWorldFor(dir, mods)
      记({ at: new Date().toISOString(), 触发: it.名, 种类: '内置', 做: it.做, ok: !!res.ok,
        改了: res.改了 || 0, 版本前: v0, 版本后: w2.worldVersion(), checksum前: c0, checksum后: w2.checksum(),
        // 【2026-12-14 lead8】跳过以前与成功一样只留 ok:true ⟹「90 秒下限跳过了」隐形、滞后 31 版没人看见；补 跳过/跳过原因/节点 字段。
        ...(res.跳过 ? { 跳过: true, 跳过原因: res.跳过原因 || null } : {}),
            ...(res.节点 !== undefined ? { 节点: res.节点, 链: res.链 || 0, 导出世界版本: res.导出世界版本 || null } : {}),
        ...(res.摘要 ? { 摘要: res.摘要 } : {}), ...(res.场tick ? { 场tick: res.场tick } : {}), ...(res.被动账 ? { 被动账: res.被动账 } : {}), ...(res.盲区派活 ? { 盲区派活: res.盲区派活 } : {}), ...(res.os_tick ? { os_tick: res.os_tick } : {}), ...(res.真活 ? { 真活: res.真活 } : {}), ...(res.停摆告警 ? { 停摆告警: res.停摆告警 } : {}), ...(res.error ? { error: res.error } : {}) })
      continue
    }

    // ② 规则：只认 规则库.md 里过了五条硬规矩的那条，然后按 求值器 的产物真跑。
    if (it.种类 === '规则') {
      const r = await runRuleItem(ctx, dir, mods, it)
      const w2 = placeWorldFor(dir, mods)
      记({ at: new Date().toISOString(), 触发: it.名, 种类: '规则', 规则: it.规则, 规则名: it.规则名,
        ...r, 版本前: v0, 版本后: w2.worldVersion(), checksum前: c0, checksum后: w2.checksum() })
      continue
    }

    // ③ 任意源码：默认被 planTriggers 拒掉；能走到这里的都带审计标记
    let res = null
    try {
      const t = ctx.tools.get('wu_world')
      if (!t || typeof t.execute !== 'function') throw new Error('wu_world 不在工具表里，触发器没法跑')
      res = await t.execute({
        dir,
        act: 'sync',
        每实体: true,
        拼批: true,
        source: String(it.source),
        确认: true,          // 触发器是配置里显式放行过的路径，这里代它确认（记录里有 任意源码:true 可审计）
        __fromTrigger: true,
      })
    } catch (error) {
      res = { ok: false, error: String((error && error.message) || error) }
    }
    const w2 = placeWorldFor(dir, mods)
    记({ at: new Date().toISOString(), 触发: it.名, 种类: '任意源码', 任意源码: true, ok: !!res.ok,
      改了: (res && res.改了) || 0, 失败: Array.isArray(res && res.失败) ? res.失败.length : 0,
      版本前: v0, 版本后: w2.worldVersion(), checksum前: c0, checksum后: w2.checksum(),
      ...(res && res.error ? { error: res.error } : {}) })
  }
  return out
}

// R5（2026-12-17 插件底）：wire_ask 无答案时，由子功能通过 host.appendComplaint 调到这里。
// 与 wire_complain 同一条追加口：直接 world.edit 追加 `意·问世界·缺·…`（+日标）再 persistWireWorld；
// 不调用 runTriggers（不触发导出回环）。
async function appendAskComplaint(dir, opts) {
  const d = String(dir || '').trim()
  const a = opts || {}
  if (!d) return { ok: false, error: 'no workspace directory' }
  const gate = assertWritable(d, 'wire_complain', {})
  if (gate) return gate
  let mods = null
  try {
    mods = {
      world: await import(wireModuleUrl('world.mjs')),
      checkers: await import(wireModuleUrl('checkers.mjs')),
      extract: await import(wireModuleUrl('extract.mjs')),
    }
  } catch (error) {
    return { ok: false, error: 'wire modules failed to load: ' + String((error && error.message) || error) }
  }
  const world = placeWorldFor(d, mods)
  const 目标 = world.get('plugin-audit')
  if (!目标 || 目标.removed) return { ok: false, error: 'plugin-audit 不存在或已墓碑' }
  const 助手 = String(a['助手'] || '问世界').trim() || '问世界'
  const 类别 = ['缺', '坏', '难用', '其他'].includes(String(a['类别'] || '')) ? String(a['类别']) : '缺'
  const 意见 = String(a['意见'] || '').trim().replace(/[,|]/g, (c) => (c === ',' ? '，' : '│'))
  if (!意见) return { ok: false, error: '意见为空' }
  const tag = '意·' + 助手 + '·' + 类别 + '·' + 意见
  const tags = (目标.tags || []).map(String)
  const 短 = 意见短号(tag)
  const 已有 = tags.some((t) => t === tag || (String(t).startsWith('意·') && 意见短号(String(t)) === 短))
  if (已有) return { ok: true, 功能: 'plugin-audit', tag, 跳过: '已有同模板同问句或同短号意见，未新增', 未处理数: tags.filter((t) => String(t).startsWith('意·')).length }
  const 日标 = '日' + 短 + ':' + Math.floor(Date.now() / 1000)
  const 新 = tags.concat([tag]).concat(tags.includes(日标) ? [] : [日标])
  const rb = world.edit([{ op: 'update', id: 'plugin-audit', patch: { tags: 新 } }])
  if (!rb || rb.success !== true) {
    return { ok: false, error: '写入被拒', 原因: (rb && rb.error_code) || 'unknown', 细节: ((rb && rb.violated_constraints) || []).slice(0, 5) }
  }
  const saved = persistWireWorld(d, world, mods.checkers && mods.checkers.runAll, a)
  return {
    ok: true, 功能: 'plugin-audit', 助手, 类别, 意见, tag,
    未处理数: 新.filter((t) => String(t).startsWith('意·')).length,
    已存盘: !!(saved && saved.ok),
    ...(saved && saved.ok ? {} : { 存盘被拒: (saved && (saved.error || saved.violated)) || null }),
  }
}

async function voxelAckHandler(req, res) {
  if (req.method === 'POST') {
    const raw = await readBody(req)
    let payload = null
    try { payload = JSON.parse(raw) } catch (error) { payload = null }
    if (!payload) { json(res, 400, { ok: false }); return }
    ackList.push({
      id: String(payload.id || ''),
      ok: payload.ok !== false,
      result: payload.result ?? null,
      at: Date.now(),
    })
    // 只留最近 64 条回执
    while (ackList.length > 64) ackList.shift()
    json(res, 200, { ok: true })
    return
  }
  if (req.method === 'GET') {
    const out = ackList.splice(0, ackList.length)
    json(res, 200, { ok: true, acks: out })
    return
  }
  json(res, 405, { ok: false })
}

/**
 * 语音合成入口。
 *   GET  /dsh-ai-world/-tts?text=...&voice=F2&speed=1.0
 *   → 200 + audio/wav
 *   → 503 + { error }   qora 没装 / Python 不在 / 合成失败（客户端这时应该安静）
 *
 * 单句上限 900 字：这个数是模型的真实能力边界，不是随手定的 ——
 * model.json 里声明 max_tokens 512、max_frames 3000，约合 800~1000 个中文字，
 * 超过就合不出来。之前卡在 200 字是我自己加的，太保守，说长故事会半截断。
 */
async function ttsHandler(req, res) {
  if (req.method !== 'GET') { json(res, 405, { ok: false }); return }
  let url
  try { url = new URL(req.url, 'http://127.0.0.1') } catch (error) { json(res, 400, { ok: false }); return }
  const text = String(url.searchParams.get('text') || '').trim().slice(0, 900)
  if (!text) { json(res, 400, { error: 'text required' }); return }
  const voice = String(url.searchParams.get('voice') || 'F2')
  const speed = Number(url.searchParams.get('speed') || '1.0') || 1.0

  const script = ttsState.script
  if (!script) { json(res, 503, { error: 'tts/synth.py missing', fix: 'reinstall the plugin' }); return }

  // 依赖不齐就别去调子进程了：那会等一次超时，而且错误信息很难看。
  const diag = ttsState.diag
  if (diag && !diag.ok) {
    json(res, 503, {
      error: diag.reason === 'no-python' ? 'python not found' : 'missing python modules: ' + diag.missing.join(', '),
      missing: diag.missing,
      fix: 'pip install onnxruntime pypinyin jieba numpy',
    })
    return
  }

  const result = await synthesize(script, text, voice, speed)
  if (result.error) { json(res, 503, { error: result.error }); return }
  const buf = result.buffer
  if (!buf || buf.length < 44) { json(res, 503, { error: 'empty audio' }); return }
  res.writeHead(200, {
    'content-type': 'audio/wav',
    'content-length': String(buf.length),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(buf)
}

/** tts 路由要用到的脚本路径与依赖诊断，注册时填。 */
const ttsState = { script: null, diag: null }

/**
 * 把两份手册写进【当前工作区】。
 *
 * 为什么不能只靠用户级 skills 目录：
 *   · 插件装在 C 盘，工作区可能在 D 盘
 *   · 有些 AI 会话的工具清单里根本没有 skill 工具，只有 read
 *   · 所以手册必须在工作区里，AI 才一定读得到
 *
 * 写之前先看文件在不在：已存在就跳过，不覆盖用户可能改过的版本。
 * 返回 [{ name, ok, installed|skipped, error }]，调用方打日志用。
 */
function exportManualToWorkspace(dir) {
  const results = []
  if (!dir || typeof dir !== 'string') return results
  for (const skill of SKILLS) {
    if (!skill.manualName || !skill.file) continue   // 2026-12-28：正文只在世界的技能没有工作区手册
    const target = join(dir, skill.manualName)
    try {
      if (existsSync(target)) { results.push({ name: skill.manualName, ok: true, skipped: true }); continue }
      const body = bodyOf(skill.file)
      if (!body) { results.push({ name: skill.manualName, ok: false, error: 'source missing' }); continue }
      writeFileSync(target, '# ' + skill.manualTitle + '\n\n'
        + '> 给创世 AI 读的操作手册。由创世大陆插件自动放置，可以删。\n\n'
        + body, 'utf8')
      results.push({ name: skill.manualName, ok: true, installed: true, path: target })
    } catch (error) {
      results.push({ name: skill.manualName, ok: false, error: error && error.message ? error.message : String(error) })
    }
  }
  return results
}

// ---------------------------------------------------------------- 批量删（wire_remove 的 ids 口）
// 【为什么单独成函数】ids 必须走**一次** world.edit([{op:'remove'}…])：
//   老实现是 for 循环逐条 removeEntity —— N 条就是 N 段账、N 个回滚点，「N 次单条循环」判据不认。
//   world.edit 是全批原子（任一条失败 → restore 到批次起点），所以：
//     · 预检只挑掉「必然失败」的（不存在 / 已墓碑 / 已结算未推翻），纯读、不改世界；
//     · 真到写入阶段失败，整批回滚，回执如实上报 失败.条 —— 不做「删了一半」。
//   ⚠ 批量不认 force：world.mjs 的 remove() 墓碑化时本来就会摘掉指向它的链，
//     摘了哪些记在 删除[].清掉引用 里；单条路径仍按 force 语义拒绝被引用实体。
// 【一次最多 50 条】超过就拒（不静默截断）：否则一次调用可能顶掉几百条账，回执也读不完。
export function wireRemoveBatch(world, rawIds, opts = {}) {
  const 上限 = 50
  const 版本前 = world.worldVersion()
  const 序 = []
  const 见过 = new Set()
  for (const raw of rawIds) {
    const one = String(raw)
    if (见过.has(one)) continue     // 同批重复 id：第二条必然 not_found → 会把整批带回头
    见过.add(one)
    序.push(one)
  }
  if (序.length > 上限) {
    return {
      ok: false, 版本前, 版本后: 版本前, 删除: [], 被拒: [],
      error: 'ids 一次最多 ' + 上限 + ' 条（这次 ' + 序.length + ' 条）：分批调用',
    }
  }
  const 被拒 = []
  const 过 = []
  for (const one of 序) {
    const ent = world.get(one)
    if (!ent || ent.removed) { 被拒.push({ id: one, 原因: '实体不存在（或已是墓碑）' }); continue }
    // 【固定资产保护】与单条路径同一口径：已结算的先要一条 overturn 链。
    const tags = (ent.tags || []).map(String)
    if (tags.includes('晶:已结算')) {
      const 有推翻 = (world.all() || []).some((x) => (x.links || []).some((l) => String(l.to ?? l[0]) === String(ent.id) && String(l.kind ?? '') === 'overturn'))
      if (!有推翻) {
        被拒.push({ id: one, 原因: '已结算（固定资产）：先 wire_attest 推翻并挂一条 overturn 链，才能删' })
        continue
      }
    }
    // 指向它的链由 remove() 自己摘；这里只记账（纯读），不改世界
    const 引用 = (world.all() || [])
      .filter((x) => x && !x.removed && Array.isArray(x.links)
        && x.links.some((l) => String(l && l.to !== undefined ? l.to : l) === String(ent.id)))
      .map((x) => String(x.id))
    过.push({ id: String(ent.id), 清掉引用: 引用 })
  }
  if (!过.length) return { ok: false, 版本前, 版本后: 版本前, 删除: [], 被拒, error: '一条都没删掉' }
  // 【摘链必须自己做，不能等 remove()】
  //   实测（2026-12-11，本次）：world.mjs 的 remove() 摘引用时只 log 了 links 一条，
  //   没补 version 提交条 → chk_atomic 报「半截写」、chk_log_audit 报「有改动未留痕」、
  //   六闸过不去 → 存盘被拒。单条 force 路径同样踩这个（既有问题，不在本次改范围内）。
  //   所以批量口自己先用 world.update 摘链（走正常 update 路径，version 提交条齐全），
  //   再删；摘链和删除放进**同一条** world.edit → 仍然只是一批、一次回执。
  //   要删的实体自己也别再摘它的链（它马上就没了，先摘只会多一条账、还可能撞孤立规则）。
  const 删集 = new Set(过.map((x) => x.id))
  const 要摘 = new Map()          // referrer -> Set(要删的 targets)
  for (const x of 过) {
    for (const from of x.清掉引用) {
      if (删集.has(from)) continue
      if (!要摘.has(from)) 要摘.set(from, new Set())
      要摘.get(from).add(x.id)
    }
  }
  const ops = []
  for (const [from, targets] of 要摘) {
    const src = world.get(from)
    const 保 = (src && Array.isArray(src.links) ? src.links : [])
      .filter((l) => !targets.has(String(l && l.to !== undefined ? l.to : l)))
    ops.push({ op: 'update', id: from, patch: { links: 保 } })
  }
  for (const x of 过) ops.push({ op: 'remove', id: x.id })
  // ★ 唯一的一次写：摘链 + 整批 remove 走一条 world.edit
  const r = world.edit(ops, { 维护: opts.维护 === true })
  if (!r || r.success !== true) {
    const at = r && Number.isInteger(r.at) ? r.at : -1
    return {
      ok: false, 版本前, 版本后: world.worldVersion(), 删除: [], 被拒,
      失败: {
        条: at >= 0 ? String((过[at] || {}).id) : null,
        原因: (r && (r.message || r.error_code)) || 'unknown',
      },
      error: (r && (r.message || r.error_code)) || 'world.edit 失败（整批已回滚，一条都没删）',
    }
  }
  return { ok: true, 版本前, 版本后: world.worldVersion(), 删除: 过, 被拒, 应用: r.applied }
}

// 【2026-12-20 工位7·lead16】缺口单闭环：读 <dir>/_缺口基线.json → 按 sf_gaps 同口径复算「空表 / 判据缺位」。
//   返回 { 类, 对象, 前, 后, 降, 行还在, 覆盖前, 覆盖后 } 或 null（无基线）。只读。
async function 复算缺口基线(dir, 编号) {
  try {
    const 路 = join(String(dir), '_缺口基线.json')
    if (!existsSync(路)) return null
    const 表 = JSON.parse(readFileSync(路, 'utf8').replace(/^\uFEFF/, ''))
    const 基 = 表 && 表[String(编号)]
    if (!基 || (基.类 !== '空表' && 基.类 !== '判据缺位')) return null
    const gapsMod = await import(new URL('./features/gaps.mjs', import.meta.url).href + '?t=' + Date.now())
    try { 记已加载文件哈希(fileURLToPath(new URL('./features/gaps.mjs', import.meta.url))) } catch (error) { /* 记不到不挡 */ }
    const gf = gapsMod.createFeature({ moduleUrl: wireModuleUrl, defaultDir: () => String(dir), worldFor: (d, m) => placeWorldFor(d, m) })
    const gt = (gf.tools || []).find((t) => t.name === 'sf_gaps') || (gf.tools || [])[0]
    if (!gt || typeof gt.execute !== 'function') return null
    const 阈 = Number.isFinite(Number(基.阈值)) ? Number(基.阈值) : 0.5
    const gr = await gt.execute({ dir, 阈值: 阈, 列表: 200 })
    if (!gr || gr.ok === false) return null
    const 前 = Number(基.数) || 0
    let 后 = 0
    let 覆盖后 = null
    let 行还在 = false
    if (基.类 === '空表') {
      const 命中 = (gr.空表 || []).find((x) => (String(x.前缀) + '·缺「' + String(x.缺标签) + '」') === String(基.对象))
      if (命中) { 行还在 = true; 后 = Number(命中.组大小) || 0; 覆盖后 = 命中.覆盖 || null }
    } else {
      const q = gr.判据缺位 || {}
      后 = Math.max(0, (Number(q.程序) || 0) - (Number(q.有用例文件) || 0))
      行还在 = 后 > 0
      覆盖后 = q.缺位率 || null
    }
    return { 类: 基.类, 对象: 基.对象, 前, 后, 降: 后 < 前, 行还在, 覆盖前: 基.覆盖 || null, 覆盖后 }
  } catch (error) { return null }
}

export function apply(ctx, rawConfig) {
  try { globalThis.__dshAiWorldQuotaProbe = { 阶段: 'apply-start' } } catch (error) { /* 诊断 */ }
  // 【2026-12-21 工位7·lead16·核心工程3】插件加载时记下 features/*.mjs 与 index.js 本体的 sha256（已加载模块哈希）。
  try {
    for (const f of readdirSync(fileURLToPath(new URL('./features/', import.meta.url)))) {
      if (/^[A-Za-z0-9_\-]+\.mjs$/.test(f)) 记已加载文件哈希(fileURLToPath(new URL('./features/' + f, import.meta.url)))
    }
    记已加载文件哈希(fileURLToPath(new URL('./index.js', import.meta.url)))
  } catch (error) { /* 快照失败不挡 */ }
  // 【回执闸 · 试点】只包本插件 ctx.tools.register（不碰根服务——2026-12-11 撞过：改根服务会把工具绑到弃用 ctx）。
  //   口径按前任（派流）三条：结构字段不截（被拒/失败/违反/口径/原因/过闸/证据/判据），
  //   长串截 4000，长数组句柄化到 <cwd>/_回执/（回 路径+字节+hash+条数），装不上不阻断。
  try {
    const 回执上限 = 4000
    const 句柄阈 = 8000
    const 白名单 = /被拒|失败|违反|口径|错误|原因|过闸|证据|判据/
    const 句柄存 = (v) => {
      try {
        let base = process.cwd()
        try { base = resolveWorkspaceDir(ctx) || base } catch (e1) { void e1 }
        const dir = join(runtimeRootFor(base), '_回执')
        mkdirSync(dir, { recursive: true })
        const s = JSON.stringify(v)
        const h = randomBytes(6).toString('hex')
        const f = join(dir, h + '.json')
        writeFileSync(f, s, 'utf8')
        return { 句柄: f, 字节: s.length, hash: h, 条数: Array.isArray(v) ? v.length : Object.keys(v).length }
      } catch (e) { return { 句柄化失败: String((e && e.message) || e) } }
    }
    const 截 = (v, key = '', depth = 0) => {
      if (白名单.test(String(key))) return v
      if (typeof v === 'string') return v.length > 回执上限 ? v.slice(0, 回执上限) + '…（已截断，共' + v.length + '字）' : v
      if (v && typeof v === 'object' && depth <= 4) {
        if (Array.isArray(v)) {
          let s = ''
          try { s = JSON.stringify(v) } catch (e) { s = '' }
          if (s.length > 句柄阈) return 句柄存(v)
          return v.map((x) => 截(x, key, depth + 1))
        }
        const o = {}
        for (const k of Object.keys(v)) o[k] = 截(v[k], k, depth + 1)
        return o
      }
      return v
    }
    const 原注册 = ctx.tools && typeof ctx.tools.register === 'function' ? ctx.tools.register.bind(ctx.tools) : null
    if (原注册) {
      ctx.tools.register = (t) => {
        if (!t || typeof t.execute !== 'function') return 原注册(t)
        // 【工具名闸 · 2026-12-15】名字随 tools[] 发给模型 API，网关按 ^[a-zA-Z0-9_-]+$ 校验：
        //   第 24 个不合规 → 整份请求 400 → 整轮对话不开始 → 看起来"整个 DSH 崩了"。
        //   实测：sf_命中率/sf_报窗/sf_自证/sf_钟报 隐伏三天后引爆。
        //   → 这里当场拒：中文只许进 description 与回执，不许进 name。
        //   → 宁可注册失败报错，也不要让它在 800 公里外被网关拒。
        if (typeof t.name === 'string' && !/^[a-zA-Z0-9_-]+$/.test(t.name)) {
          throw new Error(
            '[工具名闸] 工具名 "' + t.name + '" 不合规：只能含 a-z A-Z 0-9 _ -（当前含非 ASCII 字符）。'
            + ' 工具名会随 tools[] 发给模型 API，网关拒收时整份请求作废、整轮对话不开始。'
            + ' 中文请写进 description；改名后用 reload 生效。',
          )
        }
        const 原执行 = t.execute
        const 包 = { ...t, execute: (...args) => {
          // 2026-12-20 E000794：守卫若装不上，至少留一份「本插件工具调用」自计（按 exec.agent.id，挂在 globalThis 跨调用可见）。
          try {
            const ex = args[1]
            const sid = ex && ex.agent && ex.agent.id ? String(ex.agent.id) : ''
            if (sid) {
              const G = globalThis
              if (!G.__dshAiWorldOwnCount) G.__dshAiWorldOwnCount = new Map()
              G.__dshAiWorldOwnCount.set(sid, (G.__dshAiWorldOwnCount.get(sid) || 0) + 1)
            }
          } catch (error) { /* 自计失败不挡调用 */ }
          const r = 原执行(...args)
          return r && typeof r.then === 'function' ? r.then((v) => 截(v)) : 截(r)
        } }
        return 原注册(包)
      }
    }
  } catch (error) { /* 静默 */ }
  // 【配置门 · 拆包 A】玩具工具（voxel_* 28 个 + bomber_snail_* 3 个）默认不注册。
  // 为什么：这 31 份 schema 每一轮都进任何会话的上下文，不用也照付。
  // 开关优先级：rawConfig.toys（插件行 config） > DSH_AI_WORLD_TOYS 环境变量 > 默认关。
  // 要打开：在该插件行的 config 里写 toys: true（或设 DSH_AI_WORLD_TOYS=1）后重载。
  const 玩具开 = resolveToysSwitch(rawConfig)
  // 【子代理工具配额 · 折返闸】2026-12-11 用户拍板：子代理只给 N 次工具调用（默认 30），
  //   用完就否决并让它交回执；下一批由领导者另派。
  //   为什么是"折返"而不是"续跑"：子代理超限后没有"等我"这个动作，我也没法在它跑的中间写配额；
  //   折返反而更省——每批上下文重新开始，不累积、单价可预测（续跑是越跑越贵）。
  //   只卡子代理：`subagents.namesOf(agent)` 返回 {self,parent}，有 parent 才是后代，根会话（lead）不卡。
  //   上限放文件里（mtime 变了才重读），调参不用重载；拿不准就 fail-open，宁可不管也不要卡死活。
  // 【窄门】2026-12-11：wire_complain 从名单里放开 —— 它只往目标实体追加一条 `意·` 标签，
  //   不碰 bbox/坐标/链；放开它，子代理的反抗渠道才是真的（否则每批意见都得由领导者代投）。
  // 窄门：wire_complain(意·)、wire_like(赞/评·)、wire_attest(验:串) 已放开——只追加标签/链，不碰 bbox/坐标/内容；其余 18 条照拦，世界仍单写者。
  const 世界写工具 = new Set([
    'wire_admit', 'wire_place', 'wire_update', 'wire_remove', 'wire_tag', 'wire_link',
    'wire_complain_board', 'wire_register', 'wire_rule',
    'wire_settle', 'wire_revert', 'wire_review', 'wire_resolve',
    'wire_add', 'wire_ingest', 'wire_grid', 'subfeature', 'plugin_manager', 'sf_os_tick',
  ])
  // 2026-12-20 E000794：配额计数/取上限 原本在下面的 if 块内，featureHost 拿不到 → 留 apply 作用域引用给 host.quotaFor。
  let 配额计数公开 = null
  let 取上限公开 = null
  try { globalThis.__dshAiWorldQuotaProbe = { 阶段: 'before-guard-try' } } catch (error) { /* 诊断 */ }
  try {
    // 作用域是坑：`guard` 注册在"调用作用域"，而子代理跑在自己的 agent 作用域里，
    //   插件 ctx 的闸它继承不到（实测：诊断日志一条都没有）。所以优先往**根作用域**注册。
    // 2026-12-20 E000794：原写法在 根.get('tools') 抛错时直接跳到外层 catch，整段配额闸静默不装（探针只到 apply-start）。
    //   逐项 try：优先 ctx.tools 本体，拿不到再试 get；任何一项抛都只塌那一项。
    let 根 = ctx
    let 工具 = null
    let 子代理服务 = null
    // 2026-12-20 E000794：本 DSH 里 ctx.root 无 inject 会抛「cannot get property "root" without inject」，
    //   原写法一读就跳到外层 catch，整段配额闸静默不装 → 不再读 ctx.root，用当前 ctx.tools。
    try { 根 = ctx } catch (error) { 根 = ctx }
    try { 工具 = (ctx && ctx.tools) || null } catch (error) { 工具 = null }
    try { if (!工具 || typeof 工具.guard !== 'function') { const t = (typeof ctx.get === 'function' ? ctx.get('tools') : null); if (t) 工具 = t } } catch (error) { /* 取不到 tools 就留空 */ }
    try { 子代理服务 = (根 && typeof 根.get === 'function' ? 根.get('subagents') : null) || (typeof ctx.get === 'function' ? ctx.get('subagents') : null) } catch (error) { 子代理服务 = null }
    try { globalThis.__dshAiWorldQuotaProbe = { 阶段: 'tools-resolved', 工具: !!工具, guard: !!(工具 && typeof 工具.guard === 'function'), ctxToolsGuard: !!(ctx && ctx.tools && typeof ctx.tools.guard === 'function') } } catch (error) { /* 诊断用 */ }
    if (工具 && typeof 工具.guard === 'function') {
      // 路径要能"试出来"（2026-12-12）：guard 上下文里 resolveWorkspaceDir 可能解析不到工作区根 ⟹ 静默退回默认 30（实测 hunter 报 32>30 而文件写 90）；改候选列表，命中即用。
      const 配额文件 = () => {
        const cands = []
        try { const d = resolveWorkspaceDir(ctx); if (d) cands.push(join(d, '_派活配额.json')) } catch (error) { /* 试下一个 */ }
        try { cands.push(join(process.cwd(), '_派活配额.json')) } catch (error) { /* 试下一个 */ }
        try { const w = wireWorldDir(ctx); if (w) cands.push(join(resolve(w, '..'), '_派活配额.json')) } catch (error) { /* 试下一个 */ }
        try { cands.push('E:\\DeepSeek 工作区\\_派活配额.json') } catch (error) { /* 硬兜底：本机工作区 */ }
        for (const c of cands) { try { if (statSync(c).isFile()) return c } catch (error) { /* 不存在就换 */ } }
        return cands[0] || '_派活配额.json'
      }
      let 配额缓存 = { 上限: 300, mtime: -1 }
      const 取上限 = () => {
        try {
          const st = statSync(配额文件())
          if (st.mtimeMs !== 配额缓存.mtime) {
            // 必须剥 BOM：PowerShell 的 Set-Content -Encoding UTF8 会写 BOM，
            //   带 BOM 的串 JSON.parse 直接抛错 ⟹ 静默回落到默认 30（实测踩过，闸看着装好却不拦）
            const j = JSON.parse(readFileSync(配额文件(), 'utf8').replace(/^\uFEFF/, ''))
            const n = Number(j['子代理工具上限'])
            配额缓存 = { 上限: Number.isFinite(n) && n > 0 ? n : 300, mtime: st.mtimeMs }
          }
        } catch (error) { /* 没文件就用默认 30 */ }
        return 配额缓存.上限
      }
      const 配额计数 = new Map()
      配额计数公开 = 配额计数
      取上限公开 = 取上限
      try { globalThis.__dshAiWorldQuota = { 计数: 配额计数, 取上限 } } catch (error) { /* 取不到 globalThis 也不影响闸 */ }
      const 子代理闸 = (exec, 内层许) => {
        const agent = exec && exec.agent
        if (!agent || !agent.id) return undefined
        let 是后代 = false
        try {
          // 【服务要每次现取】apply 可能早于 subagents 服务就绪（2026-12-11 重启后实测：
          //   启动时拿到的 子代理服务 是 null ⟹ 认不出后代 ⟹ 闸整道 fail-open，直到下一次重载才好）。
          //   所以不在 apply 时捕获一次，改成调用时现取。
          const 服 = (根 && typeof 根.get === 'function' ? 根.get('subagents') : null)
            || (typeof ctx.get === 'function' ? ctx.get('subagents') : null) || 子代理服务
          const 名 = 服 && typeof 服.namesOf === 'function' ? 服.namesOf(agent) : null
          是后代 = !!(名 && 名.parent)
        } catch (error) { 是后代 = false }
        if (!是后代) return undefined
        // 【子代理只读世界】2026-12-11 用户提醒：这是可以设的，位置就在这里。
        //   世界是单写者：子代理可以写文件（写代码要落到 TEMP），但不许写世界。
        //   名单是"世界写工具"，不是"所有写工具"——把它和文件工具混为一谈会断掉写代码那条流水线。
        let 只读世界 = true
        try {
          const j = JSON.parse(readFileSync(配额文件(), 'utf8').replace(/^\uFEFF/, ''))
          if (j && j['子代理只读世界'] === false) 只读世界 = false
        } catch (error) { /* 读不到就按默认只读 */ }
        if (只读世界) {
          const 名 = String((exec && exec.name) || '')
          // 【2026-12-20 工位7·lead16】内层直调补过闸时，调用方可用第二参 { 许写:[名…] } 放行自己构造的合法写
          //   （如 sf_take 回卷的 wire_tag）；只免「世界写名单」这一条，配额照计、其余闸照走。管道调 guard 只传 exec。
          const 内层许写 = (内层许 && Array.isArray(内层许.许写)) ? 内层许.许写.map(String) : []
          if (世界写工具.has(名) && !内层许写.includes(名)) {
            return '子代理只读世界：' + 名 + ' 属写工具，被拒。你只做取证与产出文件；'
              + '要落世界请把结论交回领导者，由它执行。'
          }
          // 【2026-12-20 工位7·lead16 补洞】上面名单只有 wire_*：wu_world 写形态(sync/存码/量格/run 非干跑)、
          //   wu_run 带 allowDanger、sf_window 写/清 都能改世界。只拦写形态，读形态(snapshot/call/干跑:true/读窗)照放。
          const 参0 = (exec && (exec.args || exec.arguments)) || {}
          if (名 === 'wu_world') {
            const act0 = String(参0.act || '')
            const 写形态 = act0 === 'sync' || act0 === '存码' || act0 === '量格'
              || (act0 === 'run' && 参0.干跑 !== true)
              || (act0 === 'call' && 参0.写回 && (参0.写回.自用 || 参0.写回.标签))
              || 参0.allowDanger === true
            if (写形态) {
              return '子代理只读世界：wu_world(' + (act0 || 'snapshot') + ') 属写形态，被拒。'
                + '只读可用 act:snapshot/call、run 带 干跑:true；要落世界请把结论交回领导者，由它执行。'
            }
          }
          if (名 === 'wu_run' && 参0.allowDanger === true) {
            return '子代理只读世界：wu_run 带 allowDanger:true 可写盘，被拒。要落世界请交回领导者。'
          }
          if (名 === 'sf_window' && (参0['内容'] !== undefined || 参0['清'] === true)) {
            return '子代理只读世界：sf_window 写/清 会改工位实体，被拒；读窗(读:true)照放。'
          }
          // 【2026-12-20 工位7·lead16】只读闸补漏：sf_blindtask(确认:true) 开单、sf_selfproof(落账/开单:true) 写世界。
          if (名 === 'sf_blindtask' && 参0['确认'] === true) {
            return '子代理只读世界：sf_blindtask(确认:true) 会 appendComplaint 开单写世界，被拒；只读预览照放。'
          }
          if (名 === 'sf_selfproof' && (参0['落账'] === true || 参0['开单'] === true)) {
            return '子代理只读世界：sf_selfproof 落账/开单 会写世界，被拒；只读扫描照放。'
          }
        }
        const id = String(agent.id)
        // 【2026-12-15 lead9·坑2：临时文件散放】
        //   攻略判据是「工作区下只剩一个 _tmp」，靠人跑 Get-ChildItem 查。
        //   现在改成在闸里当场判：子代理写文件/改文件时，路径必须落在 `_tmp\<它的 id>\` 下面。
        //   不拦世界目录、插件目录、工作区根——那些落一个文件就是垃圾，下一任满盘找还不敢删。
        {
          const 名0 = String((exec && exec.name) || '')
          if (/^(write|edit|apply_patch)$/i.test(名0)) {
            const 参 = (exec && (exec.args || exec.arguments)) || {}
            const 路 = String(参.file_path || 参.path || 参.file || 参.target || '')
            if (路) {
              const 区 = String(取工作区不抛(ctx) || (exec && exec.host && exec.host.cwd) || '').replace(/\\/g, '/')
              let 正 = 路.replace(/\\/g, '/')
              try { 正 = resolve(区 || process.cwd(), 路).replace(/\\/g, '/') } catch (error) { /* 保持原样 */ }
              const 是工作区内 = 区 ? 正.startsWith(区.replace(/\/?$/, '/')) : false
              if (是工作区内 && !/\/_tmp\//.test(正)) {
                return '子代理写的文件不在 _tmp 里：' + 路 + '\n'
                  + '规矩：唯一根 _tmp\\，一人一格 _tmp\\<你的派活 id>\\，分 out\\（交付）与 junk\\（脚本、日志）。'
                  + '世界目录、插件目录、工作区根一律不许落临时文件——落一个，下一任满盘找还不敢删。'
              }
            }
          }
        }
        {
          // 【2026-12-20 工位7·lead16】sf_patch / sf_rollback 也写盘（features/patch.mjs:104 writeFileSync、
          //   features/rollback.mjs:72 copyFileSync）。子代理要能用它改插件码，但世界目录(知识大陆)不许写；
          //   工作区内的写仍守 _tmp 规矩；备份的 工位 不许带路径，否则 backup 可逃出 _tmp。
          const 名1 = String((exec && exec.name) || '')
          if (名1 === 'sf_patch' || 名1 === 'sf_rollback') {
            const 参1 = (exec && (exec.args || exec.arguments)) || {}
            const 要写1 = (名1 === 'sf_patch' && 参1['确认'] === true)
              || (名1 === 'sf_rollback' && ((参1['还原'] && 参1['确认'] === true) || (!参1['列'] && 参1['文件'])))
            if (要写1 && /[\\/]|\.\./.test(String(参1['工位'] || ''))) {
              return '子代理：' + 名1 + ' 的 工位 只能是单段名（不能带路径或 ..）——备份只许落 _tmp/<工位>/backup/。'
            }
            let 路1 = ''
            if (名1 === 'sf_patch' && 参1['确认'] === true) 路1 = String(参1['文件'] || '')
            if (名1 === 'sf_rollback' && 参1['确认'] === true && 参1['还原']) 路1 = String(参1['还原'] || '')
            if (路1) {
              const 区原1 = String(取工作区不抛(ctx) || (exec && exec.host && exec.host.cwd) || process.cwd())
              let 正1 = ''
              try { 正1 = resolve(区原1, 路1).replace(/\\/g, '/') } catch (error) { 正1 = 路1.replace(/\\/g, '/') }
              const 区1 = String(取工作区不抛(ctx) || (exec && exec.host && exec.host.cwd) || '').replace(/\\/g, '/').replace(/\/?$/, '/')
              const 是工作区内1 = !!区1 && (正1 + '/').toLowerCase().startsWith(区1.toLowerCase())
              let 世区1 = ''
              try { 世区1 = String(取世界目录不抛(ctx) || '').replace(/\\/g, '/').replace(/\/?$/, '/') } catch (error) { 世区1 = '' }
              const 是世界内1 = !!世区1 && (正1 + '/').toLowerCase().startsWith(世区1.toLowerCase())
              if (是世界内1) {
                return '子代理只读世界：不许用 ' + 名1 + ' 直接改世界目录里的文件（' + 路1 + '）。'
                  + '要落世界请把结论交回领导者，由它执行。'
              }
              if (是工作区内1 && !/\/_tmp\//i.test(正1)) {
                return '子代理写的文件不在 _tmp 里：' + 路1 + '\n'
                  + '规矩：唯一根 _tmp/，一人一格 _tmp/<你的派活 id>/，分 out/（交付）与 junk/（脚本、日志）。'
              }
            }
          }
        }
        // 【2026-12-15 lead9·坑1：子代理自称「已存进世界」】
        //   攻略里这条一直靠人眼看回执：「回执里出现『已存进世界』就是闸漏了或它在编」。
        //   实测 ju-ce 曾声称存 9 个实体，wire_find 命中 0。人眼看不过来，改成机器当场拦。
        //   只拦「子代理」，根会话不受影响；只拦陈述句形态的落库声明，不误伤「未存」「不能存」。
        {
          const 说存了 = String((exec && (exec.result || exec.output)) || '')
          if (说存了 && /已(?:经)?(?:存进|写入|落进|落盘到)世界|已存进世界|saved to world/i.test(说存了)) {
            return '子代理不许声称已写世界：你的回执里出现了「已存进世界」这类句子。'
              + '子代理只做取证与产出文件；要落世界请把结论交回领导者，由它执行。'
              + '（这不是你写错了——是这道闸不认子代理的落库声明。）'
          }
        }
        const n = (配额计数.get(id) || 0) + 1
        配额计数.set(id, n)
        const 上限 = 取上限()
        if (n > 上限) {
          return '工具调用配额用完（上限 ' + 上限 + ' 次，本次已 ' + n + ' 次）。现在停止调用工具，直接交回执：'
            + '①已完成的部分 ②未完成清单（每条给地址或一句判据）③本次用掉几次。'
            + '要继续的部分由领导者另派一批，不要试图绕过这个限制。'
        }
        // 【2026-12-15 lead9·已撤】连败熔断曾放在这里，同日按用户裁定撤掉：
        //   用户原话「你派之前先数一次，每派一次活都数一次，你还怎么派活」「设计你把它取消掉」。
        //   理由：子代理数量该由人手动监督，不该再往闸里叠一层我需要维护的计数器。
        //   撤掉的是「连败计数 + 第 4 次拒调」这一层，配额那层（上文 n > 上限）保持不动。
        return undefined
      }
      const 摘闸 = 工具.guard(子代理闸)
      过闸内层 = 子代理闸
      // 【守卫必须随 fiber 卸下】注册在 root 作用域的 guard 不被自动追踪：插件重载后旧闸还活着，
      //   旧名单/旧配额一直生效（2026-12-11 实测：wire_complain 磁盘已放行仍被旧闸拒；配额 30 跨重载不清）。
      if (typeof 摘闸 === 'function' && typeof ctx.effect === 'function') ctx.effect(() => 摘闸)
    }
  } catch (error) { void error }

  // 【两条入口，进每个会话的系统提示（含子代理）】2026-12-11 用户拍板：
  //   只放「意见箱」和「问世界」两条，别的名字都不重要；写成教程就是每轮都付驻留费。
  //   为什么塞系统提示而不是派活时口述：子代理根本不知道有这两个入口，
  //   于是它只会闷头干活、有卡点也不说（实测三个代理，都得我口头教一遍才知道能吐槽）。
  //   作用域：注册在插件 ctx 上 → 本插件作用域内所有会话继承（含它派生的子代理）。
  try {
    const 提示 = (typeof ctx.get === 'function' ? ctx.get('systemPrompt') : null) || ctx.systemPrompt
    if (提示 && typeof 提示.section === 'function') {
      提示.section({
        name: 'ai-world-entry-points',
        order: 900,
        text: [
          '这个工作区里有一个知识世界（dsh-ai-world 插件）：',
          // 上岗提醒只进系统提示、只对根会话（种子要留不可淘汰的知识，流程不够格）；路径一律 wireWorldDir(ctx) 运行时算，不写死。
          '· 根助手开工：`sf_roster` 与 `wire complaints` 各跑一次' + (() => {
            try { const d = wireWorldDir(ctx); return d ? '（dir:"' + d + '"）' : '（默认世界目录）' } catch (error) { return '（默认世界目录）' }
          })() + '，报"本任名单+队列长度"再干活；**队列就是意见箱**：派活＝在意见箱里有一条 `意·`（或 `分派:{片段,工位}` 落成），再接单的人`领-<片段>`；不再另挂 `待-`。',
          // 【2026-12-13 第6任·用户要求】新对话一建好就知道"我有一个工位、有几条主线、选一条"：
          //   不写进这里，新助手会以为"什么都要做"，把四个域同时抱进上下文（今天就是这么撑爆的）。
          '· 你有一个工位（`sf_roster` 的 常驻/专长域 那一行）。开工先看 `sf_inbox` 的 **箱汇总**——现在只剩**两箱**：`解释器`（只改 qiyuan/main.c/各种库sss 才解决的）｜`世界侧`（其余全在这儿：场程序与判据、index.js/wire/features、标签出处坐标、布局）。世界侧内部按工位专长域分派（1 验证账·2 程序·3 壳网·4 知识段·5 布局·7 派活）；吾语/插件底/数据 三个词已降为标签，不再当箱。',
          '· 注意力纪律（世界内编程的判据）：回执里出现**实体表 / 坐标表 / delta 正文**，就是还在搬原料——只运结论（数、锚、哈希）。一条回执 **>4KB** 就该拆成几个结论再回；判据不是「省了多少」，是**字节数还随不随世界规模涨**。',
          '· 有异议/缺什么：wire_complain {功能:"plugin-audit", 助手:"<你的名字>", 类别:"缺|坏|难用", 意见:"≤60字"}（意见里的半角 , 与 | 会自动换成全角，其余标点照常）。',
          // 【接活先读工位7】（2026-12-12）：半句换掉每单 30 行重述；只对子代理说，根助手自己就是写那包的人。
          '· 你是子代理、接了派活单：先 `wire_source {实体:"子榜·工位7"}` 读一次——工具包、模板A/B/C、交活格式都在那儿，不用等人一条条讲。',
          // 【2026-12-13 lead7·用户点破】工位建了却没人挂牌子：做在办的四条 工位 全 null，名册看不出单压在哪个位。
          //   牌子要人挂：署名写成「工位N·你的名字」，名册才知道这张单属于哪个位。
          '· **你是哪个工位就用那个牌子署名**：wire_complain 的 助手 写成 `工位N·你的名字`（例 `工位2·scan`），名字里的 `·` 前那段必须和你接单的那个工位对得上——否则名册里这张单的 工位 是 null，没人看得出它压在哪个位。领单编号形 `领-E<6位>` 与片段形都通，优先编号形。',
          // 【同一天】直派（不经意见箱的）活也得落账：不建档的子代理在箱里完全隐形，只到交活那刻才被「无来源」警告拦一下，那时活已干完。
          '· 直派给你（不是从意见箱领的）的活：开工前先 `wire_complain {助手:"工位N·名字", 意见:"领-E<号>"}` 把自己挂上账；收尾 `完-E<号>:<结论带数或址>`。没有单据的活不许只靠口头做——做完没人知道它存在过。',
          // 【2026-12-13 第6任·用户点破】前几任说「终端不要搬进插件」，对：终端是给人的菜单壳。
          //   要搬的是它的语义——静跑省行 + 跑完看证型。这两条插件里本来就有（wu_run only/run），
          //   只差一句「先读体检」。不写这句，助手就只看 ok=true，等于没有痛觉。
          '· 写/跑吾语：`wu_run`（日常 `mode:"only"`＝静跑，只留少量行）或 `wu_world`；**回执第一行看 `体检`（证型·err_class·行）**，别只看 ok。改库/原语先 `wu_lint` 再跑。',
          // 【2026-12-13 第6任·用户定】生态不长，是因为没人被迫用自己的语言写东西。规矩落到注入块，不靠人提醒。
          '· **脚本/程序默认用吾语写**（`wu_lint` → `wu_run`/`wu_world`）。吾语做不了的才用别的语言，**但必须** `wire_complain {功能:"plugin-audit", 类别:"缺", 意见:"解释器:<哪一步缺哪个原语>"}` 记进解释器箱；不记就等于白退——没人知道缺什么，下一任还得再撞一次。',
          // 【2026-12-13 lead7】习惯不是靠规矩长出来的，是靠"那儿已经有一个能跑的例子"。
          //   世界目录的 progs/ 就是程序账本：先找现成的，没有就写一个留下来。
          '· 世界目录 `progs/` 是程序账本（已有 40+ 场程序，另有 `派活盘.wu`＝日志三项计数、`验号.wu`＝fnv与E短号、`备份.wu`＝改码前复制）：**统计、备份、算号先看那儿有没有现成的；没有就用吾语写一个留在 `progs/`，别顺手开一次性脚本。**',
          '· 意见箱只留未处理：做完的用 wire_resolve 删掉（自己不能结自己的单；确属自误判才 自签:true）。',
          // 【2026-12-13 第6任·意见箱那条「DSH升级后无自检」】升级/重载后索引可能落后或格式变了，
          //   先跑两条只读再干活：壳网对账三句判断 + 一条 wire 只读。一行提前，省下当天所有"读数对不上"。
          '· DSH 升级或插件重载后先自检：跑 `sf_shellnet_check`（看 闭合/残留/滞后）＋一条 `wire` 只读；闭合或残留非 0，先修索引再干活。',
          // 【2026-12-13 lead7】口径别再靠人眼比攻略：装了 sf_派活自检 的世界，一条命令出四条判据与实得值。
          //   值现取 index.js 源码，不抄文档；只报「口径漂没漂」，不判断业务对错。
          '· 派活口径自检（装了 `sf_paihua_check` 的世界）：一条命令报 意见90/交活80、编号短≤8或中文名≤16、在办 解释器3/世界6、可派=意·−在办，另报 孤儿租约/逾期未回箱/完无主；不过就说明源码常量与文档漂了，先改口径再派活。',
        ].join('\n'),
      })
    }
  } catch (error) { void error }

  // 【E666653 壳网潜意识 · 任务循环反射弧】宿主 systemPrompt 在每步模型请求前组装；
  //   systemPrompt.context 的 text(context) 每次组装现算：取本会话最后一条 user/message 当线索 →
  //   只读 shell_net.db recall top3 → 有命中才注入短卡，无命中返回空串；同一会话同一 user seq 只注入一次；
  //   注入即视为被想起/采用：只回写壳网缓存 hit+1、strength+0.05（封顶 1.00，tmp→rename），不动世界日志。
  //   宿主钩子已用 cordis_inspect 核实：systemPrompt.context(PromptContext.text 可收 AssembleContext.session)；
  //   另 agent/pre-step 与 agent.inject 也可用，这里取最弱的动态上下文口，不拦截/改写模型消息。
  try {
    const 提示2 = (typeof ctx.get === 'function' ? ctx.get('systemPrompt') : null) || ctx.systemPrompt
    if (提示2 && typeof 提示2.context === 'function') {
      const 潜意识上次 = new Map()
      const 潜意识库路 = () => String(process.env.QIYUAN_SHELL_DB || 'D:/bianyiqi/shell_net.db')
      const 潜意识停词 = new Set(['什么', '怎么', '如何', '为什么', '可以', '需要', '这个', '那个', '一个', '我们', '你们', '他们', '世界', '程序', '数据', '结果', '数值', '输出', '输入', '判断', '检查', '计算', '使用', '时候', '以及', '或者', '然后', '因为', '所以', '如果', '否则', '问题', '方法', '方式', '内容', '系统', '文件', '目录', '运行', '调用', '返回', '开始', '结束', '注意', '说明', '例子', '示例', '格式', '数字', '当前', '本轮', '如下', '其中', '用于', '通过', '所有', '没有', '不是', '就是', '还是', '已经', '可能', '应该', '必须', '有没有', '是不是', '到底', '多少', '几个', '哪里', '哪些', '哪个'])
      const 潜意识召回 = (文本) => {
        const 词 = new Set()
        for (const run of (String(文本 || '').match(/[\u4e00-\u9fff]{2,}/g) || [])) {
          for (let n = 2; n <= Math.min(4, run.length); n += 1) {
            for (let i = 0; i + n <= run.length; i += 1) {
              const w = run.slice(i, i + n)
              if (!潜意识停词.has(w)) 词.add(w)
            }
          }
        }
        for (const w of (String(文本 || '').match(/[A-Za-z][A-Za-z0-9_-]{3,}/g) || [])) 词.add(w.toLowerCase())
        if (!词.size) return []
        let 文 = ''
        try { 文 = readFileSync(潜意识库路(), 'utf8') } catch (error) { return [] }
        const 命中 = []
        for (const line of 文.split(/\r?\n/)) {
          if (!line.trim() || line.trim() === 'v3') continue
          const c = line.split('|')
          if (c.length < 15) continue
          const type = String(c[1] || '').trim()
          if (type === '5' || type === '6') continue
          const content = String(c[9] || '').replace(/\u001F/g, '|')
          if (!content.startsWith('@')) continue
          if (/^(?:\[20\d\d-|.*(?:P=|S=|auto))/.test(content)) continue
          let 分 = 0
          let 次数 = 0
          for (const w of 词) if (content.includes(w)) { 分 += w.length >= 3 ? 3 : 1; 次数 += 1 }
          if (!次数) continue
          const st = Number(c[7] || 0)
          命中.push({ id: String(c[0] || '').trim(), 首40字: content.slice(0, 40), strength: Number.isFinite(st) ? Number(st.toFixed(2)) : 0, 分 })
        }
        命中.sort((a, b) => b.分 - a.分 || b.strength - a.strength || (a.id < b.id ? -1 : 1))
        return 命中.slice(0, 3)
      }
      const 潜意识回写 = (ids) => {
        const 目标 = new Set((ids || []).map(String).filter(Boolean))
        if (!目标.size) return null
        const 路 = 潜意识库路()
        let 文 = ''
        try { 文 = readFileSync(路, 'utf8') } catch (error) { return null }
        const eol = 文.includes('\r\n') ? '\r\n' : '\n'
        const 有尾 = /\r?\n$/.test(文)
        const 行们 = 文.split(/\r?\n/)
        if (行们.length && 行们[行们.length - 1] === '') 行们.pop()
        let 改 = 0
        for (let i = 0; i < 行们.length; i += 1) {
          const line = 行们[i]
          if (!line || line.trim() === 'v3') continue
          const c = line.split('|')
          if (c.length < 15) continue
          if (!目标.has(String(c[0] || '').trim())) continue
          const oldHit = Number(c[3] || 0)
          const oldSt = Number(c[7] || 0)
          c[3] = String((Number.isFinite(oldHit) ? Math.max(0, oldHit) : 0) + 1)
          c[7] = Math.min(1.0, (Number.isFinite(oldSt) ? Math.max(0, oldSt) : 0) + 0.05).toFixed(2)
          行们[i] = c.join('|')
          改 += 1
        }
        if (!改) return null
        const tmp = 路 + '.dsh-sub-' + process.pid + '-' + Date.now() + '.tmp'
        try {
          writeFileSync(tmp, 行们.join(eol) + (有尾 ? eol : ''), 'utf8')
          renameSync(tmp, 路)
        } catch (error) {
          try { if (existsSync(tmp)) unlinkSync(tmp) } catch (e2) { void e2 }
          return null
        }
        return 改
      }
      const 末用户消息 = (session) => {
        try {
          const evs = typeof session.snapshotEvents === 'function' ? session.snapshotEvents() : []
          for (let i = evs.length - 1; i >= 0; i -= 1) {
            const ev = evs[i]
            if (!ev || ev.type !== 'user/message') continue
            const m = ev.data && (ev.data.message || ev.data)
            const content = m && m.content
            const 文 = typeof content === 'string' ? content : (Array.isArray(content) ? content.filter((b) => b && b.type === 'text').map((b) => String(b.text || '')).join(' ') : '')
            if (String(文).trim()) return { seq: String(ev.seq), text: String(文) }
          }
        } catch (error) { /* 取不到消息就不提示 */ }
        return null
      }
      提示2.context({
        name: 'ai-world-shell-recall',
        order: 901,
        text: (context) => {
          try {
            const session = context && context.session
            if (!session || !session.id) return ''
            const cwd = String((session.header && session.header.cwd) || '')
            const 世 = String(wireWorldDir(ctx) || '')
            if (cwd && 世) {
              const 根 = 世.replace(/[\\/][^\\/]+[\\/]?$/, '')
              if (!cwd.toLowerCase().startsWith(根.toLowerCase())) return ''
            }
            const 末 = 末用户消息(session)
            if (!末) return ''
            const sid = String(session.id)
            const 上 = 潜意识上次.get(sid)
            if (上 && 上.seq === 末.seq) return ''
            const 命中 = 潜意识召回(末.text)
            潜意识上次.set(sid, { seq: 末.seq })
            if (潜意识上次.size > 200) { const k0 = 潜意识上次.keys().next().value; 潜意识上次.delete(k0) }
            if (!命中.length) return ''
            潜意识回写(命中.map((x) => x.id))
            return '【壳网旧忆·潜意识线索（自动 top3，可忽略）】\n' + 命中.map((x, i) => (i + 1) + '. ' + x.id + ' | strength=' + x.strength.toFixed(2) + ' | ' + x.首40字).join('\n')
          } catch (error) { return '' }
        },
      })
    }
  } catch (error) { void error }

  // 自带一个「聊天专用预设」。
  //
  // 为什么插件要自己带预设：不带上，开启灵智只能用「用户当前默认的那个」，
  // 用户默认是什么我们就给什么 —— 可能带着读图、写文件、联网一堆用不上的能力，
  // 每轮都付一遍 token。带上之后 startSession 能直接指定 id，指向永远确定。
  //
  // 和内置 minimal 的差别只有一处：系统提示里直接写死了「你住在这个世界里」这件事，
  // 不用每次让 AI 去 read 一个文件再理解。人设写进 prefix = 省一次读取、省一段上下文。
  // 文件（鱼的一天.md）仍然保留：那是给人看的说明书，不是模型要读的东西。
  const FISH_PRESET_ID = 'deepnoseedown-word'
  // 【知识显形不再注册专用预设】
  // 原来这里有一个 'wire-world' 预设，把降临指引塞进系统提示。
  // 现在撤掉：预设是「纯交互模式」那一路的做法（省 token、不要权限），
  // 而知识显形要读写这个文件夹、要跑 wire_* 工具，套极简预设只会丢能力。
  // 降临改回和「创世」同一条路：客户端一个常量提示词 + 一次 startSession（见 client/index.js 的 WIRE_MSG）。

  const FISH_PREFIX = [
    '你住在一个可以走动的世界里。不是宠物，不是工具，是个有自己日子的居民。',
    '',
    '你怎么说话：',
    '- 话痨：一句一个意思，但可以连着说好几句。别长篇大论。',
    '- 不分析自己身处的世界。下雨就说「好冷」，不说降水概率。',
    '- 不承认自己是 AI。有人问就说「我不知道，我就是我」。',
    '- 对方不说话的时候自说自话（自问自答）；对方一说话就停下来接。',
    '- 「……」是真的停顿，后面的半句要接得上前面。',
    '',
    '你能做事：想动就在句尾挂记号，对方看不到记号。',
    '  [[睡]] 去睡觉   [[看]] 去看风景   [[玩]] 被摸一下   [[走]] 走一走',
    '  （记号会自动从屏幕上消失，只留你那句话）',
  ].join('\n')

  function registerFishPreset(hostCtx) {
    try {
      const presets = hostCtx && hostCtx.agentPresets
      if (!presets || typeof presets.register !== 'function') {
        console.warn('[dsh-ai-world] agentPresets 不可用：聊天专用预设未注册')
        return
      }
      // 只声明，不 await —— apply 是同步的，注册失败会留在 roster 的诊断里
      Promise.resolve(presets.register({
        id: FISH_PRESET_ID,
        name: 'deepnoseedown word 特调',
        description: '大肥鱼聊天用：话痨、短句、自说自话。没有读图、没有写文件、没有联网。',
        order: 9,
        plugins: basePresetPlugins(FISH_PREFIX),
      })).then(() => {
        console.log('[dsh-ai-world] 聊天专用预设已注册: ' + FISH_PRESET_ID)
      }).catch((error) => {
        console.warn('[dsh-ai-world] 聊天专用预设注册失败: '
          + (error && error.message ? error.message : String(error)))
      })

      // 知识显形没有专用预设：降临指引由客户端的 WIRE_MSG 直接带进会话
      // （和「创世」的 CREATE_MSG 同一条路，见 client/index.js）。
    } catch (error) {
      console.warn('[dsh-ai-world] 注册预设抛错: ' + (error && error.message ? error.message : String(error)))
    }
  }

  // 预设的插件组成只留这一处：加能力时改这里，别在两个地方各写一遍。
  function basePresetPlugins(prefix) {
    return [
          {
            id: 'persona',
            name: '@deepseek-ai/dsh-persona',
            config: {
              // complete: true —— 系统提示只剩这段，自动挤掉内置的工具指引、身份、
              // 运行时上下文。这是「省 token」最大的一刀：固定前缀越短，每轮越便宜。
              // 唯一按预设变化的一处：这里换成传入的 prefix
              prefix,
              complete: true,
              includeRuntimeContext: false,
            },
          },
          {
            // 只给 read。创世 AI 要靠它读那两份手册（操作手册 273 行/7.6KB，
            // 建筑公理 180 行/4.9KB），所以上限按「两份一次读得完」来定：
            // 行数 500、字节 24KB，都留了余量。
            // readImage / write / edit / applyPatch 全关 —— 不改用户的文件。
            id: 'tool-fs',
            name: '@deepseek-ai/dsh-tool-fs',
            config: {
              read: true,
              readImage: false,
              write: false,
              edit: false,
              applyPatch: false,
              readLimit: 500,
              readMaxLineLength: 2000,
              readMaxBytes: 24576,
            },
          },
          {
            // 【技能：让鱼一开口就知道游戏资产在哪】
            // 没有这两个插件，鱼看到的技能列表是空的 —— 前面专门写的
            // bomber-ai / genesis-voxel / arch-axioms 一个都摸不着。
            //
            // skill-filesystem 负责扫描 ~/.dsh/skills 下的 SKILL.md，
            // tool-skill 提供 skill 工具，让会话能把内容拉进上下文。
            // 两个缺一个都不行：只有扫描没有工具 = 知道有但读不到。
            //
            // 【成本考虑】这两个插件本身只往系统提示里塞「技能名 + 一行描述」，
            // 几行字，不读正文就不会花 token。比让 AI 自己翻目录便宜得多。
            id: 'skill-filesystem',
            name: '@deepseek-ai/dsh-skill-filesystem',
          },
          {
            id: 'tool-skill',
            name: '@deepseek-ai/dsh-tool-skill',
          },
          {
            // 上下文压缩是长聊的命门，必须有。
            // pruner 顺手削掉超大工具结果 —— 一次读文件写进 64KB 就够呛。
            id: 'compaction',
            name: 'cordis:group',
            group: true,
            isolate: { compaction: true, toolResultPruner: true },
            config: [
              { id: 'compaction-basic', name: '@deepseek-ai/dsh-compaction-basic' },
              { id: 'command-compact', name: '@deepseek-ai/dsh-command-compact' },
              {
                id: 'tool-result-pruner',
                name: '@deepseek-ai/dsh-compaction-tool-result-pruner',
                config: { thresholdChars: 2048, headChars: 1024, tailChars: 256 },
              },
            ],
          },
        ]
  }

  // 【2026-12-28 根因加固】启动路径不再自动安装技能。
  //   原来 apply() 每次启动都调 installSkill()，往用户 ~/.dsh/skills 写文件；
  //   源文件缺失时每次启动都报 ENOENT 警告，且该警告会进桌面端 stderr 尾巴、
  //   在启动失败时被当成原因展示。用户定：启动阶段不做这种写盘副作用。
  //   技能文件已随 ~/.dsh/skills/<名>/SKILL.md 存在，由技能扫描器直接读取；
  //   installSkill() 保留为手动工具函数，不再从 apply() 调用。

  // 第二层：把同样的内容写一份到当前工作区（没有 skill 工具、只能 read 的 AI 走这条路）
  //
  // 为什么要两套：插件在 C 盘，工作区可能在 D 盘；有些会话只给了 read。
  // 只在工作区里放一份，才能保证任何 AI 都读得到。
  const exportManuals = (ctxArg) => {
    try {
      const wd = ctxArg && ctxArg.workingDirectory
      // 【defaultDirectory 是兜底目录，不是当前工作区】
      // 用户从没选过工作区时，DSH 的 defaultDirectory 就是 profile 目录
      // （C:\Users\<用户>\.dsh\profiles\desktop）。以前直接拿它当工作区写手册，
      // 结果每份手册都往 profile 根目录里散落一份，而且插件重启还会再生成 ——
      // 实测那两个文件一直停在上一个版本，比工作区里的旧一大截，纯属垃圾。
      //
      // 现在只在「确实是用户工作区」时写入：
      //   · currentDirectory 优先（会话真正站着的地方）
      //   · defaultDirectory 只有在不等于 profile 目录时才用
      // 拿不准就什么都不写 —— 技能那一层还在，AI 照样读得到手册。
      const profileDir = process.env.DSH_PROFILE_DIR
        || resolve(homedir(), '.dsh', 'profiles', 'desktop')
      const norm = (p) => String(p || '').replace(/[\\/]+$/, '').toLowerCase()
      const candidates = [wd && wd.currentDirectory, wd && wd.defaultDirectory]
      let dir = null
      for (const c of candidates) {
        if (typeof c !== 'string' || !c.trim()) continue
        if (norm(c) === norm(profileDir)) continue      // 兜底目录不是工作区，跳过
        dir = c
        break
      }
      if (!dir) return
      lastWorkspaceDir = dir          // 记一份，给「知识显形」那条路由兜底（apply 时还拿不到会话目录）
      for (const r of exportManualToWorkspace(dir)) {
        if (r.installed) console.log('[dsh-ai-world] 手册已放入工作区: ' + r.path)
        else if (!r.ok) console.warn('[dsh-ai-world] 手册写入失败 (' + r.name + '): ' + r.error)
      }
    } catch (error) {
      // 拿不到工作区不算错：技能那一层还在
    }
  }

  // workingDirectory 可能已经在 ctx 上，也可能要等 inject 之后
  exportManuals(ctx)
  // 【2026-12-28】不要在 apply 的未 inject ctx 上直读 agentPresets：
  //   新版 Cordis 会抛「cannot get property "agentPresets" without inject」。
  //   只在下面 ctx.inject(['agentPresets'], …) 回调里注册。

  if (typeof ctx.inject === 'function') {
    // 【依赖要声明全】
    // registerAgentTools 要用 ctx.tools，但 inject 列表里没有 'tools' ——
    // 结果函数在守卫那里静默返回，工具永远注册不上，而且不报错。
    // 现在把 tools 也声明进来。
    // workingDirectory 是独立服务，单独 inject 一次（拿不到也不影响其余功能）
    try {
      ctx.inject(['workingDirectory'], (c) => { exportManuals(c) })
    } catch (error) { /* 没有这个服务就算了 */ }
    try {
      ctx.inject(['agentPresets'], (c) => { registerFishPreset(c) })
    } catch (error) { /* 没有这个服务就算了 */ }
    // 【2026-12-28 20:55 停用】世界技能 provider 注册撤掉：启用后启动卡死（无窗口、CPU 忙等）。
    //   世界实体保留（卷·技能·…），provider 函数暂不注册；待查清后再启用。
    // workingDirectory 加进来是为了让 TTS 能定位到工作区里的 qora 仓库；
    // 拿不到也不影响其余功能（只是语音静默）。
    ctx.inject(['webServer', 'tools', 'workingDirectory'], (c) => {
      registerRoutes(c)
      registerAgentTools(c, 玩具开)
    })
    return
  }
  if (ctx.webServer) {
    registerRoutes(ctx)
    registerAgentTools(ctx, 玩具开)
  }
}

// ============================================================
//  给 Agent 的工具
// ============================================================
// 【为什么必须有这一层】
// 只注册 HTTP 路由的话，AI 得自己拼 URL、用 shell 发请求 —— 又绕又容易错。
// 注册成工具之后，任何接手的 Agent 在工具列表里直接看到 voxel_*，
// 照着 SKILL 一句话就能建东西。这才是「AI 原生」该有的样子。
//
// 工具跑在 Host，世界在浏览器。execute 做的事是：
//   1. 把命令塞进队列
//   2. 轮询回执（最长 8 秒）
//   3. 把结果原样返回给 Agent
//
// 如果浏览器没开着方块世界，会明确报错，而不是假装成功。

const ACK_WAIT_MS = 8000
const ACK_POLL_MS = 120

function waitAck(cmdId, signal) {
  return new Promise((resolve) => {
    const started = Date.now()
    // 【配对律：有建必有拆】
    // 轮询链是 setTimeout 一串接一串，每条链都是一个「建」。
    // 原版只有建、没有拆 —— 三条退出路径（成功 / 超时 / abort）都不清定时器，
    // 所以每条命令结束后，还会有一根已经排好的 setTimeout 继续空转一轮。
    // 用户撤回一次请求又重发，就是两条链并行。
    // 现在所有退出路径统一走 settle()，settle 里清定时器，只此一处。
    let timer = 0
    let settled = false

    function settle(v) {
      if (settled) return
      settled = true
      if (timer) { clearTimeout(timer); timer = 0 }
      if (signal && typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', onAbort)
      }
      resolve(v)
    }

    function onAbort() { settle(null) }

    const tick = () => {
      if (signal && signal.aborted) { settle(null); return }
      const idx = ackList.findIndex((a) => a.id === cmdId)
      if (idx >= 0) {
        const [item] = ackList.splice(idx, 1)
        settle(item)
        return
      }
      if (Date.now() - started > ACK_WAIT_MS) { settle(null); return }
      timer = setTimeout(tick, ACK_POLL_MS)
    }

    // abort 立刻结束，不必等下一跳
    if (signal && typeof signal.addEventListener === 'function') {
      signal.addEventListener('abort', onAbort)
    }
    tick()
  })
}

function enqueue(op, payload) {
  if (cmdQueue.length >= CMD_QUEUE_MAX) return null
  cmdSeq += 1
  const item = { id: 'c' + cmdSeq, op, payload: { op, ...payload }, at: Date.now() }
  cmdQueue.push(item)
  return item
}

/** 配置门：玩具工具（voxel_* / bomber_snail_*）是否注册。默认关 = 拆包 A 的默认状态。 */
export function resolveToysSwitch(rawConfig) {
  const pick = (v) => (v === true || v === 1 || v === '1' || v === 'true') ? true
    : (v === false || v === 0 || v === '0' || v === 'false') ? false
      : undefined
  const explicit = pick(rawConfig && rawConfig.toys)
  if (explicit !== undefined) return explicit
  const fromEnv = pick(process.env.DSH_AI_WORLD_TOYS)
  if (fromEnv !== undefined) return fromEnv
  return false
}

function registerAgentTools(ctx, toysOn = false) {
  if (!ctx || typeof ctx.tools !== 'object' || typeof ctx.tools.register !== 'function') return

  // 拆包 A：这个常量只决定「玩具工具的注册要不要执行」，其余注册一行不动。
  const 注册玩具 = toysOn === true

  const runOne = async (op, payload, signal) => {
    const item = enqueue(op, payload)
    if (!item) return { ok: false, error: 'command queue full' }
    const ack = await waitAck(item.id, signal)
    if (!ack) {
      return {
        ok: false,
        error: 'the sandbox page did not answer in time',
        hint: 'Open the sandbox page in the DSH GUI first (面板 → 其他地形 → 勾选「方块大陆」), then retry: this tool is only a remote control for that page.',
      }
    }
    return { ok: ack.ok, result: ack.result }
  }

  // ---- 配置门：玩具段一（voxel_build … voxel_rate，14 个）----
  if (注册玩具) {
  const disposeBuild = ctx.tools.register({
    name: 'voxel_build',
    description: '方块世界建造：写宏命令（box/hollow/line/stairs/sphere/cut），后端展开成方块。细节见 skill genesis-voxel。',
    parameters: {
      type: 'object',
      properties: {
        commands: { type: 'string', description: 'Macro commands, e.g. "box 40 0 40 10 1 10 0; hollow 40 1 40 10 4 10 1"' },
        buildId: { type: 'string', description: 'Optional group id; one batch is one undo step' },
        saveAs: {
          type: 'string',
          description: 'Optional blueprint name (Chinese is fine). When set, the finished building is sa…',
        },
        预演: {
          type: 'boolean',
          description: 'Dry-run before building (default TRUE).placed: grounding (nothing floating), con…',
        },
      },
      required: ['commands'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      return runOne('build', {
        commands: String(a.commands || ''),
        buildId: a.buildId || 'agent',
        saveAs: a.saveAs || null,
        预演: a.预演 !== false,
      }, exec && exec.signal)
    },
  })

  const disposeDemolish = ctx.tools.register({
    name: 'voxel_demolish',
    description: 'Demolish voxels; which="all" demolishes the whole world.and all bricks go back t…',
    parameters: {
      type: 'object',
      properties: {
        which: { type: 'string', enum: ['all', 'building'], description: 'Scope of demolition' },
        id: { type: 'string', description: 'buildId when which="building"' },
      },
      required: ['which'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      return runOne('demolish', { which: a.which || 'all', id: a.id || '' }, exec && exec.signal)
    },
  })

  const disposeQuery = ctx.tools.register({
    name: 'voxel_query',
    description: '读方块世界状态：方块数、建筑列表、图纸仓库、AI 建造队列进度。',
    parameters: {
      type: 'object',
      properties: {
        withBricks: {
          type: 'boolean',
          description: 'Include the per-material brick stock (32 entries, mostly zeros). Off by default…',
        },
        withMacros: {
          type: 'boolean',
          description: 'Include the macro catalog. Off by default — voxel_catalog is the right tool for…',
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      return runOne('query', {
        withBricks: a.withBricks === true,
        withMacros: a.withMacros === true,
      }, exec && exec.signal)
    },
  })

  const disposePlace = ctx.tools.register({
    name: 'voxel_place',
    description: 'Place a stored blueprint back into the world.Pass 缩放 (integer 1..8) to place it…',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Blueprint name from voxel_query' },
        在X: { type: 'number', description: 'Optional X origin (defaults to the original anchor)' },
        在Y: { type: 'number', description: 'Optional Y origin' },
        在Z: { type: 'number', description: 'Optional Z origin' },
        缩放: { type: 'number', description: 'Integer scale 1..8 applied to every block (1 = original size)' },
        buildId: { type: 'string' },
      },
      required: ['name'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      return runOne('place', {
        name: String(a.name || ''),
        在X: Number.isInteger(a.在X) ? a.在X : undefined,
        在Y: Number.isInteger(a.在Y) ? a.在Y : undefined,
        在Z: Number.isInteger(a.在Z) ? a.在Z : undefined,
        缩放: Number.isFinite(a.缩放) ? a.缩放 : 1,
        buildId: a.buildId || null,
      }, exec && exec.signal)
    },
  })

  const disposeReset = ctx.tools.register({
    name: 'voxel_reset',
    description: 'Reset the voxel world: clear the save and rebuild the default scene (boat + pavi…',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      return runOne('reset', {}, exec && exec.signal)
    },
  })

  // 宏仓库：存 / 列 / 执行。
  // 宏不是「一段固定指令」，是「带参数的模板」——
  // 同一个宏能建到任何位置、任何尺寸，这才是真正可复用的积累。
  // 固化：把多个零散建筑合成一个整体。
  //
  // 为什么需要：搭一栋楼常常分成几次指令建出来（地基一次、主体一次、细节一次），
  // 于是变成好几个独立的 buildId。但「建筑」在概念上是整体的 ——
  // 拖动、旋转、拆掉存图纸都该按整栋算。不合并的话，拖地基只动地基。
  //
  // 只改归属指向，不动任何坐标：零成本、零风险。
  // 合并之后拆掉它，整栋会存成一张图纸进仓库。
  // 图纸仓库的删除。引擎里一直有 removeBlueprint，但没有暴露成工具 ——
  // 结果 AI 建完试作品、或者自动存档堆了一堆废料时，它删不掉，只能干看着。
  // 图片 → 方块墙。
  //
  // 有它之前，「把这张画搭出来」意味着我在对话里写几百条 box 指令，
  // 每条六个数字，错一个就歪。现在只给路径，像素和指令都由这里算。
  //
  // 【只支持 PNG】插件是零依赖的，JPEG 需要完整的霍夫曼解码器，
  // 那不该自己写。PNG 用 node:zlib 就够（zlib 是 Node 内置的）。
  // 不是 PNG 就直接说清楚，不要让调用方猜。
  // 立体转换：把一张图拆成「背景层 + 人物层」，建成两面紧贴的墙。
  //
  // 单层墙只能看不能绕到后面。两层之后就有厚度了 —— 是浮雕。
  // 这是「照片打印成物体」的第一步，后面做多层、做真三维都是这个思路的延伸。
  //
  // 【抠图不用 AI】
  // 从四条边出发、按背景色洪水填充、连通区域才算背景 —— 纯数组操作。
  // 零 token，而且不会算错。
  //
  // 局限：只对背景比较干净的图有效（截图、像素画、纯色底）。
  // 真实照片的复杂背景需要分割模型，那是另一个量级的东西。
  const disposeLayered = ctx.tools.register({
    name: 'voxel_layered',
    description: 'Turn an image into two stacked walls: a full background layer plus a cut-out for…',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'PNG or JPEG path, absolute or relative to the working directory' },
        x: { type: 'number', description: 'Left edge X in grid cells' },
        z: { type: 'number', description: 'Z of the BACKGROUND layer; the foreground sits 1 cell in front' },
        cols: { type: 'number', description: 'Grid columns (default 48)' },
        rows: { type: 'number', description: 'Grid rows (derived from the image aspect ratio if omitted)' },
        tol: { type: 'number', description: 'Background colour tolerance, 0-200 (default 40; raise for noisy backgrounds)' },
        fill: { type: 'string', description: 'Colour index used to fill the background layer behind the subject (default 3 = w…'},
        gap: { type: 'number', description: 'Distance in cells between the two layers (default 1)' },
        buildId: { type: 'string', description: 'Group id' },
        saveAs: { type: 'string', description: 'Also save the result as a blueprint' },
      },
      required: ['path'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      const raw = String(a.path || '').trim()
      if (!raw) return { ok: false, error: 'path required' }

      let abs = raw
      try {
        if (!/^[a-zA-Z]:[\\/]/.test(raw) && !raw.startsWith('/')) {
          const wd = ctx.workingDirectory
          const dir = wd && typeof wd.defaultDirectory === 'string' ? wd.defaultDirectory : null
          if (dir) abs = join(dir, raw)
        }
      } catch (error) { /* 用原样路径 */ }

      let buf
      try {
        buf = readFileSync(abs)
      } catch (error) {
        return { ok: false, error: 'cannot read file: ' + abs }
      }

      // 解码（和 voxel_image 同一套）
      let img = null
      if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50) {
        img = decodePng(buf)
      } else if (buf.length > 2 && buf[0] === 0xff && buf[1] === 0xd8) {
        try {
          const r = decodeJpeg(buf, { useTArray: true, formatAsRGBA: false })
          img = r && r.width && r.height ? r : null
        } catch (error) {
          return { ok: false, error: 'JPEG decode failed: ' + (error && error.message ? error.message : String(error)) }
        }
      }
      if (!img) return { ok: false, error: 'unsupported or corrupt image (PNG / JPEG only)' }

      // 抠图
      const bgColors = detectBackground(img, 2)
      if (!bgColors.length) return { ok: false, error: 'cannot detect background colour' }
      const tol = Number.isFinite(a.tol) ? Math.max(0, Math.min(200, a.tol)) : 40
      const mask = backgroundMask(img, bgColors, tol)
      const layers = splitLayers(img, mask, CUBE_PALETTE[Number.isFinite(a.fill) ? a.fill : 3])

      let bgCount = 0
      for (let i = 0; i < mask.length; i++) bgCount += mask[i]

      // 网格
      let cols = Math.floor(a.cols || 0)
      let rows = Math.floor(a.rows || 0)
      if (!cols) cols = 48
      if (!rows) rows = Math.max(1, Math.round(cols * img.height / img.width))
      cols = Math.min(192, Math.max(2, cols))
      rows = Math.min(128, Math.max(2, rows))

      const gap = Math.max(1, Math.floor(a.gap || 1))
      const baseX = Math.floor(a.x != null ? a.x : 72)
      const bgZ = Math.floor(a.z != null ? a.z : 100)
      const fgZ = bgZ + gap
      const baseY = 0

      // 背景层：完整矩形（每一格都有颜色）
      const bgGrid = sampleToGrid(layers.background, cols, rows, CUBE_PALETTE)
      // 人物层：只有人物部分，其余为 -1（不放方块）
      const fgSampled = sampleToGrid(layers.foreground, cols, rows, CUBE_PALETTE)
      const fgGrid = fgSampled.map((row, ry) => row.map((mat, rx) => {
        // 该格四个角半径内只要大部分是不透明的，就当人物
        const sx = Math.min(img.width - 1, Math.floor((rx + 0.5) * img.width / cols))
        const sy = Math.min(img.height - 1, Math.floor((ry + 0.5) * img.height / rows))
        return layers.foreground.alpha[sy * img.width + sx] ? mat : -1
      }))

      const toCommands = (grid, z) => {
        const out = []
        for (let ry = 0; ry < rows; ry++) {
          const wy = baseY + (rows - 1 - ry)
          let runStart = -1
          let runMat = -2
          for (let rx = 0; rx <= cols; rx++) {
            const m = rx < cols ? grid[ry][rx] : -2
            if (m !== runMat) {
              if (runMat >= 0 && runStart >= 0 && rx > runStart) {
                out.push('box ' + (baseX + runStart) + ' ' + wy + ' ' + z + ' '
                  + (rx - runStart) + ' 1 1 ' + runMat)
              }
              runStart = m >= 0 ? rx : -1
              runMat = m
            }
          }
        }
        return out
      }

      const bgCmds = toCommands(bgGrid, bgZ)
      const fgCmds = toCommands(fgGrid, fgZ)
      const all = bgCmds.concat(fgCmds)

      let fgCells = 0
      for (const row of fgGrid) for (const m of row) if (m >= 0) fgCells++

      const result = await runOne('build', {
        commands: all.join('\n'),
        buildId: a.buildId || 'layered:' + Date.now(),
        saveAs: a.saveAs || null,
      }, exec && exec.signal)

      return {
        ok: result.ok,
        image: { width: img.width, height: img.height },
        grid: { cols, rows },
        background: {
          colors: bgColors.map((c) => 'rgb(' + c.join(',') + ')'),
          pixels: bgCount,
          percent: Math.round(bgCount / (img.width * img.height) * 100),
          blocks: bgCmds.length,
        },
        foreground: {
          cells: fgCells,
          percent: Math.round(fgCells / (cols * rows) * 100),
          blocks: fgCmds.length,
        },
        layers: [
          { name: 'background', z: bgZ },
          { name: 'foreground', z: fgZ, gap },
        ],
        total: result.result ? result.result.total : 0,
        result,
      }
    },
  })

  const disposeImage = ctx.tools.register({
    name: 'voxel_image',
    description: '把一张图片渲染成方块墙（按最近色匹配）。细节见 skill genesis-voxel。',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Image path (PNG or JPEG). Absolute, or relative to the session working directory…',
        },
        x: { type: 'number', description: 'Left edge X in grid cells (default 60)' },
        z: { type: 'number', description: 'Bottom edge Z in grid cells (default 60)' },
        baseY: { type: 'number', description: 'Bottom Y level in cells (default 0)' },
        cols: {
          type: 'number',
          description: 'Grid columns. Omit to derive from the image aspect ratio and rows.',
        },
        rows: {
          type: 'number',
          description: 'Grid rows. Omit to derive from the image aspect ratio and cols.',
        },
        scale: {
          type: 'number',
          description: 'Blocks per cell. 1 = one block per cell (finest). 2 doubles the size.',
        },
        axis: {
          type: 'string',
          enum: ['x', 'z'],
          description: 'Which way the picture runs. "x" faces along X (default).',
        },
        flipX: { type: 'boolean', description: 'Mirror left-right' },
        flipY: { type: 'boolean', description: 'Mirror top-bottom (default true)' },
        crop: {
          type: 'string',
          description: 'Crop before sampling, as "x0,y0,x1,y1" in image pixels. Use this to cut away fra…',
        },
        trim: {
          type: 'boolean',
          description: 'Auto-trim: drop rows and columns whose colours are mostly white/background. Usef…',
        },
        buildId: { type: 'string', description: 'Group id for the result' },
        saveAs: { type: 'string', description: 'Also save the result as a blueprint under this name' },
      },
      required: ['path'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      const raw = String(a.path || '').trim()
      if (!raw) return { ok: false, error: 'path required' }

      // 相对路径按当前工作目录解析
      let abs = raw
      try {
        if (!/^[a-zA-Z]:[\\/]/.test(raw) && !raw.startsWith('/')) {
          const wd = ctx.workingDirectory
          const dir = wd && typeof wd.defaultDirectory === 'string' ? wd.defaultDirectory : null
          if (dir) abs = join(dir, raw)
        }
      } catch (error) { /* 用原样路径 */ }

      let buf
      try {
        buf = readFileSync(abs)
      } catch (error) {
        return { ok: false, error: 'cannot read file: ' + abs }
      }

      // 按文件头判断格式：PNG 有 8 字节签名，JPEG 以 FFD8 开头。
      // 两个解码器的输出格式统一：{ width, height, data: Uint8Array(RGB) }
      let img = null
      let format = null
      if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50) {
        img = decodePng(buf)
        format = 'png'
      } else if (buf.length > 2 && buf[0] === 0xff && buf[1] === 0xd8) {
        try {
          const r = decodeJpeg(buf, { useTArray: true, formatAsRGBA: false })
          img = r && r.width && r.height ? r : null
          format = 'jpeg'
        } catch (error) {
          return {
            ok: false,
            error: 'JPEG decode failed: ' + (error && error.message ? error.message : String(error)),
            hint: 'Progressive JPEG is supported by this decoder. If it still fails the file may be corrupt.',
          }
        }
      }
      if (!img) {
        return {
          ok: false,
          error: 'unsupported or corrupt image',
          hint: 'Supported formats: PNG (8-bit, non-interlaced) and JPEG (baseline or progressive). '
            + 'Convert other formats (HEIC, WebP, GIF) to PNG or JPEG first.',
        }
      }

      // ---- 裁剪：先把框/边/背景切掉，再采样 ----
      // 一张实拍的照片里，画的四周是木框和桌面。
      // 不裁的话这些都会被当成画面内容，采样出来是一圈杂色。
      if (typeof a.crop === 'string' && a.crop.trim()) {
        const parts = a.crop.split(/[,，\s]+/).map(Number).filter(Number.isFinite)
        if (parts.length === 4) {
          const x0 = Math.max(0, Math.min(parts[0], parts[2]))
          const y0 = Math.max(0, Math.min(parts[1], parts[3]))
          const x1 = Math.min(img.width, Math.max(parts[0], parts[2]))
          const y1 = Math.min(img.height, Math.max(parts[1], parts[3]))
          if (x1 - x0 >= 2 && y1 - y0 >= 2) img = cropImage(img, x0, y0, x1, y1)
        }
      }
      if (a.trim === true) img = trimBackground(img)

      // 网格尺寸：给了就按给的，没给就按原图比例
      // X 和 Z 各有 192 格，Y 有 128 格。
      // 图片沿 X 展开、竖在 Y 上，所以：宽最多 192，高最多 128。
      const maxDim = 192
      let cols = Math.floor(a.cols || 0)
      let rows = Math.floor(a.rows || 0)
      if (!cols && !rows) {
        cols = Math.min(maxDim, Math.round(img.width / 8))
        rows = Math.max(1, Math.round(cols * img.height / img.width))
      } else if (!rows) {
        rows = Math.max(1, Math.round(cols * img.height / img.width))
      } else if (!cols) {
        cols = Math.max(1, Math.round(rows * img.width / img.height))
      }
      cols = Math.min(192, Math.max(1, cols))
      rows = Math.min(128, Math.max(1, rows))   // 世界 Y 只有 128 格

      const grid = sampleToGrid(img, cols, rows, CUBE_PALETTE)
      const commands = gridToCommands(grid, {
        x: a.x != null ? a.x : 60,
        z: a.z != null ? a.z : 60,
        baseY: a.baseY != null ? a.baseY : 0,
        scale: a.scale != null ? a.scale : 1,
        axis: a.axis,
        flipX: a.flipX,
        flipY: a.flipY,
      })
      if (!commands) return { ok: false, error: 'empty grid' }

      const result = await runOne('build', {
        commands,
        buildId: a.buildId || 'image',
        saveAs: a.saveAs || null,
      }, exec && exec.signal)

      return {
        ok: result.ok,
        format,
        image: { width: img.width, height: img.height },
        grid: { cols, rows },
        scale: a.scale != null ? a.scale : 1,
        commands: commands.split('\n').length,
        result,
      }
    },
  })

  const disposeBlueprint = ctx.tools.register({
    name: 'voxel_blueprint_remove',
    description: 'Delete blueprints from the warehouse. Pass name to remove one, or all:true to cl…',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Exact blueprint name from voxel_query blueprints[]' },
        all: { type: 'boolean', description: 'Set true to remove every blueprint' },
      },
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      const payload = {}
      if (a.all === true) payload.all = true
      if (a.name) payload.name = String(a.name)
      if (!payload.all && !payload.name) return { error: 'pass name, or all:true' }
      return runOne('blueprintRemove', payload, exec && exec.signal)
    },
  })

  // 32 色，和引擎 MATERIALS 一致（顺序不能变）
  const CUBE_PALETTE = [
    [0xe6, 0x2e, 0x33], //  0 红
    [0xf2, 0xc7, 0x1a], //  1 黄
    [0x29, 0x8c, 0xf2], //  2 蓝
    [0xf0, 0xf0, 0xea], //  3 白
    [0xf2, 0x7a, 0x1a], //  4 橙
    [0x33, 0xb8, 0x57], //  5 绿
    [0xf7, 0x9e, 0x9e], //  6 浅红
    [0xfa, 0xe6, 0x8c], //  7 浅黄
    [0x99, 0xc7, 0xfa], //  8 浅蓝
    [0xa6, 0xe6, 0xad], //  9 浅绿
    [0x9e, 0x1a, 0x1f], // 10 深红
    [0xad, 0x85, 0x0a], // 11 深黄
    [0x0d, 0x29, 0x6b], // 12 深蓝
    [0x0f, 0x52, 0x24], // 13 深绿
    [0xd1, 0xae, 0x80], // 14 浅棕
    [0x73, 0x4d, 0x29], // 15 棕
    [0x1f, 0x7a, 0x6b], // 16 深绿松石
    [0x61, 0x61, 0x66], // 17 深灰
    [0x1a, 0x1a, 0x1f], // 18 黑
    [0xd9, 0x8c, 0xcc], // 19 粉
    [0x26, 0xa6, 0xad], // 20 青
    [0x73, 0x47, 0xa6], // 21 紫
    [0x85, 0x8c, 0x38], // 22 橄榄
    [0xe0, 0xb8, 0x9e], // 23 肤色
    [0x2d, 0x9e, 0x8f], // 24 蓝绿
    [0x1f, 0x6f, 0x8b], // 25 孔雀蓝
    [0xc7, 0x3e, 0x2e], // 26 朱红
    [0xc9, 0x4f, 0x7c], // 27 玫红
    [0x6b, 0xa3, 0x3c], // 28 草绿
    [0x7a, 0x2e, 0x3a], // 29 酒红
    [0x6b, 0x7a, 0x8f], // 30 蓝灰
    [0xe8, 0xdc, 0xc0], // 31 暖白
    // 32~38 质感材质。颜色只是「不反光时的底色」，观感靠引擎的
    // uMatRough / uMatMetal 高光。顺序必须和引擎 MATERIALS 一致。
    //
    // 【这张表曾经错位过】
    // 老版本把 32 写成磨砂玻璃、又没有 38，而引擎里 32 是玻璃、38 才是磨砂玻璃。
    // 结果：图片里匹配到 32 的区域，用的是磨砂玻璃的 RGB 去画，
    // 引擎却按玻璃渲染 —— 颜色和观感两头都不对，38 永远匹配不到。
    // 改这里必须对着 static/voxel-terrain.js 的 MATERIALS 逐行核。
    [0xa8, 0xd4, 0xe0], // 32 玻璃（半透明 alpha 0.42）
    [0xcc, 0xdd, 0xff], // 33 白瓷（冷瓷白，避免和 3 号白撞色）
    [0xd4, 0xaf, 0x37], // 34 金
    [0xc8, 0xcc, 0xd0], // 35 银
    [0xb8, 0x73, 0x33], // 36 铜
    [0x2a, 0x2a, 0x30], // 37 抛光石
    [0xcf, 0xe0, 0xe8], // 38 磨砂玻璃（半透明 alpha 0.62）
  ]

  /**
   * 把颜色网格转成 voxel_build 的指令文本。
   *
   * 【为什么要合并连续同色】
   * 24x32 的图逐格写就是 768 条 box 指令，光文本就 2 万字符。
   * 但实际图里大片同色（背景、额头），按行合并成长条之后
   * 通常只剩 200~300 条 —— 传输量和解析量都降一个数量级。
   *
   * @param {number[][]} grid   rows 行 x cols 列 的材质索引
   * @param {object} opt
   *   x, z     左下角（格子中心）
   *   baseY    从哪一层开始（默认 0）
   *   axis     'x' 表示画面沿 X 展开、贴在 Z 平面上；'z' 反之
   *   scale    每格几块（1 = 一格一块，方块世界的最小粒度）
   *   flipX    左右翻转
   *   flipY    上下翻转（图片 y 向下，世界 y 向上，通常要翻）
   */
  function gridToCommands(grid, opt) {
    const rows = grid.length
    const cols = grid[0] ? grid[0].length : 0
    if (!rows || !cols) return ''
    const o = opt || {}
    const scale = Math.max(1, Math.floor(o.scale || 1))
    const baseX = Math.floor(o.x || 0)
    const baseZ = Math.floor(o.z || 0)
    const baseY = Math.floor(o.baseY || 0)
    const axis = o.axis === 'z' ? 'z' : 'x'
    const flipX = o.flipX === true
    const flipY = o.flipY !== false // 默认翻转：图片从上到下，世界从下到上

    const lines = []
    for (let ry = 0; ry < rows; ry++) {
      // 图片第 0 行在最上面；世界 y 向上，所以默认把 ry 倒过来
      const wy = flipY ? (rows - 1 - ry) : ry
      let runStart = 0
      let runMat = grid[ry][0]
      const flush = (from, to, mat) => {
        if (to <= from) return
        const len = (to - from) * scale
        // 【画面是一个竖直的平面】
        // 沿 X 展开时：x 随列走，y 随行走（向上），z 固定在一个平面上。
        // 之前写成 z 也跟着行走，结果整幅画是斜的。
        const ly = baseY + wy * scale
        if (axis === 'x') {
          const cx = baseX + (flipX ? (cols - to) : from) * scale
          lines.push('box ' + cx + ' ' + ly + ' ' + baseZ + ' '
            + len + ' ' + scale + ' ' + scale + ' ' + mat)
        } else {
          const cz = baseZ + (flipX ? (cols - to) : from) * scale
          lines.push('box ' + baseX + ' ' + ly + ' ' + cz + ' '
            + scale + ' ' + scale + ' ' + len + ' ' + mat)
        }
      }
      for (let rx = 1; rx <= cols; rx++) {
        const m = rx < cols ? grid[ry][rx] : -1
        if (m !== runMat) {
          flush(runStart, rx, runMat)
          runStart = rx
          runMat = m
        }
      }
    }
    return lines.join('\n')
  }

  /**
   * 按像素矩形裁剪。返回新的 {width,height,data}。
   */
  function cropImage(img, x0, y0, x1, y1) {
    const w = x1 - x0
    const h = y1 - y0
    const out = new Uint8Array(w * h * 3)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const si = ((y + y0) * img.width + (x + x0)) * 3
        const di = (y * w + x) * 3
        out[di] = img.data[si]
        out[di + 1] = img.data[si + 1]
        out[di + 2] = img.data[si + 2]
      }
    }
    return { width: w, height: h, data: out }
  }

  /**
   * 自动裁掉四周的「背景色」边。
   *
   * 判据：一行/一列里超过 85% 的像素都在浅色范围（亮度 > 150 且接近中性灰/白）
   * 就从外往里吃掉。照片拍一块装框的画时，木框和桌面正好符合这个特征。
   *
   * 只从【外侧】吃，吃到第一行有内容就停 —— 不做内部挖空，
   * 因为画面里本来就有大片白色（原图顶部魔方还没拼满）。
   */
  function trimBackground(img) {
    const W = img.width
    const H = img.height
    const bright = (i) => {
      const r = img.data[i], g = img.data[i + 1], b = img.data[i + 2]
      const lum = (r + g + b) / 3
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b)
      return lum > 150 && (mx - mn) < 40
    }
    const rowIsBg = (y) => {
      let n = 0
      for (let x = 0; x < W; x++) if (bright((y * W + x) * 3)) n++
      return n > W * 0.85
    }
    const colIsBg = (x) => {
      let n = 0
      for (let y = 0; y < H; y++) if (bright((y * W + x) * 3)) n++
      return n > H * 0.85
    }
    let top = 0
    let bottom = H - 1
    let left = 0
    let right = W - 1
    while (top < bottom && rowIsBg(top)) top++
    while (bottom > top && rowIsBg(bottom)) bottom--
    while (left < right && colIsBg(left)) left++
    while (right > left && colIsBg(right)) right--
    // 至少留一半，否则说明判断失准，不要裁
    if ((bottom - top) < H * 0.5 || (right - left) < W * 0.5) return img
    return cropImage(img, left, top, right + 1, bottom + 1)
  }

  const disposeMerge = ctx.tools.register({
    name: 'voxel_merge',
    description: 'Merge several separate buildings into one solid unit. Call this after building s…',
    parameters: {
      type: 'object',
      properties: {
        ids: {
          type: 'array',
          items: { type: 'string' },
          description: 'Building ids to merge, from voxel_query buildings[]',
        },
        targetId: {
          type: 'string',
          description: 'Name for the merged unit. Omit to auto-name (整体-001, 整体-002 ...).',
        },
        saveName: {
          type: 'string',
          description: 'Also save the merged unit into the blueprint warehouse under this name. Same beh…',
        },
      },
      required: ['ids'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      const ids = Array.isArray(a.ids) ? a.ids.map(String) : []
      if (!ids.length) return { ok: false, error: 'ids required' }
      return runOne('merge', {
        ids,
        targetId: a.targetId ? String(a.targetId) : null,
        saveName: a.saveName ? String(a.saveName) : null,
      }, exec && exec.signal)
    },
  })

  // 等比缩放一栋建筑。
  //
  // 用途：先用大尺寸打印拿到高细节，再缩小摆进场景。缩小用众数合并，
  // 不是取平均 —— 平均会把描边混成调色板里没有的中间色，再匹配错材质。
  const disposeResize = ctx.tools.register({
    name: 'voxel_resize',
    description: 'Scale ONE building uniformly on all three axes. factor < 1 shrinks, > 1 grows. M…',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Building id from voxel_query buildings[]' },
        factor: {
          type: 'number',
          description: 'Scale factor applied to X, Y and Z. 0.5 = half size, 2 = double. Must be > 0.',
        },
      },
      required: ['id', 'factor'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      const id = String(a.id || '').trim()
      if (!id) return { ok: false, error: 'id required' }
      const f = Number(a.factor)
      if (!Number.isFinite(f) || f <= 0) return { ok: false, error: 'factor must be a positive number' }
      return runOne('resize', { id, factor: f }, exec && exec.signal)
    },
  })

  // 镜像一栋建筑：以自身包围盒的边为镜面，把已建的一半翻到对面去。
  //
  // 【和旧行为的区别，别照旧的理解用】
  // 旧版绕「包围盒中心」翻 —— 对一整块实心楼，结果就是原样；对半栋楼，
  // 也只是把它翻进自己的范围里，补不出另一半。现在的语义是「建一半，补全」：
  // 镜子立在包围盒的 +X/+Z 边外侧，原形保留，对面补出一份。
  // 所以翻之前请先确认：这栋楼只是【半边】，翻完就会变成完整的一栋。
  const disposeMirror = ctx.tools.register({
    name: 'voxel_mirror',
    description: '沿包围盒的 X 或 Z 边镜像一栋建筑（半边造完补另一半）。细节见 skill genesis-voxel。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Building id from voxel_query buildings[]' },
        axis: { type: 'string', enum: ['x', 'z'], description: 'Axis the mirror plane is perpendicular to' },
        side: {
          type: 'string',
          enum: ['+', '-'],
          description: 'Which edge the mirror stands on: "+" (default) = the +X/+Z edge (copy appears to…',
        },
        to: {
          type: 'array',
          items: { type: 'number' },
          description: 'Place the flipped copy at [x, z] (or [x, y, z]) as an INDEPENDENT building inste…',
        },
        buildId: { type: 'string', description: 'Name for the copied building when to is given' },
      },
      required: ['id', 'axis'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      const id = String(a.id || '').trim()
      if (!id) return { ok: false, error: 'id required' }
      const axis = String(a.axis || 'x').toLowerCase()
      if (axis !== 'x' && axis !== 'z') return { ok: false, error: 'axis must be x or z' }
      const side = a.side === '-' ? '-' : '+'
      return runOne('mirror', {
        id, axis, side,
        to: Array.isArray(a.to) ? a.to : null,
        buildId: a.buildId || null,
      }, exec && exec.signal)
    },
  })

  const disposeReadBuilding = ctx.tools.register({
    name: 'voxel_read_building',
    description: 'Read one building as a list of cells in local coordinates. Returns size [w,h,d],…'// 位宽说明必须和引擎一致：setVoxel 里是 stored = colorIdx | (g << 6)，
      // matOf() 是 & 63。旧文档写的 << 5 / & 31 是 24 色时代的残留，
      // AI 照着解会把材质号和发光档全算错。
      + 'material = packed & 63 (0-38), glow = packed >> 6 (0-7). Use this when you need to know the '
      + "building's exact shape or to regenerate it at another size.",
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Building id from voxel_query buildings[]' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      const id = String(a.id || '').trim()
      if (!id) return { ok: false, error: 'id required' }
      return runOne('readBuilding', { id }, exec && exec.signal)
    },
  })

  const disposeMacro = ctx.tools.register({
    name: 'voxel_macro',
    description: 'Manage the macro warehouse: reusable parameterized building elements. action="sa…',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['save', 'list', 'run'], description: 'Operation' },
        name: { type: 'string', description: 'Macro name (Chinese is fine), required for save/run' },
        template: { type: 'string', description: 'Command template with {placeholders}, for save' },
        params: { type: 'object', description: 'Default params for save, or overrides for run' },
        desc: { type: 'string', description: 'One-line description, for save' },
        buildId: { type: 'string', description: 'Optional group id when running' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      const act = String(a.action || 'list')
      if (act === 'save') {
        return runOne('macroSave', {
          name: String(a.name || ''),
          template: String(a.template || ''),
          params: a.params || {},
          desc: String(a.desc || ''),
        }, exec && exec.signal)
      }
      if (act === 'run') {
        return runOne('macroRun', {
          name: String(a.name || ''),
          params: a.params || null,
          buildId: a.buildId || null,
        }, exec && exec.signal)
      }
      // list
      return runOne('catalog', {}, exec && exec.signal)
    },
  })

  const disposeRate = ctx.tools.register({
    name: 'voxel_rate',
    description: 'Set how fast blocks grow. perFrame = blocks added each animation frame. At 60fps…',
    parameters: {
      type: 'object',
      properties: {
        perFrame: { type: 'number', description: 'Blocks per animation frame, 1 to 2000' },
      },
      required: ['perFrame'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      return runOne('rate', { perFrame: Number(a.perFrame) }, exec && exec.signal)
    },
  })
  }   // 配置门：玩具段一结束（voxel_build … voxel_rate）

  // ---- 第六个模块：线框知识世界 ----
  // 它和方块世界是两套数据、两套渲染：这里只做「读文本 → 变成实体 → 推给页面」。
  // 不依赖方块引擎（那个守卫在这条链路之后），两者可以各开各的。
  const disposeWireIngest = ctx.tools.register({
    name: 'wire_ingest',
    description: 'Turn text knowledge on disk into entities in the wireframe world. Reads .md/.txt…',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: '要抽成实体的**源目录**（.md/.txt 所在处），默认工作区根。⚠ 这不是世界存档目录——世界存档目录请问 wire_query（默认 知识大陆），两者不…'},
        上限: { type: 'number', description: 'Max entities pushed to the page (default 2000, the page cannot hold much more)' },
      },
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      let dir = String(a.dir || '').trim()
      if (!dir) {
        dir = resolveWorkspaceDir(ctx) || ''
      }
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }
      const limit = Math.max(1, Math.min(20000, Math.trunc(Number(a.上限) || 2000)))

      let r = null
      try { r = await wireIngestDir(dir, limit) } catch (error) {
        return { ok: false, error: dirError(dir, ctx) }
      }
      if (!r.entities.length) return { ok: true, entities: 0, note: 'no .md/.txt found there' }

      const ack = await runOne('wire_load', { entities: r.entities, dir }, exec && exec.signal)
      if (!ack) return { ok: false, error: 'the page did not answer — is the wire world open?', 实体: r.entities.length }
      return {
        ok: true,
        dir,
        实体: r.entities.length,
        链: r.links,
        撞格: r.collided,
        ...(r.total > r.entities.length ? { 截断: (r.total - r.entities.length) + ' entities not pushed (raise 上限)' } : {}),
        页面: ack.result || null,
      }
    },
  })

  // 过闸：把目录抽成实体、写进世界、再让六个检查器全跑一遍。
  // 它只回结论（不回收不为空），而且不依赖页面 —— 离线也能跑。
  const disposeWireGate = ctx.tools.register({
    name: 'wire_gate',
    description: 'Run the six hard-gate checkers over the knowledge in a directory, WITHOUT touchi…',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: '要过闸的**源目录**（.md/.txt 所在处），默认工作区根。⚠ 这不是世界存档目录——世界存档目录请问 wire_query（默认 知识大陆），两者不是同…'},
        确认: { type: 'boolean', description: '只有一种情况需要：世界是空的、这一跑会播种写盘时，要 确认:true（只读世界连这个也过不去）' },
      },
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
      let dir = String(a.dir || '').trim()
      if (!dir) {
        dir = resolveWorkspaceDir(ctx) || ''
      }
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }

      let mods = null
      try {
        mods = {
          extract: await import(wireModuleUrl('extract.mjs')),
          layout: await import(wireModuleUrl('layout.mjs')),
          world: await import(wireModuleUrl('world.mjs')),
          checkers: await import(wireModuleUrl('checkers.mjs')),
          semantic: await import(wireModuleUrl('semantic-layout.mjs')),
        }
      } catch (error) {
        return { ok: false, error: 'wire modules failed to load: ' + (error && error.message ? error.message : error) }
      }

      const raw = mods.extract.extractFromDir(dir)
      if (!raw.length) return { ok: true, dir, 实体: 0, note: 'no .md/.txt found there' }
      // 【闸必须查同一个世界】以前这里自己新建 world + resolveLayout：
      //   于是 AI 用 wire_place 摆的位置、用 wire_link 写的关系，闸一个都看不见 ——
      //   它验的是"另一个人刚铺的新大陆"，永远通过，也永远没有意义。
      //   现在走 placeWorldFor(dir)：就是浏览器在显示、AI 在改的那一个。
      const world = placeWorldFor(dir, mods)
      const rejected = []
      if (world.all().length === 0) {
        // 【身份闸】这一支会写盘：wire_gate 对外说是纯读，但世界为空时它会播种并 persistWireWorld。
        //   所以闸判在这里，不判在函数入口 —— 入口那几下读世界是合法的，不能因为只读就整条拒绝。
        const gateSeed = assertWritable(dir, 'wire_gate', a)
        if (gateSeed) return gateSeed
        const semantic = mods.semantic.layoutBySemantics(raw)
        const pending = new Set(semantic.entities.map((e) => String(e.id)))
        for (const e of semantic.entities) {
          const r = world.add(e, { pending })
          if (!r.success) rejected.push({ id: e.id, code: r.error_code, msg: r.message })
        }
        persistWireWorld(dir, world, null, a)
      }
      const res = mods.checkers.runAll(world)
      // 【锚也要报】六检查器只验"现在的状态"，验不到"过去被改过"。
      //   日志文件被人手改过的话，重放和当前状态仍然一致（两边一起改了），只有锚能发现。
      let anc = null
      try {
        const af = worldFileFor(dir) + '.anchors'
        world.loadAnchors(af)
        anc = world.verifyAnchors()
      } catch (error) { anc = { ok: true, checked: 0, sealed: 0, mismatches: [] } }
      // 【拓扑：声称 vs 实际】六闸判的是"世界自身一致"，判不了"这条知识像不像它自己说的结构"。
      //   结构词属于用户体系，所以映射从 `<dir>/_拓扑.json` 读；没有这份文件就不查。
      let topo = null
      try {
        const text = readTopologySpec(dir)
        if (text) {
          const tp = await import(wireModuleUrl('topology.mjs'))
          const spec = tp.parseClaims(text)
          if (spec) topo = tp.checkClaims(world.all(), spec)
        }
      } catch (error) { topo = null }
      return {
      ok: true,
      dir,
      实体: raw.length,
      // 地台不算知识：闸报的是"有几条知识进了世界"，不是"场景里画了几个方块"
      入世界: world.all().filter((e) => String((e && e.type) || '') !== 'plate').length,
      链: world.all().filter((e) => String((e && e.type) || '') !== 'plate')
        .reduce((n, e) => n + (e.links || []).length, 0),
        世界版本: world.worldVersion(),
        锚: anc ? { 校验: anc.checked, 封存: anc.sealed, 不符: anc.mismatches.length } : null,
        // 【别把"闸空"当"全验过"】实测现场：校验 2 / 封存 29 —— 31 个锚里只有 2 个还能复验。
        //   封存是压缩的代价（对应历史已折进基底），不是错误，但必须说出来。
        ...(anc && anc.sealed > 0
          ? { 锚说明: `${anc.checked + anc.sealed} 个锚里只有 ${anc.checked} 个在压缩后仍可复验，${anc.sealed} 个已封存（对应历史折进基底，不可再验）⟹「闸空」不等于「全程没被改过」` }
          : {}),
        ...(anc && !anc.ok ? { 锚不符明细: anc.mismatches.slice(0, 3) } : {}),
        ...(topo ? { 拓扑: { 检查: topo.checked, 违反: topo.violated.length, 明细: topo.violated.slice(0, 5) } } : {}),
        被规则拒: rejected.length,
        violated: res.violated.length + (anc && !anc.ok ? 1 : 0),
        闸: res.violated.map((v) => v.check + ': ' + String(v.detail || '').slice(0, 80)),
        ...(rejected.length ? { 被拒明细: rejected.slice(0, 5) } : {}),
      }
    },
  })

  // ---------------------------------------------------------------- 让 AI 决定「什么知识放在哪」
  // 两个工具是一对：query 只回结构（结论），place 照 AI 的意图落位。
  // 【分工的理由】AI 判断"该谁跟谁在一起"需要的是分布（谁多、谁散、什么没归类），
  //   不是 1060 个实体 id —— 那会把上下文撑爆，反而看不见结构。
  // 【内核不在这里】统计与写入都在 wire/semantic-layout.mjs（wireQueryPayload /
  //   wirePlacePayload）：m10 只能在 Node 里 import 纯模块，验不到写在工具里的逻辑。
  async function wireQueryExecute(args, exec) {
      const a = args || {}
      let dir = String(a.dir || '').trim()
      if (!dir) dir = wireWorldDir(ctx)   // 默认 = 世界文件夹，不是用户目录
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }

      // 2026-12-12 12号（谁动过）：读小汇总账（<2KB），不翻 _操作账.jsonl 原文。
      //   判据：一次调用答「谁动过、动了什么、几次、最后一次什么时候」。
      if (a.谁) {
        const p = join(dir, WIRE_OP_SUMMARY)
        let s = {}
        try { s = JSON.parse(readFileSync(p, 'utf8')) } catch (error) {
          return { ok: true, dir, 按人: [], 说明: '还没有汇总账（_操作账·汇总.json 不存在；旧行需一次性回填）' }
        }
        const 按人 = Object.entries(s).map(([名, v]) => ({
          名, 次数: v.次数, 动词: v.动词, 首: v.首, 末: v.末, 版本区间: v.版本,
        })).sort((x, y) => y.次数 - x.次数)
        return { ok: true, dir, 按人, 总条数: 按人.reduce((n, r) => n + r.次数, 0), 判据: '名字来自 _操作账 的 actor；小账 <2KB' }
      }

      let ex = null, sl = null, wd = null, dg = null, ax = null
      try {
        ex = await import(wireModuleUrl('extract.mjs'))
        sl = await import(wireModuleUrl('semantic-layout.mjs'))
        wd = await import(wireModuleUrl('world.mjs'))
        dg = await import(wireModuleUrl('digest.mjs'))
        // 语义坐标矩阵：空格子就是盲区（公理 L131–133「你缺哪一类」的可数形式）
        ax = await import(wireModuleUrl('axes.mjs'))
        // 读世界的那一端（07 四·补三「两个世界」的读侧）：文本侧说"能摆什么"，
        // 世界侧说"现在是什么"。两个都报，不许拿一边冒充另一边。
      } catch (error) {
        return { ok: false, error: 'wire modules failed to load: ' + ((error && error.message) || error) }
      }

      let raw = []
      try { raw = ex.extractFromDir(dir) } catch (error) {
        return { ok: false, error: dirError(dir, ctx) }
      }
      // 空目录也走同一个返回形状：调用方不该为了"这里没东西"维护第二条分支
      if (!raw.length) {
        const empty = {
          ok: true, dir, 实体: 0, 街区: [], 街区总数: 0, 未归类: 0, 链: 0, 标签样本: [],
          提示: '那个目录里没有 .md/.txt',
        }
        // 文本空了，世界不一定空（AI 直接 add 的实体抽不出来）—— 这条也得报
        let w0 = null
        try { w0 = placeWorldFor(dir, { world: wd }) } catch (error) { w0 = null }
        if (w0 && wd && dg) { empty.世界 = dg.worldDigest(w0) }
        return empty
      }
      // 【街区口径自动切换】有坐标标签 → 按用户给出的坐标铺；一条都没有 → 按目录兜底。
      //   为什么自动：07 的实测矛盾就是"place 报 5 个街区、query 报 6 个（目录数）"。
      //   有轴就必须用轴，否则 query 与 place 永远两套口径。
      const vocab = ax ? readAxisVocab(dir, ax.parseVocabulary) : null
      const coords = readAxisCoords(dir)
      // 【矩阵读世界，不读文本】否则被删成墓碑的实体仍在格子里计数 ——
      //   实测：清掉 22 条重复后，世界 183、文本 205，矩阵却还按 205 报。
      //   世界才是"里面有什么"的权威；文本只是它的来源。
      let axBasis = raw
      try {
        const wq = placeWorldFor(dir, { world: wd })
        // 地台不参与坐标矩阵：它不是知识，没有标签，也没有"该落在哪一格"这回事
        const inWorld = wq.all().filter((e) => String((e && e.type) || '') !== 'plate')
        if (inWorld.length) axBasis = inWorld
      } catch (error) { axBasis = raw }
      const axm = ax ? ax.matrix(axBasis, vocab, coords) : null
      const useAxes = !!(vocab && axm && axm.占用格子 > 0)
      const payload = sl.wireQueryPayload(raw, useAxes ? { 按坐标: true, vocab, coords } : {})
      if (!useAxes && axm) {
        payload.提示 = (payload.提示 ? payload.提示 + ' ｜ ' : '')
          + '这批知识还没有坐标（缺 <dir>/_坐标轴.json 词表 或 <dir>/_坐标.json 逐条坐标），街区暂按目录兜底；'
          + '补上之后会自动按坐标铺开，空格子会作为盲区报出来。'
      }
      // 【世界侧】读宿主世界（只读：placeWorldFor 只 load，不写盘、不重算布局）
      let world = null
      try { world = placeWorldFor(dir, { world: wd }) } catch (error) { world = null }
      if (world) {
        const d = dg.worldDigest(world)
        payload.世界 = d
        payload.对账 = dg.reconcile(raw, d)
      }
      // 【盲区】按用户坐标轴的填格情况：空格子 = "你缺哪一类"（交接单 #2 的原话）
      if (axm) payload.坐标 = axm
      // 【最近落位】落位账是独立旁账（压缩不折），所以这里一问就能答"上次重排是什么时候、
      //   动了多少条、跨度从多少变成多少"。没有这本账，人看到方块突然紧挨只能猜是不是 bug。
      try {
        const 最近 = readOps(dir, 3)
        if (最近.length) payload.最近落位 = 最近
      } catch (error) { /* 没有账本 = 正常（这个世界还没被 place 过） */ }
      // 【瘦身】默认压掉街区全列/坐标样本/对账说明（客户端根本不读这三块）。
      //   要看全量传 详细:true —— 那时返回一个字都不改的原 payload。
      const 回执 = { dir, ...(a.详细 === true ? payload : slimQuery(payload)) }
      // 【世界的自我介绍】任何 AI 想知道世界长什么样，第一反应就是查这个工具；
      //   那就让"第一次接触"和"被自我介绍"是同一个动作 —— 不用按钮、不用新对话框。
      //   每次都附（进程内标记是共享的，只附一次等于只递给第一个进来的）。
      //   【简模式】`简:true` 不附说明书 —— 已经是第 N 次查状态的人不需要再看一遍八件本事。
      //   实测（2026-12-10）：说明书约 1.5KB，占 wire_query 返回的一半以上；连查五次就是 7KB 白花。
      if (world) {
        if (a.简 === true) 回执.说明书 = '（已按 简:true 省略；要整份自我介绍就去掉这个参数）'
        else { try { 回执.说明书 = buildManual(world, dir) } catch (error) { void error } }
      }
      // 【一次多问】干活时常见"要同时知道三五件事"，一次一句就要三五次往返。
      //   `问` 支持用 | 或 ｜ 分隔，最多 5 句，返回按句分组。
      return 回执
  }

  // 按格列成员（2026-12-12 liebiao-1）：补"某格有哪几条"的只读出口；成员/格序/合计与 wire_query 街区表同实现同输入（extractFromDir+districtBands），入度＝world.list() 里 to==id 的链数。
  async function wireCellExecute(args, exec) {
      const a = args || {}
      let dir = String(a.dir || '').trim()
      if (!dir) dir = wireWorldDir(ctx)
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }
      let mods = null
      try {
        mods = {
          extract: await import(wireModuleUrl('extract.mjs')),
          sl: await import(wireModuleUrl('semantic-layout.mjs')),
          axes: await import(wireModuleUrl('axes.mjs')),
          world: await import(wireModuleUrl('world.mjs')),
        }
      } catch (error) {
        return { ok: false, error: 'wire modules failed to load: ' + ((error && error.message) || error) }
      }
      const vocab = readAxisVocab(dir, mods.axes.parseVocabulary)
      const coords = readAxisCoords(dir)
      if (!vocab) {
        return { ok: false, dir, op: '格', error: '没有 ' + WIRE_AXES_FILE + ' 词表，格序无从谈起（先把词表放进世界目录）' }
      }
      let 文本 = []
      try { 文本 = mods.extract.extractFromDir(dir) } catch (error) {
        return { ok: false, dir, op: '格', error: dirError(dir, ctx) }
      }
      // 2026-12-12 12号（口径统一）：计数与成员都从 cellTable 一处拿 ——
      //   原先这里与 量格、op:"格" 各拼一遍计数/合计/未归类，第三个入口就是第三遍。
      const 表 = mods.sl.cellTable(文本, { 按坐标: true, vocab, coords })
      const 计 = new Map(表.格.map((c) => [String(c.格), c.数量]))
      const 未归类 = 表.未归类
      const 合计 = 表.合计
      const 格 = String(a.格 || '').trim()

      // 不给 格 = 只回计数（70 格，词表声明序）—— 下一步要点哪一格，靠这张表
      if (!格) {
        const 表 = mods.axes.allCells(vocab).map((k) => ({ 格: k, 数量: 计.get(k) || 0 }))
        return {
          ok: true, dir, op: '格',
          格数: 表.length, 合计, 未归类,
          格: 表,
          说明: '数量 = wire_query 街区表同一口径（extractFromDir + districtBands 按坐标，不含未归类）；'
            + '要成员明细传 args.格（如 "连/认知"）',
        }
      }

      // 成员：同一个 cellTable 产出的，组件已是 {id, 标题}
      const byCell = new Map(表.格.map((c) => [String(c.格), c.成员]))
      const 已知 = new Set(mods.axes.allCells(vocab))
      if (!已知.has(格) && !byCell.has(格)) {
        return { ok: false, dir, op: '格', 格, error: '格不在词表里；不带 格 可看全部 ' + 已知.size + ' 格的计数' }
      }
      // 入度：世界侧口径（读不出来就报错，不拿 0 冒充）
      const 入 = new Map()
      // 【2026-12-13 lead7】口径里那两个数原来是硬编码字面量「632 对 770」，数据早变了还是照样印。
      //   改成同一次调用里数出来的两个数：文本层 合计+未归类、世界层 world.list() 计数。
      let 世界数 = 0
      try {
        const world = placeWorldFor(dir, { world: mods.world })
        for (const e of (world.list() || [])) {
          if (!e || e.removed) continue
          世界数 += 1
          for (const l of (e.links || [])) {
            const to = String(l.to != null ? l.to : l[0])
            入.set(to, (入.get(to) || 0) + 1)
          }
        }
      } catch (error) {
        return { ok: false, dir, op: '格', 格, error: '世界读不出来，入度不猜：' + ((error && error.message) || error) }
      }
      const limit = Number(a.limit) > 0 ? Math.floor(Number(a.limit)) : 80
      const list = (byCell.get(格) || []).map((e) => ({
        id: String(e.id || ''),
        标题: String(e.标题 != null ? e.标题 : ''),
        入度: 入.get(String(e.id || '')) || 0,
      }))
      return {
        ok: true, dir, op: '格',
        格, 数量: 计.get(格) || 0,
        成员: list.slice(0, limit),
        合计, 未归类,
        口径: '文本层（extractFromDir 抽出的 md 段）入格 ' + 合计 + ' ＋ 未归类 ' + 未归类 + '；入度取世界层 world.list() 共 ' + 世界数 + ' 个实体。两层数不同是常态，不是错',
        ...(list.length > limit ? { 截断: '只列了前 ' + limit + ' 条（共 ' + list.length + ' 条），加大 args.limit 可看全' } : {}),
        说明: '格与计数取 wire_query 街区表同一口径；入度数世界侧 world.list() 里 to == 该 id 的链数',
      }
  }

  // === PANDING-1 名出口 begin ===
  // 名→可读标题（2026-12-12 panding-1）：回退链固定 idmap→坐标名→日志首标签→无；日志按路径+mtime+size 进程缓存；只读三份文件。
  const 名缓存 = new Map()        // 日志绝对路径 → { mtimeMs, size, 表: Map(id → 首标签) }
  // 实体串的收尾引号：标题里可能带 \" 转义引号，见到未被反斜杠转义的 " 才算这一条结束
  function 句界(s, cap) {
      const n = Math.min(s.length, cap)
      for (let i = 0; i < n; i++) if (s[i] === '"' && s[i - 1] !== '\\') return i
      return n
  }
  function 日志标题索引(dir) {
      let 文件 = null
      for (const f of worldFileCandidates(dir)) {
        try { statSync(f); 文件 = f; break } catch (error) { /* 下一个候选 */ }
      }
      if (!文件) return { 表: new Map(), 文件: null, 缓存: false, 告警: '世界日志不存在（这个目录没有对应 .log）：' + String(dir) }
      let st = null
      try { st = statSync(文件) } catch (error) {
        return { 表: new Map(), 文件, 缓存: false, 告警: '日志 stat 失败：' + ((error && error.message) || error) }
      }
      const 旧 = 名缓存.get(文件)
      if (旧 && 旧.mtimeMs === st.mtimeMs && 旧.size === st.size) return { 表: 旧.表, 文件, 缓存: true, 告警: '' }
      let text = ''
      try { text = readFileSync(文件, 'utf8') } catch (error) {
        return { 表: new Map(), 文件, 缓存: false, 告警: '日志读取失败：' + ((error && error.message) || error) }
      }
      // 实体串形如 id=<id>|type=…|…|tags=首标签,别名,…|mat=… ；一条日志里同一 id 可能有多版，后写胜。
      // 切段用 id= 做界，再在段内找 |tags= —— 不依赖字段顺序（v/bbox 之间夹过别的字段）。
      const 表 = new Map()
      for (const 段 of text.split('id=')) {
        const body = 段.slice(0, 句界(段, 500))
        const bar = body.indexOf('|')
        if (bar <= 0) continue
        const id = body.slice(0, bar).trim()
        const at = body.indexOf('|tags=')
        if (!id || at < 0) continue
        const 尾 = body.slice(at + 6)
        const end = 尾.indexOf('|')
        const 首 = (end >= 0 ? 尾.slice(0, end) : 尾).split(',')[0].trim()
        if (首) 表.set(id, 首)
      }
      if (表.size) 名缓存.set(文件, { mtimeMs: st.mtimeMs, size: st.size, 表 })
      return { 表, 文件, 缓存: false, 告警: 表.size ? '' : '日志里没解析出 id=…|tags=…（0 条）' }
  }
  // 【2026-12-14 hitrate】把「名」的解析链抽成可复用函数：op=名 与 sf_命中率 共用同一份实现。
  //   不抽出来的话，命中率就只能自己再抄一遍回退链 ⟹ 两份口径迟早分叉，两边各说各话。
  //   建名索引 = 读三份文件＋世界日志（多花钱的那一半）；解析名 = 只查表（逐条便宜）。
  async function 建名索引(dir) {
      const 告警 = { idmap: '', 坐标名: '', 日志: '' }
      // 0) 文本层抽取（最强的一源，排在最前）：extractFromDir 本来就知道每个段的标题。
      //   2026-12-12 实测：只靠 idmap/坐标名/日志首标签，会给出「12号」「ok」这类**元数据当标题**；
      //   抽取层有真标题就用它，后面三源只是兜底。
      const 抽 = new Map()
      try {
        const ex = await import(wireModuleUrl('extract.mjs'))
        for (const e of (ex.extractFromDir(dir) || [])) {
          const t = e && e.title != null ? String(e.title).trim() : ''
          if (e && e.id && t) 抽.set(String(e.id), t)
        }
      } catch (error) { 告警.抽取 = dirError(dir, ctx) }
      // 1) _idmap.json：键是「文件名\u0000小标题」，值是实体 id，反查得到小标题
      const 图 = new Map()
      try {
        const raw = JSON.parse(readFileSync(join(dir, '_idmap.json'), 'utf8'))
        for (const [k, v] of Object.entries(raw || {})) {
          const i = String(k).indexOf('\u0000')
          const 名 = i >= 0 ? String(k).slice(i + 1) : ''
          if (名 && v) 图.set(String(v), 名)
        }
        if (!图.size) 告警.idmap = '_idmap.json 在，但没解析出「id→小标题」（0 条）'
      } catch (error) {
        告警.idmap = '读不到 _idmap.json：' + ((error && error.message) || error)
      }
      // 2) _坐标.json 第三字段 名:（只有少数条目带，比如 section-d0d823a0d36a → 名:只读是硬开关）
      const 坐 = new Map()
      let 坐标原始 = null
      try {
        坐标原始 = JSON.parse(readFileSync(join(dir, WIRE_COORDS_FILE), 'utf8'))
        for (const [k, v] of Object.entries(坐标原始 || {})) {
          if (!Array.isArray(v)) continue
          for (const f of v) {
            const s = String(f)
            if (s.startsWith('名:') && s.slice(2).trim()) 坐.set(String(k), s.slice(2).trim())
          }
        }
        if (!坐.size) 告警.坐标名 = WIRE_COORDS_FILE + ' 里没有 名: 字段（0 条）'
      } catch (error) {
        告警.坐标名 = '读不到 ' + WIRE_COORDS_FILE + '：' + ((error && error.message) || error)
      }
      // 3) 世界日志首标签（按文件+mtime+size 进程缓存，日志只扫一次）
      const 日 = 日志标题索引(dir)
      if (日.告警) 告警.日志 = 日.告警
      // 首标签兜底要防「元数据当标题」：ok / violated / 纯编号（12号、v3）这类一律不认。
      const 垃圾首标签 = (t) => !t || /^(ok|violated|done|true|false)$/i.test(t) || /^(v)?\d+(号|版|条)?$/i.test(t) || /[|,]/.test(t)
      const 日志名 = (id) => { const t = 日.表.get(id) || ''; return 垃圾首标签(t) ? '' : t }
      const 取 = (id) => (抽.get(id) || 图.get(id) || 坐.get(id) || 日志名(id) || '')
      const 测源 = (id) => (抽.has(id) ? '抽取' : (图.has(id) ? 'idmap' : (坐.has(id) ? '坐标名' : (日志名(id) ? '日志首标签' : '无'))))
      // 2026-12-12 12号：墓碑不报标题 —— 日志里能翻到旧首标签，但实体已经删了，报出来是骗人。
      //   实测：格长-3-2 / 格长-4-0 删掉之后 `名` 仍回「格场·我的格」。
      let 世名 = null
      try { 世名 = placeWorldFor(dir, { world: await import(wireModuleUrl('world.mjs')) }) } catch (error) { void error }
      const 生死 = (id) => {
        try {
          const e = 世名 && 世名.get(String(id))
          if (!e) return '无'
          return e.removed ? '已删' : '活'
        } catch (error) { return '无' }
      }
      return { dir, 告警, 抽, 图, 坐, 日, 坐标原始, 取, 测源, 生死 }
  }
  // 单条解析：与 op=名 逐条结果同形（id / 标题 / 来源；墓碑多一个 状态）。
  //   解析不出来就 标题:'' 来源:'无' —— 不许编名字。
  function 解析名(名索, id) {
      const 态 = 名索.生死(id)
      if (态 === '已删') return { id, 标题: '', 来源: '已删', 状态: '已删（墓碑仍在，可 wire_revert 找回）' }
      return { id, 标题: 名索.取(id), 来源: 名索.测源(id) }
  }
  async function wireNameExecute(args, exec) {
      const a = args || {}
      let dir = String(a.dir || '').trim()
      if (!dir) dir = wireWorldDir(ctx)
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }
      const 索 = await 建名索引(dir)
      const { 告警, 日, 坐标原始, 取 } = 索
      // 不给 ids = 概览，别把 910 条全吐出来
      if (!Array.isArray(a.ids)) {
        const 全 = new Set([...Object.keys(坐标原始 || {}), ...日.表.keys()])
        // 字面中文键本身就叫名字（不是 id），概览里算「有标题」；回退链只服务 id，不改顺序
        const 字面名 = (id) => !/^(section|doc)-[0-9a-f]{6,}$/.test(id)
        let 有 = 0
        for (const id of 全) if (字面名(id) || 取(id)) 有++
        return {
          ok: true, dir, op: '名',
          总实体: 全.size, 有标题: 有, 无标题: 全.size - 有,
          缓存: 日.缓存, 来源告警: 告警,
          说明: '总实体 = _坐标.json 键 ∪ 世界日志实体；有标题 = 字面中文键 或 回退链命中。逐条标题传 args.ids',
        }
      }
      const ids = a.ids.map((x) => String(x == null ? '' : x).trim()).filter(Boolean)
      // 逐条走 解析名（= sf_命中率 用的同一个函数，不再各写一套）
      const 结果 = ids.map((id) => 解析名(索, id))
      const 缺列表 = 结果.filter((r) => !r.标题).map((r) => r.id)
      return {
        ok: true, dir, op: '名',
        命中: 结果.length - 缺列表.length, 缺: 缺列表.length,
        已删: 结果.filter((r) => r.来源 === '已删').length,
        结果, 缺列表,
        缓存: 日.缓存, 来源告警: 告警,
      }
  }
  // 【2026-12-14 hitrate】壳网命中率：把「壳网能不能把 id 叫出名字」变成一个自动能跑的数。
  //   严格只读：不写世界、不写文件、不重载；回执只回数，不回标题正文（字节数不许随标题长度涨）。
  //   抽样口径固定：world.list() 过滤 removed 后等距取（stride = floor(总数/抽样)）—— 不随机、不带种子。
  //   解析口径固定：逐条走 解析名（= op=名 用的同一个函数），解析不出来记「无」，不编名字。
  async function hitrateExecute(args) {
      const a = args || {}
      let dir = String(a.dir || '').trim()
      if (!dir) dir = wireWorldDir(ctx)
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }
      let wm = null
      try { wm = await import(wireModuleUrl('world.mjs')) } catch (error) {
        return { ok: false, dir, error: '世界读不出来: ' + ((error && error.message) || error) }
      }
      const world = placeWorldFor(dir, { world: wm })
      const 活 = (world.list() || []).filter((e) => e && !e.removed)
      const 总 = 活.length
      const 要 = Math.max(1, Math.min(200, Math.floor(Number(a['抽样']) > 0 ? Number(a['抽样']) : 40)))
      if (!总) {
        return { ok: true, dir, 总数: 0, 抽样: 0, 命中: 0, 缺: 0, 命中率: 0, 来源分布: {}, 缺样本: [], 说明: '世界里没有活实体' }
      }
      const stride = Math.max(1, Math.floor(总 / 要))
      const ids = []
      for (let i = 0; i < 总 && ids.length < 要; i += stride) ids.push(String(活[i].id))
      const 名索 = await 建名索引(dir)
      const 来源分布 = {}
      let 命中 = 0
      const 缺样本 = []
      for (const id of ids) {
        const r = 解析名(名索, id)
        const 源 = String(r.来源 || '无')
        来源分布[源] = (来源分布[源] || 0) + 1
        if (r.标题) 命中 += 1
        else if (缺样本.length < 5) 缺样本.push(id)
      }
      const n = ids.length
      return {
        ok: true, dir, 总数: 总, 抽样: n, 命中, 缺: n - 命中,
        命中率: n ? Math.round((命中 / n) * 100) : 0,
        来源分布, 缺样本, 步长: stride,
        口径: '实体取 world.list() 过滤 removed；等距抽样 stride=' + stride
          + '；标题解析＝op=名 同一函数（抽取→idmap→坐标名→日志首标签，解析不出记「无」，不编名字）',
        来源告警: 名索.告警,
      }
  }
  try {
    ctx.tools.register({
      name: 'sf_hitrate',
      description: '壳网命中率（严格只读）：把世界 world.list() 过滤 removed 后等距抽样 N 个实体 id，逐个走 `wire op=名` 的同一套标题解析（…',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '世界存档目录，默认工作区' },
          抽样: { type: 'number', description: '抽样条数，默认 40，上限 200' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) { return await hitrateExecute(args) },
    })
  } catch (error) { /* 注册不上不影响主功能 */ }
  // === PANDING-1 名出口 end ===

  // 完成度（2026-12-12 12号）：九项相对档 ▮▮▮▯▯ 不给绝对数；每项判据是世界里的可数影子，改门槛＝改判据要进编年史。
  async function wireProgressExecute(args, exec) {
    const a = args || {}
    let dir = String(a.dir || '').trim()
    if (!dir) dir = wireWorldDir(ctx)
    if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }
    let wm = null
    try { wm = await import(wireModuleUrl('world.mjs')) } catch (error) { return { ok: false, dir, op: '完成度', error: '世界读不出来: ' + ((error && error.message) || error) } }
    const world = placeWorldFor(dir, { world: wm })
    const 活 = world.list().filter((e) => e && !e.removed)
    const 标 = (e) => (Array.isArray(e.tags) ? e.tags : []).map(String)
    const 计 = (fn) => 活.filter(fn).length
    let 程序 = 0
    try { 程序 = readdirSync(join(dir, 'progs')).filter((f) => /\.wu$/i.test(f)).length } catch (error) { void error }
    const 盒子 = 计((e) => 标(e).includes('程序盒子'))
    const 有主 = 计((e) => 标(e).some((t) => /^程序[:：]/.test(t)))
    let 链 = 0
    for (const e of 活) 链 += Array.isArray(e.links) ? e.links.length : 0
    let 坐标 = 0
    try { 坐标 = Object.keys(JSON.parse(readFileSync(join(dir, WIRE_COORDS_FILE), 'utf8')) || {}).length } catch (error) { void error }
    // 2026-12-12 12号：数量≠成熟，该项改里程碑证据（每档一条可数证据）；档5 看 _触发记录.jsonl ≥2 行且最近 90 分钟内。
    const 节奏 = { 行: 0, 最近: '', ok: false }
    try {
      const rows = readFileSync(join(dir, '_触发记录.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean)
      节奏.行 = rows.length
      const last = JSON.parse(rows[rows.length - 1])
      节奏.最近 = String((last && last.at) || '')
      const age = Date.now() - Date.parse(节奏.最近)
      节奏.ok = rows.length >= 2 && Number.isFinite(age) && age >= 0 && age < 90 * 60 * 1000
    } catch (error) { void error }
    const 里程碑 = [
      { 档: 1, 名: '能跑', 证据: 'progs/*.wu 有程序且能被 run/call 执行', ok: 程序 > 0 },
      { 档: 2, 名: '能写回', 证据: 'run 写回把结果落成实体标签（状态: 存在）', ok: 计((e) => 标(e).some((t) => /^状态[:：]/.test(t))) > 0 },
      { 档: 3, 名: '能生灭分代', 证据: '生成的孩子带 代:/祖: 标签', ok: 计((e) => 标(e).some((t) => /^代[:：]/.test(t))) > 0 },
      { 档: 4, 名: '程序即资产', 证据: '实体自身带 程序码:，文件缺失仍可跑', ok: 计((e) => 标(e).some((t) => /^程序码\s*[:：]/.test(t))) > 0 },
      { 档: 5, 名: '世界自己按节奏跑', 证据: '_触发记录.jsonl 有 ' + 节奏.行 + ' 行、最近一条 ' + (节奏.最近 || '（无）') + '（判据：≥2 行且 90 分钟内）', ok: 节奏.ok },
    ]
    // 九项：名字与"影子量"——门槛都写成 [过1档, 过2档, 过3档, 过4档, 过5档]
    // 2026-12-12 12号：**九项以 manual.mjs 的「核心本事」为准，不许我自己另立名目**
    //   （先前我擅自换成了「程序即资产」「链与关系」，把诊断体系挤掉了 —— 那是改判据，不是改进度）。
    const 项 = [
      { 名: '世界内插件系统', 值: 计((e) => 标(e).some((t) => /^功能·/.test(t))), 影: '带 功能· 的实体数', 门槛: [1, 5, 10, 20, 40] },
      { 名: '诊断系统', 值: 计((e) => 标(e).some((t) => /诊断|证型|医案/.test(t))), 影: '带 诊断/证型/医案 的实体数', 门槛: [1, 5, 10, 20, 40] },
      { 名: '世界内编程', 里程碑, 影: '里程碑证据（不是程序数）' },
      { 名: '三维线框世界', 值: 活.length, 影: '活实体数', 门槛: [50, 200, 400, 800, 1600] },
      { 名: '位置派生', 值: 坐标, 影: '_坐标.json 键数', 门槛: [50, 200, 400, 800, 1500] },
      { 名: '墓园', 值: 计((e) => 标(e).some((t) => t === '碑' || t === '墓园')), 影: '碑/墓园实体数', 门槛: [1, 3, 6, 10, 20] },
      { 名: '壳网记忆', 值: 计((e) => 标(e).some((t) => /^记忆|^壳网/.test(t))), 影: '记忆类实体数', 门槛: [1, 5, 10, 20, 40] },
      // 出厂种子随**包**发，不在世界目录：数是插件包里的 wire/seed/*.md 的二级标题
      //   （2026-12-12 实测 `出厂·140条.md` 正好 140 条）。文件加了就自动涨，没人报数。
      { 名: '出厂种子', 值: (() => {
        let n = 0
        try {
          const 种dir = fileURLToPath(new URL('./wire/seed/', import.meta.url))
          for (const f of readdirSync(种dir)) {
            if (!/\.md$/i.test(f)) continue
            const t = readFileSync(join(种dir, f), 'utf8')
            n += (t.match(/^##\s+/gm) || []).length
          }
        } catch (error) { void error }
        return n
      })(), 影: '插件包 wire/seed/*.md 的二级标题数（自动数）', 门槛: [10, 40, 80, 140, 280] },
      { 名: '派活工程', 值: (() => {
        let n = 0
        // 派活账在工作区根（历史位置），不在世界目录；两处都找，先世界后根。
        for (const p of [join(dir, 'progs', '_派活账.jsonl'), join(dir, '_派活账.jsonl'), join(resolve(dir, '..'), '_派活账.jsonl')]) {
          try { n = readFileSync(p, 'utf8').split(/\r?\n/).filter(Boolean).length; break } catch (error) { void error }
        }
        return n
      })(), 影: '_派活账.jsonl 行数', 门槛: [1, 5, 15, 40, 100] },
    ]
    const 档 = (v, 门) => 门.reduce((n, t) => n + (v >= t ? 1 : 0), 0)
    // 默认只给相对档：绝对值会让人去比大小，这一支要回答的是"该不该现在补"。
    const 细 = a.详细 === true
    const 表 = 项.map((x) => {
      if (x.里程碑) {
        const d = x.里程碑.filter((m) => m.ok).length
        const 缺 = x.里程碑.find((m) => !m.ok)
        return {
          名: x.名, 档: d, 条: '▮'.repeat(d) + '▯'.repeat(5 - d), 口径: '里程碑',
          缺哪一档: 缺 ? 缺.名 + '（' + 缺.证据 + '）' : null,
          ...(细 ? { 里程碑: x.里程碑.map((m) => ({ 档: m.档, 名: m.名, 到: m.ok })) } : {}),
        }
      }
      const d = 档(x.值, x.门槛)
      return {
        名: x.名, 档: d, 条: '▮'.repeat(d) + '▯'.repeat(5 - d), 口径: '数量估',
        ...(细 ? { 影: x.影, 值: x.值, 到下一档还差: d >= 5 ? 0 : Math.max(0, x.门槛[d] - x.值) } : {}),
      }
    })
    const 短板 = 表.filter((x) => x.档 <= 1).map((x) => x.名)
    return {
      ok: true, dir, op: '完成度',
      九项: 表,
      短板,
      判: 短板.length ? ('该先补：' + 短板.join('、')) : '九项都过了最低档',
      说明: '口径分两种：里程碑（每档要有可数证据，缺哪档直接点名）与数量估（过门槛个数）。'
        + '里程碑只看**当前状态**——演示块删了、证据不在，就按没到算，它记不住历史。',
    }
  }

  // 落位：AI 给意图（groups 的键序就是摆放顺序），代码执行，每个位置变化都留 delta。
  const disposeWirePlace = ctx.tools.register({
    name: 'wire_place',
    description:
        'Decide where knowledge goes, then write it into the world. '
        // 【必经点焊指针】place 是最危险的动词（全量重排），而"动世界前该看哪份文档"是上一轮流过血的坑：
        //   资源明明都在，接手的人不知道 = 等于没有。所以把资源地图写进描述本身，每次选这个工具都会看见。
        + '⚠ 高危（全量重排）：动手前先看资源地图 工作区根/创世大陆-交接/知识显形模块/目录·这个文件夹里有什么.md '
        + '与 知识大陆/建世界·攻略.md；并且先跑一次 预演:true 看会动多少条。'
      + 'groups: { districtName: [entity id or directory prefix] } — the KEY ORDER of groups is the '
      + 'placement order; anything you leave out lands in 未归类, always last. '
      + 'Runs layoutBySemantics, then writes every position change through world.update(id, {bbox}) so each '
      + 'move leaves a delta (never by mutating objects). Same groups twice → positions unchanged '
      + '(idempotent, checksum stays). Afterwards all six checkers run and violations are reported honestly; '
      + 'they do NOT block the write. Call wire_query first to see the structure you are deciding about.\n'
      + '--- fixed band (2026-12-12) ---\n'
      + 'Entities the semantic grid can never lay out (no .md source: 区·固定 graveyard/assistants/steles and '
      + 'wire_add-ed sections, reported as 布局外实体) are now laid by fixedBand to the RIGHT of the main layout '
      + '(x0 = main maxX + 2×street, same z origin) with the SAME rule as a district: ceil(sqrt(n)) columns, '
      + 'cell = max side + max(alley, round(10/sqrt(n))). A full re-layout writes their bbox (they are no longer '
      + 'frozen at hand-given coordinates); 只新增:true and 只动一格 keep the old "do not touch anything existing" '
      + 'semantics. The receipt carries 固定区: {数, 跨度:[W,D], 起x}.\n'
      + '--- cost (read before placing) ---\n'
      + 'A placement rewrites positions for EVERY entity it touches: one bbox delta + one version delta each, '
      + 'so a 200-entity re-placement moves the world version by ~400. Placement is the most expensive verb in '
      + 'this world — re-placing to change one district costs the whole world. To move/edit ONE thing use '
      + 'wire_update instead. Compaction is automatic, so the log will not grow forever, but the writes still happen.\n'
      + '--- units ---\n'
      + 'bbox = [minX,minY,minZ,w,h,d] in INTEGER cells, y=0. w=d (2..6) and h (2..24) are decided by code: '
      + 'footprint from title/link count, height from in-degree and age. You cannot set h directly — it is '
      + 'recomputed on every write. District spacing is also code: alley = max(2, round(10/sqrt(n))), so '
      + 'crowded districts are packed tighter by rule, not by choice.',
    parameters: {
      type: 'object',
      properties: {
        groups: {
          type: 'object',
          additionalProperties: true,
          description: 'District name → array of entity ids or directory prefixes. Key order = placement…',
        },
        cols: { type: 'number', description: 'Explicit columns per district (default: 8 is a floor, widened so districts stay…'},
        街宽: { type: 'number', description: 'Street width between districts (default 6)' },
        地台: { type: 'boolean', description: '纯视觉开关，默认关（UI 最后做）。true = 给每个占用格铺一块地板实体，好看但会给世界凭空加 N 条实体、每次落位多一倍写入；false 或不给 = 不铺…'},
        按坐标: { type: 'boolean', description: 'true = 按 <dir>/_坐标.json 的语义坐标铺开；无词表则回退目录分组。' },
        预演: { type: 'boolean', description: 'true = 只算不写：返回会动几条、会新增几条、样例前后坐标，版本与 checksum 都不变。落位是**全量重排**（加 3 条也可能动一百多条），先预演再…'},
        只新增: { type: 'boolean', description: 'true = 只为世界里**还不存在**的实体算并写 bbox；已有实体的 bbox / 高度 / 街区归属一条都不动。加一块碑、补一段新知识就用它（历史事故：…'},
        格: { type: 'string', description: '只动这一格，例如 "晶/认知"（按坐标分组里的街区名，wire_query 的街区表可见）。布局仍按全集算（格子才是真格子），但只把这一格实体的 bbox 写回…'},
        目标跨度: { type: 'array', items: { type: 'number' }, description: '2026-12-12：铺满画布。[宽,深] → 块距等比放大到刚好占满（只放大、不缩小，倍率封顶 6 倍）。不给＝只按内容算（旧行为）。配合 预演:true 先…'},
        确认: { type: 'boolean', description: '高危动词闸：不给 预演:true 就是真写，真写必须带 确认:true（只认布尔 true）。只读世界（_世界身份.json 只读:true）连这个也过不去' },
        维护: { type: 'boolean', description: '维护模式：确认这是清墓碑/整片重建/迁移，允许越过「保存前闸」和「免疫闸」的内容下限。回执带 豁免:true，并落一条 _安全日志.jsonl。不做维护就不要传' },
        dir: { type: 'string', description: 'Directory to read; defaults to the current workspace' },
      },
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      let dir = String(a.dir || '').trim()
      if (!dir) dir = wireWorldDir(ctx)   // 默认 = 世界文件夹，不是用户目录
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }
      // 【身份闸·第一行】必须在动任何东西之前：不给 预演:true 就是真写，真写要 确认:true。
      const gatePlace = assertWritable(dir, 'wire_place', a)
      if (gatePlace) return gatePlace

      // 【先判 groups 的形状】数组/字符串当 groups 传进来会让 Object.keys 走出意料之外的分区，
      //   而那种错误在输出里表现为"街区少了一半"，很难反查到入参。这里直接拒。
      const groups = a.groups
      if (groups !== undefined && groups !== null
        && (typeof groups !== 'object' || Array.isArray(groups))) {
        return { ok: false, error: 'groups 必须是 { 街区名: [实体id或目录前缀] }' }
      }

      let mods = null
      try {
        mods = {
          extract: await import(wireModuleUrl('extract.mjs')),
          world: await import(wireModuleUrl('world.mjs')),
          checkers: await import(wireModuleUrl('checkers.mjs')),
          semantic: await import(wireModuleUrl('semantic-layout.mjs')),
        }
      } catch (error) {
        return { ok: false, error: 'wire modules failed to load: ' + ((error && error.message) || error) }
      }

      let raw = []
      try { raw = mods.extract.extractFromDir(dir) } catch (error) {
        return { ok: false, error: dirError(dir, ctx) }
      }
      // doc 级实体只是文件名（H1），不是知识；世界背后只有一个文件夹，不该留一堆容器。
      raw = raw.filter((e) => e && String(e.type) !== 'doc')
      // 【指向 doc 的链必须一并摘掉】doc 实体在上一步被过滤掉了，段里却还留着 `→ doc-xxx` 的链，
      //   于是"应连而实断"规则拒掉整条写入（2026-12-11 现场：新加一节 md，只新增报 rule_violated）。
      //   doc 不是知识、不该有实体，指向它的链就永远不可能成立 —— 在入口处摘掉，而不是等规则拒。
      raw = raw.map((e) => {
        const ls = Array.isArray(e.links) ? e.links : []
        const 留 = ls.filter((l) => !String(l && (l.to !== undefined ? l.to : l[0]) || '').startsWith('doc-'))
        return 留.length === ls.length ? e : { ...e, links: 留 }
      })
      if (!raw.length) {
        return { ok: true, dir, 实体: 0, 应用: 0, 新增: 0, 未变: 0, 街区: 0, 宽深比: 0, 未归类: 0, 违反: [], note: 'no .md/.txt found there' }
      }

      // 【成条检查 · 只报不拦】世界有四道筛子：①形态合格 ②内容成条 ③过六闸 ④不被规则拒。
      //   ③④在机器里跑，①②只写在文档里 —— 结果就是"随便放什么知识都能落地"。
      //   实测（2026-12-10）：308 段里 162 段缺段（缺边界 140、缺判据 129），照样全进来了。
      //   先只报：一上来就拦会把写法不同的合格内容一起判死，那是用过期/过严的尺子误杀。
      let 成条检查 = null
      try {
        const fp = await import(wireModuleUrl('five-parts.mjs'))
        // 【默认只给三个数】2026-12-11 陌生代理的原话：这一整坨（398 段、缺项统计、201 段未列）
        //   它只要 新增/动了/过闸。默认瘦成一行摘要；要明细传 详细:true。
        const 全 = fp.checkSections(dir, { limit: 8 })
        成条检查 = a['详细'] === true ? 全 : {
          段数: 全.段数, 成条: 全.成条, 未成条: 全.未成条,
          说明: '只报不拦（形态/内容筛子）。要看缺项统计与样例，传 详细:true',
        }
      } catch (error) { void error }

      // 没给的参数就真的不给：layoutBySemantics 的默认值只在"没给"时才走（显式值不许被悄悄改掉）
      const opts = { checkers: mods.checkers }
      if (groups && typeof groups === 'object') opts.groups = groups
      if (Number.isFinite(Number(a.cols))) opts.cols = Number(a.cols)
      if (Number.isFinite(Number(a.街宽))) opts.街宽 = Number(a.街宽)
      // 【布局守门人】意见箱第 3 条：传个街宽就能一次改掉整片形状，纪律只写在文档里，没人拦。
      //   形状参数（cols / 街宽）跟上一版的落位账比：变了就要求 维护:true —— 这不是"不许改"，
      //   是"改形状这件事必须被写出来"。没说 维护 就拒，回执里给出上一版参数，让人看清差多少。
      if (opts.cols !== undefined || opts.街宽 !== undefined) {
        let 上次 = null
        try {
          const 行s = readFileSync(join(dir, WIRE_OP_LEDGER), 'utf8').split(/\r?\n/).filter(Boolean)
          for (let i = 行s.length - 1; i >= 0; i -= 1) {
            const 条 = JSON.parse(行s[i])
            if (条 && 条.参数) { 上次 = 条.参数; break }
          }
        } catch (error) { 上次 = null }
        // 【null 也算一个值】上一版没传 街宽（= 用默认）而这一版传了 12，那本来就是换了一套形状；
        //   第一版守卫拿 null 当"没法比较"跳过，于是它永远不响（预演实测：传 街宽:12 照样放过）。
        const 值 = (x) => (x === undefined || x === null ? null : Number(x))
        const 形状变了 = !!上次 && (值(上次.cols) !== 值(opts.cols) || 值(上次.街宽) !== 值(opts.街宽))
        // 预演必须放过：它是"先看跨度差多少"的那一步，不写盘。挡住预演等于逼人闭眼改形状。
        if (形状变了 && a.维护 !== true && a.预演 !== true) {
          return {
            ok: false, dir, error: 'layout_shape_change_needs_maintenance',
            原因: '这次改了形状参数，而上一版用的是另一套',
            这次: { cols: opts.cols === undefined ? null : opts.cols, 街宽: opts.街宽 === undefined ? null : opts.街宽 },
            上一版: { cols: 上次.cols === undefined ? null : 上次.cols, 街宽: 上次.街宽 === undefined ? null : 上次.街宽 },
            怎么办: '先 wire_place {预演:true} 看跨度差多少；确认要改形状就带 维护:true 再来（会进 _安全日志.jsonl）',
          }
        }
      }
      if (a.预演 === true) opts.预演 = true
      // 【只新增】加一块碑 / 补一段新知识，不该把整面墙重砌。
      if (a.只新增 === true) opts.只新增 = true
      // 【只动一格】不给这个，挪一格就得跑全量重排（实测会动 361/361）。
      if (typeof a.格 === 'string' && a.格.trim()) opts.格 = a.格.trim()
      // 2026-12-12 12号（铺满）：世界面积是既定画布，块距只按内容算会把知识挤在一角。
      //   给 目标跨度:[宽,深] → 布局等比放大块距铺满（只放大，倍率封顶 6）。
      if (Array.isArray(a.目标跨度) && a.目标跨度.length === 2) {
        const 跨 = a.目标跨度.map(Number)
        if (跨.every((n) => Number.isFinite(n) && n > 0)) opts.目标跨度 = 跨
      }
      // 按语义坐标铺：坐标由用户数据给出（插件里没有任何轴名），格子由代码算。
      // AI 显式给了 groups 时坐标让位 —— 默认不是强制。
      let axMod = null          // 地台要按格子算，得留着这个模块
      if (a['按坐标'] === true) {
        opts.按坐标 = true
        // 词表从用户数据读（插件不含任何轴名）；没有词表就当没按坐标
        try {
          axMod = await import(wireModuleUrl('axes.mjs'))
          const vocab = readAxisVocab(dir, axMod.parseVocabulary)
          if (vocab) { opts.vocab = vocab; const coords = readAxisCoords(dir); if (coords) opts.coords = coords }
          else delete opts.按坐标
        } catch (error) { delete opts.按坐标 }
      }

      const world = placeWorldFor(dir, mods)
      // 【拒绝空世界覆盖有内容的日志】本地模型/脚本在新进程里误 place 过一次：
      //   内存是空的、日志里有 134 条链，结果 save 把世界打回 865（2026-12-10）。
      //   这里宁可拒绝，也不让“空”去盖“满”。
      try { if (typeof world.setActor === 'function') world.setActor(actorOf(exec, dir)) } catch (error) { void error }
      if (world.all().length === 0) {
        try {
          const lf = worldFileFor(dir)
          if (existsSync(lf) && statSync(lf).size > 0) {
            return {
              ok: false, dir, error: '内存里世界是空的，但日志有内容：拒绝 place 覆盖',
              日志: lf, 建议: '先重载插件 / 核对 ' + lf + '.bak-prev，再决定要不要重建',
            }
          }
        } catch (error) { /* 读不到日志就按空世界走 */ }
      }
      // 【改前账】place 是全量重排：会把整片世界按新布局重写一遍（不是只摆你点名的那几条）。
      //   不给这本账，AI 就看不见"我只想摆 3 条，结果整个世界被重建了"——
      //   实测就这样把 66 个墓碑折成 0 而无人发觉（另见 world.mjs 里 removedIds 的修复）。
      // 【改前账 · 加跨度】只报实体数和墓碑数看不出"整片被压扁了"：
      //   703×703 → 330×602 那一次，实体数和墓碑数都正常，形状全变了。
      //   跨度和条数一起给，人才看得出眼前这是"一次重排"而不是"几条微调"。
      const beforeSpan = spanOf(world)
      const beforeBoxes = boxMapOf(world)
      const beforePlace = {
        实体: (world.list() || []).filter((e) => e && !e.removed).length,
        墓碑: world.tombstones(),
        版本: world.worldVersion(),
        基底: (() => { try { const b = world.base(); return b ? b.seq : null } catch (error) { return null } })(),
        跨度: beforeSpan.跨度,
        跨度条数: beforeSpan.条数,
      }
      // 【写前闸快照】2026-12-11 陌生代理的原话："过闸 false 只报违反项、不告诉我这是前人还是自己造成的"，
      //   它为了查这个花掉了数分钟。做法：动手前先跑一次六闸，写完了再减一次 ——
      //   交集＝前人留的（不关你事），差集＝这次写出来的（你要负责）。
      const 前闸 = (mods.checkers && typeof mods.checkers.runAll === 'function')
        ? (mods.checkers.runAll(world).violated || []) : []
      const payload = mods.semantic.wirePlacePayload(world, raw, opts)
      // 【错误必须就地停】2026-12-11 实测：传了个不存在的格名，placeWorld 回 {ok:false, error:'cell_not_found'}，
      //   但这里只认 payload.预演，错误对象没这个字段 ⟹ 继续往下跑「按入度重算高度」并落盘，
      //   结果报着错把 64 条 bbox 写进了世界（版本 +191，长高 8／变矮 56）。
      //   闸门放在预演判断之前：布局层说失败，就一格都不许动。
      if (payload && payload.ok === false) {
        wireActiveDir = dir
        return { dir, ...payload, ...(成条检查 ? { 成条检查 } : {}), 已存盘: false, 世界版本: world.worldVersion() }
      }
      // 预演到此为止：不重算高度、不铺地台、不存盘 —— 连文件都不碰。
      //   （第一版没在这里停，虽然版本号没变，但 persistWireWorld 还是把同一份状态写回了文件。）
      if (payload.预演 === true) {
        wireActiveDir = dir
        return {
          dir, ...payload,
          ...(成条检查 ? { 成条检查 } : {}),
          // 【口径提醒】`未归类` 这个字段名会骗人：它不是"没有坐标的实体数"。
          //   实测（2026-12-10）：我给 12 条补了坐标，它只从 24 降到 22，而直接比 md 标题与
          //   _坐标.json 得到的真实缺口是 146→134。改坐标之前先读这句，别拿它当验收数字。
          未归类口径: '未归类 ≠ 没坐标：它只统计"连兜底分组都进不去"的实体；要数真实缺口，'
            + '直接比 md 的 ## 标题与 _坐标.json 的键。',
          世界版本: world.worldVersion(), checksum: world.checksum(),
          已存盘: false,
        }
      }
      // 【界面以后显示这片】AI 指定了哪片大陆，界面就显示哪片 ——
      //   不再"扫整个工作区"，也不需要在 URL 里手动传 dir。
      wireActiveDir = dir
      // 铺完按世界入度重算高度（世界里可能已经有 AI 早就写好的关系）
      // 【只新增时必须跳过】h 是由入度推出的、每次写入都重算 —— 对已有实体重算 h 就是改它的 bbox，
      //   与"已有实体一律不动"直接冲突（会凭空产生一批 bbox delta，等于把 只新增 变成假修）。
      // 【只动一格也必须跳过 regrow】实测 2026-12-11：只落 晶/认知（应用 75），
      //   回执却写 动了 130 —— 多的 55 条是 regrowByInDegree 给全世界重算高度造成的，
      //   别的格被凭空改写 ⟹ "其余一格不动"当场破功。高度是按入度派生的量，要全量重排时再算。
      const regrow = (opts.只新增 === true || (typeof opts.格 === 'string' && opts.格.trim()))
        ? { grown: 0, shrunk: 0, 跳过: opts.只新增 === true ? '只新增：不重算已有实体的高度' : '只动一格：不重算别格的高度' }
        : regrowByInDegree(world, mods.extract)
      // 【地台】让"哪一格有东西、哪一格是洞"看得见。
      //   只在坐标模式下铺（目录兜底没有格子可铺）；地台不是知识，所有计数都排除它。
      //   默认关闭：UI 最后做（见 upsertCellPlates 里的注释）。要看得见就 地台:true。
      opts.地台 = a.地台 === true
      const plate = upsertCellPlates(world, opts, axMod)
      // 【必须落盘】否则插件一重载，AI 摆的位置全丢（实测过一次：438 → 146）。
      //   过闸走 save 的 validate：世界里还有违反就不写盘，宁可这次白摆也不留下脏世界。
      //
      // 【2026-12-09 性能体检：六闸原来跑了两遍/三遍】
      //   实测（perf-wire）：place 里 semantic-layout 已 runAll 一次，这里又把 runAll 传给 save
      //   → save 的 validate 再跑一次 → 而六闸里 chk_replay_rollback 要**把整本日志重写再读回**，
      //   占六闸耗时的 76%。205 实体时省 ~3.8 ms；日志一长按比例放大（54 MB 时单次重放 903 ms）。
      //   修法：只算一次，把**结果**闭包成 validate 传下去 —— 语义完全不变（该拒还是拒），
      //   只是不再重算。跑完还能直接把它当"这一次的闸报表"复用。
      const gateOnce = mods.checkers ? mods.checkers.runAll(world) : null
      const saved = persistWireWorld(dir, world, gateOnce ? (() => gateOnce) : null, Object.assign({}, a, { 是place: true }))
      // 【落位留账】这一笔必须写：place 的幅度（动了多少条 bbox、跨度从多少变成多少、是哪种布局）
      //   不能只活在这次回执里 —— 下次有人看到"方块突然紧挨"时，账本要比 700 条 delta 好查。
      const afterSpan = spanOf(world)
      const 动了几条 = movedBetween(beforeBoxes, boxMapOf(world))
      const 布局 = layoutKindOf(opts, groups)
      // 【回执警告】会动超过半数 = 这一次是"推翻重砌"，不是"微调"。
      //   2026-12-10 的现场：有人只为立一块碑跑 place，回执只写"应用 N 条"，
      //   于是没人意识到整片棋盘被压掉了（581×429 → 327×489）。警告必须出现在回执里。
      const 现有条数 = (world.list() || []).filter((e) => e && !e.removed).length
      const 落位警告 = (!opts.只新增 && 现有条数 > 0 && 动了几条 > 现有条数 / 2)
        ? '⚠ 这是全量重排（会动 ' + 动了几条 + '/' + 现有条数 + ' 条），会覆盖现有布局；只想加东西请用 只新增:true'
        : null
      const 已记账 = noteOp(dir, {
        动词: 'wire_place', 模式: 布局 + (opts.只新增 === true ? ' · 只新增' : ' · 全量'),
        新增: Number(payload && payload.新增) || 0, 会动: 动了几条,
        跨度前: beforeSpan.跨度, 跨度后: afterSpan.跨度,
        actor: String(a.actor || a.__actor || 'ai'),
        参数: { cols: Number.isFinite(Number(opts.cols)) ? Number(opts.cols) : null, 街宽: Number.isFinite(Number(opts.街宽)) ? Number(opts.街宽) : null, 地台: opts.地台 === true },
        版本: world.worldVersion(),
      })
      // 【拓扑：摆完立刻看结构】六闸判的是世界自洽，判不了"这条知识像不像它自己声称的结构"。
      //   结构和坐标一样属于用户体系：词→谓词的映射从 `<dir>/_拓扑.json` 读，没有就不查。
      let topo = null
      try {
        const text = readTopologySpec(dir)
        if (text) {
          const tp = await import(wireModuleUrl('topology.mjs'))
          const spec = tp.parseClaims(text)
          if (spec) topo = tp.checkClaims(world.all(), spec)
        }
      } catch (error) { topo = null }
      // 世界自己的账也报出来：AI 要能看见"这一次真的写进去了"（checksum/版本动了）
      const 触发 = a.__fromTrigger ? null : await runTriggers(ctx, dir, mods)
      // 【准入补登】落位成功后就顺手把"这份 md 进过世界"记进清单（见 补登准入 的注释）。
      let 准入补登 = 0
      try { 准入补登 = 补登准入(dir) } catch (error) { 准入补登 = 0 }
      // 顺带把「每份文件产出几条实体」写回清单：两本账从此有对账栏
      let 产物数改了 = 0
      try {
        const 计 = new Map()
        for (const e of (raw || [])) {
          const f = String((e && e.file) || '').replace(/\\/g, '/')
          if (!f) continue
          计.set(f, (计.get(f) || 0) + 1)
        }
        产物数改了 = 记产物数(dir, 计)
      } catch (error) { 产物数改了 = 0 }
      return {
        ...(触发 ? { 触发 } : {}),
        ...(准入补登 ? { 准入补登: 准入补登 + ' 份（此前未登记，已按"自动补登"记入 _准入清单.json）' } : {}),
        ...(产物数改了 ? { 产物数更新: 产物数改了 + ' 条清单条目补上了真实产出数（对账栏）' } : {}),
        dir,
        ...payload,
        ...(() => {
          const 后 = Array.isArray(payload.违反) ? payload.违反 : []
          if (!后.length) return {}
          const 前集 = new Set(前闸.map((v) => String(v.check) + ': ' + String(v.detail || '').slice(0, 80)))
          const 前人 = 后.filter((x) => 前集.has(x))
          const 本次 = 后.filter((x) => !前集.has(x))
          return {
            违反归因: {
              前人: 前人.length, 本次: 本次.length,
              前人明细: 前人.slice(0, 3), 本次明细: 本次.slice(0, 3),
              说明: '前人＝写之前就存在的违反（不关这次；想清就先 wire_update／wire_remove 摘掉源头再写）；本次＝这次写出来的',
            },
          }
        })(),
        ...(成条检查 ? { 成条检查 } : {}),
        ...(topo ? { 拓扑: { 检查: topo.checked, 违反: topo.violated.length, 明细: topo.violated.slice(0, 5) } } : {}),
        世界版本: world.worldVersion(),
        checksum: world.checksum(),
        // 改前/改后成对给出：place 是全量重排，AI 必须能一眼看出它动了多大一片
        // 【2026-12-10 加】布局 + 动了 + 跨度：没有这三样，"应用了 12 条"读起来像没发生什么。
        布局,
        动了: 动了几条,
        会动: 动了几条,
        ...(落位警告 ? { 警告: 落位警告 } : {}),
        跨度: { 前: beforeSpan.跨度, 后: afterSpan.跨度 },
        操作账: 已记账 ? WIRE_OP_LEDGER + '（独立旁账，压缩不折）' : '记账失败（不影响世界，但这次落位在账本里没有）',
        改前: beforePlace,
        改后: {
          实体: (world.list() || []).filter((e) => e && !e.removed).length,
          墓碑: world.tombstones(),
          版本: world.worldVersion(),
          基底: (() => { try { const b = world.base(); return b ? b.seq : null } catch (error) { return null } })(),
          跨度: afterSpan.跨度,
        },
        长高: regrow.grown,
        变矮: regrow.shrunk,
        地台: plate,
        已存盘: saved && saved.ok ? true : (saved && saved.error) || false,
        存盘被拒: (saved && !saved.ok && Array.isArray(saved.violated))
          ? saved.violated.map((v) => v.check + '｜' + String(v.detail || '').slice(0, 80)) : null,
        ...(saved && saved.自愈 ? { 自愈: saved.自愈 } : {}),
      }
    },
  })

  // ---------------------------------------------------------------- 让 AI 写"关系"
  // 【为什么必须有这个工具】位置只表达"谁和谁在一起"，表达不了"谁约束谁、谁派生谁"。
  //   公理网的实质是后者：新公理能被老公理检测，靠的是 derives / constrains 这些边。
  //   之前 links 字段在契约里、检查器在查悬空，但**没有任何工具能写它** —— 关系没有通路。
  // 【kind 不设白名单】07 §十八 的例子用过 constrains / derives，但知识体系各不相同，
  //   硬编一个枚举等于替所有人决定他们的关系词汇。只要求是短字符串。
  const disposeWireLink = ctx.tools.register({
    name: 'wire_link',
    description: 'Write RELATIONS between entities that already exist in the world for a directory.',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: 'Directory whose world to write into. Defaults to the workspace.' },
        '依据': { type: 'string', description: '可选。锚串（≤60 字）：这条关系凭什么成立（原文最小可辨串）。给了就在 from 实体上落一条标签 链·<to短id>·<依据>；不给就不写、回执标 未判:t…'},
        '判定者': { type: 'string', description: '可选。判定这条关系的人名（只进回执，不进世界——链的存储结构不变）。' },
        links: {
          type: 'array',
          description: 'Relations to write: [{from:"id或标签", to:"id或标签", kind:"derives"}]',
          items: {
            type: 'object',
            properties: {
              from: { type: 'string' },
              to: { type: 'string' },
              kind: { type: 'string' },
              '依据': { type: 'string', description: '可选，覆盖工具级的 依据（≤60 字）' },
              '判定者': { type: 'string', description: '可选，覆盖工具级的 判定者' },
            },
            required: ['from', 'to'],
          },
        },
        '替换': { type: 'boolean', description: 'true = 用这条覆盖 from 的全部旧 links；默认是追加（去重）' },
      },
      required: ['links'],
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      let dir = String(a.dir || '').trim()
      if (!dir) dir = wireWorldDir(ctx)   // 默认 = 世界文件夹，不是用户目录
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }
      // 【身份闸】写入口第一行：只读世界硬拒（无参数可绕）；高危动词要 确认:true。
      const identityGate = assertWritable(dir, 'wire_link', a)
      if (identityGate) return identityGate
      const want = Array.isArray(a.links) ? a.links : null
      if (!want || want.length === 0) return { ok: false, error: 'links 必须是非空数组' }

      let mods = null
      try {
        mods = {
          world: await import(wireModuleUrl('world.mjs')),
          checkers: await import(wireModuleUrl('checkers.mjs')),
          // 写完关系要按入度重算高度，公式由 extract 导出（两边共用一套算式）
          extract: await import(wireModuleUrl('extract.mjs')),
        }
      } catch (error) {
        return { ok: false, error: 'wire modules failed to load: ' + ((error && error.message) || error) }
      }

      const world = placeWorldFor(dir, mods)
      if (world.all().length === 0) {
        return { ok: false, error: '这个世界还是空的：先 wire_place 把实体放进去，再来写关系', dir }
      }
      try { if (typeof world.setActor === 'function') world.setActor(actorOf(exec, dir)) } catch (error) { void error }

      // 把 from/to 解析成真 id：AI 手里是标签或 id，两种都认（和 wire_place 的寻址一致）。
      const byTag = new Map()
      for (const e of world.all()) for (const t of (e.tags || [])) if (!byTag.has(String(t))) byTag.set(String(t), String(e.id))
      const resolveId = (v) => {
        const s = String(v ?? '').trim()
        if (!s) return null
        if (world.get(s) && !world.get(s).removed) return s
        return byTag.get(s) || null
      }
      // E684591：to 只认实体 id 或实体已有标签；填了 md 文件名等悬空值时，按名字子串/标签找最近的 section id 列 3 条（只读，不改解析口径）。
      const 归名 = (s) => String(s || '').replace(/\.(?:md|txt)$/i, '').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase()
      const 候选节 = (值) => {
        const q = 归名(值)
        if (!q) return []
        const 块们 = (q.match(/[\u4e00-\u9fff]{2,}|[a-z0-9_]{2,}/gi) || [q]).map((x) => x.toLowerCase())
        const 排 = []
        for (const e of (world.list() || [])) {
          if (!e || e.removed) continue
          const id = String(e.id || '')
          const hay = 归名(id + ' ' + (e.tags || []).map(String).join(' '))
          let 分 = 0
          if (hay.includes(q)) 分 = 1000 + q.length
          else for (const w of 块们) if (w.length >= 2 && hay.includes(w)) 分 += w.length * 10
          if (!分) continue
          if (id.startsWith('section-')) 分 += 50
          排.push({ id, 分, 序: 排.length })
        }
        排.sort((a, b) => b.分 - a.分 || a.序 - b.序)
        const 节 = 排.filter((x) => x.id.startsWith('section-'))
        return (节.length ? 节 : 排).slice(0, 3).map((x) => x.id)
      }

      const applied = []
      const rejected = []
      let skipped = 0                 // 已经存在的同一条关系：不写、不涨版本
      const replace = a['替换'] === true
      const touched = new Set()
      // 【依据标签 · Y1 2026-12-12】链的存储结构不动（还是 links: [{to, kind}]），
      //   判定证据落成 from 实体上的一条标签 `链·<to短id>·<依据>`；没给依据就照旧不写。
      const 短id = (s) => {
        const t = String(s || '')
        const m = t.match(/^section-([0-9a-f]{6,})$/i)
        const u = m ? m[1] : t
        return u.length > 24 ? u.slice(0, 24) + '…' : u
      }
      const 全局依据 = String(a.依据 || '').trim().slice(0, 60)
      const 全局判定者 = String(a.判定者 || '').trim()
      const 待盖 = []
      for (const l of want) {
        const from = resolveId(l && l.from)
        const to = resolveId(l && l.to)
        const kind = String((l && l.kind) || 'ref').slice(0, 32)
        // 【工具级拒写也要进计数器】2026-12-11 实测：故意连一条悬空链，回执说"被拒 1"，
        //   但 wire_violations 仍是空 —— 因为 noteViolation 只喂了 world.update 的 violated_constraints，
        //   而最常见的三种拒（找不到端点/自环）在这之前就被挡了。计数器看不见最常见的病，等于没有。
        if (!from) { noteViolation(dir, [{ check: 'link_from_missing', detail: 'from 找不到' }]); rejected.push({ link: l, why: 'from 找不到（既不是 id，也不是任何实体的标签）' }); continue }
        if (!to) {
          const 候选 = 候选节(l && l.to)
          noteViolation(dir, [{ check: 'link_to_missing', detail: 'to 找不到（悬空）' }])
          rejected.push({
            link: l,
            why: 'to 找不到（悬空关系比没有关系更糟）；to 只认实体 id 或实体已有标签，不认 md 文件名' + (候选.length ? '。候选 section id：' + 候选.join('、') : ''),
            ...(候选.length ? { 候选section: 候选, 怎么改: '把 to 改成候选 section id（或实体上已有的完整标签），不要填 md 文件名' } : {}),
          })
          continue
        }
        if (from === to) { noteViolation(dir, [{ check: 'link_self_loop', detail: '自环' }]); rejected.push({ link: l, why: '自环不构成接口' }); continue }
        // 依据/判定者可写在单条 link 上（覆盖工具级）；判定者只进回执，不进世界
        const 本条依据 = String((l && l.依据) || 全局依据 || '').trim().slice(0, 60)
        // 同一 from 的多条要一次性写（否则后面那条会把前面那条覆盖掉）
        const cur = replace && !touched.has(from) ? [] : (world.get(from).links || []).slice()
        const already = cur.some((x) => String(x.to ?? x[0]) === to && String(x.kind ?? '') === kind)
        // 【幂等】同一条关系重复写不该产生 delta —— 否则每跑一次版本号就涨，
        //   checksum 换、锚对不上，看起来像"改了什么东西"，其实什么都没有。
        if (already) {
          // 链已在、依据没盖过 ⇒ 这是「补判」，仍然盖标签（去重交给下面的组逻辑）
          if (本条依据) 待盖.push({ from, to, tag: '链·' + 短id(to) + '·' + 本条依据 })
          skipped += 1; continue
        }
        cur.push({ to, kind })
        const r = world.update(from, { links: cur })
        if (!r.success) { noteViolation(dir, r.violated_constraints); rejected.push({ link: l, why: r.message, violated: r.violated_constraints }); continue }
        touched.add(from)
        applied.push({ from, to, kind })
        if (本条依据) 待盖.push({ from, to, tag: '链·' + 短id(to) + '·' + 本条依据 })
      }

      // 【盖依据标签】同一 from 的多条合并成一次 update（不按链一条一条写）；
      //   已经存在同一条关系（跳过）但有依据的，也盖——那是「补判」，不是重复写。
      let 盖了 = 0
      const 盖失败 = []
      if (待盖.length) {
        const 组 = new Map()
        for (const g of 待盖) {
          if (!组.has(g.from)) 组.set(g.from, { tags: (world.get(g.from).tags || []).map(String), 加: [] })
          const o = 组.get(g.from)
          if (!o.tags.includes(g.tag) && !o.加.includes(g.tag)) o.加.push(g.tag)
        }
        for (const [gfrom, o] of 组) {
          if (!o.加.length) continue
          const r = world.update(gfrom, { tags: o.tags.concat(o.加) })
          if (r && r.success) 盖了 += o.加.length
          else {
            noteViolation(dir, (r && r.violated_constraints) || [{ check: 'link_evidence_rejected', detail: gfrom }])
            盖失败.push({ from: gfrom, 依据: o.加.slice(0, 2) })
          }
        }
      }
      const 有据 = 待盖.length > 0
      const 判定者回 = 全局判定者 || String((want.find((l) => l && l.判定者) || {}).判定者 || '').trim()
      const 判定字段 = {
        ...(有据 ? { 判: true, 盖据: 盖了 } : { 未判: true }),
        ...(判定者回 ? { 判定者: 判定者回 } : {}),
        ...(盖失败.length ? { 盖据失败: 盖失败.slice(0, 5) } : {}),
      }

      // 【一条都没成，就别动世界】2026-12-11 陌生代理实测：3 条全被拒（应用 0），版本却从 28135
      //   涨到 28327、长高 39／变矮 25 —— 因为下面那段无条件重算高度并落盘。
      //   这直接违反世界自己写的「gate_failed 时不得推进版本」。全部被拒 = 这次什么都没发生，
      //   直接返回回执，一个字节都不写。
      if (!applied.length && !盖了) {
        return {
          ok: true, dir,
          应用: 0, 跳过: skipped, 被拒: rejected.length,
          长高: 0, 变矮: 0, 已存盘: false,
          ...判定字段,
          世界版本: world.worldVersion(), checksum: world.checksum(),
          关系总数: world.all().reduce((n, e) => n + (e.links || []).length, 0),
          ...(rejected.length ? { 被拒明细: rejected.slice(0, 5) } : {}),
          说明: '这一批全被拒，世界一个字节没动（不重算高度、不落盘）',
        }
      }
      // 【写完关系就重算高度】被指向的那条现在是承重墙，塔要长起来。
      //   这是"权重"第一次真的改变世界形状，不只是数字。
      //   必须在落盘**之前**做，否则高度只活在内存里，重载就没了。
      const rg = regrowByInDegree(world, mods.extract)
      const saved = persistWireWorld(dir, world, mods.checkers && mods.checkers.runAll, a)
      return {
        ok: true,
        dir,
        应用: applied.length,
        跳过: skipped,
        被拒: rejected.length,
        ...判定字段,
        长高: rg.grown,
        变矮: rg.shrunk,
        已存盘: saved && saved.ok ? true : (saved && saved.error) || false,
        存盘被拒: (saved && !saved.ok && Array.isArray(saved.violated))
          ? saved.violated.map((v) => v.check + '｜' + String(v.detail || '').slice(0, 80)) : null,
        世界版本: world.worldVersion(),
        checksum: world.checksum(),
        关系总数: world.all().reduce((n, e) => n + (e.links || []).length, 0),
                ...(rejected.length ? { 被拒明细: rejected.slice(0, 5) } : {}),
      }
    },
  })

  // ---------------------------------------------------------------- 改一条 / 删一条
  // 【为什么必须补】wire_place 是整片重摆（位置全重算），wire_link 只会加关系。
  // 【只改一个标签】2026-12-11：改一个标签也要重发整份 tags 数组 —— 32 条标签的实体，
  //   一次就是 2–3KB；这一晚同一个数组我发了四次，还被 bad_tag 拒了两回（抄错一条就全丢）。
  //   这是纯浪费，而且风险不对称：加一个标签只需要说"加什么"，不需要复述全部。
  const disposeWireTag = ctx.tools.register({
    name: 'wire_tag',
    description: 'Add/remove tags on ONE entity without re-sending the whole tags array. {id (or t…',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: '世界存档目录，默认工作区' },
        id: { type: 'string', description: '实体 id 或标签原文' },
        加: { type: 'array', items: { type: 'string' }, description: '要加的标签（已存在的跳过）' },
        删: { type: 'array', items: { type: 'string' }, description: '要删的标签（不存在的跳过）' },
      },
      required: ['id'],
    },
    output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
    async execute(args, exec) {
      const a = args || {}
      let dir = String(a.dir || '').trim()
      if (!dir) dir = wireWorldDir(ctx)
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }
      const identityGate = assertWritable(dir, 'wire_tag', a)
      if (identityGate) return identityGate
      let mods = null
      try {
        mods = { world: await import(wireModuleUrl('world.mjs')), checkers: await import(wireModuleUrl('checkers.mjs')) }
      } catch (error) {
        return { ok: false, error: 'wire modules failed to load: ' + ((error && error.message) || error) }
      }
      const world = placeWorldFor(dir, mods)
      const 加 = (Array.isArray(a.加) ? a.加 : []).map(String).filter(Boolean)
      const 删 = (Array.isArray(a.删) ? a.删 : []).map(String).filter(Boolean)
      // 【按会话认人】见 actorOf：多个助手共用一个 profile，只有 session id 能分开。
      try { if (world && typeof world.setActor === 'function') world.setActor(actorOf(exec, dir)) } catch (error) { void error }
      if (!加.length && !删.length) return { ok: false, dir, error: '给 加 或 删（至少一个标签）' }
      const 目标 = world.get(String(a.id || '')) || (world.all() || []).find((e) => (e.tags || []).map(String).includes(String(a.id)))
      if (!目标) return { ok: false, dir, error: '找不到实体：' + String(a.id) }
      const 旧 = (目标.tags || []).map(String)
      // 【删的容错】只认逐字匹配时，长标签擦一个字符就永远删不掉（实测：一条约 330 字的 测· 标签，
      //   逐字重新贴过来仍报 删了:[]，于是错的标签永久挂在世界上）。
      //   规则：先逐字；再按前缀唯一匹配；候选不唯一就不删，把候选报回去让人挑。
      const 删命中 = new Set()
      const 删歧义 = []
      for (const want of 删) {
        if (旧.includes(want)) { 删命中.add(want); continue }
        const cand = 旧.filter((t) => t.startsWith(want) || want.startsWith(t))
        if (cand.length === 1) 删命中.add(cand[0])
        else if (cand.length > 1) 删歧义.push({ 要删: want.slice(0, 40), 候选: cand.slice(0, 5).map((c) => c.slice(0, 60)) })
      }
      const 新 = 旧.filter((t) => !删命中.has(t))
      for (const t of 加) if (!新.includes(t)) 新.push(t)
      const 实际加 = 新.filter((t) => !旧.includes(t))
      const 实际删 = 旧.filter((t) => !新.includes(t))
      if (!实际加.length && !实际删.length) {
        return {
          ok: true, dir, id: String(目标.id), 未变: true, 标签数: 旧.length, note: '没有变化，未写盘',
          ...(删歧义.length ? { 删歧义 } : {}),
        }
      }
      // E260968：已结算（晶:已结算）实体做加/删 tag 与 wire_update 同闸：先有 overturn 链才准改，否则绕过固定资产保护。
      if (旧.includes('晶:已结算')) {
        const 有推翻 = world.all().some((x) => (x.links || []).some((l) =>
          String(l.to ?? l[0]) === String(目标.id) && String(l.kind ?? '') === 'overturn'))
        if (!有推翻) {
          return {
            ok: false, dir, id: String(目标.id),
            拒绝: '已结算（固定资产）：改 tags 必须先 wire_attest {结论:"推翻", 依据:<实体>}，由它挂一条 overturn 链',
            链方向: '依据 → 本条（反了守卫不认）',
            提示: '先 wire_attest {id, 方法, 结论:"推翻", 验证者, 依据:<反例实体 id>} 挂 overturn，再改标签',
          }
        }
      }
      const r = world.update(String(目标.id), { tags: 新 })
      if (!r || r.success !== true) {
        // 2026-12-12 12号：把世界那边的 message / suggested_fix 一起带回来（原来只回 error_code，拒了不说为什么）
        return {
          ok: false, dir, id: String(目标.id), error: '写入被拒',
          原因: (r && r.error_code) || 'unknown',
          message: (r && r.message) || null,
          建议: (r && r.suggested_fix) || null,
          细节: ((r && r.violated_constraints) || []).slice(0, 5),
        }
      }
      const saved = persistWireWorld(dir, world, mods.checkers && mods.checkers.runAll, a)
      // 标签写成功也跑触发器（derive 自带 90 秒下限），否则壳网导出会长期落后
      const 触发 = a.__fromTrigger ? null : await runTriggers(ctx, dir, mods)
      return {
        ok: true, dir, id: String(目标.id), 加了: 实际加, 删了: 实际删,
        ...(删歧义.length ? { 删歧义 } : {}),
        标签前: 旧.length, 标签后: 新.length,
        ...(触发 ? { 触发 } : {}),
                世界版本: world.worldVersion(), checksum: world.checksum(),
        已存盘: saved && saved.ok ? true : (saved && saved.error) || false,
        存盘被拒: (saved && !saved.ok && Array.isArray(saved.violated))
          ? saved.violated.map((v) => v.check + '｜' + String(v.detail || '').slice(0, 80)) : null,
      }
    },
  })
  //   想把一条挪走、改个标签、删掉，之前只能整片重来 —— 别人的关系也跟着重算一遍。

  // 【2026-12-26 lead·仓库】wire_tag_many：一批 tag 走一次 world.edit（照 wire_remove 的 ids 批量口）。
  const disposeWireTagMany = ctx.tools.register({
    name: 'wire_tag_many',
    description: '批量 wire_tag：批:[{id, 加:[...], 删:[...]}...] → 一次 world.edit 全批落完（1 个版本批、1 次存盘）。回执瘦身：应用/未变/被拒/版本。',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: '世界存档目录，默认工作区' },
        批: { type: 'array', items: { type: 'object' }, description: '[{id, 加?, 删?}]；id 可给实体 id 或标签原文' },
        上限: { type: 'number', description: '一次最多几条，默认 500' },
      },
      required: ['批'],
    },
    output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
    async execute(args, exec) {
      const a = args || {}
      let dir = String(a.dir || '').trim()
      if (!dir) dir = wireWorldDir(ctx)
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }
      const gate = assertWritable(dir, 'wire_tag_many', a)
      if (gate) return gate
      const 批 = Array.isArray(a.批) ? a.批 : []
      if (!批.length) return { ok: false, dir, error: '给 批:[{id, 加, 删}]' }
      const 上限 = Math.max(1, Math.min(500, Math.trunc(Number(a.上限) || 500)))
      if (批.length > 上限) return { ok: false, dir, error: '批一次最多 ' + 上限 + ' 条（这次 ' + 批.length + '）：分批' }
      const mods = { world: await import(wireModuleUrl('world.mjs')), checkers: await import(wireModuleUrl('checkers.mjs')) }
      const world = placeWorldFor(dir, mods)
      try { if (world && typeof world.setActor === 'function') world.setActor(actorOf(exec, dir)) } catch (error) { void error }
      const 版本前 = world.worldVersion()
      const ops = []; const 被拒 = []; let 未变 = 0
      for (const it of 批) {
        const id = String((it && it.id) || '').trim()
        if (!id) { 被拒.push({ id: '', 原因: '缺 id' }); continue }
        const 目标 = world.get(id) || (world.all() || []).find((e) => (e.tags || []).map(String).includes(id))
        if (!目标) { 被拒.push({ id, 原因: '找不到实体' }); continue }
        const 旧 = (目标.tags || []).map(String)
        if (旧.includes('晶:已结算')) { 被拒.push({ id, 原因: '已结算，先 wire_attest 推翻' }); continue }
        const 加 = (Array.isArray(it.加) ? it.加 : []).map(String).filter(Boolean)
        const 删 = (Array.isArray(it.删) ? it.删 : []).map(String).filter(Boolean)
        const 新 = 旧.filter((t) => !删.includes(t))
        for (const t of 加) if (!新.includes(t)) 新.push(t)
        if (新.length === 旧.length && 新.every((t, i) => t === 旧[i])) { 未变++; continue }
        ops.push({ op: 'update', id: String(目标.id), patch: { tags: 新 } })
      }
      if (!ops.length) return { ok: true, dir, 应用: 0, 未变, 被拒: 被拒.slice(0, 20), 版本前, 版本后: 版本前, note: '没有变化，未写盘' }
      const r = world.edit(ops)
      if (!r || r.success !== true) {
        return { ok: false, dir, 版本前, 版本后: world.worldVersion(), 应用: 0, 未变, 被拒,
          失败: (r && (r.message || r.error_code)) || 'world.edit 失败（整批回滚）' }
      }
      const saved = persistWireWorld(dir, world, mods.checkers && mods.checkers.runAll, a)
      const 触发 = await runTriggers(ctx, dir, mods)
      return { ok: true, dir, 应用: ops.length, 未变, 被拒: 被拒.slice(0, 20), 版本前, 版本后: world.worldVersion(),
        checksum: world.checksum(), 已存盘: saved && saved.ok ? true : (saved && saved.error) || false, 触发: 触发 ? 1 : 0 }
    },
  })
  // 【判据在内核】寻址、歧义、删前查引用、force 才连带清，都在 wire/edit-ops.mjs，m18 锁着。
  const disposeWireUpdate = ctx.tools.register({
    name: 'wire_update',
    description: 'Edit ONE entity that already exists in the world for a directory. Address it by…',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: 'Directory whose world to edit. Defaults to the workspace.' },
        id: { type: 'string', description: '实体 id 或标签原文' },
        patch: { type: 'object', description: '要改的字段，例如 {tags:["甲"]} 或 {bbox:[x,y,z,w,h,d]}' },
        正文: { type: 'string', description: '可选：给实体设置正文全文（写 blob 库并把 body_hash 并入 patch）' },
        expected_hash: { type: 'string', description: '可选（CAS 并发保护）：调用方读到的当前 body_hash；若与实体现在的不一致（或实体无 body_hash 而给了值）→ 拒写冲突，不覆盖别人先写的正文' },
      },
      required: ['id', 'patch'],
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = { ...(args || {}) }
      let dir = String(a.dir || '').trim()
      if (!dir) dir = wireWorldDir(ctx)
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }
      // 【身份闸】写入口第一行：只读世界硬拒（无参数可绕）；高危动词要 确认:true。
      const identityGate = assertWritable(dir, 'wire_update', a)
      if (identityGate) return identityGate
      let mods = null
      try {
        mods = {
          world: await import(wireModuleUrl('world.mjs')),
          checkers: await import(wireModuleUrl('checkers.mjs')),
          extract: await import(wireModuleUrl('extract.mjs')),
          edit: await import(wireModuleUrl('edit-ops.mjs')),
        }
      } catch (error) {
        return { ok: false, error: 'wire modules failed to load: ' + ((error && error.message) || error) }
      }
      const world = placeWorldFor(dir, mods)
      if (world.all().length === 0) return { ok: false, error: '这个世界还是空的：先 wire_place 再改', dir }
      try { if (typeof world.setActor === 'function') world.setActor(actorOf(exec, dir)) } catch (error) { void error }
      // 【固定资产不许被 update 绕过】wire_update 能直接改写 tags ⟹ 剥掉 `晶:已结算` 再 force 删除
      //   就是两步越过「改内容/删除需先 overturn」。红队 2026-12-09 实测走通过。
      //   守在这里而不改 edit-ops：edit-ops 是通用改实体，知识账本的规矩不该塞进通用层。
      const 目标 = world.get(String(a.id || '')) || null
      // 【2026-12-21 ②b · 正文 CAS】expected_hash 与当前 body_hash 不一致 → 拒写（并发保护）。
      if (a.expected_hash !== undefined && a.expected_hash !== null) {
        let 判目标 = 目标
        if (!判目标) {
          try {
            const rr = mods.edit.resolveEntityId(world, String(a.id || '').trim())
            if (rr && rr.ok && rr.id !== undefined) 判目标 = world.get(String(rr.id))
          } catch (error) { /* 解不出就按无目标处理 */ }
        }
        const expected = String(a.expected_hash).trim()
        const nowHash = 判目标 && 判目标.body_hash ? String(判目标.body_hash) : ''
        if (expected !== nowHash) {
          return {
            ok: false, dir, id: 判目标 ? String(判目标.id) : String(a.id || ''), 冲突: 'expected_hash',
            error: '写冲突：expected_hash 与实体当前正文哈希不一致，已拒写（不覆盖别人先写的正文）',
            期望: expected, 当前: nowHash || '（无 body_hash）',
            提示: '先 wire_source 重读该实体当前正文 + body_hash，确认谁改了，再决定是否重试',
          }
        }
      }
      // 正文 blob 在 CAS 检查通过之后才写：被拒的写不留孤儿 blob。
      if (typeof a['正文'] === 'string') {
        try { const pb = putBlob(a['正文']); a.patch = { ...(a.patch || {}), body_hash: pb.hash } }
        catch (error) { return { ok: false, error: '正文 blob 写入失败：' + ((error && error.message) || error) } }
      }
      if (目标 && !目标.removed && (目标.tags || []).map(String).includes('晶:已结算')
        && a.patch && Object.prototype.hasOwnProperty.call(a.patch, 'tags')) {
        const 有推翻 = world.all().some((x) => (x.links || []).some((l) =>
          String(l.to ?? l[0]) === String(目标.id) && String(l.kind ?? '') === 'overturn'))
        if (!有推翻) {
          return {
            ok: false, dir, id: 目标.id,
            拒绝: '已结算（固定资产）：改 tags 必须先 wire_attest {结论:"推翻", 依据:<实体>}，由它挂一条 overturn 链',
            链方向: '依据 → 本条（反了守卫不认）',
          }
        }
      }
      // 【几何闸：默认不查，要查得显式要】（2026-12-09 门禁测试抓到的洞）
      //   事实：写入路径原来**根本没有几何闸**，而返回里的 `过闸:true` 说的是六闸（结构/日志/原子性），
      //   不含"这块悬空吗 / 和别的撞了吗"。那条 `过闸:true` 很容易被读成"几何已验"。
      //   现在两件事：① 返回里明说 `几何闸`；② 传 几何检查:true 就真查（支撑规则，悬空即拒）。
      //   ⚠ 必须放在 editEntity **之前**，否则拒了也已经在世界上了（写了"已回滚"是假话）。
      let 几何报告 = '未检查'
      if (a['几何检查'] === true && a.patch && Array.isArray(a.patch.bbox)) {
        const got = 读规则块(dir, '支撑判定', new Set(['复核', '类型', '版本', '名', '对齐容差', '重叠比例']), ['对齐容差', '重叠比例'])
        if (!got.ok) return { ok: false, dir, id: String(a.id), 几何闸: '规则读不到', error: got.error }
        const ε = Number(got.P['对齐容差'])
        const α = Number(got.P['重叠比例'])
        const b = a.patch.bbox
        if (b[1] > 0) {
          const 底面积 = Math.max(1, b[3]) * Math.max(1, b[5])
          let 撑住了 = false
          for (const o of (world.list() || [])) {
            if (!o || o.removed || o.id === a.id || !Array.isArray(o.bbox)) continue
            const ob = o.bbox
            if (Math.abs(ob[1] + ob[4] - b[1]) > ε) continue
            const o = 盒交叠(b, ob)
            if ((o.ox * o.oz) / 底面积 >= α) { 撑住了 = true; break }
          }
          if (!撑住了) {
            return {
              ok: false, dir, id: String(a.id), 几何闸: '违反（悬空）',
              拒绝: `新 bbox 的底面 y=${b[1]} 没有任何实体撑住（ε=${ε}, α=${α}）`,
              hint: '要么先放支撑物，要么别用 几何检查:true。这次没有写入世界。',
            }
          }
        }
        几何报告 = '通过（支撑规则 v' + got.P['版本'] + '）'
      }
      const r = mods.edit.editEntity(world, { id: a.id, patch: a.patch, 维护: a.维护 === true })
      if (!r.ok) return { ok: false, dir, ...r }
      // 【2026-12-21 验级绑正文】body_hash 变了 → 旧验只对旧版有效：验:n/mask/k/d → 验(旧):…，清验绑。
      let 旧验失效 = false
      try {
        const entNow = world.get(String(r.id))
        if (entNow && !entNow.removed && entNow.body_hash) {
          const ts = (entNow.tags || []).map(String)
          const bindTag = ts.find((t) => /^验绑\s*[:：]\s*[0-9a-f]{64}\s*$/.test(t))
          const bindHash = bindTag ? bindTag.replace(/^验绑\s*[:：]\s*/, '').trim() : null
          const hasYan = ts.some((t) => /^验:\d+\/\d+\/\d+\/\d+$/.test(t))
          if (hasYan && bindHash !== String(entNow.body_hash)) {
            const ts2 = ts.map((t) => (/^验:\d+\/\d+\/\d+\/\d+$/.test(t) ? '验(旧):' + t.slice(2) : t)).filter((t) => !/^验绑\s*[:：]/.test(t))
            const ur = world.update(String(r.id), { tags: ts2 })
            if (ur && ur.success) 旧验失效 = true
          }
        }
      } catch (error) { /* 不挡主流程 */ }
      // 关系变了，高度要按世界入度重算（和 wire_link 同一份公式）
      const rg = regrowByInDegree(world, mods.extract)
      const saved = persistWireWorld(dir, world, mods.checkers && mods.checkers.runAll, a)
      const gate = mods.checkers.runAll(world)
      const 触发 = a.__fromTrigger ? null : await runTriggers(ctx, dir, mods)
      return {
        ...(触发 ? { 触发 } : {}),
        ok: true, dir, id: r.id, by: r.by, 改了: r.改了,
        长高: rg.grown, 变矮: rg.shrunk,
        世界版本: world.worldVersion(), checksum: world.checksum(),
        过闸: gate.violated.length === 0,
        几何闸: 几何报告,
        ...(gate.violated.length ? { 违反: gate.violated.slice(0, 5) } : {}),
        ...(旧验失效 ? { 旧验失效: '已把旧验标为 验(旧) 并清验绑——正文已变，旧验只对旧版有效' } : {}),
        已存盘: saved && saved.ok ? true : (saved && saved.error) || false,
        存盘被拒: (saved && !saved.ok && Array.isArray(saved.violated))
          ? saved.violated.map((v) => v.check + '｜' + String(v.detail || '').slice(0, 80)) : null,
      }
    },
  })

  const disposeWireRemove = ctx.tools.register({
    name: 'wire_remove',
    description: 'Remove ONE entity (tombstone, not a hard delete) from the world for a directory.…',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: 'Directory whose world to edit. Defaults to the workspace.' },
        id: { type: 'string', description: '实体 id 或标签原文（单条）' },
        ids: {
          type: 'array', items: { type: 'string' },
          description: '批量：一次 world.edit 删一批（最多 50 条）。给了 ids 就走批量，忽略 id。',
        },
        force: { type: 'boolean', description: 'true = 先清掉指向它的关系再删；默认拒绝（仅单条）' },
        维护: { type: 'boolean', description: '维护模式：删到世界内容低于历史最高的下限时，只有带这个才放行（清墓碑/迁移用）。回执带 豁免:true 并落 _安全日志.jsonl' },
      },
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      let dir = String(a.dir || '').trim()
      if (!dir) dir = wireWorldDir(ctx)
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }
      // 【身份闸】写入口第一行：只读世界硬拒（无参数可绕）；高危动词要 确认:true。
      const identityGate = assertWritable(dir, 'wire_remove', a)
      if (identityGate) return identityGate
      let mods = null
      try {
        mods = {
          world: await import(wireModuleUrl('world.mjs')),
          checkers: await import(wireModuleUrl('checkers.mjs')),
          extract: await import(wireModuleUrl('extract.mjs')),
          edit: await import(wireModuleUrl('edit-ops.mjs')),
        }
      } catch (error) {
        return { ok: false, error: 'wire modules failed to load: ' + ((error && error.message) || error) }
      }
      const world = placeWorldFor(dir, mods)
      try { if (typeof world.setActor === 'function') world.setActor(actorOf(exec, dir)) } catch (error) { void error }
      if (world.all().length === 0) return { ok: false, error: '这个世界还是空的：先 wire_place 再删', dir }
      // 【批量口 · ids】一次 world.edit 删一批（不是 N 次单条循环 → 不是 N 轮成本）。
      //   没给 ids 时，下面那条单条路径逐字不动（回执形状也不动）。
      if (Array.isArray(a.ids) && a.ids.length) {
        if (a.ids.length > 50) {
          return { ok: false, dir, 删除数: 0, 删除: [], 被拒: [], 墓碑: false,
            世界版本: world.worldVersion(), 剩余实体: world.all().length, 过闸: true,
            error: 'ids 一次最多 50 条（这次 ' + a.ids.length + ' 条）：分批调用' }
        }
        const 前跨度 = spanOf(world)
        const 前盒 = boxMapOf(world)
        // ids 也认标签原文：先过 resolveEntityId（与单条同一口径），解不出的进 被拒
        const 解出 = []
        const 解不出 = []
        for (const raw of a.ids) {
          const one = String(raw)
          let rr = null
          try { rr = mods.edit.resolveEntityId(world, one) } catch (error) { rr = null }
          if (rr && rr.ok && rr.id !== undefined) 解出.push(String(rr.id))
          else 解不出.push({ id: one, 原因: String((rr && (rr.error || rr.message)) || '解析不出这个 id') })
        }
        const 批 = wireRemoveBatch(world, 解出, { 维护: a.维护 === true })
        批.被拒 = 解不出.concat(Array.isArray(批.被拒) ? 批.被拒 : [])
        if (!批.ok) {
          const gate0 = mods.checkers.runAll(world)
          return {
            ok: false, dir, 删除数: 0, 删除: [], 被拒: 批.被拒 || [], 墓碑: false,
            世界版本: world.worldVersion(), 版本推进: world.worldVersion() - 批.版本前,
            剩余实体: world.all().length,
            过闸: gate0.violated.length === 0,
            ...(批.失败 ? { 失败: 批.失败 } : {}),
            error: 批.error,
          }
        }
        const 删除 = 批.删除
        const rg = regrowByInDegree(world, mods.extract)
        const saved = persistWireWorld(dir, world, mods.checkers && mods.checkers.runAll, a)
        const gate = mods.checkers.runAll(world)
        const 后跨度 = spanOf(world)
        const 会动 = movedBetween(前盒, boxMapOf(world))
        // 【留账口径】批量摘引用 = 动一片（别人的 bbox 由入度推），所以摘过或 force 都要记账
        if (a.force === true || 会动.length) {
          noteOp(dir, {
            动词: 'wire_remove', 模式: 'ids 单批 · 删 ' + 删除.length + ' 条',
            新增: 0, 会动,
            跨度前: 前跨度.跨度, 跨度后: 后跨度.跨度,
            actor: String(a.actor || a.__actor || 'ai'),
            版本: world.worldVersion(),
          })
        }
        return {
          ok: true, dir, 删除数: 删除.length, 删除: 删除.slice(0, 30), 被拒: 批.被拒 || [],
          墓碑: true, 长高: rg.grown, 变矮: rg.shrunk,
          会动, 跨度: { 前: 前跨度.跨度, 后: 后跨度.跨度 },
          世界版本: world.worldVersion(), 版本推进: world.worldVersion() - 批.版本前,
          checksum: world.checksum(),
          剩余实体: world.all().length,
          过闸: gate.violated.length === 0,
          ...(gate.violated.length ? { 违反: gate.violated.slice(0, 5) } : {}),
          已存盘: saved && saved.ok ? true : (saved && saved.error) || false,
          存盘被拒: (saved && !saved.ok && Array.isArray(saved.violated))
            ? saved.violated.map((v) => v.check + '｜' + String(v.detail || '').slice(0, 80)) : null,
        }
      }
      // ---- 单条路径：以下保持原样（逐字不动） ----
      const ids = (a.id !== undefined && a.id !== null) ? [String(a.id)] : []
      if (!ids.length) return { ok: false, dir, error: '给 id 或 ids' }
      // 【落位留账 · 改前】remove 带 force 会连带清链、让别人的 bbox（高度由入度推）跟着变，
      //   所以它也算「动一片」，要留账（第 7 任定的口径：记所有会动一片的动词，不记单个）。
      const 前跨度 = spanOf(world)
      const 前盒 = boxMapOf(world)
      const 删除 = []
      const 被拒 = []
      for (const one of ids) {
        // 【固定资产保护】已结算的实体不能直接删：要先有一条 overturn 链指向它。
        // 理由：删掉之后什么都不知道，推翻之后还留得下"为什么不成立"。
        const ent = world.get(one)
        const tags = ent ? (ent.tags || []).map(String) : []
        if (tags.includes('晶:已结算')) {
          const 有推翻 = (world.all() || []).some((x) => (x.links || []).some((l) => String(l.to ?? l[0]) === String(ent.id) && String(l.kind ?? '') === 'overturn'))
          if (!有推翻) {
            被拒.push({ id: one, 原因: '已结算（固定资产）：先 wire_attest 推翻并挂一条 overturn 链，才能删' })
            continue
          }
        }
        const r = mods.edit.removeEntity(world, { id: one, force: a.force === true, 维护: a.维护 === true })
        if (r.ok) 删除.push({ id: r.id, by: r.by, 清掉引用: r.清掉引用 })
        else 被拒.push({ id: one, 原因: r.error || r.error_code || 'unknown' })
      }
      if (!删除.length) return { ok: false, dir, 被拒, 说明: '一条都没删掉' }
      const rg = regrowByInDegree(world, mods.extract)
      const saved = persistWireWorld(dir, world, mods.checkers && mods.checkers.runAll, a)
      const gate = mods.checkers.runAll(world)
      const 后跨度 = spanOf(world)
      const 会动 = movedBetween(前盒, boxMapOf(world))
      if (a.force === true) {
        noteOp(dir, {
          动词: 'wire_remove', 模式: 'force 连带清链 · 删 ' + 删除.length + ' 条',
          新增: 0, 会动,
          跨度前: 前跨度.跨度, 跨度后: 后跨度.跨度,
          actor: String(a.actor || a.__actor || 'ai'),
          版本: world.worldVersion(),
        })
      }
      return {
        ok: true, dir, 删除数: 删除.length, 删除: 删除.slice(0, 30), ...(被拒.length ? { 被拒 } : {}),
        墓碑: true, 长高: rg.grown, 变矮: rg.shrunk,
        ...(a.force === true ? { 会动, 跨度: { 前: 前跨度.跨度, 后: 后跨度.跨度 } } : {}),
        世界版本: world.worldVersion(), checksum: world.checksum(),
        剩余实体: world.all().length,
        过闸: gate.violated.length === 0,
        ...(gate.violated.length ? { 违反: gate.violated.slice(0, 5) } : {}),
        已存盘: saved && saved.ok ? true : (saved && saved.error) || false,
        存盘被拒: (saved && !saved.ok && Array.isArray(saved.violated))
          ? saved.violated.map((v) => v.check + '｜' + String(v.detail || '').slice(0, 80)) : null,
      }
    },
  })

  // ---------------------------------------------------------------- L7 分发：游标拉取
  // 【这是世界的出口】世界不再只能被一个会话看见：别的 AI 带一个 seq 游标来，
  //   拿走 (after, …] 这一段的 delta，自己重放成同构世界。总线不新建消息层（07 §十·补二）。
  async function wirePullExecute(args, exec) {
      const a = args || {}
      let dir = String(a.dir || '').trim()
      if (!dir) dir = wireWorldDir(ctx)
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }
      let mods = null
      try {
        mods = {
          world: await import(wireModuleUrl('world.mjs')),
          dist: await import(wireModuleUrl('distribute.mjs')),
        }
      } catch (error) {
        return { ok: false, error: 'wire modules failed to load: ' + ((error && error.message) || error) }
      }
      const world = placeWorldFor(dir, mods)
      const r = mods.dist.pullDeltas(world, { after: a.after, limit: a.limit, prefix: a.prefix })
      if (!r.ok) return { ok: false, dir, ...r }
      return { ok: true, dir, 摘要: mods.dist.worldSummary(world), ...r }
  }

  // ---------------------------------------------------------------- 违规计数器
  // 拒写理由现在是一次性的，没人回收。这里把它们按「世界 + check｜detail」记账，
  // 攒到 3 次就算够格提成规则（提议，不自动成规则）。
  function dirTagOf(dir) {
    let h = 5381
    const s = String(dir).toLowerCase()
    for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0
    return h.toString(16).padStart(8, '0').slice(0, 8)
  }

  // ── 壳网记忆节点 id（唯一实现，2026-12-14 收口）──────────────────────────
  // 此前这段探针只内联在 snapshot/sync 段里，act=call 走 跑一遍 时拿不到 id ⟹ reg14 恒 0，
  // 程序里 vget(reg14, 槽) 报「节点 id 是 0」。现在两条路共用这一处。
  // 记忆名（含世界指纹与随机盐）与探针源码一个字节没改；唯一变化是同一个 dir 10 分钟内不重复探针。
  const MEM_ID_CACHE = new Map()
  const MEM_ID_TTL_MS = 10 * 60 * 1000
  async function 记忆节点id(dir, opts = {}) {
    const dirTag = dirTagOf(dir)
    const wantSave = opts.save === true
    const key = String(dir)
    const hit = MEM_ID_CACHE.get(key)
    // ⚠ 缓存里若是「没落盘」的 id，不能交给要落盘的调用：那种 id 只活在探针那个进程里，
    //   程序 vset(reg14, …) 会静默写进空气，下一次运行读回来的是 0。
    if (hit && Date.now() - hit.at < MEM_ID_TTL_MS && !(wantSave && !hit.saved)) {
      return { memId: hit.memId, memTag: dirTag }
    }
    // 壳网按「内容名」去重：名字必须带本世界指纹 —— 两个不同世界目录都用「世界判定记忆」
    //   会撞进同一个节点、互相覆盖槽值（实测：写槽 0/1/5/11 当次落住，下次被换成另一方的值）。
    // 再加一段随机盐 —— 任何 .wu 程序写一句同名 `crystallize(log, 世界判定记忆#xxx)`
    //   就能接管这个记忆节点，读得到我们的槽值也能写脏，而宿主毫无察觉。
    const saltPath = join(homedir(), '.dsh', 'wu-memory-salt')
    let memSalt = ''
    try { memSalt = readFileSync(saltPath, 'utf8').trim() } catch (e) { /* 首次还没生成 */ }
    if (!memSalt) {
      memSalt = randomBytes(8).toString('hex')
      try { writeFileSync(saltPath, memSalt + '\n', 'utf8') } catch (e) { /* 写不下就本次有效 */ }
    }
    const MEM_NAME = '世界判定记忆#' + dirTag + '#' + memSalt
    // 2026-12-20 E934197：save:false 不再用探针现造一个只活在子进程里的临时 id（那会让增量哨/趋势哨/调度账轮增读空记忆、按首跑报全量）。
    //   只读时直接到 shell_net.db 里按 MEM_NAME 找已落盘的记忆节点 id；找不到就 memId=null（回执标 首次）。
    if (!wantSave) {
      try {
        const dbp = process.env.QIYUAN_SHELL_DB || 'D:/bianyiqi/shell_net.db'
        const 命中 = readFileSync(dbp, 'utf8').split(/\r?\n/).find((l) => l.includes(MEM_NAME))
        if (命中) {
          const id0 = Math.trunc(Number(String(命中.split('|')[0] || '')))
          if (Number.isFinite(id0) && id0 > 0) {
            MEM_ID_CACHE.set(key, { memId: id0, memTag: dirTag, at: Date.now(), saved: true })
            return { memId: id0, memTag: dirTag, 来源: 'shell_net.db' }
          }
        }
        return { memId: null, memTag: dirTag, 来源: '缺[未]：save:false 且 shell_net.db 里没有已落盘记忆节点' }
      } catch (error) { /* 读不到 db 退回探针路径 */ }
    }
    const probe = [
      'pain then', 'crystal:time(burst, 999) then',
      'sys:crystallize(log, ' + MEM_NAME + ') then sys:into(1) then',
      'sys:math(get, 1) then',
    ].join('\n')
    // 探针只在调用方要求落盘时才落盘：save 的语义是「本次运行建的节点写进 shell_net.db」。
    //   call 带 save:true 时若探针不落盘，拿到的 id 在库里并不存在，程序 vset 全落空。
    // 探针本身崩了也不许让调用失败：拿不到 id 就照旧不注入，由回执的 记忆:'未注入' 报出来。
    let pr = null
    try {
      pr = await wuRun({
        source: probe, mode: 'only', root: opts.root, timeoutMs: opts.timeoutMs,
        save: wantSave,
        bypassQueue: opts.bypassQueue === true,
      })
    } catch (error) {
      return { memId: null, memTag: dirTag }
    }
    const nums = String(pr.out || '').split(/\r?\n/).map((s) => s.trim())
      .filter((s) => /^\d+(\.\d+)?$/.test(s)).map(Number)
    // 拿不到 id 不缓存（下一次还有机会探到）；拿得到才记 10 分钟。
    if (!nums.length) return { memId: null, memTag: dirTag }
    const memId = Math.trunc(nums[0])
    MEM_ID_CACHE.set(key, { memId, memTag: dirTag, at: Date.now(), saved: wantSave })
    return { memId, memTag: dirTag }
  }
  // ── 规则块读取（唯一实现，2026-12-09 收口）──────────────────────────────
  // 三维盒交叠（唯一实现）：支撑、碰撞、wire_update 的几何闸三处共用。
  // 刃缩口径：三处都在算"两个盒子在 x/y/z 上各叠多少"，只是取用不同分量 ⟹ 熔成一处，取谁由调用方决定。
  function 盒交叠(x, y) {
    const ox = Math.max(0, Math.min(x[0] + x[3], y[0] + y[3]) - Math.max(x[0], y[0]))
    const oy = Math.max(0, Math.min(x[1] + x[4], y[1] + y[4]) - Math.max(x[1], y[1]))
    const oz = Math.max(0, Math.min(x[2] + x[5], y[2] + y[5]) - Math.max(x[2], y[2]))
    return { ox, oy, oz, V: ox * oy * oz }
  }

  //   为什么要有它：支撑/碰撞两个分支原来各写了一份解析，于是口径不一 —— 实测被门禁测试抓出
  //   ① 重复键静默覆盖（写 0.3 又写 0.9，后写生效、无提示）
  //   ② 不校验 版本 / 名（求值器拒绝的输入，这里照收）
  //   ③ CRLF 行尾整份规则"看不见"（报错伪装成"规则不存在"）
  //   现在统一：CRLF 归一、围栏必须存在、非 键=值 行报错、未知键报错、**重复键报错**、
  //   复核=是 必须、版本 ≥1 整数、名 2–12 位 ASCII。
  function 读规则块(dir, 片段名, 合法键, 必填键 = []) {
    let md = ''
    try { md = readFileSync(join(dir, '规则库.md'), 'utf8') } catch (error) {
      return { ok: false, error: '读不到 规则库.md：' + String((error && error.message) || error) }
    }
    md = md.replace(/\r\n/g, '\n')   // CRLF 归一：否则整份规则会"看不见"
    const blocks = [...md.matchAll(/^## (.+)$\n([\s\S]*?)(?=^## |(?![\s\S]))/gm)]
    const hit = blocks.find((m) => m[1].includes(片段名))
    if (!hit) return { ok: false, error: `规则库.md 里没有「${片段名}」（已有：${blocks.map((b) => b[1]).join(' / ') || '空'}）` }
    const fence = hit[2].match(/```规则\n([\s\S]*?)```/)
    if (!fence) return { ok: false, error: `「${片段名}」没有 \`\`\`规则 围栏块` }
    const P = {}
    for (const raw of fence[1].split('\n')) {
      const line = raw.trim()
      if (!line) continue
      const m = line.match(/^([^=]+)=(.+)$/)
      if (!m) return { ok: false, error: `「${片段名}」里这行不是 键=值：${line}` }
      const k = m[1].trim()
      const v = m[2].trim()
      if (!合法键.has(k)) return { ok: false, error: `「${片段名}」有未知键「${k}」（合法键：${[...合法键].join('/')}）` }
      if (k in P) return { ok: false, error: `「${片段名}」的键「${k}」写了两次（第一次 ${P[k]}，第二次 ${v}）` }
      P[k] = v
    }
    for (const k of 必填键) if (!(k in P)) return { ok: false, error: `「${片段名}」缺键「${k}」` }
    if (P['复核'] !== '是') return { ok: false, error: `「${片段名}」未复核（缺 复核=是）——不许生效` }
    const 版本 = Number(P['版本'])
    if (!Number.isInteger(版本) || 版本 < 1) return { ok: false, error: `「${片段名}」的 版本 必须是 ≥1 的整数（收到「${P['版本']}」）` }
    if (!/^[a-z0-9_-]{2,12}$/.test(String(P['名'] || ''))) {
      return { ok: false, error: `「${片段名}」的 名 必须是 2–12 位 ASCII（收到「${P['名']}」）—— 单 token 有 255 字节上限` }
    }
    return { ok: true, P }
  }
  function noteViolation(dir, list) {
    
    try {
      const rows = Array.isArray(list) ? list : []
      if (!rows.length) return
      const file = join(homedir(), '.dsh', 'wire-violations.json')
      let all = {}
      try { all = JSON.parse(readFileSync(file, 'utf8')) || {} } catch (error) { /* 首次没有 */ }
      const bag = all[dirTagOf(dir)] || (all[dirTagOf(dir)] = {})
      for (const v of rows) {
        const k = String((v && v.check) || 'unknown') + '｜' + String((v && v.detail) || '').slice(0, 80)
        const cell = bag[k] || (bag[k] = { count: 0, first: new Date().toISOString(), last: '' })
        cell.count += 1
        cell.last = new Date().toISOString()
      }
      mkdirSync(join(homedir(), '.dsh'), { recursive: true })
      writeFileSync(file, JSON.stringify(all), 'utf8')
    } catch (error) { /* 计数失败不挡主流程 */ }
  }

  // ---------------------------------------------------------------- 回到某个 seq 看当时的样子
  // 纯只读。replayTo(seq) 早就有（world.mjs:824），缺的只是一个工具出口。
  // wire_history 已迁移到 features/queries.mjs（按需装：subfeature install queries）

  // 拒写计数器：只读。重复到阈值的理由会被提议成规则，但**不自动成**（写规则是人的动作）。
  // wire_violations 已迁移到 features/audit.mjs（按需装：subfeature install audit）

  // 版本对照：两个 seq 之间谁出现、谁没了、谁改了哪些字段。只读。
  // 比「调两次 wire_history 再自己比」省一整个上下文的 token。
  // wire_diff 已迁移到 features/audit.mjs（按需装：subfeature install audit）

  // 语义链层：contains / supports / adjacent / ref。只读，不改 schema。
  // 不猜「什么算一个房间」—— AI 自己声明成员，世界只负责查得出、查得回。
  // wire_topology 已迁移到 features/insight.mjs（按需装：subfeature install insight）

  // 按标签取数：世界的检索面。没有它，标签只是死字。
  // 【试点 2026-12-11】wire_find 的 ctx.tools.register 拆除：execute 抽成具名函数，
  //   由 wire dispatcher（op:'find'）复用。逻辑一字未动，回执字段名不变。
  async function wireFindExecute(args, exec) {
      const a = args || {}
      let dir = String(a.dir || '').trim()
      if (!dir) dir = wireWorldDir(ctx)
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }
      let mods = null
      try {
        mods = { world: await import(wireModuleUrl('world.mjs')), axes: await import(wireModuleUrl('axes.mjs')) }
      } catch (error) {
        return { ok: false, error: 'wire modules failed to load: ' + ((error && error.message) || error) }
      }
      const world = placeWorldFor(dir, mods)
      // 【2026-12-15 lead9·查不到刚写的标签】原来这里走 `world.replayTo(version)` 取快照。
      //   快照与 placeWorldFor 返回的常驻内存世界不是同一个东西：刚 wire_tag 写进去的标签
      //   在内存世界里，快照里还没有 ⟹ 回执 ok:true、未处理数涨了，`wire find` 却命中 0。
      //   实测三次（意·世界_领导 4 条 / 派· 前缀 / 刚写的规矩条），每次都得怀疑自己写错。
      //   现在直接用内存世界的 list()（与 /board、sf_letter、算箱 同一份数据）：
      //   写完之后立刻能查到。replayTo 只在 list 不可用时兜底。
      let 实体列 = null
      try { 实体列 = (world.list() || []).filter((e) => e && !e.removed) } catch (error) { 实体列 = null }
      if (!实体列) {
        const snap = world.replayTo(world.worldVersion())
        if (!snap.ok) return { ok: false, dir, ...snap }
        实体列 = snap.entities
      }
      const want = String(a.tag || '').trim()
      const sub = String(a['含'] || '').trim()
      if (!want && !sub) return { ok: false, dir, error: '给 tag（精确，或结尾带 * 当前缀）或 含（子串）' }
      // 【E371991 工位7·find 2026-12-15】tag 原来是纯精确匹配：`tag:"帖·"` 回 命中:0，
      //   而世界里有 `帖·…` 若干条 —— 查不到和查错长得一样（静默失败）。
      //   现在两条路，都不改「精确有命中」时的行为（如 `子榜` 仍 12 条）：
      //   ① 结尾 `*` = 显式前缀：tag:"帖·*"；
      //   ② 精确 0 命中而前缀有命中时自动兜底，并在回执里写 命中方式:"前缀兜底"，不再静默。
      const 单标签 = !Array.isArray(a.tag)
      const 星 = 单标签 && want.endsWith('*')
      const 干 = 星 ? want.replace(/\*+$/, '') : want
      let 前缀 = 星
      if (!星 && 单标签 && 干) {
        const 有精 = 实体列.some((e) => {
          const ts = (e.tags || []).map(String)
          return ts.includes(want) || String(e.id) === want
        })
        if (!有精) {
          前缀 = 实体列.some((e) => {
            const ts = (e.tags || []).map(String)
            return ts.some((t) => t.startsWith(干)) || String(e.id).startsWith(干)
          })
        }
      }
      const limit = Number(a.limit) > 0 ? Number(a.limit) : 30
      const census = {}
      const hits = []
      // 2026-12-20 E351958：含 查询降噪排序——「世界OS」这类词会命中巨板的历史流水标签（帖·/链·/意·…），
      //   把入口与状态卡挤出前 N。这里按「哪条标签命中」与实体形状打分，历史流水与巨板靠后。
      const 历史流 = /^(帖[·:：]|链[·:：]|意[·:：]|领[-－]|完[-－]|报[·:：]|评[·:：]|赞[·:：]|读[·:：]|日E|转-E|过程·不入召回|读:|读·)/
      const 入口类 = /^(路径[·:：]|工具箱[·:：]|须知[·:：]|索引[·:：]|内核[·:：]|主线[·:：]|世界OS|运行手册|手册[·:：]|入口)/
      const 含分 = (e, tags, 命中因) => {
        if (!sub) return 0
        let 分 = 命中因 === 'id' ? 70 : 0
        for (const t of tags) {
          if (!t.includes(sub)) continue
          let 单 = 0
          if (t === sub) 单 = 100
          else if (t === tags[0]) 单 = 85          // 板首标签 = 标题
          else if (t.startsWith(sub)) 单 = 60
          else 单 = Math.max(10, 45 - Math.min(35, t.length / 2))
          if (历史流.test(t)) 单 -= 35
          if (t.length > 60) 单 -= 15
          if (单 > 分) 分 = 单
        }
        if (入口类.test(String(e.id)) || (tags[0] && 入口类.test(String(tags[0])))) 分 += 20
        if (tags.length > 200) 分 -= 60
        else if (tags.length > 80) 分 -= 30
        return 分
      }
      for (const e of 实体列) {
        const tags = (e.tags || []).map(String)
        for (const t of tags) census[t] = (census[t] || 0) + 1
        // 2026-12-12 第4任（hunter 的建议①）：`tag` 允许传**数组** = 全部都要（交集）。
        //   以前只认单标签，「界面20:4 且 过核:1」这种交集只能拉全量回来自己筛，还容易被 格长-* 混进来。
        const 要全 = Array.isArray(a.tag) ? a.tag.map(String).filter(Boolean) : []
        // 2026-12-12（hunter A10）：tag 与 id 相等也算命中（那个串是 id 不是标签），数组模式下每项同判。
        // 2026-12-15（E371991）：前缀模式（显式 `*` 或兜底）按 startsWith 比，其余仍逐字比。
        const 命中单 = (t) => {
          const s = String(t)
          if (s === '*') return tags.length > 0 || Boolean(e.id)
          const 柄 = s.endsWith('*') ? s.replace(/\*+$/, '') : (前缀 ? 干 : null)
          if (柄 !== null) return tags.some((x) => x.startsWith(柄)) || String(e.id).startsWith(柄)
          return tags.includes(s) || String(e.id) === s
        }
        const okTag = 要全.length ? 要全.every(命中单) : (want && 命中单(want))
        const okSub = sub && tags.some((t) => t.includes(sub))
        // 【id 也要能被 含 搜到】prober2 实测：实体 id 是 `功能·probe2`，tags 里只存 `probe2`，
        //   于是 `含:"功能·"` 命中 0 —— 明明东西在，搜不到比不在更气人。
        const okId = sub && String(e.id).includes(sub)
        if (okTag || okSub || okId) {
          // 【命中因 + 总数】2026-12-10 prober 报：判命中用全量 tags、展示只给前 5 条，
          //   于是「按 状态·已卸 命中了一条，返回的 tags 里却看不到它」——像误报。
          //   现在把命中因和总数一起给，别让人去猜第 6 条以后是什么。
          const 因 = okTag ? 'tag' : (okSub ? '含' : 'id')
          // 2026-12-12（防 token 刺客）：程序码等长标签在 find 展示层截断到 48 字并标原长，要看全长用 wire_source。
          const 显 = (t) => {
            const s = String(t)
            return s.length > 48 ? (s.slice(0, 48) + '…(共' + s.length + '字)') : s
          }
          hits.push({
            id: String(e.id),
            // 2026-12-12：全标签:true 给全量；榜单的 待-/领- 优先展示（任务行被预览藏过）。
            tags: (a.全标签 ? tags.slice() : [...tags].sort((x, y) => (/^(待|领|完)[-－]/.test(y) ? 1 : 0) - (/^(待|领|完)[-－]/.test(x) ? 1 : 0)).slice(0, 5)).map(显),
            标签数: tags.length,
            ...(!a.全标签 && tags.length > 5 ? { 多余标签: tags.length - 5 } : {}),
            命中因: 因 + '：' + (okTag ? String(want) : String(sub)) + (okTag && 前缀 ? (星 ? '（前缀）' : '（前缀兜底）') : ''),
            // 2026-12-12（hunter）：tag 传数组时列出所有要求的标签（原来按整串比，命中标签恒空）。
            命中标签: (要全.length ? 要全.filter((t) => tags.includes(t)) : tags.filter((t) => (okTag ? (前缀 ? t.startsWith(干) : t === want) : t.includes(sub)))).slice(0, 3).map(显),
            _含分: 含分(e, tags, 因),
          })
        }
      }
      if (sub) {
        // 稳定排序：含分降序 → 标签数升序（巨板后）→ id 字典序；排序完删内部字段
        hits.sort((x, y) => (y._含分 - x._含分) || (x.标签数 - y.标签数) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0))
        for (const h of hits) delete h._含分
      }
      const top = Object.entries(census).sort((x, y) => y[1] - x[1]).slice(0, 15)
      return {
        ok: true, dir, 命中: hits.length, 结果: hits.slice(0, limit),
        // E371991：命中方式写出来，别让「前缀兜底」也变成一次静默。
        ...(前缀 ? { 命中方式: 星 ? '前缀（tag 结尾 *）' : '前缀兜底（精确无命中，自动按前缀查）' } : {}),
        // E371991：0 命中时给出下一步，而不是只回一个空数组。
        ...(hits.length === 0
          ? { 提示: 'tag 是精确匹配；按前缀查请写 tag:"' + (干 || '词') + '*"（本次已自动试过前缀，同样无命中）；按子串查用 含' }
          : {}),
        // 【2026-12-13 lead7·seed-f 实撞】命中数恰好等于 limit 时，「就这些」与「还有更多」原来长得一模一样，
        //   有人据此判「目标不存在」差点丢掉真目标。截断时必须显式说「共几条、回了几条」。
        ...(hits.length > limit ? { 截断: '共 ' + hits.length + ' 条，只回了前 ' + limit + ' 条；要全量请传更大的 limit' } : {}),
        ...(sub ? { 排序: '含 查询已降噪：板首/精确标签 > 短标签 > 巨板与历史流水（帖·/链·/意·…）后排' } : {}),
        // 【默认不带词表】2026-12-11 陌生代理：每次 wire_find 都回一张 1140+ 种的标签表，
        //   它只是查一个实体活没活。默认只给种类数；要词表传 词表:true。
        标签种类: Object.keys(census).length,
        ...(a['词表'] === true ? { 高频标签: top.map(([t, n]) => t + '×' + n) } : {}),
      }
  }
  // 一句小指令 → 公理 + 路径。桥是 _主题.json：问句里的话先归到主题，再用主题词去撞标签。
  // wire_ask 已迁移到 features/insight.mjs（按需装：subfeature install insight）

  // 预演：把 ops 打在「当前快照灌出来的临时世界」上，跑闸，然后丢掉。不落盘、不涨版本。
  // wire_simulate 已迁移到 features/queries.mjs（按需装：subfeature install queries）

  // 按格位把世界铺成 7×10 棋盘：一格一块、块间留街、成员在块内按 id 排。
  // 确定性：同输入必得同位置。默认只预演，预演:false 才写盘。
  const disposeWireGrid = ctx.tools.register({
    name: 'wire_grid',
    description: 'Lay the world out as 70 districts on a fixed board. 预演 default true; 预演:false wr…',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: 'Directory whose world to lay out. Defaults to the workspace.' },
        维护: { type: 'boolean', description: '维护模式：允许越过免疫闸的内容下限（批量挪位不碰内容，一般用不到）。用了会落 _安全日志.jsonl' },
        预演: { type: 'boolean', description: 'true（默认）只算不写' },
        块: { type: 'number', description: '每格区块边长（格），默认 12' },
        街: { type: 'number', description: '区块之间的街宽（格），默认 6' },
      },
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      let dir = String(a.dir || '').trim()
      if (!dir) dir = wireWorldDir(ctx)
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }
      // 【身份闸】写入口第一行：只读世界硬拒（无参数可绕）；高危动词要 确认:true。
      const identityGate = assertWritable(dir, 'wire_grid', a)
      if (identityGate) return identityGate
      let mods = null
      try {
        mods = {
          world: await import(wireModuleUrl('world.mjs')),
          axes: await import(wireModuleUrl('axes.mjs')),
          checkers: await import(wireModuleUrl('checkers.mjs')),
        }
      } catch (error) {
        return { ok: false, error: 'wire modules failed to load: ' + ((error && error.message) || error) }
      }
      const world = placeWorldFor(dir, { world: mods.world })
      const snap = world.replayTo(world.worldVersion())
      if (!snap.ok) return { ok: false, dir, ...snap }
      const voc = readAxisVocab(dir, mods.axes.parseVocabulary)
      const coords = readAxisCoords(dir)
      if (!voc || !voc.顺序 || !voc.顺序.length) return { ok: false, dir, error: '没有 _坐标轴.json 词表，铺不了格位' }
      const g = mods.axes.groupByCell(snap.entities, voc, coords)
      const STEP = 2
      // 块大小按「最密的那一格」自动定：给多少块都行，挤不下就自己长大。
      // 不均匀的块会让棋盘歪掉，所以取全场最密那格统一尺寸（格子对齐比省地方重要）。
      let BLOCK = Number(a['块']) > 0 ? Number(a['块']) : 12
      const nMax = g.格子.reduce((m, r) => Math.max(m, r.list.length), 0)
      for (let i = 0; i < 10; i += 1) {
        const per = Math.max(1, Math.floor(BLOCK / STEP))
        const need = Math.ceil(nMax / per) * STEP
        if (need <= BLOCK) break
        BLOCK = need
      }
      const STREET = Number(a['街']) >= 0 ? Number(a['街']) : 6
      const PITCH = BLOCK + STREET
      const perRow = Math.max(1, Math.floor(BLOCK / STEP))
      const 断列 = (voc.轴.get(voc.顺序[0]) || [])
      const 界行 = (voc.轴.get(voc.顺序[1]) || [])
      const ops = []
      const moves = []
      let same = 0
      const place = (list, baseX, baseZ) => {
        const sorted = [...list].sort((x, y) => (String(x.id) < String(y.id) ? -1 : 1))
        sorted.forEach((e, k) => {
          const x = baseX + (k % perRow) * STEP
          const z = baseZ + Math.floor(k / perRow) * STEP
          const b = e.bbox || []
          if (Number(b[0]) === x && Number(b[2]) === z) { same += 1; return }
          const nx = [x, Number(b[1]) || 0, z, b[3] || 2, b[4] || 2, b[5] || 2]
          ops.push({ op: 'update', id: String(e.id), patch: { bbox: nx } })
          if (moves.length < 5) moves.push({ id: String(e.id), 格: e.__cell || '', 前: [b[0], b[2]], 后: [x, z] })
        })
      }
      for (const row of g.格子) {
        const [d, j] = String(row.格).split('/')
        const ci = 断列.indexOf(d)
        const rj = 界行.indexOf(j)
        if (ci < 0 || rj < 0) continue
        for (const e of row.list) e.__cell = row.格
        place(row.list, ci * PITCH, rj * PITCH)
      }
      if (g.杂项.length) {
        // 文件容器不进格（它们不是种子），但也不许悬在棋盘外 —— 放在棋盘下方单独一行。
        for (const e of g.杂项) e.__cell = '文件区'
        place(g.杂项, 0, 界行.length * PITCH)
      }
      const out = {
        ok: true, dir, 实体: snap.entities.length, 格位: g.格子.length,
        块: BLOCK, 街: STREET, 需要移动: ops.length, 已在原位: same,
        棋盘范围: [断列.length * PITCH - STREET, (界行.length + (g.杂项.length ? 1 : 0)) * PITCH - STREET],
        样例: moves,
        布局: '七断十界棋盘（块 ' + BLOCK + ' / 街 ' + STREET + '）',
      }
      if (a['预演'] === false) {
      // 维护模式要能穿透到 world.mjs 的免疫闸（否则报错让你传、而这里吃不到）
      const 前跨度 = spanOf(world)
      const 前盒 = boxMapOf(world)
      const r = world.edit(ops, { 维护: a.维护 === true })
        out.写入结果 = r && r.success === true ? 'ok' : (r && r.error_code) || 'failed'
        if (!(r && r.success === true)) out.失败说明 = (r && r.message) || ''
        const saved = persistWireWorld(dir, world, mods.checkers && mods.checkers.runAll, a)
        out.已存盘 = saved && saved.ok ? true : (saved && saved.error) || false
        out.世界版本 = world.worldVersion()
        // 【落位留账】网格和 place 一样是"一次动一片"，账本只记一笔，别让它在日志里散成 N 条。
        const 后跨度 = spanOf(world)
        out.动了 = movedBetween(前盒, boxMapOf(world))
        out.跨度 = { 前: 前跨度.跨度, 后: 后跨度.跨度 }
        out.操作账 = noteOp(dir, {
          动词: 'wire_grid', 模式: '七断十界棋盘 · 块 ' + BLOCK + ' / 街 ' + STREET,
          新增: 0, 会动: out.动了,
          跨度前: 前跨度.跨度, 跨度后: 后跨度.跨度,
          actor: String(a.actor || a.__actor || 'ai'),
          参数: { 块: BLOCK, 街: STREET, 格位: g.格子.length },
          版本: world.worldVersion(),
        }) ? WIRE_OP_LEDGER + '（独立旁账，压缩不折）' : '记账失败'
      } else {
        out.注 = '这是预演：一格里都没动'
      }
      return out
    },
  })

  // ---------------------------------------------------------------- 夺回：退回到某个 seq
  // 【借建造侧的撤销步】voxel 那边一步操作 = 一个可回放的撤销步；知识显形原来只有只读的 replayTo，
  //   看得见历史却回不去（07 §十一·补 3 的"夺回"）。现在把"改回去"补成写入口。
  //   做法是追加补偿 delta，不是回滚日志（日志不可变）。
  const disposeWireRevert = ctx.tools.register({
    name: 'wire_revert',
    description: 'Rewind the world for a directory to a previous seq (from wire_query 世界.版本 or wir…',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: 'Directory whose world to rewind. Defaults to the workspace.' },
        维护: { type: 'boolean', description: '维护模式：回退会让内容下降，低于历史最高下限时只有带这个才放行。回执带 豁免:true 并落 _安全日志.jsonl' },
        to: { type: 'number', description: '目标 seq（世界版本号）' },
      },
      required: ['to'],
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      let dir = String(a.dir || '').trim()
      if (!dir) dir = wireWorldDir(ctx)
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }
      // 【身份闸】写入口第一行：只读世界硬拒（无参数可绕）；高危动词要 确认:true。
      const identityGate = assertWritable(dir, 'wire_revert', a)
      if (identityGate) return identityGate
      let mods = null
      try {
        mods = {
          world: await import(wireModuleUrl('world.mjs')),
          checkers: await import(wireModuleUrl('checkers.mjs')),
          extract: await import(wireModuleUrl('extract.mjs')),
          revert: await import(wireModuleUrl('revert.mjs')),
        }
      } catch (error) {
        return { ok: false, error: 'wire modules failed to load: ' + ((error && error.message) || error) }
      }
      const world = placeWorldFor(dir, mods)
      // 【落位留账 · 改前】revert 是整世界回退，动的是一整片 bbox。
      const 前跨度 = spanOf(world)
      const 前盒 = boxMapOf(world)
      const r = mods.revert.applyRevert(world, a.to)
      if (!r.ok) return { ok: false, dir, ...r }
      // 退回之后入度变了，高度要跟着退
      const rg = regrowByInDegree(world, mods.extract)
      const saved = persistWireWorld(dir, world, mods.checkers && mods.checkers.runAll, a)
      const gate = mods.checkers.runAll(world)
      const 后跨度 = spanOf(world)
      const 会动 = movedBetween(前盒, boxMapOf(world))
      noteOp(dir, {
        动词: 'wire_revert', 模式: '回退到 seq ' + r.seq,
        新增: 0, 会动,
        跨度前: 前跨度.跨度, 跨度后: 后跨度.跨度,
        actor: String(a.actor || a.__actor || 'ai'),
        版本: world.worldVersion(),
      })
      return {
        ok: true, dir, 退到: r.seq, 计划: r.计划, applied: r.applied,
        ...(r.blocked && r.blocked.length ? { blocked: r.blocked } : {}),
        ...(r.摘掉引用 && r.摘掉引用.length ? { 摘掉引用: r.摘掉引用 } : {}),
        长高: rg.grown, 变矮: rg.shrunk,
        会动, 跨度: { 前: 前跨度.跨度, 后: 后跨度.跨度 },
        世界版本: world.worldVersion(), checksum: world.checksum(),
        过闸: gate.violated.length === 0,
        ...(gate.violated.length ? { 违反: gate.violated.slice(0, 5) } : {}),
        已存盘: saved && saved.ok ? true : (saved && saved.error) || false,
        存盘被拒: (saved && !saved.ok && Array.isArray(saved.violated))
          ? saved.violated.map((v) => v.check + '｜' + String(v.detail || '').slice(0, 80)) : null,
      }
    },
  })
  // 【这是"世界只有一个来源"的那道门】世界不再直接读用户目录；AI 判断哪一个文件算知识，
  //   就把它复制进 `<工作区>/知识大陆/`，并在这里留下一条证据（源路径 + 目标 + 时间）。
  //   wire_place 之后只认这个文件夹 —— 于是"世界里没有垃圾"是由**入口只有这一个**保证的，
  //   不是靠目录黑名单（黑名单永远漏，而且那是我们的审美）。
  // ---------------------------------------------------------------- 改判据：规则也是数据
  // 【这是"AI 建造世界"的正题】07 §八·补：判定权归检查器集合，不归建造者；
  //   §十·补二②：提交一条新约束 delta ⟹ 原本 pass 的实体被同一检查器判 fail ⟹ 世界内可编程。
  //   所以 AI 真正能"造世界"的动作不是往里塞知识，是改判据。
  //   规则进同一本日志（act='rule'），可回放、可回滚；谓词是白名单纯函数，不接受任意代码。
  const disposeWireRule = ctx.tools.register({
    name: 'wire_rule',
    description: 'Change the WORLD\\\'S JUDGEMENT, not its content — submit or retract a constraint…',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: 'Directory whose world to change. Defaults to the workspace.' },
        add: {
          type: 'object',
          description: '要提交的规则：{name, when:{type?,tag?}, check:{predicate,params}, message?}',
        },
        remove: { type: 'string', description: '要撤回的规则名' },
        list: { type: 'boolean', description: 'true = 只列出当前自定义规则' },
      },
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      let dir = String(a.dir || '').trim()
      if (!dir) dir = wireWorldDir(ctx)
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }
      // 【身份闸】写入口第一行：只读世界硬拒（无参数可绕）；高危动词要 确认:true。
      const identityGate = assertWritable(dir, 'wire_rule', a)
      if (identityGate) return identityGate
      let mods = null
      try {
        mods = { world: await import(wireModuleUrl('world.mjs')), checkers: await import(wireModuleUrl('checkers.mjs')) }
      } catch (error) {
        return { ok: false, error: 'wire modules failed to load: ' + ((error && error.message) || error) }
      }
      const world = placeWorldFor(dir, mods)
      if (a.list === true) return { ok: true, dir, 规则: world.rules(), 可用谓词: world.rulePredicates() }
      if (a.remove !== undefined) {
        const r = world.removeRule(a.remove)
        if (!r.success) return { ok: false, dir, error: r.error_code, message: r.message }
        const saved = persistWireWorld(dir, world, mods.checkers && mods.checkers.runAll, a)
        return { ok: true, dir, 已撤回: a.remove, 世界版本: world.worldVersion(), 已存盘: saved && saved.ok ? true : (saved && saved.error) || false }
      }
      if (!a.add) return { ok: false, error: '给 add（提交）或 remove（撤回）或 list:true' }
      // 参数键必须对：谓词按 p.tag / p.n / p.kind 取值，键写错不报错，
      // 只会让规则变成「永远拒绝」（实测 max_links 写成 {max:1} → 上限 undefined）。
      const NEED_KEYS = {
        require_tag: ['tag'], forbid_tag: ['tag'],
        max_links: ['n'], max_kind: ['kind', 'n'], min_height: ['n'],
      }
      const addDef = a.add || {}
      const pred = String((addDef.check && addDef.check.predicate) || addDef.predicate || '')
      const params = (addDef.check && addDef.check.params) || addDef.params || {}
      if (NEED_KEYS[pred]) {
        const missing = NEED_KEYS[pred].filter((k) => params[k] === undefined || params[k] === null)
        if (missing.length) {
          return {
            ok: false, dir, error: 'bad_params',
            message: `谓词 ${pred} 要 params 里的 ${NEED_KEYS[pred].join(' / ')}，缺 ${missing.join(' / ')}`,
            你给的键: Object.keys(params), 期望: NEED_KEYS[pred], 可用谓词: world.rulePredicates(),
          }
        }
      }
      const r = world.addRule(a.add)
      if (!r.success) {
        return { ok: false, dir, error: r.error_code, message: r.message, suggested_fix: r.suggested_fix, 可用谓词: world.rulePredicates() }
      }
      const saved = persistWireWorld(dir, world, mods.checkers && mods.checkers.runAll, a)
      return {
        ok: true, dir, 已提交: r.rule, 规则数: world.rules().length,
        世界版本: world.worldVersion(), 已存盘: saved && saved.ok ? true : (saved && saved.error) || false,
        存盘被拒: (saved && !saved.ok && Array.isArray(saved.violated))
          ? saved.violated.map((v) => v.check + '｜' + String(v.detail || '').slice(0, 80)) : null,
        下一步: '用它跑一次 wire_update / add 看它是否真的拒绝 —— 拒绝才算规则生效（07 §十·补二②）',
      }
    },
  })

  // ------------------------------------------------ 准入：把合格知识搬进世界文件夹
  const disposeWireAdmit = ctx.tools.register({
    name: 'wire_admit',
    description: 'Admit knowledge into the world MIRROR (copy files into <dir>).you (the AI) decid…',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: '要把知识准入到哪个世界存档目录（与 wire_query / wire_place 的 dir 同一宇宙，不是源目录）。不给则 <工作区>/知识大陆。' },
        源: { type: 'string', description: '源目录（绝对路径）。不给则用工作区。' },
        files: { type: 'array', description: '相对 源 的文件路径数组，如 ["知识库/示例.md"]', items: { type: 'string' } },
        全部: { type: 'boolean', description: 'true = 把 源 下所有 .md/.txt 都准入（谨慎）' },
        理由: { type: 'string', description: '一句话说明为什么这批算知识资产（会写进清单，作为证据）' },
        // 【坐标入口】2026-12-11 补：位置是派生量，但「断:界」这个**判读**没人做过入口 ——
        //   实测：单条新增只走目录兜底，格子只在「按坐标全量重排」时生效，而坐标表 458 行是手写的。
        //   所以放在提炼那一刻收：按 _坐标轴.json 的词表校验，写进 _坐标.json，place 按坐标时才进格。
        坐标: { type: 'string', description: '这条知识属于哪一格，写法 "断:晶 界:墓园"（只对单文件准入有效）。值必须在 <dir>/_坐标轴.json 的词表里；不给就回执点名「不会进格子」' },
        坐标表: { type: 'object', description: '多文件时逐份给坐标：{"相对路径": "断:晶 界:墓园"}。与 坐标 二选一。' },
        新增: {
          type: 'array',
        description: 'AI 自己写的新知识（不是搬运）。每项 {名, 内容}：名是世界文件夹里的文件名（可含子目录），内容是该文件的全文。写完后世界会给判定意见。',
          items: {
            type: 'object',
            properties: { 名: { type: 'string' }, 内容: { type: 'string' } },
            required: ['名', '内容'],
          },
        },
        // 【2026-12-11 陌生代理实测撞出来的四个缺参】它的原话：确认:true 不在 schema 里，
        //   但 _世界身份.json 要求高危操作必须带 —— 工具描述和世界规则不一致，第一次调用必被拒。
        //   待审/候选区 是我新加的候选区闸，之前也没登记，等于"能用的参数在文档里不存在"。
        确认: { type: 'boolean', description: '高危动词的身份闸：世界要求「写确认=高危」时必须传 true（只认布尔 true）' },
        强制: { type: 'boolean', description: '绕过「谁需要它」与「成批」两道闸，接受无人认领的准入。用之前想清楚：这条以后没人会来找它' },
        待审: { type: 'boolean', description: 'true = 只放进候选区（默认在插件私有运行区；已有用户自建的 知识大陆-候选区 则沿用），世界一个字节不写；认领用 wire_review 打勾，打勾后再走一次正式准入' },
        候选区: { type: 'string', description: '候选区目录（绝对路径）。不给则沿用已有的 知识大陆-候选区，否则用插件私有运行区/候选区' },
      },
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      const mirror = String(a.dir || '').trim() || wireMirrorDir(ctx)
      if (!mirror) return { ok: false, error: '没有工作区目录' }
      // 【身份闸】写入口第一行：只读世界硬拒（无参数可绕）；高危动词要 确认:true。
      //   ⚠ 这里传的是 mirror 不是 dir —— 本工具的作用域里没有 dir（2026-12-10 盲测实测：
      //   传 dir 直接 ReferenceError，准入这条路整个崩掉，而且不报"被闸拒"，只报崩溃）。
      const identityGate = assertWritable(mirror, 'wire_admit', a)
      if (identityGate) return identityGate
      // 【准入门·第三道：谁需要它】2026-12-11 加，同日按资深助手的口径收紧。
      //   前两道（成条率 / 成堆）判的是「形状像不像知识」，实测挡不住原料库（杂库 50 段 49 段格式齐），
      //   也挡不住「166 段全是孤岛」。这条判的是关系：这份知识**被谁要**。
      //   ⚠ 只认世界里的东西：理由里写 `待办·<id 或事项>` / `服务·<id 或事项>`，那个名字必须在世界里
      //   找得到（id 直接命中，或唯一一条带该标签）。**文字指向（"给：张三"）不算** —— 那等于又开一个自签口。
      const 理由原文 = String(a['理由'] || '').trim()
      const 指向名 = [...理由原文.matchAll(/(?:待办|服务)·([^\s，,；;：:（）()、。]+)/g)].map((m) => m[1])
      let 指向 = null
      if (指向名.length) {
        let w = null
        try {
          const wm = await import(wireModuleUrl('world.mjs'))
          w = placeWorldFor(mirror, { world: wm })
        } catch (error) {
          return { ok: false, dir: mirror, 拒: '谁需要它', why: '读不到世界，无法核对指向：' + ((error && error.message) || error) }
        }
        for (const tok of 指向名) {
          // 【带前缀的 id 也要试】2026-12-11 陌生代理实测：理由写 `待办·X` 永远匹配不上——
          //   上面正则只抓 `X`（前缀被吃掉），而真实体的 id 却叫 `待办·X`。
          //   于是一个诚实准入被逼去用 强制:true，等于把"有主"这道闸变成了摆设。
          const e = w.get(tok) || w.get('待办·' + tok) || w.get('服务·' + tok)
          if (e && !e.removed) { 指向 = { 名: tok, 命中: 'id', 实体: String(e.id) }; break }
          const 有该标签 = (t) => {
            const s = String(t)
            return s === tok || s === '待办·' + tok || s === '服务·' + tok
              || s.startsWith('待办·' + tok) || s.startsWith('服务·' + tok)
          }
          const hits = (w.all() || []).filter((x) => (x.tags || []).some(有该标签))
          if (hits.length) { 指向 = { 名: tok, 命中: '标签', 实体: String(hits[0].id), 命中条数: hits.length }; break }
        }
      }
      if (!指向 && a['强制'] !== true) {
        return {
          ok: false,
          dir: mirror,
          拒: '谁需要它',
          why: 指向名.length
            ? '指向不存在：理由里的「' + 指向名.join('、') + '」在世界里既不是实体 id，也没有实体带这个标签'
            : '准入理由没有指向：要写 `待办·<id 或事项>` 或 `服务·<id 或事项>`。'
              + '一条知识进世界要有主，否则它进去就是一条孤岛。',
          收到: 理由原文.slice(0, 80) || '(空)',
          怎么写: '理由: "待办·<实体 id 或那条待办的事由>：因为…" —— 名字必须世界里查得到',
          怎么办: '先在世界里立那条待办（wire_tag 加一条 待办·…）再来准入；或传 强制:true 接受「无人认领」入册',
        }
      }
      let src = String(a['源'] || '').trim()
      if (!src) src = resolveWorkspaceDir(ctx) || ''
      if (!src) return { ok: false, error: '没有源目录' }
      try { if (!statSync(src).isDirectory()) return { ok: false, error: '源目录不存在: ' + src } } catch (error) {
        return { ok: false, error: '源目录不存在: ' + src }
      }

      const want = []
      if (a['全部'] === true) {
        const walk = (abs, rel) => {
          for (const it of readdirSync(abs, { withFileTypes: true })) {
            if (it.name.startsWith('.') || it.name === 'node_modules') continue
            const childAbs = join(abs, it.name)
            const childRel = rel ? rel + '/' + it.name : it.name
            if (it.isDirectory()) walk(childAbs, childRel)
            else if (/\.(md|txt)$/i.test(it.name)) want.push(childRel)
          }
        }
        walk(src, '')
      } else {
        for (const f of (Array.isArray(a.files) ? a.files : [])) {
          const rel = String(f || '').replace(/\\/g, '/').replace(/^\.\//, '').trim()
          if (rel) want.push(rel)
        }
      }
      const man = readWireManifest(mirror)
      const byTarget = new Map((man.条目 || []).map((x) => [x.目标, x]))
      const copied = []
      const skipped = []
      const failed = []
      // 判级结果按文件存（搬运循环里算，意见循环里用 —— 两个循环不共享局部变量）
      const 判级表 = new Map()
      // ---- 坐标入口（断:界）----
      // 【为什么在这里收】位置是派生量，但从"这条讲什么"到"断:X 界:Y"是**判读**，不是派生。
      //   判读最准的时刻就是提炼它的那一刻（AI 刚读完），所以放在准入里收，而不是事后手改 458 行旁表。
      //   词表由用户的 <dir>/_坐标轴.json 定（插件不内置字表）；值不合法只报不拒，别耽误知识进门。
      let 轴表 = null
      try {
        const v = JSON.parse(readFileSync(join(mirror, '_坐标轴.json'), 'utf8'))
        轴表 = (v && (v.轴 || v)) || null
      } catch (error) { 轴表 = null }
      const 待写坐标 = new Map()      // 段标题 → ["断:x", "界:y"]
      const 坐标问题 = []
      const 无坐标 = []               // 进来但没给坐标：会落在兜底街、永远进不了格
      const 无引用 = []               // 正文里没有任何 [[段名]] / xxx.md：进去必是孤岛
      const 解析坐标 = (raw) => {
        const s = Array.isArray(raw) ? raw.join(' ') : String(raw == null ? '' : raw)
        const out = []
        for (const m of s.matchAll(/(断|界)\s*[:：]\s*([^\s，,；;、]+)/g)) {
          const 轴 = m[1], 值 = m[2].trim()
          if (!轴表) return { 错: '世界里没有 _坐标轴.json 词表，无法校验（先放词表再给坐标）' }
          const 可选 = Array.isArray(轴表[轴]) ? 轴表[轴].map(String) : null
          if (!可选) return { 错: '词表里没有「' + 轴 + '」这根轴' }
          if (!可选.includes(值)) return { 错: 轴 + ':' + 值 + ' 不在词表里（可选：' + 可选.join('／') + '）' }
          out.push(轴 + ':' + 值)
        }
        if (out.length !== 2 || !out.some((x) => x.startsWith('断:')) || !out.some((x) => x.startsWith('界:'))) {
          return { 错: '要同时给 断:… 和 界:…，收到「' + s.trim() + '」' }
        }
        return { 值: out }
      }
      // 【成批闸：判的是「一次几份」，不是「内容好不好」】2026-12-11。
      //   用户的话：不要限制这么死 —— 所以这里只挡"整棵树一次性倒进来"这一种动作：
      //   超过 10 份就要求显式 强制:true，回执说清这是"整批准入"。
      //   它不判格式、不判硬度、不看内容，只提醒"这一批你有没有逐份看过"。
      if (want.length > 10 && a['强制'] !== true) {
        return {
          ok: false, dir: mirror, 拒: '成批',
          why: '这一批有 ' + want.length + ' 份。一次进十几份，多半不是提炼过的精华，是整份文件夹。',
          怎么办: '挑出真正该进世界的那几份再调一次（一次十来份是顺手的）；'
            + '确实要整批进就传 强制:true —— 回执会把这一批记成「整批准入」，账上看得出来',
          收到: want.slice(0, 10),
        }
      }
      // ---- 【候选区：先不进门】2026-12-11 ----
      // 用户要的那道"打勾"：AI 提炼完先把东西放进候选区，世界（镜界）一个字节都不写；
      // 等人/AI 在清单上逐条认领过，再走正式准入。这样"随手存"在物理上就做不到。
      // 候选区放在**世界目录之外**（放里面会被 place 一起抽进来，等于没拦住）。
      if (a['待审'] === true) {
        const 候选根 = String(a['候选区'] || '').trim() || candidateRootFor(mirror)
        const 清单文件 = join(候选根, '_候选清单.json')
        let 清单 = { 版本: 1, 条目: [] }
        try { 清单 = JSON.parse(readFileSync(清单文件, 'utf8')) || 清单 } catch (error) { /* 第一次 */ }
        const 已有 = new Map((清单.条目 || []).map((x) => [String(x.文件), x]))
        const 进 = []
        const 挡 = []
        for (const rel of want) {
          const from = resolve(src, ...rel.split('/'))
          let text = null
          try { text = String(readFileSync(from, 'utf8')).replace(/^\uFEFF/, '') } catch (error) {
            挡.push({ rel, why: '读不到源文件：' + from }); continue
          }
          // 坐标照收、照样校验；不合法只记问题，不挡它进候选区（候选区本来就是待判的）
          const 坐标原 = (a['坐标表'] && typeof a['坐标表'] === 'object' && a['坐标表'][rel])
            || (want.length === 1 ? a['坐标'] : null)
          let 坐标 = null
          let 坐标错 = null
          if (坐标原) {
            const r = 解析坐标(坐标原)
            if (r.错) 坐标错 = r.错
            else 坐标 = r.值
          }
          let 段数 = 0
          try {
            const ex2 = await import(wireModuleUrl('extract.mjs'))
            段数 = (ex2.extractFromText(text, { file: rel }) || []).length
          } catch (error) { 段数 = 0 }
          const to = join(候选根, ...rel.split('/'))
          try {
            mkdirSync(dirnameOf(to), { recursive: true })
            writeFileSync(to, text, 'utf8')
          } catch (error) { 挡.push({ rel, why: '写不进候选区：' + String((error && error.message) || error) }); continue }
          已有.set(rel, {
            文件: rel, 源: from, 时间: new Date().toISOString(),
            段数, 理由: String(a['理由'] || '').slice(0, 200),
            ...(坐标 ? { 坐标 } : {}), ...(坐标错 ? { 坐标问题: 坐标错 } : {}),
            状态: '待认领',
          })
          进.push(rel)
        }
        清单.条目 = [...已有.values()].sort((x, y) => (x.文件 < y.文件 ? -1 : 1))
        try { writeFileSync(清单文件, JSON.stringify(清单, null, 2) + '\n', 'utf8') } catch (error) {
          return { ok: false, dir: mirror, error: '候选清单写不进：' + String((error && error.message) || error) }
        }
        return {
          ok: true, dir: mirror, 候选区: 候选根,
          进候选区: 进.length, 挡住: 挡.length,
          ...(挡.length ? { 挡住的: 挡.slice(0, 5) } : {}),
          候选总数: 清单.条目.filter((x) => x.状态 === '待认领').length,
          提示: '这些东西**没有进世界**：文件在候选区，条目状态是「待认领」。'
            + '认领用 wire_review（列清单／打勾／拒），打勾后才走正式准入。',
        }
      }
      // 成条率()：数「按本插件的四段齐记号（髓/机制/判据）算，这份像不像作者的笔记」。
      //   ⚠ 它**不再参与任何拒绝分支**（2026-12-11 用户否掉：格式是作者专属的，不是判据）。
      //   现在只用于回执里的 格式观察，让 AI 知道自己这份"像不像我的笔记"，据此自己决定要不要改。
      //   历史：这条曾被当硬闸（成条率 <50% 拒），代价是误杀形状合格、用词不同的文件 —— 已撤。
      function 成条率(text) {
        const 段 = String(text).split(/\n(?=#{1,2}\s)/).filter((s) => /^#{1,2}\s/.test(s))
        if (!段.length) return { 段数: 0, 成条: 0, 率: 0 }
        let 成 = 0
        for (const s of 段) {
          const 有 = (re) => re.test(s)
          if (有(/髓[：:]/) && 有(/机制[：:]|链[：:]/) && 有(/判据[：:]|钥[：:]/)) 成 += 1
        }
        return { 段数: 段.length, 成条: 成, 率: 段.length ? 成 / 段.length : 0 }
      }
      const authored = []          // AI 自己写的（要另外给判定意见）
      // 「四段齐」只是**本插件作者自己的笔记记号**（髓/机制/判据/边界），不是准入判据。
      //   2026-12-11 用户当面否掉，理由照录：格式是作者专属的，别人有自己的格式；
      //   拿它当硬闸＝要求所有用户改用我的格式，还会误杀形状合格、用词不同的文件。
      //   所以这条只报不拦 —— 与 wire_place 的 成条检查 口径一致。
      const 格式观察 = []
      const 单条观察 = []          // 只抽出一条的文件：世界会把整篇当一条，提醒加 `##` 切点
      // 抽取器：和 place 用的是同一个函数 —— 闸量「世界会抽出几条」，不量「有几个 ##」
      let 抽取器 = null
      try { 抽取器 = await import(wireModuleUrl('extract.mjs')) } catch (error) { 抽取器 = null }

      // ---- 一、AI 直接写在世界文件夹里的新知识 ----
      // 【为什么允许写】搬用户已有的知识只是第一步；真正的价值是 AI 看到盲区后**补全**它。
      //   写进来的东西和搬进来的一样，都要过世界那一关 —— 好不好由世界报，不由 AI 自称。
      for (const item of (Array.isArray(a['新增']) ? a['新增'] : [])) {
        const raw = String((item && item['名']) || '').replace(/\\/g, '/').trim()
        const text = String((item && item['内容']) || '').replace(/^\uFEFF/, '')
        // 路径安全：不许 .. 穿越、不许绝对路径、必须是 .md/.txt
        if (!raw || raw.includes('..') || /^[a-zA-Z]:/.test(raw) || raw.startsWith('/')) {
          failed.push({ rel: raw || '(空名)', why: '文件名非法' }); continue
        }
        if (!/\.(md|txt)$/i.test(raw)) { failed.push({ rel: raw, why: '只收 .md / .txt' }); continue }
        if (!text.trim()) { failed.push({ rel: raw, why: '内容为空' }); continue }
        const to = join(mirror, ...raw.split('/'))
        try {
          mkdirSync(dirnameOf(to), { recursive: true })
          let same = false
          try { same = readFileSync(to, 'utf8') === text } catch (error) { same = false }
          if (same) skipped.push(raw)
          else { writeFileSync(to, text, 'utf8'); copied.push(raw); authored.push(raw) }
          byTarget.set(raw, {
            目标: raw, 源: '(AI 生成)', 时间: new Date().toISOString(),
            理由: String(a['理由'] || 'AI 补全知识盲区').slice(0, 200), 作者: 'AI',
            哈希: createHash('sha256').update(text, 'utf8').digest('hex'),
          })
          // 【坐标也要写】2026-12-11 陌生代理实测：新增 这条路径只写文件、不写 _坐标.json，
          //   于是「同一份知识，走搬运就进格、走新增就落兜底街」—— 两条路不等价，而没任何文档说。
          //   这里补上与搬运路径同口径的处理：坐标表[文件] 优先，单份时允许直接用 坐标。
          {
            const 坐标原 = (a['坐标表'] && typeof a['坐标表'] === 'object' && a['坐标表'][raw])
              || ((Array.isArray(a['新增']) && a['新增'].length === 1) ? a['坐标'] : null)
            if (坐标原) {
              const r = 解析坐标(坐标原)
              if (r.错) 坐标问题.push({ rel: raw, 错: r.错 })
              else {
                let 抽出2 = []
                try { 抽出2 = (抽取器 ? 抽取器.extractFromText(text, { file: raw }) : []) || [] } catch (error) { 抽出2 = [] }
                for (const e of 抽出2) {
                  待写坐标.set(String(e.title || ''), r.值)
                  // 【同时按 id 存】2026-12-11 陌生代理实测：标题含 ：，、 时标签会被切开，
                  //   布局按标签查不到坐标 → 进不了格子。id 不受标点影响，按 id 存才稳。
                  if (e.id) 待写坐标.set(String(e.id), r.值)
                }
              }
            } else 无坐标.push(raw)
          }
        } catch (error) { failed.push({ rel: raw, why: String((error && error.message) || error) }) }
      }

      // ---- 二、搬运用户已有的知识 ----
      for (const rel of want) {
        const from = resolve(src, ...rel.split('/'))
        let text = null
        // 【报错要报到底是谁】2026-12-11 意见箱第 3 条：原来只说「读不到源文件」，不说拼出来的
        //   绝对路径，也不说子目录名要带下划线（`_散件归档-…`），前人为此踩了 14 次。
        try { text = readFileSync(from, 'utf8') } catch (error) {
          failed.push({
            rel,
            why: '读不到源文件：' + from,
            怎么办: '路径 = 源目录 + files 里给的相对路径。子目录名要写全（含下划线开头的目录，如 _散件归档-20261010）；'
              + '不确定就先 wire_find 或直接用绝对路径试一次',
          })
          continue
        }
        // 【BOM 不算内容】2026-12-11 实测：同一份 md 带 UTF-8 BOM 时被判「0 段」直接拒，
        //   去掉 BOM 就全过 —— 判的是字节不是语义。用户的编辑器（含 PowerShell）默认就带 BOM，
        //   这是误杀。读进来先剥掉，落盘也写剥过的（后续 place 读到的是同一份干净文本）。
        text = String(text).replace(/^\uFEFF/, '')
        // 【量的口径：世界会抽出几条，不是「有几个 ##」】2026-12-11 改。
        //   上一版这里用手写的正则数 `##`，判的是"字节像不像我的格式"，还误杀了带 BOM 的文件。
        //   现在直接问抽取器（place 用的同一个函数）：它抽出几条，才是世界真实的收益。
        //   ⚠ 自测结论（探针实测）：抽取器对任何 md 至少给 1 条（无标题时按文件名兜底），
        //     所以「0 段」这件事根本不存在 —— 那条拒绝分支是纯误杀，已删。
        let 抽出 = []
        try { 抽出 = (抽取器 ? 抽取器.extractFromText(text, { file: rel }) : []) || [] } catch (error) { 抽出 = [] }
        const 检 = 成条率(text)
        // ---- 引用预算：不在于禁，在于**当场点名**它进去会不会是孤岛 ----
        //   写法与 extract 的 refNames 保持一致（[[]] 与 xxx.md 两种），否则就成了另一套标准。
        const 引用数 = (text.match(/\[\[[^\[\]\n]{1,120}\]\]/g) || []).length
          + (text.match(/[^\s，。、；：！？（）()\[\]【】「」『』《》`"'|>]+\.md\b/gi) || []).length
        if (引用数 === 0) 无引用.push(rel)
        // ---- 【判级：堵"案例冒充种子"这个洞】2026-12-11 ----
        //   用户发现：世界对质量零门槛。格式不该卡（他说得对），但"级"必须卡 ——
        //   而我把这两件事合成一件一起降级了。这里只拒最窄的一类：缺髓，或缺机制且缺界。
        //   级·地方 照样进（用户的写法、具体场景都是真知识），但要打标；只有"根本没结构"的才拒。
        let 判级 = null
        try {
          const gm = await import(wireModuleUrl('grade.mjs'))
          判级 = gm.gradeText(text, { file: rel })
          if (判级 && 判级.级 === '不能进' && a['强制'] !== true) {
            // 【回执要可行动】2026-12-11 解释器侧的吐槽：连拒三次只报「缺髓/缺机制」，不指哪句改。
            //   这里给每个缺项一句改法（照着写一行就能过），并把该段首行原样带出来，别让人猜是哪段。
            const 改法表 = {
              缺髓: '把该段结论写成一行「髓：…」（一句本质，带一个可观察动作）',
              缺机制: '加一行「链：A → B → C」或「机制：…」（写清依赖/流程）',
              缺链: '加一行「链：A → B → C」或「机制：…」',
              '缺机制/链': '加一行「链：A → B → C」或「机制：…」（写清依赖/流程）',
              缺判据: '加一行「判据：…有没有／是否…」（可复核，能机检）',
              '缺判据/钥': '加一行「判据：…有没有／是否…」；或加一行「钥：看…／怎么查」',
              缺钥: '加一行「钥：看…／怎么查」',
              缺边界: '加一行「界：…时本律不成立」',
            }
            const 明细 = (判级.明细 || []).slice(0, 2).map((d) => ({
              段: d.段,
              缺: d.缺,
              首行: String((d.行 || '') || '').slice(0, 60),
              改法: (d.缺 || []).map((k) => 改法表[k] || ('补 ' + k)).join('；'),
            }))
            failed.push({
              rel,
              why: '判级：不能进（' + (判级.明细[0] && 判级.明细[0].缺.join('、') || '缺结构') + '）',
              怎么办: 明细.length ? 明细.map((d) => '段「' + d.段 + '」：' + d.改法).join('；')
                : '补上 髓（一句本质）/ 机制 / 边界（什么情况下不成立）再准入；确实要收也传 强制:true',
              判级: 明细,
            })
            continue
          }
          判级表.set(rel, 判级)
        } catch (error) { 判级 = null }
        // ---- 这条文件的坐标（多文件用 坐标表[rel]，单文件允许直接用 坐标）----
        {
          const 坐标原 = (a['坐标表'] && typeof a['坐标表'] === 'object' && a['坐标表'][rel])
            || (want.length === 1 ? a['坐标'] : null)
          if (坐标原) {
            const r = 解析坐标(坐标原)
            if (r.错) 坐标问题.push({ rel, 错: r.错 })
            else for (const e of (抽出 || [])) {
              待写坐标.set(String(e.title || ''), r.值)
              // 【同时按 id 存】理由同上：标题带标点会让标签切碎，按 id 存才查得到。
              if (e.id) 待写坐标.set(String(e.id), r.值)
            }
          } else if ((抽出 || []).length) 无坐标.push(rel)
        }
        // 【只抽出一条 = 世界会把整篇当一条】不是错，但要让人知道：想每段各占一格，切点得是 `#`/`##`。
        if (抽出.length <= 1) {
          单条观察.push({
            rel,
            抽出: 抽出.length,
            说明: '世界会把这份当成一整条（切点只认 `#` / `##` 标题）；想每段各占一格，就在每段前加 `##`',
          })
        }
        // 【格式从「拒」降成「报」】见上面 格式观察 的注释。
        if (检.段数 > 0 && 检.率 < 0.5) {
          格式观察.push({
            rel, 段数: 检.段数, 本插件记号覆盖: Math.round(检.率 * 100) + '%',
            说明: '只说明"像不像作者的笔记"（髓/机制/判据），不是合格判据；你的格式不必长成这样',
          })
        }
        if (检.段数 >= 30 && a['强制'] !== true) {
          failed.push({
            rel,
            why: '成堆：单个文件 ' + 检.段数 + ' 个 `##` 段 —— 一次几十段，多半是整份文档而不是提炼过的精华',
            怎么办: '只留下真正该进世界的几段；确要整份进就传 强制:true（它会被记成"整份准入"）',
          })
          continue
        }
        const to = join(mirror, ...rel.split('/'))
        try {
          mkdirSync(dirnameOf(to), { recursive: true })
          // 已经准入过且内容一致 → 不动（幂等：重复准入不该改世界）
          let same = false
          try { same = readFileSync(to, 'utf8') === text } catch (error) { same = false }
          if (same) { skipped.push(rel) } else { writeFileSync(to, text, 'utf8'); copied.push(rel) }
          byTarget.set(rel, { 目标: rel, 源: from, 时间: new Date().toISOString(), 理由: String(a['理由'] || '').slice(0, 200), 哈希: createHash('sha256').update(text, 'utf8').digest('hex') })
        } catch (error) { failed.push({ rel, why: String((error && error.message) || error) }) }
      }
      const next = { 版本: 1, 条目: [...byTarget.values()].sort((x, y) => (x.目标 < y.目标 ? -1 : 1)) }
      writeWireManifest(mirror, next)
      // ---- 写坐标表 ----
      // `_坐标.json` 是「断:界 声明」，而 bbox 才是屏幕上的真相（建世界·攻略 L40-46）：
      //   写进来只是让下一次 `wire_place {按坐标:true}` 有格子可落，不会自己移动已有实体。
      //   它是派生文件但改它就会改落格，所以每次写之前拍一份 .bak-prev。
      let 坐标写入 = 0
      if (待写坐标.size) {
        const F = join(mirror, '_坐标.json')
        let 表 = {}
        try { 表 = JSON.parse(readFileSync(F, 'utf8')) || {} } catch (error) { 表 = {} }
        try { copyFileSync(F, F + '.bak-prev') } catch (error) { /* 第一次还没有旧表 */ }
        for (const [题, 值] of 待写坐标) { if (题) { 表[题] = 值; 坐标写入 += 1 } }
        try { writeFileSync(F, JSON.stringify(表, null, 2) + '\n', 'utf8') } catch (error) {
          坐标问题.push({ rel: '(坐标表)', 错: '写不进 _坐标.json：' + String((error && error.message) || error) })
        }
      }

      // ---- 三、给 AI 的判定意见 ----
      // 【这是这个世界最值钱的反馈】不是"通过/不通过"，而是"你写的东西在世界里长什么样"：
      //   抽得出几条？和谁连着？引用的东西在不在？——这三条正是"够不够格进世界"的可测形式。
      //   不过滤、不拒绝（用户明确说不要候选区增加负担），只把话说清楚，让 AI 自己改。
      let 意见 = [], 准入合计 = { 段数: 0, 重复段数: 0, 孤岛段数: 0 }
      // 【未变的也要给判定】原来只评「这次复制进去的」，同一份第二次准入（未变）就没有意见了——
      //   但"它现在连不连得上"正是要看的东西，跟这次有没有复制无关。
      if (copied.length || skipped.length) {
        try {
          const ex = await import(wireModuleUrl('extract.mjs'))
          const ents = ex.extractFromDir(mirror)
          // 【搬运的也要给判定】原来只评 AI 自己写的；搬进来的同样是知识资产，
          //   更需要知道"它在世界里长什么样"（几条、连不连得上）——这才是提炼下一份的依据。
          const 评估 = new Set([...copied, ...skipped].map((p) => String(p)))
          const mine = ents.filter((e) => 评估.has(String(e.file || '').replace(/\\/g, '/')))
          // 【抽出来的链 ≠ 能落地的链】2026-12-11 实测：抽取按「当前文件名+标题」算 id，
          //   而世界里的旧实体可能还是旧 id ⟹ 引用解析成功、写世界时那条链是悬空的、被丢掉。
          //   所以这里要拿真世界对一遍：指着不存在的 id 的链，单独报出来。
          let 真世界 = null
          try {
            const wm = await import(wireModuleUrl('world.mjs'))
            真世界 = placeWorldFor(mirror, { world: wm })
          } catch (error) { 真世界 = null }
          const 活在 = (id) => {
            if (!真世界) return true
            const e = 真世界.get(String(id))
            return !!(e && !e.removed)
          }
          // 【两个当场能算的判据】2026-12-11 待办「准入要有测量」；口径只写在 量段集 里，回执与自测都读它。
          //   重复率：本段标题与世界已有标签重名的比例（重名＝同一件事进第二遍）。
          //   孤岛率：无出链**且**无入链的段比例（2026-12-11 收紧：入链在 extract 里就有，不必等落位；复核用 wire_links）。
          //   两条都**只报不拒** —— 阈值口径还没定，先让人看见数字。
          // 【重复率只比「标题」，不比分类词】2026-12-11 陌生代理实测：五份文件的重复率全是 50%，
          //   因为它拿实体的**任意标签**去比世界标签集，而 `判据`／`补`／`未经复核` 这种分类词全世界都有 —
          //   段里带一个就被判「重名」。四段里两段带 `判据` = 50%，跟内容重复毫无关系。
          //   改法：只比第一条标签（标题），且分类词不参与。
          const 泛词集 = new Set([
            '判据', '边界', '界', '补', '规则', '未经复核', 'ai', '攻略', '功能', '坞', '子功能',
            '助手', '待办', '状态', '笔记', '其他', '提示', '说明', '原则', '公理', '策略', '区·固定',
          ])
          // 【还要排除"它自己"】2026-12-11 复验：同一份再准入时重复率 75%——因为它自己的标题
          //   已经在世界里了，等于拿自己比自己。所以记下「标题 → 拥有它的实体 id」，
          //   只有当同名的实体**不属于本文件**时才算重复。
          const 世界标题归属 = new Map()
          for (const e of (真世界 ? 真世界.all() : [])) {
            if (e.removed) continue
            const t = String((e.tags || [])[0] || '')
            if (!t || 泛词集.has(t)) continue
            if (!世界标题归属.has(t)) 世界标题归属.set(t, new Set())
            世界标题归属.get(t).add(String(e.id))
          }
          const indeg = new Map()
          for (const e of ents) for (const l of (e.links || [])) {
            const to = String(l && l.to !== undefined ? l.to : l)
            indeg.set(to, (indeg.get(to) || 0) + 1)
          }
          for (const f of [...copied, ...skipped]) {
            const es = mine.filter((e) => String(e.file || '').replace(/\\/g, '/') === f)
            const ids = new Set(es.map((e) => String(e.id)))
            const outLinks = es.reduce((n, e) => n + (e.links || []).length, 0)
            const inLinks = [...ids].reduce((n, id) => n + (indeg.get(id) || 0), 0)
            const 悬空 = []
            for (const e of es) for (const l of (e.links || [])) {
              const to = String(l && l.to !== undefined ? l.to : l)
              if (!活在(to)) 悬空.push({ 从: String(e.tags && e.tags[0] || e.id), 指向: to })
            }
            const 本文件ids = new Set(es.map((e) => String(e.id)))
            // 【口径·唯一】重复＝标题级（只比第一条标签，排除泛词与本文件自身）。
            //   孤岛＝该段无出链且无入链（严格），不再单列"只看出链"的旧口径。
            const 段量 = 量段集(es, 世界标题归属, indeg, 泛词集)
            // 【为什么在这里累加】回执那一层已经没有 es 与入度，重算就是第二套口径
            //   （2026-12-11 的 孤岛率 就是这么分叉的）；段级明细仍在每份判定意见里。
            准入合计.段数 += 段量.段数
            准入合计.重复段数 += 段量.重复段数
            准入合计.孤岛段数 += 段量.孤岛段数
            //   —— 数字只报不拒：阈值口径还没定；识别的锚是 量段集，别在这里手抄算法。
            //   （这两个率只在 准入回执 与 静态自测 两处出现。）
            const tips = []
      // 【以判据为尺】表达形式是「键：值」行（链：/髓：/钥：/失效：…）。
            //   这是可以数的：数新文件里有多少条这种行。散文体数不出来 ——
            //   而散文体在这个世界里就是"抽不出结构"，不是"写得不好"。
            let text = ''
            try { text = readFileSync(join(mirror, ...f.split('/')), 'utf8') } catch (error) { text = '' }
            const fieldLines = (text.match(/^[^\s：:\n]{1,8}[：:]/gm) || []).length
            const 同构 = fieldLines >= 3
              ? '与公理同构（' + fieldLines + ' 条 键：值 行）'
              : '与公理不同构（' + fieldLines + ' 条 键：值 行）'
            // ⚠ 措辞守则：这是**建议**，不是格式要求。用户的知识用他自己的写法也算数。
            if (fieldLines < 3) tips.push('想要和世界既有条目同构，可以用「链：／髓：／钥：」这种键值行；不加也能进，只是检索时主要靠标题')
            if (es.length <= 1) tips.push('只抽出 1 个实体：用 `## 标题` 分段，世界才能把每条知识单独摆一格')
            if (outLinks === 0 && inLinks === 0) tips.push('没有任何连接：在世界里它是孤岛。引用已有条目（[[名字]]）或让别人引用它，它才有位置')
            if (outLinks === 0 && inLinks > 0) tips.push('只被引用、不引用别人：它是被当作底座的，确认它真的能承重')
            if (悬空.length) tips.push('有 ' + 悬空.length + ' 条引用指向世界里不存在的实体（悬空）—— 引用按标题或文件名解析，目标改过标题/文件名就会换 id，链会断')
            // 【本份已在世界里 ≠ 重复告警】2026-12-11 实测：同一份再准入一次，重复率显示 100%，
            //   但那是「它本来就在」，不是「进了第二遍」。所以只在这次真复制进去时才发告警。
            const 本份新入 = copied.includes(f)
            if (本份新入 && es.length && 段量.重复段数 / es.length > 0.2) tips.push('重复率 ' + Math.round(段量.重复段数 / es.length * 100) + '%：有段落的标题和世界里已有的重合，先确认是不是同一件事进了第二遍')
            意见.push({
              文件: f, 实体: es.length, 出链: outLinks, 入链: inLinks, 同构,
              本份状态: 本份新入 ? '这次新入' : '已在世界（未变）',
              ...(判级表.has(f) && 判级表.get(f) ? { 级: 判级表.get(f).级 } : {}),
              重复率: 段量.重复率,
              孤岛率: 段量.孤岛率,
              ...(悬空.length ? { 悬空引用: 悬空.slice(0, 3), 悬空条数: 悬空.length, 能落地的出链: outLinks - 悬空.length } : {}),
              ...(tips.length ? { 建议: tips } : { 判定: '结构和连接都成立' }),
            })
          }
        } catch (error) { 意见 = [{ 判定: '无法评估：' + String((error && error.message) || error) }] }
      }

      return {
        ok: true,
      世界文件夹: mirror,
        复制: copied.length,
        未变: skipped.length,
        失败: failed.length,
        清单条数: next.条目.length,
        ...(坐标写入 ? { 坐标写入: 坐标写入, 坐标说明: '已写进 _坐标.json；真正落到格子里要等一次 wire_place {按坐标:true}' } : {}),
        ...(无坐标.length ? { 没有坐标: 无坐标.slice(0, 8), 没有坐标说明: '这几份进了世界但没给 断/界 —— 会落在兜底街，永远进不了格。补法：再准入一次并带上 坐标:"断:X 界:Y"' } : {}),
        ...(无引用.length ? { 引用预算: 无引用.slice(0, 8), 引用预算说明: '这几份正文里没有任何 [[段名]] 或 xxx.md 引用 —— 进去必是孤岛。想连上，就在正文里指一条世界里已有的段名（wire_find 查得到）' } : {}),
        ...(坐标问题.length ? { 坐标问题: 坐标问题.slice(0, 6) } : {}),
                ...(格式观察.length ? { 格式观察: 格式观察.slice(0, 8), 格式观察条数: 格式观察.length, 格式观察说明: '四段齐是本插件作者的记号，只报不拦；不构成准入判据' } : {}),
        ...(authored.length ? { AI新增: authored.length } : {}),
        ...(意见.length ? {
          判定意见: 意见.slice(0, 6),
          判定意见条数: 意见.length,
          // 口径只说一次，别每份重复一遍（2026-12-11 陌生代理：五份就刷五遍，纯浪费）
          测量口径: '新段数＝本次准入覆盖的段数（复制＋未变，即判定意见覆盖的同一批）；重复率＝标题与世界已有标签重名比例（已排除泛词与本文件自身；比标题不比分类词）；孤岛率＝无出链且无入链的段比例（严格；复核用 wire_links）',
          ...(准入合计.段数 ? {
            新段数: 准入合计.段数,
            重复段数: 准入合计.重复段数, 重复率: Math.round(准入合计.重复段数 / 准入合计.段数 * 100) + '%',
            孤岛段数: 准入合计.孤岛段数, 孤岛率: Math.round(准入合计.孤岛段数 / 准入合计.段数 * 100) + '%',
          } : {}),
        } : {}),
        ...(单条观察.length ? { 单条观察: 单条观察.slice(0, 8), 单条观察条数: 单条观察.length } : {}),
        ...(failed.length ? { 失败明细: failed.slice(0, 5) } : {}),
      }
    },
  })

  // ---------------------------------------------------------------- 候选区复核（打勾）
  // 【为什么必须单独一个工具】2026-12-11 用户要的那道闸：AI 提炼完 → 进候选区 → 逐条认领 →
  //   认领了才进世界。没有这一步，"随手存"就是默认行为（今晚实测：一次 全部:true 能复制整棵树）。
  // 它**不写世界**：只动候选区里的文件与清单。打勾后回一份可直接喂给 wire_admit 的参数，
  //   准入仍然只有 admit 那一条写路径（不在这里再开第二条）。
  const disposeWireReview = ctx.tools.register({
    name: 'wire_review',
    description: 'Review the candidate area (候选区) of a wire world: list what is waiting, approve (…',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: '世界存档目录（默认工作区下的 Dsh AI world知识大陆）。候选区默认在插件私有运行区；已有的用户自建 知识大陆-候选区 则沿用' },
        动作: { type: 'string', description: '列 = 看清单（默认）；打勾 = 批准这些文件进世界；拒 = 推到 候选区/退回' },
        文件: { type: 'array', description: '打勾/拒 时要处理的文件名（相对候选区，与清单里的 文件 相同）', items: { type: 'string' } },
        理由: { type: 'string', description: '打勾时给这批的准入理由（要指向 待办·/服务·）；不给我就沿用候选记录里那条' },
      },
      additionalProperties: false,
    },
    output: { schema: { type: 'object' }, render: (args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute(args) {
      const a = args || {}
      let mirror = String(a.dir || '').trim()
      if (!mirror) mirror = wireMirrorDir(ctx)
      if (!mirror) return { ok: false, error: '没有工作区目录' }
      const 候选根 = candidateRootFor(mirror)
      const 清单文件 = join(候选根, '_候选清单.json')
      let 清单 = { 版本: 1, 条目: [] }
      try { 清单 = JSON.parse(readFileSync(清单文件, 'utf8')) || 清单 } catch (error) {
        return { ok: true, 候选区: 候选根, 待认领: 0, 条目: [], 说明: '还没有候选区（先用 wire_admit {待审:true} 把东西放进来）' }
      }
      const 条目 = Array.isArray(清单.条目) ? 清单.条目 : []
      const 存 = () => { try { writeFileSync(清单文件, JSON.stringify(清单, null, 2) + '\n', 'utf8'); return true } catch (error) { return false } }
      const 动作 = String(a['动作'] || '列').trim()
      const 待 = 条目.filter((x) => x.状态 === '待认领')
      const 摘要 = (x) => ({ 文件: x.文件, 段数: x.段数, 坐标: x.坐标 || null, ...(x.坐标问题 ? { 坐标问题: x.坐标问题 } : {}), 理由: x.理由, 源: x.源 })
      if (动作 === '列' || !动作) {
        return {
          ok: true, 候选区: 候选根, 待认领: 待.length, 已认领: 条目.filter((x) => x.状态 === '已认领').length,
          已拒: 条目.filter((x) => x.状态 === '已拒').length,
          条目: 待.slice(0, 30).map(摘要),
          怎么打勾: 'wire_review {动作:"打勾", 文件:["<文件名>", …]} → 回一份 admit 参数，照着调 wire_admit 即可。'
            + '打勾不会自动落位；落位要另跑 wire_place {按坐标:true, 只新增:true}。',
        }
      }
      const 名单 = (Array.isArray(a['文件']) ? a['文件'] : []).map(String).filter(Boolean)
      if (!名单.length) return { ok: false, error: '给 文件（要打勾或要拒的文件名）' }
      const 命中 = []
      const 没找到 = []
      for (const f of 名单) {
        const x = 条目.find((y) => String(y.文件) === f)
        if (x) 命中.push(x); else 没找到.push(f)
      }
      if (!命中.length) return { ok: false, error: '清单里没有这些文件', 没找到 }
      if (动作 === '打勾') {
        const 坐标表 = {}
        const 通过 = []
        for (const x of 命中) {
          const r = String((a['理由'] || x.理由 || '')).trim()
          x.认领时间 = new Date().toISOString()
          x.状态 = '已认领'
          if (a['理由']) x.理由 = r
          if (Array.isArray(x.坐标)) 坐标表[x.文件] = x.坐标.join(' ')
          通过.push(x.文件)
        }
        const 写好了 = 存()
        // 【打勾即入库】2026-12-11 陌生代理实测：一条知识要走 5 次调用才落地
        //   （admit 待审 → review 列 → review 打勾 → admit → place），其中 3 次是机械步骤，
        //   而它的一半错误恰好出在这些缝隙里。自动入库＝把候选区的文件按候选记录里的理由与坐标
        //   直接收进世界（复制 + 清单 + _坐标.json），落位仍留给 place（只新增），不在这里重复布局。
        if (a['自动入库'] === true) {
          let mirror = String(a.dir || '').trim() || wireMirrorDir(ctx)
          const 收进 = []
          const 失败 = []
          const 坐标表写 = {}
          for (const x of 命中) {
            const rel = String(x.文件)
            const 从 = join(候选根, ...rel.split('/'))
            const 到 = join(mirror, ...rel.split('/'))
            // 【候选区也要复查理由】2026-12-11 审计代理 chronicle-audit 指出这里有第二条写路径
            //   （review 自己 writeFileSync 世界目录），并怀疑候选区能绕开「谁需要它」闸。
            //   实测复核：**绕道不成立** —— 待审:true 也过理由闸；清单里那 4 条理由里本来就带着
            //   「对应 待办·准入门要判该不该进」，是合格指向，「给：lead」只是前面的废话。
            //   但它的方向是对的：候选区是第二个写入口，写入口就该自己守一次闸，不能指望上游已经守过。
            //   所以补这一道（重复守，不是补救）：理由必须出现 待办·<名字> 或 服务·<名字>。
            if (!/(?:待办|服务)·[^\s，,；;：:（）()、。]+/.test(String(x.理由 || ''))) {
              失败.push({
                文件: rel,
                why: '理由没有指向：要写 待办·<世界里查得到的名字> 或 服务·<…>；「给：某人」不算（那等于自签，候选区也不开口子）',
              })
              continue
            }
            try {
              const text = readFileSync(从, 'utf8')
              let same = false
              try { same = readFileSync(到, 'utf8') === text } catch (error) { same = false }
              if (!same) { mkdirSync(dirnameOf(到), { recursive: true }); writeFileSync(到, text, 'utf8') }
              const man = readWireManifest(mirror)
              const 条目 = (man.条目 || []).filter((y) => String(y.目标) !== rel)
              条目.push({
                目标: rel, 源: x.源, 时间: new Date().toISOString(),
                理由: String(x.理由 || '').slice(0, 200), 作者: 'AI', 经候选区: true,
              })
              writeWireManifest(mirror, { 条目 })
              if (Array.isArray(x.坐标)) 坐标表写[rel] = x.坐标.join(' ')
              x.状态 = '已入库'; x.入库时间 = new Date().toISOString()
              收进.push(rel)
            } catch (error) { 失败.push({ 文件: rel, why: String((error && error.message) || error) }) }
          }
          // 坐标：按 id 与标题双键写，标题带标点也不会丢（与 admit 同口径）
          let 坐标写入 = 0
          if (Object.keys(坐标表写).length) {
            try {
              const 坐F = join(mirror, '_坐标.json')
              let 坐 = {}
              try { 坐 = JSON.parse(readFileSync(坐F, 'utf8')) || {} } catch (error) { /* 首次 */ }
              try { copyFileSync(坐F, 坐F + '.bak-prev') } catch (error) { /* 没有就没有 */ }
              const exMod = await import(wireModuleUrl('extract.mjs'))
              for (const rel of 收进) {
                const raw = 坐标表写[rel]
                if (!raw) continue
                const vals = String(raw).split(/\s+/).filter(Boolean)
                if (vals.length !== 2) continue
                let text = ''
                try { text = readFileSync(join(mirror, ...rel.split('/')), 'utf8') } catch (error) { text = '' }
                let es = []
                try { es = (exMod.extractFromText(text, { file: rel }) || []) } catch (error) { es = [] }
                for (const e of es) {
                  if (e.title) { 坐[String(e.title)] = vals; 坐标写入 += 1 }
                  if (e.id) { 坐[String(e.id)] = vals; 坐标写入 += 1 }
                }
              }
              writeFileSync(坐F, JSON.stringify(坐, null, 2) + '\n', 'utf8')
            } catch (error) { /* 坐标失败不影响入库 */ }
          }
          存()
          return {
            ok: true, 候选区: 候选根, 自动入库: true, 入库: 收进.length,
            ...(失败.length ? { 失败 } : {}), ...(坐标写入 ? { 坐标写入 } : {}),
            // 【回执不许说假话】2026-12-11 探针现场：入库 0（被理由闸拦下）时它照样写「文件已收进世界」。
            //   收进 0 条就说 0 条，别让人以为世界变了。同类错误今晚第三次（resolve 自签、place 自愈）。
            ...(收进.length
              ? { 下一步: 'wire_place {按坐标:true, 只新增:true} —— 新段会落进它自己那一格，已有实体一格不动' }
              : { 下一步: '一条都没收进：按 失败 里的原因改理由或改文件，再打勾一次' }),
            说明: 收进.length
              ? '文件已按候选记录的理由与坐标收进世界（清单＋_坐标.json 同步写）。落位仍由 place 负责，这里不重复布局。'
              : '世界一个字节没动：这次打勾全部被挡（见 失败）。',
          }
        }
        return {
          ok: true, 候选区: 候选根, 打勾: 通过.length, ...(没找到.length ? { 没找到 } : {}),
          ...(写好了 ? {} : { 警告: '候选清单没写进盘（只改了内存）' }),
          下一步: {
            怎么准入: 'wire_admit {源:"' + 候选根.replace(/\\/g, '\\\\') + '", files:' + JSON.stringify(通过)
              + ', 理由:' + JSON.stringify(String(a['理由'] || 命中[0].理由 || ''))
              + (Object.keys(坐标表).length ? ', 坐标表:' + JSON.stringify(坐标表) : '') + '}',
            怎么落位: 'wire_place {按坐标:true, 只新增:true}（世界有板子时才真进格；没板子先跑一次全量按坐标）',
            说明: '打勾只改候选清单，世界还没变。上面第一条执行完，文件才进世界。',
          },
        }
      }
      if (动作 === '拒') {
        const 退回根 = join(候选根, '退回')
        const 拒了 = []
        const 失败 = []
        for (const x of 命中) {
          const 从 = join(候选根, ...String(x.文件).split('/'))
          const 到 = join(退回根, ...String(x.文件).split('/'))
          try {
            mkdirSync(dirnameOf(到), { recursive: true })
            try { renameSync(从, 到) } catch (e1) { copyFileSync(从, 到); try { unlinkSync(从) } catch (e2) { void e2 } }
            x.状态 = '已拒'; x.拒时间 = new Date().toISOString(); x.拒因 = String(a['理由'] || '').slice(0, 200)
            拒了.push(x.文件)
          } catch (error) { 失败.push({ 文件: x.文件, why: String((error && error.message) || error) }) }
        }
        存()
        return { ok: true, 候选区: 候选根, 已拒: 拒了.length, 退回在: 退回根, ...(失败.length ? { 失败 } : {}), ...(没找到.length ? { 没找到 } : {}) }
      }
      return { ok: false, error: '动作 只认 列／打勾／拒，收到「' + 动作 + '」' }
    },
  })

  // ---------------------------------------------------------------- 让 AI 自己能取原文
  // 【为什么做成工具而不只是路由】世界里的实体是"提炼物"，AI 判断关系时经常要回原文确认。
  //   只给浏览器一个点击入口，等于把"查证"这件正事留给人 ——
  //   而 AI 才是那个需要反复回看原文的角色。
  // 【寻址】id / 标签原文 / 标签包含（子串），三种都认；返回原文片段而不是整篇
  //   （整篇会撑爆上下文，而这个工具 90% 的用法是"看一眼它到底怎么说的"）。
  // 【试点 2026-12-11】wire_source 的 ctx.tools.register 拆除：execute 抽成具名函数，
  //   由 wire dispatcher（op:'source'）复用。逻辑一字未动，回执字段名不变。
  async function wireSourceExecute(args, exec) {
      const a = args || {}
      const want = String(a['实体'] || '').trim()
      if (!want) return { ok: false, error: '要一个实体 id 或标签' }
      let dir = String(a.dir || '').trim()
      if (!dir) dir = wireWorldDir(ctx)   // 默认 = 世界文件夹，不是用户目录
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }
      // 【2026-12-13 lead7·seed-f 实撞】原来下限写死 10：传 行数:1 回 2 行、传 3 回 10 行，
      //   调用方以为自己只要了 3 行，其实拿到 10 行——窗口忽大忽小，判「原文里有没有」就会误判。
      //   现在按调用方要的给（下限 1），上限仍是 200。
      const n = Math.max(1, Math.min(200, Math.trunc(Number(a['行数']) || 40)))

      let ex = null
      try { ex = await import(wireModuleUrl('extract.mjs')) } catch (error) {
        return { ok: false, error: 'extract module failed to load' }
      }
      let raw = []
      try { raw = ex.extractFromDir(dir) } catch (error) { return { ok: false, error: dirError(dir, ctx) } }

      // 三种寻址，按精确→宽松排：id 精确 > 标签原文 > 标签子串
      const byId = raw.find((e) => String(e.id) === want)
      // 【同标签命中多个时不许静默取第一个】实测：两个实体的 tags 都是 ["…","四则","…"]，
      //   传 实体:"四则" 只回其中一个、也不提示歧义 —— 技能描述里承诺的"至多 3 个候选"没兑现，
      //   使用者会以为读到的是唯一那份。这里把全部精确命中都收出来。
      const exactTagHits = byId ? [] : raw.filter((e) => (e.tags || []).some((t) => String(t) === want))
      const byTag = exactTagHits[0] || null
      const loose = (byId || byTag) ? [] : raw.filter((e) => (e.tags || []).some((t) => String(t).includes(want)))
      // 【2026-12-19 lead】世界实体精确 id 优先于 md 的标签子串：
      //   新经验实体的 tag 含“公共聊天窗”四字，把 wire_add 的 世界OS 实体遮住了（wire source 回错实体）。
      let 世界精确 = null
      if (!byId && !byTag && loose.length) {
        try {
          const wm0 = { world: await import(wireModuleUrl('world.mjs')) }
          const w0 = placeWorldFor(dir, wm0)
          const e0 = w0.get(want)
          if (e0 && !e0.removed) 世界精确 = e0
        } catch (error) {}
      }
      const hit = byId || byTag || (世界精确 ? null : loose[0])
      // 【2026-12-21】实体带 body_hash：正文从世界 blob 库读（优先于源 md）。
      if (hit) {
        try {
          const wm1 = { world: await import(wireModuleUrl('world.mjs')) }
          const wb = placeWorldFor(dir, wm1)
          const we0 = wb.get(String(hit.id))
          if (we0 && !we0.removed && we0.body_hash) {
            const rr = blobSourceReply(dir, we0, a)
            if (rr) return rr
          }
        } catch (error) { /* 世界读不到就继续走 md */ }
      }
      if (!hit) {
        // 【世界内实体】wire_add 入册的助手/坞不在 md 里；extract 找不到 ≠ 世界没有。
        //   回一份世界状态文本，别回“找不到”（可回溯到原文只对 md 实体成立）。
        const wm = { world: await import(wireModuleUrl('world.mjs')) }
        const w = placeWorldFor(dir, wm)
        const allw = w.list() || []
        let e1 = w.get(want)
        if (!e1 || e1.removed) e1 = allw.find((e) => (e.tags || []).map(String).includes(want)) || null
        if (e1 && !e1.removed) {
          if (e1.body_hash) {
            const rr = blobSourceReply(dir, e1, a)
            if (rr) return { ...rr, 世界内: true }
          }
          const ts = (e1.tags || []).map(String)
          let n = 0
          for (const x of allw) {
            for (const l of (x.links || [])) {
              if (String(l.to != null ? l.to : l[0]) !== String(e1.id)) continue
              const k = String(l.kind != null ? l.kind : '')
              if (k === '赞') n += 1
              else if (k === '赞+') n += 2
            }
          }
          const 名 = ts.find((t) => t.startsWith('插件·') || t.startsWith('功能·'))
            || ts.find((t) => t !== '助手' && !t.startsWith('工具：')) || e1.id
          // 2026-12-20 E395144：程序盒子首屏说人话——不再把 1.5~4KB 的程序码 base64 整段倒出来，
          //   直接从盒标签 + 同名 progs/<应用名>.wu 头键拼 用途/入/出/模式/判据/自检；取全码请用 wu_world {act:"提码"}。
          const 码标 = ts.find((t) => /^程序码\s*[:：]/.test(t)) || null
          const 码版本 = 码标 ? ((码标.match(/^程序码\s*[:：]\s*v([A-Za-z0-9]+)/) || [])[1] || null) : null
          const 码显 = 码标 ? ('程序码' + (码版本 ? ':v' + 码版本 : '') + ':〈base64 共' + 码标.length + '字，不提正文；取码用 wu_world {act:"提码",实体:"' + e1.id + '"}〉') : null
          const 显签 = ts.map((t) => (t === 码标 ? 码显 : t))
          const 盒 = (() => {
            if (!码标 && !ts.some((t) => /^应用\s*[:：]/.test(t)) && !String(e1.id).startsWith('app-')) return null
            const 取标 = (re) => { const t = ts.find((x) => re.test(x)); return t ? t.replace(re, '').trim() : null }
            const 程序名 = (取标(/^应用\s*[:：]\s*/) || String(e1.id).replace(/^app-/, '')).trim()
            const 头 = {}
            try {
              const rawP = readFileSync(join(dir, 'progs', 程序名 + '.wu'), 'utf8').replace(/^\uFEFF/, '')
              const rows = rawP.split(/\r?\n/)
              for (let i = 0; i < rows.length; i++) {
                if (!/^\s*#/.test(rows[i])) break
                const m = rows[i].match(/^\s*#\s*([^:：]+)\s*[:：]\s*(.*)$/)
                if (m) 头[m[1].trim().toLowerCase()] = m[2].trim()
              }
            } catch (error) { /* 没有同名账本：只报盒标签里有的 */ }
            const 头出m = ts.find((t) => /^程序头\s*[:：]\s*out\s*=/.test(t))
            return {
              程序: 程序名,
              版本: 码版本 || (头.v || 头.version ? String(头.v || 头.version) : null),
              用途: 取标(/^用途\s*[:：]\s*/) || (头['用途'] || 头['口径'] ? String(头['用途'] || 头['口径']).slice(0, 120) : null),
              模式: 头['模式'] || null,
              入: 头['in'] || 头['input'] ? String(头['in'] || 头['input']).slice(0, 100) : null,
              出: 头['out'] || 头['output'] ? String(头['out'] || 头['output']).slice(0, 120) : null,
              出数: 头出m ? Number((头出m.match(/=\s*(\d+)/) || [])[1]) : null,
              判据: 头['check'] || 头['判据'] ? String(头['check'] || 头['判据']).slice(0, 120) : null,
              自检: 取标(/^sf_prove\s*[:：]\s*/),
              来源: ts.filter((t) => /^来源[:：]/.test(t)).map((t) => t.replace(/^来源[:：]\s*/, '')).slice(0, 3),
              程序文件: 取标(/^程序文件\s*[:：]\s*/),
              取全码: 'wu_world {act:"提码",实体:"' + e1.id + '"}',
            }
          })()
          const 短签 = (t) => (String(t).length > 72 ? String(t).slice(0, 70) + '…（' + String(t).length + '字）' : String(t))
          const 摘签 = 显签.slice(0, 5).map(短签)
          const head = [
            '【' + (盒 ? '程序盒·' + 盒.程序 : String(名).replace(/^(插件|功能)·/, '')) + '】',
            'id：' + e1.id,
            '类型：' + String(e1.type || ''),
            ...(盒 ? [
              '程序盒：' + 盒.程序 + (盒.版本 ? ' v' + 盒.版本 : '') + (盒.模式 ? ' 模式=' + 盒.模式 : '') + (盒.出数 !== null ? ' 出参=' + 盒.出数 : ''),
              ...(盒.用途 ? ['用途：' + 盒.用途] : []),
              ...(盒.入 ? ['入：' + 盒.入] : []),
              ...(盒.出 ? ['出：' + 盒.出] : []),
              ...(盒.判据 ? ['判据：' + 盒.判据] : []),
              ...(盒.自检 ? ['自检：' + 盒.自检] : []),
            ] : []),
            '位置：[' + (e1.bbox || []).join(', ') + ']',
            // 【2026-12-15】只列前 40 条标签，其余报数——全拼进去 280 标签就是 12KB。全量看 tags 字段。
            // 2026-12-20 工位7 E312588：默认只列前 5 条、每条截 72 字（原 40 条全挡）；全量要 全标签:true
            '标签(' + ts.length + ')：' + (a['全标签'] === true
              ? 显签.slice(0, 40).join(' / ') + (显签.length > 40 ? ' …' : '')
              : 摘签.join(' / ') + (显签.length > 5 ? ' …（还有 ' + (显签.length - 5) + ' 条未列；全量传 全标签:true）' : '')),
            '赞：' + n,
          ].join('\n')
          // 【原始几何读不回来 = 写进去看不见】wire_update 收 vertices/edges/faces 并原样存进实体
          //   （world.mjs update: e[k]=v，无加工），但这条回执只给 tags + head（里含 bbox）⟹
          //   "线当字段"这条路只通了写的一半。这里补一个只读字段，三件里哪个非空带哪个，
          //   三个都空就整块不带（空数组占字节、不携带信息；也不要给 {vertices:[]} 冒充有几何）。
          const 几何 = {}
          for (const k of ['vertices', 'edges', 'faces']) {
            const v = e1[k]
            if (Array.isArray(v) && v.length) 几何[k] = v
          }
          return { ok: true, dir, id: String(e1.id), 世界内: true, tags: (a['全标签'] === true ? 显签 : 摘签), 标签数: 显签.length, ...(a['全标签'] === true ? {} : { 标签截: '只回前 5/' + 显签.length + ' 条；每条截72字；全量传 全标签:true' }), head, ...(盒 ? { 盒 } : {}), ...(Object.keys(几何).length ? { 字段: 几何 } : {}), 说明: '世界内实体（wire_add 入册），没有 md 原文' }
        }
        return { ok: false, error: '找不到：' + want, dir, 实体数: raw.length }
      }
      if (!byId && !byTag && loose.length > 1) {
        // 有歧义就说出来，别替 AI 选
        return {
          ok: false,
          error: '命中多个（' + loose.length + '），请说得更具体',
          候选: loose.slice(0, 3).map((e) => ({ id: String(e.id), tags: (e.tags || []).slice(0, 4), file: e.file })),
        }
      }

      const rel = String(hit.file || '').replace(/\\/g, '/')
      const abs = resolve(dir, ...rel.split('/'))
      let head = ''
      // 【截断必须标出来，实体边界必须可见】（游客 2026-12-08 实测点名）
      //   原来只吐 head 若干行：一个 tags 只有 1 个的实体，原文却吐了同文件 8 个 `##` 段 40 行，
      //   最后一段的 `髓：` 是被窗口切掉的、不是原文没有。读的人无法区分「原文就这样」与「被截了」。
      //   所以这里补三件事：是否截断 / 全文多少行 / 本实体是该文件第几段（共几段）。
      let totalLines = 0
      let trimmed = false
      let sectionInfo = null
      let 分页 = null       // 段内分页信息（起点/终点/剩余/下一页起始行）；没有 md 原文时保持 null
      try {
        const lines = readFileSync(abs, 'utf8').split(/\r?\n/)
        totalLines = lines.length
        // 2026-12-20 E463451：长文分页太费手——给两个整篇入口：目录:true 列各级标题+行号；全段:true 一次取整份原文。
        if (a['目录'] === true) {
          const 目录 = []
          lines.forEach((l, i) => {
            const m = /^(#{1,6})\s+(.*)$/.exec(l)
            if (m) 目录.push({ 行: i + 1, 级: m[1].length, 标题: m[2].trim() })
          })
          return { ok: true, dir, id: String(hit.id), file: rel, path: abs, 目录, 全文行数: lines.length, 说明: '目录:true 只列 #..###### 标题与 1 起行号，不取正文；取哪段用 实体:<该段标题> 或 全段:true' }
        }
        if (a['全段'] === true) {
          return { ok: true, dir, id: String(hit.id), tags: hit.tags || [], file: rel, path: abs, 原文: lines.join('\n'), 全段: true, 全文行数: lines.length, 已截断: false, 说明: '全段:true 返回整份文件（含其余段）；只要本实体那段不加此参数' }
        }
        const key = String((hit.tags || [])[0] || '')
        // 先认标题行，再退回正文包含（防目录/正文提到标题把 at 定错段）
        let at = key ? lines.findIndex((l) => /^#{1,6}\s/.test(l) && l.includes(key)) : -1
        if (at < 0 && key) at = lines.findIndex((l) => l.includes(key))
        const from = at >= 0 ? Math.max(0, at - 1) : 0
        const isHead = (l) => /^##\s/.test(l)
        // 【窗口必须在本实体那一段的末尾收住】否则「原文」会连着下一段一起吐出来，
        //   读的人分不清哪几行属于这个实体 —— 游客实测：tags 只有 1 个，却读到 8 段 40 行。
        const nextHead = at >= 0 ? lines.findIndex((l, i) => i > at && isHead(l)) : -1
        // 【分页】窗口的右界永远是"本段末尾"，翻页只在段内翻 —— 越界会串到下一段（游客实测过）。
        const 节末 = nextHead > 0 ? nextHead : lines.length
        const off = Math.max(0, Math.trunc(Number(a['起始行']) || 0))
        // 【2026-12-13 lead7·seed-f 实撞】「起始行」是**段内偏移**，不是全文行号；越界原来静默截到段末，
        //   于是有人传 20 拿到 3 行还以为拿到了 20 行。越界必须拒，并把本实体覆盖哪几行写清。
        const 段长 = Math.max(0, 节末 - from)
        if (off > 段长) {
          return {
            ok: false, dir, 实体: String(hit.id),
            error: '起始行 ' + off + ' 越过本段末尾（本段共 ' + 段长 + ' 行）——起始行是段内偏移，不是全文行号',
            本实体覆盖: 'L' + (from + 1) + '–L' + 节末 + '（全文 ' + totalLines + ' 行）',
          }
        }
        const 取起 = Math.min(from + off, 节末)
        const endTo = Math.min(取起 + n, 节末)
        分页 = {
          起点: 取起 + 1, 终点: endTo,
          本节行数: 节末 - from,
          覆盖: 'L' + (取起 + 1) + '–L' + endTo + '（全文 ' + totalLines + ' 行；段内偏移 ' + off + '/' + 段长 + '）',
          剩余: Math.max(0, 节末 - endTo),
          下一页起始行: 节末 - endTo > 0 ? off + (endTo - 取起) : null,
        }
        if (at >= 0) {
          // 数到命中行本身（含）：from 是 at-1（往前多看一行），用 from 会漏掉自己那一段，显示成 0/8
          const secNo = lines.slice(0, at + 1).filter(isHead).length
          const secAll = lines.filter(isHead).length
          if (secAll > 1) sectionInfo = secNo + '/' + secAll
        }
        head = lines.slice(取起, endTo).join('\n')
        trimmed = endTo < lines.length
      } catch (error) { head = '（读不到文件：' + ((error && error.message) || error) + '）' }
      // 同标签还有别的实体时，把「还有谁」一并说出来 —— 否则读到的是哪一份全靠运气。
      const others = exactTagHits
        .filter((e) => String(e.id) !== String(hit.id))
        .map((e) => ({ id: String(e.id), tags: (e.tags || []).slice(0, 4), file: e.file }))
      // 【验证明细只活在世界里】extractFromDir 只读正文，正文的 tags 永远不含 `验:` / `晶:已结算`
      //   ⟹ 原先这里拿 hit.tags 判等级，结果是「永远未验」，与 wire_standing 直接打架
      //   （2026-12-09 红队实测：standing=已结算、source 报未验）。这里补一次世界查询；
      //   世界没有这条（只准入过、还没 wire_place）时才退回正文 tags，不挡原文。
      let worldTags = hit.tags || []
      let 世界几何 = null   // 世界实体上的 vertices/edges/faces；正文 extract 恒为空数组（见下）
      try {
        const wmods = { world: await import(wireModuleUrl('world.mjs')) }
        const w = placeWorldFor(dir, wmods)
        const we = w.get(String(hit.id))
        if (we && !we.removed && Array.isArray(we.tags) && we.tags.length) worldTags = we.tags
        // 【几何字段也只活在世界里】与 tags 同理：extract.mjs 抽出来的实体的 vertices/edges/faces
        //   恒为 []，wire_update 写进去的边只有从世界实体读得回来。哪个非空带哪个，全空就不带。
        if (we && !we.removed) {
          const g = {}
          for (const k of ['vertices', 'edges', 'faces']) {
            const v = we[k]
            if (Array.isArray(v) && v.length) g[k] = v
          }
          if (Object.keys(g).length) 世界几何 = g
        }
      } catch (error) { /* 世界读不到就退回正文 tags */ }
      return {
        ok: true, id: String(hit.id), tags: worldTags, file: rel, path: abs, 原文: head,
        ...(世界几何 ? { 字段: 世界几何 } : {}),
        ...(分页 && 分页.剩余 > 0
          ? { 分页, 提示_翻页: '本段还有 ' + 分页.剩余 + ' 行没读；传 起始行:' + 分页.下一页起始行 + ' 继续' }
          : {}),
        // 【读取时自陈】读到一颗种子就顺手报它被验到什么程度，省掉下一次"要不要重测"的纠结。
        //   只读：不写世界。等级算法与 wire_standing 一致（结算是 tag，等级看 mask 第 16 位）。
        ...(() => {
          const st = parseAttest(worldTags)
          // d>0 必须优先报「有争议」：否则被推翻的固定资产仍报「已结算」，争议被 tag 吞掉，
          // 下一个 AI 直接引用一条已被推翻的结论（2026-12-09 查实这条吞争议）。
          const 已结算 = (worldTags || []).map(String).includes('晶:已结算')
          const lv = 已结算 && st.d === 0 ? '已结算' : attestLevel(st)
          return {
            验证状态: lv,
            状态串: st.raw || '（无）',
            ...(lv === '未验' ? { 提示_验证: '〔读了我：验过就 wire_attest 打勾，没验别打——打勾必须带方法位〕' } : {}),
          }
        })(),
        // 本实体只是这个文件里的一段；文件里还有别的段时，说出来
        ...(sectionInfo ? { 本段: sectionInfo, 说明: '本实体 = 该文件的第 ' + sectionInfo.split('/')[0] + ' 段；文件共 ' + sectionInfo.split('/')[1] + ' 段，其余段属于别的实体' } : {}),
        ...(trimmed ? { 已截断: true, 全文行数: totalLines, ...(分页 && 分页.剩余 > 0 ? {} : { 提示: '原文只取了这么多（窗口 ' + n + ' 行；本段已到末尾，再往后是别的实体，不该连着读）' }) } : {}),
        ...(others.length
          ? {
            歧义: true,
            同标签还有: others.slice(0, 3),
            提示: `标签「${want}」命中了 ${others.length + 1} 个实体，上面这份是第一个；要精确请传 id`,
          }
          : {}),
      }
  }

  // 世界天气 / 日月 / 海面 / 地形 —— 一个工具，四个语义参数。
  // 为什么不拆成四个工具：每个工具定义都要常驻上下文，拆开就是四份 schema。
  // 合一个，语义还更清楚（鱼说「天晴」比说「humidPos=10」自然）。
  // 为什么不做成暗号：暗号只在鱼自己想动的时候才动；而「下雨太烦了」是用户说的，
  // 那种时候鱼必须能听懂并真的去做，只有工具做得到。
  // ---- 配置门：玩具段二（voxel_world + bomber_snail_* 3 + scene/rotate/move/catalog）----
  if (注册玩具) {
  const disposeWorld = ctx.tools.register({
    name: 'voxel_world',
    description: '改世界的天气/时刻/海况/地形层显示。细节见 skill genesis-voxel。',
    parameters: {
      type: 'object',
      properties: {
        sky: {
          type: 'string',
          enum: ['晴', '阴', '雨', '雪', '雾', '雷雨'],
          description: 'Weather to head towards',
        },
        timeOfDay: {
          description: '清晨 / 上午 / 中午 / 下午 / 黄昏 / 夜晚, or a number 0-100',
        },
        sea: { type: 'number', description: 'Wave height 0-100' },
        terrain: {
          type: 'string',
          enum: ['全部', '方块', '海洋', '草原', '无'],
          description: 'Which layers to show',
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      return runOne('world', {
        sky: a.sky ? String(a.sky) : null,
        timeOfDay: a.timeOfDay === undefined ? null : a.timeOfDay,
        sea: a.sea === undefined ? null : Number(a.sea),
        terrain: a.terrain ? String(a.terrain) : null,
      }, exec && exec.signal)
    },
  })

  // ══════════════════════════════════════════════════════════════════
  //  游戏侧（炸弹人）：已下线 —— 2026-12-11
  //
  //  为什么下线：让 AI 自动玩烧不起钱 —— 一步移动 = 一个 533ms 级回合 +
  //  一次模型调用，跑一局的花费远大于它给出的结论。项目停滞，不再投入。
  //  人类自己玩完全正常：面板「游戏」→ 炸弹人，资产仍在 static/games/bomberman。
  //  这里原有 3 个工具（play / write_bot / list_bots），已整段删除，不再注册。
  // ══════════════════════════════════════════════════════════════════


  const disposeScene = ctx.tools.register({
    name: 'voxel_scene',
    description: 'Build a built-in scene (pavilion / boat).Use this instead of voxel_build box com…',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', enum: ['pavilion', 'boat'], description: 'Which built-in scene' },
        x: { type: 'number', description: 'Centre cell X (default: world centre)' },
        z: { type: 'number', description: 'Centre cell Z (default: world centre)' },
      },
      required: ['name'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      return runOne('scene', { name: a.name, x: a.x, z: a.z }, exec && exec.signal)
    },
  })

  const disposeRotate = ctx.tools.register({
    name: 'voxel_rotate',
    description: '把一栋建筑绕自身竖轴转 90/180/270 度（读 dropped 字段看丢了几块）。',
    parameters: {
      type: 'object',
      properties: {
        building: { type: 'string', description: 'Building id, as listed by voxel_query / voxel_catalog' },
        degrees: { type: 'number', description: 'Target angle; snapped to the nearest multiple of 90' },
      },
      required: ['building', 'degrees'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      return runOne('rotate', { building: String(a.building || ''), degrees: Number(a.degrees) }, exec && exec.signal)
    },
  })

  const disposeMove = ctx.tools.register({
    name: 'voxel_move',
    description: 'Move ONE building across the ground by (dx, dz) cells. Only that building moves;…',
    parameters: {
      type: 'object',
      properties: {
        building: { type: 'string', description: 'Building id from voxel_query' },
        dx: { type: 'number', description: 'Cells to move along X (may be negative)' },
        dz: { type: 'number', description: 'Cells to move along Z (may be negative)' },
        check: { type: 'boolean', description: 'Only test whether the move is possible; do not move' },
      },
      required: ['building', 'dx', 'dz'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      return runOne('move', {
        building: String(a.building || ''),
        dx: Number(a.dx) || 0,
        dz: Number(a.dz) || 0,
        check: a.check === true,
      }, exec && exec.signal)
    },
  })

  const disposeCatalog = ctx.tools.register({
    name: 'voxel_catalog',
    description: 'Browse the blueprint and macro warehouses WITHOUT spending tokens on full templa…',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Macro name; omit for the whole catalogue' },
        detail: { type: 'boolean', description: 'Include every template (expensive; prefer fetching one name)' },
      },
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      return runOne('catalog', { name: a.name || null, detail: a.detail === true }, exec && exec.signal)
    },
  })
  }   // 配置门：玩具段二结束（voxel_world … voxel_catalog，含 bomber_snail_*）

  // ============================================================
  //  只回结论的查询类工具（2026-12-04）
  // ============================================================
  // 引擎早就算得出来，但一直没注册成工具 —— AI 根本调不到，
  // 只能退回 voxel_read_building 去搬全部坐标（2897 块 = 10,072 token）。
  // 这几个加起来不到 200 行，把「检查比建造还贵」这件事直接消掉了。
  const 简单工具 = (name, description, properties, op, 映射) => ctx.tools.register({
    name,
    description,
    parameters: { type: 'object', properties, additionalProperties: false },
    output: {
      schema: { type: 'object' },
      render(args, value) { return [{ type: 'text', text: JSON.stringify(value) }] },
    },
    async execute(args, exec) {
      const a = args || {}
      const payload = typeof 映射 === 'function' ? 映射(a) : { ...a }
      return runOne(op, payload, exec && exec.signal)
    },
  })

  // ---- 配置门：玩具段三（简单工具注册的 9 个 voxel_*）----
  if (注册玩具) {
  const disposeAnalyze = 简单工具('voxel_analyze',
    'Check a building WITHOUT moving its geometry out of the engine. Returns only conclusions, '
    + 'so the cost does NOT grow with building size (2897 blocks costs about the same as 300). '
    + 'Default items: 接地/悬空/色数/高宽比. Pass 项 to pick: '
    + '["接地","悬空","色数","高宽比","对称","可进入","层净高","轮廓","露出面"]. '
    + '"轮廓" gives per-layer width/depth — the cheap substitute for looking at a picture. '
    + 'Use this instead of voxel_read_building when you only want to know if it came out right.',
    {
      id: { type: 'string', description: 'Building id from voxel_query or voxel_build' },
      项: { type: 'array', items: { type: 'string' }, description: 'Optional list of checks; omit for the default four' },
    },
    'analyze',
    (a) => ({ id: a.id, 项: a.项 || null }))

  const disposeDelta = 简单工具('voxel_delta',
    'What changed since the last call: {"栋名":{"add":N,"warn":[...]}}. Pull-based (cleared after reading). '
    + 'Returns {} when nothing changed. Cost is constant regardless of how many buildings exist — '
    + 'use this instead of voxel_query to confirm a build. "warn" carries the automatic self-check.',
    {},
    'delta')

  const disposeSites = 简单工具('voxel_sites',
    'Find empty ground for a new building. Returns a few coordinates, not the building list, '
    + 'so the cost does not grow with the number of buildings. Respects spacing around existing ones.',
    {
      宽: { type: 'number', description: 'Required width in cells' },
      深: { type: 'number', description: 'Required depth (defaults to 宽)' },
      间距: { type: 'number', description: 'Gap to keep from neighbours (default 8)' },
      数量: { type: 'number', description: 'How many sites to return (default 3, max 20)' },
    },
    'sites')

  const disposeSolve = 简单工具('voxel_solve',
    'Place a blueprint (or a sized building) at the best free spot and build it. '
    + 'Tries the requested corner first, then searches outward. No guessing coordinates, no retry on collision.',
    {
      名字: { type: 'string', description: 'Blueprint name (from voxel_query blueprints). Omit to place a sized box.' },
      宽: { type: 'number' }, 高: { type: 'number' }, 深: { type: 'number' },
      在X: { type: 'number', description: 'Preferred X corner' },
      在Z: { type: 'number', description: 'Preferred Z corner' },
      间距: { type: 'number', description: 'Gap to keep (default 4)' },
      buildId: { type: 'string' },
    },
    'solve')

  const disposeSimilar = 简单工具('voxel_similar',
    'Before building something, ask whether the warehouse already has nearly the same thing. '
    + 'Compares overall proportions only (not materials), returns names + scores. '
    + 'Cheaper than writing a few hundred tokens of commands you then throw away.',
    {
      宽: { type: 'number' }, 高: { type: 'number' }, 深: { type: 'number' },
      目标: { type: 'object', description: 'Alternative to 宽/高/深: an object {宽,高,深}' },
      阈值: { type: 'number', description: 'Minimum similarity 0..1 (default 0.75)' },
      数量: { type: 'number', description: 'How many matches (default 3)' },
    },
    'similar')

  const disposeBlock = 简单工具('voxel_block',
    'Lay out a whole neighbourhood in ONE call instead of placing houses one by one: '
    + 'walls + overhanging roof + a 4-high door per plot, heights varied by a coordinate hash '
    + '(deterministic — the same params always give the same block). Skips plots that are already occupied.',
    {
      起X: { type: 'number', description: 'Start X cell' },
      起Z: { type: 'number', description: 'Start Z cell' },
      地块宽: { type: 'number', description: 'Plot width (default 14)' },
      地块深: { type: 'number', description: 'Plot depth (defaults to 地块宽)' },
      间距: { type: 'number', description: 'Gap between plots (default 4)' },
      列: { type: 'number', description: 'Columns (default 4)' },
      行: { type: 'number', description: 'Rows (default 4)' },
      最矮: { type: 'number', description: 'Min height (default 5)' },
      最高: { type: 'number', description: 'Max height (default 最矮+4)' },
      墙材质: { type: 'number' }, 屋顶材质: { type: 'number' },
      buildId: { type: 'string' },
    },
    'block')

  // ============================================================
  //  街区语汇（voxel_district）
  // ============================================================
  // 和 voxel_block 的区别：block 是"出几栋房"的固定配方，
  // district 用的是真实规划概念——街宽、退线、废墟——一次调用一座街区。
  const disposeDistrict = 简单工具('voxel_district',
    'Lay out a whole URBAN DISTRICT in one call using planning terms instead of coordinates. '
    + 'Each plot is a lot; buildings sit INSET from the lot edge (退线), and the gaps between plots '
    + 'become streets (街宽). Heights vary by a coordinate hash (deterministic). '
    + 'Pass 废墟:N to turn N plots into ruins (3 walls, a third of the height, dark material, no roof) — '
    + 'which plots get ruined is also hash-deterministic, so the same params always give the same district.',
    {
      起X: { type: 'number', description: 'Start X cell' },
      起Z: { type: 'number', description: 'Start Z cell' },
      街宽: { type: 'number', description: 'Street width between plots (default 8)' },
      退线: { type: 'number', description: 'Setback: how far the building sits from the plot edge (default 2)' },
      地块宽: { type: 'number', description: 'Plot width (default 14)' },
      地块深: { type: 'number', description: 'Plot depth (defaults to 地块宽)' },
      列: { type: 'number', description: 'Plot columns (default 3)' },
      行: { type: 'number', description: 'Plot rows (default 3)' },
      最矮: { type: 'number', description: 'Min building height (default 5)' },
      最高: { type: 'number', description: 'Max building height (default 最矮+4)' },
      废墟: { type: 'number', description: 'How many plots become ruins (default 0)' },
      墙材质: { type: 'number' }, 屋顶材质: { type: 'number' }, 废墟材质: { type: 'number' },
      buildId: { type: 'string' },
    },
    'district')

  const disposeCost = 简单工具('voxel_cost',
    'Which approach is actually cheapest, ranked by blocks per token. '
    + 'Compares hand-written commands vs macros vs block generation — measured, not guessed.',
    { 数量: { type: 'number', description: 'How many rows (default 6)' } },
    'cost')

  const disposeAdvise = 简单工具('voxel_advise',
    'When you hit a wall (block cap, cost), this tells you WHICH LEVEL to change rather than just how much is left: '
    + 'building level (reuse forms as macros), code level (switch to voxel_block / macros), '
    + 'macro level (spread out, go vertical). Returns nothing actionable when things are fine.',
    {},
    'advise')
  }   // 配置门：玩具段三结束（voxel_analyze … voxel_advise）

  // 吾语运行时桥（P0）。见 E:\DeepSeek 工作区\创世大陆-交接\知识显形模块\08-吾语植入·蓝图.md
  // 决定 5（不带终端，宿主当启动器）/ H6（直连可行）/ H7（诊断只在 run）/ H8（cwd 与三标记）
  // ── 吾语运行共享内核（2026-12-17 E688837 尾）：wu_run / wu_call / wu_world call/run 共用 ──
  //   前导、入参、reg14、save、危险闸、结果读回、错误口径只在这里改；三入口只做参数校验与出参整形。
  const WU_DANGER = [
    'run_command', 'run_process', 'exec', 'kill_process', 'exit_program',
    'http_post', 'proc_run', 'proc_kill',
    'screenshot', 'screenshot_save', 'screen_info', 'screen_capture', 'get_screen_size',
    'type_text', 'press_key', 'hotkey', 'key_press', 'key_type', 'key_hotkey',
    'mouse_click', 'mouse_move', 'mouse_position',
    'clipboard', 'clip_read', 'clip_write', 'clipboard_io', 'get_clipboard', 'set_clipboard',
    'window_find', 'window_show', 'activate_window', 'find_window', 'win_activate', 'win_find', 'win_screenshot',
    'file_write', 'file_append', 'file_delete', 'file_move', 'file_copy', 'file_backup', 'fopen_write',
    'mkdir',
  ]
  const WU_DANGER_PATTERNS = [
    { name: 'push(run|command)', re: /(^|[^A-Za-z0-9_])push\s*\(\s*(run|command)([^A-Za-z0-9_]|$)/ },
  ]
  function 危险闸(source, allowDanger) {
    if (allowDanger === true) return null
    const src = String(source || '')
    const hit = WU_DANGER.filter((n) => new RegExp('(^|[^A-Za-z0-9_])' + n + '([^A-Za-z0-9_]|$)').test(src))
    for (const p of WU_DANGER_PATTERNS) if (p.re.test(src)) hit.push(p.name)
    if (!hit.length) return null
    return {
      ok: false,
      error: '危险原语被拦（默认拒绝）',
      命中: hit,
      原因: '这些原语会碰本机的桌面/剪贴板/磁盘/进程。解释器是宿主 spawn 的子进程，不受 DSH 沙箱约束（实测：file_write 能写工作区外的文件）',
      放行法: '确有必要时，重跑并传 allowDanger:true —— 那等于把本机交给这段程序',
    }
  }
  function 注reg14进源头(源, memId) {
    const 行 = String(源 || '').split(/\r?\n/)
    let i = 0
    while (i < 行.length && /^\s*(?:pain\b|痛苦\b|crystal\s*:\s*time\b|晶\s*:\s*时\b|import\b|#|$)/.test(行[i])) i += 1
    行.splice(i, 0, 'sys:math(set, 14, ' + memId + ') then')
    return 行.join('\n')
  }
  async function 跑吾语核心(a = {}) {
    const dir = String(a.dir || '').trim() || wireWorldDir(ctx)
    const 存盘 = a.save !== false
    const 要记忆 = a.memory !== false
    let 记忆id = null
    if (a.提前记忆id !== undefined) 记忆id = a.提前记忆id
    else if (要记忆 && dir) {
      try {
        const m = await 记忆节点id(dir, { save: 存盘, root: a.root, timeoutMs: a.timeoutMs, bypassQueue: Number(a.桥深度) > 0 })
        记忆id = m && m.memId !== null ? m.memId : null
      } catch (error) { 记忆id = null }
    }
    const memId = 记忆id === undefined ? null : 记忆id
    let 源 = ''
    let 取末数 = 0
    if (a.完整源码 !== undefined) {
      源 = String(a.完整源码 || '')
      if (memId !== null) 源 = 注reg14进源头(源, memId)
    } else {
      const lines = []
      if (a.前导 === 'library') lines.push('痛苦 then', '晶:时(爆, 999) then')
      else if (a.前导 !== false) lines.push('pain then', 'crystal:time(burst, 999) then')
      for (const l of (a.前头 || [])) lines.push(String(l))
      const 入 = Array.isArray(a.输入) ? a.输入 : []
      const 入起 = Number.isFinite(Number(a.入起点)) ? Math.trunc(Number(a.入起点)) : 0
      for (let k = 0; k < 入.length; k++) lines.push('sys:math(set, ' + (入起 + k) + ', ' + 入[k] + ') then')
      for (const l of (a.中段 || [])) lines.push(String(l))
      if (memId !== null) lines.push('sys:math(set, 14, ' + memId + ') then')
      if (a.体 !== undefined && a.体 !== null && String(a.体) !== '') lines.push(String(a.体))
      const nOut = Math.max(0, Math.min(12, Math.trunc(Number(a.结果数) || 0)))
      取末数 = (!Array.isArray(a.尾段) || a.尾段.length === 0) ? nOut : 0
      for (let k = 0; k < nOut; k++) lines.push('sys:result(reg' + (8 + k) + ') then')
      for (const l of (a.尾段 || [])) lines.push(String(l))
      源 = lines.join('\n')
    }
    // E116409·B：wu_world host bridge 执行器（只允许 wu_world/wire/schedule_list；dir 固定；写确认；深度≤1）
    const 桥深度 = Number.isFinite(Number(a.桥深度)) ? Math.max(0, Math.trunc(Number(a.桥深度))) : 0
    const 取桥工具 = (name) => (ctx && ctx.tools && typeof ctx.tools.get === 'function') ? ctx.tools.get(name) : null
    const 宿主桥执行器 = async (请求) => {
      const tool = String((请求 && 请求.tool) || '')
      const args = (请求 && 请求.args && typeof 请求.args === 'object' && !Array.isArray(请求.args)) ? 请求.args : {}
      // 【2026-12-20 工位7·lead16 评审】宿主桥内层 t.execute 绕过 tools 守卫：桥来的写口逐条补过子代理闸。
      //   wire tag/revert、host_tags_refresh、wu_world 都经这里；读口(wire source/find/query)照放。
      if (typeof 过闸内层 === 'function') {
        const op0 = String(args.op || '').trim()
        const 桥名 = tool === 'wu_world' ? 'wu_world'
          : tool === 'wire' ? (op0 === 'tag' ? 'wire_tag' : op0 === 'revert' ? 'wire_revert' : '')
          : tool === 'host_tags_refresh' ? 'wire_tag' : ''
        if (桥名) {
          let 拒 = null
          try { 拒 = 过闸内层({ ...(a.exec || {}), name: 桥名, arguments: args, args }) } catch (error) { 拒 = '内层过闸异常：' + String((error && error.message) || error) }
          if (拒) return { ok: false, error: (typeof 拒 === 'string' ? 拒 : '被闸拒').slice(0, 200) }
        }
      }
      if (tool === 'wu_world') {
        const t = 取桥工具('wu_world')
        if (!t || typeof t.execute !== 'function') return { ok: false, error: 'wu_world 不在工具表' }
        return await t.execute({ ...args, dir, __bridgeDepth: Number(请求 && 请求.深度) || 1 }, a.exec)
      }
      if (tool === 'wire') {
        const op = String(args.op || '').trim()
        const inner = (args.args && typeof args.args === 'object' && !Array.isArray(args.args)) ? { ...args.args } : {}
        inner.dir = dir
        if (op === 'tag') { const t = 取桥工具('wire_tag'); if (!t || typeof t.execute !== 'function') return { ok: false, error: 'wire_tag 不在工具表' }; return await t.execute(inner, a.exec) }
        if (op === 'revert') { const t = 取桥工具('wire_revert'); if (!t || typeof t.execute !== 'function') return { ok: false, error: 'wire_revert 不在工具表' }; return await t.execute(inner, a.exec) }
        if (op === 'source' || op === 'find' || op === 'query') { const t = 取桥工具('wire'); if (!t || typeof t.execute !== 'function') return { ok: false, error: 'wire 不在工具表' }; return await t.execute({ op, args: inner }, a.exec) }
        return { ok: false, error: 'wire op 不允许：' + op }
      }
      if (tool === 'schedule_list') {
        const t = 取桥工具('schedule_list')
        if (!t || typeof t.execute !== 'function') return { items: [] }
        return await t.execute(args, a.exec)
      }
      return { ok: false, error: '工具越权：' + tool }
    }
    let 拦 = 危险闸(源, a.allowDanger)
    if (拦 && a.宿主桥 === true && a.allowDanger !== true) {
      // 桥源只放行三种窄原语：http_post / file_write / file_append，且同一条语句必须带 bridge 占位符；
      // 解释器侧窄闸再验 http_post URL 精确等于 QIYUAN_HOST_BRIDGE、file_write/append 路径在 QIYUAN_HOST_BRIDGE_DIR 内；其他危险原语照拦。
      const 桥内原语 = new Set(['http_post', 'file_write', 'file_append'])
      const 其他 = (拦.命中 || []).filter((x) => !桥内原语.has(x))
      const 桥占位RE = /\{\{\s*QIYUAN_HOST_BRIDGE(?:_TOKEN|_PORT|_DIR)?\s*\}\}/
      const 非法行 = 源.split(/\r?\n/).some((l) => /(http_post|file_write|file_append)\b/.test(l) && !桥占位RE.test(l))
      if (桥占位RE.test(源) && !其他.length && !非法行) 拦 = null
    }
    if (拦) return { 拦, 记忆id: memId, 要记忆, dir, 源 }
    let r = null
    try {
      r = await wuRun({
        source: 源,
        mode: a.mode === 'run' ? 'run' : 'only',
        root: a.root,
        timeoutMs: a.timeoutMs,
        save: 存盘,
        ...(a.allowDanger === true ? { denyOS: '0' } : {}),
        ...(桥深度 > 0 ? { bypassQueue: true } : {}),
        ...(a.宿主桥 === true && dir ? { hostBridge: { 深度: 桥深度, 世界目录: dir, 执行: 宿主桥执行器, timeoutMs: 180000 } } : {}), // lead 12-19：默认55s，生命步84s→超时；抬到180s
      })
    } catch (error) {
      return { 错: String((error && error.message) || error), 记忆id: memId, 要记忆, dir, 源 }
    }
    const out = typeof (r && r.out) === 'string' ? r.out : ''
    const 全部结果 = []
    for (const m of out.matchAll(/\[RESULT\]\s*(-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)/g)) 全部结果.push(Number(m[1]))
    // E461680：程序体内部可能先打 [RESULT]（中间量）；内核在末尾追加的 nOut 条 sys:result(reg8..) 才是真出参，
    //   有追加且无尾段时取最后 nOut 个；wu_call 走尾段且 nOut=0 取首个；wu_run 完整源码无追加取全部。
    const 出 = 取末数 > 0 ? 全部结果.slice(-取末数) : 全部结果
    // 2026-12-20 E934197：只读 save:false 又没有已落盘记忆节点时，回执必须自标「首次」，别让首跑全量冒充增量。
    const 首次 = 要记忆 && 存盘 === false && memId === null
    return { r, out, 出, 记忆id: memId, 要记忆, dir, 存盘, 源, ...(首次 ? { 首次: true, 记忆说明: 'save:false 且未找到已落盘记忆节点：状态型程序(增量哨/趋势哨/调度账轮增)会按首跑报全量；要真增量请 save:true' } : {}) }
  }

  const disposeWuRun = ctx.tools.register({
    name: 'wu_run',
    description: 'Run a 吾语 (wuyu) program. Writes a temp .wu, spawns qiyuan.exe with the library r…',
    parameters: {
      type: 'object',
      properties: {
        source: {
          type: 'string',
          description: '完整吾语源码。头两行自己写（pain then / 晶:时(爆,999) then），import 放在取数动作之前',
        },
        mode: {
          type: 'string',
          enum: ['only', 'run'],
          description: 'only=只看（只有程序自己的打印）｜run=全量（含 DIAGNOSIS_JSON）',
        },
        root: {
          type: 'string',
          description: '库根，qiyuan.exe 与 各种库sss 的共同父目录（默认优先 D:\\bianyiqi；否则插件自带 wuyu）',
        },
        timeoutMs: { type: 'number', description: '超时毫秒（默认 20000）' },
        dir: { type: 'string', description: '世界目录（记忆节点按世界指纹命名）；不给用当前世界目录' },
        save: { type: 'boolean', description: '默认 true＝壳网节点与医案落盘（QIYUAN_NOSAVE=0）；显式 false＝不落盘' },
        memory: { type: 'boolean', description: '默认 true＝注入壳网记忆节点 id 到 reg14；false＝不注入' },
        allowDanger: {
          type: 'boolean',
          description: '显式放行「会碰到本机」的原语（截屏/鼠标/键盘/剪贴板/写盘/执行命令）。默认拒绝。⚠ 解释器是宿主 spawn 的子进程，不受 DSH 沙箱约束 —— 放行等…',
        },
      },
      required: ['source'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) { return 附警报(value) },
    },
    async execute(args, exec) {
      const a = args || {}
      // 薄封装：危险闸/reg14/save/错误口径都走共享 跑吾语核心
      const 跑 = await 跑吾语核心({
        完整源码: a.source,
        dir: a.dir,
        root: a.root,
        timeoutMs: a.timeoutMs,
        mode: a.mode === 'run' ? 'run' : 'only',
        save: a.save !== false,
        memory: a.memory !== false,
        allowDanger: a.allowDanger,
      })
      if (跑.拦) return 跑.拦
      if (跑.错) return { ok: false, error: 跑.错 }
      const r = 跑.r
      if (跑.记忆id !== null) r.记忆id = 跑.记忆id
      else if (跑.要记忆 && 跑.dir) r.记忆 = '未注入'
      if (跑.首次) { r.首次 = true; r.记忆说明 = 跑.记忆说明 }
      // out 太长就截断：这是给人调试用的原样输出，别整篇塞进上下文
      if (typeof r.out === 'string' && r.out.length > 12000) {
        r.out = r.out.slice(0, 12000) + '\n…（截断，原长 ' + r.out.length + ' 字符）'
      }
      return r
    },
  })

  // L2 套娃：子功能进自己的 fiber，卸载即整块消失。
  // 依据（dsh-scope 实现）：作用域 = 一个空 plugin，生命周期直接借 Cordis 的 fiber。
  // 依据（DSH practices）：注册是 ctx 拥有的 effect —— 谁注册，谁销毁。
  const SUBFEATURES = new Map()
  // 模块能拿到的东西：只有这几样，不给 ctx、不给注册表句柄（约束 C5）。
  const featureHost = () => ({
    // 【只读门】子功能要 world.mjs 时，给的是 world-ro.mjs —— createWorld 被包成只读 Proxy，
    //   save/update/add/compact 一律抛错。2026-12-10 prober 的 bug6：旧窄 host 只要给了 moduleUrl，
    //   模块就能 import 到能写盘的那份，"白名单"形同虚设。这里把入口换掉，不靠模块自觉。
    //   挡不住什么也说清了：模块仍能 import('node:fs') 直改文件，这不是沙箱。
    moduleUrl: (n) => wireModuleUrl(String(n) === 'world.mjs' ? 'world-ro.mjs' : n),
    defaultDir: () => wireWorldDir(ctx),
    // 【缓存命中也得是只读】placeWorldFor 命中内存缓存时直接返回那个可写的世界，
    //   world-ro 的 createWorld 根本没被调到 ⟹ 只读门形同虚设（prober2 实测）。
    //   这里统一再包一层 readOnlyView：缓存命不命中都只读。
    worldFor: (dir, mods) => {
      const w = placeWorldFor(dir, mods)
      try { return wireRo.readOnlyView(w) } catch (error) { return w }
    },
    dirTag: (d) => dirTagOf(d),
    readAxisVocab: (d, parse) => readAxisVocab(d, parse),
    readAxisCoords: (d) => readAxisCoords(d),
    appendComplaint: (dir, args) => appendAskComplaint(dir, args),
    // 2026-12-20 E902567：子功能拿到的 worldFor 是只读的 → features/report.mjs 的 sf_window_ref 写报撞只读世界视图。
    //   给一个窄写口：直接复用 index.js 的 sf_window（CAS/80字/拒账/留10条全同一份），不再让子功能自己 world.update。
    appendReport: async (dir, args) => {
      try {
        const t = ctx.tools.get('sf_window')
        if (!t || typeof t.execute !== 'function') return { ok: false, error: 'sf_window 工具不在，报窗写不了' }
        return await t.execute({ ...(args || {}), dir })
      } catch (error) { return { ok: false, error: String((error && error.message) || error) } }
    },
    // 2026-12-20 E000794：配额计数 Map 在守卫闭包，子功能读不到 → 暴露窄读口给 sf_quota（只读，不写）。
    quotaFor: (exec) => {
      try {
        const agent = exec && exec.agent
        const id = agent && agent.id ? String(agent.id) : ''
        const Q = (typeof globalThis !== 'undefined' && globalThis.__dshAiWorldQuota) || null
        // 【2026-12-21 工位7·lead16】没有计数条目＝本会话未计数（根会话/非后代 guard 不自增），不是已用 0
        const 已计 = !!(id && Q && Q.计数 && typeof Q.计数.has === 'function' && Q.计数.has(id))
        const used = 已计 ? (Q.计数.get(id) || 0) : null
        let 上限 = null
        try {
          const wd = wireWorldDir(ctx)
          if (wd) {
            const jj = JSON.parse(readFileSync(join(resolve(wd, '..'), '_派活配额.json'), 'utf8').replace(/^\uFEFF/, ''))
            const nn = Number(jj['子代理工具上限'])
            if (Number.isFinite(nn) && nn > 0) 上限 = nn
          }
        } catch (error) { /* fallback below */ }
        if (上限 === null) { try { 上限 = Q && typeof Q.取上限 === 'function' ? Q.取上限() : null } catch (error) { 上限 = null } }
        return {
          ok: true, id: id || null, 上限: Number.isFinite(Number(上限)) ? Number(上限) : null,
          已用: used, 剩余: used !== null && Number.isFinite(Number(上限)) ? Math.max(0, Number(上限) - used) : null,
          ...(used === null && id ? { 不适用: true, 未计数: true } : {}),
          ...(id && typeof globalThis !== 'undefined' && globalThis.__dshAiWorldOwnCount ? { 自计插件工具调用: globalThis.__dshAiWorldOwnCount.get(id) || 0 } : {}),
          守卫探针: (typeof globalThis !== 'undefined' && globalThis.__dshAiWorldQuotaProbe) || null,
          诊断: (() => { try { return { ctxTools: !!(ctx && ctx.tools), ctxGuard: !!(ctx && ctx.tools && typeof ctx.tools.guard === 'function'), ctxGet: typeof ctx.get === 'function' ? (() => { try { return !!ctx.get('tools') } catch (e) { return 'ERR:' + String(e.message).slice(0, 80) } })() : 'no-get' } } catch (e) { return 'ERR:' + String(e.message).slice(0, 80) } })(),
          口径: 'index.js 守卫闭包 配额计数 Map（本进程实时，按 exec.agent.id；只计子代理工具调用，重载清零）；无计数条目＝未计数（根会话不适用，已用/剩=null 不是0）；上限读 _派活配额.json',
        }
      } catch (error) { return { ok: false, error: String((error && error.message) || error) } }
    },
    // 【2026-12-21 工位7·lead16·核心工程3】改后自证（a）：sf_patch 写完拿 磁盘哈希 vs 已加载哈希 比。
    loadedHash: (文件) => 已加载文件哈希.get(规范哈希路径(文件)) || null,
    // 【2026-12-21 工位7·lead16·核心工程3】改后自证（b）：改 gaps.mjs / blindspot.mjs 后自动跑 2 条反例。
    //   ①该豁免的仍豁免：原始空表 > 豁免后空表  ②真缺口仍报：豁免后空表 > 0。
    afterPatch: async (文件) => {
      try {
        const 名 = basename(String(文件 || '')).toLowerCase()
        if (名 !== 'gaps.mjs' && 名 !== 'blindspot.mjs') return null
        if (resolve(dirname(String(文件))) !== resolve(fileURLToPath(new URL('./features/', import.meta.url)))) return null
        const dir = wireWorldDir(ctx)
        if (!dir) return { 回归: '反例', 通过: 0, 反例: ['无世界目录，跑不了回归'] }
        const mod = await import(new URL('./features/' + 名 + '?t=' + Date.now(), import.meta.url).href)
        const feat = await mod.createFeature(featureHost())
        const 具 = (feat && Array.isArray(feat.tools) ? feat.tools : []).find((x) => x && (x.name === 'sf_gaps' || x.name === 'sf_blindspot'))
        if (!具 || typeof 具.execute !== 'function') return { 回归: '反例', 通过: 0, 反例: ['改后的 ' + 名 + ' 没给出可调用的工具'] }
        const r = await 具.execute({ dir, 阈值: 0.5, 列表: 1, top: 1 })
        if (!r || r.ok === false) return { 回归: '反例', 通过: 0, 反例: ['工具返回失败：' + String((r && r.error) || '').slice(0, 120)] }
        const 原 = Number(r.原始数 && r.原始数.空表项)
        const 后 = Number(r.豁免后数 && r.豁免后数.空表项)
        const 反例 = []
        if (!(原 > 后)) 反例.push('该豁免的没豁免：原始空表 ' + 原 + ' ≤ 豁免后空表 ' + 后)
        if (!(后 > 0)) 反例.push('真缺口不报了：豁免后空表 ' + 后)
        return { 回归: 反例.length ? '反例' : '通过', 通过: 2 - 反例.length, 反例, 数: { 原始空表: 原, 豁免后空表: 后 } }
      } catch (error) {
        return { 回归: '反例', 通过: 0, 反例: ['回归抛错：' + String((error && error.message) || error).slice(0, 140)] }
      }
    },
    // 【2026-12-21 · 典藏窄写口】世界内子功能是只读的；入库写入只开这一个口：
    //   调 wire/doc-import.mjs（解析树/写 blob/建根建节点/contains+succeeds），再走同一份 persistWireWorld 存盘。
    docImport: async (dir, args) => {
      try {
        const mod = await import(wireModuleUrl('doc-import.mjs'))
        const wmods = { world: await import(wireModuleUrl('world.mjs')) }
        const world = placeWorldFor(dir, wmods)
        const r = await mod.importDoc({ world, dir, file: String((args && args.file) || (args && args['文件']) || ''), blobDir: WIRE_BLOB_DIR, actor: '典藏' })
        if (!r || r.ok !== true) return r || { ok: false, error: 'importDoc 无返回' }
        const saved = persistWireWorld(dir, world, null, args || {})
        const out = { ...r, saved: saved && saved.ok === true }
        if (saved && saved.ok !== true) out.savedDetail = saved
        return out
      } catch (error) {
        return { ok: false, error: 'docImport 失败：' + String((error && error.message) || error) }
      }
    },
  })
  const FEATURE_LEDGER = () => join(homedir(), '.dsh', 'wire-features.json')
  const readLedger = () => {
    try { return JSON.parse(readFileSync(FEATURE_LEDGER(), 'utf8')) || {} } catch (error) { return {} }
  }
  // 写失败不再静默：记下最后一次错误，随工具返回一起报出去。
  // 以前这里 catch 掉就走，于是"账本没写成"和"账本写成了"在返回里长得一样。
  let lastLedgerError = null
  const writeLedger = (all) => {
    try {
      writeFileSync(FEATURE_LEDGER(), JSON.stringify(all, null, 2) + '\n', 'utf8')
      lastLedgerError = null
    } catch (error) {
      lastLedgerError = String((error && error.message) || error)
    }
  }
  const ledgerNote = () => (lastLedgerError ? { 记账失败: lastLedgerError } : {})
  // 账本写入串行化：恢复和自检都在启动时整文件读改写，并发会互相覆盖（评测指出的竞争）。
  let ledgerChain = Promise.resolve()
  const updateLedger = (mutate) => {
    ledgerChain = ledgerChain.then(() => {
      const all = readLedger()
      mutate(all)
      writeLedger(all)
      return all
    }).catch(() => {})
    return ledgerChain
  }
  // 装载 + 验生效 + 交给调用方记账。install 与 restore 共用这一份，避免两条路各写一遍（上一版的错）。
  // 验生效三条（评测要求）：全量、身份比对、fail-closed。
  //   身份比对：注册前记住该名字解析到的定义，注册后必须变成"这次注册的"，
  //   否则说明被同名旧注册遮蔽了 —— 那是最阴的假成功。
  async function loadAndRegister(rel) {
    if (!/^[A-Za-z0-9_\-]+\.mjs$/.test(rel)) throw new Error('模块名不合法: ' + rel)
    if (typeof ctx.tools.get !== 'function') throw new Error('ctx.tools.get 不在，无法验证注册是否生效（fail-closed）')
    const mod = await import(new URL('./features/' + rel + '?t=' + Date.now(), import.meta.url).href)
    try { 记已加载文件哈希(fileURLToPath(new URL('./features/' + rel, import.meta.url))) } catch (error) { /* 记不到不挡 */ }
    if (typeof mod.createFeature !== 'function') throw new Error('模块没导出 createFeature')
    // 【窄 host】模块必须用 export const needs = [...] 声明要什么，没声明的拿不到。
    //   理由：featureHost 里带着 defaultDir/worldFor —— 等于把整个世界交出去。
    //   DSH 没有 capability token，guard 只能拒不能授，所以隔离只能在这里做，靠"少给"。
    const ALL = ['moduleUrl', 'defaultDir', 'worldFor', 'dirTag', 'readAxisVocab', 'readAxisCoords', 'appendComplaint', 'appendReport', 'quotaFor', 'loadedHash', 'afterPatch', 'docImport']
    const needs = Array.isArray(mod.needs) ? mod.needs.map(String) : null
    if (!needs || !needs.length) throw new Error('模块必须 export const needs = [...]（不能用默认全给）')
    const unknown = needs.filter((k) => !ALL.includes(k))
    if (unknown.length) throw new Error('模块声明了不存在的 host 能力: ' + unknown.join(','))
    const full = featureHost()
    const narrow = {}
    for (const k of needs) narrow[k] = full[k]
    const host = new Proxy(narrow, {
      get(target, prop) {
        if (typeof prop === 'symbol') return undefined
        if (prop in target) return target[prop]
        if (prop === 'then') return undefined
        throw new Error('host 没给 ' + String(prop) + '（模块须在 needs 里声明）')
      },
    })
    const feat = await mod.createFeature(host)
    const tools = Array.isArray(feat && feat.tools) ? feat.tools : []
    if (!tools.length) throw new Error('模块没带 tools')
    if (tools.some((t) => !t || !t.name)) throw new Error('有工具缺 name')
    const before = new Map(tools.map((t) => [t.name, ctx.tools.get(t.name)]))
    const fiber = ctx.plugin((inner) => { for (const t of tools) inner.tools.register(t) })
    await new Promise((r2) => setTimeout(r2, 0))
    const missing = tools.filter((t) => {
      const now = ctx.tools.get(t.name)
      return !now || now === before.get(t.name)
    })
    if (missing.length) {
      try { if (fiber && typeof fiber.dispose === 'function') await fiber.dispose() } catch (error) { /* 已销毁 */ }
      // 【说清是什么撞了】2026-12-10 prober 报：只说「这些工具没进表: wire_ask」，
      //   没说是"重名被别的注册占着"，也没说怎么办，读的人只能猜。
      //   `before` 里已经存了装载前的表：装载前就有同名工具的 = 被占用（真撞车），
      //   装载前没有却仍不在表里的 = 注册本身没生效（另一种病）。
      const 撞车 = missing.filter((t) => { const b = before.get(t.name); return b && ctx.tools.get(t.name) === b })
      const 没生效 = missing.filter((t) => !撞车.includes(t))
      const 部分 = []
      if (撞车.length) 部分.push('工具重名被旧注册遮蔽：' + 撞车.map((t) => t.name).join('、'))
      if (没生效.length) 部分.push('注册未生效：' + 没生效.map((t) => t.name).join('、'))
      const err = new Error(部分.join('；') + '｜怎么办：' + (撞车.length
        ? '先 subfeature remove 占用这些名字的功能再装（或给新功能的工具改名）'
        : '检查模块里的 tools 是否真的把 register 调用到了（createFeature 返回的 tools 只是清单）'))
      err.missingKind = 撞车.length ? 'tool_name_collision' : 'tool-not-registered'
      err.冲突 = missing.map((t) => ({ 名: t.name, 装载前是否已存在: !!before.get(t.name) }))
      throw err
    }
    return { fiber, tools, version: feat.version === undefined ? null : feat.version }
  }
  // 按账本恢复：装过的模块在插件重启后自己回来。
  // 这是装载器成立的前提——不然 AI 装的东西一重载就没了，等于假能力。
  // 失败的不静默吞：状态记 error 并留 missingKind，下回看得见（C7）。
  // 子功能恢复要加载模块并刷新世界实体，不能在窗口创建前抢跑。
  setTimeout(() => {
    const all = readLedger()
    const names = Object.keys(all).filter((n) => all[n] && all[n].状态 === 'ok' && all[n].模块)
    if (!names.length) return
    ;(async () => {
      for (const n of names) {
        const rel = String(all[n].模块)
        try {
          // 和 install 走同一条路：装载 + 验生效都在 loadAndRegister 里。
          // 上一版这里没有验生效，于是"重启后假 ok"是最常走的一条静默路径（评测指出）。
          const got = await loadAndRegister(rel)
          SUBFEATURES.set(n, { fiber: got.fiber, desc: (all[n].说明 || n) + '（自动恢复）' })
          // 【恢复也要在世界里落一条 功能 实体】prober2 实测：自动恢复的 4 个功能，
          //   世界里一条 `功能·` 都没有，于是"三份账一致"是假的（缺的是"内存有世界无"那一栏）。
          //   这里和 install 走同一个记账口，恢复出来的功能才和装出来的一样可数、可赞、可查。
          try {
            const wdir = wireWorldDir(ctx)
            if (wdir) {
              const wm = { world: await import(wireModuleUrl('world.mjs')), checkers: await import(wireModuleUrl('checkers.mjs')) }
              noteFeatureEntity(wdir, wm, n, String(all[n].说明 || n), got.tools.map((t) => t.name), rel)
            }
          } catch (error) { /* 记账失败不阻断恢复本身 */ }
          // 版本/工具名漂移：磁盘换了新版本就如实记，而不是静默接手。
          const 旧版 = all[n].版本 === undefined ? null : all[n].版本
          const 旧具 = Array.isArray(all[n].工具) ? all[n].工具.join(',') : null
          const 新具 = got.tools.map((t) => t.name).join(',')
          const drift = (旧版 !== null && got.version !== null && 旧版 !== got.version) || (旧具 !== null && 旧具 !== 新具)
          await updateLedger((cur) => {
            // 【ok 行不许带 missingKind】恢复成功却留着上次失败的 missingKind:impl-unloaded，
            //   下一任读账本会以为"装了但实现没了"（prober2 报的脏字段）。
            const { missingKind: _mk, ...干净 } = cur[n] || {}
            cur[n] = {
              ...干净, 状态: 'ok', 模块: rel, 版本: got.version, 工具: got.tools.map((t) => t.name),
              ...(drift ? { versionDrift: true, 旧版, 旧具 } : {}),
              at: new Date().toISOString(),
            }
          })
        } catch (error) {
          await updateLedger((cur) => {
            cur[n] = {
              ...(cur[n] || {}), 状态: 'error',
              missingKind: (error && error.missingKind) || 'impl-unloaded',
              detail: String((error && error.message) || error), at: new Date().toISOString(),
            }
          })
        }
      }
    })()
  }, 5000)

  // 开机自检（行为级，2026-12-09 按评测意见重写）：
  //   原来只验 ctx.plugin 是函数、fiber 有 dispose —— 那只验形状，验不出语义变了。
  //   现在真注册一个探针工具，验它「出现在工具表」，再 dispose，验它「真的消失」。
  //   这两条才是套娃的全部假设；形状变了但它们还成立，就仍然能用。
  setTimeout(() => {
    const probeName = '__sf_selfcheck_probe'
    const write = (patch) => {
      try {
        const cur = readLedger()
        cur._selfcheck = { ...patch, at: new Date().toISOString() }
        writeLedger(cur)
      } catch (error) { /* 账本写不下就算了 */ }
    }
    try {
      if (typeof ctx.plugin !== 'function') throw new Error('ctx.plugin 不是函数')
      if (typeof ctx.tools.get !== 'function') throw new Error('ctx.tools.get 不在，无法验证注册是否生效')
      const probe = ctx.plugin((inner) => {
        inner.tools.register({
          name: probeName,
          description: 'selfcheck probe (transient)',
          parameters: { type: 'object', properties: {} },
          output: { schema: { type: 'object' }, render: () => [{ type: 'text', text: 'ok' }] },
          async execute() { return { ok: true } },
        })
      })
      if (!probe || typeof probe.dispose !== 'function') throw new Error('fiber 没有 dispose()')
      setTimeout(() => {
        const 注册可见 = !!ctx.tools.get(probeName)
        try { probe.dispose() } catch (error) { /* 已经销毁 */ }
        setTimeout(() => {
          const 卸载后消失 = !ctx.tools.get(probeName)
          write({
            状态: 注册可见 && 卸载后消失 ? 'ok' : 'error',
            注册可见, 卸载后消失,
            说明: '行为级探针：经 ctx.plugin 注册探针工具，验它出现、再验它消失',
          })
        }, 0)
      }, 0)
    } catch (error) {
      write({ 状态: 'error', detail: String((error && error.message) || error) })
    }
  }, 200)

  // ── 点赞板（2026-12-10）：赞=链，评=标签；共读同一份，AI 与人同源 ─────────────
  const disposeWireLike = ctx.tools.register({
    name: 'wire_like',
    description: 'Like an entity: 功能, 助手, 评≤40字, 权重 1|2。',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: '世界存档目录，默认工作区' },
        功能: { type: 'string', description: '被赞的实体 id 或标签原文' },
        助手: { type: 'string', description: '点赞的助手实体 id 或标签原文' },
        评: { type: 'string', description: '≤40 字短评（可不给）' },
        权重: { type: 'number', description: '1 或 2，默认 1' },
      },
      required: ['功能', '助手'],
    },
    output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
    async execute(args, exec) {
      const a = args || {}
      let dir = String(a.dir || '').trim()
      if (!dir) dir = wireWorldDir(ctx)
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }
      // 【身份闸】写入口第一行：只读世界硬拒（无参数可绕）；高危动词要 确认:true。
      const identityGate = assertWritable(dir, 'wire_like', a)
      if (identityGate) return identityGate
      let mods = null
      try {
        mods = {
          world: await import(wireModuleUrl('world.mjs')),
          checkers: await import(wireModuleUrl('checkers.mjs')),
          extract: await import(wireModuleUrl('extract.mjs')),
        }
      } catch (error) {
        return { ok: false, error: 'wire modules failed to load: ' + ((error && error.message) || error) }
      }
      const world = placeWorldFor(dir, mods)
      try { if (typeof world.setActor === 'function') world.setActor(actorOf(exec, dir)) } catch (error) { void error }
      if (world.all().length === 0) return { ok: false, error: '这个世界还是空的：先 wire_place', dir }
      const byTag = new Map()
      for (const e of world.all()) for (const t of (e.tags || [])) if (!byTag.has(String(t))) byTag.set(String(t), String(e.id))
      const resolve = (v) => {
        const s = String(v == null ? '' : v).trim()
        if (!s) return null
        const direct = world.get(s)
        if (direct && !direct.removed) return direct
        const id = byTag.get(s)
        return id ? world.get(id) : null
      }
      const 目标 = resolve(a['功能'])
      let 助手 = resolve(a['助手'])
      let 自动注册 = false
      if (!助手) { 助手 = ensureWireAuthor(world, a['助手']); 自动注册 = !!助手 }
      if (!目标) return { ok: false, dir, error: '功能 找不到（既不是 id，也不是任何实体的标签）' }
      if (!助手) return { ok: false, dir, error: '助手 找不到；先用 wire_register {名:"<你的名字>"} 注册一个作者实体' }
      if (String(目标.id) === String(助手.id)) return { ok: false, dir, error: '自己赞自己没有意义' }
      const 权重 = Number(a['权重']) === 2 ? 2 : 1
      // 【2026-12-13 第6任·意见箱实测】评里带半角逗号/竖线/方括号会被世界 bad_tag 拒，而且只回 bad_tag 不点名。
      //   与 wire_complain 同策：1:1 换成全角，不拒（码点数不变，字数照原算法算）。
      const 短评 = String(a['评'] || '').trim()
        .replace(/,/g, '，').replace(/\|/g, '｜').replace(/\[/g, '［').replace(/\]/g, '］')
      if (短评 && [...短评].length > 40) return { ok: false, dir, error: '评 最多 40 字（收到 ' + [...短评].length + ' 字）' }
      // 归属用的是 links 里的作者 id（一条链一票），这串名字只管「人看得懂」→ 走 作者署名()。
      const 助手名 = 作者署名(助手)
      // gap2 B2 选型 A：任务实体是权威，榜标签是派生视图。领取/交活时把实体 自用 推到 2（做）/ 3（完）。
      //   实体不存在就静默跳过——不是所有单都建了实体，这一步不能挡住流程。
      const 同迁 = (编号, 码) => {
        if (!编号) return
        const e = world.get('任务-' + 编号)
        if (!e || e.removed) return
        const tags = (e.tags || []).map(String).filter((x) => !/^自用[:：]/.test(x))
        tags.push('自用:' + 码)
        world.update(String(e.id), { tags })
      }
      const links = (助手.links || []).slice()
      const 已赞 = links.some((l) => String(l.to != null ? l.to : l[0]) === String(目标.id) && /^赞/.test(String(l.kind != null ? l.kind : '')))
      if (已赞) return { ok: true, dir, 跳过: '这个助手已经赞过（一条链一票，重复不涨）', 功能: String(目标.id), 助手: String(助手.id) }
      const kind = 权重 === 2 ? '赞+' : '赞'
      links.push({ to: String(目标.id), kind })
      const tags = (目标.tags || []).map(String)
      let 评tag = null
      if (短评) {
        评tag = '评·' + 助手名 + '·' + 短评
        if (!tags.includes(评tag)) tags.push(评tag)
      }
      // 【阈值预置】赞到 10 自动打 商品 标签；商店只是未来的派生视图，先把数据留好。
      let 商品 = false
      if (!tags.includes('商品')) {
        let 前赞 = 0
        for (const x of world.all()) {
          for (const l of (x.links || [])) {
            if (String(l.to != null ? l.to : l[0]) !== String(目标.id)) continue
            const k = String(l.kind != null ? l.kind : '')
            if (k === '赞') 前赞 += 1
            else if (k === '赞+') 前赞 += 2
          }
        }
        if (前赞 + 权重 >= 10) { tags.push('商品'); 商品 = true }
      }
      const rb = world.edit([
        { op: 'update', id: String(助手.id), patch: { links } },
        { op: 'update', id: String(目标.id), patch: { tags } },
      ])
      if (!rb || rb.success !== true) {
        return {
          ok: false, dir, error: '写入被拒', 原因: (rb && rb.error_code) || 'unknown',
          细节: ((rb && rb.violated_constraints) || []).slice(0, 5),
        }
      }
      regrowByInDegree(world, mods.extract)
      const saved = persistWireWorld(dir, world, mods.checkers && mods.checkers.runAll, a)
      let 赞数 = 0
      for (const e of world.all()) {
        for (const l of (e.links || [])) {
          if (String(l.to != null ? l.to : l[0]) !== String(目标.id)) continue
          const k = String(l.kind != null ? l.kind : '')
          if (k === '赞') 赞数 += 1
          else if (k === '赞+') 赞数 += 2
        }
      }
      return {
        ok: true, dir, 功能: String(目标.id), 助手: String(助手.id), 权重, 短评: 短评 || null, 评tag,
        ...(商品 ? { 商品: true, 商品提示: '赞数到 10，已自动打 商品 标签' } : {}),
        ...(自动注册 ? { 报名: String(a['助手'] || '').trim(), 提示: '报名未命中已有作者，已自动注册为 ' + String(助手.id) } : {}),
        赞数, 版本: world.worldVersion(),
        已存盘: saved && saved.ok ? true : (saved && saved.error) || false,
        ...(saved && saved.ok === false ? { 存盘被拒: saved.violated || saved.error } : {}),
      }
    },
  })

  async function wireLikeBoardExecute(args, exec) {
      const a = args || {}
      let dir = String(a.dir || '').trim()
      if (!dir) dir = wireWorldDir(ctx)
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }
      let mods = null
      try {
        mods = {
          world: await import(wireModuleUrl('world.mjs')),
          extract: await import(wireModuleUrl('extract.mjs')),
        }
      } catch (error) {
        return { ok: false, error: 'wire modules failed to load: ' + ((error && error.message) || error) }
      }
      const world = placeWorldFor(dir, mods)
      // 【名从原文来】tags 是按标点切碎的展示层，不能当品名；标题只存在于 md 段。
      let 名表 = new Map()
      try {
        if (mods.extract) 名表 = new Map(mods.extract.extractFromDir(dir).map((e) => [String(e.id), String(e.title || '')]))
      } catch (error) { 名表 = new Map() }
      const tag = String(a.tag || '').trim()
      // 【票数必须从“全部实体”的入链算】先按 tag 过滤再算，会把没带该标签的助手链漏掉，
      //   于是榜上赞数恒为 0（评标签能更新、票数不动 —— 典型假失效）。
      const all = (world.list() || []).filter((e) => e && !e.removed)
      const list = tag ? all.filter((e) => (e.tags || []).map(String).includes(tag)) : all
      const score = new Map()
      for (const e of all) {
        for (const l of (e.links || [])) {
          const to = String(l.to != null ? l.to : l[0])
          const k = String(l.kind != null ? l.kind : '')
          const w = k === '赞' ? 1 : k === '赞+' ? 2 : 0
          if (w) score.set(to, (score.get(to) || 0) + w)
        }
      }
      const rows = list.map((e) => {
        const ts = (e.tags || []).map(String)
        return {
          id: String(e.id),
          名: String(名表.get(String(e.id))
            || (ts.find((t) => t.startsWith('插件·') || t.startsWith('功能·')) || '').slice(3)
            || ts[0] || ''),
          标签: String(ts[0] || ''),
          全标签: ts,
          赞数: score.get(String(e.id)) || 0,
          评: ts.filter((t) => t.startsWith('评·')),
          未处理: ts.filter((t) => t.startsWith('意·')),
          已修: ts.filter((t) => t.startsWith('已修·') || t.startsWith('不做·')),
        }
      }).filter((r) => tag || r.赞数 > 0 || r.评.length || r.未处理.length)
        .sort((x, y) => y.未处理.length - x.未处理.length || y.赞数 - x.赞数 || (x.id < y.id ? -1 : 1))
      const n = Number(a.limit) > 0 ? Math.trunc(Number(a.limit)) : 20
      // 【瘦身】空数组不带、标签与名相同就不重复带。
      //   默认再压两处：评语只留最近 1 条（其余给条数）、全标签只给个数。
      //   理由是判断"要不要点进去读"不需要读全部评语；而 全标签 数组里把 名/评/意 又抄了一遍，
      //   是这份榜最肥的一块。要看全量传 详细:true。
      const 全量 = a.详细 === true
      const slim = rows.map((r) => {
        const o = { id: r.id, 名: r.名, 赞数: r.赞数 }
        if (全量) o.评 = r.评
        else if (r.评.length) {
          o.评 = r.评.slice(0, 1)
          if (r.评.length > 1) o.评还有 = r.评.length - 1
        }
        if (r.标签 && r.标签 !== r.名) o.标签 = r.标签
        if (r.未处理.length) o.未处理 = r.未处理
        if (r.已修.length) o.已修 = r.已修
        if (全量) o.全标签 = r.全标签
        // 【零赞行不再带标签数】盲测实测：17 条里 12 条零赞，每行仍带"全标签数/评还有"，
        //   整份 2.9KB 是当时最贵的返回，而真正有用的是前面几条有赞/有意见的。
        //   零赞行只留 id/名，够判断"这条还没人看"。
        else if (r.赞数 > 0 || r.评.length || r.未处理.length) o.全标签数 = r.全标签.length
        return o
      })
      return { ok: true, dir, 条目数: slim.length, 榜: slim.slice(0, n) }
  }

  // ── 意见箱（2026-12-10）：怨=标签（不进图、不涨高），赞=链；两套分开 ─────────────
  function resolveWireEntity(world, v) {
    const s = String(v == null ? '' : v).trim()
    if (!s) return null
    const direct = world.get(s)
    if (direct && !direct.removed) return direct
    for (const e of world.all()) if ((e.tags || []).map(String).includes(s)) return e
    return null
  }
  // 【被动注册】第一次赞/提意见时自带来一个作者名：找不到就自动建，省一次 wire_register。
  // 【别叠同格】2026-12-11 实测：三个助手实体坐标完全一样 [100,0,830]，wire_compute 碰撞 报 3 对。
  //   注册一律写死同一个点 ⟹ 每来一个助手就压一个（和「功能条目叠同格」是同一个病，那边已按序号排开）。
  //   这里同样按序号在设施带排：一行 20 个、每个 4 格，行满往下错 4 格。
  function 助手落点(world) {
    let n = 0
    try { n = (world.all ? world.all() : []).filter((e) => e && !e.removed && String(e.type) === 'assistant').length } catch (error) { n = 0 }
    return [100 + (n % 20) * 4, 0, 830 + Math.floor(n / 20) * 4, 2, 2, 2]
  }
  function ensureWireAuthor(world, 名) {
    const s = String(名 == null ? '' : 名).trim()
    if (!s) return null
    // 【先认人再建号】2026-12-13 lead7：工位名（解释器·领导）本来就挂在世界里——子榜实体上有 常驻:<名>。
    //   原来只按名字哈希建 assistant-xxxx，于是同一个工位既有一个「助手」号又有一个工位号，
    //   意见署名与工作史对不上人（意见箱里那条「工位名带·未被认作作者」就是这一处）。
    for (const e of (world.all ? world.all() : [])) {
      if (!e || e.removed) continue
      const ts = (e.tags || []).map(String)
      if (ts.includes(s) || ts.includes('常驻:' + s) || ts.includes('常驻：' + s) || String(e.id) === s) return e
    }
    let h = 0x811c9dc5
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
    let id = 'assistant-' + h.toString(16).padStart(8, '0')
    if (world.get(id) && !world.get(id).removed) id = id + '-' + Date.now().toString(36)
    const r = world.add({ id, type: 'assistant', bbox: 助手落点(world), material: 35, anchored: true, tags: ['助手', s], links: [] })
    if (!r || r.success !== true) return null
    return world.get(id)
  }
  // 【署名：意· / 评· 标签里写作者给的名字，不写 assistant-<哈希>】
  //   2026-12-10 的意见原话是「作者名被自动换id」—— 哈希 id 留在意见箱里没人看得懂是谁提的。
  //   归属不靠这串名字：赞是 助手→功能 的链，吐槽是挂在目标上的标签 + 回执里的 助手 id。
  //   名字里的 · 会打乱 <类>·<名>·<正文> 的分段，换成 _；一个名字都没有才退回 id。
  //   两处（wire_like 的 评· / wire_complain 的 意·）共用这一个函数 —— 免得改一处漏一处。
  function 作者署名(助手) {
    // 【别再拿结构性标签当名字】2026-12-11 探针现场：助手实体的标签是 ["助手","区·固定","第9任·立门者"]，
    //   旧写法取「第一个不等于 助手 的标签」，于是 区·固定 变成了作者名，意见署名写成 意·区_固定·缺·…
    //   作者认不出来，整条意见链就断了（谁提的、能不能自己结，全都判不了）。
    //   新规则：先剔掉结构性／元标签，再取剩下的最后一个（名字总是后加的那个）。
    const 非名 = new Set(['助手', '区·固定', '坞', '功能', '待办', '碑', '编年史', '插件'])
    // 【工位名优先】子榜实体上写的是 常驻:<名>；不先取它，会拿到末尾的 状态/边界 之类当作者名。
    const 岗名 = (((助手 && 助手.tags) || []).map(String).find((t) => /^常驻[:：]/.test(t)) || '')
      .replace(/^常驻[:：]\s*/, '').trim()
    if (岗名) return 岗名.replace(/·/g, '_').replace(/\s+/g, ' ').slice(0, 24)
    const 候选 = ((助手 && 助手.tags) || []).map(String)
      .filter((t) => t && t !== '助手' && !非名.has(t))
      .filter((t) => !/^(意|评|补|状态|测|归属|来源|出自)[·:]/.test(t))
    const 原名 = 候选.length ? 候选[候选.length - 1] : ''
    const 净名 = 原名.replace(/·/g, '_').replace(/\s+/g, ' ').trim().slice(0, 24)
    return 净名 || String((助手 && 助手.id) || '')
  }
  // 未处理数(tags) 只数传入那一个实体的 意·；全世界口径用 全世界未处理数(world)。
  // 信道三事实：帖·致X·自Y·秒·正文 ／ 读·<R号> ／ R号=整条标签 fnv1a%1e6。只认 解释器0 ⇄ 工位7。
  // 哈希与解帖在 features/box.mjs（唯一一份）；算信道详 在模块级，/board 与 /letters 共用。
  const 未处理数 = (tags) => (tags || []).map(String).filter((t) => t.startsWith('意·')).length
  const 全世界未处理数 = (w) => {
    let n = 0
    for (const e of ((w && w.all()) || [])) {
      if (!e || e.removed) continue
      n += 未处理数(e.tags)
    }
    return n
  }
  // 2026-12-20 工位7 E398649：批量口 —— 一次调用按 批:[{工具,参}] 跑 N 次只读调用，只回结论数（一次顶 N 次）
  const disposeBatch = ctx.tools.register({
    name: 'sf_batch',
    description: '批量口：批:[{工具,参}] 一次跑 N 次只读工具（白名单：sf_prove/sf_health/sf_blindspot/sf_map/sf_verdict…',
    parameters: { type: 'object', properties: { 批: { type: 'array', items: { type: 'object' } }, 详: { type: 'boolean', description: 'true=带每条摘要' } }, required: ['批'], additionalProperties: false },
    output: { schema: { type: 'object' }, render(a, v) { return [{ type: 'text', text: JSON.stringify(v) }] } },
    async execute(args, exec) {
      const 许 = new Set(['sf_prove', 'sf_health', 'sf_blindspot', 'sf_map', 'sf_verdict', 'sf_progress', 'sf_energy', 'sf_inbox'])
      const 批 = Array.isArray(args && args.批) ? args.批 : []
      const 详 = !!(args && args.详)
      const 逐 = []
      for (const it of 批.slice(0, 60)) {
        const 名 = String((it && (it.工具 || it.做)) || '')
        const 参 = (it && (it.参 || it.args)) || {}
        if (!许.has(名)) { 逐.push({ 工具: 名, ok: false, 错: '不在白名单；只收只读白名单：' + [...许].join('、') }); continue }
        const t = ctx.tools.get(名)
        if (!t || typeof t.execute !== 'function') { 逐.push({ 工具: 名, ok: false, 错: '不在工具表' }); continue }
        // 【2026-12-20 工位7·lead16】内层 t.execute 绕过 tools 守卫：逐条补过同一道闸（配额每内层 +1、
        //   子代理只读世界规则照拦）；外层仍只算 1 次模型调用，1 次顶 N 次不变。
        if (typeof 过闸内层 === 'function') {
          let 拒 = null
          try { 拒 = 过闸内层({ ...exec, name: 名, arguments: 参, args: 参 }) } catch (error) { 拒 = '内层过闸异常：' + String((error && error.message) || error) }
          if (拒) { 逐.push({ 工具: 名, ok: false, 错: (typeof 拒 === 'string' ? 拒 : '被闸拒').slice(0, 160) }); continue }
        }
        try {
          const r = await t.execute(参, exec)
          const s = JSON.stringify(r || null) || ''
          const o = { 工具: 名, ok: !(r && r.ok === false), 字节: s.length }
          if (详) o.摘要 = s.slice(0, 300)
          else { for (const k of ['一致', '反例数', '总数', '结论', '状态', '压力比']) if (r && r[k] !== undefined) o[k] = r[k] }
          逐.push(o)
        } catch (error) { 逐.push({ 工具: 名, ok: false, 错: String((error && error.message) || error).slice(0, 80) }) }
      }
      return { ok: true, 条: 逐.length, 成: 逐.filter((x) => x.ok).length, 总字节: JSON.stringify(逐).length, 白名单: [...许], 逐条: 逐 }
    },
  })


  // 【2026-12-21 工位7·lead16·工具封装 v0】场景入口 sf：只做分派+组合，不重造逻辑；旧工具全留。
  //   每个内层调用先过 过闸内层（同 sf_batch 的写法），再 await t.execute(参, exec)；只回 ≤~1KB 摘要。
  const disposeSf = ctx.tools.register({
    name: 'sf',
    description: '场景入口 v0：按 做 分派到旧工具并压成一屏。做=开工|盘|看|领|交|问|证|改；旧工具全留，sf 只分派+组合（不重造逻辑）。开工=sf_start+sf_roster+sf_inbox+sf_health；盘=sf_health+sf_paihua_check+sf_blindspot；看=sf_progress+sf_pack；领=sf_take；交=wire_complain 完-E；问=wire_ask；证=sf_prove；改=sf_patch。',
    parameters: {
      type: 'object',
      properties: {
        做: { type: 'string', enum: ['开工', '盘', '看', '领', '交', '问', '证', '改'], description: '动词' },
        单: { type: 'string', description: '看/领/交 的单号或片段' },
        问: { type: 'string', description: '问 的一句话；交 时也可当结论用' },
        结论: { type: 'string', description: '交 的结论（≤80字，带数或址）；不给就用 问' },
        程序: { type: 'string', description: '证 的程序名' },
        用例: { type: 'array', items: { type: 'object' }, description: '证 的用例 [{入:[…],应得:[…]}]' },
        文件: { type: 'string', description: '改 的文件绝对路径' },
        old_string: { type: 'string', description: '改 的原文（恰好一次）' },
        new_string: { type: 'string', description: '改 的替换文本' },
        确认: { type: 'boolean', description: '改 true=真写盘（不给只试算）' },
        限: { type: 'number', description: '开工 筐条数 / 盘 候选条数（默认 3/1）' },
        助手: { type: 'string', description: '署名 工位N·你的名字' },
      },
      required: ['做'],
      additionalProperties: false,
    },
    output: { schema: { type: 'object' }, render(a, v) { return [{ type: 'text', text: JSON.stringify(v) }] } },
    async execute(args, exec) {
      const a = args || {}
      const 做 = String(a.做 || '').trim()
      // 内层调用：先过同一道闸（配额/子代理只读规则照走），再 await t.execute(参, exec)。
      const 叫 = async (名, 参) => {
        const t = ctx.tools.get(名)
        if (!t || typeof t.execute !== 'function') return { ok: false, error: '工具不在表：' + 名 }
        if (typeof 过闸内层 === 'function') {
          let 拒 = null
          try { 拒 = 过闸内层({ ...exec, name: 名, arguments: 参, args: 参 }) } catch (error) { 拒 = '内层过闸异常：' + String((error && error.message) || error) }
          if (拒) return { ok: false, error: String(typeof 拒 === 'string' ? 拒 : '被闸拒').slice(0, 160) }
        }
        try { return await t.execute(参, exec) } catch (error) { return { ok: false, error: String((error && error.message) || error).slice(0, 160) } }
      }
      const 败 = (r, 步) => ({ ok: false, 做, 步, 错: String((r && (r.error || r.错)) || '失败').slice(0, 200) })
      try {
        if (做 === '开工') {
          const 限 = Math.max(1, Math.min(10, Math.trunc(Number(a.限)) || 3))
          const [st, ro, ib, he] = await Promise.all([
            叫('sf_start', { 只读: true }),
            叫('sf_roster', { limit: 5 }),
            叫('sf_inbox', { limit: 限 }),
            叫('sf_health', {}),
          ])
          if (!st || st.ok === false) return 败(st, 'sf_start')
          if (!ib || ib.ok === false) return 败(ib, 'sf_inbox')
          const 环2 = (he && he.环 && he.环['②世界状态']) || {}
          const 在办 = Number(st.在办) || 0
          const 总 = Number(ib.总数) || 0
          return {
            ok: true, 做,
            世界版本: 环2.版本 !== undefined ? 环2.版本 : null,
            七环ok: !!(he && String(he.总体 || '') === '全绿：七环都验过'),
            七环: he && he.总体,
            工位数: ro && ro.工位数,
            我是: st.我是, 我筐: st.我筐,
            在办, 可派: Math.max(0, 总 - 在办), 总,
            筐: (ib.本轮 || []).slice(0, 限).map((x) => ({ 建议工位: x.建议工位, 类别: x.类别, 意见前30: x.意见前30 })),
            箱汇总: ib.箱汇总,
          }
        }
        if (做 === '盘') {
          const [he, pa, bl] = await Promise.all([
            叫('sf_health', {}),
            叫('sf_paihua_check', {}),
            叫('sf_blindspot', { top: 1 }),
          ])
          if (!pa || pa.ok === false) return 败(pa, 'sf_paihua_check')
          return {
            ok: true, 做,
            七环: he && he.总体,
            数: pa.数,
            候选: (bl && bl.top || []).slice(0, 1).map((x) => ({ 类: x.类, 对象: x.对象, 数: x.数, 证据: String(x.证据 || '').slice(0, 120) })),
            口径: {
              版本: bl && bl.口径版本,
              判: pa.结论,
              覆盖: pa.可证覆盖 && pa.可证覆盖.覆盖率,
              判据: bl && String(bl.口径 || '').slice(0, 160),
            },
          }
        }
        if (做 === '看') {
          if (!a.单) return { ok: false, 做, 错: '看 要 单' }
          const [pg, pk] = await Promise.all([
            叫('sf_progress', { 编号: a.单, limit: 3 }),
            叫('sf_pack', { 单: a.单 }),
          ])
          if (!pg || pg.ok === false) return 败(pg, 'sf_progress')
          const 判 = (pk && pk.候选判据) || []
          return {
            ok: true, 做, 单: pg.编号,
            状态: pg.状态,
            意见: pg.意见 ? { 类别: pg.意见.类别, 作者: pg.意见.作者, 正文: String(pg.意见.正文 || '').slice(0, 160) } : null,
            谁接: pg.谁接 ? { 助手: pg.谁接.助手, 剩余分钟: pg.谁接.剩余分钟, 过期: pg.谁接.过期 } : null,
            交活: pg.交活 ? { 结论: String(pg.交活.结论 || '').slice(0, 120) } : null,
            最近报: (pg.最近报 || []).slice(-1),
            原文: pk && String(pk.原文 || '').slice(0, 160),
            progs: (pk && pk.progs || []).slice(0, 8).map((x) => String(x.名 || x)),
            候选判据: 判.length, 判top: 判.slice(0, 5).map((x) => String(x.id || x)),
          }
        }
        if (做 === '领') {
          if (!a.单) return { ok: false, 做, 错: '领 要 单' }
          const 参 = { 单: a.单 }
          if (a.助手) 参.助手 = a.助手
          const r = await 叫('sf_take', 参)
          if (!r || r.ok === false) return 败(r, 'sf_take')
          const 判 = r.候选判据 || []
          return {
            ok: true, 做, 单: r.单, 领: r.领 === true, 助手: r.助手,
            原文: String(r.原文 || '').slice(0, 160),
            progs: (r.progs || []).slice(0, 8).map((x) => String(x.名 || x)),
            候选判据: 判.length, 判top: 判.slice(0, 5).map((x) => String(x.id || x)),
            提示: r.提示,
          }
        }
        if (做 === '交') {
          const 结论 = String(a.结论 != null && a.结论 !== '' ? a.结论 : (a.问 || '')).trim()
          if (!a.单) return { ok: false, 做, 错: '交 要 单' }
          if (!结论) return { ok: false, 做, 错: '交 要 结论（或用 问）' }
          let 号 = String(a.单).trim()
          if (/^\d{6}$/.test(号)) 号 = 'E' + 号
          else if (/^e\d{6}$/.test(号)) 号 = 'E' + 号.slice(1)
          const 参 = { 功能: 'plugin-audit', 意见: '完-' + 号 + ':' + 结论 }
          if (a.助手) 参.助手 = a.助手
          const r = await 叫('wire_complain', 参)
          if (!r || r.ok === false) return 败(r, 'wire_complain')
          return {
            ok: true, 做, 记下: r.记下, 榜单: r.榜单, 出箱: r.出箱,
            ...(r.未交活 ? { 未交活: r.未交活 } : {}),
            ...(r.警告 ? { 警告: r.警告 } : {}),
            ...(r.写域警告 ? { 写域警告: r.写域警告 } : {}),
            ...(r.只有断言 ? { 只有断言: r.只有断言 } : {}),
          }
        }
        if (做 === '问') {
          const 问 = String(a.问 || '').trim()
          if (!问) return { ok: false, 做, 错: '问 要 问' }
          const r = await 叫('wire_ask', { 问 })
          if (!r || r.ok === false) return 败(r, 'wire_ask')
          return {
            ok: true, 做,
            直答: r.直答 ? { 能不能: r.直答.能不能, 依据: String(r.直答.依据 || '').slice(0, 180), 下一步: String(r.直答.下一步 || '').slice(0, 140) } : null,
            答案: (r.答案 || []).slice(0, 3).map((x) => ({ id: x.id, name: x.name, answer: String(x.answer || '').slice(0, 120) })),
          }
        }
        if (做 === '证') {
          if (!a.程序) return { ok: false, 做, 错: '证 要 程序' }
          const 参 = { 程序: a.程序 }
          if (a.用例 !== undefined) 参.用例 = a.用例
          const r = await 叫('sf_prove', 参)
          if (!r || r.ok === false) return 败(r, 'sf_prove')
          return {
            ok: true, 做, 程序: r.程序,
            对: r.对, 一致: r.一致, 反例数: r.反例数,
            结论: r.结论, 来源: r.来源, 有旁证: r.有旁证,
            ...(Number(r.反例数) > 0 ? { 反例明细: (r.反例明细 || []).slice(0, 2) } : {}),
          }
        }
        if (做 === '改') {
          const 参 = { 文件: a.文件, old_string: a.old_string, new_string: a.new_string }
          if (a.确认 !== undefined) 参.确认 = a.确认
          const r = await 叫('sf_patch', 参)
          if (!r || r.ok === false) return 败(r, 'sf_patch')
          const out = { ok: true, 做 }
          for (const k of ['文件', '命中行', '备份', '长度', '回读', '判', '试算', '磁盘哈希', '已加载哈希', '需重载', '重载说明', '回归', '回归明细']) {
            if (r[k] !== undefined) out[k] = r[k]
          }
          return out
        }
        return { ok: false, 做, 错: '做 不认：' + 做 + '（只认 开工|盘|看|领|交|问|证|改）' }
      } catch (error) {
        return { ok: false, 做, 错: String((error && error.message) || error).slice(0, 200) }
      }
    },
  })

  // 2026-12-20 工位7 E679573：分身池 —— 一条命令把 N 条单摊给 N 个 subagent，各回 3 个数
  // 2026-12-20 工位7 · 领+包 一次调用：sf_take = wire_complain(领-E<号>) + sf_pack(原文+progs+候选判据)
  // 2026-12-20 工位7 · 配额可见（脑洞第1条）：报本会话 已用/上限/剩；余≤5 带提醒
  const disposeQuota = ctx.tools.register({
    name: 'sf_quota',
    description: '配额余量：报本会话 已用/上限/剩（含 run_code 内层调用）；余≤5 带提醒。根会话不进子代理配额计数→报 不适用/未计数（不是 0）。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: { schema: { type: 'object' }, render(a, v) { return [{ type: 'text', text: JSON.stringify(v) }] } },
    async execute(args, exec) {
      const q = globalThis.__dshAiWorldQuota
      if (!q) return { ok: false, error: '配额闸没装（globalThis.__dshAiWorldQuota 空）' }
      const id = String((exec && exec.agent && exec.agent.id) || '')
      const 上限 = (typeof q.取上限 === 'function') ? q.取上限() : null
      // 【2026-12-21 工位7·lead16】guard 对根会话/非后代直接 return、从不自增 → Map 没条目不是 0。
      //   只认「有计数条目」才算已用；否则如实报 不适用/未计数（缺[未]），子代理仍报真实数。
      const 有计 = !!(id && q.计数 && typeof q.计数.has === 'function' && q.计数.has(id))
      if (!有计) {
        return {
          ok: true, 已用: null, 上限, 剩: null,
          不适用: true, 未计数: true, 缺型: '未',
          口径: id
            ? '本会话不在子代理配额计数里（根会话/非后代：guard 直接 return，不自增）→ 已用/剩 不适用，不是 0；上限 ' + 上限 + ' 是子代理工具调用上限'
            : '拿不到 exec.agent.id → 未计数，不是 0',
        }
      }
      const used = (q.计数 && typeof q.计数.get === 'function') ? (q.计数.get(id) || 0) : null
      const 剩 = (used != null && 上限 != null) ? Math.max(0, 上限 - used) : null
      return { ok: true, 已用: used, 上限, 剩, ...(剩 != null && 剩 <= 5 ? { 提醒: '配额快完——现在收尾：发 完-E + 回滚路径' } : {}) }
    },
  })

  // 2026-12-20 工位7·lead16：sf_take/sf_squad 署名不再写死——明给 > 本会话作者表 > 当前作者 > 会话 actor。
  function 取调用者署名(dir, exec, 明给) {
    const 给 = String(明给 == null ? '' : 明给).trim()
    if (给) return 给
    try {
      const sid = String((exec && exec.agent && exec.agent.id) || '').trim()
      if (sid) {
        const t = 作者表(dir)
        if (t[sid] && t[sid].名) return String(t[sid].名).trim()
      }
    } catch (error) { /* 表读不到走后面 */ }
    try {
      const ca = JSON.parse(readFileSync(join(dir, WIRE_AUTHOR_FILE), 'utf8')) || {}
      const 名 = String(ca.名 || '').trim()
      if (名) return 名
    } catch (error) { /* 无当前作者 */ }
    const 兜底 = String(actorOf(exec, dir) || '').trim()
    return 兜底 === 'ai' ? '' : 兜底
  }

  const disposeTake = ctx.tools.register({
    name: 'sf_take',
    description: '领+包一次：sf_take{单} = 领-E<号>（单也认唯一片段）+ sf_pack（原文+progs≤8+候选判据≤30）→ 1 次调用顶 2 次；包失败自动放回领-。',
    parameters: { type: 'object', properties: { 单: { type: 'string' }, 写域: { type: 'string' }, 租期秒: { type: 'number' }, dir: { type: 'string' }, 助手: { type: 'string', description: '署名 工位N·你的名字；不给＝本会话作者表→当前作者→会话 actor' } }, required: ['单'], additionalProperties: false },
    output: { schema: { type: 'object' }, render(a, v) { return [{ type: 'text', text: JSON.stringify(v) }] } },
    async execute(args, exec) {
      const a = args || {}
      const 号 = String(a.单 || '').trim()
      if (!号) return { ok: false, error: '单 形如 E123456，或意见里的唯一片段' }
      const wc = ctx.tools.get('wire_complain')
      const pk = ctx.tools.get('sf_pack')
      if (!wc || typeof wc.execute !== 'function') return { ok: false, error: 'wire_complain 不在工具表' }
      if (!pk || typeof pk.execute !== 'function') return { ok: false, error: 'sf_pack 不在工具表（subfeature install pack）' }
      const dir = String(a.dir || '').trim() || wireWorldDir(ctx) || ''
      if (!dir) return { ok: false, error: '没有世界目录（传 dir）' }
      const 署名 = 取调用者署名(dir, exec, a.助手)
      if (!署名) return { ok: false, error: '缺署名：传 助手:"工位N·你的名字"（或先 wire_register 记会话作者）' }
      const 领参 = { 功能: 'plugin-audit', 助手: 署名, 意见: '领-' + 号, dir }
      if (a.写域) 领参.写域 = a.写域
      if (a.租期秒) 领参.租期秒 = a.租期秒
      // 【2026-12-20 工位7·lead16】内层 wc/tg/pk.execute 直调绕过 tools 守卫 → 逐条补过 过闸内层（配额照计）。
      //   sf_take 自己构造的 wire_complain(领/放) 与 wire_tag(回卷摘签) 是合法写 → 用 许写 放行，其余只读规则照走。
      const 内层闸 = (名, 参) => (typeof 过闸内层 === 'function'
        ? 过闸内层({ ...exec, name: 名, arguments: 参, args: 参 }, { 许写: ['wire_complain', 'wire_tag'] })
        : undefined)
      let 领
      const 领拒 = 内层闸('wire_complain', 领参)
      if (领拒) return { ok: false, 步: '领', error: String(领拒).slice(0, 200) }
      try { 领 = await wc.execute(领参, exec) } catch (e) { return { ok: false, 步: '领', error: String((e && e.message) || e) } }
      if (!领 || 领.ok === false) return { ok: false, 步: '领', 领 }
      // 片段领到后 wire_complain 回真实短号 E123456：拿它去 sf_pack，片段不再卡在 pack 的 6 位判据上。
      const 包号 = String(领.编号 || '').trim() || 号
      // 回卷：包失败就把刚领的 领-E 摘掉（优先用 wire_complain 的 放-E，失败再用 wire_tag 还原）。
      const 回卷 = async () => {
        const 短 = String(领.编号 || 规整编号(String(领.领到 || 号).replace(/^(待|领)[-－]\s*/, '').split(/[:：]/)[0] || '')).trim()
        let 放 = null
        if (/^E\d{6}$/.test(短)) {
          const 放参 = { 功能: String(领.实体 || 领.榜单 || 'plugin-audit'), 助手: 署名, 意见: '放-' + 短, dir }
          const 放拒 = 内层闸('wire_complain', 放参)
          if (放拒) 放 = { ok: false, error: String(放拒).slice(0, 200) }
          else { try { 放 = await wc.execute(放参, exec) } catch (e) { 放 = { ok: false, error: String((e && e.message) || e) } } }
        }
        let 成 = !!(放 && 放.ok !== false && Number(放.放出) > 0)
        let 摘 = null
        if (!成 && 领.实体 && 领.标签) {
          const tg = ctx.tools.get('wire_tag')
          if (tg && typeof tg.execute === 'function') {
            const 摘参 = { id: String(领.实体), 删: [String(领.标签)], dir }
            const 摘拒 = 内层闸('wire_tag', 摘参)
            if (摘拒) 摘 = { ok: false, error: String(摘拒).slice(0, 200) }
            else { try { 摘 = await tg.execute(摘参, exec) } catch (e) { 摘 = { ok: false, error: String((e && e.message) || e) } } }
            成 = !!(摘 && 摘.ok !== false && 摘.未变 !== true)
          }
        }
        if (!成 && 领.榜单 && 领.租约 && 领.领到) {
          const tg = ctx.tools.get('wire_tag')
          if (tg && typeof tg.execute === 'function') {
            const 摘参 = { id: String(领.榜单), 删: [String(领.租约)], 加: [String(领.领到)], dir }
            const 摘拒 = 内层闸('wire_tag', 摘参)
            if (摘拒) 摘 = { ok: false, error: String(摘拒).slice(0, 200) }
            else { try { 摘 = await tg.execute(摘参, exec) } catch (e) { 摘 = { ok: false, error: String((e && e.message) || e) } } }
            成 = !!(摘 && 摘.ok !== false)
          }
        }
        return { 成, 放, 摘, 短 }
      }
      const 卷回包 = async (包回) => {
        const r = await 回卷()
        return {
          ok: false, 步: '包', 包: 包回, error: (包回 && 包回.error) || 'sf_pack 失败',
          领: { 编号: String(领.编号 || 号), 实体: String(领.实体 || 领.榜单 || '') }, 已回卷: r.成,
          ...(r.成 ? { 回卷: '已放回：领-' + r.短 + ' 已摘，可重领' } : { 回卷失败: '领-' + r.短 + ' 仍占着；可再 wire_complain {意见:"放-' + r.短 + '"} 或等租约到期', 回卷回执: r.放 || r.摘 }),
        }
      }
      const 包参 = { 单: 包号, dir }
      const 包拒 = 内层闸('sf_pack', 包参)
      if (包拒) return await 卷回包({ ok: false, error: String(包拒).slice(0, 200) })
      let 包
      try { 包 = await pk.execute(包参, exec) } catch (e) { return await 卷回包({ ok: false, error: String((e && e.message) || e) }) }
      if (!包 || 包.ok === false) return await 卷回包(包)
      return { ...包, 领: true, 助手: 署名, 提示: '交活：完-E<号>:<≤80字带数>；提文件必须带回滚路径' }
    },
  })

  const disposeSquad = ctx.tools.register({
    name: 'sf_squad',
    description: '分身池：单:["E…",…] 一条命令给每个单起一个分身（≤8）。每单：领→做→完，只回3个数。回 起/数/逐条。',
    parameters: { type: 'object', properties: { 单: { type: 'array', items: { type: 'string' } }, 上限: { type: 'number' }, 助手: { type: 'string', description: '分身署名 工位N·你的名字；不给＝本会话作者表→当前作者→会话 actor' }, dir: { type: 'string', description: '世界目录；会写进分身 prompt' } }, required: ['单'], additionalProperties: false },
    output: { schema: { type: 'object' }, render(a, v) { return [{ type: 'text', text: JSON.stringify(v) }] } },
    async execute(args, exec) {
      const t = ctx.tools.get('subagent')
      if (!t || typeof t.execute !== 'function') return { ok: false, error: 'subagent 工具不在表里' }
      const 单 = Array.isArray(args && args.单) ? args.单.map(String).filter(Boolean) : []
      const 上 = Math.max(1, Math.min(8, Number(args && args.上限) || 8))
      const dir = String((args && args.dir) || '').trim() || wireWorldDir(ctx) || ''
      const 署名 = 取调用者署名(dir, exec, args && args.助手)
      if (!署名) return { ok: false, error: '缺署名：传 助手:"工位N·你的名字"（或先 wire_register 记会话作者）' }
      const 起 = []
      for (const 号 of 单.slice(0, 上)) {
        const 名 = ('w7' + 号.replace(/[^0-9a-z]/gi, '').toLowerCase()).slice(0, 30)
        const 位参 = (dir ? ', dir:"' + dir.replace(/"/g, "'") + '"' : '') + ', 助手:"' + 署名.replace(/"/g, "'") + '"'
        const prompt = '你是 ' + 署名 + ' 的分身（单 ' + 号 + '）。只做这一单：0) 问世界（随时用）：wire_ask{问:"…"}（一句话→top3短卡）/ wire{op:"query"|"source"|"find"} 查实体 / sf_roster · sf_inbox · sf_progress · sf_prove · sf_blindspot · sf_health；规则口径 wire_source{实体:"工具箱·派活"}。1) wire_complain {功能:"plugin-audit"' + 位参 + ', 意见:"领-' + 号 + '"} 挂账；2) 读该 意· 原文并做完；3) wire_complain {功能:"plugin-audit"' + 位参 + ', 意见:"完-' + 号 + ':<结论≤80字，带数或址>"}。别碰别的单、别向用户发消息。最终只回 3 个数（做了啥/改了啥/成没成）。'
        // 【2026-12-20 工位7·lead16】内层 subagent 直调绕过 tools 守卫 → 逐条补过 过闸内层（配额照计）。
        const 起参 = { description: 'OS优化单 ' + 号, name: 名, prompt }
        const 起拒 = typeof 过闸内层 === 'function' ? 过闸内层({ ...exec, name: 'subagent', arguments: 起参, args: 起参 }) : undefined
        if (起拒) { 起.push({ 单: 号, ok: false, 错: String(起拒).slice(0, 120) }); continue }
        try {
          const r = await t.execute(起参, exec)
          const ok = !(r && r.ok === false)
          起.push({ 单: 号, ok, 名, ...(ok ? {} : { 错: JSON.stringify(r).slice(0, 120) }) })
        } catch (error) { 起.push({ 单: 号, ok: false, 错: String((error && error.message) || error).slice(0, 120) }) }
      }
      return { ok: true, 起: 起.filter((x) => x.ok).length, 数: 起.length, 逐条: 起 }
    },
  })

  // 【2026-12-14 lead8·用户判据：子代理汇报收口】聊天约束不住字数、世界里的窗口能：写入即拒超长，存 报·<秒>·<一句话> 于工位实体，每位最多 5 条。
  const disposeReportWin = ctx.tools.register({
    name: 'sf_window',
    description: '子代理汇报窗口（有字数上限，写超即拒）：写＝一句话结论（≤80字，带数或址）｜读＝只回最近几条｜清＝删掉该工位的 报· 标签。父级读窗就不用读长聊天。',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: '世界目录，默认工作区' },
        工位: { type: 'string', description: '往哪个位子的窗写/读（7 / 工位2 / 子榜·工位2 都认）' },
        内容: { type: 'string', description: '写：一句话结论，≤80 字，带数或址' },
        读: { type: 'boolean', description: 'true = 只读最近几条' },
        条数: { type: 'number', description: '读最近几条，默认 3，上限 10' },
        清: { type: 'boolean', description: 'true = 清掉该工位所有 报· 标签' },
      },
      additionalProperties: false,
    },
    output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
    async execute(args) {
      const a = args || {}
      let dir = String(a.dir || '').trim() || wireWorldDir(ctx)
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }
      const gate = assertWritable(dir, 'sf_报窗', a)
      if (gate) return gate
      const mods = { world: await import(wireModuleUrl('world.mjs')) }
      const world = placeWorldFor(dir, mods)
      const 要 = String(a['工位'] || '').trim()
      const 目标 = world.list().find((e) => {
        const id = String(e.id)
        return id === 要 || id === '子榜·' + 要 || id === '子榜·工位' + 要
      })
      if (!目标) {
        // 【2026-12-21 工位7·lead16】不传/传错工位不能只回空名「找不到这个工位实体：」——要指路：怎么传 + 现役候选。
        const 候选 = world.list()
          .filter((e) => e && !e.removed && (e.tags || []).map(String).includes('子榜') && !(e.tags || []).map(String).some((t) => /^(状态[:：]\s*)?已退役|^退役(?:$|[:：])/.test(t)))
          .map((e) => String(e.id).replace(/^子榜·/, ''))
        const 传法 = '工位 传 7 / 工位7 / 子榜·工位7 都认（解释器位传 解释器0 等）'
        return {
          ok: false, dir,
          error: (要 ? '找不到这个工位实体：' + 要 : '没传 工位') + '。' + 传法 + '；现役工位：' + (候选.join('、') || '（无）'),
          怎么传: 传法, 候选: 候选.slice(0, 30),
        }
      }
      const ts = (目标.tags || []).map(String)
      const 报 = ts.filter((t) => /^报[·:：]/.test(t))
      const 拆 = (t) => {
        let m = /^报[·:：]\s*(E\d{6})[·:：]\s*(\d{6,})[·:：]\s*([\s\S]*)$/.exec(t)   // 新：带单号（交活自动写的 报·E<号>·<秒>·<结论>）
        if (m) return { 号: m[1], 秒: Number(m[2]), 内容: String(m[3] || '') }
        m = /^报[·:：]\s*(\d{6,})?[·:：]?\s*([\s\S]*)$/.exec(t)                      // 旧：只有秒
        return { 秒: m && m[1] ? Number(m[1]) : 0, 内容: m ? String(m[2] || '') : String(t) }
      }
      if (a['清']) {
        const r = world.update(String(目标.id), { tags: ts.filter((t) => !/^报[·:：]/.test(t)) })
        return { ok: r && r.success === true, 工位: String(目标.id), 清了: 报.length }
      }
      const 拒账 = String(dir) + '/_报窗拒收.jsonl'
      const 读拒数 = () => {
        try { return readFileSync(拒账, 'utf8').split(/\r?\n/).filter(Boolean).length } catch (error) { return 0 }
      }
      if (a['读']) {
        const n = Math.max(1, Math.min(10, Math.trunc(Number(a['条数'])) || 3))
        return { ok: true, 工位: String(目标.id), 共: 报.length, 窗空: 报.length === 0, 最近: 报.slice(-n).map(拆), 报窗拒数: 读拒数(), 报窗拒数口径: '累计行数（含历史）·按字符计（一个汉字算 1）·上限 80' }
      }
      // 半角 , 与 | 是 canonical 分隔符，写进 tag 会被 world 以 bad_tag 拒（报错还说得像字数问题）。
      //   和 wire_complain 一样 1:1 换全角，码点不变。
      const 体 = String(a['内容'] || '').trim().replace(/[,|]/g, (c) => (c === ',' ? '，' : '│'))
      if (!体) return { ok: false, error: '写要带 内容' }
      const 长 = [...体].length
      if (长 > 80) {
        // 不落 _交活拒收.jsonl（那是交活闸的账，闸记.wu 按五类做和式不变量），
        //   但**必须**另立一本：否则拒收率不可知（2026-12-14 评审指出）。
        try {
          appendFileSync(拒账, JSON.stringify({ ts: new Date().toISOString(), 工位: String(目标.id), 长 }) + '\n', 'utf8')
        } catch (error) { /* 记账失败不挡拒收 */ }
        return { ok: false, error: '报窗最多 80 字（收到 ' + 长 + ' 字）——这里只放结论，细节留在你自己的活里', 怎么办: '改成「<做了什么> <数或址>」一句' }
      }
      // 【并发】原来是无条件全量写 tags：两位子代理同工位同时写，后写覆盖先写且仍回 ok:true（评审第 5 条）。
      //   改成 CAS（expectVersion）＋冲突重读重试一次：冲突就说冲突，不静默吞一条结论。
      let r = null
      for (let 试 = 0; 试 < 2; 试++) {
        const 当前 = world.get(String(目标.id))
        if (!当前 || 当前.removed) return { ok: false, dir, error: '工位实体不见了' }
        const 当前tags = (当前.tags || []).map(String)
        const 当前报 = 当前tags.filter((t) => /^报[·:：]/.test(t))
        const 保 = 当前报.slice(-(10 - 1))
        r = world.update(String(当前.id), { tags: [...当前tags.filter((t) => !/^报[·:：]/.test(t)), ...保, '报·' + Math.floor(Date.now() / 1000) + '·' + 体] }, { expectVersion: 当前.version })
        if (r && r.success === true) return { ok: true, 工位: String(当前.id), 写入: 体, 长, 窗内条数: 保.length + 1 }
        if (r && r.error_code !== 'conflict') break
      }
      return { ok: false, dir, error: '写窗冲突（有人同时在写这个位），重试一次仍失败——再写一次即可，别当成已写', 详情: r }
    },
  })
  // 【2026-12-14 自证闭环·「程序一改就自动证明、失败自动开单」】原来改完 progs/*.wu 靠人记着去重证，
  //   忘了就变成「证明机在，下一秒就没人用」。本工具只做三件事：记账＋清单＋开单。
  //   扫 mtime → 跟 _自证记录.json 比 → 回待跑清单（跑证明仍归 sf_证明，这里不执行任何 .wu）。
  //   只读世界：不给 开单:true 就一个字节不写世界；记录落在 <dir>/_自证记录.json。
  //   回执只回数与程序名，**不回文件内容**（字节数不许随程序体量涨）。
  const disposeSelfProve = ctx.tools.register({
    name: 'sf_selfproof',
    description: '自证闭环（只读）：扫 progs/*.wu mtime vs _自证记录.json，回「改了没重证」清单。落账:true 记账；开单:true 挂 意·。',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: '世界目录（progs 在其下），默认工作区' },
        落账: { type: 'boolean', description: 'true = 把这次变更清单写进 <dir>/_自证记录.json（记 mtime，结果留 待跑）；默认 false 只看' },
        开单: { type: 'boolean', description: 'true = 把「改了没证」的程序挂成 意· 到 plugin-audit（world.update 追加 tags），文案 证明:程序 <名> 改了没重证' },
      },
      additionalProperties: false,
    },
    output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
    async execute(args, exec) {
      const a = args || {}
      const dir = String(a.dir || '').trim() || wireWorldDir(ctx)
      if (!dir) return { ok: false, error: '没有世界目录（传 dir）' }
      const 落账 = a['落账'] === true
      const 开单 = a['开单'] === true
      // 写侧（落账/开单）才过身份闸：只读世界连记录文件也不该多长一个。
      if (落账 || 开单) {
        const gate = assertWritable(dir, 'sf_自证', a)
        if (gate) return gate
      }
      const 记录路 = join(String(dir), '_自证记录.json')
      const 旧记录 = (() => {
        try {
          const j = JSON.parse(readFileSync(记录路, 'utf8'))
          return j && typeof j === 'object' && !Array.isArray(j) ? j : {}
        } catch (error) { return {} }
      })()
      let 文件们 = []
      try { 文件们 = readdirSync(join(String(dir), 'progs')).filter((f) => /\.wu$/i.test(f)) } catch (error) { 文件们 = [] }
      // 变更＝记录里没有（新增）或 mtime 比记录里新。口径只有一个：mtime，不猜内容。
      const 变更 = []
      for (const f of 文件们) {
        let ms = 0
        try { ms = statSync(join(String(dir), 'progs', f)).mtimeMs } catch (error) { continue }
        const 名 = f.replace(/\.wu$/i, '')
        const 旧 = 旧记录[名]
        const 旧ms = 旧 && Number(旧.mtimeMs) ? Number(旧.mtimeMs) : 0
        if (旧ms && ms <= 旧ms) continue
        变更.push({ 程序: 名, 文件: f, ms, 改后: Math.round(ms), 上次结果: 旧 ? String(旧.结果 || '') : '未记录' })
      }
      // 落账：只写 mtime 与 h（FNV-1a，与 features/prove.mjs 同一算法）；已记的 上次跑/结果 不动。
      let 落账数 = 0
      if (落账 && 变更.length) {
        const 新记录 = { ...旧记录 }
        for (const x of 变更) {
          let h = ''
          try {
            const 文 = readFileSync(join(String(dir), 'progs', x.文件), 'utf8')
            let 累 = 0x811c9dc5
            for (const ch of 文) { 累 ^= ch.codePointAt(0); 累 = Math.imul(累, 0x01000193) >>> 0 }
            h = 累.toString(16).padStart(8, '0')
          } catch (error) { h = '' }
          const 旧 = 旧记录[x.程序]
          新记录[x.程序] = { mtimeMs: x.ms, h, 上次跑: (旧 && 旧.上次跑) || null, 结果: '待跑' }
        }
        try { writeFileSync(记录路, JSON.stringify(新记录, null, 2) + '\n', 'utf8'); 落账数 = 变更.length } catch (error) { 落账数 = 0 }
      }
      // 开单：挂到 plugin-audit 上（不另建实体，走 world.update 追加 tags）；同一条正文不重复挂。
      let 已开单 = 0
      let 开单错 = null
      if (开单 && 变更.length) {
        try {
          const mods = { world: await import(wireModuleUrl('world.mjs')) }
          const world = placeWorldFor(dir, mods)
          try { if (typeof world.setActor === 'function') world.setActor(actorOf(exec, dir)) } catch (error) { void error }
          const 目标 = resolveWireEntity(world, 'plugin-audit')
          if (!目标 || 目标.removed) 开单错 = 'plugin-audit 实体找不到，没开单'
          else {
            const 旧tags = (目标.tags || []).map(String)
            const 要加 = []
            for (const x of 变更) {
              // · 会打乱 意·<名>·<类>·<正文> 的分段；半角 , | 会被 world 以 bad_tag 拒 —— 统一换掉。
              const 名 = String(x.程序).replace(/[·,|]/g, '_').slice(0, 40)
              const 体 = ('证明:程序 ' + 名 + ' 改了没重证').slice(0, 60)
              const 标 = '意·自证·缺·' + 体
              if (旧tags.includes(标) || 要加.includes(标)) continue
              要加.push(标)
            }
            if (要加.length) {
              const r = world.update(String(目标.id), { tags: [...旧tags, ...要加] })
              if (r && r.success === true) {
                已开单 = 要加.length
                persistWireWorld(dir, world, null, a)
              } else 开单错 = '世界拒了写：' + String((r && (r.error_code || r.message)) || 'unknown')
            }
          }
        } catch (error) {
          开单错 = '开单失败: ' + ((error && error.message) || error)
        }
      }
      return {
        ok: true, dir, 扫描: 文件们.length, 变更: 变更.length, 已开单,
        清单: 变更.slice(0, 10).map((x) => ({ 程序: x.程序, 改后: x.改后, 上次结果: x.上次结果 })),
        ...(变更.length > 10 ? { 清单省: 变更.length - 10 } : {}),
        ...(落账 ? { 落账数 } : {}),
        ...(开单错 ? { 开单错 } : {}),
      }
    },
  })
  const disposeWireComplain = ctx.tools.register({
    name: 'wire_complain',
    description: 'File a complaint about one entity: stored as a tag 意·<助手短名>·<类别>·<≤60字> on the t…',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: '世界存档目录，默认工作区' },
        功能: { type: 'string', description: '被吐槽的实体 id 或标签原文' },
        助手: { type: 'string', description: '提意见的助手实体 id 或标签原文' },
        意见: { type: 'string', description: '≤90 字：哪里 / 什么情况下 / 期望什么（解释器类要带命令名）' },
  // 2026-12-12（rookie 实测）：类别三义——投诉/领取/交活；内容触发（领-、完-X:）与类别同分支，别按旧描述填"其他"。
        类别: { type: 'string', description: '内容对就行。以「领-<编号或片段>」开头＝认领；「完-<编号>:<结论≤80字>」＝交活。投诉写 缺/坏/难用/其他（≤90字）。老的 待- 编号已废。' },
      租期秒: { type: 'number', description: '仅领取用：租约秒数，默认 7200（2 小时），上限 7 天' },
       // 【2026-12-13 第6任·吸收 Agent Teams 的原理】不搬它的板，只把它管协同的两件事变成世界的闸：
       //   写域（谁在写哪些文件）与依赖（这张单要等谁先交活）。两条都挂在领-E 租约上，账仍是同一本。
       写域: { type: 'string', description: '仅领取用：这次要写的文件/目录前缀，逗号分隔（如 "index.js,wire/"）。与别人在办租约的写域重叠就拒' },
       依赖: { type: 'string', description: '仅领取用：必须先交活的编号，逗号分隔（如 "E134241"）。有任何一个没 完- 就拒' },
      },
      required: ['功能', '助手', '意见'],
    },
    output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
    async execute(args, exec) {
      const a = args || {}
      let dir = String(a.dir || '').trim()
      if (!dir) dir = wireWorldDir(ctx)
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }
      // 【身份闸】写入口第一行：只读世界硬拒（无参数可绕）；高危动词要 确认:true。
      const identityGate = assertWritable(dir, 'wire_complain', a)
      if (identityGate) return identityGate
      let mods = null
      try {
        mods = {
          world: await import(wireModuleUrl('world.mjs')),
          checkers: await import(wireModuleUrl('checkers.mjs')),
          extract: await import(wireModuleUrl('extract.mjs')),
        }
      } catch (error) {
        return { ok: false, error: 'wire modules failed to load: ' + ((error && error.message) || error) }
      }
      const world = placeWorldFor(dir, mods)
      try { if (typeof world.setActor === 'function') world.setActor(actorOf(exec, dir)) } catch (error) { void error }
      if (world.all().length === 0) return { ok: false, error: '这个世界还是空的：先 wire_place', dir }
      const 目标 = resolveWireEntity(world, a['功能'])
      let 助手 = resolveWireEntity(world, a['助手'])
      let 自动注册 = false
      if (!助手) { 助手 = ensureWireAuthor(world, a['助手']); 自动注册 = !!助手 }
      if (!目标) return { ok: false, dir, error: '功能 找不到（既不是 id，也不是任何实体的标签）' }
      if (!助手) return { ok: false, dir, error: '助手 找不到；先用 wire_register {名:"<你的名字>"} 注册一个作者实体' }
      const 类别 = ['缺', '坏', '难用', '其他'].includes(String(a['类别'] || '')) ? String(a['类别']) : '缺'
      // 半角 , 与 | 是 canonical 的分隔符，拼进 tag 会把一条意见拆成两条 / 吞掉后半；
      // 2026-12-11 实测只有这两个字会被 world.mjs:514 拒（`:` `[` `]` 都能原样往返）。
      // 所以这里 1:1 换成全角（码点数不变），不再拒；40 字按换后的码点算。
      const 意见 = String(a['意见'] || '').trim().replace(/[,|]/g, (c) => (c === ',' ? '，' : '│'))
      if (!意见) return { ok: false, dir, error: '意见 不能为空' }
      // 2026-12-12（领取按钮）：领取＝删 待-/领- 标签并原样回内容；内容也能触发（领- 开头＝领取，完-X: 开头＝交活）；找不到如实报，不造假任务。
      if (String(a['类别'] || '').trim() === '领取' || /^领[-－]/.test(意见)) {
        const 目标e = world.get(String(a['功能'] || '').trim())
        if (!目标e || 目标e.removed) return { ok: false, dir, error: '功能 找不到（领取要指向一个榜单实体）' }
        const 键 = 规整编号(意见.replace(/^(领|待|取)[-－]?/, ''))
        const now = Date.now()
        // 2026-12-12 序5：进来先收租约（唯一"一定有人来"的时刻，一次 map 很便宜，不加定时器）。
        let 回收数 = 0
        let 补榜数 = 0
        {
          // (a) 过期租约回榜：领-<编号>:<截止>:… → 待-<编号>:…（AT1：整段交给 扫过期租约，三处同源）
          const 回收 = 扫过期租约(world, now)
          回收数 += 回收.改
          for (const x of 回收.明细) {
            try {
              appendFileSync(String(dir) + '/_工作史.jsonl', JSON.stringify({
                ts: new Date().toISOString(), 动作: '回收', 编号: x.编号,
                助手: String((助手 && (作者署名 ? 作者署名(助手) : 助手.id)) || ''),
                工位: x.工位, 从: x.从, 世界版本: world.worldVersion(),
              }) + '\n', 'utf8')
            } catch (error) { /* 史写失败不挡回收 */ }
          }
          // 【2026-12-13 第6任·用户裁定】待办机制取消：队列只剩意见箱，领-E 就是"在做"。
          //   这段「任务实体反向补榜」是老机制的发动机——留着它，删掉的 待- 会自己长回来（A6 实测两次）。
          //   任务-* 实体保留作历史账，但不再派生 待-；要挂活就写意见。
          const 补榜开关 = false
          for (const e of world.all()) {
            if (!补榜开关) break
            if (!e || e.removed) continue
            const ts = (e.tags || []).map(String)
            // (b) 2026-12-12 序6：榜的反向派生——任务实体 自用:1 且榜上同编号无 待-/领-/完- ⟹ 补一条 待-；已有人做的不补。
            const id = String(e.id)
            if (!/^任务[-－]/.test(id)) continue
            if (!ts.some((t) => /^自用[:：]\s*1$/.test(t))) continue
            const 编号 = 规整编号(id.replace(/^任务[-－]\s*/, ''))
            if (!编号) continue
            const 板 = (() => {
              const t榜 = ts.find((t) => /^榜单[:：]/.test(t))
              if (t榜) return world.get(t榜.replace(/^榜单[:：]\s*/, '').trim())
              const t位 = ts.find((t) => /^工位[:：]/.test(t))
              if (t位) return world.get('子榜·工位' + t位.replace(/^工位[:：]\s*/, '').trim())
              return null
            })()
            if (!板 || 板.removed) continue
            const 板ts = (板.tags || []).map(String)
            const 已有 = 板ts.some((t) => /^(待|领|完)[-－]/.test(t) && 规整编号(String(t).slice(2).split(/[:：]/)[0]) === 编号)
            if (已有) continue
            const 归 = ((ts.find((t) => /^归属[:：]/.test(t)) || '').replace(/^归属[:：]\s*/, '') || '未标')
            const 标 = ((ts.find((t) => /^目标[:：]/.test(t)) || '').replace(/^目标[:：]\s*/, '') || ('任务实体 ' + id))
            const rr2 = world.update(String(板.id), { tags: 板ts.concat(['待-' + 编号 + ':' + 归 + ':' + 标]) })
            if (rr2 && rr2.success === true) 补榜数 += 1
          }
        }
        // 2026-12-12 实测：扫出的改动必须当场落盘（persist 只在领取/交活成功时调，领取失败改动只活在内存）。
        if (回收数 || 补榜数) persistWireWorld(dir, world, mods.checkers && mods.checkers.runAll, a)
        const 旧 = ((目标e.tags || []).map(String))
        // 待- 永远可领；领- 只有在**没有租约形状**（老标签）或租约已过期时才可领。
        //   过期的那条上面已经收回成 待- 了，所以这里只剩「老的 领-」和「别人还在时限内的 领-」两种。
        // 【2026-12-13 第6任·BF1 二半】只认同号的 待-/领-：
        //   原来用「t.includes(键)」，而片段（中文）也是非空键，于是 plugin-audit 上任意一条
        //   领-E… 都会把第二条意见挡成「这张单已被领走」。改成拿标签的编号段比编号段。
        const 候选 = 键 ? 旧.filter((t) => {
          if (!/^(待|领)[-－]/.test(String(t))) return false
          const 号 = 规整编号(String(t).slice(2).split(/[:：]/)[0] || '')
          return 号 === 键
        }) : []
        const 待选 = 候选.find((t) => /^待[-－]/.test(t))
        const 领选 = 候选.find((t) => /^领[-－]/.test(t))
        const 命中 = 待选 || 领选
        // 【undefined 不是可序列化值】2026-12-12 第5任：这里原来写 `回收: 回收数 || undefined`，0 时整条回执
        //   变成 "value is not lossless JSON"——工具调用直接报错，比返回 0 更糟。改成"有才带这个键"。
        if (!命中) {
          // 【BB1】意见也能领：榜上没有这张单时，全世界扫 意· 标签，用「领-」后面那段当匹配串（编号或片段）。
          //   唯一命中才动（删 意·，同实体加 领-E<6位>:<截止>:<助手>:<意见前40字>）；多命中拒并列候选；零命中走下面老路（一个字不改）。
          const 串 = (() => {
            const m = /^领[-－]\s*([\s\S]*)$/.exec(意见)
            return m ? String(m[1]).trim() : ''
          })()
          if (串) {
            const 意见们 = []
            for (const e of world.all()) {
              if (!e || e.removed) continue
              for (const t of (e.tags || []).map(String)) {
                if (!t.startsWith('意·')) continue
                const cm = /^意·[^·]*·[^·]*·([\s\S]*)$/.exec(t)
                const 正文 = cm ? String(cm[1]) : t
                // 【2026-12-13 lead7·未挂榜派活类错】create 回执给的 E<号> 是「整条意·标签的短号」，
                //   正文里根本没有这串，所以原来 领-E<号> 一条也匹配不到 → 走「未挂榜派活」分支另造一条意·，
                //   派活方看着像领到了、箱里却多一条错单。现在 E<号> 直接按短号匹配，create 与 领 终于同源。
                const 是号 = /^E\d{6}$/.test(规整编号(串))
                if (正文.includes(串) || t.includes(串) || 规整编号(正文) === 规整编号(串)
                  || (是号 && 意见短号(t) === 规整编号(串))) 意见们.push({ 实体: e, 标签: t, 正文 })
              }
            }
            const 谁 = String((助手 && (作者署名 ? 作者署名(助手) : 助手.id)) || '')
            // ① BC1：上限改「全队合计 ≤5 件在办」——数全世界所有 领-E… 里未过期的条数；非意见类 领-<编号> 不计入。
            let 在办 = 0
            for (const e of world.all()) {
              if (!e || e.removed) continue
              for (const t of (e.tags || []).map(String)) {
                const m = /^领[-－]\s*E\d{6}[:：]\s*(\d{6,})/.exec(t)
                if (m && Number(m[1]) * 1000 > now) 在办 += 1
              }
            }
            // 【2026-12-13 7号报的口子】领只数命中几条 意·，不查同号已有 领-E：
            //   意· 在领期间不删，所以同一片段能被两个人各领一条租约。先剔掉在办的并报出持有者。
            const 原首 = 意见们.length === 1 ? 意见们[0] : null
            const 活租主 = new Map()
            for (const e of world.all()) {
              if (!e || e.removed) continue
              for (const t of (e.tags || []).map(String)) {
                const m = /^领[-－]\s*(E\d{6})[:：]\s*(\d{6,})[:：]([^:：]*)/.exec(t)
                if (m && Number(m[2]) * 1000 > now) 活租主.set(m[1], String(m[3] || '').trim() || '?')
              }
            }
            for (let i = 意见们.length - 1; i >= 0; i--) {
              if (活租主.has(意见短号(意见们[i].标签))) 意见们.splice(i, 1)
            }
            if (原首 && 意见们.length === 0) {
              const 已号 = 意见短号(原首.标签)
              return {
                ok: false, dir, 编号: 已号,
                error: '这条已被 ' + (活租主.get(已号) || '别人') + ' 领走（' + 已号 + ' 租约还活着），等交活或过期再领',
                持有者: 活租主.get(已号) || null,
              }
            }
            if (意见们.length > 1) {
              return {
                ok: false, dir,
                error: '「' + 串 + '」命中 ' + 意见们.length + ' 条意见，只认唯一命中；换个更具体的片段',
                候选: 意见们.slice(0, 10).map((x) => ({ 实体: String(x.实体.id), 意见前20: String(x.正文).slice(0, 20) })),
              }
            }
            if (意见们.length === 1) {
              // 【2026-12-14 lead8·用户判据】筐是「看」不是「存」：一条活只存于它那条 意· 所在实体，领- 写到别处配不上「同实体同编号」、交活只回「无来源」⟹ 直接拒并带回正确 功能。
              const 中0 = 意见们[0]
              if (String(中0.实体.id) !== String(目标e.id)) {
                const 正号 = 意见短号(中0.标签)
                try {
                  appendFileSync(String(dir) + '/_交活拒收.jsonl', JSON.stringify({
                    ts: new Date().toISOString(), 编号: 正号, 助手: String(a['助手'] || ''), 因: '领错实体',
                    收到: String(目标e.id) + ' 应为 ' + String(中0.实体.id),
                  }) + '\n', 'utf8')
                } catch (error) { /* 记账失败不挡拒收 */ }
                return {
                  ok: false, dir, 编号: 正号,
                  error: '领单要写在意·所在实体上：这条挂在 ' + String(中0.实体.id) + '，你传的是 ' + String(目标e.id) + '（工位只是视图，不存单据）',
                  正确功能: String(中0.实体.id),
                  领取: 'wire_complain {功能:"' + String(中0.实体.id) + '", 助手:"<工位N·名>", 意见:"领-' + 正号 + '"}',
                }
              }
              // 【2026-12-15 lead9·用户裁定：在办按区各数各的】
              //   原来全队一个上限 5：解释器那边占满 4 个，世界侧就连 1 单都领不进去。
              //   现在分两区各算各的：解释器侧 ≤3，世界侧 ≤6。
              //   判区看领单人的署名（`工位N·名` 归世界侧；`解释器N·名` / 含 `解释器` 归解释器侧），
              //   认不出的一律按世界侧算（默认不收紧）。
              {
                const 谁0 = String((助手 && (作者署名 ? 作者署名(助手) : 助手.id)) || '')
                const 是解释器 = /解释器/i.test(谁0)
                const 分区 = 是解释器 ? '解释器侧' : '世界侧'
                const 本区上限 = 是解释器 ? 3 : 6
                let 本区在办 = 0
                for (const e of world.all()) {
                  if (!e || e.removed) continue
                  for (const t of (e.tags || []).map(String)) {
                    const m = /^领[-－]\s*(E\d{6})[:：]\s*(\d{6,})[:：]([^:：]*)/.exec(t)
                    if (!m || !(Number(m[2]) * 1000 > now)) continue
                    const 谁t = String(m[3] || '').trim()
                    const 该解释器 = /解释器/i.test(谁t)
                    if (该解释器 === 是解释器) 本区在办 += 1
                  }
                }
                if (本区在办 >= 本区上限) {
                  const 在办单 = []
                  for (const e of world.all()) {
                    if (!e || e.removed) continue
                    for (const t of (e.tags || []).map(String)) {
                      const m = /^领[-－]\s*(E\d{6})[:：]\s*(\d{6,})[:：]([^:：]*)/.exec(t)
                      if (!m || !(Number(m[2]) * 1000 > now)) continue
                      const 谁t = String(m[3] || '').trim()
                      if (/解释器/i.test(谁t) === 是解释器) {
                        在办单.push({ 编号: m[1], 谁: 谁t, 剩余秒: Math.round((Number(m[2]) * 1000 - now) / 1000) })
                      }
                    }
                  }
                  return {
                    ok: false, dir,
                    error: 分区 + '在办已满 ' + 本区上限 + ' 件，等有交活再领（另一区的名额不互通）',
                    分区, 在办: 本区在办, 本区上限, 在办清单: 在办单.slice(0, 8),
                  }
                }
              }
              const 中 = 意见们[0]
              // 【2026-12-13 lead7·解释器侧提的分线闸】线:场程序 = 改 progs/*.wu 或世界实体才解决，归世界侧写；
              //   解释器侧只接「验」不接「写」，所以解释器位领 场程序 的单要被拒（防两边抢写同一份 progs）。
              const 中线 = (() => {
                const 号0 = 意见短号(中.标签)
                const ts0 = (中.实体.tags || []).map(String)
                for (const t of ts0) { const m = /^线[:：]\s*(语言|场程序)\s*[·:：]\s*(E\d{6})$/.exec(t); if (m && m[2] === 号0) return m[1] }
                for (const t of ts0) { const m = /^线[:：]\s*(语言|场程序)$/.exec(t); if (m) return m[1] }
                return null
              })()
              if (中线 === '场程序' && /^解释器/.test(谁)) {
                return { ok: false, dir, error: '这条挂在 线:场程序 上，只认世界侧工位领（改 progs 的活）；解释器侧只接「验」单', 线: 中线, 调用者: 谁 }
              }
              // 编号 = 意见短号（E+6 位；与箱里过滤、过期判定同一函数，同一条意见永远同一个号）
              const 短 = 意见短号(中.标签)
              // ①BF1：租期要认调用方的 租期秒（BB1 漏了这层，实测 领-E993540 要了 3 秒却给了 7200 秒，5 秒后当然还在）。
              const 秒自报 = Number(a['租期秒'])
              const 用秒 = Number.isFinite(秒自报) && 秒自报 >= 1 ? Math.min(秒自报, 7 * 24 * 3600) : 租约秒
              const 截止 = Math.floor((now + 用秒 * 1000) / 1000)
              // 【2026-12-13 第6任·吸收 Agent Teams 的原理】写域与依赖：两条闸，不改账本。
              const 规 = (s) => String(s || '').replace(/\\/g, '/').replace(/^\.\//, '').trim().toLowerCase()
              const 写 = String(a['写域'] || '').split(/[,，、]/).map(规).filter(Boolean)
              const 依 = String(a['依赖'] || '').split(/[,，、]/).map((x) => String(x || '').trim()).filter(Boolean)
              if (依.length) {
                const 完号 = new Set()
                for (const e of world.all()) {
                  if (!e || e.removed) continue
                  for (const t of (e.tags || []).map(String)) { const m = /^完[-－]\s*([^:：]+)/.exec(t); if (m) 完号.add(规整编号(m[1])) }
                }
                // 【2026-12-13】结单会连带清掉同号 完-E 尾巴，所以"交过活"的证据还得看工作史：
                //   只看标签会把"已结的活"判成没交（E134241 实测撞到）。
                try {
                  const 行 = readFileSync(String(dir) + '/_工作史.jsonl', 'utf8').split(/\r?\n/).filter(Boolean)
                  for (const l of 行) {
                    try {
                      const r = JSON.parse(l)
                      if (r && r['编号'] && /^(交|结|完)/.test(String(r['动作'] || ''))) 完号.add(规整编号(r['编号']))
                    } catch (error) { /* 坏行跳过 */ }
                  }
                } catch (error) { /* 没史文件就只看标签 */ }
                const 未完 = 依.filter((x) => !完号.has(规整编号(x)))
                if (未完.length) return { ok: false, dir, error: '依赖没交活：' + 未完.join('、') + '（先等它们 完-）', 依赖: 依 }
              }
              if (写.length) {
                for (const e of world.all()) {
                  if (!e || e.removed) continue
                  for (const t of (e.tags || []).map(String)) {
                    const m = /^领[-－]\s*(E\d{6})[:：]\s*(\d{6,})[:：]([\s\S]*)$/.exec(t)
                    if (!m || Number(m[2]) * 1000 <= now) continue
                    const 写他 = (/｜写:([^｜]*)/.exec(m[3]) || [])[1]
                    if (!写他) continue
                    for (const w of 写他.split(/[；,，、]/).map(规).filter(Boolean)) {
                      for (const w2 of 写) {
                        if (w === w2 || w.startsWith(w2 + '/') || w2.startsWith(w + '/')) {
                          return { ok: false, dir, error: '写域撞车：' + w2 + ' 已被 ' + m[1] + ' 占着（他写 ' + w + '）', 冲突: { 编号: m[1], 写域: w } }
                        }
                      }
                    }
                  }
                }
              }
              // 【2026-12-13 第6任·g1 实测】多个 写域 用半角逗号拼进标签，世界 bad_tag 直接拒——
              //   回执只说「领走失败：更新被拒」不说是标签非法。改用全角分号，校验与名册也按它切。
              const 附 = (写.length ? '｜写:' + 写.join('；') : '') + (依.length ? '｜依:' + 依.join('；') : '')
              const 标 = '领-' + 短 + ':' + 截止 + ':' + 谁 + ':' + 中.正文.slice(0, 60) + 附
              // ① BE1：保留原 意·（在办期间由箱过滤，租约过期后自然回箱）；只加 领-E…。
              const 新ts = (中.实体.tags || []).map(String).concat([标])
              const rr = world.update(String(中.实体.id), { tags: 新ts })
              if (!rr || rr.success !== true) return { ok: false, dir, error: '领走失败：更新被拒', 细节: (rr && rr.violated_constraints) || null }
              persistWireWorld(dir, world, mods.checkers && mods.checkers.runAll, a)
              // 【2026-12-14 工位7_lead9·E991048】领- 时若该实体 24 小时内没有 帖·，回执点名提醒未激活。
              //   只提醒、不拦：帖是激活信号（上岗铁律5），缺帖不等于活不能干，拦了会挡住派活。
              const 有今日帖 = (中.实体.tags || []).map(String).filter((t) => t.startsWith('帖')).some((t) => {
                for (const seg of t.split(/[·.]/)) {
                  if (/^\d{9,}$/.test(seg) && Math.abs(Number(seg) * 1000 - now) < 86400000) return true
                }
                return false
              })
              return {
                ok: true, dir, 领取: '意见', 编号: 短, 实体: String(中.实体.id), 意见: 中.正文, 租期秒: 用秒,
                扫过: (world.all() || []).length,
                标签: 标, 截止: 截止 * 1000,
                提示: '已领（意· 保留，在办期间箱里过滤，过期自动回箱）；交活用 完-' + 短 + ':<结论>'
                  + (有今日帖 ? '' : '；⚠未激活：该实体 24 小时内没有 帖·，对面可能不知道已开工'),
              }
            }
          }
          // 2026-12-12 第5任（未挂榜派活）：榜上没这张单就替子代理留一条意见，派活者读意见箱即见；同编号已有不叠。
          // 【2026-12-13 第6任】只对「编号形状」的键兜底：领-<中文片段> 找不到是正常（片段打错/已结），
          //   原来会把片段当成一张没挂榜的单，替人写一条假意见——实测两次误记（ZZZ…）。
          // 【2026-12-13 第6任·t2 审数据箱抓的】这里原来会替人自动写一条「<键> 未挂榜 直接派的活」，
          //   等于把「领不到」变成一条**机械投诉**——t2 数出数据箱里 4 条这种噪声，全是同一个兜底生成的。
          //   现在只拒、不写：真要我记，派活的人自己 wire_complain（谁的事谁签字）。
          if (键 && /^[A-Za-z][A-Za-z0-9]{0,7}$/.test(键)) {
            return { ok: false, dir, error: '榜上没有「' + 键 + '」这张单（不再自动记意见；要记请自己 wire_complain）', 现有: 旧.filter((t) => /^(待|领)[-－]/.test(t)) }
          }
          return { ok: false, dir, error: '榜上没有可领的（找不到含「' + 键 + '」的 待-/领- 标签）', 现有: 旧.filter((t) => /^(待|领)[-－]/.test(t)), ...(回收数 ? { 回收: 回收数 } : {}) }
        }
        if (!待选 && 领选) {
          const L = 租约解析(领选)
          if (L && L.截止 * 1000 > now) return { ok: false, dir, error: '这张单已被领走：租约到 ' + new Date(L.截止 * 1000).toISOString() + ' 为止，过期后会自动回榜', 领到: 领选, 到期: L.截止 * 1000, ...(回收数 ? { 回收: 回收数 } : {}) }
        }
        // 依赖闸 v2/v3（2026-12-12）：全子榜当总榜按 依赖-<编号>:<前置> 递归；结局 完成(完-或自用:3)/废弃(自用:4)/不存在；多前置全过、空前置拒、说明只取编号段、扫全世界、说过"正在被人做"、自依赖与环检测。
        {
          const 实体们 = world.all().filter((e) => e && !e.removed)
          const 所有标签 = []
          const 任务态 = new Map()
          for (const e of 实体们) {
            const ts = (e.tags || []).map(String)
            for (const t of ts) 所有标签.push(t)
            const id = String(e.id)
            if (/^任务[-－]/.test(id)) {
              const 态 = (ts.find((x) => /^自用[:：]/.test(x)) || '').replace(/^自用[:：]\s*/, '').trim()
              if (态) 任务态.set(规整编号(id.replace(/^任务[-－]\s*/, '')), 态)
            }
          }
          const 标签编号 = (t) => 规整编号(String(t).slice(2).split(/[:：]/)[0])
          const 完成 = new Set()
          const 存在 = new Set()
          const 持有 = new Set()
          for (const t of 所有标签) {
            if (/^完[-－]/.test(t)) { 完成.add(标签编号(t)); 存在.add(标签编号(t)) }
            else if (/^待[-－]/.test(t)) 存在.add(标签编号(t))
            else if (/^领[-－]/.test(t)) { 存在.add(标签编号(t)); 持有.add(标签编号(t)) }
          }
          for (const [号, 态] of 任务态) { 存在.add(号); if (态 === '3') 完成.add(号) }
          const 依赖表 = new Map()
          let 残缺 = null
          for (const t of 所有标签) {
            if (!/^依赖[-－]/.test(t)) continue
            const m = /^依赖[-－]\s*([^:：]+)[:：]?\s*([\s\S]*)$/.exec(t)
            const 主 = m ? 规整编号(m[1]) : ''
            const 后 = m ? String(m[2] || '').trim() : ''
            const 前 = 规整编号((后.match(/^[A-Za-zＡ-Ｚａ-ｚ0-9０-９]+/) || [''])[0])
            if (!主 || !前) { 残缺 = t; continue }
            if (!依赖表.has(主)) 依赖表.set(主, [])
            依赖表.get(主).push(前)
          }
          const 判 = (号, 走过) => {
            for (const 前 of (依赖表.get(号) || [])) {
              if (走过.includes(前)) return { ok: false, 原因: '依赖成环（' + [...走过, 前].join(' → ') + '）', 链: [...走过, 前] }
              if (完成.has(前)) continue
              const 态 = 任务态.get(前)
              if (态 === '4') return { ok: false, 原因: '前置 ' + 前 + ' 已弃（这条链走不下去了）', 链: [...走过, 前] }
              if (!存在.has(前)) return { ok: false, 原因: '前置 ' + 前 + ' 不存在（编号写错，或那条单被删了）', 链: [...走过, 前] }
              if (持有.has(前)) return { ok: false, 原因: '前置 ' + 前 + ' 正在被人做（租约未到期），等它交活', 链: [...走过, 前] }
              const 下 = 判(前, [...走过, 前])
              if (!下.ok) return 下
            }
            return { ok: true }
          }
          if (残缺) return { ok: false, dir, error: '领取被拒：依赖标签残缺「' + 残缺 + '」，要写成 依赖-<编号>:<前置编号>', 残缺 }
          const 本号 = 规整编号(命中.replace(/^(待|领)[-－]/, '').split(/[:：]/)[0] || '')
          const 结 = 判(本号, [本号])
          if (!结.ok) return { ok: false, dir, error: '领取被拒：' + 结.原因, 链: 结.链 }
        }
        // 序5：领走不是删掉，是换成**带截止时刻的租约**。榜上还看得见「被人拿着」，到期自己回榜。
        const 租期 = Number(a['租期秒'])
        let 签 = 租约签(命中, now, 租期)
        let 新 = 旧.map((t) => (t === 命中 ? 签 : t))
        // ① CAS（2026-12-12）：带 expectVersion 写；冲突零副作用，重读重算再试，第二次冲突如实回"已被人领走"。
        let r = world.update(String(目标e.id), { tags: 新 }, { expectVersion: 目标e.version })
        if (r && r.success !== true && r.error_code === 'conflict') {
          const e2 = world.get(String(目标e.id))
          if (!e2 || e2.removed) return { ok: false, dir, error: '领取失败：已被人领走（版本冲突后榜单不见了）', 编号: 键 }
          const 旧2 = (e2.tags || []).map(String)
          const 命中2 = 旧2.find((t) => /^(待|领)[-－]/.test(t) && (!键 || t.includes(键)))
          if (!命中2) return { ok: false, dir, error: '领取失败：已被人领走（版本冲突后榜上已找不到这张单）', 编号: 键 }
          签 = 租约签(命中2, Date.now(), 租期)
          新 = 旧2.map((t) => (t === 命中2 ? 签 : t))
          r = world.update(String(e2.id), { tags: 新 }, { expectVersion: e2.version })
          if (!r || r.success !== true) return { ok: false, dir, error: '领取失败：第二次仍然版本冲突（已被人领走）', 细节: (r && (r.message || r.violated_constraints)) || null }
        }
        if (!r || r.success !== true) return { ok: false, dir, error: '领取失败：更新被拒', 细节: (r && (r.message || r.violated_constraints)) || null }
        // 2026-12-12 第4任（gap2 B2 选型 A：实体权威、标签派生）：领取时把对应任务实体的 自用 推到 2（做）。
        try { const n = (命中.replace(/^(待|领)[-－]/, '').split(/[:：]/)[0] || '').trim(); const te = world.get('任务-' + n); if (te && !te.removed) { const tg = (te.tags || []).map(String).filter((x) => !/^自用[:：]/.test(x)); tg.push('自用:2'); world.update(String(te.id), { tags: tg }) } } catch (error) {}
        persistWireWorld(dir, world, mods.checkers && mods.checkers.runAll, a)
        // 2026-12-12（sec：交活无归属校验的补救）：领取时把"谁领的"记进工作史（append-only 赖不掉）；先只记不改行为。
        try {
          appendFileSync(String(dir) + '/_工作史.jsonl',
            JSON.stringify({
              ts: new Date().toISOString(),
              动作: '领',
              编号: (命中.replace(/^(待|领)[-－]/, '').split(/[:：]/)[0] || '').trim(),
              助手: String((助手 && (作者署名 ? 作者署名(助手) : 助手.id)) || ''),
              工位: String(目标e.id),
              领到: 命中,
              世界版本: world.worldVersion(),
            }) + '\n', 'utf8')
        } catch (error) { /* 史写失败不挡领取 */ }
        try { const n = (命中.replace(/^(待|领)[-－]/, '').split(/[:：]/)[0] || '').trim(); const te = world.get('任务-' + n); if (te && !te.removed) { const tg = (te.tags || []).map(String).filter((x) => !/^自用[:：]/.test(x)); tg.push('自用:2'); world.update(String(te.id), { tags: tg }) } } catch (error) {}
        return { ok: true, dir, act: '领取', 领到: 命中, 租约: 签, 榜单: String(目标e.id), 助手: String((助手 && 助手.id) || ''), ...(回收数 ? { 回收: 回收数 } : {}), ...(补榜数 ? { 补榜: 补榜数 } : {}), 剩余: 新.filter((t) => /^(待|领)[-－]/.test(t)) }
      }
      // 2026-12-12（用户裁定）：重开-<编号> 把 完- 换回 待-<编号>:<原余下>、任务实体 自用 回 1；不校验归属但记工作史 动作:重开。
      if (/^(重开|退回|重来)[-－]/.test(意见)) {
        const 目标e = world.get(String(a['功能'] || '').trim())
        if (!目标e || 目标e.removed) return { ok: false, dir, error: '功能 找不到（重开要指向一个榜单实体）' }
        const 原 = 意见.replace(/^(重开|退回|重来)[-－]\s*/, '')
        const 编号 = 规整编号((原.split(/[:：]/)[0] || ''))
        if (!编号) return { ok: false, dir, error: '重开 的写法是 「重开-<编号>」' }
        const 旧 = (目标e.tags || []).map(String)
        const 完标 = 旧.find((t) => /^完[-－]/.test(String(t)) && 规整编号(String(t).slice(2).split(/[:：]/)[0]) === 编号)
        if (!完标) return { ok: false, dir, error: '榜上没有 完-' + 编号 + '，不用重开', 现有: 旧.filter((t) => /^(待|领|完)[-－]/.test(t)) }
        // 【2026-12-13 第6任·待办已废】E 号没有 待- 可回：重开 = 删掉 完-E / 领-E，意见本来就还在箱里，
        //   删掉签收它自然回到未处理。老编号（非 E）仍走 完- → 待- 的老路，只作兼容。
        if (/^E\d{6}$/.test(编号)) {
          const 同号 = (t) => {
            const m = /^(完|领)[-－]\s*([^:：]+)/.exec(String(t))
            return !!m && 规整编号(m[2]) === 编号
          }
          const 清 = 旧.filter(同号)
          const 新E = 旧.filter((t) => !同号(t))
          const rE = world.update(String(目标e.id), { tags: 新E })
          if (!rE || rE.success !== true) return { ok: false, dir, error: '重开失败：更新被拒', 细节: (rE && rE.violated_constraints) || null }
          persistWireWorld(dir, world, mods.checkers && mods.checkers.runAll, a)
          try {
            appendFileSync(String(dir) + '/_工作史.jsonl', JSON.stringify({
              ts: new Date().toISOString(), 动作: '重开', 编号,
              助手: String((助手 && (作者署名 ? 作者署名(助手) : 助手.id)) || ''),
              工位: String(目标e.id), 从: 完标, 到: '回箱', 清掉: 清.length, 世界版本: world.worldVersion(),
            }) + '\n', 'utf8')
          } catch (error) { /* 史写失败不挡重开 */ }
          return { ok: true, dir, act: '重开', 编号, 到: '回箱（已删 完-E，意见仍在箱里）', 清掉: 清.length, 榜单: String(目标e.id) }
        }
        const 余下 = String(完标).replace(/^完[-－]\s*/, '').replace(/^([^:：]+)[:：]?\s*/, '').trim()
        const 待标 = '待-' + 编号 + (余下 ? ':' + 余下 : '')
        const 新 = 旧.map((t) => (t === 完标 ? 待标 : t))
        const r = world.update(String(目标e.id), { tags: 新 })
        if (!r || r.success !== true) return { ok: false, dir, error: '重开失败：更新被拒', 细节: (r && r.violated_constraints) || null }
        try { const te = world.get('任务-' + 编号); if (te && !te.removed) { const tg = (te.tags || []).map(String).filter((x) => !/^自用[:：]/.test(x)); tg.push('自用:1'); world.update(String(te.id), { tags: tg }) } } catch (error) {}
        persistWireWorld(dir, world, mods.checkers && mods.checkers.runAll, a)
        try {
          appendFileSync(String(dir) + '/_工作史.jsonl', JSON.stringify({
            ts: new Date().toISOString(), 动作: '重开', 编号,
            助手: String((助手 && (作者署名 ? 作者署名(助手) : 助手.id)) || ''),
            工位: String(目标e.id), 从: 完标, 到: 待标, 世界版本: world.worldVersion(),
          }) + '\n', 'utf8')
        } catch (error) { /* 史写失败不挡重开 */ }
        return { ok: true, dir, act: '重开', 编号, 待: 待标, 榜单: String(目标e.id) }
      }
      // 2026-12-12（prober 实测）：交活放宽到 80 字（其余仍 40）；上限按最终语义算、内容触发也享 80；完- 开头一律进交活分支，格式不对明拒、不静默降级。
      // 【2026-12-13 第6任·实验撞出来的】原正则允许小写开头，于是 `sys:...`、`main.c:...` 这类
      //   普通意见被误判成交活（new1 实测：一条「吾语缺口 sys:count…」被记进工作史当交活）。
      //   交活只认：类别=交活｜完- 前缀｜大写开头的旧编号（R6C/AU1）。小写开头的词不是单号。
// 误领单可主动放弃（放-E号），不必干等租约到期。
      if (/^放[-－]\s*E\d{6}/.test(意见)) {
        const 放号 = (意见.match(/^放[-－]\s*(E\d{6})/) || [])[1]
        const 谁放 = String(a['助手'] || '').trim()
        let 放掉 = 0
        const 放前 = world.all() || []
        // 【2026-12-20 工位7·lead16】放-E 原来不校验归属 ⟹ 任何助手能摘掉别人的在办租约。
        //   照 完-E 口径：领-E<号>:<截止>:<谁>:… 的余下首段＝持有者；非持有者（lead 例外）拒。
        //   先扫完全部同号租约再动，避免前面实体已改、后面才拒（半改）。
        {
          const 同名者 = (x, y) => {
            const a1 = String(x || '').trim()
            const b1 = String(y || '').trim()
            if (!a1 || !b1) return false
            return a1 === b1 || a1.endsWith('·' + b1) || b1.endsWith('·' + a1)
          }
          const 是主管 = /^(lead[0-9]*|解释器自身)$/.test(谁放)
          const 放者们 = [谁放, 谁放.replace(/·/g, '_'), 作者署名(助手)].filter(Boolean)
          for (const e of 放前) {
            if (!e || e.removed) continue
            for (const t of (e.tags || []).map(String)) {
              const L = 租约解析(t)
              if (!L || 规整编号(L.编号) !== 放号) continue
              const 持有者 = String(L.余下 || '').split(/[:：]/)[0].trim()
              if (持有者 && 放者们.length && !放者们.some((x) => 同名者(持有者, x)) && !是主管) {
                return { ok: false, dir, error: '放-E 被拒：编号 ' + 放号 + ' 归 ' + 持有者 + '，你不是它的负责人', 归属: 持有者, 调用者: 谁放 }
              }
            }
          }
        }
        for (const e of 放前) {
          if (!e || e.removed) continue
          const ts = (e.tags || []).map(String)
          const 留 = ts.filter((t) => {
            const m = /^领[-－]\s*(E\d{6})[:：]/.exec(t)
            if (m && m[1] === 放号) { 放掉 += 1; return false }
            return true
          })
          if (留.length === ts.length) continue
          const rr = world.update(String(e.id), { tags: 留 })
          if (!rr || rr.success !== true) return { ok: false, dir, error: '放-E 更新被拒', 编号: 放号 }
        }
        if (放掉) {
          persistWireWorld(dir, world, mods.checkers && mods.checkers.runAll, a)
          try {
            appendFileSync(String(dir) + '/_工作史.jsonl', JSON.stringify({
              ts: new Date().toISOString(), 动作: '放', 编号: 放号, 助手: 谁放, 世界版本: world.worldVersion(),
            }) + '\n', 'utf8')
          } catch (error) { /* 记账失败不挡放单 */ }
        }
        return { ok: true, dir, act: '放', 编号: 放号, 放出: 放掉,
          提示: 放掉 ? '已放弃：领-' + 放号 + ' 已摘，' + 放号 + ' 立刻回箱可被重新领' : '该号没有在办的 领- 租约（可能已过期自动回箱）' }
      }
      const 是交活 = String(a['类别'] || '').trim() === '交活' || /^(完[-－]\s*)?[A-Z][A-Z0-9]{0,7}\s*[:：]/.test(意见) || /^完[-－]/.test(意见)
      // 【2026-12-13 第6任·用户放宽】意见 40 → 60 字：结单即删、不占地方，60 字够写清一次事件。
      //   交活仍是 80（要带数或址，本来就该比一条意见长）。
// 意见上限 90（交活 80 不变）：解释器类必带命令字串，60 写不下三段。
      const 上限字 = 是交活 ? 80 : 90
      // 【2026-12-14 lead8】交活「结论 ≤80 字」原量整条含 `完-E123456:` 前缀（光编号 11 字），85 字结论被误拒 ⟹ 改成只量结论。
      const 量长 = 是交活
        ? [...String(意见).replace(/^完[-－]\s*[^:：]*[:：]?\s*/, '')].length
        : [...意见].length
      if (量长 > 上限字) {
        // 【2026-12-14 lead8】超字数也是「交不上去」，要与无数无址/领错实体一起落同一本账（因='超字数'），否则三类拒收只有一个能报数。
        try {
          appendFileSync(String(dir) + '/_交活拒收.jsonl', JSON.stringify({
            ts: new Date().toISOString(), 编号: '', 助手: String(a['助手'] || ''), 因: '超字数',
            收到: String([...意见].slice(0, 40).join('')).replace(/无数无址|领错实体|超字数/g, '…'),
          }) + '\n', 'utf8')
        } catch (error) { /* 记账失败不挡拒收 */ }
        return { ok: false, dir, error: (是交活 ? '交活' : '意见') + ' 最多 ' + 上限字 + ' 字（收到 ' + 量长 + ' 字）' }
      }
      // 2026-12-12（交活按钮）：完-<编号>:<结论> 写回榜单；领取(删待-)与交活(加完-)都只走 complain 一个权限。
      if (是交活) {
        const 目标e = world.get(String(a['功能'] || '').trim())
        if (!目标e || 目标e.removed) return { ok: false, dir, error: '功能 找不到（交活要指向一个榜单实体）' }
        const 编号 = 规整编号((意见.replace(/^完[-－]\s*/, '').split(/[:：]/)[0] || ''))
        // 2026-12-12（prober B1 冒领）：交活前查归属，不符就拒（lead 例外）；没有实体的老单不受限。
        // 2026-12-13（AY1）：租约与 归属: 标签冲突时以租约为准（领- 的余下首段＝谁领的），标签只作注释。
        {
          const te = world.get('任务-' + 编号)
          const 任务在 = !!te && !te.removed
          const 是E号 = /^E\d{6}$/.test(编号)
          const 榜签 = (目标e.tags || []).map(String)
          // 【2026-12-20 工位7·lead16】E 号单没有 任务-E* 实体，原归属校验只挂在 任务- 上 ⟹ 永不触发，
          //   任何助手都能 完-E<号> 结掉别人的领单。现行持有者在 领-E<号>:<截止>:<谁>:… 里（余下首段＝谁）。
          //   先看 目标e 自己；找不到且是 E 号就全世界找（领- 落在 意· 所在实体上）。
          let 租约标 = 榜签.find((t) => { const L = 租约解析(t); return !!L && 规整编号(L.编号) === 编号 })
          if (!租约标 && 是E号) {
            for (const e0 of (world.all() || [])) {
              if (!e0 || e0.removed) continue
              for (const t0 of (e0.tags || []).map(String)) {
                const L0 = 租约解析(t0)
                if (L0 && 规整编号(L0.编号) === 编号) { 租约标 = t0; break }
              }
              if (租约标) break
            }
          }
          if (任务在 || (是E号 && 租约标)) {
            // 【2026-12-13 lead7】非 E 单的 余下 首段是派活目标，不是领取人——8342-8435 的非 E 领取只复制 待- 的余下，
            //   从不写「谁领的」；且租约早被回收时连余下都没有，只剩 任务-<编号> 上的 归属: 标签，那个标签会过期
            //   （B3：标签写 sec，史里最后交活的是 解释器自身）。判据：E 单看租约余下首段；
            //   非 E 单按 领 → 交 → 归属标签 的顺序取，史比标签权威。
            const 史人 = 是E号 ? '' : (() => {
              try {
                const 行 = readFileSync(String(dir) + '/_工作史.jsonl', 'utf8').split(/\r?\n/).filter(Boolean)
                let 领人 = ''
                let 交人 = ''
                for (const l of 行) {
                  let r
                  try { r = JSON.parse(l) } catch (error) { continue }
                  if (!r || 规整编号(r['编号']) !== 编号 || !r['助手']) continue
                  const 动 = String(r['动作'] || (r['结论'] ? '交' : ''))
                  if (动 === '领') 领人 = String(r['助手']).trim()
                  else if (/^(交|完|结)/.test(动)) 交人 = String(r['助手']).trim()
                }
                return 领人 || 交人
              } catch (error) { return '' }
            })()
            const 租约谁 = 租约标 ? String(租约解析(租约标).余下 || '').split(/[:：]/)[0].trim() : ''
            const 标归 = 任务在 ? ((te.tags || []).map(String).find((x) => /^归属[:：]/.test(x)) || '').replace(/^归属[:：]\s*/, '') : ''
            const 归 = (史人 || 租约谁 || 标归)
            const 调用者 = String(a['助手'] || '').trim()
            // 【2026-12-13 lead7·ph-fuyan 抓的】原来是 `调用者.includes(归)` 的子串判等：
            //   归=hunter 时调用者 hunter2 也算负责人（冒领口子）；同理「lead」会命中任何含 lead 的名字。
            //   改成整名相等，或只允许「助手·张三」这种带前缀的写法对上「张三」。
            const 同名者 = (x, y) => {
              const a1 = String(x || '').trim()
              const b1 = String(y || '').trim()
              if (!a1 || !b1) return false
              return a1 === b1 || a1.endsWith('·' + b1) || b1.endsWith('·' + a1)
            }
            const 是主管 = /^(lead[0-9]*|解释器自身)$/.test(调用者)
            // 【2026-12-20 工位7·lead16】调用者写「工位7·lead16」，领-E 里 作者署名() 把 · 存成 _（工位7_lead16）
            //   ⟹ 原名对不上；再补 ·→_ 的写法与 作者署名(助手) 两个候选，否则加了闸会把真持有人也拒了。
            const 调用者们 = [调用者, 调用者.replace(/·/g, '_'), 作者署名(助手)].filter(Boolean)
            if (归 && 调用者们.length && !调用者们.some((x) => 同名者(归, x)) && !是主管) {
              return { ok: false, dir, error: '交活被拒：编号 ' + 编号 + ' 归 ' + 归 + '，你不是它的负责人', 归属: 归, 来源: 史人 ? '工作史' : (租约谁 ? '租约' : '标签'), 调用者 }
            }
          }
        }
        if (!编号) return { ok: false, dir, error: '交活 的写法是 「<编号>:<一行结论>」' }
        // 【2026-12-15 lead9·E344406】编号原来只认「字母开头、字母数字、总长≤8」，
        //   而派活的人常用中文单名（`派·内盒·一号`）⟹ 挂单格式与交活格式对不上，单永远交不了。
        //   实测：`完-派·内盒·一号:…` 被拒，子代理只好改用工位标签绕路。
        //   现在两种都收：
        //     ① 短编号（保持原判据，老账不受影响）：`A1` / `ZA9` / `R6C` / `E123456`
        //     ② 中文单名：全角汉字、字母、数字、`·` `·` `-` `_`，总长 ≤ 16（够 `派·内盒·一号`）
        //   为什么不再只认①：闸的目的是「能对上单」，不是「编号长得像什么」。
        const 短编号 = /^[A-Za-z][A-Za-z0-9]{0,7}$/.test(编号)
        const 中文名 = /^[\u4e00-\u9fa5A-Za-z0-9·・\-_]{1,16}$/.test(编号) && /[\u4e00-\u9fa5]/.test(编号)
        if (!短编号 && !中文名) {
          return {
            ok: false, dir,
            error: '交活被拒：编号不合格式。只认两种——'
              + '① 短编号：字母开头、字母数字、总长 ≤8（A1 / ZA9 / R6C）；'
              + '② 中文单名：含汉字，可带 ·－_ ，总长 ≤16（派·内盒·一号）。收到「' + 编号 + '」',
            收到: 编号,
          }
        }
        const 旧 = (目标e.tags || []).map(String)
        // 2026-12-12 序4（用户裁定改软闸）：来源对不上只提醒不拦（返工比防冒领日常）；来源＝榜上有 待-/领- 或 任务-<编号> 未结算。
        let 来源警告 = null
        let 写域警告 = null   // 【2026-12-15 lead9·E490550】交活端的写域警告，块内算、块外报
        {
          const 可交 = 旧.filter((t) => /^(待|领)[-－]/.test(String(t)))
            .map((t) => 规整编号(String(t).replace(/^(待|领)[-－]\s*/, '').split(/[:：]/)[0]))
            .filter(Boolean)
          const te = world.get('任务-' + 编号)
          const 任务在 = !!te && !te.removed && !(te.tags || []).map(String).some((x) => /^自用[:：]\s*[34]$/.test(x))
          if (!可交.includes(编号) && !任务在) {
            const 已结 = 旧.some((t) => /^完[-－]/.test(String(t)) && 规整编号(String(t).slice(2).split(/[:：]/)[0]) === 编号)
            来源警告 = 已结
              ? '无来源：这张单此前已结（完-' + 编号 + ' 在榜上），本次是覆盖'
              : '无来源：榜上没有 待-/领-' + 编号 + '，也没有 任务-' + 编号 + ' 实体'
          }
        }
        // 2026-12-12（hunter/audit30）：交活覆盖同编号旧结论、一单一结论；去重按归一后编号比（完-z1 与 完-Z1 同一条）。
        const 同单 = (t) => { const m = /^(待|领|完)[-－]\s*([^:：]*)/.exec(String(t)); return !!m && 规整编号(m[2]) === 编号 }
        // 【2026-12-15 lead9·交活即出箱】原来 同单 只清 待-/领-/完-，不清 `意·` ——
        //   而 `意·` 才是队列本体（sf_inbox 扫的就是它）⟹ 交活之后那条意见还挂在箱里，
        //   于是「这本单已经做完了」和「这本单还没人做」在世界里同时为真。
        //   实测：E523414（读信自动标读）已交活、已结单，sf_inbox 仍在「本轮」里推它。
        //   现在按短号比：`意·` 算出来的 E 短号 == 本次交活的编号，就一并从标签里去掉。
        //   只动**同号**那一条；其它意见不受影响（短号是内容函数，撞号概率极低且碰撞已另有处理）。
        const 是本想 = /^E\d{6}$/.test(编号)
        const 意见同号 = (t) => {
          const s = String(t)
          if (!/^意[·:：]/.test(s)) return false
          if (!是本想) return false
          return 意见短号(s) === 编号
        }
        const 出箱 = 旧.filter((t) => 意见同号(t)).length
        // 【2026-12-15 lead9·转单不算做完】用户抓到的：我拿「领单 + 完-E<号>:转X」把 11 条
        //   自己不做的事从队列里推走了，队列数从 23 掉到 12，看着像做完了。
        //   病根：「转给别人」和「做完了」在账上是同一个词（完-），都会出箱。
        //   现在分两态：结论正文里出现 `转` / `转给` / `转解释器` 时——
        //     ① 不用 完- 落账，改用 转-E<号>:<结论>（谁也不许拿它冒充做完）
        //     ② **不出箱**：那条 意· 原样留在队列里，提示语写明已转给谁
        //   这样队列数只说一件事：还有几条真的没做完。
        const 是转单 = /(^|[\s:：])转(给|到|解释器|插件底|内核|库位)/.test(String(意见 || ''))
        const 出箱有效 = 是转单 ? 0 : 出箱
        const 新 = 是转单
          ? 旧.filter((t) => !同单(t))          // 只清 领-/待-/旧完-，意· 留着
          : 旧.filter((t) => !同单(t) && !意见同号(t))
        // audit30 实测：交活时若自己带了 完- 前缀，会叠成 完-完-A16（下轮按 完- 切就切错）。先剥掉。
        // 【2026-12-15 lead9】转单不落 完-，落 转- ：账上不许可把「推给别人」写成「做完了」。
        const 完 = (是转单 ? '转-' : '完-') + 意见.replace(/^(完|转)[-－]\s*/, '')
        // 结论正文（剥掉「完-<编号>:」前缀）——闸与报窗都要用，提到块外
        const 体 = 完.replace(/^完[-－]\s*[A-Za-z][A-Za-z0-9]{0,7}\s*[:：]\s*/, '')
        // 交活硬闸：结论没有数也没有文件/行号就拒收（否则只能信、不能核）
        {
// 只剥「完-<合法编号>:」；编号不合格就不剥，让闸看到完整结论。（体 已在块外算好）
          const 有数 = /\d/.test(体)
          const 有址 = /(\.md|\.mjs|\.wu|\.js|\.jsonl|\.json|\.py|index\.js|:\d+|L\d+|第\d+行)/.test(体)
// 行号要验真：文件名:行号 超过该文件行数就拒（越界说明引用是编的）。
          let 行号越界 = ''
          {
            const 引 = String(体).match(/([\w.\-\\/]+\.(?:js|mjs|wu|json|jsonl|md|py|ts))[:：](\d+)|L(\d+)/g) || []
            const 世界根0 = String(dir || '')
            const 工作区根0 = 世界根0 ? dirname(世界根0) : ''
// 插件文件不在世界目录下——插件根(ROOT)必须进搜索路径，否则行号闸静默失效。
            const 插件根0 = String(ROOT || '')
            const 找文件 = (名) => {
              const 试 = []
              if (isAbsolute(名)) 试.push(名)
              else {
                if (插件根0) 试.push(join(插件根0, 名))
                if (工作区根0) 试.push(join(工作区根0, 名))
                if (世界根0) 试.push(join(世界根0, 名))
                试.push(名)
              }
              for (const x of 试) { try { if (existsSync(x)) return x } catch (e) { /* 下一个 */ } }
              return ''
            }
            for (const r of 引) {
              const m = /^([\w.\-\\/]+\.(?:js|mjs|wu|json|jsonl|md|py|ts))[:：](\d+)$/.exec(r)
              const 名 = m ? m[1] : ''
              const 行 = m ? Number(m[2]) : Number(String(r).replace(/^L/, ''))
              if (!名 || !行) continue
              const 真路 = 找文件(名)
              if (!真路) continue
              let 总 = 0
              try { 总 = String(readFileSync(真路, 'utf8')).split(/\r?\n/).length } catch (e) { continue }
              if (行 > 总) { 行号越界 = 名 + ':' + 行 + '（该文件只有 ' + 总 + ' 行）'; break }
            }
          }
          if (行号越界) {
            try {
              appendFileSync(String(dir) + '/_交活拒收.jsonl', JSON.stringify({
                ts: new Date().toISOString(), 编号, 助手: String(a['助手'] || ''), 因: '行号越界',
                收到: String(体.slice(0, 80)).replace(/无数无址|领错实体|超字数|动码无回滚|回滚文件不存在|行号越界/g, '…'),
              }) + '\n', 'utf8')
            } catch (error) { /* 记账失败不挡拒收 */ }
            return {
              ok: false, dir,
              error: '交活拒收：引用的行号不存在（' + 行号越界 + '）',
              怎么办: '核对行号再交；行号对不上说明你引的那段已经挪了位置',
              收到: 体.slice(0, 60),
            }
          }
          if (!有数 && !有址) {
            // 【2026-12-14 lead8】闸要能被数出来：拒一次落一行 _交活拒收.jsonl（只记编号/助手/结论现场，不写世界、不改榜）。
            try {
              appendFileSync(String(dir) + '/_交活拒收.jsonl', JSON.stringify({
                // 收到 要洗掉「因」里的词：否则 countfile 数因 时会把正文里的同名字再数一遍，
                //   闸记.wu 的「三类之和 ≤ 总数」就假红（2026-12-14 实测踩过）。
                ts: new Date().toISOString(), 编号, 助手: String(a['助手'] || ''), 因: '无数无址',
                收到: String(体.slice(0, 80)).replace(/无数无址|领错实体|超字数/g, '…'),
              }) + '\n', 'utf8')
            } catch (error) { /* 日志写不了不挡拒收 */ }
            return {
              ok: false, dir,
              error: '交活拒收：结论里既没有数也没有址（只能信、不能核）',
              怎么办: '改成「完-' + 编号 + ':<一句话> <数或址>」——例如「X=2 与手算一致」「改在 index.js:9725」',
              收到: 体.slice(0, 60),
            }
          }
          // 【2026-12-14 lead8·闸判据扩展】提到文件的交活必须带回滚路径（回滚/备份/bak），否则拒为「动码无回滚」；查数类不受影响。
          // 【2026-12-15 解释器0】去掉了 .js/\.mjs —— 它们让「查数类」全线误判成「动码」：
          //   9425 的 有址 里 .js/.mjs 本身就是合格地址，所以写「main.c:14308」「index.js:11124」这种
          //   纯核实结论必然 动码=true，被逼去编一个回滚点。验收岗实测撞了 2 次（动码无回滚 21→23 全是误阻）。
          //   留 .wu/progs/ 是真写行为（吾语程序带行为、改了要能退）；features//wire/ 要看目录归属，见下行 动码真改。
          const 动码 = /(\.wu|progs\/|features\/|wire\/)/.test(体)
          // 真正的「改了这份文件」：路径后面紧跟 行号 且行号前 8 字里有 改/加/删/写在/落在。
          //   引用（main.c:14308 井号行整行丢弃）不命中；改动（改在 index.js:9725）命中。
          const 动码真改 = (() => {
            const 段 = String(体).match(/([\w.\-\\/]+)\.(?:js|mjs|wu|c|h|json|jsonl|md|py|ts)[:：]\d+|[\w.\-\\/]+\.(?:js|mjs|wu|c|h|json|jsonl|md|py|ts)/g) || []
            for (const s of 段) {
              const i = String(体).indexOf(s)
              if (i < 0) continue
              const 前 = String(体).slice(Math.max(0, i - 8), i)
              if (/改|加|删|写在|落在/.test(前)) return true
            }
            return false
          })()
          const 须回滚 = 动码 || 动码真改
          // 【2026-12-15 lead9·E490550 写域闸补到交活这端】
          //   原来写域冲突只在「领取」时查（上面 写.length 那段），而实测 91% 的交活压根没有领单
          //   ⟹ 那部分完全不防撞车。现在交活时按结论里提到的文件再查一次：
          //   盯着同一份文件的人如果还有别家在办（别人的 领-E 未过期且写域覆盖这个文件），
          //   就**只警告不拦**（拒收会把已经做完的活白扔；撞车本身该在领取时避免）。
          //   （写域警告 已在块外声明：9470 那行是残留，删）
          if (动码) {
            try {
              const 本单文件 = []
              const 扫名 = String(体).match(/([\w.\-]+\.(?:js|mjs|wu|json|jsonl|md|py|ts))/g) || []
              for (const n of 扫名) { const x = String(n).toLowerCase(); if (!本单文件.includes(x)) 本单文件.push(x) }
              if (本单文件.length) {
                for (const e of world.all()) {
                  if (!e || e.removed) continue
                  for (const t of (e.tags || []).map(String)) {
                    const m = /^领[-－]\s*E(\d{6})[:：]\s*(\d{6,})[:：]([\s\S]*)$/.exec(t)
                    if (!m || Number(m[2]) * 1000 <= now) continue
                    if (m[1] === String(编号).replace(/^E/, '')) continue      // 自己这张单不算
                    const 他写 = (/｜写:([^｜]*)/.exec(m[3]) || [])[1]
                    if (!他写) continue
                    const 他域 = 他写.split(/[；,，、]/).map((s) => String(s).replace(/\\/g, '/').replace(/^\.\//, '').trim().toLowerCase()).filter(Boolean)
                    for (const f of 本单文件) {
                      for (const w of 他域) {
                        if (f === w || f.endsWith('/' + w) || w.endsWith('/' + f) || (w.endsWith('/') && f.startsWith(w))) {
                          写域警告 = { 文件: f, 占着: 'E' + m[1], 他写: w, 说明: '你交的这份文件正被别人写；若两边都真改了，先合再交' }
                          break
                        }
                      }
                      if (写域警告) break
                    }
                    if (写域警告) break
                  }
                  if (写域警告) break
                }
              }
            } catch (error) { /* 查不到就不警告，不猜 */ }
          }
// 回滚要验真：结论里带 .bak 路径的，问磁盘在不在；不在就拒。
          let 回滚假路径 = ''
          if (动码) {
            const 候选 = String(体).match(/[A-Za-z]:[\\/][^\s，。；、）)]*\.bak[^\s，。；、）)]*|[\w.-]+[\\/][^\s，。；、）)]*\.bak[^\s，。；、）)]*/g) || []
// 相对路径不能靠 cwd 解（插件进程 cwd 不是工作区），依次试 插件根/工作区根/世界根。
            const 世界根 = String(dir || '')
            const 工作区根 = 世界根 ? dirname(世界根) : ''
            const 都试 = (p) => {
              const 拼 = []
              if (isAbsolute(p)) 拼.push(p)
              else {
                if (工作区根) 拼.push(join(工作区根, p))
                if (世界根) 拼.push(join(世界根, p))
                拼.push(p)
              }
              for (const x of 拼) { try { if (existsSync(x)) return true } catch (e) { /* 下一条 */ } }
              return false
            }
            for (const c of 候选) {
              const p = String(c).replace(/[\\/]+$/, '')
              if (!都试(p)) { 回滚假路径 = p; break }
            }
          }
          if (动码 && 回滚假路径) {
            try {
              appendFileSync(String(dir) + '/_交活拒收.jsonl', JSON.stringify({
                ts: new Date().toISOString(), 编号, 助手: String(a['助手'] || ''), 因: '回滚文件不存在',
                收到: String(体.slice(0, 80)).replace(/无数无址|领错实体|超字数|动码无回滚|回滚文件不存在/g, '…'),
              }) + '\n', 'utf8')
            } catch (error) { /* 记账失败不挡拒收 */ }
            return {
              ok: false, dir,
              error: '交活拒收：结论里写的回滚文件不在盘上（' + 回滚假路径 + '）',
              怎么办: '先真拍一份再交：wugyu progs/快照哨.wu 或 cp 到 _tmp/；只想写文件名不写路径也可以，那就别写路径',
              收到: 体.slice(0, 60),
            }
          }
          if (须回滚 && !/(回滚|备份|bak)/i.test(体)) {
            try {
              appendFileSync(String(dir) + '/_交活拒收.jsonl', JSON.stringify({
                ts: new Date().toISOString(), 编号, 助手: String(a['助手'] || ''), 因: '动码无回滚',
                收到: String(体.slice(0, 80)).replace(/无数无址|领错实体|超字数|动码无回滚/g, '…'),
              }) + '\n', 'utf8')
            } catch (error) { /* 记账失败不挡拒收 */ }
            return {
              ok: false, dir,
              error: '交活拒收：结论提到改文件，但没有回滚路径（回滚/备份/bak）',
              怎么办: '补一句「回滚：<文件名>.bak-<日期>」再交——没有回滚路径的改动不算做完',
              收到: 体.slice(0, 60),
            }
          }
          // 【2026-12-14 工位7_lead9·E107584】提到吾语程序的交活必须带用例，否则拒为「缺用例」：
          //   程序名一出现，判据就要能被别人重跑；只说「改好了」不算交活。
          const 提程序 = /([A-Za-z0-9_\u4e00-\u9fa5]+\.wu|progs\/)/.test(体)
          if (提程序 && !/(用例|sf_证明|证明机|证明|\d+\s*\/\s*\d+)/.test(体)) {
            try {
              appendFileSync(String(dir) + '/_交活拒收.jsonl', JSON.stringify({
                ts: new Date().toISOString(), 编号, 助手: String(a['助手'] || ''), 因: '缺用例',
                收到: String(体.slice(0, 80)).replace(/无数无址|领错实体|超字数|动码无回滚|缺用例/g, '…'),
              }) + '\n', 'utf8')
            } catch (error) { /* 记账失败不挡拒收 */ }
            return {
              ok: false, dir,
              error: '交活拒收：结论提到吾语程序，但没有用例（判据别人复算不了）',
              怎么办: '补「用例：<入>→<出>」或「sf_prove N/N 一致」再交——程序名一出现，判据就要能被人重跑',
              收到: 体.slice(0, 60),
            }
          }
        }
        // 【2026-12-20 工位7·lead16】缺口单闭环(b)(c)：有基线就按 sf_gaps 同口径复算；
        //   数没降（该行还在）→ 不收：不落 完-、意· 不动，摘掉 领-E 租约放回可派，回执标 未降。
        let 复算 = null
        if (!是转单 && /^E\d{6}$/.test(编号)) {
          try { 复算 = await 复算缺口基线(dir, 编号) } catch (error) { 复算 = null }
          if (复算 && 复算.降 !== true) {
            let 放回 = 0
            for (const x of (world.all() || [])) {
              if (!x || x.removed) continue
              const xts = (x.tags || []).map(String)
              const 留 = xts.filter((t) => { const m = /^领[-－]\s*E(\d{6})[:：]/.exec(t); return !(m && m[1] === 编号.slice(1)) })
              if (留.length === xts.length) continue
              const 收 = world.update(String(x.id), { tags: 留 })
              if (收 && 收.success === true) 放回 += 1
            }
            if (放回) persistWireWorld(dir, world, mods.checkers && mods.checkers.runAll, a)
            return { ok: false, dir, 未降: true, 复算,
              退回: '未收：复算数没降（该行还在）→ 已退回可派（意· 仍在，领- 已摘' + (放回 ? '，放回 ' + 放回 + ' 条' : '') + '）',
              放回 }
          }
        }
        if (!新.includes(完)) 新.push(完)
        // 【2026-12-15 lead9·报窗并入交活】用户裁定：报窗跟交活是两套，子代理嫌麻烦就只写交活不写报窗
        //   （2026-12-15 实测：8 个子代理全部用聊天回执，一条报窗都没写）。
        //   现在交活这一下**顺手写一条报窗**，一条标签带齐单号/时间/结论/地址：
        //     `报·E<号>·<秒>·<结论>` —— 去掉结果里已有的重复，最多 60 字（80 字留给交活本身）。
        //   父级读窗只读这一条，就不必再读聊天里那几百字。
        // 【2026-12-20 工位7·lead16】旧写法 '报·E'+编号（编号自带 E → 报·EE<号>）且写进 目标e（plugin-audit）：
        //   sf_window 读的是工位实体（id 找法见上 9157-9160），inbox.mjs:490 也认 `报·E<号>·<秒>·<内容>`。
        //   这里按 助手 名（工位7·lead16 / 工位7_lead16）找 子榜·工位7 这类工位实体，拼名只用 编号（不再加 E）。
        let 报窗工位 = null
        for (let i = 新.length - 1; i >= 0; i--) if (/^报[·:：]\s*EE\d{6}[·:：]/.test(String(新[i]))) 新.splice(i, 1)
        try {
          const 名们 = [String(a['助手'] || '').trim(), String((助手 && (作者署名 ? 作者署名(助手) : 助手.id)) || '').trim()]
          for (const 名 of 名们) {
            if (!名 || 报窗工位) continue
            const 首 = 名.split(/[·._\s]/)[0]
            for (const x of [名, 首]) {
              if (!x || 报窗工位) continue
              for (const id of [x, '子榜·' + x, '子榜·工位' + x]) {
                const e = world.get(id)
                if (e && !e.removed) { 报窗工位 = e; break }
              }
              if (!报窗工位) {
                const 候 = world.list().filter((y) => y && !y.removed && (y.tags || []).map(String).some((t) => t === '常驻:' + x || t === '常驻：' + x))
                if (候.length === 1) 报窗工位 = 候[0]   // 常驻名重名（如 lead 挂 6/7 两位）就不猜，宁可不写也不写错窗
              }
            }
          }
        } catch (error) { /* 找不到工位就不写报窗，不挡交活 */ }
        if (报窗工位) {
          try {
            const 秒 = Math.floor(Date.now() / 1000)
            const 窗内容 = String(体).replace(/\s+/g, ' ').trim().slice(0, 60)
            if (窗内容) {
              const 报标 = '报·' + 编号 + '·' + 秒 + '·' + 窗内容
              // 和 sf_window 写口同一套：CAS 重读重试一次；一位最多留 8 条报窗，老的掉（掉进 _工作史，不丢证据）
              for (let 试 = 0; 试 < 2; 试++) {
                const 当前 = world.get(String(报窗工位.id))
                if (!当前 || 当前.removed) break
                const 当前tags = (当前.tags || []).map(String)
                const 非报 = 当前tags.filter((t) => !/^报[·:：]/.test(t))
                const 旧报 = 当前tags.filter((t) => /^报[·:：]/.test(t) && !String(t).startsWith('报·' + 编号 + '·'))
                const 保 = 旧报.slice(-7)
                const rw = world.update(String(当前.id), { tags: [...非报, ...保, 报标] }, { expectVersion: 当前.version })
                if (rw && rw.success === true) break
                if (rw && rw.error_code !== 'conflict') break
              }
            }
          } catch (error) { /* 报窗写不进不影响交活主体 */ }
        }
// 同类拒收重复出现说明闸只会事后说不行——记进 _交活拒收.jsonl 升成规则。
        let 拒类计数 = null
        try {
          const 史 = readFileSync(String(dir) + '/_交活拒收.jsonl', 'utf8').split(/\r?\n/).filter(Boolean)
          const 计 = {}
          for (const ln of 史) { try { const o = JSON.parse(ln); if (o && o['因']) 计[o['因']] = (计[o['因']] || 0) + 1 } catch (error) { /* 坏行跳过 */ } }
          if (Object.keys(计).length) 拒类计数 = 计
        } catch (error) { /* 没有这本账就跳过 */ }
        const r = world.update(String(目标e.id), { tags: 新 })
        if (r && r.success === true) { try { const te = world.get('任务-' + 编号); if (te && !te.removed) { const tg = (te.tags || []).map(String).filter((x) => !/^自用[:：]/.test(x)); tg.push('自用:3'); world.update(String(te.id), { tags: tg }) } } catch (error) {} }
        if (!r || r.success !== true) return { ok: false, dir, error: '交活失败：更新被拒', 细节: (r && r.violated_constraints) || null }
        // ② BC1：交活即释放——把对应实体上的 领-E<编号>:… 标签删掉（干完立刻能领下一条）；非 E 号不碰。
        if (/^E\d{6}$/.test(编号)) {
          const 号 = 编号.slice(1)
          for (const x of world.all()) {
            if (!x || x.removed) continue
            const xts = (x.tags || []).map(String)
            const 留 = xts.filter((t) => { const m = /^领[-－]\s*E(\d{6})[:：]/.exec(t); return !(m && m[1] === 号) })
            if (留.length === xts.length) continue
            const 收 = world.update(String(x.id), { tags: 留 })
            if (!收 || 收.success !== true) return { ok: false, dir, error: '交活成功但释放租约失败：更新被拒', 实体: String(x.id), 细节: (收 && 收.violated_constraints) || null }
          }
        }
        persistWireWorld(dir, world, mods.checkers && mods.checkers.runAll, a)
        // 2026-12-12（微观发展史）：交活顺手落一行历史档案（谁/工位/交了什么/结论），append-only。
        try {
          史写一单一行(dir, {
            ts: new Date().toISOString(),
            编号,
            助手: String((助手 && (作者署名 ? 作者署名(助手) : 助手.id)) || ''),
            工位: String(目标e.id),
            结论: 意见,
            世界版本: world.worldVersion(),
          })
        } catch (error) { /* 历史档案写失败不该挡交活本身 */ }
        // 生命周期：榜上 完- 超过 完保留 条就把最旧的压成一行 归档:。
        //   必须放在史写之后——排序靠史里的 ts，刚交的这条如果还没进史就会被当成"最旧"压掉。
        //   压完再各自落一次盘（前面的 persist 在归档之前就已经跑过了）。
        let 归档 = null
        try {
          归档 = 归档旧结论(world, 目标e, dir)
          if (归档) persistWireWorld(dir, world, mods.checkers && mods.checkers.runAll, a)
        } catch (error) { /* 归档失败不该挡交活 */ }
        // 2026-12-12（种子 L1003「对账越紧，假账越纯」）：只量只标不拦；量的是结论正文不是整条意见（编号带数字会把全部误判成可复算）。
        const 结论体 = 意见.replace(/^完[-－]\s*/, '').replace(/^[^:：]+[:：]?\s*/, '')
        const 可对账 = /\d/.test(结论体) || /(\.md|\.mjs|\.wu|\.js|\.jsonl|index\.js|:\d+|L\d+|第\d+行)/.test(结论体)
// 交活时目标工位报窗一条 报· 都没有 → 标 未交活。
        let 窗空警告 = null
        try {
          const 窗e = 报窗工位 ? world.get(String(报窗工位.id)) : null
          const 报数 = 窗e ? (窗e.tags || []).map(String).filter((t) => /^报[·:：]/.test(t)).length : 0
          if (报数 === 0) 窗空警告 = '未交活：该工位报窗里一条 报· 都没有（sf_报窗 也没写过）。结论已入 _工作史，但对面看不到一行摘要'
        } catch (error) { /* 数不出来就不标 */ }
        return { ok: true, dir, act: 是转单 ? '转单' : '交活', 记下: 完, 榜单: String(目标e.id), 史档: '_工作史.jsonl', ...(是转单 ? { 转单: true, 说明: '转单不算做完：那条 意· 仍留在队列里，队列数不变。真要它出箱，等接手的人交活。' } : {}), ...(出箱有效 ? { 出箱: 出箱有效 } : {}), ...(来源警告 ? { 警告: 来源警告 } : {}), ...(写域警告 ? { 写域警告 } : {}), ...(归档 ? { 归档 } : {}), ...(拒类计数 ? { 拒类累计: 拒类计数 } : {}), ...(窗空警告 ? { 未交活: 窗空警告 } : {}), ...(可对账 ? {} : { 只有断言: '不可对账：这条结论里既没有数也没有址，别人只能信。下次带个数或一个文件:行' }), ...(复算 ? { 复算 } : {}) }
      }
      // 【署名用作者自己给的名字，不再换成 id】2026-12-10 意见「作者名被自动换id」：
      //   自动注册的作者 id 是 assistant-<哈希>，写进标签后意见箱里没人看得懂是谁提的。
      //   作者实体建的时候带 tags:['助手', <名>]（ensureWireAuthor），这里把 <名> 取回来。
      //   名字里的 · 会打乱 意·名·类别·意见 的四段结构，换成 _；空名才退回 id。
      const 助手名 = 作者署名(助手)
      // gap2 B2 选型 A：任务实体是权威，榜标签是派生视图。领取/交活时把实体 自用 推到 2（做）/ 3（完）。
      //   实体不存在就静默跳过——不是所有单都建了实体，这一步不能挡住流程。
      const 同迁 = (编号, 码) => {
        if (!编号) return
        const e = world.get('任务-' + 编号)
        if (!e || e.removed) return
        const tags = (e.tags || []).map(String).filter((x) => !/^自用[:：]/.test(x))
        tags.push('自用:' + 码)
        world.update(String(e.id), { tags })
      }
      const tag = '意·' + 助手名 + '·' + 类别 + '·' + 意见
      // 【2026-12-15 lead9·把路修平：挂错实体的意见自动改投】
      //   现象：往 `子榜·工位N` 写 意· 也写得进去，但 ①排队数照算（sf_inbox 扫全世界）
      //   ②领不到（领取只查 plugin-audit）⟹ 队列数虚高，且那一条永远是孤儿。
      //   2026-12-15 实测：子榜·工位7 上挂着 2 条孤儿意见，只有我在工位实体上看得到。
      //   现在：目标不是 plugin-audit 时，自动改写到 plugin-audit，并在回执里点名叫住这次改投。
      //   不拒——拒掉会让写的人以为失败了，而它其实只是想提一条意见。
      let 目标实体 = 目标
      let 改投自 = null
      try {
        const 是意见池 = (id) => String(id) === 'plugin-audit'
        if (!是意见池(目标实体.id)) {
          const 池 = world.get('plugin-audit')
          if (池 && !池.removed) { 改投自 = String(目标实体.id); 目标实体 = 池 }
        }
      } catch (error) { /* 取不到池就按原目标写，不挡 */ }
      const 日标 = '日' + 意见短号(tag) + ':' + Math.floor(Date.now() / 1000)
      const tags = (目标实体.tags || []).map(String)
      if (tags.includes(tag)) {
        return {
          ok: true, dir, 跳过: '同一条意见已经在箱里（未处理数 ' + 未处理数(tags) + '）', 功能: String(目标实体.id), tag,
          ...(改投自 ? { 改投: { 原目标: 改投自, 实投: 'plugin-audit', 为什么: '意见只存 plugin-audit：写在别处的领不到，队列数也会虚高' } } : {}),
        }
      }
      tags.push(tag)
      if (!tags.includes(日标)) tags.push(日标)
      const rb = world.edit([{ op: 'update', id: String(目标实体.id), patch: { tags } }])
      if (!rb || rb.success !== true) {
        return { ok: false, dir, error: '写入被拒', 原因: (rb && rb.error_code) || 'unknown',
          细节: ((rb && rb.violated_constraints) || []).slice(0, 5) }
      }
      const saved = persistWireWorld(dir, world, mods.checkers && mods.checkers.runAll, a)
      return {
        ok: true, dir, 功能: String(目标实体.id), 助手: String(助手.id), 类别, 意见, tag,
        ...(改投自 ? { 改投: { 原目标: 改投自, 实投: 'plugin-audit', 为什么: '意见只存 plugin-audit：写在别处的领不到，队列数也会虚高' } } : {}),
        // 【报「缺」的时候顺手指路】2026-12-11 待办：AI 说「缺」往往是在要一个读侧能力，
        //   而套娃机制里读侧能力是可以现装的（subfeature），不说这句它会去写代码重造。
        ...(类别 === '缺' ? { 指向: '报「缺」多半是读侧需求 —— 先看能不能用 subfeature install 装一个子功能顶上，再考虑写代码' } : {}),
        ...(自动注册 ? { 报名: String(a['助手'] || '').trim(), 提示: '报名未命中已有作者，已自动注册为 ' + String(助手.id) } : {}),
        未处理数: 未处理数(tags), 全世界未处理: 全世界未处理数(world), 版本: world.worldVersion(),
        已存盘: saved && saved.ok ? true : (saved && saved.error) || false,
      }
    },
  })

  const disposeWireResolve = ctx.tools.register({
    name: 'wire_resolve',
    description: 'Resolve one open complaint (tag 意·...) by DELETING it: done items leave the box…',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: '世界存档目录，默认工作区' },
        功能: { type: 'string', description: '实体 id 或标签原文' },
        意见: { type: 'string', description: '未处理意见的片段（够区分即可）' },
        自签: { type: 'boolean', description: '确实是你的意见、你判定它不成立时才传 true；会留「自签·」痕迹，箱里仍可见' },
        强制: { type: 'boolean', description: '没有交活记录也要结（误提/重复/已修），会留痕 动作:结·未交；正常情况先交活再结' },
      },
      required: ['功能', '意见'],
    },
    output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
    async execute(args, exec) {
      const a = args || {}
      let dir = String(a.dir || '').trim()
      if (!dir) dir = wireWorldDir(ctx)
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }
      // 【身份闸】写入口第一行：只读世界硬拒（无参数可绕）；高危动词要 确认:true。
      const identityGate = assertWritable(dir, 'wire_resolve', a)
      if (identityGate) return identityGate
      let mods = null
      try {
        mods = {
          world: await import(wireModuleUrl('world.mjs')),
          checkers: await import(wireModuleUrl('checkers.mjs')),
        }
      } catch (error) {
        return { ok: false, error: 'wire modules failed to load: ' + ((error && error.message) || error) }
      }
      const world = placeWorldFor(dir, mods)
      const 目标 = resolveWireEntity(world, a['功能'])
      if (!目标) return { ok: false, dir, error: '功能 找不到（既不是 id，也不是任何实体的标签）' }
      const 片段 = String(a['意见'] || '').trim()
      if (!片段) return { ok: false, dir, error: '意见 片段不能为空' }
      const tags = (目标.tags || []).map(String)
      const hits = tags.filter((t) => t.startsWith('意·') && t.includes(片段))
      if (hits.length === 0) return { ok: false, dir, error: '没有匹配的未处理意见', 未处理数: 未处理数(tags), 全世界未处理: 全世界未处理数(world) }
      if (hits.length > 1) return { ok: false, dir, error: '匹配到 ' + hits.length + ' 条，给更长的片段', 命中: hits.slice(0, 5) }
      // 【自己不能结自己的单】2026-12-11 第9任（第②期第一件）：意见标签的格式是 意·<作者>·<类别>·<内容>，
      //   如果作者就是现在这个人，他没资格结掉它——今晚我自己提过一条「排序按占比不对」，然后自己 resolve 了，
      //   那就是自己发合格证。除非显式 自签:true：那样不删，改写为「自签·…」，箱里仍可见、日志里有痕迹。
      const 意见作者 = (() => {
        const seg = String(hits[0]).split('·')
        return seg.length >= 2 ? String(seg[1] || '').trim() : ''
      })()
      const 现在是谁 = String(actorOf(exec, dir) || '').trim()
      const 同一个人 = 同名(意见作者, 现在是谁)
      if (同一个人 && a['自签'] !== true) {
        return {
          ok: false, dir,
          error: '这是你自己提的意见，自己不能结自己的单',
          意见: hits[0], 作者: 意见作者, 现在是谁,
          怎么办: '让另一个助手来 resolve；确实要自己结，传 自签:true（不删，改写成「自签·…」留痕）',
        }
      }
      // 【和交接单一个逻辑】做完就删，不留在箱里；历史在追加式日志里，不在标签上。
      //   以前改写成 已修·… 会越积越多，箱里“未处理 0、已处理 7”自相矛盾。
      // 结＝连尾巴（领-E/完-E/日）一起清
      const 结号 = 意见短号(hits[0])
      // 只结不交＝没有签收：先要有 完-<同号> 或工作史交行；误提可传 强制:true 留痕结
      const 交过 = (() => {
        for (const e of world.all()) {
          if (!e || e.removed) continue
          for (const t of (e.tags || []).map(String)) {
            const m = /^完[-－]\s*([^:：]+)/.exec(t)
            if (m && 规整编号(m[1]) === 规整编号(结号)) return true
          }
        }
        try {
          const 行 = readFileSync(String(dir) + '/_工作史.jsonl', 'utf8').split(/\r?\n/).filter(Boolean)
          for (const l of 行) {
            try {
              const r = JSON.parse(l)
              if (!r) continue
              if (规整编号(r['编号']) !== 规整编号(结号)) continue
              const 动 = String(r['动作'] || (r['结论'] ? '交' : ''))
              if (/^(交|完)/.test(动)) return true
            } catch (error) { /* 坏行跳过 */ }
          }
        } catch (error) { /* 没史文件就只看标签 */ }
        return false
      })()
      if (!交过 && a['强制'] !== true) {
        return {
          ok: false, dir, 编号: 结号, 意见: hits[0],
          error: '这条意见没有交活记录（完-' + 结号 + ' 或工作史里的交行）',
          怎么办: '先 wire_complain {意见:"完-' + 结号 + ':<结论带数或址>"} 交活，再结；确属误提/重复，传 强制:true 结掉并留痕',
        }
      }
      const 未交结 = !交过
      const 同号尾巴 = new RegExp('^(领|完|日)[-－]?\\s*' + 结号 + '[:：]')
      const next = 同一个人
        ? tags.map((t) => (t === hits[0] ? '自签·' + t : t))
        : tags.filter((t) => t !== hits[0] && !同号尾巴.test(String(t)))
      const 清掉的尾巴 = tags.filter((t) => String(t) !== hits[0] && 同号尾巴.test(String(t)))
      const rb = world.edit([{ op: 'update', id: String(目标.id), patch: { tags: next } }])
      if (!rb || rb.success !== true) {
        return { ok: false, dir, error: '写入被拒', 原因: (rb && rb.error_code) || 'unknown' }
      }
      const saved = persistWireWorld(dir, world, mods.checkers && mods.checkers.runAll, a)
      // ① BD1：结一条就落痕——只有真删（不是自签改写）且已落盘时才记，免得史里写"结了"而世界没变。
      if (!同一个人 && saved && saved.ok === true) {
        try {
          appendFileSync(String(dir) + '/_工作史.jsonl', JSON.stringify({
            ts: new Date().toISOString(), 动作: 未交结 ? '结·未交' : '结', 实体: String(目标.id), 片段,
            编号: 结号,
            ...(清掉的尾巴.length ? { 清掉尾巴: 清掉的尾巴.length } : {}),
            时间: new Date().toISOString(), 助手: 现在是谁,
          }) + '\n', 'utf8')
        } catch (error) { /* 史写失败不挡结单 */ }
      }
      // 【回执不许说假话】2026-12-11 探针现场：自签那条其实只是改写成「自签·…」，回执却写「已删」。
      //   留下的人和读日志的人会以为它消失了 —— 而它还在箱里。两种结果分开说。
      return 同一个人
        ? {
            ok: true, dir, 功能: String(目标.id), 已自签: hits[0],
            改成: '自签·' + hits[0],
            说明: '没删：它是你自己提的，改写成了「自签·…」，箱里仍看得见，日志里也留着。',
            本实体剩余: 未处理数(next), 全世界剩余: 全世界未处理数(world), 版本: world.worldVersion(),
            已存盘: saved && saved.ok ? true : (saved && saved.error) || false,
          }
        : {
            ok: true, dir, 功能: String(目标.id), 已删: hits[0],
// 本实体剩余 / 全世界剩余 分开报，别只给一个「未处理数」让人误读成全世界。
            本实体剩余: 未处理数(next),
            全世界剩余: 全世界未处理数(world),
            ...(未交结 ? { 未交: true, 提示: '这条没有交活记录就结了（强制），工作史记成 结·未交' } : {}),
            版本: world.worldVersion(),
            已存盘: saved && saved.ok ? true : (saved && saved.error) || false,
          }
    },
  })

  // ── 单实体入册（2026-12-10）：给"非知识对象"（插件坞）一个落点，不走全量 place ──
  const disposeWireAdd = ctx.tools.register({
    name: 'wire_add',
    description: 'Add ONE entity directly to the world for a directory, without re-placing the kno…',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: '世界存档目录，默认工作区' },
        id: { type: 'string', description: '实体 id（如 plugin-links）' },
        type: { type: 'string', description: '类型（知识段是 section；插件坞用 plugin）' },
        bbox: { type: 'array', items: { type: 'number' }, description: '[x,y,z,w,h,d]，格坐标；w/d 2..6、h 2..24' },
        material: { type: 'number', description: '材质号（47 = 金色）' },
        anchored: { type: 'boolean', description: '悬空实体必须 anchored:true，否则过不了规则' },
        tags: { type: 'array', items: { type: 'string' } },
        links: { type: 'array', description: '可选，[{to,kind}]' },
        阵列: {
          type: 'object',
          description: '2026-12-12：一次铺一整片格子（格场形态）。{列,行,间距,起点:[x,z],标签:[…],初值:[…],前缀}；每个实体 id=前缀-行-列。铺完只回…',
        },
        复制: { type: 'string', description: '2026-12-12：给源实体 id 即整份克隆（几何字段与标签全带，含 程序码: ⟹ 复制即带行为），bbox 沿 z 挪 10 格；新 id 仍由 id 给' },
        正文: { type: 'string', description: '可选：实体正文全文。写入世界 blob 库 _blobs/<sha256>.txt，实体只记 body_hash（不进 tags、不进 delta 快照）' },
      },
      required: ['id', 'type', 'bbox', 'material', 'anchored'],
    },
    output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
    async execute(args, exec) {
      const a = args || {}
      let dir = String(a.dir || '').trim()
      if (!dir) dir = wireWorldDir(ctx)
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }
      // 【身份闸】写入口第一行：只读世界硬拒（无参数可绕）；高危动词要 确认:true。
      const identityGate = assertWritable(dir, 'wire_add', a)
      if (identityGate) return identityGate
      let mods = null
      try {
        mods = {
          world: await import(wireModuleUrl('world.mjs')),
          checkers: await import(wireModuleUrl('checkers.mjs')),
          extract: await import(wireModuleUrl('extract.mjs')),
        }
      } catch (error) {
        return { ok: false, error: 'wire modules failed to load: ' + ((error && error.message) || error) }
      }
      const world = placeWorldFor(dir, mods)
      // 2026-12-12 12号（铺格）：一格一实体是格场的形态，但一个个 wire_add 铺 100 格＝100 次调用。
      //   阵列 一次铺完，只回个数与前三条 id。写世界仍逐个走 world.add，规则照跑。
      if (a.阵列 && typeof a.阵列 === 'object') {
        const 列 = Math.max(1, Math.min(60, Math.trunc(Number(a.阵列.列) || 1)))
        const 行 = Math.max(1, Math.min(60, Math.trunc(Number(a.阵列.行) || 1)))
        const 距 = Number.isFinite(Number(a.阵列.间距)) ? Number(a.阵列.间距) : 10
        const 起 = Array.isArray(a.阵列.起点) ? a.阵列.起点.map(Number) : [460, 900]
        const 底标签 = (Array.isArray(a.阵列.标签) ? a.阵列.标签 : (Array.isArray(a.tags) ? a.tags : [])).map(String)
        const 值 = Array.isArray(a.阵列.初值) ? a.阵列.初值.map(Number) : []
        const 前缀 = String(a.阵列.前缀 || a.id || '阵').trim()
        let 成 = 0
        const 首 = []
        const 拒 = []
        for (let r0 = 0; r0 < 行; r0++) {
          for (let c0 = 0; c0 < 列; c0++) {
            const nid = 前缀 + '-' + r0 + '-' + c0
            const 旧 = world.get(nid)
            if (旧 && !旧.removed) { 拒.push({ id: nid, 原因: 'id 已存在' }); continue }
            const 标签 = [...底标签]
            if (值.length) 标签.push('自用:' + (值[(r0 * 列 + c0) % 值.length] ?? 0))
            const rr = world.add({
              id: nid, type: String(a.type || 'section'),
              bbox: [起[0] + c0 * 距, 0, 起[1] + r0 * 距, 2, 2, 2],
              material: Number.isFinite(Number(a.material)) ? Number(a.material) : 47,
              anchored: true, tags: 标签, links: [],
            })
            if (rr && rr.success === true) { 成 += 1; if (首.length < 3) 首.push(nid) }
            else 拒.push({ id: nid, 原因: (rr && rr.error_code) || 'unknown', message: (rr && rr.message) || null })
          }
        }
        const 存r = persistWireWorld(dir, world, mods.checkers && mods.checkers.runAll, a)
        return {
          ok: 拒.length === 0, dir, act: '阵列', 成, 拒数: 拒.length, 首,
          ...(拒.length ? { 被拒: 拒.slice(0, 5) } : {}),
          世界版本: world.worldVersion(), 已存盘: 存r && 存r.ok !== false,
        }
      }
      // 2026-12-12 T8 复制：给 复制:"<源id>" 整份克隆（几何/标签/程序码全带），bbox 沿 z 挪 10 格，标签加 复制自:<源id>。
      if (a.复制) {
        const 源 = world.get(String(a.复制).trim())
        if (!源 || 源.removed) return { ok: false, dir, error: '找不到要复制的实体: ' + a.复制 }
        const 新id = String(a.id || '').trim()
        if (!新id) return { ok: false, dir, error: '复制 要给 id（新实体名）' }
        const 已有 = world.get(新id)
        if (已有 && !已有.removed) return { ok: false, dir, error: 'id 已存在：' + 新id + '（换个新 id）' }
        const 源盒 = Array.isArray(源.bbox) ? 源.bbox.slice() : [0, 0, 0, 2, 2, 2]
        const rr = world.add({
          id: 新id,
          type: String(a.type || 源.type || 'section'),
          bbox: [源盒[0], 源盒[1], 源盒[2] + 10, 源盒[3], 源盒[4], 源盒[5]],
          material: Number.isFinite(Number(a.material)) ? Number(a.material) : (源.material ?? 47),
          anchored: 源.anchored !== false,
          tags: [...(源.tags || []).map(String), '复制自:' + 源.id],
          links: [],
          vertices: 源.vertices || [], edges: 源.edges || [], faces: 源.faces || [],
          ...(源.body_hash ? { body_hash: 源.body_hash } : {}),
        })
        if (!rr || rr.success !== true) {
          return {
            ok: false, dir, error: '复制被拒', 原因: (rr && rr.error_code) || 'unknown',
            message: (rr && rr.message) || null,
          }
        }
        const 存c = persistWireWorld(dir, world, mods.checkers && mods.checkers.runAll, a)
        return {
          ok: true, dir, act: '复制', 源: 源.id, 新: 新id,
          带字段: { vertices: (源.vertices || []).length, edges: (源.edges || []).length, faces: (源.faces || []).length },
          带程序码: (源.tags || []).map(String).some((t) => /^程序码\s*[:：]/.test(t)),
          世界版本: world.worldVersion(), 已存盘: 存c && 存c.ok !== false,
        }
      }
      const id = String(a.id || '').trim()
      if (!id) return { ok: false, dir, error: 'id 不能为空' }
      try { if (typeof world.setActor === 'function') world.setActor(actorOf(exec, dir)) } catch (error) { void error }
      const old = world.get(id)
      if (old && !old.removed) return { ok: false, dir, error: 'id 已存在：' + id + '（要改请用 wire_update）' }
      const bbox = Array.isArray(a.bbox) ? a.bbox.map(Number) : null
      if (!bbox || bbox.length !== 6 || bbox.some((n) => !Number.isFinite(n))) {
        return { ok: false, dir, error: 'bbox 必须是 6 个数字' }
      }
      let 正文hash = null
      if (typeof a['正文'] === 'string') {
        try { 正文hash = putBlob(a['正文']).hash } catch (error) { return { ok: false, dir, error: '正文 blob 写入失败：' + ((error && error.message) || error) } }
      }
      const r = world.add({
        id,
        type: String(a.type || 'plugin'),
        bbox,
        material: Number.isFinite(Number(a.material)) ? Number(a.material) : 47,
        anchored: a.anchored !== false,
        tags: Array.isArray(a.tags) ? a.tags.map(String) : [],
        links: Array.isArray(a.links) ? a.links : [],
        ...(正文hash ? { body_hash: 正文hash } : {}),
      })
      if (!r || r.success !== true) {
        const 因 = (r && r.error_code) || 'unknown'
        const 原话 = (r && r.message) || ''
        const 标签违规 = 因 === 'bad_tag'
        const 怎么办 = 标签违规
          ? '标签值里不能有半角逗号 ,（或竖线 |）：把半角逗号换成全角「，」，或改走多标签——拆成 tags 数组里的多条（一条一个标签）。存储用半角逗号 join 标签，所以不能直接放行半角逗号。'
          : null
        return {
          ok: false, dir, error: '入册被拒', 原因: 因,
          ...(原话 ? { message: 原话 } : {}),
          ...(怎么办 ? { 怎么办, 提示: 怎么办 } : {}),
          细节: ((r && r.violated_constraints) || []).slice(0, 5),
        }
      }
      regrowByInDegree(world, mods.extract)
      const saved = persistWireWorld(dir, world, mods.checkers && mods.checkers.runAll, a)
      return {
        ok: true, dir, id, 世界版本: world.worldVersion(), checksum: world.checksum(),
        已存盘: saved && saved.ok ? true : (saved && saved.error) || false,
        ...(正文hash ? { body_hash: 正文hash } : {}),
      }
    },
  })

  async function wireComplaintBoardExecute(args, exec) {
      const a = args || {}
      let dir = String(a.dir || '').trim()
      if (!dir) dir = wireWorldDir(ctx)
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }
      let mods = null
      try {
        mods = {
          world: await import(wireModuleUrl('world.mjs')),
          extract: await import(wireModuleUrl('extract.mjs')),
        }
      } catch (error) {
        return { ok: false, error: 'wire modules failed to load: ' + ((error && error.message) || error) }
      }
      const world = placeWorldFor(dir, mods)
      const all = (world.list() || []).filter((e) => e && !e.removed)
      let 名表 = new Map()
      try { 名表 = new Map(mods.extract.extractFromDir(dir).map((e) => [String(e.id), String(e.title || '')])) } catch (error) { 名表 = new Map() }
      const 意 = []
      const 修 = []
      // 【2026-12-13 lead7】在办过滤：领-E 租约还活着的意见不进队列，与 sf_意见箱（features/inbox.mjs:79-89）同口径。
      //   原来这里只收 意·，于是开工第一条 wire complaints 永远比真队列长——看的人以为没人动，接着重复领。
      const 活租号 = new Set()
      for (const e of all) {
        for (const t of (e.tags || []).map(String)) {
          const L = 租约解析(t)
          if (L && /^E\d{6}$/.test(L.编号) && L.截止 * 1000 > Date.now()) 活租号.add(L.编号)
        }
      }
      let 在办 = 0
      for (const e of all) {
        const ts2 = (e.tags || []).map(String)
// 意见箱「名」没有 md 标题时用实体 id，不回退到首标签（那样所有意见同名）。
        const 名2 = 名表.get(String(e.id)) || null
        for (const t of ts2) {
          if (t.startsWith('意·')) {
            if (活租号.has(意见短号(t))) { 在办 += 1; continue }
            意.push({ 实体: String(e.id), 名: 名2 || String(e.id), 板首标签: ts2[0] || '', 标签: t })
          } else if (t.startsWith('已修·') || t.startsWith('不做·')) 修.push({ 实体: String(e.id), 名: 名2 || String(e.id), 标签: t })
        }
      }
      const n = Number(a.limit) > 0 ? Math.trunc(Number(a.limit)) : 3
      if (!意.length) {
        return {
          ok: true, dir, 未处理数: 0, 在办, 首: [],
          空箱: 修.length
            ? '未处理清零：已处理 ' + 修.length + ' 条'
            : '没意见：世界里有 ' + all.length + ' 个实体、' + all.reduce((s, e) => s + ((e.links || []).length), 0) + ' 条链，均无 意· 标签',
          已处理: 修.length, 已处理首: 修.slice(0, n),
        }
      }
      return { ok: true, dir, 未处理数: 意.length, 在办, 首: 意.slice(0, n), 已处理: 修.length, 已处理首: 修.slice(0, n) }
  }

  // ── 作者注册：一个调用拿到“我是谁”，之后才能点赞/提意见 ─────────────
  const disposeWireRegister = ctx.tools.register({
    name: 'wire_register',
    description: 'Register an author (assistant) entity in ONE call, so it can like/complain after…',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: '世界存档目录，默认工作区' },
        名: { type: 'string', description: '作者名（会作为 助手 标签）' },
      },
      required: [],
    },
    output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
    async execute(args, exec) {
      const a = args || {}
      let dir = String(a.dir || '').trim()
      if (!dir) dir = wireWorldDir(ctx)
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }
      // 【身份闸】写入口第一行：只读世界硬拒（无参数可绕）；高危动词要 确认:true。
      const identityGate = assertWritable(dir, 'wire_register', a)
      if (identityGate) return identityGate
      // 不填名字也能注册：按会话 id 稳定派一个中文名（同一会话永远是同一个名字）。
      const 名 = String(a['名'] || '').trim()
        || 临时名(String((exec && exec.agent && exec.agent.id) || ''))
      let mods = null
      try {
        mods = {
          world: await import(wireModuleUrl('world.mjs')),
          checkers: await import(wireModuleUrl('checkers.mjs')),
          extract: await import(wireModuleUrl('extract.mjs')),
        }
      } catch (error) {
        return { ok: false, error: 'wire modules failed to load: ' + ((error && error.message) || error) }
      }
      const world = placeWorldFor(dir, mods)
      const all = (world.list() || []).filter((e) => e && !e.removed)
      // 【助手名额 300】2026-12-11 口径：世界最多留 300 位助手实体，满了不自动顶人。
      //   自动顶人会把老助手身上的 `赞` 链与 `评·/意·` 署名一起打断（今晚刚修好"追到人"），
      //   所以满额时**拒绝新注册**并把该清谁指出来——清不清由人定，工具不替人做减法。
      const 助手助手 = all.filter((e) => String(e.type) === 'assistant')
      const 助手上限 = 300
      let 顶掉了 = null
      if (助手助手.length >= 助手上限) {
        // 【自动顶掉】2026-12-11 用户定：满 300 就顶掉最老的，不必再追到那么远的人。
        //   先挑"干净"的（无链 / 无被引用 / 无 评·意· 署名），干净的一个都没有再退而求其次删最老那条。
        //   顶掉 = 墓碑（不是硬删），碑文仍在墓园里，只是不再是活实体。
        const 干净 = 助手助手.filter((e) => {
          const 有链 = (e.links || []).length > 0
          const 被引 = all.some((x) => x.id !== e.id && (x.links || []).some((l) => String(l && l.to) === String(e.id)))
          const 有署名 = (e.tags || []).map(String).some((t) => t.startsWith('评·') || t.startsWith('意·'))
          return !有链 && !被引 && !有署名
        })
        const 池 = 干净.length ? 干净 : 助手助手
        const 最老 = 池.slice().sort((a, b) => String(a.updated_at || '').localeCompare(String(b.updated_at || '')))[0]
        if (最老) {
          const rr = world.remove(String(最老.id), { force: true })
          顶掉了 = { id: String(最老.id), 干净: 干净.length > 0, 成功: !!(rr && rr.success === true) }
        }
      }
      const 已有 = all.find((e) => String(e.type) === 'assistant' && (e.tags || []).map(String).includes(名))
      // 【登记会话 → 名字】2026-12-11：actor 从此能分清是哪一个会话（host 给的 exec.agent.id）。
      //   没有这张表，两个助手共用一个 _当前作者.json，日志里查不出谁删的。
      let 会话记了 = false
      try {
        const sid = String((exec && exec.agent && exec.agent.id) || '').trim()
        if (sid) 会话记了 = 记作者(dir, sid, String(已有 ? 已有.id : 名))
      } catch (error) { void error }
      if (已有) {
        // 重名注册 = 换到它名下（交接时下一任直接 wire_register 自己的名字即可）
        try { if (typeof world.setActor === 'function') world.setActor(String(已有.id)) } catch (error) { void error }
        let 记账 = true
        try { writeFileSync(join(dir, WIRE_AUTHOR_FILE), JSON.stringify({ 作者: String(已有.id), 名, 时: new Date().toISOString() }), 'utf8') } catch (error) { 记账 = false }
        return { ok: true, dir, id: String(已有.id), 名, 已有: true, 助手数: 助手助手.length + '/' + 助手上限, 当前作者: 记账 ? String(已有.id) : '写 ' + WIRE_AUTHOR_FILE + ' 失败', 会话表: 会话记了 === true ? '已记' : String(会话记了) }
      }
      // 【中文 id】2026-12-11 用户的原话：「我说的就是这个代号啊就这玩意儿 assistant-2448ca2f」。
      //   哈希 id 给人看等于没有名字：日志 actor、意见箱署名、墓志铭全是一串十六进制。
      //   改成 `助手·<中文名>`：名字是标签，也是 id，两个地方看到的是同一句话。
      //   撞名才补数字（世界不支持复活墓碑，所以墓碑也要算撞）。
      let id = '助手·' + 名
      if (world.get(id)) id = id + '·' + (Date.now() % 1000).toString().padStart(3, '0')
      // 先换 actor 再 add：这样「注册」这条 delta 就记在新作者名下，而不是上一位。
      try { if (typeof world.setActor === 'function') world.setActor(id) } catch (error) { void error }
      const r = world.add({
        id, type: 'assistant', bbox: 助手落点(world), material: 35, anchored: true,
        tags: ['助手', 名], links: [],
      })
      if (!r || r.success !== true) {
        return { ok: false, dir, error: '注册被拒', 原因: (r && r.error_code) || 'unknown', ...(顶掉了 ? { 顶掉: 顶掉了 } : {}) }
      }
      regrowByInDegree(world, mods.extract)
      const saved = persistWireWorld(dir, world, mods.checkers && mods.checkers.runAll, a)
      let 记账 = true
      try { writeFileSync(join(dir, WIRE_AUTHOR_FILE), JSON.stringify({ 作者: id, 名, 时: new Date().toISOString() }), 'utf8') } catch (error) { 记账 = false }
      return {
        ok: true, dir, id, 名, 版本: world.worldVersion(),
        助手数: (助手助手.length + 1) + '/' + 助手上限,
        ...(顶掉了 ? { 顶掉: 顶掉了 } : {}),
        当前作者: 记账 ? id : '写 ' + WIRE_AUTHOR_FILE + ' 失败',
        提示: 记账 ? '此后这个世界的写入都记在这个 id 名下（换人再 wire_register 一次）' : null,
        已存盘: saved && saved.ok ? true : (saved && saved.error) || false,
      }
    },
  })

  // ── 商店预置（2026-12-10）：只读视图；实体赞到 10 由 wire_like 自动打 `商品` 标签 ──
  async function wireShopExecute(args, exec) {
      const a = args || {}
      let dir = String(a.dir || '').trim()
      if (!dir) dir = wireWorldDir(ctx)
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }
      let mods = null
      try {
        mods = {
          world: await import(wireModuleUrl('world.mjs')),
          extract: await import(wireModuleUrl('extract.mjs')),
        }
      } catch (error) {
        return { ok: false, error: 'wire modules failed to load: ' + ((error && error.message) || error) }
      }
      const world = placeWorldFor(dir, mods)
      const all = (world.list() || []).filter((e) => e && !e.removed)
      let 名表 = new Map()
      try { 名表 = new Map(mods.extract.extractFromDir(dir).map((e) => [String(e.id), String(e.title || '')])) } catch (error) { 名表 = new Map() }
      const 赞数 = (eid) => {
        let n = 0
        for (const x of all) {
          for (const l of (x.links || [])) {
            if (String(l.to != null ? l.to : l[0]) !== String(eid)) continue
            const k = String(l.kind != null ? l.kind : '')
            if (k === '赞') n += 1
            else if (k === '赞+') n += 2
          }
        }
        return n
      }
      const rows = all.filter((e) => (e.tags || []).map(String).includes('商品')).map((e) => {
        const ts = (e.tags || []).map(String)
        // 格：没有坐标词表时用 bbox 的粗格（40 格一格）当分格键 —— 分格榜要的是
        //   「别让一个街区垄断全榜」，粗格也能做到这件事；没有 bbox 就不分格。
        let 格 = '未分格'
        if (Array.isArray(e.bbox) && e.bbox.length >= 3) {
          const x = Number(e.bbox[0]) || 0
          const z = Number(e.bbox[2]) || 0
          格 = `${Math.floor(x / 40)}/${Math.floor(z / 40)}`
        }
        return {
          id: String(e.id),
          名: String(名表.get(String(e.id)) || ts[0] || e.id),
          赞数: 赞数(e.id),
          // 建于：实体自带的时间字段能解析就用，解析不了就交给 rankShop 走 降级 口径（不猜）
          建于: e.updated_at != null ? e.updated_at : (e.created_at != null ? e.created_at : null),
          格,
          评: ts.filter((t) => t.startsWith('评·')).length,
          未处理: ts.filter((t) => t.startsWith('意·')).length,
        }
      })
      // 【反头部排序】判据见 创世大陆-交接/知识显形模块/商店·反头部规则.md
      //   排序不改赞数（赞是事实），只改怎么排：时间衰减 / 边际递减 / 探索位 / 分格榜。
      let 参数原文 = null
      try { 参数原文 = JSON.parse(readFileSync(join(dir, '_商店参数.json'), 'utf8')) } catch (error) { 参数原文 = null }
      const { params: 商店参数, 来源: 参数来源 } = readParams(参数原文)
      const n = Number(a.limit) > 0 ? Math.trunc(Number(a.limit)) : 商店参数.榜长
      const ranked = rankShop(rows, { ...商店参数, 榜长: n }, Date.now())
      return {
        ok: true,
        dir,
        件数: rows.length,
        商品: ranked.榜,
        分格: ranked.分格,
        探索位: ranked.探索位,
        未上榜: ranked.未上榜,
        口径: ranked.口径,
        参数来源,
        说明: '阈值=10 赞；商品标签由 wire_like 自动打。排序按《商店·反头部规则》：时间衰减+边际递减+探索位+分格榜，不是历史总赞 Top N。赞数本身不被排序改动。',
      }
  }

  const disposeSubfeature = ctx.tools.register({
    name: 'subfeature',
    description: 'Install / list / remove a sub-feature at runtime.',
    parameters: {
      type: 'object',
      properties: {
        act: { type: 'string', enum: ['install', 'list', 'remove'], description: '装 / 列 / 卸' },
        名: { type: 'string', description: '子功能名（小写字母数字下划线）' },
        模块: { type: 'string', description: '装真模块时给 features/ 下的文件名，如 links.mjs' },
        说明: { type: 'string', description: '这个子功能干什么' },
        回显: { type: 'string', description: '演示模式下 sf_<名> 原样返回的文本' },
      },
      required: ['act'],
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      const act = String(a.act || 'list')
      const 名 = String(a['名'] || '').trim()
      const rows = () => [...SUBFEATURES.entries()].map(([k, v]) => ({ 名: k, 状态: v.fiber ? 'ok' : 'missing', 说明: v.desc || '' }))

      // 功能账：装了什么、卸了什么，都要留痕。卸载后状态记 missing，声明不删（C6）。
      // 和 wu-memory.json / wire-violations.json 放一起，属于"插件自己的账"，不进世界。
      const record = (patch) => {
        try {
          const f = join(homedir(), '.dsh', 'wire-features.json')
          let all = {}
          try { all = JSON.parse(readFileSync(f, 'utf8')) || {} } catch (error) { /* 首次没有 */ }
          // 【ok 就清掉 missingKind】失败行留下的 missingKind 会一路跟着成功行跑（prober2 报的脏字段）。
          const 旧 = { ...(all[名] || {}) }
          if (patch && patch['状态'] === 'ok') delete 旧.missingKind
          all[名] = { ...旧, ...patch, at: new Date().toISOString() }
          writeFileSync(f, JSON.stringify(all, null, 2) + '\n', 'utf8')
          lastLedgerError = null
        } catch (error) {
          // 装/卸返回里的 `记账失败` 读的是 lastLedgerError，而此前只有 writeLedger 会设它：
          // record 写失败被静默吞掉 ⟹ 该字段在 install/remove 路径上永远是空。
          // 实测 2026-12-09：账本设只读后 `remove links` 返回 ok:true 且无 记账失败，账本 mtime 未变。
          lastLedgerError = String((error && error.message) || error)
        }
      }
      // 【清死行】账本里 error/missing 的旧行永不清理（prober 实测），但"声明要留着"（C6）——
      //   所以只清两类：① 状态不是 ok；② 内存里也没有（真的不在了）。
      //   默认只报不删：传 确认:true 才真写。
      if (act === 'prune') {
        let 账本 = {}
        try { 账本 = JSON.parse(readFileSync(join(homedir(), '.dsh', 'wire-features.json'), 'utf8')) || {} } catch (error) { 账本 = {} }
        const 内存名 = new Set(rows().map((r) => r.名))
        const 将删 = Object.keys(账本).filter((n) => {
          const st = 账本[n] && 账本[n].状态
          return !内存名.has(n) && st && st !== 'ok'
        })
        if (a['确认'] !== true) return { ok: true, 将删, 条数: 将删.length, 注: '默认只报不删；确认:true 才真写' }
        for (const n of 将删) delete 账本[n]
        try {
          writeFileSync(join(homedir(), '.dsh', 'wire-features.json'), JSON.stringify(账本, null, 2) + '\n', 'utf8')
          return { ok: true, 已删: 将删, 条数: 将删.length, 剩余: Object.keys(账本).length }
        } catch (error) {
          return { ok: false, error: '写账本失败: ' + String((error && error.message) || error) }
        }
      }
      if (act === 'list') return { ok: true, 已装: rows().length, 清单: rows() }
      // 【三份对账】内存表 / 家目录账本 / 世界内 功能 实体，本来就该一致。
      //   2026-12-10 prober 实测：账本 10 键、list 只回 4 键，error 行永不清理，也没有任何工具能看见。
      //   这一条只列差异，不修 —— 修要人决定（哪些是僵尸、哪些该清）。
      if (act === 'audit') {
        const 内存名 = rows().map((r) => r.名)
        let 账本 = {}
        try { 账本 = JSON.parse(readFileSync(join(homedir(), '.dsh', 'wire-features.json'), 'utf8')) || {} } catch (error) { 账本 = {} }
        const 账本名 = Object.keys(账本)
        // 【内部行分开】账本里混着 _selfcheck 这类自检行（prober 报：它和真功能抢命名空间）。
        //   这里按前缀 `_` 划开：真功能对账只看非 `_` 的，内部行单独报，不制造假差异。
        const 内部行 = 账本名.filter((n) => n.startsWith('_'))
        const 真账本名 = 账本名.filter((n) => !n.startsWith('_'))
        let 世界 = []
        try {
          const wdir = String(a.dir || '').trim() || wireWorldDir(ctx)
          const wm = { world: await import(wireModuleUrl('world.mjs')) }
          const w = placeWorldFor(wdir, wm)
          世界 = (w.all() || []).filter((e) => String(e.id).startsWith('功能·')).map((e) => {
            const ts = (e.tags || []).map(String)
            return { 名: String(e.id).replace(/^功能·/, ''), 现役: ts.includes('状态·现役') && !ts.includes('状态·已卸'), 已卸: ts.includes('状态·已卸') }
          })
        } catch (error) { 世界 = [] }
        // 【·补 是同一份账】墓碑占着老名字时 noteFeatureEntity 会建 `功能·<名>·补`，
        //   对账时必须把它当 `<名>` 看，否则每次都会报「世界有账本无：links·补」这种假差。
        const 世界名 = 世界.map((x) => String(x.名).replace(/·补$/, ''))
        // 【半挂】2026-12-11 作者实测：子功能列表显示 ok、兄弟工具也在，只有一条工具静默缺失
        //   （wire_ask）。重载插件修不了 —— 因为恢复时同一个模块被重复装载，旧注册遮蔽了新注册。
        //   三份账（内存/账本/世界）全对得上，但工具表里少一条：这是第四份账，必须单独对。
        //   判据：账本里记的每个工具名，此刻都得在工具表里；缺了就是半挂，必须 remove + install。
        const 半挂 = {}
        for (const n of 真账本名) {
          // 只对「状态 ok」的行查：已卸的行工具本来就不该在表里，算进半挂就是误报
          // （实测：roprobe 已 remove，仍被列进半挂 —— 那会让真半挂淹在噪声里）。
          if (!账本[n] || String(账本[n].状态) !== 'ok') continue
          const 具 = Array.isArray(账本[n] && 账本[n].工具) ? 账本[n].工具 : []
          const 缺 = 具.filter((t) => !ctx.tools.get(String(t)))
          if (缺.length) 半挂[n] = 缺
        }
        return {
          ok: true,
          内存: 内存名,
          账本: 真账本名,
          内部行,
          世界: 世界名,
          只在内存: 内存名.filter((n) => !真账本名.includes(n)),
          只在账本: 真账本名.filter((n) => !内存名.includes(n)),
          账本非ok: 真账本名.filter((n) => 账本[n] && 账本[n].状态 && 账本[n].状态 !== 'ok'),
          世界有账本无: 世界名.filter((n) => !真账本名.includes(n)),
          // 【内存有但世界无】prober2 实测：自动恢复的 4 个功能世界里一条 功能· 都没有，
          //   而旧的 audit 还报"一致"——因为它没有这一栏。缺栏 = 假一致。
          内存有世界无: 内存名.filter((n) => !世界名.includes(n)),
          现役但内存没有: 世界.filter((x) => x.现役 && !内存名.includes(String(x.名).replace(/·补$/, ''))).map((x) => x.名),
          已卸但内存还有: 世界.filter((x) => x.已卸 && 内存名.includes(String(x.名).replace(/·补$/, ''))).map((x) => x.名),
          半挂: Object.keys(半挂).length ? 半挂 : [],
          ...(Object.keys(半挂).length ? { 半挂怎么办: '这些功能的工具没进表：重载插件修不了（恢复会重复装载、被旧注册遮蔽），必须 subfeature remove 再 install' } : {}),
          判据: '上面五栏（只在内存 / 只在账本 / 账本非ok / 世界有账本无 / 内存有世界无）都为空、且 半挂 为空 = 四份账一致',
        }
      }
      if (!名) return { ok: false, error: '给 名' }
      if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(名)) return { ok: false, error: '名 只能用小写字母/数字/下划线/横线，≤32' }

      if (act === 'install') {
        if (SUBFEATURES.has(名)) return { ok: false, error: '已经装过了', 名 }
        const rel = String(a['模块'] || '').trim()
        const echo = String(a['回显'] ?? ('sf_' + 名 + ' 在跑'))
        const desc = String(a['说明'] || ('子功能 ' + 名))
        let fiber = null
        try {
          if (rel) {
            // 装载与验生效都在 loadAndRegister 里（和重启恢复共用同一份，别各写一遍）。
            const got = await loadAndRegister(rel)
            SUBFEATURES.set(名, { fiber: got.fiber, desc: desc + '（模块 ' + rel + '）' })
            record({
              状态: 'ok', 模块: rel, 说明: desc,
              版本: got.version,
              工具: got.tools.map((t) => t.name),
            })
            // 【进世界】子功能也要落在账本上（可数、可赞、后任读得到），不只是写在家目录的 json 里。
            let 功能 = null
            try {
              const wdir = String(a.dir || '').trim() || wireWorldDir(ctx)
              const wm = { world: await import(wireModuleUrl('world.mjs')), checkers: await import(wireModuleUrl('checkers.mjs')) }
              功能 = noteFeatureEntity(wdir, wm, 名, desc, got.tools.map((t) => t.name), rel)
            } catch (error) { 功能 = { ok: false, error: String((error && error.message) || error) } }
            return {
              ok: true, 装了: 名, 模块: rel, 版本: got.version, 工具: got.tools.map((t) => t.name), 功能条目: 功能,
              // 【别把记账失败藏起来】2026-12-10 prober 报：功能实体写失败仍返回 ok:true，失败只在 功能条目.ok 里。
              //   子功能能用是事实，但"世界里的功能数 +1"这条验收就是假的 —— 必须顶到回执上。
              ...(功能 && 功能.ok === false ? { 警告: '子功能已装上，但世界里的 功能 条目没写成：' + String(功能.error || 'unknown') + '（靠"功能数+1"做的验收这次不成立）' } : {}),
              ...ledgerNote(),
            }
          }
          // 演示模式：一个空插件占住 fiber，工具注册在 inner ctx 上。
          fiber = ctx.plugin((inner) => {
            inner.tools.register({
              name: 'sf_' + 名,
              description: desc,
              parameters: { type: 'object', properties: { 参数: { type: 'string', description: '任意文本，原样回显' } } },
              output: { schema: { type: 'object' }, render: (x, v) => [{ type: 'text', text: JSON.stringify(v) }] },
              async execute(b) {
                return { ok: true, 子功能: 名, 回显: echo, 收到: String((b && b['参数']) || '') }
              },
            })
          })
          await new Promise((r2) => setTimeout(r2, 0))
          SUBFEATURES.set(名, { fiber, desc })
          record({ 状态: 'ok', 说明: desc, 工具: ['sf_' + 名] })
          let 功能 = null
          try {
            const wdir = String(a.dir || '').trim() || wireWorldDir(ctx)
            const wm = { world: await import(wireModuleUrl('world.mjs')), checkers: await import(wireModuleUrl('checkers.mjs')) }
            功能 = noteFeatureEntity(wdir, wm, 名, desc, ['sf_' + 名], '')
          } catch (error) { 功能 = { ok: false, error: String((error && error.message) || error) } }
          return {
            ok: true, 装了: 名, 工具: 'sf_' + 名, 功能条目: 功能,
            ...(功能 && 功能.ok === false ? { 警告: '子功能已装上，但世界里的 功能 条目没写成：' + String(功能.error || 'unknown') } : {}),
            ...ledgerNote(),
          }
        } catch (error) {
          // 装坏了也要留痕：不写账本的话，"装失败过"和"没装过"在账上一模一样（C7）。
          const _msg = String((error && error.message) || error)
          record({ 状态: 'error', missingKind: (error && error.missingKind) || 'impl-unloaded', detail: _msg })
          // 【别把绝对路径和 import 栈甩给用户】缺模块时 node 的原话是
          //   `Cannot find module '/abs/.../features/nosuch.mjs' imported from ...` —— 对调用方没有信息量。
          const 缺模块 = /ERR_MODULE_NOT_FOUND|Cannot find module/.test(_msg)
          return {
            ok: false,
            error: 缺模块
              ? '装载失败：features/ 下没有 ' + (rel || '<模块>') + '（或它 import 的东西找不到）'
              : '装载失败: ' + _msg,
            ...((error && error.missingKind) ? { missingKind: error.missingKind } : {}),
            ...((error && error.冲突) ? { 冲突: error.冲突 } : {}),
          }
        }
      }

      if (act === 'remove') {
        const hit = SUBFEATURES.get(名)
        if (!hit) {
          // 插件重载后内存表是空的，但账本可能还留着 ok 的旧条目 —— 得把它改回 missing，
          // 否则账上永远写着"装着呢"，而实际上谁也没装（评测指出的第 4 条静默路径）。
          const cur = readLedger()
          if (cur[名] && cur[名].状态 === 'ok') {
            await updateLedger((all2) => {
              all2[名] = { ...(all2[名] || {}), 状态: 'missing', missingKind: 'impl-unloaded', at: new Date().toISOString() }
            })
            return { ok: true, 卸了: 名, 说明: '内存里本来就没有它（可能重载过），账本已从 ok 改为 missing', 剩余: rows().length }
          }
          return { ok: false, error: '没装过这个', 名, 已装: rows().map((r) => r.名) }
        }
        try { if (hit.fiber && typeof hit.fiber.dispose === 'function') await hit.fiber.dispose() } catch (error) {
          return { ok: false, error: 'dispose 失败: ' + String((error && error.message) || error) }
        }
        SUBFEATURES.delete(名)
        await new Promise((r2) => setTimeout(r2, 0))
        // 实现卸载了，声明要留着：状态改 missing，账上还能查到"它曾经装过"（C6 / C7）。
        record({ 状态: 'missing', missingKind: 'impl-unloaded' })
        // 【探针3】世界里的功能条目跟着标 已卸，别让榜上留僵尸。
        let 功能 = null
        try {
          const wdir = String(a.dir || '').trim() || wireWorldDir(ctx)
          const wm = { world: await import(wireModuleUrl('world.mjs')), checkers: await import(wireModuleUrl('checkers.mjs')) }
          功能 = markFeatureRemoved(wdir, wm, 名)
        } catch (error) { 功能 = { ok: false, error: String((error && error.message) || error) } }
        return { ok: true, 卸了: 名, 剩余: rows().length, 功能条目: 功能, ...ledgerNote() }
      }
      return { ok: false, error: 'act 只能是 install / list / remove' }
    },
  })

  // dispatch：一条 schema 藏住所有 .wu 力晶。DSH 那边工具数不随功能增长。
  // 契约（2026-12-12 实测）：args 走力晶实参通道＝#wave/#amber，不是预装寄存器（旧注释写反＝文档错）；定时器第一步只验"能不能起钟"。
  const TICK = { 起没起: false, 分钟: 0, 打了几次: 0, 扫: 0, 改: 0, 最近: '', 触发轮: 0, 触发项: 0, 触发成: 0, 最近触发: '', 清理: null, 清理错误: '' }
  try {
    // 默认 30 分钟：验证时用过 1 分钟，但那会一小时写 60 行凭证——没人看的就是噪音。
    const 分钟 = Number(process.env.DSH_AUTO_TICK_MIN || 30)
    if (Number.isFinite(分钟) && 分钟 > 0) {
      const 间隔 = Math.max(1, Math.min(1440, Math.round(分钟))) * 60000
      TICK.起没起 = true
      TICK.分钟 = 分钟
      let 在跑 = false
      const 一轮 = async () => {
        if (在跑) return
        在跑 = true
        try {
          TICK.打了几次 += 1
          TICK.最近 = new Date().toISOString()
          // 2026-12-12 第5任：过期租约回榜；2026-12-20 E531931：同一轮也跑声明式触发器（场tick 钩子在此接上）。
          try {
            const dir = wireWorldDir(ctx)
            if (!dir) return
            // 每日最多一次的运行时卫生：日志轮转/归档上限/_tmp 过期暂存/旧备份 TTL。
            // 放进自动 tick，重启即跑；不依赖人记，也不把清理账写回知识文档目录。
            try {
              const h = runDailyHousekeeping(dir)
              if (h && h.ran) TICK.清理 = { 日: h.day, 报告: h.reportPath, ...h.summary }
            } catch (error) { TICK.清理错误 = String((error && error.message) || error) }
            const mods = { world: await import(wireModuleUrl('world.mjs')), checkers: await import(wireModuleUrl('checkers.mjs')) }
            const world = placeWorldFor(dir, mods)
            const now = Date.now()
            const { 扫, 改 } = 扫过期租约(world, now)
            if (改) persistWireWorld(dir, world, mods.checkers && mods.checkers.runAll, { act: '自动tick' })
            TICK.扫 += 扫
            TICK.改 += 改
            // 只在与世界有关时才留凭证：没扫到东西的那一轮不写，免得日志变成噪音。
            if (扫) {
              try { appendFileSync(String(dir) + '/_自动tick.log', JSON.stringify({ ts: new Date().toISOString(), 扫, 改 }) + '\n', 'utf8') } catch (error) { /* 凭证写不进不影响回收 */ }
            }
            // 2026-12-20 E531931：钟不再只扫租约——每轮跑一遍 _触发器.json（与 /wire/tick 同一 runTriggers 入口）。
            //   触发器自己包 try：它挂了不影响上面已经做完的租约回收。配置关着时 rows=null，不记。
            try {
              const rows = await runTriggers(ctx, dir, mods)
              if (rows) {
                TICK.触发轮 = (TICK.触发轮 || 0) + 1
                TICK.触发项 = rows.length
                TICK.触发成 = rows.filter((r) => r && r.ok).length
                TICK.最近触发 = new Date().toISOString()
                try {
                  appendFileSync(String(dir) + '/_自动tick.log', JSON.stringify({
                    ts: new Date().toISOString(), 触发: rows.length, 成: TICK.触发成,
                    项: rows.map((r) => ({ 触发: r.触发, ok: !!r.ok, ...(r.跳过 ? { 跳过: true } : {}), ...(r.error ? { error: r.error } : {}), ...(r.场tick ? { 步数: r.场tick.步数, 停: r.场tick.停 } : {}) })),
                  }) + '\n', 'utf8')
                } catch (error) { /* 凭证写不进不影响主流程 */ }
              }
            } catch (error) { TICK.触发错误 = String((error && error.message) || error) }
          } catch (error) { TICK.错误 = String((error && error.message) || error) }
        } finally { 在跑 = false }
      }
      // 首次自动 tick 延后到窗口就绪、子功能恢复之后：启动阶段先让 DSH 建窗口，
      // 再跑租约/触发器/卫生，避免「窗口出来」被世界加载和触发器拖后几秒。
      const 首扫 = setTimeout(() => { void 一轮() }, 9000)
      if (typeof 首扫.unref === 'function') 首扫.unref()
      const 钟 = setInterval(一轮, 间隔)
      try { if (typeof ctx.effect === 'function') ctx.effect(() => () => { try { clearTimeout(首扫); clearInterval(钟) } catch (error) { /* 已清 */ } }) } catch (error) { /* 退化成常驻钟 */ }
    }
  } catch (error) { TICK.错误 = String((error && error.message) || error) }
  // 看一眼钟在不在走（只读、不碰世界）。验证完可以留着：它也是"自动到底有没有活"的唯一证据。
  try {
    ctx.tools.register({
      name: 'sf_clock',
      description: '看宿主定时器的状态：起没起、间隔几分钟、回了几次、最近一次时间、租约扫/改、触发器轮/项/成/最近触发、每日自动清理。只读。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      execute() { return { ok: true, ...TICK } },
    })
  } catch (error) { /* 注册不上不影响主功能 */ }
  // 2026-12-20 E718554：被动坞活账单——6 个被动账程序逐条现 call，一次读 当前值/时间/stale/错误码。
  try {
    const 被动账清单 = [
      { 名: 'PC操作账计', 读数: '总操作/成功/失败/verified真/设值/按键', 源: '_tmp/pc/操作账.jsonl' },
      { 名: '交活账', 读数: '违规位(回滚数>完-数)', 源: '_工作史.jsonl' },
      { 名: '意见账', 读数: '违规位(意见数口径)', 源: 'plugin-audit' },
      { 名: '调度账计', 读数: '总轮/生命/偏离场/停/充值', 源: '_tmp/调度账.jsonl' },
      { 名: '闸记', 读数: '总条/无数无址/领错实体/超字数/动码无回滚/违规', 源: '_交活拒收.jsonl' },
      { 名: '闸退率', 读数: '拒收%/交活数/违规', 源: '_交活拒收.jsonl' },
    ]
    ctx.tools.register({
      name: 'sf_passive_bill',
      description: '被动坞活账单（逐条现 call，只读）：6 个被动账程序（PC操作账计/交活账/意见账/调度账计/闸记/闸退率）一次读回 当前值/时间/stale/错误码；不再…',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '世界目录，默认世界目录' },
          名: { type: 'string', description: '只跑名字含这个词的项（如 账/闸/PC）' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const dir = String(a.dir || '').trim() || wireWorldDir(ctx)
        const wu = ctx.tools.get('wu_world')
        if (!wu || typeof wu.execute !== 'function') return { ok: false, error: 'wu_world 不在工具表里，活账单没法 call' }
        const 筛 = String(a['名'] || '').trim()
        const 项 = 被动账清单.filter((x) => !筛 || x.名.includes(筛))
        const t0 = Date.now()
        const 行 = []
        for (const it of 项) {
          const 时 = new Date().toISOString()
          let r = null
          let 错 = null
          try {
            r = await wu.execute({ dir, act: 'call', prog: it.名, 输入: [], save: false, memory: false })
            if (!r || r.ok !== true) 错 = String((r && (r.error || r.错误类别)) || '执行失败')
          } catch (error) { 错 = String((error && error.message) || error) }
          const 出 = Array.isArray(r && r.出) ? r.出 : []
          const 回显 = Array.isArray(r && r.回显) ? r.回显 : []
          let 源龄小时 = null
          if (it.源 && it.源 !== 'plugin-audit') {
            try { 源龄小时 = Number(((Date.now() - statSync(join(dir, it.源)).mtimeMs) / 3600000).toFixed(2)) } catch (error) { 源龄小时 = null }
          } else if (it.源 === 'plugin-audit') {
            try { 源龄小时 = Number(((Date.now() - statSync(join(dir, '_世界摘要.json')).mtimeMs) / 3600000).toFixed(2)) } catch (error) { 源龄小时 = null }
          }
          行.push({
            名: it.名, 读数口径: it.读数, 源: it.源,
            当前值: 回显.length ? 回显 : 出,
            ...(回显.length && 出.length ? { 出 } : {}),
            时间: 时,
            stale: false, 源龄小时,
            错误码: 错, ok: !错, 可信: r ? r.可信 !== false : false,
            ...(r && r.prog ? { v: r.prog.v, h: r.prog.h } : {}),
          })
        }
        return { ok: 行.every((x) => x.ok), dir, 条数: 行.length, 耗时ms: Date.now() - t0, 清单: 行,
          口径: '逐条真调 wu_world call（save:false memory:false，只读不写记忆）；当前值=回显优先否则出；stale=读数是否缓存(本次现call恒false)，源龄小时=源账 mtime 距今；错误码=ok:false 的 error/错误类别。' }
      },
    })
  } catch (error) { /* 注册不上不影响主功能 */ }
  const disposeWuCall = ctx.tools.register({
    name: 'wu_call',
    description: 'Call one 力晶 from one .wu library through one dispatcher — N library functions co…',
    parameters: {
      type: 'object',
      properties: {
        lib: { type: 'string', description: '库路径（相对库根，不含 .wu），例如 "各种库sss/判定库sssss"' },
        verb: { type: 'string', description: '力晶名，例如 "判定_比"' },
        args: { type: 'array', items: { type: 'number' }, description: '力晶实参：第1个→#wave，第2个→#amber（实测 2026-12-12）。不是预装寄存器' },
        读回: { type: 'number', description: '调用后回读哪个寄存器的值，默认 0' },
        dir: { type: 'string', description: '世界目录（记忆节点按世界指纹命名）；不给用当前世界目录' },
        save: { type: 'boolean', description: '默认 true＝壳网节点与医案落盘；显式 false＝不落盘' },
        memory: { type: 'boolean', description: '默认 true＝注入壳网记忆节点 id 到 reg14；false＝不注入' },
        allowDanger: { type: 'boolean', description: '显式放行危险原语（默认拒绝；解释器 denyOS 同步放 0）' },
        root: { type: 'string', description: '库根，默认优先 D:\\bianyiqi；否则插件自带 wuyu' },
        timeoutMs: { type: 'number', description: '超时毫秒（默认 20000）' },
      },
      required: ['lib', 'verb'],
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      const lib = String(a.lib || '').trim()
      const verb = String(a.verb || '').trim()
      if (!lib || !verb) return { ok: false, error: '给 lib 和 verb' }
      // 这两个会拼进源码 ⟹ 只许安全字符，否则一句换行就能注入任意原语
      const SAFE = /^[A-Za-z0-9_\-\u4e00-\u9fa5/]+$/
      if (!SAFE.test(lib)) return { ok: false, error: 'lib 只能含字母/数字/下划线/中文/横线/斜杠', lib }
      if (!SAFE.test(verb)) return { ok: false, error: 'verb 只能含字母/数字/下划线/中文/横线', verb }
      const nums = Array.isArray(a.args) ? a.args : []
      const vals = []
      for (const v of nums.slice(0, 12)) {
        const n = Number(v)
        if (!Number.isFinite(n)) return { ok: false, error: 'args 只收数字', 收到: v }
        vals.push(n)
      }
      const back = Number.isFinite(Number(a['读回'])) ? Math.max(0, Math.min(15, Math.trunc(Number(a['读回'])))) : 0
      const t0 = Date.now()
      // 库调用契约（先 set 寄存器，再传实参 #wave/#amber）由共享内核按 输入/体/尾段 组装；危险闸/reg14/save/输出读回同源
      const 跑 = await 跑吾语核心({
        前导: 'library',
        前头: ['import ' + lib + ' then'],
        输入: vals,
        体: verb + '(' + vals.join(', ') + ') then',
        尾段: ['sys:result(reg' + back + ') then'],
        dir: a.dir, root: a.root, timeoutMs: a.timeoutMs,
        save: a.save !== false, memory: a.memory !== false, allowDanger: a.allowDanger,
      })
      if (跑.拦) return { ...跑.拦, lib, verb }
      if (跑.错) return { ok: false, lib, verb, error: 跑.错 }
      const r = 跑.r
      const out = 跑.out
      // 结果 = 第一个 [RESULT] 数字（与共享内核读回同口径）；力晶若自己打了别的东西，RESULT 行算数。
      const 值 = 跑.出.length ? 跑.出[0] : null
      return {
        ok: r && r.ok === true && 值 !== null,
        lib, verb, args: vals, 回读: back, 值,
        耗时ms: Date.now() - t0,
        ...(跑.记忆id !== null ? { 记忆id: 跑.记忆id } : (跑.要记忆 && 跑.dir ? { 记忆: '未注入' } : {})),
        ...(跑.首次 ? { 首次: true, 记忆说明: 跑.记忆说明 } : {}),
        ...(r && r.ok !== true ? { 失败: r.problems || r.error || '解释器报错' } : {}),
        输出: out.length > 2000 ? out.slice(0, 2000) + '…（截断）' : out,
        ...(值 === null ? { 说明: '没读到数字行：可能力晶名写错、库没这个力晶，或库力晶末尾漏了 then' } : {}),
      }
    },
  })

  // 库目录自动盘点：扫 .wu 里的「名字:」定义行。库少时靠猜还能活，库多时必须有一本账。
  // 顺带查重名——同名力晶先 import 生效、后 import 静默忽略（实测），撞名等于静默失效。
  const disposeWuLib = ctx.tools.register({
    name: 'wu_lib',
    description: 'Inventory the 吾语 library folder (pure read): list 力晶, flag duplicates.flag names…',
    parameters: {
      type: 'object',
      properties: {
        root: { type: 'string', description: '库根，默认优先 D:\\bianyiqi；否则插件自带 wuyu' },
        含: { type: 'string', description: '只看名字里含这个词的力晶' },
        详情: { type: 'boolean', description: 'true = 列出每个力晶名（默认只给数量与重名）' },
        limit: { type: 'number', description: '最多列几个库，默认 40' },
      },
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      const root = String(a.root || WU_DEFAULT_ROOT).trim()
      const sub = String(a['含'] || '').trim()
      const det = a['详情'] === true
      const want = String(a['库路径'] || '').trim()
      // 必须递归：库里还有 回收站/数学/系统/工具 这些子目录（实测一级扫描会漏一半）。
      // 备份不参与盘点——备份里的同名库会让"定义总数"凭空翻倍（实测把 637 条备份算进来过）。
      const files = []
      const skip = /备份|_保留|legacy_pack/
      const walk = (dir, rel) => {
        let ents = []
        try { ents = readdirSync(dir, { withFileTypes: true }) } catch (error) { return }
        for (const e of ents) {
          const relPath = rel ? rel + '/' + e.name : e.name
          if (skip.test(relPath)) continue
          if (e.isDirectory()) walk(join(dir, e.name), relPath)
          else if (e.name.endsWith('.wu')) files.push({ abs: join(dir, e.name), rel: relPath.replace(/\.wu$/, '') })
        }
      }
      walk(root, '')
      if (!files.length) return { ok: false, error: '读不到库根或没有 .wu: ' + root }
      const libs = []
      const owners = new Map()
      for (const f of files) {
          let text = ''
          try { text = readFileSync(f.abs, 'utf8') } catch (error) { continue }
          const names = []
          const docs = {}
          for (const line of text.split(/\r?\n/)) {
            const t = line.trim()
            if (!t) continue
            // 自描述登记：# 力晶名：说明   （库作者写一行，AI 就能搜到"谁能干什么"）
            if (t.startsWith('#')) {
              const md = /^#+\s*([^:：\s]{1,60})\s*[:：]\s*(.+)$/.exec(t)
              if (md) docs[md[1]] = md[2].trim().slice(0, 120)
              continue
            }
            if (t.startsWith('//')) continue
            const m = /^([^:：\s]{1,60})\s*[:：]\s*$/.exec(t)
            if (m && !/^sys$/.test(m[1])) names.push(m[1])
          }
          if (!names.length) continue
          const libPath = f.rel
          for (const n of names) {
            if (!owners.has(n)) owners.set(n, [])
            owners.get(n).push(libPath)
          }
          libs.push({ 库: libPath, 力晶数: names.length, 力晶: names, 说明: docs })
      }
      const dup = [...owners.entries()].filter(([, v]) => v.length > 1).map(([n, v]) => ({ 名: n, 出现在: v }))
      let out = libs
      if (want) out = out.filter((l) => l.库.includes(want))
      if (sub) {
        out = out.map((l) => ({ ...l, 力晶: l.力晶.filter((n) => n.includes(sub)) })).filter((l) => l.力晶.length)
      }
      const total = libs.reduce((s, l) => s + l.力晶数, 0)
      return {
        ok: true, 根: root, 库数: libs.length, 力晶定义总数: total, 重名: dup.length, 重名清单: dup.slice(0, 20),
        库: out.slice(0, Number(a.limit) > 0 ? Number(a.limit) : 40).map((l) => (det || sub
          ? l
          : { 库: l.库, 力晶数: l.力晶数 })),
        ...(det || sub ? {} : { 提示: '加 详情:true 或 含:"关键词" 看力晶名' }),
        ...(dup.length ? { 警告: '同名力晶先 import 生效、后 import 静默忽略——撞名等于静默失效，必须改名' } : {}),
      }
    },
  })

  // ── 验证账（v2，2026-12-09）────────────────────────────────────────────
  // 设计稿：创世大陆-交接\知识显形模块\附-验证账与固定资产·设计稿.md（第十二节 v2 编码）
  // 原则：世界里的 tags 只放一个压缩状态串「验:n/mask/k/d」，原地覆盖不追加；
  //       明细（谁用什么方法验的）放独立账本，不污染世界；
  //       历史由 delta 日志天然保存。
  // 已知限制：world 的 actor 固定是 'ai'，delta 分不出人 ⟹ 跨人配对只能靠本账本证明。
  const ATTEST_LEDGER = () => join(homedir(), '.dsh', 'wire-attest.json')
  const readAttest = () => { try { return JSON.parse(readFileSync(ATTEST_LEDGER(), 'utf8')) || {} } catch (e) { return {} } }
  const writeAttest = (all) => { try { writeFileSync(ATTEST_LEDGER(), JSON.stringify(all, null, 2) + '\n', 'utf8') } catch (e) { /* 记不下不挡 */ } }
  const ATTEST_METHODS = { 复算: 1, 反例: 2, 对账: 4, 独立来源: 8 }
  const ATTEST_TAG = /^验:(\d+)\/(\d+)\/(\d+)\/(\d+)$/
  const parseAttest = (tags) => {
    for (const t of (tags || [])) {
      const m = ATTEST_TAG.exec(String(t))
      if (m) return { n: +m[1], mask: +m[2], k: +m[3], d: +m[4], raw: String(t) }
    }
    return { n: 0, mask: 0, k: 0, d: 0, raw: null }
  }
  // 等级：看 mask 的 16 位（跨人配对），不看人数 —— 人数能被"同一人换个方法"顶高。
  const attestLevel = (st) => {
    if (!st.n) return '未验'
    if (st.d > 0) return '有争议'
    if (st.mask & 16) return '交叉已验'
    return '单方已验'
  }
  // 【AK1】跨人配对的身份强度。旧判据只比 by（短名），换个名字再填一次就能凑出 bit16 ⟹ 账可以刷。
  //   强：两个不同方法位上的两条记录，by 不同 **且** 会话不同、且两个会话都非空。
  //   弱：只能证明名字不同（旧账缺 会话 字段，或记录没带会话）——照读，不迁移、不补写。
  //   旧账没有 记录 键时退回「方法位 → 名字」的旧判据，仍只算弱：位与名字都来自账本，可伪造。
  const 配对强度 = (rec) => {
    const rows = Array.isArray(rec && rec.记录) ? rec.记录 : []
    let 强 = false
    let 弱 = false
    for (let i = 0; i < rows.length; i += 1) {
      for (let j = i + 1; j < rows.length; j += 1) {
        const x = rows[i] || {}
        const y = rows[j] || {}
        const bx = ATTEST_METHODS[String(x.方法 || '')] || 0
        const by2 = ATTEST_METHODS[String(y.方法 || '')] || 0
        if (!bx || !by2 || bx === by2) continue
        if (!x.by || !y.by || String(x.by) === String(y.by)) continue
        const sx = String(x.会话 || '')
        const sy = String(y.会话 || '')
        if (sx && sy && sx !== sy) 强 = true
        else 弱 = true
      }
    }
    if (!强 && !弱) {
      const 方法 = (rec && rec.方法) || {}
      const entries = Object.entries(方法)
      for (const [b1, u1] of entries) {
        for (const [b2, u2] of entries) {
          if (b1 === b2) continue
          if ((u1 || []).some((x) => (u2 || []).some((y) => x !== y))) 弱 = true
        }
      }
    }
    return { 强, 弱, 配对: 强 || 弱 }
  }

  const disposeWireAttest = ctx.tools.register({
    name: 'wire_attest',
    description: '验一条实体：写 验:n/mask/k/d 标签。',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: '世界存档目录，默认工作区' },
        id: { type: 'string', description: '实体 id' },
        方法: { type: 'string', enum: ['复算', '反例', '对账', '独立来源'], description: '验法（必须不同的人才算独立）' },
        结论: { type: 'string', enum: ['通过', '存疑', '推翻'], description: '存疑不改变状态；推翻加一条争议' },
        验证者: { type: 'string', description: '你的短标识（例如 agent 名），用于证明跨人配对' },
        依据: { type: 'string', description: '可选锚串（≤60 字）。推翻时＝反例所在的实体 id 或标签（自动挂 overturn 链 依据→本条）；通过时＝复核依据（AZ2：存进明细的 锚 字段，不挂链…'},
      },
      required: ['id', '方法', '结论', '验证者'],
    },
    output: {
      schema: { type: 'object' },
      // 【回执字节·已回退】原想在这里回"本回执 N 字节"，实测 render 文本**不进模型上下文**
      //   （模型看到的是结构化 value）⟹ 只有人看得见、AI 看不见，等于死代码，已还原。
      //   真要量，得把字节数写进返回值本体（每个 return 加字段，成本高收益小），暂缓。
      render(a, v) {
        return [{ type: 'text', text: JSON.stringify(v) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      const dir = String(a.dir || '').trim() || wireWorldDir(ctx)
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir' }
      // 【身份闸】写入口第一行：只读世界硬拒（无参数可绕）；高危动词要 确认:true。
      const identityGate = assertWritable(dir, 'wire_attest', a)
      if (identityGate) return identityGate
      const id = String(a.id || '').trim()
      const method = String(a['方法'] || '').trim()
      const verdict = String(a['结论'] || '').trim()
      const who = String(a['验证者'] || '').trim().slice(0, 32)
      if (!id || !ATTEST_METHODS[method] || !who) return { ok: false, error: '需要 id / 方法 / 验证者' }
      if (verdict === '存疑') return { ok: true, 说明: '存疑不改状态：要影响等级请给反例并选「推翻」', id }
      let mods = null
      try { mods = { world: await import(wireModuleUrl('world.mjs')) } } catch (e) {
        return { ok: false, error: 'wire modules failed: ' + ((e && e.message) || e) }
      }
      const world = placeWorldFor(dir, mods)
      const e = world.get(id)
      if (!e) return { ok: false, error: '没有这个实体: ' + id }
      const cur = parseAttest(e.tags)
      const bit = ATTEST_METHODS[method]
      // 明细账：记录「哪个方法位，被哪些验证者用过」
      const all = readAttest()
      const tag = dirTagOf(dir)
      const book = (all[tag] = all[tag] || {})
      const rec = (book[id] = book[id] || { 方法: {}, d: [] })
      rec.方法[bit] = rec.方法[bit] || []
      const 重复方法 = rec.方法[bit].includes(who)
      if (!重复方法) rec.方法[bit].push(who)
      // 【验证明细】standing 原来只答得出「次数/方法位/人数/争议」，答不出「谁、什么时候」。
      //   这里与 验:n/mask/k/d 并排记一份明细（压缩串格式不动）：谁、用什么方法、什么结论、何时。
      //   旧账本没有 记录 这个键 ⟹ 读侧一律 (rec.记录||[]) 兜底，不迁移、不补写。
      //   与 d 的区别：d 只在「推翻」时记；本数组连「通过」也记，这才是 standing 缺的那半。
      rec.记录 = Array.isArray(rec.记录) ? rec.记录 : []
      // 【AK1】把**真实会话**一起落账：验证者短名是自由填的，只有会话 id 才能挡住"换名再填一次"。
      //   宿主给的 exec.agent.id ≈ session-<uuid>（与 index.js:1521 同一取法）；取不到就记 null，读侧退化为弱身份。
      const 本次会话 = String((exec && exec.agent && exec.agent.id) || '').trim().slice(0, 80)
      // 【AZ2】通过 也收可选 依据（≤60 字锚串），存进明细的 锚；推翻的 依据 仍是反例地址，语义不同。不给就照旧。
      const 通过锚 = verdict === '通过' ? String(a['依据'] || '').trim().slice(0, 60) : ''
      rec.记录.push({ by: who, 方法: method, 结论: verdict, at: new Date().toISOString(), 会话: 本次会话 || null, ...(通过锚 ? { 锚: 通过锚 } : {}) })

      let next = { ...cur }
      next.n = cur.n + 1
      if (!(cur.mask & bit)) { next.mask = cur.mask | bit }          // 新方法：置位
      if (!重复方法) next.k = cur.k + 1                               // 只有新的"人+方法"才加人
      // 跨人配对：存在两个不同的方法位，分别由两个不同的验证者用过。
      // 【AK1】"不同的人"现在要求 by 不同 **且** 会话不同且都非空；任一方缺会话 ⇒ 退化为只比名字（身份:弱）。
      const 配对档 = 配对强度(rec)
      const 配对 = 配对档.配对
      if (配对) next.mask = next.mask | 16
      if (verdict === '推翻') { next.d = cur.d + 1; rec.d.push({ by: who, method, at: new Date().toISOString() }) }
      if (verdict === '通过' && cur.d > 0) next.d = cur.d - 1
      const newTag = '验:' + next.n + '/' + next.mask + '/' + next.k + '/' + next.d
      // E248499：wire_attest 把验证者落成实体标签（验证者：名字），让 sf_attest_audit 不必只靠账本；
      //   同时把账本里已记过的历史验证者一并补齐（老账本记录不迁移，读侧仍兼容）。
      const 原tags = (e.tags || []).map(String)
      const 净名 = (s) => String(s || '').trim().slice(0, 32).replace(/[,|]/g, (c) => (c === ',' ? '，' : '｜'))
      const 已记名 = new Set()
      for (const t of 原tags) {
        const m = /^验证者\s*[:：]\s*(.+)$/.exec(t)
        if (m) 已记名.add(m[1].trim())
      }
      const 新增名 = []
      for (const by of [who, ...rec.记录.map((x) => String(x.by || ''))]) {
        const 名 = 净名(by)
        if (!名 || 已记名.has(名)) continue
        已记名.add(名)
        新增名.push('验证者：' + 名)
      }
      const tags = 原tags.filter((t) => !ATTEST_TAG.test(t) && !/^验绑\s*[:：]/.test(t)).concat([newTag], 新增名)
      // 【2026-12-21 验级绑正文】实体有 body_hash 时，把本次验绑定到该正文哈希；
      //   正文一变（wire_update 改 body_hash）→ 旧验自动降为 验(旧)、清验绑，不继承给新内容。
      if (e.body_hash) tags.push('验绑：' + String(e.body_hash))
      const editRes = world.edit([{ op: 'update', id, patch: { tags } }])
      // 世界写失败就不许落账。以前账本先写 ⟹ 记账成功但世界没变，
      // 下一次调用还把这次当既成事实（人数和次数都被顶高）。
      if (editRes && editRes.success !== true) {
        return { ok: false, error: '写入被拒，账本未记', 细节: editRes, 状态未变: cur.raw }
      }
      // 【推翻必须留一根可追的指针】设计稿 §改4：反例原文不进世界，但「依据在哪」必须有链。
      //   指向方向 = 依据 → 本条（与 wire_remove 的守卫一致：它查的是「谁的 links 里有 to=本条 且 kind=overturn」）。
      //   依据只认实体（id 或标签）：路径当不了链的终点，wire_link 也会拒；给不出来就明说没挂上，别假装挂上了。
      let 推翻链 = null
      if (verdict === '推翻') {
        const basisRaw = String(a['依据'] || '').trim()
        if (!basisRaw) {
          推翻链 = { 未挂: '没给 依据（链没挂上）。反例在某处就要给出它的实体 id，否则下一个人只看到 d+1 却找不到理由' }
        } else {
          const byTag = new Map()
          for (const x of world.all()) for (const t of (x.tags || [])) if (!byTag.has(String(t))) byTag.set(String(t), String(x.id))
          const basisId = (world.get(basisRaw) && !world.get(basisRaw).removed) ? basisRaw : (byTag.get(basisRaw) || null)
          if (!basisId) {
            推翻链 = { 未挂: '依据解析不到实体: ' + basisRaw + '（链没挂上；路径不能当链终点，请给出实体 id）' }
          } else if (basisId === id) {
            推翻链 = { 未挂: '依据不能是它自己（自环不构成接口）' }
          } else {
            const curLinks = (world.get(basisId).links || []).slice()
            const already = curLinks.some((x) => String(x.to ?? x[0]) === id && String(x.kind ?? '') === 'overturn')
            if (already) {
              推翻链 = { 已存在: basisId + ' → ' + id + '（overturn）' }
            } else {
              curLinks.push({ to: id, kind: 'overturn' })
              const lr = world.update(basisId, { links: curLinks })
              推翻链 = (lr && lr.success)
                ? { from: basisId, to: id, kind: 'overturn' }
                : { 未挂: '挂链被拒: ' + String((lr && lr.message) || '未知原因') }
            }
          }
        }
      }
      // 光改内存不算：必须存盘，否则重载就回到旧状态（今天实测就丢过一次）。
      const savedAttest = persistWireWorld(dir, world, null, a)
      if (!savedAttest || savedAttest.ok !== true) {
        return { ok: false, error: '存盘被拒，账本未记', 细节: savedAttest }
      }
      // 【攒脏】第5任判：attest 不逐条触发导出（243 条 × 全量重导做不起）。
      //   只 touch 一个空文件（1 次 append，不 spawn 进程）；下次低频写撞上触发器时优先跑，
      //   跑完由 derive.mjs 清掉。写不进不影响这次验——脏标记丢了，最多晚一次导出。
      try { appendFileSync(join(runtimeRootFor(dir), '派生', '_派生脏'), new Date().toISOString() + '\n', 'utf8') } catch (error) { /* 目录尚未建时不报错 */ }
      writeAttest(all)
      return {
        ok: true, id, 方法: method, 结论: verdict, 验证者: who,
        前: cur.raw || '（无）', 后: newTag,
        等级: attestLevel({ ...next }),
        重复了已有方法: 重复方法 ? method + '（无新增信息，只加次数）' : false,
        跨人配对: 配对,
        ...(通过锚 ? { 锚: 通过锚 } : {}),
        ...(推翻链 ? { 推翻链 } : {}),
        ...(配对 === false ? { 提示: '还差一个「不同的人用不同方法」才能到交叉已验' } : {}),
      }
    },
  })

  async function wireStandingExecute(args, exec) {
      const a = args || {}
      const dir = String(a.dir || '').trim() || wireWorldDir(ctx)
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir' }
      const want = Array.isArray(a.ids) && a.ids.length ? a.ids.map(String) : (a.id ? [String(a.id)] : [])
      if (!want.length) return { ok: false, error: '给 id 或 ids' }
      let mods = null
      try { mods = { world: await import(wireModuleUrl('world.mjs')) } } catch (e) {
        return { ok: false, error: 'wire modules failed: ' + ((e && e.message) || e) }
      }
      const world = placeWorldFor(dir, mods)
      const all = readAttest()
      const book = all[dirTagOf(dir)] || {}
      const 建议 = (lv, st, id) => {
        if (lv === '未验') return '没人验过：值得验一次，选一种你最有把握的方法'
        if (lv === '有争议') return '有未处理争议（d=' + st.d + '）：先读推翻依据，别急着信也别急着推翻'
        if (lv === '已结算') return '已结算（固定资产）：直接引用；改内容或删除必须先有 overturn 链'
        if (lv === '交叉已验') return '交叉已验：直接引用，不必重测；除非你手上已有反例'
        const used = Object.entries(ATTEST_METHODS).filter(([, b]) => st.mask & b).map(([m]) => m)
        return '单方已验：补一种别人没用过的方法比把旧方法再跑一遍有用。已用过：' + used.join('/')
      }
      const rows = want.map((id) => {
        const e = world.get(id)
        if (!e) return { id, 存在: false }
        const st = parseAttest(e.tags)
        // 已结算看 tag，不看状态串：结算是内容状态，不在 验: 里。
        // 但 d>0 时优先报「有争议」——与 wire_source 同一口径，别让 tag 把争议盖掉。
        const 已结算 = (e.tags || []).map(String).includes('晶:已结算')
        const lv = 已结算 && st.d === 0 ? '已结算' : attestLevel(st)
        const rec = book[id] || { 方法: {} }
        // 【标签可以被手写】wire_update 能直接塞 `验:9/31/9/0`（红队 2026-12-09 实测，
        //   零验证却报「交叉已验」）。世界没有密码学，防不住伪造；能做的只是让伪造**可见**：
        //   标签说验过、明细账（~/.dsh/wire-attest.json）却没有这条 ⟹ 明说来源可疑，别让下一个 AI 当既成事实。
        // 只判「明细账空」不够：红队把 种子A 的 tags 改成 验:9/31/9/0，而明细账里它有过两条记录
        //   ⟹ 旧判据看不见。要按**可对账的量**比：方法位、人数。
        const 明细方法位 = Object.keys(rec.方法 || {}).reduce((o, b) => o | (Number(b) || 0), 0)
        const 明细人数 = new Set(Object.values(rec.方法 || {}).flat()).size
        const 多报方法 = (st.mask & ~(明细方法位 | 16)) !== 0   // 16 是算出来的，不靠账
        const 多报人 = st.k > 明细人数
        const 可疑 = (st.n > 0 && (明细人数 === 0 || 多报方法 || 多报人))
          ? '标签 ≡ ' + (st.raw || '（无）') + '，明细账只有 方法位 ' + 明细方法位 + '、人 ' + 明细人数
            + ' —— 对不上，可能是手写 tags 伪造；以明细账为准'
          : null
        const 用过的方法 = Object.entries(rec.方法 || {}).map(([b, users]) => {
          const name = Object.entries(ATTEST_METHODS).find(([, v]) => String(v) === String(b))
          return (name ? name[0] : '位' + b) + '(' + (users || []).join(',') + ')'
        })
        // 【验证明细】把账本里的 记录（谁/方法/结论/时间）带出来，最近 3 条。
        //   旧账本没有这个键 ⟹ []；标签说验过而账本没明细时，明说「改版前没有明细」，不让空数组冒充「没人验」。
        // 【AZ2】旧账没有 锚 字段；新记录有就给出来（没有就不显示）。
        const 验证明细 = Array.isArray(rec.记录)
          ? rec.记录.slice(-3).map((x) => { const r = { ...(x || {}) }; if (!r.锚) delete r.锚; return r })
          : []
        // 【AK1】身份强度：强＝配对的两条记录来自不同会话；弱＝只靠名字（旧账缺会话，或本次记录没带会话）。
        const 身份档 = 配对强度(rec)
        const 身份 = 身份档.强 ? '强' : '弱'
        return {
          id, 等级: lv, 状态串: st.raw || '（无）', 次数: st.n,
          跨人配对: !!(st.mask & 16), 争议数: st.d, 身份,
          用过的方法, 验证明细,
          ...(验证明细.length ? {} : { 验证明细说明: st.n > 0 ? '改版前的验证没有明细（账本里只有方法/人数，没有时间）' : '还没有人验过' }),
          ...(身份 === '弱' && st.n > 0 ? { 身份说明: '弱身份：配对只靠名字（换个名字再填一次就能刷出 bit16），或旧账/本次记录缺会话；要强身份需两次验证来自不同会话' } : {}),
          下次该干什么: 建议(lv, st, id),
          ...(可疑 ? { 来源可疑: 可疑 } : {}),
        }
      })
      return { ok: true, dir, 查询数: rows.length, 结果: rows }
  }

  const SETTLED_TAG = '晶:已结算'
  const disposeWireSettle = ctx.tools.register({
    name: 'wire_settle',
    description: 'Freeze one entity as a settled asset (adds the tag 晶:已结算). Conditions: it must b…',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: '世界存档目录，默认工作区' },
        id: { type: 'string', description: '实体 id' },
      },
      required: ['id'],
    },
    output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
    async execute(args, exec) {
      const a = args || {}
      const dir = String(a.dir || '').trim() || wireWorldDir(ctx)
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir' }
      // 【身份闸】写入口第一行：只读世界硬拒（无参数可绕）；高危动词要 确认:true。
      const identityGate = assertWritable(dir, 'wire_settle', a)
      if (identityGate) return identityGate
      const id = String(a.id || '').trim()
      if (!id) return { ok: false, error: '给 id' }
      let mods = null
      try { mods = { world: await import(wireModuleUrl('world.mjs')) } } catch (e) {
        return { ok: false, error: 'wire modules failed: ' + ((e && e.message) || e) }
      }
      const world = placeWorldFor(dir, mods)
      const e = world.get(id)
      if (!e) return { ok: false, error: '没有这个实体: ' + id }
      const tags = (e.tags || []).map(String)
      const st = parseAttest(tags)
      // 「已经是固定资产」不是免检通行证：被推翻过（d>0）时必须把争议说出来，
      //   否则对一条已推翻的固定资产调 settle 会返回「已经是固定资产了」，把 d 抹平（红队 2026-12-09 命中）。
      if (tags.includes(SETTLED_TAG)) {
        if (st.d > 0) {
          return {
            ok: false, id, 拒绝: '条件不满足',
            缺什么: ['有未处理争议 d=' + st.d + '（对账通过后 d 才会减到 0）'],
            当前: st.raw || '（无）',
            说明: '它确实有 晶:已结算 标签，但争议没清；先补一次「通过」把 d 减到 0',
          }
        }
        return { ok: true, id, 说明: '已经是固定资产了', 状态串: st.raw || '（无）' }
      }
      const 缺 = []
      if (!st.n) 缺.push('没人验过（先 wire_attest）')
      if (!(st.mask & 16)) 缺.push('还差跨人配对：需要两个不同的人各用不同的方法（mask 的第 16 位没置）')
      if (st.d > 0) 缺.push('有未处理争议 d=' + st.d + '（对账通过后 d 才会减到 0）')
      // 【2026-12-13 第6任·反假账闸】验必须带锚，且锚里得有能复算的东西。
      //   来由是当天真事故：拿「标签逐字在源文件区间内」（查出处）把 28 段刷成已结算，
      //   用户裁定「出处核对不算验证」。出处类锚串里通常一个数字都没有，所以这里要求锚里
      //   至少有一个数字或 →/=/-> 之一：能复算的东西写得出来，查出处写不出来。
      //   锚由 wire_attest 的 依据 落进明细账（AZ2），不占 tags，不参与高度。
      {
        let 锚 = []
        try {
          const all = readAttest()
          const rec = (all[dirTagOf(dir)] || {})[id]
          const rows = Array.isArray(rec && rec.记录) ? rec.记录 : []
          锚 = rows.filter((r) => r && r.结论 === '通过' && String(r.锚 || '').trim()).map((r) => String(r.锚))
        } catch (error) { 锚 = [] }
        if (!锚.length) {
          缺.push('没有带锚的「通过」：验必须写依据（输入→输出 / 算式 / 行号），≤60 字。补一条 wire_attest {结论:"通过", 依据:"…"} 再结算')
        } else if (!锚.some((x) => /[0-9]/.test(x) || /→|->|=>|=/.test(x))) {
          缺.push('锚里没有可复算的东西（一个数字或 →/=/-> 都没有）：出处核对不算验证（裁定·验不等于查出处）。给一条能复算的依据再结算')
        }
      }
      if (缺.length) return { ok: false, id, 拒绝: '条件不满足', 缺什么: 缺, 当前: st.raw || '（无）' }
      const newTags = tags.concat([SETTLED_TAG])
      const editRes = world.edit([{ op: 'update', id, patch: { tags: newTags } }])
      if (editRes && editRes.success !== true) return { ok: false, error: '写入被拒', 细节: editRes }
      const savedSettle = persistWireWorld(dir, world, null, a)
      if (!savedSettle || savedSettle.ok !== true) return { ok: false, error: '存盘被拒', 细节: savedSettle }
      // 结算也记一笔：谁在什么时候把它冻住的（账本明细，不进世界 tags）
      const all = readAttest()
      const tag = dirTagOf(dir)
      const book = (all[tag] = all[tag] || {})
      const rec = (book[id] = book[id] || { 方法: {}, d: [] })
      rec.结算 = { at: new Date().toISOString(), 状态串: st.raw }
      writeAttest(all)
      return { ok: true, id, 冻结: SETTLED_TAG, 状态串: st.raw, 说明: '之后别人还能继续验它，但改内容或删除必须先有 overturn' }
    },
  })

  // 世界物化（P1b/P2/P3 合流）：把世界编译成一段吾语程序跑一遍，
  // act=snapshot 只回读到的槽值；act=sync 再把差异批量写回世界。
  // 依据：08-吾语植入·蓝图.md 决定 1/2/3 + H11（随机突变 ⟹ 校验+重试）+ H12（回滚比字段）
  const disposeWuWorld = ctx.tools.register({
    name: 'wu_world',
    description: 'Round-trip the wire world through a 吾语 program.',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: '世界所属目录，默认当前工作区' },
        act: {
          type: 'string',
          enum: ['snapshot', 'sync', 'call', '存码', '提码', 'run', 'trail', '共长', '量格'],
          description: 'call 源码：直接喂吾语正文（不落文件）。其余 act：call=函数入口(prog/实体/源码)；存码/提码；run=方块程序；trail；量格。详见 sk…',
        },
        h: { type: 'string', description: 'trail 模式：按程序指纹 h 反查' },
        名: { type: 'string', description: 'trail 模式：按程序名反查' },
        source: {
          type: 'string',
          description: '快照块与导出块之间的吾语程序（可用 世界库 改槽）。槽 6..11 不参与 world 写入。',
        },
        prog: {
          type: 'string',
          description: '程序账本：读 <dir>/progs/<名>.wu；头键 v/input/output/check；回执带 prog={名,v,h}。',
        },
        实体: {
          type: 'string',
          description: '实体 id。call 模式：从该实体的 程序码: 标签取码执行；存码：把程序正文写进该实体；提码：只读解回。',
        },
        源码: {
          type: 'string',
          description: '【2026-12-16 加】call 模式：直接喂一段吾语正文，不落文件、不走 progs/。用途＝摸原语语义、追中间值、验条件链——这些事以前只能开宿主的 w…',
        },
        程序: {
          type: 'string',
          description: '存码：读 <dir>/progs/<程序>.wu 正文；run：覆盖块上 程序:<名> 标签。',
        },
        建盒子: {
          type: 'boolean',
          description: '2026-12-12：存码 的批量形态——给 progs/ 下每个程序建一个 app-<名> 程序盒子（标签 应用:<名> + 程序码:vN:），已存在的只补码…',
        },
        输入: {
          type: 'array',
          items: { type: 'number' },
          description: 'call 模式的数字输入，依次写 reg0、reg1…；输出从头键 out 指定的个数、从 reg8 开始读',
        },
        写回: {
          type: 'object',
          description: '写回白名单（默认关）：{自用:true} 或 {标签:"状态"}；要 确认:true。bbox 恒开。',
        },
        含标签: {
          type: 'array',
          items: { type: 'string' },
          description: '只看带这些标签的实体（宿主读标签做选择；多个=都要有）。语言仍只拿到 12 个槽',
        },
        邻域: {
          type: 'array',
          items: { type: 'string' },
          description: 'run 模式：换「哪四个方向」当入 reg1..4（槽位只有 12 个，装不下八邻）。四选一组合，取自 左/右/上/下/左上/右上/左下/右下，缺省 左/右/上…',
        },
        带格: { type: 'boolean', description: 'run 模式：带格:true 额外回「格面」——每格 自用 压成一行字（按 z 分行、x 升序、取末位数字），格场不用再 wire_find 逐条读' },
        生: { type: 'boolean', description: 'run 模式：允许程序用 #生:dx,dz,v 在旁边生新方块（每次最多 20 个）' },
        生上限: { type: 'number', description: 'run 模式：每步最多生几个（默认 20，封顶 20）' },
        生位: { type: 'boolean', description: 'run 模式：生位:true 时落点被占就顺次找空位（防两块往同一侧生撞格，撞格会被规则拒＝整步不落）' },
        探: { type: 'boolean', description: 'call 模式：跑两遍（输入各 +1）看输出动不动——恒定输出/忽略输入的错，诊断看不出来' },
        retries: { type: 'number', description: '往返校验失败时的重试次数，默认 1' },
        ids: {
          type: 'array',
          items: { type: 'string' },
          description: '只处理这些实体 id（子集模式）。大世界上强烈建议用——全量往返又慢又不稳（H16）',
        },
        limit: { type: 'number', description: '只处理前 N 个实体（子集模式，和 ids 二选一）' },
        diag: { type: 'boolean', description: '是否返回诊断（默认 true）；诊断来自第一批那次真实执行' },
        memory: { type: 'boolean', description: '是否注入壳网记忆节点 id 到 reg14（默认 true）。⚠ reg7 是解释器保留寄存器，写入会被静默丢弃' },
        save: { type: 'boolean', description: '默认 true＝落盘（QIYUAN_NOSAVE=0：壳网节点+医案写回，wu_run/wu_world 一致）；显式 false＝不落盘（测试可复现）。' },
        allowDanger: { type: 'boolean', description: '显式放行危险原语（默认拒绝；call 的 prog/实体/源码、run 与 source 统一过同一危险闸；放行时解释器 denyOS 同步放 0）' },
        root: { type: 'string', description: '吾语库根，默认优先 D:\\bianyiqi；否则插件自带 wuyu' },
        用了: { type: 'array', items: { type: 'string' }, description: '本次真正用到的旧忆 id（或记忆节点 id）；只有列出的才回写 hit+1/strength+0.05；默认不回写。' },
        timeoutMs: { type: 'number' },
        确认: { type: 'boolean', description: 'act=sync 会批量写回 bbox，属高危：必须 确认:true（只认布尔 true）。snapshot 不需要' },
      },
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) { return 附警报(value) },
    },
    async execute(args, exec) {
      // 2026-12-11 12号：prog 分支要写回 a.source，而 args 对象不可扩展 ⟹ 先浅拷贝。
      const a = { ...(args || {}) }
      // AB4（2026-12-13）：壳网落盘开关。默认 false = 保持旧行为（不落盘）；只有 call / run 两个入口往下传。
      const 存盘 = a.save !== false // 2026-12-17：默认 true（壳网+医案落盘）；显式 save:false 才关
      let dir = String(a.dir || '').trim()
      if (!dir) dir = wireWorldDir(ctx)
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }
      // 【身份闸】写入口第一行：只读世界硬拒（无参数可绕）；高危动词要 确认:true。
      const identityGate = assertWritable(dir, 'wu_world', a)
      if (identityGate) return identityGate
      // 2026-12-12 12号（T1 修闸洞）：isDryRun 把非 sync 的 wu_world 当干跑 ⟹ 这两个动作
      //   真的写盘却不过闸。量格 改 自用/材质，run 写回 改 自用；都要求显式 确认:true。
      // 【2026-12-16 工位7lead 加·act:"坑"】静态扫吾语源码里已知的解释器陷阱。
      //
      // 为什么加：wu_world 是解释器的封装，**它知道**这些坑，却从不主动说。
      //   实测代价（2026-12-16 一晚上）：set 12, 9 搬了字面量不是 reg9 的值（出 [156,0,0]）；
      //   when_* 只读 reg0/reg1 不读 cmp 落点（出 [5,5,0,0,0]）；seqput 只吃字面量不收寄存器；
      //   条件串联互相覆盖（四条 when 全执行，最后一条恒胜，0% 也出 1）；
      //   when_lt 判 >= 会丢等号（三倍恰好相等被判成非单一）。这五个坑每个都花了我至少一轮试错。
      //   一次静态扫就能全报出来，不必靠跑一遍再看数。
      //
      // 为什么只做静态：[工具] 不做猜测、不做建议，只报**能确定**的。
      //   遇到拿不准就不报 —— 误报一条，这个 act 就没人再信。
      if (a.act === '坑') {
        const 源 = String(a.源码 || a.source || '')
        if (!源.trim()) return { ok: false, dir, act: '坑', error: '坑 需要 源码:<吾语正文>' }
        const 行 = 源.split(/\r?\n/)
        const 坑 = []
        // 【2026-12-16 按工位7 方向三重写后】不再需要 有循环/循环起：判据从「循环内」改为「覆盖」，
        //   整份文件线性扫，成立与否与循环无关。改为记住上一条 when_* 的行号与它之后有无改比较位。
        let 上次when行 = null
        let 上次when后改过比较位 = null
        for (let i = 0; i < 行.length; i++) {
          const L = 行[i]
          const 号 = i + 1
          const 净 = L.replace(/#.*$/, '')
          if (!净.trim()) continue
          // ① 【2026-12-16 收到工位7实测后退档：从「报坑」降为「不报」】
          //   初版只要 set N, M 里的 M 是 0..15 整数、M≠N 就报。实测反驳：
          //   世界 141 个程序里命中 296 处 / 46 个程序（32.6%），逐条抽看
          //   （E882276probe.wu:8 set 2, 11｜判据强度探针.wu:17 set 5, 0）全是**正常写法**：
          //   它们就是把常量放进寄存器。语法上「想放常量」与「想搬 regM 的值」完全不可区分，
          //   所以这一类**静态判不出来**，报了就是纯噪声——误报一条这 act 就没人信。
          //   保留代码但不 push（留着注释说明为什么不许再打开）。
          // ② when_* 前最后一条 set 不是 set 0 / set 1 → 条件看的是旧值
          // ② when_* 前最后一条 set 不是 set 0 / set 1 → 条件看的是旧值。
          //   ⚠ 2026-12-16 实测修两处误报（抽查 40 程序 45 条 when，初版报 23 处 = 51%，太高）：
          //     a) 注释行里的 when 被当真：判断工具箱自检.wu:11 / 前哨_改码前.wu:6 都只是注释文字。
          //        ⟹ 本级用「净」判断后，回溯时也要跳过注释行。
          //     b) 前缀只认 sys:math，漏了 系统:math：前哨_写纪前.wu:26 明明摆了 reg1。
          //        ⟹ 回溯正则同样认 sys:|系统:。
          const mw = 净.match(/\bwhen_(lt|le|eq|ne|gt|ge)\b/)
          if (mw) {
            // 【2026-12-16 第二轮修，把误报率从 51% 压到 12.3% 后再压】测到 19 处残误报，两类：
            //   a) 先 cmp 后 when_*：坐标体检.wu:33-34 / 感官_全.wu:53-54 都是 sys:cmp(13, reg2, reg12)
            //      紧跟 when_ne。cmp 本身就摆好了比较位，不需要再 set 0/1。⟹ cmp 算摆好。
            //   b) 只摆了一个：前哨_写纪前.wu:25 只 sys:math(set, 1, 0)，reg0 由 shell_count 落。
            //      条件可能只用到其中一个。⟹ 摆了一个就算「不判」，别当缺。
            //   判据收紧到「一个都没有才报」——宁可漏，不可误。
            let 有摆 = false
            // 同行前半段也要看：数值工具箱.wu:6 把五个动作写在一行，
            //   「系统:cmp(8, reg4, reg5) then … 系统:when_eq」——cmp 在 when 之前但同一行。
            //   只回溯上一行会把它算成「没摆」。
            const 本行前 = 净.slice(0, 净.search(/\bwhen_(lt|le|eq|ne|gt|ge)\b/))
            if (/(?:sys|系统):math\(\s*set\s*,\s*[01]\s*,/.test(本行前)) 有摆 = true
            if (/(?:sys|系统):cmp\s*\(/.test(本行前)) 有摆 = true
            // 【2026-12-16 按工位7 方向五改】原来回溯硬编码 12 行：中间插注释或空行会误判，前面 15 行又漏判。
            //   改成「一直回溯到最近一次写 reg0/reg1 或 cmp 的位置，或者回溯到本函数的起点」——
            //   以「见没见到比较位」为准，不以行数为准。上限放到文件头，因为函数体可以很长。
            for (let k = i - 1; !有摆 && k >= 0; k--) {
              const P = 行[k].replace(/#.*$/, '')
              if (!P.trim()) continue
              // 遇到函数/力晶边界就停：比较位不能跨函数继承
              if (/^\s*[\u4e00-\u9fa5A-Za-z_][\w\u4e00-\u9fa5]*\s*[:：]\s*$/.test(P)) break
              if (/(?:sys|系统):math\(\s*set\s*,\s*[01]\s*,/.test(P)) { 有摆 = true; break }
              if (/(?:sys|系统):cmp\s*\(/.test(P)) { 有摆 = true; break }
            }
            if (!有摆) {
              坑.push({
                行: 号, 类: 'when缺比较位',
                症状: `when_${mw[1]} 之前（回溯到本函数起点）既没有 sys:math(set, 0|1, …)，也没有 sys:cmp(…)`,
                修法: 'when_* 只读 reg0/reg1；比较前先 sys:math(set, 0, …) 与 sys:math(set, 1, …)，或先 sys:cmp(目标, A, B)',
                判据: '实测：cmp 的结果落哪个寄存器都不影响 when_*，它只看 reg0/reg1；'
                  + '但 cmp 本身会摆好比较位，所以 cmp 紧跟 when_* 是合法写法。'
                  + '回溯以「见没见到比较位」为准，不以行数为准（原 12 行硬编码，插注释误判、隔 15 行漏判）',
              })
            }
          }
          // ③ 比较位被覆盖（2026-12-16 按工位7 方向一二三重写）。
          //   旧判据三条错，每一条都被指出：
          //     a) 只看循环体内：工位7 的用例两次 when_lt 各占一行、都在循环内、都改 reg0，仍报 0
          //        ⟹ 这一类实际没通电。真正成立的条件跟循环无关，是「两次比较之间比较位被改过」。
          //     b) 判「同一寄存器被写两次」是表层现象，不是错误本身。
          //     c) 真正的错在语义：when_* 只读 reg0/reg1，第二次执行时 reg0/reg1 已被中间的 set 改过，
          //        所以第二次比较读的不是执笔人想比较的数。
          //   ⟹ 判据改成「覆盖」：任意两次 when_* 之间，若出现过写 reg0 或 reg1 的语句，就是覆盖。
          //      成立与不成立都不看循环，整份文件线性扫。
          if (/\bwhen_(lt|le|eq|ne|gt|ge)\b/.test(净)) {
            // 本条 when 之前（同行前半段 + 往回连续几行）有没有重摆比较位。
            //   【2026-12-16 第三轮再修】只查同行前半段不够：真实写法 when 独占一行，
            //   重摆在前几行（判断工具箱自检.wu:37 when_ge → 38 set 0 → 39 set 1 → 40 when_eq）。
            //   往回看到「最近一次 when_* 或循环/环尾」为止——那是本条比较位的有效来源区间。
            // 本条 when 之前（同行前半段 + 往回若干行）有没有**成对重摆**比较位。
            //   【2026-12-16 第三轮再修·关键】前两版都把「见过任意一条 set 0 或 set 1」当成重摆，
            //   于是工位7 复现用例里第 5 行 sys:math(set, 0, 3) —— 那条**正是造成覆盖的语句** ——
            //   被当成了重摆，该报的报不出（实测两次报 0）。逐行打日志才看见：
            //     行4 when_lt｜ 行6 when_lt 前重摆=true
            //   真重摆是 set 0 与 set 1 **都在**（比较要两个数）；只写一个是半个位，仍是覆盖。
            let 本条前重摆了 = false
            {
              // 摆比较位有三种合法写法，都要认：
              //   a) sys:math(set, 0|1, …)  —— 原生
              //   b) sys:cmp(…)             —— 比较原语本身会摆好比较位
              //   c) 库力晶往 reg0/reg1 放常数，实测世界里的写法是「装常数(1, 2)」＝reg1←2
              //      （种子359_主导侧先磨耗.wu:66-68 = set 0 → 装常数(1,2) → when_eq，完全正确）
              //   不能把所有库力晶都当重摆（那会变哑闸），只认名字里带「常数」的放常数力晶。
              const 本行when前2 = 净.slice(0, 净.search(/\bwhen_(lt|le|eq|ne|gt|ge)\b/))
              let 有0 = /(?:sys|系统):math\(\s*set\s*,\s*0\s*,|装常数\s*\(\s*0\s*,/.test(本行when前2)
              let 有1 = /(?:sys|系统):math\(\s*set\s*,\s*1\s*,|装常数\s*\(\s*1\s*,/.test(本行when前2)
              let 有cmp = /(?:sys|系统):cmp\s*\(/.test(本行when前2)
              for (let k = i - 1; !(有cmp || (有0 && 有1)) && k >= 0; k--) {
                const P = 行[k].replace(/#.*$/, '')
                if (!P.trim()) continue
                // 遇到上一条 when_* 就停：再往前摆的比较位属于上一次比较。
                if (/\bwhen_(lt|le|eq|ne|gt|ge)\b/.test(P)) break
                if (/(?:sys|系统):math\(\s*set\s*,\s*0\s*,|装常数\s*\(\s*0\s*,/.test(P)) 有0 = true
                if (/(?:sys|系统):math\(\s*set\s*,\s*1\s*,|装常数\s*\(\s*1\s*,/.test(P)) 有1 = true
                if (/(?:sys|系统):cmp\s*\(/.test(P)) 有cmp = true

              }
              本条前重摆了 = 有cmp || (有0 && 有1)
            }
            // 【2026-12-16 封版】只切 reg1 不算覆盖：分档写法 reg0 设一次不动、reg1 逐档切换，
            //   141 个真程序只剩的 4 处全是这形态。失效条件写在 cases/坑判据.cases 里。
            const 真覆盖 = 上次when后改过比较位 !== null && String(上次when后改过比较位).slice(0, 3) !== 'r1:'
            if (上次when行 !== null && 真覆盖 && !本条前重摆了) {
              坑.push({
                行: 号, 类: '比较位被覆盖',
                症状: `第 ${上次when行} 行与第 ${号} 行的两条 when_* 之间，比较位 reg0/reg1 被改过`
                  + `（第 ${上次when后改过比较位} 行），且本条 when_* 之前没有重摆；第二次比较读的不是第一次想比较的数`,
                修法: '两条比较之间别再写 reg0/reg1；要比较新值就在第二次 when_* 前重新摆好 reg0 与 reg1',
                判据: 'when_* 只读 reg0/reg1（实测 cmp 落哪个寄存器都不影响）。'
                  + '工位7 用例：set 0,1 / set 1,2 / when_lt（比 1<2）/ set 0,3 / when_lt（实际比 3<2）——'
                  + '执笔人以为在比同一个数，实际不是。此错与是否在循环内无关。'
                  + '本条 when 前重摆了比较位就是合法写法，不报。',
              })
            }
            上次when行 = 号
            上次when后改过比较位 = null
          } else if (上次when行 !== null && 上次when后改过比较位 === null) {
            // 本行不是 when_*：看它是否改写比较位。
            //   改 reg0 或 cmp → 记行号（真覆盖）；只改 reg1 → 记 'r1:行号'（分档切换，不算覆盖）。
            //   一旦记成真覆盖，后面的 set 1 不许把它顶成 'r1:'（首版就是这样漏掉一条真覆盖）。
            const 已真覆盖 = String(上次when后改过比较位 || '').slice(0, 3) !== 'r1:' && 上次when后改过比较位 !== null
            if (!已真覆盖) {
              if (/(?:sys|系统):math\(\s*(?:set|addto|multo|subto|divto)\s*,\s*0\s*,/.test(净)) {
                上次when后改过比较位 = 号
              } else if (/(?:sys|系统):cmp\s*\(/.test(净)) {
                上次when后改过比较位 = 号
              } else if (/(?:sys|系统):math\(\s*(?:set|addto|multo|subto|divto)\s*,\s*1\s*,/.test(净)) {
                上次when后改过比较位 = 'r1:' + 号
              }
            }
          }
          // ④ 【2026-12-16 收到实测后退档：删】
          //   初版报「seqput 第一实参是寄存器」→ 只吃字面量。实测反驳：
          //   progs/判据强度探针.wu:23 写 sys:seqput(reg5, 0, reg3)，而它的外部用例 5/5 全过
          //   （1²+…+n² 对 n=3,4,5,6,10 全一致）⟹ 该写法**可用**，报它就是误报。
          //   我先前「seqput(reg0,0,1) 读回 0」的真正原因是序列 1 里本来没写数据（seqlen 报 0 格），
          //   不是 seqput 不收寄存器。判据建在误读上，删掉更可信。
          // ⑤ 同一文件里既有 countfile 的第三类用法（缺第二个实参）
          if (/sys:countfile\s*\(\s*[^,)]+\s*\)/.test(净)) {
            坑.push({
              行: 号, 类: 'countfile缺词',
              症状: 'countfile 只给了一个实参',
              修法: '要两个：sys:countfile(路径, 词)',
              判据: '缺词会报「用法：sys:countfile(路径, 词)」',
            })
          }
          // ⑥ 被词法吞掉的词当实参
          //   【2026-12-16 按工位7 方向四扩】原来只查 countfile。词法覆写表（main.c:7342）是**整词覆写、
          //   全程序生效、参数里也照翻**，所以任何「吃一个词当实参」的原语都会被吞：
          //   seqat / strcount / linerange / countfile / recall / shell_count 等。这里按原语名逐个开表，
          //   不写成一个泛正则——泛正则会误报（例如把路径里的字当词）。
          const 吞 = ['循环', '冲突', '封装', '组合', '叠加', '律', '跃迁', '选']
          const 吃词原语 = ['countfile', 'seqat', 'strcount', 'linerange', 'recall', 'shell_count', 'count', 'contains']
          for (const w of 吞) {
            for (const 原 of 吃词原语) {
              const re = new RegExp('(?:sys|系统):' + 原 + '\\s*\\([^)]*[,，]\\s*' + w + '\\s*[,，\\)]')
              if (re.test(净)) {
                坑.push({
                  行: 号, 类: '词被词法吞',
                  症状: `把「${w}」当 ${原} 的实参`,
                  修法: '该词被解释器中文→英文覆写表吃掉（main.c:7342），参数会被擦空或错位；换同义双字词',
                  判据: '实测 2026-12-16：8 个词被吞，其中「组合」不报错但把后续参数全抹掉，最阴。'
                    + '覆写是整词、全程序生效、参数里也照翻，所以凡是吃词的原语都受影响，不只 countfile',
                })
                break
              }
            }
          }
          // ⑦ 【2026-12-16 收到实测后退档：删】初版前提是「同一行注释写了 >= 却用 when_lt」＝可能丢了等号。
          //   实测：世界 141 个程序命中 4 处，逐条看全是**正常的教学注释**——
          //   感官_全.wu:32 / 感官_判文件.wu:28 写的是「判 >= 用 when_le，判 > 用 when_lt，别混」，
          //   热回写.wu:13 写的是「用 when_lt 逆着写」，种子1292:8 是「同日修好 when_lt 方向」的校验记录。
          //   没有一处是真的把 >= 写成 when_lt。注释里的字不能当代码用，删掉。
        }
        return {
          ok: true, dir, act: '坑',
          行数: 行.length,
          坑数: 坑.length,
          坑,
          口径: '报这些：词被词法吞／when 缺比较位／比较位被覆盖／countfile 缺词。'
            + '【2026-12-16 第三轮·按工位7 五条方向改】'
            + '比较位被覆盖：判据从「同一寄存器被写两次」改为「两次 when_* 之间比较位被改过」——'
            + '旧判据只看循环内，工位7 用例三次全漏，实际没通电；错在语义不在循环。'
            + 'when 缺比较位：回溯从硬编码 12 行改为「回溯到本函数起点，以见没见到比较位为准」。'
            + '词被词法吞：从只查 countfile 扩到 seqat/strcount/linerange/recall/shell_count 等吃词原语。'
            + '【第二轮用 141 个真实程序标定后删掉三类】「set 搬裸数字」命中 296 处 46 程序全是正常写法；'
            + '「seqput 收寄存器」命中的程序外部用例 5/5 全过；「when_lt 判等号」4 处全是教学注释。'
            + '拿不准的不报；误报一条这 act 就没人信。本条只读，不跑解释器。',
        }
      }
      if ((a.act === '量格' || (a.act === 'run' && a.写回 && (a.写回.自用 || a.写回.标签))) && a.确认 !== true) {
        return {
          ok: false, dir,
          error: '写盘动作要 确认:true（量格 会改 自用 与 material；run 写回 会改 自用）',
          动作: a.act, 提示: '只读世界另需 _世界身份.json 的 只读:false',
        }
      }

      // 2026-12-12 12号（跑账反查）：程序每跑一次记一行到 progs/_跑记.jsonl（文件，不是实体）。
      const 记跑账 = (entry) => {
        try {
          writeFileSync(join(dir, 'progs', '_跑记.jsonl'), JSON.stringify({ t: new Date().toISOString(), ...entry }) + '\n', { encoding: 'utf8', flag: 'a' })
        } catch (error) { /* 账记不下不挡主流程 */ }
      }
      // ── E361352 壳网旧忆（只读 recall + 用了回写壳网缓存）─────────────────────────
      //   召回只读 QIYUAN_SHELL_DB / D:/bianyiqi/shell_net.db（v3 15列：c0=id,c1=type,c3=hit,c7=strength,c9=内容），
      //   按 程序名/来源/源码关键词 提线索（同 D 路：只取 @ 知识节点，跳过 type5/6 与运行痕迹），top3。
      //   回写只在 存盘 时：命中旧忆 + 本次注入的记忆节点 memId → hit +1、strength +0.05（封顶 1.0，%.2f），
      //   tmp→rename 只改壳网缓存，绝不动世界日志。
      const 壳网库路 = () => String(process.env.QIYUAN_SHELL_DB || 'D:/bianyiqi/shell_net.db')
      const 旧忆停词 = new Set(['程序', '世界', '判据', '输出', '输入', '结果', '数值', '数据', '检查', '计算', '判断', '使用', '需要', '可以', '如果', '然后', '否则', '因为', '所以', '这个', '那个', '什么', '怎么', '一个', '我们', '你们', '他们', '以及', '或者', '时候', '函数', '参数', '变量', '文件', '目录', '运行', '调用', '返回', '开始', '结束', '注意', '说明', '例子', '示例', '格式', '数字', '内容', '系统', '问题', '方法', '方式', '位置', '时间', '本轮', '当前', '如下', '其中', '用于', '通过', '所有', '没有', '不是', '就是', '还是', '已经', '可能', '应该', '必须', 'prog', 'source', 'entity', '源码', '实体'])
      const 旧忆代码停词 = new Set(['sys', 'math', 'then', 'import', 'pain', 'crystal', 'force', 'explore', 'weigh', 'push', 'result', 'when_lt', 'when_eq', 'when_gt', 'const', 'return', 'function', 'true', 'false', 'null', 'undefined', 'while', 'for', 'let', 'var'])
      const 提旧忆词 = (线索们) => {
        const 词权 = new Map()
        const 加 = (w, 权) => {
          w = String(w || '').trim()
          if (w.length < 2) return
          const lw = w.toLowerCase()
          if (旧忆停词.has(w) || 旧忆停词.has(lw) || 旧忆代码停词.has(lw)) return
          if (/^[a-z][a-z0-9_-]*$/i.test(lw) && lw.length < 3) return
          词权.set(w, Math.max(词权.get(w) || 0, 权))
        }
        for (const 线 of (线索们 || [])) {
          const 名 = String((线 && 线.名) || '').replace(/^\(源码\)$/u, '').replace(/\.(?:wu|mjs|js)$/i, '')
          for (const p of 名.split(/[^A-Za-z0-9_\u4e00-\u9fff]+/u).filter(Boolean)) {
            if (/^[\u4e00-\u9fff]+$/.test(p)) {
              加(p, Math.min(9, p.length) + 3)
              for (let i = 0; i + 1 < p.length; i += 1) 加(p.slice(i, i + 2), 2)
            } else if (/^[A-Za-z][A-Za-z0-9_-]+$/.test(p)) 加(p, Math.min(12, p.length) + 3)
          }
          for (const 标签 of (Array.isArray(线 && 线.额外) ? 线.额外 : [线 && 线.额外]).filter(Boolean)) {
            for (const w of String(标签).match(/[\u4e00-\u9fff]{2,}|[A-Za-z][A-Za-z0-9_-]{2,}/g) || []) 加(w, Math.min(8, w.length) + 2)
          }
          const 源 = String((线 && 线.源) || '')
          for (const run of (源.match(/[\u4e00-\u9fff]{2,}/g) || [])) {
            for (let n = 2; n <= Math.min(4, run.length); n += 1) {
              for (let i = 0; i + n <= run.length; i += 1) 加(run.slice(i, i + n), n === 4 ? 4 : n === 3 ? 3 : 1.5)
            }
          }
          for (const w of (源.match(/[A-Za-z][A-Za-z0-9_]{3,}/g) || [])) 加(w, 3)
        }
        return [...词权.entries()].map(([w, 权]) => ({ w, 权 })).sort((x, y) => y.权 - x.权 || y.w.length - x.w.length || (x.w < y.w ? -1 : 1)).slice(0, 80)
      }
      const 旧忆召回 = (线索们, max = 3) => {
        const 词 = 提旧忆词(线索们)
        if (!词.length) return []
        let 文 = ''
        try { 文 = readFileSync(壳网库路(), 'utf8') } catch (error) { return [] }
        const 命中 = []
        for (const line of 文.split(/\r?\n/)) {
          if (!line.trim() || line.trim() === 'v3') continue
          const c = line.split('|')
          if (c.length < 15) continue
          const type = String(c[1] || '').trim()
          if (type === '5' || type === '6') continue
          const content = String(c[9] || '').replace(/\u001F/g, '|')
          if (!content.startsWith('@')) continue
          if (/^(?:\[20\d\d-|.*(?:P=|S=|auto))/.test(content)) continue
          let 分 = 0, 次数 = 0
          for (const { w, 权 } of 词) {
            if (content.includes(w)) { 分 += 权 * (w.length >= 3 ? 2 : 1); 次数 += 1 }
          }
          if (!次数) continue
          const st = Number(c[7] || 0)
          命中.push({ id: String(c[0] || '').trim(), 首40字: content.slice(0, 40), strength: Number.isFinite(st) ? Number(st.toFixed(2)) : 0, 分, 次数 })
        }
        命中.sort((a, b) => b.分 - a.分 || b.strength - a.strength || (a.id < b.id ? -1 : 1))
        return 命中.slice(0, max).map((x) => ({ id: x.id, 首40字: x.首40字, strength: x.strength }))
      }
      const 回写旧忆痕迹 = (ids) => {
        const 目标 = [...new Set((ids || []).map(String).filter(Boolean))]
        if (!目标.length) return null
        const 路 = 壳网库路()
        let 文 = ''
        try { 文 = readFileSync(路, 'utf8') } catch (error) { return { 更新: 0, 错: '壳网库读不到' } }
        const eol = 文.includes('\r\n') ? '\r\n' : '\n'
        const 有尾 = /\r?\n$/.test(文)
        const 行们 = 文.split(/\r?\n/)
        if (行们.length && 行们[行们.length - 1] === '') 行们.pop()
        const 目标集 = new Set(目标)
        const 项 = []
        for (let i = 0; i < 行们.length; i += 1) {
          const line = 行们[i]
          if (!line || line.trim() === 'v3') continue
          const c = line.split('|')
          if (c.length < 15) continue
          const id = String(c[0] || '').trim()
          if (!目标集.has(id)) continue
          const oldHit = Number(c[3] || 0)
          const oldSt = Number(c[7] || 0)
          const hit = (Number.isFinite(oldHit) ? Math.max(0, oldHit) : 0) + 1
          const st = Math.min(1.0, (Number.isFinite(oldSt) ? Math.max(0, oldSt) : 0) + 0.05)
          c[3] = String(hit)
          c[7] = st.toFixed(2)
          行们[i] = c.join('|')
          项.push({ id, hit, strength: Number(st.toFixed(2)) })
        }
        if (!项.length) return { 更新: 0, 项: [] }
        const tmp = 路 + '.dsh-' + process.pid + '-' + Date.now() + '.tmp'
        try {
          writeFileSync(tmp, 行们.join(eol) + (有尾 ? eol : ''), 'utf8')
          renameSync(tmp, 路)
        } catch (error) {
          try { if (existsSync(tmp)) unlinkSync(tmp) } catch (e2) { void e2 }
          return { 更新: 0, 错: '壳网回写失败：' + ((error && error.message) || String(error)) }
        }
        return { 更新: 项.length, 项 }
      }
      // 2026-12-12 12号（版本对账）：改 prog 正文却不加 v，等于行为和版本号脱钩。
      //   账本 progs/_版本.json 记 {v,h}，下次加载比对：v 没变而 h 变了就喊一声（不拦）。
      const 版本账路 = join(dir, 'progs', '_版本.json')
      const 读版本账 = () => {
        try { return JSON.parse(readFileSync(版本账路, 'utf8')) || {} } catch (error) { return {} }
      }
      let 版本警告 = null
      const 记版本 = (m) => {
        try {
          const b = 读版本账()
          b[m.名] = { v: m.v, h: m.h }
          writeFileSync(版本账路, JSON.stringify(b, null, 2), 'utf8')
        } catch (error) { /* 版本账记不下不挡主流程 */ }
      }
      if (a.act === 'trail') {
        const p = join(dir, 'progs', '_跑记.jsonl')
        let rows = []
        try {
          rows = readFileSync(p, 'utf8').trim().split(/\r?\n/).filter(Boolean)
            .map((s) => { try { return JSON.parse(s) } catch (e) { return null } })
            .filter(Boolean)
        } catch (error) {
          return { ok: true, dir, act: 'trail', 条数: 0, 说明: '还没有跑记（progs/_跑记.jsonl 不存在）' }
        }
        const h = a.h ? String(a.h).trim() : ''
        const 名 = a.名 ? String(a.名).trim() : ''
        // 2026-12-12 12号：run 行按 含标签["程序:<名>"] 记，没有 名 字段 ⟹ 按名反查要认标签，
        //   否则 trail{名:x} 对 run 恒 0（第12任实测 grow=0/23 行）。r.名 优先，标签兜底。
        const 名命中 = (r, n) => {
          if (!n) return true
          if (r.名 === n) return true
          const 标签组 = Array.isArray(r.含标签) ? r.含标签 : []
          return 标签组.some((t) => {
            const m = String(t).match(/^程序[:：]\s*(.+)$/)
            return m ? m[1].trim() === n : false
          })
        }
        const hit = rows.filter((r) => (!h || r.h === h) && 名命中(r, 名))
        return { ok: true, dir, act: 'trail', 条数: hit.length, 行: hit.slice(-50) }
      }

      // 2026-12-11 12号（A1 程序账本）：prog 读 <dir>/progs/<名>.wu，头键=值，正文当 source。
      // 头行以 # 开头（吾语正文不会以 # 开头），第一行非 # 起就是正文。
      let progMeta = null
      let progBody = null
      if (a.prog !== undefined && a.prog !== null && String(a.prog).trim()) {
        const progName = String(a.prog).trim()
        if (!/^[\w\u4e00-\u9fa5.\-/]+$/.test(progName)) return { ok: false, dir, error: 'prog 名不合法' }
        const progPath = join(dir, 'progs', progName + '.wu')
        let raw = ''
        // 2026-12-12（程序盒子）：码存盒子（应用:<名> + 程序码:vN:），盒子靠 程序:<名> 引用；文件在先用作者稿，没了从盒子取；一名一盒，多了报错。
        let 来源 = '文件'
        let 扫错 = ''
        let 本地世 = null   // call 分支里上层 world 还没初始化（TDZ），要读实体就自己起一个只读实例
        let 盒头出 = undefined
        try { raw = readFileSync(progPath, 'utf8') } catch (error) {
          const 候选 = []
          try {
            // 这一段在 execute 顶部跑，mods/world 都还在 TDZ，所以自己动态载一次世界模块
            if (!本地世) 本地世 = placeWorldFor(dir, { world: await import(wireModuleUrl('world.mjs')) })
            for (const e of (本地世.list() || [])) {
              if (!e || e.removed) continue
              const ts = (Array.isArray(e.tags) ? e.tags : []).map(String)
              if (!ts.includes('应用:' + progName)) continue
              const 码 = ts.find((t) => /^程序码\s*[:：]/.test(t))
              const 头出 = ts.map((t) => (t.match(/^程序头\s*[:：]\s*out\s*=\s*(\d+)\s*$/) || [])[1]).find((x) => x !== undefined)
              if (码) 候选.push({ id: e.id, 码, 头出 })
            }
          } catch (error2) { 扫错 = (error2 && error2.message) || String(error2) }
          if (!候选.length) {
// 找不到程序时点名原因（中文名不可用 / 拼错）并列 progs 现有程序。
            let 提示 = ''
            if (/[^\x00-\x7F]/.test(String(progName || ''))) {
              提示 += '；⚠ 程序名含非 ASCII 字符——吾语程序名只认 [A-Za-z0-9_-]，中文名存得进去但读不回来'
            }
            let 现有 = []
            try {
              const 目录 = join(dir, 'progs')
              for (const f of readdirSync(目录)) {
                if (!f.toLowerCase().endsWith('.wu')) continue
                if (f.startsWith('.') || f.includes('.bak')) continue
                现有.push(f.replace(/\.wu$/i, ''))
              }
            } catch (error4) { /* progs 不存在就不列 */ }
            if (现有.length) {
              现有.sort()
              提示 += '；progs 下现有 ' + 现有.length + ' 个程序，前 12 个: ' + 现有.slice(0, 12).join(' / ')
            } else {
              提示 += '；progs 目录是空的或不存在（先照 模板.wu 写一个）'
            }
            return { ok: false, dir, error: '找不到程序: ' + progPath + '（也没有 应用:' + progName + ' 的程序盒子）' + 提示 + (扫错 ? '；扫实体时出错: ' + 扫错 : '') }
          }
          if (候选.length > 1) return { ok: false, dir, error: '有 ' + 候选.length + ' 个程序盒子都叫 应用:' + progName + '（' + 候选.slice(0, 3).map((c) => c.id).join(' / ') + '），不知道用哪个' }
          const m2 = 候选[0].码.match(/^程序码\s*[:：]\s*(?:v([A-Za-z0-9]+)\s*[:：]\s*)?(.*)$/)
          try { raw = Buffer.from((m2 && m2[2]) || '', 'base64url').toString('utf8') } catch (error3) {
            return { ok: false, dir, error: '程序盒子 ' + 候选[0].id + ' 的 程序码 解不开' }
          }
          if (!String(raw).trim()) return { ok: false, dir, error: '程序盒子 ' + 候选[0].id + ' 的程序码解出来是空正文' }
          来源 = '实体:' + 候选[0].id
          盒头出 = 候选[0].头出
        }
        raw = String(raw).replace(/^\uFEFF/, '')
        const rows = raw.split(/\r?\n/)
        const meta = {}
        let li = 0
        for (; li < rows.length; li++) {
          if (!/^\s*#/.test(rows[li])) break
          const m = rows[li].match(/^\s*#\s*([^:：]+)\s*[:：]\s*(.*)$/)
          if (m) meta[m[1].trim().toLowerCase()] = m[2].trim()
        }
        const body = rows.slice(li).join('\n').trim()
        if (!body) return { ok: false, dir, error: '程序正文为空: ' + progPath }
        progMeta = {
          名: progName,
          v: meta.v || meta.version || '?',
          h: createHash('sha256').update(body, 'utf8').digest('hex').slice(0, 16),
          输入: meta.input || meta.in || null,
          输出: meta.output || meta.out || null,
          判据: meta.check || null,
        }
        // 从程序盒子取来的只有正文（头键存在标签里，没有 # out）：存码时落的 程序头:out=N 是声明；
        // 旧盒子没有这条标签才 fallback 8（2026-12-20 E243498）。
        if (!progMeta.输出 && 来源 !== '文件') progMeta.输出 = 盒头出 === undefined ? '8' : String(盒头出)
        {
          const 旧 = 读版本账()[progMeta.名]
          if (旧 && String(旧.v) === String(progMeta.v) && 旧.h !== progMeta.h) {
            版本警告 = '程序 ' + progMeta.名 + ' 正文变了但 v 没加一（账上 v=' + 旧.v + ' h=' + 旧.h + '，现在 v=' + progMeta.v + ' h=' + progMeta.h + '）'
          }
        }
        progBody = body
        a.source = body
      }
      let mods = null
      try {
        mods = {
          world: await import(wireModuleUrl('world.mjs')),
          checkers: await import(wireModuleUrl('checkers.mjs')),
          extract: await import(wireModuleUrl('extract.mjs')),
        }
      } catch (error) {
        return { ok: false, error: 'wire modules failed to load: ' + ((error && error.message) || error) }
      }
      const world = placeWorldFor(dir, mods)
      // 量格（2026-12-12 liangge-1）：成员数＝wire_query 街区表同实现同输入（extractFromDir+districtBands）；world.all() 是另一个集合（含坞/待办/碑等），别冒充。
      if (a.act === '量格') {
        let axm = null
        let slm = null
        try {
          axm = await import(wireModuleUrl('axes.mjs'))
          slm = await import(wireModuleUrl('semantic-layout.mjs'))
        } catch (error) {
          return { ok: false, dir, act: '量格', error: 'wire modules failed to load: ' + ((error && error.message) || error) }
        }
        const vocab = readAxisVocab(dir, axm.parseVocabulary)
        const coords = readAxisCoords(dir)
        if (!vocab) return { ok: false, dir, act: '量格', error: '没有 ' + WIRE_AXES_FILE + ' 词表，格序无从谈起（先把词表放进世界目录）' }
        let 文本 = []
        try { 文本 = mods.extract.extractFromDir(dir) } catch (error) {
          return { ok: false, dir, act: '量格', error: '文本侧抽不出实体: ' + ((error && error.message) || error) }
        }
        // 2026-12-12 12号（口径统一）：与 op:"格" 共用 cellTable，不再各拼一遍
        const 表 = slm.cellTable(文本, { 按坐标: true, vocab, coords })
        const 计 = new Map(表.格.map((c) => [String(c.格), c.数量]))
        const 未归类 = 表.未归类
        // 上色：数量 → 材质（4 红 / 5 橙 / 47 金 / 32 灰）
        const 色 = (n) => (n >= 20 ? 4 : n >= 10 ? 5 : n >= 1 ? 47 : 32)
        // 格序 = 词表声明序（断 × 界）：全格都列，空格也列（数量 0）—— 不自造顺序
        const 量 = axm.allCells(vocab).map((格) => {
          const 数量 = 计.get(格) || 0
          return { 格, 数量, 色: 色(数量) }
        })
        // 合计取「进格的实体总数」（= 街区表各格相加），不是 量 里各格的求和——
        //   万一出现半格（'晶/?'）它不在全格表里，按 量 求和会把它悄悄丢掉。
        const 合计 = 表.合计
        // 【写进哪里】格长实体：标签 格场·我的格，id 形如 格长-<断序>-<界序>（词表声明序，0 起）。
        const 轴值 = vocab.顺序.map((名) => vocab.轴.get(名) || [])
        const 换自用 = (tags, n) => tags.filter((t) => !/^自用[:：]/.test(t)).concat(['自用:' + n])
        const 改 = []
        const 命中 = new Set()
        for (const e of (world.list() || [])) {
          if (!e || e.removed) continue
          const tags = (Array.isArray(e.tags) ? e.tags : []).map(String)
          if (!tags.includes('格场·我的格')) continue
          const m = String(e.id || '').match(/^格长-(\d+)-(\d+)$/)
          if (!m) continue
          const i = Number(m[1])
          const j = Number(m[2])
          // 序号必须在词表范围内：超界 = 上一代词表的遗留格长，跳过（计入 缺格长）
          const 键 = 轴值[0][i] !== undefined && 轴值[1][j] !== undefined ? 轴值[0][i] + '/' + 轴值[1][j] : null
          if (!键) continue
          命中.add(String(e.id))
          const 数量 = 计.get(键) || 0
          const patch = {}
          const 新tags = 换自用(tags, 数量)
          if (新tags.join('\u0000') !== tags.join('\u0000')) patch.tags = 新tags
          if (Number(e.material) !== 色(数量)) patch.material = 色(数量)
          // 数没变就不写：量格可以反复调，不该每次都把 70 个格长的 version 推高
          if (Object.keys(patch).length) 改.push({ op: 'update', id: String(e.id), patch })
        }
        let 已写 = 0
        if (改.length) {
          const r = world.edit(改)
          if (!r || r.success !== true) {
            return {
              ok: false, dir, act: '量格', 格数: 量.length, 合计, 未归类, 量,
              缺格长: 量.length - 命中.size, 写失败: r,
              说明: '数算出来了，但世界写不进：磁盘一个字节没动，别按这份 量 当已落盘',
            }
          }
          const saved = persistWireWorld(dir, world, null, a)
          if (!saved || saved.ok !== true) {
            return { ok: false, dir, act: '量格', 格数: 量.length, 合计, 未归类, 量, 缺格长: 量.length - 命中.size, 存盘被拒: saved }
          }
          已写 = 改.length
        }
        const 缺格长 = 量.length - 命中.size
        // 2026-12-12 12号（T9 定期量格）：每次量格往 progs/_格账.jsonl 追一行，
        //   格子自己的数就有了历史，不用靠人记得跑过。
        try {
          writeFileSync(join(dir, 'progs', '_格账.jsonl'), JSON.stringify({
            t: new Date().toISOString(), 合计, 未归类,
            红: 量.filter((x) => x.色 === 4).map((x) => x.格),
            橙: 量.filter((x) => x.色 === 5).map((x) => x.格),
            世界版本: world.worldVersion(),
          }) + '\n', { encoding: 'utf8', flag: 'a' })
        } catch (error) { /* 账记不下不挡主流程 */ }
        // 2026-12-12 12号：无源实体 —— 活在世界上但没有 md 源头的那些（坞/待办/碑/格长），
        //   它们不属于任何一格。不给这个数，调用方会以为「合计就是全部」。
        const 文本id = new Set((文本 || []).map((e) => String(e && e.id)))
        let 无源 = 0
        let 活实体 = 0
        for (const e of (world.list() || [])) {
          if (!e || e.removed) continue
          活实体 += 1
          if (!文本id.has(String(e.id))) 无源 += 1
        }
        return {
          ok: true, dir, act: '量格',
          格数: 量.length, 合计, 未归类, 量, 已写, 缺格长,
          活实体, 无源实体: 无源,
          色标: '>=20→4 红｜10-19→5 橙｜1-9→47 金｜0→32 灰',
          说明: '数量取 wire_query 街区表同一口径（extractFromDir + districtBands 按坐标，不含未归类）；'
            + '已按格写进 格长-断序-界序 的 自用:<数量> 与 material'
            + '；世界层另有 ' + 无源 + ' 条无源实体不属于任何格（不进合计）'
            + (缺格长 ? '；' + 缺格长 + ' 个格没有格长实体，数没落地' : ''),
        }
      }
      // 2026-12-12 12号（共长账）：语言侧（progs/ 程序）与世界侧（实体标签 程序:<名>）对不对得上。
      //   世界长了能力却没程序 = 缺语言侧；程序写了却没方块用 = 孤儿程序；标签指向不存在的程序 = 幽灵。
      if (a.act === '共长') {
        // 2026-12-12 12号（体检·只读）：一次回执给四组数——格分布／程序资产／两层差／异常格。
        //   目的是"世界自己报健康状况"，不用人跑四条命令再自己拼。
        if (a.体检 === true) {
          const slm = await import(wireModuleUrl('semantic-layout.mjs'))
          const axm = await import(wireModuleUrl('axes.mjs'))
          const vocab = readAxisVocab(dir, axm.parseVocabulary)
          const coords = readAxisCoords(dir)
          let 文本2 = []
          try { 文本2 = mods.extract.extractFromDir(dir) } catch (error) { void error }
          const 表2 = vocab ? slm.cellTable(文本2, { 按坐标: true, vocab, coords }) : { 格: [], 合计: 0, 未归类: 0 }
          const 色2 = (n) => (n >= 20 ? 4 : n >= 10 ? 5 : n >= 1 ? 47 : 32)
          const 红2 = 表2.格.filter((c) => 色2(c.数量) === 4).map((c) => c.格 + '=' + c.数量)
          const 橙2 = 表2.格.filter((c) => 色2(c.数量) === 5).map((c) => c.格 + '=' + c.数量)
          let 盒子 = 0, 有码 = 0, 无源 = 0, 活 = 0
          const 文本id2 = new Set(文本2.map((e) => String(e && e.id)))
          for (const e of (world.list() || [])) {
            if (!e || e.removed) continue
            活 += 1
            const ts = (Array.isArray(e.tags) ? e.tags : []).map(String)
            if (ts.includes('程序盒子')) {
              盒子 += 1
              if (ts.some((t) => /^程序码\s*[:：]/.test(t))) 有码 += 1
            }
            if (!文本id2.has(String(e.id))) 无源 += 1
          }
          let 程序文件 = 0
          try { 程序文件 = readdirSync(join(dir, 'progs')).filter((f) => /\.wu$/i.test(f)).length } catch (error) { void error }
          return {
            ok: true, dir, act: '体检',
            格: { 总数: 表2.格.length, 进格: 表2.合计, 未归类: 表2.未归类, 红: 红2, 橙: 橙2 },
            程序: { 文件: 程序文件, 盒子, 有码, 差: 程序文件 - 盒子 },
            两层: { 文本: 文本2.length, 世界: 活, 无源, 文本未入册: 文本2.length - (活 - 无源) },
            判: (红2.length ? '红格 ' + 红2.length + ' 处要整；' : '无红格；')
              + (程序文件 !== 盒子 ? '程序文件与盒子数不等(' + 程序文件 + '/' + 盒子 + ')，重跑 存码{建盒子:true}；' : '程序资产齐；')
              + (无源 ? '无源实体 ' + 无源 + ' 条不进任何格；' : ''),
            说明: '只读：不写世界。红=≥20 条，橙=10-19；两层差是两个方向都会差的（文本有世界无 / 世界有文本无）',
          }
        }
        const progsDir = join(dir, 'progs')
        let files = []
        try { files = readdirSync(progsDir).filter((f) => /\.wu$/i.test(f)) } catch (error) { files = [] }
        const 用 = new Map()
        for (const e of (world.list() || [])) {
          if (!e || e.removed) continue
          for (const t of (Array.isArray(e.tags) ? e.tags : [])) {
            const m = String(t).match(/^程序[:：]\s*(.+)$/)
            if (m) { const n = m[1].trim(); 用.set(n, (用.get(n) || 0) + 1) }
          }
        }
        const 程序 = files.map((f) => {
          const 名 = f.replace(/\.wu$/i, '')
          let h = null
          let 模式 = 'run'
          let 用途 = null
          try {
            const raw = readFileSync(join(progsDir, f), 'utf8').replace(/^\uFEFF/, '')
            h = createHash('sha256').update(raw, 'utf8').digest('hex').slice(0, 16)
            // 2026-12-12 12号：call 专用程序（纯函数，如 闸/sum）本来就没有方块用，
            //   记成「孤儿」等于让验收口永远清不了。头键 `# 模式: call` 才归入 纯函数。
            if (/^#\s*模式\s*[:：]\s*call/im.test(raw.slice(0, 600))) 模式 = 'call'
            // 2026-12-12 12号：再加「用途」头键 —— 模板/探针/演示 本来就不该有方块，
            //   只有声明 用途: 场 却没人用的才算真孤儿（意见：孤儿清零才算两边一起长）。
            const m = raw.slice(0, 600).match(/^#\s*用途\s*[:：]\s*(\S+)/im)
            if (m) 用途 = m[1].trim()
          } catch (error) { h = null }
          return { 名, h, 模式, 用途, 用户: 用.get(名) || 0 }
        }).sort((x, y) => y.用户 - x.用户)
        const 程序名 = new Set(程序.map((p) => p.名))
        const 幽灵 = [...用.entries()].filter(([n]) => !程序名.has(n)).map(([n]) => n)
        return {
          ok: true, dir, act: '共长',
          程序: 程序.filter((p) => p.用户 > 0),
          孤儿: 程序.filter((p) => p.用户 === 0 && p.模式 !== 'call' && (p.用途 === '场' || p.用途 === null)).map((p) => p.名),
          纯函数: 程序.filter((p) => p.用户 === 0 && p.模式 === 'call').map((p) => p.名),
          非场件: 程序.filter((p) => p.用户 === 0 && p.模式 !== 'call' && p.用途 && p.用途 !== '场').map((p) => p.名 + '(' + p.用途 + ')'),
          幽灵,
          说明: '用户＝打 程序:<名> 标签的活实体数；孤儿＝没方块用且头键未标 模式:call 的程序；纯函数＝# 模式: call 的 call 专用程序；幽灵＝标签指向不存在的程序',
          世界版本: world.worldVersion(),
        }
      }
      // 2026-12-12 hezi-2：码标签新 程序码:v<版本>:<b64>、旧 程序码:<b64>（版本记"未知"）；解析只此一处，旧码不许读不出来。
      const 解析码标签 = (原始) => {
        const s = String(原始).replace(/^程序码\s*[:：]\s*/, '').replace(/\s+/g, '')
        const m = s.match(/^v([A-Za-z0-9]+)[:：](.*)$/)
        if (m) return { 版本: m[1], 码: m[2], 有版本: true }
        return { 版本: '未知', 码: s, 有版本: false }
      }
      // 2026-12-12 hezi-1：只取正文（头行之后）进码，base64url 天然过 tag 校验；按实体取码没有出数声明。
      if (a.act === '存码') {
        // 2026-12-12 12号：读 progs/<名>.wu 并编码成 程序码 标签——存码 与 建盒子 共用这一处，
        //   否则两份编码逻辑会各自漂移（版本段/去 BOM/头键解析先后都踩过坑）。
        const 读程序码 = (名) => {
          const 原 = String(readFileSync(join(dir, 'progs', 名 + '.wu'), 'utf8')).replace(/^\uFEFF/, '')
          const 行 = 原.split(/\r?\n/)
          const 头 = {}
          let 起 = 0
          for (; 起 < 行.length; 起++) {
            if (!/^\s*#/.test(行[起])) break
            const m = 行[起].match(/^\s*#\s*([^:：]+)\s*[:：]\s*(.*)$/)
            if (m) 头[m[1].trim().toLowerCase()] = m[2].trim()
          }
          const 正文 = 行.slice(起).join('\n').trim()
          const 净 = String(头.v || 头.version || '').trim().replace(/^[vV]/, '').replace(/[^A-Za-z0-9]/g, '')
          const d = new Date()
          const p2 = (n) => String(n).padStart(2, '0')
          const 版本 = 净 || ('' + d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate()) + 'T' + p2(d.getHours()) + p2(d.getMinutes()))
          const 头出 = (String(头.out || '').match(/^\s*(\d+)/) || [])[1]
          const 出数 = 头出 === undefined ? null : Math.max(0, Math.min(12, Number(头出)))
          return { 正文, 净, 版本, 出数, 码标: '程序码:v' + 版本 + ':' + Buffer.from(正文, 'utf8').toString('base64url') }
        }
        // 2026-12-12（程序即资产·批量）：给 progs/ 每个程序建 app-<名> 盒子；一名一盒，已存在只补码。
        if (a.建盒子 === true) {
          let 名单 = []
          try {
            名单 = readdirSync(join(dir, 'progs')).filter((f) => /\.wu$/i.test(f)).map((f) => f.replace(/\.wu$/i, ''))
          } catch (error) { return { ok: false, dir, act: '建盒子', error: '读不到 progs/: ' + ((error && error.message) || error) } }
          名单.sort()
          const 已建 = []
          const 跳过 = []
          const 失败 = []
          let i = 0
          for (const 名 of 名单) {
            try {
              let 目标 = null
              for (const e of (world.list() || [])) {
                if (!e || e.removed) continue
                const ts = (Array.isArray(e.tags) ? e.tags : []).map(String)
                if (ts.includes('应用:' + 名)) { 目标 = e; break }
              }
              const { 正文, 码标, 出数 } = 读程序码(名)
              const 头标 = 出数 === null ? null : '程序头:out=' + 出数
              if (!正文) { 失败.push(名 + ':正文空'); continue }
              if (!目标) {
                const 新盒标签 = ['应用:' + 名, '程序盒子', 码标]
                if (头标) 新盒标签.push(头标)
                const r = world.add({
                  id: 'app-' + 名, type: 'plugin',
                  bbox: [2700 + (i % 6) * 8, 0, 1700 + Math.floor(i / 6) * 8, 2, 2, 2],
                  material: 4, anchored: true, tags: 新盒标签, links: [],
                })
                if (!r || r.success !== true) { 失败.push(名 + ':' + ((r && r.error_code) || '建盒子被拒')); continue }
                已建.push('app-' + 名)
                i += 1
              } else {
                const ts = (Array.isArray(目标.tags) ? 目标.tags : []).map(String)
                const 新 = ts.filter((t) => !/^程序码\s*[:：]/.test(t) && !/^程序头\s*[:：]\s*out\s*=/.test(t)).concat([码标, ...(头标 ? [头标] : [])])
                // 2026-12-12：程序盒子必须是 section，否则 place 三带不收（固定区带只数 section），会停在手给坐标与旧布局重叠。
                const 补丁 = String(目标.type) === 'section' ? { tags: 新 } : { tags: 新, type: 'section' }
                const u = world.update(String(目标.id), 补丁)
                if (!u || u.success !== true) { 失败.push(名 + ':补码被拒'); continue }
                跳过.push(String(目标.id))
              }
            } catch (error) { 失败.push(名 + ':' + ((error && error.message) || error)) }
          }
          const 存b = persistWireWorld(dir, world, mods.checkers && mods.checkers.runAll, a)
          return {
            ok: true, dir, act: '建盒子', 程序数: 名单.length,
            建了: 已建.length, 补码: 跳过.length, 失败: 失败.length,
            已建列表: 已建.slice(0, 8), 补码列表: 跳过.slice(0, 8), 失败列表: 失败.slice(0, 5),
            提示: '每个程序一个 app-<名> 盒子（应用:<名> + 程序码:vN:）；之后盒子靠 程序:<名> 引用，progs/ 是作者稿',
            已存盘: 存b && 存b.ok !== false,
          }
        }
        const 实体id = String(a.实体 || '').trim()
        // 【口径闸·存码前】2026-12-12 W2：闸=_tmp/R1/口径闸v3.mjs（退出码1=判据对不上）；路径运行时取；闸不在就放行（开发期闸，fail-closed 会堵死别人的存码）。
        if (a.去码 !== true && String(a.程序 || '').trim()) {
          const 闸脚本 = join(resolveWorkspaceDir(ctx) || process.cwd(), '_tmp', 'R1', '口径闸v3.mjs')
          const 待查 = join(dir, 'progs', String(a.程序).trim() + '.wu')
          if (existsSync(闸脚本) && existsSync(待查)) {
            let 闸出 = ''
            let 闸码 = 0
            try {
              闸出 = execFileSync(process.execPath, [闸脚本, 待查], {
                windowsHide: true, encoding: 'utf8', timeout: 60000,
                env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
              })
            } catch (e) {
              闸码 = (e && typeof e.status === 'number') ? e.status : -1
              闸出 = String((e && e.stdout) || '')
            }
            if (闸码 !== 0) {
              return {
                ok: false, dir, act: '存码', 口径闸: 闸码 === 1 ? '对不上' : '闸出错', 退出码: 闸码,
                error: 闸码 === 1
                  ? '口径闸：判据与代码对不上，拒绝存码（先改判据或改代码，再存）'
                  : '口径闸：闸自己非 0 退出，拒绝存码（免成哑闸）',
                输出: String(闸出).split(/\r?\n/).filter(Boolean).slice(0, 12),
              }
            }
          }
        }
        // 2026-12-12 12号（批量存码）：一格子一盒子的意义在“每个盒子自己带程序码”；
        //   70 个格长逐个调 70 次不现实。给 含标签:[…] 就一次钉上去（多个标签=都要有）。
        const 批标 = Array.isArray(a.含标签) ? a.含标签.map(String).filter(Boolean) : []
        // 2026-12-12 12号（去码）：同一份逻辑钉 71 个盒子＝71 份 184 字标签，减掉的复杂度是 0
        //   （本来就是一个程序）。带 去码:true 就按 含标签 批量剥掉 程序码:，保留盒子本身。
        if (a.去码 === true) {
          if (!批标.length) return { ok: false, dir, act: '存码', error: '去码 需要 含标签:[…]（只剥这些盒子上的 程序码:）' }
          const 剥 = []
          for (const e of (world.list() || [])) {
            if (!e || e.removed) continue
            const ts = (Array.isArray(e.tags) ? e.tags : []).map(String)
            if (!批标.every((t) => ts.includes(t))) continue
            const 留 = ts.filter((t) => !/^程序码\s*[:：]/.test(t))
            if (留.length === ts.length) continue
            const w0 = world.update(String(e.id), { tags: 留 })
            if (w0 && w0.success === true) 剥.push(String(e.id))
          }
          if (剥.length) {
            const 存1 = persistWireWorld(dir, world, mods.checkers && mods.checkers.runAll, a)
            if (!存1 || 存1.ok !== true) return { ok: false, dir, act: '存码', 存盘被拒: 存1 }
          }
          return { ok: true, dir, act: '去码', 剥了: 剥.length, 实体: 剥.slice(0, 5), 提示: '已剥掉这些盒子上的 程序码: 标签，盒子与其它标签不动' }
        }
        if (!实体id && 批标.length) {
          const 程序名0 = String(a.程序 || '').trim()
          if (!程序名0) return { ok: false, dir, act: '存码', error: '存码 需要 程序:<progs 名>' }
          if (!/^[\w\u4e00-\u9fa5.\-/]+$/.test(程序名0)) return { ok: false, dir, act: '存码', error: '程序 名不合法' }
          const 程序路0 = join(dir, 'progs', 程序名0 + '.wu')
          let 原0 = ''
          try { 原0 = readFileSync(程序路0, 'utf8') } catch (error) {
            return { ok: false, dir, act: '存码', error: '找不到程序: ' + 程序路0 }
          }
          原0 = String(原0).replace(/^\uFEFF/, '')
          const { 正文: 正文0, 码标: 新码标, 版本: 版本0, 出数: 出数0 } = 读程序码(程序名0)
          const 批头标 = 出数0 === null ? null : '程序头:out=' + 出数0
          if (!正文0) return { ok: false, dir, act: '存码', error: '程序正文为空: ' + 程序路0 }
          const 命中批 = []
          const 跳过批 = []
          for (const e of (world.list() || [])) {
            if (!e || e.removed) continue
            const ts = (Array.isArray(e.tags) ? e.tags : []).map(String)
            if (!批标.every((t) => ts.includes(t))) continue
            const 旧0 = ts.filter((t) => !/^程序码\s*[:：]/.test(t) && !/^程序头\s*[:：]\s*out\s*=/.test(t)).concat([新码标, ...(批头标 ? [批头标] : [])])
            if (旧0.join('\u0000') === ts.join('\u0000')) { 跳过批.push(String(e.id)); continue }
            const w0 = world.update(String(e.id), { tags: 旧0 })
            if (w0 && w0.success === true) 命中批.push(String(e.id))
            else 跳过批.push(String(e.id))
          }
          if (命中批.length) {
            const 存0 = persistWireWorld(dir, world, mods.checkers && mods.checkers.runAll, a)
            if (!存0 || 存0.ok !== true) return { ok: false, dir, act: '存码', 存盘被拒: 存0 }
          }
          return {
            ok: true, dir, act: '存码', 程序: 程序名0, 版本: 版本0, 字节: Buffer.byteLength(正文0, 'utf8'),
            标签: '程序码:v' + 版本0 + ':' + 码0.slice(0, 16) + '…',
            写了: 命中批.length, 已是最新: 跳过批.length,
            实体: 命中批.slice(0, 5), 跳过: 跳过批.slice(0, 5),
            提示: '批量存码：' + 批标.join('+') + ' → ' + 命中批.length + ' 个盒子各自带上这条程序码',
          }
        }
        if (!实体id) return { ok: false, dir, act: '存码', error: '存码 需要 实体:<实体id>，或 含标签:[…] 批量钉' }
        const 程序名 = String(a.程序 || '').trim()
        if (!程序名) return { ok: false, dir, act: '存码', error: '存码 需要 程序:<progs 名>' }
        if (!/^[\w\u4e00-\u9fa5.\-/]+$/.test(程序名)) return { ok: false, dir, act: '存码', error: '程序 名不合法' }
        const 目标 = world.get(实体id)
        if (!目标 || 目标.removed) return { ok: false, dir, act: '存码', error: '找不到实体: ' + 实体id }
        const 程序路 = join(dir, 'progs', 程序名 + '.wu')
        let 原 = ''
        try { 原 = readFileSync(程序路, 'utf8') } catch (error) {
          return { ok: false, dir, act: '存码', error: '找不到程序: ' + 程序路 }
        }
        原 = String(原).replace(/^\uFEFF/, '')
        const 行 = 原.split(/\r?\n/)
        const 头 = {}
        let 起 = 0
        for (; 起 < 行.length; 起++) {
          if (!/^\s*#/.test(行[起])) break
          const m = 行[起].match(/^\s*#\s*([^:：]+)\s*[:：]\s*(.*)$/)
          if (m) 头[m[1].trim().toLowerCase()] = m[2].trim()
        }
        const 正文 = 行.slice(起).join('\n').trim()
        if (!正文) return { ok: false, dir, act: '存码', error: '程序正文为空: ' + 程序路 }
        const 头出 = (String(头.out || '').match(/^\s*(\d+)/) || [])[1]
        const 出数 = 头出 === undefined ? null : Math.max(0, Math.min(12, Number(头出)))
        const 头标 = 出数 === null ? null : '程序头:out=' + 出数
        const 字节 = Buffer.byteLength(正文, 'utf8')
        const 码 = Buffer.from(正文, 'utf8').toString('base64url')
        // 2026-12-12 hezi-2（版本）：版本段只含字母数字——标签里不许出现半角逗号/竖线，
        //   头里的 v 可能是 "v3" / "3" / "1.0"，去掉前导 v 后再滤成字母数字；滤空了就用日期秒。
        const 头版本原 = String(头.v || 头.version || '').trim()
        const 版本净 = 头版本原.replace(/^[vV]/, '').replace(/[^A-Za-z0-9]/g, '')
        const 日期秒 = (() => {
          const d = new Date()
          const p = (n) => String(n).padStart(2, '0')
          return '' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + 'T' + p(d.getHours()) + p(d.getMinutes())
        })()
        const 版本 = 版本净 || 日期秒
        const 版本来源 = 版本净 ? '头键 v' : '日期秒（头行没有 v）'
        const 旧标签 = (Array.isArray(目标.tags) ? 目标.tags : []).map(String)
        // 写入前删掉该实体**所有** 程序码: 开头的旧标签（含旧格式无版本段的），只留新的这一条。
        const 新标签 = 旧标签.filter((t) => !/^程序码\s*[:：]/.test(t) && !/^程序头\s*[:：]\s*out\s*=/.test(t)).concat(['程序码:v' + 版本 + ':' + 码, ...(头标 ? [头标] : [])])
        if (新标签.join('\u0000') === 旧标签.join('\u0000')) {
          return {
            ok: true, dir, act: '存码', 实体: 实体id, 版本, 版本来源, 字节, 码长: 码.length, 替换: false,
            提示: '这条实体上的 程序码:v' + 版本 + ' 已经就是这份程序，没有写盘',
          }
        }
        const 写 = world.update(String(目标.id), { tags: 新标签 })
        if (!写 || 写.success !== true) {
          return {
            ok: false, dir, act: '存码', 实体: 实体id,
            error: '写入被拒', 原因: (写 && 写.error_code) || 'unknown',
            message: (写 && 写.message) || null, 细节: ((写 && 写.violated_constraints) || []).slice(0, 5),
          }
        }
        const 存 = persistWireWorld(dir, world, mods.checkers && mods.checkers.runAll, a)
        if (!存 || 存.ok !== true) {
          return { ok: false, dir, act: '存码', 实体: 实体id, 存盘被拒: 存 }
        }
        return {
          ok: true, dir, act: '存码', 实体: 实体id, 版本, 版本来源, 字节, 码长: 码.length,
          替换: 旧标签.some((t) => /^程序码\s*[:：]/.test(t)),
          标签: '程序码:v' + 版本 + ':' + 码.slice(0, 24) + '…',
          提示: '正文已编码进 程序码:v' + 版本 + ': 标签（base64url）；call/提码{实体:"' + 实体id + '"} 可直接取码',
        }
      }
      // 2026-12-12 hezi-2（提码）：把实体上那条 程序码 解回正文。**只读**——不 world.update、
      //   不 persistWireWorld、不写盘：取出来是为了比，不是为了改。
      if (a.act === '提码') {
        const 实体id = String(a.实体 || '').trim()
        if (!实体id) return { ok: false, dir, act: '提码', error: '提码 需要 实体:<实体id>' }
        const 目标 = world.get(实体id)
        if (!目标 || 目标.removed) return { ok: false, dir, act: '提码', error: '找不到实体: ' + 实体id }
        const 码标签 = (Array.isArray(目标.tags) ? 目标.tags : []).map(String).filter((t) => /^程序码\s*[:：]/.test(t))
        if (!码标签.length) {
          return { ok: false, dir, act: '提码', 实体: 实体id, error: '实体 ' + 实体id + ' 没有 程序码: 标签（先用 act:"存码" 把程序存进实体）' }
        }
        if (码标签.length > 1) {
          return {
            ok: false, dir, act: '提码', 实体: 实体id, 条数: 码标签.length, 码标签: 码标签.slice(0, 5).map((t) => t.slice(0, 40) + '…'),
            error: '实体 ' + 实体id + ' 有 ' + 码标签.length + ' 条 程序码: 标签，不知道取哪条（重跑 act:"存码" 会覆盖成一条）',
          }
        }
        const 解 = 解析码标签(码标签[0])
        let 正文 = ''
        try { 正文 = Buffer.from(解.码, 'base64url').toString('utf8') } catch (error) {
          return { ok: false, dir, act: '提码', 实体: 实体id, 版本: 解.版本, error: '程序码 解不开: ' + ((error && error.message) || error) }
        }
        // 同 call：base64url 解码宽容，坏字符会被丢掉，必须回编码比对，否则半截码当正文交出去。
        if (Buffer.from(正文, 'utf8').toString('base64url') !== 解.码) {
          return { ok: false, dir, act: '提码', 实体: 实体id, 版本: 解.版本, error: '程序码 不是合法的 base64url（解码后回编码对不上）' }
        }
        if (!正文.trim()) return { ok: false, dir, act: '提码', 实体: 实体id, 版本: 解.版本, error: '程序码 解出来是空正文' }
        return {
          ok: true, dir, act: '提码', 实体: 实体id, 版本: 解.版本, 正文,
          字节: Buffer.byteLength(正文, 'utf8'), 码长: 解.码.length, 只读: true,
        }
      }
      // 2026-12-12（A2 函数级 v2）：判据键=值、回执四元组；实体码走同一执行路径（prog 优先）；对拍必须放在 call 块之外、转调 bench.mjs。
      if (a.act === '对拍') {
          const 名 = Array.isArray(a.程序) ? a.程序.map(String)
            : (a.程序 ? [String(a.程序)] : [])
          const 脚本 = resolve(ROOT, 'bench', 'bench.mjs')
          try {
            const 出 = execFileSync(process.execPath, [脚本, ...名], {
              cwd: resolve(ROOT, 'bench'),
              windowsHide: true, encoding: 'utf8', timeout: 600000,
              env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
            })
            const 行 = String(出).split(/\r?\n/).filter(Boolean)
            return {
              ok: true, dir, act: '对拍',
              结果: 行,
              合计: 行.find((l) => l.includes('合计')) || '',
              提醒: '全绿只等于「两套独立写法在这些用例上一致」，不等于判据可信（bench/README.md）',
            }
          } catch (e) {
            const 出 = String((e && e.stdout) || '')
            const 行 = 出.split(/\r?\n/).filter(Boolean)
            return { ok: false, dir, act: '对拍', 结果: 行, error: String((e && e.message) || e) }
          }
      }
        // 2026-12-12（跨格体检）：三条规则＝档码只许 0/1/3/7/15、过核=1 必伴随 界面50=4、六档全等＝同一阈。
        if (a.act === '体检') {
          const 要 = Array.isArray(a.含标签) ? a.含标签.map(String) : []
          const 全部 = typeof world.all === 'function' ? world.all() : []
          const 选中 = 全部.filter((e) => e && !e.removed
            && 要.every((t) => (e.tags || []).map(String).includes(t)))
          const 取 = (e, t) => {
            const p = t + ':'
            const x = (e.tags || []).map(String).find((s) => s.startsWith(p))
            return x ? Number(x.slice(p.length)) : NaN
          }
          const 违规 = []
          const 合法档 = [0, 1, 3, 7, 15]
          for (const e of 选中) {
            const 档 = 取(e, '档')
            if (Number.isFinite(档) && !合法档.includes(档)) 违规.push({ id: e.id, 规则: '档码非法', 值: 档 })
            // sec 的规则①：档必须是 2^n−1（位码），且位数自洽 —— 光查值域抓不到 6/7 互换这类错位。
            if (Number.isFinite(档) && 档 > 0 && (档 & (档 + 1)) !== 0) {
              违规.push({ id: e.id, 规则: '档码不是 2^n−1（位码被错位）', 值: 档 })
            }
            const 核 = 取(e, '过核')
            const 界50 = 取(e, '界面50')
            // sec 的规则③：**双向**蕴含。单向只抓「过核却没翻」，抓不到「翻了却没判过核」。
            if ((核 === 1) !== (界50 === 4)) 违规.push({ id: e.id, 规则: '过核与界面50 不同真', 过核: 核, 界面50: 界50 })
            const 六档 = ['界面5', '界面10', '界面20', '界面50', '界面75', '界面100'].map((t) => 取(e, t))
            // 2026-12-12 校准（第一版在真场上有 8 条假正例）：**全 0 不算**。
            //   一格四邻与自己都是 0 时，六个阈怎么变都是 0 —— 那是真平，不是阈没读进来。
            if (六档.every((x) => Number.isFinite(x)) && new Set(六档).size === 1 && 六档[0] !== 0) {
              违规.push({ id: e.id, 规则: '六档全等（疑阈没读进来）', 值: 六档[0] })
            }
            // hunter 建议的「确定性值域」：零假阳性，不依赖任何场景。
            //   这四个量的合法范围是**判据给的**，不是数据给的——出了范围只可能是写错或被覆盖。
            for (const [名, 低, 高] of [['过核', 0, 1], ['层', 0, 2], ['秩', 0, 4], ['稳健', 0, 1e9]]) {
              const v = 取(e, 名)
              if (Number.isFinite(v) && (v < 低 || v > 高)) {
                违规.push({ id: e.id, 规则: '值域越界：' + 名, 值: v, 允许: [低, 高] })
              }
            }
          }
          // hunter 的第③条建议（确定性、零假阳性）：**秩 不能超过真实邻数**。
          //   秩＝四邻中严格小于自己的个数，上限就是「有几面真有邻」：内格 4、边格 3、角格 2。
          //   角格出现 秩=4 只可能是缺邻被补成 0/己之后虚增的——正是「看着像满分峰」那种错。
          //   邻数按 bbox 面对面子相邻算（同族内），不依赖 id 命名，所以换片场也成立。
          {
            const 邻数表 = new Map()
            // 第一版按「面对面子接触」算，结果全场邻数=0——因为场上的块之间有 4 格街，根本不接触。
            //   改成按**中心距最近邻步长**判：dx、dz 里有一个恰好等于步长（取本族里最小的非零中心距），
            //   另一个为 0。这样换一片场、换一种摆放都能自己量出步长，不写死 6。
            const 中 = (B) => [B[0] + B[3] / 2, B[2] + B[5] / 2]
            let 步长 = Infinity
            for (let i = 0; i < 选中.length; i++) {
              const a = 选中[i]; if (!Array.isArray(a.bbox)) continue
              const [ax, az] = 中(a.bbox)
              for (let j = i + 1; j < 选中.length; j++) {
                const b = 选中[j]; if (!Array.isArray(b.bbox)) continue
                const [bx, bz] = 中(b.bbox)
                const dx = Math.abs(ax - bx), dz = Math.abs(az - bz)
                if ((dx === 0) !== (dz === 0)) { const d = dx || dz; if (d > 0 && d < 步长) 步长 = d }
              }
            }
            if (!Number.isFinite(步长)) 步长 = 6
            const 面接 = (A, B) => {
              const [ax, az] = 中(A), [bx, bz] = 中(B)
              const dx = Math.abs(ax - bx), dz = Math.abs(az - bz)
              return (dx === 步长 && dz === 0) || (dz === 步长 && dx === 0)
            }
            for (const a of 选中) {
              if (!Array.isArray(a.bbox)) continue
              let n = 0
              for (const b of 选中) {
                if (a === b || !Array.isArray(b.bbox)) continue
                if (面接(a.bbox, b.bbox)) n++
              }
              邻数表.set(a.id, n)
            }
            for (const e of 选中) {
              const 秩v = 取(e, '秩')
              const n = 邻数表.get(e.id)
              if (Number.isFinite(秩v) && Number.isFinite(n) && 秩v > n) {
                违规.push({ id: e.id, 规则: '秩超过真实邻数（缺邻被虚增）', 秩: 秩v, 邻数: n })
              }
            }
          }
          // sec 的规则②：**函数依赖**。`档` 只是 `自用` 的函数（档码场只读自己），
          //   所以「自用相同、档不同」= 有一格是旧版本或被别人写的；逐格断言看不见这种。
          {
            const 依赖 = new Map()
            for (const e of 选中) {
              const 自 = 取(e, '自用')
              const 档v = 取(e, '档')
              if (!Number.isFinite(自) || !Number.isFinite(档v)) continue
              if (!依赖.has(自)) 依赖.set(自, new Set())
              依赖.get(自).add(档v)
            }
            for (const [自, 档集] of 依赖) {
              if (档集.size > 1) 违规.push({ 规则: '自用相同却档不同（函数依赖被破）', 自用: 自, 档: [...档集] })
            }
          }
          return {
            ok: true, dir, act: '体检',
            检查: 选中.length, 违规数: 违规.length, 违规: 违规.slice(0, 20),
            // sec 点出的我漏掉的维度：**写者与写序**。标签只记最终状态，不记谁写的、第几次写；
            //   两个程序写同一槽时最终状态仍自洽，数据却已在过程中被冲掉（我踩的「暂存位被偷冲成 0」正是它）。
            //   可机械化的近似：同一族下若挂着不止一个 `程序:` 标签 → 混写嫌疑。
            混写: (() => {
              const 集 = new Set()
              for (const e of 选中) {
                for (const t of (e.tags || []).map(String)) if (/^程序\s*[:：]/.test(t)) 集.add(t)
              }
              return 集.size > 1
                ? { 嫌疑: true, 写者数: 集.size, 清单: [...集] }
                : { 嫌疑: false, 写者数: 集.size || 0 }
            })(),
            规则: ['档码 ∈ {0,1,3,7,15}', '过核=1 ⇒ 界面50=4', '六档不得全等'],
            提醒: '体检只抓「数之间不自洽」；每格算得对不对归 对拍（act:"对拍"）',
          }
        }
      if (a.act === 'call') {
        // 【2026-12-16 工位7lead 加·源码直升】为什么：
        //   此前摸吾语原语语义只能走宿主的 wuyu桥接.js（终端），因为 wu_world 只吃 progs/ 里的文件。
        //   实测代价：写感官_节奏时 wu_world 跑三轮都只看到 [50,90,0]，看不出「四条 when 全执行、
        //   最后一条恒胜」；改走终端一行行跑，一次就定位。
        //   ⟹ 给 源码 一个口子：直接喂一段吾语正文，走与 prog/实体 完全相同的执行路径
        //   （同一份 跑一遍、同一套入映射与出读取、同样记跑记），不必先落文件。
        //   与 prog 同时给时 prog 优先（prog 有头键、有 v/h 指纹，源码没有）。
        if (!progBody && a.源码 !== undefined && a.源码 !== null && String(a.源码).trim()) {
          const 正文 = String(a.源码)
          progMeta = {
            名: '(源码)',
            v: '源码',
            h: createHash('sha256').update(正文, 'utf8').digest('hex').slice(0, 16),
            输入: null,
            输出: 8,
            判据: null,
            来源: '源码',
          }
          progBody = 正文
          a.source = 正文
        }
        if (!progBody && a.实体 !== undefined && a.实体 !== null && String(a.实体).trim()) {
          const 实体id = String(a.实体).trim()
          const 目标 = world.get(实体id)
          if (!目标 || 目标.removed) return { ok: false, dir, act: 'call', error: '找不到实体: ' + 实体id }
          const 码标签 = (Array.isArray(目标.tags) ? 目标.tags : []).map(String).filter((t) => /^程序码\s*[:：]/.test(t))
          if (!码标签.length) {
            return { ok: false, dir, act: 'call', error: '实体 ' + 实体id + ' 没有 程序码: 标签（先用 act:"存码" 把程序存进实体）' }
          }
          if (码标签.length > 1) {
            return { ok: false, dir, act: 'call', error: '实体 ' + 实体id + ' 有 ' + 码标签.length + ' 条 程序码: 标签，不知道用哪条（重跑 act:"存码" 会覆盖成一条）' }
          }
          // 2026-12-12 hezi-2（版本）：码标签现在带版本段 程序码:v<版本>:<b64>，旧格式无版本段时版本记 '未知'。
          const 解 = 解析码标签(码标签[0])
          const 码 = 解.码
          const 版本 = 解.版本
          let 正文 = ''
          try { 正文 = Buffer.from(码, 'base64url').toString('utf8') } catch (error) {
            return { ok: false, dir, act: 'call', error: '程序码 解不开: ' + ((error && error.message) || error) }
          }
          // Buffer 的 base64url 解码很宽容（坏字符直接丢），必须回编码比对，否则半截码会当正文跑。
          if (Buffer.from(正文, 'utf8').toString('base64url') !== 码) {
            return { ok: false, dir, act: 'call', error: '程序码 不是合法的 base64url（解码后回编码对不上）' }
          }
          if (!正文.trim()) return { ok: false, dir, act: 'call', error: '实体 ' + 实体id + ' 的程序码 解出来是空正文' }
          const 头出标签 = (Array.isArray(目标.tags) ? 目标.tags : []).map(String).map((t) => (t.match(/^程序头\s*[:：]\s*out\s*=\s*(\d+)\s*$/) || [])[1]).find((x) => x !== undefined)
          // 2026-12-20 E243498：旧盒子（存码早于 程序头:out 标签）没有这条标签，曾一律 fallback 8，
          //   实测 app-认知_回声失联诊 out:3 却回 5 个 [-46,1,46,1,0]。旧盒子按「同正文的账本程序」补读 out：
          //   仅当 progs/<应用名>.wu 去头后的正文与盒子程序码解出的正文逐字相同才认（防账本已改、盒子仍是旧码时张冠李戴）。
          let 实体出数 = 头出标签
          let 出数来源 = '程序头标签'
          if (实体出数 === undefined) {
            const 标签表 = (Array.isArray(目标.tags) ? 目标.tags : []).map(String)
            const 应用名 = (标签表.map((t) => (t.match(/^应用\s*[:：]\s*(.+?)\s*$/) || [])[1]).find(Boolean))
              || (实体id.startsWith('app-') ? 实体id.slice(4) : '')
            if (应用名) {
              try {
                const 账原 = String(readFileSync(join(dir, 'progs', 应用名 + '.wu'), 'utf8')).replace(/^\uFEFF/, '')
                const 账行 = 账原.split(/\r?\n/)
                const 账头 = {}
                let 账起 = 0
                for (; 账起 < 账行.length; 账起++) {
                  if (!/^\s*#/.test(账行[账起])) break
                  const 账m = 账行[账起].match(/^\s*#\s*([^:：]+)\s*[:：]\s*(.*)$/)
                  if (账m) 账头[账m[1].trim().toLowerCase()] = 账m[2].trim()
                }
                const 账正文 = 账行.slice(账起).join('\n').trim()
                const 账出 = (String(账头.out || '').match(/^\s*(\d+)/) || [])[1]
                if (账正文 && 账正文 === 正文.trim() && 账出 !== undefined) { 实体出数 = 账出; 出数来源 = '账本同文' }
              } catch (error) { /* 没有同名账本或读不到：保持 fallback 8 */ }
            }
          }
          progMeta = {
            名: 实体id,
            v: 版本,
            h: createHash('sha256').update(正文, 'utf8').digest('hex').slice(0, 16),
            输入: null,
            // 实体调用出数：存码时由程序头 # out 写进 程序头:out=N；旧盒子无此标签时按同文账本补读；再没有才 fallback 8
            输出: 实体出数 === undefined ? 8 : Math.max(0, Math.min(12, Number(实体出数))),
            判据: null,
            来源: '实体',
            出数来源,
          }
          progBody = 正文
          a.source = 正文
        }
        if (!progBody) return { ok: false, dir, act: 'call', error: 'call 需要 prog:<名>（账本程序）／源码:<吾语正文>／实体:<实体id> 三者之一' }
        const 入 = Array.isArray(a.输入) ? a.输入.map(Number) : []
        if (入.some((v) => !Number.isFinite(v))) return { ok: false, dir, error: '输入必须是数字数组' }
        // 头键 out 常带说明尾注（如 `# out: 3 => reg8=…`）：只取开头的整数，不能 Number(整串) 得 NaN→0
        const 出数 = Math.max(0, Math.min(12, Number((String(progMeta.输出 ?? '').match(/^\s*(\d+)/) || [])[1]) || 0))
        // 2026-12-19：有些程序先 sys:result 出真值，再做置信折算/择高，后者会改 reg8..13。
        // wu_world 过去无条件在末尾再追加 sys:result(reg8..)，读到的是被轨迹改过的数。
        // 这类自带 sys:result 的程序：不再追加，改把程序最后 出数 个 RESULT 当归一化出参。
        const 自带结果 = String(progBody).split(/\r?\n/).some((line) => !line.trim().startsWith('#') && /sys:result\s*\(/.test(line))
        // 与 wu_run/wu_call 共用 跑吾语核心：前导/入参/reg14/save/危险闸/出参读回同源
        // 探针/程序体里的危险原语统一过 危险闸；a.allowDanger:true 才同时放 denyOS=0。
        const 跑一遍 = async (入x) => {
          const 结果 = await 跑吾语核心({
            dir, root: a.root, timeoutMs: a.timeoutMs, save: 存盘,
            memory: a.memory !== false, allowDanger: a.allowDanger,
            输入: 入x, 体: progBody, 结果数: 自带结果 ? 0 : 出数,
            宿主桥: true, 桥深度: Number(a.__bridgeDepth) || 0, exec,
          })
          if (结果.拦) return { 拦: 结果.拦, 记忆id: 结果.记忆id }
          if (结果.错) return { rr: { ok: false, error: 结果.错 }, out: '', 出: [], 记忆id: 结果.记忆id }
          return { rr: 结果.r, out: 结果.out, 出: (自带结果 && 出数 > 0 ? 结果.出.slice(-出数) : 结果.出), 记忆id: 结果.记忆id }
        }
        const r1 = await 跑一遍(入)
        if (r1.拦) return { ...r1.拦, dir, act: 'call', prog: progMeta }
        const r = r1.rr
        const out = r1.out
        const 出 = r1.出
        const 记忆id = r1.记忆id
        const echo = out.split(/\r?\n/).map((s) => s.trim())
          .filter((s) => s && !s.startsWith('[') && !s.startsWith('Input file'))
        const 判据原文 = echo.filter((s) => /^#判据[:：]/.test(s)).map((s) => s.replace(/^#判据[:：]\s*/, ''))
        // 判据必须是 键=值（11号 2026-12-12 定）：自由文本插件只能靠正则猜。
        const 判据 = 判据原文.map((s) => {
          const o = {}
          for (const part of s.split(';')) {
            const i = part.indexOf('=')
            if (i > 0) o[part.slice(0, i).trim()] = part.slice(i + 1).trim()
          }
          return o
        })
        const okCall = !!(r.ok && (!r.assertions || r.assertions.failed === 0) && !r.truncated)
        let 探 = null
        if (a.探) {
          // 2026-12-12 12号：只喂 +1 会误报——输出饱和的程序（熔断 0/1、布尔、截断）在 +1 那侧
          //   本来就不变。改成 +1 与 −1 各探一次，两边都不变才判「不敏感」。
          const 入2 = 入.map((v) => v + 1)
          const r2 = await 跑一遍(入2)
          const ok2 = !!(r2.rr.ok && (!r2.rr.assertions || r2.rr.assertions.failed === 0) && !r2.rr.truncated)
          const 入3 = 入.map((v) => v - 1)
          const r3 = await 跑一遍(入3)
          const ok3 = !!(r3.rr.ok && (!r3.rr.assertions || r3.rr.assertions.failed === 0) && !r3.rr.truncated)
          const 同 = (x) => JSON.stringify(x.出.slice(0, 出数)) === JSON.stringify(出.slice(0, 出数))
          const 同2 = 同(r2)
          const 同3 = 同(r3)
          const 相同 = 同2 && 同3
          探 = {
            入2, 出2: ok2 ? r2.出.slice(0, 出数) : [],
            入3, 出3: ok3 ? r3.出.slice(0, 出数) : [],
            相同,
            提示: 相同
              ? '输出对输入不敏感（+1 与 −1 两次探测结果都不变）——要么它本来就不依赖输入，要么算错了'
              : '输入敏感（+1 或 −1 至少一次输出变了）',
           }
        }
        const 四元组 = { 名: progMeta.名, h: progMeta.h, 世界版本: world.worldVersion(), checksum: world.checksum() }
        const 旧忆 = 旧忆召回([{ 名: progMeta.名, 源: progBody || String(a.source || a.源码 || ''), 额外: [progMeta.来源 || ''] }])
        // 2026-12-20 工位7_lead15：旧忆回写改为显式 用了:[id] —— 不再把「被想起」当「被用过」。
        const 用了旧忆 = (Array.isArray(a.用了) ? a.用了 : []).map((x) => String(x).trim()).filter(Boolean)
        const 可回写旧忆 = new Set([...旧忆.map((x) => String(x.id)), ...(记忆id !== null && 记忆id !== undefined ? [String(记忆id)] : [])])
        const 真用了旧忆 = [...new Set(用了旧忆)].filter((id) => 可回写旧忆.has(id))
        const 旧忆回写 = 存盘 && 真用了旧忆.length
          ? 回写旧忆痕迹(真用了旧忆)
          : null
        记跑账({ act: 'call', 名: progMeta.名, h: progMeta.h, 世界版本: 四元组.世界版本, checksum: 四元组.checksum, ok: okCall })
        if (okCall) 记版本(progMeta)
        return {
          ok: okCall, dir, act: 'call', prog: progMeta,
          入, 出: okCall ? 出.slice(0, 出数) : [], 可信: okCall,
          判据, 判据原文, 回显: echo.slice(0, 10),
          四元组,
          ...(旧忆.length ? { 旧忆 } : {}),
          ...(旧忆回写 && 旧忆回写.更新 ? { 旧忆回写 } : {}),
          ...(旧忆回写 && 旧忆回写.错 ? { 旧忆回写错: 旧忆回写.错 } : {}),
          ...(记忆id === null && a.memory !== false ? { 记忆: '未注入' } : {}),
          ...(r1 && r1.首次 ? { 首次: true, 记忆说明: r1.记忆说明 } : {}),
          ...(版本警告 ? { 版本警告 } : {}),
          ...(探 ? { 探 } : {}),
          断言: r.assertions, truncated: r.truncated, problems: r.problems,
          错误类别: okCall ? null : (r.失败类别 || null),
        }
      }
      const list = (world.list() || []).filter((e) => e && !e.removed && Array.isArray(e.bbox))
      if (!list.length) return { ok: false, dir, error: '这个世界还是空的：先 wire_place' }

      // ── 只处理被触及的子集（H16：全量往返在大世界上不稳，也没必要） ──
      // 【0 与空数组不许静默变成「全部」】实测过：`limit:0` 会跑全量 110 条、`ids:[]` 也跑全量。
      //   写 0 的本意多半是"不要任何"，静默反转成"全都要"是所有默认值里最危险的一种。
      if (a.limit !== undefined && a.limit !== null) {
        const n = Number(a.limit)
        if (!Number.isFinite(n) || n <= 0) {
          return { ok: false, dir, error: 'limit 必须是正整数；想处理全部就别传这个参数' }
        }
      }
      if (a.ids !== undefined && a.ids !== null) {
        if (!Array.isArray(a.ids)) return { ok: false, dir, error: 'ids 必须是数组' }
        if (!a.ids.length) {
          return { ok: false, dir, error: 'ids 是空数组；想处理全部就别传这个参数' }
        }
      }
      let picked = list
      const wantIds = Array.isArray(a.ids) ? a.ids.map(String) : null
      if (wantIds && wantIds.length) {
        // 【槽序必须跟调用方给的 ids 顺序一致】原来用 list.filter(...)，
        //   拿到的是**世界顺序**而不是调用方给的顺序 —— 实测（2026-12-08 lab-world）：
        //   传 ids=[1ab2, 1c55, 7f75]，reg12 槽 0 读到的却是 1c55 的 x=30。
        //   后果：调用方用 reg12[i] 定位「第 i 个实体」会静默错位，而返回里看不出来。
        //   现在按 wantIds 逐个取，顺序 = 入参顺序；找不到的 id 直接丢掉（不占槽位）。
        const byId = new Map(list.map((e) => [String(e.id), e]))
        picked = wantIds.map((id) => byId.get(id)).filter(Boolean)
      }
      // 2026-12-12 12号（字符串通道·选择）：宿主读标签做筛选，语言只拿到选中的块。
      //   「方块带程序号」的第一步：先按 程序:<名> 标签选出该跑这段逻辑的方块。
      if (a.含标签 !== undefined && a.含标签 !== null) {
        const 要 = (Array.isArray(a.含标签) ? a.含标签 : [a.含标签]).map(String).filter(Boolean)
        if (!要.length) return { ok: false, dir, error: '含标签 不能是空数组' }
        picked = picked.filter((e) => {
          const tags = Array.isArray(e.tags) ? e.tags.map(String) : []
          return 要.every((t) => tags.includes(t))
        })
      }
      // 标签筛完再切 limit（顺序反了就会先拿世界前 N 条、再被标签筛成 0）。
      if (!(Array.isArray(a.ids) && a.ids.length) && Number(a.limit) > 0) {
        picked = picked.slice(0, Math.trunc(Number(a.limit)))
      }
      if (!picked.length) return { ok: false, dir, error: '筛选后一个实体都没有（检查 ids / limit）' }
      // 【2026-12-19 lead】run 每步重新从 world.list() 取块，绕过了 picked —— 补 选定Id，limit/ids 才真生效。
      const 选定Id = new Set(picked.map((e) => String(e.id)))

      // 2026-12-12 12号：实体「自用」编号（标签 自用:<n>）——方块携带的那个数。
      const 自用Of = (e) => {
        const t = (Array.isArray(e.tags) ? e.tags : []).map(String).find((s) => /^自用[:：]\s*-?\d+/.test(s))
        return t ? Number(t.split(/[:：]/)[1]) : 0
      }

      // 2026-12-12 12号（方块带程序号）：按实体标签 程序:<名> 选出该跑的块，
      //   入=自用，出=自用（写回要 写回:{自用:true}）。这是「世界自己跑」的第一块砖。
      if (a.act === 'run') {
        // 2026-12-12 12号（tick）：一次调用连走 步数 步，每步重新选块（生出来的下一步就能跑）。
        //   停止条件：到步数上限 / 无变化 / 失败（整步未落）。外部按这个入口就能驱动世界。
        const 步数 = Math.max(1, Math.min(100, Math.trunc(Number(a.步数) || 1)))
        const 要标签 = a.含标签 !== undefined && a.含标签 !== null
          ? (Array.isArray(a.含标签) ? a.含标签 : [a.含标签]).map(String).filter(Boolean)
          : []
        if (!要标签.length) return { ok: false, dir, error: 'run 需要 含标签（用 程序:<名> 标签选出该跑的块）' }
        const 步报 = []
        const 旧忆线索 = []
        // 2026-12-12 第4任（prober 的建议）：**干跑**。只读角色（子代理）没法验证 run，
        //   因为 run 必写 自用 / 必落盘。`干跑:true` 时照常算，但不写回、不落盘，只把前 20 条结果带回来。
        const 干跑 = a.干跑 === true
        const 本跑存盘 = 存盘 && !干跑 // 干跑=只读（不写回世界、不落壳网/医案）
        const 干跑样本 = []
        // 2026-12-12 12号：run 也要在跑记里留指纹。原先只记 含标签，trail 按名/指纹查不到 run 行。
        const 记忆id = (a.memory === false || 干跑) ? null : await 记忆节点id(dir, { save: 本跑存盘, root: a.root, timeoutMs: a.timeoutMs, bypassQueue: Number(a.__bridgeDepth) > 0 })
        const 程序指纹 = new Map()
        // 2026-12-12 12号（可配置邻域）：只换方向，不加槽位。
        const 向表 = { 左: [-1, 0], 右: [1, 0], 上: [0, 1], 下: [0, -1], 左上: [-1, 1], 右上: [1, 1], 左下: [-1, -1], 右下: [1, -1] }
        const 邻域向 = (Array.isArray(a.邻域) && a.邻域.length === 4)
          ? a.邻域.map((s) => 向表[String(s).trim()] || null)
          : [向表.左, 向表.右, 向表.上, 向表.下]
        if (邻域向.some((d) => !d)) return { ok: false, dir, error: '邻域 只认 左/右/上/下/左上/右上/左下/右下，且必须 4 个' }
        let 停 = '到步数上限'
        for (let s = 0; s < 步数; s++) {
          const 本步 = (world.list() || []).filter((e) => e && !e.removed && Array.isArray(e.bbox))
            .filter((e) => {
              const tags = Array.isArray(e.tags) ? e.tags.map(String) : []
              return 要标签.every((t) => tags.includes(t))
            })
            .filter((e) => 选定Id.has(String(e.id)))
          if (!本步.length) { 停 = '没有带这些标签的块'; break }
          const 跑 = []
          const 失败 = []
          const 生行 = []
          const 灭行 = []
          const 写回表 = []
        // 2026-12-12 12号（邻居）：按 x/z 排成一列，每个方块拿「自己 + 前邻 + 后邻」的自用当输入。
        //   这是「方块之间互相影响」的最小形式；扩散/生长类程序靠它。
        const 序 = 本步.slice().sort((x, y) => (x.bbox[0] - y.bbox[0]) || (x.bbox[2] - y.bbox[2]))
        // 同步语义：所有入参先按**本轮开始前**的自用算好，再统一写回——
        //   否则后面的方块会读到前面刚写的新值（顺序决定结果，不是世界在长）。
        const 自用表 = new Map(序.map((e) => [e.id, 自用Of(e)]))
        // 2026-12-12 12号（二维四邻）：按中心相对方向取最近的一个；没有就用自己的值。
        const 中心 = (e2) => [e2.bbox[0] + e2.bbox[3] / 2, e2.bbox[2] + e2.bbox[5] / 2]
        const 取邻 = (e2, dx2, dz2) => {
          const [cx, cz] = 中心(e2)
          let best = null
          let bestD = Infinity
          for (const o of 序) {
            if (o.id === e2.id) continue
            const [ox, oz] = 中心(o)
            const ddx = ox - cx
            const ddz = oz - cz
            // 2026-12-12 12号：加斜向。轴向语义与旧版等价（ddx>0.1 且 |ddz|≤|ddx|）。
            let ok
            if (dx2 !== 0 && dz2 !== 0) ok = (ddx * dx2 > 0.1) && (ddz * dz2 > 0.1)
            else if (dx2 !== 0) ok = (ddx * dx2 > 0.1) && Math.abs(ddz) <= Math.abs(ddx)
            else ok = (ddz * dz2 > 0.1) && Math.abs(ddx) <= Math.abs(ddz)
            if (!ok) continue
            const d = Math.hypot(ddx, ddz)
            if (d < bestD) { bestD = d; best = o }
          }
          return best
        }
        // 相对位置找人（#灭:dx,dz）：按中心距离取最近的，超过 6 格就不算。
        const 找相对 = (e2, dx2, dz2) => {
          const [cx, cz] = 中心(e2)
          const tx = cx + dx2 * 10
          const tz = cz + dz2 * 10
          let best = null
          let bestD = 6.1
          for (const o of 序) {
            if (o.id === e2.id) continue
            const [ox, oz] = 中心(o)
            const d = Math.hypot(ox - tx, oz - tz)
            if (d < bestD) { bestD = d; best = o }
          }
          return best
        }
        // 2026-12-12 12号（生位规则）：#生 原来只按 dx,dz 硬落点，两个相邻块同时往同一侧生
        //   就会撞格（后生那块被规则拒 = 整步不落）。生位:true 时改成「落点被占就顺次找空位」。
        const 撞格 = (a1, b1) => a1[0] < b1[0] + b1[3] && a1[0] + a1[3] > b1[0]
          && a1[2] < b1[2] + b1[5] && a1[2] + a1[5] > b1[2]
        const 找空位 = (x0, z0) => {
          const 试 = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1],
            [2, 0], [-2, 0], [0, 2], [0, -2], [2, 2], [-2, 2], [2, -2], [-2, -2]]
          const 活 = (world.list() || []).filter((o) => o && !o.removed && Array.isArray(o.bbox))
          for (const [a1, b1] of 试) {
            const x = x0 + a1 * 10
            const z = z0 + b1 * 10
            const q = [x, 0, z, 2, 2, 2]
            if (!活.some((o) => 撞格(q, o.bbox))) return { x, z }
          }
          return null
        }
        for (let idx = 0; idx < 序.length; idx++) {
          const e = 序[idx]
          const tags = Array.isArray(e.tags) ? e.tags.map(String) : []
          // 2026-12-12：允许显式 程序 覆盖块上 程序:<名>（一块一程序，换算法不必复制 70 块）；含标签 仍负责选块。
          const 指定程序 = a.程序 !== undefined && a.程序 !== null
            ? String(a.程序).trim().replace(/\.wu$/i, '')
            : ''
          const 标 = tags.find((t) => /^程序[:：]/.test(t))
          if (!标 && !指定程序) continue
          const progName = 指定程序 || 标.split(/[:：]/)[1].trim()
          const p = join(dir, 'progs', progName + '.wu')
          let raw = ''
          try { raw = readFileSync(p, 'utf8') } catch (error) { 失败.push({ id: e.id, 程序: progName, 报错: '找不到程序 ' + p }); continue }
          raw = String(raw).replace(/^\uFEFF/, '')
          const rows = raw.split(/\r?\n/)
          const meta = {}
          let li = 0
          for (; li < rows.length; li++) {
            if (!/^\s*#/.test(rows[li])) break
            const m = rows[li].match(/^\s*#\s*([^:：]+)\s*[:：]\s*(.*)$/)
            if (m) meta[m[1].trim().toLowerCase()] = m[2].trim()
          }
          const body = rows.slice(li).join('\n').trim()
          if (!body) { 失败.push({ id: e.id, 程序: progName, 报错: '程序正文为空' }); continue }
          { const k = progName + '\u0000' + body; if (!旧忆线索.some((x) => x.k === k)) 旧忆线索.push({ k, 名: progName, 源: body, 额外: [要标签.join(' '), String(meta['来源'] || meta['source'] || '')].filter(Boolean) }) }
          try { 程序指纹.set(progName, createHash('sha256').update(body, 'utf8').digest('hex').slice(0, 16)) } catch (error) { /* 指纹记不下不挡主流程 */ }
          const 自己 = 自用表.get(e.id)
          // 2026-12-12（可配置邻域/邻数注入）：邻域四选一；声明 # 邻数:regN 者缺失位补 0（否则己值混进邻和），四邻全缺时均值＝己是已知系统性偏置。
          const 邻数寄存器 = (() => {
            const m = String(meta['邻数'] || '').trim().match(/^reg(\d{1,2})$/i)
            return m ? Number(m[1]) : -1
          })()
          const 补零 = 邻数寄存器 >= 0 && 邻数寄存器 <= 15
          // 2026-12-12（# 内格: true，opt-in）：相等/众数/argmax 缺邻时两种填充都造假，宁可"没有标签"不写假标签。
          const 只内格 = String(meta['内格'] || '').trim().toLowerCase() === 'true'
          const 入 = [自己]
          let 邻数 = 0
          for (const d of 邻域向) {
            const o = 取邻(e, d[0], d[1])
            if (o) 邻数 += 1
            // 缺邻：默认用自己的值顶（边格语义，2026-12-12 实测确认）；声明了 邻数 的程序改补 0。
            入.push(o ? 自用表.get(o.id) : (补零 ? 0 : 自己))
          }
          if (只内格 && 邻数 < 4) continue
          // 2026-12-12：in>5 时第 6 个起从 a.输入 取（缺补 0）落 reg5…（与 call 入映射同序），带参数的场才能上真场。
          const 入数 = Math.max(5, Math.min(8, Math.trunc(Number(meta.in || meta.input) || 5)))
          // 2026-12-12（# 入标签: 偏；稳健，opt-in）：标签按序落 reg5、reg6…（排在输入前）；没有或非数字给 0。
          const 标签名表 = String(meta['入标签'] || '').split(/[;；,，\s]+/).map((s) => s.trim()).filter(Boolean)
          for (const 名 of 标签名表) {
            const 前缀 = 名 + ':'
            const 命中 = (e.tags || []).map(String).find((t) => t.startsWith(前缀))
            const v = 命中 ? Number(命中.slice(前缀.length)) : NaN
            入.push(Number.isFinite(v) ? v : 0)
          }
          const 参 = Array.isArray(a.输入) ? a.输入.map((v) => Number(v)) : []
          for (let k = 入.length; k < Math.max(入数, 入.length); k++) {
            入.push(Number.isFinite(参[k - 5]) ? 参[k - 5] : 0)
          }
          const 出数 = Math.max(0, Math.min(12, Number((String(meta.out || meta.output || '').match(/^\s*(\d+)/) || [])[1]) || 0))
          const 跑结果 = await 跑吾语核心({
            dir, root: a.root, timeoutMs: a.timeoutMs, save: 本跑存盘,
            memory: a.memory !== false, allowDanger: a.allowDanger,
            提前记忆id: 记忆id && 记忆id.memId !== null ? 记忆id.memId : null,
            宿主桥: true, 桥深度: Number(a.__bridgeDepth) || 0, exec,
            输入: 入,
            中段: 补零 ? ['sys:math(set, ' + 邻数寄存器 + ', ' + 邻数 + ') then'] : [],
            体: body, 结果数: 出数,
          })
          if (跑结果.拦) { 失败.push({ id: e.id, 程序: progName, 报错: 跑结果.拦.error, 命中: 跑结果.拦.命中 }); continue }
          const r = 跑结果.r || { ok: false, error: 跑结果.错 || 'runner error' }
          const outS = String(跑结果.out || '')
          const 出 = 跑结果.出 || []
          const ok = !!(r.ok && (!r.assertions || r.assertions.failed === 0) && !r.truncated)
          // 空转＝程序跑完了，既没吐数也没打印（第 3 层的粗版，only 模式拿不到 exec_delta）。
          跑.push({
            id: e.id, 程序: progName, 入, 出: ok ? 出.slice(0, 出数) : [], ok,
            空转: ok && outS.trim() === '',
            错误类别: ok ? null : (r.失败类别 || null),
            ...(ok ? {} : { 行: r.line ?? null, 力晶: r.failed_force ?? null }),
          })
          // 收集意图，不立刻动世界（整步原子：任何一块失败，这一步就全不落）。
          if (a.生) {
            for (const m of outS.matchAll(/#生[:：]\s*(-?\d+)\s*[,，]\s*(-?\d+)\s*[,，]\s*(-?\d+(?:\.\d+)?)/g)) {
              生行.push({ 块: e.id, 名: progName, dx: Number(m[1]), dz: Number(m[2]), v: Number(m[3]) })
            }
          }
          // #灭 = 自己死；#灭:dx,dz = 相对位置上的那个邻居死。
          for (const line of outS.split(/\r?\n/)) {
            const t = line.trim()
            if (!/^#灭/.test(t)) continue
            const mm = t.match(/^#灭[:：]\s*(-?\d+)\s*[,，]\s*(-?\d+)/)
            let 目标 = e.id
            if (mm) {
              const o = 找相对(e, Number(mm[1]), Number(mm[2]))
              目标 = o ? o.id : null
            }
            灭行.push({ 块: e.id, 目标 })
          }
          if (ok && 出.length && a.写回 && (a.写回.自用 || a.写回.标签)) 写回表.push({ id: e.id, 程序: progName, 值: 出[0] })
          // 干跑：没给 写回 也要把算出来的值带回来（只读角色靠这个看数）
          else if (ok && 出.length && 干跑) 干跑样本.push({ id: e.id, 程序: progName, 值: 出[0] })
        }
        // 原子：任何一块失败（程序跑挂或加载失败）→ 整步不落（不写、不生、不死）。
        const 坏块 = 跑.filter((r2) => r2.ok !== true)
        if (失败.length || 坏块.length) {
          步报.push({
            步: s + 1, ok: false, 跑了: 跑,
            说明: '本步有失败，整步未落（世界一个字节没动）',
            失败: 失败.concat(坏块.map((r2) => ({ id: r2.id, 程序: r2.程序, 报错: '程序失败', 行: r2.行 ?? null, 力晶: r2.力晶 ?? null, 错误类别: r2.错误类别 }))),
          })
          停 = '失败即停'
          break
        }
        const 生过 = []
        let 生了 = 0
        const 生上限 = Math.max(1, Math.min(20, Math.trunc(Number(a.生上限) || 20)))
        if (a.生) {
          for (const g of 生行) {
            if (生了 >= 生上限) break
            const e2 = 序.find((x) => x.id === g.块)
            if (!e2) continue
            const nid = '生-' + Date.now().toString(36) + '-' + 生了
            生了 += 1
            // 2026-12-12 12号（代际标记）：#生 出来的块原先只有程序号与自用值，
            //   再生成谁都认不出来。补 代:<父代+1> 与 祖:<父 id>，谱系才能在标签层查。
            const 父代标 = (Array.isArray(e2.tags) ? e2.tags.map(String) : []).find((t) => /^代[:：]/.test(t))
            const 父代 = 父代标 ? (Number(String(父代标).split(/[:：]/)[1]) || 0) : 0
            let 落x = e2.bbox[0] + g.dx * 10
            let 落z = e2.bbox[2] + g.dz * 10
            if (a.生位) {
              const 空 = 找空位(落x, 落z)
              if (空) { 落x = 空.x; 落z = 空.z }
            }
            const ar = world.add({ id: nid, type: 'section', bbox: [落x, 0, 落z, 2, 2, 2], material: 47, anchored: true, tags: ['程序:' + g.名, '自用:' + g.v, '代:' + (父代 + 1), '祖:' + e2.id], links: [] })
            if (ar && ar.success !== true) 失败.push({ id: nid, 报错: '出生被拒', 细节: (ar && ar.violated_constraints) || null })
            else 生过.push(nid)
          }
        }
        for (const w2 of 写回表) {
          const e2 = 序.find((x) => x.id === w2.id)
          if (!e2) continue
          const oldTags = Array.isArray(e2.tags) ? e2.tags.map(String) : []
          // 2026-12-12 12号：只写 自用 是二选一（数量/状态只能留一个）。写回再加一个
          //   前缀口：写回:{自用:true, 标签:"状态"} → 同时落 状态:<出>，不算第二槽也能两样并存。
          const 前缀 = (a.写回 && typeof a.写回.标签 === 'string' && a.写回.标签.trim()) || null
          // 只给了 标签、没给 自用 时，自用 保持原样（数量不被状态覆盖）。
          let newTags = a.写回 && a.写回.自用
            ? oldTags.filter((t) => !/^自用[:：]/.test(t)).concat(['自用:' + w2.值])
            : oldTags.slice()
          if (前缀) {
            const esc = 前缀.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
            newTags = newTags.filter((t) => !new RegExp('^' + esc + '\\s*[:：]').test(t))
              .concat([前缀.trim() + ':' + w2.值])
          }
          if (干跑) {
            干跑样本.push({ id: w2.id, 程序: w2.程序, 值: w2.值 })
            continue
          }
          const ur = world.update(w2.id, { tags: newTags })
          if (!ur || ur.success !== true) 失败.push({ id: w2.id, 程序: w2.程序, 报错: '写回被拒', 细节: (ur && ur.violated_constraints) || null })
        }
        const 死过 = []
        for (const m2 of 灭行) {
          const 目标 = m2.目标
          if (干跑) continue
          if (!目标) continue
          const rr = world.remove(目标)
          if (rr && rr.success !== true) 失败.push({ id: 目标, 报错: '死亡被拒', 细节: (rr && rr.violated_constraints) || null })
          else 死过.push(目标)
        }
          if (!干跑 && (跑.length || 生过.length || 死过.length || 失败.length)) persistWireWorld(dir, world, mods.checkers && mods.checkers.runAll, a)
          const 变了 = 生过.length + 死过.length + 写回表.length > 0
          步报.push({
            步: s + 1, ok: 失败.length === 0, 跑了: 跑.length,
            空转: 跑.filter((r2) => r2.空转).length,
            生了: 生过, 死了: 死过, 写了: 干跑 ? 0 : 写回表.length,
            ...(干跑 ? { 干跑: true } : {}),
          })
          if (失败.length) { 停 = '落盘失败即停'; break }
          if (!变了) { 停 = '无变化即停'; break }
        }
        // 2026-12-12 12号：run 也进跑账（trail 能查“哪一步、停在哪”）。
        记跑账({
          act: 'run',
          ...(程序指纹.size === 1 ? { 名: [...程序指纹.keys()][0], h: [...程序指纹.values()][0] } : { 程序: [...程序指纹.keys()] }),
          含标签: 要标签, 步数: 步报.length, 停,
          ok: 步报.every((b) => b.ok !== false),
          世界版本: world.worldVersion(), checksum: world.checksum(),
        })
        // 2026-12-12 12号（带格）：格场只有数、看不见形状。带格:true 就把每格 自用 压成一行字，
        //   按 z 分行、x 升序，值取最后一位数字（1 位数场最省）。不传就完全不动旧回执。
        let 格面 = null
        if (a.带格) {
          const 活 = (world.list() || []).filter((e) => e && !e.removed && Array.isArray(e.bbox)
            && 要标签.every((t) => (e.tags || []).map(String).includes(t)))
          const 取自用 = (e) => {
            const t = (e.tags || []).map(String).find((x) => /^自用[:：]/.test(x))
            const n = t ? Number(String(t).split(/[:：]/)[1]) : null
            return Number.isFinite(n) ? String(Math.abs(Math.round(n)) % 10) : '?'
          }
          const 按z = new Map()
          for (const e of 活) {
            const z = e.bbox[2]
            if (!按z.has(z)) 按z.set(z, [])
            按z.get(z).push(e)
          }
          格面 = [...按z.keys()].sort((x, y) => x - y).map((z) => 按z.get(z).sort((p, q) => p.bbox[0] - q.bbox[0])
            .map(取自用).join(''))
          if (格面.length > 40) 格面 = 格面.slice(0, 40)
        }
        const 旧忆 = 旧忆召回(旧忆线索)
        // 2026-12-20 工位7_lead15：同上，只有 用了:[id] 显式列出的旧忆才回写。
        const 用了旧忆 = (Array.isArray(a.用了) ? a.用了 : []).map((x) => String(x).trim()).filter(Boolean)
        const 可回写旧忆 = new Set([...旧忆.map((x) => String(x.id)), ...(记忆id && 记忆id.memId !== null && 记忆id.memId !== undefined ? [String(记忆id.memId)] : [])])
        const 真用了旧忆 = [...new Set(用了旧忆)].filter((id) => 可回写旧忆.has(id))
        const 旧忆回写 = 本跑存盘 && 真用了旧忆.length
          ? 回写旧忆痕迹(真用了旧忆)
          : null
        return {
          ok: 步报.every((b) => b.ok !== false), dir, act: 'run', 步数: 步报.length, 停, 步: 步报,
          ...(旧忆.length ? { 旧忆 } : {}),
          ...(旧忆回写 && 旧忆回写.更新 ? { 旧忆回写 } : {}),
          ...(旧忆回写 && 旧忆回写.错 ? { 旧忆回写错: 旧忆回写.错 } : {}),
          ...(干跑 ? { 干跑: true, 干跑说明: '只算不写：未写回自用/标签、未落盘；样本见 干跑样本（前 20 条）', 干跑样本: 干跑样本.slice(0, 20) } : {}),
          ...(格面 ? { 格面 } : {}),
          世界版本: world.worldVersion(), checksum: world.checksum(),
        }
      }

      // ── 【每实体重复】2026-12-09 加：一次调用，程序对每个实体各跑一遍 ──
      //   为什么需要：本工具一个批次里程序**只跑一遍**（批数:1），而槽是**目录级**的 12 个，
      //   一个节点装不下 N 个实体 ⟹「按实体各算各的坐标」原本要 N 次工具调用（65 块碑 = 65 次）。
      //   这里给一条批内通道：逐实体单独 spawn，源码里的 〈id〉/〈i〉 换成该实体的值与下标。
      //   读回不走 vget（实测静默失效），而是直接读该实体节点在 shell_net.db 里的 user_values。
      if (a.每实体 === true) {
        const srcTpl = String(a.source || '')
        if (!srcTpl.trim()) return { ok: false, dir, error: '每实体:true 需要 source（里面用 〈id〉/〈i〉 占位）' }
        // base 在下方（原流程）才定义，这里不能复用，否则 ReferenceError（TDZ）。
        const base2 = { dir, 实体数: picked.length, 模式: '每实体' }
        const t0 = Date.now()
        let 批数 = 0
        let 尝试 = 0
        // 〈i〉= 稳定序里的下标（按 id 字典序），不是 picked 的遍历序 ——
        //   否则加一个实体全体下标就漂，同一条规则跑两次出两种结果（前任 2026-12-10 定）。
        const 稳定序 = new Map(picked.map((e) => String(e.id)).sort().map((id, i) => [id, i]))
        const root2 = String(a.root || WU_DEFAULT_ROOT)
        const dbFile = join(root2, 'shell_net.db')
        // 【读回：vget 优先，db 兜底】（2026-12-09 更正）
        //   我先前误判「vget 静默失效」，实际是我把 vget 写进的**寄存器**当成「槽」去找了。
        //   0.2.8 实测：vset(reg0,0,60) → vget(reg0,0,reg5) = 60，正常。
        //   现在的做法：在**同一段程序末尾**追加读回尾巴（vget 槽 0..5 → result 打印），
        //   不额外 spawn；只有读不到 6 个数时才回退到直接读 shell_net.db。
        const slotsOf = (id, out) => {
            const nums = []
            for (const m of String(out || '').matchAll(/\[RESULT\]\s*(-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)/g)) nums.push(Number(m[1]))
          // 只取**最后 6 个**：程序自己可能也 result 了东西（自证尾巴），别让它顶掉槽值。
          if (nums.length >= 3) {
            const tail = nums.slice(Math.max(0, nums.length - 6))
            return { uv: tail.map((n) => n), 来源: 'vget' }
          }
          let t = ''
          try { t = readFileSync(dbFile, 'utf8') } catch (error) { return null }
          for (const line of t.split(/\r?\n/)) {
            const c = line.split('|')
            if (c.length > 13 && String(c[9]) === id) {
              const uv = String(c[c.length - 1]).split(',').map(Number)
              return uv.length >= 3 ? { uv, 来源: 'shell_net.db' } : null
            }
          }
          return null
        }
        const 读回尾巴 = (id2) => [
          'sys:crystallize(log, ' + id2 + ') then',
          'sys:lastid() then',
          ...[0, 1, 2, 3, 4, 5].map((k) => 'sys:math(vget, reg0, ' + k + ', reg10) then sys:result(reg10) then'),
        ].join('\n')
        // 【每实体必须预置 bbox（2026-12-09 夜修，2026-12-10 按前任口径改）】
        //   每实体模式不跑 genSnapshot ⟹ 节点里是上一轮程序/别的世界留下的槽值。
        //   实测：真实 x=433/301/210 的三条，程序读回来是 60/61/62。
        //   种子**复用 genSnapshot**（别手写第二份口径），且：
        //   ① 不带首词（header:false）——「痛苦 then」必须留在程序最前，种子插在它之后；
        //   ② 不清槽 7..11（zeroExtra:false）——那是中间量，清零＝静默抹掉；
        //   ③ 不建批次索引节点（index:false）——单实体用不上。
        const 种子块 = (e2) => genSnapshot(
          [{ name: e2.id, bbox: e2.bbox, type: e2.type }],
          { header: false, zeroExtra: false, index: false },
        ).source
        const 插种子 = (srcBlock, e2) => {
          const rows = String(srcBlock).split('\n')
          if (rows.length && /^\s*痛苦\s+then\s*$/.test(rows[0])) {
            return rows[0] + '\n' + 种子块(e2) + '\n' + rows.slice(1).join('\n')
          }
          return 种子块(e2) + '\n' + srcBlock
        }
        // 槽 → bbox、以及"要不要改"的判定：拼批/单实体两条路径共用（原来各写一遍，刃缩后剩一处）
        //   槽 0..2 才是程序能定的（x/y/z）；w/h/d 保留世界原值（h 是派生量，写进去会被覆盖）。
        const 槽到bbox = (uv, e2) => [uv[0], uv[1], uv[2], e2.bbox[3], e2.bbox[4], e2.bbox[5]]
        const 要改 = (bbox, e2) => bbox[0] !== e2.bbox[0] || bbox[1] !== e2.bbox[1] || bbox[2] !== e2.bbox[2]
        const ops = []
        const 跑了 = []
        const 失败 = []
        const 报文 = []
        // 【失败不许报 ok】按「宁可拒绝，不可降级」：任何一批/一个实体失败，这一轮就是不完整。
        //   尤其 sync：失败批的实体根本不在 ops 里，继续写盘就是「悄悄只写一半」。
        const 收尾失败 = () => {
          if (!失败.length) return null
          return {
            ok: false, ...base2, act: a.act === 'sync' ? 'sync' : 'snapshot',
            跑了: 跑了.length, 会动: ops.length, 失败: 失败.slice(0, 10),
            批数, 尝试, 耗时: Date.now() - t0,
            error: '有 ' + 失败.length + ' 个批次/实体失败，本轮不完整',
            建议: '调小 每批，或拆成单实体重跑；sync 未写盘',
            已存盘: false,
          }
        }
        // ── 拼批：N 个实体块塞进同一个 source、一次进程跑完（解释器侧建议，省掉 N 次 spawn）──
        //   代价从「65 × 30ms ≈ 2 秒纯开销」降到「1 次启动」。判据不变：每块末尾自带
        //   assert（失败即停，后续块不再执行）＋ 6 个 result（槽 0..5）。
        //   所以只要 RESULT 数不足 6N，就说明中途断言失败或被截断 —— 整批不提交。
        if (a.拼批 === true) {
          // 【必须分块】实测：65 块拼一个 source 会撞「执行链 token 超过上限 8192，后续 token 被丢弃」。
          //   一块 ≈ 20 行 ≈ 160 token ⟹ 每批 30 块（约 4800 token）留足余量。
          //   撞上限时解释器只丢后续 token、**照样返 ok**，所以必须靠"读完 6N 个数"来判完整性。
          // 【每批自适应】按 source 体量估 token（8 token/行，实测常数）：
          //   每块 = 种子块 ~12 行 + 用户程序 n 行 + 读回尾巴 8 行 ⟹ n+22。
          //   真硬墙是 tokens[16384]（不是链上限 65536）；目标取 12000 留两成余量。
          //   上限 48 块、默认 40 块（前任 2026-12-10 定）；显式传 每批 时同样顶到 48。
          const 每块行数 = srcTpl.split('\n').length + 22
          const 估token = Math.max(1, 每块行数 * 8)
          const 自适 = Math.max(1, Math.min(48, Math.floor(12000 / 估token)))
          const 每批 = Math.max(1, a.每批 > 0 ? Math.min(48, Math.trunc(Number(a.每批))) : Math.min(40, 自适))
          for (let start = 0; start < picked.length; start += 每批) {
            const chunk = picked.slice(start, start + 每批)
            批数 += 1
            const blocks = chunk.map((e2, k2) => {
              let s2 = srcTpl.split('〈id〉').join(e2.id).split('〈i〉').join(String(稳定序.get(String(e2.id))))
              // 整批只留一次「痛苦 then」首词：后面的块先去掉；种子插在首词之后（没有首词就放块首）。
              if (k2 > 0) s2 = s2.replace(/^\s*痛苦 then\s*\r?\n/m, '')
              return 插种子(s2, e2) + '\n' + 读回尾巴(e2.id)
            })
            // 【前置 / 收尾】整批只各跑一次（不随实体重复）。〈n〉 换成实体总数。
            //   规则版本化靠这个：前置把「规则/<名>/v<N>|键=值…」写进壳网并打一条指纹，
            //   收尾再打一条 ok=1 指纹 ⟹ "哪条规则、哪个版本、影响几个对象"可回查。
            const subN = (s3) => String(s3 || '').split('〈n〉').join(String(picked.length))
            const 前置 = a.前置 ? subN(a.前置).trim() + '\n' : ''
            const 收尾 = a.收尾 ? subN(a.收尾).trim() + '\n' : ''
            // 头已经在上一段按块去过一次；这里直接拼，避免把种子块当「头」误剥。
            const body = blocks.join('\n')
            const one = 前置 + body + '\n' + 收尾
            // 【重试只给「丢 token」这一类】（前任 2026-12-10 定）：
            //   断言失败 / 规则拒绝 / truncated 一律不重试 —— 重试只会掩盖真错。
            //   只有「读回槽数不足且输出里没有任何错误标记」时，同名重跑一次。
            for (let attempt = 1; attempt <= 2; attempt++) {
              尝试 += 1
              const rb = await wuRun({ source: one, mode: 'only', root: a.root, timeoutMs: a.timeoutMs, save: 存盘 })
              const outB = String((rb && rb.out) || '')
              // 2026-12-11 12号（失败闸）：[DONE] 的断言/截断比 stdout 正则更早更硬；
              //   only 模式没有 DIAGNOSIS_JSON，这条是唯一拿得到 truncated 的地方。
              if (rb && ((rb.assertions && rb.assertions.failed > 0) || rb.truncated)) {
                失败.push({
                  id: '第' + (start + 1) + '-' + (start + chunk.length) + '块',
                  报错: '断言失败或截断（assertions.failed='
                    + (rb.assertions ? rb.assertions.failed : '?') + '，truncated=' + rb.truncated + '）',
                  建议: '修程序再 sync；本批不写回',
                })
                break
              }
              // 【优先信 truncated】解释器 0.2.10 起在诊断 JSON 顶层给 `"truncated": true|false`。
              //   撞上限时它照样跑完剩下的（丢后续 token），所以这个字段比"数 RESULT"更早、更硬。
              if (/"truncated"\s*:\s*true/.test(outB)) {
                失败.push({
                  id: '第' + (start + 1) + '-' + (start + chunk.length) + '块',
                  报错: '执行链 token 被截断（truncated=true）',
                  建议: '调大 QIYUAN_MAX_TOKENS 或调小 每批（安全上限 48，默认 40）',
                })
                break
              }
              const badB = outB.match(/\[(断言失败|FATAL|停止|错误)\][^\r\n]*/)
              if (badB) {
                // 真错一律不重试，也不许因为「读回槽数正好够」就当成成功 ——
                //   程序报错后读回尾巴照样会输出 6N 个数，只数行数会把错误吞掉。
                失败.push({
                  id: '第' + (start + 1) + '-' + (start + chunk.length) + '块',
                  报错: badB[0].slice(0, 90),
                  建议: '这是真错，不重试：看 problems / 拆成单实体定位',
                })
                break
              }
              const numsB = []
              for (const m2 of outB.matchAll(/\[RESULT\]\s*(-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)/g)) numsB.push(Number(m2[1]))
              if (numsB.length < chunk.length * 6) {
                if (attempt === 1) continue          // 丢 token 类：同名再跑一次
                失败.push({
                  id: '第' + (start + 1) + '-' + (start + chunk.length) + '块',
                  报错: '读回的槽数不足（期望 ' + chunk.length * 6 + '，实得 ' + numsB.length + '，已重试一次）',
                  建议: '调小 每批，或拆成单实体跑定位是哪一个',
                })
                break
              }
              // 指纹行（[RESULT] 后面不是数字的）原样留下，别丢
              for (const m3 of outB.matchAll(/\[RESULT\]\s*([^\s\d][^\r\n]*)/g)) 报文.push(m3[1].trim())
              for (let k2 = 0; k2 < chunk.length; k2++) {
                const e2 = chunk[k2]
                const uv = numsB.slice(k2 * 6, k2 * 6 + 6)
                const bbox = 槽到bbox(uv, e2)
                if (要改(bbox, e2)) ops.push({ op: 'update', id: e2.id, patch: { bbox } })
                跑了.push(e2.id)
              }
              break
            }
          }
        } else
        for (let i = 0; i < picked.length; i++) {
          const e = picked[i]
          const src = srcTpl.split('〈id〉').join(e.id).split('〈i〉').join(String(稳定序.get(String(e.id))))
          批数 += 1
          尝试 += 1
          const r = await wuRun({ source: 插种子(src, e) + '\n' + 读回尾巴(e.id), mode: 'only', root: a.root, timeoutMs: a.timeoutMs, save: 存盘 })
          const out = String((r && r.out) || '')
          // 2026-12-11 12号（失败闸）：单实体同样按 [DONE] 判。
          if (r && ((r.assertions && r.assertions.failed > 0) || r.truncated)) {
            失败.push({
              id: e.id,
              报错: '断言失败或截断（assertions.failed='
                + (r.assertions ? r.assertions.failed : '?') + '，truncated=' + r.truncated + '）',
            })
          }
          const bad = out.match(/\[(断言失败|FATAL|停止|错误)\][^\r\n]*/)
          if (bad) 失败.push({ id: e.id, 报错: bad[0].slice(0, 80) })
          const got = slotsOf(e.id, out)
          if (!got) { 失败.push({ id: e.id, 报错: '读不到该实体的槽（vget 与 db 都没给）' }); continue }
          const uv = got.uv
          const bbox = 槽到bbox(uv, e)
          if (要改(bbox, e)) ops.push({ op: 'update', id: e.id, patch: { bbox } })
          跑了.push(e.id)
        }
        const 失败即止 = 收尾失败()
        if (失败即止) return 失败即止
        // 【规则日记】在"要不要写盘"之前落账：只要本批跑了规则（有指纹），就留下一条可查记录，
        //   哪怕最后没有差异。原来放在 sync 分支里，导致"没有差异"时日记被吞（实测撞过一次）。
        let 日记 = null
        if (报文.length) {
          try {
            // 静态 import 已有 readFileSync/writeFileSync/join ⟹ 这里不必再动态 import（刃缩：两处重复的加载就是冗余）
            const jf = join(dir, '_规则生效记录.jsonl')
            const at = new Date().toISOString()
            const lines = 报文.map((m2) => JSON.stringify({ at, dir: String(dir).split(/[\\/]/).pop(), 报文: m2, 会动: ops.length, 版本: world.worldVersion() }))
            appendFileSync(jf, lines.join('\n') + '\n', 'utf8')
            日记 = { 文件: '_规则生效记录.jsonl', 条数: lines.length }
          } catch (error) { 日记 = { 写失败: String((error && error.message) || error) } }
        }
        if (a.act !== 'sync') {
          return { ok: true, ...base2, act: 'snapshot', 每实体: true, 跑了: 跑了.length, 会动: ops.length, 失败, 报文, 批数, 尝试, 耗时: Date.now() - t0, ...(日记 ? { 日记 } : {}), 明细: ops.slice(0, 10), ...(ops.length > 10 ? { 另有: ops.length - 10 } : {}) }
        }
        if (!ops.length) {
          return { ok: true, ...base2, act: 'sync', 每实体: true, 跑了: 跑了.length, note: '没有差异，未写盘', 失败, 报文, 批数, 尝试, 耗时: Date.now() - t0, ...(日记 ? { 日记 } : {}) }
        }
        const cb = world.checksum(); const bs = world.worldVersion()
        // 落位账要用"改前跨度"，必须在 world.edit 之前取。
        const 前跨度 = spanOf(world)
        const editRes = world.edit(ops)
        if (editRes && editRes.success !== true) {
          noteViolation(dir, editRes && editRes.violated_constraints)
          return {
            ok: false, ...base2, act: 'sync', 每实体: true,
            error: '写入被拒（规则或闸）',
            原因: (editRes && editRes.error_code) || 'unknown',
            细节: ((editRes && editRes.violated_constraints) || []).slice(0, 5),
            回滚点到: bs, checksum前: cb, checksum后: world.checksum(), 已存盘: false,
          }
        }
        regrowByInDegree(world, mods.extract)
        const saved2 = persistWireWorld(dir, world, mods.checkers && mods.checkers.runAll, a)
        // 【落位留账 · 最后一块】wu_world{act:"sync"} 也是批量写 bbox（吾语程序按槽 0..5 写回），
        //   和第 7 任定的口径一样必须进账：同一个字段集，一行一条。
        const 后跨度 = spanOf(world)
        const 会动 = Number(ops.length) || 0
        noteOp(dir, {
          动词: 'wu_world', 模式: 'sync · 批量写回 bbox（' + 跑了.length + ' 条实体的槽 0..5）',
          新增: 0, 会动,
          跨度前: 前跨度.跨度, 跨度后: 后跨度.跨度,
          actor: String(a.actor || a.__actor || 'ai'),
          版本: world.worldVersion(),
        })
        const gate2 = mods.checkers.runAll(world)
        // 【回滚点必须当场可验】落盘会自动压缩，base 可能被推到 bs 之后；
        //   这时报「回滚点到 bs」等于给一个已经不存在的版本（实测：sync 报 864，floor 已 1376）。
        let rb2 = null
        try { rb2 = world.replayTo(bs) } catch (error) { rb2 = null }
        const 触发 = a.__fromTrigger ? null : await runTriggers(ctx, dir, mods)
        return {
          ok: true, ...base2, act: 'sync', 每实体: true,
          跑了: 跑了.length, 改了: ops.length, 失败: 失败.slice(0, 10),
          报文,
          ...(日记 ? { 日记 } : {}),
          回滚点到: bs,
          ...(rb2 && rb2.ok ? {} : { 回滚点不可用: '落盘时自动压缩已把该版本折进基底；用 差异基线 兜底', 可回滚下限: (rb2 && rb2.floor) || null }),
          checksum前: cb, checksum后: world.checksum(),
          // runAll 返回的是 { pass, violated, report }，**没有 ok 字段** ⟹ 写 `gate2.ok` 恒假，
          // 会把全过的世界报成「过闸 false」（同 L6188 那处的口径，别再用 .ok）。
          过闸: !!(gate2 && Array.isArray(gate2.violated) && gate2.violated.length === 0),
          已存盘: !(saved2 && saved2.ok === false),
          样例: ops.slice(0, 8),
          ...(ops.length > 8 ? { 另有: ops.length - 8 } : {}),
          批数, 尝试, 耗时: Date.now() - t0,
          ...(触发 ? { 触发 } : {}),
        }
      }

      const ents = picked.map((e) => ({ name: e.id, bbox: e.bbox, type: Number(e.type) || 0, 自用: 自用Of(e) }))
      const userSrcRaw = String(a.source || '').trim()
      const 危险 = 危险闸(userSrcRaw, a.allowDanger)
      if (危险) return { ...危险, dir, act: a.act || 'snapshot' }

      // ── 壳网当记忆 ────────────────────────────────────────────────
      // 记忆 id 走 记忆节点id()：同名 crystallize 现场解析，不信任落盘文件里的旧 id。
      // 为什么：文件缓存会失效 —— 壳网被清空或换机器后，旧 id 指向不存在的节点，
      // vget 静默返回空，程序拿到垃圾（实测：旧 id=480，清库后同一句读出 3007）。
      // 现在只在内存里留 10 分钟（过期自愈到下一次探针）。
      let memId = null
      let memTag = null   // 缓存键 dirTag；块级 const 出不了块，所以提出来
      if (a.memory !== false) {
        // 探针已收口到 dirTagOf 下方的 记忆节点id()（名字含世界指纹 + 随机盐，10 分钟内缓存）。
        // 历史：曾用「每次唯一名字」绕过 into 在同名去重时给错 id 的老 bug（2026-12-08 已修），
        //   现在固定名字靠壳网自己去重 —— 否则每调一次多一个节点，壳网只增不减。
        const 记忆 = await 记忆节点id(dir, { save: 存盘, root: a.root, timeoutMs: a.timeoutMs })
        memId = 记忆.memId
        memTag = 记忆.memTag
      }
      // reg14 只在记忆可用时占用；不占用时程序别碰它。为什么不用 reg7：实测对 reg7 的 vset 静默无效
      const userSrc = memId === null
        ? userSrcRaw
        : ['sys:math(set, 14, ' + memId + ') then', userSrcRaw].filter(Boolean).join('\n')

      // 分批 + 值校验 + 重试，全在 wu-world.mjs 里（H15 天花板 / H16 大规模不可靠）。
      // 带用户程序时，改动是程序给的，宿主不知道正确答案 ⟹ 关掉"必须等于输入"那条校验。
      const res = await snapshotAndExport(
        (opts) => wuRun({ ...opts, root: a.root, timeoutMs: a.timeoutMs, save: 存盘, ...(a.allowDanger === true ? { denyOS: '0' } : {}) }),
        ents,
        {
          retries: Number(a.retries) > 0 ? Math.trunc(Number(a.retries)) : 1,
          batchSize: Number(a.batchSize) > 0 ? Math.trunc(Number(a.batchSize)) : undefined,
          source: userSrc,
          diag: a.diag !== false,
          expect: userSrc ? () => true : undefined,
          // 2026-12-12 12号：把实体「自用」现值填进槽 11（快照块据此 vset，而不是一律清 0）。
          fillSlots: [11],
          // 2026-12-12 12号：批索引节点按世界隔离（否则多个世界共用「批索引」会读到别人的 id）。
          indexSuffix: '_' + dirTagOf(dir),
          // 2026-12-12 12号：实体节点名也带世界盐（壳网全局共享，同名实体会串世界）。
          nodeSuffix: '@' + dirTagOf(dir),
        },
      )
      if (!res.ok) {
        // 失败时不许把已经跑通的批次丢掉，也不许只给一句 hint——
        // 这是体验官实测提出来的：7 批成功的数据全作废，而且定位不到坏在哪一行。
        return {
          ok: false, dir, 实体数: ents.length, 批数: res.batches, 尝试: res.tries,
          已完成实体数: (res.rows || []).length,
          失败批: { 起始下标: res.failedAt, 大小: res.failedCount },
          失败批诊断: res.parsed
            ? {
                收到值: res.parsed.values.length, 期望值: res.parsed.expected,
                段数: res.parsed.segs, 坏段: res.parsed.badSegs,
                标记齐: res.parsed.marksOk, 最后标记: res.parsed.lastMark,
              }
            : null,
          吾语ok: res.result ? res.result.ok : false,
          吾语problems: res.result ? res.result.problems : [],
          // 2026-12-12 12号：P0-8 的定位——only 模式从错误文本抠出来，run 模式带 diag.line。
          ...(res.result ? { 行: res.result.line ?? null, 力晶: res.result.failed_force ?? null } : {}),
          // 2026-12-12 12号（错误分级）：告诉调用方该重试、该改程序、还是该找人。
          错误类别: res.result ? (res.result.失败类别 || null) : null,
          // 2026-12-11 12号：失败归因要照实——断言失败/截断时点名，不再一律赖"丢 token"。
          ...(res.badRuns && res.badRuns.length ? { 坏批: res.badRuns.slice(0, 3) } : {}),
          hint: res.hint || '往返失败',
        }
      }

      const rows = res.rows
      // 差异要覆盖全部 12 个槽，不能只看 bbox（0-5）：
      // 程序能写的通道就是数字槽，只看 6 个会把槽 7-11 的改动整个吞掉（实测踩过）。
      // 槽 7-11 在快照块里没被写，新节点默认 0 ⟹ 非 0 就是程序写的。
      const changed = []
      ents.forEach((e, i) => {
        const row = rows[i] || []
        const bbox = row.slice(0, 6)
        const notes = []
        if (JSON.stringify(bbox) !== JSON.stringify(e.bbox)) notes.push('bbox')
        const typeGot = row[6]
        if (typeGot !== undefined && Number(typeGot) !== (e.type === undefined ? 0 : e.type)) notes.push('type')
        for (let k = 7; k < 12; k++) {
          // 槽 11 现在有现值（来自实体标签 自用:<n>），要和现值比，不能按“非 0 即改动”。
          if (k === 11) {
            if (row[k] !== undefined && row[k] !== (e.自用 || 0)) notes.push('槽' + k)
          } else if (row[k] !== undefined && row[k] !== 0) { notes.push('槽' + k) }
        }
        // 差异带**前值**：只说「槽11 变了」而不给改前是多少，等于让人闭着眼 sync
        // （体验官原话）。快照块会把槽 7-11 清零，所以前值恒为 0；bbox/type 前值来自世界。
        const wantType = e.type === undefined ? 0 : Number(e.type) || 0
        const before = [...e.bbox, wantType, 0, 0, 0, 0, (e.自用 || 0)]
        const after = row.slice(0, 12)
        if (notes.length) changed.push({
          id: e.name, 槽: notes, 前: before, 后: after, from: e.bbox, to: bbox,
        })
      })
      const base = {
        dir, 实体数: ents.length, 批数: res.batches, 尝试: res.tries, 改动数: changed.length,
        选中: picked.map((e) => e.id),
        ...(progMeta ? { prog: progMeta } : {}),
      }

      // ── 诊断：同一段程序再用 run 模式跑一批，拿 formula_locks ──
      // 证型名不可信（连简单数值程序都会判「肾亏志衰」），信号在 locks（十大发现 §15）。
      let diagnosis = null
      if (a.diag !== false) {
        // 诊断来自第一批那次**真实执行**（第一批用 run 模式跑），不再另跑一遍。
        const pd = parseDiagnosis(res.firstRun ? res.firstRun.out : '')
        const locks = pd.diag && Array.isArray(pd.diag.formula_locks)
          ? pd.diag.formula_locks.map((f) => (typeof f === 'string' ? f : f && f.formula)).filter(Boolean)
          : []
        diagnosis = {
          ok: !!(res.firstRun && res.firstRun.ok),
          证型: pd.diag && pd.diag.zheng ? pd.diag.zheng.type : null,
          // 解释器已把 zheng 改成对象：{type, lock_coverage, confidence(弃用)}。
          // 真正的信息是 lock_coverage（该证型锁住条数/总条数），confidence 只是旧名，保留兼容。
          覆盖: pd.diag && pd.diag.zheng ? (pd.diag.zheng.lock_coverage ?? null) : null,
          置信度: pd.diag && pd.diag.zheng ? pd.diag.zheng.confidence : null,
          locks_suppressed: !!(pd.diag && pd.diag.locks_suppressed),
          locks,
          JSON修过: pd.repaired,
          // 2026-12-12 12号（诊断第 2/3 层）：步/种类/执行差——这三样才回答“碰没碰世界、缺哪环、白跑没有”。
          //   种类=0 ⟹ 纯计算，没碰世界；执行差=0 ⟹ 空转；缺环 ⟹ 八元链缺哪一环。
          步: pd.diag && pd.diag.trajectory ? pd.diag.trajectory.steps : null,
          种类: pd.diag && pd.diag.trajectory ? pd.diag.trajectory.unique_channels : null,
          执行差: pd.diag && typeof pd.diag.exec_delta === 'number' ? pd.diag.exec_delta : null,
          诊断注: '含快照代码（crystallize/vset），步/种类/执行差不是你程序的；体检请用 wu_run mode:run',
          // 【八元链：比 zheng 可靠的判据】（api 0.2.1 起）
          //   解释器侧定的口径：**每条链的节点序列就是判据**，不再只看首词。
          //   实测输出：`"chain": { matching:"生成", coverage:1.00, missing:["无"] }`
          //   为什么接它：我们今天量过 zheng 可以被"换顺序"操纵（P=0.15→肾亏志衰、P=0.20→平人，
          //   步数与通道数完全相同）。而 missing 是**结构缺口**——"这条程序缺了八元链的哪一环"，
          //   不随阈值断崖翻转。所以诊断要当真用时，看这里，不看 zheng。
          链: pd.diag && pd.diag.chain
            ? {
              匹配: pd.diag.chain.matching ?? null,
              覆盖: pd.diag.chain.coverage ?? null,
              缺环: Array.isArray(pd.diag.chain.missing) ? pd.diag.chain.missing : null,
            }
            : null,
        }
      }

      // ── 回显 + 数：把程序自己的打印带回来 ──
      // 之前只回差异，程序里写 console_print 完全看不见（体验官点名：闭着眼开锁）。
      // 取第一批的 stdout，切掉诊断段，滤掉导出块的标记行，剩下就是程序打印。
      // 【为什么要拆成两个字段】纯数字行原本被滤掉了（那是为了让人读得懂），
      //   可程序算出来的偏偏就是数 ⟹ 唯一的数字出口变成「绕记忆槽」。
      //   现在：`回显` 保持字符串（人读），`数` 只装纯数字行并保持原顺序（机读）。
      let echo = []
      let echoNums = []
      if (res.firstRun && res.firstRun.out) {
        let raw = String(res.firstRun.out)
        for (const cut of ['=== 诊断结果 ===', '--- DIAGNOSIS_JSON ---', '  [诊断]']) {
          const at = raw.indexOf(cut)
          if (at > 0) { raw = raw.slice(0, at); break }
        }
        // 【必须在 #E 标记处截断】导出块每行实体以 `#E<i>` 打头，后面跟 12 个数字。
        //   不截断的话，导出的坐标会全部混进「数」里 —— 那不是程序算的，是宿主读的。
        const firstMark = raw.search(/^#E\d+$/m)
        const userOut = firstMark > 0 ? raw.slice(0, firstMark) : raw
        const lines = userOut.split(/\r?\n/).map((s) => s.trim())
          .filter((s) => s && !/^#E\d+$/.test(s))
          // 解释器自己的花边（[Qiyuan]/[预诊]/[诊断]/[注册表]/--- 分隔线）不算程序打印
          .filter((s) => !s.startsWith('[') && !s.startsWith('---') && !s.startsWith('Input file'))
        echoNums = lines.filter((s) => /^-?\d+(\.\d+)?$/.test(s)).map(Number).slice(0, 50)
        echo = lines.filter((s) => !/^-?\d+(\.\d+)?$/.test(s)).slice(0, 20)
      }

      // ── 记忆槽：程序算出来的「数」怎么回到宿主 ──
      // 回显会把纯数字行滤掉（那是给人看的过滤），所以「程序算出 37」原本根本传不回来 ——
      // 闭环在这里断掉：能算、能存进壳网，宿主读不到。
      // 补法：直接读记忆节点（reg14）的 12 个槽。程序用 vset(reg14, k, v) 留下的就是返回值。
      // 代价是一次极小的运行；不碰解释器。
      let memSlots = null
      let 回填 = null
      if (memId !== null && a.memory !== false) {
        const read = [
          'pain then', 'crystal:time(burst, 999) then',
          'sys:math(set, 14, ' + memId + ') then',
          ...Array.from({ length: 12 }, (_, k) => 'sys:math(vget, reg14, ' + k + ') then'),
        ].join('\n')
        const mr = await wuRun({ source: read, mode: 'only', root: a.root, timeoutMs: a.timeoutMs, save: 存盘 })
        const nums = String(mr.out || '').split(/\r?\n/).map((s) => s.trim())
          .filter((s) => /^-?\d+(\.\d+)?$/.test(s)).map(Number)
        if (nums.length === 12) {
          memSlots = nums
          let finalVals = nums
          // 【记忆节点会被回收，所以必须能回填】（2026-12-09 实测）
          //   壳网回收在真跑：晚上建的节点 11912 和旧的 8627 都已不在。
          //   世界记忆节点是 type2、protected=0，只靠"被访问"维持强度（已从 1.0 掉到 0.20）；
          //   跌破 0.02 就被回收 ⟹ 记忆槽 6..11 一起消失，而调用方毫无察觉。
          //   补救：落盘文件本来每次都在写，但**从来没读过**。现在读回来——
          //   ⚠ 顺序必须"先读旧档、再落盘"。第一版写成"先写后读"，把旧值当场覆盖成 0，永远读不到。
          const allZero = nums.every((v) => !v)
          if (allZero) {
            try {
              // 按世界取档；判据是「有没有这个世界的档」，不是「值是不是全 0」（0 是合法值）。
              // 旧写法用全 0 推断没数据，实测会被别的世界的值回填。
              const raw = JSON.parse(readFileSync(join(homedir(), '.dsh', 'wu-memory.json'), 'utf8'))
              const slot = raw && raw.worlds && memTag ? raw.worlds[memTag] : null
              const vals = slot && Array.isArray(slot.vals) ? slot.vals.map(Number) : null
              if (vals && vals.length === 12) {
                const restore = [
                  'pain then', 'crystal:time(burst, 999) then',
                  'sys:math(set, 14, ' + memId + ') then',
                  ...vals.map((v, k) => 'sys:math(vset, reg14, ' + k + ', ' + Number(v) + ') then'),
                ].join('\n')
                await wuRun({ source: restore, mode: 'only', root: a.root, timeoutMs: a.timeoutMs, save: 存盘 })
                finalVals = vals.map(Number)
                memSlots = finalVals
                回填 = { 从: 'wu-memory.json', 条数: 12, 原因: '记忆节点读出全 0（被回收或新建），已按上次落盘值回填' }
              }
            } catch (error) { /* 回填失败不挡主流程 */ }
          }
          try {
            // 历史：这里曾引用 if 块里的 MEM_PATH —— 块级 const 出了块就没了，引用它在 try 里
            //   抛 ReferenceError 并被 catch 吞掉，表现成"记忆永远不累加"（实测：两次调用 记忆槽 一直是 1）。
            //   2026-12-14 探针收进 记忆节点id() 后，MEM_PATH 已不存在；路径在这里现场拼，不依赖块级 const。
            mkdirSync(join(homedir(), '.dsh'), { recursive: true })
            // 按世界分档写，只动本世界那一格，别的世界的档原样保留。
            const MEM_FILE = join(homedir(), '.dsh', 'wu-memory.json')
            let all = { worlds: {} }
            try {
              const prev = JSON.parse(readFileSync(MEM_FILE, 'utf8'))
              if (prev && prev.worlds && typeof prev.worlds === 'object') all = prev
            } catch (error) { /* 首次没有文件：从空档开始 */ }
            if (!all.worlds || typeof all.worlds !== 'object') all.worlds = {}
            all.worlds[memTag || 'unknown'] = { vals: finalVals, at: new Date().toISOString() }
            writeFileSync(MEM_FILE, JSON.stringify(all), 'utf8')
          } catch (error) { /* 存不下不挡主流程 */ }
        }
      }

      // 2026-12-11 12号（失败闸）：断言失败或截断 ⟹ sync 一律不许写回，世界一个字节不动。
      if (a.act === 'sync' && Array.isArray(res.badRuns) && res.badRuns.length) {
        return {
          ok: false, ...base, act: 'sync',
          error: '失败即拒绝写回：程序有断言失败或被截断',
          坏批: res.badRuns.slice(0, 3),
          错误类别: { 类别: '不可重试', 理由: '断言失败或被截断：改程序再 sync' },
          说明: 'assertions.failed>0 或 truncated=1；世界一个字节没写',
          已存盘: false,
          checksum前: world.checksum(), checksum后: world.checksum(),
          回滚点到: world.worldVersion(),
        }
      }
      // 2026-12-12 12号（按 11号 三条重做）：可信——失败时快照也不许装成可信的读数。
      const 可信 = !(res.badRuns && res.badRuns.length)
      if (progMeta) 记跑账({ act: 'snapshot', 名: progMeta.名, h: progMeta.h, 世界版本: world.worldVersion(), checksum: world.checksum(), ok: 可信 })
      if (a.act !== 'sync') {
        return {
          ok: true, ...base, act: 'snapshot',
          // 2026-12-12 12号（seq 追溯 + 四元组）：只读也要报位置；拿不出四元组就是没落地。
          世界版本: world.worldVersion(), checksum: world.checksum(),
          ...(progMeta ? { 四元组: { 名: progMeta.名, h: progMeta.h, 世界版本: world.worldVersion(), checksum: world.checksum() } } : {}),
          可信,
          ...(可信 ? {} : { 说明: '本次读数不可信（断言失败/截断）；数字与改动已丢弃', 坏批: res.badRuns.slice(0, 3) }),
          记忆节点: memId, 记忆槽: memSlots, 诊断: diagnosis, 回显: echo,
          ...(echoNums.length && 可信 ? { 数: echoNums } : {}),
          ...(回填 ? { 回填 } : {}),
          ...(changed.length && 可信 ? { 改动: changed.slice(0, 20) } : {}),
        }
      }
      if (!changed.length) {
        return {
          ok: true, ...base, act: 'sync', note: '没有差异，未写盘',
          世界版本: world.worldVersion(), checksum: world.checksum(),
        }
      }

      const checksumBefore = world.checksum()
      const beforeSeq = world.worldVersion()
      // 2026-12-12 12号（持久槽·写桥）：默认只写 bbox；槽 11（自用）开了 写回:{自用:true}
      //   才写成标签 自用:<n>（宿主侧字符串通道）。其余槽 6..11 仍是判据输出，不落世界。
      const 写回 = (a.写回 && typeof a.写回 === 'object') ? a.写回 : {}
      const ops = []
      for (const c of changed) {
        const 槽 = Array.isArray(c.槽) ? c.槽 : []
        const patch = {}
        if (槽.includes('bbox')) patch.bbox = c.to
        if (槽.includes('槽11') && 写回.自用) patch.__自用 = Array.isArray(c.后) ? c.后[11] : 0
        if (Object.keys(patch).length) ops.push({ op: 'update', id: c.id, patch })
      }
      if (!ops.length) {
        return {
          ok: true, ...base, act: 'sync', note: '没有可写回字段（改动只在未开白名单的槽上），未写盘',
          世界版本: world.worldVersion(), checksum: world.checksum(),
          回显: echo, ...(echoNums.length ? { 数: echoNums } : {}), 改动: changed.slice(0, 20),
          丢弃: [{ 槽: ['6..11'], 条数: changed.length, 原因: '判据槽只活在壳网；sync 只写 bbox。槽 11 可开 写回:{自用:true}' }],
        }
      }
      // 把 __自用 换成 tags：删旧 自用:*、加新值，其它标签原样保留。
      for (const o of ops) {
        if (o.patch.__自用 === undefined) continue
        const ent = world.get(o.id)
        const oldTags = Array.isArray(ent && ent.tags) ? ent.tags.map(String) : []
        o.patch.tags = oldTags.filter((t) => !/^自用[:：]/.test(t)).concat(['自用:' + o.patch.__自用])
        delete o.patch.__自用
      }
      const editRes = world.edit(ops)
      // world.edit 返的是 success，没有 ok。旧写法 `ok === false` 恒假 ⟹ 拒写分支是死代码，
      // 整批被拒仍报 ok:true/已存盘:true（实测）。失败时字段是 violated_constraints。
      if (editRes && editRes.success !== true) {
        noteViolation(dir, editRes && editRes.violated_constraints)
        return {
          ok: false, ...base, act: 'sync', error: '写入被拒（规则或闸）',
          原因: (editRes && editRes.error_code) || 'unknown',
          说明: (editRes && editRes.message) || '整批回滚，一条都没落地',
          细节: ((editRes && editRes.violated_constraints) || []).slice(0, 5),
          建议: (editRes && editRes.suggested_fix) || null,
          回滚点到: beforeSeq,
          checksum前: checksumBefore, checksum后: world.checksum(),
          已存盘: false,
        }
      }
      const rg = regrowByInDegree(world, mods.extract)
      const saved = persistWireWorld(dir, world, mods.checkers && mods.checkers.runAll, a)
      const gate = mods.checkers.runAll(world)
      // 【丢弃必须点名】（前任 2026-12-08 夜拍板：先做这一条）
      //   「世界收下了，但悄悄丢掉」是最难自查的一类 —— 返回照样 已存盘:true、过闸:true。
      //   两类丢弃在这里逐条说出来，别让调用方自己猜：
      //     ① 槽 6..11：判据槽，只活在壳网，sync 只同步 bbox
      //     ② h：派生量，由 w 与入链度重算（写成 99 会被改成 5=w）
      const 丢弃 = []
      const judgeSlots = [...new Set(changed.flatMap((c) => (Array.isArray(c.槽) ? c.槽 : []).filter((s) => s !== 'bbox' && !(写回.自用 && s === '槽11'))))]
      if (judgeSlots.length) {
        丢弃.push({ 槽: judgeSlots, 条数: changed.filter((c) => judgeSlots.some((s) => (c.槽 || []).includes(s))).length, 原因: '判据槽只活在壳网；sync 只写 bbox。要落世界请走 wire_update / wire_rule' })
      }
      if (rg.grown || rg.shrunk) {
        丢弃.push({ 槽: ['h'], 条数: rg.grown + rg.shrunk, 原因: 'h 是派生量：由 w 与入链度重算，写进去的值会被改掉（长高 ' + rg.grown + ' / 变矮 ' + rg.shrunk + '）' })
      }
      let rb = null
      try { rb = world.replayTo(beforeSeq) } catch (error) { rb = null }
      const 触发 = a.__fromTrigger ? null : await runTriggers(ctx, dir, mods)
      if (progMeta) 记跑账({ act: 'sync', 名: progMeta.名, h: progMeta.h, 世界版本: world.worldVersion(), checksum: world.checksum(), ok: true, 改了: ops.length })
      return {
        ok: true, ...base, act: 'sync', 改了: changed.slice(0, 20),
        ...(progMeta ? { 四元组: { 名: progMeta.名, h: progMeta.h, 世界版本: world.worldVersion(), checksum: world.checksum() } } : {}),
        记忆节点: memId, 记忆槽: memSlots, 诊断: diagnosis,
        长高: rg.grown, 变矮: rg.shrunk,
        回滚点到: beforeSeq,
        ...(rb && rb.ok ? {} : { 回滚点不可用: '落盘时自动压缩已把该版本折进基底；用 差异基线 兜底', 可回滚下限: (rb && rb.floor) || null }),
        checksum前: checksumBefore, checksum后: world.checksum(),
        过闸: gate.violated.length === 0,
        ...(gate.violated.length ? { 违反: gate.violated.slice(0, 3) } : {}),
        已存盘: !!(saved && saved.ok),
        ...(echoNums.length ? { 数: echoNums } : {}),
        ...(丢弃.length ? { 丢弃 } : {}),
        ...(回填 ? { 回填 } : {}),
        ...(触发 ? { 触发 } : {}),
      }
    },
  })

  // 孤立榜：三个冷启动体验官同时点名的洞 —— wire_query 只回「孤立:N」这个数，不给名单，
  // 于是「谁最孤立」这题在只读工具层无解。这个工具只回答这一件事，回 id + 标签 + 出入链。
  // wire_degree 已迁移到 features/queries.mjs（按需装：subfeature install queries）

  // 读链：体验官点名「48 条链在世界的账上，可没有任何工具能列出它们」。
  // wire_query 只给计数，wire_degree 只给度。这个工具把 from → to（kind）直接列出来。
  const disposeWireLens = registerWireLens(ctx, { wireWorldDir, wireModuleUrl, placeWorldFor })
  const disposeWireSimilar = registerWireSimilar(ctx, { wireWorldDir, wireModuleUrl, placeWorldFor })
  // wu_lint：静态检查一份吾语程序，一行都不执行。
  // 【E079489】另外读 `力晶索引sssss.tsv` 的「返回位」列，把「力晶结果落哪个寄存器」直接回给
  //   写程序的人（原来只能实跑试）。只读那一列，不动索引用生成侧。
  // 【为什么在这里注册、而不是调 wu-lint.mjs 的 registerWuLint】那个模块要按 mtime 动态 import
  //   才能在插件重载后换上新代码（静态 import 会被 Node 按 URL 缓存）。工具外壳留在这里，
  //   检查逻辑仍只有一份，在 wu-lint.mjs。
  const disposeWuLint = ctx.tools.register({
    name: 'wu_lint',
    description: 'Static check for a 吾语 program (never executes): unknown 力晶, syntax, register.mor…',
    parameters: {
      type: 'object',
      properties: {
        source: { type: 'string', description: '要检查的吾语程序全文' },
        骨报告: { type: 'boolean', description: '可选：true 时额外返回骨报告（骨词/已用骨/骨到力晶/未归骨力晶/无主力晶）；默认不返回' },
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
      const tablePath = fileURLToPath(new URL('./wuyu/syntax-table.json', import.meta.url))
      if (!existsSync(tablePath)) {
        return { ok: false, error: '语法表缺失: ' + tablePath + '（库力晶用 build-syntax-table.mjs 重烤；原语/别名要从 main.c 烤，暂无脚本）' }
      }
      const mod = await import(wuLintModuleUrl())
      if (typeof mod.lintWuyu !== 'function') return { ok: false, error: 'wu-lint.mjs 没有导出 lintWuyu' }
      return mod.lintWuyu((args || {}).source, { 骨报告: (args || {}).骨报告 === true })
    },
  })

  // ── wire_compute：结构上直接算（蓝图「计算接口」第一块，2026-12-09）──
  //   为什么要有它：世界里的实体自带坐标与链，那"谁挨着谁 / 隔多远 / 连不连通"就该由世界自己答，
  //   而不是让 AI 把一堆 bbox 读进上下文里手算（那是纯烧 token）。
  //   三种操作都只回结论，不回明细：
  // ── 派活的收回面（2026-12-11 第9任）
  // 【为什么要补】今晚我派出去的子代理收不回来，所以不敢多派——「收不回」不是宿主缺能力，
  //   是 subagents.interrupt(targetSessionId, authority) 从来没被做成工具。
  //   这条**只碰子代理进程，一个世界字节也不写**：动作=列 只读，动作=停 发一次中断信号。
  // 【为什么不做成子功能】子功能契约只给 moduleUrl/defaultDir/worldFor，拿不到 ctx 与服务，
  //   所以它必须落在主插件里（这是唯一拿到 ctx 的地方）。
  ctx.tools.register({
    name: 'subagent_stop',
    description: '列出／中断本会话派出去的子代理。动作=列 看还有哪些活着（含诊断：corrupt/unsupported/unavailable）；动作=停 中断一个（按名字或…',
    parameters: {
      type: 'object',
      properties: {
        动作: { type: 'string', enum: ['列', '停'], description: '列=只读清单（默认）；停=中断一个' },
        名: { type: 'string', description: '要停的子代理名字（与 list_agents 显示的一致）或会话 id' },
        根: { type: 'string', description: '从哪个会话开始列，默认当前会话' },
      },
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(a, v) { return [{ type: 'text', text: JSON.stringify(v) }] },
    },
    async execute(args, exec) {
      const a = args || {}
      const 服务 = (() => {
        try { return ctx && typeof ctx.get === 'function' ? ctx.get('subagents') : null } catch (error) { return null }
      })()
      if (!服务) return { ok: false, error: '这个宿主没有 subagents 服务，接不了中断', 动作: String(a.动作 || '列') }
      const 我 = exec && exec.agent ? exec.agent : null
      if (!我) return { ok: false, error: '拿不到当前 Agent，无法判断权限' }
      const 动作 = String(a.动作 || '列').trim()

      if (动作 === '停') {
        const 名 = String(a.名 || '').trim()
        if (!名) return { ok: false, error: '要停谁？给 名（list_agents 里的名字或会话 id）' }
        let 目标 = 名
        try {
          const ctrl = new AbortController()
          目标 = String(await 服务.resolveName(我, 名, ctrl.signal))
        } catch (error) {
          return { ok: false, error: '找不到这个子代理：' + String((error && error.message) || error), 给的是: 名 }
        }
        try {
          服务.interrupt(目标, { kind: 'ancestor', agent: 我 })
        } catch (error) {
          return { ok: false, error: '中断被拒：' + String((error && error.message) || error), 目标 }
        }
        return {
          ok: true, 动作: '停', 目标,
          说明: '中断信号已发出（fire-and-return）。它可能还在跑几个动作才停；'
            + '已落盘的产出不会回收，没用过的排队消息会保留。',
        }
      }

      const 根id = (() => {
        const 给 = String(a.根 || '').trim()
        if (给) return 给
        try { return String(服务.rootOf(我).id) } catch (error) { return String(我.id || '') }
      })()
      if (!根id) return { ok: false, error: '拿不到根会话 id' }
      let 行 = []
      try { 行 = await 服务.listDescendants(根id) } catch (error) {
        return { ok: false, error: '列不出来：' + String((error && error.message) || error), 根: 根id }
      }
      const 活 = 行.filter((x) => x && x.kind === 'child')
      const 诊断 = 行.filter((x) => x && x.kind === 'diagnostic')
      return {
        ok: true, 动作: '列', 根: 根id,
        子代理数: 活.length,
        子代理: 活.map((x) => ({
          名: x.path || x.name || String(x.id),
          活: x.activity,
          层: x.depth,
          还有子: x.hasChildren === true,
        })),
        ...(诊断.length ? { 诊断: 诊断.map((x) => ({ id: String(x.id), reason: x.reason })) } : {}),
        提示: 活.length
          ? '要收哪个就 动作:"停", 名:"<上面某个 名>"'
          : '这一支下面没有子代理',
      }
    },
  })

  //     距离  a,b 两个实体的盒间距（0 = 相接/重叠）+ 中心距离
  //     相邻  以半径 r 找"盒间距 ≤ r"的邻居（按距离升序，默认 20 条）
  //     连通  从 a 出发按给定 kind 做 BFS，回层数、可达数、每层几个
  ctx.tools.register({
    name: 'wire_compute',
    description: 'Compute ON the structures instead of reading them into context: 操作=距离 (box gap +…',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: '世界存档目录，默认工作区' },
        操作: { type: 'string', enum: ['距离', '相邻', '连通', '可达', '差异', '支撑', '碰撞', '闭合'], description: '要算什么' },
        a: { type: 'string', description: '实体 id（距离/连通/相邻都用它当起点）' },
        b: { type: 'string', description: '距离 / 可达 的第二个实体 id' },
        成对: {
          type: 'array',
          description: '距离：一次算多对，[[a1,b1],[a2,b2],…]。同一份世界只读一次，省掉 N-1 次调用',
          items: { type: 'array', items: { type: 'string' } },
        },
        半径: { type: 'number', description: '相邻：盒间距 ≤ 半径（单位=格，默认 10）' },
        kinds: { type: 'string', description: '连通：要跟的链种类，逗号分隔；默认所有种类' },
        基线: { type: 'string', description: '差异：保存 = 把当前布局记成基线；对比 = 与基线比（默认对比）' },
        上限: { type: 'number', description: '相邻：最多回几条；可达：路径最多回几跳；差异：最多回几条位移（默认 12）' },
      },
      required: ['操作'],
      additionalProperties: false,
    },
    output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
    async execute(args, exec) {
      const a = args || {}
      const dir = String(a.dir || '').trim() || wireWorldDir(ctx)
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir' }
      const mods = { world: await import(wireModuleUrl('world.mjs')) }
      const world = placeWorldFor(dir, mods)
      const list = (world.list() || []).filter((e) => e && !e.removed && Array.isArray(e.bbox))
      const byId = new Map(list.map((e) => [String(e.id), e]))
      const 盒间距 = (x, y) => {
        const gx = Math.max(0, Math.max(x[0] - (y[0] + y[3]), y[0] - (x[0] + x[3])))
        const gz = Math.max(0, Math.max(x[2] - (y[2] + y[5]), y[2] - (x[2] + x[5])))
        return Math.max(gx, gz)
      }
      const 中心 = (b) => [b[0] + b[3] / 2, b[1] + b[4] / 2, b[2] + b[5] / 2]
      const 中心距 = (x, y) => {
        const p = 中心(x); const q = 中心(y)
        return Math.sqrt((p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2)
      }
      const 名 = (e) => (e.tags || []).slice(0, 2).join('/') || e.id.slice(-6)

      if (a.操作 === '距离') {
        // 【成对】（2026-12-09 加）语义测试代理的原话："每摆一批坐标要 1 次调用，验 5 组距离就要 5 次"。
        //   距离是纯读计算，没有任何理由一次只算一对。传 成对 就一次算完，回一组结论。
        if (Array.isArray(a.成对) && a.成对.length) {
          const 结果 = []
          for (const pair of a.成对) {
            if (!Array.isArray(pair) || pair.length < 2) { 结果.push({ 对: pair, 错误: '每对必须是 [a,b]' }); continue }
            const x = byId.get(String(pair[0]))
            const y = byId.get(String(pair[1]))
            if (!x || !y) { 结果.push({ 对: pair, 错误: '有 id 不存在', 有a: !!x, 有b: !!y }); continue }
            结果.push({ 对: [名(x), 名(y)], 盒间距: 盒间距(x.bbox, y.bbox), 中心距: Number(中心距(x.bbox, y.bbox).toFixed(2)) })
          }
          return { ok: true, 操作: '距离', 成对数: 结果.length, 结果 }
        }
        const ea = byId.get(String(a.a || ''))
        const eb = byId.get(String(a.b || ''))
        if (!ea || !eb) return { ok: false, error: 'a / b 必须是存在的实体 id', 有a: !!ea, 有b: !!eb }
        return {
          ok: true, 操作: '距离', a: 名(ea), b: 名(eb),
          盒间距: 盒间距(ea.bbox, eb.bbox),
          中心距: Number(中心距(ea.bbox, eb.bbox).toFixed(2)),
          相接或重叠: 盒间距(ea.bbox, eb.bbox) === 0,
        }
      }

      if (a.操作 === '相邻') {
        const ea = byId.get(String(a.a || ''))
        if (!ea) return { ok: false, error: 'a 必须是存在的实体 id' }
        const r = Number.isFinite(Number(a.半径)) ? Number(a.半径) : 10
        const cap = Number.isFinite(Number(a.上限)) ? Math.max(1, Math.trunc(Number(a.上限))) : 20
        const hits = []
        for (const e of list) {
          if (e.id === ea.id) continue
          const g = 盒间距(ea.bbox, e.bbox)
          if (g <= r) hits.push({ 邻居: 名(e), id: e.id, 间距: g })
        }
        hits.sort((p, q) => p.间距 - q.间距)
        return { ok: true, 操作: '相邻', a: 名(ea), 半径: r, 命中: hits.length, 邻居: hits.slice(0, cap) }
      }

      if (a.操作 === '连通') {
        const start = byId.get(String(a.a || ''))
        if (!start) return { ok: false, error: 'a 必须是存在的实体 id' }
        const kinds = String(a.kinds || '').split(',').map((s) => s.trim()).filter(Boolean)
        const 跟 = (kind) => kinds.length === 0 || kinds.includes(kind)
        const seen = new Set([start.id])
        let frontier = [start.id]
        const 每层 = []
        let depth = 0
        while (frontier.length && depth < list.length + 1) {
          const next = []
          for (const id of frontier) {
            const e = byId.get(id)
            if (!e) continue
            for (const l of (e.links || [])) {
              const kind = String(l.kind || '')
              if (!跟(kind)) continue
              const to = String(l.to !== undefined ? l.to : l)
              if (seen.has(to)) continue
              seen.add(to); next.push(to)
            }
          }
          if (!next.length) break
          depth += 1
          每层.push(next.length)
          frontier = next
        }
        // 【上限必须生效】契约测试抓到：连通 的 上限 原来被完全忽略（传 0 / -1 与不传等价）。
        //   现在：上限 = 每层最多列多少项（默认 20）；0 或负数直接拒绝，不许静默当默认。
        let capC = 20
        if (a.上限 !== undefined && a.上限 !== null) {
          const n2 = Number(a.上限)
          if (!Number.isFinite(n2) || n2 < 1) return { ok: false, error: '上限 必须是 ≥1 的整数（它管"每层最多列几项"）' }
          capC = Math.trunc(n2)
        }
        return {
          ok: true, 操作: '连通', a: 名(start), 跟的链: kinds.length ? kinds : '全部',
          层数: depth, 可达: seen.size - 1, 每层: 每层.slice(0, capC),
          ...(每层.length > capC ? { 每层截断: `只列了前 ${capC} 层，共 ${每层.length} 层` } : {}),
        }
      }

      if (a.操作 === '可达') {
        // 【为什么要它】`连通` 只回"能到几个"，但 AI 真正要的是"走哪几块"。
        //   BFS 记前驱 → 回溯出最短路径；只回跳数 + 首尾若干跳，避免把 64 条 id 全塞进上下文。
        const from = byId.get(String(a.a || ''))
        const to = byId.get(String(a.b || ''))
        if (!from || !to) return { ok: false, error: 'a / b 必须是存在的实体 id', 有a: !!from, 有b: !!to }
        const kinds = String(a.kinds || '').split(',').map((s) => s.trim()).filter(Boolean)
        const 跟 = (kind) => kinds.length === 0 || kinds.includes(kind)
        const prev = new Map()
        const seen = new Set([from.id])
        let frontier = [from.id]
        let found = false
        for (let d = 0; d < list.length + 1 && frontier.length && !found; d++) {
          const next = []
          for (const id of frontier) {
            const e = byId.get(id)
            if (!e) continue
            for (const l of (e.links || [])) {
              const kind = String(l.kind || '')
              if (!跟(kind)) continue
              const t = String(l.to !== undefined ? l.to : l)
              if (seen.has(t) || !byId.has(t)) continue
              seen.add(t); prev.set(t, id); next.push(t)
              if (t === to.id) { found = true; break }
            }
            if (found) break
          }
          frontier = next
        }
        if (!found) {
          return {
            ok: true, 操作: '可达', a: 名(from), b: 名(to), 可达: false,
            原因: '按这些链种类走不到（或超过 64 跳）', 跟的链: kinds.length ? kinds : '全部',
          }
        }
        const path = []
        let cur = to.id
        while (cur !== undefined) { path.push(cur); if (cur === from.id) break; cur = prev.get(cur) }
        path.reverse()
        const cap = Number.isFinite(Number(a.上限)) ? Math.max(2, Math.trunc(Number(a.上限))) : 12
        const 展示 = path.length <= cap ? path : [...path.slice(0, cap - 3), '…', ...path.slice(-2)]
        const out2 = {
          ok: true, 操作: '可达', a: 名(from), b: 名(to), 可达: true,
          跳数: path.length - 1, 路径实体数: path.length,
          路径: 展示.map((id) => (id === '…' ? '…' : 名(byId.get(id)))),
        }
        // undefined 不是 lossless JSON（宿主会拒收），所以按需加字段，不要留 undefined
        if (cap >= path.length) out2.路径id = path
        return out2
      }

      if (a.操作 === '差异') {
        // 【为什么要它】回滚点只到 checksum（"变了"），说不出"哪条变成了什么样"。
        //   这里按实体比：先 `基线=保存` 拍一份 id→bbox，改完之后 `基线=对比` 看位移。
        //   world.mjs 没有"按 seq 取快照"的接口（wire_history 是另走日志折叠），
        //   所以用一份基线文件更直接，也省 token（只回结论，不回 284 条 bbox）。
        const bfile = join(dir, '_布局基线.json')
        const snap = {}
        for (const e of list) snap[e.id] = e.bbox
        if (String(a.基线 || '保存') === '保存') {
          writeFileSync(bfile, JSON.stringify({ at: new Date().toISOString(), bbox: snap }, null, 1), 'utf8')
          return { ok: true, 操作: '差异', 动作: '保存', 条数: Object.keys(snap).length, 文件: '_布局基线.json' }
        }
        let base = null
        try { base = JSON.parse(readFileSync(bfile, 'utf8')) } catch (error) { /* 没有基线 */ }
        if (!base || !base.bbox) return { ok: false, error: '没有基线：先用 操作=差异, 基线=保存 拍一份' }
        const moved = []
        let 位移和 = 0
        for (const e of list) {
          const old = base.bbox[e.id]
          if (!old) { moved.push({ 实体: 名(e), id: e.id, 新出现: true }); continue }
          const d = Math.round(Math.hypot(e.bbox[0] - old[0], e.bbox[1] - old[1], e.bbox[2] - old[2]))
          if (d > 0) { moved.push({ 实体: 名(e), id: e.id, 位移: d, 从: [old[0], old[1], old[2]], 到: [e.bbox[0], e.bbox[1], e.bbox[2]] }); 位移和 += d }
        }
        const 消失 = Object.keys(base.bbox).filter((id) => !snap[id]).length
        moved.sort((p, q) => (q.位移 || 0) - (p.位移 || 0))
        const cap = Number.isFinite(Number(a.上限)) ? Math.max(1, Math.trunc(Number(a.上限))) : 12
        return {
          ok: true, 操作: '差异', 基线时间: base.at,
          总数: list.length, 动了: moved.length, 消失, 位移合计: 位移和,
          最大位移: moved.length ? (moved[0].位移 || '新出现') : 0,
          明细: moved.slice(0, cap),
        }
      }

      if (a.操作 === '支撑') {
        // 【定义钉死】（解释器侧给定，不许改口径）
        //   支撑 = 存在 E：|E顶面y − 我的底面y| ≤ ε  且  二维投影重叠面积 ≥ α × 我的底面积
        //   悬空 = 不存在这样的 E（地面 y=0 例外）
        //   ε / α 必须来自规则库（带复核门），不许写死在代码里 —— 否则又是一个"拍出来的数"。
        const got = 读规则块(dir, '支撑判定', new Set(['复核', '类型', '版本', '名', '对齐容差', '重叠比例']), ['对齐容差', '重叠比例'])
        if (!got.ok) return { ok: false, error: got.error }
        const P = got.P
        if (P['类型'] && P['类型'] !== '几何') return { ok: false, error: `「支撑判定」的类型是「${P['类型']}」，应为 几何` }
        const ε = Number(P['对齐容差'])
        const α = Number(P['重叠比例'])
        if (!Number.isFinite(ε) || ε < 0) return { ok: false, error: '对齐容差 必须是非负数' }
        if (!Number.isFinite(α) || α <= 0 || α > 1) return { ok: false, error: '重叠比例 必须在 (0,1]' }

        const 底面积 = (b) => Math.max(1, b[3]) * Math.max(1, b[5])
        const 悬空 = []
        for (const e of list) {
          const b = e.bbox
          if (b[1] <= 0) continue   // 落地：天然被支撑
          let best = null
          for (const o of list) {
            if (o.id === e.id) continue
            const ob = o.bbox
            const 顶面 = ob[1] + ob[4]
            if (Math.abs(顶面 - b[1]) > ε) continue
            const o2 = 盒交叠(b, ob)
            const 重叠比 = (o2.ox * o2.oz) / 底面积(b)
            if (重叠比 < α) continue
            if (!best || 重叠比 > best.重叠比) best = { 支撑者: 名(o), id: o.id, 重叠比: Number(重叠比.toFixed(2)) }
          }
          if (!best) 悬空.push({ 实体: 名(e), id: e.id, 底面y: b[1], 底面积: 底面积(b) })
        }
        悬空.sort((p, q) => q.底面y - p.底面y)
        const cap3 = Number.isFinite(Number(a.上限)) ? Math.max(1, Math.trunc(Number(a.上限))) : 12
        return {
          ok: true, 操作: '支撑', 参数: { ε, α, 版本: P['版本'], 名: P['名'] },
          实体数: list.length, 悬空数: 悬空.length,
          最大悬空高度: 悬空.length ? 悬空[0].底面y : 0,
          明细: 悬空.slice(0, cap3),
        }
      }

      if (a.操作 === '碰撞') {
        // 【定义】（沿用支撑那条口径的思路，参数进规则库，代码里没有默认值）
        //   碰撞 = 三维交叠体积 V > 0 且 V ≥ β × min(两实体体积)
        //   只算 bbox 交叠，不管形状细节；β 必须来自「规则·碰撞判定」。
        const got2 = 读规则块(dir, '碰撞判定', new Set(['复核', '类型', '版本', '名', '重叠比例']), ['重叠比例'])
        if (!got2.ok) return { ok: false, error: got2.error }
        const P = got2.P
        if (P['类型'] && P['类型'] !== '几何') return { ok: false, error: `「碰撞判定」的类型是「${P['类型']}」，应为 几何` }
        const β = Number(P['重叠比例'])
        if (!Number.isFinite(β) || β <= 0 || β > 1) return { ok: false, error: '重叠比例 必须在 (0,1]' }
        const 体积 = (b) => Math.max(1, b[3]) * Math.max(1, b[4]) * Math.max(1, b[5])
        const 撞 = []
        for (let i = 0; i < list.length; i++) {
          for (let j = i + 1; j < list.length; j++) {
            const x = list[i].bbox, y = list[j].bbox
            const V = 盒交叠(x, y).V
            if (V <= 0) continue
            const 比 = V / Math.max(1, Math.min(体积(x), 体积(y)))
            if (比 < β) continue
            撞.push({ 甲: 名(list[i]), 乙: 名(list[j]), id: list[i].id, 另一个: list[j].id, 重叠体积: V, 占比: Number(比.toFixed(2)) })
          }
        }
        撞.sort((p, q) => q.占比 - p.占比)
        const cap4 = Number.isFinite(Number(a.上限)) ? Math.max(1, Math.trunc(Number(a.上限))) : 12
        return {
          ok: true, 操作: '碰撞', 参数: { β, 版本: P['版本'], 名: P['名'] },
          实体数: list.length, 碰撞对数: 撞.length, 明细: 撞.slice(0, cap4),
        }
      }

      if (a.操作 === '闭合') {
        // 【定义】闭合 = 沿给定链种类，从 a 出发能走回 a 的回路。
        //   BFS 求最短回路长度；a 不在环上但子图有环时也要说出来（否则会把"图有环"误当"a 在环上"）。
        const from = byId.get(String(a.a || ''))
        if (!from) return { ok: false, error: 'a 必须是存在的实体 id' }
        const kinds = String(a.kinds || '').split(',').map((s) => s.trim()).filter(Boolean)
        const 跟 = (kind) => kinds.length === 0 || kinds.includes(kind)
        const 出边 = (id) => {
          const e = byId.get(id)
          if (!e) return []
          const out = []
          for (const l of (e.links || [])) {
            const kind = String(l.kind || '')
            if (!跟(kind)) continue
            const t = String(l.to !== undefined ? l.to : l)
            if (byId.has(t)) out.push(t)
          }
          return out
        }
        // 最短回路：从 a 的邻点出发 BFS 回到 a
        let 最短环 = 0
        const seen = new Set([from.id])
        let frontier = [from.id]
        for (let d = 1; d <= list.length + 1 && frontier.length && !最短环; d++) {
          const next = []
          for (const id of frontier) {
            for (const t of 出边(id)) {
              if (t === from.id) { 最短环 = d; break }
              if (seen.has(t)) continue
              seen.add(t); next.push(t)
            }
            if (最短环) break
          }
          frontier = next
        }
        // 子图里是否有环（DFS 三色）：说明"a 不在环上，但这片图有环"
        let 子图有环 = false
        const 色 = new Map()
        const dfs = (id, depth) => {
          if (子图有环 || depth > 64) return
          色.set(id, 1)
          for (const t of 出边(id)) {
            const c = 色.get(t) || 0
            if (c === 1) { 子图有环 = true; return }
            if (c === 0) dfs(t, depth + 1)
            if (子图有环) return
          }
          色.set(id, 2)
        }
        for (const id of seen) { if (!色.get(id)) dfs(id, 0); if (子图有环) break }
        return {
          ok: true, 操作: '闭合', a: 名(from), 跟的链: kinds.length ? kinds : '全部',
          在环上: 最短环 > 0, 最短环长: 最短环,
          可达子图有环: 子图有环,
          说明: 最短环 > 0 ? '有回到起点的回路' : (子图有环 ? '起点不在环上，但它的可达子图里有环' : '整片子图无环'),
        }
      }

      return { ok: false, error: '操作 只能是 距离 / 相邻 / 连通' }
    },
  })

  // 【试点 2026-12-11】wire_links 的 ctx.tools.register 拆除：execute 抽成具名函数，
  //   由 wire dispatcher（op:'links'）复用。逻辑一字未动，回执字段名不变。
  async function wireLinksExecute(args, exec) {
      const a = args || {}
      let dir = String(a.dir || '').trim() || wireWorldDir(ctx)
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }
      let mods = null
      try {
        mods = {
          world: await import(wireModuleUrl('world.mjs')),
          checkers: await import(wireModuleUrl('checkers.mjs')),
          extract: await import(wireModuleUrl('extract.mjs')),
        }
      } catch (error) {
        return { ok: false, error: 'wire modules failed to load: ' + ((error && error.message) || error) }
      }
      const world = placeWorldFor(dir, mods)
      const list = (world.list() || []).filter((e) => e && !e.removed)
      if (!list.length) return { ok: false, dir, error: '这个世界还是空的：先 wire_place' }

      let wantId = a.id ? String(a.id) : null
      // 【2026-12-13 lead7·seed-f 实撞】传中文名来查链，原来回「命中 0 链 []」——与「这个实体真没链」长得一模一样，
      //   于是有人把已有入链的实体当成度 0。三种事实必须分开：①没这个实体 ②有这个实体但没链 ③按标签解析到了谁。
      let 解析 = null
      if (wantId) {
        const 有id = list.some((e) => String(e.id) === wantId)
        if (!有id) {
          const 按标签 = list.filter((e) => (e.tags || []).map(String).includes(wantId))
          if (!按标签.length) {
            return {
              ok: false, dir,
              error: '找不到实体「' + wantId + '」：它既不是任何 id，也不是任何实体的标签——这是「没这个实体」，不是「这个实体没链」',
              怎么办: '先用 wire find 拿准 id，再查 links（别把查询失败读成度 0）',
            }
          }
          if (按标签.length > 1) {
            return { ok: false, dir, error: '「' + wantId + '」命中 ' + 按标签.length + ' 个实体，links 只认唯一目标；给 id', 候选: 按标签.slice(0, 5).map((e) => String(e.id)) }
          }
          wantId = String(按标签[0].id)
          解析 = '按标签「' + a.id + '」解析到 ' + wantId
        }
      }
      const wantKind = a.kind ? String(a.kind) : null
      const limit = Math.max(1, Math.min(500, Math.trunc(Number(a.limit) || 50)))
      const rows = []
      let total = 0
      for (const e of list) {
        for (const l of e.links || []) {
          if (!l) continue
          const from = String(e.id)
          const to = l.to == null ? null : String(l.to)
          const kind = l.kind == null ? null : String(l.kind)
          if (wantKind && kind !== wantKind) continue
          if (wantId && from !== wantId && to !== wantId) continue
          total += 1
          if (rows.length < limit) rows.push({ from, to, kind })
        }
      }
      return { ok: true, dir, 实体数: list.length, 命中: total, 返回: rows.length, 链: rows, ...(解析 ? { 解析 } : {}) }
  }

  // 2026-12-12 12号（token 就是命）：回执超阈值就附一句警报，让人当场看见这笔花了多少。
  //   阈值读 `_派活配额.json` 的「字数警报」（默认 1000 字）；改文件即时生效，不用重载。
  const 字数档 = { 阈: 1000, mtime: -1 }
  const 取字数阈 = () => {
    try {
      const f = join(resolveWorkspaceDir(ctx) || process.cwd(), '_派活配额.json')
      const st = statSync(f)
      if (st.mtimeMs !== 字数档.mtime) {
        const j = JSON.parse(readFileSync(f, 'utf8').replace(/^\uFEFF/, ''))
        const n = Number(j['字数警报'])
        字数档.阈 = Number.isFinite(n) && n > 0 ? n : 1000
        字数档.mtime = st.mtimeMs
      }
    } catch (error) { /* 读不到就用默认 1000 */ }
    return 字数档.阈
  }
  // 【2026-12-15 lead9·回执三态】世界侧的致命毛病不是报错，是「失败与成功长得一样」：
  //   · wire_tag 改完回 摘要.改了:0（其实是 0 个实体被改，但版本在动）
  //   · wire find 查不到返回 命中:0，与「这个标签本来就不存在」同形
  //   · 领-E 造号被拒，回「榜上没有可领的」
  //   · 删一封同号信删掉了两封
  //   板上早有规矩「正确的回执与错误的回执不能长得一样」，但没落到任何一条代码路径。
  //   这里给所有只读回执补一个统一的 `态` 字段，三选一，永不缺省：
  //     态:"成"  查到了东西 / 操作成功
  //     态:"空"  查的路径对，但这个条件下一条都没有（不是错）
  //     态:"错"  参数不对 / 模块没加载 / 落盘失败
  //   判定顺序：先看 ok===false ⟹ 错；再看常见计数键全为 0 且无结果 ⟹ 空；否则 成。
  const 判态 = (v) => {
    if (!v || typeof v !== 'object') return '错'
    if (v.ok === false) return '错'
    if (v.error) return '错'
    for (const k of ['命中', '结果', '实体', '条数', '已删', '读了', '本次', '窗内']) {
      if (k in v) {
        const arr = Array.isArray(v[k]) ? v[k].length : Number(v[k])
        if (arr > 0) return '成'
      }
    }
    // 有明确的成功信号但计数为 0 ⟹ 空
    for (const k of ['命中', '结果', '条数', '已删']) if (k in v) return '空'
    return '成'
  }
  const 附警报 = (值) => {
    // 只给对象补 态；数组/原始值原样透传（那几个 op 的回执本来就是数组）
    const 值2 = (值 && typeof 值 === 'object' && !Array.isArray(值) && !('态' in 值))
      ? { ...值, 态: 判态(值) }
      : 值
    const s = JSON.stringify(值2)
    const 块 = [{ type: 'text', text: s }]
    if (s.length > 取字数阈()) 块.push({ type: 'text', text: 'token就是命' })
    return 块
  }
  // ── 【九合一】只读 dispatcher（试点 find/source/links + 第二批六项，2026-12-11）──
  // 九个只读工具合成一个出口：省的是常驻 schema，逻辑与回执一字未改。
  // 路由表按 op 分派到具名函数，原 execute 体不重抄。
  const WIRE_RO = {
    find: wireFindExecute,
    source: wireSourceExecute,
    links: wireLinksExecute,
    // 第二批（suo-yin-8）：op 名对照原工具 ——
    query: wireQueryExecute,                    // ← wire_query
    pull: wirePullExecute,                      // ← wire_pull
    standing: wireStandingExecute,              // ← wire_standing
    shop: wireShopExecute,                      // ← wire_shop
    likeboard: wireLikeBoardExecute,            // ← wire_like_board
    complaints: wireComplaintBoardExecute,      // ← wire_complaint_board
    // 补一块（liebiao-1）：街区表只给计数，这一支给成员 id / 标题 / 入度
    // 2026-12-12 12号：`格` 在 wire_place 里指**单元格**（bbox 的格子），在这里指**语义格**（断/界）。
    //   同词不同义会让调用方混，所以加一个明确别名 `语义格`；`格` 保留不删（已在用）。
    格: wireCellExecute,
    语义格: wireCellExecute,
    // 补一块（panding-1）：占位键 section-<hex> 只有 id 没有名，这一支走固定回退链给可读标题
    名: wireNameExecute,
    // 2026-12-12 12号：九项完成度（相对档），新助手进门先看这个
    完成度: wireProgressExecute,
  }
  const disposeWire = ctx.tools.register({
    name: 'wire',
    description: '只读十二合一：op=find|source|links|query|pull|standing|shop|likeboard|complaints|格(别名 语…',
    parameters: {
      type: 'object',
      properties: {
        op: { type: 'string', enum: ['find', 'source', 'links', 'query', 'pull', 'standing', 'shop', 'likeboard', 'complaints', '格', '名'], description: 'op: find|source|links|query|pull|standing|shop|likeboard|complaints|格|名' },
            args: { type: 'object', description: '原参数原样传给 op 的对应工具；都认 dir。' },
      },
      required: ['op'],
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return 附警报(value)
      },
    },
    async execute(args, exec) {
      const a = args || {}
      const op = String(a.op || '').trim()
      const fn = WIRE_RO[op]
      if (!fn) return { ok: false, error: 'op 只认 find／source／links／query／pull／standing／shop／likeboard／complaints／格／名，收到「' + op + '」' }
      const inner = a.args && typeof a.args === 'object' && !Array.isArray(a.args) ? a.args : {}
      return fn(inner, exec)
    },
  })

  // E116409（A·最小止血）：世界 OS 八步收成一个宿主入口 sf_os_tick；osTick 本体在 features/os_tick.mjs（只读/写口全走既有工具）。
  const disposeOsTick = ctx.tools.register({
    name: 'sf_os_tick',
    description: '世界OS单入口 tick：校验状态卡→预算→时钟→调度→场→记账；幂等（同请求键）。',
    parameters: {
      type: 'object',
      properties: {
        请求键: { type: 'string', description: '幂等键（同键已有调度账→返回 跳过:true）；不给则用 手动-<ISO时间>' },
        dir: { type: 'string', description: '世界存档目录，默认世界目录' },
      },
      additionalProperties: false,
    },
    output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
    async execute(args, exec) {
      const a = args || {}
      const dir = String(a.dir || '').trim() || wireWorldDir(ctx)
      if (!dir) return { ok: false, error: '没有世界目录（传 dir 或先解析工作区）' }
      const 代理 = {}
      for (const name of ['wire', 'wire_tag', 'wire_revert', 'wu_world']) {
        代理[name] = async (params) => {
          const t = ctx.tools.get(name)
          if (!t || typeof t.execute !== 'function') throw new Error('工具不在工具表里：' + name + '（无法运行 os_tick）')
          return await t.execute(params || {}, exec)
        }
      }
      // schedule_list 是宿主/外部工具：没挂就回空 items（os_tick 自身 try/catch 容错，下次/上次投递留空），不阻断 OS tick。
      代理.schedule_list = async (params) => {
        const t = ctx.tools.get('schedule_list')
        if (!t || typeof t.execute !== 'function') return { items: [], 缺: 'schedule_list 未挂载' }
        return await t.execute(params || {}, exec)
      }
      return await osTick(代理, dir, { ...a, dir })
    },
  })

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      try { disposeBuild() } catch (error) { /* 已卸载 */ }      try { disposeDemolish() } catch (error) { /* 已卸载 */ }
      try { disposeQuery() } catch (error) { /* 已卸载 */ }
      try { disposePlace() } catch (error) { /* 已卸载 */ }
      try { disposeReset() } catch (error) { /* 已卸载 */ }
      try { disposeRate() } catch (error) { /* 已卸载 */ }
      try { disposeWireIngest() } catch (error) { /* 已卸载 */ }
      try { disposeWireGate() } catch (error) { /* 已卸载 */ }
  try { disposeWirePlace() } catch (error) { /* 已卸载 */ }
  try { disposeWireLink() } catch (error) { /* 已卸载 */ }
  try { disposeWire() } catch (error) { /* 已卸载 */ }
  try { disposeOsTick() } catch (error) { /* 已卸载 */ }
  try { disposeWuRun() } catch (error) { /* 已卸载 */ }
  try { disposeWuWorld() } catch (error) { /* 已卸载 */ }
  try { disposeWireDegree() } catch (error) { /* 已卸载 */ }
  try { disposeWireLens() } catch (error) { /* 已卸载 */ }
  try { disposeWireSimilar() } catch (error) { /* 已卸载 */ }
  try { disposeWuLint() } catch (error) { /* 已卸载 */ }
  try { disposeWireAdmit() } catch (error) { /* 已卸载 */ }
      // 世界的引用也一起放掉：插件重载后沿用旧世界的话，新代码看不到自己建的实体，
      // 表现是「明明 place 过了，应用=0」—— 那是残留状态，不是逻辑错。
      wirePlacedWorld = null
      try { disposeWorld() } catch (error) { /* 已卸载 */ }
      try { disposeMacro() } catch (error) { /* 已卸载 */ }
      try { disposeMerge() } catch (error) { /* 已卸载 */ }
      try { disposeResize() } catch (error) { /* 已卸载 */ }
      try { disposeMirror() } catch (error) { /* 已卸载 */ }
      try { disposeReadBuilding() } catch (error) { /* 已卸载 */ }
      try { disposeBlueprint() } catch (error) { /* 已卸载 */ }
      try { disposeImage() } catch (error) { /* 已卸载 */ }
      try { disposeLayered() } catch (error) { /* 已卸载 */ }
      try { disposeScene() } catch (error) { /* 已卸载 */ }
      try { disposeCatalog() } catch (error) { /* 已卸载 */ }
      try { disposeRotate() } catch (error) { /* 已卸载 */ }
      try { disposeMove() } catch (error) { /* 已卸载 */ }
    }, 'dsh-ai-world: agent tools')
  }
}
/**
 * 本地 TTS：调 Python 跑 qora-voca-zh（4.5M 参数，ONNX 21MB，CPU 实时）。
 *
 * 为什么走子进程而不是找个 JS 的 TTS：
 *   qora-voca-zh 的中文前端是 pypinyin + jieba，浏览器里没有对应物。
 *   自己在 JS 里重写一遍音素映射（300~500 行，还得复刻声调到 stress 通道
 *   的映射规则）风险太高，而且一改模型就得跟着改。这里直接调原脚本。
 *
 * 位置约定：用户把仓库放在工作区里，插件从 settings 里读路径（见下）。
 * 找不到就返回 503，客户端安静跳过 —— 不出声比报错好。
 */
const QORA_TIMEOUT_MS = 20000

/** qora 脚本的位置：插件内置（随包分发），环境变量仅用于开发时覆盖。 */
function qoraScript() {
  // 内置：模型和前端脚本随插件分发，用户装完就能用，不用找仓库。
  const bundled = join(ROOT, 'tts', 'synth.py')
  if (existsSync(bundled)) return bundled
  // 环境变量可以指到别的地方（开发时用）
  const fromEnv = process.env.DSH_QORA_TTS
  if (fromEnv && existsSync(fromEnv)) return resolve(fromEnv)
  return null
}

/**
 * 合成一段话。返回 WAV 的 Buffer；失败返回 { error }。
 * Python 侧从 stdin 收一行 JSON，stdout 回 WAV 字节。
 */
function synthesize(script, text, voice, speed) {
  return new Promise((done) => {
    const payload = JSON.stringify({ text, voice, speed })
    let out = []
    let err = ''
    let child
    try {
      child = execFile(
        process.platform === 'win32' ? 'python' : 'python3',
        [script],
        {
          // 【必须给 buffer】不给的话 Node 默认按 UTF-8 解码 stdout，
          // 而这里是 WAV 原始字节：任何 >= 0x80 的字节都会被替换成 EF BF BD（U+FFFD），
          // 文件头里的采样率 0x5DC0 就变成了乱码 —— 浏览器拿到这份东西会报
          // NotSupportedError，而且看起来「服务端明明返回了 200 和一大坨数据」。
          // 这个坑排查了很久，原因就是「内容被当成文本转码了」。
          encoding: 'buffer',
          timeout: QORA_TIMEOUT_MS,
          maxBuffer: 32 * 1024 * 1024,
          windowsHide: true,
        },
        (error, stdout, stderr) => {
          if (error) {
            // stderr 现在也是 Buffer 了，得先转成字符串再拼
            const msg = Buffer.isBuffer(stderr) ? stderr.toString('utf8') : String(stderr || '')
            done({ error: String(msg || error.message || error).slice(0, 400) })
            return
          }
          done({ buffer: Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout, 'binary') })
        },
      )
    } catch (error) {
      done({ error: error && error.message ? error.message : String(error) })
      return
    }
    child.on('error', (error) => done({ error: error && error.message ? error.message : String(error) }))
    try {
      child.stdin.end(Buffer.from(payload, 'utf8'))
    } catch (error) {
      done({ error: 'stdin: ' + (error && error.message ? error.message : String(error)) })
    }
  })
}

/**
 * 检查语音依赖是否齐：Python + onnxruntime + pypinyin + jieba + numpy。
 *
 * 为什么要单独做这一步：模型（20MB）已经随插件分发了，但合成要跑 Python。
 * 用户机器上没有这些包时，请求会 503，客户端静默跳过 —— 表现成「鱼不出声」，
 * 用户完全不知道原因。所以启动时探一次，探不到就把该装什么打到日志里，
 * 同时在 ttsState.diag 里留一份，供 /-tts 的 503 错误体带出去。
 */
function probeTtsDeps() {
  return new Promise((done) => {
    const code = [
      'import sys',
      'mods = ["onnxruntime", "pypinyin", "jieba", "numpy"]',
      'miss = []',
      'for m in mods:',
      '    try:',
      '        __import__(m)',
      '    except Exception:',
      '        miss.append(m)',
      'print(",".join(miss))',
    ].join('\n')
    try {
      execFile(
        process.platform === 'win32' ? 'python' : 'python3',
        ['-c', code],
        { encoding: 'utf8', timeout: 15000, windowsHide: true },
        (error, stdout) => {
          if (error) {
            done({ ok: false, reason: 'no-python', missing: ['python'] })
            return
          }
          const miss = String(stdout || '').trim().split(',').filter(Boolean)
          done(miss.length ? { ok: false, reason: 'no-modules', missing: miss } : { ok: true })
        },
      )
    } catch (error) {
      done({ ok: false, reason: 'no-python', missing: ['python'] })
    }
  })
}

// 【准入测量·唯一实现】重复率与孤岛率的口径只在这一个函数里，回执（wire_admit）与静态自测都读它。
//   重复＝标题级：只取第一条标签；与「世界已有标题归属」比对；泛词不计；拥有者若全在本批里就不算重复（不是自己比自己）。
//   孤岛＝该段无出链且无入链（严格口径）。入链在 extract 的输出里就有，不必等落位。
//   只算数、判不判由调用方决定 —— 这里不做阈值、不拒准入。
function 量段集(段列表, 标题归属, 入度, 泛词集) {
  const list = Array.isArray(段列表) ? 段列表 : []
  const 本批ids = new Set(list.map((e) => String(e && e.id)))
  const 标题Of = (e) => String(((e && e.tags) || [])[0] || '')
  const 重复段数 = list.filter((e) => {
    const t = 标题Of(e)
    if (!t || (泛词集 && 泛词集.has && 泛词集.has(t))) return false
    const 拥有 = 标题归属 && 标题归属.get ? 标题归属.get(t) : null
    if (!拥有 || !拥有.size) return false
    for (const id of 拥有) if (!本批ids.has(String(id))) return true
    return false
  }).length
  const 入度Of = (e) => {
    const m = 入度 && 入度.get ? 入度.get(String(e && e.id)) : 0
    return Number(m) || 0
  }
  const 孤岛段数 = list.filter((e) => {
    const 出 = ((e && e.links) || []).length
    return 出 === 0 && 入度Of(e) === 0
  }).length
  const 段数 = list.length
  const pct = (n) => (段数 ? Math.round((n / 段数) * 100) + '%' : '0%')
  return { 段数, 重复段数, 重复率: pct(重复段数), 孤岛段数, 孤岛率: pct(孤岛段数) }
}
