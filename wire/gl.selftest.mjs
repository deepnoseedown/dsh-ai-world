// gl.mjs 自测：假 GL（每个方法 no-op + 关键计数），把 init/flush/draw/dispose 全跑通。
// 验的不是「能不能编译」（那是真编译层的事），是这五件：
//   一次数据变化=一次上传 · 每帧五趟绘制（地基/网格/角点/边/链）· 空数据只剩两趟 ·
//   边与链共用同一个 program（只多一次 drawArrays）· 状态进出同一份（尤其地基那一趟翻的深度状态）·
//   dispose 后不抛。
// 地基这一版额外验六件（每条都配反例）：
//   固定边长 max(2048, ceil(跨度×1.6/64)×64) · 以数据为中心 · 边线四条都在 ·
//   棋盘格在片元里用 fract 算（顶点里没有逐 chunk 色）· 仍然每帧五趟 · 上传长度 = 精确算式。
// 每一条判据都配一个反例：反例是「旧行为的数值 / 错的那一侧」，它必须不成立。
import { readFileSync } from 'node:fs'
import { createPass, CELL, PLATE_MIN_SPAN, PLATE_GROW, PLATE_CHECK_AMP, BORDER_GAIN, BORDER_SEGS } from './gl.mjs'
import { CHUNK } from './chunk.mjs'

let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ok   ${n}  ${x}`) } else { fail++; console.log(`  FAIL ${n}  ${x}`) } }
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps
const maxOf = (rgb) => Math.max(rgb[0], rgb[1], rgb[2])

// ---------------------------------------------------------------- 规格算式
// 判据里把算式自己写一遍，不引用 gl.mjs 的实现 —— 否则就是「自己验自己」，改错了也全绿。
//   地基边长 = max(2048, ceil(数据最大跨度 × 1.6 / 64) × 64)，64 = chunk
const SPEC_MIN_SPAN = 2048, SPEC_GROW = 1.6, STEP = 64
const spanOfBBox = (b) => (b ? Math.max(b[3] - b[0], b[4] - b[1], b[5] - b[2]) : 0)
const expectSpan = (b) => Math.max(SPEC_MIN_SPAN, Math.ceil((spanOfBBox(b) * SPEC_GROW) / STEP) * STEP)
// 网格：线对齐到 64 的整数倍并铺满盘子；每条线 2 个顶点；两个方向各一组。
const gridVertsOf = (x0, x1, z0, z1) => {
  const gx0 = Math.floor(x0 / STEP) * STEP, gx1 = Math.ceil(x1 / STEP) * STEP
  const gz0 = Math.floor(z0 / STEP) * STEP, gz1 = Math.ceil(z1 / STEP) * STEP
  return 2 * ((gx1 - gx0) / STEP + 1) + 2 * ((gz1 - gz0) / STEP + 1)
}
// 上传数组最前面的 12 个 float = 地基的 6 个 xz 顶点（没有第三个数：没有顶点色）
const plateXZ = (d) => ({
  px: [d[0], d[2], d[4], d[6], d[8], d[10]],
  pz: [d[1], d[3], d[5], d[7], d[9], d[11]],
})
const wireSrc = () => readFileSync(new URL('./gl.mjs', import.meta.url), 'utf8')
// 从源码里取出一个着色器模板串。GLSL 里没有反引号（硬规矩），所以按反引号切是安全的。
const shaderOf = (name) => {
  const parts = wireSrc().split('const ' + name + ' = `')
  return parts.length > 1 ? parts[1].split('`')[0] : ''
}

// ---------------------------------------------------------------- 假 GL
// 关键点：getShaderParameter / getProgramParameter 必须返回 true，
// 否则 init 走失败分支，后面所有上传计数都是 0，看着像「代码没跑」。
// bufferData 会把真正传上来的数组记下来 —— 用来验「五段几何在同一次上传里」。
// drawArrays 会记下当时的 program 与 uColor —— 用来验「边与链同一个 program、两个颜色」。
function makeGL(over = {}) {
  const c = { bufferData: 0, drawArrays: 0, createBuffer: 0, createVertexArray: 0, deleteBuffer: 0, deleteVertexArray: 0, deleteProgram: 0, deleteShader: 0, strides: [] }
  const enabled = new Set()
  const uniforms = {}
  let maskValue = true
  let func = [0x0b02 /* SRC_ALPHA */, 0x0303 /* ONE_MINUS_SRC_ALPHA */]
  let curProg = null
  const atDraw = []
  let lastData = null

  const gl = {
    // 拾取要用视口尺寸；测试替身给一个固定画布
    canvas: { width: 800, height: 600 },
    drawingBufferWidth: 800,
    drawingBufferHeight: 600,
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4,
    ARRAY_BUFFER: 5, ELEMENT_ARRAY_BUFFER: 6, STATIC_DRAW: 7, DYNAMIC_DRAW: 8,
    FLOAT: 9, POINTS: 10, LINES: 11, TRIANGLES: 12,
    BLEND: 20, DEPTH_TEST: 21, CULL_FACE: 22,
    ONE: 23, SRC_ALPHA: 0x0b02, ONE_MINUS_SRC_ALPHA: 0x0303, ZERO: 24,
    DEPTH_WRITEMASK: 25, BLEND_SRC_RGB: 26, BLEND_DST_RGB: 27,

    createShader: () => ({ shader: true }), shaderSource: () => {}, compileShader: () => {},
    getShaderParameter: () => true, getShaderInfoLog: () => '',
    deleteShader: () => { c.deleteShader++ },
    createProgram: () => ({ program: true }), attachShader: () => {}, linkProgram: () => {},
    getProgramParameter: () => true, getProgramInfoLog: () => '',
    deleteProgram: () => { c.deleteProgram++ },
    // 三个 program 各有一个顶点属性：点(aPos/aColor)、线(aPos)、地基(aXZ)
    getAttribLocation: (p, name) => ({ aPos: 0, aColor: 1, aXZ: 2 })[name],
    getUniformLocation: (p, name) => ({ name }),
    createVertexArray: () => { c.createVertexArray++; return { vao: true } },
    bindVertexArray: () => {}, deleteVertexArray: () => { c.deleteVertexArray++ },
    createBuffer: () => { c.createBuffer++; return { buf: true } },
    bindBuffer: () => {},
    bufferData: (target, data) => { c.bufferData++; lastData = data },
    deleteBuffer: () => { c.deleteBuffer++ },
    enableVertexAttribArray: () => {},
    // 记录每次 vertexAttribPointer 的跨距，用来锁住「边/链是 3 float、网格是 6 float」这条。
    vertexAttribPointer: (_loc, size, _type, _norm, stride) => { g.c.strides.push({ size, stride }) },
    useProgram: (p) => { curProg = p },
    uniformMatrix4fv: () => {},
    uniform1f: (loc, v) => { if (loc) uniforms[loc.name] = v },
    uniform3fv: (loc, v) => { if (loc) uniforms[loc.name] = v },
    drawArrays: (mode, first, count) => {
      c.drawArrays++
      atDraw.push({
        mode, count, prog: curProg,
        color: uniforms.uColor ? Array.from(uniforms.uColor) : null,
        blend: enabled.has(20), depth: enabled.has(21), cull: enabled.has(22),
        mask: maskValue, func: [func[0], func[1]],
      })
    },
    enable: (cap) => enabled.add(cap), disable: (cap) => enabled.delete(cap),
    isEnabled: (cap) => enabled.has(cap),
    depthMask: (v) => { maskValue = !!v },
    blendFunc: (s, d) => { func = [s, d] },
    getParameter: (p) => {
      if (p === 25) return maskValue
      if (p === 26) return func[0]
      if (p === 27) return func[1]
      return null
    },
    ...over,
  }
  return {
    gl, c, enabled, uniforms, atDraw,
    get mask() { return maskValue },
    get func() { return func },
    get data() { return lastData },
  }
}

const mk = (id, x, z, extra = {}) => ({
  id, type: 'doc', bbox: [x, 0, z, 2, 2, 2], material: 3, anchored: true, tags: [], links: [], version: 1, ...extra,
})

const VP = () => { const v = new Float32Array(16); v[0] = 1; v[5] = 1; v[10] = 1; v[15] = 1; return v }

// ---------------------------------------------------------------- [1] init
console.log('[1] init：null 失败、正常成功、重复调用不重复建资源')
{
  const p = createPass()
  ok('init(null) 返回 false', p.init(null) === false)
  ok('没 init 时 ready=false', p.ready === false)

  const g = makeGL()
  ok('init(gl) 返回 true', p.init(g.gl) === true)
  ok('ready 变 true（getter，不是死值）', p.ready === true)
  ok('重复 init 不抛', p.init(g.gl) === true)
  ok('只建了 1 个 buffer', g.c.createBuffer === 1, '实际 ' + g.c.createBuffer)
  // 地基 / 角点 / 边 / 链 / 网格 五个 VAO（五段几何共用同一个 VBO，只是偏移不同）
  ok('只建了 5 个 VAO', g.c.createVertexArray === 5, '实际 ' + g.c.createVertexArray)
  // 反例：上一代画法只有 4 个 VAO（点+线，没有把立方体的边和链分开）
  ok('反例：不是上一代的 4 个 VAO', g.c.createVertexArray !== 4)
  p.dispose()
}

// ---------------------------------------------------------------- [2] 统计
console.log('[2] loadEntities：3 个实体、2 条有效链、1 条悬空；地基/网格字段')
const g = makeGL()
const p = createPass()
p.init(g.gl)
{
  const ents = [
    mk('a', 0, 0),
    mk('b', 10, 0, { links: [{ to: 'a', kind: 'ref' }] }),
    mk('c', 20, 0, { links: [{ to: 'b', kind: 'ref' }, { to: 'ghost', kind: 'ref' }] }),
  ]
  p.loadEntities(ents)
  const s = p.stats()
  ok('entities = 3', s.entities === 3, JSON.stringify(s))
  ok('cubes = 3（实体数）', s.cubes === 3, '实际 ' + s.cubes)
  ok('points = 24（角点 = 实体数×8）', s.points === 24, '实际 ' + s.points)
  ok('edges = 36（线段 = 实体数×12）', s.edges === 36, '实际 ' + s.edges)
  ok('links = 3（含悬空，参考总数）', s.links === 3)
  ok('lines = 2（悬空不画）', s.lines === 2, '实际 ' + s.lines)
  ok('chunkCount = 1（三块都在格 0..21 → 同一块）', s.chunkCount === 1, '实际 ' + s.chunkCount)
  // 还没上传过 → 地基几何尚不存在。反例：这里若已是 1，说明 stats 报的是意图不是事实。
  ok('upload 前 plate = 0（几何还没传到 GPU）', s.plate === 0, '实际 ' + s.plate)
  ok('upload 前 grid = 0', s.grid === 0, '实际 ' + s.grid)

  const tomb = ents.concat([mk('x', 40, 0, { removed: true })])
  p.loadEntities(tomb)
  ok('墓碑不进渲染', p.stats().points === 24 && p.stats().entities === 3 && p.stats().cubes === 3, JSON.stringify(p.stats()))
  p.loadEntities(ents)
}

// ---------------------------------------------------------------- [3] 代际上传 + 每帧五趟
console.log('[3] 10 次 draw → 只上传 1 次、每帧恰好 5 趟（地基/网格/角点/边/链）')
{
  const cam = { viewProj: VP(), eye: p.eye() }
  const before = g.c.bufferData
  g.atDraw.length = 0
  for (let i = 0; i < 10; i++) p.draw(cam, { time: i / 60 })
  ok('bufferData 次数 = 1', g.c.bufferData - before === 1, '实际 ' + (g.c.bufferData - before))
  ok('10 帧 = 50 次 drawArrays', g.c.drawArrays === 50, '实际 ' + g.c.drawArrays)
  // 反例：上一代每帧 4 趟（地基/网格/点/线）→ 40 次，必须不再成立
  ok('反例：不是上一代的 40 次', g.c.drawArrays !== 40)

  const s = p.stats()
  ok('上传后 plate = 1', s.plate === 1, '实际 ' + s.plate)

  // 【回归锁：跨距】
  // 边/链的顶点是 3 float（只有 xyz），网格是 6 float（xyz+增益）。
  // 曾经两者共用 STRIDE=24，导致每条线的第二个端点读到下一段的首顶点 ——
  // 屏幕上表现为一团乱线，而所有计数类判据全绿（数量对，位置错）。
  // 所以这里必须锁「跨距」本身，不是锁顶点数。
  const strides = g.c.strides.map((x) => x.stride)
  ok('存在 3-float 跨距（边/链）', strides.includes(12), JSON.stringify(strides))
  ok('存在 6-float 跨距（网格）', strides.includes(24), JSON.stringify(strides))
  ok('反例：不许全部是 24（旧 bug）', strides.some((x) => x !== 24), JSON.stringify(strides))
  // 三块实体的角点包围盒：x 0..22、y 0..2、z 0..2 → 最大跨度 22 格
  const BB = [0, 0, 0, 22, 2, 2]
  const SPAN = expectSpan(BB)                     // 22×1.6 → 64 → 但下限 2048 说话
  const CX = (BB[0] + BB[3]) / 2, CZ = (BB[2] + BB[5]) / 2
  const GV = gridVertsOf(CX - SPAN / 2, CX + SPAN / 2, CZ - SPAN / 2, CZ + SPAN / 2)
  ok('上传后 grid = 盘子铺满的网格顶点数（34+34 条线 → 136）', s.grid === GV, '实际 ' + s.grid + ' 期望 ' + GV)
  ok('上传后 border = 8（四条边 × 2 顶点）', s.border === BORDER_SEGS * 2, '实际 ' + s.border)
  ok('上传后 plateSpan = 2048（小数据也走下限）', near(s.plateSpan, SPAN) && near(SPAN, 2048), String(s.plateSpan))

  // 顺序 + 圈子：地基(TRIANGLES 6) → 网格(LINES) → 角点(POINTS) → 边(LINES) → 链(LINES)
  let orderOK = true, plateOK = true, addOK = true
  for (let i = 0; i < 10; i++) {
    const fr = g.atDraw.slice(i * 5, i * 5 + 5)
    if (fr.length !== 5) { orderOK = false; continue }
    if (!(fr[0].mode === g.gl.TRIANGLES && fr[1].mode === g.gl.LINES && fr[2].mode === g.gl.POINTS && fr[3].mode === g.gl.LINES && fr[4].mode === g.gl.LINES)) orderOK = false
    if (!(fr[0].count === 6 && fr[0].blend === false && fr[0].depth === true && fr[0].mask === true && fr[0].cull === false)) plateOK = false
    for (let k = 1; k < 5; k++) {
      if (!(fr[k].blend === true && fr[k].depth === false && fr[k].mask === false)) addOK = false
      if (!(fr[k].func[0] === g.gl.ONE && fr[k].func[1] === g.gl.ONE)) addOK = false
    }
  }
  ok('每帧顺序 = 地基→网格→角点→边→链', orderOK)
  ok('地基那一趟：TRIANGLES 6 + 关混合 + 开深度 + 写深度 + 不剔除', plateOK)
  ok('后四趟：加性 ONE,ONE + 关深度 + 不写深度', addOK)
  // 反例：地基若走加性混合（blend === true），深色等于不画 —— 这是上一次改造的死点
  ok('反例：地基不是加性混合', g.atDraw[0].blend !== true)

  // 顶点数：角点 24、边 72（36 段×2）、链 4（2 段×2）
  ok('角点那趟画 24 个顶点', g.atDraw[2].count === 24, '实际 ' + g.atDraw[2].count)
  ok('边那趟画 72 个顶点（36 段×2）', g.atDraw[3].count === 72, '实际 ' + g.atDraw[3].count)
  ok('链那趟画 4 个顶点（2 段×2）', g.atDraw[4].count === 4, '实际 ' + g.atDraw[4].count)
  ok('网格那趟画 网格+边线 = 144 个顶点（一趟画完，不另开一趟）', g.atDraw[1].count === GV + BORDER_SEGS * 2, '实际 ' + g.atDraw[1].count)

  // 边与链：同一个 program、两个颜色（只多一次 drawArrays，不多一次编译）
  ok('边与链用同一个 program', g.atDraw[3].prog === g.atDraw[4].prog)
  ok('角点用另一个 program', g.atDraw[2].prog !== g.atDraw[3].prog)
  ok('网格与边共用线 program', g.atDraw[1].prog === g.atDraw[3].prog)
  ok('边亮（最大分量 ≥ 0.8，能过 bloom 门槛）', maxOf(g.atDraw[3].color) >= 0.8, JSON.stringify(g.atDraw[3].color))
  ok('链暗（链是背景，压到门槛之下）', maxOf(g.atDraw[4].color) < 0.8, JSON.stringify(g.atDraw[4].color))
  // 反例：边和链若同色，等于这段改造没做（画了两遍同一种线）
  ok('反例：边与链不是同一个颜色', JSON.stringify(g.atDraw[3].color) !== JSON.stringify(g.atDraw[4].color))

  // 「四段几何在同一次上传里」：长度 = 地基6顶点×2 + (角点+边+链)×6 + (网格+边线)×6
  ok('上传的是 Float32Array', g.data instanceof Float32Array)
  const expectLen = 6 * 2 + (s.points + s.edges + s.lines) * 6 + (s.grid + s.border) * 6
  ok('上传长度 = 6×2 + (24+36+2)×6 + (136+8)×6', g.data.length === expectLen,
    g.data.length + ' vs ' + expectLen)
  // 反例：旧口径（地基吃数据包围盒、没有边线）是 432 —— 必须不再成立
  ok('反例：不是旧口径的 432', g.data.length !== 432)
  // 地基段在数组最前面：12 个 float = 6 个 xz 顶点（第三个数没有 = 没有顶点色）。
  const { px, pz } = plateXZ(g.data)
  const pW = Math.max(...px) - Math.min(...px), pH = Math.max(...pz) - Math.min(...pz)
  ok('地基边长 = 2048 格（下限），不是数据包围盒的 22 格', near(pW, SPAN) && near(pH, SPAN), pW + '×' + pH)
  ok('反例：地基不再是跟着数据长出来的 22 格长条', pW > 1000 && !near(pW, 22))
  ok('地基段在最前且盖住数据 x 0..22', Math.min(...px) <= 0 && Math.max(...px) >= 22, Math.min(...px) + '..' + Math.max(...px))
  // 角点段紧跟地基：实体 a 的第 0 个角 = bbox 左下前角 (0,0,0)，第 7 个角 = (2,2,2)
  ok('角点段起点 = 第 12 个 float，实体 a 的角 0 = (0,0,0)',
    near(g.data[12], 0) && near(g.data[13], 0) && near(g.data[14], 0), [g.data[12], g.data[13], g.data[14]].join(','))
  ok('实体 a 的角 7 是最大角 (2,2,2)（是立方体不是扁片）',
    near(g.data[12 + 7 * 6], 2) && near(g.data[12 + 7 * 6 + 1], 2) && near(g.data[12 + 7 * 6 + 2], 2),
    [g.data[12 + 7 * 6], g.data[12 + 7 * 6 + 1], g.data[12 + 7 * 6 + 2]].join(','))
}

// ---------------------------------------------------------------- [4] 相机/resize 不触发重建
console.log('[4] 相机移动、改缩放、改点大小、resize —— 都不重建顶点缓冲')
{
  const vp = VP()
  const before = g.c.bufferData
  p.setDist(3); p.eye(); p.target()
  p.setScale(0.1); p.setPointSize(6)
  for (let i = 0; i < 10; i++) p.draw({ viewProj: vp, eye: p.eye() }, { time: 1 })
  ok('bufferData 没动', g.c.bufferData === before, '实际 ' + (g.c.bufferData - before))
  ok('uScale 传的是新值 0.1（地基/网格/点线同一个 uniform）', near(g.uniforms.uScale, 0.1), String(g.uniforms.uScale))
  ok('uPointSize 传的是新值 6', near(g.uniforms.uPointSize, 6), String(g.uniforms.uPointSize))
  // 反例：改缩放若重建数据，上传次数会 +1 —— 上面那条就是在否它
  ok('反例：改缩放没有触发上传', g.c.bufferData === before)
  p.setScale(CELL); p.setPointSize(3)
}

// ---------------------------------------------------------------- [5] 写数据 → 第二次上传
console.log('[5] 改一次数据再 draw → 上传次数 +1（且仍是单次 bufferData）')
{
  const vp = VP()
  const before = g.c.bufferData
  p.loadEntities([mk('a', 0, 0), mk('b', 10, 0, { links: [{ to: 'a' }] }), mk('c', 20, 0), mk('d', 30, 0)])
  p.draw({ viewProj: vp, eye: p.eye() }, { time: 0 })
  ok('上传次数 +1', g.c.bufferData - before === 1, '实际 ' + (g.c.bufferData - before))
  const s = p.stats()
  ok('上传后 4 个立方体', s.cubes === 4 && s.entities === 4)
  ok('上传后 32 个角点', s.points === 32, '实际 ' + s.points)
  ok('上传后 48 段边', s.edges === 48, '实际 ' + s.edges)
  ok('上传后 plate = 1', s.plate === 1)
  // 布局：地基 12 float → 角点 → 边 → 链 → 网格
  const expectLen5 = 6 * 2 + (s.points + s.edges + s.lines) * 6 + (s.grid + s.border) * 6
  ok('上传长度 = 6×2 + (角点+边+链)×6 + (网格+边线)×6', g.data.length === expectLen5, '实际 ' + g.data.length + ' 期望 ' + expectLen5)
  ok('角点段起点 = 第 12 个 float（实体 a 的角 0 的 x = 0）', near(g.data[12], 0), String(g.data[12]))
  // buildLinks 以「持有 links 的那一端」为起点：b 指向 a，所以是中心 11 → 中心 1
  // 链段紧跟在边段之后：12 + 32*6 + 48*6 = 492
  ok('链段两端 x = b(11) → a(1)', near(g.data[492], 11) && near(g.data[495], 1), g.data[492] + '→' + g.data[495])
  const b2 = g.c.bufferData
  for (let i = 0; i < 10; i++) p.draw({ viewProj: vp, eye: p.eye() }, { time: 0 })
  ok('再 10 帧仍是 0 次新上传', g.c.bufferData === b2, '实际 ' + (g.c.bufferData - b2))
}

// ---------------------------------------------------------------- [6] 状态还原
console.log('[6] draw 自己开的状态：进去什么样、出来什么样（地基翻的深度必须还原）')
{
  const vp = VP()
  // 调用方的约定末态：BLEND 开、DEPTH 开、depthMask 写、CULL 关、alpha 混合
  g.gl.enable(g.gl.BLEND); g.gl.enable(g.gl.DEPTH_TEST); g.gl.disable(g.gl.CULL_FACE)
  g.gl.depthMask(true); g.gl.blendFunc(g.gl.SRC_ALPHA, g.gl.ONE_MINUS_SRC_ALPHA)
  g.atDraw.length = 0
  p.draw({ viewProj: vp, eye: p.eye() }, { time: 0 })
  ok('地基那趟 BLEND 关（不透明）', g.atDraw[0].blend === false)
  ok('地基那趟 DEPTH_TEST 开', g.atDraw[0].depth === true)
  ok('地基那趟 depthMask 写', g.atDraw[0].mask === true)
  ok('后四趟 BLEND 开 / DEPTH 关 / 不写深度', g.atDraw.slice(1).every((d) => d.blend === true && d.depth === false && d.mask === false))
  ok('后四趟加性 ONE,ONE', g.atDraw.slice(1).every((d) => d.func[0] === g.gl.ONE && d.func[1] === g.gl.ONE))
  ok('一趟都没少（5 趟）', g.atDraw.length === 5, '实际 ' + g.atDraw.length)
  ok('出 draw：BLEND 还原成开', g.enabled.has(g.gl.BLEND))
  ok('出 draw：DEPTH_TEST 还原成开', g.enabled.has(g.gl.DEPTH_TEST))
  ok('出 draw：depthMask 还原成 true', g.mask === true)
  ok('出 draw：CULL_FACE 还原成关', g.enabled.has(g.gl.CULL_FACE) === false)
  ok('出 draw：blendFunc 还原成 SRC_ALPHA/ONE_MINUS', g.func[0] === g.gl.SRC_ALPHA && g.func[1] === g.gl.ONE_MINUS_SRC_ALPHA)

  // 反例 A：进来全关（blend 关 / depth 关 / mask=false / cull 开）→ 出去必须一模一样
  g.gl.disable(g.gl.BLEND); g.gl.disable(g.gl.DEPTH_TEST); g.gl.enable(g.gl.CULL_FACE)
  g.gl.depthMask(false)
  p.draw({ viewProj: vp, eye: p.eye() }, { time: 0 })
  ok('反例 A：进来全关 → 出去还是全关', !g.enabled.has(g.gl.BLEND) && !g.enabled.has(g.gl.DEPTH_TEST))
  ok('反例 A：depthMask 还是 false（没被地基的 true 粘住）', g.mask === false)
  ok('反例 A：CULL_FACE 还是开', g.enabled.has(g.gl.CULL_FACE) === true)

  // 反例 B：宿主给 wire 的真实前态（BLEND 开 / DEPTH 关 / mask=false / CULL 关）
  // 地基内部把深度打开写了一遍，出 draw 必须回到「关 + 不写」。
  g.gl.enable(g.gl.BLEND); g.gl.disable(g.gl.DEPTH_TEST); g.gl.disable(g.gl.CULL_FACE)
  g.gl.depthMask(false); g.gl.blendFunc(g.gl.ONE, g.gl.ONE)
  g.atDraw.length = 0
  p.draw({ viewProj: vp, eye: p.eye() }, { time: 0 })
  ok('反例 B：中途地基确实开过深度写', g.atDraw[0].depth === true && g.atDraw[0].mask === true)
  ok('反例 B：出 draw DEPTH_TEST = 关', g.enabled.has(g.gl.DEPTH_TEST) === false)
  ok('反例 B：出 draw depthMask = false', g.mask === false)
  g.gl.enable(g.gl.DEPTH_TEST); g.gl.depthMask(true)
}

// ---------------------------------------------------------------- [7] 可见性
console.log('[7] setVisible(false)：不画，但数据照样上传')
{
  const vp = VP()
  p.setVisible(false)
  ok('isVisible() = false', p.isVisible() === false)
  const d0 = g.c.drawArrays, b0 = g.c.bufferData
  p.loadEntities([mk('a', 0, 0), mk('b', 10, 0, { links: [{ to: 'a' }] })])
  p.draw({ viewProj: vp, eye: p.eye() }, { time: 0 })
  ok('隐藏时一次 drawArrays 都不发', g.c.drawArrays === d0)
  ok('隐藏时数据仍然上传（+1）', g.c.bufferData - b0 === 1, '实际 ' + (g.c.bufferData - b0))
  p.setVisible(true)
  ok('isVisible() = true', p.isVisible() === true)
  const d1 = g.c.drawArrays
  p.draw({ viewProj: vp, eye: p.eye() }, { time: 0 })
  ok('重新可见后立刻画满 5 趟（不等上传）', g.c.drawArrays - d1 === 5, '增量 ' + (g.c.drawArrays - d1))
  ok('反例：不是上一代的 4 趟', g.c.drawArrays - d1 !== 4)
}

// ---------------------------------------------------------------- [8] 空数据 / 坏矩阵
console.log('[8] 空数据、缺矩阵：不抛；空数据只剩地基+网格两趟')
{
  const d0 = g.c.drawArrays, b0 = g.c.bufferData
  p.clear()
  let threw = false
  try { p.draw(null, null); p.draw({}, {}); p.draw({ viewProj: [1, 2, 3] }, {}) } catch (e) { threw = true }
  ok('空数据/缺矩阵 draw 不抛', threw === false)
  ok('缺矩阵一次都不画（不拿单位矩阵硬凑）', g.c.drawArrays === d0, '增量 ' + (g.c.drawArrays - d0))
  ok('空数据也上传（默认工地 / 网格在同一次里）', g.c.bufferData - b0 === 1, '增量 ' + (g.c.bufferData - b0))

  const d1 = g.c.drawArrays
  g.atDraw.length = 0
  p.draw({ viewProj: VP(), eye: p.eye() }, { time: 0 })
  // 空数据：盘子 2048 以原点为中心 → 网格 -1024..1024，每方向 33 条线
  const GV0 = gridVertsOf(-SPEC_MIN_SPAN / 2, SPEC_MIN_SPAN / 2, -SPEC_MIN_SPAN / 2, SPEC_MIN_SPAN / 2)
  ok('空数据仍是 2 趟绘制（地基 + 网格）', g.c.drawArrays - d1 === 2, '增量 ' + (g.c.drawArrays - d1))
  ok('空数据第一趟是地基 quad（TRIANGLES 6）', g.atDraw[0].mode === g.gl.TRIANGLES && g.atDraw[0].count === 6)
  ok('空数据第二趟是网格+边线（LINES = 132 + 8）', g.atDraw[1].mode === g.gl.LINES && g.atDraw[1].count === GV0 + BORDER_SEGS * 2, String(g.atDraw[1] && g.atDraw[1].count))
  ok('反例：空数据不是 5 趟', g.c.drawArrays - d1 !== 5)

  const s = p.stats()
  ok('clear() 后实体统计归零', s.entities === 0 && s.links === 0 && s.points === 0 && s.lines === 0 && s.chunkCount === 0, JSON.stringify(s))
  ok('clear() 后 cubes / edges 归零', s.cubes === 0 && s.edges === 0, JSON.stringify(s))
  ok('空数据 plate 仍是 1（默认工地要看得见）', s.plate === 1, '实际 ' + s.plate)
  ok('空数据 grid = 132（2048 格的 33 条线 × 2 方向 × 2 顶点）', s.grid === GV0, '实际 ' + s.grid)
}

// ---------------------------------------------------------------- [9] 相机 / 格子大小
console.log('[9] 相机：俯角 24°、方位 +Z、只改距离、无数据有安全默认；CELL 默认 0.2')
{
  ok('CELL 默认 0.2', near(CELL, 0.2), String(CELL))
  ok('反例：CELL 不是旧的 0.05', !near(CELL, 0.05))
  ok('eye/target 都是有限数', [].concat(p.eye(), p.target()).every(Number.isFinite))
  const noDataEye = p.eye()
  ok('没有数据时 eye 不为 0 距离', Math.hypot(noDataEye[0], noDataEye[1], noDataEye[2]) > 0)

  p.loadEntities([mk('a', 0, 0), mk('b', 90, 0)])
  const t = p.target(), e = p.eye()
  const d = Math.hypot(e[0] - t[0], e[1] - t[1], e[2] - t[2])
  const pitch = Math.asin((e[1] - t[1]) / d) * 180 / Math.PI
ok('俯角 ≈ 24°（容差 0.5°）', near(pitch, 24, 0.5), pitch.toFixed(3) + '°')
// 反例：不能退回到"看不出高度"的 15°，也不能高到压扁纵深（≥32° 一律算过界）
ok('反例：俯角不是旧的 15°（那个角度高度看不出来）', !near(pitch, 15, 0.5))
ok('反例：俯角不超过 32°（再高就变俯视图，纵深没了）', pitch < 32)
  ok('方位从 +Z 看（x 不变）', near(e[0], t[0]))
  ok('eye 在 target 的 +Z 一侧（不是 -Z）', e[2] > t[2])
  // 立方体 a 的角 x 0..2、b 的角 x 90..92 → 包围盒中心还是 (0+92)/2 = 46 格
  ok('target 在立方体包围盒中心（(0+92)/2=46 格 × 0.2）', near(t[0], 46 * 0.2, 1e-5), String(t[0]))

  p.setDist(3)
  ok('setDist(3) 后距离正好 3', near(Math.hypot(p.eye()[0] - t[0], p.eye()[1] - t[1], p.eye()[2] - t[2]), 3, 1e-6))
  p.setDist(-1)
  ok('setDist(-1) 回到自动取景', !near(Math.hypot(p.eye()[0] - t[0], p.eye()[1] - t[1], p.eye()[2] - t[2]), 3, 1e-6))
  // 反例：改距离不许改俯角
  const e2 = p.eye()
  const d2 = Math.hypot(e2[0] - t[0], e2[1] - t[1], e2[2] - t[2])
ok('反例：改距离后俯角不变（推拉不是旋转）', near(Math.asin((e2[1] - t[1]) / d2) * 180 / Math.PI, 24, 0.5))
}

// ---------------------------------------------------------------- [10] init 失败路径
console.log('[10] init 失败：返回 false、不抛、只回收自己建的东西')
{
  const bad = makeGL({ getShaderParameter: () => false })
  const p2 = createPass()
  let threw = false, ret = null
  const warn = console.warn; console.warn = () => {}
  try { ret = p2.init(bad.gl) } catch (e) { threw = true } finally { console.warn = warn }
  ok('着色器编译失败 → 返回 false', ret === false)
  ok('不抛', threw === false)
  ok('ready 保持 false', p2.ready === false)

  const partial = makeGL({ createVertexArray: () => { throw new Error('boom') } })
  const p3 = createPass()
  let threw3 = false, ret3 = null
  console.warn = () => {}
  try { ret3 = p3.init(partial.gl) } catch (e) { threw3 = true } finally { console.warn = warn }
  ok('建 VAO 时炸 → 返回 false 不抛', ret3 === false && threw3 === false)
  ok('回收到 3 个 program（点/线/地基）', partial.c.deleteProgram === 3, '实际 ' + partial.c.deleteProgram)
  ok('回收到 1 个 buffer', partial.c.deleteBuffer === 1, '实际 ' + partial.c.deleteBuffer)
  // 反例：只回收了 2 个 program 说明地基 program 漏删了
  ok('反例：不是漏删地基时的 2 个', partial.c.deleteProgram !== 2)
  p2.dispose(); p3.dispose()
}

// ---------------------------------------------------------------- [11] dispose
console.log('[11] dispose 后再 draw 不抛；dispose 幂等')
{
  p.loadEntities([mk('a', 0, 0)])
  p.draw({ viewProj: VP(), eye: p.eye() }, { time: 0 })
  p.dispose()
  ok('dispose 后 ready=false', p.ready === false)
  ok('dispose 后 isVisible=false', p.isVisible() === false)
  let threw = false
  try { for (let i = 0; i < 3; i++) p.draw({ viewProj: VP(), eye: p.eye() }, { time: 0 }) } catch (e) { threw = true }
  ok('dispose 后 draw 不抛', threw === false)
  ok('dispose 后再 init 返回 false（终态）', p.init(g.gl) === false)
  let threw2 = false
  try { p.dispose(); p.stats(); p.clear(); p.loadEntities([]) } catch (e) { threw2 = true }
  ok('重复 dispose / stats / clear 不抛', threw2 === false)
  ok('buffer 只删一次', g.c.deleteBuffer === 1, '实际 ' + g.c.deleteBuffer)
  ok('5 个 VAO 各删一次', g.c.deleteVertexArray === 5, '实际 ' + g.c.deleteVertexArray)
  ok('3 个 program 各删一次', g.c.deleteProgram === 3, '实际 ' + g.c.deleteProgram)
}

// ---------------------------------------------------------------- [12] 坏 bbox 不炸
console.log('[12] 外部写入的坏 bbox：渲染层不崩')
{
  const g2 = makeGL()
  const p4 = createPass()
  p4.init(g2.gl)
  let threw = false
  try {
    p4.loadEntities([
      mk('a', 0, 0),
      { id: 'bad', type: 'doc', bbox: [0.5, 0, 0, 1, 1, 1], material: 3, links: [] },
    ])
  } catch (e) { threw = true }
  ok('浮点 bbox 不抛', threw === false)
  ok('坏块仍进统计（不吞数据）', p4.stats().entities === 2, JSON.stringify(p4.stats()))
  let threw2 = false
  try { p4.draw({ viewProj: VP(), eye: p4.eye() }, { time: 0 }) } catch (e) { threw2 = true }
  // 这两条实体没有 links → 没有链，所以是 4 趟（地基+网格+角点+边），不是 5
  ok('坏 bbox 上照样能画（地基+网格+角点+边 = 4 趟）', threw2 === false && g2.c.drawArrays === 4, 'drawArrays=' + g2.c.drawArrays)
  ok('没有链时不画链那趟（4 趟不是 5 趟）', g2.c.drawArrays !== 5)
  p4.dispose()
}

// ---------------------------------------------------------------- [13] 盘子边长
console.log('[13] 盘子边长 = max(2048, ceil(最大跨度×1.6/64)×64)，永远是 64 的整数倍')
{
  const mkPass = (ents) => {
    const gg = makeGL(), q = createPass()
    q.init(gg.gl)
    q.loadEntities(ents)
    gg.atDraw.length = 0
    q.draw({ viewProj: VP(), eye: q.eye() }, { time: 0 })
    return { q, gg }
  }

  // 很小的数据（2 格）→ 盘子必须仍是 2048
  const t1 = mkPass([mk('a', 0, 0)])
  const p1 = plateXZ(t1.gg.data)
  const w1 = Math.max(...p1.px) - Math.min(...p1.px)
  const h1 = Math.max(...p1.pz) - Math.min(...p1.pz)
  ok('小数据（跨度 2 格）→ 边长仍是 2048', near(w1, SPEC_MIN_SPAN) && near(h1, SPEC_MIN_SPAN), w1 + '×' + h1)
  ok('小数据 → 边长是 64 的整数倍', w1 % STEP === 0, String(w1 % STEP))
  ok('边长 = 算式 max(2048, ceil(2×1.6/64)×64) 的结果', near(w1, expectSpan([0, 0, 0, 2, 2, 2])), expectSpan([0, 0, 0, 2, 2, 2]) + ' vs ' + w1)
  ok('stats.plateSpan 与顶点数据一致', near(t1.q.stats().plateSpan, w1), String(t1.q.stats().plateSpan))
  // 反例：旧口径地基 = 数据包围盒本身（2 格）
  ok('反例：盘子不是 2 格的数据包围盒', !near(w1, 2))
  ok('PLATE_MIN_SPAN 也是 64 的整数倍', PLATE_MIN_SPAN % STEP === 0, String(PLATE_MIN_SPAN))
  ok('PLATE_GROW 是 1.6（规格值）', near(PLATE_GROW, 1.6), String(PLATE_GROW))

  // 超大跨度（20000 格）→ 盘子必须跟着变大。带一条链，这样 5 趟都该发。
  const BIG_BB = [0, 0, 0, 20002, 2, 2]           // big 的角 x 0..20000，链另一头 x 20000..20002
  const t2 = mkPass([mk('big', 0, 0, { bbox: [0, 0, 0, 20000, 2, 2] }), mk('near', 20000, 0, { links: [{ to: 'big' }] })])
  const p2 = plateXZ(t2.gg.data)
  const w2 = Math.max(...p2.px) - Math.min(...p2.px)
  ok('超大跨度（20000 格）→ 盘子跟着变大（> 2048）', w2 > SPEC_MIN_SPAN, String(w2))
  ok('超大跨度 → 边长 = max(2048, ceil(20002×1.6/64)×64) = 32064', near(w2, expectSpan(BIG_BB)), w2 + ' vs ' + expectSpan(BIG_BB))
  ok('超大跨度 → 仍是 64 的整数倍', w2 % STEP === 0, String(w2))
  ok('超大盘子：地基仍是 6 个顶点的 quad', t2.gg.atDraw[0].mode === t2.gg.gl.TRIANGLES && t2.gg.atDraw[0].count === 6, String(t2.gg.atDraw[0] && t2.gg.atDraw[0].count))
  ok('超大盘子：每帧仍是 5 趟', t2.gg.atDraw.length === 5, '实际 ' + t2.gg.atDraw.length)
  // 相机仍按数据取景、不按盘子：距离 = 数据半径 × 0.2 × 2.6 ≈ 5200（按盘子算会是 8320 起步）
  const e2 = t2.q.eye(), tg2 = t2.q.target()
  const d2 = Math.hypot(e2[0] - tg2[0], e2[1] - tg2[1], e2[2] - tg2[2])
  const r2 = Math.hypot((BIG_BB[3] - BIG_BB[0]) / 2, (BIG_BB[4] - BIG_BB[1]) / 2, (BIG_BB[5] - BIG_BB[2]) / 2)
  ok('相机按数据取景（' + (r2 * 0.2 * 2.6).toFixed(0) + '），不是按盘子半径', near(d2, r2 * 0.2 * 2.6, 5) && d2 < w2 * 0.2, String(d2))
  t1.q.dispose(); t2.q.dispose()
}

// ---------------------------------------------------------------- [14] 盘子居中
console.log('[14] 盘子以数据包围盒中心为中心（数据偏心 → 盘子跟着偏）')
{
  const gg = makeGL(), q = createPass()
  q.init(gg.gl)
  // 数据 x 5000..5002、z -8000..-7998 → 中心 (5001, -7999)
  q.loadEntities([mk('far', 5000, -8000)])
  q.draw({ viewProj: VP(), eye: q.eye() }, { time: 0 })
  const p = plateXZ(gg.data)
  const cx = (Math.min(...p.px) + Math.max(...p.px)) / 2
  const cz = (Math.min(...p.pz) + Math.max(...p.pz)) / 2
  const w = Math.max(...p.px) - Math.min(...p.px)
  ok('盘子中心 x = 数据中心 5001', near(cx, 5001), String(cx))
  ok('盘子中心 z = 数据中心 -7999', near(cz, -7999), String(cz))
  ok('偏心时边长仍是 2048', near(w, SPEC_MIN_SPAN), String(w))
  // 反例：盘子若还贴着原点，中心会是 0
  ok('反例：盘子中心不是原点', !near(cx, 0) && !near(cz, 0))
  // 相机按数据（半径 ≈1.73 格 → 距离 ≈0.9）取景，不按盘子的半对角线（那会是 700+）
  const e = q.eye(), t = q.target()
  const d = Math.hypot(e[0] - t[0], e[1] - t[1], e[2] - t[2])
  ok('相机按数据取景（<100），不按盘子', d < 100, String(d))
  q.dispose()
}

// ---------------------------------------------------------------- [15] 边线
console.log('[15] 四条边线：顶点数正确、贴在盘子边上、比网格亮、和网格同一趟绘制')
{
  const gg = makeGL(), q = createPass()
  q.init(gg.gl)
  q.loadEntities([mk('a', 0, 0), mk('b', 10, 0, { links: [{ to: 'a' }] })])
  gg.atDraw.length = 0
  q.draw({ viewProj: VP(), eye: q.eye() }, { time: 0 })
  const s = q.stats()
  ok('边线顶点数 = 四条边 × 2 顶点 = 8', s.border === BORDER_SEGS * 2 && s.border === 8, String(s.border))
  ok('四条边 = 4 段', BORDER_SEGS === 4, String(BORDER_SEGS))
  // 边线块紧跟在网格块后面：起点 = 地基 12 + (角点+边+链)×6 + 网格×6
  const start = 6 * 2 + (s.points + s.edges + s.lines) * 6 + s.grid * 6
  const d = gg.data
  const pts = []
  let gainOK = true
  for (let i = 0; i < s.border; i++) {
    const o = start + i * 6
    pts.push([d[o], d[o + 1], d[o + 2]])
    if (!near(d[o + 3], BORDER_GAIN)) gainOK = false
  }
  ok('每个边线顶点的增益都是 BORDER_GAIN', gainOK, JSON.stringify(pts[0]) + ' gain=' + d[start + 3])
  ok('边线亮度是网格的 1.75 倍（规格 1.5~2 倍）', BORDER_GAIN >= 1.5 && BORDER_GAIN <= 2 && near(BORDER_GAIN, 1.75), String(BORDER_GAIN))
  // 四段各自贴盘子的一整条边：两端只差一个轴，差 = 边长
  const p = plateXZ(d)
  const span = Math.max(...p.px) - Math.min(...p.px)
  let edgeOK = 0
  for (let k = 0; k < s.border / 2; k++) {
    const a = pts[k * 2], b = pts[k * 2 + 1]
    const dx = Math.abs(a[0] - b[0]), dz = Math.abs(a[2] - b[2])
    if (near(a[2], b[2]) && near(dx, span)) edgeOK++          // 沿 X 的一条边
    else if (near(a[0], b[0]) && near(dz, span)) edgeOK++     // 沿 Z 的一条边
  }
  ok('4 段边线各贴盘子的一整条边（长度 = 边长）', edgeOK === 4, edgeOK + '/4')
  ok('边线与网格在同一趟绘制里（网格那趟画 网格+边线）', gg.atDraw[1].count === s.grid + s.border, String(gg.atDraw[1].count))
  // 反例：边线若和网格同亮度，等于「边」这条改造没做
  ok('反例：边线不是网格的同一亮度（gain ≠ 1）', !near(BORDER_GAIN, 1))
  q.dispose()
}

// ---------------------------------------------------------------- [16] 棋盘格在片元里
console.log('[16] 棋盘格是片元算的：着色器里有 fract，顶点数据里没有逐 chunk 颜色')
{
  const fsPlate = shaderOf('FS_PLATE')
  const vsPlate = shaderOf('VS_PLATE')
  ok('FS_PLATE 提取成功', fsPlate.length > 100, '长度 ' + fsPlate.length)
  ok('地基片元里出现 fract（照 FS_GROUND 的砖缝做法）', /fract\s*\(/.test(fsPlate))
  ok('棋盘格按 chunk 交错（片元里有 uChunkSize）', /uChunkSize/.test(fsPlate))
  ok('振幅 ≤ 3%（PLATE_CHECK_AMP / 2）', PLATE_CHECK_AMP / 2 <= 0.03 && PLATE_CHECK_AMP > 0, String(PLATE_CHECK_AMP / 2))
  ok('振幅来自常量、写进着色器源码（不是另抄一个死数）', /PLATE_CHECK_AMP/.test(fsPlate))
  ok('地基顶点着色器只吃 aXZ，没有任何顶点色', /aXZ/.test(vsPlate) && !/aColor/.test(vsPlate))
  ok('地基片元不吃顶点色（没有 aColor / varying vec3 色）', !/aColor/.test(fsPlate) && !/varying\s+vec3/.test(fsPlate))

  // 顶点数据侧：地基块 = 12 个 float。两块数据 chunk 数不同，它必须都是 12 ——
  // 若棋盘格靠逐 chunk 顶点色，这块会随 chunk 数变长。
  const mkPass2 = (ents) => {
    const gg = makeGL(), q = createPass()
    q.init(gg.gl)
    q.loadEntities(ents)
    q.draw({ viewProj: VP(), eye: q.eye() }, { time: 0 })
    const s = q.stats()
    const implied = gg.data.length - ((s.points + s.edges + s.lines) * 6 + (s.grid + s.border) * 6)
    return { q, gg, s, implied }
  }
  const a1 = mkPass2([mk('a', 0, 0), mk('b', 10, 0)])
  const a3 = mkPass2([mk('a', 0, 0), mk('b', 500, 0), mk('c', 1000, 0)])
  ok('1 个 chunk 时地基块 = 12 个 float（6 顶点 × 2）', a1.implied === 12, String(a1.implied))
  ok('3 个 chunk 时地基块仍是 12 个 float（没有逐 chunk 色）', a3.implied === 12 && a3.s.chunkCount === 3, a3.implied + ' / chunk=' + a3.s.chunkCount)
  ok('反例：地基块没有随 chunk 数变长', a1.implied === a3.implied)
  // 角点段紧接在 12 个 float 之后 —— 中间没有插进任何颜色数组
  ok('角点段从第 12 个 float 开始', near(a1.gg.data[12], 0) && near(a1.gg.data[13], 0) && near(a1.gg.data[14], 0), [a1.gg.data[12], a1.gg.data[13], a1.gg.data[14]].join(','))
  a1.q.dispose(); a3.q.dispose()
}

// ---------------------------------------------------------------- [17] 拾取（点回原文用）
// 【为什么要锁投影】投影最容易写错的是矩阵主序：列主序写成行主序，
//   屏幕上看着一切正常，但点下去永远点不中（或点到镜像位置）。
console.log('[17] pick：把实体中心投到屏幕，取最近的；超出阈值必须说没点中')
{
  const gg = makeGL()
  const p2 = createPass()
  p2.init(gg.gl)                      // 和 [1] 同一套构造方式：gl 靠 init 注入
  // 单位矩阵 + cell=1：世界坐标 (x,y,z) 直接当 ndc
  //   ndc (0,0) → 屏幕正中 (400,300)
  p2.loadEntities([
    { id: 'at-center', type: 'wall', bbox: [-1, -1, -1, 2, 2, 2], material: 1 },   // 中心 (0,0,0)
    { id: 'to-right', type: 'wall', bbox: [1, -1, -1, 2, 2, 2], material: 1 },     // 中心 (2,0,0) → ndc x=2 → 出画
  ])
  const vp = new Float32Array(16); vp[0] = 1; vp[5] = 1; vp[10] = 1; vp[15] = 1
  p2.draw({ viewProj: vp }, {})
  const hit = p2.pick(400, 300)
  ok('画面正中的实体能点中', hit && hit.id === 'at-center', JSON.stringify(hit))
  ok('偏离中心超过阈值 → 没点中', p2.pick(400, 520) === null)
  ok('反例：远处（ndc 越界）的实体不会被误判', (() => { const h = p2.pick(400, 300); return !h || h.id !== 'to-right' })())
  ok('pick 在没画过之前（无相机）返回 null', (() => {
    const qq = makeGL()
    const q = createPass()
    q.init(qq.gl)
    q.loadEntities([{ id: 'x', type: 'wall', bbox: [0, 0, 0, 2, 2, 2], material: 1 }])
    return q.pick(400, 300) === null
  })())
  p2.dispose()
}

console.log(`\n${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
process.exit(0)
