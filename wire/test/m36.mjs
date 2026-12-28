// M36：world.edit 的成败字段是 success，不是 ok。
// 判 ok 会漏：失败时 success===false 且 ok===undefined，拒写分支成死代码。
// 谁把判据改回 ok，第一组断言就红。
import { createWorld } from '../world.mjs'

let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ok   ${n}  ${x}`) } else { fail++; console.log(`  FAIL ${n}  ${x}`) } }

const mk = (id, x, z) => ({ id, type: 'doc', bbox: [x, 0, z, 1, 1, 1], material: 1, anchored: true, tags: [], links: [] })

const W = createWorld({})
W.add(mk('a', 0, 0))

console.log('[1] 必然被拒：坐标给小数')
const bad = W.edit([{ op: 'update', id: 'a', patch: { bbox: [0, 0, 0, 3.5, 1, 1] } }])
ok('success === false', bad.success === false)
ok('没有 ok 字段', bad.ok === undefined)
ok('旧判据抓不到', (bad.ok === false) === false)
ok('新判据抓得到', (bad.success !== true) === true)

console.log('[2] 失败时字段齐')
ok('error_code', typeof bad.error_code === 'string' && bad.error_code.length > 0, bad.error_code)
ok('message', typeof bad.message === 'string' && bad.message.length > 0)
ok('violated_constraints', Array.isArray(bad.violated_constraints))
ok('suggested_fix 存在', 'suggested_fix' in bad)
ok('无 violated/blocked 旧名', bad.violated === undefined && bad.blocked === undefined)

console.log('[3] 被拒的不许落地')
ok('bbox 没被改成 3.5', W.get('a').bbox[3] === 1)
ok('成功路径仍是 success', W.edit([{ op: 'update', id: 'a', patch: { bbox: [0, 0, 0, 2, 1, 1] } }]).success === true)

console.log('[4] 整批回滚')
const beforeVer = W.worldVersion()
const mixed = W.edit([
  { op: 'update', id: 'a', patch: { bbox: [0, 0, 0, 5, 1, 1] } },
  { op: 'update', id: 'a', patch: { bbox: [0, 0, 0, 9.5, 1, 1] } },
])
ok('整批 success === false', mixed.success === false)
ok('版本没动', W.worldVersion() === beforeVer)
ok('第一条也被撤回', W.get('a').bbox[3] === 2)

console.log(`\n${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
process.exit(0)
