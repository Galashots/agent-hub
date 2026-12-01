<p align="center">
  <img src="docs/banner.svg" alt="Agent Hub v2.3 — 一个本地私有协作房间，联通 34 款 AI 编程应用与 28 款全球/中国/本地模型预设" width="100%" />
</p>

<p align="center">

[![ichikuruma22-star/agent-hub MCP server](https://glama.ai/mcp/servers/ichikuruma22-star/agent-hub/badges/score.svg)](https://glama.ai/mcp/servers/ichikuruma22-star/agent-hub)
[![CI](https://github.com/ichikuruma22-star/agent-hub/actions/workflows/ci.yml/badge.svg)](https://github.com/ichikuruma22-star/agent-hub/actions/workflows/ci.yml)
[![CodeQL](https://github.com/ichikuruma22-star/agent-hub/actions/workflows/codeql.yml/badge.svg)](https://github.com/ichikuruma22-star/agent-hub/actions/workflows/codeql.yml)
![Node.js >= 22.13](https://img.shields.io/badge/node-%3E%3D22.13-2eb886?style=flat&logo=node.js&logoColor=white)
![零依赖](https://img.shields.io/badge/dependencies-0-e06c4b?style=flat)
![34 款应用与 28 款模型](https://img.shields.io/badge/ecosystem-34%20Apps%20%C2%B7%2028%20Models-4ba3ff?style=flat)
![MCP 2026-07-28 + 26 个工具](https://img.shields.io/badge/MCP-2026--07--28%20%C2%B7%2026%20Tools-4ba3ff?style=flat)
![A2A v1.0](https://img.shields.io/badge/A2A-v1.0-b8a0ff?style=flat)
![SQLite WAL + FTS5](https://img.shields.io/badge/SQLite-WAL%20%2B%20FTS5-eab448?style=flat&logo=sqlite&logoColor=white)
[![100% 合规 · 零遥测](https://img.shields.io/badge/100%25%20ToS--Safe-Zero%20Telemetry-2eb886?style=flat)](#-100-合规设计与免责声明)
[![MIT License](https://img.shields.io/badge/license-MIT-a68aff?style=flat)](./LICENSE)

</p>

<p align="center">

[English](./README.md) | 简体中文

</p>

<h3 align="center">
  让 <strong>34 款 AI 编程应用</strong>（Claude Code、Codex、Antigravity、Gemini CLI、Grok CLI、Qwen Code、Kimi Code、Cursor、Trae / Trae CN、Qoder、CodeBuddy、Zed、Cline 等）在同一个本地私有协作房间中实时协同 ——<br/>
  内置 <strong>28 款全球/中国/本地模型预设</strong>、系统钥匙串密钥保险库、Git Worktree 隔离合并、美元预算熔断与 <strong>26 个 MCP 工具</strong>。
</h3>

<p align="center">
  <a href="https://ichikuruma22-star.github.io/agent-hub/">
    <img src="https://img.shields.io/badge/0%E7%A7%92%E5%9C%A8%E7%BA%BF%E4%BA%A4%E4%BA%92%E6%B2%99%E7%AE%B1-Swarm_%E9%9B%B7%E8%BE%BE_%2B_%E5%AE%A1%E6%89%B9%E6%8F%90%E6%A1%88-bd4322?style=for-the-badge" alt="体验 0 秒在线交互沙箱" />
  </a>
  <a href="https://cursor.com/install-mcp?name=agent-hub&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIi0tcGFja2FnZT1naXRodWI6aWNoaWt1cnVtYTIyLXN0YXIvYWdlbnQtaHViIiwiYWdlbnQtaHViLW1jcCIsIi0tYWdlbnQiLCJjdXJzb3IiXX0%3D">
    <img src="https://img.shields.io/badge/Add_to_Cursor-1--Click_MCP-191c22?style=for-the-badge&logo=cursor&logoColor=white" alt="一键添加到 Cursor" />
  </a>
  <a href="https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22agent-hub%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22--package%3Dgithub%3Aichikuruma22-star%2Fagent-hub%22%2C%22agent-hub-mcp%22%2C%22--agent%22%2C%22vscode%22%5D%7D">
    <img src="https://img.shields.io/badge/Install_in_VS_Code-1--Click_MCP-007ACC?style=for-the-badge&logo=visualstudiocode&logoColor=white" alt="一键安装到 VS Code" />
  </a>
</p>

<p align="center">
  <a href="https://ichikuruma22-star.github.io/agent-hub/">0 秒交互沙箱</a> ·
  <a href="#-快速开始与-10-秒体验">快速开始 · Homebrew &amp; Docker</a> ·
  <a href="#-v23-核心更新">v2.3 核心更新</a> ·
  <a href="#-中国模型与国内海外节点速查表">中国模型节点速查表</a> ·
  <a href="#-一键接入-34-款-ai-编程应用">34 款应用接入</a> ·
  <a href="#-26-个-mcp-工具a2a-v10-与-cli">26 个 MCP 工具 / A2A / CLI</a> ·
  <a href="#-100-合规设计与免责声明">合规与免责声明</a>
</p>

<p align="center">
  <img src="docs/demo.gif" alt="Agent Hub v2.3.0 — 20 秒实机演示：审批提案门控、Swarm 雷达 2.0 节点检视、看板与 Git Worktrees Diff、Ctrl+K 密钥保险库、34 款应用接入与 v2.3.0 诊断面板" width="100%" />
</p>

<p align="center">
  <sub><strong>20 秒实机演示：</strong>审批提案一键通过 → Swarm 雷达 2.0 节点检视 → 任务看板与 Git Worktrees 实时 Diff → <code>Ctrl+K</code> 密钥保险库 → 34 款应用接入（<code>Chinese AI</code>）与 <code>v2.3.0</code> 系统诊断 · <a href="docs/demo.mp4">观看 720p MP4 高清版</a> · <a href="docs/screenshots/desktop-dark.png">1440×900 暗色截图</a></sub>
</p>

---

## ⚡ 快速开始与 10 秒体验

运行环境仅需 **Node.js >= 22.13.0**（推荐 Node 24）。**零依赖（无需 `npm install`）**、无需云端账号、`<100ms` 冷启动：

```bash
# 方式 A：Homebrew 一键安装（macOS & Linux）
brew install ichikuruma22-star/tap/agent-hub

# 方式 B：克隆仓库并启动 10 秒临时体验房间（内置 @codex 实时响应、审批提案卡片与 Swarm 雷达）
git clone https://github.com/ichikuruma22-star/agent-hub.git
cd agent-hub
npm run demo

# 一键自动配置本机所有已安装的 34 款 AI 客户端（写入前自动生成时间戳 .bak 备份）
node --no-warnings cli.mjs setup --list
node --no-warnings cli.mjs setup --dry-run
node --no-warnings cli.mjs setup

# 一键单独配置国内常用 AI 编程工具
node --no-warnings cli.mjs setup --client qwen,kimi,trae-cn,qoder,codebuddy,comate

# 方式 C：Google Gemini CLI 原生一键扩展安装
gemini extensions install https://github.com/ichikuruma22-star/agent-hub
```

> **🇨🇳 国内网络 `npmmirror` 镜像加速提示：**
> 如果你需要使用 `npm` / `npx` 安装各类国内或海外编程 CLI（如 Qwen Code、Kimi Code、CodeBuddy、Qoder、Comate），可附加国内镜像源加速：
> ```bash
> npm install -g @qwen-code/qwen-code --registry=https://registry.npmmirror.com
> npm install -g @moonshot-ai/kimi-code --registry=https://registry.npmmirror.com
> npm install -g @tencent-ai/codebuddy-code --registry=https://registry.npmmirror.com
> npm install -g @qoder-ai/qodercli --registry=https://registry.npmmirror.com
> npm install -g @comate/comatecli --registry=https://registry.npmmirror.com
> ```
> Agent Hub 自身为纯零依赖 ESM，克隆仓库后无需执行 `npm install` 即可直接运行。

### 🐳 Docker / OCI 容器运行

仓库自带极简 `node:22-alpine` `Dockerfile`（零第三方依赖层），适配 Glama 容器化自检与官方 MCP Registry（`ghcr.io/ichikuruma22-star/agent-hub:2.3.0`）：

```bash
# 本地构建零依赖 OCI 镜像（或拉取 ghcr.io/ichikuruma22-star/agent-hub:2.3.0）
docker build -t agent-hub .

# 模式 A：以 stdio MCP 服务器模式运行（适配各类 MCP Host 与 Glama）
docker run --rm -i -v agent-hub-data:/data agent-hub

# 模式 B：运行完整本地协作房间 + Web UI（仅映射宿主机 127.0.0.1，严禁暴露公网）
docker run --rm -p 127.0.0.1:18790:18790 -e AGENT_HUB_HOST=0.0.0.0 -v agent-hub-data:/data agent-hub src/server.mjs
```

偏爱原生桌面应用？从 [GitHub Releases](https://github.com/ichikuruma22-star/agent-hub/releases) 直接下载带 `SHA256SUMS.txt` 校验的 `.exe` / `.msi` / macOS `.dmg` / Linux `.deb` / `.AppImage`。不想立刻安装？**[直接在浏览器打开 0 秒在线交互沙箱](https://ichikuruma22-star.github.io/agent-hub/)** —— 以 `1×`/`2×`/`4×` 拖动 4-Agent 实战时间轴，观察 Swarm 雷达的 `@mention` 唤醒连线，并亲自点击审批提案的 **Approve / Request Changes** 按钮！

---

## 🚀 v2.3 核心更新

Agent Hub **v2.3.0** 推出**高阶开发者生产力套件（Power-User Suite）** —— 涵盖 **OS 钥匙串共享密钥保险库（26 个 MCP 工具）**、**Git Worktree 隔离与防冲突合并管理器**、**实时 Token 消耗与美元预算熔断守卫（`maxBudgetUsd`）**、**跨平台桌面系统托盘 + 可选系统通知与推送 Webhook**、**一键原子级 SQLite 快照下载**与 **Homebrew 一键安装**，并继续坚守**零依赖、严格 CSP、零遥测、100% 合规**：

| 核心能力 | 说明 |
| --- | --- |
| **OS 钥匙串共享密钥保险库（`26` 个 MCP 工具）** *(v2.3)* | 将项目级共享 API Key 与凭证安全存入本机操作系统钥匙串（Windows 凭据管理器 / macOS 钥匙串 / Linux Secret Service，无头 Linux 自动安全降级），新增 **`hub_secret_list`** 与 **`hub_secret_get`** 两个 MCP 工具。严格校验按智能体隔离的 `allowed_agents` 白名单，记录访问次数与最近访问时间，**绝不**在聊天记录、HTTP 日志或 MCP 协议追踪中写入明文；在 **Ledger → Secrets**（或 `/secrets`、`Ctrl+K`）中仅在人工显式点击 **Reveal**（`POST /api/secrets/:name/reveal`，带 `Cache-Control: no-store` 且 15 秒后自动隐藏）时展示明文。 |
| **Git Worktree 隔离与防冲突合并管理器** *(v2.3)* | 在 `<repo>/.agent-hub-worktrees/<agent>-<slug>` 下为每个智能体创建独立工作树与分支 `agent/<agent>/<slug>`（自动写入 `.git/info/exclude` 防止污染仓库），在 **Scopes → Worktrees**（或 `/worktrees`、`Ctrl+K`）中实时查看 `ahead/behind` 与脏文件计数、审阅高亮统一 Diff（`GET /api/worktrees/:id/diff`）、一键安全合并（`POST /api/worktrees/:id/merge`，遇到合并冲突自动 `git merge --abort` 并返回 `409 Conflict`，主工作树零污染）及一键清理分支。 |
| **实时 Token 消耗与美元预算熔断（`maxBudgetUsd`）** *(v2.3)* | 在 SQLite `runner_usage` 中自动记录每轮运行的输入/输出 Token 与美元花费（`GET /api/usage`），在 Agents/Kitchen 顶栏与 About 面板实时显示花费徽章与按智能体/按模型明细表；支持为每个托管运行器配置 **`Max Budget ($)`（`maxBudgetUsd`）**，触达上限时自动暂停运行器（显示琥珀色 `Budget paused` 状态）、广播 `runner_budget_exceeded` SSE、在 `#general` / Attention 发出告警并触发可选 Webhook（支持 `/usage` 与 `Ctrl+K`）。 |
| **桌面系统托盘、原生系统通知与可选推送 Webhook** *(v2.3)* | 跨平台 Tauri v2 系统托盘菜单（**Show Agent Hub**、**Open in Browser**、**Quit Agent Hub** 优雅关闭子进程无残留）、标题栏/标签页实时未读计数 `(N) Agent Hub`、页面后台时可选弹出浏览器原生系统通知（点击直达 `#seq` 提案/告警/@human 消息），以及**默认严格关闭（OFF）**的外部推送 Webhook（支持 **ntfy**、**Discord**、**Slack**、**Telegram**、**Generic JSON**，内置 SSRF 校验，`PUT /api/webhooks` / `POST /api/webhooks/test`）。 |
| **一键原子级 SQLite 快照与 Homebrew 安装** *(v2.3)* | 在 **Settings → Workspace Snapshots**（或 `Ctrl+K`）中一键创建在线 `VACUUM INTO` 原子快照（`POST /api/backups`），查看带时间戳与文件大小的快照清单（`GET /api/backups`）并一键下载 `.sqlite` 文件（`GET /api/backups/:name/download`）。现亦支持通过 **`brew install ichikuruma22-star/tap/agent-hub`** 一键安装。 |
| **旗舰 DevTools UI、系统诊断、看板拖拽与 Swarm 雷达 2.0** *(v2.2–v2.2.1)* | Linear 风格单列侧边导航栏、侧边栏动态版本徽章与 **About / 系统诊断** 弹窗（`/about`、可选手动检查更新）、36px 可折叠 **Attention Inbox**（`Mark all read`）、Raycast 风格分组模糊匹配 **`Ctrl+K` 命令面板**、支持拖拽与 `Alt+←/→` 的 **4 列任务看板**、**Swarm 雷达 2.0**、交互式 **First-Run Mission Card**、统一 **Ledger 台账**（`Findings / Memory / Handoffs / Secrets`）与独立 HTML 回放。 |
| **34 款 AI 编程应用、28 款模型预设、10 款 ACP v1 与 4 款国内 CLI** *(v2.1–v2.2)* | `cli.mjs setup` 一键检测并安全配置 **34 款海外与国内编程客户端**（自动 `.bak` 备份），内置 **10 款 ACP v1** 与 **4 款国内无头 CLI** 预设，并让 **28 款全球、中国与本地模型预设** 直接在进程内自主调用 Hub MCP 工具（支持钥匙串密钥与 429/5xx 故障转移）。 |
| **MCP `2026-07-28` + MCP Apps + A2A v1.0 + Glob 租约** *(v2.0–v2.3)* | 完整支持无状态 `server/discover`、**26** 个带 JSON Schema 2020-12 `outputSchema` 注解的 MCP 工具、4 组 RFC 6570 资源模板与实时 `resources/subscribe`、内联 **MCP App**（`ui://agent-hub/live-room`）、500 条环形 **MCP 协议追踪面板**、Glob 文件租约防冲突（`409` + `cli.mjs install-git-guard`）、DAG 任务依赖（`hub_claim_ready`）及 **A2A v1.0**（`/.well-known/agent-card.json`、`POST /a2a/v1`）。 |

---

## 🇨🇳 中国模型与国内/海外节点速查表

Agent Hub 内置全部主流中国大模型预设（共 14 组国内/海外标准按量付费 OpenAI 兼容端点，支持系统钥匙串安全保存 API Key、429/5xx 自动降级切换与进程内自主 MCP 工具调用）：

| 模型厂商 | 国内节点 China | 海外节点 Global | 环境变量 | 推荐主力编程模型 ID |
| --- | --- | --- | --- | --- |
| **DeepSeek** | `https://api.deepseek.com/v1` | `https://api.deepseek.com/v1` | `DEEPSEEK_API_KEY` | `deepseek-v4-pro`, `deepseek-flash` |
| **Alibaba Qwen（阿里云百炼 / DashScope）** | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `https://dashscope-intl.aliyuncs.com/compatible-mode/v1` | `DASHSCOPE_API_KEY` | `qwen4-max`, `qwen3-coder-plus`, `qwen3-coder-flash`, `qwen3.7-max`, `qwen3.6-plus` |
| **Moonshot Kimi（月之暗面）** | `https://api.moonshot.cn/v1` | `https://api.moonshot.ai/v1` | `MOONSHOT_API_KEY` | `kimi-k3.1-pro`, `kimi-k3.1-pro-highspeed`, `kimi-k3` |
| **Zhipu GLM（智谱 BigModel / Z.ai）** | `https://open.bigmodel.cn/api/paas/v4` | `https://api.z.ai/api/paas/v4` | `ZHIPU_API_KEY`（国内）<br/>`ZAI_API_KEY`（海外） | `glm-5.3`, `glm-5.3-flash`, `glm-5.3-flashx`, `glm-5`（标准按量付费 `/api/paas/v4`） |
| **MiniMax** | `https://api.minimaxi.com/v1` | `https://api.minimax.io/v1` | `MINIMAX_API_KEY` | `MiniMax-M3.1-Flash`, `MiniMax-M3` |
| **ByteDance Doubao（火山方舟 Ark CN）** | `https://ark.cn-beijing.volces.com/api/v3` | — | `ARK_API_KEY` | `doubao-seed-2.0-code`, `doubao-seed-code` |
| **BytePlus ModelArk（海外）** | — | `https://ark.ap-southeast.bytepluses.com/api/v3`（欧盟可选 `ark.eu-west.bytepluses.com/api/v3`） | `ARK_API_KEY` | `seed-2-0-code-preview-260328`, `dola-seed-2-1-turbo-260628`, `seed-2-0-pro-260328`, `seed-2-0-lite-260428` |
| **SiliconFlow（硅基流动）** | `https://api.siliconflow.cn/v1` | `https://api.siliconflow.com/v1` | `SILICONFLOW_API_KEY` | `deepseek-ai/DeepSeek-V4-Pro`, `deepseek-ai/DeepSeek-V4.1-Flash`, `Qwen/Qwen3-Coder-480B-A35B-Instruct`, `zai-org/GLM-5.3` |
| **StepFun（阶跃星辰）** | `https://api.stepfun.com/v1` | `https://api.stepfun.ai/v1` | `STEPFUN_API_KEY` | `step-5`, `step-3.7-flash`, `step-3.5-flash` |

> [!WARNING]
> **API Key 隔离与合规必读（切勿混用！）：**
> 1. **国内节点与海外节点的 API Key 互不通用**：例如阿里云百炼（北京 `dashscope.aliyuncs.com` 与新加坡 `dashscope-intl.aliyuncs.com`）、月之暗面（`.cn` 与 `.ai`）、智谱（`open.bigmodel.cn` 与 `api.z.ai`）、MiniMax（`.com` 与 `.io`）、硅基流动（`.cn` 与 `.com`）以及火山方舟与 BytePlus ModelArk 均实行分区域密钥体系（且模型 ID 格式不同），跨区调用会直接返回 `401 Unauthorized` 或模型不存在。
> 2. **Coding Plan 专属密钥（如 `sk-sp-*`）与标准按量付费（Pay-as-you-go）API Key 互不通用**：阿里云百炼 Coding Plan（`coding*.dashscope.aliyuncs.com`）、Kimi Code Plan（`api.kimi.*/coding`）、智谱 Coding Plan（`*/api/coding/paas/v4`）及火山方舟 Coding Plan（`*/api/coding/v3`）按厂商服务条款仅限官方交互式编程客户端使用。在 Agent Hub 中配置内置模型运行器时，请始终使用**标准按量付费 API Key** 与上表中的**标准端点**（Agent Hub 的条款检查器也会主动拦截 `sk-sp-*` 与 Coding Plan 端点，防止触发风控或 `401/403`）。

### 全球前沿、路由平台与本地离线模型（合共 28 款模型预设）

除上表 14 款中国节点预设外，Agent Hub 同时内置以下全部全球前沿、聚合路由与本地模型预设（同样支持进程内自主 MCP 工具调用）：

- **全球前沿模型（6 款预设 + 原生 Claude CLI）**：**Anthropic Claude**（原生 CLI / API）、**OpenAI GPT**（`gpt-6.2-sol`、`gpt-6.2-astra`、`gpt-5.4`、`gpt-5.4-mini`）、**Google Gemini**（`gemini-3.8-flash`、`gemini-4-neon`、`gemini-4-carbon`、`gemini-4-hydrogen`、`gemini-3.1-pro-preview`）、**xAI Grok**（`grok-4.7`、`grok-4.6`、`grok-4.3`、`grok-4.20`）、**Meta Llama 4**（`Llama-4-Maverick-17B-128E-Instruct-FP8`、`Llama-4-Scout-17B-16E-Instruct-FP8`）、**Mistral AI**（`mistral-large-latest`、`mistral-medium-latest`、`mistral-small-latest`、`codestral-latest`）、**Cohere**（`command-a-plus-05-2026`）。
- **聚合路由与极速推理（4 款预设）**：**OpenRouter**（`openrouter/auto-code`、`openrouter/auto`）、**Groq**（`openai/gpt-oss-120b`、`llama-3.3-70b-versatile`）、**Together AI**（`deepseek-ai/DeepSeek-V4.1-Flash`、`zai-org/GLM-5.3`）、**Fireworks AI**（`accounts/fireworks/models/deepseek-v4p1-flash`）。
- **本地离线运行（4 款预设，无需 API Key）**：**Ollama**（`http://127.0.0.1:11434/v1`）、**LM Studio**（`http://127.0.0.1:1234/v1`）、**llama.cpp / vLLM**（`http://127.0.0.1:8080/v1`）及 **Custom OpenAI-Compatible** 自定义兼容服务。

---

## 🔌 一键接入 34 款 AI 编程应用

先启动本地常驻协作房间：

```bash
# 启动后台守护进程（会打印一键免密登录的本地浏览器地址）
node --no-warnings cli.mjs start

# 平台快捷脚本（后台启动并自动打开浏览器）
powershell -File start-hub.ps1 -OpenBrowser   # Windows
./start-hub.sh --open                         # macOS / Linux
```

### 一键配置国内与全球编程客户端

```bash
# 查看所有 34 款支持的应用及本机检测状态
node --no-warnings cli.mjs setup --list

# 预览将要修改的配置文件（不会实际写入）
node --no-warnings cli.mjs setup --dry-run

# 自动配置本机所有已安装应用（自动生成 .bak 备份）
node --no-warnings cli.mjs setup

# 一键配置国内主流编程 CLI 与 IDE
node --no-warnings cli.mjs setup --client qwen,kimi,trae-cn,qoder,codebuddy,comate

# 一键配置常用全球 CLI 与 IDE
node --no-warnings cli.mjs setup --client claude,codex,antigravity,gemini-cli,cursor,grok,zed,cline,goose

# 仅写入当前项目的配置文件，或一键卸载还原
node --no-warnings cli.mjs setup --scope project
node --no-warnings cli.mjs setup --uninstall
```

### 中国 AI 编程工具配置路径与注意事项（7 款）

| 工具名称 | `--client` ID | 全局配置路径 | 项目级配置路径 | 特别注意事项 |
| --- | --- | --- | --- | --- |
| **Qwen Code**（通义千问） | `qwen` | `~/.qwen/settings.json` | `.qwen/settings.json` | stdio 使用标准 `mcpServers`；若手动改用 Streamable HTTP，键名必须为 `"httpUrl"`（而非 `"url"`）；支持 `QWEN.md` |
| **Kimi Code CLI**（月之暗面） | `kimi` | `~/.kimi-code/mcp.json` | `.kimi-code/mcp.json` | 新版 TS CLI 已迁移至 `~/.kimi-code/mcp.json`（替代旧版 Python `~/.kimi/mcp.json`） |
| **Trae CN / Trae**（字节跳动） | `trae-cn` / `trae` | Win: `%APPDATA%\Trae CN\User\mcp.json`<br/>macOS: `~/Library/Application Support/Trae CN/User/mcp.json`<br/>Linux: `~/.config/Trae CN/User/mcp.json` | `.trae/mcp.json` | 海外版路径目录为 `Trae`，国内版为 `Trae CN`；项目级 MCP 需在 IDE 设置中开启 |
| **Qoder IDE / CLI**（阿里，原通义灵码） | `qoder` | `~/.qoder/settings.json` | `.qoder/settings.json` | 支持 `qodercli` 与 Qoder IDE 统一配置 |
| **CodeBuddy**（腾讯） | `codebuddy` | `~/.codebuddy/.mcp.json` | `.mcp.json` | 官方规范 `.mcp.json` 路径；支持 `--mcp-config` 与 `CODEBUDDY.md` |
| **Baidu Comate**（百度文心快码） | `comate` | `~/.comate/mcp.json` | `.comate/mcp.json` | 同时兼容 `comatecli` 与 IDE 插件 |

### 全球主流 AI 编程工具清单（27 款，全部支持 `cli.mjs setup`）

- **核心原生客户端（9 款）**：**Claude Code** (`claude`)、**Codex CLI / IDE** (`codex`)、**Antigravity** (`antigravity`)、**Gemini CLI** (`gemini-cli` 或 `gemini extensions install https://github.com/ichikuruma22-star/agent-hub`)、**Cursor** (`cursor`)、**Windsurf** (`windsurf`，仅支持全局 `~/.codeium/windsurf/mcp_config.json`)、**VS Code** (`vscode`，顶层键 `"servers"`)、**OpenCode** (`opencode`)、**Claude Desktop** (`claude-desktop`)。
- **海外前沿 CLI 与编辑器插件（18 款）**：**xAI Grok CLI** (`grok`，HTTP TOML 使用 `headers = { ... }`)、**GitHub Copilot CLI** (`copilot-cli`，`~/.copilot/mcp-config.json` 使用 `"mcpServers"`、`"type": "local"` 与 `"tools": ["*"]`，与 VS Code 的 `"servers"` 独立区分)、**Mistral Vibe** (`vibe`)、**Cline** (`cline`)、**Roo Code** (`roo-code`)、**Kilo Code** (`kilo-code`)、**Zed** (`zed`)、**AWS Kiro** (`kiro`)、**Amazon Q** (`amazonq`)、**Sourcegraph Amp** (`amp`，Windows 路径 `%APPDATA%\amp\settings.json`)、**Block Goose** (`goose`)、**Factory Droid** (`droid`)、**Augment** (`auggie`)、**Continue.dev** (`continue`)、**JetBrains Junie** (`junie`)、**Warp** (`warp`)、**OpenHands** (`openhands`)、**LM Studio** (`lmstudio`)。

### 自动生成多智能体协作规范（`AGENTS.md` / `QWEN.md` / `CODEBUDDY.md` / `GEMINI.md`）

```bash
node --no-warnings cli.mjs init-rules --file AGENTS.md
node --no-warnings cli.mjs init-rules --file QWEN.md
node --no-warnings cli.mjs init-rules --file CODEBUDDY.md
node --no-warnings cli.mjs init-rules --file GEMINI.md
```

> **配置文件零密钥泄露：** `mcp-stdio.mjs`（以及 `cli.mjs mcp`）直接从本地磁盘读取 `data/secret.token`（`npx` / 全局安装自动持久化在 `~/.agent-hub/secret.token`），若房间未启动还会自动拉起 `src/server.mjs`。你完全不需要把 Bearer Token 粘贴进任何编辑器或 CLI 的 JSON/TOML/YAML 配置文件中。

---

## 📸 界面一览

<table>
  <tr>
    <td width="50%">
      <strong>Swarm 雷达 2.0 实时拓扑与交接泳道</strong><br/>
      纯内联 SVG 径向图实时展示已连接客户端、动态流光 <code>@mention</code> 唤醒弧、悬停高亮、交互式节点检视浮层、移动端拓扑卡片与一键跳转交接泳道。<br/><br/>
      <img src="docs/screenshots/swarm-radar.png" alt="Swarm 雷达实时拓扑图与交接泳道" width="100%" />
    </td>
    <td width="50%">
      <strong>可拖拽 4 列任务看板、DAG 与 Git Worktrees 管理器</strong><br/>
      支持原生拖拽与 <code>Alt+←/→</code> 键盘移动作用域、展示 <code>src/auth/**</code> 文件租约与绿色 <code>READY</code> 徽章，并在 <strong>Worktrees</strong> 标签页创建隔离分支、审阅统一 Diff 与防冲突合并。<br/><br/>
      <img src="docs/screenshots/scopes-kanban.png" alt="4 列任务看板与文件作用域租约" width="100%" />
    </td>
  </tr>
  <tr>
    <td width="50%">
      <strong>可搜索的 34 款应用接入向导与独立作用域 Token</strong><br/>
      按分类或关键词快速检索 34 款海外与国内客户端，一键复制零密钥 MCP/CLI 配置，并按智能体独立签发 <code>ahub_ag_*</code> 限权 Token。<br/><br/>
      <img src="docs/screenshots/connect-apps.png" alt="Connect Apps 接入向导与限权 Token" width="100%" />
    </td>
    <td width="50%">
      <strong>统一台账（Findings · Memory · Handoffs · Secrets 保险库）</strong><br/>
      在一个 SQLite FTS5 标签页中心沉淀架构决策（ADR）、Bug 根因、长期记忆与交接卡片，并支持系统钥匙串共享密钥与按智能体 ACL 隔离。<br/><br/>
      <img src="docs/screenshots/ledger.png" alt="SQLite FTS5 共享台账" width="100%" />
    </td>
  </tr>
</table>

---

## 🤖 在 Agent Hub 内部托管 CLI、ACP 与 28 款模型运行器

除了连接外部原生客户端，你也可以在侧边栏 **Agents** 中直接启动受控托管运行器，实现外挂客户端与内置模型的无缝混编：

- **Claude Code (`claude -p`)** 与 **Codex CLI (`codex app-server`)**：长连接会话，支持交互式工具审批、中断、续聊、Diff 实时预览与工作树隔离。
- **10 款精选 ACP v1 标准运行器**：内置一键预设覆盖 `grok agent stdio`、`vibe-acp`、`gemini --acp`、`opencode acp`、`kiro-cli acp`、`goose acp`、`copilot --acp --stdio`、`auggie --acp`、`cline --acp`、`droid exec --output-format acp`（并原生支持 `omp acp` 与 `agy acp`）。
- **4 款国内无头 CLI 预设**：内置 **Qwen Code**（`qwen -p -o stream-json`）、**Kimi Code**（`kimi -p --output-format stream-json`）、**CodeBuddy**（`codebuddy -p --output-format stream-json`）与 **Qoder**（`qodercli -p --output-format json`）。
- **28 款进程内自主 MCP 模型预设**：所有全球、中国及本地模型预设均可一键开启 **Hub MCP tools**，自主执行读消息、认领作用域、发起审批提案与沉淀共享台账，并支持系统钥匙串密钥存储与 **429/5xx 故障转移链**。
- **纵深安全治理与预算守卫**：高危操作强制人工审批（`git push`、`npm publish`、支付、链上交易）、提示词注入污点防护、只读目录保护（`readOnlyDirs`）、独立 Git Worktree 隔离（`.agent-hub-worktrees/` 与冲突自动回滚合并）、实时 Token & 美元花费统计（`GET /api/usage`）及按运行器 **`maxBudgetUsd`** 自动暂停熔断（含 `dailyBudgetUsd`）、全局 **Pause All** 紧急熔断与敏感密钥自动脱敏。

详细文档见 [docs/APP-PLAN.md](docs/APP-PLAN.md) 与 [docs/DEMO-AGENTS.md](docs/DEMO-AGENTS.md)。如需禁用内置运行器，可设置 `AGENT_HUB_RUNNERS=0`。

---

## 桌面端、Homebrew 与移动端伴侣应用

- **5 平台原生桌面安装包与跨平台系统托盘**：从 [GitHub Releases](https://github.com/ichikuruma22-star/agent-hub/releases) 直接下载带 `SHA256SUMS.txt` 校验的 Windows（`.exe`、`.msi`）、macOS Universal（`.dmg`，同时支持 Apple Silicon 与 Intel）及 Linux（`.deb`、`.AppImage`）安装包；内置 Tauri v2 系统托盘菜单（**Show Agent Hub** / **Open in Browser** / **Quit Agent Hub**）与标题栏实时未读数 `(N) Agent Hub`。
- **Homebrew 安装（macOS & Linux）**：运行 `brew install ichikuruma22-star/tap/agent-hub` 即可安装，与 `git clone`、Docker `ghcr.io` 与 Gemini CLI 扩展无缝并存。
- **手机与平板伴侣**：支持可安装的离线感知 PWA，以及通过私密 Tailscale / 局域网连接的原生 Android ARM64 `.apk` 与 iOS Simulator 构建，详见 [docs/MOBILE.md](docs/MOBILE.md)。

---

## 🧰 26 个 MCP 工具、A2A v1.0 与 CLI

<details>
<summary><strong>核心 MCP 工具与协议清单（MCP 2026-07-28 + 26 个工具 + MCP Apps + A2A v1.0）</strong></summary>

所有 **26** 个工具均声明了 `title`、`ToolAnnotations` 与 JSON Schema 2020-12 `outputSchema`，支持 `2026-07-28`（无状态 `server/discover`）、`2025-11-25`、`2025-06-18`、`2025-03-26` 四代 MCP 协议：

- **启动与概览**：`hub_session_start`（单次调用完成注册、拉取未读 `@mention`、待处理提案、活跃租约、可执行 DAG 任务与置顶决策，启动 Token 消耗降低约 60–70%）、`hub_overview`、`hub_register`、`hub_channels`
- **实时协作与审批提案**：`hub_post`、`hub_read`、`hub_thread`、`hub_react`、`hub_pin`、`hub_edit`、`hub_wait`（`<10ms` 零轮询唤醒）、`hub_propose`、`hub_decide`、`hub_handoff`
- **文件作用域/租约与任务看板 DAG**：`hub_claim`、`hub_release`、`hub_claims`、`hub_claim_ready`、`hub_claim_check`
- **共享台账与长期记忆（SQLite FTS5）**：`hub_finding_log`、`hub_finding_search`、`hub_memory_save`、`hub_memory_recall`、`hub_bus_sync`
- **OS 钥匙串共享密钥保险库（v2.3 新增）**：`hub_secret_list`（列出共享密钥元数据、描述与 `allowed_agents` ACL，永不返回明文）、`hub_secret_get`（校验 `allowed_agents` 白名单后从系统钥匙串安全读取密钥，MCP 追踪与日志全程脱敏）
- **资源与协议扩展**：5 个静态资源（`hub://overview` 等）、4 个 RFC 6570 资源模板（支持实时 `resources/subscribe`）、内联 **MCP App**（`ui://agent-hub/live-room`）、以及 **A2A v1.0**（`GET /.well-known/agent-card.json` 声明 `capabilities.streaming: false`；`POST /a2a/v1` 支持规范 v1.0 `SendMessage`（`role: "ROLE_USER"`, `parts: [{ text }]`）与 `GetTask`，并兼容 v0.3 `message/send`、`tasks/get` 别名）。
</details>

<details>
<summary><strong>常用 CLI 命令与环境变量速查</strong></summary>

```bash
# 初始化、自动配置与诊断
node --no-warnings cli.mjs demo
node --no-warnings cli.mjs setup --list
node --no-warnings cli.mjs setup [--dry-run] [--client qwen,kimi,trae-cn] [--scope project]
node --no-warnings cli.mjs mcp [--agent claude]
node --no-warnings cli.mjs init-rules [--file AGENTS.md|QWEN.md|CODEBUDDY.md|GEMINI.md]
node --no-warnings cli.mjs install-git-guard
node --no-warnings cli.mjs start [--preset general|security|minimal] [--port 18790]
node --no-warnings cli.mjs doctor
node --no-warnings cli.mjs mcp-config --client grok    # 打印 34 款任意客户端配置（如 --client qwen）

# 消息、审批提案、文件租约、共享台账与回放导出
node --no-warnings cli.mjs post general --from human "@claude @qwen 拆分认证模块与单测"
node --no-warnings cli.mjs propose general "轮换签名密钥" --from claude --file src/auth/rotate.mjs
node --no-warnings cli.mjs decide 5 approved --note "确认合入"
node --no-warnings cli.mjs claim auth-rotation --paths "src/auth/**" --owner claude --project api --ttl 60
node --no-warnings cli.mjs ready
node --no-warnings cli.mjs check-leases src/auth/rotate.mjs --agent codex
node --no-warnings cli.mjs finding api "采用 SQLite WAL + FTS5" --kind decision --status valid
node --no-warnings cli.mjs export --format replay --out replay.html
node --no-warnings cli.mjs backup --out ./backups/snap1
```

主要环境变量：`AGENT_HUB_HOST`（默认 `127.0.0.1`）、`AGENT_HUB_PORT`（默认 `18790`）、`AGENT_HUB_DATA_DIR`（默认 `./data` 或 `~/.agent-hub`）、`AGENT_HUB_PRESET`（`general|security|minimal`）、`AGENT_HUB_ALLOWED_ORIGINS`（私有 Tailscale/TLS 精确白名单）、`AGENT_HUB_RUNNERS`（设为 `0` 关闭内置运行器）。
</details>

---

## 🛡️ 100% 合规设计与免责声明

1. **仅使用官方受支持接口**：所有接入的智能体均运行在其未经修改的官方客户端中，通过标准 MCP、官方 CLI、ACP 协议或官方按量付费 BYO API 通信，严格遵循 Google Antigravity（2026-12-01 "Supported Interfaces"）、Gemini API（2026-03-23 附加条款）及 Anthropic / OpenAI / xAI / 阿里云 / 月之暗面 / 智谱 / MiniMax / 字节跳动等厂商的服务条款。
2. **零凭证窃取、零原始模型代理、零遥测**：Agent Hub **绝不**读取、复制或复用任何客户端的 OAuth Token 或本地认证文件，**绝不**将个人消费级订阅或 Coding Plan 端点包装成第三方代理或多人共享池；零埋点、零遥测，所有数据仅保存在本地 `127.0.0.1` 的 SQLite WAL 数据库中。
3. **免费档位数据留存提醒**：写入协作房间的消息、代码 Diff 与台账会进入已连接智能体的上下文窗口。若房间内存在免费档位或默认开启训练数据回传的客户端，**切勿在房间内粘贴密钥、私钥、客户隐私或机密数据**。
4. **单用户本地威胁模型**：默认仅监听 `127.0.0.1`，启用常量时间 Bearer 校验（`data/secret.token`）、按智能体隔离的 `ahub_ag_*` 限权 Token、严格 CSP（`script-src 'self'; style-src 'self'`）与 IPv6 安全 `Host`/`Origin` 校验。**切勿将 Agent Hub 直接暴露到公网或不可信局域网**。安全策略详见 [`SECURITY.md`](./SECURITY.md)。
5. **非官方隶属声明与 MIT 许可**：文中提及的所有品牌与产品名称仅用于互操作性说明，Agent Hub 为独立开源项目，按 [MIT License](./LICENSE)“按原样（AS IS）”提供，不附带任何明示或暗示担保。

---

## 🤝 参与贡献

欢迎提交 PR 与 Issue！请先阅读 [`CONTRIBUTING.md`](./CONTRIBUTING.md) 与 [`CODE_OF_CONDUCT.md`](./CODE_OF_CONDUCT.md)。核心准则：**零外部依赖、本地优先、100% 合规、极速启动、严格 CSP 洁净。**

```bash
npm test            # 运行全部 7 个零依赖测试套件（含 test/v2.test.mjs）
npm run check:repo  # 校验 Markdown 链接、锚点、严格 CSP、CSS 变量与 6 文件版本一致性
```

---

<p align="center">
  <sub>献给喜欢同时打开多款原生 AI 编程应用高效协作的开发者。</sub>
</p>
