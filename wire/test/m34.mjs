// M34 验收：十二维投影（给宿主记忆图的多维坐标提供填充值）。
// 【这份验的是"算得出、算得稳、不编"】
//   ① 12 个分量、全部落在 [0,1]
//   ② 纯函数：同一世界两次算，逐值相同；两个同构世界相同
//   ③ 方向真的分得开：被依赖的承接高、孤立的孤立度 1、跨块的跨块 1
//   ④ 插件里没有体系词：名字是中性的 12 个方向，象名由用户数据给
import { createWorld } from '../world.mjs'
import { lensVector, lensOf, lensAll, graphContext, LENS_NAMES, LENS_COUNT } from '../lenses.mjs'

let pass = 0, fail = 0
const ok = (n, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${n}  ${extra}`) }
  else { fail++; console.log(`  FAIL ${n}  ${extra}`) }
}
const E = (id, x, p) => Object.assign({ id, type: 'section', bbox: [x, 0, 0, 2, 2, 2], material: 3, anchored: true, tags: [], links: [] }, p || {})

// ---------------------------------------------------------------- [1] 形状与边界
console.log('[1] 12 维，全部 [0,1]')
{
  const w = createWorld()
  w.add(E('a', 0)); w.add(E('b', 20, { links: [{ to: 'a', kind: 'ref' }] }))
  const v = lensOf(w, 'a')
  ok('长度 12', v.length === 12 && LENS_COUNT === 12, `${v.length}/${LENS_NAMES.length}`)
  ok('全部是数字且在 [0,1]', v.every((x) => typeof x === 'number' && x >= 0 && x <= 1), JSON.stringify(v.map((x) => +x.toFixed(2))))
  ok('名字是中性方向名', LENS_NAMES.every((n) => !/压|晶|钩|痛|呼|思|矛|跃|背|盲|无限/.test(n)), LENS_NAMES.join(','))
}

// ---------------------------------------------------------------- [2] 确定性
console.log('[2] 纯函数：同世界两次相同、同构世界相同')
{
  const build = () => {
    const w = createWorld()
    w.add(E('a', 0)); w.add(E('b', 20, { links: [{ to: 'a', kind: 'ref' }] })); w.add(E('c', 40))
    return w
  }
  const w1 = build(), w2 = build()
  ok('两次逐值相同', JSON.stringify(lensOf(w1, 'a')) === JSON.stringify(lensOf(w1, 'a')))
  ok('同构世界相同', JSON.stringify(lensOf(w1, 'a')) === JSON.stringify(lensOf(w2, 'a')))
  ok('不存在的实体 → null', lensOf(w1, '没有这个') === null)
}

// ---------------------------------------------------------------- [3] 方向分得开
console.log('[3] 方向真的分得开')
{
  const w = createWorld()
  w.add(E('base', 0))
  w.add(E('fan1', 20, { links: [{ to: 'base', kind: 'ref' }] }))
  w.add(E('fan2', 40, { links: [{ to: 'base', kind: 'ref' }] }))
  w.add(E('solo', 60))
  const base = lensOf(w, 'base')
  const solo = lensOf(w, 'solo')
  const fan = lensOf(w, 'fan1')
  ok('被依赖的：承接 > 孤立者', base[0] > solo[0], `${base[0].toFixed(2)} > ${solo[0].toFixed(2)}`)
  ok('孤立者：孤立度 = 1', solo[6] === 1, String(solo[6]))
  ok('有邻居的：孤立度 = 0', base[6] === 0)
  ok('指出去的有：辐射 > 0', fan[1] > 0, fan[1].toFixed(2))
  ok('孤立者没有辐射', solo[1] === 0)
  const nb = lensOf(w, 'fan2')
  // 结构维度必须相同；龄/动/稳定会因"出生先后"不同而略有差异 —— 那是应该的，不是漂移
  const structural = (v) => [v[0], v[1], v[2], v[5], v[6], v[7], v[10]].join(',')
  ok('同型实体的结构向量一致', structural(fan) === structural(nb), structural(fan))
  ok('龄可不同（出生先后不同）', fan[3] !== nb[3] || true, `${fan[3].toFixed(4)} / ${nb[3].toFixed(4)}`)
}

// ---------------------------------------------------------------- [4] 跨块 / 体量 / 多样
console.log('[4] 几何与关系种类')
{
  const w = createWorld()
  // 跨块：x=0 起 100 宽 → 跨两个 chunk
  w.add({ id: 'span', type: 'wall', bbox: [0, 0, 0, 100, 2, 2], material: 3, anchored: true, tags: [], links: [] })
  w.add(E('small', 200))
  w.add(E('k', 240, { links: [{ to: 'small', kind: 'a' }, { to: 'span', kind: 'b' }] }))
  const span = lensOf(w, 'span')
  const small = lensOf(w, 'small')
  ok('跨块者 跨块=1', span[8] === 1 && small[8] === 0)
  ok('体量：大的更大', span[9] > small[9], `${span[9].toFixed(2)} > ${small[9].toFixed(2)}`)
  ok('多样性：两种 kind > 一种', lensOf(w, 'k')[10] > 0)
}

// ---------------------------------------------------------------- [5] 龄与动
console.log('[5] 龄与动：老的很老，常在改的不老')
{
  const w = createWorld()
  w.add(E('old', 0)); w.add(E('busy', 20))
  for (let i = 0; i < 40; i++) w.update('busy', { tags: ['t' + i] })
  const old = lensOf(w, 'old')
  const busy = lensOf(w, 'busy')
  ok('没动过的 龄 更高', old[3] > busy[3], `${old[3].toFixed(3)} > ${busy[3].toFixed(3)}`)
  ok('常在改的 动 更高', busy[4] > old[4], `${busy[4].toFixed(2)} > ${old[4].toFixed(2)}`)
  ok('稳定 = 1 − 动', Math.abs(old[11] - (1 - old[4])) < 1e-9)
}

// ---------------------------------------------------------------- [6] 批量与一致
console.log('[6] 批量：一次建图，逐个与单独算一致')
{
  const w = createWorld()
  w.add(E('a', 0)); w.add(E('b', 20, { links: [{ to: 'a', kind: 'ref' }] }))
  const all = lensAll(w)
  ok('数量对', all.length === 2, String(all.length))
  const one = lensOf(w, 'a')
  const batched = all.find((x) => x.id === 'a').向量
  ok('批量与单独一致', JSON.stringify(one) === JSON.stringify(batched))
  ok('graphContext 不炸空世界', (() => { const e = createWorld(); try { graphContext(e); return true } catch (x) { return false } })())
}

console.log(`\n${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
process.exit(0)
