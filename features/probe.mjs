// 探针 —— 把「一晚手写几次诊断程序」收成一条命令
//
// 为什么要有（2026-12-16 工位7，意见箱 E671373）：
//   今晚同一个错判过三次，每次都是现写一个一次性脚本去查：
//     · 以为「工具不存在」→ 其实没装（查 sf_map 就够，我写了个 listTools 去翻）
//     · 以为「链断了」→ 其实起点选错（sf_chaincheck 已经能报，我先手写了一遍）
//     · 以为「正则没问题」→ 其实 `$` 被 PowerShell 吃了（手写 node -e 三次才对）
//   ⟹ 诊断不该每次重写。**手写一次是探索，手写第二次是欠债。**
//
// 本工具只做**只读探针**：给一个对象，用几种独立方法各测一遍，把「互相矛盾的那一处」指出来。
// 判据：**探针的价值不在答对，在能不答对的时候当场说出来。**
//   所以每条探针都必须报「测到了什么」与「测不到什么」，不许只回一个 true/false。
//
// 契约：只读。不改世界、不写文件、不装卸载任何东西。

export const needs = ['moduleUrl', 'defaultDir', 'worldFor']

import { statSync } from 'node:fs'

export function createFeature(host) {
  return {
    name: 'probe',
    version: 1,
    tools: [{
      name: 'sf_probe',
      description: '自检探针库（只读）：一条命令跑一组独立检查，专门抓「以为改了其实没生效」「以为没有其实没装」'
        + '「以为断了其实起点错了」这三类。每条探针都同时报**测到了什么**与**测不到什么**。'
        + '用途＝替代每次现写一次性诊断脚本。',
      parameters: {
        type: 'object',
        properties: {
          查: {
            type: 'string',
            description: '要探什么。可选：'
              + '工具（装的模块与文件是否对得上）｜'
              + '链（某实体起点的可达与断头）｜'
              + '信（信箱格式与读秒）｜'
              + '代码（文件名与修改时间，判断是不是刚改的）｜'
              + '全部（四样都跑）',
          },
          目标: { type: 'string', description: '具体对象：工具名 / 实体 id / 文件绝对路径。不给则用默认' },
          dir: { type: 'string', description: '世界存档目录，默认工作区' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const 查 = String(a['查'] || '全部')
        const 目标 = String(a['目标'] || '').trim()
        const dir = String(a.dir || '').trim() || host.defaultDir()
        const 结果 = []
        const 测不到 = []

        const 跑 = (名, fn) => {
          try { 结果.push({ 探针: 名, ...fn() }) }
          catch (error) { 结果.push({ 探针: 名, 错: (error && error.message) || String(error) }) }
        }

        const 要世界 = 查 === '链' || 查 === '信' || 查 === '全部'
        let world = null
        if (要世界) {
          try { world = await host.worldFor(dir, { world: await import(host.moduleUrl('world.mjs')) }) }
          catch (error) {
            测不到.push({ 探针: '世界', 为什么: '打不开世界：' + ((error && error.message) || String(error)) })
          }
        }
        const 全 = world && typeof world.list === 'function' ? (world.list() || []).filter((e) => e && !e.removed) : []

        // ── 探针一：工具是否真装上（最容易误判的一类）
        if (查 === '工具' || 查 === '全部') {
          跑('工具·装没装', () => {
            const 名 = ['letter', 'letteraudit', 'lianjian', 'map', 'saoban', 'tiliang', 'prove', 'paihua']
            const 世界里有 = 名.filter((n) => 全.some((e) => String(e.id) === '功能·' + n))
            return {
              世界记着的功能条目: 世界里有.length + '/' + 名.length,
              前提: '这只说明世界里的 功能·* 实体在，不说明模块装了',
              测不到: '模块装没装要跑 subfeature {act:"list"}——本工具读不到宿主装载表',
              怎么办: '先 subfeature act:list，缺的再 install。别拿「世界里没有功能实体」推断「工具不存在」。',
            }
          })
        }

        // ── 探针二：链（断头 / 混淆 / 起点是否选对）
        if ((查 === '链' || 查 === '全部') && world) {
          跑('链·起点可达', () => {
            const 起 = 目标 || '路径·工位7上岗'
            const 有 = 全.some((e) => String(e.id).startsWith(起) || String(e.id) === 起 || (Array.isArray(e.tags) && e.tags.includes(起)))
            const 出 = new Map()
            for (const e of 全) for (const l of (Array.isArray(e.links) ? e.links : [])) {
              const f = String(l.from !== undefined ? l.from : e.id)
              if (!出.has(f)) 出.set(f, [])
              出.get(f).push({ to: String(l.to), kind: String(l.kind || '') })
            }
            let 层 = [起], 见 = new Set(), 深 = 0
            while (层.length && 深 < 12) {
              const 下 = []
              for (const id of 层) {
                if (见.has(id)) continue
                见.add(id)
                for (const l of (出.get(id) || [])) if (l.kind === 'succeeds') 下.push(l.to)
              }
              层 = [...new Set(下)]; 深 += 1
            }
            return {
              起点存在: 有,
              按原样跟succeeds: { 层数: 深, 可达: 见.size },
              前提: '起点写错一个字，可达数会完全不同——今晚实测过：查「路径」和查「分层图」得出的断头数不一样',
              测不到: '断头与混淆要用 sf_chaincheck（它认终点标签，本探针不认）',
              ...(有 ? {} : { 警告: '起点这个名字在世界里找不到，你可能写错了' }),
            }
          })
        }

        // ── 探针三：信（格式 / 读秒）
        if ((查 === '信' || 查 === '全部') && world) {
          跑('信·格式与读秒', () => {
            const re = /^帖[·:：]\s*R(\d{6})\s*[·:：]\s*自[:：]?\s*([\s\S]+?)\s*[·:：]\s*致[:：]?\s*([\s\S]+?)\s*[·:：]\s*(\d{9,})\s*[·:：]\s*读\s*(\d+)\s*[·:：]([\s\S]*)$/
            const v1re = /^帖[·:：]\s*致/
            let v2 = 0, v1 = 0, 读秒早 = 0
            for (const e of 全) for (const t of (Array.isArray(e.tags) ? e.tags : [])) {
              const s = String(t)
              const m = re.exec(s)
              if (m) {
                v2 += 1
                const 发 = Number(m[4]) || 0, 读 = Number(m[5]) || 0
                if (读 > 0 && 读 <= 发) 读秒早 += 1
              } else if (v1re.test(s)) v1 += 1
            }
            return {
              v2: v2, v1旧格式: v1,
              读秒不晚于发信秒: 读秒早,
              前提: 'v1 应为 0（用户已裁定只留一种格式）；读秒早的信永远不算未读',
              测不到: '投错箱（信在不是收件人的实体上）要跑 sf_letter_audit',
            }
          })
        }

        // ── 探针四：文件修改时间（判「是不是刚改的」「是不是我改的」）
        if (查 === '代码' || 查 === '全部') {
          跑('代码·修改时间', () => {
            if (!目标) return { 略过: '要探文件就给 目标:<绝对路径>', 用途: '今晚三次把「我刚改的」当成「别人改的」，看 mtime 就能分清' }
            let st = null
            try {
              st = statSync(目标)
            } catch (error) {
              return { 错: '读不到：' + ((error && error.message) || String(error)) }
            }
            const 秒前 = Math.round((Date.now() - st.mtimeMs) / 1000)
            return {
              路径: 目标,
              大小: st.size,
              最后写入: new Date(st.mtimeMs).toISOString(),
              多少秒前: 秒前,
              判读: 秒前 < 300 ? '5 分钟内改过——很可能是你这一轮自己改的，别当成别人并发' : '5 分钟以上没动过',
              测不到: '改的是谁读不出来（文件系统不记作者）',
            }
          })
        }

        return {
          ok: true, 查, 目标: 目标 || null,
          结果,
          测不到,
          纪律: '探针的价值不在答对，在能不答对的时候当场说出来。每条都带「测不到什么」，'
            + '因为今晚三次误判都是「用 A 方法的结论去回答只有 B 方法能答的问题」。',
          来源: '2026-12-16 工位7 意见箱 E671373；三条现场写在 features/probe.mjs 文件头。',
        }
      },
    }],
  }
}

export default createFeature
