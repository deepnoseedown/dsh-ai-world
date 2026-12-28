#!/usr/bin/env node
// _验证链体检.mjs — 验证深度 & 最弱链体检（工位1·验证账 2026-12-18）
// 读世界日志首行快照+delta、wire-attest.json、_验账依赖.mjs 的 MAP，对 28 条已结算判据逐条算：
// 深度档 D0无判据→D1有可检判据→D2有验/复算→D3交叉已验(mask16,d=0)→D4有独立来源(mask8)→D5外部实测(全缺[未])
// 并报最弱链（最该补的下一条边）。只读，不写世界。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const DIR = path.dirname(fileURLToPath(import.meta.url));
const LOG = 'C:/Users/88888888/.dsh/profiles/desktop/local-packages/dsh-ai-world/wire/worlds/4ac2fad2.log';
const ATTEST = 'C:/Users/88888888/.dsh/wire-attest.json';
const DEP = path.join(DIR, '_验账依赖.mjs');

// 1) 依赖 map 里的 section + 是否带 cases
const depSrc = fs.readFileSync(DEP, 'utf8');
const MAP = {};
for (const m of depSrc.matchAll(/'?(section-[0-9a-f]{12})'?\s*:\s*\[([^\]]*)\]/g)) {
  MAP[m[1]] = { hasCases: /cases\//.test(m[2]), raw: m[2] };
}
const ids = Object.keys(MAP);

// 2) 读世界快照 + delta，取 tags
const lines = fs.readFileSync(LOG, 'utf8').split(/\r?\n/).filter(Boolean);
const base = JSON.parse(lines[0]);
const tags = {};
function parseEnt(s) {
  const f = {}; const parts = s.split('|');
  let cur = null;
  for (let k = 0; k < parts.length; k++) {
    const p = parts[k]; const eq = p.indexOf('=');
    if (eq > 0) {
      const key = p.slice(0, eq);
      if (['id','type','v','verts','edges','faces','bbox','tags','mat','anch','dmg','links','upd','actor','checksum','seq','wall'].includes(key)) { cur = key; f[key] = p.slice(eq+1); continue; }
    }
    if (cur) f[cur] += '|' + p;
  }
  f.tags = f.tags ? f.tags.split(',') : [];
  return f;
}
for (const s of base.entities) { const e = parseEnt(s); if (ids.includes(e.id)) tags[e.id] = e.tags; }
for (let i = 1; i < lines.length; i++) {
  let o; try { o = JSON.parse(lines[i]); } catch { continue; }
  if (!o || !ids.includes(o.id)) continue;
  if (o.act === 'update' && o.field === 'tags') { try { tags[o.id] = JSON.parse(o.new); } catch {} }
  if (o.act === 'remove') delete tags[o.id];
}

// 3) 读 attest 明细
let book = {};
try { const a = JSON.parse(fs.readFileSync(ATTEST, 'utf8')); book = Object.values(a)[0] || {}; } catch {}

const out = [];
for (const id of ids) {
  const tg = tags[id] || [];
  const vt = tg.find(t => /^验:/.test(t)) || '';
  const m = vt.match(/^验:(\d+)\/(\d+)\/(\d+)\/(\d+)/);
  const n = m ? +m[1] : 0, mask = m ? +m[2] : 0, k = m ? +m[3] : 0, d = m ? +m[4] : 0;
  const hasCriterion = tg.some(t => t.startsWith('判据'));
  const settled = tg.includes('晶:已结算');
  const layer = (tg.find(t => t.startsWith('层:')) || '').replace('层:', '');
  const rec = (book[id] && book[id].记录) || [];
  const verifiers = [...new Set(rec.map(r => r.by))];
  const methods = [...new Set(rec.map(r => r.方法))];
  let depth = 0, weakest = '无';
  if (hasCriterion) { depth = 1; weakest = '缺口试跑/验记录'; }
  if (n > 0 && (mask & 1 || mask & 2 || mask & 4 || mask & 16)) { depth = 2; weakest = '缺交叉(异人异法mask16)'; }
  if (depth >= 2 && (mask & 16) && d === 0) { depth = 3; weakest = '缺独立来源锚(mask8) + 缺外部实测数据(D5)'; }
  if (depth >= 3 && (mask & 8)) { depth = 4; weakest = '缺外部实测数据(D5 定律证成)'; }
  if (depth < 3) weakest = weakest.replace(' + 缺外部实测数据(D5)', '');
  if (d > 0) weakest = '有争议d>0:' + weakest;
  out.push({ id, depth, weakest, mask, d, n, k, settled, layer, hasCases: MAP[id].hasCases, verifiers, methods });
}
const dist = {};
for (const x of out) { dist[x.depth] = (dist[x.depth] || 0) + 1; }
const weak = {};
for (const x of out) weak[x.weakest] = (weak[x.weakest] || 0) + 1;
console.log(JSON.stringify({ checked: out.length, depthDist: dist, weakestDist: weak, sample: out.slice(0, 6) }, null, 1));
if (process.argv.includes('--list')) console.log(out.map(x => `${x.id} D${x.depth} mask${x.mask} d${x.d} ${x.layer || ''} | ${x.weakest}`).join('\n'));
