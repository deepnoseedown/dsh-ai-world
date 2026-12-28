// 世界内套娃插件 · langmerge v2 —— 多学科语言分析器信号卡合并/校验（按 quote_id 四类：共识/独有/冲突/缺[未]）
// 来源：out/语言分析器-v0/merge.mjs（v1 迁入 features/，不改原脚本）。
// v2 扩展：多文件读入；视角覆盖矩阵（已检/未检）；方向统计（响/不响/缺[未]）；冲突明细并列；
//           alertKey 改前缀优先（「响·缺X」不再被误归缺[未]）；缺[未] 不计入方向，不制造冲突。
import fs from 'node:fs';
import path from 'node:path';

export const needs = ['defaultDir'];

const REQ = ['quote_id', '学科', '原话', '来源', '观察', '依据', '告警', '反例', '下一步', '验级'];

function alertKey(a) {
  const s = String(a ?? '').trim();
  if (s.startsWith('不响')) return '不响';
  if (s.startsWith('缺')) return '缺[未]';
  if (s.startsWith('响')) return '响';
  if (s.includes('不响')) return '不响';
  if (s.includes('缺')) return '缺[未]';
  if (s.includes('响')) return '响';
  return s;
}

function canonDiscipline(d) {
  return String(d).replace(/[\s\-]*(?:轻量档)?v\d+$/i, '').trim();
}
function shortText(s, n = 36) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
}
function compactView(res, raw) {
  const bases = new Map();
  for (const r of raw) if (!bases.has(r.quote_id)) bases.set(r.quote_id, { 原话: r.原话, 来源: r.来源 });
  const rows = [];
  const counts = { 共识: 0, 独有: 0, 冲突: 0, '缺[未]': 0 };
  for (const row of res.rows || []) {
    const byDisc = new Map();
    for (const r of (row.记录 || [])) byDisc.set(canonDiscipline(r.学科), r);
    const recs = [...byDisc.values()];
    const keys = [...new Set(recs.map(r => alertKey(r.告警)))];
    const dirs = keys.filter(k => k === '响' || k === '不响');
    let kind;
    if (dirs.length === 0) kind = '缺[未]';
    else if (dirs.length >= 2) kind = '冲突';
    else if (recs.length >= 2) kind = '共识';
    else kind = '独有';
    counts[kind] = (counts[kind] || 0) + 1;
    const byKey = { 响: [], 不响: [], '缺[未]': [] };
    for (const r of recs) (byKey[alertKey(r.告警)] ||= []).push(canonDiscipline(r.学科));
    const nextSet = [...new Set(recs.map(r => String(r.下一步).trim()))];
    const base = bases.get(row.quote_id) || {};
    if (byKey.响.length === 0) {
      rows.push({
        quote_id: row.quote_id, 原话: base.原话 || '', 来源: base.来源 || '', 判定: kind,
        方向: { 响: 0, 不响: byKey.不响.length, '缺[未]': byKey['缺[未]'].length },
        静默: true,
        说明: '无响方：一屏只留一行，10 镜短判省略；要详读调 详略:"全"。',
        验级: [...new Set(recs.map(r => r.验级))],
      });
      continue;
    }
    rows.push({
      quote_id: row.quote_id, 原话: base.原话 || '', 来源: base.来源 || '', 判定: kind,
      方向: { 响: byKey.响.length, 不响: byKey.不响.length, '缺[未]': byKey['缺[未]'].length },
      响方: byKey.响, 不响方: byKey.不响, '缺[未]方': byKey['缺[未]'],
      学科短判: recs.map(r => ({ 学科: canonDiscipline(r.学科), 告警: r.告警, 短注: shortText(r.观察) })),
      下一步: nextSet.slice(0, 3), 下一步总数: nextSet.length,
      验级: [...new Set(recs.map(r => r.验级))],
    });
  }
  return {
    ok: res.ok,
    summary: {
      ...res.summary, 一屏: true, 一科一票: true,
      有效学科: [...new Set(raw.map(r => canonDiscipline(r.学科)))],
      判定计数_一科一票: counts,
      说明: '一屏＝一次底稿＋每科短判＋去重下一步；同 lens 多版本只取最后一条；全观察/依据/反例/长下一步按需深读。',
    },
    rows, errors: res.errors,
  };
}

function mergeCards(raw, files) {
  if (!Array.isArray(raw)) return { ok: false, error: '顶层必须是数组', file: files && files.length === 1 ? files[0] : files };
  const errors = [];
  const ok = [];
  raw.forEach((r, i) => {
    const miss = REQ.filter((k) => !(k in r) || r[k] === undefined || r[k] === null || String(r[k]).trim() === '');
    if (miss.length) errors.push({ i, quote_id: r.quote_id ?? null, missing: miss });
    else ok.push(r);
  });
  const allDisciplines = [...new Set(ok.map((r) => r.学科))];
  const groups = new Map();
  for (const r of ok) {
    const id = r.quote_id;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(r);
  }
  const byDiscipline = {};
  for (const r of ok) {
    const d = byDiscipline[r.学科] || (byDiscipline[r.学科] = { 卡数: 0, 响: 0, 不响: 0, '缺[未]': 0 });
    d.卡数 += 1;
    const k = alertKey(r.告警);
    if (k === '响') d.响 += 1;
    else if (k === '不响') d.不响 += 1;
    else if (k === '缺[未]') d['缺[未]'] += 1;
  }
  const rows = [];
  const counts = { 共识: 0, 独有: 0, 冲突: 0, '缺[未]': 0 };
  let fullCover = 0;
  for (const [id, recs] of groups) {
    const ds = [...new Set(recs.map((r) => r.学科))];
    const keys = [...new Set(recs.map((r) => alertKey(r.告警)))];
    const dirs = keys.filter((k) => k === '响' || k === '不响');
    const dirDs = [...new Set(recs.filter((r) => { const k = alertKey(r.告警); return k === '响' || k === '不响'; }).map((r) => r.学科))];
    let kind;
    if (dirs.length === 0) kind = '缺[未]';
    else if (dirs.length >= 2) kind = '冲突';
    else if (dirDs.length >= 2) kind = '共识';
    else kind = '独有';
    counts[kind] = (counts[kind] || 0) + 1;
    if (ds.length === allDisciplines.length) fullCover += 1;
    const byKey = { 响: [], 不响: [], '缺[未]': [] };
    for (const r of recs) {
      const k = alertKey(r.告警);
      const bucket = byKey[k] || (byKey[k] = []);
      bucket.push({ 学科: r.学科, 告警: r.告警, 依据: r.依据 });
    }
    const row = {
      quote_id: id,
      学科数: ds.length,
      学科: ds,
      判定: kind,
      告警键: keys,
      方向: { 响: byKey.响 ? byKey.响.length : 0, 不响: byKey.不响 ? byKey.不响.length : 0, '缺[未]': byKey['缺[未]'] ? byKey['缺[未]'].length : 0 },
      覆盖: { 已检: ds, 未检: allDisciplines.filter((d) => !ds.includes(d)) },
      验级: [...new Set(recs.map((r) => r.验级))],
      记录: recs.map((r) => ({ 学科: r.学科, 告警: r.告警, 观察: r.观察, 依据: r.依据, 反例: r.反例, 下一步: r.下一步, 验级: r.验级 })),
    };
    if (kind === '冲突') row.冲突明细 = { 响: byKey.响, 不响: byKey.不响, '缺[未]': byKey['缺[未]'] };
    rows.push(row);
  }
  const avg = groups.size ? ok.length / groups.size : 0;
  return {
    ok: errors.length === 0,
    summary: {
      文件: files && files.length ? (files.length === 1 ? path.basename(files[0]) : files.map((f) => path.basename(f))) : null,
      文件数: files ? files.length : 0,
      记录数: raw.length,
      合规记录: ok.length,
      不合规: errors.length,
      学科: allDisciplines,
      原话组: groups.size,
      分类计数: counts,
      未验记录: ok.filter((r) => Number(r.验级) === 0).length,
      视角覆盖: { 应到学科数: allDisciplines.length, 平均每话学科数: Number(avg.toFixed(2)), 满覆盖组数: fullCover, 组数: groups.size },
      每学科: byDiscipline,
    },
    rows,
    errors,
  };
}

export function createFeature(host) {
  return {
    name: 'langmerge',
    version: 2,
    tools: [
      {
        name: 'sf_lang_merge',
        description:
          '语言分析器信号卡合并（v2）：读 signals JSON（文件可给一个路径或路径数组，或直接给卡数组），按 quote_id 输出共识/独有/冲突/缺[未] 四类计数与逐组记录；校验公共 10 字段；附视角覆盖（已检/未检学科）、方向统计（响/不响/缺[未]）、每学科告警分布、冲突明细（并列不投票）。',
        parameters: {
          type: 'object',
          properties: {
            文件: { type: ['string', 'array'], items: { type: 'string' }, description: 'signals JSON 路径（相对工作区或绝对）；可给单个或数组；不给则 out/语言分析器-v0/signals.json' },
            卡: { type: 'array', items: { type: 'object' }, description: '可选：直接给信号卡数组（与 文件 二选一）' },
            详略: { type: 'string', enum: ['全', '一屏'], description: '一屏＝一次底稿＋每科短判＋去重下一步（一科一票，同 lens 多版本归并），省流；默认 全。' },
            dir: { type: 'string', description: '世界/工作区目录，默认 defaultDir' },
          },
          required: [],
        },
        output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
        async execute(args) {
          const a = args || {};
          let raw = null;
          const files = [];
          if (Array.isArray(a.卡)) {
            raw = a.卡;
          } else {
            const dir = String(a.dir || '').trim() || host.defaultDir();
            if (!dir) return { ok: false, error: 'no workspace directory — pass dir explicitly' };
            const list = Array.isArray(a.文件) ? a.文件 : [a.文件 || 'out/语言分析器-v0/signals.json'];
            raw = [];
            for (const item of list) {
              let p = String(item || '').trim() || 'out/语言分析器-v0/signals.json';
              if (!path.isAbsolute(p)) p = path.join(dir, p);
              try {
                const one = JSON.parse(fs.readFileSync(p, 'utf8'));
                if (!Array.isArray(one)) return { ok: false, error: '顶层必须是数组', file: p };
                raw = raw.concat(one);
                files.push(p);
              } catch (e) {
                return { ok: false, error: '读不了或不是JSON: ' + e.message, file: p };
              }
            }
          }
          const res = mergeCards(raw, files);
          if (a.详略 === '一屏' || a.详略 === 'compact') return compactView(res, raw);
          return res;
        },
      },
    ],
  };
}
