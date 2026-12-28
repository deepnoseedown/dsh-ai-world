import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMemory, PBM_VERSION } from './pbm.mjs';
import { main as cliMain } from './pbm-cli.mjs';

function mulberry32(a) { return function () { let t = (a += 0x6D2B79F5); t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

test('去重合并：同覆盖+同动作+同源不占双槽，容量硬上限', () => {
  const m = createMemory({ capacity: 3, mode: 'plain' });
  const a = m.observe({ covers: ['p1'], action: 'x' });
  const b = m.observe({ covers: ['p1'], action: 'x' });
  assert.equal(a, b);
  assert.equal(m.list().length, 1);
  assert.equal(m.get(a).hits, 1);
  for (let i = 2; i <= 8; i++) m.observe({ covers: ['p' + i], action: 'x' });
  assert.equal(m.list().length, 3);
  assert.ok(m.stats().size <= 3);
});

test('plain 模式日损：多余时先删零独有承压的冗余条目，保住覆盖', () => {
  const m = createMemory({ capacity: 1, mode: 'plain', severity: { p1: 10, p2: 1 } });
  m.observe({ covers: ['p1', 'p2'], action: 'A' });
  m.observe({ covers: ['p1'], action: 'B' });
  assert.deepEqual(m.coverage(), ['p1', 'p2']);
  assert.equal(m.list().length, 1);
  assert.equal(m.list()[0].action, 'A');
});

test('plain 模式日损：有足够槽时优先保留覆盖更大的条目', () => {
  const m = createMemory({ capacity: 2, mode: 'plain', severity: { p1: 10, p2: 1, p3: 1 } });
  m.observe({ covers: ['p1', 'p2'], action: 'A' });
  m.observe({ covers: ['p1'], action: 'B' });
  m.observe({ covers: ['p3'], action: 'C' });
  assert.equal(m.list().length, 2);
  assert.deepEqual(new Set(m.coverage()), new Set(['p1', 'p2', 'p3']));
  assert.ok(m.list().some((it) => it.action === 'A'));
});

test('Beta 软信任：验证通过升权、失败降权；来源信誉向同源条目传播', () => {
  const m = createMemory({ capacity: 8, mode: 'bayes', sourceTrust: true });
  const bad1 = m.observe({ covers: ['p1'], action: 'A', source: 'bad' });
  m.verify(bad1, false);
  assert.ok(m.get(bad1).trust < 0.5);
  assert.ok(m.stats().sources.bad.trust < 0.5);
  const bad2 = m.observe({ covers: ['p2'], action: 'A', source: 'bad' });
  const good = m.observe({ covers: ['p3'], action: 'A', source: 'good' });
  assert.ok(m.get(bad2).weight < m.get(good).weight, '同一条目未验证，坏源应比好源权重低');
  m.verify(good, true);
  assert.ok(m.get(good).trust > 0.5);
  assert.ok(m.get(good).weight > m.get(bad2).weight);
});

test('决策：权重投票、平票回退、验证后破平', () => {
  const m = createMemory({ capacity: 5, mode: 'bayes' });
  const a = m.observe({ covers: ['p1'], action: 'x' });
  m.observe({ covers: ['p1'], action: 'y' });
  const tie1 = m.decide('p1', 'fallback');
  assert.equal(tie1.tied, true);
  assert.equal(tie1.action, 'fallback');
  m.verify(a, true);
  m.verify(a, true);
  const d = m.decide('p1', 'fallback');
  assert.equal(d.tied, false);
  assert.equal(d.action, 'x');
  assert.equal(m.decide('nope', 'fb').action, 'fb');
});

test('导出/导入：哈希一致 roundtrip；改一个字段即拒收', () => {
  const m = createMemory({ capacity: 4, mode: 'bayes', sourceTrust: true, severity: { p1: 9, p2: 3 } });
  const a = m.observe({ covers: ['p1', 'p2'], action: 'ok', source: 'S' });
  m.verify(a, true);
  m.observe({ covers: ['p1'], action: 'alt', source: 'T' });
  const st = m.exportState();
  const m2 = createMemory();
  m2.importState(st);
  assert.equal(m2.exportState().hash, st.hash);
  assert.deepEqual(m2.coverage(), m.coverage());
  assert.deepEqual(m2.stats().sources, m.stats().sources);
  const bad = JSON.parse(JSON.stringify(st));
  bad.items[0].a += 1;
  assert.throws(() => m2.importState(bad), /hash mismatch/);
});

test('随机压力测试：容量/权重/结构不变量 + 导出导入闭环', () => {
  for (let seed = 1; seed <= 25; seed++) {
    const rnd = mulberry32(seed * 977 + 13);
    const capacity = 3 + (seed % 5);
    const mode = seed % 2 ? 'bayes' : 'plain';
    const srcTrust = seed % 3 === 0;
    const severity = Object.fromEntries(Array.from({ length: 12 }, (_, i) => ['p' + i, 1 + Math.floor(rnd() * 10)]));
    const m = createMemory({ capacity, mode, sourceTrust: srcTrust, severity });
    const history = [];
    for (let step = 0; step < 300; step++) {
      if (rnd() < 0.72) {
        const k = 1 + Math.floor(rnd() * 4);
        const covers = [...new Set(Array.from({ length: k }, () => 'p' + Math.floor(rnd() * 12)))];
        const id = m.observe({ covers, action: 'a' + Math.floor(rnd() * 4), source: 's' + Math.floor(rnd() * 5) });
        history.push(id);
      } else if (history.length) {
        m.verify(history[Math.floor(rnd() * history.length)], rnd() < 0.65);
      }
      const list = m.list();
      assert.ok(list.length <= capacity, '容量硬上限');
      const seen = new Set();
      for (const it of list) {
        assert.ok(!seen.has(it.id), 'id 唯一');
        seen.add(it.id);
        assert.ok(it.covers.length >= 1);
        assert.deepEqual(it.covers, [...new Set(it.covers)].sort());
        assert.ok(it.trust >= 0 && it.trust <= 1, 'trust 在 0..1');
        assert.ok(it.weight >= 0 && it.weight <= 1, 'weight 在 0..1');
      }
      m.decide('p' + Math.floor(rnd() * 14), 'fb');
    }
    const st = m.exportState();
    const m2 = createMemory();
    m2.importState(st);
    assert.equal(m2.exportState().hash, st.hash, 'seed ' + seed + ' roundtrip hash');
  }
});

test('CLI：init/observe/verify/decide/stats 状态文件闭环', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pbm-cli-'));
  const st = path.join(d, 'state.json');
  try {
    let r = cliMain(['init', '--state', st, '--capacity', '3', '--mode', 'bayes', '--severity-json', '{"p1":10,"p2":1}']);
    assert.equal(r.ok, true);
    r = cliMain(['observe', '--state', st, '--covers', 'p1,p2', '--action', 'yes', '--source', 's1']);
    const id = r.id;
    assert.equal(r.stats.size, 1);
    r = cliMain(['observe', '--state', st, '--covers', 'p1', '--action', 'no', '--source', 's2']);
    assert.equal(r.stats.size, 2);
    r = cliMain(['verify', '--state', st, '--id', id, '--pass']);
    assert.equal(r.updated, true);
    assert.ok(r.item.trust > 0.5);
    r = cliMain(['decide', '--state', st, '--pressure', 'p1', '--fallback', 'fb']);
    assert.equal(r.action, 'yes');
    r = cliMain(['stats', '--state', st]);
    assert.equal(r.stats.capacity, 3);
    assert.equal(r.stats.size, 2);
    assert.match(r.hash, /^[0-9a-f]{64}$/);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('BOCPD 来源信誉：长期通过后连续失败快速降权；导出导入重放一致', () => {
  const m = createMemory({ capacity: 8, mode: 'bayes', sourceTrust: true, sourceMode: 'bocpd', bocpdHazard: 1 / 100 });
  const id = m.observe({ covers: ['p'], action: 'x', source: 's' });
  for (let i = 0; i < 80; i++) m.verify(id, true);
  const before = m.stats().sources.s.trust;
  assert.ok(before > 0.9, '长期通过后来来源信任应高：' + before);
  for (let i = 0; i < 20; i++) m.verify(id, false);
  const after = m.stats().sources.s.trust;
  assert.ok(after < 0.2, '翻脸后来源信任应快速降：' + after);
  const st = m.exportState();
  const m2 = createMemory();
  m2.importState(st);
  assert.equal(m2.exportState().hash, st.hash);
  assert.ok(Math.abs(m2.stats().sources.s.trust - after) < 1e-12, '导入后 BOCPD 信任一致');
});

test('分层档案：外部档案保留被淘汰项；recall/promote/verify 可用；导出导入保持分层', () => {
  const m = createMemory({ capacity: 2, mode: 'bayes', archive: true, severity: { p0: 10, p1: 1, p2: 1 } });
  const ids = [0, 1, 2].map((i) => m.observe({ covers: ['p' + i], action: 'a' + i, source: 's' }));
  assert.equal(m.stats().size, 2);
  assert.equal(m.stats().archiveSize, 3);
  const rec = m.recall('p0', { limit: 2 });
  assert.ok(rec.length >= 1);
  assert.ok(rec.every((it) => it.covers.includes('p0')));
  assert.equal(rec[0].id, ids[0]);
  assert.equal(m.verify(ids[0], true), true);
  assert.ok(m.get(ids[0]).trust > 0.5);
  assert.equal(m.promote(ids[0]), true);
  assert.ok(m.list().some((it) => it.id === ids[0]));
  const st = m.exportState();
  const m2 = createMemory();
  m2.importState(st);
  assert.equal(m2.exportState().hash, st.hash);
  assert.equal(m2.stats().archiveSize, 3);
  assert.deepEqual(m2.list().map((x) => x.id), m.list().map((x) => x.id));
});
