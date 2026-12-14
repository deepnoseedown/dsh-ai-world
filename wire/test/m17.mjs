// M17 验收：规则对 update 同样生效。
// 【为什么单独测】闸只挡 add 等于没闸：一条坏 links 只要走 update 就能进世界，
//   ref_exists 就变成装饰。`wire_link` 工具正是走 update 写关系的，所以这条必须先锁住。
import { createWorld } from '../world.mjs'

let pass = 0, fail = 0
const ok = (n, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${n}  ${extra}`) }
  else { fail++; console.log(`  FAIL ${n}  ${extra}`) }
}
const E = (id, b, p) => Object.assign({ id, type: 'wall', bbox: b, material: 3, anchored: true, tags: [], links: [] }, p || {})
const box = (x) => [x, 0, 0, 2, 2, 2]

// ---------------------------------------------------------------- [1] update 不许绕过规则
console.log('[1] update 写悬空引用 → 拒，且零副作用')
{
  const w = createWorld()
  w.add(E('a', box(0)))
  const cs0 = w.checksum(), v0 = w.worldVersion(), n0 = w.deltas().length
  const r = w.update('a', { links: [{ to: 'ghost', kind: 'ref' }] })
  ok('指向不存在的实体 → 拒', r.success === false && r.error_code === 'rule_violated', r.error_code)
  ok('violated_constraints 里点名 ref_exists', (r.violated_constraints || []).some((v) => v.check === 'ref_exists'), JSON.stringify(r.violated_constraints))
  ok('零副作用：checksum 不变', w.checksum() === cs0)
  ok('零副作用：版本号不变', w.worldVersion() === v0, `${v0} → ${w.worldVersion()}`)
  ok('零副作用：日志没多一条', w.deltas().length === n0, `${n0} → ${w.deltas().length}`)
  ok('反例：给个明确修法，不是空话', typeof r.suggested_fix === 'string' && r.suggested_fix.length > 0, r.suggested_fix)
}

// ---------------------------------------------------------------- [2] 合法关系必须能写
console.log('[2] 合法关系（目标存在）→ 必须能写进去')
{
  const w = createWorld()
  w.add(E('dst', box(10)))
  w.add(E('src', box(0)))
  const r = w.update('src', { links: [{ to: 'dst', kind: 'derives' }] })
  ok('目标存在 → 写入成功', r.success === true, r.message)
  ok('实体上确实有这条关系', JSON.stringify(w.get('src').links) === JSON.stringify([{ to: 'dst', kind: 'derives' }]))
  ok('delta 里留下 field=links 的记录', w.deltas().some((d) => d.id === 'src' && d.field === 'links'))
  ok('版本号按"字段数+1"推进', w.worldVersion() === 4, '实际 ' + w.worldVersion())   // 2 add + 1 field + 1 version
}

// ---------------------------------------------------------------- [3] 自环
console.log('[3] update 写自环 → 拒')
{
  const w = createWorld()
  w.add(E('x', box(0)))
  const r = w.update('x', { links: [{ to: 'x', kind: 'ref' }] })
  ok('自环 → 拒', r.success === false && (r.violated_constraints || []).some((v) => v.check === 'no_self_link'), r.message)
}

// ---------------------------------------------------------------- [4] bbox 规则也在 update 上
console.log('[4] update 把 bbox 改成退化体积 → 拒')
{
  const w = createWorld()
  w.add(E('y', box(0)))
  const r = w.update('y', { bbox: [0, 0, 0, 0, 2, 2] })
  ok('宽=0 → 拒', r.success === false && (r.violated_constraints || []).some((v) => v.check === 'bbox_sane'), r.message)
  ok('反例：正常 bbox 能改', w.update('y', { bbox: [0, 0, 0, 4, 4, 4] }).success === true)
}

// ---------------------------------------------------------------- [5] 宽松世界仍是造反例用的
console.log('[5] 反例对照：strict:false 的世界允许写（那是它唯一用途）')
{
  const w = createWorld({ strict: false })
  w.add(E('a', box(0)))
  ok('宽松世界能写悬空引用', w.update('a', { links: [{ to: 'ghost', kind: 'ref' }] }).success === true)
  ok('反例：严格世界同一操作必须拒', (() => {
    const s = createWorld(); s.add(E('a', box(0)))
    return s.update('a', { links: [{ to: 'ghost', kind: 'ref' }] }).success === false
  })())
}

console.log(`\n${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
process.exit(0)
