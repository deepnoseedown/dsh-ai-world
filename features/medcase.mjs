// 子功能：诊断日志（sf_医案）。只读 医案记录sssss.txt（每次跑吾语一行：路径|证型|压|locks|fix|时间）。
import { readFileSync } from 'node:fs'

export const needs = ['defaultDir']

const 默认案 = 'D:/bianyiqi/医案记录sssss.txt'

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
          文件: { type: 'string', description: '医案文件路径，默认 D:/bianyiqi/医案记录sssss.txt' },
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
          if (p.length < 5) continue          // 表头/坏行跳过
          const 路径 = String(p[0] || '').trim()
          if (段 && !路径.includes(段)) continue
          记录.push({ 路径, 证型: String(p[1] || '').trim(), 压: String(p[2] || '').trim(), locks: String(p[3] || '').trim(), fix: String(p[4] || '').trim(), 时: String(p[5] || '').trim() })
        }
        const 限 = Math.max(1, Math.min(100, Math.trunc(Number(a.limit)) || 15))
        const 证型计 = new Map()
        for (const r of 记录) 证型计.set(r.证型 || '(空)', (证型计.get(r.证型 || '(空)') || 0) + 1)
        const 最近 = 记录.slice(-限).reverse().map((r) => ({
          时: r.时, 证型: r.证型, 压: r.压,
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
