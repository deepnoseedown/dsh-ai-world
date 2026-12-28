import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

export const needs = ['defaultDir', 'quotaFor']

export function createFeature(host) {
  const 文件路径 = () => {
    const d = String((host && typeof host.defaultDir === 'function' && host.defaultDir()) || '')
    return d ? resolve(d, '..', '_派活配额.json') : ''
  }
  const 说明 = '已用/剩余：读 index.js 守卫闭包 配额计数 Map（host.quotaFor，按 exec.agent.id，本进程实时、重载清零）；读不到时明示 缺[未]'
  return {
    name: 'peie',
    version: 2,
    tools: [{
      name: 'sf_quota',
      description: '看派活配额（只读）：报上限、已用、剩余与配额文件状态（host.quotaFor 暴露守卫计数 Map；拿不到 agent.id 时明示缺[未]）。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      execute(args, exec) {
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
        // 2026-12-20 E000794：host.quotaFor 暴露 index.js 守卫闭包的 配额计数 Map → 已用/剩余可读（按 exec.agent.id）。
        let q = null
        try { q = typeof host.quotaFor === 'function' ? host.quotaFor(exec) : null } catch (error) { q = { ok: false, error: String((error && error.message) || error) } }
        const 已用 = q && q.ok && q.已用 !== null && q.已用 !== undefined ? q.已用 : null
        const 剩余 = q && q.ok && q.剩余 !== null && q.剩余 !== undefined ? q.剩余 : null
        return {
          ok: true, 文件, 上限: Number.isFinite(上限) ? 上限 : null,
          已用: 已用 === null ? '缺[未]' : 已用, 剩余: 剩余 === null ? '缺[未]' : 剩余,
          可读: { 上限: Number.isFinite(上限), 已用: 已用 !== null, 剩余: 剩余 !== null },
          ...(q ? { 配额口径: q.口径 || q.error || null, 会话: q.id || null, ...(q.守卫探针 ? { 守卫探针: q.守卫探针 } : {}), ...(q.自计插件工具调用 !== undefined ? { 自计插件工具调用: q.自计插件工具调用 } : {}), ...(q.诊断 ? { 诊断: q.诊断 } : {}) } : {}),
          ...(已用 === null ? { 缺型: '未', 缺什么: 'host.quotaFor 没给到本会话计数（拿不到 exec.agent.id 或计数器不可用）；不是 0' } : {}),
          说明,
          口径_上限: '读 _派活配额.json 的「子代理工具上限」（工作区根＝世界目录上一级）；已用/剩余按 exec.agent.id 读守卫计数 Map',
        }
      },
    }],
  }
}
