export const needs = ['moduleUrl','defaultDir','worldFor','readAxisVocab','readAxisCoords','appendComplaint']

import { readFileSync, writeFileSync, readdirSync, statSync, renameSync, existsSync, unlinkSync } from 'node:fs'
import { 短号 as 意见短号 } from './box.mjs'
import { createFeature as createVerdictFeature } from './verdict.mjs'
import { candidateRootFor, WORLD_DIR_NAME } from '../wire/runtime-paths.mjs'

// 【E866654 问世界采纳回写】只改壳网缓存（可重建），不动世界日志：
//   采纳:[短卡 id] → 实体 id 经 fnv1a32(UTF-8)&0x7fffffff（同 derive.mjs）映到壳网节点数字 id；shell:<数字id> 直接认；
//   外源 file:/data: 卡没有壳网节点，跳过；命中节点 c3 hit+1、c4 like+1、c7 strength+0.05（封顶 1.00），tmp→rename 原子写。
const 壳网缓存路径 = () => String(process.env.QIYUAN_SHELL_DB || 'D:/bianyiqi/shell_net.db')
const 壳网数字id = (s) => {
  let h = 0x811c9dc5
  for (const b of Buffer.from(String(s || ''), 'utf8')) { h ^= b; h = Math.imul(h, 0x01000193) >>> 0 }
  const n = h & 0x7fffffff
  return n === 0 ? 1 : n
}
// 【消费账自动记 · 2026-12-20 工位7_lead15】采纳回写成功的每一卡，给消费账追加一行。
// 位置：<世界>\_tmp\消费账.jsonl（append-only；只记用，不记库存）；写失败不挡主流程。
const 记消费账 = (dir, 采纳回写) => {
  try {
    if (!dir || !采纳回写 || !Array.isArray(采纳回写.项) || !采纳回写.项.length) return
    const 账 = join(dir, '_tmp', '消费账.jsonl')
    const ts = new Date().toISOString()
    const 行 = 采纳回写.项.map((x) => JSON.stringify({ ts, kind: 'adopt', by: 'wire_ask', card: String(x.卡 || ''), shell_id: String(x.id || ''), hit: x.hit, like: x.like, strength: x.strength, source: 'wire_ask.采纳回写' })).join('\n') + '\n'
    writeFileSync(账, 行, { encoding: 'utf8', flag: 'a' })
  } catch (error) { /* 账写不了不挡采纳回写 */ }
}

// 【问→验联动 · 2026-12-20 工位7_lead15】把 top1 的深验结果落回短卡：验世界 里带 合议/探针/回执/缺几项，下游可反馈。
const 带深验 = (卡, 深) => {
  if (!Array.isArray(卡) || !卡.length || !深 || 深.ok === false) return 卡
  const 首 = 卡[0] || {}
  const 深缺 = Array.isArray(深.gaps) ? 深.gaps : []
  const 深针 = Array.isArray(深.probes) ? 深.probes : []
  const 新验 = {
    ...(首.验世界 && typeof 首.验世界 === 'object' ? 首.验世界 : {}),
    ...(深.verdict ? { verdict: 深.verdict } : {}),
    ...(深缺.length ? { 缺几项: 深缺.length } : {}),
    ...(深.council && 深.council.ok && 深.council.输出 ? { 合议: 深.council.输出.裁决 || null } : {}),
    ...(深针[0] ? { 探针: String(深针[0].命令 || 深针[0].问题 || '').slice(0, 120) } : {}),
    ...(深.receipt ? { 回执: 深.receipt } : {}),
    深度: 'sf_verify_world',
  }
  return [{ ...首, 验世界: 新验 }, ...卡.slice(1)]
}

const 回写采纳壳网 = (ids) => {
  const 目标 = new Map()
  for (const raw of (Array.isArray(ids) ? ids : [])) {
    const s = String(raw == null ? '' : raw).trim()
    if (!s) continue
    if (s.startsWith('shell:')) {
      const n = s.slice(6).trim()
      if (/^\d+$/.test(n)) 目标.set(n, s)
      continue
    }
    if (s.startsWith('file:') || s.startsWith('data:')) continue
    目标.set(String(壳网数字id(s)), s)
  }
  if (!目标.size) return { 更新: 0, 说明: '没有可回写的实体/shell id（外源/数据卡不回写）' }
  const 路 = 壳网缓存路径()
  let 文 = ''
  try { 文 = readFileSync(路, 'utf8') } catch (error) { return { 更新: 0, 错: '壳网缓存读不到：' + 路 } }
  const eol = 文.includes('\r\n') ? '\r\n' : '\n'
  const 有尾 = /\r?\n$/.test(文)
  const 行们 = 文.split(/\r?\n/)
  if (行们.length && 行们[行们.length - 1] === '') 行们.pop()
  const 项 = []
  const 中 = new Set()
  for (let i = 0; i < 行们.length; i += 1) {
    const line = 行们[i]
    if (!line || line.trim() === 'v3') continue
    const c = line.split('|')
    if (c.length < 15) continue
    const id = String(c[0] || '').trim()
    if (!目标.has(id)) continue
    const oldHit = Number(c[3] || 0)
    const oldLike = Number(c[4] || 0)
    const oldSt = Number(c[7] || 0)
    const hit = (Number.isFinite(oldHit) ? Math.max(0, oldHit) : 0) + 1
    const like = (Number.isFinite(oldLike) ? Math.max(0, oldLike) : 0) + 1
    const st = Math.min(1.0, (Number.isFinite(oldSt) ? Math.max(0, oldSt) : 0) + 0.05)
    c[3] = String(hit)
    c[4] = String(like)
    c[7] = st.toFixed(2)
    行们[i] = c.join('|')
    中.add(id)
    项.push({ id, 卡: 目标.get(id), hit, like, strength: Number(st.toFixed(2)) })
  }
  if (!项.length) return { 更新: 0, 未找到: [...目标.keys()] }
  const tmp = 路 + '.dsh-ask-' + process.pid + '-' + Date.now() + '.tmp'
  try {
    writeFileSync(tmp, 行们.join(eol) + (有尾 ? eol : ''), 'utf8')
    renameSync(tmp, 路)
  } catch (error) {
    try { if (existsSync(tmp)) unlinkSync(tmp) } catch (e2) { void e2 }
    return { 更新: 0, 错: '壳网缓存回写失败：' + ((error && error.message) || String(error)) }
  }
  return { 更新: 项.length, 项, ...(目标.size > 中.size ? { 未找到: [...目标.keys()].filter((x) => !中.has(x)) } : {}) }
}

// 【BOM 必须剥】写这些数据文件的常常不是我们：PowerShell 的 Set-Content -Encoding UTF8、
//   某些编辑器，都会在开头塞 U+FEFF。Node 读 utf8 **不会**替你去掉它，于是 JSON.parse 直接抛，
//   而抛出来的错被上层当成"文件坏了" —— 世界因此丧失自愈能力（2026-12-10 实测：
//   `_主题待补.json` 带 BOM ⟹ wire_ask 永远记不下"没撞上的词"，词表永远学不会新词）。
//   同一个病当天在 safety.mjs 的免疫基线也犯过一次。凡是本插件读自己写的数据文件，都该走这里。
function readJsonSafe(file) {
  const t = readFileSync(file, 'utf8')
  return JSON.parse(t.charCodeAt(0) === 0xFEFF ? t.slice(1) : t)
}

// 【世界必须能念正文】2026-12-11 用户的话："傻瓜才会去把文档存到世界之外，做成 markdown ——
//   谁会去读啊？谁会知道有这么一个东西呀？"  这是架构上的洞，不是文风问题：
//   **实体只存标题与坐标，正文全在 md 里**，所以 wire_ask 只能回名字，回不出内容。
//   补法：打中一条实体时，反查它的源 md，把它那一段的「髓」念出来（没有髓就取第一句）。
//   带 30 秒缓存：同一目录不会每次全盘重读（626 KB 级别的读盘不能摊在每次提问上）。
const _一句缓存 = new Map()
function 一句表(dir) {
  const now = Date.now()
  const hit = _一句缓存.get(dir)
  if (hit && now - hit.at < 30000) return hit.by
  const by = new Map()
  // 【同名标题必须认输】实测 2026-12-11：`## 边界` 在 3 份 md 里都有，Map 后写覆盖前写，
  //   于是三条不同的边界段返回同一段正文（都显示成《省token》那条）。宁可空着，也不说谎。
  const 重 = new Set()
  try {
    for (const f of readdirSync(dir)) {
      if (!/\.(md|txt)$/i.test(f)) continue
      let t = ''
      try { t = readFileSync(join(dir, f), 'utf8') } catch (error) { continue }
      t = t.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
      for (const m of t.matchAll(/^##\s+(.+)$\n([\s\S]*?)(?=^##\s+|(?![\s\S]))/gm)) {
        const 题 = m[1].trim()
        if (!题) continue
        const 体 = m[2]
        const 髓 = (体.match(/^髓[：:]\s*(.+)$/m) || [])[1]
        const 首 = (体.match(/^[^\s#>|].{6,}$/m) || [])[0]
        const 值 = String(髓 || 首 || '').trim().slice(0, 90)
        if (by.has(题) && by.get(题) !== 值) 重.add(题)
        by.set(题, 值)
      }
    }
  } catch (error) { /* 读不到就不给，不挡检索 */ }
  const 结果 = { by, 重 }
  _一句缓存.set(dir, { at: now, by: 结果 })
  return 结果
}
import { homedir } from 'node:os'
import { join, dirname, basename } from 'node:path'

// 洞察类子功能：拓扑 + 一句话检索。描述很长，常驻最费 token。
// 代码由脚本从 index.js 备份抽取；mods.axes 原样保留（局部变量也叫 axes，不能改名）。
// ── C 路：正文全文召回（2026-12-17 插件底加；只读，不改任何源文件）──────────────
//   源清单：知识大陆/*.md|*.txt、公理库/*.txt、七元语/00-本典、认知程序 README、认知库 README、
//           知识大陆-候选区/壳网体系理解传承sssssss.txt（用户 2026-12-17 裁定追加）。
//   文件只读一次并按 mtimeMs+size 缓存；mtime 不变就不再读盘。
//   外源（公理库/七元语/README/候选区）卡一律标「外源 / 未经准入」，只算可核对线索、不是世界正本。
const _C源缓存 = new Map()
const _C标题段头 = /^(?:#{1,6}\s|[一二三四五六七八九十百]+、|第[一二三四五六七八九十百零〇\d]+[章节部分]|\d+[.、]\s)/
const _C纯中文序号 = /^[一二三四五六七八九十百]+、/
function _C摘(s) {
  const t = String(s).replace(/\s+/g, ' ').trim()
  return t.length > 80 ? t.slice(0, 79) + '…' : t
}
// 抽词器唯一实现：连续子串逐长枚举、丢虚词、去重保序（B 路与旧文本层共用；两边虚词集合保持原成员）
const 虚词表 = new Set(['什么', '怎么', '怎样', '哪里', '哪些', '哪个', '这个', '那个', '我们', '你们', '他们', '一个', '可以', '必须', '应该', '第一', '最近', '来过', '这里', '那里', '如何', '为何', '这是', '是什', '么地', '地方', '有什', '能干', '干什', '么用', '怎么用', '是不', '不是'])
const B额外虚词 = new Set(['为什么', '是什么', '有没有', '一下', '关于', '以及', '或者', '就是'])
const 问句虚词 = new Set([...虚词表, ...B额外虚词])
function 抽片段(文本, 最长, 排除 = 虚词表) {
  const s = String(文本 || ''), out = new Set()
  for (let n = 2; n <= Math.min(最长, s.length); n += 1) for (let i = 0; i + n <= s.length; i += 1) { const w = s.slice(i, i + n); if (!排除.has(w)) out.add(w) }
  return [...out]
}
const 可搜标签 = (tags) => (tags || []).map(String).filter((t) => !/^(?:意·|领[-－]|完[-－]|报[·:：]|帖[·:：]|日E\d|链·)/.test(t))
const 扫词 = (文本, 词表) => { const s = String(文本 || ''); return (词表 || []).filter((w) => s.includes(w)) }
function _C读源(path) {
  let st = null
  try { st = statSync(path) } catch (error) { return null }
  if (!st.isFile()) return null
  const hit = _C源缓存.get(path)
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit
  let text = ''
  try { text = readFileSync(path, 'utf8') } catch (error) { return null }
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1)
  const lines = text.split(/\r?\n/)
  const heads = new Array(lines.length)
  const secs = new Array(lines.length)
  let head = ''
  let sec = 0
  let firstLine = ''
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (!firstLine && line.trim()) firstLine = line
    if (_C标题段头.test(line)) sec += 1
    const m = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line)
    if (m) head = m[1]
    heads[i] = head
    secs[i] = sec
  }
  const rec = { mtimeMs: st.mtimeMs, size: st.size, lines, heads, secs, firstLine }
  _C源缓存.set(path, rec)
  return rec
}
function _C列源(dir) {
  const out = []
  const 父 = dirname(dir)
  const 加目录 = (d, label, re, kind) => {
    try {
      for (const f of readdirSync(d)) if (re.test(f)) out.push({ label, kind, path: join(d, f), base: f })
    } catch (error) { /* 目录不在就跳过这一组 */ }
  }
  加目录(dir, WORLD_DIR_NAME, /\.(md|txt)$/i, 'kn')
  加目录(join(父, '公理库'), '公理库', /\.txt$/i, 'ext')
  out.push({ label: '七元语', kind: 'ext', path: join(父, '七元语', '00-本典（绝不能删）.txt'), base: '00-本典（绝不能删）.txt' })
  out.push({ label: '认知程序', kind: 'ext', path: 'D:\\bianyiqi\\认知库\\认知程序_可运行程序与外部判据用例\\README.md', base: 'README.md' })
  out.push({ label: '认知库', kind: 'ext', path: 'D:\\bianyiqi\\认知库\\README.md', base: 'README.md' })
  out.push({ label: '知识大陆-候选区', kind: 'ext', path: join(candidateRootFor(dir), '壳网体系理解传承sssssss.txt'), base: '壳网体系理解传承sssssss.txt' })
  return out
}
// D 路：壳网 recall（只读 shell_net.db；精确子串优先，无命中才 UTF-8 二元组 Dice≥0.25 近似，最多 3 条；过滤运行痕迹）
const _D缓存 = new Map()
function D壳网召回(问, 词表, max = 3) {
  const dbPath = process.env.QIYUAN_SHELL_DB || 'D:/bianyiqi/shell_net.db'
  let st = null
  try { st = statSync(dbPath) } catch (error) { return [] }
  let rec = _D缓存.get(dbPath)
  if (!rec || rec.mtimeMs !== st.mtimeMs || rec.size !== st.size) {
    let text = ''
    try { text = readFileSync(dbPath, 'utf8') } catch (error) { return [] }
    const rows = []
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim() || line.trim() === 'v3') continue
      const c = line.split('|')
      if (c.length < 15) continue
      const type = String(c[1] || '').trim()
      const content = String(c[9] || '').replace(/\u001F/g, '|')
      if (type === '5' || type === '6') continue
      if (!content.startsWith('@')) continue
      if (/^(?:\[20\d\d-|.*(?:P=|S=|auto))/.test(content)) continue
      const parts = content.split(' ▸ ')
      const title = parts.length >= 4 ? parts[3] : parts[0]
      const 验 = parts.length >= 2 && String(parts[1]).startsWith('验级=') ? String(parts[1]).slice(3) : '未验'
      rows.push({ id: String(c[0] || '').trim(), content, title, 验 })
    }
    rec = { mtimeMs: st.mtimeMs, size: st.size, rows }
    _D缓存.set(dbPath, rec)
  }
  const qHan = (String(问).match(/[\u4e00-\u9fff]+/g) || []).join('')
  const qSet = new Set()
  for (let i = 0; i + 1 < qHan.length; i += 1) qSet.add(qHan.slice(i, i + 2))
  const out = []
  for (const row of rec.rows) {
    const 命中 = 扫词(row.content, 词表)
    if (!命中.length) continue
    const score = 命中.reduce((s, w) => s + (w.length - 1) * (w.length >= 3 ? 2 : 1), 0)
    out.push({ row, score, 命中, kind: 'exact' })
  }
  if (!out.length && qSet.size) {
    for (const row of rec.rows) {
      const cHan = (row.content.match(/[\u4e00-\u9fff]+/g) || []).join('')
      if (cHan.length < 2) continue
      const cSet = new Set()
      for (let i = 0; i + 1 < cHan.length; i += 1) cSet.add(cHan.slice(i, i + 2))
      let inter = 0
      for (const b of qSet) if (cSet.has(b)) inter += 1
      const dice = (2 * inter) / (qSet.size + cSet.size)
      if (dice >= 0.25) out.push({ row, score: dice * 10, 命中: [], kind: '近似', dice })
    }
  }
  out.sort((a, b) => b.score - a.score || (a.row.id < b.row.id ? -1 : 1))
  return out.slice(0, max).map(({ row, score, 命中, kind, dice }) => ({
    id: 'shell:' + row.id,
    标签: [row.title || row.content.slice(0, 30), '壳网记忆'],
    命中词: 命中.slice(0, 4),
    得分: Math.round(score * 1000) / 1000,
    A得分: 0, B得分: 0, C得分: 0, 路: 'D',
    why: kind === '近似' ? 'D壳网近似命中 Dice=' + Number(dice).toFixed(2) + '（阈值0.25）' : 'D壳网字面命中' + 命中.length + '词（' + 命中.slice(0, 3).join('/') + '）',
    占比: 0, 入度: 0, 格声明: null,
    一句: row.title || row.content.slice(0, 80),
    验级: row.验 || '未验',
    壳网: true,
  }))
}
function C全文扫描(dir, terms, entities, 正文加权 = false) {
  const 文件 = []
  for (const sp of _C列源(dir)) {
    const rec = _C读源(sp.path)
    if (rec) 文件.push({ ...sp, ...rec })
  }
  if (!文件.length || !terms.length) return { 强化: new Map(), 文件: [] }
  const chunks = []
  for (const f of 文件) {
    for (let i = 0; i < f.lines.length; i += 1) {
      const line = f.lines[i]
      if (!line.trim() || !/[\u4e00-\u9fff]/.test(line)) continue
      chunks.push({
        kind: 'line', f, i: i + 1, text: line, head: f.heads[i] || '', display: line,
        isHead: _C标题段头.test(line), isMdHead: /^#{1,6}\s/.test(line),
        isPlainSection: _C纯中文序号.test(line), sec: f.secs[i], matches: [],
      })
    }
    const baseNoExt = f.base.replace(/\.[^.]+$/, '')
    if (/[\u4e00-\u9fff]/.test(f.base)) {
      chunks.push({ kind: 'name', f, i: 1, text: baseNoExt, head: baseNoExt, display: f.base, isHead: true, isMdHead: false, isPlainSection: false, sec: -1, matches: [] })
    }
  }
  const df = new Map()
  for (const term of terms) {
    let c = 0
    for (const ch of chunks) if (ch.text.includes(term)) { c += 1; ch.matches.push(term) }
    if (c) df.set(term, c)
  }
  const L = chunks.length
  const wOf = (t) => (t.length - 1) * Math.log((L + 1) / (1 + (df.get(t) || 0)))
  const 给标题加成 = (ch) => ch.isHead && (ch.matches.some((t) => t.length >= 3) || ch.isPlainSection === true)
  // 标题/文件名 → 世界实体映射：只认「唯一实体拥有的标签」且标题里有 ≥3 字命中词落在该标签里
  const tagEnts = new Map()
  for (const e of entities) {
    for (const t of (e.tags || [])) {
      const s = String(t)
      if (s.length < 3 || s.length > 30) continue
      let a = tagEnts.get(s)
      if (!a) { a = []; tagEnts.set(s, a) }
      a.push(String(e.id))
    }
  }
  const 强化 = new Map()
  const groups = new Map()
  const knCands = []
  const 名匹配 = new Map()
  for (const f of 文件) 名匹配.set(f.path, terms.filter((t) => f.base.replace(/\.[^.]+$/, '').includes(t)))
  const 是攻略文件 = (f) => /^攻略/.test(String((f && f.base) || ''))
  for (const ch of chunks) {
    if (!ch.matches.length) continue
    if (ch.f.kind === 'kn') {
      // E059351 攻略正文加权：攻略·*.md 的 section 正文行也参与 C 路命中（原来 kn 只认文件名/标题行），
      //   正文行按 0.8 权重、每实体只取最强一行（正文加），并复用标题到唯一实体的 tagEnts 映射；无映射的正文行不另生文件卡。
      const 攻略文 = 是攻略文件(ch.f)
      const 正文行 = 正文加权 && 攻略文 && ch.kind === 'line' && !ch.isMdHead && !ch.isPlainSection
      if (!(ch.kind === 'name' || ch.isMdHead || 正文行)) continue
      let s = 0
      for (const t of ch.matches) s += wOf(t)
      if (给标题加成(ch)) s *= 2
      if (正文行) s *= 0.8
      if (s <= 0) continue
      let ids = null
      const probe = ch.kind === 'name' ? ch.text : (ch.head || '')
      if (probe) {
        let best = 0
        let bestId = null
        for (const [tag, es] of tagEnts) {
          if (es.length !== 1 || tag.length < 3) continue
          if (!probe.includes(tag)) continue
          if (!正文行 && !ch.matches.some((t) => t.length >= 3 && tag.includes(t))) continue
          if (tag.length > best) { best = tag.length; bestId = es[0] }
        }
        if (bestId) ids = [bestId]
      }
      if (ids) {
        for (const id of ids) {
          const cur = 强化.get(id) || { score: 0, 词: new Set(), why: [] }
          if (正文行) {
            const 已有 = Number(cur.正文加) || 0
            if (s > 已有) { cur.score += s - 已有; cur.正文加 = s }
          } else cur.score += s
          for (const t of ch.matches) cur.词.add(t)
          cur.why.push(ch.f.base + ':' + ch.i + '(' + ch.matches.slice(0, 3).join('/') + ')')
          强化.set(id, cur)
        }
      } else if (!正文行) {
        knCands.push({ id: 'file:' + ch.f.base + ':' + ch.i, rel: ch.f.base, base: ch.f.base, line: ch.i, excerpt: _C摘(ch.display), score: s * 0.15, matches: ch.matches.slice().sort((a, b) => b.length - a.length), kind: ch.kind === 'name' ? '文件名' : '行', path: ch.f.path })
      }
    } else {
      const isName = ch.kind === 'name'
      const key = ch.f.path + '#' + (isName ? 'name' : ch.sec)
      let g = groups.get(key)
      if (!g) {
        g = { f: ch.f, isName, terms: new Set(名匹配.get(ch.f.path) || []), bestScore: -1, bestCh: null, hasHeadMatch: false }
        groups.set(key, g)
      }
      for (const t of ch.matches) g.terms.add(t)
      if (给标题加成(ch)) g.hasHeadMatch = true
      let s = 0
      for (const t of ch.matches) s += wOf(t)
      if (给标题加成(ch)) s *= 2
      if (s > g.bestScore) { g.bestScore = s; g.bestCh = ch }
    }
  }
  const extCands = []
  for (const g of groups.values()) {
    let s = 0
    for (const t of g.terms) s += wOf(t)
    if (g.hasHeadMatch) s *= 2
    if (s <= 0) continue
    const f = g.f
    const isName = g.isName
    const rel = f.label + '/' + f.base
    let line
    let excerpt
    if (isName) { line = 1; excerpt = _C摘(f.firstLine || f.base) } else { line = g.bestCh.i; excerpt = _C摘(g.bestCh.display) }
    extCands.push({ id: 'file:' + rel + ':' + line, rel, base: f.base, line, excerpt, score: s * 4, matches: [...g.terms].sort((a, b) => b.length - a.length), kind: isName ? '文件名' : '段', path: f.path })
  }
  const best = new Map()
  for (const fc of [...knCands, ...extCands]) {
    const cur = best.get(fc.rel)
    if (!cur || fc.score > cur.score) best.set(fc.rel, fc)
  }
  return { 强化, 文件: [...best.values()] }
}

export async function createFeature(host) {
  const mods = { axes: await import(host.moduleUrl('axes.mjs')) }
  return {
    name: 'insight',
    version: 1,
    tools: [
    // ---- wire_topology ----
    {
    name: 'wire_topology',
    description:
      'Read the semantic link layer (pure read). With `id`: which region contains it, what it contains, the '
      + 'supports chain and its depth, dangling outgoing links. Without `id`: every derived region (a grid cell '
      + 'IS a region — derived from _坐标.json, no schema change, no declaration needed) plus a census of link '
      + 'kinds. Convention: contains(区域→成员) / supports(谁撑谁) / adjacent(相邻) / ref(引用)。',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: 'Directory whose world to read. Defaults to the workspace.' },
        id: { type: 'string', description: '只看这一个实体；不给则只回链种类统计' },
      },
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
      if (!dir) dir = host.defaultDir()
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }
      let mods = null
      try { mods = { world: await import(host.moduleUrl('world.mjs')) } } catch (error) {
        return { ok: false, error: 'wire modules failed to load: ' + ((error && error.message) || error) }
      }
      const world = host.worldFor(dir, mods)
      const snap = world.replayTo(world.worldVersion())
      if (!snap.ok) return { ok: false, dir, ...snap }
      const byId = new Map(snap.entities.map((e) => [String(e.id), e]))
      const out = new Map()
      const inc = new Map()
      const census = {}
      let total = 0
      for (const e of snap.entities) {
        const id = String(e.id)
        for (const l of (e.links || [])) {
          const to = String(l.to ?? l[0])
          const kind = String(l.kind ?? 'ref')
          census[kind] = (census[kind] || 0) + 1
          total += 1
          if (!out.has(id)) out.set(id, [])
          out.get(id).push({ to, kind, 存在: byId.has(to) })
          if (!inc.has(to)) inc.set(to, [])
          inc.get(to).push({ from: id, kind })
        }
      }
      const res = { ok: true, dir, 实体: snap.entities.length, 链: total, 链种类统计: census }
      if (a.id) {
        const id = String(a.id)
        const o = out.get(id) || []
        const i = inc.get(id) || []
        res.查 = id
        res.存在 = byId.has(id)
        res.归属区域 = i.filter((x) => x.kind === 'contains').map((x) => x.from)
        res.成员 = o.filter((x) => x.kind === 'contains').map((x) => x.to)
        res.支撑 = {
          撑我的: i.filter((x) => x.kind === 'supports').map((x) => x.from),
          我撑的: o.filter((x) => x.kind === 'supports').map((x) => x.to),
        }
        res.相邻 = o.filter((x) => x.kind === 'adjacent').map((x) => x.to)
        res.悬空出链 = o.filter((x) => !x.存在).map((x) => x.to)
        const chain = [id]
        let cur = id
        for (let d = 0; d < 8; d += 1) {
          const nxt = (out.get(cur) || []).filter((x) => x.kind === 'supports').map((x) => x.to)[0]
          if (!nxt || chain.includes(nxt)) break
          chain.push(nxt)
          cur = nxt
        }
        res.支撑链 = chain
        res.支撑深度 = chain.length - 1
      } else {        // 区域从格位派生：同格即同区（_坐标.json 现成），不新增 schema，也不要人写声明。
        try {
          const ax = await import(host.moduleUrl('axes.mjs'))
          const vocab = host.readAxisVocab(dir, ax.parseVocabulary)
          const coords = host.readAxisCoords(dir)
          const g = ax.groupByCell(snap.entities, vocab, coords)
          res.区域数 = g.格子.length
          res.区域 = g.格子.map((c) => ({ 格: c.格, 成员数: c.list.length, 成员: c.list.map((e) => String(e.id)) }))
          res.杂项 = g.杂项.length
          res.杂项名单 = g.杂项.slice(0, 40).map((e) => ({ id: String(e.id), type: e.type, 标签: (e.tags || []).slice(0, 3) }))
          // 盲区信号：只看"有没有"是看不见的（70 格全满时盲区=0）；要连"够不够厚"一起看。
          const sizes = res.区域.map((r) => r.成员数)
          const hist = {}
          for (const n of sizes) hist[n] = (hist[n] || 0) + 1
          const minN = sizes.length ? Math.min(...sizes) : 0
          res.厚度分布 = hist
          res.最薄 = minN
          res.最薄的格 = res.区域.filter((r) => r.成员数 === minN).map((r) => r.格)
          res.盲区说明 = minN <= 2
            ? '最薄的格只有 ' + minN + ' 条：不是"缺这一类"，是"这一类只有名单没有结构"'
            : '最薄 ' + minN + ' 条'
          if (res.区域.length) res.说明 = '区域 = 格位（同格即同区），由 _坐标.json 派生'
        } catch (error) {
          // 派生失败必须显式拒绝：ok:true + 空区域会被读成「世界没有格位」，把代码坏静默成数据空。
          res.ok = false
          res.区域 = []
          res.区域说明 = '格位派生失败：' + ((error && error.message) || error)
        }
      }
      return res
    },
  },
    // ---- wire_ask ----
    {
    name: 'wire_ask',
    description:
      'Ask the world a sentence (pure read). It maps your words to topics via `<dir>/_主题.json`, finds entities '
      + 'whose tags match those topics, and returns them with their cell plus one hop of links — i.e. the '
      + 'principles and the path between them. Small question in, a few axioms and how they connect out. '
      + 'Default short-card reply also carries 直答:{能不能,依据,下一步} — read it first. No hit still returns a 直答 saying 不能答 缺[未].',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: 'Directory whose world to ask. Defaults to the workspace.' },
        问: { type: 'string', description: '一句话，例如「用户怕丢脸，怎么帮他不被群体排挤」' },
        limit: { type: 'number', description: '最多回几条；默认 3 条短卡（详细:true 时默认 5）' },
        详细: { type: 'boolean', description: 'true = 旧全量回执（含 路径/读过/说明 等长尾）；默认 false = top3 短卡' },
        采纳: { type: 'array', items: { type: 'string' }, description: '可选：本次采纳的短卡 id 列表（wire_ask 返回的 id 或 shell:<数字id>）；只回写壳网缓存 hit/like/strength，不动世界日志' },
        used_card_ids: { type: 'array', items: { type: 'string' }, description: '采纳 的别名（同义）' },
        不深验: { type: 'boolean', description: '内部轻召回：true=跳过 top1 的深验和批量 sf_verdict（sf_verify_world 的 claim 模式回调用它，避免问↔验重复）' },
      },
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
      if (!dir) dir = host.defaultDir()
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }
      const 问 = String(a['问'] || '').trim()
      if (!问) return { ok: false, dir, error: '给 问（一句话）' }
      const 采纳入 = Array.isArray(a['采纳']) ? a['采纳'] : (Array.isArray(a.used_card_ids) ? a.used_card_ids : [])
      const 采纳回写 = 采纳入.length ? 回写采纳壳网(采纳入) : null
      if (采纳回写) 记消费账(dir, 采纳回写)
      let theme = null
      try { theme = readJsonSafe(join(dir, '_主题.json')) } catch (error) {
        // 只有「文件不存在」才能叫人去造词表；文件存在但 JSON 坏必须报读坏 ——
        // 否则用户会按提示重建，把一份坏掉但可能还能救的词表直接覆盖。
        if (error && error.code === 'ENOENT') {
          return { ok: false, dir, error: '没有 _主题.json：先造主题词表，否则问句撞不上标签' }
        }
        return { ok: false, dir, error: '_主题.json 读不了（已存在但不是合法 JSON）：' + ((error && error.message) || error) }
      }
      const topics = Array.isArray(theme && theme.主题) ? theme.主题 : []
      let mods = null
      try { mods = { world: await import(host.moduleUrl('world.mjs')), axes: await import(host.moduleUrl('axes.mjs')) } } catch (error) {
        return { ok: false, error: 'wire modules failed to load: ' + ((error && error.message) || error) }
      }
      const world = host.worldFor(dir, mods)
      const snap = world.replayTo(world.worldVersion())
      if (!snap.ok) return { ok: false, dir, ...snap }
      // 【召回面卫生 2026-12-18】带「过程·不入召回」标签的过程账实体不进 wire_ask 召回面：
      //   先按原标签剔掉，再做可搜标签裁剪；A/B/C 匹配、候选与输出都只看剩下的实体（其它工具不动）。
      snap.entities = snap.entities
        .filter((e) => !(e.tags || []).map(String).includes('过程·不入召回'))
        .map((e) => ({ ...e, tags: 可搜标签(e.tags) }))
      const voc = host.readAxisVocab(dir, mods.axes.parseVocabulary)
      const coords = host.readAxisCoords(dir)
      // ── 分层作答（2026-12-10 改）：层1 词表 → 层2 反向标签听 → 层3 文本(只取 链/髓/机制 行)
      //   → 层4 结构指路 → 层5 落空回待补。每层都带出处（读过哪些实体/哪几行），
      //   否则接手的 AI 没法复核 —— 那是"猜"，不是"答"。
      const matched = topics.filter((t) => (t.同义词 || []).some((w) => 问.includes(String(w))))

      // 类目词：它们是"什么类"，不是"是什么"。拿来做匹配词必然出碎片
      //   （实测：问「核心功能」曾带出「世界功能点赞」「能减的只有砍功能」）。
      const 类目词 = new Set(['功能', '攻略', '插件', '秘籍', '墓碑', '规则', '方法', '说明'])

      // 实体标签全集 + 入度（排序要用入度：被引用多的更可能是"正主"）
      const 全标签 = new Set()
      const 入度 = new Map()
      const linkOut = new Map()
      for (const e of snap.entities) {
        for (const t of (e.tags || [])) { const s = String(t); if (s.length >= 2) 全标签.add(s) }
        for (const l of (e.links || [])) {
          const to = String(l.to ?? l[0])
          入度.set(to, (入度.get(to) || 0) + 1)
          const from = String(e.id)
          if (!linkOut.has(from)) linkOut.set(from, [])
          linkOut.get(from).push({ to, kind: String(l.kind ?? 'ref') })
        }
      }

      const 主题词 = matched.length ? [...new Set(matched.flatMap((t) => (t.同义词 || []).map(String)))] : []
      const 问内标签 = [...全标签].filter((t) => 问.includes(t))

      const 命中情况 = (e) => {
        const tags = (e.tags || []).map(String)
        // 【两种词、两种匹配】这不是不一致，是它们解决的问题不同：
        //   · 主题同义词是人审过的**语义词**（痛/怕/代偿）⟹ 子串匹配才对，
        //     标签是「痛为总枢」这种短语，要求完整相等会永远 0 命中（实测：主题命中了但候选数为 0）。
        //   · 问句里出现的**完整标签**是标题按标点切出来的碎片（功能/攻略）⟹ 只能完整相等，
        //     子串会带出「世界功能点赞」这类噪声。
        // 【单字主题词不许滤】词表里"痛/怕/羞/…"就是单字，它们是审过的有效语义；
        //   加 length>=2 会把它们全滤掉，于是主题命中了却 0 候选（实测）。
        const 标签并 = tags.join('\n')
        const 主题命中 = 扫词(标签并, 主题词.filter(Boolean))
        // 标签来源：类目词只认完整相等（"功能"不等于"世界功能点赞"）；
        //   但**≥3 字的词允许子串** —— 命中率高一点没关系，碎片问题只出在 2 字类目词上。
        const 标签命中 = 问内标签.filter((w) => tags.includes(w)
          || (w.length >= 3 && !类目词.has(w) && 标签并.includes(w)))
        const 命中 = [...new Set([...主题命中, ...标签命中])]
        if (!命中.length) return null
        return {
          命中,
          最长标签: Math.max(...tags.map((t) => t.length)),
          // 【命中占比】命中数 ÷ 标签数。盲测实测：编年史那种 60+ 标签的实体
          //   只要撞上 3 个词就在"命中数"上碾压答对的实体（"答对了也压不过噪声"）。
          //   占比先算，专治"标签堆得多的赢"。
          占比: 命中.length / Math.max(1, tags.length),
          入度: 入度.get(String(e.id)) || 0,
        }
      }

      // ── B 路：全标签+id 子串召回（2026-12-17 插件底加）────────────────────
      //   从问句抽中文连续子串（bigram 起、单段最长 12 字）；对全部实体的 id+tags 做子串匹配
      //   （与 wire_find 的 含 同口径）。每实体只记去重后的命中词，不按出现次数灌水。
      //   打分：Σ (词长-1) × IDF，IDF = log((总实体+1)/(含该词实体+1))；命中 id 的词 ×2
      //   （id 是正主名，如「账·校准账·2026-12-17」；仅在长标签里被提到的降一档）。
      const B词表 = (() => {
        const runs = 问.match(/[\u4e00-\u9fff]+/g) || []
        const out = new Set()
        for (const run of runs) for (const w of 抽片段(run, 12, 问句虚词)) out.add(w)
        return [...out]
      })()
      const B命中 = new Map()
      if (B词表.length) {
        const 总实体 = snap.entities.length
        const 词频 = new Map()
        const 命中表 = new Map()
        for (const e of snap.entities) {
          const id = String(e.id)
          const 文 = id + '\n' + (e.tags || []).map(String).join('\n')
          const 命中 = 扫词(文, B词表)
          if (!命中.length) continue
          const hs = 命中.map((w) => ({ 词: w, 在id: id.includes(w) }))
          命中表.set(id, hs)
          for (const h of hs) 词频.set(h.词, (词频.get(h.词) || 0) + 1)
        }
        for (const [id, hs] of 命中表) {
          let B分 = 0
          const 显示 = hs.slice()
          for (const h of 显示) {
            const idf = Math.log((总实体 + 1) / (1 + (词频.get(h.词) || 0)))
            B分 += (h.词.length - 1) * idf * (h.在id ? 2 : 1)
          }
          显示.sort((x, y) => y.词.length - x.词.length)
          B命中.set(id, {
            词: 显示.map((x) => x.词),
            显示: 显示.map((x) => x.词 + (x.在id ? '[id]' : '')),
            得分: Math.round(B分 * 1000) / 1000,
          })
        }
      }

      // E059351：攻略正文加权只对怎么做/办法/几步/行不行这类问法开，避免非攻略问句被攻略正文词带走（不回归 20 题/冷启动）。
      const 攻略问 = /(怎么|如何|怎样|我该|该怎么|怎么办|咋办|哪几步|几步|行不行|能不能|可不可以|技巧|办法|做法|方法)/.test(问)
      const C结果 = C全文扫描(dir, B词表, snap.entities, 攻略问)
      const 候选 = []
      const { by: 句, 重 } = 一句表(dir)
      for (const e of snap.entities) {
        const s = 命中情况(e)
        const B = B命中.get(String(e.id)) || null
        const A词 = s ? s.命中 : []
        const C强 = C结果.强化.get(String(e.id)) || null
        if (!A词.length && !(B && B.词.length) && !C强) continue
        // （无 A 也无 B 的已在上方 continue）
        const tags = (e.tags || []).map(String)
        const axes = voc ? mods.axes.axesOf(e, voc, coords) : {}
        // 标题里的 ｜、：、， 会把标签切成碎片（「进世界｜候选｜四步」→ 候选/四步/打勾），
        //   所以不能只看 tags[0]：逐个标签查，再退一步做包含匹配。
        const 找句 = () => {
          // 先看标签：抽取器已把每段的「髓」存成标签（2026-12-11 起），世界自己就念得出内容，不用读 md
          // 【一句只有一个可信来源】实体自己带着一个能对上 md 的段标题，且该标题不歧义 → 念那一段的髓/首句。
          // 2026-12-11 两次踩坑后砍掉的两种捷径，都别再放回来：
          //   ①「取第一个长标签」——长标签也可能是同一份文件里**别段**的髓（实测 742f 显示成 gate.ok 那条）
          //   ②「任意标签是某标题子串就返回」——'边界' 是 3 份文件同名段的前缀，被拖到同一段正文
          // 宁可空着：Router 拿不到一句时该去 wire_source 核正文，而不是信一句错话。
          const 题 = tags.find((t) => 句.has(String(t)) && !重.has(String(t)))
          if (题) return 句.get(String(题)) || ''
          return ''
        }
        const 正文句 = 找句()
        const B词 = B ? B.词 : []
        const C词 = C强 ? [...C强.词].sort((x, y) => y.length - x.length) : []
        const 命中全部 = [...new Set([...A词, ...B词, ...C词])]
        const 命中标签 = [...new Set([...tags.filter((t) => 命中全部.includes(t)), ...tags.filter((t) => [...B词, ...C词].some((w) => t.includes(w)))])]
        const 基路 = A词.length && B词.length ? 'A+B' : A词.length ? 'A' : B词.length ? 'B' : 'C'
        const C得分 = C强 ? Math.round(C强.score * 1000) / 1000 : 0
        const 路 = C得分 > 0 && 基路 !== 'C' ? 基路 + '+C' : 基路
        const A得分 = A词.length
        const B得分 = B ? B.得分 : 0
        const 得分合 = Math.round((A得分 + B得分 + C得分) * 1000) / 1000
        const whyA = A词.length ? 'A词表命中' + A词.length + '词（' + A词.slice(0, 4).join('/') + '）' : 'A无命中'
        const whyB = B词.length ? 'B子串命中' + B词.length + '词（' + (B.显示 || B词).slice(0, 4).join('/') + '）B分=' + B得分 + '（长词×IDF，id命中×2）' : 'B无命中'
        const whyC = C词.length ? 'C正文命中' + C词.length + '词（' + C词.slice(0, 4).join('/') + '）' + C强.why.slice(0, 4).join('，') : 'C无命中'
        候选.push({
          id: String(e.id),
          标签: [...命中标签, ...tags.filter((t) => !命中标签.includes(t))].slice(0, 3),
          命中词: 命中全部.slice(0, 4),
          得分: 得分合,
          A得分,
          B得分,
          C得分,
          验级: tags.includes('晶:已结算') ? '已结算' : (() => { const v = tags.find((t) => String(t).startsWith('验:')); if (!v) return '未验'; const d = Number(String(v).split('/')[3] || 0); return Number.isFinite(d) && d > 0 ? '有争议' : '未验' })(),
          路,
          why: whyA + '；' + whyB + '；' + whyC,
          占比: s ? Math.round(s.占比 * 1000) / 1000 : 0,
          入度: 入度.get(String(e.id)) || 0,
          // 【字段要老实】2026-12-11 实测：这里取的是 `_坐标.json` 的**声明**，不是屏幕位置——
          //   `只新增` 落位的实体声明在 连/认知，bbox 还在兜底区。叫 `格` 会被读成"它在那儿"。
          格声明: voc ? mods.axes.cellKey(axes, voc) : null,
           // 【念一句正文】没有这一项，世界回的就是"谁提过这事"，等于让人自己去翻 md
           ...(正文句 ? { 一句: 正文句 } : {}),
         })
      }
      // 外源降噪（2026-12-18）：外源卡最多保 1 条，且命中须够格——单字、问句碎词、常见词不算；
      //   去重后仍有 ≥2 个实词/长词，或单个专名/长词（如「八爻」「认知病理学」）覆盖问句核心，才准进候选。
      const 外源常见词 = new Set(['世界', '任务', '意见', '意见箱', '知识', '验证', '一条', '不靠', '我是', '是谁', '插件', '工具', '问题', '东西', '事情', '方法', '办法', '这个', '那个', '现在', '今天', '可以', '需要', '应该', '自己', '别人', '没有', '节点', '系统', '数据', '内容', '记录', '状态', '规则', '操作', '使用', '查看', '查询', '地方', '实体', '部分', '一般'])
      const 外源碎词 = /(怎么|如何|怎样|什么|为什么|为何|哪|谁|吗|呢|靠不靠|不靠|能否|能不能|可不可以)/
      const 外源够格 = (词们) => {
        const 净 = []
        for (const raw of (词们 || [])) {
          const t = String(raw || '').trim()
          if (t.length < 2) continue
          if (外源碎词.test(t)) continue
          if (外源常见词.has(t)) continue
          if ([...外源常见词].some((cw) => cw.includes(t))) continue // 常见词的碎片（见箱/意见）也不算
          if (!净.includes(t)) 净.push(t)
        }
        净.sort((a, b) => b.length - a.length)
        const 实 = []
        for (const t of 净) if (!实.some((k) => k.includes(t))) 实.push(t)
        if (!实.length) return false
        if (实.length >= 2) return true
        if (实[0].length >= 4) return true
        // 单个短专名：问句去掉疑问尾后几乎只剩这个词（如「八爻」）→ 认作核心词命中
        const 去尾 = String(问 || '').replace(/[\s\p{P}\p{S}]/gu, '').replace(/(?:是什么|是啥|什么意思|做什么|怎么用|怎么做|怎么办|的?用法|吗|呢)$/u, '')
        return 实[0].length >= 2 && 去尾.length <= 6 && 去尾.includes(实[0]) && !/(怎么|如何|怎样|吗|呢|哪|谁)/.test(String(问 || ''))
      }
      // C 路外源文件命中：每条带绝对路径、行号、≤80字摘句；外源/未经准入，非世界正本
      for (const fc of C结果.文件) {
        if (!外源够格(fc.matches)) continue
        const cscore = Math.round(fc.score * 1000) / 1000
        候选.push({
          id: fc.id,
          标签: [fc.base, '外源 / 未经准入', _C摘(fc.excerpt)],
          命中词: fc.matches.slice(0, 4),
          得分: cscore,
          A得分: 0,
          B得分: 0,
          C得分: cscore,
          路: 'C',
          验级: '未验',
          why: 'C正文命中' + fc.matches.length + '词（' + fc.matches.slice(0, 4).join('/') + '）；文件:' + fc.rel + ':' + fc.line + '（' + fc.kind + '命中）；外源/未经准入，只算可核对线索，不算世界正本',
          占比: 0,
          入度: 0,
          格声明: null,
          外源: true,
          准入: '外源 / 未经准入',
          文件: fc.base,
          路径: fc.path,
          行: fc.line,
          摘句: fc.excerpt,
          一句: fc.excerpt,
        })
      }
      if (!候选.length) for (const h of D壳网召回(问, B词表)) 候选.push(h)
      // 排序：得分（A+B+C/数据卡/D）→ 占比 → 入度 → 标签长度 → id。





      // how-to 意图路由（2026-12-18）：问句含 怎么/如何/我该… 时，优先取 攻略/功能·*/须知/工具卡/入口卡 这类实体的候选，
      //   给它 1.25 倍排序分（只影响排序键，不改 得分 字段；非 how-to 题及世界实体之间原排序不动）；外源仍只算线索、最多 1 条。
      const 方法问 = /(怎么|如何|怎样|我该|该怎么办|咋办)/.test(问)
      const 是操作卡 = (h) => {
        const id = String((h && h.id) || '')
        return /^(?:攻略|功能[·:：]|须知[·:：]|工具箱[·:：]|工具[·:：]|工具图[·:：]|工具总表|路径[·:：]|入口|入门)/.test(id) || /入口/.test(id)
      }
      // 【采纳回写接排序 · 2026-12-20 工位7_lead15】用过越多（壳网 strength 0..1）下次排序最多 +5%；
      //   采纳回写原来只写壳网不进排序，这里把「用」接回「召回」。外源/D 壳网卡不享。
      let _用权表 = null
      const 取用权 = (id) => {
        if (!_用权表) {
          _用权表 = new Map()
          try {
            for (const line of readFileSync(壳网缓存路径(), 'utf8').split(/\r?\n/)) {
              if (!line.trim() || line.trim() === 'v3') continue
              const c = line.split('|')
              if (c.length < 15) continue
              _用权表.set(String(c[0] || '').trim(), { hit: Number(c[3]) || 0, like: Number(c[4]) || 0, strength: Math.min(1, Math.max(0, Number(c[7]) || 0)) })
            }
          } catch (error) { _用权表 = new Map() }
        }
        return _用权表.get(String(壳网数字id(String(id)))) || null
      }
      for (const h of 候选) {
        if (!h || h.外源 === true || h.壳网 === true || String(h.id || '').startsWith('shell:')) continue
        const w = 取用权(h.id)
        if (w && w.strength > 0) h.用权 = w
      }
      const 排序分 = (h) => {
        const 基 = Number(h.得分) || 0
        const 乘 = 1 + (h && h.用权 ? Math.max(0, Math.min(1, Number(h.用权.strength) || 0)) * 0.05 : 0)
        return ((方法问 && 是操作卡(h)) ? 基 * 1.25 : 基) * 乘
      }
      候选.sort((x, y) => 排序分(y) - 排序分(x) || y.占比 - x.占比 || y.入度 - x.入度
        || y.标签.join('').length - x.标签.join('').length || (x.id < y.id ? -1 : 1))
      // 裁定：世界内实体与已验种子 > 外源——若按分首位是外源而世界内实体存在，把最高分实体提到首位（外源卡只算线索）
      if (候选.length && 候选[0].外源 === true) {
        const i = 候选.findIndex((x) => x.外源 !== true)
        if (i > 0) { const [e] = 候选.splice(i, 1); 候选.unshift(e) }
      }
      // 外源卡最多保 1 条：只删多余外源，世界实体的相对顺序一条不动。
      {
        let 留过外源 = false
        const 去多 = []
        for (const h of 候选) {
          if (h.外源 === true) {
            if (留过外源) continue
            留过外源 = true
          }
          去多.push(h)
        }
        候选.length = 0
        候选.push(...去多)
      }
      // Q13 数据卡：问句问到意见箱/积压/未处理/待办时，只读 plugin-audit 的 意· 标签现数出卡（不改世界）
      const 意见箱数据问 = /意见箱|积压|未处理|待办(?!·|六件|世界)/.test(问)
      if (意见箱数据问) {
        let paRaw = null
        try { paRaw = world && world.get ? world.get('plugin-audit') : null } catch (error) { paRaw = null }
        if (paRaw && !paRaw.removed) {
          const 意数 = (paRaw.tags || []).map(String).filter((t) => t.startsWith('意·')).length
          const 答 = '未处理 意· ' + 意数 + ' 条；命令：sf_inbox {工位:"7"}'
          const 数据卡 = {
            id: 'plugin-audit',
            标签: ['意见箱', 答],
            命中词: ['意见箱', '积压', '未处理', '待办'].filter((w) => 问.includes(w)).slice(0, 4),
            得分: 候选.reduce((m, h) => Math.max(m, Number(h.得分) || 0), 0) + 10,
            A得分: 0, B得分: 0, C得分: 0, 路: 'data',
            why: '数据卡：plugin-audit 上 意· 标签 ' + 意数 + ' 条（原始计数，未按租约/工位过滤）；命令 sf_inbox {工位:"7"}',
            占比: 0, 入度: 0, 格声明: null,
            一句: 答, 验级: '未验',
          }
          const 已有Idx = 候选.findIndex((h) => h.id === 'plugin-audit')
          if (已有Idx >= 0) 候选.splice(已有Idx, 1)
          const 强问 = /意见箱|积压|未处理/.test(问)
          if (强问) 候选.unshift(数据卡)
          else {
            const 首实体 = 候选.findIndex((x) => x.外源 !== true)
            if (首实体 >= 0) 候选.splice(首实体 + 1, 0, 数据卡)
            else 候选.unshift(数据卡)
          }
        }
      }
      // ── E 结构化计数卡（2026-12-18，锚点 E866654「E 结构化计数」）────────────
      //   有多少 / 多少条 / 几个 / 多少…＋可数名词 → 从世界现态实时数，回 data:count 短卡。
      //   优先于字面命中（unshift 到候选首位，得分压过所有字面候选）；但不动既有固定路由：
      //   「世界有多少实体」等规模问仍走入门卡；只有当目标名词是入门卡没答的「助手」时由数卡代答。
      //   只读：world.list()/all()/tombstones() 现算 + progs/*.wu 文件数（fs 只读），不写世界、不写文件。
      let 数卡 = null
      let 数问 = null
      let 数卡代答 = false
      try {
        const 数_cue = /(?:多少|几(?![乎何其时点]))/g
        const 数_cues = [...问.matchAll(数_cue)]
        if (数_cues.length) {
          const 数_活 = (typeof world.list === 'function' ? world.list() : []).filter((e) => e && !e.removed)
          const 数_标签 = (e) => (Array.isArray(e.tags) ? e.tags.map(String) : [])
          const 数_版 = typeof world.worldVersion === 'function' ? world.worldVersion() : '?'
          const 数_有验式 = /^验\s*[:：]\s*\d+\s*\/\s*\d+\s*\/\s*\d+\s*\/\s*\d+/
          const 数_表 = [
            { 名: '程序盒子', 式: /程序盒[子]?|app\s*盒/gi, 算: () => { const n = 数_活.filter((e) => 数_标签(e).includes('程序盒子') || 数_标签(e).some((t) => /^应用[:：]/.test(t))).length; return { n, 单位: '条', 口径: 'tags 含 程序盒子/应用: 的活实体', 来源: 'world.list() tags·程序盒子 @v' + 数_版 } } },
            { 名: '已结算', 式: /已结算/g, 算: () => ({ n: 数_活.filter((e) => 数_标签(e).includes('晶:已结算')).length, 单位: '条', 口径: 'tags 含「晶:已结算」的活实体', 来源: 'world.list() tags·晶:已结算 @v' + 数_版 }) },
            { 名: '有争议', 式: /有争议|争议/g, 算: () => { let n = 0; for (const e of 数_活) for (const t of 数_标签(e)) { if (数_有验式.test(t) && Number(String(t).split('/')[3] || 0) > 0) { n += 1; break } } return { n, 单位: '条', 口径: '验:n/mask/k/d 中 d>0 的活实体', 来源: 'world.list() 验标签 @v' + 数_版 } } },
            { 名: '未验', 式: /未验|没验|没有验|未验证/g, 算: () => ({ n: 数_活.filter((e) => !数_标签(e).some((t) => 数_有验式.test(t))).length, 单位: '条', 口径: '活实体里无 验:n/mask/k/d 标签的', 来源: 'world.list() 验标签 @v' + 数_版 }) },
            { 名: '有验', 式: /有验|已验证|验过|有验证/g, 算: () => ({ n: 数_活.filter((e) => 数_标签(e).some((t) => 数_有验式.test(t))).length, 单位: '条', 口径: 'tags 含 验:n/mask/k/d 的活实体', 来源: 'world.list() 验标签 @v' + 数_版 }) },
            { 名: '孤岛', 式: /孤岛|孤立/g, 算: () => { const 全 = (typeof world.all === 'function' ? world.all() : 数_活).filter((e) => e && !e.removed && String(e.type || '') !== 'plate'); const 边 = new Set(); for (const e of 全) { const id = String(e.id); for (const l of (e.links || [])) { 边.add(id); 边.add(String(l && (l.to !== undefined ? l.to : l[0]))) } } const n = 全.filter((e) => !边.has(String(e.id))).length; return { n, 单位: '条', 口径: '非地台活实体 入0出0', 来源: 'world.all() links @v' + 数_版 } } },
            { 名: '墓碑', 式: /墓碑/g, 算: () => { let n = 0; try { n = typeof world.tombstones === 'function' ? Number(world.tombstones()) || 0 : 0 } catch (error) { n = 0 } return { n, 单位: '条', 口径: 'world.tombstones()（含已压缩进 base 的）', 来源: 'world.tombstones() @v' + 数_版 } } },
            { 名: '攻略', 式: /攻略/g, 算: () => ({ n: 数_活.filter((e) => 数_标签(e).includes('攻略')).length, 单位: '条', 口径: 'tags 含「攻略」的活实体', 来源: 'world.list() tags·攻略 @v' + 数_版 }) },
            { 名: '种子', 式: /种子库?/g, 算: () => ({ n: 数_活.filter((e) => 数_标签(e).some((t) => t.includes('种子'))).length, 单位: '条', 口径: 'tags 含「种子」的活实体（宽口径）', 来源: 'world.list() tags·种子 @v' + 数_版 }) },
            { 名: '程序', 式: /程序(?!盒)/g, 算: () => { let n = NaN; try { n = readdirSync(join(dir, 'progs')).filter((f) => f.endsWith('.wu')).length } catch (error) { n = NaN } if (!Number.isFinite(n)) return { n: NaN }; return { n, 单位: '个', 口径: 'progs/*.wu 文件数', 来源: 'world progs/*.wu（fs 只读）' } } },
            { 名: '意见', 式: /意见|吐槽/g, 算: () => ({ n: 数_活.reduce((s, e) => s + 数_标签(e).filter((t) => t.startsWith('意·')).length, 0), 单位: '条', 口径: '活实体 意· 标签原始计数，未去重', 来源: 'world.list() 意· 标签 @v' + 数_版 }) },
            { 名: '功能', 式: /功能条目|功能/g, 算: () => ({ n: 数_活.filter((e) => 数_标签(e).includes('功能')).length, 单位: '条', 口径: 'tags 含「功能」的活实体', 来源: 'world.list() tags·功能 @v' + 数_版 }) },
            { 名: '插件坞', 式: /插件坞|金框|坞/g, 算: () => ({ n: 数_活.filter((e) => 数_标签(e).includes('坞')).length, 单位: '条', 口径: 'tags 含「坞」的活实体', 来源: 'world.list() tags·坞 @v' + 数_版 }) },
            { 名: '助手', 式: /助手|作者|人(?!工|类|民|员|情|为|生|间|物|才|力|用|做|来|去|说|干|写|读|看)/g, 算: () => { const 集 = new Set(数_活.filter((e) => String(e.id).startsWith('assistant-') || 数_标签(e).includes('助手')).map((e) => String(e.id))); return { n: 集.size, 单位: '个', 口径: 'assistant-* ∪ tags 含「助手」（去重）', 来源: 'world.list() 助手 @v' + 数_版 } } },
            { 名: '实体', 式: /实体/g, 算: () => ({ n: 数_活.length, 单位: '条', 口径: 'world.list() 活实体数（含地台）', 来源: 'world.list() @v' + 数_版 }) },
            { 名: '链', 式: /链条|链/g, 算: () => ({ n: 数_活.reduce((s, e) => s + (Array.isArray(e.links) ? e.links.length : 0), 0), 单位: '条', 口径: '活实体 links 出链合计', 来源: 'world.list() links @v' + 数_版 }) },
          ]
          // 选名词：先看离计数词 ≤6 字的候选，长的优先（孤岛>链），再近的优先，再按表序
          let 选 = null
          for (const d of 数_表) {
            d.式.lastIndex = 0
            let m
            while ((m = d.式.exec(问)) !== null) {
              const ns = m.index
              const ne = m.index + m[0].length
              let 距 = Infinity
              for (const c of 数_cues) {
                const cs = c.index
                const ce = c.index + c[0].length
                const dd = ns >= ce ? ns - ce : (ne <= cs ? cs - ne : 0)
                if (dd < 距) 距 = dd
              }
              if (距 <= 6) {
                const 候 = { d, 距, 长: m[0].length, 词: m[0] }
                if (!选 || 候.长 > 选.长 || (候.长 === 选.长 && 候.距 < 选.距)) 选 = 候
              }
              if (m[0].length === 0) d.式.lastIndex += 1
            }
          }
          if (选) {
            const r = 选.d.算() || {}
            if (Number.isFinite(r.n)) {
              const 答 = 选.d.名 + ' ' + r.n + ' ' + (r.单位 || '条') + '（口径：' + r.口径 + '）'
              数问 = { 名: 选.d.名, 词: 选.词 }
              数卡 = {
                id: 'data:count', 类型: 'data', name: '数卡·' + 选.d.名,
                标签: ['数卡·' + 选.d.名, 答],
                命中词: [选.d.名],
                得分: 候选.reduce((mx, h) => Math.max(mx, Number(h.得分) || 0), 0) + 20,
                A得分: 0, B得分: 0, C得分: 0, 路: 'data',
                why: '数卡：世界现态实时数 ' + 选.d.名 + '；口径 ' + r.口径 + '；来源 ' + r.来源,
                占比: 0, 入度: 0, 格声明: null,
                一句: 答, answer: 答, source: r.来源, 验级: '未验',
              }
              候选.unshift(数卡)
              数卡代答 = 选.d.名 === '助手'
            }
          }
        }
      } catch (error) { 数卡 = null; 数问 = null; 数卡代答 = false }
      const 详细 = a['详细'] === true
      const 上限 = Number(a.limit) > 0 ? Number(a.limit) : (详细 ? 5 : 3)
      const top = 候选.slice(0, 上限)

      let 层 = 候选.length ? '标签' : null
      let 文本行 = []
      // 【意图先于文本】"多远/连不连"这种问题的正确答案是**算**，不是一串正文行。
      //   所以结构意图的判断放在文本层之前 —— 否则「这两个实体多远」会被某条含"实体"二字的
      //   髓行抢答，给出一个看着像答案的东西（宁可指路，不可降级）。
      const 结构意图 = /多远|距离|连不连|连通|可达|谁被依赖|入度|路径|动过|差异/.test(问)
      // 【要规矩，不要例子】"怎么写 / 格式 / 体例 / 规范"问的是**做法**；
      //   而标签层只会把同类实体列出来（问"墓志铭怎么写"，它回 5 块墓志铭本身，全是例子）。
      //   这类问题必须让文本层跑：`髓/链/机制` 行里才是规矩。
      const 写意问 = /怎么写|如何写|写法的|格式|体例|规范|规矩是|标准是|按什么写|模板/.test(问)
      // ── 层0：元问题（"这是什么地方/我该做什么/有什么规矩"）走**固定路由**，不去文本里碰运气。
      //   实测（2026-12-10）：这类问题落进文本层后，靠 2 字片段撞出「不是想要什么，是不想再疼」
      //   「凡是必须经过收费通道…」这种完全无关的髓行 —— 看着像答案，比答不出更坏。
      //   世界级的问题有固定答案（说明书/身份/规矩），就该编排出来，不该检索。
      // 覆盖要宽：新人问法五花八门（实测盲测里三个"新人问题"全落空，就因为它问的是
      // "这个世界由什么组成/怎么介绍自己"而正则只认"这是什么地方"）。元问题不是检索题，
      // 宁可多认几种说法，也不要让新人靠 2 字片段去 md 里碰运气。
      // 【第一句要能问到】2026-12-11：实测「我是新来的，第一件事做什么」掉进标签层（置信中），

      // 【第一句要能问到】2026-12-11：实测「我是新来的，第一件事做什么」掉进标签层（置信中），

      const 元问题 = /这是什么地方|这是什么世界|这里是什么|这个地方|世界是什么|什么是世界|由什么组成|怎么组成|结构|介绍|认识|了解|我该做什么|第一步|第一件事|怎么开始|从哪开始|从哪来|谁建|入口|规矩|注意事项|怎么用|有什么功|能干什么|能做什么|新来的|新人|刚来|刚进|进门|降临/.test(问)
      // 【进门第一句无条件优先】元问题原来带 `!层` 前置：只要标签命中就不走固定路由，
      //   于是一句「第一件事做什么」被一条叫「第一件事」的旧实体抢走。第一句必须固定路由。
      const 第一句 = /新来的|新人|刚来|刚进|进门|降临|第一件事|第一步|我该做什么|从哪下手|从哪开始|怎么开始/.test(问)
      // 「有多少插件/几个子功能」也是元问题：标签层会把"插件"答成金坞列表，答非所问。
      // 【量词要认】2026-12-11 实测：问「世界有多少**个**插件」回的是讲插件的知识，不是数量——
      //   正则只写了「多少插件」，差一个量词就掉进标签层。量词一律可有可无。
      const 规模问 = /多少(个)?(插件|坞|子功能|功能条目|助手|待办|意见|攻略|实体|链|墓碑)|几个(插件|坞|子功能|助手)|装了多少|规模多大/.test(问)
      // ── 层0·补：'怎么存知识' —— 2026-12-11 实测这是**空头支票**：
      //   入门卡写着「怎么存知识 → 问『怎么把知识资产存进世界』」，但问了只回标签层的碎片，
      //   没有一句"该调哪几个工具、什么顺序"。新助手第一件要干的事，不能靠猜。
      const 存知识问 = /怎么(存|搬|放|收|入)(知识|资产|东西)|知识(怎么|如何)(进|存|入)|怎么把知识|把知识(存|搬)|存知识|搬知识/.test(问)
      if (存知识问) {
        return {
          ok: true, 层: '入门', 置信: '高（固定路由，不是检索）',
          直答: { 能不能: '能（固定路由·存知识）', 依据: '固定路由四步：提炼→候选区→打勾入库→落位；见 答案.步骤', 下一步: '照 答案.步骤 ①→④ 做；细节读 答案.细节在哪' },
          ...(采纳回写 ? { 采纳回写 } : {}),
          答案: {
            怎么存知识: '四步，一步都不能少',
            步骤: [
              '① 提炼：写成 髓／机制／判据／边界 四段（判级闸就看这四段在不在）',
              '② 送候选区：wire_admit {待审:true, 源, files, 理由, 坐标} —— 世界一个字节不写',
              '③ 打勾入库：wire_review {动作:"打勾", 文件:[…], 自动入库:true} —— 复制＋清单＋坐标一并写',
              '④ 落位：wire_place {按坐标:true, 只新增:true} —— 新段进它自己那格，已有实体一格不动',
            ],
            判级: '准入会判级：种子级／地方级／不能进。不能进（缺髓，或缺机制且缺界）直接拒；地方级照样进，但打「级:地方」标。**格式不限、级要过** —— 用你自己的写法可以，但四段缺了就是噪声。',
            理由怎么填: '写 待办·<世界里查得到的名字> 或 服务·<…>；查不到会被拒。确实无人认领才用 强制:true',
            坐标怎么填: '断:… 界:… 两个都要；值必须在 _坐标轴.json 的词表里（断 7 × 界 10 = 70 格）',
            '不写文件直接写世界': '也可以 wire_admit {新增:[{名, 内容}], 坐标} —— 同样过判级闸',
            '细节在哪': '做法在这里，为什么这么做/会踩什么坑，读 攻略·存资产的正式链路（wire_source {实体:"攻略·存资产的正式链路"}）',
            // 【连链别手搓】2026-12-11 陌生代理实测：它落位后又手工 wire_link 花了 8 次调用（还被拒 3 次，
            //   因为 wire_link 认 id 或标签、不认"标题原文"）。其实抽取器会自动把 [[标题]] 解析成链。
            连链: '在 md 正文里写 [[另一条的标题]]（或 xxx.md），落位时自动成链——**不用手工 wire_link**；'
              + '手工连只在补漏时用，且 from/to 要写实体 id 或标签原文（标题带标点的会被切开，不认识整句）',
          },
          说明: '这条是固定路由（不检索），所以它给的是做法，不是"谁提过这事"。',
        }
      }
      // 【世界OS·现态卡 · 2026-12-20 工位7_lead15】OS 有状态卡，但旧快照会被当成现态；
      //   这里现算：状态卡 tags + 调度账末行 + 当前世界版本，给出「停/醒 + 旧不旧 + 下一步」。
      const OS现态问 = /(世界OS|世界操作系统)/i.test(问) && /(现在|状态|怎么样|怎样|还活着|活着吗|跑没跑|醒了|停了|停没停|最近)/.test(问)
      if (OS现态问) {
        const 状态卡实体 = snap.entities.find((e) => String(e.id) === '内核·状态卡')
        if (状态卡实体) {
          const 状态标签 = (状态卡实体.tags || []).map(String)
          const 取值 = (前) => { const t = 状态标签.find((x) => x.startsWith(前)); return t === undefined ? '' : t.slice(前.length) }
          const tick值 = Number(取值('tick:')) || 0
          const 轮值 = Number(取值('轮:')) || 0
          const 预算值 = Number(取值('预算:')) || 0
          const 最高值 = Number(取值('最高优先:')) || 0
          const 本轮值 = 取值('本轮:')
          const 版本值 = Number(取值('版本:')) || 0
          const 快照时 = 取值('快照时:')
          const 外证可检 = Number(取值('外证可检:')) || 0
          const 外证独立 = Number(取值('外证独立来源:')) || 0
          const 外证争议 = Number(取值('外证争议:')) || 0
          const 外证查无 = Number(取值('外证查无:')) || 0
          const 外证候选 = 取值('外证下一候选:')
          const 快照毫秒 = Date.parse(快照时)
          const 年龄小时 = Number.isFinite(快照毫秒) ? Math.max(0, Math.round((Date.now() - 快照毫秒) / 360000) / 10) : null
          const 现版本 = Number(typeof world.worldVersion === 'function' ? world.worldVersion() : 0) || 0
          let 自动tick = null
          try {
            const 调度档 = JSON.parse(readFileSync(join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'storages', 'schedule.json'), 'utf8'))
            const 任务表 = (调度档 && 调度档.tables && 调度档.tables.tasks) || {}
            for (const v of Object.values(任务表)) {
              const r = (v && v.record) || {}
              if (v && v.status === 'active' && /世界OS/.test(String(r.title || ''))) {
                自动tick = { 状态: 'active', 下次: String(r.scheduledAt || ''), 上次投递: String((v.lastDelivery && v.lastDelivery.deliveredAt) || '') }
                break
              }
            }
          } catch (error) { 自动tick = null }
          const 版本滞后 = 现版本 && 版本值 ? Math.max(0, 现版本 - 版本值) : null
          let 最后一笔 = null
          try {
            const 行们 = readFileSync(join(dir, '_tmp', '调度账.jsonl'), 'utf8').trim().split(/\r?\n/).filter(Boolean)
            if (行们.length) 最后一笔 = JSON.parse(行们[行们.length - 1])
          } catch (error) { 最后一笔 = null }
          const 旧 = 年龄小时 !== null && 年龄小时 >= 1
          const 停 = 预算值 <= 0
          const 能不能 = 停
            ? 'OS 停着：预算 0' + (旧 ? '，快照已旧' : '')
            : (旧 ? 'OS 有预算，但状态卡已旧，先别把快照当现态' : 'OS 醒着：预算 ' + 预算值)
          const 依据 = '状态卡 tick=' + tick值 + ' 轮=' + 轮值 + ' 预算=' + 预算值 + ' 最高优先=' + 最高值 + ' 本轮=' + (本轮值 || '?')
            + ' 版本=' + 版本值 + '；快照时=' + (快照时 || '?') + (年龄小时 !== null ? '（' + 年龄小时 + ' 小时前）' : '')
            + (版本滞后 !== null ? '；世界版本=' + 现版本 + '（滞后 ' + 版本滞后 + '）' : '')
            + (最后一笔 ? '；调度账末行 轮=' + (最后一笔.轮 ?? '?') + ' 结果=' + (最后一笔.结果 ?? '?') + ' 预算=' + (最后一笔.预算 ?? '?') : '')
            + (自动tick && 自动tick.下次 ? '；自动tick下次=' + 自动tick.下次 : '')
            + (外证可检 ? '；外证 独立来源 ' + 外证独立 + '/' + 外证可检 + ' 争议 ' + 外证争议 + ' 查无 ' + 外证查无 + ' 下一候选 ' + (外证候选 || '?') : '')
          const 下一步 = 停
            ? '调 sf_os_tick（预算 0 会自动充 4，跑一圈）；别拿旧快照当现态'
            : (旧 ? '先调 sf_os_tick 刷新状态卡，再看本轮' : '照常 sf_os_tick；要看账去 _tmp/调度账.jsonl 末行')
          return {
            ok: true, 层: 'OS状态', 直答: { 能不能, 依据, 下一步 },
            OS状态: { tick: tick值, 轮: 轮值, 预算: 预算值, 最高优先: 最高值, 本轮: 本轮值, 版本: 版本值, 快照时, 快照年龄小时: 年龄小时, 现版本, 版本滞后, 自动tick, ...(外证可检 ? { 外证: { 可检: 外证可检, 独立来源: 外证独立, 争议: 外证争议, 查无: 外证查无, 下一候选: 外证候选 } } : {}) },
            答案: [{ id: '内核·状态卡', name: '世界OS·现态', answer: 能不能 + '；' + 依据, why: '现算：状态卡 tags + 调度账末行 + world.worldVersion()', source: '实体:内核·状态卡', ref: 'wire_source{实体:"内核·状态卡"}', 验级: '未验' }],
            说明: 'OS 现态卡是现算，不把状态卡旧快照当现态。',
          }
        }
      }
      // 【世界OS·入口卡 · 2026-12-20 工位7_lead15】世界OS 泛问先回同一张入口卡，免得只回碎标签。
      const OS入口问 = /(世界OS|世界操作系统)/i.test(问)
        && !/状态|现在|停|醒|活着|跑没跑|最近/.test(问)
        && /(怎么用|怎么跑|是什么|由哪些|部件|入口|上手|上岗|点火|流程|怎么开始|第一件事)/.test(问)
      if (OS入口问) {
        const os根 = snap.entities.find((e) => String(e.id) === '世界OS·初阶')
        if (os根) {
          const os标签 = (os根.tags || []).map(String)
          const 取OS = (前) => { const x = os标签.find((t) => t.startsWith(前)); return x === undefined ? '' : x.slice(前.length) }
          const 操作序 = 取OS('操作序:')
          const 点火 = 取OS('点火:')
          const 入口 = 取OS('入口:')
          const 直答卡 = {
            能不能: '能：单入口 sf_os_tick；先读 世界OS·初阶',
            依据: [操作序 ? '操作序=' + 操作序 : '', 点火 ? '点火=' + 点火 : '', 入口 ? '入口=' + 入口 : '']
              .filter(Boolean).join('；'),
            下一步: 'wire_source 世界OS·初阶 → wire links 世界OS·初阶 → wire_source 内核·状态卡 → 按操作序跑；问现态用「世界OS现在什么状态」',
          }
          return {
            ok: true, 层: 'OS入口', 直答: 直答卡,
            答案: [{ id: '世界OS·初阶', name: '世界OS·初阶', answer: 直答卡.依据, why: '固定路由：OS 泛问→同一张入口卡', source: '实体:世界OS·初阶', ref: 'wire_source{实体:"世界OS·初阶"}', 验级: '未验' }],
            说明: 'OS 泛问固定回入口卡；不拿碎标签糊脸。',
          }
        }
      }
      let 入门卡 = null
      // 规模问**优先于标签层**：问"多少插件"时，标签层只会把 4 个金坞列出来，
      //   答非所问；而数量问题有确定答案（数实体），不该被字面命中抢走。
      if ((规模问 && !数卡代答) || 第一句 || (!层 && 元问题)) {
        try {
          const mm = await import(host.moduleUrl('manual.mjs'))
          入门卡 = mm.buildManual(world, dir)
          层 = '入门'
        } catch (error) { 入门卡 = null }
      }
      // ── 层0·补：'有什么活/我该做什么' —— 盲测里这是最卡的一问。
      //   世界没有"待办"这个标签，检索注定答不出，所以直接现算：未处理意见 + 攻略数。
      //   注意如实说明：交接单的待办表**不在世界里**，这里看不到。
      const 待办问 = /有什么活|该做什么|要做什么|待办|有事|任务|从哪下手/.test(问)
      // ── 层0·补：'我能用什么工具' —— 盲测实测这句会直接落空。
      //   世界讲的是"八件本事"（它自己的能力），不问"有哪几个工具名"，两回事。
      //   工具清单必须能被问到：新 AI 第一个问题往往就是"我手上有什么"。
      //   ⚠ 这份清单要跟着工具注册改；改了工具就回来改这里（它是唯一的世界侧工具目录）。
      const 工具问 = /用什么工具|哪些工具|有什么工具|能调用|有什么命令|工具清单|怎么调用|(推荐|适合|入门|新手).{0,8}工具|工具.{0,8}(推荐|适合|入门|新手)/.test(问)
      // ── 层0·补：'谁立了碑 / 有几块碑' —— 实测问这个会回旧的几块墓志铭实体，
      //   而新立的碑只要没入册（md 层）就完全看不见，只能靠人翻目录。
      //   碑是"一代一人"的东西，问它就是在问代际史，必须能一眼数清。
      const 碑问 = /谁写了|谁立的|多少块碑|几块碑|有几块碑|历代碑|谁来过|立了碑|墓志铭有几个/.test(问)
      let 碑卡 = null
      // 碑问优先于标签层：问"谁立了碑"时，标签层会回几块旧的墓志铭实体，
      //   而新碑只要没入册就完全看不见 —— 这正是要解决的问题，不能被字面命中挡掉。
      if (碑问) {
        const 文件碑 = (() => {
          try {
            return readdirSync(dir).filter((n) => /碑/.test(n) && /\.md$/i.test(n)).sort()
          } catch (error) { return [] }
        })()
        const 实体碑 = []
        for (const e of snap.entities) {
          const ts = (e.tags || []).map(String)
          if (!ts.includes('碑')) continue
          实体碑.push({ id: String(e.id), 碑称: ts.find((t) => /^碑称·/.test(t)) || ts[0] })
        }
        // 【代序账本也要算进去】2026-12-11 现场：碑原本只有 `碑·<名>.md` 一种形态，
        //   而世界的正式做法是**代序**——墓园·历代助手.md 从第一任一路排到第 N 任。
        //   只扫 碑·*.md 就看不见写进代序的那一代（问"在我之前谁来过"数不出最新的）。
        const 代序 = (() => {
          try {
            const t = readFileSync(join(dir, '墓园·历代助手.md'), 'utf8')
            return t.split(/\r?\n/)
              .map((l) => /^##\s*第\s*(\d+)\s*任\s*[·・:：]?\s*(.*)$/.exec(l))
              .filter(Boolean)
              .map((m) => ({ 代: Number(m[1]), 名: String(m[2] || '').trim() }))
          } catch (error) { return [] }
        })()
        碑卡 = {
          碑文件: 文件碑,
          碑实体: 实体碑,
          ...(代序.length ? { 代序: 代序.map((x) => `第${x.代}任 ${x.名}`), 代序位置: '墓园·历代助手.md（这才是碑的正规落点：按代排，不按名字找）' } : {}),
          说明: '碑有三种落点：①代序账本 墓园·历代助手.md（正规，按代排）②碑·<名>.md 单块文件 ③世界里 tags 带「碑」的实体。'
            + '按名字搜是最不可靠的一条——没人会来问一个陌生名字，所以新碑一律写进代序。',
          读法: 代序.length
            ? `read "${dir}\\墓园·历代助手.md" 看最后一代；或 wire_ask {问:"在我之前谁来过"}`
            : (文件碑.length ? `read "${dir}\\${文件碑[文件碑.length - 1]}"` : '没有碑'),
        }
        层 = '碑'
      }
      let 工具卡 = null
      if (工具问 && (!层 || /(推荐|适合|入门|新手).{0,8}工具|工具.{0,8}(推荐|适合|入门|新手)/.test(问))) {
        工具卡 = {
          看: ['wire_query 世界概况(自带说明书，连查用 简:true 省 1.5KB)',
            'wire_ask 一句话问答(六层：入门/待办/标签/文本/结构/落空)',
            'wire_find 按标签找', 'wire_source 回原文(支持 起始行 分页)',
            'wire_degree 孤岛枢纽(by:"入" 才是最被依赖)', 'wire_history 读过去某一版',
            'wire_links 列出实际存的链', 'wire_like_board 攻略/互动榜',
            'wire_complaint_board 意见箱(=意见与待办)', 'wire_shop 商品池',
            'wire_topology 语义链层', 'wire_compute 结构计算(距离/相邻/连通/可达/差异/支撑/碰撞/闭合)',
            'wire_lens 十二维体检', 'wire_similar 近似候选', 'wire_diff 版本差异',
            'wire_violations 拒写计数', 'wire_standing 验证等级'],
          写: ['wire_place 全量重排(先 预演:true)', 'wire_grid 70格棋盘重排(会把设施也拖进来)',
            'wire_link 写关系', 'wire_update 改一个实体(改坐标/标签)',
            'wire_add 单实体入册(不走 place)', 'wire_remove 墓碑删除',
            'wire_register 注册作者', 'wire_admit 准入(带准入清单)'],
          评: ['wire_like 赞=链，评=标签(≤40字)，赞到 10 自动打 商品',
            'wire_complain 怨=标签(类别：缺/坏/难用/其他)', 'wire_resolve 做完即删',
            'wire_attest 记录一次验证(方法位)', 'wire_settle 冻结为已结算'],
          世界内编程: ['wu_run 跑吾语程序', 'wu_world 实体当寄存器(snapshot 只读 / sync 写回 bbox；槽不持久)',
            'wu_call 调一个力晶', 'wu_lib 列力晶清单', 'wu_lint 静态检查'],
          规矩: '写之前读 <世界目录>/_世界身份.json：只读:true 一律拒；高危动词要 确认:true。',
          完整说明: '也在 知识大陆/入门.md 的「降临·第一次交代」一节里；这份卡片是它的世界侧镜像。',
        }
        层 = '工具'
      }
      let 待办卡 = null
      if (!层 && 待办问) {
        const 意见 = []
        let 攻略数 = 0
        const 坞 = []
        for (const e of snap.entities) {
          const ts = (e.tags || []).map(String)
          意见.push(...ts.filter((t) => t.startsWith('意·')).map((t) => ({ 实体: String(e.id), 内容: t })))
          if (ts.includes('攻略')) 攻略数 += 1
          if (ts.includes('插件')) {
            const 名 = ts.find((t) => t.startsWith('插件·')) || String(e.id)
            坞.push({ id: String(e.id), 名: 名.replace(/^插件·/, ''), 坐标: Array.isArray(e.bbox) ? e.bbox.slice(0, 3) : null })
          }
        }
        待办卡 = {
          未处理意见: 意见.slice(0, 5),
          未处理数: 意见.length,
          攻略条数: 攻略数,
          // 【第四类活：世界的待办】原来只在交接单里（世界外面），于是每个接手的人
          //   都得读世界外的 md 才知道有哪几件大事。搬进世界后，问一句就有。
          //   标签约定：`待办·<事项>`；做完的标 `状态·已做`，等外部信号的标 `状态·阻塞等信号`。
          待办: (() => {
            const out = []
            for (const e of snap.entities) {
              const ts = (e.tags || []).map(String)
              const 项 = ts.filter((t) => t.startsWith('待办·')).map((t) => t.replace(/^待办·/, ''))
              // 【做完的要从「待办」里消失，别只在下面「已做」里多一行】2026-12-10 第 8 任实测：
              //   标了 状态·已做·<事项> 之后，问「有什么活要干」仍然把这条列在 事项 里，
              //   于是同一个实体上「已做」有、「待办」也有 —— 看的人不知道该信哪个。
              //   认法：待办项和已做项都按 ` ↦ ` 切掉判据段，只比左半的事件名；已做那串前面带
              //   括号补充（第8任 …），所以用 startsWith 而不是相等。
              const 键 = (s) => String(s).split(' ↦ ')[0].trim()
              const 已做行 = ts.filter((t) => /^状态·已做·/.test(t)).map((t) => t.replace(/^状态·已做·/, ''))
              const 未做 = 项.filter((it) => {
                const k = 键(it)
                return !已做行.some((d) => 键(d) === k || 键(d).startsWith(k))
              })
              if (!未做.length) continue
              // 状态只认两段式（`状态·已做` / `状态·阻塞等信号`）：
              //   之前取第一个 状态· 标签，会取到 `状态·已做·世界身份与只读开关` 这种带事项的，
              //   显示出来像"整张表的状态"，其实只是某一项。
              out.push({
                实体: String(e.id),
                事项: 未做,
                状态: ts.find((t) => /^状态·[^·]+$/.test(t)) || null,
                已做: 已做行,
              })
            }
            return out
          })(),
          // 【第三类活：世界自己的洞】问不出来的词都在 _主题待补.json 里等着。
          //   这类活最容易没人接（前几任就没接，账坏了也没人发现），所以摆到待办里来。
          // 【缺分两栏】未 = 可查未查（去查）；盲 = 确认看不见（要建新视角或承认没有）。
          //   混成一堆就是把"还没查"和"看不见"当同一回事 —— 本典点名的共病。
          未_可查未查: (() => {
            try {
              const m = readJsonSafe(join(dir, '_主题待补.json'))
              const rows = m && Array.isArray(m.条目) ? m.条目 : []
              return rows.filter((r) => String(r.型 || '未') !== '盲').slice(-5).map((r) => String(r.问))
            } catch (error) { return [] }
          })(),
          盲_确认看不见: (() => {
            try {
              const m = readJsonSafe(join(dir, '_主题待补.json'))
              const rows = m && Array.isArray(m.条目) ? m.条目 : []
              return rows.filter((r) => String(r.型) === '盲').slice(-5).map((r) => String(r.问))
            } catch (error) { return [] }
          })(),
          补它们: '未 → 换说法/补 _主题.json 同义词，或 wire_add 一条（tags 带 `补·<你的短名>` 与 `未经复核`）；'
            + '盲 → 要举证"穷尽过也验不到"，然后要么补一条把它变成看得见的视角，要么如实标"这个世界没有这个视角"',
          入口坞: 坞,
          坞的口径: '金框是**入口**不是**容器**：点开它看到的是它自己的说明和赞/评；'
            + '真正的吐槽是挂在**被吐槽的那个实体**上的 意· 标签（看上面「未处理意见」里的 实体 字段）。',
          怎么接: '吐槽类：wire_resolve 处理完即删；知识类：按攻略榜的做法干活，做完 wire_like 赞一条',
          一次看全: 'wire_complaint_board（意见箱）· wire_like_board（攻略/点赞）',
          说清楚: '活都在世界里的四处：**意见箱＝意见与待办**（哪里疼 + 多步工程，同一个金框）/ '
            + '攻略（怎么干）/ 待补（问不出来的词）。交接单只做路由，不单独记待办。',
        }
        层 = '待办'
      }
      // ── 层3：文本层。只在 md 里找问句词，且**只回 链/髓/机制 那几行**（md 是固定四段格式）。
      //   不让它整页翻 —— 那是 wire_source 的活，也是 token 最贵的地方。
      if ((详细 || 写意问) && (!层 || 写意问) && !结构意图) { // legacy 文本层：仅 详细:true 或写意问 回退；默认全文由 C 路负责
        // 【中文问句不能只按标点切】「代偿是怎么回事」按标点切完是整句，一行也匹配不上（实测）。
        //   改成 2–6 字片段：出现「代偿」就够撞上「链：痛→缺口→代偿→…」。
        //   按**最长命中**排序，避免「怎么」这种高频二字片段把答案挤掉。
        const 源句 = 问.replace(/[\s，。、；：！？,.;:!?]+/g, '')
        const 片段集 = 抽片段(源句, 6)
        { // 旧片段生成已删：共用 抽片段(源句, 6)

        }








        if (片段集.length) {
          try {
            const files = readdirSync(dir).filter((n) => /\.(md|txt)$/i.test(n))
            for (const f of files) {
              let lines = []
              try { lines = readFileSync(join(dir, f), 'utf8').split(/\r?\n/) } catch (error) { continue }
              // 命中行往上找最近的 `## 段名` —— 有了段名就能一条命令取上下文，
              // 不必让人自己回去翻文件（盲测抱怨"置信中需读上下文确认，但禁读文件"= 死角）。
              const 段名表 = []
              let 当前段 = ''
              for (const l of lines) {
                const m = l.match(/^##\s+(.+)$/)
                if (m) 当前段 = m[1].trim()
                段名表.push(当前段)
              }
              lines.forEach((l, i) => {
                const t = l.trim()
                if (!/^(链|髓|机制)[:：]/.test(t)) return
                let 最长 = 0
                for (const w of 片段集) if (w.length > 最长 && t.includes(w)) 最长 = w.length
                // 【只认 ≥3 字的命中】2 字片段太容易撞上无关内容（盲测实测：「这是什么地方」
                //   曾回「不是想要什么，是不想再疼」）。宁可落空，不可给无关行 —— 这是
                //   "宁可拒绝不可降级"在文本层上的硬线。短义词请走标签层（有词表兜着）。
                if (最长 < 3) return
                const 段 = 段名表[i] || ''
                // 【必须给一个翻得开的地址】原来这里直接写 `wire_source {实体:"<段标题>"}`，
                //   但 wire_source 只认 **id 或标签原文**，段标题既不是 id、又常因 `·`/空格被切成碎片
                //   ⟹ 照着提示调用只会得到"找不到"（2026-12-10 实测两次，对方最后靠 wire_find 含:"墓" 才摸过去）。
                //   现在的规则：能解析出 id 就给 id；解析不出就给**文件 + 起始行**（那是不会错的地址）。
                const 命中的id = 段 ? (() => {
                  for (const e of snap.entities) if ((e.tags || []).map(String).includes(段)) return String(e.id)
                  return null
                })() : null
                文本行.push({
                  file: f, 行: i + 1, 摘: t.slice(0, 160), 命中长: 最长,
                  ...(段 ? { 段 } : {}),
                  ...(命中的id
                    ? { 取上下文: `wire_source {实体:"${命中的id}", 行数:40}` }
                    : (段 ? { 取上下文: `read "${dir}\\${f}" 从第 ${Math.max(1, i - 2)} 行起读 40 行（本段起点）` } : {})),
                })
              })
            }
          } catch (error) { 文本行 = [] }
          文本行.sort((x, y) => y.命中长 - x.命中长 || (x.file < y.file ? -1 : 1) || x.行 - y.行)
          文本行 = 文本行.slice(0, 上限)
          if (文本行.length) 层 = '文本'
        }
      }
      // ── 层4：结构问题不该由答话器硬答 —— 说清该用哪个工具、给一条能直接跑的调用。
      let 指路 = null
      if (!层 && 结构意图) {
        层 = '结构'
        指路 = {
          该用: /多远|距离/.test(问) ? 'wire_compute {操作:"距离", 成对:[[a,b]]}'
            : /连不连|连通|可达/.test(问) ? 'wire_compute {操作:"连通", a:"<实体>", kinds:"derives,ref"}'
              : /谁被依赖|入度/.test(问) ? 'wire_degree {by:"入"}'
                : /动过|差异/.test(问) ? 'wire_compute {操作:"差异"}'
                  : 'wire_topology',
          说明: '这类问题要的是算，不是查词；答话器不硬答，免得给你一个看着像答案的猜测',
        }
      }
      // 落空就记一笔：词表靠真实问句长大，不靠人拍脑袋补。
      // 只写 _主题待补.json，不碰世界（这条工具对世界仍是纯只读）。
      let 记下了 = false
      let missBad = null
      let 待补最近 = []
      let 销账了 = false
      if (!层) {
        try {
          const missFile = join(dir, '_主题待补.json')
          let miss = { 条目: [] }
          try { miss = readJsonSafe(missFile) || miss } catch (error) {
            // 只有「文件不存在」能当空账；文件坏了不许当空再整体覆盖 —— 那会把历史落空问句静默丢掉。
            if (!(error && error.code === 'ENOENT')) missBad = error
          }
          if (!missBad) {
            if (!Array.isArray(miss.条目)) miss.条目 = []
            if (!miss.条目.some((r) => String(r.问) === 问)) {
              // 【缺要标型】按七元语准入判据④：验得到 → 未（可查未查）；验不到 → 盲（确认看不见）。
              //   检索没找到 **不等于** 世界没有 —— 那只是"还没查"（未）。
              //   判成"盲"要举证"穷尽过也验不到"，所以这里一律先记 未，谁能举证谁改型。
               miss.条目.push({ 问, 型: '未', at: new Date().toISOString() })
               // 先截断再写盘：先写后截时截断只作用在内存对象上，文件下次读回还是全量、无界增长。
              // 【200 是上限，不是真值】2026-12-11 修：原来截断后不留任何痕迹，因此没人分得清
              //   「文件里 200 条」到底是"从没超过 200"还是"早就丢了几百条"。加一个只增不减的累计数，
              //   再算出已丢条数 —— 这样"分不清上限还是真值"这个问题就永久消失。
              //   注意：累计只从这次改动之后开始记，历史落空数无从追回，别拿它当全量。
              miss.累计 = Number(miss.累计 || 0) + 1
              if (miss.条目.length > 200) miss.条目 = miss.条目.slice(-200)
              miss.已丢 = Math.max(0, miss.累计 - miss.条目.length)
              writeFileSync(missFile, JSON.stringify(miss, null, 2) + '\n', 'utf8')
            }
            记下了 = true
            // 【待补要有天然消费方】没有约定的消费节奏，账就会烂（实测条目坏了很久没人发现）。
            //   所以落空时直接把最近几条摆给接手的 AI 看 —— 它看到就知道该补什么，不需要定时器。
            待补最近 = miss.条目.slice(-3).map((r) => String(r.问))
          }
        } catch (error) { /* 记不下不挡回答 */ }
      }

      // 【答出来就销账】待补账的消费方只能是自己：账不清，几代之后没人知道哪些洞已经堵了。
      //   只销"问句一字不差"的那条；换了说法答上的销不掉 —— 那种本来就该留在账上等人看。
      if (层) {
        try {
          const missFile = join(dir, '_主题待补.json')
          const m = readJsonSafe(missFile)
          if (m && Array.isArray(m.条目)) {
            const 剩 = m.条目.filter((r) => String(r.问) !== 问)
            if (剩.length !== m.条目.length) {
              writeFileSync(missFile, JSON.stringify({ ...m, 条目: 剩 }, null, 2) + '\n', 'utf8')
              销账了 = true
            }
          }
        } catch (error) { /* 账坏了不挡回答 */ }
      }

      // R5：A/B/C 走完没有世界实体答案（0 候选，或只剩外源线索）时，自动往 plugin-audit 追一条 意·（模板固定，带门槛与去重；不触发导出）
      const 无世界实体答 = !候选.some((h) => h.外源 !== true)
      let 已反馈意见箱 = false
      let 意见箱已有 = false
      if (!层 || (层 === '标签' && 无世界实体答)) {
        const 原问 = String(问).trim()
        const 可反馈 = 原问.length >= 6 && /[\p{L}\p{N}]/u.test(原问) && !/E\d{6}/i.test(原问)
        if (可反馈) {
          try {
            const 题面 = 原问.replace(/[,|]/g, (c) => (c === ',' ? '，' : '│')).replace(/\s+/g, ' ').slice(0, 40)
            const 意见 = '问世界无答案:' + 题面 + ' 查A/B/C未中'
            const tag = '意·问世界·缺·' + 意见
            let 已有 = false
            try {
              const w = host.worldFor(dir, mods)
              const pa = w && w.get ? w.get('plugin-audit') : null
              if (pa && Array.isArray(pa.tags)) {
                const 短 = 意见短号(tag)
                已有 = pa.tags.some((t) => String(t) === tag || (String(t).startsWith('意·') && 意见短号(String(t)) === 短))
              }
            } catch (error) { 已有 = false }
            意见箱已有 = 已有
            if (!已有) {
              const r = await host.appendComplaint(dir, { 助手: '问世界', 类别: '缺', 意见 })
              已反馈意见箱 = !!(r && r.ok === true && !r.跳过)
            }
          } catch (error) { 已反馈意见箱 = false }
        }
      }
      // 问世界反幻觉闸：若命中的全是「为什么/什么会/怎么/吗」这类疑问停用词，给 0 答案并明说没命中；
      //   不让靠表面停用词凑出来的 top 候选冒充知识（2026-12-20 fresh-eval 实测胡问命中 3 条）。
      const 仅虚词 = (h) => {
        const ws = Array.isArray(h && h.命中词) ? h.命中词.map(String).filter(Boolean) : []
        if (!ws.length) return false
        return ws.every((w) => /^(为什么|为什么会|为什么这样|为什么会这样|为什|么会|什么会|怎么会|怎么|怎样|如何|什么|哪些|哪个|哪里|哪|谁|是谁|吗|呢|会不会|能不能|有没有|为什么会有|什么原因|是啥|什么意思|什么意思呀|了没|了没有|存在|不存在的|存在的问题?)$/.test(w))
      }
      const 虚词全中 = 层 === '标签' && Array.isArray(top) && top.length > 0 && top.every(仅虚词)
      if (!详细) {
        const 短 = (s, n) => {
          const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim()
          return t.length > n ? t.slice(0, n - 1) + '…' : t
        }
        // 短卡 answer 取法（2026-12-18）：
        //   ① 回声/命中词标签不当 answer：与问句相同、是问句子串、几乎同句、或短问句样的标签一律过滤；
        //   ② 优先取内容/做法标签：h.一句/髓 句 → 回滚点/凭什么算对/协议/做法/用法/工具/判据/模块/流程等前缀 → 长正文句（≥12字且非出处）；
        //   ③ 不同前缀族各取一条，按分拼到 ≤60 字；刚好放不下时只截长句，不硬塞前缀条。
        const 答归一 = (s) => String(s == null ? '' : s).replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase()
        const 问归答 = 答归一(问)
        const 答前缀 = /^(回滚点|凭什么算对|协议|做法|用法|方法|工具|判据|模块|流程|规矩|步骤|守则)\s*[:：·]/
        const 是回声答 = (t) => {
          const s = String(t == null ? '' : t).trim()
          if (!s) return true
          const 归 = 答归一(s)
          if (!归) return true
          if (归 === 问归答) return true
          if (归.length >= 2 && 问归答.includes(归)) return true
          if (归.includes(问归答) && 归.length <= 问归答.length + 4) return true
          if (!答前缀.test(s) && 归.length <= 20 && /(怎么|如何|怎样|是什么|为什么|为何|什么|哪|吗|呢|谁|能不能|可不可以|靠不靠谱|靠不靠|该做什么|做什么|怎么说)/.test(归)) return true
          return false
        }
        const 是答外杂项 = (s) => /^(?:出自|来源|见[：:]|参见|版本[：:]|时间[：:]|日期[：:]|@|区·固定$|功能$|子功能$|状态|评[·:]|读[·:]|帖[·:]|报[·:]|日E|赞$|验[:：]|补·|自用[：:]|链[·:]|交接[·:]|原$|文档已熔进这里$|这是世界的自我介绍$|程序码[:：])/.test(s)
        const 选短答 = (h, 全量标签) => {
          const 一句 = h.一句 ? String(h.一句).trim() : ''
          if (一句.length >= 6 && !是回声答(一句) && !是答外杂项(一句)) return 一句
          const 候 = []
          const 见过 = new Set()
          for (const t of (全量标签 || [])) {
            const s = String(t == null ? '' : t).trim()
            if (s.length < 6 || 见过.has(s)) continue
            if (是回声答(s) || 是答外杂项(s)) continue
            const 归 = 答归一(s)
            let 分 = 0
            let 族 = ''
            const m = 答前缀.exec(s)
            if (m) {
              const k = m[1]
              族 = '前缀:' + k
              if (['回滚点', '凭什么算对', '协议', '做法', '用法', '方法'].includes(k)) 分 = 100
              else if (k === '工具') 分 = 90
              else if (k === '判据') 分 = 80
              else if (k === '模块') 分 = 70
              else 分 = 76
            } else {
              if (归.length < 12) continue
              分 = 30 + Math.min(归.length, 40)
              if (归.length >= 24) 分 = Math.max(分, 75)
              族 = '长句'
            }
            // 命中词里去问句碎的实词若出现在标签里，只给一点微升（不把命中词标签本身当优先）
            const 实词 = (h.命中词 || []).map(String).filter((w) => w.length >= 2 && 答归一(w) !== 问归答 && !/(怎么|如何|是什么|为什么|吗|呢|哪|谁|什么)/.test(w))
            const 中 = 实词.filter((w) => s.includes(w)).length
            if (中) 分 += Math.min(3, 中) * 2
            见过.add(s)
            候.push({ s, 分, 族, i: 候.length })
          }
          候.sort((a, b) => b.分 - a.分 || a.i - b.i)
          if (!候.length) return (h.标签 && (h.标签[1] || h.标签[0])) || ''
          const 选 = []
          const 族已用 = new Set()
          let 长 = 0
          for (const c of 候) {
            if (族已用.has(c.族)) continue
            if (!选.length) { 选.push(c.s); 长 = c.s.length; 族已用.add(c.族); continue }
            const 剩 = 60 - 长 - 1
            if (剩 <= 0) break
            if (c.s.length <= 剩) { 选.push(c.s); 长 += 1 + c.s.length; 族已用.add(c.族); continue }
            if (c.族 === '长句' && 剩 >= 12) 选.push(c.s.slice(0, 剩))
            break
          }
          return 选.join('；')
        }
        if (!候选.length && !层) {
          return { ok: true, 层: null, 直答: { 能不能: '不能答（缺[未]）', 依据: 'A/B/C 无有效候选，换词仍无', 下一步: '换具体词或实体名再问；可看 _主题待补.json' }, 答案: [], 缺: '缺[未]：查了 A/B/C，换词仍无', 已记入待补: '_主题待补.json', ...(采纳回写 ? { 采纳回写 } : {}), ...(已反馈意见箱 ? { 已反馈意见箱: true } : (意见箱已有 ? { 已反馈意见箱: '已有' } : {})) }
        }
        const 全标签By实体 = new Map(snap.entities.map((e) => [String(e.id), (e.tags || []).map(String)]))
        let 短卡 = 层 === '标签'
          ? top.map((h) => {
              if (h.id === 'data:count' || h.类型 === 'data') {
                return {
                  id: 'data:count',
                  name: h.name || '数卡',
                  answer: h.answer || h.一句 || '',
                  why: h.why || '数卡：世界现态实时数',
                  source: h.source || 'world …',
                  ref: 'wire_query {简:true}',
                  验级: '未验',
                  类型: 'data',
                }
              }
              if (h.外源 === true) {
                return {
                  id: h.id,
                  name: 短(h.文件 || h.id, 40),
                  why: '路C 命中:' + (h.命中词 || []).slice(0, 4).join('/'),
                  source: String(h.路径 || '') + ':' + h.行,
                  ref: 'read("' + String(h.路径 || '') + '",' + h.行 + ')',
                  路径: h.路径,
                  行: h.行,
                  摘句: h.摘句,
                  外源: true,
                  准入: '外源 / 未经准入',
                  验级: '未验',
                }
              }
              const 句 = 选短答(h, 全标签By实体.get(String(h.id)) || [])
              const 名 = (h.标签 && h.标签[0]) || h.id
              return {
                id: h.id,
                name: 短(名, 24),
                answer: 短(句, 60),
                why: '路' + (h.路 || '?') + ' 命中:' + (h.命中词 || []).slice(0, 3).join('/'),
                source: '实体:' + h.id,
                ref: 'wire_source{实体:"' + h.id + '"}',
                验级: h.验级 || '未验',
              }
            })
          : 层 === '文本'
            ? 文本行.slice(0, 上限).map((r) => ({
                id: 'file:' + r.file + ':' + r.行,
                name: 短(r.段 || r.file, 30),
                answer: 短(r.摘, 80),
                why: '文本层命中（旧文本层，不是 A/B/C 路）',
                source: r.file + ':' + r.行,
                ref: r.取上下文 || ('read "' + join(dir, r.file) + '" 从第' + r.行 + '行起读20行'),
                验级: '未验',
              }))
            : 层 === '结构' ? 指路
              : 层 === '入门' ? 入门卡 : 层 === '工具' ? 工具卡 : 层 === '碑' ? 碑卡 : 层 === '待办' ? 待办卡 : []
        if (虚词全中) 短卡 = []
        // 问→验闭环：标签层短卡如果对应世界实体，一次性批量查 sf_verdict，把证据判决摘要挂在答案上；不改答案本身。
        let 短卡带验 = 短卡
        if (Array.isArray(短卡) && a.不深验 !== true) {
          try {
            const ids = 短卡.map((x) => x && x.id).filter((id) => id && !String(id).startsWith('file:') && !String(id).startsWith('data:'))
            const 验ids = [...new Set(ids)]
            if (验ids.length) {
              const vf = createVerdictFeature(host)
              const vt = ((vf && vf.tools) || []).find((t) => t.name === 'sf_verdict')
              if (vt && typeof vt.execute === 'function') {
                const vr = await vt.execute({ dir, 批量: 验ids })
                const byId = new Map(((vr && vr.表) || []).map((x) => [String(x.实体), x]))
                短卡带验 = 短卡.map((x) => {
                  if (!x || !x.id) return x
                  const hit = byId.get(String(x.id))
                  if (!hit || hit.错误) return x
                  return { ...x, 验世界: { verdict: hit.verdict, 缺几项: hit.缺几项, 入链: hit.入链, 口径: '只报证据够不够，不判真假；缺几项多≠假' } }
                })
              }
            }
          } catch (error) { 短卡带验 = 短卡 }
          // 【E408606 验世界接法 · 2026-12-20 工位7_lead15】只对 top1 调一次 sf_verify_world，不逐候选扫（省算力）。
          var 深验 = null
          if (Array.isArray(短卡带验) && 短卡带验.length) {
            const 首0 = 短卡带验[0] || {}
            const 可验 = 首0.id && !/^(file:|data:)/.test(String(首0.id))
            if (可验) {
              try {
                const vm = await import(new URL('./verifyworld.mjs', import.meta.url).href)
                const vf2 = vm && typeof vm.createFeature === 'function' ? await vm.createFeature(host) : null
                const vt2 = ((vf2 && vf2.tools) || []).find((t) => t.name === 'sf_verify_world')
                if (vt2 && typeof vt2.execute === 'function') 深验 = await vt2.execute({ dir, 实体: String(首0.id) })
              } catch (error) { 深验 = { ok: false, error: String((error && error.message) || error) } }
            }
          }
        }
        return {
          ok: true,
          层: 虚词全中 ? null : 层,
          ...(方法问 ? { 类型: 'how-to' } : {}),
          ...(采纳回写 ? { 采纳回写 } : {}),
          直答: (() => {
            // 【人话直答卡 · 2026-12-20 工位7_lead15】从「给候选」走到「给三行能当场判读的直答」：
            //   能不能 / 依据 / 下一步。只据本回执已有短卡与验世界摘要：不添事实、不把未验说成已验。
            const 卡 = Array.isArray(短卡带验) ? 短卡带验 : null
            if (卡 === null) {
              return { 能不能: '能（固定路由·' + String(层 || '?') + '）', 依据: '固定路由现算，不经检索；依据见 答案 内字段', 下一步: '照 答案 里的步骤 / 入口做' }
            }
            if (!卡.length) {
              return {
                能不能: '不能答（缺[未]）',
                依据: 虚词全中 ? '只命中疑问/停用词，没有实质命中' : 'A/B/C 无有效候选，换词仍无',
                下一步: '换具体词或实体名再问；可看 _主题待补.json',
              }
            }
            const 首 = 卡[0] || {}
            const 深 = (typeof 深验 === 'undefined') ? null : 深验
            if (深 && 深.ok === false) return { 能不能: '不能答（验世界 ok:false）', 依据: '验世界原错：' + String(深.error || 深.错误 || '未知错误'), 下一步: '原样报错；先核对实体 id 或改走 wire_source' }
            const 需澄 = !!(深 && 深.status === 'need_clarification')
            const 判 = (深 && 深.status === 'judged' && 深.verdict ? String(深.verdict) : String((首.验世界 && 首.验世界.verdict) || '')).trim()
            const 缺几 = Number((首.验世界 && 首.验世界.缺几项) || 0)
            const 是文本 = String(首.id || '').startsWith('file:')
            const 是数卡 = String(首.id || '') === 'data:count' || 首.类型 === 'data'
            let 能不能 = 首.外源 === true ? '只能当线索（外源·未经准入）' : (是文本 ? '只能参考（文本命中·未验）' : (是数卡 ? '能参考（现算数据卡）' : '只能参考（未验）'))
            if (需澄) 能不能 = '未选靶（need_clarification）不能答，先追问/定靶'
            else if (判 === '证成') 能不能 = '证据够但未独立复核，可引用参考；要冻结先补异法/第二方'
            else if (判 === '有争议') 能不能 = '先处理争议（有争议）'
            else if (判 === '只有一方') 能不能 = '只作参考（只有一方）'
            else if (判 === '无从判起') 能不能 = '先补证（无从判起）'
            else if (首.验级 === '已验' || 首.验级 === '已结算') 能不能 = '能参考（' + 首.验级 + '）'
            if (/推荐|选哪|该[选学]|哪个好|哪种好|适合/.test(问)) 能不能 = '不能当推荐结论（只有字面候选）'
            const 深缺 = Array.isArray(深 && 深.gaps) ? 深.gaps.map(String) : []
            const 深针 = Array.isArray(深 && 深.probes) ? 深.probes : []
            const 锚 = 短(String(首.answer || 首.摘句 || '').replace(/\s+/g, ' ').trim(), 44)
            const 依据 = '首卡 ' + String(首.id || '') + '「' + 短(String(首.name || ''), 24) + '」' + (锚 ? '：' + 锚 : '') + (判 ? '；验世界=' + 判 + (缺几 ? '·缺' + 缺几 + '项' : '') : '；验级=' + (首.验级 || '未验')) + (深缺.length ? '；缺口=' + 短(深缺[0], 48) : '')
            let 下一步
            if (是文本) 下一步 = 'read 该路径该行核对原文（见 source）'
            else if (是数卡) 下一步 = 'wire_query{简:true} 复核现态；或 wire_source 看数据卡'
            else if (首.外源 === true) 下一步 = 'read("' + String(首.路径 || '') + '",' + 首.行 + ') 核对；要当正本走准入'
            else if (判 === '有争议') 下一步 = '先 wire_source{实体:"' + 首.id + '"} 看争议；再 sf_verify_world 复核'
            else if (判 === '证成') 下一步 = '可直接引用；引用前 wire_source{实体:"' + 首.id + '"} 取原文'
            else 下一步 = '先 wire_source{实体:"' + 首.id + '"} 核对原文；补证用 sf_verify_world / wire_attest'
            if (深 && 深.status === 'judged') {
              const 深动 = Array.isArray(深.nextActions) ? 深.nextActions.map(String) : []
              const 首针 = 深针[0] && (深针[0].命令 || 深针[0].问题) ? String(深针[0].命令 || 深针[0].问题) : ''
              if (深动[0]) 下一步 = 短(深动[0], 120)
              else if (首针) 下一步 = 短(首针, 120)
            }
            return { 能不能, 依据, 下一步, ...(深 ? { 状态: 深.status || null, ...(深针[0] ? { 探针: 短(String(深针[0].命令 || 深针[0].问题 || ''), 120) } : {}), ...(深.council && 深.council.ok && 深.council.输出 ? { 合议: 深.council.输出.裁决 || null } : {}), ...(深.receipt ? { 回执: 深.receipt } : {}) } : {}) }
          })(),
          答案: 虚词全中 ? [] : 带深验(短卡带验, (typeof 深验 === 'undefined' ? null : 深验)),
          ...(虚词全中 ? { 缺: '缺[未]：只命中疑问/停用词，没有实质命中；换具体词或实体名再问', 已记入待补: '_主题待补.json' } : {}),
          ...(已反馈意见箱 ? { 已反馈意见箱: true } : (意见箱已有 ? { 已反馈意见箱: '已有' } : {})),
          ...(层 ? (无世界实体答 ? { 缺: '缺[未]：查了 A/B/C，换词仍无' } : {}) : { 缺: '缺[未]：查了 A/B/C，换词仍无', 已记入待补: '_主题待补.json' }),
        }
      }
      const ids = new Set(top.map((h) => h.id))
      const 路径 = []
      for (const e of snap.entities) {
        const from = String(e.id)
        for (const l of (linkOut.get(from) || [])) {
          if (ids.has(from) || ids.has(l.to)) 路径.push({ from, kind: l.kind, to: l.to })
        }
      }
      // 【详细模式也联动验世界 · 2026-12-20 工位7_lead15】detailed 旧结构不挂直答，但 top1 深验摘要仍要带回来。
      let 详验 = null
      if (层 === '标签' && top[0] && top[0].外源 !== true && !/^(file:|data:)/.test(String(top[0].id || ''))) {
        try {
          const vm2 = await import(new URL('./verifyworld.mjs', import.meta.url).href)
          const vf3 = vm2 && typeof vm2.createFeature === 'function' ? await vm2.createFeature(host) : null
          const vt3 = ((vf3 && vf3.tools) || []).find((t) => t.name === 'sf_verify_world')
          if (vt3 && typeof vt3.execute === 'function') {
            const 深2 = await vt3.execute({ dir, 实体: String(top[0].id) })
            if (深2 && 深2.ok !== false) {
              const 深缺2 = Array.isArray(深2.gaps) ? 深2.gaps : []
              const 深针2 = Array.isArray(深2.probes) ? 深2.probes : []
              详验 = { ...(深2.verdict ? { verdict: 深2.verdict } : {}), ...(深缺2.length ? { 缺几项: 深缺2.length } : {}), ...(深2.council && 深2.council.ok && 深2.council.输出 ? { 合议: 深2.council.输出.裁决 || null } : {}), ...(深针2[0] ? { 探针: String(深针2[0].命令 || 深针2[0].问题 || '').slice(0, 120) } : {}), ...(深2.receipt ? { 回执: 深2.receipt } : {}), 深度: 'sf_verify_world' }
            }
          }
        } catch (error) { 详验 = null }
      }
      const 置信 = 层 === '入门' ? '高（固定路由，不是检索）'
        : 层 === '工具' ? '高（固定路由；清单随工具注册维护）'
        : 层 === '碑' ? '高（现扫目录 + 世界实体）'
        : 层 === '待办' ? '高（现算，不是检索）'
        : 层 === '标签' ? (top[0] && top[0].得分 >= 2 ? '高' : '中')
        : 层 === '文本' ? '中（文本命中，需读上下文确认）'
          : 层 === '结构' ? '不适用（该去算）' : '无'
      return {
        ok: true, dir,
        层: 虚词全中 ? null : 层,
        ...(方法问 ? { 类型: 'how-to' } : {}),
        ...(采纳回写 ? { 采纳回写 } : {}),
        ...(详验 ? { 验世界: 详验 } : {}),
        置信,
        答案: 虚词全中 ? [] : (层 === '入门' ? 入门卡 : 层 === '工具' ? 工具卡 : 层 === '碑' ? 碑卡 : 层 === '待办' ? 待办卡
          // 【回执瘦身】标签层只回前 3 条标签，且每条截到 120 字。
          //   实测：交接·/纪· 这类长标签一条上千字，5 条实体就 4–6KB——问一次世界比读一页还贵。
          : 层 === '标签' ? top.map((h) => ({ ...h, 标签: (h.标签 || []).map((t) => {
              const s = String(t)
              // 2026-12-12 12号：尾部不再写「（共305字）」——那个数用不上，还占位。
              return s.length > 120 ? s.slice(0, 120) + '…' : s
            }) })) : 层 === '文本' ? 文本行 : 层 === '结构' ? 指路 : []),
        ...(虚词全中 ? { 缺: '缺[未]：只命中疑问/停用词，没有实质命中；换具体词或实体名再问' } : {}),
        读过: 层 === '标签' ? top.map((h) => h.id) : 层 === '文本' ? [...new Set(文本行.map((r) => r.file))] : [],
        命中主题: matched.map((t) => t.名),
        候选数: 候选.length,
        ...(层 === '标签' ? { 路径: 路径.slice(0, 20) } : {}),
        ...(记下了 ? { 已记入待补: '_主题待补.json', 待补最近 } : {}),
        ...(已反馈意见箱 ? { 已反馈意见箱: true } : (意见箱已有 ? { 已反馈意见箱: '已有' } : {})),
        ...(销账了 ? { 已销账: '这条问句现在能答出来了，已从 _主题待补.json 移除' } : {}),
        // 【落空不是终点，是委托】世界不知道自己是什么，不是"没答案"，是"该有人去查然后写进来"。
        //   但补必须留下痕迹：谁的补、算不算核过。否则几代之后没人分得清"世界知道的"和"某个 AI 猜的"。
        ...(层 ? {} : {
          你可以补: {
            补词表: '问句只是换了个说法（同义/近义）→ 往 _主题.json 对应主题的 同义词 里加 1–2 个词',
            补知识: '世界里真的没有这条 → wire_add 建一条实体，tags 里带 `补·<你的短名>` 和 `未经复核`',
            痕迹规则: '补的内容在别人 wire_attest 复核之前，只算"某个助手的说法"，不算世界的知识；'
              + '别把 补· 写成 验: —— 自签不是验证。',
          },
        }),
        ...(missBad ? { 待补写入失败: '_主题待补.json 读不了（已存在但不是合法 JSON），未覆盖原文件：' + ((missBad.message) || missBad) } : {}),
        说明: 层 === '入门' ? '这类问题世界有固定答案，不检索：八件本事是从 tag=功能 的实体读出来的'
          : 层 === '工具' ? '工具清单不在世界里当实体，它是代码侧的注册表；改工具时要回来改这张卡'
          : 层 === '碑' ? '碑文件在 md 层：看得见名字但还没入册；碑实体才是世界里的'
          : 层 === '待办' ? '四类活都在世界里：意见箱 / 攻略 / 待办实体 / 待补词表'
        : 层 === '标签' ? '先把命中的读一遍，再看路径：路径告诉你哪些是同一根上的｜格声明 取自 _坐标.json 的声明，不是屏幕位置；实体真正在哪看 bbox（wire_place 按坐标 之后两者才一致）'
          : 层 === '文本' ? '文本层只回了 链/髓/机制 行；要上下文用 wire_source {实体:<id>, 行数:N}'
            : 层 === '结构' ? 指路 && 指路.说明
              : '没撞上：词表、标签、正文都没有这些词。它已记进待补，补 _主题.json 的同义词或换个说法',
      }
    },
  }
    ],
  }
}
