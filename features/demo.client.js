// 客户端子功能模块契约（2026-12-09）
// 宿主把本文件当 ES 模块发给浏览器；client 侧用 __ossSubfeature.mountModule(名字) 动态 import。
// 契约：export function mount(container) -> 返回 dispose()
//   容器由调用方给，模块只管往里加东西；卸载时模块必须自己收干净（DOM / 监听 / rAF）。

export function mount(container) {
  const box = document.createElement('div')
  box.textContent = 'client-feature 0'
  box.style.cssText = 'padding:8px 12px;border-radius:8px;background:rgba(0,0,0,.72);'
    + 'color:#fff;font:12px/1.5 system-ui;pointer-events:none'
  container.appendChild(box)

  let n = 0
  let raf = 0
  let alive = true
  const tick = () => {
    if (!alive) return
    n += 1
    box.textContent = 'client-feature ' + n
    raf = window.requestAnimationFrame(tick)
  }
  raf = window.requestAnimationFrame(tick)

  const onResize = () => { box.textContent = 'client-feature ' + n + ' (resize)' }
  window.addEventListener('resize', onResize)

  // 这个函数就是这套机制的验收标准：三笔账（节点 / 监听 / rAF）一笔都不能漏。
  return function dispose() {
    alive = false
    window.cancelAnimationFrame(raf)
    window.removeEventListener('resize', onResize)
    if (box.parentNode) box.parentNode.removeChild(box)
  }
}
