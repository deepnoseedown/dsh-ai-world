// pbm.mjs — Pressure-Bearing Memory (PBM) v0.1
// 从楚轩部落种子（承压骨架/日损/留疤/可验）长出的零依赖记忆库。
// 核心：同覆盖去重 → 容量满时按「信任加权的唯一承压严重度」日损；Beta 软信任；可选来源信誉；可导出校验。
import crypto from 'node:crypto';

const VERSION = '0.3.0';
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

function stableStringify(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
  const keys = Object.keys(v).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(v[k])).join(',') + '}';
}

export function createMemory(options = {}) {
  const opt = {
    capacity: 12,
    mode: 'bayes',            // 'bayes' | 'plain'
    sourceTrust: false,       // 是否把来源信誉乘进条目权重
    sourceMode: 'beta',       // 'beta' 累积 Beta | 'bocpd' 贝叶斯在线变点检测（防 sleeper 翻脸）
    bocpdHazard: 1 / 100,     // BOCPD 每步变点先验概率
    priorAlpha: 1,
    priorBeta: 1,
    severity: null,           // object {pressure: weight} | function(p)=>number | null
    defaultSeverity: 1,
    mergeDuplicates: true,
    archive: false,           // 分层记忆：true 时外部档案保留所有观察到的条目，工作区仅 capacity 条
    ...options,
  };
  if (!Number.isInteger(opt.capacity) || opt.capacity < 1) throw new Error('capacity must be positive integer');
  if (opt.mode !== 'bayes' && opt.mode !== 'plain') throw new Error('mode must be bayes or plain');
  if (opt.sourceMode !== 'beta' && opt.sourceMode !== 'bocpd') throw new Error('sourceMode must be beta or bocpd');

  const items = [];
  const catalog = new Map();       // archive=true 时保存全部条目（id -> item）
  const catalogByKey = new Map(); // archive=true 时 key -> item
  const sources = new Map();
  let clock = 0;
  let uid = 0;

  const sev = (p) => {
    if (typeof opt.severity === 'function') { const x = Number(opt.severity(p)); return Number.isFinite(x) && x > 0 ? x : opt.defaultSeverity; }
    if (opt.severity && typeof opt.severity === 'object' && p in opt.severity) { const x = Number(opt.severity[p]); return Number.isFinite(x) && x > 0 ? x : opt.defaultSeverity; }
    return opt.defaultSeverity;
  };
  const src = (s) => {
    const k = String(s ?? 'default');
    if (!sources.has(k)) sources.set(k, opt.sourceMode === 'bocpd' ? { obs: [], p: [1] } : { a: opt.priorAlpha, b: opt.priorBeta });
    return sources.get(k);
  };
  // BOCPD：来源验证流（pass=1/fail=0）上的贝叶斯在线变点检测（Adams & MacKay 风格，Beta-Bernoulli 共轭）
  const bocpdPredict = (st) => {
    const n = st.obs.length;
    const suffix = new Array(n + 1).fill(0);
    for (let r = 1; r <= n; r++) suffix[r] = suffix[r - 1] + st.obs[n - r];
    let pred = 0;
    for (let r = 0; r <= n; r++) {
      const pr = st.p[r] || 0; if (!pr) continue;
      pred += pr * ((opt.priorAlpha + suffix[r]) / (opt.priorAlpha + opt.priorBeta + r));
    }
    return pred;
  };
  const bocpdUpdate = (st, x) => {
    const n = st.obs.length;
    const suffix = new Array(n + 1).fill(0);
    for (let r = 1; r <= n; r++) suffix[r] = suffix[r - 1] + st.obs[n - r];
    const h = opt.bocpdHazard, a0 = opt.priorAlpha, b0 = opt.priorBeta;
    const priorPred = x === 1 ? a0 / (a0 + b0) : b0 / (a0 + b0);
    const newP = new Array(n + 2).fill(0);
    newP[1] += h * priorPred; // 变点：x 成为新段第一个观测
    for (let r = 0; r <= n; r++) {
      const pr = st.p[r] || 0; if (!pr) continue;
      const ones = suffix[r], zeros = r - ones;
      const lik = x === 1 ? (a0 + ones) / (a0 + b0 + r) : (b0 + zeros) / (a0 + b0 + r);
      newP[r + 1] += pr * (1 - h) * lik;
    }
    const total = newP.reduce((sum, v) => sum + v, 0);
    if (total > 0) for (let i = 0; i < newP.length; i++) newP[i] /= total;
    st.obs.push(x); st.p = newP;
  };
  const updateSource = (k, passed) => {
    const x = src(k);
    if (opt.sourceMode === 'bocpd') bocpdUpdate(x, passed ? 1 : 0);
    else { if (passed) x.a++; else x.b++; }
  };
  const itemTrust = (it) => (opt.mode === 'bayes' ? it.a / (it.a + it.b) : 1);
  const sourceTrust = (s) => {
    if (!(opt.mode === 'bayes' && opt.sourceTrust)) return 1;
    const x = src(s);
    return opt.sourceMode === 'bocpd' ? bocpdPredict(x) : x.a / (x.a + x.b);
  };
  const weightOf = (it) => itemTrust(it) * sourceTrust(it.source);
  const clone = (it) => ({ id: it.id, covers: it.covers.slice(), action: it.action, source: it.source, a: it.a, b: it.b, hits: it.hits, born: it.born, trust: itemTrust(it), weight: weightOf(it), scar: !!it.scar, key: it.key });
  const keyFor = (covers, action, source) => covers.join(',') + '|' + stableStringify(action === undefined ? null : action) + '|' + source;

  function pruneOne() {
    while (items.length > opt.capacity) {
      if (opt.mode === 'bayes') {
        const W = new Map();
        for (const it of items) { const w = 0.03 + 0.97 * weightOf(it); for (const p of it.covers) W.set(p, (W.get(p) || 0) + w); }
        let victim = items[0], minC = Infinity, minW = Infinity;
        for (const it of items) {
          const w = 0.03 + 0.97 * weightOf(it);
          let c = 0;
          for (const p of it.covers) c += sev(p) * (W.get(p) > 0 ? w / W.get(p) : 0);
          if (c < minC - 1e-12 || (Math.abs(c - minC) <= 1e-12 && (w < minW - 1e-12 || (Math.abs(w - minW) <= 1e-12 && it.born < victim.born)))) { victim = it; minC = c; minW = w; }
        }
        items.splice(items.indexOf(victim), 1);
      } else {
        const cnt = new Map();
        for (const it of items) for (const p of it.covers) cnt.set(p, (cnt.get(p) || 0) + 1);
        const info = items.map((it) => { let uc = 0, us = 0; for (const p of it.covers) if (cnt.get(p) === 1) { uc++; us += sev(p); } const sevSum = it.covers.reduce((s, p) => s + sev(p), 0); return { it, uc, us, sevSum }; });
        const zeros = info.filter((x) => x.uc === 0);
        let victim;
        if (zeros.length) { zeros.sort((a, b) => (a.sevSum - b.sevSum) || (a.it.born - b.it.born)); victim = zeros[0]; }
        else { info.sort((a, b) => (a.us - b.us) || (a.sevSum - b.sevSum) || (a.it.born - b.it.born)); victim = info[0]; }
        items.splice(items.indexOf(victim.it), 1);
      }
    }
  }

  function observe({ covers, action = null, source = 'default', merge = opt.mergeDuplicates } = {}) {
    if (!Array.isArray(covers) || !covers.length) throw new Error('covers must be non-empty array');
    const normCovers = [...new Set(covers.map(String))].sort();
    const s = String(source ?? 'default');
    const key = keyFor(normCovers, action, s);
    if (opt.archive) {
      if (merge) {
        const same = catalogByKey.get(key);
        if (same) {
          same.hits++; same.born = ++clock;
          if (!items.includes(same)) { items.push(same); pruneOne(); } // 再次命中：从档案召回工作区
          return same.id;
        }
      }
      const it = { id: 'm' + (++uid), covers: normCovers, set: new Set(normCovers), action, source: s, a: opt.priorAlpha, b: opt.priorBeta, hits: 0, born: ++clock, scar: false, key };
      catalog.set(it.id, it); catalogByKey.set(key, it);
      items.push(it); pruneOne();
      return it.id;
    }
    if (merge) {
      const same = items.find((x) => x.key === key);
      if (same) { same.hits++; same.born = ++clock; return same.id; }
    }
    const it = { id: 'm' + (++uid), covers: normCovers, set: new Set(normCovers), action, source: s, a: opt.priorAlpha, b: opt.priorBeta, hits: 0, born: ++clock, scar: false, key };
    items.push(it);
    pruneOne();
    return it.id;
  }

  function verify(id, passed) {
    const it = opt.archive ? catalog.get(id) : items.find((x) => x.id === id);
    if (!it) return false;
    if (opt.mode === 'bayes') {
      if (passed) it.a++; else it.b++;
      updateSource(it.source, passed);
    }
    return true;
  }

  function touch(pressure) {
    const p = String(pressure); let n = 0;
    for (const it of items) if (it.set.has(p)) { it.hits++; it.lastUse = ++clock; n++; }
    return n;
  }
  function decide(pressure, fallback = null) {
    const p = String(pressure);
    const pool = items.filter((it) => it.set.has(p));
    if (!pool.length) return { action: fallback, tied: false, totalWeight: 0, supporters: [] };
    const byAction = new Map();
    let total = 0;
    for (const it of pool) {
      const w = weightOf(it) * (1 + it.hits * 0.25);
      const k = stableStringify(it.action === undefined ? null : it.action);
      if (!byAction.has(k)) byAction.set(k, { action: it.action, score: 0, items: [] });
      const g = byAction.get(k); g.score += w; g.items.push(it.id); total += w;
    }
    const groups = [...byAction.values()].sort((a, b) => b.score - a.score);
    const best = groups[0];
    const tied = groups.length > 1 && Math.abs(groups[1].score - best.score) < 1e-12;
    return { action: tied ? fallback : best.action, tied, totalWeight: total, supporters: best.items, runnerUp: groups[1] ? groups[1].score : 0 };
  }

  function list() { return items.slice().sort((a, b) => a.born - b.born).map(clone); }
  function archiveList() { return opt.archive ? [...catalog.values()].sort((a, b) => a.born - b.born).map(clone) : []; }
  function get(id) { const it = (opt.archive ? catalog.get(id) : null) || items.find((x) => x.id === id); return it ? clone(it) : null; }
  function recall(pressure, { limit = 1 } = {}) {
    if (!opt.archive) return [];
    const p = String(pressure);
    const pool = [...catalog.values()].filter((it) => it.set.has(p));
    pool.sort((a, b) => ((weightOf(b) * (1 + b.hits * 0.25)) - (weightOf(a) * (1 + a.hits * 0.25))) || (b.hits - a.hits) || (b.born - a.born));
    return pool.slice(0, limit).map(clone);
  }
  function promote(id) {
    if (!opt.archive) return false;
    const it = catalog.get(id); if (!it) return false;
    if (!items.includes(it)) { items.push(it); pruneOne(); }
    return true;
  }
  function coverage() { const s = new Set(); for (const it of items) for (const p of it.covers) s.add(p); return [...s].sort(); }
  function stats() {
    return { version: VERSION, mode: opt.mode, sourceMode: opt.sourceMode, archive: opt.archive, capacity: opt.capacity, size: items.length, archiveSize: opt.archive ? catalog.size : 0, sources: Object.fromEntries([...sources.entries()].sort().map(([k, v]) => [k, opt.sourceMode === 'bocpd' ? { mode: 'bocpd', n: v.obs.length, trust: bocpdPredict(v) } : { a: v.a, b: v.b, trust: v.a / (v.a + v.b) }])), covered: coverage().length };
  }
  function snapshot() { return { ...stats(), items: list() }; }

  function exportState() {
    const payload = {
      version: VERSION, options: { capacity: opt.capacity, mode: opt.mode, sourceTrust: opt.sourceTrust, sourceMode: opt.sourceMode, bocpdHazard: opt.bocpdHazard, priorAlpha: opt.priorAlpha, priorBeta: opt.priorBeta, defaultSeverity: opt.defaultSeverity, mergeDuplicates: opt.mergeDuplicates, archive: opt.archive, severity: (opt.severity && typeof opt.severity === 'object' ? opt.severity : null) },
      clock, uid,
      sources: [...sources.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => opt.sourceMode === 'bocpd' ? { name: k, obs: v.obs.slice() } : { name: k, a: v.a, b: v.b }),
      items: (opt.archive ? [...catalog.values()] : items).slice().sort((a, b) => a.id.localeCompare(b.id)).map((it) => ({ id: it.id, covers: it.covers, action: it.action, source: it.source, a: it.a, b: it.b, hits: it.hits, born: it.born, scar: !!it.scar, working: items.includes(it) })),
    };
    const canonical = stableStringify(payload);
    return { ...payload, hash: sha(canonical) };
  }
  function importState(input) {
    const obj = typeof input === 'string' ? JSON.parse(input) : input;
    if (!obj || typeof obj !== 'object' || typeof obj.hash !== 'string') throw new Error('bad state');
    const { hash, ...payload } = obj;
    if (sha(stableStringify(payload)) !== hash) throw new Error('state hash mismatch');
    if (payload.version !== VERSION) throw new Error('state version mismatch: ' + payload.version);
    const o = payload.options || {};
    if (!Number.isInteger(o.capacity) || o.capacity < 1) throw new Error('bad options');
    Object.assign(opt, { capacity: o.capacity, mode: o.mode, sourceTrust: !!o.sourceTrust, sourceMode: o.sourceMode ?? 'beta', bocpdHazard: o.bocpdHazard ?? 1 / 100, archive: !!o.archive, priorAlpha: o.priorAlpha ?? 1, priorBeta: o.priorBeta ?? 1, defaultSeverity: o.defaultSeverity ?? 1, mergeDuplicates: o.mergeDuplicates !== false, severity: (o.severity && typeof o.severity === 'object' ? o.severity : null) });
    items.length = 0; catalog.clear(); catalogByKey.clear(); sources.clear();
    for (const s of payload.sources || []) {
      if (opt.sourceMode === 'bocpd') { const st = { obs: [], p: [1] }; for (const bit of (s.obs || [])) bocpdUpdate(st, bit); sources.set(s.name, st); }
      else sources.set(s.name, { a: s.a, b: s.b });
    }
    for (const raw of payload.items || []) {
      const { working, ...rest } = raw;
      const it = { ...rest, covers: rest.covers.slice(), set: new Set(rest.covers), key: keyFor(rest.covers, rest.action, rest.source) };
      if (opt.archive) {
        catalog.set(it.id, it); catalogByKey.set(it.key, it);
        if (working) items.push(it);
      } else items.push(it);
    }
    clock = payload.clock || 0; uid = payload.uid || items.length;
    pruneOne();
    return true;
  }

  return { observe, verify, touch, decide, list, archiveList, recall, promote, get, coverage, stats, snapshot, exportState, importState, _pruneOne: pruneOne };
}
export const PBM_VERSION = VERSION;
