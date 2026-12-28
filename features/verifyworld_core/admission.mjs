// 外部证据源准入闸（只查元数据，不执行候选代码；通过也只到 trial）。
const REQUIRED = ['id', 'name', 'kind', 'stage', 'appliesTo', 'input', 'output', 'status', 'match', 'limitations']
const SHA = /^[0-9a-f]{16,64}$/i

export function checkCandidate(c) {
  const errs = []
  if (!c || typeof c !== 'object') return { ok: false, decision: 'reject', reason: ['候选不是对象'] }
  for (const k of REQUIRED) if (c[k] === undefined || c[k] === null || c[k] === '') errs.push('缺字段:' + k)
  if (c.kind !== 'external-adapter') errs.push('kind 必须是 external-adapter')
  if (c.status !== 'trial') errs.push('新源只能是 trial，不得直接 active')
  const a = c.admission && typeof c.admission === 'object' ? c.admission : {}
  if (!a.license || /^(unknown|未知|无)$/i.test(String(a.license))) errs.push('缺有效 license')
  if (!a.sourceUrl || !/^(https?:\/\/|file:\/\/|D:\\\\|E:\\\\)/i.test(String(a.sourceUrl))) errs.push('缺 sourceUrl（仓库/来源地址）')
  if (!SHA.test(String(a.sourceHash || ''))) errs.push('sourceHash 需 16–64 位 hex')
  if (a.sandbox !== true) errs.push('未声明 sandbox:true')
  if (a.writesWorld !== false) errs.push('writesWorld 必须 false')
  if (a.network !== false) errs.push('network 必须 false')
  const t = a.tests && typeof a.tests === 'object' ? a.tests : {}
  const cases = Number(t.cases), passed = Number(t.passed)
  if (!(cases >= 1) || !(passed === cases)) errs.push('tests 需 cases>=1 且 passed===cases')
  return errs.length
    ? { ok: false, decision: 'reject', reason: errs }
    : { ok: true, decision: 'admit-trial', reason: [], note: '只到 trial；真接进判决前还要跑回归/校准对照，不得写世界' }
}
