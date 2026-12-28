// M7 验收：B 契约 7 字段 / L6.query·edit / schema_version 读时迁移 / chunks 分组。
// 判据：任一条「从不拒绝」或「失败还有副作用」⟹ 契约层是装饰 ⟹ 进程必须非 0 退出。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { createWorld, SCHEMA_VERSION, checksumOf } from '../world.mjs'
import { mainChunkOf } from '../chunk.mjs'
import { validate } from '../checkers.mjs'

let pass = 0, fail = 0
const ok = (n, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${n}  ${extra}`) }
  else { fail++; console.log(`  FAIL ${n}  ${extra}`) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wire-m7-'))
const base = (id, extra) => Object.assign({ id, type: 'node', bbox: [0, 0, 0, 1, 1, 1], material: 3, anchored: true }, extra || {})

// B 契约 7 字段（07 §三 L41–58）：成功与失败都必须带齐
const SEVEN = ['success', 'error_code', 'message', 'affected_entities', 'violated_constraints', 'version_before', 'suggested_fix']
const has7 = (r) => !!r && typeof r === 'object' && SEVEN.every((k) => Object.prototype.hasOwnProperty.call(r, k))
// violated_constraints 必须是 [{check,detail}]，不是字符串数组
const vcOk = (r, need = true) => Array.isArray(r.violated_constraints)
  && (!need || r.violated_constraints.length > 0)
  && r.violated_constraints.every((v) => v && typeof v.check === 'string' && v.check
    && typeof v.detail === 'string' && v.detail.length > 0 && !Array.isArray(v))

console.log('[1] 成功路径：7 字段齐全、error_code=null、version_before 是操作前的值')
const w1 = createWorld()
const a1 = w1.add(base('a1'))
ok('add 成功且 7 字段齐全', has7(a1) && a1.success === true, JSON.stringify(a1).slice(0, 90))
ok('成功时 error_code === null', a1.error_code === null)
ok('成功时 suggested_fix === null（不编）', a1.suggested_fix === null)
ok('add 的 version_before = 0（操作前），操作后世界版本 1', a1.version_before === 0 && w1.worldVersion() === 1, `vb=${a1.version_before} after=${w1.worldVersion()}`)
ok('成功时 violated_constraints 为空数组', Array.isArray(a1.violated_constraints) && a1.violated_constraints.length === 0)
const a2 = w1.add(base('a2', { bbox: [4, 0, 0, 1, 1, 1], links: [{ to: 'a1', kind: 'support' }] }))
ok('第二个 add 的 version_before = 1', a2.version_before === 1 && a2.success === true, `vb=${a2.version_before}`)
const u1 = w1.update('a1', { material: 9 })
ok('update 成功且 7 字段齐全', has7(u1) && u1.success === true && u1.error_code === null)
ok('update 的 version_before = 2（操作前）', u1.version_before === 2, `vb=${u1.version_before}`)
ok('update 的 affected_entities 含被牵连的引用方 a2', u1.affected_entities.includes('a1') && u1.affected_entities.includes('a2'), u1.affected_entities.join(','))
const r1 = w1.remove('a1')
ok('remove 成功且 7 字段齐全（墓碑）', has7(r1) && r1.success === true && r1.tombstone === true && r1.version_before === w1.worldVersion() - 1)
ok('remove 的 affected_entities 含引用方 a2', r1.affected_entities.includes('a2'), r1.affected_entities.join(','))

console.log('[2] 失败路径：悬空孤立实体 → 7 字段、violated_constraints 结构、suggested_fix、版本号不变')
const w2 = createWorld()
w2.add(base('ok1'))
const sum2 = w2.checksum(), v2 = w2.worldVersion(), n2 = w2.deltas().length
const bad2 = w2.add({ id: 'orphan', type: 'slab', bbox: [10, 6, 10, 2, 1, 2], material: 3, anchored: false, links: [] })
ok('被拒绝且 7 字段齐全', has7(bad2) && bad2.success === false, JSON.stringify(bad2).slice(0, 90))
ok('error_code = rule_violated', bad2.error_code === 'rule_violated')
ok('violated_constraints 是 [{check,detail}]', vcOk(bad2) && bad2.violated_constraints[0].check === 'anchored', JSON.stringify(bad2.violated_constraints))
ok('suggested_fix 非空且可执行', typeof bad2.suggested_fix === 'string' && bad2.suggested_fix.length > 0, bad2.suggested_fix)
ok('affected_entities 为空（什么都没受影响）', Array.isArray(bad2.affected_entities) && bad2.affected_entities.length === 0)
ok('version_before 是操作前的值', bad2.version_before === v2, `vb=${bad2.version_before} v=${v2}`)
ok('零副作用：版本号/日志/checksum/实体表都没变',
  w2.worldVersion() === v2 && w2.deltas().length === n2 && w2.checksum() === sum2 && w2.get('orphan') === null)
// 反例：同样悬空但有 links（挑檐靠横向连接支撑）→ 必须放行
const eave2 = w2.add({ id: 'eave', type: 'eave', bbox: [20, 6, 20, 2, 1, 2], material: 3, anchored: false, links: [{ to: 'ok1', kind: 'support' }] })
ok('反例：悬空但有 links → 放行', eave2.success === true && eave2.error_code === null)
// 其余失败码也要带齐 7 字段，且都不许动版本号
const v2b = w2.worldVersion()
const dup2 = w2.add(base('ok1'))
const nf2 = w2.update('ghost', { material: 1 })
const nr2 = w2.remove('ghost')
const uf2 = w2.update('ok1', { material: 5, nope: 1 })
ok('duplicate_id 失败带齐 7 字段', has7(dup2) && dup2.error_code === 'duplicate_id' && dup2.suggested_fix)
ok('update 不存在的 id 失败带齐 7 字段', has7(nf2) && nf2.error_code === 'not_found' && nf2.suggested_fix)
ok('remove 不存在的 id 失败带齐 7 字段', has7(nr2) && nr2.error_code === 'not_found' && nr2.suggested_fix)
ok('未知字段失败带齐 7 字段', has7(uf2) && uf2.error_code === 'unknown_field' && uf2.suggested_fix)
ok('未知字段失败是零副作用：同批 material 没落地、版本没动',
  w2.get('ok1').material === 3 && w2.worldVersion() === v2b, `material=${w2.get('ok1').material} v=${w2.worldVersion()}`)
ok('反例：合法 update 照常成功', w2.update('ok1', { material: 5 }).success === true && w2.get('ok1').material === 5)

console.log('[3] query：只回结论（count/ids≤20/types/truncated），不回实体对象')
const w3 = createWorld()
for (let i = 0; i < 25; i++) w3.add(base('n' + String(i).padStart(2, '0'), { bbox: [i * 2, 0, 0, 1, 1, 1] }))
for (let i = 0; i < 3; i++) w3.add(base('w' + i, { type: 'wall', bbox: [i, 0, 5, 1, 2, 1], tags: ['墙'] }))
for (let i = 0; i < 2; i++) w3.add(base('f' + i, { type: 'floor', bbox: [0, 0, i + 40, 2, 1, 2] }))
w3.update('w0', { links: [{ to: 'n00', kind: 'support' }] })
const qAll = w3.query()
ok('不带条件：count = 全部存活实体（25+3+2=30）', qAll.count === 30 && qAll.truncated === true, `count=${qAll.count}`)
ok('ids 最多 20 个', qAll.ids.length === 20 && qAll.ids.every((x) => typeof x === 'string'), `${qAll.ids.length}`)
ok('types 是 {type: 数量}', qAll.types.node === 25 && qAll.types.wall === 3 && qAll.types.floor === 2, JSON.stringify(qAll.types))
ok('只回四个键，不回实体对象（结论不出原料）',
  Object.keys(qAll).sort().join(',') === 'count,ids,truncated,types' && !JSON.stringify(qAll).includes('bbox'))
const qNode = w3.query({ type: 'node' })
ok('按 type 过滤：count=25、types={node:25}、truncated', qNode.count === 25 && qNode.types.node === 25 && qNode.truncated === true)
const qWall = w3.query({ type: 'wall' })
ok('反例：数量 ≤20 时 truncated=false 且 ids 全给', qWall.count === 3 && qWall.ids.length === 3 && qWall.truncated === false)
ok('按 tag 过滤：count=3', w3.query({ tag: '墙' }).count === 3)
ok('按 ids 过滤：只认存活集（2 个）', w3.query({ ids: ['n00', 'n01', 'ghost'] }).count === 2)
const qLink = w3.query({ linkTo: 'n00' })
ok('按 linkTo 过滤：指回 n00 的实体 1 个', qLink.count === 1 && qLink.ids[0] === 'w0', JSON.stringify(qLink.ids))
ok('反例：过滤到空集不算失败', (() => { const q = w3.query({ type: 'nope' }); return q.count === 0 && q.ids.length === 0 && q.truncated === false && Object.keys(q.types).length === 0 })())

console.log('[4] edit：含一条失败 op 的批次 → 一条都没落地、at 指向失败那条')
const w4 = createWorld()
w4.add(base('e1'))
const sum4 = w4.checksum(), v4 = w4.worldVersion(), n4 = w4.deltas().length
const r4 = w4.edit([
  { op: 'add', id: 'e2', type: 'wall', bbox: [4, 0, 0, 1, 1, 1], material: 3, anchored: true },
  { op: 'add', id: 'orphan4', type: 'slab', bbox: [10, 6, 10, 2, 1, 2], material: 3, anchored: false, links: [] },
  { op: 'add', id: 'e3', type: 'wall', bbox: [8, 0, 0, 1, 1, 1], material: 3, anchored: true },
])
ok('批次失败：success=false 且带齐 7 字段', has7(r4) && r4.success === false && r4.error_code === 'rule_violated')
ok('at 指向失败那条（第 1 条，0 起）', r4.at === 1, `at=${r4.at}`)
ok('失败条目的 violated_constraints / suggested_fix 照常给', vcOk(r4) && !!r4.suggested_fix)
ok('一条都没落地：checksum 不变', w4.checksum() === sum4, `${sum4} vs ${w4.checksum()}`)
ok('一条都没落地：版本号与日志不变', w4.worldVersion() === v4 && w4.deltas().length === n4, `v=${w4.worldVersion()} log=${w4.deltas().length}`)
ok('e2/e3 都不在实体表', w4.get('e2') === null && w4.get('e3') === null)
ok('回滚后世界无违反（validate 全过）', validate(w4).violated.length === 0, JSON.stringify(validate(w4).violated))
ok('version_before = 批次前的版本号', r4.version_before === v4)
// 抛错（浮点坐标）也必须按失败处理并整体回滚
const w4b = createWorld()
w4b.add(base('q1'))
const sum4b = w4b.checksum(), v4b = w4b.worldVersion()
const r4b = w4b.edit([
  { op: 'add', id: 'q2', type: 'wall', bbox: [4, 0, 0, 1, 1, 1], material: 3, anchored: true },
  { op: 'update', id: 'q1', patch: { bbox: [0.1, 0, 0, 1, 1, 1] } },
])
ok('op 抛错 → 按失败处理且回滚', r4b.success === false && r4b.at === 1 && has7(r4b), JSON.stringify({ at: r4b.at, code: r4b.error_code }))
ok('抛错回滚：q2 不在、checksum/版本不变', w4b.get('q2') === null && w4b.checksum() === sum4b && w4b.worldVersion() === v4b)
ok('抛错回滚后硬门仍全过（没有半截写）', validate(w4b).violated.length === 0, JSON.stringify(validate(w4b).violated))
ok('反例：未知 op 也走失败通道而不是静默跳过',
  (() => { const r = w4b.edit([{ op: 'rename', id: 'q1' }]); return r.success === false && r.error_code === 'bad_op' && r.at === 0 })())

console.log('[5] edit：全成的批次 → applied 数量对、版本号按条数增长')
const w5 = createWorld()
w5.add(base('s1'))
const v5 = w5.worldVersion()
const r5 = w5.edit([
  { op: 'add', id: 's2', type: 'wall', bbox: [4, 0, 0, 1, 1, 1], material: 3, anchored: true },
  { op: 'update', id: 's1', patch: { material: 9 } },
  { op: 'remove', id: 's2' },
])
ok('全成：success=true、error_code=null', has7(r5) && r5.success === true && r5.error_code === null)
ok('applied = 3', r5.applied === 3, String(r5.applied))
ok('版本号按条数增长（add 1 + update 2 + remove 1 = 4 条 delta）', w5.worldVersion() === v5 + 4, `${v5} → ${w5.worldVersion()}`)
ok('version_before = 批次前的版本号', r5.version_before === v5)
ok('affected_entities 是各条并集', ['s1', 's2'].every((id) => r5.affected_entities.includes(id)), r5.affected_entities.join(','))
ok('批量后世界无违反（validate 全过）', validate(w5).violated.length === 0, JSON.stringify(validate(w5).violated))
ok('反例：空批次成功且 applied=0', (() => { const r = w5.edit([]); return r.success === true && r.applied === 0 && r.version_before === w5.worldVersion() })())

console.log('[6] schema_version：新存带 1 / 旧文件当 1 读 / 太新明确拒读')
const file1 = path.join(dir, 'v1.log')
const ws = createWorld()
ws.add(base('sv1', { bbox: [0, 0, 0, 2, 2, 2] }))
ws.update('sv1', { material: 7 })
const sv = ws.save(file1)
const lines = fs.readFileSync(file1, 'utf8').split('\n').filter((l) => l.trim())
ok('save 报 schema_version', sv.ok === true && sv.schema_version === 1)
ok('每一行 delta 都带 schema_version: 1', lines.length > 0 && lines.every((l) => JSON.parse(l).schema_version === 1), `${lines.length} 行`)
ok('反例：正常文件读回来 checksum 相等', (() => { const w = createWorld(); return w.load(file1).ok === true && w.checksum() === ws.checksum() })())
ok('读回再存：字节一致（重放确定性，schema_version 不重复叠）',
  (() => {
    const file1b = path.join(dir, 'v1-again.log')
    const w = createWorld(); w.load(file1); w.save(file1b)
    return fs.readFileSync(file1, 'utf8') === fs.readFileSync(file1b, 'utf8')
  })())
// 手工删掉该字段：当 1 读，不许报错
const file2 = path.join(dir, 'old.log')
fs.writeFileSync(file2, lines.map((l) => { const o = JSON.parse(l); delete o.schema_version; return JSON.stringify(o) }).join('\n') + '\n', 'utf8')
const wOld = createWorld()
const lOld = wOld.load(file2)
ok('旧文件（无 schema_version）照常读', lOld.ok === true && wOld.checksum() === ws.checksum() && wOld.worldVersion() === ws.worldVersion())
// 改成 2：明确失败，不许猜着读
const file3 = path.join(dir, 'v2.log')
fs.writeFileSync(file3, lines.map((l) => { const o = JSON.parse(l); o.schema_version = 2; return JSON.stringify(o) }).join('\n') + '\n', 'utf8')
const wNew = createWorld()
wNew.add(base('keep'))                       // 预置状态：拒读必须零副作用
const sumKeep = wNew.checksum(), vKeep = wNew.worldVersion(), nKeep = wNew.list().length
const lNew = wNew.load(file3)
ok('schema_version=2 → {ok:false, error:"too-new"}', lNew.ok === false && lNew.error === 'too-new', JSON.stringify(lNew))
ok('拒读零副作用：原世界原样保留', wNew.checksum() === sumKeep && wNew.worldVersion() === vKeep && wNew.list().length === nKeep)
ok('SCHEMA_VERSION 当前为 1', SCHEMA_VERSION === 1, String(SCHEMA_VERSION))

console.log('[7] chunks：同 chunk 同组、跨块实体只出现在主块、只读')
const wc = createWorld()
wc.add(base('same1', { bbox: [0, 0, 0, 1, 1, 1] }))
wc.add(base('same2', { bbox: [10, 0, 10, 2, 1, 2] }))
wc.add(base('span', { bbox: [60, 0, 0, 10, 1, 1] }))    // x 60..69 → 跨 chunk 0 与 1
wc.add(base('far', { bbox: [100, 0, 0, 1, 1, 1] }))     // 主块 1,0,0
wc.add(base('dead', { bbox: [0, 0, 0, 1, 1, 1] }))
wc.remove('dead')
const sumC = wc.checksum(), vC = wc.worldVersion(), nC = wc.list().length
const g = wc.chunks()
ok('两个同 chunk 的实体进同一组', (g['0,0,0'] || []).includes('same1') && (g['0,0,0'] || []).includes('same2'), JSON.stringify(g['0,0,0']))
ok('跨块实体归主块（chunk.mjs 最小编号规则）', mainChunkOf(wc.get('span')) === '0,0,0' && (g['0,0,0'] || []).includes('span'))
ok('跨块实体只出现在主块，别处不重复', Object.values(g).flat().filter((id) => id === 'span').length === 1 && !(g['1,0,0'] || []).includes('span'), JSON.stringify(g))
ok('反例：不跨块的实体只在自己主块', (g['1,0,0'] || []).join(',') === 'far', JSON.stringify(g['1,0,0']))
ok('墓碑不进任何块', !Object.values(g).flat().includes('dead'))
ok('chunks 只读：checksum/版本/实体数不变', wc.checksum() === sumC && wc.worldVersion() === vC && wc.list().length === nC)
ok('key 集合确定性（两次调用相同）', JSON.stringify(wc.chunks()) === JSON.stringify(g))

console.log('[8] 回归：m1~m6 必须仍然全绿')
const HERE = path.dirname(fileURLToPath(import.meta.url))
for (const n of [1, 2, 3, 4, 5, 6]) {
  const r = spawnSync(process.execPath, [path.join(HERE, `m${n}.mjs`)], { encoding: 'utf8' })
  const out = (r.stdout || '') + (r.stderr || '')
  const line = (out.match(/^\d+ pass, \d+ fail$/m) || [''])[0]
  ok(`m${n}.mjs 仍然全绿`, r.status === 0 && /0 fail$/.test(line), `${line || '无汇总行'} exit=${r.status}`)
}

console.log('[9] 契约层硬偏离：只读拒收 / 缺字段拒收 / checksum 落实体 / 逻辑钟 / delta at·wall / save 过闸')
// 9.1 只读字段：id 是 L2 存键·L5 索引键·L3 引用·L6 操作数，改名就等于换实体 → 一律拒收
const w9 = createWorld()
w9.add(base('a'))
const sum9 = w9.checksum(), ver9 = w9.worldVersion(), n9 = w9.deltas().length
const rename9 = w9.update('a', { id: 'b' })
ok('update({id:"b"}) → readonly_field 拒收', has7(rename9) && rename9.success === false && rename9.error_code === 'readonly_field', JSON.stringify(rename9).slice(0, 80))
ok('拒收后 get("a") 还在、get("b") 为 null', w9.get('a') !== null && w9.get('b') === null)
ok('世界零副作用：checksum / 版本号 / 日志条数都没动',
  w9.checksum() === sum9 && w9.worldVersion() === ver9 && w9.deltas().length === n9, `${sum9}@v${ver9}/${n9}`)
ok('拒收也是 7 字段齐全的失败（violated_constraints 空、suggested_fix 给建议）',
  vcOk(rename9, false) && typeof rename9.suggested_fix === 'string' && rename9.suggested_fix.length > 0)
ok('反例：同一实体改 material 照常成功（不是把 update 整体封死）',
  w9.update('a', { material: 7 }).success === true && w9.get('a').material === 7)

// 9.2 缺字段拒收：不许用默认值兜 —— 默认值＝第二个写入口的种子（§七·补 L163）
const w9b = createWorld()
const v9b = w9b.worldVersion()
const noAnch = w9b.add({ id: 'n1', type: 'slab', bbox: [0, 0, 0, 1, 1, 1], material: 3 })
ok('缺 anchored 的 add → missing_field 拒收',
  has7(noAnch) && noAnch.success === false && noAnch.error_code === 'missing_field' && /anchored/.test(noAnch.message), JSON.stringify(noAnch).slice(0, 80))
ok('缺字段零副作用：版本号没动、实体没进表', w9b.worldVersion() === v9b && w9b.get('n1') === null)
// i=9 悬空 + 无 links + anchored:false → 必须被规则拒（不是被缺字段拒、也不是放行）
const float9 = w9b.add({ id: 'n2', type: 'slab', bbox: [0, 9, 0, 1, 1, 1], material: 3, anchored: false })
ok('悬空(i=9)+无 links+anchored:false → rule_violated，点名 anchored',
  float9.success === false && float9.error_code === 'rule_violated' && vcOk(float9) && float9.violated_constraints[0].check === 'anchored', JSON.stringify(float9.violated_constraints))
ok('反例：同一实体 anchored 给成 true → 放行', w9b.add({ id: 'n3', type: 'slab', bbox: [0, 9, 0, 1, 1, 1], material: 3, anchored: true }).success === true)
ok('反例：同一悬空实体给了 links + anchored:false → 放行（规则本身不是一刀切）',
  w9b.add({ id: 'n5', type: 'eave', bbox: [0, 9, 0, 1, 1, 1], material: 3, anchored: false, links: [{ to: 'n3', kind: 'support' }] }).success === true)
ok('缺字段先于规则判：给 links 但不给 anchored → 仍是 missing_field',
  w9b.add({ id: 'n4', type: 'slab', bbox: [0, 9, 0, 1, 1, 1], material: 3, links: [] }).error_code === 'missing_field')

// 9.3 checksum 落在实体上（第 15 个键）＋ updated_at 是逻辑钟
const w9c = createWorld()
w9c.add(base('c1'))
const c1 = w9c.get('c1')
ok('实体 Object.keys 含 checksum，且 checksum === checksumOf(实体)',
  Object.keys(c1).includes('checksum') && c1.checksum === checksumOf(c1), String(c1.checksum))
ok('实体恰好 15 个键、checksum 只出现一次', Object.keys(c1).length === 15 && Object.keys(c1).filter((k) => k === 'checksum').length === 1, Object.keys(c1).length + ' 键')
const tu0 = c1.updated_at
w9c.update('c1', { material: 9 })
const tu1 = w9c.get('c1').updated_at
w9c.update('c1', { material: 8 })
const tu2 = w9c.get('c1').updated_at
ok('updated_at 两次 update 严格递增', tu0 < tu1 && tu1 < tu2, `${tu0} < ${tu1} < ${tu2}`)
ok('updated_at 是逻辑钟（整数且 < 1e6，不是 13 位墙上毫秒）', [tu0, tu1, tu2].every(Number.isInteger) && tu2 < 1e6, String(tu2))

// 9.4 delta 的 at（逻辑钟）与 wall（真毫秒）分工
const ds9 = w9c.deltas()
ok('每条 delta 都带 at（整数）与 wall（数字）', ds9.length > 0 && ds9.every((d) => Number.isInteger(d.at) && typeof d.wall === 'number'))
ok('at = 该条的世界版本号（= seq，可回算）', ds9.every((d) => d.at === d.seq))
ok('两者分离：at ≠ wall，且 wall 是 13 位毫秒', ds9.every((d) => d.at !== d.wall) && ds9.every((d) => d.wall > 1e12), `at=${ds9[0].at} wall=${ds9[0].wall}`)
// 反例：wall 不进重放判定 —— 把日志里所有 wall 篡改成同一个数，重放 checksum 必须不变
const ws9 = createWorld()
ws9.add(base('w1'))
ws9.update('w1', { material: 9 })
const sumW = ws9.checksum()
const fileW = path.join(dir, 'wall-stripped.log')
fs.writeFileSync(fileW, ws9.deltas().map((d) => JSON.stringify({ ...d, wall: 123456789 })).join('\n') + '\n', 'utf8')
const wW = createWorld()
wW.load(fileW)
ok('反例：wall 全篡改后重放 checksum 仍相同（wall 不参与重放判定）', wW.checksum() === sumW, `${sumW} vs ${wW.checksum()}`)

// 9.5 save 前必须过闸（§八① 否决权在检查器集合，不在被审者手里）
// 【宽松世界】这组测的是「save 前过闸」：必须先造出一个"有违反"的世界。
// 严格世界在 add 那一层就拒了（ref_exists），save 永远看不到脏数据。
const dirty9 = createWorld({ strict: false })
dirty9.add(base('g1', { links: [{ to: 'ghost', kind: 'ref' }] }))
const dirtyV = validate(dirty9).violated
ok('脏世界确实有违反（引用悬空）', dirtyV.length > 0, JSON.stringify(dirtyV).slice(0, 90))
const sumD = dirty9.checksum(), verD = dirty9.worldVersion()
const fileBad = path.join(dir, 'gate-bad.log')
const svBad = dirty9.save(fileBad, { validate })
ok('过闸失败：ok:false、error:"gate_failed"', svBad.ok === false && svBad.error === 'gate_failed', JSON.stringify(svBad).slice(0, 90))
ok('gate_failed 带回违反明细（条数与检查器一致）', Array.isArray(svBad.violated) && svBad.violated.length === dirtyV.length, `${svBad.violated && svBad.violated.length} vs ${dirtyV.length}`)
ok('否决即不写盘：文件根本不存在', fs.existsSync(fileBad) === false)
ok('过闸失败零副作用：checksum / 版本号不变', dirty9.checksum() === sumD && dirty9.worldVersion() === verD)
// 反例①：干净世界过闸 → 真写
const clean9 = createWorld()
clean9.add(base('h1'))
const fileOk = path.join(dir, 'gate-ok.log')
const svOk = clean9.save(fileOk, { validate })
ok('反例：干净世界过闸 → ok:true 且文件落地（闸不是永远否决）',
  svOk.ok === true && fs.existsSync(fileOk) && fs.readFileSync(fileOk, 'utf8').trim().split('\n').length === clean9.deltas().length)
// 反例②：不传 opts.validate → 保持旧行为（m1/ingest 的测试桩按旧口径调 save）
const fileLoose = path.join(dir, 'gate-loose.log')
ok('不传 opts.validate 时保持旧行为（脏世界照样写）', dirty9.save(fileLoose).ok === true && fs.existsSync(fileLoose))

console.log(`\n${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
process.exit(0)
