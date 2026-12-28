// M25 验收：suggested_fix 的序由「违反依赖图」拓扑序给出（07 §三 L84–88）。
// 【这份测试当场推翻了两个凭想象画的依赖边】
//   最初以为"拆掉 links 会让实体变孤立 → 新触发 anchored"，于是画了 ref_exists→anchored。
//   实际上 anchored 的放行条件之一就是 links 非空，而两条 link 规则只在 links 非空时才违反
//   —— 它们与 anchored **互斥**，不可能同时出现。所以真边只有一条：bbox_sane 是前置。
//   留下来的判据：① 有边的按边排；② 没边的不假称因果（只按声明序，确定性）；
//   ③ 报出来的是一串可执行步骤，不是"或…或…"。
import { createWorld } from '../world.mjs'

let pass = 0, fail = 0
const ok = (n, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${n}  ${extra}`) }
  else { fail++; console.log(`  FAIL ${n}  ${extra}`) }
}
const fixOf = (r) => (r && r.suggested_fix) || ''

// ---------------------------------------------------------------- [1] 真边：bbox_sane 永远最先
console.log('[1] 体积退化 + 两条 link 违反 → bbox_sane 排第一')
{
  const w = createWorld()
  // bbox 宽=0（bbox_sane）；links 同时含自环（no_self_link）与悬空目标（ref_exists）
  const r = w.add({
    id: 'x', type: 'section', bbox: [0, 4, 0, 0, 2, 2], material: 3, anchored: false,
    links: [{ to: 'x', kind: 'ref' }, { to: 'ghost', kind: 'ref' }],
  })
  ok('被拒', r.success === false && r.error_code === 'rule_violated')
  const checks = r.violated_constraints.map((v) => v.check)
  ok('三处都报了（不短路）', ['bbox_sane', 'ref_exists', 'no_self_link'].every((k) => checks.includes(k)), checks.join(','))
  const fix = fixOf(r)
  ok('bbox_sane 排第一', /先修 bbox_sane/.test(fix), fix.slice(0, 70))
  ok('后面还有步骤', /再修 /.test(fix), fix.slice(0, 130))
  ok('只有真边才解释因果', /没处落/.test(fix), fix.slice(-30))
}

// ---------------------------------------------------------------- [2] 并列：不许假称因果
console.log('[2] 两条 link 规则并列 → 按声明序，且不解释"先修谁"')
{
  const w = createWorld()
  const r = w.add({
    id: 'y', type: 'wall', bbox: [0, 0, 0, 2, 2, 2], material: 3, anchored: true,
    links: [{ to: 'y', kind: 'ref' }, { to: 'ghost', kind: 'ref' }],
  })
  const fix = fixOf(r)
  ok('两处都报了', r.violated_constraints.length === 2, r.violated_constraints.map((v) => v.check).join(','))
  ok('按声明序：ref_exists 在前', fix.indexOf('ref_exists') < fix.indexOf('no_self_link'), fix.slice(0, 100))
  ok('不说"没处落"（那是 bbox_sane 的理由）', !/没处落/.test(fix), fix.slice(-30))
  ok('确定：同输入两次同输出', (() => {
    const w2 = createWorld()
    const r2 = w2.add({ id: 'y', type: 'wall', bbox: [0, 0, 0, 2, 2, 2], material: 3, anchored: true, links: [{ to: 'y', kind: 'ref' }, { to: 'ghost', kind: 'ref' }] })
    return fixOf(r2) === fix
  })())
}

// ---------------------------------------------------------------- [3] 单处：不多说
console.log('[3] 只有一处违反 → 直接给那一条，不报表')
{
  const w = createWorld()
  const r = w.add({ id: 'solo', type: 'wall', bbox: [0, 9, 0, 2, 2, 2], material: 3, anchored: false })
  ok('被拒', r.success === false)
  const fix = fixOf(r)
  ok('不含"先修/再修"', !/先修|再修/.test(fix), fix)
  ok('给的是可执行动作', /anchored:true|接地|links/.test(fix), fix)
}

// ---------------------------------------------------------------- [4] 反例：干净实体
console.log('[4] 反例：能放行的不许出现修法')
{
  const w = createWorld()
  const r = w.add({ id: 'ok1', type: 'wall', bbox: [0, 0, 0, 2, 2, 2], material: 3, anchored: true })
  ok('放行', r.success === true)
  ok('suggested_fix 为空', r.suggested_fix === null || r.suggested_fix === undefined, String(r.suggested_fix))
}

// ---------------------------------------------------------------- [5] 序真的改变结果
console.log('[5] 按序修：先补目标，再放进来 → 通')
{
  const w = createWorld()
  const only = w.add({ id: 'p', type: 'section', bbox: [0, 0, 0, 2, 2, 2], material: 3, anchored: true, links: [{ to: 'ghost', kind: 'ref' }] })
  ok('先放引用方 → 被 ref_exists 拒', only.success === false && only.violated_constraints.some((v) => v.check === 'ref_exists'))
  w.add({ id: 'ghost', type: 'wall', bbox: [10, 0, 0, 2, 2, 2], material: 3, anchored: true })
  const done = w.add({ id: 'p2', type: 'section', bbox: [0, 0, 0, 2, 2, 2], material: 3, anchored: true, links: [{ to: 'ghost', kind: 'ref' }] })
  ok('按序补完 → 通过', done.success === true, done.message)
}

// ---------------------------------------------------------------- [6] update 走同一套
console.log('[6] update 的 suggested_fix 用同一张图（不是两条路径）')
{
  const w = createWorld()
  w.add({ id: 'u', type: 'wall', bbox: [0, 0, 0, 2, 2, 2], material: 3, anchored: true })
  const r = w.update('u', { bbox: [0, 0, 0, 0, 2, 2], links: [{ to: 'u', kind: 'ref' }, { to: 'ghost', kind: 'ref' }] })
  ok('被拒', r.success === false)
  ok('bbox_sane 在前', /先修 bbox_sane/.test(fixOf(r)), fixOf(r).slice(0, 70))
}

console.log(`\n${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
process.exit(0)
