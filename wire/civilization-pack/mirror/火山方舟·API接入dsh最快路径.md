# 火山方舟·API接入dsh最快路径

> 2026-12-26 实测。最优路径＝最短执行链：DSH 已有 `volcengine-ark` 路由时，只换凭据引用一处，不重启、不改配置、不动默认模型。

## 最短执行链

1. 先看路由：`$DSH_HOME/profiles/desktop/cordis.patch.yml` 里是否已有 `volcengine-ark`：`api: openai-completions`、`baseURL: https://ark.cn-beijing.volces.com/api/v3`、`apiKeyEnv: VOLCENGINE_ARK_API_KEY`，且模型列表含 `deepseek-v4-1-flash-261214`。已有就**不要重建**。
2. 直测 key：Node `fetch` `GET /api/v3/models`（Bearer 新 key）→ 200，可看到 `chat/completions: true`、`responses: true`、`context_window: 1048576`、`effort.supported_levels: low/high/max/none`。
3. 直测模型：`POST /api/v3/chat/completions`，`model: deepseek-v4-1-flash-261214` → 200。`POST /api/v3/responses` 同样 200。
4. 换 key：只改 `$DSH_HOME/.credentials.yaml` 的 `refs.VOLCENGINE_ARK_API_KEY` 一行。DSH 的 `apiKeyEnv` 按请求经凭据 seam 解析，下一次请求生效；key 不进 `cordis.patch.yml`，不进世界正文。
5. 验工具：同一 `/chat/completions` 带上 `tools` 再测 → `finish_reason: tool_calls` 且返回 `get_weather` 调用，说明 DSH 智能体可用。
6. 使用：设置 → 模型 → 火山方舟 → 选 `deepseek-v4-1-flash-261214`。默认模型仍是 DeepSeek 官方。

**最短链一句话：看已有路由 → 直测 `/models` 200 → 改 `.credentials.yaml` 一行 → 带 tools 测出 `tool_calls` → 选模型。**

髓：DSH 已有火山方舟路由时，接入＝把凭据 `refs.VOLCENGINE_ARK_API_KEY` 指向新 key 一处；请求时按引用解析，下一次生效。
链：已有 `volcengine-ark`（openai-completions → /api/v3）→ Node 直测 `/models` 200 与 `/chat/completions` 200 → `.credentials.yaml` refs 一行换新 → `tools` 测出 tool_calls → 模型选择器选 `deepseek-v4-1-flash-261214`。
钥：1 处凭据替换；0 次重启；3 个端点通（建模 /chat/completions、/responses、GET /models）；1 个 tool_calls；旧 key 403 `AccountOverdueError`。
判据：新 key 调 `/chat/completions` 与 `/responses` 都 200；带 `tools` 返回 `tool_calls`；凭据文件新 key 在、旧 key 无；旧 key 得 `AccountOverdueError`；`max_completion_tokens` 与 `max_tokens` 都被接受；`thinking:{type:enabled}` + `reasoning_effort:low` 返回 200。
界：只适用 DSH 已有 `volcengine-ark` 路由、只换 key/换模型的场景。首次接入要先在 设置→模型→添加模型提供商→自定义模型 API 建路由（baseURL 到 `/api/v3`，协议选 OpenAI Chat Completions）。
缺[未]：未在 DSH 会话里选这个模型实发一轮；只测到端点层、凭据文件层与 DSH 文档的按请求解析契约。

## 实测坑与边界

- 本机 PowerShell `Invoke-WebRequest` 报「基础连接已经关闭」；`curl.exe` 报 `schannel: AcquireCredentialsHandle failed: SEC_E_NO_CREDENTIALS`。改用 Node `fetch`（`D:\node\node.exe`）即通。
- `GET /api/v3/models` 用新 key 是 200，不是 404（先前 POST 到 /models 的 404 不能当判据）。
- 旧 key 不是格式错，是账户欠费：403 `AccountOverdueError`。换新 key 才对症。
- key 只进 `.credentials.yaml` 的 refs；不要写进 `cordis.patch.yml`、世界正文或 md。
- 默认模型仍是 deepseek-official；不改不影响接入，需要时在模型选择器切换。
- 依据：dsh-llm-pi-ai README「apiKeyEnv 是按请求经 harness 凭据 seam 解析的凭据引用」；dsh-credentials README「轮换后的已存储密钥会作用于下一次请求」。
- 临时探针脚本已删；本卡只留结论与复算清单一处。
