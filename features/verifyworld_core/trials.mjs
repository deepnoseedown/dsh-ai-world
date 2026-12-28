// 外部试点证据源（trial）：MIT toposort 1.0.7（Marcel Klehr）做 succeeds 链环检测。
// 只读世界、不写、不联网；不进入主判决，先以 trial 观察。
import toposort from './vendor/toposort-1.0.7.cjs'

export async function runTrialChecks(host, dir, targetId) {
  try {
    const w = host.worldFor(dir, { world: await import(host.moduleUrl('world.mjs')) })
    const list = (w.list() || []).filter((e) => e && !e.removed)
    const edges = []
    const nodes = new Set()
    for (const e of list) {
      const from = String(e.id)
      for (const l of (Array.isArray(e.links) ? e.links : [])) {
        if (!l || String(l.kind) !== 'succeeds') continue
        const to = String(l.to)
        edges.push([from, to]); nodes.add(from); nodes.add(to)
      }
    }
    const id = String(targetId || '')
    if (!id || !nodes.has(id)) return { ok: true, checks: [{ id: 'toposort_cycle', kind: 'external-adapter', status: 'trial', hasCycle: false, checked: false, note: '目标不在 succeeds 链' }] }
    let hasCycle = false, error = null
    try { toposort.array([...nodes], edges) } catch (e) {
      error = String(e && e.message || e)
      hasCycle = /Cyclic dependency/i.test(error)
    }
    return { ok: true, checks: [{ id: 'toposort_cycle', kind: 'external-adapter', status: 'trial', hasCycle, checked: true, error, 授权: 'MIT', 来源: 'https://unpkg.com/toposort@1.0.7/index.js', note: hasCycle ? 'succeeds 链有环（MIT toposort 检出）；只报候选，不直接判真假' : 'succeeds 链无环（不代表知识为真）' }] }
  } catch (e) {
    return { ok: false, error: String(e && e.message || e), checks: [] }
  }
}
