// 文档树解析器（2026-12-21 · 存储改造）
// 契约：一份 md 文本 → 节点树（先序）。每行只属一个节点（own 正文不含子节点区间），
//       不重不漏的判据 = 行覆盖率 100% + 区间不重叠。
// 认节点：① ATX #..######；② 行首且非代码围栏内的结构性编号/编号类条目：
//   第N层/第N部分、补：…、𝒜IV/𝒜M、𝒟人/𝒟态/𝒟扩13…、𝒯02/𝒯02·附/𝒯总、𝒮elf03…、𝒫总、
//   以及层级数字 1.2.3 这类（只认带点的；「1. 扫描」这类列表项归上一节点，不当节点）。
// 认不出的行归上一节点或文档根（前言）——不许丢。
export function parseDocTree(text) {
  const rawSrc = String(text ?? '')
  const hadBOM = rawSrc.charCodeAt(0) === 0xFEFF
  const src = hadBOM ? rawSrc.slice(1) : rawSrc
  const hasCRLF = /\r\n/.test(src)
  const hasLFOnly = /(^|[^\r])\n/.test(src)
  const eol = hasCRLF ? '\r\n' : '\n'
  const trailingNewline = /\r?\n$/.test(src)
  const meta = { hadBOM, hasCRLF, hasLFOnly, mixedEol: hasCRLF && hasLFOnly, eol, trailingNewline }
  const raw = src.split(/\r?\n/)
  const lines = raw.length && raw[raw.length - 1] === '' ? raw.slice(0, -1) : raw
  const total = lines.length
  const flat = [] // 先序节点（扫描顺序）
  const atxStack = []
  let fence = false
  for (let i = 0; i < total; i++) {
    const l = lines[i]
    if (/^\s*```/.test(l)) { fence = !fence; continue }
    if (fence) continue
    const m = /^(#{1,6})\s+(.*)$/.exec(l)
    if (m) {
      const level = m[1].length
      while (atxStack.length && atxStack[atxStack.length - 1].level >= level) atxStack.pop()
      const nd = { line: i + 1, level, kind: 'atx', title: m[2].trim() }
      flat.push(nd)
      atxStack.push(nd)
      continue
    }
    let isInline = false
    if (/^第(?:零|[一二三四五六七八九十百]+|[0-9]+(?:\.[0-9]+)?)层/.test(l)) isInline = true
    else if (/^第[零一二三四五六七八九十百0-9]+部分/.test(l)) isInline = true
    else if (/^补[：:，,]/.test(l)) isInline = true
    else if (/^𝒜(?:[IVXLCDM]+|[A-Z])(?=\s|$)/u.test(l)) isInline = true
    else if (/^𝒟(?:核|人|动|律|态|痛|路|根|印|防|扩\d+)(?=\s|$)/u.test(l)) isInline = true
    else if (/^𝒯(?:\d+|总)(?=\s|·|：|:|$)/u.test(l)) isInline = true
    else if (/^𝒮elf\d+/u.test(l)) isInline = true
    else if (/^𝒫总/.test(l)) isInline = true
    else if (/^\d+(?:\.\d+)+[\s、.．]/.test(l)) isInline = true
    if (isInline) {
      // 行首编号条目与它所在层的 ATX 标题同级（兄弟），不是上一节的子节：
      // 例：## 𝒜III 信息降维 之后的 𝒜IV 七公理 是 𝒜III 的兄弟，不是它的孩子。
      const level = atxStack.length ? atxStack[atxStack.length - 1].level : 1
      flat.push({ line: i + 1, level, kind: 'inline', title: l.trim() })
    }
  }
  // 树：用 level 栈挂父子
  const root = { idx: -1, level: 0, kind: 'root', title: '（文档根）', line: 1, children: [] }
  const st = [root]
  for (let i = 0; i < flat.length; i++) {
    const nd = flat[i]
    while (st.length > 1 && st[st.length - 1].level >= nd.level) st.pop()
    nd.idx = i
    nd.parentIdx = st[st.length - 1].idx
    nd.children = []
    st[st.length - 1].children.push(nd)
    st.push(nd)
  }
  // 区间与 own 行
  const nodes = flat
  for (let i = 0; i < nodes.length; i++) {
    const nd = nodes[i]
    let end = total + 1
    for (let j = i + 1; j < nodes.length; j++) {
      if (nodes[j].level <= nd.level) { end = nodes[j].line; break }
    }
    nd.endLine = end
  }
  const owner = new Array(total + 1).fill(-1)
  for (const nd of nodes) {
    const ranges = []
    let cur = nd.line
    for (const ch of nd.children) {
      if (cur < ch.line) ranges.push([cur, ch.line])
      cur = ch.endLine
    }
    if (cur < nd.endLine) ranges.push([cur, nd.endLine])
    nd.ownRanges = ranges
    nd.ownText = ranges.map(([a, b]) => lines.slice(a - 1, b - 1).join('\n')).join('\n')
    for (const [a, b] of ranges) for (let k = a; k < b; k++) {
      if (owner[k] !== -1) nd.__overlap = (nd.__overlap || []).concat(k)
      owner[k] = nd.idx
    }
  }
  const unassigned = []
  for (let k = 1; k <= total; k++) if (owner[k] === -1) unassigned.push(k)
  const overlaps = nodes.filter((n) => n.__overlap && n.__overlap.length).map((n) => ({ idx: n.idx, line: n.line, title: n.title.slice(0, 40), 重: n.__overlap.slice(0, 10) }))
  for (const nd of nodes) delete nd.__overlap
  return {
    lines, total, meta,
    root,
    nodes,
    owner,
    coverage: { assigned: owner.slice(1).filter((x) => x !== -1).length, total, unassigned: unassigned.slice(0, 20), unassignedCount: unassigned.length, overlaps },
    ok: unassigned.length === 0 && overlaps.length === 0,
  }
}

// 回拼：用解析结果重建全文（含 BOM / EOL / 尾换行）——保真判据 = sha256(回拼) == sha256(源)
export function reassembleDoc(tree) {
  const m = (tree && tree.meta) || { hadBOM: false, eol: '\n', trailingNewline: true }
  const s = tree.lines.join(m.eol) + (m.trailingNewline ? m.eol : '')
  return (m.hadBOM ? '\uFEFF' : '') + s
}

// 取标题的短名（给 id/显示用）
export function shortTitle(title) {
  return String(title || '').replace(/^#+\s*/, '').replace(/[，,。.、：:；;｜|/\\\[\]【】()（）\s]+/g, '·').replace(/·+/g, '·').replace(/^·|·$/g, '').slice(0, 28)
}
