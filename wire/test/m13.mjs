// M13 验收：L3 四条规则（anchored / ref_exists / no_self_link / bbox_sane）。
// 判据：每条规则都必须「拒该拒的」且「放该放的」。只有"必拒"没有"必放"的规则，
//      最后会变成一面挡风墙——什么都拦，等于没闸（假警报比不报警更糟）。
// 另外两条结构性判据：规则全跑不短路；严格/宽松是**世界级**开关，不是 add 的随手参数。
import { createWorld } from '../world.mjs'

let pass = 0, fail = 0
const ok = (n, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${n}  ${extra}`) }
  else { fail++; console.log(`  FAIL ${n}  ${extra}`) }
}

// 一条"干净"的实体：贴地、无链、体积为正
const base = (id, patch = {}) => Object.assign(
  { id, type: 'wall', bbox: [0, 0, 0, 2, 2, 2], material: 3, anchored: true, tags: [], links: [] },
  patch,
)
const W = (patch) => createWorld(patch)
const rejects = (r, rule) => !r.success
  && Array.isArray(r.violated_constraints)
  && r.violated_constraints.some((v) => v.check === rule)

// ---------------------------------------------------------------- [1] anchored
console.log('[1] anchored：悬空且孤立 → 拒；有连接或贴地 → 放')
{
  const w = W()
  const a = w.add({ ...base('wing'), anchored: false, bbox: [0, 5, 0, 2, 2, 2] })
  ok('不接地 + 无 links + anchored:false → 拒', rejects(a, 'anchored'), a.message)
  ok('拒的时候给出可执行修法', typeof a.suggested_fix === 'string' && a.suggested_fix.includes('接地'), a.suggested_fix)
  ok('拒的时候零副作用：世界仍是空的', w.stats().entities === 0 && w.worldVersion() === 0)

  // 反例①：不接地但有连接 → 必须放行（挑檐靠横向支撑）
  const w2 = W()
  w2.add(base('pillar'))
  const b = w2.add({ ...base('canopy'), anchored: false, bbox: [0, 5, 0, 2, 2, 2], links: [{ to: 'pillar', kind: 'support' }] })
  ok('反例：不接地但有 links → 放行', b.success === true, b.message)

  // 反例②：anchored:false 但贴地 → 必须放行
  const c = W().add({ ...base('slab'), anchored: false })
  ok('反例：贴地（y=0）→ 放行', c.success === true, c.message)
}

// ---------------------------------------------------------------- [2] ref_exists
console.log('[2] ref_exists：应连而实断 → 拒；目标在（或本批会有）→ 放')
{
  const w = W()
  const a = w.add(base('orphan', { links: [{ to: 'ghost', kind: 'ref' }] }))
  ok('links 指向不存在的实体 → 拒', rejects(a, 'ref_exists'), a.message)
  ok('错误码是 rule_violated', a.error_code === 'rule_violated', a.error_code)
  ok('修法说的是"先 add 目标"，不是一句空话',
    a.suggested_fix.includes('目标'), a.suggested_fix)

  // 反例①：目标先存在 → 放行
  const w2 = W()
  w2.add(base('target'))
  const b = w2.add(base('source', { links: [{ to: 'target', kind: 'ref' }] }))
  ok('反例：目标已存在 → 放行', b.success === true, b.message)

  // 反例②：批量前向引用（pending 里有）→ 放行
  const w3 = W()
  const pending = new Set(['later'])
  const c = w3.add(base('early', { links: [{ to: 'later', kind: 'ref' }] }), { pending })
  ok('反例：pending 里有目标（批量前向引用）→ 放行', c.success === true, c.message)

  // 反例③：pending 里没有 → 必须拒（证明 pending 不是万能通行证）
  const d = W().add(base('early2', { links: [{ to: 'nowhere', kind: 'ref' }] }), { pending })
  ok('反例：pending 里没有目标 → 仍然拒', rejects(d, 'ref_exists'), d.message)

  // edit 批量：后加的实体被前面的引用，整批必须成功
  const w4 = W()
  const batch = w4.edit([
    { op: 'add', ...base('first', { links: [{ to: 'second', kind: 'ref' }] }) },
    { op: 'add', ...base('second') },
  ])
  ok('edit 批量里的前向引用 → 整批成功', batch.success === true && w4.stats().entities === 2, batch.message)
}

// ---------------------------------------------------------------- [3] no_self_link
console.log('[3] no_self_link：自环不是接口')
{
  const a = W().add(base('loop', { links: [{ to: 'loop', kind: 'ref' }] }))
  ok('指向自己 → 拒', rejects(a, 'no_self_link'), a.message)
  ok('反例：指向别人 → 放行', (() => {
    const w = W(); w.add(base('other'))
    return w.add(base('me', { links: [{ to: 'other', kind: 'ref' }] })).success
  })())
}

// ---------------------------------------------------------------- [4] bbox_sane
console.log('[4] bbox_sane：退化体积不算实体')
{
  ok('宽 = 0 → 拒', rejects(W().add(base('flat', { bbox: [0, 0, 0, 0, 2, 2] })), 'bbox_sane'))
  ok('高 < 0 → 拒', rejects(W().add(base('neg', { bbox: [0, 0, 0, 2, -1, 2] })), 'bbox_sane'))
  ok('反例：最小合法体积 1×1×1 → 放行', W().add(base('cell', { bbox: [0, 0, 0, 1, 1, 1] })).success === true)
  ok('反例：正常体积 → 放行', W().add(base('box')).success === true)
}

// ---------------------------------------------------------------- [5] 严格 / 宽松
console.log('[5] 严格是默认；宽松必须自己承认，而且不是 add 的参数')
{
  ok('默认世界是严格的', W().isStrict() === true)
  const loose = W({ strict: false })
  ok('strict:false 的世界自报不严格', loose.isStrict() === false)
  const r = loose.add(base('dirty', { links: [{ to: 'ghost', kind: 'ref' }] }))
  ok('宽松世界能造出违反（这是它唯一用途）', r.success === true, r.message)
  ok('反例：同一实体在严格世界必须被拒',
    W().add(base('dirty', { links: [{ to: 'ghost', kind: 'ref' }] })).success === false)
  ok('反例：add 没有 force/strict 这种随手可开的参数',
    W().add(base('x'), { force: true, strict: false }).success === true)   // 只认 pending
}

// ---------------------------------------------------------------- [6] 全跑不短路
console.log('[6] 一次违反两条：两条都要报出来（不短路）')
{
  const r = W().add(base('multi', { bbox: [0, 0, 0, 0, 2, 2], links: [{ to: 'ghost', kind: 'ref' }] }))
  const names = (r.violated_constraints || []).map((v) => v.check)
  ok('同时报 ref_exists 和 bbox_sane', names.includes('ref_exists') && names.includes('bbox_sane'), names.join(','))
  ok('violated_constraints 里每条都带 detail', (r.violated_constraints || []).every((v) => typeof v.detail === 'string' && v.detail.length > 0))
  ok('修法按第一条违反的规则给（不是通用句）', r.suggested_fix.includes('bbox') || r.suggested_fix.includes('目标'), r.suggested_fix)
}

console.log(`\n${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
process.exit(0)
