# 操控能力 · 历代理解传承
#
吾语的第三条腿：不是壳网（记忆）、不是诊断（体检），是**手脚**——能不能碰真机。
#
为什么单独一份：
诊断/壳网都在"吾语自己的场"里转；操控层一旦越界，碰的是宿主的硬盘、键盘、剪贴板。
这一层的事实最容易被人按"库力晶名字"猜错，所以单独立档。
#
规矩跟另外两份一样：每代在末尾追加一节，不改上一代；没实测的判断不许写成"看到了什么"。

## 一、它是什么（先给结论）

  qiyuan.exe 是插件 spawn 的**子进程**，继承宿主权限，DSH 沙箱管不到它。
  ⟹ 操控层碰的是**真机**，不是模拟层。（2026-12-09 实测：写 `D:\` 写出去了、读 System32 读得出来。）

  这不是 bug，是形态：**插件天生就是一个不受沙箱约束的执行器**。
  所以安全不能指望宿主沙箱，只能靠解释器自己的闸（见第六节）。

## 二、操控层的四种入口（别当成"一层 API"）

  ① `sys:<动词>`        原语直调 → 最后都汇到 `syscall_exec(verb, param)`
  ② `sys:push(<域>, …)` 多态别名：print / run / command / file / log / clipboard / key / screen / screenshot…
  ③ `quark_explore(<域>, …)`：file / dir / clipboard / screen / info…
  ④ 库力晶               只是 ①②③ 的**包装**（安_统一操作 / 助手日常工具箱 / CT 系列…）

  ★ 第三条最容易搞错：**库力晶不是能力层，原语才是。** 一个库力晶能做的事，拆开都是原语。
    实测口径：库力晶约 600 条定义，被程序引用约 180 条，真当能力用 57 条（见 `库状态sssss.txt`）。

## 三、能力分三级（真 / 半真 / 假）

  【真】碰得到、有结果
    · 执行：`run_command` / `run_process` / `kill_process` / `http_post` / `push(run|command, …)`
      实现：`system()`（现走统一闸）+ `push(run)` 用 `CreateProcessW`
    · 文件：`file_write / file_append / file_delete / file_move / file_copy / list_dir / explore(file) / file_exists`
      实现：`_wfopen` / `CopyFileW` / `MoveFileW` / `DeleteFileW` / `FindFirstFileW`
    · 桌面：`type_text / press_key / hotkey / mouse_click / mouse_move / clipboard / screen_info / window_find / window_show`
      实现：`SendInput` / `keybd_event` / `OpenClipboard` / `FindWindowW` / `ShowWindow`

  【半真】有实现但结果打折
    · `screenshot`：只是 `system("start ms-screenclip:")` 调起系统截图工具，**拿不到画面文件**
    · `http_post`：本质是 `curl`，没 curl 就失败；没有 http_get/WebSocket
    · `contrast`：名字像比较，实际是 `file_exists`（只往壳网存 true/false，不写寄存器）

  【假】看着危险，其实只动吾语自己的场
    · `crystallize(log, …)`（只进壳网）、`shell_find / recall / weigh / vset / vget / vclear`
    · `fuse / oscillate / leap / cross / confound`（只改场状态）、`diagnose / watch`

## 四、五个实测过的坑（照着记，别重复踩）

  1. **`push(run, …)` 的输出看不到**：命令被拼成 `cmd /c <你的命令> > sys_cmd_out.txt 2>&1`
     ⟹ echo 的结果进了文件，**不在终端**。这就是一堆样本"echo 衰1 没有输出"的真正原因。
     要看得见，用 `run_command` 或读 `sys_cmd_out.txt`。
  2. **`run_command` 参数带空格必须加引号**：`sys:run_command("cmd /c echo X")`。
     不加引号会被词法器按空格切碎 → `[FATAL] 未知力晶: cmd` → `[停止]`，整个程序不跑。
  3. **`explore` 的绝对路径带空格读不到**（静默、槽位不变）；无空格正常。
  4. **`clipboard` 读不是"只读"**：读到内容会 `crystal_save(text)` 进壳网；写会 `EmptyClipboard()` 先清空。
  5. **`screenshot` 没有文件产物**（见上）；要用截图得自己接系统工具，别指望 `sys:screenshot_save` 之类。

## 五、宿主闸（2026-12-09 装，唯一开关）

  `QIYUAN_DENY_OS`：未设/1 = 只禁桌面类（**默认**）｜2 = 再禁执行类（含 push(run)）｜3 = 再禁写盘类｜0 = 全放行
  `QIYUAN_ALLOW_DESKTOP=1` 单独开桌面类。

  闸装在三个点，不是每个原语各写一遍：
    ① `syscall_exec()` 之前按 verb 判类（覆盖 file_*/run_command/screenshot/hotkey/mouse_* 等）
    ② `system()` 宏包装（覆盖所有 shell 逃逸；`chcp`/`tasklist` 内部命令放行）
    ③ `push(run/command)` 的 `CreateProcessW` 与剪贴板读/写各补一道

  被拦输出：`[错误] 危险原语被宿主闸拦下: sys:<原语>（类别=…）` + 放行方法。
  **已知缺口**（明说）：读盘类完全无闸（`explore` 能读 System32）；没有编译期剥离；没有按名白名单。
  完整清单与缺口：`../危险原语清单sssss.txt`。

## 六、怎么自己验一个操控原语（三步，不用猜）

  1. 写最小程序：`痛苦 then sys:<原语>(<参数>) then 系统:console_print("END") then`
  2. 看两处：终端有没有 `[错误]/[FATAL]/[停止]`；**副作用**（文件在不在、内容对不对、寄存器 get 出来是多少）
  3. 换一档 `QIYUAN_DENY_OS` 再跑一次 —— 分清"原语不行"还是"被闸挡了"

## 七、留给后人的话

  · 判"能不能碰 OS"看 `危险原语清单sssss.txt`，别按库力晶名字猜。
  · 判"这个库能不能用"看 `库状态sssss.txt`（在用力晶 57 条、6 个库）。
  · `push(run)` 的输出在文件里，不在终端 —— 这条能省你半天。
  · 想让分发包安全：启动器固定 `QIYUAN_DENY_OS=2`；桌面类不要开。

## 八、这一刻的现场（2026-12-09 00:xx）

  · main.c 约 10085 行；`api=0.2.1`
  · 操控原语入口：`syscall_exec` 一处汇聚；shell 逃逸全走一个宏闸
  · 默认档：桌面类关、执行类开、写盘类开、读盘类无闸
  · 未做：读盘闸、编译期剥离、按名白名单、截图取文件

## 补记（2026-12-09 深夜）

  · 宿主闸已扩到 4 级：1 桌面（默认）｜2 执行｜3 写盘（含 `crystallize(file)`）｜4 读盘。
  · `QIYUAN_TRACE=1` 统一格式：`TRACE <力晶> (<库名|native>)`，纯 stderr，一个正则可解。
  · 想算「谁真的在用」，必须用这个 trace，别再拿「名字在源码里出现过」当用量。

  ==============================
  补记（2026-12-10 · 0.2.19）
  ==============================

  · **TRACE 现在只有一个打点**：链执行器的 `then` 结算处、`syntax_execute` 之前。
    原生动作一行一个；库调用由 `is_imported` 分支负责（带库名），两处用 `is_imported` 互斥，不再双打。
  · 已知残留：库调用**展开体内部**的动作也会各出一行；要压掉得给 `__FORCE_BEGIN__` 配一个真正发射的
    `__FORCE_END__` + 展开深度（布尔值不够，嵌套库会提前清零）。
  · 2026-12-10 12号：该残留已修（0.2.24）——展开时发射 `__FORCE_END__`，执行器维护 `g_expand_depth`，
    TRACE 只在深度 0 打；循环回跳处复位深度防泄漏。实测：判定_比只出「判定_比 (库名)」+ 外层动作。
  · **`sys:weigh` 紧跟 math/explore/crystallize 时会被整条跳过**（main.c 8337，历史 hack）。
    语义没动（改它诊断全变），但现在会打一条告警进 `warnings[]`。⟹ 想真正减压，别把 weigh 紧跟在数据动作后面。
  · 每次运行结束，stderr 必有一行 `[DONE] results=… asserts=失败/总数 delta=… truncated=…`；
    `qiyuan --help` 列全部环境变量与硬限制（单 token ≤255、不读 stdin）。
  · 程序内查帮助：`sys:help(math|loop|assert|result|trace|gate|all)`。

  📦#[Ω-操控·补记]{核:trace唯一打点·weigh静默跳过已告警·[DONE]·--help,∇P:.86,源:2026-12-10}
