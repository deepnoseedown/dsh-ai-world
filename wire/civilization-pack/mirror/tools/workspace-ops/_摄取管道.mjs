#!/usr/bin/env node
// 摄取管道 v1 · 入口总台（2026-12-18）
// 作用：把一份源里的候选，一次走完 清洗/四段/骨谱比对/分档 → 产出可准入的稿；
//       并给吞吐账记一条。它不写世界：写仍走 wire_admit / wire_place / wire_link / wire_tag。
// 用法：
//   node _摄取管道.mjs 评 <候选.json> [--out 评.json] [--同骨 0.62] [--近亲 0.30]
//   node _摄取管道.mjs 稿 <候选.json> --outdir <目录> [--每份 4]
//   node _摄取管道.mjs 账 <账.jsonl> <结账.json>
//   node _摄取管道.mjs 报 <账.jsonl>
// 候选.json 结构（见 _tmp/lead-摄取-20261218/候选-web3.json）：{批,抓时,源,候选:[{键,标题,髓,链,判据,钥,界,层,行,坐标,外据?}]}
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

export const 缺 = (v) => !String(v ?? '').trim() || /^缺\[未\]/.test(String(v).trim());
export const 净 = (s) => String(s ?? '').replace(/\r/g, '').replace(/\s+/g, ' ').trim();
export const 去标 = (s) => 净(s).toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
export const 指纹 = (s) => crypto.createHash('sha256').update(净(s)).digest('hex').slice(0, 16);

export function 三合(s, k = 3) {
  const z = 去标(s); const st = new Set();
  for (let i = 0; i + k <= z.length; i++) st.add(z.slice(i, i + k));
  return st;
}
export function dice(a, b) {
  const m = Math.min(a.size, b.size); if (!m) return 0;
  let n = 0; for (const x of a) if (b.has(x)) n++;
  return 2 * n / (a.size + b.size);
}

export async function 开世界(wantLog = '') {
  const home = os.homedir();
  const root = path.join(home, '.dsh', 'profiles', 'desktop', 'local-packages', 'dsh-ai-world', 'wire');
  const wm = await import(pathToFileURL(path.join(root, 'world.mjs')).href + '?t=' + Date.now());
  let log = wantLog;
  if (!log) {
    const dir = path.join(root, 'worlds');
    const cands = fs.readdirSync(dir).filter(f => f.endsWith('.log')).map(f => ({ f: path.join(dir, f), t: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.t - a.t);
    for (const x of cands) {
      try { const w = wm.createWorld({}); const r = w.load(x.f); if (r && r.ok) { log = x.f; break; } } catch { /* try next */ }
    }
  }
  if (!log) throw new Error('找不到可读的世界日志');
  const w = wm.createWorld({}); const r = w.load(log);
  if (!r || !r.ok) throw new Error('世界日志载入失败: ' + JSON.stringify(r).slice(0, 200));
  const all = (w.all() || []).filter(e => !e.removed);
  return { w, all, log, version: r.version ?? w.stats().version };
}

export function 骨谱(候选, 世界实体) {
  // 骨谱 = 髓的三合集，先对祸首「同一句髓」敏感：逐 tag 比，不和整包 tags 拼起来稀释。
  // 2026-12-18 读人匕首实测：全文三合集把 3 条真同骨（髓逐字同）压到 .24/.39/.53，漏报；
  // 改成「逐 tag 三合集取最高」后 4/4 命中=1.000；新条最高 .071，阈不变。
  const 髓集 = 三合(候选.髓);
  const qs = 三合([候选.标题, 候选.髓, 候选.链, 候选.判据, 候选.钥, 候选.界].filter(Boolean).join(' '));
  const out = [];
  for (const e of 世界实体) {
    let 髓分 = 0;
    for (const t of (e.tags || [])) { const ts = 三合(t); if (ts.size) 髓分 = Math.max(髓分, dice(髓集, ts)); }
    const 全文分 = dice(qs, 三合((e.tags || []).join(' ')));
    const 分 = Math.max(髓分, 全文分);
    out.push({ id: e.id, 题: String((e.tags || [])[0] || '').slice(0, 80), 分: Number(分.toFixed(4)), 髓分: Number(髓分.toFixed(4)), 全文分: Number(全文分.toFixed(4)) });
  }
  out.sort((a, b) => b.分 - a.分);
  return { 指纹: 指纹([候选.标题, 候选.髓].join('|')), 近邻: out.slice(0, 5), 最高: out[0]?.分 ?? 0, 髓最高: out[0]?.髓分 ?? 0 };
}

export function 初判(c) {
  const 缺项 = [];
  if (缺(c.标题)) 缺项.push('标题');
  if (缺(c.髓)) 缺项.push('髓');
  if (缺(c.链)) 缺项.push('链');
  if (缺(c.判据) && 缺(c.钥)) 缺项.push('判据或钥');
  if (缺(c.界)) 缺项.push('界');
  const 有髓 = !缺(c.髓);
  const 有骨 = !缺(c.链) || !缺(c.判据) || !缺(c.钥);
  const 有源 = !!(c.行 && (Array.isArray(c.行) ? c.行.length : String(c.行).trim()));
  const 层 = c.层 || (c.程序 && c.用例 ? 'L1' : (c.外据 ? 'L2' : 'L3'));
  const 有验 = 层 === 'L1' || 层 === 'L2';
  const 可投 = 有髓 && 有骨 && 有源;
  return { 缺项, 有髓, 有骨, 有源, 层, 有验, 可投, 拒: 可投 ? null : (!有髓 ? '缺髓' : (!有骨 ? '缺链且缺判据/钥' : '缺源行')) };
}

export async function 评(候选文件, opts = {}) {
  const raw = JSON.parse(fs.readFileSync(候选文件, 'utf8').replace(/^\uFEFF/, ''));
  const 候选 = raw.候选 || [];
  const { all, version, log } = await 开世界(opts.worldLog || '');
  const 同骨线 = opts.同骨 ?? 0.62, 近亲线 = opts.近亲 ?? 0.30;
  // 复评要排掉本批自己：入世界后 tags 带 批:<批>，不排会把自己当近邻。
  const 他者 = all.filter((e) => !((e.tags || []).includes('批:' + (raw.批 || ''))));
  const 裁决 = [];
  for (const c of 候选) {
    const 初 = 初判(c);
    const 谱 = 骨谱(c, 他者);
    let 判 = '新';
    if (初.可投) { if (谱.最高 >= 同骨线) 判 = '同骨'; else if (谱.最高 >= 近亲线) 判 = '近亲'; }
    else 判 = '退';
    裁决.push({ 键: c.键, 标题: c.标题, 初, 谱, 判, 指: 判 === '同骨' ? 谱.近邻[0].id : null });
  }
  const 统计 = { 候选: 候选.length, 可投: 裁决.filter(x => x.判 !== '退').length, 新: 裁决.filter(x => x.判 === '新').length, 近亲: 裁决.filter(x => x.判 === '近亲').length, 同骨: 裁决.filter(x => x.判 === '同骨').length, 退: 裁决.filter(x => x.判 === '退').length, 层: 裁决.reduce((a, x) => { a[x.初.层] = (a[x.初.层] || 0) + 1; return a; }, {}) };
  const out = { 批: raw.批, 评时: new Date().toISOString(), 世界版本: version, 世界日志: log, 阈: { 同骨: 同骨线, 近亲: 近亲线 }, 统计, 裁决 };
  if (opts.out) fs.writeFileSync(opts.out, JSON.stringify(out, null, 2) + '\n', 'utf8');
  return out;
}

export function 稿(候选文件, outdir, 每份 = 4) {
  const raw = JSON.parse(fs.readFileSync(候选文件, 'utf8').replace(/^\uFEFF/, ''));
  fs.mkdirSync(outdir, { recursive: true });
  const 候选 = raw.候选 || [];
  // 同坐标才同稿：wire_admit 的 坐标表 按文件给，一份文件只能落一个格。
  const 组 = new Map();
  for (const c of 候选) { const k = c.坐标 || '未给'; if (!组.has(k)) 组.set(k, []); 组.get(k).push(c); }
  const files = []; let seq = 0;
  for (const [坐标, list] of 组) for (let i = 0; i < list.length; i += 每份) {
    const b = list.slice(i, i + 每份); seq++; const lines = [];
    for (const c of b) {
      lines.push('## ' + c.标题, '');
      lines.push('髓：' + (缺(c.髓) ? '缺[未]' : c.髓));
      lines.push('链：' + (缺(c.链) ? '缺[未]' : c.链));
      lines.push('判据：' + (缺(c.判据) ? '缺[未]' : c.判据));
      if (!缺(c.钥)) lines.push('钥：' + c.钥);
      lines.push('界：' + (缺(c.界) ? '缺[未]' : c.界));
      lines.push('');
      lines.push('来源：' + (raw.源?.文件 || '') + (c.行 ? ':' + (Array.isArray(c.行) ? c.行[0] + '-' + c.行[1] : c.行) : ''));
      lines.push('抓时：' + (raw.抓时 || new Date().toISOString()));
      lines.push('骨谱：' + 指纹([c.标题, c.髓].join('|')));
      lines.push('层：' + (c.层 || 'L3'));
      lines.push('批：' + (raw.批 || ''));
      lines.push('');
    }
    const f = path.join(outdir, String(raw.批 || 'b') + '-' + String(seq).padStart(2, '0') + '.md');
    fs.writeFileSync(f, lines.join('\n') + '\n', 'utf8'); files.push(f);
  }
  return files;
}

export function 记账(账文件, 结账) {
  fs.mkdirSync(path.dirname(账文件), { recursive: true });
  fs.appendFileSync(账文件, JSON.stringify(结账) + '\n', 'utf8');
}

function 参数(argv) { const p = { _: [] }; for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) p[argv[i].slice(2)] = argv[++i]; else p._.push(argv[i]); return p; }

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const p = 参数(process.argv.slice(2)); const cmd = p._[0];
  if (!cmd || cmd === '--help') { console.log('用法: node _摄取管道.mjs 评 <候选.json> [--out 评.json] | 稿 <候选.json> --outdir <目录> | 账 <账.jsonl> <结账.json> | 报 <账.jsonl>'); process.exit(0); }
  if (cmd === '评') { const r = await 评(p._[1], { out: p.out, 同骨: p.同骨 ? Number(p.同骨) : undefined, 近亲: p.近亲 ? Number(p.近亲) : undefined }); console.log(JSON.stringify(r.统计)); for (const x of r.裁决) console.log(x.键, x.判, x.初.层, '缺:' + x.初.缺项.join('/'), '最高:' + x.谱.最高, x.谱.近邻[0].id); }
  else if (cmd === '稿') { const fsx = 稿(p._[1], p.outdir, p.每份 ? Number(p.每份) : 4); console.log(fsx.join('\n')); }
  else if (cmd === '账') { 记账(p._[1], JSON.parse(fs.readFileSync(p._[2], 'utf8'))); console.log('已记 1 条'); }
  else if (cmd === '报') { const ls = fs.readFileSync(p._[1], 'utf8').split('\n').filter(Boolean).map(JSON.parse); for (const x of ls) console.log(JSON.stringify(x)); }
  else console.error('未知命令 ' + cmd);
}