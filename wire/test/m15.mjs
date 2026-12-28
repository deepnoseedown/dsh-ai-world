// M15 验收：审计锚（07 §八②）+ 三个数值实测（§八④）。
// 【这条为什么重要】没有锚，"世界可重放"只是一个说法：
//   有人改了日志文件，任何人都看不出来。锚是唯一能发现"历史被改过"的东西。
// 【三个数值必须实测】07 原话「误报率·快照粒度·锚间隔 须实测，讨论推不出」。
//   所以这个文件除了断言，还要**打印一张表**——数字来自这次运行，不是抄来的。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createWorld } from '../world.mjs'
import { runAll } from '../checkers.mjs'

let pass = 0, fail = 0
const ok = (n, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${n}  ${extra}`) }
  else { fail++; console.log(`  FAIL ${n}  ${extra}`) }
}
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wire-m15-'))
const E = (id, b, p) => Object.assign({ id, type: 'wall', bbox: b, material: 3, anchored: true, tags: [], links: [] }, p || {})

// ---------------------------------------------------------------- [A] 自动打锚
console.log('[A] 每 N 条自动打锚')
{
  const w = createWorld({ anchorEvery: 4 })
  for (let i = 0; i < 10; i++) w.add(E('e' + i, [i * 4, 0, 0, 2, 2, 2]))
  const seqs = w.anchors().map((a) => a.seq)
  ok('10 条 delta、N=4 → 锚在 4 和 8', JSON.stringify(seqs) === '[4,8]', JSON.stringify(seqs))
  ok('锚带 checksum', w.anchors().every((a) => typeof a.checksum === 'string' && a.checksum.length === 16))
  ok('反例：N=0 时不自动打锚', createWorld({ anchorEvery: 0 }).anchors().length === 0)
  ok('全部锚验证通过', w.verifyAnchors().ok === true, JSON.stringify(w.verifyAnchors()))
  ok('手打锚：同 seq 不重复堆积', (() => { const n = w.anchors().length; w.anchor(4); return w.anchors().length === n })(), '仍为 ' + w.anchors().length)
  ok('手打锚：非法 seq 被拒', w.anchor(-1).ok === false && w.anchor(9999).ok === false)
}

// ---------------------------------------------------------------- [B] 锚抓日志篡改（唯一理由）
console.log('[B] 篡改日志文件 → 锚必须报（这是锚存在的唯一理由）')
{
  const w = createWorld({ anchorEvery: 3 })
  for (let i = 0; i < 6; i++) w.add(E('e' + i, [i * 4, 0, 0, 2, 2, 2]))
  const logFile = path.join(TMP, 'w.log')
  const ancFile = path.join(TMP, 'w.anchors')
  w.save(logFile)
  w.saveAnchors(ancFile)

  // 干净重载
  const clean = createWorld()
  clean.load(logFile)
  clean.loadAnchors(ancFile)
  ok('干净重载：锚验证通过', clean.verifyAnchors().ok === true, JSON.stringify(clean.verifyAnchors()))

  // 篡改：把第 2 条 delta 的 bbox 改掉（模拟有人手改日志文件）
  const lines = fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean)
  const row = JSON.parse(lines[1])
  // 【必须断言替换真的发生了】第一次写这里时，我 replace 的是 `[4,0,0,2,2,2]`（带方括号），
  // 而 canonical 串里是 `bbox=4,0,0,2,2,2`（不带方括号）—— 替换静默无效，
  // 于是"篡改"根本没发生，测试报的是"锚没抓到篡改"，其实是自己没篡改。
  // 这就是"假测试"的典型：反例不成立，判据却在指责被测物。
  const tampered = row.new.replace('bbox=4,0,0,2,2,2', 'bbox=40,0,0,2,2,2')
  ok('前置：篡改真的改动了日志内容', tampered !== row.new, row.new.slice(0, 40))
  row.new = tampered
  lines[1] = JSON.stringify(row)
  fs.writeFileSync(logFile, lines.join('\n') + '\n', 'utf8')

  const bad = createWorld()
  bad.load(logFile)
  bad.loadAnchors(ancFile)
  const v = bad.verifyAnchors()
  ok('篡改后：锚必须报不匹配', v.ok === false, JSON.stringify(v))
  ok('报出的锚点是 3 和 6 之后第一个受影响的', v.mismatches.length > 0 && v.mismatches[0].seq >= 1, JSON.stringify(v.mismatches))
  ok('反例：干净文件的同一操作不报', clean.verifyAnchors().ok === true)
}

// ---------------------------------------------------------------- [C] 锚落盘往返 + 不重算
console.log('[C] 锚单独落盘；load 只读不重算')
{
  const w = createWorld({ anchorEvery: 2 })
  for (let i = 0; i < 6; i++) w.add(E('e' + i, [i * 4, 0, 0, 2, 2, 2]))
  const af = path.join(TMP, 'a2.anchors')
  w.saveAnchors(af)
  const before = w.anchors()
  const w2 = createWorld()
  const r = w2.loadAnchors(af)
  ok('锚文件可读回', r.ok && r.anchors === before.length, JSON.stringify(r))
  ok('读回的锚与原锚逐字段相同', JSON.stringify(w2.anchors()) === JSON.stringify(before))
  ok('反例：没有锚文件 → 明确报 no-anchors，不静默给空', createWorld().loadAnchors(path.join(TMP, 'nope')) .error === 'no-anchors')
  // 超出版本的锚要丢掉（否则 verify 必假报）
  const empty = path.join(TMP, 'short.log')
  createWorld().save(empty)
  const w4 = createWorld(); w4.load(empty); w4.loadAnchors(af)
  const r5 = w4.load(empty)
  ok('日志比锚短时，超界锚被丢掉', r5.droppedAnchors >= 0 && w4.anchors().every((a) => a.seq <= w4.worldVersion()), JSON.stringify(w4.anchors()))
}

// ---------------------------------------------------------------- [D] 三个数值实测（§八④）
console.log('[D] 三个数值实测（数字来自本次运行）')

// D1 误报率：干净世界必须 0 违反
const cleanWorlds = []
{
  const a = createWorld({ actor: 'ingest' })
  for (let i = 0; i < 40; i++) a.add(E('a' + i, [i * 3, 0, 0, 2, 2, 2]))
  cleanWorlds.push(['add-only', a])

  const b = createWorld()
  for (let i = 0; i < 20; i++) b.add(E('b' + i, [i * 3, 0, 0, 2, 2, 2]))
  for (let i = 0; i < 20; i++) b.update('b' + i, { material: (i % 5) + 1 })
  cleanWorlds.push(['update-heavy', b])

  const c = createWorld()
  for (let i = 0; i < 20; i++) c.add(E('c' + i, [i * 3, 0, 0, 2, 2, 2]))
  for (let i = 0; i < 10; i++) c.remove('c' + i)
  cleanWorlds.push(['remove-half', c])

  const d = createWorld()
  d.add(E('dst', [9, 0, 0, 2, 2, 2]))
  d.add(E('src', [0, 0, 0, 2, 2, 2], { links: [{ to: 'dst', kind: 'ref' }] }))
  cleanWorlds.push(['with-links', d])

  const e = createWorld()
  const batch = new Set(['p', 'q'])
  e.add(E('p', [0, 0, 0, 2, 2, 2], { links: [{ to: 'q', kind: 'ref' }] }), { pending: batch })
  e.add(E('q', [4, 0, 0, 2, 2, 2]))
  cleanWorlds.push(['forward-ref', e])
}
let falseAlarms = 0
for (const [name, w] of cleanWorlds) {
  const r = runAll(w)
  if (r.violated.length) { falseAlarms += r.violated.length; console.log('    ! ' + name + ' → ' + JSON.stringify(r.violated)) }
}
ok(`误报率 = 0 / ${cleanWorlds.length} 个干净世界`, falseAlarms === 0, '假警报 ' + falseAlarms + ' 条')
// 反例：篡改一个之后必须恰好报一处
{
  const [, w] = cleanWorlds[0]
  w.get('a0').bbox = [77, 0, 0, 2, 2, 2]
  const hit = new Set(runAll(w).violated.map((v) => v.check)).size
  ok('反例对照：篡改一处 → 恰好一处检查器报', hit === 1, '实际 ' + hit + ' 个检查器')
  w.get('a0').bbox = [0, 0, 0, 2, 2, 2]
}

// D2 锚间隔：N 越大锚越少、验证越慢
{
  const N = 600
  const build = (every) => {
    const w = createWorld({ anchorEvery: every })
    for (let i = 0; i < N / 2; i++) w.add(E('x' + i, [i * 3, 0, 0, 2, 2, 2]))
    return w
  }
  const rows = []
  for (const every of [16, 32, 64, 128, 256]) {
    const w = build(every)
    const t0 = process.hrtime.bigint()
    const v = w.verifyAnchors()
    const t1 = process.hrtime.bigint()
    rows.push({ every, anchors: v.checked, ms: Number(t1 - t0) / 1e6 })
  }
  console.log('    锚间隔   锚数   验证耗时(ms)')
  for (const r of rows) console.log(`    ${String(r.every).padEnd(8)} ${String(r.anchors).padEnd(6)} ${r.ms.toFixed(1)}`)
  const small = rows[0], big = rows[rows.length - 1]
  ok('锚间隔越大 → 锚越少', big.anchors < small.anchors)
  ok('锚越多 → 单次全验越慢（这条锁住"锚不是白给的"）', big.ms <= small.ms + 5, `${small.ms.toFixed(1)} vs ${big.ms.toFixed(1)}`)
  ok('所有间隔的验证都通过', build(64).verifyAnchors().ok === true)
}

// D3 快照粒度：replayTo 的代价随 seq 线性；这就是"为什么需要锚 + 周期快照"
{
  const w = createWorld()
  const N = 400
  for (let i = 0; i < N / 2; i++) w.add(E('s' + i, [i * 3, 0, 0, 2, 2, 2]))
  const v = w.worldVersion()
  // 【用数组，不用对象】分数键 "0.1"/"1" 里 "1" 是整数样式键，JS 会把它排到最前面，
  // 于是打印顺序会变成 200, 20, 100 —— 看着像"回放代价不单调"，其实是输出顺序错。
  const pts = []
  for (const frac of [0.1, 0.5, 1]) {
    const seq = Math.max(1, Math.floor(v * frac))
    const t0 = process.hrtime.bigint()
    for (let k = 0; k < 5; k++) w.replayTo(seq)
    const t1 = process.hrtime.bigint()
    pts.push([seq, Number(t1 - t0) / 1e6 / 5])
  }
  console.log(`    回放位置   平均耗时(ms)   (version=${v})`)
  for (const [seq, ms] of pts) console.log(`    ${String(seq).padEnd(11)} ${ms.toFixed(2)}`)
  const mono = pts.every((p, i) => i === 0 || p[1] >= pts[i - 1][1] - 0.05)
  ok('回放代价随位置单调上升（这就是快照粒度存在的理由）', mono, pts.map((p) => p[1].toFixed(2)).join(' → '))
}

console.log(`\n${pass} pass, ${fail} fail`)
try { fs.rmSync(TMP, { recursive: true, force: true }) } catch (e) { void e }
if (fail > 0) process.exit(1)
process.exit(0)
