// 子功能：推翻制度（sf_retract）—— 每条被推翻的原文还在，且能查到依据。
//
// 为什么要有（原意见 E580035）：
//   世界有 overturn 链，但没有制度。链只是「A 指向 B」——它说不出三件必须说的事：
//     ① 被推翻的那条**原文还在不在**（最容易被悄悄删掉的就是它）；
//     ② 推翻它的人凭什么（依据是哪条知识、哪一次裁定）；
//     ③ 后来有没有人再推翻这条推翻（推翻也可以被推翻）。
//   2026-12-16 实测：世界上 28 条 overturn 链，全部来自同一个实体「裁定·验不等于查出处」，
//   被推翻的 section 原文都还在（section-0085f55aee20 → 涟漪文明·总种子库核心主库.md 第 179 段，验:3/21/3/1 争议 1）。
//   但那是我一条条手查的——没有工具，这条腿就站不住。
//
// 判据（照原意见）：
//   每条被推翻的原文还在且能查到依据。
//   「能查到依据」拆成可算的三问：
//     · 推翻方实体存在吗？它自己带依据标签吗（链·/依据/落实/来源）？
//     · 被推翻方还存在吗？它的原文还能取到吗（原文/文件/出自）？
//     · 被推翻方有没有验:n 的争议计数 d>0（说明 OVERTURN 已被结算系统看见）？
//
// 契约：只读。不改世界、不写文件。
export const needs = ['moduleUrl', 'defaultDir', 'worldFor']

export function createFeature(host) {
  return {
    name: 'retract',
    version: 1,
    tools: [{
      name: 'sf_retract',
      description: '推翻制度（只读）：把世界上所有 overturn 链摊成一张表，逐条判三件——①被推翻的原文还在吗（实体还在、原文/文件可查）②推翻方有依据吗（自己带 链·/依据/落实/来源 标签）③被推翻方有没有争议计数 d>0。最后给「这条推翻站不站得住」。用途：世界有 overturn 链但没制度，链只说 A 指向 B，说不出原文在不在、凭什么推、谁再审。',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '世界目录，默认工作区' },
          样例: { type: 'number', description: '最多列几条，默认 20' },
          实体: { type: 'string', description: '只看这一条被推翻的实体（给 id）' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const dir = String(a.dir || '').trim() || host.defaultDir()
        if (!dir) return { ok: false, error: '没有世界目录（传 dir）' }
        const 样 = Math.max(1, Math.min(200, Math.trunc(Number(a['样例'])) || 20))
        const 只看 = String(a['实体'] || '').trim()
        let world
        try {
          world = host.worldFor(dir, { world: await import(host.moduleUrl('world.mjs')) })
        } catch (error) {
          return { ok: false, error: '打不开世界：' + ((error && error.message) || String(error)) }
        }
        const 全 = (world.list() || []).filter((e) => e && !e.removed)
        const byId = new Map(全.map((e) => [String(e.id), e]))

        // 收集所有 overturn 边
        const 边 = []
        for (const e of 全) {
          for (const l of (Array.isArray(e.links) ? e.links : [])) {
            if (l && l.kind === 'overturn' && l.to) 边.push({ 推翻方: String(e.id), 被推翻: String(l.to) })
          }
        }
        const 选中 = 只看 ? 边.filter((x) => x.被推翻 === 只看 || x.推翻方 === 只看) : 边

        const 依据正则 = /^(链·|依据[:：]|落实|来源[:：]|出处[:：])/
        // 【2026-12-16 工位7 v2】v1 判「原文在」用 原文|出自|文件 标签，结果 27 条全报「没有原文」。
        //   原因：world.list() 拿到的实体不带 file/原文 字段——那两个字段只在 wire source 里现算。
        //   我手工查 section-0085f55aee20 时 source 明明返回了 file 与 原文，于是误以为 list() 也有。
        //   改：list() 能看见的原文线索是 出自:*.md 标签与 section- 前缀（它就是 md 切出来的段）本身。
        //   只要实体还在，且 id 是 section-* 或带 出自:.md，就算原文可查（段→文件→行号由 wire source 取得到）。
        const 原文正则 = /^(出自[:：]|来源[:：].*\.md|文件[:：])/
        const 是段落 = (id) => /^section-[0-9a-f]+$/.test(String(id))
        const 表 = []
        for (const x of 选中) {
          const 甲 = byId.get(x.推翻方)
          const 乙 = byId.get(x.被推翻)
          const 甲tags = 甲 ? (甲.tags || []).map(String) : []
          const 乙tags = 乙 ? (乙.tags || []).map(String) : []
          // ① 被推翻的原文还在吗
          const 乙在 = !!乙
          const 乙有原文 = 乙tags.some((t) => 原文正则.test(t)) || 是段落(x.被推翻)
          const 原文在 = 乙在 && 乙有原文
          // ② 推翻方有依据吗
          const 甲在 = !!甲
          const 甲依据 = 甲tags.filter((t) => 依据正则.test(t)).slice(0, 3)
          const 有依据 = 甲在 && 甲依据.length > 0
          // ③ 被推翻方争议计数
          let d = 0
          for (const t of 乙tags) {
            const m = /^验\s*[:：]\s*(\d+)\s*\/\s*(\d+)\s*\/\s*(\d+)\s*\/\s*(\d+)/.exec(t)
            if (m) d = Number(m[4]) || d
          }
          const 站得住 = 原文在 && 有依据
          表.push({
            推翻方: x.推翻方, 被推翻: x.被推翻,
            原文在: 原文在, 依据在: 有依据, 争议计数d: d, 站得住,
            ...(原文在 ? {} : { 坏在哪: 乙在 ? '被推翻方没有原文/文件标签（原文可能已被改掉）' : '被推翻的实体已不存在（墓碑或删除）' }),
            ...(有依据 ? {} : { 缺: 甲在 ? '推翻方自己没有 链·/依据/落实/来源 标签' : '推翻方实体不存在' }),
            推翻方依据: 甲依据,
          })
        }

        const 不站得住 = 表.filter((x) => !x.站得住)
        const 有争议 = 表.filter((x) => x.争议计数d > 0).length
        return {
          ok: true, dir,
          overturn总条数: 边.length,
          本次检查: 表.length,
          站得住: 表.length - 不站得住.length,
          站不住: 不站得住.length,
          被推翻方有争议计数: 有争议,
          不站得住样例: 不站得住.slice(0, 样),
          表: 表.slice(0, 样),
          判据: '站得住 = 被推翻方实体还在且带原文/文件标签（原文没被悄悄删掉） 且 推翻方自己带 链·/依据/落实/来源 之一（说得清凭什么）。争议计数 d>0 说明这条推翻已被结算系统看见，是加分项不是必要条件。',
          口径: '只读。三条都可算：实体存不存在、标签有没有、争议计数是多少。不判断「推翻得对不对」——那要人看原文。',
        }
      },
    }],
  }
}

export default createFeature
