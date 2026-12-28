// 用例的外部化读取器（features/caseload.mjs）—— 三处共用：prove / ablate / provenance。
//
// 为什么要有：原先把 `# 用例:` 写在 progs/<名>.wu 里，与被测程序同一个文件。
//   吾语有 `写文件` 力晶，程序跑起来能改自己的源文件——用例因此没有「外部性」，
//   「一致」是自证（2026-12-16 实测：109 个程序里 102 条用例未标来源，孤证率 94%）。
//
// 约定（外部化判据）：
//   <dir>/cases/<名>.cases   优先读。格式每行一条：入(逗号分隔) => 应得(逗号分隔)
//                            可选后缀 `@ 序列:格号:值;...` = 宿主注入 seq 初态（跨调用读回判据用）。
//                            行首 # 为注释。来源写在一个可选的 `<名>.src` 或首行 `# 来源:`。
//   progs/<名>.wu 里的 `# 用例:`  回退读，但标 内源=true —— 判据与被测程序同文件，不具外部性。
//
// 只读：本模块不写任何文件。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const 拆 = (s) => String(s).split(/[,\s]+/).filter((x) => x !== '').map(Number)

export function 读用例(dir, 名) {
  const 判 = { 源: '', 用例: [], 内源: true, 位置: '' }
  const cp = join(dir, 'cases', 名 + '.cases')
  try {
    const t = readFileSync(cp, 'utf8')
    let 来源 = ''
    let n = 0
    for (const l of t.split(/\r?\n/)) {
      const s = l.trim()
      if (!s) continue
      const mS = /^#\s*来源\s*[:：]\s*(.+)$/.exec(s)
      if (mS) { 来源 = mS[1].trim(); continue }
      if (s.startsWith('#')) continue
      // 可选宿主注入初态：`入 => 应得 @ 序列:格号:值;序列:格号:值`（如 @ 1:2:99）；测跨调用读回
      let 主体 = s, 初态文 = ''
      const at = s.indexOf('@')
      if (at >= 0) { 主体 = s.slice(0, at).trim(); 初态文 = s.slice(at + 1).trim() }
      const m = /^([-\d.,\s]*?)\s*=>\s*([-\d.,\s]+)$/.exec(主体)
      if (!m) continue
      const 初态 = []
      for (const 段 of 初态文.split(/[;；]/)) {
        const mm = /^(\d+)\s*[:：]\s*(\d+)\s*[:：]\s*(-?\d+(?:\.\d+)?)$/.exec(段.trim())
        if (mm) 初态.push({ seq: Number(mm[1]), idx: Number(mm[2]), val: Number(mm[3]) })
      }
      n += 1
      判.用例.push({ 入: 拆(m[1]), 应得: 拆(m[2]), 名: '外部用例#' + n, ...(初态.length ? { 初态 } : {}) })
    }
    if (判.用例.length) {
      判.源 = 来源
      判.内源 = false
      判.位置 = 'cases/' + 名 + '.cases'
      return 判
    }
  } catch (error) { /* 没有外部用例文件，回退 */ }
  const pp = join(dir, 'progs', 名 + '.wu')
  try {
    let t = readFileSync(pp, 'utf8')
    if (t.charCodeAt(0) === 0xFEFF) t = t.slice(1)
    const mSrc = /^#\s*来源\s*[:：]\s*(.+)$/mi.exec(t)
    if (mSrc) 判.源 = String(mSrc[1]).trim()
    let n = 0
    for (const l of t.split(/\r?\n/)) {
      const m = /^#\s*用例\s*[:：]\s*([-\d.,\s]*?)\s*=>\s*([-\d.,\s]+)\s*$/.exec(l.trim())
      if (!m) continue
      n += 1
      判.用例.push({ 入: 拆(m[1]), 应得: 拆(m[2]), 名: '自带用例#' + n })
    }
    判.位置 = 'progs/' + 名 + '.wu'
  } catch (error) { /* 程序也读不到，交给调用方报错 */ }
  return 判
}

export function 有旁证吗(判) {
  if (!判 || 判.内源) return false
  if (!判.源) return false
  if (/^机器生成/.test(判.源)) return false
  return true
}
