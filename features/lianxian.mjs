// 连线候选 —— 找出「该连但没连」的知识，并给出建议的链
//
// 为什么要有（2026-12-15 工位7，用户的话）：
//   「明明有各种各样的前辈踩出来的高级经验放在那里，却从来不知道。」
//   实测：世界 1419 实体 / 581 链，其中 924 个零度；section（知识段）680+ 个，
//   而知识边只有 247 条 ref。⟹ 绝大多数知识段是孤岛。
//   用户提出「线条也许就是整理知识的关键」——对，但没人做过连线的**批量拣选**：
//   手工连一条链是可以的（本任连了一条 8 站的「路径·工位7上岗」），
//   917 个孤岛手工连不可能。本工具补的是「挑哪些值得连」这一步。
//
// 它做什么（只读，不改世界）：
//   1 找孤岛：度=0 的实体，按类型分开（assistant-* 本来就不该有链，先剔掉）
//   2 给候选对：对每个孤岛，找**同主题**（共享标签）的非孤岛实体，按共享标签数排序
//      —— 这是「ref」链的候选：这块知识提到了谁，或者谁提到了它。
//   3 给路径候选：同 `出自:` 同一份 md 的 section，按标题顺序能串成 succeeds 链
//      —— 这是「下一步」的候选：同一份文档里，上一节接下一节。
//
// 它不做什么：不替人判「该连不该连」、不改世界、不建链。
//   输出是**待拣选清单**，人（或下一个 agent）看着连。
//
// 输出只回结论（id + 共享标签 + 建议 kind），不回正文。
//
// 2026-12-15 工位7 建。

export const needs = ['defaultDir', 'worldFor']

const 取标签 = (t, 前缀) => (String(t || '').startsWith(前缀) ? String(t).slice(前缀.length) : '')

// 不算「该连而没连」的标签：身份、坞、格、状态这类本来就不承担知识边
const 非知识标签 = new Set([
  '助手', '助手位', '坞', '区·固定', '可点赞', '功能', '子功能', '工具',
])
const 非知识前缀 = ['assistant-', 'f2-', '格偏-', '代种-', 'section-', '待办·', '碑·', '帖·', '意·', '完-E', '领-E', '任务-', '归档:']

const 该连吗 = (e) => {
  const id = String(e.id || '')
  for (const p of 非知识前缀) if (id.startsWith(p) && p !== 'section-') return false
  const tags = Array.isArray(e.tags) ? e.tags : []
  // 有标签但一条实质内容都没有的，先不碰
  const 实 = tags.filter((t) => !非知识标签.has(String(t)) && !String(t).startsWith('出自:'))
  return 实.length > 0
}

export function createFeature(host) {
  return {
    name: 'lianxian',
    version: 1,
    tools: [{
      name: 'sf_linkcand',
      description: '连线候选（只读）：找出世界里度=0 的知识实体（孤岛），为每个找**同主题**的非孤岛实体做 ref 链候选；'
        + '同 `出自:` 同一份 md 的 section 另有 succeeds 链候选（上一节接下一节）。'
        + '只给待拣选清单，不建链、不改世界。用途＝把「该连但没连」从 900 个缩到能人工拣选的几十对。',
      parameters: {
        type: 'object',
        properties: {
          上限: { type: 'number', description: '每个孤岛最多给几个候选，默认 3' },
          只看知识段: { type: 'boolean', description: 'true = 只看 id 以 section- 开头的（知识段），默认 false 全部' },
          抽样: { type: 'number', description: '最多检查多少个孤岛，默认 60（世界大，全扫慢）' },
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
        if (!世界 || typeof 世界.list !== 'function') {
          return { ok: false, error: '拿不到世界：host.defaultDir()/worldFor() 不可用', dir }
        }
        const 上限 = Math.max(1, Math.min(10, Math.trunc(Number(a.上限) || 3)))
        const 抽样 = Math.max(1, Math.min(400, Math.trunc(Number(a.抽样) || 60)))

        const 全 = 世界.list().filter((e) => e && !e.removed)
        // 度：出链 + 入链。links 可能是对象数组
        const 度 = new Map()
        const bump = (id) => 度.set(id, (度.get(id) || 0) + 1)
        for (const e of 全) {
          const ls = Array.isArray(e.links) ? e.links : []
          for (const l of ls) {
            const from = l.from !== undefined ? l.from : e.id
            const to = l.to
            if (from !== undefined) bump(String(from))
            if (to !== undefined) bump(String(to))
          }
        }

        const 标签集 = (e) => new Set((Array.isArray(e.tags) ? e.tags : []).map(String))
        const 孤岛 = []
        const 非孤岛 = []
        for (const e of 全) {
          if (!该连吗(e)) continue
          if (a.只看知识段 === true && !String(e.id).startsWith('section-')) continue
          const d = 度.get(String(e.id)) || 0
          if (d === 0) 孤岛.push(e)
          else 非孤岛.push({ e, d, 标签: 标签集(e) })
        }

        // 候选：孤岛 × 非孤岛，按共享标签数排
        const 清单 = []
        let 检查数 = 0
        for (const g of 孤岛) {
          if (检查数 >= 抽样) break
          检查数 += 1
          const G = 标签集(g)
          const 候 = []
          for (const n of 非孤岛) {
            let 共 = 0
            const 共有 = []
            for (const t of G) {
              if (n.标签.has(t) && !非知识标签.has(t) && !String(t).startsWith('出自:')) { 共 += 1; 共有.push(t) }
            }
            if (共 > 0) 候.push({ to: n.e.id, 度: n.d, 共, 共有标签: 共有.slice(0, 3) })
          }
          候.sort((x, y) => y.共 - x.共 || y.度 - x.度)
          if (候.length) {
            清单.push({
              id: g.id,
              该连的: 候.slice(0, 上限),
              建议kind: 'ref',
              依据: '共享标签（同主题）——不是同一件事，是「这块知识提到了这个主题」',
            })
          }
        }
        清单.sort((x, y) => (y.该连的[0].共 - x.该连的[0].共))

        // 路径候选：同 出自: 同一份 md 的孤立 section，按 id 顺序串成 succeeds
        const 按文件 = new Map()
        for (const g of 孤岛) {
          const tags = Array.isArray(g.tags) ? g.tags : []
          const 出自 = tags.find((t) => String(t).startsWith('出自:') && String(t).endsWith('.md'))
          if (!出自) continue
          const k = 取标签(出自, '出自:')
          if (!按文件.has(k)) 按文件.set(k, [])
          按文件.get(k).push(String(g.id))
        }
        const 路径候选 = [...按文件.entries()]
          .filter(([, v]) => v.length >= 2)
          .map(([文件, ids]) => ({ 文件, 孤立节数: ids.length, 建议: '按文档内节顺序连 succeeds', 样本: ids.slice(0, 4) }))
          .slice(0, 10)

        return {
          ok: true,
          dir,
          实体总数: 全.length,
          孤岛数: 孤岛.length,
          非孤岛可用: 非孤岛.length,
          检查了: 检查数,
          有候选的: 清单.length,
          连线清单: 清单.slice(0, 30),
          路径候选,
          怎么用: '看 该连的 → 判「这两块真有关系吗」→ 是就 wire_link {links:[{from,to,kind}], 依据:"..."}；'
            + '判不了就别连——假边比没边更坏（世界自己的规矩）。',
          纪律: '本工具不建链。只把 900 个孤岛缩成能人工拣选的几十对；连不连、连什么 kind，要人判。',
        }
      },
    }],
  }
}
