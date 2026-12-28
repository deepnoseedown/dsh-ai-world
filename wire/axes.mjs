// 语义坐标系（机制层）——**不内置任何词表**：轴名与取值一律从用户数据读。
//
// ⚠️ 临时实现：等宿主记忆图接入后，坐标与聚类应由它原生提供（它自带多维坐标、
//   并按距离自动连邻居）。现在世界还没接，所以这里先用「标签标轴 + 代码算格」顶上；
//   接上之后这个文件应当整体退场。
//
// 【为什么一个字表都不写死】轴名与取值属于用户自己的知识体系，不属于插件。
//   写死在插件里 = 把别人的私域词表随插件分发出去。
//   所以这里只提供**机制**：认「轴:值」形制、算格子、数空格。
//   词表由调用方从**用户数据**读入（见 parseVocabulary），插件包里不留一个词。
//
// 数据形制（每行一个轴）：
//   轴名：值1 值2 值3
//   轴名：值1 值2
//   全角/半角冒号都认。注释行以 # 开头。
//
// 由此得到的三件东西：
//   ① axesOf(e, vocab) —— 从 tags 里读出这条知识的坐标（不在词表里的值一律不认）
//   ② matrix(es, vocab) —— 填格情况；**空格子 = 盲区**（"你缺哪一类"的可数形式）
//   ③ groupByCell(es, vocab) —— 布局用：格子→成员，顺序由词表声明序定（与输入顺序无关）

// 解析词表文本。没有内容就返回 null（调用方据此退回目录分组）。
export function parseVocabulary(text) {
  const 轴 = new Map()
  const src = String(text || '').trim()
  // 两种写法都认：纯文本「轴：值 值」，或 JSON {"轴":{"轴名":["值",…]}}
  if (src.startsWith('{')) {
    try {
      const o = JSON.parse(src)
      const table = (o && (o.轴 || o.axes)) || null
      if (table && typeof table === 'object') {
        for (const name of Object.keys(table)) {
          const vals = (Array.isArray(table[name]) ? table[name] : []).map((v) => String(v).trim()).filter(Boolean)
          if (name && vals.length) 轴.set(String(name).trim(), [...new Set(vals)])
        }
      }
    } catch (error) { /* 坏 JSON 当作没有词表 */ }
    if (!轴.size) return null
    return { 轴, 顺序: [...轴.keys()] }
  }
  for (const raw of src.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const m = line.match(/^([^:：]{1,12})\s*[:：]\s*(.+)$/u)
    if (!m) continue
    const name = m[1].trim()
    const values = m[2].split(/[\s,，、]+/u).map((s) => s.trim()).filter(Boolean)
    if (!name || !values.length) continue
    if (!轴.has(name)) 轴.set(name, [])
    for (const v of values) if (!轴.get(name).includes(v)) 轴.get(name).push(v)
  }
  if (!轴.size) return null
  return { 轴, 顺序: [...轴.keys()] }
}

// 词表是否可用
export const hasVocab = (v) => !!(v && v.轴 && v.轴.size)

// 坐标从**坐标表**读，不从正文读。
// 【寻址告警】2026-12-11 ju-ce 逼问出来的两条「看不见的错」，在这里改成看得见（但不阻断）：
//   ①同一段同时有 id 键和段名键、且内容不同 ⟹ id 键静默胜出。以前没人知道，按段名键统计的数会系统性偏移。
//   ②没有 id 键、靠标签命中 ⟹ 命中哪条只看标签排列（第一个命中的就 break），实体可能被"借"到别人的格。
//   都不拦写入（表里有 26 处旧冲突，一拦就整批落不了盘），只把账记在这里，让回执点名。
export const 寻址告警 = { 冲突: [], 段名寻址: [], 重置() { this.冲突 = []; this.段名寻址 = [] } }

// 坐标表形制：{ "标签原文或实体id": ["轴:值", …], … }（用户数据，见 _坐标.json）
// 【为什么放外面】轴名本身可能属于用户私域词汇；写进知识正文等于把词表混进语料，
//   extract 也就被迫认识它。分开放：正文只讲知识，坐标另存一张表。
export function axesOf(e, vocab, coords) {
  const out = {}
  if (!hasVocab(vocab) || !coords) return out
  const tags = (e && e.tags) || []
  // 寻址：先按实体 id，再按任一标签原文（和 wire_link / wire_source 同一套寻址口径）
  let list = null
  const id键 = String((e && e.id) || '')
  let 经标签 = null
  let 冲突键 = null
  const byId = coords[String((e && e.id) || '')]
  if (Array.isArray(byId)) list = byId
  if (!list) {
    for (const t of tags) {
      const hit = coords[String(t)]
      if (Array.isArray(hit)) { list = hit; 经标签 = String(t); break }
    }
  }
  // id 命中了也别急着走：看看标签键是不是另有说法（内容不同才算冲突）
  if (Array.isArray(byId)) {
    const 甲 = byId.map((x) => String(x).trim()).join('\u0000')
    for (const t of tags) {
      const hit = coords[String(t)]
      if (!Array.isArray(hit)) continue
      if (hit.map((x) => String(x).trim()).join('\u0000') !== 甲) { 冲突键 = String(t); break }
    }
  }
  if (id键) {
    if (冲突键 && 寻址告警.冲突.length < 200) 寻址告警.冲突.push({ id: id键, 被忽略的键: 冲突键 })
    else if (经标签 && 寻址告警.段名寻址.length < 200) 寻址告警.段名寻址.push({ id: id键, 命中标签: 经标签 })
  }
  if (!list) return out
  for (const raw of list) {
    const t = String(raw).trim()
    const i = t.search(/[:：]/u)
    if (i <= 0) continue
    const name = t.slice(0, i).trim()
    const value = t.slice(i + 1).trim()
    if (!name || !value) continue
    const allowed = vocab.轴.get(name)
    if (!allowed) continue
    const top = value.split('/')[0].trim()
    if (!allowed.includes(top)) continue
    if (!out[name]) out[name] = value
  }
  return out
}

// 格子键：所有轴按词表声明序拼；缺轴用 '?'。
// 没有任何轴 → null（进杂项环）。
export function cellKey(axes, vocab) {
  if (!hasVocab(vocab)) return null
  const parts = []
  let any = false
  for (const name of vocab.顺序) {
    const v = axes && axes[name]
    if (v) any = true
    parts.push(v || '?')
  }
  return any ? parts.join('/') : null
}

export function allCells(vocab) {
  if (!hasVocab(vocab)) return []
  let rows = ['']
  for (const name of vocab.顺序) {
    const next = []
    for (const prefix of rows) for (const v of vocab.轴.get(name)) next.push(prefix ? prefix + '/' + v : v)
    rows = next
  }
  return rows
}

// 数矩阵：占几格、空几格、多少条进不去。
// 【只出结论】不回实体清单 —— 大世界逐条列会撑爆上下文。
// 【固定区：唯一实现】2026-12-11：这条规则原来在 axes.mjs 与 semantic-layout.mjs 各有一份拷贝
//   （参数不同步、注释重复）。收到这里，两处共用。判据依次是：
//     ① 地台不算（它是视觉件，不是知识）② 打了 `区·固定`（设施带/墓园区，落盘后唯一可靠的标记）
//     ③ 来源文件名是碑/墓园 ④ id 前缀是设施 ⑤ 标签是碑的七段名（碑段在落盘后没有 file，只能靠这个）
export const 固定区文件 = /(^|\/)(墓园·历代助手\.md|碑·[^/]*\.md)$/
export const 碑段标签 = new Set(['碑称', '注', '在位', '历事', '未竟', '故事', '终语', '七段'])
export const 是固定区 = (e) => {
  if (!e) return false
  if (String(e.type) === 'plate') return true
  if ((Array.isArray(e.tags) ? e.tags : []).includes('区·固定')) return true
  if (固定区文件.test(String(e.file || ''))) return true
  if (/^(plugin-|功能·|助手·|待办·|stele-)/.test(String(e.id))) return true
  return (Array.isArray(e.tags) ? e.tags : []).some((t) => 碑段标签.has(String(t)))
}

export function matrix(entities, vocab, coords) {
  const rows = Array.isArray(entities) ? entities : []
  const count = new Map()
  const byCell = new Map()
  let 缺轴 = 0
  let 固定区数 = 0
  for (const e of rows) {
    if (是固定区(e)) { 固定区数 += 1; continue }
    const k = cellKey(axesOf(e, vocab, coords), vocab)
    if (!k) { 缺轴 += 1; continue }
    count.set(k, (count.get(k) || 0) + 1)
    if (!byCell.has(k)) byCell.set(k, [])
    if (byCell.get(k).length < 5) byCell.get(k).push(String(e.id || ''))
  }
  const 全部 = allCells(vocab)
  const 有 = [...count.keys()].sort()
  const 空格 = 全部.filter((k) => !count.has(k))
  const 半格 = 有.filter((k) => k.includes('?'))
  return {
    词表: hasVocab(vocab) ? vocab.顺序 : [],
    实体: rows.length,
    格子总数: 全部.length,
    占用格子: 有.length,
    空格子: 空格.length,
    盲区: 空格.slice(0, 24),
    盲区总数: 空格.length,
    半格,
    进不了格子: 缺轴,
    ...(固定区数 ? { 固定区不参与格: 固定区数 } : {}),
    最密的格子: [...count].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, n]) => ({ 格: k, 数: n })),
    样本: Object.fromEntries([...byCell].slice(0, 3)),
  }
}

// 布局用：格子 → 成员。顺序按词表声明序（与输入顺序无关）。
export function groupByCell(entities, vocab, coords) {
  const rows = Array.isArray(entities) ? entities : []
  const groups = new Map()
  const 杂项 = []
  for (const e of rows) {
    const k = cellKey(axesOf(e, vocab, coords), vocab)
    if (!k) { 杂项.push(e); continue }
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k).push(e)
  }
  const 序 = (k) => {
    const parts = k.split('/')
    let n = 0
    for (let i = 0; i < parts.length; i++) {
      const list = vocab.轴.get(vocab.顺序[i]) || []
      const idx = list.indexOf(parts[i])
      n = n * 1000 + (idx >= 0 ? idx : 999)
    }
    return n
  }
  return {
    格子: [...groups.keys()].sort((a, b) => 序(a) - 序(b)).map((k) => ({ 格: k, list: groups.get(k) })),
    杂项,
  }
}
