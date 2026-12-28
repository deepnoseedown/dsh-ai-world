// L2 渲染层：实心地基 + chunk 网格 + 立方体角点 + 立方体边 + 链 → 一次上传 → 一次 bufferData。
//
// 为什么这样画（这几条是互相锁死的，改一条就塌）：
//   地基：关混合 + 开深度 + 写深度 —— 加性混合下深色等于不画，地基只能走不透明那一侧。
//   网格/角点/边/链：加性混合 + 关深度测试 + 不写深度 ⟹ 结果与绘制顺序无关 ⟹ 永不排序。
//   1px 线靠亮度（>0.8）过 bloom 门槛，不靠线宽 —— 线宽在多数驱动上是坏的。
//   绘制顺序固定：地基 → 网格 → 角点 → 边 → 链。后四趟关深度测试，所以盖在地基上不打架。
//   地基是固定边长的大盘子（先有地，再把数据放上去），棋盘格在片元里用 fract 算；
//   网格四条边线和网格共一趟绘制（顶点里带亮度增益），所以仍然是每帧五趟。
//   边和链共用 lineProg，只差一个 uColor，所以只多一次 drawArrays、不多一个 program。
//
// 状态归属（照 voxel-terrain 的规矩）：
//   进来时状态任意（调用方按自己的约定设好），出去必须回到「进来之前的那一份」。
//   还原写在 finally 里 —— 正常路径才还原的话，一次抛异常就让下游 bloom/composite 全错。
//   地基那一趟自己翻了 BLEND / DEPTH_TEST / DEPTH_WRITEMASK / CULL_FACE，四项逐项还原。
//
// 单位（最容易出半翻的地方，只在这里说一次）：
//   实体 bbox / 立方体角点 / 网格数据全是「整数格」；着色器里乘 uScale 换成宿主世界单位。
//   eye() / target() / setDist() 返回的也是宿主世界单位，和 uScale 同一份换算（cell）。
//   所以改缩放只有一个写入口 setScale()，顶点数据一个字节都不动。

import { buildCubes, buildLinks, boundsOfPoints } from './render-data.mjs'
import { buildIndex, CHUNK } from './chunk.mjs'

export const CELL = 0.2                    // 一格 = 0.2 宿主世界单位（对齐体素大陆的尺度感）
// 【2026-12-16 工位7lead 加】底座格网开关。
//   用户原话：底座无数格子 + 网络线条是干扰，要它们不可见。
//   关掉的是两趟：① 1. 地基盘（plateProg / TRIANGLES）② 2. 网格与四边线（gridCount + borderCount）。
//   仍是可见的：角点、立方体的边、链 —— 那三样是知识本体，不是背景。
//   为什么写成常量而不是删代码：这是显示偏好不是缺陷，改回 true 即恢复，不留无法还原的删改。
//   注意：关掉地基那趟后，第 1 趟自己翻的 BLEND/DEPTH/CULL 不再被翻 —— 还原逻辑在 finally 里，
//   读的是进来时的状态，与是否画过无关，所以状态归属不会因此出错（已按第 12-15 行契约核过）。
export const SHOW_GRID = false      // 网格/边线（第 2 趟）
export const SHOW_PLATE = true      // 地基盘（第 1 趟）—— 关掉它世界会一起消失，见下方注释
// 固定俯角 24°。
// 【为什么从 15° 抬到 24°】实测：立方体边长多在 2~12 格，15° 俯角下"高"几乎不产生屏幕位移，
//   整片大陆看起来是一张平面图。抬到 24° 后高度才开始可读，同时又还没到"俯视图"（那会压扁纵深）。
//   仍有上限：太高会让前后排挡住后排，所以不取 35° 以上。
const PITCH = (24 * Math.PI) / 180
const POINT_SIZE = 3.0
const EDGE_COLOR = [0.55, 0.92, 1.00]       // 立方体的边：主角，最大分量 > 0.8 过 bloom 门槛
const LINK_COLOR = [0.18, 0.38, 0.62]       // 链：关系是背景，压到门槛之下
const GRID_COLOR = [0.14, 0.30, 0.46]       // 网格比线暗：它是量尺，不是主角
const PLATE_COLOR = [0.000, 0.000, 0.000]   // 【2026-12-16 工位7lead】原名"极暗"=0.045/0.055/0.075，
//   格线一关，这点暗就显成一整块黑盘，用户原话"一整个方黑色的地基"。改成纯黑 = 与背景同色 ⟹ 看不见。
//   为什么不直接不画地基（SHOW_PLATE=false）：文件头第 4 行写着「地基只能走不透明那一侧」，
//   它是下游加性混合那几趟的深度与亮度基线，撤掉它整片线会一起糊掉（实测：格子和世界一起消失）。
//   改成同色是"视觉上撤掉、渲染上保留"，两头都满足。
const FILL = 2.6                            // 斜距 = 取景半径 × 这个系数
// 地基边长（格）：先有足够大的地，数据再放上去 —— 不跟着数据包围盒伸缩。
// 边长 = max(2048, ceil(数据最大跨度 × 1.6 / 64) × 64)，向上取整到 chunk 的整数倍。
export const PLATE_MIN_SPAN = 2048          // 没有数据时就是 2048 格（= 32 块）
export const PLATE_GROW = 1.6               // 数据最大跨度 × 这个系数 → 所需边长
export const PLATE_CHECK_AMP = 0.06         // 棋盘格亮度振幅：±3%（只做「这地有格子」的暗示）
export const BORDER_GAIN = 1.75             // 边线 = 网格亮度 × 1.75（规格要 1.5~2 倍）
export const BORDER_SEGS = 4                // 盘子四条边，各一段
const MAX_GRID_LINES = 4096                 // 每个方向的网格线条数上限（防病态数据）
// 相机口径不变：仍然按数据包围盒取景。没有数据时才用这块虚构工地当半径。
const EMPTY_VIEW_SPAN = 256
const SAFE_RADIUS = Math.hypot(EMPTY_VIEW_SPAN, EMPTY_VIEW_SPAN)
const MIN_DIST = 0.05                        // 宿主单位；没有它，单点数据会把相机贴到点里
const STRIDE = 24                            // 点/线/网格：6 个 float：xyz + rgb
const LINE_STRIDE = 12                       // 边/链：3 个 float/顶点（只有 xyz，没有颜色）
const PLATE_VERTS = 6                        // 地基 = 两个三角形
const PLATE_STRIDE = 8                       // 地基每个顶点只有 xz 两个 float

// ---------------------------------------------------------------- 着色器
// GLSL 纯 ASCII、注释里不出现反引号 —— 两样都能让「代码看着全对、编译直接失败」。
const VS_POINT = `
attribute vec3 aPos;
attribute vec3 aColor;
uniform mat4 uViewProj;
uniform float uScale;
uniform float uPointSize;
varying vec3 vColor;
void main() {
  gl_Position = uViewProj * vec4(aPos * uScale, 1.0);
  gl_PointSize = uPointSize;
  vColor = aColor;
}`

// 方形点看着像噪点，裁成圆点。加性混合下 discard 不留边。
// （这句注释放在 JS 侧，不进 GLSL 字符串：着色器里必须纯 ASCII。）
const FS_POINT = `
precision mediump float;
varying vec3 vColor;
void main() {
  vec2 d = gl_PointCoord - vec2(0.5);
  if (dot(d, d) > 0.25) discard;
  gl_FragColor = vec4(vColor, 1.0);
}`

const VS_LINE = `
attribute vec3 aPos;
attribute vec3 aColor;
uniform mat4 uViewProj;
uniform float uScale;
uniform vec3 uColor;
uniform float uColorGain;
varying vec3 vColor;
void main() {
  gl_Position = uViewProj * vec4(aPos * uScale, 1.0);
  float gain = mix(1.0, aColor.r, uColorGain);
  vColor = uColor * gain;
}`

const FS_LINE = `
precision mediump float;
varying vec3 vColor;
void main() {
  gl_FragColor = vec4(vColor, 1.0);
}`

// 地基：一块铺在 y=0 的 quad。顶点只有 xz，y 恒为 0（和 voxel-terrain 的 aXZ 同一个口径）。
// vXZ 以「格」为单位传下去，棋盘格在片元里按 chunk 算。
const VS_PLATE = `
attribute vec2 aXZ;
uniform mat4 uViewProj;
uniform float uScale;
varying vec2 vXZ;
void main() {
  vXZ = aXZ;
  gl_Position = uViewProj * vec4(aXZ.x * uScale, 0.0, aXZ.y * uScale, 1.0);
}`

// 淡棋盘格：隔一个 chunk 亮一点点，全在片元里用 fract 算（照 voxel 的 FS_GROUND：砖缝也是 fract）。
// 不贴图、不要顶点色 —— 顶点数据里只有 xz，一个颜色都没有。
// 振幅 ±3%（PLATE_CHECK_AMP / 2）：它是「这地有格子」的暗示，不是花纹。
const FS_PLATE = `
precision highp float;
varying vec2 vXZ;
uniform vec3 uColor;
uniform float uChunkSize;
void main() {
  vec2 cell = vXZ / uChunkSize;
  float parity = fract((cell.x + cell.y) * 0.5) * 2.0;
  float gain = 1.0 + (parity - 0.5) * ${PLATE_CHECK_AMP.toFixed(3)};
  gl_FragColor = vec4(uColor * gain, 1.0);
}`

export function createPass() {
  // ---- GL 资源（全部由 init 建、dispose 删；不碰宿主任何 buffer） ----
  let gl = null
  let ready = false
  let disposed = false
  let visible = true

  let pointProg = null, lineProg = null, plateProg = null
  let vbo = null, cornerVao = null, edgeVao = null, linkVao = null
  // 地基：一块实心 quad。没有它，立方体浮在空中，人看不出「这是一个大陆」。
  let plateVao = null
  let plateCount = 0                // 顶点数（固定 6）
  // 网格：chunk 参考线，加性画法。
  let gridVao = null
  let gridCount = 0                 // 网格顶点数（每段 2 个，不含边线）
  let borderCount = 0               // 边线顶点数（固定 BORDER_SEGS × 2）
  let plateSpanCells = 0            // 这一帧的地基边长（格），写进 stats 供核对
  let pPos = -1, pCol = -1, lPos = -1, lCol = -1, aXZ = -1
  let uPvp = null, uPscale = null, uPsize = null
  let uLvp = null, uLscale = null, uLcolor = null, uLgain = null
  let uPlvp = null, uPlscale = null, uPlcolor = null, uPlchunk = null

  // ---- 数据（格坐标，CPU 侧） ----
  let live = []
  let corners = { data: new Float32Array(0), count: 0 }   // 8 角/实体，6 float
  let edges = { data: new Float32Array(0), count: 0 }     // 12 边/实体，每段 2 顶点
  let links = { data: new Float32Array(0), count: 0 }     // 每链 2 顶点（悬空已剔除）
  let linkTotal = 0
  let chunkCount = 0
  let bounds = null
  // 拾取用：每个实体的 bbox 中心（格坐标）+ 上一帧的相机矩阵与视口
  let centers = []
  let lastVp = null
  let lastCell = 0
  let lastW = 0
  let lastH = 0

  // ---- 代际计数 ----
  // 写时 gen++，上传成功后 uploadedGen = gen。布尔量（dirty=true/false）挡不住
  // 「上传进行中又被写一次」：那种情况下标志已翻回，GPU 上却是旧数据。
  let gen = 0
  let uploadedGen = -1

  // ---- 相机 / 尺寸 ----
  let cell = CELL
  let pointSize = POINT_SIZE
  let distOverride = 0              // 0 = 自动（按数据包围盒取景）

  // ------------------------------------------------------------ 小工具
  function isEnabled(cap) {
    try { return typeof gl.isEnabled === 'function' ? !!gl.isEnabled(cap) : false } catch (e) { return false }
  }
  function getParam(p, dflt) {
    try { return typeof gl.getParameter === 'function' ? gl.getParameter(p) : dflt } catch (e) { return dflt }
  }
  function setEnabled(cap, on) {
    try { if (on) gl.enable(cap); else gl.disable(cap) } catch (e) { /* 上下文已失效 */ }
  }

  function compile(type, source, tag) {
    const s = gl.createShader(type)
    gl.shaderSource(s, source)
    gl.compileShader(s)
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(s)
      gl.deleteShader(s)
      throw new Error('[wire/gl] ' + tag + ' compile failed: ' + log)
    }
    return s
  }
  function link(vsSrc, fsSrc, tag) {
    const vs = compile(gl.VERTEX_SHADER, vsSrc, tag + '.vert')
    const fs = compile(gl.FRAGMENT_SHADER, fsSrc, tag + '.frag')
    const p = gl.createProgram()
    gl.attachShader(p, vs)
    gl.attachShader(p, fs)
    gl.linkProgram(p)
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(p)
      gl.deleteProgram(p)
      gl.deleteShader(vs)
      gl.deleteShader(fs)
      throw new Error('[wire/gl] ' + tag + ' link failed: ' + log)
    }
    gl.deleteShader(vs)
    gl.deleteShader(fs)
    return p
  }

  // 回收本模块自己建的东西。只删自己持有的句柄 —— init 失败时也一样，
  // 绝不按名字去猜宿主的资源。
  function releaseOwn() {
    try {
      if (gl) {
        if (vbo) gl.deleteBuffer(vbo)
        if (cornerVao) gl.deleteVertexArray(cornerVao)
        if (edgeVao) gl.deleteVertexArray(edgeVao)
        if (linkVao) gl.deleteVertexArray(linkVao)
        if (plateVao) gl.deleteVertexArray(plateVao)
        if (gridVao) gl.deleteVertexArray(gridVao)
        if (pointProg) gl.deleteProgram(pointProg)
        if (lineProg) gl.deleteProgram(lineProg)
        if (plateProg) gl.deleteProgram(plateProg)
      }
    } catch (e) { /* 上下文已失效 */ }
    vbo = null; cornerVao = null; edgeVao = null; linkVao = null
    plateVao = null; plateCount = 0
    gridVao = null; gridCount = 0
    borderCount = 0; plateSpanCells = 0
    pointProg = null; lineProg = null; plateProg = null
    pPos = pCol = lPos = lCol = aXZ = -1
    uPvp = uPscale = uPsize = uLvp = uLscale = uLcolor = null
    uLgain = null
    uPlvp = uPlscale = uPlcolor = null; uPlchunk = null
    uploadedGen = -1
  }

  // ------------------------------------------------------------ init
  // 宿主环境要求：WebGL2（或带 OES_vertex_array_object 的 WebGL1）—— 要用 VAO。
  // 宿主（static/ocean-engine.js）取的就是 webgl2，和 voxel-terrain 同一个前提。
  // 不满足时这里返回 false，画面只是没有点线，不会整帧崩。
  function init(glCtx) {
    if (ready) return true
    if (disposed) return false        // dispose 是终态：要重来就新建一个 pass
    if (!glCtx) return false
    gl = glCtx
    try {
      pointProg = link(VS_POINT, FS_POINT, 'point')
      lineProg = link(VS_LINE, FS_LINE, 'line')
      plateProg = link(VS_PLATE, FS_PLATE, 'plate')

      // 一个 VBO 装四批数据（地基/立方体/链和网格），所以一次 bufferData 就是一次上传。
      // 拆成多个缓冲就要多次，而「有没有每帧重建」正是按上传次数判的。
      vbo = gl.createBuffer()
      cornerVao = gl.createVertexArray()
      edgeVao = gl.createVertexArray()
      linkVao = gl.createVertexArray()
      plateVao = gl.createVertexArray()
      gridVao = gl.createVertexArray()

      pPos = gl.getAttribLocation(pointProg, 'aPos')
      pCol = gl.getAttribLocation(pointProg, 'aColor')
      lPos = gl.getAttribLocation(lineProg, 'aPos')
      lCol = gl.getAttribLocation(lineProg, 'aColor')
      aXZ = gl.getAttribLocation(plateProg, 'aXZ')

      uPvp = gl.getUniformLocation(pointProg, 'uViewProj')
      uPscale = gl.getUniformLocation(pointProg, 'uScale')
      uPsize = gl.getUniformLocation(pointProg, 'uPointSize')
      uLvp = gl.getUniformLocation(lineProg, 'uViewProj')
      uLscale = gl.getUniformLocation(lineProg, 'uScale')
      uLcolor = gl.getUniformLocation(lineProg, 'uColor')
      uLgain = gl.getUniformLocation(lineProg, 'uColorGain')
      uPlvp = gl.getUniformLocation(plateProg, 'uViewProj')
      uPlscale = gl.getUniformLocation(plateProg, 'uScale')
      uPlcolor = gl.getUniformLocation(plateProg, 'uColor')
      uPlchunk = gl.getUniformLocation(plateProg, 'uChunkSize')

    } catch (error) {
      // 失败返回 false，不抛：低端显卡/驱动问题上，宿主应该只是看不到东西，不是整帧崩。
      if (typeof console !== 'undefined' && console.warn) {
        console.warn(error && error.message ? error.message : error)
      }
      releaseOwn()
      gl = null
      ready = false
      return false
    }
    ready = true
    return true
  }

  // ------------------------------------------------------------ 数据
  // chunk.mjs 的契约是整数格，外部写入的实体可能不守约（浮点 bbox 会抛）。
  // 渲染层不能因为一个坏实体整帧崩 —— 抛了就退化成按中心点计数。
  function countChunks(ents) {
    if (!ents.length) return 0
    try {
      return buildIndex(ents).main.size
    } catch (e) {
      const keys = new Set()
      for (const e of ents) {
        const b = e && e.bbox
        if (!b || b.length < 6) continue
        const kx = Math.floor((b[0] + b[3] * 0.5) / CHUNK)
        const ky = Math.floor((b[1] + b[4] * 0.5) / CHUNK)
        const kz = Math.floor((b[2] + b[5] * 0.5) / CHUNK)
        if (!Number.isFinite(kx) || !Number.isFinite(ky) || !Number.isFinite(kz)) continue
        keys.add(kx + ',' + ky + ',' + kz)
      }
      return keys.size
    }
  }

  function loadEntities(list) {
    if (disposed) return
    const arr = Array.isArray(list) ? list : []
    live = arr.filter((e) => e && !e.removed)
    const cube = buildCubes(live)     // 角点 + 立方体的边，一次算完（顺序由 id 定）
    corners = cube.corners
    edges = cube.edges
    links = buildLinks(live)          // 悬空链在这里就被跳过了，不进 GPU
    linkTotal = live.reduce((n, e) => n + ((e.links || []).length), 0)
    // 【拾取用的中心点】点回原文需要知道"这个像素下面是哪个实体"。
    //   用 bbox 中心而不是角点：8 个角都能点中的话，点到"边"和点到"别的东西"分不开。
    centers = live.map((e) => {
      const b = e.bbox || [0, 0, 0, 1, 1, 1]
      return { id: String(e.id), x: b[0] + b[3] / 2, y: b[1] + b[4] / 2, z: b[2] + b[5] / 2 }
    })
    // 包围盒按角点算，不按中心点：立方体会伸出去，按中心取景会把边裁在画面外。
    bounds = boundsOfPoints(corners.data, corners.count)
    chunkCount = countChunks(live)
    gen += 1
  }

  function clear() {
    loadEntities([])
  }

  // ------------------------------------------------------------ 几何（CPU 侧，单位=格）
  // 地基边长（格）：先定一块够大的地，数据再放上去。
  // 边长 = max(2048, ceil(最大跨度 × 1.6 / 64) × 64) —— ceil 到 64 的整数倍，2048 本身就是整数倍。
  // 只读 bounds，不读 chunkCount / 实体数：数据一长条，地也不许跟着变长条。
  function plateSpanOf(b) {
    let span = 0
    if (b) {
      const s = Math.max(b[3] - b[0], b[4] - b[1], b[5] - b[2])
      if (Number.isFinite(s) && s > 0) span = s
    }
    return Math.max(PLATE_MIN_SPAN, Math.ceil((span * PLATE_GROW) / CHUNK) * CHUNK)
  }

  // 盘子以数据包围盒中心为中心（没有数据 = 原点）。
  // 相机不跟着盘子走（仍按数据取景），所以盘子边缘自然出画 —— 看起来像无限地面。
  function plateRect() {
    const half = plateSpanOf(bounds) * 0.5
    const cx = bounds ? (bounds[0] + bounds[3]) * 0.5 : 0
    const cz = bounds ? (bounds[2] + bounds[5]) * 0.5 : 0
    return { x0: cx - half, z0: cz - half, x1: cx + half, z1: cz + half, span: half * 2, cx, cz }
  }

  // 地基：一块铺在 y=0 的固定大盘子。顶点只有 xz，没有颜色 —— 棋盘格在片元里算。
  // 两个三角形的顶点序和 voxel-terrain 的 buildGround 一致。
  function plateGeometry() {
    const r = plateRect()
    return {
      data: new Float32Array([
        r.x0, r.z0, r.x1, r.z0, r.x0, r.z1,
        r.x0, r.z1, r.x1, r.z0, r.x1, r.z1,
      ]),
      count: PLATE_VERTS,
      span: r.span,
    }
  }

  // 网格：步长 = chunk（64 格），铺满整个盘子。盘子变大线就变多，但仍然是静态缓冲。
  // 四条边线跟着网格走同一趟绘制：顶点第 4 个 float 是亮度增益（网格 1、边线 BORDER_GAIN）。
  function gridGeometry() {
    const step = CHUNK
    const r = plateRect()
    const x0 = Math.floor(r.x0 / step) * step, x1 = Math.ceil(r.x1 / step) * step
    const z0 = Math.floor(r.z0 / step) * step, z1 = Math.ceil(r.z1 / step) * step
    const seg = []                     // [x, y, z, gain]
    let nx = 0, nz = 0
    for (let x = x0; x <= x1 && nx < MAX_GRID_LINES; x += step, nx++) seg.push(x, 0, z0, 1, x, 0, z1, 1)
    for (let z = z0; z <= z1 && nz < MAX_GRID_LINES; z += step, nz++) seg.push(x0, 0, z, 1, x1, 0, z, 1)
    const gridVerts = nx * 2 + nz * 2
    // 四条边各一段，首尾相接。比网格亮，让「大陆到这里为止」一眼可见。
    const g = BORDER_GAIN
    const edge = [
      r.x0, 0, r.z0, g, r.x1, 0, r.z0, g,
      r.x1, 0, r.z0, g, r.x1, 0, r.z1, g,
      r.x1, 0, r.z1, g, r.x0, 0, r.z1, g,
      r.x0, 0, r.z1, g, r.x0, 0, r.z0, g,
    ]
    const borderVerts = edge.length / 4
    // 6 float/顶点：xyz + 增益（放 r 分量）—— 点/线/网格共用同一个跨距
    const out = new Float32Array((seg.length + edge.length) / 4 * 6)
    let j = 0
    const put = (src) => {
      for (let i = 0; i < src.length; i += 4) {
        out[j] = src[i]; out[j + 1] = src[i + 1]; out[j + 2] = src[i + 2]; out[j + 3] = src[i + 3]
        j += 6
      }
    }
    put(seg); put(edge)                // 网格在前、边线在后：同一趟 drawArrays 就是连续的
    return { data: out, count: gridVerts + borderVerts, gridVerts, borderVerts }
  }

  // ------------------------------------------------------------ 上传（唯一入口）
  function flush() {
    if (uploadedGen === gen) return
    if (!ready || !gl) return

    const cc = corners.count
    const ec = edges.count
    const lc = links.count
    const plate = plateGeometry()
    const grid = gridGeometry()

    // 地基在前，然后角点、边、链、网格：五段同一个 Float32Array，一次 bufferData 传完，
    // 所以「一次数据变化 = 一次上传」这条不变量还成立（自测按上传次数判）。
    const plateF = plate.count * 2          // 地基每个顶点 2 个 float
    const cornerF = plateF                  // 角点从这里开始（6 float/顶点，带颜色）
    const edgeF = cornerF + cc * 6
    const linkF = edgeF + ec * 6
    const gridF = linkF + lc * 6
    const total = plateF + (cc + ec + lc) * 6 + grid.data.length

    if (total > 0) {
      const all = new Float32Array(total)
      all.set(plate.data, 0)
      all.set(corners.data, cornerF)
      all.set(edges.data, edgeF)
      all.set(links.data, linkF)
      all.set(grid.data, gridF)

      gl.bindBuffer(gl.ARRAY_BUFFER, vbo)
      gl.bufferData(gl.ARRAY_BUFFER, all, gl.DYNAMIC_DRAW)   // 全模块唯一的上传点

      // 五个 VAO 各指同一个缓冲的一段；偏移只在这一点上算，不进每帧。
      gl.bindVertexArray(plateVao)
      if (aXZ >= 0) {
        gl.enableVertexAttribArray(aXZ)
        gl.vertexAttribPointer(aXZ, 2, gl.FLOAT, false, PLATE_STRIDE, 0)
      }

      gl.bindVertexArray(cornerVao)
      if (pPos >= 0) {
        gl.enableVertexAttribArray(pPos)
        gl.vertexAttribPointer(pPos, 3, gl.FLOAT, false, STRIDE, cornerF * 4)
      }
      if (pCol >= 0) {
        gl.enableVertexAttribArray(pCol)
        gl.vertexAttribPointer(pCol, 3, gl.FLOAT, false, STRIDE, cornerF * 4 + 12)
      }

      // 边/链/网格的偏移随角点数变，所以每次上传重指一次 —— 只在上传路径里，不进每帧。
      gl.bindVertexArray(edgeVao)
      if (lPos >= 0) {
        gl.enableVertexAttribArray(lPos)
        // 【边/链是 3 float/顶点，网格是 6 float/顶点 —— 两种跨距不能共用】
        // 这里以前错用了 STRIDE(24)：第二个端点会读到下一段的首顶点，
        // 于是每条线都被画到错误的位置（屏幕上那团乱线就是这个）。
        gl.vertexAttribPointer(lPos, 3, gl.FLOAT, false, LINE_STRIDE, edgeF * 4)
      }

      gl.bindVertexArray(linkVao)
      if (lPos >= 0) {
        gl.enableVertexAttribArray(lPos)
        gl.vertexAttribPointer(lPos, 3, gl.FLOAT, false, LINE_STRIDE, linkF * 4)
      }

      gl.bindVertexArray(gridVao)
      if (lPos >= 0) {
        gl.enableVertexAttribArray(lPos)
        gl.vertexAttribPointer(lPos, 3, gl.FLOAT, false, STRIDE, gridF * 4)
      }
      // 网格顶点第 4 个 float = 亮度增益：边线更亮就靠它，不靠第二个 program、也不多一趟绘制。
      if (lCol >= 0) {
        gl.enableVertexAttribArray(lCol)
        gl.vertexAttribPointer(lCol, 3, gl.FLOAT, false, STRIDE, gridF * 4 + 12)
      }

      gl.bindVertexArray(null)
      gl.bindBuffer(gl.ARRAY_BUFFER, null)

      plateCount = plate.count
      gridCount = grid.gridVerts
      borderCount = grid.borderVerts
      plateSpanCells = plate.span
    }
    // 落账必须在真正传完之后。上传抛错（上下文丢失）时它会停在旧代际上，下一次 draw 重试。
    uploadedGen = gen
  }

  // ------------------------------------------------------------ 相机
  const centerCells = () => (bounds
    ? [(bounds[0] + bounds[3]) * 0.5, (bounds[1] + bounds[4]) * 0.5, (bounds[2] + bounds[5]) * 0.5]
    : [0, 0, 0])

  function radiusCells() {
    if (!bounds) return SAFE_RADIUS
    const dx = (bounds[3] - bounds[0]) * 0.5
    const dy = (bounds[4] - bounds[1]) * 0.5
    const dz = (bounds[5] - bounds[2]) * 0.5
    const r = Math.sqrt(dx * dx + dy * dy + dz * dz)
    // 单个点 → 半径 0。给它安全半径，否则相机贴在数据上什么都看不见。
    return r > 0 ? r : SAFE_RADIUS
  }

  function target() {
    const c = centerCells()
    return [c[0] * cell, c[1] * cell, c[2] * cell]
  }

  function dist() {
    if (distOverride > 0) return distOverride
    return Math.max(radiusCells() * cell * FILL, MIN_DIST)
  }

  function eye() {
    const t = target()
    const d = dist()
    // 方位固定从 +Z 看过来，俯角固定 —— 只有距离可变，所以是推拉不是旋转。
    return [t[0], t[1] + Math.sin(PITCH) * d, t[2] + Math.cos(PITCH) * d]
  }

  function setDist(n) {
    distOverride = Number.isFinite(n) && n > 0 ? n : 0
    return eye()
  }

  // 改一格等于多少宿主单位。顶点数据不重建 —— 缩放只是 uScale 换个数。
  function setScale(n) {
    if (Number.isFinite(n) && n > 0) cell = n
    return cell
  }

  function setPointSize(n) {
    if (Number.isFinite(n) && n > 0) pointSize = n
    return pointSize
  }

  // ------------------------------------------------------------ 拾取（点回原文用）
  // 输入是画布内的像素坐标（左上角原点，和鼠标事件一致）。
  // 做法：把每个实体的中心投到屏幕，取最近的一个；超过阈值就当没点中。
  // 【为什么不读深度缓冲】线框是加性混合、不写深度，深度里什么都没有。
  // 【为什么要阈值】1060 个实体挤在一起时，"最近的那个"可能离鼠标很远，
  //   那时候给答案就是瞎猜 —— 宁可说"没点中"。
  function pick(px, py, radius) {
    if (!lastVp || !lastW || !lastH || !centers.length) return null
    const m = lastVp
    const r = Number.isFinite(radius) ? radius : 18
    let best = null
    let bestD = Infinity
    for (const c of centers) {
      // 格坐标 → 世界坐标（着色器里是 pos * uScale）
      const x = c.x * lastCell, y = c.y * lastCell, z = c.z * lastCell
      // 列主序：clip = M * (x,y,z,1)
      const cx = m[0] * x + m[4] * y + m[8] * z + m[12]
      const cy = m[1] * x + m[5] * y + m[9] * z + m[13]
      const cw = m[3] * x + m[7] * y + m[11] * z + m[15]
      if (!(cw > 1e-6)) continue                 // 在相机背后
      const ndcX = cx / cw, ndcY = cy / cw
      if (ndcX < -1.2 || ndcX > 1.2 || ndcY < -1.2 || ndcY > 1.2) continue
      const sx = (ndcX * 0.5 + 0.5) * lastW
      const sy = (1 - (ndcY * 0.5 + 0.5)) * lastH
      const d = Math.hypot(sx - px, sy - py)
      if (d < bestD) { bestD = d; best = c }
    }
    return bestD <= r ? { id: best.id, dist: Math.round(bestD * 10) / 10 } : null
  }

  // ------------------------------------------------------------ 画
  function draw(cam, env) {
    if (disposed || !ready) return

    // 上传在可见性守卫之前：数据层不能依赖「现在看不看得见」。
    // 写在守卫之后的话，隐藏期间写入的数据永远传不上去，再显示时第一帧是空的。
    try { flush() } catch (e) { /* 上下文丢失：uploadedGen 没落账，下次重试 */ }

    // 矩阵由调用方给（它同时用 eye()/target() 定位自己的相机）。
    // 没有矩阵就什么都不画 —— 拿单位矩阵硬凑只会把点全画在屏幕中心。
    if (!cam || !cam.viewProj || cam.viewProj.length !== 16) return
    // 【记下这一帧的相机与视口】拾取必须用"画出这一帧时的那套参数"，
    //   否则鼠标点的位置和屏幕上看到的东西对不上（尤其相机在动的时候）。
    //   记在**可见性守卫之前**：宿主即使把这一层隐藏了，相机参数照样在更新，
    //   而 pick 不该因为"现在没画"就说"没点中"（实测撞过一次，正中点点不中）。
    lastVp = cam.viewProj
    lastCell = cell
    // 绘制缓冲优先；有些上下文（或测试替身）没有这个属性，退回 canvas 的尺寸。
    lastW = gl.drawingBufferWidth || (gl.canvas && gl.canvas.width) || 0
    lastH = gl.drawingBufferHeight || (gl.canvas && gl.canvas.height) || 0

    if (!visible) return
    const cc = corners.count
    const ec = edges.count
    const lc = links.count
    // 没有实体也要把地基和网格画出来 —— 空模式不该是一片黑，它应该是一块空工地。
    if (plateCount === 0 && gridCount === 0 && borderCount === 0 && cc === 0 && ec === 0 && lc === 0) return

    const e = env || {}
    // env.time 暂时不进着色器：数据是离散的，闪烁只会干扰读数。留给以后的流动效果。

    // ---- 状态快照 ----
    // 只用「进来是什么就还什么」，不假设调用方会兜底：下游还有 bloom 和 composite。
    // 地基那一趟要翻四项状态，所以 CULL_FACE 也必须进快照。
    const blendWas = isEnabled(gl.BLEND)
    const depthWas = isEnabled(gl.DEPTH_TEST)
    const cullWas = isEnabled(gl.CULL_FACE)
    const maskWas = getParam(gl.DEPTH_WRITEMASK, true)
    const srcRgb = getParam(gl.BLEND_SRC_RGB, null)
    const dstRgb = getParam(gl.BLEND_DST_RGB, null)

    try {
      // ---- 1. 地基：不透明 ----
      // 关混合（加性下深色等于不画）+ 开深度 + 写字深度，顺序也必须是它第一个。
      // 【2026-12-16 工位7lead 修】第一版把整个 if 都包进 SHOW_GRID，结果格子没了、世界也没了。
      //   原因不是"跳过了 drawArrays"这么简单：这一趟同时把四样状态摆好
      //   （关混合 / 开深度 + 写深度 / 关剔除），后面的角点与边趟**默认依赖这一趟之后的基线**。
      //   现在改成：状态照摆、prog 照绑、uniform 照设，**只跳过最后那一次 drawArrays**。
      if (plateCount > 0) {
        gl.disable(gl.BLEND)
        gl.enable(gl.DEPTH_TEST)
        gl.depthMask(true)
        gl.disable(gl.CULL_FACE)        // 投影后绕序会翻，quad 不能剔除
        gl.useProgram(plateProg)
        if (uPlvp) gl.uniformMatrix4fv(uPlvp, false, cam.viewProj)
        if (uPlscale) gl.uniform1f(uPlscale, cell)
        if (uPlcolor) gl.uniform3fv(uPlcolor, PLATE_COLOR)
        if (uPlchunk) gl.uniform1f(uPlchunk, CHUNK)   // 棋盘格按 chunk 交错
        gl.bindVertexArray(plateVao)
        if (SHOW_PLATE) gl.drawArrays(gl.TRIANGLES, 0, plateCount)
      }

      // ---- 2/3/4/5. 网格 → 角点 → 边 → 链：加性、关深度、不写深度 ----
      gl.enable(gl.BLEND)
      gl.blendFunc(gl.ONE, gl.ONE)      // 加性：顺序无关的前提
      gl.disable(gl.DEPTH_TEST)         // 关深度测试 ⟹ 永不排序
      gl.depthMask(false)

      // 网格最先：它是量尺，压在立方体下面
      gl.useProgram(lineProg)
      if (uLvp) gl.uniformMatrix4fv(uLvp, false, cam.viewProj)
      if (uLscale) gl.uniform1f(uLscale, cell)
      if (uLcolor) gl.uniform3fv(uLcolor, GRID_COLOR)
      // 网格 + 四条边线：同一趟绘制（边的增益在顶点里），所以每帧仍然是五趟。
      if (uLgain) gl.uniform1f(uLgain, 1)
      // 【2026-12-16 工位7lead】用户原话：底座无数格子和网络线条是干扰，要不可见。
      //   只关这两趟（地基盘 + 网格/边线）；角点、立方体边、链是知识本体，照旧画。
      //   写成开关而不是删代码：想看的时候把 SHOW_GRID 改 true 即可，行为可逆。
      if (SHOW_GRID && gridCount + borderCount > 0) {
        gl.bindVertexArray(gridVao)
        gl.drawArrays(gl.LINES, 0, gridCount + borderCount)
      }

      gl.useProgram(pointProg)
      if (uPvp) gl.uniformMatrix4fv(uPvp, false, cam.viewProj)
      if (uPscale) gl.uniform1f(uPscale, cell)
      if (uPsize) gl.uniform1f(uPsize, pointSize)
      if (cc > 0) {
        gl.bindVertexArray(cornerVao)
        gl.drawArrays(gl.POINTS, 0, cc)
      }

      // 边和链：同一个 program，只换 uColor —— 只多一次 drawArrays，不多一个 program 编译。
      gl.useProgram(lineProg)
      if (uLvp) gl.uniformMatrix4fv(uLvp, false, cam.viewProj)
      if (uLscale) gl.uniform1f(uLscale, cell)
      // 边/链不用逐顶点增益（那两个 VAO 根本没开 aColor）：把增益通道关掉，颜色全看 uColor。
      if (uLgain) gl.uniform1f(uLgain, 0)
      if (uLcolor) gl.uniform3fv(uLcolor, EDGE_COLOR)
      if (ec > 0) {
        gl.bindVertexArray(edgeVao)
        gl.drawArrays(gl.LINES, 0, ec * 2)
      }
      if (uLcolor) gl.uniform3fv(uLcolor, LINK_COLOR)
      if (lc > 0) {
        gl.bindVertexArray(linkVao)
        gl.drawArrays(gl.LINES, 0, lc * 2)
      }
    } finally {
      gl.bindVertexArray(null)
      gl.useProgram(null)
      // 深度掩码必须还原：地基那一趟写的是 true，漏还原下游 bloom/composite 的深度就全错。
      gl.depthMask(maskWas === false ? false : true)
      if (srcRgb !== null && dstRgb !== null) gl.blendFunc(srcRgb, dstRgb)
      setEnabled(gl.CULL_FACE, cullWas)
      setEnabled(gl.BLEND, blendWas)
      setEnabled(gl.DEPTH_TEST, depthWas)
    }
  }

  // ------------------------------------------------------------ 其它
  function stats() {
    return {
      entities: live.length,
      cubes: corners.count / 8,         // 画出来的立方体个数（= 存活实体数）
      links: linkTotal,                 // 引用总数（含悬空）
      points: corners.count,            // 角点顶点数（8/实体）
      edges: edges.count,               // 立方体边：线段数（12/实体）
      lines: links.count,               // 链：真正画出来的线段（悬空已剔除）
      chunkCount,
      plate: plateCount > 0 ? 1 : 0,    // 地基有没有可画的几何（上传后才为 1）
      grid: gridCount,                  // 网格顶点数
      border: borderCount,              // 边线顶点数（四条边 = 8）
      plateSpan: plateSpanCells,        // 盘子边长（格），上传后才有值
    }
  }

  function setVisible(on) { visible = !!on }
  function isVisible() { return visible }

  function dispose() {
    if (disposed) return
    disposed = true
    ready = false
    visible = false
    releaseOwn()                        // 只删自己的句柄
    gl = null                           // 之后的 draw 直接早退，不再碰上下文
    // 数据不清：dispose 是「模块被卸载」，不是「世界被清空」。
  }

  const pass = {
    // ready 必须是活的：宿主用 `pass.ready` 决定画不画（照 voxel 的调用约定）。
    get ready() { return ready },
    init, loadEntities, clear, draw, pick,
    setVisible, isVisible,
    eye, target, setDist, setScale, setPointSize,
    stats, dispose,
  }
  return pass
}

export default createPass
