// 文档入库核心（2026-12-21 · 典藏）：文档根→节点树（contains/succeeds）+ own 正文 blob
// 重导入：按 来源行起点 认领；移动的节按 body_hash 认回；删节标的 文档已删；新增节用稳定 id（标题路径 hash）。
// 由插件底窄写口 docImport 调用；本模块只改传入的 world 对象，不直接 load/save。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { parseDocTree, shortTitle } from './doc-tree.mjs'

const cleanTag = (s) => String(s).replace(/[\r\n]+/g, ' ').replace(/,/g, '，').replace(/\|/g, '｜').trim()
const shortIdPart = (title) => shortTitle(title).replace(/[^\u4e00-\u9fffA-Za-z0-9·𝒜𝒟𝒯ℳ𝒮ℬ𝒢𝒩𝒫ℰ𝕄₀-₉]/gu, '').slice(0, 22) || 'node'
const srcTagOf = (e, name) => (e.tags || []).map(String).find(t => t.startsWith('来源:' + name + ':') || t.startsWith('来源：' + name + ':'))
const isDocRoot = (e) => (e.tags || []).map(String).includes('文档根')
const linkSetKey = (links) => [...new Set((links || []).map(l => String(l.to ?? l[0]) + '|' + String(l.kind ?? '')))].sort().join(';')

export async function importDoc({ world, dir, file, blobDir, actor = '典藏' }) {
  const name = String(file || '').trim()
  if (!name) return { ok: false, error: '要给 文件（世界目录下的 md 文件名）' }
  const mdPath = path.join(dir, name)
  if (!fs.existsSync(mdPath)) return { ok: false, error: '找不到文件：' + mdPath }
  const mdRaw = fs.readFileSync(mdPath, 'utf8')
  const mdText = mdRaw.replace(/^\uFEFF/, '')
  const mdSha = crypto.createHash('sha256').update(Buffer.from(mdText, 'utf8')).digest('hex')
  const tree = parseDocTree(mdText)
  if (!tree.ok) return { ok: false, error: '解析覆盖不通过', coverage: tree.coverage }
  const slug = name.replace(/\.md$/i, '').replace(/[^\u4e00-\u9fffA-Za-z0-9]+/g, '·').replace(/^·|·$/g, '').slice(0, 28)
  fs.mkdirSync(blobDir, { recursive: true })
  const putBlob = (text) => {
    const buf = Buffer.from(text, 'utf8'); const h = crypto.createHash('sha256').update(buf).digest('hex')
    const p = path.join(blobDir, h + '.txt')
    if (!fs.existsSync(p)) fs.writeFileSync(p, buf)
    return h
  }
  const all = world.list() || []
  const docEnts = all.filter((e) => e && !e.removed && (
    srcTagOf(e, name) || (e.tags || []).map(String).includes('源文件:' + name)
    || (isDocRoot(e) && String(e.id) === '卷·' + slug)
  ))
  const existingRoot = docEnts.find((e) => isDocRoot(e)) || null
  const byStart = new Map()
  for (const e of docEnts) {
    const tag = srcTagOf(e, name); if (!tag) continue
    const m = /:(\d+)(?:-(\d+))?$/.exec(tag); if (!m) continue
    const st = Number(m[1]); if (!byStart.has(st)) byStart.set(st, []); byStart.get(st).push(e)
  }
  const byHash = new Map()
  for (const e of docEnts) { if (!e.body_hash) continue; if (!byHash.has(e.body_hash)) byHash.set(e.body_hash, []); byHash.get(e.body_hash).push(e) }
  const idSet = new Set(all.map(e => String(e.id)))
  const used = new Set()
  const titlePathOf = (idx) => {
    const parts = []; let i = idx
    while (i >= 0 && i < tree.nodes.length) { parts.unshift(String(tree.nodes[i].title || '')); i = tree.nodes[i].parentIdx }
    return parts.join(' / ')
  }
  const plan = []
  let created = 0, moved = 0
  for (const n of tree.nodes) {
    const isRoot = n.idx === 0
    const ownHash = putBlob(n.ownText)
    let e = null, method = 'line'
    if (isRoot && existingRoot) { e = existingRoot; method = 'root' }
    else {
      // 【稳定认领顺序】①正文完全相同（移动）→ ②同起点且标题兼容（改标题）→ ③同标题（移动+可能改名）→ 新建
      const hc = (byHash.get(ownHash) || []).filter(x => !used.has(String(x.id)) && !isDocRoot(x))
      if (hc.length) {
        e = hc[0]
        const oldTag = srcTagOf(e, name)
        const sm = oldTag && /:(\d+)(?:-\d+)?$/.exec(oldTag)
        if (sm && Number(sm[1]) === n.line) method = 'line'
        else { method = 'same-body'; moved++ }
      }
      else {
        const newHead = String(n.title || '').replace(/^#+\s*/, '').trim()
        const oldHead = (x) => { try { const t = fs.readFileSync(path.join(blobDir, String(x.body_hash) + '.txt'), 'utf8').split(/\r?\n/)[0] || ''; return t.replace(/^#+\s*/, '').trim() } catch (error) { return '' } }
        const sameLine = (byStart.get(n.line) || []).filter(x => !used.has(String(x.id)) && !isDocRoot(x))
        const compat = (oh) => oh === newHead || (oh && newHead && (oh.startsWith(newHead) || newHead.startsWith(oh)))
        const lc = sameLine.find(x => compat(oldHead(x)))
        if (lc) { e = lc; method = oldHead(lc) === newHead ? 'line' : 'renamed' }
        else {
          const tc = docEnts.find(x => !used.has(String(x.id)) && !isDocRoot(x) && oldHead(x) === newHead)
          if (tc) { e = tc; method = 'moved-title'; moved++ }
        }
      }
    }
    if (!e) {
      let nid
      if (isRoot) nid = '卷·' + slug
      else {
        const key = crypto.createHash('sha1').update(titlePathOf(n.idx)).digest('hex').slice(0, 10)
        nid = '节·' + slug + '·' + key
      }
      while (idSet.has(nid)) nid += '·' + (Math.floor(Math.random() * 900) + 100)
      idSet.add(nid)
      const tags = isRoot
        ? [cleanTag(shortTitle(n.title)), '文档根', '文档树', '节数:' + tree.nodes.length, '行数:' + tree.total,
            '原文哈希:' + mdSha, '源文件:' + name, '来源:' + name + ':1-' + Math.max(1, n.endLine - 1), '建·典藏·2026-12-21']
        : [cleanTag(shortTitle(n.title)), '文档树节点', '来源:' + name + ':' + n.line + '-' + (n.endLine - 1), '建·典藏·2026-12-21']
      const bbox = [9400 + (created % 40) * 4, 0, 300 + Math.floor(created / 40) * 4, 2, 2, 2]
      const r = world.add({ id: nid, type: isRoot ? 'note' : 'section', bbox, material: 47, anchored: true, tags: tags.map(cleanTag), links: [] })
      if (!r || r.success !== true) return { ok: false, error: 'add failed ' + nid, detail: r }
      e = world.get(nid); created++; method = isRoot ? 'new-root' : 'added'
    }
    used.add(String(e.id))
    plan.push({ node: n, id: String(e.id), bodyHash: ownHash, isNew: method === 'added' || method === 'new-root', method })
  }
  const deletedEnts = docEnts.filter((e) => !used.has(String(e.id)) && !isDocRoot(e))
  // 链接重建：只清文档内 contains/succeeds（其它 ref/derives/链· 不动）；再按新树加
  const docIds = new Set([...plan.map(p => p.id), ...deletedEnts.map(e => String(e.id))])
  const finalLinks = new Map()
  for (const id of docIds) {
    const e = world.get(id); if (!e) continue
    finalLinks.set(id, (e.links || []).filter(l => !(String(l.kind) === 'contains' || String(l.kind) === 'succeeds')))
  }
  const addWant = (from, to, kind) => {
    const arr = finalLinks.get(from) || []
    if (!arr.some(l => String(l.to ?? l[0]) === String(to) && String(l.kind) === String(kind))) arr.push({ to, kind })
    finalLinks.set(from, arr)
  }
  for (const p of plan) {
    const n = p.node
    if (n.parentIdx >= 0) addWant(plan[n.parentIdx].id, p.id, 'contains')
    else if (n.idx !== 0) addWant(plan[0].id, p.id, 'contains')
    if (n.idx + 1 < plan.length) addWant(p.id, plan[n.idx + 1].id, 'succeeds')
  }
  // 逐实体更新：正文/标签（来源行 / 根元数据 / 旧验降级 / 删标） / 链接
  let updated = 0, 旧验降级 = 0
  const updOne = (id, patch) => {
    if (!Object.keys(patch).length) return { ok: true }
    const r = world.update(String(id), patch)
    if (!r || r.success !== true) throw new Error('update failed ' + id + ': ' + JSON.stringify(r).slice(0, 200))
    updated++
    return r
  }
  try {
    for (const p of plan) {
      const e = world.get(p.id); const n = p.node; const isRoot = n.idx === 0
      const patch = {}
      if (e.body_hash !== p.bodyHash) patch.body_hash = p.bodyHash
      let ts = (e.tags || []).map(String)
      let changed = false
      const strip = (re) => { const before = ts.length; ts = ts.filter(t => !re.test(t)); if (ts.length !== before) changed = true }
      if (isRoot) {
        strip(/^(节数|行数|原文哈希|源文件|来源)[:：]/)
        for (const t of ['文档根', '文档树', '节数:' + tree.nodes.length, '行数:' + tree.total, '原文哈希:' + mdSha, '源文件:' + name, '来源:' + name + ':1-' + Math.max(1, n.endLine - 1)]) {
          if (!ts.includes(t)) { ts.push(t); changed = true }
        }
      } else {
        strip(new RegExp('^来源[:：]' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[:：]'))
        const nt = '来源:' + name + ':' + n.line + '-' + (n.endLine - 1)
        if (!ts.includes(nt)) { ts.push(nt); changed = true }
      }
      const bind = ts.find(t => /^验绑\s*[:：]\s*[0-9a-f]{64}\s*$/.test(t))
      const bindHash = bind ? bind.replace(/^验绑\s*[:：]\s*/, '').trim() : null
      if (ts.some(t => /^验:\d+\/\d+\/\d+\/\d+$/.test(t)) && bindHash !== String(p.bodyHash)) {
        ts = ts.map(t => (/^验:\d+\/\d+\/\d+\/\d+$/.test(t) ? '验(旧):' + t.slice(2) : t)).filter(t => !/^验绑\s*[:：]/.test(t))
        changed = true; 旧验降级++
      }
      if (changed) {
        const newKey = JSON.stringify([...new Set(ts.map(cleanTag))].sort())
        const oldKey = JSON.stringify([...new Set((e.tags || []).map(String))].sort())
        if (newKey !== oldKey) patch.tags = ts.map(cleanTag)
      }
      const fl = finalLinks.get(p.id) || []
      if (linkSetKey(fl) !== linkSetKey(e.links || [])) patch.links = fl
      updOne(p.id, patch)
    }
    for (const de of deletedEnts) {
      const id = String(de.id)
      const oldSrc = srcTagOf(de, name)
      let ts = (de.tags || []).map(String).map(t => (oldSrc && t === oldSrc ? t.replace(/^来源/, '旧来源') : t))
      if (!ts.includes('文档已删:' + name)) ts.push('文档已删:' + name)
      const patch = { tags: ts.map(cleanTag) }
      const fl = finalLinks.get(id) || []
      if (linkSetKey(fl) !== linkSetKey(de.links || [])) patch.links = fl
      updOne(id, patch)
    }
  } catch (error) {
    return { ok: false, error: String((error && error.message) || error) }
  }
  return {
    ok: true, file: name, mdSha, nodes: plan.length, created, updated, moved,
    deleted: deletedEnts.length, deletedIds: deletedEnts.map(e => String(e.id)).slice(0, 20),
    旧验降级, version: world.worldVersion(), rootId: plan[0].id,
    mapping: plan.slice(0, 30).map(p => ({ line: p.node.line, id: p.id, how: p.method })),
  }
}
