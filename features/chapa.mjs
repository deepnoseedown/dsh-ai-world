import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

export const needs = ['defaultDir']

export function createFeature(host) {
  const 查账本 = () => {
    try {
      const d = String((host && typeof host.defaultDir === 'function' && host.defaultDir()) || '')
      return d ? resolve(d, '..', '_派活账.jsonl') : ''
    } catch (error) {
      return ''
    }
  }

  return {
    name: 'chapa',
    version: 2,
    tools: [{
      name: 'sf_chapa',
      description: '查派活账本（只读）：按关键词过滤 任务／判据／id，按 id 聚合派/成/败；查不到回「没干过这件事」。',
      parameters: {
        type: 'object',
        properties: {
          关键词: { type: 'string', description: '匹配 任务／判据／id 任一；不给则全量' },
          limit: { type: 'number', description: '最多回几条活，默认 20' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      execute(args) {
        const a = args || {}
        const 词 = String(a.关键词 || '').trim()
        const limit = Math.max(1, Math.min(500, Math.trunc(Number(a.limit) || 20)))
        const 账本 = 查账本()

        let 原文 = ''
        try { 原文 = readFileSync(账本, 'utf8').replace(/^\uFEFF/, '') } catch (error) {
          return { ok: false, 账本, error: '账本读不到：' + ((error && error.message) || error) }
        }

        const 活 = new Map()
        const 条目 = []
        const 坏行 = []
        for (const [i, 行] of 原文.split(/\r?\n/).entries()) {
          if (!行.trim()) continue
          let o
          try { o = JSON.parse(行) } catch (error) { 坏行.push(i + 1); continue }
          if (!o || !o.id) { 坏行.push(i + 1); continue }
          const id = String(o.id)
          const 事件 = String(o.事件 || '')
          const 时间 = String(o.at || '')
          const 任务 = o.任务 ? String(o.任务) : ''
          const 判据 = o.判据 ? String(o.判据) : ''
          条目.push({ id, 事件, 任务, 判据, 时间 })
          const g = 活.get(id) || { id, 派: 0, 成: 0, 败: 0, 步数: 0, 事实: 0, 任务: '', 判据: '', 首次: 时间, 末次: 时间 }
          if (事件 === '派') { g.派 += 1; g.任务 = g.任务 || 任务; g.判据 = g.判据 || 判据 }
          else if (事件 === '成') g.成 += 1
          else if (事件 === '败') g.败 += 1
          if (Number.isFinite(Number(o.步数))) g.步数 += Number(o.步数)
          if (Array.isArray(o.事实)) g.事实 += o.事实.length
          else if (typeof o.事实 === 'string' && o.事实.trim()) g.事实 += 1
          if (时间) { g.首次 = g.首次 || 时间; g.末次 = 时间 }
          活.set(id, g)
        }
        if (!条目.length) return { ok: false, 账本, error: '账本一行都解析不出', 坏行 }

        const 命中 = [...活.values()].filter((g) => !词 || [g.id, g.任务, g.判据].some((x) => x.includes(词)))
        if (!命中.length) return { ok: true, 账本, 总记录: 条目.length, 关键词: 词, 命中: 0, 消息: '没干过这件事', 坏行 }

        const 取 = 命中.slice(0, limit)
        const 留 = new Set(取.map((g) => g.id))
        return {
          ok: true,
          账本,
          总记录: 条目.length,
          关键词: 词,
          命中id数: 命中.length,
          聚合: 取.map((g) => ({
            ...g,
            成率: g.派 ? Math.round((g.成 / g.派) * 100) / 100 : null,
            事实率: g.步数 > 0 ? Math.round((g.事实 / g.步数) * 1000) / 1000 : null,
            空转: g.成 > 0 && g.事实 === 0 && g.步数 > 0,
          })),
          条目: 条目.filter((r) => 留.has(r.id)),
          坏行,
        }
      },
    }],
  }
}
