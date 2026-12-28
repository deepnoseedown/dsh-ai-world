// M22 验收：并发写入口 —— 版本号 CAS（07 §十·补三）。
// 【为什么单独测】单进程顺序执行会把这个洞完全盖住：两个会话各自 read 到第 1 版，
//   后写的那个把先写的覆盖掉，而且**没有任何一处会报错**。
//   这份只锁三件事：
//   ① 版本对得上 → 正常放行（不能因为加了 CAS 就把正常路径卡死）
//   ② 版本对不上 → 拒，且零副作用（冲突自己不许改坏世界）
//   ③ 不给 expectVersion → 老行为一个字都不变（单写者的路径不受影响）
import { createWorld } from '../world.mjs'
import { runAll } from '../checkers.mjs'

let pass = 0, fail = 0
const ok = (n, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${n}  ${extra}`) }
  else { fail++; console.log(`  FAIL ${n}  ${extra}`) }
}
const E = (id, x, p) => Object.assign({ id, type: 'wall', bbox: [x, 0, 0, 2, 2, 2], material: 3, anchored: true, tags: [], links: [] }, p || {})

// ---------------------------------------------------------------- [1] 版本对得上 → 放行
console.log('[1] expectVersion 正确 → 照常写')
{
  const w = createWorld()
  w.add(E('a', 0))
  const v = w.get('a').version
  const r = w.update('a', { tags: ['甲'] }, { expectVersion: v })
  ok('放行', r.success === true, JSON.stringify(r.error_code || r.message))
  ok('版本推进 1', w.get('a').version === v + 1, `${v} → ${w.get('a').version}`)
}

// ---------------------------------------------------------------- [2] 版本对不上 → 拒且零副作用
console.log('[2] expectVersion 过期 → 拒，世界一个字没动')
{
  const w = createWorld()
  w.add(E('a', 0))
  const stale = w.get('a').version         // 读到第 1 版
  w.update('a', { tags: ['别人先改了'] })   // 另一路把它改成第 2 版
  const cs0 = w.checksum(), v0 = w.worldVersion(), n0 = w.deltas().length
  const r = w.update('a', { tags: ['我按第 1 版改'] }, { expectVersion: stale })
  ok('拒', r.success === false && r.error_code === 'conflict', r.error_code)
  ok('说清了是第几版 vs 第几版', /第 1 版.*第 2 版|1.*2/.test(r.message), r.message)
  ok('带回当前版本号', r.version_now === 2 && r.version_expected === 1, JSON.stringify({ now: r.version_now, exp: r.version_expected }))
  ok('给了可执行的修法', typeof r.suggested_fix === 'string' && r.suggested_fix.includes('get('), r.suggested_fix)
  ok('零副作用：checksum', w.checksum() === cs0)
  ok('零副作用：版本号', w.worldVersion() === v0)
  ok('零副作用：日志条数', w.deltas().length === n0)
  ok('内容还是别人的', JSON.stringify(w.get('a').tags) === JSON.stringify(['别人先改了']))
}

// ---------------------------------------------------------------- [3] 不给 expectVersion → 老行为
console.log('[3] 不传 expectVersion → 行为和以前一模一样（单写者不受影响）')
{
  const w = createWorld()
  w.add(E('a', 0))
  w.update('a', { tags: ['一次'] })
  const r = w.update('a', { tags: ['两次'] })
  ok('照常放行', r.success === true)
  ok('m17 那套规则照跑', w.update('a', { links: [{ to: 'ghost', kind: 'ref' }] }).error_code === 'rule_violated')
}

// ---------------------------------------------------------------- [4] remove 也有 CAS
console.log('[4] 删也认版本：删的不是它看见的那条 → 拒')
{
  const w = createWorld()
  w.add(E('a', 0))
  const stale = w.get('a').version
  w.update('a', { tags: ['改过'] })
  const r = w.remove('a', { expectVersion: stale })
  ok('拒', r.success === false && r.error_code === 'conflict', r.error_code)
  ok('实体还活着', w.get('a') && !w.get('a').removed)
  ok('版本对得上才能删', w.remove('a', { expectVersion: w.get('a').version }).success === true)
}

// ---------------------------------------------------------------- [5] 批量：一条冲突 → 整批回滚
console.log('[5] edit 批次里一条冲突 → 整批不动')
{
  const w = createWorld()
  w.add(E('a', 0)); w.add(E('b', 4))
  const vA = w.get('a').version
  w.update('b', { tags: ['b2'] })          // 让 b 的版本前移
  const cs0 = w.checksum(), v0 = w.worldVersion()
  const r = w.edit([
    { op: 'update', id: 'a', patch: { tags: ['x'] }, expectVersion: vA },     // 这条合法
    { op: 'update', id: 'b', patch: { tags: ['y'] }, expectVersion: 1 },      // 这条过期
  ])
  ok('整批失败', r.success === false && r.error_code === 'conflict', r.error_code || r.message)
  ok('回滚到批次起点', w.checksum() === cs0 && w.worldVersion() === v0)
  ok('合法的 a 也没落地', JSON.stringify(w.get('a').tags) === JSON.stringify([]), JSON.stringify(w.get('a').tags))
  ok('六闸干净', runAll(w).violated.length === 0)
}

// ---------------------------------------------------------------- [6] 并发场景复现
console.log('[6] 两个"会话"各读到同一版：后写者被挡住，而不是覆盖')
{
  const w = createWorld()
  w.add(E('k', 0))
  const seenByA = w.get('k').version
  const seenByB = w.get('k').version
  const ra = w.update('k', { tags: ['A'] }, { expectVersion: seenByA })
  const rb = w.update('k', { tags: ['B'] }, { expectVersion: seenByB })
  ok('A 成功', ra.success === true)
  ok('B 被挡（它读到的是旧版）', rb.success === false && rb.error_code === 'conflict')
  ok('世界留的是 A 的改动，不是"最后一次覆盖"', JSON.stringify(w.get('k').tags) === JSON.stringify(['A']))
  ok('反例：B 重新读一次就能写', w.update('k', { tags: ['B'] }, { expectVersion: w.get('k').version }).success === true)
}

console.log(`\n${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
process.exit(0)
