import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'
import { appendTriggerRecord, rotateTriggerLog, TRIGGER_RECORD_KEEP_LINES, TRIGGER_RECORD_LIMIT_BYTES } from '../trigger-log.mjs'
import { runtimeRootFor } from '../runtime-paths.mjs'

let pass = 0, fail = 0
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${name}  ${extra}`) }
  else { fail++; console.log(`  FAIL ${name}  ${extra}`) }
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wire-trigger-log-'))
process.env.DSH_AI_WORLD_RUNTIME_DIR = path.join(tmp, 'runtime')
const world = path.join(tmp, '知识大陆')
fs.mkdirSync(world)
const st = path.join(world, '_触发记录.jsonl')
const seed = (n) => JSON.stringify({ n, pad: 'x'.repeat(60) }) + '\n'
for (let i = 1; i <= 5; i++) fs.appendFileSync(st, seed(i), 'utf8')

ok('默认上限是 2 MB 并保留最近 1000 行', TRIGGER_RECORD_LIMIT_BYTES === 2 * 1024 * 1024 && TRIGGER_RECORD_KEEP_LINES === 1000)
const r = appendTriggerRecord(world, '_触发记录.jsonl', { n: 6, pad: 'x'.repeat(60) }, { limitBytes: 100, keepLines: 3 })
ok('超过上限时轮转成功', r && r.ok === true, JSON.stringify({ archive: r && r.archive }))
const active = fs.readFileSync(st, 'utf8').trim().split('\n').map(JSON.parse)
const archiveDir = path.join(runtimeRootFor(world), '触发记录')
const archives = fs.existsSync(archiveDir) ? fs.readdirSync(archiveDir).filter((n) => n.endsWith('.jsonl.gz')) : []
ok('旧流水归档到插件私有运行区（不在工作空间内）', archives.length === 1 && r.archive.startsWith(archiveDir) && !r.archive.startsWith(tmp + path.sep + '_') && !r.archive.startsWith(world + path.sep))
const archived = gunzipSync(fs.readFileSync(r.archive)).toString('utf8').trim().split('\n').map(JSON.parse)
ok('归档保留旧行', archived.map((x) => x.n).join(',') === '1,2,3', archived.map((x) => x.n).join(','))
ok('当前文件只留最近行', active.map((x) => x.n).join(',') === '4,5,6', active.map((x) => x.n).join(','))
ok('不超上限时不轮转', (() => {
  const r2 = appendTriggerRecord(world, '_触发记录.jsonl', { n: 7, pad: 'x'.repeat(60) }, { limitBytes: 100000, keepLines: 3 })
  const names = fs.readdirSync(archiveDir).filter((n) => n.endsWith('.jsonl.gz'))
  return r2 === null && names.length === 1 && fs.readFileSync(st, 'utf8').trim().split('\n').length === 4
})())
ok('行数不足时不会误删', rotateTriggerLog(world, '_触发记录.jsonl', { limitBytes: 1, keepLines: 100 }) === null)

try { fs.rmSync(tmp, { recursive: true, force: true }) } catch (e) { void e }
delete process.env.DSH_AI_WORLD_RUNTIME_DIR
console.log(`\n${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
process.exit(0)
