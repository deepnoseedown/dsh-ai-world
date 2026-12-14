// M31 验收：拓扑判据（声称 vs 实际）。
// 【为什么用假词】结构词属于具体知识体系，插件里不许有。测试用 `形:环/链/树` 这种假词，
//   验的是：谓词算得对、映射只认自己声明的、没声称的不查、坏映射不装懂。
import { buildGraph, onCycle, PREDICATES, parseClaims, checkClaims } from '../topology.mjs'

let pass = 0, fail = 0
const ok = (n, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${n}  ${extra}`) }
  else { fail++; console.log(`  FAIL ${n}  ${extra}`) }
}
const E = (id, tos, tags) => ({ id, type: 'section', tags: tags || [], links: (tos || []).map((to) => ({ to, kind: 'ref' })) })

const SPEC = parseClaims(JSON.stringify({ 轴: '形', 词: { 环: 'cycle', 链: 'chain', 树: 'tree', 孤: 'isolated' } }))

// ---------------------------------------------------------------- [1] 建图
console.log('[1] 建图：出边/入边，悬空目标也算节点')
{
  const g = buildGraph([E('a', ['b']), E('b', ['c']), E('c', [])])
  ok('a 出 1 入 0', g.out.get('a').size === 1 && g.inn.get('a').size === 0)
  ok('b 入 1 出 1', g.inn.get('b').size === 1 && g.out.get('b').size === 1)
  const g2 = buildGraph([E('x', ['ghost'])])
  ok('悬空目标也进图', g2.inn.has('ghost'), [...g2.inn.keys()].join(','))
}

// ---------------------------------------------------------------- [2] 环判定
console.log('[2] onCycle：自环路径 / 环上 / 环外')
{
  const g = buildGraph([E('a', ['b']), E('b', ['c']), E('c', ['a']), E('d', ['a'])])
  ok('a 在环上', onCycle('a', g) === true)
  ok('b 在环上', onCycle('b', g) === true)
  ok('d 不在环上', onCycle('d', g) === false, '（d 指向环，但自己回不来）')
  const g2 = buildGraph([E('p', ['q']), E('q', [])])
  ok('线性链无环', onCycle('p', g2) === false)
}

// ---------------------------------------------------------------- [3] 谓词各自成立
console.log('[3] 谓词：每个配一个该过与不该过的例子')
{
  const linear = buildGraph([E('a', ['b']), E('b', ['c']), E('c', [])])
  ok('chain 过（中间点）', PREDICATES.chain('b', linear).ok === true)
  const fork = buildGraph([E('a', ['b', 'c']), E('b', []), E('c', [])])
  ok('chain 不过（分叉）', PREDICATES.chain('a', fork).ok === false, PREDICATES.chain('a', fork).detail)
  ok('tree 过（一分二）', PREDICATES.tree('a', fork).ok === true)
  const twoParents = buildGraph([E('x', ['z']), E('y', ['z']), E('z', [])])
  ok('tree 不过（两个父）', PREDICATES.tree('z', twoParents).ok === false, PREDICATES.tree('z', twoParents).detail)
  const cyc = buildGraph([E('a', ['b']), E('b', ['a'])])
  ok('cycle 过', PREDICATES.cycle('a', cyc).ok === true)
  ok('acyclic 不过', PREDICATES.acyclic('a', cyc).ok === false)
  ok('isolated 过', PREDICATES.isolated('solo', buildGraph([E('solo', [])])).ok === true)
  ok('hub 过（入 2）', PREDICATES.hub('z', twoParents).ok === true)
}

// ---------------------------------------------------------------- [4] 声称 vs 实际
console.log('[4] checkClaims：只查声称过的，错的点名')
{
  const es = [
    E('a', ['b'], ['形:环']),      // 声称环，实际是链头（a→b→c，走不回 a）→ 违反
    E('b', ['c'], []),             // 没声称
    E('c', [], []),
    E('solo', [], ['形:孤']),      // 声称孤立，确实孤立 → 过
  ]
  const r = checkClaims(es, SPEC)
  ok('只检查了 2 条声称', r.checked === 2, String(r.checked))
  ok('抓到一个违反', r.violated.length === 1, JSON.stringify(r.violated))
  ok('点名了实体与声称词', r.violated[0].id === 'a' && r.violated[0].声称 === '环')
  ok('detail 说人话', /走不回自己/.test(r.violated[0].detail), r.violated[0].detail)
  ok('没声称的不出现在报告里', !r.violated.some((v) => v.id === 'b'))
}

// ---------------------------------------------------------------- [5] 反例：没映射 / 坏映射
console.log('[5] 没有映射 → 不检查；坏映射 → 不装懂')
{
  ok('空映射 → null', parseClaims('') === null)
  ok('轴缺失 → null', parseClaims(JSON.stringify({ 词: { 环: 'cycle' } })) === null)
  ok('谓词不认识 → 整个表作废', parseClaims(JSON.stringify({ 轴: '形', 词: { 环: '随便写的' } })) === null)
  const mixed = parseClaims(JSON.stringify({ 轴: '形', 词: { 环: 'cycle', 怪: 'nope' } }))
  ok('好坏混着 → 只留认识的', mixed && mixed.词.size === 1 && mixed.词.has('环'), JSON.stringify(mixed && [...mixed.词]))
  ok('没映射时 checkClaims 直接放行', checkClaims([E('a', [], ['形:环'])], null).ok === true)
}

// ---------------------------------------------------------------- [6] 确定性
console.log('[6] 同一张图两次检查，结论相同')
{
  const es = [E('a', ['b'], ['形:环']), E('b', ['c'], []), E('c', [])]
  ok('两次一致', JSON.stringify(checkClaims(es, SPEC)) === JSON.stringify(checkClaims(es, SPEC)))
}

console.log(`\n${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
process.exit(0)
