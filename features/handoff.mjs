// 转交 —— 意见 ⇄ 信，一条命令换轨
//
// 为什么要有（2026-12-16 工位7，用户问「信箱这种插件是不是很实用」之后）：
//   信箱（letter）是人对人，意见箱（inbox）是活对活。**它们是同一件事的两个面**：
//   都要投递给一个会接收的人，都要「发了没有」这个状态可查，都要能标已读/结单。
//   但现在各写各的码，更麻烦的是**换轨要人手动做两遍**：
//     把一条意见交给解释器侧 → 先 wire_complain 写 `转-E<号>`，再 sf_letter 发一封信；
//     把一封信立成一条待办 → 先读信抄正文，再 wire_complain 写 `意·`。
//   今晚我手工干过三次。**同一件事写两遍，正是我们刚砍掉的那种重复。**
//
// 判据：**信的号与意见的号都必须是内容纯函数**（都已满足），所以转交不该重新算号，
//   只能「引用」——转交后两边各有一条，中间用号互指，谁都不复制正文。
//
// 契约：只读世界 + 返回 待写，不自己写盘（与 letter / inbox 同一姿势）。

export const needs = ['moduleUrl', 'defaultDir', 'worldFor']

import { 解帖, 算箱, 算域, 短号 as 公共短号 } from './box.mjs'

// 意见条目的正则在 inbox.mjs 里，这里只取需要的两段（编号 + 正文）
const 意见式 = /^意·([^·]+)·(缺|坏|难用|其他)·(.+)$/
const 转式 = /^转-([A-Za-z][A-Za-z0-9]{0,7})\s*[:：]?\s*([\s\S]*)$/

const 取意见 = (tags) => {
  const 出 = []
  for (const t of (tags || []).map(String)) {
    const m = 意见式.exec(t)
    if (m) 出.push({ 标签: t, 提者: m[1], 类别: m[2], 意见: m[3], 号: 公共短号(t, 'E') })
  }
  return 出
}

export function createFeature(host) {
  return {
    name: 'handoff',
    version: 1,
    tools: [{
      name: 'sf_handoff',
      description: '转交（只读 + 返回待写）：意见 ⇄ 信 换轨。'
        + '方向一 意见→信：把一条 意· 发给另一个工位，写成 帖· 并回 待写（原意见不动，另建议标 转-E<号>）。'
        + '方向二 信→意见：把一封 帖· 立成一条 意·，回 待写。'
        + '两个号都是内容纯函数，所以转交只互指、不复制正文。',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '世界存档目录，默认工作区' },
          方向: {
            type: 'string',
            enum: ['意见到信', '信到意见'],
            description: '意见到信＝把一条意见发给某人；信到意见＝把一封信立成待办',
          },
          意见: { type: 'string', description: '意见到信：意见的编号（E<六位>）或片段' },
          信: { type: 'string', description: '信到意见：信的号（R<六位>）' },
          工位: { type: 'string', description: '谁在转（署名，也是信的 自）' },
          致: { type: 'string', description: '意见到信：收件人工位（唯一实体 id，如 子榜·解释器0）' },
          域: { type: 'string', description: '信到意见：落到哪个域（验证账/程序/壳网/知识段/布局/派活），不给则按正文自动算' },
          类别: { type: 'string', enum: ['缺', '坏', '难用', '其他'], description: '信到意见：类别，默认 缺' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const dir = String(a.dir || '').trim() || host.defaultDir()
        if (!dir) return { ok: false, error: '没有世界目录（传 dir）' }
        const world = await host.worldFor(dir, { world: await import(host.moduleUrl('world.mjs')) })
        const 全 = (world.list() || []).filter((e) => e && !e.removed)
        const 待写 = []
        const 推 = (id, 加) => {
          let it = 待写.find((x) => x.id === id)
          if (!it) { it = { id, 加: [], 删: [] }; 待写.push(it) }
          for (const t of 加 || []) if (!it.加.includes(t)) it.加.push(t)
        }

        // ── 扫一遍：所有意见、所有信
        const 全部意见 = []
        for (const e of 全) for (const x of 取意见(e.tags)) 全部意见.push({ ...x, 实体: String(e.id) })
        const 全部信 = []
        for (const e of 全) for (const t of (e.tags || []).map(String)) {
          const p = 解帖(t)
          if (p) 全部信.push({ ...p, 标签: t, 实体: String(e.id) })
        }

        const 工位 = String(a['工位'] || '').trim() || '工位7'

        // ═══ 方向一：意见 → 信
        if (String(a['方向'] || '意见到信') === '意见到信') {
          const 找 = String(a['意见'] || '').trim()
          if (!找) return { ok: false, error: '给 意见（编号 E<六位> 或片段）' }
          const 命中 = 全部意见.filter((x) => x.号 === 找 || x.意见.includes(找))
          if (!命中.length) return { ok: false, error: '找不到这条意见：' + 找 }
          if (命中.length > 1) return { ok: false, error: '「' + 找 + '」命中 ' + 命中.length + ' 条，写长一点', 候选: 命中.slice(0, 6).map((x) => ({ 号: x.号, 意见: x.意见.slice(0, 40) })) }
          const 意 = 命中[0]
          const 致 = String(a['致'] || '').trim()
          if (!致) return { ok: false, error: '给 致（收件人唯一实体 id）' }

          // 收件人必须唯一：这里和 letter 用同一条判据（名字表 → 唯一实体）
          const 名toId = new Map()
          const 认 = (n, id) => { const k = String(n || '').trim(); if (!k) return; if (!名toId.has(k)) 名toId.set(k, new Set()); 名toId.get(k).add(id) }
          for (const e of 全) {
            const id = String(e.id)
            认(id, id)
            if (id.startsWith('子榜·')) 认(id.slice(3), id)
            for (const t of (e.tags || []).map(String)) 认(t, id)
          }
          const 命收 = 名toId.get(致)
          if (!命收) return { ok: false, error: '找不到收件人实体：' + 致, 提示: '写全 id，例如 子榜·解释器0' }
          if (命收.size > 1) return { ok: false, error: '「' + 致 + '」对应多个实体，不敢猜', 候选: [...命收].slice(0, 8) }
          const 收 = [...命收][0]

          // 正文：把意见原样带上，加一行来由。**不重写意见**——抄一份就是造第二份真源。
          const 正文 = '转投意见 ' + 意.号 + ' 来自 ' + 意.实体 + ' 类别 ' + 意.类别 + ' 原文 ' + 意.意见
          const 秒 = Math.floor(Date.now() / 1000)
          const 已有号 = new Set(全部信.map((x) => x.号))
          const 算号 = (序号) => 公共短号('帖·自' + 工位 + '·致' + 致 + '·' + 秒 + (序号 > 0 ? '@' + 序号 : '') + '·' + 正文, 'R')
          let 序号 = 0, 号 = 算号(0)
          while (已有号.has(号) && 序号 < 99) { 序号 += 1; 号 = 算号(序号) }
          const 标签 = '帖·' + 号 + '·自' + 工位 + '·致' + 致 + '·' + 秒 + '·读0·' + 正文
          推(收, [标签])
          return {
            ok: true, 方向: '意见到信',
            转的: { 意见: 意.号, 原在: 意.实体, 类别: 意.类别 },
            信: { 号, 自: 工位, 致, 落点: 收 },
            待写,
            说明: '照 待写 调 wire_tag 即发出。'
              + '原意见没动——转交不是搬走，是另一边也能看见。'
              + '要标账的话再 wire_tag 那条意见所在实体 加 转-' + 意.号 + '，不加也能查到（信里写着来由）。',
          }
        }

        // ═══ 方向二：信 → 意见
        const 信号 = String(a['信'] || '').trim()
        if (!信号) return { ok: false, error: '给 信（R<六位>）' }
        const 中 = 全部信.filter((x) => x.号 === 信号)
        if (!中.length) return { ok: false, error: '找不到这封信：' + 信号 }
        if (中.length > 1) return { ok: false, error: '同号 ' + 中.length + ' 封，不猜', 候选: 中.map((x) => ({ 实体: x.实体, 自: x.自, 致: x.致 })) }
        const 信 = 中[0]
        const 类别 = String(a['类别'] || '缺')
        // 意见正文：信的原话 + 来由。60 字上限由 wire_complain 自己管，这里先截到 88 留余量。
        const 原话 = String(信.正文 || '').replace(/\s+/g, ' ').trim()
        // 域与箱是两件事（box.mjs 的口径）：域＝改哪份东西才解决，箱＝交给谁。
        // 这里回执两个都给：算域 决定落到哪个专长工位，算箱 决定进哪个箱。
        const 域 = String(a['域'] || '').trim() || 算域(原话, '', '')
        const 箱 = 算箱(原话, '', '')
        const 意文 = (原话.length > 88 ? 原话.slice(0, 88) + '…' : 原话) + ' 源自' + 信.号
        const 意见标签 = '意·' + 工位 + '·' + 类别 + '·' + 意文
        const 号 = 公共短号(意见标签, 'E')
        // 落在哪：意见从来挂在 plugin-audit（世界唯一的队列实体）
        const 队列 = 全.find((e) => String(e.id) === 'plugin-audit')
        if (!队列) return { ok: false, error: '找不到队列实体 plugin-audit' }
        推('plugin-audit', [意见标签])
        return {
          ok: true, 方向: '信到意见',
          转的: { 信: 信.号, 自: 信.自, 致: 信.致, 原在: 信.实体 },
          意见: { 号, 正文: 意文, 域, 箱 },
          待写,
          说明: '照 待写 调 wire_tag 即立成一条意见。**信本身没删**——它还是那封信，只是现在也进了队列。',
        }
      },
    }],
  }
}

export default createFeature
