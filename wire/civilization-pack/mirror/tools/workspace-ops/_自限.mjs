// 自限闸：把「失败三次自指局限」做成可机判，不靠记性。
// 账本 `_自限账.jsonl`：{t, 任, kind, ok, note}
// 取当前任：`--任 第12任` 或读 `_当前任.json` 的 {"任":"…"}。
// 【2026-12-12 解熔断·A 案】R1 只数「当前任」的连败——熔断只落在闯祸的那一任，
//   新任一进来不该替上一任顶着红；上一任的记录仍可见（全史连败），但它不再拦人。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const 账 = path.join(SCRIPT_DIR, '_自限账.jsonl')
const 任文件 = path.join(SCRIPT_DIR, '_当前任.json')

const 取任 = () => {
  const i = process.argv.indexOf('--任')
  if (i > 0 && process.argv[i + 1]) return String(process.argv[i + 1]).trim()
  try { return String(JSON.parse(fs.readFileSync(任文件, 'utf8')).任 || '').trim() } catch (e) { return '' }
}

const 行 = fs.existsSync(账) ? fs.readFileSync(账, 'utf8').split(/\r?\n/).filter(Boolean) : []
const 记 = []
for (const s of 行) { try { 记.push(JSON.parse(s)) } catch (e) { /* 坏行跳过 */ } }

// 【2026-12-15 修正】账本不存在 = 没有任何失败被记录过，不等于「没失败过」。
// 原先这里什么都不说，报表恒为 熔断:false / 连败:0 —— 那是假绿，不是安全。
// 现在把它喊出来：无账本时 未记账:true，并明说「这个闸只看得到已入账的失败」。
const 无账本 = !fs.existsSync(账)
const 无任 = !fs.existsSync(任文件)

const 任 = 取任()
const 我的 = 任 ? 记.filter((r) => String(r.任 || '') === 任) : 记

const 连数 = (arr) => { let n = 0; for (const r of [...arr].reverse()) { if (r.ok === false) n++; else break } return n }
const 连败 = 连数(我的)
const 全史连败 = 连数(记)

// R2 改过但备份比文件旧（改前没备份）
const 未备份 = []
for (const f of process.argv.slice(2).filter((a) => !a.startsWith('--') && a !== 任)) {
  try {
    const 目录 = path.dirname(f)
    const 基名 = path.basename(f)
    if (!fs.existsSync(目录)) continue
    const 备份 = fs.readdirSync(目录).filter((n) => n.startsWith(基名 + '.bak'))
    if (!备份.length) continue
    const 最新备份 = Math.max(...备份.map((n) => fs.statSync(path.join(目录, n)).mtimeMs))
    if (fs.statSync(f).mtimeMs > 最新备份 + 1000) 未备份.push(f)
  } catch (e) { /* 文件不存在不算违规 */ }
}

const 熔断 = 连败 >= 3 || 未备份.length > 0
console.log(JSON.stringify({
  任: 任 || '(未标任，按全史算)',
  熔断,
  本任连败: 连败,
  全史连败,
  我的记录: 我的.length,
  未备份,
  未记账: 无账本 || undefined,
  账本状态: 无账本 ? '账本 _自限账.jsonl 不存在 —— 这个闸从没记过任何失败，熔断恒 false 是假绿，不是安全' : ('已入账 ' + 记.length + ' 条' + (无任 ? '；但 _当前任.json 不存在，按全史算' : '')),
  规则: 'R1 当前任连续三次失败即熔断；全史连败只作背景，不拦新任。R2 文件比最新备份新 → 先补备份再写',
  建议: 熔断 ? '停手：把缺口写成 缺[未] 或待办，不要重试'
    : (无账本 ? '闸不可信：先补记账口（谁在写 _自限账.jsonl），否则它永远报可继续' : '可继续（每轮 ≤3 步）'),
}))
