// chunk 口径：存储单位，不是拓扑单位（07 §六·补三 L144–152）
// 切分按坐标网格（可确定性重算），跨块实体归主块，其余块只存引用。
// 纯函数，不持有状态 —— 世界怎么加载/卸载由调用方决定。

export const CHUNK = 64          // 每块边长（整数格）。改它不改变实体，只改变归属。

const mustInt = (v, what) => {
  if (!Number.isInteger(v)) throw new Error(`${what} 必须是整数格，收到 ${v}`)
  return v
}

export function chunkOfPoint(x, y, z) {
  mustInt(x, 'x'); mustInt(y, 'y'); mustInt(z, 'z')
  // 负数也要落进正确的块：用 floor，不能用 trunc（trunc 会把 -1 和 0 并进同一块）
  return [Math.floor(x / CHUNK), Math.floor(y / CHUNK), Math.floor(z / CHUNK)]
}

const chunkKey = (cx, cy, cz) => `${cx},${cy},${cz}`
const parseChunkKey = (k) => k.split(',').map(Number)

// bbox = [minX, minY, minZ, w, h, d]，右下角闭区间
export function chunksOfBbox(bbox) {
  const [x, y, z, w, h, d] = bbox.map((n, i) => mustInt(n, 'bbox[' + i + ']'))
  if (w <= 0 || h <= 0 || d <= 0) throw new Error('bbox 的宽高深必须为正：' + bbox.join(','))
  const a = chunkOfPoint(x, y, z)
  // 右边界取 max-1：一块 64 格的方块刚好不跨进下一块
  const b = chunkOfPoint(x + w - 1, y + h - 1, z + d - 1)
  const out = []
  for (let cx = a[0]; cx <= b[0]; cx++)
    for (let cy = a[1]; cy <= b[1]; cy++)
      for (let cz = a[2]; cz <= b[2]; cz++) out.push(chunkKey(cx, cy, cz))
  return out
}

// 主块 = 包围盒最小角所在块（「最小编号规则」）。跨块实体只在这里"住"。
export const mainChunkOf = (e) => chunksOfBbox(e.bbox)[0]

// 建索引：实体 → 块。返回 { main: Map<key,Set<id>>, refs: Map<key,Map<id,1>>, owners: Map<id,key> }
export function buildIndex(entities) {
  const main = new Map()
  const refs = new Map()
  const owners = new Map()
  for (const e of entities) {
    if (e.removed) continue
    const keys = chunksOfBbox(e.bbox)
    const home = keys[0]
    owners.set(e.id, home)
    if (!main.has(home)) main.set(home, new Set())
    main.get(home).add(e.id)
    for (let i = 1; i < keys.length; i++) {
      if (!refs.has(keys[i])) refs.set(keys[i], new Map())
      refs.get(keys[i]).set(e.id, 1)
    }
  }
  // 【输出顺序必须与输入顺序无关】
  // Map 的迭代顺序 = 插入顺序，实体换个顺序进来，块顺序就变了。
  // 渲染层和 checksum 都吃这个顺序，所以在这里一次性排好。
  const sortKeys = (m) => new Map([...m.keys()].sort().map((k) => [k, m.get(k)]))
  return { main: sortKeys(main), refs: sortKeys(refs), owners }
}

// 一个块里能查到什么：自己住的 + 别人跨进来的引用
export function chunkMembers(index, key) {
  return {
    own: [...(index.main.get(key) || [])].sort(),
    refs: [...(index.refs.get(key) || new Map()).keys()].sort(),
  }
}

// 卸载一块：只有"住在这里"的实体算移出可视集，跨块引用要留着（它本体在别处）
export function unloadChunk(index, key) {
  return { own: [...(index.main.get(key) || [])], refsAt: [...(index.refs.get(key) || new Map()).keys()] }
}
