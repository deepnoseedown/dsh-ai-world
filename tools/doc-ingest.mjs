// 试点迁移脚本（只在副本上跑）：文档树 + own 正文 → blob + body_hash + contains/succeeds
// 用法：node pilot.mjs [copy|live]
import fs from 'node:fs'
import crypto from 'node:crypto'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const MODE = process.argv[2] || 'copy'
const WIRE = 'C:/Users/88888888/.dsh/profiles/desktop/local-packages/dsh-ai-world/wire/'
const TMP = 'E:/DeepSeek 工作区/_tmp/storage-upgrade/'
const LIVE = WIRE + 'worlds/64b61005.log'
const LOG = MODE === 'live' ? LIVE : TMP + 'pilot-world.log'
const BLOBDIR = MODE === 'live' ? WIRE + 'worlds/_blobs' : TMP + 'blobs'
const MD = 'E:/DeepSeek 工作区/知识大陆/涟漪文明·总种子库核心主库.md'
const FILE = '涟漪文明·总种子库核心主库.md'

const mod = await import(pathToFileURL(WIRE + 'world.mjs').href + '?t=' + Date.now())
const dt = await import(pathToFileURL(WIRE + 'doc-tree.mjs').href + '?t=' + Date.now())
const mdRaw = fs.readFileSync(MD, 'utf8')
const mdText = mdRaw.replace(/^\uFEFF/, '')
const mdSha = crypto.createHash('sha256').update(Buffer.from(mdText, 'utf8')).digest('hex')
const tree = dt.parseDocTree(mdText)
if (!tree.ok) throw new Error('parser coverage not ok: ' + JSON.stringify(tree.coverage))
if (MODE !== 'live') fs.copyFileSync(LIVE, LOG)
const w = mod.createWorld({ actor: 'storage-migration' })
const lr = w.load(LOG)
if (!lr.ok) throw new Error('load failed: ' + JSON.stringify(lr))
fs.mkdirSync(BLOBDIR, { recursive: true })

const sha = (s) => crypto.createHash('sha256').update(Buffer.from(s, 'utf8')).digest('hex')
const cleanTag = (s) => String(s).replace(/[\r\n]+/g, ' ').replace(/,/g, '，').replace(/\|/g, '｜').trim()
const putBlob = (text) => {
  const buf = Buffer.from(text, 'utf8'); const h = crypto.createHash('sha256').update(buf).digest('hex')
  const p = path.join(BLOBDIR, h + '.txt')
  if (!fs.existsSync(p)) fs.writeFileSync(p, buf)
  return h
}
const shortIdPart = (title) => dt.shortTitle(title).replace(/[^\u4e00-\u9fffA-Za-z0-9·𝒜𝒟𝒯ℳ𝒮ℬ𝒢𝒩𝒫ℰ𝕄₀-₉𝒢]/gu, '').slice(0, 22) || 'node'

// 1) 映射：已有实体按 来源 行号起点
const all = w.list()
const byStart = new Map()
for (const e of all) {
  if (!e || e.removed) continue
  const tag = (e.tags || []).map(String).find(t => t.startsWith('来源:' + FILE + ':'))
  if (!tag) continue
  const m = /:(\d+)(?:-(\d+))?$/.exec(tag)
  if (!m) continue
  const st = Number(m[1])
  if (!byStart.has(st)) byStart.set(st, [])
  byStart.get(st).push(e)
}
const idSet = new Set(all.map(e => String(e.id)))
const plan = []
let created = 0, updated = 0, already = 0
const bboxBase = [9100, 0, 240]
for (const n of tree.nodes) {
  const hits = byStart.get(n.line) || []
  if (hits.length > 1) throw new Error('多实体同起点 line ' + n.line + ': ' + hits.map(e => e.id).join(','))
  let e = hits[0] || null
  const isRoot = n.idx === 0
  if (!e) {
    let nid = isRoot ? '卷·涟漪文明·总种子库核心主库' : ('节·涟漪·L' + n.line + '·' + shortIdPart(n.title))
    while (idSet.has(nid)) nid += '·' + (Math.floor(Math.random() * 900) + 100)
    idSet.add(nid)
    const tags = isRoot
      ? ['涟漪文明·总种子库核心主库', '文档根', '总种子库核心主库', '涟漪文明', '系统学',
          '节数:' + tree.nodes.length, '行数:' + tree.total, '原文哈希:' + mdSha,
          '源文件:公理库/《涟漪文明·总种子库，库在文明可轮回》.txt', '建·存储改造·2026-12-21']
      : [cleanTag(dt.shortTitle(n.title)), '总种子库核心主库', '涟漪文明',
          '来源:' + FILE + ':' + n.line + '-' + (n.endLine - 1), '文档树节点']
    const bbox = [bboxBase[0] + (created % 40) * 4, 0, bboxBase[2] + Math.floor(created / 40) * 4, 2, 2, 2]
    const r = w.add({ id: nid, type: isRoot ? 'note' : 'section', bbox, material: 47, anchored: true, tags: tags.map(cleanTag), links: [] })
    if (!r || r.success !== true) throw new Error('add failed ' + nid + ': ' + JSON.stringify(r).slice(0, 300))
    e = w.get(nid); created++
  }
  const bodyHash = putBlob(n.ownText)
  plan.push({ node: n, id: String(e.id), bodyHash, isNew: !hits[0] })
}

// 2) 写 body_hash（只对需要改的）
for (const p of plan) {
  const e = w.get(p.id)
  if (e.body_hash === p.bodyHash) { already++; continue }
  const r = w.update(p.id, { body_hash: p.bodyHash })
  if (!r || r.success !== true) throw new Error('update body_hash failed ' + p.id + ': ' + JSON.stringify(r).slice(0, 300))
  updated++
}

// 3) 链接：parent contains child；先序相邻 succeeds
const wantLinks = new Map() // id -> [{to,kind}]
const addWant = (from, to, kind) => {
  if (!wantLinks.has(from)) wantLinks.set(from, [])
  const arr = wantLinks.get(from)
  if (!arr.some(l => l.to === to && l.kind === kind)) arr.push({ to, kind })
}
for (const p of plan) {
  const n = p.node
  if (n.parentIdx >= 0) addWant(plan[n.parentIdx].id, p.id, 'contains')
  else if (n.idx !== 0) addWant(plan[0].id, p.id, 'contains')
  if (n.idx + 1 < plan.length) addWant(p.id, plan[n.idx + 1].id, 'succeeds')
}
let linksAdded = 0
for (const [id, add] of wantLinks) {
  const e = w.get(id)
  const old = Array.isArray(e.links) ? e.links.map(l => ({ to: String(l.to), kind: String(l.kind) })) : []
  let changed = false
  for (const a of add) if (!old.some(l => l.to === a.to && l.kind === a.kind)) { old.push(a); changed = true; linksAdded++ }
  if (!changed) continue
  const r = w.update(id, { links: old })
  if (!r || r.success !== true) throw new Error('update links failed ' + id + ': ' + JSON.stringify(r).slice(0, 300))
}
const sv = w.save(LOG)
console.log('saved', JSON.stringify(sv))

// 4) 验证：重载 + 逐节点检查
const w2 = mod.createWorld({ actor: 'verify' })
const lr2 = w2.load(LOG)
const checksumSame = w2.checksum() === w.checksum()
let missingEntity = 0, bodyMismatch = 0, blobMissing = 0, noParent = 0, noSeq = 0
for (const p of plan) {
  const e = w2.get(p.id)
  if (!e) { missingEntity++; continue }
  if (e.body_hash !== p.bodyHash) bodyMismatch++
  const bp = path.join(BLOBDIR, p.bodyHash + '.txt')
  if (!fs.existsSync(bp)) { blobMissing++; continue }
  const txt = fs.readFileSync(bp, 'utf8')
  if (sha(txt) !== p.bodyHash || txt !== p.node.ownText) bodyMismatch++
  const n = p.node
  if (n.parentIdx >= 0) {
    const pe = w2.get(plan[n.parentIdx].id)
    if (!(pe.links || []).some(l => String(l.to) === p.id && l.kind === 'contains')) noParent++
  }
  if (n.idx + 1 < plan.length) {
    if (!(e.links || []).some(l => String(l.to) === plan[n.idx + 1].id && l.kind === 'succeeds')) noSeq++
  }
}
// old untouched entities
const all2 = w2.list()
const totalBytes = plan.reduce((s, p) => s + Buffer.byteLength(p.node.ownText, 'utf8'), 0)
const lineSum = plan.reduce((s, p) => s + p.node.ownRanges.reduce((a, [x, y]) => a + (y - x), 0), 0)
console.log(JSON.stringify({
  mode: MODE, version: w2.worldVersion(), entities: all2.length, links: all2.reduce((s, e) => s + (e.links || []).length, 0),
  nodes: plan.length, created, updated, already, linksAdded,
  reloadOk: lr2.ok, checksumSame,
  missingEntity, bodyMismatch, blobMissing, noParent, noSeq,
  lineSum, treeTotalLines: tree.total, totalBytes, mdBytes: Buffer.byteLength(mdText, 'utf8'),
  mdSha,
}))
if (missingEntity || bodyMismatch || blobMissing || noParent || noSeq || !checksumSame || lineSum !== tree.total) process.exitCode = 2
