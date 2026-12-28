#!/usr/bin/env node
// _验账依赖.mjs — 验账的「过期哨」：给 28 条已结算判据所依赖的程序/用例拍 sha256 快照；之后对比，变了就出待重验清单。
// 用法：node _验账依赖.mjs            # 对比（只读，报哪些依赖变了）
//       node _验账依赖.mjs --update   # 重拍快照（确认过变更/已重验后再用）
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const W = path.resolve(DIR, '..', '..');
const WS = path.resolve(DIR, '..', '..', '..');
const SNAP = path.join(DIR, '_验账依赖快照.json');

// 已结算 28 条判据 → 依赖的判据程序 / 用例 / 源
const MAP = {
  'section-40005760fe2f': ['progs/种子706_驳回三次律.wu', 'cases/种子706_驳回三次律.cases'],
  'section-43005c19012f': ['progs/种子1142_痛怕判别.wu', 'cases/种子1142_痛怕判别.cases'],
  'section-42005a86002f': ['progs/种子679_负荷反跳.wu', 'cases/种子679_负荷反跳.cases'],
  'section-45005f3ffb2f': ['progs/种子434_回应时差.wu', 'cases/种子434_回应时差.cases'],
  'section-4900658b072f': ['progs/种子1278_分支数.wu', 'cases/种子1278_分支数.cases'],
  'section-44005dacfa2f': ['progs/种子359_主导侧先磨耗.wu', 'cases/种子359_主导侧先磨耗.cases'],
  'section-47006265fd2f': ['progs/种子1407_三次出价内定价.wu', 'cases/种子1407_三次出价内定价.cases'],
  'section-480063f8062f': ['progs/种子1292_固定支出占比.wu', 'cases/种子1292_固定支出占比.cases'],
  'section-108972f0f06e': ['progs/种子577_削峰判定.wu', 'cases/种子577_削峰判定.cases'],
  'section-11897483f16e': ['progs/种子50_最快开口三.wu', 'cases/种子50_最快开口三.cases'],
  'section-12897616f26e': ['progs/种子304_换核判据.wu', 'cases/种子304_换核判据.cases'],
  'section-3871d2cf53eb': ['progs/种子1203_棘轮.wu', 'cases/种子1203_棘轮.cases'],
  'section-3771d13c52eb': ['progs/种子650_只数变化点.wu', 'cases/种子650_只数变化点.cases'],
  'section-3671cfa959eb': ['progs/种子1505_位置归属.wu', 'cases/种子1505_位置归属.cases'],
  'section-3571ce1658eb': ['progs/站位.wu', 'cases/站位.cases'],
  'section-460060d2fc2f': ['progs/种子1367_扎根三条件.wu', 'cases/种子1367_扎根三条件.cases'], // 2026-12-18 修后 d=0 已结算
  // 论证/规则类 6 条已结算的依赖
  'section-2518f33ff1a9': ['_坐标轴.json'],
  'section-e7fc4a957022': ['_tmp/12/in/力晶索引sssss.tsv'],
  'section-184b7f60d0a5': ['_tmp/12/in/力晶索引sssss.tsv'],
  'section-ce73ed0e0c37': ['features/verdict.mjs'],
  'section-33744c677e20': ['abs:D:/bianyiqi/main.c'],
  'section-d2a639df25e4': ['dir:攻略·*.md'],
  // PTC 支 L1 机检 6 条（2026-12-18 晚 已交叉已验已结算）
  'section-03c88183b3b4': ['progs/L1_01_回滚只回数据.wu', 'cases/L1_01_回滚只回数据.cases'],
  'section-02c87ff0b2b4': ['progs/L1_02_切片冒充完整.wu', 'cases/L1_02_切片冒充完整.cases'],
  'section-04c88316b4b4': ['progs/L1_03_过判定只看二值.wu', 'cases/L1_03_过判定只看二值.cases'],
  'section-9ea1416546e5': ['progs/L1_04_成本推位.wu', 'cases/L1_04_成本推位.cases'],
  'section-94d0218b44bb': ['progs/L1_05_未声明子集.wu', 'cases/L1_05_未声明子集.cases'],
  'section-a1a1461e41e5': ['progs/L1_06_旧追不上新.wu', 'cases/L1_06_旧追不上新.cases'],
};
// 注：33fc/8562 为单方已验（未结算），不在表；本表只列已结算 28 条（含 1367、1650）。

function sha(p) { try { return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); } catch { return null; } }
function dirDigest(pat) {
  try {
    const rx = new RegExp('^' + pat.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$');
    const names = fs.readdirSync(W).filter(n => rx.test(n)).sort();
    return crypto.createHash('sha256').update(names.join('\n')).digest('hex') + ':' + names.length;
  } catch { return null; }
}
const now = {};
for (const [sec, list] of Object.entries(MAP)) for (const rel of list) {
  let val;
  if (rel.startsWith('abs:')) val = sha(rel.slice(4));
  else if (rel.startsWith('dir:')) val = dirDigest(rel.slice(4));
  else if (rel === 'features/verdict.mjs') val = sha('C:/Users/88888888/.dsh/profiles/desktop/local-packages/dsh-ai-world/features/verdict.mjs');
  else if (rel.startsWith('_tmp/')) val = sha(path.join(WS, rel));
  else val = sha(path.join(W, rel));
  now[sec + '|' + rel] = val;
}

if (!fs.existsSync(SNAP) || process.argv.includes('--update')) {
  fs.writeFileSync(SNAP, JSON.stringify({ created: new Date().toISOString(), note: '验账依赖快照：key=section|相对路径，value=sha256(null=缺失)', files: now }, null, 1), 'utf8');
  console.log(JSON.stringify({ wrote: SNAP, entries: Object.keys(now).length, missing: Object.values(now).filter(x => x === null).length }));
  process.exit(0);
}
const old = JSON.parse(fs.readFileSync(SNAP, 'utf8')).files || {};
const changed = [];
for (const k of new Set([...Object.keys(old), ...Object.keys(now)])) if (old[k] !== now[k]) changed.push({ key: k, old: old[k] ? old[k].slice(0, 12) : null, now: now[k] ? now[k].slice(0, 12) : null });
console.log(JSON.stringify({ checked: Object.keys(now).length, changed: changed.length, changedList: changed }));
process.exit(changed.length ? 1 : 0);
