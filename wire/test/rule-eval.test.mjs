// rule-eval.mjs：与工作区验收脚本 `解释器验收数据/规则求值器.mjs` 逐字比对。
//
// 【为什么用"逐字"】求值器的产物是**要塞进吾语程序的字符串**，差一个空格就可能是另一个程序。
//   语义级相等（deep equal）不够，所以这里比 JSON.stringify 后的整串。
// 【依赖】这台机器的 知识大陆 + 64b61005.log + 解释器验收数据/规则求值器.mjs。
//   换机器要改这三条路径；改不了就跳过（不是失败）——它验的是"两份实现没漂"，不是世界本身。
import { execFileSync } from 'node:child_process'
import { readFileSync, existsSync } from 'node:fs'
import { createWorld } from 'file:///C:/Users/88888888/.dsh/profiles/desktop/local-packages/dsh-ai-world/wire/world.mjs'
import { evalLayoutRule } from 'file:///C:/Users/88888888/.dsh/profiles/desktop/local-packages/dsh-ai-world/wire/rule-eval.mjs'

const 世界 = 'E:/DeepSeek 工作区/知识大陆'
const 日志 = 'C:/Users/88888888/.dsh/profiles/desktop/local-packages/dsh-ai-world/wire/worlds/64b61005.log'
const 参考 = 'E:/DeepSeek 工作区/解释器验收数据/规则求值器.mjs'

const R = []
const t = (n, c, e) => R.push({ n, pass: !!c, e })

if (!existsSync(日志) || !existsSync(参考)) {
  console.log('跳过：找不到世界日志或验收脚本（换机器了？）')
  process.exit(0)
}

const md = readFileSync(世界 + '/规则库.md', 'utf8')
const coords = JSON.parse(readFileSync(世界 + '/_坐标.json', 'utf8'))
const w = createWorld({ actor: 'ai', anchorEvery: 64 })
w.load(日志)
const all = w.list().filter((e) => !e.removed)
const suc = new Map()
for (const e of all) for (const l of (e.links || [])) if (String(l.kind) === 'succeeds') suc.set(e.id, String(l.to))
const tos = new Set(suc.values())
const head = all.find((e) => suc.has(e.id) && !tos.has(e.id))
const order = []
let cur = head && head.id
while (cur) { order.push(cur); cur = suc.get(cur) }
t('能走出 succeeds 链序', order.length > 0, order.length + ' 个对象')

for (const name of ['等距排位', '按断分栏']) {
  const ref = JSON.parse(execFileSync('node', [参考, name], { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 }))
  const mine = evalLayoutRule({ md, 规则名: name, order, coords })
  t(name + ' 求值成功', mine.ok === true, mine.error)
  if (mine.ok) {
    const a = JSON.stringify(ref, null, 1)
    const b = JSON.stringify(mine.输出, null, 1)
    t(name + ' 与验收脚本逐字一致', a === b, a.length + ' vs ' + b.length + ' 字节')
  }
}

// 拒绝路径必须真的拒（宁可拒绝不可降级）
const 坏 = '## 甲\n```规则\n类型=布局\n版本=1\n名=aa\n轴=x\n```\n'
t('缺 复核=是 被拒', evalLayoutRule({ md: 坏, 规则名: '甲', order: [], coords: {} }).ok === false)
const 几何 = '## 乙\n```规则\n复核=是\n类型=几何\n版本=1\n名=bb\n重叠比例=0.3\n```\n'
const r几何 = evalLayoutRule({ md: 几何, 规则名: '乙', order: [], coords: {} })
t('几何类明确说不归求值器管', r几何.ok === false && /wire_compute/.test(r几何.error), r几何.error)
t('不存在的规则报现有清单', evalLayoutRule({ md, 规则名: '不存在的规则', order: [], coords: {} }).ok === false)

for (const r of R) console.log((r.pass ? 'PASS ' : 'FAIL ') + r.n.padEnd(34) + (r.e ? '  | ' + r.e : ''))
const bad = R.filter((r) => !r.pass)
console.log('\n共 ' + R.length + ' 项，失败 ' + bad.length + ' 项')
process.exit(bad.length ? 1 : 0)
