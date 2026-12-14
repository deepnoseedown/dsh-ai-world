// 子功能：世界导出（sf_导出）——把编年史的 纪· 与墓碑导出成可读 md。
//
// 为什么要有：编年史与世界墓碑只存在于 _世界.log（一行一个 delta），
//   不是文件。要开源给别人"从历史线上发展"，就得把它们变成可读文本。
// 原则：正文写盘，回执只回数——不把 138 条纪/574 个墓碑拉进对话（跨界物必须是结论）。
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

export const needs = ['moduleUrl', 'defaultDir', 'worldFor']

export function createFeature(host) {
  return {
    name: 'export',
    version: 1,
    tools: [{
      name: 'sf_export',
      description: '世界导出（只读世界，写盘到指定目录）：把编年史（chronicle-world 的 纪· 标签）与世界墓碑导成两份 md。回执只报条数与路径，不把正文拉进对话。',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '世界存档目录，默认工作区' },
          出: { type: 'string', description: '输出目录（绝对路径）' },
        },
        required: ['出'],
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const dir = String(a.dir || '').trim() || host.defaultDir()
        const out = String(a['出'] || '').trim()
        if (!dir || !out) return { ok: false, error: '缺 dir 或 出' }
        const world = await host.worldFor(dir, { world: await import(host.moduleUrl('world.mjs')) })
        const all = world.list() || []
        mkdirSync(out, { recursive: true })

        // 编年史：纪· 标签按日期排序（纪·2026-12-07·...）
        const 纪 = []
        const chron = all.find((e) => e && String(e.id) === 'chronicle-world')
        for (const t of (chron && chron.tags) || []) {
          const s = String(t)
          if (s.startsWith('纪·')) 纪.push(s)
        }
        纪.sort((x, y) => {
          const dx = (/纪·(\d{4}-\d{2}-\d{2})/.exec(x) || [])[1] || ''
          const dy = (/纪·(\d{4}-\d{2}-\d{2})/.exec(y) || [])[1] || ''
          return dx < dy ? -1 : dx > dy ? 1 : 0
        })
        const 纪文 = ['# 编年史', '',
          '> 一条一句，只说「世界从此有什么不同」，不写当天做了几步。',
          '> 只记 0→1 的能力，或判据级被推翻的结论；过程数字、清理动作、修 bug 一律不登纪。', ''].concat(纪.map((x) => '- ' + x.replace(/^纪·/, '')))
        writeFileSync(join(out, '编年史.md'), 纪文.join('\n') + '\n', 'utf8')

        // 墓碑：world.list() 只给活实体；world.tombstones() 只给**个数**（不是 id 集合）。
        //   要名单只能走 exportLog()——它回 {entities, removed: [id...]}，removed 即墓碑集合。
        //   （压缩把死数据折进基底后，逐条 delta 里的 remove 事件就没了，所以不能靠数日志行。）
        let 墓ids = []
        let 来源 = '无'
        if (typeof world.exportLog === 'function') {
          const l = world.exportLog()
          if (l && Array.isArray(l.removed) && l.removed.length) { 墓ids = l.removed.map(String).sort(); 来源 = 'exportLog' }
        }
        const 墓数 = (typeof world.tombstones === 'function') ? Number(world.tombstones()) : 墓ids.length
        // 压缩后 exportLog 不再带名单：直接读日志首行 __base 里的 removed（只读首行，不读全文件）。
        if (!墓ids.length && 墓数 > 0) {
          try {
            const fs = await import('node:fs')
            const { readdirSync } = fs
            const wdir = join(host.moduleUrl('world.mjs').replace(/^file:\/\/\//, '').replace(/\/world\.mjs$/, ''), 'worlds')
            for (const f of readdirSync(wdir)) {
              if (!f.endsWith('.log')) continue
              const fd = fs.openSync(join(wdir, f), 'r')
              const buf = Buffer.alloc(1 << 20)
              const n = fs.readSync(fd, buf, 0, buf.length, 0)
              fs.closeSync(fd)
              const 首行 = buf.subarray(0, n).toString('utf8').split('\n')[0]
              try {
                const j = JSON.parse(首行)
                const arr = (j && (j.removed || (j.base && j.base.removed))) || null
                if (Array.isArray(arr) && Math.abs(arr.length - 墓数) <= Math.max(2, 墓数 * 0.02)) {
                  墓ids = arr.map(String).sort(); 来源 = 'base:' + f; break
                }
              } catch (error) { /* 非本世界的日志，跳过 */ }
            }
          } catch (error) { 来源 = '读日志失败' }
        }
        const 墓文 = ['# 墓碑', '',
          `> 世界记录在案：**${墓数} 个墓碑**。`,
          `> 本文件能列出 id 的：${墓ids.length} 个${墓ids.length ? '' : '（实测：exportLog 与日志首行都没给名单，只有计数可用——要 id 名单得另读 base 快照内部结构，未做）'}。`,
          '> 墓碑不是垃圾：它记录「什么被推翻了 / 什么被替换了」，后来者据此知道哪些路走过、为什么放弃。',
          '> 正文已随删除消失。可读的"推翻史"另见：碑·*.md 与知识大陆里的 链·…·overturn 记录。', '']
          .concat(墓ids.map((id) => '- ' + id))
        writeFileSync(join(out, '墓碑.md'), 墓文.join('\n') + '\n', 'utf8')
        const 墓 = 墓ids

        return {
          ok: true, dir, 出: out,
          纪数: 纪.length, 墓碑数: 墓.length, 墓碑API计数: 墓数,
          有exportLog: typeof world.exportLog === 'function',
          文件: ['编年史.md', '墓碑.md'],
          口径: '只读世界；正文写盘，回执只报数。墓碑只留 id 与首标签，不复原正文。',
        }
      },
    }],
  }
}

export default createFeature
