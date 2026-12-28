// triggers.mjs 判据矩阵测试（临时文件，不碰世界）
import { readFileSync } from 'node:fs'
import { parseRuleLibrary, planTriggers, BUILTIN } from 'file:///C:/Users/88888888/.dsh/profiles/desktop/local-packages/dsh-ai-world/wire/triggers.mjs'

const md = readFileSync('E:/DeepSeek 工作区/知识大陆/规则库.md', 'utf8')
const lib = parseRuleLibrary(md)
const R = []
const t = (name, cond, extra) => R.push({ name, pass: !!cond, extra })

// —— 规则库解析
t('库里有 4 条', lib.size === 4, ' 实得 ' + lib.size + ': ' + [...lib.keys()].join(' / '))
for (const [k, v] of lib) t('规则「' + k + '」过闸', v.ok, v.error || ('名=' + v.P['名'] + ' 类型=' + v.P['类型']))
t('等距排位 名=eq', lib.get('规则·等距排位').P['名'] === 'eq')
t('支撑判定 名=zhicheng', lib.get('规则·支撑判定').P['名'] === 'zhicheng')

// 坏规则：未复核 / 未知键 / 缺围栏 / 非键值行
const bad1 = parseRuleLibrary('## 甲\n```规则\n类型=布局\n版本=1\n名=aa\n轴=x\n```\n')
t('缺 复核=是 被拒', !bad1.get('甲').ok, bad1.get('甲').error)
const bad2 = parseRuleLibrary('## 乙\n```规则\n复核=是\n类型=布局\n版本=1\n名=bb\n轴=x\n瞎写=1\n```\n')
t('布局规则里未知键被拒', !bad2.get('乙').ok, bad2.get('乙').error)
const bad3 = parseRuleLibrary('## 丙\n```规则\n复核=是\n类型=几何\n版本=1\n名=cc\n重叠比例=0.2\n轴=x\n```\n')
t('几何规则里塞布局键被拒', !bad3.get('丙').ok, bad3.get('丙').error)
const bad4 = parseRuleLibrary('## 丁\n没有围栏\n')
t('缺围栏被拒', !bad4.get('丁').ok, bad4.get('丁').error)
const bad5 = parseRuleLibrary('## 戊\n```规则\n复核=是\n类型=布局\n版本=1\n名=汉字名\n轴=x\n```\n')
t('中文名被拒', !bad5.get('戊').ok, bad5.get('戊').error)
const bad6 = parseRuleLibrary('## 己\n```规则\n复核=是\n类型=布局\n版本=0\n名=ff\n轴=x\n```\n')
t('版本 0 被拒', !bad6.get('己').ok, bad6.get('己').error)
const bad7 = parseRuleLibrary('## 庚\r\n```规则\r\n复核=是\r\n类型=几何\r\n版本=1\r\n名=gg\r\n重叠比例=0.1\r\n```\r\n')
t('CRLF 能读', bad7.get('庚') && bad7.get('庚').ok === true, JSON.stringify(bad7.get('庚')))

// —— 配置计划
const p1 = planTriggers({ 开关: true, 项: [{ 名: '重算摘要', 做: '重算摘要' }] }, lib)
t('内置动作 重算摘要', p1.项.length === 1 && p1.项[0].种类 === '内置' && !p1.拒绝.length, JSON.stringify(p1))

const p2 = planTriggers({ 开关: true, 项: [{ 名: 'x', 做: '删库跑路' }] }, lib)
t('未知内置动作被拒', p2.项.length === 0 && p2.拒绝.length === 1, p2.拒绝[0] && p2.拒绝[0].why)

const p3 = planTriggers({ 开关: true, 项: [{ 名: 'y', source: 'sys:开天辟地 then' }] }, lib)
t('任意 source 默认被拒', p3.项.length === 0 && /允许任意源码/.test(p3.拒绝[0].why), p3.拒绝[0] && p3.拒绝[0].why)

const p4 = planTriggers({ 开关: true, 允许任意源码: true, 项: [{ 名: 'y', source: 'x then' }] }, lib)
t('放行后任意 source 可进且带审计标记', p4.项.length === 1 && p4.项[0].需审计 === true)

const p5 = planTriggers({ 开关: true, 项: [{ 名: 'z', 规则: '规则·支撑判定' }] }, lib)
t('规则项可进但标 待接', p5.项.length === 1 && p5.项[0].待接 === true && p5.项[0].参数['名'] === 'zhicheng')

const p6 = planTriggers({ 开关: true, 项: [{ 名: 'z', 规则: '不存在的规则' }] }, lib)
t('不存在的规则被拒', p6.项.length === 0 && /没有/.test(p6.拒绝[0].why), p6.拒绝[0] && p6.拒绝[0].why)

const p7 = planTriggers({ 开关: true, 项: [{ 名: 'z', 做: '重算摘要', 规则: '规则·支撑判定' }] }, lib)
t('两个都写被拒', p7.项.length === 0 && /只能写一个/.test(p7.拒绝[0].why), p7.拒绝[0] && p7.拒绝[0].why)

const p8 = planTriggers({ 开关: false, 项: [{ 名: 'z', 做: '重算摘要' }] }, lib)
t('开关关着 → 空计划', p8.项.length === 0 && p8.关着 === true)

const p9 = planTriggers({ 开关: true, 项: [{ 名: 'z', 规则: '规则·支撑判定' }] }, parseRuleLibrary('## 规则·支撑判定\n```规则\n类型=几何\n版本=1\n名=zz\n重叠比例=0.3\n```\n'))
t('库里那条未复核 → 规则项被拒', p9.项.length === 0, p9.拒绝[0] && p9.拒绝[0].why)

t('BUILTIN 有 重算摘要/导出壳网/场tick', !!BUILTIN['重算摘要'] && !!BUILTIN['导出壳网'] && !!BUILTIN['场tick'], Object.keys(BUILTIN).join(' / '))

// —— 场tick（2026-12-20 E531931）：内置动作的第一个带参项，白名单在 plan 阶段就拒坏配置
const f1 = planTriggers({ 开关: true, 项: [{ 名: '场tick', 做: '场tick', 含标签: ['程序:时钟'], 写回: { 自用: true }, 步数: 2, 干跑: true }] }, lib)
t('场tick 合法配置可进且带参', f1.项.length === 1 && f1.项[0].做 === '场tick' && f1.项[0].含标签[0] === '程序:时钟' && f1.项[0].步数 === 2 && f1.项[0].写回.自用 === true && f1.项[0].干跑 === true, JSON.stringify(f1.项[0]))
const f2 = planTriggers({ 开关: true, 项: [{ 名: '场tick', 做: '场tick' }] }, lib)
t('场tick 缺 含标签 被拒', f2.项.length === 0 && /含标签/.test(f2.拒绝[0].why), f2.拒绝[0] && f2.拒绝[0].why)
const f3 = planTriggers({ 开关: true, 项: [{ 名: '场tick', 做: '场tick', 含标签: ['程序:时钟'], 瞎写: 1 }] }, lib)
t('场tick 未知键被拒', f3.项.length === 0 && /未知键/.test(f3.拒绝[0].why), f3.拒绝[0] && f3.拒绝[0].why)
const f4 = planTriggers({ 开关: true, 项: [{ 名: '场tick', 做: '场tick', 含标签: ['程序:时钟'], 步数: 0 }] }, lib)
t('场tick 步数越界被拒', f4.项.length === 0 && /步数/.test(f4.拒绝[0].why), f4.拒绝[0] && f4.拒绝[0].why)
const f5 = planTriggers({ 开关: true, 项: [{ 名: '场tick', 做: '场tick', 含标签: ['程序:时钟'], 邻域: ['左', '右'] }] }, lib)
t('场tick 邻域不是 4 个被拒', f5.项.length === 0 && /邻域/.test(f5.拒绝[0].why), f5.拒绝[0] && f5.拒绝[0].why)
const f6 = planTriggers({ 开关: true, 项: [{ 名: '场tick', 做: '场tick', 含标签: ['程序:时钟'], 写回: { 自用: 'yes' } }] }, lib)
t('场tick 写回.自用 非布尔被拒', f6.项.length === 0 && /写回/.test(f6.拒绝[0].why), f6.拒绝[0] && f6.拒绝[0].why)

for (const r of R) console.log((r.pass ? 'PASS ' : 'FAIL ') + r.name.padEnd(30) + (r.extra ? '  | ' + r.extra : ''))
const bad = R.filter((r) => !r.pass)
console.log('\n共 ' + R.length + ' 项，失败 ' + bad.length + ' 项')
process.exit(bad.length ? 1 : 0)
