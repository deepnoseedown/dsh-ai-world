// 子功能：局部替换（sf_patch）—— 改一行，不动整份文件。
//
// 为什么要有：2026-12-16 本任整晚改插件，全靠系统 edit/write。系统 edit 的两个老毛病：
//   ① 改完没有回读，写没写进去、写了几处，全靠人再看一遍；
//   ② 整份 write 一次写错就全毁（本任今晚真撞过：切 prove.mjs 切错边界，文件从 15819B 变 14807B，
//      靠备份才救回来）。助手日常工具箱 33 件里也没有局部替换——只有整份写与追加。
//
// 本工具做三件，缺一不可：
//   ① 唯一匹配：old_string 必须在文件里恰好出现 1 次，0 次或多于 1 次一律拒绝（不猜、不 replaceAll）。
//   ② 先备份：写到插件私有 runtime\backups\<工位>\<文件名>.bak-<时间戳>，大小不符直接抛错。
//   ③ 改完回读：重新读文件，核对 old 已消失、new 已出现，并比对文件长度变化是否等于预期差值。
//
// 契约：会写盘。仅在 确认:true 时才真写；不给确认只做 ①②③ 的试算并回执（默认安全）。
export const needs = ['defaultDir', 'loadedHash', 'afterPatch']
import { runtimeRootFor } from '../wire/runtime-paths.mjs'

export function createFeature(host) {
  return {
    name: 'patch',
    version: 1,
    tools: [{
      name: 'sf_patch',
      description: '局部替换（改一行不动整份）：old_string 必须在文件里恰好出现 1 次，0 次或多于 1 次一律拒绝；写前自动备份到插件私有 runtime\\backups\\<工位>\\；写后回读核对 old 已消失、new 已出现、长度差等于预期。默认只试算不写盘，确认:true 才真写。用途：替代系统 edit 的无回读与 write 的整份覆盖。',
      parameters: {
        type: 'object',
        properties: {
          文件: { type: 'string', description: '要改的文件绝对路径' },
          old_string: { type: 'string', description: '要被替换的原文（必须在文件里恰好出现 1 次）' },
          new_string: { type: 'string', description: '替换成什么（可以为空串＝删除）' },
          工位: { type: 'string', description: '备份落插件私有 runtime\\backups\\<工位>\\，默认 7lead' },
          确认: { type: 'boolean', description: 'true = 真写盘。不给只试算（默认安全）' },
        },
        required: ['文件', 'old_string'],
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const { readFileSync, writeFileSync, copyFileSync, mkdirSync, existsSync, statSync } = await import('node:fs')
        const { dirname, basename, join } = await import('node:path')
        const 文件 = String(a['文件'] || '').trim()
        const oldS = String(a.old_string == null ? '' : a.old_string)
        const newS = String(a.new_string == null ? '' : a.new_string)
        const 工位 = String(a['工位'] || '7lead').trim() || '7lead'
        const 确认 = a['确认'] === true
        if (!文件) return { ok: false, error: '缺 文件' }
        if (!oldS) return { ok: false, error: '缺 old_string（不许空替换）' }
        if (oldS === newS) return { ok: false, error: 'old 与 new 相同，无需替换' }
        if (!existsSync(文件)) return { ok: false, error: '文件不存在：' + 文件 }

        let 原 = ''
        let 有BOM = false
        try { 原 = readFileSync(文件, 'utf8') } catch (error) {
          return { ok: false, error: '读不到（编码?）：' + ((error && error.message) || String(error)) }
        }
        // 【2026-12-16 工位7 · BOM 处理】Node 的 readFileSync(f,'utf8') **不剥 BOM**，
        //   会把 \uFEFF 当成正文第一个字符留在字符串里。两个后果：
        //   ① 若要替换的是文件开头（如 package.json 的 `{`），old_string 匹配不上或带进去了；
        //   ② 写回时 BOM 原样带着走——package.json 带 BOM 会让 npm publish 直接解析失败（本项目实测）。
        //   ⟹ 读时剥掉并记下来，写时**原样恢复**：本没有 BOM 的文件不会被我们加上，
        //     本来就带 BOM 的文件也不会被我们悄悄抹掉（那同样是改动别人的东西）。
        if (原.charCodeAt(0) === 0xFEFF) { 有BOM = true; 原 = 原.slice(1) }
        // ① 唯一匹配
        let 次 = 0
        let at = -1
        for (let i = 原.indexOf(oldS); i !== -1; i = 原.indexOf(oldS, i + 1)) { 次 += 1; if (at < 0) at = i }
        if (次 === 0) return { ok: false, 匹配次数: 0, error: 'old_string 在文件里出现 0 次——没改（不猜近似匹配）' }
        if (次 > 1) {
          // 给出前两次出现位置的行号，让人自己加长锚串
          const 行号 = (pos) => 原.slice(0, pos).split('\n').length
          const 第二 = 原.indexOf(oldS, at + 1)
          return {
            ok: false, 匹配次数: 次,
            error: 'old_string 出现 ' + 次 + ' 次，拒绝替换（不 replaceAll）。前两次在第 ' + 行号(at) + ' 行与第 ' + 行号(第二) + ' 行——把锚串加长到只匹配一处再试',
          }
        }
        const 新 = 原.slice(0, at) + newS + 原.slice(at + oldS.length)
        const 预期差 = newS.length - oldS.length
        const 行号at = 原.slice(0, at).split('\n').length

        if (!确认) {
          return {
            ok: true, 试算: true, 文件, 匹配次数: 1, 命中行: 行号at,
            长度: { 前: 原.length, 后: 新.length, 差: 预期差 },
            原文前3行: 原.split('\n').slice(Math.max(0, 行号at - 2), 行号at + 1).map((s) => s.slice(0, 100)),
            提示: '这是试算，一个字节没写。确认:true 才真写（会先备份到插件私有 runtime\\backups\\' + 工位 + '\\）',
          }
        }

        // ② 先备份
        const 备份目录 = join(runtimeRootFor(host.defaultDir()), 'backups', 工位)
        try { mkdirSync(备份目录, { recursive: true }) } catch (error) { /* 已存在 */ }
        const ts = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
        const 备份 = join(备份目录, basename(文件) + '.bak-' + ts)
        try { copyFileSync(文件, 备份) } catch (error) {
          return { ok: false, error: '备份失败，拒绝写入：' + ((error && error.message) || String(error)) }
        }
        const 原大小 = statSync(文件).size
        const 备大小 = statSync(备份).size
        if (原大小 !== 备大小) {
          return { ok: false, error: '备份大小不符（源 ' + 原大小 + ' / 备份 ' + 备大小 + '），拒绝写入', 备份 }
        }

        // 写（BOM 原样恢复：原来有就写回，原来没有就不加）
        try { writeFileSync(文件, (有BOM ? '\uFEFF' : '') + 新, 'utf8') } catch (error) {
          return { ok: false, error: '写盘失败：' + ((error && error.message) || String(error)), 备份 }
        }

        // ③ 改完回读
        //   【2026-12-16 工位7】v1 判据错：查「回内容里还有没有 oldS」。
        //   当 newS 以 oldS 打头（如把「// 注释」改成「// 注释（补一句）」）时，
        //   oldS 必然仍出现在 newS 里 ⟹ 永远误报「old还在」，明明改对了也报失败（本任实测撞到）。
        //   改判据：直接和「预期内容 新」逐字节比。等价、更强、且不受包含关系影响。
        let 回 = ''
        try { 回 = readFileSync(文件, 'utf8') } catch (error) {
          return { ok: false, error: '写后回读失败（文件可能已损坏）', 备份 }
        }
        // 回读同样剥 BOM 再比：不剥的话，文件本来带 BOM 时「回」会比「新」多一个字符，永远报不一致。
        if (回.charCodeAt(0) === 0xFEFF) 回 = 回.slice(1)
        const 与预期相同 = 回 === 新
        const 实差 = 回.length - 原.length
        const 改对了 = 与预期相同 && 实差 === 预期差
        // 【2026-12-21 工位7·lead16·核心工程3】改后自证：磁盘哈希 vs 已加载模块哈希。
        //   插件加载 features/*.mjs（及 index.js）时记过 sha256（host.loadedHash）；这里写完拿盘上哈希比。
        //   不等 ⇒ 内存里跑的仍是加载时那版 → 需重载:true（要 reload 才生效）。
        let 自证 = {}
        try {
          const { createHash } = await import('node:crypto')
          const 盘 = createHash('sha256').update(readFileSync(文件)).digest('hex')
          自证.磁盘哈希 = 盘
          const 载 = (typeof host.loadedHash === 'function') ? host.loadedHash(文件) : null
          if (载 && 载.sha256) {
            自证.已加载哈希 = 载.sha256
            自证.需重载 = 盘 !== 载.sha256
            if (自证.需重载) 自证.重载说明 = '磁盘哈希 ≠ 已加载哈希：内存里跑的还是加载时那版，要 reload 才生效'
          }
        } catch (error) { 自证.哈希自证失败 = String((error && error.message) || error).slice(0, 160) }
        // (b) 改的是 features/gaps.mjs 或 blindspot.mjs → 自动跑 2 条反例（该豁免的仍豁免 / 真缺口仍报）
        let 回归 = null
        try {
          if (改对了 && typeof host.afterPatch === 'function') {
            const g = await host.afterPatch(文件)
            if (g) 回归 = g
          }
        } catch (error) {
          回归 = { 回归: '反例', 通过: 0, 反例: ['回归调用失败：' + String((error && error.message) || error).slice(0, 120)] }
        }
        return {
          ok: 改对了, 文件, 命中行: 行号at, 备份,
          长度: { 前: 原.length, 后: 回.length, 差: 实差, 预期差 },
          回读: { 与预期逐字节相同: 与预期相同 },
          ...自证,
          ...(回归 ? { 回归: 回归.回归, 回归明细: 回归 } : {}),
          判: 改对了
            ? '改对了：回读内容与预期逐字节相同'
            : '回读不符——用备份回滚，别在这份上继续改',
          回滚: 'Copy-Item "' + 备份 + '" "' + 文件 + '" -Force',
          口径: '唯一匹配；先备份后写；写后与预期内容逐字节比对；自证=磁盘 sha256 vs 已加载哈希（features/*.mjs/index.js，插件加载时记）。不给 确认:true 只试算不写盘。',
        }
      },
    }],
  }
}

export default createFeature
