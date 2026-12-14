// 只读门：子功能通过 `host.moduleUrl('world.mjs')` 拿到的是**这一份**，不是能写盘的 world.mjs。
//
// 【为什么要有它】2026-12-10 prober 实测（bug6）：旧的「窄 host」只是不给便利函数，
//   但 `needs` 里一写 `moduleUrl`，模块就能 `import(moduleUrl('world.mjs'))` 拿到
//   createWorld + save() —— 等于绕过 needs 白名单，直接拿到写路径。白名单挡的从来不是能力。
//
// 【做法】不让它拿到能写的那份：
//   ① createWorld 包一层，返回一个 Proxy：写方法一律抛错；② save/compact/规则增删也抛。
//   ③ 读方法（get/all/list/deltas/checksum/replayTo/…）原样放行 —— 子功能的正当用途都是"看"。
//
// 【没挡住的，如实写在这里】这不是真沙箱：模块仍能 `import('node:fs')` 直接改文件。
//   它挡的是"顺手乱写"，不是"存心破坏"。真隔离要靠进程边界，不是 Proxy。
import * as W from './world.mjs'

const 写方法 = new Set([
  'add', 'update', 'remove', 'edit', 'save', 'saveAnchors', 'saveImmunity',
  'compact', 'setActor', 'addRule', 'removeRule', 'importChunk', 'setLoadedChunks',
])

function 只读(world) {
  if (!world || typeof world !== 'object') return world
  return new Proxy(world, {
    get(target, prop) {
      const v = target[prop]
      if (typeof v === 'function' && 写方法.has(String(prop))) {
        return () => { throw new Error('这是只读世界视图：' + String(prop) + ' 属写路径，子功能不许调用（要写请改插件本体）') }
      }
      return typeof v === 'function' ? v.bind(target) : v
    },
  })
}

// 【2026-12-11 补】只读包装必须能单独调用：子功能走的是 `host.worldFor` → `placeWorldFor`，
//   而 placeWorldFor 命中内存缓存时**直接返回那个可写的世界**，createWorld 根本没被调用 ⟹
//   下面的 Proxy 不生效（prober2 实测：add/update/edit/compact 全部"拦住:false"，
//   它还借 remove 的落盘把一条不该落盘的实体写进了世界）。所以把包装函数单独导出，
//   让 host.worldFor 对"缓存命中的世界"也包一层。缓存命不命中，都得是只读视图。
export function readOnlyView(world) { return 只读(world) }

export function createWorld(opts) {
  return 只读(W.createWorld(opts))
}

// 其余导出（decodeCanonical / checksumOf 等纯函数）原样透传
export * from './world.mjs'
