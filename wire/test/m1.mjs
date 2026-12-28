// 07 §九 的最小验收（M1）。不开浏览器、不依赖外部运行时。
// 判据：规则若「从不拒绝」⟹ 闸是装饰 ⟹ 进程必须非 0 退出。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createWorld, checksumOf, FIELDS, canonical } from '../world.mjs'

let pass = 0, fail = 0
const ok = (n, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${n}  ${extra}`) }
  else { fail++; console.log(`  FAIL ${n}  ${extra}`) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wire-m1-'))
const file = path.join(dir, 'world_delta.log')

const E1 = {
  id: 'e1', type: 'wall', bbox: [0, 0, 0, 3, 1, 3], material: 3,
  anchored: true, tags: ['墙'], links: [],
}

console.log('[1] add：十五字段')
const w = createWorld()
const r1 = w.add(E1)
ok('add 成功', r1.success === true, JSON.stringify(r1))
const e1 = w.get('e1')
const stored = FIELDS.filter((f) => f !== 'checksum').every((f) => e1 && e1[f] !== undefined)
ok('14 个存储字段齐全', stored)
ok('第 15 个 checksum 可算', typeof checksumOf(e1) === 'string' && checksumOf(e1).length === 16, checksumOf(e1))
// 【第 15 个键落在实体上】不然 chk_log_audit 的「checksum 为空」没有判据
ok('实体自带 checksum 键，且 = checksumOf(实体)', e1.checksum === checksumOf(e1), String(e1.checksum))
ok('实体恰好 15 个键（不多不少）', Object.keys(e1).sort().join(',') === [...FIELDS].sort().join(','), Object.keys(e1).length + ' 键')
ok('canonical() 不含 checksum（否则自己算自己）', !canonical(e1).includes('checksum'))

console.log('[1b] 只读字段一律拒收（id/version/updated_at/actor/damaged/checksum）')
const RO = ['id', 'version', 'updated_at', 'actor', 'damaged', 'checksum']
const snap1 = JSON.stringify(w.get('e1'))
const sum1b = w.checksum(), ver1b = w.worldVersion(), n1b = w.deltas().length
const roRes = RO.map((k) => w.update('e1', { [k]: k === 'version' ? 9 : 'x' }))
ok('六个只读字段全被拒，error_code=readonly_field',
  roRes.every((r) => r.success === false && r.error_code === 'readonly_field'), roRes.map((r) => r.error_code).join(','))
ok('拒收时点名那个字段', roRes.every((r, i) => r.message.includes(RO[i])))
ok('拒收带可执行建议', roRes.every((r) => typeof r.suggested_fix === 'string' && r.suggested_fix.length > 0))
ok('零副作用：实体原样、版本号/日志/checksum 都没动',
  JSON.stringify(w.get('e1')) === snap1 && w.worldVersion() === ver1b && w.deltas().length === n1b && w.checksum() === sum1b)
// 只读字段和合法字段混在一批：合法那个也不许先落地（校验与落盘分开）
const mix = w.update('e1', { material: 99, id: 'zz' })
ok('混批：只读字段照样拒，且合法字段没落地',
  mix.success === false && mix.error_code === 'readonly_field' && w.get('e1').material === 3 && w.get('e1').id === 'e1')
ok('反例：可写字段照常能改（不是把所有 update 一刀切拒）',
  w.update('e1', { material: 3, tags: ['墙'] }).success === true && w.get('e1').material === 3)

console.log('[1c] 缺字段拒收：不许用默认值兜（尤其 anchored）')
const wm = createWorld()
const vmx = wm.worldVersion()
const FULL = { id: 'x1', type: 'wall', bbox: [10, 6, 10, 2, 1, 2], material: 3 }
const missAnch = wm.add({ ...FULL })
ok('缺 anchored → missing_field（旧写法 anchored!==false 会兜成 true 放过）',
  missAnch.success === false && missAnch.error_code === 'missing_field' && /anchored/.test(missAnch.message), JSON.stringify(missAnch).slice(0, 80))
ok('missing_field 带可执行建议', typeof missAnch.suggested_fix === 'string' && missAnch.suggested_fix.length > 0, missAnch.suggested_fix)
ok('缺字段零副作用：没进世界、版本号没动', wm.get('x1') === null && wm.worldVersion() === vmx)
ok('反例：同一实体给了 anchored:false → 落到规则上（rule_violated，不是 missing_field）',
  (() => { const r = wm.add({ ...FULL, anchored: false }); return r.success === false && r.error_code === 'rule_violated' })())
ok('反例：给了 anchored:true → 放行（不是把悬空实体一律拒）', wm.add({ ...FULL, id: 'x2', anchored: true }).success === true)
ok('anchored 显式给 false 就存 false（不再被 !== false 改写）',
  wm.add({ id: 'x3', type: 'wall', bbox: [20, 0, 20, 1, 1, 1], material: 3, anchored: false }).success === true
  && wm.get('x3').anchored === false)
const missMat = wm.add({ id: 'x4', type: 'wall', bbox: [0, 0, 0, 1, 1, 1], anchored: true })
ok('缺 material → missing_field（旧代码默认 stone）',
  missMat.success === false && missMat.error_code === 'missing_field' && /material/.test(missMat.message))
ok('入参给 version/damaged 也被忽略（world 自己产生）',
  (() => {
    const r = wm.add({ id: 'x5', type: 'wall', bbox: [30, 0, 30, 1, 1, 1], material: 3, anchored: true, version: 77, damaged: true, updated_at: 999, checksum: 'fake' })
    const e = wm.get('x5')
    return r.success === true && e.version === 1 && e.damaged === false && e.updated_at === 1 && e.checksum !== 'fake'
  })())

console.log('[1d] updated_at 用逻辑钟，不用墙上时间')
const wt = createWorld()
wt.add({ id: 't1', type: 'wall', bbox: [0, 0, 0, 1, 1, 1], material: 3, anchored: true })
const t0 = wt.get('t1').updated_at
wt.update('t1', { material: 9 })
const t1 = wt.get('t1').updated_at
wt.update('t1', { material: 8 })
const t2 = wt.get('t1').updated_at
ok('updated_at 初值非 0（canonical 里的 upd= 不再常量）', Number.isInteger(t0) && t0 > 0, String(t0))
ok('两次 update 严格递增', t2 > t1 && t1 > t0, `${t0} < ${t1} < ${t2}`)
ok('不是墙上时间（< 1e6，且不是 13 位毫秒）', t2 < 1e6, String(t2))
ok('同一份输入跑两次 → updated_at 相同（可复现）',
  (() => {
    const f = () => { const x = createWorld(); x.add({ id: 't1', type: 'wall', bbox: [0, 0, 0, 1, 1, 1], material: 3, anchored: true }); x.update('t1', { material: 9 }); return x.get('t1').updated_at }
    return f() === f()
  })())

console.log('[2] update：改材质 + 版本 +1')
const v0 = w.get('e1').version          // ← 存原始值，不能存对象引用（存引用会读到更新后的值）
const r2 = w.update('e1', { material: 34 })
ok('update 成功', r2.success === true)
ok('材质 3 → 34', w.get('e1').material === 34)
ok('version 递增', w.get('e1').version === v0 + 1, `${v0} → ${w.get('e1').version}`)

console.log('[3] 一条真会拒绝的规则（含一个该放行的反例）')
const floating = { id: 'e2', type: 'slab', bbox: [10, 6, 10, 2, 1, 2], material: 3, anchored: false, links: [] }
const r3 = w.add(floating)
ok('悬空且孤立 → 被拒绝', r3.success === false && r3.error_code === 'rule_violated', JSON.stringify(r3))
ok('拒绝时点名 violated=anchored', Array.isArray(r3.violated) && r3.violated[0] === 'anchored')
ok('世界没被写入', w.get('e2') === null)
// 反例：同样悬空，但有 links（挑檐靠横向连接支撑）——必须放行
const eave = { id: 'e3', type: 'eave', bbox: [20, 6, 20, 2, 1, 2], material: 3, anchored: false, links: [{ to: 'e1', kind: 'support' }] }
const r3b = w.add(eave)
ok('反例：悬空但有 links → 放行', r3b.success === true, JSON.stringify(r3b))

console.log('[4] remove：墓碑不真删')
const r4 = w.remove('e1')
ok('remove 成功', r4.success === true)
ok('get 仍拿得到（墓碑）', w.get('e1') !== null && w.get('e1').removed === true)
ok('list 不含它', !w.list().some((e) => e.id === 'e1'))

console.log('[5] 存盘 → 清空 → 读回 → 重放：checksum 必须相等')
const before = w.checksum()
const sv = w.save(file)
ok('存了 delta 日志', sv.ok === true && sv.deltas > 0, `${sv.deltas} 条`)
const w2 = createWorld()
w2.load(file)
const after = w2.checksum()
ok('checksum 相等', before === after, `${before} vs ${after}`)
ok('世界版本号一致', w.stats().version === w2.stats().version, `v${w.stats().version}`)
// 派生字段（updated_at/checksum）没有自己的 delta 条目，重放必须按同一规则重建，
// 不然重放出来的实体少两个键 → checksumOf 必不同 → chk_replay_rollback 每次 load 都报漂移
ok('重放后两个派生字段被重建（checksum 键在、= checksumOf；updated_at = 自己的 version）',
  w2.get('e3') && w2.get('e3').checksum === checksumOf(w2.get('e3')) && w2.get('e3').updated_at === w2.get('e3').version,
  `chk=${w2.get('e3') && w2.get('e3').checksum} upd=${w2.get('e3') && w2.get('e3').updated_at}`)

console.log('[6] 反例：同内容、不同插入顺序 → checksum 必须相等')
const A = createWorld(), B = createWorld()
const mk = (id, x) => ({ id, type: 'node', bbox: [x, 0, 0, 1, 1, 1], material: 1, anchored: true, tags: ['a', 'b'], links: [{ to: 'z', kind: 'k' }] })
A.add(mk('n1', 1)); A.add(mk('n2', 2))
B.add(mk('n2', 2)); B.add(mk('n1', 1))
ok('插入顺序不同，checksum 相同', A.checksum() === B.checksum(), `${A.checksum()} vs ${B.checksum()}`)
// 再来一次：tags/links 顺序不同
const C = createWorld(), D = createWorld()
C.add({ id: 'm', type: 'node', bbox: [0, 0, 0, 1, 1, 1], material: 1, anchored: true, tags: ['x', 'y'], links: [{ to: 'a', kind: 'p' }, { to: 'b', kind: 'q' }] })
D.add({ id: 'm', type: 'node', bbox: [0, 0, 0, 1, 1, 1], material: 1, anchored: true, tags: ['y', 'x'], links: [{ to: 'b', kind: 'q' }, { to: 'a', kind: 'p' }] })
ok('tags/links 顺序不同，checksum 相同', C.checksum() === D.checksum())

console.log('[7] 浮点坐标必须被拒')
try {
  createWorld().add({ id: 'f', type: 'node', bbox: [0.1 + 0.2, 0, 0, 1, 1, 1], material: 1, anchored: true })
  ok('浮点坐标被拒', false, '没有抛错 ← 会毁 checksum')
} catch (e) {
  ok('浮点坐标被拒', true, e.message.slice(0, 30))
}

console.log(`\n${pass} pass, ${fail} fail`)
// §九 L223：规则从不拒绝 = 闸是装饰 = 不算过
if (fail > 0) process.exit(1)
process.exit(0)
