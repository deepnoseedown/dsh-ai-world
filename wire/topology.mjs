// 拓扑判据：声称的结构 vs 实际的邻居结构。
//
// ⚠️ 临时实现：等宿主记忆图接入后，邻居结构由它原生提供（它会按距离自动连边，
//   并把结构约束冻结成规则）。现在世界还没接，所以这里从 links 现推一张图。
//   接上之后，这个文件应当退场。
//
// 【为什么需要】现在的 L3 规则只能判"引用悬空"（有没有边），判不了"这条边像不像它说的那样"。
//   一个实体声称自己是"环"，实际却挂在一条链的末端 —— 这种错现在完全查不出来。
//
// 【插件里不出现任何结构词】结构词（环/链/树/簇…）属于具体知识体系。
//   所以插件只实现一组**通用谓词**（cycle / chain / tree / isolated / hub / leaf / acyclic），
//   词 → 谓词的映射由用户数据给：
//     { "轴": "络", "词": { "环": "cycle", "链": "chain", "树": "tree" } }
//   实体上写 `络:环` 就是"我声称自己是环"。插件不知道"环"是什么，只知道它映射到 cycle。
//
// 谓词只读结构：出入度、可达性。不改世界。

// 建图：出边 / 入边。指向不存在实体的边也算节点（那是悬空，归 ref_exists 管，这里不重复报）。
export function buildGraph(entities) {
  const out = new Map()
  const inn = new Map()
  const ensure = (id) => {
    if (!out.has(id)) out.set(id, new Set())
    if (!inn.has(id)) inn.set(id, new Set())
  }
  for (const e of entities) ensure(String(e.id))
  for (const e of entities) {
    const id = String(e.id)
    for (const l of e.links || []) {
      const to = String(l && (l.to !== undefined ? l.to : l[0]))
      ensure(to)
      out.get(id).add(to)
      inn.get(to).add(id)
    }
  }
  return { out, inn }
}

const reaches = (g, from, target, seen) => {
  if (from === target) return true
  if (seen.has(from)) return false
  seen.add(from)
  for (const n of g.out.get(from) || []) if (reaches(g, n, target, seen)) return true
  return false
}

export const onCycle = (id, g) => {
  for (const n of g.out.get(id) || []) if (reaches(g, n, id, new Set())) return true
  return false
}

const deg = (g, id) => ({
  out: (g.out.get(id) || new Set()).size,
  inn: (g.inn.get(id) || new Set()).size,
})

// 通用谓词：入参 (id, graph) → {ok, detail}。detail 只在不过关时说人话。
export const PREDICATES = {
  isolated: (id, g) => {
    const d = deg(g, id)
    return d.out === 0 && d.inn === 0
      ? { ok: true }
      : { ok: false, detail: `声称孤立，实际出 ${d.out} 入 ${d.inn}` }
  },
  leaf: (id, g) => {
    const d = deg(g, id)
    return d.out === 0
      ? { ok: true }
      : { ok: false, detail: `声称末端，实际还有 ${d.out} 条出边` }
  },
  hub: (id, g) => {
    const d = deg(g, id)
    return d.inn >= 2
      ? { ok: true }
      : { ok: false, detail: `声称被多方依赖，实际只有 ${d.inn} 条入边` }
  },
  chain: (id, g) => {
    const d = deg(g, id)
    if (d.out > 1 || d.inn > 1) return { ok: false, detail: `声称链式，实际出 ${d.out} 入 ${d.inn}（链上每点至多一连）` }
    if (onCycle(id, g)) return { ok: false, detail: '声称链式，实际在环上' }
    return { ok: true }
  },
  cycle: (id, g) => onCycle(id, g)
    ? { ok: true }
    : { ok: false, detail: '声称在环上，实际走不回自己' },
  acyclic: (id, g) => onCycle(id, g)
    ? { ok: false, detail: '声称无环，实际处在一个环上' }
    : { ok: true },
  tree: (id, g) => {
    const d = deg(g, id)
    if (d.inn > 1) return { ok: false, detail: `声称树，实际有 ${d.inn} 个父节点（树只能有一个父）` }
    if (onCycle(id, g)) return { ok: false, detail: '声称树，实际在环上' }
    return { ok: true }
  },
}

const PREDICATE_NAMES = Object.keys(PREDICATES)

// 解析用户给的映射：{"轴":"络","词":{"环":"cycle",…}}
// 谓词名不认识的词直接丢掉（不猜它的意思是哪个谓词）。
export function parseClaims(text) {
  let o = null
  try { o = JSON.parse(String(text || '')) } catch (error) { return null }
  if (!o || typeof o !== 'object') return null
  const axis = String(o.轴 || o.axis || '').trim()
  const table = o.词 || o.words
  if (!axis || !table || typeof table !== 'object') return null
  const map = new Map()
  for (const word of Object.keys(table)) {
    const p = String(table[word] || '').trim()
    if (!PREDICATES[p]) continue          // 不认识的谓词不认，避免"看起来在查其实没查"
    map.set(String(word).trim(), p)
  }
  if (!map.size) return null
  return { 轴: axis, 词: map }
}

// 检查：返回违反清单（只报"声称了但结构不符"，没声称的不查）。
export function checkClaims(entities, spec) {
  if (!spec) return { ok: true, checked: 0, violated: [] }
  const g = buildGraph(entities)
  const violated = []
  let checked = 0
  for (const e of entities) {
    const id = String(e.id)
    for (const raw of (e.tags || [])) {
      const t = String(raw).trim()
      const i = t.search(/[:：]/u)
      if (i <= 0) continue
      if (t.slice(0, i).trim() !== spec.轴) continue
      const word = t.slice(i + 1).trim()
      const p = spec.词.get(word)
      if (!p) continue
      checked += 1
      const r = PREDICATES[p](id, g)
      if (!r.ok) violated.push({ id, 声称: word, 谓词: p, detail: r.detail })
    }
  }
  return { ok: violated.length === 0, checked, violated }
}
