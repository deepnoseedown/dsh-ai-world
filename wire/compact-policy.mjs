// 压缩的自动调度（07 §八③「无界增长必须有淘汰」+ 交接单 #14）
// 交接单原话：world.compact({keep}) 有，但没人定期调用，日志会一直长。
// 这里只回答一个问题：**什么时候折**。
//
// 口径（写死在这里，免得以后各处分头拍数）：
//   · 保留 keep 条，默认 64 —— 就是 m15 实测出来的审计锚间隔。
//     保留量小于锚间隔，等于每次压缩都把最后一段的锚也封存掉，锚就白打了。
//   · 触发点 = keep × ratio，默认 4 —— 这是**摊销**参数：每条 delta 平均最多被重写 ratio 次。
//     用绝对条数会随世界规模漂移（别人装一份 1 万条的知识，阈值立刻失效），摊销比不会。
//   · 只看逻辑量（delta 条数、version），不读墙上时间 —— 时间一进判定，
//     同一个世界两次运行就会一个折一个不折，checksum 随之漂移。
//
// 与锚的关系：compact 会把早于基底的锚标 sealed（不可复验，不是 mismatch）。
//   这是「折数据不折锚」的已知代价，m16 已经锁过；这里只保证不折掉最后一个锚。

export const POLICY = { keep: 64, ratio: 4 }

export function plan(world, opts = {}) {
  const keep = Number.isFinite(Number(opts.keep)) && Number(opts.keep) > 0
    ? Math.floor(Number(opts.keep)) : POLICY.keep
  const ratio = Number.isFinite(Number(opts.ratio)) && Number(opts.ratio) > 0
    ? Math.floor(Number(opts.ratio)) : POLICY.ratio
  const deltas = world.stats().deltas
  const version = world.worldVersion()
  const base = typeof world.base === 'function' && world.base() ? world.base().seq : 0
  const threshold = keep * ratio
  const keepFrom = version - keep
  // 两个条件缺一不可：够多才折；新鲜段够长才折（否则会反复折出空基底）
  const fold = deltas > threshold && keepFrom > base
  return {
    fold, deltas, version, base, keep, ratio, threshold, keepFrom,
    reason: fold
      ? `日志 ${deltas} 条 > ${threshold}（keep ${keep} × ratio ${ratio}），折到 seq ${keepFrom}`
      : (deltas <= threshold ? `日志 ${deltas} 条，未到 ${threshold}` : `新鲜段不足 ${keep} 条`),
  }
}

// 需要就折。返回里始终带 plan，调用方能看到「为什么折/为什么没折」。
export function autoCompact(world, opts = {}) {
  const p = plan(world, opts)
  if (!p.fold) return { ok: true, compacted: false, plan: p, reason: p.reason }
  const r = world.compact({ keepFrom: p.keepFrom })
  return { ...r, compacted: r.ok === true, plan: p }
}
