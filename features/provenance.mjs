// 子功能：孤证普查（sf_provenance）—— 谁在「自己证明自己」。
//
// 为什么要有：sf_prove 只在跑某一个程序时告它有没有旁证。可世界有 113 个程序写了用例，
//   要知道「这世上多少条用例是孤证」得逐个跑一遍——太贵，而且跑一遍也不该只为读一行注释。
//   这一件只读程序头，不跑任何程序、不调 qiyuan：一秒扫完，只回数。
//
// 判据来自 2026-12-16 子代理 chat 与前助手 R150985 共同认下的一条：
//   用例如果和程序同源（跑出什么就写什么），一致是自证，不是证据。
//   「来源」值是四选一：人工算 / 另一实现 / 从check反推 / 机器生成。机器生成的按孤证算。
//
// 契约：只读、不写盘、不跑程序。
export const needs = ['defaultDir']
import { 读用例 } from './caseload.mjs'

export function createFeature(host) {
  return {
    name: 'provenance',
    version: 1,
    tools: [{
      name: 'sf_provenance',
      description: '孤证普查（只读，不跑任何程序）：扫 progs/ 下所有带可跑用例行的程序，按 `# 来源:` 头行分三类——有旁证 / 机器生成 / 未标，回孤证率与名单。用途：回答「这个世界上有多少条用例是自证的」。不调用 qiyuan，只读文件头，秒级出数。',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '世界目录（progs 在其下），默认工作区' },
          样例: { type: 'number', description: '每类最多列几条名字，默认 15' },
          只看含: { type: 'string', description: '只看程序名含这个词的' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const dir = String(a.dir || '').trim() || host.defaultDir()
        if (!dir) return { ok: false, error: '没有世界目录（传 dir）' }
        const 样 = Math.max(1, Math.min(200, Math.trunc(Number(a['样例'])) || 15))
        const 含 = String(a['只看含'] || '').trim()
        const { readdirSync, readFileSync } = await import('node:fs')
        const { join } = await import('node:path')
        let 全 = []
        try { 全 = readdirSync(join(dir, 'progs')).filter((f) => f.endsWith('.wu')) } catch (error) {
          return { ok: false, error: '读不到 progs/：' + ((error && error.message) || String(error)) }
        }
        // cases/ 里可能有程序已删、用例还在的孤儿，单独数（不静默丢）。
        let 孤儿用例 = 0
        try {
          for (const f of readdirSync(join(dir, 'cases')).filter((x) => x.endsWith('.cases'))) {
            const n = f.replace(/\.cases$/, '')
            if (!全.includes(n + '.wu')) 孤儿用例 += 1
          }
        } catch (error) { /* 没有 cases/ 目录 */ }
        const 有旁证 = [], 机器生成 = [], 未标 = []
        let 外部用例 = 0, 内源用例 = 0
        const 来源分布 = new Map()
        for (const f of 全) {
          const 名 = f.replace(/\.wu$/, '')
          if (含 && !名.includes(含)) continue
          // 与 sf_prove / sf_ablate 同一个读取器（features/caseload.mjs）：cases/ 优先，程序内回退。
          const 载 = 读用例(dir, 名)
          if (!载.用例.length) continue
          if (载.内源) 内源用例 += 1; else 外部用例 += 1
          const 源 = 载.源
          const 类 = 载.内源 ? '内源(程序内)' : (源 ? (源.split(/[—-]/)[0].trim().slice(0, 12)) : '(未标)')
          来源分布.set(类, (来源分布.get(类) || 0) + 1)
          if (!源 || 载.内源) 未标.push(名)
          else if (/^机器生成/.test(源)) 机器生成.push(名)
          else 有旁证.push(名)
        }
        const 总 = 有旁证.length + 机器生成.length + 未标.length
        const 孤证 = 机器生成.length + 未标.length
        return {
          ok: true, dir,
          有用例的程序: 总,
          有旁证: 有旁证.length,
          机器生成: 机器生成.length,
          未标: 未标.length,
          孤证: 孤证,
          孤证率: 总 ? Math.round((孤证 / 总) * 100) + '%' : '0%',
          来源分布: [...来源分布.entries()].sort((x, y) => y[1] - x[1]),
          有旁证样例: 有旁证.slice(0, 样),
          孤证样例: [...机器生成, ...未标].slice(0, 样),
          外部用例: 外部用例, 内源用例: 内源用例, 孤儿用例文件: 孤儿用例,
          来源分布口径: '内源＝用例还在 progs/<名>.wu 里，程序能改自己的源文件，一律算孤证；external＝在 cases/<名>.cases，再看来源头行。',
          判据: '用例必须外部化（cases/<名>.cases）且来源非空、非机器生成 ⟹ 有旁证。程序内的用例一律算孤证——判据与被测程序同文件，一致是自证。',
          建议: 孤证
            ? '孤证 ' + 孤证 + ' 条。补来源只能补你真能说清来路的（人工算/另一实现/从check反推）；说不出的就留「未标」，别填「人工算」冒充——那比不标更糟'
            : '全部有旁证',
          口径: '只读文件头，不跑任何程序、不调 qiyuan。与 sf_prove 的 来源/有旁证 同一判定，但这里是对全量普查，那边是对单个程序。',
        }
      },
    }],
  }
}

export default createFeature
