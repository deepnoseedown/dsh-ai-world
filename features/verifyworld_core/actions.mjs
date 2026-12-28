// 验世界输出层：对象自适应动作、过程步骤、主动补证探针（纯函数，不写世界）。
function q(s) { return JSON.stringify(String(s)) }

export function targetedActions(target, card, dir) {
  if (!target || !target.id) return []
  const id = String(target.id)
  const out = []
  if (id.startsWith('app-')) {
    const prog = id.replace(/^app-/, '')
    const ev = card.evidence || {}
    const independent = ev.等级 === '已结算' || ev.等级 === '交叉已验' || ev.跨人配对 === true
    if (card.verdict === '证成') {
      out.push(independent
        ? `要冻结：wire_settle {id:${q(id)}}`
        : `要冻结：先补异法/第二方 wire_attest {id:${q(id)}, 方法:"反例/对账/独立来源", 结论:"通过", 验证者:"<你的短名>", 依据:"<实际复核依据>"}，再 wire_settle {id:${q(id)}}`)
      out.push(`要复核程序：sf_prove {dir:${q(dir)}, 程序:${q(prog)}}`)
    } else if (card.verdict === '有争议') {
      out.push(`先处理争议：读该实体 overturn/争议标签，不要直接引用；复核后再 wire_attest {id:${q(id)}, 方法:"反例", 结论:"通过", 验证者:"<你的短名>"}`)
    } else {
      out.push(`补程序外部用例并复跑：sf_prove {dir:${q(dir)}, 程序:${q(prog)}}`)
      out.push(`补验：wire_attest {id:${q(id)}, 方法:"复算/反例/对账/独立来源", 结论:"通过", 验证者:"<你的短名>", 依据:"<实际复核依据>"}`)
    }
    return out
  }
  out.push(`先读原文核对：wire_source {实体:${q(id)}}`)
  if (card.verdict === '证成') {
    out.push(`引用：附依据址和首行适用边界；要冻结先 wire_attest {id:${q(id)}, 方法:"复算/对账/独立来源", 结论:"通过", 验证者:"<你的短名>", 依据:"<实际复核依据>"}，再 wire_settle {id:${q(id)}}`)
  } else if (card.verdict === '有争议') {
    out.push(`先处理争议：读该实体 overturn/争议标签，不要直接引用；复核后再 wire_attest {id:${q(id)}, 方法:"反例", 结论:"通过", 验证者:"<你的短名>"}`)
  } else if (card.verdict === '只有一方') {
    out.push(`知识段/概念卡：只作参考；补出处或甲级实测链，或 wire_attest {id:${q(id)}, 方法:"复算/对账/独立来源", 结论:"通过", 验证者:"<你的短名>", 依据:"<实际复核依据>"}`)
    out.push('若要当程序判据才算，补外部 .cases 并复算；不要对知识段硬跑 sf_prove')
  } else {
    out.push(`知识段/概念卡：先补出处/甲级实测链，或 wire_attest {id:${q(id)}, 方法:"复算", 结论:"通过", 验证者:"<你的短名>", 依据:"<实际复核依据>"}`)
    out.push('引用时附依据址和缺口，不要写成“已证实”')
  }
  return out
}

export function buildProcess(card, extra = {}) {
  const steps = []
  steps.push({ step: '定位目标', ok: !!(card.target && card.target.id), detail: card.target && card.target.id || null, source: card.target && card.target.source || null })
  if (extra.candidates !== undefined) steps.push({ step: '问世界候选', ok: extra.candidates > 0, detail: extra.candidates, status: card.status || null })
  steps.push({ step: '取证据', ok: (card.sourcesUsed || []).length > 0 || card.status === 'need_clarification', detail: card.sourcesUsed || [] })
  steps.push({ step: '证据合议（吾语）', ok: card.council ? card.council.ok === true : null, detail: card.council && card.council.输出 ? card.council.输出.裁决 : (card.council ? card.council.error : null) })
  steps.push({ step: '弃权闸（吾语）', ok: card.cognitiveGate ? card.cognitiveGate.ok === true : null, detail: card.cognitiveGate ? (card.cognitiveGate.裁决 ?? card.cognitiveGate.error ?? null) : null, reason: card.cognitiveGate ? card.cognitiveGate.原因码 ?? null : null })
  steps.push({ step: '判决/引用边界', ok: card.status === 'judged', detail: card.verdict || null, boundary: card.boundary || null })
  return steps
}

export function buildProbes(target, card, dir) {
  const probes = []
  const id = target && target.id ? String(target.id) : ''
  if (!id) return probes
  const co = card.council && card.council.ok ? card.council.输出 : null
  const verdict = co ? String(co.裁决 || '') : ''
  if (co && ['证据不足', '冲突悬置', '反对'].includes(verdict)) {
    const gaps = (card.gaps || []).map(String).join(' ')
    const ev = card.evidence || {}
    const isApp = id.startsWith('app-')
    if (/用例/.test(gaps) || !ev.用例) {
      probes.push(isApp
        ? { 问题: '补外部用例并复跑，验证是否真能复算', 命令: `sf_prove {dir:${q(dir)}, 程序:${q(id.replace(/^app-/, ''))}}` }
        : { 问题: '补外部用例/人工判据实测后再验', 命令: '读原文，按判据补可复算的外部用例；不要用程序内自证' })
    }
    if (/验:n|验证记录/.test(gaps) || !(ev.验证 && Number(ev.验证.次数) > 0)) {
      probes.push({ 问题: '补一种独立验证方法并留验证者/依据', 命令: `wire_attest {id:${q(id)}, 方法:"复算", 结论:"通过", 验证者:"<名>", 依据:"<实际复核依据>"}` })
    }
    if (/甲级|实测链/.test(gaps)) probes.push({ 问题: '补同输入实跑甲级实测链', 命令: `wire_attest {id:${q(id)}, 方法:"复算", 结论:"通过", 验证者:"<名>", 依据:"<同输入实跑得到的数>"}` })
    if (card.disputed) probes.push({ 问题: '读争议/overturn 原文，复核哪条证据支撑相反结论', 命令: `wire_source {实体:${q(id)}}` })
    if (verdict === '冲突悬置') probes.push({ 问题: '补一条能区分支持/反对两路的独立实测', 命令: isApp ? `sf_prove {dir:${q(dir)}, 程序:${q(id.replace(/^app-/, ''))}}` : `wire_attest {id:${q(id)}, 方法:"反例", 结论:"通过", 验证者:"<名>", 依据:"<反例或区分实测>"}` })
  }
  return probes.slice(0, 4)
}
