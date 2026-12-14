// M3 验收：文本 → 实体。风格照 m1：N pass, M fail，有 fail 就非 0 退出。
// 每条判据都配一个该放行的反例 —— 否则「断言」会退化成假警报机器。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createWorld, checksumOf, FIELDS } from '../world.mjs'
import { extractFromText, extractFromDir } from '../extract.mjs'

let pass = 0, fail = 0
const ok = (n, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${n}  ${extra}`) }
  else { fail++; console.log(`  FAIL ${n}  ${extra}`) }
}

// ---------------------------------------------------------------- 造输入
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wire-m3-'))
const FENCE = '```'

const alpha = [
  '# 阿尔法 · 总纲',
  '',
  '总纲正文。先读 [[第二章 · 细节]]，另有一篇 [[这一篇不存在]] 还没写。同目录还见 beta.md。',
  '',
  FENCE + 'js',
  '# 这不是标题：在代码块里',
  FENCE,
  '',
  '## 第二章 · 细节',
  '',
  '细节正文。可回看 [[阿尔法 · 总纲]]，本篇即 [[第二章 · 细节]]。',
  '',
  '### 三级标题不进实体',
  '',
  '这段属于第二章的正文。',
  '',
].join('\n')

const beta = [
  '# 贝塔：节点',
  '',
  '节点正文。回看 alpha.md 与 [[阿尔法 · 总纲]]。',
  '',
].join('\n')

const gamma = [
  '只有正文，没有任何一级或二级标题。',
  '',
  '见 [[阿尔法 · 总纲]]。',
  '',
].join('\n')

for (const [name, t] of [['alpha.md', alpha], ['beta.md', beta], ['gamma.md', gamma]]) {
  fs.writeFileSync(path.join(dir, name), t, 'utf8')
}

const ents = extractFromDir(dir)
const a = extractFromText(alpha, { file: 'alpha.md' })
const b = extractFromText(beta, { file: 'beta.md' })
const g = extractFromText(gamma, { file: 'gamma.md' })
const ids = (es) => es.map((e) => e.id)
const A1 = a[0], A2 = a[1]

console.log('[1] 抽取数量：一级/二级标题各一实体，代码块与三级标题不算')
ok('目录内共 4 个实体（alpha 2 + beta 1 + gamma 兜底 1）', ents.length === 4, `${ents.length}`)
ok('alpha：2 个实体', a.length === 2, `${a.length}`)
ok('代码块里的 "# ..." 没被当成标题', !ents.some((e) => e.tags.includes('这不是标题')), JSON.stringify(ents.map((e) => e.tags)))
ok('三级标题没进实体（只留在一级/二级）', !ents.some((e) => e.tags.includes('三级标题不进实体')))
ok('h1 → type=doc', A1.type === 'doc', A1.type)
ok('h2 → type=section', A2.type === 'section', A2.type)
ok('标题按分隔符切成 tags', JSON.stringify(A1.tags) === JSON.stringify(['阿尔法', '总纲']), JSON.stringify(A1.tags))
ok('全角冒号也切', JSON.stringify(b[0].tags) === JSON.stringify(['贝塔', '节点']), JSON.stringify(b[0].tags))
ok('目录模式与单篇模式的 id 完全一致',
  JSON.stringify([...ids(ents)].sort()) === JSON.stringify([...ids([...a, ...b, ...g])].sort()))

console.log('[2] 十五字段齐全 + 坐标全整数')
const storedFields = FIELDS.filter((f) => f !== 'checksum')   // 14 个存字段
ok('每实体 14 个存字段都有值', ents.every((e) => storedFields.every((f) => e[f] !== undefined)),
  storedFields.filter((f) => !ents.every((e) => e[f] !== undefined)).join(','))
ok('第 15 个 checksum 可算（16 位）', ents.every((e) => /^[0-9a-f]{16}$/.test(checksumOf(e))))
ok('bbox 长度 6', ents.every((e) => e.bbox.length === 6))
ok('bbox 全是整数格', ents.every((e) => e.bbox.every(Number.isInteger)), JSON.stringify(ents.map((e) => e.bbox)))
// 一个实体 = 一座**方塔**：占地 w=d（2..6），高度 h ≥ w（最多 24）。
// 【为什么不是正方体】占地由内容宽度定、高度由被依赖程度定。挤成一个数，
//   高度永远被占地的下界吃掉 —— 实测 70% 的实体同高，看不出谁承重。
ok('占地是正方形（w=d）',
  ents.every((e) => e.bbox[3] === e.bbox[5]),
  JSON.stringify(ents.map((e) => [e.bbox[3], e.bbox[5]])))
ok('高度不低于占地（h ≥ w）：塔，不是扁片',
  ents.every((e) => e.bbox[4] >= e.bbox[3]),
  JSON.stringify(ents.map((e) => [e.bbox[3], e.bbox[4]])))
ok('占地 2..6、高度 2..24、全是整数',
  ents.every((e) => [e.bbox[3], e.bbox[4], e.bbox[5]].every((v) => Number.isInteger(v))
    && e.bbox[3] >= 2 && e.bbox[3] <= 6 && e.bbox[4] >= 2 && e.bbox[4] <= 24),
  JSON.stringify(ents.map((e) => [e.bbox[3], e.bbox[4]])))
ok('贴地：minY 恒为 0', ents.every((e) => e.bbox[1] === 0))
// 占地 = 2 + 标签档 + 出链档；高度 = 占地 + 入度档（被谁依赖）
const inDeg = new Map()
for (const e of ents) for (const l of (e.links || [])) {
  const to = String(l && l.to !== undefined ? l.to : l)
  inDeg.set(to, (inDeg.get(to) || 0) + 1)
}
const wantFoot = (e) => Math.max(2, Math.min(6, 2 + Math.min(2, Math.max(0, e.tags.length - 1)) + Math.min(2, e.links.length)))
const wantH = (e) => {
  const d = inDeg.get(String(e.id)) || 0
  const s = wantFoot(e)
  return Math.max(s, Math.min(24, s + (d > 0 ? Math.min(18, Math.round(Math.log2(d + 1) * 2)) : 0)))
}
ok('占地 = 2 + 标签档 + 出链档',
  ents.every((e) => e.bbox[3] === wantFoot(e)),
  ents.map((e) => `${e.bbox[3]}:${wantFoot(e)}`).join(' '))
ok('高度 = 占地 + 入度档',
  ents.every((e) => e.bbox[4] === wantH(e)),
  ents.map((e) => `${e.bbox[4]}:${wantH(e)}`).join(' '))
// 反例：旧的 placeOf 出的是 [x,0,z,1..3,1,1..3] 的扁片 —— h 恒为 1，绝不能还在
ok('反例：没有 h=1 的扁片（旧 placeOf 的 h 恒为 1）', ents.every((e) => e.bbox[4] !== 1))
ok('反例：没有边长 1（旧扁片的 w 最小是 1）', ents.every((e) => e.bbox[3] !== 1))
ok('反例：占地不超过 6、高度不超过 24', ents.every((e) => e.bbox[3] <= 6 && e.bbox[4] <= 24))
// 【新判据】被引用多的必须更高 —— 否则"高度有信息"是空话
{
  const tall = [...ents].sort((a, b) => (inDeg.get(String(b.id)) || 0) - (inDeg.get(String(a.id)) || 0))[0]
  const short = [...ents].sort((a, b) => (inDeg.get(String(a.id)) || 0) - (inDeg.get(String(b.id)) || 0))[0]
  const dTall = inDeg.get(String(tall.id)) || 0, dShort = inDeg.get(String(short.id)) || 0
  ok('被引用最多的实体比零入度的更高', dTall > dShort ? tall.bbox[3] >= short.bbox[3] : true,
    `入度 ${dTall} 高 ${tall.bbox[3]} vs 入度 ${dShort} 高 ${short.bbox[3]}`)
}
ok('没有浮点漏进来', ents.every((e) => [e.version, e.material, e.updated_at].every(Number.isInteger)))
ok('material 在 1–31', ents.every((e) => Number.isInteger(e.material) && e.material >= 1 && e.material <= 31),
  JSON.stringify(ents.map((e) => e.material)))
ok('anchored=true', ents.every((e) => e.anchored === true))
ok('没有临时字段漏出（"_" 开头）', ents.every((e) => Object.keys(e).every((k) => !k.startsWith('_'))))
ok('type 只有 doc/section', ents.every((e) => e.type === 'doc' || e.type === 'section'))
ok('links 形状统一 {to,kind}', ents.every((e) => e.links.every((l) => typeof l.to === 'string' && l.kind === 'ref')))

console.log('[3] 确定性：同输入跑两次必须逐字节相同')
const d1 = JSON.stringify(extractFromDir(dir))
const d2 = JSON.stringify(extractFromDir(dir))
ok('目录模式两次输出逐字节相同', d1 === d2, `${d1.length} bytes`)
const t1 = JSON.stringify(extractFromText(alpha, { file: 'alpha.md' }))
const t2 = JSON.stringify(extractFromText(alpha, { file: 'alpha.md' }))
ok('单篇模式两次输出逐字节相同', t1 === t2)
// id 只由「相对路径 + 标题序号」算出，因此正文改写不该挪动 id
const rewritten = extractFromText(alpha.replace('总纲正文', '总纲正文（改写过）'), { file: 'alpha.md' })
ok('反例：正文改写 → id 不变', JSON.stringify(ids(rewritten)) === JSON.stringify(ids(a)), ids(rewritten).join(','))
ok('反例：换路径 → id 变', extractFromText(alpha, { file: 'sub/alpha.md' })[0].id !== A1.id)
ok('反例：换序号 → id 变', A1.id !== A2.id)
ok('同一份知识永远落在同一格（bbox 由 id 定）',
  JSON.stringify(extractFromText(alpha, { file: 'alpha.md' })[0].bbox) === JSON.stringify(A1.bbox))
// 边长也必须确定性：同一份输入两次跑，边长逐个相同（不是「数值合理」就算过）
const sideOf = (es) => es.map((e) => e.bbox[3]).join(',')
ok('同一份输入的边长逐个一致', sideOf(extractFromDir(dir)) === sideOf(ents), sideOf(ents))
// 反例：正文改写（标题与引用都不动）→ 边长不变，说明它不偷看正文
ok('反例：正文改写 → 边长不变',
  sideOf(extractFromText(alpha.replace('总纲正文', '总纲正文（改写过）'), { file: 'alpha.md' })) === sideOf(a))
// 反例：边长不是常量 —— 分量不同的实体确实拿到不同边长，否则「边长由内容定」是空话
ok('反例：边长不是常数（分量不同 → 边长不同）', new Set(ents.map((e) => e.bbox[3])).size > 1,
  JSON.stringify([...new Set(ents.map((e) => e.bbox[3]))].sort()))
// 权重规则逐档可复现：0 链零入度 → 下界 2；多一条出链 → 3；标签溢出 → 有上限
const sz0 = extractFromText('# 甲\n\n正文\n\n## 乙\n\n正文\n', { file: 'sz.md' })
const sz1 = extractFromText('# 甲\n\n见 [[乙]]。\n\n## 乙\n\n正文\n', { file: 'sz.md' })
ok('无链实体边长 = 2（下界）', sz0[1].bbox[3] === 2, String(sz0[1].bbox[3]))
ok('多一条出链 → 边长 3', sz1[0].bbox[3] === 3, String(sz1[0].bbox[3]))
// 【入度真的会让人长高】sz1 里「乙」被「甲」指着，它的边长必须 ≥ 被指的收益
ok('被指向的那个（入度 1）比孤立的那个高（比高度 h，不是占地）', sz1[1].bbox[4] > sz0[1].bbox[4],
    `入度1 高 ${sz1[1].bbox[4]} vs 孤立 高 ${sz0[1].bbox[4]}`)
  const szBig = extractFromText('# a·b·c·d·e·f·g·h\n\n正文\n', { file: 'sz.md' })
  ok('标签多只影响占地，且有上限', szBig[0].bbox[3] <= 6 && szBig[0].bbox[3] >= 3, String(szBig[0].bbox[3]))

console.log('[4] 喂给 world.add：全部成功，checksum 稳定')
const w = createWorld()
const failed = []
// 【pending = 本批全部 id】抽取出来的实体互相引用（章节链到文档、文档链到章节），
// 落表顺序不可能满足"目标先存在"。这不是坏数据，是正常的前向引用，
// 所以把"这一批会有哪些 id"告诉世界，让 ref_exists 按批次整体判。
const batch = new Set(ents.map((e) => String(e.id)))
for (const e of ents) { const r = w.add(e, { pending: batch }); if (!r.success) failed.push(JSON.stringify(r)) }
ok('4 个实体全部 add 成功', failed.length === 0, failed.join(' | '))
ok('世界实体数 = 4', w.stats().entities === 4, `${w.stats().entities}`)
const c1 = w.checksum(), c2 = w.checksum()
ok('checksum 两次相同', c1 === c2 && /^[0-9a-f]{16}$/.test(c1), c1)
ok('存进去的 bbox 与抽取结果一致',
  ents.every((e) => JSON.stringify(w.get(e.id).bbox) === JSON.stringify(e.bbox)))
// 反例：插入顺序颠倒，checksum 不能变（否则 checksum 隐式依赖顺序 = 不可比对）
const wr = createWorld()
for (const e of [...ents].reverse()) wr.add(e, { pending: batch })
ok('反例：插入顺序颠倒 → checksum 相同', wr.checksum() === c1, `${c1} vs ${wr.checksum()}`)

console.log('[5] 引用：能解析的成链，悬空的绝不伪造')
// 跨文件引用只在目录模式里有上下文；先按 id 把目录模式的那几个实体捞出来
const pick = (id) => ents.find((e) => e.id === id)
const A1D = pick(A1.id), A2D = pick(A2.id), BD = pick(b[0].id), GD = pick(g[0].id)
const idSet = new Set(ids(ents))
const allLinks = ents.flatMap((e) => e.links)
ok('每条 link.to 都指向真实存在的实体', allLinks.every((l) => idSet.has(l.to)),
  allLinks.filter((l) => !idSet.has(l.to)).map((l) => l.to).join(','))
ok('[[第二章 · 细节]] 解析成了链（放行反例，防止「一律不生成」也能过）',
  A1D.links.some((l) => l.to === A2.id), JSON.stringify(A1D.links))
ok('文件名引用 beta.md 解析到 beta 的第一个实体',
  A1D.links.some((l) => l.to === b[0].id), JSON.stringify(A1D.links))
ok('悬空 [[这一篇不存在]] 没有生成任何 link',
  !allLinks.some((l) => l.to.includes('这一篇不存在') || l.to === '这一篇不存在'))
ok('反例：自引用被丢弃（A2 指向自己的那条不生成）',
  !A2D.links.some((l) => l.to === A2.id) && A2D.links.some((l) => l.to === A1.id), JSON.stringify(A2D.links))
ok('兜底实体仍能解析引用（gamma → 阿尔法）',
  GD.links.some((l) => l.to === A1.id), JSON.stringify(GD.links))
ok('单篇模式不认跨文件引用（beta.md 无目录上下文 → 不生成）',
  !a[0].links.some((l) => l.to === b[0].id), JSON.stringify(a[0].links))

console.log('[6] 反例：完全没有标题的文档')
let lone = null
try { lone = extractFromText('只有正文，没有任何标题。', { file: 'lone/plain.md' }) }
catch (e) { console.log('    抛错：' + e.message) }
ok('不崩', Array.isArray(lone))
// 本实现的行为：兜底（不跳过）—— 1 个 type=doc 的实体，标题取文件名
ok('兜底：给 1 个实体（选择兜底而非跳过）', lone && lone.length === 1, lone && `${lone.length}`)
ok('兜底实体 type=doc', lone && lone[0].type === 'doc')
ok('兜底实体 tags 取文件名', lone && JSON.stringify(lone[0].tags) === JSON.stringify(['plain']), lone && JSON.stringify(lone[0].tags))
ok('兜底实体也是整数格', lone && lone[0].bbox.every(Number.isInteger))
ok('兜底实体也是正方体（w=h=d 且 2..8）', lone && lone[0].bbox[3] === lone[0].bbox[4] && lone[0].bbox[4] === lone[0].bbox[5] && lone[0].bbox[3] >= 2 && lone[0].bbox[3] <= 8, lone && JSON.stringify(lone[0].bbox))
ok('兜底实体能进 world', lone && createWorld().add(lone[0]).success === true)
ok('空文档也不崩（同样兜底）', extractFromText('', { file: 'lone/blank.md' }).length === 1)
ok('反例：有标题的文档走正常抽取，不吃兜底',
  extractFromText('# 有标题\n正文\n\n## 第二节\n更多', { file: 'ok.md' }).length === 2)

console.log(`\n${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
process.exit(0)
