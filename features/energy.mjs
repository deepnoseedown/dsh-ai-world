// 认知能量计（世界内插件 · 试作）· 2026-12-20 · 工位7_lead15
// 灵感：E:\涟漪文明所有原始知识资产\待研究和新发现\重要待办：让AI能感知到自身认知能量的衰败。.txt
// 口径：读当前会话的 contextPressure（上下文压力），不是“心智疲劳”的证明；阈值 60/80/95 是试作。
// 只读，不写世界；不改解释器。脚本版留在 out\7lead15\认知能量计.mjs 作为来源备份。
import { readFileSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const needs = ['defaultDir']

export function createFeature(host) {
  return {
    name: 'energy',
    version: 1,
    tools: [{
      name: 'sf_energy',
      description: '认知能量计（试作，只读）：读当前 DSH 会话的 contextPressure，报 状态/压力比/余量/轮/步。子代理刚起未落盘时回退到父会话并标出来源。只量上下文压力，不是心智疲劳；不写世界。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      execute(args, exec) {
        const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
        const sid = String(process.env.DSH_SESSION_ID || (exec && exec.agent && exec.agent.id) || '')
        if (!sid) return { ok: false, error: '缺 DSH_SESSION_ID，读不到当前会话的 contextPressure', 缺: '未' }
        const dir = join(dshHome, 'storages', 'session_projcache', 'sessions')
        const file = join(dir, sid + '.json')
        let record = null
        try {
          record = JSON.parse(readFileSync(file, 'utf8')).record
        } catch (error) {
          return { ok: false, error: '读不到会话缓存：' + ((error && error.message) || error), 文件: file, 缺: '未' }
        }
        let rows = (record && record.rows) || {}
        let cp = rows.contextPressure && rows.contextPressure.val
        let windowN = Number(cp && cp.contextWindow)
        let pressure = Number(cp && cp.pressureTokens)
        let 来源 = '本会话'
        let 压力来源会话 = sid
        let 回退 = null

        if (!Number.isFinite(windowN) || windowN <= 0 || !Number.isFinite(pressure)) {
          // 子代理刚起时 contextPressure 可能还没落盘；先用 tokenMeasurement 粗估（>0 才算）。
          const usage = rows.tokenMeasurement && rows.tokenMeasurement.val && rows.tokenMeasurement.val.anchor && rows.tokenMeasurement.val.anchor.usage
          const total = Number(usage && usage.totalTokens)
          if (Number.isFinite(total) && total > 0) {
            pressure = total
            windowN = 1000000
            来源 = '本会话·粗估'
            回退 = 'contextPressure 未写：用 tokenMeasurement.anchor.usage.totalTokens / 默认窗口1000000 估；只作粗略'
          } else {
            // 仍读不到：扫主会话的 subagentCatalog，找到引用该子代理的父会话，取父压力并标来源。
            let 父 = null
            try {
              for (const f of readdirSync(dir)) {
                if (!f.startsWith('session-')) continue
                try {
                  const j2 = JSON.parse(readFileSync(join(dir, f), 'utf8'))
                  const cats = j2 && j2.record && j2.record.rows && j2.record.rows.subagentCatalog && j2.record.rows.subagentCatalog.val
                  if (!cats || !JSON.stringify(cats).includes(sid)) continue
                  const rows2 = j2.record.rows
                  const cp2 = rows2.contextPressure && rows2.contextPressure.val
                  if (cp2 && Number(cp2.contextWindow) > 0 && Number.isFinite(Number(cp2.pressureTokens))) {
                    父 = { rows: rows2, cp: cp2, file: f }
                    break
                  }
                } catch (e2) { /* 跳过坏文件 */ }
              }
            } catch (e3) { /* 扫不了就按缺[未] */ }
            if (父) {
              rows = 父.rows
              cp = 父.cp
              windowN = Number(cp.contextWindow)
              pressure = Number(cp.pressureTokens)
              来源 = '父会话'
              压力来源会话 = 父.file.replace(/\.json$/, '')
              回退 = '子会话自身 contextPressure 尚未落盘：回退到父会话；子会话起步后可用自己的'
            } else {
              return { ok: false, error: '会话里没有 contextPressure / contextWindow，也没有 tokenMeasurement.anchor.usage → 未能读到压力（缺[未]）', 文件: file, 缺: '未' }
            }
          }
        }

        const ratio = pressure / windowN
        const 状态 = ratio >= 0.95 ? '临界' : ratio >= 0.80 ? '衰败预警' : ratio >= 0.60 ? '注意' : '平'
        const breakdown = rows.contextBreakdown && rows.contextBreakdown.val && rows.contextBreakdown.val.breakdown
        const stats = rows.sessionStats && rows.sessionStats.val
        // 2026-12-20 工位7 E391145：systemTokens 是 contextBreakdown.systems 的【总和】（旧 system 段还留在上下文里）。
        //   用一次的钱 = 最新那一段。补两个字段分开量（旧 systemTokens 原样保留，不改口径）。
        const sysSegs = rows.contextBreakdown && rows.contextBreakdown.val && rows.contextBreakdown.val.systems
        const 本回合systemTokens = Array.isArray(sysSegs) && sysSegs.length ? sysSegs[sysSegs.length - 1].tokens : null
        return {
          ok: true,
          工具: 'sf_energy',
          会话: sid,
          来源,
          压力来源会话,
          状态,
          上下文压力: pressure,
          上下文窗口: windowN,
          压力比: Number((ratio * 100).toFixed(1)),
          余量: Number(((1 - ratio) * 100).toFixed(1)),
          口径: 'contextPressure.pressureTokens / contextWindow；只是上下文压力，不是心智疲劳；阈值 60/80/95 为试作',
          回退,
          建议: ratio >= 0.80 ? '先整理上下文/交接再继续；不是命令，只是压力提醒' : null,
          明细: {
            surfaceTokens: cp.surfaceTokens ?? null,
            sampledSurfaceTokens: cp.sampledSurfaceTokens ?? null,
            systemTokens: breakdown ? breakdown.systemTokens : null,
            本回合systemTokens,
            系统段数: Array.isArray(sysSegs) ? sysSegs.length : null,
            toolsTokens: breakdown ? breakdown.toolsTokens : null,
            messageTokens: breakdown ? breakdown.messageTokens : null,
            turns: stats ? stats.turns : null,
            steps: stats ? stats.steps : null,
          },
        }
      },
    }],
  }
}
