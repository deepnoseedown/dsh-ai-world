// 验世界 · M2 目标解析（纯函数，只用 Node 内置能力；其实无任何 import，零副作用）
//
// resolveTarget(input = {}, askResult = null)
// 入参 input 支持 {id?, 实体?, claim?, 问?}；askResult 为“问世界”返回（{ok, 答案:[{id,name?,answer?,why?,ref?,验级?}]}）
//
// 返回契约（严格按任务口径）：
//   1) 显式 id 或 实体 trim 后非空
//        -> { ok:true, target:{ id, source:'entity' }, candidates:[] }
//   2) 否则 claim = trim(claim) 或 trim(问)；为空
//        -> { ok:false, errorCode:'NO_INPUT', error:'需要 实体 或 claim/问' }
//   3) 有 claim 但 askResult 非 ok 或无 答案 数组
//        -> { ok:true, target:null, reason:'NO_ANSWER', claim, candidates:[] }
//   4) 提取 candidates：逐项取 id trim 后非空者，保留 name/ref（缺省为 ''），保持数组顺序；
//      选第一个 id 不以 'file:' 开头的实体（在完整 candidates 里选，不受 top5 截断影响）
//        有 -> { ok:true, target:{ id, source:'claim', claim, matchedName: candidate.name || '' }, candidates:[...top5] }
//        无 -> { ok:true, target:null, reason:'NO_ENTITY', claim, candidates:[...top5] }
//
// 不修改 input / askResult / 任何数组或对象；返回均为新对象。

function trimStr(v) {
  return typeof v === 'string' ? v.trim() : '';
}

function toCandidate(item) {
  if (!item || typeof item !== 'object') return null;
  const id = trimStr(item.id);
  if (!id) return null;
  return {
    id,
    name: typeof item.name === 'string' ? item.name : '',
    ref: typeof item.ref === 'string' ? item.ref : '',
  };
}

export function resolveTarget(input = {}, askResult = null) {
  const inp = input && typeof input === 'object' && !Array.isArray(input) ? input : {};

  // 1) 显式实体优先：id 先于 实体
  const explicitId = trimStr(inp.id) || trimStr(inp.实体);
  if (explicitId) {
    return {
      ok: true,
      target: { id: explicitId, source: 'entity' },
      candidates: [],
    };
  }

  // 2) claim 优先于 问
  const claim = trimStr(inp.claim) || trimStr(inp.问);
  if (!claim) {
    return {
      ok: false,
      errorCode: 'NO_INPUT',
      error: '需要 实体 或 claim/问',
    };
  }

  // 3) askResult 必须 ok===true 且 答案 是数组
  const answers = askResult && askResult.ok === true && Array.isArray(askResult.答案) ? askResult.答案 : null;
  if (!answers) {
    return {
      ok: true,
      target: null,
      reason: 'NO_ANSWER',
      claim,
      candidates: [],
    };
  }

  // 4) 提取候选（不修改原数组/原项），再选首个非 file: 实体
  const all = [];
  for (const item of answers) {
    const c = toCandidate(item);
    if (c) all.push(c);
  }
  const top5 = all.slice(0, 5).map((c) => ({ ...c }));
  const hit = all.find((c) => !c.id.startsWith('file:'));
  if (hit) {
    return {
      ok: true,
      target: {
        id: hit.id,
        source: 'claim',
        claim,
        matchedName: hit.name || '',
      },
      candidates: top5,
    };
  }
  return {
    ok: true,
    target: null,
    reason: 'NO_ENTITY',
    claim,
    candidates: top5,
  };
}

export default resolveTarget;
