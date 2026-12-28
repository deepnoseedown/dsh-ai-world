// verify-wu-lint.mjs —— wu_lint 的回归台（一条命令验「闸到底开没开」）。
//
// 【为什么要有它】2026-12-12 实测：改完 wu-lint.mjs 与语法表，宿主进程里一点没变——
//   index.js 是静态 `import ... from './wu-lint.mjs'`，没有缓存破，模块一辈子只加载一次。
//   所以「文件改好了」和「闸能用了」是两件事。这个脚本用**独立进程**跑真实现，
//   它跑出来的就是「新进程会看到什么」。宿主重启后，同一命令应当给出同一批 PASS。
//
// 用法：node verify-wu-lint.mjs [--progs <真实程序目录>]
// 判据：①④⑥ ok、②③⑤ 有 1 错、⑦ 有 1 警但 ok；真实程序 0 错 0 警；退出码 0 = 全过。
// 界：只验「表 + 静态规则」，不验解释器行为；判参数上限的依据是 main.c:5725-5738 的 get_arg_index（5 个形参）。

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { lintWuyu } from './wu-lint.mjs'

const argv = process.argv.slice(2)
const pi = argv.indexOf('--progs')
const PROGS = pi >= 0 ? argv[pi + 1] : 'E:\\DeepSeek 工作区\\知识大陆\\progs'

const HEAD = 'pain then\n晶:时(爆,999) then\n'
const 用例 = [
  { 名: '①世界库 2/3/4 参可用', 源: HEAD + 'import 世界库 then\n装常数(2,7) then\n比较归零一(2,3,4) then\n选(4,1,0,5) then\n取位(reg2,100,6) then', 期错: 0 },
  { 名: '②寄存器越界', 源: HEAD + 'sys:console_print(reg99) then', 期错: 1 },
  { 名: '③编造力晶', 源: HEAD + '完全编造的力晶(1,2) then', 期错: 1 },
  { 名: '④5 参 = 上限', 源: HEAD + 'import 世界库 then\n签名4(1,2,3,4,5) then', 期错: 0 },
  { 名: '⑤6 参越界', 源: HEAD + 'import 世界库 then\n装常数(1,2,3,4,5,6) then', 期错: 1 },
  { 名: '⑥sys: 真原语', 源: HEAD + 'sys:sumregs(0,3,4) then\nsys:maxregs(0,3,5) then\nsys:clampreg(4,0,9,6) then', 期错: 0 },
  { 名: '⑦sys: 拼错（警告但不挡）', 源: HEAD + 'sys:sunregs(0,3,4) then', 期错: 0, 期警: 1 },
  { 名: '⑧库文件（内部冒号名）不该按程序量', 源: 'tools:register:\n    pain:need_register then crystal:save(force_defs, name)\n', 期错: 0 },

  // 2026-12-12 第4任：漏 import 会静默跳过（峰锐度场 把 最小 跑成 0）。这两条是那条规则的对照。
  { 名: '⑨漏 import（只 import 世界库 却调 最小）', 源: 'import 世界库\n痛苦 then\n装常数(1,3) then\n最小(1,2,5) then', 期错: 1 },
  { 名: '⑩两库都 import（该无错）', 源: 'import 世界库\nimport 基础库sssss\n痛苦 then\n装常数(1,3) then\n最小(1,2,5) then', 期错: 0 },
]

let fail = 0
let 表 = null
for (const c of 用例) {
  const r = lintWuyu(c.源)
  if (r.表) 表 = r.表   // 库文件那一支提前 return，没有 表 字段
  const ok = r.错误 === c.期错 && (c.期警 === undefined || r.警告 === c.期警) && (c.期错 > 0 ? r.ok === false : true)
  if (!ok) fail += 1
  console.log((ok ? 'PASS ' : 'FAIL ') + c.名 + `  错${r.错误} 警${r.警告}`)
}

// 真实程序：已知能跑的，闸该是安静的
let files = []
try { files = readdirSync(PROGS).filter((f) => /\.wu$/i.test(f)) } catch (e) { console.log('SKIP 真实程序（目录读不到）: ' + PROGS) }
let 真错 = 0
let 真警 = 0
for (const f of files) {
  const r = lintWuyu(readFileSync(join(PROGS, f), 'utf8'))
  真错 += r.错误
  真警 += r.警告
  if (r.错误) console.log(`  真程序报错: ${f}  错${r.错误}`)
}
if (files.length) {
  const ok = 真错 === 0 && 真警 === 0
  if (!ok) fail += 1
  console.log((ok ? 'PASS ' : 'FAIL ') + `真实程序 ${files.length} 个：错${真错} 警${真警}`)
}

console.log('---')
console.log('表 ' + JSON.stringify(表))
console.log(fail === 0 ? 'ALL PASS' : `FAIL ${fail} 项`)
process.exit(fail === 0 ? 0 : 1)
