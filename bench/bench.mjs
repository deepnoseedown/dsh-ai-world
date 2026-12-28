// 对拍台：跨语言参照（JS）× 手工边界组 × 真解释器。
// 用法：node bench.mjs 秩场 众数场 …   （不给名字＝跑 cases.json 里全部）
// 判据：一致率、以及**不一致的那几组**（那才是产出，比率只是摘要）。
// 反例落 _tmp/对拍/反例.jsonl，不进世界（世界已经 900+ 实体，反例往里塞必成垃圾）。

import { readFileSync, writeFileSync, appendFileSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { 参照 } from './refs.mjs'

const 根 = process.env.DSH_BENCH_ROOT || 'E:/DeepSeek 工作区'
const PROGS = 根 + '/知识大陆/progs'
const QIYUAN = 'D:/bianyiqi/qiyuan.exe'
const 反例文件 = 根 + '/_tmp/对拍/反例.jsonl'

const cases = JSON.parse(readFileSync(import.meta.dirname + '/cases.json', 'utf8').replace(/^\uFEFF/, ''))
const 要跑 = process.argv.slice(2).filter((x) => !x.startsWith('-'))
const 名单 = 要跑.length ? 要跑 : Object.keys(cases).filter((k) => k !== '说明')

// 把一个 .wu 程序变成「给定 5 元组输入就跑一次、把 reg8 打出来」的可执行文件。
function 造源(文件, 入, 邻数覆盖) {
  const 原文 = readFileSync(文件, 'utf8')
  const 行 = 原文.split(/\r?\n/)
  const imports = 行.filter((l) => /^\s*import\s/.test(l))
  const 体 = 行.filter((l) => !/^\s*#/.test(l) && !/^\s*import\s/.test(l) && l.trim())
  const 头 = 体.findIndex((l) => /^\s*痛苦\s+then\s*$/.test(l))
  const 前半 = 体.slice(0, 头 + 1)
  const 后半 = 体.slice(头 + 1)
  // run 语义的前置：程序头写了 `# 邻数: regN` → 铺 regN=4（内格、四邻俱全那一档）；
  //   写了 `# in: k`（k>5）→ 第 6 个起从用例的第 6 个数取（例：界面场的 阈）。
  const 邻数记 = /^#\s*邻数\s*[:：]\s*reg(\d{1,2})/m.exec(原文)
  const 入数记 = /^#\s*in\s*[:：]\s*(\d+)/m.exec(原文)
  const 设 = 入.slice(0, 5).map((v, i) => `sys:math(set, ${i}, ${v}) then`)
  if (邻数记) 设.push(`sys:math(set, ${Number(邻数记[1])}, ${邻数覆盖 == null ? 4 : 邻数覆盖}) then`)
  const 入数 = Math.max(5, Math.min(12, Number(入数记 ? 入数记[1] : 5) || 5))
  for (let k = 5; k < 入数; k++) 设.push(`sys:math(set, ${k}, ${Number(入[k]) || 0}) then`)
  return [...imports, ...前半, ...设, ...后半, 'sys:math(get, 8) then'].join('\n')
}

function 跑一次(源) {
  const tmp = 'D:/bianyiqi/_bench.wu'
  writeFileSync(tmp, 源, 'utf8')
  let out = ''
  try {
    out = execFileSync(QIYUAN, ['_bench.wu'], { cwd: 'D:/bianyiqi', windowsHide: true, encoding: 'utf8', timeout: 20000 })
  } catch (e) {
    out = String((e && e.stdout) || '')
  }
  const 数 = out.split(/\r?\n/).map((s) => s.trim()).filter((s) => /^-?\d+(\.\d+)?$/.test(s))
  return 数.length ? Number(数[数.length - 1]) : NaN   // 最后一行＝我追加的 get 8
}

let 总对 = 0, 总组 = 0
const 不稳定 = []
const 摘要 = []
for (const 名 of 名单) {
  // 名 可以是族名（去 progs 找），也可以是绝对/相对路径（做变异测试用）；
  //   参照键从文件名取，去掉 `.wu` 与 `_坏` 这类后缀。
  const 是路径 = /[\\/]/.test(名)
  const 文件 = 是路径 ? 名 : `${PROGS}/${名}.wu`
  const 键 = 名.replace(/^.*[\\/]/, '').replace(/\.wu$/, '').replace(/_[^_]*$/, '')
  const 参照fn = 参照[键]
  if (!existsSync(文件) || !参照fn) { 摘要.push(`${名}: 跳过（缺程序或缺参照）`); continue }
  const 组 = cases[键] || cases[名] || []
  const 坏 = []
  for (const c of 组) {
    const 入 = Array.isArray(c) ? c : c.入
    const 邻数覆盖 = Array.isArray(c) ? null : c.邻数
    const 源 = 造源(文件, 入, 邻数覆盖)
    const 实得 = 跑一次(源)
    // 2026-12-12 第4任（sec 的规则⑦）：**幂等**。场程序必须是纯函数——同一组输入跑两次，
    //   结果必须一模一样。不纯的来源有：随机原子（randto）、读上一步留下的状态、写回时互相踩。
    //   这一条独立于「算得对不对」：一个算错但确定的程序，仍然可能是一个好程序；一个算对但抖动的程序不是。
    if (process.env.DSH_BENCH_TWICE === '1') {
      const 再得 = 跑一次(源)
      if (再得 !== 实得) 不稳定.push({ 程序: 名, 入, 一: 实得, 二: 再得 })
    }
    const 应得 = 参照fn(入, { 邻数: 邻数覆盖 == null ? 4 : 邻数覆盖 })
    if (实得 === 应得) 总对++
    else 坏.push({ 程序: 名, 入, 应得, 实得 })
  }
  总组 += 组.length
  if (坏.length) for (const b of 坏) appendFileSync(反例文件, JSON.stringify(b) + '\n')
  摘要.push(`${名}: ${组.length - 坏.length}/${组.length}${坏.length ? ' ← 反例 ' + 坏.map((b) => `[${b.入}]应${b.应得}实${b.实得}`).join(' ') : ''}`)
}

console.log(摘要.join('\n'))
if (不稳定.length) {
  console.log('不稳定（同输入两次结果不同）：')
  for (const b of 不稳定) console.log('  ' + b.程序 + ' [' + b.入 + '] ' + b.一 + ' vs ' + b.二)
}
console.log('--- 合计 ' + 总对 + '/' + 总组 + (不稳定.length ? '，不稳定 ' + 不稳定.length : ''))
process.exit(总对 === 总组 ? 0 : 1)
