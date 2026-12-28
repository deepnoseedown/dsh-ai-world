// 本地 episode 账本：记录、结果反馈、三路权重校准。只写 ~/.dsh，不写世界。
import { readFileSync, appendFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export function episodeLedgerPath() {
  return process.env.DSH_VERIFY_LEDGER || join(homedir(), '.dsh', 'wire-verify-episodes.jsonl')
}

export function recordEpisode(dir, args, result) {
  if (!result || typeof result !== 'object') return
  const r = result
  const t = r.target && typeof r.target === 'object' ? r.target : { id: typeof r.target === 'string' ? r.target : null }
  const co = r.council && r.council.输出 ? r.council.输出 : {}
  const entry = {
    type: 'episode', at: new Date().toISOString(), tool: 'sf_verify_world', dir,
    input: { claim: args && args.claim ? String(args.claim) : null, entity: args && (args['实体'] || args.id) ? String(args['实体'] || args.id) : null },
    ok: r.ok !== false,
    status: r.status || (r.ok === false ? 'error' : null),
    errorCode: r.errorCode || null,
    target: t.id || null,
    verdict: r.verdict || null,
    sfVerdict: r.sfVerdict || null,
    disputed: r.disputed ?? null,
    partial: r.partial ?? null,
    gaps: Array.isArray(r.gaps) ? r.gaps.slice(0, 8) : [],
    nextActions: Array.isArray(r.nextActions) ? r.nextActions.slice(0, 4) : [],
    council: r.council
      ? (r.council.ok
        ? { ok: true, 裁决: co.裁决 ?? null, S: co.加权净分S ?? null, B: co.平衡度B ?? null, n: co.有效源数n ?? null, 输入: r.council.输入 || null, 权重校准: r.council.权重校准 || null }
        : { ok: false, error: r.council.error || null })
      : null,
    cognitiveGate: r.cognitiveGate ? { ok: r.cognitiveGate.ok === true, 裁决: r.cognitiveGate.裁决 ?? null, 原因码: r.cognitiveGate.原因码 ?? null, error: r.cognitiveGate.error || null } : null,
    sourcesUsed: Array.isArray(r.sourcesUsed) ? r.sourcesUsed : [],
    missingSources: Array.isArray(r.missingSources) ? r.missingSources : [],
    process: Array.isArray(r.process) ? r.process : null,
    probes: Array.isArray(r.probes) ? r.probes : [],
    trialChecks: Array.isArray(r.trialChecks) ? r.trialChecks : null,
    receipt: r.receipt || null,
  }
  try { appendFileSync(episodeLedgerPath(), JSON.stringify(entry) + '\n', 'utf8') } catch {}
}

export function normalizeOutcome(v) {
  const s = String(v == null ? '' : v).trim()
  if (!s) return null
  if (/^(支持|通过|对|正确|有效|ok|support|pass)/i.test(s)) return '支持'
  if (/^(推翻|反对|错|错误|反驳|反例|fail|wrong|overturn)/i.test(s)) return '推翻'
  if (/^(中立|无关|无法判|unknown|neutral)/i.test(s)) return '中立'
  return s
}

export function recordFeedback(dir, fb) {
  const obj = fb && typeof fb === 'object' ? fb : {}
  const outcome = normalizeOutcome(obj.结果 ?? obj.outcome ?? obj.verdict)
  const entry = {
    type: 'feedback', at: new Date().toISOString(), dir,
    receipt: obj.回执 || obj.receipt || obj.episode || null,
    target: obj.目标 || obj.target || null,
    outcome,
    依据: obj.依据 || obj.evidence || null,
    验证者: obj.验证者 || obj.verifier || null,
  }
  try { appendFileSync(episodeLedgerPath(), JSON.stringify(entry) + '\n', 'utf8') } catch (e) { return { ok: false, error: String(e && e.message || e) } }
  // 【2026-12-20 工位7_lead15】反馈也自动进消费账（和采纳同一本账）；写账失败不挡反馈。
  try {
    if (dir) {
      const 消费行 = JSON.stringify({
        ts: entry.at, kind: 'feedback', by: 'sf_verify_world', target: entry.target, receipt: entry.receipt,
        outcome: entry.outcome, basis: entry.依据, validator: entry.验证者, source: 'sf_verify_world.反馈',
      })
      appendFileSync(join(dir, '_tmp', '消费账.jsonl'), 消费行 + '\n', 'utf8')
    }
  } catch (e2) { /* 账写不了不挡反馈 */ }
  return { ok: true, recorded: entry }
}

export function loadLaneFactors(dir) {
  let lines = []
  try { lines = readFileSync(episodeLedgerPath(), 'utf8').split(/\r?\n/).filter(Boolean) } catch {}
  const episodes = [], fbs = []
  for (const line of lines) {
    try {
      const x = JSON.parse(line)
      if (x && x.type === 'feedback') fbs.push(x)
      else if (x && (x.type === 'episode' || x.receipt) && x.receipt) episodes.push(x)
    } catch {}
  }
  const stats = { 用例复跑: { ok: 0, bad: 0 }, 验证账: { ok: 0, bad: 0 }, 甲级实测链: { ok: 0, bad: 0 } }
  for (const fb of fbs) {
    if (!fb || !['支持', '推翻'].includes(fb.outcome)) continue
    let ep = fb.receipt ? episodes.find((x) => x.receipt === fb.receipt) : null
    if (!ep && fb.target) ep = [...episodes].reverse().find((x) => x.target === fb.target)
    if (!ep || !ep.council || !ep.council.输入) continue
    for (const lane of Object.keys(stats)) {
      if (ep.council.输入[lane] && Number(ep.council.输入[lane].w) > 0) {
        if (fb.outcome === '支持') stats[lane].ok += 1
        else stats[lane].bad += 1
      }
    }
  }
  let samples = 0
  const factors = {}
  for (const lane of Object.keys(stats)) {
    const s = stats[lane]
    const n = s.ok + s.bad
    samples += n
    factors[lane] = n >= 2 ? Math.max(0.5, Math.min(1.5, 0.5 + (s.ok + 1) / (n + 2))) : 1
  }
  return { calibrated: Object.values(stats).some((s) => s.ok + s.bad >= 2), samples, factors, stats }
}
