// 信道 —— 一条标签一封信。发 / 收 / 标读 / 删。
//
// 标签形如  帖·R<号>·自<X>·致<Y>·<秒>·读<读秒|0>·<正文>
// 号 = 短号(自·致·秒·正文)，内容纯函数；同秒同文撞号时带 @n 后缀顺延。
//
// 【2026-12-16 工位7 精简】原 315 行 → 本轮重写。改的只有三件，全是「同一份逻辑写了两遍」：
//   1 解析：`自`/`致` 里可以含中点（子榜·工位7），旧正则 `[^·]+?` 会在第一个 · 处截断，
//      导致整条解析失败、信被当成不存在（现场：总帖 0 而实体上明明有 12 封）。
//      解析正则的唯一正本在 features/box.mjs 的 解帖()；letter/letteraudit 共同 import 同一份。
//   2 读秒：不许「读秒 ≤ 发信秒」。那种信永远不是未读，收件人从来看不见（现场 4 封）。
//   3 实体定位：发信时「致 → 实体 id」只走一个函数 找宿主()，不再发信用一套、查信用另一套。
//
// 【2026-12-16 用户裁定：只留一种格式，存量一律删到零】
//   v1 旧格式（帖·致X·自Y·秒·正文）与 读·R… 老式已读标记 —— **已从代码里删干净**，
//   世界里那 2 封 v1（R570145 / R561241）也已删掉。现在只有 v2 一种：
//     帖·R<号>·自X·致Y·<秒>·读<读秒|0>·<正文>
//   下面两条仍是真坑，保留：
//   · 撞号顺延 @n —— 同一秒连发同一句话，第二次 wire_tag 会被幂等吞掉，两封变一封。
//   · 同号去重、以已读为准 —— 标读时两次并发会留下「一读一未读」两份。
//
// 契约：只读世界 + 返回 待写，不自己写盘。调用方照 待写 调 wire_tag。

export const needs = ['moduleUrl', 'defaultDir', 'worldFor']

// 短号：全仓唯一实现在 features/box.mjs（与 paihua/roster 同一个），这里只做薄封装。
// box.mjs 被 index.js 静态 import；这里带查询串重取新导出（同一文件、纯函数、无状态），改箱后无需重载插件
const { 短号: 公共短号, 解帖, 建名表, 找宿主 } = await import('./box.mjs?t=' + Date.now())
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
const 算短号 = (t) => 公共短号(t, 'R')

// ── 号 ─────────────────────────────────────────────────────────
// 不含读段：标读只该改读秒，不该换号。
export function 算帖号({ 自, 致, 秒, 正文, 序号 = 0 }) {
  const 尾 = 序号 > 0 ? '@' + 序号 : ''
  return 算短号('帖·自' + 自 + '·致' + 致 + '·' + 秒 + 尾 + '·' + 正文)
}

// ── 解析：唯一正本在 features/box.mjs 的 解帖()（v2 唯一格式；v1 分支按指示暂留 box）──
//   本模块不再自抄正则；letteraudit 也必须 import 同一份，禁止各写一个。
export { 解帖 }

export function 造帖({ 自, 致, 秒, 正文, 序号 = 0 }) {
  const 号 = 算帖号({ 自, 致, 秒, 正文, 序号 })
  return { 号, 标签: '帖·' + 号 + '·自' + 自 + '·致' + 致 + '·' + 秒 + '·读0·' + 正文 }
}

// 发信路径最后一道：无论造帖怎么改，读段一律强制为 读0（E195264：发信人发时自标已读 → 收件人永不见未读）
export function 强制未读(标签) {
  return String(标签 || '').replace(/^(帖·R\d{6}·自[^·]+·致[^·]+·\d+)·读\d+·/, '$1·读0·')
}

// 把读段改成 读<秒>，其它一个字节不动
export function 标读(标签, 读秒) {
  const p = 解帖(标签)
  if (!p || p.v !== 2) return null
  return '帖·' + p.号 + '·自' + p.自 + '·致' + p.致 + '·' + p.秒 + '·读' + 读秒 + '·' + p.正文
}

// 删了可查：只在 _工作史（面板不显示）
export function 记删(dir, rec) {
  try {
    appendFileSync(join(dir, '_工作史.jsonl'), JSON.stringify({ at: new Date().toISOString(), 动作: '删信', ...rec }) + '\n', 'utf8')
    return true
  } catch (error) { return false }
}

// ── 扫一遍世界，收全部信 ──────────────────────────────────────
function 扫信(world) {
  const 信 = []
  const 名单 = (world.list() || []).filter((e) => e && !e.removed)
  const 名toId = 建名表(名单)
  for (const e of 名单) {
    const id = String(e.id)
    for (const t of (e.tags || []).map(String)) {
      const p = 解帖(t)
      if (!p || p.v !== 2) continue
      // 同号去重，以已读为准（不能靠多留一份未读把状态翻回去）
      const 已有 = 信.find((y) => y.号 === p.号)
      if (已有) {
        已有.重复份 = (已有.重复份 || 1) + 1
        if (p.读秒 && !已有.读秒) { 已有.读秒 = p.读秒; 已有.标签 = t; 已有.实体 = id }
        continue
      }
      信.push({ ...p, 标签: t, 实体: id })
    }
  }
  return { 信, 名toId }
}

// 找宿主/建名表：唯一正本在 features/box.mjs（与 letteraudit 共用）

export function createFeature(host) {
  return {
      name: 'letter',
      version: 3,
      tools: [{
        name: 'sf_letter',
        description: '信道（只读 + 返回待写）：一条标签一封信 帖·R<号>·自X·致Y·秒·读<读秒|0>·正文。'
          + '发信用 发+工位+致；收信用 致；标读只有收件人能写，且读秒必须晚于发信秒；删了记 _工作史。'
          + '默认只看最近 24 小时，历史传 小时:0。',
        parameters: {
          type: 'object',
          properties: {
            dir: { type: 'string', description: '世界存档目录，默认工作区' },
            工位: { type: 'string', description: '工位短名（工位7 / 解释器0）。发信=发信人；读/删=收件人视角' },
            致: { type: 'string', description: '收件人。发信必填；查询时只回发给它的' },
            自: { type: 'string', description: '只看这个工位发的' },
            发: { type: 'string', description: '发信正文。配 工位+致；返回 待写，照它 wire_tag 即发出' },
            秒: { type: 'number', description: '指定发信秒（测试用，不传=现在）' },
            读: { type: 'string', description: 'R<六位> / 逗号分隔 / 全部' },
            删: { type: 'string', description: 'R<六位> / 逗号分隔 / 全部' },
            读信: { type: 'boolean', description: 'true = 把列出的未读一次性生成标读待写' },
            limit: { type: 'number', description: '最多几条，默认 10（上限 50）' },
            全文: { type: 'boolean', description: 'true = 不截断正文' },
            小时: { type: 'number', description: '只看最近 N 小时，默认 24；0 = 不限' },
          },
          additionalProperties: false,
        },
        output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
        async execute(args) {
          const a = args || {}
          const dir = String(a.dir || '').trim() || host.defaultDir()
          if (!dir) return { ok: false, error: '没有世界目录（传 dir）' }
          const world = await host.worldFor(dir, { world: await import(host.moduleUrl('world.mjs')) })
          const 工位 = String(a['工位'] || '').trim()
          const 致 = String(a['致'] || '').trim()
          const 自 = String(a['自'] || '').trim()
          const 限 = Math.max(1, Math.min(50, Math.trunc(Number(a.limit)) || 10))

          const { 信, 名toId } = 扫信(world)

          const 待写 = []
          const 推 = (id, 加, 删) => {
            let it = 待写.find((x) => x.id === id)
            if (!it) { it = { id, 加: [], 删: [] }; 待写.push(it) }
            for (const t of 加 || []) if (!it.加.includes(t)) it.加.push(t)
            for (const t of 删 || []) if (!it.删.includes(t)) it.删.push(t)
          }

          // 读/删共用：同号查找 → 空/歧义拒 → 可选校验 → 成/拒明细（推待写由调用方按各自语义做）
          const 逐号 = (要, 校验) => {
            const 成 = [], 拒 = []
            for (const k of 要) {
              const 同号 = 信.filter((y) => y.号 === k)
              if (!同号.length) { 拒.push({ 号: k, 因: '没有这封信', 空: true }); continue }
              if (同号.length > 1) { 拒.push({ 号: k, 因: '歧义：同号 ' + 同号.length + ' 封（号被手写过），不猜', 条数: 同号.length }); continue }
              const x = 同号[0]
              const 错因 = 校验 ? 校验(k, x) : null
              if (错因) { 拒.push({ 号: k, 因: 错因 }); continue }
              成.push({ 号: k, x })
            }
            return { 成, 拒 }
          }

          // ---- 发信
          if (String(a['发'] || '').trim()) {
            if (!工位 || !致) return { ok: false, error: '发信要同时给 工位（自）与 致（收件人）' }
            const 正文 = String(a['发']).trim()
            const 秒 = Number(a['秒']) > 0 ? Math.floor(Number(a['秒'])) : Math.floor(Date.now() / 1000)
            const 宿 = 找宿主(致, 名toId)
            if (宿.错) return { ok: false, error: 宿.错, ...(宿.候选 ? { 候选: 宿.候选 } : {}), ...(宿.提示 ? { 提示: 宿.提示 } : {}) }
            // 撞号顺延：同秒同正文第二次 wire_tag 会被幂等吞掉
            const 已有号 = new Set(信.map((x) => x.号))
            let 序号 = 0
            let 造 = 造帖({ 自: 工位, 致, 秒, 正文, 序号 })
            while (已有号.has(造.号) && 序号 < 99) { 序号 += 1; 造 = 造帖({ 自: 工位, 致, 秒, 正文, 序号 }) }
            if (已有号.has(造.号)) return { ok: false, error: '同秒同正文已经发了 100 封，号用尽（不该发生）' }
            const 签 = 强制未读(造.标签)
            推(宿.id, [签], [])
            return { ok: true, 号: 造.号, 自: 工位, 致, 秒, ...(序号 > 0 ? { 序号 } : {}), 待写, 说明: '照 待写 调 wire_tag 即发出' }
          }

          // ---- 标已读（只有收件人）
          const 读参 = String(a['读'] || '').trim()
          if (读参) {
            const 候选 = 信.filter((x) => !x.读秒 && (!工位 || x.致 === 工位))
            const 要 = 读参 === '全部' ? [...new Set(候选.map((x) => x.号))] : 读参.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean)
            const 秒 = Math.floor(Date.now() / 1000)
            const { 成: 好, 拒: 坏 } = 逐号(要, (k, x) => {
              if (工位 && x.致 !== 工位) return '收件人不是 ' + 工位 + '（只有收件人能写读秒）'
              if (x.读秒) return '已经读过了'
              // 读秒必须晚于发信秒，否则这封永远不是未读，收件人从来看不见
              if (秒 <= (x.秒 || 0)) return '读秒(' + 秒 + ')不晚于发信秒(' + x.秒 + ')，拒绝'
              return null
            })
            for (const m of 好) 推(m.x.实体, [标读(m.x.标签, 秒)], [m.x.标签])
            return { ok: true, 读: 好.map((m) => m.号), 拒: 坏.map(({ 号, 因 }) => ({ 号, 因 })), 待写, 说明: 'v2 原地改读段（不换号）' }
          }

          // ---- 删除（与读共用 逐号 helper）
          const 删参 = String(a['删'] || '').trim()
          if (删参) {
            const 候选 = 信.filter((x) => !工位 || x.致 === 工位 || x.自 === 工位)
            const 要 = 删参 === '全部' ? [...new Set(候选.map((x) => x.号))] : 删参.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean)
            const { 成: 好, 拒: 坏 } = 逐号(要)
            for (const m of 好) 推(m.x.实体, [], [m.x.标签])
            const 成 = 好.map((m) => ({ 号: m.号, 自: m.x.自, 致: m.x.致 }))
            for (const c of 成) 记删(dir, { 号: c.号, 自: c.自, 致: c.致, 谁删: 工位 || '' })
            const 没 = 坏.filter((r) => r.空).map((r) => r.号)
            const 歧义 = 坏.filter((r) => !r.空).map((r) => ({ 号: r.号, 条数: r.条数 }))
            return { ok: true, 已删: 成.length, 明细: 成, ...(没.length ? { 没找到: 没 } : {}), ...(歧义.length ? { 歧义 } : {}), 待写 }
          }

          // ---- 列表（默认）
          let 选 = 信
          if (致) 选 = 选.filter((x) => x.致 === 致)
          if (自) 选 = 选.filter((x) => x.自 === 自)
          const 窗 = a['小时'] === undefined ? 24 : Math.max(0, Number(a['小时']) || 0)
          const 截止 = 窗 > 0 ? Math.floor(Date.now() / 1000) - 窗 * 3600 : 0
          const 窗内 = (窗 > 0 ? 选.filter((x) => x.秒 >= 截止) : 选).slice().sort((x, y) => y.秒 - x.秒)
          const 未读 = 窗内.filter((x) => !x.读秒)
          const 要标 = a['读信'] === true
          const 将标 = 要标 ? 未读.slice(0, 限) : []
          if (要标) {
            const 秒 = Math.floor(Date.now() / 1000)
            for (const x of 将标) {
              if (秒 <= (x.秒 || 0)) continue
              推(x.实体, [标读(x.标签, 秒)], [x.标签])
            }
          }
          return {
            ok: true, dir, 格式: 'v2',
            总帖: 选.length, 全世界: 信.length,
            窗: 窗 > 0 ? 窗 + '小时' : '不限',
            窗内: 窗内.length, 窗外: 窗 > 0 ? 选.length - 窗内.length : 0,
            未读: 未读.length,
            ...(要标 ? { 读信: '已为列出的 ' + 将标.length + ' 封生成标读待写', 待写 } : {}),
            最新: 窗内.slice(0, 限).map((x) => ({
              号: x.号, 自: x.自, 致: x.致,
              时: new Date(x.秒 * 1000).toISOString(),
              已读: !!x.读秒 || 将标.some((y) => y.号 === x.号),
              正文: (a['全文'] === true || x.正文.length <= 400) ? x.正文 : x.正文.slice(0, 400) + '…（要全文传 全文:true）',
            })),
            口径: '总帖=按 致/自 过滤后；全世界=不过滤。读秒必须晚于发信秒。',
          }
        },
      }],
  }
}

export default createFeature
