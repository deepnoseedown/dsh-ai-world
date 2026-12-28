// 子功能：把握校准（sf_calibration）—— 自报把握率 vs 实际命中率，到底偏了多少。
//
// 为什么要有：「我说八成把握时真实命中率没人算过」。
//   世界已有四件预备程序（账·校准账·2026-12-17 记）：
//     认知_把握校准.wu / 认知_把握校准账.wu / 认知_校准曲线账.wu / 认知_路由校准分账.wu
//   它们都是「给定 (p,h,n) 算偏差/Brier/ECE」的函数，但账上同时自记：
//     「把握校准账 缺[未] 世界无自报把握×实际命中历史数据 四程序已备」
//   本工具接这笔账的口径：先从世界现态找「自报把握 p × 实际命中 h/n」的成对历史记录；
//   - 有记录 → 按 progs/认知_把握校准账.wu 的公式算 自报把握率 / 实际命中率 / 偏差 / Brier / 分档；
//   - 没有   → 如实回 缺[未]（样本数 0，不编数），并给证据与来源。
//
// 认的记录形制（不写死名单，全部现扫）：
//   ① 世界实体标签：
//      单条  「校准样本·p=80,h=8,n=10」（或 把握记录 / 校准记录 同式）
//      单条  「把握:80 命中:8/10」
//      配对  同一实体上「自报把握:80」+「命中:8/10」
//   ② 世界目录文件：_校准记录.json / _把握记录.json（数组，或 {记录:[...]}，项含 p,h,n）
//   ③ 调用方显式传入 记录:[{p,h,n}, …]（标「调用方传入」，不算世界历史）
//   验:n/mask/k/d 只记验证次数/方法位/争议数，不含自报把握 p → 不能当校准样本。
//
// 契约：只读。不改世界、不写文件。
export const needs = ['moduleUrl', 'defaultDir', 'worldFor']

const 截 = (s, n) => { const t = String(s == null ? '' : s); return t.length > n ? t.slice(0, n) + '…' : t }
const 错文 = (error) => String((error && error.message) || error)
const r1 = (x) => Math.round(x * 10) / 10
const r4 = (x) => Math.round(x * 10000) / 10000

// 单条标签里的成对记录
const 合体式 = [
  /(?:校准样本|把握记录|校准记录)[·:：\s]*p\s*[:：=]\s*(\d+(?:\.\d+)?)\s*%?[·,，;；\s]+h\s*[:：=]\s*(\d+)[·,，;；\s]+n\s*[:：=]\s*(\d+)/i,
  /^(?:自报把握|把握率|把握|confidence)\s*[:：=]\s*(\d+(?:\.\d+)?)\s*%?\s*[·,，;；\s]+\s*(?:实际命中|命中)\s*[:：=]\s*(\d+)\s*\/\s*(\d+)\s*$/i,
]
// 同一实体上的配对标签
const 把握式 = /^(?:自报把握|把握率|把握|confidence)\s*[:：=]\s*(\d+(?:\.\d+)?)\s*%?$/i
const 命中式 = /^(?:实际命中|命中|命中数)\s*[:：=]\s*(\d+)\s*\/\s*(\d+)$/i
// 世界账里的验证标签（验:n/mask/k/d）—— 只用来证明「有验证记录但没有把握 p」
const 验式 = /^验\s*[:：]\s*\d+\s*\/\s*\d+\s*\/\s*\d+\s*\/\s*\d+/

export function createFeature(host) {
  return {
    name: 'calibration',
    version: 1,
    tools: [{
      name: 'sf_calibration',
      description: '把握校准（只读）：找世界里「自报把握 p × 实际命中 h/n」的成对历史记录，按 认知_把握校准账.wu 口径算自报把握率、实际命中率、偏差、Brier 与分档；无真实数据时如实回 缺[未]（样本数 0，不编数），带账实体 id / 程序文件行 / 验标签数等证据。可选 记录:[{p,h,n}] 做显式试算（标「调用方传入」）。',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '世界目录，默认工作区' },
          tol: { type: 'number', description: '校准偏差容忍阈（百分点），|偏差|>tol 算越阈，默认 5' },
          记录: {
            type: 'array', description: '可选：显式试算样本 [{p:0..100, h:命中次数, n:总次数}]；标「调用方传入」，不算世界历史',
            items: { type: 'object', properties: { p: { type: 'number' }, h: { type: 'number' }, n: { type: 'number' } } },
          },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const dir = String(a.dir || '').trim() || host.defaultDir()
        if (!dir) return { ok: false, error: '没有世界目录（传 dir）' }
        const tol = Number.isFinite(Number(a.tol)) ? Number(a.tol) : 5
        const fs = await import('node:fs')
        const { join } = await import('node:path')

        let world
        try {
          world = await host.worldFor(dir, { world: await import(host.moduleUrl('world.mjs')) })
        } catch (error) {
          return { ok: false, error: '打不开世界：' + 错文(error) }
        }
        const 全 = (typeof world.all === 'function' ? (world.all() || []) : (world.list() || []))
          .filter((e) => e && !e.removed)
        let 世界版本 = null
        try { 世界版本 = typeof world.worldVersion === 'function' ? world.worldVersion() : null } catch (error) { 世界版本 = null }

        const 合格 = []
        const 跳过 = []
        const 面 = { 世界标签: 0, 记录文件: 0, 调用方传入: 0 }
        const 收 = (raw, 来源, 面名) => {
          const p = Number(raw && (raw.p !== undefined ? raw.p : raw['把握']))
          const h = Number(raw && (raw.h !== undefined ? raw.h : raw['命中']))
          const n = Number(raw && (raw.n !== undefined ? raw.n : raw['总数']))
          if (!Number.isFinite(p) || !Number.isFinite(h) || !Number.isFinite(n) || p < 0 || p > 100 || n <= 0 || h < 0 || h > n) {
            if (跳过.length < 10) 跳过.push({ 来源: 截(来源, 60), 值: [raw && raw.p, raw && raw.h, raw && raw.n] })
            return
          }
          合格.push({ p, h, n, 来源 })
          面[面名] = (面[面名] || 0) + 1
        }

        // ---------- 现扫世界实体标签
        let 验数 = 0
        let 验样 = null
        let 账实体 = null
        let 账标签 = null
        for (const e of 全) {
          const id = String(e.id)
          const tags = Array.isArray(e.tags) ? e.tags.map(String) : []
          if (!账实体 && /校准账/.test(id)) {
            const t = tags.find((x) => /把握校准账|自报把握/.test(x))
            if (t) { 账实体 = id; 账标签 = t }
          }
          let 有合体 = false
          for (const t of tags) {
            if (验式.test(t)) {
              验数 += 1
              if (!验样) 验样 = { id, 标签: 截(t, 40) }
            }
            for (const re of 合体式) {
              const m = re.exec(t)
              if (m) { 收({ p: m[1], h: m[2], n: m[3] }, '实体 ' + id + ' 标签「' + 截(t, 48) + '」', '世界标签'); 有合体 = true; break }
            }
          }
          if (!有合体) {
            const mp = tags.map((t) => 把握式.exec(t)).find(Boolean)
            const mh = tags.map((t) => 命中式.exec(t)).find(Boolean)
            if (mp && mh) 收({ p: mp[1], h: mh[1], n: mh[2] }, '实体 ' + id + ' 标签「' + 截(mp[0], 20) + ' + ' + 截(mh[0], 20) + '」', '世界标签')
          }
        }

        // ---------- 世界目录里的校准记录文件（若有）
        const 文件面 = []
        for (const f of ['_校准记录.json', '_把握记录.json']) {
          const p = join(dir, f)
          if (!fs.existsSync(p)) { 文件面.push({ 文件: f, 状态: '不存在' }); continue }
          try {
            const j = JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''))
            const arr = Array.isArray(j) ? j : (j && Array.isArray(j.记录) ? j.记录 : (j && Array.isArray(j.条目) ? j.条目 : (j && Array.isArray(j.样本) ? j.样本 : [])))
            文件面.push({ 文件: f, 状态: '记录 ' + arr.length + ' 条' })
            arr.forEach((x, i) => 收(x, f + ' 第' + (i + 1) + ' 条', '记录文件'))
          } catch (error) {
            文件面.push({ 文件: f, 状态: '读不了：' + 错文(error) })
          }
        }

        // ---------- 调用方显式传入（只试算，不算世界历史）
        if (Array.isArray(a['记录'])) {
          a['记录'].forEach((x, i) => 收(x, '调用方传入#' + (i + 1), '调用方传入'))
        }

        // ---------- 预备口径：读世界 progs/认知_把握校准账.wu 的头行行号（动态定位，不写死）
        const 程序 = {}
        try {
          const pf = join(dir, 'progs', '认知_把握校准账.wu')
          if (fs.existsSync(pf)) {
            const lines = fs.readFileSync(pf, 'utf8').split(/\r?\n/)
            const 行 = {}
            for (const [k, re] of [['口径', /^#\s*口径\s*[:：]/], ['入', /^#\s*in\s*[:：]/], ['出', /^#\s*out\s*[:：]/], ['check', /^#\s*check\s*[:：]/]]) {
              const i = lines.findIndex((l) => re.test(l))
              if (i >= 0) 行[k] = i + 1
            }
            程序.文件 = 'progs/认知_把握校准账.wu'
            程序.行 = 行
            const 入行 = lines.find((l) => /^#\s*in\s*[:：]/.test(l))
            const 出行 = lines.find((l) => /^#\s*out\s*[:：]/.test(l))
            if (入行) 程序.入 = 截(入行.replace(/^#\s*in\s*[:：]\s*/, ''), 110)
            if (出行) 程序.出 = 截(出行.replace(/^#\s*out\s*[:：]\s*/, ''), 110)
          }
        } catch (error) { /* 程序文件读不到不影响算账 */ }

        const 证据 = {
          账: 账实体 ? { 实体: 账实体, 标签: 截(账标签, 110) } : '未找到校准账实体（id 含「校准账」且标签含「把握校准账/自报把握」）',
          世界扫描: {
            实体: 全.length,
            成对样本: 面.世界标签,
            验标签: 验数,
            验标签说明: '验:n/mask/k/d 只记验证次数/方法位/争议数，不含自报把握 p → 不能当校准样本',
            ...(验样 ? { 验样本: 验样.id + ' ' + 验样.标签 } : {}),
          },
          数据文件: 文件面,
          ...(跳过.length ? { 跳过样例: 跳过.slice(0, 3) } : {}),
        }

        // ---------- 无任何合格记录：如实回 缺[未]，不编数
        if (!合格.length) {
          return {
            ok: true, dir, 世界版本, 实体: 全.length,
            结论: '缺[未]：世界无自报把握×实际命中历史数据（成对样本 0 条）',
            可对比: false,
            样本数: 0, 记录数: 0,
            自报把握率: null, 实际命中率: null, 偏差百分点: null, Brier: null,
            来源面: 面,
            证据,
            ...(程序.文件 ? { 预备口径: 程序 } : {}),
            口径: '只读。世界实体标签与 _校准记录.json/_把握记录.json 均无成对 (p,h,n) 记录时只回 缺[未]（与 账·校准账·2026-12-17 自记一致），不拿验标签或程序用例充历史样本。',
          }
        }

        // ---------- 有记录：按 认知_把握校准账.wu 口径汇总
        const N = 合格.reduce((s, r) => s + r.n, 0)
        const H = 合格.reduce((s, r) => s + r.h, 0)
        const meanP = 合格.reduce((s, r) => s + r.n * r.p, 0) / N
        const rate = H * 100 / N
        const dev = rate - meanP
        const brier = 合格.reduce((s, r) => {
          const x = r.h / r.n
          return s + r.n * ((x - r.p / 100) ** 2 + x * (1 - x))
        }, 0) / N
        const 档表 = new Map()
        for (const r of 合格) {
          const k = String(r.p)
          if (!档表.has(k)) 档表.set(k, { p: r.p, 记录数: 0, 样本数: 0, 命中: 0, brier和: 0 })
          const b = 档表.get(k)
          const x = r.h / r.n
          const br = (x - r.p / 100) ** 2 + x * (1 - x)
          b.记录数 += 1; b.样本数 += r.n; b.命中 += r.h; b.brier和 += r.n * br
        }
        const 分档 = [...档表.values()].sort((x, y) => x.p - y.p).map((b) => {
          const a = b.命中 * 100 / b.样本数
          return { 自报把握: b.p, 记录数: b.记录数, 样本数: b.样本数, 命中: b.命中, 实际命中率: r1(a), 偏差百分点: r1(a - b.p), Brier: r4(b.brier和 / b.样本数) }
        })
        const 方向 = dev < -tol ? '过度自信（实际低于自报）' : dev > tol ? '偏保守（实际高于自报）' : '在阈内'
        return {
          ok: true, dir, 世界版本, 实体: 全.length,
          结论: '可对比：自报把握率 ' + r1(meanP) + '% vs 实际命中率 ' + r1(rate) + '%（偏差 ' + r1(dev) + ' 百分点，' + 方向 + '）',
          可对比: true,
          样本数: N, 记录数: 合格.length,
          自报把握率: r1(meanP), 实际命中率: r1(rate), 偏差百分点: r1(dev), Brier: r4(brier),
          越阈: Math.abs(dev) > tol, 阈值: tol, 方向,
          分档,
          来源: [...new Set(合格.map((r) => r.来源))].slice(0, 20),
          来源面: 面,
          证据,
          ...(程序.文件 ? { 预备口径: 程序 } : {}),
          口径: '只读。自报把握率=Σn·p/Σn；实际命中率=Σh/Σn；偏差=实际−自报（百分点，负=过度自信）；Brier=Σn·[(a−p/100)²+a(1−a)]/Σn（与 progs/认知_把握校准账.wu 同式）；分档按自报把握 p 分组。',
        }
      },
    }],
  }
}

export default createFeature
