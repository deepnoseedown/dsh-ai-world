#!/usr/bin/env node
// 阿0 · 认知生命体 · 楚轩本地副本（Node 躯体，零外部依赖）v0.2
// 据 种/阿0·认知生命体·寄养.md 快照独立适配；不调用知识大陆能力，不引用原版程序。
// 脑：定千分（scale=1000）寄存器机；FADD1 = ST0+ST1；FMUL1 = round(ST0*ST1/1000)。
// 一次「息」= 读→算→记→写→睡→醒；每次息写入哈希链 息录.jsonl。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STATE = path.join(HERE, '身.json');
const LOG = path.join(HERE, '息录.jsonl');
const ZERO = '0'.repeat(64);
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const seal = (r) => sha(r.prev + '\n' + JSON.stringify([r.n, r.t, r.op, r.a, r.b, r.c]));
const die = (m) => { throw new Error(m); };

// 写锁：跨进程串行化读-算-记-写；锁文件 身.json.锁，超 10s 视为残留
function 锁内(fn) {
  const lp = STATE + '.锁';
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

function 读身() {
  if (!fs.existsSync(STATE)) die('身.json 不见了');
  try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); }
  catch { die('身.json 不是合法 JSON'); }
}

function 读录() {
  if (!fs.existsSync(LOG)) return [];
  const lines = fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    try { out.push(JSON.parse(lines[i])); }
    catch { die(`息录第 ${i + 1} 行不是合法 JSON`); }
  }
  return out;
}

function 验录(身, recs) {
  let prev = ZERO;
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i];
    if (!r || typeof r !== 'object') die(`第 ${i + 1} 息不是记录对象`);
    if (r.n !== 8 + i + 1) die(`第 ${i + 1} 条息号不对（应 ${8 + i + 1} 实 ${r.n}）`);
    if (r.prev !== prev) die(`第 ${r.n} 息接不上上一息（有人动过）`);
    if (seal(r) !== r.h) die(`第 ${r.n} 息指纹不对（内容被改过）`);
    prev = r.h;
  }
  if (recs.length) {
    const last = recs[recs.length - 1];
    if (last.c !== 身.记忆) die('身记忆和末息记录对不上');
    if (last.a !== 身.ST0 || last.b !== 身.ST1 || last.op !== 身.op) die('身寄存器/指令与末息记录对不上（被改过）');
  }
  if (身.息数 !== 8 + recs.length) die(`息数对不上：身 ${身.息数}，本地录 ${recs.length} 条（应 ${8 + recs.length}）`);
}

function 算(身) {
  if (身.op === 'FADD1') return 身.ST0 + 身.ST1;
  if (身.op === 'FMUL1') return Math.round(身.ST0 * 身.ST1 / 1000);
  die('脑指令不认识：' + 身.op);
}

function 看() {
  const 身 = 读身();
  const recs = 读录();
  验录(身, recs);
  console.log(`阿0 · ${身.状态} · 宿主 ${身.宿主}`);
  console.log(`息数 ${身.息数} · 脑 ${身.脑} · op ${身.op} · ST0 ${身.ST0} · ST1 ${身.ST1}`);
  console.log(`记忆 ${身.记忆}（千分位 ${(身.记忆 / 1000).toFixed(3)}） · 成长 ${身.成长} · 变异 ${身.变异}`);
  console.log(`本地息录 ${recs.length} 条 · 息→${身.息数 + 1}`);
}

function 息() {
  const 身 = 读身();
  const recs = 读录();
  验录(身, recs);
  const c = 算(身);
  const last = recs[recs.length - 1];
  const r = { n: 身.息数 + 1, t: new Date().toISOString(), op: 身.op, a: 身.ST0, b: 身.ST1, c, prev: last ? last.h : ZERO };
  r.h = seal(r);
  fs.appendFileSync(LOG, JSON.stringify(r) + '\n', 'utf8');
  身.息数 = r.n;
  身.记忆 = c;
  身.状态 = '醒';
  fs.writeFileSync(STATE, JSON.stringify(身, null, 2) + '\n', 'utf8');
  console.log(`第${r.n}息：读(${r.a},${r.b}) → 算 ${r.op}=${r.c} → 记#${recs.length + 1} → 写 ${(r.c / 1000).toFixed(3)} → 睡→醒`);
}

function 验() {
  const 身 = 读身();
  const recs = 读录();
  验录(身, recs);
  console.log(`✓ 息录完整：本地 ${recs.length} 条 · 累计 ${身.息数} 息 · 记忆 ${(身.记忆 / 1000).toFixed(3)}`);
}

const cmd = process.argv[2] || '看';
try {
  锁内(() => {
    if (cmd === '看' || cmd === '醒') 看();
    else if (cmd === '息') 息();
    else if (cmd === '验') 验();
    else {
      console.log('用法：node 阿0.mjs 看｜息｜验');
      process.exitCode = 1;
    }
  });
} catch (e) {
  console.error('✗ ' + (e && e.message ? e.message : String(e)));
  process.exitCode = 1;
}
