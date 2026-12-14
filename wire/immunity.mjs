// 世界免疫：不变式判据（纯函数，不碰文件、不认 ctx）
//
// 【为什么放进 world.mjs 的写入口，而不是工具层】
//   工具层是 17 个门，门是"记得关"的；写入口是 1 条走廊，走廊关着就是关着。
//   新加的工具、套娃插件、将来的任何调用方，只要它改世界，就一定走这条走廊。
//
// 【管什么、不管什么】这条线是「世界内编程依然成立」的关键：
//   管   实体数 / 链数      —— 内容，删了就只能靠备份找回
//   不管 bbox / 坐标 / 高度  —— 派生量，可按规则重算（wu_world 一次挪 300 个实体 = 合法操作）
//   所以判据只数"内容"，不看"命令数"，也不看位置。
//
// 【跟上一版比是不够的】上一版的闸（index.js 的保存前闸）只跟"上一次成功"比：
//   136 → 129（放行）→ 基线变成 129 → 122（放行）→ …… 每次 5%，一路掉到 0，
//   每一步都合法。破坏世界的真实方式不是一刀，是凌迟。
//   所以这里比的是**历史最高值（high water）**：基线只会涨不会跌，脱落是累积的。

export const IMMUNE = Object.freeze({
  实体下限比: 0.90,   // 活实体 < 历史最高 × 0.90 → 拒
  链下限比: 0.70,     // 链总数 < 历史最高 × 0.70 → 拒
})

// 数内容。任何实现只要给出 {实体, 链} 两个数就能判。
export function judge(high, now, th = IMMUNE) {
  const 拒绝 = []
  const h = high && typeof high === 'object' ? high : {}
  const n = now && typeof now === 'object' ? now : {}
  const 实体最高 = Number(h.实体) || 0
  const 链最高 = Number(h.链) || 0
  const 实体 = Number(n.实体) || 0
  const 链 = Number(n.链) || 0

  if (实体最高 > 0) {
    const 下限 = 实体最高 * th.实体下限比
    if (实体 < 下限) {
      拒绝.push({
        项: '活实体低于历史最高的下限',
        历史最高: 实体最高, 现在: 实体, 下限: Math.round(下限),
        掉了: pct(1 - 实体 / 实体最高),
      })
    }
  }
  if (链最高 > 0) {
    const 下限 = 链最高 * th.链下限比
    if (链 < 下限) {
      拒绝.push({
        项: '链总数低于历史最高的下限',
        历史最高: 链最高, 现在: 链, 下限: Math.round(下限),
        掉了: pct(1 - 链 / 链最高),
      })
    }
  }
  return 拒绝.length ? { ok: false, 拒绝 } : { ok: true }
}

function pct(v) { return (Math.max(0, v) * 100).toFixed(1) + '%' }

// 历史最高只涨不跌。任何一次成功的写之后调它。
//   ⚠ 这里是"只涨"的全部实现：如果哪天有人让它能跌，凌迟就又回来了。
export function bumpHigh(high, now) {
  const h = high && typeof high === 'object' ? high : {}
  const n = now && typeof now === 'object' ? now : {}
  return {
    实体: Math.max(Number(h.实体) || 0, Number(n.实体) || 0),
    链: Math.max(Number(h.链) || 0, Number(n.链) || 0),
  }
}

// 豁免（维护模式）时的报错形状：调用方拿到它就是"被拦了"，要显式带 维护:true 再来。
export function refuseShape(high, now, 拒绝, 维护可用 = true) {
  return {
    error_code: 'immune_floor',
    message: '免疫闸拒绝：这一写会让世界的内容低于历史最高的下限（世界内操作默认破坏不了世界）',
    拒绝,
    历史最高: { 实体: Number(high && high.实体) || 0, 链: Number(high && high.链) || 0 },
    现在: { 实体: Number(now && now.实体) || 0, 链: Number(now && now.链) || 0 },
    suggested_fix: 维护可用
      ? '确认这是维护动作（清墓碑/整片重建/迁移），就带 维护:true 再调一次；它会在回执里带上 豁免:true 并落一条安全日志'
      : '这个调用方没有维护模式，只能改小一点再来',
  }
}
