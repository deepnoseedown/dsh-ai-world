// M23 验收：跨块引用与两跳解析（边界引用）。
// 【为什么单独测】"引用能不能解析"和"引用对不对"是两件事，混在一起就查不出问题：
//   卸载一块之后，指向它的引用必须仍然解析得到（本体还在持久表里，只是看不见）；
//   而删掉本体之后，同一条引用必须变成 missing —— 这才是真断口。
//   两条判据都在这份里，各自配一个反例。
import { createWorld } from '../world.mjs'
import { runAll } from '../checkers.mjs'
import { mainChunkOf } from '../chunk.mjs'
import { externalDeps, resolveDeps } from '../deps.mjs'
import { unloadChunks, reloadChunks } from '../unload.mjs'

let pass = 0, fail = 0
const ok = (n, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${n}  ${extra}`) }
  else { fail++; console.log(`  FAIL ${n}  ${extra}`) }
}
const E = (id, x, p) => Object.assign({ id, type: 'wall', bbox: [x, 0, 0, 2, 2, 2], material: 3, anchored: true, tags: [], links: [] }, p || {})

// A 块（x=0）里的 a 指向 B 块（x=128）里的 b
const build = () => {
  const w = createWorld({ anchorEvery: 64 })
  w.add(E('b', 128))
  w.add(E('a', 0, { links: [{ to: 'b', kind: 'derives' }] }))
  w.add(E('c', 6))                       // 同块，不构成边界引用
  return w
}
const keyOf = (w, id) => mainChunkOf(w.get(id))

// ---------------------------------------------------------------- [1] 跨块引用能被列出来
console.log('[1] 本块实体指向别块 → externalDeps 列出来')
{
  const w = build()
  const kA = keyOf(w, 'a')
  const kB = keyOf(w, 'b')
  ok('两个实体确实不在同一块', kA !== kB, `${kA} vs ${kB}`)
  const d = externalDeps(w, kA)
  ok('ok', d.ok === true)
  ok('只列出一条外部引用', d.deps.length === 1, JSON.stringify(d.deps))
  ok('列的是 b', d.deps[0].id === 'b')
  ok('记下了"谁指向它"', JSON.stringify(d.deps[0].来自) === JSON.stringify(['a']))
  ok('记下了关系类型', JSON.stringify(d.deps[0].kind) === JSON.stringify(['derives']))
  ok('同块引用不进清单（反例）', d.deps.every((x) => x.id !== 'c'))
}

// ---------------------------------------------------------------- [2] 两跳解析：状态正确
console.log('[2] 两跳：存在 → external；查不到 → missing')
{
  const w = build()
  const kA = keyOf(w, 'a')
  const r = resolveDeps(w, kA)
  ok('ok', r.ok === true)
  ok('b 解析成 external', r.deps[0].状态 === 'external', r.deps[0].状态)
  ok('第二跳给出了 owner 块', r.deps[0].owner === keyOf(w, 'b'), `${r.deps[0].owner}`)
  ok('没有悬空', r.悬空.length === 0)

  // 反例：目标被删成墓碑
  w.remove('b')
  const r2 = resolveDeps(w, kA)
  ok('删掉目标后 → missing', r2.deps[0].状态 === 'missing', r2.deps[0].状态)
  ok('悬空清单点名 b', JSON.stringify(r2.悬空) === JSON.stringify(['b']))
}

// ---------------------------------------------------------------- [3] 卸载不改解析结果
console.log('[3] 卸载别块：可见性变了，两跳解析结果不变（本体还在）')
{
  const w = build()
  const kA = keyOf(w, 'a')
  const kB = keyOf(w, 'b')
  const before = resolveDeps(w, kA)
  unloadChunks(w, [kB])
  const after = resolveDeps(w, kA)
  ok('b 仍然解析得到（不是悬空）', after.deps[0].状态 === 'external', after.deps[0].状态)
  ok('状态与卸载前一致', JSON.stringify(before.deps) === JSON.stringify(after.deps))
  ok('反例：b 确实已经不可见了', w.list().every((e) => e.id !== 'b'))
  ok('六闸干净（卸载不算断链）', runAll(w).violated.length === 0)
}

// ---------------------------------------------------------------- [4] 重载时顺手对引用
console.log('[4] 重载：快照对得上，且顺手报出悬空引用')
{
  const w = build()
  const kB = keyOf(w, 'b')
  const un = unloadChunks(w, [kB])
  const re = reloadChunks(w, [kB], un.快照)
  ok('重载成功', re.ok === true)
  ok('快照没有不符', re.不符.length === 0)
  ok('没有悬空引用', re.悬空.length === 0, JSON.stringify(re.悬空))

  // 反例：卸载期间把目标删了（另一路写入），重载必须报出来
  const un2 = unloadChunks(w, [kB])
  w.remove('b')
  const re2 = reloadChunks(w, [keyOf(w, 'a')], un2.快照)
  ok('重载 A 块时报悬空', re2.悬空.length === 1 && re2.悬空[0].ids.includes('b'), JSON.stringify(re2.悬空))
}

// ---------------------------------------------------------------- [5] 不存在的块
console.log('[5] 不存在的块 → 拒，并给出可用块')
{
  const w = build()
  const r = externalDeps(w, '99,99,99')
  ok('拒', r.ok === false && r.error === 'unknown-chunk')
  ok('给出可用块', Array.isArray(r.可用) && r.可用.length === 2, JSON.stringify(r.可用))
}

// ---------------------------------------------------------------- [6] 确定性
console.log('[6] 同一世界两次解析，逐字节相同')
{
  const w = build()
  const kA = keyOf(w, 'a')
  ok('两次一致', JSON.stringify(resolveDeps(w, kA)) === JSON.stringify(resolveDeps(w, kA)))
}

console.log(`\n${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
process.exit(0)
