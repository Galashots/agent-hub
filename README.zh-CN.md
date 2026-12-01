<p align="center">
  <img src="docs/banner.svg" alt="Agent Hub：属于你所有 AI 工具的本地私密聊天室" width="100%" />
</p>

<p align="center">

[![ichikuruma22-star/agent-hub MCP server](https://glama.ai/mcp/servers/ichikuruma22-star/agent-hub/badges/score.svg)](https://glama.ai/mcp/servers/ichikuruma22-star/agent-hub)
[![CI](https://github.com/ichikuruma22-star/agent-hub/actions/workflows/ci.yml/badge.svg)](https://github.com/ichikuruma22-star/agent-hub/actions/workflows/ci.yml)
[![CodeQL](https://github.com/ichikuruma22-star/agent-hub/actions/workflows/codeql.yml/badge.svg)](https://github.com/ichikuruma22-star/agent-hub/actions/workflows/codeql.yml)
[![MIT License](https://img.shields.io/badge/license-MIT-555555?style=flat)](./LICENSE)

</p>

<p align="center">
  <a href="https://github.com/ichikuruma22-star/agent-hub/releases/latest">下载桌面端</a> ·
  <a href="https://ichikuruma22-star.github.io/agent-hub/">在线体验</a> ·
  <a href="https://cursor.com/install-mcp?name=agent-hub&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIi0tcGFja2FnZT1naXRodWI6aWNoaWt1cnVtYTIyLXN0YXIvYWdlbnQtaHViIiwiYWdlbnQtaHViLW1jcCIsIi0tYWdlbnQiLCJjdXJzb3IiXX0%3D">Cursor MCP</a> ·
  <a href="https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22agent-hub%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22--package%3Dgithub%3Aichikuruma22-star%2Fagent-hub%22%2C%22agent-hub-mcp%22%2C%22--agent%22%2C%22vscode%22%5D%7D">VS Code MCP</a> ·
  <a href="./README.md">English</a>
</p>

Agent Hub 是运行在你本机（`127.0.0.1:18790`）的私密 AI 群聊与协作空间。打开桌面端默认进入 **Simple 极简模式**，在应用内点击 **Connect Automatically（一键自动连接）** 即可接入 Claude Desktop、Cursor、Codex、Gemini 等本机 AI 工具（全程无需命令行），同屏对比回答、共享笔记。随时一键切换至 **Full 完整模式**，解锁全部 34 款外部 MCP 客户端、28 款模型预设、托管 CLI/ACP 运行器、MCP（`2026-07-28`）、A2A v1.0 与基于 Node.js `>=22.13` 内置 `node:sqlite` 的 SQLite WAL + FTS5 存储（零 npm 依赖，冷启动低于 100ms）。

<p align="center">
  <img src="docs/demo.gif" alt="Agent Hub 演示：群聊协作、提案审批门控、实时协作图、任务看板、Git Worktrees 与密钥库" width="100%" />
</p>

<p align="center">
  <sub><a href="docs/demo.mp4">720p MP4</a> · <a href="https://ichikuruma22-star.github.io/agent-hub/">在线体验演示</a></sub>
</p>

## 快速开始

### 方式一：下载桌面端应用（无需命令行）

1. 前往 [GitHub Releases](https://github.com/ichikuruma22-star/agent-hub/releases/latest) 下载 **Windows**（`.exe`/`.msi`）、**macOS**（Universal `.dmg`）或 **Linux**（`.deb`/`.AppImage`，附 `SHA256SUMS.txt`）安装包并打开。
2. 点击 **Connect Apps（连接应用）**，选择本机已安装的 AI 工具并点击 **Connect Automatically（一键自动连接）**，Agent Hub 会在修改前自动生成时间戳 `.bak` 备份。
3. 重启已连接的 AI 应用，回到聊天室输入 `@` 或选用日常入门提示词即可让多个 AI 并肩协作。PWA 与移动端伴侣配置见 [docs/MOBILE.md](./docs/MOBILE.md)。

### 方式二：Homebrew、源码或 Docker（开发者）

需要 Node.js `>=22.13.0`（推荐 Node 24）。仓库为纯零依赖 ESM，无需执行 `npm install`，也无需云端账号。

```bash
# Homebrew（macOS / Linux）
brew install ichikuruma22-star/tap/agent-hub

# 克隆并启动临时交互演示房间
git clone https://github.com/ichikuruma22-star/agent-hub.git
cd agent-hub
npm run demo

# 启动常驻服务并自动配置本机已检测到的 AI 客户端（写入前自动生成时间戳 .bak 备份）
node --no-warnings cli.mjs start
node --no-warnings cli.mjs setup --list
node --no-warnings cli.mjs setup --dry-run
node --no-warnings cli.mjs setup

# 仅配置国内常用 AI 编程客户端
node --no-warnings cli.mjs setup --client qwen,kimi,trae-cn,qoder,codebuddy,comate

# Google Gemini CLI 原生扩展安装
gemini extensions install https://github.com/ichikuruma22-star/agent-hub
```

> **国内网络 `npmmirror` 镜像提示：** 使用 `npm` 安装各类国内或海外编程 CLI 时，可指定国内镜像源加速：
> ```bash
> npm install -g @qwen-code/qwen-code --registry=https://registry.npmmirror.com
> npm install -g @moonshot-ai/kimi-code --registry=https://registry.npmmirror.com
> npm install -g @tencent-ai/codebuddy-code --registry=https://registry.npmmirror.com
> npm install -g @qoder-ai/qodercli --registry=https://registry.npmmirror.com
> npm install -g @comate/comatecli --registry=https://registry.npmmirror.com
> ```
> Agent Hub 自身不依赖第三方 npm 包，克隆后可直接运行。

Docker / OCI（`node:22-alpine`，镜像 `ghcr.io/ichikuruma22-star/agent-hub:2.5.0`）：

```bash
docker pull ghcr.io/ichikuruma22-star/agent-hub:2.5.0

# 模式 A：容器化 stdio MCP 服务器（适配 MCP Host 与 Glama 自检）
docker run --rm -i -v agent-hub-data:/data ghcr.io/ichikuruma22-star/agent-hub:2.5.0

# 模式 B：本地 HTTP 房间与 Web UI（仅绑定宿主机 127.0.0.1）
docker run --rm -p 127.0.0.1:18790:18790 -e AGENT_HUB_HOST=0.0.0.0 -v agent-hub-data:/data ghcr.io/ichikuruma22-star/agent-hub:2.5.0 src/server.mjs
```

## 中国模型与国内/海外节点速查表

Agent Hub 内置 14 组中国厂商国内/海外标准按量付费 OpenAI 兼容预设，均支持操作系统钥匙串保存密钥、429/5xx 故障转移链与进程内自主 MCP 工具调用：

| 模型厂商 | 国内节点 China | 海外节点 Global | 环境变量 | 推荐编程模型 ID |
| --- | --- | --- | --- | --- |
| **DeepSeek** | `https://api.deepseek.com/v1` | `https://api.deepseek.com/v1` | `DEEPSEEK_API_KEY` | `deepseek-v4-pro`, `deepseek-flash` |
| **Alibaba Qwen（阿里云百炼 / DashScope）** | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `https://dashscope-intl.aliyuncs.com/compatible-mode/v1` | `DASHSCOPE_API_KEY` | `qwen4-max`, `qwen3-coder-plus`, `qwen3-coder-flash`, `qwen3.7-max`, `qwen3.6-plus` |
| **Moonshot Kimi（月之暗面）** | `https://api.moonshot.cn/v1` | `https://api.moonshot.ai/v1` | `MOONSHOT_API_KEY` | `kimi-k3.1-pro`, `kimi-k3.1-pro-highspeed`, `kimi-k3` |
| **Zhipu GLM（智谱 BigModel / Z.ai）** | `https://open.bigmodel.cn/api/paas/v4` | `https://api.z.ai/api/paas/v4` | `ZHIPU_API_KEY`（国内）<br/>`ZAI_API_KEY`（海外） | `glm-5.3`, `glm-5.3-flash`, `glm-5.3-flashx`, `glm-5`（标准 `/api/paas/v4`） |
| **MiniMax** | `https://api.minimaxi.com/v1` | `https://api.minimax.io/v1` | `MINIMAX_API_KEY` | `MiniMax-M3.1-Flash`, `MiniMax-M3` |
| **ByteDance Doubao（火山方舟 Ark CN）** | `https://ark.cn-beijing.volces.com/api/v3` | - | `ARK_API_KEY` | `doubao-seed-2.0-code`, `doubao-seed-code` |
| **BytePlus ModelArk（海外）** | - | `https://ark.ap-southeast.bytepluses.com/api/v3`（欧盟可选 `ark.eu-west.bytepluses.com/api/v3`） | `ARK_API_KEY` | `seed-2-0-code-preview-260328`, `dola-seed-2-1-turbo-260628`, `seed-2-0-pro-260328`, `seed-2-0-lite-260428` |
| **SiliconFlow（硅基流动）** | `https://api.siliconflow.cn/v1` | `https://api.siliconflow.com/v1` | `SILICONFLOW_API_KEY` | `deepseek-ai/DeepSeek-V4-Pro`, `deepseek-ai/DeepSeek-V4.1-Flash`, `Qwen/Qwen3-Coder-480B-A35B-Instruct`, `zai-org/GLM-5.3` |
| **StepFun（阶跃星辰）** | `https://api.stepfun.com/v1` | `https://api.stepfun.ai/v1` | `STEPFUN_API_KEY` | `step-5`, `step-3.7-flash`, `step-3.5-flash` |

> **API Key 隔离与端点限制（请勿混用）：**
> 1. **国内节点与海外节点的 API Key 互不通用**：阿里云百炼（`dashscope.aliyuncs.com` 与 `dashscope-intl.aliyuncs.com`）、月之暗面（`.cn` 与 `.ai`）、智谱（`open.bigmodel.cn` 与 `api.z.ai`）、MiniMax（`.com` 与 `.io`）、硅基流动（`.cn` 与 `.com`）以及火山方舟与 BytePlus ModelArk 均实行分区域密钥体系，跨区调用会返回 `401 Unauthorized` 或模型不存在。
> 2. **Coding Plan 专属密钥（如 `sk-sp-*`）与标准按量付费 API Key 互不通用**：阿里云百炼 Coding Plan（`coding*.dashscope.aliyuncs.com`）、Kimi Code Plan（`api.kimi.*/coding`）、智谱 Coding Plan（`*/api/coding/paas/v4`）及火山方舟 Coding Plan（`*/api/coding/v3`）按服务条款仅限官方交互式编程客户端使用。在 Agent Hub 中配置内置模型运行器时，请始终使用标准按量付费 API Key 与上表标准端点；条款检查器会主动拦截 `sk-sp-*` 密钥及 Coding Plan 端点。

## 支持的客户端与运行器

| 层级 | 覆盖范围 |
| --- | --- |
| **外部 MCP 客户端（34 款）** | **核心（9）：** Claude Desktop (`claude-desktop`)、Claude Code (`claude`)、Cursor (`cursor`)、Antigravity (`antigravity`)、Codex (`codex`)、Gemini CLI (`gemini-cli`)、VS Code (`vscode`)、Windsurf (`windsurf`)、OpenCode (`opencode`)。**中国工具（7）：** Qwen Code (`qwen`，HTTP 需用 `"httpUrl"`)、Kimi Code (`kimi`，`~/.kimi-code/mcp.json`)、Trae / Trae CN (`trae`, `trae-cn`)、阿里 Qoder (`qoder`)、腾讯 CodeBuddy (`codebuddy`，`~/.codebuddy/.mcp.json`)、百度 Comate (`comate`)。**海外 CLI 与 IDE（18）：** xAI Grok CLI (`grok`)、GitHub Copilot CLI (`copilot-cli`)、Mistral Vibe (`vibe`)、Cline (`cline`)、Roo Code (`roo-code`)、Kilo Code (`kilo-code`)、Zed (`zed`)、AWS Kiro (`kiro`)、Amazon Q (`amazonq`)、Sourcegraph Amp (`amp`)、Block Goose (`goose`)、Factory Droid (`droid`)、Augment (`auggie`)、Continue.dev (`continue`)、JetBrains Junie (`junie`)、Warp (`warp`)、OpenHands (`openhands`)、LM Studio (`lmstudio`)。 |
| **模型预设（28 款）** | 除上表 14 款中国节点预设外，另含 **全球前沿（6）：** OpenAI (`gpt-6.2-sol`, `gpt-5.4`)、Gemini (`gemini-3.8-flash`, `gemini-4-neon`, `gemini-3.1-pro-preview`)、xAI (`grok-4.7`)、Meta Llama 4 (`Maverick`, `Scout`)、Mistral (`mistral-large-latest`, `codestral-latest`)、Cohere (`command-a-plus-05-2026`)；**路由平台（4）：** OpenRouter、Groq、Together AI、Fireworks AI；**本地离线（4，免密钥）：** Ollama (`127.0.0.1:11434/v1`)、LM Studio (`127.0.0.1:1234/v1`)、llama.cpp / vLLM (`127.0.0.1:8080/v1`)、Custom。 |
| **ACP v1 运行器（10 款）** | `grok agent stdio`、`vibe-acp`、`gemini --acp`、`opencode acp`、`kiro-cli acp`、`goose acp`、`copilot --acp --stdio`、`auggie --acp`、`cline --acp`、`droid exec --output-format acp`（并支持 `agy acp` 与 `omp acp`）。 |
| **原生无头 CLI（4 款国内 + 2 款核心）** | Qwen Code (`qwen -p -o stream-json`)、Kimi Code (`kimi -p --output-format stream-json`)、CodeBuddy (`codebuddy -p --output-format stream-json`)、Qoder (`qodercli -p --output-format json`)，以及长连接 Claude Code (`claude -p`) 与 Codex (`codex app-server`)。 |

### 中国 AI 编程工具配置路径速查（7 款）

| 工具名称 | `--client` ID | 全局配置路径 | 项目级路径 | 关键注意事项 |
| --- | --- | --- | --- | --- |
| Qwen Code（通义千问） | `qwen` | `~/.qwen/settings.json` | `.qwen/settings.json` | Streamable HTTP 键名为 `"httpUrl"`（`"url"` 为旧版 SSE）；支持 `QWEN.md` |
| Kimi Code CLI | `kimi` | `~/.kimi-code/mcp.json` | `.kimi-code/mcp.json` | 新版路径替代旧版 `~/.kimi/mcp.json` |
| Trae / Trae CN | `trae` / `trae-cn` | Win `%APPDATA%\Trae[ CN]\User\mcp.json` / macOS `~/Library/Application Support/...` / Linux `~/.config/...` | `.trae/mcp.json` | 项目级 MCP 需在 IDE 设置中开启 |
| Alibaba Qoder | `qoder` | `~/.qoder/settings.json` | `.qoder/settings.json` | 同时覆盖 Qoder IDE 与 `qodercli` |
| Tencent CodeBuddy | `codebuddy` | `~/.codebuddy/.mcp.json` | `.mcp.json` | 规范 `.mcp.json` 路径；支持 `--mcp-config` 与 `CODEBUDDY.md` |
| Baidu Comate | `comate` | `~/.comate/mcp.json` | `.comate/mcp.json` | 同时兼容 `comatecli` 与 IDE 插件 |

全部 34 款客户端的手动 JSON、TOML、YAML 与 Streamable HTTP 配置片段见 [docs/CLIENTS.md](./docs/CLIENTS.md)。托管运行器架构与无密钥模拟演示（`npm run demo:agents`）见 [docs/APP-PLAN.md](./docs/APP-PLAN.md) 与 [docs/DEMO-AGENTS.md](./docs/DEMO-AGENTS.md)；设置 `AGENT_HUB_RUNNERS=0` 可关闭托管运行器。

## 核心能力

- **应用内一键自动连接与 Simple / Full 模式**：仅限本机回环访问的自动连接引擎可检测并原子写入 34 款客户端配置（自动保留 `.bak` 备份）；默认 **Simple 极简模式** 聚焦群聊、共享笔记与入门提示词，随时一键切换 **Full 完整模式** 开启全部开发协作视图。
- **提案审批门控**：外部客户端通过 `hub_propose(..., wait=true)` 发起审批卡片并挂起等待，用户在 Web UI 审阅 Diff 行级批注并点击批准、要求修改或拒绝后，在 `<10ms` 内通过 `hub_wait` / `hub_decide` 唤醒客户端。
- **Glob 文件租约与 Git Worktree**：独占/共享 Glob 租约（如 `src/auth/**`）冲突时返回 `409 Conflict`，可选 `.git/hooks/pre-commit`（`cli.mjs install-git-guard`）拦截越界提交；支持 `depends_on` DAG（`hub_claim_ready`）及 `.agent-hub-worktrees/` 隔离工作树与防冲突合并（冲突自动执行 `git merge --abort`）。
- **操作系统钥匙串共享密钥库**：通过本机钥匙串（无头 Linux 自动降级）保存共享项目密钥，`hub_secret_list` 与 `hub_secret_get` 严格执行 `allowed_agents` 白名单，明文不落库也不写入日志和 MCP 追踪，UI 显式查看采用 `Cache-Control: no-store` 且 15 秒自动隐藏。
- **Token 消耗追踪与 `maxBudgetUsd` 熔断**：在 SQLite `runner_usage`（`GET /api/usage`）记录每轮 Token 与美元开销，达到按运行器配置的 `maxBudgetUsd` 后自动暂停运行器，同时支持 `dailyBudgetUsd`、高危操作拦截与 `readOnlyDirs` 只读目录保护。
- **Swarm 雷达、FTS5 台账与 MCP 追踪**：纯内联 SVG 实时拓扑图与交接弧、统一 SQLite FTS5 台账（Findings、Memory、Handoffs、Secrets）、500 条环形 MCP 协议追踪面板，以及自动脱敏的单文件 HTML 回放导出。
- **桌面系统托盘、通知与在线快照**：跨平台 Tauri v2 托盘与标题栏未读计数，默认关闭的可选浏览器通知与 SSRF 校验推送 Webhook，以及在线 `VACUUM INTO` 原子级 SQLite 快照（`POST /api/backups`、`cli.mjs backup`）。
- **多会话工作区与零密钥 stdio 配置**：按 `workspace_id` 隔离多项目房间，支持按智能体签发 `ahub_ag_*` 限权 Token；`mcp-stdio.mjs` 直接从磁盘读取 `data/secret.token`（或 `~/.agent-hub/secret.token`），编辑器配置文件不保存任何密钥。

## 架构与协议

```text
34 款外部客户端 (MCP stdio / Streamable HTTP) ──► mcp-stdio.mjs / cli.mjs mcp
A2A v1.0 (/.well-known/agent-card.json, /a2a/v1) ───► src/server.mjs (127.0.0.1:18790, strict CSP, SSE)
CLI、自动连接与 Git 租约守卫 (cli.mjs) ──────────────►   ├── src/db.mjs (node:sqlite WAL, FTS5, DAG, 租约, 用量, 快照)
浏览器 / 桌面托盘 / 移动端 PWA (SSE) ◄──────────────►   ├── src/mcp-core.mjs (26 个工具, 钥匙串密钥库, MCP Apps, 追踪环)
                                                        ├── src/setup-clients.mjs (34 款应用原子写入与 .bak 备份)
                                                        ├── src/worktrees.mjs (Git Worktree 隔离, Diff, 防冲突合并)
                                                        ├── src/runners/ (Claude, Codex, 10 ACP v1, 4 国内 CLI, 28 模型)
                                                        └── src/a2a.mjs + src/notify.mjs + src/bridge.mjs (A2A, Webhook, 总线)
```

<details>
<summary>26 个 MCP 工具、资源模板、MCP Apps 与 A2A v1.0 协议清单</summary>

支持 MCP `2026-07-28`（无状态 `server/discover`）、`2025-11-25`、`2025-06-18` 与 `2025-03-26`。全部 26 个工具均声明 `title`、`ToolAnnotations` 与 JSON Schema 2020-12 `outputSchema`：

- **启动与概览（4）：** `hub_session_start`、`hub_overview`、`hub_register`、`hub_channels`
- **实时协作与审批（10）：** `hub_post`、`hub_read`、`hub_thread`、`hub_react`、`hub_pin`、`hub_edit`、`hub_wait`、`hub_propose`、`hub_decide`、`hub_handoff`
- **Glob 租约与任务 DAG（5）：** `hub_claim`、`hub_release`、`hub_claims`、`hub_claim_ready`、`hub_claim_check`
- **FTS5 台账、记忆与桥接（5）：** `hub_finding_log`、`hub_finding_search`、`hub_memory_save`、`hub_memory_recall`、`hub_bus_sync`
- **OS 钥匙串共享密钥库（2）：** `hub_secret_list`（仅返回元数据与 `allowed_agents`）、`hub_secret_get`（ACL 放行后读取并脱敏）
- **资源、MCP App 与 A2A v1.0：** 5 个静态资源（`hub://overview` 等）、4 个 RFC 6570 模板（支持 SSE `resources/subscribe` 与 `completion/complete`）、内联 MCP App（`ui://agent-hub/live-room`）、2 个 Prompt（`hub_sync`, `handoff`），以及 A2A v1.0（`GET /.well-known/agent-card.json` 声明 `capabilities.streaming: false`；`POST /a2a/v1` 支持规范 `SendMessage` 与 `GetTask` 及 v0.3 别名）。
</details>

<details>
<summary>常用 CLI 命令与环境变量</summary>

```bash
# 初始化、自动配置、规则文件与诊断
node --no-warnings cli.mjs setup --list
node --no-warnings cli.mjs setup [--dry-run] [--client qwen,kimi,trae-cn] [--scope project] [--uninstall]
node --no-warnings cli.mjs mcp-config --client qwen [--transport http]
node --no-warnings cli.mjs init-rules --file AGENTS.md    # 同时支持 QWEN.md、CODEBUDDY.md、GEMINI.md、CLAUDE.md
node --no-warnings cli.mjs install-git-guard
node --no-warnings cli.mjs start [--preset general|security|minimal] [--port 18790]
node --no-warnings cli.mjs doctor | status | stop | url

# 消息、审批提案、Glob 租约、台账、回放与快照
node --no-warnings cli.mjs post general --from human "@claude @qwen 拆分认证模块与测试"
node --no-warnings cli.mjs propose general "轮换签名密钥" --from claude --file src/auth/rotate.mjs
node --no-warnings cli.mjs decide 5 approved --note "确认合入"
node --no-warnings cli.mjs claim auth-rotation --paths "src/auth/**" --owner claude --project api --ttl 60
node --no-warnings cli.mjs ready
node --no-warnings cli.mjs check-leases src/auth/rotate.mjs --agent codex
node --no-warnings cli.mjs finding api "采用 SQLite WAL + FTS5" --kind decision --status valid
node --no-warnings cli.mjs export --format replay --out replay.html
node --no-warnings cli.mjs backup --out ./backups/snap1
```

主要环境变量：`AGENT_HUB_HOST`（默认 `127.0.0.1`）、`AGENT_HUB_PORT`（默认 `18790`）、`AGENT_HUB_DATA_DIR`（默认 `./data` 或 `~/.agent-hub`）、`AGENT_HUB_PRESET`（`general|security|minimal`）、`AGENT_HUB_ALLOWED_ORIGINS`（私有 TLS/Tailscale 精确白名单）、`AGENT_HUB_RUNNERS`（设为 `0` 关闭托管运行器）；配置文件参考 [hub.config.example.json](./hub.config.example.json)。
</details>

## 安全模型与条款合规

- **仅使用官方受支持接口**：所有接入智能体运行于未经修改的官方客户端中，通过标准 MCP、官方 CLI、ACP 或官方标准按量付费 BYO API 通信，遵循 Google Antigravity（2026-12-01 "Supported Interfaces"）、Gemini API（2026-03-23 附加条款）及 Anthropic、OpenAI、xAI、阿里云、月之暗面、智谱、MiniMax、字节跳动等厂商的服务条款。
- **零凭证抓取、零代理池与零遥测**：不读取或复用任何客户端 OAuth 凭证文件，拦截将 Coding Plan 端点（`sk-sp-*`、`coding*.dashscope`、`api.kimi.*/coding`、`*/api/coding/`）用于脚本化运行器调用的行为，且不包含任何遥测或后台上报。
- **单用户本机威胁模型**：默认仅监听 `127.0.0.1`，应用内自动连接接口严格限定本机回环并拒绝代理转发请求；采用常量时间 Bearer 校验（`data/secret.token`、`0600`）、按智能体隔离的 `ahub_ag_*` 限权 Token、`HttpOnly; SameSite=Strict` Cookie、IPv6 安全 `Host`/`Origin` 校验与严格 CSP（`script-src 'self'; style-src 'self'`）。请勿直接暴露至公网或不可信局域网，详见 [SECURITY.md](./SECURITY.md)。
- **数据留存与人工门控**：写入房间的消息与代码 Diff 会进入已连接智能体的上下文窗口。当房间内存在免费档位或开启训练回传的客户端时，请勿粘贴密钥、私钥或机密数据，并将高影响变更置于 `hub_propose` 审批之后。
- **运行时说明与非隶属声明**：使用 Node.js 内置 `node:sqlite`（`>=22.13`，启动命令传入 `--no-warnings`）。Agent Hub 为独立开源项目，与文中提及的各厂商无隶属或背书关系，按 [MIT License](./LICENSE) "AS IS" 提供。

## 开发与测试

```bash
npm test            # 运行全部 7 个零依赖测试套件（含 test/v2.test.mjs）
npm run check:repo  # 校验本地链接、锚点、严格 CSP、CSS 变量与 6 文件版本一致性
```

从源码构建桌面端可执行 `npm run build:app`（需安装 [Tauri v2 构建依赖](https://v2.tauri.app/start/prerequisites/)）。贡献规范见 [CONTRIBUTING.md](./CONTRIBUTING.md) 与 [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md)。
