import fs from 'node:fs';
import path from 'node:path';

const 库 = 'D:\\bianyiqi\\认知库\\认知库sssss.wu';
const 库目 = 'D:\\bianyiqi\\认知库\\各骨细分专题力晶库';
const 锁 = 库 + '.lock';
const 计划 = [
  {
    新库: path.join(库目, '文本效价库sssss.wu'),
    起标: '情感骨 · 文本效价',
    止标: '拓扑骨 · 桥接固化',
    应有: ['文本效价_三', '文本效价_四'],
    指针: ['# ── 情感骨 · 文本效价_三 / 文本效价_四 已分库 ──',
      '#   位置：认知库\\各骨细分专题力晶库\\文本效价库sssss.wu',
      '#   引入：import 认知库/各骨细分专题力晶库/文本效价库sssss then',
      '#   2026-12-17 从正统库分出（正文只修了一处过时注释：净分在 reg15 不在 reg13）。', ''],
    头: ['# 文本效价库sssss —— 情感骨细分：把一句话按关键词命中变成净分与极性',
      '# 2026-12-17 从 认知库sssss.wu 分出。正统库保留 效价标定 作情感骨正名。',
      '# 引入：import 认知库/各骨细分专题力晶库/文本效价库sssss then',
      '# 词表写在力晶体里（三/四词位各一版）；改词=改库，别在调用方另写第二份。',
      '# 注意（原注释写错，实测更正）：净分在 reg15；reg11..14 是四个词的命中数（暂存，会被下次调用覆盖）。', ''],
  },
  {
    新库: path.join(库目, '内观细库sssss.wu'),
    起标: '内观骨 · 自检漂移',
    止标: '演化骨 · 趋势拐点',
    应有: ['自检漂移'],
    指针: ['# ── 内观骨 · 自检漂移 已分库 ──',
      '#   位置：认知库\\各骨细分专题力晶库\\内观细库sssss.wu',
      '#   引入：import 认知库/各骨细分专题力晶库/内观细库sssss then', '',
      '#   2026-12-17 从正统库分出（调用方 0 个，搬动安全）。', ''],
    头: ['# 内观细库sssss —— 内观骨细分：自检偏差的"漂移"（本轮偏差减上次偏差）',
      '# 2026-12-17 从 认知库sssss.wu 分出。正统库保留 自检偏差 作内观骨正名。',
      '# 引入：import 认知库/各骨细分专题力晶库/内观细库sssss then', ''],
  },
];

let fd = fs.openSync(锁, 'wx');
let code = 0;
try {
  let 原文 = fs.readFileSync(库, 'utf8');
  const eol = 原文.includes('\r\n') ? '\r\n' : '\n';
  let lines = 原文.split(/\r?\n/);
  const 是名行 = (s) => /^\S+:\s*$/.test(s.trim());
  const 名单 = (arr) => arr.filter(是名行).map((s) => s.trim().replace(/:\s*$/, ''));
  const 写前 = 名单(lines);

  // 先校验两段都能唯一定位、条目与预期一致
  const 段 = [];
  for (const p of 计划) {
    const 起 = lines.findIndex((s) => s.includes(p.起标));
    const 止 = lines.findIndex((s) => s.includes(p.止标));
    if (起 < 0 || 止 < 0 || 止 <= 起) throw new Error('定位失败：' + p.起标);
    const 块 = lines.slice(起, 止);
    const 名 = 名单(块);
    if (JSON.stringify(名.slice().sort()) !== JSON.stringify(p.应有.slice().sort())) {
      throw new Error(p.起标 + ' 块内条目不符：' + JSON.stringify(名));
    }
    if (fs.existsSync(p.新库)) throw new Error('目标库已存在，拒绝覆盖：' + p.新库);
    段.push({ p, 起, 止, 块 });
  }

  // 备份
  const 备份 = path.join('E:\\DeepSeek 工作区\\out\\原语重构\\rollback_backup',
    '认知库sssss.wu.bak-' + new Date().toISOString().replace(/[:.]/g, '-') + '-分库文本效价与自检漂移前');
  fs.copyFileSync(库, 备份);

  // 先写新库（若中途失败，源库尚未动）
  for (const s of 段) {
    let 块文本 = s.块.join(eol);
    if (s.p.应有.includes('文本效价_三')) {
      const 旧注 = '# 输出：reg8=极性码（-1 负 / 0 中性 / 1 正）；reg13=净分（正命中数−负命中数）。';
      if (!块文本.includes(旧注)) throw new Error('找不到要更正的注释行');
      块文本 = 块文本.replace(旧注,
        '# 输出：reg8=极性码（-1 负 / 0 中性 / 1 正）；reg15=净分（正命中数−负命中数）。');
      块文本 = 块文本.replace('#   与 效价标定 的区别：那条收数出极性，这条收文本出极端 净分，两者极性口径一致（cmp vs 0）。',
        '#   实测：净分在 reg15；reg11/12/13/14 是 开心/高兴/生气/失望 的命中数（下次调用会覆盖）。');
    }
    fs.writeFileSync(s.p.新库, [...s.p.头, 块文本, ''].join(eol), 'utf8');
  }

  // 从源库删除（从后往前删，索引不变），并插入指针
  const 排序 = 段.slice().sort((a, b) => b.起 - a.起);
  for (const s of 排序) {
    lines.splice(s.起, s.止 - s.起, ...s.p.指针);
  }
  const 新源 = lines.join(eol).replace(/^\uFEFF/, '');
  const tmp = 库 + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, 新源, 'utf8');
  fs.renameSync(tmp, 库);

  // 回读对账
  const 源后 = 名单(fs.readFileSync(库, 'utf8').split(/\r?\n/));
  const 应留 = 写前.filter((n) => !计划.flatMap((p) => p.应有).includes(n));
  const 丢 = 应留.filter((n) => !源后.includes(n));
  const 多 = 源后.filter((n) => !应留.includes(n));
  const 新情 = 段.map((s) => ({ 库: path.basename(s.p.新库), 条: 名单(fs.readFileSync(s.p.新库, 'utf8').split(/\r?\n/)) }));
  const 缺 = 段.flatMap((s) => s.p.应有.filter((n) => !新情.find((x) => x.库 === path.basename(s.p.新库)).条.includes(n)));
  console.log(JSON.stringify({
    写前: 写前.length, 源后: 源后.length, 丢掉: 丢, 多出: 多, 新库: 新情, 新库缺: 缺, 备份,
    判: (丢.length || 多.length || 缺.length) ? '对账失败' : '一致',
  }, null, 1));
  if (丢.length || 多.length || 缺.length) code = 5;
} catch (e) {
  console.error('失败：' + e.message);
  code = 4;
} finally {
  try { fs.closeSync(fd); } catch {}
  try { fs.unlinkSync(锁); } catch {}
}
process.exit(code);
