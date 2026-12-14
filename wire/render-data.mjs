// L1 顶点数据：实体 → 线框立方体（8 角 + 12 边）+ 链 + 中心点。纯函数，不碰 GL，Node 里可测。
// 依据（render 报告）：v1 用 gl.POINTS + 1px gl.LINES，加性混合、不写深度
//   ⟹ 顺序无关 ⟹ 永不排序。颜色走 HDR，靠亮度过 bloom 门槛，不靠线宽。

// 实体中心（格坐标 → 世界坐标由调用方乘 CELL，这里只出格）
export const centerOf = (e) => [e.bbox[0] + e.bbox[3] * 0.5, e.bbox[1] + e.bbox[4] * 0.5, e.bbox[2] + e.bbox[5] * 0.5]

// 【墓碑画不画：现在的答案是"不画"】2026-12-11 第9任曾想"尸体也显示"，查到两条硬事实后撤回：
//   ① `wire/test/m6.mjs` L37 冻结断言「删掉的不画点」；② 调用方 `gl.mjs` 传进来的是 live 集合，
//   在这里加尸体也不会生效。要改就是改设计（连带改 m6），不是顺手能做的事。
const 渲染集 = (entities) => entities
  .filter((e) => e && !e.removed && Array.isArray(e.bbox) && e.bbox.length >= 6)
  .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))

// 材质号 → RGB。只为了让不同的东西看起来不同，不是最终美术。
function hueOf(m) {
  const h = ((m | 0) * 47) % 360
  return hslToRgb(h / 360, 0.62, 0.56)
}
function hslToRgb(h, s, l) {
  const f = (n) => {
    const k = (n + h * 12) % 12
    const a = s * Math.min(l, 1 - l)
    return l - a * Math.max(-1, Math.min(k - 3, Math.min(9 - k, 1)))
  }
  return [f(0), f(8), f(4)]
}

// 点：每实体 6 个 float（xyz + rgb）。亮度 = 版本越高越亮（旧知识暗、新知识亮）
export function buildPoints(entities) {
  const live = 渲染集(entities)
  const out = new Float32Array(live.length * 6)
  let o = 0
  for (const e of live) {
    const [x, y, z] = centerOf(e)
    const [r, g, b] = hueOf(e.material ?? 1)
    const k = 0.55 + Math.min(e.version || 1, 8) * 0.06    // 0.61 ~ 1.03
    out[o++] = x; out[o++] = y; out[o++] = z
    out[o++] = r * k; out[o++] = g * k; out[o++] = b * k
  }
  return { data: out, count: live.length }
}

// 线：每条链 6 个 float（两端 xyz），颜色由调用方按统一色给（见下）
// 悬空链直接跳过 —— 抽取器不生成，但外部写入可能有。
export function buildLines(entities, opts = {}) {
  return buildLinks(entities)
}

// 链：和 buildLines 同一份数据，单独一个名字是为了让 gl 能把「立方体边」和「链」
// 用同一个 program 分两次画、给两个颜色。只产链的线段，不产几何。
export function buildLinks(entities) {
  const live = entities.filter((e) => !e.removed)
  const byId = new Map(live.map((e) => [e.id, e]))
  const segs = []
  for (const e of live.slice().sort((a, b) => (a.id < b.id ? -1 : 1))) {
    for (const l of e.links || []) {
      const to = l.to ?? l[0]
      const t = byId.get(String(to))
      if (!t) continue                                  // 悬空：不画，由检查器去报
      const a = centerOf(e), b = centerOf(t)
      segs.push(a[0], a[1], a[2], b[0], b[1], b[2])
    }
  }
  return { data: new Float32Array(segs), count: segs.length / 6 }
}

// ---------------------------------------------------------------- 立方体
// 一个实体 = 8 个角 + 12 条边，没有面（A 契约 geometry 的三件里 faces 留空）。
// 角编号 i = dx + 2*dy + 4*dz，dx/dy/dz 表示「是否在 +X/+Y/+Z 那一侧」。
// 边 = 编号只差一位的两个角（三位各一组、每组 4 条）⟹ 恰好 12 条，不多不少。
export const CUBE_CORNERS = 8
export const CUBE_EDGES = 12
const EDGE_PAIRS = []
for (let bit = 0; bit < 3; bit++) {
  for (let i = 0; i < CUBE_CORNERS; i++) if (!(i & (1 << bit))) EDGE_PAIRS.push(i, i | (1 << bit))
}
// 角点比中心点亮的倍率：同样的 hue，但亮到能看清「这是个体」。
// 加性混合下亮度就是存在感，所以乘在颜色上，不改位置。
const CORNER_BOOST = 1.35
// 顺序必须确定：实体按 id 排，角/边按上面的编号排。绝不吃输入顺序。
const idAsc = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

// 每个实体的 8 个角坐标（写入 out 的 o 处，每次 3 个 float）
function writeCorner(e, i, out, o) {
  const b = e.bbox
  const dx = i & 1, dy = (i >> 1) & 1, dz = (i >> 2) & 1
  out[o] = b[0] + dx * b[3]
  out[o + 1] = b[1] + dy * b[4]
  out[o + 2] = b[2] + dz * b[5]
}

// 立方体：角点带颜色（6 float/顶点），边带位置（3 float/顶点，每段 2 个顶点）。
// 颜色沿用 buildPoints 的 hueOf(material) 与「版本越高越亮」，只多乘一个 CORNER_BOOST，
// 这样同一个实体在中心点消失之后仍然「是同一种颜色的东西」。
export function buildCubes(entities) {
  const live = 渲染集(entities)
  const n = live.length
  const corners = new Float32Array(n * CUBE_CORNERS * 6)
  const edges = new Float32Array(n * CUBE_EDGES * 2 * 3)
  let co = 0, eo = 0
  for (const e of live) {
    const [r, g, b] = hueOf(e.material ?? 1)
    const k = (0.55 + Math.min(e.version || 1, 8) * 0.06) * CORNER_BOOST
    for (let i = 0; i < CUBE_CORNERS; i++) {
      writeCorner(e, i, corners, co)
      corners[co + 3] = r * k
      corners[co + 4] = g * k
      corners[co + 5] = b * k
      co += 6
    }
    for (let p = 0; p < EDGE_PAIRS.length; p += 2) {
      writeCorner(e, EDGE_PAIRS[p], edges, eo)
      writeCorner(e, EDGE_PAIRS[p + 1], edges, eo + 3)
      eo += 6                                      // 一段 = 两个顶点 = 6 个 float
    }
  }
  return {
    corners: { data: corners, count: n * CUBE_CORNERS },
    edges: { data: edges, count: n * CUBE_EDGES },
  }
}

// 选中/违反高亮：把这些实体的点染成指定色（不改原数据）
export function markEntities(points, entities, ids, rgb) {
  const want = new Set(ids)
  const live = 渲染集(entities)
  for (let i = 0; i < live.length; i++) {
    if (!want.has(live[i].id)) continue
    const o = i * 6 + 3
    points[o] = rgb[0]; points[o + 1] = rgb[1]; points[o + 2] = rgb[2]
  }
  return points
}

// 包围盒：给视锥剔除和相机取景用
export function boundsOfPoints(points, count) {
  if (!count) return null
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity
  for (let i = 0; i < count; i++) {
    const o = i * 6
    const x = points[o], y = points[o + 1], z = points[o + 2]
    if (x < x0) x0 = x; if (x > x1) x1 = x
    if (y < y0) y0 = y; if (y > y1) y1 = y
    if (z < z0) z0 = z; if (z > z1) z1 = z
  }
  return [x0, y0, z0, x1, y1, z1]
}
