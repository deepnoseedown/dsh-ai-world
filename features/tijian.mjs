export const needs = ['moduleUrl', 'defaultDir', 'worldFor']

export async function createFeature(host) {
  const mods = { world: await import(host.moduleUrl('world.mjs')) }
  const 框 = (b) => (Array.isArray(b) && b.length === 6 && b.every((n) => Number.isFinite(Number(n)))) ? b.map(Number) : null
  const 交 = (a, b) => a[0] < b[0] + b[3] && b[0] < a[0] + a[3] && a[1] < b[1] + b[4] && b[1] < a[1] + a[4] && a[2] < b[2] + b[5] && b[2] < a[2] + a[5]
  return {
    name: 'tijian',
    version: 1,
    tools: [{
      name: 'sf_world_check',
      description: '世界体检（只读，一次回执四个数并各标口径）：严格重叠对数／同点组数／跨度／实体数。',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '世界目录；不给则用 host.defaultDir()' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      async execute(args) {
        const a = args || {}
        let dir = String(a.dir || '').trim()
        if (!dir) dir = String(host.defaultDir() || '')
        if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }
        const world = host.worldFor(dir, mods)
        const snap = world.replayTo(world.worldVersion())
        if (!snap.ok) return { ok: false, dir, ...snap }
        const 实 = Array.isArray(snap.entities) ? snap.entities : []
        const 框表 = []
        const 组 = new Map()
        let 坏框 = 0
        let minX = Infinity, maxX = -Infinity, maxR = -Infinity, minZ = Infinity, maxZ = -Infinity, maxD = -Infinity
        for (const e of 实) {
          const b = 框(e && e.bbox)
          if (!b) { 坏框 += 1; continue }
          框表.push(b)
          if (b[0] < minX) minX = b[0]
          if (b[0] > maxX) maxX = b[0]
          if (b[0] + b[3] > maxR) maxR = b[0] + b[3]
          if (b[2] < minZ) minZ = b[2]
          if (b[2] > maxZ) maxZ = b[2]
          if (b[2] + b[5] > maxD) maxD = b[2] + b[5]
          const k = b.join(',')
          组.set(k, (组.get(k) || 0) + 1)
        }
        let 重 = 0
        for (let i = 0; i < 框表.length; i += 1) {
          for (let j = i + 1; j < 框表.length; j += 1) if (交(框表[i], 框表[j])) 重 += 1
        }
        let 同点 = 0
        let 最大组 = 0
        for (const n of 组.values()) { if (n >= 2) 同点 += 1; if (n > 最大组) 最大组 = n }
        const 有 = 框表.length > 0
        const 宽 = 有 ? maxX - minX : 0
        const 深 = 有 ? maxZ - minZ : 0
        const 宽含 = 有 ? maxR - minX : 0
        const 深含 = 有 ? maxD - minZ : 0
        return {
          ok: true,
          dir,
          严格重叠对数: 重,
          口径_严格重叠对数: '活实体两两配对；x/y/z 三轴区间的交集长度各自 > 0 才算（边贴边不算）；区间含 w/h/d，bbox=[minX,minY,minZ,w,h,d]；单遍读入实体后两两比对',
          同点组数: 同点,
          口径_同点组数: 'bbox 六个整数完全相同为一组，只数成员数 >= 2 的组；本次最大组 ' + 最大组 + ' 条',
          跨度: 宽 + '×' + 深,
          口径_跨度: '全活实体 bbox 的 minX 的 max−min（宽）与 minZ 的 max−min（深），仅左下角、不含 w/d；含尺寸则为 ' + 宽含 + '×' + 深含,
          实体数: 实.length,
          口径_实体数: 'replayTo(当前版本) 返回的活实体条数；world 回放已滤掉 removed:true 的墓碑，本目录另有墓碑 ' + Number(snap.removed || 0) + ' 条，不计入',
          坏bbox: 坏框,
        }
      },
    }],
  }
}
