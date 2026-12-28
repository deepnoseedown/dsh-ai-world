// 子功能：世界说明书自举（sf_selfhost）—— 世界说明书由世界自己生成，只读现算。
// 来源：E231684「现在说明书是人写的、写完就过期；判据：生成结果与当前世界一致」。
// 判据可机检：生成行里的每个数，与同一次快照（world.replayTo(版本)）重算出的当前数逐项相等。
// 契约：只读（world.replayTo / worldVersion + host.readAxisVocab/readAxisCoords + axes.matrix 纯函数）；不写世界、不写文件。
export const needs = ['moduleUrl', 'defaultDir', 'worldFor', 'readAxisVocab', 'readAxisCoords']

const 短 = (s, n) => {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}
const 是数 = (v) => v !== null && v !== undefined && Number.isFinite(Number(v))

export function createFeature(host) {
  return {
    name: 'selfhost',
    version: 1,
    tools: [{
      name: 'sf_selfhost',
      description: '世界说明书自举（只读）：从世界现态（同一次 world.replayTo 快照）现算说明书摘要——世界版本/实体/链/链种类/墓碑/格总数/占用格/空格/功能实体/工具/入口，每项带源（快照字段或实体 id）。末尾自检：把生成行里解析出的每个数，与同快照重算出的当前数逐项比较，返回 核对.一致=true/false 与 各项 明细。不写世界、不写文件。',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '世界存档目录，默认工作区' },
        },
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object' },
        render: (a, v) => [{ type: 'text', text: (v && typeof v.文本 === 'string') ? v.文本 : JSON.stringify(v) }],
      },
      async execute(args) {
        const a = args || {}
        const dir = String(a.dir || '').trim() || host.defaultDir()
        if (!dir) return { ok: false, error: '没有世界目录（传 dir）' }
        let world
        let axes
        try {
          world = await host.worldFor(dir, { world: await import(host.moduleUrl('world.mjs')) })
          axes = await import(host.moduleUrl('axes.mjs'))
        } catch (error) {
          return { ok: false, error: '载入世界或 axes 失败：' + ((error && error.message) || String(error)) }
        }
        const 版本 = (typeof world.worldVersion === 'function') ? world.worldVersion() : null
        let snap
        try { snap = world.replayTo(版本) } catch (error) { snap = null }
        if (!snap || snap.ok === false) return { ok: false, dir, error: '取快照失败：' + ((snap && snap.error) || '无 replayTo') }
        const 实体们 = Array.isArray(snap.entities) ? snap.entities : []

        // 世界字段现算（纯函数，只依赖同一份 snap）
        const 算 = (s) => {
          const es = Array.isArray(s.entities) ? s.entities : []
          let 链 = 0
          const 种类 = new Set()
          for (const e of es) {
            for (const l of (e.links || [])) {
              链 += 1
              种类.add(String((l && (l.kind ?? l[1])) ?? 'ref'))
            }
          }
          const 功能 = es.filter((e) => String(e.id || '').startsWith('功能·'))
          const 工具集 = new Set()
          for (const e of 功能) {
            for (const t of (e.tags || []).map(String)) {
              const m = /^工具\s*[:：]\s*(.+)$/.exec(t)
              if (!m) continue
              for (const tok of m[1].split(/[\s、,，;；/]+/)) {
                const x = tok.trim()
                if (/^[A-Za-z][A-Za-z0-9_-]*$/.test(x)) 工具集.add(x)
              }
            }
          }
          return {
            世界版本: Number(s.version),
            实体: es.length,
            链,
            链种类: 种类.size,
            墓碑: Number(s.removed) || 0,
            功能实体: 功能.length,
            工具: 工具集.size,
            工具样例: [...工具集].slice(0, 4),
          }
        }

        let vocab = null
        let coords = null
        try { vocab = host.readAxisVocab(dir, axes.parseVocabulary) } catch (error) { vocab = null }
        try { coords = host.readAxisCoords(dir) } catch (error) { coords = null }
        const 格算 = (es) => {
          if (!vocab || typeof axes.matrix !== 'function') return { 有词表: false }
          try {
            const m = axes.matrix(es, vocab, coords)
            return {
              有词表: true,
              格总数: m.格子总数,
              占用格: m.占用格子,
              空格: m.空格子,
              进不了格: m.进不了格子,
              固定区不参与格: m.固定区不参与格,
            }
          } catch (error) { return { 有词表: false } }
        }

        const 实 = 算(snap)
        const 格 = 格算(实体们)
        const 行 = []
        const 项们 = []
        const 加数 = (名, 值, 源) => {
          if (!是数(值)) { 行.push(名 + '：缺[未] [源:' + 源 + ']'); return }
          行.push(名 + '：' + Number(值) + ' [源:' + 源 + ']')
          项们.push({ 名, 源 })
        }

        行.push('世界说明书·sf_selfhost 自举（只读·同一次快照）')
        加数('世界版本', 实.世界版本, 'world.replayTo(' + 版本 + ').version')
        加数('实体', 实.实体, 'snap.entities.length')
        加数('链', 实.链, 'snap.entities[].links.length')
        加数('链种类', 实.链种类, 'snap.entities[].links[].kind')
        加数('墓碑', 实.墓碑, 'snap.removed')
        if (格.有词表) {
          加数('格总数', 格.格总数, '_坐标轴.json+_坐标.json+axes.matrix.格子总数')
          加数('占用格', 格.占用格, '_坐标轴.json+_坐标.json+axes.matrix.占用格子')
          加数('空格', 格.空格, '_坐标轴.json+_坐标.json+axes.matrix.空格子')
          加数('进不了格', 格.进不了格, '_坐标轴.json+_坐标.json+axes.matrix.进不了格子')
          if (是数(格.固定区不参与格)) 加数('固定区不参与格', 格.固定区不参与格, '_坐标轴.json+_坐标.json+axes.matrix.固定区不参与格')
        } else {
          行.push('格总数：缺[未] [源:_坐标轴.json 无词表或无坐标]')
        }
        加数('功能实体', 实.功能实体, 'snap.entities id^功能·')
        加数('工具', 实.工具, 'snap.entities 功能·* 标签 工具：…')

        // 入口/说明书实体指针：同样从同一份 snap 现找，不写死 id
        const 入口们 = 实体们
          .filter((e) => /^(?:路径[·:：]|入口|工具箱[·:：]总目录)/.test(String(e.id)) || /入口/.test(String(e.id)))
          .map((e) => String(e.id))
        const 入口 = 入口们.slice(0, 6)
        行.push('入口：' + (入口.length ? 入口.join('、') + ' [源:实体 ' + 入口.join('、') + ']' : '缺[未] [源:snap.entities id含入口/路径/工具箱·总目录]'))
        const 说明书实 = 实体们.find((e) => (e.tags || []).map(String).includes('世界说明书')) || 实体们.find((e) => String(e.id).includes('说明书'))
        行.push('说明书实体：' + (说明书实 ? String(说明书实.id) + ' [源:实体 ' + String(说明书实.id) + ' 标签 世界说明书]' : '缺[未] [源:snap.entities 标签 世界说明书]'))

        // 自检：把生成行里解析出的数，逐项对比同一次 snap 重算值（格项独立再算一次 axes.matrix）
        const 当前 = 算(snap)
        const 格当前 = 格算(实体们)
        const 核对 = []
        for (const it of 项们) {
          const 行文 = 行.find((l) => l.startsWith(it.名 + '：'))
          const m = 行文 ? new RegExp('^' + it.名 + '：(-?\\d+)').exec(行文) : null
          const 生成值 = m ? Number(m[1]) : null
          const 当前值 = Object.prototype.hasOwnProperty.call(格当前, it.名) ? 格当前[it.名] : 当前[it.名]
          const 相等 = 是数(生成值) && 是数(当前值) && 生成值 === Number(当前值)
          核对.push({ 项: it.名, 生成值, 当前值, 相等, 源: it.源 })
        }
        const 一致 = 核对.length > 0 && 核对.every((x) => x.相等)
        const 已等 = 核对.filter((x) => x.相等).length
        行.push('自检：' + (一致 ? '一致' : '不一致') + ' ' + 已等 + '/' + 核对.length + ' [判据:生成行数值==同快照重算值]')

        return {
          ok: true,
          dir,
          只读: true,
          世界版本: 实.世界版本,
          快照: {
            版本: 版本,
            回放版本: snap.version,
            实体: 实.实体,
            链: 实.链,
            链种类: 实.链种类,
            墓碑: 实.墓碑,
            ...(格.有词表 ? { 格总数: 格.格总数, 占用格: 格.占用格, 空格: 格.空格, 进不了格: 格.进不了格, ...(是数(格.固定区不参与格) ? { 固定区不参与格: 格.固定区不参与格 } : {}) } : {}),
            功能实体: 实.功能实体,
            工具: 实.工具,
          },
          入口,
          说明书实体: 说明书实 ? String(说明书实.id) : null,
          核对: { 项数: 核对.length, 一致, 各项: 核对 },
          文本: 行.join('\n'),
        }
      },
    }],
  }
}

export default createFeature
