// 须知提炼 —— 从一个「熵很大」的实体里，自动生成给新人看的那一层
//
// 为什么要有（2026-12-15 工位7，用户的话）：
//   「我只是一个日损的世界，减信息熵是这个文明的特色。」
//   实测：子榜·工位7 上 298 条标签 / 32.4KB，其中 68% 是历史（回执、已填的坑、旧口径），
//   只有 31% 管现在。新人读全部会撑爆上下文（第一轮小助手实测卡在这里）。
//
// 【为什么必须自动，不能手抄】
//   本任曾手工拆过一份 `须知·工位7上任必读`（16 条 1.5KB）。
//   但手抄有个死结：熵每天都在长（交一次活就多一条 完-E），须知要跟着长，
//   而**没人会每天回去改那一份手抄件**。两份一旦分叉，新人读到的是旧的。
//   ⟹ 须知必须是**派生量**：熵变，须知跟着变。谁都不用来维护它。
//
// 它做什么（只读、不写世界）：
//   给一个实体，按「还有用没有」把标签分成两堆，把**现任那一堆**原样吐出来，
//   带条数、字节、每条原文（不截断——须知本来就该短）。
//   另外给一个 `标签数组`，调用方可以直接拿去 wire_update 到须知实体上。
//
// 它不做什么：不改世界、不删原件、不判断哪条规矩对不对。
//   分类逻辑与 sf_boardsweep 同源（同一个 类别表），只是输出形态不同：
//   扫板回答「多少是熵」，本工具回答「活的那层长什么样」。
//
// 2026-12-15 工位7 建。

export const needs = ['defaultDir', 'worldFor']

const 类别表 = [
  { 名: '已填的坑', 判: (t) => /^坑已填|^已修|^已填|^反例·.*已/.test(t) },
  { 名: '作废/撤回', 判: (t) => /^作废|^撤回|^自签|^误报/.test(t) },
  { 名: '历史回执', 判: (t) => /^(完-|领-|转-E|报·|帖·|读·|读:|日E|归档:)/.test(t) },
  { 名: '一次性实测', 判: (t) => /^(实测|测:|对拍|更正·\d|完-E)/.test(t) },
  { 名: '历史口径', 判: (t) => /^(口径·|判据·|\d{4}-\d{2}-\d{2})/.test(t) },
  { 名: '交接存档', 判: (t) => /^(交接|收尾·|板已瘦身|板瘦身)/.test(t) },
  { 名: '现任须知', 判: (t) => /^(上岗|入职|专业判断|专精|必读|工作流|报窗|派活|子代理|用人|分工|箱|队列|队规|链规矩|链方向|真原语|语言|吾语|库归|不可删|禁令)/.test(t) },
  { 名: '身份属性', 判: (t) => /^(专长域|常驻|工位|子榜|任务榜|名册|下属|包:|上岗包)/.test(t) },
  { 名: '历史决定', 判: (t) => /^决定·/.test(t) },
  { 名: '现任须知', 判: (t) => /^(WIP|AgentTeams|开关|什么是真需要重启|真需要重启|先学|做不了记账|上限结论|东风)/.test(t) },
]

const 像历史 = (s) => /(\d{4}-\d{2}-\d{2})|(^|·)已(修|填|做|删|改|验|结)|第[一二三四五六七八九十\d]+任|执行器|^测:/.test(s)
const 像现任 = (s) => /(只能|必须|不许|不得|应当|一律|规则|规矩|判据|口径|回执|上限|格式|默认|禁止|永不删除)/.test(s)

const 分类 = (t) => {
  const s = String(t || '')
  for (const c of 类别表) if (c.判(s)) return c.名
  if (像历史(s)) return '历史口径'
  if (像现任(s)) return '现任须知'
  return '其他'
}

// 现任层：给新人看的那一层。身份属性也带上（新人得知道自己在哪），其余历史一律不要。
const 进须知 = new Set(['现任须知', '身份属性'])

export function createFeature(host) {
  return {
    name: 'tiliang',
    version: 1,
    tools: [{
      name: 'sf_distill',
      description: '须知提炼（只读）：从一个熵很大的实体里，按「还有用没有」自动分出**现任那一层**，'
        + '原样吐出条数与全文，并给出可直接写进须知实体的 `标签数组`。'
        + '判据：须知是派生量——熵变它就变，不需要人手工维护那份手抄件。不写世界、不删原件。',
      parameters: {
        type: 'object',
        properties: {
          实体: { type: 'string', description: '源实体 id 或标签原文（通常是熵大的那个，如 子榜·工位7）' },
          字数上限: { type: 'number', description: '单条标签超过多少字就截断，默认 120；0 = 不截断' },
          要数组: { type: 'boolean', description: 'true = 额外给 summary 标签数组（可直接 wire_update 到须知实体）' },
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

        const 目标 = String(a.实体 || '')
        if (!目标) return { ok: false, error: '给 实体' }
        const e = 世界.list().find((x) => x && !x.removed && (x.id === 目标 || (Array.isArray(x.tags) && x.tags.includes(目标))))
        if (!e) return { ok: false, error: '找不到实体：' + 目标 }

        const 上限 = a.字数上限 === 0 ? 0 : (Number.isFinite(Number(a.字数上限)) ? Math.max(20, Math.trunc(Number(a.字数上限))) : 120)
        const tags = (Array.isArray(e.tags) ? e.tags : []).map(String)
        const 活 = []
        let 活字节 = 0
        let 总字节 = 0
        for (const t of tags) {
          总字节 += Buffer.byteLength(t, 'utf8')
          if (!进须知.has(分类(t))) continue
          活字节 += Buffer.byteLength(t, 'utf8')
          活.push(上限 && t.length > 上限 ? t.slice(0, 上限) + '…' : t)
        }

        const 摘要 = { 源实体: e.id, 生成时间: new Date().toISOString(), 条数: 活.length, 活字节, 总字节 }
        return {
          ok: true,
          ...摘要,
          压缩比: Number((活字节 / Math.max(1, 总字节) * 100).toFixed(1)) + '%',
          须知: 活,
          ...(a.要数组 === true ? { 标签数组: ['须知', '自动生成·' + 摘要.生成时间.slice(0, 10), '源:' + e.id, ...活] } : {}),
          用法: '把 标签数组 wire_update 到一个 须知·<源> 实体上，再把那条实体连到路径。'
            + '熵变了就重跑一次本工具——这就是它存在的理由：**别手工维护手抄件**。',
          纪律: '只分离，不删原件（删 = 改写证据）。历史上那 68% 原地留着，谁要查历史就去查原实体。',
        }
      },
    }],
  }
}
