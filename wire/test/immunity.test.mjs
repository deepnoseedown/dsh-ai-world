// immunity.mjs + world.mjs 写入口的免疫闸测试
import { judge, bumpHigh, IMMUNE } from 'file:///C:/Users/88888888/.dsh/profiles/desktop/local-packages/dsh-ai-world/wire/immunity.mjs'
import { createWorld } from 'file:///C:/Users/88888888/.dsh/profiles/desktop/local-packages/dsh-ai-world/wire/world.mjs'

const R = []
const t = (n, c, e) => R.push({ n, pass: !!c, e })

// ── 纯判据
t('无基线 → 放行', judge({}, { 实体: 0, 链: 0 }).ok)
t('实体 100→90 放行（恰在下限）', judge({ 实体: 100, 链: 0 }, { 实体: 90, 链: 0 }).ok)
t('实体 100→89 拒', !judge({ 实体: 100, 链: 0 }, { 实体: 89, 链: 0 }).ok)
t('链 100→70 放行', judge({ 实体: 0, 链: 100 }, { 实体: 0, 链: 70 }).ok)
t('链 100→69 拒', !judge({ 实体: 0, 链: 100 }, { 实体: 0, 链: 69 }).ok)
t('两条同时跌只报一条也行，但必须 ok:false',
  !judge({ 实体: 100, 链: 100 }, { 实体: 10, 链: 10 }).ok,
  JSON.stringify(judge({ 实体: 100, 链: 100 }, { 实体: 10, 链: 10 }).拒绝.map((x) => x.项)))
t('涨了当然放行', judge({ 实体: 10, 链: 10 }, { 实体: 99, 链: 99 }).ok)
const h = bumpHigh({ 实体: 10, 链: 10 }, { 实体: 3, 链: 2 })
t('历史最高只涨不跌', h.实体 === 10 && h.链 === 10, JSON.stringify(h))
t('上限比：实体 0.9 / 链 0.7', IMMUNE.实体下限比 === 0.9 && IMMUNE.链下限比 === 0.7)

// ── 写入口集成（真建世界，不碰磁盘）
const mk = () => {
  const w = createWorld({ actor: 'test', anchorEvery: 0 })
  for (let i = 0; i < 20; i += 1) w.add({ id: 'e' + i, type: 'section', bbox: [i, 0, 0, 2, 2, 2], material: 1, anchored: true, tags: [] })
  return w
}
const w1 = mk()
w1.remove('e0'); w1.remove('e1')
t('凌迟：20→18（掉10%）放行', w1.immuneStats().现在.实体 === 18, JSON.stringify(w1.immuneStats()))
const r1 = w1.remove('e2')                       // 18→17 = 掉15% < 下限90%
t('凌迟：第 3 次被拦（旧闸会次次放行）', r1.success === false && r1.error_code === 'immune_floor', r1.message)
t('被拦后世界没变（拒收零副作用）', w1.immuneStats().现在.实体 === 18)
const r2 = w1.remove('e2', { 维护: true })
t('维护模式可以过', r2.success === true)

const w2 = mk()
const ls = []
for (let i = 0; i < 10; i += 1) ls.push({ from: 'n0', to: 'e' + ((i % 9) + 1), kind: 'ref' })
w2.update('e0', { links: ls })
t('update 加链会抬链的最高值', w2.immuneStats().链最高 === 10, JSON.stringify(w2.immuneStats()))
t('链 10→5 拒', w2.update('e0', { links: ls.slice(0, 5) }).success === false)
t('链 10→8 放行', w2.update('e0', { links: ls.slice(0, 8) }).success === true)
t('链 10→6 拒（累积，不是跟上一次比）', w2.update('e0', { links: ls.slice(0, 6) }).success === false)

const w3 = mk()
const batch = w3.edit([{ op: 'remove', id: 'e5' }, { op: 'remove', id: 'e6' }, { op: 'remove', id: 'e7' }])
t('批量删（20→17）整批拒', batch.success === false && batch.error_code === 'immune_floor', batch.message)
t('批量被拒后整批回滚', w3.immuneStats().现在.实体 === 20, JSON.stringify(w3.immuneStats()))

// 派生量不该被管：只挪坐标必须一路放行
const w4 = mk()
let allOk = true
for (let i = 0; i < 20; i += 1) {
  const r = w4.update('e' + i, { bbox: [i * 2, 0, 5, 2, 2, 2] })
  if (!r.success) { allOk = false; break }
}
t('只挪坐标（派生量）全部放行 —— 世界内编程不受影响', allOk)

for (const r of R) console.log((r.pass ? 'PASS ' : 'FAIL ') + r.n.padEnd(40) + (r.e ? '  | ' + r.e : ''))
const bad = R.filter((r) => !r.pass)
console.log('\n共 ' + R.length + ' 项，失败 ' + bad.length + ' 项')
process.exit(bad.length ? 1 : 0)
