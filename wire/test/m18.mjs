// M18 验收：单条实体的改 / 删（交接单 #3）。
// 【为什么单独测】这是工具层第一次有「改一条」和「删一条」的入口：
//   之前只有 wire_place（整片重摆）和 wire_link（只加关系）。
//   删尤其危险 —— 它会让别人的 links 悬空，而悬空关系比没有关系更糟。
import { createWorld } from '../world.mjs'
import { runAll } from '../checkers.mjs'
import { resolveEntityId, referrersOf, editEntity, removeEntity } from '../edit-ops.mjs'

let pass = 0, fail = 0
const ok = (n, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${n}  ${extra}`) }
  else { fail++; console.log(`  FAIL ${n}  ${extra}`) }
}
const E = (id, b, p) => Object.assign({ id, type: 'wall', bbox: b, material: 3, anchored: true, tags: [], links: [] }, p || {})
const box = (x) => [x, 0, 0, 2, 2, 2]

// ---------------------------------------------------------------- [1] 寻址
console.log('[1] 寻址：id 优先，标签原文次之，歧义不替人挑')
{
  const w = createWorld()
  w.add(E('a', box(0), { tags: ['甲'] }))
  w.add(E('b', box(4), { tags: ['乙'] }))
  ok('id 命中', resolveEntityId(w, 'a').ok && resolveEntityId(w, 'a').by === 'id')
  const r = resolveEntityId(w, '乙')
  ok('标签命中', r.ok && r.id === 'b' && r.by === 'tag', JSON.stringify(r))
  ok('找不到 → 明说', resolveEntityId(w, '没有这个').error === 'not-found')
  ok('空串 → 拒', resolveEntityId(w, '   ').ok === false)
  w.add(E('c', box(8), { tags: ['乙'] }))
  const amb = resolveEntityId(w, '乙')
  ok('同名标签 → 歧义，不替人挑', amb.ok === false && amb.error === 'ambiguous' && amb.candidates.length === 2, JSON.stringify(amb.candidates))
  ok('墓碑不算存活：删掉 a 后按 id 找不到', (() => { w.remove('a'); return resolveEntityId(w, 'a').ok === false })())
}

// ---------------------------------------------------------------- [2] 改
console.log('[2] 改：走 update，留痕，规则照跑')
{
  const w = createWorld()
  w.add(E('s', box(0), { tags: ['旧'] }))
  const v0 = w.worldVersion()
  const r = editEntity(w, { id: 's', patch: { tags: ['新', '甲'] } })
  ok('改标签成功', r.ok === true && r.改了[0] === 'tags', JSON.stringify(r))
  ok('实体上确实变了', JSON.stringify(w.get('s').tags) === JSON.stringify(['新', '甲']))
  ok('版本号推进', w.worldVersion() === v0 + 2, `${v0} → ${w.worldVersion()}`)
  ok('日志留下 tags 那条', w.deltas().some((d) => d.id === 's' && d.field === 'tags'))
  ok('按标签旧名已经找不到（改名了）', resolveEntityId(w, '旧').ok === false)

  const roV = w.get('s').version
  const ro = editEntity(w, { id: 's', patch: { version: 9 } })
  ok('只读字段 → 拒', ro.ok === false && ro.error === 'readonly_field', ro.error)
  ok('只读拒绝零副作用', w.get('s').version === roV, `${roV} → ${w.get('s').version}`)

  const bad = editEntity(w, { id: 's', patch: { links: [{ to: 'ghost', kind: 'ref' }] } })
  ok('改出悬空引用 → 拒', bad.ok === false && bad.violated.some((v) => v.check === 'ref_exists'), bad.error)
  ok('反例：指向存在的实体 → 放过', (() => {
    w.add(E('t', box(20)))
    return editEntity(w, { id: 's', patch: { links: [{ to: 't', kind: 'derives' }] } }).ok === true
  })())
  ok('空 patch → 拒（不白涨版本）', editEntity(w, { id: 's', patch: {} }).error === 'empty-patch')
}

// ---------------------------------------------------------------- [3] 删：叶子
console.log('[3] 删叶子：墓碑，不真删')
{
  const w = createWorld()
  w.add(E('leaf', box(0)))
  const r = removeEntity(w, { id: 'leaf' })
  ok('删除成功', r.ok === true && r.墓碑 === true, JSON.stringify(r))
  ok('按 id 还能查到墓碑（资产不消失）', w.get('leaf') && w.get('leaf').removed === true)
  ok('存活集里没有它', w.all().every((e) => e.id !== 'leaf'))
  ok('六闸仍然干净', runAll(w).violated.length === 0, JSON.stringify(runAll(w).violated))
}

// ---------------------------------------------------------------- [4] 删被引用的：默认拒
console.log('[4] 删被引用的：默认拒，并点名谁指向它')
{
  const w = createWorld()
  w.add(E('boss', box(10)))
  w.add(E('dep', box(0), { links: [{ to: 'boss', kind: 'ref' }] }))
  ok('referrersOf 找得到', JSON.stringify(referrersOf(w, 'boss')) === JSON.stringify(['dep']))
  const v0 = w.worldVersion(), cs0 = w.checksum()
  const r = removeEntity(w, { id: 'boss' })
  ok('被引用 → 拒', r.ok === false && r.error === 'referenced', r.message)
  ok('点名了引用方', JSON.stringify(r.被引用) === JSON.stringify(['dep']))
  ok('零副作用：版本/checksum 不变', w.worldVersion() === v0 && w.checksum() === cs0)
  ok('实体还在', w.get('boss') && !w.get('boss').removed)
}

// ---------------------------------------------------------------- [5] force：连带清引用
console.log('[5] force:true → 先清引用，再删；世界仍然过闸')
{
  const w = createWorld()
  w.add(E('keep', box(30)))
  w.add(E('boss', box(10)))
  w.add(E('dep', box(0), { links: [{ to: 'boss', kind: 'ref' }, { to: 'keep', kind: 'ref' }] }))
  const r = removeEntity(w, { id: 'boss', force: true })
  ok('强行删除成功', r.ok === true, JSON.stringify(r))
  ok('清掉了一条引用', JSON.stringify(r.清掉引用) === JSON.stringify(['dep']))
  ok('dep 的 links 只剩另一条', JSON.stringify(w.get('dep').links) === JSON.stringify([{ to: 'keep', kind: 'ref' }]))
  ok('boss 是墓碑', w.get('boss').removed === true)
  ok('六闸干净（没有悬空引用）', runAll(w).violated.length === 0, JSON.stringify(runAll(w).violated))
}

// ---------------------------------------------------------------- [6] 清不掉的引用：整体不删
console.log('[6] 引用方会因此变成「悬空且孤立」→ 拒，且什么都不发生')
{
  const w = createWorld()
  w.add(E('boss', box(10)))
  // dep 不接地、只靠这条链活着 —— 拆掉链它就违反 anchored 规则
  w.add({ id: 'dep', type: 'section', bbox: [0, 4, 0, 2, 2, 2], material: 3, anchored: false, links: [{ to: 'boss', kind: 'ref' }] })
  const v0 = w.worldVersion(), cs0 = w.checksum()
  const r = removeEntity(w, { id: 'boss', force: true })
  ok('清不掉 → 拒', r.ok === false && r.error === 'unlink-failed', r.message)
  ok('点名是哪一条清不掉', r.from === 'dep')
  ok('整体没发生：版本/checksum 不变', w.worldVersion() === v0 && w.checksum() === cs0)
  ok('本体还在（没留半截）', w.get('boss') && !w.get('boss').removed)
  ok('引用还在', (w.get('dep').links || []).length === 1)
}

// ---------------------------------------------------------------- [7] 确定性
console.log('[7] 同样两条命令，两个世界得出同一个 checksum')
{
  const build = () => {
    const w = createWorld()
    w.add(E('a', box(0), { tags: ['x'] }))
    w.add(E('b', box(4)))
    editEntity(w, { id: 'a', patch: { tags: ['y'] } })
    removeEntity(w, { id: 'b' })
    return w
  }
  const w1 = build(), w2 = build()
  ok('两次 checksum 相同', w1.checksum() === w2.checksum(), w1.checksum() + ' vs ' + w2.checksum())
  ok('改完仍然过闸', runAll(w1).violated.length === 0)
}

console.log(`\n${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
process.exit(0)
