// M9 验收：语义布局。不开浏览器、不依赖外部运行时。
// 判据：位置若与知识内容无关（哈希乱撒），街区就是装饰 ⟹ 进程必须非 0 退出。
// 每条判据都配反例：探针先在同一条判据上抓出一个已知的坏样本，才算"会报警"。
// 街区是二维铺开的（货架式网格），所以判据按"街区盒子"判：不重叠、间隙 ≥ 街宽、
// 阅读顺序 = 分区顺序，最后用整片大陆的宽深比判"是不是一片大陆而不是一根走廊"。
import { layoutBySemantics } from '../semantic-layout.mjs'

let pass = 0, fail = 0
const ok = (n, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${n}  ${extra}`) }
  else { fail++; console.log(`  FAIL ${n}  ${extra}`) }
}

// ---------------------------------------------------------------- 夹具
// bbox 故意全部落在同一格 (5,0,5)：这正是 proposal 要治的「哈希乱撒/撞格」现场，
// 同时它后面被当成"探针必须抓得住"的坏样本（重叠 / 带区间相交）。
const S = { A1: 3, B1: 4, C1: 2, X1: 5, Y1: 2, R1: 2, R2: 3 }
const mk = (file, id, s) => ({
  id, type: 'section', version: 1, vertices: [], edges: [], faces: [],
  file, tags: ['t', 'u'], material: 7, anchored: true, damaged: false,
  links: [], updated_at: 0, actor: 'm9',
  bbox: [5, 0, 5, s, s, s],
})
const ENT = [
  mk('alpha/a.md', 'A1', S.A1),
  mk('alpha/b.md', 'B1', S.B1),
  mk('alpha/c.md', 'C1', S.C1),
  mk('beta/x.md', 'X1', S.X1),
  mk('beta/y.md', 'Y1', S.Y1),
  mk('README.md', 'R1', S.R1),
  mk('SPEC.md', 'R2', S.R2),
]
const ids = (es) => es.map((e) => e.id).join(',')

// ---------------------------------------------------------------- 探针
const dirOf = (f) => {
  const p = String(f ?? '').replace(/\\/g, '/').split('/').filter(Boolean)
  return p.length >= 2 ? p[0] : 'root'
}
const byDir = (es) => {
  const m = new Map()
  for (const e of es) {
    const d = dirOf(e.file)
    if (!m.has(d)) m.set(d, [])
    m.get(d).push(e)
  }
  return m
}
const overlaps = (a, b) =>
  a.bbox[0] < b.bbox[0] + b.bbox[3] && b.bbox[0] < a.bbox[0] + a.bbox[3] &&
  a.bbox[2] < b.bbox[2] + b.bbox[5] && b.bbox[2] < a.bbox[2] + a.bbox[5]
const overlapPairs = (es) => {
  const hits = []
  for (let i = 0; i < es.length; i++) for (let j = i + 1; j < es.length; j++) if (overlaps(es[i], es[j])) hits.push(ids([es[i], es[j]]))
  return hits
}
// 街区探针（二维）：一个街区的包围盒 = 它全部实体的并集。
// 一个探针判三件事 —— 街区之间不重叠、分开的那根轴上空出 ≥ 街宽、摆放的阅读顺序。
// 为什么不再按 z 排"带"：二维铺开后同一排的街区 z 相同，用 z 排序会把它们当成
// 互相重叠的两条带（这正是旧判据在新布局上误报的原因）。
const boxOf = (es) => ({
  xmin: Math.min(...es.map((e) => e.bbox[0])),
  xmax: Math.max(...es.map((e) => e.bbox[0] + e.bbox[3])),
  zmin: Math.min(...es.map((e) => e.bbox[2])),
  zmax: Math.max(...es.map((e) => e.bbox[2] + e.bbox[5])),
})
// 两盒只在一根轴上分开（同排邻居只分 x、跨排只分 z），取分开那根轴上的空档。
// 两根轴都没分开时四项全为负，返回值也就为负 —— 重叠块自动落进「间隙 < 街宽」。
const gapOf = (a, b) => Math.max(
  b.xmin - a.xmax, a.xmin - b.xmax,
  b.zmin - a.zmax, a.zmin - b.zmax,
)
const districtProbe = (map, street) => {
  const boxes = [...map.keys()].map((n) => ({ n, ...boxOf(map.get(n)) }))
  const hits = []
  const gaps = []
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const g = gapOf(boxes[i], boxes[j])
      gaps.push({ pair: boxes[i].n + '/' + boxes[j].n, gap: g })
      if (g < 0) hits.push(boxes[i].n + '/' + boxes[j].n)
    }
  }
  // 阅读顺序：先上后下、先左后右（行 = z，列 = x）
  const order = [...boxes].sort((a, b) => (a.zmin - b.zmin) || (a.xmin - b.xmin)).map((b) => b.n)
  return { boxes, hits, gaps, order, tight: gaps.filter((x) => x.gap < street) }
}
// 街区内部仍必须按本街区 cell 对齐（行优先、不跳格）：x 与 z 都要落在格点上
  // 【cell 现在按街区疏密变】n 越少巷子越宽（n=1 → 10，n=8 → 4，n≥25 → 巷距下限）。
  //   所以对齐判据必须用"这个街区自己的 cell"，不能用一个全局值。
  const cellFor = (es, alley) => Math.max(...es.map((e) => e.bbox[3])) + Math.max(alley, Math.round(10 / Math.sqrt(es.length)))
  const misaligned = (map, alley) => {
    let bad = 0
    for (const es of map.values()) {
      const cell = cellFor(es, alley)
    const x0 = Math.min(...es.map((e) => e.bbox[0]))
    const z0 = Math.min(...es.map((e) => e.bbox[2]))
    for (const e of es) {
      if ((e.bbox[0] - x0) % cell !== 0 || (e.bbox[2] - z0) % cell !== 0) bad++
    }
  }
  return bad
}
const inBox = (e, b) =>
  e.bbox[0] >= b.xmin && e.bbox[0] + e.bbox[3] <= b.xmax &&
  e.bbox[2] >= b.zmin && e.bbox[2] + e.bbox[5] <= b.zmax
const rotated = (a, k) => a.slice(k).concat(a.slice(0, k))
const json = (r) => JSON.stringify(r)
const J = (es) => JSON.stringify(es)

// ---------------------------------------------------------------- [1] 街区 = 目录
console.log('[1] 分组：街区 = 目录（根目录文件 + 无 file 字段都归 root）')
const r = layoutBySemantics(ENT)
ok('3 个目录 → districts = 3', r.stats.districts === 3, `districts=${r.stats.districts}`)
ok('7 个实体全落位、不重不漏', JSON.stringify([...r.entities].map((e) => e.id).sort()) === JSON.stringify(ENT.map((e) => e.id).sort()), ids(r.entities))
ok('stats.blocks = 7', r.stats.blocks === 7, `blocks=${r.stats.blocks}`)
// 反例：全在同一目录 → 必须只剩 1 个街区（分组不是写死成 3）
const oneDir = layoutBySemantics(ENT.map((e) => ({ ...e, file: 'solo/' + e.id + '.md' })))
ok('反例：全在同一目录 → districts = 1', oneDir.stats.districts === 1, `districts=${oneDir.stats.districts}`)
// 反例：无 file 字段的实体归 root，不新开街区
const noFile = layoutBySemantics([{ ...ENT[0], file: undefined, id: 'A1' }, ENT[5]])
ok('反例：无 file → 归 root，districts 仍为 1', noFile.stats.districts === 1, `districts=${noFile.stats.districts}`)

// ---------------------------------------------------------------- [2] 二维铺开
console.log('[2] 街区二维铺开：同街区聚成一块，块与块不交、间隙 ≥ 街宽')
const dp = districtProbe(byDir(r.entities), r.stats.街宽)
ok('街区摆放顺序 = 目录名排序（先左后右、先上后下）', JSON.stringify(dp.order) === JSON.stringify(['alpha', 'beta', 'root']), dp.order.join(' | '))
ok('摆成 2 排（3 个街区 ÷ 每排 2 个），不是一条横带',
  dp.boxes.length === 3 && new Set(dp.boxes.map((b) => b.zmin)).size === 2,
  `rows=${new Set(dp.boxes.map((b) => b.zmin)).size} 街列=${r.stats.街列}`)
ok('街区内部所有落点按本街区 cell 对齐（行优先、不跳格）', misaligned(byDir(r.entities), r.stats.巷距) === 0, `bad=${misaligned(byDir(r.entities), r.stats.巷距)}`)
ok('街区之间零重叠', dp.hits.length === 0, dp.hits.join(' ') || '0 pair')
ok('相邻街区间隙 ≥ 街宽', dp.tight.length === 0, dp.gaps.map((g) => `${g.pair}=${g.gap}`).join(' '))
// 反例：拿未布局的实体（全挤在 (5,0,5)）喂同一个探针，必须报警
const bad = districtProbe(byDir(ENT), 6)
ok('反例：未布局实体 → 探针报街区重叠 + 间隙不足', bad.hits.length > 0 && bad.tight.length > 0, `hits=${bad.hits.length} tight=${bad.tight.length}`)

// ---------------------------------------------------------------- [3] 不重叠
console.log('[3] 没有任何两个实体矩形相交')
const hits = overlapPairs(r.entities)
ok('7 个实体两两不相交', hits.length === 0, hits.length ? hits.join(' ; ') : '0 pair')
// 反例：同一个相交检测，对未布局实体必须抓得到
const badHits = overlapPairs(ENT)
ok('反例：相交检测抓得到原始撞格', badHits.length > 0, `${badHits.length} pair`)
// 反例：把两个实体硬塞到同一格，检测仍要报
const forced = [{ ...r.entities[0], bbox: [0, 0, 0, 3, 3, 3] }, { ...r.entities[1], bbox: [0, 0, 0, 3, 3, 3] }]
ok('反例：重合的一对 → 检测报 1 对', overlapPairs(forced).length === 1, overlapPairs(forced).join(' '))

// ---------------------------------------------------------------- [4] 确定性
console.log('[4] 确定性：两次相同、打乱输入仍逐字节相同')
const a = json(layoutBySemantics(ENT))
const b = json(layoutBySemantics(ENT))
ok('同输入跑两次逐字节相同', a === b, `${a.length} vs ${b.length} 字节`)
const rev = json(layoutBySemantics([...ENT].reverse()))
const rot = json(layoutBySemantics(rotated(ENT, 3)))
ok('输入倒序 → 输出逐字节相同', rev === a)
ok('输入轮转 3 位 → 输出逐字节相同', rot === a)
// 反例：换一个参数必须换出不同的字节，否则上面的相等可能是因为输出根本不看参数
const other = json(layoutBySemantics(ENT, { 街宽: 0 }))
ok('反例：街宽 6→0 → 输出必须不同', other !== a)
// 反例：打乱的是"输入顺序"而不是内容，实体集合必须一份不多不少
ok('反例：倒序后实体集合不变', JSON.stringify(rotated(ENT, 3).map((e) => e.id).sort()) === JSON.stringify(ENT.map((e) => e.id).sort()))

// ---------------------------------------------------------------- [5] 整数 / s / y
console.log('[5] 坐标全整数、边长 s 一个没改、y 恒 0、入参没被改')
const ints = r.entities.every((e) => e.bbox.every((v) => Number.isInteger(v)))
ok('bbox 六个分量全是整数', ints)
ok('y 恒 0', r.entities.every((e) => e.bbox[1] === 0))
const sMap = new Map(ENT.map((e) => [e.id, e.bbox[3]]))
ok('每个实体的 s 原样带走', r.entities.every((e) => e.bbox[3] === sMap.get(e.id) && e.bbox[4] === e.bbox[3] && e.bbox[5] === e.bbox[3]))
const stripBbox = (e) => { const { bbox, ...rest } = e; return rest }
ok('非 bbox 字段一字未动', r.entities.every((e) => JSON.stringify(stripBbox(e)) === JSON.stringify(stripBbox(ENT.find((x) => x.id === e.id)))))
ok('入参数组的对象没被改（bbox 仍全在 (5,0,5)）', ENT.every((e) => JSON.stringify(e.bbox) === JSON.stringify([5, 0, 5, S[e.id], S[e.id], S[e.id]])))
ok('返回的是新数组、新对象', r.entities !== ENT && r.entities.every((e, i) => ENT.every((x) => x !== e)))
// 反例：把浮点参数塞进去，输出仍必须是整数格（不变量 1）
const floaty = layoutBySemantics(ENT, { cols: 2.4, 巷距: 1.5, 原点X: 10.7 })
ok('反例：浮点参数被收成整数格', floaty.entities.every((e) => e.bbox.every((v) => Number.isInteger(v))), `原点=${JSON.stringify(floaty.stats.原点)}`)

// ---------------------------------------------------------------- [6] 参数真的生效
console.log('[6] opts 生效：cols=2 必须把 alpha 的带抬高')
const alphaOf = (es) => es.filter((e) => dirOf(e.file) === 'alpha')
// 只看落点 z 的跨度：块自身的边长不算"带被抬高"，否则 1 行也报出 s 的差值
const span = (es) => { const zs = es.map((e) => e.bbox[2]); return Math.max(...zs) - Math.min(...zs) }
const w8 = span(alphaOf(layoutBySemantics(ENT, { cols: 8 }).entities))
const w2 = span(alphaOf(layoutBySemantics(ENT, { cols: 2 }).entities))
// 3 个实体 → 巷子 = max(2, round(10/√3)) = 6（疏密规则生效，不再固定 2）
const cellA = Math.max(S.A1, S.B1, S.C1) + Math.max(2, Math.round(10 / Math.sqrt(3)))
ok('cols=8（默认）alpha 只有 1 行，zspan = 0', w8 === 0, `zspan=${w8}`)
ok('cols=2 → 3 个实体 2 行，zspan = cell', w2 === cellA, `zspan=${w2} cell=${cellA}`)
ok('cols=2 的带比 cols=8 高', w2 > w8)
ok('stats.cols 回报生效值', layoutBySemantics(ENT, { cols: 2 }).stats.cols === 2)
// 反例：显式写 cols:8 必须与不传时逐字节相同（默认值不是另一个分支）
ok('反例：显式 cols:8 = 默认 cols', json(layoutBySemantics(ENT, { cols: 8 })) === a)
// 反例：原点参数真的被用上，且不是每带都归零
const org = layoutBySemantics(ENT, { 原点X: 100, 原点Z: 200 })
ok('反例：原点 (100,200) → min x/z 落在原点上', Math.min(...org.entities.map((e) => e.bbox[0])) === 100 && Math.min(...org.entities.map((e) => e.bbox[2])) === 200)

// ---------------------------------------------------------------- [7] 空 / 单
console.log('[7] 空输入与单实体：不崩，stats 合理')
const empty = layoutBySemantics([])
ok('空输入 → 0 实体', empty.entities.length === 0)
ok('空输入 stats 合理', empty.stats.districts === 0 && empty.stats.blocks === 0 && Number.isInteger(empty.stats.cell), JSON.stringify(empty.stats))
const solo = layoutBySemantics([{ ...ENT[0], id: 'SOLO', file: undefined }])
ok('单实体（无 file）→ 1 街区 1 落位', solo.stats.districts === 1 && solo.entities.length === 1 && solo.entities[0].bbox[1] === 0, JSON.stringify(solo.stats))
ok('单实体边长为 0 间距也不炸：s 不变、坐标整数', solo.entities[0].bbox[3] === S.A1 && solo.entities[0].bbox.every((v) => Number.isInteger(v)))
// 反例：单实体 + 空 opts 对象 / 不传 opts 都要一致
ok('反例：不传 opts 与传 {} 结果相同', json(layoutBySemantics([ENT[0]])) === json(layoutBySemantics([ENT[0]], {})))

// ---------------------------------------------------------------- [8] groups 显式分区
console.log('[8] opts.groups：只按它分区，横带顺序 = 键顺序')
const G = {
  公理: ['A1', 'B1'],
  实验记录: ['alpha/c.md'],
  杂: ['X1', 'Y1', 'R1', 'R2'],
}
const rg = layoutBySemantics(ENT, { groups: G })
ok('groups 覆盖全部 → 仍是 3 个街区', rg.stats.districts === 3, `districts=${rg.stats.districts}`)
const mapOfIds = (es, lists) => {
  const m = new Map()
  for (const [n, list] of Object.entries(lists)) m.set(n, es.filter((e) => list.includes(e.id)))
  return m
}
// G 用的是"相对路径前缀"写法；按 id 取街区盒子要另写一份（同一条分区，两种表达）
const GIDS = { 公理: ['A1', 'B1'], 实验记录: ['C1'], 杂: ['X1', 'Y1', 'R1', 'R2'] }
const gp = districtProbe(mapOfIds(rg.entities, GIDS), rg.stats.街宽)
ok('三个街区各自成块、互不重叠', gp.hits.length === 0, gp.hits.join(' ') || '0 pair')
ok('街区之间都空出 ≥ 街宽', gp.tight.length === 0, gp.gaps.map((g) => `${g.pair}=${g.gap}`).join(' '))
ok('路人不能混进别人的街区（每个盒子里只有它点名的实体）',
  [...mapOfIds(rg.entities, GIDS)].every(([, es]) => {
    const b = boxOf(es)
    const inside = rg.entities.filter((e) => inBox(e, b)).map((e) => e.id).sort()
    return JSON.stringify(inside) === JSON.stringify(es.map((e) => e.id).sort())
  }))
ok('摆放顺序 = groups 键顺序（公理 → 实验记录 → 杂）', JSON.stringify(gp.order) === JSON.stringify(['公理', '实验记录', '杂']), gp.order.join(' | '))
// 把键顺序倒过来，摆位必须跟着倒
const Grev = { 杂: G.杂, 实验记录: G.实验记录, 公理: G.公理 }
const rr = layoutBySemantics(ENT, { groups: Grev })
const gpr = districtProbe(mapOfIds(rr.entities, { 杂: GIDS.杂, 实验记录: GIDS.实验记录, 公理: GIDS.公理 }), rr.stats.街宽)
ok('键顺序倒过来 → 摆位也倒过来（杂在前、公理在后）', JSON.stringify(gpr.order) === JSON.stringify(['杂', '实验记录', '公理']), gpr.order.join(' | '))
ok('键顺序不同 → 输出不同（否则顺序等于没生效）', json(rr) !== json(rg))
// 反例：不传 groups → 退回目录分区，A1 与 C1 必须在同一个街区（groups 把它们拆开了）
const rd = layoutBySemantics(ENT)
const alphaBox = boxOf(rd.entities.filter((e) => dirOf(e.file) === 'alpha'))
const inAlpha = (id) => inBox(rd.entities.find((x) => x.id === id), alphaBox)
ok('反例：无 groups → A1/C1 同在 alpha 街区（目录兜底）', inAlpha('A1') && inAlpha('C1'))
ok('反例：有 groups → A1/C1 分属两个街区（各自盒子不同）',
  JSON.stringify(boxOf([rg.entities.find((e) => e.id === 'A1')])) !== JSON.stringify(boxOf([rg.entities.find((e) => e.id === 'C1')])))
// 前缀也可作分区规则（相对路径前缀，按段边界匹配）
const rp = layoutBySemantics(ENT, { groups: { 甲: ['alpha/'], 乙: ['beta'] } })
const rpb = districtProbe(mapOfIds(rp.entities, { 甲: ['A1', 'B1', 'C1'], 乙: ['X1', 'Y1'] }), rp.stats.街宽)
ok('前缀规则命中整段目录且两段各成一块', JSON.stringify(rpb.order) === JSON.stringify(['甲', '乙']) && rpb.hits.length === 0, rpb.order.join(' | '))

// ---------------------------------------------------------------- [9] 未归类
console.log('[9] groups 漏掉的实体 → 未归类，排在阅读顺序最后')
const Gmiss = { 公理: ['A1', 'B1'], 实验记录: ['C1', 'X1'] }   // 漏 Y1 / R1 / R2
const rm = layoutBySemantics(ENT, { groups: Gmiss })
ok('漏 3 个 → 多出未归类街区（districts = 3）', rm.stats.districts === 3, `districts=${rm.stats.districts}`)
ok('漏掉的实体一个不少（7 个全在）', rm.entities.length === 7)
const miss = rm.entities.filter((e) => ['Y1', 'R1', 'R2'].includes(e.id))
const kept = rm.entities.filter((e) => !['Y1', 'R1', 'R2'].includes(e.id))
const kmax = Math.max(...kept.map((e) => e.bbox[2] + e.bbox[5]))
ok('未归类街区排在最后（z 全在被点名街区之后）', Math.min(...miss.map((e) => e.bbox[2])) > kmax, `未归类 z=${miss.map((e) => e.bbox[2]).join(',')} 前段 zmax=${kmax}`)
const mp = districtProbe(mapOfIds(rm.entities, { 公理: ['A1', 'B1'], 实验记录: ['C1', 'X1'], 未归类: ['Y1', 'R1', 'R2'] }), rm.stats.街宽)
ok('未归类排在阅读顺序最后', mp.order[mp.order.length - 1] === '未归类', mp.order.join(' | '))
ok('未归类的带内部不重叠', overlapPairs(rm.entities).length === 0)
// 反例：覆盖完整时不产生未归类带
const full = layoutBySemantics(ENT, { groups: { 甲: ['A1', 'B1', 'C1', 'X1', 'Y1'], 乙: ['R1', 'R2'] } })
ok('反例：groups 全覆盖 → 不出现未归类带', full.stats.districts === 2 && full.entities.every((e) => e.bbox[2] <= Math.max(...full.entities.map((x) => x.bbox[2] + x.bbox[5]))), `districts=${full.stats.districts}`)

// ---------------------------------------------------------------- [10] groups 确定性
console.log('[10] groups + 实体：两次 / 打乱输入 → 逐字节相同')
const ga = json(layoutBySemantics(ENT, { groups: G }))
ok('同一份 groups 跑两次逐字节相同', ga === json(layoutBySemantics(ENT, { groups: G })))
ok('实体顺序打乱、groups 不变 → 逐字节相同', ga === json(layoutBySemantics([...ENT].reverse(), { groups: G })))
ok('实体轮转 + groups 不变 → 逐字节相同', ga === json(layoutBySemantics(rotated(ENT, 2), { groups: G })))
// 反例：键顺序变了就必须不同（否则上面的相同不是因为"分组稳定"，而是因为顺序被吃掉了）
ok('反例：键顺序变 → 输出变', ga !== json(layoutBySemantics(ENT, { groups: Grev })))

// ---------------------------------------------------------------- 大陆夹具
// 11 个街区，实体数故意差 88 倍、大小交错（照抄真实数据 1060 实体 / 11 街区的分布与顺序）：
// 街区大小齐的时候"铺得方"是白送的，只有差两个数量级还方，才说明真的按二维在铺。
const CONT_SIZES = [45, 8, 64, 8, 18, 99, 21, 90, 6, 170, 531]
const pad = (n, w) => String(n).padStart(w, '0')
const CONT = (() => {
  const out = []
  CONT_SIZES.forEach((n, d) => {
    const dir = 'D' + pad(d, 2)
    for (let i = 0; i < n; i++) out.push(mk(`${dir}/f${pad(i, 3)}.md`, `${dir}N${pad(i, 3)}`, i === 0 ? 3 : 2))
  })
  return out
})()
// 街区按前缀取盒：groups 用的就是相对路径前缀，这里用同一套写法取归属，不另造反查表
const mapByPrefix = (es, pairs) => {
  const m = new Map()
  for (const [n, pre] of pairs) m.set(n, es.filter((e) => String(e.file ?? '').startsWith(pre)))
  return m
}
// "被摊开"的检测：盒子面积远大于「实体数 × cell²」= 实体散到别处去了
const scattered = (map, alley) => [...map].filter(([, es]) => {
  if (!es.length) return false
  const b = boxOf(es)
  const cell = Math.max(...es.map((e) => e.bbox[3])) + alley
  return (b.xmax - b.xmin) * (b.zmax - b.zmin) > es.length * cell * cell * 2
})

// ---------------------------------------------------------------- [11] 宽深比
console.log('[11] 宽深比：整片大陆必须接近方（不是一根走廊）')
const c0 = layoutBySemantics(CONT)
const cdp = districtProbe(byDir(c0.entities), c0.stats.街宽)
ok('11 个街区 → 宽深比落在 0.4 ~ 2.5', c0.stats.宽深比 >= 0.4 && c0.stats.宽深比 <= 2.5,
  `宽=${c0.stats.总宽} 深=${c0.stats.总深} 比值=${c0.stats.宽深比}`)
ok('11 个街区 → 宽深比接近 1（差不到 2 倍）', Math.abs(Math.log(c0.stats.宽深比)) <= Math.log(2), `比值=${c0.stats.宽深比}`)
ok('每排 ceil(sqrt(11)) = 4 个街区，共 3 排',
  c0.stats.街列 === 4 && new Set(cdp.boxes.map((b) => b.zmin)).size === 3,
  `街列=${c0.stats.街列} 排数=${new Set(cdp.boxes.map((b) => b.zmin)).size}`)
// 反例：街列 = 1 就是退回旧的一维叠带（一根走廊）→ 宽深比必须掉到 0.4 以下
const c1 = layoutBySemantics(CONT, { 街列: 1 })
ok('反例：街列=1 → 宽深比 < 0.4（这条判据真的会响）', c1.stats.宽深比 < 0.4,
  `宽=${c1.stats.总宽} 深=${c1.stats.总深} 比值=${c1.stats.宽深比}`)
ok('反例：街列 1 与默认 4 的输出确实不同', json(c0) !== json(c1))

// ---------------------------------------------------------------- [12] 街区不交
console.log('[12] 街区之间不重叠、间隙 ≥ 街宽')
ok('11 个街区两两不重叠', cdp.hits.length === 0, cdp.hits.join(' ') || '0 pair')
ok('11 个街区之间都空出 ≥ 街宽', cdp.tight.length === 0,
  `最小间隙=${Math.min(...cdp.gaps.map((g) => g.gap))} 街宽=${c0.stats.街宽}`)
ok('实体一个不丢、每个街区还是它自己的实体数',
  c0.entities.length === CONT.length &&
  JSON.stringify([...byDir(c0.entities).values()].map((es) => es.length)) === JSON.stringify(CONT_SIZES),
  `实体=${c0.entities.length}`)
// 反例：把街宽压成 0，街区盒子之间只剩巷距（2 < 6）→ 同一个探针必须报间隙不足
const czero = layoutBySemantics(CONT, { 街宽: 0 })
ok('反例：街宽 0 的布局喂给「≥ 6」的探针 → 必须报间隙不足', districtProbe(byDir(czero.entities), 6).tight.length > 0)

// ---------------------------------------------------------------- [13] 同街区聚成一块
console.log('[13] 同一街区的实体仍然聚在一起（没人被串进别家、也没被摊开）')
const cont = byDir(c0.entities)
ok('每个街区的盒子里只有自己的实体（别人串不进来）',
  [...cont].every(([, es]) => {
    const b = boxOf(es)
    return !c0.entities.some((x) => !es.includes(x) && inBox(x, b))
  }))
ok('每个街区都没被摊开（盒子面积不超「实体数 × cell²」的 2 倍）',
  scattered(cont, c0.stats.巷距).length === 0, scattered(cont, c0.stats.巷距).map(([n]) => n).join(' ') || '0 district')
// 反例：把一个实体丢到很远，同街区盒子面积暴涨 → 聚集判据必须报警
const far = c0.entities.map((e) => (e.id === 'D10N530' ? { ...e, bbox: [e.bbox[0] + 5000, 0, e.bbox[2], e.bbox[3], e.bbox[4], e.bbox[5]] } : e))
ok('反例：把 D10 的一个实体扔远 → 聚集判据报 1 个街区', scattered(byDir(far), c0.stats.巷距).length === 1,
  scattered(byDir(far), c0.stats.巷距).map(([n]) => n).join(' '))
// 反例：把一个实体搬进别家盒子 → 街区重叠探针必须报警
const host = c0.entities.find((e) => e.id === 'D05N000')
const moved = c0.entities.map((e) => (e.id === 'D00N000'
  ? { ...e, bbox: [host.bbox[0], 0, host.bbox[2], e.bbox[3], e.bbox[4], e.bbox[5]] }
  : e))
const mdp = districtProbe(byDir(moved), c0.stats.街宽)
ok('反例：把实体搬进别家盒子 → 街区重叠探针报警', mdp.hits.length > 0, mdp.hits.join(' '))

// ---------------------------------------------------------------- [14] 大陆确定性
console.log('[14] 大陆夹具确定性：两次 / 倒序 / 轮转 → 逐字节相同')
const ca = json(c0)
ok('同一份输入跑两次逐字节相同', ca === json(layoutBySemantics(CONT)))
ok('输入倒序 → 逐字节相同', ca === json(layoutBySemantics([...CONT].reverse())))
ok('输入轮转 500 位 → 逐字节相同', ca === json(layoutBySemantics(rotated(CONT, 500))))
// 反例：参数变了就必须不同，否则上面的相同可能是"输出根本不看参数"
ok('反例：街列 4→2 → 输出不同', ca !== json(layoutBySemantics(CONT, { 街列: 2 })))
ok('反例：巷距 2→4 → 输出不同', ca !== json(layoutBySemantics(CONT, { 巷距: 4 })))

// ---------------------------------------------------------------- [15] 键序 = 摆放顺序
console.log('[15] 11 个街区：opts.groups 键序 = 摆放顺序（先左后右、先上后下）')
const KEYS = Array.from({ length: 11 }, (_, i) => 'K' + i)
const KEYS_REV = KEYS.slice().reverse()
// K_j ↔ D(10-j)：键序和目录名排序故意相反，只有真按键序摆，阅读顺序才会等于 KEYS
const KP = KEYS.map((k, i) => [k, 'D' + pad(10 - i, 2) + '/'])
const GG = {}
KEYS.forEach((k, i) => { GG[k] = ['D' + pad(10 - i, 2) + '/'] })
const rgc = layoutBySemantics(CONT, { groups: GG })
const gcp = districtProbe(mapByPrefix(rgc.entities, KP), rgc.stats.街宽)
ok('摆放顺序 = 键序 K0…K10', JSON.stringify(gcp.order) === JSON.stringify(KEYS), gcp.order.join(' '))
ok('11 个街区全在、按 key 分块零重叠', gcp.boxes.length === 11 && gcp.hits.length === 0)
// 反例：键序倒过来 → 摆放顺序必须跟着倒（否则"按键序"等于没生效）
const GGrev = {}
KEYS_REV.forEach((k) => { GGrev[k] = ['D' + pad(10 - Number(k.slice(1)), 2) + '/'] })
const rgr = layoutBySemantics(CONT, { groups: GGrev })
const grp = districtProbe(mapByPrefix(rgr.entities, KP), rgr.stats.街宽)
ok('反例：键序倒过来 → 摆放顺序也倒', JSON.stringify(grp.order) === JSON.stringify(KEYS_REV), grp.order.join(' '))
ok('反例：键序不同 → 输出不同', json(rgc) !== json(rgr))

// ---------------------------------------------------------------- [16] 默认列数是下限
console.log('[16] 默认列数：8 是下限不是天花板（大街区不会自己退化成柱子）')
const BIG = (() => {
  const out = []
  for (let i = 0; i < 531; i++) out.push(mk('big/f' + pad(i, 3) + '.md', 'B' + pad(i, 3), i === 0 ? 3 : 2))
  return out
})()
const big = layoutBySemantics(BIG)
const bbig = boxOf(big.entities)
const bw = bbig.xmax - bbig.xmin, bh = bbig.zmax - bbig.zmin
ok('单街区 531 个实体 → 街区自身宽深比在 0.4 ~ 2.5', bw / bh >= 0.4 && bw / bh <= 2.5,
  `宽=${bw} 深=${bh} 比值=${(bw / bh).toFixed(2)}`)
// 反例：显式 cols:8 就逐格照办 → 同一个街区退回窄柱（说明"加列"只发生在默认路径）
const big8 = layoutBySemantics(BIG, { cols: 8 })
const b8 = boxOf(big8.entities)
ok('反例：显式 cols:8 → 街区退回窄柱（宽深比 < 0.4）', (b8.xmax - b8.xmin) / (b8.zmax - b8.zmin) < 0.4,
  `宽=${b8.xmax - b8.xmin} 深=${b8.zmax - b8.zmin}`)
ok('显式 cols:8 时 stats.cols 就报 8（用户说了算）', big8.stats.cols === 8)

console.log(`\n${pass} pass, ${fail} fail`)
// 规则若从不拒绝 = 闸是装饰 = 不算过
if (fail > 0) process.exit(1)
process.exit(0)
