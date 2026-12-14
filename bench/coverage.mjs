// 覆盖点表：给「出变异的人」看用例长什么样（gap2 的请求：它猜不到我的用例分布，所以预测错 4 条）。
// 产出 bench/覆盖点表.md：每族一行，标出它有哪些覆盖点、缺哪些。
import { readFileSync, writeFileSync } from 'node:fs'

const HERE = import.meta.dirname
const 根 = process.env.DSH_BENCH_ROOT || 'E:/DeepSeek 工作区'
const cases = JSON.parse(readFileSync(HERE + '/cases.json', 'utf8').replace(/^\uFEFF/, ''))

// hunter A6：邻数一列必须拆两列，两类族方向相反。
//   分母型（均值/比值）缺 # 邻数: ⇒ 分母错；比较型（计数/大小）加了 # 邻数: ⇒ 缺失位补 0 进分子，更错。
const 分母型 = new Set(['偏离场', '三层场', '过核', '密度'])
function 头(名) {
  try {
    const t = readFileSync(`${根}/知识大陆/progs/${名}.wu`, 'utf8')
    return {
      邻数: /^#\s*邻数\s*[:：]/m.test(t),
      内格: /^#\s*内格\s*[:：]\s*true/m.test(t),
      in: (t.match(/^#\s*in\s*[:：]\s*(\d+)/m) || [])[1] || '5',
    }
  } catch { return { 邻数: false, 内格: false, in: '?' } }
}

const 名单 = Object.keys(cases).filter((k) => k !== '说明')
const 行 = []
for (const 名 of 名单) {
  const 组 = cases[名] || []
  const 值 = 组.flat()
  const 有 = {
    负数: 值.some((x) => x < 0),
    零: 值.some((x) => x === 0),
    小数: 值.some((x) => !Number.isInteger(x)),
    大数: 值.some((x) => x > 1000),
    相等: 组.some((g) => new Set(g.slice(1, 5)).size < 4),
    全等: 组.some((g) => new Set(g.slice(1, 5)).size === 1),
  }
  const h = 头(名)
  行.push([名, 组.length, h.in, h.邻数 ? '是' : '—', (分母型.has(名) ? (h.邻数 ? '要✓' : '要✗') : (h.邻数 ? '不要✗' : '不要✓')), h.内格 ? '是' : '—',
    有.负数 ? '✓' : '✗', 有.零 ? '✓' : '✗', 有.小数 ? '✓' : '✗', 有.大数 ? '✓' : '✗',
    有.相等 ? '✓' : '✗', 有.全等 ? '✓' : '✗'].join(' | '))
}

const 头行 = '# 覆盖点表（自动生成，别手改）\n\n'
  + '读法：`邻数`＝程序头声明了 `# 邻数:`（call 下不注入，均值类会退化）；`内格`＝只在内格出值。\n'
  + '缺 `✗` 的点就是变异容易漏掉的地方——出变异前先看这一列。\n\n'
  + '| 族 | 用例数 | in | 声明邻数 | 该声明? | 内格 | 负数 | 零 | 小数 | 大数 | 有相等 | 全等 |\n'
  + '|---|---|---|---|---|---|---|---|---|---|---|\n'
  + 行.map((r) => '| ' + r + ' |').join('\n') + '\n'

writeFileSync(HERE + '/覆盖点表.md', 头行, 'utf8')
console.log('族数=' + 名单.length + '  用例总计=' + 名单.reduce((s, k) => s + (cases[k] || []).length, 0))
