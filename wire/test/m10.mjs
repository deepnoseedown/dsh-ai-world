// M10 验收：AI 决定「什么知识放在哪」—— wire_query（只回结论）+ wire_place（照意图落位）。
// 不开浏览器、不加载 DSH：验的是工具真正调用的那层内核（semantic-layout 的
// wireQueryPayload / wirePlacePayload），不是另写一份复刻 —— 复刻件迟早和工具分叉。
// 每条判据都配反例：探针先在同一个判据上抓出一个已知的坏样本，才算"会报警"。
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  layoutBySemantics, districtBands, querySummary, wireQueryPayload,
  wirePlacePayload, seedWorld, applyLayoutToWorld,
} from '../semantic-layout.mjs'
import { createWorld } from '../world.mjs'
import { runAll } from '../checkers.mjs'

let pass = 0, fail = 0
const ok = (n, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${n}  ${extra}`) }
  else { fail++; console.log(`  FAIL ${n}  ${extra}`) }
}

// ---------------------------------------------------------------- 夹具
// bbox 全部落在同一格 (5,0,5)：这正是 extract 出来的"哈希乱撒/挤成一坨"现场，
// 它同时是后面几条判据的坏样本（不落位就该被判成没动）。
const mk = (file, id, s = 2) => ({
  id, type: 'section', version: 1, vertices: [], edges: [], faces: [],
  file, tags: ['t'], material: 7, anchored: true, damaged: false,
  links: [], updated_at: 0, actor: 'm10',
  bbox: [5, 0, 5, s, s, s],
})
const ENT = [
  mk('A/a1.md', 'a1', 3), mk('A/a2.md', 'a2'),
  mk('B/b1.md', 'b1', 4),
  mk('C/c1.md', 'c1'), mk('C/c2.md', 'c2'), mk('C/c3.md', 'c3', 5),
]
const IDS = ENT.map((e) => e.id)
const json = (v) => JSON.stringify(v)
const J = (es) => json(es.map((e) => e.id).sort())
const same = (a, b) => json(a) === json(b)

// ---------------------------------------------------------------- 探针
const boxOf = (es) => ({
  xmin: Math.min(...es.map((e) => e.bbox[0])),
  xmax: Math.max(...es.map((e) => e.bbox[0] + e.bbox[3])),
  zmin: Math.min(...es.map((e) => e.bbox[2])),
  zmax: Math.max(...es.map((e) => e.bbox[2] + e.bbox[5])),
})
// 摆放顺序 = 先上后下、先左后右（行 = z，列 = x）。这是"AI 给的键序"落成位置的唯一可读证据。
const orderOf = (laid, named) => {
  const boxes = named.map(([name, ids]) => ({ name, ...boxOf(laid.filter((e) => ids.includes(e.id))) }))
  return boxes.slice().sort((a, b) => (a.zmin - b.zmin) || (a.xmin - b.xmin)).map((b) => b.name)
}
// 反查：某个位置盒子里到底有谁（判"路人有没有混进别人街区"）
const inBox = (e, b) =>
  e.bbox[0] >= b.xmin && e.bbox[0] + e.bbox[3] <= b.xmax &&
  e.bbox[2] >= b.zmin && e.bbox[2] + e.bbox[5] <= b.zmax

const G = { 甲: ['a1', 'a2'], 乙: ['b1'], 丙: ['c1', 'c2', 'c3'] }
const GIDS = [['甲', ['a1', 'a2']], ['乙', ['b1']], ['丙', ['c1', 'c2', 'c3']]]
const Grev = { 丙: G.丙, 乙: G.乙, 甲: G.甲 }

// ---------------------------------------------------------------- [1] 键序 = 摆放顺序
console.log('[1] groups 键序 A,B,C → 摆放顺序就是 A,B,C；键序倒过来 → 摆放也倒过来')
const r1 = layoutBySemantics(ENT, { groups: G })
const ord1 = orderOf(r1.entities, GIDS)
ok('摆放顺序 = 键序（甲 → 乙 → 丙）', same(ord1, ['甲', '乙', '丙']), ord1.join(' | '))
const r1r = layoutBySemantics(ENT, { groups: Grev })
const ord1r = orderOf(r1r.entities, GIDS)
ok('键序倒过来 → 摆放顺序也倒（丙 → 乙 → 甲）', same(ord1r, ['丙', '乙', '甲']), ord1r.join(' | '))
ok('键序不同 → 输出逐字节不同（否则"按键序"等于没生效）', json(r1) !== json(r1r))
// 反例：同一个探针，拿"倒过来的摆放"去对"原来的键序"，必须报不一致
ok('反例：探针拿倒排摆放对原键序 → 判为不一致（这条判据真的会响）', !same(ord1r, ['甲', '乙', '丙']), ord1r.join(' | '))
// 反例：不传 groups → 退回目录兜底，摆放顺序必须变成目录名排序（A,B,C），不是 groups 的键序
const rd = layoutBySemantics(ENT)
ok('反例：不传 groups → 退回目录口径（A → B → C）',
  same(orderOf(rd.entities, [['A', ['a1', 'a2']], ['B', ['b1']], ['C', ['c1', 'c2', 'c3']]]), ['A', 'B', 'C']))
ok('路人没混进别人街区（每个盒子里只有它点名的实体）',
  GIDS.every(([, ids]) => {
    const b = boxOf(r1.entities.filter((e) => ids.includes(e.id)))
    return same(r1.entities.filter((e) => inBox(e, b)).map((e) => e.id).sort(), ids.slice().sort())
  }))

// ---------------------------------------------------------------- [2] 未归类
console.log('[2] groups 漏掉的实体 → 进「未归类」，且排在最后')
const Gmiss = { 甲: ['a1', 'a2'], 乙: ['b1'] }        // 漏 c1/c2/c3
const r2 = layoutBySemantics(ENT, { groups: Gmiss })
const b2 = districtBands(ENT, { groups: Gmiss })
const missBand = b2.filter((x) => x.未归类)
const namedBoxes = [['甲', ['a1', 'a2']], ['乙', ['b1']]]
  .map(([, ids]) => boxOf(r2.entities.filter((e) => ids.includes(e.id))))
ok('漏 3 个 → districtBands 里出现一条「未归类」，数量 = 3',
  missBand.length === 1 && missBand[0].名 === '未归类' && missBand[0].数量 === 3,
  missBand.map((x) => `${x.名}=${x.数量}`).join(' '))
const missEs = r2.entities.filter((e) => ['c1', 'c2', 'c3'].includes(e.id))
const keptZmax = Math.max(...namedBoxes.map((b) => b.zmax))
ok('未归类排在最后（z 全在被点名街区之后）', Math.min(...missEs.map((e) => e.bbox[2])) > keptZmax,
  `未归类 z=${missEs.map((e) => e.bbox[2]).join(',')} 前段 zmax=${keptZmax}`)
ok('未归类一个不少、也没吞掉别人的实体（6 个全在，各归各位）',
  r2.entities.length === 6 && same(orderOf(r2.entities, [...GIDS.filter(([n]) => n !== '丙'), ['未归类', ['c1', 'c2', 'c3']]]), ['甲', '乙', '未归类']))
// 反例：全覆盖时不产生未归类
const b2full = districtBands(ENT, { groups: G })
ok('反例：groups 全覆盖 → 一条未归类都没有', b2full.every((x) => !x.未归类) && b2full.length === 3,
  b2full.map((x) => `${x.名}=${x.数量}`).join(' '))
ok('反例：querySummary 对全覆盖报 未归类=0，对漏掉的报 3',
  querySummary(ENT, { groups: G }).未归类 === 0 && querySummary(ENT, { groups: Gmiss }).未归类 === 3)

// ---------------------------------------------------------------- [3] 目录前缀
console.log('[3] groups 里给「目录前缀」也认：传 "资料组" 命中 资料组/xx.* 的所有实体')
const PENT = [
  mk('资料组/00-主档.txt', 'p1'),
  mk('资料组/00-主档.txt', 'p2'),
  mk('资料组/01-条目.txt', 'p3'),
  mk('资料组二/x.md', 'p4'),          // 相邻目录，不许被前缀吞掉（段边界）
  mk('根/杂.md', 'p5'),
]
const b3 = districtBands(PENT, { groups: { 主档: ['资料组'] } })
ok('前缀 "资料组" 命中 3 个（两个文件里的实体都算）且不含 资料组二',
  b3.some((x) => x.名 === '主档' && x.数量 === 3) && b3.find((x) => x.未归类).数量 === 2,
  b3.map((x) => `${x.名}=${x.数量}`).join(' '))
// 反例：只给 "资料" → 一个都不命中（前缀必须按段边界，不能当前缀字符串的 startsWith）
const b3bad = districtBands(PENT, { groups: { 主档: ['资料'] } })
ok('反例：前缀 "资料" → 命中 0，5 个全进未归类', b3bad.find((x) => x.名 === '主档').数量 === 0 && b3bad.find((x) => x.未归类).数量 === 5,
  b3bad.map((x) => `${x.名}=${x.数量}`).join(' '))
// 实体 id 与目录前缀同在一张规则表里也能混用（id 精确命中 + 前缀命中）
const b3mix = districtBands(PENT, { groups: { 混: ['p3', '根'] } })
ok('反例/混用：id 与目录前缀混在一张规则表里 → 命中 2', b3mix.find((x) => x.名 === '混').数量 === 2,
  b3mix.map((x) => `${x.名}=${x.数量}`).join(' '))

// ---------------------------------------------------------------- [4] 落位写进世界
console.log('[4] place 之后：checksum 变了、version 增加、delta 里有 field=bbox')
const w = createWorld({ actor: 'm10' })
const seeded = seedWorld(w, ENT)                 // 世界本来没有：先按哈希落点入册（add）
const cs0 = w.checksum(), wv0 = w.worldVersion()
const ver0 = Object.fromEntries(ENT.map((e) => [e.id, w.get(e.id).version]))
const laid = layoutBySemantics(ENT, { groups: G })
const movedIds = laid.entities.filter((e) => json(w.get(e.id).bbox) !== json(e.bbox)).map((e) => e.id)
const r4 = applyLayoutToWorld(w, laid.entities)
ok('入册 6 个（世界从空到有）', seeded.新增 === 6 && seeded.失败.length === 0, `新增=${seeded.新增}`)
ok('落位后每个实体的 bbox = 布局坐标',
  laid.entities.every((e) => json(w.get(e.id).bbox) === json(e.bbox)))
ok('checksum 变了（不是原地不动）', w.checksum() !== cs0, `${cs0} → ${w.checksum()}`)
ok('世界版本前移 = 落位真的留了日志', w.worldVersion() > wv0, `v${wv0} → v${w.worldVersion()}`)
ok('应用数 = 真正移动的实体数', r4.应用 === movedIds.length && r4.应用 === 6, `应用=${r4.应用} 期望=${movedIds.length}`)
ok('每个改动的实体 version +1',
  movedIds.every((id) => w.get(id).version === ver0[id] + 1),
  movedIds.map((id) => `${id}:${ver0[id]}→${w.get(id).version}`).join(' '))
const bboxDeltas = w.deltas().filter((d) => d.act === 'update' && d.field === 'bbox')
ok('delta 里有 field=bbox 的记录，条数 = 应用数', bboxDeltas.length === r4.应用 && bboxDeltas.length > 0, `${bboxDeltas.length} 条`)
ok('bbox delta 的 new 就是布局坐标（不是旧位置）',
  bboxDeltas.every((d) => {
    const want = laid.entities.find((e) => e.id === d.id)
    return want && same(JSON.parse(d.new), want.bbox)
  }))
// 反例：只入册不落位 → checksum 一动不动（证明"变了"来自坐标，不是来自调用过 applyLayoutToWorld）
const w2 = createWorld({ actor: 'm10' })
seedWorld(w2, ENT)
const csB = w2.checksum()
seedWorld(w2, ENT)
ok('反例：只入册（重复 seed）→ checksum 不变，新增 0', w2.checksum() === csB && seedWorld(w2, ENT).新增 === 0)

// ---------------------------------------------------------------- [5] 幂等
console.log('[5] 幂等：同样的 groups 再 place 一次 → 位置不变、checksum 不变')
const cs1 = w.checksum(), wv1 = w.worldVersion(), n1 = w.deltas().length
const r5 = applyLayoutToWorld(w, laid.entities)     // 同一份布局再落一次
ok('第二次：应用 0、未变 6', r5.应用 === 0 && r5.未变 === 6, `应用=${r5.应用} 未变=${r5.未变}`)
ok('checksum 不变、世界版本不变、日志一行没长',
  w.checksum() === cs1 && w.worldVersion() === wv1 && w.deltas().length === n1,
  `${cs1} 版本=${wv1} 日志=${n1}`)
ok('位置一字未动', laid.entities.every((e) => json(w.get(e.id).bbox) === json(e.bbox)))
// 反例①：不跳过「位置没变」的 update（硬写一遍同样的 bbox）→ checksum 必须变
const before = w.checksum()
w.update('a1', { bbox: w.get('a1').bbox })
ok('反例：硬写同样的 bbox → checksum 变（幂等来自"跳过"，不是巧合）', w.checksum() !== before,
  `${before} → ${w.checksum()}`)
// 反例②：改一个街区的顺序（键序 甲乙丙 → 丙乙甲）→ checksum 必须变、应用必须 > 0
const csBeforeSwap = w.checksum()
const laidSwap = layoutBySemantics(ENT, { groups: Grev })
const r5b = applyLayoutToWorld(w, laidSwap.entities)
ok('反例：键序倒过来再落 → 应用 > 0 且 checksum 变',
  r5b.应用 > 0 && w.checksum() !== csBeforeSwap, `应用=${r5b.应用} ${csBeforeSwap} → ${w.checksum()}`)
ok('反例：倒序后仍是全部 6 个实体、一个不丢', w.all().length === 6 && same(w.all().map((e) => e.id).sort(), IDS.slice().sort()))
// 落回原顺序，供下一条判据用
applyLayoutToWorld(w, laid.entities)

// ---------------------------------------------------------------- [6] query 只回结论
console.log('[6] wire_query：只回结论，不回原料（无逐个实体 id，JSON < 8000 字符）')
// 1060 个实体 / 11 个街区（照抄真实数据的规模与分布：最大一个街区 531 个）
const SIZES = [45, 8, 64, 8, 18, 99, 21, 90, 6, 170, 531]
const pad = (n, w) => String(n).padStart(w, '0')
const BIG = (() => {
  const out = []
  SIZES.forEach((n, d) => {
    const first = `E${pad(d, 2)}N000`
    for (let i = 0; i < n; i++) {
      const e = mk(`D${pad(d, 2)}/f${pad(i, 3)}.md`, `E${pad(d, 2)}N${pad(i, 3)}`, i === 0 ? 3 : 2)
      // 每 10 个指回本街区第一个：不配链的夹具会让「链总数报出来了」变成 0 === 0 的空判据
      if (i > 0 && i % 10 === 0) e.links = [{ to: first, kind: 'ref' }]
      out.push(e)
    }
  })
  return out
})()
const p6 = wireQueryPayload(BIG)
const s6 = json(p6)
ok('实体数报了 1060', p6.实体 === 1060 && BIG.length === 1060, `${p6.实体}`)
ok('有「街区」字段且是数组', Array.isArray(p6.街区) && p6.街区.length === 11, `街区=${p6.街区.length}`)
ok('JSON 长度 < 8000 字符', s6.length < 8000, `${s6.length} 字符`)
ok('街区按数量降序（最多 20 个）',
  p6.街区.length <= 20 && p6.街区.every((b, i) => i === 0 || p6.街区[i - 1].数量 >= b.数量),
  p6.街区.map((b) => b.数量).join(','))
ok('街区里带 名/数量/目录 三样', p6.街区.every((b) => typeof b.名 === 'string' && Number.isInteger(b.数量) && typeof b.目录 === 'string'),
  json(p6.街区[0]))
ok('标签样本 ≤ 10 个', Array.isArray(p6.标签样本) && p6.标签样本.length <= 10, `${p6.标签样本.length} 个`)
ok('链总数报出来了（= 所有 links 之和）', p6.链 === BIG.reduce((n, e) => n + e.links.length, 0), `${p6.链}`)
ok('链总数不是 0（这条判据不是空判据）', p6.链 > 0, `${p6.链} 条`)
ok('提示指向 wire_place', typeof p6.提示 === 'string' && p6.提示.includes('wire_place'))
// 硬要求：一个实体 id 都不许出现在返回里（1060 个 id 会把上下文撑爆）
const leaked = BIG.filter((e) => s6.includes(e.id)).map((e) => e.id)
ok('没有逐个实体 id 的完整列表（一个 id 都没出现）', leaked.length === 0, leaked.slice(0, 3).join(',') || '0 个泄漏')
// 反例：把原料（全部 id）拼进去，长度必须越过 8000 —— 这条阈值判据会响
ok('反例：把 1060 个 id 直接拼进 JSON → 长度越过 8000（判据真的会响）', json(BIG.map((e) => e.id)).length > 8000,
  `${json(BIG.map((e) => e.id)).length} 字符`)
// 反例：街区多于 20 个时只回 20 条，且把"一共几个"另报出来（否则 20 会被读成"就这些"）
const MANY = (() => {
  const out = []
  for (let d = 0; d < 30; d++) out.push(mk(`M${pad(d, 2)}/x.md`, `MN${pad(d, 2)}`))
  return out
})()
const p6b = wireQueryPayload(MANY)
ok('反例：30 个街区 → 只回 20 条，街区总数报 30', p6b.街区.length === 20 && p6b.街区总数 === 30,
  `街区=${p6b.街区.length} 总数=${p6b.街区总数}`)

// ---------------------------------------------------------------- [7] place 全链路 + 闸
console.log('[7] 全链路：wirePlacePayload 一次跑完（布局→入册→落位→六检查器）')
const w7 = createWorld({ actor: 'm10' })
const p7 = wirePlacePayload(w7, BIG, { checkers: { runAll } })
ok('返回体带齐 应用/街区/宽深比/未归类/违反',
  p7.ok === true && Number.isInteger(p7.应用) && Number.isInteger(p7.街区) && typeof p7.宽深比 === 'number'
  && Number.isInteger(p7.未归类) && Array.isArray(p7.违反), json(p7).slice(0, 160))
// 【为什么不是「应用 = 1060」】夹具的哈希落点全是 (5,0,5)，而某个街区的 (col 1, row 1)
// 落点算出来正好也是 (5,0,5) —— 那个实体的位置真的没变，跳过 update 才是对的。
// 所以判据是「入册 1060 = 应用 + 未变」，不是「应用 1060」：把这一点写死，
// 以后谁把"跳过没变的"去掉，这条会立刻红。
ok('1060 个实体全部入册（应用 + 未变 = 1060，未归类 0）',
  p7.新增 === 1060 && p7.应用 + p7.未变 === 1060 && p7.未归类 === 0,
  `新增=${p7.新增} 应用=${p7.应用} 未变=${p7.未变} 未归类=${p7.未归类}`)
ok('11 个街区、宽深比落在 0.4 ~ 2.5（是一片大陆，不是一根走廊）',
  p7.街区 === 11 && p7.宽深比 >= 0.4 && p7.宽深比 <= 2.5, `街区=${p7.街区} 宽深比=${p7.宽深比}`)
ok('六检查器全过（落位只走 update，日志推得出当前世界）', p7.违反.length === 0 && p7.过闸 === true,
  p7.违反.slice(0, 3).join(' ; ') || '0 处违反')
// 反例：绕开日志直接改对象（assume bbox 直接赋值）→ 同一个闸必须报违反
const victim = w7.all()[0]
victim.bbox = [victim.bbox[0] + 777, 0, victim.bbox[2], victim.bbox[3], victim.bbox[3], victim.bbox[3]]
const bad7 = runAll(w7)
ok('反例：直接改对象不留 delta → 闸报违反（证明"只走 update"不是空话）', bad7.violated.length > 0,
  bad7.violated.map((v) => v.check).join(',') || '闸没响 ← 失效')

// ---------------------------------------------------------------- [8] 工具接线（静态）
console.log('[8] 工具接线：index.js 里两个工具真的注册了，place 走的是内核')
const idx = fs.readFileSync(fileURLToPath(new URL('../../index.js', import.meta.url)), 'utf8')
ok("wire_query 经 dispatcher 可调（wire 注册 + query 路由 + 具名实现）", /wireQueryExecute/.test(idx) && /query:/.test(idx))
ok("注册了 wire_place 工具，且参数含 groups / cols / 街宽 / dir",
  /name:\s*'wire_place'/.test(idx) && /groups:/.test(idx) && /cols:/.test(idx) && /街宽:/.test(idx) && /dir:/.test(idx))
ok('两个工具都调内核，不另写一份统计/写入',
  /wireQueryPayload\(/.test(idx) && /wirePlacePayload\(/.test(idx))
// 反例：内核里 bbox 的唯一写入口就是 world.update（grep 到直接赋值就该红）
const core = fs.readFileSync(fileURLToPath(new URL('../semantic-layout.mjs', import.meta.url)), 'utf8')
ok('反例：内核里没有「直接写 bbox」的旁路（只有 world.update(id,{bbox})）',
  !/\.bbox\s*=[^=]/.test(core) && /world\.update\(e\.id,\s*\{\s*bbox:\s*e\.bbox\s*\}\)/.test(core))

console.log(`\n${pass} pass, ${fail} fail`)
// 判据若从不拒绝 = 闸是装饰 = 不算过
if (fail > 0) process.exit(1)
process.exit(0)
