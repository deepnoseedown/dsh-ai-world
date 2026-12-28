#!/usr/bin/env node
// 链账 v0.2.1 · 日用器 — 只追加、不改口（从 Ω-胚种-链账 长出的物件，不引用母体）
// 数据：同目录 我的链账.txt；锚：我的链账.txt.锚（防删尾/整本消失）；一行一条，旧行永不改，状态重放现算。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FILE = process.env.LZ_FILE ? path.resolve(process.env.LZ_FILE) : path.join(HERE, '我的链账.txt');
const ANCHOR = FILE + '.锚';
const ZERO = '0'.repeat(64);
const fp = (s) => crypto.createHash('sha256').update(s).digest('hex');
const seal = (r) => fp(r.prev + '\n' + JSON.stringify([r.n, r.t, r.k, r.ref, r.v]));
const die = (m) => { console.error('✗ ' + m); process.exit(1); };
const pad = (n) => String(n).padStart(2, '0');
const fmt = (t) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };

function writeAnchor(r) {
  fs.writeFileSync(ANCHOR, JSON.stringify({ n: r.n, h: r.h }) + '\n', 'utf8');
}

function checkAnchor(recs) {
  if (!fs.existsSync(ANCHOR)) return;
  let a;
  try { a = JSON.parse(fs.readFileSync(ANCHOR, 'utf8')); }
  catch { die('锚文件损坏，不能确认账本尾部是否完整'); }
  if (!Number.isInteger(a.n) || a.n < 1 || typeof a.h !== 'string') die('锚文件损坏，不能确认账本尾部是否完整');
  if (!recs.length) die(`账本不见了，锚还记着应有 ${a.n} 条（末指纹 ${a.h.slice(0, 8)}）`);
  if (recs.length < a.n) die(`账本被截尾：只见 ${recs.length} 条，锚记着应有 ${a.n} 条`);
  if (recs[a.n - 1].h !== a.h) die(`第 ${a.n} 条指纹与锚不符（账本被换过或重排过）`);
}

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
  checkAnchor(recs);
  const last = recs[recs.length - 1];
  const r = { n: recs.length + 1, t: new Date().toISOString(), k, ref, v, prev: last ? last.h : ZERO };
  r.h = seal(r);
  fs.appendFileSync(FILE, JSON.stringify(r) + '\n', 'utf8');
  writeAnchor(r);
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
    if (!Number.isInteger(ref) || ref < 1) die('用法：完 <编号> [一句话]；忘了编号先运行：node 链账.mjs 看');
    const { open, done } = replay(read());
    if (!open.has(ref)) {
      if (done.has(ref)) die(`#${ref} 已经完成过了（完成记录在流水 #${done.get(ref)}）；看账运行：node 链账.mjs 看`);
      die(`没有 #${ref} 这条待办，先运行 node 链账.mjs 看 查编号`);
    }
    const r = add('完', v, ref);
    console.log(`完 #${ref}：${v}（流水记录 #${r.n}）`);
  } else if (cmd === '看') {
    const recs = read();
    const { open, done } = replay(recs);
    checkAnchor(recs);
    if (!recs.length) {
      console.log('账是空的。先运行：node 链账.mjs 记 <要记住的事>');
    } else {
      const bySeq = new Map(recs.map((r) => [r.n, r]));
      console.log(`在办 ${open.size}：`);
      for (const n of open.keys()) {
        const x = bySeq.get(n);
        console.log(`  #${n} ${x.v}（记于 ${fmt(x.t)}）`);
      }
      console.log(`已完 ${done.size}：`);
      for (const [ref, doneN] of done) {
        const orig = bySeq.get(ref);
        const fin = bySeq.get(doneN);
        console.log(`  ✓ #${ref} ${orig.v} → ${fin.v}（完成于 ${fmt(fin.t)}）`);
      }
    }
  } else if (cmd === '验') {
    const recs = read();
    const { open, done } = replay(recs);
    checkAnchor(recs);
    console.log(`✓ 账完整：${recs.length} 条 · 在办 ${open.size} · 已完 ${done.size}`);
  } else {
    console.log('用法：记 <事>｜完 <编号> [一句话]｜看｜验');
    process.exitCode = cmd ? 1 : 0;
  }
} catch (e) {
  die(e && e.message ? e.message : String(e));
}
