// 工作史：读世界根目录的 _工作史.jsonl。node _工作史.mjs [助手|编号|关键字] ｜ --统计
import { readFileSync, existsSync } from 'node:fs'

const P = new URL('../../_工作史.jsonl', import.meta.url)
if (!existsSync(P)) { console.log('还没有工作史（交一次活就会有一条）'); process.exit(0) }
const 行 = readFileSync(P, 'utf8').split(/\r?\n/).filter(Boolean).map((s) => {
  try { return JSON.parse(s) } catch { return null }
}).filter(Boolean)

const 参 = process.argv[2] || ''

if (参 === '--统计') {
  const 人 = {}, 位 = {}
  for (const r of 行) { 人[r.助手] = (人[r.助手] || 0) + 1; 位[r.工位] = (位[r.工位] || 0) + 1 }
  console.log('总条数=' + 行.length)
  console.log('按人：' + JSON.stringify(人))
  console.log('按工位：' + JSON.stringify(位))
} else {
  const 筛 = 参
    ? 行.filter((r) => [r.助手, r.编号, r.工位, r.结论].some((v) => String(v || '').includes(参)))
    : 行
  const 取 = 筛.slice(-20)
  for (const r of 取) {
    const 正文 = r.动作 === '领' ? ('领到: ' + (r.领到 || '')) : (r.结论 || '')
    console.log((r.ts || '').slice(5, 16) + '  ' + r.编号 + '  [' + r.助手 + ']  ' + 正文)
  }
  console.log(`--- 命中 ${筛.length} / 共 ${行.length}`)
}
