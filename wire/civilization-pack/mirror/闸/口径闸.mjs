// 口径闸 v3（R1，只读）：先读 `# 口径:` 行，有就用它定口径；没有才回落到 check 正则（v2 行为）。
// 【为什么要这个改动】v2 只取 `# check:` 行（:35-36），口径词用正则从 check 正文找（:58），
//   找不到就判「判不了」（:77）——所以只补注释头不让 20 变能判。v3 把「声明」变成一等输入。
// 【值域固定五个】均值｜和｜从零起算｜序贯｜无。别的写法一律算「声明无效」，退回 v2 回落，并点名。
// 【证据纪律不变】v2 的两条有证据规则原样保留（均值除数无默认4补偿、min/max 拿 clampreg 当布尔）；
//   新增的「声明说从零起算但代码没归零」只降级为「判不了」，不算「对不上」——静态看不见寄存器初值。
// 【无 = 声明的退出，不是失败】声明「无」的程序单列「无口径」，不混进「判不了」，也不算「对不上」。
import fs from 'node:fs'
import path from 'node:path'

const args = process.argv.slice(2)
const files = args.length ? args : fs.readdirSync('E:/DeepSeek 工作区/知识大陆/progs')
  .filter(f => f.endsWith('.wu')).map(f => path.join('E:/DeepSeek 工作区/知识大陆/progs', f))

const norm = s => s.replace(/\*\*/g, '').replace(/`/g, '').trim()

// 库宏口径表：宏本体不在本文件里，静态看不见；只登记**有据可查**的那几个。
// 签名4 = 邻1*1000+邻2*100+邻3*10+邻4（加权和），据 wire/RUNTIME-FACTS.md:104 实测（字面量恒 1234、regN 才生效）。
const MACRO_KC = { '签名4': '和' }

const KC_DOMAIN = ['均值', '和', '从零起算', '序贯', '无']

const FAM = [
  { name: '均值', re: /均值|平均/, need: /divto/, op: 'divto' },
  { name: '和', re: /之和|四邻和|加权和|Σ|的和/, need: /addto|求和/, op: 'addto/求和' },
  { name: '最大', re: /最大|max/i, need: /最值|maxregs|argmax|比较归零一|比大|sys:cmp/, op: '最值/maxregs/cmp' },
  { name: '最小', re: /最小|min\(/i, need: /minregs|最小|最值|比较归零一|比大|sys:cmp/, op: 'minregs/最小/cmp' },
  { name: '差', re: /差|−|减去/, need: /subto/, op: 'subto' },
  { name: '倍数', re: /倍|×|乘|\*/, need: /multo/, op: 'multo' },
  { name: '取整', re: /floor|取整|向下取整/i, need: /floorto|取整|modto|取位|除整|截整/, op: 'floorto/取整' },
  { name: '比值', re: /比值|÷/, need: /divto/, op: 'divto' },
]

const PRIMS = new Set(['sys', '系统', '晶', '装常数', '求和', '最值', '最小', '限幅', '取位', '复制', '非',
  '等于', '比较归零一', '比大', '比小', '如', '选', '痛苦', 'import', 'if', 'for', '计一', '位或'])

const rows = []
for (const file of files) {
  const txt = fs.readFileSync(file, 'utf8')
  const lines = txt.split('\n')
  const name = path.basename(file).replace(/\.wu(\.bak-v\d+)?$/, '')
  const checkIdx = lines.findIndex(l => /^#\s*check:/.test(l))
  const check = norm(checkIdx >= 0 ? lines[checkIdx].replace(/^#\s*check:\s*/, '') : '')
  // [v3 新增] 口径声明行：# 口径: <值> —— 零是<什么>
  const kcLine = lines.find(l => /^#\s*口径:/.test(l)) || ''
  const kcRaw = kcLine ? kcLine.replace(/^#\s*口径:\s*/, '').trim() : ''
  const kcVal = kcRaw.split(/[—:：\s]/).filter(Boolean)[0] || ''
  const kcOK = KC_DOMAIN.includes(kcVal)
  const code = lines.filter(l => !/^\s*#/.test(l) && l.trim()).join('\n')
  const codeNoStr = code.replace(/"[^"]*"/g, '""')

  const lastWrite = {}, divLines = [], clampLines = [], macros = new Set(), constRegs = new Set()
  lines.forEach((l, i) => {
    if (/^\s*#/.test(l) || !l.trim()) return
    let m
    if ((m = l.match(/sys:clampreg\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/))) lastWrite[m[4]] = 'clampreg'
    else if ((m = l.match(/sys:cmp\(\s*(\d+)/))) lastWrite[m[1]] = 'cmp'
    else if ((m = l.match(/sys:math\(\s*(\w+)\s*,\s*(\d+)/))) lastWrite[m[2]] = m[1]
    if ((m = l.match(/clampreg\(\s*(\d+)\s*,\s*0\s*,\s*1\s*,\s*(\d+)/))) clampLines.push({ line: i + 1, src: m[1], dst: m[2], from: lastWrite[m[1]] || '?' })
    if ((m = l.match(/divto\s*,\s*(\d+)\s*,\s*(reg\d+|\d+)/))) divLines.push({ line: i + 1, num: m[1], divisor: m[2] })
    for (const g of l.matchAll(/(?<![:.\w])([\u4e00-\u9fa5A-Za-z_][\w\u4e00-\u9fa5]*)\s*\(/g)) {
      if (!PRIMS.has(g[1]) && !g[1].startsWith('reg')) macros.add(g[1])
    }
    if ((m = l.match(/装常数\(\s*(\d+)\s*,\s*[-\d.]+\)/))) constRegs.add(m[1])
  })

  if (!check) { rows.push({ name, state: '判不了', why: '无 # check 判据行', kc: kcRaw }); continue }

  // ---- 口径：声明优先，没声明才回落 check 正则 ----
  let fams = []
  const why = []
  const 声明 = kcOK ? kcVal : ''
  if (kcLine && !kcOK) why.push(`「# 口径:」值不在值域（${kcRaw.slice(0, 20)}…；只认 ${KC_DOMAIN.join('/')}）——按未声明处理`)
  if (声明 === '无') {
    rows.push({ name, state: '无口径', why: `声明「无」${kcRaw.includes('零是') ? '（' + kcRaw.split('零是')[1].trim() + '）' : ''}`, kc: kcRaw })
    continue
  }
  if (声明) {
    const fam = FAM.find(f => f.name === 声明)
    fams = fam ? [fam] : []
    if (!fam && 声明 !== '均值') {
      // 从零起算 / 序贯 不是算子族，单独判，见下
    }
  } else {
    fams = FAM.filter(f => f.re.test(check))
  }

  // ---- v2 保留：两条有证据的「对不上」（v4 修两处误报） ----
  // 【误报一 · 常量除数】`装常数(9, 5)` 之后 `divto 8, reg9` 的除数其实是常量 5。
  //   只按“是寄存器”判，就把「先装常量再除」误当成“邻数没注入”。所以常量寄存器不算。
  const meanFam = fams.some(f => f.name === '均值') || 声明 === '均值'
  const regDiv = divLines.filter(d => /^reg/.test(d.divisor) && !constRegs.has(d.divisor.replace(/^reg/, '')))
  // 【误报二 · 已被证伪】原想“文件头写了 ⚠ 口径 + # 邻数: 就算已声明，降级判不了”。
  //   实测不行：三层场.bak-v5（真 bug 那版）也有这两样，于是被放过 ⇒ 等于给坏程序留后门——
  //   写一行注释就能躲开闸（种子 L615「门槛能调就能绕」）。声明只降低严重度，不改变判定。
  const 已声明退化 = /⚠\s*口径/.test(txt) && /^#\s*邻数:/m.test(txt)
  const noDefault4 = regDiv.filter(d => {
    const n = d.divisor.replace(/^reg/, '')
    return !(/装常数\(\s*\d+\s*,\s*3\s*\)/.test(codeNoStr) && new RegExp(`addto,\\s*${n}\\b`).test(codeNoStr))
  })
  if (meanFam && noDefault4.length) {
    why.push(`判据写均值，divto 除数是寄存器且无默认分母 4 补偿（${noDefault4.map(d => `L${d.line}:${d.divisor}`).join(',')}；call 无注入即退化成和` + (已声明退化 ? '；文件头已自我声明但这不豁免' : '') + '）')
    rows.push({ name, state: '对不上', why, kc: kcRaw }); continue
  }
  if (meanFam && noDefault4.length) {
    why.push(`判据写均值，divto 除数是寄存器且无默认分母 4 补偿（${noDefault4.map(d => `L${d.line}:${d.divisor}`).join(',')}；call 无注入即退化成和）`)
    rows.push({ name, state: '对不上', why, kc: kcRaw }); continue
  }
  const boolClamp = clampLines.filter(c => c.from !== 'cmp')
  if ((/min\(|max\(|最小|最大/i.test(check)) && boolClamp.length && !/minregs|maxregs|最值|最小\(/.test(codeNoStr)) {
    why.push(`判据说 min/max，代码把 clampreg(·,0,1) 当布尔用（${boolClamp.map(c => `L${c.line} 源reg${c.src}=${c.from}`).join(',')}；差∈(0,1) 时出小数）`)
    rows.push({ name, state: '对不上', why, kc: kcRaw }); continue
  }

  // ---- 声明「从零起算」：累加寄存器必须先归零 ----
  if (声明 === '从零起算') {
    const zeroed = new Set()
    for (const m of codeNoStr.matchAll(/sys:math\(\s*set\s*,\s*(\d+)\s*,\s*0\s*\)/g)) zeroed.add(m[1])
    const acc = [...codeNoStr.matchAll(/addto\s*,\s*(\d+)/g)].map(m => m[1])
    const 有归零 = acc.some(r => zeroed.has(r))
    if (!acc.length) rows.push({ name, state: '判不了', why: '声明从零起算，但代码里没有 addto 累加位——静态判不了', kc: kcRaw })
    else if (!有归零) rows.push({ name, state: '判不了', why: `声明从零起算，但累加寄存器 ${[...new Set(acc)].map(r => 'reg' + r).join(',')} 之前没有 set(…,0) 归零——静态看不见初值`, kc: kcRaw })
    else rows.push({ name, state: '能判', why: `口径 从零起算：reg${[...zeroed].filter(r => acc.includes(r)).join(',reg')} 先 set 0 再累加，与声明对得上`, kc: kcRaw })
    continue
  }

  // ---- 声明「序贯」：至少两次按书写顺序的比较 ----
  if (声明 === '序贯') {
    const cmpN = (codeNoStr.match(/比较归零一\s*\(|比大\s*\(|比小\s*\(|sys:cmp\s*\(/g) || []).length
    if (cmpN >= 2) rows.push({ name, state: '能判', why: `口径 序贯：按书写顺序比较 ${cmpN} 次（顺序写死在代码里），与声明对得上`, kc: kcRaw })
    else rows.push({ name, state: '判不了', why: `声明序贯，但代码里只有 ${cmpN} 次比较——凑不成序`, kc: kcRaw })
    continue
  }

  // ---- 声明「和」：算子或已登记的库宏 ----
  if (声明 === '和') {
    const opOK = /addto|求和/.test(codeNoStr)
    const macroHit = Object.keys(MACRO_KC).filter(k => MACRO_KC[k] === '和' && new RegExp(k + '\\s*\\(').test(codeNoStr))
    if (opOK) rows.push({ name, state: '能判', why: '口径 和：代码有 addto/求和 累加，与声明对得上', kc: kcRaw })
    else if (macroHit.length) rows.push({ name, state: '能判', why: `口径 和：算子藏在已登记库宏 ${macroHit.join('/')}（据 wire/RUNTIME-FACTS.md:104）`, kc: kcRaw })
    else rows.push({ name, state: '判不了', why: `声明和，代码里没找到 addto/求和${macros.size ? '（宏：' + [...macros].join('/') + '）' : ''}——静态判不了`, kc: kcRaw })
    continue
  }

  // ---- 未声明：v2 回落 ----
  const miss = fams.filter(f => !f.need.test(codeNoStr))
  if (!fams.length) rows.push({ name, state: '判不了', why: (why.length ? why.join('；') + '；' : '') + '判据无口径词（没写均值/和/差/倍/取整/比值之一，也没写 # 口径: 行）', kc: kcRaw })
  else if (miss.length) {
    const where = macros.size ? `可能藏在库/宏 ${[...macros].join('/')} 里` : '可能换了写法（如/选/log 等）'
    rows.push({ name, state: '判不了', why: `判据说 ${miss.map(f => f.name).join('/')}，代码里没找到 ${miss.map(f => f.op).join('/')}——${where}，静态判不了`, kc: kcRaw })
  } else rows.push({ name, state: '能判', why: `口径 ${fams.map(f => f.name).join('/')} 与代码算子对得上`, kc: kcRaw })
}

const by = s => rows.filter(r => r.state === s)
console.log(`扫描 ${rows.length} 个程序：能判 ${by('能判').length}｜判不了 ${by('判不了').length}｜对不上 ${by('对不上').length}｜无口径（已声明） ${by('无口径').length}`)
console.log('\n== 对不上（有证据） ==')
for (const r of by('对不上')) { console.log(`[${r.name}]`); for (const w of r.why) console.log(`  ${w}`) }
console.log('\n== 判不了 ==')
for (const r of by('判不了')) console.log(`  ${r.name}: ${r.why}`)
console.log('\n== 无口径（声明「无」，不算失败） ==')
console.log('  ' + by('无口径').map(r => r.name).join('、'))
console.log('\n== 能判 ==')
console.log('  ' + by('能判').map(r => r.name).join('、'))
process.exitCode = by('对不上').length ? 1 : 0
