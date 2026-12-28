#!/usr/bin/env node
// _垃圾回收.mjs — 工作区「垃圾仓」TTL 回收器（工位1·prober 2026-12-18 建，全权代用户落盘）
//
// 用法（在 E:\DeepSeek 工作区 下）：
//   node _垃圾回收.mjs                 # 执行一次：登记新入仓文件 + 删满 10 天的
//   node _垃圾回收.mjs --dry-run       # 只看不删、不写账
//   node _垃圾回收.mjs --status        # 同上（只读）
//   node _垃圾回收.mjs --days 10       # 改 TTL（默认 10 天）
//   node _垃圾回收.mjs --dir <路径>    # 改仓目录（默认 <工作区>\junk）
//   node _垃圾回收.mjs --json          # 机器可读输出
//
// 设计（三条安全线）：
//   1. 只清垃圾仓（默认 <工作区>\junk）内的文件；不扫别处、不碰备份、不碰 sf_rollback 回滚点。
//   2. 「入仓时间」= 本程序第一次见到它的时间，记在 junk\_入仓账.json；不看文件 mtime
//      （移动/复制会保留旧 mtime，拿 mtime 计时会把新入仓的老文件立刻删掉）。
//   3. 满 --days 天才删；不足的一直留。删除前把 时间/相对路径/大小/sha256/入仓时间 记进
//      junk\_回收账.jsonl。junk\_保留\ 下的东西永不删；账本文件自身永不删。
//
// AI 助手的用法：把不要的临时文件/备份副本 move 进 E:\DeepSeek 工作区\junk\ 即可；
// 下次跑本程序时它会被登记入仓，满 10 天后自动删。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const WORKSPACE_DIR = path.resolve(SCRIPT_DIR, '..', '..', '..');
const argv = process.argv.slice(2);
const has = (n) => argv.includes(n);
const opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 && i + 1 < argv.length ? argv[i + 1] : d; };

const DAYS = Number(opt('--days', 10));
if (!Number.isFinite(DAYS) || DAYS <= 0) { console.error('bad --days'); process.exit(2); }
const DRY = has('--dry-run') || has('--status');
const JSONOUT = has('--json');
const ROOT = path.resolve(opt('--dir', path.join(WORKSPACE_DIR, 'junk')));
const MANIFEST = path.join(ROOT, '_入仓账.json');
const LEDGER = path.join(ROOT, '_回收账.jsonl');
const KEEP_DIR = path.join(ROOT, '_保留');
const RESERVED = new Set(['_入仓账.json', '_回收账.jsonl']);
const DAY_MS = 86400000;

// 安全闸：绝不把根目录 / 脚本目录本身当垃圾仓
const parsed = path.parse(ROOT);
if (ROOT === parsed.root || ROOT === SCRIPT_DIR) {
  console.error('拒绝：垃圾仓不能是磁盘根或脚本目录：' + ROOT); process.exit(2);
}

function inside(root, p) {
  const rel = path.relative(root, p);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function listFiles(dir, out = [], relBase = '') {
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const abs = path.join(dir, e.name);
    const rel = (relBase ? relBase + '/' : '') + e.name;
    if (e.isSymbolicLink()) continue;               // 不跟符号链接
    if (e.isDirectory()) {
      if (e.name === '_保留' && dir === ROOT) continue; // 永不删区
      listFiles(abs, out, rel);
    } else if (e.isFile()) {
      if (relBase === '' && RESERVED.has(e.name)) continue;
      out.push({ abs, rel });
    }
  }
  return out;
}

function loadManifest() {
  if (!fs.existsSync(MANIFEST)) return { version: 1, files: {} };
  try {
    let txt = fs.readFileSync(MANIFEST, 'utf8');
    if (txt.charCodeAt(0) === 0xFEFF) txt = txt.slice(1); // 容 BOM（PowerShell 写出的常带）
    const j = JSON.parse(txt);
    if (!j || typeof j !== 'object' || typeof j.files !== 'object' || j.files === null) throw new Error('bad shape');
    return j;
  } catch (e) {
    // 账本坏了别悄悄重建（会丢入仓时间）——拒跑，让人看
    console.error('入仓账损坏，拒跑：' + MANIFEST + ' :: ' + e.message); process.exit(3);
  }
}

function sha256(abs) {
  try {
    const h = crypto.createHash('sha256');
    h.update(fs.readFileSync(abs));
    return h.digest('hex');
  } catch { return null; }
}

if (!fs.existsSync(ROOT)) {
  if (DRY) {
    const o = { ok: true, dry: true, dir: ROOT, exists: false, total: 0, newlySeen: 0, kept: 0, deleted: 0 };
    console.log(JSONOUT ? JSON.stringify(o) : `[垃圾回收] 仓不存在(只读)：${ROOT}`);
    process.exit(0);
  }
  fs.mkdirSync(ROOT, { recursive: true });
}

const now = Date.now();
let man;
try { man = loadManifest(); } catch { process.exit(3); }
const seen = new Set();
let newlySeen = 0, changed = 0, kept = 0, deleted = 0, failed = 0;
const wouldDelete = [], errors = [];
const files = listFiles(ROOT);
for (const f of files) {
  if (!inside(ROOT, f.abs)) continue;
  seen.add(f.rel);
  let st = null;
  try { st = fs.lstatSync(f.abs); } catch { /* gone */ }
  let rec = man.files[f.rel];
  if (!rec) {
    rec = { firstSeen: new Date(now).toISOString(), size: st ? st.size : null, mtimeMs: st ? st.mtimeMs : null };
    man.files[f.rel] = rec;
    newlySeen++;
  } else if (st && (rec.size !== st.size || rec.mtimeMs !== st.mtimeMs)) {
    // 同路径被换成新文件/被改写：按新入仓重计时，防提前删
    rec.firstSeen = new Date(now).toISOString();
    rec.size = st.size; rec.mtimeMs = st.mtimeMs;
    changed++;
  }
  const t0 = Date.parse(rec.firstSeen);
  if (!Number.isFinite(t0)) { rec.firstSeen = new Date(now).toISOString(); }
  const ageMs = now - Date.parse(rec.firstSeen);
  if (ageMs >= DAYS * DAY_MS) {
    if (DRY) { wouldDelete.push(f.rel); deleted++; continue; }
    try {
      const size = st ? st.size : null;
      const hash = st ? sha256(f.abs) : null;
      fs.unlinkSync(f.abs);
      const line = {
        at: new Date(now).toISOString(), rel: f.rel, size, sha256: hash,
        firstSeen: rec.firstSeen, ageDays: +(ageMs / DAY_MS).toFixed(2),
      };
      fs.appendFileSync(LEDGER, JSON.stringify(line) + '\n', 'utf8');
      delete man.files[f.rel];
      deleted++;
    } catch (e) {
      failed++;
      errors.push({ rel: f.rel, error: String(e && e.message || e) });
    }
  } else {
    kept++;
  }
}
// 从账里摘掉已不在盘上的（被人手动删/移走的）
for (const rel of Object.keys(man.files)) if (!seen.has(rel)) delete man.files[rel];

if (!DRY) {
  fs.writeFileSync(MANIFEST, JSON.stringify(man, null, 1), 'utf8');
}

const out = {
  ok: failed === 0, dry: DRY, dir: ROOT, days: DAYS, total: files.length,
  newlySeen, changed, kept, deleted, ...(DRY ? { wouldDelete } : {}), ...(failed ? { failed, errors } : {}),
  now: new Date(now).toISOString(),
};
if (JSONOUT) console.log(JSON.stringify(out));
else {
  console.log(`[垃圾回收] ${DRY ? '预演' : '执行'} 仓=${ROOT} TTL=${DAYS}天 现有=${files.length} 新入仓=${newlySeen} 被替换重计时=${changed} 留下=${kept} ${DRY ? '将删' : '已删'}=${deleted}${failed ? ' 失败=' + failed : ''}`);
  if (DRY && wouldDelete.length) console.log('将删：' + wouldDelete.slice(0, 30).join(' | ') + (wouldDelete.length > 30 ? ' …' : ''));
}
process.exit(failed === 0 ? 0 : 1);
