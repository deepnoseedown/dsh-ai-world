# 承压记忆（PBM）· 楚轩部落生产库 v0.3.0

从 `垃圾回收厂/承压记忆` 毕业进 `器/` 的记忆层：覆盖保持日损 + Beta 软信任 + 来源信誉（Beta/BOCPD）+ 分层档案召回 + 可哈希导出。
零外部依赖（Node 内置模块），测试 **10/10**。

## 文件
- `pbm.mjs` — 库 v0.3.0：`createMemory` / `observe` / `verify` / `touch` / `decide` / `archiveList` / `recall` / `promote` / `exportState` / `importState`
- `pbm-cli.mjs` — 状态文件命令行：`init / observe / verify / decide / stats`
- `族忆.mjs` — 楚轩部落运营记忆入口：按多个压力标签查询已验族规
- `族忆.状态.json` — 当前族忆（14 条真实族规，13 已验证 · 1 候选未验；工作区 10 / 档案 14；hash 210e6ca0511c…）
- `pbm.test.mjs` — 属性/单元/CLI/分层/BOCPD 测试 10/10

## 用起来

```powershell
cd "E:\DeepSeek 工作区\知识大陆\楚轩部落\器\承压记忆"
node 族忆.mjs 看
node 族忆.mjs 问 "压账,灵爆"
node 族忆.mjs 问 "链账台,并发"
node 族忆.mjs 问 "骨验,验证" --top 3
```

实测示例：
- `问 压账,灵爆` → 首条 m1：压账后只读工具须沿压账承前头读封卷（trat 0.67，已验证）
- `问 链账台,并发` → 首条 m5：链账台必须与链账共用数据文件锁（trust 0.67，已验证）
- `问 骨验,验证` → m9 已验证 0.67 排前，m12 候选未验 0.50 排后（信任分层可见）

## 写记忆（CLI）
```powershell
node pbm-cli.mjs observe --state 族忆.状态.json --covers "压账,灵爆" --action "规则文字" --source "出处"
node pbm-cli.mjs verify --state 族忆.状态.json --id m15 --pass
node pbm-cli.mjs stats --state 族忆.状态.json
```

## 库 API 三行
```js
import { createMemory } from './pbm.mjs';
const mem = createMemory({ capacity: 10, archive: true, mode: 'bayes', severity: { 并发: 10, 空值: 9 } });
const id = mem.observe({ covers: ['并发', '空值'], action: '规则', source: '出处' });
mem.verify(id, true); mem.decide('并发'); mem.recall('空值'); mem.exportState();
```

## 与实验档案的关系
完整实验 01–11、原始结果与报告在 `楚轩部落\垃圾回收厂\承压记忆\`（`README.md` 为研究总览）。生产目录只放库、CLI、族忆与测试。
主要实证结论（限合成域/72 条真实 JS 表达式）：覆盖保持 + Beta 信任在关键承压上显著胜频率/近因/GA/Ebbinghaus/LRU/LFU；验证者会错时 Beta 软信任优于硬验证；分层档案把 B=8 的终局全对率从 0.325 拉到 0.979，但在线准确率提升有限。
