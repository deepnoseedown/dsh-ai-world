# 学科发展学·经验卡 002：存储改造后逐篇准入走 docImport

> 修正（2026-12-27）：文中「补问句/问句标签」已废止；wire_ask 改走 `_主题.json` 主题同义词，不写「问句:」标签（见经验卡013）。

- 卡号：002
- 日期：2026-12-26
- 阶段：落卷（第 5 步）
- 题型：批量摄取 · 存储改造后逐篇准入
- 招法：先定界一个目录 → 哈希+全文10-gram 去重 → 逐篇：读→候选JSON→sf_intake_preflight→_摄取管道 稿→sf_intake_grade→wire_admit→sf_diancang_import→wire_tag→wire_link→wire_ask→_摄取账→删候选。
- 判据：preflight 可入；grade 种子；docImport created=1文档根+k节；wire_ask 初测 top3 命中；账行+1；sf_health 全绿。
- 坑：①存储改造后 wire_place 预演报「会新增1253」= 旧 md 被 extractFromDir 重抽（楚轩部落1146），不能确认；改走 sf_diancang_import。②可问率主数只认初测；补问句后的 8/8 单列。③稿首行要加 `# <文档名>`，docImport 才建 1卷+k节；只有 `##` 时整篇只 1 节点。④坐标用 wire_tag 加 断:衡、界:认知；_坐标.json 的标题键可能对不上短名。⑤成功后删候选文件；账必写。
- 证据：4批15候选，种子15/15；初测 0/8、3/8、3/8、3/8；补后 8/8；v187428→187876；_摄取账 11→15 行。
- 来源：信息摄取；lead；2026-12-26。
- 通用性：把「存储改造」换成「某次存储迁移」仍成立 → 收。
