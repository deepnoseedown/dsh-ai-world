import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'
import { runDailyHousekeeping } from '../housekeeping.mjs'
import { runtimeRootFor } from '../runtime-paths.mjs'

let pass = 0, fail = 0
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${name}  ${extra}`) }
  else { fail++; console.log(`  FAIL ${name}  ${extra}`) }
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wire-housekeeping-'))
process.env.DSH_AI_WORLD_RUNTIME_DIR = path.join(tmp, 'runtime')
const world = path.join(tmp, '知识大陆')
const archive = runtimeRootFor(world)
fs.mkdirSync(world, { recursive: true })
fs.mkdirSync(path.join(world, '_tmp', 'pc'), { recursive: true })
fs.mkdirSync(path.join(world, '_tmp', 'lead'), { recursive: true })
fs.mkdirSync(path.join(archive, '触发记录'), { recursive: true })
fs.mkdirSync(path.join(archive, '自动tick'), { recursive: true })
const now = new Date('2026-12-28T12:00:00.000Z')
const old = new Date(now.getTime() - 12 * 86400000)
const put = (rel, text, mtime = now) => {
  const p = path.join(world, rel)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, text, 'utf8')
  fs.utimesSync(p, mtime, mtime)
}
const line = (n) => JSON.stringify({ n, pad: 'x'.repeat(80) }) + '\n'
put('_触发记录.jsonl', [1, 2, 3, 4, 5].map(line).join(''))
put('_自动tick.log', [1, 2, 3, 4, 5].map(line).join(''))
put('_tmp/pc/old.png', 'old screenshot', old)
put('_tmp/pc/new.png', 'new screenshot', now)
put('_tmp/lead/old.mjs', 'old scratch', old)
put('_tmp/lead/new.mjs', 'new scratch', now)
put('_tmp/pc/操作账.jsonl', '{"old":1}\n', old)
put('_tmp/state.json', '{"old":1}\n', old)
put('_坐标.json.bak-before-old', 'old world backup', old)
put('_坐标.json.bak-prev', 'rollback point', old)
put('知识.md', 'must survive', old)
for (const n of ['01', '02', '03', '04']) fs.writeFileSync(path.join(archive, '触发记录', `触发记录-2026-12-${n}T00-00-00-000Z.jsonl.gz`), 'fake')
for (const n of ['01', '02', '03']) fs.writeFileSync(path.join(archive, '自动tick', `自动tick-2026-12-${n}T00-00-00-000Z.jsonl.gz`), 'fake')

const r = runDailyHousekeeping(world, {
  now, force: true,
  tmpTtlDays: 7, backupTtlDays: 7,
  triggerLimitBytes: 100, triggerKeepLines: 3, triggerArchiveKeep: 2,
  autoTickLimitBytes: 100, autoTickKeepLines: 3, autoTickArchiveKeep: 2,
  reportKeep: 5,
})
ok('清理执行成功', r.ran === true && r.summary.errors.length === 0, JSON.stringify(r.summary.errors))
ok('触发流水轮转并只留最近 3 行', fs.readFileSync(path.join(world, '_触发记录.jsonl'), 'utf8').trim().split('\n').length === 3)
ok('自动 tick 流水轮转并只留最近 3 行', fs.readFileSync(path.join(world, '_自动tick.log'), 'utf8').trim().split('\n').length === 3)
const trigArchives = fs.readdirSync(path.join(archive, '触发记录')).filter((n) => n.endsWith('.jsonl.gz'))
const tickArchives = fs.readdirSync(path.join(archive, '自动tick')).filter((n) => n.endsWith('.jsonl.gz'))
ok('旧归档按上限回收', trigArchives.length === 2 && tickArchives.length === 2, `${trigArchives.length}/${tickArchives.length}`)
const newestTrigger = [...trigArchives].sort().at(-1)
ok('新归档是可解压的旧行', (() => {
  const got = gunzipSync(fs.readFileSync(path.join(archive, '触发记录', newestTrigger))).toString('utf8').trim().split('\n').map(JSON.parse)
  return got.map((x) => x.n).join(',') === '1,2'
})())
ok('旧临时截图被清、新的保留', !fs.existsSync(path.join(world, '_tmp', 'pc', 'old.png')) && fs.existsSync(path.join(world, '_tmp', 'pc', 'new.png')))
ok('旧临时脚本被清、新的保留', !fs.existsSync(path.join(world, '_tmp', 'lead', 'old.mjs')) && fs.existsSync(path.join(world, '_tmp', 'lead', 'new.mjs')))
ok('pc 审计账本和 _tmp 顶层状态不被清', fs.existsSync(path.join(world, '_tmp', 'pc', '操作账.jsonl')) && fs.existsSync(path.join(world, '_tmp', 'state.json')))
ok('旧日期备份被清，.bak-prev 与文档不动', !fs.existsSync(path.join(world, '_坐标.json.bak-before-old')) && fs.existsSync(path.join(world, '_坐标.json.bak-prev')) && fs.existsSync(path.join(world, '知识.md')))
ok('清理报告写出并有删除账', fs.existsSync(r.reportPath) && (() => {
  const rep = JSON.parse(fs.readFileSync(r.reportPath, 'utf8'))
  return rep.deleted.some((x) => x.kind === 'tmp' && x.path.includes('old.png') && x.sha256.length === 64) && rep.deleted.some((x) => x.kind === 'archive' && x.path.endsWith('.jsonl.gz'))
})())
const r2 = runDailyHousekeeping(world, { now })
ok('同一天第二次调用跳过', r2.ran === false && r2.reason === 'already-ran')

try { fs.rmSync(tmp, { recursive: true, force: true }) } catch (e) { void e }
delete process.env.DSH_AI_WORLD_RUNTIME_DIR
console.log(`\n${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
process.exit(0)
