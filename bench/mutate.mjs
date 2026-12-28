// 变异测试：往程序里注入错误，看「边界用例」能不能抓到——这测的是**用例的检出能力**，
// 不是程序对不对（程序对不对前面已经对过了）。
// 变异清单 mutations.json：[{程序, 说明, 找, 换}]
// 判据：变异得分 = 被抓住的变异 / 全部有效变异。抓不到 = 用例是装饰。

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

const HERE = import.meta.dirname
const 根 = process.env.DSH_BENCH_ROOT || 'E:/DeepSeek 工作区'
const PROGS = 根 + '/知识大陆/progs'
const 临时 = 根 + '/_tmp/对拍/mut'
mkdirSync(临时, { recursive: true })

const 清单 = JSON.parse(readFileSync(join(HERE, 'mutations.json'), 'utf8').replace(/^\uFEFF/, ''))
let 抓住 = 0, 有效 = 0
const 漏 = []
for (let i = 0; i < 清单.length; i++) {
  const m = 清单[i]
  let 源
  try { 源 = readFileSync(`${PROGS}/${m.程序}.wu`, 'utf8') } catch { console.log(`跳过 ${m.程序}｜${m.说明}：程序文件不存在`); continue }
  if (!源.includes(m.找)) { console.log(`跳过 ${m.程序}｜${m.说明}：原文片段没找到`); continue }
  const 变体 = 源.replace(m.找, m.换)
  if (变体 === 源) { console.log(`跳过 ${m.程序}｜${m.说明}：替换无变化`); continue }
  const 文件 = join(临时, `${m.程序}_m${i}.wu`)
  writeFileSync(文件, 变体, 'utf8')
  有效++
  let 抓到 = false
  try {
    execFileSync(process.execPath, [join(HERE, 'bench.mjs'), 文件], { cwd: HERE, windowsHide: true, encoding: 'utf8', timeout: 120000 })
  } catch (e) {
    const 出 = String((e && e.stdout) || '')
    抓到 = /← 反例/.test(出)
  }
  if (抓到) 抓住++
  else 漏.push(`${m.程序}｜${m.说明}`)
}
console.log(`--- 变异得分 ${抓住}/${有效}`)
if (漏.length) console.log('漏掉：\n' + 漏.map((s) => '  · ' + s).join('\n'))
process.exit(抓住 === 有效 ? 0 : 1)
