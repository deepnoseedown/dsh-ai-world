// 契约层最小实现（Node 可跑，不依赖浏览器、不依赖任何外部运行时）
// 只做 §一~§九 要的东西：A 契约十五字段 / 追加式 delta / checksum / 六检查器 / 一条真会拒绝的规则。
// 另补：B 反馈 7 字段（§三 L41–58）/ L6 四接口中的 query·edit（§四 L73–76）/
//      schema_version 读时迁移（§七·补 L156–174）/ chunks 分组（§六·补三 L144–152）/
//      chunk 级加载·卸载与分块导出·导入（§六·补 L111–121，只改可见集，不动持久真相）。
// 不做渲染、不做索引。

// 免疫闸：只判「内容掉了多少」，纯函数，无 IO。见 wire/immunity.mjs。
// 【为什么在这里而不是工具层】这里是世界状态的唯一写走廊；工具是 17 个门，走廊只有一条。
import { judge as immuneJudge, bumpHigh as immuneBump, refuseShape as immuneRefuse } from './immunity.mjs'

const DOMAIN = {
  identity: ['id', 'type', 'version'],
  geometry: ['vertices', 'edges', 'faces'],
  spatial: ['bbox'],
  semantics: ['tags', 'body_hash'],
  physics: ['material', 'anchored', 'damaged'],
  relations: ['links'],
  history: ['updated_at', 'actor', 'checksum'],
}
export const FIELDS = Object.values(DOMAIN).flat()   // 15

// ---------------------------------------------------------------- 可写边界
// 【只读字段】update() 一律拒收，零副作用。
//   id：§七·补 L177–180 —— 它同时是 L2 存键·L5 索引键·L3 引用·L6 操作数，改它就等于换实体。
//   damaged：§二 L31 —— 只读，由 history 派生（谁打的伤在 delta 里，不在实体上）。
//   version / updated_at / actor / checksum：由 world 自己产生，外部写 = 第二个写入口。
const READONLY_FIELDS = ['id', 'version', 'updated_at', 'actor', 'damaged', 'checksum']

// 【add 必填】§七·补 L163：能派生就别给默认 —— 默认值＝第二个写入口的种子。
//   存在性按 hasOwnProperty 判：{anchored: undefined} 也算「没给」。
//   原来那句 `anchored: fields.anchored !== false` 把缺省兜成 true，正好让唯一那条会拒绝的
//   规则（anchored 规则）被绕过，所以这里给不给都必须显式。
// 【为什么集合类五个字段不在必填里】tags/links/vertices/edges/faces 的「没有」只有一种表示
//   （空集合），是 §七·补 L163 的「可确定性派生 → 派生」那一支：派生不出第二个值，也就不成写入口。
//   把它们也设成必填会让冻结的 m6（mk 无 vertices/edges/faces）/ m8（E 无 tags/links）全红 ——
//   那两份文件不许改，所以必填线停在下面这 5 个。
const REQUIRED_ON_ADD = ['id', 'type', 'bbox', 'material', 'anchored']

import crypto from 'node:crypto'
import fs from 'node:fs'
import { mainChunkOf, buildIndex } from './chunk.mjs'

// 每条 delta 落盘时带它；旧文件没有该字段一律当 1 读（07 §七·补 L156–174）
export const SCHEMA_VERSION = 2
// 存盘锁的陈旧阈值：超过这么久还没释放，就当是上一次进程被强杀留下的，
// 允许回收一次。60 秒远大于一次 save（实测 205 实体约 1~5 ms），不会误抢。
const LOCK_STALE_MS = 60000

// ---------------------------------------------------------------- 规范化
// 【为什么不用 JSON.stringify】键顺序不同就出不同字节 —— 探针实测会炸。
// 规则：字段定序、tags 排序、links 按 (to,kind) 排序、坐标强制整数。
const int = (v, what) => {
  if (!Number.isInteger(v)) throw new Error(`${what} 必须是整数格，收到 ${v}`)
  return v
}
const canonicalLinks = (links) => [...(links || [])]
  .map((l) => [String(l.to ?? l[0]), String(l.kind ?? l[1])])
  .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : (a[0] < b[0] ? -1 : 1)))

export function canonical(e) {
  const parts = [
    'id=' + e.id,
    'type=' + e.type,
    'v=' + e.version,
    'verts=' + (e.vertices || []).map((p) => p.map((n) => int(n, 'vertex')).join(',')).join(';'),
    'edges=' + (e.edges || []).map((p) => p.map((n) => int(n, 'edge')).join(',')).join(';'),
    'faces=' + (e.faces || []).map((p) => p.map((n) => int(n, 'face')).join(',')).join(';'),
    'bbox=' + (e.bbox || []).map((n) => int(n, 'bbox')).join(','),
    'tags=' + [...(e.tags || [])].sort().join(','),
    'mat=' + e.material,
    'anch=' + (e.anchored ? 1 : 0),
    'dmg=' + (e.damaged ? 1 : 0),
    'links=' + canonicalLinks(e.links).map((l) => l.join(':')).join(';'),
    'upd=' + e.updated_at,
    'actor=' + e.actor,
  ]
  // 【可选 · 2026-12-21】body_hash 只在存在时追加到末尾；缺省的旧实体串一字不变、checksum 不变。
  if (e.body_hash !== undefined && e.body_hash !== null && e.body_hash !== '') parts.push('body_hash=' + e.body_hash)
  return parts.join('|')
}
export const checksumOf = (e) => crypto.createHash('sha256').update(canonical(e)).digest('hex').slice(0, 16)

// ===========================================================================
//  引擎索引 —— 读这一份就能开始干活，不必通读全文
//
//  内部函数 51 个，按职责分六组。括号里是行号，仅供定位参考（改代码会漂）：
//  要精确找函数请 grep "^  function 名" 或 "^  const 名 = ("。
//
//   ① 写入 —— 唯一能改状态的地方
//      add(392) update(470) remove(530) edit(961)
//   ② 持久化 —— 存盘 / 载入 / 压缩 / 分块
//      save(614) load(746) compact(848) exportChunk(1030) importChunk(1052)
//   ③ 历史 —— 日志折叠成状态
//      log(104) foldRows(643) replayTo(706) deltaLog(788) exportLog(800) versionOf(803)
//   ④ 校验 —— 规则定义、匹配、依赖顺序
//      checkRuleDef(348) addRule(369) removeRule(380) allRules(340) matchesWhen(332)
//      given(304) fixOrder(178) hasEdge(176) referrersOf(238)
//   ⑤ 读 —— 无副作用
//      get(586) list(587) all(591) query(921) snapshot(949) chunks(1013)
//      affectedBy(246) loadedStats(576) checksumOfState(596) checksum(606)
//   ⑥ 锚点 / 分块可见性 / 订阅
//      anchor(809) verifyAnchors(823) saveAnchors(837) loadAnchors(902) maybeAnchor(122)
//      visible(568) isLoaded(569) setLoadedChunks(570) subscribe(730) restore(954)
//      baseOf(891) baseIds(895)
//
//  四条不变量 —— 动任何一处之前先确认没破
//   1. 写入必须走 log()：内存状态与日志走同一条路，否则重放结果与内存不一致。
//   2. 派生量（version / updated_at / checksum / touched / tombstones）不单独出 delta，
//      由重放回填；把它们写进 patch 会被 READONLY_FIELDS 拒收。
//   3. 拒收必须零副作用：所有校验都排在写循环之前（见 update 里两段注释）。
//   4. canonical() 遇到浮点坐标会抛错，所以先算 checksum 再落表（见 add 末尾）。
//
//  改动流程：改一处 → 跑 wire/test/m*.mjs（34 个验收文件，1~50 条断言/个）→ 全绿再动下一处。
// ===========================================================================

export function createWorld(opts = {}) {
  const entities = new Map()      // id -> entity（墓碑也在，靠 removed 标）
  const deltas = []               // {seq,id,act,field,old,new,at,actor}
  let version = 0                 // world_version = 最后一条 delta 的 seq
  let actor = opts.actor || 'ai'
  // 【严格 / 宽松】默认严格：规则拦住的就不许进。
  //   `strict:false` 只为一个用途开放——**造反例**（测试"检查器必须报这个"时要先能构造出坏世界）。
  //   它不是后门：宽松世界自己在 isStrict() 里报 false，而且 save() 仍然要过 validate 闸。
  //   之所以做成世界级开关而不是 add() 的一个参数：参数能在每一次调用上被随手打开，
  //   世界级开关至少是"我建的这个世界不设防"，责任看得见（07 §八① 否决权不可被审者随手绕过）。
  const strict = opts.strict !== false
  // 【审计锚】07 §八②「折数据不折锚 —— 每 N 次操作留一个审计锚，否则硬门③名存实亡」。
  //   锚 = {seq, checksum}：在那一刻世界应该长什么样。
  //   关键：锚**不可由日志推导出来**（否则篡改日志时锚会跟着一起变，等于没有锚）。
  //   所以锚单独存一个文件，load 时只读它、绝不重算。
  const anchorEvery = Number.isFinite(Number(opts.anchorEvery)) && Number(opts.anchorEvery) > 0
    ? Math.floor(Number(opts.anchorEvery)) : 0        // 0 = 不自动打锚
  const anchors = []                                  // {seq, checksum, count}
  // 【压缩基底】07 §八③「无界增长必须有淘汰」+ §十·补三「世界级 compaction：快照＋折叠旧 delta，
  //   但折数据不折锚」。base 就是那条分界线：seq <= base.seq 的 delta 已经被折进快照。
  //   base = {seq, entities: [canonical...], checksum}
  let base = null

  // 【两个时间字段分工】§十八 L865「时间」一格被拆成两格，不许混用：
  //   at   = 逻辑钟（= 落这条 delta 之后的世界版本号）。确定、可复现、可回算重放。
  //   wall = 真实毫秒（Date.now()）。只供人看：排排看先后、算算间隔。
  //   两者不许互相替代：wall 会让「同一份输入跑两次 → checksum 相同」不成立，
  //   所以 wall 不进 canonical()、不进任何 checksum、不参与重放判定（load 只读不用它）。
  const log = (id, act, field, oldV, newV) => {
    version += 1
    deltas.push({ seq: version, id, act, field, old: oldV, new: newV, at: version, wall: Date.now(), actor })
  }
  // 【最后动过的 seq】年龄（年限衰减）要它。为什么必须由世界自己存、不能每次从日志现推：
  //   压缩会把 base 之前的 delta 折掉 —— 现推就会得到 0，于是"老实体突然变年轻"，
  //   高度跳一下（实测：同一次写入，压缩前算出 h=4、压缩后算出 h=5）。
  //   现在它是派生状态：随 delta 一起重放，随基底一起存。
  // 【什么算"动过"】非 bbox 的字段改动，加上它那条 version 提交条；
  //   纯 bbox 的写入不算 —— 否则高度自己写自己，年龄永远归零（年限衰减等于没做）。
  const touched = new Map()   // id -> seq
  const markTouched = (id, seq) => touched.set(String(id), Number(seq) || version)
  // 【自动打锚只能在"操作边界"】实测撞出来的坑：一次 update 落两条 delta
  //   （字段一条 + version 一条）。锚若落在这两条之间，记下的是"字段已改、版本没提交"
  //   的中间态 —— replayTo 折出来的实体 updated_at/version 不同，checksum 必然对不上，
  //   于是 verifyAnchors 大量报不符（实测 7 验 5 不符）。那不是"历史被改过"，
  //   是我们自己把锚打在了半截处。所以锚只在一次操作**结束后**打。
  let nextAnchorAt = anchorEvery > 0 ? anchorEvery : Infinity
  const maybeAnchor = () => {
    if (anchorEvery <= 0 || version < nextAnchorAt) return
    // 【只锚当前状态一次】anchor() 不带 seq 时锚的就是当前 version。旧 while 在
    //   加载高版本世界后会把 64..version 的每个档位都补一遍，但每次都重算同一份
    //   当前 checksum：版本 29.8 万 × 1 万实体时，一次 update 就放大成数千次全量哈希。
    //   错过的旧档位不能靠当前状态倒补；把游标推到下一个尚未到达的档位即可。
    anchor()
    nextAnchorAt = (Math.floor(version / anchorEvery) + 1) * anchorEvery
  }

  // ---------------------------------------------------------------- 反馈 7 字段
  // 【为什么只留这两个出口】字段散在 add/update/remove 各处手拼，早晚漏一个。
  //   ok7/fail7 是唯一出口 ⟹ 「成功和失败都带齐 7 字段」由结构保证，不靠自觉。
  // 【为什么失败版能带 legacy 键】m1/ingest 已经按 `violated`（字符串数组）判过，
  //   冻结的验收文件不许改，所以 violated 留作别名，新口径放 violated_constraints。
  const ok7 = (x) => ({
    success: true,
    error_code: null,
    message: x.message,
    affected_entities: x.affected_entities || [],
    violated_constraints: [],
    version_before: x.version_before,
    suggested_fix: null,
    ...(x.extra || {}),
  })
  const fail7 = (x) => ({
    success: false,
    error_code: x.error_code,
    message: x.message,
    affected_entities: x.affected_entities || [],
    violated_constraints: x.violated_constraints || [],
    version_before: x.version_before,
    suggested_fix: x.suggested_fix ?? null,
    ...(x.extra || {}),
  })

  // 【拒收只有一个出口】原先 17 处各抄一遍 error_code / message / version_before / suggested_fix：
  //   抄漏 suggested_fix 就少一条可执行的修法，抄漏 version_before 调用方就失去回滚基准。
  //   收成 reject7 之后，这四件由签名强制，附加字段走第 5 参。
  const reject7 = (version_before, error_code, message, suggested_fix, more) =>
    fail7({ error_code, message, version_before, suggested_fix, ...(more || {}) })

  // 可执行建议：只按 error_code 映射，推不出就 null —— 不编
  // ---------------------------------------------------------------- 违反依赖图
  // 边 A→B 含义：**先修 A，再修 B**。判据是"不修 A 的话，B 的修法没有落点"。
  //
  // 【只画被验证过的边】最初还画了 ref_exists→anchored 与 no_self_link→anchored，
  //   理由是"拆掉链会让实体变孤立、新触发 anchored"。m25 一跑就证明那条边不存在：
  //   anchored 的放行条件之一就是 **links 非空**，而两条 link 规则只在 links 非空时才可能违反 ——
  //   它们与 anchored **互斥**，永远不可能同时出现，那条边是凭想象画的。
  //   所以真实的依赖只有一条：体积退化谁都修不了。
  //
  // 其余两两之间是并列的 —— 这正是 07 §三 L84–88 说的"不是锁链"，
  // 所以并列时只按规则声明序排（确定性），不假称因果。
  const FIX_EDGES = [
    ['bbox_sane', 'ref_exists'],
    ['bbox_sane', 'no_self_link'],
    ['bbox_sane', 'anchored'],
  ]
  const hasEdge = (a, b) => FIX_EDGES.some(([x, y]) => x === a && y === b)
  // 拓扑序：并列时按规则声明序（RULES 的顺序就是"先判哪个"的顺序），再按名字。
  function fixOrder(checks) {
    const nodes = [...new Set((checks || []).filter(Boolean))]
    const rank = (k) => {
      const i = RULES.findIndex((r) => r.name === k)
      return i >= 0 ? i : 1000
    }
    const tie = (x, y) => rank(x) - rank(y) || (x < y ? -1 : x > y ? 1 : 0)
    const edges = FIX_EDGES.filter(([a, b]) => nodes.includes(a) && nodes.includes(b))
    const indeg = new Map(nodes.map((k) => [k, 0]))
    for (const [, b] of edges) indeg.set(b, (indeg.get(b) || 0) + 1)
    const ready = nodes.filter((k) => indeg.get(k) === 0).sort(tie)
    const out = []
    while (ready.length) {
      const k = ready.shift()
      out.push(k)
      for (const [a, b] of edges) {
        if (a !== k) continue
        const n = (indeg.get(b) || 0) - 1
        indeg.set(b, n)
        if (n === 0) { ready.push(b); ready.sort(tie) }
      }
    }
    // 环（本图不该有）或未成边的残留：按声明序补在后面，绝不丢条目
    for (const k of nodes) if (!out.includes(k)) out.push(k)
    return out
  }

  const SUGGEST = {
    missing_field: (d) => `补上字段 ${d}（缺字段不给默认值：默认值＝第二个写入口）`,
    duplicate_id: (d) => `换一个未使用的 id，或改用 update('${d}', patch) 修改既有实体`,
    bad_bbox: () => 'bbox 必须是 6 个整数：[minX,minY,minZ,w,h,d]',
    rule_violated: () => '把 bbox.minY 降到 0（接地），或补至少一条 links，或置 anchored:true',
    // 【按规则给不同的修法】一句"或…或…"的通用话对 AI 没用：
    // 它要的是"我现在该改哪个字段"。所以按被违反的规则名分别给。
    // 【序从依赖图来】07 §三 L84–88：不许直接把"逆序解锁"当序 —— 逆序只在
    //   violated 之间真有依赖边时成立。所以这里显式画边，再按拓扑序报修法。
    forRules: (list) => {
      const by = {
        anchored: '把 bbox.minY 降到 0（接地），或补至少一条 links，或置 anchored:true',
        ref_exists: '先 add 目标实体，或去掉这条指向不存在实体的 links',
        no_self_link: '去掉指向自己的那条 links（自环不构成接口）',
        bbox_sane: 'bbox 必须是 6 个整数且宽高深都 > 0：[minX,minY,minZ,w,h,d]',
      }
      const ordered = fixOrder((list || []).map((v) => String((v && v.check) || '')))
      const txt = (k) => by[k] || '按 violated_constraints 里那一条的 detail 改'
      // 只有一处违反时不多说废话：直接给那一句动作，不带"先修/再修"的壳
      if (ordered.length <= 1) return ordered.length ? txt(ordered[0]) : '按 violated_constraints 里第一条的 detail 改，然后重试'
      const steps = ordered.map((k, i) => `${i === 0 ? '先' : '再'}修 ${k}：${txt(k)}`)
      // 只有真有边时才解释因果；并列的两处不假称"先修谁"
      const why = ordered.length > 1 && hasEdge(ordered[0], ordered[1])
        ? '（体积退化时块归属算不出来，后面那条修了也没处落）'
        : ''
      return steps.join('；') + why
    },
    not_found: (d) => `先用 list() 确认 id 存活；新实体请用 add('${d}', …)`,
    unknown_field: (d) => `只能写 FIELDS 里的 15 个字段；${d} 不在其中`,
    readonly_field: (d) => `${d} 只读：它由 world 产生，改它请走能产生它的那一步（add / 规则 / history）`,
  }

  // 引用方：谁的 links 指向 id。改/删它，这些引用方就跟着生效或悬空 ⟹ 算级联受影响
  function referrersOf(id) {
    const out = []
    for (const e of entities.values()) {
      if (e.removed || String(e.id) === String(id)) continue
      if ((e.links || []).some((l) => String(l.to ?? l[0]) === String(id))) out.push(String(e.id))
    }
    return out.sort()
  }
  const affectedBy = (id) => [String(id), ...referrersOf(id)]

  // ---------------------------------------------------------------- L3 规则（四条）
  // 每条都必须配一个「该被拒」+ 一个「必须放行」的反例，否则规则会退化成一面挡风墙：
  // 什么都拦，等于没闸（这个项目管这叫"假警报比不报警更糟"）。
  // 判据来源：07 §四「六闸」+ 用户的坐标判据（应连 · 实断 · 无主）——轴名属于用户数据，不在插件里。
  // `ctx.pending` = 本批次里"将要存在"的 id（批量导入的实体可能互相前向引用）。
  const RULES = [
    {
      name: 'anchored',
      check(e, ctx) {
        if (e.anchored) return null
        if (e.bbox[1] <= 0) return null                      // 贴地
        if ((e.links || []).length > 0) return null          // 有连接
        return '悬空且孤立：y=' + e.bbox[1] + ' 不接地、无 links'
      },
    },
    {
      // 【应连而实断】声称有连接，可那头什么都没有 —— 这不是连接，是断口的记录。
      // 放行条件：目标已存在，或在本批次的待建集合里（批量导入允许前向引用）。
      name: 'ref_exists',
      check(e, ctx) {
        const pending = ctx && ctx.pending
        for (let i = 0; i < (e.links || []).length; i++) {
          const l = e.links[i]
          const to = String(l && l.to !== undefined ? l.to : l)
          if (ctx && String(to) === String(e.id)) continue    // 自环交给 no_self_link 管
          const t = entities.get(to)
          const alive = !!t && !t.removed
          if (alive || (pending && pending.has(to))) continue
          return `links[${i}].to='${to}' 指向不存在的实体（应连而实断）`
        }
        return null
      },
    },
    {
      // 【自环不是接口】A 说自己连着自己，等于没有接口。
      name: 'no_self_link',
      check(e) {
        const i = (e.links || []).findIndex((l) => String(l && l.to !== undefined ? l.to : l) === String(e.id))
        return i >= 0 ? `links[${i}] 指向自己（自环不构成接口）` : null
      },
    },
    {
      // 【体积必须为正】退化实体占不到格子，空间索引和渲染都对它无从下手。
      name: 'bbox_sane',
      check(e) {
        const b = e.bbox
        if (!Array.isArray(b) || b.length !== 6) return 'bbox 不是 6 个数的数组'
        // 整数性不在这里判：那条走原有的抛错路径（integer_coord），
        // 两处都判会变成"同一个错有两个出口"，而抛错那条有更早的执行点。
        if (!(b[3] > 0) || !(b[4] > 0) || !(b[5] > 0)) return 'bbox 尺寸必须为正：' + JSON.stringify(b)
        return null
      },
    },
  ]

  // 存在性判据：键在 + 值不是 undefined/null。注意这是判**入参**，不是判填了默认值之后的实体。
  const given = (fields, k) => Object.prototype.hasOwnProperty.call(fields, k)
    && fields[k] !== undefined && fields[k] !== null

  // ---------------------------------------------------------------- 可提交的约束
  // 07 §八·补：「判定权归检查器集合，不归建造者，也不归人……人只改检查器，不逐条放行」
  // 07 §十·补二②：「提交一条新约束 delta ⟹ 之后一个原本 pass 的实体被同一检查器判 fail
  //                 ⟹ 世界内可编程成立」
  //
  // 所以规则必须**是数据**：一条规则 = 一条 delta（act='rule'），进同一本日志，
  // 可回放、可回滚、可 diff。将来接宿主语言时，它对应那边的"公式锁定"机制。
  //
  // 【为什么只给白名单谓词，不接受任意代码】世界第一要求是确定性：
  //   任意代码一旦进日志，重放就得执行它 —— 等于让历史决定今天跑什么。
  //   白名单谓词都是纯函数，重放安全。
  const RULE_PREDICATES = {
    require_tag: (e, p) => (e.tags || []).map(String).includes(String(p.tag)) ? null : `缺标签「${p.tag}」`,
    forbid_tag: (e, p) => (e.tags || []).map(String).includes(String(p.tag)) ? `不该带「${p.tag}」` : null,
    max_links: (e, p) => (e.links || []).length <= Number(p.n)
      ? null : `links ${(e.links || []).length} 条，上限 ${p.n}`,
    max_kind: (e, p) => {
      const n = (e.links || []).filter((l) => String((l && l.kind) ?? (l && l[1]) ?? '') === String(p.kind)).length
      return n <= Number(p.n) ? null : `「${p.kind}」类链接 ${n} 条，上限 ${p.n}`
    },
    min_height: (e, p) => Number((e.bbox || [])[4]) >= Number(p.n)
      ? null : `高度 ${(e.bbox || [])[4]} 低于 ${p.n}`,
  }
  const RULE_PREDICATE_NAMES = Object.keys(RULE_PREDICATES)
  const customRules = []          // {name, when, predicate, params, message}
  const matchesWhen = (e, when) => {
    if (!when) return true
    if (when.type !== undefined && String(e.type) !== String(when.type)) return false
    if (when.tag !== undefined && !(e.tags || []).map(String).includes(String(when.tag))) return false
    return true
  }
  // 内置四条 + 提交上来的规则，统一成 {name, check} 形状，调用点不用改（一个写入口）。
  // 【顺序】内置在前、自定义在后 —— 违反清单里先出现永远成立的那些。
  const allRules = () => [
    ...RULES,
    ...customRules.map((r) => ({
      name: r.name,
      // 【作用域要同时看改前】只按改后状态匹配，就会出现"改掉那个 tag 就跳出自己的规则"——
      //   实测：规则 when{tag:X} + require_tag(X)，把 tag 删掉那次 update 直接放行（自我豁免）。
      //   现在改前、改后任一命中都算在作用域内；ctx.scopeOn 由调用方给改前快照。
      check: (e, ctx) => {
        const inScope = matchesWhen(e, r.when)
          || (ctx && ctx.scopeOn ? matchesWhen(ctx.scopeOn, r.when) : false)
        return inScope ? RULE_PREDICATES[r.predicate](e, r.params) : null
      },
      custom: true,
    })),
  ]
  function checkRuleDef(def) {
    if (!def || typeof def !== 'object') return { error: '规则必须是一个对象' }
    const name = String(def.name || '').trim()
    if (!name) return { error: '规则要有 name' }
    if (allRules().some((r) => r.name === name)) return { error: `规则 ${name} 已存在` }
    const check = def.check && typeof def.check === 'object' ? def.check : null
    const predicate = String((check && check.predicate) || '').trim()
    if (!RULE_PREDICATES[predicate]) {
      return { error: `不认识的谓词 ${predicate || '(空)'}；可用：${RULE_PREDICATE_NAMES.join(' / ')}` }
    }
    // 【拒绝恒真规则】when{tag:X} + require_tag(X) 是一条永不成立的约束：
    //   它只在自己作用域命中时才判，而判的内容就是"必须命中自己"。
    //   实测里这被当成"规则能拦住"提交了，然后什么也没拦 —— 空规则比没有规则更误导。
    {
      const whenTag = def.when && typeof def.when === 'object' ? def.when.tag : undefined
      const pTag = (check && check.params) ? check.params.tag : undefined
      if (whenTag !== undefined && pTag !== undefined && String(whenTag) === String(pTag)
        && (predicate === 'require_tag')) {
        return { error: `恒真规则：when.tag 与 require_tag 的 tag 都是「${String(whenTag)}」，它永远成立、永远拦不住任何东西。要用它约束某一类实体，when.tag 应写那个「类」，require_tag 写「类里必须有的标签」` }
      }
    }
    return {
      ok: {
        name,
        when: def.when && typeof def.when === 'object' ? def.when : {},
        predicate,
        params: (check && check.params && typeof check.params === 'object') ? check.params : {},
        message: String(def.message || '').slice(0, 200),
      },
    }
  }
  // 提交规则：进同一本日志。失败零副作用。
  function addRule(def) {
    const v = checkRuleDef(def)
    if (v.error) return fail7({
      error_code: 'bad_rule', message: v.error, version_before: version,
      suggested_fix: `check.predicate 用 ${RULE_PREDICATE_NAMES.join(' / ')} 之一`,
    })
    const version_before = version
    customRules.push(v.ok)
    log('rule:' + v.ok.name, 'rule', null, null, JSON.stringify(v.ok))
    return ok7({ message: `规则已提交：${v.ok.name}`, affected_entities: [], version_before, extra: { rule: v.ok } })
  }
  function removeRule(name) {
    const i = customRules.findIndex((r) => r.name === String(name))
    if (i < 0) return fail7({
      error_code: 'not_found', message: '没有这条规则 ' + name, version_before: version,
      suggested_fix: '先用 rules() 看现有规则名',
    })
    const version_before = version
    const [r] = customRules.splice(i, 1)
    log('rule:' + r.name, 'rule-remove', null, JSON.stringify(r), null)
    return ok7({ message: `规则已撤回：${r.name}`, affected_entities: [], version_before, extra: { removed: r.name } })
  }

  // ---------------------------------------------------------------- 免疫（内容下限）
  // 历史最高值：只涨不跌。它是「凌迟」的判据 —— 只跟上一次比是拦不住每次掉 5% 的。
  //   ⚠ 唯一让它跌的方式是删掉 <日志>.immune 文件（那是插件层动作，不在世界内）。
  let immuneHigh = { 实体: 0, 链: 0 }

  // 数内容。over 用来算"这一写之后会怎样"（投影），不必真的先写进去再回滚。
  //   只数 live 实体的 links ⟹ 墓碑不贡献链，和 _世界摘要.json 的口径一致。
  function contentCounts(over) {
    let 实体 = 0
    let 链 = 0
    for (const x of entities.values()) {
      const e = (over && String(over.id) === String(x.id)) ? over : x
      if (!e || e.removed) continue
      实体 += 1
      链 += Array.isArray(e.links) ? e.links.length : 0
    }
    return { 实体, 链 }
  }

  // 第一次判之前先把基线立起来（否则历史最高是 0，闸等于没开）
  function ensureHigh() {
    if (!(immuneHigh.实体 > 0) && !(immuneHigh.链 > 0)) immuneHigh = immuneBump(immuneHigh, contentCounts())
  }

  // 返回 null = 放行；返回对象 = 拒（调用方原样返回，别吞）
  function immuneCheck(projected, opts) {
    ensureHigh()
    if (opts && opts.维护 === true) return null            // 维护模式：显式豁免
    const v = immuneJudge(immuneHigh, projected)
    if (v.ok) return null
    return immuneRefuse(immuneHigh, projected, v.拒绝, true)
  }

  function add(fields, opts = {}) {
    const version_before = version        // ← 操作前的版本号：失败时回滚要用，成功时也要报它
    // 批量导入时，实体之间允许前向引用：`pending` 是"本批次将会存在的 id"。
    // 没有它，import 一个目录就会因为"先读到 A、A 引用了还没入表的 B"而全线被拒。
    const ctx = { pending: (opts && opts.pending) || null }
    if (!fields || typeof fields !== 'object') return fail7({
      error_code: 'missing_field', message: 'add 需要一个字段对象',
      version_before, suggested_fix: SUGGEST.missing_field('id/type/bbox/material/anchored'),
    })
    // 【先判后建】缺字段的检查必须发生在「填默认值」之前：判实体上的值 = 判默认值 = 永远通过。
    for (const k of REQUIRED_ON_ADD) {
      if (!given(fields, k)) return fail7({
        error_code: 'missing_field', message: '缺字段 ' + k,
        version_before, suggested_fix: SUGGEST.missing_field(k),
      })
    }
    // 入参里的 version / updated_at / checksum / damaged 一律忽略：它们由 world 自己产生。
    const e = {
      id: fields.id, type: fields.type, version: 1,
      vertices: fields.vertices || [], edges: fields.edges || [], faces: fields.faces || [],
      bbox: fields.bbox, tags: fields.tags || [], material: fields.material,
      anchored: fields.anchored, damaged: false,
      links: fields.links || [], updated_at: 0, actor,
    }
    // 【2026-12-21 存储改造 · 修】add 必须带上可选 body_hash，否则 wire_add 收 正文 只回 hash 不落实体。
    if (fields.body_hash !== undefined && fields.body_hash !== null && fields.body_hash !== '') e.body_hash = fields.body_hash
    if (entities.has(e.id)) return fail7({
      error_code: 'duplicate_id', message: 'id 已存在 ' + e.id,
      version_before, suggested_fix: SUGGEST.duplicate_id(e.id),
    })
    // 【tag 里不许有半角逗号和竖线】canonical 用 `,` 拼 tags、用 `|` 拼字段；标签里带它们，
    //   写进日志再读回来就会被拆成两条 —— 表现是 add 成功但 save 被 chk_replay_rollback 拒，
    //   而且报错只说"日志推不出当前状态"，查半天查不到原因（2026-12-10 现场，踩了两次）。
    //   宁可在这里拒，也不要让它悄悄进内存。
    const 脏标签 = (e.tags || []).map(String).filter((t) => /[,\|]/.test(t))
    if (脏标签.length) return fail7({
      error_code: 'bad_tag',
      // 2026-12-12 12号：拒了要说清是哪个字。原来只回 bad_tag 一个词，调用者只能二分试字符。
      message: 'tag 里不许有半角逗号或竖线：' + 脏标签[0].slice(0, 40)
        + '（坏字符：' + [...new Set(脏标签[0].match(/[,\|]/g) || [])].join(' ') + '）',
      version_before, suggested_fix: '把 , 换成中文逗号，或改用 · / 空格分隔（canonical 拿它们做分隔符）',
    })
    // 【2026-12-27 用户裁定：问句: 标签是已废弃机制】wire_ask 不读它（A 路走 _主题.json 同义词→撞标签；
    //   B 路是问句子串撞 id+标签；C 路扫 md 正文）。写进来只会稀释标签占比、在 B 路当回声抢召回。
    //   在唯一写入口硬拒：add / update 两条路都拦，别只拦某一个工具。
    const 废问句 = (e.tags || []).map(String).filter((t) => /^问句\s*[:：]/.test(t))
    if (废问句.length) return fail7({
      error_code: 'bad_tag_legacy_wenju',
      message: '「问句:」标签是已废弃机制：wire_ask 不读它（A 路走 _主题.json 主题同义词→撞标签；B 路是问句子串撞 id+标签；C 路扫 md 正文）。改用主题词/别名/正文，新词补 _主题.json 对应主题的同义词。',
      version_before,
      suggested_fix: '删掉「问句:」标签；在 _主题.json 对应主题 同义词 里补 1–3 个词；实体标签带主题词、别名与正文同批落。详见 卷·学科发展学·经验卡013。',
    })
    if (e.bbox.length !== 6) return fail7({
      error_code: 'bad_bbox', message: 'bbox 必须是 6 个数',
      version_before, suggested_fix: SUGGEST.bad_bbox(),
    })

    // 07 §四 L79：规则全跑，报全部；不短路
    // 宽松世界（strict:false）只用来造反例，规则整体不跑 —— 它自己在 isStrict() 里承认这一点。
    const violated_constraints = strict
      ? allRules().map((r) => ({ check: r.name, detail: r.check(e, ctx) })).filter((v) => v.detail)
      : []
    if (violated_constraints.length) {
      // 07 §四 L79：六项全跑，报全部；不短路
      return fail7({
        error_code: 'rule_violated',
        message: violated_constraints.map((v) => v.detail).join('；'),
        violated_constraints,
        version_before,
        suggested_fix: SUGGEST.forRules(violated_constraints),
        // 兼容 m1/ingest 的旧键（冻结文件按字符串数组判过）
        extra: { violated: violated_constraints.map((v) => v.check) },
      })
    }

    // 【逻辑钟，不用墙上时间】updated_at = 实体自己的版本号。
    //   用墙上时间会让「同一份输入跑两次 → checksum 相同」当场不成立（canonical 里的 upd= 每次不同）。
    //   不用世界版本号：那是全局序，同内容不同插入顺序会得出不同 updated_at，
    //   世界 checksum 就变成插入序的函数（冻结判据「插入顺序颠倒 → checksum 相同」会破）。
    e.updated_at = e.version
    // 【第 15 个键】checksum 落在实体上，chk_log_audit 的「checksum 为空」才有判据。
    //   canonical() 不算 checksum 自己，否则同一个量自己算自己。
    e.checksum = checksumOf(e)
    // 【顺序】canonical 对浮点坐标抛错 —— 必须先算完再落表，
    //   否则抛错会留下「实体在场、日志没有」的幽灵实体（chk_replay_rollback 当场破）
    const cs = e.checksum
    entities.set(e.id, e)
    log(e.id, 'add', null, null, canonical(e))
    markTouched(e.id, version)
    maybeAnchor()
    // 新增只会让内容变多：抬历史最高（抬不抬都不影响当前判定，但不抬会让下次的下限偏低）
    immuneHigh = immuneBump(immuneHigh, contentCounts())
    return ok7({
      message: `新增 ${e.id}（version ${e.version}）`,
      affected_entities: affectedBy(e.id),
      version_before,
      extra: { id: e.id, version: e.version, checksum: cs },
    })
  }

  // 【CAS：opts.expectVersion】07 §十·补三「粒度＝实体 id·版本号 CAS」。
  //   调用方说"我看见的是第 N 版"，对不上就拒 —— 这是并发下唯一能防"后写覆盖前写"的东西。
  //   判在规则之前、写之前：冲突必须零副作用，否则 CAS 自己就成了坏数据的来源。
  //   不给就保持老行为（单写者的路径一个字都不变）。
  function update(id, patch, opts = {}) {
    const version_before = version
    const e = entities.get(id)
    if (!e || e.removed) return reject7(version_before, 'not_found', '没有实体 ' + id, SUGGEST.not_found(id))
    const expect = opts && opts.expectVersion
    if (expect !== undefined && expect !== null && Number(expect) !== Number(e.version)) {
      return reject7(version_before, 'conflict',
        `版本冲突：你要改的是第 ${expect} 版，现在是第 ${e.version} 版（别人先改了）`,
        `先 get('${id}') 重新读一次，按最新 version 重新提交`,
        { affected_entities: [String(id)], extra: { id, version_now: e.version, version_expected: Number(expect) } })
    }
    const entries = Object.entries(patch || {})
    // 【校验与落盘分开】原实现边判边写：先写了 material 再撞到未知字段就 return，
    //   留下一组以字段 update 收尾、没有 version 提交条的半截写（chk_atomic 当场破）。
    for (const [k, v] of entries) {
      if (!FIELDS.includes(k)) return reject7(version_before, 'unknown_field', '未知字段 ' + k, SUGGEST.unknown_field(k))
      // 【只读字段一律拒收】放在写循环之前：拒收必须零副作用（一处都不能先落地）。
      //   id 是四处共用的键（存键/索引键/引用/操作数），damaged 由 history 派生，
      //   version/updated_at/actor/checksum 由 world 产生 —— 都不是 patch 能碰的。
      if (READONLY_FIELDS.includes(k)) return reject7(version_before, 'readonly_field', '只读字段 ' + k, SUGGEST.readonly_field(k))
      if (['vertices', 'edges', 'faces', 'bbox'].includes(k)) {
        const arr = k === 'bbox' ? [v] : v
        arr.flat(Infinity).forEach((n) => int(n, k))   // 校验阶段抛错，此时一处都还没写
      }
      // 【tag 里不许有半角逗号/竖线】与 add 同一条判据（canonical 用它们做分隔符）。
      //   这里是"改了 tags 之后才存不上盘"的那一半：拒在写循环之前，零副作用。
      if (k === 'tags' && Array.isArray(v)) {
        const 脏 = v.map(String).filter((t) => /[,\|]/.test(t))
        if (脏.length) return reject7(version_before, 'bad_tag',
          'tag 里不许有半角逗号或竖线：' + 脏[0].slice(0, 40)
            + '（坏字符：' + [...new Set(脏[0].match(/[,\|]/g) || [])].join(' ') + '）',
          '把 , 换成中文逗号，或改用 · / 空格')
        const 废问句 = v.map(String).filter((t) => /^问句\s*[:：]/.test(t))
        if (废问句.length) return reject7(version_before, 'bad_tag_legacy_wenju',
          '「问句:」标签是已废弃机制：wire_ask 不读它（A 路走 _主题.json 主题同义词→撞标签；B 路是问句子串撞 id+标签；C 路扫 md 正文）。改用主题词/别名/正文，新词补 _主题.json 对应主题的同义词。',
          '删掉「问句:」标签；在 _主题.json 对应主题 同义词 里补 1–3 个词；实体标签带主题词、别名与正文同批落。详见 卷·学科发展学·经验卡013。')
      }
    }
    // 【规则也管 update】闸只挡正门（add）等于没闸：
    //   一条坏 links 只要走 update 就能进世界，那 ref_exists 就是装饰。
    //   判在写循环之前，「拒收零副作用」才成立。
    const preview = { ...e, ...(patch || {}) }
    const violated = strict
      ? allRules().map((r) => ({ check: r.name, detail: r.check(preview, { pending: null, scopeOn: e }) })).filter((v) => v.detail)
      : []
    if (violated.length) return reject7(version_before, 'rule_violated',
      violated.map((v) => v.detail).join('；'), SUGGEST.forRules(violated),
      { violated_constraints: violated, extra: { violated: violated.map((v) => v.check) } })
    // 【免疫】update 也能删链（patch.links=[] 就是一次静默断链），所以必须在这里判。
    //   判在写循环之前：投影计数，不需要回滚，拒收零副作用。
    {
      const bad = immuneCheck(contentCounts({ ...e, ...(patch || {}) }), opts)
      if (bad) {
        return fail7({
          error_code: bad.error_code, message: bad.message, version_before,
          violated_constraints: bad.拒绝, suggested_fix: bad.suggested_fix,
        })
      }
    }
    for (const [k, v] of entries) {
      const oldV = e[k]
      e[k] = v
      log(id, 'update', k, JSON.stringify(oldV ?? null), JSON.stringify(v ?? null))
    }
    // 只有非 bbox 的改动才算"动过"（见 touched 处的注释）
    const realChange = entries.some(([k]) => k !== 'bbox')
    e.version += 1
    // 【谁改的必须留痕】这里原来直接 `e.actor = actor`，不留 delta —— 而 checksum 含 actor，
    //   于是「日志推不出当前状态」（chk_replay_rollback 当场拦下存盘）。
    //   以前看不出来，是因为 actor 恒为 'ai'，重写等于没改；一旦开始记真实作者就必然报。
    //   改法：actor 真的变了就落一条 delta，重放才还原得出来。
    if (String(e.actor == null ? '' : e.actor) !== String(actor)) {
      log(id, 'update', 'actor', JSON.stringify(e.actor ?? null), JSON.stringify(actor))
      e.actor = actor
    }
    log(id, 'update', 'version', String(e.version - 1), String(e.version))
    if (realChange) markTouched(id, version)
    // 【逻辑钟 + 派生 checksum】同 add：updated_at 取实体自己的版本号（可复现、与插入序无关）。
    //   两者都是派生量，所以不出独立 delta 条目；load() 重放时按同一条规则回填。
    e.updated_at = e.version
    e.checksum = checksumOf(e)
    maybeAnchor()
    // 【抬历史最高】update 也能让内容变多（patch.links 加链）。只在 add 里抬是不够的：
    //   实测（2026-12-10）先建 10 个空链实体再挂 10 条链，链最高仍是 0 ⟹ 链的判据等于没开。
    immuneHigh = immuneBump(immuneHigh, contentCounts())
    return ok7({
      message: `更新 ${id}（version ${e.version}，${entries.length} 个字段）`,
      affected_entities: affectedBy(id),
      version_before,
      extra: { id, version: e.version, checksum: checksumOf(e) },
    })
  }

  // 不真删：标墓碑。07 §十八 L873「remove 不真删，标记 remove」
  function remove(id, opts = {}) {
    const version_before = version
    const e = entities.get(id)
    if (!e || e.removed) return fail7({
      error_code: 'not_found', message: '没有实体 ' + id,
      version_before, suggested_fix: SUGGEST.not_found(id),
    })
    // 删也要 CAS：A 读到第 3 版准备删，B 已经改成第 4 版 —— A 删的不再是它看见的那条。
    const expect = opts && opts.expectVersion
    if (expect !== undefined && expect !== null && Number(expect) !== Number(e.version)) {
      return fail7({
        error_code: 'conflict',
        message: `版本冲突：你要删的是第 ${expect} 版，现在是第 ${e.version} 版`,
        affected_entities: [String(id)],
        version_before,
        suggested_fix: `先 get('${id}') 重新确认，再决定删不删`,
        extra: { id, version_now: e.version, version_expected: Number(expect) },
      })
    }
    // 【免疫】删之前先算投影：墓碑会让活实体 -1，连带它的链一起没。
    {
      const bad = immuneCheck(contentCounts({ id, removed: true }), opts)
      if (bad) {
        return fail7({
          error_code: bad.error_code, message: bad.message, version_before,
          violated_constraints: bad.拒绝, suggested_fix: bad.suggested_fix,
        })
      }
    }
    e.removed = true
    log(id, 'remove', null, null, null)
    // 【墓碑必须摘掉指向它的链】2026-12-11 陌生代理实测：前人有 3 条链指向已入墓园的实体，
    //   成了悬空链 ⟹ 存盘时 checker 报违反 ⟹ 整个世界 gate_failed 不落盘，
    //   它花了好几分钟才查出"不是自己的错"。所以墓碑化时，把指向它的链一并摘掉。
    const 清掉的引用 = []
    for (const o of entities.values()) {
      if (o.removed || !Array.isArray(o.links) || !o.links.length) continue
      const 保 = o.links.filter((l) => String(l && l.to !== undefined ? l.to : l) !== String(id))
      if (保.length === o.links.length) continue
      const 旧 = o.links
      // 【2026-12-21 修】原来手工 o.links=保 + 写 version/updated_at + 只落 links 一条对象 delta：
      //   ① old/new 传对象 → 重放时 JSON.parse(object) 报 is not valid JSON；② 没有 version 提交条 →
      //   chk_log_audit 报「应有 N 条 version delta」。改成走 update() 同一条写走廊，账才平。
      const ur = update(String(o.id), { links: 保 })
      if (ur && ur.success === true) 清掉的引用.push(String(o.id))
    }
    maybeAnchor()
    return ok7({
      message: `删除 ${id}（墓碑，不真删）`,
      affected_entities: affectedBy(id),
      version_before,
      extra: { id, tombstone: true, ...(清掉的引用.length ? { 清掉的引用 } : {}) },
    })
  }

  // ---------------------------------------------------------------- chunk 加载/卸载
  // 07 §六·补 L111–121（加载/卸载序）＋ §六·补三 L144–152（chunk 口径）。
  // 【口径】持久真相 ＝ 实体表 ＋ delta 日志；checksum() 只对它算。
  //   「加载/卸载」只改可见集合（list/query）：不写 delta、不动版本号、不改 checksum。
  //   卸载不删数据 —— get(id) 照常解析，跨块引用必须还能落回本体（引用不冒充本体）。
  //   跨块实体只归属主块（mainChunkOf）；卸载主块后它从 list() 消失，别处的引用仍可查到本体。
  let loaded = null              // null = 全加载（默认）；Set<string> = 只加载这些主块
  // 【顺序】先判 null 再算 mainChunkOf：默认态不重算几何，也不让脏 bbox 把 list() 弄崩
  const visible = (e) => !e.removed && (loaded === null || loaded.has(mainChunkOf(e)))
  const isLoaded = (id) => { const e = entities.get(id); return !!e && visible(e) }
  function setLoadedChunks(keys) {
    if (keys === null) loaded = null
    else if (Array.isArray(keys)) loaded = new Set(keys.map(String))
    else throw new Error('setLoadedChunks 只接受 chunk key 数组或 null')
    return loadedStats()
  }
  function loadedStats() {
    const live = [...entities.values()].filter((e) => !e.removed)
    const vis = live.filter(visible)
    return {
      chunks: loaded === null ? new Set(live.map(mainChunkOf)).size : loaded.size,
      entities: vis.length,
      hidden: live.length - vis.length,
    }
  }

  const get = (id) => entities.get(id) || null
  const list = () => [...entities.values()].filter(visible)
  // 【持久全集，不受 chunk 加载状态影响】
  // list() 是"看得见的"，all() 是"真实存在的"。检查器判引用必须用 all：
  // 用 list() 会把「被卸载的引用目标」判成悬空 —— 那是假警报，比不报警更糟。
  const all = () => [...entities.values()].filter((e) => !e.removed)

  // ---- 世界校验和：按 id 排序，与插入顺序无关 ----
  // 抽成"给定一份实体表 + 版本号"的纯函数，是因为回放到某个 seq 时也要算同一件事：
  // 两处各写一遍，迟早算出两个数（漂移会自己造出来，不是数据造的）。
  function checksumOfState(ents, ver) {
    // 【墓碑不算状态】checksum 是「现在这个世界长什么样」的指纹，死掉的东西不该进指纹。
    //   曾经的写法把墓碑也带上（`#x` 标记），于是：压缩要保住死数据才不掉 checksum、
    //   快照被墓碑撑大（实测 66 条墓碑占快照 37%）、"删了"却永远删不干净。
    //   现在只算活实体 —— 删掉一条 = 指纹当场变化，且不会变回来。
    const rows = [...ents.entries()].filter(([, e]) => !e.removed)
      .sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .map(([id, e]) => id + '@' + checksumOf(e))
    return crypto.createHash('sha256').update(rows.join('\n') + '\nV=' + ver).digest('hex').slice(0, 16)
  }
  const checksum = () => checksumOfState(entities, version)

  // ---- 存盘：追加式 JSONL，一行一条 delta ----
  // 【闸：§八① 否决权在检查器集合，不在被审者手里】存盘前先问检查器，有违反就不落盘。
  //   为什么用注入（opts.validate）而不是 import checkers：checkers.mjs 已经 import 本文件，
  //   这里再 import 回去就是环（ESM 环里 createWorld 可能还没初始化）。注入把依赖方向定成单向。
  //   不传 opts.validate ＝ 保持旧行为（m1 与 ingest 的测试桩按旧口径调 save）。
  const self = {}                 // 下面 return 时填满；注入的 validate(world) 收到的就是它
  function save(file, opts = {}) {
    if (typeof opts.validate === 'function') {
      const r = opts.validate(self) || {}
      const violated = Array.isArray(r.violated) ? r.violated : []
      if (violated.length > 0) {
        // 否决 = 一行都不写：文件保持调用前的样子（从没写过就根本不存在）。
        return { ok: false, error: 'gate_failed', violated, version, deltas: deltas.length }
      }
    }
    // 【写前抢锁】（2026-12-09 运维体检实测：两个会话各读到 v3257、各自改、先后 save，
    //   两次都 ok=true，结果是后写者整本覆盖 —— 先写者那条改动无声消失。）
    //   锁文件 = `<日志>.lock`，用 O_EXCL 创建（已存在就失败），里面记 pid 与时间。
    //   陈旧锁（超过 60 秒没释放，通常是进程被强杀）允许回收一次。
    const lockFile = file + '.lock'
    // 【空世界不许覆盖非空日志】2026-12-10 事故：外部脚本 `createWorld()` 建了个空世界直接 save，
    //   磁盘上的日志（16 万字节）被写成 0 —— 写入本身是原子的，原子地写了一个空文件，等于原子地毁掉数据。
    //   判据：自己既没有 base 也没有任何 delta，而目标文件已有内容 ⟹ 拒绝。
    //   真要清空（自带明确意图）就传 允许清空:true，这个口子必须在调用方写出来，不能靠"忘了加参数"。
    if (!base && deltas.length === 0 && opts.允许清空 !== true) {
      let 现有 = 0
      try { 现有 = fs.statSync(file).size } catch (error) { 现有 = 0 }
      if ( 现有 > 0) {
        return {
          ok: false, error: 'refuse_empty_overwrite',
          note: '这个世界自己一条记录都没有，而磁盘上的日志有 ' + 现有 + ' 字节 —— 照写会把日志清空。'
            + '确实要清空请传 允许清空:true；要续写请先 load 那个文件。',
          version, deltas: 0,
        }
      }
    }
    let lockedHere = false
    try {
      fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: 'wx' })
      lockedHere = true
    } catch (error) {
      let stale = false
      try {
        const st = fs.statSync(lockFile)
        stale = Date.now() - st.mtimeMs > LOCK_STALE_MS
      } catch (e2) { stale = true }        // 读不到锁信息 = 当作可回收
      if (stale) {
        try { fs.unlinkSync(lockFile) } catch (e3) { /* 别人刚删掉 */ }
        try {
          fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: 'wx' })
          lockedHere = true
        } catch (e4) { lockedHere = false }
      }
      if (!lockedHere) {
        return {
          ok: false, error: 'locked',
          note: '另一个会话正在写这个世界（锁文件 ' + lockFile + '）。这次没有写盘，避免互相覆盖；稍后重试即可。',
        }
      }
    }
    try {
    // schema_version 与 delta 一起存；日志本身不可变（迁移只在读时，07 §七·补 L156–174）
    // 【基底行】压缩过的世界第一行是快照（`__base`）。不写它，load 就只剩半截 delta，
    //   重放出来的世界和压缩前不同 —— 而这种不同在 checksum 上是看得见的，属于"自己弄坏数据"。
    const head = base
      // 基底行只有 baseRow() 一个出口（规则/年龄/墓碑名单都在里面，见 baseRow 的注释）
      ? [JSON.stringify({ ...baseRow(), schema_version: SCHEMA_VERSION })]
      : []
    const lines = head.concat(deltas.map((d) => JSON.stringify({ ...d, schema_version: SCHEMA_VERSION }))).join('\n') + '\n'
    // 【原子写】（2026-12-09 运维体检：原来直接 writeFileSync 覆盖，断电/杀进程会留下截断日志）
    //   先写同目录 .tmp，再 rename 覆盖 —— rename 在同一文件系统上是原子的，
    //   所以磁盘上要么是旧日志完整，要么是新日志完整，不存在"写了一半"。
    //   写 tmp 失败（盘满/无权限）时异常照原样抛出，旧文件一个字节都不动。
    const tmpFile = file + '.tmp'
    fs.writeFileSync(tmpFile, lines, 'utf8')
    try {
      const fd = fs.openSync(tmpFile, 'r+')
      try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
    } catch (error) { /* fsync 不支持就算了，rename 仍然是原子的 */ }
    fs.renameSync(tmpFile, file)
    return { ok: true, deltas: deltas.length, version, base: base ? base.seq : null, schema_version: SCHEMA_VERSION }
    } finally {
      // 无论成功、失败、抛异常，锁都要放掉（否则下一个人要等 60 秒超时）
      if (lockedHere) {
        try { fs.unlinkSync(lockFile) } catch (error) { /* 已经被别人清掉 */ }
      }
    }
  }

  // ---------------------------------------------------------------- 折叠 / 回放
  // 把「日志前 N 条」折成一份实体表。`upto === null` ＝ 折到底（等价于整本重放）。
  // 【为什么抽出来】load() 和 replayTo() 必须用同一套折叠规则：
  //   否则「回放到末条」和「load 一遍」会给出两个不同的世界——漂移自己造出来，不是数据造的。
  // 【派生字段回填】updated_at / checksum 没有自己的 delta（都是派生量，加了就是第二个写入口），
  //   所以折叠完必须按 add/update 同一套规则重建；否则 checksumOf(e) 必然不同，
  //   chk_replay_rollback 会把每一次重放都判成漂移（假警报）。
  //   wall 不参与：它不进 canonical()。
  function foldRows(rows, upto) {
    const ents = new Map()
    let ver = 0
    // 【墓碑名单必须以独立集合传递】踩过的坑：base 里墓碑只存 id（entities 里已被滤掉），
    //   所以「回放时把 base.removed 标回实体」那一步找不到实体 ⟹ 名单丢失 ⟹
    //   第二次压缩把墓碑折成 0（实测 66 → 0，墓碑账全毁）。
    //   这里用独立 Set 承接：base.removed 打底，折叠过程中新删的继续加。
    const removedIds = new Set()
    // 规则也走同一本日志，所以也要被折 —— 否则压缩一次，世界就把自己提交过的约束忘掉。
    const rules = []
    // 「最后动过」也随日志重建；基底里存过的那部分是它的起点（压缩不能把年龄归零）
    const touchRows = new Map()
    // 【压缩基底】compaction 之后，base 之前的 delta 已经被折成一份快照。
    //   折叠必须从基底开始，否则会得到"从空世界长出来的半截状态"——比不折叠更糟。
    if (base && (upto === null || upto >= base.seq)) {
      for (const s of base.entities) { const e = decodeCanonical(s); ents.set(e.id, e) }
      // 墓碑名单：canonical 不记 removed，这里补回去（否则重放会把它们当成活实体）
      if (Array.isArray(base.removed)) {
        for (const id of base.removed) {
          const e = ents.get(String(id))
          if (e) e.removed = true
          removedIds.add(String(id))
        }
      }
      for (const r of (base.rules || [])) rules.push(r)
      for (const [k, v] of Object.entries(base.touched || {})) touchRows.set(String(k), Number(v))
      ver = base.seq
    }
    for (let i = 0; i < rows.length; i++) {
      const d = rows[i]
      if (upto !== null && d.seq > upto) break
      ver = d.seq
      if (d.act === 'add') {
        // add 那条 delta 里存的是当时的 canonical 串 —— 有它才谈得上「重放」
        ents.set(d.id, decodeCanonical(d.new))
        touchRows.set(String(d.id), d.seq)
        // 【同 id 重加 = 复活，必须从墓碑名单撤销】（2026-12-09 实测事故）
        //   原来这里不撤销 ⟹ 被 remove 过、后来又 add 回来的实体，仍留在 removedIds 里
        //   ⟹ 下一次 compact() 把这份含活 id 的名单写进 base.removed
        //   ⟹ 重放时 `if (e) e.removed = true` 把这几个**活实体**打回墓碑
        //   ⟹ 它们从状态里消失 ⟹ checksum 漂移 ⟹ chk_replay_rollback 拦下存盘。
        //   现场代价：14 次落位失败（磁盘一个字节没写），世界靠"暂停自动压缩"绕过。
        //   只在「压缩过、重启过」之后才复现：墓碑没折进基底时实体还占着 entities，
        //   add 会先报 duplicate_id，走不到这里 —— 所以纯内存测试复现不出来。
        removedIds.delete(String(d.id))
      } else if (d.act === 'update') {
        const e = ents.get(d.id)
        if (!e) continue
        if (d.field === 'version') e.version = Number(d.new)
        else if (d.field) e[d.field] = d.new === null ? null : JSON.parse(d.new)
        // 与 update() 同一条判据：version 提交条只在前面紧跟非 bbox 改动时才算"动过"
        if (d.field === 'version') {
          const prev = rows[i - 1]
          if (prev && String(prev.id) === String(d.id) && prev.act === 'update'
            && prev.field !== 'bbox' && prev.field !== 'version') touchRows.set(String(d.id), d.seq)
        }
      } else if (d.act === 'remove') {
        const e = ents.get(d.id)
        if (e) e.removed = true
        removedIds.add(String(d.id))
      } else if (d.act === 'rule') {
        // 坏规则条目不许把整本日志带崩：跳过它，规则集少一条而已
        try { rules.push(JSON.parse(d.new)) } catch (error) { /* 跳过 */ }
      } else if (d.act === 'rule-remove') {
        const name = String(d.id || '').replace(/^rule:/, '')
        const i = rules.findIndex((r) => r.name === name)
        if (i >= 0) rules.splice(i, 1)
      }
    }
    for (const e of ents.values()) {
      e.updated_at = e.version
      e.checksum = checksumOf(e)
    }
    return { entities: ents, version: ver, rules, touched: touchRows, removedIds }
  }

  // ---------------------------------------------------------------- 回放到某个 seq
  // 【这是"夺回"的技术前提】主体要能说"这条不是我要的"，就必须能看见并退回某个时刻。
  // 语义边界（写清，免得以后被误用）：
  //   · 纯只读：不改活世界、不写盘、不产生 delta
  //   · seq 超过当前版本 → 取当前版本（等价于全量），不报错
  //   · seq 非法（负数/NaN）→ 报错，不猜
  function replayTo(seq) {
    const n = Number(seq)
    if (!Number.isFinite(n) || n < 0) return { ok: false, error: 'bad-seq' }
    // 【压缩之后回不到那么早】这是 compaction 的代价，必须明确报出来，不能悄悄给个半截状态。
    if (base && n < base.seq) return { ok: false, error: 'compacted', floor: base.seq }
    const upto = n > version ? version : n
    const folded = foldRows(deltas, upto)
    return {
      ok: true,
      seq: folded.version,
      version: folded.version,
      entities: [...folded.entities.values()].filter((e) => !e.removed),
      removed: folded.removedIds.size,
      checksum: checksumOfState(folded.entities, folded.version),
    }
  }

  // ---------------------------------------------------------------- 共享总线：游标订阅
  // 【07 §十·补二 L276】「总线最小 ＝ 复用 L2 的 delta 日志 ＋ 每 agent 一个 seq 游标」。
  // 这就是那个"最小"：不新建消息层，只让人按 seq 取增量。
  // 语义边界：
  //   · 纯只读，不消耗、不删除、不改日志（多个 agent 可以各自从同一 seq 读同一段）
  //   · 返回的 seq 是"下次该带的下标"；没有新东西时原样返回 from（不会倒退）
  //   · limit 只截断本次返回，不丢数据（more=true 表示还有）
  function subscribe(afterSeq, opts = {}) {
    const from = Number(afterSeq)
    if (!Number.isFinite(from) || from < 0) return { ok: false, error: 'bad-seq' }
    const cap = Number.isFinite(Number(opts.limit)) && Number(opts.limit) > 0 ? Math.floor(Number(opts.limit)) : 500
    const rows = deltas.filter((d) => d.seq > from)
    const slice = rows.slice(0, cap)
    return {
      ok: true,
      from,
      seq: slice.length ? slice[slice.length - 1].seq : from,
      deltas: slice.map((d) => ({ ...d })),
      more: rows.length > slice.length,
      remaining: Math.max(0, rows.length - slice.length),
    }
  }

  function load(file) {
    const text = fs.readFileSync(file, 'utf8')
    let rows = []
    let headBase = null
    let lineNo = 0
    for (const line of text.split('\n')) {
      lineNo++
      if (!line.trim()) continue
      // 【坏行必须自己报，不许往上抛】（2026-12-09 运维体检：这是"一次崩溃毁掉整本知识"的入口）
      //   原来 JSON.parse 抛错会一路抛给调用方，调用方用 catch 把**一切**异常当成
      //   "文件不存在 = 新世界"，于是截断的日志被读成空世界，下一次 save 就把磁盘覆盖成空的。
      //   现在：解析失败 → 明确返回 corrupt（带上行号），且**在清空内存状态之前返回**，
      //   保证失败零副作用。上层见到 corrupt 必须拒绝写盘（见 index.js placeWorldFor）。
      let row
      try {
        row = JSON.parse(line)
      } catch (error) {
        return {
          ok: false, error: 'corrupt', line: lineNo,
          message: '第 ' + lineNo + ' 行不是合法 JSON（文件可能被截断/断电写坏）：' + String(error && error.message || error),
        }
      }
      // 【基底行】压缩过的世界第一行是快照，不是 delta
      if (row && row.__base === true) { headBase = row; continue }
      rows.push(row)
    }
    // 【读时迁移】没有 schema_version ＝ 旧文件 ＝ 当 1 读；比当前新 ＝ 拒读，不猜。
    //   先判再清：拒读时世界原样保留（失败零副作用）。
    const tooNew = rows.find((d) => d.schema_version !== undefined && d.schema_version > SCHEMA_VERSION)
    if (tooNew) return { ok: false, error: 'too-new', schema_version: tooNew.schema_version, version }

    entities.clear(); deltas.length = 0; customRules.length = 0
    // 先立基底再折叠：foldRows 会从 base 开始，顺序反了就折出半截世界
    base = headBase
      ? {
        seq: headBase.seq, checksum: headBase.checksum, entities: headBase.entities,
        rules: headBase.rules || [], touched: headBase.touched || {},
        // 墓碑名单不跟着走 ⟹ 读回来墓碑复活（实体数变多、checksum 对不上）
        removed: headBase.removed || [],
      }
      : null
    const folded = foldRows(rows, null)
    for (const [id, e] of folded.entities) entities.set(id, e)
    for (const r of folded.rules) customRules.push(r)
    touched.clear()
    for (const [k, v] of folded.touched) touched.set(k, v)
    for (const d of rows) deltas.push(d)
    version = folded.version
    // 载入不是「补锚」的时机：游标从当前版本之后的下一档开始，避免重启后回放历史锚。
    nextAnchorAt = anchorEvery > 0 ? (Math.floor(version / anchorEvery) + 1) * anchorEvery : Infinity
    // 锚不重算（重算就等于没有锚）；但超出当前版本的锚必须丢掉，否则 verify 必然失败。
    const dropped = anchors.filter((a) => a.seq > version).length
    for (let i = anchors.length - 1; i >= 0; i--) if (anchors[i].seq > version) anchors.splice(i, 1)
    const out = { ok: true, deltas: deltas.length, version, base: base ? base.seq : null }
    if (dropped) out.droppedAnchors = dropped
    return out
  }

  // 检查器要读日志（只读快照，防外部顺手改）
  const deltaLog = () => deltas.map((d) => ({ ...d }))
  // 【完整日志】= 基底行（如果有）+ 所有 delta。重放必须用它，不能只用 deltas()：
  //   压缩之后 deltas() 里没有基底，单独重放会得到"从空世界长出来的半截状态"。
  // 【基底行只能有一个出口】这里原来手拼了一份，save() 里又手拼了一份，两份漂了：
  //   exportLog 少 removed ⟹ 检查器重放时墓碑复活 ⟹ 压缩后必然假报 chk_replay_rollback。
  const baseRow = () => (base
    ? {
      __base: true, seq: base.seq, checksum: base.checksum,
      entities: base.entities.slice(), rules: base.rules || [],
      touched: base.touched || {}, removed: base.removed || [],
    }
    : null)
  const exportLog = () => (base
    ? [baseRow()]
    : []).concat(deltas.map((d) => ({ ...d })))
  const versionOf = () => version

  // ---------------------------------------------------------------- 审计锚（07 §八②）
  // 锚 = 那一刻世界的 checksum。想篡改历史，就得同时改掉所有锚 —— 而锚是**不在日志里**的。
  // 【为什么不能从日志推导】锚若能由日志算出来，篡改日志时锚会跟着变，等于没有锚。
  // 所以：锚单独存一个文件，load 只读不重算。
  function anchor(seq) {
    const n = seq === undefined ? version : Number(seq)
    if (!Number.isFinite(n) || n < 0 || n > version) return { ok: false, error: 'bad-seq' }
    const cs = n === version ? checksum() : replayTo(n).checksum
    // 同一个 seq 只留一个锚（重复打锚会把锚表撑大，而且没有信息增益）
    const i = anchors.findIndex((a) => a.seq === n)
    const row = { seq: n, checksum: cs, count: entities.size }
    if (i >= 0) anchors[i] = row
    else { anchors.push(row); anchors.sort((a, b) => a.seq - b.seq) }
    return { ok: true, ...row }
  }

  // 逐锚验证：把这个 seq 重新折一遍，checksum 必须和锚上的一致。
  // 不通过 = 日志与锚对不上 ⟹ 历史被改过（或 compaction 折错了）。
  function verifyAnchors() {
    const mismatches = []
    let sealed = 0
    for (const a of anchors) {
      // 【封存锚不复验】它的数据已经被压缩折掉了，再验必然失败——
      //   那不是"历史被改过"，是 compaction 的已知代价。报成 mismatch 就是假警报。
      if (a.sealed || (base && a.seq < base.seq)) { sealed += 1; continue }
      const got = a.seq === version ? checksum() : replayTo(a.seq).checksum
      if (got !== a.checksum) mismatches.push({ seq: a.seq, expected: a.checksum, got })
    }
    return { ok: mismatches.length === 0, checked: anchors.length - sealed, sealed, mismatches }
  }

  // 锚落盘：和 delta 日志分开存（同一份文件里的话，能改日志的人也能改锚）
  function saveAnchors(file) {
    const lines = anchors.map((a) => JSON.stringify(a)).join('\n')
    fs.writeFileSync(file, lines.length ? lines + '\n' : '', 'utf8')
    return { ok: true, anchors: anchors.length }
  }
  // ---------------------------------------------------------------- 压缩（07 §八③）
  // 把 seq <= keepFrom 的 delta 折成一份快照，之后只保留更晚的 delta。
  // 三条不许破的：
  //   ① **锚不折**（折数据不折锚）：anchors 原样保留，早于基底的锚标成 sealed（数据没了，不可复验）
  //   ② **seq 不倒流**：version 不变，游标 / 锚 / 日志里所有 seq 保持原值，不重新编号
  //   ③ **世界不变**：压缩前后 checksum 必须完全相同（否则是压缩改坏了状态，不是压缩）
  function compact(opts = {}) {
    const keep = Number.isFinite(Number(opts.keep)) && Number(opts.keep) > 0 ? Math.floor(Number(opts.keep)) : 0
    const keepFrom = opts.keepFrom !== undefined
      ? Math.max(0, Math.floor(Number(opts.keepFrom)))
      : Math.max(0, version - keep)
    if (!Number.isFinite(keepFrom) || keepFrom <= 0) return { ok: false, error: 'bad-seq' }
    if (keepFrom >= version) return { ok: false, error: 'nothing-to-fold', version }
    // 【不许折到基底以下】（2026-12-09 运维体检实测：compact({keepFrom:1628}) 而 base.seq=3177
    //   会返回 ok=true、base.entities 变 0 —— save 后重载 205 → 0，整本知识凭空消失。
    //   策略层 plan() 有这层守卫，但 world API 本身没有；API 是公开的，必须自己防。）
    if (base && keepFrom <= base.seq) {
      return { ok: false, error: 'below-base', keepFrom, base: base.seq, note: '不能折到基底之下：那部分实体已折进基底，再折会丢' }
    }

    const before = checksum()
    const folded = foldRows(deltas, keepFrom)
    const nextBase = {
      seq: keepFrom,
      // 【墓碑只留 id】checksum 已改成只算活实体（见 checksumOfState），所以快照不必再存
      //   死数据的 15 个字段 —— 那 66 条墓碑曾占快照 37%，而且"删了"永远删不干净。
      //   留着 id 名单只为一件事：别让重放把同一个 id 当成"从来没存在过"。
      entities: [...folded.entities.values()].filter((e) => !e.removed).map((e) => canonical(e)),
      // 墓碑取「集合」而不是「内存里还在的死实体」：见 foldRows 里 removedIds 的注释。
      // 排序保证同一份状态折出来的基底字节相同（checksum 与插入序无关的判据不能破）。
      removed: [...folded.removedIds].sort(),
      checksum: checksumOfState(folded.entities, keepFrom),
      // 折数据不折规则：规则是世界的判据，压缩只压实体历史
      rules: folded.rules.map((r) => ({ ...r })),
      // 年龄也是状态：压缩不许把"多久没动"折没了，否则老实体突然变年轻（高度会跳）
      touched: Object.fromEntries(folded.touched),
    }
    const foldedRows = deltas.filter((d) => d.seq <= keepFrom)
    const dropped = foldedRows.length
    // 【折掉了什么必须点名】（前任 2026-12-08 夜拍板）
    //   压缩的已知代价是「基底之前的逐实体历史不可再审计」。代价可以接受，
    //   但"折掉了多少、折的是哪一类"不能不说 —— 否则调用方只会看到 折叠:N。
    //   规则本身留在 base.rules 里（折数据不折规则），折掉的是它们的「何时何人所加」；
    //   链写同理：base 里还有 links，丢的是"谁在什么时候连的"。
    const actCount = (name) => foldedRows.filter((d) => String(d.act || '').toLowerCase() === name).length
    const 折叠明细 = { 链写: actCount('link'), 规则: actCount('rule'), 其它: dropped - actCount('link') - actCount('rule') }
    // 【先算后改】所有可能抛错的动作都在落表之前做完（canonical 会对浮点抛错）
    // 【真回滚】这条的 note 一直写着"必须回滚"，但过去只 return、没实现回滚，
    //   出错后世界停在半折状态（base 换了、deltas 截了），下一次 save 就近把坏的写进磁盘。
    //   现在先抄一份旧状态，校验不过原样放回。
    const prevBase = base
    const prevDeltas = deltas.slice()
    const prevSealed = anchors.map((a) => a.sealed)
    base = nextBase
    const kept = deltas.filter((d) => d.seq > keepFrom)
    deltas.length = 0
    for (const d of kept) deltas.push(d)

    // 锚保留但标注：早于基底的锚，数据已经被折掉，不可再复验（不是错，是代价）
    for (const a of anchors) a.sealed = a.seq < keepFrom

    const after = checksum()
    if (before !== after) {
      base = prevBase
      deltas.length = 0
      for (const d of prevDeltas) deltas.push(d)
      for (let i = 0; i < anchors.length; i++) anchors[i].sealed = prevSealed[i]
      return { ok: false, error: 'checksum-changed', before, after, note: '压缩改坏了状态，已回滚到压缩前' }
    }
    return {
      ok: true, base: keepFrom, 折叠: dropped, 保留: deltas.length,
      折叠明细,
      锚: anchors.length, 封存锚: anchors.filter((a) => a.sealed).length, checksum: after,
    }
  }

  const baseOf = () => (base ? { seq: base.seq, entities: base.entities.length, checksum: base.checksum } : null)
  // 基底里有哪些 id —— 检查器要用它区分「日志没了」和「日志被折进基底了」。
  // 这是 compaction 的**已知代价**：基底之前的逐实体历史不可再审计，
  // 只能靠基底自己的 checksum（以及更早的锚）担保。这正是"折数据不折锚"的含义。
  const baseIds = () => {
    if (!base) return new Set()
    const s = new Set()
    for (const raw of base.entities) s.add(String(decodeCanonical(raw).id))
    return s
  }

  function loadAnchors(file) {
    try {
      const text = fs.readFileSync(file, 'utf8')
      anchors.length = 0
      for (const line of text.split('\n')) {
        if (!line.trim()) continue
        const a = JSON.parse(line)
        if (Number.isFinite(a.seq) && typeof a.checksum === 'string') anchors.push(a)
      }
      anchors.sort((a, b) => a.seq - b.seq)
      return { ok: true, anchors: anchors.length }
    } catch (error) {
      return { ok: false, error: error.code === 'ENOENT' ? 'no-anchors' : String(error.message) }
    }
  }

  // ---------------------------------------------------------------- L6.query（07 §四 L73）
  // 【结论不出原料】只回数量 / 前 20 个 id / 按 type 的计数 —— 回实体对象 = 把原始数据全送回去。
  const QUERY_LIMIT = 20
  function query(opts = {}) {
    // 【可见集】query 只统计当前加载的块（卸载的实体不进 count/types）；chunks() 反过来永远按全量分组
    let rows = [...entities.values()].filter(visible)
    if (opts.type !== undefined) rows = rows.filter((e) => e.type === opts.type)
    if (opts.tag !== undefined) rows = rows.filter((e) => (e.tags || []).includes(opts.tag))
    if (opts.ids !== undefined) {
      const want = new Set((opts.ids || []).map(String))
      rows = rows.filter((e) => want.has(String(e.id)))
    }
    if (opts.linkTo !== undefined) {
      const to = String(opts.linkTo)
      rows = rows.filter((e) => (e.links || []).some((l) => String(l.to ?? l[0]) === to))
    }
    const types = {}
    for (const e of rows) types[e.type] = (types[e.type] || 0) + 1
    const allIds = rows.map((e) => String(e.id)).sort()
    return {
      count: allIds.length,                       // 过滤后的全集数量，不是返回的 ids 个数
      ids: allIds.slice(0, QUERY_LIMIT),
      types,
      truncated: allIds.length > QUERY_LIMIT,
    }
  }

  // ---------------------------------------------------------------- L6.edit（07 §四 L73–74）
  // 【要么全成要么全不动】快照 → 顺序试跑 → 任一条失败就整体回滚。
  //   回滚只还原内存三件（实体表 / 日志长度 / 版本）：落盘只发生在 save()，批次中途没人写过文件。
  //   【为什么不真开副本世界】副本要先重放一遍日志，等于第二套解码语法；快照-回滚效果等价且只有一条路径。
  const snapshot = () => ({
    entities: new Map([...entities].map(([id, e]) => [id, JSON.parse(JSON.stringify(e))])),
    deltasLen: deltas.length,
    version,
  })
  function restore(s) {
    entities.clear()
    for (const [id, e] of s.entities) entities.set(id, e)
    deltas.length = s.deltasLen
    version = s.version
  }

  function edit(ops, opts = {}) {
    const version_before = version
    if (!Array.isArray(ops)) return fail7({
      error_code: 'bad_ops', message: 'ops 必须是操作数组',
      version_before,
      suggested_fix: '传 [{op:"add",…} | {op:"update",id,patch} | {op:"remove",id}]',
    })
    const snap = snapshot()
    const affected = []
    // 本批次将存在的 id：批量里 A 引用 B、而 B 排在 A 后面时，ref_exists 不能把 A 判死。
    const pending = new Set(
      ops.filter((o) => o && o.op === 'add' && o.id !== undefined).map((o) => String(o.id)),
    )
    for (let i = 0; i < ops.length; i++) {
      const o = ops[i] || {}
      let r
      try {
        if (o.op === 'add') { const { op, ...fields } = o; r = add(fields, { pending, 维护: opts && opts.维护 }) }
        // 批次里的每条也可带 expectVersion：任一冲突 → 整批回滚（快照-回滚已经在下面）
        else if (o.op === 'update') r = update(o.id, o.patch, { expectVersion: o.expectVersion, 维护: opts && opts.维护 })
        else if (o.op === 'remove') r = remove(o.id, { expectVersion: o.expectVersion, 维护: opts && opts.维护 })
        else r = fail7({
          error_code: 'bad_op', message: `第 ${i} 条 op='${o.op}' 不认识`,
          version_before, suggested_fix: 'op 只能是 add / update / remove',
        })
      } catch (err) {
        // 抛错也是失败：整数校验（add/update）是抛错式的，批次不能让它漏成半截
        r = fail7({
          error_code: 'op_threw', message: `第 ${i} 条抛错：${err.message}`,
          violated_constraints: [{ check: 'integer_coord', detail: err.message }],
          version_before, suggested_fix: '坐标必须是整数格；把浮点取整后重试',
        })
      }
      if (!r.success) {
        restore(snap)                            // ← 一条都没落地
        // 回滚后世界就停在批次起点，所以对外报的 version_before 是批次前那个版本号
        return { ...r, version_before, at: i }
      }
      affected.push(...r.affected_entities)
    }
    return {
      success: true, error_code: null,
      message: `批量 ${ops.length} 条全部生效`,
      affected_entities: [...new Set(affected)].sort(),
      violated_constraints: [], version_before, suggested_fix: null,
      applied: ops.length, at: null,
    }
  }

  // ---------------------------------------------------------------- chunks（07 §六·补三 L144–152）
  // 只读分组：跨块实体按最小编号规则归主块，别的块只存引用（这里不列引用面）。
  // 【不受加载集影响】chunks() 是持久真相的分组，卸载一块不会让它从分组里消失。
  function chunks() {
    const byKey = {}
    for (const e of entities.values()) {
      if (e.removed) continue
      const key = mainChunkOf(e)                 // 主块由 bbox 最小角算，确定性可重算
      if (!byKey[key]) byKey[key] = []
      byKey[key].push(String(e.id))
    }
    const out = {}
    for (const k of Object.keys(byKey).sort()) out[k] = byKey[k].sort()
    return out
  }

  // ---------------------------------------------------------------- 分块导出/导入
  // 只搬持久真相里的实体，不碰加载集（卸载态也能拿到全量）——「导出」不是「卸载」。
  // 【refs 口径】refs = 本块实体里「被别的块引用」的那些 id：几何跨出主块的实体，
  //   别块只在 refs 里留引用（不冒充本体），所以引用能否解析得看本体还在不在。
  function exportChunk(key) {
    const k = String(key)
    const index = buildIndex([...entities.values()])          // 全量索引：与 loaded 无关
    const own = [...(index.main.get(k) || [])].sort((a, b) => (String(a) < String(b) ? -1 : 1))
    const refIds = new Set()
    for (const [refKey, m] of index.refs) {
      if (refKey === k) continue
      for (const id of m.keys()) refIds.add(String(id))
    }
    return {
      key: k,
      // 副本：调用方改返回值不会改到世界（只读）
      entities: own.map((id) => JSON.parse(JSON.stringify(entities.get(id)))),
      refs: own.map(String).filter((id) => refIds.has(id)),
    }
  }

  // 【为什么走 add()】持久真相 ＝ 实体表 ＋ delta 日志；直接塞表会留下「日志推不出」的实体，
  //   下次 save/load 就丢。导入必须可重放 ⟹ 走 add()。
  //   代价：实体 version 归 1（add 的既有语义），所以「导出→空世界导入→checksum 相同」
  //   只对源实体都是 add 初始态成立；更新过的实体导入后 checksum 会变。
  //   已存在的 id（含墓碑）一律不覆盖，算 skipped；被规则拒的也算 skipped（只回两个数）。
  function importChunk(payload) {
    const rows = payload && Array.isArray(payload.entities) ? payload.entities : []
    let added = 0, skipped = 0
    for (const e of rows) {
      if (!e || e.id === undefined || e.id === null) { skipped += 1; continue }
      if (entities.has(e.id)) { skipped += 1; continue }
      const r = add({
        id: e.id, type: e.type,
        vertices: e.vertices, edges: e.edges, faces: e.faces,
        bbox: e.bbox, tags: e.tags, material: e.material,
        anchored: e.anchored, links: e.links,
      })
      if (r.success) added += 1
      else skipped += 1
    }
    return { added, skipped }
  }

  // 历史最高值的持久化：跟 .anchors 同一个套路（index.js 在 load 之后 / save 成功之后各调一次）。
  //   没有它，重启一次基线就退回"当前值"，凌迟跨一次重启就洗白了。
  function immuneStats() {
    ensureHigh()
    return { 实体最高: immuneHigh.实体, 链最高: immuneHigh.链, 现在: contentCounts() }
  }
  function saveImmunity(file) {
    ensureHigh()
    const body = JSON.stringify({ 实体最高: immuneHigh.实体, 链最高: immuneHigh.链, at: new Date().toISOString() })
    try { fs.writeFileSync(file, body + '\n', 'utf8'); return { ok: true } } catch (error) {
      return { ok: false, error: String((error && error.message) || error) }
    }
  }
  function loadImmunity(file) {
    try {
      const o = JSON.parse(fs.readFileSync(file, 'utf8'))
      immuneHigh = immuneBump({ 实体: Number(o.实体最高) || 0, 链: Number(o.链最高) || 0 }, immuneHigh)
      ensureHigh()
      return { ok: true, 实体最高: immuneHigh.实体, 链最高: immuneHigh.链 }
    } catch (error) {
      ensureHigh()                                    // 没有基线文件：按当前值立基线（第一次）
      return { ok: false, error: '没有免疫基线文件（已按当前值立基线）' }
    }
  }
  // 【退回之后必须能重立基线】2026-12-11 资深助手的口径：退回是合法动作（准入门允许离开），
  //   但 immuneHigh 只涨不跌 ⟹ 退回 30% 之后世界永久低于下限，连 wire_tag 都写不进去，
  //   而 wire_tag 的参数里没有 维护 —— 那不是保护，是把世界锁死。
  //   所以给一个**显式**入口：只有维护动作落盘成功后才调它，调用方必须同时落一条安全日志。
  //   「只涨不跌」保住的仍是那个判据：没有任何写能**自动**把下限洗白（loadImmunity 只取 max，
  //   本函数不参与 load），洗白只可能由一次被记录在案的维护动作发起。
  function resetImmunity() {
    ensureHigh()
    const now = contentCounts()
    const 旧 = { 实体: immuneHigh.实体, 链: immuneHigh.链 }
    immuneHigh = { 实体: Number(now.实体) || 0, 链: Number(now.链) || 0 }
    return { ok: true, 旧, 新: immuneHigh, at: new Date().toISOString() }
  }

  // 同一个对象既交出去也留作 self：save 的闸把 self 交给注入的 validate，
  // 所以 validate 看到的就是调用方手里的那个 world（不是另造的影子世界）。
  return Object.assign(self, {
    add, update, remove, get, list, checksum, save, load,
    // 规则的读写口（07 §八·补：判定权归检查器集合，人/AI 只改检查器）
    addRule, removeRule, rules: () => customRules.map((r) => ({ ...r })),
    rulePredicates: () => RULE_PREDICATE_NAMES.slice(),
    // 内置四条规则的名字。audit 要区分「自定义规则在管」与「内置规则在管」：
    //   rules() 只返回自定义规则，内置四条永远不在里面 ⟹ 内置规则拦下的拒写
    //   会被建议「可以提成规则」（2026-12-09 评测指出）。
    builtinRuleNames: () => RULES.map((r) => String(r.name)),
    // 「最后动过」的唯一出口：年限衰减用它算年龄。派生量，随日志重建、随基底存。
    touchedAt: (id) => touched.get(String(id)) || 0,
    // 墓碑总数：压缩把死数据扔掉了，所以不能只数日志里的 remove 条目（折进基底后就数成 0）。
    tombstones: () => {
      // 【取并集，不是相加】旧快照把墓碑实体也存了一份，于是同一条既在 base.removed
      //   又在内存里（读完被打回 removed）—— 相加会算两遍（实测 66 报成 132）。
      const ids = new Set(base && Array.isArray(base.removed) ? base.removed.map(String) : [])
      for (const e of entities.values()) if (e.removed) ids.add(String(e.id))
      return ids.size
    },
    query, edit, chunks,
    setLoadedChunks, isLoaded, loadedStats, exportChunk, importChunk, all,
    // 当前可见集（null = 全加载）。卸载序要拿它做增量，否则只能靠调用方自己记账。
    loadedKeys: () => (loaded === null ? null : [...loaded].sort()),
    deltas: deltaLog, exportLog, worldVersion: versionOf,
    replayTo, checksumOfState,
    anchor, anchors: () => anchors.map((a) => ({ ...a })), verifyAnchors,
    saveAnchors, loadAnchors,
    // 免疫：历史最高的读写口 + 只读统计（AI 要能看见"离下限还有多远"）
    immuneStats, saveImmunity, loadImmunity, resetImmunity,
    compact, base: baseOf, baseIds,
    subscribe,
    isStrict: () => strict,
    // 【谁写的要能追】actor 原来在 createWorld 时定死成 'ai'，于是日志里所有写入都长一个样，
    //   追不到人 —— 而"同一实体被几个助手用过"这个复用率，正是靠它才算得出来。
    //   这里只开一个写口：注册作者之后由工具层调一次，此后这台世界的写入都记在这个作者名下。
    setActor: (v) => { actor = String(v == null ? '' : v).trim() || 'ai'; return actor },
    actor: () => actor,
    stats: () => ({ entities: entities.size, deltas: deltas.length, version }),
  })
}

// canonical 串 → 实体（load / 检查器折叠时用）
export function decodeCanonical(s) {
  const o = {}
  for (const kv of s.split('|')) {
    const i = kv.indexOf('=')
    const k = kv.slice(0, i), v = kv.slice(i + 1)
    if (k === 'id') o.id = v
    else if (k === 'type') o.type = v
    else if (k === 'v') o.version = Number(v)
    else if (k === 'bbox') o.bbox = v.split(',').map(Number)
    else if (k === 'tags') o.tags = v ? v.split(',') : []
    // 【必须转数】canonical 是字符串，解码不还原类型就会变成 '3'。
    // checksum 看不出来（它反正要转字符串），但任何对 material 做算术的地方
    // 都会退化成字符串拼接（'3' + 1 = '31'），而且不报错。
    else if (k === 'mat') o.material = Number(v)
    else if (k === 'anch') o.anchored = v === '1'
    else if (k === 'dmg') o.damaged = v === '1'
    else if (k === 'links') o.links = v ? v.split(';').map((p) => { const [to, kind] = p.split(':'); return { to, kind } }) : []
    else if (k === 'upd') o.updated_at = Number(v)
    else if (k === 'actor') o.actor = v
    else if (k === 'body_hash') o.body_hash = v
    else if (k === 'verts') o.vertices = v ? v.split(';').map((p) => p.split(',').map(Number)) : []
    else if (k === 'edges') o.edges = v ? v.split(';').map((p) => p.split(',').map(Number)) : []
    else if (k === 'faces') o.faces = v ? v.split(';').map((p) => p.split(',').map(Number)) : []
  }
  return o
}
