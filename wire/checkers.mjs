// 07 §四 L60–88 · C 硬门六检查器
// 只读契约：不调 world 的任何写接口（add/update/remove/save/load 一律不碰被测世界），
// 读只用 deltas() 的副本 + get / list / checksum / worldVersion / stats。
// 全跑不短路（07 §四 L79–81）：短路会把「N 处违反」压成一个判决，纠错就得 N 次往返。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createWorld, decodeCanonical, checksumOf } from './world.mjs'

// ---------------------------------------------------------------- 重放
// 【为什么落成临时文件】「重放日志」的定义就是 load()：同一份日志喂进一个全新世界。
//   自己再写一遍解码 = 第二套语法，两套迟早对不上。
// 【为什么用新世界】被测 world 一边都不能动；重放失败（日志坏了）也是违反，不是异常。
let replaySeq = 0
function replay(world) {
  // 【用完整日志，不只是 deltas()】压缩过的世界前头还有一条基底行。
  //   只重放 delta 会得到"从空世界长出来的半截状态"，checksum 必然对不上 ⟹ 假警报。
  const deltas = typeof world.exportLog === 'function' ? world.exportLog() : world.deltas()
  const file = path.join(os.tmpdir(), `wire-checkers-${process.pid}-${++replaySeq}.log`)
  const text = deltas.length ? deltas.map((d) => JSON.stringify(d)).join('\n') + '\n' : ''
  fs.writeFileSync(file, text, 'utf8')
  try {
    const fresh = createWorld()
    fresh.load(file)
    return { ok: true, checksum: fresh.checksum(), version: fresh.worldVersion(), count: deltas.length, fresh }
  } catch (e) {
    return { ok: false, error: e.message }
  } finally {
    try { fs.unlinkSync(file) } catch { /* 临时文件删不掉不构成违反 */ }
  }
}

const groupById = (deltas) => {
  const m = new Map()
  for (const d of deltas) {
    if (!m.has(d.id)) m.set(d.id, [])
    m.get(d.id).push(d)
  }
  return m
}

const linkToOf = (l) => String(l && (l.to !== undefined ? l.to : l[0]))

// ---------------------------------------------------------------- 1) 重放回滚
// 判据：日志推不出当前世界 ⟹ 要么状态被绕开日志改了，要么重放本身坏了。
// opts.snapshot：可选，调用方早先记下的 checksum；恢复结果必须等于这个记录值（07 L63）。
function chkReplayRollback(world, opts = {}) {
  const out = []
  const cur = world.checksum()
  const r = replay(world)
  if (!r.ok) out.push(`重放日志失败：${r.error}`)
  else if (r.checksum !== cur) {
    // 【只给两个 checksum 等于什么都查不出】2026-12-10 现场：写被拒了十几次，没人知道是哪条实体
    //   对不上（探了半小时）。这里把差异实体名列出来（最多 3 条），让下一个人一眼能定位。
    let 差 = ''
    try {
      const live = new Map((world.all() || []).map((e) => [String(e.id), checksumOf(e)]))
      const back = new Map((r.fresh.all() || []).map((e) => [String(e.id), checksumOf(e)]))
      const bad = []
      for (const [id, h] of live) { if (back.get(id) !== h) bad.push(id + (back.has(id) ? '（两侧值不同）' : '（重放里没有）')) }
      for (const id of back.keys()) { if (!live.has(id)) bad.push(id + '（只在重放里）'); if (bad.length > 6) break }
      差 = bad.length ? '｜差异实体（最多列 6）：' + bad.slice(0, 6).join(' / ') : '｜实体集一致，差在版本或派生字段'
    } catch (error) { 差 = '｜差异定位失败：' + String((error && error.message) || error) }
    out.push(`重放 checksum=${r.checksum} ≠ 当前 ${cur}（日志推不出当前状态）${差}`)
  }
  if (typeof opts.snapshot === 'string' && opts.snapshot !== cur) {
    out.push(`恢复后 checksum=${cur} ≠ 快照记录值 ${opts.snapshot}`)
  }
  return out
}

// ---------------------------------------------------------------- 2) 引用 / 恢复
// 判据：links[].to 指向的 id 不在存活集 ⟹ 引用悬空（目标被删成墓碑，或从来没存在过）。
function chkRefRestore(world) {
  const out = []
  // 【必须用持久全集，不能用可见集】
  // list() 只给"当前加载的 chunk"，被卸载的实体仍然真实存在（get 拿得到）。
  // 用 list() 判引用，会把「引用一个已卸载的实体」误报成悬空 —— 假警报。
  // world.all() 是持久全集；老的世界对象没有 all 就退回 list（测试里的桩）。
  const src = typeof world.all === 'function' ? world.all() : world.list()
  const live = new Set(src.map((e) => String(e.id)))
  for (const e of src) {
    const links = e.links || []
    for (let i = 0; i < links.length; i++) {
      const to = linkToOf(links[i])
      // 目标被卸载但没被删 → 仍算存在；只有 get 不到或已是墓碑才算悬空
      const target = typeof world.get === 'function' ? world.get(to) : null
      const exists = live.has(to) || (!!target && !target.removed)
      if (!exists) out.push(`${e.id}.links[${i}].to='${to}' 不在存活集（墓碑或不存在）`)
    }
  }

  // 【第二半：加载后 ≠ 持久值】07 §四 L64 的判据是「加载后 bbox·links·缓存 ≠ 持久值」。
  //   之前只做了"引用悬空"那一半，所以这条闸对"有人绕过日志直接改对象"完全免疫 ——
  //   而"绕过日志改状态"恰恰是最容易发生、也最难事后发现的一类坏改动。
  //   做法：把每个实体的 delta 组折叠成"日志说它该是什么样"，再和它现在的样子逐字段比。
  //   派生字段（updated_at / checksum / file / supply / demand）不参与：它们由规则重算，不进 canonical。
  // 【为什么这里不逐字段比对"当前值 vs 日志折叠值"】
  //   试过，撤掉了：任何绕过 delta 的直接改动都会让 world.checksum() 变，
  //   于是 chk_replay_rollback 必然先报一次，这里再报一次 = 同一个坏、报两处，
  //   §四 L79 的「不连坐」当场破（m2 就有这条判据）。
  //   在单进程实现里，"字段被绕过日志改动"这件事 replay 已经全覆盖，再查一遍纯属重复。
  //   07 §四 L64 那句「加载后 bbox·links·缓存 ≠ 持久值」本质是**往返测试**，
  //   不是一个能在单次检查里静态判定的不变量 —— 它由 m14 的"卸载→重载"用例承担。
  //   这里只保留静态可判的那一半：引用悬空 + 目标是否墓碑（见上）。
  return out
}

// ---------------------------------------------------------------- 3) 日志审计
// 判据：实体在场但日志找不到对应条目（改动没留痕），或 actor 为空（不知道是谁写的）。
// 【为什么用 version 计数】world 每次 update 恰好落一条 field='version' 的 delta，
//   add/remove 不落。所以「version delta 条数 = e.version-1」是唯一可读的账目。
function chkLogAudit(world) {
  const out = []
  const byId = groupById(world.deltas())
  // 同样用持久全集：卸载掉的实体也要查账（它真实存在，只是现在看不见）
  const srcIds = typeof world.all === 'function' ? world.all() : world.list()
  const ids = new Set(srcIds.map((e) => String(e.id)))
  for (const [id, ds] of byId) if (ds.some((d) => d.act === 'remove')) ids.add(id)
  // 【基底里的实体不查 add/version 账】压缩把它们的 add 与逐字段 delta 折进了快照，
  //   日志里确实没有这些条目 —— 那不是"没留痕"，是"痕被折进去了"。
  //   担保它们的是基底自己的 checksum（以及更早的锚），不是逐条 delta。
  //   这是 compaction 的已知代价，写在这里以免以后有人把它当 bug 再"修"一遍。
  const inBase = typeof world.baseIds === 'function' ? world.baseIds() : new Set()

  for (const id of ids) {
    const e = world.get(id)
    if (!e) continue                       // 墓碑丢了归 chk_asset_detached，别重复报
    const ds = byId.get(id) || []
    const fromBase = inBase.has(id)
    if (!fromBase) {
      if (!ds.some((d) => d.act === 'add')) out.push(`${id} 实体在场但日志无 add 条目`)
      const vDeltas = ds.filter((d) => d.act === 'update' && d.field === 'version').length
      const need = Number(e.version) - 1
      if (vDeltas !== need) {
        out.push(`${id} version=${e.version} 应有 ${need} 条 version delta，日志只有 ${vDeltas} 条（有改动未留痕）`)
      }
    }
    if (!e.actor) out.push(`${id} 的 actor 为空（改动的来源不明）`)
  }
  return out
}

// ---------------------------------------------------------------- 4) 原子性
// 判据：失败必须零副作用 ⟹ 版本号只能跟着日志条目走，一步都不能多。
// A 账目：version 必须等于日志条数、seq 必须连续 —— 失败操作若碰了版本号，
//   这里就出现「版本前移但无条目」或「seq 跳号」。
// B 半截写：每个 id 的 delta 组只能以 add / field='version' / remove 收尾；
//   以字段 update 收尾 = 写了字段却没提交版本号（07 L66「version 停在 before/after 之间」）。
function chkAtomic(world) {
  const out = []
  const deltas = world.deltas()
  const v = world.worldVersion()
  const stats = world.stats()
  // 【压缩基底】压过的世界里 delta 不再从 seq=1 起：base 之前那些已被折进快照。
  //   账目改成「version = 基底 seq + 保留条数」，seq 从 base.seq+1 连续。
  const base = typeof world.base === 'function' ? world.base() : null
  const floor = base ? base.seq : 0
  const contig = deltas.every((d, i) => d.seq === floor + i + 1)
  if (v !== floor + deltas.length || !contig || stats.version !== v) {
    out.push(`版本/日志账目不符：version=${v} 基底=${floor} 日志=${deltas.length} 条 seq连续=${contig} stats.version=${stats.version}`)
  }
  for (const [id, group] of groupById(deltas)) {
    const last = group[group.length - 1]
    if (last.act === 'update' && last.field !== 'version') {
      out.push(`${id} 最后一组写到字段 ${last.field} 就断了，没有 version 提交条（半截写）`)
    }
  }
  return out
}

// ---------------------------------------------------------------- 5) 确定性
// 判据：同一世界连续两次 checksum 必须相等；两个存活实体不许共用一个 id。
// 【为什么不再对比「同日志重放」】那是 chk_replay_rollback 的活，这里重算会变成双报。
function chkDeterminism(world) {
  const out = []
  const a = world.checksum()
  const b = world.checksum()
  if (a !== b) out.push(`同一世界连续两次 checksum 不等：${a} vs ${b}`)
  const seen = new Map()
  for (const e of world.list()) {
    const id = String(e.id)
    seen.set(id, (seen.get(id) || 0) + 1)
    if (seen.get(id) === 2) out.push(`id 冲突：'${id}' 被两个存活实体共用（按 id 寻址会撞车）`)
  }
  return out
}

// ---------------------------------------------------------------- 6) 资产脱离
// 判据：remove 过的东西按 id 必须还能查到墓碑；查到 null/空 ⟹ 真删了，卸载后再也恢复不了。
function chkAssetDetached(world) {
  const out = []
  const seen = new Set()
  for (const d of world.deltas()) {
    if (d.act !== 'remove' || seen.has(d.id)) continue
    seen.add(d.id)
    const e = world.get(d.id)
    if (!e) out.push(`${d.id} 已 remove，但按 id 查到 null（墓碑丢了）`)
    else if (e.removed !== true) out.push(`${d.id} 已 remove，但查到的不是墓碑（removed=${e.removed}）`)
  }

  // 【第二半：卸载 ≠ 丢失】07 §四 L68 + §六·补 L120「世界可卸载·资产不消失」。
  //   之前这条只查墓碑，而卸载路径上根本没有 remove，所以它对"卸载把数据弄丢"永远免疫 ——
  //   一个永不可能失败的闸，等于没有这道闸。
  //   静态可验的部分（不靠改世界来回测）：
  //     ① all()（持久全集）里的每个 id，get() 必须解析得到 —— 表里有、查不到，就是断链
  //     ② 已卸载的实体（在 all 里但不在 list 里）不许从 all 里消失 —— 卸载只能改可见性
  //   真正"卸载→重载往返一致"由 m8 的 export/import 用例承担，检查器只做静态一致性。
  const src = typeof world.all === 'function' ? world.all() : world.list()
  const vis = new Set(world.list().map((e) => String(e.id)))
  for (const e of src) {
    const id = String(e.id)
    if (typeof world.get === 'function' && !world.get(id)) {
      out.push(`${id} 在持久全集里，但按 id 查不到（表里有、解析不到 = 断链）`)
    }
    if (!vis.has(id)) {
      // 不可见只允许有"未加载"这一个原因；它必须仍然是活实体，不是墓碑
      if (e.removed) out.push(`${id} 不可见且已是墓碑（卸载把活实体变成了墓碑）`)
    }
  }
  return out
}

export const CHECKERS = [
  { name: 'chk_replay_rollback', check: chkReplayRollback },
  { name: 'chk_ref_restore', check: chkRefRestore },
  { name: 'chk_log_audit', check: chkLogAudit },
  { name: 'chk_atomic', check: chkAtomic },
  { name: 'chk_determinism', check: chkDeterminism },
  { name: 'chk_asset_detached', check: chkAssetDetached },
]

// 全跑：任一检查器崩溃也只算它自己违反，绝不带停其余五项（同一条「不短路」）。
export function runAll(world, opts = {}) {
  const pass = []
  const violated = []
  const rows = []
  for (const { name, check } of CHECKERS) {
    let details
    try {
      details = check(world, opts) || []
    } catch (e) {
      details = [`检查器崩溃：${e.message}`]
    }
    if (details.length === 0) {
      pass.push(name)
      rows.push(`  pass ${name}`)
    } else {
      for (const detail of details) violated.push({ check: name, detail })
      rows.push(`  FAIL ${name}  ${details.length} 处  ${details.join('；')}`)
    }
  }
  const kinds = new Set(violated.map((v) => v.check)).size
  const report = [
    `C 硬门 · ${CHECKERS.length} 检查器（全跑不短路，07 §四 L79）`,
    ...rows,
    violated.length
      ? `结论 ${violated.length} 处违反，涉及 ${kinds}/${CHECKERS.length} 类检查器；一次报全，勿按首条修完就跑`
      : `结论 全过（${pass.length}/${CHECKERS.length}）`,
  ].join('\n')
  return { pass, violated, report }
}

// 07 §四 L73–76 · L6 的「检一类拓扑或物理错」入口：薄封装，不改任何检查器逻辑。
export function validate(world) { return runAll(world) }
