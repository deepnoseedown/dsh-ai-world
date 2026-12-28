// 子功能：报窗 —— 给子代理一个「有字数上限的汇报窗口」，把长汇报挡在世界里而不是聊天里
// 为什么要有（2026-12-14 用户判据）：子代理在聊天里一写就是一两千字，聊天框约束不住；
//   世界里的窗口能**在写入那一刻就拒收超长**，父级只读窗口，回执永远是短的。
// 存法：不建新实体，直接写到该工位实体上，标签 报·<秒>·<内容>（≤80 字）。同一个位最多留 5 条，老的自己掉。
//   这样它天然跟着工位走：谁在哪个位子、报过什么，都在那一个实体上，不用另找。
// 契约：写＝一句话结论（带数或址）；读＝只回最近几条；清＝删掉该工位的 报· 标签。
export const needs = ['moduleUrl', 'defaultDir', 'worldFor', 'appendReport']

const 上限 = 80
const 留条 = 5

export function createFeature(host) {
  const 世界 = async (dir) => host.worldFor(dir, { world: await import(host.moduleUrl('world.mjs')) })
  const 找工位 = (world, 名) => {
    const 要 = String(名 || '').trim()
    if (!要) return null
    for (const e of (world.list() || [])) {
      if (!e || e.removed) continue
      const id = String(e.id)
      if (id === 要) return e
      if (id === '子榜·' + 要) return e
      if (id === '子榜·工位' + 要) return e
    }
    return null
  }
  // 【2026-12-15 lead9·报窗并入交活】交活时自动写 `报·E<号>·<秒>·<结论>`，一条带齐单号/时间/结论。
  //   老的 `报·<秒>·<内容>` 仍然认（拆 会把 号 置空）。
  const 拆 = (t) => {
    const s = String(t)
    let m = /^报[·:：]\s*(E\d{6})[·:：]\s*(\d{6,})[·:：]\s*([\s\S]*)$/.exec(s)   // 新：带单号
    if (m) return { 号: m[1], 秒: Number(m[2]), 内容: String(m[3] || '') }
    m = /^报[·:：]\s*(\d{6,})?[·:：]?\s*([\s\S]*)$/.exec(s)                      // 旧：只有秒
    return { 号: '', 秒: m && m[1] ? Number(m[1]) : 0, 内容: m ? String(m[2] || '') : s }
  }
  return {
    name: 'report',
    version: 1,
    tools: [{
      // 【2026-12-16 工位7】原名 sf_window，与 index.js:8576 的同名工具撞车 ⟹ 本模块装不上
      //   （账本 wire-features.json 里 report 一条状态 error、missingKind tool_name_collision）。
      //   两份实现不是重复：index.js 那版有写入门闸与 90 字上限；本模块版多支持「报·E单号·秒·内容」。
      //   取名 sf_window_ref 让两份并存，各留各的长处，不再互相遮蔽。
      //   （工具名必须 ASCII：须知·解释器0「东风·永不删除·工具名必须ASCII」——中文会整份请求 400。）
      name: 'sf_window_ref',
      description: '子代理汇报窗口（有字数上限，写超即拒）：写＝一句话结论（≤80 字，带数或址）；读＝只回最近几条；清＝删掉该工位的 报· 标签。父级读窗，就不用读那一两千字的聊天。',
      parameters: {
        type: 'object',
        properties: {
          工位: { type: 'string', description: '往哪个位子的窗写/读（7 / 工位2 / 子榜·工位2 都认）' },
          内容: { type: 'string', description: '写：一句话结论，≤80 字，带数或址' },
          读: { type: 'boolean', description: 'true = 只读最近几条' },
          条数: { type: 'number', description: '读最近几条，默认 3，上限 10' },
          清: { type: 'boolean', description: 'true = 清掉该工位所有 报· 标签' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const dir = String(a.dir || '').trim() || host.defaultDir()
        if (!dir) return { ok: false, error: '没有世界目录' }
        const world = await 世界(dir)
        const e = 找工位(world, a['工位'])
        if (!e) return { ok: false, error: '找不到这个工位实体：' + String(a['工位'] || '') }
        const ts = (e.tags || []).map(String)
        const 报 = ts.filter((t) => /^报[·:：]/.test(t))
        if (a['清']) {
          // 2026-12-20 E902567：worldFor 是只读视图，清/写都走 index.js 给的窄写口（复用 sf_window 的 CAS 逻辑）。
          if (typeof host.appendReport === 'function') return await host.appendReport(dir, { 工位: a['工位'], 清: true })
          const r = world.update(String(e.id), { tags: ts.filter((t) => !/^报[·:：]/.test(t)) })
          return { ok: r && r.success === true, 工位: String(e.id), 清了: 报.length }
        }
        if (a['读']) {
          const n = Math.max(1, Math.min(10, Math.trunc(Number(a['条数'])) || 3))
          return { ok: true, 工位: String(e.id), 共: 报.length, 最近: 报.slice(-n).map(拆) }
        }
        const 文体 = String(a['内容'] || '').trim()
        if (!文体) return { ok: false, error: '写要带 内容' }
        const 长 = [...文体].length
        if (长 > 上限) {
          return {
            ok: false,
            error: '报窗最多 ' + 上限 + ' 字（收到 ' + 长 + ' 字）——这里只放结论，细节留在你自己的活里',
            怎么办: '改成「<做了什么> <数或址>」一句；要展开就写进文件，这里只给地址',
          }
        }
        if (typeof host.appendReport === 'function') {
          return await host.appendReport(dir, { 工位: a['工位'], 内容: 文体 })
        }
        const 保 = 报.slice(-(留条 - 1))
        const r = world.update(String(e.id), { tags: [...ts.filter((t) => !/^报[·:：]/.test(t)), ...保, '报·' + Math.floor(Date.now() / 1000) + '·' + 文体] })
        return { ok: r && r.success === true, 工位: String(e.id), 写入: 文体, 长, 窗内条数: 保.length + 1 }
      },
    }],
  }
}

export default createFeature
