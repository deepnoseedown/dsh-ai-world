// 子功能：墓碑查询（sf_tombstone）—— 用墓碑回答「某功能/某实体为何不在、什么时候退场」。
//
// 为什么要有：世界 remove 不真删，只把实体标 removed（wire/world.mjs:693）；
//   但 world.list()/all() 都把墓碑滤掉了，world.tombstones() 只给个数（world.mjs:1405），
//   没有一件工具按名字查「这条为什么不在」。墓园里几百条墓碑从没被读过。
//
// 本工具只读，不改世界、不写文件。在墓碑集合里按 名 搜（id / 标签 / 可得的标题线索）：
//   - 命中 → 回 {找到,id,何时退场,为何退场,证据来源}
//   - 没命中 → 回「没找到墓碑」+ 线索（活实体里有没有同名、墓碑前缀分布）
//   墓碑若没有带时间/原因，如实写 缺[盲]，绝不编。
//
// 事实口径（2026-12-18 实测 64b61005.log）：
//   世界压缩后 __base.removed 只存 id 字符串（world.mjs:1122-1128），墓碑本体字段
//   与 remove delta 都不在了 → 时间/原因/标签全缺。
//   未压缩时 remove delta 带 wall/at/actor（world.mjs:145,694），时间可答；
//   「原因」world.remove 从不记（old/new 皆 null）→ 仍缺。
//   辅助线索只读现存文件：_寻址名单.tsv（id→首标签）、_idmap.json（id→章节标题）。
export const needs = ['moduleUrl', 'defaultDir', 'worldFor']

const 缺盲 = (s) => '缺[盲]：' + s
const 截 = (s, n) => { const t = String(s == null ? '' : s); return t.length > n ? t.slice(0, n) + '…' : t }

export function createFeature(host) {
  return {
    name: 'tombstone',
    version: 1,
    tools: [{
      name: 'sf_tombstone',
      description: '用墓碑回答「某功能/实体为何不在、何时退场」（只读）：在已删除实体（墓碑）里按 名（关键词/id/标签）搜，回 {找到,id,何时退场,为何退场,证据来源}；墓碑没带时间/原因就如实写 缺[盲]，无匹配回「没找到墓碑」并给线索。数据源＝世界 __base.removed ∪ 剩余 remove delta，不写死名单。',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '世界目录，默认工作区' },
          名: { type: 'string', description: '要查的关键词 / 实体 id / 标签片段（墓碑已压缩时按 id 子串或可得标题匹配）' },
          limit: { type: 'number', description: '最多列几条匹配，默认 5，上限 50' },
          详细: { type: 'boolean', description: 'true = 即使只命中 1 条也带 匹配 数组与全部字段' },
        },
        required: ['名'],
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const dir = String(a.dir || '').trim() || host.defaultDir()
        const 名 = String(a['名'] || '').trim()
        if (!dir) return { ok: false, error: '没有世界目录（传 dir）' }
        if (!名) return { ok: false, error: '缺 名（关键词 / 实体 id / 标签片段）' }
        const limit = Math.max(1, Math.min(50, Number.isFinite(Number(a.limit)) ? Math.floor(Number(a.limit)) : 5))

        let world
        try {
          world = await host.worldFor(dir, { world: await import(host.moduleUrl('world.mjs')) })
        } catch (error) {
          return { ok: false, error: '打不开世界：' + ((error && error.message) || String(error)) }
        }

        const fs = await import('node:fs')
        const { join, resolve, dirname } = await import('node:path')

        // 日志名（只用于证据地址）：与 index.js worldFileFor 同一算法——规范路径 fnv1a32 + .log
        let 日志名 = null
        try {
          const { fileURLToPath } = await import('node:url')
          const wm = String(host.moduleUrl('world.mjs') || '').split('?')[0]
          if (wm.startsWith('file:')) {
            const worldsDir = join(dirname(fileURLToPath(wm)), 'worlds')
            const s0 = resolve(dir).replace(/[\\/]+$/, '')
            let h = 0x811c9dc5
            for (let i = 0; i < s0.length; i++) { h ^= s0.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
            const cand = join(worldsDir, h.toString(16).padStart(8, '0') + '.log')
            if (fs.existsSync(cand)) 日志名 = cand.split(/[\\/]/).pop()
          }
        } catch (error) { /* 只是地址线索，拿不到就不写 */ }

        // 墓碑集合 = __base.removed ∪ 剩余 act=remove delta，按日志顺序剔除「同 id 重加=复活」
        let ex = []
        try { ex = typeof world.exportLog === 'function' ? world.exportLog() : [] } catch (error) { ex = [] }
        if (!Array.isArray(ex)) ex = []
        const baseRow = ex.find((r) => r && r.__base === true) || null
        let deltas = ex.filter((r) => !(r && r.__base === true))
        if (!deltas.length && typeof world.deltas === 'function') { try { deltas = world.deltas() || [] } catch (error) { deltas = [] } }
        const baseInfo = typeof world.base === 'function' ? (world.base() || null) : null
        const baseSeq = baseRow ? baseRow.seq : (baseInfo ? baseInfo.seq : null)
        const baseCk = baseRow ? baseRow.checksum : (baseInfo ? baseInfo.checksum : null)

        const 墓碑表 = new Map()   // id -> { 来自base, removeDelta }
        if (baseRow && Array.isArray(baseRow.removed)) {
          for (const raw of baseRow.removed) {
            const id = String(raw)
            if (id) 墓碑表.set(id, { 来自base: true, removeDelta: null })
          }
        }
        for (const d of deltas) {
          if (!d || d.id == null) continue
          const id = String(d.id)
          if (d.act === 'remove') {
            const cur = 墓碑表.get(id) || { 来自base: false, removeDelta: null }
            cur.removeDelta = d
            墓碑表.set(id, cur)
          } else if (d.act === 'add') {
            墓碑表.delete(id)   // 同 id 重加 = 复活，不再是墓碑
          }
        }

        // 逐条成形：能从内存拿回本体（未压缩的墓碑）就带上标签；压缩掉的只有 id
        const 记录 = new Map()   // id -> { id, tags, body, info, 何时, 为何 }
        let 有本体 = 0, 有删除事件 = 0
        for (const [id, info] of 墓碑表) {
          let e = null
          try { e = typeof world.get === 'function' ? world.get(id) : null } catch (error) { e = null }
          if (e && !e.removed) continue          // 内存里活着：已复活
          const body = !!(e && e.removed)
          const tags = body && Array.isArray(e.tags) ? e.tags.map(String) : []
          if (body) 有本体 += 1
          if (info.removeDelta) 有删除事件 += 1
          let 何时
          if (info.removeDelta) {
            const d = info.removeDelta
            const wall = Number(d.wall)
            const t = Number.isFinite(wall) && wall > 0 ? new Date(wall).toISOString() : null
            何时 = [
              t ? t : null,
              d.at != null ? '逻辑钟 seq=' + d.at : null,
              d.actor ? '操作者 ' + String(d.actor) : null,
            ].filter(Boolean).join(' · ') || '有 remove 事件但无时间字段'
          } else {
            何时 = 缺盲('压缩后只剩 id：remove 事件已折进 base seq ' + baseSeq + '，快照不带时间（只能确定不晚于 base）')
          }
          let 为何 = 缺盲('世界 remove 不记原因：delta 只有 act=remove，old/new 皆 null，无原因字段')
          const 因tag = tags.find((t) => /^(退场原因|删除原因|原因)[·:：]/.test(t))
          if (因tag) 为何 = '实体标签：' + 因tag
          记录.set(id, { id, tags, body, info, 何时, 为何 })
        }

        // 可得的标题线索（只读，文件不存在/坏就跳过；不写死任何名单）
        const 标题 = new Map()   // id -> { 文本, 来源 }
        try {
          const p1 = join(dir, '_寻址名单.tsv')
          if (fs.existsSync(p1)) {
            const lines = fs.readFileSync(p1, 'utf8').split(/\r?\n/)
            for (let i = 1; i < lines.length; i++) {
              const c = lines[i].split('\t')
              const id = String(c[0] || '').replace(/^\uFEFF/, '')
              if (id && 记录.has(id) && c[2] && !标题.has(id)) 标题.set(id, { 文本: String(c[2]), 来源: '_寻址名单.tsv 首标签列' })
            }
          }
          const p2 = join(dir, '_idmap.json')
          if (fs.existsSync(p2)) {
            const j = JSON.parse(fs.readFileSync(p2, 'utf8'))
            for (const [k, v] of Object.entries(j || {})) {
              const id = String(v)
              if (!记录.has(id)) continue
              const title = String(k).replace(/\u0000/g, ' / ')
              const prev = 标题.get(id)
              if (!prev) 标题.set(id, { 文本: title, 来源: '_idmap.json' })
              else if (!prev.文本.includes(title)) prev.文本 = 截(prev.文本 + '；' + title, 120)
            }
          }
        } catch (error) { /* 标题线索是加分项，坏文件不影响查墓碑 */ }

        // 操作账里的 wire_remove：只带时间/版本、不带 id，只能当粗线索，绝不当单条证据
        let 操作账 = null
        try {
          const p3 = join(dir, '_操作账.jsonl')
          if (fs.existsSync(p3)) {
            let n = 0, 最早 = null, 最晚 = null
            for (const line of fs.readFileSync(p3, 'utf8').split(/\r?\n/)) {
              const s = line.trim()
              if (!s.startsWith('{')) continue
              let j = null
              try { j = JSON.parse(s) } catch (error) { continue }
              const 动词 = String(j['动词'] || j['工具'] || '')
              if (!/remove/i.test(动词)) continue
              n += 1
              const t = String(j['时间'] || '')
              if (t) { if (!最早 || t < 最早) 最早 = t; if (!最晚 || t > 最晚) 最晚 = t }
            }
            if (n) 操作账 = { 条数: n, 最早, 最晚, 说明: 'wire_remove 操作账只记时间/版本、不带 id，对不到具体墓碑，不能当某条的时间证据' }
          }
        } catch (error) { /* 同上 */ }

        // 匹配：id 精确 > id 子串 > 标签 > 标题线索（大小写不敏感）
        const q = 名.toLowerCase()
        const 命中 = []
        for (const r of 记录.values()) {
          const idl = r.id.toLowerCase()
          const 线 = 标题.get(r.id)
          const tl = (线 ? 线.文本 : '').toLowerCase()
          const 方式 = idl === q ? 'id 精确'
            : idl.includes(q) ? 'id 子串'
              : r.tags.some((t) => t.toLowerCase().includes(q)) ? '标签'
                : (tl && tl.includes(q)) ? '标题线索' : null
          if (方式) 命中.push({ r, 方式 })
        }

        if (!命中.length) {
          // 线索①：活实体里有没有同名（它可能根本没退场）
          const 活 = []
          try {
            const list = typeof world.list === 'function' ? (world.list() || []) : []
            for (const e of list) {
              if (!e || e.removed) continue
              const idl = String(e.id).toLowerCase()
              const tags = Array.isArray(e.tags) ? e.tags.map(String) : []
              if (idl.includes(q) || tags.some((t) => t.toLowerCase().includes(q))) {
                活.push({ id: String(e.id), 命中: idl.includes(q) ? 'id' : '标签', 首标签: 截(tags[0] || '', 40) })
                if (活.length >= 3) break
              }
            }
          } catch (error) { /* 活实体线索拿不到就不给 */ }
          // 线索②：墓碑 id 前缀分布（现算，动态）
          const pref = {}
          for (const id of 记录.keys()) {
            const p = id.split(/[-·_]/)[0]
            pref[p] = (pref[p] || 0) + 1
          }
          const 前缀 = Object.entries(pref).sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1)).slice(0, 6).map(([k, v]) => k + '×' + v)
          return {
            ok: true, dir, 查询: 名, 找到: null,
            结论: '没找到墓碑',
            线索: {
              墓碑总数: 记录.size,
              ...(活.length ? { 活实体里有同名: 活 } : {}),
              墓碑id前缀分布前6: 前缀,
              说明: '墓碑已压缩只留 id：按 id 子串或可得的标题线索匹配（见 _idmap.json / _寻址名单.tsv）；先看活实体里是不是还在，或换更短的片段。',
              ...(操作账 ? { 操作账 } : {}),
            },
          }
        }

        const 序 = { 'id 精确': 0, 'id 子串': 1, '标签': 2, '标题线索': 3 }
        命中.sort((x, y) => (序[x.方式] - 序[y.方式]) || (x.r.id < y.r.id ? -1 : x.r.id > y.r.id ? 1 : 0))
        const 成形 = (h) => {
          const r = h.r
          const 线 = 标题.get(r.id)
          return {
            id: r.id,
            何时退场: r.何时,
            为何退场: r.为何,
            证据来源: {
              名单: r.info.来自base
                ? '__base.removed @ seq ' + baseSeq + (baseCk ? '（checksum ' + baseCk + '）' : '')
                : 'delta act=remove（seq=' + (r.info.removeDelta ? r.info.removeDelta.seq : '?') + '）',
              ...(日志名 ? { 日志: 日志名 } : {}),
              删除事件: r.info.removeDelta
                ? 'act=remove seq=' + r.info.removeDelta.seq + (Number.isFinite(Number(r.info.removeDelta.wall)) ? ' wall=' + new Date(Number(r.info.removeDelta.wall)).toISOString() : '')
                : '无（已压缩，remove delta 不在日志里）',
              墓碑本体: r.body ? '在内存中（removed=true），标签 ' + r.tags.length + ' 条' : '缺[盲]：压缩只留 id，标签/字段不在当前世界',
              ...(线 ? { 标题线索: 截(线.文本, 120) + '（' + 线.来源 + '）' } : {}),
            },
            命中: h.方式,
          }
        }
        const 前 = 命中.slice(0, limit).map(成形)
        const 首 = 前[0]
        const 墓碑面 = {
          总数: 记录.size,
          有本体: 有本体,
          仅id: 记录.size - 有本体,
          剩余remove事件: 有删除事件,
          base: { seq: baseSeq, checksum: baseCk },
        }
        return {
          ok: true, dir, 查询: 名,
          找到: 首.id,
          何时退场: 首.何时退场,
          为何退场: 首.为何退场,
          证据来源: 首.证据来源,
          匹配数: 命中.length,
          ...(命中.length > 1 || a['详细'] === true ? { 匹配: 前 } : {}),
          墓碑面,
          ...(操作账 ? { 操作账 } : {}),
          口径: '只读。墓碑＝__base.removed ∪ 剩余 act=remove delta，剔除同 id 重加（复活）。墓碑没带时间/原因一律标 缺[盲]，不猜。',
        }
      },
    }],
  }
}

export default createFeature
