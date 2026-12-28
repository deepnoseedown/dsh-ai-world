#!/usr/bin/env node
// 库索引生成器（2026-12-17 工位7·lead）
// 为什么要有生成器：手写的索引会和库打架。这份每次从两个库的实际内容重算，不存第二份事实。
// 用法：node 库索引.mjs [输出md路径]   不给路径就只打印
import fs from 'node:fs';
import path from 'node:path';

const 根 = 'D:\\bianyiqi\\认知库';
const 正统 = path.join(根, '认知库sssss.wu');
const 各种目录 = path.join(根, '各骨细分专题力晶库');

const 是名行 = (s) => /^\S+:\s*$/.test(s.trim());
const 名单 = (arr) => arr.filter(是名行).map((s) => s.trim().replace(/:\s*$/, ''));

function 分节(文件) {
  const lines = fs.readFileSync(文件, 'utf8').split(/\r?\n/);
  const 节 = [];
  let 当前 = { 标题: '（文件头，无分节）', 力晶: [] };
  for (const ln of lines) {
    const t = ln.trim();
    if (t.startsWith('# ═')) {
      if (当前.力晶.length || 当前.标题 !== '（文件头，无分节）') 节.push(当前);
      当前 = { 标题: t.replace(/^#\s*═+\s*/, '').replace(/\s*═+\s*$/, ''), 力晶: [] };
      continue;
    }
    if (是名行(t)) 当前.力晶.push(t.replace(/:\s*$/, ''));
  }
  if (当前.力晶.length) 节.push(当前);
  return 节;
}

const 角 = (n) => (Math.round(fs.statSync(n) ? 0 : 0), '');
const 正统节 = 分节(正统);
const 正统名 = 名单(fs.readFileSync(正统, 'utf8').split(/\r?\n/));
const 各骨细分专题力晶库 = fs.existsSync(各种目录)
  ? fs.readdirSync(各种目录).filter((f) => f.endsWith('.wu')).sort()
  : [];

const 出 = [];
出.push('# 认知库 · 分类索引（自动生成，别手改）');
出.push('');
出.push('> 由 `D:\\bianyiqi\\认知库\\库索引.mjs` 从两个库的实际内容重算生成；改库后重跑一次即可，不存第二份事实。');
出.push('');
出.push('## 一、分工规则');
出.push('');
出.push('| 位置 | 放什么 | 怎么引入 |');
出.push('|---|---|---|');
出.push('| `认知库\\认知库sssss.wu`（正统认知库） | **每根骨的正名执行体**；19 骨架各留代表；跨运行记忆等基础件 | `import 认知库sssss then` |');
出.push('| `认知库\\各骨细分专题力晶库\\*.wu`（专题库） | 同一根骨的**细分动作**、专题工具；不进正统库，避免正统库无限膨胀 | `import 认知库/各骨细分专题力晶库/<库名> then` |');
出.push('| `认知库\\认知程序_可运行程序与外部判据用例\\*.wu` | 程序（不是库） | 直接跑，或复制正文复用（程序不能当力晶调） |');
出.push('');
出.push('判据：**"这条是不是某根骨唯一的正统表达"** —— 是就进正统库；是"同一个动作的第 2、3 种做法"就进各骨细分专题力晶库。');
出.push('');
出.push('## 二、正统认知库（' + 正统名.length + ' 条）');
出.push('');
for (const s of 正统节) {
  出.push('### ' + s.标题 + '（' + s.力晶.length + '）');
  出.push('');
  出.push('`' + s.力晶.join('` `') + '`');
  出.push('');
}
出.push('## 三、各骨细分专题力晶库（专题，' + 各骨细分专题力晶库.length + ' 个文件）');
出.push('');
for (const f of 各骨细分专题力晶库) {
  const p = path.join(各种目录, f);
  const 名 = 名单(fs.readFileSync(p, 'utf8').split(/\r?\n/));
  出.push('- **' + f.replace(/\.wu$/, '') + '**（' + 名.length + ' 条）：`' + 名.join('` `') + '`');
  出.push('  - 引入：`import 认知库/各骨细分专题力晶库/' + f.replace(/\.wu$/, '') + ' then`');
}
出.push('');
出.push('## 四、已分出的迁移记录');
出.push('');
出.push('- 2026-12-17：`择二` / `择三` / `择四` 从正统库搬到 `各骨细分专题力晶库\\择一库sssss.wu`（名字与正文一字未改，正统库保留 `概率择一` 作模糊骨正名执行体）。');
出.push('  调用方 `认知_效价择路` / `认知_记忆择路` 已补 `import 认知库/各骨细分专题力晶库/择一库sssss then`，复算 7/7 与 6/6 全一致。');
出.push('- 2026-12-17：`文本效价_三` / `文本效价_四` → `各骨细分专题力晶库\\文本效价库sssss.wu`（调用方 0 个，搬动零风险；同时更正注释：净分在 reg15，不在 reg13）。');
出.push('- 2026-12-17：`自检漂移` → `各骨细分专题力晶库\\内观细库sssss.wu`（调用方 0 个）。`自检分级` 仍有 4 个调用方（含 A 实跑证见证），暂留正统库。');
出.push('- 回滚：`out\\原语重构\\rollback_backup\\认知库sssss.wu.bak-*-分库*前` 覆盖回去，并删掉调用方那行 import / 新库文件。');
出.push('');

const 文本 = 出.join('\n');
const 目标 = process.argv[2];
if (目标) { fs.writeFileSync(目标, 文本, 'utf8'); console.log('写入 ' + 目标 + '，' + 文本.split('\n').length + ' 行'); }
else console.log(文本);
