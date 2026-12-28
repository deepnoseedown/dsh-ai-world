// 世界物化 · P1a
//
// 把 wire 世界的实体编译成一段吾语源码（快照块），再编译一段导出块把槽值打回 stdout。
// 依据：08-吾语植入·蓝图.md 决定 1（字面量进 / 浮点出）/ 决定 2（实体＝轨迹，base+i）
//
// 施工约束（全是实测撞出来的，别改回去）：
//   R9  建节点那一段里不许插 explore/weigh/记日志——它们每次吃掉一个 id，base+i 会全错位
//   R10 vset/vget 的 id 参数写裸数字是「字面节点号」，要寄存器里的 id 必须写 regN
//   R10 vget 指向不存在的节点时静默无输出、不报错 ⟹ 导出块必须能按行数校验
//   槽   普通程序里槽 0..11 全可用（实测 10/20/30/40/50/60/110 全回读正确）
//        【2026-12-09 更正】「槽号写死只槽 0 有效、只针对库定义体」这条旧注记**已过期**：
//        实测库体里 `sys:math(set, #wave, #amber)` 能用参数当槽号（`算一算(6)` → 42.000）。
//        根因是 vset/vget 原来只吃字面量，2026-12-08 已修。
//        但**值位仍不可动态**：`math` 的"值"只吃字面量或写死的 regN，且 `get` 只打印不回写、
//        没有 copy 原语 ⟹ 「节点=行、12 槽=列」的**表聚合在寄存器层写不出来**，
//        真正的表能力在壳网层（vset/vget 的 id 与槽号都吃 regN）。

// 实体字段 → 槽位（沿用 10 号 实体库/A 契约的落位习惯）
const SLOT = {
  x: 0, y: 1, z: 2, w: 3, h: 4, d: 5,
  type: 6, material: 7, anchored: 8, version: 9, damaged: 10, actor: 11,
}
const SLOT_COUNT = 12

// 单次运行的安全批量。实测（2026-12-08）：
//   N=30  → 360/360 全对（6/6 次）
//   N=50  → 599/600（边界）
//   N=60  → 636/720 只跑完 88%
//   N=120 → 376/1440 只跑完 26%
// 原因是解释器的 token 上限把程序截断了，**而且不报错**（ok=true、problems 空），
// 只有导出块的行数对不上才能发现。所以按 30 一批，再合并。
const BATCH = 10

// 基址寄存器：第一条轨迹的 id 存进 reg8，后面一律 base + i
const REG_BASE = 8
// 寻址/临时寄存器：导出块用它算 id
const REG_ADDR = 6
// 批次索引节点的寄存器：本批第 i 条实体的真实 id 存在索引节点的槽 i 里。
//   vget(reg12, i, regX) → regX = 第 i 条实体的节点 id
const REG_INDEX = 12

// 名字要能安全塞进力晶参数：不能有逗号（参数分隔符）、括号（参数解析）、引号
function safeName(raw) {
  const s = String(raw == null ? '' : raw)
    .replace(/[,，]/g, '、')
    .replace(/[()（）"']/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return (s || '无名').slice(0, 60)
}

const num = (v, dflt = 0) => {
  const n = Number(v)
  return Number.isFinite(n) ? Math.trunc(n) : dflt
}

const HEADER = ['pain then', 'crystal:time(burst, 999) then']

/**
 * 生成快照块：把 N 个实体写成 N 条场轨迹。
 * @param {Array<{name?:string, bbox?:number[], type?:number}>} entities
 * @returns {{source:string, count:number, baseHint:string}}
 */
export function genSnapshot(entities, opts = {}) {
  const list = Array.isArray(entities) ? entities : []
  const suffix = String(opts.suffix || '')
  // header:false  → 不出「痛苦 then / 晶:时」首词（给「种子块」用：首词必须留在程序最前）
  // zeroExtra:false → 不清槽 7..11（种子需要保留中间量；清零只属于「每批重置」语义）
  // index:false   → 不建批次索引节点（单实体种子用不上）
  const withHeader = opts.header !== false
  const zeroExtra = opts.zeroExtra !== false
  const withIndex = opts.index !== false
  const lines = withHeader ? [...HEADER] : []

  // 【批次索引节点】为什么需要它：壳网按内容去重，重跑时实体节点会**复用旧节点**，
  //   于是本批 10 个节点的 id 完全不连续（实测 11 批 = 4,19,29,156,49,59,69,79,90,100,110）。
  //   「reg8 + i」这个寻址假设因此不成立 —— 会读到别人的节点，表现成幻影改动和整块 bbox 移植。
  //   改用索引节点：先把本批每个实体的**真实 id** 写进索引节点的槽 i（i = 0..11，一批最多 10 条），
  //   导出和用户程序都用 vget(reg12, i) 拿 id ⟹ 与 id 是否连续无关。
  if (withIndex && list.length && list.length <= SLOT_COUNT) {
    // 【批索引节点必须按世界隔离】2026-12-12 12号：它原来叫「批索引」，是**全局共名** ——
    //   两个世界目录（知识大陆 / 候选区 / 临时世界）跑批时共用同一个壳网节点，
    //   槽里留着别人的实体 id ⟹ 导出会读到别的实体/别的世界（实测：读错 bbox，且不会报错）。
    lines.push(`sys:crystallize(log, 批索引${suffix}${String(opts.indexSuffix || '')}) then sys:into(10) then`)
    lines.push(`sys:math(set, ${REG_INDEX}, 0) then sys:math(addto, ${REG_INDEX}, reg10) then`)
  }

  // 不进循环体（循环体只有一行，装不下六次 vset）
  for (let i = 0; i < list.length; i++) {
    const e = list[i] || {}
    const bbox = Array.isArray(e.bbox) ? e.bbox : []
    const slots = [0, 1, 2, 3, 4, 5].map((k) => num(bbox[k]))
    const type = e.type === undefined || e.type === null ? 0 : num(e.type)

    // 2026-12-12 12号（节点身份按世界隔离）：实体节点名带世界盐——
    //   壳网是全局共享的，两个世界有同名实体（如 section-xxx）时会共用节点、互相覆盖。
    lines.push(`sys:crystallize(log, ${safeName(e.name)}${suffix}${String(opts.nodeSuffix || '')}) then sys:into(1) then`)
    if (i === 0) {
      // reg8 = 第一条的 id：**只对第 0 条有效**，保留是为了不打断只用第 0 条的旧程序。
      //   要拿第 i 条，用 vget(reg12, i) —— reg8+i 在重跑后是错的（节点会被复用，id 不连续）。
      lines.push(`sys:math(set, ${REG_BASE}, 0) then sys:math(addto, ${REG_BASE}, reg1) then`)
    }
    // 壳网按内容去重：同名节点会被复用，**上一轮程序写进槽 7-11 的值还留在里面**。
    // 不清就会让「本来没改动」的实体带着残留值出现在导出里，被当成假改动。
    // 试过 `sys:math(vclear, regN)` —— 当时对 regN 不生效（槽值原地不动），所以改成显式写 0。
    // 2026-12-08 解释器已修（实测槽值 42 → vclear → 0），这里**故意保留显式写 0**：
    //   ① 它不依赖解释器版本，老 exe 上也对；② 只写 6 个槽，代价可忽略。
    //   下次谁想把它换成 vclear，先确认包里那份 qiyuan.exe 已经是 api 0.2.0 以上。
    if (zeroExtra) {
      for (let k = 7; k < SLOT_COUNT; k++) {
        lines.push(`sys:math(vset, reg1, ${k}, 0) then`)
      }
    }
    // 2026-12-12 12号（持久槽·读桥）：fillSlots 里的槽用实体现值填（11=自用，宿主用标签 自用:<n> 承载）。
    for (const k of (opts.fillSlots || [])) {
      const v = k === 11 ? num(e.自用) : 0
      lines.push(`sys:math(vset, reg1, ${k}, ${v}) then`)
    }
    for (let k = 0; k < 6; k++) {
      lines.push(`sys:math(vset, reg1, ${k}, ${slots[k]}) then`)
    }
    lines.push(`sys:math(vset, reg1, ${SLOT.type}, ${type}) then`)
    // 把这条实体的真实 id 记进索引节点：vset(reg12, i, reg1)
    if (withIndex && list.length <= SLOT_COUNT) {
      // 必须写 `reg12`：写裸数字 12 是**字面节点号**，会去写无关节点的槽（今天第三次踩这个坑）。
      lines.push(`sys:math(vset, reg${REG_INDEX}, ${i}, reg1) then`)
    }
  }

  return { source: lines.join('\n'), count: list.length }
}

/**
 * 生成导出块：按 base+i 寻址，把每条轨迹的 12 个槽打出来。
 * 每实体前面打一行 `#E<i>` 标记 —— 宿主据此对齐，并对行数（R10：静默失败要能检出）。
 * @param {number} count 实体数
 */
  function genExport(count) {
    const n = Math.max(0, Math.trunc(count) || 0)
    const lines = []
    for (let i = 0; i < n; i++) {
      lines.push(`sys:console_print("#E${i}") then`)
      // reg6 = 第 i 条实体的真实 id（从索引节点取），不再用 base+i
      lines.push(`sys:math(vget, reg${REG_INDEX}, ${i}, reg${REG_ADDR}) then`)
      for (let k = 0; k < SLOT_COUNT; k++) {
        lines.push(`sys:math(vget, reg${REG_ADDR}, ${k}) then`)
      }
    }
    return lines.join('\n')
  }

/**
 * 从 stdout 解析导出块。
 * 返回 { values, expected, ok, missing } —— 少一条就是 id 算错了（R10）。
 */
function parseExport(stdout, count) {
  const expected = Math.max(0, Math.trunc(count) || 0) * SLOT_COUNT
  const text = String(stdout || '')
  // 按 #E 标记分段：只核总数不够——段内错位时总数仍然凑得上（实测踩过）。
  const segs = []
  let cur = null
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    const m = line.match(/^#E(\d+)$/)
    if (m) { cur = { i: Number(m[1]), v: [] }; segs.push(cur); continue }
    if (/^-?\d+(\.\d+)?$/.test(line)) {
      if (cur) cur.v.push(Number(line))
    }
  }
  const n = Math.max(0, Math.trunc(count) || 0)
  const values = segs.flatMap((s) => s.v)
  const badSeg = segs.filter((s) => s.v.length !== SLOT_COUNT)
  const marksOk = segs.length === n && segs.every((s, k) => s.i === k)
  return {
    values,
    expected,
    ok: expected > 0 && values.length === expected && badSeg.length === 0 && marksOk,
    missing: Math.max(0, expected - values.length),
    lastMark: segs.length ? segs[segs.length - 1].i : -1,
    segs: segs.length,
    badSegs: badSeg.map((s) => ({ i: s.i, n: s.v.length })).slice(0, 5),
    marksOk,
  }
}

/** 把线性 values 还原成 per-entity 数组 */
function chunkSlots(values, count) {
  const out = []
  const n = Math.max(0, Math.trunc(count) || 0)
  for (let i = 0; i < n; i++) {
    out.push(values.slice(i * SLOT_COUNT, (i + 1) * SLOT_COUNT))
  }
  return out
}

/**
 * 跑一次「快照 + 导出」往返，带校验与重试。
 *
 * 为什么必须重试：解释器有「then 处理中万分之一概率跳过或替换力晶」的随机突变。
 * 实测 484 个 then 的程序撞到过一次：某个 console_print 标记连同后面一个值一起消失，
 * 而 ok 仍是 true、problems 为空 —— 只有行数校验能发现。
 * 突变是独立的，所以重跑一次基本就好；但**必须把重试次数回报出来**，不许偷偷重试。
 *
 * @param {(opts:{source:string,mode:'only'|'run'}) => Promise<any>} run  传入 wuRun
 * @param {Array} entities
 */
export async function snapshotAndExport(run, entities, opts = {}) {
  const list = Array.isArray(entities) ? entities : []
  const batchSize = Math.max(1, Math.trunc(opts.batchSize || BATCH))
  const maxTries = Math.max(1, Math.trunc(opts.retries ?? 1) + 1)
  const userSrc = String(opts.source || '').trim()

  const rows = []
  let tries = 0
  let batches = 0
  let last = null
  let firstRun = null   // 第一批的原始结果（诊断要用，见下）
  // 2026-12-11 12号（失败闸）：收集断言失败/截断的运行——sync 靠它拒写。
  // 为什么不能只看 parsed.ok：截断可能只吃掉收尾，导出数仍齐 ⟹ 行数校验看不出来。
  const badRuns = []

  // 默认校验：导出的 bbox 必须等于宿主写进去的 bbox。
  // 为什么必须有这一条：解释器的随机突变会**替换**某个力晶 —— 值错了，但段数、每段 12 个、
  // 标记顺序全都正常，光靠行数校验抓不到（实测：N=30 时偶发一行错，重跑又好了）。
  // 带用户程序时，调用方可以传 expect 覆盖（那时改动是程序给的，宿主不知道正确答案）。
  const expect = typeof opts.expect === 'function'
    ? opts.expect
    : (i, row) => JSON.stringify(row.slice(0, 6)) === JSON.stringify(list[i].bbox)

  for (let start = 0; start < list.length; start += batchSize) {
    const slice = list.slice(start, start + batchSize)
    batches += 1

    let done = false
    const isFirst = batches === 1
    // 诊断：**第一批就用 run 模式跑**，从这一次真实执行里拿 DIAGNOSIS_JSON。
    // 为什么不另跑一遍：另跑会把用户程序再执行一次，副作用算两遍（实测：记忆计数被多加了 2）。
    const runMode = opts.diag && isFirst ? 'run' : 'only'
    for (let attempt = 1; attempt <= maxTries; attempt++) {
      tries += 1
      // 重试时给节点名加后缀：壳网按内容去重，用原名重跑会命中「同一批节点」，
      // 于是同一个坑会被原样再踩一遍（实测：连着三次都卡在同一个坏段）。
      // 换名字 = 重新建节点 = 换一种命。
      const suffix = attempt > 1 ? '#' + attempt : ''
      const source = [genSnapshot(slice, { suffix, fillSlots: opts.fillSlots, indexSuffix: opts.indexSuffix, nodeSuffix: opts.nodeSuffix }).source, userSrc, genExport(slice.length)].join('\n')
      const result = await run({ source, mode: runMode })
      if (isFirst && !firstRun) firstRun = result
      if ((result.assertions && result.assertions.failed > 0) || result.truncated) {
        badRuns.push({
          批: batches, 尝试: attempt,
          assertions: result.assertions, truncated: result.truncated,
          problems: (result.problems || []).slice(0, 3),
        })
      }
      const parsed = parseExport(result.out, slice.length)
      last = { result, parsed }
      if (result.ok && parsed.ok) {
        const got = chunkSlots(parsed.values, slice.length)
        const badIdx = got.findIndex((row, k) => !expect(start + k, row))
        if (badIdx < 0) {
          rows.push(...got)
          done = true
          break
        }
        // 值不对：当成这一批失败，重试
        last = { result, parsed, badAt: start + badIdx, badRow: got[badIdx] }
        continue
      }
    }
    if (!done) {
      // 中途失败就把已经拿到的交回去，并原地报错——不许悄悄返回半份数据。
      // 【归因不许猜】此前这里一律暗示「token 截断 / 丢 token」，可实测最常见的失败是
      //   程序里有一处语法错（[FATAL] 未知力晶）——指错方向比不指更坏。现在按证据分三档：
      const probs = (last && last.result && Array.isArray(last.result.problems)) ? last.result.problems : []
      const failedHard = !!(last && last.result && last.result.ok === false)
      const why = probs.some((p) => /未知力晶|找不到库|寄存器|math 不认识/.test(String(p)))
        ? '程序本身有语法/名称错误（看 problems 原文，这是真错，不是抖动）'
        : badRuns.length
          ? '程序有断言失败或被截断（见 badRuns；这是真错，重试无用）'
          : failedHard
            ? '程序执行期失败（[FATAL]/[停止]/[错误]，看 problems）'
            // 【2026-12-13 lead7】第 4 档原来把一切归成「截断/丢 token」，可截断已由 badRuns 单独拦下，
            //   而 parsed 里明明已经算出缺几个值、哪段少写——那句猜的话把方向指错，还每批多绕一轮重试。
            //   现在按证据说：读回不全说缺数；读回全但值不符说第几行实得什么。两档都不是「丢 token」。
            : (last && last.parsed && last.parsed.ok === false)
              ? '导出读回不全：缺 ' + (Number(last.parsed.missing) || 0) + ' 个值'
                + ((Array.isArray(last.parsed.badSegs) && last.parsed.badSegs.length)
                  ? '（第 ' + last.parsed.badSegs[0].i + ' 段应有 ' + last.parsed.badSegs[0].n + ' 个）' : '')
                + '。不是 token 截断（截断在 badRuns 里单独拦），先查程序有没有写这些槽'
              : (last && last.badAt != null)
                ? '值不符：第 ' + last.badAt + ' 行实得 [' + (last.badRow || []).join('，') + ']，与期望不合——是程序算错/写错槽，不是丢 token'
                : '值对不上：既没读回不全的证据、也没有值行，只能报这一句（见 result.problems 原文）'
      return {
        ok: false, tries, batches, rows, failedAt: start, failedCount: slice.length, badRuns,
        result: last.result, parsed: last.parsed,
        hint: '这一批过不去：' + why,
      }
    }
  }

  return { ok: true, tries, batches, rows, count: list.length, firstRun, badRuns }
}
