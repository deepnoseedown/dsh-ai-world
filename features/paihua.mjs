// 子功能：派活自检（sf_派活自检）。只读。
// 为什么要有：领/交/结的四条判据（上限、编号长度、在办分区、双入口同数）原来只写在攻略与注释里，
// 每次换届都要人拿眼睛比一遍。这里把它们变成一次可复算的检查，返回 pass/fail + 实得值。
import { readFileSync, readdirSync, appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const needs = ['moduleUrl', 'defaultDir', 'worldFor']

// 【2026-12-15 工位7】意见上限 60 → 90：index.js 源码里的常量已是 90（2026-12-15 放宽，
//   依据 功能·inbox 上的标签「意见上限从60放宽到90：解释器类必带命令字串，60字写不下」）。
//   本表是「期望值」，比的是 index.js 源码常量；源码改了而这里没改，自检就会假报「不过」。
const 期望 = { 意见上限: 90, 交活上限: 80, 编号最长: 16, 短编号最长: 8, 在办上限解释器侧: 3, 在办上限世界侧: 6 }

// 【2026-12-15 lead·哈希收口】算法在 features/box.mjs（全仓唯一一份），这里只做薄封装。
import { 短号 as 公共短号 } from './box.mjs'
const 短号 = (t) => 公共短号(t, 'E')

export function createFeature(host) {
  return {
    name: 'paihua',
    version: 1,
    tools: [{
      name: 'sf_paihua_check',
      description: '派活自检（只读）：一次跑完四条硬判据并给 过/不过 + 实得值——①意见90/交活80 ②编号：短编号字母开头≤8 或 中文名≤16 ③在办：解释器侧≤3、世界侧≤6 ④两个入口同数（意·总数−在办 = 可派）。另报 孤儿租约/逾期未回箱/完无主（真无史） 三类脏数据（已完正常单列），及 先查闸（wuRun 起进程数>5 且 终端 kb 调用 0 次→报警；kb 次数插件层缺[未]如实报，不编0）。值取自 index.js 源码里的常量，不是文档。',
      parameters: {
        type: 'object',
        properties: { dir: { type: 'string', description: '世界存档目录，默认工作区' } },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const dir = String(a.dir || '').trim() || host.defaultDir()
        if (!dir) return { ok: false, error: '没有世界目录（传 dir）' }
        const world = await host.worldFor(dir, { world: await import(host.moduleUrl('world.mjs')) })
        const now = Date.now()
        const 意 = []
        const 领活 = new Map()   // 编号 → {截止}
        const 过期领号 = new Set()   // 已过期租约的编号（逾期未回箱＝过期且同号 意· 还在）
        const 完号 = new Set()
        for (const e of (world.list() || [])) {
          if (!e || e.removed) continue
          for (const t of (e.tags || []).map(String)) {
            if (t.startsWith('意·')) 意.push({ 实体: String(e.id), 标签: t, 号: 短号(t) })
            else if (/^领[-－]/.test(t)) {
              const m = /^领[-－]\s*([^:：]+)[:：]\s*(\d{6,})/.exec(t)
              if (m && Number(m[2]) * 1000 > now) 领活.set(m[1].trim(), Number(m[2]))
              else if (m) 过期领号.add(m[1].trim())
            } else if (/^完[-－]/.test(t)) {
              const m = /^完[-－]\s*([^:：]+)/.exec(t)
              if (m) 完号.add(m[1].trim())
            }
          }
        }
        const 在办 = 领活.size
        const 意号 = new Set(意.map((x) => x.号))
        // 逾期未回箱＝租约已过期、同号 意· 还在（与 roster.mjs:276 同口径；原来恒写 0）
        const 逾期未回箱 = [...过期领号].filter((k) => /^E\d{6}$/.test(k) && 意号.has(k))
        const 孤儿 = [...领活.keys()].filter((k) => /^E\d{6}$/.test(k) && !意号.has(k) && !完号.has(k))
        // 【2026-12-20 工位7·lead16】完无主 口径修正：交活即出箱（index.js 交活分支按短号删同号 意·）后，
        //   正常完成的 E 单必然只剩 完-E、没有 意· ⟹ 旧「完号∖意号」把正常已完全算成脏数据（实测 7/7 有 完 史）。
        //   有 _工作史.jsonl 完- 结论的 ＝ 已完正常；无同号意· 又无完史 的才是 完无主。
        const 完史号 = new Set()
        try {
          for (const l of readFileSync(join(dir, '_工作史.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean)) {
            let r
            try { r = JSON.parse(l) } catch (error) { continue }
            if (!r) continue
            const 号0 = String(r['编号'] || '').trim().toUpperCase()
            if (!/^E\d{6}$/.test(号0)) continue
            if (/^完[-－]/.test(String(r['结论'] || '')) || /^(交|完)/.test(String(r['动作'] || ''))) 完史号.add(号0)
          }
        } catch (error) { /* 读不到史就只按旧口径，不假称正常 */ }
        const 规整号 = (k) => String(k || '').trim().toUpperCase()
        const 完无主 = [...完号].filter((k) => /^E\d{6}$/.test(k) && !意号.has(k) && !完史号.has(规整号(k)))
        const 已完正常 = [...完号].filter((k) => /^E\d{6}$/.test(k) && !意号.has(k) && 完史号.has(规整号(k)))
        // 四值：从源码取真值，不抄文档
        let 源码 = ''
        try { 源码 = readFileSync(fileURLToPath(new URL('../index.js', host.moduleUrl('world.mjs'))), 'utf8') } catch (error) { 源码 = '' }
        const 取 = (re) => {
          const m = re.exec(源码)
          if (!m) return null
          const n = Number(m[1] != null ? m[1] : m[2])
          return Number.isFinite(n) ? n : null
        }
        const 实得 = {
          交活上限: 取(/是交活\s*\?\s*(\d+)\s*:/),
          意见上限: 取(/是交活\s*\?\s*\d+\s*:\s*(\d+)/),
          // 【2026-12-15 lead9·在办分区】用户裁定：在办按区各数各的（解释器侧 3／世界侧 6）。
          //   原来是一条全局常量 `在办 >= N`；现在源码里是 `本区上限 = 是解释器 ? 3 : 6`，
          //   所以自检的正则要跟着换，否则永远取不到值、四条判据里这一条恒不过。
          在办上限解释器侧: 取(/本区上限\s*=\s*是解释器\s*\?\s*(\d+)\s*:/),
          在办上限世界侧: 取(/本区上限\s*=\s*是解释器\s*\?\s*\d+\s*:\s*(\d+)/),
          // 【2026-12-15 lead9·编号放宽 E344406】交活现在收两种：短编号（≤8）与中文单名（≤16）。
          //   自检取的是中文名那条的上限；短编号的上限另取一次，两条都要对。
          编号最长: (() => { const m = /\\u4e00-\\u9fa5A-Za-z0-9·・\\-_\]\{1,(\d+)\}/.exec(源码); return m ? Number(m[1]) : null })(),
          短编号最长: (() => { const m = /\/\^\[A-Za-z\]\[A-Za-z0-9\]\{0,(\d+)\}\$\//.exec(源码); return m ? Number(m[1]) + 1 : null })(),
        }
        const 判 = {
          意见上限: 实得.意见上限 === 期望.意见上限,
          交活上限: 实得.交活上限 === 期望.交活上限,
          编号最长: 实得.编号最长 === 期望.编号最长 && 实得.短编号最长 === 期望.短编号最长,
          在办限额: 实得.在办上限解释器侧 === 期望.在办上限解释器侧
            && 实得.在办上限世界侧 === 期望.在办上限世界侧,
        }
        const 不过 = Object.entries(判).filter(([, v]) => !v).map(([k]) => k)
        // 【2026-12-13 lead7·可证覆盖】证明机只认「纯函数 + # out: + # 用例」三样齐的程序。
        //   覆盖率是这条路唯一的进度尺：没有用例行，sf_证明 无从下手；没有 out，机器取不到值。
        //   所以把它做成一个数，而不是靠人去数。
        const 可证 = (() => {
          try {
            const p = join(dir, 'progs')
            const 名 = readdirSync(p).filter((f) => f.endsWith('.wu'))
            let 有out = 0, 有用例 = 0, 两者 = 0, 强用例 = 0, 弱用例 = 0, 有参与轴 = 0
            // 【2026-12-14 lead8·工位1 实测】26 条「入全零」里 23 条是设计型（程序自己写着入只占位、fixture 固定、
            //   `# in: 0` 或 参与轴:无），只有 3 条是入真参与却喂了零。合成一个 26 会让人以为要补 26 条。
            let 弱设计 = 0, 弱真弱 = 0
            for (const f of 名) {
              const t = readFileSync(join(p, f), 'utf8')
              // 【2026-12-15 工位7·E354837】「只查用例二字」→ 试真文件、真读入。
              //   :111 对每一个程序都 readFileSync，文件不在/读不了就走 catch(return null)，
              //   整个 可证覆盖 变 null —— 比「数一个假」更容易发现。这是本闸的真判据。
              const o = /^#\s*out\s*[:：]/mi.test(t)
              //   用例须两侧都有：左=入、右=期望；只有右边的是「无入参」型，也认（左端空合法，见 prove.mjs:89）。
              const c = /^#\s*用例\s*[:：][^\n]*=>\s*\S/mi.test(t)
              const 设计型 = /fixture\s*固定|入只占位|^#\s*in\s*[:：]\s*0\b|^#\s*参与轴\s*[:：]\s*无/mi.test(t)
              if (o) 有out += 1
              if (c) 有用例 += 1
              if (o && c) 两者 += 1
              // 【2026-12-14 lead8】参与轴 不再是纯注释：声明了 regN 就只按这些位判强度。
              //   写法：`# 参与轴: reg0,reg1`（0 基，对应 入 列表下标）；`# 参与轴: 无` = 常量型程序。
              //   没声明的程序退回旧口径（入里只要有一个非零就算强），不让老程序集体降级。
              const ax = /^#\s*参与轴\s*[:：]\s*(.*)$/mi.exec(t)
              const 轴位 = ax ? [...String(ax[1]).matchAll(/reg\s*(\d+)/gi)].map((x) => Number(x[1])) : null
              const 无轴 = !!(ax && /无/.test(String(ax[1])) && !轴位.length)
              if (轴位 && 轴位.length) 有参与轴 += 1
              // 【强度】入全 0 的用例只断言「这个样例的判定值」，换入不会变 —— 它挡不住参数敏感类错误。
              //   入里只要有一个非零，才算能分辨「换了入会不一样」的强用例。
              for (const l of t.split(/\r?\n/)) {
                const m = /^#\s*用例\s*[:：]\s*([-\d.,\s]*?)\s*=>/.exec(l.trim())
                if (!m) continue
                const 入 = String(m[1]).split(/[,\s]+/).filter((x) => x !== '').map(Number)
                // 有声明 → 只看参与轴上的位；声明「无」→ 常量型，输入再花也分辨不了参数，一律算弱。
                const 强 = 无轴 ? false
                  : (轴位 && 轴位.length)
                    ? 轴位.some((i) => Number(入[i]) !== 0)
                    : 入.some((v) => Number(v) !== 0)
                if (强) 强用例 += 1
                else { 弱用例 += 1; if (设计型) 弱设计 += 1; else 弱真弱 += 1 }
              }
            }
            return {
              程序数: 名.length, 有out, 有用例, 可证: 两者,
              覆盖率: 名.length ? Math.round((两者 / 名.length) * 100) + '%' : '0%',
              强用例, 弱用例, 弱设计型: 弱设计, 弱真弱, 有参与轴,
              强度说明: '强=参与轴上有非零（能分辨参数敏感）；声明「无」或未声明时退回旧口径（入含非零）。有参与轴＝声明了 regN 位的程序数。覆盖率≠强度。',
              // 【2026-12-15】该跑＝只写了用例行、却从没被 sf_prove 跑过（progs 的 _自证记录.json 里没有它）。
              //   证明机（prove.mjs:59-60）把「从没证过」单独列出来，是因为它从不回写缓存 —— 这里不改它，只把这个数报出来。
              //   判据同 prove.mjs:59-60（侧）—— 两个本子任一记过就不算从没跑过；一个都不看会把该跑高报一倍。
              该跑: (() => {
                let 已证 = {}
                try { 已证 = JSON.parse(readFileSync(join(dir, '_自证记录.json'), 'utf8')) || {} } catch (error) { 已证 = {} }
                let 缓存 = {}
                try { 缓存 = JSON.parse(readFileSync(join(dir, '_tmp', 'prove-cache.json'), 'utf8')) || {} } catch (error) { 缓存 = {} }
                return 名.filter((f) => { const n = f.replace(/\.wu$/, ''); return n && !(n in 已证) && !(n in 缓存)
                  && /^#\s*用例\s*[:：][^\n]*=>\s*\S/mi.test(readFileSync(join(p, f), 'utf8')) }).length
              })(),
            }
          } catch (error) { return null }
        })()
        // 【2026-12-14 lead8】交活硬闸的记账：拒一次落一行，这里数出来——「这一任拦下了几条不合格交活」
        //   是本任的判据；报不出这个数，就等于闸没立。只读日志，不写世界。
        const 拦下 = (() => {
          try {
            const 行 = readFileSync(join(dir, '_交活拒收.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean)
            const 现 = Date.now()
            let 近24 = 0
            const 样 = []
            for (const l of 行) {
              let j
              try { j = JSON.parse(l) } catch (error) { continue }
              const t = Date.parse(String((j && j.ts) || ''))
              if (Number.isFinite(t) && 现 - t <= 86400000) 近24 += 1
              样.push(j)
            }
            const 末 = 样.length ? 样[样.length - 1] : null
            return {
              总: 行.length, 近24h: 近24,
              因: [...new Set(样.map((x) => String((x && x.因) || '')).filter(Boolean))],
              最近: 末 ? { 编号: String(末.编号 || ''), 助手: String(末.助手 || ''), 收到: String(末.收到 || '') } : null,
            }
          } catch (error) { return { 总: 0, 近24h: 0, 因: [], 最近: null } }
        })()
        // E717357 先查闸：wuRun 起进程数（真实 spawn 口计数）>5 且 终端 kb 调用 0 次 → 报警。
        //   wuRun 计数有真源：wu-runtime.mjs get启动次数()（本进程累计，未做轮次重置；同一模块实例）。
        //   终端 kb 调用次数：插件层无计数器/无日志，读不到 → 如实记 null/缺[未]，不编 0、不假报警。
        let wu启动 = null
        let wu启动源 = '缺[未]：读不到 wu-runtime.mjs get启动次数()'
        try {
          const rt = await import(new URL('../wu-runtime.mjs', import.meta.url).href)
          if (rt && typeof rt.get启动次数 === 'function') {
            wu启动 = Number(rt.get启动次数())
            wu启动源 = 'wu-runtime.mjs get启动次数()（本进程累计；唯一 spawn 口每调一次 wuRun +1，含 wu_run/wu_call/wu_world/派生触发）'
          }
        } catch (error) { wu启动 = null }
        const 超阈 = Number.isFinite(wu启动) && wu启动 > 5
        // 2026-12-20 E109865：先查闸的 kb 计数原来恒 null、连去哪找都没说。这里探一遍约定位置；
        //   没有日志就仍如实写 缺[未]（不编 0），但把探过的位置写出来，下一步知道要在哪补日志。
        const kb日志候选 = [
          join(dir, '_kb调用.log'),
          join(dir, '..', '_kb调用.log'),
          'D:/bianyiqi/DSH本地化/kb调用.log',
          'D:/bianyiqi/DSH本地化/_kb调用.log',
        ]
        let kb次数 = null
        let kb来源 = '缺[未]：探过 ' + kb日志候选.join('、') + ' 均不存在；插件层能读的只有「知识库.json」规则文件（无调用计数），不编 0'
        for (const p of kb日志候选) {
          try {
            const n = readFileSync(p, 'utf8').split(/\r?\n/).filter(Boolean).length
            kb次数 = n
            kb来源 = p + ' 行数'
            break
          } catch (error) { /* 探下一个 */ }
        }
        const 先查闸 = {
          判据: 'wu_run 起进程数 > 5 且 终端 kb 调用 0 次 → 报警（把先查做成闸不靠提醒）',
          wu起进程数: Number.isFinite(wu启动) ? wu启动 : null,
          wu起进程数来源: wu启动源,
          阈值: 5,
          终端kb调用次数: kb次数 === null ? '缺[未]' : kb次数,
          kb调用来源: kb来源,
          可判: kb次数 !== null,
          报警: 超阈 && kb次数 === 0,
          ...(超阈 && kb次数 === null ? { 待核: 'wu起进程数 ' + wu启动 + ' > 5，kb 调用次数缺[未]：不判 0、不报警；要成闸需先在宿主侧记 kb 调用数' } : {}),
          结论: !Number.isFinite(wu启动)
            ? '缺[未]：读不到 wu-runtime get启动次数()'
            : (kb次数 === null ? (超阈 ? '待核：wu起进程数 ' + wu启动 + ' > 5，kb 调用次数缺[未]（不编 0、不报警）' : '未超阈：wu起进程数 ' + wu启动 + ' ≤ 5；kb 次数缺[未]')
              : (超阈 && kb次数 === 0 ? '报警：wu起进程数 ' + wu启动 + ' > 5 且 kb 调用 0 次' : '过：wu起进程数 ' + wu启动 + '，kb 调用 ' + kb次数 + ' 次')),
        }
        return {
          ok: true, dir,
          数: { 意总数: 意.length, 在办, 可派: 意.length - 在办, 孤儿租约: 孤儿.length, 逾期未回箱: 逾期未回箱.length, 完无主: 完无主.length, 已完正常: 已完正常.length },
          拦下,
          先查闸,
          // 【2026-12-14 lead8·评审第1条】报窗用了没有、被拒了几次——工具的价值要靠数证明，
          //   不能只靠「我建了它」。窗空＝父级该判「未交活」。
          报窗: (() => {
            let 条数 = 0
            for (const e of (world.list() || [])) {
              if (!e || e.removed) continue
              for (const t of (e.tags || []).map(String)) if (/^报[·:：]/.test(t)) 条数 += 1
            }
            let 拒数 = 0
            try { 拒数 = readFileSync(join(dir, '_报窗拒收.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).length } catch (error) { 拒数 = 0 }
            return { 条数, 拒数 }
          })(),
          ...(可证 ? { 可证覆盖: 可证 } : {}),
          口径实得: 实得, 口径期望: 期望, 判,
          结论: 不过.length ? ('不过：' + 不过.join('、') + '（源码值与文档值不一致，先改口径再派活）') : '四条口径与源码一致',
          ...(孤儿.length ? { 孤儿样本: 孤儿.slice(0, 5) } : {}),
          ...(完无主.length ? { 完无主样本: 完无主.slice(0, 5) } : {}),
          ...(逾期未回箱.length ? { 逾期未回箱样本: 逾期未回箱.slice(0, 5) } : {}),
          口径: '在办＝全世界未过期 领- 租约数；可派＝意·总数−在办。孤儿＝有租约但既无同号意·也无同号完-（永久隐藏，最危险）。完无主＝完-E 无同号意· 且 _工作史 无 完/交 记录（真脏）；已完正常＝完-E 无同号意· 但有 完 史（交活即出箱删了 意·，正常）。',
        }
      },
    }, {
      name: 'sf_present',
      description: '在场（只读）：世界能记的是「谁刚刚动过」，不是「谁进程还活着」。按三份痕迹算——①持租约（领-E 未过期，最硬）②近 N 分钟工作史有动作 ③按工位分。报 distinct 助手数与名单，供判断「现在有几个 AI 在一起干活」。局限：静默的 AI 看不见；跨会话的真进程列表插件层拿不到，那要宿主暴露。',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '世界存档目录，默认工作区' },
          分钟: { type: 'number', description: '看最近多少分钟的动作，默认 30' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const dir = String(a.dir || '').trim() || host.defaultDir()
        if (!dir) return { ok: false, error: '没有世界目录（传 dir）' }
        const world = await host.worldFor(dir, { world: await import(host.moduleUrl('world.mjs')) })
        const now = Date.now()
        const 窗口 = Math.max(1, Math.trunc(Number(a['分钟'])) || 30) * 60000
        const 持租 = new Map()     // 助手 → 编号
        const 工位 = []
        for (const e of (world.list() || [])) {
          if (!e || e.removed) continue
          const ts = (e.tags || []).map(String)
          if (ts.includes('子榜')) 工位.push(String(e.id))
          for (const t of ts) {
            const m = /^领[-－]\s*(E\d{6})[:：]\s*(\d{6,})[:：]([^:：]*)/.exec(t)
            if (m && Number(m[2]) * 1000 > now) {
              const 谁 = String(m[3] || '').trim() || '(无名)'
              持租.set(谁, (持租.get(谁) || '') + m[1] + ' ')
            }
          }
        }
        // 近 N 分钟：工作史里每条 领/交/结 都记 助手 与 ts
        const 近动 = new Map()
        let 近条 = 0
        let 史可读 = false
        try {
          const 行 = readFileSync(String(dir) + '/_工作史.jsonl', 'utf8').split(/\r?\n/).filter(Boolean)
          史可读 = true
          for (const l of 行) {
            let r
            try { r = JSON.parse(l) } catch (error) { continue }
            if (!r) continue
            const t = Date.parse(String(r.ts || ''))
            if (!Number.isFinite(t) || now - t > 窗口) continue
            const 谁 = String(r['助手'] || '').trim() || '(无名)'
            近动.set(谁, (近动.get(谁) || 0) + 1)
            近条 += 1
          }
        } catch (error) { /* 没史文件就只报租约 */ }
        const 全体 = new Set([...持租.keys(), ...近动.keys()])
        return {
          ok: true, dir, 窗口分钟: 窗口 / 60000,
          工位数: 工位.length,
          持租约: [...持租.entries()].map(([k, v]) => k + ':' + v.trim()).join(' | ') || '无',
          在场: 全体.size,
          // 2026-12-20 E109865：在场=0 不再孤零零一个 0——写清是「无人留痕」还是「数据源缺[未]」。
          判读: 全体.size === 0
            ? (史可读 ? '无人留痕：持租约 0 且近 ' + (窗口 / 60000) + ' 分钟工作史 0 条；静默的会话可能仍在（进程列表 缺[未]）' : '数据源缺[未]：_工作史.jsonl 读不到，且无持租约；不能判无人')
            : (史可读 ? '有 ' + 全体.size + ' 人有痕迹（持租约 ' + 持租.size + '，近动作 ' + 近条 + ' 条）；静默者不出现' : '有 ' + 全体.size + ' 人持租约；_工作史.jsonl 读不到，近动作 缺[未]'),
          数据源: { 工作史可读: 史可读, 窗口分钟: 窗口 / 60000, 持租约数: 持租.size, 近动作条数: 近条, 进程列表: '缺[未]（宿主未暴露）' },
          名单: [...全体].map((k) => ({ 助手: k, 持租: 持租.has(k) ? 持租.get(k).trim() : '-', 近期动作: 近动.get(k) || 0 })),
          近动作条数: 近条,
          口径: '在场＝持未过期领-E 的助手 ∪ 近 N 分钟工作史里有动作的助手。这是「谁刚刚动过」，不是进程存活：静默的人不出现；跨会话真进程列表插件层拿不到。',
        }
      },
    }, {
      // 【2026-12-13 lead7】换代频繁是外部约束（上下文长度），不是不成熟。
      //   既然只会更频繁，设计目标就是**每代交接成本趋近零**：一条命令给新助手 ≤10 行，
      //   而不是让它去读一块 154 个标签的工位板。
      name: 'sf_start',
      description: '上岗摘要（只读）：一条命令给新一代助手 ≤10 行——我是哪个位、我的筐几条、在办几条、上一代最后交了什么、接下来该读哪三样，并读本位的 上岗: 标签（工位说明）。用途：换代频繁时把「交接靠读文档」压成「交接靠一次调用」。',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '世界存档目录，默认工作区' },
          工位: { type: 'string', description: '你的工位（如 7 / 工位7 / 子榜·工位7 / 解释器5）；不给就按 id 含「工位」的实体提示' },
          只读: { type: 'boolean', description: 'true = 只读上岗模式：不提示写操作（不叫 sf_os_tick 点火），只给读入口与 OS 现态问法' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args, exec) {
        const a = args || {}
        const 只读模式 = a['只读'] === true
        const dir = String(a.dir || '').trim() || host.defaultDir()
        if (!dir) return { ok: false, error: '没有世界目录（传 dir）' }
        const world = await host.worldFor(dir, { world: await import(host.moduleUrl('world.mjs')) })
        const 全部 = (world.list() || []).filter((e) => e && !e.removed)
        let 想 = String(a['工位'] || '').trim().replace(/^子榜[·.]/, '').replace(/^工位/, '')
        // 2026-12-20 E542771：无参时先自识别工位（会话作者表 → 名 → 工位），不再默认回「未指定工位」还报我筐0。
        let 自识 = null
        if (!想) {
          let 名 = null
          let 来源 = null
          try {
            const sid = String((exec && exec.agent && exec.agent.id) || '').trim()
            if (sid) {
              try {
                const 表 = JSON.parse(readFileSync(join(dir, '_作者表.json'), 'utf8')) || {}
                if (表[sid] && 表[sid].名) { 名 = String(表[sid].名); 来源 = '_作者表.json[' + sid + ']' }
              } catch (error) { /* 表读不到走当前作者 */ }
            }
            if (!名) {
              try {
                const ca = JSON.parse(readFileSync(join(dir, '_当前作者.json'), 'utf8')) || {}
                if (ca.名 || ca.作者) { 名 = String(ca.名 || ca.作者); 来源 = '_当前作者.json（共用，可能串人）' }
              } catch (error) { /* 无当前作者 */ }
            }
            if (名) {
              // ① 助手实体上的 常驻:<常驻名> → 哪个工位实体的 常驻: 与它相同（如 audit30→工位2）
              const 助手 = 全部.find((e) => String(e.id) === '助手·' + 名 || (e.tags || []).map(String).includes(名))
              const 常驻名 = 助手 ? ((助手.tags || []).map(String).find((t) => /^常驻[:：]/.test(t)) || '').replace(/^常驻[:：]\s*/, '') : ''
              if (常驻名) {
                const 位 = 全部.find((e) => (e.tags || []).map(String).includes('子榜') && (e.tags || []).map(String).some((t) => t === '常驻:' + 常驻名 || t === '常驻：' + 常驻名))
                if (位) { 想 = String(位.id).replace(/^子榜[·.]/, '').replace(/^工位/, ''); 自识 = { 从: 来源, 名, 依据: '助手实体 常驻:' + 常驻名 + ' → ' + 位.id } }
              }
              // ② 名字里带 工位N / leadN / 解释器N
              if (!想) {
                let m = /工位\s*(\d+)/.exec(名)
                let 候 = m ? ['工位' + m[1]] : null
                if (!候) { m = /解释器\s*(\d+)/.exec(名); if (m) 候 = ['解释器' + m[1]] }
                if (!候 && /lead/i.test(名)) 候 = ['7']
                if (候) {
                  const 位 = 全部.find((e) => { const id = String(e.id); return id === '子榜·' + 候[0] || id === '子榜·工位' + 候[0] })
                  if (位) { 想 = String(位.id).replace(/^子榜[·.]/, '').replace(/^工位/, ''); 自识 = { 从: 来源, 名, 依据: '名含工位号 → ' + 位.id } }
                }
              }
            }
          } catch (error) { 自识 = null }
        }
        // 找我的工位实体
        let 我 = null
        for (const e of 全部) {
          const ts = (e.tags || []).map(String)
          if (!ts.includes('子榜')) continue
          const id = String(e.id)
          if (!想) continue
          if (id === '子榜·工位' + 想 || id === '子榜·' + 想 || id.endsWith('·' + 想)) { 我 = e; break }
        }
        const 取 = (re, dflt = null) => {
          if (!我) return dflt
          const t = (我.tags || []).map(String).find((x) => re.test(x))
          return t ? t.replace(re, '').trim() : dflt
        }
        // 我的筐：意· 里 建议工位 指向我的（近似：按域/前缀不重算，只报总数与本位标签数）
        const 位名 = 我 ? String(我.id) : (想 ? '子榜·工位' + 想 : null)
        // 【2026-12-14 lead8】上岗包说明：实体上 上岗:<文字> 的标签（工位0..5、7 都落过）原来只是标签，
        //   本工具不读它 ⟹ 新助手看得到 id 看不到规矩。这里一并取回，让人一条命令就拿到「我这一位的说明」。
        // 2026-12-20 E779336：上岗包里的旧工具名回执时归一（世界里的原标签不改）。
        const 旧名归一 = (s) => String(s)
          .replace(/sf_上岗/g, 'sf_start')
          .replace(/sf_意见箱/g, 'sf_inbox')
          .replace(/sf_派活自检/g, 'sf_paihua_check')
          .replace(/sf_证明/g, 'sf_prove')
        const 上岗包 = 我
          ? (我.tags || []).map(String).filter((t) => /^上岗[:：]/.test(t)).map((t) => 旧名归一(t.replace(/^上岗[:：]\s*/, '')))
          : []
        let 筐 = 0
        const 意 = []
        for (const e of 全部) for (const t of (e.tags || []).map(String)) if (t.startsWith('意·')) 意.push({ 实体: String(e.id), 标签: t })
        筐 = 意.length
        // 【2026-12-14 lead8·注意力原则】原来只有一个「筐总计」＝全世界的 意· 总数，新助手会以为
        //   自己面前压着几十条。改成两个数：我筐（只算落到我这个位的）+ 筐总计（全世界，作背景）。
        let 我筐 = -1
        try {
          const bx = await import(new URL('./box.mjs', import.meta.url).href)
          const 域位 = { 验证账: '1', 程序: '2', 壳网: '3', 知识段: '4', 布局: '5', 派活: '7' }
          const 我号 = 我 ? String(我.id).replace(/^子榜[·.]/, '') : ''
          let n = 0
          for (const e of 全部) for (const t of (e.tags || []).map(String)) {
            if (!t.startsWith('意·')) continue
            const m = /^意·[^·]*·[^·]*·([\s\S]*)$/.exec(t)
            const 文 = m ? String(m[1]) : t
            const 箱名 = bx.算箱(文, String(e.id), String(e.type || ''))
            const 位 = 箱名 === '解释器' ? '工位7' : ('工位' + (域位[bx.算域(文, String(e.id), String(e.type || ''))] || '7'))
            if (我号 && 位 === 我号) n += 1
          }
          我筐 = 我号 ? n : -1
        } catch (error) { 我筐 = -1 }
        // 在办
        const now秒 = Math.floor(Date.now() / 1000)
        let 在办 = 0
        for (const e of 全部) for (const t of (e.tags || []).map(String)) {
          const m = /^领[-－]\s*[^:：]+[:：]\s*(\d{6,})/.exec(t)
          if (m && Number(m[1]) > now秒) 在办 += 1
        }
        // 上一代最后交活
        let 末交 = null
        // 【2026-12-14 lead8·"存在感"】壳网以前只在坏掉时才被人想起（wire_lens 崩了很久没人知道）。
        //   上岗第一屏加一行它的实况：闭合差与近期光板数。被看见，才有人发展它。
        const 壳网实况 = (() => {
          try {
            const 库路 = String(process.env.QIYUAN_SHELL_DB || 'D:/bianyiqi/shell_net.db')
            let 知识 = 0
            try {
              const 行 = readFileSync(库路, 'utf8').split(/\r?\n/).filter((s) => s.trim())
              const 数据 = 行[0] && 行[0].startsWith('v3') ? 行.slice(1) : 行
              for (const r of 数据) {
                const 段 = r.split('|')
                if (段.length < 15) continue
                const 内容 = String(段[9] || '').replace(/\u001F/g, '|')
                if (内容.startsWith('@') && !内容.startsWith('@错')) 知识 += 1
              }
            } catch (error) { return null }
            const 实体 = 全部.filter((e) => e && !e.removed).length
            let 光板 = 0
            try {
              const 记 = readFileSync(join(dir, '_触发记录.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean)
                .map((l) => { try { return JSON.parse(l) } catch (e) { return null } })
                .filter((j) => j && j['做'] === '导出壳网' && j.ok === true)
              for (const j of 记.slice(-50)) if (!('节点' in j) && !('跳过' in j)) 光板 += 1
            } catch (error) { 光板 = 0 }
            return { 知识节点: 知识, 世界实体: 实体, 闭合差: 知识 - 实体, 近期光板: 光板 }
          } catch (error) { return null }
        })()
        try {
          const 行 = readFileSync(join(dir, '_工作史.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean)
          for (let i = 行.length - 1; i >= 0 && !末交; i--) {
            // 工作史实际键：ts|动作|实体|片段|编号|助手 —— 交活看「动作=结」，内容在「片段」。
            try {
              const j = JSON.parse(行[i])
              if (j && j['动作'] === '结') {
                末交 = String(j['片段'] || '').slice(0, 60) + (j['编号'] ? '（' + j['编号'] + '）' : '') + (j['助手'] ? ' · ' + j['助手'] : '')
              }
            } catch (error) { /* 坏行跳过 */ }
          }
        } catch (error) { 末交 = null }
        // 【2026-12-14 lead8】闸的账要在上岗第一屏看得见：这一任拦下几条不合格交活/领错实体。
        //   报不出这个数＝规矩没立；写在第三屏没人看得到，等于没记。
        const 拦下 = (() => {
          try {
            const 行们 = readFileSync(join(dir, '_交活拒收.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean)
            const 因 = {}
            for (const l of 行们) {
              try { const j = JSON.parse(l); const k = String((j && j.因) || '?'); 因[k] = (因[k] || 0) + 1 } catch (error) { /* 坏行跳过 */ }
            }
            return { 总: 行们.length, 因 }
          } catch (error) { return { 总: 0, 因: {} } }
        })()
        // 2026-12-20 E155345：世界OS 入口进上岗第一屏——原来只在 wire_ask 里，新助手冷启找不到。
        const 世界OS = (() => {
          const os = 全部.find((x) => x && !x.removed && (String(x.id) === '世界OS·初阶' || (x.tags || []).map(String).includes('世界操作系统')))
          if (!os) return null
          const ots = (os.tags || []).map(String)
          const 标 = (re) => { const t = ots.find((x) => re.test(x)); return t ? t.replace(re, '').trim() : null }
          return {
            实体: String(os.id),
            入口: 标(/^入口[:：]\s*/),
            手册: 标(/^手册[:：]\s*/),
            操作序: 标(/^操作序[:：]\s*/),
            点火: 'sf_os_tick {请求键:"上任-<你的名>-<本轮ISO>"}',
            现态: 'wire_ask {问:"世界OS现在什么状态"}',
          }
        })()
        // 【2026-12-21 工位7·lead16】今日值得看：3 条（新变化/异常/孤岛），只取现成数据（world.deltas / 意 / 拦下 / 壳网实况 / world.list.links），不新写大扫描。
        let 异常缺未 = null
        const 今日值得看 = (() => {
          const 出 = []
          const 已用 = new Set()
          const 加 = (类, 实体, 一句, 看什么, 为什么) => {
            const id = String(实体 || '')
            if (!id || 已用.has(id) || 出.length >= 3) return
            已用.add(id)
            出.push({ 类, 实体: id, 一句: String(一句 || '').slice(0, 100), 看什么: String(看什么 || '').slice(0, 60), 为什么: String(为什么 || '').slice(0, 60), 看: 'wire_source {实体:"' + id + '"}' })
          }
          const 时 = Date.now()
          // ① 新变化：近 24h 的 delta（world.deltas() 现成内存量，wall=真实毫秒）
          try {
            const ds = (typeof world.deltas === 'function' ? world.deltas() : []) || []
            const cut = 时 - 24 * 3600 * 1000
            const 计 = new Map(); const 末 = new Map()
            for (let i = ds.length - 1; i >= 0; i--) {
              const d = ds[i]
              if (!d || Number(d.wall) < cut) break
              if (d.act !== 'add' && d.act !== 'update') continue
              if (d.field === 'version') continue   // version 是提交条，不是内容变动；别把一次改动数成两次
              const id = String(d.id || '')
              if (!id || id === 'plugin-audit') continue
              const 活 = world.get(id)
              if (!活 || 活.removed) continue
              计.set(id, (计.get(id) || 0) + 1)
              if (!末.has(id)) 末.set(id, d)
            }
            const 首 = [...计.entries()].sort((x, y) => y[1] - x[1])[0]
            if (首) {
              const d = 末.get(首[0]) || {}
              const 动 = d.act === 'add' ? '新增' : (d.field ? '改 ' + d.field : '更新')
              加('新变化', 首[0], '近24h 动过 ' + 首[1] + ' 次（最近：' + 动 + '）', '近24h 最活跃的实体', '它刚变过，先看变的是哪一处')
            }
          } catch (error) { /* 拿不到就少给 */ }
          // ② 异常：未处理坏意见 → 拒收 → 壳网闭合差；都没有就如实记 缺[未]
          try {
            const 坏 = 意.filter((x) => /^意·[^·]*·坏·/.test(String(x.标签)))
            if (坏.length) {
              const 文 = String(坏[0].标签).split('·').slice(3).join('·')
              加('异常', 坏[0].实体, '未处理意见里坏 ' + 坏.length + ' 条：' + 文.slice(0, 40), '未处理坏意见', '它可能是入口的堵点')
            } else if (拦下 && Number(拦下.总) > 0) {
              const 因们 = Object.entries(拦下.因 || {}).sort((x, y) => y[1] - x[1]).slice(0, 3).map(([k, v]) => k + ' ' + v).join('、')
              加('异常', 'plugin-audit', '交活拒收累计 ' + 拦下.总 + ' 条（' + 因们 + '）', '交活拒收的原因分布', '拒收多，先看哪类闸卡住')
            } else if (壳网实况 && Number(壳网实况.闭合差) !== 0) {
              加('异常', 位名, '壳网闭合差 ' + 壳网实况.闭合差 + '（知识节点 ' + 壳网实况.知识节点 + ' vs 实体 ' + 壳网实况.世界实体 + '）', '壳网闭合差', '节点和实体对不上，先看缺口')
            } else {
              异常缺未 = '缺[未]：未处理坏意见 0、拒收 0、壳网闭合差 0'
            }
          } catch (error) { 异常缺未 = '缺[未]：异常源读不到' }
          // ③ 孤岛：入链 0 的实体，挑有内容的一个（标签总长最大；跳 app-/assistant）
          try {
            const 入 = new Set()
            for (const e of 全部) for (const l of (e.links || [])) { const to = l && (l.to !== undefined ? l.to : l); if (to) 入.add(String(to)) }
            const 候 = 全部.filter((e) => !入.has(String(e.id)) && !已用.has(String(e.id)) && e.type !== 'assistant' && !String(e.id).startsWith('app-') && !String(e.id).startsWith('assistant-'))
            候.sort((x, y) => (y.tags || []).join('').length - (x.tags || []).join('').length)
            const e = 候[0]
            if (e) {
              const 签 = (e.tags || []).map(String).find((t) => t.length > 8) || (e.tags || [])[0] || ''
              加('孤岛', String(e.id), '入链 0（孤岛）；' + String(签).slice(0, 50), '入链 0 的实体', '它可能是被孤立的好东西，值得接一根线')
            }
          } catch (error) { /* 拿不到就少给 */ }
          return 出
        })()
        return {
          ok: true,
          我是: 位名 || '(未指定工位：传 工位:"7")',
          常驻: 取(/^常驻[:：]\s*/),
          专长: 取(/^专长域[:：]\s*/) || 取(/^专长原文[:：]\s*/),
          筐总计: 筐,
          ...(我筐 >= 0 ? { 我筐 } : { 我筐: null, 我筐说明: '未识别工位：不报0（传 工位 或先 wire_register）' }),
          在办,
          ...(自识 ? { 自识 } : {}),
          上一代最后交活: 末交,
          ...(上岗包.length ? { 上岗包说明: 上岗包 } : {}),
          ...(拦下.总 ? { 拦下 } : {}),
          ...(壳网实况 ? { 壳网: 壳网实况 } : {}),
          ...(世界OS ? { 世界OS } : {}),
          ...(今日值得看.length ? { 今日值得看 } : {}),
          ...(今日值得看.length < 3 ? { 今日值得看说明: '候选不足：只凑到 ' + 今日值得看.length + '/3 条' } : {}),
          ...(异常缺未 ? { 今日值得看缺: 异常缺未 } : {}),
          ...(只读模式 ? { 只读模式: true } : {}),
          ...(只读模式
            ? { 点火: '只读上岗：不改世界（不调 sf_os_tick）；看 OS 现态用 wire_ask {问:"世界OS现在什么状态"}；要动手再点火 sf_os_tick（写）' }
            : { 点火: 'sf_os_tick {请求键:"上任-<你的名>-<本轮ISO>"} —— 上岗第一件事：给 世界OS 的时钟拨一格（幂等，同键不重复）' }),
          接下来读三样: [
            'sf_inbox {工位:"' + (想 || '7') + '"} —— 你面前的筐（旧名 sf_意见箱，已废）',
            'sf_paihua_check —— 口径与可证覆盖，一条命令（旧名 sf_派活自检，已废）',
            'sf_prove {增量:true} —— 哪些程序该重证（只报清单不跑；旧名 sf_证明，已废）',
          ],
          一条规矩: '别读整块工位板：它今天 150+ 标签。要什么就用 sf_start/sf_inbox/sf_paihua_check 取，别整块读。',
          口径: '只读；不重算建议工位（筐总计是全世界的意·，不是只你那个筐的分派结果）。',
        }
      },
    }, {
      // 【2026-12-21 工位7·lead16】体验官模式：不要求产出，只记 看到/卡/脑洞；每日 12 条预算。
      name: 'sf_explore',
      description: '体验官模式：不要求产出，只记三样——看到什么 / 哪步卡了 / 有什么脑洞。无参：看今日预算(12)与最近≤3条；带 看到/卡/脑洞 任一字段：追加一行到 <dir>/_体验账.jsonl。每日 12 条，用满就收尾；无 gate、无字数要求。',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '世界存档目录，默认工作区' },
          看到: { type: 'string', description: '看到什么' },
          卡: { type: 'string', description: '哪步卡了' },
          脑洞: { type: 'string', description: '有什么脑洞' },
          助手: { type: 'string', description: '署名（可选；不给取 _当前作者.json）' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const dir = String(a.dir || '').trim() || host.defaultDir()
        if (!dir) return { ok: false, error: '没有世界目录（传 dir）' }
        const 账路 = join(dir, '_体验账.jsonl')
        const 今 = new Date()
        const 今日 = 今.getFullYear() + '-' + String(今.getMonth() + 1).padStart(2, '0') + '-' + String(今.getDate()).padStart(2, '0')
        const 读账 = () => {
          try {
            return readFileSync(账路, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l) } catch (e) { return null } }).filter(Boolean)
          } catch (error) { return [] }
        }
        const 今日条 = 读账().filter((x) => x && (String(x.日期 || '') === 今日 || String(x.ts || '').slice(0, 10) === 今日))
        const 已记 = 今日条.length
        const 预算 = 12
        const 看到 = String(a['看到'] ?? '').trim()
        const 卡 = String(a['卡'] ?? '').trim()
        const 脑洞 = String(a['脑洞'] ?? '').trim()
        const 要记 = ('看到' in a) || ('卡' in a) || ('脑洞' in a)
        if (!要记) {
          return {
            ok: true, 模式: '体验官', 今日, 预算, 已记, 剩: Math.max(0, 预算 - 已记),
            最近: 今日条.slice(-3).map((x) => ({ ts: x.ts, 助手: x.助手, 看到: x.看到, 卡: x.卡, 脑洞: x.脑洞 })),
            一句: '不要求产出，只记：看到什么 / 哪步卡了 / 有什么脑洞',
          }
        }
        if (!看到 && !卡 && !脑洞) return { ok: false, 模式: '体验官', 今日, 已记, 剩: Math.max(0, 预算 - 已记), error: '看到/卡/脑洞 至少写一个（都不填＝看今日）' }
        if (已记 >= 预算) {
          return { ok: false, 模式: '体验官', 今日, 预算, 已记, 剩: 0, 预算用完: 预算 + '/' + 预算, error: '预算用完（' + 预算 + '/' + 预算 + '）——今天别记了，收尾吧（不要求产出）' }
        }
        let 助手 = String(a['助手'] || '').trim()
        if (!助手) {
          try { const ca = JSON.parse(readFileSync(join(dir, '_当前作者.json'), 'utf8')) || {}; 助手 = String(ca['名'] || ca['作者'] || '').trim() } catch (error) { /* 无当前作者 */ }
        }
        const 行 = { ts: new Date().toISOString(), 日期: 今日, ...(助手 ? { 助手 } : {}), 看到, 卡, 脑洞 }
        try { appendFileSync(账路, JSON.stringify(行) + '\n', 'utf8') } catch (error) {
          return { ok: false, 模式: '体验官', error: '写 _体验账.jsonl 失败：' + String((error && error.message) || error).slice(0, 120) }
        }
        return { ok: true, 模式: '体验官', 今日, 第N条: 已记 + 1, 余: Math.max(0, 预算 - (已记 + 1)) }
      },
    }],
  }
}

export default createFeature
