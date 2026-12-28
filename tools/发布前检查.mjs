#!/usr/bin/env node
// 发布前检查 —— npm publish / git push 之前跑一次，四条全过才放行。
//
// 为什么要有这个：2026-12-16 我用 PowerShell 的 Set-Content -Encoding UTF8 改版本号，
//   PS 5.1 会写 BOM，package.json 开头多出一个 U+FEFF，DSH 解析 JSON 直接失败，
//   插件状态变成 availability: missing，用户那边一发布就挂。而发布流程里没有任何检查。
//
// 判据（任何一条不过就 exit 1，并点名是哪个文件）：
//   ① package.json 无 BOM
//   ② files 白名单里所有可发布文件无 BOM
//   ③ features/ 在 files 白名单里（漏了它插件装上就没子功能）
//   ④ features/*.mjs 里所有工具 name 是纯 ASCII（非 ASCII 会让网关 400，整轮对话打不开）
//
// 用法：node tools/发布前检查.mjs
// 挂进 package.json：  "prepublishOnly": "node tools/发布前检查.mjs"

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { join, dirname, extname } from 'node:path'
import { fileURLToPath } from 'node:url'

const 根 = join(dirname(fileURLToPath(import.meta.url)), '..')
const 失败 = []
const 过 = []

const 有BOM = (路径) => {
  const b = readFileSync(路径)
  return b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf
}

// ① package.json 无 BOM
const pkgPath = join(根, 'package.json')
if (有BOM(pkgPath)) 失败.push('① package.json 带 BOM（开头 U+FEFF），DSH 会判 missing')
else 过.push('① package.json 无 BOM')

// ② files 白名单里的文件逐个查 BOM
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8').replace(/^\uFEFF/, ''))
const 白名单 = Array.isArray(pkg.files) ? pkg.files : []
const 文本扩展 = new Set(['.js', '.mjs', '.cjs', '.json', '.md', '.yml', '.yaml', '.svg', '.css', '.html'])
const 走 = []
const 收集 = (相对) => {
  const 绝对 = join(根, 相对)
  if (!existsSync(绝对)) return
  const st = statSync(绝对)
  if (st.isDirectory()) {
    for (const f of readdirSync(绝对)) 收集(join(相对, f))
  } else if (文本扩展.has(extname(绝对).toLowerCase())) {
    走.push(相对)
  }
}
for (const w of 白名单) {
  if (w.includes('*')) continue // glob 交给 npm，这里只查目录与具体文件
  收集(w.replace(/\/$/, ''))
}
const 带BOM = 走.filter((f) => 有BOM(join(根, f)))
if (带BOM.length) {
  失败.push('② ' + 带BOM.length + ' 个可发布文件带 BOM：' + 带BOM.slice(0, 5).join(' / ') + (带BOM.length > 5 ? ' …' : ''))
} else {
  过.push('② 可发布文件 ' + 走.length + ' 个，0 个带 BOM')
}

// ③ features/ 在 files 里
const 有features = 白名单.some((w) => w.replace(/\/$/, '') === 'features' || w.startsWith('features/'))
if (!有features) 失败.push('③ files 白名单里没有 features/，装上后没有子功能')
else 过.push('③ features/ 在白名单里')

// ④ features/*.mjs 的工具名纯 ASCII
const feat目录 = join(根, 'features')
const 坏名 = []
let 模块数 = 0
// 这些是 features/insight.mjs 返回卡片里的显示名，不是注册的工具名。
// 检查器按所有 name: 字面量扫描会误伤它们（显示名允许中文和 ·）。
const 非工具显示名 = new Set(['数卡·', '世界OS·现态', '世界OS·初阶'])
if (existsSync(feat目录)) {
  for (const f of readdirSync(feat目录)) {
    if (!f.endsWith('.mjs')) continue
    模块数++
    const src = readFileSync(join(feat目录, f), 'utf8')
    for (const m of src.matchAll(/\bname:\s*['"]([^'"]+)['"]/g)) {
      const n = m[1]
      if (!/^[a-zA-Z0-9_-]+$/.test(n) && n.length > 1 && n.length < 48 && !非工具显示名.has(n)) 坏名.push(f + ' → ' + n)
    }
  }
}
if (坏名.length) 失败.push('④ 工具名含非 ASCII（网关会 400）：' + 坏名.slice(0, 5).join(' / '))
else 过.push('④ ' + 模块数 + ' 个模块，工具名全 ASCII')

for (const p of 过) console.log('  ✓ ' + p)
if (失败.length) {
  console.error('\n发布前检查失败：')
  for (const f of 失败) console.error('  ✗ ' + f)
  process.exit(1)
}
console.log('\n四条全过，可以发布。')
