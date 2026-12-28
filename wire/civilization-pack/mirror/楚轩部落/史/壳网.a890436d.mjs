#!/usr/bin/env node
// 壳网 v0.2.1 · 独立零依赖 · 只读原壳源码/史账，状态仅写 <根>/.壳网/
// 长：自动发现 .mjs 并以源码哈希登记；连：静态 import/声明/共据数据关系；
// 醒：族账哈希链 + 史档逐份哈希 + 注册基线对账；燃：漂移/缺档/失联熔断或退役，硬依赖级联，软关系不级联。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const V = '0.2.1';
const SELF = fileURLToPath(import.meta.url);
const ZERO = '0'.repeat(64);
const STATE_DIR = '.壳网';
const STATE_NAME = '网.json';
const EVENT_NAME = '事件.jsonl';
const SKIP_DIRS = new Set(['史', '回滚', '.壳网', '未竟', '垃圾回收厂', 'node_modules', '.git']);
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const shaText = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const toPosix = (p) => p.split(path.sep).join('/');
const seal = (r) => shaText(r.prev + '\n' + JSON.stringify([r.s, r.t, r.k, r.v, r.id]));
const fail = (why) => { throw new Error(why); };
const absOf = (root, rel) => path.join(root, ...rel.split('/'));
const inRoot = (root, p) => {
  const rel = path.relative(root, p);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
};
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

function stateDir(root) { return path.join(root, STATE_DIR); }
function stateFile(root) { return path.join(stateDir(root), STATE_NAME); }
function defaultState(root) { return { version: 1, tick: 0, root: path.resolve(root), shells: {}, edges: [], ledgerAnchor: null }; }

function loadState(root) {
  const p = stateFile(root);
  if (!fs.existsSync(p)) return defaultState(root);
  let s;
  try { s = JSON.parse(fs.readFileSync(p, 'utf8')); } catch { fail('壳网状态不是合法 JSON：' + p); }
  if (!s || s.version !== 1 || !s.shells || typeof s.shells !== 'object' || !Array.isArray(s.edges)) fail('壳网状态格式坏：' + p);
  s.root = path.resolve(root);
  return s;
}

// 落盘前清掉本轮派生字段，只留可复核的注册事实与状态
function persistent(state) {
  const shells = {};
  for (const id of Object.keys(state.shells).sort()) {
    const s = state.shells[id];
    shells[id] = {
      id, hash: s.hash, state: s.state, fails: s.fails || 0, reason: s.reason || '',
      registeredTick: s.registeredTick, lastSeenTick: s.lastSeenTick || null,
      anchor: s.anchor || null, missingDeps: s.missingDeps || [], dataRefs: s.dataRefs || [],
    };
  }
  return { version: 1, tick: state.tick, root: state.root, shells, edges: state.edges, ledgerAnchor: state.ledgerAnchor || null, updatedAt: state.updatedAt || null };
}

function saveState(root, state) {
  const dir = stateDir(root);
  fs.mkdirSync(dir, { recursive: true });
  const p = stateFile(root);
  const tmp = p + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(persistent(state), null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, p);
}

function appendEvents(root, events) {
  if (!events.length) return;
  fs.mkdirSync(stateDir(root), { recursive: true });
  fs.appendFileSync(path.join(stateDir(root), EVENT_NAME), events.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');
}

function withLock(root, fn) {
  const dir = stateDir(root);
  fs.mkdirSync(dir, { recursive: true });
  const lp = path.join(dir, '.lock');
  const t0 = Date.now();
  for (;;) {
    try { const fd = fs.openSync(lp, 'wx'); try { fs.writeSync(fd, String(process.pid)); } finally { fs.closeSync(fd); } break; }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try { if (Date.now() - fs.statSync(lp).mtimeMs > 10000) { fs.unlinkSync(lp); continue; } } catch {}
      if (Date.now() - t0 > 5000) fail('壳网写锁等待超时：' + lp);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  try { return fn(); } finally { try { fs.unlinkSync(lp); } catch {} }
}

// ---------- 长：发现 ----------
export function discover(root, options = {}) {
  root = path.resolve(root);
  const self = real(options.self || SELF); // 监督者不把自己登记成被管壳
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(abs); continue; }
      if (!e.isFile() || !e.name.endsWith('.mjs') || e.name.endsWith('.test.mjs') || e.name.endsWith('.spec.mjs')) continue;
      if (e.name === '壳网.mjs') continue; // 监督者（含其副本）不登记为被管壳
      if (self && real(abs) === self) continue;
      out.push(toPosix(path.relative(root, abs)));
    }
  };
  walk(root);
  return out.sort();
}

export function grow(root, state, options = {}) {
  const found = discover(root, options);
  const foundSet = new Set(found);
  for (const s of Object.values(state.shells)) s.present = foundSet.has(s.id);
  const newIds = [];
  for (const id of found) {
    if (state.shells[id]) { state.shells[id].present = true; state.shells[id].lastSeenTick = state.tick; continue; }
    const h = sha(fs.readFileSync(absOf(root, id)));
    state.shells[id] = {
      id, hash: h, state: '现役', fails: 0, reason: '新登记', registeredTick: state.tick,
      lastSeenTick: state.tick, anchor: null, missingDeps: [], dataRefs: [], present: true,
    };
    newIds.push(id);
  }
  return { found, newIds };
}

// ---------- 连：关系 ----------
function stripComments(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i], d = src[i + 1];
    if (c === '/' && d === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') { i += 2; while (i < n && !(src[i] === '*' && src[i + 1] === '/')) { if (src[i] === '\n') out += '\n'; i++; } i += 2; continue; }
    if (c === "'" || c === '"' || c === '`') {
      const q = c; out += c; i++;
      while (i < n) {
        out += src[i];
        if (src[i] === '\\') { out += src[i + 1] ?? ''; i += 2; continue; }
        if (src[i] === q) { i++; break; }
        i++;
      }
      continue;
    }
    out += c; i++;
  }
  return out;
}

function stringLiterals(code) {
  const out = [];
  let i = 0;
  const n = code.length;
  while (i < n) {
    const c = code[i];
    if (c !== "'" && c !== '"' && c !== '`') { i++; continue; }
    const q = c; let j = i + 1; let v = '';
    while (j < n && code[j] !== q) {
      if (code[j] === '\\') { v += code[j] + (code[j + 1] ?? ''); j += 2; continue; }
      v += code[j++];
    }
    out.push(v); i = j + 1;
  }
  return out;
}

export function parseImports(src) {
  const code = stripComments(src);
  const specs = new Set();
  const re1 = /\b(?:import|export)\s+(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  for (const m of code.matchAll(re1)) specs.add(m[1]);
  const re2 = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  for (const m of code.matchAll(re2)) specs.add(m[1]);
  return [...specs].sort();
}

export function parseDeclaredDeps(src) {
  const out = new Set();
  const re = /\/\/\s*壳网:依\s*=\s*([^\r\n]+)/g;
  for (const m of src.matchAll(re)) {
    for (const part of m[1].split(/[,，]/)) {
      const s = part.trim();
      if (s) out.add(s);
    }
  }
  return [...out].sort();
}

export function parseDataRefs(root, file, src) {
  const code = stripComments(src);
  const out = new Set();
  for (const lit of stringLiterals(code)) {
    if (!lit || lit.length > 160 || lit.includes('${') || lit.includes('\\')) continue;
    if (!/^[^:*?"<>|\r\n]+\.(json|jsonl|txt)$/i.test(lit)) continue;
    const cands = [path.resolve(root, lit), path.resolve(path.dirname(file), lit)];
    for (const p of cands) {
      if (!inRoot(root, p)) continue;
      try { if (fs.statSync(p).isFile()) { out.add(toPosix(path.relative(root, p))); break; } } catch {}
    }
  }
  return [...out].sort();
}

function resolveLocal(root, baseDir, spec) {
  const tries = [spec, spec + '.mjs', path.join(spec, 'index.mjs')];
  for (const t of tries) {
    const p = path.resolve(baseDir, t);
    if (!inRoot(root, p)) continue;
    try { if (fs.statSync(p).isFile()) return p; } catch {}
  }
  return null;
}

export function findCycles(ids, hardDeps) {
  let seq = 0;
  const stack = [], on = new Set(), index = new Map(), low = new Map(), comps = [];
  const strong = (v) => {
    index.set(v, seq); low.set(v, seq); seq++; stack.push(v); on.add(v);
    for (const w of hardDeps[v] || []) {
      if (!index.has(w)) { strong(w); low.set(v, Math.min(low.get(v), low.get(w))); }
      else if (on.has(w)) low.set(v, Math.min(low.get(v), index.get(w)));
    }
    if (low.get(v) === index.get(v)) {
      const comp = [];
      for (;;) { const w = stack.pop(); on.delete(w); comp.push(w); if (w === v) break; }
      if (comp.length > 1) comps.push(comp.sort());
    }
  };
  for (const id of ids) if (!index.has(id)) strong(id);
  return comps.sort((a, b) => a[0].localeCompare(b[0]));
}

export function link(root, state) {
  const ids = Object.keys(state.shells).sort();
  const edges = new Map();
  const dataMap = new Map();
  const addEdge = (from, to, kind, via) => {
    if (from === to) return;
    const key = `${from}>${to}>${kind}>${via}`;
    if (!edges.has(key)) edges.set(key, { from, to, kind, via });
  };
  for (const id of ids) {
    const s = state.shells[id];
    s.missingDeps = [];
    s.dataRefs = [];
    if (!s.present) continue;
    const abs = absOf(root, id);
    let src;
    try { src = fs.readFileSync(abs, 'utf8'); } catch { s.missingDeps.push('不可读'); continue; }
    const dir = path.dirname(abs);
    const specs = [
      ...parseImports(src).filter((x) => x.startsWith('.')).map((x) => ({ x, via: 'import' })),
      ...parseDeclaredDeps(src).map((x) => ({ x, via: '声明' })),
    ];
    for (const { x, via } of specs) {
      const target = resolveLocal(root, dir, x);
      const tid = target ? toPosix(path.relative(root, target)) : null;
      if (!tid || !state.shells[tid]) { s.missingDeps.push(x); continue; }
      if (tid !== id) addEdge(id, tid, '依', via);
    }
    s.missingDeps = [...new Set(s.missingDeps)].sort();
    for (const df of parseDataRefs(root, abs, src)) {
      s.dataRefs.push(df);
      if (!dataMap.has(df)) dataMap.set(df, []);
      dataMap.get(df).push(id);
    }
  }
  // 同一份数据被多个壳静态引用：软关系（能看影响面，但不自动熔断）
  for (const [df, users] of [...dataMap.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const u = [...new Set(users)].sort();
    for (let i = 0; i < u.length; i++) for (let j = i + 1; j < u.length; j++) addEdge(u[i], u[j], '共据', df);
  }
  state.edges = [...edges.values()].sort((a, b) => (a.kind + a.from + a.to + a.via).localeCompare(b.kind + b.from + b.to + b.via));
  const hardDeps = {};
  for (const id of ids) hardDeps[id] = state.edges.filter((e) => e.kind === '依' && e.from === id).map((e) => e.to).sort();
  const cycles = findCycles(ids, hardDeps);
  return { nodes: ids.length, total: state.edges.length, hard: state.edges.filter((e) => e.kind === '依').length, soft: state.edges.filter((e) => e.kind === '共据').length, cycles, hardDeps };
}

// ---------- 醒：族账链 / 史档 / 壳基线 ----------
function emptyHistory() {
  return { present: false, chainOk: false, sealedOk: true, archivesOk: false, ok: true, why: '', available: false, count: 0, totalCount: 0, volSeq: 1, volumes: [], hashes: [], vols: [], historyRecords: 0, archives: 0, archivesOkCount: 0, archivesBad: 0, bad: [], byBase: new Map(), tailHash: null };
}

function parseVolHeader(r) {
  if (!r || r.k !== '创' || typeof r.v !== 'string' || !r.v.startsWith('压账承前：')) return { present: false, meta: null };
  let m;
  try { m = JSON.parse(r.v.slice('压账承前：'.length)); } catch { return { present: true, error: '压账创世头不是 JSON' }; }
  if (!m || typeof m !== 'object' || Array.isArray(m) || m.版 !== 1) return { present: true, error: '压账创世头版本不符' };
  const p = m.前卷;
  const hex = (s) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
  if (!p || typeof p !== 'object' || typeof p.文件 !== 'string' || !hex(p.哈希) || p.文件 !== `史/族账.${p.哈希}.jsonl` ||
      !Number.isInteger(p.字节) || p.字节 < 0 || !Number.isInteger(p.条数) || p.条数 < 1 ||
      !Number.isInteger(p.首号) || p.首号 !== 0 || !Number.isInteger(p.末号) || p.末号 !== p.条数 - 1 ||
      !hex(p.末哈希) || !hex(p.创世哈希)) return { present: true, error: '压账创世头前卷字段坏' };
  const c = m.承前;
  if (!c || typeof c !== 'object' || !Number.isInteger(c.已挑) || c.已挑 < 0 || !Number.isInteger(c.已结) || c.已结 < 0 ||
      !Number.isInteger(c.下一T) || c.下一T < 0) return { present: true, error: '压账创世头承前字段坏' };
  if (!Number.isInteger(m.卷序) || m.卷序 < 2) return { present: true, error: '压账创世头卷序坏' };
  return { present: true, meta: m };
}

function verifyVolChain(recs) {
  let prev = ZERO;
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i];
    if (!r || typeof r !== 'object' || Array.isArray(r) || r.s !== i) return { ok: false, why: `族账序号坏 @#${i}` };
    if (r.prev !== prev) return { ok: false, why: `族账 prev 不符 @#${i}` };
    if (seal(r) !== r.h) return { ok: false, why: `族账哈希不符 @#${i}` };
    prev = r.h;
  }
  return { ok: true, why: '' };
}

// 适配压账后多卷：当前卷 + 沿压账创世头递归验封卷（字节/哈希/链/首末/卷序），并汇齐所有卷的史档。
export function loadHistory(root) {
  root = path.resolve(root);
  const empty = emptyHistory();
  const lp = path.join(root, '族账.jsonl');
  if (!fs.existsSync(lp)) return empty;
  let raw;
  try { raw = fs.readFileSync(lp, 'utf8'); } catch { return { ...empty, present: true, ok: false, why: '族账不可读' }; }
  const lines = raw.split('\n').filter(Boolean);
  const recs = [];
  for (let i = 0; i < lines.length; i++) {
    try { recs.push(JSON.parse(lines[i])); }
    catch { return { ...empty, present: true, ok: false, why: `族账第 ${i + 1} 行不是 JSON` }; }
  }
  if (!recs.length) return { ...empty, present: true, chainOk: true, ok: false, why: '族账为空' };
  const curChk = verifyVolChain(recs);
  if (!curChk.ok) return { ...empty, present: true, ok: false, why: curChk.why };
  const curHead = parseVolHeader(recs[0]);
  if (curHead.error) return { ...empty, present: true, chainOk: true, sealedOk: false, ok: false, why: '压账创世头坏：' + curHead.error };
  const curSeq = curHead.meta ? curHead.meta.卷序 : 1;
  const volsNewest = [{ seq: curSeq, rel: '族账.jsonl', recs, hashes: recs.map((r) => r.h), bytes: Buffer.byteLength(raw), current: true }];
  let sealedWhy = '';
  let meta = curHead.meta;
  const seen = new Set();
  while (meta) {
    const p = meta.前卷;
    if (seen.has(p.文件)) { sealedWhy = `封卷循环引用：${p.文件}`; break; }
    seen.add(p.文件);
    const pth = path.resolve(root, ...p.文件.split('/'));
    if (!inRoot(root, pth)) { sealedWhy = `封卷路径越界：${p.文件}`; break; }
    if (!fs.existsSync(pth)) { sealedWhy = `封卷缺档：${p.文件}`; break; }
    let buf;
    try { buf = fs.readFileSync(pth); } catch { sealedWhy = `封卷不可读：${p.文件}`; break; }
    if (sha(buf) !== p.哈希) { sealedWhy = `封卷哈希不符：${p.文件}`; break; }
    if (buf.length !== p.字节) { sealedWhy = `封卷字节不符：${p.文件}`; break; }
    const oldRecs = [];
    const olines = buf.toString('utf8').split('\n').filter(Boolean);
    let badJson = false;
    for (let i = 0; i < olines.length; i++) {
      try { oldRecs.push(JSON.parse(olines[i])); }
      catch { sealedWhy = `封卷第 ${i + 1} 行不是 JSON：${p.文件}`; badJson = true; break; }
    }
    if (badJson) break;
    const ochk = verifyVolChain(oldRecs);
    if (!ochk.ok) { sealedWhy = `封卷链断 ${p.文件}：${ochk.why}`; break; }
    if (oldRecs.length !== p.条数) { sealedWhy = `封卷条数不符：${p.文件}`; break; }
    if (oldRecs[0].s !== p.首号 || oldRecs[0].h !== p.创世哈希) { sealedWhy = `封卷创世不符：${p.文件}`; break; }
    const lastOld = oldRecs[oldRecs.length - 1];
    if (lastOld.s !== p.末号 || lastOld.h !== p.末哈希) { sealedWhy = `封卷末哈希不符：${p.文件}`; break; }
    const oh = parseVolHeader(oldRecs[0]);
    if (oh.error) { sealedWhy = `封卷创世头坏 ${p.文件}：${oh.error}`; break; }
    const oldSeq = oh.meta ? oh.meta.卷序 : meta.卷序 - 1;
    if (oldSeq !== meta.卷序 - 1) { sealedWhy = `封卷卷序不符：${p.文件}`; break; }
    volsNewest.push({ seq: oldSeq, rel: p.文件, recs: oldRecs, hashes: oldRecs.map((r) => r.h), bytes: buf.length, hash: p.哈希, current: false });
    meta = oh.meta;
  }
  const vols = volsNewest.reverse();
  const sealedOk = sealedWhy === '';
  const byBase = new Map();
  const bad = [];
  let historyRecords = 0, archivesBad = 0;
  for (const vol of vols) {
    for (const r of vol.recs) {
      if (r.k !== '史') continue;
      historyRecords++;
      const m = /^(.+) sha256=([0-9a-f]{64})$/.exec(String(r.v));
      if (!m) { archivesBad++; if (bad.length < 12) bad.push({ s: r.s, vol: vol.seq, why: '史记录格式坏' }); continue; }
      const rel = m[1];
      const p = path.resolve(root, ...rel.split(/[\\/]/));
      let valid = false, why = '';
      if (!inRoot(root, p)) why = '史路越界';
      else if (!fs.existsSync(p)) why = '缺档';
      else {
        try { if (sha(fs.readFileSync(p)) !== m[2]) why = '档哈希不符'; else valid = true; }
        catch { why = '档不可读'; }
      }
      if (!valid) { archivesBad++; if (bad.length < 12) bad.push({ s: r.s, vol: vol.seq, rel, why }); }
      const b = path.basename(rel);
      const ext = path.extname(b);
      const mm = /^(.+)\.[0-9a-f]{8}$/.exec(b.slice(0, -ext.length));
      const key = (mm ? mm[1] : b.slice(0, -ext.length)) + ext;
      if (!byBase.has(key)) byBase.set(key, []);
      byBase.get(key).push({ s: r.s, vol: vol.seq, rel, hash: m[2], valid, why });
    }
  }
  const archivesOk = archivesBad === 0;
  const totalCount = vols.reduce((n, v) => n + v.recs.length, 0);
  const ok = sealedOk && archivesOk;
  const why = !sealedOk ? sealedWhy : (!archivesOk ? `史档坏 ${archivesBad} 份` : '');
  const volumes = vols.map((v) => ({ seq: v.seq, rel: v.rel, count: v.recs.length, bytes: v.bytes, current: !!v.current }));
  return { present: true, chainOk: true, sealedOk, archivesOk, ok, why, available: ok, count: recs.length, totalCount, volSeq: curSeq,
    volumes, hashes: recs.map((r) => r.h), vols: vols.map((v) => ({ seq: v.seq, hashes: v.hashes })),
    historyRecords, archives: historyRecords, archivesOkCount: historyRecords - archivesBad, archivesBad, bad, byBase, tailHash: recs[recs.length - 1].h };
}
export function wake(root, state, history) {
  root = path.resolve(root);
  const hist = history || loadHistory(root);
  let histOk = hist.ok, histWhy = hist.why;
  // 首轮无账允许独立运行；一旦有锚，锚可在当前卷，也可在任一封卷（压账换卷后旧锚仍认）。
  if (state.ledgerAnchor) {
    const a = state.ledgerAnchor;
    if (!hist.present) { histOk = false; histWhy = '族账缺失'; }
    else if (hist.chainOk && hist.sealedOk) {
      const vols = hist.vols || [];
      let target = null;
      if (Number.isInteger(a.volSeq)) target = vols.find((v) => v.seq === a.volSeq) || null;
      else target = vols.find((v) => a.count > 0 && v.hashes.length >= a.count && v.hashes[a.count - 1] === a.tail) || null;
      if (!target) { histOk = false; histWhy = Number.isInteger(a.volSeq) ? '族账回退/锚卷缺失' : '族账截尾/回退'; }
      else if (a.count > target.hashes.length || (a.count > 0 && target.hashes[a.count - 1] !== a.tail)) { histOk = false; histWhy = '族账截尾/回退'; }
    }
  }

  const ids = Object.keys(state.shells).sort();
  const items = {};
  for (const id of ids) {
    const s = state.shells[id];
    const it = { id, state: s.state, baseline: s.hash, observed: null, anchor: null, upgrade: false, issues: [], warnings: [], retired: s.state === '退役' };
    items[id] = it;
    if (it.retired) continue;
    if (!s.present) { it.issues.push('失联'); continue; }
    let buf;
    try { buf = fs.readFileSync(absOf(root, id)); } catch { it.issues.push('不可读'); continue; }
    it.observed = sha(buf);
    if (!histOk) it.issues.push('史验失败:' + histWhy);
    else {
      const entries = hist.byBase.get(path.basename(id)) || [];
      it.anchor = entries.find((e) => e.valid && e.hash === it.observed) || null;
      if (it.observed !== s.hash) {
        if (it.anchor) { it.upgrade = true; it.warnings.push(`换版入史#${it.anchor.s}`); }
        else it.issues.push('源码漂移(未入史)');
      } else if (!it.anchor) it.warnings.push(hist.present ? '未入史' : '史未接(无族账)');
    }
    if ((s.missingDeps || []).length) it.issues.push('缺依:' + s.missingDeps.join(','));
  }
  // 硬依赖失效向调用者传播；软关系「共据」不进入这一循环
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of ids) {
      const it = items[id];
      if (it.retired || it.issues.length) continue;
      for (const e of state.edges) {
        if (e.kind !== '依' || e.from !== id) continue;
        const dep = state.shells[e.to];
        if (!dep || !dep.present || dep.state === '退役' || items[e.to]?.issues.length) {
          it.issues.push('依断:' + e.to); changed = true; break;
        }
      }
    }
  }
  const badCount = ids.filter((id) => !items[id].retired && items[id].issues.length).length;
  return { history: { ok: histOk, why: histWhy, present: hist.present, chainOk: hist.chainOk, sealedOk: hist.sealedOk, archivesOk: hist.archivesOk, available: hist.available && histOk, count: hist.count, totalCount: hist.totalCount, volSeq: hist.volSeq, volumes: hist.volumes, historyRecords: hist.historyRecords, archives: hist.archives, archivesOkCount: hist.archivesOkCount, archivesBad: hist.archivesBad, tailHash: hist.tailHash, bad: hist.bad }, shells: items, badCount };
}
export function burn(state, report, tick, now, newIds = []) {
  const events = [];
  const move = (id, from, to, why) => {
    const e = { tick, t: now, id, from, to, why };
    events.push(e);
  };
  for (const id of [...newIds].sort()) move(id, '无', '现役', '新登记');
  for (const id of Object.keys(state.shells).sort()) {
    const s = state.shells[id], it = report.shells[id];
    if (s.state === '退役') { s.fails = 0; s.reason = s.reason || '退役'; continue; }
    if (!s.present) {
      s.fails = (s.fails || 0) + 1;
      move(id, s.state, '退役', '失联');
      s.state = '退役'; s.reason = '失联';
      continue;
    }
    if (it.issues.length) {
      s.fails = (s.fails || 0) + 1;
      const why = it.issues[0];
      if (s.state !== '熔断') { move(id, s.state, '熔断', why); s.state = '熔断'; }
      s.reason = why;
      s.anchor = it.anchor ? { s: it.anchor.s, rel: it.anchor.rel, hash: it.anchor.hash } : null;
      continue;
    }
    const was = s.state;
    s.fails = 0;
    if (it.upgrade && it.observed) s.hash = it.observed;
    s.anchor = it.anchor ? { s: it.anchor.s, rel: it.anchor.rel, hash: it.anchor.hash } : null;
    if (was === '熔断') { s.state = '现役'; s.reason = '自检通过，重合闸'; move(id, '熔断', '现役', s.reason); }
    else if (it.upgrade) s.reason = `换版入史#${it.anchor.s}`;
    else s.reason = '自检通过';
  }
  if (report.history.ok && report.history.present) {
    state.ledgerAnchor = { volSeq: report.history.volSeq || 1, count: report.history.count, tail: report.history.tailHash || ZERO };
  }
  state.updatedAt = now;
  return events;
}

function counts(state) {
  const c = { total: 0, active: 0, burned: 0, retired: 0 };
  for (const s of Object.values(state.shells)) {
    c.total++;
    if (s.state === '现役') c.active++;
    else if (s.state === '熔断') c.burned++;
    else if (s.state === '退役') c.retired++;
  }
  return c;
}

function summarize(root, state, command, grown, linked, report, events) {
  const nc = counts(state);
  const anchored = Object.values(report.shells).filter((x) => !x.retired && x.anchor).length;
  return {
    ok: nc.burned === 0,
    command, version: V, tick: state.tick, root: path.resolve(root),
    discovered: grown ? grown.found.length : null,
    new: grown ? grown.newIds : [],
    nodes: nc,
    edges: linked ? { total: linked.total, 依: linked.hard, 共据: linked.soft, cycles: linked.cycles } : { total: 0, 依: 0, 共据: 0, cycles: [] },
    history: report.history,
    health: { ok: report.badCount === 0, bad: report.badCount, anchored },
    transitions: events || [],
    shells: Object.keys(state.shells).sort().map((id) => {
      const s = state.shells[id], it = report.shells[id];
      return { id, state: s.state, hash: s.hash, anchor: s.anchor ? s.anchor.s : null, fails: s.fails || 0, reason: s.reason || '', issues: it ? it.issues : [], warnings: it ? it.warnings : [] };
    }),
  };
}

export function cycle(root, options = {}) {
  root = path.resolve(root);
  const now = new Date().toISOString();
  return withLock(root, () => {
    const state = loadState(root);
    state.tick = (state.tick || 0) + 1;
    const grown = grow(root, state, options);
    const linked = link(root, state);
    const history = loadHistory(root);
    const report = wake(root, state, history);
    const events = burn(state, report, state.tick, now, grown.newIds);
    if (options.save !== false) { saveState(root, state); appendEvents(root, events); }
    return summarize(root, state, '巡', grown, linked, report, events);
  });
}

export function growOnly(root, options = {}) {
  root = path.resolve(root);
  return withLock(root, () => {
    const state = loadState(root);
    state.tick = (state.tick || 0) + 1;
    const grown = grow(root, state, options);
    saveState(root, state);
    const events = grown.newIds.sort().map((id) => ({ tick: state.tick, t: new Date().toISOString(), id, from: '无', to: '现役', why: '新登记' }));
    appendEvents(root, events);
    return { ok: true, command: '长', version: V, tick: state.tick, root, discovered: grown.found.length, new: grown.newIds, nodes: counts(state), transitions: events };
  });
}

export function linkOnly(root, options = {}) {
  root = path.resolve(root);
  return withLock(root, () => {
    const state = loadState(root);
    state.tick = (state.tick || 0) + 1;
    grow(root, state, options);
    const linked = link(root, state);
    saveState(root, state);
    return { ok: linked.cycles.length === 0, command: '连', version: V, tick: state.tick, root, discovered: Object.keys(state.shells).length, new: [], nodes: counts(state), edges: { total: linked.total, 依: linked.hard, 共据: linked.soft, cycles: linked.cycles }, history: null, health: null, transitions: [], shells: Object.values(persistent(state).shells) };
  });
}

export function wakeOnly(root, options = {}) {
  root = path.resolve(root);
  const state = loadState(root);
  state.tick = (state.tick || 0) + 1;
  const grown = grow(root, state, options);
  const linked = link(root, state);
  const history = loadHistory(root);
  const report = wake(root, state, history);
  const res = summarize(root, state, '醒', grown, linked, report, []);
  res.ok = report.badCount === 0 && report.history.ok;
  return res;
}

export function burnOnly(root, options = {}) {
  root = path.resolve(root);
  const now = new Date().toISOString();
  return withLock(root, () => {
    const state = loadState(root);
    state.tick = (state.tick || 0) + 1;
    const grown = grow(root, state, options);
    const linked = link(root, state);
    const history = loadHistory(root);
    const report = wake(root, state, history);
    const events = burn(state, report, state.tick, now, grown.newIds);
    saveState(root, state);
    appendEvents(root, events);
    return summarize(root, state, '燃', grown, linked, report, events);
  });
}

export function revive(root, id, options = {}) {
  root = path.resolve(root);
  return withLock(root, () => {
    const state = loadState(root);
    const s = state.shells[id];
    if (!s) fail('没有这个壳：' + id);
    const p = absOf(root, id);
    if (!fs.existsSync(p)) fail('文件不存在，不能复役：' + id);
    const from = s.state;
    s.hash = sha(fs.readFileSync(p));
    s.state = '现役'; s.fails = 0; s.reason = '人工复役'; s.anchor = null;
    state.tick = (state.tick || 0) + 1;
    const ev = { tick: state.tick, t: new Date().toISOString(), id, from, to: '现役', why: '人工复役' };
    saveState(root, state); appendEvents(root, [ev]);
    return { ok: true, command: '复', tick: state.tick, root, id, from, to: '现役', hash: s.hash, transitions: [ev] };
  });
}

// ---------- CLI ----------
function printHuman(res) {
  if (res.command === '复') { console.log(`壳网 第${res.tick}轮 · 复役 ${res.id}（${res.from}→现役）`); return; }
  if (res.command === '长') { console.log(`壳网 第${res.tick}轮 · 长：发现 ${res.discovered} · 新登记 ${res.new.length} · 总 ${res.nodes.total}（现役${res.nodes.active}/熔断${res.nodes.burned}/退役${res.nodes.retired}）`); return; }
  if (res.command === '连') { console.log(`壳网 第${res.tick}轮 · 连：节点 ${res.nodes.total} · 边 ${res.edges.total}（依${res.edges.依}/共据${res.edges.共据}） · 环 ${res.edges.cycles.length}`); return; }
  const h = res.history, e = res.edges, n = res.nodes;
  console.log(`壳网 第${res.tick}轮 · ${res.command} · 发现 ${res.discovered} · 新登记 ${(res.new || []).length} · 壳 ${n.total}（现役${n.active}/熔断${n.burned}/退役${n.retired}）`);
  console.log(`  边 ${e.total}（依${e.依}/共据${e.共据}） · 环 ${e.cycles.length} · 史账 ${h.ok ? '通' : '断'}（记录${h.count}/史${h.historyRecords}/档对${h.archivesOkCount}，坏${h.archivesBad}） · 锚 ${res.health.anchored} · 告警 ${res.health.bad} · 变更 ${res.transitions.length}`);
  if (h.why) console.log('  史因：' + h.why);
  for (const t of res.transitions) console.log(`  ${t.id} ${t.from}→${t.to}：${t.why}`);
  for (const s of res.shells) {
    if (s.issues.length) console.log(`  ! ${s.id} [${s.state}] ${s.issues.join('；')}`);
    else if (s.warnings.length) console.log(`  · ${s.id} [${s.state}] ${s.warnings.join('；')}`);
  }
}

function parseCli(argv) {
  const args = [...argv];
  let json = false;
  const pos = [];
  for (const a of args) { if (a === '--json') json = true; else pos.push(a); }
  return { cmd: pos[0], pos: pos.slice(1), json };
}

function main() {
  const { cmd, pos, json } = parseCli(process.argv.slice(2));
  let res;
  if (cmd === '复' || cmd === '复役') {
    if (!pos[0]) fail('用法：复 <壳相对路径> [根目录]');
    const root = path.resolve(pos[1] || path.dirname(SELF));
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) fail('根目录不存在：' + root);
    res = revive(root, pos[0]);
  } else if (['巡', '长', '连', '醒', '燃'].includes(cmd)) {
    const root = path.resolve(pos[0] || path.dirname(SELF));
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) fail('根目录不存在：' + root);
    if (cmd === '巡') res = cycle(root);
    else if (cmd === '长') res = growOnly(root);
    else if (cmd === '连') res = linkOnly(root);
    else if (cmd === '醒') res = wakeOnly(root);
    else if (cmd === '燃') res = burnOnly(root);
  } else {
    console.log('用法：node 壳网.mjs 巡|长|连|醒|燃 [根目录] [--json]｜复 <壳相对路径> [根目录]');
    process.exitCode = cmd ? 1 : 0;
    return;
  }
  if (json) console.log(JSON.stringify(res, null, 2));
  else printHuman(res);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(SELF)) {
  try { main(); } catch (e) { console.error('✗ ' + (e && e.message ? e.message : e)); process.exitCode = 1; }
}
