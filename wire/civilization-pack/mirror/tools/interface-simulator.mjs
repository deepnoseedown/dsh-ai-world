#!/usr/bin/env node
// 接口扩容推演机 v0 —— 认知接口学·覆盖增量/盲区定理 的决策模型
// 用法:
//   node tools/interface-simulator.mjs --n 496 --u 472 --cand "补用例A:1:0,补用例B:1:0"
//   node tools/interface-simulator.mjs --n 496 --u 472 --cand-file cand.json [--by-ratio]
// 候选: {name, d=候选域大小, o=与当前已覆盖的重叠, cost?=成本(可选)}
// 模型: a=d-o(>=0)；按 a (或 a/cost) 降序逐步加；U_s+=a；B=N-U_s；覆盖‰=floor(U_s*1000/N)
// 边界: 候选两两重叠未知 => 这是上界推演；实际每加一个后须重测 o，a 会变小。
import fs from 'node:fs'

const args = process.argv.slice(2)
let N = null, u0 = null, cands = null, byRatio = false
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--n') N = Number(args[++i])
  else if (args[i] === '--u') u0 = Number(args[++i])
  else if (args[i] === '--cand') cands = args[++i]
  else if (args[i] === '--cand-file') cands = JSON.parse(fs.readFileSync(args[++i], 'utf8'))
  else if (args[i] === '--by-ratio') byRatio = true
}
if (!N || u0 == null || !cands) {
  console.error('用法: node tools/interface-simulator.mjs --n <W大小> --u <当前覆盖> --cand "name:d:o[:cost],..."')
  process.exit(1)
}
const list = typeof cands === 'string'
  ? cands.split(',').map((s) => {
      const [name, d, o, cost] = s.trim().split(':')
      return { name, d: Number(d), o: Number(o), cost: cost ? Number(cost) : undefined }
    })
  : cands.map((x) => ({ name: x.name, d: Number(x.d), o: Number(x.o), cost: x.cost != null ? Number(x.cost) : undefined }))

const pm = (u) => (N ? Math.floor((u * 1000) / N) : 0)
let uCur = Math.min(u0, N)
const steps = []
let remaining = list.slice()
let k = 0
while (remaining.length) {
  for (const c of remaining) c.a = Math.max(0, c.d - c.o)
  const score = (c) => (byRatio && c.cost > 0 ? c.a / c.cost : c.a)
  remaining.sort((a, b) => score(b) - score(a) || b.a - a.a)
  const c = remaining.shift()
  const before = uCur
  uCur = Math.min(N, uCur + c.a)
  k++
  steps.push({ step: k, name: c.name, d: c.d, o: c.o, a: c.a, gain: uCur - before, U_s: uCur, B: N - uCur, cov: pm(uCur), cost: c.cost ?? null })
  if (uCur >= N) break
}
console.log(`N=${N}  U0=${u0}  B0=${N - u0}  cov0=${pm(u0)}‰  候选=${list.length}`)
console.log('step | 候选 | a=d-o | 加入后U_s | B | 覆盖‰ | 成本')
for (const s of steps) console.log(`${s.step} | ${s.name} | ${s.a} | ${s.U_s} | ${s.B} | ${s.cov} | ${s.cost ?? ''}`)
const last = steps[steps.length - 1] || { U_s: uCur, B: N - uCur, cov: pm(uCur) }
console.log(`上界结果: U_s=${last.U_s}  B=${last.B}  cov=${last.cov}‰  (用了 ${steps.length}/${list.length} 个候选)`)
if (last.B > 0) console.log(`还差 ${last.B} 点没盖满：候选不够或 a=0`)
console.log('边界: 候选两两重叠未知 → 这是上界；实际每加一个后须重测 o 并重算。')
