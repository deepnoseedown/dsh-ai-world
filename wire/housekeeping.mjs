// 世界运行时卫生：每天最多一次，防日志、归档、临时文件无界增长。
// 只动明确的“运行时副产品”：触发/自动tick日志、_tick归档、_tmp子目录里的旧暂存、世界根目录的旧 .bak。
// 不碰知识文档、世界主日志/锚/免疫、_坐标.json、.bak-prev、_blobs、_blobs_backup、_档案包。
import { createHash } from 'node:crypto'
import {
  existsSync, mkdirSync, readdirSync, readFileSync, renameSync,
  rmdirSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { basename, join, relative } from 'node:path'
import { rotateLogFile } from './trigger-log.mjs'
import { runtimeRootFor } from './runtime-paths.mjs'

const DAY_MS = 86400000
export const HOUSEKEEPING_DEFAULTS = Object.freeze({
  tmpTtlDays: 7,
  backupTtlDays: 14,
  triggerLimitBytes: 2 * 1024 * 1024,
  triggerKeepLines: 1000,
  triggerArchiveKeep: 8,
  autoTickLimitBytes: 512 * 1024,
  autoTickKeepLines: 500,
  autoTickArchiveKeep: 6,
  reportKeep: 30,
})

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')
const localDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const safeError = (error) => String((error && error.message) || error)

export function runDailyHousekeeping(worldDir, opts = {}) {
  const now = opts.now === undefined ? new Date() : new Date(opts.now)
  if (!Number.isFinite(now.getTime())) throw new Error('housekeeping: bad now')
  const day = localDay(now)
  const cfg = { ...HOUSEKEEPING_DEFAULTS, ...opts }
  const archiveRoot = runtimeRootFor(worldDir)
  const markerPath = join(archiveRoot, '每日清理状态.json')
  if (opts.force !== true) {
    try {
      const marker = JSON.parse(readFileSync(markerPath, 'utf8'))
      if (marker && marker.lastDay === day) return { ran: false, day, archiveRoot, reason: 'already-ran' }
    } catch (error) { /* 首次或标记损坏：照常跑 */ }
  }

  const deleted = []
  const errors = []
  const rotations = []
  const exclude = new Set(cfg.excludePaths || [])
  const archiveDirOf = (label) => join(archiveRoot, label)
  const recordDelete = (file, kind, base) => {
    try {
      const st = statSync(file)
      if (!st.isFile()) return false
      const rec = { at: now.toISOString(), kind, path: relative(base, file).replaceAll('\\', '/'), bytes: st.size, sha256: sha256(file) }
      unlinkSync(file)
      deleted.push(rec)
      return true
    } catch (error) {
      errors.push(kind + ':' + file + ':' + safeError(error))
      return false
    }
  }
  const rotateOne = (fileName, spec) => {
    try {
      const r = rotateLogFile(worldDir, fileName, {
        archiveLabel: spec.archiveLabel,
        limitBytes: spec.limitBytes,
        keepLines: spec.keepLines,
      })
      if (r && r.ok) {
        rotations.push({
          file: fileName,
          archive: basename(r.archive),
          archivedLines: r.archivedLines,
          keptLines: r.keptLines,
          beforeBytes: r.beforeBytes,
          afterBytes: r.afterBytes,
        })
      }
    } catch (error) { errors.push('rotate:' + fileName + ':' + safeError(error)) }
  }
  const pruneArchives = (label, keep) => {
    const dir = archiveDirOf(label)
    if (!existsSync(dir)) return
    let names = []
    try {
      names = readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isFile() && e.name.startsWith(label + '-') && e.name.endsWith('.jsonl.gz'))
        .map((e) => e.name).sort()
    } catch (error) { errors.push('archives:' + label + ':' + safeError(error)); return }
    for (const name of names.slice(0, Math.max(0, names.length - keep))) recordDelete(join(dir, name), 'archive', archiveRoot)
  }

  rotateOne('_触发记录.jsonl', { archiveLabel: '触发记录', limitBytes: cfg.triggerLimitBytes, keepLines: cfg.triggerKeepLines })
  rotateOne('_自动tick.log', { archiveLabel: '自动tick', limitBytes: cfg.autoTickLimitBytes, keepLines: cfg.autoTickKeepLines })
  pruneArchives('触发记录', cfg.triggerArchiveKeep)
  pruneArchives('自动tick', cfg.autoTickArchiveKeep)

  // _tmp：只清子目录里的过期暂存，不动 _tmp 顶层状态文件，也不动 pc 的账本 .jsonl。
  const tmpRoot = join(worldDir, '_tmp')
  const tmpCutoff = now.getTime() - cfg.tmpTtlDays * DAY_MS
  let removedTmpFiles = 0
  let removedTmpBytes = 0
  const cleanTmpDir = (dir, insideSubdir) => {
    let ents = []
    try { ents = readdirSync(dir, { withFileTypes: true }) } catch (error) { errors.push('tmp:' + dir + ':' + safeError(error)); return }
    for (const ent of ents) {
      const abs = join(dir, ent.name)
      if (ent.isSymbolicLink()) continue
      if (ent.isDirectory()) { cleanTmpDir(abs, true); continue }
      if (!ent.isFile() || !insideSubdir) continue
      const rel = relative(tmpRoot, abs).replaceAll('\\', '/')
      const lower = ent.name.toLowerCase()
      if (/\.(log|err|pid)$/.test(lower)) continue
      if (/^pc\//.test(rel) && lower.endsWith('.jsonl')) continue
      if (exclude.has(rel)) continue
      try {
        const st = statSync(abs)
        if (st.mtimeMs >= tmpCutoff) continue
        const bytes = st.size
        if (recordDelete(abs, 'tmp', worldDir)) { removedTmpFiles += 1; removedTmpBytes += bytes }
      } catch (error) { errors.push('tmp:' + abs + ':' + safeError(error)) }
    }
    if (insideSubdir) {
      try { if (!readdirSync(dir).length) rmdirSync(dir) } catch (error) { /* 非空或正被使用都留着 */ }
    }
  }
  if (existsSync(tmpRoot)) cleanTmpDir(tmpRoot, false)

  // 世界根目录的历史 .bak：.bak-prev 是回滚点，永不清；其它旧备份过 TTL 才清。
  const backupCutoff = now.getTime() - cfg.backupTtlDays * DAY_MS
  let removedBackups = 0
  let removedBackupBytes = 0
  try {
    for (const ent of readdirSync(worldDir, { withFileTypes: true })) {
      if (!ent.isFile()) continue
      if (!/\.bak($|[-.])/.test(ent.name) || ent.name.endsWith('.bak-prev')) continue
      const abs = join(worldDir, ent.name)
      try {
        const st = statSync(abs)
        if (st.mtimeMs >= backupCutoff) continue
        const bytes = st.size
        if (recordDelete(abs, 'world-backup', worldDir)) { removedBackups += 1; removedBackupBytes += bytes }
      } catch (error) { errors.push('backup:' + abs + ':' + safeError(error)) }
    }
  } catch (error) { errors.push('backup:' + safeError(error)) }

  const reportsDir = join(archiveRoot, '清理记录')
  mkdirSync(reportsDir, { recursive: true })
  const summary = {
    ranAt: now.toISOString(),
    tmpTtlDays: cfg.tmpTtlDays,
    backupTtlDays: cfg.backupTtlDays,
    rotations,
    removedArchives: deleted.filter((x) => x.kind === 'archive').length,
    removedTmpFiles,
    removedTmpBytes,
    removedBackups,
    removedBackupBytes,
    errors,
  }
  const reportPath = join(reportsDir, '清理-' + now.toISOString().replace(/[:.]/g, '-') + '.json')
  writeFileSync(reportPath, JSON.stringify({ summary, deleted }, null, 2), 'utf8')
  try {
    const reports = readdirSync(reportsDir).filter((n) => /^清理-.*\.json$/.test(n)).sort()
    for (const old of reports.slice(0, Math.max(0, reports.length - cfg.reportKeep))) {
      try { unlinkSync(join(reportsDir, old)) } catch (error) { /* 报告清理失败不挡 */ }
    }
  } catch (error) { errors.push('reports:' + safeError(error)) }
  try {
    const tmp = markerPath + '.writing-' + process.pid
    writeFileSync(tmp, JSON.stringify({ lastDay: day, lastRanAt: now.toISOString(), report: reportPath }) + '\n', 'utf8')
    renameSync(tmp, markerPath)
  } catch (error) { errors.push('marker:' + safeError(error)) }
  return { ran: true, day, archiveRoot, reportPath, summary }
}
