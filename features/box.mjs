// 共用口径：域（改哪份代码）与 箱（交给谁）。意见箱与名册都 import，避免两份实现漂移。

// 【2026-12-15 lead】短号（fnv1a · codePointAt · %1000000）全仓只留这一份。
//   今天之前的实况：同一算法抄了 4 处——
//     index.js:53(意见短号 E) · index.js:648(board 的 短号 E) · index.js:8398(信道R号 R)
//     features/letter.mjs:12(短号 R) · features/inbox.mjs:76(箱短号 E) · features/inbox.mjs:276(create 换号 E)
//   同名两算法挨着放，一次写错（已读.has(短号(t)) 拿 E 号去查 R 号）就整条信道全废，排查了四轮。
//   现在唯一入口在这里；要 E 号用 短号(t, 'E')，要 R 号用 短号(t, 'R')。
//   一致性有实测锚：`验号.wu` 里 abc → E440920331，与壳网侧同值。
export function 短号(t, 前缀 = 'E') {
  let h = 0x811c9dc5
  for (const ch of String(t || '')) { h ^= ch.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0 }
  return String(前缀) + String(h % 1000000).padStart(6, '0')
}

// 帖（信道里的一封信）只有一个解析口径——board 与 letter 都调它。
// 宽松变体（`帖:` `致:` 全角）只在 letter.mjs 里出现过，两边收在这里统一认。
//
// 【2026-12-15 lead9·信道 v2】一条标签收拢全部信息（与解释器0 共定）：
//   v2：帖·R<6>·自X·致Y·<秒>·读<读秒|0>·<正文>
//   v1：帖·致X·自Y·<秒>·<正文>            —— 无读段，按未读兼容
//   返回里多了 v（格式版本）与 读秒（0＝未读）。号在 letter.mjs 里按需算：
//   v2 直接取段 2，v1 用 短号(t,'R')。
// ── 收件人判定唯一实现：实体名单表 + 唯一宿主解析（letter / letteraudit 共用）──
export function 建名表(entities) {
  const 名toId = new Map()
  const 认名 = (名, id) => {
    const k = String(名 || '').trim()
    if (!k) return
    if (!名toId.has(k)) 名toId.set(k, new Set())
    名toId.get(k).add(id)
  }
  for (const e of (entities || [])) {
    if (!e || e.removed) continue
    const id = String(e.id)
    认名(id, id)
    if (id.startsWith('子榜·')) 认名(id.slice(3), id)
    for (const t of (e.tags || []).map(String)) 认名(t, id)
  }
  return 名toId
}
export function 找宿主(致, 名toId) {
  const 命中 = 名toId.get(致)
  if (!命中) return { 错: '找不到该工位实体，无法落帖', 提示: '先 wire_register 或确认 工位 短名' }
  if (命中.size > 1) return { 错: '收件人「' + 致 + '」对应多个实体，不敢猜', 候选: [...命中].slice(0, 10), 提示: '致 写成唯一的名字或实体 id' }
  return { id: [...命中][0] }
}

export function 解帖(t) {
  const s = String(t || '')
  // 唯一正本（2026-12-17 扫描卡修复后）：letter.mjs / letteraudit.mjs / index.js / handoff.mjs 都共用这一份；
  //   禁止再自抄正则。自/致 允许含中点（子榜·解释器0），靠后面 `·<9位秒>·读<n>·` 当右边界。
  // v1 旧格式分支按用户令暂留：index.js:536-539、handoff.mjs:80 仍可能把 v1 超话丢进来，全仓核不能确认无用。
  let m = /^帖[·:：]\s*R(\d{6})\s*[·:：]\s*自[:：]?\s*([\s\S]+?)\s*[·:：]\s*致[:：]?\s*([\s\S]+?)\s*[·:：]\s*(\d{9,})\s*[·:：]\s*读\s*(\d+)\s*[·:：]([\s\S]*)$/.exec(s)
  if (m) return { v: 2, 号: 'R' + m[1], 自: m[2].trim(), 致: m[3].trim(), 秒: Number(m[4]) || 0, 读秒: Number(m[5]) || 0, 正文: String(m[6] || '') }
  m = /^帖[·:：]\s*致[:：]?\s*([\s\S]+?)\s*[·:：]\s*自[:：]?\s*([\s\S]+?)\s*[·:：]\s*(\d{9,})\s*[·:：]([\s\S]*)$/.exec(s)
  if (!m) return null
  return { v: 1, 致: m[1].trim(), 自: m[2].trim(), 秒: Number(m[3]) || 0, 读秒: 0, 正文: String(m[4] || '') }
}

export function 算域(意见, 实体, 类型) {
  const 文 = String(意见 || '')
  // 2026-12-20 工位7：任务自带归口（「归 工位2 程序」）优先——否则 plugin-audit 上的盲区单全落派活(7)筐。
  const 归m = /归\s*工位\s*([1-7])/.exec(文)
  if (归m) { const m2 = { '1': '验证账', '2': '程序', '3': '壳网', '4': '知识段', '5': '布局', '7': '派活' }; if (m2[归m[1]]) return m2[归m[1]] }
  const id = String(实体 || '')
  const ty = String(类型 || '')
  // call 要词边界，否则 recall 会被当成 call 模式
  if (/(?<![a-z])call(?![a-z])|并行|场|寄存器|力晶|库/.test(文)) return '程序'
  if (/标签|出处|抽取|准入|段/.test(文)) return '知识段'
  if (/壳网|派生|导入|导出|recall|对账/.test(文)) return '壳网'
  if (/编号|领|交活|租约|意见箱|名册|上限/.test(文)) return '派活'
  if (/坐标|布局|place|格/.test(文)) return '布局'
  if (/attest|settle|裁定|验过/.test(文)) return '验证账'
  if (/^section/i.test(id) || ty === 'section') return '知识段'
  if (/^app[-_]|^功能/i.test(id) || ty === 'feature') return '程序'
  if (/^(子榜|工位)/.test(id)) return '派活'
  if (/^(chronicle|碑)/.test(id)) return '知识段'
  if (/^plugin-audit/i.test(id) || ty === 'plugin') return '派活'
  return '知识段'
}

// 箱＝交给谁（与域正交）。判据是「改哪份东西才解决」，不是关键词像不像：
//   解释器 = 改 qiyuan.exe / main.c；吾语 = 改场程序与判据；插件底 = 改 index.js/wire/features；数据 = 只改标签/出处/坐标。
export function 算箱(意见, 实体, 类型) {
  const 文 = String(意见 || '')
  // 【2026-12-14 lead8·用户裁定：箱只留两个】
  //   解释器 = 只改 qiyuan.exe / main.c / 各种库sss 才解决（那边按 内核 / 库与索引 / 验收 三位分工）；
  //   其余全部 = 世界侧（场程序与判据、插件代码 index.js/wire/features、标签数据、布局都在世界侧）。
  //   世界侧内部不再用箱切，走工位专长域：1 验证账 · 2 程序 · 3 壳网 · 4 知识段 · 5 布局 · 7 派活。
  //   旧的三桶（吾语/插件底/数据）降级成标签：还是能写，但不再当「交给谁」用。
  /* 2026-12-14 lead（地基修正）：判据是「改哪份东西才解决」，不是「像不像」。
     改前把 recall / explore / file_content_slot / read_limit 这些**动词名**也当成了解释器信号，
     结果「写一个用壳网检索的吾语程序」这类单子全被判进解释器箱（我一次投错 8 条）。
     现在只留**强信号**：真源文件名、产物名、以及只有 main.c 才有的东西。 */
  // 【2026-12-15 前缀修正】正文里任意位置出现「解释器:」也算解释器箱——原判据要求 ^ 开头，
  //   而主观意见常写成「回归:解释器:reg14注入…」这种带前置词的形态，结果被算进世界侧（用户实测 27 里那 2 条）。
  // 【2026-12-16 工位7 补·基建四条投错箱】用户实测：解释器箱里看不到 基建A/B/C，
  //   它们躺在世界侧。原因是正文写的是「吾语无函数层 变量全挤16个全局寄存器 快排…」，
  //   **一个强信号词都没有**——判据要求出现 main.c / 力晶 / sys: 才对。
  //   但这四条的本质就是「语言缺能力，不改内核解决不了」，属于最典型的解释器箱。
  //   补的判据：语言层缺陷的**词**，不是文件名——
  //     函数层/局部作用域/值传递/传参/寄存器/全局单份/嵌套/递归/槽位/变量名/赋值语义
  //   为什么按词不按文件名：提意见的人常常不知道要改 main.c，只知道「这个语言做不到」；
  //   按文件名判，会把这些全推到世界侧，世界侧看一眼又推回来，来回一次就是一天。
  // 【2026-12-16 补】原判据要求「解释器:」带冒号，但实测有「意见箱里有一条归解释器 意见编号…」这种
  //   不带冒号的写法（那是我自己转过去的 E119349，结果被算回世界侧，转了个寂寞）。
  //   放宽成「归解释器 / 交解释器 / 给解释器」也算——语义上明说了要交给谁，比冒号硬。
  if (/解释器[:：]|归解释器|交解释器|给解释器|转解释器|qiyuan|main\.c|解释器源码|编译器|字节码|importnodes|importchains|分字段|sys:|原语|api\s*0\.|力晶|库力晶|重名/i.test(文)) return '解释器'
  if (/基建[ABCD]|函数层|局部作用域|值传递|传参|全局寄存器|全局单份|寄存器只有|递归|调用栈|栈帧|作用域|跳过整段|变量名不能|赋值语义/i.test(文)) return '解释器'
  return '世界侧'
}
