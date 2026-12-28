// 插件私有运行目录 + 品牌化世界目录。
// 用户工作空间只允许出现一个插件自有目录：Dsh AI world知识大陆。
// 归档、派生、候选区（无旧版时）、备份等运行时产物全部落在插件安装目录的 runtime/ 下。
import { createHash } from 'node:crypto'
import {
  copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync,
  renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { fileURLToPath } from 'node:url'
import { basename, dirname, join, resolve } from 'node:path'

export const PLUGIN_ROOT = fileURLToPath(new URL('../', import.meta.url))
export const WORLD_DIR_NAME = 'Dsh AI world知识大陆'
export const LEGACY_WORLD_DIR_NAME = '知识大陆'
export const LEGACY_CANDIDATE_DIR_NAME = '知识大陆-候选区'
const SHARED_PLUGIN_WORLDS = join(PLUGIN_ROOT, 'wire', 'worlds')
const migrationRetryAt = new Map()
const CIVILIZATION_PACK_DIR = join(PLUGIN_ROOT, 'wire', 'civilization-pack')
const CIVILIZATION_MARKER = '.civilization-pack-installing'
let civilizationInstallBackoff = { until: 0, message: '' }

export function canonicalDirPath(p) {
  return resolve(String(p || '')).replace(/[\\/]+$/, '')
}
export function runtimeBaseDir() {
  return process.env.DSH_AI_WORLD_RUNTIME_DIR
    ? resolve(process.env.DSH_AI_WORLD_RUNTIME_DIR)
    : join(PLUGIN_ROOT, 'runtime')
}
export function runtimeRootFor(worldOrWorkspaceDir) {
  const key = createHash('sha256').update(canonicalDirPath(worldOrWorkspaceDir).toLowerCase()).digest('hex').slice(0, 16)
  return join(runtimeBaseDir(), key)
}
export function worldDirNameFor(workspaceDir) {
  const base = canonicalDirPath(workspaceDir)
  if (existsSync(join(base, WORLD_DIR_NAME))) return WORLD_DIR_NAME
  if (existsSync(join(base, LEGACY_WORLD_DIR_NAME))) return LEGACY_WORLD_DIR_NAME
  return WORLD_DIR_NAME
}
export function candidateRootFor(worldDir) {
  const legacy = join(dirname(canonicalDirPath(worldDir)), LEGACY_CANDIDATE_DIR_NAME)
  if (existsSync(legacy)) return legacy
  return join(runtimeRootFor(worldDir), '候选区')
}
export function worldLogBaseFor(worldDir) {
  const s = canonicalDirPath(worldDir)
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
  return h.toString(16).padStart(8, '0')
}
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')
function mergeDir(src, dest) {
  if (!existsSync(src)) return
  mkdirSync(dest, { recursive: true })
  for (const ent of readdirSync(src, { withFileTypes: true })) {
    if (ent.isSymbolicLink()) continue
    const from = join(src, ent.name)
    const to = join(dest, ent.name)
    if (ent.isDirectory()) { mergeDir(from, to); continue }
    if (!ent.isFile()) continue
    if (!existsSync(to) || statSync(from).mtimeMs > statSync(to).mtimeMs) {
      copyFileSync(from, to)
      if (sha256(from) !== sha256(to)) throw new Error('merge copy verify failed: ' + from)
    }
  }
  try { rmSync(src, { recursive: true, force: false }) } catch (error) { /* 被占用就留着，下次再并 */ }
}

// 随包世界快照：只在新用户的世界目录为空、且还没有日志时导入。
// 不覆盖已有世界，也不碰工作区里的 知识大陆-候选区。
function copyTreeIfMissing(src, dest) {
  if (!existsSync(src)) return
  const st = statSync(src)
  if (st.isSymbolicLink() || !(st.isDirectory() || st.isFile())) return
  if (st.isDirectory()) {
    mkdirSync(dest, { recursive: true })
    for (const ent of readdirSync(src, { withFileTypes: true })) {
      if (ent.isSymbolicLink()) continue
      copyTreeIfMissing(join(src, ent.name), join(dest, ent.name))
    }
    return
  }
  if (existsSync(dest)) return
  mkdirSync(dirname(dest), { recursive: true })
  copyFileSync(src, dest)
}

function copyFileAtomicIfMissing(src, dest) {
  if (!existsSync(src) || existsSync(dest)) return false
  mkdirSync(dirname(dest), { recursive: true })
  const tmp = dest + '.packtmp-' + process.pid + '-' + Date.now()
  copyFileSync(src, tmp)
  try {
    renameSync(tmp, dest)
  } catch (error) {
    try { rmSync(tmp, { force: true }) } catch (error2) { void error2 }
    throw error
  }
  return true
}

/**
 * 把随包的“知识文明快照”装成一个新用户自己的世界。
 * 只有“没有对应世界日志、并且镜像目录为空（或上次安装留下的标记）”才会动手；
 * 已有世界、已有用户文档、旧目录未迁移时一律跳过。幂等、失败可重试。
 *
 * @param {string} worldDir
 * @param {{packRoot?:string, worldsDir?:string}} [opts]
 * @returns {{installed:boolean, reason?:string, worldLog?:string, packRoot?:string, error?:string}}
 */
export function installBundledCivilization(worldDir, opts = {}) {
  const dir = canonicalDirPath(worldDir)
  if (basename(dir) !== WORLD_DIR_NAME) return { installed: false, reason: 'not-branded-world-dir' }
  const packRoot = opts.packRoot || CIVILIZATION_PACK_DIR
  const worldsDir = opts.worldsDir || SHARED_PLUGIN_WORLDS
  const packLog = join(packRoot, 'world', 'world.log')
  const packMirror = join(packRoot, 'mirror')
  const packBlobs = join(packRoot, 'blobs')
  if (!existsSync(packLog) || !existsSync(packMirror) || !existsSync(packBlobs)) {
    return { installed: false, reason: 'pack-missing' }
  }

  const bases = [...new Set([worldLogBaseFor(dir), worldLogBaseFor(dir.toLowerCase())])]
  const targetLog = join(worldsDir, bases[0] + '.log')
  const hasLog = bases.some((base) => existsSync(join(worldsDir, base + '.log')))
  if (hasLog) {
    try { rmSync(join(dir, CIVILIZATION_MARKER), { force: true }) } catch (error) { void error }
    return { installed: false, reason: 'world-log-exists', worldLog: targetLog }
  }

  // 镜像目录里已有用户文件时，说明这不是首次空世界，不装。
  // 唯一例外是上次安装中断留下的标记；这时继续把缺失的包文件补齐。
  let fresh = true
  if (existsSync(dir)) {
    let entries
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch (error) { entries = null }
    if (entries === null) fresh = false
    else if (entries.length > 0) fresh = entries.some((ent) => ent.name === CIVILIZATION_MARKER)
  }
  if (!fresh) return { installed: false, reason: 'world-dir-not-empty' }

  if (Date.now() < civilizationInstallBackoff.until) {
    return { installed: false, reason: 'backoff', error: civilizationInstallBackoff.message }
  }
  try {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, CIVILIZATION_MARKER), JSON.stringify({
      startedAt: new Date().toISOString(), pack: packRoot,
    }) + '\n', 'utf8')
    copyTreeIfMissing(packMirror, dir)
    copyTreeIfMissing(packBlobs, join(worldsDir, '_blobs'))
    // 世界日志最后落地：有日志就是“安装完成”的提交点。
    copyFileAtomicIfMissing(join(packRoot, 'world', 'world.log.anchors'), targetLog + '.anchors')
    copyFileAtomicIfMissing(join(packRoot, 'world', 'world.log.immunity'), targetLog + '.immunity')
    copyFileAtomicIfMissing(packLog, targetLog)
    try { rmSync(join(dir, CIVILIZATION_MARKER), { force: true }) } catch (error) { void error }
    civilizationInstallBackoff = { until: 0, message: '' }
    return { installed: true, worldLog: targetLog, packRoot }
  } catch (error) {
    const message = String((error && error.message) || error)
    civilizationInstallBackoff = { until: Date.now() + 30000, message }
    throw error
  }
}

/**
 * @param {string} workspaceDir
 * @param {{worldsDir?: string}} [opts]
 * @returns {{migrated:boolean, from?:string, to?:string, error?:string, logs?:number}}
 */
export function migrateLegacyWorld(workspaceDir, opts = {}) {
  const base = canonicalDirPath(workspaceDir)
  const legacy = join(base, LEGACY_WORLD_DIR_NAME)
  const branded = join(base, WORLD_DIR_NAME)
  if (existsSync(branded)) return { migrated: false, reason: 'branded-exists' }
  if (!existsSync(legacy)) return { migrated: false, reason: 'no-legacy' }
  const worldsDir = opts.worldsDir || SHARED_PLUGIN_WORLDS
  const oldBase = worldLogBaseFor(legacy)
  const newBase = worldLogBaseFor(branded)
  let logs = 0
  try {
    if (existsSync(worldsDir)) {
      for (const ent of readdirSync(worldsDir, { withFileTypes: true })) {
        if (!ent.isFile() || !ent.name.startsWith(oldBase + '.')) continue
        const from = join(worldsDir, ent.name)
        const to = join(worldsDir, newBase + ent.name.slice(oldBase.length))
        if (existsSync(to)) {
          if (sha256(from) !== sha256(to)) return { migrated: false, error: 'target-log-conflict:' + to }
        } else {
          copyFileSync(from, to)
          if (sha256(from) !== sha256(to)) return { migrated: false, error: 'log-copy-verify-failed:' + from }
        }
        logs += 1
      }
    }
    renameSync(legacy, branded)
  } catch (error) {
    return { migrated: false, error: String((error && error.message) || error) }
  }
  return { migrated: true, from: legacy, to: branded, logs }
}

export function migrateLegacyRuntimeArtifacts(workspaceDir, worldDir) {
  const base = canonicalDirPath(workspaceDir)
  const targetRoot = runtimeRootFor(worldDir)
  const oldArchive = join(base, '_世界归档')
  if (existsSync(oldArchive)) {
    const oldWorldArchive = join(oldArchive, LEGACY_WORLD_DIR_NAME)
    if (existsSync(oldWorldArchive)) mergeDir(oldWorldArchive, targetRoot)
    try {
      if (readdirSync(oldArchive).length === 0) rmSync(oldArchive, { recursive: true, force: false })
    } catch (error) { /* 还有别的内容就保留 */ }
  }
  const oldDerived = join(base, '_tmp', '派生')
  if (existsSync(oldDerived)) mergeDir(oldDerived, join(targetRoot, '派生'))
}

export function ensureWorldDir(workspaceDir, opts = {}) {
  const base = canonicalDirPath(workspaceDir)
  const branded = join(base, WORLD_DIR_NAME)
  const legacy = join(base, LEGACY_WORLD_DIR_NAME)
  if (existsSync(branded)) {
    migrateLegacyRuntimeArtifacts(base, branded)
    return branded
  }
  if (existsSync(legacy)) {
    const now = Date.now()
    if (now < (migrationRetryAt.get(base) || 0)) return legacy
    migrationRetryAt.set(base, now + 30000)
    const r = migrateLegacyWorld(base, opts)
    if (r.migrated) {
      migrationRetryAt.delete(base)
      migrateLegacyRuntimeArtifacts(base, branded)
      return branded
    }
    return legacy
  }
  return branded
}
