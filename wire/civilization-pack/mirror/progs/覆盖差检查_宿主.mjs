// 覆盖差检查_宿主.mjs —— 基元学 M1 覆盖差 S1–S3 的宿主侧可复算实现
// 用法: node 覆盖差检查_宿主.mjs <原文.md> <摘要.md> [更多摘要.md]
// 口径: W=原文 `## ` 标题节；R∩W=摘要正文中按规范化标题匹配到的原文节；D=W−R。
// 边界: 只做标题级匹配；不做语义同义/首句指纹；R\W 不在此工具内（缺[未]）。
import { readFileSync } from 'node:fs'

const [src, ...targets] = process.argv.slice(2)
if (!src || targets.length === 0) {
  console.error('用法: node 覆盖差检查_宿主.mjs <原文.md> <摘要.md> [更多摘要.md]')
  process.exit(2)
}

const norm = (s) => s
  .replace(/[\s·:：\-—–_/／|｜()（）\[\]【】,，.。!?！？、"'“”‘’]/g, '')
  .toLowerCase()

const srcText = readFileSync(src, 'utf8')
const srcLines = srcText.split(/\r?\n/)
const W = []
for (let i = 0; i < srcLines.length; i++) {
  const m = srcLines[i].match(/^##\s+(.*)$/)
  if (m && m[1].trim()) W.push({ line: i + 1, title: m[1].trim() })
}

const tgtText = targets.map((f) => readFileSync(f, 'utf8')).join('\n')
const tgtNorm = norm(tgtText)
const matched = []
const unmatched = []
for (const h of W) {
  const n = norm(h.title)
  if (n && tgtNorm.includes(n)) matched.push(h)
  else unmatched.push(h)
}

const out = {
  原文: src,
  摘要: targets,
  W: W.length,
  'R∩W': matched.length,
  D: unmatched.length,
  未收录: unmatched,
  已匹配: matched,
  边界: '标题级匹配；未做语义同义/首句指纹；R\\W 未算（缺[未]）',
}
console.log(JSON.stringify(out, null, 2))
