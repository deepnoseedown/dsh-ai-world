// 商店排序：反头部。判据见 创世大陆-交接/知识显形模块/商店·反头部规则.md
//
// 【一句话】排序不改赞数（赞是事实），只改「怎么排」；而且每次出榜都要说清口径，
//   因为「降级衰减」和「逐条衰减」算出来的名次不一样，不标口径等于让人误读。
//
// 四条机制（少一条就退化成总赞榜）：
//   1 时间衰减   有效赞 = Σ 每条赞 × 0.5^(龄/半衰期)；拿不到逐条赞龄就退化成整体龄，并标 口径:降级
//   2 边际递减   边际分 = log2(1 + 有效赞)
//   3 探索位     尾部 E 位留给「赞少但新」的，候选不足就留空并报告，不拿老条目填
//   4 分格榜     按格分组各自排，一个街区被垄断不连带别的街区消失
//
// 这个模块是纯函数：不读文件、不碰世界、不认 ctx。参数与数据都从外面传进来，所以能单测。

export const DEFAULT_PARAMS = Object.freeze({
  半衰期天: 30,
  榜长: 20,
  探索位比例: 0.2,
  每格前N: 3,
  分格: true,
})

const DAY = 86400000

// 参数归一：缺的用默认值，但要记下来（输出里必须能看见「哪一项是默认的」）
export function readParams(raw) {
  const 缺键 = []
  const p = { ...DEFAULT_PARAMS }
  const src = raw && typeof raw === 'object' ? raw : {}
  for (const k of Object.keys(DEFAULT_PARAMS)) {
    if (src[k] == null) { 缺键.push(k); continue }
    p[k] = src[k]
  }
  const n = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d)
  p.半衰期天 = Math.max(0.0001, n(p.半衰期天, DEFAULT_PARAMS.半衰期天))  // 0 会让除法炸
  p.榜长 = Math.max(1, Math.trunc(n(p.榜长, DEFAULT_PARAMS.榜长)))
  p.探索位比例 = Math.min(1, Math.max(0, n(p.探索位比例, DEFAULT_PARAMS.探索位比例)))
  p.每格前N = Math.max(1, Math.trunc(n(p.每格前N, DEFAULT_PARAMS.每格前N)))
  p.分格 = p.分格 !== false
  return { params: p, 缺键, 来源: 缺键.length ? '默认(缺: ' + 缺键.join('/') + ')' : '文件' }
}

// 实体龄：只认能解释成时间的字段。解释不了就当没有——猜一个时间比没有更糟。
export function ageDays(援, now) {
  if (援 == null) return null
  if (typeof 援 === 'number') {
    // 秒还是毫秒？> 1e11 才当毫秒（2001 年以后的毫秒都大于这个数）
    const ms = 援 > 1e11 ? 援 : 援 * 1000
    const d = (now - ms) / DAY
    return Number.isFinite(d) ? Math.max(0, d) : null
  }
  const t = Date.parse(String(援))
  if (!Number.isFinite(t)) return null
  const d = (now - t) / DAY
  return Number.isFinite(d) ? Math.max(0, d) : null
}

// 单条计分
//   row = { id, 名, 赞数, 赞时间?: number[]|string[]（每条赞各自的时刻）, 建于?: number|string, 格?: string }
export function scoreOf(row, params, now) {
  const 赞数 = Number(row && row.赞数) || 0
  const times = Array.isArray(row && row.赞时间) ? row.赞时间 : null
  let 有效赞 = 赞数
  let 口径 = '逐条赞龄'
  if (times && times.length) {
    有效赞 = 0
    for (const t of times) {
      const ages = ageDays(t, now)
      if (ages == null) { 有效赞 += 1 }               // 某条算不出龄 → 当它是新的（往曝光方向偏，不往压制方向偏）
      else 有效赞 += Math.pow(0.5, ages / params.半衰期天)
    }
  } else {
    const 龄 = ageDays(row && (row.建于 != null ? row.建于 : row.updated_at), now)
    if (龄 == null) 口径 = '降级(无时间)'
    else { 口径 = '降级(整体龄)'; 有效赞 = 赞数 * Math.pow(0.5, 龄 / params.半衰期天) }
  }
  return {
    id: String((row && row.id) || ''),
    名: String((row && row.名) || ''),
    赞数,
    有效赞: Math.round(有效赞 * 1000) / 1000,
    边际分: Math.round(Math.log2(1 + 有效赞) * 1000) / 1000,
    口径,
    格: String((row && row.格) || '未分格'),
    建于: row && row.建于 != null ? row.建于 : null,
  }
}

const byScore = (x, y) => (y.边际分 - x.边际分) || (x.id < y.id ? -1 : (x.id > y.id ? 1 : 0))
// 新的在前。时间里解析不出来的排最后（不猜它新）。
const toMs = (v) => {
  if (v == null) return 0
  if (typeof v === 'number') return v > 1e11 ? v : v * 1000
  const t = Date.parse(String(v))
  return Number.isFinite(t) ? t : 0
}
const byNew = (x, y) => (toMs(y.建于) - toMs(x.建于)) || (x.id < y.id ? -1 : (x.id > y.id ? 1 : 0))

function median(nums) {
  if (!nums.length) return 0
  const s = [...nums].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

// 出榜
export function rankShop(rows, params, now = Date.now()) {
  const scored = (Array.isArray(rows) ? rows : []).map((r) => scoreOf(r, params, now))
  const 口径 = scored.length && scored.every((r) => r.口径 === '逐条赞龄') ? '逐条赞龄'
    : (scored.some((r) => r.口径 === '逐条赞龄') ? '混合(部分逐条)' : (scored.some((r) => r.口径 === '降级(整体龄)') ? '降级(整体龄)' : '降级(无时间)'))

  const 候选 = [...scored].sort(byScore)
  const 榜长 = Math.min(params.榜长, 候选.length)
  // 【探索位必须按「实际填满的位数」算，不能按参数榜长算】
  //   现场（单测抓到）：候选只有 3 条、参数榜长 20 时，floor(20×0.2)=4 ≥ 3 ⟹ 主选 0 位、
  //   全榜都是探索位，而探索位只收「赞数低于中位数」的，于是 100 赞那条直接消失。
  //   那不是反头部，是丢数据。所以：E 由实际榜长算出，且至少留 1 个主选位。
  //
  // 【全都上得了榜时，探索位是 0】探索位存在的意义是「给被挤掉的留个位置」；
  //   候选数 ≤ 参数榜长 ⟹ 没有东西被挤掉 ⟹ 再留探索位就是拿一条低赞的换掉一条高赞的，
  //   反而把「能全看到」变成「看不全」。这条同样是单测抓出来的。
  const 全收 = 候选.length <= params.榜长
  const E = (全收 || 榜长 <= 1) ? 0 : Math.min(榜长 - 1, Math.max(1, Math.floor(榜长 * params.探索位比例)))

  // 主选：按分排，占前 (榜长 - E) 位
  const 主位数 = Math.max(0, 榜长 - E)
  const 主选 = 候选.slice(0, 主位数)
  const 主选id = new Set(主选.map((r) => r.id))

  // 探索位：赞少但新。候选不足就留空，不拿老条目填。
  const med = median(scored.map((r) => r.赞数))
  const 探索候选 = scored
    .filter((r) => !主选id.has(r.id) && r.赞数 < med)
    .sort(byNew)
  const 探索 = 探索候选.slice(0, E)
  const 探索位空缺 = E - 探索.length

  const 榜 = [
    ...主选.map((r, i) => ({ 位: i + 1, 种类: '主选', ...r })),
    ...探索.map((r, i) => ({ 位: 主位数 + i + 1, 种类: '探索位', ...r })),
  ]

  // 分格榜：每格各自排，取前 N。格内名次与全局名次是两件事，都留着。
  let 分格 = null
  if (params.分格) {
    const g = new Map()
    for (const r of scored) {
      if (!g.has(r.格)) g.set(r.格, [])
      g.get(r.格).push(r)
    }
    分格 = [...g.entries()]
      .map(([格, list]) => ({
        格,
        共: list.length,
        前: [...list].sort(byScore).slice(0, params.每格前N).map((r, i) => ({ 格内位: i + 1, id: r.id, 名: r.名, 边际分: r.边际分 })),
      }))
      .sort((x, y) => (y.前[0] ? y.前[0].边际分 : 0) - (x.前[0] ? x.前[0].边际分 : 0))
  }

  return {
    总数: scored.length,
    榜长,
    榜,
    分格,
    口径,
    探索位: { 应有: E, 实有: 探索.length, 空缺: 探索位空缺, 赞数中位: med },
    未上榜: Math.max(0, scored.length - 榜.length),
  }
}
