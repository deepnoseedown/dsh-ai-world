// M3 · 文本知识 → 世界实体（抽取器）
// 契约只认整数格（SPEC 不变量 1）和确定性串，所以这里不存任何「当前位置」：
// 每个实体的 id 由「文件相对路径 + 标题序号」算出，落点由 id 的哈希算出，
// 立方体边长由内容（标签数 + 链数）算出 —— 两者都是纯函数，于是「至少」可复现。
// 一个实体 = 一个正方体 bbox=[x,0,z,s,s,s]（s 整数 2..8），不是一张扁片。
// 同一份知识永远落在同一格 —— 空间即索引，重复跑不会漂。

import fs from 'node:fs'
import path from 'node:path'
// 年限衰减的系数只算一处（age.mjs），这里只消费它
import { ageFactor } from './age.mjs'

const SPACE = 4096            // 哈希落点的模数。空间无界（不变量 6：不设 SIZE），这只是模数
const ACTOR = 'extract'       // 常量而非 os.userInfo()：换机器换人也得同一份输出
const TYPE_BY_LEVEL = { 1: 'doc', 2: 'section' }

// ---------------------------------------------------------------- 确定性哈希
// 为什么手写 FNV-1a：只要纯算术就能跨进程/跨版本同值，不像随机盐那样要额外记账。
const fnv1a = (s, seed = 0x811c9dc5) => {
  let h = seed >>> 0
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h >>> 0
}
const hex = (n, w) => n.toString(16).padStart(w, '0')
// 两个不同种子的 32 位哈希拼成 16 位：比单 32 位少得多，跨文件撞 id 基本不会发生
const hid = (s) => hex(fnv1a(s), 8) + hex(fnv1a(s, 0x9e3779b9), 8)

const idOf = (file, idx, level) => `${TYPE_BY_LEVEL[level]}-${hid(file + '\u0000' + idx).slice(0, 12)}`

// 【稳定 id：用标题算，不用段序算】（2026-12-09 改）
//   段序一变（插一段、删一段），其后所有 id 全漂，链、验证明细、结算状态全指空。
//   实测过代价：`出厂标尺·五十条.md` 删一个标题后，5 个实体 id 集体漂移，
//   而「按当前段序反推」算不回来（世界建于更早的版本）⟹ 这类 id 只能靠标题对齐救。
//   改成标题之后：插段不动老 id；改标题 = 换实体（标题就是身份）。
//   老世界的 id 由 `_idmap.json`（文件\0标题 → 旧 id）承接，不必全量重建。
const idOfTitle = (file, title, level) => `${TYPE_BY_LEVEL[level]}-${hid(file + '\u0000' + title).slice(0, 12)}`

// 落点：全部整数；y=0 表示文档贴地（悬空规则不会误杀）
// 只出「左下角」这一格 —— 立方体的边长由内容算（见 sizeOf），不从哈希里取，
// 否则同一份知识在改了引用数之后会偷偷换尺寸、还看不出为什么。
const cornerOf = (id) => {
  const x = fnv1a(id + '|x') % SPACE
  const z = fnv1a(id + '|z') % SPACE
  return [x, z]
}

// ---------------------------------------------------------------- 占地与高度（两件不同的事）
// 【为什么拆成两个量】实测：146 个实体里 103 个同高，整片大陆看不出谁承重。
//   原因是"一个数字同时管占地和高"——占地该由**内容宽度**定（它是几件事、连出去几条），
//   高度该由**被依赖程度**定（多少条指着它）。挤成一个数，高度就被占地的下界吃掉了。
// 【占地 footprint】2..6：2 是分辨下限，6 是"再宽就盖住邻居"的上限（空间即索引）。
const footprintOf = (e) => {
  const tags = Math.max(0, (e.tags || []).length - 1)   // 第一个标签是它的名字，不算"它是几件事"
  const links = Math.min(2, (e.links || []).length)     // 出链只进两档：多写不占地
  return Math.max(2, Math.min(6, 2 + Math.min(2, tags) + links))
}
// 【高度】footprint + 入度档。入度 = 多少条指着它。
//   用 log2 压：0 → +0，1 → +2，3 → +4，7 → +6，15+ → +8；上限 24 格（塔，但不能插天）。
//   这是"承重墙会长高"的规则：被依赖的知识是底座。
const heightTermOf = (inDegree) => {
  const d = Math.max(0, Number(inDegree) || 0)
  return d > 0 ? Math.min(18, Math.round(Math.log2(d + 1) * 2)) : 0
}
// 【对外导出】wire_link 写完关系后要用同一套算式按**世界里的入度**重算高度。
//   两处各写一遍就会算出两个数 —— 这是本项目已经踩过一次的坑（折叠规则与 load 分叉）。
// 【第三参 age】年限衰减（见 age.mjs）：age=0 时结果与原式**完全相同**，
//   所以文本抽取（不知道年龄）与冻结验收走的还是老路径；只有世界里重算才传真实年龄。
//   衰减只作用于「入度项」，底面积 s 不参与 —— 否则 h < w，07 的方塔口径当场破。
export const heightFor = (footprint, inDegree, age = 0) => {
  const s = Math.max(2, Math.min(6, Math.floor(Number(footprint) || 2)))
  // 【单一实现】衰减系数只在 age.mjs 里写一次；这里 import 过来用。
  //   曾经在两边各写一遍 1/(1+a/512) —— 那正是本项目踩过的坑（折叠规则与 load 分叉）。
  const term = Math.round(heightTermOf(inDegree) * ageFactor(age))
  return Math.max(s, Math.min(24, s + term))
}

const boxOf = (id, footprint, height) => {
  const [x, z] = cornerOf(id)
  return [x, 0, z, footprint, height === undefined ? footprint : height, footprint]
}

// 材质：1–31 是「拿得到实物感」的一段，避开 0（无材质）和 32–38（玻璃/金属）
const materialOf = (id) => 1 + (fnv1a(id + '|mat') % 31)

// ---------------------------------------------------------------- 标题 → 词
const SPLIT = /[·・|｜、,，;；:：/\\()（）\[\]【】「」『』《》<>"'“”‘’`*_\s—–\-+~!！?？.。]+/u
const EDGE_PUNCT = /^[\p{P}\p{S}]+|[\p{P}\p{S}]+$/gu

const splitTags = (title) => {
  const out = []
  for (const raw of String(title).split(SPLIT)) {
    const t = raw.replace(EDGE_PUNCT, '').trim()
    if (!t) continue
    // 【垃圾碎片不许进标签】真实语料撞出来的：`## 导航（2026-12-07 整理）`
    //   被切成 ["导航","2026","12","07","整理"]；再往下还有一个 `07 · 线框…` 的文档标题
    //   贡献了 "07"。结果标签样本里全是 "07/12/2026/六/十"，AI 按名字点不出任何东西。
    //   判据（只砍明显不是名字的）：
    //     · 纯数字（2026、12、07）
    //     · 单个中文序数（一…十、百、零）
    //   单字母**不砍**：`# a·b·c` 这种分节在测试与真实语料里都出现过，砍了会丢真名字。
    //   长度 ≥2 的词一律保留 —— 宁可多留，不许把真名字砍掉。
    if (/^\d+$/u.test(t)) continue
    if (/^[一二三四五六七八九十百千零〇两]+$/u.test(t)) continue
    if (!out.includes(t)) out.push(t)
  }
  return out
}

// ---------------------------------------------------------------- 供需约定标记 → 派生字段
// 总纲 §十·补 L264/L267 的匹配判据是「供需对偶：A.demand ∩ B.supply ≠ ∅ ∧ A≠B」，
// 所以实体得先能说出「我供什么 / 我需什么」。约定放在 tags 里：`供:xxx` / `需:xxx`
// （半角、全角冒号都认）。【只读约定，不猜语义】—— 没这两个前缀就一律空数组，
// 绝不拿 tags 里的普通词去猜同义词（猜出来的互补关系不是可验判据）。
// 【派生字段，和 file 同一定位】不进 canonical()、不影响 checksum：
// world.add 只收 FIELDS 那 15 个字段，supply/demand 到不了世界状态（m1 有 15 键判据）。
// tags 本身不动 —— 布局/查询（querySummary 的标签样本）还要用它。
const MARK = /^[ \t]*([供需])[ \t]*[:：][ \t]*(.+?)[ \t]*$/u
// 【必须从标题原文取，不能从 tags 取】SPLIT 把 `:`/`：` 当分隔符，
// `供:向量` 进 tags 会变成 ['供','向量']，MARK 永远匹配不上 —— 于是 supply/demand 恒为空，
// 异质度恒为 null。之前就是这样：测试用手工构造的实体能过，真实数据一次都没触发过。
// 这里按「不含冒号」的分隔符先把标题切成段，再对每段跑 MARK。
const MARK_SPLIT = /[·・|｜、,，;；/\\()（）\[\]【】「」『』《》<>"'“”‘’`*_\s—–\-+~!！?？.。]+/u
const supplyDemandOfTitle = (title) => {
  const supply = []
  const demand = []
  for (const seg of String(title ?? '').split(MARK_SPLIT)) {
    const m = MARK.exec(seg.trim())
    if (!m) continue
    const word = m[2].trim()
    if (!word) continue
    const box = m[1] === '供' ? supply : demand
    if (!box.includes(word)) box.push(word)
  }
  return { supply, demand }
}
const cleanTitle = (s) => String(s)
  .replace(/[*`]+/g, '')          // 标题里的行内强调/代码标记不属于名字
  .replace(/\s+#+\s*$/, '')       // ATX 收尾的 ### 不是名字的一部分
  .trim()

// ---------------------------------------------------------------- 解析 md
// 只认一级/二级标题。三级以下留在上一节正文里，否则「每个小标题都成一个实体」会把知识碎掉。
// 【序数标题 → 真标题】有的文档是 ## 一 + **标题行** 格式： `## 一` + `**成本沿可见性梯度流**`：
//   标题位置只有一个序数，真名字在下一行的加粗里。
//   不处理的话，20 条公理就变成 20 个叫「一/二/三…」的实体 —— 名字没有信息，标签也没有。
  //   判据收紧到"整行只有一个序数"，避免把「一、七个要点」这种正常标题误伤。
const ORDINAL_HEAD = /^[一二三四五六七八九十百千零〇两0-9]+[.、．)）]?$/
const BOLD_LINE = /^\*\*(.+?)\*\*\s*$/
function titleFromBold(body) {
  for (const raw of body) {
    const t = raw.trim()
    if (!t) continue
    if (/^```|^~~~/.test(t)) return null          // 第一条有效行就是代码块：不猜
    const m = BOLD_LINE.exec(t)
    if (m) return cleanTitle(m[1])
    return null                                    // 第一条有效行不是加粗：不猜
  }
  return null
}

  // ---------------------------------------------------------------- 纯文本结构（.txt 长文）
// 【为什么需要】实测 6 个文件只进了 1 个：解析器只认 markdown 的 `#`，
//   而 `.txt` 那 5 个（约 156 KB）各自塌成 1 个实体 —— 里面其实有 68+36+7 条真条目。
//   "世界能接纳所有知识"这句话，在只认一种标记语言的解析器面前是不成立的。
// 【只在没有 markdown 标题时启用】`.md` 的行为一个字节都不许变（否则现有 870 条判据全得重跑）。
// 【为什么用这几条】它们全部来自真实语料，不是凭空设计：
//   `模块一：碎片怎么被挤` / `U1. 五口串联【总根·上游】` / `一、……`
const PLAIN_MODULE = /^(?:模块[一二三四五六七八九十\d]+|第[一二三四五六七八九十\d]+部分)\s*[:：]\s*(.+)$/
const PLAIN_LETTER = /^([A-Za-z]{1,3}\d+)\s*[.、]\s*(.+)$/
const PLAIN_CN = /^([一二三四五六七八九十]{1,3})\s*[、.]\s*(.+)$/
// 条目标题里常带【标签】，拆出来当 tags（而不是让整个方括号塞进名字）
const BRACKET_TAG = /【([^】]{1,20})】/g

function parsePlainText(lines) {
  // 先决定用哪一档：字母编号（U1./A2.）优先，否则中文序条目。都不够 3 条就当没有结构。
  const letterHits = lines.filter((l) => PLAIN_LETTER.test(l.trim())).length
  const cnHits = lines.filter((l) => PLAIN_CN.test(l.trim())).length
  const useLetter = letterHits >= 3
  const useCn = !useLetter && cnHits >= 3
  if (!useLetter && !useCn) return null
  const re = useLetter ? PLAIN_LETTER : PLAIN_CN

  const sections = []
  let cur = null
  for (const raw of lines) {
    const t = raw.trim()
    const m = re.exec(t)
    if (m) {
      const name = m[2].replace(BRACKET_TAG, '').trim()
      if (name) {
        cur = { level: 2, title: cleanTitle(name), body: [], ordinal: m[1] }
        sections.push(cur)
        continue
      }
    }
    if (cur) cur.body.push(raw)
  }
  return sections.length >= 3 ? sections : null
}

function parseDoc(text, file) {
  const lines = String(text ?? '').split(/\r\n|\r|\n/)
  const sections = []
  let fence = false
  let cur = null
  for (const raw of lines) {
    if (/^\s{0,3}(?:```|~~~)/.test(raw)) fence = !fence
    if (!fence) {
      const m = /^\s{0,3}(#{1,2})[ \t]+(.*)$/.exec(raw)
      if (m) {
        const title = cleanTitle(m[2])
        if (title) {
          cur = { level: m[1].length, title, body: [] }
          sections.push(cur)
          continue
        }
      }
    }
    if (cur) cur.body.push(raw)
  }
  // 序数标题的第二遍：拿正文开头的加粗行当标题，序数降级成标签（还要能按它排序/检索）
  for (const s of sections) {
    if (!ORDINAL_HEAD.test(s.title)) continue
    const real = titleFromBold(s.body)
    if (!real) continue
    s.ordinal = s.title
    s.title = real
  }
  // 【第二档：纯文本结构，只对 .txt 生效】
  //   为什么限定扩展名：`.md` 的行为一个字节都不许变（870 条判据全在跑 md 路径）。
  //   而 .txt 长文用的是另一套结构（模块 / U1. / 一、），即使文件里有一两个 `#` 标题，
  //   那也只是总标题或附录标题 —— 真正的条目在下面。实测：
  //   实测：某份 2MB 长文只有 1 个 `## 附录…`，却有 36 条 `一、…` —— 只认 `#` 会抽空。
  const isTxt = /\.txt$/i.test(String(file || ''))
  const plain = isTxt ? parsePlainText(lines) : null
  if (plain) {
    // 纯文本结构优先：文档实体 := 第一条非空行（绝大多数 .txt 的第一行就是总标题）
    const firstLine = lines.map((l) => l.trim()).find(Boolean) || path.posix.basename(file)
    const head = cleanTitle(firstLine.replace(/^#+\s*/, ''))
    sections.length = 0
    sections.push({ level: 1, title: head, body: [], plainDoc: true })
    for (const s of plain) sections.push(s)
  } else if (sections.length === 0) {
    // 兜底（不是跳过）：一篇没有任何可识别结构的文档仍然占一格，
    // id 走「路径 + 序号 0」，标题用文件名。跳过会让「指向整篇」的引用全部悬空。
    sections.push({ level: 1, title: path.posix.basename(file).replace(/\.md$/i, ''), body: lines, fallback: true })
  }
  return { file, base: path.posix.basename(file).replace(/\.md$/i, ''), sections }
}

// ---------------------------------------------------------------- 引用 → 链
// 两条来源：[[xxx]] 与正文里出现的 xxx.md。共同约定：解析不到就不生成（悬空交给检查器）
const refNames = (text) => {
  const out = []
  for (const m of text.matchAll(/\[\[([^[\]\n]{1,120})\]\]/g)) out.push(m[1].trim())
  for (const m of text.matchAll(/([^\s，。、；：！？（）()\[\]【】「」『』《》`"'|>]+?)\.md\b/gi)) out.push(m[1].trim())
  return out
}

const normKey = (s) => String(s)
  .replace(/[*`]/g, '')
  .replace(/\.md$/i, '')
  .trim()
  .replace(/\s+/g, ' ')
  .toLowerCase()

function buildIndex(docs, entsByFile) {
  const title = new Map()        // 归一化标题 → id（跨文件先到先得，docs 已按相对路径排序）
  const base = new Map()         // 文件名（去 .md）→ 该文首个实体 id
  const full = new Map()         // 相对路径 → 该文首个实体 id
  const own = new Map()          // 文件 → Map(标题 → id)，同文件内优先，避免跨文件同名串味
  for (const d of docs) {
    const es = entsByFile.get(d.file)
    const mine = new Map()
    d.sections.forEach((s, i) => mine.set(normKey(s.title), es[i].id))
    own.set(d.file, mine)
    if (!base.has(normKey(d.base))) base.set(normKey(d.base), es[0].id)
    full.set(d.file, es[0].id)
    d.sections.forEach((s, i) => {
      const k = normKey(s.title)
      if (!title.has(k)) title.set(k, es[i].id)
    })
  }
  return { title, base, full, own }
}

function resolveOne(index, ownFile, raw) {
  const noMd = String(raw).replace(/\.md$/i, '').trim()
  const cands = [noMd, noMd.split('/').pop()]
  for (const c of cands) {
    const k = normKey(c)
    const mine = index.own.get(ownFile)
    const hit = (mine && mine.get(k)) || index.title.get(k) || index.base.get(k) || index.full.get(c)
    if (hit) return hit
  }
  return null
}

function resolveRefs(text, ownId, index, ownFile) {
  const out = []
  const seen = new Set()
  for (const raw of refNames(text)) {
    const to = resolveOne(index, ownFile, raw)
    if (!to) continue                 // 悬空：抽取器不补、不猜
    if (to === ownId) continue        // 自引用不产生链（自己指向自己不是关系）
    if (seen.has(to)) continue
    seen.add(to)
    out.push({ to, kind: 'ref' })
  }
  return out
}

// ---------------------------------------------------------------- 组装
const bareEntity = (file, idx, s, ctx2, 文件题) => {
  // id 优先走 _idmap（老世界的旧 id），否则按标题算（稳定，与段序无关）。
  // 同一文件里重名标题：第二起加 `#n` 后缀，仍然与段序无关。
  const base = file + '\u0000' + String(s.title ?? '')
  let id = ctx2.map[base]
  if (!id) {
    id = idOfTitle(file, String(s.title ?? ''), s.level)
    let n = 1
    while (ctx2.used.has(id)) { n += 1; id = idOfTitle(file, String(s.title ?? '') + '#' + n, s.level) }
  }
  ctx2.used.add(id)
  const tags = splitTags(s.title)
  // 【正文也要进世界】2026-12-11 用户点破的结构缺口：种子进来只是"名字+位置"，`髓/链/钥/界` 全留在 md 里，
  //   所以 wire_ask 只能回"谁提过这事"，回不出内容——而没人会去翻那个文件。
  //   做法：把这一段的第一行「髓」也当标签存进世界（无髓则取第一行实质内容），清洗掉半角逗号/竖线（bad_tag 禁）。
  //   代价：标签变长、盒子变大；换来的是"世界自己念得出这一条说的是什么"。
  {
    const 行 = (Array.isArray(s.body) ? s.body : []).map((x) => String(x).trim())
      .find((l) => /^髓[：:]\s*\S/.test(l))
  if (行) {
      const 净 = 行.replace(/^髓[：:]\s*/, '').replace(/[，,｜|]/g, '·').trim().slice(0, 60)
      if (净 && !tags.includes(净)) tags.push(净)
    }
  }
  // 【把文件身份并进标签】用 splitTags 拆（它已经处理了标点切分与垃圾碎片过滤），
  //   这样 `# 攻略·世界怎么摆` 会让它下面每一节都带上 「攻略」「世界怎么摆」两个标签，
  //   wire_find {tag:"攻略"} 才能一次捞全、坞才能自动收齐。
  if (文件题) {
    const 自身 = String(s.title || '').trim()
    for (const t of splitTags(文件题)) {
      const v = String(t || '').trim()
      if (!v || v === 自身 || tags.includes(v)) continue
      tags.push(v)
    }
  }
  // 从**标题原文**读，不从 tags 读：tags 已经把冒号切掉了（见 MARK_SPLIT 处注释）
  const 供需 = supplyDemandOfTitle(s.title)
  // 【2026-12-13 第6任·source 出处】实体自己带文件身份：`出自:<文件名>`。
  //   来由（意见箱一条）：source 只答得出"这一段在哪个文件的第几段"，答不出"出自哪份文件、哪一版进来"；
  //   准入门那本账在 _准入清单.json，世界侧读不到。加这一条标签，读实体就能自报出处。
  //   只加不删：旧实体在下次 ingest/place 带上；不参与高度，只参与检索。
  {
    const 出处 = String(file || '').trim()
    if (出处 && !tags.includes('出自:' + 出处)) tags.push('出自:' + 出处)
  }
  return {
    id,
    type: TYPE_BY_LEVEL[s.level],
    version: 1,
    vertices: [], edges: [], faces: [],
    // bbox 故意不在这里写：边长要看 links 数，而 links 是第二遍才回填的。
    // 全模块只有 buildEntities 末尾那一处写 bbox（一个量一个写入口）。
    tags,
    // 派生字段：真标题。tags 是按标点切碎的展示层，名字不能从 tags 反推。
    title: String(s.title ?? ''),
    material: materialOf(id),
    anchored: true,        // 文档天然「落在」空间里，不是悬空构件
    damaged: false,
    links: [],             // 第二遍回填：先有全量 id 表，才谈得上指向
    updated_at: 0,
    actor: ACTOR,
    // 【派生字段，不属于 A 契约的 15 字段】
    // 来源文件（相对路径）。它不进 canonical()，所以不影响 checksum ——
    // 它是给布局/分区/追溯用的索引，不是世界状态。
    // 没有它，按目录分街区这件事根本无从谈起（全部会落到同一个 "root"）。
    file,
    // 【派生字段，同上】从 tags 的 `供:` / `需:` 约定标记读出；没有标记就是 []。
    // 不进 canonical()，不进 checksum；m11 判「解析」和「异质度」都用这两个字段。
    supply: 供需.supply,
    demand: 供需.demand,
  }
}

function buildEntities(docs, map = {}) {
  const fileOf = new Map()
  const naked = []
  const ctx2 = { map, used: new Set() }
  for (const d of docs) {
    // 【文件级身份要落到每个小节】2026-12-11：今晚两次撞上同一个病 ——
    //   `# 攻略·世界怎么摆` 只是文件标题，它下面的小节标签只有「七十格」「三条固定带」，
    //   于是 wire_find {tag:"攻略"} 捞不到它们、坞也就收不齐。文件身份必须是每节都能被检索到的标签。
    const 文件题 = (() => {
      const h = (d.sections || []).find((x) => Number(x.level) === 1 && x.title)
      if (h) return String(h.title).trim()
      return String(d.file || '').split('/').pop().replace(/\.md$/i, '')
    })()
    const es = []
    d.sections.forEach((s, i) => {
      const e = bareEntity(d.file, i, s, ctx2, 文件题)
      es.push(e)
      naked.push({ e, body: s.body.join('\n'), file: d.file })
    })
    fileOf.set(d.file, es)
  }
  const index = buildIndex(docs, fileOf)
  for (const n of naked) n.e.links = resolveRefs(n.body, n.e.id, index, n.file)
  // 【入度】谁被指得多，谁就高。必须先数完所有 links 才知道，所以放在这里。
  const inDegree = new Map()
  for (const n of naked) {
    for (const l of (n.e.links || [])) {
      const to = String(l && l.to !== undefined ? l.to : l)
      inDegree.set(to, (inDegree.get(to) || 0) + 1)
    }
  }
  // 尺寸依赖 links 与入度，所以必须排在两者定型之后 —— 这是 bbox 的唯一写入口。
  for (const n of naked) {
    const fp = footprintOf(n.e)
    n.e.bbox = boxOf(n.e.id, fp, heightFor(fp, inDegree.get(String(n.e.id)) || 0))
  }
  // 顺序 = 文件相对路径 × 标题序号，与 readdir 顺序无关
  return naked.map((n) => n.e)
}

const normFile = (f) => {
  const rel = String(f ?? 'text.md').replace(/\\/g, '/').replace(/^\.\//, '')
  const n = path.posix.normalize(rel)
  return n && n !== '.' ? n : 'text.md'
}

// ---------------------------------------------------------------- 对外
// 单篇模式：只能解析出「本文内部」的引用。跨文件名引用需要目录上下文（见 extractFromDir）。
export function extractFromText(text, opts = {}) {
  return buildEntities([parseDoc(text, normFile(opts.file))], opts.idMap || {})
}

export function extractFromDir(dir) {
  const root = path.resolve(dir)
  // 老世界的 id 承接表（可选）。没有它 = 全新世界，全部按标题现算。
  let idMap = {}
  try {
    const m = JSON.parse(fs.readFileSync(path.join(root, '_idmap.json'), 'utf8'))
    if (m && typeof m === 'object') idMap = m
  } catch (error) { /* 没有就现算 */ }
  const docs = listMarkdown(root).map((rel) => {
    const abs = path.join(root, ...rel.split('/'))
    return parseDoc(fs.readFileSync(abs, 'utf8'), rel)
  })
  return buildEntities(docs, idMap)
}

// 相对路径统一成 '/'：Windows 的 '\' 若进了 id 源，同内容在不同平台会算出不同 id
function listMarkdown(root) {
  const out = []
  const walk = (abs, rel) => {
    const items = fs.readdirSync(abs, { withFileTypes: true })
      .sort((p, q) => (p.name < q.name ? -1 : p.name > q.name ? 1 : 0))
    for (const it of items) {
      if (it.name.startsWith('.')) continue
      const childAbs = path.join(abs, it.name)
      const childRel = rel ? rel + '/' + it.name : it.name
      if (it.isDirectory()) {
        if (it.name !== 'node_modules') walk(childAbs, childRel)
      // 【.txt 也收】实测 6 个文件里 5 个是 .txt，只扫 .md 等于把 156 KB 知识挡在门外。
      //   这里放宽到 .md/.txt，其它扩展名一概不读（不猜、不试探）。
      } else if (/\.(md|txt)$/i.test(it.name)) {
        out.push(childRel)
      }
    }
  }
  walk(root, '')
  return out.sort()
}
