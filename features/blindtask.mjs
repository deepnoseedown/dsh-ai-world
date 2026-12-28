// 子功能：盲区→任务（sf_blindtask）—— 把 sf_blindspot 的「空表 / 判据缺位」候选转成一条可领的 意· 单。
// 2026-12-20 工位7：用户判「连线不是 KPI，没消费方」。所以这里只收有对象的缺口（空表/判据缺位），
//   孤岛 / 无坐标 / 死角 一律不建单（等 wire_ask 真会走链再谈）。
export const needs = ['moduleUrl', 'defaultDir', 'worldFor', 'readAxisVocab', 'readAxisCoords', 'appendComplaint']

export function createFeature(host) {
  return {
    name: 'blindtask',
    version: 1,
    tools: [{
      name: 'sf_blindtask',
      description: '盲区→任务：把 sf_blindspot 的空表/判据缺位候选转成可领的 意·（挂 plugin-audit）。默认只预览；确认:true + 选:[i,...] 才开单（appendComplaint 自带短号去重）。孤岛/无坐标/死角不建单（不是 KPI）。',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '世界目录，默认工作区' },
          阈值: { type: 'number', description: '空表阈值，默认 0.5' },
          top: { type: 'number', description: '清单最多列 N 条（默认 30，上限 200）；候选/可开按先筛后全量算' },
          确认: { type: 'boolean', description: 'true + 选:[i,...] 才真开单；默认只预览' },
          选: { type: 'array', items: { type: 'number' }, description: '预览清单里的 i 数组' },
          需要: { type: 'string', description: '谁需要它（写进任务文字 需:…），可选' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const dir = String(a.dir || '').trim() || host.defaultDir()
        if (!dir) return { ok: false, error: '没有世界目录（传 dir）' }
        const topN = Math.max(1, Math.min(200, Number.isFinite(Number(a.top)) ? Math.floor(Number(a.top)) : 30))
        const th = Number.isFinite(Number(a['阈值'])) ? Number(a['阈值']) : 0.5
        const bsMod = await import(new URL('./blindspot.mjs', import.meta.url).href)
        const bs = await bsMod.createFeature(host)
        const bsTool = (bs.tools || []).find((t) => t.name === 'sf_blindspot')
        if (!bsTool) return { ok: false, error: 'blindspot 工具找不到' }
        const v = await bsTool.execute({ dir, top: 200, '阈值': th, '只类': ['空表', '判据缺位'] })
        if (!v || v.ok === false) return { ok: false, error: 'blindspot 失败', detail: v && v.error }

        let 旧意 = []
        try {
          const world = await host.worldFor(dir, { world: await import(host.moduleUrl('world.mjs')) })
          const pa = world.get ? world.get('plugin-audit') : null
          旧意 = ((pa && pa.tags) || []).map(String).filter((t) => t.startsWith('意·'))
        } catch (error) { void error }

        const 候选 = []
        for (const x of (v.top || [])) {
          const 类 = String(x.类 || '')
          if (类 !== '空表' && 类 !== '判据缺位') continue
          const 对象 = String(x.对象 || '')
          if (/^assistant/i.test(对象)) continue   // 助手是身份记录，不适用判据（E097827 已判）
          const n = Number(x.数) || 0
          const 证 = String(x.证据 || '')
          const 覆m = /(\d+)%/.exec(证)
          const 覆盖m = 类 === '空表' ? 覆m : /缺位\s*(\d+)%/.exec(String(x['为什么看不到'] || ''))
          const 覆盖 = 覆盖m ? 覆盖m[1] + '%' : null
          const 归m = /该归\s*([^\s；]+)/.exec(证)
          const 归 = 归m ? 归m[1].replace(/·/g, ' ') : ''
          const 对文 = 对象.replace(/[·「」]/g, ' ').replace(/\s+/g, ' ').trim()
          let 文字 = 类 === '空表'
            ? ('盲区·空表 ' + 对文 + ' ' + n + '条' + (覆m ? ' 覆' + 覆m[1] + '%' : '') + (归 ? ' 归 ' + 归 : ''))
            : ('盲区·判据缺位 ' + 对文 + ' ' + n + '条 ' + (归 ? '归 ' + 归 : ''))
          if (a['需要']) 文字 += ' 需:' + String(a['需要'])
          文字 = 文字.replace(/[,|]/g, ' ').replace(/·/g, ' ').slice(0, 60)
          const m = /^(.+?)·缺「(.+?)」$/.exec(对象)
          const toks = m ? [m[1], m[2]] : 对象.replace(/[·「」]/g, ' ').split(/\s+/).filter((w) => w.length >= 2)
          // 去重更严：旧单必须同属这一类（类锚），再要求主体/缺标签都在；
          //   原来任意两子串 includes 就把旧单「…消费账…状态卡…」当成「账·缺状态」已有。
          const 类锚 = 类 === '空表' ? '空表' : '判据缺位'
          const 已有 = toks.length > 0 && 旧意.some((t) => t.includes(类锚) && toks.every((w) => t.includes(w)))
          候选.push({ i: 候选.length, 类, 对象, 数: n, 覆盖, 文字, 已有 })
        }

        const 选 = Array.isArray(a['选']) ? a['选'].map(Number).filter((x) => Number.isInteger(x)) : []
        if (a['确认'] !== true || !选.length) {
          const 可开 = 候选.filter((c) => !c.已有).map((c) => c.i)
          const 清单 = 候选.slice(0, topN).map((c) => ({ i: c.i, 类: c.类, 对象: c.对象, 数: c.数, 文字: c.文字, 已有: c.已有 }))
          return { ok: true, dir, 模式: '预览（要开单请 确认:true + 选:[i,...]）', 候选数: 候选.length, 可开, 可开数: 可开.length, 清单,
            ...(候选.length > 清单.length ? { 清单省: 候选.length - 清单.length, 说明: '清单只列前 ' + topN + ' 条；可开 里的 i 仍可直接开单（不限于清单）' } : {}) }
        }

        const 出 = []
        // 【2026-12-20 工位7·lead16】缺口单闭环(a)：新开的 意· 记基线 → <dir>/_缺口基线.json
        //   { 编号, 类, 对象, 数, 覆盖, seq, 阈值 }；完-E 时按同口径复算（见 index.js 复算缺口基线）。
        const fsm = await import('node:fs')
        const pathm = await import('node:path')
        const { 短号 } = await import(new URL('./box.mjs', import.meta.url).href)
        const 基线路 = pathm.join(String(dir), '_缺口基线.json')
        let 基线表 = {}
        try { const j = JSON.parse(fsm.readFileSync(基线路, 'utf8').replace(/^\uFEFF/, '')); if (j && typeof j === 'object' && !Array.isArray(j)) 基线表 = j } catch (error) { 基线表 = {} }
        let 记了基线 = 0
        for (const i of 选) {
          const c = 候选[i]
          if (!c) { 出.push({ i, ok: false, error: '无此 i' }); continue }
          if (c.已有) { 出.push({ i, ok: false, 跳过: '已有同词旧单' }); continue }
          const r = await host.appendComplaint(dir, { '助手': '盲区派活', '类别': '缺', '意见': c.文字 })
          const 条 = { i, ok: !!(r && r.ok), 文字: c.文字, ...(r && r.ok ? { 未处理数: r.未处理数 } : { error: r && r.error }) }
          if (r && r.ok && !r.跳过 && r.tag) {
            const 号 = 短号(r.tag, 'E')
            条.编号 = 号
            if (!基线表[号]) {
              基线表[号] = { 编号: 号, 类: c.类, 对象: c.对象, 数: c.数, 覆盖: c.覆盖, seq: v.世界版本, 阈值: th, ts: Date.now() }
              记了基线 += 1
            }
          }
          出.push(条)
        }
        if (记了基线) { try { fsm.writeFileSync(基线路, JSON.stringify(基线表, null, 2) + '\n', 'utf8') } catch (error) { /* 基线写不了不挡开单 */ } }
        return { ok: 出.every((x) => x.ok || x.跳过), dir, 已处理: 出.length, 出, ...(记了基线 ? { 基线: '已记 ' + 记了基线 + ' 条 → ' + 基线路 } : {}) }
      },
    }],
  }
}