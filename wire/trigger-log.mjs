// 触发器流水轮转：文件只增不减会把世界目录越撑越大。
// 当前文件超过上限时，旧行压缩归档到插件私有 runtime/，原文件只留最近 KEEP 行。
// 归档移出 知识大陆；当前文件仍是 append 的 JSONL，读最后 N 行的旧代码无需改格式。
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { runtimeRootFor } from './runtime-paths.mjs'

export const TRIGGER_RECORD_LIMIT_BYTES = 2 * 1024 * 1024
export const TRIGGER_RECORD_KEEP_LINES = 1000

export function rotateLogFile(dir, fileName, opts = {}) {
  const limitBytes = Number.isFinite(opts.limitBytes) && opts.limitBytes > 0
    ? Number(opts.limitBytes) : TRIGGER_RECORD_LIMIT_BYTES
  const keepLines = Number.isInteger(opts.keepLines) && opts.keepLines > 0
    ? opts.keepLines : TRIGGER_RECORD_KEEP_LINES
  const archiveLabel = typeof opts.archiveLabel === 'string' && opts.archiveLabel.trim()
    ? opts.archiveLabel.trim() : '触发记录'
  const file = join(dir, fileName)
  let st
  try { st = statSync(file) } catch (error) { return null }
  if (!st.isFile() || st.size <= limitBytes) return null
  const lines = readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean)
  if (lines.length <= keepLines) return null

  const cut = lines.length - keepLines
  const archiveDir = join(runtimeRootFor(dir), archiveLabel)
  mkdirSync(archiveDir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  let archive = join(archiveDir, archiveLabel + '-' + stamp + '.jsonl.gz')
  let n = 1
  while (existsSync(archive)) {
    n += 1
    archive = join(archiveDir, archiveLabel + '-' + stamp + '-' + n + '.jsonl.gz')
  }
  const archivedText = lines.slice(0, cut).join('\n') + '\n'
  const keptText = lines.slice(cut).join('\n') + '\n'
  writeFileSync(archive, gzipSync(Buffer.from(archivedText, 'utf8')), { flag: 'wx' })
  const temp = file + '.rotating-' + process.pid + '-' + Date.now()
  writeFileSync(temp, keptText, 'utf8')
  try {
    renameSync(temp, file)
  } catch (error) {
    try { rmSync(temp, { force: true }) } catch (e2) { void e2 }
    throw error
  }
  return {
    ok: true,
    file,
    archive,
    archivedLines: cut,
    keptLines: keepLines,
    beforeBytes: st.size,
    afterBytes: Buffer.byteLength(keptText),
  }
}

export function rotateTriggerLog(dir, fileName, opts = {}) {
  return rotateLogFile(dir, fileName, { ...opts, archiveLabel: '触发记录' })
}

export function appendTriggerRecord(dir, fileName, rec, opts = {}) {
  appendFileSync(join(dir, fileName), JSON.stringify(rec) + '\n', 'utf8')
  try {
    return rotateTriggerLog(dir, fileName, opts)
  } catch (error) {
    // 轮转失败不挡记账；当前文件仍然完整，下一轮再试。
    return { ok: false, error: String((error && error.message) || error) }
  }
}
