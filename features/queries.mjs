export const needs = ['moduleUrl','defaultDir','worldFor']

// 查询类子功能：历史快照 / 预演 / 度数。低频但描述长，按需装。
// 代码由脚本从 index.js 抽取（括号配对），只替换了 ctx 依赖，未手抄。
export function createFeature(host) {
  return {
    name: 'queries',
    version: 1,
    tools: [
    // ---- wire_history ----
    {
    name: 'wire_history',
    description:
      'Read the world AS OF a past seq — a time-travel read. Pure read: no writes, no delta, no disk change. '
      + 'Give `at` for the state at that seq (defaults to the current version); add `id` to get just that one '
      + 'entity as it was then. Compaction is the hard floor: a seq below the base is refused with `floor`, '
      + 'because that stretch is already folded into the snapshot. Use wire_pull to read the delta trail itself.',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: 'Directory whose world to read. Defaults to the workspace.' },
        at: { type: 'number', description: '目标 seq（世界版本号）；不给等价于当前版本' },
        id: { type: 'string', description: '只看这一个实体在该 seq 时的样子' },
      },
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args) {
      const a = args || {}
      let dir = String(a.dir || '').trim()
      if (!dir) dir = host.defaultDir()
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }
      let mods = null
      try {
        mods = {
          world: await import(host.moduleUrl('world.mjs')),
        }
      } catch (error) {
        return { ok: false, error: 'wire modules failed to load: ' + ((error && error.message) || error) }
      }
      const world = host.worldFor(dir, mods)
      const at = a.at === undefined || a.at === null ? world.worldVersion() : Number(a.at)
      const r = world.replayTo(at)
      if (!r.ok) return { ok: false, dir, ...r }
      const out = { ok: true, dir, 当时: r.seq, checksum: r.checksum, 实体: r.entities.length }
      // 问「现在」用 world.tombstones()（O(1)）；问「过去」用回放的 removed ——
      // 它现在就是该 seq 的墓碑集合基数（基底里的墓碑也计入），不再只是「日志里剩下的死实体」。
      if (r.seq === world.worldVersion()) {
        out.墓碑 = world.tombstones()
      } else {
        out.墓碑 = r.removed
        out.口径 = '回放到该 seq 的墓碑集合基数，含折进基底的墓碑；与问「现在」同一口径'
      }
      if (a.id) {
        const want = String(a.id)
        const hit = r.entities.find((e) => String(e.id) === want)
        out.查 = want
        out.那一面 = hit || null
        out.说明 = hit ? '该 seq 时这个实体存在（字段就是当时的值）' : '该 seq 时这个实体不存在：还没建，或已移除'
      }
      return out
    },
  },
    // ---- wire_simulate ----
    {
    name: 'wire_simulate',
    description:
      'Dry-run edit ops against a throwaway copy of the world (pure read for the real world: no disk write, no '
      + 'version bump). Ops use the same shape as world.edit: [{op:"update",id,patch} | {op:"add",...} | '
      + '{op:"remove",id}]. Returns whether the batch would be accepted, why not, which entities are affected, '
      + 'and the gate result. Use it before wire_update / wu_world sync when you are not sure.',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: 'Directory whose world to simulate on. Defaults to the workspace.' },
        ops: { type: 'array', description: '要试的操作数组（与 world.edit 同形）' },
      },
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args) {
      const a = args || {}
      let dir = String(a.dir || '').trim()
      if (!dir) dir = host.defaultDir()
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }
      const ops = a.ops
      if (!Array.isArray(ops) || !ops.length) return { ok: false, error: 'need `ops` (非空数组)' }
      let mods = null
      try {
        mods = {
          world: await import(host.moduleUrl('world.mjs')),
          checkers: await import(host.moduleUrl('checkers.mjs')),
        }
      } catch (error) {
        return { ok: false, error: 'wire modules failed to load: ' + ((error && error.message) || error) }
      }
      const real = host.worldFor(dir, { world: mods.world })
      const snap = real.replayTo(real.worldVersion())
      if (!snap.ok) return { ok: false, dir, ...snap }
      const KEEP = ['id', 'type', 'bbox', 'tags', 'links', 'material', 'anchored', 'damaged']
      const tmp = mods.world.createWorld({ actor: 'simulate' })
      let seeded = 0
      let linkFixed = 0
      // 两遍灌：先建点、再连线。一遍灌会因「链指向还没建的实体」被引用完整性判死（实测 205 只进 175）。
      for (const e of snap.entities) {
        const row = {}
        for (const k of KEEP) if (e[k] !== undefined) row[k] = k === 'links' ? [] : e[k]
        const r = tmp.add(row)
        if (r && r.success) seeded += 1
      }
      for (const e of snap.entities) {
        const ls = Array.isArray(e.links) ? e.links : []
        if (!ls.length) continue
        const r = tmp.update(String(e.id), { links: ls })
        if (r && r.success) linkFixed += 1
      }
      // 【预演必须继承自定义规则】临时世界是新建的，customRules 为空 ⟹ 只装了内置四条。
      //   不补的话，真实世界有自定义规则时 wire_simulate 会给「会被接受: true」的假绿。
      //   rules() 返回 {name, when, predicate, params, message}；
      //   addRule 要的是 {name, when, check:{predicate, params}}，形状不一样，必须转一次。
      //   放在灌实体之后：有些规则（如 min_height）会在 add 上就拦，先装规则会灌不进去。
      let 规则数 = 0
      try {
        for (const r of (typeof real.rules === 'function' ? real.rules() : [])) {
          const rr = tmp.addRule({
            name: r.name,
            when: r.when,
            check: { predicate: r.predicate, params: r.params },
            message: r.message,
          })
          if (rr && rr.success !== false) 规则数 += 1
        }
      } catch (error) { /* 规则没装上不挡预演；规则数 会把它暴露出来 */ }
      const before = tmp.checksum()
      const editRes = tmp.edit(ops)
      const out = {
        ok: true, dir, 灌入实体: seeded, 补链: linkFixed, 规则数, 快照: real.worldVersion(),
        checksum前: before, checksum后: tmp.checksum(),
        会被接受: editRes && editRes.success === true,
      }
      if (!(editRes && editRes.success === true)) {
        out.原因 = (editRes && editRes.error_code) || 'unknown'
        out.说明 = (editRes && editRes.message) || ''
        out.细节 = ((editRes && editRes.violated_constraints) || []).slice(0, 5)
      }
      try {
        const gate = mods.checkers.runAll(tmp)
        out.过闸 = gate.violated.length === 0
        if (gate.violated.length) out.违反 = gate.violated.slice(0, 5)
      } catch (error) {
        out.过闸 = null
        out.闸说明 = '检查器跑不起来：' + ((error && error.message) || error)
      }
      out.注 = '临时世界已丢弃，正式世界一字未动'
      return out
    },
  },
    // ---- wire_degree ----
    {
    name: 'wire_degree',
    description:
      'List entities ranked by connectivity, with id and first tag. '
      + 'by:"度"(default, out+in) / "入"(most depended-on) / "出"(most referring). '
      + 'Answers "who is the most isolated / the most depended-on" — wire_query only returns a count and '
      + 'deliberately withholds the id list. Read-only; does not touch the page or the world.',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: '世界存档目录，默认 知识大陆' },
        order: {
          type: 'string',
          enum: ['asc', 'desc'],
          description: 'asc=最少连接在前（默认，找孤岛）｜desc=最多连接在前（找枢纽）',
        },
        by: {
          type: 'string',
          enum: ['度', '入', '出'],
          description: '排序键：度=出+入（默认）｜入=被依赖｜出=引用别人',
        },
        limit: { type: 'number', description: '返回几条，默认 20' },
      },
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args) {
      const a = args || {}
      let dir = String(a.dir || '').trim()
      if (!dir) dir = host.defaultDir()
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }
      let mods = null
      try {
        mods = {
          world: await import(host.moduleUrl('world.mjs')),
          checkers: await import(host.moduleUrl('checkers.mjs')),
          extract: await import(host.moduleUrl('extract.mjs')),
        }
      } catch (error) {
        return { ok: false, error: 'wire modules failed to load: ' + ((error && error.message) || error) }
      }
      const world = host.worldFor(dir, mods)
      const list = (world.list() || []).filter((e) => e && !e.removed)
      if (!list.length) return { ok: false, dir, error: '这个世界还是空的：先 wire_place' }

      const inDeg = new Map()
      for (const e of list) {
        for (const l of e.links || []) {
          const to = l && l.to
          if (to != null) inDeg.set(String(to), (inDeg.get(String(to)) || 0) + 1)
        }
      }
      const rows = list.map((e) => {
        const out = (e.links || []).length
        const inn = inDeg.get(String(e.id)) || 0
        return {
          id: e.id,
          标签: (Array.isArray(e.tags) && e.tags[0]) || '',
          出链: out, 入链: inn, 度: out + inn,
        }
      })
      const order = a.order === 'desc' ? 'desc' : 'asc'
      const by = ['入', '出'].includes(String(a.by)) ? String(a.by) : '度'
      const key = by === '入' ? (r) => r.入链 : by === '出' ? (r) => r.出链 : (r) => r.度
      rows.sort((x, y) => (order === 'asc' ? key(x) - key(y) : key(y) - key(x))
        || String(x.id).localeCompare(String(y.id)))
      const limit = Math.max(1, Math.min(200, Math.trunc(Number(a.limit) || 20)))
      return {
        ok: true, dir, 实体数: list.length,
        零度: rows.filter((r) => r.度 === 0).length,
        顺序: order, 按: by, 共: rows.length, 榜: rows.slice(0, limit),
      }
    },
  }
    ],
  }
}
