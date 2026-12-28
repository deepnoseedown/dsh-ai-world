// 子功能：消融判官（sf_cogablate）—— 认知程序的「删骨试」：逐条删掉库力晶调用行，用同一组外部用例重跑，比较输出是否变。
// 为什么：主路判官（sf_zhulupan）只做静态依赖，静态依赖≠因果必要；这里做实测差分：删掉它输出变了才算它真承重，全部用例都不变=装饰候选。
// 只读：在原程序文本的内存副本上删行，用 wuRun 跑，不写盘、不改世界。局限：按物理行删；不处理一行多语句；跑挂单独记（可能下游缺值）。
import { WU_DEFAULT_ROOT } from '../wu-runtime.mjs'
export const needs = ['moduleUrl', 'defaultDir']

function loadLibNames(fs, path, root) {
  const names = new Set()
  const files = [path.join(root, '认知库sssss.wu')]
  try { for (const f of fs.readdirSync(path.join(root, '各骨细分专题力晶库'))) if (f.endsWith('.wu')) files.push(path.join(root, '各骨细分专题力晶库', f)) } catch (e) { /* 忽略 */ }
  for (const file of files) {
    let lines = []
    try { lines = fs.readFileSync(file, 'utf8').split(/\r?\n/) } catch (e) { continue }
    for (const raw of lines) {
      const line = raw.trim()
      if (!line || line.startsWith('#')) continue
      const def = /^([^\s:（(]+):\s*$/.exec(line)
      if (def) names.add(def[1])
    }
  }
  return names
}

export function createFeature(host) {
  return {
    name: 'cogablate',
    version: 1,
    tools: [{
      name: 'sf_cogablate',
      description: '消融判官（只读，不写世界/不写盘）：对认知程序里每一条库力晶调用做「删骨试」——在内存里删掉该调用行，用同一组外部 .cases 重跑 wuRun，比较输出向量；输出变=该调用承重，全部用例不变=装饰候选，跑挂单独记。补 sf_zhulupan 静态依赖之不足（静态≠因果）。',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '世界目录（progs/cases 在其下），默认工作区' },
          程序: { type: 'string', description: '程序名（不带 .wu，在世界 progs 下）' },
          用例数: { type: 'number', description: '取前 N 条外部用例，默认 3（上限 20）' },
          最多调用: { type: 'number', description: '最多消融前 N 条库力晶调用，默认 12（上限 60）' },
          库根: { type: 'string', description: '认知库根，默认 <吾语库根>/认知库' },
          root: { type: 'string', description: '吾语库根，默认优先 D:\\bianyiqi；否则插件自带 wuyu' },
        },
        required: ['程序'],
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const fs = await import('node:fs'); const path = await import('node:path')
        const dir = String(a.dir || '').trim() || host.defaultDir()
        if (!dir) return { ok: false, error: '没有世界目录（传 dir）' }
        const name = String(a['程序'] || '').replace(/\.wu$/, '').trim()
        if (!name) return { ok: false, error: '缺 程序' }
        const file = path.join(dir, 'progs', name + '.wu')
        let text = ''
        try { text = fs.readFileSync(file, 'utf8') } catch (e) { return { ok: false, error: '读不到程序：' + file } }
        if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1)
        const lines = text.split(/\r?\n/)
        const mOut = /^#\s*out\s*[:：]\s*(\d+)/mi.exec(text)
        if (!mOut) return { ok: false, 程序: name, error: '程序没有 # out:，出参个数未知——消融不猜' }
        const outN = Number(mOut[1])
        const { 读用例 } = await import(new URL('./caseload.mjs', import.meta.url).href)
        const 载 = 读用例(dir, name)
        if (!载.用例.length) return { ok: false, 程序: name, error: '没有可跑的外部/自带用例——消融不生成向量' }
        const N = Math.max(1, Math.min(20, Math.trunc(Number(a['用例数']) || 3)))
        let boundary = []
        try { const bj = JSON.parse(fs.readFileSync(path.join(dir, 'cases', '_边界反例.json'), 'utf8')); if (bj && Array.isArray(bj[name])) boundary = bj[name] } catch (e) { /* 无边界套件 */ }
        const cases = 载.用例.slice(0, N).map((c) => ({ ...c, 应得: c.应得 || null })).concat(boundary.map((arr) => ({ 入: arr, 应得: null, 边界: true })))
        const root = String(a.root || WU_DEFAULT_ROOT)
        const libRoot = String(a['库根'] || path.join(WU_DEFAULT_ROOT, '认知库'))
        const libNames = loadLibNames(fs, path, libRoot)
        // find library-call statements anywhere in a line (split by then/然后), not only line-start
        const splitStmts = (line) => line.split(/(?:\s+then(?:\s+|$)|\s*然后\s*)/).map((s) => s.trim()).filter(Boolean)
        const callIdx = []
        for (let i = 0; i < lines.length; i++) {
          const s = lines[i].trim(); if (!s || s.startsWith('#')) continue
          const sts = splitStmts(s)
          for (let k = 0; k < sts.length; k++) { const m = /^([^\s(]+)\s*\(/.exec(sts[k]); if (m && libNames.has(m[1])) callIdx.push({ i, si: k, name: m[1], st: sts[k] }) }
        }
        if (!callIdx.length) return { ok: false, 程序: name, error: '没找到库力晶调用语句（也许它只是算术外壳）' }
        const maxCalls = Math.max(1, Math.min(60, Math.trunc(Number(a['最多调用']) || 12)))
        const allCalls = callIdx.length
        const callList = callIdx.slice(0, maxCalls)
        let 插 = 0
        for (let i = 0; i < lines.length; i++) if (/^\s*import\s+/.test(lines[i])) 插 = i + 1
        if (!插) for (let i = 0; i < lines.length; i++) if (/晶:时/.test(lines[i])) { 插 = i + 1; break }
        const { wuRun } = await import(new URL('../wu-runtime.mjs', import.meta.url).href)
        const runOne = async (bodyLines, input) => {
          const sets = input.map((v, i) => 'sys:math(set, ' + i + ', ' + Number(v) + ') then')
          const src = [bodyLines.slice(0, 插).join('\n'), ...sets, ...bodyLines.slice(插)].join('\n')
          let r; try { r = await wuRun({ source: src, mode: 'only', root, save: false }) } catch (e) { r = { ok: false, error: (e && e.message) || String(e) } }
          const failed = !r || r.ok === false
          const txt = String((r && (r.out || r.stdout)) || '')
          const results = [...txt.matchAll(/\[RESULT\]\s*(-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)/g)].map((m) => Number(m[1]))
          let 实得 = []
          if (!failed) 实得 = results.length >= outN ? results.slice(-outN) : (txt.match(/-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?/g) || []).map(Number).slice(-outN)
          return { failed, 实得, 挂因: failed ? String((r && r.error) || '').slice(0, 80) : null }
        }
        const same = (x, y) => !x.failed && !y.failed && x.实得.length === y.实得.length && x.实得.every((v, k) => Math.abs(v - y.实得[k]) < 1e-6)
        const base = []
        for (const c of cases) base.push({ 入: c.入, 应得: c.应得, ...(await runOne(lines, c.入)) })
        const baseConsistent = base.every((b, k) => !cases[k].应得 || same(b, { failed: false, 实得: cases[k].应得.map(Number) }))
        const rows = []
        for (const call of callList) {
          const parts = splitStmts(lines[call.i])
          parts[call.si] = 'sys:math(set, 0, reg0)'
          const variant = lines.slice(); variant[call.i] = parts.join(' then ') + ' then'
          const variantDel = lines.slice(0, call.i).concat(lines.slice(call.i + 1))
          const results = []; const resultsDel = []
          for (let k = 0; k < cases.length; k++) {
            const r = await runOne(variant, cases[k].入)
            const changed = r.failed !== base[k].failed || (!r.failed && !base[k].failed && !same(base[k], r))
            results.push({ 入: cases[k].入, 变: changed, 基准: base[k].failed ? '跑挂' : base[k].实得, 删后: r.failed ? ('跑挂:' + r.挂因) : r.实得 })
            const d = await runOne(variantDel, cases[k].入)
            const changedDel = d.failed !== base[k].failed || (!d.failed && !base[k].failed && !same(base[k], d))
            resultsDel.push({ 入: cases[k].入, 变: changedDel })
          }
          const changedCount = results.filter((x) => x.变).length
          const delChanged = resultsDel.filter((x) => x.变).length
          const crashed = results.filter((x) => typeof x.删后 === 'string').length
          rows.push({ 行号: call.i + 1, 调用: call.name, 原文: call.st.slice(0, 60), 承重: changedCount > 0, 变例数: changedCount, 整行删变例数: delChanged, 口径一致: (changedCount > 0) === (delChanged > 0), 用例数: cases.length, 跑挂数: crashed, 样例: results.find((x) => x.变) || null })
        }
        const 承重 = rows.filter((r) => r.承重), 装饰 = rows.filter((r) => !r.承重)
        try { fs.appendFileSync(path.join(dir, '_判官账.jsonl'), JSON.stringify({ at: new Date().toISOString(), 工具: 'sf_cogablate', 程序: name, 用例数: cases.length, 边界反例数: boundary.length, 调用总数: allCalls, 已消融: callList.length, 截断: allCalls - callList.length, 承重数: 承重.length, 装饰候选数: 装饰.length, 基准一致: baseConsistent, 口径不一致数: rows.filter((r) => !r.口径一致).length }) + '\n', 'utf8') } catch (e) { /* 账失败不拦结果 */ }
        return {
          ok: true, 程序: name, 出数: outN, 用例数: cases.length, 调用总数: allCalls, 已消融: callList.length, 截断: allCalls - callList.length,
          基准: base.map((b, k) => ({ 入: b.入, 实得: b.failed ? '跑挂' : b.实得, 应得: cases[k].应得, 边界: !!cases[k].边界 })),
          基准是否一致: baseConsistent,
          调用消融: rows, 承重数: 承重.length, 装饰候选数: 装饰.length,
          边界反例数: boundary.length, 口径不一致数: rows.filter((r) => !r.口径一致).length,
          判据: '删掉该库力晶调用行后同一输入输出不同（含跑挂）= 承重；全部用例输出不变 = 装饰候选（或该调用对这批输入无影响，需换反例）',
          口径: '语句级替换空操作(sys:math(set,0,reg0))，同时对每条调用做整行删对账(整行删变例数/口径一致)；并自动并入 cases/_边界反例.json 里本程序的边界输入；save:false 不写壳网/医案；取前 ' + cases.length + ' 条用例(含边界 ' + boundary.length + ')、最多 ' + callList.length + '/' + allCalls + ' 条调用；不建模别名/覆盖，跑挂也算结果变；每次调用追加一行到 _判官账.jsonl',
        }
      },
    }],
  }
}
