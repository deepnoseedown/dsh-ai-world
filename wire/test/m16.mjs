// M16 验收：无界增长淘汰（07 §八③「折数据不折锚」）。
// 判据：压缩只许改变**存储量**，不许改变**世界**。
//   ⟹ 压缩前后 checksum 必须逐字节相同；版本号不变；六检查器不许多报一条。
//   ⟹ 锚一个都不许删；早于基底的锚标成 sealed（数据没了，不可复验），不许报成 mismatch。
//   ⟹ 回不到基底之前时必须明说（compacted），不许悄悄给一个半截状态。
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
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wire-m16-'))
const E = (id, b) => ({ id, type: 'wall', bbox: b, material: 3, anchored: true, tags: [], links: [] })

const build = (n, anchorEvery) => {
  const w = createWorld({ anchorEvery })
  for (let i = 0; i < n; i++) w.add(E('e' + i, [i * 3, 0, 0, 2, 2, 2]))
  return w
}

// ---------------------------------------------------------------- [A] 压缩不改世界
console.log('[A] 压缩只改存储量，不改世界')
{
  const w = build(24, 6)
  const cs = w.checksum(), v = w.worldVersion(), n = w.deltas().length
  const r = w.compact({ keepFrom: n / 2 })
  ok('压缩成功', r.ok === true, JSON.stringify(r))
  ok('checksum 逐字节不变', w.checksum() === cs, `${cs} → ${w.checksum()}`)
  ok('版本号不变（seq 不倒流）', w.worldVersion() === v, `${v} → ${w.worldVersion()}`)
  ok('delta 条数下降', w.deltas().length < n, `${n} → ${w.deltas().length}`)
  ok('实体一个都没少', w.all().length === 24, '实际 ' + w.all().length)
  ok('六检查器不许新报一条', runAll(w).violated.length === 0, JSON.stringify(runAll(w).violated))
}

// ---------------------------------------------------------------- [B] 回放的边界
console.log('[B] 压缩后：能回到基底之后，回不到之前（且必须明说）')
{
  const w = build(20, 5)
  const cs = w.checksum()
  w.compact({ keepFrom: 10 })
  ok('回放到基底处可用', w.replayTo(10).ok === true, JSON.stringify(w.replayTo(10)).slice(0, 60))
  // 【这里我第一版写错了】压缩发生在 version=20 的世界，基底在 10 ——
  //   10 之后还有 10 条 delta，所以"回到 10"当然不等于"当前"。
  //   正确的期望：回到末条 == 当前；回到基底 == 那时（且不等于当前）。
  ok('回放到末条 == 当前', w.replayTo(20).checksum === cs)
  ok('回放到基底 != 当前（基底之后还有 delta）', w.replayTo(10).checksum !== cs)
  ok('回放到基底 == 锚在 10 的记录', w.replayTo(10).checksum === w.anchors().find((a) => a.seq === 10).checksum)
  const early = w.replayTo(3)
  ok('回放到基底之前 → 明确报 compacted', early.ok === false && early.error === 'compacted', JSON.stringify(early))
  ok('报错里带 floor（下次至少回到哪里）', early.floor === 10, 'floor=' + early.floor)
  ok('反例：基底之后的位置不许报错', w.replayTo(15).ok === true)
}

// ---------------------------------------------------------------- [C] 折数据不折锚
console.log('[C] 锚一个都不许删；早于基底的标 sealed，不许报 mismatch')
{
  const w = build(30, 5)                       // 锚在 5,10,15,20,25,30
  const before = w.anchors().length
  const r = w.compact({ keepFrom: 12 })
  ok('锚数不变', w.anchors().length === before, `${before} → ${w.anchors().length}`)
  ok('压缩结果里报告了封存锚数', r.封存锚 === 2, '实际 ' + r.封存锚)   // 5 和 10
  const v = w.verifyAnchors()
  ok('verify 不把封存锚算成 mismatch', v.ok === true && v.mismatches.length === 0, JSON.stringify(v))
  ok('verify 报出 sealed 数', v.sealed === 2, JSON.stringify(v))
  ok('可验的锚仍在验', v.checked === before - 2, JSON.stringify(v))
}

// ---------------------------------------------------------------- [D] 落盘往返
console.log('[D] 压缩后落盘 → 读回 → 世界必须一模一样')
{
  const w = build(18, 6)
  w.compact({ keepFrom: 9 })
  const cs = w.checksum()
  const f = path.join(TMP, 'c.log')
  const s = w.save(f)
  ok('save 报告基底 seq', s.base === 9, JSON.stringify(s))
  const text = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean)
  ok('文件第一行是基底行', JSON.parse(text[0]).__base === true, text[0].slice(0, 40))
  const w2 = createWorld()
  const l = w2.load(f)
  ok('load 认出基底', l.base === 9, JSON.stringify(l))
  ok('读回后 checksum 相同', w2.checksum() === cs, `${cs} vs ${w2.checksum()}`)
  ok('读回后六检查器仍全过', runAll(w2).violated.length === 0, JSON.stringify(runAll(w2).violated))
  ok('读回后仍不能回到基底之前', w2.replayTo(1).error === 'compacted')
}

// ---------------------------------------------------------------- [E] 淘汰的实际数字
console.log('[E] 淘汰量实测（数字来自这次运行）')
{
  // 【纯 add 日志】每条 add 都存一整串 canonical，基底也是一整串 —— 压缩几乎不省。
  //   这不是 bug，是 compaction 的真实性质：它压的是"同一实体反复改动"的重复，
  //   不是"实体数量"。所以下面把两种情况分开量。
  const measure = (label, w, keep) => {
    const before = JSON.stringify(w.exportLog()).length
    const beforeN = w.deltas().length
    const r = w.compact({ keep })
    const after = JSON.stringify(w.exportLog()).length
    console.log(`    ${label}：delta ${beforeN} → ${w.deltas().length} 条，日志 ${(before / 1024).toFixed(1)} → ${(after / 1024).toFixed(1)} KB（折叠 ${r.折叠} 条）`)
    return { before, after, beforeN }
  }

  const addHeavy = build(300, 64)
  const a = measure('纯 add（每实体只 add 一次）', addHeavy, 40)
  ok('纯 add 日志：压缩收益有限（如实记录，不假装省很多）', a.after > a.before * 0.4, `${(a.before / 1024).toFixed(1)} → ${(a.after / 1024).toFixed(1)} KB`)
  ok('纯 add：仍无假警报', runAll(addHeavy).violated.length === 0, JSON.stringify(runAll(addHeavy).violated))

  // 【反复改动】这才是 compaction 的主场
  const updHeavy = createWorld({ anchorEvery: 64 })
  for (let i = 0; i < 20; i++) updHeavy.add(E('u' + i, [i * 3, 0, 0, 2, 2, 2]))
  for (let k = 0; k < 15; k++) for (let i = 0; i < 20; i++) updHeavy.update('u' + i, { material: (k % 8) + 1 })
  const u = measure('update 密集（20 实体 × 15 轮）', updHeavy, 40)
  ok('update 密集日志：压缩显著（< 四成）', u.after < u.before * 0.4, `${(u.before / 1024).toFixed(1)} → ${(u.after / 1024).toFixed(1)} KB`)
  ok('实体数不受影响', updHeavy.all().length === 20)
  ok('压缩后六检查器仍全过', runAll(updHeavy).violated.length === 0, JSON.stringify(runAll(updHeavy).violated))
}

// ---------------------------------------------------------------- [F] 反例：压缩后篡改锚之后的日志，仍要被抓
console.log('[F] 反例：压缩之后改日志，基底之后的锚仍然抓得到')
{
  const w = build(20, 5)
  w.compact({ keepFrom: 10 })
  const f = path.join(TMP, 't.log')
  const af = path.join(TMP, 't.anchors')
  w.save(f); w.saveAnchors(af)

  const lines = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean)
  // 找一条基底之后的 add，改它的 canonical
  let idx = -1
  for (let i = 0; i < lines.length; i++) {
    const row = JSON.parse(lines[i])
    if (!row.__base && row.act === 'add') { idx = i; break }
  }
  ok('前置：找到基底之后的 add 行', idx > 0, 'idx=' + idx)
  const row = JSON.parse(lines[idx])
  const tampered = row.new.replace('bbox=30,0,0,2,2,2', 'bbox=31,0,0,2,2,2')
  ok('前置：篡改真的改动了内容', tampered !== row.new, row.new.slice(0, 50))
  row.new = tampered
  lines[idx] = JSON.stringify(row)
  fs.writeFileSync(f, lines.join('\n') + '\n', 'utf8')

  const bad = createWorld()
  bad.load(f); bad.loadAnchors(af)
  const v = bad.verifyAnchors()
  ok('锚抓到篡改', v.ok === false, JSON.stringify(v).slice(0, 120))
}

console.log(`\n${pass} pass, ${fail} fail`)
try { fs.rmSync(TMP, { recursive: true, force: true }) } catch (e) { void e }
if (fail > 0) process.exit(1)
process.exit(0)
