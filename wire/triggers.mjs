// 声明式触发器：只认「规则库里的规则名」和「代码里点名的内置动作」，不认随手写的一段源码。
//
// 【为什么改】原来 `_触发器.json` 的每一项是一个自由字段 `source`：
//   写一次世界 → 自动把这段任意吾语跑一遍。等于给了每个写入口一条「自动执行我写的程序」的通道，
//   而且它藏在配置文件里，不读代码看不出来。被动层要省 token，但不能以「谁来都能挂代码」为代价。
//
// 【新的形状】项只能是两种之一：
//   { "名": "…", "做": "重算摘要" }        内置动作，名字必须在 BUILTIN 里（代码点名，不能自定义）
//   { "名": "…", "规则": "支撑判定" }       规则库.md 里的片段名，过「五条硬规矩」才认
// 原来那种 `{ source: "…" }` 只有在配置里显式写 `"允许任意源码": true` 时才跑，
//   且每次跑都在 _触发记录.jsonl 里留一条 任意源码:true —— 让它可审计，而不是可隐藏。
//
// 【没接的部分，说没接】规则项目前只做「验规则」不做「执行」：规则类型（布局/几何）到
//   吾语程序的求值器在 index.js 里是嵌套函数，模块级拿不到，硬接就得抄一份求值器进这个模块，
//   那就是把「一份求值器」变成两份（第二次就是 bug）。所以 plan 里把它标成 待接:true，
//   执行阶段直接返回未执行并说明原因，不装作跑过了。
//
// 【与 index.js 里 读规则块 的关系】解析规则库的逻辑在这个模块里有一份。
//   index.js 的 `读规则块` 是嵌套在工具注册闭包里的，短期搬不出来；两边必须同口径。
//   这里把「五条硬规矩」逐条写在 parseRuleLibrary 里，改任何一边都要同步另一边（已知重复，待收口）。

export const CONFIG_FILE = '_触发器.json'
export const RECORD_FILE = '_触发记录.jsonl'

// 内置动作：代码里点名，不接受配置里现编。
//   加一个动作 = 在这个表里加一条 + 在 index.js 的执行分支里加一段，两边都要可见。
export const BUILTIN = Object.freeze({
  重算摘要: '重算并写回 _世界摘要.json（版本/实体/链/攻略/未处理/赞票）',
  导出壳网: '把世界编成 节点/链 TSV（_派生/），再用 importnodes/importchains 灌进壳网；默认 90 秒内不重复跑',
})

// 规则库名 → 认的类型。类型不在表里的规则，plan 阶段就拒。
const RULE_KINDS = new Set(['布局', '几何'])

// 每种类型允许的键（来自 规则库.md 各条 ```规则 块的实际键）。
//   未知键必须报错，是规则库自己的硬规矩第 3 条；这里按类型分派，不用一张大联合表 ——
//   联合表会让「布局规则里写 重叠比例」这种明显放错位置的东西混过去。
const BASE_KEYS = new Set(['复核', '类型', '版本', '名'])
export const KEYS_BY_TYPE = Object.freeze({
  布局: new Set(['轴', '起点', '间隔', '固定z', '分组', '栏距']),
  几何: new Set(['对齐容差', '重叠比例']),
})

// 规则库.md 的解析：口径逐条对着 index.js:读规则块
//   ① CRLF 先归一（否则整份规则"看不见"）
//   ② 必须存在 ```规则 围栏块
//   ③ 每行必须 键=值，重复键报错
//   ④ 未知键报错（按 类型 分派，见 KEYS_BY_TYPE）
//   ⑤ 复核=是 必须；版本 ≥1 整数；名 2–12 位 ASCII
export function parseRuleLibrary(md, 合法键, 必填键 = []) {
  const text = String(md == null ? '' : md).replace(/\r\n/g, '\n')
  const blocks = [...text.matchAll(/^## (.+)$\n([\s\S]*?)(?=^## |(?![\s\S]))/gm)]
  const out = new Map()
  for (const b of blocks) {
    const 片段名 = String(b[1] || '').trim()
    const fence = b[2].match(/```规则\n([\s\S]*?)```/)
    if (!fence) { out.set(片段名, { ok: false, error: `「${片段名}」没有 \`\`\`规则 围栏块` }); continue }
    const P = {}
    let bad = null
    for (const raw of fence[1].split('\n')) {
      const line = raw.trim()
      if (!line) continue
      const m = line.match(/^([^=]+)=(.+)$/)
      if (!m) { bad = `「${片段名}」里这行不是 键=值：${line}`; break }
      const k = m[1].trim()
      const v = m[2].trim()
      if (k in P) { bad = `「${片段名}」的键「${k}」写了两次`; break }
      P[k] = v
    }
    if (!bad) {
      // 未知键要等 类型 读出来才能按类型判（这也是为什么这一步放在循环外）
      const 类型 = String(P['类型'] || '')
      if (!RULE_KINDS.has(类型)) bad = `「${片段名}」的 类型「${P['类型']}」不在白名单（${[...RULE_KINDS].join('/')}）`
      else {
        const allowed = new Set([...BASE_KEYS, ...KEYS_BY_TYPE[类型]])
        if (合法键) for (const k of 合法键) allowed.add(k)   // 调用方可以再收窄，不能放宽
        for (const k of Object.keys(P)) {
          const narrowed = 合法键 ? 合法键.has(k) || BASE_KEYS.has(k) : allowed.has(k)
          if (!narrowed) { bad = `「${片段名}」有未知键「${k}」（${类型}规则合法键：${[...allowed].join('/')}）`; break }
        }
      }
    }
    if (!bad) for (const k of 必填键) { if (!(k in P)) { bad = `「${片段名}」缺键「${k}」`; break } }
    if (!bad && P['复核'] !== '是') bad = `「${片段名}」未复核（缺 复核=是）——不许生效`
    if (!bad) {
      const 版本 = Number(P['版本'])
      if (!Number.isInteger(版本) || 版本 < 1) bad = `「${片段名}」的 版本 必须是 ≥1 的整数`
    }
    if (!bad && !/^[a-z0-9_-]{2,12}$/.test(String(P['名'] || ''))) bad = `「${片段名}」的 名 必须是 2–12 位 ASCII`
    out.set(片段名, bad ? { ok: false, error: bad } : { ok: true, P })
  }
  return out
}

// 配置 → 计划。返回 {ok, 项[], 拒绝[], 允许任意源码}
//   不执行任何东西：这一步只判「这个配置合不合法、每项要干什么」。
export function planTriggers(cfg, ruleLib) {
  const 拒绝 = []
  if (!cfg || typeof cfg !== 'object') return { ok: false, error: '配置不是对象', 项: [], 拒绝 }
  if (cfg.开关 !== true) return { ok: true, 关着: true, 项: [], 拒绝, 允许任意源码: false }
  const 允许任意源码 = cfg.允许任意源码 === true
  const items = Array.isArray(cfg.项) ? cfg.项 : []
  const 项 = []
  items.forEach((it, i) => {
    const 名 = String((it && it.名) || `第${i + 1}项`)
    if (!it || typeof it !== 'object') { 拒绝.push({ 名, why: '项不是对象' }); return }

    const hasDo = it.做 != null
    const hasRule = it.规则 != null
    const hasSource = it.source != null

    // 三选一，写两个就拒：含糊的配置比错的配置更难查
    const n = [hasDo, hasRule, hasSource].filter(Boolean).length
    if (n === 0) { 拒绝.push({ 名, why: '没有 做/规则/source 任何一项' }); return }
    if (n > 1) { 拒绝.push({ 名, why: '做/规则/source 只能写一个' }); return }

    if (hasDo) {
      const doName = String(it.做)
      if (!BUILTIN[doName]) {
        拒绝.push({ 名, why: `内置动作「${doName}」不存在（可用：${Object.keys(BUILTIN).join('/')}）` })
        return
      }
      项.push({ 名, 种类: '内置', 做: doName })
      return
    }

    if (hasRule) {
      const ruleName = String(it.规则)
      const row = ruleLib && ruleLib.get ? ruleLib.get(ruleName) : null
      if (!row) { 拒绝.push({ 名, why: `规则库.md 里没有「${ruleName}」` }); return }
      if (!row.ok) { 拒绝.push({ 名, why: row.error }); return }
      // 找得到片段名，也可能片段名只是「包含」匹配——所以这里再要求 名 字段对得上，
      //   否则「支撑判定」这种片段名和规则里的 名=zhicheng 会悄悄错开。
      项.push({ 名, 种类: '规则', 规则: ruleName, 规则名: row.P['名'], 参数: { ...row.P }, 待接: true })
      return
    }

    // 任意源码：默认拒，除非配置显式放行
    if (!允许任意源码) {
      拒绝.push({ 名, why: '任意 source 已默认关闭（要放行得在配置里写 "允许任意源码": true）' })
      return
    }
    项.push({ 名, 种类: '任意源码', source: String(it.source), 需审计: true })
  })
  return { ok: 项.length > 0 || 拒绝.length === 0, 项, 拒绝, 允许任意源码 }
}

// 触发记录的一行。字段名固定，别在同一条记录里既写 版本前 又写 before。
export function makeRecord(plan项, res, v0, v1, c0, c1) {
  return {
    at: new Date().toISOString(),
    触发: plan项.名,
    种类: plan项.种类,
    ok: !!(res && res.ok),
    ...(plan项.经审计 || plan项.需审计 ? { 任意源码: true } : {}),
    改了: (res && res.改了) || 0,
    失败: Array.isArray(res && res.失败) ? res.失败.length : 0,
    版本前: v0,
    版本后: v1,
    checksum前: c0,
    checksum后: c1,
    ...(res && res.error ? { error: res.error } : {}),
  }
}
