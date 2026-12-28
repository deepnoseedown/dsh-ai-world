#!/usr/bin/env node
// 灵爆 v0.4 · 楚轩灵感爆发引擎（确定种子版；伤疤跨封卷读取 + 燃料哈希链验 + 琥珀库内容锚）
// 燃料：族账里真实的「验」= 伤疤；灵/琥珀库.json = 已立规/已成器/待证。
// 只抽碰撞单，不测生理压力、不伪造 P(t)/∇P；候选须由 AI 写成 #[Ω-待证]，再另验。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const LIB = path.join(HERE, '琥珀库.json');
const LIB_ANCHOR = LIB + '.锚';
const LEDGER = path.join(ROOT, '族账.jsonl');
const DOMAINS = ['生物', '经济', '物理', '软件工程', '组织治理', '统计', '医学', '艺术', '考古', '生态'];
const ASKS = ['交换主体', '倒过来看', '找边界', '压成一句', '推到极端', '换个时间尺度'];
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const die = (m) => { console.error('✗ ' + m); process.exit(1); };

const 封头 = '压账承前：';

// 燃料链验：与族核同一 seal 规则；每卷自 s=0 / prev=全零 起算。
const 封链 = (r) => sha(r.prev + '\n' + JSON.stringify([r.s, r.t, r.k, r.v, r.id]));
function 验链(recs, 名) {
  let prev = '0'.repeat(64);
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i];
    if (!r || typeof r !== 'object' || Array.isArray(r)) die(`${名}第 ${i + 1} 条不是记录对象`);
    if (r.s !== i) die(`${名}序号坏 @#${i}`);
    if (r.prev !== prev) die(`${名} prev 不符 @#${i}`);
    if (封链(r) !== r.h) die(`${名}哈希不符 @#${i}`);
    prev = r.h;
  }
}

// 读当前卷并沿 压账承前 头递归读封卷；只读、不改账。
function 读数卷() {
  if (!fs.existsSync(LEDGER)) die('找不到族账：' + LEDGER);
  let raw;
  try { raw = fs.readFileSync(LEDGER, 'utf8'); } catch { die('族账不可读：' + LEDGER); }
  const 解析 = (buf, 名) => {
    const lines = buf.toString('utf8').split('\n').filter(Boolean);
    const recs = [];
    for (let i = 0; i < lines.length; i++) {
      try { recs.push(JSON.parse(lines[i])); } catch { die(`${名}第 ${i + 1} 行不是合法 JSON`); }
    }
    return recs;
  };
  const cur = 解析(raw, '族账');
  验链(cur, '族账');
  const head = cur[0];
  let meta = null;
  let curSeq = 1;
  if (head && head.k === '创' && typeof head.v === 'string' && head.v.startsWith(封头)) {
    try { meta = JSON.parse(head.v.slice(封头.length)); } catch { die('压账创世头不是 JSON'); }
    if (meta && Number.isInteger(meta.卷序)) curSeq = meta.卷序;
  }
  const vols = [{ 卷: curSeq, recs: cur }];
  const seen = new Set();
  while (meta) {
    const p = meta.前卷;
    if (!p || typeof p.文件 !== 'string' || typeof p.哈希 !== 'string' || !/^[0-9a-f]{64}$/.test(p.哈希)) die('压账创世头前卷字段坏');
    if (seen.has(p.文件)) die('封卷循环引用：' + p.文件);
    seen.add(p.文件);
    const fp = path.join(ROOT, ...p.文件.split('/'));
    if (!fs.existsSync(fp)) die('封卷缺档：' + p.文件);
    let buf;
    try { buf = fs.readFileSync(fp); } catch { die('封卷不可读：' + p.文件); }
    const h = crypto.createHash('sha256').update(buf).digest('hex');
    if (h !== p.哈希) die('封卷哈希不符：' + p.文件);
    if (Number.isInteger(p.字节) && buf.length !== p.字节) die('封卷字节不符：' + p.文件);
    const recs = 解析(buf, '封卷');
    验链(recs, '封卷');
    if (Number.isInteger(p.条数) && recs.length !== p.条数) die('封卷条数不符：' + p.文件);
    if (recs.length) {
      if (typeof p.创世哈希 === 'string' && recs[0].h !== p.创世哈希) die('封卷创世哈希不符：' + p.文件);
      if (typeof p.末哈希 === 'string' && recs[recs.length - 1].h !== p.末哈希) die('封卷末哈希不符：' + p.文件);
    }
    const oh = recs[0];
    let om = null;
    let seq = (Number.isInteger(meta.卷序) ? meta.卷序 : 2) - 1;
    if (oh && oh.k === '创' && typeof oh.v === 'string' && oh.v.startsWith(封头)) {
      try { om = JSON.parse(oh.v.slice(封头.length)); } catch { die('封卷创世头不是 JSON'); }
      if (om && Number.isInteger(om.卷序)) seq = om.卷序;
    }
    vols.unshift({ 卷: seq, recs });
    meta = om;
  }
  return vols;
}

function 读伤疤() {
  const vols = 读数卷();
  const out = [];
  for (const vol of vols) {
    for (const r of vol.recs) {
      if (r && r.k === '验' && typeof r.v === 'string') out.push({ s: r.s, v: r.v, 卷: vol.卷 });
    }
  }
  return out;
}
function 读琥珀() {
  if (!fs.existsSync(LIB)) die('找不到琥珀库：' + LIB);
  if (!fs.existsSync(LIB_ANCHOR)) die('琥珀库缺锚，不能确认没被改过：' + LIB_ANCHOR);
  const buf = fs.readFileSync(LIB);
  let a;
  try { a = JSON.parse(fs.readFileSync(LIB_ANCHOR, 'utf8')); } catch { die('琥珀库锚不是合法 JSON'); }
  if (!a || typeof a !== 'object' || Array.isArray(a) || typeof a.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(a.sha256)) die('琥珀库锚格式坏');
  const h = crypto.createHash('sha256').update(buf).digest('hex');
  if (h !== a.sha256) die('琥珀库哈希不符：与锚不一致（可能被改过）：' + LIB);
  let arr;
  try { arr = JSON.parse(buf.toString('utf8')); } catch { die('琥珀库不是合法 JSON'); }
  if (!Array.isArray(arr) || !arr.length) die('琥珀库是空的');
  if (Number.isInteger(a.条数) && arr.length !== a.条数) die(`琥珀库条数与锚不符：锚 ${a.条数} 实 ${arr.length}`);
  return arr;
}

function 抽(seed) {
  const scars = 读伤疤();
  const ambers = 读琥珀();
  if (!scars.length) die('族账里还没有验，伤疤库空');
  const h = sha(seed);
  const pick = (arr, k) => arr[parseInt(h.slice(k * 2, k * 2 + 2), 16) % arr.length];
  const scar = pick(scars, 0);
  const amber = pick(ambers, 1);
  let dom = pick(DOMAINS, 2);
  if (amber.域 && dom === amber.域) dom = DOMAINS[(DOMAINS.indexOf(dom) + 1) % DOMAINS.length];
  const ask = pick(ASKS, 3);
  console.log(`灵爆 · 种子 ${seed} · 伤疤库 ${scars.length} 条 · 琥珀库 ${ambers.length} 枚`);
  console.log(`伤疤：#${scar.s}${scar.卷 > 1 ? `@卷${scar.卷}` : ''} ${scar.v}`);
  console.log(`琥珀：${amber.id} ${amber.名} — ${amber.髓}（域：${amber.域}）`);
  console.log(`借域：${dom} · 问法：${ask}`);
  console.log('请产出：#[Ω-待证]{名}；断言≤2句；两域映射；可证伪测试≤1句。');
}

const args = process.argv.slice(2);
try {
  if (args[0] === '抽' || !args.length) {
    const seed = args[1] || String(Date.now());
    抽(seed);
  } else if (args[0] === '库') {
    const scars = 读伤疤();
    const ambers = 读琥珀();
    const byVol = new Map(); for (const s of scars) byVol.set(s.卷, (byVol.get(s.卷) || 0) + 1);
    const split = [...byVol.entries()].sort((x, y) => x[0] - y[0]).map(([k, v]) => `卷${k} ${v}`).join(' + ') || '无';
    console.log(`伤疤 ${scars.length} 条（族账验：${split}）· 琥珀 ${ambers.length} 枚（灵/琥珀库.json）`);
  } else {
    console.log('用法：node 灵爆.mjs 抽 [种子] ｜ 库');
    process.exitCode = 1;
  }
} catch (e) {
  die(e && e.message ? e.message : String(e));
}
