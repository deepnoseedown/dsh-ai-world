// 与主插件 wire_standing 同口径读取验证证据（只读 ~/.dsh/wire-attest.json，不写）。
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

function dirTagOf(dir) {
  let h = 5381
  const s = String(dir).toLowerCase()
  for (let i = 0; i < s.length; i += 1) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0
  return h.toString(16).padStart(8, '0').slice(0, 8)
}

const ATTEST_METHODS = { 复算: 1, 反例: 2, 对账: 4, 独立来源: 8 }

export function standingFor(dir, id, tags, rawVerdict) {
  const vv = (rawVerdict && rawVerdict.验证) || {}
  const n = Number(vv.次数) || 0
  const mask = Number(vv.mask) || 0
  const d = Number(vv.争议) || 0
  const settled = (tags || []).map(String).includes('晶:已结算')
  const level = (settled && d === 0) ? '已结算' : (!n ? '未验' : (d > 0 ? '有争议' : ((mask & 16) ? '交叉已验' : '单方已验')))
  let book = {}
  try { book = JSON.parse(readFileSync(join(homedir(), '.dsh', 'wire-attest.json'), 'utf8')) || {} } catch {}
  const rec = ((book[dirTagOf(dir)] || {})[id]) || { 方法: {} }
  const rows = Array.isArray(rec.记录) ? rec.记录 : []
  let strong = false, weak = false
  for (let i = 0; i < rows.length; i += 1) {
    for (let j = i + 1; j < rows.length; j += 1) {
      const x = rows[i] || {}, y = rows[j] || {}
      const bx = ATTEST_METHODS[String(x.方法 || '')] || 0
      const by = ATTEST_METHODS[String(y.方法 || '')] || 0
      if (!bx || !by || bx === by) continue
      if (!x.by || !y.by || String(x.by) === String(y.by)) continue
      const sx = String(x.会话 || ''), sy = String(y.会话 || '')
      if (sx && sy && sx !== sy) strong = true
      else weak = true
    }
  }
  if (!strong && !weak) {
    const 方法 = (rec && rec.方法) || {}
    const entries = Object.entries(方法)
    for (const [b1, u1] of entries) for (const [b2, u2] of entries) {
      if (b1 === b2) continue
      if ((u1 || []).some((x) => (u2 || []).some((y) => x !== y))) weak = true
    }
  }
  const used = Object.entries(rec.方法 || {}).map(([b, users]) => {
    const name = Object.entries(ATTEST_METHODS).find(([, v]) => String(v) === String(b))
    return (name ? name[0] : '位' + b) + '(' + (users || []).join(',') + ')'
  })
  const detail = rows.slice(-3).map((x) => {
    const r = { ...(x || {}) }
    if (!r.锚) delete r.锚
    return r
  })
  let next
  if (level === '未验') next = '没人验过：选一种最有把握的方法 wire_attest 一次'
  else if (level === '有争议') next = '有未处理争议（d=' + d + '）：先读推翻依据，再决定维持或 wire_attest 推翻'
  else if (level === '已结算') next = '已结算：直接引用；改内容或删除必须先有 overturn 链'
  else if (level === '交叉已验') next = '交叉已验：可直接引用，不必重测；除非手上有反例'
  else next = '单方已验：补一种别人没用过的方法比把旧方法再跑一遍有用。已用过：' + (used.join('/') || '无明细')
  return {
    id, 等级: level, 次数: n, 跨人配对: !!(mask & 16), 争议数: d,
    身份: strong ? '强' : '弱', 用过的方法: used, 验证明细: detail, 下次该干什么: next,
  }
}
