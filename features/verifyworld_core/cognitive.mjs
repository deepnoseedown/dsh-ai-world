// 吾语认知层调用：世界 progs 里的认知程序 → reg8.. 出参；三路证据 → 合议输入。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { wuRun } from '../../wu-runtime.mjs'

export async function runWuyu(dir, name, inputs, outCount) {
  let text
  try { text = readFileSync(join(dir, 'progs', name + '.wu'), 'utf8').replace(/^\uFEFF/, '') } catch (e) {
    return { ok: false, error: '读不到 ' + name + '.wu: ' + String(e && e.message || e) }
  }
  const lines = text.split(/\r?\n/)
  let insertAt = 0
  for (let i = 0; i < lines.length; i += 1) if (/^\s*import\s+/.test(lines[i])) insertAt = i + 1
  if (!insertAt) for (let i = 0; i < lines.length; i += 1) if (/晶:时/.test(lines[i])) { insertAt = i + 1; break }
  const sets = inputs.map((v, i) => `系统:math(set, ${i}, ${Number(v)}) then`)
  const gets = Array.from({ length: outCount }, (_, k) => `系统:math(get, ${8 + k}) then`)
  const source = [lines.slice(0, insertAt).join('\n'), ...sets, ...lines.slice(insertAt), ...gets].join('\n')
  let r
  try { r = await wuRun({ source, mode: 'only', root: 'D:/bianyiqi', timeoutMs: 8000 }) } catch (e) {
    return { ok: false, error: String(e && e.message || e) }
  }
  if (!r || r.ok === false) return { ok: false, error: String((r && (r.error || (r.problems && r.problems[0]))) || 'qiyuan 执行失败') }
  const txt = String((r && (r.out || r.stdout)) || '')
  const resultLines = [...txt.matchAll(/\[RESULT\]\s*(-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)/g)].map((m) => Number(m[1]))
  const nums = (txt.match(/-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?/g) || []).map(Number)
  const tail = nums.slice(-outCount)
  const out = tail.length === outCount ? tail : resultLines.slice(-outCount)
  if (out.length !== outCount) return { ok: false, error: '出参不足 (' + out.length + '/' + outCount + ')' }
  return { ok: true, 程序: name, 入参: inputs.map(Number), 出参: out }
}

export function councilInputs(card, factors = {}) {
  const ev = (card && card.evidence) || {}
  const vv = ev.验证 || {}
  let s1 = 0, w1 = 0
  const cs = ev.用例
  const pr = card && card.prove
  if (pr && pr.ok === true) {
    if (Number(pr.反例数) > 0) { s1 = -100; w1 = 100 }
    else if (pr.有旁证 === true) { s1 = 90; w1 = 100 }
    else { s1 = 50; w1 = 50 }
  } else if (cs && cs.内源 === false && Number(cs.条数) > 0 && /人工算|另一实现/.test(String(cs.来源 || ''))) { s1 = 75; w1 = 70 }
  else if (cs && cs.内源 === false && Number(cs.条数) > 0) { s1 = 40; w1 = 40 }
  else if (cs) { s1 = 20; w1 = 20 }
  let s2 = 0, w2 = 0
  const n = Number(vv.次数) || 0
  const d = Number(vv.争议) || 0
  const bits = vv.位 || {}
  if (d > 0) { s2 = -90; w2 = 80 }
  else if (n > 0) {
    if (card && card.attestAudit && card.attestAudit.suspicious) { s2 = -60; w2 = 50 }
    else if (bits.跨人配对 === true || ev.跨人配对 === true || ev.等级 === '交叉已验' || ev.等级 === '已结算') { s2 = 80; w2 = 100 }
    else { s2 = 50; w2 = 60 }
  }
  let s3 = 0, w3 = 0
  const basis = ev.依据 || {}
  if (Number(basis.甲) > 0) { s3 = 70; w3 = 80 }
  const f = (lane) => Number(factors && factors[lane]) > 0 ? Number(factors[lane]) : 1
  w1 = Math.max(0, Math.min(100, Math.round(w1 * f('用例复跑'))))
  w2 = Math.max(0, Math.min(100, Math.round(w2 * f('验证账'))))
  w3 = Math.max(0, Math.min(100, Math.round(w3 * f('甲级实测链'))))
  return {
    inputs: [s1, s2, s3, w1, w2, w3],
    lanes: { 用例复跑: { s: s1, w: w1 }, 验证账: { s: s2, w: w2 }, 甲级实测链: { s: s3, w: w3 } },
    因子: { 用例复跑: f('用例复跑'), 验证账: f('验证账'), 甲级实测链: f('甲级实测链') },
  }
}
