#!/usr/bin/env node
// 楚轩族核 v0.13.0 — 独立 · 零外部依赖 · 只存事实 · 视图现算 · 回执回读盘原文
// 账本：同目录 族账.jsonl，一行一条，哈希链防篡改。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const V = '0.13.0';
const SELF = fileURLToPath(import.meta.url);
const LIMIT = 65536;
const HORIZON = 24; // 孤表沉底线：最近 HORIZON 条内没被任何语义边连上的表，只出活跃视图，不删证据
let LEDGER = path.join(process.env.CX_ROOT ? path.resolve(process.env.CX_ROOT) : path.dirname(SELF), '族账.jsonl');
const ZERO = '0'.repeat(64);
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const seal = (r) => sha(r.prev + '\n' + JSON.stringify([r.s, r.t, r.k, r.v, r.id]));
const clip = (s, n) => (s.length > n ? s.slice(0, n) + '…' : s);
const fail = (why) => { throw new Error(why); };
const 封头 = '压账承前：';
const 封头版 = 1;
const 是哈希 = (s) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
const 有封头 = (r) => r && typeof r.v === 'string' && r.v.startsWith(封头);

// 压账创世头：只从 v 里读并验形；sha256 由新卷创世记录的 h 封住。
function 读压头(r) {
  if (!有封头(r) || r.k !== '创') return null;
  let m;
  try { m = JSON.parse(r.v.slice(封头.length)); }
  catch { fail(`压账创世头不是 JSON @#${r.s}`); }
  if (!m || typeof m !== 'object' || Array.isArray(m) || m.版 !== 封头版) fail(`压账创世头版本不符 @#${r.s}`);
  const p = m.前卷;
  if (!p || typeof p !== 'object' || typeof p.文件 !== 'string' ||
      p.文件 !== `史/族账.${p.哈希}.jsonl` || !是哈希(p.哈希) ||
      !Number.isInteger(p.字节) || p.字节 < 0 ||
      !Number.isInteger(p.条数) || p.条数 < 1 ||
      !Number.isInteger(p.首号) || p.首号 !== 0 ||
      !Number.isInteger(p.末号) || p.末号 !== p.条数 - 1 ||
      !是哈希(p.末哈希) || !是哈希(p.创世哈希)) fail(`压账创世头前卷字段坏 @#${r.s}`);
  const c = m.承前;
  if (!c || typeof c !== 'object' ||
      !Number.isInteger(c.已挑) || c.已挑 < 0 ||
      !Number.isInteger(c.已结) || c.已结 < 0 ||
      !Number.isInteger(c.下一T) || c.下一T < 0) fail(`压账创世头承前字段坏 @#${r.s}`);
  if (!Number.isInteger(m.卷序) || m.卷序 < 2) fail(`压账创世头卷序坏 @#${r.s}`);
  return m;
}

// 一个逻辑卷的累计量：创世头里的“承前”+ 本卷本地记录。
function 封卷累计(recs, c) {
  const 基 = c.meta ? c.meta.承前 : null;
  let 已挑 = 基 ? 基.已挑 : 0;
  let 已结 = 基 ? 基.已结 : 0;
  let 本地开 = 0;
  for (const r of recs) {
    if (r.k === '挑') 已挑++;
    else if (r.k === '结') 已结++;
    else if (r.k === '开') 本地开++;
  }
  const last = recs[recs.length - 1];
  return {
    卷序: c.meta ? c.meta.卷序 : 1,
    已挑,
    已结,
    下一T: 基 ? 基.下一T + 本地开 : (last ? last.s + 1 : 0),
  };
}

function 下一任务号(recs, c = verify(recs)) {
  if (!c.ok) fail('链断：' + c.why);
  return 封卷累计(recs, c).下一T;
}

function 解析卷(buf, 名 = '账本') {
  const lines = buf.toString('utf8').split('\n').filter(Boolean);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    try { out.push(JSON.parse(lines[i])); }
    catch { fail(`${名} 物理第 ${i + 1} 行不是 JSON`); }
  }
  return out;
}

// 顺创世头递归校验所有封卷：文件哈希/字节数、卷内链、末号/末哈希、承前统计。
function 验封卷(recs, c = verify(recs)) {
  if (!c.ok) fail('链断：' + c.why);
  const base = path.dirname(LEDGER);
  const 链 = [];
  const seen = new Set();
  let meta = c.meta;
  let 条数 = 0;
  let 字节 = 0;
  while (meta) {
    const p = meta.前卷;
    if (seen.has(p.文件)) fail(`封卷循环引用：${p.文件}`);
    seen.add(p.文件);
    const pth = path.join(base, '史', `族账.${p.哈希}.jsonl`);
    if (!fs.existsSync(pth)) fail(`封卷缺档：${p.文件}`);
    const buf = fs.readFileSync(pth);
    const h = crypto.createHash('sha256').update(buf).digest('hex');
    if (h !== p.哈希) fail(`封卷哈希不符：${p.文件}`);
    if (buf.length !== p.字节) fail(`封卷字节不符：${p.文件}`);
    const old = 解析卷(buf, p.文件);
    if (!old.length) fail(`封卷为空：${p.文件}`);
    const oc = verify(old);
    if (!oc.ok) fail(`封卷链断 ${p.文件}：${oc.why}`);
    const first = old[0];
    const last = old[old.length - 1];
    if (old.length !== p.条数) fail(`封卷条数不符：${p.文件}`);
    if (first.s !== p.首号) fail(`封卷首号不符：${p.文件}`);
    if (first.h !== p.创世哈希) fail(`封卷创世哈希不符：${p.文件}`);
    if (last.s !== p.末号) fail(`封卷末号不符：${p.文件}`);
    if (last.h !== p.末哈希) fail(`封卷末哈希不符：${p.文件}`);
    const 旧计 = 封卷累计(old, oc);
    if (meta.卷序 !== 旧计.卷序 + 1) fail(`封卷卷序不符：${p.文件}`);
    if (meta.承前.已挑 !== 旧计.已挑 || meta.承前.已结 !== 旧计.已结 ||
        meta.承前.下一T !== 旧计.下一T) fail(`封卷承前统计不符：${p.文件}`);
    链.push({ 文件: p.文件, 哈希: p.哈希, 字节: buf.length, 条数: old.length, 末号: last.s, 末哈希: last.h });
    条数 += old.length;
    字节 += buf.length;
    meta = oc.meta;
  }
  return { ok: true, 卷数: 链.length, 条数, 字节, 链 };
}

// 证印（v0.11）：外部见证者可保存的紧凑前缀承诺；旧印须是当前账（含封卷链）的前缀
function 找卷(recs, 目标序, c) {
  const curSeq = c.meta ? c.meta.卷序 : 1;
  if (目标序 === curSeq) return recs;
  if (目标序 > curSeq) return null;
  let meta = c.meta;
  while (meta) {
    const p = meta.前卷;
    const pth = path.join(path.dirname(LEDGER), '史', `族账.${p.哈希}.jsonl`);
    const old = 解析卷(fs.readFileSync(pth), p.文件);
    const oc = verify(old);
    if (!oc.ok) fail(`封卷链断：${p.文件}`);
    const g = oc.meta ? oc.meta.卷序 : 1;
    if (g === 目标序) return old;
    meta = oc.meta;
  }
  return null;
}

function 证(args) {
  const recs = read();
  const c = verify(recs);
  if (!c.ok) fail('链断：' + c.why);
  if (!recs.length) fail('账本为空或缺失');
  验封卷(recs, c);
  const curSeq = c.meta ? c.meta.卷序 : 1;
  if (!args.length) {
    console.log(`证印|v1|卷=${curSeq}|条=${recs.length}|末=${recs[recs.length - 1].h}|创=${recs[0].h}`);
    return;
  }
  const s = args.join(' ').trim();
  const m = /^证印\|v1\|卷=(\d+)\|条=(\d+)\|末=([0-9a-f]{64})\|创=([0-9a-f]{64})$/.exec(s);
  if (!m) fail('证印格式不对：应为 证印|v1|卷=N|条=N|末=<64hex>|创=<64hex>');
  const 印 = { 卷: Number(m[1]), 条: Number(m[2]), 末: m[3], 创: m[4] };
  if (!Number.isInteger(印.卷) || 印.卷 < 1 || !Number.isInteger(印.条) || 印.条 < 1) fail('证印字段不合法');
  if (印.卷 > curSeq) fail(`证印比当前新：印卷 ${印.卷} > 当前卷 ${curSeq}（账本被回退或印不属本链）`);
  const old = 印.卷 === curSeq ? recs : 找卷(recs, 印.卷, c);
  if (!old) fail(`证印卷 ${印.卷} 不在当前封卷链中`);
  if (印.条 > old.length) fail(`账本短于证印：印记 ${印.条} 条，该卷只见 ${old.length} 条（疑截尾/回退）`);
  if (old[0].h !== 印.创) fail('证印创世哈希不符');
  if (old[印.条 - 1].h !== 印.末) fail(`证印末哈希不符（第 ${印.条 - 1} 号不符）`);
  console.log(`✓ 证印一致：印卷 ${印.卷} 条 ${印.条} → 当前卷 ${curSeq} 条 ${recs.length}（同卷/前缀一致）`);
}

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
  let meta = null;
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i];
    if (!r || typeof r !== 'object' || Array.isArray(r)) return { ok: false, why: `第 ${i + 1} 条不是记录对象`, at: i, open, done, meta };
    if (r.s !== i) return { ok: false, why: `seq 应 ${i} 实 ${r.s}`, at: i, open, done, meta };
    if (r.prev !== prev) return { ok: false, why: `prev 不符 @#${r.s}`, at: r.s, open, done, meta };
    if (seal(r) !== r.h) return { ok: false, why: `哈希不符 @#${r.s}`, at: r.s, open, done, meta };
    if (有封头(r)) {
      if (r.k !== '创' || i !== 0) return { ok: false, why: `压账创世头只能在 #0 创 @#${r.s}`, at: i, open, done, meta };
      try { meta = 读压头(r); }
      catch (e) { return { ok: false, why: e.message, at: i, open, done, meta }; }
    }
    prev = r.h;
    if (r.k === '开') open.set(r.id, r.v);
    else if (r.k === '结') {
      if (!open.has(r.id)) return { ok: false, why: `结无此单 ${r.id} @#${r.s}`, at: r.s, open, done, meta };
      done.set(r.id, r.v);
      open.delete(r.id);
    }
  }
  return { ok: true, why: '', open, done, meta };
}

// v0.6 自愈：每次成功写入后刷新好账备份，坏账由 愈 恢复
function 好账路径() { return path.join(path.dirname(LEDGER), '回滚', '族账.好.jsonl'); }
function 刷新好账() {
  if (!fs.existsSync(LEDGER)) return;
  const bak = 好账路径();
  fs.mkdirSync(path.dirname(bak), { recursive: true });
  const tmp = bak + '.tmp';
  fs.copyFileSync(LEDGER, tmp);
  fs.renameSync(tmp, bak);
}

// 红队补丁：普通写之前也要对好账——好账是可信锚，发现当前账比它短/分叉就拒写，绝不让普通写把好账覆盖回退
function 对好账拒回退(recs) {
  const bak = 好账路径();
  if (!fs.existsSync(bak)) return;
  const bk = 读盘(bak);
  const bakOk = !bk.无 && bk.badLine < 0 && bk.recs.length > 0 && 好前缀长(bk.recs) === bk.recs.length;
  if (!bakOk) return;
  const bakIsPrefix = bk.recs.length <= recs.length && bk.recs.every((r, i) => recs[i].h === r.h);
  if (!bakIsPrefix) {
    const curGen = verify(recs).meta?.卷序 ?? 1;
    const bakGen = verify(bk.recs).meta?.卷序 ?? 1;
    if (curGen > bakGen) return; // 新卷封头本身已验封且卷序更新，愈 会处理备份
    fail(`当前账与好账不一致（账 ${recs.length} 条 / 好账 ${bk.recs.length} 条）；先运行 愈，拒绝写并防止覆盖好账`);
  }
}

// 写锁：跨进程串行化 append / 备份刷新 / 自愈；锁文件 .族核.lock，超 10s 视为残留
function 锁内(fn) {
  const dir = path.dirname(LEDGER);
  fs.mkdirSync(dir, { recursive: true });
  const lp = path.join(dir, '.族核.lock');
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
      if (Date.now() - t0 > 5000) fail('写锁等待超时：' + lp);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  try { return fn(); } finally { try { fs.unlinkSync(lp); } catch {} }
}

// 唯一写入口：写前必验全链，坏账拒写；并发写者由 锁内 串行
function append(k, v, id = null) {
  return 锁内(() => 追加(k, v, id));
}

function 追加(k, v, id = null) {
  const recs = read();
  const c = verify(recs);
  if (!c.ok) fail('链断，拒写：' + c.why);
  验封卷(recs, c);
  对好账拒回退(recs);
  const last = recs[recs.length - 1];
  const r = { s: last ? last.s + 1 : 0, t: new Date().toISOString(), k, v, id, prev: last ? last.h : ZERO };
  r.h = seal(r);
  fs.appendFileSync(LEDGER, JSON.stringify(r) + '\n', 'utf8');
  刷新好账();
  return r;
}

// v0.13.0：回执回的是落盘后重读的原文（不是入参）；重读须全链验过
function 落盘(s) {
  const recs = read();
  const c = verify(recs);
  if (!c.ok) fail('落盘重读校验失败：' + c.why);
  const r = recs[s];
  if (!r || r.s !== s) fail(`落盘重读找不到 #${s}`);
  return r;
}

function good() {
  const recs = read();
  const c = verify(recs);
  if (!c.ok) fail('链断：' + c.why);
  验封卷(recs, c);
  return { recs, c };
}

// 体验造物环（v0.7 双通道·自决突变 M1）：验 → 满 12 条自挑 1 条 → 自动开造物单
// 通道按既有挑数轮换：偶数挑数→痛通道（修故障），奇数→益通道（放大好）；平手取先。
const PAIN = ['卡', '痛', '慢', '错', '缺', '难', '坏', '烦', '乱', '撞'];
const GAIN = ['省', '快', '通', '全', '清', '稳', '顺'];
const scoreBy = (s, ch) => {
  const tab = ch === '痛' ? PAIN : GAIN;
  return [...s].reduce((n, c) => n + (tab.includes(c) ? 1 : 0), 0);
};

function 轮(recs) {
  const 基 = recs.length && recs[0].k === '创' && 有封头(recs[0]) ? 读压头(recs[0]).承前 : null;
  const 承前 = 基 ? 基.已挑 : 0;
  let 已挑 = 承前;
  let 后 = -1;
  const 挑录 = [];
  for (const r of recs) if (r.k === '挑') { 已挑++; 后 = r.s; 挑录.push(r); }
  const 待选 = recs.filter((r) => r.k === '验' && r.s > 后);
  return { 已挑, 待选, 挑录, 承前 };
}

function autoPick(cands) {
  const before = read();
  const picks = 轮(before).已挑;
  const ch = picks % 2 === 0 ? '痛' : '益';
  const label = ch === '痛' ? '痛分' : '益分';
  let best = cands[0];
  let sc = scoreBy(best.v, ch);
  for (const r of cands.slice(1)) {
    const s = scoreBy(r.v, ch);
    if (s > sc) { best = r; sc = s; }
  }
  const pid = 'P' + (picks + 1);
  const pick = 追加('挑', `${best.v}｜${label} ${sc}｜源#${best.s}｜道:${ch}`, pid);
  const tid = 'T' + 下一任务号(read());
  const task = 追加('开', `体验造物·${pid}：${clip(best.v, 42)}`, tid);
  console.log(`挑 ${pid} #${pick.s} ${label} ${sc}：${clip(best.v, 60)}`);
  console.log(`开 ${task.id} ${task.v}`);
}

// 表网自组织（v0.3 第一版）：只读派生，不写盘
// 连：结→同号开；挑→源#所记的验；造物单→P号挑；任何记录正文提到 T/P 号→自动连过去
// 分：弱连通簇；死：无任何边且老于 HORIZON 条的表记「沉底」
function 表网(recs) {
  const byId = new Map();
  // 单号只指向开单/挑种的原记录；结单也带同一 T 号，不能覆盖它
  for (const r of recs) if (r.id && (r.k === '开' || r.k === '挑')) byId.set(r.id, r.s);
  const edges = new Set();
  const add = (a, b) => { if (a !== b && a >= 0 && b >= 0 && recs[a] && recs[b]) edges.add(`${a}>${b}`); };
  for (const r of recs) {
    if (r.k === '结' && r.id && byId.has(r.id)) add(r.s, byId.get(r.id));
    if (r.k === '挑') {
      const m = /源#(\d+)/.exec(r.v);
      if (m) add(r.s, Number(m[1]));
    }
    const seed = /体验造物·(P\d+)/.exec(r.v);
    if (r.k === '开' && seed && byId.has(seed[1])) add(r.s, byId.get(seed[1]));
    for (const t of r.v.matchAll(/\b(T\d+|P\d+)\b/g)) {
      if (byId.has(t[1])) add(r.s, byId.get(t[1]));
    }
  }
  const adj = new Map(recs.map((r) => [r.s, new Set()]));
  for (const e of edges) {
    const [a, b] = e.split('>').map(Number);
    adj.get(a).add(b);
    adj.get(b).add(a);
  }
  const seen = new Set();
  const comps = [];
  for (const r of recs) {
    if (seen.has(r.s)) continue;
    const stack = [r.s];
    const comp = [];
    seen.add(r.s);
    while (stack.length) {
      const x = stack.pop();
      comp.push(x);
      for (const y of adj.get(x)) if (!seen.has(y)) { seen.add(y); stack.push(y); }
    }
    comps.push(comp);
  }
  comps.sort((a, b) => b.length - a.length);
  const maxS = recs.length ? recs[recs.length - 1].s : -1;
  const dead = recs.filter((r) => adj.get(r.s).size === 0 && r.s < maxS - HORIZON).map((r) => r.s);
  return { nodes: recs.length, edges: edges.size, list: [...edges].map((e) => e.split('>').map(Number)), comps, dead };
}

function 醒() {
  if (!fs.existsSync(LEDGER)) {
    if (fs.existsSync(好账路径())) 愈();
    else append('创', '楚轩部落·族核诞生（2026-12-21）。三基因：效率·侵略·变异。只用族内现存之物与自己的头脑。');
  }
  const recs = read();
  const c = verify(recs);
  let 封 = { 卷数: 0, 条数: 0, 字节: 0 };
  if (c.ok) {
    try { 封 = 验封卷(recs, c); }
    catch (e) { c.ok = false; c.why = e.message; }
  }
  const last = recs[recs.length - 1];
  const bytes = fs.statSync(LEDGER).size;
  const kh = sha(fs.readFileSync(SELF, 'utf8')).slice(0, 8);
  console.log(`楚轩族核 v${V} · 指纹 ${kh}`);
  console.log('圣器台（入族先看）：圣器台.md · 身 族核/族账｜魂 族约｜天赋 灵感爆发｜种果 Ω-胚种-链账/器·链账');
  console.log(`账 #${last ? last.s : '-'} · ${recs.length} 条 · ${bytes} 字节${bytes > LIMIT ? ' · 超 64KiB 须压账' : ''} · 链 ${c.ok ? '完整' : '断'}${封.卷数 ? ` · 封卷 ${封.卷数} 卷` : ''}`);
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
  const st = c.ok ? 轮(recs) : { 待选: [], 已挑: 0, 承前: 0 };
  console.log(`体验 本轮 ${st.待选.length}/12 · 已挑 ${st.已挑}`);
  if (last) {
    const 头 = 有封头(last) ? 读压头(last) : null;
    if (头) console.log(`末条 #${last.s} 创 压账承前→旧末 #${头.前卷.末号}·${头.前卷.末哈希.slice(0, 12)}·已挑${头.承前.已挑}·已结${头.承前.已结}·下一T${头.承前.下一T}`);
    else console.log(`末条 #${last.s} ${last.k}${last.id ? ' ' + last.id : ''} ${clip(last.v, 60)}`);
  }
  console.log('用法：醒｜开 <题>｜结 <T号> <结论>｜记 <事>｜验 <体验>｜挑｜网｜分 <目录>｜史 <文件>｜史 验｜愈｜账 [n]｜查 <词>｜核｜试｜压｜压 验｜证 [旧印]');
  if (!c.ok) process.exitCode = 2;
  else if (c.open.size === 0) console.log('上手：在办 0 → 开 <题> 起一单，或 验 <体验> 记一条真事。');
}

function 开(args) {
  const title = args.join(' ').trim();
  if (!title) fail('用法：开 <题>');
  const { recs, c } = good();
  const id = 'T' + 下一任务号(recs, c);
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
  const 存 = 落盘(r.s);
  if (存.v !== v) fail(`回执对不上 #${r.s}：落盘原文「${存.v}」≠ 提交原文「${v}」`);
  console.log(`记 #${r.s}：${存.v}`);
}

function 验(args) {
  const v = args.join(' ').trim();
  if (!v) fail('用法：验 <体验一句>');
  锁内(() => {
    const r = 追加('验', v);
    const 存 = 落盘(r.s);
    if (存.v !== v) fail(`回执对不上 #${r.s}：落盘原文「${存.v}」≠ 提交原文「${v}」`);
    const st = 轮(read());
    console.log(`验 #${r.s} · 本轮 ${st.待选.length}/12：${存.v}`);
    if (st.待选.length >= 12) autoPick(st.待选.slice(0, 12));
  });
}

function 挑() {
  const st = 轮(read());
  console.log(`本轮 ${st.待选.length}/12 · 往轮已挑 ${st.已挑} 条${st.承前 ? `（承前 ${st.承前} 条见封卷）` : ''}`);
  if (!st.挑录.length) { console.log(`往轮挑录：无${st.承前 ? `（本卷；承前 ${st.承前} 条已封存）` : ''}`); return; }
  console.log(`往轮挑录（不是本轮结果${st.承前 ? '；本卷' : ''}）：`);
  for (const r of st.挑录.slice(-12)) {
    const cm = /道:([痛益])/.exec(r.v);
    const sm = /源#(\d+)/.exec(r.v);
    const body = clip(r.v.replace(/｜源#\d+｜道:[痛益]$/, ''), 80);
    const lab = cm ? cm[1] : (r.v.includes('｜痛分 ') ? '痛(旧录)' : r.v.includes('｜益分 ') ? '益(旧录)' : '?');
    console.log(`  ${r.id} 道:${lab} ${body}${sm ? ' ← 验#' + sm[1] : ''}`);
  }
}

function 网() {
  const recs = read();
  const c = verify(recs);
  if (!c.ok) fail('链断：' + c.why);
  const 封 = 验封卷(recs, c);
  const g = 表网(recs);
  console.log(`表网 · 节点 ${g.nodes} · 边 ${g.edges} · 簇 ${g.comps.length} · 最大簇 ${g.comps[0]?.length ?? 0} · 沉底 ${g.dead.length}${封.卷数 ? ` · 承前封卷 ${封.条数} 条` : ''}`);
  if (g.comps[0]?.length > 1) {
    const bySeq = new Map(recs.map((r) => [r.s, r]));
    const label = (s) => {
      const r = bySeq.get(s);
      return r ? `#${s} ${r.k}${r.id ? ' ' + r.id : ''} ${clip(r.v, 20)}` : '#' + s;
    };
    console.log(`最大簇（${g.comps[0].length} 个）：`);
    for (const s of g.comps[0]) console.log(`  ${label(s)}`);
    const big = new Set(g.comps[0]);
    const rel = g.list.filter(([a, b]) => big.has(a) && big.has(b));
    if (rel.length) console.log(`  连：${rel.map(([a, b]) => `#${a}→#${b}`).join(' ')}`);
  }
  if (g.dead.length) console.log(`沉底：${g.dead.map((s) => '#' + s).join(' ')}`);
}

// 传承协议（v0.4）：分裂传代，子承三壳——核壳（可执行）、志壳（族约/族策/种）、忆壳（承·忆.json + 子账创世）
function 拷树(s, d) {
  fs.mkdirSync(d, { recursive: true });
  for (const e of fs.readdirSync(s, { withFileTypes: true })) {
    const ss = path.join(s, e.name);
    const dd = path.join(d, e.name);
    if (e.isDirectory()) 拷树(ss, dd);
    else fs.copyFileSync(ss, dd);
  }
}

function 分(args) {
  const destArg = args.join(' ').trim();
  if (!destArg) fail('用法：分 <目标目录>');
  const src = path.dirname(SELF);
  const dest = path.resolve(process.cwd(), destArg);
  if (dest === src) fail('不能分到自身目录');
  if (fs.existsSync(dest)) {
    if (!fs.statSync(dest).isDirectory()) fail('目标不是目录：' + dest);
    if (fs.readdirSync(dest).length) fail('目标目录非空，拒绝覆盖：' + dest);
  }
  const { recs, c } = good();
  const last = recs[recs.length - 1];
  const tail = last ? last.h.slice(0, 12) : ZERO.slice(0, 12);
  fs.mkdirSync(dest, { recursive: true });
  fs.copyFileSync(SELF, path.join(dest, '族核.mjs'));
  for (const f of ['族约.md', '族策.md']) {
    const s = path.join(src, f);
    if (fs.existsSync(s)) fs.copyFileSync(s, path.join(dest, f));
  }
  if (fs.existsSync(path.join(src, '种'))) 拷树(path.join(src, '种'), path.join(dest, '种'));
  const when = new Date().toISOString();
  const 计 = 封卷累计(recs, c);
  const 忆 = {
    承自: '楚轩部落',
    分时: when,
    母账: { 条数: recs.length, 末号: last ? last.s : -1, 末哈希: last ? last.h : ZERO, 卷序: 计.卷序, 封卷: c.meta ? c.meta.前卷.文件 : null },
    在办: [...c.open].map(([id, t]) => ({ id, t })),
    已结数: 计.已结,
    三壳: { 核壳: '族核.mjs', 志壳: '族约.md + 族策.md + 种/', 忆壳: '承·忆.json + 族账.jsonl 创世条' },
  };
  fs.writeFileSync(path.join(dest, '承·忆.json'), JSON.stringify(忆, null, 2) + '\n', 'utf8');
  const real = LEDGER;
  try {
    LEDGER = path.join(dest, '族账.jsonl');
    append('创', `承自楚轩部落#${last ? last.s : -1}·${tail}｜涟漪胚种v1.0+压力场v4.0｜初始 域数·时脉·络表网｜分时 ${when}`);
    const cc = verify(read());
    if (!cc.ok) fail('子账自检失败：' + cc.why);
  } finally {
    LEDGER = real;
  }
  const r = append('分', `分家→${dest}｜子承母#${last ? last.s : -1}·${tail.slice(0, 8)}｜三壳 核·志·忆`, null);
  console.log(`分 → ${dest}`);
  console.log('三壳：核壳 族核.mjs · 志壳 族约+族策+种 · 忆壳 承·忆.json+子账创世');
  console.log(`子账 1 条 · 承母 #${last ? last.s : -1} ${tail.slice(0, 8)} · 母账记 #${r.s}`);
}

// 宪章第五条 · 史层（v0.5）：历史版本永久存档，哈希入账，只增不改
// 史 <文件> = 复制进 史/<名>.<sha8><ext> 并记一条 k=史；史 = 列档；史 验 = 逐份复算哈希
function 史(args) {
  const recs = read();
  const c = verify(recs);
  if (!c.ok) fail('链断：' + c.why);
  const 封 = 验封卷(recs, c);
  const base = path.dirname(LEDGER);
  const dir = path.join(base, '史');
  if (args[0] === '验') {
    const items = recs.filter((r) => r.k === '史');
    let bad = 0;
    for (const r of items) {
      const m = /^(.+) sha256=([0-9a-f]{64})$/.exec(r.v);
      if (!m) { console.log(`✗ #${r.s} 记录格式坏`); bad++; continue; }
      const p = path.join(base, ...m[1].split('/'));
      if (!fs.existsSync(p)) { console.log(`✗ #${r.s} 缺档 ${m[1]}`); bad++; continue; }
      const h = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
      if (h !== m[2]) { console.log(`✗ #${r.s} 档已变 ${m[1]}`); bad++; }
    }
    if (bad) fail(`史档 ${items.length} 份，坏 ${bad} 份`);
    console.log(`史档 ${items.length} 份全对上${封.卷数 ? '（本卷）' : ''}`);
    if (封.卷数) {
      for (const v of 封.链) console.log(`✓ 封卷 ${v.文件} sha256=${v.哈希} · ${v.条数} 条 · ${v.字节} 字节 · 末#${v.末号}`);
      console.log(`封卷 ${封.卷数} 卷全对上 · 归档 ${封.条数} 条 ${封.字节} 字节`);
    }
    return;
  }
  if (!args.length) {
    const items = recs.filter((r) => r.k === '史');
    for (const r of items) console.log(`#${r.s} ${r.v.replace(/ sha256=.*/, '')}`);
    console.log(`史档 ${items.length} 份${封.卷数 ? '（本卷）' : ''}`);
    if (封.卷数) {
      for (const v of 封.链) console.log(`封卷 ${v.文件} sha256=${v.哈希} · ${v.条数} 条 · ${v.字节} 字节`);
      console.log(`封卷 ${封.卷数} 卷 · 归档 ${封.条数} 条 ${封.字节} 字节`);
    }
    return;
  }
  const src = path.resolve(process.cwd(), args.join(' ').trim());
  if (!fs.existsSync(src) || !fs.statSync(src).isFile()) fail('无此文件：' + src);
  const buf = fs.readFileSync(src);
  const full = crypto.createHash('sha256').update(buf).digest('hex');
  const ext = path.extname(src);
  const snap = `${path.basename(src, ext)}.${full.slice(0, 8)}${ext}`;
  const rel = `史/${snap}`;
  const v = `${rel} sha256=${full}`;
  const old = recs.find((r) => r.k === '史' && r.v === v);
  if (old) { console.log(`史已有 ${rel} @#${old.s}`); return; }
  fs.mkdirSync(dir, { recursive: true });
  const dst = path.join(dir, snap);
  if (fs.existsSync(dst)) {
    const h2 = crypto.createHash('sha256').update(fs.readFileSync(dst)).digest('hex');
    if (h2 !== full) fail('史档同名内容不同，拒绝覆盖：' + rel);
  } else {
    fs.copyFileSync(src, dst);
  }
  const r = append('史', v, null);
  console.log(`史 #${r.s} ${rel}`);
}

// 自愈（v0.6）：检测断口→优先用最近好账备份恢复，备份也坏则截到最长好前缀；坏账先另存，再记一条 愈
function 读盘(p) {
  if (!fs.existsSync(p)) return { 无: true, recs: [], raw: '', badLine: -1 };
  const raw = fs.readFileSync(p, 'utf8');
  const lines = raw.split('\n').filter(Boolean);
  const recs = [];
  let badLine = -1;
  for (let i = 0; i < lines.length; i++) {
    try { recs.push(JSON.parse(lines[i])); }
    catch { badLine = i; break; }
  }
  return { 无: false, recs, raw, badLine };
}

function 好前缀长(recs) {
  let prev = ZERO;
  const open = new Set();
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i];
    if (!r || typeof r !== 'object' || Array.isArray(r)) return i;
    if (r.s !== i) return i;
    if (r.prev !== prev) return i;
    if (seal(r) !== r.h) return i;
    if (有封头(r)) {
      if (r.k !== '创' || i !== 0) return i;
      try { 读压头(r); } catch { return i; }
    }
    prev = r.h;
    if (r.k === '开') open.add(r.id);
    else if (r.k === '结') {
      if (!open.has(r.id)) return i;
      open.delete(r.id);
    }
  }
  return recs.length;
}

function 愈() {
  return 锁内(愈体);
}

function 愈体() {
  const base = path.dirname(LEDGER);
  const bak = 好账路径();
  const cur = 读盘(LEDGER);
  const bk = 读盘(bak);
  const bakOk = !bk.无 && bk.badLine < 0 && bk.recs.length > 0 && 好前缀长(bk.recs) === bk.recs.length;
  const preLen = 好前缀长(cur.recs);
  const curValid = !cur.无 && cur.badLine < 0 && cur.recs.length > 0 && preLen === cur.recs.length;
  // 好账判定：链完整还不够，必须不比好账备份旧，也不能与它分叉（防截尾后报无伤）
  if (curValid) {
    const cv = verify(cur.recs);
    if (cv.meta) 验封卷(cur.recs, cv);
    if (!bakOk) {
      刷新好账();
      console.log(`无伤：链完整 ${cur.recs.length} 条；好账备份已重建`);
      return;
    }
    const bakIsPrefix = bk.recs.length <= cur.recs.length && bk.recs.every((r, i) => cur.recs[i].h === r.h);
    if (bakIsPrefix) {
      if (bk.recs.length !== cur.recs.length) 刷新好账();
      console.log(`无伤：链完整 ${cur.recs.length} 条；好账备份已刷新`);
      return;
    }
    const curGen = cv.meta?.卷序 ?? 1;
    const bakGen = verify(bk.recs).meta?.卷序 ?? 1;
    if (curGen > bakGen) {
      刷新好账();
      console.log(`无伤：链完整 ${cur.recs.length} 条；好账备份已换至新卷`);
      return;
    }
  }
  let 因 = '账本缺失或为空';
  if (curValid) {
    因 = `有效链与好账不一致（账 ${cur.recs.length} 条 / 好账 ${bk.recs.length} 条）`;
  } else if (!cur.无) {
    if (cur.badLine >= 0) 因 = `第 ${cur.badLine + 1} 行不是 JSON`;
    else if (cur.recs.length === 0) 因 = '账本空';
    else { const cc = verify(cur.recs); 因 = cc.ok ? '账本空' : cc.why; }
  }
  let 坏档 = '（无账本）';
  if (!cur.无) {
    const dir = path.join(base, '回滚');
    fs.mkdirSync(dir, { recursive: true });
    坏档 = `回滚/族账.坏.${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`;
    fs.copyFileSync(LEDGER, path.join(base, ...坏档.split('/')));
  }
  let 方式;
  let 源;
  let 条数;
  if (bakOk) {
    方式 = '备份恢复';
    条数 = bk.recs.length;
    源 = bk.recs.map((r) => JSON.stringify(r)).join('\n') + '\n';
  } else if (preLen > 0) {
    方式 = '前缀截断';
    条数 = preLen;
    源 = cur.recs.slice(0, preLen).map((r) => JSON.stringify(r)).join('\n') + '\n';
  } else {
    fail(`愈不了：备份不可用且账本无有效前缀；坏账存于 ${坏档}`);
  }
  const tmp = LEDGER + '.愈.tmp';
  fs.writeFileSync(tmp, 源, 'utf8');
  fs.renameSync(tmp, LEDGER);
  const r = 追加('愈', `${方式} ${条数} 条；原断：${因}；坏账存 ${坏档}`, null);
  console.log(`愈：${方式} ${条数} 条 → 新记 #${r.s} · 原断：${因}${坏档.startsWith('回滚/') ? ' · 坏账存 ' + 坏档 : ''}`);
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
  const 封 = 验封卷(recs, c);
  const 计 = 封卷累计(recs, c);
  console.log(`链完整 · ${recs.length} 条 · 在办 ${c.open.size} · 完 ${计.已结}${封.卷数 ? ` · 封卷 ${封.卷数} 卷（归档 ${封.条数} 条）` : ''}`);
}

// 压账：只收干净切点（在办 0、本轮待选 0）。旧卷原字节进 史/族账.<sha256>.jsonl；
// 新卷 #0 创世头在 v 中封住旧末号/旧末哈希/归档哈希，并把挑数、结数、下一 T 号承到新卷。
function 压(args = []) {
  const sub = args[0];
  if (sub === '验') {
    const recs = read();
    const c = verify(recs);
    if (!c.ok) fail(c.why);
    const 封 = 验封卷(recs, c);
    if (!封.卷数) { console.log('封卷 0 卷 · 本卷未压账'); return; }
    for (const v of 封.链) console.log(`封卷 ${v.文件} sha256=${v.哈希} · ${v.条数} 条 · ${v.字节} 字节 · 末#${v.末号}`);
    console.log(`封卷 ${封.卷数} 卷全对上 · 归档 ${封.条数} 条 ${封.字节} 字节`);
    return;
  }
  if (sub) fail('用法：压｜压 验');
  锁内(压体);
}

function 压体() {
  const recs = read();
  const c = verify(recs);
  if (!c.ok) fail('链断，拒压：' + c.why);
  if (!recs.length) fail('无可压账：账本为空');
  if (recs.length <= 1) fail('无可压账：本卷仅创世记录');
  if (c.open.size) fail(`压账须干净切点：在办 ${c.open.size}（先结单）`);
  const st = 轮(recs);
  if (st.待选.length) fail(`压账须干净切点：本轮待选 ${st.待选.length}/12（先清本轮）`);
  const 旧封 = 验封卷(recs, c);
  const base = path.dirname(LEDGER);
  const buf = fs.readFileSync(LEDGER);
  const full = crypto.createHash('sha256').update(buf).digest('hex');
  const rel = `史/族账.${full}.jsonl`;
  const dir = path.join(base, '史');
  const dst = path.join(dir, `族账.${full}.jsonl`);
  fs.mkdirSync(dir, { recursive: true });
  if (fs.existsSync(dst)) {
    const h2 = crypto.createHash('sha256').update(fs.readFileSync(dst)).digest('hex');
    if (h2 !== full) fail('封卷同名内容不同，拒绝覆盖：' + rel);
  } else {
    const tmp = dst + `.tmp.${process.pid}`;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, dst);
  }
  const last = recs[recs.length - 1];
  const 计 = 封卷累计(recs, c);
  const meta = {
    版: 封头版,
    卷序: 计.卷序 + 1,
    前卷: {
      文件: rel,
      哈希: full,
      字节: buf.length,
      条数: recs.length,
      首号: recs[0].s,
      末号: last.s,
      末哈希: last.h,
      创世哈希: recs[0].h,
    },
    承前: { 已挑: 计.已挑, 已结: 计.已结, 下一T: 计.下一T },
    压时: new Date().toISOString(),
  };
  const r = { s: 0, t: meta.压时, k: '创', v: 封头 + JSON.stringify(meta), id: null, prev: ZERO };
  r.h = seal(r);
  const txt = JSON.stringify(r) + '\n';
  const tmpLedger = LEDGER + '.压.tmp';
  fs.writeFileSync(tmpLedger, txt, 'utf8');
  fs.renameSync(tmpLedger, LEDGER);
  刷新好账();
  const nc = verify(read());
  if (!nc.ok) fail('压后自检失败：' + nc.why);
  const n封 = 验封卷(read(), nc);
  if (n封.卷数 !== 旧封.卷数 + 1) fail('压后封卷层数不符');
  console.log(`压：旧卷 ${recs.length} 条 ${buf.length} 字节 → ${rel} sha256=${full}`);
  console.log(`新卷 #0 创 · 引旧末 #${last.s} ${last.h.slice(0, 16)}… · 承前 已挑${计.已挑} 已结${计.已结} 下一T${计.下一T} · ${Buffer.byteLength(txt)} 字节`);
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
  const check = (name, cond, detail = '') => {
    total++;
    if (cond) pass++;
    else log0(`✗ ${name} ${String(detail).trim().split('\n')[0]}`);
  };
  try {
    LEDGER = path.join(tmp, '族账.jsonl');
    let r = run('醒');
    check('醒·创世', r.status === 0 && r.stdout.includes('链 完整') && r.stdout.includes('在办 0') && r.stdout.includes('圣器台'));
    r = run('开', '试单甲');
    const id = (r.stdout.match(/T\d+/) || [])[0];
    check('开', r.status === 0 && !!id);
    r = run('记', '试记一条');
    check('记', r.status === 0);
    // v0.13.0 回执回读：落盘被短写/改字时，记不得报成功（注入 fs.appendFileSync，事后复原临时账）
    {
      const bakL = fs.readFileSync(LEDGER);
      const bakG = fs.readFileSync(好账路径());
      const origAppend = fs.appendFileSync;
      try {
        fs.appendFileSync = (p, data, ...rest) => {
          if (String(p) === LEDGER) {
            const b = Buffer.from(String(data), 'utf8');
            return origAppend.call(fs, p, b.subarray(0, Math.floor(b.length * 0.6)), ...rest);
          }
          return origAppend.call(fs, p, data, ...rest);
        };
        r = run('记', '注入短写');
        check('短写不报成功', r.status !== 0);
        fs.appendFileSync = (p, data, ...rest) => {
          if (String(p) === LEDGER) return origAppend.call(fs, p, String(data).replace('注入改字', '注入乱码'), ...rest);
          return origAppend.call(fs, p, data, ...rest);
        };
        fs.writeFileSync(LEDGER, bakL);
        r = run('记', '注入改字');
        check('改字不报成功', r.status !== 0);
      } finally {
        fs.appendFileSync = origAppend;
        fs.writeFileSync(LEDGER, bakL);
        fs.writeFileSync(好账路径(), bakG);
      }
    }
    r = run('查', '试单');
    check('查', r.status === 0 && r.stdout.includes('T1'));
    r = run('结', id, '试结');
    check('结', r.status === 0);
    r = run('结', id, '重复结');
    check('拒重复结', r.status !== 0);
    r = run('账', '3');
    check('账', r.status === 0 && r.stdout.trim().split('\n').length === 3);
    // 体验造物环：11 条不挑；第 12 条触发；首轮走痛通道（高分胜）
    for (let i = 0; i < 11; i++) r = run('验', `体验${i} 平常`);
    let q = run('挑');
    check('11 不挑', q.status === 0 && q.stdout.includes('本轮 11/12') && q.stdout.includes('已挑 0'));
    r = run('验', '第十二条 很卡很痛');
    check('12 触发挑', r.status === 0 && r.stdout.includes('挑 P1') && r.stdout.includes('痛分 2') && /开 T\d+/.test(r.stdout));
    const tid = (r.stdout.match(/开 (T\d+)/) || [])[1];
    q = run('挑');
    check('挑 视图', q.status === 0 && q.stdout.includes('已挑 1') && q.stdout.includes('痛分 2') && q.stdout.includes('道:痛'));
    q = run('醒');
    check('醒 示本轮与在办', q.status === 0 && q.stdout.includes('体验 本轮 0/12') && q.stdout.includes(tid));
    q = run('结', tid, '留：试造通过');
    check('结 造物单', q.status === 0);
    // 第二轮走益通道：前面 11 条零益分，第 12 条「全/省」得 2 分，应选它
    for (let i = 0; i < 11; i++) r = run('验', `平${i}`);
    r = run('验', '平11 一屏看全省事');
    check('益通道·高分胜', r.status === 0 && r.stdout.includes('挑 P2') && r.stdout.includes('益分 2') && r.stdout.includes('：平11'), r.stdout + r.stderr);
    q = run('挑');
    check('挑·标双道', q.status === 0 && q.stdout.includes('道:痛') && q.stdout.includes('道:益') && q.stdout.includes('已挑 2') && q.stdout.includes('本轮 0/12') && q.stdout.includes('往轮挑录'), q.stdout + q.stderr);
    q = run('网');
    check('表网·连分沉', q.status === 0 && q.stdout.includes('节点 33') && q.stdout.includes('边 6') && q.stdout.includes('簇 27') && q.stdout.includes('最大簇 4') && q.stdout.includes('最大簇（4 个）') && q.stdout.includes('连：') && q.stdout.includes('沉底 6'), q.stdout.replace(/\n/g, ' || ') + q.stderr);
    // 第三轮回到痛通道：全零痛分时平手取先（最早）
    for (let i = 0; i < 12; i++) r = run('验', `同${i} 平常`);
    check('痛通道·平手取先', r.status === 0 && r.stdout.includes('挑 P3') && r.stdout.includes('痛分 0') && r.stdout.includes('：同0'), r.stdout + r.stderr);
    // 传承协议：分到临时子目录，子承三壳、子账自醒；非空目标拒覆盖
    const childDir = path.join(tmp, '子落');
    q = run('分', childDir);
    check('分·子承三壳', q.status === 0 && q.stdout.includes('分 →') && fs.existsSync(path.join(childDir, '族核.mjs')) && fs.existsSync(path.join(childDir, '承·忆.json')) && fs.existsSync(path.join(childDir, '族账.jsonl')), q.stdout + q.stderr);
    const realLedger = LEDGER;
    LEDGER = path.join(childDir, '族账.jsonl');
    q = run('核');
    check('子·链完整', q.status === 0 && q.stdout.includes('链完整 · 1 条'), q.stdout + q.stderr);
    q = run('醒');
    check('子·自醒', q.status === 0 && q.stdout.includes('链 完整') && q.stdout.includes('在办 0'), q.stdout + q.stderr);
    LEDGER = realLedger;
    q = run('分', childDir);
    check('拒覆盖非空', q.status !== 0, q.stdout + q.stderr);
    // 宪章第五条 · 史层：封存入账、列档、验好、同档不重封、改档被查出
    const doc = path.join(tmp, '约试.md');
    fs.writeFileSync(doc, '# 试约\n旧行不改\n', 'utf8');
    q = run('史', doc);
    const snapRel = (q.stdout.match(/史 #\d+ (史\/\S+)/) || [])[1];
    check('史·封存', q.status === 0 && !!snapRel && fs.existsSync(path.join(tmp, ...(snapRel || '').split('/'))), q.stdout + q.stderr);
    q = run('史');
    check('史·列档', q.status === 0 && q.stdout.includes('史档 1 份'), q.stdout + q.stderr);
    q = run('史', '验');
    check('史·验好', q.status === 0 && q.stdout.includes('1 份全对上'), q.stdout + q.stderr);
    q = run('史', doc);
    check('史·不重封', q.status === 0 && q.stdout.includes('史已有'), q.stdout + q.stderr);
    if (snapRel) {
      const sp = path.join(tmp, ...snapRel.split('/'));
      fs.writeFileSync(sp, fs.readFileSync(sp, 'utf8') + '改', 'utf8');
    }
    q = run('史', '验');
    check('史·捕档变', q.status !== 0 && (q.stdout + q.stderr).includes('档已变'), q.stdout + q.stderr);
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
    // 自愈：备份恢复（改尾账）、无账复生（账本被删）、坏账+坏备份→前缀截断
    q = run('愈');
    check('愈·备份恢复', q.status === 0 && q.stdout.includes('备份恢复') && q.stdout.includes('坏账存'), q.stdout + q.stderr);
    q = run('核');
    check('愈·后链完整', q.status === 0 && q.stdout.includes('链完整'), q.stdout + q.stderr);
    fs.rmSync(p, { force: true });
    q = run('愈');
    check('愈·无账复生', q.status === 0 && q.stdout.includes('备份恢复') && q.stdout.includes('账本缺失'), q.stdout + q.stderr);
    q = run('核');
    check('愈·复生链完整', q.status === 0 && q.stdout.includes('链完整'), q.stdout + q.stderr);
    // 红队补丁：有效链被截尾（仍能过 核）也必须被 愈 识破并从好账恢复
    const fullTxt = fs.readFileSync(p, 'utf8').trim().split('\n');
    fs.writeFileSync(p, fullTxt.slice(0, -1).join('\n') + '\n', 'utf8');
    q = run('愈');
    check('愈·截尾恢复', q.status === 0 && q.stdout.includes('有效链与好账不一致') && q.stdout.includes('备份恢复'), q.stdout + q.stderr);
    q = run('核');
    check('愈·截尾后完整', q.status === 0 && q.stdout.includes(`链完整 · ${fullTxt.length + 1} 条`), q.stdout + q.stderr);
    // 红队补丁：账里混入 JSON null 不得崩栈，核报错、愈恢复
    fs.appendFileSync(p, 'null\n', 'utf8');
    q = run('核');
    check('核·拒null记录', q.status !== 0 && q.stderr.includes('不是记录对象') && !q.stderr.includes('TypeError'), q.stdout + q.stderr);
    q = run('愈');
    check('愈·null恢复', q.status === 0 && q.stdout.includes('不是记录对象') && q.stdout.includes('备份恢复'), q.stdout + q.stderr);
    q = run('核');
    check('愈·null后完整', q.status === 0 && q.stdout.includes('链完整'), q.stdout + q.stderr);
    const bakP = 好账路径();
    for (const fp of [p, bakP]) {
      const LL = fs.readFileSync(fp, 'utf8').trim().split('\n');
      const o = JSON.parse(LL[LL.length - 1]);
      o.v += '!!';
      LL[LL.length - 1] = JSON.stringify(o);
      fs.writeFileSync(fp, LL.join('\n') + '\n', 'utf8');
    }
    q = run('愈');
    check('愈·前缀截断', q.status === 0 && q.stdout.includes('前缀截断'), q.stdout + q.stderr);
    q = run('核');
    check('愈·截后链完整', q.status === 0 && q.stdout.includes('链完整'), q.stdout + q.stderr);
    // 红队补丁回归：有效截尾后普通写必须拒，好账不得被覆盖；随后 愈 可复原
    const 好账前 = fs.readFileSync(好账路径(), 'utf8');
    const 现账行 = fs.readFileSync(p, 'utf8').trim().split('\n');
    fs.writeFileSync(p, 现账行.slice(0, -1).join('\n') + '\n', 'utf8');
    q = run('记', '截尾后写');
    check('写·拒回退覆盖', q.status !== 0 && fs.readFileSync(好账路径(), 'utf8') === 好账前, q.stdout + q.stderr);
    q = run('愈');
    check('写拒后·愈可复原', q.status === 0 && q.stdout.includes('备份恢复'), q.stdout + q.stderr);
    // 压账：旧卷原字节入史、新卷创世承前；新卷核心命令、封卷追溯、叠压
    const compDir = path.join(tmp, '压试');
    fs.mkdirSync(compDir, { recursive: true });
    LEDGER = path.join(compDir, '族账.jsonl');
    run('醒');
    run('开', '压前单');
    run('结', 'T1', '压前结');
    for (let round = 1; round <= 2; round++) {
      let pickOut;
      for (let i = 0; i < 12; i++) pickOut = run('验', `压前体验${round}-${i}`);
      const pt = (pickOut.stdout.match(/开 (T\d+)/) || [])[1];
      check(`压前第${round}挑`, pickOut.status === 0 && !!pt, pickOut.stdout + pickOut.stderr);
      run('结', pt, '压前留');
    }
    const oldBuf = fs.readFileSync(LEDGER);
    const oldRecs = oldBuf.toString('utf8').trim().split('\n').map(JSON.parse);
    const oldLast = oldRecs[oldRecs.length - 1];
    const oldHash = crypto.createHash('sha256').update(oldBuf).digest('hex');
    const compLedger = LEDGER;
    const archiveRel = `史/族账.${oldHash}.jsonl`;
    const archivePath = path.join(compDir, '史', `族账.${oldHash}.jsonl`);
    q = run('压');
    check('压·封卷', q.status === 0 && q.stdout.includes(`压：旧卷 ${oldRecs.length} 条 ${oldBuf.length} 字节`) && q.stdout.includes(archiveRel), q.stdout + q.stderr);
    check('压·原字节', fs.existsSync(archivePath) && Buffer.compare(fs.readFileSync(archivePath), oldBuf) === 0);
    const newRecs = fs.readFileSync(compLedger, 'utf8').trim().split('\n').map(JSON.parse);
    const head = newRecs.length === 1 ? JSON.parse(newRecs[0].v.slice(封头.length)) : null;
    check('压·新卷承前', !!head && head.前卷.哈希 === oldHash && head.前卷.末号 === oldLast.s && head.前卷.末哈希 === oldLast.h && head.承前.已挑 === 2 && head.承前.已结 === 3 && head.承前.下一T === 33, JSON.stringify(head));
    q = run('压');
    check('压·仅创世拒再压', q.status !== 0 && q.stderr.includes('仅创世记录'), q.stdout + q.stderr);
    q = run('核');
    check('压后核', q.status === 0 && q.stdout.includes('链完整 · 1 条') && q.stdout.includes('完 3') && q.stdout.includes(`封卷 1 卷（归档 ${oldRecs.length} 条）`), q.stdout + q.stderr);
    q = run('压', '验');
    check('压验·旧账对上', q.status === 0 && q.stdout.includes('封卷 1 卷全对上') && q.stdout.includes(`归档 ${oldRecs.length} 条 ${oldBuf.length} 字节`), q.stdout + q.stderr);
    q = run('史', '验');
    check('压后史验', q.status === 0 && q.stdout.includes('史档 0 份全对上（本卷）') && q.stdout.includes('封卷 1 卷全对上'), q.stdout + q.stderr);
    q = run('醒');
    check('压后醒承前', q.status === 0 && q.stdout.includes('链 完整') && q.stdout.includes('封卷 1 卷') && q.stdout.includes('已挑 2') && q.stdout.includes('本轮 0/12'), q.stdout + q.stderr);
    q = run('挑');
    check('压后挑承前', q.status === 0 && q.stdout.includes('已挑 2') && q.stdout.includes('承前 2'), q.stdout + q.stderr);
    q = run('开', '新卷试单');
    check('压后开·续 T33', q.status === 0 && q.stdout.includes('开 T33'), q.stdout + q.stderr);
    run('结', 'T33', '新卷试结');
    run('记', '新卷续记');
    q = run('查', '新卷续记');
    check('压后查', q.status === 0 && q.stdout.includes('命中 1'), q.stdout + q.stderr);
    q = run('网');
    check('压后网', q.status === 0 && q.stdout.includes('表网 · 节点') && q.stdout.includes(`承前封卷 ${oldRecs.length} 条`), q.stdout + q.stderr);
    let r3;
    for (let i = 0; i < 12; i++) r3 = run('验', `新卷体验${i}`);
    check('压后验挑·续 P3/T34', r3.status === 0 && r3.stdout.includes('挑 P3') && r3.stdout.includes('开 T34'), r3.stdout + r3.stderr);
    run('结', 'T34', '新卷造物结');
    q = run('挑');
    check('压后挑录 P3', q.status === 0 && q.stdout.includes('已挑 3') && q.stdout.includes('P3') && q.stdout.includes('道:痛'), q.stdout + q.stderr);
    const doc2 = path.join(compDir, '新约试.md');
    fs.writeFileSync(doc2, '# 新卷史档\n', 'utf8');
    q = run('史', doc2);
    check('压后史封存', q.status === 0 && q.stdout.includes('史 #'), q.stdout + q.stderr);
    q = run('史', '验');
    check('压后史验双轨', q.status === 0 && q.stdout.includes('史档 1 份全对上（本卷）') && q.stdout.includes('封卷 1 卷全对上'), q.stdout + q.stderr);
    const child2 = path.join(tmp, '压试分家');
    q = run('分', child2);
    check('压后分', q.status === 0 && fs.existsSync(path.join(child2, '承·忆.json')), q.stdout + q.stderr);
    const mem2 = JSON.parse(fs.readFileSync(path.join(child2, '承·忆.json'), 'utf8'));
    check('压后分·忆带封卷', mem2.母账.卷序 === 2 && mem2.母账.封卷 === archiveRel, JSON.stringify(mem2.母账));
    LEDGER = path.join(child2, '族账.jsonl');
    q = run('核');
    check('压后分子卷核', q.status === 0 && q.stdout.includes('链完整 · 1 条'), q.stdout + q.stderr);
    q = run('史', '验');
    check('压后分子卷不承封卷', q.status === 0 && !q.stdout.includes('封卷'), q.stdout + q.stderr);
    LEDGER = compLedger;
    const badTxt = fs.readFileSync(compLedger, 'utf8').trim().split('\n');
    const badLast = JSON.parse(badTxt[badTxt.length - 1]);
    badLast.v += '!';
    badTxt[badTxt.length - 1] = JSON.stringify(badLast);
    fs.writeFileSync(compLedger, badTxt.join('\n') + '\n', 'utf8');
    q = run('核');
    check('压后核·捕新卷篡改', q.status !== 0 && q.stderr.includes('哈希不符'), q.stdout + q.stderr);
    q = run('愈');
    check('压后愈·备份恢复', q.status === 0 && q.stdout.includes('备份恢复'), q.stdout + q.stderr);
    q = run('核');
    check('压后愈·链完整', q.status === 0 && q.stdout.includes('链完整') && q.stdout.includes('封卷 1 卷'), q.stdout + q.stderr);
    q = run('压', '验');
    check('压后愈·封卷仍验', q.status === 0 && q.stdout.includes('封卷 1 卷全对上'), q.stdout + q.stderr);
    const archiveSaved = fs.readFileSync(archivePath);
    const archiveBad = Buffer.from(archiveSaved);
    archiveBad[archiveBad.length - 2] ^= 1;
    fs.writeFileSync(archivePath, archiveBad);
    q = run('压', '验');
    check('压验·捕封卷篡改', q.status !== 0 && q.stderr.includes('封卷哈希不符'), q.stdout + q.stderr);
    q = run('核');
    check('压后核·捕封卷篡改', q.status !== 0 && q.stderr.includes('封卷哈希不符'), q.stdout + q.stderr);
    q = run('史', '验');
    check('压后史验·捕封卷篡改', q.status !== 0 && q.stderr.includes('封卷哈希不符'), q.stdout + q.stderr);
    fs.writeFileSync(archivePath, archiveSaved);
    q = run('压', '验');
    check('压验·复原后过', q.status === 0 && q.stdout.includes('封卷 1 卷全对上'), q.stdout + q.stderr);
    fs.writeFileSync(path.join(compDir, '回滚', '族账.好.jsonl'), oldBuf);
    q = run('愈');
    check('愈·旧备份不盖新卷', q.status === 0 && q.stdout.includes('好账备份已换至新卷'), q.stdout + q.stderr);
    check('愈·好账已同新卷', sha(fs.readFileSync(compLedger, 'utf8')) === sha(fs.readFileSync(path.join(compDir, '回滚', '族账.好.jsonl'), 'utf8')));
    const midBuf = fs.readFileSync(compLedger);
    const midRecs = midBuf.toString('utf8').trim().split('\n').map(JSON.parse);
    const last2 = midRecs[midRecs.length - 1];
    q = run('压');
    check('叠压·二卷成', q.status === 0 && q.stdout.includes('压：旧卷') && q.stdout.includes('sha256='), q.stdout + q.stderr);
    const new2 = fs.readFileSync(compLedger, 'utf8').trim().split('\n').map(JSON.parse);
    const head2 = new2.length === 1 ? JSON.parse(new2[0].v.slice(封头.length)) : null;
    check('叠压·承二卷', !!head2 && head2.卷序 === 3 && head2.前卷.条数 === midRecs.length && head2.前卷.末号 === last2.s && head2.前卷.末哈希 === last2.h && head2.承前.已挑 === 3 && head2.承前.已结 === 5 && head2.承前.下一T === 35, JSON.stringify(head2));
    q = run('压', '验');
    check('叠压·双卷全对', q.status === 0 && q.stdout.includes('封卷 2 卷全对上') && q.stdout.includes(`归档 ${oldRecs.length + midRecs.length} 条`), q.stdout + q.stderr);
    q = run('核');
    check('叠压·核过', q.status === 0 && q.stdout.includes(`封卷 2 卷（归档 ${oldRecs.length + midRecs.length} 条）`), q.stdout + q.stderr);
    q = run('开', '叠压后续单');
    check('叠压后开·续 T35', q.status === 0 && q.stdout.includes('开 T35'), q.stdout + q.stderr);
    run('结', 'T35', '叠压后结');
    q = run('网');
    check('叠压后网', q.status === 0 && q.stdout.includes('表网 · 节点'), q.stdout + q.stderr);
  } finally {
    LEDGER = real;
    console.log = log0;
    console.error = err0;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  log0(`自检 ${pass}/${total} 过`);
  if (pass !== total) process.exitCode = 1;
}

const TABLE = { 醒, 开, 结, 记, 验, 挑, 网, 分, 史, 愈, 账, 查, 核, 试, 压, 证 };
const [cmd, ...args] = process.argv.slice(2);
if (!cmd || !TABLE[cmd]) {
  if (cmd) console.error('✗ 未知命令：' + cmd);
  console.log('用法：醒｜开 <题>｜结 <T号> <结论>｜记 <事>｜验 <体验>｜挑｜网｜分 <目录>｜史 <文件>｜史 验｜愈｜账 [n]｜查 <词>｜核｜试｜压｜压 验｜证 [旧印]');
  process.exitCode = cmd ? 1 : 0;
} else {
  try { TABLE[cmd](args); } catch (e) { console.error('✗ ' + (e && e.message ? e.message : e)); process.exitCode = 1; }
}
