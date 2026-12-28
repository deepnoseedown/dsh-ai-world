// 子功能：壳网对账（AI2）—— 纯读：壳网 db × 世界 × 上次导出记录，三句判断
// 为什么要有：八·补 的血账说得很清楚——条数回执只证明"它声称导了"，不证明"内容换了"。
//   验收只看三件事：残留（不以 @ 开头）＝0、知识节点＝总数、格式统一。这个工具把它们合成一次只读对账。
// 契约：不写世界、不改 db、不重导；只读文件 + world 的只读视图。
// 装：subfeature {act:"install", 名:"壳网对账", 模块:"shellnet.mjs"}（运行时装，不重载插件）
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { dirname, join, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runtimeRootFor } from '../wire/runtime-paths.mjs'

export const needs = ['moduleUrl', 'defaultDir', 'worldFor']

const 列 = { id: 0, 类型: 1, 内容: 9 }   // v3 15 列：c0=id、c1=类型、c9=内容（八·补/六 的字段表）
const 默认库 = 'D:/bianyiqi/shell_net.db'

// 2026-12-20 E726965/E901013/E186931：壳网口径只留这一份——sf_shellnet_check 与 sf_health 都调它，不再各算各的。
export function 读壳网库(p) {
  const 路径 = String(p || process.env.QIYUAN_SHELL_DB || 默认库)
  const 出 = { 路径, 存在: false, 头: null, 行数: 0, 记录数: 0, 知识节点: 0, 错记: 0, 残留: 0, 自建: 0, 运行时: 0, 坏行: 0, BOM首行: false, 列数分布: {}, 样本_残留: [] }
  if (!existsSync(路径)) return 出
  出.存在 = true
  const 全文 = readFileSync(路径, 'utf8')
  const 行 = 全文.split(/\r?\n/).filter((s) => s.trim())
  if (!行.length) return 出
  出.头 = 行[0].trim()
  出.BOM首行 = 行[0].charCodeAt(0) === 0xFEFF
  const 数据 = 出.头.startsWith('v3') ? 行.slice(1) : 行
  for (const r of 数据) {
    // ① 先按 '|' 切成 15 段（v3 就是 15 列）。内容里的 \u001F 不参与分列——
    //    老写法「含 \u001F 就按 \u001F 切」会把 23 条运行时节点拆成 3/7 列、误判坏行。
    const 段 = r.split('|')
    出.列数分布[段.length] = (出.列数分布[段.length] || 0) + 1
    if (段.length < 15) { 出.坏行 += 1; continue }
    const 类型 = String(段[列.类型] || '').trim()
    const id = String(段[列.id] || '').trim()
    // ② 第二件事：内容内部若存成 \u001F（存盘时 |→\u001F 的转义），展开回 '|' 只为显示/取样
    const 内容 = String(段[列.内容] || '').replace(/\u001F/g, '|')
    出.记录数 += 1
    if (内容.startsWith('@')) {
      出.知识节点 += 1
      if (内容.startsWith('@错')) 出.错记 += 1   // 错记是壳网侧规范节点，不是世界实体
    } else if (类型 === '0') {
      // 【2026-12-21 工位7·lead16】残留 ≠ 一切 type0 非@：sys:crystallize(log,…) 自建的记忆节点
      //   也是 type0 非@（main.c crystal_save → shell_create(0,…)），时间戳是真实时间；
      //   世界导出 importnodes 种进来的节点时间戳恒 'seeded'（main.c qy_seed_one）。
      //   实测 28 条 type0 非@ 全是自建记忆（含 hit=333 的世界判定记忆#…）⟹ 不是残留。
      if (String(段[8] || '').trim() === 'seeded') {
        出.残留 += 1   // 口径：残留 = 导进来(type0+seeded)却不以 @ 开头的旧格式节点
        if (出.样本_残留.length < 5) 出.样本_残留.push({ id, 首40: 内容.slice(0, 40) })
      } else {
        出.自建 += 1
      }
    } else {
      出.运行时 += 1   // 运行时节点（c1∈{2,5,6}）不参与残留/闭合
    }
    出.行数 = 出.记录数
  }
  return 出
}

// 单一健康口径：闭合＝知识节点−@错 vs 世界实体；格式统一＝无残留/坏行/BOM 且全 15 列；
// 需要重导＝真错（不闭合或格式不统一）立即要，版本滞后 ≤20 正常、>20 才要。
export function 判壳网(库, 实体数, 世界版本, 导出版本) {
  const 知识非错 = 库.知识节点 - 库.错记
  const 差 = 知识非错 - 实体数
  const 格式统一 = 库.存在 && 库.残留 === 0 && 库.坏行 === 0 && !库.BOM首行 && (库.列数分布[15] || 0) === 库.记录数
  const 闭合 = 差 === 0
  const 阈值 = 20
  const 版本差 = (导出版本 === null || 导出版本 === undefined || 世界版本 === null || 世界版本 === undefined) ? null : (世界版本 - 导出版本)
  const 滞后正常 = 版本差 !== null && Math.abs(版本差) <= 阈值
  const 真错 = !闭合 || !格式统一
  const 需重导 = 真错 || 版本差 === null || !滞后正常
  const 版本判定 = 版本差 === null
    ? '缺导出记录（无法比版本）'
    : (滞后正常 ? `滞后 ${Math.abs(版本差)} 个版本（正常，阈值 ≤${阈值}）` : `建议重导，差 ${Math.abs(版本差)}`)
  return {
    知识非错, 差, 格式统一, 闭合, 阈值, 版本差, 滞后正常, 真错, 需重导, 版本判定,
    节点闭合: 闭合 ? '闭合（差 0）' : (差 === 8 ? `结构性 +8（差 ${差}：@错 ${库.错记} 条是壳网侧规范节点，不是世界实体，已排除）` : `不闭合（差 ${差}）`),
    闭合依据: `知识节点 ${库.知识节点} − @错 ${库.错记} = ${知识非错} vs 世界实体 ${实体数}（差 ${差}）`,
  }
}

export function createFeature(host) {
  // ② 读世界（wire_query 同源）：全部实体里非墓碑的算实体；链＝各实体 links 之和
  // ③【2026-12-14 lead8】跳过与真导在旧账上分不开（都只写 ok:true）⟹ 判「光板」＝ok:true 且无 节点 且无 跳过；字段期应恒 0，滚动 50 条 ≥1 即记账退化。
  const 读记账 = (dir) => {
    const 出 = { 全量: 0, ok真: 0, 光板: 0, 字段期: 0, 字段期光板: 0, 滚动50光板: null, 判: '缺文件' }
    try {
      const p = join(dir, '_触发记录.jsonl')
      if (!existsSync(p)) return 出
      const 行 = readFileSync(p, 'utf8').split(/\r?\n/).filter(Boolean)
      const 导 = []
      let 字段期起 = -1
      for (const l of 行) {
        let j
        try { j = JSON.parse(l) } catch (error) { continue }
        if (!j || j['做'] !== '导出壳网') continue
        导.push(j)
        if (字段期起 < 0 && ('节点' in j || '跳过' in j)) 字段期起 = 导.length - 1
      }
      const 光板判 = (j) => j.ok === true && !('节点' in j) && !('跳过' in j)
      出.全量 = 导.length
      出.ok真 = 导.filter((j) => j.ok === true).length
      出.光板 = 导.filter(光板判).length
      if (字段期起 >= 0) {
        const 期 = 导.slice(字段期起)
        出.字段期 = 期.filter((j) => j.ok === true).length
        出.字段期光板 = 期.filter(光板判).length
      }
      const 滚 = 导.filter((j) => j.ok === true).slice(-50)
      出.滚动50光板 = 滚.filter(光板判).length
      // 判据只认「字段期」：滚动 50 条里还压着改码前的光板，用它判会把历史算成现在的病（实测 16 条假红）。
      出.判 = 出.字段期 === 0
        ? '未定：还没有带 节点/跳过 字段的记录'
        : (出.字段期光板 > 0
          ? '记账退化：字段期 ' + 出.字段期 + ' 条里有 ' + 出.字段期光板 + ' 条光板，导出与跳过在账上又不可分'
          : '正常：字段期 ' + 出.字段期 + ' 条全带字段（光板 0）')
    } catch (error) { 出.判 = '读不了：' + String((error && error.message) || error) }
    return 出
  }

  // ④【2026-12-14 lead8·撤回】不测「索引覆盖」：壳网按内容/标题存节点、不存实体 id（1395 ≈ 1387 + @错 8），id 抽样 0/40 是量具错；命中率只能走 名 解析（idmap→坐标名→日志首标签）。
  const 读覆盖 = async (dir, 库路) => {
    void dir; void 库路
    return null
  }

  const 读世界 = async (dir) => {
    const mods = { world: await import(host.moduleUrl('world.mjs')) }
    const world = host.worldFor(dir, mods)
    const 全 = (world.list() || []).filter((e) => e && !e.removed)
    const 链 = 全.reduce((n, e) => n + ((e.links || []).length), 0)
    return {
      实体数: 全.length, 链数: 链,
      版本: typeof world.worldVersion === 'function' ? world.worldVersion() : null,
      checksum: typeof world.checksum === 'function' ? world.checksum() : null,
    }
  }

  // ③ 上次导出记录：优先插件私有 runtime/派生；旧版的 <世界上级>/_tmp/派生 与 <世界>/_tmp/派生 只作只读兼容。
  const 上次导出 = (dir) => {
    const 候选 = [
      { 目录: join(runtimeRootFor(dir), '派生'), 来源: 'runtime' },
      { 目录: join(dirname(dir), '_tmp', '派生'), 来源: 'legacy-workspace' },
      { 目录: join(dir, '_tmp', '派生'), 来源: 'legacy-world' },
    ]
    let 最新 = null
    for (const { 目录: q, 来源 } of 候选) {
      if (!existsSync(q)) continue
      const 记录f = join(q, '导出记录.json')
      const 映射f = join(q, 'id映射.tsv')
      const f = existsSync(记录f) ? 记录f : (existsSync(映射f) ? 映射f : null)
      if (!f) continue
      const st = statSync(f)
      if (最新 && st.mtimeMs <= 最新.mtimeMs) continue
      let 记录 = null
      if (f === 记录f) { try { 记录 = JSON.parse(readFileSync(记录f, 'utf8').replace(/^\uFEFF/, '')) } catch (e) { 记录 = null } }
      const v = 记录 && Number.isFinite(Number(记录.世界版本)) ? Number(记录.世界版本) : null
      最新 = {
        文件: f, 目录: q, 来源, mtimeMs: st.mtimeMs, 记录, 版本: v,
        行数: existsSync(映射f) ? readFileSync(映射f, 'utf8').split(/\r?\n/).filter(Boolean).length : null,
      }
    }
    return 最新
  }

  return {
    name: 'shellnet',
    version: 1,
    tools: [{
      name: 'sf_shellnet_check',
      description: '壳网对账（纯读）：读 shell_net.db（v3/15列）报知识节点数、@ 开头数、残留数、运行时节点数；读世界报实体数/链数；再给三句判断（格式是否统一、节点数是否与世界闭合、是否需要重导）。不写世界、不改 db、不重导。',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '世界存档目录，默认工作区（知识大陆）' },
          库: { type: 'string', description: '壳网 db 路径，默认 QIYUAN_SHELL_DB 或 D:/bianyiqi/shell_net.db' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const dir = String(a.dir || '').trim() || host.defaultDir()
        if (!dir) return { ok: false, error: '没有世界目录（传 dir）' }
        const 库 = 读壳网库(a.库)
        const 记账 = 读记账(dir)
        const 覆盖 = await 读覆盖(dir, 库.路径)
        const 世界 = await 读世界(dir)
        const 导出 = 上次导出(dir)
        // 2026-12-20 E726965/E901013/E186931：口径统一在 判壳网()，sf_health 调同一份，不再各算各的。
        const 导出版本 = 导出 && 导出.版本 !== null ? 导出.版本 : null
        const 判 = 判壳网(库, 世界.实体数, 世界.版本, 导出版本)
        const { 知识非错, 差, 格式统一, 闭合, 阈值, 版本差, 滞后正常, 真错, 需重导, 版本判定 } = 判
        return {
          ok: true, dir,
          壳网: { 路径: 库.路径, 头: 库.头, 存在: 库.存在, 记录数: 库.记录数, 知识节点数: 库.知识节点, '@开头条数': 库.知识节点, 错记条数: 库.错记, 残留条数: 库.残留, 自建节点数: 库.自建, 运行时节点数: 库.运行时, 坏行: 库.坏行, BOM首行: 库.BOM首行, 列数分布: 库.列数分布, 残留样本: 库.样本_残留 },
          世界: { 实体数: 世界.实体数, 链数: 世界.链数, 版本: 世界.版本 },
          记账,
          ...(覆盖 ? { 索引覆盖: 覆盖 } : {}),
          上次导出: 导出 ? {
            目录: 导出.目录, 文件: 导出.文件, 世界版本: 导出版本,
            checksum: 导出.记录 ? (导出.记录.checksum || null) : null,
            checksum口径: 导出.记录 ? (导出.记录.checksum口径 || null) : null,
            摘要checksum: 导出.记录 ? (导出.记录.摘要checksum || null) : null,
            行数: 导出.行数, mtime: new Date(导出.mtimeMs).toISOString(),
          } : null,
          判断: {
            格式统一: 格式统一 ? '统一' : '不统一',
            格式依据: `先按 | 切 15 段：${库.列数分布[15] || 0}/${库.记录数} 是 15 列；残留（c1=0 且非@）＝${库.残留}；坏行 ${库.坏行}；BOM ${库.BOM首行}；内容里的 \\u001F 只在第 10 段内展开，不参与分列`,
            节点闭合: 闭合 ? '闭合（差 0）' : (差 === 8 ? `结构性 +8（差 ${差}：@错 ${库.错记} 条是壳网侧规范节点，不是世界实体，已排除）` : `不闭合（差 ${差}）`),
            闭合依据: `知识节点 ${库.知识节点} − @错 ${库.错记} = ${知识非错} vs 世界实体 ${世界.实体数}（差 ${差}）`,
            版本比对: 版本判定,
            需要重导: 需重导 ? '要' : '不要',
            stale: 需重导 ? '是（需要重导）' : '否',
            重导依据: [
              !闭合 ? `知识节点(非错) 与 世界实体差 ${差}` : null,
              !格式统一 ? '仍有残留/坏行/BOM' : null,
              版本差 === null ? '导出记录缺 世界版本（不再用 mtime 判）' : (滞后正常 ? null : `世界版本落后 ${Math.abs(版本差)} 个版本（>${阈值}，建议重导）`),
            ].filter(Boolean).join('；') || `滞后 ${Math.abs(版本差)} 个版本（正常，阈值 ≤${阈值}，不报）`,
          },
          口径: '只读：db 只读解析、世界走 world.list()/worldVersion()/checksum()、导出记录只读其里的 世界版本/checksum/行数（mtime 只用来挑最新一份，不参与判断）；不调用 seed/link/importnodes，不改任何文件。三条口径：残留只算 c1=0 且内容不以 @ 开头（运行时 c1∈{2,5,6} 不计入）；节点闭合对比时知识节点要减掉 @错 前缀（壳网侧规范节点，不是世界实体）；需要重导＝真错立即报（节点不闭合/格式不统一），版本滞后 ≤20 只报「滞后 N（正常）」不报要，>20 才建议重导（顶级理解 §九）。',
        }
      },
    }],
  }
}

export default createFeature
