// 规则求值器（按目录传参版）：能力 = 数据（规则库里的围栏块），代码 = 这一份。
//
// 【为什么在插件里】原来那份 `解释器验收数据/规则求值器.mjs` 把 DIR / LOG 写死成这台机器的
//   知识大陆 + 那个世界日志，等于只能对**一个世界**求值。声明式触发器要在任意目录跑，就不能靠它。
//   ⚠ 现在是两份实现：这一份是插件里的**规范版**，工作区那份是验收脚本。
//     两边必须同口径（本文件的测试拿验收脚本的真实输出逐字比对了 等距排位/按断分栏）；改任一边都要同步。
//     收口办法：把工作区那份改成 import 本模块的瘦壳 —— 待办，没做。
//
// 【本事边界】只做**布局类**（类型=布局）。几何类（支撑/碰撞）由 wire_compute 直接读规则库，
//   不经求值器 —— 这条路原来就是这么分的，别合并。
//
// 硬规矩（解释器侧定的，逐条照抄）：
//   ① 参数必须在 ```规则 围栏块里；② 每行一个 键=值；
//   ③ 未知键必须报错；缺键用默认值但打印；缺 复核=是 直接拒。
//   ④ 指纹里不许出现 `|` 和换行（db 有转义，行会被切断），整行 ≤120 字符。

const 已知键 = new Set(['复核', '类型', '版本', '名', '轴', '起点', '间隔', '固定z', '分组', '栏距'])
const 默认值 = { 版本: '1', 轴: 'x', 起点: '60', 间隔: '8', 固定z: '640', 分组: '无', 栏距: '40' }

const fnv1a = (s) => {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i += 1) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
  return h.toString(16).padStart(8, '0')
}

// 从 规则库.md 的正文里切出规则段（口径与 index.js 的 读规则块 一致）
function blocks(md) {
  return [...String(md || '').replace(/\r\n/g, '\n').matchAll(/^## (.+)$\n([\s\S]*?)(?=^## |(?![\s\S]))/gm)]
    .map((m) => ({ title: m[1].trim(), body: m[2] }))
}

/**
 * @param {object} input
 * @param {string} input.md      规则库.md 全文
 * @param {string} input.规则名   片段名或其中一段（包含匹配）
 * @param {string[]} input.order 对象 id（按 succeeds 链序）
 * @param {object} input.coords  id → ['断:X', …]
 */
export function evalLayoutRule({ md, 规则名 = '', order = [], coords = {} }) {
  const bs = blocks(md)
  const block = bs.find((b) => b.title.includes(规则名))
  if (!block) return { ok: false, error: '没有这条规则。现有：' + (bs.map((b) => b.title).join(' / ') || '空') }

  const fence = block.body.match(/```规则\n([\s\S]*?)```/)
  if (!fence) return { ok: false, error: `规则「${block.title}」没有 \`\`\`规则 围栏块 —— 参数不许散落在正文里` }

  // 【先判类型，再查键】几何规则的键不在布局白名单里，先跑白名单会误报"未知键"
  const t0 = fence[1].match(/^\s*类型\s*=\s*(.+)$/m)
  const 类型 = t0 ? t0[1].trim() : ''
  if (类型 !== '布局') {
    return {
      ok: false,
      error: `规则「${block.title}」的类型是「${类型 || '（未写）'}」，不是 布局 —— 求值器只管布局；`
        + '几何类规则（支撑/碰撞）由 wire_compute 直接读，不需要求值器。',
    }
  }

  const P = {}
  for (const raw of fence[1].split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    const m = line.match(/^([^=]+)=(.+)$/)
    if (!m) return { ok: false, error: `规则「${block.title}」的这行不是 键=值：「${line}」` }
    const k = m[1].trim()
    const v = m[2].trim()
    if (!已知键.has(k)) return { ok: false, error: `规则「${block.title}」有未知键「${k}」（合法键：${[...已知键].join('/')}）` }
    if (k in P) return { ok: false, error: `规则「${block.title}」的键「${k}」写了两次` }
    P[k] = v
  }
  if (P['复核'] !== '是') return { ok: false, error: `规则「${block.title}」未复核（缺 复核=是）——不许生效` }
  const 缺键 = []
  for (const k of Object.keys(默认值)) if (!(k in P)) { P[k] = 默认值[k]; 缺键.push(k) }

  const 轴 = P['轴']
  const 起点 = Number(P['起点'])
  const 间隔 = Number(P['间隔'])
  const 固定z = Number(P['固定z'])
  const 分组 = P['分组']
  const 栏距 = Number(P['栏距'])
  for (const [k, v] of Object.entries({ 起点, 间隔, 固定z, 栏距 })) {
    if (!Number.isFinite(v)) return { ok: false, error: `规则「${block.title}」的 ${k} 不是数字：「${P[k]}」` }
  }
  if (轴 !== 'x' && 轴 !== 'z') return { ok: false, error: `规则「${block.title}」的 轴 只能是 x/z，收到「${轴}」` }
  if (分组 !== '无' && 分组 !== '断') return { ok: false, error: `规则「${block.title}」的 分组 只能是 无/断，收到「${分组}」` }
  const 短名 = String(P['名'] || '')
  if (!/^[a-z0-9_-]{2,12}$/.test(短名)) return { ok: false, error: `规则「${block.title}」的 名 必须是 2–12 位 ASCII（收到「${短名}」）` }
  const 版本 = Number(P['版本'])
  if (!Number.isFinite(版本) || 版本 < 1) return { ok: false, error: `规则「${block.title}」的 版本 必须是 ≥1 的整数，收到「${P['版本']}」` }

  const 规则名_ = block.title.replace(/^规则[·:：]/, '').trim()
  const 参数串 = Object.keys(默认值).map((k) => k + '=' + P[k]).join(',')
  const 参数hash = fnv1a(参数串)
  const 内容名 = `规则/${规则名_}/v${版本}|${参数串}`
  const 指纹 = (ok) => `rule=${短名};v=${版本};n=〈n〉;o=${ok};h=${参数hash}`
  const 前置 = [
    '痛苦 then',
    `sys:crystallize(log, ${内容名}) then`,
    'sys:lastid() then',
    `sys:result("${指纹(0)}") then`,
  ].join('\n')
  const 收尾 = `sys:result("${指纹(1)}") then`

  // 用 〈i〉 而不是算好的常量：宿主按实体逐个替换，x = 起点 + i × 间隔
  const src = (z) => [
    '痛苦 then',
    'sys:crystallize(log, 〈id〉) then',
    'sys:lastid() then',
    'sys:math(set, 1, 〈i〉) then',
    `sys:math(multo, 1, ${间隔}) then`,
    `sys:math(addto, 1, ${起点}) then`,
    `sys:math(set, 2, ${z}) then`,
    'sys:math(vset, reg0, 0, reg1) then',
    'sys:math(vset, reg0, 1, 0) then',
    'sys:math(vset, reg0, 2, reg2) then',
    'sys:math(vget, reg0, 0, reg11) then',
    'sys:math(subto, 11, reg1) then',
    'sys:assert(reg11, 0) then',
    'sys:math(vget, reg0, 2, reg12) then',
    'sys:math(subto, 12, reg2) then',
    'sys:assert(reg12, 0) then',
    'sys:math(set, 13, reg1) then',
    `sys:math(subto, 13, ${起点}) then`,
    `sys:math(modto, 13, ${间隔}) then`,
    'sys:assert(reg13, 0) then',
    'sys:push(print, "自证 槽0=") then sys:push(print, reg11) then',
    'sys:push(print, " 槽2=") then sys:push(print, reg12) then',
    'sys:push(print, " 步长余=") then sys:push(print, reg13) then',
    'sys:push(print, " 期望 0/0/0") then',
  ].join('\n')

  // 【形状照抄参考实现】它是 `{规则,版本,内容名,调用数,ids,前置,收尾,source}`，
  //   分组时是 `{规则,调用数,分组,明细:[…]}`。键序也算口径 —— 逐字比对靠它。
  if (分组 === '无') {
    const one = { 规则: block.title, 版本, 内容名, 调用数: 1, ids: [...order], 前置, 收尾, source: src(固定z) }
    return { ok: true, 调用: [{ 规则: block.title, 版本, 内容名, ids: [...order], 前置, 收尾, source: src(固定z) }], 输出: one, 缺键 }
  }

  // 分组=断：按 _坐标.json 的 断:X 分栏，每栏一次调用
  const lanes = new Map()
  for (const id of order) {
    const c = coords[id] || []
    const duan = (c.find((v) => String(v).startsWith('断:')) || '断:缺').slice(2)
    if (!lanes.has(duan)) lanes.set(duan, [])
    lanes.get(duan).push(id)
  }
  const 明细 = []
  let k = 0
  for (const [duan, ids] of lanes) {
    明细.push({ 规则: block.title, 版本, 内容名, 栏: duan, ids, 前置, 收尾, source: src(固定z + k * 栏距) })
    k += 1
  }
  return {
    ok: true,
    调用: 明细,
    输出: { 规则: block.title, 调用数: 明细.length, 分组: '断', 明细 },
    缺键,
  }
}
