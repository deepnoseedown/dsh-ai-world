// 子功能：诊断日志（sf_医案）。只读 医案记录sssss.txt（每次跑吾语一行：路径|证型|压|locks|fix|时间）。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { WU_DEFAULT_ROOT } from '../wu-runtime.mjs'

export const needs = ['defaultDir']

const 默认案 = join(WU_DEFAULT_ROOT, '医案记录sssss.txt')

export function createFeature(host) {
  return {
    name: 'medcase',
    version: 1,
    tools: [{
      name: 'sf_medcase',
      description: '诊断日志（只读）：读 医案记录sssss.txt。每次跑吾语一行「路径|证型|峰值∇P|locks|fix|时间」。报最近 N 行 + 证型分布；可选 含:<路径片段> 只看某一批程序。',
      parameters: {
        type: 'object',
        properties: {
          文件: { type: 'string', description: '医案文件路径，默认 <吾语库根>/医案记录sssss.txt' },
          limit: { type: 'number', description: '最近几行，默认 15（上限 100）' },
          含: { type: 'string', description: '只看路径里含这个片段的行（例如 dsh-wuyu 只看插件跑的、ai独立王国 只看手写的）' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const 文件 = String(a['文件'] || 默认案)
        let 行 = []
        try { 行 = readFileSync(文件, 'utf8').split(/\r?\n/).filter(Boolean) } catch (error) {
          return { ok: false, error: '读不到医案文件：' + 文件 + '（' + ((error && error.message) || error) + '）' }
        }
        const 段 = String(a['含'] || '').trim()
        const 记录 = []
        for (const l of 行) {
          const p = l.split('|')
          if (p.length < 6) continue          // 表头/坏行跳过
          const 路径 = String(p[0] || '').trim()
          if (段 && !路径.includes(段)) continue
          let 证型 = '', 压 = '', locks = '', fix = '', 时 = '', fails = '', 重复 = ''
          if (/^fails=/.test(p[1] || '') && p.length >= 8) {
            // 现行 8 段：路径|fails=N|峰值∇P|locks|重复=N|fix|时间|证型 [失败详情]
            fails = String(p[1]).replace(/^fails=/, '').trim()
            压 = String(p[2] || '').trim()
            locks = String(p[3] || '').trim()
            重复 = String(p[4] || '').replace(/^重复=/, '').trim()
            fix = String(p[5] || '').replace(/^fix=/, '').trim()
            时 = String(p[6] || '').trim()
            证型 = String(p[7] || '').trim().split(/\s+/)[0] || ''
          } else {
            // 旧 6 段：路径|证型|峰值∇P|locks|fix|时间
            证型 = String(p[1] || '').trim()
            压 = String(p[2] || '').trim()
            locks = String(p[3] || '').trim()
            fix = String(p[4] || '').trim()
            时 = String(p[5] || '').trim()
          }
          记录.push({ 路径, 证型, 压, 压数: Number(压) || 0, ...(fails ? { fails: Number(fails) || 0 } : {}), ...(重复 ? { 重复: Number(重复) || 0 } : {}), locks, fix, 时 })
        }
        const 限 = Math.max(1, Math.min(100, Math.trunc(Number(a.limit)) || 15))
        const 证型计 = new Map()
        for (const r of 记录) 证型计.set(r.证型 || '(空)', (证型计.get(r.证型 || '(空)') || 0) + 1)
        const 最近 = 记录.slice(-限).reverse().map((r) => ({
          时: r.时, 证型: r.证型, 压: r.压, 压数: r.压数,
          程序: r.路径.length > 42 ? '…' + r.路径.slice(-42) : r.路径,
          ...(r.fix && r.fix !== '无' ? { fix: r.fix } : {}),
        }))
        return {
          ok: true, 文件, 总行: 行.length, 命中: 记录.length, limit: 限,
          证型分布: [...证型计.entries()].sort((x, y) => y[1] - x[1]).map(([k, v]) => k + ' ' + v).join(' · '),
          最近,
          口径: '一行＝一次运行。证型=诊断结论；压=峰值∇P；fix=推荐修复链。看趋势不看单条。',
        }
      },
    }],
  }
}
