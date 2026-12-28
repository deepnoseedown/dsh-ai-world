// 吾语运行时桥 · P0
//
// 只做一件事：把一段吾语源码跑起来，收 stdout，判成败。
// 依据：E:\DeepSeek 工作区\创世大陆-交接\知识显形模块\08-吾语植入·蓝图.md
//       决定 5（不带终端，宿主当启动器）+ H6（直连可行）+ H8（cwd 错不报 FATAL）+ P0
//
// 设计约束（实测得来，别改回去）：
//   H6  直接 spawn qiyuan.exe，argv 只吃程序路径，中文相对/绝对都通
//   H8  cwd 必须是「qiyuan.exe + 各种库sss 的共同父目录」，否则库静默失效
//   H8  失败信号有三个：[FATAL] / [停止] / [错误]，并且 status 恒为 0，不可信
//   H7  诊断只在 run 模式出现；only 模式会把它整体压掉
//   医案 每次运行都会向 医案记录sssss.txt 追加一行，程序名固定为 _wurun
//        ⟹ 清理：吾语终端.exe --exec "净 _wurun"
//   壳网 每次运行都会往 shell_net.db 建节点（实测连无参运行都会），这是固有副作用

import { execFile } from 'node:child_process'
import { createServer, request as httpRequest } from 'node:http'
import { randomBytes } from 'node:crypto'
import { writeFileSync, mkdirSync, mkdtempSync, readFileSync, appendFileSync, renameSync, rmSync, readdirSync, existsSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

// 库根：qiyuan.exe 与 各种库sss 的共同父目录。
// 分发时这两个东西要放在同一父目录下，cwd 指向它，硬编码路径问题自然消失。
const LEGACY_WUYU_ROOT = 'D:\\bianyiqi'
const BUNDLED_WUYU_ROOT = fileURLToPath(new URL('./wuyu', import.meta.url))
// 分发包自带 wuyu/qiyuan.exe、各种库sss、认知库；开发机有 D:\bianyiqi 时仍优先用它。
// QIYUAN_ROOT 可显式覆盖。
export const WU_DEFAULT_ROOT = (() => {
  const forced = String(process.env.QIYUAN_ROOT || '').trim()
  if (forced) return resolve(forced)
  return existsSync(join(LEGACY_WUYU_ROOT, 'qiyuan.exe')) ? LEGACY_WUYU_ROOT : BUNDLED_WUYU_ROOT
})()
// 壳网数据库默认在 root 下。插件侧的多个工具读 QIYUAN_SHELL_DB；
// 没有它时它们会退回 D:/bianyiqi，分发包在新机器上就会读错地方。
if (!process.env.QIYUAN_SHELL_DB && WU_DEFAULT_ROOT !== LEGACY_WUYU_ROOT) {
  process.env.QIYUAN_SHELL_DB = join(WU_DEFAULT_ROOT, 'shell_net.db')
}
// 临时程序固定叫这个名字：医案里的程序名就是它，好清。
// 【2026-12-13 第6任·sa1 复验的缺口】原来的串行队列只封同一进程内的并发；
//   两个宿主进程共用 %TEMP%\dsh-wuyu\_wurun.wu 时仍会互踩（sa1 记 缺[未]）。
//   临时名带上 pid：进程内靠队列串行，进程间靠各写各的文件。代价：医案里的程序名会变成 _wurun-<pid>。
const WU_TEMP_NAME = '_wurun-' + process.pid + '.wu'

const FAIL_RE = /\[FATAL\]|\[停止\]|\[错误\]/

// 解释器输出的 DIAGNOSIS_JSON 在 Windows 上**不是合法 JSON**：
// `"program": "D:\bianyiqi\ai..."` 里是裸反斜杠，`\a` `\心` 都是非法转义，
// JSON.parse 直接抛 "Bad escaped character"（实测：阳亢样本 position 29）。
// 所以先修 program 字段里的反斜杠，再兜一层非法转义。
function repairDiagJson(text) {
  let out = String(text).replace(
    /("program"\s*:\s*")([^"]*)(")/,
    (all, head, value, tail) => head + value.replace(/\\/g, '\\\\') + tail,
  )
  // 剩下那些不是合法转义序列的裸反斜杠，一律补成 \\。
  out = out.replace(/\\(.)/gs, (all, ch) => ('\\"/bfnrtu'.includes(ch) ? all : '\\\\' + ch))
  return out
}

// 从 stdout 里切 DIAGNOSIS_JSON 块。
// 返回 { diag, repaired }：切不出来时 diag=null（only 模式本来就没有，见 H7）；
// repaired=true 表示这次是靠修复非法 JSON 才解析成功的。
export function parseDiagnosis(stdout) {
  // 注意：分隔符与内容之间只有一个换行。写成 `\s*\n` 会要求两个换行，直接切不出来
  // （第一版就是这么错的，实测 3 个样本 diag 全为 null）。
  const m = String(stdout || '').match(
    /--- DIAGNOSIS_JSON ---\r?\n([\s\S]*?)\r?\n\s*--- END_DIAGNOSIS_JSON ---/,
  )
  if (!m) return { diag: null, repaired: false }
  try {
    return { diag: JSON.parse(m[1]), repaired: false }
  } catch (strictError) {
    try {
      return { diag: JSON.parse(repairDiagJson(m[1])), repaired: true }
    } catch (looseError) {
      return { diag: null, repaired: false }
    }
  }
}

// 只读 formula_locks，不读证型名（十大发现 §15：诊断＝公式锁定态检测；
// 证型只是最终结论，简单程序上会给出误导性的标签）。
function locksOf(diag) {
  const list = diag && Array.isArray(diag.formula_locks) ? diag.formula_locks : []
  return list.map((f) => (typeof f === 'string' ? f : f && f.formula)).filter(Boolean)
}

function runOnce(exe, args, { cwd, env, timeoutMs }) {
  return new Promise((resolveRun) => {
    execFile(
      exe,
      args,
      { cwd, env, timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        resolveRun({ error, stdout: String(stdout || ''), stderr: String(stderr || '') })
      },
    )
  })
}

/**
 * @param {object} opts
 * @param {string} opts.source   完整的吾语源码（调用方自己拼 pain/晶:时/import 头）
 * @param {'only'|'run'} [opts.mode]  only＝只看（2 行，无诊断）｜run＝全量（含 DIAGNOSIS_JSON）
 * @param {string} [opts.root]   库根，默认 D:\bianyiqi
 * @param {string} [opts.tempDir] 临时 .wu 落在哪，默认 <os.tmpdir()>\dsh-wuyu
 *        默认**不放 root 下面**：root 在分发版里是只读的包目录（见 build-wuyu.mjs）。
 *        实测：临时程序放 root 之外不影响库加载——库搜索靠 cwd，不靠程序文件的位置。
 * @param {number} [opts.timeoutMs]
 * @param {string} [opts.exe]    qiyuan.exe 路径，默认 <root>\qiyuan.exe
 */
// wuRun 的串行链（唯一 spawn 口的队列）：见 wuRun 里的注释。
let 队列 = Promise.resolve()
let 旁路序号 = 0

// 【启N 自动计数 · 2026-12-15 工位7 · 意见箱 E957289】
//   问题：汇报要求带「启N」（本轮起了几次 qiyuan.exe），但一直是人记 —— 记不住就写不出来。
//   做法：在**唯一 spawn 口** wuRun 入口处加一。这个模块里只有 runInner 会 spawn，
//        而 runInner 只被 wuRun 调用（见上一条注释的串行链），所以计数 = 真实启动次数。
//   读法：wuRun 回执里带 启N；另有 get启动次数() 供宿主在别处取。
//   为什么不在 runInner 里加：runInner 可能因「empty source」提前返回而不真 spawn，
//        在入口加才保证「每调一次算一次」，与人的直觉口径一致（口径写在回执字段名里）。
let 启动次数 = 0

export function get启动次数() {
  return 启动次数
}

export function 重置启动次数() {
  启动次数 = 0
  return 0
}

export async function wuRun(opts = {}) {
  // 【串行队列 · 2026-12-13 第6任】qiyuan 只吃一个恒定临时文件名（医案里叫 _wurun），
  //   两个 wuRun 并行时：B 的 writeFileSync 落进 A 子进程的启动窗口，A 读到 B 的码，
  //   于是出值互换（pa01 实测：wu-runtime.mjs:102 恒定名、:109 覆盖、index.js 不传 tempName）。
  //   这里不加锁文件，也不给每次换名（换名会把 医案 里的程序名打散，清理口径就废了）：
  //   只在本模块内串成一条链——wuRun 是唯一 spawn 口，串行即根治。
  启动次数 += 1
  // E116409：宿主桥内再调 wu_world 时，外层 qiyuan 正等 host_call 回应；若内层仍排同一条串行队列
  //   就成「外层等内层、内层等外层」死锁（工位7 实测 30s 超时）。内层（桥深度>0）走旁路：
  //   不排主队列，并用唯一 tempName，避免覆盖外层仍在使用的 _wurun-<pid>.wu。
  if (opts.bypassQueue === true) {
    旁路序号 += 1
    const 旁路名 = opts.tempName || ('_wurun-' + process.pid + '-b' + 旁路序号 + '.wu')
    return runInner({ ...opts, tempName: 旁路名 })
  }
  const 本次 = 队列.then(() => runInner(opts), () => runInner(opts))
  队列 = 本次.then(() => undefined, () => undefined)
  return 本次
}

async function runInner(opts = {}) {
  const root = String(opts.root || WU_DEFAULT_ROOT)
  const mode = opts.mode === 'run' ? 'run' : 'only'
  const source = String(opts.source || '')
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Math.trunc(opts.timeoutMs) : 20000
  const exe = String(opts.exe || join(root, 'qiyuan.exe'))
  const tempDir = String(opts.tempDir || join(tmpdir(), 'dsh-wuyu'))
  const file = join(tempDir, opts.tempName || WU_TEMP_NAME)

  if (!source.trim()) return { ok: false, error: 'empty source' }

  // UTF-8、无 BOM。带 BOM 时第一个力晶会被读成 "\ufeffpain" 直接 FATAL。
  try {
    mkdirSync(tempDir, { recursive: true })
    writeFileSync(file, source, 'utf8')
  } catch (error) {
    return { ok: false, error: 'cannot write temp program: ' + file + ' (' + error.message + ')' }
  }

  const env = { ...process.env }
  // 【必须关掉随机突变】解释器每 1/1000 个 then 会随机跳过一个"非数据力晶"（实测：2026-12-08）。
  //   不关掉，同一段程序两次结果可能不同 —— 回归、对比、测天花板全部失真。
  //   我们今天一整轮的实测都漏了这一条，把突变当成了"程序太长被截断"。
  //   要故意测突变行为时才覆盖它（传 mutate:true）。
  env.QIYUAN_MUTATE = opts.mutate === true ? '1' : '0'
  // 【壳网默认落盘】2026-12-17 用户裁定：壳网是行为检测/潜意识层，跑程序就要积累；默认 save:true（QIYUAN_NOSAVE=0），
  //   只有显式 opts.save===false（调用方传 save:false）才设 QIYUAN_NOSAVE=1 止写，供可复现测试。
  env.QIYUAN_NOSAVE = opts.save === false ? '1' : '0'
  // 【宿主闸：分发包固定 DENY_OS=3】（2026-12-09 · 解释器侧新增，权威清单见
  //   ai独立王国sssss/危险原语清单sssss.txt）
  //   0=全放行｜未设/1=只禁桌面类｜2=再禁执行类（shell/进程/网络）｜3=再禁写盘类｜4=再禁读盘类
  //   为什么默认 3：qiyuan.exe 是插件 spawn 的子进程，**不受 DSH 沙箱约束**。
  //   实测过：`file_write` 能写工作区外的文件；桌面类原语能操作真实鼠标键盘。
  //   默认只关桌面（1）挡不住 `run_command` 这类执行逃逸，所以这里钉 3。
  //   要跑桌面/执行类，宿主要显式改这个变量（不是调用方能随手开的）。
  // 【2026-12-09 实测后的取值】固定 3，不要用 4：
  //   实测 api=0.2.6：=2/3 时 explore（读盘）放行；=4 时 explore 被拦
  //   （[错误] 危险原语被宿主闸拦下: sys:explore（类别=读盘…））⟹ 依赖 explore 的库全废。
  //   另：=3 并未拦 crystallize(file) 的写盘（与「=3 加拦写盘」的说法不符，已报解释器侧）。
  //   =3 与 =2 在当前构建行为一致，取 3 是为了贴住「至少拦执行」的口径，不是因为它多拦了一层。
  env.QIYUAN_DENY_OS = String(opts.denyOS !== undefined ? opts.denyOS : (process.env.QIYUAN_DENY_OS || '3'))
  // E116409·B host bridge：本次 wuRun 期间起 127.0.0.1 随机端口 + 随机 token（路径 /<token>）；
  //   子进程结束/超时/异常都关服务并递归清理本次临时目录 QIYUAN_HOST_BRIDGE_DIR。
  //   协议见 index.js 执行器：POST JSON {tool,args,want?,确认?,regs?} 或 {args_file,response_file,regs}；
  //   白名单 wu_world(run/call)、wire(source/find/query/tag/revert)、schedule_list、host_ledger(hasKey/last/append)。
  //   main.c 的窄闸只在 QIYUAN_HOST_BRIDGE 精确 URL / QIYUAN_HOST_BRIDGE_DIR 内放行 http_post/file_write/file_append；DENY_OS 不降级。
  let 桥服务 = null
  let 桥启用 = false
  let 桥端口 = 0
  let 桥深度 = 0
  let 桥目录 = ''
  let 最终源 = source
  const 桥配置 = opts.hostBridge && typeof opts.hostBridge.执行 === 'function' ? opts.hostBridge : null
  if (桥配置) {
    桥深度 = Number.isFinite(Number(桥配置.深度)) ? Math.max(0, Math.trunc(Number(桥配置.深度))) : 0
    桥目录 = mkdtempSync(join(tempDir, 'bridge-'))
    const 桥令牌 = randomBytes(24).toString('hex')
    const 桥根 = resolve(桥目录)
    const 桥内路径 = (p) => {
      const s = String(p == null ? '' : p).trim()
      if (!s || s.includes('\0')) throw new Error('路径为空或非法')
      if (/(^|[\\/])\.\.([\\/]|$)/.test(s)) throw new Error('路径禁止 ..')
      const abs = resolve(桥根, s)
      const low = abs.toLowerCase()
      const rootLow = 桥根.toLowerCase()
      if (!(low === rootLow || low.startsWith(rootLow + sep))) throw new Error('路径越界（必须在 QIYUAN_HOST_BRIDGE_DIR 内）')
      return abs
    }
    const 写入原子 = (路, 文本) => {
      const tmp = join(桥根, '.tmp-' + process.pid + '-' + randomBytes(8).toString('hex'))
      try { writeFileSync(tmp, 文本, 'utf8'); renameSync(tmp, 路) } catch (error) {
        try { rmSync(tmp, { force: true }) } catch (e2) { void e2 }
        throw error
      }
    }
    const 数化 = (v) => {
      if (typeof v === 'number') return Number.isFinite(v) ? v : 0
      if (typeof v === 'boolean') return v ? 1 : 0
      if (typeof v === 'string') {
        const t = v.trim()
        if (t === 'true') return 1
        if (t === 'false') return 0
        if (/^-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(t)) return Number(t)
        if (/^\d{4}-\d\d-\d\dT/.test(t)) { const ms = Date.parse(t); return Number.isFinite(ms) ? ms : 0 }
      }
      return 0
    }
    const 提数 = (根, want, 文根) => {
      const nums = [0, 0, 0, 0, 0, 0]
      let n = 0
      const 取标签 = (prefix, 最大) => {
        let found = false
        let best = 0
        const seen = new Set()
        const walk = (o, d) => {
          if (!o || typeof o !== 'object' || d > 8 || (found && !最大)) return
          if (seen.has(o)) return
          seen.add(o)
          if (Array.isArray(o)) {
            for (const t of o) {
              if (typeof t !== 'string' || !t.startsWith(prefix)) continue
              const tail = t.slice(prefix.length).trim()
              if (!/^-?(?:\d+\.?\d*|\.\d+)$/.test(tail)) continue
              const v = Number(tail)
              if (!Number.isFinite(v)) continue
              if (!found || (最大 ? v > best : true)) { best = v; found = true; if (!最大) return }
            }
            if (found && !最大) return
            for (const v of o) { if (v && typeof v === 'object') { walk(v, d + 1); if (found && !最大) return } }
            return
          }
          for (const [k, v] of Object.entries(o)) {
            if (k === 'tags' && Array.isArray(v)) {
              for (const t of v) {
                if (typeof t !== 'string' || !t.startsWith(prefix)) continue
                const tail = t.slice(prefix.length).trim()
                if (!/^-?(?:\d+\.?\d*|\.\d+)$/.test(tail)) continue
                const nv = Number(tail)
                if (!Number.isFinite(nv)) continue
                if (!found || (最大 ? nv > best : true)) { best = nv; found = true; if (!最大) return }
              }
              if (found && !最大) return
            } else if (v && typeof v === 'object') {
              walk(v, d + 1)
              if (found && !最大) return
            }
          }
        }
        walk(根, 0)
        return found ? best : undefined
      }
      const 取路径 = (base, path) => {
        const p = String(path == null ? '' : path).trim()
        if (!p) return undefined
        if (p.startsWith('tag:')) return 取标签(p.slice(4), false)
        if (p.startsWith('maxTag:')) return 取标签(p.slice(7), true)
        const tokens = []
        const re = /([^.[\]]+)|\[(\d+)\]/g
        let m
        while ((m = re.exec(p)) !== null) {
          if (m[2] !== undefined) tokens.push(Number(m[2]))
          else tokens.push(m[1])
        }
        let cur = base
        for (const tok of tokens) {
          if (cur == null) return undefined
          cur = cur[tok]
        }
        return cur
      }
      if (Array.isArray(want)) {
        for (let i = 0; i < want.length && i < 6; i += 1) {
          let v = 取路径(根, want[i])
          if (v === undefined && 文根) v = 取路径(文根, want[i])
          nums[i] = 数化(v)
          n = i + 1
        }
      }
      return { nums, want_n: n }
    }
    const 账本路径 = () => join(String(桥配置.世界目录 || ''), '_tmp', '调度账.jsonl')
    const 读账 = () => {
      const rows = []
      try {
        const t = readFileSync(账本路径(), 'utf8')
        for (const line of t.split(/\r?\n/)) {
          if (!line.trim()) continue
          try { rows.push(JSON.parse(line)) } catch (error) { void error }
        }
      } catch (error) { void error }
      return rows
    }
    const 执行账本 = (args) => {
      const op = String((args && args.op) || '').trim()
      if (op === 'hasKey') {
        const key = String(args && args.key != null ? args.key : '').trim()
        if (!key) return { ok: false, error: 'host_ledger hasKey 需要 key' }
        const exists = 读账().some((r) => String(r.请求键) === key)
        return { ok: true, op, key, exists }
      }
      if (op === 'last') {
        const rows = 读账()
        const last = rows.length ? rows[rows.length - 1] : null
        return { ok: true, op, last }
      }
      if (op === 'append') {
        const rec = args && args.record
        if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return { ok: false, error: 'host_ledger append 需要 record 对象' }
        const ts = new Date().toISOString()
        const out = { ...rec, ts }
        try {
          mkdirSync(join(String(桥配置.世界目录 || ''), '_tmp'), { recursive: true })
          appendFileSync(账本路径(), JSON.stringify(out) + '\n', 'utf8')
        } catch (error) {
          return { ok: false, error: '调度账追加失败：' + ((error && error.message) || error) }
        }
        return { ok: true, op, appended: 1, ts }
      }
      return { ok: false, error: 'host_ledger op 只认 hasKey/last/append' }
    }
    const 超时ms = Number.isFinite(Number(桥配置.timeoutMs)) && Number(桥配置.timeoutMs) > 0 ? Math.trunc(Number(桥配置.timeoutMs)) : 55000
    const 限时 = async (p) => {
      let timer = null
      try {
        return await Promise.race([
          Promise.resolve(p),
          new Promise((resTimeout) => { timer = setTimeout(() => resTimeout({ ok: false, error: 'timeout', timeout: true }), 超时ms) }),
        ])
      } finally { if (timer) clearTimeout(timer) }
    }
    const 发送 = (res, code, obj) => {
      const 文 = JSON.stringify(obj == null ? null : obj)
      try { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(文) }); res.end(文) } catch (error) { void error }
    }
    const 处理 = async (req, res) => {
      try {
        if (req.method !== 'POST') { req.resume(); return 发送(res, 405, { ok: false, error: '只接受 POST' }) }
        const 路径 = String(req.url || '').split('?')[0]
        if (路径 !== '/' + 桥令牌) { req.resume(); return 发送(res, 403, { ok: false, error: '缺少或错误 token' }) }
        const chunks = []
        let 字节 = 0
        for await (const c of req) {
          字节 += c.length
          if (字节 > 65536) return 发送(res, 413, { ok: false, error: '请求体过大（>64KB）' })
          chunks.push(c)
        }
        let outer = null
        try { outer = JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null') } catch (error) { return 发送(res, 400, { ok: false, error: 'body 必须是 JSON' }) }
        if (!outer || typeof outer !== 'object' || Array.isArray(outer)) return 发送(res, 400, { ok: false, error: 'body 必须是 JSON 对象' })
        let 响应文件 = outer.response_file !== undefined ? String(outer.response_file) : null
        const 回 = (code, obj) => {
          try { if (响应文件) 写入原子(桥内路径(响应文件), JSON.stringify(obj)) } catch (error) { /* 写失败不掩盖原错误 */ }
          return 发送(res, code, obj)
        }
        const 深度 = 桥深度 + 1
        if (深度 > 1) return 回(403, { ok: false, error: '嵌套深度超限（最大 1）' })
        let body = outer
        if (outer.args_file !== undefined) {
          let 原文 = ''
          try { 原文 = readFileSync(桥内路径(outer.args_file), 'utf8') } catch (error) { return 回(400, { ok: false, error: 'args_file 不可读：' + ((error && error.message) || error) }) }
          if (Buffer.byteLength(原文) > 65536) return 回(413, { ok: false, error: 'args_file 过大（>64KB）' })
          const regs = Array.isArray(outer.regs) ? outer.regs : []
          const 填 = (s) => s.replace(/\{\{\s*(?:reg|r)(\d+)\s*\}\}/g, (all, idx) => {
            const v = Number(regs[Number(idx)])
            return Number.isFinite(v) ? String(v) : '0'
          })
          try { body = JSON.parse(填(原文)) } catch (error) { return 回(400, { ok: false, error: 'args_file(填 reg 后) 不是 JSON：' + ((error && error.message) || error) }) }
          if (!body || typeof body !== 'object' || Array.isArray(body)) return 回(400, { ok: false, error: 'args_file 内容必须是 JSON 对象' })
        }
        if (body.want !== undefined && !Array.isArray(body.want)) return 回(400, { ok: false, error: 'want 必须是数组' })
        const args = body.args && typeof body.args === 'object' && !Array.isArray(body.args) ? body.args : {}
        const want = Array.isArray(body.want) ? body.want : (Array.isArray(args.want) ? args.want : [])
        if (args.want !== undefined && !Array.isArray(args.want)) return 回(400, { ok: false, error: 'args.want 必须是数组' })
        if (want.length > 6) return 回(400, { ok: false, error: 'want 最多 6 个' })
        const 确认 = body['确认'] === true || args['确认'] === true || (args.args && typeof args.args === 'object' && args.args['确认'] === true)
        const tool = String(body.tool || body['工具'] || '').trim()
        if (!['wu_world', 'wire', 'schedule_list', 'host_ledger', 'host_tags_refresh'].includes(tool)) return 回(403, { ok: false, error: '工具越权：' + tool })
        if (tool === 'wu_world') {
          const act = String(args.act || '').trim()
          if (act !== 'run' && act !== 'call') return 回(403, { ok: false, error: 'wu_world 只允许 run/call' })
          if (act === 'run' && !确认) return 回(403, { ok: false, error: '写操作需确认（确认:true）' })
        } else if (tool === 'wire') {
          const op = String(args.op || '').trim()
          if (!['source', 'find', 'query', 'tag', 'revert'].includes(op)) return 回(403, { ok: false, error: 'wire op 不允许：' + op })
          if ((op === 'tag' || op === 'revert') && !确认) return 回(403, { ok: false, error: '写操作需确认（确认:true）' })
        } else if (tool === 'host_tags_refresh') {
          if (!确认) return 回(403, { ok: false, error: '写操作需确认（确认:true）' })
        }
        let 结果
        if (tool === 'host_ledger') 结果 = 执行账本(args)
        else if (tool === 'host_tags_refresh') {
          const 实体 = String(args.实体 || args.entity || '').trim()
          const 删前缀 = Array.isArray(args.删前缀) ? args.删前缀.map((x) => String(x)) : null
          const 加 = args.加 === undefined ? [] : (Array.isArray(args.加) ? args.加.map((x) => String(x)) : null)
          if (!实体) return 回(400, { ok: false, error: 'host_tags_refresh 需要 实体' })
          if (!删前缀 || !加) return 回(400, { ok: false, error: 'host_tags_refresh 的 删前缀/加 必须是数组' })
          if (删前缀.some((p) => p.length === 0)) return 回(400, { ok: false, error: '删前缀 不能含空串' })
          const 源 = await 限时(桥配置.执行({ tool: 'wire', args: { op: 'source', args: { 实体 } }, 确认: false, 深度 }))
          if (源 && 源.timeout) return 回(200, 源)
          if (!源 || typeof 源 !== 'object' || 源.ok === false) return 回(200, { ok: false, error: 'host_tags_refresh wire source 失败：' + ((源 && 源.error) || '无返回') })
          const 旧 = Array.isArray(源.tags) ? 源.tags.map((x) => String(x)) : []
          const 要删 = 旧.filter((t) => 删前缀.some((p) => t.startsWith(p)))
          const 写 = await 限时(桥配置.执行({ tool: 'wire', args: { op: 'tag', args: { id: 实体, 删: 要删, 加 } }, 确认: true, 深度 }))
          if (写 && 写.timeout) return 回(200, 写)
          const 写ok = !!(写 && typeof 写 === 'object' && 写.ok === true)
          结果 = {
            ok: 写ok,
            id: 实体,
            删掉: 要删,
            加到: 加,
            删掉数: 要删.length,
            加到数: 加.length,
            ...(写 && 写.标签数 !== undefined ? { 标签数: 写.标签数 } : {}),
            ...(写ok ? {} : { error: (写 && 写.error) || (写 && 写.拒绝) || 'wire_tag 失败' }),
          }
        }
        else 结果 = await 限时(桥配置.执行({ tool, args, 确认, 深度 }))
        if (!结果 || typeof 结果 !== 'object' || Array.isArray(结果)) 结果 = { ok: true, 结果 }
        else 结果 = { ...结果 }
        if (结果.ok === undefined) 结果.ok = true
        if (tool === 'schedule_list' && 结果.ok !== false) {
          const items = Array.isArray(结果.items) ? 结果.items : []
          const it = items.find((x) => x && x.title && String(x.title).includes('世界OS')) || items[0]
          if (it) {
            结果.next = it.scheduledAt || ''
            结果.delivered = (it.lastDelivery && (it.lastDelivery.deliveredAt || it.lastDelivery.scheduledAt)) || ''
          }
        }
        let wantUse = want
        if (!wantUse.length && tool === 'host_ledger') {
          if (args.op === 'hasKey') wantUse = ['exists']
          else if (args.op === 'last') wantUse = ['轮', 'tick', '预算', '最高优先', '调度', '版本']
          else if (args.op === 'append') wantUse = ['appended']
        } else if (!wantUse.length && tool === 'host_tags_refresh') {
          wantUse = ['删掉.length', '加到.length']
        }
        const { nums, want_n } = 提数(结果, wantUse, 结果.last && typeof 结果.last === 'object' ? 结果.last : null)
        结果.want = wantUse
        结果.want_n = want_n
        结果.nums = nums
        for (let i = 0; i < 6; i += 1) 结果['reg' + (10 + i)] = nums[i]
        return 回(200, 结果)
      } catch (error) {
        return 发送(res, 500, { ok: false, error: String((error && error.message) || error) })
      }
    }
    try {
      桥服务 = createServer((req, res) => { 处理(req, res).catch(() => { try { res.destroy() } catch (error) { void error } }) })
      await new Promise((resolveStart, rejectStart) => {
        桥服务.once('error', rejectStart)
        桥服务.listen(0, '127.0.0.1', () => resolveStart())
      })
      桥端口 = 桥服务.address().port
      桥启用 = true
    } catch (error) {
      try { if (桥服务) 桥服务.close() } catch (e2) { void e2 }
      try { if (桥目录) rmSync(桥目录, { recursive: true, force: true }) } catch (e2) { void e2 }
      return { ok: false, error: 'host bridge start failed: ' + ((error && error.message) || error) }
    }
    env.QIYUAN_HOST_BRIDGE = 'http://127.0.0.1:' + 桥端口 + '/' + 桥令牌
    env.QIYUAN_HOST_BRIDGE_TOKEN = 桥令牌
    env.QIYUAN_HOST_BRIDGE_DIR = 桥目录
    // 解释器0 的 sys:host_call 走文件轮询：它写 req-<pid>-<seq>.json 到 QIYUAN_HOST_BRIDGE_DIR；
    //   这里轮询收到后自呼 HTTP 处理器（同一份白名单/确认/深度/want 逻辑），写 resp-<id>.json / .ok / .nums 原子文件。
    const 已收请求 = new Set()
    const 自呼 = (文本) => new Promise((resolveReq, rejectReq) => {
      const req = httpRequest({
        host: '127.0.0.1', port: 桥端口, path: '/' + 桥令牌, method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(文本) },
      }, (r) => {
        const bufs = []
        r.on('data', (c) => bufs.push(c))
        r.on('end', () => {
          try { resolveReq(JSON.parse(Buffer.concat(bufs).toString('utf8') || 'null')) } catch (error) { rejectReq(error) }
        })
      })
      req.on('error', rejectReq)
      req.end(文本)
    })
    const 处理一个请求文件 = async (名) => {
      const id = 名.slice(4, -5)
      if (!id || 已收请求.has(id)) return
      let 原文 = ''
      try { 原文 = readFileSync(join(桥根, 名), 'utf8') } catch (error) { return }
      try { JSON.parse(原文) } catch (error) { return } // 可能还在写（未完成），下一轮再收
      已收请求.add(id)
      let 结果
      try { 结果 = await 自呼(原文) } catch (error) { 结果 = { ok: false, error: 'bridge dispatch failed: ' + ((error && error.message) || error) } }
      if (!结果 || typeof 结果 !== 'object') 结果 = { ok: false, error: 'bridge bad response' }
      const ok = 结果.ok === true ? '1' : '0'
      const nums = Array.isArray(结果.nums) ? 结果.nums.slice(0, 6) : [0, 0, 0, 0, 0, 0]
      while (nums.length < 6) nums.push(0)
      try {
        写入原子(join(桥根, 'resp-' + id + '.json'), JSON.stringify(结果))
        写入原子(join(桥根, 'resp-' + id + '.nums'), JSON.stringify(nums))
        写入原子(join(桥根, 'resp-' + id + '.ok'), ok)
      } catch (error) { void error }
    }
    const 轮询定时 = setInterval(() => {
      let 名们 = []
      try { 名们 = readdirSync(桥根) } catch (error) { return }
      for (const 名 of 名们) {
        if (!/^req-.+\.json$/.test(名)) continue
        处理一个请求文件(名).catch(() => {})
      }
    }, 15)
    if (typeof 轮询定时.unref === 'function') 轮询定时.unref()
    桥配置._停止轮询 = () => { try { clearInterval(轮询定时) } catch (error) { void error } }
    最终源 = source
      .replace(/\{\{\s*QIYUAN_HOST_BRIDGE\s*\}\}/g, env.QIYUAN_HOST_BRIDGE)
      .replace(/\{\{\s*QIYUAN_HOST_BRIDGE_TOKEN\s*\}\}/g, 桥令牌)
      .replace(/\{\{\s*QIYUAN_HOST_BRIDGE_PORT\s*\}\}/g, String(桥端口))
      .replace(/\{\{\s*QIYUAN_HOST_BRIDGE_DIR\s*\}\}/g, 桥目录.replace(/\\/g, '/'))
  }
  if (mode === 'only') {
    // 这就是终端里「只看」的实现（H7）
    env.QIYUAN_ONLY = '1'
    env.QIYUAN_LOG = '0'
  } else {
    delete env.QIYUAN_ONLY
    delete env.QIYUAN_LOG
  }

  if (桥启用) {
    // 占位符已替换；重写临时程序为最终源（UTF-8、无 BOM）
    try { writeFileSync(file, 最终源, 'utf8') } catch (error) {
      try { if (桥配置 && typeof 桥配置._停止轮询 === 'function') 桥配置._停止轮询() } catch (e2) { void e2 }
      try { 桥服务.close() } catch (e2) { void e2 }
      try { if (桥目录) rmSync(桥目录, { recursive: true, force: true }) } catch (e2) { void e2 }
      return { ok: false, error: 'cannot write bridged temp program: ' + file + ' (' + error.message + ')' }
    }
  }

  let 跑 = { error: null, stdout: '', stderr: '' }
  try {
    跑 = await runOnce(exe, [file], { cwd: root, env, timeoutMs })
  } finally {
    try { if (桥配置 && typeof 桥配置._停止轮询 === 'function') 桥配置._停止轮询() } catch (error) { void error }
    if (桥服务) {
      try { if (typeof 桥服务.closeAllConnections === 'function') 桥服务.closeAllConnections(); 桥服务.close() } catch (error) { void error }
    }
    if (桥目录) { try { rmSync(桥目录, { recursive: true, force: true }) } catch (error) { void error } }
  }
  const { error, stdout, stderr } = 跑

  const lines = stdout.split(/\r?\n/).filter((s) => s.length > 0)
  const problems = stdout.split(/\r?\n/).filter((s) => FAIL_RE.test(s))
  // 2026-12-11 12号：解析 [DONE]（在 stderr）——断言失败数与截断标志，sync 的失败闸靠它。
  // only 模式（LOG=0）没有 DIAGNOSIS_JSON，这是唯一能拿到 assertions/truncated 的来源。
  const doneLine = (String(stderr || '').match(/\[DONE\][^\n]*/) || [null])[0]
  const done = doneLine
    ? doneLine.match(/results=(\d+)\s+asserts=(\d+)\/(\d+)\s+delta=([-\d.]+)\s+truncated=(\d+)/)
    : null
  // 2026-12-12 12号：解释器 0.2.33+ 在 [DONE] 行尾给 err_class=ok|retry|fatal|human，
  //   插件优先读它，不再从 problems 猜（13号 的 P0-6）。
  const ecMatch = doneLine ? doneLine.match(/err_class=([a-z]+)/) : null
  const errClass = ecMatch ? ecMatch[1] : null
  const { diag, repaired } = parseDiagnosis(stdout)

  // H8：status 恒为 0，错误只体现在 stdout 的三个标记里。
  const ok = problems.length === 0 && !(error && error.killed)

  // 「跑完了但一行没吐」不是失败，但也不该只是绿灯：
  // 冷启动实测里，一个陌生 AI 写出一段「编译通过、零输出」的程序，被判成成功了。
  const empty = lines.length === 0
  const warnings = []
  if (empty && problems.length === 0) {
    warnings.push('零输出：程序跑完一行都没吐。ok=true 只表示没有失败标记，不代表它执行了你想执行的东西——先确认那几行真的跑到了。')
  }

  const result = {
    ok,
    mode,
    file,
    lines: lines.length,
    empty,
    warnings,
    problems: problems.slice(0, 5),
    locks: locksOf(diag),
    zheng: diag && diag.zheng ? diag.zheng.type : null,
    // 【八元链：这是能当判据的那一项，zheng 不是】（api 0.2.1）
    //   实测三档：全通道 coverage 1.00 / 只有固 0.50 / 纯计算 0.25，
    //   而「全通道」和「只有固」的 zheng **完全相同**（都是肾亏志衰）。
    //   ⟹ zheng 区分不出程序形状，chain.missing 能。用它判"这条程序缺哪一环"。
    链: diag && diag.chain
      ? {
        匹配: diag.chain.matching ?? null,
        路径: diag.chain.path ?? null,
        覆盖: diag.chain.coverage ?? null,
        缺环: Array.isArray(diag.chain.missing) ? diag.chain.missing : null,
      }
      : null,
    diagRepaired: repaired,
    diag,
    done: done ? {
      results: Number(done[1]),
      asserts: { failed: Number(done[2]), total: Number(done[3]) },
      delta: Number(done[4]),
      truncated: Number(done[5]),
    } : null,
    assertions: done ? { failed: Number(done[2]), total: Number(done[3]) } : null,
    truncated: done ? Number(done[5]) : null,
    err_class: errClass,
    // 【2026-12-13 第6任】体检行：把「终端里最能让人疼的三样」压成一行，顶在回执最前。
    //   终端本身是给人的菜单壳，不用搬；要搬的是它的语义——跑完先看证型与 err_class，不是只看 ok。
    体检: (() => {
      const 型 = diag && diag.zheng ? String(diag.zheng.type || '') : ''
      const 缺 = diag && diag.chain && Array.isArray(diag.chain.missing) ? diag.chain.missing : null
      const 余 = [
        型 ? '证型=' + 型 : (diag ? '证型=null(证据不足)' : '证型=无诊断(only)'),
        'err_class=' + (errClass || '?'),
      ]
      if (缺 && 缺.length) 余.push('缺环=' + 缺.join(','))
      const 行 = diag && Number.isFinite(diag.line) ? Number(diag.line) : null
      if (行) 余.push('行=' + 行)
      if (problems.length) 余.push('问题=' + problems.length)
      return 余.join(' · ')
    })(),
    // 2026-12-12 12号：P0-8（api 0.2.35+）——错误位置。only 模式没有诊断 JSON 时，
    //   从 [FATAL]/[错误] 文本里抠「第 N 行」与「未知力晶: X」。
    line: (diag && Number.isFinite(diag.line) ? diag.line : null)
      ?? (() => { const m = problems.join(' ').match(/第\s*(\d+)\s*行/); return m ? Number(m[1]) : null })(),
    failed_force: (diag && diag.failed_force) || (() => { const m = problems.join(' ').match(/未知力晶[:：]\s*([^\s（(]+)/); return m ? m[1] : null })(),
    out: stdout,
    ...(stderr.trim() ? { stderr: stderr.slice(0, 2000) } : {}),
    ...(error && error.killed ? { error: 'timeout ' + timeoutMs + 'ms' } : {}),
  }
  result.失败类别 = classifyFailure(result)
  // 【E957289】启N：到这一刻为止本进程起了几次 qiyuan.exe。
  //   写在 classifyFailure 之后，保证每条回执都有；不改任何既有字段。
  result.启N = 启动次数
  if (桥启用) result.宿主桥 = { 启用: true, 端口: 桥端口, 深度: 桥深度 }
  return result
}

// 2026-12-12 12号（错误分级）：插件要编排「重试 / 改程序 / 找人」，先得知道是哪种。
//   可重试 = 超时、随机抖动（重跑可能好）；不可重试 = 程序真错（语法/断言/截断，重跑只会掩盖）；
//   需人工 = 零输出、宿主闸拦下、没有明确标记的说不清。
export function classifyFailure(r) {
  const res = r || {}
  // 2026-12-12：优先用解释器的 err_class（0.2.33+）；没有才回退旧猜法。
  const EC = {
    retry: { 类别: '可重试', 理由: '解释器判 retry（重试可能好）' },
    fatal: { 类别: '不可重试', 理由: '解释器判 fatal（改程序，重试没用）' },
    human: { 类别: '需人工', 理由: '解释器判 human（要人看）' },
  }
  if (res.err_class && EC[res.err_class]) return EC[res.err_class]
  if (res.err_class === 'ok') return null
  const probs = Array.isArray(res.problems) ? res.problems.map(String).join('\n') : ''
  const a = res.assertions || (res.done && res.done.asserts) || null
  if (res.error && /timeout/i.test(String(res.error))) return { 类别: '可重试', 理由: '超时' }
  if (a && Number(a.failed) > 0) return { 类别: '不可重试', 理由: '断言失败：改程序或改期望，重跑不会变' }
  if (res.truncated) return { 类别: '不可重试', 理由: '被截断：拆程序或调大 QIYUAN_MAX_TOKENS' }
  if (/危险原语被宿主闸/.test(probs)) return { 类别: '需人工', 理由: '宿主闸拦下危险原语：要改的是宿主策略，不是程序' }
  if (/未知力晶|找不到库|不认识|\[FATAL\]|\[停止\]/.test(probs)) return { 类别: '不可重试', 理由: '程序本身有真错（看 problems 原文）' }
  if (res.empty) return { 类别: '需人工', 理由: '零输出：跑完了但一行没吐，说不清那几行执行到没有' }
  if (!res.ok) return { 类别: '需人工', 理由: '没有明确标记的失败，按需人工' }
  return null
}
