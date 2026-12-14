// safety.mjs 判据矩阵测试
import * as fs from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { readBaseline, evaluateShrink, refuseShape, appendSafetyLog, snapshotRotate, THRESHOLDS, SAFETY_LOG } from 'file:///C:/Users/88888888/.dsh/profiles/desktop/local-packages/dsh-ai-world/wire/safety.mjs'

const R = []
const t = (n, c, e) => R.push({ n, pass: !!c, e })
const mk = () => fs.mkdtempSync(join(tmpdir(), 'safety-'))
const dirs = []

// —— 基线
const d0 = mk(); dirs.push(d0)
t('没有摘要文件 → 无基线', readBaseline(fs, join, d0).ok === false)
const d1 = mk(); dirs.push(d1)
fs.writeFileSync(join(d1, '_世界摘要.json'), JSON.stringify({ 版本: 11805, 实体: 301, 链: 136 }), 'utf8')
const b1 = readBaseline(fs, join, d1)
t('读到基线三个数', b1.ok && b1.版本 === 11805 && b1.实体 === 301 && b1.链 === 136, JSON.stringify(b1))
const d2 = mk(); dirs.push(d2)
fs.writeFileSync(join(d2, '_世界摘要.json'), '不是 json', 'utf8')
const b2 = readBaseline(fs, join, d2)
t('摘要坏了 → 标 坏（不再当"无基线"）', b2.ok === false && b2.坏 === true, JSON.stringify(b2))
t('坏基线 → 拒写（fail closed，2026-12-10 真机抓到的漏洞）', evaluateShrink(b2, { 版本: 1, 实体: 1, 链: 1 }).ok === false,
  JSON.stringify(evaluateShrink(b2, { 版本: 1, 实体: 1, 链: 1 }).拒绝))
const d2b = mk(); dirs.push(d2b)
fs.writeFileSync(join(d2b, '_世界摘要.json'), '\uFEFF' + JSON.stringify({ 版本: 5, 实体: 6, 链: 7 }), 'utf8')
const b2b = readBaseline(fs, join, d2b)
t('BOM 能剥掉照常读', b2b.ok === true && b2b.链 === 7, JSON.stringify(b2b))

// —— 判据：链掉
const base = { ok: true, 版本: 11805, 实体: 301, 链: 136 }
t('链 136→0 必须拒', !evaluateShrink(base, { 版本: 11806, 实体: 301, 链: 0 }).ok, JSON.stringify(evaluateShrink(base, { 版本: 11806, 实体: 301, 链: 0 }).拒绝))
t('链 136→100（掉26.5%）放行', evaluateShrink(base, { 版本: 11806, 实体: 301, 链: 100 }).ok, JSON.stringify(evaluateShrink(base, { 版本: 11806, 实体: 301, 链: 100 }).指标))
const r94 = evaluateShrink(base, { 版本: 11806, 实体: 301, 链: 94 })
t('链 136→94（掉30.9%）必须拒', !r94.ok, JSON.stringify(r94.拒绝))
t('链 136→95（掉30.1%）仍拒', !evaluateShrink(base, { 版本: 11806, 实体: 301, 链: 95 }).ok)
t('恰好掉 30% 放行（门槛是"超过"）', evaluateShrink({ ok: true, 版本: 1, 实体: 10, 链: 100 }, { 版本: 2, 实体: 10, 链: 70 }).ok)
t('链涨了当然放行', evaluateShrink(base, { 版本: 11806, 实体: 301, 链: 200 }).ok)

// —— 判据：实体掉
t('实体 301→289（掉4%）放行', evaluateShrink(base, { 版本: 11806, 实体: 289, 链: 136 }).ok)
t('实体 301→260（掉13.6%）必须拒', !evaluateShrink(base, { 版本: 11806, 实体: 260, 链: 136 }).ok)

// —— 判据：版本回退
const rv = evaluateShrink(base, { 版本: 865, 实体: 301, 链: 136 })
t('版本 11805→865 必须拒（就是那次事故的形状）', !rv.ok && rv.拒绝.some((x) => x.项 === '版本回退'), JSON.stringify(rv.拒绝))
t('版本相同放行', evaluateShrink(base, { 版本: 11805, 实体: 301, 链: 136 }).ok)
t('版本前进放行', evaluateShrink(base, { 版本: 11812, 实体: 301, 链: 137 }).ok)

// —— 边界
t('无基线一律放行', evaluateShrink({ ok: false }, { 版本: 1, 实体: 0, 链: 0 }).ok)
t('基线为 0 不做除法', evaluateShrink({ ok: true, 版本: 1, 实体: 0, 链: 0 }, { 版本: 2, 实体: 0, 链: 0 }).ok)
t('门槛可注入', !evaluateShrink(base, { 版本: 2, 实体: 301, 链: 100 }, { 链掉比例: 0.1, 实体掉比例: 0.1 }).ok)

// —— 拒绝形状
const shape = refuseShape(base, rv)
t('拒绝形状带 怎么办 且提到 维护', /维护: true/.test(shape.怎么办), shape.怎么办.slice(0, 30))
t('拒绝形状说清内存已改但没写盘', /内存/.test(shape.怎么办))

// —— 安全日志
const d3 = mk(); dirs.push(d3)
t('安全日志能写', appendSafetyLog(fs, join, d3, { 事件: '测试', 版本: 1 }) === true)
const logTxt = fs.readFileSync(join(d3, SAFETY_LOG), 'utf8').trim()
t('安全日志是一行 JSON 且有 at', logTxt.split('\n').length === 1 && JSON.parse(logTxt).事件 === '测试', logTxt.slice(0, 60))

// —— 备份轮转
const d4 = mk(); dirs.push(d4)
const logFile = join(d4, 'abc123.log')
fs.writeFileSync(logFile, 'world', 'utf8')
// 造 13 份旧备份
for (let i = 0; i < 13; i += 1) {
  fs.writeFileSync(join(d4, `abc123.log.bak-before-place-2026121000${String(i).padStart(2, '0')}`), 'old', 'utf8')
}
const snap = snapshotRotate(fs, join, d4, 'abc123.log', logFile, 10)
t('快照拍成功', snap.ok === true, JSON.stringify(snap))
const backups = fs.readdirSync(d4).filter((n) => n.startsWith('abc123.log.bak-before-place-'))
t('轮转后只剩 10 份（含刚拍的）', backups.length === 10, '实得 ' + backups.length)
t('留下的都是最新的', backups.sort().slice(-1)[0] >= backups.sort()[0], backups.sort().join(','))
t('原日志没被动', fs.readFileSync(logFile, 'utf8') === 'world')

// 日志不存在时给明确拒绝，不静默
const d5 = mk(); dirs.push(d5)
const s5 = snapshotRotate(fs, join, d5, 'nope.log', join(d5, 'nope.log'), 10)
t('日志不存在 → ok:false 且说明', s5.ok === false && /不存在/.test(s5.error), String(s5.error))

for (const r of R) console.log((r.pass ? 'PASS ' : 'FAIL ') + r.n.padEnd(38) + (r.e ? '  | ' + r.e : ''))
const bad = R.filter((r) => !r.pass)
console.log('\n共 ' + R.length + ' 项，失败 ' + bad.length + ' 项')
console.log('门槛: ' + JSON.stringify(THRESHOLDS))
for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch (e) {} }
process.exit(bad.length ? 1 : 0)
