// 世界身份 / 只读闸
//
// 【为什么要有这个模块】2026-12-10 本地模型在新进程里误跑 wire_place，
// 拿「内存里刚重建的空世界」覆盖了磁盘上的 11897 版世界（301 实体 / 136 链），
// 事后靠 wire/worlds/<hash>.log.bak-* 才捞回来。
// .bak-prev 和「内存空、日志非空就拒绝 place」都只能**事后**补救；
// 这个模块是**事前**：这个世界是谁的、现在允许不允许写，先写在盘上，再让写工具去读。
//
// 【一个文件，三个字段，一条判据】
//   <dir>/_世界身份.json
//     { "角色": "主世界" | "副本" | "探索", "只读": true|false, "写确认": "高危"|"全部"|"关" }
//
//   只读 = true   → 所有写工具硬拒，**没有任何参数能绕过**（这是硬开关，不是默认值）
//   写确认 高危   → 只有 HIGH_RISK 里那几个动词要显式 确认: true
//   写确认 全部   → 每个写工具都要 确认: true（探索/本地模型用这个）
//   写确认 关     → 只留只读硬开关（测试用，不建议长期）
//
// 【文件不存在怎么办】按「主世界 + 写确认高危」处理：不给任何世界目录凭空造文件，
//   老行为基本不变，只有最危险的那几个动词多要一个 确认: true。
//
// 【文件存在但读不懂怎么办】一律按只读处理（失败要关，不能开）。
//   宁可当场报错让人去修，也不能猜「它大概是想可写」。

import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

export const IDENTITY_FILE = '_世界身份.json'

// 高危动词的判据不是「写不写」，是「错了能不能一步回滚、影响面是不是一片」。
//   wire_place   全量重排，一次动上百实体（11897 版就是这么丢的）
//   wire_grid    同样是全量重排（棋盘重排，一次动整片）。2026-12-10 第 7 任补记：
//                当时注意到 place/grid 的 `预演` 默认值相反（place 不给＝真写，grid 不给＝干跑），
//                却在进高危名单时只放了 place，漏了 grid —— 而 grid 带 预演:false 就是真写。
//   wire_remove  连带清链，可能让别的实体违反规则
//   wire_revert  整世界回退到某个 seq
//   wire_admit   往用户目录复制文件 / 清清单
//   wire_rule    改的是世界的判定本身，不是内容
//   wire_settle  固化后「已结算不可改不可删」，等于收紧别人以后的手脚
//   wu_world     只算 sync 那一路：它把 12 个槽的结果按 bbox 批量写回，一次能挪一片
export const HIGH_RISK = new Set([
  'wire_place',
  'wire_grid',
  'wire_remove',
  'wire_revert',
  'wire_admit',
  'wire_rule',
  'wire_settle',
  'wu_world',
])

// 角色 → 默认（字段没写时用）
const ROLE_DEFAULTS = {
  主世界: { 只读: false, 写确认: '高危' },
  副本: { 只读: false, 写确认: '高危' },
  探索: { 只读: true, 写确认: '全部' },
}

export function identityFile(dir) {
  return join(String(dir == null ? '' : dir), IDENTITY_FILE)
}

// 读身份。永远返回一个完整对象，不抛。
//   存在:false → 未声明，按主世界老行为
//   坏:true     → 声明坏了，按只读处理
export function readIdentity(dir) {
  const file = identityFile(dir)
  const out = { 存在: false, 坏: false, 角色: '主世界', 只读: false, 写确认: '高危', file }
  let raw
  try {
    if (!existsSync(file)) return out
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    out.存在 = true
    out.坏 = true
    out.角色 = '未知'
    out.只读 = true
    out.写确认 = '全部'
    out.坏因 = String((error && error.message) || error)
    return out
  }
  out.存在 = true
  const 角色 = String((raw && (raw.角色 != null ? raw.角色 : raw.role)) || '').trim() || '主世界'
  out.角色 = 角色
  const d = ROLE_DEFAULTS[角色] || { 只读: true, 写确认: '全部' } // 没见过的角色：关死
  out.只读 = raw && raw.只读 != null ? raw.只读 === true : d.只读
  const wc = String((raw && (raw.写确认 != null ? raw.写确认 : raw.writeConfirm)) || '').trim()
  out.写确认 = wc || d.写确认
  return out
}

// 干跑判断：干跑不写盘，所以不该要确认——否则「先预演看代价」这条规矩就被闸自己挡住了。
//
// ⚠【同名参数、相反默认值】这里**不能**用一条通配规则，两个工具的 `预演` 语义是反的：
//     wire_place  index.js:3463  `if (a.预演 === true) opts.预演 = true`
//                 → 不给 预演 = 真写（2026-12-10 那次世界被重建，走的就是这条路）
//     wire_grid   index.js:4191  `if (a['预演'] === false) { … persistWireWorld … }`
//                 → 不给 预演 = 只算不写
//   所以下面逐个写死，不外推。这处不对称本身就是个坑，改任一默认值都要回来改这里。
function isDryRun(toolName, a) {
  if (toolName === 'wire_place') return a.预演 === true   // 不给 = 真写，必须当写处理
  if (toolName === 'wire_grid') return a.预演 !== false   // 不给 = 干跑
  if (toolName === 'wu_world') return String(a.act || 'snapshot') !== 'sync'
  // wire_rule 是「高危动词」，但它的 list:true 分支在 index.js:4624 里
  // 在 add/remove 之前就 return 了，一行都不 persist —— 只读不该被当写拦。
  // 反过来：list !== true 时一律按写处理（add / remove / 什么都不给都要 确认）。
  if (toolName === 'wire_rule') return a.list === true
  return false
}

function refuse(id, toolName, why, 怎么办) {
  return {
    ok: false,
    error: `${toolName} 被身份闸拒绝：${why}`,
    身份: { 角色: id.角色, 只读: id.只读, 写确认: id.写确认, 文件: id.file },
    怎么办,
  }
}

// 写入口的唯一判据。返回 null = 放行；返回对象 = 按写工具的错误形状原样返回。
//   调用点必须在**改变内存之前**（不能在 persist 里拦：那时世界已经被改了）。
export function assertWritable(dir, toolName, args) {
  const a = args || {}
  const name = String(toolName || '')
  const id = readIdentity(dir)

  if (isDryRun(name, a)) return null

  // 1 声明坏了 → 关死
  if (id.坏) {
    return refuse(id, name, `身份文件读不懂（${id.坏因}），按只读处理`,
      `修好 ${id.file} 的 JSON，或删掉它（删掉等于退回「未声明 = 主世界」）`)
  }

  // 2 硬开关
  if (id.只读) {
    return refuse(id, name, '这个世界声明了 只读:true',
      `把 ${id.file} 里的 "只读": false 写回再试；要动手就在副本目录上做（副本默认可写）`
      + '｜这个世界有哪些本事：wire_find {tag:"功能"} 一条指令全出')
  }

  // 3 写确认：关 = 只留硬开关
  if (id.写确认 === '关') return null

  // 4 高危动词 / 全班都要确认
  //   【只对主世界要求确认】#7：副本目录不弹，日常不啰嗦。探索走的是只读硬开关，到不了这。
  const 要确认 = id.角色 === '主世界' && (id.写确认 === '全部' || HIGH_RISK.has(name))
  if (!要确认) return null

  // 严格 === true：不接受 "true" 字符串、1、随便truthy——误确认比不确认更贵
  // 两个参数名都认：`确认` 是通用闸（写确认=全部 时也要用它），
  // `确认主世界` 是对主世界的额外显式说法（需求里点名的那个名字）。别名不是新语义。
  if (a.确认 === true) return null
  if (id.角色 === '主世界' && a.确认主世界 === true) return null

  return refuse(id, name,
    `这个动词一次能改掉一片世界（${id.写确认 === '全部' ? '本世界要求每个写工具都确认' : '高危动词'}）`,
    '确认要写再调一次，参数里加 确认: true（主世界也可写 确认主世界: true）；只认布尔 true，不认字符串')
}

// 给「造一份副本世界」用：把身份文件写成可写的副本。
//   只在用户明确要求时调用，不自动执行。
export function copyIdentityFor(dir, 角色 = '副本') {
  const d = ROLE_DEFAULTS[角色] || ROLE_DEFAULTS.副本
  return {
    角色,
    只读: d.只读,
    写确认: d.写确认,
    说明: '副本世界：可写，但别把探索结果当主世界的结论',
    建于: new Date().toISOString(),
  }
}
