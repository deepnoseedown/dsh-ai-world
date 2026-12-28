#!/usr/bin/env node
// 灵爆 v0.1 · 楚轩灵感爆发引擎（确定种子版）
// 燃料：族账里真实的「验」= 伤疤；灵/琥珀库.json = 已立规/已成器/待证。
// 只抽碰撞单，不测生理压力、不伪造 P(t)/∇P；候选须由 AI 写成 #[Ω-待证]，再另验。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const LIB = path.join(HERE, '琥珀库.json');
const LEDGER = path.join(ROOT, '族账.jsonl');
const DOMAINS = ['生物', '经济', '物理', '软件工程', '组织治理', '统计', '医学', '艺术', '考古', '生态'];
const ASKS = ['交换主体', '倒过来看', '找边界', '压成一句', '推到极端', '换个时间尺度'];
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const die = (m) => { console.error('✗ ' + m); process.exit(1); };

function 读伤疤() {
  if (!fs.existsSync(LEDGER)) die('找不到族账：' + LEDGER);
  const lines = fs.readFileSync(LEDGER, 'utf8').split('\n').filter(Boolean);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    let r;
    try { r = JSON.parse(lines[i]); } catch { die(`族账第 ${i + 1} 行不是合法 JSON`); }
    if (r && r.k === '验' && typeof r.v === 'string') out.push({ s: r.s, v: r.v });
  }
  return out;
}

function 读琥珀() {
  if (!fs.existsSync(LIB)) die('找不到琥珀库：' + LIB);
  try {
    const arr = JSON.parse(fs.readFileSync(LIB, 'utf8'));
    if (!Array.isArray(arr) || !arr.length) die('琥珀库是空的');
    return arr;
  } catch { die('琥珀库不是合法 JSON'); }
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
  console.log(`伤疤：#${scar.s} ${scar.v}`);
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
    console.log(`伤疤 ${scars.length} 条（族账验）· 琥珀 ${ambers.length} 枚（灵/琥珀库.json）`);
  } else {
    console.log('用法：node 灵爆.mjs 抽 [种子] ｜ 库');
    process.exitCode = 1;
  }
} catch (e) {
  die(e && e.message ? e.message : String(e));
}
