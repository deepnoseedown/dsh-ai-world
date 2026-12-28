import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import {
  WORLD_DIR_NAME, LEGACY_WORLD_DIR_NAME, runtimeRootFor, worldDirNameFor,
  candidateRootFor, worldLogBaseFor, migrateLegacyWorld, ensureWorldDir,
} from '../runtime-paths.mjs'

let pass = 0, fail = 0
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${name}  ${extra}`) }
  else { fail++; console.log(`  FAIL ${name}  ${extra}`) }
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wire-runtime-paths-'))
const runtime = path.join(tmp, 'private-runtime')
process.env.DSH_AI_WORLD_RUNTIME_DIR = runtime
const ws = path.join(tmp, 'workspace')
fs.mkdirSync(ws)
const legacy = path.join(ws, LEGACY_WORLD_DIR_NAME)
const branded = path.join(ws, WORLD_DIR_NAME)
const worldsDir = path.join(tmp, 'plugin-worlds')
fs.mkdirSync(legacy)
fs.mkdirSync(worldsDir)
fs.writeFileSync(path.join(legacy, '知识.md'), 'hello', 'utf8')
const oldBase = worldLogBaseFor(legacy)
const newBase = worldLogBaseFor(branded)
fs.writeFileSync(path.join(worldsDir, oldBase + '.log'), 'world log', 'utf8')
fs.writeFileSync(path.join(worldsDir, oldBase + '.log.anchors'), 'anchors', 'utf8')
fs.writeFileSync(path.join(worldsDir, oldBase + '.log.immunity'), 'immunity', 'utf8')
fs.writeFileSync(path.join(worldsDir, oldBase + '.log.bak-prev'), 'prev', 'utf8')
fs.mkdirSync(path.join(ws, '_tmp', '派生'), { recursive: true })
fs.writeFileSync(path.join(ws, '_tmp', '派生', '导出记录.json'), '{"世界版本":1}', 'utf8')
fs.mkdirSync(path.join(ws, '_世界归档', '知识大陆', '触发记录'), { recursive: true })
fs.writeFileSync(path.join(ws, '_世界归档', '知识大陆', '触发记录', 'old.jsonl.gz'), 'old', 'utf8')

ok('品牌目录常量包含 Dsh AI world 与 知识大陆', WORLD_DIR_NAME === 'Dsh AI world知识大陆' && WORLD_DIR_NAME.includes('知识大陆'))
ok('运行时目录在插件私有区且按世界区分', runtimeRootFor(legacy).startsWith(runtime) && runtimeRootFor(legacy) !== runtimeRootFor(branded))
ok('旧世界存在时默认先用旧目录兼容', worldDirNameFor(ws) === LEGACY_WORLD_DIR_NAME)
ok('没有旧候选区时候选区落插件私有运行区', candidateRootFor(legacy).startsWith(runtime))

const userCandidate = path.join(ws, '知识大陆-候选区')
fs.mkdirSync(userCandidate)
fs.writeFileSync(path.join(userCandidate, '我的候选.txt'), 'user file', 'utf8')
ok('已有用户自建候选区时原样沿用', candidateRootFor(legacy) === userCandidate)

const mig = migrateLegacyWorld(ws, { worldsDir })
ok('旧世界目录自动迁为品牌目录', mig.migrated === true && fs.existsSync(branded) && !fs.existsSync(legacy), JSON.stringify(mig))
ok('迁移后用户文档原样在品牌目录', fs.readFileSync(path.join(branded, '知识.md'), 'utf8') === 'hello')
ok('迁移复制了世界日志/锚/免疫/回滚点', ['.log', '.log.anchors', '.log.immunity', '.log.bak-prev'].every((s) => fs.existsSync(path.join(worldsDir, newBase + s))))
ok('迁移日志逐字节一致', createHash('sha256').update(fs.readFileSync(path.join(worldsDir, newBase + '.log'))).digest('hex') === createHash('sha256').update(Buffer.from('world log')).digest('hex'))
ok('用户的候选区没有被迁移/删除', fs.existsSync(path.join(userCandidate, '我的候选.txt')) && !fs.existsSync(path.join(branded, '知识大陆-候选区')))
ok('迁移后确保品牌目录被选中', ensureWorldDir(ws, { worldsDir }) === branded)
const privateRoot = runtimeRootFor(branded)
ok('旧派生目录迁入插件私有运行区并离开工作空间', fs.existsSync(path.join(privateRoot, '派生', '导出记录.json')) && !fs.existsSync(path.join(ws, '_tmp', '派生')))
ok('旧归档迁入插件私有运行区并离开工作空间', fs.existsSync(path.join(privateRoot, '触发记录', 'old.jsonl.gz')) && !fs.existsSync(path.join(ws, '_世界归档')))

try { fs.rmSync(tmp, { recursive: true, force: true }) } catch (e) { void e }
delete process.env.DSH_AI_WORLD_RUNTIME_DIR
console.log(`\n${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
process.exit(0)
