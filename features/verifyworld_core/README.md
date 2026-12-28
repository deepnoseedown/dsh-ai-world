# 验世界 v0.3（verify_world）模块图

入口：`features/verifyworld.mjs`（DSH 子功能，工具 `sf_verify_world`，只写本地 episode 账本，不写世界）。

## 数据流
```
实体/claim
  → query.mjs 解析显式实体；claim 走 wire_ask → coverage → 吾语 认知_弃权闸
  → verdict.mjs / standing.mjs / prove.mjs / provenance.mjs / attest.mjs / calibration.mjs 取证据
  → cognitive.mjs 调 认知_证据合议裁决
  → verify_card.mjs 组卡 → actions.mjs 给过程/动作/探针 → card_text.mjs 给 AI 可读摘要
  → ledger.mjs 落 episode/反馈/校准；回执 receipt
```

## 文件
- `verifyworld.mjs`：入口编排、工具 schema、错误语义、回执包装。
- `query.mjs`：词面覆盖、显式实体解析（id/标签/裸名/唯一标题片段）。
- `target_resolver.mjs`：claim 候选选择纯函数。
- `standing.mjs`：验证账口径（同 wire_standing 对照一致，待共享实现）。
- `cognitive.mjs`：吾语程序调用（弃权闸/合议裁决）、三路证据映射（s/w 明示）。
- `verify_card.mjs`：证据卡与基础 nextActions。
- `card_text.mjs`：固定 8 行摘要（判决/对象/证据/身份/缺口/下一步/依据址/边界）。
- `actions.mjs`：对象自适应动作、过程步骤、补证探针。
- `ledger.mjs`：episode 账本、反馈、三路权重校准（~/.dsh/wire-verify-episodes.jsonl）。
- `evidence-providers.json` + `registry.mjs`：证据源注册表（只读元数据，8 个内置源）；`sf_verify_sources` 只读查看契约/状态。
- `regression-cases.json`：固定回归 17 条。
- `heldout-cases.json`：泛化检查 3 条。

## 升级
改 `verifyworld_core/*.mjs` 后：`subfeature remove verify_world` → `subfeature install verify_world verifyworld.mjs`（模块用时间戳动态 import）。改后必跑回归：先看 `verdict/target`，再看 `council/cognitiveGate/gaps`。
回滚：旧备份已移入 `E:\DeepSeek 工作区\junk\7lead-20261220\7lead\backup\`，按垃圾仓 TTL 10 天后自动回收。

## 边界（不假装）
- `证成/只有一方/有争议/无从判起` 只表示证据充分度，不是真值。
- 当前 8 个内置源已登记在 `evidence-providers.json`；外部/开源源尚未开放，需先过 license/hash/sandbox/用例准入闸。
- 证据源权重目前按明示规则，反馈样本足够才校准（否则 `calibrated:false`，因子=1）。
