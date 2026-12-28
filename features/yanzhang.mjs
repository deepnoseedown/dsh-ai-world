// 验证账候选（只读）· 2026-12-20 · 工位1_lead16
// 用途：把「被验最多 / 差一验 / 差用例」的候选一次算出来，替代手翻 episode 账本 + sf_verdict 批量。
// 只读：不写世界、不写盘。
import { readFileSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const needs = ['defaultDir', 'worldFor', 'moduleUrl']

export function createFeature(host) {
  return {
    name: 'yanzhang',
    version: 1,
    tools: [{
      name: 'sf_yanzhang',
      description: '验证账候选（只读）：按 sf_verify_world episode 账本把「被验最多」的答案排序，标 verdict/缺项/用例/验；另列「差一验」「差用例」可一步转证成的实体。不写世界、不写盘。',
      parameters: { type: 'object', properties: { limit: { type: 'number' }, 明细: { type: 'boolean' }, 全部: { type: 'boolean' } }, additionalProperties: false },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const dir = String(a.dir || '').trim() || host.defaultDir()
        const limit = Number.isFinite(Number(a.limit)) && Number(a.limit) > 0 ? Math.min(30, Math.floor(Number(a.limit))) : 10
        const world = host.worldFor(dir, { world: await import(host.moduleUrl('world.mjs')) })
        const 全 = (world.list() || []).filter((e) => e && !e.removed)
        const byId = new Map(全.map((e) => [String(e.id), e]))
        const ep = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'wire-verify-episodes.jsonl')
        const 计 = new Map()
        let epn = 0
        try {
          for (const line of readFileSync(ep, 'utf8').split(/\r?\n/)) {
            if (!line) continue
            try { const e = JSON.parse(line); const t = e && e.target; if (t) { 计.set(String(t), (计.get(String(t)) || 0) + 1); epn++ } } catch {}
          }
        } catch (error) { /* 账本读不到就按空 */ }
        const stamp = Date.now()
        const vf = await import(new URL('./verdict.mjs?t=' + stamp, import.meta.url))
        const vt = (vf.createFeature(host).tools || []).find((t) => t.name === 'sf_verdict')
        const 榜 = [...计.entries()].sort((x, y) => y[1] - x[1]).slice(0, limit)
        const rows = []
        for (const [id, n] of 榜) {
          if (!byId.has(id)) { rows.push({ 实体: id, 被验: n, verdict: '找不到(已不在世界)' }); continue }
          const r = await vt.execute({ 实体: id, dir })
          rows.push({
            实体: id, 被验: n, verdict: r.verdict,
            缺几项: Array.isArray(r.缺) ? r.缺.length : null,
            缺口: Array.isArray(r.缺) ? r.缺.slice(0, 2) : [],
            用例: r.用例 ? (String(r.用例.来源 || '').slice(0, 24) + ' ' + r.用例.条数 + '条') : null,
            验: r.验证 ? (r.验证.次数 + '/' + r.验证.mask) : null,
            ...(a.明细 ? { 缺: r.缺 } : {}),
          })
        }
        // 差一验 / 差用例 扫全量标签（与 verdict 同口径：剥 BOM、按 程序文件: 标签取程序名）
        const 差一验 = [], 差用例 = []
        for (const e of 全) {
          const tags = (e.tags || []).map(String)
          const ms = tags.map((t) => /^验\s*[:：]\s*(\d+)\s*\/\s*(\d+)\s*\/\s*(\d+)\s*\/\s*(\d+)/.exec(t)).filter(Boolean)
          const m = ms.length ? ms[ms.length - 1] : null
          const 验次数 = m ? Number(m[1]) || 0 : 0
          const id = String(e.id)
          const 桩 = id.replace(/^(app-|功能[·-])/, '').replace(/\.wu$/, '')
          const 候选 = [桩]
          for (const tg of tags) {
            const mm = /^程序文件\s*[:：]\s*(.+?)\s*$/.exec(tg)
            if (mm) { const b = mm[1].replace(/\\/g, '/').split('/').pop().replace(/\.wu$/, ''); if (b && !候选.includes(b)) 候选.push(b) }
          }
          let 用例 = null
          for (const 名 of 候选) {
            const f = join(dir, 'cases', 名 + '.cases')
            if (!existsSync(f)) continue
            try {
              const t = readFileSync(f, 'utf8').replace(/^\uFEFF/, '')
              const msrc = /^#?\s*来源\s*[:：]\s*(.+)$/mi.exec(t)
              const n = (t.match(/=>/g) || []).length
              用例 = { 来源: msrc ? String(msrc[1]).trim() : '(未标)', 条数: n }
            } catch (error) {}
            break
          }
          const 有外源用例 = !!(用例 && 用例.来源 && 用例.来源 !== '(未标)' && !/^机器生成/.test(用例.来源) && 用例.条数 > 0)
          const 被验 = 计.get(id) || 0
          if (有外源用例 && 验次数 === 0) 差一验.push({ id, 被验 })
          else if (验次数 > 0 && !用例) 差用例.push({ id, 被验, 验: 验次数 + '/' + (Number(m[2]) || 0) })
        }
        const 排 = (x, y) => (y.被验 - x.被验) || String(x.id).localeCompare(String(y.id))
        差一验.sort(排); 差用例.sort(排)
        return {
          ok: true, dir,
          episode总行: epn, 目标数: 计.size, 世界实体: 全.length,
          榜: rows,
          差一验: { 数: 差一验.length, ...(a.全部 ? { 全部: 差一验 } : { 样例: 差一验.slice(0, Math.min(10, limit)).map((x) => x.id + (x.被验 ? (' 被验' + x.被验) : '')) }) },
          差用例: { 数: 差用例.length, ...(a.全部 ? { 全部: 差用例 } : { 样例: 差用例.slice(0, Math.min(10, limit)).map((x) => x.id + ' 验' + x.验 + (x.被验 ? (' 被验' + x.被验) : '')) }) },
          口径: '榜=episode target 计次降序；差一验=有外部来源用例且验次数0（跑 sf_prove 后可 wire_attest→证成）；差用例=有验无外部用例。只读。',
        }
      },
    }],
  }
}
