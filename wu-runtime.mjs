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
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

// 库根：qiyuan.exe 与 各种库sss 的共同父目录。
// 分发时这两个东西要放在同一父目录下，cwd 指向它，硬编码路径问题自然消失。
const WU_DEFAULT_ROOT = 'D:\\bianyiqi'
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
  // 【壳网不许回写】2026-12-12 解释器侧（api 0.2.56）实测：跑一次就把壳网写回去（老化/回收/新节点），
  //   下一个进程读到的是**另一个世界** —— 同一程序 fuse 命中 1 vs 6、节点数 21 vs 19、25 vs 27；
  //   带 QIYUAN_NOSAVE=1 后各跑 3 次完全一致。之前把这种漂移误判成「程序太长被截断」。
  //   要故意观察老化就传 save:true。
  env.QIYUAN_NOSAVE = opts.save === true ? '0' : '1'
  // 【宿主闸：分发包固定 DENY_OS=2】（2026-12-09 · 解释器侧新增，权威清单见
  //   ai独立王国sssss/危险原语清单sssss.txt）
  //   0=全放行｜未设/1=只禁桌面类｜2=再禁执行类（shell/进程/网络）｜3=再禁写盘类｜4=再禁读盘类
  //   为什么默认 2：qiyuan.exe 是插件 spawn 的子进程，**不受 DSH 沙箱约束**。
  //   实测过：`file_write` 能写工作区外的文件；桌面类原语能操作真实鼠标键盘。
  //   默认只关桌面（1）挡不住 `run_command` 这类执行逃逸，所以这里钉 2。
  //   要跑桌面/执行类，宿主要显式改这个变量（不是调用方能随手开的）。
  // 【2026-12-09 实测后的取值】固定 3，不要用 4：
  //   实测 api=0.2.6：=2/3 时 explore（读盘）放行；=4 时 explore 被拦
  //   （[错误] 危险原语被宿主闸拦下: sys:explore（类别=读盘…））⟹ 依赖 explore 的库全废。
  //   另：=3 并未拦 crystallize(file) 的写盘（与「=3 加拦写盘」的说法不符，已报解释器侧）。
  //   =3 与 =2 在当前构建行为一致，取 3 是为了贴住「至少拦执行」的口径，不是因为它多拦了一层。
  env.QIYUAN_DENY_OS = String(opts.denyOS !== undefined ? opts.denyOS : (process.env.QIYUAN_DENY_OS || '3'))
  if (mode === 'only') {
    // 这就是终端里「只看」的实现（H7）
    env.QIYUAN_ONLY = '1'
    env.QIYUAN_LOG = '0'
  } else {
    delete env.QIYUAN_ONLY
    delete env.QIYUAN_LOG
  }

  const { error, stdout, stderr } = await runOnce(exe, [file], { cwd: root, env, timeoutMs })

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
