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
//   ⑦ 回滚点：插件私有 runtime 的 backups/<工位> 里还有几份、最新一份是哪天
//
// 只读。不重载、不修、不写任何文件。
export const needs = ['moduleUrl', 'defaultDir', 'worldFor']
import { runtimeRootFor } from '../wire/runtime-paths.mjs'

export function createFeature(host) {
  return {
    name: 'health',
    version: 1,
    tools: [{
      name: 'sf_health',
      description: '健康检查（只读）：一条命令报八环哪一环坏了——①世界身份 ②世界状态（摘要与世界对不对得上）③插件层（功能·* 说的模块文件在不在，缺的一条条点名）④子功能层 ⑤壳网闭合差 ⑥导出滞后 ⑦回滚点还剩几份 ⑧存储保真（body_hash 实体↔_blobs 存在且重算 sha256 一致、文档根节数对得上、孤儿 blob 数）。每环只回判定+一句依据，坏在哪能被点到。用途：改完不知生效没有时跑一次；今晚我四次以为改了实际没生效，全在这八环上。',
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
          // 状态 missing = 已卸（subfeature remove 写的就是它）——不是失败。
          //   2026-12-20 E391145 一次卸 44 个子功能后，旧判据把 41 个已卸算「失败」⟹ ④ 假红。
          //   失败只认 error（install/restore 失败）与状态不明；missing 单列。
          const 已卸 = 条目.filter(([, v]) => v && v.状态 === 'missing')
          const 错 = 条目.filter(([, v]) => v && v.状态 !== 'ok' && v.状态 !== 'missing')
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
              ...(已卸.length ? ['已卸 ' + 已卸.length + ' 个（missing，正常，不算失败）'] : []),
              ...(错.length ? ['其中失败 ' + 错.length + ' 个：' + 错.slice(0, 5).map(([k, v]) => k + '(' + (v.missingKind || v.状态) + ')').join(' / ') + (错.length > 5 ? ' …+' + (错.length - 5) : '')] : []),
              ...(账本未列.length ? ['世界标现役但账本里没有：' + 账本未列.slice(0, 8).join(' / ') + ' ⟹ 可能从没装过'] : []),
            ].join('；'),
            账本条数: 条目.length, 已卸数: 已卸.length,
            失败: 错.slice(0, 5).map(([k, v]) => ({ 名: k, 状态: v.状态, 原因: v.detail || v.missingKind || '' })), 失败数: 错.length, ...(错.length > 5 ? { 失败截: '只列前 5 个，全部在 wire-features.json' } : {}),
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
        // 2026-12-20 E726965/E901013/E186931：⑤壳网改为调 shellnet.mjs 同一份 读壳网库+判壳网 ——
        //   不再 health 一套（多算 2 条 → 需人判）、shellnet 一套（差 1 → 要重导）。
        const db = String(process.env.QIYUAN_SHELL_DB || 'D:/bianyiqi/shell_net.db')
        let 壳网明细 = null
        let 壳网判定 = '未查'
        let 壳网依据 = '壳网 db 读不到：' + db
        try {
          const 壳网模块 = await import(new URL('./shellnet.mjs', import.meta.url).href)
          if (实体数 == null) {
            壳网判定 = '未查'
            壳网依据 = '世界实体数读不到，无法对壳网闭合'
          } else {
            const 库 = 壳网模块.读壳网库(db)
            if (!库.存在) {
              壳网判定 = '未查'
              壳网依据 = '壳网 db 不存在：' + db
            } else {
              // 2026-12-21：⑤ 也带上上次导出版本（原先传 null → 版本差 null → 明细「需要重导」恒 true，和 ⑥ 打架）
              let 导出版本0 = null
              try { const 记0 = 读json(join(runtimeRootFor(dir), '派生', '导出记录.json')); 导出版本0 = 记0 && Number.isFinite(Number(记0['世界版本'])) ? Number(记0['世界版本']) : null } catch (error) { 导出版本0 = null }
              const 判 = 壳网模块.判壳网(库, 实体数, 版本, 导出版本0)
              壳网明细 = {
                十五列行: (库.列数分布[15] || 0), 知识节点: 库.知识节点, 错记: 库.错记, 知识非错: 判.知识非错,
                残留: 库.残留, 自建: 库.自建, 坏行: 库.坏行, BOM首行: 库.BOM首行, 文件头: 库.头,
                节点减实体: 判.差, 节点闭合: 判.节点闭合, 闭合依据: 判.闭合依据, 格式统一: 判.格式统一, 需要重导: 判.需重导,
              }
              if (判.真错) {
                壳网判定 = '坏'
                壳网依据 = '与 sf_shellnet_check 同口径：' + 判.节点闭合 + '；'
                  + (判.格式统一 ? '格式统一' : ('格式不统一（残留 ' + 库.残留 + '、坏行 ' + 库.坏行 + '、BOM ' + 库.BOM首行 + '）'))
                  + ' → 需要重导 ' + (判.需重导 ? '要' : '不要')
              } else {
                壳网判定 = 'ok'
                壳网依据 = '与 sf_shellnet_check 同口径：' + 判.闭合依据 + '；格式统一'
              }
            }
          }
        } catch (error) { 壳网判定 = '未查'; 壳网依据 = '读壳网出错：' + String((error && error.message) || error) }
        环['⑤壳网'] = { 判定: 壳网判定, 依据: 壳网依据, 明细: 壳网明细 }

        // ⑥ 导出滞后
        let 导出 = null
        try { 导出 = 读json(join(runtimeRootFor(dir), '派生', '导出记录.json')) } catch (e) { 导出 = null }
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
        const 备目录 = join(runtimeRootFor(dir), 'backups', 工位)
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

        // ⑧ 存储保真（2026-12-21 存储改造）：body_hash ↔ _blobs 存在 + 读时重算 sha256 一致 + 文档根节数
        try {
          const { createHash } = await import('node:crypto')
          const blobDir = join(__dirname_dir(), '..', 'wire', 'worlds', '_blobs')
          const 全活 = world ? (world.list() || []).filter((e) => e && !e.removed) : []
          const 带正文 = 全活.filter((e) => e.body_hash)
          let 缺 = 0, 不符 = 0, 存在 = 0
          const 参考 = new Set()
          const 坏样 = []
          for (const e of 带正文) {
            const h = String(e.body_hash)
            参考.add(h)
            const p = join(blobDir, h + '.txt')
            if (!existsSync(p)) { 缺++; if (坏样.length < 5) 坏样.push('缺:' + e.id); continue }
            存在++
            try {
              const got = createHash('sha256').update(readFileSync(p)).digest('hex')
              if (got !== h) { 不符++; if (坏样.length < 5) 坏样.push('不符:' + e.id) }
            } catch (error) { 不符++; if (坏样.length < 5) 坏样.push('读不出:' + e.id) }
          }
          let 孤儿 = 0
          try {
            if (existsSync(blobDir)) for (const f of readdirSync(blobDir)) {
              if (!f.endsWith('.txt')) continue
              const h = f.slice(0, -4)
              if (!参考.has(h)) 孤儿++
            }
          } catch (error) { /* 孤儿数算不出不挡主判 */ }
          const 文档根 = 全活.filter((e) => (e.tags || []).map(String).includes('文档根'))
          const 按id = new Map(全活.map((e) => [String(e.id), e]))
          const 节数不符 = []
          for (const r of 文档根) {
            const t = (r.tags || []).map(String).find((x) => x.startsWith('节数:'))
            if (!t) continue
            const n = Number(t.slice(3))
            if (!Number.isFinite(n)) continue
            // 【2026-12-21 多文档】每篇文档根只比它自己 contains 子树里的带正文节点数（含根自己），不再跟全世界总数比
            let cnt = 0
            const seen = new Set()
            const stack = [String(r.id)]
            while (stack.length) {
              const id = stack.pop()
              if (seen.has(id)) continue
              seen.add(id)
              const e = 按id.get(id)
              if (!e) continue
              if (e.body_hash) cnt++
              for (const l of (e.links || [])) if (String(l.kind) === 'contains') stack.push(String(l.to ?? l[0]))
            }
            if (cnt !== n) 节数不符.push(String(r.id) + ':' + n + '≠' + cnt)
          }
          const 坏判 = 缺 > 0 || 不符 > 0 || 节数不符.length > 0
          环['⑧存储保真'] = {
            判定: 坏判 ? '坏' : 'ok',
            依据: '带正文实体 ' + 带正文.length + ' · blob 存在 ' + 存在 + ' · 重算一致 ' + (存在 - 不符) + ' · 缺 ' + 缺 + ' · 校验不符 ' + 不符 + ' · 孤儿 ' + 孤儿
              + (节数不符.length ? ' · 节数不符 ' + 节数不符.join('，') : ''),
            ...(坏样.length ? { 样本: 坏样 } : {}),
          }
        } catch (error) {
          环['⑧存储保真'] = { 判定: '未查', 依据: '存储保真检查出错：' + String((error && error.message) || error) }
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
            : '全绿：八环都验过'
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
            ...(坏.some((k) => k.includes('⑧')) ? ['存储保真坏：缺/损坏的 blob 从备份恢复或重导该文档；孤儿 blob 先确认无引用再清'] : []),
          ],
          口径: '只读。八环各回一个判定（ok/坏/未查）与一句依据；坏在哪点到功能名或文件名。不重载、不修、不写盘。',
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
