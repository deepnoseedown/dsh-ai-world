# Pressure-Bearing Memory (PBM) · v0.3.0

从楚轩部落种子「承压骨架 / 日损 / 留疤 / 可验」长出的零依赖 AI 记忆原型。

**一句话**：记忆条目不是文本块，而是「覆盖哪些压力点 + 严重度 + 来源 + 可验证证据」；容量满时按**信任加权的唯一承压严重度**日损（不删唯一挡坑的），验证结果用 Beta 软信任回写，决策按信任加权投票；状态可带 sha256 导出/导入。

> 位置：`E:\DeepSeek 工作区\知识大陆\楚轩部落\垃圾回收厂\承压记忆\`（全部研究文件都在部落内，本目录零外部依赖，仅用 Node 内置模块）。

## Quick start · 库

```js
import { createMemory } from './pbm.mjs';
const mem = createMemory({ capacity: 12, mode: 'bayes', sourceTrust: true, severity: { p1: 10, p2: 1 } });
const id = mem.observe({ covers: ['p1', 'p2'], action: 'A', source: 'docA' });
mem.verify(id, true);                    // 外部验证通过：Beta α+1，来源信誉也更新
mem.decide('p1', 'fallback');            // { action, tied, totalWeight, supporters, ... }
mem.stats(); mem.coverage(); mem.list();
const st = mem.exportState();            // 带 sha256 的完整状态
const m2 = createMemory(); m2.importState(st); // 篡改任一字段即 hash mismatch 拒收
```

- `mode:'bayes'`：条目 Beta(α,β) 软信任；`mode:'plain'`：无验证/无信任基线（纯覆盖+严重度日损）。
- `sourceTrust:true`：条目权重 = 条目 Beta 均值 × 来源信誉；默认 `false`。
- `sourceMode:'beta'`（默认）累积来源 Beta；`sourceMode:'bocpd'` 用 Beta-Bernoulli 贝叶斯在线变点检测（`bocpdHazard` 默认 1/100），来源翻脸后快速降权。
- `verify(id, passed)`：验证会同时更新条目与来源的 Beta 计数；不永久拉黑。
- 决策：对覆盖某压力点的条目按 `weight × (1 + hits×0.25)` 加权投票，平票回退。
- 导出/导入：稳定序列化 + sha256 校验；版本不符拒收。
- `archive:true`（v0.3.0）：外部档案保留所有观察过的条目（含被工作区淘汰的），工作区仍只有 `capacity` 槽；`recall(pressure,{limit})` 按信任从档案召回，`promote(id)` 提升进工作区，`archiveList()` 看全部档案；导出/导入保留工作区/档案分层。

## Quick start · CLI

```powershell
node pbm-cli.mjs init --state pbm-state.json --capacity 12 --mode bayes --severity-json '{"p1":10,"p2":1}'
node pbm-cli.mjs observe --state pbm-state.json --covers p1,p2 --action yes --source docA
node pbm-cli.mjs verify  --state pbm-state.json --id m1 --pass
node pbm-cli.mjs decide  --state pbm-state.json --pressure p1 --fallback "?"
node pbm-cli.mjs stats   --state pbm-state.json
```

## 测试

```powershell
node --test pbm.test.mjs
```

当前 **8/8 过**：去重与容量硬上限、plain 模式覆盖保护、Beta/来源信任传播、决策平票回退、导出/导入哈希与篡改拒收、25 组随机压力不变量、CLI 状态文件闭环。

## 真实运行时基准（带强基线）

```powershell
node bench_vm_semantics.mjs
```

72 条真实 JS/Node 表达式、真值/验证由 Node `vm` 实跑；10 seeds、毒率 .35、B∈{12,24,36}，对比 PBM-Bayes / PBM-Plain / Bayes-LRU / Bayes-LFU / Bayes-SevLFU（所有基线享有同样的真实 Node 验证与 Beta 信任）。关键结果：B=12 关键准确率 PBM-Bayes 0.736±0.049 vs Bayes-SevLFU 0.443±0.077 / LRU/LFU 0.039；B=36 关键准确率 PBM-Bayes 0.734 vs PBM-Plain 0.337 / LRU 0.164。详见 `实验08·真实语义基准强基线.md`。

## 分层记忆与档案召回（Exp11）

```powershell
node bench_vm_tiered.mjs
```

真实 Node 运行时 72 条表达式、毒率 .35、B∈{8,12,24}。档案 + 信任召回 + 可信门控读出，对比纯工作区：B=8 终局全对率 **0.979±0.015 vs 0.325±0.030**（+65.42pp [63.61,67.64]），B=12 0.986 vs 0.361，B=24 0.986 vs 0.450；关键准确率 B=8 +8.11pp、B=12 +5.92pp、B=24 持平。但**在线平均准确率**只提升 ~1pp：档案成熟后终局召回很强，在线流仍受验证带宽/工作区抖动限制；Untrusted 与 Trust 召回几乎无差别（本流真候选多于毒）。详见 `实验11·分层记忆与档案召回.md`。

## 来源信誉与 BOCPD（Exp10）

```powershell
node bench_vm_sources_bocpd.mjs
```

真实 Node 运行时验证 + 多来源（4 好 2 坏，静态坏源 vs sleeper）。静态坏源下来源信誉让前半准确率 +6.88pp、后半关键准确率 +13.35pp、终末假条目 .204→.004。sleeper 下累积 Beta 坏源信任被骗到 .717，BOCPD 压到 .398（−31.97pp [−40.65,−21.70]）；后半关键准确率 .972 vs .964、终末假条目 .108 vs .146（ε=.20）。BOCPD 改进了来源诊断，但条目级 Beta 验证已承担大部分防御，决策层收益有限。详见 `实验10·BOCPD来源信誉.md`。

## 文献强基线对照（Exp09）

```powershell
node bench_vm_literature.mjs
```

在 72 条真实 JS/Node 语义表达式上，给 Generative Agents 式 (近因+重要性+信任) 与 MemoryBank/Ebbinghaus 式衰减基线同样的真实 Node 验证与 Beta 信任。结果：B=12 关键准确率 PBM-Bayes **0.729±0.047** vs GA 0.312±0.035 / Ebbinghaus 0.105±0.052；B=36 关键准确率 PBM 0.726 vs GA 0.492 / Ebbinghaus 0.328，但 Ebbinghaus 总准确率 0.456 反超 PBM 0.401——严重度优先换关键覆盖，不是平均命中最优。详见 `实验09·文献基线对照.md`。

## 真实验证锚 benchmark

```powershell
node exp07_real_verify.mjs
```

36 条真实 JS 语义表达式，真值由 Node `vm.runInNewContext` 实际求值；每次验证真的重跑表达式比对预测（非合成 oracle）。毒率 0.35、12 seeds、B=36（接线测试）：

| 方法 | 决策准确率 | 关键表达式准确率 | 终局 36 条全对率 |
|---|---|---|---|
| PBM-Bayes + 真实 Node 验证 | **0.922±0.015** | **0.916±0.031** | **0.958** |
| PBM-NoVerify（plain） | 0.420±0.026 | 0.340±0.063 | 0.414 |

## 研究结论（全部在合成域，除非注明）

- **Exp01 稀有承压 + 漂移**：覆盖保护 + 严重度 + 去重，B=12 下关键覆盖 98.75%±1.08%，强基线 SevLFU 77.08%±4.45%；消融显示严重度加权牺牲平均命中（−3.00pp）换关键覆盖（+4.79pp）。`pbm_lab.mjs`
- **Exp01 休眠—复发 / 疤库**：压缩疤库占 1 槽，把修复期活跃覆盖从 10.62% 拉回 43.39%，休眠复发覆盖保持 100%。
- **Exp02 投毒**：无验证时 PBM 被高严重度假情报绑架（毒率 .35 下 85.8% 保留条目为假，准确率 .142）；验证锚 + 疤库后同条件 PBM-Q .932。
- **Exp03 噪声验证者**：硬验证遇 oracle 错误脆断（毒率 .35，ε=.10 时 .688；ε=.30 时 .421）；Beta 软信任退化平滑（.865 / .742），ε≥.05 后显著更优。软信任无毒也有成本（.930 vs 硬验证 .958），且仍留约 50% 假条目（低权重压住）。
- **Exp04 主动抽查（负结果）**：按 Beta 方差×影响面主动抽查未显著优于被动抽查；瓶颈是验证带宽不是排队顺序。主动分支已降级不默认启用。
- **Exp05 带宽与试用槽**：带宽 q .25→1 在 ε=.20 下 +11.13pp [8.57, 13.84]，q≥1 饱和；「未验证条目试用槽上限」是坏设计（无毒 q=.5 下 Cap2 0.720 vs 无上限 0.921，−20.11pp），已否决。
- **Exp06 来源信誉**：静态坏源下 SourceBayes 前半段准确率 +2.07~+7.03pp、坏源终末信任 .026–.193、终末假条目 0；但 sleeper（先发真诱饵）把坏源信任骗到 .908，靠条目级 Beta 兜底才没崩。来源信誉不能单独用；固定衰减 λ=.995 太猛、无显著收益。
- **Exp07 真实验证锚**：见上表；端到端接线 `pbm.mjs` 与真实 Node 执行，但候选流与严重度仍为模拟。

## 文件

- 文献：`文献回想与定位.md`（凭记忆整理，未联网核对）
- 库与 CLI：`pbm.mjs`（v0.3.0，含 BOCPD + 分层档案）、`pbm-cli.mjs`、`pbm.test.mjs`、`package.json`
- 复用工具：`vm_suite.mjs`（72 条真实 JS/Node 表达式与真值/验证）
- 实验代码：`pbm_lab.mjs`（01）、`bench_vm_semantics.mjs`（08）、`bench_vm_literature.mjs`（09）、`bench_vm_sources_bocpd.mjs`（10）、`bench_vm_tiered.mjs`（11）、`exp02_poison.mjs`、`exp03_noisy_verifier.mjs`、`exp04_active_verify.mjs`、`exp05_bandwidth_slots.mjs`、`exp06_source_reputation.mjs`、`exp07_real_verify.mjs`
- 原始结果：`results_01.json` … `results_11.json`（含逐 seed 原始数组）
- 报告：`实验01·承压记忆.md` … `实验11·分层记忆与档案召回.md`

## 诚实边界

1. 除 Exp07 的验证锚是真实 Node 运行时外，其余全部是合成动作世界：48 压力点、4 动作、人造簇规则与严重度；不是真实用户任务/真实 LLM 回路。
2. Exp07 的候选到达流、严重度、采样仍是模拟；36 条原子 JS 语义是窄域，B=36 是接线测试非容量压力测试。
3. 验证噪声建模是独立同分布翻转；真实世界验证错误有相关性、延迟、系统性偏差。
4. 未测自适应对手、验证器投毒、Source Sybil/伪造来源、长程对话记忆、真实 RAG/agent memory 强基线。
5. 未做外部用户测试；不能宣称真实 AI 记忆有效。下一步要么接真实代码库/工具输出/issue 回放并打强基线，要么砍。
