// 证据源注册表（只读元数据）：不执行任何 provider 代码，只回答“有哪些源、谁被用了”。
import { readFileSync } from 'node:fs'

export function loadRegistry() {
  try {
    const raw = readFileSync(new URL('./evidence-providers.json', import.meta.url), 'utf8')
    const reg = JSON.parse(raw)
    if (!reg || !Array.isArray(reg.providers)) return { ok: false, error: '注册表缺 providers 数组' }
    return { ok: true, ...reg }
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) }
  }
}

export function registryInfo(used = []) {
  const reg = loadRegistry()
  if (!reg.ok) return { ok: false, error: reg.error }
  const usedText = (Array.isArray(used) ? used : []).map((x) => String(x || ''))
  const covered = (p) => (Array.isArray(p.match) ? p.match : []).some((m) => usedText.some((u) => u.includes(String(m))))
  const providers = reg.providers
  const usedIds = providers.filter(covered).map((p) => p.id)
  const active = providers.filter((p) => p.status === 'active').map((p) => p.id)
  const trial = providers.filter((p) => p.status === 'trial').map((p) => p.id)
  return {
    ok: true, version: reg.version || null, total: providers.length, activeCount: active.length,
    used: usedIds, unusedActive: active.filter((id) => !usedIds.includes(id)), trial,
    口径: '注册表只读；只列元数据，不执行外部代码；used 由 sourcesUsed + 实际路径匹配得出',
  }
}

export function registryContract() {
  const reg = loadRegistry()
  if (!reg.ok) return { ok: false, error: reg.error }
  return { ok: true, version: reg.version || null, contract: reg.contract || null, providers: reg.providers, updatePolicy: reg.updatePolicy || null }
}
