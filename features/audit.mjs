export const needs = ['moduleUrl','defaultDir','worldFor','dirTag']

// 审计类子功能：拒写计数 + 版本对照。
// 这两个都是冷门查询，常驻工具表等于每轮都替它们付 token，所以改成按需装。
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export function createFeature(host) {
  return {
    name: 'audit',
    version: 1,
    tools: [
      {
        name: 'wire_violations',
        description:
          'Read this world\'s write-rejection counter. Shows which checks refused writes, how often, and which '
          + 'already repeat past the threshold. It only PROPOSES — making the rule is a human/agent decision.',
        parameters: {
          type: 'object',
          properties: {
            dir: { type: 'string', description: '世界存档目录，默认工作区' },
            阈值: { type: 'number', description: '重复到几次算够格提成规则，默认 3' },
          },
        },
        output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
        async execute(args) {
          const a = args || {}
          const dir = String(a.dir || '').trim() || host.defaultDir()
          if (!dir) return { ok: false, error: 'no workspace directory — pass dir' }
          const tag = host.dirTag(dir)
          const file = join(homedir(), '.dsh', 'wire-violations.json')
          let all = {}
          try { all = JSON.parse(readFileSync(file, 'utf8')) || {} } catch (error) {
            // 只有「文件不存在」能当空账。读坏/JSON 坏必须显式拒绝：
            // 否则「账本被写坏」会被报成「从来没有拒写过」，把规则该不该提成的判断建在空数据上。
            if (error && error.code === 'ENOENT') {
              return { ok: true, dir, 世界: tag, 条目: [], 说明: '这个世界的拒写记录还是空的（账本文件尚未生成）' }
            }
            return { ok: false, dir, 世界: tag, error: '拒写账本读不了：' + ((error && error.message) || error) }
          }
          const bag = all[tag] || {}
          const 阈值 = Number(a['阈值']) > 0 ? Number(a['阈值']) : 3
          let ruleNames = []
          let builtinNames = []
          try {
            const wm = await import(host.moduleUrl('world.mjs'))
            const w = host.worldFor(dir, { world: wm })
            ruleNames = w.rules().map((r) => String(r.name))
            // rules() 只含自定义规则；内置四条（anchored/ref_exists/no_self_link/bbox_sane）
            // 不在里面，不补就会把「内置规则已经拦了」误报成「可提成规则」。
            builtinNames = typeof w.builtinRuleNames === 'function' ? w.builtinRuleNames().map(String) : []
          } catch (error) { ruleNames = []; builtinNames = [] }
          const 在管 = (check) => ruleNames.includes(check) || builtinNames.includes(check)
          const rows = Object.entries(bag).map(([k, v]) => {
            const check = String(k.split('｜')[0] || 'unknown')
            return {
              判据: k, 次数: v.count, 首次: v.first, 最后: v.last,
              已有规则在管: 在管(check),
              可提成规则: !在管(check),
            }
          }).sort((x, y) => y.次数 - x.次数)
          const 够格 = rows.filter((r) => r.次数 >= 阈值)
          return {
            ok: true, dir, 世界: tag, 阈值,
            条目: rows.slice(0, 20), 够格提成规则: 够格,
            说明: 够格.length ? '这些理由重复出现了；写不写规则由人定，这里只提议' : '还没有重复到阈值的拒写理由',
          }
        },
      },
      {
        name: 'wire_diff',
        description:
          'Diff two seqs of the world: which entities appeared, disappeared, or changed, and which fields changed. '
          + 'Cheaper than two wire_history calls when you only want the difference.',
        parameters: {
          type: 'object',
          properties: {
            dir: { type: 'string', description: '世界存档目录，默认工作区' },
            from: { type: 'number', description: '起始 seq' },
            to: { type: 'number', description: '目标 seq；不给等于当前版本' },
          },
        },
        output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
        async execute(args) {
          const a = args || {}
          const dir = String(a.dir || '').trim() || host.defaultDir()
          if (!dir) return { ok: false, error: 'no workspace directory — pass dir' }
          const from = Number(a.from)
          if (!Number.isFinite(from)) return { ok: false, error: 'need `from` (seq)' }
          const wm = await import(host.moduleUrl('world.mjs'))
          const world = host.worldFor(dir, { world: wm })
          const to = a.to === undefined || a.to === null ? world.worldVersion() : Number(a.to)
          const A = world.replayTo(from)
          if (!A.ok) return { ok: false, dir, ...A }
          const B = world.replayTo(to)
          if (!B.ok) return { ok: false, dir, ...B }
          const FIELDS = ['type', 'bbox', 'tags', 'links', 'material', 'anchored', 'damaged']
          const m1 = new Map(A.entities.map((e) => [String(e.id), e]))
          const m2 = new Map(B.entities.map((e) => [String(e.id), e]))
          const 新增 = [], 删除 = [], 改动 = []
          for (const [id, e2] of m2) {
            const e1 = m1.get(id)
            if (!e1) { 新增.push(id); continue }
            const ch = FIELDS.filter((f) => JSON.stringify(e1[f]) !== JSON.stringify(e2[f]))
            if (ch.length) 改动.push({ id, 字段: ch })
          }
          for (const id of m1.keys()) if (!m2.has(id)) 删除.push(id)
          const out = {
            ok: true, dir, 从: A.seq, 到: B.seq,
            新增数: 新增.length, 删除数: 删除.length, 改动数: 改动.length,
            新增: 新增.slice(0, 30), 删除: 删除.slice(0, 30), 改动: 改动.slice(0, 30),
          }
          if (A.checksum === B.checksum) out.说明 = 'checksum 相同，两个版本内容其实一样'
          return out
        },
      },
    ],
  }
}
