#!/usr/bin/env node
// 链账台 v0.2 — 链账 v0.3 系列的本地面板（Node 内置模块，零外部依赖；API/CLI 共用跨进程写锁）
// 与 `器/链账.mjs` 共用同一份数据文件与哈希链格式；只绑 127.0.0.1，默认端口 8787。
// 用法：node 链账台.mjs  然后浏览器打开 http://127.0.0.1:8787
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FILE = process.env.LZ_FILE ? path.resolve(process.env.LZ_FILE) : path.join(HERE, '我的链账.txt');
const ANCHOR = FILE + '.锚';
const HTML = path.join(HERE, '链账台.html');
const PORT = Number(process.env.LZ_PORT || 8787);
const ZERO = '0'.repeat(64);
const fp = (s) => crypto.createHash('sha256').update(s).digest('hex');
const seal = (r) => fp(r.prev + '\n' + JSON.stringify([r.n, r.t, r.k, r.ref, r.v]));
const pad = (n) => String(n).padStart(2, '0');
const dateStr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fmt = (t) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const validDate = (s) => {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
};
const die = (m) => { throw new Error(m); };
// 写锁：与 链账.mjs 共用同一把 <数据文件>.锁，跨进程/跨线程串行化读-算-记-写；超 10s 视为残留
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

function read() {
  if (!fs.existsSync(FILE)) return [];
  const lines = fs.readFileSync(FILE, 'utf8').split('\n').filter(Boolean);
  return lines.map((l, i) => { try { return JSON.parse(l); } catch { die(`第 ${i + 1} 行不是合法记录`); } });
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
      if (!open.has(r.ref)) die(`第 ${i + 1} 行说完成 #${r.ref}，可它不在待办里`);
      done.set(r.ref, r.n);
      open.delete(r.ref);
    } else if (r.k === '到') {
      if (!validDate(r.v)) die(`第 ${i + 1} 行到期日不合法`);
      if (!open.has(r.ref)) die(`第 ${i + 1} 行给不在办的单 #${r.ref} 定到期`);
      due.set(r.ref, r.v);
    } else die(`第 ${i + 1} 行类型不认识：${r.k}`);
  }
  return { open, done, due };
}

function checkAnchor(recs) {
  if (!fs.existsSync(ANCHOR)) return;
  let a;
  try { a = JSON.parse(fs.readFileSync(ANCHOR, 'utf8')); } catch { die('锚文件损坏'); }
  if (!a || typeof a !== 'object' || Array.isArray(a) || !Number.isInteger(a.n) || a.n < 1 || typeof a.h !== 'string') die('锚文件损坏');
  if (!recs.length) die(`账本不见了，锚还记着应有 ${a.n} 条`);
  if (recs.length < a.n) die(`账本被截尾：只见 ${recs.length} 条，锚记着应有 ${a.n} 条`);
  if (recs[a.n - 1].h !== a.h) die(`第 ${a.n} 条指纹与锚不符`);
}

function add(k, v, ref = null) {
  return 锁内(() => {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const recs = read();
    replay(recs);
    checkAnchor(recs);
    const last = recs[recs.length - 1];
    const r = { n: recs.length + 1, t: new Date().toISOString(), k, ref, v, prev: last ? last.h : ZERO };
    r.h = seal(r);
    fs.appendFileSync(FILE, JSON.stringify(r) + '\n', 'utf8');
    fs.writeFileSync(ANCHOR, JSON.stringify({ n: r.n, h: r.h }) + '\n', 'utf8');
    return r;
  });
}

function state() {
  const recs = read();
  const { open, done, due } = replay(recs);
  checkAnchor(recs);
  const bySeq = new Map(recs.map((r) => [r.n, r]));
  const today = dateStr(new Date());
  const dueState = (d) => {
    if (!d) return null;
    const days = Math.round((Date.parse(d + 'T00:00:00') - Date.parse(today + 'T00:00:00')) / 86400000);
    return { date: d, days, label: days > 0 ? `还剩 ${days} 天` : days === 0 ? '今天到期' : `已逾期 ${-days} 天` };
  };
  return {
    records: recs.length,
    open: [...open.keys()].map((n) => { const x = bySeq.get(n); return { n, text: x.v, at: fmt(x.t), due: dueState(due.get(n)) }; }),
    done: [...done.entries()].map(([ref, dn]) => { const o = bySeq.get(ref); const f = bySeq.get(dn); return { ref, text: o.v, note: f.v, doneAt: fmt(f.t) }; }),
    updatedAt: fmt(new Date().toISOString()),
  };
}

function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let b = '';
    req.on('data', (c) => { b += c; if (b.length > 1e6) { req.destroy(); reject(new Error('请求太大')); } });
    req.on('end', () => { try { resolve(b ? JSON.parse(b) : {}); } catch { reject(new Error('JSON 不合法')); } });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && (u.pathname === '/' || u.pathname === '/链账台.html')) {
      const html = fs.readFileSync(HTML);
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(html);
      return;
    }
    if (req.method === 'GET' && u.pathname === '/api/state') { return send(res, 200, { ok: true, ...state() }); }
    if (req.method === 'GET' && u.pathname === '/api/verify') {
      try { const recs = read(); replay(recs); checkAnchor(recs); return send(res, 200, { ok: true, message: `✓ 账完整：${recs.length} 条，锚对上了` }); }
      catch (e) { return send(res, 409, { ok: false, message: '✗ ' + e.message }); }
    }
    if (req.method === 'POST' && u.pathname === '/api/note') {
      const b = await readBody(req);
      const text = String(b.text || '').trim();
      if (!text) die('记的内容不能为空');
      let due = '';
      if (b.due !== undefined && b.due !== null && String(b.due).trim() !== '') { due = String(b.due).trim(); if (!validDate(due)) die('到期日格式应为 YYYY-MM-DD'); }
      const r = add('记', text);
      if (due) add('到', due, r.n);
      return send(res, 200, { ok: true, n: r.n, ...state() });
    }
    if (req.method === 'POST' && u.pathname === '/api/done') {
      const b = await readBody(req);
      const ref = Number(b.n);
      const note = String(b.note || '').trim() || '已办完';
      if (!Number.isInteger(ref) || ref < 1) die('单号不合法');
      const { open, done } = replay(read());
      if (!open.has(ref)) { if (done.has(ref)) die(`#${ref} 已经完成过了（流水 #${done.get(ref)}）`); die(`没有 #${ref} 这条待办`); }
      add('完', note, ref);
      return send(res, 200, { ok: true, ...state() });
    }
    if (req.method === 'POST' && u.pathname === '/api/due') {
      const b = await readBody(req);
      const ref = Number(b.n);
      const due = String(b.due || '').trim();
      if (!Number.isInteger(ref) || ref < 1) die('单号不合法');
      if (!validDate(due)) die('到期日格式应为 YYYY-MM-DD');
      const { open } = replay(read());
      if (!open.has(ref)) die(`#${ref} 不在待办里`);
      add('到', due, ref);
      return send(res, 200, { ok: true, ...state() });
    }
    send(res, 404, { ok: false, message: '没有这个入口' });
  } catch (e) { send(res, 400, { ok: false, message: '✗ ' + (e && e.message ? e.message : String(e)) }); }
});

server.listen(PORT, '127.0.0.1', () => { console.log(`链账台已开：http://127.0.0.1:${PORT} · 账文件 ${FILE}`); });
