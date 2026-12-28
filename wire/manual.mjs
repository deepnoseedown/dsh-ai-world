// 世界说明书：世界被接触时，先自我介绍一次。
//
// 【为什么不用按钮】"AI 降临"按钮是从**外面**塞一张纸进来：靠人记得点，人一忘就没。
//   那不是世界的本能，是门童的记性。世界自己能做的事，就不该外包给一个按钮。
//
// 【挂在哪】`wire_query` —— 它是交接单写明的"第一步"。任何 AI 想知道世界长什么样，第一反应就是查它。
//   于是"第一次接触"和"被自我介绍"是同一个动作，不需要额外机制、不需要新对话框。
//
// 【为什么每次都附，而不是只附一次】进程内的"已递过"标记是**共享的**：一个进程里可能有多个助手，
//   只递一次就等于只递给第一个，后面进来的仍然看不见 —— 而这正是要解决的那个问题。
//
// 【内容从哪来（2026-12-10 改）】三部分，优先级从高到低：
//   ① 八件本事 —— 从世界里 tag=功能 的实体读（世界长了新本事，说明书自己更新）
//   ② 规矩 —— 从 `<世界目录>/入门.md` 的「世界说明书」段读（世界能自己改自己的说明书）；
//             读不到才用内置兜底（宁可退化到兜底，也不能因为少一个文件就不自我介绍）
//   ③ 状态 —— 版本/实体/链/墓碑/未处理意见/攻略，现算（让新人一眼知道"这里现在什么样、有没有活"）

import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

// 【运行时子功能的账】套娃机制让人能一直装子功能，而"装了几个"这件事**不在世界里**——
//   它在宿主侧的账本 `~/.dsh/wire-features.json`（谁、哪个模块、暴露了哪些工具、什么时候）。
//   世界不该假装知道，但可以**转述**：读得到的就说，读不到就明说读不到。
//   这样问"有多少插件"得到的才是真数，而不是把 4 个金坞当成插件数。
function 读子功能账() {
  try {
    const p = join(homedir(), '.dsh', 'wire-features.json')
    if (!existsSync(p)) return { 账本: '~/.dsh/wire-features.json', 说明: '账本不存在（从没装过子功能）' }
    const o = JSON.parse(readFileSync(p, 'utf8').replace(/^\uFEFF/, ''))
    const rows = Object.entries(o || {})
    const 装着 = rows.filter(([, v]) => v && String(v.状态) === 'ok').map(([k]) => k).filter((k) => !k.startsWith('_'))
    // 2026-12-12 12号：只列在用。已卸载的 9 个名字对新人毫无用处，白占卡片字节。
    return {
      已装: 装着.length,
      已装名: 装着,
      账本: '~/.dsh/wire-features.json（宿主侧，世界不复制它，只转述）',
    }
  } catch (error) {
    return { 账本: '~/.dsh/wire-features.json', 说明: '读不到（' + String((error && error.message) || error) + '）' }
  }
}

// 兜底规矩：`入门.md` 读不到时用。改了这里就等于改了所有没写说明书的世界的自我介绍 —— 谨慎。
const 兜底规矩 = [
  '这里是什么：md 的每一节 = 一个实体；引用 = 链；位置由 断×界 派生。',
  // 【叫法分层，写进说明书而不是写进某个人的备忘】2026-12-11：「插件」被三层共用，
  //   读的人分不清金框是不是代码。放在这里，每个进门的人第一次 wire_query 就会读到。
  '叫法固定：插件 = 只有 dsh-ai-world 那个包；子功能 = features/*.mjs（可热插拔，subfeature 装/卸）；坞 = 金框入口（世界里的实体，打 坞 标签，不是代码）；功能条目 = 功能·<名>；意· = 吐槽标签（挂在被吐槽的实体上）。',
  '八件本事：wire_find {tag:"功能"} 一条全出。',
  '四扇门：wire_ask 问一句话 / wire_query 看状态 / wire_find 按标签找 / wu_world 世界内编程。',
  '写之前：所有写工具先读 _世界身份.json；只读:true 一律拒；高危动词要 确认:true。',
  '内容下限：实体低于历史最高 90%、链低于 70% 会被免疫闸拒；维护动作带 维护:true。',
  '看到攻略榜要添砖加瓦：wire_like 赞一条 / 补一条 / wire_complain 提一条意见。',
  // 【别取两次名】2026-12-11：日志 actor 与署名都用「会话名」，所以名字只该有一个来源。
  '我叫什么：`wire_register {名:"…"}` 写的就是你的名字，写碑、署名、点赞都用它，**不要另取一次**。'
    + '取名规矩见世界里的 `墓志铭·格式与写法（七段版）`：碑称要含**动态字根**（一个动词），「注」里解释名字怎么解。'
    + '不填名时工具会派生一个 `第N任·双字` 的**临时名**——那只保证日志里不混人，立碑前请用新名 register 一次换掉。',
  // 【读外部资料前先问路】2026-12-11 现场：对白嫖资源改造库整棵树 grep，一次炸出 245 条命中 + 11KB 溢出文件。
  //   那个库里层一/层二是结论，层三 _tools 是 8.5MB 原料 —— 一句 wire_find 就能替代一次全树扫描。
  '读外部资料前先问路：wire_find {含:"<库名>"} 看有没有「地图」实体；有地图就别对整棵树 grep。改标签用 wire_tag（只发加减，不重发整份数组）。',
]

// 从 入门.md 的「世界说明书」段取 `- ` 开头的行。读不到返回 null（交给兜底）。
function 读规矩(dir) {
  try {
    const f = join(dir, '入门.md')
    if (!existsSync(f)) return null
    const md = readFileSync(f, 'utf8').replace(/\r\n/g, '\n')
    const m = md.match(/^## 世界说明书\s*\n([\s\S]*?)(?=^## |(?![\s\S]))/m)
    if (!m) return null
    const rows = m[1].split('\n').map((l) => l.trim()).filter((l) => l.startsWith('- ')).map((l) => l.slice(2).trim())
    return rows.length ? rows : null
  } catch (error) { return null }
}

export function buildManual(world, dir) {
  let 本事 = []
  let 本事其余 = 0
  let 状态 = null
  try {
    const live = (world && typeof world.list === 'function' ? world.list() : []) || []
    const 全本事 = live
      .filter((e) => e && !e.removed && (e.tags || []).map(String).includes('功能'))
      // 2026-12-12 12号：核心能力按固定次序排前，子功能（audit/queries/…）排后——
      //   否则前 10 席被子功能占掉，第 9 件「派活工程」会被挤进「其余」。名单是明示的，不猜。
      .sort((x, y) => {
        const 核心 = ['世界内插件系统', '诊断系统', '世界内编程', '三维线框世界', '位置派生', '墓园', '壳网记忆', '出厂种子', '派活工程']
        const 位 = (e) => {
          const t = (e.tags || []).map(String).join(' ')
          for (let k = 0; k < 核心.length; k++) if (t.includes('功能·' + 核心[k])) return k
          return 99
        }
        return 位(x) - 位(y)
      })
      .map((e) => {
        const t = (e.tags || []).map(String)
        const 名 = t.find((x) => x.startsWith('功能·')) || String(e.id)
        const 用 = t.find((x) => x.startsWith('说明：'))
        return 用 ? `${名} —— ${用.replace(/^说明：/, '')}` : 名
      })
    // 2026-12-12 12号（别做 token 刺客）：这栏叫「八件本事」，实测却把 17 个子功能全倒出来
    //   （audit/queries/insight/reading/links/… 都是运行时子功能，进门根本用不到）。
    //   只给前 8 条，其余只给个数；要看全量再 wire_find {tag:"功能"}。
    // 2026-12-12 12号：派活工程立为第 9 件核心能力（功能·派活工程），所以地板抬到 10，
    //   末尾两席留给后加的核心能力；子功能仍在「其余」里只给个数。
    本事 = 全本事.slice(0, 10)
    本事其余 = 全本事.length > 10 ? 全本事.length - 10 : 0
    // 【状态摘要】新人第二问就是"这里现在什么样、有没有活要干"。现算，不读摘要文件（那可能旧）。
    const 未处理 = live.reduce((n, e) => n + (e.tags || []).map(String).filter((t) => t.startsWith('意·')).length, 0)
    const 攻略 = live.filter((e) => (e.tags || []).map(String).includes('攻略')).length
    状态 = {
      版本: typeof world.worldVersion === 'function' ? world.worldVersion() : null,
      实体: live.length,
      链: live.reduce((n, e) => n + ((e.links || []).length), 0),
      墓碑: (() => { try { return world.tombstones() } catch (error) { return null } })(),
      未处理意见: 未处理,
      攻略,
      // 【设施的账】套娃机制会让 AI 越装越多，所以"现在有几个插件坞 / 几个功能条目"必须可数。
      //   但要说清界线：这里数的是**世界里的设施实体**，不是运行时真正挂载了多少个子功能 ——
      //   后者是代码侧的事实，世界不知道，也不该假装知道。
      功能条目: live.filter((e) => (e.tags || []).map(String).includes('功能')).length,
      // 【数坞要数 坞，不是 插件】2026-12-11：金框原来打的是「插件」标签，于是"有几个插件"数出来的是
      //   4 个金框。现在金框打 坞；「插件」只剩代码包那一个含义。为了兼容老数据，两个都数、分开报。
      插件坞: live.filter((e) => (e.tags || []).map(String).includes('坞')).length,
      坞标签: live.filter((e) => (e.tags || []).map(String).includes('坞')).length,
      旧标插件: live.filter((e) => (e.tags || []).map(String).includes('插件')).length,
      运行时子功能: 读子功能账(),
      ...(未处理 ? { 有活: 未处理 + ' 条未处理意见（wire_complaint_board 看）' } : {}),
    }
  } catch (error) { 本事 = [] }

  const 规矩 = (dir ? 读规矩(dir) : null) || 兜底规矩

  return {
    这是世界的自我介绍: '第一次接触时给一次；它不是提示词，是这个世界自己说的话。',
    核心本事: 本事.length ? 本事 : ['（世界里还没有 tag=功能 的实体）'],
    ...(本事其余 ? { 其余本事: 本事其余 + ' 条子功能没列（全量：wire_find {tag:"功能"}）' } : {}),
    规矩,
    现在什么样: 状态,
    看到攻略榜: '添砖加瓦：wire_like 赞一条 / 补一条 / wire_complain 提一条意见。',
  }
}
