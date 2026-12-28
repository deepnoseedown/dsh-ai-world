#!/usr/bin/env node
// 链账 · 日用器 — 只追加、不改口（从 Ω-胚种-链账 长出的物件，不引用母体）
// 数据：同目录 我的链账.txt；一行一条，旧行永不改，状态每次重放现算。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FILE = process.env.LZ_FILE ? path.resolve(process.env.LZ_FILE) : path.join(HERE, '我的链账.txt');
const ZERO = '0'.repeat(64);
const fp = (s) => crypto.createHash('sha256').update(s).digest('hex');
const seal = (r) => fp(r.prev + '\n' + JSON.stringify([r.n, r.t, r.k, r.ref, r.v]));
const die = (m) => { console.error('✗ ' + m); process.exit(1); };

function read() {
  if (!fs.existsSync(FILE)) return [];
  const lines = fs.readFileSync(FILE, 'utf8').split('\n').filter(Boolean);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    try { out.push(JSON.parse(lines[i])); }
    catch { die(`第 ${i + 1} 行不是合法记录`); }
  }
  return out;
}

function replay(recs) {
  let prev = ZERO;
  const open = new Map();
  const done = new Map();
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i];
    if (r.n !== i + 1) die(`序号断在第 ${i + 1} 行（写成 ${r.n}）`);
    if (r.prev !== prev) die(`第 ${i + 1} 行接不上上一行（有人动过）`);
    if (seal(r) !== r.h) die(`第 ${i + 1} 行指纹不对（内容被改过）`);
    prev = r.h;
    if (r.k === '记') open.set(r.n, r.v);
    else if (r.k === '完') {
      if (!open.has(r.ref)) die(`第 ${i + 1} 行说完成 #${r.ref}，可它不在待办里（重复完成或没记过）`);
      done.set(r.ref, r.n);
      open.delete(r.ref);
    } else die(`第 ${i + 1} 行类型不认识：${r.k}`);
  }
  return { open, done };
}

function add(k, v, ref = null) {
  const recs = read();
  replay(recs);
  const last = recs[recs.length - 1];
  const r = { n: recs.length + 1, t: new Date().toISOString(), k, ref, v, prev: last ? last.h : ZERO };
  r.h = seal(r);
  fs.appendFileSync(FILE, JSON.stringify(r) + '\n', 'utf8');
  return r;
}

const [cmd, ...args] = process.argv.slice(2);
try {
  if (cmd === '记') {
    const v = args.join(' ').trim();
    if (!v) die('用法：记 <要记住的事>');
    const r = add('记', v);
    console.log(`记 #${r.n}：${v}`);
  } else if (cmd === '完') {
    const ref = Number(args[0]);
    const v = args.slice(1).join(' ').trim() || '已办完';
    if (!Number.isInteger(ref) || ref < 1) die('用法：完 <编号> [一句话]');
    const { open } = replay(read());
    if (!open.has(ref)) die(`#${ref} 不在待办里（可能已完或没记过）`);
    const r = add('完', v, ref);
    console.log(`完 #${ref}（记于第 ${r.n} 行）：${v}`);
  } else if (cmd === '看') {
    const recs = read();
    const { open, done } = replay(recs);
    if (!recs.length) {
      console.log('账是空的。先运行：node 链账.mjs 记 <要记住的事>');
    } else {
      console.log(`在办 ${open.size}：`);
      for (const [n, v] of open) console.log(`  #${n} ${v}`);
      console.log(`已完 ${done.size}`);
    }
  } else if (cmd === '验') {
    const recs = read();
    const { open, done } = replay(recs);
    console.log(`✓ 账完整：${recs.length} 条 · 在办 ${open.size} · 已完 ${done.size}`);
  } else {
    console.log('用法：记 <事>｜完 <编号> [一句话]｜看｜验');
    process.exitCode = cmd ? 1 : 0;
  }
} catch (e) {
  die(e && e.message ? e.message : String(e));
}
