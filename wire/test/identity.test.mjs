// identity.mjs 判据矩阵测试（临时文件，不改世界）
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assertWritable, readIdentity, IDENTITY_FILE } from 'file:///C:/Users/88888888/.dsh/profiles/desktop/local-packages/dsh-ai-world/wire/identity.mjs'

const results = []
function t(name, dir, tool, args, expect) {
  const r = assertWritable(dir, tool, args)
  const got = r === null ? 'allow' : 'refuse'
  results.push({ name, expect, got, pass: got === expect, err: r && r.error })
}

function mk(content) {
  const d = mkdtempSync(join(tmpdir(), 'idt-'))
  if (content !== null) writeFileSync(join(d, IDENTITY_FILE), content, 'utf8')
  return d
}

// A 无身份文件
const A = mk(null)
t('A1 无文件 wire_like', A, 'wire_like', {}, 'allow')
t('A2 无文件 wire_place 无预演', A, 'wire_place', {}, 'refuse')
t('A3 无文件 wire_place 预演true', A, 'wire_place', { 预演: true }, 'allow')
t('A4 无文件 wire_place 确认true', A, 'wire_place', { 确认: true }, 'allow')
t('A5 无文件 wire_place 预演false', A, 'wire_place', { 预演: false }, 'refuse')
t('A6 无文件 wu_world snapshot', A, 'wu_world', { act: 'snapshot' }, 'allow')
t('A7 无文件 wu_world sync', A, 'wu_world', { act: 'sync' }, 'refuse')
t('A8 无文件 wu_world sync+确认', A, 'wu_world', { act: 'sync', 确认: true }, 'allow')

// E 只读硬开关
const E = mk(JSON.stringify({ 角色: '主世界', 只读: true }))
t('E1 只读 wire_like', E, 'wire_like', {}, 'refuse')
t('E2 只读 wire_like+确认', E, 'wire_like', { 确认: true }, 'refuse')
t('E3 只读 wire_place+确认', E, 'wire_place', { 确认: true }, 'refuse')
t('E4 只读但预演', E, 'wire_place', { 预演: true }, 'allow')

// F 写确认=全部
const F = mk(JSON.stringify({ 角色: '主世界', 写确认: '全部' }))
t('F1 全部 wire_like 无确认', F, 'wire_like', {}, 'refuse')
t('F2 全部 wire_like+确认', F, 'wire_like', { 确认: true }, 'allow')

// G 坏文件
const G = mk('{ 这不是 json')
t('G1 坏文件 wire_like', G, 'wire_like', {}, 'refuse')
t('G2 坏文件 wire_like+确认', G, 'wire_like', { 确认: true }, 'refuse')
results.push({ name: 'G3 readIdentity().坏', expect: 'true', got: String(readIdentity(G).坏), pass: readIdentity(G).坏 === true })

// H 角色 探索（没写只读，走默认）
const H = mk(JSON.stringify({ 角色: '探索' }))
t('H1 探索默认只读 wire_like', H, 'wire_like', {}, 'refuse')

// I 写确认=关
const I = mk(JSON.stringify({ 角色: '主世界', 写确认: '关' }))
t('I1 关 wire_place 无确认', I, 'wire_place', {}, 'allow')

// J 字符串 "true" 不算确认
const J = mk(JSON.stringify({ 角色: '主世界', 写确认: '全部' }))
t('J1 字符串true不算确认', J, 'wire_like', { 确认: 'true' }, 'refuse')
t('J2 数字1不算确认', J, 'wire_like', { 确认: 1 }, 'refuse')

// K 没见过的角色 → 关死
const K = mk(JSON.stringify({ 角色: '外星' }))
t('K1 未知角色 wire_like', K, 'wire_like', {}, 'refuse')

// L 副本默认可写
const L = mk(JSON.stringify({ 角色: '副本' }))
t('L1 副本 wire_like', L, 'wire_like', {}, 'allow')
t('L2 副本 wire_place 不要确认（#7 只对主世界弹）', L, 'wire_place', {}, 'allow')

for (const r of results) {
  console.log((r.pass ? 'PASS ' : 'FAIL ') + r.name.padEnd(34) + ' 期望=' + r.expect + ' 实得=' + r.got + (r.err ? '  | ' + r.err : ''))
}
const bad = results.filter((r) => !r.pass)
console.log('\n共 ' + results.length + ' 项，失败 ' + bad.length + ' 项')
for (const d of [A, E, F, G, H, I, J, K, L]) { try { rmSync(d, { recursive: true, force: true }) } catch (e) {} }
process.exit(bad.length ? 1 : 0)
