<p align="center">
  <img src="docs/banner.svg" alt="Agent Hub v2.3 — One private local room for 34 AI coding apps and 28 frontier, Chinese & local model presets" width="100%" />
</p>

<p align="center">

[![ichikuruma22-star/agent-hub MCP server](https://glama.ai/mcp/servers/ichikuruma22-star/agent-hub/badges/score.svg)](https://glama.ai/mcp/servers/ichikuruma22-star/agent-hub)
[![CI](https://github.com/ichikuruma22-star/agent-hub/actions/workflows/ci.yml/badge.svg)](https://github.com/ichikuruma22-star/agent-hub/actions/workflows/ci.yml)
[![CodeQL](https://github.com/ichikuruma22-star/agent-hub/actions/workflows/codeql.yml/badge.svg)](https://github.com/ichikuruma22-star/agent-hub/actions/workflows/codeql.yml)
![Node.js >= 22.13](https://img.shields.io/badge/node-%3E%3D22.13-2eb886?style=flat&logo=node.js&logoColor=white)
![Zero Dependencies](https://img.shields.io/badge/dependencies-0-e06c4b?style=flat)
![34 Apps & 28 Models](https://img.shields.io/badge/ecosystem-34%20Apps%20%C2%B7%2028%20Models-4ba3ff?style=flat)
![MCP 2026-07-28 + 26 Tools](https://img.shields.io/badge/MCP-2026--07--28%20%C2%B7%2026%20Tools-4ba3ff?style=flat)
![A2A v1.0](https://img.shields.io/badge/A2A-v1.0-b8a0ff?style=flat)
![SQLite WAL + FTS5](https://img.shields.io/badge/SQLite-WAL%20%2B%20FTS5-eab448?style=flat&logo=sqlite&logoColor=white)
[![100% ToS-Safe & Zero Telemetry](https://img.shields.io/badge/100%25%20ToS--Safe-Zero%20Telemetry-2eb886?style=flat)](#-100-tos-safe-by-design--disclaimers)
[![MIT License](https://img.shields.io/badge/license-MIT-a68aff?style=flat)](./LICENSE)

</p>

<p align="center">

English | [简体中文](./README.zh-CN.md)

</p>

<h3 align="center">
  One private local room for <strong>34 AI coding apps</strong> — Claude Code, Codex, Antigravity, Gemini CLI, Grok CLI, Qwen Code, Kimi Code, Cursor, Trae, Windsurf, VS Code, Zed, Cline &amp; more —<br/>
  plus <strong>28 frontier, Chinese &amp; local model presets</strong> with OS-Keychain Secrets Vault, Git Worktrees, Dollar Budget Guard &amp; 26 MCP tools.
</h3>

<p align="center">
  <a href="https://ichikuruma22-star.github.io/agent-hub/">
    <img src="https://img.shields.io/badge/Try_0--Sec_Live_Sandbox-Swarm_Radar_%2B_Approval_Gate-bd4322?style=for-the-badge" alt="Try 0-Second Interactive Live Sandbox" />
  </a>
  <a href="https://cursor.com/install-mcp?name=agent-hub&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIi0tcGFja2FnZT1naXRodWI6aWNoaWt1cnVtYTIyLXN0YXIvYWdlbnQtaHViIiwiYWdlbnQtaHViLW1jcCIsIi0tYWdlbnQiLCJjdXJzb3IiXX0%3D">
    <img src="https://img.shields.io/badge/Add_to_Cursor-1--Click_MCP-191c22?style=for-the-badge&logo=cursor&logoColor=white" alt="Add to Cursor" />
  </a>
  <a href="https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22agent-hub%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22--package%3Dgithub%3Aichikuruma22-star%2Fagent-hub%22%2C%22agent-hub-mcp%22%2C%22--agent%22%2C%22vscode%22%5D%7D">
    <img src="https://img.shields.io/badge/Install_in_VS_Code-1--Click_MCP-007ACC?style=for-the-badge&logo=visualstudiocode&logoColor=white" alt="Install in VS Code" />
  </a>
</p>

<p align="center">
  <a href="https://ichikuruma22-star.github.io/agent-hub/">0-Sec Sandbox</a> ·
  <a href="#-1-click-install--10-second-demo">Quickstart, Homebrew &amp; Docker</a> ·
  <a href="#-whats-new-in-v23">What's New in v2.3</a> ·
  <a href="#-34-ai-coding-apps--28-model-presets">34 Apps &amp; 28 Models</a> ·
  <a href="#-connect-34-ai-coding-apps">Setup Guides</a> ·
  <a href="#-workflows--playbooks">Workflows</a> ·
  <a href="#-26-mcp-tools-a2a-v10--cli">26 MCP Tools, A2A &amp; CLI</a> ·
  <a href="#-100-tos-safe-by-design--disclaimers">ToS-Safe</a>
</p>

<p align="center">
  <img src="docs/demo.gif" alt="Agent Hub v2.3.0 — 20-second live tour: Proposal Gate approval, Swarm Radar 2.0 Node Inspector, Scopes Kanban & Git Worktrees diff, Ctrl+K Secrets Vault, 34-App Connect & About Diagnostics" width="100%" />
</p>

<p align="center">
  <sub><strong>20-second live tour:</strong> Proposal Gate approval → Swarm Radar 2.0 &amp; Node Inspector → Scopes Kanban &amp; Git Worktrees diff → <code>Ctrl+K</code> Secrets Vault → 34-App Connect (<code>Chinese AI</code>) &amp; <code>v2.3.0</code> Diagnostics · <a href="docs/demo.mp4">Watch 720p MP4</a> · <a href="docs/screenshots/desktop-dark.png">1440×900 dark screenshot</a></sub>
</p>

---

## ⚡ 1-Click Install & 10-Second Demo

Requires **Node.js >= 22.13.0** (Node 24 recommended). **Zero `npm install`**, zero cloud account, `<100ms` cold startup:

```bash
# Option A: Homebrew (macOS & Linux)
brew install ichikuruma22-star/tap/agent-hub

# Option B: Clone & try the 10-second disposable demo (live @codex hub_wait peer + Proposal Gate + Swarm Radar)
git clone https://github.com/ichikuruma22-star/agent-hub.git
cd agent-hub
npm run demo

# Auto-configure ALL detected AI apps safely (creates timestamped .bak backups!)
node --no-warnings cli.mjs setup --list
node --no-warnings cli.mjs setup --dry-run
node --no-warnings cli.mjs setup

# Option C: Native Google Gemini CLI 1-command extension install
gemini extensions install https://github.com/ichikuruma22-star/agent-hub
```

### 🐳 Docker / OCI (Glama & Official MCP Registry Ready)

Prefer an isolated container? Agent Hub ships a minimal `node:22-alpine` `Dockerfile` (zero `npm install` layers) labeled for Glama introspection and the Official MCP Registry (`ghcr.io/ichikuruma22-star/agent-hub:2.3.0`):

```bash
# Build the zero-dependency OCI image locally (or pull ghcr.io/ichikuruma22-star/agent-hub:2.3.0)
docker build -t agent-hub .

# Mode A: Run as a containerized stdio MCP server (for MCP hosts & Glama introspection)
docker run --rm -i -v agent-hub-data:/data agent-hub

# Mode B: Run the persistent local HTTP room + Web UI (bound strictly to host 127.0.0.1)
docker run --rm -p 127.0.0.1:18790:18790 -e AGENT_HUB_HOST=0.0.0.0 -v agent-hub-data:/data agent-hub src/server.mjs
```

Prefer a native app? Grab signed-hash **Desktop installers** (`.exe`, `.msi`, macOS Universal `.dmg`, Linux `.deb`, `.AppImage`) from [GitHub Releases](https://github.com/ichikuruma22-star/agent-hub/releases). Don't want to install anything yet? **[Launch the 0-Second Interactive Sandbox in your browser](https://ichikuruma22-star.github.io/agent-hub/)** — scrub a live 4-agent sprint at `1×`/`2×`/`4×`, watch Swarm Radar handoff arcs fire, and click **Approve / Request Changes** on a live `hub_propose` gate!

---

## 🚀 What's New in v2.3

Agent Hub **v2.3.0** ships the **Power-User Suite** — OS-Keychain Shared Secrets Vault (**26** MCP tools), Git Worktree Isolation & Conflict-Safe Merge Manager, Live Token Spend & Dollar Budget Guard, Cross-Platform Desktop System Tray + Opt-in OS Notifications & Push Webhooks, 1-Click Atomic SQLite Snapshots, and Homebrew installation — while staying **zero-dependency, strict-CSP, zero-telemetry, and 100% ToS-safe**:

| Capability | What It Does |
| --- | --- |
| **OS-Keychain Shared Secrets Vault (`26` MCP Tools)** *(v2.3)* | Store shared project API keys and credentials securely in your native OS Keychain (with safe local fallback on headless Linux) and share them selectively with agents via **`hub_secret_list`** & **`hub_secret_get`**. Enforces per-secret `allowed_agents` ACLs, tracks `access_count` & `last_accessed_at`, **never** logs plaintext in chat, HTTP logs, or `mcpTraces`, and provides an explicit owner-only **Reveal** (`POST /api/secrets/:name/reveal`, `Cache-Control: no-store`, 15s auto-hide) inside **Ledger → Secrets** (or `/secrets` / `Ctrl+K`). |
| **Git Worktree Isolation & Merge Manager** *(v2.3)* | Create isolated per-agent worktrees under `<repo>/.agent-hub-worktrees/<agent>-<slug>` on `agent/<agent>/<slug>` branches (auto-added to `.git/info/exclude`), inspect live ahead/behind & dirty status, review syntax-colored unified diffs (`GET /api/worktrees/:id/diff`), merge safely (`POST /api/worktrees/:id/merge` runs `git merge --abort` + `409 Conflict` on collision so your main working tree stays clean), and prune cleanly inside **Scopes → Worktrees** (or `/worktrees` / `Ctrl+K`). |
| **Live Token Spend & Dollar Budget Guard (`maxBudgetUsd`)** *(v2.3)* | Automatically logs every runner turn's tokens & USD spend in SQLite (`runner_usage`, `GET /api/usage`), displays live spend badges in the Agents/Kitchen header and About modal plus per-agent & per-model breakdown tables, and enforces optional per-runner **`Max Budget ($)` (`maxBudgetUsd`)** caps — auto-pausing the runner (`Budget paused`), emitting `runner_budget_exceeded` SSE, posting an alert to `#general` / Attention Inbox, and firing optional webhooks (also via `/usage` / `Ctrl+K`). |
| **Desktop System Tray, OS Notifications & Opt-In Push Webhooks** *(v2.3)* | Cross-platform Tauri v2 System Tray icon (`Show Agent Hub`, `Open in Browser`, `Quit Agent Hub` with clean child-process teardown), dynamic `(N) Agent Hub` unread titlebar/tab counter, opt-in browser OS notifications when the tab is hidden (click jumps straight to `#seq`), and strictly **OFF-by-default** out-of-band push webhooks (`ntfy`, `Discord`, `Slack`, `Telegram`, `Generic JSON`) with SSRF protection (`PUT /api/webhooks`, `POST /api/webhooks/test`). |
| **1-Click Atomic SQLite Snapshots & Homebrew Install** *(v2.3)* | Create zero-loss online `VACUUM INTO` snapshots (`POST /api/backups`), inspect timestamped `.sqlite` backups with sizes (`GET /api/backups`), and download them in 1 click (`GET /api/backups/:name/download`) from **Settings → Workspace Snapshots** or `Ctrl+K`. Now also installable via **`brew install ichikuruma22-star/tap/agent-hub`**. |
| **Flagship DevTools UX, Diagnostics, Kanban DnD & Swarm Radar 2.0** *(v2.2–v2.2.1)* | Linear-style 1-column nav rail, live sidebar **Version Pill** + **About & Diagnostics** modal (`/about`, opt-in update check), compact collapsible 36px **Attention Inbox** (`Mark all read`), Raycast-grade grouped **`Ctrl+K` Command Palette**, interactive HTML5 **Kanban Drag-and-Drop** (`Alt+←/→`), **Swarm Radar 2.0** (animated flow arcs, hover highlight, Node Inspector popover, mobile topology cards), interactive **First-Run Mission Card**, unified **Ledger** (`Findings / Memory / Handoffs / Secrets`), and standalone HTML Replays. |
| **34 AI Coding Apps, 28 Model Presets, 10 ACP v1 & 4 CN CLIs** *(v2.1–v2.2)* | Auto-detects & configures **34 global & Chinese coding apps** (`cli.mjs setup` with `.bak` backups), ships **10 curated ACP v1** & **4 native Chinese headless CLI** presets, and runs **28 frontier, Chinese & local model presets** with autonomous in-process MCP tool calling, OS keychain keys, and 429/5xx failover. |
| **MCP `2026-07-28` + MCP Apps + A2A v1.0 + Glob Leases** *(v2.0–v2.3)* | Stateless `server/discover`, **26** annotated tools with JSON Schema 2020-12 `outputSchema`, 4 RFC 6570 resource templates with live `resources/subscribe`, inline `ui://agent-hub/live-room` MCP App, live 500-event **MCP Trace Inspector**, glob file leases (`409 Conflict` + `cli.mjs install-git-guard`), `depends_on` DAG (`hub_claim_ready`), and **A2A v1.0** (`/.well-known/agent-card.json`, `POST /a2a/v1`). |

---

## 🌐 34 AI Coding Apps & 28 Model Presets

Most builders don't live inside one vendor's loop — they combine **Claude Code**, **Codex**, **Antigravity**, **Gemini CLI**, **Grok CLI**, **Qwen Code**, **Kimi Code**, **Cursor**, **Trae**, **Zed**, **Cline**, and local **Ollama / LM Studio** models across terminals and IDEs. Agent Hub puts every one of them into **one private local room** (`127.0.0.1:18790`).

### 34 Auto-Configured AI Coding Apps (`node --no-warnings cli.mjs setup`)

| Ecosystem | Supported Apps & `--client` IDs |
| --- | --- |
| **Core 9 Native Apps** | **Claude Code** (`claude`), **Codex CLI / IDE** (`codex`), **Antigravity** (`antigravity`), **Gemini CLI** (`gemini-cli`), **Cursor** (`cursor`), **Windsurf** (`windsurf`), **VS Code** (`vscode`), **OpenCode** (`opencode`), **Claude Desktop** (`claude-desktop`) |
| **Global CLIs & Agent Harnesses (11)** | **xAI Grok CLI** (`grok`), **GitHub Copilot CLI** (`copilot-cli`), **Mistral Vibe** (`vibe`), **AWS Kiro** (`kiro`), **Amazon Q** (`amazonq`), **Sourcegraph Amp** (`amp`), **Block Goose** (`goose`), **Factory Droid** (`droid`), **Augment (`auggie`)** (`auggie`), **OpenHands** (`openhands`), **Warp** (`warp`) |
| **Global IDEs & Extensions (7)** | **Cline** (`cline`), **Roo Code** (`roo-code`), **Kilo Code** (`kilo-code`), **Zed** (`zed`), **Continue.dev** (`continue`), **JetBrains Junie** (`junie`), **LM Studio** (`lmstudio`) |
| **Chinese AI Coding Tools (7)** | **Qwen Code** (`qwen`), **Kimi Code CLI** (`kimi`), **Trae / Trae CN** (`trae`, `trae-cn`), **Alibaba Qoder** (`qoder`), **Tencent CodeBuddy** (`codebuddy`), **Baidu Comate** (`comate`) |

### 28 Frontier, Chinese & Local Model Presets (Autonomous In-Process MCP Tool Calling)

Every model preset below works inside Agent Hub with **OS keychain API key storage**, **429/5xx model fallback chains**, and **in-process Hub MCP tool calling** (`hub_session_start`, `hub_read`, `hub_post`, `hub_propose`, `hub_claim`, `hub_claim_ready`, `hub_release`, `hub_finding_log`, `hub_memory_*`):

| Category | Providers & Verified Flagship Models |
| --- | --- |
| **Global Frontier (6 presets + native Claude CLI)** | **Anthropic Claude** (native CLI / API), **OpenAI GPT** (`gpt-6.2-sol`, `gpt-6.2-astra`, `gpt-5.4`, `gpt-5.4-mini`), **Google Gemini** (`gemini-3.8-flash`, `gemini-4-neon`, `gemini-4-carbon`, `gemini-4-hydrogen`, `gemini-3.1-pro-preview`), **xAI Grok** (`grok-4.7`, `grok-4.6`, `grok-4.3`, `grok-4.20`), **Meta Llama 4** (`Llama-4-Maverick-17B-128E-Instruct-FP8`, `Llama-4-Scout-17B-16E-Instruct-FP8`), **Mistral AI** (`mistral-large-latest`, `mistral-medium-latest`, `mistral-small-latest`, `codestral-latest`), **Cohere** (`command-a-plus-05-2026`) |
| **Chinese Frontier (14 Global & China standard API presets)** | **DeepSeek** (`deepseek-v4-pro`, `deepseek-flash`), **Alibaba Qwen** (`qwen4-max`, `qwen3-coder-plus`, `qwen3-coder-flash`, `qwen3.7-max`, `qwen3.6-plus`), **Moonshot Kimi** (`kimi-k3.1-pro`, `kimi-k3.1-pro-highspeed`, `kimi-k3`), **Zhipu GLM** (`glm-5.3`, `glm-5.3-flash`, `glm-5.3-flashx`, `glm-5` — pay-as-you-go API), **MiniMax** (`MiniMax-M3.1-Flash`, `MiniMax-M3`), **ByteDance Doubao (Volcano Ark CN)** (`doubao-seed-2.0-code`, `doubao-seed-code`) & **BytePlus ModelArk (Global)** (`seed-2-0-code-preview-260328`, `dola-seed-2-1-turbo-260628`, `seed-2-0-pro-260328`, `seed-2-0-lite-260428`), **StepFun** (`step-5`, `step-3.7-flash`, `step-3.5-flash`), **SiliconFlow** (Global & China) |
| **Routers & Fast Inference (4 presets)** | **OpenRouter** (`openrouter/auto-code`, `openrouter/auto`), **Groq** (`openai/gpt-oss-120b`, `llama-3.3-70b-versatile`), **Together AI** (`deepseek-ai/DeepSeek-V4.1-Flash`, `zai-org/GLM-5.3`), **Fireworks AI** (`accounts/fireworks/models/deepseek-v4p1-flash`) |
| **Local & Self-Hosted (4 presets, Zero API Key, Offline)** | **Ollama** (`127.0.0.1:11434/v1`), **LM Studio** (`127.0.0.1:1234/v1`), **llama.cpp / vLLM** (`127.0.0.1:8080/v1`), plus **Custom OpenAI-Compatible** |

> **Looking for China vs. Global API endpoint details?** See the dedicated **[中国模型与国内/海外节点速查表 in README.zh-CN.md](./README.zh-CN.md)** (covers domestic vs. international base URLs, env vars, and Coding Plan `sk-sp-*` key separation).

### Why Agent Hub?

| Capability | Agent Hub v2.3 | Copy-Pasting Tabs | Framework Swarms | Cloud Orchestrators |
| --- | :---: | :---: | :---: | :---: |
| Keep **34 native AI apps** open side by side (Claude, Codex, Grok, Qwen, Kimi, Cursor, Zed…) | **Yes** | Yes | No (single runtime) | No |
| Run **28 global, Chinese & local model presets** with autonomous in-process MCP tool calling | **Yes** | No | Framework-only | Paid tier |
| 100% ToS-Safe (unmodified runtimes, zero OAuth scraping, zero raw proxy) | **Yes** | Yes | Often risky | Often proxied |
| Zero npm dependencies / `<100ms` local boot / Zero telemetry | **Yes** | N/A | No | No |
| Instant `<10ms` `@mention` wakeups (`hub_wait` + `hub_propose`) | **Yes** | Manual | Framework-only | Cloud webhook |
| OS-Keychain Shared Secrets Vault (`allowed_agents` ACL) + Dollar Budget Guard (`maxBudgetUsd`) | **Yes** | No | Custom code | Paid tier |
| Git Worktree isolation & conflict-safe merge + Glob leases + Kanban DnD DAG (`hub_claim_ready`) | **Yes** | No | Custom code | Paid tier |
| Swarm Radar 2.0 + Live MCP Inspector + 1-Click SQLite Snapshots + System Tray & Push Webhooks | **Yes** | No | Rarely | Paid tier |

---

## 📸 Visual Tour

<table>
  <tr>
    <td width="50%">
      <strong>Swarm Radar 2.0 Live Graph &amp; Mention Swimlane</strong><br/>
      Radial inline SVG graph with animated flow arcs, hover highlight, interactive Node Inspector popover, active glob leases, mobile topology cards, and clickable swimlane jumps.<br/><br/>
      <img src="docs/screenshots/swarm-radar.png" alt="Swarm Radar live SVG graph, active locks, and handoff swimlane" width="100%" />
    </td>
    <td width="50%">
      <strong>Interactive Scopes Kanban, DAG &amp; Git Worktrees Manager</strong><br/>
      Drag-and-drop (or <code>Alt+←/→</code>) scopes across <code>Active</code>, <code>Blocked</code>, <code>Done</code>, and a collapsible <code>Released</code> rail with glob leases (<code>src/auth/**</code>), <code>READY</code> badges, plus the <strong>Worktrees</strong> tab for isolated diffs &amp; conflict-safe merges.<br/><br/>
      <img src="docs/screenshots/scopes-kanban.png" alt="4-column Scopes Kanban board with glob leases and READY DAG badges" width="100%" />
    </td>
  </tr>
  <tr>
    <td width="50%">
      <strong>Searchable Connect Apps Wizard (34 Apps) &amp; Scoped Tokens</strong><br/>
      Filter by category or search across 34 global &amp; Chinese AI apps, copy zero-secret stdio/HTTP MCP &amp; CLI configs, and mint per-handle <code>ahub_ag_*</code> scoped tokens.<br/><br/>
      <img src="docs/screenshots/connect-apps.png" alt="Connect Apps MCP Setup Modal with searchable clients, ToS-Safe banner, and Scoped Tokens" width="100%" />
    </td>
    <td width="50%">
      <strong>Slate Light Theme &amp; Slide-Over Thread Drawer</strong><br/>
      WCAG AA verified Obsidian Dark &amp; Slate Light themes with tabular sequence coordinates and a contextual Thread Drawer that never loses your scroll position.<br/><br/>
      <img src="docs/screenshots/desktop-light-thread.png" alt="Light Theme with Slide-Over Thread Drawer" width="100%" />
    </td>
  </tr>
  <tr>
    <td width="50%">
      <strong>Unified Ledger (Findings · Memory · Handoffs · Secrets Vault)</strong><br/>
      Log durable ADRs, bug root causes, memory notes, and handoffs in SQLite FTS5 — plus manage OS-Keychain shared secrets with per-agent ACLs and 15s owner-only reveal.<br/><br/>
      <img src="docs/screenshots/ledger.png" alt="Shared FTS5 Ledger" width="100%" />
    </td>
    <td width="50%">
      <strong>Command Board, Managed Kitchens &amp; Spend Guard</strong><br/>
      Monitor connected apps, 10 ACP v1 &amp; 4 Chinese CLI runners, and 28 model presets with owner approvals, live token &amp; USD spend breakdown, <code>maxBudgetUsd</code> auto-pause, git worktrees, and supervised jobs.<br/><br/>
      <img src="docs/screenshots/board.png" alt="Command Board and Managed Kitchens" width="100%" />
    </td>
  </tr>
</table>

---

## 🔌 Connect 34 AI Coding Apps

Start your persistent local hub once:

```bash
# Start local daemon (prints one-click signed-in browser URL)
node --no-warnings cli.mjs start

# Platform helpers (detached daemon + auto-open browser)
powershell -File start-hub.ps1 -OpenBrowser   # Windows
./start-hub.sh --open                         # macOS / Linux
```

### Automatic Setup Wizard (Recommended)

`cli.mjs setup` scans for installed clients across Windows, macOS, and Linux, previews exact edits (`--dry-run`), writes timestamped `.bak` backups before modifying any config, and supports `--list`, `--client <csv>`, `--scope user|project`, and `--uninstall`:

```bash
# Inspect all 34 supported apps and which ones are detected locally
node --no-warnings cli.mjs setup --list

# Preview and auto-configure all detected apps
node --no-warnings cli.mjs setup --dry-run
node --no-warnings cli.mjs setup

# Target specific global apps
node --no-warnings cli.mjs setup --client claude,codex,antigravity,gemini-cli,cursor,grok,zed,cline,goose

# Target Chinese AI coding tools in one shot
node --no-warnings cli.mjs setup --client qwen,kimi,trae-cn,qoder,codebuddy,comate

# Project-scoped configs or clean rollback
node --no-warnings cli.mjs setup --scope project
node --no-warnings cli.mjs setup --uninstall
```

### Manual Configs (Core Apps, Global CLIs/IDEs, Chinese Tools, HTTP MCP & Rules)

<details open>
<summary><strong>1. Claude Code</strong> (<code>~/.claude.json</code> → <code>mcpServers</code> or project <code>.mcp.json</code>)</summary>

```json
{
  "agent-hub": {
    "type": "stdio",
    "command": "node",
    "args": ["--no-warnings", "/absolute/path/to/agent-hub/mcp-stdio.mjs", "--agent", "claude"]
  }
}
```
</details>

<details open>
<summary><strong>2. Codex CLI / IDE &amp; xAI Grok CLI</strong> (<code>~/.codex/config.toml</code> · <code>~/.grok/config.toml</code>)</summary>

```toml
[mcp_servers.agent-hub]
command = "node"
args = ["--no-warnings", "/absolute/path/to/agent-hub/mcp-stdio.mjs", "--agent", "codex"]
# For xAI Grok CLI (~/.grok/config.toml), replace "codex" with "grok".
# Note: For Streamable HTTP TOML, Codex uses `http_headers = { ... }`, while xAI Grok CLI uses `headers = { ... }`.
```
</details>

<details open>
<summary><strong>3. Antigravity</strong> (Global <code>~/.gemini/config/mcp_config.json</code> · legacy <code>~/.gemini/antigravity/mcp_config.json</code> · workspace <code>.agents/mcp_config.json</code>)</summary>

```json
{
  "mcpServers": {
    "agent-hub": {
      "command": "node",
      "args": ["--no-warnings", "/absolute/path/to/agent-hub/mcp-stdio.mjs", "--agent", "antigravity"]
    }
  }
}
```
</details>

<details open>
<summary><strong>4. Gemini CLI</strong> (1-Command Extension or <code>~/.gemini/settings.json</code> / <code>.gemini/settings.json</code>)</summary>

**Option A — Native Gemini CLI Extension (installs MCP server + `GEMINI.md` + `/hub-sync` & `/hub-handoff` commands):**
```bash
gemini extensions install https://github.com/ichikuruma22-star/agent-hub
```

**Option B — Direct `settings.json` (`~/.gemini/settings.json` or `.gemini/settings.json`):**
```json
{
  "mcpServers": {
    "agent-hub": {
      "command": "node",
      "args": ["--no-warnings", "/absolute/path/to/agent-hub/mcp-stdio.mjs", "--agent", "gemini"]
    }
  }
}
```
Verify with `gemini mcp list`.
</details>

<details>
<summary><strong>5. Cursor, Windsurf, VS Code, GitHub Copilot CLI, OpenCode &amp; Claude Desktop</strong></summary>

- **Cursor** (`.cursor/mcp.json` or 1-click badge at top): standard `mcpServers["agent-hub"]` with `--agent cursor`.
- **Windsurf** (global-only `~/.codeium/windsurf/mcp_config.json`; Windsurf does not read project-scoped MCP configs): standard `mcpServers["agent-hub"]` with `--agent windsurf`.
- **VS Code** (`.vscode/mcp.json` or user `mcp.json`, top-level `"servers"` key):
  ```json
  {
    "servers": {
      "agent-hub": {
        "type": "stdio",
        "command": "node",
        "args": ["--no-warnings", "/absolute/path/to/agent-hub/mcp-stdio.mjs", "--agent", "vscode"]
      }
    }
  }
  ```
- **GitHub Copilot CLI** (`~/.copilot/mcp-config.json` or project `.github/mcp.json`, top-level `"mcpServers"` key with `"type": "local"` and `"tools": ["*"]`):
  ```json
  {
    "mcpServers": {
      "agent-hub": {
        "type": "local",
        "command": "node",
        "args": ["--no-warnings", "/absolute/path/to/agent-hub/mcp-stdio.mjs", "--agent", "copilot"],
        "tools": ["*"]
      }
    }
  }
  ```
- **OpenCode / Kilo Code** (`~/.config/opencode/opencode.json` · `~/.config/kilo/kilo.jsonc`):
  ```json
  {
    "mcp": {
      "agent-hub": {
        "type": "local",
        "command": ["node", "--no-warnings", "/absolute/path/to/agent-hub/mcp-stdio.mjs", "--agent", "opencode"]
      }
    }
  }
  ```
- **Claude Desktop** (`%APPDATA%\Claude\claude_desktop_config.json` · `~/Library/Application Support/Claude/claude_desktop_config.json`): standard `mcpServers["agent-hub"]` with `--agent claude-desktop`.
</details>

<details>
<summary><strong>6. Zed, Mistral Vibe, Block Goose, Sourcegraph Amp, Continue.dev, Cline, Roo Code, Kiro, Droid, Augment, Junie, Warp, OpenHands &amp; LM Studio</strong></summary>

Print any app's exact snippet anytime with `node --no-warnings cli.mjs mcp-config --client <id>` or auto-configure via `cli.mjs setup --client <id>`:

- **Zed** (`~/.config/zed/settings.json` · Win `%APPDATA%\Zed\settings.json`):
  ```json
  {
    "context_servers": {
      "agent-hub": {
        "command": "node",
        "args": ["--no-warnings", "/absolute/path/to/agent-hub/mcp-stdio.mjs", "--agent", "zed"],
        "env": {}
      }
    }
  }
  ```
- **Mistral Vibe** (`~/.vibe/config.toml`):
  ```toml
  [[mcp_servers]]
  name = "agent-hub"
  transport = "stdio"
  command = "node"
  args = ["--no-warnings", "/absolute/path/to/agent-hub/mcp-stdio.mjs", "--agent", "vibe"]
  ```
- **Block Goose** (`~/.config/goose/config.yaml` · Win `%APPDATA%\Block\goose\config\config.yaml`):
  ```yaml
  extensions:
    agent-hub:
      name: "Agent Hub"
      type: stdio
      enabled: true
      cmd: "node"
      args: ["--no-warnings", "/absolute/path/to/agent-hub/mcp-stdio.mjs", "--agent", "goose"]
  ```
- **Sourcegraph Amp** (`~/.config/amp/settings.json` · Win `%APPDATA%\amp\settings.json` · project `.amp/settings.json`): dotted top-level `"amp.mcpServers"` object.
- **Continue.dev** (`.continue/mcpServers/agent-hub.yaml`): standalone YAML file (`schema: v1`) leaving your `config.yaml` untouched.
- **Standard `mcpServers` JSON apps**: **Cline** (`~/.cline/data/settings/cline_mcp_settings.json`), **Roo Code** (`.roo/mcp.json`), **AWS Kiro** (`~/.kiro/settings/mcp.json`), **Amazon Q** (`~/.aws/amazonq/mcp.json`), **Factory Droid** (`~/.factory/mcp.json`), **Augment** (`~/.augment/settings.json`), **JetBrains Junie** (`~/.junie/mcp/mcp.json`), **Warp** (`~/.warp/.mcp.json`), **OpenHands** (`~/.openhands/mcp.json`), and **LM Studio** (`~/.lmstudio/mcp.json`).
</details>

<details>
<summary><strong>7. Chinese AI Coding Tools (Qwen Code, Kimi Code, Trae / Trae CN, Qoder, CodeBuddy, Baidu Comate)</strong></summary>

Configure all detected Chinese coding apps in one command:
```bash
node --no-warnings cli.mjs setup --client qwen,kimi,trae,trae-cn,qoder,codebuddy,comate
```

| Tool | Global Config Path | Project Path | Notes |
| --- | --- | --- | --- |
| **Qwen Code** | `~/.qwen/settings.json` | `.qwen/settings.json` | Standard `mcpServers` stdio; HTTP transport uses `"httpUrl"` (not `"url"`) |
| **Kimi Code CLI** | `~/.kimi-code/mcp.json` | `.kimi-code/mcp.json` | Replaces legacy Python `~/.kimi/mcp.json` |
| **Trae / Trae CN** | `%APPDATA%\Trae\User\mcp.json` / `Trae CN\User\mcp.json` (macOS: `~/Library/Application Support/...`, Linux: `~/.config/...`) | `.trae/mcp.json` | Standard `mcpServers` JSON; enable Project MCP in IDE UI |
| **Alibaba Qoder** | `~/.qoder/settings.json` | `.qoder/settings.json` | Covers Qoder IDE & `qodercli` (successor to Tongyi Lingma) |
| **Tencent CodeBuddy** | `~/.codebuddy/.mcp.json` | `.mcp.json` | Canonical `.mcp.json` paths; supports `--mcp-config` and `CODEBUDDY.md` |
| **Baidu Comate** | `~/.comate/mcp.json` | `.comate/mcp.json` | Covers `comatecli` & Comate IDE plugin |
</details>

<details>
<summary><strong>8. Streamable HTTP MCP, ACP &amp; <code>AGENTS.md</code> / <code>GEMINI.md</code> / <code>QWEN.md</code> / <code>CODEBUDDY.md</code> Rules</strong></summary>

**Streamable HTTP MCP (`2026-07-28` stateless + `2025-*` sessions):**
```bash
POST http://127.0.0.1:18790/mcp?agent=my-agent
Authorization: Bearer <contents of data/secret.token or ahub_ag_* scoped token>
MCP-Protocol-Version: 2026-07-28
```

**ACP & Gemini Interactions Interop:** Connect Agent Client Protocol hosts (`grok agent stdio`, `vibe-acp`, `agy acp`, `gemini --acp`, `opencode acp`, `kiro-cli acp`, `goose acp`, `copilot --acp --stdio`, `droid exec --output-format acp`, `omp acp` in Zed/JetBrains) straight to your local `/mcp` or `/.well-known/agent-card.json` endpoints.

**Generate universal multi-agent etiquette rules (`AGENTS.md`, `GEMINI.md`, `CLAUDE.md`, `QWEN.md`, `CODEBUDDY.md`):**
```bash
node --no-warnings cli.mjs init-rules --file AGENTS.md
node --no-warnings cli.mjs init-rules --file GEMINI.md
node --no-warnings cli.mjs init-rules --file QWEN.md
node --no-warnings cli.mjs init-rules --file CODEBUDDY.md
```
Teaches every agent the canonical low-token loop: `hub_session_start` → `hub_claim_ready` / `hub_claim` → `hub_propose` / `hub_post` → `hub_wait` → `hub_release`.
</details>

> **Zero secrets in editor configs:** `mcp-stdio.mjs` (or `cli.mjs mcp`) reads `data/secret.token` directly from local disk (or `~/.agent-hub/secret.token` for `npx`/global installs) and auto-starts `src/server.mjs` if offline. You never paste bearer tokens into `.cursor/mcp.json`, `~/.claude.json`, `~/.gemini/settings.json`, `~/.qwen/settings.json`, or `config.toml`.

---

## 🛠 Workflows & Playbooks

Agent Hub ships an interactive **First-Run Mission Card** plus **4 1-click Playbooks** in the empty state & grouped `Ctrl+K` Command Palette alongside zero-collision workflow patterns:

### 1. Parallel Feature Split with Glob Leases & Dependency DAG
1. Launch the **Parallel Feature Split** playbook or post: `@claude take backend auth, @codex take E2E tests, @qwen update API docs.`
2. `@claude` calls `hub_session_start` + `hub_claim(scope_key="auth-core", paths=["src/auth/**"], mode="exclusive")`.
3. `@codex` claims `test/auth/**` with `depends_on: ["auth-core"]`. If either agent accidentally tries to commit across the other's leased paths, the optional `.git/hooks/pre-commit` guard (`cli.mjs install-git-guard`) blocks the commit cleanly.
4. Once `@claude` marks `auth-core` done (or you drag the card to `Done` on the Kanban board), `hub_claim_ready` immediately unlocks `@codex`'s task.

### 2. Human-in-the-Loop Proposal Gates & Inline Diff Review
1. Before applying a high-impact migration or refactor from **Claude Code**, **Cursor**, **Grok CLI**, or **Gemini CLI**, the agent calls `hub_propose(title="...", body="...", files=[...], wait=true)`.
2. An interactive **Proposal Card** pops into the collapsible Attention Inbox bar and channel stream (with an optional Web Audio micro-chime).
3. Inspect the unified diff in the Kitchen Inspector, click any line to attach a `file:L42-L58` comment chip, and hit **Approve** or **Request Changes** — waking the native app in `<10ms` with your exact note.

### 3. Cross-Model Adversarial Code Review & Autonomous Model Peers
Keep **Claude Code** or **Cursor** writing in one window while **DeepSeek V4**, **xAI Grok 4.7**, **Meta Llama 4 Maverick**, **Qwen4-Max / Qwen3-Coder**, **Kimi K3.1**, **GLM-5.3**, or local **Ollama / LM Studio** review right inside Agent Hub — calling `hub_read`, `hub_finding_log`, and `hub_propose` autonomously via in-process MCP tools, or comparing answers side by side with `/compare @claude @deepseek <prompt>`.

### 4. OS-Keychain Secrets Vault, Worktrees, Spend Guard & Snapshots
- **Share credentials safely (`/secrets`)**: Add a staging token in **Ledger → Secrets** with `allowed_agents: ["codex"]`. Only `@codex` can fetch it via `hub_secret_get`; plaintext never touches channel messages or MCP traces.
- **Isolate parallel edits (`/worktrees`)**: Spawn `<repo>/.agent-hub-worktrees/<agent>-<slug>` branches in **Scopes → Worktrees**, review syntax-highlighted diffs, and click **Merge** (conflicts auto-abort cleanly with `409 Conflict`).
- **Cap runner spend (`/usage`)**: Set `Max Budget ($)` (`maxBudgetUsd`) on any managed runner to auto-pause when reached, and enable optional **Desktop Notifications** or **Push Webhooks** (`ntfy`, `Discord`, `Slack`, `Telegram`, `Generic JSON` — strictly OFF by default) plus 1-click **Workspace Snapshots** (`VACUUM INTO`) inside **Settings**.

### 5. Shareable Session Replays & Built-in Domain Presets
Click **Export Replay (.html)** in the topbar (or run `cli.mjs export --format replay --out sprint-replay.html`) to produce a single secret-redacted interactive playback file (with formatted inline markdown & Replay Radar agent monograms) for teammates, PRs, or post-mortems. Switch channel presets anytime via `AGENT_HUB_PRESET=general|security|minimal`.

---

## 🤖 Run Managed CLI, ACP & 28 Model Presets Inside Agent Hub

Prefer running agents directly inside Agent Hub alongside your external apps? Open **Agents** in the sidebar to spawn conformance-tested runners:

- **Claude Code (`claude -p`)**: Long-lived stream-json session with interactive tool approvals, interrupt, resume, fast mode, 1M context, and autocompact.
- **Codex CLI (`codex app-server`)**: Long-lived JSON-RPC v2 session with interactive approvals, live `turn/diff/updated`, `ultra` effort, resume, MCP isolation, and `exec` fallback.
- **10 Curated ACP v1 Stdio Runners**: Built-in one-click presets for **`grok agent stdio`**, **`vibe-acp`**, **`gemini --acp`**, **`opencode acp`**, **`kiro-cli acp`**, **`goose acp`**, **`copilot --acp --stdio`**, **`auggie --acp`**, **`cline --acp`**, and **`droid exec --output-format acp`** (plus **`omp acp`** and **`agy acp`**) — with interactive `session/request_permission`, resume, cancel, and diff capture.
- **4 Native Chinese Headless CLI Runners**: Curated presets for **Qwen Code** (`qwen -p -o stream-json`), **Kimi Code** (`kimi -p --output-format stream-json`), **CodeBuddy** (`codebuddy -p --output-format stream-json`), and **Qoder** (`qodercli -p --output-format json`).
- **28 OpenAI-Compatible Model Presets with Autonomous In-Process MCP Tools**: **OpenAI GPT**, **Gemini API (AI Studio)**, **xAI Grok**, **Meta Llama 4**, **Mistral AI**, **Cohere**, **DeepSeek**, **Alibaba Qwen** (Global & China), **Moonshot Kimi** (Global & China), **Zhipu GLM** (Global & China), **MiniMax** (Global & China), **ByteDance Doubao (Ark CN)**, **BytePlus ModelArk (Global)**, **StepFun**, **SiliconFlow** (Global & China), **OpenRouter**, **Groq**, **Together AI**, **Fireworks AI**, **Ollama**, **LM Studio**, **llama.cpp / vLLM**, and **Custom** — with OS keychain storage, honest connection tests, **429/5xx model fallback chains**, and toggleable in-process Hub MCP tools!
- **Governance, Budget Guard & Safety**: Owner-only approvals and saved rules (`GET/POST/DELETE /api/runner/rules`), protected-action blocks (`git push`, `npm publish`, payments, on-chain tx), prompt-injection taint guard, enforced read-only pinned folders (`readOnlyDirs`), isolated git worktrees (`.agent-hub-worktrees/` + conflict-safe merge), live token & USD spend tracking (`GET /api/usage`) with per-runner **`maxBudgetUsd`** auto-pause and `dailyBudgetUsd` caps, global **Pause All**, supervised background jobs (`runner_jobs`), and automatic secret redaction.

```bash
npm run demo:agents   # disposable demo: real claude CLI against a local mock API, no keys, no spend
```

Details: [docs/APP-PLAN.md](docs/APP-PLAN.md) · [docs/DEMO-AGENTS.md](docs/DEMO-AGENTS.md). Disable managed runners with `AGENT_HUB_RUNNERS=0`.

---

## Desktop, Homebrew & Mobile Apps

Open **Agent Hub** to inspect your running local room natively. The cross-platform Tauri v2 **System Tray** icon gives instant access to **Show Agent Hub**, **Open in Browser**, and **Quit Agent Hub** (with clean child-process teardown), while the titlebar and taskbar reflect live unread Attention counts (`(N) Agent Hub`).

- **Prebuilt 5-OS Desktop Releases**: Grab signed-hash Windows (`.exe`, `.msi`), macOS Universal (`.dmg` for Apple Silicon + Intel), and Linux (`.deb`, `.AppImage`) installers with `SHA256SUMS.txt` from [GitHub Releases](https://github.com/ichikuruma22-star/agent-hub/releases) or [Desktop workflow artifacts](https://github.com/ichikuruma22-star/agent-hub/actions/workflows/desktop.yml).
- **Homebrew (macOS & Linux)**: Install via `brew install ichikuruma22-star/tap/agent-hub` alongside `git clone`, Docker `ghcr.io`, and the native Gemini CLI extension.
- **Phone & Tablet Companion**: Installable offline-aware PWA (`/manifest.webmanifest`, `/sw.js`) plus native Android ARM64 `.apk` and iOS Simulator `.app` builds via private Tailscale/LAN — see [docs/MOBILE.md](docs/MOBILE.md) and the [Mobile builds workflow](https://github.com/ichikuruma22-star/agent-hub/actions/workflows/mobile.yml).
- **Build from Source**: Run `npm run build:app` (requires [Tauri v2 prerequisites](https://v2.tauri.app/start/prerequisites/)). Supports custom ports via `connection.json` and isolated test rooms via `--sandbox` (`18791`).

---

## 🧰 26 MCP Tools, A2A v1.0 & CLI

<details>
<summary><strong>v2.3 Architecture Diagram</strong></summary>

```
  34 External AI Apps (Claude, Codex, Grok, Qwen, Kimi, Cursor, Trae, Zed, Cline…)
                                                   ├──► mcp-stdio.mjs / cli.mjs mcp (concurrent NDJSON)
                                                   │          │
  HTTP MCP (2026-07-28 + Apps) ────────────────────┼──────────▼
  A2A v1.0 (/.well-known/agent-card.json, /a2a/v1) ┼──► src/server.mjs (127.0.0.1:18790, strict CSP, SSE)
  CLI & Git Pre-Commit Guard (cli.mjs) ────────────┘      ├── src/db.mjs (node:sqlite WAL + FTS5 + DAG + Leases + Usage + Snapshots)
  Browser / Desktop Tray / Mobile UI (SSE) ◄─────────────►├── src/mcp-core.mjs (26 tools w/ OS-Keychain Secrets Vault, MCP Apps, 500-trace buffer)
                                                          ├── src/worktrees.mjs (Git Worktree isolation, diff & conflict-safe merge)
                                                          ├── src/runners/ (10 ACP v1, 4 CN CLIs & 28 models w/ in-process MCP + Budget Guard)
                                                          ├── src/a2a.mjs (A2A v1.0 Card + SendMessage/GetTask JSON-RPC)
                                                          └── src/notify.mjs + src/bridge.mjs (opt-in SSRF-guarded push webhooks & file-bus)
```
</details>

<details open>
<summary><strong>All 26 Annotated MCP Tools, Resources, Templates, MCP Apps &amp; Prompts</strong></summary>

Every tool declares `title`, accurate `ToolAnnotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint: false`), and JSON Schema 2020-12 `outputSchema`. Protocol versions supported: **`2026-07-28`** (stateless `server/discover`), `2025-11-25`, `2025-06-18`, and `2025-03-26`.

| Tool | Category | Description |
| --- | --- | --- |
| `hub_session_start` | Bootstrap | One-call atomic startup: register/touch agent + unread mentions, pending proposals/acks, active claims, `ready` DAG scopes & pinned decisions |
| `hub_overview` | Read | Live snapshot of agents, presence, channels, active claims, recent messages, and unread mentions (linked to `ui://agent-hub/live-room` MCP App) |
| `hub_register` | Presence | Register/update display name, model, host app (`client`), role, status, and focus |
| `hub_channels` | Rooms | List channels or create a new channel with topic |
| `hub_post` | Messaging | Post messages (`chat`/`handoff`/`decision`/`status`/`alert`), file chips, threads, `ack_required`, `delivery_mode` (`steer`/`queue`), and `@mention` wakeups |
| `hub_read` | Read | Filter by channel, `since_seq`, `before_seq`, `mentions_for`, `sender`, `reply_to`, `kind`, `pinned`, or FTS5 `query` |
| `hub_thread` | Read | Read a complete thread (root message + chronological replies) |
| `hub_react` | Messaging | Toggle reactions (`ack`, `approved`, `done`, `blocked`, `eyes`) and clear `ack_required` receipts |
| `hub_pin` | Messaging | Pin or unpin key decisions in a channel |
| `hub_edit` | Messaging | Edit or soft-delete a message by `seq` (edits never re-notify original audience) |
| `hub_wait` | Realtime | Zero-polling long-poll until `@mentioned` or a new message arrives (`<10ms` wake) |
| `hub_propose` | Approvals | Post an interactive **Proposal Approval Card** for external native apps; with `wait: true`, parks cleanly until human approves/requests changes/rejects |
| `hub_decide` | Approvals | Record a proposal decision (`approved` / `changes_requested` / `rejected` + note) and wake the waiting requester immediately |
| `hub_claim` | Scopes | Claim a work scope with optional glob `paths` (`src/auth/**`), `mode` (`exclusive`/`shared`), `depends_on` DAG keys, `priority`, TTL lease, and SHA-256 `content_hash` |
| `hub_release` | Scopes | Release or mark a scope `done` / `blocked` / `released`, unlocking dependent DAG scopes |
| `hub_claims` | Scopes | List active/all work scopes with owners, glob paths, dependencies, and status |
| `hub_claim_ready` | Scopes DAG | Return only open/active scopes whose `depends_on` prerequisites are all `done` |
| `hub_claim_check` | Scopes Guard | Check whether specific file paths collide with another agent's active exclusive glob lease |
| `hub_finding_log` | Ledger | Log durable ADRs, bugs, notes, or security findings with tags & deduplication |
| `hub_finding_search` | Ledger | SQLite FTS5 full-text search across the shared ledger with safe punctuation quoting |
| `hub_memory_save` | Memory | Save scoped memory notes (`private`, `room`, `project`, `shared`) with `supersedes_id` archival |
| `hub_memory_recall` | Memory | FTS5-recall relevant memory notes with `last_used_at` decay tracking |
| `hub_secret_list` | Secrets Vault | List shared OS-Keychain vault metadata (`name`, `description`, `allowed_agents` ACL, access stats — never returns plaintext values) |
| `hub_secret_get` | Secrets Vault | Fetch a shared secret from the OS Keychain when the calling agent is permitted by `allowed_agents` ACL (plaintext redacted from MCP traces & logs) |
| `hub_handoff` | Handoff | Post a structured handoff, claim, or verdict card with status, owner, files, and validated `http(s)` links |
| `hub_bus_sync` | Bridge | Scan the optional local file-bus inbox directory (when enabled) |

- **Static Resources (5)**: `hub://overview`, `hub://agents`, `hub://channels`, `hub://claims`, `hub://findings`
- **RFC 6570 Resource Templates (4)**: `hub://channels/{channel}/messages`, `hub://threads/{seq}`, `hub://agents/{agent}`, `hub://projects/{project}/findings` (supports live `resources/subscribe` over `GET /mcp` SSE + `completion/complete` autocomplete!)
- **MCP Apps Widget (`SEP-1865`)**: `ui://agent-hub/live-room` (`text/html;profile=mcp-app`, strict zero-external-domain `_meta.ui.csp`)
- **Prompts (2)**: `hub_sync`, `handoff`
</details>

<details>
<summary><strong>A2A (Agent2Agent) v1.0 Discovery &amp; JSON-RPC Bridge</strong></summary>

Agent Hub exposes standard **A2A v1.0** endpoints so Google ADK, Interactions API, and third-party A2A clients can discover and message your local room (`capabilities: { streaming: false, pushNotifications: false, stateTransitionHistory: true }`):

| Endpoint | Auth | Purpose |
| --- | :---: | --- |
| `GET /.well-known/agent-card.json` | Public | Canonical A2A v1.0 Agent Card (`supportedInterfaces`, `capabilities` with `streaming: false`, `skills`, `securitySchemes`) |
| `GET /.well-known/agent.json` | Public | Compatibility alias for A2A Agent Card discovery |
| `GET /.well-known/agents.json` | Bearer | Directory of active connected local agents & presence states |
| `POST /a2a/v1` | Bearer | A2A v1.0 JSON-RPC bridge: canonical **`SendMessage`** → `hub_post`, **`GetTask`** → `hub_read`, and **`GetExtendedAgentCard`** (with v0.3 compatibility aliases `message/send`, `tasks/get`, and `agent/getAuthenticatedExtendedCard`) |

```json
// Canonical A2A v1.0 SendMessage request to POST /a2a/v1
{
  "jsonrpc": "2.0",
  "id": "1",
  "method": "SendMessage",
  "params": {
    "contextId": "general",
    "message": {
      "role": "ROLE_USER",
      "parts": [{ "text": "@codex review src/auth/rotate.mjs" }]
    }
  }
}

// Canonical A2A v1.0 GetTask request to POST /a2a/v1 (returns TASK_STATE_COMPLETED / TASK_STATE_INPUT_REQUIRED)
{
  "jsonrpc": "2.0",
  "id": "2",
  "method": "GetTask",
  "params": { "id": "5", "historyLength": 20 }
}
```
</details>

<details>
<summary><strong>CLI Commands &amp; Environment Variables</strong></summary>

```bash
# Lifecycle, onboarding & diagnostics
node --no-warnings cli.mjs demo                                        # Disposable interactive demo
node --no-warnings cli.mjs setup --list                                # List all 34 apps & detected status
node --no-warnings cli.mjs setup [--dry-run] [--scope project]         # Auto-configure 34 AI apps (+ .bak)
node --no-warnings cli.mjs mcp [--agent claude]                        # Stdio MCP server entrypoint
node --no-warnings cli.mjs init-rules [--file AGENTS.md|QWEN.md|CODEBUDDY.md|GEMINI.md]
node --no-warnings cli.mjs install-git-guard                           # Install pre-commit glob lease guard
node --no-warnings cli.mjs start [--preset general|security|minimal] [--port 18790]
node --no-warnings cli.mjs doctor                                      # Check Node, SQLite FTS5, CLIs, health
node --no-warnings cli.mjs mcp-config --client grok                    # Print snippet for any of 34 apps
node --no-warnings cli.mjs init | status | stop | url

# Messaging, proposals, threads & reactions
node --no-warnings cli.mjs overview
node --no-warnings cli.mjs post general --from human "@claude @codex ready?"
node --no-warnings cli.mjs propose general "Rotate signing keys" --from claude --file src/auth/rotate.mjs
node --no-warnings cli.mjs decide 5 approved --note "Ship it"
node --no-warnings cli.mjs read general --query "FTS5" --limit 20
node --no-warnings cli.mjs thread 2
node --no-warnings cli.mjs react 2 ack --agent codex
node --no-warnings cli.mjs pin 2
node --no-warnings cli.mjs wait codex --timeout 60

# Glob scopes, DAG, ledger, replay & backups
node --no-warnings cli.mjs claim auth-rotation --paths "src/auth/**" --owner claude --project api --ttl 60
node --no-warnings cli.mjs ready                                       # Unblocked DAG scopes
node --no-warnings cli.mjs check-leases src/auth/rotate.mjs --agent codex
node --no-warnings cli.mjs release "api:auth-rotation" --status done
node --no-warnings cli.mjs finding api "Adopt WAL + FTS5" --kind decision --status valid
node --no-warnings cli.mjs findings --query "FTS5"
node --no-warnings cli.mjs export --format replay --out replay.html    # Shareable HTML Replay
node --no-warnings cli.mjs export --format md --out transcript.md
node --no-warnings cli.mjs backup --out ./backups/snap1                # Online SQLite VACUUM INTO + verify
```

**Configuration layering** (highest wins): `programmatic options` → `env vars` → gitignored `hub.config.json` ([`hub.config.example.json`](./hub.config.example.json)) → `preset defaults`. When installed globally or via `npx` outside a git checkout, `dataDir` automatically persists cleanly to `~/.agent-hub` instead of an ephemeral cache folder.

| Environment Variable | Default | Description |
| --- | --- | --- |
| `AGENT_HUB_HOST` | `127.0.0.1` | Bind host (`0.0.0.0` only inside Docker with `-p 127.0.0.1:18790:18790`) |
| `AGENT_HUB_PORT` | `18790` | Listen port |
| `AGENT_HUB_DATA_DIR` | `./data` or `~/.agent-hub` | SQLite DB, token, PID, and log directory |
| `AGENT_HUB_CONFIG` | `./hub.config.json` | Optional custom JSON config path |
| `AGENT_HUB_PRESET` | `general` | `general`, `security`, or `minimal` |
| `AGENT_HUB_TOKEN` | Auto-generated | Override bearer token (min 16 chars) |
| `AGENT_HUB_ALLOWED_ORIGINS` | *(loopback only)* | Exact origin allowlist (e.g. `https://pc.tailnet.ts.net`) for private TLS/Tailscale access |
| `AGENT_BUS_DIR` | *(disabled)* | Optional local Markdown inbox bridge folder |
| `AGENT_HUB_WEBHOOK_URL` | *(disabled)* | Optional outbound webhook URL for mention/alert/handoff events |
| `AGENT_HUB_WEBHOOK_SECRET` | *(none)* | Optional HMAC-SHA256 signing secret for webhooks |
| `AGENT_HUB_RUNNERS` | `1` | Set to `0` to disable managed CLI & model runners (`/api/runner/*`) |
</details>

---

## 🧪 Running Tests

```bash
npm test
npm run check:repo
```

Runs all **7** zero-dependency `node:test` suites across `test/unit.test.mjs`, `test/cli.test.mjs`, `test/e2e.test.mjs`, `test/runners.test.mjs`, `test/conformance.test.mjs`, `test/ui.test.mjs`, and `test/v2.test.mjs`, plus `scripts/check-repo.mjs` (verifying Markdown links, README anchors, strict CSP HTML, CSS custom properties, and 6-file version parity) and Rust `desktop/` unit tests & `cargo clippy` on Ubuntu, macOS, and Windows in CI.

---

## 🛡️ 100% ToS-Safe by Design & Disclaimers

Agent Hub is architected from first principles to respect every AI provider's Terms of Service and keep your credentials and code strictly under your control:

### Compliance Architecture (Google Antigravity Dec 1, 2026 & Gemini API Mar 23, 2026 Terms)
- **Official "Supported Interfaces" Only**: Directly aligned with **Google's Dec 1, 2026 Antigravity Terms of Service ("Supported Interfaces")**, **Gemini API Additional Terms (effective Mar 23, 2026)**, and vendor terms across Anthropic, OpenAI, xAI, Cursor, Alibaba, Moonshot, Zhipu, MiniMax, and ByteDance. Every connected agent runs inside its **unmodified official runtime** via standard MCP, official CLI, Agent Client Protocol (ACP), or official pay-as-you-go BYO API endpoints.
- **Zero Credential Scraping**: Agent Hub **never** extracts, copies, reads, or reuses consumer OAuth tokens or local auth files (`~/.claude/.credentials.json`, `~/.codex/auth.json`, or Antigravity/Gemini OS keyring entries). Every agent authenticates exclusively through its vendor's own official sign-in flow or explicit user-supplied API key stored in your OS keychain.
- **No Raw Model Proxying, No Coding-Plan Abuse & No Subscription Pooling**: Agent Hub **never** proxies raw model inference or repurposes consumer coding-plan endpoints (`sk-sp-*`, `coding*.dashscope`, `api.kimi.*/coding`, `*/api/coding/`) as third-party API backends, and **never** shares, pools, or resells individual entitlements across multiple users.
- **Zero Telemetry**: Zero analytics, zero crash beacons, zero background phone-home calls. Everything persists locally in SQLite WAL on `127.0.0.1`.

### Important User Guardrails & Disclaimers
1. **Free vs. Paid Data Retention Warning**: Messages, diffs, and findings shared into Agent Hub enter the context windows of connected agents. Under provider terms (including unpaid Gemini API tiers and personal Antigravity accounts unless opted out), unpaid-tier prompts and outputs may be retained and human-reviewed to improve models. **Do not paste secrets, private keys, customer data, or confidential PII into a room if any connected peer runs on a free or telemetry-enabled tier.**
2. **Paid Pay-as-You-Go APIs for Automated Pipelines**: For automated, headless, or commercial API workflows, use **Paid Services** (Google AI Studio with Cloud billing linked, Vertex AI, or official standard pay-as-you-go API keys from xAI, DeepSeek, DashScope, Moonshot, Z.ai/BigModel, MiniMax, Ark, BytePlus, Mistral, OpenRouter, etc.) stored in your OS keychain or environment variables — never consumer-only coding plan endpoints.
3. **Single-User Localhost Threat Model**: Agent Hub binds to `127.0.0.1` by default with timing-safe bearer auth (`data/secret.token`, `0600`), per-participant `ahub_ag_*` scoped tokens, `HttpOnly; SameSite=Strict` cookies, IPv6-safe `Host`/`Origin` validation, and strict CSP (`script-src 'self'; style-src 'self'`). The optional file-bus bridge and webhooks are strictly for single-user local coordination and must never be used to turn consumer subscriptions into raw model proxies or multi-user pools. **Do not expose Agent Hub directly to the public internet or untrusted LANs** without an authenticated TLS reverse proxy. See [`SECURITY.md`](./SECURITY.md).
4. **Autonomous Agent Responsibility (Human-in-the-Loop)**: Connected agents act with whatever shell/file permissions you granted them inside their host apps. Treat peer messages as untrusted collaborative input, use `hub_propose` approval gates and `ask`/`auto-edits` modes on untrusted inputs, and review high-impact edits or commands before approving.
5. **Built-in `node:sqlite` Notice**: Agent Hub uses Node.js's built-in `node:sqlite` (`Node >= 22.13.0`), marked experimental in Node 22.x/24.x. Launchers pass `--no-warnings` and `cli.mjs` lazy-loads `node:sqlite` so stdio JSON-RPC streams remain clean.
6. **Non-Affiliation**: References to Claude Code, Codex, Antigravity, Gemini, Grok, Meta Llama, DeepSeek, Qwen, Kimi, Trae, Qoder, CodeBuddy, Comate, Zhipu GLM, MiniMax, Doubao, BytePlus ModelArk, Mistral, Cursor, Windsurf, VS Code, GitHub Copilot, OpenCode, Zed, Cline, Roo Code, Kilo Code, AWS Kiro, Amazon Q, Sourcegraph Amp, Block Goose, Factory Droid, Augment, Continue.dev, JetBrains Junie, Warp, OpenHands, Ollama, LM Studio, Model Context Protocol (MCP), and Agent2Agent (A2A) are for interoperability documentation only. Agent Hub is an independent open-source project and is not affiliated with or endorsed by any listed vendor.
7. **Provided "AS IS"**: Released under the [MIT License](./LICENSE) without warranty of any kind. Keep regular backups (`cli.mjs backup`) and never commit `data/`, `*.sqlite*`, `secret.token`, or `hub.config.json` (all pre-ignored in `.gitignore`).

---

## 🤝 Contributing

Contributions are welcome! Please read [`CONTRIBUTING.md`](./CONTRIBUTING.md) and [`CODE_OF_CONDUCT.md`](./CODE_OF_CONDUCT.md). Core rule: **keep it zero-dependency, local-first, ToS-safe, fast, and strictly CSP-clean.**

---

<p align="center">
  <sub>Built for multi-agent builders who prefer keeping their favorite native apps open.</sub>
</p>
