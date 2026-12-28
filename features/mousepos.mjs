// 功能·mousepos v1 —— 世界内套娃小插件：读整个桌面的真实鼠标坐标（屏幕坐标）
// 工具：sf_mouse_pos 读当前鼠标坐标；sf_mouse_overlay 启/停/查「悬停 2 秒→光标下方金黄色坐标」浮层
// 底层：Windows GetCursorPos（user32）；浮层＝PowerShell WinForms（置顶、点击穿透、不抢焦点）
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync, unlinkSync, openSync, closeSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

export const needs = ['defaultDir']

const PS1 = fileURLToPath(new URL('./mousepos.ps1', import.meta.url))
const outShape = { schema: { type: 'object' }, render(a, v) { return [{ type: 'text', text: JSON.stringify(v) }] } }

function stateDir(host) {
  let base = ''
  try { base = host && typeof host.defaultDir === 'function' ? host.defaultDir() : '' } catch {}
  if (!base) base = process.cwd()
  return join(base, '_tmp', 'mousepos')
}
function pidFileOf(host) { return join(stateDir(host), 'overlay.pid') }
function logFileOf(host) { return join(stateDir(host), 'overlay.log') }
function readPid(host) {
  try { const n = Number(String(readFileSync(pidFileOf(host), 'utf8')).trim()); return Number.isFinite(n) && n > 0 ? n : 0 } catch { return 0 }
}
function alive(pid) { if (!pid) return false; try { process.kill(pid, 0); return true } catch { return false } }

function overlayStatus(host) {
  const pid = readPid(host)
  const running = alive(pid)
  let tail = ''
  try { tail = String(readFileSync(logFileOf(host), 'utf8')).split(/\r?\n/).filter(Boolean).slice(-3).join(' | ') } catch {}
  return { running, pid: pid || null, log: logFileOf(host), last: tail }
}

function startOverlay(host, opts) {
  const a = opts || {}
  try { mkdirSync(stateDir(host), { recursive: true }) } catch {}
  const pid = readPid(host)
  if (alive(pid)) return { ok: true, running: true, started: false, pid }
  const log = logFileOf(host)
  const hold = String(Number(a.holdMs) > 0 ? a.holdMs : 2000)
  const tol = String(Number(a.tol) > 0 ? a.tol : 3)
  const inner = "Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden -PassThru"
    + " -RedirectStandardOutput '" + log + "' -RedirectStandardError '" + log + ".err'"
    + " -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File','\"" + PS1 + "\"','overlay','\"" + pidFileOf(host) + "\"','" + hold + "','" + tol + "')"
    + " | ForEach-Object { $_.Id }"
  const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', inner], { encoding: 'utf8', timeout: 20000, windowsHide: true, maxBuffer: 1024 * 1024 })
  if (r.error) return { ok: false, error: 'spawn: ' + String(r.error.message || r.error) }
  const newPid = Number(String(r.stdout || '').trim().split(/\s+/).pop())
  if (r.status !== 0 || !Number.isFinite(newPid) || newPid <= 0) return { ok: false, error: 'Start-Process 失败', status: r.status, stderr: String(r.stderr || '').slice(0, 400), stdout: String(r.stdout || '').slice(0, 200) }
  try { writeFileSync(pidFileOf(host), String(newPid), 'utf8') } catch {}
  return { ok: true, running: true, started: true, pid: newPid, log }
}

function stopOverlay(host) {
  const pid = readPid(host)
  if (!alive(pid)) { try { unlinkSync(pidFileOf(host)) } catch {}; return { ok: true, running: false, stopped: false, pid: pid || null } }
  try { process.kill(pid) } catch (e) { return { ok: false, error: String((e && e.message) || e), pid } }
  try { unlinkSync(pidFileOf(host)) } catch {}
  return { ok: true, running: false, stopped: true, pid }
}

function readCursor() {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', PS1, 'pos'], { encoding: 'utf8', timeout: 15000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 })
  if (r.error) return { ok: false, error: 'powershell spawn: ' + String(r.error.message || r.error) }
  const out = String(r.stdout || '').trim()
  if (r.status !== 0) return { ok: false, error: 'powershell exit ' + r.status, stderr: String(r.stderr || '').slice(0, 400) }
  try { return JSON.parse(out) } catch { return { ok: false, error: 'JSON 解析失败', raw: out.slice(0, 300) } }
}

export function createFeature(host) {
  let boot = null
  try { boot = startOverlay(host) } catch (e) { boot = { ok: false, error: String((e && e.message) || e) } }

  return {
    name: 'mousepos',
    version: 1,
    tools: [
      {
        name: 'sf_mouse_pos',
        description: '读整个桌面的真实鼠标坐标（屏幕坐标，物理像素；Windows GetCursorPos）。返回 x、y、主屏/虚拟桌面尺寸与浮层状态。给 AI 知道光标在哪，便于控制鼠标/电脑。只读，无副作用。',
        parameters: { type: 'object', properties: {}, additionalProperties: false },
        output: outShape,
        async execute() {
          const p = readCursor()
          if (!p || p.ok !== true) return { ok: false, ...(p || {}), overlay: overlayStatus(host) }
          return { ok: true, x: p.x, y: p.y, screenW: p.screenW, screenH: p.screenH, virtualX: p.virtualX, virtualY: p.virtualY, virtualW: p.virtualW, virtualH: p.virtualH, overlay: overlayStatus(host), ts: new Date().toISOString() }
        },
      },
      {
        name: 'sf_mouse_overlay',
        description: '启/停/查「鼠标悬停 2 秒 → 光标紧下方显示金黄色坐标」的桌面浮层（独立 PowerShell 进程；置顶、点击穿透、不抢焦点）。动作=start|stop|status，默认 status。',
        parameters: { type: 'object', properties: { 动作: { type: 'string', enum: ['start', 'stop', 'status'], description: 'start 启动；stop 停止；status 查看（默认）' } }, additionalProperties: false },
        output: outShape,
        async execute(args) {
          const act = String((args && args['动作']) || 'status')
          if (act === 'start') return startOverlay(host)
          if (act === 'stop') return stopOverlay(host)
          return { ok: true, ...overlayStatus(host) }
        },
      },
    ],
  }
}
