// 成条检查：筛子的第①②道（形态合格 / 内容成条）从来没有执行点。
//
// 【为什么需要它】世界有四道筛子：①形态合格（`## 标题`切条）②内容成条（四段写齐）
// ③过六闸 ④不被规则拒。③④都在机器里跑，①② 只写在文档里 —— 于是"随便放什么都能落地"。
// 实测（2026-12-10）：世界 308 段里 162 段缺段（缺 `边界` 140、缺 `判据` 129），照样全进来了。
//
// 【现行标准是四段，不是五段】12-08 是 链/髓/钥/界/枝；
// 编年史 `纪·2026-12-09·种子四段格式定稿·髓机制判据边界·缺边界不算写完` 已改。
// 拿旧五段去量世界会得出"89% 不合格"的假恐慌 —— 尺子过期会误杀，这条比缺检查更危险。
//
// 【只报不拦】本模块只算不判。要不要拒收，等看过几轮真实数据再定：
// 一上来就拦，会把世界上原本合格的 146 段也一起判成问题（它们只是写法不同）。

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

// 四个段名 + 允许的别名。`机制` 是现行主名，`链` 是旧名，两者都认（不因为改名就把旧内容判死）。
const 段落 = ['髓', '机制', '判据', '边界']
const 别名 = {
  髓: ['髓'],
  机制: ['机制', '链'],
  判据: ['判据', '钥'],
  边界: ['边界', '界'],
}

// 每段必须自带的一段（框架原话："缺边界不算写完"）。四段全齐才算"成条"。
const 必缺即不合格 = '边界'

function 段有没有(正文, 名) {
  return 别名[名].some((n) => new RegExp('(^|\\n)\\s*' + n + '\\s*[:：]').test(正文))
}

export function checkSections(dir, opts = {}) {
  const limit = Number(opts.limit) > 0 ? Number(opts.limit) : 8
  let 文件
  try {
    文件 = readdirSync(dir).filter((f) => /\.(md|txt)$/i.test(f) && statSync(join(dir, f)).isFile())
  } catch (error) {
    return null
  }

  let 段数 = 0
  const 缺项统计 = {}
  const 不合格 = []

  for (const f of 文件) {
    let md
    try { md = readFileSync(join(dir, f), 'utf8').replace(/\r\n/g, '\n') } catch (error) { continue }
    // `## 标题` 切条；H1 也是条（所以"六十五条"文件实际 64 条 —— 框架原话）
    const 段们 = md.split(/\n(?=## )/).filter((s) => /^## /.test(s.trim()))
    for (const s of 段们) {
      const 标题 = (s.match(/^## (.+)$/m) || [])[1] || '(无标题)'
      const 正文 = s.replace(/^## .+$/m, '')
      段数++
      const 缺 = 段落.filter((k) => !段有没有(正文, k))
      if (!缺.length) continue
      for (const k of 缺) 缺项统计[k] = (缺项统计[k] || 0) + 1
      不合格.push({ 文件: f, 标题, 缺 })
    }
  }

  return {
    说明: '筛子的①②（形态合格·内容成条）检查：只报不拦，不改任何写入行为',
    标准: '四段齐：髓 / 机制(或链) / 判据(或钥) / 边界(或界)',
    段数,
    成条: 段数 - 不合格.length,
    未成条: 不合格.length,
    缺项统计,
    样例: 不合格.slice(0, limit).map((r) => `${r.标题}（${r.文件}）缺 ${r.缺.join('/')}`),
    ...(不合格.length > limit ? { 还有: 不合格.length - limit + ' 段未列' } : {}),
  }
}
