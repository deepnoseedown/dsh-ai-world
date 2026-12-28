// 哨兵对拍：给「语义不在 reg8、而在打印里」的程序用（生命 这类发指令的）。
// 数值对拍对它们永远通过——reg8 恒等于自己，等于没测。
// 判据：比对 stdout 里出现的 #生 / #灭 行，与参照给的布尔表。

import { readFileSync, writeFileSync, appendFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'

const 根 = process.env.DSH_BENCH_ROOT || 'E:/DeepSeek 工作区'
const PROGS = 根 + '/知识大陆/progs'
const QIYUAN = 'D:/bianyiqi/qiyuan.exe'
const 反例文件 = 根 + '/_tmp/对拍/反例-哨兵.jsonl'

// 参照：给 自用，返回「哪些哨兵必须出现」的真值表
const 参照 = {
  // 自用>4 死（#灭）；自用<3 右边生一个（#生）；否则都不发
  生命: (a) => ({ 灭: a[0] > 4, 生: a[0] < 3 }),
}

const 用例 = {
  生命: [[0], [1], [2], [3], [4], [5], [6], [100], [-1], [-5], [2.5], [4.5]],
}

function 造源(名, 入) {
  const 行 = readFileSync(`${PROGS}/${名}.wu`, 'utf8').split(/\r?\n/)
  const imports = 行.filter((l) => /^\s*import\s/.test(l))
  const 体 = 行.filter((l) => !/^\s*#/.test(l) && !/^\s*import\s/.test(l) && l.trim())
  const 头 = 体.findIndex((l) => /^\s*痛苦\s+then\s*$/.test(l))
  const 设 = 入.map((v, i) => `sys:math(set, ${i}, ${v}) then`)
  return [...imports, ...体.slice(0, 头 + 1), ...设, ...体.slice(头 + 1)].join('\n')
}

function 跑(源) {
  const tmp = 'D:/bianyiqi/_bench2.wu'
  writeFileSync(tmp, 源, 'utf8')
  try {
    return execFileSync(QIYUAN, ['_bench2.wu'], { cwd: 'D:/bianyiqi', windowsHide: true, encoding: 'utf8', timeout: 20000 })
  } catch (e) { return String((e && e.stdout) || '') }
}

let 好 = 0, 总 = 0
const 坏 = []
for (const 名 of Object.keys(参照)) {
  for (const 入 of 用例[名] || []) {
    const 出 = 跑(造源(名, 入))
    const 期望 = 参照[名](入)
    总++
    let 全对 = true
    for (const 哨 of Object.keys(期望)) {
      const 有 = 出.includes('#' + 哨)
      if (有 !== 期望[哨]) { 全对 = false; 坏.push({ 程序: 名, 入, 哨, 应: 期望[哨], 实: 有 }) }
    }
    if (全对) 好++
  }
}
for (const b of 坏) appendFileSync(反例文件, JSON.stringify(b) + '\n')
console.log(`哨兵对拍：${好}/${总}` + (坏.length ? ' ← ' + 坏.map((b) => `[${b.入}] ${b.哨} 应${b.应}实${b.实}`).join(' ') : ''))
process.exit(好 === 总 ? 0 : 1)
