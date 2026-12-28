// 链体检 —— 检查世界里的链有没有依据、属于哪一级、哪里有断头
//
// 为什么要有（2026-12-15 工位7，意见箱 E580750 连线三缺陷）：
//   缺陷一：小助手顺 succeeds 走到头**静默停**，不报断链，以为走完了。
//   缺陷二：ref 与 succeeds 的回执长得一样，不知道 ref 不是下一步。
//   缺陷三：链边不带可信度——实测过的和按标签相似推出来的，走的人分不清。
//   本任亲眼见过旧账：「按标签相似推出来的连线 6 对全是场块只靠标签重合，无锚不写」
//   ⟹ 没有可信度分级的链，会把人带到假路上。
//
// 它做什么（只读）：
//   1 给一条链（或从某个起点开始的路径）逐边标出可信度：
//      甲级·实测 = 依据里带实测数或命令
//      乙级·明文 = 依据里带锚串/文件行号/文档名
//      丙级·推断 = 只有标签重合或没有依据
//   2 **报断头**：路径走到某实体时，该实体没有任何 succeeds 出链，
//      但它也不像终点（归宿、坞、工具箱、碑这类才算终点）——报「断在这里」。
//   3 报 ref 与 succeeds 的混淆：一个实体同时有这两种出链，提醒走的人别把 ref 当下一步。
//
// 它不做什么：不建链、不改链、不判某条链对不对。只把「这条链能不能信」显出来。
//
// 2026-12-15 工位7 建。

export const needs = ['defaultDir', 'worldFor']

const 取依据 = (e, toId) => {
  // 链依据落在 from 实体的 `链·<to短id>·<依据>` 标签上（世界既有约定）
  const short = String(toId || '').replace(/^section-/, '').slice(0, 12)
  const tags = Array.isArray(e && e.tags) ? e.tags.map(String) : []
  const 命中 = tags.filter((t) => t.startsWith('链·') && t.includes(short))
  if (!命中.length) return ''
  // 2026-12-15 修：同一对实体可以有多条依据（旧的一次、补实测一次）。
  //   原来取第一个，永远读到最早那条旧的 ⟹ 补了甲级依据仍判丙（实测发现：
  //   功能·saoban 上有两条链·功能·tiliang·…，第一条是无实测的文字说明）。
  //   ⟹ 取**最可信**的一条：先按甲/乙/丙排序，同级取最后写入的。
  const 权 = (t) => (/甲[级·:：]|实测/.test(t) ? 3 : /乙[级·:：]|锚|\.md|:\d+/.test(t) ? 2 : 1)
  let 最好 = 命中[0]
  for (const t of 命中) if (权(t) >= 权(最好)) 最好 = t
  return 最好
}

const 分级 = (依据) => {
  if (!依据) return { 级: '丙', 名: '推断', 理由: '无依据' }
  const s = String(依据)
  // 2026-12-15 修：世界实际写法是「甲·实测」「乙·明文」，不是「甲级·实测」。
  //   原正则只认「甲级」导致 9 条已标甲级的边仍被判成丙（实测：升级后分布不变，就是这个原因）。
  if (/^甲[级·:：]|甲级|实测|得\s*\d+层|可达\s*\d+|跑过|wu_run|wire_compute/.test(s)) return { 级: '甲', 名: '实测', 理由: '依据带实测数或命令' }
  if (/^乙[级·:：]|乙级|锚|\.md|\.mjs|\.wu|:\d+|行号|L\d+/.test(s)) return { 级: '乙', 名: '明文', 理由: '依据带锚串或文件位置' }
  return { 级: '丙', 名: '推断', 理由: '依据无实证成分' }
}

// 这些算「正常的终点」：走到这里停下不算断头
// 【2026-12-16 工位7】两处改动，都由实测逼出来：
//   ① 加 `待办·` —— 层七待办本身就是路的尽头，它没有 succeeds 出链是对的，
//      旧白名单里没有它，于是永远报 1 处断头（实测：分层图起点，断头恒为那条待办）。
//   ② 加 `终点` 标签口子 —— 与其每遇到新一类终点就往这张表加一个前缀（补丁越补越长），
//      不如让实体自己声明：任何实体打上 `终点` 标签，就不再算断头。
//      判据：声明是实体自己的事，前缀是猜；表永远补不全，声明一次就够。
const 终点类 = (id, tags) => {
  const s = String(id)
  const t = Array.isArray(tags) ? tags.map(String) : []
  if (t.includes('终点')) return true
  return /^(坞|plugin-|碑·|墓园|功能·|工具箱·|路径·|须知·|规矩·|待办·)/.test(s)
    || t.includes('按可点赞') || t.includes('碑') || t.includes('墓园') || t.includes('坞')
}

export function createFeature(host) {
  return {
    name: 'lianjian',
    version: 1,
    tools: [{
      name: 'sf_chaincheck',
      description: '链体检（只读）：给一条链路逐边标可信度（甲·实测／乙·明文／丙·推断），'
        + '并报**断头**（该继续却没有 succeeds 出链）与 **ref/succeeds 混淆**（同一实体两种出链并存）。'
        + '用途＝让走路径的人知道哪几段能信、哪里走断了。不建链不改链。',
      parameters: {
        type: 'object',
        properties: {
          起点: { type: 'string', description: '从哪个实体开始查（通常给 路径·xxx）' },
          深度: { type: 'number', description: '最多跟几层，默认 12' },
          只看问题: { type: 'boolean', description: 'true = 只报断头与混淆，不列正常的边' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      execute(args) {
        const a = args || {}
        let dir = ''
        let 世界 = null
        try {
          dir = String((host && typeof host.defaultDir === 'function' && host.defaultDir()) || '')
          世界 = dir && host && typeof host.worldFor === 'function' ? host.worldFor(dir) : null
        } catch (error) { /* 下面统一报 */ }
        if (!世界 || typeof 世界.list !== 'function') return { ok: false, error: '拿不到世界', dir }

        const 全 = 世界.list().filter((e) => e && !e.removed)
        const 索引 = new Map(全.map((e) => [String(e.id), e]))
        const 起 = String(a.起点 || '')
        if (!起) return { ok: false, error: '给 起点' }
        if (!索引.has(起)) return { ok: false, error: '找不到实体：' + 起 }
        const 深度 = Math.max(1, Math.min(30, Math.trunc(Number(a.深度) || 12)))

        // 出链索引：from -> [{to, kind}]
        const 出 = new Map()
        for (const e of 全) {
          const ls = Array.isArray(e.links) ? e.links : []
          for (const l of ls) {
            const from = String(l.from !== undefined ? l.from : e.id)
            if (!出.has(from)) 出.set(from, [])
            出.get(from).push({ to: String(l.to), kind: String(l.kind || '') })
          }
        }

        const 边 = []
        const 断头 = []
        const 混淆 = []
        const 见过 = new Set()
        let 层 = [起]
        let 层数 = 0
        while (层.length && 层数 < 深度) {
          const 下 = []
          for (const id of 层) {
            if (见过.has(id)) continue
            见过.add(id)
            const ls = 出.get(id) || []
            const suc = ls.filter((l) => l.kind === 'succeeds')
            const ref = ls.filter((l) => l.kind === 'ref')
            if (suc.length && ref.length) {
              // 【E891380 2026-12-16 工位7】原来只报「两种并存」，不告诉人怎么修 ⟹ 报了也白报。
              //   现在给**具体该改哪条**：ref 那一侧列出来，建议改成「我对它的补充」而非「下一步」。
              //   判据：succeeds 是路（有序单线），ref 是引用（松散多向）。同一实体上两者并存时，
              //   走路径的人会把 ref 也当下一步 ⟹ 要么把 ref 降成标签、要么改挂到索引实体上。
              //   **本工具不自动改**：删哪条边要人判（假边和真边长得一样）。
              混淆.push({
                实体: id,
                succeeds: suc.length,
                ref: ref.length,
                该处理的ref: ref.map((l) => l.to).slice(0, 6),
                修法: '把 该处理的ref 里那些从本实体指向的 ref 改成 succeeds（如果真是下一步），'
                  + '或改挂到索引实体（如果只是引用），或直接删掉（如果没用）——三选一，别让它留在这里',
              })
            }
            const 源 = 索引.get(id)
            for (const l of ls) {
              const 依tag = 取依据(源, l.to)
              const 级 = 分级(依tag)
              边.push({ from: id, to: l.to, kind: l.kind, 可信度: 级.级 + '级·' + 级.名, 依据: 依tag ? String(依tag).slice(0, 60) : '' })
              if (l.kind === 'succeeds') 下.push(l.to)
            }
            // 断头判定：没有任何 succeeds 出链，且不像终点
            if (!suc.length) {
              const t = 索引.get(id)
              if (t && !终点类(id, t.tags)) 断头.push({ 实体: id, 理由: '没有 succeeds 出链，但也不像终点（会静默停）' })
            }
          }
          层 = [...new Set(下)]
          层数 += 1
        }

        const 合 = 边.filter((x) => x.可信度.startsWith('甲')).length
        const 乙 = 边.filter((x) => x.可信度.startsWith('乙')).length
        const 丙 = 边.filter((x) => x.可信度.startsWith('丙')).length
        return {
          ok: true,
          起点: 起,
          跟到第几层: 层数,
          可达实体: 见过.size,
          边数: 边.length,
          可信度分布: { 甲实测: 合, 乙明文: 乙, 丙推断: 丙 },
          断头,
          混淆,
          ...(a.只看问题 === true ? {} : { 边: 边.slice(0, 40) }),
          判读: (断头.length || 混淆.length)
            ? '有问题：断头 ' + 断头.length + ' 处（走到那里会静默停），混淆 ' + 混淆.length + ' 处（ref 与 succeeds 并存）。'
            : '没有断头也没有混淆。',
          口径: '可信度按 from 实体上的 `链·<to短id>·<依据>` 标签分级：带实测数=甲，带锚串/文件行号=乙，'
            + '无依据或只有标签重合=丙。本工具只读，不建链不改链。',
        }
      },
    }],
  }
}
