// 降临驱动：把一个目录里的文本变成世界里的实体。
// 用法：node ingest.mjs <目录> [--save 文件] [--quiet]
// 判据：同目录跑两次，checksum 必须相同；被规则拒的必须点名。
import fs from 'node:fs'
import path from 'node:path'
import { createWorld } from './world.mjs'
import { extractFromDir } from './extract.mjs'
import { buildIndex } from './chunk.mjs'
import { resolveLayout, countCollisions } from './layout.mjs'
import { layoutBySemantics } from './semantic-layout.mjs'

export function ingest(dir) {
  const t0 = process.hrtime.bigint()

  const raw = extractFromDir(dir)
  // 两级布局：
  //   ① 语义分区（目录/分组 → 街区），把"相关的排在一起"这件事做掉
  //   ② 解冲突兜底（极端尺寸下仍可能贴边，保证零重叠）
  const semantic = layoutBySemantics(raw)
  const collided = countCollisions(semantic.entities)
  const entities = resolveLayout(semantic.entities)
  // anchorEvery: 64 —— 依据 m15 实测：200 条 delta 下，
  //   N=64 → 4 个锚、全验 2.6ms；N=16 → 18 个锚、13.5ms（锚多 5 倍，收益没有）。
  //   锚要真正起作用，调用方还得 saveAnchors() 落成独立文件（不能和日志放一起）。
  const world = createWorld({ actor: 'ingest', anchorEvery: 64 })

  const rejected = []
  let added = 0
  // 【pending = 本批全部 id】实体之间是前向引用（章节链到文档、文档链到章节），
  // 落表顺序不可能让目标先存在；交给 ref_exists 按批次整体判，否则会被自己的规则拒掉。
  const pending = new Set(entities.map((e) => String(e.id)))
  for (const e of entities) {
    const r = world.add(e, { pending })
    if (r.success) added++
    else rejected.push({ id: e.id, code: r.error_code, msg: r.message, violated: r.violated })
  }

  const live = world.list()
  const index = buildIndex(live)

  const collisions = countCollisions(live)     // 解完之后应该恒为 0

  // 悬空引用（抽取器不生成悬空链，但外部写入可能有）
  const alive = new Set(live.map((e) => e.id))
  const dangling = []
  for (const e of live) for (const l of e.links || []) {
    const to = l.to ?? l[0]
    if (!alive.has(to)) dangling.push({ from: e.id, to })
  }

  const ms = Number(process.hrtime.bigint() - t0) / 1e6
  return {
    dir, files: new Set(entities.map((e) => e.file || '')).size,
    entities: entities.length, added, rejected, collisions, collided, dangling,
    districts: semantic.stats.districts,
    chunks: index.main.size, refs: [...index.refs.values()].reduce((a, m) => a + m.size, 0),
    links: live.reduce((a, e) => a + (e.links || []).length, 0),
    checksum: world.checksum(), world, deltas: world.stats().deltas, ms,
  }
}

if (process.argv[1] && process.argv[1].endsWith('ingest.mjs')) {
  const dir = process.argv[2]
  if (!dir) { console.error('用法: node ingest.mjs <目录> [--save 文件]'); process.exit(2) }
  const saveAt = process.argv.indexOf('--save')
  const out = saveAt > 0 ? process.argv[saveAt + 1] : null

  const a = ingest(dir)
  const b = ingest(dir)

  console.log(`${dir}`)
  console.log(`  实体 ${a.entities}  入世界 ${a.added}  被拒 ${a.rejected.length}`)
  console.log(`  链 ${a.links}  悬空 ${a.dangling.length}  撞格 ${a.collided} → 解完 ${a.collisions}`)
  console.log(`  街区 ${a.districts}`)
  console.log(`  块 ${a.chunks}（引用面 ${a.refs}）  delta ${a.deltas}`)
  console.log(`  checksum ${a.checksum}  ${a.ms.toFixed(0)}ms`)
  console.log(`  确定性: ${a.checksum === b.checksum ? '两次相同 ✅' : '两次不同 ❌'}`)
  if (a.rejected.length) {
    console.log('  被拒明细（前 5）:')
    for (const r of a.rejected.slice(0, 5)) console.log(`    ${r.id}  ${r.code}  ${r.msg}`)
  }
  if (out) {
    const r = a.world.save(out)
    console.log(`  存盘 ${out}  ${r.deltas} 条 delta  v${r.version}`)
  }
  process.exit(a.checksum === b.checksum && a.rejected.length === 0 ? 0 : 1)
}
