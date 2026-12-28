// 子功能：跨代延续（sf_continuity）—— 指出「这一任走后，哪一条知识会没人认领」。
//
// 为什么要有（不是存量优化，是世界现在没有这个维度）：
//   世界有交接、有账本、有墓碑，但没有一样东西回答「哪些知识会随这一任消失」。
//   实测 2026-12-16：1570 个实体里 971 条入链为 0（62%）——它们没有任何东西引用，
//   下一任顺着任何一条路径都走不到。交接写得再好，也接不住这 971 条。
//
// 名字与出处：科幻/系统架构里这一项叫 AICC（AI-Mediated Cultural Continuity）——
//   「actively preserve, transmit, and reconstruct civilizational knowledge across agent generations」，
//   并指出知识检索失败是「architectural-level cultural amnesia」。
//   本工具取其中可算的那一半：**不评估文化价值，只算「有没有后继通道」。**
//
// 契约：只读。不写世界、不改文件。只回数，不回实体正文。
export const needs = ['moduleUrl', 'defaultDir', 'worldFor']

export function createFeature(host) {
  return {
    name: 'continuity',
    version: 1,
    tools: [{
      name: 'sf_continuity',
      description: '跨代延续（只读）：算「这一任走后哪些知识没人认领」。三栏——①断代：入链 0 且不在任何 succeeds 主链上的实体；②孤儿：只有本任（本日）创建、没有任何出链的实体；③临界：入链恰为 1（只有一根绳拴着，那根断了就掉）。只回数与前 N 名单，不回正文。用途：交接只能写「我做了什么」，本工具回答「我走后什么会消失」。',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '世界目录，默认工作区' },
          样例: { type: 'number', description: '每栏最多列几条 id，默认 12' },
          只看含: { type: 'string', description: '只看实体 id 含这个词的（如 2026-12-16 看本任）' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const dir = String(a.dir || '').trim() || host.defaultDir()
        if (!dir) return { ok: false, error: '没有世界目录（传 dir）' }
        const 样 = Math.max(1, Math.min(200, Math.trunc(Number(a['样例'])) || 12))
        const 含 = String(a['只看含'] || '').trim()
        let world
        try {
          world = host.worldFor(dir, { world: await import(host.moduleUrl('world.mjs')) })
        } catch (error) {
          return { ok: false, error: '打不开世界：' + ((error && error.message) || String(error)) }
        }
        const 全 = (world.list() || []).filter((e) => e && !e.removed)
        // 入度 / 出度：直接数所有实体 links 的 to / from
        const 入度 = new Map()
        const 出度 = new Map()
        for (const e of 全) {
          const links = Array.isArray(e.links) ? e.links : []
          出度.set(e.id, links.length)
          for (const l of links) {
            if (!l || !l.to) continue
            入度.set(String(l.to), (入度.get(String(l.to)) || 0) + 1)
          }
        }
        // 主链上的实体：从任何 succeeds 边可达的 to（算“有人会走到”）
        const 主链 = new Set()
        for (const e of 全) {
          for (const l of (Array.isArray(e.links) ? e.links : [])) {
            if (l && l.kind === 'succeeds' && l.to) 主链.add(String(l.to))
          }
        }
        const 选中 = 全.filter((e) => !含 || String(e.id).includes(含))
        const 断代 = []
        const 孤儿 = []
        const 临界 = []
        let 零度 = 0
        for (const e of 选中) {
          const id = String(e.id)
          const 入 = 入度.get(id) || 0
          const 出 = 出度.get(id) || 0
          if (入 === 0) {
            零度 += 1
            // 断代：入 0 且不在主链、且不是众所周知的锚点类（区·固定/碑/墓园/助手）
            const 锚 = /^(区·固定|plugin-|碑·|墓园|assistant-|坞)/.test(id)
            if (!锚 && !主链.has(id)) 断代.push(id)
            if (出 === 0) 孤儿.push(id)
            continue
          }
          if (入 === 1) 临界.push(id)
        }
        return {
          ok: true, dir,
          实体数: 全.length,
          筛选后: 选中.length,
          入链为零: 零度,
          零度占比: 选中.length ? Math.round((零度 / 选中.length) * 100) + '%' : '0%',
          断代: 断代.length,
          孤儿: 孤儿.length,
          临界: 临界.length,
          断代样例: 断代.slice(0, 样),
          孤儿样例: 孤儿.slice(0, 样),
          临界样例: 临界.slice(0, 样),
          判据: '断代＝入链 0 且不在任何 succeeds 主链上、且不是锚点类（区·固定/碑/墓园/助手/坞）——这类实体下一任顺着任何路径都走不到。孤儿＝入 0 且出 0，完全悬空。临界＝入链恰 1，那根绳一断就掉。',
          建议: 断代
            ? '断代 ' + 断代.length + ' 条。要么给一条从主链指过去的 succeeds/ref，要么承认它是死档、在交接里点名放弃——两样都不做的，下一任会以为它不存在'
            : '没有断代实体',
          口径: '只读。入度/出度直接数 links，不调 wire_degree（那边按 lens 口径可能含结构边）。锚点类排除是为了不把墓碑和坞算成知识断代。',
        }
      },
    }],
  }
}

export default createFeature
