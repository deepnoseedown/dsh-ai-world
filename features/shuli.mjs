// 整理 —— 把「回望整合思维」的七步里机器能做的那三步做掉：铺 / 看重复 / 看指向
//
// 为什么要有（2026-12-15 工位7，用户的话）：
//   「我这个体系的知识这么全，为什么每个新手 AI 进来上岗的时候只能看一点点？」
//   实测答案：知识大陆 111 个 md、744KB；做过「理解路径」的只有 1 份。
//   方法本身写在 回望整合思维.md 里，19 行、七步，但那是给人读的——
//   每一份 md 都要人肉重走一遍七步，于是 110 份永远不会有人做。
//   ⟹ 把七步里能机械化的前三步做成工具，人只做剩下四步（接口/共同根/合/停）。
//
// 哪三步能机械化（不猜、只数）：
//   一 铺     ：把 md 按标题切成节，一节一行，给行号区间。**一条不删。**
//   二 看重复 ：节与节之间比「实质内容」的相似度——去掉标点虚词后取字符三元组集合，
//               算 Jaccard。只在**同一份文件内**比（跨文件比要阈值，容易假阳，另开）。
//   三 看指向 ：抽每个节里的反引号串、文件路径、`文件:行号` 引用，统计指向别处的次数。
//               指同一处的节归一组——这是「共同根」的原始材料。
//
// 哪四步**不做**（要人判，工具不越界）：
//   四 看接口（出口即入口）｜五 看共同根（给根取名）｜六 看合不合｜七 合到合不上就停。
//   本工具只给它们备料，不替人下判断。
//
// 输出口径：**只回结论**（节数、重复对、指向组、每节的起始行），不回正文。
// 需要正文时调用方自己去 read 那个行号区间 —— 这样 token 由读者按需付。
//
// 2026-12-15 工位7 建。

export const needs = ['defaultDir']

let Fs = null
try { Fs = await import('node:fs') } catch (error) { Fs = null }

const 剥标点 = (s) => String(s || '')
  .replace(/[#>*_`\-|\[\]()（）【】「」《》·:：,，。；;!！?？"'”“‘’/\s]/g, '')
  .replace(/(的|了|是|和|与|或|在|有|把|被|就|都|也|还|这|那|个|一|不|要|会|能|得|地|着|过|们)/g, '')

const 三元组 = (s) => {
  const t = 剥标点(s)
  const set = new Set()
  for (let i = 0; i + 2 < t.length; i += 1) set.add(t.slice(i, i + 3))
  return set
}

const 相似 = (A, B) => {
  if (!A.size || !B.size) return 0
  let 交 = 0
  for (const x of A) if (B.has(x)) 交 += 1
  return 交 / (A.size + B.size - 交)
}

export function createFeature(host) {
  return {
    name: 'shuli',
    version: 1,
    tools: [{
      name: 'sf_tidy',
      description: '整理（只读）：把一份 md 按「回望整合思维」七步里**机器能做的三步**做掉——'
        + '铺（按标题切节、给行号）、看重复（节间相似度，同文件内）、看指向（反引号/路径/文件:行号 的引用计数）。'
        + '只回结论不回正文；剩下四步（接口/共同根/合不合/停）要人判，本工具只备料。',
      parameters: {
        type: 'object',
        properties: {
          文件: { type: 'string', description: 'md 文件绝对路径，或相对于世界目录的路径' },
          文件夹: { type: 'string', description: '给目录则扫它下面的 .md，每份只回「节数/重复对数/重要度」三数' },
          重复阈值: { type: 'number', description: '相似度≥此值算重复，默认 0.55' },
          最多对: { type: 'number', description: '重复对最多列几对，默认 20' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      execute(args) {
        const a = args || {}
        if (!Fs) return { ok: false, error: 'fs 不可用' }
        const 根 = (() => {
          try { return String((host && typeof host.defaultDir === 'function' && host.defaultDir()) || '') } catch (error) { return '' }
        })()
        const 阈值 = Number.isFinite(Number(a.重复阈值)) ? Number(a.重复阈值) : 0.55
        const 最多对 = Math.max(1, Math.min(100, Math.trunc(Number(a.最多对) || 20)))

        const 解析 = (路径) => {
          const 绝对 = /^[A-Za-z]:[\\/]/.test(路径) || 路径.startsWith('/') ? 路径 : (根 ? 根 + '/' + 路径 : '')
          let 文本 = ''
          try { 文本 = Fs.readFileSync(绝对, 'utf8') } catch (error) { return { 错: '读不到：' + 绝对 } }
          文本 = 文本.replace(/^\uFEFF/, '')
          const 行 = 文本.split(/\r?\n/)
          const 节 = []
          let 当前 = null
          for (let i = 0; i < 行.length; i += 1) {
            const m = 行[i].match(/^(#{1,6})\s+(.+?)\s*$/)
            if (m) {
              if (当前) { 当前.止 = i; 节.push(当前) }
              当前 = { 级: m[1].length, 题: m[2], 起: i + 1, 止: 行.length }
            }
          }
          if (当前) { 当前.止 = 行.length; 节.push(当前) }
          // 每节正文（不含标题行），算三元组 + 抽引用
          for (const s of 节) {
            const 体 = 行.slice(s.起, s.止).join('\n')
            s.三元 = 三元组(体)
            const 引 = new Set()
            for (const mm of 体.matchAll(/`([^`]{2,60})`/g)) 引.add('`' + mm[1] + '`')
            for (const mm of 体.matchAll(/([A-Za-z]:[\\/][^\s`'"）)]+|[\w\-·一-龥]+\.(md|mjs|js|wu|json|tsv|txt))/g)) 引.add(mm[1])
            for (const mm of 体.matchAll(/([\w\-.]+\.(?:mjs|js|md|wu)):(\d+)(?:[-–](\d+))?/g)) 引.add(mm[1] + ':' + mm[2] + (mm[3] ? '-' + mm[3] : ''))
            s.引用 = [...引]
            s.字数 = 剥标点(体).length
          }
          return { 行数: 行.length, 节 }
        }

        // 目录模式：只回三数，不回细节
        if (a.文件夹) {
          const 目录 = /^[A-Za-z]:[\\/]/.test(String(a.文件夹)) ? String(a.文件夹) : (根 ? 根 + '/' + a.文件夹 : String(a.文件夹))
          let 文件们 = []
          try { 文件们 = Fs.readdirSync(目录).filter((f) => f.endsWith('.md')) } catch (error) { return { ok: false, error: '目录读不到：' + 目录 } }
          const 清单 = []
          for (const f of 文件们) {
            const r = 解析(目录 + '/' + f)
            if (r.错) { 清单.push({ 文件: f, 错: r.错 }); continue }
            let 重复对 = 0
            for (let i = 0; i < r.节.length; i += 1) {
              for (let j = i + 1; j < r.节.length; j += 1) {
                if (相似(r.节[i].三元, r.节[j].三元) >= 阈值) 重复对 += 1
              }
            }
            const 引总数 = r.节.reduce((n, s) => n + s.引用.length, 0)
            清单.push({ 文件: f, 行: r.行数, 节数: r.节.length, 重复对, 引用总数: 引总数 })
          }
          清单.sort((x, y) => (y.重复对 || 0) - (x.重复对 || 0))
          return {
            ok: true, 目录, 文件数: 清单.length, 重复阈值: 阈值, 清单,
            下一步: '挑 重复对 最多的那份，用 文件:<名>.md 单独看细节。',
            纪律: '本工具只做七步里的前三步（铺/看重复/看指向）。接口、共同根、合不合、合到哪停——要人判。',
          }
        }

        // 单文件模式
        const 文件名 = String(a.文件 || '')
        if (!文件名) return { ok: false, error: '给 文件 或 文件夹' }
        const r = 解析(文件名)
        if (r.错) return { ok: false, error: r.错 }

        const 对 = []
        for (let i = 0; i < r.节.length; i += 1) {
          for (let j = i + 1; j < r.节.length; j += 1) {
            const v = 相似(r.节[i].三元, r.节[j].三元)
            if (v >= 阈值) 对.push({ 甲: r.节[i].题, 乙: r.节[j].题, 相似: Number(v.toFixed(2)) })
          }
        }
        对.sort((x, y) => y.相似 - x.相似)

        // 看指向：同一个被引物被 ≥2 节引用，就是「共同根」的候选材料
        const 索引 = new Map()
        for (const s of r.节) for (const q of s.引用) {
          if (!索引.has(q)) 索引.set(q, [])
          索引.get(q).push(s.题)
        }
        const 被多节引用 = [...索引.entries()]
          .filter(([, v]) => v.length >= 2)
          .sort((x, y) => y[1].length - x[1].length)
          .slice(0, 15)
          .map(([被引, 节们]) => ({ 被引, 节数: 节们.length, 节: 节们.slice(0, 8) }))

        return {
          ok: true,
          文件: 文件名,
          行数: r.行数,
          节数: r.节.length,
          重复阈值: 阈值,
          重复对数: 对.length,
          重复对: 对.slice(0, 最多对),
          被多节引用: 被多节引用,
          铺: r.节.map((s) => ({ 题: s.题, 级: s.级, 行: s.起 + '-' + s.止, 字数: s.字数, 引用数: s.引用.length })),
          下一步: '重复对 → 判「是不是同一件事」（六 看合不合）；被多节引用 → 判「共同根叫什么」（五 看共同根）。'
            + '这两步要人判，工具只备料。判完写 理解路径.md，别让下一个重走（回望整合思维·代价）。',
          纪律: '只做前三步。合到合不上就停——再合就丢东西时，停。',
        }
      },
    }],
  }
}
