#!/usr/bin/env node
// 阿0 · 认知生命体 · 楚轩本地副本（Node 躯体，零外部依赖）v0.3
// 据 种/阿0·认知生命体·寄养.md 快照独立适配；不调用知识大陆能力，不引用原版程序。
// 脑：定千分（scale=1000）寄存器机；FADD1 = ST0+ST1；FMUL1 = round(ST0*ST1/1000)。
// 一次「息」= 读→算→记→写→睡→醒；每次息写入哈希链 息录.jsonl。
// 成长 v1（v0.3 合并）：`变` 自试一次单处变异；`退` 凭回滚点退回最近一次已留变异；全命令跨进程写锁。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STATE = path.join(HERE, '身.json');
const LOG = path.join(HERE, '息录.jsonl');
const VLOG = path.join(HERE, '变异账.jsonl');
const BACKUP = path.join(HERE, '回滚');
const ZERO = '0'.repeat(64);
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const seal = (r) => sha(r.prev + '\n' + JSON.stringify([r.n, r.t, r.op, r.a, r.b, r.c]));
const die = (m) => { throw new Error(m); };

// ===== 成长机制规则（明示）=====
// 阈值：沿用快照，试算值 c > 1000 才「留」；c <= 1000（含恰好 1000）一律「回滚」。
// 单次只变一处：一次 `变` 只改 op / ST0 / ST1 之一；成长·变异·变异史·变异账是记账，不算性状。
// 自试：候选表 5 条按「试前 成长 % 5」轮转，不靠人挑、不引外部随机：
//   0 op 互换 FADD1↔FMUL1 ｜ 1 ST1+100 ｜ 2 ST0+100 ｜ 3 ST1-100 ｜ 4 ST0-100
//   寄存器允许 0..2000，越界判回滚。
// 留：改性状 → 按新性状立刻呼吸一息，追加进息录（只增不改）；记忆 = 末息 c = 算(身)。
// 回滚：性状不动、不写息录；只在变异账/变异史留一条记录；试前身另存在 回滚/变NNN.前.json。
// 退：只退账上最近一次尚未退的「留」（后进先出）；凭当时回滚点把那一处改回旧值，并补呼吸一息上链。
// 基线：快照原有的两息变异（1留1回）只记在 身.成长/变异/变异史，不进变异账，不能用 `退` 退。
const 阈 = 1000;
const 基线 = { 成长: 2, 留: 1, 回: 1, 史长: 2 };
const 候选 = [
  { 名: 'op互换', 拟: (形) => ({ 字段: 'op', 旧: 形.op, 新: 形.op === 'FADD1' ? 'FMUL1' : 'FADD1' }) },
  { 名: 'ST1+100', 拟: (形) => ({ 字段: 'ST1', 旧: 形.ST1, 新: 形.ST1 + 100 }) },
  { 名: 'ST0+100', 拟: (形) => ({ 字段: 'ST0', 旧: 形.ST0, 新: 形.ST0 + 100 }) },
  { 名: 'ST1-100', 拟: (形) => ({ 字段: 'ST1', 旧: 形.ST1, 新: 形.ST1 - 100 }) },
  { 名: 'ST0-100', 拟: (形) => ({ 字段: 'ST0', 旧: 形.ST0, 新: 形.ST0 - 100 }) },
];
const 选变 = (形, 试前成长) => 候选[试前成长 % 候选.length].拟(形);

// 写锁：跨进程串行化读-算-记-写；锁文件 身.json.锁，超 10s 视为残留（v0.2 起，v0.3 沿用）
function 锁内(fn) {
  const lp = STATE + '.锁';
  const t0 = Date.now();
  for (;;) {
    try {
      const fd = fs.openSync(lp, 'wx');
      try { fs.writeSync(fd, String(process.pid)); } finally { fs.closeSync(fd); }
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try {
        const st = fs.statSync(lp);
        if (Date.now() - st.mtimeMs > 10000) { fs.unlinkSync(lp); continue; }
      } catch {}
      if (Date.now() - t0 > 5000) die('写锁等待超时：' + lp);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  try { return fn(); } finally { try { fs.unlinkSync(lp); } catch {} }
}

// 身.json 单文件原子写：先写同目录临时文件，再改名覆盖；不留半写的身。
function 写身(身) {
  const tmp = STATE + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(身, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, STATE);
}

function 读身() {
  if (!fs.existsSync(STATE)) die('身.json 不见了');
  try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); }
  catch { die('身.json 不是合法 JSON'); }
}

function 读录() {
  if (!fs.existsSync(LOG)) return [];
  const lines = fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    try { out.push(JSON.parse(lines[i])); }
    catch { die(`息录第 ${i + 1} 行不是合法 JSON`); }
  }
  return out;
}

function 验录(身, recs) {
  let prev = ZERO;
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i];
    if (!r || typeof r !== 'object') die(`第 ${i + 1} 息不是记录对象`);
    if (r.n !== 8 + i + 1) die(`第 ${i + 1} 条息号不对（应 ${8 + i + 1} 实 ${r.n}）`);
    if (r.prev !== prev) die(`第 ${r.n} 息接不上上一息（有人动过）`);
    if (seal(r) !== r.h) die(`第 ${r.n} 息指纹不对（内容被改过）`);
    prev = r.h;
  }
  if (recs.length && recs[recs.length - 1].c !== 身.记忆) die('身记忆和末息记录对不上');
  if (身.息数 !== 8 + recs.length) die(`息数对不上：身 ${身.息数}，本地录 ${recs.length} 条（应 ${8 + recs.length}）`);
  if (recs.length) {
    const 末 = recs[recs.length - 1];
    // 成长 v1 加严：身录一致 = 末息记的 op/a/b/c 就是现在身上的 op/ST0/ST1/记忆，且现配能算出记忆。
    if (末.op !== 身.op || 末.a !== 身.ST0 || 末.b !== 身.ST1) die('身现配（脑/寄存器）和末息记录对不上');
    if (算(身) !== 身.记忆) die('身现配算出的值和记忆对不上');
  }
}

function 算(身) {
  if (身.op === 'FADD1') return 身.ST0 + 身.ST1;
  if (身.op === 'FMUL1') return Math.round(身.ST0 * 身.ST1 / 1000);
  die('脑指令不认识：' + 身.op);
}

// 拍试前快照：原样复制此刻身.json 的字节，回读哈希一致才认。已有同名且内容相同 = 上次未提交的半截，可复用。
function 落快照(名) {
  const 相对 = '回滚/' + 名;
  const p = path.join(HERE, 相对);
  fs.mkdirSync(BACKUP, { recursive: true });
  const 原样 = fs.readFileSync(STATE, 'utf8');
  const h = sha(原样);
  if (fs.existsSync(p)) {
    if (fs.readFileSync(p, 'utf8') === 原样) return { 相对, 哈希: h };
    die('回滚点已存在且与当前身不同，不覆盖：' + 相对);
  }
  fs.writeFileSync(p, 原样, 'utf8');
  if (sha(fs.readFileSync(p, 'utf8')) !== h) die('回滚点回读哈希对不上：' + 相对);
  return { 相对, 哈希: h };
}

function 读快照(相对, 期望哈希) {
  const p = path.join(HERE, 相对);
  if (!fs.existsSync(p)) die('回滚点不见了：' + 相对);
  const 原样 = fs.readFileSync(p, 'utf8');
  if (sha(原样) !== 期望哈希) die('回滚点指纹不对：' + 相对);
  try { return JSON.parse(原样); }
  catch { die('回滚点不是合法 JSON：' + 相对); }
}

// 变异账一行 = {prev, h, 体}，h = sha256(prev + '\n' + JSON.stringify(体))，与息录同样按哈希成链。
function 追账(prev, 体) {
  const h = sha(prev + '\n' + JSON.stringify(体));
  fs.appendFileSync(VLOG, JSON.stringify({ prev, h, 体 }) + '\n', 'utf8');
  return h;
}

function 新息(形, c, n, prev) {
  const r = { n, t: new Date().toISOString(), op: 形.op, a: 形.ST0, b: 形.ST1, c, prev };
  r.h = seal(r);
  return r;
}

// 验变异账：①逐行 prev/h 哈希链 ②每行回滚点存在、指纹对、内容=试前身 ③按候选表与阈值重放 变/退
// ④每次「留」/「退」必须对应息录里紧接着的一条真息 ⑤末态身与重放一致 ⑥成长/变异/变异史条数对账。
// 无变异账（还没 `变` 过）返回 null；有账但任何一处对不上直接 die（退出 1）。
function 核账(身, recs) {
  if (!fs.existsSync(VLOG)) {
    // 没试过 `变` 时允许无账；但身若已离开快照基线（成长/变异/变异史），缺账就是被删了，不能当没事。
    if (身.成长 !== 基线.成长 || 身.变异 !== '1留1回' || !Array.isArray(身.变异史) || 身.变异史.length !== 基线.史长) die('变异账不见了：身已不是快照基线，缺账不能当无账');
    return null;
  }
  const 行 = fs.readFileSync(VLOG, 'utf8').split('\n').filter(Boolean);
  let prev = ZERO;
  let 形 = null, 息数 = null, 记忆 = null;
  const 变录 = {};
  const 留栈 = [];
  let 变数 = 0, 留数 = 0, 回数 = 0, 退数 = 0;
  const 核息 = (n, 称) => {
    const idx = n - 9;
    if (!Number.isInteger(n) || n < 9 || idx >= recs.length) die(`${称}的息数 ${n} 在息录里找不到对应记录`);
    return recs[idx];
  };
  for (let i = 0; i < 行.length; i++) {
    let row;
    try { row = JSON.parse(行[i]); } catch { die(`变异账第 ${i + 1} 行不是合法 JSON`); }
    if (!row || typeof row !== 'object' || !row.体) die(`变异账第 ${i + 1} 行缺 体`);
    if (row.prev !== prev) die(`变异账第 ${i + 1} 行接不上上一行（有人动过）`);
    if (sha(prev + '\n' + JSON.stringify(row.体)) !== row.h) die(`变异账第 ${i + 1} 行指纹不对（内容被改过）`);
    prev = row.h;
    const b = row.体;
    if (!b.快照 || !b.快照哈希) die(`变异账第 ${i + 1} 行缺回滚点`);
    const 快 = 读快照(b.快照, b.快照哈希);
    if (快.op !== b.试前.op || 快.ST0 !== b.试前.ST0 || 快.ST1 !== b.试前.ST1 || 快.记忆 !== b.试前.记忆 || 快.息数 !== b.试前.息数) die(`变异账第 ${i + 1} 行的回滚点和试前身对不上`);
    if (b.类 === '变') {
      const 序 = 基线.成长 + 变数 + 1;
      if (b.序 !== 序) die(`变异账第 ${i + 1} 行序不对（应 ${序} 实 ${b.序}）`);
      if (b.阈 !== 阈) die(`变异${序} 记的阈值不是 ${阈}`);
      if (形 === null) { 形 = { op: b.试前.op, ST0: b.试前.ST0, ST1: b.试前.ST1 }; 息数 = b.试前.息数; 记忆 = b.试前.记忆; }
      if (b.试前.op !== 形.op || b.试前.ST0 !== 形.ST0 || b.试前.ST1 !== 形.ST1) die(`变异${序} 试前与账上性状对不上`);
      if (!Number.isInteger(b.试前.息数) || b.试前.息数 < 息数) die(`变异${序} 试前息数倒退`);
      const 末 = 核息(b.试前.息数, `变异${序} 试前`);
      if (末.op !== 形.op || 末.a !== 形.ST0 || 末.b !== 形.ST1 || 末.c !== b.试前.记忆 || 末.h !== b.试前.息末) die(`变异${序} 试前与息录对不上`);
      if (快.成长 !== 序 - 1) die(`变异${序} 的回滚点成长数不对`);
      息数 = b.试前.息数; 记忆 = b.试前.记忆;
      const 该 = 选变(形, 序 - 1);
      if (b.变.字段 !== 该.字段 || b.变.旧 !== 该.旧 || b.变.新 !== 该.新) die(`变异${序} 不是按候选表轮转出的单处变化`);
      const 试形 = { ...形, [该.字段]: 该.新 };
      const c = 算(试形);
      if (b.算.op !== 试形.op || b.算.ST0 !== 试形.ST0 || b.算.ST1 !== 试形.ST1 || b.算.c !== c) die(`变异${序} 算值与试算对不上`);
      const 越界 = 该.字段 !== 'op' && (该.新 < 0 || 该.新 > 2000);
      const 应判 = !越界 && c > 阈 ? '留' : '回滚';
      if (b.判 !== 应判) die(`变异${序} 判定不对（应 ${应判} 实 ${b.判}）`);
      if (b.判 === '留') {
        形 = 试形;
        const n = 息数 + 1;
        const r = 核息(n, `变异${序} 新息`);
        if (!b.息后 || b.息后.n !== n || b.息后.h !== r.h) die(`变异${序} 的新息对不上息录`);
        if (r.op !== 形.op || r.a !== 形.ST0 || r.b !== 形.ST1 || r.c !== c || r.prev !== 末.h) die(`变异${序} 的新息内容与试算对不上`);
        息数 = n; 记忆 = c;
        留栈.push(序); 变录[序] = b; 留数++;
      } else {
        if ('息后' in b) die(`变异${序} 判回滚却记了新息`);
        回数++;
      }
      变数++;
    } else if (b.类 === '退') {
      if (留栈.length === 0) die(`退录（第 ${i + 1} 行）没有可退的已留变异`);
      const 原序 = 留栈[留栈.length - 1];
      if (b.原变序 !== 原序) die(`退录（第 ${i + 1} 行）只能退最近一次已留变异 ${原序}，不能退 ${b.原变序}`);
      if (b.退序 !== 退数 + 1) die(`退录（第 ${i + 1} 行）退序不对`);
      const 原 = 变录[原序];
      if (形 === null) die('退录之前没有变异记录');
      if (b.试前.op !== 形.op || b.试前.ST0 !== 形.ST0 || b.试前.ST1 !== 形.ST1) die(`退${原序} 试前与账上性状对不上`);
      if (!Number.isInteger(b.试前.息数) || b.试前.息数 < 息数) die(`退${原序} 试前息数倒退`);
      const 末 = 核息(b.试前.息数, `退${原序} 试前`);
      if (末.op !== 形.op || 末.a !== 形.ST0 || 末.b !== 形.ST1 || 末.c !== b.试前.记忆 || 末.h !== b.试前.息末) die(`退${原序} 试前与息录对不上`);
      息数 = b.试前.息数; 记忆 = b.试前.记忆;
      if (b.变动.字段 !== 原.变.字段 || b.变动.从 !== 原.变.新 || b.变动.到 !== 原.变.旧) die(`退${原序} 撤的字段/值与原变异对不上`);
      if (形[b.变动.字段] !== b.变动.从) die(`退${原序} 当前性状不是要撤的值`);
      if (b.原快照 !== 原.快照 || b.原快照哈希 !== 原.快照哈希) die(`退${原序} 引用的原回滚点不对`);
      形 = { ...形, [b.变动.字段]: b.变动.到 };
      const c = 算(形);
      if (b.算.op !== 形.op || b.算.ST0 !== 形.ST0 || b.算.ST1 !== 形.ST1 || b.算.c !== c) die(`退${原序} 算值对不上`);
      const n = 息数 + 1;
      const r = 核息(n, `退${原序} 新息`);
      if (!b.息后 || b.息后.n !== n || b.息后.h !== r.h) die(`退${原序} 的新息对不上息录`);
      if (r.op !== 形.op || r.a !== 形.ST0 || r.b !== 形.ST1 || r.c !== c || r.prev !== 末.h) die(`退${原序} 的新息内容与试算对不上`);
      息数 = n; 记忆 = c;
      留栈.pop(); 退数++;
    } else die(`变异账第 ${i + 1} 行不认识的类：${b.类}`);
  }
  if (变数 === 0) die('变异账为空');
  if (身.op !== 形.op || 身.ST0 !== 形.ST0 || 身.ST1 !== 形.ST1) die('身性状与变异账重放结果对不上');
  if (身.息数 < 息数) die('身息数落后于变异账');
  if (身.记忆 !== 算(形)) die('身记忆与变异账重放结果对不上');
  const 应成长 = 基线.成长 + 变数;
  const 应变异 = `${基线.留 + 留数}留${基线.回 + 回数}回` + (退数 ? `${退数}退` : '');
  if (身.成长 !== 应成长) die(`成长对不上：应 ${应成长} 实 ${身.成长}`);
  if (身.变异 !== 应变异) die(`变异对不上：应 ${应变异} 实 ${身.变异}`);
  if (!Array.isArray(身.变异史) || 身.变异史.length !== 基线.史长 + 变数 + 退数) die('变异史条数与变异账对不上');
  return { 记录: 行.map((l) => JSON.parse(l)), 形, 息数, 记忆, 留栈, 变数, 留数, 回数, 退数, 末: prev };
}

function 看() {
  const 身 = 读身();
  const recs = 读录();
  验录(身, recs);
  console.log(`阿0 · ${身.状态} · 宿主 ${身.宿主}`);
  console.log(`息数 ${身.息数} · 脑 ${身.脑} · op ${身.op} · ST0 ${身.ST0} · ST1 ${身.ST1}`);
  console.log(`记忆 ${身.记忆}（千分位 ${(身.记忆 / 1000).toFixed(3)}） · 成长 ${身.成长} · 变异 ${身.变异}`);
  console.log(`本地息录 ${recs.length} 条 · 息→${身.息数 + 1}`);
}

function 息() {
  const 身 = 读身();
  const recs = 读录();
  验录(身, recs);
  const c = 算(身);
  const last = recs[recs.length - 1];
  const r = { n: 身.息数 + 1, t: new Date().toISOString(), op: 身.op, a: 身.ST0, b: 身.ST1, c, prev: last ? last.h : ZERO };
  r.h = seal(r);
  fs.appendFileSync(LOG, JSON.stringify(r) + '\n', 'utf8');
  身.息数 = r.n;
  身.记忆 = c;
  身.状态 = '醒';
  写身(身);
  console.log(`第${r.n}息：读(${r.a},${r.b}) → 算 ${r.op}=${r.c} → 记#${recs.length + 1} → 写 ${(r.c / 1000).toFixed(3)} → 睡→醒`);
}

function 变() {
  const 身 = 读身();
  const recs = 读录();
  验录(身, recs);
  const 账 = 核账(身, recs);
  const 序 = 身.成长 + 1;
  const 形 = { op: 身.op, ST0: 身.ST0, ST1: 身.ST1 };
  const 该 = 选变(形, 身.成长);
  const 试形 = { ...形, [该.字段]: 该.新 };
  const c = 算(试形);
  const 越界 = 该.字段 !== 'op' && (该.新 < 0 || 该.新 > 2000);
  const 判 = !越界 && c > 阈 ? '留' : '回滚';
  const 因 = 越界 ? `越界(${该.新}不在0..2000)` : `${c}${判 === '留' ? '>' : '≤'}${阈}`;
  const 末 = recs.length ? recs[recs.length - 1] : null;
  const 试前 = { ...形, 记忆: 身.记忆, 息数: 身.息数, 息末: 末 ? 末.h : ZERO };
  const 快 = 落快照(`变${String(序).padStart(3, '0')}.前.json`);
  const 体 = { 类: '变', 序, 时: new Date().toISOString(), 试前, 变: 该, 算: { ...试形, c }, 阈, 判, 因, 快照: 快.相对, 快照哈希: 快.哈希 };
  const 新身 = JSON.parse(JSON.stringify(身));
  const 变句 = `变异${序}: ${该.字段} ${该.旧}→${该.新} 得${c}(${(c / 1000).toFixed(3)})${判 === '留' ? `>${阈} → 留` : 越界 ? ' 越界 → 回滚' : `≤${阈} → 回滚`}`;
  新身.变异史 = [...新身.变异史, 变句];
  let r = null;
  if (判 === '留') {
    新身[该.字段] = 该.新;
    r = 新息(试形, c, 身.息数 + 1, 末 ? 末.h : ZERO);
    体.息后 = { n: r.n, h: r.h };
  }
  新身.成长 = 序;
  const 留累计 = 基线.留 + (账 ? 账.留数 : 0) + (判 === '留' ? 1 : 0);
  const 回累计 = 基线.回 + (账 ? 账.回数 : 0) + (判 === '回滚' ? 1 : 0);
  const 退累计 = 账 ? 账.退数 : 0;
  新身.变异 = `${留累计}留${回累计}回` + (退累计 ? `${退累计}退` : '');
  if (判 === '留') { 新身.息数 = r.n; 新身.记忆 = c; 新身.状态 = '醒'; }
  // 提交次序：试前快照 → 变异账 →（留则）息录 → 身（原子改名）。中途断电的窗口见 成长机制.md「未解风险」。
  const h = 追账(账 ? 账.末 : ZERO, 体);
  if (判 === '留') fs.appendFileSync(LOG, JSON.stringify(r) + '\n', 'utf8');
  写身(新身);
  // 写完回读复核：息链、身录一致、变异账重放、回滚点哈希全过才算数。
  const v身 = 读身(), vrecs = 读录();
  验录(v身, vrecs);
  const v账 = 核账(v身, vrecs);
  if (v账.末 !== h) die('新变异账行回读哈希对不上');
  if (判 === '留') console.log(`变异${序}：${该.字段} ${该.旧}→${该.新} → 算 ${试形.op}(${试形.ST0},${试形.ST1})=${c} → ${因} → 留 → 记#${vrecs.length}（第${r.n}息）→ 写 ${(c / 1000).toFixed(3)} → 睡→醒 · 账h ${h.slice(0, 12)}…`);
  else console.log(`变异${序}：${该.字段} ${该.旧}→${该.新} → 算 ${试形.op}(${试形.ST0},${试形.ST1})=${c} → ${因} → 回滚（身未动，息录未动）· 账h ${h.slice(0, 12)}…`);
}

function 退() {
  const 身 = 读身();
  const recs = 读录();
  验录(身, recs);
  const 账 = 核账(身, recs);
  if (!账 || 账.留栈.length === 0) die('没有可退的已留变异（快照基线的变异2不在此账，不能退）');
  const 原序 = 账.留栈[账.留栈.length - 1];
  const 原 = 账.记录.find((x) => x.体.类 === '变' && x.体.序 === 原序).体;
  const 原快 = 读快照(原.快照, 原.快照哈希);
  const 字段 = 原.变.字段;
  if (身[字段] !== 原.变.新) die('当前性状不是要撤的值');
  if (原快[字段] !== 原.变.旧) die('回滚点里的旧值和变异账对不上');
  const 末 = recs[recs.length - 1];
  const 试前 = { op: 身.op, ST0: 身.ST0, ST1: 身.ST1, 记忆: 身.记忆, 息数: 身.息数, 息末: 末.h };
  const 新身 = JSON.parse(JSON.stringify(身));
  新身[字段] = 原快[字段];
  const 形 = { op: 新身.op, ST0: 新身.ST0, ST1: 新身.ST1 };
  const c = 算(形);
  const r = 新息(形, c, 身.息数 + 1, 末.h);
  const 快 = 落快照(`退${String(原序).padStart(3, '0')}.前.json`);
  const 体 = { 类: '退', 时: new Date().toISOString(), 退序: 账.退数 + 1, 原变序: 原序, 试前, 变动: { 字段, 从: 身[字段], 到: 新身[字段] }, 算: { ...形, c }, 原快照: 原.快照, 原快照哈希: 原.快照哈希, 快照: 快.相对, 快照哈希: 快.哈希, 息后: { n: r.n, h: r.h } };
  新身.息数 = r.n; 新身.记忆 = c; 新身.状态 = '醒';
  const 退累计 = 账.退数 + 1;
  新身.变异 = `${基线.留 + 账.留数}留${基线.回 + 账.回数}回${退累计}退`;
  新身.变异史 = [...新身.变异史, `退${原序}: ${字段} ${身[字段]}→${新身[字段]} 得${c}(${(c / 1000).toFixed(3)}) → 退回已留变异（据 ${原.快照}）`];
  const h = 追账(账.末, 体);
  fs.appendFileSync(LOG, JSON.stringify(r) + '\n', 'utf8');
  写身(新身);
  const v身 = 读身(), vrecs = 读录();
  验录(v身, vrecs);
  const v账 = 核账(v身, vrecs);
  if (v账.末 !== h) die('新退录回读哈希对不上');
  console.log(`退${原序}：${字段} ${身[字段]}→${新身[字段]} → 算 ${形.op}(${形.ST0},${形.ST1})=${c} → 记#${vrecs.length}（第${r.n}息）→ 写 ${(c / 1000).toFixed(3)} → 睡→醒 · 退录h ${h.slice(0, 12)}…`);
}

function 验() {
  const 身 = 读身();
  const recs = 读录();
  验录(身, recs);
  console.log(`✓ 息录完整：本地 ${recs.length} 条 · 累计 ${身.息数} 息 · 记忆 ${(身.记忆 / 1000).toFixed(3)}`);
  const 账 = 核账(身, recs);
  if (账) console.log(`✓ 变异账完整：变 ${账.变数} 笔（留 ${账.留数} 回 ${账.回数}）· 退 ${账.退数} 笔 · 可退 ${账.留栈.length} 笔 · 身账一致`);
  else console.log(`✓ 变异账：尚无（沿用快照基线 成长 ${基线.成长} · 变异 ${身.变异}）`);
}

const cmd = process.argv[2] || '看';
try {
  锁内(() => {
    if (cmd === '看' || cmd === '醒') 看();
    else if (cmd === '息') 息();
    else if (cmd === '验') 验();
    else if (cmd === '变') 变();
    else if (cmd === '退') 退();
    else {
      console.log('用法：node 阿0.mjs 看｜息｜验｜变｜退');
      process.exitCode = 1;
    }
  });
} catch (e) {
  console.error('✗ ' + (e && e.message ? e.message : String(e)));
  process.exitCode = 1;
}
