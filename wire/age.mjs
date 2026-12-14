// 年限 / 权重衰减（07 交接单 #9）—— 只留系数。
//
// 【「最后动过」的权威不在这里】它住在 world.mjs 的 touched 表：
//   随 delta 重放重建、随压缩基底一起存。曾经这里有一套「从日志现推」的实现，
//   压缩之后日志头被折掉 → 推出来是 0 → 老实体突然变年轻 → 高度跳变（实测）。
//   所以现在只有一处：world.touchedAt(id)。
//
// 原状：高度只按**入度**长（被依赖就成塔），"多久没动过"不参与任何计算。
// 现在加一条衰减，但必须先解决三个坑，否则它会把世界弄坏：
//
//   ① 不能用墙上时间。checksum 是内容哈希，时间一进公式，"同一份输入跑两次"就不成立。
//      所以年龄用**逻辑钟**：年龄 = 世界版本号 − 该实体最后一次「实质改动」的 seq。
//   ② 不能让高度更新自己续命。高度是 bbox.h，写它要走 update ⟹ 会推高 updated_at ⟹
//      下一次算出来年龄又归零 ⟹ 塔会永远年轻（自供给）。所以年龄只认**非 bbox 的**改动。
//   ③ 半衰期是策略常数，不是实测值。07 §八④ 要求三个数值实测；这条先按 512 起，
//      标成待实测，并在测试里只锁**性质**（单调、有界、age=0 与原式完全相同），不锁那个数。

// 半衰期（世界版本的变化量）。age=HALF 时入度项折半。
const AGE_HALF = 512

// 衰减系数：age=0 → 1（与原来的算式逐字节相同）；age 增大 → 单调减，永不为负。
export function ageFactor(age) {
  const a = Math.max(0, Number(age) || 0)
  return 1 / (1 + a / AGE_HALF)
}

// 年龄 = 世界版本 − 最后动过的 seq。调用方从 world.touchedAt(id) 取后半段。
function ageAt(now, touchedSeq) {
  const n = Number(now)
  const t = Number(touchedSeq)
  if (!Number.isFinite(n) || !Number.isFinite(t) || t <= 0) return 0
  return Math.max(0, Math.floor(n) - t)
}
