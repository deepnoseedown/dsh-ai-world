// 子功能：读入探针（sf_readin）—— 程序到底读了它声称的哪些输入？
//
// 为什么要有（2026-12-16 工位7，一晚查出来的一件事）：
//   `progs/证明_族_自检.wu` 的 check 写着「入=[模式]（0判至少 1判至多 2取绝对 3取整 4统计_阈判）」，
//   六条自带用例 0..5 全部出 5,5，sf_prove 报「反例 0」。看起来一切正常。
//   实际上程序里写的是 `晶:时(爆, 5)`——**固定跑 5 圈，根本不读 reg0**。
//   我换一组「按 check 文字推出来的用例」一跑，立刻两个反例：模式 9（不存在）也出 5,5。
//
//   ⟹ 自带用例全一致，不代表程序读了输入。它可能只是每次都输出同一个常量。
//   这一件不读 check、不猜规则，只做一件事：**给同一程序喂几组差很远的输入，看输出动不动。**
//     输出不动 ⟹ 那个轴没接上（或接了但被覆盖）。
//
// 契约：会跑程序（调用 wuRun），不写世界、不写文件。
export const needs = ['moduleUrl', 'defaultDir']

export function createFeature(host) {
  return {
    name: 'readin',
    version: 1,
    tools: [{
      name: 'sf_readin',
      description: '读入探针（会跑程序）：对每个程序喂三组差很远的输入（全 0 / 全 1 / 全 9，或依 # in 个数），看每个轴上的输出动不动。输出在该轴上完全不变 ⟹ 这个轴没接上（或没被读）。判据：不必知道 check 说了什么，只看程序行为。用途：progs/证明_族_自检 的自带用例 6 条全一致，但程序写死 晶:时(爆,5) 根本不读入——自带用例一致 ≠ 程序读了输入。',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '世界目录（progs 在其下），默认工作区' },
          程序: { type: 'string', description: '单个程序名（可带或不带 .wu）；不给则扫全量前 全部:true 个' },
          全部: { type: 'boolean', description: 'true = 扫 progs/ 下所有带 # out: 的程序（最多 limit 个）' },
          limit: { type: 'number', description: '全部模式最多跑几个，默认 20，上限 80' },
          root: { type: 'string', description: '吾语库根，默认 D:\\bianyiqi' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute(args) {
        const a = args || {}
        const { readFileSync, readdirSync } = await import('node:fs')
        const { join } = await import('node:path')
        const dir = String(a.dir || '').trim() || host.defaultDir()
        if (!dir) return { ok: false, error: '没有世界目录（传 dir）' }
        const root = String(a.root || 'D:\\bianyiqi')
        const lim = Math.max(1, Math.min(80, Math.trunc(Number(a.limit)) || 20))
        const { wuRun } = await import(new URL('../wu-runtime.mjs', import.meta.url).href)

        // 跑一次：把 入 注入到 reg0.. 之后跑，取末 out 个数
        const 一跑 = async (正文, 行, 插, 入, 出数) => {
          const sets = 入.map((v, i) => '系统:math(set, ' + i + ', ' + Number(v) + ') then')
          const gets = Array.from({ length: 出数 }, (_, k) => '系统:math(get, ' + (8 + k) + ') then')
          const 源 = [行.slice(0, 插).join('\n'), ...sets, ...行.slice(插), ...gets].join('\n')
          let r
          try { r = await wuRun({ source: 源, mode: 'only', root }) } catch (error) {
            r = { ok: false, error: (error && error.message) || String(error) }
          }
          const 挂 = !r || r.ok === false
          const 文 = String((r && (r.out || r.stdout)) || '')
          return { 挂, 实得: 挂 ? [] : (文.match(/-?\d+(?:\.\d+)?/g) || []).map(Number).slice(-出数) }
        }

        const 查一 = async (名) => {
          const p = join(dir, 'progs', 名 + '.wu')
          let 正文 = ''
          try { 正文 = readFileSync(p, 'utf8') } catch (error) { return { 程序: 名, 错误: '读不到' } }
          if (正文.charCodeAt(0) === 0xFEFF) 正文 = 正文.slice(1)
          const mOut = /^#\s*(?:out|输出)\s*[:：]\s*(\d+)/mi.exec(正文)
          // 【2026-12-16 工位7 v4】v3 只认 `# in:`，认不出 `# input:`——三个探针程序写着 `# input: 0/1`，
          //   被当成默认 in:5 去测，于是 E882276probe/T5reg14/T6nest 全报「全死」。
          //   改：认 in / input / 输入 三种写法。
          const mIn = /^#\s*(?:in|input|输入)\s*[:：]\s*(\d+)/mi.exec(正文)
          if (!mOut) return { 程序: 名, 错误: '没有 # out:' }
          const 出数 = Number(mOut[1])
          if (!出数) return { 程序: 名, 错误: 'out=0，不产生输出，本探针不适用' }
          const 入数 = mIn ? Number(mIn[1]) : 5
          if (!入数) return { 程序: 名, 错误: '# in: 0，无输入轴' }
          // 【2026-12-16 工位7 v5】还有一类程序看起来「有输入却不读」：
          //   它们标 input:1 的本意是「须由外部注入某寄存器（如 reg14）」，而 sf_readin 注入的是 reg0..。
          //   这类不该报「全死」，该明说「测不到，因为注入的点不一样」。
          //   识别办法：注释里出现 reg13/reg14/reg15，或出现「注入」「memory」字样。
          const 注记区 = 正文.split(/\r?\n/).filter((l) => /^\s*#/.test(l)).join('\n')
          const 注入别的点 = /reg1[345]\b/.test(注记区) || /注入/.test(注记区) || /--memory/.test(注记区)
          const 行 = 正文.split(/\r?\n/)
          let 插 = 0
          for (let i = 0; i < 行.length; i++) if (/^\s*import\s+/.test(行[i])) 插 = i + 1
          if (!插) { for (let i = 0; i < 行.length; i++) if (/晶:时/.test(行[i])) { 插 = i + 1; break } }

          // 三组差很远的输入：全 0 / 全 1 / 全 9
          const 组 = [
            { 名: '全0', 值: Array(入数).fill(0) },
            { 名: '全1', 值: Array(入数).fill(1) },
            { 名: '全9', 值: Array(入数).fill(9) },
          ]
          const 果 = []
          for (const g of 组) 果.push({ 组: g.名, ...(await 一跑(正文, 行, 插, g.值, 出数)) })
          if (果.every((x) => x.挂)) return { 程序: 名, 错误: '三组全跑挂' }

          // 基线与逐轴探测
          // 【2026-12-16 工位7 v3 · 第二次自查】v2 用「全0」做基线，把 压缩 判成全死。
          //   实际：压缩 = min(floor(自己/基准), 上限)，基准=0 时按规则出 0；
          //   基线全0 ⟹ 基准恒为0 ⟹ 不管 自己 怎么变，输出都是0 ⟹ 误判 reg0 死。
          //   ⟹ 病根：多输入互相耦合（域守卫、分母、掩码），从全0出发它们全部落进「无效区」，
          //     任何单轴变化都被别的轴的无效值压住。
          //   改：用两组基线各测一遍——全1 与 全0——只要有一组里某轴能动，这个轴就是活的。
          const 试值 = [0, 9, 99999]
          const 基线组 = [
            { 名: '全0', 值: Array(入数).fill(0) },
            { 名: '全1', 值: Array(入数).fill(1) },
          ]
          const 结果表 = []
          for (const bg of 基线组) {
            const 基 = await 一跑(正文, 行, 插, bg.值, 出数)
            const 轴 = []
            for (let i = 0; i < 入数; i++) {
              let 动 = false
              const 记录 = [JSON.stringify(基.实得)]
              for (const v of 试值) {
                if (v === bg.值[i]) continue
                const arr = bg.值.slice()
                arr[i] = v
                const r = await 一跑(正文, 行, 插, arr, 出数)
                const 变 = JSON.stringify(r.实得) !== JSON.stringify(基.实得) || r.挂 !== 基.挂
                记录.push(r.挂 ? '跑挂' : JSON.stringify(r.实得))
                if (变) 动 = true
              }
              轴.push({ 轴: 'reg' + i, 动, 输出: 记录 })
            }
            结果表.push({ 基线: bg.名, 基准: 基.挂 ? '跑挂' : JSON.stringify(基.实得), 轴 })
          }
          // 合并：任一基线下能动 = 活
          const 合并 = []
          for (let i = 0; i < 入数; i++) {
            const 各 = 结果表.map((r) => r.轴[i])
            合并.push({ 轴: 'reg' + i, 动: 各.some((x) => x.动), 各基线: 各 })
          }
          const 死轴 = 合并.filter((x) => !x.动).map((x) => x.轴)
          return {
            程序: 名, 出数, 入数,
            基线: 结果表.map((r) => r.基线 + '=' + r.基准),
            三组同不同: new Set(果.filter((x) => !x.挂).map((x) => JSON.stringify(x.实得))).size,
            死轴,
            活轴: 合并.filter((x) => x.动).map((x) => x.轴),
            轴: 合并,
            判: 死轴.length === 入数
              ? (注入别的点
                  ? '测不到：本探针只注入 reg0..，而这个程序要注入的是 ' + (注记区.match(/reg1[345]\b/g) || ['别的寄存器'])[0] + '（注释里写明）——不是它没读输入'
                  : '全死：两组基线（全0/全1）各逐轴试过 ' + JSON.stringify(试值) + '，输出都不动——程序没读输入')
              : 死轴.length
                ? '部分死：' + 死轴.join(' ') + ' 两组基线下都不动'
                : '都活着',
            注意: '两组基线是为了绕开「多输入互相耦合」：某些轴在全0时会被别的轴的无效值压住。仍不动才判死。',
          }
        }

        if (a['全部'] === true) {
          let 全 = []
          try { 全 = readdirSync(join(dir, 'progs')).filter((f) => f.endsWith('.wu')).sort() } catch (error) {
            return { ok: false, error: '读不到 progs/' }
          }
          const 名s = 全.map((f) => f.replace(/\.wu$/, '')).slice(0, lim)
          const 表 = []
          for (const n of 名s) 表.push(await 查一(n))
          表.sort((x, y) => (y.死轴 ? y.死轴.length : 0) - (x.死轴 ? x.死轴.length : 0))
          const 全死 = 表.filter((x) => x.判 && x.判.startsWith('全死'))
          const 部分死 = 表.filter((x) => x.判 && x.判.startsWith('部分死'))
          return {
            ok: true, dir, 模式: '全部', 跑了: 表.length,
            全死: 全死.length, 部分死: 部分死.length,
            全死清单: 全死.map((x) => x.程序),
            部分死清单: 部分死.map((x) => x.程序 + '(' + x.死轴.length + '/' + x.入数 + ')'),
            表,
            判据: '逐轴单变：只把 reg i 从 0 改成 9，其余保持 0，比输出。输出完全不动的轴＝死轴（该输入没接到任何地方，或被后面覆盖）。全部轴都死 = 程序没读输入。',
            口径: '会跑程序。不看 check 说什么，只看行为。每组输入跑一次，入数×2+3 次调用。',
          }
        }

        const 名 = String(a['程序'] || '').replace(/\.wu$/, '').trim()
        if (!名) return { ok: false, error: '缺 程序（或给 全部:true）' }
        return { ok: true, dir, ...(await 查一(名)), 口径: '会跑程序。逐轴单变，输出不动即为死轴。' }
      },
    }],
  }
}

export default createFeature
