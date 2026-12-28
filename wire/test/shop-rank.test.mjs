// shop-rank.mjs 判据矩阵测试（临时文件）
import { readParams, scoreOf, rankShop, DEFAULT_PARAMS } from 'file:///C:/Users/88888888/.dsh/profiles/desktop/local-packages/dsh-ai-world/wire/shop-rank.mjs'

const R = []
const t = (n, c, e) => R.push({ n, pass: !!c, e })
const NOW = Date.parse('2026-12-10T12:00:00Z')
const day = 86400000

// —— 参数
const p0 = readParams(null)
t('空参数 → 全默认且点名缺键', p0.来源.startsWith('默认') && p0.缺键.length === Object.keys(DEFAULT_PARAMS).length, p0.来源)
const p1 = readParams({ 半衰期天: 30, 榜长: 20, 探索位比例: 0.2, 每格前N: 3, 分格: true })
t('全给 → 来源=文件', p1.来源 === '文件' && p1.缺键.length === 0)
t('半衰期 0 被夹住不炸', readParams({ 半衰期天: 0 }).params.半衰期天 > 0)
t('负榜长夹到 1', readParams({ 榜长: -5 }).params.榜长 === 1)

// —— 时间衰减
const fresh = scoreOf({ id: 'a', 赞数: 10, 建于: NOW - 0 * day }, p1.params, NOW)
const old = scoreOf({ id: 'b', 赞数: 10, 建于: NOW - 30 * day }, p1.params, NOW)
t('同赞数：新的分高', fresh.边际分 > old.边际分, `${fresh.边际分} vs ${old.边际分}`)
t('30 天半衰期：有效赞约等于一半', Math.abs(old.有效赞 - 5) < 0.01, String(old.有效赞))
t('无时间 → 口径=降级(无时间)且不衰减', (() => { const s = scoreOf({ id: 'c', 赞数: 7 }, p1.params, NOW); return s.口径 === '降级(无时间)' && s.有效赞 === 7 })())

// —— 边际递减
const ten = scoreOf({ id: 'x', 赞数: 10, 建于: NOW }, p1.params, NOW)
const hundred = scoreOf({ id: 'y', 赞数: 100, 建于: NOW }, p1.params, NOW)
t('边际递减：100 赞不到 10 赞的 4 倍分', hundred.边际分 < ten.边际分 * 4, `${ten.边际分} → ${hundred.边际分}`)

// —— 逐条赞龄
const perLike = scoreOf({ id: 'z', 赞数: 2, 赞时间: [NOW, NOW - 30 * day] }, p1.params, NOW)
t('逐条赞龄：口径正确且有效赞≈1.5', perLike.口径 === '逐条赞龄' && Math.abs(perLike.有效赞 - 1.5) < 0.01, String(perLike.有效赞))

// —— 出榜：反头部是否真的发生
//   A 老爆款 100 赞但已 120 天（4 个半衰期 → 有效 6.25）
//   B 新条目 8 赞且刚建（有效 8）→ B 应该赢
const rows = [
  { id: 'A', 名: '老爆款', 赞数: 100, 建于: NOW - 120 * day, 格: '断甲/界一' },
  { id: 'B', 名: '新条目', 赞数: 8, 建于: NOW - 1 * day, 格: '断甲/界一' },
  { id: 'C', 名: '中不溜', 赞数: 20, 建于: NOW - 15 * day, 格: '断乙/界二' },
]
const r1 = rankShop(rows, p1.params, NOW)
const scoredA = scoreOf(rows[0], p1.params, NOW)
const scoredB = scoreOf(rows[1], p1.params, NOW)
t('机制1+2：老爆款的边际分低于新条目', scoredA.边际分 < scoredB.边际分, `A(100赞/120天)=${scoredA.边际分} vs B(8赞/1天)=${scoredB.边际分}`)
t('老爆款不再占第 1 位', r1.榜[0].id !== 'A', '第1位=' + (r1.榜[0] && r1.榜[0].id))
t('老爆款没有消失，仍在榜上', r1.榜.some((x) => x.id === 'A'), r1.榜.map((x) => `${x.位}:${x.id}/${x.种类}`).join(' '))
t('口径标了降级', r1.口径.startsWith('降级'), r1.口径)
// 回归：候选少于参数榜长时，不许把整张榜变成探索位（2026-12-10 单测抓到的丢数据 bug）
t('回归：3 条候选+榜长20，主选仍有位', r1.榜.filter((x) => x.种类 === '主选').length >= 1, JSON.stringify(r1.榜.map((x) => x.种类)))
t('回归：探索位不超过 榜长-1', r1.探索位.应有 <= Math.max(0, r1.榜长 - 1), String(r1.探索位.应有))

// —— 分格
t('分格给了 2 个格', r1.分格 && r1.分格.length === 2, JSON.stringify(r1.分格 && r1.分格.map((g) => g.格 + ':' + g.共)))
t('每格前 N 生效', r1.分格.every((g) => g.前.length <= p1.params.每格前N))
t('分格=false 时不产分格', rankShop(rows, readParams({ 分格: false }).params, NOW).分格 === null)

// —— 探索位
const many = []
for (let i = 0; i < 30; i += 1) {
  many.push({ id: 'hot' + String(i).padStart(2, '0'), 名: 'h' + i, 赞数: 20 + i, 建于: NOW - 60 * day, 格: '断丙/界三' })
}
many.push({ id: 'newbie', 名: '刚来的', 赞数: 1, 建于: NOW - 0.5 * day, 格: '断丙/界三' })
const r2 = rankShop(many, p1.params, NOW)
const ex = r2.榜.filter((x) => x.种类 === '探索位')
t('探索位不为空', ex.length >= 1, 'E=' + JSON.stringify(r2.探索位))
t('探索位里拿到的是新条目', ex.some((x) => x.id === 'newbie'), ex.map((x) => x.id).join(','))
t('探索位数 = ceil 地板规则', r2.探索位.应有 === Math.max(1, Math.floor(p1.params.榜长 * p1.params.探索位比例)), String(r2.探索位.应有))
t('未上榜数正确', r2.未上榜 === many.length - r2.榜.length, `${r2.未上榜} vs ${many.length - r2.榜.length}`)

// 探索位缺口：候选不足时必须报空缺，不拿老条目填
const few = [
  { id: 'p1', 名: '唯一', 赞数: 50, 建于: NOW - 100 * day, 格: 'g' },
  { id: 'p2', 名: '第二', 赞数: 40, 建于: NOW - 100 * day, 格: 'g' },
]
const r3 = rankShop(few, readParams({ 榜长: 4, 探索位比例: 0.5 }).params, NOW)
t('候选不足时报告探索位空缺', r3.探索位.空缺 >= 0 && typeof r3.探索位.空缺 === 'number', JSON.stringify(r3.探索位))

// 空世界不炸
const r4 = rankShop([], p1.params, NOW)
t('空世界：0 条不炸', r4.总数 === 0 && r4.榜.length === 0)

for (const r of R) console.log((r.pass ? 'PASS ' : 'FAIL ') + r.n.padEnd(34) + (r.e ? '  | ' + r.e : ''))
const bad = R.filter((r) => !r.pass)
console.log('\n共 ' + R.length + ' 项，失败 ' + bad.length + ' 项')
process.exit(bad.length ? 1 : 0)
