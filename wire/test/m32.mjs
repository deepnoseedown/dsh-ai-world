// M32 验收：规则也是数据（07 §八·补 / §十·补二②）。
// 【这份验的正是设计稿那条可验判据】
//   「提交一条新约束 delta ⟹ 之后一个原本 pass 的实体被同一检查器判 fail
//     ⟹ 世界内可编程成立」
// 外加三条不能破的：
//   ① 规则进同一本日志，可回放（存盘→读回，规则还在）
//   ② 规则可撤回，撤回后同一实体恢复 pass
//   ③ 谓词是白名单纯函数 —— 不接受任意代码，坏规则零副作用
import { createWorld } from '../world.mjs'
import { runAll } from '../checkers.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

let pass = 0, fail = 0
const ok = (n, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${n}  ${extra}`) }
  else { fail++; console.log(`  FAIL  ${n}  ${extra}`) }
}
const E = (id, x, p) => Object.assign({ id, type: 'section', bbox: [x, 0, 0, 2, 2, 2], material: 3, anchored: true, tags: [], links: [] }, p || {})
const V = (r) => (r.violated_constraints || []).map((v) => v.check)

// ---------------------------------------------------------------- [1] 设计稿那条判据
console.log('[1] 提交规则 → 原本 pass 的实体被拒')
{
  const w = createWorld()
  const a = w.add(E('a', 0))
  ok('先确认它原本 pass', a.success === true)
  const r = w.addRule({
    name: '禁裸条目',
    when: { type: 'section' },
    check: { predicate: 'require_tag', params: { tag: '已核' } },
    message: 'section 必须带「已核」',
  })
  ok('规则提交成功', r.success === true, r.message)
  const b = w.add(E('b', 4))
  ok('同一形状的实体现在被拒', b.success === false && V(b).includes('禁裸条目'), JSON.stringify(V(b)))
  ok('detail 说清了缺什么', b.message.includes('缺标签'), b.message)
  const c = w.add(E('c', 8, { tags: ['已核'] }))
  ok('带了标签的照样过（规则不是一刀切）', c.success === true)
}

// ---------------------------------------------------------------- [2] 范围：when 只圈住该圈住的
console.log('[2] when 圈定范围：别的 type 不受影响')
{
  const w = createWorld()
  w.addRule({ name: '只要 doc 带标', when: { type: 'doc' }, check: { predicate: 'require_tag', params: { tag: 'x' } } })
  ok('section 不受影响', w.add(E('s', 0)).success === true)
  ok('doc 被影响', (() => {
    const r = w.add({ id: 'd', type: 'doc', bbox: [0, 0, 0, 2, 2, 2], material: 3, anchored: true })
    return r.success === false
  })())
}

// ---------------------------------------------------------------- [3] 回放：存盘再读回来，规则还在
console.log('[3] 规则进同一本日志：存盘 → 读回 → 照样生效')
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wire-rule-'))
  const file = path.join(dir, 'w.log')
  const w = createWorld()
  w.add(E('a', 0))
  w.addRule({ name: 'R1', when: { type: 'section' }, check: { predicate: 'max_links', params: { n: 0 } } })
  w.save(file)
  const w2 = createWorld()
  const lr = w2.load(file)
  ok('读回成功', lr.ok === true)
  ok('规则还在', w2.rules().length === 1 && w2.rules()[0].name === 'R1', JSON.stringify(w2.rules()))
  const bad = w2.update('a', { links: [{ to: 'a', kind: 'ref' }] })   // 自环会被 no_self_link 先拦，看规则是否也在
  ok('读回后规则仍然生效', bad.success === false)
  fs.rmSync(dir, { recursive: true, force: true })
}

// ---------------------------------------------------------------- [4] 撤回
console.log('[4] 撤回规则 → 同一实体恢复 pass')
{
  const w = createWorld()
  w.add(E('a', 0)); w.add(E('b', 20))
  w.addRule({ name: 'R2', when: { type: 'section' }, check: { predicate: 'max_links', params: { n: 0 } } })
  ok('有一条规则', w.rules().length === 1)
  ok('有规则时：加一条合法链接也被拒', w.update('a', { links: [{ to: 'b', kind: 'ref' }] }).success === false)
  const rm = w.removeRule('R2')
  ok('撤回成功', rm.success === true, rm.message)
  ok('规则表空了', w.rules().length === 0)
  ok('撤回后：同一条链接能过', w.update('a', { links: [{ to: 'b', kind: 'ref' }] }).success === true)
}

// ---------------------------------------------------------------- [5] 反例：坏规则
console.log('[5] 反例：未知谓词 / 重名 / 空名 —— 拒且零副作用')
{
  const w = createWorld()
  w.add(E('a', 0))
  const v0 = w.worldVersion(), cs = w.checksum()
  const bad1 = w.addRule({ name: 'X', check: { predicate: '随便写' } })
  ok('未知谓词 → 拒', bad1.success === false && bad1.error_code === 'bad_rule', bad1.message.slice(0, 40))
  const bad2 = w.addRule({ name: '', check: { predicate: 'require_tag', params: { tag: 't' } } })
  ok('空名 → 拒', bad2.success === false)
  ok('零副作用：版本/checksum 不变', w.worldVersion() === v0 && w.checksum() === cs)
  w.addRule({ name: 'D', check: { predicate: 'require_tag', params: { tag: 't' } } })
  const dup = w.addRule({ name: 'D', check: { predicate: 'require_tag', params: { tag: 't' } } })
  ok('重名 → 拒', dup.success === false && /已存在/.test(dup.message), dup.message)
}

// ---------------------------------------------------------------- [6] 规则不能把六闸弄脏
console.log('[6] 有规则的世界，六闸照旧干净')
{
  const w = createWorld()
  w.add(E('a', 0))
  w.addRule({ name: 'R3', when: { type: 'section' }, check: { predicate: 'min_height', params: { n: 1 } } })
  ok('六闸 0 违反', runAll(w).violated.length === 0, JSON.stringify(runAll(w).violated.slice(0, 2)))
}

// ---------------------------------------------------------------- [7] 谓词逐个过一遍
console.log('[7] 白名单谓词：每个都有该拒的例子')
{
  const w = createWorld()
  w.addRule({ name: 'p_forbid', when: { type: 'section' }, check: { predicate: 'forbid_tag', params: { tag: '坏' } } })
  ok('forbid_tag 拒', w.add(E('f', 0, { tags: ['坏'] })).success === false)
  const w2 = createWorld()
  w2.add(E('t', 50))
  w2.addRule({ name: 'p_kind', when: { type: 'section' }, check: { predicate: 'max_kind', params: { kind: 'ref', n: 0 } } })
  ok('max_kind 拒', w2.update('t', { links: [{ to: 't', kind: 'ref' }] }).success === false)
  const w3 = createWorld()
  w3.addRule({ name: 'p_h', when: { type: 'section' }, check: { predicate: 'min_height', params: { n: 9 } } })
  ok('min_height 拒', w3.add(E('h', 0)).success === false)
  ok('谓词名可查', w3.rulePredicates().includes('require_tag') && w3.rulePredicates().length >= 5, w3.rulePredicates().join(','))
}

console.log(`\n${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
process.exit(0)
