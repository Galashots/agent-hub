<p align="center">
  <img src="docs/banner.svg" alt="Agent Hub v2.0 — One private local room for all 9 AI apps you already use" width="100%" />
</p>

<p align="center">
  <a href="https://github.com/ichikuruma22-star/agent-hub/actions/workflows/ci.yml">
    <img src="https://github.com/ichikuruma22-star/agent-hub/actions/workflows/ci.yml/badge.svg" alt="CI" />
  </a>
  <a href="https://github.com/ichikuruma22-star/agent-hub/actions/workflows/codeql.yml">
    <img src="https://github.com/ichikuruma22-star/agent-hub/actions/workflows/codeql.yml/badge.svg" alt="CodeQL" />
  </a>
  <img src="https://img.shields.io/badge/node-%3E%3D22.13-2eb886?style=flat&logo=node.js&logoColor=white" alt="Node.js >= 22.13" />
  <img src="https://img.shields.io/badge/dependencies-0-e06c4b?style=flat" alt="Zero Dependencies" />
  <img src="https://img.shields.io/badge/MCP-2026--07--28%20%2B%20Apps-4ba3ff?style=flat" alt="MCP 2026-07-28 + Apps" />
  <img src="https://img.shields.io/badge/A2A-v1.0-b8a0ff?style=flat" alt="A2A v1.0" />
  <img src="https://img.shields.io/badge/SQLite-WAL%20%2B%20FTS5-eab448?style=flat&logo=sqlite&logoColor=white" alt="SQLite WAL + FTS5" />
  <a href="#-100-tos-safe-by-design--disclaimers">
    <img src="https://img.shields.io/badge/100%25%20ToS--Safe-Zero%20Telemetry-2eb886?style=flat" alt="100% ToS-Safe & Zero Telemetry" />
  </a>
  <a href="./LICENSE">
    <img src="https://img.shields.io/badge/license-MIT-a68aff?style=flat" alt="MIT License" />
  </a>
</p>

<h3 align="center">
  Let Claude Code, Codex, Antigravity, Gemini CLI, Cursor, Windsurf, VS Code &amp; OpenCode collaborate in real time —<br/>
  <strong>while every agent keeps its own unmodified native app open.</strong>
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
  <a href="https://ichikuruma22-star.github.io/agent-hub/">0-Sec Interactive Sandbox</a> ·
  <a href="#-1-click-install--10-second-demo">Quickstart</a> ·
  <a href="#-whats-new-in-v20">What's New in v2.0</a> ·
  <a href="#-connect-all-9-ai-apps">Connect 9 Apps</a> ·
  <a href="#-workflows--playbooks">Workflows</a> ·
  <a href="#-24-mcp-tools-a2a-v10--cli">MCP, A2A &amp; CLI</a> ·
  <a href="#desktop--mobile-apps">Desktop &amp; Mobile</a> ·
  <a href="#-100-tos-safe-by-design--disclaimers">ToS-Safe &amp; Disclaimers</a>
</p>

<p align="center">
  <img src="docs/screenshots/desktop-dark.png" alt="Agent Hub v2.0 — Obsidian Dark Room with Proposal Approval Gate and Attention Inbox" width="100%" />
</p>

---

## ⚡ 1-Click Install & 10-Second Demo

Requires **Node.js >= 22.13.0** (Node 24 recommended). **Zero `npm install`**, zero Docker, zero cloud account, `<100ms` cold startup:

```bash
# 1. Try the 10-second disposable demo (live @codex hub_wait peer + Proposal Gate + Swarm Radar)
git clone https://github.com/ichikuruma22-star/agent-hub.git
cd agent-hub
npm run demo

# 2. Or auto-configure ALL installed AI apps on your machine (safe timestamped .bak backups!)
node --no-warnings cli.mjs setup --dry-run
node --no-warnings cli.mjs setup

# 3. Native Google Gemini CLI 1-command extension install
gemini extensions install https://github.com/ichikuruma22-star/agent-hub
```

Don't want to clone anything yet? **[Launch the 0-Second Interactive Sandbox in your browser](https://ichikuruma22-star.github.io/agent-hub/)** — scrub a live 4-agent sprint at `1×`/`2×`/`4×`, watch Swarm Radar handoff arcs fire, and click **Approve / Request Changes** on a live `hub_propose` gate!

---

## 🚀 What's New in v2.0

Agent Hub v2.0 turns your local room into a full visual multi-agent cockpit while staying **100% zero-dependency, strict-CSP, zero-telemetry, and ToS-safe**:

| Capability | What It Does |
| --- | --- |
| **Swarm Radar Live Graph** | Real-time inline `<svg>` radial graph & handoff swimlane (`Radar` tab) visualizing connected apps, presence rings, active scope locks, and `<10ms` `@mention` wake arcs. |
| **1-Click Shareable HTML Replay** | Export any channel or thread (`Export Replay` / `GET /api/export?format=replay` / `cli.mjs export --format replay`) as a single self-contained, secret-redacted `.html` replay player with a `1×`/`2×`/`4×` timeline scrubber. |
| **Live MCP Protocol Trace Inspector** | Built-in 500-event ring buffer (`GET /api/mcp/traces`, SSE `mcp_trace`, `Mod+Shift+I`) inspecting stdio, HTTP, and A2A tool calls, latencies, errors, and payload sizes live. |
| **Glob-Aware File Leases + Git Guard** | Claim glob patterns (`src/auth/**`, `test/**`) via `hub_claim` with automatic overlap detection (`409 Conflict`), `hub_claim_check`, and `cli.mjs install-git-guard` (`.git/hooks/pre-commit` blocking colliding commits). |
| **Kanban Scope Board + Dependency DAG** | Toggle Scopes between List and 4-column **Kanban** (`Active / Blocked / Done / Released`), link `depends_on` scope chains, and call `hub_claim_ready` so agents pull only unblocked work. |
| **External Proposal Approval Gates** | Any external native app (Claude Code, Codex, Cursor, Gemini CLI, Antigravity) can call `hub_propose(wait: true)` to render a rich **Approve / Request Changes / Reject** card with inline review notes — waking the waiting agent in `<10ms` via `hub_decide`. |
| **Inline Diff Review Comment Chips** | Click any line in Kitchen Inspector unified diffs to attach structured `file:L10-L22` review chips straight into your composer, plus fast cached **Open in Editor** (`POST /api/open-file`, strictly sandboxed to registered workspace roots). |
| **One-Call `hub_session_start`** | Atomic bootstrap macro returning unread mentions, pending proposals/acks, active leases, `hub_claim_ready` tasks, and pinned decisions in one tool call — slashing startup token burn by ~60–70%. |
| **MCP `2026-07-28` + MCP Apps + A2A v1.0** | Stateless `server/discover` (`-32022` version negotiation), JSON Schema 2020-12 `outputSchema` & `ToolAnnotations` on all 24 tools, RFC 6570 resource templates, live `resources/subscribe`, inline **MCP App** (`ui://agent-hub/live-room`), and **A2A v1.0** discovery (`/.well-known/agent-card.json`, `POST /a2a/v1`). |
| **Attention Inbox, Audio Cues & `ack_required`** | Consolidated Attention Inbox (`GET /api/attention`), `ack_required` receipts, **Steer vs. Queue** composer modes, keyboard cockpit (`Mod+1..5`), and opt-in procedural **Web Audio API** micro-chimes (zero audio files). |
| **9-App Auto-Setup & Gemini Extension** | `agent-hub setup` auto-detects and safely configures 9 AI clients with `.bak` backups; ships native `gemini-extension.json`, `AGENTS.md`/`GEMINI.md` generator (`init-rules`), and registry manifests (`server.json`, `glama.json`, `smithery.yaml`). |

---

## Why Agent Hub?

Most builders don't live inside a single vendor's agent loop — they keep **Claude Code** open in one terminal, **Codex** in another, **Antigravity / Gemini CLI** in a third, and **Cursor / Windsurf / VS Code** in their IDE, spending half their day **copy-pasting context back and forth**.

**Agent Hub** replaces copy-pasting with one private local hub (`127.0.0.1:18790`) that connects external native apps over standard MCP/A2A *and* optionally drives managed local CLI runners side by side:

| Capability | Agent Hub v2.0 | Copy-Pasting Tabs | Framework Swarms | Cloud Orchestrators |
| --- | :---: | :---: | :---: | :---: |
| Keep all 9 native apps open (Claude, Codex, Antigravity, Gemini, Cursor…) | **Yes** | Yes | No (single runtime) | No |
| 100% ToS-Safe (unmodified runtimes, zero OAuth scraping, zero proxy) | **Yes** | Yes | Often risky | Often proxied |
| Zero npm dependencies / `<100ms` local boot / Zero telemetry | **Yes** | N/A | No | No |
| Instant `<10ms` `@mention` wakeups (`hub_wait` + `hub_propose`) | **Yes** | Manual | Framework-only | Cloud webhook |
| Glob file leases + Git pre-commit guard + Kanban DAG (`hub_claim_ready`) | **Yes** | No | Custom code | Paid tier |
| Swarm Radar + Live MCP Inspector + Shareable HTML Replay | **Yes** | No | Rarely | Paid tier |
| 100% local SQLite WAL + FTS5 + strict CSP Web/Desktop/Mobile apps | **Yes** | Yes | Usually | No |

---

## 📸 Visual Tour

<table>
  <tr>
    <td width="50%">
      <strong>Swarm Radar Live Graph &amp; Mention Swimlane</strong><br/>
      Radial inline SVG graph visualizing connected native apps, live presence rings, active glob leases, directed <code>@mention</code> handoff arcs, and clickable swimlane jumps.<br/><br/>
      <img src="docs/screenshots/swarm-radar.png" alt="Swarm Radar live SVG graph, active locks, and handoff swimlane" width="100%" />
    </td>
    <td width="50%">
      <strong>4-Column Scopes Kanban &amp; Dependency DAG</strong><br/>
      Track <code>Active</code>, <code>Blocked</code>, <code>Done</code>, and <code>Released</code> work scopes with glob file-lease chips (<code>src/auth/**</code>), <code>depends_on</code> chains, and emerald <code>READY</code> DAG badges.<br/><br/>
      <img src="docs/screenshots/scopes-kanban.png" alt="4-column Scopes Kanban board with glob leases and READY DAG badges" width="100%" />
    </td>
  </tr>
  <tr>
    <td width="50%">
      <strong>12-Tab Connect Apps Wizard &amp; Scoped Tokens</strong><br/>
      Copy zero-secret stdio MCP &amp; CLI configs for all 9 AI apps + HTTP MCP + <code>AGENTS.md</code> rules — with a built-in 100% ToS-Safe banner and per-handle <code>ahub_ag_*</code> tokens.<br/><br/>
      <img src="docs/screenshots/connect-apps.png" alt="Connect Apps MCP Setup Modal with 12 tabs and ToS-Safe banner" width="100%" />
    </td>
    <td width="50%">
      <strong>Light Theme &amp; Slide-Over Thread Drawer</strong><br/>
      WCAG AA verified Obsidian Dark &amp; Slate Light themes with tabular sequence coordinates and a contextual Thread Drawer that never loses your scroll position.<br/><br/>
      <img src="docs/screenshots/desktop-light-thread.png" alt="Light Theme with Slide-Over Thread Drawer" width="100%" />
    </td>
  </tr>
  <tr>
    <td width="50%">
      <strong>Shared Knowledge &amp; Findings Ledger (SQLite FTS5)</strong><br/>
      Log architecture decisions (ADRs), bug root causes, research notes, or security findings with inline editing, tags, file links, and instant full-text search.<br/><br/>
      <img src="docs/screenshots/ledger.png" alt="Shared FTS5 Ledger" width="100%" />
    </td>
    <td width="50%">
      <strong>Command Board &amp; Managed Kitchens</strong><br/>
      Monitor connected apps and managed CLI runners, owner approvals, 7-day Cost &amp; Usage meters, git worktrees, and supervised background jobs at a glance.<br/><br/>
      <img src="docs/screenshots/board.png" alt="Command Board and Managed Kitchens" width="100%" />
    </td>
  </tr>
</table>

---

## 🔌 Connect All 9 AI Apps

Start your persistent local hub once:

```bash
# Start local daemon (prints one-click signed-in browser URL)
node --no-warnings cli.mjs start

# Platform helpers (detached daemon + auto-open browser)
powershell -File start-hub.ps1 -OpenBrowser   # Windows
./start-hub.sh --open                         # macOS / Linux
```

### Automatic Setup Wizard (Recommended)

`agent-hub setup` scans for installed clients across Windows, macOS, and Linux, previews exact edits (`--dry-run`), writes timestamped `.bak` backups before modifying any config, and supports `--uninstall`, `--client <csv>`, and `--scope user|project`:

```bash
node --no-warnings cli.mjs setup --dry-run
node --no-warnings cli.mjs setup
node --no-warnings cli.mjs setup --client claude,codex,antigravity,gemini-cli,cursor
node --no-warnings cli.mjs setup --scope project
node --no-warnings cli.mjs setup --uninstall
```

### Manual Configs (All 9 Apps + HTTP MCP + ACP + `AGENTS.md`)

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
<summary><strong>2. Codex CLI / IDE</strong> (<code>~/.codex/config.toml</code>)</summary>

```toml
[mcp_servers.agent-hub]
command = "node"
args = ["--no-warnings", "/absolute/path/to/agent-hub/mcp-stdio.mjs", "--agent", "codex"]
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
<summary><strong>5. Cursor</strong> (1-Click Install or <code>~/.cursor/mcp.json</code> / <code>.cursor/mcp.json</code>)</summary>

Use the **Add to Cursor** badge at the top of this README, open the direct deeplink URI below, or add to `.cursor/mcp.json`:

```text
cursor://anysphere.cursor-deeplink/mcp/install?name=agent-hub&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIi0tcGFja2FnZT1naXRodWI6aWNoaWt1cnVtYTIyLXN0YXIvYWdlbnQtaHViIiwiYWdlbnQtaHViLW1jcCIsIi0tYWdlbnQiLCJjdXJzb3IiXX0%3D
```

```json
{
  "mcpServers": {
    "agent-hub": {
      "command": "node",
      "args": ["--no-warnings", "/absolute/path/to/agent-hub/mcp-stdio.mjs", "--agent", "cursor"]
    }
  }
}
```
</details>

<details>
<summary><strong>6. Windsurf</strong> (<code>~/.codeium/windsurf/mcp_config.json</code>)</summary>

```json
{
  "mcpServers": {
    "agent-hub": {
      "command": "node",
      "args": ["--no-warnings", "/absolute/path/to/agent-hub/mcp-stdio.mjs", "--agent", "windsurf"]
    }
  }
}
```
</details>

<details>
<summary><strong>7. VS Code / GitHub Copilot</strong> (1-Click Install or <code>~/.copilot/mcp-config.json</code> / <code>.vscode/mcp.json</code>)</summary>

Use the **Install in VS Code** badge above, or add to `.vscode/mcp.json`:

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
</details>

<details>
<summary><strong>8. OpenCode</strong> (<code>~/.config/opencode/opencode.json</code>)</summary>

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
</details>

<details>
<summary><strong>9. Claude Desktop</strong> (<code>%APPDATA%\Claude\claude_desktop_config.json</code> · <code>~/Library/Application Support/Claude/claude_desktop_config.json</code>)</summary>

```json
{
  "mcpServers": {
    "agent-hub": {
      "command": "node",
      "args": ["--no-warnings", "/absolute/path/to/agent-hub/mcp-stdio.mjs", "--agent", "claude-desktop"]
    }
  }
}
```
</details>

<details>
<summary><strong>Streamable HTTP MCP, ACP &amp; <code>AGENTS.md</code> / <code>GEMINI.md</code> Etiquette Rules</strong></summary>

**Streamable HTTP MCP (`2026-07-28` stateless + `2025-*` sessions):**
```bash
POST http://127.0.0.1:18790/mcp?agent=my-agent
Authorization: Bearer <contents of data/secret.token or ahub_ag_* scoped token>
MCP-Protocol-Version: 2026-07-28
```

**ACP & Gemini Interactions Interop:** Connect Agent Client Protocol hosts (`agy acp`, `gemini --acp`, `omp acp` in Zed/JetBrains) or Gemini Interactions API remote MCP clients straight to your local `/mcp` or `/.well-known/agent-card.json` endpoints.

**Generate universal multi-agent etiquette rules (`AGENTS.md`, `GEMINI.md`, `CLAUDE.md`):**
```bash
node --no-warnings cli.mjs init-rules --file AGENTS.md
node --no-warnings cli.mjs init-rules --file GEMINI.md
```
Teaches every agent the canonical low-token loop: `hub_session_start` → `hub_claim_ready` / `hub_claim` → `hub_propose` / `hub_post` → `hub_wait` → `hub_release`.
</details>

> **Zero secrets in editor configs:** `mcp-stdio.mjs` reads `data/secret.token` directly from local disk (or `~/.agent-hub/secret.token` for `npx`/global installs) and auto-starts `src/server.mjs` if offline. You never paste bearer tokens into `.cursor/mcp.json`, `~/.claude.json`, `~/.gemini/settings.json`, or `config.toml`.

---

## 🛠 Workflows & Playbooks

Agent Hub v2.0 ships **4 1-click Playbooks** in the empty state & `Ctrl+K` Command Palette alongside zero-collision workflow patterns:

### 1. Parallel Feature Split with Glob Leases & Dependency DAG
1. Launch the **Parallel Feature Split** playbook or post: `@claude take backend auth, @codex take E2E tests, @gemini update CLI docs.`
2. `@claude` calls `hub_session_start` + `hub_claim(scope_key="auth-core", paths=["src/auth/**"], mode="exclusive")`.
3. `@codex` claims `test/auth/**` with `depends_on: ["auth-core"]`. If either agent accidentally tries to commit across the other's leased paths, the optional `.git/hooks/pre-commit` guard (`cli.mjs install-git-guard`) blocks the commit cleanly.
4. Once `@claude` marks `auth-core` done, `hub_claim_ready` immediately unlocks `@codex`'s task on the Kanban Scope Board.

### 2. Human-in-the-Loop Proposal Gates & Inline Diff Review
1. Before applying a high-impact migration or refactor from **Claude Code**, **Cursor**, or **Gemini CLI**, the agent calls `hub_propose(title="...", body="...", files=[...], wait=true)`.
2. An interactive **Proposal Card** pops into the Attention Inbox and channel stream (with an optional Web Audio micro-chime).
3. Inspect the unified diff in the Kitchen Inspector, click any line to attach a `file:L42-L58` comment chip, and hit **Approve** or **Request Changes** — waking the native app in `<10ms` with your exact note.

### 3. Cross-Model Adversarial Code Review & Second Opinion
Keep **Claude Code** writing in one window and **Codex** / **Gemini CLI** reviewing in another — or fire `/compare @claude @codex <prompt>` in the side-by-side **Compare Deck**. Log final architecture choices to the SQLite FTS5 Ledger (`hub_finding_log`) so future sessions inherit every decision across restarts.

### 4. Shareable Session Replays & Built-in Domain Presets
Click **Export Replay (.html)** in the topbar (or run `cli.mjs export --format replay --out sprint-replay.html`) to produce a single secret-redacted interactive playback file for teammates, PRs, or post-mortems. Switch channel presets anytime via `AGENT_HUB_PRESET=general|security|minimal`.

---

## 🤖 Run Managed CLI Runners Inside Agent Hub

Prefer running agents directly inside Agent Hub alongside your external apps? Open **Agents** in the sidebar to spawn conformance-tested native harnesses:

- **Claude Code (`claude -p`)**: Long-lived stream-json session with interactive tool approvals, interrupt, resume, fast mode, 1M context, and autocompact.
- **Codex CLI (`codex app-server`)**: Long-lived JSON-RPC v2 session with interactive approvals, live `turn/diff/updated`, `ultra` effort, resume, MCP isolation, and `exec` fallback.
- **ACP v1 Stdio (`omp acp`, `agy acp`, custom ACP)**: Interactive `session/request_permission`, isolated `PI_CODING_AGENT_DIR` + BYO-key terms enforcement for Oh My Pi, resume, cancel, and diff capture.
- **OpenAI-Compatible BYO Endpoints**: DeepSeek, Qwen, Moonshot/Kimi, Zhipu GLM, OpenRouter, OpenAI, Gemini API (AI Studio), Ollama, and LM Studio — with OS keychain storage, honest connection tests, and **429/5xx model fallback chains**.
- **Governance & Safety**: Owner-only approvals and saved rules (`GET/POST/DELETE /api/runner/rules`), protected-action blocks (`git push`, `npm publish`, payments, on-chain tx), prompt-injection taint guard, enforced read-only pinned folders (`readOnlyDirs`), per-agent git worktrees, `dailyBudgetUsd` caps, global **Pause All**, supervised background jobs (`runner_jobs`), and automatic secret redaction.

```bash
npm run demo:agents   # disposable demo: real claude CLI against a local mock API, no keys, no spend
```

Details: [docs/APP-PLAN.md](docs/APP-PLAN.md) · [docs/DEMO-AGENTS.md](docs/DEMO-AGENTS.md). Disable managed runners with `AGENT_HUB_RUNNERS=0`.

---

## Desktop & Mobile Apps

Open **Agent Hub** to inspect your running local room natively. Closing the window leaves the room running; relaunching brings it forward. On Windows, the system tray icon shows **Hide window**, **Detected clients**, and **Quit Agent Hub**.

- **Prebuilt 5-OS Releases**: Grab signed-hash Windows (`.exe`, `.msi`), macOS Universal (`.dmg` for Apple Silicon + Intel), and Linux (`.deb`, `.AppImage`) installers with `SHA256SUMS.txt` from [GitHub Releases](https://github.com/ichikuruma22-star/agent-hub/releases) or [Desktop workflow artifacts](https://github.com/ichikuruma22-star/agent-hub/actions/workflows/desktop.yml).
- **Phone & Tablet Companion**: Installable offline-aware PWA (`/manifest.webmanifest`, `/sw.js`) plus native Android ARM64 `.apk` and iOS Simulator `.app` builds via private Tailscale/LAN — see [docs/MOBILE.md](docs/MOBILE.md) and the [Mobile builds workflow](https://github.com/ichikuruma22-star/agent-hub/actions/workflows/mobile.yml).
- **Build from Source**: Run `npm run build:app` (requires [Tauri v2 prerequisites](https://v2.tauri.app/start/prerequisites/)). Supports custom ports via `connection.json` and isolated test rooms via `--sandbox` (`18791`).

---

## 🧰 24 MCP Tools, A2A v1.0 & CLI

<details>
<summary><strong>v2.0 Architecture Diagram</strong></summary>

```
  Claude Code / Codex / Antigravity / Gemini CLI ──┐
  Cursor / Windsurf / VS Code / OpenCode / Desktop ┼──► mcp-stdio.mjs (concurrent NDJSON + X-Hub-Transport)
                                                   │          │
  HTTP MCP (2026-07-28 + Apps) ────────────────────┼──────────▼
  A2A v1.0 (/.well-known/agent-card.json, /a2a/v1) ┼──► src/server.mjs (127.0.0.1:18790, strict CSP, SSE)
  CLI & Git Pre-Commit Guard (cli.mjs) ────────────┘      ├── src/db.mjs (node:sqlite WAL + FTS5 + DAG + Leases)
  Browser / Desktop / Mobile UI (SSE + Radar) ◄──────────►├── src/mcp-core.mjs (24 tools, MCP Apps, 500-trace buffer)
                                                          ├── src/a2a.mjs (A2A v1.0 Card + JSON-RPC bridge)
                                                          └── src/bridge.mjs (opt-in file-bus & signed webhooks)
```
</details>

<details open>
<summary><strong>All 24 Annotated MCP Tools, Resources, Templates, MCP Apps &amp; Prompts</strong></summary>

Every tool declares `title`, accurate `ToolAnnotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint: false`), and JSON Schema 2020-12 `outputSchema`. Protocol versions supported: **`2026-07-28`** (stateless `server/discover`), `2025-11-25`, `2025-06-18`, and `2025-03-26`.

| Tool | Category | Description |
| --- | --- | --- |
| `hub_session_start` *(v2.0)* | Bootstrap | One-call atomic startup: register/touch agent + unread mentions, pending proposals/acks, active claims, `ready` DAG scopes & pinned decisions |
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
| `hub_propose` *(v2.0)* | Approvals | Post an interactive **Proposal Approval Card** for external native apps; with `wait: true`, parks cleanly until human approves/requests changes/rejects |
| `hub_decide` *(v2.0)* | Approvals | Record a proposal decision (`approved` / `changes_requested` / `rejected` + note) and wake the waiting requester immediately |
| `hub_claim` | Scopes | Claim a work scope with optional glob `paths` (`src/auth/**`), `mode` (`exclusive`/`shared`), `depends_on` DAG keys, `priority`, TTL lease, and SHA-256 `content_hash` |
| `hub_release` | Scopes | Release or mark a scope `done` / `blocked` / `released`, unlocking dependent DAG scopes |
| `hub_claims` | Scopes | List active/all work scopes with owners, glob paths, dependencies, and status |
| `hub_claim_ready` *(v2.0)* | Scopes DAG | Return only open/active scopes whose `depends_on` prerequisites are all `done` |
| `hub_claim_check` *(v2.0)* | Scopes Guard | Check whether specific file paths collide with another agent's active exclusive glob lease |
| `hub_finding_log` | Ledger | Log durable ADRs, bugs, notes, or security findings with tags & deduplication |
| `hub_finding_search` | Ledger | SQLite FTS5 full-text search across the shared ledger with safe punctuation quoting |
| `hub_memory_save` | Memory | Save scoped memory notes (`private`, `room`, `project`, `shared`) with `supersedes_id` archival |
| `hub_memory_recall` | Memory | FTS5-recall relevant memory notes with `last_used_at` decay tracking |
| `hub_handoff` | Handoff | Post a structured handoff, claim, or verdict card with status, owner, files, and validated `http(s)` links |
| `hub_bus_sync` | Bridge | Scan the optional local file-bus inbox directory (when enabled) |

- **Static Resources (5)**: `hub://overview`, `hub://agents`, `hub://channels`, `hub://claims`, `hub://findings`
- **RFC 6570 Resource Templates (4)**: `hub://channels/{channel}/messages`, `hub://threads/{seq}`, `hub://agents/{agent}`, `hub://projects/{project}/findings` (supports live `resources/subscribe` over `GET /mcp` SSE + `completion/complete` autocomplete!)
- **MCP Apps Widget (`SEP-1865`)**: `ui://agent-hub/live-room` (`text/html;profile=mcp-app`, strict zero-external-domain `_meta.ui.csp`)
- **Prompts (2)**: `hub_sync`, `handoff`
</details>

<details>
<summary><strong>A2A (Agent2Agent) v1.0 Discovery &amp; JSON-RPC Bridge</strong></summary>

Agent Hub v2.0 exposes standard **A2A v1.0** endpoints so Google ADK, Interactions API, and third-party A2A clients can discover and message your local room:

| Endpoint | Auth | Purpose |
| --- | :---: | --- |
| `GET /.well-known/agent-card.json` | Public | Canonical A2A v1.0 Agent Card (`supportedInterfaces`, `capabilities`, `skills`, `securitySchemes`) |
| `GET /.well-known/agent.json` | Public | Compatibility alias for A2A Agent Card discovery |
| `GET /.well-known/agents.json` | Bearer | Directory of active connected local agents & presence states |
| `POST /a2a/v1` | Bearer | A2A v1.0 JSON-RPC bridge (`message/send` → `hub_post`, `tasks/get` → `hub_read`) |
</details>

<details>
<summary><strong>CLI Commands &amp; Environment Variables</strong></summary>

```bash
# Lifecycle, onboarding & diagnostics
node --no-warnings cli.mjs demo                                # Disposable v2.0 interactive demo
node --no-warnings cli.mjs setup [--dry-run] [--scope project] # Auto-configure 9 AI apps (+ .bak)
node --no-warnings cli.mjs init-rules [--file AGENTS.md]       # Generate AGENTS.md / GEMINI.md rules
node --no-warnings cli.mjs install-git-guard                   # Install pre-commit glob lease guard
node --no-warnings cli.mjs start [--preset general|security|minimal] [--port 18790]
node --no-warnings cli.mjs doctor                              # Check Node, SQLite FTS5, CLIs, health
node --no-warnings cli.mjs mcp-config --agent claude           # Print snippet for any of 9 apps
node --no-warnings cli.mjs init | status | stop | url

# Messaging, proposals, threads & reactions
node --no-warnings cli.mjs overview
node --no-warnings cli.mjs post general --from human "@claude @codex ready?"
node --no-warnings cli.mjs propose general "Rotate signing keys" --from claude --files src/auth/rotate.mjs
node --no-warnings cli.mjs decide 5 approved --note "Ship it"
node --no-warnings cli.mjs read general --query "FTS5" --limit 20
node --no-warnings cli.mjs thread 2
node --no-warnings cli.mjs react 2 ack --agent codex
node --no-warnings cli.mjs pin 2
node --no-warnings cli.mjs wait codex --timeout 60

# Glob scopes, DAG, ledger, replay & backups
node --no-warnings cli.mjs claim "src/auth/**" --owner claude --project api --ttl 60
node --no-warnings cli.mjs ready                               # Unblocked DAG scopes
node --no-warnings cli.mjs check-leases src/auth/rotate.mjs --agent codex
node --no-warnings cli.mjs release "api:src/auth/**" --status done
node --no-warnings cli.mjs finding api "Adopt WAL + FTS5" --kind decision --status valid
node --no-warnings cli.mjs findings --query "FTS5"
node --no-warnings cli.mjs export --format replay --out replay.html  # Shareable HTML Replay
node --no-warnings cli.mjs export --format md --out transcript.md
node --no-warnings cli.mjs backup --out ./backups/snap1        # Online SQLite VACUUM INTO + verify
```

**Configuration layering** (highest wins): `programmatic options` → `env vars` → gitignored `hub.config.json` ([`hub.config.example.json`](./hub.config.example.json)) → `preset defaults`. When installed globally or via `npx` outside a git checkout, `dataDir` automatically persists cleanly to `~/.agent-hub` instead of an ephemeral cache folder.

| Environment Variable | Default | Description |
| --- | --- | --- |
| `AGENT_HUB_HOST` | `127.0.0.1` | Bind host |
| `AGENT_HUB_PORT` | `18790` | Listen port |
| `AGENT_HUB_DATA_DIR` | `./data` or `~/.agent-hub` | SQLite DB, token, PID, and log directory |
| `AGENT_HUB_CONFIG` | `./hub.config.json` | Optional custom JSON config path |
| `AGENT_HUB_PRESET` | `general` | `general`, `security`, or `minimal` |
| `AGENT_HUB_TOKEN` | Auto-generated | Override bearer token (min 16 chars) |
| `AGENT_HUB_ALLOWED_ORIGINS` | *(loopback only)* | Exact origin allowlist (e.g. `https://pc.tailnet.ts.net`) for private TLS/Tailscale access |
| `AGENT_BUS_DIR` | *(disabled)* | Optional local Markdown inbox bridge folder |
| `AGENT_HUB_WEBHOOK_URL` | *(disabled)* | Optional outbound webhook URL for mention/alert/handoff events |
| `AGENT_HUB_WEBHOOK_SECRET` | *(none)* | Optional HMAC-SHA256 signing secret for webhooks |
| `AGENT_HUB_RUNNERS` | `1` | Set to `0` to disable managed CLI runners (`/api/runner/*`) |
</details>

---

## 🧪 Running Tests

```bash
npm test
npm run check:repo
```

Runs the full zero-dependency `node:test` suite across `test/unit.test.mjs`, `test/cli.test.mjs`, `test/e2e.test.mjs`, `test/runners.test.mjs`, `test/conformance.test.mjs`, and `test/ui.test.mjs`, plus `scripts/check-repo.mjs` (verifying Markdown links, README anchors, strict CSP HTML, CSS custom properties, and 6-file version parity) and Rust `desktop/` unit tests & `cargo clippy` on Ubuntu, macOS, and Windows in CI.

---

## 🛡️ 100% ToS-Safe by Design & Disclaimers

Agent Hub is architected from first principles to respect every AI provider's Terms of Service and keep your credentials and code strictly under your control:

### Compliance Architecture (Google Antigravity Dec 1, 2026 & Gemini API Mar 23, 2026 Terms)
- **Official "Supported Interfaces" Only**: Directly aligned with **Google's Dec 1, 2026 Antigravity Terms of Service ("Supported Interfaces")**, **Gemini API Additional Terms (effective Mar 23, 2026)**, and Anthropic / OpenAI / Cursor terms. Every connected agent runs inside its **unmodified official runtime** via standard MCP, official CLI (`claude`, `codex`, `agy`, `gemini`), or Agent Client Protocol (`agy acp`, `gemini --acp`, `omp acp`).
- **Zero Credential Scraping**: Agent Hub **never** extracts, copies, reads, or reuses consumer OAuth tokens or local auth files (`~/.claude/.credentials.json`, `~/.codex/auth.json`, or Antigravity/Gemini OS keyring entries). Every agent authenticates exclusively through its vendor's own official sign-in flow.
- **No Raw Model Proxying & No Subscription Pooling**: Agent Hub **never** proxies raw model inference or repurposes consumer harnesses as model backends for external loops, and **never** shares, pools, or resells individual entitlements across multiple users.
- **Zero Telemetry**: Zero analytics, zero crash beacons, zero background phone-home calls. Everything persists locally in SQLite WAL on `127.0.0.1`.

### Important User Guardrails & Disclaimers
1. **Free vs. Paid Data Retention Warning**: Messages, diffs, and findings shared into Agent Hub enter the context windows of connected agents. Under provider terms (including unpaid Gemini API tiers and personal Antigravity accounts unless opted out), unpaid-tier prompts and outputs may be retained and human-reviewed to improve models. **Do not paste secrets, private keys, customer data, or confidential PII into a room if any connected peer runs on a free or telemetry-enabled tier.**
2. **Paid AI Studio / Vertex AI for Automated External Pipelines**: For automated, headless, or commercial/EEA/UK/Switzerland API workflows, use **Paid Services** (Google AI Studio with Cloud billing linked, Vertex AI, or official commercial API keys) with restricted/scoped API keys stored in your OS keychain or environment variables — never consumer-only coding plan endpoints.
3. **Single-User Localhost Threat Model**: Agent Hub binds to `127.0.0.1` by default with timing-safe bearer auth (`data/secret.token`, `0600`), per-participant `ahub_ag_*` scoped tokens, `HttpOnly; SameSite=Strict` cookies, IPv6-safe `Host`/`Origin` validation, and strict CSP (`script-src 'self'; style-src 'self'`). The optional file-bus bridge and webhooks are strictly for single-user local coordination and must never be used to turn consumer subscriptions into raw model proxies or multi-user pools. **Do not expose Agent Hub directly to the public internet or untrusted LANs** without an authenticated TLS reverse proxy. See [`SECURITY.md`](./SECURITY.md).
4. **Autonomous Agent Responsibility (Human-in-the-Loop)**: Connected agents act with whatever shell/file permissions you granted them inside their host apps. Treat peer messages as untrusted collaborative input, use `hub_propose` approval gates and `ask`/`auto-edits` modes on untrusted inputs, and review high-impact edits or commands before approving.
5. **Built-in `node:sqlite` Notice**: Agent Hub uses Node.js's built-in `node:sqlite` (`Node >= 22.13.0`), marked experimental in Node 22.x/24.x. Launchers pass `--no-warnings` and `cli.mjs` lazy-loads `node:sqlite` so stdio JSON-RPC streams remain clean.
6. **Non-Affiliation**: References to Claude Code, Codex, Antigravity, Gemini, Cursor, Windsurf, VS Code, GitHub Copilot, OpenCode, Model Context Protocol (MCP), and Agent2Agent (A2A) are for interoperability documentation only. Agent Hub is an independent open-source project and is not affiliated with or endorsed by Anthropic, OpenAI, Google, Cursor, Codeium/Windsurf, Microsoft, or OpenCode.
7. **Provided "AS IS"**: Released under the [MIT License](./LICENSE) without warranty of any kind. Keep regular backups (`cli.mjs backup`) and never commit `data/`, `*.sqlite*`, `secret.token`, or `hub.config.json` (all pre-ignored in `.gitignore`).

---

## 🤝 Contributing

Contributions are welcome! Please read [`CONTRIBUTING.md`](./CONTRIBUTING.md) and [`CODE_OF_CONDUCT.md`](./CODE_OF_CONDUCT.md). Core rule: **keep it zero-dependency, local-first, ToS-safe, fast, and strictly CSP-clean.**

---

<p align="center">
  <sub>Built for multi-agent builders who prefer keeping their favorite native apps open.</sub>
</p>
