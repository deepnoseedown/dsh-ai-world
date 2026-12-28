// 子功能：消融（sf_ablate）—— 法2：声称「某一行导致结果」，唯一的证法是把它拆掉再跑。
//
// 为什么单独成一个子功能，而不是塞在 features/prove.mjs 里：
//   证明机（prove）回答「给定用例下有没有反例」；消融回答「哪一行是原因」。
//   两件事的输入口一样（progs/<名>.wu + # 用例 行），结论口径完全不同。
//   2026-12-16 我第一版把消融塞进 prove.mjs，文件从 12KB 涨到 15.8KB，
//   每个调 sf_prove 的人都得载着消融的代码——那就是「只写一个插件」的样子。
//
// 契约：只读、不写盘、只取第一条自带用例。逐行拆一次，报「拆哪行结果就变」=关键行，以及「拆掉也不变」=死行。
export const needs = ['moduleUrl', 'defaultDir']
import { 读用例 } from './caseload.mjs'

export function createFeature(host) {
  return {
    name: 'ablate',
    version: 1,
    tools: [{
      name: 'sf_ablate',
      description: '消融（只读，法2）：对 progs/<程序>.wu 里每个非注释非空非 import 的行，逐行拆掉再跑一次，报「拆掉这行结果就变」=关键行，「拆掉也不变」=死行。用途：这是声称「某行导致结果」的唯一证法——改完说「这行是关键」不能只凭对上数，要能证明拆掉它就崩。只读，不写盘，只取第一条自带用例。',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '世界目录（progs 在其下），默认工作区' },
          程序: { type: 'string', description: 'progs 下的程序名，可带或不带 .wu' },
          root: { type: 'string', description: '吾语库根，默认 D:\\bianyiqi' },
        },
        required: ['程序'],
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const dir = String(a.dir || '').trim() || host.defaultDir()
        if (!dir) return { ok: false, error: '没有世界目录（传 dir）' }
        const 名 = String(a['程序'] || '').replace(/\.wu$/, '').trim()
        if (!名) return { ok: false, error: '缺 程序' }
        const { readFileSync } = await import('node:fs')
        const { join } = await import('node:path')
        const 路径 = join(dir, 'progs', 名 + '.wu')
        let 正文 = ''
        try { 正文 = readFileSync(路径, 'utf8') } catch (error) {
          return { ok: false, error: '读不到程序：' + 路径 }
        }
        if (正文.charCodeAt(0) === 0xFEFF) 正文 = 正文.slice(1)
        const 行 = 正文.split(/\r?\n/)
        // 出参个数与用例：与 prove 同一份口径（读 # out: / # 用例: ），不在这里另发明一套。
        const mOut = /^#\s*out\s*[:：]\s*(\d+)/mi.exec(正文)
        if (!mOut) return { ok: false, 程序: 名, error: '程序没有 `# out:`，出参个数未知——消融不猜' }
        const 出数 = Number(mOut[1])
        // 用例与 prove 同一份口径（features/caseload.mjs）：cases/ 优先，程序内 # 用例 只回退。
        const 载 = 读用例(dir, 名)
        const 基准 = 载.用例.length ? { 入: 载.用例[0].入, 应得: 载.用例[0].应得 } : null
        if (!基准) return { ok: false, 程序: 名, error: '没有可跑的第一条用例（cases/' + 名 + '.cases 或程序内 # 用例）——消融不生成向量' }
        let 插 = 0
        for (let i = 0; i < 行.length; i++) if (/^\s*import\s+/.test(行[i])) 插 = i + 1
        if (!插) { for (let i = 0; i < 行.length; i++) if (/晶:时/.test(行[i])) { 插 = i + 1; break } }
        const { wuRun } = await import(new URL('../wu-runtime.mjs', import.meta.url).href)
        const 一跑 = async (行数组) => {
          const sets = 基准.入.map((v, i) => '系统:math(set, ' + i + ', ' + Number(v) + ') then')
          const gets = Array.from({ length: 出数 }, (_, k) => '系统:math(get, ' + (8 + k) + ') then')
          const 源 = [行数组.slice(0, 插).join('\n'), ...sets, ...行数组.slice(插), ...gets].join('\n')
          let r
          try { r = await wuRun({ source: 源, mode: 'only', root: String(a.root || 'D:\\bianyiqi') }) } catch (error) {
            r = { ok: false, error: (error && error.message) || String(error) }
          }
          const 挂 = !r || r.ok === false
          const 文 = String((r && (r.out || r.stdout)) || '')
          // 【2026-12-16 解释器0】与 prove.mjs 同一坑、同一修法：原来取 stdout 末尾 出数 个数字。
          //   程序若用 sys:result 出参，结果在 [RESULT] 行、不落 reg8，本工具自己追加的 get(8..) 打出 0.000
          //   ⟹ 末尾数字全是 0 ⟹ 基准恒 [0]、每一行都判「死行」，消融全盘失效（实测 ablate_loop 基准 0 而 prove 得 1103）。
          //   改：先认 [RESULT] 行（程序自己声明的出参），不足 出数 才退回末尾数字。
          const 结果行 = [...文.matchAll(/\[RESULT\]\s*(-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)/g)].map((m) => Number(m[1]))
          const 全部数 = 挂 ? [] : (文.match(/-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?/g) || []).map(Number)
          return { 挂, 实得: 挂 ? [] : (结果行.length >= 出数 ? 结果行.slice(-出数) : 全部数.slice(-出数)) }
        }
        const 原 = await 一跑(行)
        const 表 = []
        for (let i = 0; i < 行.length; i++) {
          const L = 行[i]
          if (!L.trim()) continue
          if (/^\s*#/.test(L)) continue
          if (/^\s*import\s+/.test(L)) continue
          const 去 = 行.slice(0, i).concat(行.slice(i + 1))
          const 果 = await 一跑(去)
          const 变了 = JSON.stringify(果.实得) !== JSON.stringify(原.实得) || 果.挂 !== 原.挂
          表.push({ 行号: i + 1, 原文: L.trim().slice(0, 46), 拆掉后: 果.挂 ? '跑挂' : JSON.stringify(果.实得), 变: 变了 })
        }
        const 关键 = 表.filter((x) => x.变)
        const 死 = 表.filter((x) => !x.变)
        return {
          ok: true, dir, 程序: 名, 出数, 模式: '消融',
          基准: 原.挂 ? '跑挂' : JSON.stringify(原.实得),
          基准应得: JSON.stringify(基准.应得),
          基准是否一致: !原.挂 && JSON.stringify(原.实得) === JSON.stringify(基准.应得),
          用例位置: 载.位置, 内源: 载.内源,
          行数: 表.length,
          关键行: 关键.map((x) => x.行号),
          死行: 死.map((x) => ({ 行号: x.行号, 原文: x.原文 })),
          表,
          判据: '变=拆掉这行结果就不同 ⟹ 这行是原因链上的一环。不变=拆掉也不影响 ⟹ 死行，或被别处覆盖。',
          建议: 死.length
            ? '死行 ' + 死.length + ' 条：先确认是真死还是被覆盖，再决定删不删'
            : '没有死行，每行都在因果链上',
          口径: '逐行拆一次，同一份注入逻辑，只取第一条用例。只读不写盘。与 sf_prove 共用 # out:/# 用例 口径，但不共享代码路径（两种结论，两条路）。',
        }
      },
    }],
  }
}

export default createFeature
