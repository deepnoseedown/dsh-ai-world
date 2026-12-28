// M2 验收：六检查器逐个「必须报警 / 不许报警」，外加系统级「不短路」。
// 判据：任一检查器「从不报警」⟹ 硬门是装饰 ⟹ 进程必须非 0 退出。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createWorld, canonical } from '../world.mjs'
import { runAll, CHECKERS } from '../checkers.mjs'

let pass = 0, fail = 0
const ok = (n, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${n}  ${extra}`) }
  else { fail++; console.log(`  FAIL ${n}  ${extra}`) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wire-m2-'))
const checker = (name) => CHECKERS.find((c) => c.name === name)
const only = (name, world, opts) => checker(name).check(world, opts || {})
const base = (id, extra) => Object.assign({ id, type: 'node', bbox: [0, 0, 0, 1, 1, 1], material: 3, anchored: true }, extra || {})
// 造日志用例：add 那条 delta 的 new 必须是真的 canonical 串，否则「重放」无从谈起
const addLine = (w, id, seq) => {
  const e = w.get(id)
  return { seq, id, act: 'add', field: null, old: null, new: canonical(e), at: seq, actor: e.actor || 'ai' }
}
const writeLog = (name, lines) => {
  const file = path.join(dir, name)
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf8')
  return file
}
const loadWorld = (file) => { const w = createWorld(); w.load(file); return w }

console.log('[1] runAll 形状：干净世界六项全过')
const clean = createWorld()
clean.add(base('a', { type: 'wall', bbox: [0, 0, 0, 2, 1, 2] }))
clean.add(base('b', { type: 'floor', bbox: [0, 0, 0, 4, 1, 4], material: 1, links: [{ to: 'a', kind: 'support' }] }))
clean.update('b', { material: 9 })
const sum1 = clean.checksum(), ver1 = clean.worldVersion(), n1 = clean.list().length
const r0 = runAll(clean)
ok('检查器只读：runAll 前后 checksum／版本／实体数都不变',
  clean.checksum() === sum1 && clean.worldVersion() === ver1 && clean.list().length === n1,
  `${sum1}@v${ver1}/${n1}`)
ok('干净世界 0 违反', r0.violated.length === 0, JSON.stringify(r0.violated))
ok('pass 收齐六项', CHECKERS.length === 6 && r0.pass.length === 6, r0.pass.join(','))
ok('report 逐个点名', CHECKERS.every((c) => r0.report.includes(c.name)))
ok('report 结论行标「全过」', /结论 全过/.test(r0.report), r0.report.split('\n').pop())

console.log('[2] chk_replay_rollback：重放 checksum ≠ 当前')
const w2 = createWorld()
w2.add(base('r1', { type: 'wall', bbox: [0, 0, 0, 2, 1, 2] }))
const before2 = w2.checksum()
ok('反例：日志与状态一致 → 不报警', only('chk_replay_rollback', w2).length === 0)
w2.get('r1').bbox = [5, 0, 0, 2, 1, 2]            // 绕开日志直接改：日志推不出这个状态
ok('篡改坐标后世界 checksum 变了', w2.checksum() !== before2, `${before2} → ${w2.checksum()}`)
const v2 = only('chk_replay_rollback', w2)
ok('正例：重放 ≠ 当前 → 报 1 处', v2.length === 1, v2.join(' | '))
ok('detail 点名 checksum', /checksum/.test(v2[0] || ''))
// 07 L63 第二句「恢复后 ≠ 快照记录值」
const w2b = createWorld()
w2b.add(base('s1'))
ok('反例：快照与恢复值一致 → 不报警', only('chk_replay_rollback', w2b, { snapshot: w2b.checksum() }).length === 0)
const v2c = only('chk_replay_rollback', w2b, { snapshot: '0123456789abcdef' })
ok('正例：快照不符 → 报警', v2c.length === 1 && /快照/.test(v2c[0]), v2c.join(' | '))
const r2 = runAll(w2)
ok('单处篡改只报 1 处、且只有它（不连坐）', r2.violated.length === 1 && r2.violated[0].check === 'chk_replay_rollback', JSON.stringify(r2.violated))

console.log('[3] chk_ref_restore：links[].to 不在存活集')
  // 【宽松世界】这一组要测「引用悬空」这条检查器，所以必须先能把悬空引用造出来。
  // 严格世界从 L3 规则那一层就拒了（ref_exists），检查器永远收不到这种世界。
  // 用 strict:false 明确承认"这个世界不设防"，而不是给 add 开一个随手可用的后门参数。
  const w3 = createWorld({ strict: false })
w3.add(base('p'))
w3.add(base('q', { links: [{ to: 'p', kind: 'support' }] }))
ok('反例：指向存活实体 → 不报警', only('chk_ref_restore', w3).length === 0)
w3.add(base('dangling', { links: [{ to: 'nope', kind: 'support' }] }))
const v3 = only('chk_ref_restore', w3)
ok('正例：指向不存在的 id → 报 1 处', v3.length === 1 && /dangling/.test(v3[0]), v3.join(' | '))
w3.add(base('tomb'))
w3.remove('tomb')
w3.add(base('ref_tomb', { links: [{ to: 'tomb', kind: 'support' }] }))
const v3b = only('chk_ref_restore', w3)
ok('墓碑目标也算不在存活集 → 共 2 处', v3b.length === 2 && v3b.some((d) => /ref_tomb/.test(d)), v3b.join(' | '))

console.log('[4] chk_log_audit：改动无日志条目 / actor 为空')
const w4 = createWorld()
w4.add(base('l1'))
w4.update('l1', { material: 9 })
ok('反例：add+update 都留了日志 → 不报警', only('chk_log_audit', w4).length === 0)
w4.get('l1').version += 1                        // 版本前移，但没有对应日志条目
const v4 = only('chk_log_audit', w4)
ok('正例：有改动无日志条目 → 报 1 处', v4.length === 1 && /l1/.test(v4[0]), v4.join(' | '))
const w4b = createWorld()
w4b.add(base('l2'))
w4b.get('l2').actor = ''
const v4b = only('chk_log_audit', w4b)
ok('正例：actor 为空 → 报 1 处', v4b.length === 1 && /actor/.test(v4b[0]), v4b.join(' | '))
ok('现场：干净世界不被误报（把 actor 改回）', (w4b.get('l2').actor = 'ai', only('chk_log_audit', w4b).length === 0))

console.log('[4b] chk_log_audit 的「updated_at·checksum 为空」一格：数据面必须在')
// §四 L65 那一行有两格：日志条目 / updated_at·actor·checksum 为空。
// 后一格要先「有值」才判得动 —— 实体不带这两个键，那格永远是假空（判据无从落地）。
const l1 = w4.get('l1')
ok('实体带非空 updated_at（整数逻辑钟，不是 0）', Number.isInteger(l1.updated_at) && l1.updated_at > 0, String(l1.updated_at))
ok('实体带非空 checksum（16 位 hex）', /^[0-9a-f]{16}$/.test(l1.checksum || ''), String(l1.checksum))
ok('两个键都能从检查器的读面拿到（world.get，不用新管道）',
  'updated_at' in w4.get('l1') && 'checksum' in w4.get('l1'))
// 反例：把 updated_at 归零 → 判据有东西可判（不是「永远非空所以永远不报」）
const w4c = createWorld()
w4c.add(base('l3'))
w4c.get('l3').updated_at = 0
ok('反例：updated_at 归零后确实读得出空（判据不是恒真）', w4c.get('l3').updated_at === 0)
// 派生字段必须能从日志重建，否则 chk_replay_rollback 会对每一次 load 误报（假警报比不报更糟）
const w4d = createWorld()
w4d.add(base('l4'))
w4d.update('l4', { material: 5 })
ok('反例：updated_at/checksum 是派生量 → 重放后仍一致，重放检查器不报警',
  only('chk_replay_rollback', w4d).length === 0, only('chk_replay_rollback', w4d).join(' | '))
// 正例：绕过日志直接改 updated_at → 重放推不出 → 必须报警（证明它真在重放判定面上）
const w4e = createWorld()
w4e.add(base('l5'))
w4e.update('l5', { material: 5 })
w4e.get('l5').updated_at = 99
const v4e = only('chk_replay_rollback', w4e)
ok('正例：绕过日志改 updated_at → 重放 ≠ 当前 → 报 1 处', v4e.length === 1 && /checksum/.test(v4e[0]), v4e.join(' | '))

console.log('[5] chk_atomic：失败必须零副作用（版本号不许动）')
const w5 = createWorld()
const newE = base('x', { type: 'wall' })
const n5a = w5.worldVersion()
const add5 = w5.add(newE)
ok('成功 add → 版本号 +1', add5.success === true && w5.worldVersion() === n5a + 1, `${n5a} → ${w5.worldVersion()}`)
const n5b = w5.worldVersion()
const dup5 = w5.add(newE)                        // 重复 id：失败的 add
ok('重复 id 的 add 被拒', dup5.success === false && dup5.error_code === 'duplicate_id', JSON.stringify(dup5))
ok('失败零副作用：版本号没变、日志没长', w5.worldVersion() === n5b && w5.deltas().length === 1, `v=${w5.worldVersion()} 日志=${w5.deltas().length}`)
const u5 = w5.update('nope', { material: 1 })
ok('update 不存在的 id 失败且版本号没变', u5.success === false && w5.worldVersion() === n5b)
w5.remove('x')
const n5c = w5.worldVersion()
const rm5 = w5.remove('x')
ok('重复 remove 失败且版本号没变', rm5.success === false && w5.worldVersion() === n5c)
ok('成功的写只走日志：版本号 = 日志条数', w5.worldVersion() === w5.deltas().length, `v=${w5.worldVersion()} 日志=${w5.deltas().length}`)
const v5 = only('chk_atomic', w5)
ok('反例：这串失败操作之后 → 不报警', v5.length === 0, v5.join(' | '))
// 正例①：版本号前移但没留条目（seq 跳号）
const rg = createWorld()
rg.add(base('g1'))
rg.add(base('g2', { bbox: [2, 0, 0, 1, 1, 1] }))
const wg = loadWorld(writeLog('gap.log', [
  addLine(rg, 'g1', 1),
  addLine(rg, 'g2', 2),
  { seq: 4, id: 'g2', act: 'remove', field: null, old: null, new: null, at: 4, actor: 'ai' },
]))
const vg = only('chk_atomic', wg)
ok('正例：seq 跳号（版本前移无条目）→ 报警', vg.length === 1 && /账目/.test(vg[0]), vg.join(' | '))
// 正例②：写了字段却没提交 version（version 停在 before/after 之间）
const rh = createWorld()
rh.add(base('h1'))
const wh = loadWorld(writeLog('half.log', [
  addLine(rh, 'h1', 1),
  { seq: 2, id: 'h1', act: 'update', field: 'material', old: '3', new: '34', at: 2, actor: 'ai' },
]))
ok('半截写确实改到了字段', wh.get('h1').material === 34, String(wh.get('h1').material))
const vh = only('chk_atomic', wh)
ok('正例：半截写 → 报警', vh.length === 1 && /半截/.test(vh[0]), vh.join(' | '))

console.log('[6] chk_determinism：两次 checksum 不等 / id 冲突')
const w6 = createWorld()
w6.add(base('d1'))
w6.add(base('d2', { bbox: [3, 0, 0, 1, 1, 1] }))
ok('反例：正常世界 → 不报警', only('chk_determinism', w6).length === 0)
const before6 = w6.checksum()
w6.get('d1').bbox = [7, 0, 0, 1, 1, 1]
ok('确定性负例：篡改坐标后 checksum 必变', w6.checksum() !== before6, `${before6} → ${w6.checksum()}`)
ok('但两次连算仍相等（坐标漂移不是确定性问题）', w6.checksum() === w6.checksum())
ok('所以坐标篡改不该让 chk_determinism 报警（该由 chk_replay_rollback 报）', only('chk_determinism', w6).length === 0)
let flakyN = 0
const flaky = {
  list: () => [], get: () => null, deltas: () => [], worldVersion: () => 0,
  stats: () => ({ entities: 0, deltas: 0, version: 0 }),
  checksum: () => 'c' + (flakyN++ % 2),
}
const v6 = only('chk_determinism', flaky)
ok('正例：连续两次 checksum 不等 → 报警', v6.length === 1 && /checksum/.test(v6[0]), v6.join(' | '))
const w6b = createWorld()
w6b.add(base('i1'))
w6b.add(base('i2', { bbox: [3, 0, 0, 1, 1, 1] }))
w6b.get('i2').id = 'i1'                          // 两个存活实体共用一个 id
const v6b = only('chk_determinism', w6b)
ok('正例：id 冲突 → 报警', v6b.length === 1 && /id 冲突/.test(v6b[0]), v6b.join(' | '))

console.log('[7] chk_asset_detached：remove 过的 id 查到空')
const w7 = createWorld()
w7.add(base('k1'))
w7.remove('k1')
ok('remove 后按 id 查得到墓碑', w7.get('k1') !== null && w7.get('k1').removed === true)
ok('反例：查到墓碑 → 不报警', only('chk_asset_detached', w7).length === 0)
const rk = createWorld()
rk.add(base('k2'))
const wk = loadWorld(writeLog('gone.log', [
  addLine(rk, 'k2', 1),
  { seq: 2, id: 'k3', act: 'remove', field: null, old: null, new: null, at: 2, actor: 'ai' }, // 删的 id 从没 add 过
]))
const v7 = only('chk_asset_detached', wk)
ok('正例：remove 过的 id 查到 null → 报警', v7.length === 1 && /k3/.test(v7[0]), v7.join(' | '))

console.log('[8] 系统级：一次造 2 处违反，runAll 必须报全（不短路）')
const r8src = createWorld({ strict: false })   // 同上：这里要造一个"引用悬空"的源世界
r8src.add(base('A', { type: 'wall', links: [{ to: 'ghost', kind: 'support' }] }))   // 违反①：引用悬空
const w8 = loadWorld(writeLog('sys.log', [
  addLine(r8src, 'A', 1),
  { seq: 2, id: 'ZZ', act: 'remove', field: null, old: null, new: null, at: 2, actor: 'ai' }, // 违反②：墓碑丢了
]))
const r8 = runAll(w8)
ok('violated.length === 2', r8.violated.length === 2, JSON.stringify(r8.violated))
const kinds8 = [...new Set(r8.violated.map((v) => v.check))]
ok('两处来自两个不同检查器', kinds8.length === 2 && kinds8.includes('chk_ref_restore') && kinds8.includes('chk_asset_detached'), kinds8.join(','))
ok('pass + 违反 = 6（六项全跑）', r8.pass.length + kinds8.length === 6, `${r8.pass.length} pass + ${kinds8.length} 类违反`)
ok('重放检查器在这里 pass（2 处违反不是重放漂移造的）', r8.pass.includes('chk_replay_rollback'))
ok('report 标「2 处违反」并点名两类', /2 处违反/.test(r8.report) && kinds8.every((n) => r8.report.includes(n)), r8.report.split('\n').pop())
// 崩溃也不许带停别人（同一条不短路）
const boom = {
  list: () => [], get: () => null, deltas: () => [], worldVersion: () => 0,
  stats: () => ({ entities: 0, deltas: 0, version: 0 }),
  checksum: () => { throw new Error('boom') },
}
const r8b = runAll(boom)
ok('一个检查器崩溃：其余照跑（4 pass + 2 violated）', r8b.pass.length === 4 && r8b.violated.length === 2, `${r8b.pass.length}/${r8b.violated.length}`)
ok('崩溃被记成违反而不是抛出', r8b.violated.every((v) => /崩溃/.test(v.detail)), r8b.violated.map((v) => v.detail).join(' | '))

console.log(`\n${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
process.exit(0)
