#!/usr/bin/env node
// 主路判官 · MVP —— 认知程序静态体检（不用跑 qiyuan，不改世界）
// 用法：node 主路判官.mjs <程序.wu> [更多.wu…]  或  node 主路判官.mjs --all
// 干什么：读 认知库sssss.wu + 各骨细分专题力晶库/*.wu 的力晶定义（名 + 它写了哪些寄存器）；
//   扫程序源码（去 # 注释行），按语句模拟“寄存器是否被力晶输出污染”+来源力晶集合；
//   看程序 # out:N 指定的核心输出 reg8.. 有几个依赖力晶 → 判“主路候选 / 部分依赖疑似外壳 / 未见力晶”。
// 局限（缺[未]）：启发式（库体写的所有寄存器>=都算该力晶写；不建模寄存器别名/顺序副作用/控制流）；
//   不替代外部用例 sf_prove 与独立复核；只作“主路径判据”的第一道机检。
import fs from 'node:fs'
import path from 'node:path'

const ROOT = 'D:/bianyiqi/认知库'
const PROGDIR = path.join(ROOT, '认知程序_可运行程序与外部判据用例')
const SUBDIR = path.join(ROOT, '各骨细分专题力晶库')

const regNo = (s) => {
  s = String(s || '').trim()
  let m = /^reg(\d+)$/i.exec(s)
  if (m) return Number(m[1])
  m = /^(\d+)$/.exec(s)
  if (m) return Number(m[1])
  return null
}

function loadLibs() {
  const files = [path.join(ROOT, '认知库sssss.wu')]
  for (const f of fs.readdirSync(SUBDIR)) if (f.endsWith('.wu')) files.push(path.join(SUBDIR, f))
  const libs = new Map()
  for (const file of files) {
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/)
    let cur = null
    for (const raw of lines) {
      const line = raw.trim()
      if (!line || line.startsWith('#')) continue
      const def = /^([^\s:（(]+):\s*$/.exec(line)
      if (def) { cur = { name: def[1], writes: new Set(), file: path.basename(file) }; libs.set(cur.name, cur); continue }
      if (cur) collectWrites(line, cur.writes)
    }
  }
  return libs
}

function splitStmts(line) {
  return line.split(/(?:\s+then(?:\s+|$)|\s*然后\s*)/).map(s => s.trim()).filter(Boolean)
}

function addWrite(writes, tok) {
  const n = regNo(tok)
  if (n !== null) writes.add(n)
}

function collectWrites(line, writes) {
  for (const st of splitStmts(line)) {
    let m
    if ((m = /^sys:math\((.+)\)\s*$/.exec(st))) {
      const a = m[1].split(',').map(s => s.trim())
      const op = a[0]
      if (['set', 'addto', 'subto', 'multo', 'divto', 'abs', 'floorto', 'ceilito', 'floor'].includes(op)) addWrite(writes, a[1])
      else if (op === 'vget') addWrite(writes, a[3])
      else if (op === 'vset') { /* memory only */ }
    } else if ((m = /^sys:clampreg\((.+)\)\s*$/.exec(st))) {
      const a = m[1].split(',').map(s => s.trim()); addWrite(writes, a[3])
    } else if ((m = /^sys:cmp\((.+)\)\s*$/.exec(st))) {
      const a = m[1].split(',').map(s => s.trim()); addWrite(writes, a[0])
    } else if ((m = /^sys:into\((.+)\)\s*$/.exec(st))) {
      addWrite(writes, m[1])
    }
  }
}

function analyze(file, libs) {
  const text = fs.readFileSync(file, 'utf8')
  const lines = text.split(/\r?\n/)
  const header = lines.filter(l => /^#/.test(l))
  const outM = header.join('\n').match(/^#\s*out:\s*(\d+)/m)
  const outN = outM ? Number(outM[1]) : 0
  const chainLines = header.filter(l => /^#\s*认知链卡/.test(l)).join('\n')
  const chain = {
    has: /认知链卡/.test(chainLines),
    act: /认知动作|①/.test(chainLines),
    cond: /②|成立条件/.test(chainLines),
    boundary: /③|失效边界|失效/.test(chainLines),
    transfer: /④|可迁移/.test(chainLines),
    examples: /⑤|手推用例|反例/.test(chainLines),
  }
  let casesPath = file.replace(/\.wu$/i, '.cases')
  try { const alt = path.join(path.dirname(file), '..', 'cases', path.basename(file).replace(/\.wu$/i, '.cases')); if (!fs.existsSync(casesPath) && fs.existsSync(alt)) casesPath = alt } catch (e) {}
  const _cp = casesPath; const _fs = fs
  let cases = null
  try {
    const ct = _fs.readFileSync(_cp, 'utf8')
    const src = (ct.match(/^#\s*来源[:：](.+)$/m) || [])[1] || ''
    cases = { exists: true, source: src.trim(), external: /人工算|另一实现/.test(src), lines: ct.split(/\r?\n/).filter(l => /^\s*-?\d/.test(l) && /=>/.test(l)).length }
  } catch (e) { cases = { exists: false } }

  const taint = Array.from({ length: 16 }, () => new Set())
  const calls = []
  let unknownCalls = new Set()
  let execLines = 0
  for (let li = 0; li < lines.length; li++) {
    const raw = lines[li].trim()
    if (!raw || raw.startsWith('#')) continue
    execLines++
    for (const st of splitStmts(raw)) {
      let m
      if ((m = /^sys:math\((.+)\)\s*$/.exec(st))) {
        const a = m[1].split(',').map(s => s.trim()); const op = a[0]
        if (op === 'set') { const d = regNo(a[1]); if (d !== null) taint[d] = new Set(taint[regNo(a[2])] || []) }
        else if (op === 'vset' || op === 'vget') { if (op === 'vget') { const d = regNo(a[3]); if (d !== null) taint[d] = new Set(taint[regNo(a[1]) ?? -1] || []) } }
        else if (['addto', 'subto', 'multo', 'divto'].includes(op)) { const d = regNo(a[1]); const s = regNo(a[2]); if (d !== null && s !== null) for (const x of (taint[s] || [])) taint[d].add(x) }
        else if (['abs', 'floorto', 'ceilito', 'floor'].includes(op)) { /* unary: keep */ }
        continue
      }
      if ((m = /^sys:clampreg\((.+)\)\s*$/.exec(st))) {
        const a = m[1].split(',').map(s => s.trim()); const s = regNo(a[0]); const d = regNo(a[3]);
        if (s !== null && d !== null) taint[d] = new Set(taint[s] || []); continue
      }
      if ((m = /^sys:cmp\((.+)\)\s*$/.exec(st))) {
        const a = m[1].split(',').map(s => s.trim()); const d = regNo(a[0]); const s1 = regNo(a[1]); const s2 = regNo(a[2]);
        if (d !== null) { taint[d] = new Set(); for (const s of [s1, s2]) if (s !== null) for (const x of (taint[s] || [])) taint[d].add(x) }
        continue
      }
      if ((m = /^sys:into\((.+)\)\s*$/.exec(st))) { const d = regNo(m[1]); if (d !== null) taint[d] = new Set(); continue }
      if (/^sys:/.test(st) || /^晶:/.test(st) || /^系统:/.test(st)) continue
      // library force call?
      const cm = /^([^\s(]+)\s*\(/.exec(st)
      if (cm) {
        const name = cm[1]
        const lib = libs.get(name)
        if (lib) {
          calls.push({ line: li + 1, name, writes: [...lib.writes].sort((a, b) => a - b) })
          for (const r of lib.writes) if (r >= 0 && r < 16) taint[r] = new Set([name])
        } else if (!/^[A-Za-z_]+$/.test(name)) unknownCalls.add(name)
      }
    }
  }
  const core = []
  for (let i = 0; i < outN; i++) { const r = 8 + i; core.push({ reg: r, tainted: taint[r].size > 0, sources: [...taint[r]] }) }
  const dep = core.filter(x => x.tainted).length
  const ratio = outN ? dep / outN : 0
  let verdict = '未知（无 # out）'
  if (outN) {
    if (dep === 0) verdict = '未见力晶进入核心输出（疑似算术外壳）'
    else if (ratio < 0.5) verdict = '部分依赖·疑似装饰（仅 ' + dep + '/' + outN + ' 个核心输出依赖力晶：' + core.filter(x => x.tainted).map(x => 'reg' + x.reg).join(',') + '）'
    else verdict = '主路候选（' + dep + '/' + outN + ' 个核心输出依赖力晶）'
  }
  return { file: path.basename(file), outN, execLines, calls, unknown: [...unknownCalls], chain, cases, core, dep, ratio, verdict }
}

const args = process.argv.slice(2)
const libs = loadLibs()
let files = []
if (args.includes('--all')) {
  files = fs.readdirSync(PROGDIR).filter(f => f.endsWith('.wu')).map(f => path.join(PROGDIR, f))
} else files = args.map(a => path.resolve(a))
const results = []
for (const f of files) {
  try { results.push(analyze(f, libs)) } catch (e) { results.push({ file: path.basename(f), error: String(e && e.message || e) }) }
}
if (args.includes('--json')) { console.log(JSON.stringify(results, null, 2)) } else {
  for (const r of results) {
    if (r.error) { console.log('== ' + r.file + ' ERROR ' + r.error); continue }
    const ch = r.chain
    const chainOk = ['act', 'cond', 'boundary', 'transfer'].every(k => ch[k])
    console.log('== ' + r.file + ' | #out=' + r.outN + ' | 力晶调用=' + r.calls.length + (r.calls.length ? ' [' + [...new Set(r.calls.map(c => c.name))].join(',') + ']' : '') + ' | 链卡四栏=' + (chainOk ? '齐' : '缺') + ' | cases=' + (r.cases.exists ? (r.cases.external ? '外部:' + r.cases.source : '内源/无来源') + ' ' + r.cases.lines + '条' : '缺') )
    console.log('   判定: ' + r.verdict)
    console.log('   核心输出依赖: ' + r.core.map(x => 'reg' + x.reg + (x.tainted ? '←[' + x.sources.join('+') + ']' : '←自算')).join('  '))
    if (r.unknown.length) console.log('   未识别调用(非sys): ' + r.unknown.join(','))
  }
}
