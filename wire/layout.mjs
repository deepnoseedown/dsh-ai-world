// 布局解冲突：抽取器用哈希落格，实体一多必然撞格（实测 1054 个撞 35 个）。
// 这里做一次确定性的"线性试探"：按 id 排序后依次落位，撞了就往后找第一个空格。
// 为什么要排序：不排序的话结果依赖输入顺序，checksum 就不稳了。

const probeKey = (x, y, z) => `${x},${y},${z}`

export function resolveLayout(entities, opts = {}) {
  const maxProbe = opts.maxProbe || 100000
  const occupied = new Set()

  // 先按 id 排 —— 这是"结果与输入顺序无关"的唯一保证
  const order = [...entities].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const out = []

  for (const e of order) {
    const [x, y, z, w, h, d] = e.bbox
    let nx = x
    let nz = z
    let tried = 0
    // 只沿 +x 线性试探；x 走完一轮再 +z。步长 1 格，保证不跳格。
    while (occupied.has(probeKey(nx, y, nz))) {
      nx += 1
      if (nx > x + 4096) { nx = x; nz += 1 }
      if (++tried > maxProbe) throw new Error('布局解冲突失败：' + e.id)
    }
    occupied.add(probeKey(nx, y, nz))
    out.push(nx === x && nz === z ? e : { ...e, bbox: [nx, y, nz, w, h, d] })
  }
  return out
}

// 只报数，不改任何东西 —— 给 ingest 做前后对比用
export function countCollisions(entities) {
  const seen = new Map()
  for (const e of entities) {
    if (e.removed) continue
    const k = e.bbox.slice(0, 3).join(',')
    seen.set(k, (seen.get(k) || 0) + 1)
  }
  let n = 0
  for (const c of seen.values()) if (c > 1) n += c - 1
  return n
}
