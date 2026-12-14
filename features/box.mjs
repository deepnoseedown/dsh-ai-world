// 共用口径：域（改哪份代码）与 箱（交给谁）。意见箱与名册都 import，避免两份实现漂移。

export function 算域(意见, 实体, 类型) {
  const 文 = String(意见 || '')
  const id = String(实体 || '')
  const ty = String(类型 || '')
  // call 要词边界，否则 recall 会被当成 call 模式
  if (/(?<![a-z])call(?![a-z])|并行|场|寄存器|力晶|库/.test(文)) return '程序'
  if (/标签|出处|抽取|准入|段/.test(文)) return '知识段'
  if (/壳网|派生|导入|导出|recall|对账/.test(文)) return '壳网'
  if (/编号|领|交活|租约|意见箱|名册|上限/.test(文)) return '派活'
  if (/坐标|布局|place|格/.test(文)) return '布局'
  if (/attest|settle|裁定|验过/.test(文)) return '验证账'
  if (/^section/i.test(id) || ty === 'section') return '知识段'
  if (/^app[-_]|^功能/i.test(id) || ty === 'feature') return '程序'
  if (/^(子榜|工位)/.test(id)) return '派活'
  if (/^(chronicle|碑)/.test(id)) return '知识段'
  if (/^plugin-audit/i.test(id) || ty === 'plugin') return '派活'
  return '知识段'
}

// 箱＝交给谁（与域正交）。判据是「改哪份东西才解决」，不是关键词像不像：
//   解释器 = 改 qiyuan.exe / main.c；吾语 = 改场程序与判据；插件底 = 改 index.js/wire/features；数据 = 只改标签/出处/坐标。
export function 算箱(意见, 实体, 类型) {
  const 文 = String(意见 || '')
  // 【2026-12-14 lead8·用户裁定：箱只留两个】
  //   解释器 = 只改 qiyuan.exe / main.c / 各种库sss 才解决（那边按 内核 / 库与索引 / 验收 三位分工）；
  //   其余全部 = 世界侧（场程序与判据、插件代码 index.js/wire/features、标签数据、布局都在世界侧）。
  //   世界侧内部不再用箱切，走工位专长域：1 验证账 · 2 程序 · 3 壳网 · 4 知识段 · 5 布局 · 7 派活。
  //   旧的三桶（吾语/插件底/数据）降级成标签：还是能写，但不再当「交给谁」用。
  /* 2026-12-14 lead（地基修正）：判据是「改哪份东西才解决」，不是「像不像」。
     改前把 recall / explore / file_content_slot / read_limit 这些**动词名**也当成了解释器信号，
     结果「写一个用壳网检索的吾语程序」这类单子全被判进解释器箱（我一次投错 8 条）。
     现在只留**强信号**：真源文件名、产物名、以及只有 main.c 才有的东西。 */
  // 【2026-12-15 前缀修正】正文里任意位置出现「解释器:」也算解释器箱——原判据要求 ^ 开头，
  //   而主观意见常写成「回归:解释器:reg14注入…」这种带前置词的形态，结果被算进世界侧（用户实测 27 里那 2 条）。
  if (/解释器[:：]|qiyuan|main\.c|解释器源码|编译器|字节码|importnodes|importchains|分字段|sys:|原语|api\s*0\.|力晶|库力晶|重名/i.test(文)) return '解释器'
  return '世界侧'
}
