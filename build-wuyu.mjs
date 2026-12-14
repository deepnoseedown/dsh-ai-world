// 打包：把吾语运行时（qiyuan.exe + 各种库sss）从开发目录复制进插件包。
//
// 定位：**构建产物，不是源码副本**。源永远只有 D:\bianyiqi 一份；
// <插件>/wuyu/ 由本脚本生成，从不手改，随时可整目录重删重建。
//
// 用法：node build-wuyu.mjs [--src D:\bianyiqi] [--dst <插件>/wuyu] [--dry]
//
// 不复制（都是运行时产物或开发期垃圾）：
//   shell_net.db（壳网=记忆）、医案记录*、场状态*、*.bak*、_实验\、*.broken*
//   吾语终端.exe（世界版不带终端，见蓝图 决定 5）
//   吾语编辑器.exe
//
// 【白名单，2026-12-08】各种库sss 下**只发 .wu**。
//   那里还躺着 52 个非库文件：矿脉记录 / 履历 / 认知链库（近 30 万字节的 .md）、
//   _fixexp.mjs、一堆「先看这个名字」.txt —— 全是作者私产与开发期垃圾。
//   以前是全量复制，与 index.js 里那句「原料库属于作者资产，随包分发等于把矿脉送出去」正好相反。
//   要发别的类型，显式改 KEEP_LIB 这条正则，别放宽成"除了黑名单都要"。
//
// ⚠ 本脚本**只覆盖同名文件，不删多余的**。收窄白名单后必须先把目标
//   <插件>/wuyu/各种库sss 整个删掉再跑，否则旧的私产文件会留着。

import { readdirSync, statSync, mkdirSync, copyFileSync, existsSync, writeFileSync, readFileSync } from 'node:fs'
import { join, dirname, relative } from 'node:path'

const argv = process.argv.slice(2)
const arg = (k, dflt) => {
  const i = argv.indexOf('--' + k)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt
}
const SRC = arg('src', 'D:\\bianyiqi')
const DST = arg('dst', join(dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), 'wuyu'))
const DRY = argv.includes('--dry')

const SKIP_FILE = /^(shell_net\.db|医案记录.*|场状态.*|.*\.bak.*|.*\.broken.*|吾语终端\.exe|吾语编辑器\.exe)$/i
const SKIP_DIR = /^(_实验|__pycache__)$/

function walk(dir, out = []) {
  let items = []
  try { items = readdirSync(dir) } catch (e) { return out }
  for (const name of items) {
    const full = join(dir, name)
    let st = null
    try { st = statSync(full) } catch (e) { continue }
    if (st.isDirectory()) {
      if (SKIP_DIR.test(name)) continue
      walk(full, out)
    } else {
      if (SKIP_FILE.test(name)) continue
      out.push({ full, rel: relative(SRC, full), size: st.size })
    }
  }
  return out
}

// 只取两棵子树：qiyuan.exe 本身 + 各种库sss
const files = []
const exe = join(SRC, 'qiyuan.exe')
if (existsSync(exe)) files.push({ full: exe, rel: 'qiyuan.exe', size: statSync(exe).size })
else { console.error('!! 找不到 ' + exe); process.exit(1) }
const KEEP_LIB = /\.wu$/i          // 白名单：库只有 .wu 这一种
const allLibs = walk(join(SRC, '各种库sss'))
const keptLibs = allLibs.filter((f) => KEEP_LIB.test(f.rel))
const droppedLibs = allLibs.length - keptLibs.length
files.push(...keptLibs)

let bytes = 0
for (const f of files) bytes += f.size

console.log('源  ' + SRC)
console.log('目标 ' + DST)
console.log('文件 ' + files.length + ' 个，' + (bytes / 1024 / 1024).toFixed(2) + ' MB' + (DRY ? '（dry-run，不写）' : ''))
const libs = files.filter((f) => f.rel.startsWith('各种库sss'))
console.log('  其中库 ' + libs.length + ' 个，' + (libs.reduce((s, f) => s + f.size, 0) / 1024 / 1024).toFixed(2) + ' MB')
console.log('  白名单挡掉 ' + droppedLibs + ' 个非 .wu 文件（私产文档 / 开发期垃圾）')

if (!DRY) {
  for (const f of files) {
    const dst = join(DST, f.rel)
    mkdirSync(dirname(dst), { recursive: true })
    copyFileSync(f.full, dst)
  }
  // 落一份清单，方便核对"包里到底是哪一版"
  const manifest = {
    builtAt: new Date().toISOString(),
    src: SRC,
    files: files.length,
    bytes,
    libs: libs.map((f) => f.rel).sort(),
  }
  writeFileSync(join(DST, '_manifest.json'), JSON.stringify(manifest, null, 2), 'utf8')
  console.log('已写入 ' + DST + '（含 _manifest.json）')
}
