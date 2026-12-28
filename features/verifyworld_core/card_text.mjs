// 验世界 · M3 判据卡文本（纯函数，给 AI 读的 8 行摘要；主回执仍是 JSON）
// formatVerifyCard(card) -> string（固定 ≤8 行，一行一项，不修改入参，不抛异常）
// 输入 card 形状（M1 输出）：
//   { target:{id,source,...}|null, verdict:'证成'|'只有一方'|'无从判起'|'有争议',
//     evidence:{ 用例, 验证:{次数,mask,争议}, 依据:{甲,乙,丙}, 出处, 入链, 等级, 身份, 跨人配对 },
//     gaps:[], nextActions:[], anchors:{entity,sources,candidates} }
// 规则：
//   - 只输出 8 行：判决 / 对象+来源 / 证据摘要 / 身份等级跨人配对 / 缺口 / 下一步前3 / 依据址 / 边界。
//   - 判决只认四值；缺失或未知按「无从判起」；摘要层不改判，证成/只有一方/有争议由上游判据给出，gaps 只表示待补强项。
//   - 任何缺失/空值写「无记录」或「无/0」；对象安全展开，绝不出现 undefined/NaN/[object Object]；所有值压成单行。
//   - 只读摘要：只报证据充分度，不判真假；不写世界、不产生新证据。

const VERDICTS = new Set(['证成', '只有一方', '无从判起', '有争议']);

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function oneLine(s) {
  return String(s).replace(/\s+/g, ' ').trim();
}

function isMissing(v) {
  return v === null || v === undefined;
}

// 安全字符串化：number 有限才显示；boolean 显示 true/false；数组用「、」；对象展开为 k=v；绝不 [object Object]/undefined/NaN
function safeStr(v, fallback = '无记录') {
  if (isMissing(v)) return fallback;
  const t = typeof v;
  if (t === 'string') {
    const s = oneLine(v);
    return s || fallback;
  }
  if (t === 'number') {
    return Number.isFinite(v) ? String(v) : fallback;
  }
  if (t === 'boolean') return v ? 'true' : 'false';
  if (t === 'bigint') return String(v);
  if (Array.isArray(v)) {
    const parts = v.map((x) => safeStr(x, '')).filter((s) => s !== '');
    return parts.length ? oneLine(parts.join('、')) : fallback;
  }
  if (isObj(v)) {
    const parts = [];
    for (const [k, x] of Object.entries(v)) {
      if (isMissing(x)) continue;
      const s = safeStr(x, '');
      if (s !== '') parts.push(`${oneLine(k)}=${s}`);
    }
    return parts.length ? oneLine(parts.join(' ')) : fallback;
  }
  return fallback;
}

function firstDefined(obj, keys) {
  if (!isObj(obj)) return undefined;
  for (const k of keys) {
    if (Object.prototype.hasOwnProperty.call(obj, k) && !isMissing(obj[k])) return obj[k];
  }
  return undefined;
}

function listOf(v) {
  if (isMissing(v)) return [];
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') return v.trim() ? [v] : [];
  return [v];
}

function itemText(v, keys = []) {
  if (isMissing(v)) return '';
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
    return safeStr(v, '');
  }
  if (isObj(v)) {
    const picked = firstDefined(v, keys);
    if (!isMissing(picked)) {
      const s = safeStr(picked, '');
      if (s !== '') return s;
    }
    return safeStr(v, '');
  }
  return safeStr(v, '');
}

function summarizeCases(v) {
  if (isMissing(v)) return '无记录';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return '无记录';
    return v > 0 ? `有(${v}条)` : '无';
  }
  if (typeof v === 'boolean') return v ? '有' : '无';
  if (typeof v === 'string') return oneLine(v) || '无记录';
  if (Array.isArray(v)) return v.length > 0 ? `有(${v.length}条)` : '无';
  if (isObj(v)) {
    const hasFlag = firstDefined(v, ['有', 'has', '有无', 'present']);
    const pass = firstDefined(v, ['对', '一致', '通过', '正确', 'pass', 'passed', '用例数', '总数', 'n', 'count', 'total']);
    const fail = firstDefined(v, ['反例', '反例数', 'fail', 'failed', '失败', '反例位']);
    const side = firstDefined(v, ['有旁证', '旁证', '旁证位', '旁证true']);
    const src = firstDefined(v, ['来源', 'source']);
    let has;
    if (typeof hasFlag === 'boolean') has = hasFlag;
    else if (typeof hasFlag === 'string') has = !/^(无|无用例|无记录|缺|0|false)$/i.test(hasFlag.trim());
    else if (Array.isArray(hasFlag)) has = hasFlag.length > 0;
    if (isMissing(has)) {
      const p = typeof pass === 'number' && Number.isFinite(pass) ? pass : (typeof pass === 'string' && pass.trim() !== '' && Number.isFinite(Number(pass)) ? Number(pass) : null);
      const f = typeof fail === 'number' && Number.isFinite(fail) ? fail : (typeof fail === 'string' && fail.trim() !== '' && Number.isFinite(Number(fail)) ? Number(fail) : null);
      if (p !== null || f !== null) has = (p ?? 0) > 0 || (f ?? 0) > 0;
      else if (typeof side === 'boolean') has = side;
      else has = true;
    }
    const parts = [has ? '有' : '无'];
    if (!isMissing(pass)) parts.push(`对=${safeStr(pass, '无记录')}`);
    if (!isMissing(fail)) parts.push(`反例=${safeStr(fail, '无记录')}`);
    if (!isMissing(side)) parts.push(`有旁证=${safeStr(side, '无记录')}`);
    if (!isMissing(src)) parts.push(`来源=${safeStr(src, '无记录')}`);
    if (parts.length === 1) {
      const extra = [];
      for (const [k, x] of Object.entries(v)) {
        if (isMissing(x) || ['有', 'has', '有无', 'present'].includes(k)) continue;
        const s = safeStr(x, '');
        if (s !== '') extra.push(`${oneLine(k)}=${s}`);
      }
      if (extra.length) parts.push(oneLine(extra.join(' ')));
    }
    return oneLine(parts.join(' '));
  }
  return safeStr(v, '无记录');
}

function summarizeVerification(v) {
  if (isMissing(v)) return '次数=无记录 mask=无记录 争议=无记录';
  if (typeof v === 'number') return `次数=${safeStr(v)} mask=无记录 争议=无记录`;
  if (Array.isArray(v)) return `次数=${v.length} mask=无记录 争议=无记录`;
  if (isObj(v)) {
    const n = firstDefined(v, ['次数', '验证次数', 'n', 'count', 'total']);
    const mask = firstDefined(v, ['mask', '位图', 'mask位']);
    const d = firstDefined(v, ['争议', '争议数', 'd', 'dispute', 'disputes']);
    const bits = isObj(v['位']) ? v['位'] : null;
    const hasBit = (key, bit) => bits ? (bits[key] === true ? '有' : '无') : (typeof mask === 'number' && Number.isFinite(mask) ? ((mask & bit) ? '有' : '无') : '无记录');
    return `次数=${safeStr(n)} 复算=${hasBit('复算', 1)} 反例=${hasBit('反例', 2)} 对账=${hasBit('对账', 4)} 独立=${hasBit('独立来源', 8)} 跨人=${hasBit('跨人配对', 16)} 争议=${safeStr(d)}`;
  }
  return `次数=${safeStr(v)} mask=无记录 争议=无记录`;
}

function summarizeBasis(v) {
  if (isObj(v)) {
    const a = firstDefined(v, ['甲', 'a']);
    const b = firstDefined(v, ['乙', 'b']);
    const c = firstDefined(v, ['丙', 'c']);
    return `实测=${safeStr(a)} 明文=${safeStr(b)} 推断=${safeStr(c)}`;
  }
  if (isMissing(v)) return '实测=无记录 明文=无记录 推断=无记录';
  return `实测/明文/推断=${safeStr(v)}`;
}

function summarizeCount(v) {
  if (isMissing(v)) return '无记录';
  if (Array.isArray(v)) return String(v.length);
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '无记录';
  if (typeof v === 'string') return oneLine(v) || '无记录';
  if (isObj(v)) {
    const n = firstDefined(v, ['数量', '数', 'count', 'n', 'total', '总数']);
    if (!isMissing(n)) return safeStr(n);
    const keys = Object.keys(v).filter((k) => !isMissing(v[k]));
    return keys.length > 0 ? `${keys.length}项` : '0';
  }
  return safeStr(v, '无记录');
}

function anchorText(v) {
  return itemText(v, ['source', 'anchor', 'ref', 'url', 'path', 'file', 'entity', 'id', 'tag', 'title', '来源', '依据', '出处', '址', '链']);
}

function firstSource(card, anchors, targetId) {
  const pools = [];
  if (anchors && Array.isArray(anchors.sources)) pools.push(anchors.sources);
  else if (anchors && !isMissing(anchors.sources)) pools.push([anchors.sources]);
  if (Array.isArray(card.sources)) pools.push(card.sources);
  else if (!isMissing(card.sources)) pools.push([card.sources]);
  if (Array.isArray(card.anchors)) pools.push(card.anchors);
  if (Array.isArray(card.依据址)) pools.push(card.依据址);
  else if (!isMissing(card.依据址)) pools.push([card.依据址]);
  for (const pool of pools) {
    for (const item of pool) {
      const s = anchorText(item);
      if (s !== '') return s;
    }
  }
  if (anchors && !isMissing(anchors.entity)) {
    const s = safeStr(anchors.entity, '');
    if (s !== '') return s;
  }
  if (!isMissing(card.entity)) {
    const s = safeStr(card.entity, '');
    if (s !== '') return s;
  }
  return targetId !== '无记录' ? targetId : '无记录';
}

function resolveVerdict(card) {
  const raw = typeof card.verdict === 'string' ? oneLine(card.verdict) : '';
  // 判决只能由上游判据（sf_verdict 口径 + buildVerifyCard）给出；摘要层不改判。
  // sf_verdict 的「缺」是下一步补强清单（如缺甲级链/入链0），不等于判决无效；不得因 gaps 非空把证成降级。
  return VERDICTS.has(raw) ? raw : '无从判起';
}

export function formatVerifyCard(card) {
  const c = isObj(card) ? card : {};
  const evidence = isObj(c.evidence) ? c.evidence : {};
  const anchors = isObj(c.anchors) ? c.anchors : {};

  const gapItems = listOf(c.gaps).map((x) => itemText(x, ['gap', 'text', 'message', 'desc', 'description', 'reason', 'code', 'name', 'title'])).filter((s) => s !== '');
  const gapsText = gapItems.length > 0 ? gapItems.join('；') : '无';

  const target = c.target;
  let targetId = '无记录';
  let targetSource = '无记录';
  if (isObj(target)) {
    targetId = safeStr(firstDefined(target, ['id', 'entityId', 'name']), '无记录');
    let src = firstDefined(target, ['source', '来源', '出处', 'path', 'file']);
    if ((isMissing(src) || (typeof src === 'string' && src.trim() === '')) && !isMissing(target.claim)) src = 'claim';
    targetSource = safeStr(src, '无记录');
    const matchedName = firstDefined(target, ['matchedName', 'matched', 'title']);
    if (!isMissing(matchedName)) {
      const mn = safeStr(matchedName, '').slice(0, 40);
      if (mn) targetSource += '｜匹配=' + mn;
    }
    if (Array.isArray(c.claimCandidates) && c.claimCandidates.length) targetSource += '｜候选=' + c.claimCandidates.length + '条';
  } else if (typeof target === 'string' && target.trim() !== '') {
    targetId = oneLine(target);
    targetSource = safeStr(firstDefined(c, ['source', '来源']), '无记录');
  } else {
    targetSource = safeStr(firstDefined(c, ['source', '来源']), '无记录');
  }

  const candidatePool = Array.isArray(c.claimCandidates) ? c.claimCandidates : (Array.isArray(anchors.candidates) ? anchors.candidates : []);
  if (candidatePool.length) {
    const shown = candidatePool.slice(0, 3).map((x) => {
      if (!isObj(x)) return safeStr(x, '');
      const cid = safeStr(firstDefined(x, ['id', 'entityId', 'name']), '');
      const cov = firstDefined(x, ['coverage', 'cov', 'score']);
      return cid ? cid + (cov === undefined ? '' : '(' + safeStr(cov, '') + ')') : '';
    }).filter((s) => s !== '');
    if (shown.length) targetSource += '｜候选前3=' + shown.join('、');
  }

  const verdictText = resolveVerdict(c);

  const caseText = summarizeCases(firstDefined(evidence, ['用例', 'cases']));
  const verifyText = summarizeVerification(firstDefined(evidence, ['验证', 'verification', 'standing']));
  const basisText = summarizeBasis(firstDefined(evidence, ['依据', 'basis']));
  const sourceCount = summarizeCount(firstDefined(evidence, ['出处', 'sources', '出处数']));
  const inLinks = summarizeCount(firstDefined(evidence, ['入链', 'inLinks', '入链数']));

  const identity = safeStr(firstDefined(evidence, ['身份', 'identity']), '无记录');
  const level = safeStr(firstDefined(evidence, ['等级', 'level', '验级']), '无记录');
  const crossRaw = firstDefined(evidence, ['跨人配对', 'crossPerson', 'cross']);
  const cross = isMissing(crossRaw) ? '无记录' : (crossRaw === true ? '有' : crossRaw === false ? '无' : safeStr(crossRaw, '无记录'));
  const proveObj = isObj(c.prove) ? c.prove : null;
  const proveText = proveObj
    ? (proveObj.ok === true
      ? `复跑=${safeStr(proveObj.一致, '?')}/${safeStr(proveObj.对, '?')} 反例=${safeStr(proveObj.反例数, '?')}${proveObj.有旁证 === true ? ' 有旁证' : ''}`
      : `复跑失败=${safeStr(proveObj.error, '未知')}`)
    : '';
  const calObj = isObj(c.calibration) ? c.calibration : null;
  const calText = calObj
    ? (calObj.ok === false ? '把握校准=失败'
      : Number(calObj.样本数) > 0
        ? `把握校准=样本${safeStr(calObj.样本数, '?')} 偏差${safeStr(calObj.偏差百分点, '?')}pp Brier${safeStr(calObj.Brier, '?')}`
        : '把握校准=缺[未](样本0)')
    : '';
  const provObj = isObj(c.provenance) ? c.provenance : null;
  const provText = provObj
    ? (provObj.ok === false ? '来源普查=失败' : `来源普查=有旁证${safeStr(provObj.有旁证, '?')} 孤证${safeStr(provObj.孤证, '?')}`)
    : '';
  const councilObj = isObj(c.council) ? c.council : null;
  const councilOut = councilObj && isObj(councilObj.输出) ? councilObj.输出 : null;
  const councilText = councilObj
    ? (councilObj.ok === true && councilOut
      ? `合议=${safeStr(councilOut.裁决, '?')}(S=${safeStr(councilOut.加权净分S, '?')} B=${safeStr(councilOut.平衡度B, '?')})`
      : '合议=失败')
    : '';

  const actions = listOf(c.nextActions).map((x) => itemText(x, ['action', 'text', 'label', 'description', 'desc', 'name', 'title', 'type'])).filter((s) => s !== '');
  const nextText = actions.length > 0 ? actions.slice(0, 3).join('；') : '无';

  const sourceText = firstSource(c, anchors, targetId);
  const regObj = isObj(c.evidenceRegistry) ? c.evidenceRegistry : null;
  const regText = regObj && regObj.ok === true
    ? `证据源注册：v${safeStr(regObj.version, '?')}｜用=${(Array.isArray(regObj.used) && regObj.used.length ? regObj.used : ['无']).join('/')}｜未用=${(Array.isArray(regObj.unusedActive) && regObj.unusedActive.length ? regObj.unusedActive.slice(0, 4) : ['无']).join('/')}`
    : '';
  const noTarget = targetId === '无记录';
  let qualifier = '';
  if (noTarget) {
    qualifier = '未选靶，不判；不是证据不足，是没定位到可验对象';
  } else if (verdictText === '证成') {
    qualifier = (level === '已结算' || level === '交叉已验' || cross === '有')
      ? '证据够且已有独立/交叉复核记录，可引用'
      : '证据够但未独立复核，可引用参考；要冻结先补异法/第二方';
  } else if (verdictText === '只有一方') qualifier = '证据不够证成，只作参考';
  else if (verdictText === '有争议') qualifier = '有未解争议，先处理再引用';
  else qualifier = '证据不足，先补证';

  const lines = [
    noTarget ? `判决：未找到可验实体（未选靶，不判）｜不是证据不足，是没定位到可验对象` : `判决：${verdictText}${qualifier ? '｜' + qualifier : ''}`,
    `对象：${targetId}｜来源：${targetSource}`,
    `证据：用例=${caseText}${proveText ? '｜程序' + proveText : ''}｜验证[${verifyText}]｜链[${basisText}]｜出处=${sourceCount}｜入链=${inLinks}${calText ? '｜' + calText : ''}${provText ? '｜' + provText : ''}${councilText ? '｜' + councilText : ''}`,
    `验证身份/等级/跨人配对：验证身份(弱=验证账只证短名/旧会话，非知识质量)=${identity}｜等级=${level}｜跨人配对=${cross}`,
    `缺口：${gapsText}`,
    `下一步（前3）：${nextText}`,
    `依据址：${sourceText}`,
    ...(regText ? [regText] : []),
    `边界：只读；只报证据充分度，不判真假`,
  ];
  return lines.map(oneLine).join('\n');
}
