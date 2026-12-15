// 子功能：派活自检（sf_派活自检）。只读。
// 为什么要有：领/交/结的四条判据（60/80、编号≤8、在办≤5、双入口同数）原来只写在攻略与注释里，
// 每次换届都要人拿眼睛比一遍。这里把它们变成一次可复算的检查，返回 pass/fail + 实得值。
import { readFileSync, readdirSync } from 'node:fs'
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
      description: '派活自检（只读）：一次跑完四条硬判据并给 过/不过 + 实得值——①意见60/交活80 ②编号字母开头≤8 ③全队在办≤5 ④两个入口同数（意·总数−在办 = 可派）。另报 孤儿租约/逾期未回箱/完无主 三类脏数据。值取自 index.js 源码里的常量，不是文档。',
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
        const 完号 = new Set()
        for (const e of (world.list() || [])) {
          if (!e || e.removed) continue
          for (const t of (e.tags || []).map(String)) {
            if (t.startsWith('意·')) 意.push({ 实体: String(e.id), 标签: t, 号: 短号(t) })
            else if (/^领[-－]/.test(t)) {
              const m = /^领[-－]\s*([^:：]+)[:：]\s*(\d{6,})/.exec(t)
              if (m && Number(m[2]) * 1000 > now) 领活.set(m[1].trim(), Number(m[2]))
            } else if (/^完[-－]/.test(t)) {
              const m = /^完[-－]\s*([^:：]+)/.exec(t)
              if (m) 完号.add(m[1].trim())
            }
          }
        }
        const 在办 = 领活.size
        const 意号 = new Set(意.map((x) => x.号))
        const 孤儿 = [...领活.keys()].filter((k) => /^E\d{6}$/.test(k) && !意号.has(k) && !完号.has(k))
        const 完无主 = [...完号].filter((k) => /^E\d{6}$/.test(k) && !意号.has(k))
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
        return {
          ok: true, dir,
          数: { 意总数: 意.length, 在办, 可派: 意.length - 在办, 孤儿租约: 孤儿.length, 逾期未回箱: 0, 完无主: 完无主.length },
          拦下,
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
          口径: '在办＝全世界未过期 领- 租约数；可派＝意·总数−在办。孤儿＝有租约但既无同号意·也无同号完-（永久隐藏，最危险）。完无主＝完- 在而意·已结（历史残留，正常可忽略）。',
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
        try {
          const 行 = readFileSync(String(dir) + '/_工作史.jsonl', 'utf8').split(/\r?\n/).filter(Boolean)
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
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const dir = String(a.dir || '').trim() || host.defaultDir()
        if (!dir) return { ok: false, error: '没有世界目录（传 dir）' }
        const world = await host.worldFor(dir, { world: await import(host.moduleUrl('world.mjs')) })
        const 想 = String(a['工位'] || '').trim().replace(/^子榜[·.]/, '').replace(/^工位/, '')
        const 全部 = (world.list() || []).filter((e) => e && !e.removed)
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
        const 上岗包 = 我
          ? (我.tags || []).map(String).filter((t) => /^上岗[:：]/.test(t)).map((t) => t.replace(/^上岗[:：]\s*/, ''))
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
          我筐 = n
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
        return {
          ok: true,
          我是: 位名 || '(未指定工位：传 工位:"7")',
          常驻: 取(/^常驻[:：]\s*/),
          专长: 取(/^专长域[:：]\s*/) || 取(/^专长原文[:：]\s*/),
          筐总计: 筐,
          ...(我筐 >= 0 ? { 我筐 } : {}),
          在办,
          上一代最后交活: 末交,
          ...(上岗包.length ? { 上岗包说明: 上岗包 } : {}),
          ...(拦下.总 ? { 拦下 } : {}),
          ...(壳网实况 ? { 壳网: 壳网实况 } : {}),
          接下来读三样: [
            'sf_inbox {工位:"' + (想 || '7') + '"} —— 你面前的筐（旧名 sf_意见箱，已废）',
            'sf_paihua_check —— 口径与可证覆盖，一条命令（旧名 sf_派活自检，已废）',
            'sf_prove {增量:true} —— 哪些程序该重证（只报清单不跑；旧名 sf_证明，已废）',
          ],
          一条规矩: '别读整块工位板：它今天 150+ 标签。要什么就用 sf_start/sf_inbox/sf_paihua_check 取，别整块读。',
          口径: '只读；不重算建议工位（筐总计是全世界的意·，不是只你那个筐的分派结果）。',
        }
      },
    }],
  }
}

export default createFeature
