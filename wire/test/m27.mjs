// M27 验收：「夺回」——把世界改回某个 seq（07 §十一·补 3）。
// 【为什么单独测】这是第一个"往回改"的写入口，最容易出三种事故：
//   ① 把日志回滚掉（改历史字节 ⟹ 重放 checksum 立刻不符）
//   ② 删实体时留下悬空引用（补偿自己造坏数据）
//   ③ 对已删实体硬做"复活"（没有写入口，硬做就是半截）
//   三条各配一个判据，外加"退到当前版本 = 什么都不写"。
import { createWorld } from '../world.mjs'
import { runAll } from '../checkers.mjs'
import { planRevert, applyRevert } from '../revert.mjs'

let pass = 0, fail = 0
const ok = (n, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${n}  ${extra}`) }
  else { fail++; console.log(`  FAIL ${n}  ${extra}`) }
}
const E = (id, x, p) => Object.assign({ id, type: 'wall', bbox: [x, 0, 0, 2, 2, 2], material: 3, anchored: true, tags: [], links: [] }, p || {})

// ---------------------------------------------------------------- [1] 改字段后退回去
console.log('[1] 改了标签 → 退回到改之前 → 标签回来')
{
  const w = createWorld()
  w.add(E('a', 0, { tags: ['旧'] }))
  const mark = w.worldVersion()
  w.update('a', { tags: ['新'] })
  ok('先确认改了', JSON.stringify(w.get('a').tags) === JSON.stringify(['新']))
  const r = applyRevert(w, mark)
  ok('退回成功', r.ok === true, JSON.stringify(r.error || r.note))
  ok('标签真的回来了', JSON.stringify(w.get('a').tags) === JSON.stringify(['旧']), JSON.stringify(w.get('a').tags))
  ok('是追加不是回滚：版本只涨不跌', w.worldVersion() > mark, `${mark} → ${w.worldVersion()}`)
  ok('六闸干净', runAll(w).violated.length === 0, JSON.stringify(runAll(w).violated.slice(0, 2)))
}

// ---------------------------------------------------------------- [2] 退回去要能删掉后加的
console.log('[2] 后加的实体 → 退回后变成墓碑')
{
  const w = createWorld()
  w.add(E('stay', 0))
  const mark = w.worldVersion()
  w.add(E('later', 20))
  ok('先确认加了', w.all().length === 2)
  const r = applyRevert(w, mark)
  ok('退回成功', r.ok === true)
  ok('世界只剩原来那个', w.all().length === 1, String(w.all().length))
  ok('后加的是墓碑（资产不消失）', w.get('later') && w.get('later').removed === true)
  ok('六闸干净', runAll(w).violated.length === 0)
}

// ---------------------------------------------------------------- [3] 删了实体后退回去 → 明说做不到
console.log('[3] 想复活墓碑 → blocked，且不硬做半截')
{
  const w = createWorld()
  w.add(E('gone', 0))
  const mark = w.worldVersion()
  w.remove('gone')
  const p = planRevert(w, mark)
  ok('计划里点名 blocked', p.blocked.length === 1 && p.blocked[0].id === 'gone', JSON.stringify(p.blocked))
  ok('没有偷偷塞一条 add', p.ops.every((o) => o.op !== 'add'), JSON.stringify(p.ops))
  const r = applyRevert(w, mark)
  ok('退回仍然"成功"（其余部分照退）', r.ok === true, JSON.stringify(r.error || ''))
  ok('墓碑还在，没被硬复活', w.get('gone').removed === true)
}

// ---------------------------------------------------------------- [4] 删实体时摘掉引用
console.log('[4] 退回到"某个实体还不存在"的时刻：指向它的链要被摘掉')
{
  const w = createWorld()
  w.add(E('base', 0))
  const mark = w.worldVersion()
  w.add(E('newbie', 20))
  w.update('base', { links: [{ to: 'newbie', kind: 'ref' }] })
  const r = applyRevert(w, mark)
  ok('退回成功', r.ok === true, JSON.stringify(r.error || ''))
  ok('base 的链被摘了', (w.get('base').links || []).length === 0, JSON.stringify(w.get('base').links))
  ok('摘掉引用有账', r.摘掉引用.some((x) => x.id === 'base'), JSON.stringify(r.摘掉引用))
  ok('没有悬空引用（六闸）', runAll(w).violated.length === 0, JSON.stringify(runAll(w).violated.slice(0, 2)))
}

// ---------------------------------------------------------------- [5] 退到当前版本 = 不写
console.log('[5] 已经就是那个状态 → 一个字都不写')
{
  const w = createWorld()
  w.add(E('a', 0))
  const v = w.worldVersion(), cs = w.checksum(), n = w.deltas().length
  const r = applyRevert(w, v)
  ok('返回 ok 且 applied=0', r.ok === true && r.applied === 0, JSON.stringify(r.note))
  ok('版本/checksum/日志都没动', w.worldVersion() === v && w.checksum() === cs && w.deltas().length === n)
}

// ---------------------------------------------------------------- [6] 反例：目标 seq 非法
console.log('[6] 反例：负数 / 超过末条')
{
  const w = createWorld()
  w.add(E('a', 0))
  ok('负数 → 拒', planRevert(w, -1).ok === false)
  const r = applyRevert(w, 9999)   // 超过当前 = 等价于当前，replayTo 会夹到末尾
  ok('超过末尾 → 当作当前，不写', r.ok === true && r.applied === 0, JSON.stringify(r.note || r.applied))
}

// ---------------------------------------------------------------- [7] 确定性
console.log('[7] 同一世界退两次，结果一样（第二次是无操作）')
{
  const w = createWorld()
  w.add(E('a', 0, { tags: ['旧'] }))
  const mark = w.worldVersion()
  w.update('a', { tags: ['新'] })
  const r1 = applyRevert(w, mark)
  const cs1 = w.checksum()
  const r2 = applyRevert(w, mark)
  ok('第二次 applied=0', r2.applied === 0, JSON.stringify(r2.note))
  ok('checksum 不变', w.checksum() === cs1)
  ok('第一次确实改了', r1.applied > 0)
}

console.log(`\n${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
process.exit(0)
