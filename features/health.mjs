// 子功能：健康检查（sf_health）—— 一条命令报「哪一环坏了」，坏在哪能被点到。
//
// 为什么要有（2026-12-16 工位7 一晚上的血）：
//   「我改好了」和「改动生效了」是两件事。当晚我至少四次以为改了，实际没生效：
//     · 改了 features/prove.mjs 但没 subfeature remove+install，跑的还是旧模块；
//     · 改了 index.js 但没重载 bundle，新逻辑一行没跑；
//     · sf_patch 写了盘，回读判据自己写错，报"改对了"其实没改对；
//     · 备份放在被清目录里，回滚点没了还以为在。
//   原意见 E014740：一条命令报哪一环坏了，判据是「坏在哪能被点到」。
//
// 七环（每环只回一个判定 + 一句依据，不回正文）：
//   ① 世界身份：_世界身份.json 能读、只读标志、写确认模式
//   ② 世界状态：版本 / checksum / 实体数 / 链数（_世界摘要.json 与 world.list() 对不对得上）
//   ③ 插件层：功能·* 实体说的模块文件在不在（缺文件一条条点名）
//   ④ 子功能层：文件在，但有没有被 subfeature 装进宿主（宿主清单由调用方给或从 功能账 推）
//   ⑤ 壳网：闭合差（知识节点−@错 与世界实体）
//   ⑥ 导出：世界版本 vs 上次导出记录，滞后多少
//   ⑦ 回滚点：_tmp\<工位>\backup 里还有几份、最新一份是哪天
//
// 只读。不重载、不修、不写任何文件。
export const needs = ['moduleUrl', 'defaultDir', 'worldFor']

export function createFeature(host) {
  return {
    name: 'health',
    version: 1,
    tools: [{
      name: 'sf_health',
      description: '健康检查（只读）：一条命令报七环哪一环坏了——①世界身份 ②世界状态（摘要与世界对不对得上）③插件层（功能·* 说的模块文件在不在，缺的一条条点名）④子功能层 ⑤壳网闭合差 ⑥导出滞后 ⑦回滚点还剩几份。每环只回判定+一句依据，坏在哪能被点到。用途：改完不知生效没有时跑一次；今晚我四次以为改了实际没生效，全在这七环上。',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '世界目录，默认工作区' },
          工位: { type: 'string', description: '查哪个工位的回滚点，默认 7lead' },
          已装: { type: 'array', items: { type: 'string' }, description: '可选：当前 subfeature 已装的模块名清单。给了才查第④环' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const { readFileSync, readdirSync, existsSync, statSync } = await import('node:fs')
        const { join } = await import('node:path')
        const dir = String(a.dir || '').trim() || host.defaultDir()
        if (!dir) return { ok: false, error: '没有世界目录（传 dir）' }
        const 工位 = String(a['工位'] || '7lead').trim() || '7lead'
        const 读json = (p) => { try { return JSON.parse(readFileSync(p, 'utf8')) } catch (e) { return null } }
        const 环 = {}

        // ① 世界身份
        const 身份 = 读json(join(dir, '_世界身份.json'))
        环['①世界身份'] = 身份
          ? { 判定: 'ok', 依据: '角色=' + (身份['角色'] || '?') + ' 只读=' + String(身份['只读']) + ' 写确认=' + (身份['写确认'] || '?') }
          : { 判定: '坏', 依据: '_世界身份.json 读不到或不是合法 JSON' }

        // ② 世界状态
        const 摘要 = 读json(join(dir, '_世界摘要.json'))
        let world = null
        let 实体数 = null
        let 链数 = null
        let 版本 = null
        try {
          world = host.worldFor(dir, { world: await import(host.moduleUrl('world.mjs')) })
          版本 = world.worldVersion ? world.worldVersion() : null
          const 全 = (world.list() || []).filter((e) => e && !e.removed)
          实体数 = 全.length
          链数 = 全.reduce((n, e) => n + (Array.isArray(e.links) ? e.links.length : 0), 0)
        } catch (error) { world = null }
        if (world && 摘要) {
          // 【2026-12-16 工位7 v9 · 独立评审 judge-health 抓出】v1~v8 这里写的是
          //   `实对 = !Number.isFinite(摘要实体) || 摘要实体 === 实体数`
          //   ⟹ 摘要在磁盘上若是乱码/键名变了，Number() 得 NaN，isFinite 为 false，
          //   于是「解析不出来」被判成「匹配」，报 ok。**这正是本工具要抓的那种假绿。**
          //   改：解析不出来 = 坏（unparseable），单独报，不与「相等」混为一谈。
          const 摘要实体 = Number(摘要['实体'])
          const 摘要版本 = Number(摘要['版本'])
          const 号读得出 = Number.isFinite(摘要实体) && Number.isFinite(摘要版本)
          if (!号读得出) {
            环['②世界状态'] = {
              判定: '坏',
              依据: '_世界摘要.json 解析失败（实体/版本读不出数）——可能是乱码、键名变了或文件坏了；实际 ' + 实体数 + '实体/' + 版本 + '版',
              实体: 实体数, 链: 链数, 版本,
            }
          } else {
            const 实对 = 摘要实体 === 实体数
            const 版对 = 摘要版本 === 版本
            环['②世界状态'] = {
              判定: 实对 && 版对 ? 'ok' : '坏',
              依据: '摘要说 ' + 摘要实体 + '实体/' + 摘要版本 + '版；实际 ' + 实体数 + '实体/' + 版本 + '版'
                + (实对 ? '' : ' ⟹ 实体数不符，摘要过期')
                + (版对 ? '' : ' ⟹ 版本不符，摘要过期'),
              实体: 实体数, 链: 链数, 版本,
            }
          }
        } else {
          环['②世界状态'] = { 判定: '坏', 依据: world ? '_世界摘要.json 读不到' : 'world.mjs 打不开' }
        }

        // ③ 插件层：功能·* 说的模块文件在不在
        // 【2026-12-16 工位7 v5】本模块就在 features/ 里，import.meta.dirname 已是 features 目录。
        //   v1~v4 拼成 join(dirname, 'features') ⟹ 变成 features\features，36 个模块全"不在"。
        //   这就是我今晚第五次「按脑子里的形状写、没打出来看」。回执里带 查的目录 就是为了逼我打出来。
        const FEATURES = __dirname_dir()
        let 缺文件 = []
        let 有功能 = 0
        let 见文件 = new Set()
        if (world) {
          for (const e of (world.list() || [])) {
            if (!e || e.removed) continue
            const id = String(e.id)
            if (!id.startsWith('功能·')) continue
            有功能 += 1
            const tags = (e.tags || []).map(String)
            // 【2026-12-16 工位7 v9 · 评审抓出】v1~v8 只要 id 以 功能· 开头就计入「功能数」，
            //   于是散文标签（如 f2-worldprog 上的「功能·世界内编程（…补）」）也被算成模块条目，
            //   报 42 条而 features/ 只有 40 个 .mjs。改：只有带 `模块:` 标签的才算一条模块；
            //   并在回执里分开报 模块条目数 与 功能实体数，让人一眼看出差在哪。
            const m = tags.find((t) => /^模块[:：]/.test(t))
            if (!m) continue
            const mod = String(m).replace(/^模块[:：]\s*/, '').replace(/.*[\\/]/, '').trim()
            if (!mod) continue
            见文件.add(mod)
            if (!existsSync(join(FEATURES, mod))) 缺文件.push(id + '(' + mod + ')')
          }
        }
        环['③插件层'] = {
          判定: 缺文件.length ? '坏' : 'ok',
          依据: 缺文件.length
            ? 缺文件.length + ' 个功能说的模块文件不在：' + 缺文件.slice(0, 5).join(' / ')
            : '带 模块: 标签的功能共 ' + 见文件.size + ' 个（唯一文件数），说的模块文件都在；功能实体总数 ' + 有功能 + ' 条（含无模块的散文标签）',
          查的目录: FEATURES,
          模块文件数: 见文件.size,
        }

        // ④ 子功能层
        //   【2026-12-16 工位7 v11 · 用户点破】v1~v10 都靠调用方传 已装 清单，而清单是人手写的、会漏。
        //   实际上宿主自己有一本账：~/.dsh/wire-features.json——每个子功能一条，
        //   带 状态(ok/error)、模块、版本、工具、at(装的时间)，连装失败的 error 也记（如 report 工具重名）。
        //   ⟹ 直接读账本，不再问调用方。传了 已装 也忽略，只在回执里说明账本才是准的。
        let 账本 = null
        let 账本路 = ''
        for (const p of [
          String(process.env.DSH_FEATURE_LEDGER || ''),
          'C:\\Users\\88888888\\.dsh\\wire-features.json',
        ]) {
          if (!p) continue
          try { 账本 = 读json(p); 账本路 = p; break } catch (e) { /* 换下一个 */ }
        }
        if (账本) {
          const 条目 = Object.entries(账本).filter(([k]) => !k.startsWith('_'))
          const 好 = 条目.filter(([, v]) => v && v.状态 === 'ok')
          const 错 = 条目.filter(([, v]) => v && v.状态 !== 'ok')
          // 世界标现役但账本里没有的
          let 账本未列 = []
          if (world) {
            for (const e of (world.list() || [])) {
              if (!e || e.removed) continue
              const id = String(e.id)
              if (!id.startsWith('功能·')) continue
              const tags = (e.tags || []).map(String)
              if (!(tags.includes('状态·现役') || tags.includes('功能'))) continue
              const m = tags.find((t) => /^模块[:：]/.test(t))
              if (!m) continue
              const 名 = id.replace(/^功能·/, '')
              if (!账本[名]) 账本未列.push(名)
            }
          }
          环['④子功能层'] = {
            判定: 错.length ? '坏' : (账本未列.length ? '需人判' : 'ok'),
            依据: [
              '账本 ' + 账本路.split('\\').pop() + '：装了 ' + 好.length + ' 个',
              ...(错.length ? ['其中失败 ' + 错.length + ' 个：' + 错.map(([k, v]) => k + '(' + (v.missingKind || v.状态) + ')').join(' / ')] : []),
              ...(账本未列.length ? ['世界标现役但账本里没有：' + 账本未列.slice(0, 8).join(' / ') + ' ⟹ 可能从没装过'] : []),
            ].join('；'),
            账本条数: 条目.length,
            失败: 错.map(([k, v]) => ({ 名: k, 状态: v.状态, 原因: v.detail || v.missingKind || '' })),
            ...(Array.isArray(a['已装']) ? { 说明: '你传的 已装 清单未被采用——账本才是真状态' } : {}),
          }
        } else {
          环['④子功能层'] = { 判定: '未查', 依据: '没给 已装 清单；要看这一环请传 已装:["prove","ablate",…]' }
        }

        // ⑤ 壳网闭合
        //   【2026-12-16 工位7 v7】v1~v6 用「知识节点 − @错 − 世界实体」，恒报差 20~25。
        //   实测 db 里 id 形如 `@section …` `@plugin …` `@note …` `@assistant …`，
        //   它们是壳网侧的节点命名，不是世界实体 id；同一份世界导出成 1627 个节点 vs 1594 个实体，
        //   差的 33 条是壳网按类型额外造的节点（@plugin/@note/@assistant 各若干）。
        //   ⟹ 正确口径不是「数与数相等」，而是「最近一次导出的节点数 与 世界实体数 是否对得上」，
        //     以及「有没有 @错 与 坏行」。这才是能点到具体问题的那种判定。
        const db = String(process.env.QIYUAN_SHELL_DB || 'D:/bianyiqi/shell_net.db')
        let 壳网明细 = null
        let 壳网判定 = '未查'
        let 壳网依据 = '壳网 db 读不到：' + db
        try {
          const t = readFileSync(db, 'utf8')
          const 行s = t.split(/\r?\n/).filter((l) => l.trim())
          let 节点 = 0, 错 = 0, 坏行 = 0, 文件头 = 0
          const 类型 = new Map()
          for (const l of 行s) {
            const c = l.split('|')
            if (c.length !== 15) {
              // 【2026-12-16 工位7 v8】v7 把首行 `v3`（版本号）当成坏行。它是 db 头，不是坏数据。
              if (/^v\d+$/.test(l.trim())) { 文件头 += 1; continue }
              坏行 += 1
              continue
            }
            const id = String(c[9] || '')
            if (!id.startsWith('@')) continue
            节点 += 1
            // 【2026-12-16 工位7 v8】v7 把 `@错 类=…` 当成错误计数。实测这 8 条是**错误分类目录本身**
            //   （类=覆盖旧结论/版本账与正文不符/写纪写成流水/用 wu_run 测落盘/写死本机路径/
            //     报没有不附试过什么/先改后备份/未挂榜派活），它们是资产，不是坏节点。
            //   真正的错＝id 以 @ 开头但后接的不是已知知识类型（section/assistant/plugin/…）。
            const m = /^@([^\s\t]+)/.exec(id)
            const k = m ? m[1] : '?'
            类型.set(k, (类型.get(k) || 0) + 1)
          }
          const 已知类 = new Set(['section', 'assistant', 'plugin', 'note', 'feature', 'stele', 'todo', 'pointer', 'doc', 'chronicle', '路径', '错'])
          错 = [...类型.entries()].filter(([k]) => !已知类.has(k)).reduce((n, [, v]) => n + v, 0)
          壳网明细 = { 十五列行: 行s.filter((l) => l.split('|').length === 15).length, 知识节点: 节点, 错记: 错, 坏行, 文件头, 按类型: [...类型.entries()].sort((x, y) => y[1] - x[1]) }
          // 【2026-12-16 工位7 v9 · 评审抓出】v7~v8 把闭合比较整个删了，只数格式错，于是「⑤壳网 ok」
          //   而 sf_shellnet_check 对同一个 db 报「节点闭合差 25、需要重导」——两个工具互相打脸。
          //   但也不能退回 v1~v6 的算法（知识节点 − @错 − 世界实体），因为壳网 id 是 @section/… 类型命名，
          //   它本来就比世界实体多出 @plugin/@note/@assistant 这些壳网侧自造的节点，那个减法永远差几十。
          //   ⟹ 照 shellnet.mjs 的既有口径：把差值**算出来并报出**，由这一环标「需人判」，
          //     不擅自判 ok，也不假判坏。人看一眼类型分布就知道是不是正常差。
          const 差 = 实体数 == null ? null : (节点 - 错 - 实体数)
          壳网明细.节点减实体 = 差
          壳网明细.说明 = '壳网 id 形如 @section…/@plugin…/@note…，按类型命名而不是按世界实体 id；差值含壳网侧自造节点，不等于错误。'
          if (错 > 0 || 坏行 > 0) { 壳网判定 = '坏'; 壳网依据 = '有未知类型节点 ' + 错 + ' 条、坏行 ' + 坏行 + ' 行' }
          else if (差 !== null && 差 !== 0) { 壳网判定 = '需人判'; 壳网依据 = '格式无错，但知识节点 ' + 节点 + ' 比世界实体 ' + 实体数 + ' 多 ' + 差 + ' 条（壳网按 @类型 命名，正常会多；给类型分布供人核）' }
          else { 壳网判定 = 'ok'; 壳网依据 = '知识节点 ' + 节点 + ' 条（' + [...类型.entries()].map(([k, v]) => k + ' ' + v).join(' / ') + '），无未知类型、无坏行、节点数与实体数相等' }
        } catch (error) { 壳网判定 = '未查' }
        环['⑤壳网'] = { 判定: 壳网判定, 依据: 壳网依据, 明细: 壳网明细 }

        // ⑥ 导出滞后
        let 导出 = null
        try { 导出 = 读json(join('E:\\DeepSeek 工作区', '_tmp', '派生', '导出记录.json')) } catch (e) { 导出 = null }
        if (导出 && 版本 != null) {
          const 差 = 版本 - Number(导出['世界版本'] || 0)
          环['⑥导出'] = {
            判定: 差 > 20 ? '坏' : 'ok',
            依据: '导出记在世界版本 ' + 导出['世界版本'] + '，当前 ' + 版本 + '，滞后 ' + 差 + (差 > 20 ? ' ⟹ 建议重导' : '（正常）'),
          }
        } else {
          环['⑥导出'] = { 判定: '未查', 依据: '导出记录读不到或版本未知' }
        }

        // ⑦ 回滚点
        const 备目录 = join('E:\\DeepSeek 工作区', '_tmp', 工位, 'backup')
        let 回滚点 = null
        try {
          const fs2 = readdirSync(备目录).filter((f) => f.includes('.bak-'))
          回滚点 = fs2.sort().slice(-1)[0] || null
          环['⑦回滚点'] = {
            判定: fs2.length ? 'ok' : '坏',
            依据: fs2.length ? fs2.length + ' 份，最新 ' + 回滚点 + ' @ ' + statSync(join(备目录, 回滚点)).mtime.toISOString().slice(0, 19) : '一份都没有 ⟹ 改坏了回不去',
          }
        } catch (error) {
          环['⑦回滚点'] = { 判定: '坏', 依据: '备份目录不存在：' + 备目录 }
        }

        const 坏 = Object.entries(环).filter(([, v]) => v.判定 === '坏').map(([k]) => k)
        const 未查 = Object.entries(环).filter(([, v]) => v.判定 === '未查').map(([k]) => k)
        const 需人判 = Object.entries(环).filter(([, v]) => v.判定 === '需人判').map(([k]) => k)
        // 【2026-12-16 工位7 v9 · 评审抓出】v1~v8 的总体只区分 坏/ok，而「未查」被写成
        //   「ok（1 环未查）」——一眼扫过去等于全绿。这正是本工具最危险的性质：
        //   假绿与真绿指向同一个方向。改：总体三态并列，未查与需人判都必须显式写出来。
        const 总体 = 坏.length
          ? '坏 ' + 坏.length + ' 环：' + 坏.join(' ')
          : (需人判.length || 未查.length)
            ? '不敢报全绿：' + [
                ...(需人判.length ? ['需人判 ' + 需人判.length + '（' + 需人判.join(' ') + '）'] : []),
                ...(未查.length ? ['未查 ' + 未查.length + '（' + 未查.join(' ') + '）'] : []),
              ].join(' · ')
            : '全绿：七环都验过'
        return {
          ok: true, dir, 工位,
          总体,
          环,
          怎么修: [
            ...(坏.some((k) => k.includes('②')) ? ['摘要过期：跑一次世界重算（或任意写操作会触发重算）'] : []),
            ...(坏.some((k) => k.includes('③')) ? ['模块文件缺：features/ 下补那份 .mjs，或把功能·* 的状态改成已卸'] : []),
            ...(坏.some((k) => k.includes('④')) ? ['宿主没装：subfeature {act:"install", 模块:"<名>.mjs", 名:"<名>"}'] : []),
            ...(坏.some((k) => k.includes('⑤')) ? ['壳网不闭合：重导壳网'] : []),
            ...(坏.some((k) => k.includes('⑥')) ? ['导出滞后 >20：重导'] : []),
            ...(坏.some((k) => k.includes('⑦')) ? ['没有回滚点：改前先 sf_rollback {文件:"…"}'] : []),
          ],
          口径: '只读。七环各回一个判定（ok/坏/未查）与一句依据；坏在哪点到功能名或文件名。不重载、不修、不写盘。',
        }
      },
    }],
  }
}

// features/ 的绝对路径
// 【2026-12-16 工位7 v2 修复】v1 用 URL 拼，subfeature 装载时 moduleUrl 带 ?t= 查询串，
//   new URL('.', import.meta.url).pathname 在那种情况下拿到的目录被判成空 → 路径拼成 /audit.mjs。
//   Node v24 有原生 import.meta.dirname，直接用它，不再自己拼。
function __dirname_dir() {
  try {
    if (import.meta.dirname) return String(import.meta.dirname)
    const u = new URL('./', import.meta.url)
    let p = decodeURIComponent(u.pathname)
    if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1)
    return p.replace(/\//g, '\\').replace(/\\$/, '')
  } catch (error) { return '' }
}

export default createFeature
