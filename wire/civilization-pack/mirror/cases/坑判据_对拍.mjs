// 坑判据 · 最小案例对拍（2026-12-16 工位7lead）
//
// 用途：判据改完先跑这一份，两个方向都对才准上线。不报数、不写盘、不碰世界。
// 为什么是脚本不是凭眼：第二诀说「五行动一次」，这里的「五行」就是这 15 条案例——
//   每条都固定住，任何一次改动都要过全部，不许只测修的那一条。
//
// 用法：node _tmp/7lead/判据对拍.mjs
// 判：必然该报的每条都报且类别对；必然不报的一条都不许报。任一不符 ⟹ 判据不许进。
import { readFileSync } from 'node:fs'

const 案例路 = 'E:/DeepSeek 工作区/知识大陆/cases/坑判据.cases'
const 行们 = readFileSync(案例路, 'utf8').split(/\r?\n/)
const 案例 = []
for (const L of 行们) {
  const t = L.trim()
  if (!t || t.startsWith('#')) continue
  const 段 = t.split('|').map((x) => x.trim())
  if (段.length < 4) continue
  const [期望, 类别, 名, 源码] = 段
  案例.push({ 期望, 类别, 名, 源码: 源码.replace(/\\n/g, '\n') })
}

if (!案例.length) {
  console.log('没有读到案例 —— 先补 _tmp/7lead/坑判据最小案例.txt')
  process.exit(2)
}

// 与 index.js 的 act:"坑" 保持同一套判据。这里只复制到能跑最小案例的程度。
function 扫(源码) {
  const 行 = 源码.split(/\r?\n/)
  const 坑 = []
  let 上次when行 = null
  let 上次when后改过比较位 = null
  for (let i = 0; i < 行.length; i++) {
    const 净 = 行[i].replace(/#.*$/, '')
    if (!净.trim()) continue
    const 号 = i + 1
    if (/\bwhen_(lt|le|eq|ne|gt|ge)\b/.test(净)) {
      // ① 缺比较位
      let 有摆 = false
      const 本行when前 = 净.slice(0, 净.search(/\bwhen_(lt|le|eq|ne|gt|ge)\b/))
      if (/(?:sys|系统):math\(\s*set\s*,\s*[01]\s*,/.test(本行when前)) 有摆 = true
      if (/(?:sys|系统):cmp\s*\(/.test(本行when前)) 有摆 = true
      for (let k = i - 1; !有摆 && k >= 0; k--) {
        const P = 行[k].replace(/#.*$/, '')
        if (!P.trim()) continue
        if (/^\s*[\u4e00-\u9fa5A-Za-z_][\w\u4e00-\u9fa5]*\s*[:：]\s*$/.test(P)) break
        if (/(?:sys|系统):math\(\s*set\s*,\s*[01]\s*,/.test(P)) { 有摆 = true; break }
        if (/(?:sys|系统):cmp\s*\(/.test(P)) { 有摆 = true; break }
      }
      if (!有摆) 坑.push({ 行: 号, 类: 'when缺比较位' })

      // ② 比较位被覆盖
      //   【2026-12-16 封版】重摆的回溯停在「上一条 when」：再往前的摆位属于上一次比较。
      //   分档写法（reg0 设一次不动、reg1 逐档切）与「中途意外改 reg0」在源码上不可区分，
      //   本判据测不出这个差别 —— 写在 cases/坑判据.cases 的失效条件里，不在这里假装能分。
      let 本条前重摆了 = false
      {
        const 前 = 净.slice(0, 净.search(/\bwhen_(lt|le|eq|ne|gt|ge)\b/))
        let 有0 = /(?:sys|系统):math\(\s*set\s*,\s*0\s*,|装常数\s*\(\s*0\s*,/.test(前)
        let 有1 = /(?:sys|系统):math\(\s*set\s*,\s*1\s*,|装常数\s*\(\s*1\s*,/.test(前)
        let 有cmp = /(?:sys|系统):cmp\s*\(/.test(前)
        for (let k = i - 1; !(有cmp || (有0 && 有1)) && k >= 0; k--) {
          const P = 行[k].replace(/#.*$/, '')
          if (!P.trim()) continue
          if (/\bwhen_(lt|le|eq|ne|gt|ge)\b/.test(P)) break
          if (/(?:sys|系统):math\(\s*set\s*,\s*0\s*,|装常数\s*\(\s*0\s*,/.test(P)) 有0 = true
          if (/(?:sys|系统):math\(\s*set\s*,\s*1\s*,|装常数\s*\(\s*1\s*,/.test(P)) 有1 = true
          if (/(?:sys|系统):cmp\s*\(/.test(P)) 有cmp = true
        }
        本条前重摆了 = 有cmp || (有0 && 有1)
      }
      // 上次when后改过比较位：数字行号＝改过 reg0/reg1 或 cmp（覆盖）；'r1:N'＝只切了 reg1（分档，不判覆盖）
      const 真覆盖 = 上次when后改过比较位 !== null && String(上次when后改过比较位).slice(0, 3) !== 'r1:'
      if (上次when行 !== null && 真覆盖 && !本条前重摆了) {
        坑.push({ 行: 号, 类: '比较位被覆盖' })
      }
      上次when行 = 号
      上次when后改过比较位 = null
    } else if (上次when行 !== null && 上次when后改过比较位 === null) {
      // 【2026-12-16 封版前最后一条】记「改的是 reg0 还是 reg1」。
      //   实测 141 个真程序只剩 4 处误报，全是分档写法：reg0 是被测数设一次不动，
      //   reg1 逐档切换（种子679_负荷反跳.wu:48-54 / 种子650_只数变化点.wu:67-70）。
      //   只改 reg1 ⟹ 每次比较的左边没变，右边是有意切档，不是被意外覆盖 ⟹ 不报。
      //   改过 reg0 ⟹ 左边的旧值被顶掉，是真覆盖 ⟹ 报。
      // 一旦记成「真覆盖」（数字行号），就不许再被后面的 set 1 顶成 'r1:'。
      //   ⚠ 首版就是这里错：set 0 记了行号，紧接着 set 1 把它覆盖成 r1:，真覆盖被抹掉 ⟹ 漏报。
      const 已真覆盖 = 上次when后改过比较位 !== null && String(上次when后改过比较位).slice(0, 3) !== 'r1:'
      if (!已真覆盖) {
        if (/(?:sys|系统):math\(\s*(?:set|addto|multo|subto|divto)\s*,\s*0\s*,/.test(净)) 上次when后改过比较位 = 号
        else if (/(?:sys|系统):cmp\s*\(/.test(净)) 上次when后改过比较位 = 号
        else if (/(?:sys|系统):math\(\s*(?:set|addto|multo|subto|divto)\s*,\s*1\s*,/.test(净) && String(上次when后改过比较位 || '').slice(0, 3) !== 'r1:') 上次when后改过比较位 = 'r1:' + 号
      }
    }
    // ③ 词被词法吞
    const 吞 = ['循环', '冲突', '封装', '组合', '叠加', '律', '跃迁', '选']
    const 吃词 = ['countfile', 'seqat', 'strcount', 'linerange', 'recall', 'shell_count', 'count', 'contains']
    for (const w of 吞) for (const 原 of 吃词) {
      if (new RegExp('(?:sys|系统):' + 原 + '\\s*\\([^)]*[,，]\\s*' + w + '\\s*[,，\\)]').test(净)) {
        坑.push({ 行: 号, 类: '词被词法吞' }); break
      }
    }
    // ④ countfile 缺词
    if (/sys:countfile\s*\(\s*[^,)]+\s*\)/.test(净)) 坑.push({ 行: 号, 类: 'countfile缺词' })
  }
  return 坑
}

let 过 = 0
const 坏 = []
// 案例文件里写的是短名（覆盖/缺位/吞词/缺词），判据报的是全名。这里做一次对应，
// 否则「对」的也会被记成不对（首跑 6 条这样假报出来的）。
const 短名 = { 覆盖: '比较位被覆盖', 缺位: 'when缺比较位', 吞词: '词被词法吞', 缺词: 'countfile缺词', 无: '无' }
for (const c of 案例) {
  const 坑 = 扫(c.源码)
  const 实得 = 坑.length ? 坑[0].类 : '无'
  const 要类别 = 短名[c.类别] || c.类别
  const 对 = c.期望 === '报' ? (坑.length > 0 && 实得 === 要类别) : (坑.length === 0)
  if (对) 过++
  else 坏.push({ 名: c.名, 期望: `${c.期望}/${要类别}`, 实得, 全部: 坑.map((x) => x.类) })
}

console.log(`案例 ${案例.length} 条，对 ${过}，不对 ${坏.length}`)
for (const b of 坏) console.log(`  ✗ ${b.名}  期望 ${b.期望}  实得 ${b.实得}  [${b.全部.join(',')}]`)
if (坏.length === 0) console.log('两个方向都对 ⟹ 判据准进')
process.exit(坏.length === 0 ? 0 : 1)

