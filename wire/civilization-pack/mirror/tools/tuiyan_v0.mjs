// 推演生成器 v0 候选（2026-12-28，未验）
// 依据：32·01 认知宇宙推演模型体系（九子模型/公式）；22·01 周期表九格；13·01 九格代表
// 用法：
//   node tuiyan_v0.mjs                         → 九子模型表 + 32 体系覆盖
//   node tuiyan_v0.mjs --name 经济学            → 推演卡（坐标→子模型→可算量）
//   node tuiyan_v0.mjs --cell "复杂度×集权" --args 7,3   → 套公式算例
const CELLS = {
  '守恒×联邦': { sub: '共识协议', status: '可算', formula: '共识强度=(Σ个体压力×连接权重)/网络直径', q: '有限资源下，分布式节点如何达成一致？' },
  '守恒×集权': { sub: '约束协议', status: '可算', formula: '约束强度=规则密度×执行压力', q: '有限资源下，中央规则如何定义边界并强制执行？' },
  '守恒×星舰': { sub: '代谢协议', status: '可算', formula: '代谢率=资源输入/(固化存量×探索半径)', q: '有限资源下，系统如何持续探索未知并自我更新？' },
  '同步×联邦': { sub: '对等协议', status: '可算', formula: '对齐度=1−(Σ|个体结构−共识结构|)/(n×结构维度)', q: '分布式结构中，个体与整体如何不对等却同时成立？' },
  '同步×集权': { sub: '递归协议', status: '不可判', formula: '递归深度=f(规则数,自指次数)〔一般不可判：停机问题；受限类可判〕', q: '结构套结构时，系统何时因自指而断裂？' },
  '同步×星舰': { sub: '跃迁协议', status: '部分', formula: '相变临界：压力>结构刚度×(1+扰动)〔跃迁概率f缺〕', q: '固化结构如何突破边界，跃入新的可能性空间？' },
  '复杂度×联邦': { sub: '涌现协议', status: '部分', formula: '相变点：连接密度>θ_c〔涌现复杂度f缺〕', q: '大量简单个体通过分布式连接，何时涌现出不可归约的全局性质？' },
  '复杂度×集权': { sub: '生成协议', status: '可算', formula: '生成空间=基元数^组合深度', q: '有限基元通过固定规则，能生成多大的可能性空间？' },
  '复杂度×星舰': { sub: '创造协议', status: '部分', formula: '残差条件：维度≥3×高强度×互斥不兼容×系统维持×产出微小残差〔真创造未定义〕', q: '如何从虚空生成以前不可能存在的新结构？' },
};
const SYSTEMS = {
  '守恒×联邦': ['经济学', '政治学', '社会学', '公共资源治理'],
  '守恒×集权': ['物理学', '化学', '热力学'],
  '守恒×星舰': ['医学', '能源科学', '药学', '供应链科学'],
  '同步×联邦': ['语言学', '心理学', '人类学', '集体行为学'],
  '同步×集权': ['计算机科学', '法学', '数学', '共识机制'],
  '同步×星舰': ['管理学', '传播学', '军事学'],
  '复杂度×联邦': ['生物学', '地质学', '天文学'],
  '复杂度×集权': ['编程语言', '操作系统', '材料科学'],
  '复杂度×星舰': ['人工智能', '机器人学', '控制论', '复杂适应系统'],
};
const findCellByName = n => Object.keys(SYSTEMS).find(c => SYSTEMS[c].includes(n));
function card(c) {
  const x = CELLS[c];
  return `坐标 ${c} ｜ 子模型 ${x.sub} ｜ 状态 ${x.status} ｜ 公式 ${x.formula} ｜ 核心问题 ${x.q}`;
}
function coverage() {
  const cnt = { '可算': 0, '部分': 0, '不可判': 0 };
  for (const c of Object.keys(SYSTEMS)) cnt[CELLS[c].status] += SYSTEMS[c].length;
  const total = Object.values(SYSTEMS).reduce((s, a) => s + a.length, 0);
  console.log(`== 32 体系覆盖：可算 ${cnt['可算']}/32（${(cnt['可算']/total*100).toFixed(1)}%）｜部分 ${cnt['部分']}/32｜不可判 ${cnt['不可判']}/32 ==`);
  for (const c of Object.keys(SYSTEMS)) console.log(`  ${c}｜${CELLS[c].sub}｜${CELLS[c].status}｜${SYSTEMS[c].join('、')}`);
}
const args = process.argv.slice(2);
if (args.includes('--name')) {
  const n = args[args.indexOf('--name') + 1];
  const c = findCellByName(n);
  if (!c) { console.log(`未知体系：${n}（32 体系表内没有）`); process.exit(1); }
  console.log('== 推演卡 ==');
  console.log(`${n} → ${card(c)}`);
} else if (args.includes('--cell')) {
  const c = args[args.indexOf('--cell') + 1];
  if (!CELLS[c]) { console.log(`未知坐标：${c}`); process.exit(1); }
  console.log('== 套公式 ==');
  console.log(card(c));
  const av = (args.includes('--args') ? args[args.indexOf('--args') + 1] : '').split(',').map(Number).filter(Number.isFinite);
  if (CELLS[c].status !== '可算') { console.log('状态非可算 → 缺[未]（一般不可判/需补公式与参数）'); process.exit(0); }
  let out = null;
  if (c === '复杂度×集权' && av.length >= 2) out = Math.pow(av[0], av[1]);
  else if (c === '守恒×集权' && av.length >= 2) out = av[0] * av[1];
  else if (c === '守恒×星舰' && av.length >= 3) out = av[0] / (av[1] * av[2]);
  else if (c === '守恒×联邦' && av.length >= 3 && av.length % 2 === 1) {
    const n = (av.length - 1) / 2; let s = 0; for (let i = 0; i < n; i++) s += av[i] * av[n + i]; out = s / av[av.length - 1];
  } else if (c === '同步×联邦' && av.length >= 3) {
    const n = av[0], dim = av[1]; const a = av.slice(2, 2 + n), b = av.slice(2 + n, 2 + 2 * n);
    if (a.length === n && b.length === n) { let s = 0; for (let i = 0; i < n; i++) s += Math.abs(a[i] - b[i]); out = 1 - s / (n * dim); }
  }
  console.log(out === null ? '参数不足 → 缺[未]（按公式需更多参数）' : `结果 = ${out}`);
} else {
  console.log('== 九子模型表 ==');
  for (const c of Object.keys(CELLS)) console.log(`  ${c}｜${CELLS[c].sub}｜${CELLS[c].status}｜${CELLS[c].formula}`);
  coverage();
  console.log('提示：--name <体系> 出推演卡；--cell <坐标> --args a,b,c 套公式。');
}
