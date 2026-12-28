#!/usr/bin/env node
// 链账 v0.3.2 · 日用器 — 只追加、不改口（从 Ω-胚种-链账 长出的物件，不引用母体）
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
const die = (m) => { throw new Error(m); };

// 写锁：跨进程串行化读-算-记-写；锁文件 <数据文件>.锁，超 10s 视为残留
function 锁内(fn) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const lp = FILE + '.锁';
  const t0 = Date.now();
  for (;;) {
    try {
      const fd = fs.openSync(lp, 'wx');
      try { fs.writeSync(fd, String(process.pid)); } finally { fs.closeSync(fd); }
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try {
        const st = fs.statSync(lp);
        if (Date.now() - st.mtimeMs > 10000) { fs.unlinkSync(lp); continue; }
      } catch {}
      if (Date.now() - t0 > 5000) die('写锁等待超时：' + lp);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  try { return fn(); } finally { try { fs.unlinkSync(lp); } catch {} }
}
const pad = (n) => String(n).padStart(2, '0');
const fmt = (t) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const dateStr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// 三时线：记录时间（t）与到期日（到）分开存；相对日入账当场换算为绝对日并注明参照
function normDue(input) {
  const s = input.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const [y, m, d] = s.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) die(`没有这一天：${s}`);
    return { date: s, note: '' };
  }
  const now = new Date();
  const base = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const shift = { 今天: 0, 明天: 1, 后天: 2, 大后天: 3 }[s];
  if (shift !== undefined) {
    return { date: dateStr(new Date(base.getFullYear(), base.getMonth(), base.getDate() + shift)), note: `由「${s}」换算` };
  }
  const m = /^下周([一二三四五六日天])$/.exec(s);
  if (m) {
    const target = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 }[m[1]];
    const dow = base.getDay() === 0 ? 7 : base.getDay(); // 周一=1 … 周日=7
    const toNextMonday = 8 - dow; // 周一为一周之始：下周 = 下一个周一那一周
    const dt = new Date(base.getFullYear(), base.getMonth(), base.getDate() + toNextMonday + target - 1);
    return { date: dateStr(dt), note: `由「${s}」换算；周一为一周之始` };
  }
  die(`日期不认识：${s}。用 YYYY-MM-DD，或 今天/明天/后天/大后天/下周X（周一为一周之始）`);
}

function dueStatus(due, today) {
  const days = Math.round((Date.parse(due + 'T00:00:00') - Date.parse(today + 'T00:00:00')) / 86400000);
  if (days > 0) return `还剩 ${days} 天`;
  if (days === 0) return '今天到期';
  return `已逾期 ${-days} 天`;
}

function writeAnchor(r) {
  fs.writeFileSync(ANCHOR, JSON.stringify({ n: r.n, h: r.h }) + '\n', 'utf8');
}

function checkAnchor(recs) {
  if (!fs.existsSync(ANCHOR)) return;
  let a;
  try { a = JSON.parse(fs.readFileSync(ANCHOR, 'utf8')); }
  catch { die('锚文件损坏，不能确认账本尾部是否完整'); }
  if (!a || typeof a !== 'object' || Array.isArray(a) || !Number.isInteger(a.n) || a.n < 1 || typeof a.h !== 'string') die('锚文件损坏，不能确认账本尾部是否完整');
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
  const due = new Map();
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i];
    if (!r || typeof r !== 'object' || Array.isArray(r)) die(`第 ${i + 1} 行不是记录对象`);
    if (r.n !== i + 1) die(`序号断在第 ${i + 1} 行（写成 ${r.n}）`);
    if (r.prev !== prev) die(`第 ${i + 1} 行接不上上一行（有人动过）`);
    if (seal(r) !== r.h) die(`第 ${i + 1} 行指纹不对（内容被改过）`);
    prev = r.h;
    if (r.k === '记') open.set(r.n, r.v);
    else if (r.k === '完') {
      if (!open.has(r.ref)) die(`第 ${i + 1} 行说完成 #${r.ref}，可它不在待办里（重复完成或没记过）`);
      done.set(r.ref, r.n);
      open.delete(r.ref);
    } else if (r.k === '到') {
      if (typeof r.v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(r.v)) die(`第 ${i + 1} 行到期日格式不对`);
      const [y, m, d] = r.v.split('-').map(Number);
      const dt = new Date(y, m - 1, d);
      if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) die(`第 ${i + 1} 行到期日不存在：${r.v}`);
      if (!open.has(r.ref)) die(`第 ${i + 1} 行给 #${r.ref} 定到期，可它不在待办里`);
      due.set(r.ref, r.v);
    } else die(`第 ${i + 1} 行类型不认识：${r.k}`);
  }
  return { open, done, due };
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
  锁内(() => {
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
  } else if (cmd === '到') {
    const ref = Number(args[0]);
    const input = args.slice(1).join(' ').trim();
    if (!Number.isInteger(ref) || ref < 1 || !input) die('用法：到 <编号> <YYYY-MM-DD｜今天｜明天｜后天｜下周X>');
    const { open } = replay(read());
    if (!open.has(ref)) die(`#${ref} 不在待办里（可能已完或没记过）；看账运行：node 链账.mjs 看`);
    const { date, note } = normDue(input);
    const r = add('到', date, ref);
    console.log(`到 #${ref}：${date}${note ? '（' + note + '）' : ''}（流水记录 #${r.n}）`);
  } else if (cmd === '看') {
    const recs = read();
    const { open, done, due } = replay(recs);
    checkAnchor(recs);
    if (!recs.length) {
      console.log('账是空的。先运行：node 链账.mjs 记 <要记住的事>');
    } else {
      const bySeq = new Map(recs.map((r) => [r.n, r]));
      const today = dateStr(new Date());
      console.log(`在办 ${open.size}：`);
      for (const n of open.keys()) {
        const x = bySeq.get(n);
        const d = due.get(n);
        const dueText = d ? ` · 到期 ${d}（${dueStatus(d, today)}）` : '';
        console.log(`  #${n} ${x.v}（记于 ${fmt(x.t)}）${dueText}`);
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
    const { open, done, due } = replay(recs);
    checkAnchor(recs);
    console.log(`✓ 账完整：${recs.length} 条 · 在办 ${open.size} · 已完 ${done.size} · 有到期日 ${due.size}`);
  } else {
    console.log('用法：记 <事>｜完 <编号> [一句话]｜到 <编号> <日期>｜看｜验');
    process.exitCode = cmd ? 1 : 0;
  }
  });
} catch (e) {
  console.error('✗ ' + (e && e.message ? e.message : String(e)));
  process.exitCode = 1;
}
