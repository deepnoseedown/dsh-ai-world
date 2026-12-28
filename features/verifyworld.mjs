// 世界内套娃子功能：验世界（sf_verify_world）v0.3
// 入口编排器：问世界召回→吾语弃权闸→证据聚合→吾语合议→过程/探针/账本。核心纯函数在 verifyworld_core/，按子功能动态重载。
import crypto from 'node:crypto'
import { WU_DEFAULT_ROOT } from '../wu-runtime.mjs'
import { createFeature as createVerdictFeature } from './verdict.mjs'
import { createFeature as createInsightFeature } from './insight.mjs'
import { createFeature as createProveFeature } from './prove.mjs'
import { createFeature as createAttestAuditFeature } from './attest.mjs'
import { createFeature as createCalibrationFeature } from './calibration.mjs'
import { createFeature as createProvenanceFeature } from './provenance.mjs'

export const needs = ['moduleUrl', 'defaultDir', 'worldFor', 'readAxisVocab', 'readAxisCoords', 'appendComplaint']
const TOOL = '验世界'
const VERSION = '0.3'

function receiptOf(obj) {
  return crypto.createHash('sha256').update(JSON.stringify(obj), 'utf8').digest('hex').slice(0, 16)
}

export async function createFeature(host) {
  // 带时间戳动态导入核心模块：迭代 core/*.mjs 后 remove+install 子功能即生效，不被 Node ESM 旧缓存遮住。
  const stamp = Date.now()
  const { buildVerifyCard } = await import(new URL('./verifyworld_core/verify_card.mjs?t=' + stamp, import.meta.url))
  const { resolveTarget } = await import(new URL('./verifyworld_core/target_resolver.mjs?t=' + stamp, import.meta.url))
  const { formatVerifyCard } = await import(new URL('./verifyworld_core/card_text.mjs?t=' + stamp, import.meta.url))
  const { recordEpisode, recordFeedback, loadLaneFactors } = await import(new URL('./verifyworld_core/ledger.mjs?t=' + stamp, import.meta.url))
  const { standingFor } = await import(new URL('./verifyworld_core/standing.mjs?t=' + stamp, import.meta.url))
  const { coverageOf, resolveExplicitEntity } = await import(new URL('./verifyworld_core/query.mjs?t=' + stamp, import.meta.url))
  const { runWuyu, councilInputs } = await import(new URL('./verifyworld_core/cognitive.mjs?t=' + stamp, import.meta.url))
  const { targetedActions, buildProcess, buildProbes } = await import(new URL('./verifyworld_core/actions.mjs?t=' + stamp, import.meta.url))
  const { loadRegistry, registryInfo, registryContract } = await import(new URL('./verifyworld_core/registry.mjs?t=' + stamp, import.meta.url))
  const { checkCandidate } = await import(new URL('./verifyworld_core/admission.mjs?t=' + stamp, import.meta.url))
  const { runTrialChecks } = await import(new URL('./verifyworld_core/trials.mjs?t=' + stamp, import.meta.url))
  // 【2026-12-20 工位1】静态 import './verdict.mjs' 会被 Node ESM 缓存遮住：verdict 子功能已重载，
  //   这里仍拿旧模块（实测：source 已改成「人工算」，sf_verify_world 还回「(未标)」）。
  //   改成与 core 同一招：带 stamp 动态导入，remove+install 本子功能即刷到新版。
  let verdictToolP = null
  const getVerdictTool = async () => {
    if (!verdictToolP) {
      verdictToolP = (async () => {
        const { createFeature: createVerdictFeature } = await import(new URL('./verdict.mjs?t=' + stamp, import.meta.url))
        const feat = createVerdictFeature(host)
        const t = (feat.tools || []).find((x) => x.name === 'sf_verdict')
        if (!t || typeof t.execute !== 'function') throw new Error('verdict 模块没有 sf_verdict 工具')
        return t
      })()
    }
    return await verdictToolP
  }
  let askTool = null
  const getAskTool = async () => {
    if (!askTool) {
      const feat = await createInsightFeature(host)
      askTool = ((feat && feat.tools) || []).find((t) => t.name === 'wire_ask')
    }
    if (!askTool || typeof askTool.execute !== 'function') throw new Error('insight 模块没有 wire_ask 工具')
    return askTool
  }
  let proveTool = null
  const getProveTool = () => {
    if (!proveTool) {
      const feat = createProveFeature(host)
      proveTool = ((feat && feat.tools) || []).find((t) => t.name === 'sf_prove')
    }
    if (!proveTool || typeof proveTool.execute !== 'function') throw new Error('prove 模块没有 sf_prove 工具')
    return proveTool
  }
  let auditTool = null
  const getAuditTool = () => {
    if (!auditTool) {
      const feat = createAttestAuditFeature(host)
      auditTool = ((feat && feat.tools) || []).find((t) => t.name === 'sf_attest_audit')
    }
    if (!auditTool || typeof auditTool.execute !== 'function') throw new Error('attest 模块没有 sf_attest_audit 工具')
    return auditTool
  }
  let calibrationTool = null
  const getCalibrationTool = () => {
    if (!calibrationTool) {
      const feat = createCalibrationFeature(host)
      calibrationTool = ((feat && feat.tools) || []).find((t) => t.name === 'sf_calibration')
    }
    if (!calibrationTool || typeof calibrationTool.execute !== 'function') throw new Error('calibration 模块没有 sf_calibration 工具')
    return calibrationTool
  }
  let provenanceTool = null
  const getProvenanceTool = () => {
    if (!provenanceTool) {
      const feat = createProvenanceFeature(host)
      provenanceTool = ((feat && feat.tools) || []).find((t) => t.name === 'sf_provenance')
    }
    if (!provenanceTool || typeof provenanceTool.execute !== 'function') throw new Error('provenance 模块没有 sf_provenance 工具')
    return provenanceTool
  }

  return {
    name: 'verify_world',
    version: 1,
    tools: [{
      name: 'sf_verify_world',
      description: '验世界 v0.3（只读世界判据卡）：实体 id 或 claim→wire_ask 召回→吾语认知_弃权闸选靶→聚合 sf_verdict/standing/sf_prove/sf_provenance/sf_attest_audit/sf_calibration→吾语认知_证据合议裁决→输出 证成/只有一方/无从判起/有争议 + 证据/缺口/过程/补检探针/可复制 nextActions。只报证据够不够，不判真假；不写世界、不改验级。写本地 episode 账本（~/.dsh/wire-verify-episodes.jsonl）供反馈校准；可传 反馈:{结果:"支持|推翻|中立",回执?,目标?,依据?,验证者?}。',
      parameters: {
        type: 'object',
        properties: {
          '实体': { type: 'string', description: '要验的实体 id 或标签，如 section-...、app-...' },
          claim: { type: 'string', description: '没有实体 id 时用一句结论/问题；先走 wire_ask 全路召回，取首个非 file: 候选实体，无命中则诚实回无从判起并可查看候选' },
          id: { type: 'string', description: '实体 id 别名，优先于 实体' },
          dir: { type: 'string', description: '世界目录，默认工作区' },
          反馈: { type: 'object', description: '可选：记录结果反馈到本地 episode 账本；{结果:"支持|推翻|中立", 回执?:"...", 目标?:"实体id", 依据?:"...", 验证者?:"..."}；若只传反馈可单独记录' },
        },
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object' },
        render(args, value) {
          const text = value && typeof value === 'object' && typeof value.summary === 'string' ? value.summary : JSON.stringify(value)
          if (value && value.ok === false) return [{ type: 'text', text: `ERROR[${value.errorCode || 'VERIFY_FAILED'}] ${value.error || '验世界失败'}\n${text}` }]
          return [{ type: 'text', text }]
        },
      },
      async executeInner(args) {
        const a = args || {}
        const dir = String(a.dir || '').trim() || host.defaultDir()
        if (!dir) return { ok: false, tool: TOOL, version: VERSION, error: '没有世界目录（传 dir）', boundary: '只读；不判真假' }
        let feedbackRes = null
        if (a['反馈'] && typeof a['反馈'] === 'object') {
          feedbackRes = recordFeedback(dir, a['反馈'])
          if (!a.id && !a['实体'] && !a.claim) {
            return { ok: true, tool: TOOL, version: VERSION, status: 'feedback_recorded', feedback: feedbackRes, boundary: '只读世界；结果反馈只写本地 episode 账本' }
          }
        }
        let targetRes
        try {
          targetRes = resolveTarget({ id: a.id, 实体: a['实体'], claim: a.claim }, null)
        } catch (e) {
          return { ok: false, tool: TOOL, version: VERSION, error: String(e && e.message || e) }
        }
        if (!targetRes || targetRes.ok === false) {
          return { ok: false, tool: TOOL, version: VERSION, error: (targetRes && targetRes.error) || '需要 实体 或 claim', boundary: '只读；不判真假' }
        }
        // 显式实体：支持 id / 标签 / 裸程序名 / 唯一标题片段；找不到明确回 ok:false + ENTITY_NOT_FOUND
        if (targetRes.target && targetRes.target.source === 'entity') {
          const inputName = targetRes.target.id
          let er
          try { er = await resolveExplicitEntity(host, dir, inputName) } catch (e) {
            return { ok: false, tool: TOOL, version: VERSION, error: '实体定位失败: ' + String(e && e.message || e), errorCode: 'ENTITY_LOOKUP_FAILED', boundary: '只读；不判真假' }
          }
          if (!er.ok) {
            return { ok: false, tool: TOOL, version: VERSION, errorCode: 'ENTITY_NOT_FOUND', error: `找不到实体「${inputName}」：可传精确 id、标签、裸程序名或唯一标题片段；或先用问世界找候选`, target: { id: inputName, source: 'entity' }, boundary: '只读；不判真假' }
          }
          targetRes.target = { id: er.id, source: 'entity', matchedName: er.title || '' }
        }
        // 显式实体直接验；否则先走世界现有的 wire_ask 全路召回（不再用本地词面盲选）
        if (!targetRes.target && targetRes.claim) {
          let askRes
          try {
            const at = await getAskTool()
            askRes = await at.execute({ 问: targetRes.claim, limit: 5, dir, 不深验: true })
          } catch (e) {
            return { ok: false, tool: TOOL, version: VERSION, error: 'wire_ask 召回失败: ' + String(e && e.message || e), boundary: '只读；不判真假' }
          }
          const rawAnswers = Array.isArray(askRes && askRes.答案) ? askRes.答案 : []
          const richCandidates = rawAnswers.slice(0, 5).map((x) => ({
            id: String(x.id || ''), name: String(x.name || '').slice(0, 100), why: String(x.why || '').slice(0, 80),
            ref: String(x.ref || '').slice(0, 160), 验级: x.验级 ?? null,
            answer: String(x.answer || x.name || '').slice(0, 120),
          })).filter((x) => x.id).map((x) => ({ ...x, coverage: coverageOf(targetRes.claim, x) }))
            .sort((a, b) => b.coverage - a.coverage)
          // 超长 tags 黑板（巨板/子榜/经验账）在 claim 自动选靶时降权排除，避免仅凭通用词命中；显式传 id 仍可验。
          const MEGA_BOARD = /^(plugin-audit|子榜·|chronicle-world|公共聊天窗|经验账·|账·|须知·)/
          const gateCandidates = richCandidates.filter((x) => !x.id.startsWith('file:') && !MEGA_BOARD.test(x.id))
            .sort((a, b) => b.coverage - a.coverage)
          const gateS1 = Math.round((gateCandidates[0] ? gateCandidates[0].coverage : 0) * 100)
          const gateS2 = Math.round((gateCandidates[1] ? gateCandidates[1].coverage : 0) * 100)
          const gateCov = gateS1
          const gateMinGap = gateS1 >= 75 ? 0 : 5
          let gate = { ok: false, error: '无候选，未跑认知_弃权闸' }
          if (gateCandidates.length) {
            try {
              const gr = await runWuyu(dir, '认知_弃权闸', [gateS1, gateS2, gateCov, 50, 50, gateMinGap], 4)
              if (gr.ok) {
                gate = {
                  ok: true, 程序: gr.程序, 入参: gr.入参, 出参: gr.出参,
                  裁决: Number(gr.出参[0]), 置信缺口: Number(gr.出参[1]), 覆盖缺口: Number(gr.出参[2]), 原因码: Number(gr.出参[3]),
                  阈值: { minScore: 50, minCov: 50, minGap: gateMinGap }, 输入: { top1: gateS1, top2: gateS2, cov: gateCov },
                }
              } else gate = { ok: false, error: gr.error }
            } catch (e) { gate = { ok: false, error: String(e && e.message || e) } }
          }
          const eligible = gateCandidates.filter((x) => x.coverage >= 0.5)
          let accepted
          if (gate.ok) accepted = gate.裁决 === 2 ? eligible : []
          else {
            const ambiguous = eligible.length >= 2 && (eligible[0].coverage - eligible[1].coverage) < 0.05 && eligible[0].coverage < 0.75
            accepted = ambiguous ? [] : eligible
          }
          targetRes = resolveTarget({ claim: targetRes.claim }, { ...askRes, 答案: accepted })
          if (!targetRes.target) {
            const rawVerdict = null
            const card = buildVerifyCard({ target: null, rawVerdict, rawStanding: null, input: a })
            card.ok = true; card.tool = TOOL; card.version = VERSION; card.target = null
            card.verdict = '无从判起'
            const gateText = gate.ok
              ? (gate.裁决 === 0 ? `认知_弃权闸：弃权（原因码${gate.原因码}；置信缺口${gate.置信缺口} 覆盖缺口${gate.覆盖缺口}）`
                : gate.裁决 === 1 ? `认知_弃权闸：追问（原因码${gate.原因码}；头两名过近，top1=${gateS1} top2=${gateS2}）`
                  : '未找到可验证实体（弃权闸通过但无可选实体）')
              : `认知_弃权闸失败（${gate.error}），退回词面门槛`
            card.gaps = [richCandidates.length ? gateText : '问世界没找到对应条目（0候选）']
            card.nextActions = ['要具体实体名/id（如 section-... / app-...）或换一种问法', 'claimCandidates 只是候选线索（含 coverage/why/ref），确认对象后再传 实体 id；不要凭候选直接下证据判决']
            card.anchors = { entity: null, sources: [], candidates: richCandidates.length ? richCandidates : (targetRes.candidates || []).slice(0, 5) }
            card.resolvedBy = gate.ok ? 'wire_ask+认知_弃权闸→不选靶' : 'wire_ask+词面门槛(弃权闸失败回退)→不选靶'
            card.claimCandidates = richCandidates
            card.boundary = '只读；只报证据充分度，不判真假'
            card.status = 'need_clarification'
            card.reason = !richCandidates.length ? 'NO_ANSWER'
              : (gate.ok ? (gate.原因码 === 1 ? 'LOW_CONFIDENCE' : gate.原因码 === 2 ? 'LOW_COVERAGE' : gate.原因码 === 3 ? 'AMBIGUOUS_CANDIDATES' : 'NEED_CLARIFICATION') : 'GATE_FALLBACK')
            card.cognitiveGate = gate
            card.evidenceRegistry = registryInfo(['wire_ask', ...(gate.ok ? ['认知_弃权闸'] : [])])
            card.process = buildProcess(card, { candidates: richCandidates.length })
            card.probes = [{ 问题: '换具体实体名/id，或从候选里确认对象', 命令: `sf_verify_world {实体:"<候选 id>"}` }]
            card.summary = formatVerifyCard(card)
            card.receipt = receiptOf({ target: null, verdict: card.verdict, gaps: card.gaps, candidates: card.anchors.candidates })
            return card
          }
          // 把候选（含 why/ref）挂到解析结果上，供回执披露“为什么是它”
          targetRes.richCandidates = richCandidates
          targetRes.cognitiveGate = gate
        }
        const target = targetRes.target
        if (target && target.source === 'claim') {
          target.source = 'claim/wire_ask'
          target.matchedName = target.matchedName || ''
        }
        let rawVerdict
        try {
          const vt = await getVerdictTool()
          rawVerdict = await vt.execute({ 实体: target.id, dir })
        } catch (e) {
          return { ok: false, tool: TOOL, version: VERSION, target, error: 'sf_verdict 判据执行失败: ' + String(e && e.message || e), boundary: '只读；不判真假' }
        }
        if (!rawVerdict || rawVerdict.ok === false) {
          const card = buildVerifyCard({ target, rawVerdict: null, rawStanding: null, input: a })
          card.ok = false; card.tool = TOOL; card.version = VERSION; card.target = target
          card.status = 'error'
          card.errorCode = 'VERDICT_FAILED'
          card.error = (rawVerdict && rawVerdict.error) || '找不到实体或判据执行失败'
          card.verdict = '无从判起'
          card.gaps = [(rawVerdict && rawVerdict.error) || '找不到实体或判据执行失败']
          card.nextActions = ['检查实体 id/标签是否正确；可先用问世界找候选', '若实体存在仍失败，检查 dsh-ai-world 的 sf_verdict 模块']
          card.anchors = { entity: target.id, sources: [] }
          card.summary = formatVerifyCard(card)
          card.receipt = receiptOf({ target: card.target, verdict: card.verdict, gaps: card.gaps })
          return card
        }
        // 与 wire_standing 同口径读取真验证账（~/.dsh/wire-attest.json）+ 标签验级
        let tags = []
        try {
          const w = host.worldFor(dir, { world: await import(host.moduleUrl('world.mjs')) })
          const e = w.get ? w.get(target.id) : null
          tags = Array.isArray(e && e.tags) ? e.tags.map(String) : []
        } catch {}
        const rawStanding = standingFor(dir, target.id, tags, rawVerdict)
        let card = buildVerifyCard({ target, rawVerdict, rawStanding, input: a })
        card.ok = true; card.tool = TOOL; card.version = VERSION; card.target = target
        card.anchors = { ...(card.anchors || {}), entity: target.id, sources: Array.isArray(rawVerdict.出处) ? rawVerdict.出处 : [] }
        const sourcesUsed = ['sf_verdict', 'standing（wire-attest.json）']
        const missingSources = []
        // 程序对象：真跑外部 .cases（sf_prove）；失败只记录为附加源失败，不伪造主判决。
        card.prove = null
        if (String(target.id).startsWith('app-')) {
          const progName = String(target.id).replace(/^app-/, '')
          try {
            const pr = await getProveTool().execute({ dir, 程序: progName, root: WU_DEFAULT_ROOT })
            if (pr && pr.ok === true) {
              card.prove = {
                ok: true, 程序: pr.程序 || progName, 对: pr.对 ?? null, 一致: pr.一致 ?? null,
                反例数: pr.反例数 ?? null, 反例明细: Array.isArray(pr.反例明细) ? pr.反例明细.slice(0, 3) : [],
                来源: pr.来源 ?? null, 有旁证: pr.有旁证 ?? null, 用例位置: pr.用例位置 ?? null, 结论: pr.结论 ?? '',
              }
              sourcesUsed.push('sf_prove')
            } else {
              card.prove = { ok: false, 程序: progName, error: String((pr && pr.error) || 'sf_prove 返回失败') }
              card.gaps = [...(card.gaps || []), 'sf_prove 复跑未成：' + card.prove.error]
              missingSources.push({ source: 'sf_prove', error: card.prove.error })
            }
          } catch (e) {
            card.prove = { ok: false, 程序: progName, error: String(e && e.message || e) }
            card.gaps = [...(card.gaps || []), 'sf_prove 复跑抛错：' + card.prove.error]
            missingSources.push({ source: 'sf_prove', error: card.prove.error })
          }
          try {
            const pv = await getProvenanceTool().execute({ dir, 只看含: progName, 样例: 5 })
            if (pv && pv.ok === true) {
              card.provenance = {
                ok: true, 有用例的程序: pv.有用例的程序 ?? null, 有旁证: pv.有旁证 ?? null,
                孤证: pv.孤证 ?? null, 孤证率: pv.孤证率 ?? null, 建议: pv.建议 ?? '',
              }
              sourcesUsed.push('sf_provenance')
            } else {
              card.provenance = { ok: false, error: String((pv && pv.error) || 'sf_provenance 返回失败') }
              missingSources.push({ source: 'sf_provenance', error: card.provenance.error })
            }
          } catch (e) {
            card.provenance = { ok: false, error: String(e && e.message || e) }
            missingSources.push({ source: 'sf_provenance', error: card.provenance.error })
          }
        }
        // 声称跨人配对的：跑一次同人换名审验，命中可疑则保守降级。
        const maskNow = Number(rawVerdict && rawVerdict.验证 && rawVerdict.验证.mask) || 0
        card.attestAudit = { checked: false, suspicious: null, reason: '无跨人配对位，不触发' }
        if (maskNow & 16) {
          try {
            const ar = await getAuditTool().execute({ dir, 样例: 100 })
            if (ar && ar.ok === true) {
              const sus = Array.isArray(ar.可疑样例) ? ar.可疑样例.find((x) => String(x && x.id) === String(target.id)) : null
              card.attestAudit = { checked: true, suspicious: sus || null, globalSuspicious: ar.可疑总数 ?? null }
              sourcesUsed.push('sf_attest_audit')
              if (sus) {
                card.gaps = [...(card.gaps || []), '交叉验证可疑：' + String(sus.线索 || sus.类型 || '同人冒充交叉')]
                card.nextActions = ['先按 sf_attest_audit 可疑线索复核第二方身份，再引用或补验；不要当独立交叉已验', ...(card.nextActions || [])]
                if (card.verdict === '证成') card.verdict = '只有一方'
                if (card.sfVerdict === '证成') card.sfVerdict = '证成（但交叉验证可疑，保守降为只有一方）'
                card.evidence = { ...(card.evidence || {}), 等级: '单方已验', 跨人配对: false, 身份: '可疑' }
              }
            } else {
              card.attestAudit = { checked: true, error: String((ar && ar.error) || 'sf_attest_audit 返回失败') }
              missingSources.push({ source: 'sf_attest_audit', error: card.attestAudit.error })
            }
          } catch (e) {
            card.attestAudit = { checked: true, error: String(e && e.message || e) }
            missingSources.push({ source: 'sf_attest_audit', error: card.attestAudit.error })
          }
        }
        // 把握校准全局证据（只读；样本 0 就诚实写缺[未]，不编数）
        card.calibration = null
        try {
          const cr = await getCalibrationTool().execute({ dir })
          if (cr && cr.ok === true) {
            card.calibration = {
              ok: true, 样本数: cr.样本数 ?? 0, 自报把握率: cr.自报把握率 ?? null,
              实际命中率: cr.实际命中率 ?? null, 偏差百分点: cr.偏差百分点 ?? null,
              Brier: cr.Brier ?? null, 结论: String(cr.结论 || '').slice(0, 140),
            }
            sourcesUsed.push('sf_calibration')
          } else {
            card.calibration = { ok: false, error: String((cr && cr.error) || 'sf_calibration 返回失败') }
            missingSources.push({ source: 'sf_calibration', error: card.calibration.error })
          }
        } catch (e) {
          card.calibration = { ok: false, error: String(e && e.message || e) }
          missingSources.push({ source: 'sf_calibration', error: card.calibration.error })
        }
        // 吾语认知层：三路有符号证据 × 可靠度 → 加权合议（支持/反对/冲突悬置/证据不足）。
        // 只把现有证据折成明示 lanes，并排报告；不替代 sf_verdict 的证成门槛，不宣称真伪。
        const laneCal = loadLaneFactors(dir)
        const ci = councilInputs(card, laneCal.factors)
        let council
        try {
          const rr = await runWuyu(dir, '认知_证据合议裁决', ci.inputs, 6)
          if (rr.ok) {
            const code = Number(rr.出参[5])
            council = {
              ok: true, 程序: rr.程序, 输入: ci.lanes,
              输出: {
                加权净分S: rr.出参[0], 支持质量P: rr.出参[1], 反对质量N: rr.出参[2],
                有效源数n: rr.出参[3], 平衡度B: rr.出参[4], 裁决码: code,
                裁决: ['证据不足', '支持', '反对', '冲突悬置'][code] || '未知',
              },
              口径: '吾语认知_证据合议裁决：三路加权合议；看方向与平衡，不替代 sf_verdict 的证成门槛',
              权重校准: { calibrated: laneCal.calibrated, samples: laneCal.samples, factors: laneCal.factors, stats: laneCal.stats, 因子: ci.因子 },
            }
            sourcesUsed.push('认知_证据合议裁决（吾语）')
          } else council = { ok: false, error: rr.error }
        } catch (e) { council = { ok: false, error: String(e && e.message || e) } }
        card.council = council
        if (feedbackRes) card.feedback = feedbackRes
        if (!council.ok) missingSources.push({ source: '认知_证据合议裁决', error: council.error })
        if (targetRes.cognitiveGate) {
          card.cognitiveGate = targetRes.cognitiveGate
          if (targetRes.cognitiveGate.ok) sourcesUsed.push('认知_弃权闸（吾语）')
          else missingSources.push({ source: '认知_弃权闸', error: targetRes.cognitiveGate.error })
        }
        card.partial = missingSources.length > 0
        card.sourcesUsed = sourcesUsed
        card.missingSources = missingSources
        if (targetRes.richCandidates) card.claimCandidates = targetRes.richCandidates
        else if (targetRes.candidates && targetRes.candidates.length) card.claimCandidates = targetRes.candidates.slice(0, 5)
        if (String(target.source).startsWith('claim')) card.targetSource = { claim: target.claim || a.claim, resolvedBy: 'wire_ask 全路召回→首个非 file 实体', matchedName: target.matchedName || '' }
        card.status = 'judged'
        card.evidenceRegistry = registryInfo([...sourcesUsed, ...(String(target.source).startsWith('claim') ? ['wire_ask'] : [])])
        card.process = buildProcess(card, { candidates: targetRes.richCandidates ? targetRes.richCandidates.length : undefined })
        card.probes = buildProbes(target, card, dir)
        try {
          const tr = await runTrialChecks(host, dir, target.id)
          card.trialChecks = (tr && Array.isArray(tr.checks)) ? tr.checks : []
          if (tr && tr.ok && card.trialChecks.some((c) => c.hasCycle)) {
            const cyc = card.trialChecks.find((c) => c.hasCycle)
            card.gaps = [...(card.gaps || []), 'succeeds 链检出环（trial 观察，不直接判真假）：' + (cyc.path || []).join(' → ')]
          }
        } catch { card.trialChecks = [] }
        const targeted = targetedActions(target, card, dir)
        if (targeted.length) {
          const isConcept = /^(section-|功能·|须知·)/.test(String(target.id))
          const oldActions = (card.nextActions || []).filter((a) => !(isConcept && (String(a).includes('补外部用例（.cases') || String(a).includes('补同输入实跑甲级链'))))
          const probeCmds = (card.probes || []).map((p) => p && p['命令']).filter(Boolean)
          const ordered = targeted.length ? [targeted[0], ...probeCmds, ...targeted.slice(1), ...oldActions] : [...probeCmds, ...oldActions]
          const merged = [...new Set(ordered)]
          card.nextActions = merged.slice(0, 8)
        }
        card.summary = formatVerifyCard(card)
        card.receipt = receiptOf({ target: card.target, verdict: card.verdict, sfVerdict: card.sfVerdict, disputed: card.disputed, gaps: card.gaps, evidence: card.evidence, anchors: card.anchors })
        return card
      },
      async execute(args, exec) {
        const result = await this.executeInner(args)
        try { recordEpisode(String((args && args.dir) || '').trim() || host.defaultDir(), args || {}, result) } catch { /* 账本不影响判决 */ }
        return result
      },
    }, {
      name: 'sf_verify_sources',
      description: '验世界·证据源注册表（只读）：列出当前证据源、契约与状态；不执行外部代码、不写世界。',
      parameters: {
        type: 'object',
        properties: {
          详情: { type: 'boolean', description: 'true = 返回完整 provider 列表与契约' },
          候选: { type: 'object', description: '可选：按准入闸检查一个外部证据源候选（只查元数据，不执行代码）' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render(a, v) { return [{ type: 'text', text: JSON.stringify(v, null, 1) }] } },
      async execute(args) {
        const a = args || {}
        if (a['候选'] && typeof a['候选'] === 'object') return { ok: true, admission: checkCandidate(a['候选']) }
        if (a['详情'] === true) return registryContract()
        const reg = loadRegistry()
        if (!reg.ok) return { ok: false, error: reg.error }
        return {
          ok: true, version: reg.version || null, total: reg.providers.length,
          providers: reg.providers.map((p) => ({ id: p.id, name: p.name, kind: p.kind, stage: p.stage, status: p.status, appliesTo: p.appliesTo, limitations: p.limitations })),
          contract: reg.contract || null, updatePolicy: reg.updatePolicy || null,
        }
      },
    }],
  }
}

export default createFeature
