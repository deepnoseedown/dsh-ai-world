// build-syntax-table.mjs —— 语法表重烤：**只并，不删**。
//
// 【两块来源】
//   · 库力晶 ← 扫 D:\bianyiqi\各种库sss\**\*.wu 的定义行（整行形如 `名字:`）
//   · 原语     ← 扫 main.c 里 syscall_exec 的 strcmp(verb, "x") 串
//     （2026-12-12 实测 137 命中、去重 135 个 verb 名。原语没走注册表，只有这一串 strcmp，所以只能这样抽）
//   · 中文别名 ← 仍沿用旧表（505 条），没有可靠抽法，不动
//
// 【为什么并库力晶】2026-12-12：世界库.wu 当天新加的 装常数/比较归零一/选/取位… 全不在表里
//   → wu_lint 把活着的力晶报成「不认识」。
//
// 【只并、不删】旧表里的名字可能是历史上装过、现在文件没了但程序还在引用的。
//   删名字会制造**新的**误报，而误报的代价比漏报高（上一任已记过：不区分库/程序时 79/81 误报）。
//
// 用法：node build-syntax-table.mjs [--src D:\bianyiqi\各种库sss] [--mainc D:\bianyiqi\main.c] [--table <插件>/wuyu/syntax-table.json] [--dry]
//
// 判据：回执里 新增>0 且 装常数 等新名字在里面；写完用 _tmp/lint-verify/verify.mjs 双向复验。

import { readdirSync, statSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join, dirname, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const argv = process.argv.slice(2)
const arg = (k, dflt) => {
  const i = argv.indexOf('--' + k)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt
}
const SRC = arg('src', 'D:\\bianyiqi\\各种库sss')
const EXTRA_SRC = arg('extra', 'D:\\bianyiqi\\认知库')
const MAIN_C = arg('mainc', 'D:\\bianyiqi\\main.c')
const TABLE = arg('table', join(dirname(fileURLToPath(import.meta.url)), 'wuyu', 'syntax-table.json'))
const DRY = argv.includes('--dry')

function walk(dir, out = []) {
  let items = []
  try { items = readdirSync(dir) } catch (e) { return out }
  for (const name of items) {
    const full = join(dir, name)
    let st = null
    try { st = statSync(full) } catch (e) { continue }
    if (st.isDirectory()) walk(full, out)
    else if (/\.wu$/i.test(name)) out.push(full)
  }
  return out
}

// 与 wu-lint.mjs 的 isLibraryFile 同一判据：整行形如 `名字:` / `名字：`
const DEF = /^([^\s#/][^:：]*)[:：]\s*$/
// 挡掉「说明：」「用法：」这类文档行：名字里带空白的、过长的、带句读的都不算力晶
const looksLikeName = (n) => n.length > 0 && n.length <= 20 && !/[\s，。；？！、]/.test(n)

const files = Array.from(new Set([...walk(SRC), ...(EXTRA_SRC && existsSync(EXTRA_SRC) ? walk(EXTRA_SRC) : [])])).filter((f) => !f.includes('认知程序'))
const found = new Set()
// 2026-12-12 第4任（gap2 的 R1）：**力晶归属哪个库**。漏 import 会让该力晶静默跳过
//   （峰锐度场 就因此把 最小 跑成 0，ok 仍真）。lint 要靠这张表判「本程序 import 到了没有」。
const 归属 = {}
for (const f of files) {
  let text = ''
  try { text = readFileSync(f, 'utf8') } catch (e) { continue }
  const libName = f.replace(/^.*[\\/]/, '').replace(/\.wu$/i, '')
  for (const rawLine of text.split(/\r?\n/)) {
    const m = rawLine.trim().match(DEF)
    if (!m) continue
    const n = m[1].trim()
    if (looksLikeName(n)) {
      found.add(n)
      if (!归属[n]) 归属[n] = libName   // 重名时先到先得；lint 会另报重名
    }
  }
}

// 原语：main.c 的 syscall_exec 里逐条 strcmp(verb, "x")。没有注册表可变，只能抽串。
const verbs = new Set()
if (existsSync(MAIN_C)) {
  const c = readFileSync(MAIN_C, 'utf8')
  for (const m of c.matchAll(/strcmp\(verb,\s*"([^"]+)"\)/g)) verbs.add(m[1].trim())
}

if (!existsSync(TABLE)) {
  console.error('!! 找不到语法表 ' + TABLE)
  process.exit(1)
}
const old = JSON.parse(readFileSync(TABLE, 'utf8'))
const oldLibs = Array.isArray(old.库力晶) ? old.库力晶.map(String) : []
const merged = Array.from(new Set([...oldLibs, ...found]))
const added = merged.filter((n) => !oldLibs.includes(n))
const gone = oldLibs.filter((n) => !found.has(n))   // 只报告，不删

const oldVerbs = Array.isArray(old.原语) ? old.原语.map(String) : []
const mergedVerbs = Array.from(new Set([...oldVerbs, ...verbs]))
const addedVerbs = mergedVerbs.filter((n) => !oldVerbs.includes(n))
const goneVerbs = oldVerbs.filter((n) => !verbs.has(n))  // main.c 里没了，也只报告不删

console.log('源        ' + SRC + '（' + files.length + ' 个 .wu）')
console.log('表        ' + TABLE)
console.log('扫到名字  ' + found.size)
console.log('旧库力晶  ' + oldLibs.length)
console.log('新库力晶  ' + merged.length + '（新增 ' + added.length + '）')
console.log('旧表有/盘上没有（按规矩保留） ' + gone.length)
console.log('新增样例  ' + added.slice(0, 12).join('、') + (added.length > 12 ? ' …' : ''))
console.log('---')
console.log('main.c    ' + MAIN_C + '（strcmp(verb,…) 抽到 ' + verbs.size + '）')
console.log('旧原语    ' + oldVerbs.length)
console.log('新原语    ' + mergedVerbs.length + '（新增 ' + addedVerbs.length + '）')
console.log('旧表有/main.c 没有（保留） ' + goneVerbs.length)
console.log('新增原语  ' + addedVerbs.slice(0, 15).join('、') + (addedVerbs.length > 15 ? ' …' : ''))

if (DRY) {
  console.log('（dry-run，不写）')
  process.exit(0)
}

const now = new Date().toISOString()
const next = {
  ...old,
  原语: mergedVerbs,
  库力晶: merged,
  库力晶归属: { ...(old.库力晶归属 || {}), ...归属 },
  // 语法版本 / 生成时间 属于 main.c 那一轮，**不许我改**：改了就等于谎报"重烤过 main.c"
  库力晶来源: {
    扫: SRC,
    额外: EXTRA_SRC,
    文件: files.length,
    扫到: found.size,
    旧: oldLibs.length,
    新: merged.length,
    时间: now,
    说明: '只并入 .wu 定义行扫到的力晶；原语/别名/语法版本 仍来自 2026-12-08 那次 main.c 烤表，未重扫',
  },
  原语来源: {
    扫: MAIN_C,
    抽到: verbs.size,
    旧: oldVerbs.length,
    新: mergedVerbs.length,
    时间: now,
    说明: '从 syscall_exec 的 strcmp(verb,"x") 抽；中文别名 505 条仍是旧表（没有可靠抽法）',
  },
}
writeFileSync(TABLE, JSON.stringify(next), 'utf8')
console.log('已写入 ' + TABLE)
