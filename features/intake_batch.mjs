// 世界内插件（套娃）intake_batch —— 读侧批量口 wire_ask_batch
// 2026-12-26 lead·仓库：wire_ask_batch 原加在 index.js（插件底）里；按《什么时候该做世界内插件》
//   「只是看 → 套娃」，搬到 features/ 里，subfeature install 装卸，不占插件底。
// 它只是把 wire_ask 的 execute 循环 N 次（同一套检索），回 top3 id 矩阵。
export const needs = ['moduleUrl', 'defaultDir', 'worldFor', 'readAxisVocab', 'readAxisCoords', 'appendComplaint']

export function createFeature(host) {
  let 单问 = null
  async function 拿单问() {
    if (单问) return 单问
    const mod = await import(new URL('./insight.mjs', import.meta.url).href)
    const f = await mod.createFeature(host)
    单问 = (f.tools || []).find((t) => t.name === 'wire_ask') || null
    return 单问
  }

  return {
    name: 'intake_batch',
    version: 1,
    tools: [
      {
        name: 'wire_ask_batch',
        description: '批量 wire_ask：问:[...] 一次调用 → 每题 top3 的 id 矩阵。可给 新节:[id...] 判 top3 是否命中（回 中/总）。',
        parameters: {
          type: 'object',
          properties: {
            dir: { type: 'string', description: '世界存档目录，默认工作区' },
            问: { type: 'array', items: { type: 'string' }, description: '问句数组（一次≤200）' },
            limit: { type: 'number', description: '每题取 topN，默认 3' },
            新节: { type: 'array', items: { type: 'string' }, description: '可选：本批新节 id；给了就回 命中:true/false 与 中' },
            不深验: { type: 'boolean', description: 'true = 跳过每题深验（快）' },
          },
          required: ['问'],
        },
        output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
        async execute(args) {
          const a = args || {}
          let dir = String(a.dir || '').trim()
          if (!dir) dir = host.defaultDir()
          if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }
          const 问 = (Array.isArray(a.问) ? a.问 : []).map((x) => String(x || '').trim()).filter(Boolean).slice(0, 200)
          if (!问.length) return { ok: false, dir, error: '给 问:[…] 至少一条' }
          const ask = await 拿单问()
          if (!ask || typeof ask.execute !== 'function') return { ok: false, dir, error: 'wire_ask 不可用' }
          const 新 = new Set((Array.isArray(a.新节) ? a.新节 : []).map(String))
          const limit = Math.max(1, Math.min(5, Math.trunc(Number(a.limit) || 3)))
          const 行 = []; let 中 = 0
          for (const q of 问) {
            try {
              const r = await ask.execute({ dir, 问: q, limit, ...(a.不深验 === true ? { 不深验: true } : {}) })
              const top = (Array.isArray(r && r.答案) ? r.答案 : []).map((x) => String((x && x.id) || ''))
              const hit = 新.size ? top.some((id) => 新.has(id)) : null
              if (hit === true) 中++
              行.push({ 问: q, top, ...(新.size ? { 命中: hit } : {}) })
            } catch (error) { 行.push({ 问: q, top: [], error: String((error && error.message) || error).slice(0, 120) }) }
          }
          return { ok: true, dir, 总: 问.length, ...(新.size ? { 中 } : {}), 行 }
        },
      },
    ],
  }
}
