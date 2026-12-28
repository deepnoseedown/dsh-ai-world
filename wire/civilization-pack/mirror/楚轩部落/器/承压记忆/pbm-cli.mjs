#!/usr/bin/env node
// pbm-cli.mjs — 命令行操作 PBM 状态文件（JSON，含 sha256）；零外部依赖。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMemory, PBM_VERSION } from './pbm.mjs';

function parseFlags(args) {
  const out = { _: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      if (k === 'source-trust' || k === 'no-merge' || k === 'pass' || k === 'fail') { out[k] = true; continue; }
      if (i + 1 >= args.length) throw new Error('missing value for --' + k);
      out[k] = args[++i];
    } else out._.push(a);
  }
  return out;
}
function loadMem(file) {
  if (!fs.existsSync(file)) throw new Error('状态文件不存在，先运行 init：' + file);
  const st = JSON.parse(fs.readFileSync(file, 'utf8'));
  const mem = createMemory();
  mem.importState(st);
  return mem;
}
function saveMem(file, mem) {
  const st = mem.exportState();
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(st, null, 2) + '\n', 'utf8');
  return st.hash;
}
function parseAction(f) {
  if ('action-json' in f) return JSON.parse(f['action-json']);
  return f.action === undefined ? null : f.action;
}
export function main(argv) {
  const cmd = argv[0];
  const f = parseFlags(argv.slice(1));
  if (!cmd || cmd === 'help' || cmd === '--help') return { ok: true, usage: 'pbm-cli init|observe|verify|decide|stats|help ...' };
  if (cmd === 'init') {
    const state = f.state || 'pbm-state.json';
    const cap = f.capacity === undefined ? 12 : Number(f.capacity);
    if (!Number.isInteger(cap) || cap < 1) throw new Error('--capacity must be a positive integer');
    const mode = f.mode || 'bayes';
    const opt = { capacity: cap, mode, sourceTrust: !!f['source-trust'], defaultSeverity: f['default-severity'] ? Number(f['default-severity']) : 1 };
    if (f['severity-json']) opt.severity = JSON.parse(f['severity-json']);
    const mem = createMemory(opt);
    const hash = saveMem(state, mem);
    return { ok: true, command: 'init', state, hash, stats: mem.stats() };
  }
  const stateFile = f.state || 'pbm-state.json';
  const mem = loadMem(stateFile);
  if (cmd === 'observe') {
    if (!f.covers) throw new Error('observe requires --covers a,b,c');
    const covers = String(f.covers).split(',').map((x) => x.trim()).filter(Boolean);
    const action = parseAction(f);
    const id = mem.observe({ covers, action, source: f.source || 'default', merge: !f['no-merge'] });
    const hash = saveMem(stateFile, mem);
    return { ok: true, command: 'observe', id, stats: mem.stats(), hash };
  }
  if (cmd === 'verify') {
    if (!f.id) throw new Error('verify requires --id <itemId> and --pass or --fail');
    if (!!f.pass === !!f.fail) throw new Error('verify requires exactly one of --pass / --fail');
    const updated = mem.verify(f.id, !!f.pass);
    const hash = saveMem(stateFile, mem);
    return { ok: true, command: 'verify', id: f.id, updated, item: mem.get(f.id), hash };
  }
  if (cmd === 'decide') {
    if (!f.pressure) throw new Error('decide requires --pressure <id>');
    const res = mem.decide(f.pressure, f.fallback === undefined ? null : f.fallback);
    return { ok: true, command: 'decide', pressure: f.pressure, ...res };
  }
  if (cmd === 'stats') return { ok: true, command: 'stats', state: stateFile, hash: mem.exportState().hash, stats: mem.stats(), items: mem.list() };
  throw new Error('未知命令：' + cmd + '（可用 init/observe/verify/decide/stats/help）');
}
const SELF = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(SELF)) {
  try { console.log(JSON.stringify(main(process.argv.slice(2)), null, 2)); }
  catch (e) { console.error('✗ ' + (e && e.message ? e.message : String(e))); process.exitCode = 1; }
}
