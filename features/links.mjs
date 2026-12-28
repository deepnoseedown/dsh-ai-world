export const needs = ['moduleUrl','defaultDir','worldFor']

// 子功能模块契约 v1（2026-12-09）
// 宿主只给三样：moduleUrl / worldFor / defaultDir。不给 ctx、不给注册表句柄（C5）。
// 模块导出 createFeature(host) → { name, version, tools:[{name,description,parameters,output,execute}] }
// 装：ctx.plugin(inner => tools 注册到 inner)；卸：fiber.dispose() 一并回收。

export function createFeature(host) {
  const 世界 = async (dir) => {
    const mods = {
      world: await import(host.moduleUrl('world.mjs')),
    }
    return host.worldFor(dir, mods)
  }

  return {
    name: 'links',
    version: 1,
    tools: [
      {
        // 名字带 sf_ 前缀：工具名和力晶名一样，重名时先注册的赢、后者静默忽略。
        name: 'sf_links',
        description:
          'List the relations actually stored in the world: from → to (kind). Optional filters by entity id or '
          + 'kind, and a cap. Read-only. (Installed as a sub-feature: it exists only while installed.)',
        parameters: {
          type: 'object',
          properties: {
            dir: { type: 'string', description: '世界存档目录，默认工作区' },
            id: { type: 'string', description: '只看与这个实体相关的链' },
            kind: { type: 'string', description: '只看这一种关系' },
            limit: { type: 'number', description: '最多回几条，默认 50' },
          },
          additionalProperties: false,
        },
        output: {
          schema: { type: 'object' },
          render(a, v) { return [{ type: 'text', text: JSON.stringify(v) }] },
        },
        async execute(args) {
          const a = args || {}
          const dir = String(a.dir || '').trim() || host.defaultDir()
          if (!dir) return { ok: false, error: 'no workspace directory — pass dir' }
          const world = await 世界(dir)
          const list = (world.list() || []).filter((e) => e && !e.removed)
          if (!list.length) return { ok: false, dir, error: '世界是空的：先 wire_place' }
          const wantId = a.id ? String(a.id) : null
          const wantKind = a.kind ? String(a.kind) : null
          const limit = Math.max(1, Math.min(500, Math.trunc(Number(a.limit) || 50)))
          const rows = []
          let total = 0
          for (const e of list) {
            const from = String(e.id)
            for (const l of (e.links || [])) {
              const to = String(l.to ?? l[0])
              const kind = String(l.kind ?? 'ref')
              total += 1
              if (wantId && from !== wantId && to !== wantId) continue
              if (wantKind && kind !== wantKind) continue
              rows.push({ from, kind, to })
            }
          }
          return { ok: true, dir, 链总数: total, 命中: rows.length, 链: rows.slice(0, limit) }
        },
      },
    ],
  }
}
