# wire/ —— 第六个模块：知识显形（线框知识世界）

> 插件的第六个模式。前五个管「看得见的天气和一个方块世界」，这个管**把读得到的东西变成能验证的结构**。
> 总纲在 `E:\DeepSeek 工作区\创世大陆-交接\07-线框沙盒架构总·定稿.md`。

## 一句话

**建造模式：意图 → 形状（人眼看）；知识显形：知识 → 结构（机器验）。**

## 文件表

| 文件 | 是什么 | 谁读 |
|---|---|---|
| `SPEC.md` | 冻结规格：七条不变量、接口签名 | 人 / 子智能体 |
| `world.mjs` | 契约层：实体十五字段、追加式 delta、规范化 checksum、墓碑删除 | Node + 浏览器 |
| `checkers.mjs` | 六个硬门检查器，全跑不短路 | Node + 浏览器 |
| `chunk.mjs` | chunk 口径：坐标网格切块、跨块实体归主块 | Node + 浏览器 |
| `layout.mjs` | 布局解冲突：哈希落点撞了就确定性试探 | Node + 浏览器 |
| `semantic-layout.mjs` | 语义分区：分组/目录 → 街区，二维铺开、带街宽 | Node + 浏览器 |
| `render-data.mjs` | 实体 → 点/线顶点数据（纯数据，不碰 GL） | Node + 浏览器 |
| `gl.mjs` | WebGL：实心地基（片元棋盘格）→ 网格 → 角点 → 立方体边 → 链，五趟 | 浏览器 |
| `extract.mjs` | 文本 → 实体（md 标题=实体，引用=链） | **仅 Node**（要读盘） |
| `ingest.mjs` | 命令行驱动：目录 → 世界 → 统计 | Node |
| `m1..m6.mjs` | 六组验收（§九、检查器、抽取、chunk、布局、顶点） | Node |
| `gl.selftest.mjs` | 用假 GL 跑通 init/上传/绘制，验证「不重复上传」 | Node |

## 数据流

```
工作区 .md/.txt
   ↓ extract.mjs        标题 → 实体，[[引用]] → 链（id/坐标全确定性）
   ↓ layout.mjs         哈希落点会撞格，确定性地推开
   ↓ world.mjs          写进世界，每条改动 = 一条 delta
   ↓ checkers.mjs       六个闸全跑，不合格的点名
   ↓ （工具 wire_ingest 把紧凑字段推给页面，1MB 通道上限）
   ↓ render-data.mjs    实体 → 点（xyz+rgb）+ 线（两端 xyz）
   ↓ gl.mjs             加性混合画出来，不排序、不写深度
```

**抽取只在 Node 侧做**：浏览器没有文件系统权限。页面只接收已经算好的实体。

## 七条不变量（破一条就重来）

见 `SPEC.md`。最容易被违反的三条，抄在这里：

1. **坐标必须整数格** —— 浮点会毁 checksum（实测 0.1+0.2 ≠ 0.3）
2. **一条 delta 就是全部状态** —— 构造函数里不许塞默认值，默认值是第二个写入口
3. **checksum 只走 `canonical()`** —— 不许用 `JSON.stringify`（键顺序敏感）

## 怎么测

```powershell
$N = "C:\Users\88888888\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe"
cd C:\Users\88888888\.dsh\profiles\desktop\local-packages\dsh-ai-world\wire\test
& $N m1.mjs             # 41  §九 验收：一次增删改 + 一条会拒绝的规则 + 存盘读回一致
& $N m2.mjs             # 51  六检查器：各配一个必报 + 一个不该报
& $N m3.mjs             # 59  文本→实体：确定性、正方体边长、悬空不伪造
& $N m4.mjs             # 17  chunk：归属、引用、卸载语义
& $N m5.mjs             # 9   布局解冲突
& $N m6.mjs             # 46  立方体角点/边
& $N m7.mjs             # 101 B 契约 7 字段 + query/edit/validate + schema_version
& $N m8.mjs             # 58  chunk 加载/卸载：持久真相 ≠ 运行时视图
& $N m9.mjs             # 82  语义分区：街区二维铺开、宽深比、确定性
& $N gl.selftest.mjs    # 164 假 GL：五趟绘制、上传次数必须是 1、跨距锁
```

**合计 628 条，全绿。**

**每条判据都配了反例** —— 这是这个项目的规矩，没有反例的检查迟早退化成假警报机器。

## 宿主接线（加新东西时照这个改，一共四处）

| 位置 | 改什么 |
|---|---|
| `index.js` `ROUTES` | 浏览器要读的 `.mjs` 每个点名一行（白名单，不遍历目录） |
| `index.js` 工具注册 | `wire_ingest`（推页面）/ `wire_gate`（只回结论） |
| `client/index.js` | 第六个按钮 `🕸 知识显形` + `ensureWireModule()`（ESM 懒加载）+ `applyWireLoad` |
| `static/ocean-engine.js` | `showWire` 开关、`updateCamera` 分支、`drawScene` 里一段 draw（自设自还原） |

**改完静态文件必须把 `client/index.js` 的 `VERSION` 加一**，否则浏览器吃缓存，看起来就是「改了没效果」。

## 已知限制（写清楚，不是藏起来）

- 布局是哈希落点 + 线性解冲突，**没有语义聚类**：相关的知识不一定靠得近
- 实体只来自 md 标题，正文里的概念还没抽
- 1MB 通道上限 → 一次最多推约 1 万个实体（默认 2000）
- 线是 1px：观感靠 HDR 亮度过 bloom，不靠线宽
- 没有视锥剔除和 LOD；百万实体要另做（见 render 报告的三档方案）
- `client/index.js` 里 `import()` 的静态子模块不带 `?v=`，子模块可能比入口旧一版
