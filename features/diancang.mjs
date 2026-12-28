// 世界内套娃插件 · 典藏（2026-12-21）
// 管：文档树 / 体系地图 / 保真校验 / 编修候选 / 入库入口。
// 读走只读世界视图；写只走插件底窄口 host.docImport（world.mjs / blob 读写仍属插件底地基）。
export const needs = ['moduleUrl', 'defaultDir', 'worldFor', 'docImport']

export function createFeature(host) {
  const fsMod = async () => await import('node:fs')
  const pathMod = async () => await import('node:path')
  const cryptoMod = async () => await import('node:crypto')
  const readWorld = async (dir) => {
    const mods = { world: await import(host.moduleUrl('world.mjs')) }
    return host.worldFor(dir, mods)
  }
  const dirOf = (a) => String((a && a.dir) || '').trim() || host.defaultDir()
  const tagOf = (e, pre) => (e.tags || []).map(String).find((t) => t.startsWith(pre))
  const docRoots = (all) => all.filter((e) => (e.tags || []).map(String).includes('文档根'))
  const sysRoots = (all) => all.filter((e) => (e.tags || []).map(String).includes('体系根'))
  const blobDir = async () => {
    const { join } = await pathMod()
    return join(import.meta.dirname, '..', 'wire', 'worlds', '_blobs')
  }
  const childrenOf = (w, id, kind) => {
    const e = w.get(String(id))
    return e ? (e.links || []).filter((l) => String(l.kind) === kind).map((l) => String(l.to ?? l[0])) : []
  }

  return {
    name: 'diancang',
    version: 1,
    tools: [
      {
        name: 'sf_diancang_map',
        description: '典藏·体系地图（只读）：列体系根 → 各卷文档根（节数），以及未归属任何体系根的文档根。回答“这个世界有哪些体系、每体系有哪几卷”。',
        parameters: { type: 'object', properties: { dir: { type: 'string' } }, additionalProperties: false },
        output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
        async execute(args) {
          const dir = dirOf(args)
          const w = await readWorld(dir)
          const all = (w.list() || []).filter((e) => e && !e.removed)
          const docs = docRoots(all)
          const docIds = new Set(docs.map((e) => String(e.id)))
          const systems = sysRoots(all).map((s) => {
            const kids = childrenOf(w, s.id, 'contains')
            const vols = kids.filter((k) => docIds.has(k)).map((id) => {
              const d = w.get(id)
              return { id, 标题: id, 节数: tagOf(d, '节数:') || null }
            })
            return { id: String(s.id), 标签: (s.tags || []).slice(0, 4), 卷数: vols.length, 卷: vols }
          })
          // 【2026-12-21 外城区】待处理知识的中转区：不是体系根；挂在它下面的文档根算“外城区”，不算裸奔的未归属
          const 外城 = all.find((e) => (e.tags || []).map(String).includes('外城区')) || null
          const 外城子 = 外城 ? childrenOf(w, 外城.id, 'contains').filter((k) => docIds.has(k)) : []
          const inSys = new Set()
          for (const s of sysRoots(all)) for (const k of childrenOf(w, s.id, 'contains')) inSys.add(k)
          for (const k of 外城子) inSys.add(k)
          const unassigned = docs.filter((d) => !inSys.has(String(d.id))).map((d) => ({ id: String(d.id), 节数: tagOf(d, '节数:') || null }))
          return {
            ok: true, dir, 体系根数: systems.length, 文档根数: docs.length, 体系: systems,
            外城区: 外城 ? { id: String(外城.id), 卷数: 外城子.length, 说明: '待处理知识中转区（不是体系根）；编修岗归位后移出' } : null,
            未归属体系: unassigned,
          }
        },
      },
      {
        name: 'sf_diancang_tree',
        description: '典藏·看文档树（只读）：给文档根 id（或标题片段）看它的 contains 子树；不给则列全部文档根。',
        parameters: { type: 'object', properties: { dir: { type: 'string' }, 根: { type: 'string' }, 深度: { type: 'number' } }, additionalProperties: false },
        output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
        async execute(args) {
          const a = args || {}
          const dir = dirOf(a)
          const w = await readWorld(dir)
          const all = (w.list() || []).filter((e) => e && !e.removed)
          const docs = docRoots(all)
          if (!a['根']) return { ok: true, dir, 文档根: docs.map((d) => ({ id: String(d.id), 节数: tagOf(d, '节数:') || null, 标题: String(d.id) })) }
          const want = String(a['根'])
          const root = w.get(want) || docs.find((d) => String(d.id).includes(want) || (d.tags || []).map(String).some((t) => t.includes(want)))
          if (!root) return { ok: false, error: '找不到文档根：' + want }
          const maxD = Math.max(1, Math.min(8, Math.trunc(Number(a['深度']) || 2)))
          const lines = []
          const walk = (id, depth) => {
            const e = w.get(String(id))
            if (!e) return
            const ts = (e.tags || []).map(String)
            const title = tagOf(e, '标题:') || ts.find((t) => !/^(文档树节点|文档根|文档树|来源[:：]|源文件[:：]|建·|链·|验|节数[:：]|行数[:：]|原文哈希[:：])/.test(t) && !/[：:]/.test(t)) || e.id
            lines.push({ 深: depth, id: String(e.id), 标题: String(title).slice(0, 50), 正文: e.body_hash ? 'blob' : '-' })
            if (depth >= maxD) return
            for (const k of childrenOf(w, id, 'contains')) walk(k, depth + 1)
          }
          walk(root.id, 0)
          return { ok: true, dir, 根: String(root.id), 深度上限: maxD, 节点: lines.length, 行: lines.slice(0, 120) }
        },
      },
      {
        name: 'sf_diancang_verify',
        description: '典藏·保真校验（只读）：逐实体重算 blob sha256、查缺/不符、孤儿 blob、每文档根 contains 子树节数对账、旧验未绑数。',
        parameters: { type: 'object', properties: { dir: { type: 'string' } }, additionalProperties: false },
        output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
        async execute(args) {
          const dir = dirOf(args)
          const w = await readWorld(dir)
          const { existsSync, readFileSync, readdirSync } = await fsMod()
          const { join } = await pathMod()
          const { createHash } = await cryptoMod()
          const bdir = await blobDir()
          const all = (w.list() || []).filter((e) => e && !e.removed)
          const body = all.filter((e) => e.body_hash)
          let 缺 = 0, 不符 = 0, 旧验未绑 = 0
          const 参考 = new Set()
          const 坏样 = []
          for (const e of body) {
            const h = String(e.body_hash); 参考.add(h)
            const ts = (e.tags || []).map(String)
            if (ts.some((t) => /^验:\d+\/\d+\/\d+\/\d+$/.test(t)) && !ts.some((t) => t === '验绑：' + h)) 旧验未绑++
            const p = join(bdir, h + '.txt')
            if (!existsSync(p)) { 缺++; if (坏样.length < 5) 坏样.push('缺:' + e.id); continue }
            try { const got = createHash('sha256').update(readFileSync(p)).digest('hex'); if (got !== h) { 不符++; if (坏样.length < 5) 坏样.push('不符:' + e.id) } }
            catch (error) { 不符++; if (坏样.length < 5) 坏样.push('读不出:' + e.id) }
          }
          let 孤儿 = 0
          try { if (existsSync(bdir)) for (const f of readdirSync(bdir)) if (f.endsWith('.txt') && !参考.has(f.slice(0, -4))) 孤儿++ } catch (error) { /* ignore */ }
          const docs = docRoots(all)
          const byId = new Map(all.map((e) => [String(e.id), e]))
          const 节数不符 = []
          for (const r of docs) {
            const t = tagOf(r, '节数:'); if (!t) continue
            const n = Number(t.slice(3))
            let cnt = 0; const seen = new Set(); const st = [String(r.id)]
            while (st.length) {
              const id = st.pop(); if (seen.has(id)) continue; seen.add(id)
              const e = byId.get(id); if (!e) continue
              if (e.body_hash) cnt++
              for (const l of (e.links || [])) if (String(l.kind) === 'contains') st.push(String(l.to ?? l[0]))
            }
            if (cnt !== n) 节数不符.push(String(r.id) + ':' + n + '≠' + cnt)
          }
          const ok = 缺 === 0 && 不符 === 0 && 节数不符.length === 0
          return { ok, dir, 带正文: body.length, blob缺: 缺, blob不符: 不符, 孤儿blob: 孤儿, 文档根: docs.length, 节数不符, 旧验未绑, ...(坏样.length ? { 坏样 } : {}) }
        },
      },
      {
        name: 'sf_diancang_curate',
        description: '典藏·编修候选（只读）：列同正文重复组（同 body_hash 多实体）、未挂体系根的文档根、孤儿 blob。只出候选，不自动合并。',
        parameters: { type: 'object', properties: { dir: { type: 'string' } }, additionalProperties: false },
        output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
        async execute(args) {
          const dir = dirOf(args)
          const w = await readWorld(dir)
          const { existsSync, readdirSync } = await fsMod()
          const { join } = await pathMod()
          const bdir = await blobDir()
          const all = (w.list() || []).filter((e) => e && !e.removed)
          const byHash = new Map()
          for (const e of all) if (e.body_hash) { if (!byHash.has(e.body_hash)) byHash.set(e.body_hash, []); byHash.get(e.body_hash).push(String(e.id)) }
          const 重复组 = [...byHash].filter(([, ids]) => ids.length > 1).map(([h, ids]) => ({ body_hash: h, 数: ids.length, 样例: ids.slice(0, 5) }))
          const docs = docRoots(all)
          const inSys = new Set()
          for (const s of sysRoots(all)) for (const k of childrenOf(w, s.id, 'contains')) inSys.add(k)
          const 未挂体系 = docs.filter((d) => !inSys.has(String(d.id))).map((d) => String(d.id))
          const ref = new Set(all.filter((e) => e.body_hash).map((e) => String(e.body_hash)))
          let 孤儿 = 0
          try { if (existsSync(bdir)) for (const f of readdirSync(bdir)) if (f.endsWith('.txt') && !ref.has(f.slice(0, -4))) 孤儿++ } catch (error) { /* ignore */ }
          return { ok: true, dir, 重复组数: 重复组.length, 重复组: 重复组.slice(0, 10), 未挂体系的文档根数: 未挂体系.length, 未挂体系的文档根: 未挂体系.slice(0, 20), 孤儿blob: 孤儿, 说明: '只出候选；合并/退役需编修审，不自动改世界' }
        },
      },
      {
        name: 'sf_diancang_import',
        description: '典藏·入库（写）：把世界目录下的一篇 md 入库成 文档根→节点树（contains/succeeds）+ 正文 blob；写走插件底窄口 docImport。入库后源 md 是否删由调用方决定（先断源验证）。',
        parameters: { type: 'object', properties: { dir: { type: 'string' }, 文件: { type: 'string', description: '世界目录下的 md 文件名' } }, required: ['文件'], additionalProperties: false },
        output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
        async execute(args) {
          const a = args || {}
          const dir = dirOf(a)
          const file = String(a['文件'] || '').trim()
          if (!file) return { ok: false, error: '要给 文件（世界目录下的 md 文件名）' }
          const r = await host.docImport(dir, { file })
          return { ...r, dir }
        },
      },
      {
        name: 'sf_diancang_gc',
        description: '典藏·孤儿 blob 清理（写）：只清 _blobs 里没有被任何活实体 body_hash 引用的 .txt；默认只预览，确认:true 才删。备份快照在 _blobs_backup，删错可从那里找回。',
        parameters: { type: 'object', properties: { dir: { type: 'string' }, 确认: { type: 'boolean', description: 'true 才真删；不给只列出候选' } }, additionalProperties: false },
        output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
        async execute(args) {
          const a = args || {}
          const dir = dirOf(a)
          const w = await readWorld(dir)
          const { existsSync, readdirSync, unlinkSync, statSync } = await fsMod()
          const { join } = await pathMod()
          const bdir = await blobDir()
          const all = (w.list() || []).filter((e) => e && !e.removed)
          const ref = new Set(all.filter((e) => e.body_hash).map((e) => String(e.body_hash)))
          if (!existsSync(bdir)) return { ok: true, dir, 候选: 0, 说明: 'blob 目录不存在' }
          const orph = readdirSync(bdir).filter((f) => f.endsWith('.txt') && !ref.has(f.slice(0, -4)))
          if (a['确认'] !== true) return { ok: true, dir, 预览: true, 候选: orph.length, 样例: orph.slice(0, 10), 说明: '未删；要删传 确认:true' }
          let 删 = 0
          const 失败 = []
          for (const f of orph) {
            try { unlinkSync(join(bdir, f)); 删++ } catch (error) { 失败.push(f) }
          }
          const 剩 = readdirSync(bdir).filter((f) => f.endsWith('.txt') && !ref.has(f.slice(0, -4))).length
          return { ok: 失败.length === 0, dir, 已删: 删, 失败: 失败.slice(0, 5), 剩余候选: 剩 }
        },
      },
      {
        name: 'sf_diancang_views',
        description: '典藏·多视角总入口（只读）：按《编修本典·万镜归宗》视角表，一次给出 13 副眼镜各回答什么、产物是什么、一键入口用哪个工具、当前可算读数；同一本体多副眼镜，不冒充唯一分类。',
        parameters: { type: 'object', properties: { dir: { type: 'string' } }, additionalProperties: false },
        output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
        async execute(args) {
          const dir = dirOf(args)
          const w = await readWorld(dir)
          const all = (w.list() || []).filter((e) => e && !e.removed)
          const T = (e) => (e.tags || []).map(String)
          const docs = docRoots(all)
          const systems = sysRoots(all)
          const outer = all.find((e) => T(e).includes('外城区'))
          const outerKids = outer ? childrenOf(w, outer.id, 'contains').length : 0
          const bodyN = all.filter((e) => e.body_hash).length
          const links = all.reduce((s, e) => s + (e.links || []).length, 0)
          const linkKind = new Map()
          for (const e of all) for (const l of (e.links || [])) { const k = String(l.kind ?? ''); linkKind.set(k, (linkKind.get(k) || 0) + 1) }
          const 验N = all.filter((e) => T(e).some((t) => /^验[:：]|^验\(旧\)/.test(t))).length
          const 纪N = all.filter((e) => T(e).some((t) => t.startsWith('纪·'))).length
          const views = [
            { 视角: '70格（断×界）', 问题: '痛在哪、矿脉在哪', 产物: '坐标、空格、盲区（派生，不手摆）', 入口: 'wire_query / sf_world_check / sf_blindspot / wire_lens' },
            { 视角: '23骨', 问题: '这是什么认知动作', 产物: '骨序列、缺骨、同构', 入口: '认知库 / 程序区·入口 / sf_map(程序:true) / sf_prove' },
            { 视角: '连线（typed links）', 问题: '谁和谁是什么关系', 产物: 'derives/ref/constrains/supports/overturn/contains/succeeds', 入口: 'sf_links / wire_topology / wire_degree', 现读: { 链总数: links, 种类数: linkKind.size } },
            { 视角: '体系根·卷（编修）', 问题: '从哪来、归哪条脉、按什么顺序读', 产物: '书架、谱系、卷', 入口: 'sf_diancang_map / sf_diancang_tree', 现读: { 体系根: systems.length, 文档根: docs.length, 外城区卷: outerKids } },
            { 视角: '文档树', 问题: '一篇原文的行序骨架', 产物: 'contains/succeeds，回拼==原文', 入口: 'sf_diancang_tree / sf_diancang_verify / wire_source', 现读: { 带正文节点: bodyN } },
            { 视角: '世界内编程（槽/程序）', 问题: '它能做什么、能不能跑', 产物: '程序、判据、可执行', 入口: 'sf_map / sf_inventory / sf_prove / wu_world' },
            { 视角: '方格实体', 问题: '它在哪、占多大、看得见吗', 产物: 'bbox、material、实体', 入口: 'wire_query / wire_topology / wire_compute / sf_world_check' },
            { 视角: '标签', 问题: '它是什么词', 产物: 'tags', 入口: 'wire_find / wire_ask' },
            { 视角: '验级/证据', 问题: '凭什么算对', 产物: '验:n/mask、依据、反例', 入口: 'sf_verdict / sf_yanzhang / wire_attest / sf_attest_audit', 现读: { 带验标签实体: 验N } },
            { 视角: '编年史/工作史', 问题: '何时、谁做的', 产物: '纪·、工作史', 入口: 'sf_chronicle / sf_progress / sf_inbox', 现读: { 纪标签实体: 纪N } },
            { 视角: '壳网/记忆', 问题: '能想起什么', 产物: '记忆节点、召回', 入口: 'sf_shellnet_check / wu_world' },
            { 视角: '外城区', 问题: '哪些还没归属、待审', 产物: '待审队列（不是体系根）', 入口: 'sf_diancang_map（看 外城区 栏）/ sf_diancang_curate', 现读: outer ? { 卷数: outerKids } : null },
            { 视角: '140种子', 问题: '哪些是不可动的锚', 产物: '隔离锚（70格×2，不可动）', 入口: '缺[未]：尚无独立“种子名单”只读入口（待补；整理/编修时不得碰）' },
          ]
          return {
            ok: true, dir, 总纲: '卷·编修本典·万镜归宗', 原则: '同一本体，多副眼镜可切换；每副只回答自己的问题，不冒充唯一分类', 视角数: views.length, 视角: views,
          }
        },
      },
      {
        name: 'sf_diancang_work',
        description: '典藏·工作卡（只读）：给一个问题/任务，一张卡返回①该戴哪副眼镜 ②世界候选（id/是否带正文/节数）③下一步怎么读、怎么验、怎么交。统一工作入口，新助手照一张卡走完“找→读→验→交”。',
        parameters: { type: 'object', properties: { 问: { type: 'string', description: '问题或任务一句话' }, dir: { type: 'string' }, 上限: { type: 'number' } }, required: ['问'], additionalProperties: false },
        output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
        async execute(args) {
          const a = args || {}
          const dir = dirOf(a)
          const q = String(a['问'] || '').trim()
          if (!q) return { ok: false, error: '要给 问（问题或任务一句话）' }
          const w = await readWorld(dir)
          const all = (w.list() || []).filter((e) => e && !e.removed)
          const T = (e) => (e.tags || []).map(String)
          const baseToks = q.split(/[\s,，。；;、\/|？?！!：:（）()]+/).map((s) => s.trim()).filter((s) => s.length >= 2)
          const tokSet = new Set(baseToks)
          for (const t of baseToks) {
            const cleaned = t.replace(/(是什么|有哪些|怎么用|怎么样|怎么|如何|为什么|哪一个|哪一卷|吗|呢|的)$/, '').trim()
            if (cleaned.length >= 2) tokSet.add(cleaned)
            if (/^[\u4e00-\u9fff]+$/.test(t) && t.length > 4) {
              for (let n = 2; n <= Math.min(4, t.length); n++) for (let i = 0; i + n <= t.length; i++) tokSet.add(t.slice(i, i + n))
            }
          }
          const toks = [...tokSet].slice(0, 60)
          if (!toks.length) toks.push(q)
          const route = []
          const addRoute = (kw, name) => { if (kw.some((k) => q.includes(k))) route.push(name) }
          addRoute(['体系', '归属', '卷', '地图', '哪一卷', '体系根'], '体系根·卷（编修）')
          addRoute(['原文', '文档', '章节', '内容', '哪篇', '读'], '文档树')
          addRoute(['判据', '验', '可信', '证据', '凭什么', '反例'], '验级/证据')
          addRoute(['关系', '连', '推出', '引用', '冲突'], '连线（typed links）')
          addRoute(['骨', '动作', '认知动作'], '23骨')
          addRoute(['程序', '可执行', '跑', '吾语'], '世界内编程（槽/程序）')
          addRoute(['十二象', '语义', '坐标', '70格', '盲区'], '70格（断×界）')
          addRoute(['谁做', '何时', '历史', '编年', '工作史'], '编年史/工作史')
          addRoute(['待审', '未归属', '外城'], '外城区')
          const 建议视角 = [...new Set(route.length ? route : ['体系根·卷（编修）', '文档树', '验级/证据'])]
          const scored = []
          for (const e of all) {
            const id = String(e.id); const ts = T(e)
            let sc = 0
            for (const tk of toks) {
              if (id.includes(tk)) sc += 3
              if (ts.some((t) => t.includes(tk))) sc += 1
            }
            if (!sc) continue
            if (e.body_hash) sc += 1
            if (ts.includes('文档根') || ts.includes('体系根')) sc += 2
            scored.push({ e, sc })
          }
          scored.sort((x, y) => y.sc - x.sc)
          const limit = Math.max(1, Math.min(12, Math.trunc(Number(a['上限']) || 6)))
          const 候选 = scored.slice(0, limit).map(({ e, sc }) => {
            const ts = T(e)
            const jie = ts.find((t) => /^节数[:：]/.test(t)) || null
            const 类型 = ts.includes('体系根') ? '体系根' : ts.includes('文档根') ? '文档根' : e.body_hash ? '正文节点/条目' : '标签实体'
            return {
              id: String(e.id), 匹配分: sc, 带正文: !!e.body_hash, 节数: jie,
              类型,
              读法: 类型 === '文档根' ? `先 sf_diancang_tree {根:"${e.id}", 深度:2} 看目录，再逐节 wire_source {实体:"节id", 行数:40}` : (e.body_hash ? `wire_source {实体:"${e.id}", 行数:40}` : `wire_source {实体:"${e.id}", 全标签:true}`),
            }
          })
          const first = 候选[0]
          return {
            ok: true, dir, 问: q, 建议视角,
            候选: 候选.length ? 候选 : '无命中：先 sf_diancang_views / sf_diancang_map 看全貌，或 wire_find {含:"关键词"}',
            下一步: first ? [
              `① 读：${first.读法}（分页；全段:true 才整段）`,
              `② 验：sf_verdict {实体:"${first.id}"}（或看 wire_source 回执的 验: 标签）`,
              '③ 做：若改正文用 wire_update 带 expected_hash + 正文；改后 sf_diancang_verify',
              '④ 交：wire_complain 完-E… / 在工作史或编年史留一条（带 id 与依据）',
            ] : ['① 先看全貌：sf_diancang_views 或 sf_diancang_map', '② 再缩小：wire_find {含:"关键词"} 或 wire_ask {问:"…"}', '③ 读/验/交同左'],
            验收: { 存储: 'sf_diancang_verify 缺/不符/孤儿=0；sf_health 八环全绿', 内容: '带依据+反例；不知道写 缺[未]，不编', 边界: '140 颗种子不碰；不手摆坐标；不复制正文' },
          }
        },
      },
    ],
  }
}

export default createFeature
