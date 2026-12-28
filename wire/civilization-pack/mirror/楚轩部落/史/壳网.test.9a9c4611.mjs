import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { cycle, revive } from './壳网.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// 合并后在族根跑（HERE=族根）；未合并时在 未竟/壳网 跑（上溯两级到族根）。
const TRIBE = fs.existsSync(path.join(HERE, '族核.mjs')) ? HERE : path.resolve(HERE, '..', '..');
const FIX = path.join(os.tmpdir(), 'cx-shellnet-fixtures');
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function tick(root) { return cycle(root); }
function fresh(name) {
  fs.mkdirSync(FIX, { recursive: true });
  const dir = path.join(FIX, `${name}-${crypto.randomUUID().slice(0, 8)}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
function copyTribe(t, name) {
  const parent = fresh(name);
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const root = path.join(parent, '楚轩部落');
  fs.cpSync(TRIBE, root, {
    recursive: true,
    filter: (src) => {
      const rel = path.relative(TRIBE, src);
      if (!rel) return true;
      const seg = rel.split(path.sep)[0];
      if (seg === '.壳网' || seg === '未竟' || seg === '垃圾回收厂' || seg === 'node_modules' || seg === '.git') return false;
      if (rel === '壳网.mjs' || rel === '壳网.test.mjs') return false;
      if (path.basename(rel).startsWith('.cxtest-')) return false;
      return true;
    },
  });
  return root;
}
function makeFixture(t, name, files) {
  const parent = fresh(name);
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const root = path.join(parent, 'root');
  fs.mkdirSync(root, { recursive: true });
  for (const [rel, body] of Object.entries(files)) {
    const p = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, body, 'utf8');
  }
  return root;
}
const read = (root, rel) => fs.readFileSync(path.join(root, ...rel.split('/')));
const write = (root, rel, data) => fs.writeFileSync(path.join(root, ...rel.split('/')), data);
const byId = (res, id) => res.shells.find((s) => s.id === id);

// 独立小账：不复用被测 loadHistory，直接从卷头沿封卷归档算应得数。
function headerOf(r) {
  if (!r || r.k !== '创' || typeof r.v !== 'string' || !r.v.startsWith('压账承前：')) return null;
  return JSON.parse(r.v.slice('压账承前：'.length));
}
function volumesOf(root) {
  const cur = fs.readFileSync(path.join(root, '族账.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
  const vols = [cur];
  let m = headerOf(cur[0]);
  while (m) {
    const p = path.join(root, ...m.前卷.文件.split('/'));
    const old = fs.readFileSync(p, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
    vols.unshift(old);
    m = headerOf(old[0]);
  }
  return vols;
}
function ledgerStats(root) {
  const vols = volumesOf(root);
  let historyRecords = 0, ok = 0, bad = 0;
  for (const v of vols) for (const r of v) {
    if (r.k !== '史') continue;
    historyRecords++;
    const m = /^(.+) sha256=([0-9a-f]{64})$/.exec(String(r.v));
    if (!m) { bad++; continue; }
    const p = path.join(root, ...m[1].split('/'));
    if (fs.existsSync(p) && sha(fs.readFileSync(p)) === m[2]) ok++; else bad++;
  }
  return { curCount: vols[vols.length - 1].length, totalCount: vols.reduce((n, v) => n + v.length, 0), vols: vols.length, historyRecords, ok, bad };
}

test('实库副本：自动发现8壳、双卷史锚全对、2依1共据边，第二轮幂等', (t) => {
  const root = copyTribe(t, 'baseline');
  const stats = ledgerStats(root);
  const r1 = tick(root);
  assert.equal(r1.discovered, 8);
  assert.deepEqual(new Set(r1.new), new Set(['族核.mjs', '器/链账.mjs', '器/链账台.mjs', '阿0/阿0.mjs', '灵/灵爆.mjs', '器/承压记忆/pbm.mjs', '器/承压记忆/pbm-cli.mjs', '器/承压记忆/族忆.mjs']));
  assert.deepEqual(r1.nodes, { total: 8, active: 8, burned: 0, retired: 0 });
  assert.equal(r1.edges.total, 3);
  assert.equal(r1.edges['依'], 2);
  assert.equal(r1.edges['共据'], 1);
  assert.deepEqual(r1.edges.cycles, []);
  assert.equal(r1.history.ok, true);
  assert.equal(r1.history.chainOk, true);
  assert.equal(r1.history.sealedOk, true);
  assert.equal(r1.history.count, stats.curCount);
  assert.equal(r1.history.totalCount, stats.totalCount);
  assert.equal(r1.history.volSeq, stats.vols);
  assert.equal(r1.history.historyRecords, stats.historyRecords);
  assert.equal(r1.history.archivesOkCount, stats.ok);
  assert.equal(r1.history.archivesBad, 0);
  assert.equal(r1.health.bad, 0);
  assert.equal(r1.health.anchored, 8);
  assert.equal(r1.transitions.length, 8);
  for (const s of r1.shells) {
    assert.equal(s.state, '现役');
    assert.notEqual(s.anchor, null);
    assert.deepEqual(s.warnings, []);
  }
  const st = JSON.parse(fs.readFileSync(path.join(root, '.壳网', '网.json'), 'utf8'));
  assert.equal(st.ledgerAnchor.count, stats.curCount);
  assert.equal(st.ledgerAnchor.volSeq, stats.vols);
  assert.equal(st.edges.length, 3);
  assert.equal(st.edges.filter((e) => e.kind === '依').length, 2);
  const soft = st.edges.find((e) => e.kind === '共据');
  assert.ok(soft);
  assert.equal(soft.via, '族账.jsonl');
  assert.deepEqual(new Set([soft.from, soft.to]), new Set(['族核.mjs', '灵/灵爆.mjs']));

  const r2 = tick(root);
  assert.equal(r2.discovered, 8);
  assert.deepEqual(r2.new, []);
  assert.deepEqual(r2.nodes, { total: 8, active: 8, burned: 0, retired: 0 });
  assert.equal(r2.edges.total, 3);
  assert.equal(r2.transitions.length, 0);
  assert.equal(r2.health.bad, 0);
  assert.equal(r2.tick, 2);
});

test('未入史漂移：只熔断变更壳；还原源码后自动重合闸', (t) => {
  const root = copyTribe(t, 'drift');
  const orig = read(root, '阿0/阿0.mjs');
  assert.equal(tick(root).health.bad, 0);

  write(root, '阿0/阿0.mjs', Buffer.concat([orig, Buffer.from('\n// 未入史变更\n', 'utf8')]));
  const r2 = tick(root);
  assert.deepEqual(r2.nodes, { total: 8, active: 7, burned: 1, retired: 0 });
  assert.equal(byId(r2, '阿0/阿0.mjs').state, '熔断');
  assert.equal(byId(r2, '阿0/阿0.mjs').fails, 1);
  assert.match(byId(r2, '阿0/阿0.mjs').issues[0], /^源码漂移/);
  for (const id of ['族核.mjs', '器/链账.mjs', '器/链账台.mjs', '灵/灵爆.mjs', '器/承压记忆/pbm.mjs', '器/承压记忆/pbm-cli.mjs', '器/承压记忆/族忆.mjs']) assert.equal(byId(r2, id).state, '现役');
  assert.equal(r2.health.bad, 1);
  assert.equal(r2.transitions.length, 1);
  assert.equal(r2.transitions[0].from, '现役');
  assert.equal(r2.transitions[0].to, '熔断');

  write(root, '阿0/阿0.mjs', orig);
  const r3 = tick(root);
  assert.deepEqual(r3.nodes, { total: 8, active: 8, burned: 0, retired: 0 });
  assert.equal(byId(r3, '阿0/阿0.mjs').state, '现役');
  assert.equal(byId(r3, '阿0/阿0.mjs').fails, 0);
  assert.equal(r3.transitions.length, 1);
  assert.equal(r3.transitions[0].from, '熔断');
  assert.equal(r3.transitions[0].to, '现役');
  assert.equal(r3.health.bad, 0);
});

test('失联级联：硬依赖3上层熔断，软共据不熔断；复役后全部恢复', (t) => {
  const root = makeFixture(t, 'cascade', {
    'leaf.mjs': 'export const leaf = 1;\n',
    'base.mjs': "import { leaf } from './leaf.mjs';\nconst note = 'shared.json';\nexport const base = leaf;\n",
    'mid.mjs': "import { base } from './base.mjs';\nexport const mid = base;\n",
    'top.mjs': "import { mid } from './mid.mjs';\nconsole.log(mid);\n",
    'soft.mjs': "const note = 'shared.json';\nconsole.log('soft');\n",
    'shared.json': '{"x":1}\n',
  });
  const r1 = tick(root);
  assert.deepEqual(r1.nodes, { total: 5, active: 5, burned: 0, retired: 0 });
  assert.equal(r1.edges['依'], 3);
  assert.equal(r1.edges['共据'], 1);
  assert.equal(r1.edges.total, 4);
  assert.deepEqual(r1.edges.cycles, []);
  assert.equal(r1.health.anchored, 0);
  assert.equal(r1.history.present, false);
  assert.equal(r1.health.bad, 0);
  assert.match(byId(r1, 'leaf.mjs').warnings[0], /^史未接/);

  fs.unlinkSync(path.join(root, 'leaf.mjs'));
  const r2 = tick(root);
  assert.deepEqual(r2.nodes, { total: 5, active: 1, burned: 3, retired: 1 });
  assert.equal(byId(r2, 'leaf.mjs').state, '退役');
  assert.equal(byId(r2, 'leaf.mjs').reason, '失联');
  for (const id of ['base.mjs', 'mid.mjs', 'top.mjs']) {
    assert.equal(byId(r2, id).state, '熔断');
  }
  assert.match(byId(r2, 'base.mjs').issues[0], /^缺依:\.\/leaf\.mjs$/);
  for (const id of ['mid.mjs', 'top.mjs']) assert.match(byId(r2, id).issues[0], /^依断/);
  assert.equal(byId(r2, 'soft.mjs').state, '现役');
  assert.deepEqual(byId(r2, 'soft.mjs').issues, []);
  assert.equal(r2.health.bad, 4);
  assert.equal(r2.transitions.length, 4);

  write(root, 'leaf.mjs', 'export const leaf = 1;\n');
  const r3 = tick(root);
  assert.equal(byId(r3, 'leaf.mjs').state, '退役');
  for (const id of ['base.mjs', 'mid.mjs', 'top.mjs']) assert.equal(byId(r3, id).state, '熔断');
  assert.equal(byId(r3, 'soft.mjs').state, '现役');

  const rr = revive(root, 'leaf.mjs');
  assert.equal(rr.to, '现役');
  const r4 = tick(root);
  assert.deepEqual(r4.nodes, { total: 5, active: 5, burned: 0, retired: 0 });
  assert.equal(r4.transitions.length, 3);
  for (const id of ['base.mjs', 'mid.mjs', 'top.mjs']) assert.equal(byId(r4, id).state, '现役');
});

test('史档篡改：跨卷史档抓1份，全8壳熔断；还原后8壳重合闸', (t) => {
  const root = copyTribe(t, 'archive-tamper');
  const stats = ledgerStats(root);
  assert.equal(tick(root).health.bad, 0);
  const rel = '史/族核.d9bec8fe.mjs';
  const orig = read(root, rel);
  write(root, rel, Buffer.concat([orig, Buffer.from('\n', 'utf8')]));

  const r2 = tick(root);
  assert.equal(r2.history.chainOk, true);
  assert.equal(r2.history.sealedOk, true);
  assert.equal(r2.history.ok, false);
  assert.equal(r2.history.archives, stats.historyRecords);
  assert.equal(r2.history.archivesOkCount, stats.ok - 1);
  assert.equal(r2.history.archivesBad, 1);
  assert.deepEqual(r2.nodes, { total: 8, active: 0, burned: 8, retired: 0 });
  assert.equal(r2.health.bad, 8);
  for (const s of r2.shells) {
    assert.equal(s.state, '熔断');
    assert.match(s.issues[0], /^史验失败/);
  }
  assert.equal(r2.transitions.length, 8);

  write(root, rel, orig);
  const r3 = tick(root);
  assert.equal(r3.history.ok, true);
  assert.equal(r3.history.archivesBad, 0);
  assert.deepEqual(r3.nodes, { total: 8, active: 8, burned: 0, retired: 0 });
  assert.equal(r3.transitions.length, 8);
  assert.equal(r3.health.bad, 0);
});

test('封卷链篡改/缺档：sealedOk=false全壳熔断；还原恢复', (t) => {
  const root = copyTribe(t, 'sealed-tamper');
  const vols = volumesOf(root);
  assert.ok(vols.length >= 2);
  const rel = headerOf(fs.readFileSync(path.join(root, '族账.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)[0]).前卷.文件;
  const orig = read(root, rel);
  assert.equal(tick(root).health.bad, 0);

  write(root, rel, Buffer.concat([orig, Buffer.from('\n', 'utf8')]));
  const r2 = tick(root);
  assert.equal(r2.history.chainOk, true);
  assert.equal(r2.history.sealedOk, false);
  assert.equal(r2.history.ok, false);
  assert.match(r2.history.why, /^封卷哈希不符/);
  assert.deepEqual(r2.nodes, { total: 8, active: 0, burned: 8, retired: 0 });
  assert.equal(r2.health.bad, 8);
  for (const s of r2.shells) assert.match(s.issues[0], /^史验失败/);

  write(root, rel, orig);
  const r3 = tick(root);
  assert.equal(r3.history.sealedOk, true);
  assert.equal(r3.history.ok, true);
  assert.deepEqual(r3.nodes, { total: 8, active: 8, burned: 0, retired: 0 });
  assert.equal(r3.health.bad, 0);

  fs.unlinkSync(path.join(root, ...rel.split('/')));
  const r4 = tick(root);
  assert.equal(r4.history.sealedOk, false);
  assert.match(r4.history.why, /^封卷缺档/);
  assert.equal(r4.nodes.burned, 8);
  write(root, rel, orig);
  const r5 = tick(root);
  assert.equal(r5.history.ok, true);
  assert.equal(r5.nodes.active, 8);
});

test('族账截尾/改字段：链前缀锚抓到回退或断链，全8壳熔断；还原恢复', (t) => {
  const root = copyTribe(t, 'ledger-tamper');
  const orig = read(root, '族账.jsonl');
  assert.equal(tick(root).health.bad, 0);

  const lines = orig.toString('utf8').split('\n').filter(Boolean);
  write(root, '族账.jsonl', lines.slice(0, -1).join('\n') + '\n');
  const r2 = tick(root);
  assert.equal(r2.history.chainOk, true);
  assert.equal(r2.history.sealedOk, true);
  assert.equal(r2.history.archivesBad, 0);
  assert.equal(r2.history.ok, false);
  assert.equal(r2.history.why, '族账截尾/回退');
  assert.deepEqual(r2.nodes, { total: 8, active: 0, burned: 8, retired: 0 });
  assert.equal(r2.health.bad, 8);

  write(root, '族账.jsonl', orig);
  const r3 = tick(root);
  assert.equal(r3.history.ok, true);
  assert.deepEqual(r3.nodes, { total: 8, active: 8, burned: 0, retired: 0 });

  const recs = orig.toString('utf8').split('\n').filter(Boolean);
  const first = JSON.parse(recs[0]);
  first.v += '!';
  recs[0] = JSON.stringify(first);
  write(root, '族账.jsonl', recs.join('\n') + '\n');
  const r4 = tick(root);
  assert.equal(r4.history.chainOk, false);
  assert.equal(r4.history.ok, false);
  assert.match(r4.history.why, /^族账哈希不符/);
  assert.deepEqual(r4.nodes, { total: 8, active: 0, burned: 8, retired: 0 });
  assert.equal(r4.health.bad, 8);

  write(root, '族账.jsonl', orig);
  const r5 = tick(root);
  assert.equal(r5.history.ok, true);
  assert.deepEqual(r5.nodes, { total: 8, active: 8, burned: 0, retired: 0 });
});

test('史卷作换版锚：链账切到封卷旧版不熔断并更新注册基线', (t) => {
  const root = copyTribe(t, 'anchored-upgrade');
  assert.equal(tick(root).health.bad, 0);
  const old = read(root, '回滚/器·链账.v0.2.1.mjs');
  const hOld = crypto.createHash('sha256').update(old).digest('hex');
  let expS = null;
  for (const v of volumesOf(root)) for (const r of v) {
    if (r.k !== '史') continue;
    const m = /^(.+) sha256=([0-9a-f]{64})$/.exec(String(r.v));
    if (m && m[2] === hOld) expS = r.s;
  }
  assert.notEqual(expS, null);
  write(root, '器/链账.mjs', old);
  const r2 = tick(root);
  assert.deepEqual(r2.nodes, { total: 8, active: 8, burned: 0, retired: 0 });
  const s = byId(r2, '器/链账.mjs');
  assert.equal(s.state, '现役');
  assert.equal(s.anchor, expS);
  assert.equal(s.hash, hOld);
  assert.equal(s.reason, `换版入史#${expS}`);
  assert.equal(r2.transitions.length, 0);
  assert.equal(r2.health.bad, 0);
  const st = JSON.parse(fs.readFileSync(path.join(root, '.壳网', '网.json'), 'utf8'));
  assert.equal(st.shells['器/链账.mjs'].hash, s.hash);
});

test('跨卷续锚：压账前旧卷锚在换卷后仍认，错锚仍被抓', (t) => {
  const root = copyTribe(t, 'cross-anchor');
  assert.equal(tick(root).health.bad, 0);
  const arch = volumesOf(root)[0];
  const anchor = { count: arch.length, tail: arch[arch.length - 1].h };
  const stPath = path.join(root, '.壳网', '网.json');

  let st = JSON.parse(fs.readFileSync(stPath, 'utf8'));
  st.ledgerAnchor = { ...anchor }; // 旧版无 volSeq 的锚
  fs.writeFileSync(stPath, JSON.stringify(st, null, 2), 'utf8');
  let r = tick(root);
  assert.equal(r.history.ok, true);
  assert.equal(r.history.why, '');
  assert.equal(r.nodes.burned, 0);

  st = JSON.parse(fs.readFileSync(stPath, 'utf8'));
  st.ledgerAnchor = { volSeq: 1, ...anchor };
  fs.writeFileSync(stPath, JSON.stringify(st, null, 2), 'utf8');
  r = tick(root);
  assert.equal(r.history.ok, true);
  assert.equal(r.history.why, '');
  assert.equal(r.nodes.burned, 0);

  st = JSON.parse(fs.readFileSync(stPath, 'utf8'));
  st.ledgerAnchor = { volSeq: 1, count: arch.length, tail: 'f'.repeat(64) };
  fs.writeFileSync(stPath, JSON.stringify(st, null, 2), 'utf8');
  r = tick(root);
  assert.equal(r.history.ok, false);
  assert.equal(r.history.why, '族账截尾/回退');
  assert.equal(r.nodes.burned, 8);
});

test('自动生长与成环：新增壳登记；A↔B 环计数1，坏一个两者熔断', (t) => {
  const root = makeFixture(t, 'cycle', {
    'a.mjs': "import { b } from './b.mjs';\nexport const a = b;\n",
    'b.mjs': "import { a } from './a.mjs';\nexport const b = a;\n",
  });
  const r1 = tick(root);
  assert.equal(r1.discovered, 2);
  assert.equal(r1.edges['依'], 2);
  assert.equal(r1.edges.cycles.length, 1);
  assert.deepEqual(r1.edges.cycles[0], ['a.mjs', 'b.mjs']);

  write(root, 'c.mjs', "// 壳网:依=b.mjs\nconsole.log('c');\n");
  const r2 = tick(root);
  assert.deepEqual(r2.new, ['c.mjs']);
  assert.deepEqual(r2.nodes, { total: 3, active: 3, burned: 0, retired: 0 });
  assert.equal(r2.edges['依'], 3);

  write(root, 'b.mjs', "import { a } from './a.mjs';\n// 破\n");
  const r3 = tick(root);
  assert.equal(byId(r3, 'b.mjs').state, '熔断');
  assert.equal(byId(r3, 'a.mjs').state, '熔断');
  assert.equal(byId(r3, 'c.mjs').state, '熔断');
  assert.match(byId(r3, 'c.mjs').issues[0], /^依断:b\.mjs$/);
  assert.deepEqual(r3.nodes, { total: 3, active: 0, burned: 3, retired: 0 });
  assert.equal(r3.health.bad, 3);
});
