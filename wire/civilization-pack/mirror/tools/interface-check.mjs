#!/usr/bin/env node
// 接口体检器 —— 认知接口学·Domain实测卷 的通用版
// 用法: node tools/interface-check.mjs [--root <世界目录>] [--json]
// 输入: <root>/progs/*.wu 与 <root>/cases/*.cases
// 三个接口(可改定义): A 有外部用例文件 | B 程序头有 # 用例 | C 程序头有 # 来源
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const args = process.argv.slice(2)
let root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let json = false
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--root') root = path.resolve(args[++i])
  else if (args[i] === '--json') json = true
}
const progsDir = path.join(root, 'progs')
const casesDir = path.join(root, 'cases')
const wu = fs.readdirSync(progsDir).filter((f) => f.endsWith('.wu'))
const caseSet = new Set(
  fs.readdirSync(casesDir).filter((f) => f.endsWith('.cases')).map((f) => f.replace(/\.cases$/, '')),
)

const items = []
for (const f of wu) {
  const base = f.replace(/\.wu$/, '')
  const text = fs.readFileSync(path.join(progsDir, f), 'utf8')
  const A = caseSet.has(base)
  const B = /^#\s*用例[:：]/m.test(text)
  const C = /^#\s*来源[:：]/m.test(text)
  const U = A || B || C
  items.push({ base, grp: base.split(/[_·]/)[0], A, B, C, U })
}
const N = items.length
const count = (fn) => items.filter(fn).length
const A = count((x) => x.A)
const B = count((x) => x.B)
const C = count((x) => x.C)
const AB = count((x) => x.A && x.B)
const AC = count((x) => x.A && x.C)
const BC = count((x) => x.B && x.C)
const ABC = count((x) => x.A && x.B && x.C)
const union = count((x) => x.U)
const none = N - union
const pm = (u) => (N ? Math.floor((u * 1000) / N) : 0)
const blind = items.filter((x) => !x.U).map((x) => x.base)
const groups = new Map()
for (const it of items) {
  const g = groups.get(it.grp) || { n: 0, u: 0 }
  g.n++
  if (it.U) g.u++
  groups.set(it.grp, g)
}
const blindGroups = [...groups.entries()]
  .filter(([, g]) => g.n > g.u)
  .map(([name, g]) => ({ name, n: g.n, blind: g.n - g.u }))

const out = {
  root,
  N,
  interfaces: {
    A: { name: '外部用例文件', n: A, cov: pm(A) },
    B: { name: '程序头内源用例', n: B, cov: pm(B) },
    C: { name: '程序头来源标注', n: C, cov: pm(C) },
  },
  inter: { AB, AC, BC, ABC },
  union: { u: union, cov: pm(union), blind: none },
  blind,
  blindGroups,
}
if (json) {
  console.log(JSON.stringify(out, null, 2))
} else {
  console.log(`N=${N}`)
  console.log(`A 外部用例=${A} (${pm(A)}‰)  B 内源用例=${B} (${pm(B)}‰)  C 来源标注=${C} (${pm(C)}‰)`)
  console.log(`交集: AB=${AB} AC=${AC} BC=${BC} ABC=${ABC}`)
  console.log(`并集 U_s=${union} (${pm(union)}‰)  盲区 B=${none}`)
  const bigBlind = blindGroups.filter((g) => g.n >= 3)
  console.log(`有盲区组(n>=3): ${bigBlind.map((g) => `${g.name}(n=${g.n},blind=${g.blind})`).join('、') || '无（盲区都是单件组）'}`)
  console.log(`盲区名单: ${blind.join('、')}`)
}
