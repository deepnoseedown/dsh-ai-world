// claim 词面覆盖率、显式实体解析（纯只读；不含旧本地召回死代码）。
const normText = (s) => String(s || '').toLowerCase().replace(/[\s，。？！,?!、:：/\\|_·"'“”‘’（）()\[\]{}<>《》【】—\-]+/g, '')

function queryBigrams(q) {
  const s = normText(q)
  const all = []
  for (let i = 0; i + 1 < s.length; i += 1) all.push(s.slice(i, i + 2))
  // 去掉含高频虚词的 bigram，避免“不存在的/的问题/能不能/了没有”把垃圾问句撑过阈值
  const STOP_GRAM = /[的了呢吗嘛吧啊呀哦嗯是在有和与及或等中为把被给对从向到就也都还又很更最不没未别要会可让使这那哪些怎么怎样什么谁哪为何]/
  const content = all.filter((g) => !STOP_GRAM.test(g))
  return new Set(content.length ? content : all)
}

export function coverageOf(query, item) {
  const grams = queryBigrams(query)
  if (!grams.size) return 0
  const hay = normText([item.id, item.name, item.answer, item.why, item.source, item.ref].join(' '))
  let hit = 0
  for (const g of grams) if (hay.includes(g)) hit += 1
  return Math.round((hit / grams.size) * 1000) / 1000
}

export async function resolveExplicitEntity(host, dir, input) {
  const name = String(input || '').trim()
  if (!name) return { ok: false }
  const w = host.worldFor(dir, { world: await import(host.moduleUrl('world.mjs')) })
  const list = (w.list() || []).filter((e) => e && !e.removed)
  const idOf = (e) => String(e.id)
  const tagsOf = (e) => (Array.isArray(e.tags) ? e.tags.map(String) : [])
  let e = list.find((x) => idOf(x) === name)
  if (!e) e = list.find((x) => tagsOf(x).some((t) => t === name || t === '应用:' + name || t === '程序:' + name))
  if (!e) e = list.find((x) => idOf(x) === 'app-' + name || idOf(x) === '功能·' + name)
  if (!e) {
    const hits = list.filter((x) => tagsOf(x).some((t) => t === name || (name.length >= 4 && t.includes(name))))
    if (hits.length === 1) e = hits[0]
  }
  if (!e) return { ok: false }
  const tags = tagsOf(e)
  let title = tags.find((t) => /^(应用|用途|程序)[:：]/.test(t))
  if (!title) title = tags.find((t) => !/^(出自|@|链·|验[:：]|sf_prove[:：]|[vh][:：]?[0-9a-fA-F]*$|\d+(\.\d+)?$)/.test(t))
  if (!title) title = idOf(e)
  title = String(title).replace(/^(应用|用途|程序)[:：]/, '')
  return { ok: true, id: idOf(e), title: String(title).slice(0, 100) }
}
