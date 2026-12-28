/**
 * 验世界 · M1 证据卡构造（纯函数，只用 Node 内置能力，ESM）
 *
 * buildVerifyCard({ target, rawVerdict, rawStanding, input } = {}) -> card
 * - 不改动任何入参；输出字段为可 JSON 序列化的 AI 可解析卡。
 * - rawVerdict/rawStanding 缺失或字段残缺时不抛错：缺 raw 时 verdict='无从判起'，
 *   未知证据字段用 null/[] 表示「没有拿到」，不编造数字或证据。
 * - verdict：raw.验证.争议 > 0 一律为「有争议」；否则沿用 raw.verdict；
 *   raw 缺失/无 verdict 时「无从判起」。disputed 与是否为「有争议」一致。
 * - nextActions 确定性生成：先按 gaps（缺用例 / 缺验:n / 缺甲级），再按 verdict，
 *   最后并入 standing.下次该干什么；按原文去重、保持顺序，兜底不为空。
 * - boundary 固定为「只读；只报证据充分度，不判真假」。
 */

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function clone(v) {
  if (v === undefined) return undefined;
  try {
    return structuredClone(v);
  } catch {
    return v;
  }
}

function asArray(v) {
  return Array.isArray(v) ? clone(v) : [];
}

export function buildVerifyCard({ target, rawVerdict, rawStanding, input } = {}) {
  const v = isObj(rawVerdict) ? rawVerdict : {};
  const st = isObj(rawStanding) ? rawStanding : {};
  const safeTarget = isObj(target)
    ? clone(target)
    : { id: null, source: null };

  const validation = isObj(v.验证) ? v.验证 : null;
  const disputeCount = validation ? Number(validation.争议 ?? 0) : 0;
  const disputed = Number.isFinite(disputeCount) && disputeCount > 0;
  const rawVerdictText = typeof v.verdict === 'string' && v.verdict.trim() !== '' ? v.verdict : null;
  const verdict = disputed ? '有争议' : (rawVerdictText ?? '无从判起');

  const gaps = asArray(v.缺);
  const sources = asArray(v.出处);
  const methods = asArray(st.用过的方法);

  const actions = [];
  const seen = new Set();
  const push = (text) => {
    if (typeof text !== 'string') return;
    const t = text.trim();
    if (!t || seen.has(t)) return;
    seen.add(t);
    actions.push(t);
  };

  const hasGap = (re) => gaps.some((g) => typeof g === 'string' && re.test(g));

  // 1) 缺口驱动的动作，固定顺序：缺用例 → 缺验 → 缺甲
  if (hasGap(/用例/)) push('补外部用例（.cases，来源：人工算）后复算');
  if (hasGap(/验\s*:\s*n|验证记录|没有\s*验|未验|没验过/)) {
    push('用 wire_attest 选一种验证方法补验（复算/反例/对账/独立来源）');
  }
  if (hasGap(/甲级|没有甲|缺甲|甲（实测数）/)) push('补同输入实跑甲级链（实测数）');

  // 2) 裁决驱动
  if (disputed) {
    push('先处理争议：复核争议依据与反例，再决定维持或 wire_attest 推翻');
  } else if (verdict === '证成') {
    const hasIndependent = st.跨人配对 === true || st.等级 === '已结算' || st.等级 === '交叉已验' || (validation && validation.位 && (validation.位.跨人配对 === true || validation.位.独立来源 === true));
    push('可引用：附本案证据锚（用例/验证/出处）');
    push(hasIndependent ? '要冻结：走 wire_settle（已有独立/交叉复核记录）' : '要冻结：先补异法/第二方（独立复核），再走 wire_settle');
  } else if (verdict === '只有一方') {
    const crossVerified = st.跨人配对 === true || (validation && validation.位 && validation.位.跨人配对 === true);
    if (crossVerified) push('已有交叉验证记录，但缺其他要件仍只有一方：补外部用例/甲级实测后复算');
    else push('别当交叉已验：补第二方或异法验证');
  } else {
    push('先补证据：外部用例、判据依据、验证记录至少各一项');
  }

  // 3) standing 可用的下一步并入（原文保留、去重）
  if (typeof st.下次该干什么 === 'string' && st.下次该干什么.trim() !== '') {
    push(st.下次该干什么);
  }

  // 兜底：任何分支都不空
  if (actions.length === 0) {
    push('先补证据并复算：至少补齐外部用例、验证记录与甲级实测链');
  }

  return {
    ok: true,
    tool: '验世界',
    version: '0.3',
    target: safeTarget,
    verdict,
    sfVerdict: rawVerdictText,
    disputed,
    evidence: {
      用例: v.用例 === undefined ? null : clone(v.用例),
      验证: validation === null ? null : clone(validation),
      依据: v.依据 === undefined ? null : clone(v.依据),
      出处: sources,
      入链: v.入链 === undefined ? null : clone(v.入链),
      等级: st.等级 === undefined ? null : clone(st.等级),
      身份: st.身份 === undefined ? null : clone(st.身份),
      跨人配对: st.跨人配对 === undefined ? null : clone(st.跨人配对),
      用过的方法: methods,
    },
    gaps,
    nextActions: actions,
    anchors: {
      entity: safeTarget.id ?? null,
      sources,
    },
    boundary: '只读；只报证据充分度，不判真假',
  };
}

export default buildVerifyCard;
