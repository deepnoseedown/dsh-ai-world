// 保存前闸 + 备份轮转 + 版本回退告警
//
// 【为什么要这一层】已有的六层兜底全是「事后能救」：
//   追加日志+锚+checksum（能回放）、墓碑（不是硬删）、.bak-prev（上一版还在）、
//   place 空盖满拒绝（不让空世界盖满）、手动 .bak、摘要自检（掉了一眼能看出）。
//   2026-12-10 那次，链从 134→0、实体 298→289，**没有任何一步拒绝**。
//   救得回来不等于没发生；这一层是「事前拦」：动之前先跟上一版比，掉太多就拒写。
//
// 【基线取哪一份】`_世界摘要.json`——它只在上一次**成功**落盘后才重写。
//   所以它天然就是「最后一次好状态」，不需要另存一份基线；被拒的写不会污染它。
//
// 【判据（数字来自需求，不在这里自己拍）】
//   链掉 > 30%   → 拒
//   实体掉 > 10% → 拒
//   版本回退     → 拒（版本只该往前走；变小说明读到了旧的/别人的日志）
//   放行方式     → 调用方传 强制:true；每次放行都写一条 _安全日志.jsonl
//
// 这个模块是纯的（除了显式的文件读写函数），判据能单测。

export const THRESHOLDS = Object.freeze({
  链掉比例: 0.30,
  实体掉比例: 0.10,
})

export const SUMMARY_FILE = '_世界摘要.json'
export const SAFETY_LOG = '_安全日志.jsonl'
const KEEP_BACKUPS = 10

// 【2026-12-13 第6任·k2 对拍】immunity.mjs:55 的同名 pct 会 clamp 到 0，这份不 clamp，
//   于是同一个 -0.5 在两处显示成 "-50.0%" 与 "0.0%"。统一成 clamp：负数比例在这两个模块里
//   只可能来自口径错误，显示成 0 比显示成负百分比更不容易误导。
const pct = (v) => (Math.max(0, v) * 100).toFixed(1) + '%'

// 基线：只认能解析出数字的字段。
//   两种"没有基线"必须分开（2026-12-10 真机验收抓到的）：
//     文件不存在   → 第一次存盘，放行
//     存在但读不懂 → **拒写**（fail closed）
//   原来两种情况都返回"无基线 ⟹ 放行"，于是只要摘要文件被写坏（哪怕只是 PowerShell 加的 BOM），
//   闸就静默失效 —— 而它失效的样子和"世界很健康"完全一样，没人看得出来。
export function readBaseline(fs, join, dir) {
  let txt
  try { txt = fs.readFileSync(join(dir, SUMMARY_FILE), 'utf8') } catch (error) { return { ok: false, 原因: '没有基线' } }
  // BOM 是编码artifact，不是坏数据：先剥再parse（Node 读 utf8 不会替你去掉它）
  if (typeof txt === 'string' && txt.charCodeAt(0) === 0xFEFF) txt = txt.slice(1)
  let raw
  try { raw = JSON.parse(txt) } catch (error) {
    return { ok: false, 坏: true, 原因: '基线存在但读不懂：' + String((error && error.message) || error) }
  }
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null)
  const out = { ok: true, 版本: num(raw.版本), 实体: num(raw.实体), 链: num(raw.链) }
  if (out.版本 == null && out.实体 == null && out.链 == null) {
    return { ok: false, 坏: true, 原因: '基线里一个数字都没有' }
  }
  return out
}

// 判据本体：base = 上一版，now = 这一版。返回 {ok:true} 或 {ok:false, 拒绝:[...]}
export function evaluateShrink(base, now, th = THRESHOLDS) {
  // 基线坏了要拒，不能当"没有基线"放行
  if (base && base.坏) {
    return { ok: false, 坏基线: true, 拒绝: [{ 项: '基线读不懂', 原因: base.原因 }] }
  }
  if (!base || !base.ok) return { ok: true, 无基线: true }
  const 拒绝 = []
  const 指标 = {}

  // 版本回退
  if (base.版本 != null && now.版本 != null && now.版本 < base.版本) {
    拒绝.push({ 项: '版本回退', 上一版: base.版本, 这一版: now.版本 })
  }

  // 链掉
  if (base.链 != null && base.链 > 0 && now.链 != null) {
    const 掉 = (base.链 - now.链) / base.链
    指标.链掉比例 = 掉
    if (掉 > th.链掉比例) {
      拒绝.push({ 项: '链大批量减少', 上一版: base.链, 这一版: now.链, 掉了: pct(掉), 门槛: '>' + pct(th.链掉比例) })
    }
  }

  // 实体掉
  if (base.实体 != null && base.实体 > 0 && now.实体 != null) {
    const 掉 = (base.实体 - now.实体) / base.实体
    指标.实体掉比例 = 掉
    if (掉 > th.实体掉比例) {
      拒绝.push({ 项: '实体大批量减少', 上一版: base.实体, 这一版: now.实体, 掉了: pct(掉), 门槛: '>' + pct(th.实体掉比例) })
    }
  }

  return 拒绝.length ? { ok: false, 拒绝, 指标 } : { ok: true, 指标 }
}

// 拒绝时给调用方的完整形状（写工具直接把它当返回值的一部分）
export function refuseShape(base, verdict, extra = {}) {
  return {
    ok: false,
    error: '保存前闸拒绝：这一版比上一版少得太多，没有落盘',
    拒绝: verdict.拒绝,
    指标: verdict.指标 || null,
    上一版: base && base.ok ? { 版本: base.版本, 实体: base.实体, 链: base.链 } : null,
    怎么办: '确认这是你要的结果，就带 维护: true 再调一次（只认布尔 true）；'
      + '不确定就别强推 —— 磁盘上还是上一版，先读回来对一遍。'
      + '注意：这个进程里内存中的世界已经被改了，只是没写盘。',
    ...extra,
  }
}

// 安全日志：一次一行。拒绝、放行、版本回退都往里写 —— 出事时这是唯一的时间线。
export function appendSafetyLog(fs, join, dir, rec) {
  try {
    fs.appendFileSync(join(dir, SAFETY_LOG), JSON.stringify({ at: new Date().toISOString(), ...rec }) + '\n', 'utf8')
    return true
  } catch (error) { return false }
}

// place 前的快照：`.bak-before-place-<时间>`，只留最近 KEEP_BACKUPS 份。
//   .bak-prev 只保一步：连续几次坏写就把它自己覆盖了（这正是原来的缺口）。
export function snapshotRotate(fs, join, dirname, basename, file, keep = KEEP_BACKUPS) {
  // 精确到秒（14 位）。原来截到 13 位会把秒的个位抹掉，同一个 10 秒窗口内两次 place
  // 会拿到同名文件 → copyFileSync 直接覆盖，等于少一份备份。
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)   // 20261210193245
  let dst = join(dirname, basename + '.bak-before-place-' + stamp)
  try {
    if (!fs.existsSync(file)) return { ok: false, error: '日志文件不存在，没什么可拍的' }
    // 同一秒内连着拍（不该有，但别让它静默覆盖）：加序号
    let n = 1
    while (fs.existsSync(dst)) {
      n += 1
      dst = join(dirname, basename + '.bak-before-place-' + stamp + '-' + n)
    }
    fs.copyFileSync(file, dst)
  } catch (error) {
    return { ok: false, error: String((error && error.message) || error) }
  }
  // 轮转：按文件名里的时间戳排序（同一秒内可能有多份，靠字典序兜底），留最近的 keep 份
  let 删 = 0
  let 留 = []
  try {
    const prefix = basename + '.bak-before-place-'
    const rows = fs.readdirSync(dirname)
      .filter((n) => n.startsWith(prefix))
      .sort()
    留 = rows.slice(-keep)
    for (const n of rows.slice(0, Math.max(0, rows.length - keep))) {
      try { fs.unlinkSync(join(dirname, n)); 删 += 1 } catch (error) { void error }
    }
  } catch (error) { void error }
  return { ok: true, 拍了: dst, 轮转删除: 删, 保留: 留.length, 保留上限: keep }
}
