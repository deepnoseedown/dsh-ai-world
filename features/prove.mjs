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

export const needs = ['moduleUrl', 'defaultDir']

export function createFeature(host) {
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
            description: '用例数组，每项 {入:[数字…], 应得:[数字…], 名?:字符串}',
            items: { type: 'object' },
          },
          容差: { type: 'number', description: '数值比对容差，默认 0.001' },
          出数: { type: 'number', description: '出参个数。程序没有 # out: 时必须显式给（不给就报错，不猜）' },
          增量: { type: 'boolean', description: 'true = 不跑，只报「哪些程序自上次证明后改过」的清单（资源纪律：全量跑是浪费，先看清单再决定跑哪条）' },
          root: { type: 'string', description: '吾语库根，默认 D:\\bianyiqi' },
        },
        required: [],
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const dir = String(a.dir || '').trim() || host.defaultDir()
        if (!dir) return { ok: false, error: '没有世界目录（传 dir）' }
        // 【增量模式·2026-12-13 lead7】资源纪律：全量跑是浪费。这里只报「自上次证过后改过」的清单，不跑。
        //   缓存只记「证过的那一刻的 body hash」——改了正文 hash 就变，没证过的不进缓存。
        if (a['增量'] === true) {
          const { readdirSync, readFileSync: rfs, writeFileSync, mkdirSync } = await import('node:fs')
          const { dirname } = await import('node:path')
          const 缓存路径 = join(dir, '_tmp', 'prove-cache.json')
          let 缓存 = {}
          try { 缓存 = JSON.parse(rfs(缓存路径, 'utf8')) || {} } catch (error) { 缓存 = {} }
          const 变更 = [], 未证 = []
          const 全 = readdirSync(join(dir, 'progs')).filter((f) => f.endsWith('.wu'))
          for (const f of 全) {
            const 名0 = f.replace(/\.wu$/, '')
            const 文 = rfs(join(dir, 'progs', f), 'utf8')
            const h = (() => { let x = 0x811c9dc5; for (const ch of 文) { x ^= ch.codePointAt(0); x = Math.imul(x, 0x01000193) >>> 0 } return x.toString(16).padStart(8, '0') })()
            const 有证 = !!缓存[名0]
            if (!有证) { if (/^#\s*用例\s*[:：]/mi.test(文)) 未证.push(名0 + '@' + h); continue }
            if (缓存[名0] !== h) 变更.push({ 程序: 名0, 旧: 缓存[名0], 新: h })
          }
          return {
            ok: true, dir, 模式: '增量',
            程序数: 全.length, 改过未重证: 变更.length, 从未证过: 未证.length,
            该跑: [...变更.map((x) => x.程序), ...未证.map((x) => x.split('@')[0])].slice(0, 30),
            明细: 变更.slice(0, 20),
            口径: '只报清单，不跑。缓存只记「证过那一刻的 body hash」；没证过的不进缓存。跑的时机由人定。',
          }
        }
        const 名 = String(a['程序'] || '').replace(/\.wu$/, '').trim()
        if (!名) return { ok: false, error: '缺 程序' }
        let 用例 = Array.isArray(a['用例']) ? a['用例'] : []
        const 容差 = Number(a['容差']) > 0 ? Number(a['容差']) : 0.001
        const 路径 = join(dir, 'progs', 名 + '.wu')
        let 正文 = ''
        try { 正文 = readFileSync(路径, 'utf8') } catch (error) {
          return { ok: false, error: '读不到程序：' + 路径 }
        }
        // 【v2 agent-2】去 BOM：`阈测试.wu` 首行是 "\uFEFF# out:1"，不去掉则 `^#` 匹配不到，
        //   出参个数读成未知；而且 BOM 会让解释器把第一个力晶读成 "\ufeffpain" 直接 FATAL——
        //   这正是它「跑不动」的真因，与逻辑无关。
        let 去BOM = false
        if (正文.charCodeAt(0) === 0xFEFF) { 正文 = 正文.slice(1); 去BOM = true }
        // 【v2 agent-2】程序自带可读用例行：`# 用例: 1,0,0,0,0,2 => 1`（作者写，不是机器猜）
        //   有 用例行 且调用方没给 用例，就用它；这是「不猜」的正解——向量是判据作者留的。
        const 自带用例 = []
        for (const l of 正文.split(/\r?\n/)) {
          // 【2026-12-13 lead7】左端允许为空：`# 用例: => 0,49` 是合法的——
          //   `# in: 0` 的程序（如 证明_判至少）没有入参，但它照样需要判据。
          //   原正则要求左边至少一个字符，这类程序的用例行会被静默丢掉，报「缺用例」。
          const m = /^#\s*用例\s*[:：]\s*([-\d.,\s]*?)\s*=>\s*([-\d.,\s]+)\s*$/.exec(l.trim())
          if (!m) continue
          const 拆 = (s) => String(s).split(/[,\s]+/).filter((x) => x !== '').map(Number)
          自带用例.push({ 入: 拆(m[1]), 应得: 拆(m[2]), 名: '自带用例#' + (自带用例.length + 1) })
        }
        if (!用例.length && 自带用例.length) 用例 = 自带用例
        if (!用例.length) return { ok: false, error: '缺 用例（[{入:[…],应得:[…]}]；或在程序里写 `# 用例: 1,2 => 3`）' }
        // 出参个数：优先 # out:；没有就必须由调用方给 出数。**不按应得长度猜**——
        //   v1 用 应得.length 兜底，等于替调用方决定读几个寄存器，且和「不猜判据」自相矛盾。
        const mOut = /^#\s*out\s*[:：]\s*(\d+)/mi.exec(正文)
        const 显式 = Math.trunc(Number(a['出数'])) || 0
        const 出数 = mOut ? Number(mOut[1]) : 显式
        if (!出数) {
          return { ok: false, 程序: 名, error: '程序没有 `# out:`，出参个数未知——请显式传 出数:N（不按应得长度猜）' }
        }
        // 注入点：最后一个 import 行之后（保证库先加载）；没有 import 就接在 晶:时 之后
        const 行 = 正文.split(/\r?\n/)
        let 插 = 0
        for (let i = 0; i < 行.length; i++) if (/^\s*import\s+/.test(行[i])) 插 = i + 1
        if (!插) { for (let i = 0; i < 行.length; i++) if (/晶:时/.test(行[i])) { 插 = i + 1; break } }
        // wu-runtime.mjs 在插件根，不在 wire/ 下（host.moduleUrl 指 wire/），所以按本文件相对路径取。
        const { wuRun } = await import(new URL('../wu-runtime.mjs', import.meta.url).href)

        const 结果 = []
        for (const c of 用例) {
          const 入 = Array.isArray(c['入']) ? c['入'] : (Array.isArray(c) ? c : [])
          const 应得 = Array.isArray(c['应得']) ? c['应得'] : []
          const sets = 入.map((v, i) => '系统:math(set, ' + i + ', ' + Number(v) + ') then')
          const gets = Array.from({ length: 出数 }, (_, k) => '系统:math(get, ' + (8 + k) + ') then')
          const 源 = [行.slice(0, 插).join('\n'), ...sets, ...行.slice(插), ...gets].join('\n')
          let r
          try { r = await wuRun({ source: 源, mode: 'only', root: String(a.root || 'D:\\bianyiqi') }) } catch (error) {
            r = { ok: false, error: (error && error.message) || String(error) }
          }
          const 跑挂 = !r || r.ok === false
          const 文本 = String((r && (r.out || r.stdout)) || '')
          // 【v2 agent-2】跑挂时**不许从错误文本里抠数字当实得**：
          //   v1 实测 阈测试（BOM 崩）回 实得:[6]，那是错误信息里的数字，会被当成「跑出了 6」。
          const 数 = 跑挂 ? [] : (文本.match(/-?\d+(?:\.\d+)?/g) || []).map(Number)
          const 实得 = 跑挂 ? [] : 数.slice(-出数)
          const 取到 = 实得.length === 出数
          const 一致 = 取到 && 应得.length === 实得.length && 应得.every((v, i) => Math.abs(Number(v) - Number(实得[i])) <= 容差)
          结果.push({
            ...(c['名'] ? { 名: String(c['名']) } : {}),
            入, 应得, 实得, 一致,
            ...(一致 ? {} : {
              反例: true,
              ...(跑挂 ? { 执行错: String(r.error || '运行失败'), 未取到出参: true } : {}),
              ...(!跑挂 && !取到 ? { 未取到出参: true, 说明: 'stdout 里的数字不足 ' + 出数 + ' 个，出参未落到 reg8..' } : {}),
            }),
          })
        }
        const 反例 = 结果.filter((x) => !x.一致)
        // 证过就记下「这一刻的 body hash」，供 增量:true 比对。只有真的跑过才写，不预写。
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
          // 去BOM 只是让它跑得起来，不是修好了文件：文件本身仍带 BOM，别人再跑还会崩。
          ...(去BOM ? { 去BOM: true, 提醒: '这个 .wu 带 UTF-8 BOM（源文件仍是坏的）；本次只在内存里剥掉了 BOM，请把文件本身修掉' } : {}),
          对: 结果.length, 一致: 结果.length - 反例.length, 反例数: 反例.length,
          反例明细: 反例.slice(0, 20),
          结论: 反例.length ? '有反例：判据在给定用例上不成立，先修程序或修判据（判据错也长这样）' : '给定用例内无反例（这不等于判据对：甲、乙同错时穷举只会得一致的错）',
          建议: 反例.length
            ? '修完重跑同一组用例；过了再 attest（方法位 1 复算 + 2 反例）'
            : 'wire_attest {id:"<实体id>", 方法:"复算", 结论:"通过", 验证者:"<名>", 依据:"sf_证明 " + 名 + " 用例N 全一致"}',
          用例全览: 结果,
          口径: '只跑调用方给的用例，不生成向量、不读 check 文字（生成向量=猜判据）；只读世界，不写实体。',
        }
      },
    }],
  }
}

export default createFeature
