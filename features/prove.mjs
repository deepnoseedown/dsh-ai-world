// 子功能：证明机（sf_证明）——把「判据」跑成反例，而不是等它骗过闸。
//
// 为什么要有：现有程序只交付「一个值」。这一类交付「无反例」，且必须给出可复算的原始数据。
// 公理·初代四十九条 第 18 段「证伪比断言贵」——证明机的全部价值就是把证伪成本压到一次运行。
// 反过来它也守那条界：只报计数不报反例，等于又造一条便宜断言，所以反例逐条列。
//
// 契约：只读世界、不写实体。向量与应得由调用方给（不猜判据——判据形式化是另一件事）。
// 执行：把输入 set 进 reg0..#inputs，文件正文照跑，末尾 append get 取 reg8.. 出参，
//       从 stdout 尾部取数字比对。行序即证据。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { 读用例, 有旁证吗 } from './caseload.mjs'

export const needs = ['moduleUrl', 'defaultDir']

export function createFeature(host) {
  // 【2026-12-16 工位7】增量清单：原 execute 的 L47..L80 原样搬出，逻辑未改一行。
  const 增量清单 = async (a, dir) => {
    const { readdirSync, readFileSync: rfs } = await import('node:fs')
    const 缓存路径 = join(dir, '_tmp', 'prove-cache.json')
    let 缓存 = {}
    try { 缓存 = JSON.parse(rfs(缓存路径, 'utf8')) || {} } catch (error) { 缓存 = {} }
    const 自证 = (() => {
      try { const j = JSON.parse(rfs(join(dir, '_自证记录.json'), 'utf8')) || {}; return (j && typeof j === 'object') ? j : {} } catch (error) { return {} }
    })()
    const 记过 = (n) => !!缓存[n] || !!自证[n]
    const 变更 = [], 未证 = [], 只自证 = []
    const 全 = readdirSync(join(dir, 'progs')).filter((f) => f.endsWith('.wu'))
    for (const f of 全) {
      const 名0 = f.replace(/\.wu$/, '')
      const 文 = rfs(join(dir, 'progs', f), 'utf8')
      const h = (() => { let x = 0x811c9dc5; for (const ch of 文) { x ^= ch.codePointAt(0); x = Math.imul(x, 0x01000193) >>> 0 } return x.toString(16).padStart(8, '0') })()
      const 有证 = 记过(名0)
      if (!有证) { if (/^#\s*用例\s*[:：]/mi.test(文)) 未证.push(名0 + '@' + h); continue }
      if (自证[名0] && !(名0 in 缓存)) { 只自证.push({ 程序: 名0, 新: h }); continue }
      // 【2026-12-20 工位7·lead16】增量必须真的比 hash：缓存记的是「证过那一刻的 body hash」，
      //   与当前程序 hash 不同＝改过未重证（此前只判存在、变更恒 0）。
      const 旧h = 缓存[名0]
      if (typeof 旧h === 'string' && 旧h !== h) 变更.push({ 程序: 名0, 旧: 旧h, 新: h })
    }
    return {
      ok: true, dir, 模式: '增量',
      程序数: 全.length, 改过未重证: 变更.length, 从未证过: 未证.length,
      ...(只自证.length ? { 只记自证本: 只自证.slice(0, 20), 只自证本数: 只自证.length } : {}),
      该跑: [...变更.map((x) => x.程序), ...未证.map((x) => x.split('@')[0])].slice(0, 30),
      明细: 变更.slice(0, 20),
      口径: '只报清单，不跑。缓存只记「证过那一刻的 body hash」；没证过的不进缓存。跑的时机由人定。只记自证本＝有自证本子记录、但缓存里没有旧 hash，无从判「改过」，单列不混入 改过未重证。',
    }
  }

  // 【2026-12-16 工位7】把「跑一条程序」抽成 createFeature 内的独立函数，与 tools 平级。
  //   原因（实测吃到的）：对象字面量里的 execute 方法**没法按名字调自己**——
  //   `execute(...)` 报 is not defined，`this.tools` 也拿不到兄弟方法。
  //   只有提到 createFeature 作用域，单条与批量才能共用同一份实现（两份必漂）。
  //   本函数体是原 execute 的 L42..L181 原样搬下来，未改一行逻辑。
  const 跑一条 = async (a) => {
    const dir = String(a.dir || '').trim() || host.defaultDir()
    if (!dir) return { ok: false, error: '没有世界目录（传 dir）' }
    const 名 = String(a['程序'] || '').replace(/\.wu$/, '').trim()
    if (!名) return { ok: false, error: '缺 程序' }
    let 用例 = Array.isArray(a['用例']) ? a['用例'] : []
    const 容差 = Number(a['容差']) > 0 ? Number(a['容差']) : 0.001
    const 路径 = join(dir, 'progs', 名 + '.wu')
    let 正文 = ''
    try { 正文 = readFileSync(路径, 'utf8') } catch (error) {
      return { ok: false, error: '读不到程序：' + 路径 }
    }
    let 去BOM = false
    if (正文.charCodeAt(0) === 0xFEFF) { 正文 = 正文.slice(1); 去BOM = true }
    // 【2026-12-16 工位7·用例外部化】用例改由 cases/<名>.cases 提供；程序内的 `# 用例:` 只作回退。
    //   理由：吾语有 `写文件`，程序能改自己的源文件；用例与程序同文件 = 判据与实现同源 = 自证。
    //   共用读取器在 features/caseload.mjs，三处（prove/ablate/provenance）同一份口径。
    const 载 = 读用例(dir, 名)
    const 内源 = 载.内源
    if (!用例.length && 载.用例.length) 用例 = 载.用例
    if (!用例.length) return { ok: false, error: '缺 用例（[{入:[…],应得:[…]}]；或建 cases/' + 名 + '.cases，行如 `1,2 => 3`）' }
    const 用例位置 = 载.位置
    // 【2026-12-16 工位7·E来源】用例来源：值四选一（人工算·另一实现·从check反推·机器生成）。
    //   判据来自子代理 chat 与前助手 R150985 共同认下的一条：用例没有第三方来源 = 孤证，
    //   sf_prove 只能说不相等，分不出「程序错」还是「用例错」。这个字段不生成判据，只记它从哪来。
    //   没写 → 标「未标」，并**降级为只有一方**：一致也不算证成。
    const 来源 = 载.源
    // 内源用例即使标了来源也不算旁证——判据与程序同文件，随时可被程序改掉。
    const 有旁证 = 有旁证吗(载)
    const mOut = /^#\s*out\s*[:：]\s*(\d+)/mi.exec(正文)
    const 显式 = Math.trunc(Number(a['出数'])) || 0
    const 出数 = mOut ? Number(mOut[1]) : 显式
    if (!出数) {
      return { ok: false, 程序: 名, error: '程序没有 `# out:`，出参个数未知——请显式传 出数:N（不按应得长度猜）' }
    }
    const 行 = 正文.split(/\r?\n/)
    let 插 = 0
    for (let i = 0; i < 行.length; i++) if (/^\s*import\s+/.test(行[i])) 插 = i + 1
    if (!插) { for (let i = 0; i < 行.length; i++) if (/晶:时/.test(行[i])) { 插 = i + 1; break } }
    const { wuRun } = await import(new URL('../wu-runtime.mjs', import.meta.url).href)
    const 结果 = []
    for (const c of 用例) {
      const 入 = Array.isArray(c['入']) ? c['入'] : (Array.isArray(c) ? c : [])
      const 应得 = Array.isArray(c['应得']) ? c['应得'] : []
      const sets = 入.map((v, i) => '系统:math(set, ' + i + ', ' + Number(v) + ') then')
      const gets = Array.from({ length: 出数 }, (_, k) => '系统:math(get, ' + (8 + k) + ') then')
      // 宿主注入 seq 初态（用例.初态:[{seq,idx,val}]）：模拟上一调用留下的状态，测跨调用读回
      const 初态行 = (Array.isArray(c['初态']) ? c['初态'] : [])
        .filter((x) => x && Number.isFinite(Number(x.seq)) && Number.isFinite(Number(x.idx)) && Number.isFinite(Number(x.val)))
        .map((x) => '系统:seqput(' + Number(x.idx) + ', ' + Number(x.seq) + ', ' + Number(x.val) + ') then')
      const 源 = [行.slice(0, 插).join('\n'), ...sets, ...初态行, ...行.slice(插), ...gets].join('\n')
      let r
      try { r = await wuRun({ source: 源, mode: 'only', root: String(a.root || 'D:\\bianyiqi') }) } catch (error) {
        r = { ok: false, error: (error && error.message) || String(error) }
      }
      const 跑挂 = !r || r.ok === false
      const 文本 = String((r && (r.out || r.stdout)) || '')
      // 【2026-12-16 解释器0·E882276】原来只做 数.slice(-出数)，把 stdout 末尾 N 个数字当出参。
      //   但程序若用 sys:result 取结果，结果落在 [RESULT] 行、**不落 reg8**，本工具在末尾追加的
      //   get(8..8+N) 就打出 0.000 ⟹ 末尾 N 个数字全是 0，这类程序一律被判 0（实测复现：应得 11,42 实得 0,0）。
      //   改：先认 [RESULT] 行（这是程序自己声明的出参，最可信）；[RESULT] 不够 出数 时才退回末尾数字。
      const 结果行 = [...文本.matchAll(/\[RESULT\]\s*(-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)/g)].map((m) => Number(m[1]))
      const 数 = 跑挂 ? [] : (文本.match(/-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?/g) || []).map(Number)
      const 实得 = 跑挂
        ? []
        : (结果行.length >= 出数 ? 结果行.slice(-出数) : 数.slice(-出数))
      const 取到 = 实得.length === 出数
      const 一致 = 取到 && 应得.length === 实得.length && 应得.every((v, i) => Math.abs(Number(v) - Number(实得[i])) <= 容差)
      结果.push({
        ...(c['名'] ? { 名: String(c['名']) } : {}),
        ...(Array.isArray(c['初态']) && c['初态'].length ? { 初态: c['初态'] } : {}),
        入, 应得, 实得, 一致,
        ...(一致 ? {} : {
          反例: true,
          ...(跑挂 ? { 执行错: String(r.error || '运行失败'), 未取到出参: true } : {}),
          ...(!跑挂 && !取到 ? { 未取到出参: true, 说明: 'stdout 里的数字不足 ' + 出数 + ' 个，出参未落到 reg8..' } : {}),
        }),
      })
    }
    const 反例 = 结果.filter((x) => !x.一致)
    if (反例.length === 0) {
      try {
        const fsx = await import('node:fs')
        const px = join(dir, '_tmp', 'prove-cache.json')
        let 存 = {}
        try { 存 = JSON.parse(fsx.readFileSync(px, 'utf8')) || {} } catch (error) { 存 = {} }
        let hx = 0x811c9dc5
        for (const ch of 正文) { hx ^= ch.codePointAt(0); hx = Math.imul(hx, 0x01000193) >>> 0 }
        存[名] = hx.toString(16).padStart(8, '0')
        fsx.mkdirSync(join(dir, '_tmp'), { recursive: true })
        fsx.writeFileSync(px, JSON.stringify(存, null, 0), 'utf8')
      } catch (error) { /* 缓存写不了不影响证明结论 */ }
    }
    return {
      ok: true, dir, 程序: 名, 出数, 容差,
      ...(去BOM ? { 去BOM: true, 提醒: '这个 .wu 带 UTF-8 BOM（源文件仍是坏的）；本次只在内存里剥掉了 BOM，请把文件本身修掉' } : {}),
      对: 结果.length, 一致: 结果.length - 反例.length, 反例数: 反例.length,
      反例明细: 反例.slice(0, 20),
      ...(来源 ? { 来源, 有旁证 } : { 来源: '未标', 有旁证: false }),
      用例位置, 内源,
      结论: 反例.length ? '有反例：判据在给定用例上不成立，先修程序或修判据（判据错也长这样）'
        : 有旁证 ? '给定用例内无反例，且用例有非程序来源的旁证'
          : '给定用例内无反例——但用例来源未标（或机器生成），只有一方，不算证成',
      建议: 反例.length
        ? '修完重跑同一组用例；过了再 attest（方法位 1 复算 + 2 反例）'
        : 有旁证
          ? 'wire_attest {id:"<实体id>", 方法:"复算", 结论:"通过", 验证者:"<名>", 依据:"sf_证明 " + 名 + " 用例N 全一致 来源:" + 来源 + ""}'
          : '先在程序头加 `# 来源: 人工算|另一实现|从check反推`（须与程序不同源）；机器生成的不算旁证',
      用例全览: 结果,
      口径: '只跑调用方给的用例，不生成向量、不读 check 文字（生成向量=猜判据）；只读世界，不写实体。来源＝用例从哪来，不生成判据；没来源的一致只算「只有一方」。',
    }
  }

  // 【2026-12-21 工位7·lead16·核心工程4】用例外部化批量入口：
  //   扫 progs/*.wu 的 `# 用例:` 头键（纯数字行）→ 写 cases/<名>.cases（带来源行/源行号）→ 自动走 跑一条() 证明。
  //   与 caseload.mjs 同一正则，不另造口径；已有外部用例默认不覆盖（覆盖:true 才重写）。
  const 外部化 = async (a) => {
    const dir = String(a.dir || '').trim() || host.defaultDir()
    if (!dir) return { ok: false, error: '没有世界目录（传 dir）' }
    const { readdirSync, readFileSync: 读, writeFileSync: 写, mkdirSync, existsSync } = await import('node:fs')
    const { join } = await import('node:path')
    const 上限 = Math.max(1, Math.min(50, Math.trunc(Number(a['上限'])) || 10))
    const 覆盖 = a['覆盖'] === true
    const 用例正则 = /^#\s*用例\s*[:：]\s*([-\d.,\s]*?)\s*=>\s*([-\d.,\s]+)\s*$/
    let wus = []
    try { wus = readdirSync(join(dir, 'progs')).filter((f) => f.endsWith('.wu')).sort() } catch (error) { return { ok: false, error: '读不到 progs：' + String((error && error.message) || error) } }
    const 扫描 = { 程序数: wus.length, 有纯数字用例头: 0, 纯数字用例行: 0, 已有外部用例: 0, 待写: 0, 已写: 0, 已写用例数: 0, 跳过已有: 0, 重写: 0 }
    const 待写 = []
    for (const f of wus) {
      const 名 = f.replace(/\.wu$/, '')
      const 文 = 读(join(dir, 'progs', f), 'utf8').replace(/^\uFEFF/, '')
      const 命中 = []
      const 行们 = 文.split(/\r?\n/)
      for (let i = 0; i < 行们.length; i++) {
        const m = 用例正则.exec(行们[i].trim())
        if (m) 命中.push({ 行号: i + 1, 入: m[1].trim(), 应得: m[2].trim(), 原行: 行们[i].trim() })
      }
      if (!命中.length) continue
      扫描.有纯数字用例头 += 1
      扫描.纯数字用例行 += 命中.length
      const cp = join(dir, 'cases', 名 + '.cases')
      if (existsSync(cp) && !覆盖) { 扫描.已有外部用例 += 1; 扫描.跳过已有 += 1; continue }
      if (existsSync(cp) && 覆盖) 扫描.重写 += 1
      待写.push({ 名, 命中, cp })
    }
    扫描.待写 = 待写.length
    if (!待写.length) {
      return { ok: true, dir, 扫描, 证明: null, 结论: '没有待写：带纯数字 # 用例 的程序都已有 cases 文件（要重写传 覆盖:true）' }
    }
    const 写出 = [], 写失败 = []
    let 已写用例数 = 0
    for (const x of 待写) {
      try {
        mkdirSync(join(dir, 'cases'), { recursive: true })
        const 出 = []
        出.push('# 来源: progs/' + x.名 + '.wu 的程序头 # 用例 行（纯数字行外部化转写；sf_case_externalize 2026-12-21 工位7·lead16）')
        出.push('# 源行: ' + x.命中.map((h) => h.行号).join(','))
        for (const h of x.命中) {
          出.push('# L' + h.行号 + ': ' + h.原行)
          出.push(h.入 + ' => ' + h.应得)
        }
        写(x.cp, 出.join('\n') + '\n', 'utf8')
        写出.push(x)
        已写用例数 += x.命中.length
      } catch (error) { 写失败.push({ 程序: x.名, 错: String((error && error.message) || error) }) }
    }
    扫描.已写 = 写出.length; 扫描.已写用例数 = 已写用例数
    const 本批 = 写出.slice(0, 上限)
    const 逐条 = []
    let 全一致 = 0, 有反例 = 0, 跑不起来 = 0
    for (const x of 本批) {
      let r
      try { r = await 跑一条({ dir, 程序: x.名, root: a.root, 容差: a.容差 }) } catch (error) { r = { ok: false, error: String((error && error.message) || error) } }
      if (!r || r.ok === false) { 跑不起来 += 1; 逐条.push({ 程序: x.名, 跑不起来: String((r && r.error) || '未知') }); continue }
      const 反 = Number(r.反例数) || 0
      if (反 > 0) 有反例 += 1; else 全一致 += 1
      逐条.push({ 程序: x.名, 对: r.对, 一致: r.一致, 反例数: 反, ...(a['明细'] === true && 反 > 0 ? { 反例明细: r.反例明细 } : {}) })
    }
    return {
      ok: true, dir, 扫描,
      证明: { 本批: 本批.length, 全一致, 有反例, 跑不起来, 逐条, 剩余未证: Math.max(0, 写出.length - 本批.length) },
      ...(写失败.length ? { 写失败 } : {}),
      结论: 有反例 ? '外部化后 sf_prove 有反例：先修程序或用例' : 跑不起来 ? '有程序跑不起来，看 逐条.跑不起来' : '外部化完成，本批证明全一致',
      口径: '扫 progs/*.wu 的 # 用例: 头键（与 caseload.mjs 同一正则，纯数字行）→ cases/<名>.cases（首行 # 来源: 带程序址，逐条 # L<行号>: 保留原行）→ 自动 跑一条() 证明（上限默认10、最多50）。已有外部用例默认跳过（覆盖:true 才重写）。',
    }
  }

  return {
    name: 'prove',
    version: 1,
    tools: [{
      name: 'sf_prove',
      description: '证明机（只读世界）：给一条判据喂用例，跑出反例。用例由调用方给（{入:[...],应得:[...]}），不猜判据。逐条回 入/应得/实得/是否一致，并给可复制的 wire_attest 命令。用途：抓「不报错但方向反」这类闸抓不到的错——今天 4 件程序全靠人读标签才发现。',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '世界目录（progs 在其下），默认工作区' },
          程序: { type: 'string', description: 'progs 下的程序名，可带或不带 .wu。增量:true 时可省' },
          用例: {
            type: 'array',
            description: '用例数组，每项 {入:[数字…], 应得:[数字…], 名?:字符串, 初态?:[{seq,idx,val}]}（初态=宿主注入 seq 初值，测跨调用读回）',
            items: { type: 'object' },
          },
          容差: { type: 'number', description: '数值比对容差，默认 0.001' },
          出数: { type: 'number', description: '出参个数。程序没有 # out: 时必须显式给（不给就报错，不猜）' },
          增量: { type: 'boolean', description: 'true = 不跑，只报「哪些程序自上次证明后改过」的清单（资源纪律：全量跑是浪费，先看清单再决定跑哪条）' },
           root: { type: 'string', description: '吾语库根，默认 D:\\bianyiqi' },
           全部: { type: 'boolean', description: 'true = 批量：把「写了用例、却从没跑过」的程序一次跑完。每条各用自己文件里的 # 用例 行，走的是与单条**完全同一份**代码（跑一条）。判据：人只留「该不该跑」这一层，跑不跑得动归闸。' },
           上限: { type: 'number', description: '批量时最多跑几条，默认 10，上限 50（一个调用别拖死；已跑的进缓存，不再列，再调一次接着跑）' },
          明细: { type: 'boolean', description: 'true = 批量时把每条反例的 应得/实得 原样带出。用来分「程序错」（改程序）与「用例过期」（改用例）——两者方向相反，只看反例数分不出来' },
         },
        required: [],
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const dir = String(a.dir || '').trim() || host.defaultDir()
        if (!dir) return { ok: false, error: '没有世界目录（传 dir）' }
        // 【2026-12-16 工位7·0→1】增量：只报清单不跑（原有行为，未改）
        if (a['增量'] === true) {
          return await 增量清单(a, dir)
        }
        // 【2026-12-16 工位7·0→1】批量：人只留「该不该跑」，跑归闸。
        //   判据来自世界 碑·数得出来：「能数的交给世界，能判的交给闸……人只留该不该那一层」。
        //   硬约束：绝不另写跑逻辑 —— 每条都调 跑一条()，与单条同一份代码。
        if (a['全部'] === true) {
          const 上限 = Math.max(1, Math.min(50, Math.trunc(Number(a['上限'])) || 10))
          const { readdirSync, readFileSync: rdfs } = await import('node:fs')
          let 缓存B = {}, 自证B = {}
          try { 缓存B = JSON.parse(rdfs(join(dir, '_tmp', 'prove-cache.json'), 'utf8')) || {} } catch (error) { 缓存B = {} }
          try { 自证B = JSON.parse(rdfs(join(dir, '_自证记录.json'), 'utf8')) || {} } catch (error) { 自证B = {} }
          const 候选 = []
          for (const f of readdirSync(join(dir, 'progs')).filter((x) => x.endsWith('.wu')).sort()) {
            const n = f.replace(/\.wu$/, '')
            if (缓存B[n] || 自证B[n]) continue
            if (/^#\s*用例\s*[:：][^\n]*=>\s*\S/mi.test(rdfs(join(dir, 'progs', f), 'utf8'))) 候选.push(n)
          }
          const 本批 = 候选.slice(0, 上限)
          const 跑 = []
          let 全一致 = 0, 有反例 = 0, 跑不起来 = 0
          for (const n of 本批) {
            let r
            try { r = await 跑一条({ dir, 程序: n, root: a.root, 容差: a.容差 }) } catch (error) {
              r = { ok: false, error: '抛错：' + ((error && error.message) || String(error)) }
            }
            if (!r || r.ok === false) { 跑不起来 += 1; 跑.push({ 程序: n, 跑不起来: String((r && r.error) || '未知') }); continue }
            const 反 = Number(r.反例数) || 0
            if (反 > 0) 有反例 += 1; else 全一致 += 1
            // 【2026-12-16 工位7】明细:true —— 把「应得/实得」原样带出。
            //   只报反例数分不清「程序错」还是「用例过期」：前者要改程序，后者要改用例，方向相反。
            跑.push({ 程序: n, 对: r.对, 一致: r.一致, 反例数: 反,
              ...(a['明细'] === true && 反 > 0 ? { 反例明细: r.反例明细 } : {}) })
          }
          return {
            ok: true, dir, 模式: '批量',
            候选数: 候选.length, 本批: 本批.length, 剩下还能跑: Math.max(0, 候选.length - 本批.length),
            全一致, 有反例, 跑不起来, 逐条: 跑,
            建议: 有反例 ? '先修有反例的那几条，它们真跑过且不一致'
              : 跑不起来 ? '看 逐条.跑不起来 的原话（多半缺 # out: 或缺依赖）'
                : '本批全一致；再调一次继续跑剩下的',
            口径: '批量不另写逻辑：每条都走 跑一条()，与单条同一份代码。只跑「写了用例且两本子都没记过」的；跑完进缓存，下次不再列。',
          }
        }
        return await 跑一条(a)
      },
    }, {
      name: 'sf_case_externalize',
      description: '用例外部化批量入口：扫 progs/*.wu 的 `# 用例:` 头键（纯数字行）→ 写 cases/<名>.cases（带 # 来源 行与 # L<行号> 原行）→ 自动 sf_prove 同一份 跑一条()（上限默认10、最多50）。已有 cases 默认不覆盖（覆盖:true 重写）。',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '世界目录（progs/cases 在其下），默认工作区' },
          上限: { type: 'number', description: '写完后最多自动证明几条程序，默认 10、最多 50' },
          覆盖: { type: 'boolean', description: 'true = 已有 cases/<名>.cases 也重写（默认跳过已有）' },
          root: { type: 'string', description: '吾语库根，默认 D:\\bianyiqi' },
          容差: { type: 'number', description: '数值比对容差，默认 0.001' },
          明细: { type: 'boolean', description: 'true = 把有反例的 应得/实得 原样带出' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render(a, v) { return [{ type: 'text', text: JSON.stringify(v) }] } },
      async execute(args) { return await 外部化(args || {}) },
    }],
  }
}

export default createFeature
