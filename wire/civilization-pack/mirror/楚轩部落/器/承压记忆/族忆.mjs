#!/usr/bin/env node
// 族忆.mjs — 楚轩部落的 PBM 运营记忆入口：按多个压力标签查询已验族规。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMemory } from './pbm.mjs';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const STATE = path.join(HERE, '族忆.状态.json');
function load() {
  if (!fs.existsSync(STATE)) throw new Error('族忆状态不存在：' + STATE);
  const st = JSON.parse(fs.readFileSync(STATE, 'utf8'));
  const mem = createMemory();
  mem.importState(st);
  return { mem, st };
}
function main(argv) {
  const cmd = argv[0] || '看';
  const { mem, st } = load();
  if (cmd === '看') {
    const all = mem.archiveList();
    const verified = all.filter((it) => it.trust > 0.5).length;
    console.log('族忆状态 · 档案 ' + all.length + ' 条（已验证 ' + verified + '）· 容量 ' + mem.stats().capacity + ' · hash ' + st.hash.slice(0, 12));
    for (const it of all.slice(0, 40)) console.log('  ' + it.id + ' [trust ' + it.trust.toFixed(2) + '] ' + it.covers.join(',') + ' → ' + it.action);
    return 0;
  }
  if (cmd === '问') {
    const raw = argv[1] || '';
    const tags = raw.split(/[,，\s]+/).map((x) => x.trim()).filter(Boolean);
    const topIdx = argv.indexOf('--top');
    const top = topIdx >= 0 ? Math.max(1, Number(argv[topIdx + 1]) || 5) : 5;
    if (!tags.length) { console.error('用法：node 族忆.mjs 问 <标签1,标签2,...> [--top N]'); return 1; }
    const sev = (st.options && st.options.severity) || {};
    const qset = new Set(tags);
    const scored = [];
    for (const it of mem.archiveList()) {
      const matched = it.covers.filter((t) => qset.has(t));
      if (!matched.length) continue;
      const sevSum = matched.reduce((s, t) => s + (sev[t] ?? 1), 0);
      const score = it.weight * (1 + it.hits * 0.25) * sevSum;
      scored.push({ it, matched, score });
    }
    scored.sort((a, b) => (b.score - a.score) || (b.it.trust - a.it.trust) || (b.it.hits - a.it.hits));
    console.log('族忆问 «' + tags.join(' ') + '» · 命中 ' + scored.length + ' 条，取前 ' + Math.min(top, scored.length));
    for (let i = 0; i < Math.min(top, scored.length); i++) {
      const { it, matched, score } = scored[i];
      console.log((i + 1) + '. ' + it.id + ' score=' + score.toFixed(2) + ' trust=' + it.trust.toFixed(2) + ' 覆盖[' + it.covers.join(',') + '] 命中[' + matched.join(',') + ']');
      console.log('   规则：' + it.action);
      console.log('   源：' + it.source + ' · ' + (it.trust > 0.5 ? '已验证' : '未验证/候选'));
    }
    return 0;
  }
  console.error('用法：node 族忆.mjs 看 ｜ 问 <标签1,标签2,...> [--top N]');
  return 1;
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  try { process.exitCode = main(process.argv.slice(2)); }
  catch (e) { console.error('✗ ' + (e && e.message ? e.message : String(e))); process.exitCode = 1; }
}
export { main };
