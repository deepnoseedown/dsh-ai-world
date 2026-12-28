// 世界OS·os_tick —— 单入口（外骨骼）：开跑前校验状态卡=实况；成功才写账/刷状态卡；同请求键幂等
import { readFileSync, appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { WU_DEFAULT_ROOT } from '../wu-runtime.mjs'

const numTag = (tags, pre) => { const t = (tags || []).find(x => String(x).startsWith(pre)); return t === undefined ? undefined : String(t).slice(pre.length) }
const 证型码表 = new Map([['平人', 0], ['阳亢阴亏', 1], ['阳郁阴盛', 2], ['脾虚气陷', 3], ['肝风内动', 4], ['心衰神疲', 5], ['肾亏志衰', 6], ['认知混乱', 7], ['系统崩溃', 8]])
function 读最新医案(opt = {}) {
  try {
    const 文件 = String(opt.医案文件 || join(WU_DEFAULT_ROOT, '医案记录sssss.txt'))
    const 行 = readFileSync(文件, 'utf8').split(/\r?\n/).filter(Boolean)
    for (let i = 行.length - 1; i >= 0; i--) {
      const p = 行[i].split('|')
      if (p.length < 6) continue
      let 压 = 0, 证型 = ''
      if (/^fails=/.test(p[1] || '') && p.length >= 8) {
        压 = Number(p[2]) || 0
        证型 = String(p[7] || '').trim().split(/\s+/)[0] || ''
      } else {
        证型 = String(p[1] || '').trim()
        压 = Number(p[2]) || 0
      }
      压 = Math.max(0, Math.min(1, Number.isFinite(压) ? 压 : 0))
      return { 压, 证型, 证型码: 证型码表.get(证型) || 0 }
    }
  } catch {}
  return { 压: 0, 证型: '', 证型码: 0 }
}

export async function osTick(tools, dir, opt = {}) {
  const t0 = Date.now()
  const key = opt.请求键 || ('手动-' + new Date().toISOString())
  const wire = (op, args = {}) => tools.wire({ op, args: { dir, ...args } })
  const tag = (a) => tools.wire_tag({ dir, ...a })
  const led = join(dir, '_tmp', '调度账.jsonl')
  let lines = []
  try { lines = readFileSync(led, 'utf8').trim().split(/\r?\n/).filter(Boolean).map(JSON.parse) } catch {}
  if (lines.some(r => r.请求键 === key)) return { ok: true, 跳过: true, 请求键: key, 说明: '同键已有账，幂等返回' }
  const sc = await wire('source', { 实体: '内核·时钟', 行数: 1, 全标签: true })
  const sb = await wire('source', { 实体: '内核·预算', 行数: 1, 全标签: true })
  const scd = await wire('source', { 实体: '内核·状态卡', 行数: 1, 全标签: true })
  let tick = Number(numTag(sc.tags, '自用:')) || 0
  let budget = Number(numTag(sb.tags, '自用:')) || 0
  const 龄数 = (r) => { const t = (r.tags || []).find(x => String(x).startsWith('龄:')); return t ? (Number(String(t).slice(2)) || 0) : 0 }
  const f = await wire('find', { tag: '程序:优先场', limit: 20, 全标签: true })
  let mp = 0; for (const r of (f.结果 || [])) { let p = 0; for (const t of (r.tags || [])) if (String(t).startsWith('优先:')) p = Number(String(t).slice(3)) || 0; mp = Math.max(mp, p + 龄数(r)) }
  const q = await tools.wire({ op: 'query', args: { dir, 简: true } })
  const worldVer = q.世界?.版本
  const e0 = Number(q.世界?.实体) || 0
  const last = lines[lines.length - 1] || {}
  const card = { tick: Number(numTag(scd.tags, 'tick:')) || 0, 预算: Number(numTag(scd.tags, '预算:')) || 0, 最高优先: Number(numTag(scd.tags, '最高优先:')) || 0, 轮: Number(numTag(scd.tags, '轮:')) || 0, 本轮: numTag(scd.tags, '本轮:') ?? '', 版本: Number(numTag(scd.tags, '版本:')) || 0 }
  const actual = { tick, 预算: budget, 最高优先: mp, 轮: last.轮 ?? 0, 本轮: last.结果 ?? '', 版本: last.版本 ?? 0 } // 版本比账上的（不是当前版：写状态卡本身也会涨版）
  const mism = Object.keys(actual).filter(k => String(card[k]) !== String(actual[k]))
  if (mism.length) return { ok: false, refused: '状态卡≠实况', 不一致: mism, 卡: card, 实况: actual }
  const preVer = worldVer
  const 医案 = 读最新医案(opt)
  try {
    { const pf = await tools.wu_world({ dir, act: 'run', 程序: '优先场', 含标签: ['程序:优先场'], 步数: 1, 写回: { 标签: '优先' }, 确认: true }); if (!pf.ok) throw new Error('优先场 run 失败')
      const f2 = await wire('find', { tag: '程序:优先场', limit: 20, 全标签: true }); let m2 = 0
      for (const r of (f2.结果 || [])) { const ts = r.tags || []; const z = ts.find(t => String(t).startsWith('自用:')) || ''; const st = Number(String(z).slice(3)) || 0
        const old = 龄数(r); const na = (st === 1) ? old + 1 : 0
        if (na !== old) await tools.wire_tag({ dir, id: String(r.id), 删: old > 0 ? ['龄:' + old] : [], 加: ['龄:' + na] })
        const p = ts.find(t => String(t).startsWith('优先:')) || ''; const sc = (Number(String(p).slice(3)) || 0) + na; if (sc > m2) m2 = sc }
      mp = m2 }
    let refill = null
    if (budget === 0) { await tag({ id: '内核·预算', 删: ['自用:0'], 加: ['自用:4'] }); budget = 4; refill = { 谁: opt.充值人 || 'lead', 量: 4, 时: new Date().toISOString() }; await tag({ id: '内核·预算', 加: ['充值:' + (opt.充值人 || 'lead') + '·' + new Date().toISOString()] }) }
    const r1 = await tools.wu_world({ dir, act: 'run', 程序: '时钟', 含标签: ['内核·时钟'], 步数: 1, 写回: { 自用: true }, 确认: true }); if (!r1.ok) throw new Error('时钟 run 失败')
    tick++
    const r2 = await tools.wu_world({ dir, act: 'run', 程序: '预算', 含标签: ['内核·预算'], 步数: 1, 写回: { 自用: true }, 确认: true }); if (!r2.ok) throw new Error('预算 run 失败')
    budget--
    const d = await tools.wu_world({ dir, act: 'call', prog: '调度', 输入: [mp, budget, tick % 2, Number(last.耗时ms) || 0, 医案.压, 医案.证型码] })
    const act = (d.出 || [])[0] ?? 0; let result = '停'
    if (act === 1) { const lf = await tools.wu_world({ dir, act: 'run', 程序: '生命', 含标签: ['程序:生命'], limit: 30, 步数: 1, 写回: { 自用: true }, 生: true, 生位: true, 生上限: 5, 确认: true }); if (!lf.ok) throw new Error('生命 run 失败'); result = '生命 +' + (lf.步?.[0]?.生了?.length || 0) }
    else if (act === 2) { const df = await tools.wu_world({ dir, act: 'run', 程序: '偏离场', 含标签: ['程序:偏离场'], 步数: 1, 写回: { 自用: true }, 确认: true }); if (!df.ok) throw new Error('偏离场 run 失败'); result = '偏离场' }
    let 龄触发 = 0
    if (mp >= 360) {
      龄触发 = mp
      const fr = await wire('find', { tag: '程序:优先场', limit: 20, 全标签: true })
      for (const r of (fr.结果 || [])) { const at = (r.tags || []).map(String).find(t => t.startsWith('龄:')); if (at) await tools.wire_tag({ dir, id: String(r.id), 删: [at] }) }
      let m0 = 0; for (const r of (fr.结果 || [])) for (const t of (r.tags || [])) if (String(t).startsWith('优先:')) m0 = Math.max(m0, Number(String(t).slice(3)) || 0)
      mp = m0
    }
    const q2 = await tools.wire({ op: 'query', args: { dir, 简: true } }); const ver = q2.世界?.版本
    const 产出 = (Number(q2.世界?.实体) || 0) - e0
    let 外证 = null
    try {
      const kf = await wire('find', { tag: '判据:可检*', limit: 200, 全标签: true })
      const rows = kf.结果 || []
      const maskOf = (e) => { const t = (e.tags || []).map(String).find(x => /^验\s*[:：]/.test(x)); const m = t && /^验\s*[:：]\s*(\d+)\s*\/\s*(\d+)\s*\/\s*(\d+)\s*\/\s*(\d+)/.exec(t); return m ? { mask: Number(m[2]), d: Number(m[4]) } : null }
      let 独立 = 0, 争议 = 0, 查无 = 0, 下一候选 = ''
      for (const e of rows) { const p = maskOf(e); const 无 = (e.tags || []).map(String).some(x => x.startsWith('外证:查无')); if (p && (p.mask & 8)) 独立 += 1; if (p && p.d > 0) 争议 += 1; if (无) 查无 += 1; if ((!p || !(p.mask & 8)) && !无 && !下一候选) 下一候选 = String(e.id) }
      外证 = { 可检: rows.length, 独立来源: 独立, 争议, 查无, 下一候选 }
    } catch (e) { 外证 = null }
    const round = (last.轮 || 0) + 1
    const dt = Date.now() - t0
    const 耗扣 = Math.floor(dt / 5000)
    if (耗扣 > 0 && budget > 0) { const nb = Math.max(0, budget - 耗扣); await tag({ id: '内核·预算', 删: ['自用:' + budget], 加: ['自用:' + nb] }); budget = nb }
    appendFileSync(led, JSON.stringify({ ts: new Date().toISOString(), 轮: round, tick, 预算: budget, 最高优先: mp, 调度: act, 结果: result, 版本: ver, 请求键: key, 耗时ms: dt, 医案压: 医案.压, 证型: 医案.证型, 证型码: 医案.证型码, ...(refill ? { 充值: refill } : {}), ...(龄触发 ? { 龄触发 } : {}), 产出, 耗扣, ...(外证 ? { 外证 } : {}) }) + '\n', 'utf8')
    await tag({ id: '内核·调度账', 删: ['轮:' + last.轮], 加: ['轮:' + round] })
    let next = '', delivered = ''
    try { const sl = await tools.schedule_list({ limit: 5 }); const it = (sl.items || []).find(x => x.title && x.title.includes('世界OS')) || (sl.items || [])[0]; if (it) { next = it.scheduledAt || ''; delivered = it.lastDelivery?.deliveredAt || it.lastDelivery?.scheduledAt || '' } } catch {}
    const old = (scd.tags || []).filter(t => /^(tick:|预算:|最高优先:|轮:|本轮:|版本:|截至tick:|快照时:|上次投递:|下次:|医案压:|证型:|外证可检:|外证独立来源:|外证争议:|外证查无:|外证下一候选:)/.test(String(t)))
    await tag({ id: '内核·状态卡', 删: old, 加: ['tick:' + tick, '预算:' + budget, '最高优先:' + mp, '轮:' + round, '本轮:' + result, '版本:' + ver, '截至tick:' + tick, '快照时:' + new Date().toISOString(), '上次投递:' + delivered, '下次:' + next, '医案压:' + 医案.压, '证型:' + 医案.证型, ...(外证 ? ['外证可检:' + 外证.可检, '外证独立来源:' + 外证.独立来源, '外证争议:' + 外证.争议, '外证查无:' + 外证.查无, '外证下一候选:' + 外证.下一候选] : [])] })
    const st = await wire('source', { 实体: '内核·定时器', 行数: 1, 全标签: true })
    const oldT = (st.tags || []).filter(t => /^(下次:|上次投递:)/.test(String(t)))
    await tag({ id: '内核·定时器', 删: oldT, 加: ['上次投递:' + delivered, '下次:' + next] })
    return { ok: true, 轮: round, tick, 预算: budget, 最高优先: mp, 调度: act, 结果: result, 版本: ver, 请求键: key, 耗时ms: dt, 产出, 耗扣, 下次: next, 医案压: 医案.压, 证型: 医案.证型, ...(外证 ? { 外证 } : {}) }
  } catch (e) {
    try { await tools.wire_revert({ dir, to: preVer }) } catch {}
    return { ok: false, error: String(e && e.message || e), 已尝试回滚至: preVer }
  }
}
