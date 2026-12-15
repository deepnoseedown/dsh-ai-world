// 子功能：信箱体检（sf_letter_audit）—— 查「信写成了实体」。
//
// 为什么要独立成一个子功能：2026-12-16 一晚上三个人各犯一次——
//   前任把给工位7的信写在 `交接·工位7·2026-12-16lead` 上；
//   本任把给子代理 chat 的 12 条建议写成实体 `建议·子代理chat四趟·2026-12-16`；
//   两边都以为发了。写在实体上，收件人不会收到任何通知。
//
// 判据（都能举证）：
//   ① `帖·R<号>·自X·致Y·…·正文` 只有出现在收件人实体上才算发到；
//      若出现在一个「不是 Y」的实体上，那就是信写错了地方。
//   ② 实体 id 或首标签像信（含「给…的信」「建议·」「回复…」「回信」），
//      但实体上没有任何 `帖·` 痕迹 ⟹ 这封信没发出去，只是存成了知识。
//
// 契约：只读，不写世界、不改任何文件。
export const needs = ['moduleUrl', 'defaultDir', 'worldFor']

// 【2026-12-16 修·自与致里可以含中点】原写法 `自([^·]*)·致([^·]*)` 把 自/致 截到第一个 ·，
//   于是 `致子榜·工位7` 只认成「致=子榜」——和 letter.mjs 那个解析 bug 同一处。
//   本工具当时「能查出信」是因为它只看到「有帖·就行」，没有比对 致 是否等于实体 id；
//   一旦要比对就同样会错。改法：自/致 放宽容 ·，用 `·<秒>·读<…>·` 当右边界。
const 帖 = /^帖·R([0-9A-Za-z]+)·自([\s\S]+?)·致([\s\S]+?)·(\d+)·读([^·]*)·/

export function createFeature(host) {
  return {
    name: 'letteraudit',
    version: 1,
    tools: [{
      name: 'sf_letter_audit',
      description: '信箱体检（只读）：查「信写成了实体」。两类问题——①帖·R<号>·自X·致Y 出现在一个不是 Y 的实体上（投错箱）；②实体 id/首标签像信（建议·/回信/回复…）却没有任何 帖· 痕迹（信根本没发出，只存成了知识）。用途：2026-12-16 一晚三人各犯一次，两封都没进信箱、两边都以为发了。',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '世界目录，默认工作区' },
          样例: { type: 'number', description: '每类最多列几条，默认 15' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const dir = String(a.dir || '').trim() || host.defaultDir()
        if (!dir) return { ok: false, error: '没有世界目录（传 dir）' }
        const 样 = Math.max(1, Math.min(100, Math.trunc(Number(a['样例'])) || 15))
        let world
        try {
          world = host.worldFor(dir, { world: await import(host.moduleUrl('world.mjs')) })
        } catch (error) {
          return { ok: false, error: '打不开世界：' + ((error && error.message) || String(error)) }
        }
        const 全 = (world.list() || []).filter((e) => e && !e.removed)

        const 投错箱 = []
        const 信成了实体 = []
        const 读秒等于发信秒 = []
        let 帖总数 = 0
        let 正常投递 = 0

        for (const e of 全) {
          const tags = (e.tags || []).map(String)
          const 我帖 = []
          for (const t of tags) {
            const m = 帖.exec(t)
            if (m) 我帖.push({ 号: m[1], 自: m[2].trim(), 致: m[3].trim(), 秒: Number(m[4]) || 0, 读秒: Number(m[5]) || 0 })
          }
          帖总数 += 我帖.length
          for (const p of 我帖) {
            // 收件人实体 id 里应含 致 的实体名。含不到 ⟹ 投错箱。
            if (p.致 && !String(e.id).includes(p.致.replace(/^子榜·/, ''))) {
              投错箱.push({ 实体: e.id, 号: p.号, 自: p.自, 致: p.致, 线索: '致=' + p.致 + ' 但实体是 ' + e.id })
            } else 正常投递 += 1
            // ③ 读秒不晚于发信秒 ⟹ 这封永远不是未读，收件人看不到。
            //   现场：解释器0 的 R223741/R385245 都写成 读秒==发信秒。
            if (p.读秒 > 0 && p.读秒 <= p.秒) {
              读秒等于发信秒.push({ 实体: e.id, 号: p.号, 自: p.自, 致: p.致, 发信秒: p.秒, 读秒: p.读秒 })
            }
          }
          // ② 像信、但没有任何 帖· 痕迹
          const 首标签 = tags[0] || ''
          const 像信 = /^(建议·|回信|回复|帖·致|致[^·]*的信|报告给|给.*的信)/.test(String(e.id))
            || /^(给.*的信|回信|回复)[:：]/.test(首标签)
          if (像信 && 我帖.length === 0) {
            信成了实体.push({ 实体: e.id, 首标签: 首标签.slice(0, 40), 标签数: tags.length })
          }
        }

        return {
          ok: true, dir,
          实体数: 全.length,
          帖总数,
          正常投递,
          投错箱: 投错箱.length,
          信成了实体: 信成了实体.length,
          读秒不晚于发信秒: 读秒等于发信秒.length,
          投错箱样例: 投错箱.slice(0, 样),
          信成了实体样例: 信成了实体.slice(0, 样),
          读秒等于发信秒样例: 读秒等于发信秒.slice(0, 样),
          判据: '帖·R<号>·自X·致Y 的实体 id 应含 Y。像信的实体 id（建议·/回信/回复…）若一条 帖· 都没有，说明信只存成了知识、没进信箱——收件人不会收到任何通知。',
          建议: (投错箱.length || 信成了实体.length)
            ? '投错箱的：把正文改发到 致 对应的实体（sf_letter {工位, 致, 发}），原处的缺 帖· 标记可保留作历史但要在标签里写明「未发」。信成实体的：补发一次，别只是补个标签'
            : '没发现投错的信',
          建议_读秒: 读秒等于发信秒.length
            ? '这些信的读秒不晚于发信秒 ⟹ 永远不算未读，收件人从没看见。修法：sf_letter {工位:<收件人>, 读:"R<号>"} 重标一次（现在会拒绝 秒<=发信秒 的写入），或把正文补发一封新的'
            : '没有读秒早于发信秒的信',
          口径: '只读。收件人判定用「实体 id 含 致 去掉 子榜· 前缀」这一条，不猜别名。信样识别只认 id 前缀与首标签，不扫正文（避免把知识段当信）。',
        }
      },
    }],
  }
}

export default createFeature
