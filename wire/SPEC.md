# wire · 第 6 模块内核 · 冻结规格

> 所有参与者（人 / 子智能体）按这份写，不要自己发明接口。

## 目录

```
E:\DeepSeek 工作区\实验\wire\
  world.mjs     契约层（已冻结，M1 通过 19/0）—— 不要改
  m1.mjs        §九 验收（已冻结）
  checkers.mjs  M2 六检查器（待写）
  m2.mjs        M2 验收（待写）
  extract.mjs   M3 文本→实体（待写）
  m3.mjs        M3 验收（待写）
```

## 七条不变量（破一条就要重来）

1. **坐标必须是整数格**（`Number.isInteger`）。浮点会毁 checksum（实测 0.1+0.2 ≠ 0.3）。
2. **一条 delta 就是全部状态**。构造函数里不许塞默认值 —— 默认值 = 第二个写入口。
3. **checksum 只走 `canonical()`**，不许用 `JSON.stringify`（键顺序敏感，实测会炸）。
4. **检查器全跑不短路**，一次报全部 `violated`（07 §四 L79–81）。
5. **删除是墓碑**，`removed:true`，不真删。
6. **不设 `SIZE` 常量**，空间无界；chunk 是存储单位不是拓扑单位。
7. **本阶段不碰插件目录、不依赖吾语**（`D:\bianyiqi` 在别人机器上不存在）。

## world.mjs 的对外接口

```js
createWorld({ actor }) -> {
  add(fields)              -> {success, id, version, checksum} | {success:false, error_code, message, violated?}
  update(id, patch)        -> 同上
  remove(id)               -> {success, id, tombstone:true} | {success:false, error_code}
  get(id)                  -> entity | null
  list()                   -> 存活实体数组（不含墓碑）
  checksum()               -> 16 位串（世界级：实体按 id 排序后聚合）
  save(file)               -> {ok, deltas, version}
  load(file)               -> {ok, deltas, version}
  deltas()                 -> 日志副本 [{seq,id,act,field,old,new,at,actor}]
  worldVersion()           -> number
  stats()                  -> {entities, deltas, version}
}
```

实体十五字段（七域）：`id,type,version | vertices,edges,faces | bbox | tags | material,anchored,damaged | links | updated_at,actor,checksum`
（`checksum` 由 `checksumOf(e)` 现算，不存进对象。）

`links` 统一为 `[{to, kind}]`；`bbox` 为 `[minX,minY,minZ,w,h,d]`。

`canonical(e)` / `checksumOf(e)` / `FIELDS` / `DOMAIN` 从 `world.mjs` 具名导出。

## 测试约定

- 每个 `mN.mjs` 自带计数：`N pass, M fail`，**有 fail 就 `process.exit(1)`**
- 每条判据**必须配一个该放行的反例**（否则会退化成假警报机器）
- 输出用 `  ok   ...` / `  FAIL ...`，方便眼睛扫
- 跑法：`node mN.mjs`（Node 路径见下）

Node：`C:\Users\88888888\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe`

## 写作风格

- 标识符英文，注释中文；注释只写「为什么」，不写「是什么」
- 不加没被调用的函数；每个导出都要有测试覆盖
- 结论必须能被测试复现；拿不准就写 `缺[未]`，不要编
