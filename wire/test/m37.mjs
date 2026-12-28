// M37 回归：重载后不得把历史锚档位逐个补算。
// 旧实现 nextAnchorAt 从 64 固定起步，载入高版本世界后的第一次 update 会用
// while(version >= nextAnchorAt) 反复调用 anchor()；而 anchor() 无参时每次
// 都重算当前全量 checksum。版本越高、实体越多，启动更新越久。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createWorld } from '../world.mjs'

let pass = 0, fail = 0
const ok = (n, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${n}  ${extra}`) }
  else { fail++; console.log(`  FAIL ${n}  ${extra}`) }
}
const E = (id, x) => ({ id, type: 'wall', bbox: [x, 0, 0, 2, 2, 2], material: 3, anchored: true, tags: [], links: [] })
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wire-m37-'))

const w = createWorld({ anchorEvery: 64 })
for (let i = 0; i < 1000; i++) w.add(E('e' + i, i * 3))
const log = path.join(TMP, 'w.log')
const anc = path.join(TMP, 'w.anchors')
w.save(log)
w.saveAnchors(anc)

const w2 = createWorld({ anchorEvery: 64 })
w2.load(log)
w2.loadAnchors(anc)
const before = w2.anchors().length
const versionBefore = w2.worldVersion()
const r1 = w2.update('e0', { material: 9 })
ok('重载后第一次 update 成功', r1 && r1.success === true)
ok('重载不补历史锚档位', w2.anchors().length === before && w2.anchors().every((a) => a.seq <= versionBefore),
  `before=${before} after=${w2.anchors().length}`)

for (let i = 0; i < 12; i++) w2.update('e0', { material: (i % 7) + 1 })
const added = w2.anchors().filter((a) => a.seq > versionBefore)
ok('跨过下一个真实档位时只新增一个锚', added.length === 1, JSON.stringify(added))
ok('新增锚后全部锚仍可验证', w2.verifyAnchors().ok === true, JSON.stringify(w2.verifyAnchors()))

try { fs.rmSync(TMP, { recursive: true, force: true }) } catch (e) { void e }
console.log(`\n${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
process.exit(0)
