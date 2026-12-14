export const needs = ['moduleUrl','defaultDir','worldFor','readAxisVocab','readAxisCoords']

import { readFileSync, writeFileSync, readdirSync } from 'node:fs'

// 【BOM 必须剥】写这些数据文件的常常不是我们：PowerShell 的 Set-Content -Encoding UTF8、
//   某些编辑器，都会在开头塞 U+FEFF。Node 读 utf8 **不会**替你去掉它，于是 JSON.parse 直接抛，
//   而抛出来的错被上层当成"文件坏了" —— 世界因此丧失自愈能力（2026-12-10 实测：
//   `_主题待补.json` 带 BOM ⟹ wire_ask 永远记不下"没撞上的词"，词表永远学不会新词）。
//   同一个病当天在 safety.mjs 的免疫基线也犯过一次。凡是本插件读自己写的数据文件，都该走这里。
function readJsonSafe(file) {
  const t = readFileSync(file, 'utf8')
  return JSON.parse(t.charCodeAt(0) === 0xFEFF ? t.slice(1) : t)
}

// 【世界必须能念正文】2026-12-11 用户的话："傻瓜才会去把文档存到世界之外，做成 markdown ——
//   谁会去读啊？谁会知道有这么一个东西呀？"  这是架构上的洞，不是文风问题：
//   **实体只存标题与坐标，正文全在 md 里**，所以 wire_ask 只能回名字，回不出内容。
//   补法：打中一条实体时，反查它的源 md，把它那一段的「髓」念出来（没有髓就取第一句）。
//   带 30 秒缓存：同一目录不会每次全盘重读（626 KB 级别的读盘不能摊在每次提问上）。
const _一句缓存 = new Map()
function 一句表(dir) {
  const now = Date.now()
  const hit = _一句缓存.get(dir)
  if (hit && now - hit.at < 30000) return hit.by
  const by = new Map()
  // 【同名标题必须认输】实测 2026-12-11：`## 边界` 在 3 份 md 里都有，Map 后写覆盖前写，
  //   于是三条不同的边界段返回同一段正文（都显示成《省token》那条）。宁可空着，也不说谎。
  const 重 = new Set()
  try {
    for (const f of readdirSync(dir)) {
      if (!/\.(md|txt)$/i.test(f)) continue
      let t = ''
      try { t = readFileSync(join(dir, f), 'utf8') } catch (error) { continue }
      t = t.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
      for (const m of t.matchAll(/^##\s+(.+)$\n([\s\S]*?)(?=^##\s+|(?![\s\S]))/gm)) {
        const 题 = m[1].trim()
        if (!题) continue
        const 体 = m[2]
        const 髓 = (体.match(/^髓[：:]\s*(.+)$/m) || [])[1]
        const 首 = (体.match(/^[^\s#>|].{6,}$/m) || [])[0]
        const 值 = String(髓 || 首 || '').trim().slice(0, 90)
        if (by.has(题) && by.get(题) !== 值) 重.add(题)
        by.set(题, 值)
      }
    }
  } catch (error) { /* 读不到就不给，不挡检索 */ }
  const 结果 = { by, 重 }
  _一句缓存.set(dir, { at: now, by: 结果 })
  return 结果
}
import { join } from 'node:path'

// 洞察类子功能：拓扑 + 一句话检索。描述很长，常驻最费 token。
// 代码由脚本从 index.js 备份抽取；mods.axes 原样保留（局部变量也叫 axes，不能改名）。
export async function createFeature(host) {
  const mods = { axes: await import(host.moduleUrl('axes.mjs')) }
  return {
    name: 'insight',
    version: 1,
    tools: [
    // ---- wire_topology ----
    {
    name: 'wire_topology',
    description:
      'Read the semantic link layer (pure read). With `id`: which region contains it, what it contains, the '
      + 'supports chain and its depth, dangling outgoing links. Without `id`: every derived region (a grid cell '
      + 'IS a region — derived from _坐标.json, no schema change, no declaration needed) plus a census of link '
      + 'kinds. Convention: contains(区域→成员) / supports(谁撑谁) / adjacent(相邻) / ref(引用)。',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: 'Directory whose world to read. Defaults to the workspace.' },
        id: { type: 'string', description: '只看这一个实体；不给则只回链种类统计' },
      },
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args) {
      const a = args || {}
      let dir = String(a.dir || '').trim()
      if (!dir) dir = host.defaultDir()
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }
      let mods = null
      try { mods = { world: await import(host.moduleUrl('world.mjs')) } } catch (error) {
        return { ok: false, error: 'wire modules failed to load: ' + ((error && error.message) || error) }
      }
      const world = host.worldFor(dir, mods)
      const snap = world.replayTo(world.worldVersion())
      if (!snap.ok) return { ok: false, dir, ...snap }
      const byId = new Map(snap.entities.map((e) => [String(e.id), e]))
      const out = new Map()
      const inc = new Map()
      const census = {}
      let total = 0
      for (const e of snap.entities) {
        const id = String(e.id)
        for (const l of (e.links || [])) {
          const to = String(l.to ?? l[0])
          const kind = String(l.kind ?? 'ref')
          census[kind] = (census[kind] || 0) + 1
          total += 1
          if (!out.has(id)) out.set(id, [])
          out.get(id).push({ to, kind, 存在: byId.has(to) })
          if (!inc.has(to)) inc.set(to, [])
          inc.get(to).push({ from: id, kind })
        }
      }
      const res = { ok: true, dir, 实体: snap.entities.length, 链: total, 链种类统计: census }
      if (a.id) {
        const id = String(a.id)
        const o = out.get(id) || []
        const i = inc.get(id) || []
        res.查 = id
        res.存在 = byId.has(id)
        res.归属区域 = i.filter((x) => x.kind === 'contains').map((x) => x.from)
        res.成员 = o.filter((x) => x.kind === 'contains').map((x) => x.to)
        res.支撑 = {
          撑我的: i.filter((x) => x.kind === 'supports').map((x) => x.from),
          我撑的: o.filter((x) => x.kind === 'supports').map((x) => x.to),
        }
        res.相邻 = o.filter((x) => x.kind === 'adjacent').map((x) => x.to)
        res.悬空出链 = o.filter((x) => !x.存在).map((x) => x.to)
        const chain = [id]
        let cur = id
        for (let d = 0; d < 8; d += 1) {
          const nxt = (out.get(cur) || []).filter((x) => x.kind === 'supports').map((x) => x.to)[0]
          if (!nxt || chain.includes(nxt)) break
          chain.push(nxt)
          cur = nxt
        }
        res.支撑链 = chain
        res.支撑深度 = chain.length - 1
      } else {        // 区域从格位派生：同格即同区（_坐标.json 现成），不新增 schema，也不要人写声明。
        try {
          const ax = await import(host.moduleUrl('axes.mjs'))
          const vocab = host.readAxisVocab(dir, ax.parseVocabulary)
          const coords = host.readAxisCoords(dir)
          const g = ax.groupByCell(snap.entities, vocab, coords)
          res.区域数 = g.格子.length
          res.区域 = g.格子.map((c) => ({ 格: c.格, 成员数: c.list.length, 成员: c.list.map((e) => String(e.id)) }))
          res.杂项 = g.杂项.length
          res.杂项名单 = g.杂项.slice(0, 40).map((e) => ({ id: String(e.id), type: e.type, 标签: (e.tags || []).slice(0, 3) }))
          // 盲区信号：只看"有没有"是看不见的（70 格全满时盲区=0）；要连"够不够厚"一起看。
          const sizes = res.区域.map((r) => r.成员数)
          const hist = {}
          for (const n of sizes) hist[n] = (hist[n] || 0) + 1
          const minN = sizes.length ? Math.min(...sizes) : 0
          res.厚度分布 = hist
          res.最薄 = minN
          res.最薄的格 = res.区域.filter((r) => r.成员数 === minN).map((r) => r.格)
          res.盲区说明 = minN <= 2
            ? '最薄的格只有 ' + minN + ' 条：不是"缺这一类"，是"这一类只有名单没有结构"'
            : '最薄 ' + minN + ' 条'
          if (res.区域.length) res.说明 = '区域 = 格位（同格即同区），由 _坐标.json 派生'
        } catch (error) {
          // 派生失败必须显式拒绝：ok:true + 空区域会被读成「世界没有格位」，把代码坏静默成数据空。
          res.ok = false
          res.区域 = []
          res.区域说明 = '格位派生失败：' + ((error && error.message) || error)
        }
      }
      return res
    },
  },
    // ---- wire_ask ----
    {
    name: 'wire_ask',
    description:
      'Ask the world a sentence (pure read). It maps your words to topics via `<dir>/_主题.json`, finds entities '
      + 'whose tags match those topics, and returns them with their cell plus one hop of links — i.e. the '
      + 'principles and the path between them. Small question in, a few axioms and how they connect out.',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: 'Directory whose world to ask. Defaults to the workspace.' },
        问: { type: 'string', description: '一句话，例如「用户怕丢脸，怎么帮他不被群体排挤」' },
        limit: { type: 'number', description: '最多回几条，默认 8' },
      },
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args) {
      const a = args || {}
      let dir = String(a.dir || '').trim()
      if (!dir) dir = host.defaultDir()
      if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' }
      const 问 = String(a['问'] || '').trim()
      if (!问) return { ok: false, dir, error: '给 问（一句话）' }
      let theme = null
      try { theme = readJsonSafe(join(dir, '_主题.json')) } catch (error) {
        // 只有「文件不存在」才能叫人去造词表；文件存在但 JSON 坏必须报读坏 ——
        // 否则用户会按提示重建，把一份坏掉但可能还能救的词表直接覆盖。
        if (error && error.code === 'ENOENT') {
          return { ok: false, dir, error: '没有 _主题.json：先造主题词表，否则问句撞不上标签' }
        }
        return { ok: false, dir, error: '_主题.json 读不了（已存在但不是合法 JSON）：' + ((error && error.message) || error) }
      }
      const topics = Array.isArray(theme && theme.主题) ? theme.主题 : []
      let mods = null
      try { mods = { world: await import(host.moduleUrl('world.mjs')), axes: await import(host.moduleUrl('axes.mjs')) } } catch (error) {
        return { ok: false, error: 'wire modules failed to load: ' + ((error && error.message) || error) }
      }
      const world = host.worldFor(dir, mods)
      const snap = world.replayTo(world.worldVersion())
      if (!snap.ok) return { ok: false, dir, ...snap }
      const voc = host.readAxisVocab(dir, mods.axes.parseVocabulary)
      const coords = host.readAxisCoords(dir)
      // ── 分层作答（2026-12-10 改）：层1 词表 → 层2 反向标签听 → 层3 文本(只取 链/髓/机制 行)
      //   → 层4 结构指路 → 层5 落空回待补。每层都带出处（读过哪些实体/哪几行），
      //   否则接手的 AI 没法复核 —— 那是"猜"，不是"答"。
      const matched = topics.filter((t) => (t.同义词 || []).some((w) => 问.includes(String(w))))

      // 类目词：它们是"什么类"，不是"是什么"。拿来做匹配词必然出碎片
      //   （实测：问「核心功能」曾带出「世界功能点赞」「能减的只有砍功能」）。
      const 类目词 = new Set(['功能', '攻略', '插件', '秘籍', '墓碑', '规则', '方法', '说明'])

      // 实体标签全集 + 入度（排序要用入度：被引用多的更可能是"正主"）
      const 全标签 = new Set()
      const 入度 = new Map()
      const linkOut = new Map()
      for (const e of snap.entities) {
        for (const t of (e.tags || [])) { const s = String(t); if (s.length >= 2) 全标签.add(s) }
        for (const l of (e.links || [])) {
          const to = String(l.to ?? l[0])
          入度.set(to, (入度.get(to) || 0) + 1)
          const from = String(e.id)
          if (!linkOut.has(from)) linkOut.set(from, [])
          linkOut.get(from).push({ to, kind: String(l.kind ?? 'ref') })
        }
      }
      // 【只认完整标签，不做子串】标签是按标点从标题切出来的，子串匹配必出碎片。
      const 主题词 = matched.length ? [...new Set(matched.flatMap((t) => (t.同义词 || []).map(String)))] : []
      const 问内标签 = [...全标签].filter((t) => 问.includes(t))

      const 命中情况 = (e) => {
        const tags = (e.tags || []).map(String)
        // 【两种词、两种匹配】这不是不一致，是它们解决的问题不同：
        //   · 主题同义词是人审过的**语义词**（痛/怕/代偿）⟹ 子串匹配才对，
        //     标签是「痛为总枢」这种短语，要求完整相等会永远 0 命中（实测：主题命中了但候选数为 0）。
        //   · 问句里出现的**完整标签**是标题按标点切出来的碎片（功能/攻略）⟹ 只能完整相等，
        //     子串会带出「世界功能点赞」这类噪声。
        // 【单字主题词不许滤】词表里"痛/怕/羞/…"就是单字，它们是审过的有效语义；
        //   加 length>=2 会把它们全滤掉，于是主题命中了却 0 候选（实测）。
        const 主题命中 = 主题词.filter((w) => w && tags.some((t) => t.includes(w)))
        // 标签来源：类目词只认完整相等（"功能"不等于"世界功能点赞"）；
        //   但**≥3 字的词允许子串** —— 命中率高一点没关系，碎片问题只出在 2 字类目词上。
        const 标签命中 = 问内标签.filter((w) => tags.includes(w)
          || (w.length >= 3 && !类目词.has(w) && tags.some((t) => t.includes(w))))
        const 命中 = [...new Set([...主题命中, ...标签命中])]
        if (!命中.length) return null
        return {
          命中,
          最长标签: Math.max(...tags.map((t) => t.length)),
          // 【命中占比】命中数 ÷ 标签数。盲测实测：编年史那种 60+ 标签的实体
          //   只要撞上 3 个词就在"命中数"上碾压答对的实体（"答对了也压不过噪声"）。
          //   占比先算，专治"标签堆得多的赢"。
          占比: 命中.length / Math.max(1, tags.length),
          入度: 入度.get(String(e.id)) || 0,
        }
      }

      const 候选 = []
      const { by: 句, 重 } = 一句表(dir)
      for (const e of snap.entities) {
        const s = 命中情况(e)
        if (!s) continue
        const tags = (e.tags || []).map(String)
        const axes = voc ? mods.axes.axesOf(e, voc, coords) : {}
        // 标题里的 ｜、：、， 会把标签切成碎片（「进世界｜候选｜四步」→ 候选/四步/打勾），
        //   所以不能只看 tags[0]：逐个标签查，再退一步做包含匹配。
        const 找句 = () => {
          // 先看标签：抽取器已把每段的「髓」存成标签（2026-12-11 起），世界自己就念得出内容，不用读 md
          // 【一句只有一个可信来源】实体自己带着一个能对上 md 的段标题，且该标题不歧义 → 念那一段的髓/首句。
          // 2026-12-11 两次踩坑后砍掉的两种捷径，都别再放回来：
          //   ①「取第一个长标签」——长标签也可能是同一份文件里**别段**的髓（实测 742f 显示成 gate.ok 那条）
          //   ②「任意标签是某标题子串就返回」——'边界' 是 3 份文件同名段的前缀，被拖到同一段正文
          // 宁可空着：Router 拿不到一句时该去 wire_source 核正文，而不是信一句错话。
          const 题 = tags.find((t) => 句.has(String(t)) && !重.has(String(t)))
          if (题) return 句.get(String(题)) || ''
          return ''
        }
        const 正文句 = 找句()
        候选.push({
          id: String(e.id),
          标签: [...tags.filter((t) => s.命中.includes(t)), ...tags.filter((t) => !s.命中.includes(t))].slice(0, 3),
          命中词: s.命中.slice(0, 4),
          得分: s.命中.length,
          占比: Math.round(s.占比 * 1000) / 1000,
          入度: s.入度,
          // 【字段要老实】2026-12-11 实测：这里取的是 `_坐标.json` 的**声明**，不是屏幕位置——
          //   `只新增` 落位的实体声明在 连/认知，bbox 还在兜底区。叫 `格` 会被读成"它在那儿"。
          格声明: voc ? mods.axes.cellKey(axes, voc) : null,
           // 【念一句正文】没有这一项，世界回的就是"谁提过这事"，等于让人自己去翻 md
           ...(正文句 ? { 一句: 正文句 } : {}),
         })
      }
      // 排序：命中占比 → 命中词数 → 入度 → 标签长度。
      //   占比在前是因为"命中数"会被标签多的实体灌水（编年史 60+ 标签）。
      // 【排序换成"命中词数优先"】2026-12-11 实测：问「外卖凑满减买多了怎么避免」，
      //   真正命中 4 个词（外卖/满减/凑单/省钱）的那条排第 3，前面两条只中了「贵」——
      //   因为占比＝命中数÷标签数，标签越多越被摊薄，好条目反而被压下去。
      //   改：先比命中词数；占比只当平局次序（它仍然能压住"标签堆满 60 个"的灌水件）。
      候选.sort((x, y) => y.得分 - x.得分 || y.占比 - x.占比 || y.入度 - x.入度
        || y.标签.join('').length - x.标签.join('').length || (x.id < y.id ? -1 : 1))
      const 上限 = Number(a.limit) > 0 ? Number(a.limit) : 5
      const top = 候选.slice(0, 上限)

      let 层 = 候选.length ? '标签' : null
      let 文本行 = []
      // 【意图先于文本】"多远/连不连"这种问题的正确答案是**算**，不是一串正文行。
      //   所以结构意图的判断放在文本层之前 —— 否则「这两个实体多远」会被某条含"实体"二字的
      //   髓行抢答，给出一个看着像答案的东西（宁可指路，不可降级）。
      const 结构意图 = /多远|距离|连不连|连通|可达|谁被依赖|入度|路径|动过|差异/.test(问)
      // 【要规矩，不要例子】"怎么写 / 格式 / 体例 / 规范"问的是**做法**；
      //   而标签层只会把同类实体列出来（问"墓志铭怎么写"，它回 5 块墓志铭本身，全是例子）。
      //   这类问题必须让文本层跑：`髓/链/机制` 行里才是规矩。
      const 写意问 = /怎么写|如何写|写法的|格式|体例|规范|规矩是|标准是|按什么写|模板/.test(问)
      // ── 层0：元问题（"这是什么地方/我该做什么/有什么规矩"）走**固定路由**，不去文本里碰运气。
      //   实测（2026-12-10）：这类问题落进文本层后，靠 2 字片段撞出「不是想要什么，是不想再疼」
      //   「凡是必须经过收费通道…」这种完全无关的髓行 —— 看着像答案，比答不出更坏。
      //   世界级的问题有固定答案（说明书/身份/规矩），就该编排出来，不该检索。
      // 覆盖要宽：新人问法五花八门（实测盲测里三个"新人问题"全落空，就因为它问的是
      // "这个世界由什么组成/怎么介绍自己"而正则只认"这是什么地方"）。元问题不是检索题，
      // 宁可多认几种说法，也不要让新人靠 2 字片段去 md 里碰运气。
      // 【第一句要能问到】2026-12-11：实测「我是新来的，第一件事做什么」掉进标签层（置信中），
      //   因为它一个词都没撞上这里 —— 而这一句恰恰是新助手进门第一句，答不准等于没进门。
      // 【第一句要能问到】2026-12-11：实测「我是新来的，第一件事做什么」掉进标签层（置信中），
      //   因为它撞上了旧实体「第一件事·已完」。而这一句恰恰是新助手进门第一句，答不准等于没进门。
      const 元问题 = /这是什么地方|这是什么世界|这里是什么|这个地方|世界是什么|什么是世界|由什么组成|怎么组成|结构|介绍|认识|了解|我该做什么|第一步|第一件事|怎么开始|从哪开始|从哪来|谁建|入口|规矩|注意事项|怎么用|有什么功|能干什么|能做什么|新来的|新人|刚来|刚进|进门|降临/.test(问)
      // 【进门第一句无条件优先】元问题原来带 `!层` 前置：只要标签命中就不走固定路由，
      //   于是一句「第一件事做什么」被一条叫「第一件事」的旧实体抢走。第一句必须固定路由。
      const 第一句 = /新来的|新人|刚来|刚进|进门|降临|第一件事|第一步|我该做什么|从哪下手|从哪开始|怎么开始/.test(问)
      // 「有多少插件/几个子功能」也是元问题：标签层会把"插件"答成金坞列表，答非所问。
      // 【量词要认】2026-12-11 实测：问「世界有多少**个**插件」回的是讲插件的知识，不是数量——
      //   正则只写了「多少插件」，差一个量词就掉进标签层。量词一律可有可无。
      const 规模问 = /多少(个)?(插件|坞|子功能|功能条目|助手|待办|意见|攻略|实体|链|墓碑)|几个(插件|坞|子功能|助手)|装了多少|规模多大/.test(问)
      // ── 层0·补：'怎么存知识' —— 2026-12-11 实测这是**空头支票**：
      //   入门卡写着「怎么存知识 → 问『怎么把知识资产存进世界』」，但问了只回标签层的碎片，
      //   没有一句"该调哪几个工具、什么顺序"。新助手第一件要干的事，不能靠猜。
      const 存知识问 = /怎么(存|搬|放|收|入)(知识|资产|东西)|知识(怎么|如何)(进|存|入)|怎么把知识|把知识(存|搬)|存知识|搬知识/.test(问)
      if (存知识问) {
        return {
          ok: true, 层: '入门', 置信: '高（固定路由，不是检索）',
          答案: {
            怎么存知识: '四步，一步都不能少',
            步骤: [
              '① 提炼：写成 髓／机制／判据／边界 四段（判级闸就看这四段在不在）',
              '② 送候选区：wire_admit {待审:true, 源, files, 理由, 坐标} —— 世界一个字节不写',
              '③ 打勾入库：wire_review {动作:"打勾", 文件:[…], 自动入库:true} —— 复制＋清单＋坐标一并写',
              '④ 落位：wire_place {按坐标:true, 只新增:true} —— 新段进它自己那格，已有实体一格不动',
            ],
            判级: '准入会判级：种子级／地方级／不能进。不能进（缺髓，或缺机制且缺界）直接拒；地方级照样进，但打「级:地方」标。**格式不限、级要过** —— 用你自己的写法可以，但四段缺了就是噪声。',
            理由怎么填: '写 待办·<世界里查得到的名字> 或 服务·<…>；查不到会被拒。确实无人认领才用 强制:true',
            坐标怎么填: '断:… 界:… 两个都要；值必须在 _坐标轴.json 的词表里（断 7 × 界 10 = 70 格）',
            '不写文件直接写世界': '也可以 wire_admit {新增:[{名, 内容}], 坐标} —— 同样过判级闸',
            '细节在哪': '做法在这里，为什么这么做/会踩什么坑，读 攻略·存资产的正式链路（wire_source {实体:"攻略·存资产的正式链路"}）',
            // 【连链别手搓】2026-12-11 陌生代理实测：它落位后又手工 wire_link 花了 8 次调用（还被拒 3 次，
            //   因为 wire_link 认 id 或标签、不认"标题原文"）。其实抽取器会自动把 [[标题]] 解析成链。
            连链: '在 md 正文里写 [[另一条的标题]]（或 xxx.md），落位时自动成链——**不用手工 wire_link**；'
              + '手工连只在补漏时用，且 from/to 要写实体 id 或标签原文（标题带标点的会被切开，不认识整句）',
          },
          说明: '这条是固定路由（不检索），所以它给的是做法，不是"谁提过这事"。',
        }
      }
      let 入门卡 = null
      // 规模问**优先于标签层**：问"多少插件"时，标签层只会把 4 个金坞列出来，
      //   答非所问；而数量问题有确定答案（数实体），不该被字面命中抢走。
      if (规模问 || 第一句 || (!层 && 元问题)) {
        try {
          const mm = await import(host.moduleUrl('manual.mjs'))
          入门卡 = mm.buildManual(world, dir)
          层 = '入门'
        } catch (error) { 入门卡 = null }
      }
      // ── 层0·补：'有什么活/我该做什么' —— 盲测里这是最卡的一问。
      //   世界没有"待办"这个标签，检索注定答不出，所以直接现算：未处理意见 + 攻略数。
      //   注意如实说明：交接单的待办表**不在世界里**，这里看不到。
      const 待办问 = /有什么活|该做什么|要做什么|待办|有事|任务|从哪下手/.test(问)
      // ── 层0·补：'我能用什么工具' —— 盲测实测这句会直接落空。
      //   世界讲的是"八件本事"（它自己的能力），不问"有哪几个工具名"，两回事。
      //   工具清单必须能被问到：新 AI 第一个问题往往就是"我手上有什么"。
      //   ⚠ 这份清单要跟着工具注册改；改了工具就回来改这里（它是唯一的世界侧工具目录）。
      const 工具问 = /用什么工具|哪些工具|有什么工具|能调用|有什么命令|工具清单|怎么调用/.test(问)
      // ── 层0·补：'谁立了碑 / 有几块碑' —— 实测问这个会回旧的几块墓志铭实体，
      //   而新立的碑只要没入册（md 层）就完全看不见，只能靠人翻目录。
      //   碑是"一代一人"的东西，问它就是在问代际史，必须能一眼数清。
      const 碑问 = /谁写了|谁立的|多少块碑|几块碑|有几块碑|历代碑|谁来过|立了碑|墓志铭有几个/.test(问)
      let 碑卡 = null
      // 碑问优先于标签层：问"谁立了碑"时，标签层会回几块旧的墓志铭实体，
      //   而新碑只要没入册就完全看不见 —— 这正是要解决的问题，不能被字面命中挡掉。
      if (碑问) {
        const 文件碑 = (() => {
          try {
            return readdirSync(dir).filter((n) => /碑/.test(n) && /\.md$/i.test(n)).sort()
          } catch (error) { return [] }
        })()
        const 实体碑 = []
        for (const e of snap.entities) {
          const ts = (e.tags || []).map(String)
          if (!ts.includes('碑')) continue
          实体碑.push({ id: String(e.id), 碑称: ts.find((t) => /^碑称·/.test(t)) || ts[0] })
        }
        // 【代序账本也要算进去】2026-12-11 现场：碑原本只有 `碑·<名>.md` 一种形态，
        //   而世界的正式做法是**代序**——墓园·历代助手.md 从第一任一路排到第 N 任。
        //   只扫 碑·*.md 就看不见写进代序的那一代（问"在我之前谁来过"数不出最新的）。
        const 代序 = (() => {
          try {
            const t = readFileSync(join(dir, '墓园·历代助手.md'), 'utf8')
            return t.split(/\r?\n/)
              .map((l) => /^##\s*第\s*(\d+)\s*任\s*[·・:：]?\s*(.*)$/.exec(l))
              .filter(Boolean)
              .map((m) => ({ 代: Number(m[1]), 名: String(m[2] || '').trim() }))
          } catch (error) { return [] }
        })()
        碑卡 = {
          碑文件: 文件碑,
          碑实体: 实体碑,
          ...(代序.length ? { 代序: 代序.map((x) => `第${x.代}任 ${x.名}`), 代序位置: '墓园·历代助手.md（这才是碑的正规落点：按代排，不按名字找）' } : {}),
          说明: '碑有三种落点：①代序账本 墓园·历代助手.md（正规，按代排）②碑·<名>.md 单块文件 ③世界里 tags 带「碑」的实体。'
            + '按名字搜是最不可靠的一条——没人会来问一个陌生名字，所以新碑一律写进代序。',
          读法: 代序.length
            ? `read "${dir}\\墓园·历代助手.md" 看最后一代；或 wire_ask {问:"在我之前谁来过"}`
            : (文件碑.length ? `read "${dir}\\${文件碑[文件碑.length - 1]}"` : '没有碑'),
        }
        层 = '碑'
      }
      let 工具卡 = null
      if (!层 && 工具问) {
        工具卡 = {
          看: ['wire_query 世界概况(自带说明书，连查用 简:true 省 1.5KB)',
            'wire_ask 一句话问答(六层：入门/待办/标签/文本/结构/落空)',
            'wire_find 按标签找', 'wire_source 回原文(支持 起始行 分页)',
            'wire_degree 孤岛枢纽(by:"入" 才是最被依赖)', 'wire_history 读过去某一版',
            'wire_links 列出实际存的链', 'wire_like_board 攻略/互动榜',
            'wire_complaint_board 意见箱(=意见与待办)', 'wire_shop 商品池',
            'wire_topology 语义链层', 'wire_compute 结构计算(距离/相邻/连通/可达/差异/支撑/碰撞/闭合)',
            'wire_lens 十二维体检', 'wire_similar 近似候选', 'wire_diff 版本差异',
            'wire_violations 拒写计数', 'wire_standing 验证等级'],
          写: ['wire_place 全量重排(先 预演:true)', 'wire_grid 70格棋盘重排(会把设施也拖进来)',
            'wire_link 写关系', 'wire_update 改一个实体(改坐标/标签)',
            'wire_add 单实体入册(不走 place)', 'wire_remove 墓碑删除',
            'wire_register 注册作者', 'wire_admit 准入(带准入清单)'],
          评: ['wire_like 赞=链，评=标签(≤40字)，赞到 10 自动打 商品',
            'wire_complain 怨=标签(类别：缺/坏/难用/其他)', 'wire_resolve 做完即删',
            'wire_attest 记录一次验证(方法位)', 'wire_settle 冻结为已结算'],
          世界内编程: ['wu_run 跑吾语程序', 'wu_world 实体当寄存器(snapshot 只读 / sync 写回 bbox；槽不持久)',
            'wu_call 调一个力晶', 'wu_lib 列力晶清单', 'wu_lint 静态检查'],
          规矩: '写之前读 <世界目录>/_世界身份.json：只读:true 一律拒；高危动词要 确认:true。',
          完整说明: '也在 知识大陆/入门.md 的「降临·第一次交代」一节里；这份卡片是它的世界侧镜像。',
        }
        层 = '工具'
      }
      let 待办卡 = null
      if (!层 && 待办问) {
        const 意见 = []
        let 攻略数 = 0
        const 坞 = []
        for (const e of snap.entities) {
          const ts = (e.tags || []).map(String)
          意见.push(...ts.filter((t) => t.startsWith('意·')).map((t) => ({ 实体: String(e.id), 内容: t })))
          if (ts.includes('攻略')) 攻略数 += 1
          if (ts.includes('插件')) {
            const 名 = ts.find((t) => t.startsWith('插件·')) || String(e.id)
            坞.push({ id: String(e.id), 名: 名.replace(/^插件·/, ''), 坐标: Array.isArray(e.bbox) ? e.bbox.slice(0, 3) : null })
          }
        }
        待办卡 = {
          未处理意见: 意见.slice(0, 5),
          未处理数: 意见.length,
          攻略条数: 攻略数,
          // 【第四类活：世界的待办】原来只在交接单里（世界外面），于是每个接手的人
          //   都得读世界外的 md 才知道有哪几件大事。搬进世界后，问一句就有。
          //   标签约定：`待办·<事项>`；做完的标 `状态·已做`，等外部信号的标 `状态·阻塞等信号`。
          待办: (() => {
            const out = []
            for (const e of snap.entities) {
              const ts = (e.tags || []).map(String)
              const 项 = ts.filter((t) => t.startsWith('待办·')).map((t) => t.replace(/^待办·/, ''))
              // 【做完的要从「待办」里消失，别只在下面「已做」里多一行】2026-12-10 第 8 任实测：
              //   标了 状态·已做·<事项> 之后，问「有什么活要干」仍然把这条列在 事项 里，
              //   于是同一个实体上「已做」有、「待办」也有 —— 看的人不知道该信哪个。
              //   认法：待办项和已做项都按 ` ↦ ` 切掉判据段，只比左半的事件名；已做那串前面带
              //   括号补充（第8任 …），所以用 startsWith 而不是相等。
              const 键 = (s) => String(s).split(' ↦ ')[0].trim()
              const 已做行 = ts.filter((t) => /^状态·已做·/.test(t)).map((t) => t.replace(/^状态·已做·/, ''))
              const 未做 = 项.filter((it) => {
                const k = 键(it)
                return !已做行.some((d) => 键(d) === k || 键(d).startsWith(k))
              })
              if (!未做.length) continue
              // 状态只认两段式（`状态·已做` / `状态·阻塞等信号`）：
              //   之前取第一个 状态· 标签，会取到 `状态·已做·世界身份与只读开关` 这种带事项的，
              //   显示出来像"整张表的状态"，其实只是某一项。
              out.push({
                实体: String(e.id),
                事项: 未做,
                状态: ts.find((t) => /^状态·[^·]+$/.test(t)) || null,
                已做: 已做行,
              })
            }
            return out
          })(),
          // 【第三类活：世界自己的洞】问不出来的词都在 _主题待补.json 里等着。
          //   这类活最容易没人接（前几任就没接，账坏了也没人发现），所以摆到待办里来。
          // 【缺分两栏】未 = 可查未查（去查）；盲 = 确认看不见（要建新视角或承认没有）。
          //   混成一堆就是把"还没查"和"看不见"当同一回事 —— 本典点名的共病。
          未_可查未查: (() => {
            try {
              const m = readJsonSafe(join(dir, '_主题待补.json'))
              const rows = m && Array.isArray(m.条目) ? m.条目 : []
              return rows.filter((r) => String(r.型 || '未') !== '盲').slice(-5).map((r) => String(r.问))
            } catch (error) { return [] }
          })(),
          盲_确认看不见: (() => {
            try {
              const m = readJsonSafe(join(dir, '_主题待补.json'))
              const rows = m && Array.isArray(m.条目) ? m.条目 : []
              return rows.filter((r) => String(r.型) === '盲').slice(-5).map((r) => String(r.问))
            } catch (error) { return [] }
          })(),
          补它们: '未 → 换说法/补 _主题.json 同义词，或 wire_add 一条（tags 带 `补·<你的短名>` 与 `未经复核`）；'
            + '盲 → 要举证"穷尽过也验不到"，然后要么补一条把它变成看得见的视角，要么如实标"这个世界没有这个视角"',
          入口坞: 坞,
          坞的口径: '金框是**入口**不是**容器**：点开它看到的是它自己的说明和赞/评；'
            + '真正的吐槽是挂在**被吐槽的那个实体**上的 意· 标签（看上面「未处理意见」里的 实体 字段）。',
          怎么接: '吐槽类：wire_resolve 处理完即删；知识类：按攻略榜的做法干活，做完 wire_like 赞一条',
          一次看全: 'wire_complaint_board（意见箱）· wire_like_board（攻略/点赞）',
          说清楚: '活都在世界里的四处：**意见箱＝意见与待办**（哪里疼 + 多步工程，同一个金框）/ '
            + '攻略（怎么干）/ 待补（问不出来的词）。交接单只做路由，不单独记待办。',
        }
        层 = '待办'
      }
      // ── 层3：文本层。只在 md 里找问句词，且**只回 链/髓/机制 那几行**（md 是固定四段格式）。
      //   不让它整页翻 —— 那是 wire_source 的活，也是 token 最贵的地方。
      if ((!层 || 写意问) && !结构意图) {
        // 【中文问句不能只按标点切】「代偿是怎么回事」按标点切完是整句，一行也匹配不上（实测）。
        //   改成 2–6 字片段：出现「代偿」就够撞上「链：痛→缺口→代偿→…」。
        //   按**最长命中**排序，避免「怎么」这种高频二字片段把答案挤掉。
        const 源句 = 问.replace(/[\s，。、；：！？,.;:!?]+/g, '')
        const 片段 = []
        for (let n = 2; n <= 6; n += 1) {
          for (let i = 0; i + n <= 源句.length; i += 1) 片段.push(源句.slice(i, i + n))
        }
      // 【虚词止损】2 字片段里最脏的是功能词：「什么/地方/必须/来过」能撞出一堆无关的髓行。
      //   宁可落空，不可给无关行 —— 这是"宁可拒绝不可降级"在文本层上的落地。
      const 虚词 = new Set([
        '什么', '怎么', '怎样', '哪里', '哪些', '哪个', '这个', '那个', '我们', '你们', '他们',
        '一个', '可以', '必须', '应该', '第一', '最近', '来过', '这里', '那里', '如何', '为何',
        '这是', '是什', '么地', '地方', '有什', '能干', '干什', '么用', '怎么用', '是不', '不是',
      ])
      const 片段集 = [...new Set(片段)].filter((w) => !虚词.has(w))
        if (片段集.length) {
          try {
            const files = readdirSync(dir).filter((n) => /\.(md|txt)$/i.test(n))
            for (const f of files) {
              let lines = []
              try { lines = readFileSync(join(dir, f), 'utf8').split(/\r?\n/) } catch (error) { continue }
              // 命中行往上找最近的 `## 段名` —— 有了段名就能一条命令取上下文，
              // 不必让人自己回去翻文件（盲测抱怨"置信中需读上下文确认，但禁读文件"= 死角）。
              const 段名表 = []
              let 当前段 = ''
              for (const l of lines) {
                const m = l.match(/^##\s+(.+)$/)
                if (m) 当前段 = m[1].trim()
                段名表.push(当前段)
              }
              lines.forEach((l, i) => {
                const t = l.trim()
                if (!/^(链|髓|机制)[:：]/.test(t)) return
                let 最长 = 0
                for (const w of 片段集) if (w.length > 最长 && t.includes(w)) 最长 = w.length
                // 【只认 ≥3 字的命中】2 字片段太容易撞上无关内容（盲测实测：「这是什么地方」
                //   曾回「不是想要什么，是不想再疼」）。宁可落空，不可给无关行 —— 这是
                //   "宁可拒绝不可降级"在文本层上的硬线。短义词请走标签层（有词表兜着）。
                if (最长 < 3) return
                const 段 = 段名表[i] || ''
                // 【必须给一个翻得开的地址】原来这里直接写 `wire_source {实体:"<段标题>"}`，
                //   但 wire_source 只认 **id 或标签原文**，段标题既不是 id、又常因 `·`/空格被切成碎片
                //   ⟹ 照着提示调用只会得到"找不到"（2026-12-10 实测两次，对方最后靠 wire_find 含:"墓" 才摸过去）。
                //   现在的规则：能解析出 id 就给 id；解析不出就给**文件 + 起始行**（那是不会错的地址）。
                const 命中的id = 段 ? (() => {
                  for (const e of snap.entities) if ((e.tags || []).map(String).includes(段)) return String(e.id)
                  return null
                })() : null
                文本行.push({
                  file: f, 行: i + 1, 摘: t.slice(0, 160), 命中长: 最长,
                  ...(段 ? { 段 } : {}),
                  ...(命中的id
                    ? { 取上下文: `wire_source {实体:"${命中的id}", 行数:40}` }
                    : (段 ? { 取上下文: `read "${dir}\\${f}" 从第 ${Math.max(1, i - 2)} 行起读 40 行（本段起点）` } : {})),
                })
              })
            }
          } catch (error) { 文本行 = [] }
          文本行.sort((x, y) => y.命中长 - x.命中长 || (x.file < y.file ? -1 : 1) || x.行 - y.行)
          文本行 = 文本行.slice(0, 上限)
          if (文本行.length) 层 = '文本'
        }
      }
      // ── 层4：结构问题不该由答话器硬答 —— 说清该用哪个工具、给一条能直接跑的调用。
      let 指路 = null
      if (!层 && 结构意图) {
        层 = '结构'
        指路 = {
          该用: /多远|距离/.test(问) ? 'wire_compute {操作:"距离", 成对:[[a,b]]}'
            : /连不连|连通|可达/.test(问) ? 'wire_compute {操作:"连通", a:"<实体>", kinds:"derives,ref"}'
              : /谁被依赖|入度/.test(问) ? 'wire_degree {by:"入"}'
                : /动过|差异/.test(问) ? 'wire_compute {操作:"差异"}'
                  : 'wire_topology',
          说明: '这类问题要的是算，不是查词；答话器不硬答，免得给你一个看着像答案的猜测',
        }
      }
      // 落空就记一笔：词表靠真实问句长大，不靠人拍脑袋补。
      // 只写 _主题待补.json，不碰世界（这条工具对世界仍是纯只读）。
      let 记下了 = false
      let missBad = null
      let 待补最近 = []
      let 销账了 = false
      if (!层) {
        try {
          const missFile = join(dir, '_主题待补.json')
          let miss = { 条目: [] }
          try { miss = readJsonSafe(missFile) || miss } catch (error) {
            // 只有「文件不存在」能当空账；文件坏了不许当空再整体覆盖 —— 那会把历史落空问句静默丢掉。
            if (!(error && error.code === 'ENOENT')) missBad = error
          }
          if (!missBad) {
            if (!Array.isArray(miss.条目)) miss.条目 = []
            if (!miss.条目.some((r) => String(r.问) === 问)) {
              // 【缺要标型】按七元语准入判据④：验得到 → 未（可查未查）；验不到 → 盲（确认看不见）。
              //   检索没找到 **不等于** 世界没有 —— 那只是"还没查"（未）。
              //   判成"盲"要举证"穷尽过也验不到"，所以这里一律先记 未，谁能举证谁改型。
               miss.条目.push({ 问, 型: '未', at: new Date().toISOString() })
               // 先截断再写盘：先写后截时截断只作用在内存对象上，文件下次读回还是全量、无界增长。
              // 【200 是上限，不是真值】2026-12-11 修：原来截断后不留任何痕迹，因此没人分得清
              //   「文件里 200 条」到底是"从没超过 200"还是"早就丢了几百条"。加一个只增不减的累计数，
              //   再算出已丢条数 —— 这样"分不清上限还是真值"这个问题就永久消失。
              //   注意：累计只从这次改动之后开始记，历史落空数无从追回，别拿它当全量。
              miss.累计 = Number(miss.累计 || 0) + 1
              if (miss.条目.length > 200) miss.条目 = miss.条目.slice(-200)
              miss.已丢 = Math.max(0, miss.累计 - miss.条目.length)
              writeFileSync(missFile, JSON.stringify(miss, null, 2) + '\n', 'utf8')
            }
            记下了 = true
            // 【待补要有天然消费方】没有约定的消费节奏，账就会烂（实测条目坏了很久没人发现）。
            //   所以落空时直接把最近几条摆给接手的 AI 看 —— 它看到就知道该补什么，不需要定时器。
            待补最近 = miss.条目.slice(-3).map((r) => String(r.问))
          }
        } catch (error) { /* 记不下不挡回答 */ }
      }

      // 【答出来就销账】待补账的消费方只能是自己：账不清，几代之后没人知道哪些洞已经堵了。
      //   只销"问句一字不差"的那条；换了说法答上的销不掉 —— 那种本来就该留在账上等人看。
      if (层) {
        try {
          const missFile = join(dir, '_主题待补.json')
          const m = readJsonSafe(missFile)
          if (m && Array.isArray(m.条目)) {
            const 剩 = m.条目.filter((r) => String(r.问) !== 问)
            if (剩.length !== m.条目.length) {
              writeFileSync(missFile, JSON.stringify({ ...m, 条目: 剩 }, null, 2) + '\n', 'utf8')
              销账了 = true
            }
          }
        } catch (error) { /* 账坏了不挡回答 */ }
      }

      const ids = new Set(top.map((h) => h.id))
      const 路径 = []
      for (const e of snap.entities) {
        const from = String(e.id)
        for (const l of (linkOut.get(from) || [])) {
          if (ids.has(from) || ids.has(l.to)) 路径.push({ from, kind: l.kind, to: l.to })
        }
      }
      const 置信 = 层 === '入门' ? '高（固定路由，不是检索）'
        : 层 === '工具' ? '高（固定路由；清单随工具注册维护）'
        : 层 === '碑' ? '高（现扫目录 + 世界实体）'
        : 层 === '待办' ? '高（现算，不是检索）'
        : 层 === '标签' ? (top[0] && top[0].得分 >= 2 ? '高' : '中')
        : 层 === '文本' ? '中（文本命中，需读上下文确认）'
          : 层 === '结构' ? '不适用（该去算）' : '无'
      return {
        ok: true, dir,
        层,
        置信,
        答案: 层 === '入门' ? 入门卡 : 层 === '工具' ? 工具卡 : 层 === '碑' ? 碑卡 : 层 === '待办' ? 待办卡
          // 【回执瘦身】标签层只回前 3 条标签，且每条截到 120 字。
          //   实测：交接·/纪· 这类长标签一条上千字，5 条实体就 4–6KB——问一次世界比读一页还贵。
          : 层 === '标签' ? top.map((h) => ({ ...h, 标签: (h.标签 || []).map((t) => {
              const s = String(t)
              // 2026-12-12 12号：尾部不再写「（共305字）」——那个数用不上，还占位。
              return s.length > 120 ? s.slice(0, 120) + '…' : s
            }) })) : 层 === '文本' ? 文本行 : 层 === '结构' ? 指路 : [],
        读过: 层 === '标签' ? top.map((h) => h.id) : 层 === '文本' ? [...new Set(文本行.map((r) => r.file))] : [],
        命中主题: matched.map((t) => t.名),
        候选数: 候选.length,
        ...(层 === '标签' ? { 路径: 路径.slice(0, 20) } : {}),
        ...(记下了 ? { 已记入待补: '_主题待补.json', 待补最近 } : {}),
        ...(销账了 ? { 已销账: '这条问句现在能答出来了，已从 _主题待补.json 移除' } : {}),
        // 【落空不是终点，是委托】世界不知道自己是什么，不是"没答案"，是"该有人去查然后写进来"。
        //   但补必须留下痕迹：谁的补、算不算核过。否则几代之后没人分得清"世界知道的"和"某个 AI 猜的"。
        ...(层 ? {} : {
          你可以补: {
            补词表: '问句只是换了个说法（同义/近义）→ 往 _主题.json 对应主题的 同义词 里加 1–2 个词',
            补知识: '世界里真的没有这条 → wire_add 建一条实体，tags 里带 `补·<你的短名>` 和 `未经复核`',
            痕迹规则: '补的内容在别人 wire_attest 复核之前，只算"某个助手的说法"，不算世界的知识；'
              + '别把 补· 写成 验: —— 自签不是验证。',
          },
        }),
        ...(missBad ? { 待补写入失败: '_主题待补.json 读不了（已存在但不是合法 JSON），未覆盖原文件：' + ((missBad.message) || missBad) } : {}),
        说明: 层 === '入门' ? '这类问题世界有固定答案，不检索：八件本事是从 tag=功能 的实体读出来的'
          : 层 === '工具' ? '工具清单不在世界里当实体，它是代码侧的注册表；改工具时要回来改这张卡'
          : 层 === '碑' ? '碑文件在 md 层：看得见名字但还没入册；碑实体才是世界里的'
          : 层 === '待办' ? '四类活都在世界里：意见箱 / 攻略 / 待办实体 / 待补词表'
        : 层 === '标签' ? '先把命中的读一遍，再看路径：路径告诉你哪些是同一根上的｜格声明 取自 _坐标.json 的声明，不是屏幕位置；实体真正在哪看 bbox（wire_place 按坐标 之后两者才一致）'
          : 层 === '文本' ? '文本层只回了 链/髓/机制 行；要上下文用 wire_source {实体:<id>, 行数:N}'
            : 层 === '结构' ? 指路 && 指路.说明
              : '没撞上：词表、标签、正文都没有这些词。它已记进待补，补 _主题.json 的同义词或换个说法',
      }
    },
  }
    ],
  }
}
