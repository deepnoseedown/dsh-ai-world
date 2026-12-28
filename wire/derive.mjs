// wire/derive.mjs —— 自动派生（2026-12-13 第6任）
//
// 【做什么】把世界写成 TSV（节点 / 链 / id映射 / 名册标签），前两份交给解释器的 importnodes/importchains 灌进壳网。
//   世界是事实层，壳网是注意层；这里只做「世界 → 壳网」单向，壳网一个字节都不回写世界。
//
// 【为什么放在这里】index.js 的写时触发器（runTriggers）已经是「写完就跑」的被动器官，
//   把这一段做成它的一个内置动作，就不用再起常驻进程（起常驻进程 = 一个关不掉的 daemon）。
//
// 【两条防御】
//   1) 时间下限：默认 90 秒内不重复导出。否则每条 wire_attest 都会 spawn 一次 qiyuan.exe，
//      200 次验证 = 200 次进程 + 200 次重写 1MB TSV，把其它工位的写拖死。
//   2) 幂等：importnodes 本身幂等（重导 = 更新，痕迹保留），所以导出多跑几次不会重复建节点。
//
// 【格式口径】照壳网现有节点，不另发明：
//   @<type> ▸ 验级=<未验/已验/交叉已验/已结算> ▸ 链=出N入M ▸ <标题> ▸ <摘要80字>
//   数字 id = fnv1a32(实体 id) & 0x7fffffff，0 → 1（与 extract.mjs 同算法，不可改）。
//   只导知识链：derives / constrains / ref（succeeds/contains/赞 是结构不是认知）。

import { existsSync, readFileSync, writeFileSync, mkdirSync, statSync, rmSync, renameSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { runtimeRootFor } from './runtime-paths.mjs'

const 记录名 = '导出记录.json'
const 映射名 = 'id映射.tsv'
const 节点名 = '节点_导入.tsv'
const 链名 = '链_导入.tsv'
// 【第四份：名册标签】2026-12-13 d1 补。只挑带「子榜」或「工位:」标签的实体，整行标签按原序摊平：
//   <数字id>\t标签1\t标签2…；第一列与 节点_导入.tsv / id映射.tsv 同键（数字 id），可直接 join。
//   ⚠ 不改前三份的列序与格式：前三份的行仍由下面同一段逻辑生成。
const 名册名 = '名册标签.tsv'
// 【2026-12-15 lead·短表】第五份：一行一实体只两列 <数字id>\t<标签数>，解决名册整行摊平读不进来。
const 名册计数名 = '名册标签计数.tsv'
const 知识链 = new Set(['derives', 'constrains', 'ref'])

const fnv1a = (s, seed = 0x811c9dc5) => {
  // 【必须按 UTF-8 字节算，不是 UTF-16 码元】2026-12-13 第6任实测：
  //   用 charCodeAt（码元）算「子榜·工位7」得 1106684579，壳网里是 1509670872；
  //   换成 Buffer.from(s,'utf8') 逐字节算，两者一致。壳网侧导出器是按字节算的。
  //   ASCII 的 section-* id 两种算法同值，所以这个坑只在中文 id 上显形。
  const b = Buffer.from(String(s), 'utf8')
  let h = seed >>> 0
  for (let i = 0; i < b.length; i++) {
    h ^= b[i]
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h >>> 0
}

export function 数字id(实体id) {
  let n = (fnv1a(String(实体id)) & 0x7fffffff) >>> 0
  return n === 0 ? 1 : n
}

// 【2026-12-21 工位7·lead16】剪幽灵：世界删过的实体，importnodes 只 upsert，不会删它留在壳网的 @节点
//   （实测 section-62ef97846ad7 12-11 删了，壳网 1754302048 还在 → 知识节点 2763−@错1=2762 vs 实体 2761，差1）。
//   只删「内容像导出节点（@ 开头且带 ' ▸ 验级='）且 id 不在本次节点表」的；
//   shell 自建 crystallize 记忆节点（type0 非@）与 @错 一律不动。纯函数，可测。
export function 剪幽灵行(原文, 当前ids) {
  const 行 = String(原文 || '').split('\n')
  const 留 = []
  const 删 = []
  for (const l of 行) {
    if (!l) { 留.push(l); continue }
    const p = l.indexOf('|')
    if (p <= 0) { 留.push(l); continue }
    const 段 = l.split('|')
    if (段.length < 15) { 留.push(l); continue }
    const id = l.slice(0, p)
    const 内容 = String(段[9] || '')
    if (!内容.startsWith('@') || 内容.startsWith('@错') || !内容.includes(' ▸ 验级=')) { 留.push(l); continue }
    if (当前ids && 当前ids.has(id)) { 留.push(l); continue }
    删.push(id)
  }
  return { 行: 留.join('\n'), 删 }
}

function 验级(tags) {
  // 【2026-12-13 用户裁定】「标签逐字在源文件区间内」查的是出处，不是论断真伪 —— 那种东西不许显示成验过。
  //   所以壳网只认三种：已结算（冻结资产）｜有争议（d>0，验被推翻）｜未验。
  //   中间那档「验:n/…/0 但未结算」一律按未验报：没冻结就没有可信承诺，别拿它撑招牌。
  const t = Array.isArray(tags) ? tags : []
  for (const x of t) {
    if (x === '晶:已结算') return '已结算'
  }
  const v = t.find((x) => typeof x === 'string' && x.startsWith('验:'))
  if (!v) return '未验'
  const d = Number(String(v).split('/')[3] || 0)
  return Number.isFinite(d) && d > 0 ? '有争议' : '未验'
}

const 洗 = (s, max) => String(s == null ? '' : s).replace(/[\t\r\n]+/g, ' ').trim().slice(0, max)

// 从世界对象算出三份 TSV 的行（纯函数，不落盘）。world.list() 给的是活实体（墓碑不在内）。
export function 编导出(world) {
  const all = (world.list() || []).filter((e) => e && !e.removed)
  const byId = new Map(all.map((e) => [String(e.id), e]))
  const 入度 = new Map()
  const 出度 = new Map()
  const 链行 = []
  let 总链数 = 0
  for (const e of all) {
    const from = 数字id(e.id)
    let out = 0
    总链数 += (e.links || []).length
    for (const l of (e.links || [])) {
      const kind = String(l.kind || '')
      if (!知识链.has(kind)) continue
      const t = byId.get(String(l.to))
      if (!t) continue
      out++
      出度.set(from, out)
      const to = 数字id(t.id)
      入度.set(to, (入度.get(to) || 0) + 1)
      链行.push(from + '\t' + to)
    }
    if (!出度.has(from)) 出度.set(from, 0)
  }
  const 节点行 = []
  const 映射行 = []
  const 名册行 = []
  // 【2026-12-15 lead·短表】名册标签.tsv 一行摊平十几个字段，76KB 只有 20 行，读不进来。
  //   另出第五份 名册标签计数.tsv：一行一实体、只两列 <数字id>\t<标签数>，与名册同键可 join。
  //   原四份一个字不动（列序与格式是解释器 importnodes 的契约）。
  const 名册计数行 = []
  for (const e of all.slice().sort((a, b) => String(a.id).localeCompare(String(b.id)))) {
    const n = 数字id(e.id)
    const tags = e.tags || []
    // 【2026-12-15 lead·段数护栏】节点的内容列靠 ' ▸ ' 切 5 段（@type / 验级 / 链 / 标题 / 摘要）。
    //   但标签本身可能自带 ' ▸ '——实测 plugin-audit 那条标签是「@错 类=… ▸ 症状=… ▸ 修法=…」，
    //   直接把标题塞进去就变成 7 段，壳网体检数出来「多 2 个 ▸」，看的人以为数据坏了。
    //   所以标题与摘要在进内容列之前，把 ' ▸ ' 换成 ' / '，保证一行永远是 5 段。
    const 去箭头 = (s) => String(s || '').split(' ▸ ').join(' / ')
    const title = 去箭头(洗(tags[0] || e.id, 60))
    // 【2026-12-14 lead8】摘要原固定取 tags[1]（中位 4 字，recall 只能匹配标题）⟹ 改挑 tags[1..] 最长一条（≤80 字）。
    const 摘源 = (tags.slice(1) || []).reduce((长, t) => (String(t).length > String(长).length ? t : 长), '')
    const 摘 = 去箭头(洗(摘源 || tags[1] || '', 80))
    const 级 = 验级(tags)
    const 内容 = '@' + String(e.type || 'section') + ' ▸ 验级=' + 级 + ' ▸ 链=出' + (出度.get(n) || 0) + '入' + (入度.get(n) || 0) + ' ▸ ' + title + ' ▸ ' + 摘
    节点行.push(n + '\t' + String(e.type || 'section') + '\t' + 内容)
    映射行.push(n + '\t' + e.id)
    // 名册：标签里出现「子榜」或「工位:」的实体。单标签上限 500 字——只防 4KB 巨标签撑爆行，
    //   实际标签都远短于此；洗() 已把 \t \r \n 换成空格，列数不会被标签里的制表符打乱。
    if (tags.some((t) => String(t) === '子榜' || /^工位[:：]/.test(String(t)))) {
      名册行.push(n + '\t' + tags.map((t) => 洗(t, 500)).filter(Boolean).join('\t'))
      名册计数行.push(n + '\t' + tags.length)
    }
  }
  return { 节点行, 链行, 映射行, 名册行, 名册计数行, 实体数: all.length, 总链数 }
}

function 读记录(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, 记录名), 'utf8').replace(/^\uFEFF/, ''))
  } catch (error) {
    return null
  }
}

/**
 * 导出 + 灌库。返回回执，不抛（触发器里抛会把一次成功写入变成失败）。
 * @param {object} o
 * @param {string} o.dir      世界目录
 * @param {object} o.world    世界对象
 * @param {Function} o.wuRun  wu-runtime.mjs 的 wuRun
 * @param {number} [o.间隔秒] 时间下限，默认 90
 * @param {boolean} [o.强制]  忽略时间下限（手动重导用）
 */
export async function 派生到壳网({ dir, world, wuRun, 间隔秒 = 90, 版本差阈 = 20, 兜底秒 = 300, 强制 = false, root }) {
  // 导出记录放插件私有 runtime/，不再写进用户工作空间的 _tmp。
  const 出 = join(runtimeRootFor(dir), '派生')
  // 【脏标记】2026-12-13 第5任判：243 条 attest 不逐条触发（每次重导 1243 节点做不起）。
  //   改成攒脏：写世界的一方只 touch 一个空文件 _派生脏（1 次 append，不 spawn 进程），
  //   下次低频写（place/update/wu_world）撞上触发器时优先跑，不受 90 秒下限约束。
  //   本模块只负责「读脏 + 跑完清脏」；touch 由 index.js 各写口做。
  const 脏f = join(runtimeRootFor(dir), '派生', '_派生脏')
  const 脏时 = (() => { try { return statSync(脏f).mtimeMs } catch (error) { return 0 } })()
  const 脏 = 脏时 > 0 && 脏时 > Number((读记录(出) || {}).atMs || 0)
  const 记录 = 读记录(出)
  const 现在 = Date.now()
  // 【2026-12-14 lead8】旧闸只看 90 秒，吞掉 70.5% 导出（写间隔中位 37s）⟹ 两条腿：版本差 ≥20 或距上次 ≥300 秒就导，否则跳过。
  const 用版差 = Number(版本差阈) > 0 ? Number(版本差阈) : 20
  const 用兜底 = Number(兜底秒) > 0 ? Number(兜底秒) : 300
  const 当前版0 = typeof world.worldVersion === 'function' ? world.worldVersion() : null
  const 上次版 = 记录 ? Number(记录.世界版本) : NaN
  const 版本差 = Number.isFinite(Number(当前版0)) && Number.isFinite(上次版) ? Number(当前版0) - 上次版 : null
  const 距上次ms = 记录 && Number(记录.atMs) > 0 ? 现在 - Number(记录.atMs) : null
  if (!强制 && !脏 && 记录 && 距上次ms !== null && 距上次ms < 间隔秒 * 1000
    && !(版本差 !== null && 版本差 >= 用版差) && 距上次ms < 用兜底 * 1000) {
    return {
      ok: true, 跳过: true,
      原因: '距上次导出不足 ' + 间隔秒 + ' 秒，且版本差 ' + (版本差 === null ? '未知' : 版本差) + ' < ' + 用版差,
      上次版本: 记录.世界版本 || null, 版本差,
    }
  }
  const 版本 = typeof world.worldVersion === 'function' ? world.worldVersion() : null
  const checksum = typeof world.checksum === 'function' ? world.checksum() : null
  const t0 = Date.now()
  let 编
  try {
    编 = 编导出(world)
  } catch (error) {
    return { ok: false, error: '编导出失败：' + String((error && error.message) || error) }
  }
  try {
    mkdirSync(出, { recursive: true })
    writeFileSync(join(出, 节点名), 编.节点行.join('\n') + '\n', 'utf8')
    writeFileSync(join(出, 链名), 编.链行.join('\n') + '\n', 'utf8')
    writeFileSync(join(出, 映射名), 编.映射行.join('\n') + '\n', 'utf8')
    writeFileSync(join(出, 名册名), 编.名册行.join('\n') + '\n', 'utf8')
    writeFileSync(join(出, 名册计数名), 编.名册计数行.join('\n') + '\n', 'utf8')
  } catch (error) {
    return { ok: false, error: '写 TSV 失败：' + String((error && error.message) || error) }
  }
  // 灌库：save:true 才会落盘（QIYUAN_NOSAVE=0，见 wu-runtime.mjs:124）
  const 源 = '痛苦 then\n'
    + 'sys:importnodes("' + join(出, 节点名).replace(/\\/g, '/') + '") then\n'
    + 'sys:importchains("' + join(出, 链名).replace(/\\/g, '/') + '") then\n'
  let r
  try {
    r = await wuRun({ source: 源, mode: 'only', save: true, root })
  } catch (error) {
    r = { ok: false, error: String((error && error.message) || error) }
  }
  const 输出 = String((r && (r.stdout || r.输出)) || '')
  const 有警告 = /\[警告\]/.test(输出)
  // 【验收看内容，不看回执】2026-12-13 第6任：条数回执只证明「它声称导了」。
  //   这里导入后回读库：我写出去的那每一个 id，必须真的在库里；缺一个就判失败。
  //   库路径优先取环境变量（解释器分发包会设）；没有就用解释器文档里的默认根，
  //   默认根也不存在就只报「未核」，不假装核过。
  let 核 = null
  if (!有警告) {
    try {
      const 库 = String(process.env.QIYUAN_SHELL_DB || '')
      const db = 库 || join('D:/bianyiqi', 'shell_net.db')
      if (!existsSync(db)) 核 = { 未核: '库文件不存在: ' + db }
      else {
        const raw = readFileSync(db, 'utf8')
        const ids = new Set()
        for (const line of raw.split(/\r?\n/)) {
          const p = line.indexOf('|')
          if (p > 0) ids.add(line.slice(0, p))
        }
        const 缺 = 编.节点行.filter((l) => !ids.has(l.slice(0, l.indexOf('\t'))))
        核 = { 应有: 编.节点行.length, 缺: 缺.length, ...(缺.length ? { 缺样: 缺.slice(0, 3).map((x) => x.slice(0, 24)) } : {}) }
      }
    } catch (error) { 核 = { 未核: '回读库失败: ' + String((error && error.message) || error) } }
  }
  const 核过 = !核 || 核.缺 === 0
  const ok = !!(r && r.ok) && !有警告 && 核过
  // 【2026-12-21 工位7·lead16】清幽灵：importnodes 只 upsert，世界删过的实体其 @节点会永留壳网（差1）。
  //   导入成功才剪；只剪「导出形(@… ▸ 验级=)且 id 不在本次节点表」的；自建记忆/@错 不动。
  let 清幽灵 = null
  if (ok) {
    try {
      const db = String(process.env.QIYUAN_SHELL_DB || '') || join('D:/bianyiqi', 'shell_net.db')
      if (existsSync(db)) {
        const 原文 = readFileSync(db, 'utf8')
        const 当前ids = new Set(编.节点行.map((l) => l.slice(0, l.indexOf('\t'))))
        const 剪 = 剪幽灵行(原文, 当前ids)
        if (剪.删.length) {
          const 临时 = db + '.tmp-' + process.pid
          writeFileSync(临时, 剪.行, 'utf8')
          renameSync(临时, db)
        }
        清幽灵 = { 删: 剪.删.length, ...(剪.删.length ? { 样例: 剪.删.slice(0, 5) } : {}) }
      }
    } catch (error) { 清幽灵 = { 错: String((error && error.message) || error) } }
  }
  const 回执 = {
    at: new Date().toISOString(),
    atMs: Date.now(),
    世界版本: 版本,
    checksum,
    行数: { 节点: 编.节点行.length, 链: 编.链行.length, 映射: 编.映射行.length, 名册: 编.名册行.length, 名册计数: 编.名册计数行.length },
    实体: 编.实体数,
    // 2026-12-20 E728169：链口径写死在同一份导出记录里，避免拿 世界总链 与 TSV 知识链数直接比。
    链口径: {
      只导种类: ['derives', 'constrains', 'ref'],
      导出链: 编.链行.length,
      世界总链: 编.总链数,
      结构链: Math.max(0, 编.总链数 - 编.链行.length),
      说明: 'TSV 只导知识链(derives/constrains/ref)；世界总链含 succeeds/contains/部件/赞 等结构链，两数天然不等，不可直接比',
    },
    stale: false,
    stale口径: 'stale = 当前世界版本 ≠ 本记录.世界版本（或滞后 >20 版）→ 需要重导；本记录落盘时恒 false，读方拿当前版本比',
    耗时ms: Date.now() - t0,
    ok,
    ...(清幽灵 ? { 清幽灵 } : {}),
    ...(核 ? { 回读核: 核 } : {}),
    ...(有警告 ? { 警告: 输出.split(/\r?\n/).filter((x) => /\[警告\]/.test(x)).join(' / ').slice(0, 300) } : {}),
    ...(ok ? {} : { error: 有警告 ? (洗(输出, 300) || '导入有警告') : (!核过 ? ('导入后回读：' + ((核 && 核.缺) || 0) + ' 个 id 不在库里' + (核 && 核.缺样 ? '；样：' + 核.缺样.join(' / ') : '')) : (洗(输出, 300) || String((r && r.error) || '导入未回 ok'))) }),
  }
  // 跑成功就清脏；没成功就留着，下次低频写再跑一次（宁可多导一次，不可漏一批）。
  if (ok) { try { rmSync(脏f, { force: true }) } catch (error) { /* 清不掉不影响本次结果 */ } }
  try { writeFileSync(join(出, 记录名), JSON.stringify(回执, null, 2), 'utf8') } catch (error) { /* 记录写不进不影响导入 */ }
  return { ok, 跳过: false, 节点: 回执.行数.节点, 链: 回执.行数.链, 世界版本: 版本, checksum, 耗时ms: 回执.耗时ms, 错误: ok ? null : 回执.error, 警告: 回执.警告 }
}

// 只读：上次导出记录（给对账/工具读，不触发导出）
export function 读上次导出(dir) {
  const 出 = join(runtimeRootFor(dir), '派生')
  const 记录 = 读记录(出)
  if (!记录) return null
  let 映射行数 = null
  try { 映射行数 = readFileSync(join(出, 映射名), 'utf8').split(/\r?\n/).filter(Boolean).length } catch (error) { /* 映射缺就报 null */ }
  let 文件mtimeMs = null
  try { 文件mtimeMs = statSync(join(出, 映射名)).mtimeMs } catch (error) { /* 同上 */ }
  void existsSync
  return { ...记录, 映射行数, 文件mtimeMs, 目录: 出 }
}
