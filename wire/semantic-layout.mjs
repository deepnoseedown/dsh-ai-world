// M9 · 语义布局：先分街区，把街区铺成二维货架，再在街区内按 (file, id) 行优先落格。
// 分区归属优先看 opts.groups（AI 显式指定，键顺序就是意图），没给才退回按目录。
// 为什么要有这一层：extract 用哈希落点（cornerOf），同一篇文档的几节会散在
// 4096×4096 里，位置和知识内容毫无关系 —— 人看不到「这几个实体属于同一目录」。
// 这一层排在 layout.mjs 之前：先把"该在一起"的排成街区，解冲突再处理残余撞格。
//
// 为什么街区要二维铺开（不是一条横带接一条横带）：一维叠带的深度 = 各带高之和，
// 11 个街区叠下来是 80 宽 × ~1400 深 —— 实测真实数据宽深比 0.06，相机从 +Z 看
// 就是一根竖柱子。现在按「每排 opts.街列 个、排内从左到右、排高 = 本排最高街区」
// 铺成网格：真实数据实测宽深比 1.06，才是"一片大陆"而不是一条走廊。
//
// 只重算 bbox 的 x/z：y 恒 0（SPEC 不变量 1 要求整数格；贴地也让悬空规则不误杀），
// 边长 s 原样带走 —— 尺寸是内容算出来的（extract 的 sizeOf），布局无权改。
// 全程纯算术：无随机、无时间、不读写盘、不改传入对象（返回新数组 + 浅拷贝对象）。
//
// 确定性靠两件事，缺一不可：
//   1) 分区次序是显式的（groups 键顺序，或目录名的排序）—— 与输入顺序无关；
//   2) 街区内部按 (file, id) 排序 —— 行优先落位与输入顺序无关。
// 只有排序没有全序时，稳定排序会退回输入顺序，打乱输入就不再逐字节相同。

// 语义坐标（轴 × 值，具体轴名由用户词表给）由 axes.mjs 提供：分区口径只有一份，不做第二套街区命名
import { groupByCell, 是固定区, 寻址告警 } from './axes.mjs'

const DEF = { cols: 8, alley: 2, street: 6, ox: 0, oz: 0 }
const NOCLASS = '未归类'

// 整数格（不变量 1）：浮点会毁 checksum，所以参数和坐标都在这里收口。
const intOf = (v, d, min) => {
  const n = Number(v)
  if (!Number.isFinite(n)) return d
  return Math.max(min, Math.round(n))
}

// 街区 = file 的第一段目录名（a/b/c.md → a）。
// 根目录文件（没有 '/'）和没有 file 字段的实体都进 'root'：否则它们会在
// 'root' 与 '' 两个名字下各占一条横带，看着像两个目录，其实是同一批东西。
const districtOf = (file) => {
  const p = String(file ?? '').replace(/\\/g, '/').replace(/^\.\//, '').trim()
  if (!p) return 'root'
  const seg = p.split('/').filter((t) => t !== '' && t !== '.')
  return seg.length >= 2 ? seg[0] : 'root'
}

// 边长取 bbox[3]，非法输入兜 2（与 extract 的下界一致），保证不会排出零间距网格。
const sideOf = (e) => {
  const s = e && Array.isArray(e.bbox) ? e.bbox[3] : undefined
  return Number.isInteger(s) && s > 0 ? s : 2
}

const safeJson = (v) => {
  try { return JSON.stringify(v) ?? '' } catch { return '' }
}

// 全序比较器：file → id → 边长 → 整对象。
// 最后两级只为「重复 id」这种坏数据服务：那时若返回 0，稳定排序会吃掉输入顺序，
// 打乱输入就不再逐字节相同 —— 而确定性比"顺序好看"重要得多。
const cmpEntity = (a, b) => {
  const ka = String(a?.file ?? '') + '\u0000' + String(a?.id ?? '')
  const kb = String(b?.file ?? '') + '\u0000' + String(b?.id ?? '')
  if (ka !== kb) return ka < kb ? -1 : 1
  const da = sideOf(a) + '\u0000' + safeJson(a)
  const db = sideOf(b) + '\u0000' + safeJson(b)
  return da < db ? -1 : da > db ? 1 : 0
}

export function layoutBySemantics(entities, opts = {}) {
  const src = Array.isArray(entities) ? entities : []
  const o = opts || {}
  const cols = intOf(o.cols, DEF.cols, 1)
  const alley = intOf(o.巷距, DEF.alley, 0)
  const street = intOf(o.街宽, DEF.street, 0)
  // 原点允许为负：只要仍是整数就不会破坏 checksum
  const ox = Math.round(Number.isFinite(Number(o.原点X)) ? Number(o.原点X) : DEF.ox)
  const oz = Math.round(Number.isFinite(Number(o.原点Z)) ? Number(o.原点Z) : DEF.oz)
  // 显式给了 cols = 用户说了算，逐格照办；没给才允许按本街区实体数加列。
  // 为什么要加列：531 个实体塞进 8 列 = 67 行，街区自己就是一根 1:12 的柱子，
  // 整片大陆再怎么铺也方不起来（实测宽深比 0.35）。所以 cols 是下限，不是天花板；
  // 但只在"显式没给"时生效 —— 显式参数一旦被悄悄改掉，判据就测不到它了。
  const hasCols = o.cols !== undefined && o.cols !== null && Number.isFinite(Number(o.cols))

  // 十·补：opts.按供需 === true 时，先用 groupByComplement 出 groups 再走已有的二维铺开。
  // 不传 / 传 false → 一个字都不变（目录兜底），所以 m9/m10 的既有判据仍然测的是原路径。
  // opts.groups 同时给了 → AI 的 groups 优先。为什么是"优先"而不是"合并"：
  //   AI 说"这几个放一起"、供需说"另一个才是中心"，合并等于两句都成立，
  //   同一实体就得同时落在两个街区 —— 位置没有唯一解，落位就成了二义的。
  const 按供需 = o.按供需 === true
  const given = !!(o.groups && typeof o.groups === 'object' && !Array.isArray(o.groups))
  const bySD = 按供需 && !given ? groupByComplement(src) : null
  // 【一对都配不上就退回目录分组】没有 `供:`/`需:` 标记的数据（当前真实数据就是）
  // groupByComplement 只会交出「全部未归类」的一条大带 —— 那不是更有信息，是把
  // 11 个目录街区压成一坨。开关打开却让布局变差，等于开关本身是假的，所以这里显式退回。
  const useSD = !!(bySD && bySD.stats.matched > 0)
  const sd = 按供需 ? supplyDemandScore(src) : null
  const bands = partition(src, given ? o.groups : (useSD ? bySD.groups : undefined), { 按坐标: o.按坐标 === true, vocab: o.vocab, coords: o.coords })

  // 【未归类成带·摘除】2026-12-12 tailband-1：来源 '未归类' 的那一组（按坐标的杂项环／groups 漏掉的残余）
  //   原来当成最后一条街区在**主布局内**落格 —— 它没有 断/界，行列只能跟着别的街区走，
  //   于是被堆到主跨度之外、贴着世界边缘（实测 51 条；目标跨度 放到 2600×2100 时它第一个压上实体）。
  //   这里把它从布局输入里摘出来，一个坐标都不算（与「固定区」同一条做法：摘除而不是事后掰回来）；
  //   落位由 wirePlacePayload 用 fixedBand 铺成主布局下方的一块带。
  //   开关是 place 的内部开关（wire_place 不接受这个参数）：不传 ⟹ 本函数逐字节不变，
  //   m9/m10/m11/m29 与 ingest 全走原路径。
  // 【两个开关，一个口径】名单只算一次，"出现/摘不摘"由开关定：
  //   未归类成带 === true → 算名单 + 从 entities 里摘出来（全量重排那条路，由 place 传）
  //   未归类报   === true → 只算名单、不摘（只新增／只动一格：只写部分实体，摘了它们一个坐标都拿不到，
  //                        但回执仍要说清"这 N 条这次留在主布局里算"，而不是让它们从回执里消失）
  //   两个都不传 → 一个键都不多：m9/m10/m11/m29、ingest、index.js 的旧调用逐字节不变。
  const 算未归类 = o.未归类成带 === true || o.未归类报 === true
  const 未归类组 = []
  if (算未归类) for (const b of bands) if (b.来源 === '未归类' && Array.isArray(b.list)) 未归类组.push(...b.list)
  const 未归类已摘 = o.未归类成带 === true && 未归类组.length > 0
  const bandsLay = 未归类已摘 ? bands.filter((b) => b.来源 !== '未归类') : bands

  // 街区尺寸只由本街区内容决定（实体数 + 最大边长），街区之间互不牵连：
  // 一个街区不会为了别的街区变宽，同一份输入也不会因为别处多一个实体就换位置。
  const plan = bandsLay.map((band) => {
    const list = band.list.slice().sort(cmpEntity)
    let maxSide = 0
    for (const e of list) maxSide = Math.max(maxSide, sideOf(e))
    const n = list.length
    // 【疏密】同一个间距铺满全程，看起来就是"一整片"，没有城区和郊区的差别。
    //   规则：**离得越少越散，越多越挤** —— 和真实聚落一样，人少的地方房子稀。
    //     巷子 = max(用户给的巷距, round(10 / sqrt(n)))
    //   n=1 → 10（孤零零一个，周围全是空地）· n=8 → 4 · n=21 → 2 · n=69 → 2（下限）
    //   这只是"下限抬高"，用户显式给了更大的巷距照样优先。
    // 【2026-12-16 工位7lead 接线·场→布局】用户点破：场程序早写好了却不起作用。
    //   根因是场算完只写回 自用:，而这里的疏密用 sqrt(n) 现算，两者从不相通。
    //   现把它接上：本街区实体若带 自用:<数>，取其**均值**当密度 n，再走同一条式子。
    //   为什么用均值而不是总和：cell 是本街区内每个方块之间的间距，量纲是"每格周围多挤"，
    //   均值才对应"这一片有多满"；用总和会让格子数多的街区被无限压紧。
    //   为什么留原公式做兜底：没有 自用: 的数据（未灌场）必须逐字节回到旧行为，
    //   否则所有没跑过场的世界形状都会变 —— 那是把接线做成了破坏。
    //   70 格的**结构性**（哪格是哪格、有几格）一个字不动，只有间距随场变。
    let n疏 = n
    if (n > 0) {
      let 有 = 0
      let 和 = 0
      for (const e of list) {
        const t = Array.isArray(e && e.tags) ? e.tags : []
        for (const x of t) {
          const s = String(x)
          if (!s.startsWith('自用:')) continue
          const v = Number(s.slice(3))
          if (Number.isFinite(v) && v >= 0) { 有++ ; 和 += v }
          break
        }
      }
      if (有 > 0) n疏 = 和 / 有
    }
    const densityAlley = n疏 > 0 ? Math.round(10 / Math.sqrt(n疏)) : alley
    const cell = maxSide + Math.max(alley, densityAlley)
    // 默认：至少 cols 列，且大到能把本街区装成近似方形（sqrt(n) 列 → 行列相当）。
    // n 本身是天花板：3 个实体占 8 列的宽度等于白占 5 列空地，整排就被空格带偏。
    const colsEff = hasCols
      ? cols
      : Math.min(n > 0 ? Math.max(cols, Math.ceil(Math.sqrt(n))) : cols, Math.max(1, n))
    const rows = n === 0 ? 0 : Math.ceil(n / colsEff)
    return { name: band.name, list, cell, colsEff, rows, maxSide, w: Math.min(colsEff, n) * cell, h: rows * cell }
  })

  // 每排放几个街区：默认 ceil(sqrt(街区数)) —— 街区数和排数同阶，才铺得近似方。
  const perRow = Math.max(1, intOf(o.街列, Math.ceil(Math.sqrt(plan.length)) || 1, 1))

  // 落位：整块逻辑裹成一个闭包，倍率给它，就能「先量一遍、再按目标面积铺一遍」。
  //   2026-12-12 12号：世界面积是既定画布，块距却只按内容算（大格反而被压最紧，
  //   densityAlley=10/√n），于是 457 条只占 427×267、世界 1192×962 空着九成。
  //   给 目标跨度:[宽,深] 就等比放大块距铺满；不给则与旧行为逐字节相同。
  let maxSideAll = 0
  const 铺 = (倍) => {
    const out2 = []
    let x = ox
    let z = oz
    let rowH = 0
    let inRow = 0
    const street2 = 倍 === 1 ? street : Math.max(1, Math.round(street * 倍))
    for (const p of plan) {
      const cell2 = 倍 === 1 ? p.cell : Math.max(p.maxSide + 1, Math.round(p.cell * 倍))
      const w2 = Math.min(p.colsEff, p.list.length) * cell2
      const h2 = p.rows * cell2
      if (inRow === perRow) { z += rowH + street2; x = ox; rowH = 0; inRow = 0 }
      for (let i = 0; i < p.list.length; i++) {
        const e = p.list[i]
        const s = sideOf(e)
        if (s > maxSideAll) maxSideAll = s
        out2.push({
          ...e,
          bbox: [x + (i % p.colsEff) * cell2, 0, z + Math.floor(i / p.colsEff) * cell2, s, s, s],
        })
      }
      x += w2 + street2
      if (h2 > rowH) rowH = h2
      inRow++
    }
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity
    for (const e of out2) {
      if (e.bbox[0] < a0) a0 = e.bbox[0]
      if (e.bbox[0] + e.bbox[3] > a1) a1 = e.bbox[0] + e.bbox[3]
      if (e.bbox[2] < b0) b0 = e.bbox[2]
      if (e.bbox[2] + e.bbox[5] > b1) b1 = e.bbox[2] + e.bbox[5]
    }
    return { out: out2, W: out2.length ? a1 - a0 : 0, D: out2.length ? b1 - b0 : 0 }
  }

  // 目标跨度：等比放大块距，让整片铺满（只放大不缩小；倍率有上限，免得 2 条实体摊出整块大陆）
  const 目标跨度 = Array.isArray(o.目标跨度) && o.目标跨度.length === 2 ? o.目标跨度.map(Number) : null
  let 倍 = 1
  if (目标跨度 && 目标跨度.every((n) => Number.isFinite(n) && n > 0) && plan.length) {
    const 底 = 铺(1)
    if (底.W > 0 && 底.D > 0) {
      倍 = Math.min(目标跨度[0] / 底.W, 目标跨度[1] / 底.D)
      // 封顶 8 倍（面积 64 倍）：世界要能扩大，但别让 2 条实体也摊成一块大陆。
      // 【2026-12-16 工位7lead 改 8 → 40】用户要求"每个区域给足面积，不然未来会撞"。
      //   实测：目标跨度 9000×6000 时，8 倍封顶只铺到 2949×1860，差 3 倍。
      //   抬高到 40 倍（面积 1600 倍），才能按用户给的目标真正铺满。
      //   仍留封顶而不是不限：没有上限时 2 条实体也能被指定铺成 9000×6000，
      //   那种"空得离谱"同样是错，只是错在另一头。
      倍 = Math.max(1, Math.min(40, Math.round(倍 * 100) / 100))
    }
  }
  const 落 = 铺(倍)
  const out = 落.out
  const W = 落.W
  const D = 落.D

  return {
    entities: out,
    // 【未归类带】只有真有未归类条时才出现这个键（一条都没有时一个字节都不多 → 默认路径逐字节不变）。
    //   未归类已摘 = 这些条这次没进 entities（见上面的「名单永远算，摘不摘由开关定」）。
    //   注意 stats.districts 仍按 partition 的分组数报（含未归类那一组）：它与 wire_query 的街区表
    //   是同一个口径，不因这次改动作废；而这次主布局实际铺了几条街区，看 stats.districts 减一。
    ...(未归类组.length ? { 未归类组, 未归类已摘 } : {}),
    stats: {
      districts: bands.length,
      blocks: out.length,
      cols,
      cell: maxSideAll + alley,
      巷距: alley,
      街宽: street,
      街列: perRow,
      原点: [ox, oz],
      总宽: W,
      总深: D,
      ...(倍 !== 1 ? { 铺满倍率: 倍 } : {}),
      宽深比: D > 0 ? Math.round((W / D) * 1000) / 1000 : 0,
      // 只在开关打开时出现：默认路径的 stats 键必须一个不多（m9 逐字节比对默认输出）。
      ...(sd ? { 供需: { 分组: given ? 'AI优先' : (useSD ? '按供需' : '退回目录'), 配对: sd.matched, 异质度: sd.hetero } } : {}),
    },
  }
}

// 【固定区带】2026-12-12：
//   固定区（`区·固定` 的墓园／历代助手／碑，以及没有 md 原文的 section）原来由人 wire_add 时手给坐标，
//   place 从不碰它们 ⟹ 主布局随内容长大后直接压上去（实测：预演 {按坐标:true, 目标跨度:[1192,962]}
//   报 6 处重叠，全部压在固定区实体上，例 section-33705ff3ccf9 压 section-15dddb226f25、
//   section-7975000bf1df 压 stele-01-founding）。
//   这一层给它们**同一套落位规则**，不另立一套：列数 ceil(sqrt(n))、边长取 bbox[3]、
//   巷距 = max(用户给的, round(10/sqrt(n)))、cell = 最大边长 + 巷距 —— 与 layoutBySemantics
//   街区内的格距是同一条式子（巷距下限也走同一个 DEF.alley）。
//   差别只有两处，都在"带"这个语义里：① 不带街区、不分目录，整批铺成一块近似方形；
//   ② 位置由 opts.原点=[x,z] 直接指定（由调用方算成主布局右侧），而不是从街区块表推。
//   确定性：排序按 id（→ 边长 → 整对象）做全序，同一输入两次调用逐字节相同、与输入顺序无关。
//   为什么不复用 cmpEntity：这些实体没有 file 字段，file→id 的比较器会退化成纯 id，
//   而"id 全同的坏数据"仍必须保持顺序无关 —— 所以末两级比较照抄同一套兜底。
export function fixedBand(entities, opts = {}) {
  const src = Array.isArray(entities) ? entities : []
  const o = opts || {}
  // 与 layoutBySemantics 同一批取整口径：巷距用 intOf + DEF.alley，原点允许为负整数
  const alley = intOf(o.巷距, DEF.alley, 0)
  const 原 = Array.isArray(o.原点) && o.原点.length >= 2 ? o.原点 : null
  const ox = Math.round(Number.isFinite(Number(原 ? 原[0] : o.原点X)) ? Number(原 ? 原[0] : o.原点X) : DEF.ox)
  const oz = Math.round(Number.isFinite(Number(原 ? 原[1] : o.原点Z)) ? Number(原 ? 原[1] : o.原点Z) : DEF.oz)
  const list = src.slice().sort((a, b) => {
    const ka = String(a && a.id !== undefined && a.id !== null ? a.id : '')
    const kb = String(b && b.id !== undefined && b.id !== null ? b.id : '')
    if (ka !== kb) return ka < kb ? -1 : 1
    const da = sideOf(a) + '\u0000' + safeJson(a)
    const db = sideOf(b) + '\u0000' + safeJson(b)
    return da < db ? -1 : da > db ? 1 : 0
  })
  const n = list.length
  let maxSide = 0
  for (const e of list) maxSide = Math.max(maxSide, sideOf(e))
  // 疏密规则与 layoutBySemantics 逐字同一条：n 越小巷越宽（n=1 → 10、n=8 → 4、n≥21 → 2 以下）
  const densityAlley = n > 0 ? Math.round(10 / Math.sqrt(n)) : alley
  const cell = maxSide + Math.max(alley, densityAlley)
  const colsEff = n > 0 ? Math.max(1, Math.ceil(Math.sqrt(n))) : 0
  const rows = n === 0 ? 0 : Math.ceil(n / colsEff)
  const out = list.map((e, i) => {
    const s = sideOf(e)
    return { ...e, bbox: [ox + (i % colsEff) * cell, 0, oz + Math.floor(i / colsEff) * cell, s, s, s] }
  })
  // W/D 口径与 layoutBySemantics 一致：真实包围盒跨度，不是 cols×cell（边长不等时后者会虚胖）
  let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity
  for (const e of out) {
    const b = e.bbox
    if (b[0] < a0) a0 = b[0]
    if (b[0] + b[3] > a1) a1 = b[0] + b[3]
    if (b[2] < b0) b0 = b[2]
    if (b[2] + b[5] > b1) b1 = b[2] + b[5]
  }
  return {
    entities: out,
    W: out.length ? a1 - a0 : 0,
    D: out.length ? b1 - b0 : 0,
    数: out.length,
    stats: { cols: colsEff, 行: rows, cell, 巷距: alley, 疏密巷距: densityAlley, 最大边长: maxSide, 原点: [ox, oz] },
  }
}

// 分区：返回 [{name, list}]，次序就是街区的摆放次序（先左后右、先上后下）。
// groups 给了就只按它分（键顺序 = 意图，不排序）；没给才按目录名排序兜底。
// 两种入口最终都汇成同一个 bands 结构，落格逻辑只有一份（避免两条排布链路半翻）。
// 来源 三种：'分组'（AI 显式点名）、'未归类'（点名漏掉的残余，永远排最后）、'目录'（兜底）。
// 标它是因为下游要区分「这条街区是 AI 要的」和「这条是剩下的」—— 只看名字会在
// AI 自己起名叫"未归类"的街区上判错，而"剩下多少"正是 wire_query 要报的那个数。
function partition(src, groups, opts = {}) {
  // 【语义坐标系】（轴 × 值，轴名与取值来自用户词表；蓝图见 07 §十一·补）：
  //   街区不再是"AI 起的名字"或目录，而是**坐标格**；坐标由 tags 读，格子由代码算。
  //   空格子不铺（不画空地）；进不了坐标的进"杂项环" —— 蓝图明确要求这一圈兜底，
  //   否则新知识体系进来会被硬塞进不合适的格子。
  //   AI 显式给的 groups 仍然优先：坐标是默认，不是强制。
  if (opts && opts.按坐标 === true && opts.vocab && !(groups && typeof groups === 'object' && !Array.isArray(groups))) {
    const g = groupByCell(src, opts.vocab, opts.coords)
    const bands = g.格子.map((c) => ({ name: c.格, list: c.list, 来源: '坐标' }))
    if (g.杂项.length) bands.push({ name: NOCLASS, list: g.杂项, 来源: '未归类' })
    return bands
  }
  if (groups && typeof groups === 'object' && !Array.isArray(groups)) {
    const claimed = new Set()
    const bands = []
    for (const name of Object.keys(groups)) {
      const rules = (Array.isArray(groups[name]) ? groups[name] : []).map((r) => String(r)).filter(Boolean)
      const list = []
      for (const e of src) {
        if (claimed.has(e)) continue          // 先点的街区先得：重复点名取键顺序靠前的那个
        if (!slotMatch(e, rules)) continue
        claimed.add(e)
        list.push(e)
      }
      // AI 自己起名叫"未归类"的街区，来源也按未归类算：来源讲的是"这堆怎么来的"，
      // 不是"名字长什么样"，否则 groupByComplement 交出来的残余会被当成一条正经街区报给 AI。
      bands.push({ name: String(name), list, 来源: String(name) === NOCLASS ? '未归类' : '分组' })
    }
    // groups 漏掉的实体不能丢：丢一个实体等于悄悄删掉一格空间里的知识。
    // 必须排在最后 —— 它是"没被 AI 归类的东西"，位置本身就在说这件事。
    const rest = src.filter((e) => !claimed.has(e))
    if (rest.length) {
      const k = bands.findIndex((b) => b.name === NOCLASS)
      if (k >= 0) {
        const [b] = bands.splice(k, 1)
        b.list.push(...rest)
        b.来源 = '未归类'
        bands.push(b)
      } else {
        bands.push({ name: NOCLASS, list: rest, 来源: '未归类' })
      }
    }
    return bands
  }

  // 兜底：街区 = 目录名，按名字排序；没 file 的归 'root'
  const byDir = new Map()
  for (const e of src) {
    const d = districtOf(e && e.file)
    if (!byDir.has(d)) byDir.set(d, [])
    byDir.get(d).push(e)
  }
  return [...byDir.keys()].sort().map((name) => ({ name, list: byDir.get(name), 来源: '目录' }))
}

// 一条规则可以是：实体 id / 相对路径（或其段边界前缀）/ **标签原文**。
// 【为什么加标签】实际放公理时撞出来的：AI 想说的是"把'成本沿可见性梯度流'放这一格"，
//   而它只知道概念名，不知道 id（query 按设计不回 id），也不该被要求背完整文件名 ——
//   背路径是"记住文件系统"，不是"决定知识放哪"。所以标签原文可以直接当规则用。
// 【顺序】先判 id，再判标签原文，最后判路径 —— 优先精确的，避免路径前缀吞掉邻居。
// 路径前缀按段边界匹配：'a/b' 命中 'a/b/c.md'，不命中 'a/bc/d.md' —— 否则
// 前缀会悄悄吞掉相邻目录，街区归属就变得不可预期。
function slotMatch(e, rules) {
  if (rules.length === 0) return false
  const id = String(e?.id ?? '')
  const file = String(e?.file ?? '').replace(/\\/g, '/').replace(/^\.\//, '')
  const tags = Array.isArray(e?.tags) ? e.tags.map(String) : []
  for (const r of rules) {
    if (r === id) return true
    // 标签原文精确命中（不做子串匹配：'一' 这种标签会命中一大片，那才是真的不可预期）
    if (tags.includes(r)) return true
    const p = r.replace(/\/+$/, '')
    if (file && p && (file === p || file.startsWith(p + '/'))) return true
    // 【2026-12-16 工位7lead 加·文件名前缀通配】
    //   为什么要加：世界 113 份 md 全躺在根目录，没有目录可分；
    //   用户要的"墓碑区/经验区/攻略区/工位区"在**文件名**里（碑·、攻略·、工位7·…），
    //   而上面三条只认 id、标签原文、路径前缀 —— 一个都命不中，于是 854 条全掉进未归类带。
    //   实测：传 ["碑·"] 等规则，会动只有 29 条，未归类仍 826 条。
    //   写法用 `前缀*`（只在末尾带一个星号），不做完整 glob：
    //   星号随便放会让归属不可预期，而"按文件名前缀分区"恰好只需要这一种。
    if (p.length > 1 && p.endsWith('*') && file) {
      const pref = p.slice(0, -1)
      const base = file.split('/').pop() || ''
      if (base.startsWith(pref)) return true
    }
  }
  return false
}

// ================================================================ 十·补：供需互补（异质度）
// 总纲 §十·补 L263–267：
//   原案「同类聚集 ＝ 知识密度」被两组反例推翻（①同质冗余：同 tag 且相似度≈1，
//   信息量只有 1 份；②热点退化：单 cell 实体数 >> 均值，越挤越慢），改为
//   「异质互补的聚集 ＝ 知识密度」，测法「异质度 ＝ cross-tag 配对数 ÷ 总配对数
//   （同 tag 配对不计入）」，匹配判据「供需对偶：A.demand ∩ B.supply ≠ ∅ ∧ A≠B」。
//
// 落成三个可数的量（全部只读 supply/demand/tags/id，不猜语义、不读写盘、无随机）：
//   可配对     A.demand ∩ B.supply ≠ ∅（或反向）；A≠B 按 id 判，不按对象引用判。
//   同 tag 对  两者 tags 集合完全相同且非空 ⟹ 同质冗余（反例①），整对不计入 ——
//             分子分母都不进。这是异质度能区分「同质一堆」和「互补一堆」的唯一原因。
//   分母       非同 tag、且至少一方声明了 supply/demand 的对。为什么要加「声明」这一条：
//             一声称都没有的实体永远不可能互补，把它数进分母只会稀释比值，而且会让
//             「整份数据一条 供:/需: 都没有」报成 0（数了，没配上）而不是 null（没得数）。
//             0 会被读成「全同质」，null 才是「这个判据在这份数据上用不上」——两者不许混。
//             共享 tag 而不是互补的对留在分母里（它们是"数过但不异质"的那部分）。
// 分母 = 0 时 hetero 返回 null，不返回 0：null = 没有可数的配对，0 = 数了，一个都没配上。
// 把这两件事混成一个 0，空数据就会被读成「全同质」—— 那正是"反正例"的典型失败。

// tags 里的约定标记 `供:xxx` / `需:xxx`（半角、全角冒号）。
// 【为什么这里也有一份解析】实体来自 extract 时 supply/demand 已经算好，直接用；
// 手搓的实体（m9/m10 夹具、AI 直接调 messages）只有 tags。两处同一约定，
// m11 专门判「字段路径和 tags 路径给出同一个分数」—— 允许重复，但不允许分叉。
const MARK = /^[ \t]*([供需])[ \t]*[:：][ \t]*(.+?)[ \t]*$/u
const marksOf = (e) => {
  const supply = []
  const demand = []
  for (const raw of (Array.isArray(e?.tags) ? e.tags : [])) {
    const m = MARK.exec(String(raw ?? ''))
    if (!m) continue
    const w = m[2].trim()
    if (!w) continue
    const box = m[1] === '供' ? supply : demand
    if (!box.includes(w)) box.push(w)
  }
  return { supply, demand }
}
const words = (v) => (Array.isArray(v) ? v.map((x) => String(x ?? '').trim()).filter(Boolean) : [])
// 有派生字段就只信字段（extract 明确算出「没有标记 = []」），没有才回退读 tags。
const supplyOf = (e) => (Array.isArray(e?.supply) ? words(e.supply) : marksOf(e).supply)
const demandOf = (e) => (Array.isArray(e?.demand) ? words(e.demand) : marksOf(e).demand)

// 全序：id → 边长 → 整对象。groupByComplement 的"遍历顺序按 id 排序"就靠它，
// 末两级只为「重复 id」这种坏数据服务（返回 0 会让稳定排序退回输入顺序）。
const cmpId = (a, b) => {
  const ka = String(a?.id ?? '')
  const kb = String(b?.id ?? '')
  if (ka !== kb) return ka < kb ? -1 : 1
  const da = sideOf(a) + '\u0000' + safeJson(a)
  const db = sideOf(b) + '\u0000' + safeJson(b)
  return da < db ? -1 : da > db ? 1 : 0
}

const tagSetOf = (e) => new Set(words(e?.tags))
// 一个实体的供需画像：标签集合/交集词只算一次（1061 个实体 = 56 万对，逐对重解析 tags 太贵）
const profOf = (e) => {
  const supply = supplyOf(e)
  const demand = demandOf(e)
  const tags = tagSetOf(e)
  return {
    id: String(e?.id ?? ''),
    supply: new Set(supply),
    demand,
    tags,
    tagKey: [...tags].sort().join('\u0000'),
    hasMark: supply.length > 0 || demand.length > 0,
  }
}
// A.demand ∩ B.supply（单向）。返回交集词，排好序 —— 输出不含"输入顺序"这种不稳的东西。
const hitsOf = (demand, supplySet) => [...new Set(demand)].filter((w) => supplySet.has(w)).sort()

const MAX_DETAIL = 20

// 全局统计。matched 数的是"存在供需对偶的实体对数"，与它的街区怎么摆无关。
export function supplyDemandScore(entities) {
  const src = Array.isArray(entities) ? entities : []
  const rows = src.slice().sort(cmpId).map(profOf)
  let supplyCount = 0
  let demandCount = 0
  for (const p of rows) {
    if (p.supply.size) supplyCount += 1
    if (p.demand.length) demandCount += 1
  }
  let matched = 0      // 互补实体对数（含同 tag 的，判据本身没有同 tag 豁免）
  let pairs = 0        // 总配对数（分母）
  let cross = 0        // 异质配对数（分子）：可配且非同 tag
  let sameTag = 0      // 被豁免掉的同 tag 对数（只报数，不进分子分母）
  const hit = []
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      const a = rows[i]
      const b = rows[j]
      if (a.id === b.id) continue
      if (!a.hasMark && !b.hasMark) continue    // 双方都没声明供需 → 永远不可能互补，不数
      if (a.tagKey !== '' && a.tagKey === b.tagKey) { sameTag += 1; continue }
      const w1 = hitsOf(a.demand, b.supply)
      const w2 = hitsOf(b.demand, a.supply)
      const comp = w1.length > 0 || w2.length > 0
      if (comp) matched += 1
      let shared = false
      for (const t of a.tags) { if (b.tags.has(t)) { shared = true; break } }
      if (!shared && !comp) continue      // 无关对：不数（数了只会稀释比值）
      pairs += 1
      if (!comp) continue
      cross += 1
      if (hit.length < MAX_DETAIL) hit.push(`${a.id}↔${b.id}:${w1.concat(w2).join('|')}`)
    }
  }
  return {
    supplyCount,
    demandCount,
    matched,
    hetero: pairs === 0 ? null : cross / pairs,
    detail: { 配对数: pairs, 异质配对数: cross, 同tag跳过: sameTag, 供对数样例: hit },
  }
}

// 街区名：供给方第一个非标记 tag（可读）→ 命中的供给词 → 'root'；撞名时补 id 前缀。
// 名字只由内容决定（tag/id 都是抽取算出来的），所以同一份输入永远同一批名字。
const centerName = (c, 词, used) => {
  const tag = words(c?.tags).find((t) => !MARK.test(t)) || ''
  const base = tag || String(词 || 'root')
  const free = (n) => n !== NOCLASS && !used.has(n)
  if (free(base)) return base
  const short = String(c?.id ?? '').slice(0, 8)
  let name = base + '·' + short
  let n = 2
  while (!free(name)) { name = base + '·' + short + '-' + n; n += 1 }
  return name
}

// 按供需互补分街区。
// 规则（顺序即优先级，全部确定性）：
//   1) 按 id 全序遍历（与输入顺序无关）；有 demand 的实体优先词序找供给方；
//   2) 供给方当中心，需求方挂到它的街区；一个需求方只挂一家（一个 id 不许出现在两条街区，
//      否则"它到底在哪"就有两个答案，落位随之变成二义的）；
//   3) 没配上的（无标记、只有需求没人供、只有供给没人需）→ 未归类，永远排最后；
//   4) 街区名的消歧、组的键序也只由 id/内容决定。
// opts.每供最多需：一家供给方最多收几个需求方（默认 Infinity）。给它是为了留反例②
//   热点退化的出口：超出的需求方落进未归类，而不是让一个街区吞下全部实体。
export function groupByComplement(entities, opts = {}) {
  const o = opts || {}
  const src = Array.isArray(entities) ? entities : []
  const cap = intOf(o.每供最多需, Infinity, 0)
  const rows = src.slice().sort(cmpId)
  // 供给方画像先算一次：find 里再逐对 supplyOf() 会把 tags 重解析成百上千遍
  const centers = rows
    .map((e) => ({ e, id: String(e.id), supply: new Set(supplyOf(e)) }))
    .filter((c) => c.supply.size > 0)
  const bound = new Map()        // 中心 → [{id, 词}]（只存 id：groups 的契约是 id 数组）
  const placed = new Set()       // 已进街区的 id
  for (const d of rows) {
    const ds = [...new Set(demandOf(d))].sort()
    if (!ds.length) continue
    for (const w of ds) {
      const center = centers.find((c) => c.id !== String(d.id) && c.supply.has(w))
      if (!center) continue
      const list = bound.get(center) || []
      if (list.length >= cap) continue          // 反例②：热点退化，宁可留白也不压塌一个 cell
      list.push({ id: String(d.id), 词: w })
      bound.set(center, list)
      placed.add(String(d.id))
      placed.add(center.id)
      break                                     // 一个需求方只挂一个街区（见规则 2）
    }
  }
  const groups = {}
  const used = new Set()
  let matched = 0
  for (const c of centers) {
    const list = bound.get(c)
    if (!list || !list.length) continue         // 供给没人需 → 没配上 → 未归类
    const name = centerName(c.e, list[0].词, used)
    used.add(name)
    groups[name] = [c.id, ...list.map((x) => x.id)]   // 中心在前 = 这个街区围着谁
    matched += list.length
  }
  const rest = rows.filter((e) => !placed.has(String(e.id))).map((e) => String(e.id))
  if (rest.length) groups[NOCLASS] = rest
  return {
    groups,
    stats: { 街区数: Object.keys(groups).length, matched, hetero: supplyDemandScore(rows).hetero },
  }
}

// ================================================================ 对外：AI 的两个决策口
// wire_query / wire_place 的全部内核都在下面。工具层（index.js）只做
// 「解析目录 → extract → 调这里 → 原样返回」，中间不再加工。
// 【为什么内核必须在这一层】m10 不起浏览器、不加载 DSH，只能 import 纯模块。
//   如果工具里另写一份统计/写入逻辑，m10 验的就是复刻件而不是工具本体 ——
//   复刻件迟早和工具分叉，那时"全绿"只说明复刻件对，不说明工具对。
//
// 【结论不出原料】query 只回街区的名字与数量、链的总数、高频标签名。
//   1060 个实体 id 塞进上下文会把它撑爆，而且 AI 要判断的是"什么该放在哪"，
//   需要的是结构（谁多、谁散、什么没归类），不是逐条清单。

const MAX_街区 = 20
const MAX_标签 = 10
const QUERY_HINT = '可以用 wire_place 给出你想要的街区划分（groups: {街区名: [实体id或目录前缀]}）'

// 街区的"主目录"：本街区实体 file 的第一段里出现最多的那个（同数按名字升序，全序）。
// 目录兜底模式下它就等于街区名；groups 模式下它回答"你点的这堆东西本来在哪"。
function dominantDir(list) {
  const cnt = new Map()
  for (const e of list) {
    const d = districtOf(e && e.file)
    cnt.set(d, (cnt.get(d) || 0) + 1)
  }
  let best = 'root', bestN = -1
  for (const [d, n] of [...cnt].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
    if (n > bestN) { best = d; bestN = n }
  }
  return best
}

// 街区明细（带来源）。分区口径与 layoutBySemantics 同一份 partition —— 
// 两条链路算街区名，不许出现"query 报的名字 place 不认"。
export function districtBands(entities, opts = {}) {
  const src = Array.isArray(entities) ? entities : []
  const o = opts || {}
  return partition(src, o.groups, { 按坐标: o.按坐标 === true, vocab: o.vocab, coords: o.coords }).map((b) => ({
    名: b.name,
    数量: b.list.length,
    目录: dominantDir(b.list),
    未归类: b.来源 === '未归类',
  }))
}

// 2026-12-12 12号（口径统一）：`{格,数量,成员}` 一体出口。
//   districtBands 只给计数、groupByCell 只给分组，于是 `量格` 与 `op:"格"` 各自又把
//   计数/合计/未归类/定序拼了一遍（同一口径抄三处，第三个入口出现就是第三遍）。
//   这里一处产出，两边都从这拿；成员顺序即 partition 的组内顺序，不改。
export function cellTable(entities, opts = {}) {
  const src = Array.isArray(entities) ? entities : []
  const o = opts || {}
  const bands = partition(src, o.groups, { 按坐标: o.按坐标 === true, vocab: o.vocab, coords: o.coords })
  let 合计 = 0
  let 未归类 = 0
  const 格 = []
  for (const b of bands) {
    const list = Array.isArray(b.list) ? b.list : []
    if (b.来源 === '未归类') { 未归类 += list.length; continue }
    合计 += list.length
    格.push({
      格: b.name,
      数量: list.length,
      成员: list.map((e) => ({ id: e.id, 标题: e.title || e.id })),
    })
  }
  return { 格数: 格.length, 合计, 未归类, 格 }
}

// query 的结论体。不含 提示 / dir —— 那是工具层的事（见 wireQueryPayload）。
export function querySummary(entities, opts = {}) {
  const src = Array.isArray(entities) ? entities : []
  const bands = districtBands(src, opts)
  const named = bands.filter((b) => !b.未归类)
  const unclass = bands.filter((b) => b.未归类).reduce((n, b) => n + b.数量, 0)
  // 数量降序；同数量按名字升序 —— 全序，两次调用逐字节相同（不靠"输入顺序"这种不稳的东西）
  const 街区 = named
    .slice()
    .sort((a, b) => (b.数量 - a.数量) || (a.名 < b.名 ? -1 : a.名 > b.名 ? 1 : 0))
    .slice(0, MAX_街区)
    .map((b) => ({ 名: b.名, 数量: b.数量, 目录: b.目录 }))

  // 高频标签：标签是"这批知识在讲什么"的结论，逐条实体 id 才是原料
  const tagCount = new Map()
  for (const e of src) {
    for (const t of (e.tags || [])) {
      const k = String(t)
      if (!k) continue
      tagCount.set(k, (tagCount.get(k) || 0) + 1)
    }
  }
  const 标签样本 = [...tagCount]
    .sort((a, b) => (b[1] - a[1]) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .slice(0, MAX_标签)
    .map(([t]) => t)

  let 链 = 0
  for (const e of src) 链 += (e.links || []).length

  return {
    ok: true,
    实体: src.length,
    街区,
    // 街区总数与 街区.length 拆开报：否则"20 个"会被读成"就这些"，
    // 而截断这件事必须让 AI 看见（它要判断的正是"全部街区怎么摆"）。
    街区总数: named.length,
    // 【把"列了几个"也说出来】（游客 2026-12-08：65 个街区只看到 20 个，另 45 个没有名字可点）
    //   只报总数，人仍要自己拿 街区.length 去比；把截断写成一句人话，省一次算术。
    街区已列: 街区.length,
    ...(街区.length < named.length
      ? { 街区截断: '只列了前 ' + 街区.length + ' 个（按实体数排序），其余 ' + (named.length - 街区.length) + ' 个没列出来；要用 groups 指定分区时不受这个截断影响' }
      : {}),
    // 【同名不同义，这里数的是世界全集】2026-12-11 陌生代理实测：place 回执写「未归类 0」、
    //   wire_query 写「未归类 125」，两个数都真但不是一个集合 —— query 数世界全集（含坞/待办/碑等无源实体），
    //   place 数的是它这次布局的输入集（抽出的 md 段）。place 那边已改名为 未归类_本次布局集。
    未归类: unclass,
    未归类口径: '数的是世界全集（含坞/待办/碑等无源实体）；wire_place 回执里的同名字段数的是它这次的布局输入集，两者不可直接比',
    链,
    标签样本,
  }
}

// wire_query 的原样返回体（dir 由工具层补在最外层）
export function wireQueryPayload(entities, opts = {}) {
  return { ...querySummary(entities, opts), 提示: QUERY_HINT }
}

const bboxKey = (b) => (Array.isArray(b) ? b.map(Number).join(',') : String(b))

// 【数重叠】2026-12-11 意见箱连提两条：place 落完不验重叠（一次 228 对完全重叠，回执只说会动 331），
//   预演也只报会动几条。形状坏没坏，唯一能自动判的就是"有没有东西压在别人身上"。
//   两种都数：与已有实体的重叠（可能是历史旧账）、新段自己的内部重叠（那是布局算错）。
//   有界：只给前 5 对样例，不把 228 对全吐出来。
function 数重叠(world, laid) {
  const 新区 = new Set((laid || []).map((e) => String(e && e.id)))
  const box = (e) => (e && Array.isArray(e.bbox) && e.bbox.length >= 6 ? e.bbox.map(Number) : null)
  const 交 = (a, b) => {
    const ox = Math.min(a[0] + a[3], b[0] + b[3]) - Math.max(a[0], b[0])
    const oz = Math.min(a[2] + a[5], b[2] + b[5]) - Math.max(a[2], b[2])
    return ox > 0 && oz > 0 ? ox * oz : 0
  }
  const 新 = (laid || []).filter((e) => box(e))
  const 旧 = (typeof world.all === 'function' ? world.all() : [])
    .filter((e) => e && !e.removed && String(e.type) !== 'plate' && !新区.has(String(e.id)) && box(e))
  let 内部 = 0, 与旧 = 0
  const 样例 = []
  for (let i = 0; i < 新.length; i += 1) {
    for (let j = i + 1; j < 新.length; j += 1) {
      const 面积 = 交(box(新[i]), box(新[j]))
      if (!面积) continue
      内部 += 1
      if (样例.length < 5) 样例.push({ 谁: String(新[i].id), 与: String(新[j].id), 格: 面积, 类: '新段内部' })
    }
  }
  for (const a of 新) {
    for (const b of 旧) {
      const 面积 = 交(box(a), box(b))
      if (!面积) continue
      与旧 += 1
      if (样例.length < 5) 样例.push({ 谁: String(a.id), 与: String(b.id), 格: 面积, 类: '压到已有' })
    }
  }
  return {
    对: 内部 + 与旧, 内部, 与旧, 样例,
    ...(内部 ? { 警告: '新段自己就叠了 ' + 内部 + ' 对 —— 这是布局算错，不是历史旧账' } : {}),
  }
}

// 入册：世界里还没有的实体先按抽取位置（哈希落点）add 进去。
// 【为什么必须先入册】update 对不存在的 id 只会回 not_found —— 首次 place 不可能
//   直接 update 一个世界没见过的实体。入册用 add，所以"第一次布点"在日志里是
//   add（原哈希位置）+ update（语义位置），位置变化有据可查。
export function seedWorld(world, entities) {
  // doc 级实体只是文件名（H1），不是知识：世界背后只有一个文件夹，不该留一堆容器。
  // 抽取器照旧产出它们（文本侧要用来对账），只在入世界这一刀滤掉。
  const rows = (Array.isArray(entities) ? entities : []).filter((e) => e && String(e.type) !== 'doc')
  const failed = []
  let added = 0
  // 【pending = 本批全部 id】抽取出来的实体互相前向引用（章节↔文档、公理↔公理），
  // 落表顺序不可能让目标先存在。把整批 id 交给 ref_exists，它按批次整体判，
  // 否则真实导入会被自己的规则拒掉一大片。
  const pending = new Set(rows.map((e) => (e && e.id !== undefined && e.id !== null ? String(e.id) : '')).filter(Boolean))
  for (const e of rows) {
    if (!e || e.id === undefined || e.id === null) continue
    if (world.get(e.id)) continue        // 已在册：一个字都不动（重复 add 只会被 duplicate_id 拒）
    const r = world.add(e, { pending })
    if (r.success) added += 1
    else failed.push({ id: String(e.id), code: r.error_code, msg: r.message })
  }
  return { 新增: added, 失败: failed }
}

// 落位：把布局结果写进世界。
// 【只走 world.update(id,{bbox})】位置是持久真相的一部分，直接改对象不留 delta，
//   重放就推不出当前世界（chk_replay_rollback 当场破）。update 是 bbox 的唯一写入口。
// 【幂等】位置没变就不调 update —— 否则同样的布局跑两次会白涨 version、
//   白换 checksum，"同一个意图落两次结果不同"比不落还糟。
export function applyLayoutToWorld(world, entities) {
  const rows = (Array.isArray(entities) ? entities : []).filter((e) => e && String(e.type) !== 'doc')
  const moved = []
  const added = []
  const same = []
  const failed = []
  for (const e of rows) {
    if (!e || e.id === undefined || e.id === null) continue
    const cur = world.get(e.id)
    if (!cur) {
      const r = world.add(e)
      if (r.success) added.push(String(e.id))
      else failed.push({ id: String(e.id), code: r.error_code, msg: r.message })
      continue
    }
    if (bboxKey(cur.bbox) === bboxKey(e.bbox)) { same.push(String(e.id)); continue }
    const r = world.update(e.id, { bbox: e.bbox })
    if (r.success) moved.push(String(e.id))
    else failed.push({ id: String(e.id), code: r.error_code, msg: r.message })
  }
  return { 应用: moved.length, 新增: added.length, 未变: same.length, 失败: failed }
}

// wire_place 的原样返回体。
// 【checkers 用注入，不静态 import】工具层拿到的 checkers 是按 ?t=mtime 动态加载的那一份，
//   这里再 import 一次会得到第二个模块实例（两套 world.mjs）。注入把实例保持一致，
//   也让本模块保持零依赖、能被 Node 直接 import 来验。
// 【违反照实报，不阻止写入】闸的否决权在 checkers 那一层（save 的 validate）；
//   这里只是把"写完之后世界有什么毛病"给 AI 看见 —— 看不见的违反等于没有。
export function wirePlacePayload(world, entities, opts = {}) {
  const src0 = Array.isArray(entities) ? entities : []
  const o = opts || {}
  // 【固定区：不参与语义布局】2026-12-11 用户拍板：墓碑是墓碑、设施是设施，它们**不进 70 格**。
  //   依据 判据·布局一「设施／墓园／碑区坐标固定，任何 place/grid 跑完它们不动」。
  //   做法：布局前把它们摘出来，一个坐标都不算 —— 它们留在自己被指定的固定带里。
  //   ⚠ 与「只新增」的摘除不同：这里摘的是"永远不参与语义格"的东西，不是"这次不动的"。
  const 固定 = src0.filter(是固定区)
  if (固定.length) entities = src0.filter((e) => !是固定区(e))
  const src1 = Array.isArray(entities) ? entities : []
  // 【只新增·定义｜唯一权威】2026-12-10 22:26:21 的事故：有人只为立一块碑跑了一次 place，
  //   同一秒内 23 条 bbox 被改写，知识体 581×429 → 327×489，之前排好的棋盘全乱。
  //   根因不是"有人手快"，是**入册只有全量这一条路**：想加一段，就得把整面墙重砌。
  //   只新增 = 只给「世界里还不存在」的实体算并写 bbox；已有实体的 bbox / 高度 / 街区归属一律不碰。
  //   【做法是过滤输入，不是事后改回来】已有实体根本不进布局函数 ⟹ 它们的目标坐标不会被算出来，
  //   也就不会先覆盖再复原（那种"假写入"会在日志里留下 N 条 bbox delta，等于没修）。
  //   【代价，写在这里免得被当成 bug】摘掉已有实体后，新段是按**自己**的语义分布落点的，
  //   所以可能落到已有街区之外。要它们嵌进既有布局，那本来就得全量重排。
  const 只新增 = o.只新增 === true
  // 【按坐标 + 只新增】过滤输入的口径见「只新增·定义」，本处只记它为什么必须按全集算。
  //   2026-12-11 用户质问"新知识为什么不在格子里"：只摘掉已有实体再算布局，格子是从"新段自己"
  //   的分布算的，与它的 断:界 无关，算完还会整簇下移、落在既有世界之外（见下面 新段下移）——「按坐标」名存实亡。
  //   所以按坐标时布局按**全集**算（格子才是真格子），只在写回时过滤成新实体 ——
  //   新实体直接落到它自己那一格，已有实体的目标坐标算出来但不写（等价于"一格不动"）。
  const 按坐标只新增 = 只新增 && o.按坐标 === true
  const src = (只新增 && !按坐标只新增)
    ? src1.filter((e) => e && (e.id === undefined || e.id === null || !world.get(String(e.id))))
    : src1
  const 跳过已有 = src1.length - src.length
  // 清空必须在布局之前：告警是布局过程里累积的
  try { 寻址告警.重置() } catch (error) { void error }
  // 【只动一格·判定提前】格名只由 o.按坐标 / o.格 决定，用不着 partition —— 提到布局之前，
  //   因为下面「未归类成带」要用它：只动一格时**不许**把未归类条从布局输入里摘走
  //   （摘了却又不铺带 = 那些条一个坐标都拿不到，而 `{按坐标:true, 格:'未归类'}` 正是要动它们的那一格）。
  const 只动格 = (o.按坐标 === true && typeof o.格 === 'string' && o.格.trim()) ? o.格.trim() : null
  // 【未归类成带】只新增／只动一格这两条路都只写"部分实体"：摘走未归类条会让它们在正式路径里
  //   一个坐标都拿不到。所以只在"全量重排"这一条路上摘；那两条路用 未归类报 只算名单（回执照样说清）。
  const 摘未归类 = !只新增 && !只动格
  const laid = layoutBySemantics(src, { ...o, 未归类成带: 摘未归类, 未归类报: !摘未归类 })
  // 【未归类带·名单】摘出来的那一组从 layoutBySemantics 取，不在这里再调一次 partition ——
  //   同一个决定两处算，按供需那条路的两份结果迟早分叉。
  const 未归类 = Array.isArray(laid.未归类组) ? laid.未归类组 : []
  const 未归类已摘 = laid.未归类已摘 === true
  const 未归类ID集 = new Set(未归类.map((e) => String(e && e.id)))
  // 【只排世界认得的实体】2026-12-12（2600×2100 那一处重叠的根因）：抽出来的实体里有 type==='doc'
  //   的**文档级条目**（如「墓园 · 历代助手」）——seedWorld 与 applyLayoutToWorld 都不收它
  //   （世界只留知识段、不留文件容器），于是布局照旧给它留了格位、世界层却没有这条记录；
  //   块距放大后它和同格真段落在**布局里**撞上，回执报「重叠 1」而实际上无物可写、无可修。
  //   做法：算完 bbox、要写世界之前，把「世界不认得」的从写入集与重叠统计里剔掉。
  //   预演与正式共用这一个函数（各写一份 = 两条链路）。
  //   未播种（预演）时不许用 world.get 判：新段还没 add 进去，会被整批判成"没记录"（布局直接算空），
  //   所以用 seedWorld 的同一条口径顶一下 —— 不是 doc ⟹ 播完就在册。
  const 世界认得 = (e, 已播种) => {
    if (!e || e.id === undefined || e.id === null) return false
    if (world.get(String(e.id))) return true
    return !已播种 && String(e.type) !== 'doc'
  }
  const 未入册提示 = '这些是文本层有、世界层没有的实体（type=doc 文档级条目 —— 世界只留知识段、不留文件容器）：'
    + 'seedWorld / applyLayoutToWorld 都不收它们，所以布局不再给它们留位，也不参与 重叠 / 尾巴'
  // 【未入册名单】从一份清单里挑出"世界不认得"的，按 id 去重 —— 未归类条摘出来之后既不在 laid.entities、
  //   又在 未归类组 里（反过来，没摘时两处都有），所以候选是"主布局写入集 + 未归类组"的并集。
  const 挑未入册 = (清单, 已播种) => {
    const 见 = new Set()
    const out = []
    for (const e of (清单 || [])) {
      if (!e || e.id === undefined || e.id === null) continue
      const id = String(e.id)
      if (见.has(id)) continue
      见.add(id)
      if (!世界认得(e, 已播种)) out.push(e)
    }
    return out
  }
  // 【寻址告警要先清】它在 axesOf 里累积、只活一次布局；不清就会跨次累加，回执上的数变成历史总和。
  const 告警字段 = 寻址告警.冲突.length || 寻址告警.段名寻址.length ? {
    寻址告警: {
      双键冲突: 寻址告警.冲突.length,
      段名寻址: 寻址告警.段名寻址.length,
      样例: (寻址告警.冲突[0] || 寻址告警.段名寻址[0] || null),
      说明: '双键冲突＝同一段 id 键与段名键内容不同时 id 静默胜出（按段名统计的数会偏）；'
        + '段名寻址＝没有 id 键、靠标签命中，命中哪条只看标签排列。两者都不阻断写入，只在这儿点名。',
    },
  } : {}
  // 【布局外实体·定义｜唯一权威】2026-12-11 定案：世界里有种 section 是 wire_add 入册的「无源实体」（没有 md 原文），
  //   它不在 extract 的输出里 ⟹ 永远不进布局输入 ⟹ place 一辈子改不了它的 bbox。
  //   于是 wire_compute 碰撞 报「这俩压着」，place 的 数重叠 报「内部 0」，两个都"对"、结论相反。
  //   不修布局（那会动到不该动的），先让它可见 —— 预演和正式跑都要报，因为人先看预演。
  const 布局外ID集 = new Set((laid.entities || []).map((e) => String(e && e.id)))
  const 布局外 = []
  try {
    for (const e of (world.all ? world.all() : [])) {
      if (!e || e.removed) continue
      if (String(e.type) !== 'section') continue
      if (是固定区(e)) continue
      if (布局外ID集.has(String(e.id))) continue
      if (未归类ID集.has(String(e.id))) continue   // 未归类条已单独成带，不算"布局外"
      布局外.push(String(e.id))
    }
  } catch (error) { /* 读不到就不报 */ }
  // 【固定区带·输入】谁进这条带：世界里 place 本来一辈子推不动的那些 ——
  //   ① 有 md 原文的（在 laid 里）不进；② 地台是视觉件不进；③ 插件坞挂在 y=100 的悬空层、不是地面实体，不进；
  //   ④ 剩下全进：`区·固定` 的墓园／历代助手／碑，加上没有 md 原文的 section（＝上面的 布局外实体）。
  //   为什么按"不在 laid 里"筛、而不是按标签筛：判据是"主布局碰不到的"，标签只是其中一种来源；
  //   按标签筛会漏掉无源 section —— 而它正是这次要解决的那 6 处重叠里的一方。
  const 带内 = []
  try {
    for (const e of (world.all ? world.all() : [])) {
      if (!e || e.removed) continue
      const t = String(e.type)
      if (t === 'plate' || t === 'doc' || t === 'plugin') continue
      if (布局外ID集.has(String(e.id))) continue
      // 【不许双写】未归类条不进固定区带：否则同一条实体会被两条带各写一次（半翻的经典样子）。
      if (未归类ID集.has(String(e.id))) continue
      带内.push(e)
    }
  } catch (error) { /* 读不到世界就不铺这条带 */ }
  const 布局外字段 = 布局外.length ? {
    布局外实体: {
      数量: 布局外.length,
      样例: 布局外.slice(0, 5),
      说明: '这些是世界里的 section 但没有 md 原文（wire_add 入册），不在语义格的输入里 —— '
        + '全量重排时它们由「固定区」这一层（fixedBand）铺在主布局右侧、bbox 会写；'
        + '只新增／只动一格时照旧一个都不动（旧语义）。',
    },
  } : {}
  // 【只新增必须避开已有布局】新段按自己的分布从原点排起会直接压在旧实体上（摘除口径见「只新增·定义」）——
  //   实测（2026-12-10，临时世界）：3 条新段落进 18×2 的老行，坐标完全重合，回执却写着"动了 0"。
  //   做法：把新段整簇搬到「已有世界最大 Z 之下、隔一条街」，旧世界一个坐标都不动。
  let 新段下移 = 0
  if (只新增 && !按坐标只新增 && Array.isArray(laid.entities) && laid.entities.length) {
    let maxZ = -Infinity
    let all = []
    try { all = world.all ? world.all() : [] } catch (error) { all = [] }
    for (const e of all) {
      if (!e || e.removed || String(e.type) === 'plate') continue
      const b = e.bbox
      if (!Array.isArray(b) || b.length < 6) continue
      const z = Number(b[2]), d = Number(b[5])
      if (Number.isFinite(z) && Number.isFinite(d)) maxZ = Math.max(maxZ, z + d)
    }
    const zs = laid.entities.map((e) => Number(e.bbox && e.bbox[2])).filter(Number.isFinite)
    if (zs.length) {
      const 目标起点 = Number.isFinite(maxZ) ? maxZ + 6 : 0
      新段下移 = 目标起点 - Math.min(...zs)
      if (新段下移 !== 0) {
        for (const e of laid.entities) {
          const b = e.bbox
          if (!Array.isArray(b) || b.length < 6) continue
          e.bbox = [b[0], b[1], Number(b[2]) + 新段下移, b[3], b[4], b[5]]
        }
      }
    }
  }
  // 【预演】布局是全集的函数：加 3 条也会让其他 100 多条跟着动。
  //   不给预演，AI 只能"摆了才知道代价"（实测有人只想加 3 条，结果整个世界被重排）。
  //   预演算的是同一份布局，只是不调用 world.add / world.update —— 版本号与 checksum 都不动。
  // 【只动一格】place 是全集函数 ⟹ 想挪一格就得重排全片，于是没人敢跑（实测：为挪 60 段，预演会动 361/361、
  //   跨度 702×850→401×216）。做法与 只新增 同源：布局照全集算（格子才是真格子），**写回只过滤到这一格**。
  //   这一格的名单必须按同一套分组算出来，否则"格"名对不上（所以复用 partition，不自己拼 cellKey）。
  //   （只动格 已在「只动一格·判定提前」里判好 —— 一处声明，这里只算它这一格的名单。）
  let 格内ID集 = null
  if (只动格) {
    try {
      for (const b of partition(src, o.groups, { 按坐标: true, vocab: o.vocab, coords: o.coords })) {
        if (String(b.name) === 只动格) { 格内ID集 = new Set((b.list || []).map((e) => String(e.id))); break }
      }
    } catch (error) { 格内ID集 = null }
    if (!格内ID集) return { ok: false, error: 'cell_not_found', 格: 只动格, 提示: '这个格名在按坐标分组里不存在（先 wire_query 看街区表里的名字）' }
  }
  // 【固定区带·落位】主布局算完之后再铺：起x 读的是**避让之后**主清单的真实最右边界，
  //   不是布局目标位 —— 避让会把撞格的主实体往右推，按目标位算出的起x 会被推过去的实体压住。
  //   唯一的调用点就是这里：预演与正式都调它（两处各写一遍 = 两条链路，迟早不同步）。
  //   起x = 主布局 maxX + 2×街宽；z 与主布局同起点（主清单最小 z）。
  const 街宽数 = intOf(o.街宽, DEF.street, 0)
  // 带没铺时的口径只有一处：预演和正式各写一句"为什么不动"，两边迟早说岔（旧账：同一份回执照样复制两份）。
  const 未铺原因 = () => (只新增
    ? '只新增：固定区一个都不动（旧语义）'
    : 格内ID集
      ? '只动一格：固定区不动'
      : '这次主布局没有实体可当 x 基准（无 md 输入），固定区带没铺')
  // 未归类带没铺的理由：与 未铺原因 分开写，因为"没有未归类条"和"没有 z 基准"是两件事，
  // 合成一句话就会让回执在"一条都没有"时也报"没铺"，白吓人。
  // 可铺数 由调用方按"世界认得"过滤后传进来（预演/正式各按自己的播种状态算）。
  const 未归类未铺原因 = (可铺数) => (只新增
    ? '只新增：未归类带一个都不动（旧语义，未归类条这次没有从布局里摘出来）'
    : 格内ID集
      ? '只动一格：未归类带不动（同理，未归类条留在原布局里算）'
      : !未归类.length
        ? '这次布局没有来源「未归类」的实体（一条都不用铺）'
        : !可铺数
          ? '未归类条全是世界不认得的（见 未入册跳过），没有带可铺'
          : !未归类已摘
            ? '未归类条这次没从布局里摘出来（只有全量重排才摘），没有带可铺'
            : '这次主布局没有实体可当 z 基准（没铺出任何坐标格），未归类带没铺')
  const 铺固定带 = (主清单) => {
    if (!带内.length) return null
    // 只新增：已有实体一个都不动（旧语义，见「只新增·定义」）；只动一格：带在各格之外，也不写
    if (只新增 || 格内ID集) return null
    const 箱 = (主清单 || [])
      .map((e) => (e && Array.isArray(e.bbox) && e.bbox.length >= 6 ? e.bbox.map(Number) : null))
      .filter((b) => b && [b[0], b[2], b[3], b[5]].every(Number.isFinite))
    if (!箱.length) return null
    const maxX = Math.max(...箱.map((b) => b[0] + b[3]))
    const minZ = Math.min(...箱.map((b) => b[2]))
    const 起x = Math.round(maxX + 2 * 街宽数)
    const 带 = fixedBand(带内, { 原点: [起x, Math.round(minZ)] })
    return { ...带, 起x }
  }
  // 【未归类带·落位】2026-12-12 tailband-1：来源 '未归类' 的那一组（按坐标的杂项环／groups 漏掉的残余）
  //   不再在主布局里占一条街区的行，改由**与 fixedBand 同一条规则**铺成主布局下方的一块带：
  //   列数 ceil(sqrt(n))、边长 bbox[3]、巷距 = max(巷距, round(10/sqrt(n)))、cell = 最大边长 + 巷距。
  //   为什么不另写一套：同一条式子写两遍，改间距时改一处漏一处，两条带就会长得不一样。
  //   位置口径：起z = 主布局 maxZ + 2×街宽，x 与主布局同起点（主清单最小 x）。
  //   放下方而不是右侧：右侧是固定区的带（fixedBand）；两条带各占一边，才不互相挤。
  //   与 铺固定带 一样只在这里定义、只在 预演／正式 两处各调一次（同一份代码，不是两份）。
  //   尾内 = 已按「世界认得」过滤过的未归类条（由调用方算：预演按"未播种"、正式按"已播种"判）——
  //   文档级条目（type=doc）不进带：它只活在文本层，给它在带里留一格，等于把"无物可写的一格"写进回执。
  const 铺未归类带 = (主清单, 尾内) => {
    if (!未归类.length || !尾内 || !尾内.length) return null
    // 没摘（只新增／只动一格／开关没开）就没有带可铺：那些条还在主布局的 entities 里
    if (!未归类已摘) return null
    // 只新增：已有实体一个都不动（旧语义）；只动一格：带在各格之外，也不写
    if (只新增 || 格内ID集) return null
    const 箱 = (主清单 || [])
      .map((e) => (e && Array.isArray(e.bbox) && e.bbox.length >= 6 ? e.bbox.map(Number) : null))
      .filter((b) => b && [b[0], b[2], b[3], b[5]].every(Number.isFinite))
    if (!箱.length) return null
    const maxZ = Math.max(...箱.map((b) => b[2] + b[5]))
    const minX = Math.min(...箱.map((b) => b[0]))
    // 【2026-12-16 工位7lead 修】未归类带压主布局：
    //   起z 只取 maxZ + 2×街宽，而带子自己有 floors 行（854 条 → 深 228），
    //   带的原点若落在主布局 z 范围内，两带必然互相压（实测 656 对重叠，样例全在主布局里）。
    //   004 的原因是 maxZ 取自主清单，主清单只剩两个小街区时 maxZ 很小，
    //   带子自身的进深没算进去。修法：起z 取 maxZ + 带高 + 2×街宽。
    //   先按起z=maxZ+2×街宽 试算一次拿带子进深，再加回去重铺一遍 —— 只这处改变，其它不动。
    const 试 = fixedBand(尾内, { 原点: [Math.round(minX), Math.round(maxZ + 2 * 街宽数)] })
    const 带深 = Number.isFinite(Number(试 && 试.D)) ? Math.round(Number(试.D)) : 0
    const 起z = Math.round(maxZ + 2 * 街宽数 + 带深)
    const 带 = fixedBand(尾内, { 原点: [Math.round(minX), 起z] })
    return { ...带, 起z }
  }
  // 【写入集·唯一实现】2026-12-11 suo-yin-4：预演原来数的是 laid.entities（布局目标位），
  //   不是"这次写完之后"的世界 —— 按坐标只新增时正式路径一段都不写，预演却报 4 对。
  //   现在预演与正式共用这一份写入集口径，避让也在副本上跑同一份代码，再数写入集。
  const 算写入集 = (list, 新ID集) => (格内ID集
    ? list.filter((e) => e && e.id !== undefined && e.id !== null && 格内ID集.has(String(e.id))
      && (!按坐标只新增 || (新ID集 && 新ID集.has(String(e.id)))))
    : (按坐标只新增
      ? list.filter((e) => e && e.id !== undefined && e.id !== null && 新ID集 && 新ID集.has(String(e.id)))
      : list))
  // 【避让·唯一实现】2026-12-11：原来这里有两段几乎一样的螺旋避让（一段给"只新增"、
  //   一段给全量重排），注释重复、参数各改各的。合成一处，差别只剩**初始占用表**：
  //     · 只新增：从"世界里已有的实体"开始占位（新段不压旧实体；旧的压旧的它管不了）
  //     · 全量：从空表开始（把这次布局内部的重叠也摊开）
  const 避让 = (list, 初始占) => {
    const 占 = Array.isArray(初始占) ? 初始占.slice() : []
    let 挪 = 0
    // 【出声比沉默好】找不到空位时原来静默跳过：那一段保持原重叠位置，回执照样写「已挪开」。
    //   实测 2026-12-11：新增 37 段，回执说 26 段已挪开，数重叠仍报 8 对内部重叠 —— 差额就是静默跳过的。
    const 未避让 = []
    for (const e of list) {
      const b = e && e.bbox
      if (!Array.isArray(b) || b.length < 6) continue
      const w = Number(b[3]), d = Number(b[5])
      const 撞 = (x, z) => 占.some(([ox, oz, ow, od]) =>
        x < ox + ow && ox < x + w && z < oz + od && oz < z + d)
      if (!撞(Number(b[0]), Number(b[2]))) { 占.push([Number(b[0]), Number(b[2]), w, d]); continue }
      // 步长必须 ≥ 自身尺寸：实体宽 3~6 格时固定挪 2 格仍在重叠里
      const 步 = Math.max(2, w + 1, d + 1)
      let 放 = null
      for (let 环 = 1; 环 <= 6 && !放; 环++) {
        for (const [dx, dz] of [[环, 0], [0, 环], [环, 环], [-环, 0], [0, -环]]) {
          const x = Number(b[0]) + dx * 步, z = Number(b[2]) + dz * 步
          if (x < 0 || z < 0) continue
          if (!撞(x, z)) { 放 = [x, z]; break }
        }
      }
      if (放) { e.bbox = [放[0], b[1], 放[1], w, b[4], d]; 占.push([放[0], 放[1], w, d]); 挪 += 1 }
      else 未避让.push(String(e.id))
    }
    return { 挪, 未避让 }
  }
  // 【避让入口】唯一实现见「避让·唯一实现」；这里只管初始占用表怎么建——预演再手抄一遍就是第二次分叉。
  const 跑避让 = (清单, 新ID集) => {
    if ((按坐标只新增 || 格内ID集) && 清单.length) {
      const 初始 = []
      try {
        for (const e of (world.all ? world.all() : [])) {
          if (!e || e.removed || String(e.type) === 'plate') continue
          if (新ID集 && 新ID集.has(String(e.id))) continue
          // 只动一格 · 全量：本格实体是"要写的"，不当旧墙（它们会被避让逐条推开）
          // 【但 只新增 必须当墙】2026-12-11 实测：a895337727d3 与 b2fb848a1e7f 两条真叠在 119/0/21。
          //   原因就是这一行——只新增时格内旧段既不在写入集、又被我排除出占位表 ⟹ 新段正好压上去。
          //   账本里的 bbox 是唯一权威（wire_compute 碰撞 报的 16 对完全重叠是真的）。
          if (按坐标只新增 !== true && 格内ID集 && 格内ID集.has(String(e.id))) continue
          const b = e.bbox
          if (Array.isArray(b) && b.length >= 6) 初始.push([Number(b[0]), Number(b[2]), Number(b[3]), Number(b[5])])
        }
      } catch (error) { /* 读不到就不避让 */ }
      return 避让(清单, 初始)
    }
    if (!按坐标只新增) return 避让(清单.slice().sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1)), [])
    return { 挪: 0, 未避让: [] }
  }
  if (o.预演 === true) {
    // 【重叠数「写完之后」｜算法见「数重叠」】预演与正式同一份写入集；避让只跑副本，不改 laid.entities（跨度/尾巴照旧读布局位）。
    const 预演新ID集 = 按坐标只新增
      ? new Set((laid.entities || []).filter((e) => e && e.id !== undefined && e.id !== null && !world.get(String(e.id))).map((e) => String(e.id)))
      : null
    const 预演全集 = 算写入集(laid.entities, 预演新ID集)
    // 【未入册跳过·预演】与正式同一份过滤（见「只排世界认得的实体」）
    //   候选要并上 未归类组：它摘出来之后就不在 laid.entities 里了，只滤主布局会漏掉带里的 doc。
    const 预演尾内 = 未归类.filter((e) => 世界认得(e, false))
    const 预演未入册 = 挑未入册(未归类已摘 ? 预演全集.concat(未归类) : 预演全集, false)
    const 预演未入册ID集 = new Set(预演未入册.map((e) => String(e && e.id)))
    const 预演写入集 = 预演未入册.length ? 预演全集.filter((e) => 世界认得(e, false)) : 预演全集
    const 预演副本 = 预演写入集.map((e) => ({ ...e, bbox: Array.isArray(e.bbox) ? e.bbox.slice() : e.bbox }))
    跑避让(预演副本, 预演新ID集)
    // 【固定区带·预演】避让跑完再铺（起x 要读避让后的真实最右边界），然后把它并进同一份
    //   写入集去数重叠 —— 主布局压固定区、固定区压主布局，都算在同一个 重叠 里。
    const 预演带 = 铺固定带(预演副本)
    // 【未归类带·预演】与固定区带同一条路：两条都读"避让之后、还没并带"的主清单，
    //   所以固定区带的右扩不会把未归类带的起z 顶下去（起z 的口径是"主布局 maxZ"，不是"世界 maxZ"）。
    const 预演尾带 = 铺未归类带(预演副本, 预演尾内)
    if (预演带) 预演副本.push(...预演带.entities)
    if (预演尾带) 预演副本.push(...预演尾带.entities)
    const ov = 数重叠(world, 预演副本)
    // 「后」的清单：主布局 + 固定区带 + 未归类带（三条都算，否则"扩地之后多宽多深"是假的）
    const 带并 = (laid.entities || []).slice()
    if (预演带) 带并.push(...预演带.entities)
    if (预演尾带) 带并.push(...预演尾带.entities)
    // 尾巴也按过滤后的集合数：未入册的条不占位，不该算"被甩出去的尾巴"
    const 尾报 = 数尾巴(laid.entities, 预演未入册ID集.size ? 预演未入册ID集 : null)
    let 会动 = 0, 会新增 = 0, 不变 = 0
    const 样例 = []
    for (const e of laid.entities) {
      if (!e || e.id === undefined || e.id === null) continue
      // 只动一格：别的格的实体根本不会写，不能算进 会动
      if (格内ID集 && !格内ID集.has(String(e.id))) continue
      const cur = world.get(e.id)
      if (!cur) { 会新增 += 1; continue }
      // 按坐标+只新增：已有实体不写（见「只新增·定义」），其目标坐标只是"参照物"，不算进 会动
      if (按坐标只新增) continue
      if (bboxKey(cur.bbox) === bboxKey(e.bbox)) { 不变 += 1; continue }
      会动 += 1
      if (样例.length < 5) 样例.push({ id: String(e.id), 前: cur.bbox, 后: e.bbox })
    }
    // 【预演也要报跨度】"会动 331 条"说明不了形状对不对 —— 恢复布局时唯一的判据就是宽×深。
    //   2026-12-10 现场：预演只说会动 331，没有跨度，于是"能不能恢复到 581×429"无从判断。
    const spanOf = (ents) => {
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, n = 0
      for (const e of (ents || [])) {
        if (!e || e.removed || String(e.type) === 'plate') continue
        const b = e.bbox
        if (!Array.isArray(b) || b.length < 6) continue
        const x = Number(b[0]), z = Number(b[2]), w = Number(b[3]), d = Number(b[5])
        if (![x, z, w, d].every(Number.isFinite)) continue
        n += 1
        x0 = Math.min(x0, x); x1 = Math.max(x1, x + w)
        z0 = Math.min(z0, z); z1 = Math.max(z1, z + d)
      }
      return n ? (x1 - x0) + '×' + (z1 - z0) : '空'
    }
    return {
      ok: true, 预演: true, 实体: src.length,
      会动, 会新增, 不变,
      街区: laid.stats.districts,
      跨度: {
        前: spanOf(typeof world.all === 'function' ? world.all() : []),
        // 「后」必须算上固定区带：它是这次真要写到那个位置的东西（只新增时带不铺，口径不变）
        后: spanOf(带并),
      },
      // 【跨度口径】2026-12-11 陌生代理读错过：只新增时"会动 0 却显示跨度从 702×832 缩到 369×204"，
      //   它一度以为要重排——其实「后」只算新增集，不是整个世界。写清算的是谁。
      ...(只新增 ? { 跨度口径: '「后」只算这次新增的那些实体，不是整个世界的跨度；会动 0 时世界没变' } : {}),
      // 【口径不许自相矛盾】只动一格时，写到盘上的只有这一格，世界跨度不会变 ——
      //   但上面的「后」是全集布局算出来的，直接读会被当成"世界要缩成 401×237"。
      ...(格内ID集 ? { 跨度口径: '「后」是全集布局算出的跨度，不是这次会写回的跨度；只动一格时只有这一格的 bbox 会变，世界跨度不变（会动 = 这一格要动的条数）' } : {}),
      重叠: ov,
      尾巴: 尾报,
      // 未归类已单独成带之后，这个数在说什么必须写清，否则会被读成"还有 N 条没解决"
      ...(尾报 ? { 尾巴说明: 尾巴还剩说明(未归类, 预演尾带) } : {}),
      // 【未入册跳过】文本层有、世界层没有的那些：布局不再给它们留位，也不进 重叠 / 尾巴 的统计
      ...(预演未入册.length ? {
        未入册跳过: {
          数: 预演未入册.length,
          样例: 预演未入册.slice(0, 5).map((e) => String(e && e.id)),
          说明: 未入册提示,
        },
      } : {}),
      样例,
      // 【固定区】预演要能看见"主布局右侧那块留给谁、多大"—— 不然它只是把重叠从 6 处挪成了"看得见但不知道"。 
      ...(预演带 ? {
        固定区: {
          数: 预演带.数,
          跨度: [预演带.W, 预演带.D],
          起x: 预演带.起x,
          会动: 预演带.entities.filter((e) => {
            const cur = world.get(String(e.id))
            return !cur || bboxKey(cur.bbox) !== bboxKey(e.bbox)
          }).length,
          说明: '固定区（无 md 原文的 section／墓碑／历代助手）由 fixedBand 铺在主布局右侧 + 2×街宽处，'
            + 'ceil(sqrt(n)) 列、cell = 最大边长 + max(巷距, round(10/sqrt(n)))，与语义格同一套规则；'
            + '会动 不算进上面的 会动（那个数只数语义格的输入集）',
        },
      } : (带内.length ? {
        固定区: { 数: 0, 说明: 未铺原因() },
      } : {})),
      // 【未归类带】口径与 固定区 对称：它也是这次真要写到那个位置的东西 —— 不报，重叠就会以
      //   "看得见但不知道是谁"的形式出现（右带那次就是这么被漏掉的）。
      ...(预演尾带 ? {
        未归类带: {
          数: 预演尾带.数,
          跨度: [预演尾带.W, 预演尾带.D],
          起z: 预演尾带.起z,
          会动: 预演尾带.entities.filter((e) => {
            const cur = world.get(String(e.id))
            return !cur || bboxKey(cur.bbox) !== bboxKey(e.bbox)
          }).length,
          说明: '来源「未归类」的实体（按坐标的杂项环／groups 漏掉的残余）由 fixedBand 铺在主布局下方 + 2×街宽处，'
            + '与固定区同一套规则：ceil(sqrt(n)) 列、cell = 最大边长 + max(巷距, round(10/sqrt(n)))、'
            + 'x 与主布局同起点；会动 不算进上面的 会动（那个数只数语义格的输入集）',
        },
      } : (未归类.length ? {
        未归类带: { 数: 0, 说明: 未归类未铺原因(预演尾内.length) },
      } : {})),
      ...布局外字段,
      ...告警字段,
      提示: '这只是算出来的代价，没有写盘（版本与 checksum 未变）。确认要落就再调一次去掉 预演',
    }
  }
  // 【先记下谁是新实体，再播种】2026-12-11 实测踩到：seedWorld 会把缺的实体先塞进来，
  //   之后再用 "!world.get(id)" 去挑新实体就一个都挑不到 ⟹ 布局算出的坐标没写进去（应用 0），
  //   实体停在 seed 给的位置（id 哈希 → z=3434）。所以新实体名单必须在播种**之前**取。
  const 新ID集 = 按坐标只新增
    ? new Set((laid.entities || []).filter((e) => e && e.id !== undefined && e.id !== null && !world.get(String(e.id))).map((e) => String(e.id)))
    : null
  const seeded = seedWorld(world, src)
  // 按坐标+只新增：写入集只留新实体（见「只新增·定义」「算写入集」），已有实体一个都不碰
  const 写入全集 = 算写入集(laid.entities, 新ID集)
  // 【未入册跳过·正式】与预演同一份过滤；必须**播种之后**判 —— seedWorld 已在上一步跑完，
  //   新段此刻已在册；这时候还用不到 world.get 的，就是世界真的不会收的那批（type=doc 等）。
  //   候选并上 未归类组（它摘出来之后不在 laid.entities 里）。
  const 尾内 = 未归类.filter((e) => 世界认得(e, true))
  const 未入册 = 挑未入册(未归类已摘 ? 写入全集.concat(未归类) : 写入全集, true)
  const 写入集 = 未入册.length ? 写入全集.filter((e) => 世界认得(e, true)) : 写入全集
  let 新段挪位 = 0
  let 避让失败 = []
  {
    const 结果 = 跑避让(写入集, 新ID集)
    新段挪位 = 结果.挪
    避让失败 = 结果.未避让
  }
  // 【固定区带·正式】与预演同一条路（同一个 铺固定带）：主布局避让完 → 在它右侧铺带 → 一起写。
  //   不并进 避让 的清单：避让是按 id 排序逐条推的，把带混进去会把它从整齐的方格推散。
  //   也不改 写入集 本身（它可能就是 laid.entities）—— concat 出新数组，免得 数尾巴 把带算成尾巴。
  const 固定带 = 铺固定带(写入集)
  // 【未归类带·正式】与预演同一个 铺未归类带、同一份主清单（写入集 = 避让之后的清单）——
  //   两处各写一遍就是两条链路，迟早一边铺一边不铺。
  const 尾带 = 铺未归类带(写入集, 尾内)
  // 三条 concat 出新数组：不改 写入集 本身（它可能就是 laid.entities，改它会把 尾巴/跨度 的口径带偏）
  const 写入总集 = [...(固定带 ? 写入集.concat(固定带.entities) : 写入集), ...(尾带 ? 尾带.entities : [])]
  const r = applyLayoutToWorld(world, 写入总集)
  const ov = 数重叠(world, 写入总集)
  const bands = districtBands(src, o)
  // 成带的那批按 id 排除出 数尾巴：它们落在大 z 上是**设计**（带在主布局下方），不是被甩出去
  const 尾带ID集 = 尾带 ? new Set(尾带.entities.map((e) => String(e.id))) : null
  const 尾报 = 数尾巴(typeof world.all === 'function' ? world.all() : [], 尾带ID集)
  const unclass = bands.filter((b) => b.未归类).reduce((n, b) => n + b.数量, 0)
  const gate = o.checkers && typeof o.checkers.runAll === 'function' ? o.checkers.runAll(world) : null
  return {
    ok: true,
    实体: src.length,
    重叠: ov,
    尾巴: 尾报,
    // 未归类已单独成带之后，这个数在说什么必须写清，否则会被读成"还有 N 条没解决"
    ...(尾报 ? { 尾巴说明: 尾巴还剩说明(未归类, 尾带) } : {}),
    应用: r.应用,
    新增: seeded.新增 + r.新增,
    未变: r.未变,
    街区: laid.stats.districts,
    宽深比: laid.stats.宽深比,
    // 【改名的那个在这里】place 数的是这次布局的输入集，不是世界全集 —— 与 wire_query 的同名字段不可比。
    未归类_本次布局集: unclass,
    未归类口径: '数的是这次布局的输入集（抽出的 md 段）里连兜底分组都进不去的条数；'
      + '不要拿它跟 wire_query 的 未归类 比（那个数的是世界全集）',
    // 【固定区】旧口径是一个数 + 一句"坐标固定，place 不碰它们"—— 2026-12-12 起不成立了：
    //   它们由 fixedBand 铺在主布局右侧，全量重排会写它们的 bbox。旧的那个数改名 固定区剔除。
    ...(固定.length ? { 固定区剔除: 固定.length, 固定区剔除说明: '这些实体不进语义格的输入（墓碑／设施），改由下面的 固定区 落位' } : {}),
    ...(固定带 ? {
      固定区: {
        数: 固定带.数,
        跨度: [固定带.W, 固定带.D],
        起x: 固定带.起x,
        说明: '固定区（无 md 原文的 section／墓碑／历代助手）与语义格同一套规则铺在主布局右侧：'
          + 'ceil(sqrt(n)) 列、cell = 最大边长 + max(巷距, round(10/sqrt(n)))',
      },
    } : (带内.length ? {
      固定区: { 数: 0, 说明: 未铺原因() },
    } : {})),
    // 【未归类带】与 固定区 对称的一条：主布局下方那块整整齐齐的方块，写清它多大、从哪起。
    ...(尾带 ? {
      未归类带: {
        数: 尾带.数,
        跨度: [尾带.W, 尾带.D],
        起z: 尾带.起z,
        说明: '来源「未归类」的实体（按坐标的杂项环／groups 漏掉的残余）由 fixedBand 铺在主布局下方 + 2×街宽处，'
          + '与固定区同一套规则：ceil(sqrt(n)) 列、cell = 最大边长 + max(巷距, round(10/sqrt(n)))、'
          + 'x 与主布局同起点',
      },
    } : (未归类.length ? {
      未归类带: { 数: 0, 说明: 未归类未铺原因(尾内.length) },
    } : {})),
    ...(新段挪位 ? { 新段挪位: 新段挪位 + ' 段撞了，已在同格内挪开（只挪新段，已有实体一个没动）' } : {}),
    ...(避让失败.length ? {
      避让失败: {
        数量: 避让失败.length,
        样例: 避让失败.slice(0, 5),
        说明: '这 N 段在同格内找不到空位，位置没动、仍然压着别人 —— 不是旧账，是格容量不够；要么把这一格的段搬走，要么加 块/街宽 参数重排',
      },
    } : {}),
    ...(只新增 ? { 只新增: true, 跳过已有, ...(新段下移 ? { 新段下移 } : {}) } : {}),
    违反: gate ? gate.violated.map((v) => v.check + ': ' + String(v.detail || '').slice(0, 80)) : [],
    ...布局外字段,
    // 【未入册跳过】与预演同一份过滤结果（同一函数、同一口径）；重叠/尾巴/应用 都按过滤后的集合算
    ...(未入册.length ? {
      未入册跳过: {
        数: 未入册.length,
        样例: 未入册.slice(0, 5).map((e) => String(e && e.id)),
        说明: 未入册提示,
      },
    } : {}),
    ...告警字段,
    ...(gate ? { 过闸: gate.violated.length === 0 } : {}),
    ...((r.失败.length + seeded.失败.length) ? { 失败: [...seeded.失败, ...r.失败].slice(0, 5) } : {}),
  }
}
// 【数尾巴】意见箱第 4 条：断/界 没填的段会攒成尾巴 —— 12 条卡在 z=782+，宽深都对不上。
//   布局算法把"没坐标"的实体堆在最后一行，回执完全看不出来，于是没人知道该补哪 12 条的坐标。
//   这里只做一件事：把主跨度之外的实体点名报出来（有界：前 5 个）。
//   不修几何、不猜坐标 —— 补坐标是人的决定，工具只负责让这件事可见。
//   2026-12-12 tailband-1：加可选的 排除 集 —— 未归类条已经由「未归类带」有意铺在主布局下方，
//   它们 z 最大是**设计**，再数成尾巴就是让回执和改动互相打脸。
function 数尾巴(list, 排除) {
  const 跳过 = 排除 instanceof Set ? 排除 : null
  const 箱 = (list || [])
    .filter((e) => e && !e.removed && String(e.type) !== 'plate' && Array.isArray(e.bbox) && e.bbox.length >= 6)
    .filter((e) => !(跳过 && 跳过.has(String(e.id))))
    .map((e) => ({ id: String(e.id), x: Number(e.bbox[0]), z: Number(e.bbox[2]), w: Number(e.bbox[3]), d: Number(e.bbox[5]) }))
    .filter((e) => [e.x, e.z, e.w, e.d].every(Number.isFinite))
  if (箱.length < 4) return null
  const zs = 箱.map((e) => e.z).sort((a, b) => a - b)
  // 主跨度取 z 的第 90 百分位：超过它的就算是"尾巴"
  const 界 = zs[Math.floor((zs.length - 1) * 0.9)]
  const 尾 = 箱.filter((e) => e.z > 界)
  if (!尾.length) return null
  return {
    数量: 尾.length,
    主跨度到: 界,
    样例: 尾.slice(0, 5).map((e) => ({ id: e.id, z: e.z })),
    提示: '这些实体落在主跨度之外（多半是 断/界 没填、被兜底堆到尾巴）。补上坐标再 place，别让它们一直挂着。',
  }
}

// 【尾巴还剩说明】未归类单独成带之后，回执里那个 尾巴 数是在说什么 —— 不解释就会被读成"还有 N 条没解决"。
//   两种情况的答案完全不同：带铺了 → 剩下的是主布局自己 z 分布的长尾；带没铺 → 剩的就是未归类那批。
function 尾巴还剩说明(未归类, 带) {
  const n = Array.isArray(未归类) ? 未归类.length : 0
  return 带
    ? '未归类 ' + n + ' 条已由「未归类带」铺在主布局下方（起z ' + 带.起z + '），不再算尾巴；'
      + '这里剩的是主布局自己 z 落在 90 分位之外的段落 —— 数尾巴 的口径是 z 分位、不是"没坐标"，'
      + '要收回来就补 断/界 或调 块/街宽'
    : '未归类 ' + n + ' 条这次没有成带（原因见 未归类带.说明），它们仍在主布局之外、照旧算尾巴'
}
