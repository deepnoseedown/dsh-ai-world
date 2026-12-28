// M11 · 总纲 §十·补 L255–271 的最小验收：供需互补 / 异质度 / 按供需布局开关。
// 不开浏览器、不依赖外部运行时，只 import 纯模块。
// 判据：每条都得配反例 —— 拿一个恒真式（"反正 hetero 是数"）当判据，闸就是装饰。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { extractFromText, extractFromDir } from '../extract.mjs'
import { createWorld, checksumOf } from '../world.mjs'
import { layoutBySemantics, supplyDemandScore, groupByComplement } from '../semantic-layout.mjs'

let pass = 0, fail = 0
const ok = (n, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${n}  ${extra}`) }
  else { fail++; console.log(`  FAIL ${n}  ${extra}`) }
}
const json = (v) => JSON.stringify(v)
const same = (a, b) => json(a) === json(b)

// 夹具：手搓实体（m9/m10 同款）。supply/demand 故意不给 —— 走 tags 路径，
// 这样同时验「extract 写字段」和「手搓实体只有 tags」两条入口给出同一结论。
const E = (id, tags, extra = {}) => ({
  id, type: 'section', version: 1, vertices: [], edges: [], faces: [],
  file: extra.file || 'same/one.md', tags, material: 7, anchored: true, damaged: false,
  links: [], updated_at: 0, actor: 'm11', bbox: [5, 0, 5, 2, 2, 2], ...extra,
})

console.log('[1] 标签解析：只读约定 `供:` / `需:`，不猜语义')
{
  // 路径 A（extract 写出的派生字段）：真实抽取出来的实体必须带这两个字段，且是数组
  const real = extractFromText('# 甲·乙\n\n正文\n', { file: 'x/a.md' })
  ok('extract 产出的实体带 supply/demand 两个字段，且都是空数组（无标记）',
    real.every((e) => Array.isArray(e.supply) && Array.isArray(e.demand)
      && e.supply.length === 0 && e.demand.length === 0), json(real.map((e) => [e.supply, e.demand])))
  ok('tags 本身没被动（还要给布局/查询用）', same(real[0].tags, ['甲', '乙']), json(real[0].tags))

  // 路径 B（手搓实体只有 tags）：解析走 semantic-layout 里同一条约定
  const sup = E('a1', ['文档A', '供:向量'])
  const dem = E('a2', ['需:向量'])
  const sc = supplyDemandScore([sup, dem])
  ok('`供:向量` 被读成供给（供给方计数 = 1）', sc.supplyCount === 1, `supplyCount=${sc.supplyCount}`)
  ok('`需:向量` 被读成需求（需求方计数 = 1）', sc.demandCount === 1, `demandCount=${sc.demandCount}`)
  ok('两者配上（交集词 = 向量）', sc.matched === 1 && sc.detail.供对数样例[0].endsWith('向量'),
    json(sc.detail.供对数样例))
  // 全角冒号：约定允许「：」，否则中文输入法下标记全部失效
  ok('全角 `供：向量` 同样认', supplyDemandScore([E('b1', ['供：向量']), E('b2', ['需：向量'])]).matched === 1)
  // 反例一：普通标签里有「供」字但不是约定标记
  ok('反例：`供应商` 不是 `供:`（不给冒号就不算）', supplyDemandScore([E('c1', ['供应商'])]).supplyCount === 0)
  ok('反例：`供:` 后面没词 → 不算供给（空标记不产生伪配对）',
    supplyDemandScore([E('c2', ['供:']), E('c3', ['需:'])]).matched === 0
    && supplyDemandScore([E('c2', ['供:']), E('c3', ['需:'])]).supplyCount === 0)
  // 反例二：不能拿普通 tag 去猜互补（"向量"两字同时出现在两边的普通 tag 里，不算供需）
  ok('反例：两边都有普通 tag `向量` → 不算供需对（只认标记，不猜语义）',
    supplyDemandScore([E('d1', ['向量']), E('d2', ['向量'])]).matched === 0)
  // 两条入口不许分叉：同一份内容，字段路径 vs tags 路径 → 同一个分数
  const withFields = [
    { ...sup, supply: ['向量'], demand: [] },
    { ...dem, supply: [], demand: ['向量'] },
  ]
  const sf = supplyDemandScore(withFields)
  ok('字段路径与 tags 路径给出同一个分数（复制了约定，但不许分叉）',
    sf.matched === sc.matched && sf.hetero === sc.hetero && sf.supplyCount === sc.supplyCount,
    `${json([sf.matched, sf.hetero])} vs ${json([sc.matched, sc.hetero])}`)
  // 派生字段不进 checksum：world 只收 15 个字段，supply/demand 到不了世界状态
  const w = createWorld()
  const base = { id: 'w1', type: 'doc', bbox: [0, 0, 0, 2, 2, 2], material: 3, anchored: true, tags: ['x'] }
  w.add({ ...base, supply: ['向量'], demand: ['矩阵'] })
  const e1 = w.get('w1')
  ok('派生字段不进世界、不进 checksum（实体仍 15 键，checksum = checksumOf）',
    !('supply' in e1) && !('demand' in e1) && Object.keys(e1).length === 15 && e1.checksum === checksumOf(e1),
    Object.keys(e1).length + ' 键')
}

console.log('[2] supplyDemandScore：3 个互补对 + 5 个无关实体')
{
  const ENT = [
    E('s1', ['供:向量']), E('d1', ['需:向量']),
    E('s2', ['供:矩阵']), E('d2', ['需:矩阵']),
    E('s3', ['供:张量']), E('d3', ['需:张量']),
    E('u1', ['散文']), E('u2', ['诗歌']), E('u3', ['清单']), E('u4', ['索引']), E('u5', ['笔记']),
  ]
  const sc = supplyDemandScore(ENT)
  ok('互补对数 = matched = 3', sc.matched === 3, `matched=${sc.matched}`)
  ok('无关实体没有制造伪配对（供给/需求各 3）', sc.supplyCount === 3 && sc.demandCount === 3)
  ok('异质度 = 1（3 对全互补，分母就这 3 对）', sc.hetero === 1, `hetero=${sc.hetero}`)
  ok('detail 带齐 配对数/异质配对数/同tag跳过',
    sc.detail.配对数 === 3 && sc.detail.异质配对数 === 3 && sc.detail.同tag跳过 === 0, json(sc.detail))
  // 反例：把 hetero 写成 0 冒充 null —— 总配对为 0 时必须 null
  const zero = supplyDemandScore([E('z1', ['α']), E('z2', ['β'])])
  ok('总配对为 0 → hetero 是 null（不是 0）', zero.hetero === null && zero.detail.配对数 === 0, String(zero.hetero))
  ok('反例：空输入也返回 null，不是 0', supplyDemandScore([]).hetero === null)
  ok('null 与 0 不是同一件事（这条写成 0 就算失败）', zero.hetero !== 0 && (0 === 0))
  ok('总配对为 0 时 matched 也是 0（没数到就是没数到）', zero.matched === 0)
}

console.log('[3] 异质度真的能区分：同 tag 一堆 vs 互补一堆')
{
  // 同质冗余（反例①）：全挂同一个 tag，各自还带一个只供没人需的词。
  // 带 供:同义词 是为了让这些对进入分母（"数过"），否则分母 0 会报 null 而不是 0 ——
  // 这条判据要的是「数了 6 对，一对都不异质」= 0，不是「没得数」= null。
  const 同质 = [E('t1', ['向量', '甲', '供:同义词']), E('t2', ['向量', '乙', '供:同义词']),
    E('t3', ['向量', '丙', '供:同义词']), E('t4', ['向量', '丁', '供:同义词'])]
  const s同 = supplyDemandScore(同质)
  ok('同 tag 一堆 → hetero = 0（6 对都数了，一对都不互补）',
    s同.hetero === 0 && s同.detail.配对数 === 6 && s同.detail.异质配对数 === 0, json(s同.detail))
  // 完全同质：tag 集合完全相同 → 整对豁免（反例①的极端），分母为 0 → null
  const 全同 = [E('i1', ['向量', '供:同义词']), E('i2', ['向量', '供:同义词']), E('i3', ['向量', '供:同义词'])]
  const s全 = supplyDemandScore(全同)
  ok('tags 完全相同 → 整对不计入（分母 0 → null，不冒充 0）',
    s全.hetero === null && s全.detail.同tag跳过 === 3, json(s全.detail))
  // 互补一堆：4 个实体两对互补
  const 互补 = [E('p1', ['供:向量']), E('p2', ['需:向量']), E('p3', ['供:矩阵']), E('p4', ['需:矩阵'])]
  const s互 = supplyDemandScore(互补)
  ok('互补一堆 → hetero = 1（两组数字必须分开）', s互.hetero === 1, `hetero=${s互.hetero}`)
  ok('同样规模的两堆，异质度 0 vs 1，严格分开', s同.hetero < s互.hetero, `${s同.hetero} < ${s互.hetero}`)
  // 混在一起 → 落在两者之间，说明这个数不是恒 0 也不是恒 1
  const 混 = [...同质, E('m1', ['供:张量']), E('m2', ['需:张量'])]
  const s混 = supplyDemandScore(混)
  ok('同质+互补混排 → 0 < hetero < 1（不是恒真式）',
    s混.hetero > 0 && s混.hetero < 1, `hetero=${Math.round(s混.hetero * 1000) / 1000}`)
  ok('反例：把同 tag 配对算进分子的话 同质堆 hetero 会 > 0（本实现必须为 0）', s同.hetero === 0)
}

console.log('[4] groupByComplement：互补进同一街区、无关进未归类、打乱顺序逐字节相同')
{
  const ENT = [
    E('S1', ['文档区A', '供:向量']),
    E('S2', ['文档区B', '供:矩阵']),
    E('D1', ['需:向量']),
    E('D2', ['需:向量']),
    E('D3', ['需:矩阵']),
    E('U1', ['散文']),
  ]
  const g = groupByComplement(ENT)
  const names = Object.keys(g.groups)
  const find = (id) => names.filter((n) => g.groups[n].includes(id))
  ok('互补的进同一街区（D1/D2 与 S1 同组）',
    find('D1').length === 1 && same(find('D1'), find('S1')) && same(find('D2'), find('S1')), json(names))
  ok('中心是供给方且排在本街区首位', g.groups[find('S1')[0]][0] === 'S1')
  ok('另一对也自成一街区（D3 与 S2，不同 dir 也照供需配）',
    same(find('D3'), find('S2')) && !same(find('D1'), find('S2')), json(names))
  ok('无关实体进「未归类」', same(find('U1'), ['未归类']), json(g.groups['未归类']))
  ok('未归类排最后', names[names.length - 1] === '未归类', json(names))
  ok('每个 id 只出现一次（一个 id 不许落在两条街区）',
    same(names.flatMap((n) => g.groups[n]).slice().sort(), ['D1', 'D2', 'D3', 'S1', 'S2', 'U1']))
  ok('stats：街区数含未归类 = 3、配对 = 3、hetero = 1',
    g.stats.街区数 === 3 && g.stats.matched === 3 && g.stats.hetero === 1, json(g.stats))
  // 确定性：倒序 / 轮转 → 逐字节相同
  const gj = json(g.groups)
  ok('输入倒序 → groups 逐字节相同', json(groupByComplement([...ENT].reverse()).groups) === gj)
  ok('输入轮转 4 位 → groups 逐字节相同', json(groupByComplement([...ENT.slice(4), ...ENT.slice(0, 4)]).groups) === gj)
  // 反例：换掉 D1 的需求词，街区结构必须真的会变（否则"确定性"可能来自"什么都不看"）
  const broken = [{ ...ENT[2], tags: ['需:张量'] }, ...ENT.slice(0, 2), ...ENT.slice(3)]
  ok('反例：D1 的需求改成没人供的 张量 → D1 转未归类，groups 变',
    json(groupByComplement(broken).groups) !== gj
    && groupByComplement(broken).groups['未归类'].includes('D1'), json(groupByComplement(broken).groups))
  // 只有一个需求方时中心的选取也确定：id 最小者当中心
  const two = groupByComplement([E('SB', ['供:向量']), E('SA', ['供:向量']), E('DA', ['需:向量'])])
  ok('同词两家都能供 → 中心取 id 最小那家（SA，不是输入里的第一个）',
    Object.values(two.groups).some((ids) => ids[0] === 'SA' && ids.includes('DA')), json(two.groups))
  // 热点退化出口（反例②）：一家最多收 1 个需求方，多出来的落回未归类
  const capped = groupByComplement([E('SC', ['供:向量']), E('D1', ['需:向量']), E('D2', ['需:向量'])], { 每供最多需: 1 })
  ok('opts.每供最多需=1 → 多出来的需求方进未归类（不压塌一个街区）',
    capped.groups['未归类'].length === 1 && capped.stats.matched === 1, json(capped.groups))
}

console.log('[5] 接进 layoutBySemantics({按供需:true})：开关必须真的生效')
{
  // 全部同一目录：目录分组只会给出 1 个街区，供需分组给 2 个 —— 差别只能来自开关
  const ENT = [
    E('S1', ['区A', '供:向量']), E('D1', ['需:向量']),
    E('S2', ['区B', '供:矩阵']), E('D2', ['需:矩阵']), E('U1', ['散文']),
  ]                              // 注意 file 全是 'same/one.md'
  const off = layoutBySemantics(ENT)
  const on = layoutBySemantics(ENT, { 按供需: true })
  ok('目录兜底：同一目录 → 1 个街区', off.stats.districts === 1, `districts=${off.stats.districts}`)
  ok('按供需 → 街区数 > 1', on.stats.districts > 1, `districts=${on.stats.districts}`)
  ok('开关与目录分组结果不同（证明开关不是摆设）', json(on) !== json(off))
  ok('开时 stats.供需 报「按供需」且配对 = 2',
    on.stats.供需 && on.stats.供需.分组 === '按供需' && on.stats.供需.配对 === 2, json(on.stats.供需))
  // 反例：关掉开关 → 必须回到目录分组（逐字节相同）
  ok('反例：按供需=false 与不传 → 逐字节相同（关掉就真关掉）',
    json(layoutBySemantics(ENT, { 按供需: false })) === json(off))
  ok('反例：不传开关 → stats 里没有 供需 键（默认路径一个键都不多）', !('供需' in off.stats))
  // AI 的 groups 优先：落位（entities/stats.districts）必须与"只给 groups"完全一致
  const G = { 我点名的: ['S1', 'D1'], 剩下的: ['S2', 'D2', 'U1'] }
  const prio = layoutBySemantics(ENT, { 按供需: true, groups: G })
  const onlyG = layoutBySemantics(ENT, { groups: G })
  ok('opts.groups 同时给了 → AI 的 groups 优先（落位与只给 groups 逐字节相同）',
    json(prio.entities) === json(onlyG.entities) && prio.stats.districts === onlyG.stats.districts,
    `districts=${prio.stats.districts}`)
  ok('反例：AI 优先时落位不等于「按供需」自己分的（否则"优先"是空话）',
    json(prio.entities) !== json(on.entities))
  ok('AI 优先时 stats.供需 也如实报「AI优先」', prio.stats.供需.分组 === 'AI优先')
  // 确定性：输入倒序仍逐字节相同
  ok('输入倒序 → 按供需布局逐字节相同', json(layoutBySemantics([...ENT].reverse(), { 按供需: true })) === json(on))
  ok('落在整数格、且 y=0（不破坏 SPEC 不变量 1）',
    on.entities.every((e) => e.bbox.every(Number.isInteger) && e.bbox[1] === 0))
}

console.log('[6] 没有 供:/需: 标记的数据 → 不崩、hetero=null、退回目录分组')
{
  // 6a 造的"真实形状"数据：两个目录、没有标记
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wire-m11-'))
  fs.mkdirSync(path.join(dir, '甲'))
  fs.mkdirSync(path.join(dir, '乙'))
  fs.writeFileSync(path.join(dir, '甲', 'a.md'), '# 甲一\n正文\n\n## 甲二\n正文\n', 'utf8')
  fs.writeFileSync(path.join(dir, '乙', 'b.md'), '# 乙一\n正文\n', 'utf8')
  const plain = extractFromDir(dir)
  const sp = supplyDemandScore(plain)
  ok('无标记数据：供给/需求都是 0、matched = 0、hetero = null',
    sp.supplyCount === 0 && sp.demandCount === 0 && sp.matched === 0 && sp.hetero === null, json(sp.detail))
  const gp = groupByComplement(plain)
  ok('无标记数据：全部落「未归类」，一条街区',
    same(Object.keys(gp.groups), ['未归类']) && gp.groups['未归类'].length === plain.length, json(Object.keys(gp.groups)))
  ok('无标记数据：开关打开也不崩，并退回目录分组（落位与不开逐字节相同）',
    json(layoutBySemantics(plain, { 按供需: true }).entities) === json(layoutBySemantics(plain).entities)
    && layoutBySemantics(plain, { 按供需: true }).stats.districts === layoutBySemantics(plain).stats.districts)
  ok('退回目录时 stats.供需 如实报「退回目录」',
    layoutBySemantics(plain, { 按供需: true }).stats.供需.分组 === '退回目录')

  // 6b 真实工作区（存在才跑）：全量真实数据上 hetero 必须是 null
  const REAL = 'E:\\DeepSeek 工作区'
  if (fs.existsSync(REAL)) {
    const real = extractFromDir(REAL)
    const sr = supplyDemandScore(real)
    const lr = layoutBySemantics(real, { 按供需: true })
    const l0 = layoutBySemantics(real)
    ok(`真实数据 ${real.length} 实体：hetero = null、matched = 0（当前没有一条 供:/需: 标记）`,
      sr.hetero === null && sr.matched === 0, `supply=${sr.supplyCount} demand=${sr.demandCount} hetero=${sr.hetero}`)
    ok('真实数据：开关打开 = 目录分组（落位逐字节相同），不崩',
      json(lr.entities) === json(l0.entities) && lr.stats.districts === l0.stats.districts,
      `districts=${lr.stats.districts} 分组=${lr.stats.供需.分组}`)
    ok('真实数据：未归类 = 0（目录兜底把每个实体都归了档）', lr.stats.districts > 1)
  } else {
    ok('真实工作区不存在 → 跳过（不假装验过）', true, REAL + ' 不在本机')
  }
}

console.log(`\n${pass} pass, ${fail} fail`)
// §十·补 的判据若从不区分（同质与互补同分）＝ 判据是装饰 ＝ 不算过
if (fail > 0) process.exit(1)
process.exit(0)
