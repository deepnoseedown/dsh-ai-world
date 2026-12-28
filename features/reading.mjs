import { statSync, readdirSync, openSync, readSync, closeSync } from 'node:fs'
import { join, resolve, relative, isAbsolute } from 'node:path'

export const needs = ['defaultDir']

const WALK_N = 5000, WALK_MS = 800, READ_MAX = 8192, GREP_FILES = 200, GREP_HITS = 40, GREP_BYTES = 8192

const abs = (d, p) => (isAbsolute(String(p || '')) ? String(p) : resolve(String(d || process.cwd()), String(p || '')))
const rd = (f, off, len) => {
  const fd = openSync(f, 'r')
  try { const b = Buffer.allocUnsafe(len); const n = readSync(fd, b, 0, len, off); return b.subarray(0, n) } finally { closeSync(fd) }
}
const cut = (buf) => {
  const nl = buf.lastIndexOf(0x0a)
  if (nl > buf.length * 0.5) return { n: nl + 1, why: '行边界' }
  let i = buf.length, back = 0
  while (i > 0 && back < 4 && (buf[i - 1] & 0xc0) === 0x80) { i -= 1; back += 1 }
  if (i === 0) return { n: 0, why: '字节边界' }
  const lead = buf[i - 1]
  const need = lead < 0x80 ? 1 : (lead & 0xe0) === 0xc0 ? 2 : (lead & 0xf0) === 0xe0 ? 3 : (lead & 0xf8) === 0xf0 ? 4 : 1
  if (need === 1) return { n: buf.length, why: '未截断' }
  if (back + 1 >= need) {
    const end = i - 1 + need
    return { n: end, why: end === buf.length ? '未截断' : '字节边界' }
  }
  return { n: i - 1, why: '字节边界' }
}
function walk(root, maxDepth, onFile) {
  const t0 = Date.now()
  let n = 0, seen = 0, over = false, cutDeep = false
  const st = [{ d: root, lv: 0 }]
  while (st.length) {
    if (seen >= WALK_N || Date.now() - t0 > WALK_MS) { over = true; break }
    const { d, lv } = st.pop()
    let es = []
    try { es = readdirSync(d, { withFileTypes: true }) } catch (e) { continue }
    for (const e of es) {
      if (++seen >= WALK_N) { over = true; break }
      const fp = join(d, e.name)
      if (e.isDirectory()) { if (lv < maxDepth) st.push({ d: fp, lv: lv + 1 }); else { cutDeep = true; onFile(null, 'depth') } continue }
      n += 1
      onFile(fp)
    }
  }
  return { n, seen, ms: Date.now() - t0, over, cutDeep }
}

export function createFeature(host) {
  const 根 = () => { try { return String(host.defaultDir() || '') } catch (e) { return '' } }
  const P = (a) => abs(根(), a.路径)

  const 动作 = {
    async size(a) {
      const p = P(a)
      let st
      try { st = statSync(p) } catch (e) { return { ok: false, error: '路径不存在或读不到：' + p } }
      if (st.isFile()) {
        const head = rd(p, 0, Math.min(4096, st.size))
        const bin = head.includes(0)
        const samp = rd(p, 0, Math.min(65536, st.size))
        const lines = samp.toString('utf8').split('\n')
        const longest = lines.reduce((m, l) => Math.max(m, Buffer.byteLength(l)), 0)
        return {
          ok: true, 类型: '文件', 字节: st.size,
          ...(bin ? { 二进制: true, 提示: '疑似二进制：别用行号定位' } : {
            行数: st.size <= 65536 ? lines.length : '至少 ' + lines.length + '（只数了前 64KB）',
            最长行字节: st.size <= 65536 ? longest : '至少 ' + longest + '（只看了前 64KB）',
            ...(longest > 2000 ? { 警告: '有超长行，按行游标不稳，用字节偏移' } : {}),
          }),
        }
      }
      const dep = Number(a.深度) > 0 ? Math.floor(Number(a.深度)) : 3
      const top = []
      const w = walk(p, dep, (fp) => {
        if (!fp) return
        let s
        try { s = statSync(fp) } catch (e) { return }
        top.push({ 文件: relative(p, fp), 字节: s.size })
      })
      top.sort((x, y) => y.字节 - x.字节)
      const 总量 = top.reduce((n, t) => n + t.字节, 0)
      return {
        ok: true, 类型: '目录', 文件数: w.n, 字节: 总量,
        ...(w.over ? { 至少这么大: true, 说明: '到预算上限就停了，实际更大' } : {}),
        ...(w.cutDeep && !w.over ? { 深度截断: true, 深度上限: dep, 说明: '只数到第 ' + dep + ' 层，更深的没算' } : {}),
        最大三个: top.slice(0, 3),
        耗时毫秒: w.ms, 扫过条目: w.seen,
        判读: 总量 > 200000 ? '别整树读：用 动作=grep 定位，或 动作=read 开窗口' : '量不大，可直接窗口读',
      }
    },

    async read(a) {
      const p = P(a)
      let st
      try { st = statSync(p) } catch (e) { return { ok: false, error: '文件不存在或读不到：' + p } }
      const from = Math.max(0, Math.floor(Number(a.起始字节) || 0))
      const cap = Math.max(256, Math.min(256 * 1024, Math.floor(Number(a.最大字节) || READ_MAX)))
      const rest = Math.max(0, st.size - from)
      if (!rest) return { ok: true, 字节: st.size, 已到末尾: true, 续读游标: null }
      const buf = rd(p, from, Math.min(cap, rest))
      const c = buf.length < rest ? cut(buf) : { n: buf.length, why: '到文件末尾' }
      const end = from + c.n
      return {
        ok: true, 文件: p, 文本: buf.subarray(0, c.n).toString('utf8'),
        本次字节: c.n, 总字节: st.size, 已读区间: [from, end - 1],
        续读游标: end < st.size ? end : null, 剩余字节: Math.max(0, st.size - end), 截断因: c.why,
        ...(end < st.size ? { 注: '还有 ' + (st.size - end) + ' 字节；把 续读游标 传给 起始字节' } : {}),
      }
    },

    async grep(a) {
      const p = P(a)
      const needle = String(a.匹配 || '')
      if (!needle) return { ok: false, error: '动作=grep 需要 匹配（子串）' }
      const cap = Math.min(200, Math.max(1, Math.floor(Number(a.最大命中) || GREP_HITS)))
      const t0 = Date.now()
      const hits = []
      let files = 0, out = 0, stopped = false, skippedBig = 0, skippedBin = 0, cutDeep = 0, usedDepth = 3
      const one = (fp, name) => {
        if (hits.length >= cap || out >= GREP_BYTES || files >= GREP_FILES) { stopped = true; return }
        let s
        try { s = statSync(fp) } catch (e) { return }
        if (s.size > 4 * 1024 * 1024) { skippedBig += 1; return }
        files += 1
        let buf
        try { buf = rd(fp, 0, Math.min(s.size, 512 * 1024)) } catch (e) { return }
        if (buf.includes(0)) { skippedBin += 1; return }
        const ls = buf.toString('utf8').split('\n')
        for (let i = 0; i < ls.length; i += 1) {
          if (!ls[i].includes(needle)) continue
          const frag = ls[i].slice(0, 200)
          hits.push({ 文件: name, 行: i + 1, 摘: frag })
          out += Buffer.byteLength(frag)
          if (hits.length >= cap || out >= GREP_BYTES) { stopped = true; return }
        }
      }
      let st
      try { st = statSync(p) } catch (e) { return { ok: false, error: '路径不存在：' + p } }
      if (st.isFile()) one(p, p)
      else {
        const dep = Number(a.深度) > 0 ? Math.floor(Number(a.深度)) : 3
        usedDepth = dep
        walk(p, dep, (fp, kind) => {
          if (kind === 'depth') { cutDeep += 1; return }
          if (!stopped) one(fp, relative(p, fp))
        })
      }
      return {
        ok: true, 命中数: hits.length, 命中: hits, 扫过文件: files,
        ...(stopped ? { 提前停: true, 说明: '到上限（文件/命中/字节）就停了，可能还有' } : {}),
        ...(skippedBig ? { 跳过大文件: skippedBig, 说明: '>4MB 的文件整份没搜，里面可能有命中' } : {}),
        ...(skippedBin ? { 跳过二进制: skippedBin } : {}),
        ...(cutDeep ? { 深度截断: true, 深度上限: usedDepth } : {}),
        耗时毫秒: Date.now() - t0,
        下一步: '拿 文件+行 去 动作=read 开窗口（或用字节偏移），别整文件读',
      }
    },
  }

  return {
    version: 3,
    tools: [{
      name: 'sf_read',
      description:
        'Cost-aware reader, one tool three actions. 动作=size: report cost before reading (file count / bytes / top-3 largest; '
        + 'or bytes / lines / longest line / binary). 动作=read: bounded window, returns a BYTE-offset cursor. '
        + '动作=grep: bounded locate (200 files / 40 hits / 8KB) — find WHERE to read instead of reading a tree. '
        + 'All bounded and honest about stopping early. Why: what you read stays in context and is re-carried every later turn.',
      parameters: {
        type: 'object',
        properties: {
          动作: { type: 'string', enum: ['size', 'read', 'grep'] },
          路径: { type: 'string' },
          深度: { type: 'number' },
          起始字节: { type: 'number' },
          最大字节: { type: 'number' },
          匹配: { type: 'string' },
          最大命中: { type: 'number' },
        },
        required: ['动作', '路径'],
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const fn = 动作[String(a.动作 || '')]
        if (!fn) return { ok: false, error: '动作 只能是 size / read / grep' }
        return fn(a)
      },
    }],
  }
}
