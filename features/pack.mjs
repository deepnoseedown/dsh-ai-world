// 子功能 pack：单包口 sf_pack —— 1 次调用给 原文+相关 progs≤8+候选判据≤30（含 id/锚）+字节。只读。
import { 短号 as 公共短号 } from './box.mjs'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
export const needs = ['moduleUrl', 'defaultDir', 'worldFor']
export function createFeature(host) {
  return { name: 'pack', version: 1, tools: [{
    name: 'sf_pack',
    description: '单包口（只读）：给单号一次回 {原文, progs≤8, 候选判据≤30（含 id/锚）, 字节}。',
    parameters: { type: 'object', properties: { 单: { type: 'string' }, dir: { type: 'string' } }, required: ['单'], additionalProperties: false },
    output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
    async execute(args) {
      const a = args || {}
      const dir = String(a.dir || '').trim() || host.defaultDir()
      if (!dir) return { ok: false, error: '没有世界目录' }
      const m = /E?\s*(\d{6})/i.exec(String(a['单'] || a['编号'] || '').trim())
      if (!m) return { ok: false, error: '单 形如 E123456' }
      const 号 = 'E' + m[1]
      let world
      try { world = await host.worldFor(dir, { world: await import(host.moduleUrl('world.mjs')) }) } catch (e) { return { ok: false, error: '打不开世界：' + String((e && e.message) || e) } }
      const all = (typeof world.all === 'function' ? (world.all() || []) : (world.list() || [])).filter((e) => e && !e.removed)
      let 原文 = '', 作者 = '', 类别 = '', 完 = null
      for (const e of all) { for (const t of (e.tags || []).map(String)) {
        if (t.startsWith('意·') && 公共短号(t, 'E') === 号) { const mm = /^意·([^·]*)·([^·]*)·([\s\S]*)$/.exec(t); 作者 = mm ? mm[1] : ''; 类别 = mm ? mm[2] : ''; 原文 = mm ? mm[3] : t.slice(2) }
        if (!完) { const 完m = new RegExp('^完[-－]\\s*' + 号 + '\\s*[:：]?\\s*([\\s\\S]*)$', 'i').exec(t); if (完m) 完 = { 实体: String(e.id), 结论: String(完m[1] || '').trim() } }
      } if (原文) break }
      if (!原文) {
        // 2026-12-20 工位7·lead16：已结单指路（E461146 实测：意· 已删、完-E 还在，原只说「找不到」）。
        let 史交 = null, 史结 = false
        if (!完) {
          try {
            const 行们 = readFileSync(join(dir, '_工作史.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean)
            for (const l of 行们) {
              if (!l.includes(号)) continue
              try {
                const j = JSON.parse(l)
                if (!j || String(j.编号 || '').toUpperCase() !== 号) continue
                const 动 = String(j.动作 || '')
                const 结 = String(j.结论 || '')
                if (!史交 && (/^(交|完)/.test(动) || /^完[-－]/.test(结))) 史交 = { 结论: 结.replace(/^完[-－]\s*E\d{6}\s*[:：]?\s*/, '').slice(0, 160), 助手: String(j.助手 || '') }
                if (/^(结|完)/.test(动)) 史结 = true
              } catch (error) { /* 坏行跳过 */ }
            }
          } catch (error) { /* 无史 */ }
        }
        if (完 || 史交 || 史结) {
          const 是交 = !!(完 || 史交)
          const 结论 = 完 ? 完.结论 : (史交 ? 史交.结论 : '')
          const 完处 = 完 ? '（完-' + 号 + ' 在 ' + 完.实体 + ' 上）' : (史交 ? '（_工作史 有交活记录）' : '（_工作史 有结单记录）')
          return {
            ok: false, 单: 号, 状态: 是交 ? '已交活' : '已结', 已结: true,
            ...(是交 ? { 交活: { 结论: String(结论 || '').slice(0, 160) } } : {}),
            ...(完 ? { 完: '完-' + 号, 完在: String(完.实体) } : {}),
            error: 号 + ' ' + (是交 ? '已交活/已结' : '已结') + 完处 + '：意· 已删，原文不在箱里。看 sf_progress {编号:"' + 号 + '"} 或用 E 号查（完-/工作史）。',
            下一步: 'sf_progress {编号:"' + 号 + '"}',
          }
        }
        return { ok: false, 单: 号, error: '找不到 意· ' + 号 + '（也没有 完-' + 号 + ' 或交活/结单记录：未领、编号写错，或已被强制删）' }
      }
      // 2026-12-20 工位7·lead16：切词统一（progs 与 候选判据 同源）——
      //   ASCII 词 + 中英数混排 2–4 字 n-gram（「23骨」不再被切成单字丢掉；数字旁单字只留非量词如 骨）。
      //   IDF 降噪：progs 名6/用途4/头1；候选 名/应用6/用途4/标签2/正文1。
      const 停 = new Set(['需要', '现算', '建议', '工位', '程序', '按组', '组补', '带判据', '带状态', '条数', '世界', '自己', '现在', '只有', '第一', '一轮', '第一轮', 'md', 'tmp', '_tmp', 'lead', 'app', 'sf', 'the', 'and', 'for', 'with', 'progs', 'wu'])
      const 单停 = new Set([...'条位例下上中个只量步次等年月日秒分时点行字页份件张种些内前后左右第级版期轮层遍倍成折度米格块根组对缺需归覆仅带按共约余剩为是的了在把到和与或及以于由被将所但若则即且并可要会能对从向这那其之也都就而有未已让给跟同如比得着过们吗呢吧啊呀哦嗯么样'])
      const 关词 = (s) => {
        const multi = new Set(), single = new Set()
        for (const m of String(s || '').matchAll(/[A-Za-z_][A-Za-z0-9_]*/g)) { const t = m[0].toLowerCase(); if (t.length >= 2 && !停.has(t) && !/^e\d{6}$/.test(t)) multi.add(t) }
        for (const m of String(s || '').matchAll(/[A-Za-z0-9_\u4e00-\u9fa5]+/g)) {
          const run = m[0]
          for (let n = 2; n <= 4; n++) for (let i = 0; i + n <= run.length; i++) { const t = run.slice(i, i + n); if (/^[A-Za-z0-9_]+$/.test(t)) continue; if (!停.has(t)) multi.add(t) }
        }
        const str = String(s || '')
        for (let i = 0; i < str.length; i++) {
          const ch = str[i]
          if (!/[\u4e00-\u9fa5]/.test(ch) || 单停.has(ch)) continue
          const prev = i > 0 ? str[i - 1] : '', next = i + 1 < str.length ? str[i + 1] : ''
          if (/\d/.test(prev) || /\d/.test(next)) single.add(ch)
        }
        return { multi: [...multi], single: [...single] }
      }
      const 关词们 = 关词(原文)
      const 关词全 = [...关词们.multi, ...关词们.single]
      let files = []
      try { files = readdirSync(join(dir, 'progs')).filter((f) => f.endsWith('.wu')) } catch (e) { files = [] }
      const 程序们 = []
      for (const f of files) { let head = ''; try { head = readFileSync(join(dir, 'progs', f), 'utf8').slice(0, 4000) } catch (e) { continue }
        const 用途 = ((head.match(/^#\s*用途\s*[:：]\s*(.+)$/m) || [])[1] || '').trim().slice(0, 60)
        程序们.push({ 名: f.replace(/\.wu$/, ''), 用途, head }) }
      const 程序词频 = new Map()
      for (const t of 关词全) { let d = 0; for (const p of 程序们) if (p.名.includes(t) || p.head.includes(t)) d += 1; 程序词频.set(t, d) }
      const scored = 程序们.map((p) => {
        let score = 0
        for (const t of 关词全) {
          let s = 0
          if (p.名.includes(t)) s += 6
          if (p.用途.includes(t)) s += 4
          if (p.head.includes(t)) s += 1
          if (s) score += s * Math.log(1 + 程序们.length / (1 + (程序词频.get(t) || 0)))
        }
        return { 名: p.名, 用途: p.用途, score }
      })
      scored.sort((x, y) => y.score - x.score || x.名.localeCompare(y.名))
      const progs = scored.slice(0, 8).map((x) => ({ 名: x.名, 用途: x.用途 }))
      const 候选全 = []
      for (const e of all) {
        const id = String(e.id || '')
        if (!id.startsWith('app-')) continue
        const tags = (e.tags || []).map(String)
        if (tags.some((t) => t.startsWith('判据'))) continue
        const nm = id.slice(4)
        let 正文 = ''
        try { 正文 = readFileSync(join(dir, 'progs', nm + '.wu'), 'utf8') } catch (e) { 正文 = '' }
        const 锚 = ((正文.match(/^#\s*用例.*$/m) || [])[0] || '').trim().slice(0, 90)
        const 用途行 = ((正文.match(/^#\s*用途\s*[:：]\s*(.+)$/m) || [])[1] || '').trim()
        const 用途标 = tags.filter((t) => /^用途[:：]/.test(t)).map((t) => t.replace(/^用途[:：]\s*/, '')).join(' ')
        const 名文 = nm + ' ' + (tags.find((t) => /^应用[:：]/.test(t)) || '')
        const 标签文 = tags.filter((t) => !/^(程序码|程序盒子|来源|晶|验|应用|用途|程序文件|验证者|数据|替代)[:：]?/.test(t) && !t.startsWith('链·组件')).join(' ')
        const 正文文 = 正文.slice(0, 3000)
        候选全.push({ id, 锚: 锚 || '(无 # 用例)', 名文, 用途文: (用途标 + ' ' + 用途行).trim(), 标签文, 正文文, 全文: 名文 + ' ' + 用途标 + ' ' + 用途行 + ' ' + 标签文 + ' ' + 正文文, 序: 候选全.length })
      }
      const 词频 = new Map()
      for (const t of 关词全) { let d = 0; for (const c of 候选全) if (c.全文.includes(t)) d += 1; 词频.set(t, d) }
      for (const c of 候选全) {
        let 分 = 0
        for (const t of 关词全) {
          let s = 0
          if (c.名文.includes(t)) s += 6
          if (c.用途文.includes(t)) s += 4
          if (c.标签文.includes(t)) s += 2
          if (c.正文文.includes(t)) s += 1
          if (s) 分 += s * Math.log(1 + 候选全.length / (1 + (词频.get(t) || 0)))
        }
        c.分 = 分
      }
      候选全.sort((a, b) => b.分 - a.分 || a.序 - b.序)
      const 候选判据 = 候选全.slice(0, 30).map((x) => ({ id: x.id, 锚: x.锚 }))
      const 体 = { ok: true, 单: 号, 作者, 类别, 原文, progs, 候选判据 }
      体.字节 = Buffer.byteLength(JSON.stringify(体), 'utf8')
      return 体
    }
  }] }
}
