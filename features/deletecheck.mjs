// 子功能：删前验副本（sf_delete）—— 删任何东西之前，先证明别处还有一份。
//
// 为什么要有（原意见 E926934）：
//   2026-12-16 一晚真减了 3 条知识，全靠工作史恰好查得到；
//   抽查四条「日E」记录，三条查不到。世界有墓碑（removed:true），但墓碑只是「不再列出」，
//   没人验证过被删的内容**别处还有没有一份完整的**。
//
// 判据（照原意见）：删任何东西前先证明别处有副本。
//   「副本」在这个世界里是可算的，因为世界是 append-only 日志：
//     ① 该实体在 delta 日志里有过 act=add 记录 ⟹ add 的 new 字段就是它入册那一刻的完整快照；
//     ② 之后每次 update 都留了 old+new ⟹ 可以逐条回放到任意版本；
//     ③ 若实体来自 .md（section-* / 带 出自:*.md），源文件本身还在 ⟹ 副本＝源文件。
//   三样任有其一，就算「别处有副本」。
//
// 契约：只读。不改世界、不写文件、不删任何东西。
export const needs = ['moduleUrl', 'defaultDir', 'worldFor']

export function createFeature(host) {
  return {
    name: 'deletecheck',
    version: 1,
    tools: [{
      name: 'sf_delete',
      description: '删前验副本（只读）：删任何东西之前先证明别处还有一份。四类副本证据——①delta 日志里有 act=add 记录（new 字段＝入册完整快照）②后续 update 留了 old/new 可回放 ③实体来自 .md（section-* 或带 出自:*.md）且源文件还在 ④工作史里有它的交活记录。任有其一报「可删」，一项都没有报「不可删，说明理由」。用途：2026-12-16 一晚真减 3 条全靠工作史恰好查得到，抽查四条日E记录三条查不到；世界有墓碑但没人验证过内容别处还有没有。',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '世界目录，默认工作区' },
          实体: { type: 'string', description: '要删的实体 id（必填，或给 批量）' },
          批量: { type: 'array', items: { type: 'string' }, description: '一次验多个 id' },
          日志: { type: 'string', description: '可选：世界 delta 日志绝对路径。不给则自动在插件 wire/worlds 下找最新的' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const { readFileSync, existsSync, readdirSync, statSync } = await import('node:fs')
        const { join } = await import('node:path')
        const dir = String(a.dir || '').trim() || host.defaultDir()
        if (!dir) return { ok: false, error: '没有世界目录（传 dir）' }

        // 找世界 delta 日志
        // 【2026-12-16 工位7 v2】v1 按「文件最大」挑，挑中 2ed754f6.log（8.0MB，最后写于 12-15 01:10），
        //   而当前世界是 64b61005.log（7.2MB，12-16 02:01 仍在写）。最大 ≠ 当前。
        //   改按 mtime 最新挑——正在被写的那个才是当前世界。
        let 日志 = String(a['日志'] || '').trim()
        if (!日志) {
          const 候选 = 'C:\\Users\\88888888\\.dsh\\profiles\\desktop\\local-packages\\dsh-ai-world\\wire\\worlds'
          try {
            const fs2 = readdirSync(候选).filter((f) => f.endsWith('.log'))
              .map((f) => ({ p: join(候选, f), mtime: statSync(join(候选, f)).mtimeMs }))
              .sort((x, y) => y.mtime - x.mtime)
            if (fs2.length) 日志 = fs2[0].p
          } catch (error) { /* 找不到就算了 */ }
        }
        if (!日志 || !existsSync(日志)) return { ok: false, error: '找不到世界 delta 日志（传 日志:"<绝对路径>"）' }

        // 一次把日志读完，建索引
        // 【2026-12-16 工位7 v3】v2 只扫 delta 行，报「没有 add」——因为这个实体的 add 已经被折进 __base 快照了。
        //   世界是 append-only，但会定期 compact：老 delta 折成一行 __base，其 entities 字段是当时的全量快照串。
        //   ⟹ 副本证据必须先看 __base 里有没有这个 id，再看 delta。
        const 索引 = new Map()
        const 全部add = new Set()
        const 全部update = new Map()
        const 在base里 = new Set()
        let 行数 = 0
        let base实体数 = 0
        try {
          const t = readFileSync(日志, 'utf8')
          for (const line of t.split(/\r?\n/)) {
            const s = line.trim()
            if (!s || !s.startsWith('{')) continue
            let d = null
            try { d = JSON.parse(s) } catch (error) { continue }
            行数 += 1
            if (d.__base) {
              // entities 是字符串数组，每条形如 id=xxx|type=...|v=...
              const arr = Array.isArray(d.entities) ? d.entities : []
              base实体数 = arr.length
              for (const item of arr) {
                const 头 = String(item).split('|')[0]
                if (头.startsWith('id=')) 在base里.add(头.slice(3))
              }
              continue
            }
            const id = String(d.id || '')
            const act = String(d.act || '')
            if (!id) continue
            if (act === 'add') 全部add.add(id)
            if (act === 'update') 全部update.set(id, (全部update.get(id) || 0) + 1)
          }
        } catch (error) {
          return { ok: false, error: '日志读不了：' + ((error && error.message) || String(error)) }
        }

        // 世界当前实体
        let world
        try {
          world = host.worldFor(dir, { world: await import(host.moduleUrl('world.mjs')) })
        } catch (error) {
          return { ok: false, error: '打不开世界：' + ((error && error.message) || String(error)) }
        }
        const 全 = (world.list() || []).filter((e) => e && !e.removed)
        const byId = new Map(全.map((e) => [String(e.id), e]))

        // 工作史：有没有提到这个 id
        let 工作史全文 = ''
        try { 工作史全文 = readFileSync(join(dir, '_工作史.jsonl'), 'utf8') } catch (error) { 工作史全文 = '' }

        const 验一 = (id) => {
          const e = byId.get(id)
          const 证据 = []
          // ① delta 里有 add，或已折进 __base 快照
          const 有add = 全部add.has(id)
          const 在base = 在base里.has(id)
          if (有add) 证据.push('delta日志 act=add（new 字段＝入册完整快照）')
          else if (在base) 证据.push('__base 快照里有它（' + base实体数 + ' 条全量快照之一，内容已保在快照里）')
          // ② 有 update（旧值可回放）
          const nUpd = 全部update.get(id) || 0
          if (nUpd > 0) 证据.push('delta日志 ' + nUpd + ' 条 update（old/new 可回放）')
          // ③ 来自 .md
          const tags = e ? (e.tags || []).map(String) : []
          const 出自 = tags.find((t) => /^出自[:：]/.test(t))
          const 是段 = /^section-[0-9a-f]+$/.test(id)
          if (出自 || 是段) {
            const 文件 = 出自 ? String(出自).replace(/^出自[:：]\s*/, '').trim() : null
            if (文件) {
              const p = join(dir, 文件)
              if (existsSync(p)) 证据.push('源文件还在：' + 文件)
              else 证据.push('（来自 ' + 文件 + '，但该文件不在了）')
            } else if (是段) {
              证据.push('是 .md 切出的段（section-*），可用 wire source 取原文')
            }
          }
          // ④ 工作史里提到过
          const 工作史里 = 工作史全文.includes(id)
          if (工作史里) 证据.push('工作史里有这条的记录')
          const 可删 = 证据.filter((x) => !x.startsWith('（')).length > 0
          return {
            实体: id, 现在在册: !!e,
            可删,
            证据,
            判: 可删
              ? '可删：至少一条副本证据成立（' + 证据[0] + '）'
              : '不可删：日志里没有 add、没有 update、不是 .md 段、工作史里也查不到——删了就真没了',
          }
        }

        if (Array.isArray(a['批量']) && a['批量'].length) {
          const 表 = a['批量'].slice(0, 200).map((x) => 验一(String(x)))
          return {
            ok: true, dir, 模式: '批量', 日志, 日志行数: 行数, 条数: 表.length,
            可删: 表.filter((x) => x.可删).length,
            不可删: 表.filter((x) => !x.可删).length,
            不可删清单: 表.filter((x) => !x.可删).map((x) => x.实体),
            表,
            口径: '只读。副本证据四类：delta add / delta update / .md 源文件 / 工作史记录。任有其一即可删。不删任何东西。',
          }
        }

        const id = String(a['实体'] || '').trim()
        if (!id) return { ok: false, error: '缺 实体（或给 批量:[…]）' }
        const r = 验一(id)
        return {
          ok: true, dir, ...r, 日志, 日志行数: 行数,
          怎么真删: r.可删 ? 'wire_remove {id:"' + id + '"}（有引用会拒，force:true 先清引用）' : '先给它留一份副本，再删',
          口径: '只读。副本证据四类：delta add / delta update / .md 源文件 / 工作史记录。任有其一即可删。不删任何东西。',
        }
      },
    }],
  }
}

export default createFeature
