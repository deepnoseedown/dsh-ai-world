#!/usr/bin/env node
// 楚轩族核 v0.1.0 — 独立 · 零外部依赖 · 只存事实 · 视图现算
// 账本：同目录 族账.jsonl，一行一条，哈希链防篡改。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const V = '0.1.0';
const SELF = fileURLToPath(import.meta.url);
const LIMIT = 65536;
let LEDGER = path.join(process.env.CX_ROOT ? path.resolve(process.env.CX_ROOT) : path.dirname(SELF), '族账.jsonl');
const ZERO = '0'.repeat(64);
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const seal = (r) => sha(r.prev + '\n' + JSON.stringify([r.s, r.t, r.k, r.v, r.id]));
const clip = (s, n) => (s.length > n ? s.slice(0, n) + '…' : s);
const fail = (why) => { throw new Error(why); };

function read() {
  if (!fs.existsSync(LEDGER)) return [];
  const lines = fs.readFileSync(LEDGER, 'utf8').split('\n').filter(Boolean);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    try { out.push(JSON.parse(lines[i])); }
    catch { fail(`账本物理第 ${i + 1} 行不是 JSON`); }
  }
  return out;
}

// 纯函数：只从账本重放；在办/已结都是派生量，不落盘
function verify(recs) {
  let prev = ZERO;
  const open = new Map();
  const done = new Map();
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i];
    if (r.s !== i) return { ok: false, why: `seq 应 ${i} 实 ${r.s}`, at: i, open, done };
    if (r.prev !== prev) return { ok: false, why: `prev 不符 @#${r.s}`, at: r.s, open, done };
    if (seal(r) !== r.h) return { ok: false, why: `哈希不符 @#${r.s}`, at: r.s, open, done };
    prev = r.h;
    if (r.k === '开') open.set(r.id, r.v);
    else if (r.k === '结') {
      if (!open.has(r.id)) return { ok: false, why: `结无此单 ${r.id} @#${r.s}`, at: r.s, open, done };
      done.set(r.id, r.v);
      open.delete(r.id);
    }
  }
  return { ok: true, why: '', open, done };
}

// 唯一写入口：写前必验全链，坏账拒写
function append(k, v, id = null) {
  const recs = read();
  const c = verify(recs);
  if (!c.ok) fail('链断，拒写：' + c.why);
  const last = recs[recs.length - 1];
  const r = { s: last ? last.s + 1 : 0, t: new Date().toISOString(), k, v, id, prev: last ? last.h : ZERO };
  r.h = seal(r);
  fs.appendFileSync(LEDGER, JSON.stringify(r) + '\n', 'utf8');
  return r;
}

function good() {
  const recs = read();
  const c = verify(recs);
  if (!c.ok) fail('链断：' + c.why);
  return { recs, c };
}

function 醒() {
  if (!fs.existsSync(LEDGER)) {
    append('创', '楚轩部落·族核诞生（2026-12-21）。三基因：效率·侵略·变异。只用族内现存之物与自己的头脑。');
  }
  const recs = read();
  const c = verify(recs);
  const last = recs[recs.length - 1];
  const bytes = fs.statSync(LEDGER).size;
  const kh = sha(fs.readFileSync(SELF, 'utf8')).slice(0, 8);
  console.log(`楚轩族核 v${V} · 指纹 ${kh}`);
  console.log(`账 #${last ? last.s : '-'} · ${recs.length} 条 · ${bytes} 字节${bytes > LIMIT ? ' · 超 64KiB 须压账' : ''} · 链 ${c.ok ? '完整' : '断'}`);
  if (c.ok) {
    if (c.open.size) {
      console.log(`在办 ${c.open.size}：`);
      for (const [id, t] of c.open) console.log(`  ${id} ${clip(t, 60)}`);
    } else {
      console.log('在办 0');
    }
  } else {
    console.log('链断：' + c.why + '（先跑 核 定位）');
  }
  if (last) console.log(`末条 #${last.s} ${last.k}${last.id ? ' ' + last.id : ''} ${clip(last.v, 60)}`);
  console.log('用法：醒｜开 <题>｜结 <T号> <结论>｜记 <事>｜账 [n]｜查 <词>｜核｜试');
  if (!c.ok) process.exitCode = 2;
}

function 开(args) {
  const title = args.join(' ').trim();
  if (!title) fail('用法：开 <题>');
  const { recs } = good();
  const s = recs.length ? recs[recs.length - 1].s + 1 : 0;
  const id = 'T' + s;
  const r = append('开', title, id);
  console.log(`开 ${r.id} ${title}`);
}

function 结(args) {
  const [id, ...rest] = args;
  const text = rest.join(' ').trim();
  if (!id || !text) fail('用法：结 <T号> <结论>');
  const { c } = good();
  if (!c.open.has(id)) fail(`无此在办单：${id}`);
  append('结', text, id);
  console.log(`结 ${id} ${text}`);
}

function 记(args) {
  const v = args.join(' ').trim();
  if (!v) fail('用法：记 <事>');
  const r = append('记', v);
  console.log(`记 #${r.s}`);
}

function 账(args) {
  const n = Math.max(1, parseInt(args[0] ?? '10', 10) || 10);
  const recs = read();
  for (const r of recs.slice(-n)) {
    console.log(`#${r.s} ${r.k}${r.id ? ' ' + r.id : ''} ${clip(r.v, 120)}`);
  }
}

function 查(args) {
  const term = args.join(' ').trim();
  if (!term) fail('用法：查 <词>');
  const hits = read().filter((r) => (r.v && r.v.includes(term)) || (r.id && r.id.includes(term)));
  console.log(`命中 ${hits.length}`);
  for (const r of hits.slice(-20)) console.log(`#${r.s} ${r.k}${r.id ? ' ' + r.id : ''} ${clip(r.v, 120)}`);
}

function 核() {
  const recs = read();
  const c = verify(recs);
  if (!c.ok) fail(c.why);
  console.log(`链完整 · ${recs.length} 条 · 在办 ${c.open.size} · 完 ${c.done.size}`);
}

// 自检：临时目录里进程内真跑同一份函数，不碰真账、不另起子进程
function 试() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-'));
  const real = LEDGER;
  const log0 = console.log;
  const err0 = console.error;
  let out = '';
  let err = '';
  let pass = 0;
  let total = 0;
  console.log = (...a) => { out += a.join(' ') + '\n'; };
  console.error = (...a) => { err += a.join(' ') + '\n'; };
  const run = (name, ...a) => {
    out = '';
    err = '';
    let status = 0;
    try { TABLE[name](a); } catch (e) { status = 1; err += '✗ ' + e.message + '\n'; }
    return { status, stdout: out, stderr: err };
  };
  const check = (name, cond) => {
    total++;
    if (cond) pass++;
    else log0(`✗ ${name}`);
  };
  try {
    LEDGER = path.join(tmp, '族账.jsonl');
    let r = run('醒');
    check('醒·创世', r.status === 0 && r.stdout.includes('链 完整') && r.stdout.includes('在办 0'));
    r = run('开', '试单甲');
    const id = (r.stdout.match(/T\d+/) || [])[0];
    check('开', r.status === 0 && !!id);
    r = run('记', '试记一条');
    check('记', r.status === 0);
    r = run('查', '试单');
    check('查', r.status === 0 && r.stdout.includes('T1'));
    r = run('结', id, '试结');
    check('结', r.status === 0);
    r = run('结', id, '重复结');
    check('拒重复结', r.status !== 0);
    r = run('账', '3');
    check('账', r.status === 0 && r.stdout.trim().split('\n').length === 3);
    r = run('核');
    check('核·好账', r.status === 0 && r.stdout.includes('链完整'));
    const p = path.join(tmp, '族账.jsonl');
    const lines = fs.readFileSync(p, 'utf8').trim().split('\n');
    const obj = JSON.parse(lines[lines.length - 1]);
    obj.v += '！';
    lines[lines.length - 1] = JSON.stringify(obj);
    fs.writeFileSync(p, lines.join('\n') + '\n', 'utf8');
    r = run('核');
    check('核·捕篡改', r.status !== 0 && r.stderr.includes('哈希不符'));
    r = run('记', '坏账上再写');
    check('坏账拒写', r.status !== 0);
  } finally {
    LEDGER = real;
    console.log = log0;
    console.error = err0;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  log0(`自检 ${pass}/${total} 过`);
  if (pass !== total) process.exitCode = 1;
}

const TABLE = { 醒, 开, 结, 记, 账, 查, 核, 试 };
const [cmd, ...args] = process.argv.slice(2);
if (!cmd || !TABLE[cmd]) {
  if (cmd) console.error('✗ 未知命令：' + cmd);
  console.log('用法：醒｜开 <题>｜结 <T号> <结论>｜记 <事>｜账 [n]｜查 <词>｜核｜试');
  process.exitCode = cmd ? 1 : 0;
} else {
  try { TABLE[cmd](args); } catch (e) { console.error('✗ ' + (e && e.message ? e.message : e)); process.exitCode = 1; }
}
