// 子功能：信道（sf_信）——两个领导者之间说话用，不进队列。
// 为什么要有：意见箱是队列（60 字、在办≤5、交活要有数或址、要结单）；商量一件事塞进去就是污染台账。
// 契约：只读。存储不加新结构——帖就是实体上的两条标签：
//   帖·致<工位>·自<工位>·<unix秒>·<正文>     （发出）
//   读·<帖短号>                                 （收件人打过已读）
// 发帖走既有写入口（wire_tag 追加一条 帖·… 标签）；本工具只负责读、判未读、给可复制的回帖命令。
import { readFileSync } from 'node:fs'

export const needs = ['moduleUrl', 'defaultDir', 'worldFor']

const 短号 = (t) => {
  let h = 0x811c9dc5
  for (const ch of String(t || '')) { h ^= ch.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0 }
  return 'R' + String(h % 1000000).padStart(6, '0')
}

export function createFeature(host) {
  return {
    name: 'letter',
    version: 1,
    tools: [{
      name: 'sf_letter',
      description: '信道（只读）：两个领导者之间说话用，不进意见箱队列。扫全世界实体上 帖·致<工位>·自<工位>·<秒>·<正文> 标签，报未读/已读，并给可直接跑的回帖命令。已读＝同实体上有一条 读·<帖短号>。发帖不在这里写——用 wire_tag 追加一条 帖·… 即可（世界仍是单一写者）。',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '世界存档目录，默认工作区' },
          致: { type: 'string', description: '只看发给这个工位的（如 解释器0 / 工位7）' },
          自: { type: 'string', description: '只看这个工位发的' },
          limit: { type: 'number', description: '最多几条，默认 10' },
          全文: { type: 'boolean', description: 'true = 不截断正文（默认超 400 字才截，截了会自己说）' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const dir = String(a.dir || '').trim() || host.defaultDir()
        if (!dir) return { ok: false, error: '没有世界目录（传 dir）' }
        const world = await host.worldFor(dir, { world: await import(host.moduleUrl('world.mjs')) })
        const 致 = String(a['致'] || '').trim()
        const 自 = String(a['自'] || '').trim()
        const 限 = Math.max(1, Math.min(50, Math.trunc(Number(a.limit)) || 10))
        const 帖 = []
        const 已读号 = new Set()
        for (const e of (world.list() || [])) {
          if (!e || e.removed) continue
          const ts = (e.tags || []).map(String)
          for (const t of ts) {
            // 【2026-12-13 修】回帖提示让人写 `读·R910593`（用 · 分隔），这里却只认 `:`：
            //   照着提示做的回执一条也认不出，已读永远是 false——「提示与解析不同形」。
            const r = /^读[·:：]\s*(R\d{6})$/.exec(t)
            if (r) 已读号.add(r[1])
          }
          for (const t of ts) {
            const m = /^帖[·:：]\s*致[:：]?([^·:：]+)[·:：]\s*自[:：]?([^·:：]+)[·:：]\s*(\d{9,})[·:：]([\s\S]*)$/.exec(t)
            if (!m) continue
            const 号 = 短号(t)
            帖.push({
              号, 实体: String(e.id),
              致: m[1].trim(), 自: m[2].trim(), 秒: Number(m[3]),
              时: new Date(Number(m[3]) * 1000).toISOString(),
              正文: String(m[4]).trim(),
              已读: 已读号.has(号),
            })
          }
        }
        let 选 = 帖
        if (致) 选 = 选.filter((x) => x.致 === 致)
        if (自) 选 = 选.filter((x) => x.自 === 自)
        选.sort((x, y) => y.秒 - x.秒)
        const 未读 = 选.filter((x) => !x.已读)
        return {
          ok: true, dir, 总帖: 帖.length, 本次: 选.length, 未读: 未读.length,
          最新: 选.slice(0, 限).map((x) => ({
            号: x.号, 自: x.自, 致: x.致, 时: x.时, 已读: x.已读,
              // 【2026-12-13 lead7·token是命】原来一律截 120 字：读一封 226 字的帖，
              //   我只好把整个工位实体 source 出来（112 个标签全进上下文），代价是这封信的十倍。
              //   截断不是省，是把便宜路堵死、逼人走贵路。默认给到 400 字，超长再显式要全文。
              正文: (a['全文'] === true || x.正文.length <= 400) ? x.正文 : x.正文.slice(0, 400) + '…（要全文传 全文:true）',
            ...(x.已读 ? {} : { 标已读: 'wire_tag {id:"' + x.实体 + '", 加:["读·' + x.号 + '"]}' }),
          })),
          回帖: 'wire_tag {id:"<你所在工位实体>", 加:["帖·致' + (自 || '<对方>') + '·自' + (致 || '<你>') + '·" + Math.floor(Date.now() / 1000) + "·<正文>"]}',
          口径: '帖不进意见箱：不算 意·、不占在办名额、不要求交活结单。已读靠收件人自己打 读·<号>，这是自报，不是自动。',
        }
      },
    }],
  }
}

export default createFeature
