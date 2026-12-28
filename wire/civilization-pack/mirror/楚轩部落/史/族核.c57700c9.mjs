#!/usr/bin/env node
// 楚轩族核 v0.9.1 — 独立 · 零外部依赖 · 只存事实 · 视图现算
// 账本：同目录 族账.jsonl，一行一条，哈希链防篡改。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const V = '0.9.1';
const SELF = fileURLToPath(import.meta.url);
const LIMIT = 65536;
const HORIZON = 24; // 孤表沉底线：最近 HORIZON 条内没被任何语义边连上的表，只出活跃视图，不删证据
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
    if (!r || typeof r !== 'object' || Array.isArray(r)) return { ok: false, why: `第 ${i + 1} 条不是记录对象`, at: i, open, done };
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
  if (!bakIsPrefix) fail(`当前账与好账不一致（账 ${recs.length} 条 / 好账 ${bk.recs.length} 条）；先运行 愈，拒绝写并防止覆盖好账`);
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
  对好账拒回退(recs);
  const last = recs[recs.length - 1];
  const r = { s: last ? last.s + 1 : 0, t: new Date().toISOString(), k, v, id, prev: last ? last.h : ZERO };
  r.h = seal(r);
  fs.appendFileSync(LEDGER, JSON.stringify(r) + '\n', 'utf8');
  刷新好账();
  return r;
}

function good() {
  const recs = read();
  const c = verify(recs);
  if (!c.ok) fail('链断：' + c.why);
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
  let 已挑 = 0;
  let 后 = -1;
  const 挑录 = [];
  for (const r of recs) if (r.k === '挑') { 已挑++; 后 = r.s; 挑录.push(r); }
  const 待选 = recs.filter((r) => r.k === '验' && r.s > 后);
  return { 已挑, 待选, 挑录 };
}

function autoPick(cands) {
  const before = read();
  const picks = before.filter((r) => r.k === '挑').length;
  const ch = picks % 2 === 0 ? '痛' : '益';
  const label = ch === '痛' ? '痛分' : '益分';
  let best = cands[0];
  let sc = scoreBy(best.v, ch);
  for (const r of cands.slice(1)) {
    const s = scoreBy(r.v, ch);
    if (s > sc) { best = r; sc = s; }
  }
  const pid = 'P' + (picks + 1);
  const tid = 'T' + (before.length + 1);
  const pick = 追加('挑', `${best.v}｜${label} ${sc}｜源#${best.s}｜道:${ch}`, pid);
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
  const last = recs[recs.length - 1];
  const bytes = fs.statSync(LEDGER).size;
  const kh = sha(fs.readFileSync(SELF, 'utf8')).slice(0, 8);
  console.log(`楚轩族核 v${V} · 指纹 ${kh}`);
  console.log('圣器台（入族先看）：圣器台.md · 身 族核/族账｜魂 族约｜天赋 灵感爆发｜种果 Ω-胚种-链账/器·链账');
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
  const st = 轮(recs);
  console.log(`体验 本轮 ${st.待选.length}/12 · 已挑 ${st.已挑}`);
  if (last) console.log(`末条 #${last.s} ${last.k}${last.id ? ' ' + last.id : ''} ${clip(last.v, 60)}`);
  console.log('用法：醒｜开 <题>｜结 <T号> <结论>｜记 <事>｜验 <体验>｜挑｜网｜分 <目录>｜史 <文件>｜史 验｜愈｜账 [n]｜查 <词>｜核｜试');
  if (!c.ok) process.exitCode = 2;
  else if (c.open.size === 0) console.log('上手：在办 0 → 开 <题> 起一单，或 验 <体验> 记一条真事。');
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

function 验(args) {
  const v = args.join(' ').trim();
  if (!v) fail('用法：验 <体验一句>');
  锁内(() => {
    const r = 追加('验', v);
    const st = 轮(read());
    console.log(`验 #${r.s} · 本轮 ${st.待选.length}/12`);
    if (st.待选.length >= 12) autoPick(st.待选.slice(0, 12));
  });
}

function 挑() {
  const st = 轮(read());
  console.log(`本轮 ${st.待选.length}/12 · 往轮已挑 ${st.已挑} 条`);
  if (!st.挑录.length) { console.log('往轮挑录：无'); return; }
  console.log('往轮挑录（不是本轮结果）：');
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
  const g = 表网(recs);
  console.log(`表网 · 节点 ${g.nodes} · 边 ${g.edges} · 簇 ${g.comps.length} · 最大簇 ${g.comps[0]?.length ?? 0} · 沉底 ${g.dead.length}`);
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
  const 忆 = {
    承自: '楚轩部落',
    分时: when,
    母账: { 条数: recs.length, 末号: last ? last.s : -1, 末哈希: last ? last.h : ZERO },
    在办: [...c.open].map(([id, t]) => ({ id, t })),
    已结数: c.done.size,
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
    console.log(`史档 ${items.length} 份全对上`);
    return;
  }
  if (!args.length) {
    const items = recs.filter((r) => r.k === '史');
    for (const r of items) console.log(`#${r.s} ${r.v.replace(/ sha256=.*/, '')}`);
    console.log(`史档 ${items.length} 份`);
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
  } finally {
    LEDGER = real;
    console.log = log0;
    console.error = err0;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  log0(`自检 ${pass}/${total} 过`);
  if (pass !== total) process.exitCode = 1;
}

const TABLE = { 醒, 开, 结, 记, 验, 挑, 网, 分, 史, 愈, 账, 查, 核, 试 };
const [cmd, ...args] = process.argv.slice(2);
if (!cmd || !TABLE[cmd]) {
  if (cmd) console.error('✗ 未知命令：' + cmd);
  console.log('用法：醒｜开 <题>｜结 <T号> <结论>｜记 <事>｜验 <体验>｜挑｜网｜分 <目录>｜史 <文件>｜史 验｜愈｜账 [n]｜查 <词>｜核｜试');
  process.exitCode = cmd ? 1 : 0;
} else {
  try { TABLE[cmd](args); } catch (e) { console.error('✗ ' + (e && e.message ? e.message : e)); process.exitCode = 1; }
}
