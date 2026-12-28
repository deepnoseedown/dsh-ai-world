// L7 分发（07 §六「两派终端」的消费端 / §十·补二「总线最小」）
// 一句话：把已入世界的知识**按需切出去**，让别的 AI 能消费。
//
// 为什么这么实现：
//   07 §十·补二 已经定了总线最小 = 复用 L2 的 delta 日志 + 每 agent 一个 seq 游标。
//   所以这里不新建消息层、不另造 DTO：游标 + 日志切片就是全部。
//   消费者拿到 delta 就能自己重放出一个同构世界（add 的 new 是 canonical 串，
//   update 的 new 是 JSON 值）——这比导出一份实体快照更小，也自带历史。
//
// 游标语义（三条，写死在这里，免得以后各自解释）：
//   ① 纯只读：不消耗、不删除、不改日志；多个消费者可以各自读同一段。
//   ② 返回的 seq 是「下次该带的游标」；没有新东西时原样返回 after，不倒退。
//   ③ prefix 过滤只影响**本次返回**，不影响游标推进。若整页都被过滤掉，
//      seq 仍然推进到这批的末尾 —— 否则游标会卡在一个永远不匹配的位置上。

const isBaseRow = (d) => !!(d && d.__base === true)

export function worldSummary(world) {
  const b = typeof world.base === 'function' ? world.base() : null
  const st = world.stats()
  let chunks = 0
  try { chunks = Object.keys(world.chunks()).length } catch (error) { chunks = 0 }
  return {
    version: st.version,
    实体: world.all().length,
    chunk: chunks,
    checksum: world.checksum(),
    base: b ? b.seq : null,
  }
}

// 游标拉取：返回 (after, …] 这一段 delta，可选按实体 id 前缀过滤。
export function pullDeltas(world, opts = {}) {
  const after = Number(opts.after === undefined ? 0 : opts.after)
  if (!Number.isFinite(after) || after < 0) {
    return { ok: false, error: 'bad-cursor', message: 'after 必须是非负数（上次返回的 seq）' }
  }
  // 压缩之后，base 之前的历史已经折进快照，拉不出来 —— 明说，不给半截。
  const b = typeof world.base === 'function' ? world.base() : null
  if (b && after < b.seq) {
    return {
      ok: false, error: 'compacted', floor: b.seq,
      message: `after=${after} 早于压缩基底 ${b.seq}，那一段已折进快照；从 ${b.seq} 重新开始`,
    }
  }
  const limit = Number.isFinite(Number(opts.limit)) && Number(opts.limit) > 0
    ? Math.floor(Number(opts.limit)) : 200
  const prefix = opts.prefix === undefined || opts.prefix === null ? '' : String(opts.prefix)

  const log = typeof world.exportLog === 'function' ? world.exportLog() : world.deltas()
  // exportLog 的第一行可能是压缩基底（不是 delta），跳过它 —— 它不是一条可消费的记录。
  const rows = log.filter((d) => !isBaseRow(d) && d.seq > after)
  const hits = prefix ? rows.filter((d) => String(d.id).startsWith(prefix)) : rows
  const slice = hits.slice(0, limit)
  const seq = slice.length
    ? slice[slice.length - 1].seq
    : (rows.length ? rows[rows.length - 1].seq : after)   // 整页被过滤掉也要推进，否则游标卡死

  return {
    ok: true,
    from: after,
    seq,
    deltas: slice.map((d) => ({ ...d })),
    命中: hits.length,
    剩余: Math.max(0, hits.length - slice.length),
    more: hits.length > slice.length,
  }
}
