import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { WORLD_DIR_NAME, worldLogBaseFor, installBundledCivilization } from '../runtime-paths.mjs'

let pass = 0
let fail = 0
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${name}  ${extra}`) }
  else { fail++; console.log(`  FAIL ${name}  ${extra}`) }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wire-civpack-'))
const packRoot = path.join(tmp, 'pack')
const worldsDir = path.join(tmp, 'worlds')
const blobsHash = 'a'.repeat(64)
fs.mkdirSync(path.join(packRoot, 'world'), { recursive: true })
fs.mkdirSync(path.join(packRoot, 'blobs'), { recursive: true })
fs.mkdirSync(path.join(packRoot, 'mirror', 'progs'), { recursive: true })
fs.mkdirSync(worldsDir, { recursive: true })
fs.writeFileSync(path.join(packRoot, 'manifest.json'), JSON.stringify({ version: 'test' }), 'utf8')
fs.writeFileSync(path.join(packRoot, 'world', 'world.log'), 'snapshot-log\n', 'utf8')
fs.writeFileSync(path.join(packRoot, 'world', 'world.log.anchors'), 'anchors\n', 'utf8')
fs.writeFileSync(path.join(packRoot, 'world', 'world.log.immunity'), 'immunity\n', 'utf8')
fs.writeFileSync(path.join(packRoot, 'blobs', blobsHash + '.txt'), 'body\n', 'utf8')
fs.writeFileSync(path.join(packRoot, 'mirror', 'README.md'), '的知识\n', 'utf8')
fs.writeFileSync(path.join(packRoot, 'mirror', 'progs', 'a.wu'), 'prog\n', 'utf8')

const freshWorkspace = path.join(tmp, 'fresh')
const freshWorld = path.join(freshWorkspace, WORLD_DIR_NAME)
const freshLog = path.join(worldsDir, worldLogBaseFor(freshWorld) + '.log')
const r1 = installBundledCivilization(freshWorld, { packRoot, worldsDir })
ok('空目录第一次会装入世界', r1.installed === true && fs.existsSync(freshLog), JSON.stringify(r1))
ok('世界日志、锚、免疫一起就位', ['.anchors', '.immunity'].every((s) => fs.existsSync(freshLog + s)))
ok('镜像文件被复制', fs.existsSync(path.join(freshWorld, 'README.md')) && fs.existsSync(path.join(freshWorld, 'progs', 'a.wu')))
ok('正文 blob 被复制', fs.existsSync(path.join(worldsDir, '_blobs', blobsHash + '.txt')))
ok('安装标记被清理', !fs.existsSync(path.join(freshWorld, '.civilization-pack-installing')))

const r2 = installBundledCivilization(freshWorld, { packRoot, worldsDir })
ok('第二次不会覆盖已有世界', r2.installed === false && r2.reason === 'world-log-exists', JSON.stringify(r2))
fs.writeFileSync(path.join(freshWorld, 'mine.md'), 'user\n', 'utf8')
const r2b = installBundledCivilization(freshWorld, { packRoot, worldsDir })
ok('用户已有文件保持不动', fs.readFileSync(path.join(freshWorld, 'mine.md'), 'utf8') === 'user\n' && r2b.installed === false)

const userWorkspace = path.join(tmp, 'user')
const userWorld = path.join(userWorkspace, WORLD_DIR_NAME)
fs.mkdirSync(userWorld, { recursive: true })
fs.writeFileSync(path.join(userWorld, '我的知识.md'), 'mine\n', 'utf8')
const r3 = installBundledCivilization(userWorld, { packRoot, worldsDir })
ok('已有文档的目录不装快照', r3.installed === false && r3.reason === 'world-dir-not-empty' && !fs.existsSync(path.join(worldsDir, worldLogBaseFor(userWorld) + '.log')))

const legacy = path.join(tmp, '知识大陆')
const r4 = installBundledCivilization(legacy, { packRoot, worldsDir })
ok('旧目录未迁移时不装', r4.installed === false && r4.reason === 'not-branded-world-dir')

const resumedWorkspace = path.join(tmp, 'resume')
const resumedWorld = path.join(resumedWorkspace, WORLD_DIR_NAME)
fs.mkdirSync(resumedWorld, { recursive: true })
fs.writeFileSync(path.join(resumedWorld, '.civilization-pack-installing'), 'half\n', 'utf8')
const r5 = installBundledCivilization(resumedWorld, { packRoot, worldsDir })
ok('上次中断留下的标记可续装', r5.installed === true && fs.existsSync(path.join(worldsDir, worldLogBaseFor(resumedWorld) + '.log')))

try { fs.rmSync(tmp, { recursive: true, force: true }) } catch (error) { void error }
console.log(`\n${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
process.exit(0)
