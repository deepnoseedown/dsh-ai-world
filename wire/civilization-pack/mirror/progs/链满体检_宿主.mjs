// 链满体检_宿主.mjs —— 宿主侧「按字段分组」工具（E846146）
// 为什么在宿主：解释器侧口径（main.c 原文）「全量行数/分组请用宿主库 分组.mjs」——
//   吾语的 count/countfile/strcount 的针必须是字面量，字符串不能从寄存器来，
//   所以「按 from 列分组」这一步在吾语里不可表达，只在宿主做一次。
// 用法: node 链满体检_宿主.mjs [tsv路径] [输出目录]
// 默认: 输入 E:/DeepSeek 工作区/知识大陆/_派生/链_导入.tsv
//       输出 E:/DeepSeek 工作区/_tmp/E846146
// 出四个文件（前三个是「数字的另一种写法」，让吾语只用不看槽的原语就能取数）:
//   超限个数.txt  = N 行（每行一个「超」字）        → 吾语 sys:linecount 直接回 reg8=N
//   最大出向.txt  = M 个 '#' 用空格隔开            → 吾语 sys:countfile 数 '#' 回 reg8=M
//   最大出向id.txt= 那个 id 本身（纯数字）          → 吾语 sys:explore + sys:into 取数
//   超限全列.txt  = 每行「id<TAB>出向」（无超限时一行说明） → 吾语 sys:linerange 打到 stdout
// 为什么不直接写三个纯数字文件：into 只认「最近一次 explore 的槽且整串是数」，
//   一次取三串要走三次槽，状态一乱就退回壳网节点 id（实测：紧跟 run_command 后第一串会退回）。
//   linecount / countfile 不碰槽，先取这两个，最后只剩一次槽读取。
// 口径: 无表头，每行 from<TAB>to；空行/以 # 开头的行跳过（与 importchains 同口径）；
//       缺制表符或 from 为空记为坏行，跳过不计。出向 = 同一 from 出现的行数。
//       报警阈 T=14（导入硬上限 16，提前 2 条报，防静默丢）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const T = 14;
const SRC = process.argv[2] || 'E:/DeepSeek 工作区/知识大陆/_派生/链_导入.tsv';
const OUT = process.argv[3] || 'E:/DeepSeek 工作区/_tmp/E846146';

fs.mkdirSync(OUT, { recursive: true });
const text = fs.readFileSync(SRC, 'utf8');

const counts = new Map();
const firstAt = new Map();
let rows = 0, bad = 0;
for (const raw of text.split(/\r\n|\n|\r/)) {
  const t = raw.trim();
  if (!t || t.startsWith('#')) continue;
  const f = raw.split('\t');
  const from = (f[0] || '').trim();
  if (f.length < 2 || !from) { bad++; continue; }
  rows++;
  if (!counts.has(from)) firstAt.set(from, rows);
  counts.set(from, (counts.get(from) || 0) + 1);
}

const ent = [...counts.entries()].sort(
  (a, b) => b[1] - a[1] || (firstAt.get(a[0]) - firstAt.get(b[0]))
);
const over = ent.filter(([, c]) => c > T);
const maxDeg = ent.length ? ent[0][1] : 0;
const maxId = ent.length ? ent[0][0] : 0;

fs.writeFileSync(path.join(OUT, '超限个数.txt'), over.length ? '超\n'.repeat(over.length) : '', 'utf8');
fs.writeFileSync(path.join(OUT, '最大出向.txt'), Array(maxDeg).fill('#').join(' ') + '\n', 'utf8');
fs.writeFileSync(path.join(OUT, '最大出向id.txt'), String(maxId), 'utf8');
const list = over.length
  ? over.map(([k, v]) => `${k}\t${v}`).join('\n')
  : `无超限id（最大出向 ${maxDeg} ≤ ${T}）`;
fs.writeFileSync(path.join(OUT, '超限全列.txt'), list + '\n', 'utf8');

// 人读回执（被 popen 捕获，不污染 stdout 语义）
console.log(`[链满体检] ${SRC} 行=${rows} 坏行=${bad} 不同from=${counts.size} 最大出向=${maxDeg} 超${T}个数=${over.length}`);
