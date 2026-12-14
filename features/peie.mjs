import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

export const needs = ['defaultDir']

export function createFeature(host) {
  const 文件路径 = () => {
    const d = String((host && typeof host.defaultDir === 'function' && host.defaultDir()) || '')
    return d ? resolve(d, '..', '_派活配额.json') : ''
  }
  const 说明 = '已用/剩余不可得：计数器在插件内存，子功能读不到实时已用次数，本工具只报上限与文件状态'
  return {
    name: 'peie',
    version: 1,
    tools: [{
      name: 'sf_quota',
      description: '看派活配额（只读）：报上限与配额文件状态；已用/剩余不可得——计数器在插件内存，子功能读不到。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      execute() {
        const 文件 = 文件路径()
        if (!文件) return { ok: false, 文件: '', 上限: null, 已用: null, 剩余: null, 说明, error: 'host.defaultDir() 给不出世界目录' }
        let 原文 = ''
        try { 原文 = readFileSync(文件, 'utf8').replace(/^\uFEFF/, '') } catch (error) {
          return { ok: false, 文件, 上限: null, 已用: null, 剩余: null, 说明, error: '配额文件读不到：' + ((error && error.message) || error) }
        }
        let 对象 = null
        try { 对象 = JSON.parse(原文) } catch (error) {
          return { ok: false, 文件, 上限: null, 已用: null, 剩余: null, 说明, error: '配额不是合法 JSON：' + ((error && error.message) || error) }
        }
        const 上限 = Number(对象 && 对象.子代理工具上限)
        return { ok: true, 文件, 上限: Number.isFinite(上限) ? 上限 : null, 已用: null, 剩余: null, 说明, 口径_上限: '读 _派活配额.json 的「子代理工具上限」（工作区根＝世界目录上一级）' }
      },
    }],
  }
}
