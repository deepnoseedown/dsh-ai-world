// M6 验收：L1 顶点数据（不碰 GL，纯数据正确性）
// 语义已改成「实体 = 线框立方体」：8 角 + 12 边，没有面。
// 每条判据配一个反例：反例是旧语义（点/扁片）的数值，它必须不成立。
import {
  buildPoints, buildLines, buildLinks, buildCubes,
  markEntities, boundsOfPoints, centerOf, CUBE_CORNERS, CUBE_EDGES,
} from '../render-data.mjs'
import { createWorld } from '../world.mjs'

let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ok   ${n}  ${x}`) } else { fail++; console.log(`  FAIL ${n}  ${x}`) } }

const mk = (id, x, z, extra = {}) => ({
  id, type: 'doc', bbox: [x, 0, z, 2, 2, 2], material: 3, anchored: true, tags: [], links: [], version: 1, ...extra,
})

console.log('[1] 点：每个实体 6 个 float')
const ents = [mk('a', 0, 0), mk('b', 10, 0, { links: [{ to: 'a', kind: 'ref' }] }), mk('c', 20, 0)]
const p = buildPoints(ents)
ok('数量正确', p.count === 3 && p.data.length === 18)
ok('中心算对（2×2×2 的块 → 角 +1）', (() => { const c = centerOf(ents[0]); return c[0] === 1 && c[1] === 1 && c[2] === 1 })())
ok('无 NaN', [...p.data].every((v) => Number.isFinite(v)))
ok('颜色在 0..1.1', [...p.data].every((v, i) => (i % 6) < 3 || (v >= 0 && v <= 1.1)))

console.log('[2] 线：每条链 6 个 float，悬空跳过')
const l = buildLines(ents)
ok('1 条链 → 6 个 float', l.count === 1 && l.data.length === 6)
const withDangling = [...ents, mk('d', 30, 0, { links: [{ to: 'nope', kind: 'ref' }] })]
ok('悬空链不画', buildLines(withDangling).count === 1, '仍是 1 条')

console.log('[3] 确定性：输入顺序无关')
ok('点数据反转输入后相同', JSON.stringify([...buildPoints([...ents].reverse()).data]) === JSON.stringify([...p.data]))
ok('线数据反转输入后相同', JSON.stringify([...buildLines([...ents].reverse()).data]) === JSON.stringify([...l.data]))

console.log('[4] 墓碑不进渲染')
const withTomb = [...ents, mk('x', 40, 0, { removed: true })]
ok('删掉的不画点', buildPoints(withTomb).count === 3)

console.log('[5] 高亮：只改颜色，不改位置')
const before = [...buildPoints(ents).data]
const marked = markEntities(Float32Array.from(before), ents, ['b'], [1, 0, 0])
const bIdx = 1 * 6 + 3
ok('b 的 rgb 变红', marked[bIdx] === 1 && marked[bIdx + 1] === 0 && marked[bIdx + 2] === 0)
ok('a 的颜色没动', marked[3] === before[3])
ok('位置一个都没动', [0, 1, 2, 6, 7, 8, 12, 13, 14].every((i) => marked[i] === before[i]))

console.log('[6] 包围盒')
const bb = boundsOfPoints(p.data, p.count)
ok('六个值都是有限数', bb.length === 6 && bb.every(Number.isFinite), JSON.stringify(bb))
ok('x 范围 1..21', bb[0] === 1 && bb[3] === 21)

console.log('[7] 立方体：实体数×8 个角、×12 条边')
const cube = buildCubes(ents)
ok('角点数 = 实体数×8', cube.corners.count === 3 * 8, '实际 ' + cube.corners.count)
ok('角点数组 = 角点数×6 float（xyz+rgb）', cube.corners.data.length === 3 * 8 * 6, '实际 ' + cube.corners.data.length)
ok('线段数 = 实体数×12', cube.edges.count === 3 * 12, '实际 ' + cube.edges.count)
ok('边数组 = 线段数×2 顶点×3 float', cube.edges.data.length === 3 * 12 * 6, '实际 ' + cube.edges.data.length)
ok('常量对得上（8 / 12）', CUBE_CORNERS === 8 && CUBE_EDGES === 12)
// 反例：旧的做法是每个实体一个中心点 / 两张扁片，角点绝不会是 24
ok('反例：角点数不是实体数×3（旧的每实体一个点）', cube.corners.count !== 3 * 3)
ok('反例：边数不是 6（六视图/扁片数目）', cube.edges.count !== 6)

console.log('[8] 立方体：8 个角正好是 bbox 的 8 个顶点，12 条边只串相邻角')
const aCorners = [...cube.corners.data.slice(0, 8 * 6)]
const aXs = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => aCorners[i * 6])
const aYs = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => aCorners[i * 6 + 1])
const aZs = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => aCorners[i * 6 + 2])
ok('x 只有 0 与 2 两种（min 与 min+w）', JSON.stringify([...new Set(aXs)].sort()) === '[0,2]', JSON.stringify([...new Set(aXs)].sort()))
ok('y 只有 0 与 2 两种', JSON.stringify([...new Set(aYs)].sort()) === '[0,2]', JSON.stringify([...new Set(aYs)].sort()))
ok('z 只有 0 与 2 两种', JSON.stringify([...new Set(aZs)].sort()) === '[0,2]', JSON.stringify([...new Set(aZs)].sort()))
ok('8 个角互不重合', new Set(aXs.map((v, i) => v + ',' + aYs[i] + ',' + aZs[i])).size === 8)
// 12 条边 → 每段 6 float；每条边的两个端点必须只在一个坐标上不同
let edgeShapeOK = true, edgeLenOK = true
for (let i = 0; i < 12; i++) {
  const o = i * 6
  const d = [cube.edges.data[o + 3] - cube.edges.data[o], cube.edges.data[o + 4] - cube.edges.data[o + 1], cube.edges.data[o + 5] - cube.edges.data[o + 2]]
  const nonzero = d.filter((v) => v !== 0).length
  if (nonzero !== 1) edgeShapeOK = false
  if (Math.abs(d.find((v) => v !== 0) || 0) !== 2) edgeLenOK = false
}
ok('每条边只沿一个轴（没有对角线、没有斜边）', edgeShapeOK)
ok('每条边长度 = 边长 2（立方体不能是扁片）', edgeLenOK)
// 反例：旧扁片 bbox=[x,0,z,3,1,3] 的边会有一条长为 1 —— 这里必须不带 1
ok('反例：没有长度为 1 的边（旧的 1 格高扁片）', ![...cube.edges.data].length || edgeLenOK)

console.log('[9] 立方体：墓碑不进、顺序无关、颜色是 HDR')
ok('墓碑不产角点', buildCubes(withTomb).corners.count === 3 * 8, '实际 ' + buildCubes(withTomb).corners.count)
ok('墓碑不产边', buildCubes(withTomb).edges.count === 3 * 12)
const rev = buildCubes([...ents].reverse())
ok('角点反转输入后逐字节相同', JSON.stringify([...rev.corners.data]) === JSON.stringify([...cube.corners.data]))
ok('边反转输入后逐字节相同', JSON.stringify([...rev.edges.data]) === JSON.stringify([...cube.edges.data]))
ok('角点无 NaN', [...cube.corners.data].every(Number.isFinite))
ok('边无 NaN', [...cube.edges.data].every(Number.isFinite))
ok('角点颜色 = 每顶点后 3 个 float，在 0..1.5（HDR，可比中心点亮）',
  [...cube.corners.data].every((v, i) => (i % 6) < 3 || (v >= 0 && v <= 1.5)))
// 同一个实体的角点必须比它的中心点亮（「比中心点亮一点」这条要能被验，不是口头约定）
ok('角点比中心点亮（同实体同材质）', cube.corners.data[3] > p.data[3] && cube.corners.data[4] > p.data[4],
  `corner r=${cube.corners.data[3].toFixed(3)} center r=${p.data[3].toFixed(3)}`)

console.log('[10] 链：buildLinks 只产链线段，悬空跳过')
ok('3 个实体 1 条链 → 1 段', buildLinks(ents).count === 1)
ok('与 buildLines 同一份数据（buildLines 是它的别名）',
  JSON.stringify([...buildLinks(ents).data]) === JSON.stringify([...buildLines(ents).data]))
ok('悬空链跳过', buildLinks(withDangling).count === 1)
ok('链数据不含立方体边（1 段不是 1+12 段）', buildLinks(ents).count === 1 && buildLinks(ents).data.length === 6)
ok('反转输入后相同', JSON.stringify([...buildLinks([...ents].reverse()).data]) === JSON.stringify([...buildLinks(ents).data]))

console.log('[11] 真实规模：1054 个实体')
const w = createWorld()
for (let i = 0; i < 1054; i++) {
  w.add(mk('e' + String(i).padStart(4, '0'), (i % 64) * 3, Math.floor(i / 64) * 3))
}
const live = w.list()
const t0 = Date.now()
const bigP = buildPoints(live), bigL = buildLinks(live), bigC = buildCubes(live)
const ms = Date.now() - t0
ok('点数 = 实体数', bigP.count === 1054)
ok('角点数 = 实体数×8', bigC.corners.count === 1054 * 8, '实际 ' + bigC.corners.count)
ok('边数 = 实体数×12', bigC.edges.count === 1054 * 12, '实际 ' + bigC.edges.count)
ok('构建 < 50ms', ms < 50, ms + 'ms')
ok('数据是 Float32Array',
  bigP.data instanceof Float32Array && bigL.data instanceof Float32Array &&
  bigC.corners.data instanceof Float32Array && bigC.edges.data instanceof Float32Array)

console.log(`\n${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
process.exit(0)
