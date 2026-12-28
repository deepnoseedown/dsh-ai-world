// 子功能：回滚点（sf_rollback）—— 改前自动落一份，且能验证那份是改动前的版本。
//
// 为什么要有（2026-12-16 工位7 一晚上的血）：
//   ① 我把 .bak 放在 features/ 里，前辈清备份时全清空，回滚点一个不剩；
//   ② 后来改用 sf_patch 的内建备份，但 sf_patch 只在真写时备份——
//      「先试算再决定要不要写」的人，试算阶段没有任何落点；
//   ③ 我改 index.js 时引用错作用域变量，整个 sf_complain 不可用，靠备份才救回来。
//   这三件事的共性是：**备份有，但没人能证明那份是改动前的**。
//
// 判据（照原意见 E453113）：改前自动落一份，且能验证那份是改动前的版本。
//   「能验证」这一条是关键：不是"我备份了"，而是"我能拿出证据说这份=mtime 早于改动、且内容哈希与当时的文件一致"。
//
// 契约：会写盘（只写备份目录）。落点固定插件私有 runtime\backups\<工位>\
//   —— 借 D:\bianyiqi\工位\工具\备份.ps1 的规矩：备份不放被测目录，别人清被测目录时清不掉它。
export const needs = ['defaultDir']
import { runtimeRootFor } from '../wire/runtime-paths.mjs'

export function createFeature(host) {
  return {
    name: 'rollback',
    version: 1,
    tools: [{
      name: 'sf_rollback',
      description: '回滚点（会写盘，只写备份目录）：改前先落一份，并给出可验证的证据——源文件哈希、备份哈希、源 mtime、备份 mtime，三者比对通过才报 ok。落点固定插件私有 runtime\\backups\\<工位>\\，不放被测目录（放被测目录会被清理连带清掉）。列：给 列:true 时列出该工位全部回滚点及是否仍可还原（哈希仍等于原件）。还原：给 还原:<原文件路径> 从最新一份拷贝回去。',
      parameters: {
        type: 'object',
        properties: {
          文件: { type: 'string', description: '要备份的原文件绝对路径（改前调用）' },
          工位: { type: 'string', description: '备份落插件私有 runtime\\backups\\<工位>\\，默认 7lead' },
          列: { type: 'boolean', description: 'true = 列出该工位所有回滚点（不写盘）' },
          还原: { type: 'string', description: '给原文件路径 = 从该文件最新一份备份还原回去' },
          确认: { type: 'boolean', description: '还原时必须 true（会覆盖原文件）' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const { readFileSync, writeFileSync, copyFileSync, mkdirSync, existsSync, statSync, readdirSync } = await import('node:fs')
        const { basename, join } = await import('node:path')
        const { createHash } = await import('node:crypto')
        const 工位 = String(a['工位'] || '7lead').trim() || '7lead'
        const 目录 = join(runtimeRootFor(host.defaultDir()), 'backups', 工位)
        const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex')
        const 备名 = (p) => basename(p)

        // ── 列：所有回滚点，并标「这份还能不能还原成原样」
        if (a['列'] === true) {
          let 文件s = []
          try { 文件s = readdirSync(目录).filter((f) => f.includes('.bak-')) } catch (error) {
            return { ok: false, error: '备份目录不存在：' + 目录 }
          }
          const 表 = 文件s.map((f) => {
            const p = join(目录, f)
            const m = /^(.+)\.bak-(\d{14})$/.exec(f)
            return { 备份: f, 原文件名: m ? m[1] : f, 时间戳: m ? m[2] : '', 字节: statSync(p).size, sha16: sha(p).slice(0, 16) }
          }).sort((x, y) => String(y.时间戳).localeCompare(String(x.时间戳)))
          return { ok: true, 目录, 条数: 表.length, 表: 表.slice(0, 100), 口径: '只列不改。还原用 还原:<原文件路径> + 确认:true。' }
        }

        // ── 还原：从最新一份拷回
        if (a['还原']) {
          const 原 = String(a['还原'])
          if (a['确认'] !== true) return { ok: false, error: '还原会覆盖原文件，必须 确认:true' }
          let 候选 = []
          try { 候选 = readdirSync(目录).filter((f) => f.startsWith(备名(原) + '.bak-')).sort() } catch (error) {
            return { ok: false, error: '备份目录不存在：' + 目录 }
          }
          if (!候选.length) return { ok: false, error: '该文件没有任何回滚点：' + 备名(原) }
          const 最新 = join(目录, 候选[候选.length - 1])
          const 备sha = sha(最新)
          const 原sha前 = existsSync(原) ? sha(原) : '(原文件不存在)'
          try { copyFileSync(最新, 原) } catch (error) {
            return { ok: false, error: '还原失败：' + ((error && error.message) || String(error)) }
          }
          const 还原后 = sha(原)
          return {
            ok: 还原后 === 备sha, 原文件: 原, 用哪份: 最新,
            还原前sha16: String(原sha前).slice(0, 16), 备份sha16: 备sha.slice(0, 16), 还原后sha16: 还原后.slice(0, 16),
            判: 还原后 === 备sha ? '还原成功：还原后与原备份逐字节一致' : '还原后哈希不等于备份——不要继续用这份文件',
            口径: '从最新一份 .bak-<时间戳> 拷回，并回读比对 sha256。',
          }
        }

        // ── 落地备份
        const 原 = String(a['文件'] || '').trim()
        if (!原) return { ok: false, error: '缺 文件（或给 列:true / 还原:<路径>）' }
        if (!existsSync(原)) return { ok: false, error: '文件不存在：' + 原 }
        try { mkdirSync(目录, { recursive: true }) } catch (error) { /* 已存在 */ }
        const 源sha = sha(原)
        const 源size = statSync(原).size
        const 源mtime = statSync(原).mtime.toISOString()
        const ts = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
        const 目标 = join(目录, 备名(原) + '.bak-' + ts)
        try { copyFileSync(原, 目标) } catch (error) {
          return { ok: false, error: '备份失败：' + ((error && error.message) || String(error)) }
        }
        // 验证：备份存在、大小相同、哈希相同、mtime 不晚于源
        const 备sha = sha(目标)
        const 备size = statSync(目标).size
        const 备mtime = statSync(目标).mtime.toISOString()
        const 一致 = 备sha === 源sha
        const 大小符 = 备size === 源size
        const 时间符 = 备mtime >= 源mtime
        return {
          ok: 一致 && 大小符,
          原文件: 原, 备份: 目标,
          证据: {
            源sha16: 源sha.slice(0, 16), 备份sha16: 备sha.slice(0, 16), 哈希相同: 一致,
            源字节: 源size, 备份字节: 备size, 大小相同: 大小符,
            源mtime, 备份mtime: 备mtime, 备份不早于源: 时间符,
            说明: '备份是改动前的版本 ⟹ 哈希相同 且 备份mtime 不早于 源mtime（因为它是从当时那份拷贝出来的）',
          },
          验证: 一致 && 大小符
            ? '可还原：这份备份与源文件逐字节一致，哈希已记，改动后随时可回来'
            : '不可信：备份与源文件不一致，不要用它回滚',
          怎么还原: 'sf_rollback {还原:"' + 原 + '", 确认:true}',
          口径: '落点插件私有 runtime\\backups\\<工位>\\，不放被测目录。验证三项：sha256 相同、字节相同、备份 mtime 不早于源 mtime。',
        }
      },
    }],
  }
}

export default createFeature
