// M4 验收：chunk 口径 —— 确定性、整数、跨块归属、引用不冒充本体
import { CHUNK, chunkOfPoint, chunksOfBbox, mainChunkOf, buildIndex, chunkMembers, unloadChunk } from '../chunk.mjs'

let pass = 0, fail = 0
const ok = (n, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${n}  ${extra}`) }
  else { fail++; console.log(`  FAIL ${n}  ${extra}`) }
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// ---- 1 点在块里 ----
console.log('[1] 坐标 → 块')
ok('原点在 0,0,0', eq(chunkOfPoint(0, 0, 0), [0, 0, 0]))
ok('第 63 格还在 0 号块', eq(chunkOfPoint(63, 0, 0), [0, 0, 0]))
ok('第 64 格进 1 号块', eq(chunkOfPoint(64, 0, 0), [1, 0, 0]))
ok('负数落进 -1 号块（不是 0）', eq(chunkOfPoint(-1, 0, 0), [-1, 0, 0]), JSON.stringify(chunkOfPoint(-1, 0, 0)))
ok('浮点被拒', (() => { try { chunkOfPoint(0.5, 0, 0); return false } catch { return true } })())

// ---- 2 一块刚好不跨界 ----
console.log('[2] 整块边界')
const inOne = [0, 0, 0, CHUNK, CHUNK, CHUNK]
ok(`一个 ${CHUNK}³ 的实体只占 1 块`, chunksOfBbox(inOne).length === 1, chunksOfBbox(inOne).join(' | '))
const spill = [0, 0, 0, CHUNK + 1, CHUNK, CHUNK]
ok('多一格就跨 2 块', chunksOfBbox(spill).length === 2, chunksOfBbox(spill).join(' | '))

// ---- 3 主块 = 最小角所在块 ----
console.log('[3] 跨块实体的归属')
const long = { id: 'long', bbox: [10, 0, 0, 200, 4, 4] }
ok('主块是最小角那块', mainChunkOf(long) === '0,0,0', mainChunkOf(long))
ok('跨 4 块', chunksOfBbox(long.bbox).length === 4, chunksOfBbox(long.bbox).join(' | '))

// ---- 4 索引：本体 vs 引用 ----
console.log('[4] 索引')
const ents = [
  long,
  { id: 'inside', bbox: [5, 0, 5, 4, 4, 4] },
  { id: 'far', bbox: [200, 0, 200, 4, 4, 4] },
  { id: 'gone', bbox: [5, 0, 5, 4, 4, 4], removed: true },
]
const idx = buildIndex(ents)
const c0 = chunkMembers(idx, '0,0,0')
ok('0 号块：long 与 inside 是本体', eq(c0.own, ['inside', 'long']), c0.own.join(','))
const c3 = chunkMembers(idx, '3,0,0')
ok('3 号块只看得见 long 的引用', eq(c3.own, []) && eq(c3.refs, ['long']), JSON.stringify(c3))
ok('墓碑不进索引', !chunkMembers(idx, '0,0,0').own.includes('gone'))
ok('far 不在 0 号块', !c0.own.includes('far') && !c0.refs.includes('far'))

// ---- 5 卸载语义 ----
console.log('[5] 卸载一块')
const u = unloadChunk(idx, '3,0,0')
ok('卸载处没有本体', u.own.length === 0)
ok('但记得这里引用着 long（本体在别处）', eq(u.refsAt, ['long']))

// ---- 6 确定性 ----
console.log('[6] 同输入两次 → 逐字节相同')
const a = JSON.stringify([...buildIndex(ents).main.entries()].map(([k, v]) => [k, [...v].sort()]))
const b = JSON.stringify([...buildIndex(ents).main.entries()].map(([k, v]) => [k, [...v].sort()]))
ok('两次索引相同', a === b)
const rev = JSON.stringify([...buildIndex([...ents].reverse()).main.entries()].map(([k, v]) => [k, [...v].sort()]))
ok('输入顺序反转，索引仍然相同', rev === a)

console.log(`\n${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
process.exit(0)
