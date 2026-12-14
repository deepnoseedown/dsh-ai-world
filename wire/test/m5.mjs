// M5 验收：布局解冲突必须"撞格归零 + 结果与输入顺序无关"
import { resolveLayout, countCollisions } from '../layout.mjs'

let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ok   ${n}  ${x}`) } else { fail++; console.log(`  FAIL ${n}  ${x}`) } }
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b)

const mk = (id, x, z) => ({ id, type: 'doc', bbox: [x, 0, z, 1, 1, 1], material: 1, anchored: true, tags: [], links: [] })

console.log('[1] 不撞格时不动')
const clean = [mk('a', 0, 0), mk('b', 5, 5)]
ok('原样返回', eq(resolveLayout(clean).map((e) => e.bbox[0]), [0, 5]))

console.log('[2] 撞格必须解开')
const clash = [mk('a', 3, 7), mk('b', 3, 7), mk('c', 3, 7)]
const fixed = resolveLayout(clash)
ok('冲突归零', countCollisions(fixed) === 0, '剩余 ' + countCollisions(fixed))
ok('三个实体位置互不相同', new Set(fixed.map((e) => e.bbox.slice(0, 3).join(','))).size === 3)
ok('整数格', fixed.every((e) => e.bbox.every(Number.isInteger)))

console.log('[3] 结果与输入顺序无关')
const shuffled = [...clash].reverse()
ok('反转输入，输出逐字节相同', JSON.stringify(resolveLayout(shuffled)) === JSON.stringify(fixed))

console.log('[4] 规模：3000 个哈希落点全挤在 100×100 里')
const many = []
for (let i = 0; i < 3000; i++) many.push(mk('e' + String(i).padStart(4, '0'), i % 100, Math.floor(i / 100) % 100))
const t0 = Date.now()
const big = resolveLayout(many)
const ms = Date.now() - t0
ok('冲突归零', countCollisions(big) === 0)
ok('耗时 < 500ms', ms < 500, ms + 'ms')
ok('确定性', JSON.stringify(resolveLayout([...many].reverse())) === JSON.stringify(big))

console.log('[5] 不改其他字段')
const one = resolveLayout([mk('z', 1, 1)])[0]
ok('id/material/anchored 没动', one.id === 'z' && one.material === 1 && one.anchored === true)

console.log(`\n${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
process.exit(0)
