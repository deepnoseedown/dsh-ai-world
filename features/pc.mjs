// 功能·pc v0.6 —— 世界自带的电脑手（套娃子功能）
// v0.5: sf_pc_do 加 期望(投影) / 结构·值双digest / 窗口丢 vs 读失败 / keys·paste 密码框 / taskId 状态 / 单条账
// v0.6: sf_pc_act 加 拖拽/滚轮；新增 sf_pc_launch 启动应用（pc_helper）
// v0.6fix: 期望不通过时等120/180ms重读tree最多3次（UIA滞后一帧会让值等于误判✗）
// 看：Windows UIAutomation（列窗 / 结构化树+digest / wait / 截图）
// 动：激活(校验前台) / 点击(校验屏幕+窗口范围) / 按键(危险键需 allowDanger) / 输入(保存并恢复剪贴板) / 元素级动作(带 verified 后验)
// 不调用 DSH cua。helper: features/pc_uia.ps1 (Windows PowerShell 5.1, UTF-8 BOM)
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { mkdirSync, appendFileSync, existsSync, readFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'

export const needs = ['defaultDir']

const PS1 = fileURLToPath(new URL('./pc_uia.ps1', import.meta.url))
const HELPER_EXE = process.env.PC_HELPER || 'D:/bianyiqi/pc_helper.exe'
let WORKDIR = process.cwd()
try { if (typeof hostDefaultDir === 'function') WORKDIR = hostDefaultDir() } catch {}
function b64(s) { return Buffer.from(String(s), 'utf8').toString('base64') }

function runPs(args, timeout = 30000) {
  let exe = ''
  try { if (existsSync(HELPER_EXE)) exe = HELPER_EXE } catch {}
  const r = exe
    ? spawnSync(exe, args, { encoding: 'utf8', timeout, maxBuffer: 32 * 1024 * 1024, windowsHide: true })
    : spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', PS1, ...args], { encoding: 'utf8', timeout, maxBuffer: 32 * 1024 * 1024, windowsHide: true })
  const label = exe ? 'pc_helper' : 'powershell'
  if (r.error) return { ok: false, error: 'spawn/timeout: ' + String(r.error.message || r.error), code: r.error.code || null, backend: label }
  if (r.status !== 0) return { ok: false, error: label + ' exit ' + r.status, stderr: String(r.stderr || '').slice(0, 600), backend: label }
  const out = String(r.stdout || '').trim()
  if (!out) return { ok: false, error: label + ' 无输出', stderr: String(r.stderr || '').slice(0, 600), backend: label }
  try { const j = JSON.parse(out); if (j && typeof j === 'object' && !Array.isArray(j) && !j.backend) j.backend = label; return j } catch (e) { return { ok: false, error: 'JSON 解析失败', raw: out.slice(0, 500), stderr: String(r.stderr || '').slice(0, 500), backend: label } }
}

function backendName() { try { return existsSync(HELPER_EXE) ? 'pc_helper' : 'powershell' } catch { return 'unknown' } }

let _wuRuntime = null
async function callWu(name, inputs) {
  try {
    const raw = readFileSync(join(WORKDIR, 'progs', name + '.wu'), 'utf8')
    const lines = raw.split(/\r?\n/)
    let i = 0
    while (i < lines.length && (lines[i].trim() === '' || lines[i].trim().startsWith('#'))) i++
    const body = lines.slice(i).join('\n')
    const head = ['pain then', 'crystal:time(burst, 999) then']
    for (let k = 0; k < inputs.length; k++) head.push('sys:math(set, ' + k + ', ' + inputs[k] + ') then')
    const source = head.concat([body]).join('\n')
    if (!_wuRuntime) _wuRuntime = await import(new URL('../wu-runtime.mjs', import.meta.url).href)
    const r = await _wuRuntime.wuRun({ source, mode: 'only', root: 'D:\\bianyiqi', timeoutMs: 8000, save: false, tempDir: join(WORKDIR, '_tmp', 'pc', 'wu'), tempName: 'pc_do_' + process.pid + '_' + Date.now() + '.wu' })
    const out = String((r && r.out) || '')
    const nums = [...out.matchAll(/\[RESULT\]\s*(-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)/g)].map((m) => Number(m[1]))
    if (!r || !r.ok) return { ok: false, error: 'wuRun not ok', err_class: r && r.err_class, out: nums }
    return { ok: true, out: nums }
  } catch (e) { return { ok: false, error: String(e) } }
}

function logAct(entry) {
  try {
    const dir = join(WORKDIR, '_tmp', 'pc')
    mkdirSync(dir, { recursive: true })
    appendFileSync(join(dir, '操作账.jsonl'), JSON.stringify(entry) + '\n', 'utf8')
  } catch {}
}

const outShape = { schema: { type: 'object' }, render(a, v) { return [{ type: 'text', text: JSON.stringify(v) }] } }


async function pcActCore(args, opt) {
          const a = args || {}
          const act = String(a.动作 || '').trim()
          const hwnd = Number(a.hwnd) || 0
          if (!hwnd) return { ok: false, error: '必须显式给 hwnd（无 hwnd 不允许点击/按键/输入）' }
          const max = Math.max(1, Math.min(400, Math.trunc(Number(a.max) || 120)))
          const depth = Math.max(1, Math.min(12, Math.trunc(Number(a.depth) || 8)))
          const actMap = { '激活': 'activate', '点击': 'click', '拖拽': 'drag', '滚轮': 'scroll', '按键': 'keys', '输入': 'paste', '调用': '调用', '设值': '设值', '勾选': '勾选', '选择': '选择', '展开': '展开', '折叠': '折叠', '滚动到': '滚动到' }
          const kind = actMap[act]
          if (!kind) return { ok: false, error: '动作只认 激活|点击|按键|输入|调用|设值|勾选|选择|展开|折叠|滚动到' }
          let r
          let log = { ts: new Date().toISOString(), hwnd, 动作: act }
          if (kind === 'activate') {
            r = runPs(['-cmd', 'activate', '-hwnd', String(hwnd)])
          } else if (kind === 'click') {
            if (typeof a.x !== 'number' || typeof a.y !== 'number') return { ok: false, error: '点击必须给 x/y' }
            log.x = Math.round(a.x); log.y = Math.round(a.y)
            r = runPs(['-cmd', 'click', '-hwnd', String(hwnd), '-x', String(Math.round(a.x)), '-y', String(Math.round(a.y))])
          } else if (kind === 'drag') {
            if (typeof a.x !== 'number' || typeof a.y !== 'number' || typeof a.x2 !== 'number' || typeof a.y2 !== 'number') return { ok: false, error: '拖拽必须给 x/y/x2/y2' }
            const dur = Math.max(50, Math.min(5000, Math.trunc(Number(a.durationMs) || 300)))
            log.x = Math.round(a.x); log.y = Math.round(a.y); log.x2 = Math.round(a.x2); log.y2 = Math.round(a.y2); log.durationMs = dur
            r = runPs(['-cmd', 'drag', '-hwnd', String(hwnd), '-x', String(Math.round(a.x)), '-y', String(Math.round(a.y)), '-x2', String(Math.round(a.x2)), '-y2', String(Math.round(a.y2)), '-durationMs', String(dur)])
          } else if (kind === 'scroll') {
            if (typeof a.x !== 'number' || typeof a.y !== 'number' || typeof a.delta !== 'number') return { ok: false, error: '滚轮必须给 x/y/delta' }
            const delta = Math.max(-12000, Math.min(12000, Math.round(a.delta)))
            log.x = Math.round(a.x); log.y = Math.round(a.y); log.delta = delta
            r = runPs(['-cmd', 'scroll', '-hwnd', String(hwnd), '-x', String(Math.round(a.x)), '-y', String(Math.round(a.y)), '-delta', String(delta)])
          } else if (kind === 'keys') {
            if (!a.keys) return { ok: false, error: '按键要 keys' }
            log.keysLen = String(a.keys).length
            const keyArgs = ['-cmd', 'keys', '-hwnd', String(hwnd), '-keysB64', b64(a.keys)]
            if (a.allowDanger === true) keyArgs.push('-allowDanger', '1')
            log.allowDanger = a.allowDanger === true
            r = runPs(keyArgs)
          } else if (kind === 'paste') {
            if (typeof a.text !== 'string') return { ok: false, error: '输入要给 text（字符串）' }
            log.textLen = a.text.length
            r = runPs(['-cmd', 'paste', '-hwnd', String(hwnd), '-textB64', b64(a.text)])
          } else {
            if (typeof a.index !== 'number' || a.index < 0) return { ok: false, error: '元素级动作必须给 index' }
            if (!a.expectName && !a.expectRole) return { ok: false, error: '元素级动作必须给 expectName 或 expectRole（防树变点错）' }
            if (kind === '设值' && typeof a.text !== 'string') return { ok: false, error: '设值要给 text' }
            log.index = a.index; log.elAction = kind
            if (kind === '设值') log.textLen = a.text.length
            const elArgs = ['-cmd', 'el', '-hwnd', String(hwnd), '-index', String(a.index), '-elAction', kind, '-max', String(max), '-depth', String(depth)]
            if (a.expectName) elArgs.push('-expectName', String(a.expectName))
            if (a.expectRole) elArgs.push('-expectRole', String(a.expectRole))
            if (kind === '设值') elArgs.push('-textB64', b64(a.text))
            r = runPs(elArgs)
          }
          log.title = (r && r.title) || ''
          log.ok = !!(r && r.ok)
          if (r && typeof r.verified !== 'undefined') log.verified = r.verified
          if (r && typeof r.after === 'string') log.afterLen = r.after.length
          if (r && !r.ok && r.error) log.error = String(r.error).slice(0, 200)
          if (!opt || opt.noLog !== true) logAct(log)
          return r
        
}


function nodeDigests(nodes) {
  const ns = Array.isArray(nodes) ? nodes : []
  const structural = ns.map((n) => [n.role, n.name, n.automationId].join('\u0001')).join('\u0002')
  const values = ns.map((n) => [n.value == null ? '' : n.value, n.selected == null ? '' : n.selected, n.enabled ? 1 : 0].join('\u0001')).join('\u0002')
  const h = (x) => createHash('sha256').update(x).digest('hex').slice(0, 32)
  return { sd: h(structural), vd: h(values) }
}

function defaultExpect(a, kind) {
  if (kind === 'activate') return { 前台为: Number(a.hwnd) }
  if (kind === '设值') return { 值等于: String(a.text == null ? '' : a.text), 节点index: a.index }
  if (kind === 'click' || kind === 'keys' || kind === 'paste') return { 有变化: true }
  return null
}

function evalExpect(exp, before, after, a, r) {
  if (!exp || typeof exp !== 'object') return { used: false, ok: false, why: '' }
  const checks = []
  if (exp.标题含 !== undefined) checks.push(['标题含', String((after && after.title) || '').includes(String(exp.标题含))])
  if (exp.值等于 !== undefined) {
    const idx = exp.节点index !== undefined ? Number(exp.节点index) : Number(a.index)
    const node = after && Array.isArray(after.nodes) ? after.nodes[idx] : null
    checks.push(['值等于', !!node && String(node.value == null ? '' : node.value) === String(exp.值等于)])
  }
  if (exp.窗口消失 === true) checks.push(['窗口消失', !!(after && after.__gone)])
  if (exp.前台为 !== undefined) checks.push(['前台为', Number(a.__fg) === Number(exp.前台为)])
  if (exp.节点名含 !== undefined) {
    const q = String(exp.节点名含)
    checks.push(['节点名含', !!(after && Array.isArray(after.nodes) && after.nodes.some((n) => String(n.name || '').includes(q)))])
  }
  if (exp.有变化 === true) {
    const bd = (before && before.__d) || {}; const ad = (after && after.__d) || {}
    checks.push(['有变化', (bd.sd !== ad.sd) || (bd.vd !== ad.vd) || String((before && before.title) || '') !== String((after && after.title) || '')])
  }
  if (!checks.length) return { used: false, ok: false, why: '' }
  return { used: true, ok: checks.every((c) => c[1]), why: checks.map((c) => c[0] + (c[1] ? '✓' : '✗')).join(' ') }
}

function loadTaskState(taskId) {
  try {
    const raw = readFileSync(join(WORKDIR, '_tmp', 'pc', '任务账.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean)
    for (let i = raw.length - 1; i >= 0; i--) {
      try { const j = JSON.parse(raw[i]); if (j.taskId === taskId && j.state) return j.state } catch {}
    }
  } catch {}
  return null
}

function saveTaskState(taskId, state) {
  try {
    const dir = join(WORKDIR, '_tmp', 'pc'); mkdirSync(dir, { recursive: true })
    appendFileSync(join(dir, '任务账.jsonl'), JSON.stringify({ ts: new Date().toISOString(), taskId, state }) + '\n')
  } catch {}
}

export function createFeature(host) {
  try { const d = host.defaultDir(); if (d) WORKDIR = d } catch {}

  return {
    name: 'pc',
    version: 6,
    tools: [
      {
        name: 'sf_pc_windows',
        description: '世界自带的电脑手·列窗：顶层窗口（hwnd/标题/pid/processName/class/位置/是否可见/是否前台/dpi）。默认只列可见窗；UIA 读，不调 DSH cua。',
        parameters: {
          type: 'object',
          properties: {
            含: { type: 'string', description: '只看标题含这个词的窗口' },
            limit: { type: 'number', description: '最多几条，默认 30' },
            只可见: { type: 'boolean', description: '默认 true；false 才把不可见窗也列出来' },
          },
          additionalProperties: false,
        },
        output: outShape,
        async execute(args) {
          const a = args || {}
          const onlyVis = a.只可见 !== false
          const j = runPs(['-cmd', 'windows', ...(onlyVis ? ['-visibleOnly', '1'] : [])])
          if (!Array.isArray(j)) return { ok: false, error: 'windows 失败', raw: j }
          let list = j
          if (a.含) list = list.filter((w) => String(w.title || '').includes(String(a.含)))
          const lim = Math.max(1, Math.min(200, Math.trunc(Number(a.limit) || 30)))
          return { ok: true, backend: backendName(), 总数: j.length, 命中: list.length, 窗口: list.slice(0, lim) }
        },
      },
      {
        name: 'sf_pc_tree',
        description: '世界自带的电脑手·看窗：给 hwnd 读 UIA 树。返回结构化 nodes（index/role/name/automationId/rect/center/enabled/offscreen/password/patterns/value）+ lines + digest（nodes 规范化 sha256；动作前后可比）+ max/depth（与 sf_pc_act 元素级同尺，默认 120/8）。',
        parameters: {
          type: 'object',
          properties: {
            hwnd: { type: 'number', description: '窗口句柄（sf_pc_windows 的 hwnd）' },
            max: { type: 'number', description: '最多几个节点，默认 120（上限 400）；做元素级动作时传给 sf_pc_act 同一个 max' },
            depth: { type: 'number', description: '最多几层，默认 8（上限 12）；做元素级动作时传给 sf_pc_act 同一个 depth' },
          },
          required: ['hwnd'],
          additionalProperties: false,
        },
        output: outShape,
        async execute(args) {
          const a = args || {}
          const hwnd = Number(a.hwnd) || 0
          if (!hwnd) return { ok: false, error: '缺 hwnd' }
          const max = Math.max(1, Math.min(400, Math.trunc(Number(a.max) || 120)))
          const depth = Math.max(1, Math.min(12, Math.trunc(Number(a.depth) || 8)))
          const j = runPs(['-cmd', 'tree', '-hwnd', String(hwnd), '-max', String(max), '-depth', String(depth)])
          if (!j || !j.ok) return j || { ok: false, error: 'tree 失败' }
          return { ok: true, backend: j.backend || backendName(), hwnd, title: j.title || '', count: j.count, max, depth, digest: j.digest || '', nodes: j.nodes || [], lines: (j.lines || []).join('\n') }
        },
      },
      {
        name: 'sf_pc_act',
        description: '世界自带的电脑手·原始动作（不过 认知_PC动作闸/后验，闭环请用 sf_pc_do）。全部动作都必须显式给 hwnd。激活/点击/拖拽/滚轮/按键/输入 + 元素级：调用/设值/勾选/选择/展开/折叠/滚动到（用 sf_pc_tree 的 index；必须给 expectName 或 expectRole 防树变；max/depth 要与 sf_pc_tree 同尺，默认 120/8）。设值/勾选/选择/展开/折叠会回读 verified；按键危险键（Alt+F4/Ctrl+W/Ctrl+S/Alt+Tab 等）默认拒，需 allowDanger:true；输入只保存/恢复文本剪贴板。',
        parameters: {
          type: 'object',
          properties: {
            动作: { type: 'string', description: '激活 | 点击 | 按键 | 输入 | 调用 | 设值 | 勾选 | 选择 | 展开 | 折叠 | 滚动到' },
            hwnd: { type: 'number', description: '窗口句柄（必填）' },
            x: { type: 'number', description: '点击/拖拽/滚轮·屏幕X（必填）' },
            y: { type: 'number', description: '点击/拖拽/滚轮·屏幕Y（必填）' },
            x2: { type: 'number', description: '拖拽·终点屏幕X（拖拽必填）' },
            y2: { type: 'number', description: '拖拽·终点屏幕Y（拖拽必填）' },
            durationMs: { type: 'number', description: '拖拽·持续时间毫秒，默认300' },
            delta: { type: 'number', description: '滚轮·滚动量（正向上/负向下，120=一格）' },
            keys: { type: 'string', description: '按键·SendKeys 串，如 {ENTER}、^v、%{F4}' },
            text: { type: 'string', description: '输入·要粘贴的文本（保存并恢复旧剪贴板）／设值·要写入的值' },
            index: { type: 'number', description: '元素级动作·sf_pc_tree 的 index' },
            expectName: { type: 'string', description: '元素级动作·预期 name，对不上就拒（防树变）' },
            expectRole: { type: 'string', description: '元素级动作·预期 role，对不上就拒' },
            max: { type: 'number', description: '元素级动作·树遍历节点上限（与 sf_pc_tree 的 max 一致，默认 120，上限 400）' },
            depth: { type: 'number', description: '元素级动作·树遍历深度上限（与 sf_pc_tree 的 depth 一致，默认 8，上限 12）' },
            allowDanger: { type: 'boolean', description: '按键·允许危险键（Alt+F4/Ctrl+W/Ctrl+S/Alt+Tab/Alt+Esc/Ctrl+Alt+Del）；默认 false' },
          },
          additionalProperties: false,
        },
        output: outShape,
        async execute(args) {
          return await pcActCore(args)
        },
      },
      {
        name: 'sf_pc_do',
        description: '世界自带的电脑手·闭环一步：认知_PC动作闸 → 执行(同 sf_pc_act 参数) → 结构·值双 digest + 期望对账 → 认知_PC操作后验 → 认知_PC任务环。期望={标题含? 值等于? 节点index? 窗口消失? 前台为? 节点名含? 有变化?}；不给按动作给默认期望（激活→前台为hwnd，设值→值等于text，点击/按键/输入→有变化）。taskId 状态持久化到 _tmp/pc/任务账.jsonl。',
        parameters: {
          type: 'object',
          properties: {
            动作: { type: 'string' }, hwnd: { type: 'number' }, x: { type: 'number' }, y: { type: 'number' },
            keys: { type: 'string' }, text: { type: 'string' },
            index: { type: 'number' }, expectName: { type: 'string' }, expectRole: { type: 'string' },
            max: { type: 'number' }, depth: { type: 'number' }, allowDanger: { type: 'boolean' },
            期望: { type: 'object', description: '期望：{标题含? 值等于? 节点index? 窗口消失? 前台为? 节点名含? 有变化?}；不给按动作给默认期望' },
            taskId: { type: 'string', description: '任务 id；给了则 已完成步数/无进展/已重试 跨调用持久化' },
            已确认: { type: 'boolean', description: '危险动作的确认位（等价 allowDanger 对闸而言）' },
            预算够: { type: 'boolean', description: '默认 true' },
            已重试: { type: 'number', description: '默认 0；给了 taskId 时用状态' },
            最大重试: { type: 'number', description: '默认 2' },
            已完成步数: { type: 'number', description: '默认 0' },
            总步数: { type: 'number', description: '默认 1' },
            无进展: { type: 'number', description: '默认 0' },
            无进展上限: { type: 'number', description: '默认 3' },
          },
          additionalProperties: false,
        },
        output: outShape,
        async execute(args) {
          const t0 = Date.now()
          const a = args || {}
          const hwnd = Number(a.hwnd) || 0
          if (!hwnd) return { ok: false, error: '必须显式给 hwnd' }
          const act = String(a.动作 || '').trim()
          const kindMap = { '激活': 'activate', '点击': 'click', '按键': 'keys', '输入': 'paste', '调用': '调用', '设值': '设值', '勾选': '勾选', '选择': '选择', '展开': '展开', '折叠': '折叠', '滚动到': '滚动到' }
          const kind = kindMap[act] || ''
          if (!kind) return { ok: false, error: '动作只认 激活|点击|按键|输入|调用|设值|勾选|选择|展开|折叠|滚动到' }
          const elActs = ['调用', '设值', '勾选', '选择', '展开', '折叠', '滚动到']
          const isEl = elActs.includes(act)
          const max = Math.max(1, Math.min(400, Math.trunc(Number(a.max) || 120)))
          const depth = Math.max(1, Math.min(12, Math.trunc(Number(a.depth) || 8)))
          const treeNow = () => runPs(['-cmd', 'tree', '-hwnd', String(hwnd), '-max', String(max), '-depth', String(depth)])
          let before = treeNow()
          if (before && before.ok) before.__d = nodeDigests(before.nodes)
          const targetKnown = !!(before && before.ok && before.digest)
          const expectGiven = !!(a.expectName || a.expectRole)
          const danger = kind === 'keys' && !!a.keys && /(%\{F4\}|\^[wWsS]|%\{TAB\}|%\{ESC\}|\^%\{DEL\})/i.test(String(a.keys))
          let password = false
          const nodes0 = (before && before.nodes) || []
          if (isEl) {
            const n = nodes0[Number(a.index)]
            password = !!(n && n.password)
          } else if (kind === 'keys' || kind === 'paste') {
            password = nodes0.some((n) => n.focused === true && n.password === true)
          }
          const budget = a.预算够 !== false
          const confirmed = a.已确认 === true || a.allowDanger === true
          const gate = await callWu('认知_PC动作闸', [targetKnown ? 1 : 0, isEl ? 1 : 0, expectGiven ? 1 : 0, danger ? 1 : 0, password ? 1 : 0, budget ? 1 : 0, confirmed ? 1 : 0])
          if (!gate.ok || !gate.out || gate.out.length < 2) return { ok: false, stage: '闸', error: (gate && gate.error) || '认知_PC动作闸 调用失败', raw: gate }
          const g2 = gate.out.slice(-2)
          const 裁决 = g2[0], 原因码 = g2[1]
          if (裁决 !== 1) {
            const elapsed0 = Date.now() - t0
            logAct({ ts: new Date().toISOString(), do: true, stage: '闸', taskId: a.taskId || null, hwnd, 动作: act, 裁决, 原因码, ok: false, 耗时ms: elapsed0 })
            return { ok: false, stage: '闸', 裁决, 原因码, 要确认: 裁决 === 2, 密码框: password, digestBefore: (before && before.digest) || '', 耗时ms: elapsed0 }
          }
          const prevTask = a.taskId ? loadTaskState(String(a.taskId)) : null
          const retryCount = a.已重试 !== undefined ? Number(a.已重试) : (prevTask ? Number(prevTask.retryCount) || 0 : 0)
          const maxRetry = a.最大重试 !== undefined ? Number(a.最大重试) : 2
          const r = await pcActCore(confirmed ? { ...a, allowDanger: true } : a, { noLog: true })
          let after = treeNow()
          if (!after || !after.ok) { await new Promise((res) => setTimeout(res, 120)); after = treeNow() }
          let readFailed = false
          let windowGone = false
          if (after && after.ok) after.__d = nodeDigests(after.nodes)
          else {
            const wl = runPs(['-cmd', 'windows'])
            const exists = Array.isArray(wl) && wl.some((w) => Number(w.hwnd) === hwnd)
            readFailed = exists
            windowGone = !exists
            after = { ok: false, title: '', nodes: [], __gone: windowGone, __d: { sd: '', vd: '' } }
          }
          const expGiven = a.期望 && typeof a.期望 === 'object' ? a.期望 : null
          const exp = expGiven || defaultExpect(a, kind)
          if (exp && exp.窗口消失 === true) after.__gone = windowGone
          let fgForEval
          if (exp && exp.前台为 !== undefined) {
            let fg = (r && r.actual !== undefined && r.actual !== null) ? Number(r.actual) : NaN
            if (!Number.isFinite(fg)) {
              const wl = runPs(['-cmd', 'windows'])
              if (Array.isArray(wl)) { const f = wl.find((w) => w.isForeground); if (f) fg = Number(f.hwnd) }
            }
            fgForEval = fg
          }
          const evalArgs = { ...a, __fg: fgForEval }
          let ex = exp ? evalExpect(exp, before, after, evalArgs, r) : { used: false, ok: false, why: '' }
          // 2026-12-19 热跑实测：helper 回读对，但紧接着的 tree 有时滞后一帧 → 期望误判✗。期望不通过先等再重读，最多3次。
          for (let k = 0; ex.used && !ex.ok && k < 3; k++) {
            await new Promise((res) => setTimeout(res, k === 0 ? 120 : 180))
            const rtry = treeNow()
            if (rtry && rtry.ok) { after = rtry; after.__d = nodeDigests(after.nodes); if (exp && exp.窗口消失 === true) after.__gone = windowGone; ex = evalExpect(exp, before, after, evalArgs, r) }
            else {
              const wl = runPs(['-cmd', 'windows'])
              const exists = Array.isArray(wl) && wl.some((w) => Number(w.hwnd) === hwnd)
              windowGone = !exists
              if (!exists && exp && exp.窗口消失 === true) { after = { ok: false, title: '', nodes: [], __gone: true, __d: { sd: '', vd: '' } }; ex = evalExpect(exp, before, after, evalArgs, r) }
            }
          }
          let verified = r && r.verified === true ? 1 : 0
          if (ex.used) verified = ex.ok ? 1 : 0
          const sdChanged = !!(before && before.__d && after && after.__d && before.__d.sd !== after.__d.sd)
          const vdChanged = !!(before && before.__d && after && after.__d && before.__d.vd !== after.__d.vd)
          const changed = !readFailed && (sdChanged || vdChanged)
          const expectGoneOk = !!(exp && exp.窗口消失 === true && windowGone)
          const conflict = !!(ex.used && !ex.ok && !readFailed && (sdChanged || vdChanged))
          let digestBit = changed ? 1 : 0
          if (ex.used && !ex.ok) digestBit = 0
          let windowGoneBit = windowGone ? 1 : 0
          if (expectGoneOk) windowGoneBit = 0
          const okBit = ((r && r.ok) || expectGoneOk) ? 1 : 0
          const post = await callWu('认知_PC操作后验', [okBit, verified, digestBit, windowGoneBit, retryCount, maxRetry])
          if (!post.ok || !post.out || post.out.length < 3) return { ok: false, stage: '后验', error: (post && post.error) || '认知_PC操作后验 调用失败', raw: post }
          const p3 = post.out.slice(-3)
          const 结论码 = p3[0], 可重试位 = p3[1], 重试余量 = p3[2]
          const success = 结论码 === 0
          const doneBefore = prevTask ? Number(prevTask.doneSteps) || 0 : Number(a.已完成步数) || 0
          const totalSteps = a.总步数 !== undefined ? Number(a.总步数) : (prevTask && prevTask.totalSteps !== undefined ? Number(prevTask.totalSteps) : 1)
          const noProgressBefore = prevTask ? Number(prevTask.noProgress) || 0 : Number(a.无进展) || 0
          const maxNoProgress = a.无进展上限 !== undefined ? Number(a.无进展上限) : 3
          const doneSteps = success ? doneBefore + 1 : doneBefore
          const noProgress = success ? 0 : noProgressBefore + 1
          const loop = await callWu('认知_PC任务环', [doneSteps, totalSteps, 结论码, noProgress, maxNoProgress])
          let 下一步 = null, 任务原因 = null
          if (loop.ok && loop.out && loop.out.length >= 2) { const l2 = loop.out.slice(-2); 下一步 = l2[0]; 任务原因 = l2[1] }
          const nextRetry = 结论码 === 1 ? retryCount + 1 : (success ? 0 : retryCount)
          if (a.taskId) saveTaskState(String(a.taskId), { doneSteps, totalSteps, noProgress, retryCount: nextRetry, lastCode: 结论码, 下一步 })
          const elapsed = Date.now() - t0
          logAct({ ts: new Date().toISOString(), do: true, taskId: a.taskId || null, hwnd, 动作: act, 裁决, 原因码, ok: success, 执行ok: !!(r && r.ok), verified: verified === 1, 期望: expGiven ? expGiven : (exp ? '默认' : null), 期望结果: ex.why || '', 后验: 结论码, 可重试位, 重试余量, 下一步, 任务原因, digestBefore: (before && before.digest) || '', digestAfter: (after && after.digest) || '', 结构变: sdChanged, 值变: vdChanged, digestChanged: changed, 证据冲突: conflict, windowGone, readFailed, 已重试: retryCount, 耗时ms: elapsed })
          return { ok: success, stage: '完成', 裁决, 原因码, 执行: r, 执行ok: !!(r && r.ok), 后验: { 结论码, 可重试位, 重试余量 }, 下一步, 任务原因, verified: verified === 1, 期望: expGiven ? 'given' : (exp ? 'default' : null), 期望结果: ex.why || '', 结构变: sdChanged, 值变: vdChanged, digestChanged: changed, digestBefore: (before && before.digest) || '', digestAfter: (after && after.digest) || '', 证据冲突: conflict, windowGone, readFailed, 已重试: retryCount, 耗时ms: elapsed, taskId: a.taskId || null }
        },
      },
      {
        name: 'sf_pc_wait',
        description: '世界自带的电脑手·等：等窗口/标题/元素出现，超时返回 timeout:true。给 hwnd 或 titleContains；nameContains 找窗内元素（有界 DFS，限 max/depth，不再 FindAll 全树）。',
        parameters: {
          type: 'object',
          properties: {
            hwnd: { type: 'number', description: '等这个窗口存在且可见' },
            titleContains: { type: 'string', description: '等标题含这个词的顶层窗出现' },
            nameContains: { type: 'string', description: '等窗内元素 name 含这个词' },
            timeoutMs: { type: 'number', description: '默认 5000' },
            intervalMs: { type: 'number', description: '默认 300' },
            max: { type: 'number', description: 'nameContains 搜索节点上限，默认 600' },
            depth: { type: 'number', description: 'nameContains 搜索深度上限，默认 12' },
          },
          additionalProperties: false,
        },
        output: outShape,
        async execute(args) {
          const a = args || {}
          const hwnd = Number(a.hwnd) || 0
          if (!hwnd && !a.titleContains) return { ok: false, error: 'wait 要 hwnd 或 titleContains' }
          const tmo = Math.max(100, Math.min(120000, Math.trunc(Number(a.timeoutMs) || 5000)))
          const itv = Math.max(50, Math.min(5000, Math.trunc(Number(a.intervalMs) || 300)))
          const mx = Math.max(1, Math.min(2000, Math.trunc(Number(a.max) || 600)))
          const dp = Math.max(1, Math.min(20, Math.trunc(Number(a.depth) || 12)))
          const ps = ['-cmd', 'wait', '-timeoutMs', String(tmo), '-intervalMs', String(itv), '-max', String(mx), '-depth', String(dp)]
          if (hwnd) ps.push('-hwnd', String(hwnd))
          if (a.titleContains) ps.push('-titleContains', String(a.titleContains))
          if (a.nameContains) ps.push('-nameContains', String(a.nameContains))
          return runPs(ps, tmo + 15000)
        },
      },
      {
        name: 'sf_pc_launch',
        description: '世界自带的电脑手·启动应用：用 helper 的 Process.Start 启动一个可执行文件/文档，返回 pid；启动后可用 sf_pc_wait 等窗口。参数 路径 必填，参数/工作目录 可选。',
        parameters: {
          type: 'object',
          properties: {
            路径: { type: 'string', description: '要启动的可执行文件或文档路径' },
            参数: { type: 'string', description: '可选：命令行参数' },
            工作目录: { type: 'string', description: '可选：工作目录' },
          },
          required: ['路径'],
          additionalProperties: false,
        },
        output: outShape,
        async execute(args) {
          const a = args || {}
          if (!a.路径) return { ok: false, error: '缺 路径' }
          const ps = ['-cmd', 'launch', '-path', String(a.路径)]
          if (a.参数) ps.push('-args', String(a.参数))
          if (a.工作目录) ps.push('-cwd', String(a.工作目录))
          return runPs(ps, 30000)
        },
      },
      {
        name: 'sf_pc_shot',
        description: '世界自带的电脑手·截图到 PNG（不返回 base64）。给 hwnd 先试 PrintWindow（可截被遮挡窗），失败退回 CopyFromScreen 屏幕矩形（被遮挡会截到上层窗，mode 会标）；不给截全屏。path 只许在 _tmp/pc 下且 .png。',
        parameters: {
          type: 'object',
          properties: {
            hwnd: { type: 'number', description: '可选：只截这个窗口的矩形' },
            path: { type: 'string', description: '可选：输出 PNG 路径（只许在工作区 _tmp/pc 下，.png）' },
          },
          additionalProperties: false,
        },
        output: outShape,
        async execute(args) {
          const a = args || {}
          const hwnd = Number(a.hwnd) || 0
          const base = resolve(WORKDIR, '_tmp', 'pc')
          let out = a.path ? resolve(String(a.path)) : ''
          if (out) {
            if (!out.toLowerCase().startsWith(base.toLowerCase() + sep) || !/\.png$/i.test(out)) return { ok: false, error: 'path 只许在 ' + base + ' 下且 .png' }
          } else {
            mkdirSync(base, { recursive: true })
            out = join(base, 'shot-' + Date.now() + '.png')
          }
          const ps = ['-cmd', 'shot', '-out', out]
          if (hwnd) ps.push('-hwnd', String(hwnd))
          const r = runPs(ps, 30000)
          return r
        },
      },
    ],
  }
}
