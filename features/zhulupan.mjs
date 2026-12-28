// 子功能：主路判官（sf_zhulupan）—— 认知程序的主路径判据机检（只读，不写世界、不跑 qiyuan）
// 来源：2026-12-20 工位7_lead 把外部原型 认知库/主路判官.mjs 收进世界内套娃插件，方便后续助手迭代。
// 判据：核心输出 reg8..8+out-1 是否在数据流上依赖“骨下力晶调用”写出的寄存器；依赖比例 <50% 或 0 判疑似装饰/外壳（启发式首筛，需人工复核）。
// 局限（缺[未]）：库体寄存器占用为静态近似、不建模控制流/别名；认知链卡四栏、cases 来源只是体检项；不替代 sf_prove 与独立复核。
import { WU_DEFAULT_ROOT } from '../wu-runtime.mjs'
export const needs = ['defaultDir']

export function createFeature(host) {
  const regNo = (s) => {
    s = String(s || '').trim()
    let m = /^reg(\d+)$/i.exec(s); if (m) return Number(m[1])
    m = /^(\d+)$/.exec(s); if (m) return Number(m[1])
    return null
  }
  const splitStmts = (line) => line.split(/(?:\s+then(?:\s+|$)|\s*然后\s*)/).map((s) => s.trim()).filter(Boolean)
  const addWrite = (writes, tok) => { const n = regNo(tok); if (n !== null) writes.add(n) }
  const collectWrites = (line, writes) => {
    for (const st of splitStmts(line)) {
      let m
      if ((m = /^sys:math\((.+)\)\s*$/.exec(st))) {
        const a = m[1].split(',').map((s) => s.trim()); const op = a[0]
        if (['set', 'addto', 'subto', 'multo', 'divto', 'abs', 'floorto', 'ceilito', 'floor'].includes(op)) addWrite(writes, a[1])
        else if (op === 'vget') addWrite(writes, a[3])
      } else if (/^sys:result\(/.test(st)) { writes.results = (writes.results || 0) + 1
      } else if ((m = /^sys:clampreg\((.+)\)\s*$/.exec(st))) {
        addWrite(writes, m[1].split(',').map((s) => s.trim())[3])
      } else if ((m = /^sys:cmp\((.+)\)\s*$/.exec(st))) {
        addWrite(writes, m[1].split(',').map((s) => s.trim())[0])
      } else if ((m = /^sys:into\((.+)\)\s*$/.exec(st))) {
        addWrite(writes, m[1])
      }
    }
  }
  function loadLibs(fs, path, root) {
    const files = [path.join(root, '认知库sssss.wu')]
    try { for (const f of fs.readdirSync(path.join(root, '各骨细分专题力晶库'))) if (f.endsWith('.wu')) files.push(path.join(root, '各骨细分专题力晶库', f)) } catch (e) { /* 忽略 */ }
    const libs = new Map()
    for (const file of files) {
      let lines = []
      try { lines = fs.readFileSync(file, 'utf8').split(/\r?\n/) } catch (e) { continue }
      let cur = null
      for (const raw of lines) {
        const line = raw.trim()
        if (!line || line.startsWith('#')) continue
        const def = /^([^\s:（(]+):\s*$/.exec(line)
        if (def) { cur = { name: def[1], writes: new Set() }; libs.set(cur.name, cur); continue }
        if (cur) collectWrites(line, cur.writes)
      }
    }
    return libs
  }
  function analyze(fs, path, file, libs) {
    const text = fs.readFileSync(file, 'utf8')
    const lines = text.split(/\r?\n/)
    const header = lines.filter((l) => /^#/.test(l))
    const outM = header.join('\n').match(/^#\s*out:\s*(\d+)/m)
    const outN = outM ? Number(outM[1]) : 0
    const allHeader = header.join('\n')
    const chainLines = header.filter((l) => /^#\s*认知链卡/.test(l)).join('\n') || allHeader
    const chain = { has: /认知链卡/.test(allHeader) || (/认知动作/.test(allHeader) && /成立条件/.test(allHeader)), act: /认知动作|①/.test(chainLines), cond: /②|成立条件/.test(chainLines), boundary: /③|失效边界|失效/.test(chainLines), transfer: /④|可迁移/.test(chainLines), examples: /⑤|手推用例|反例|用例/.test(chainLines) }
    let casesPath = file.replace(/\.wu$/i, '.cases')
    const siblingCases = path.join(path.dirname(file), '..', 'cases', path.basename(file).replace(/\.wu$/i, '.cases'))
    if (!fs.existsSync(casesPath) && fs.existsSync(siblingCases)) casesPath = siblingCases
    let cases = { exists: false }
    try {
      const ct = fs.readFileSync(casesPath, 'utf8')
      const src = (ct.match(/^#\s*来源[:：](.+)$/m) || [])[1] || ''
      cases = { exists: true, source: src.trim(), external: /人工算|另一实现/.test(src), lines: ct.split(/\r?\n/).filter((l) => /^\s*-?\d/.test(l) && /=>/.test(l)).length }
    } catch (e) { /* 缺 cases */ }
    const taint = Array.from({ length: 16 }, () => new Set())
    const stream = []
    const calls = []; const unknown = new Set(); let execLines = 0
    for (let li = 0; li < lines.length; li++) {
      const raw = lines[li].trim()
      if (!raw || raw.startsWith('#')) continue
      execLines++
      for (const st of splitStmts(raw)) {
        let m
        if ((m = /^sys:math\((.+)\)\s*$/.exec(st))) {
          const a = m[1].split(',').map((s) => s.trim()); const op = a[0]
          if (op === 'set') { const d = regNo(a[1]); if (d !== null && d < 16) taint[d] = new Set(taint[regNo(a[2])] || []) }
          else if (op === 'vset') { /* memory */ }
          else if (op === 'vget') { const d = regNo(a[3]); if (d !== null && d < 16) taint[d] = new Set(taint[regNo(a[1])] || []) }
          else if (['addto', 'subto', 'multo', 'divto'].includes(op)) { const d = regNo(a[1]); const s = regNo(a[2]); if (d !== null && s !== null && d < 16) for (const x of (taint[s] || [])) taint[d].add(x) }
          continue
        }
        if ((m = /^sys:clampreg\((.+)\)\s*$/.exec(st))) { const a = m[1].split(',').map((s) => s.trim()); const s = regNo(a[0]); const d = regNo(a[3]); if (s !== null && d !== null && d < 16) taint[d] = new Set(taint[s] || []); continue }
        if ((m = /^sys:cmp\((.+)\)\s*$/.exec(st))) { const a = m[1].split(',').map((s) => s.trim()); const d = regNo(a[0]); const s1 = regNo(a[1]); const s2 = regNo(a[2]); if (d !== null && d < 16) { taint[d] = new Set(); for (const s of [s1, s2]) if (s !== null) for (const x of (taint[s] || [])) taint[d].add(x) } continue }
        if ((m = /^sys:into\((.+)\)\s*$/.exec(st))) { const d = regNo(m[1]); if (d !== null && d < 16) taint[d] = new Set(); continue }
        if ((m = /^sys:result\((.+)\)\s*$/.exec(st))) { const r = regNo(m[1]); stream.push({ tainted: r !== null && taint[r] ? taint[r].size > 0 : false, sources: r !== null && taint[r] ? [...taint[r]] : [] }); continue }
        if (/^sys:/.test(st) || /^晶:/.test(st) || /^系统:/.test(st)) continue
        const cm = /^([^\s(]+)\s*\(/.exec(st)
        if (cm) {
          const name = cm[1]; const lib = libs.get(name)
          if (lib) {
            calls.push({ line: li + 1, name, writes: [...lib.writes].sort((a, b) => a - b) })
            for (const r of lib.writes) if (r >= 0 && r < 16) taint[r] = new Set([name])
            for (let k = 0; k < (lib.writes.results || 0); k++) stream.push({ tainted: true, sources: [name] })
          } else if (!/^[A-Za-z_]+$/.test(name)) unknown.add(name)
        }
      }
    }
    let core = []
    for (let i = 0; i < outN; i++) { const r = 8 + i; core.push({ reg: r, tainted: taint[r].size > 0, sources: [...taint[r]] }) }
    if (outN > 0 && stream.length >= outN) core = stream.slice(-outN).map((x, i) => ({ reg: 8 + i, tainted: x.tainted, sources: x.sources }))
    const dep = core.filter((x) => x.tainted).length
    const ratio = outN ? dep / outN : 0
    let verdict = '未知（无 # out）'
    if (outN) {
      if (dep === 0) verdict = '未见力晶进入核心输出（疑似算术外壳）'
      else if (ratio < 0.5) verdict = '部分依赖·疑似装饰（仅 ' + dep + '/' + outN + ' 个核心输出依赖力晶：' + core.filter((x) => x.tainted).map((x) => 'reg' + x.reg).join(',') + '）'
      else verdict = '主路候选（' + dep + '/' + outN + ' 个核心输出依赖力晶）'
    }
    return { file: path.basename(file), outN, execLines, calls, unknown: [...unknown], chain, cases, core, dep, ratio, verdict }
  }

  return {
    name: 'zhulupan',
    version: 1,
    tools: [{
      name: 'sf_zhulupan',
      description: '主路判官（只读，不写世界/不跑 qiyuan）：对一支或全部认知程序做静态主路径体检——看 认知链卡四栏、cases 来源、力晶调用清单、核心输出 reg8.. 有几个依赖骨下力晶；判 主路候选 / 部分依赖疑似装饰 / 未见力晶。启发式首筛（库体寄存器占用静态近似）。',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '世界目录（progs/cases 在其下），默认工作区' },
          程序: { type: 'string', description: '程序名（不带 .wu，在世界 progs 下）' },
          全量: { type: 'boolean', description: 'true = 扫 progs 下全部 .wu，只回统计+可疑名单' },
          文件: { type: 'string', description: '可选：绝对路径 .wu（如标定备份）' },
          库根: { type: 'string', description: '认知库根，默认 <吾语库根>/认知库' },
          样例: { type: 'number', description: '全量时可疑名单条数上限，默认 30' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const fs = await import('node:fs'); const path = await import('node:path')
        const dir = String(a.dir || '').trim() || host.defaultDir()
        const root = String(a['库根'] || '').trim() || path.join(WU_DEFAULT_ROOT, '认知库')
        const libs = loadLibs(fs, path, root)
        const one = (file) => { try { return analyze(fs, path, file, libs) } catch (e) { return { file: path.basename(file), error: String((e && e.message) || e) } } }
        if (a['文件']) { const r = one(String(a['文件'])); return { ok: true, 结果: [r], 口径: '文件直检（只读）' } }
        if (a['全量']) {
          let files = []
          try { files = fs.readdirSync(path.join(dir, 'progs')).filter((f) => f.endsWith('.wu')).map((f) => path.join(dir, 'progs', f)) } catch (e) { return { ok: false, error: '读不到 progs：' + ((e && e.message) || String(e)) } }
          const results = files.map(one)
          const cats = {}; const suspect = []
          for (const r of results) { if (r.error) { cats.ERROR = (cats.ERROR || 0) + 1; continue } const k = r.verdict.split('（')[0]; cats[k] = (cats[k] || 0) + 1; if (/疑似|未见|未知/.test(r.verdict)) suspect.push({ 文件: r.file, 判定: r.verdict }) }
          const n = Math.max(1, Math.min(200, Math.trunc(Number(a['样例']) || 30)))
          return { ok: true, 扫描: results.length, 统计: cats, 可疑数: suspect.length, 可疑样例: suspect.slice(0, n), 口径: '启发式首筛：主路候选/疑似装饰需人工复核；不替代 sf_prove 与独立复核' }
        }
        if (a['程序']) {
          const name = String(a['程序']).replace(/\.wu$/i, '')
          const file = path.join(dir, 'progs', name + '.wu')
          if (!fs.existsSync(file)) return { ok: false, error: '找不到世界 progs 里的程序：' + file }
          const rr = one(file)
          try { fs.appendFileSync(path.join(dir, '_判官账.jsonl'), JSON.stringify({ at: new Date().toISOString(), 工具: 'sf_zhulupan', 程序: name, 判定: rr.verdict, 依赖: rr.dep, 出数: rr.outN }) + '\n', 'utf8') } catch (e) { /* 账失败不拦结果 */ }
          return { ok: true, 结果: [rr], 口径: '静态主路体检（只读 progs/cases；单查追加一行 _判官账.jsonl）' }
        }
        return { ok: false, error: '给 程序 / 全量:true / 文件 之一' }
      },
    }],
  }
}
