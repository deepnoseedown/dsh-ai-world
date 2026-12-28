// 子功能：摄取入口（sf_intake_ledger / sf_intake_check / sf_intake_pool）。全部只读：不写世界、不调 wire_*。
// 契约同 links.mjs：export const needs + export function createFeature(host) → {name,version,tools}。
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'

export const needs = ['defaultDir', 'worldFor', 'moduleUrl']

const 净 = (s) => String(s ?? '').replace(/\r/g, '').replace(/\s+/g, ' ').trim()
const 去标 = (s) => 净(s).toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '')

function 三合(s, k = 3) {
  const z = 去标(s)
  const st = new Set()
  for (let i = 0; i + k <= z.length; i++) st.add(z.slice(i, i + k))
  return st
}

function dice(a, b) {
  if (!a.size || !b.size) return 0
  let n = 0
  for (const x of a) if (b.has(x)) n++
  return (2 * n) / (a.size + b.size)
}

const 错文 = (error) => (error && error.message) || String(error)

export function createFeature(host) {
  const 定目录 = (a) => String((a && a.dir) || '').trim() || host.defaultDir() || ''

  async function 活实体(dir) {
    const wm = await import(host.moduleUrl('world.mjs'))
    const w = await host.worldFor(dir, { world: wm })
    const 源 = (w && typeof w.list === 'function' ? w.list() : (w && typeof w.all === 'function' ? w.all() : [])) || []
    return 源.filter((e) => e && !e.removed)
  }

  const 工具集 = [
      {
        name: 'sf_intake_ledger',
        description: '读世界目录下的 _摄取账.jsonl 摄取账（只读，不写世界、不写文件）：报批数、批列表、最近一批的率/成本/世界版本摘要；给 批 只看批名含该串的批；明细:true 时带命中的完整账目。',
        parameters: {
          type: 'object',
          properties: {
            dir: { type: 'string', description: '世界存档目录，默认 host.defaultDir()' },
            批: { type: 'string', description: '只看批名含这个串的账目（不给=全部）' },
            明细: { type: 'boolean', description: 'true=附命中的完整账目数组（默认只给摘要）' },
          },
          additionalProperties: false,
        },
        output: { schema: { type: 'object' }, render(a, v) { return [{ type: 'text', text: JSON.stringify(v) }] } },
        async execute(args) {
          const a = args || {}
          const dir = 定目录(a)
          if (!dir) return { ok: false, error: '没有世界目录：请给 dir' }
          const 文件 = path.join(dir, '_摄取账.jsonl')
          let 文 = ''
          try { 文 = readFileSync(文件, 'utf8') } catch (error) {
            const 缺 = error && error.code === 'ENOENT' ? '缺[未]：' : '读不了：'
            return { ok: false, dir, 文件, error: 缺 + 文件 + '（' + 错文(error) + '）' }
          }
          const 全 = []
          let 坏行 = 0
          for (const 行 of 文.replace(/^\uFEFF/, '').split(/\r?\n/)) {
            const s = 行.trim()
            if (!s) continue
            try {
              const o = JSON.parse(s)
              if (o && typeof o === 'object' && !Array.isArray(o)) 全.push(o)
              else 坏行++
            } catch { 坏行++ }
          }
          const 批过滤 = a.批 === undefined || a.批 === null ? '' : String(a.批).trim()
          const 命中 = 批过滤 ? 全.filter((e) => String(e.批 ?? '').includes(批过滤)) : 全
          const 批列表 = 命中.map((e) => String(e.批 ?? ''))
          const 末 = 命中.length ? 命中[命中.length - 1] : null
          let 最近 = null
          if (末) {
            最近 = { 批: 末.批, 时: 末.时 }
            for (const k of ['初筛', '率', '成本', '世界版本', '有验', '准入', '终版', '回滚基线', '源', '条每批']) {
              if (k in 末) 最近[k] = 末[k]
            }
          }
          const out = { ok: true, dir, 文件, 总行: 全.length, 批数: 命中.length, 批列表, 最近, 坏行 }
          if (a.明细) out.明细 = 命中
          return out
        },
      },
      {
        name: 'sf_intake_check',
        description: '摄取候选的世界前预检（只读，不写世界）：读候选 JSON，按 髓/链/判据或钥/界 查缺项与层、可投；骨谱=髓的字符三合集对每个活实体逐 tag 三合集算 Dice 取最高，全文合集辅，默认排掉带 批:<批> 的本批自己（可传 含本批:true 把本批也参比，复检旧批用）；同骨≥0.62、近亲≥0.30、余为新。另按候选 源.哈希 查 _准入清单/摄取账，回 同源已入/同源批。返回统计与最多 40 条裁决。',
        parameters: {
          type: 'object',
          properties: {
            文件: { type: 'string', description: '候选 JSON 文件路径：绝对路径或相对世界目录' },
            dir: { type: 'string', description: '世界存档目录，默认 host.defaultDir()' },
            同骨: { type: 'number', description: '同骨阈值，默认 0.62' },
            近亲: { type: 'number', description: '近亲阈值，默认 0.30' },
            含本批: { type: 'boolean', description: 'true=本批实体也参比（复检旧批用）；默认 false=排除本批自己' },
          },
          required: ['文件'],
          additionalProperties: false,
        },
        output: { schema: { type: 'object' }, render(a, v) { return [{ type: 'text', text: JSON.stringify(v) }] } },
        async execute(args) {
          const a = args || {}
          const dir = 定目录(a)
          if (!dir) return { ok: false, error: '没有世界目录：请给 dir' }
          const 给 = String(a.文件 ?? '').trim()
          if (!给) return { ok: false, error: '缺[未]：没给 文件（候选 JSON 路径）' }
          const 文件 = path.isAbsolute(给) ? 给 : path.resolve(dir, 给)
          let raw
          try { raw = JSON.parse(readFileSync(文件, 'utf8').replace(/^\uFEFF/, '')) } catch (error) {
            const 缺 = error && error.code === 'ENOENT' ? '缺[未]：' : '读不了或不是合法 JSON：'
            return { ok: false, 文件, error: 缺 + 文件 + '（' + 错文(error) + '）' }
          }
          if (!raw || typeof raw !== 'object' || !Array.isArray(raw.候选)) {
            return { ok: false, 文件, error: '候选 JSON 须形如 {批,抓时,源,候选:[…]}：缺 候选 数组' }
          }
          const 候选 = raw.候选
          const 批名 = raw.批 === undefined || raw.批 === null ? '' : String(raw.批).trim()
          const 数 = (v, 默认) => (v === undefined || v === null || Number.isNaN(Number(v)) ? 默认 : Number(v))
          const 同骨线 = 数(a.同骨, 0.62)
          const 近亲线 = 数(a.近亲, 0.30)
          const 源哈希 = String((raw.源 && raw.源.哈希) || '').trim()
          const 同源已入 = []
          const 同源批 = []
          if (源哈希) {
            try { const man = JSON.parse(readFileSync(path.join(dir, '_准入清单.json'), 'utf8')); for (const x of (man.条目 || [])) if (String(x.哈希 || '') === 源哈希) 同源已入.push({ 目标: String(x.目标 || ''), 时间: x.时间 || '' }) } catch (error) { /* no manifest */ }
            try { for (const line of readFileSync(path.join(dir, '_摄取账.jsonl'), 'utf8').split(/\r?\n/)) { if (!line.trim()) continue; try { const r = JSON.parse(line); if (r && r.源 && String(r.源.哈希 || '') === 源哈希) 同源批.push(String(r.批 || '')) } catch (error) { /* skip bad line */ } } } catch (error) { /* no ledger */ }
          }

          let 实体 = []
          try { 实体 = await 活实体(dir) } catch (error) {
            return { ok: false, 文件, error: '读世界失败：' + 错文(error) }
          }
          const 索引 = []
          let 本批排除 = 0
          for (const e of 实体) {
            const tags = Array.isArray(e.tags) ? e.tags.map((t) => String(t)) : []
            if (批名 && !a.含本批 && tags.includes('批:' + 批名)) { 本批排除 += 1; continue }
            const tagSets = []
            for (const t of tags) { const s = 三合(t); if (s.size) tagSets.push(s) }
            索引.push({ id: String(e.id ?? ''), tagSets, 全: 三合(tags.join(' ')) })
          }

          const 层计 = {}
          const 裁决全 = []
          let 新数 = 0, 近亲数 = 0, 同骨数 = 0, 退数 = 0
          for (const c of 候选) {
            const q = c && typeof c === 'object' ? c : {}
            const 缺项 = []
            if (!净(q.髓)) 缺项.push('髓')
            if (!净(q.链)) 缺项.push('链')
            if (!净(q.判据) && !净(q.钥)) 缺项.push('判据或钥')
            if (!净(q.界)) 缺项.push('界')
            const 层名 = String(q.层 || (q.程序 && q.用例 ? 'L1' : (q.外据 ? 'L2' : 'L3'))).trim() || 'L3'
            层计[层名] = (层计[层名] || 0) + 1
            const 有源 = Array.isArray(q.行) ? q.行.length > 0 : !!净(q.行)
            const 可投 = 缺项.length === 0 && 有源

            const 髓集 = 三合(q.髓)
            const 全集 = 三合([q.标题, q.髓, q.链, q.判据, q.钥, q.界].filter(Boolean).join(' '))
            let 最高 = 0
            let 指 = null
            for (const e of 索引) {
              let 髓分 = 0
              for (const ts of e.tagSets) { const d = dice(髓集, ts); if (d > 髓分) 髓分 = d }
              const 全文分 = dice(全集, e.全)
              const 分 = 髓分 > 全文分 ? 髓分 : 全文分
              if (分 > 最高) { 最高 = 分; 指 = e.id }
            }
            let 判 = '退'
            if (可投) 判 = 最高 >= 同骨线 ? '同骨' : (最高 >= 近亲线 ? '近亲' : '新')
            if (判 === '新') 新数++
            else if (判 === '近亲') 近亲数++
            else if (判 === '同骨') 同骨数++
            else 退数++
            裁决全.push({
              键: String(q.键 ?? ''),
              判,
              最高: Number(最高.toFixed(4)),
              指,
              缺项,
              层: 层名,
              可投,
              ...(可投 ? {} : { 缺源: !有源 }),
            })
          }
          const 统计 = { 候选: 候选.length, 新: 新数, 近亲: 近亲数, 同骨: 同骨数, 退: 退数, 层: 层计 }
          const 最多 = 40
          return {
            ok: true, 文件, 批: 批名, 实体数: 索引.length, 本批排除,
            阈: { 同骨: 同骨线, 近亲: 近亲线 },
            ...(本批排除 > 0 ? { 提示: '已排除 批:' + 批名 + ' 的 ' + 本批排除 + ' 条本批实体；复检旧批请换新批名或传 含本批:true' } : {}),
            统计, 可投: 候选.length - 退数, 裁决总数: 裁决全.length,
            ...(同源已入.length ? { 同源已入, 重复提示: '源哈希已在准入清单（同文件已入）→ 不再入，查差额用 cover' } : {}),
            ...(同源批.length ? { 同源批, 批提示: '源哈希已在摄取账（这个源进过批）→ 看批的准入/可问，不要重复入' } : {}),
            裁决: 裁决全.slice(0, 最多),
            ...(裁决全.length > 最多 ? { 裁决截断: true } : {}),
          }
        },
      },
      {
        name: 'sf_intake_cover',
        description: '摄取差分覆盖（只读）：按候选 髓/链/判据/钥/界 逐句，与该实体全文（出自/来源 md）做字符三合集覆盖率；报 已覆盖/部分/新 句数与新句的最高/指；无全文判未测。默认含本批（适合复检）；只报不删。',
        parameters: { type: 'object', properties: {
          文件: { type: 'string', description: '候选 JSON 文件路径：绝对路径或相对世界目录' },
          dir: { type: 'string', description: '世界存档目录，默认 host.defaultDir()' },
          同骨: { type: 'number', description: '已覆盖阈值，默认 0.62' },
          近亲: { type: 'number', description: '部分阈值，默认 0.30' },
          含本批: { type: 'boolean', description: 'true=本批实体也参比；默认 true（复检旧批用）' },
          最多: { type: 'number', description: '最多列几条新句，默认 12，上限 30' },
        }, required: ['文件'], additionalProperties: false },
        output: { schema: { type: 'object' }, render(a, v) { return [{ type: 'text', text: JSON.stringify(v) }] } },
        async execute(args) {
          const a = args || {}
          const dir = 定目录(a)
          if (!dir) return { ok: false, error: '没有世界目录：请给 dir' }
          const 给 = String(a.文件 ?? '').trim()
          if (!给) return { ok: false, error: '缺[未]：没给 文件（候选 JSON 路径）' }
          const 文件 = path.isAbsolute(给) ? 给 : path.resolve(dir, 给)
          let raw
          try { raw = JSON.parse(readFileSync(文件, 'utf8').replace(/^\uFEFF/, '')) } catch (error) {
            const 缺 = error && error.code === 'ENOENT' ? '缺[未]：' : '读不了或不是合法 JSON：'
            return { ok: false, 文件, error: 缺 + 文件 + '（' + 错文(error) + '）' }
          }
          if (!raw || typeof raw !== 'object' || !Array.isArray(raw.候选)) {
            return { ok: false, 文件, error: '候选 JSON 须形如 {批,抓时,源,候选:[…]}：缺 候选 数组' }
          }
          const 候选 = raw.候选
          const 批名 = raw.批 === undefined || raw.批 === null ? '' : String(raw.批).trim()
          const 数 = (v, 默认) => (v === undefined || v === null || Number.isNaN(Number(v)) ? 默认 : Number(v))
          const 同骨线 = 数(a.同骨, 0.62)
          const 近亲线 = 数(a.近亲, 0.30)
          const 含本批 = a.含本批 !== false
          const 最多 = Math.max(1, Math.min(30, Math.trunc(数(a.最多, 12))))
          let 实体 = []
          try { 实体 = await 活实体(dir) } catch (error) {
            return { ok: false, 文件, error: '读世界失败：' + 错文(error) }
          }
          const 文件表 = new Map()
          try { const ex = await import(host.moduleUrl('extract.mjs')); for (const ee of (ex.extractFromDir ? ex.extractFromDir(dir) : [])) if (ee && ee.id && ee.file) 文件表.set(String(ee.id), String(ee.file)) } catch (error) { /* 无 extract 就只靠 出自/来源 */ }
          const 索引 = []
          let 本批数 = 0
          for (const e of 实体) {
            const tags = Array.isArray(e.tags) ? e.tags.map((t) => String(t)) : []
            const 本批 = !!(批名 && tags.includes('批:' + 批名))
            if (本批) 本批数 += 1
            if (本批 && !含本批) continue
            const tagSets = []
            for (const tt of tags) { const ss = 三合(tt); if (ss.size) tagSets.push(ss) }
            let 文 = ''
            const 出自 = tags.find((tt) => tt.startsWith('出自:'))
            if (出自) { try { 文 = readFileSync(path.join(dir, 出自.slice(3)), 'utf8') } catch (error) { 文 = '' } }
            if (!文) {
              const 尝试 = []
              if (e.file) 尝试.push(String(e.file))
              if (e.path) 尝试.push(String(e.path))
              const 源标 = tags.find((tt) => tt.startsWith('来源:'))
              if (源标) {
                const 源文 = 源标.slice(3).replace(/:\d+(?:-\d+)?$/, '')
                if (源文) 尝试.push(源文, path.join(dir, 源文), path.join(path.dirname(dir), 源文))
              }
              const 抽取文件 = 文件表.get(String(e.id))
              if (抽取文件) 尝试.push(抽取文件)
              for (const 试 of 尝试) { if (文) break; try { 文 = readFileSync(path.isAbsolute(试) ? 试 : path.join(dir, 试), 'utf8') } catch (error) { /* try next */ } }
            }
            索引.push({ id: String(e.id ?? ''), 名: String(tags[0] ?? ''), tagSets, 可测: !!文, 全: 文 ? 三合(文) : new Set() })
          }
          const 可测索引 = 索引.filter((e) => e.可测)
          const 切 = (s) => String(s ?? '').replace(/\r/g, '').split(/[\n。！？!?；;]+/).flatMap((x) => x.split(/\s*(?:→|⇒|｜|\|)\s*/)).map((x) => x.trim()).filter((x) => x.length >= 4)
          const 统 = { 句: 0, 已: 0, 部: 0, 新: 0, 未测: 0 }
          const 裁 = []
          const 新句全 = []
          for (const c of 候选) {
            const q = c && typeof c === 'object' ? c : {}
            const 最 = { 已: 0, 部: 0, 新: 0 }
            if (!可测索引.length) { 统.未测 += 1; 裁.push({ 键: String(q.键 ?? ''), 判: '未测', 句: 0, 已: 0, 部分: 0, 新: 0, 未测: true }); continue }
            for (const 域 of ['髓', '链', '判据', '钥', '界']) {
              for (const 文 of 切(q[域])) {
                const 集 = 三合(文)
                let 最高 = 0, 指 = null, 指词 = ''
                for (const e of 可测索引) {
                  let 有 = 0
                  for (const g of 集) if (e.全.has(g)) 有 += 1
                  const 分 = 集.size ? 有 / 集.size : 0
                  if (分 > 最高) { 最高 = 分; 指 = e.id; 指词 = e.名 }
                }
                const 级 = 最高 >= 同骨线 ? '已' : (最高 >= 近亲线 ? '部' : '新')
                最[级] += 1; 统[级 === '已' ? '已' : (级 === '部' ? '部' : '新')] += 1; 统.句 += 1
                if (级 !== '已' && 新句全.length < 200) 新句全.push({ 键: String(q.键 ?? ''), 域, 文: 文.slice(0, 90), 级, 最高: Number(最高.toFixed(4)), 指, 指词: 指词.slice(0, 40) })
              }
            }
            const 总 = 最.已 + 最.部 + 最.新
            裁.push({ 键: String(q.键 ?? ''), 判: 总 === 0 ? '空' : (最.新 + 最.部 === 0 ? '已覆盖' : (最.已 + 最.部 === 0 ? '全新' : '有差')), 句: 总, 已: 最.已, 部分: 最.部, 新: 最.新 })
          }
          新句全.sort((x, y) => x.最高 - y.最高)
          const 示 = 新句全.slice(0, 最多)
          return { ok: true, 文件, 批: 批名, 实体数: 索引.length, 可测实体数: 可测索引.length, 未测实体数: 索引.length - 可测索引.length, 本批实体: 本批数, 含本批,
            阈: { 已覆盖: 同骨线, 部分: 近亲线 }, 切法: '句号/分号/叹问/换行 + 箭头 + 竖线',
            统计: { 候选: 候选.length, 句: 统.句, 已覆盖: 统.已, 部分: 统.部, 新: 统.新, 未测: 统.未测 },
            裁决: 裁.slice(0, 40), 新句: 示,
            ...(新句全.length > 最多 ? { 新句截断: true, 新句总: 新句全.length } : {}),
            口径: '只报不删：部分/新句都留下；同骨句才叫已覆盖。覆盖率=该句三合集落入某实体全文的比例；“指”是最高覆盖的实体 id。无全文可读的实体计未测，不当新。' }
        },
      },
      {
        name: 'sf_intake_grade',
        description: '只读：对一份稿 md/txt 调 grade.mjs，回 段数/种子/地方/不能进/级 + 明细（截20）；给 判级种子率 用。只判结构，不判文风。',
        parameters: { type: 'object', properties: { 文件: { type: 'string', description: '稿 md/txt 路径' }, dir: { type: 'string', description: '相对路径基准，默认 host.defaultDir()' } }, required: ['文件'], additionalProperties: false },
        output: { schema: { type: 'object' }, render(a, v) { return [{ type: 'text', text: JSON.stringify(v) }] } },
        async execute(args) {
          const a = args || {}
          const 给 = String(a.文件 ?? '').trim()
          if (!给) return { ok: false, error: '缺[未]：没给 文件（稿 md/txt 路径）' }
          const 文件 = path.isAbsolute(给) ? 给 : path.resolve(定目录(a), 给)
          let text
          try { text = readFileSync(文件, 'utf8') } catch (error) { return { ok: false, 文件, error: '读不了：' + 错文(error) } }
          try {
            const gm = await import(host.moduleUrl('grade.mjs'))
            const g = gm.gradeText(text, { file: path.basename(文件) })
            const 明 = Array.isArray(g.明细) ? g.明细.slice(0, 20) : []
            return { ok: true, 文件, ...g, 明细: 明, ...(Array.isArray(g.明细) && g.明细.length > 20 ? { 明细截断: true } : {}) }
          } catch (error) { return { ok: false, 文件, error: 'grade 读不了：' + 错文(error) } }
        },
      },
      {
        name: 'sf_intake_pool',
        description: '读世界目录下的 _待准入池.json（只读，不写世界）：按原数组顺序回条目，先按 含 子串过滤（对条目 JSON 文本），再取前 limit 条（默认 15）；缺文件回 ok:false 并标 缺[未]。',
        parameters: {
          type: 'object',
          properties: {
            limit: { type: 'number', description: '最多回几条，默认 15' },
            含: { type: 'string', description: '只留条目 JSON 文本含这个串的条目' },
            dir: { type: 'string', description: '世界存档目录，默认 host.defaultDir()' },
          },
          additionalProperties: false,
        },
        output: { schema: { type: 'object' }, render(a, v) { return [{ type: 'text', text: JSON.stringify(v) }] } },
        async execute(args) {
          const a = args || {}
          const dir = 定目录(a)
          if (!dir) return { ok: false, error: '没有世界目录：请给 dir' }
          const 文件 = path.join(dir, '_待准入池.json')
          let raw
          try { raw = JSON.parse(readFileSync(文件, 'utf8').replace(/^\uFEFF/, '')) } catch (error) {
            const 缺 = error && error.code === 'ENOENT' ? '缺[未]：' : '读不了或不是合法 JSON：'
            return { ok: false, dir, 文件, error: 缺 + 文件 + '（' + 错文(error) + '）' }
          }
          const arr = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.条目) ? raw.条目 : null)
          if (!arr) return { ok: false, dir, 文件, error: '待准入池 JSON 须含 条目 数组' }
          const 含 = String(a.含 ?? '').trim().toLowerCase()
          const 命中 = 含 ? arr.filter((e) => JSON.stringify(e ?? null).toLowerCase().includes(含)) : arr
          const 原限 = Number(a.limit)
          const 限 = Number.isFinite(原限) && a.limit !== null && a.limit !== undefined
          const limit = 限 ? Math.max(1, Math.min(500, Math.trunc(原限))) : 15
          const 条目 = 命中.slice(0, limit)
          return { ok: true, dir, 文件, 条数: 条目.length, 总匹配: 命中.length, 池总: arr.length, 条目 }
        },
      },
      {
        name: 'sf_intake_scan',
        description: '文矿扫描器（只读 JS 外骨骼）：读文件字节→切段→回 ≤2000 字节段索引（行段/字节段/字/标题层级/首行指纹/五词命中/分）+续跑游标。正文不进回执；用 sf 动作=read 开窗。',
        parameters: { type: 'object', properties: {
          文件: { type: 'string', description: '绝对路径或相对世界目录' },
          dir: { type: 'string', description: '世界存档目录，默认 host.defaultDir()' },
          游标: { type: 'number', description: '字节起扫位，默认0；用上次回执的 续跑游标' },
          最多段: { type: 'number', description: '最多回几段，默认12，上限60' },
          最大输出: { type: 'number', description: '回执 JSON 最大字节，默认1900，上限2000' },
          最高档: { type: 'number', description: '只留 档≤此值的段，默认4（全）；0=P0 1=P1 2=P2 3=P3 4=P4孤髓/跳过' },
        }, required: ['文件'], additionalProperties: false },
        output: { schema: { type: 'object' }, render(a, v) { return [{ type: 'text', text: JSON.stringify(v) }] } },
        async execute(args) {
          const a = args || {}
          const dir = 定目录(a)
          if (!dir) return { ok: false, error: '没有世界目录：请给 dir' }
          const 给 = String(a.文件 ?? '').trim()
          if (!给) return { ok: false, error: '缺[未]：没给 文件' }
          const 文件 = path.isAbsolute(给) ? 给 : path.resolve(dir, 给)
          let buf
          try { buf = readFileSync(文件) } catch (error) { return { ok: false, error: '读不了：' + 错文(error), 文件 } }
          const text = buf.toString('utf8').replace(/\r\n/g, '\n')
          const lines = text.split('\n')
          const 行首 = []; let pos = 0
          for (const s of lines) { 行首.push(pos); pos += Buffer.byteLength(s, 'utf8') + 1 }
          const 总字节 = buf.length
          const hasHeads = lines.some((s) => /^#{1,6}\s/.test(s))
          const raw = []; let cur = null
          const flush = () => { if (cur) { raw.push(cur); cur = null } }
          for (let i = 0; i < lines.length; i++) {
            const s = lines[i]
            if (hasHeads) {
              if (/^#{1,6}\s/.test(s)) { flush(); cur = { i0: i, i1: i } }
              else if (!cur) cur = { i0: i, i1: i }
              else cur.i1 = i
            } else {
              if (!s.trim()) { flush(); continue }
              if (!cur) cur = { i0: i, i1: i }; else cur.i1 = i
            }
          }
          flush()
          const blocks = []
          for (let k = 0; k < raw.length; k++) {
            const r = raw[k], i0 = r.i0, i1 = r.i1
            const body = lines.slice(i0, i1 + 1).join('\n').trim()
            if (!body) continue
            const b0 = 行首[i0], b1 = 行首[i1] + Buffer.byteLength(lines[i1], 'utf8')
            const first = lines[i0].trim()
            const hm = first.match(/^(#{1,6})\s/)
            const 级 = hm ? hm[1].length : 0
            const 题 = first.replace(/^#{1,6}\s+/, '').slice(0, 24)
            const cnt = (re) => (body.match(re) || []).length
            const 词 = [cnt(/^髓\s*[:：]/gm), cnt(/^(?:链|机制)\s*[:：]/gm), cnt(/^判据\s*[:：]/gm), cnt(/^钥\s*[:：]/gm), cnt(/^(?:界|边界)\s*[:：]/gm)]
            const 字 = body.length
            const 位 = 词.map((x) => x > 0 ? 1 : 0)
            const 判钥 = (位[2] || 位[3]) ? 1 : 0
            let 档 = 4
            if (字 <= 0) 档 = 4
            else if (位[0] && 位[1] && 判钥 && 位[4]) 档 = 0
            else if (位[0] && 位[1] && 判钥 && !位[4]) 档 = 1
            else if (位[0] && (位[1] || 位[2] || 位[3] || 位[4])) 档 = 2
            else if (!位[0]) 档 = 3
            blocks.push({ k: k + 1, i0: i0 + 1, i1: i1 + 1, b0, b1, 字, 级, 题, 印: createHash('sha256').update(first).digest('hex').slice(0, 10), 词: 词.join('/'), 位: 位.join(''), 档 })
          }
          const 档计 = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0 }
          for (const b of blocks) 档计[b.档] = (档计[b.档] || 0) + 1
          const start = Math.max(0, Math.min(总字节, Math.trunc(Number(a.游标) || 0)))
          const 最多 = Math.max(1, Math.min(60, Math.trunc(Number(a.最多段) || 12)))
          const 最大 = Math.max(500, Math.min(2000, Math.trunc(Number(a.最大输出) || 1900)))
          const 骨架数 = (档计[0] || 0) + (档计[1] || 0) + (档计[2] || 0)
          const out = { ok: true, 文件, 总字节, 总行: lines.length, 总块: blocks.length, 档计, 骨架数, 游标: start, 最多段: 最多, 索引: [], 提示: 骨架数 === 0 ? '档计：无五词骨架 → 扫描优先无信号；≤20KB 可直接 read 全文，再人工抽候选' : '只回索引；开窗用 sf 动作=read，起始字节=字节[0]，最大字节≤8192。' }
          const 最高档 = Number.isFinite(Number(a.最高档)) ? Math.max(0, Math.min(4, Math.trunc(Number(a.最高档)))) : 4
          const eligible = blocks.filter((x) => x.b0 >= start && x.档 <= 最高档)
          let next = start
          for (const b of eligible.slice(0, 最多)) {
            const row = { 段: b.k, 行: [b.i0, b.i1], 字节: [b.b0, b.b1], 字: b.字, 级: b.级, 题: b.题, 印: b.印, 词: b.词, 位: b.位, 档: b.档 }
            out.索引.push(row)
            if (Buffer.byteLength(JSON.stringify(out), 'utf8') > 最大) { out.索引.pop(); out.被最大输出截断 = true; break }
            next = b.i1 < lines.length ? 行首[b.i1] : 总字节
          }
          if (eligible.length === 0 && start < 总字节) next = 总字节
          out.续跑游标 = next
          out.读完 = next >= 总字节
          return out
        },
      },
  ]
  const 按名 = Object.fromEntries(工具集.map((x) => [x.name, x]))
  工具集.push({
    name: 'sf_intake_preflight',
    description: '摄取一次过预检（只读，不写世界）：一并跑 check + cover，直接回 同源已入/同源批、新/近亲/同骨/退、覆盖统计、重点裁决、新句与一句建议。细看再分别调 check/cover。',
    parameters: { type: 'object', properties: { 文件: { type: 'string' }, dir: { type: 'string' }, 含本批: { type: 'boolean', description: '复检旧批用 true；check 默认 false 排本批，cover 默认 true 含本批' }, 同骨: { type: 'number' }, 近亲: { type: 'number' }, 最多: { type: 'number' } }, required: ['文件'], additionalProperties: false },
    output: { schema: { type: 'object' }, render(a, v) { return [{ type: 'text', text: JSON.stringify(v) }] } },
    async execute(args) {
      const a = args || {}
      const c = await 按名.sf_intake_check.execute(a)
      if (!c || c.ok === false) return c || { ok: false, error: 'check 没回' }
      const 同源已入 = c.同源已入 || []
      const 同源批 = c.同源批 || []
      const st = c.统计 || {}
      if (同源已入.length) return { ok: true, 文件: c.文件, 批: c.批, 推荐: '停·同源已入', 建议: '源哈希已在准入清单，别重入；要查差额再单独看 cover', 同源已入, 同源批, 统计: st, 可投: c.可投, 裁决: c.裁决 || [], 提示: '同源已入，未跑 cover' }
      const cv = await 按名.sf_intake_cover.execute({ ...a, 含本批: a.含本批 === undefined ? true : a.含本批, 最多: a.最多 ?? 6 })
      const cs = (cv && cv.统计) || {}
      let 推荐 = '看裁决', 建议 = '看裁决'
      if (st.新 > 0 && st.同骨 > 0) { 推荐 = '混合：新可入+同骨疑似补差'; 建议 = '这批有新也有同骨：新候选可入；同骨先看 cover 新句，判是否真新再补差' }
      else if (st.新 > 0) { 推荐 = '可入'; 建议 = '有新候选：按卡走 稿→admit→place→tag/link→wire_ask→账' }
      else if (cs.新 > 0) { 推荐 = '疑似补差'; 建议 = 'cover 有新句：先读新句判语义；真新→只造四段补差并链旧 id；同义改写→skip（可加别名），不重入旧段' }
      else if (同源批.length) { 推荐 = 'skip·同源批无新'; 建议 = '源哈希在摄取账，cover 无新句；查旧批，不重做' }
      else if (st.近亲 > 0) { 推荐 = '近亲待看'; 建议 = '近亲：看 cover 新句决定补差还是不入' }
      else if (st.同骨 > 0) { 推荐 = 'skip·同骨无新'; 建议 = '同骨且 cover 无新：skip，不重入' }
      else if (st.退 > 0) { 推荐 = '退·缺项'; 建议 = '有退件：先补 髓/链/判据或钥/界 与来源行号' }
      return { ok: true, 文件: c.文件, 批: c.批, 推荐, 建议, 同源已入, 同源批, 统计: st, 可投: c.可投, 裁决: (c.裁决 || []).slice(0, 20), 覆盖: cs, 覆盖裁决: (cv && cv.裁决 || []).slice(0, 20), 新句: (cv && cv.新句 || []).slice(0, 5), 可测实体数: cv && cv.可测实体数, 未测实体数: cv && cv.未测实体数, 提示: '一次两查；要更多细节再单独调 check/cover' }
    },
  })
  return { name: 'intake', version: 1, tools: 工具集 }
}
