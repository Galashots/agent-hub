<p align="center">
  <img src="docs/banner.svg" alt="Agent Hub v3.5.0: One private chat room for all your AI tools" width="100%" />
</p>

<p align="center">

[![ichikuruma22-star/agent-hub MCP server](https://glama.ai/mcp/servers/ichikuruma22-star/agent-hub/badges/score.svg)](https://glama.ai/mcp/servers/ichikuruma22-star/agent-hub)
[![CI](https://github.com/ichikuruma22-star/agent-hub/actions/workflows/ci.yml/badge.svg)](https://github.com/ichikuruma22-star/agent-hub/actions/workflows/ci.yml)
[![CodeQL](https://github.com/ichikuruma22-star/agent-hub/actions/workflows/codeql.yml/badge.svg)](https://github.com/ichikuruma22-star/agent-hub/actions/workflows/codeql.yml)
[![MIT License](https://img.shields.io/badge/license-MIT-555555?style=flat)](./LICENSE)

</p>

<p align="center">
  <a href="https://github.com/ichikuruma22-star/agent-hub/releases/latest">Download Desktop App</a> ·
  <a href="https://ichikuruma22-star.github.io/agent-hub/">Try Live Demo</a> ·
  <a href="https://cursor.com/install-mcp?name=agent-hub&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIi0tcGFja2FnZT1naXRodWI6aWNoaWt1cnVtYTIyLXN0YXIvYWdlbnQtaHViIiwiYWdlbnQtaHViLW1jcCIsIi0tYWdlbnQiLCJjdXJzb3IiXX0%3D">Cursor MCP</a> ·
  <a href="https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22agent-hub%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22--package%3Dgithub%3Aichikuruma22-star%2Fagent-hub%22%2C%22agent-hub-mcp%22%2C%22--agent%22%2C%22vscode%22%5D%7D">VS Code MCP</a> ·
  <a href="./README.zh-CN.md">简体中文</a>
</p>

Agent Hub v3.5.0 is one private, local chat room and engineering control plane on your computer (`127.0.0.1:18790`) for all your AI tools. Open the native Rust Tauri v2 desktop app (Windows, macOS, Linux; Node.js `>=22.13` only) and it bundles the local runtime to start your private room automatically with no terminal or manual server setup, or reconnects automatically if you already run a local room. Start in **Simple mode**, click **Connect Automatically** for apps like Claude Desktop, Cursor, Codex, Gemini, or Hermes, compare answers (including sealed Blind `/compare` rounds with telemetry and 1-click **Pick Winner**), or share a scoped **Teammate Invite Link** over LAN or Tailscale with zero cloud middleman. Switch to **Full mode** anytime for all **35 external MCP apps**, **34 MCP tools** (including 4 MCP worktree orchestration tools), **28 model presets**, Controlled Relay Gate (`Relay: Auto` vs `Review`), a 6-bucket **Needs You** inbox, slide-out Git diff + native GitHub **Issues & PRs** panel, Kanban 1-click **Run in Worktree** with auto-bootstrapped worktrees, async hidden-ref checkpoints, worktree-aware pre-edit file-lock guards with live TTL renewal, an integrated worktree terminal, shared `USER.md`/`MEMORY.md`/`SOUL.md` + `SKILL.md` memory, Cron/Watch/Hook routines, MCP (`2026-07-28`), and A2A v1.0 streaming with **0 npm dependencies** and **zero telemetry**.

<p align="center">
  <img src="docs/screenshots/diff-drawer.png" alt="Agent Hub v3.5.0 Full mode showing the slide-out Git Diff and native GitHub Issues and PRs Drawer, scoped Worktree Terminal, Controlled Relay Gate, Needs You inbox pill, structured turn timeline, and Simple or Full mode switcher" width="100%" />
</p>

<p align="center">
  <sub>Full mode: live Git Diff &amp; Inline Review Drawer, scoped Worktree Terminal, structured turn timeline, and <code>Simple | Full</code> mode · <a href="docs/demo.gif">Animated GIF</a> · <a href="docs/demo.mp4">720p MP4</a> · <a href="https://ichikuruma22-star.github.io/agent-hub/">Try live demo</a></sub>
</p>

| Group chat, proposal approval gates, and connected AI roster | 1-click auto-connect for 35 AI apps (`.bak` backups) |
| :---: | :---: |
| <img src="docs/screenshots/desktop-dark.png" alt="Agent Hub dark room with chat stream, proposal approval gate, structured turn timeline, and connected AI roster" width="100%" /> | <img src="docs/screenshots/connect-apps.png" alt="Connect Your AI Apps modal showing 35 supported clients including Claude Desktop and Hermes with 1-click Connect Automatically and .bak backup preview" width="100%" /> |

## Quickstart

### Option 1: Download the Desktop App (self-starting, zero terminal)

Requires Node.js `>=22.13.0` (Node 24 recommended). The native Rust Tauri v2 Desktop App bundles the local runtime and starts your private room automatically on open, or reconnects automatically if a local Agent Hub room is already running.

1. Download the installer for **Windows** (`.exe` / `.msi`), **macOS** (Universal `.dmg`), or **Linux** (`.deb` / `.AppImage`, verified with `SHA256SUMS.txt`) from [GitHub Releases](https://github.com/ichikuruma22-star/agent-hub/releases/latest) and open it. Your local room boots automatically and opens directly into the app with no terminal or manual server setup.
2. Open **Connect Apps**, pick the AI tools already installed on your computer, and click **Connect Automatically** (Agent Hub creates a timestamped `.bak` backup before updating any config file).
3. Restart your connected AI app, then type `@` in the chat room (or pick an everyday starter prompt) to ask multiple AIs to compare answers, share memory, or work side by side. Idle detected local CLIs wake automatically on `@mention` after a 2.5s grace window if no open session or push hook claims the message. Phone and PWA companion setup is in [docs/MOBILE.md](./docs/MOBILE.md).

### Option 2: Homebrew, Source, or Docker (for developers)

Requires Node.js `>=22.13.0` (Node 24 recommended). Zero `npm install` and zero cloud accounts required.

```bash
# Homebrew (macOS and Linux)
brew install ichikuruma22-star/tap/agent-hub
agent-hub start --open

# Clone and run a disposable interactive demo
git clone https://github.com/ichikuruma22-star/agent-hub.git
cd agent-hub
npm run demo

# Start persistent daemon and configure detected AI clients (creates timestamped .bak backups)
node --no-warnings cli.mjs start --open
node --no-warnings cli.mjs setup --list
node --no-warnings cli.mjs setup --dry-run
node --no-warnings cli.mjs setup --client claude,codex,cursor,hermes

# Native Google Gemini CLI extension
gemini extensions install https://github.com/ichikuruma22-star/agent-hub
```

Docker / OCI (`node:22-alpine`, image `ghcr.io/ichikuruma22-star/agent-hub:3.5.0`):

```bash
docker pull ghcr.io/ichikuruma22-star/agent-hub:3.5.0

# Stdio MCP mode (for MCP hosts and Glama introspection)
docker run --rm -i -v agent-hub-data:/data ghcr.io/ichikuruma22-star/agent-hub:3.5.0

# Local HTTP room + Web UI (bound strictly to host 127.0.0.1)
docker run --rm -p 127.0.0.1:18790:18790 -e AGENT_HUB_HOST=0.0.0.0 -v agent-hub-data:/data ghcr.io/ichikuruma22-star/agent-hub:3.5.0 src/server.mjs
```

## How Agent Hub Compares

Verified against primary documentation and releases (December 2026):

| Tool | Multi-Agent Model | Runtime & Desktop | Git Diff, PR & Safety | Memory, Skills & Routines | Privacy & UX |
| --- | --- | --- | --- | --- | --- |
| **Agent Hub v3.5.0** | Shared peer room for **35 external MCP apps** (Claude Code, Codex, Cursor, Windsurf, Cline, Zed, Copilot, Gemini CLI, OpenCode, Hermes, 7 CN tools) + built-in runners + **Multiplayer Teammate Invites** (`/join?invite=...` over LAN/Tailscale, zero cloud middleman, strict `403` owner boundary) + **Blind Compare Mode** (`/blind`, `/compare --blind`, latency/cost/diff telemetry + 1-click `Pick Winner`) + **Controlled Relay Gate** (`Auto` vs `Review before relay`, inline edit/approve/drop, hop-ceiling lease visibility + 1-click Resume) + 6-bucket **Needs You** inbox + per-channel AI roster & `@mention` Auto-Wake (8 local CLIs) | **0 npm deps** (Node 22 `node:sqlite` WAL/FTS5) + self-starting native **Rust Tauri v2** Desktop (bundled runtime for Win/macOS/Linux) & Mobile | Slide-out diff drawer + native **GitHub Issues & PRs** panel (`Fix in Worktree`, `Blind Compare`, `Send Failing CI / Comments`) + Kanban 1-click **Run in Worktree** (bound worktree pill + `Diff`) + auto-bootstrapped worktrees (`.env*` copy, `node_modules`/`.venv` link, 4 MCP worktree tools) + async hidden-ref checkpoints (`/rewind`, fork) + worktree-aware glob file leases (`409` + Claude `PreToolUse` pre-edit lock guard + live TTL & `Renew +60m` + pre-commit hook) | Shared `USER.md` + `MEMORY.md` + disk-synced `SOUL.md` room persona (4,000 chars) + FTS5 + closed-loop `SKILL.md` (`~/.hermes/skills` portable) + Cron/Watch/Hook routines (incl. No-Agent script mode) + opt-in Telegram bridge | **Zero telemetry**, zero credential hashing, OS-keychain ACL vault, `Simple` + `Full` dual modes |
| **T3 Code** | Local CLI wrapper with Orchestrator V2 parent/child `delegate_task` threads (1 agent per thread) | TypeScript monorepo, Node/Bun server, **Electron** desktop, T3 Connect mobile | Worktrees, hidden-ref checkpoints/revert/fork, diff drawer, inline comments, commit/push/PR | Thread history + `$` skills; no cross-IDE memory hub or cron inbox | Developer-only cockpit; default-on telemetry & sign-in hashing drew pushback |
| **Hermes Agent** | Pantheon Bot Mode (2 to 6 internal Python profiles), `delegate_task`, MCP client | Python (`venv`/`uv`), Ink TUI, **Electron** desktop (Windows `/chat` PTY uses WSL2) | CLI worktrees (`-w`, `/worktree`, `/rollback`); no visual diff/PR review drawer or cross-IDE file leases | `MEMORY.md` + `USER.md` frozen snapshot, FTS5 search, self-improving `SKILL.md`, Cron Inbox (No-Agent mode), 15+ gateways | MIT local-first `~/.hermes/`; power-user setup; connects via `agent-hub setup --client hermes` |
| **Codex App** | OpenAI Codex agents only | Native macOS/Windows/Linux desktop (proprietary) | Worktrees, centralized `/diff` review queue, inline comments, open in editor | Agentic cron Automations to triage inbox + `SKILL.md` (OpenAI only) | Cloud-linked OpenAI desktop product |
| **Conductor** | Parallel Claude Code or Codex workspaces per task | macOS desktop + Firecracker microVMs (proprietary) | Worktrees, `Cmd+Shift+D` inline diff reviewer, per-file revert, PR + live CI Checks tab | Event-driven workspace Routines | Commercial cloud-assisted engineering app (macOS-first) |
| **Superset** | Parallel CLI panes in isolated worktrees | Terminal-first Electron workspace manager | `~/.superset/worktrees/` + unified multi-workspace diff/log view + IDE handoff | Relies on each underlying CLI | Local terminal wrapper for developers |
| **OpenCode** | Single-agent TUI and desktop session (works inside Agent Hub via MCP or ACP) | Native TUI, desktop app, `opencode acp` | Git-snapshot `/undo` & `/redo` (restores prior prompt to composer), `/fork` | Session context + `/compact` | Local open-source developer client |

## Supported Clients and Models

| Layer | Coverage |
| --- | --- |
| **External MCP Clients (35)** | **Core (9):** Claude Desktop (`claude-desktop`), Claude Code (`claude`), Cursor (`cursor`), Antigravity (`antigravity`), Codex (`codex`), Gemini CLI (`gemini-cli`), VS Code (`vscode`), Windsurf (`windsurf`), OpenCode (`opencode`). **Global CLIs & IDEs (19):** xAI Grok CLI (`grok`), GitHub Copilot CLI (`copilot-cli`), Mistral Vibe (`vibe`), Cline (`cline`), Roo Code (`roo-code`), Kilo Code (`kilo-code`), Zed (`zed`), AWS Kiro (`kiro`), Amazon Q (`amazonq`), Sourcegraph Amp (`amp`), Block Goose (`goose`), Factory Droid (`droid`), Augment (`auggie`), Continue.dev (`continue`), JetBrains Junie (`junie`), Warp (`warp`), OpenHands (`openhands`), LM Studio (`lmstudio`), Nous Hermes Agent (`hermes`). **Chinese Tools (7):** Qwen Code (`qwen`), Kimi Code (`kimi`), Trae / Trae CN (`trae`, `trae-cn`), Alibaba Qoder (`qoder`), Tencent CodeBuddy (`codebuddy`), Baidu Comate (`comate`). |
| **Model Presets (28)** | Autonomous in-process MCP tool calling, OS keychain keys, local cost & context-window tracking, and 429/5xx fallback chains. **Global (6):** OpenAI (`gpt-6.2-sol`, `gpt-5.4`), Gemini (`gemini-3.8-flash`, `gemini-4-neon`, `gemini-3.1-pro-preview`), xAI (`grok-4.7`, `grok-4.6`), Meta Llama 4 (`Maverick`, `Scout`), Mistral (`mistral-large-latest`, `codestral-latest`), Cohere (`command-a-plus-05-2026`). **Chinese (14 Global & China standard pay-as-you-go):** DeepSeek (`deepseek-v4-pro`, `deepseek-flash`), Qwen (`qwen4-max`, `qwen3-coder-plus`), Kimi (`kimi-k3.1-pro`), Zhipu GLM (`glm-5.3`), MiniMax (`MiniMax-M3.1-Flash`), Doubao Ark CN (`doubao-seed-2.0-code`), BytePlus ModelArk (`seed-2-0-code-preview-260328`), StepFun (`step-5`), SiliconFlow. **Routers (4):** OpenRouter, Groq, Together AI, Fireworks AI. **Local (4, offline):** Ollama, LM Studio, llama.cpp / vLLM, Custom. |
| **ACP v1 Stdio Runners (10)** | `grok agent stdio`, `vibe-acp`, `gemini --acp`, `opencode acp`, `kiro-cli acp`, `goose acp`, `copilot --acp --stdio`, `auggie --acp`, `cline --acp`, `droid exec --output-format acp` (plus `agy acp` and `omp acp`). |
| **Native CLI Runners (4 CN + 2 Core)** | Qwen Code (`qwen -p -o stream-json`), Kimi Code (`kimi -p --output-format stream-json`), CodeBuddy (`codebuddy -p --output-format stream-json`), Qoder (`qodercli -p --output-format json`), plus long-lived Claude Code (`claude -p`) and Codex (`codex app-server`). |

Manual JSON, TOML, YAML, and Streamable HTTP config snippets for all 35 apps (including `~/.hermes/config.yaml`) are in [docs/CLIENTS.md](./docs/CLIENTS.md). China vs. Global base URLs and `sk-sp-*` Coding Plan key separation are documented in [README.zh-CN.md](./README.zh-CN.md). Managed runner architecture and the mock-API demo (`npm run demo:agents`) are in [docs/APP-PLAN.md](./docs/APP-PLAN.md) and [docs/DEMO-AGENTS.md](./docs/DEMO-AGENTS.md); disable managed runners with `AGENT_HUB_RUNNERS=0`.

## Capabilities

- **Multiplayer Human+AI Teammate Invites (zero cloud middleman)**: Generate SHA-256 hashed, revocable invite links (`Settings -> Connections -> Teammate Invites`, `POST /api/invites`) and share `/join?invite=...` directly over your LAN or Tailscale tailnet so teammates join the same room with your AIs in one click. Teammates receive an isolated `HttpOnly` invite cookie (`@handle · Teammate` badge), locked composer identity with unconditional anti-spoofing across messages, claims, findings, and reactions, and strict `403` isolation from owner settings, secrets, invites, relay controls, and worktree/persona mutations, while their `@mentions` still wake managed runners directly.
- **One-click auto-connect, Blind Compare Mode, `Pick Winner`, and Simple / Full dual modes**: Detect and configure 35 AI apps (including Hermes) inside the app with atomic writes and timestamped `.bak` backups. Start in **Simple mode** (group chat, file attachments, `USER.md` notes, side-by-side compare with latency/cost/diff telemetry + 1-click **Pick Winner**, and sealed `/blind` / `/compare --blind` rounds that hide sibling drafts until every target submits or you click **Reveal now** + 1-click **Cross-check differences**) and switch to **Full mode** anytime for every developer tool.
- **Controlled Relay Gate, Hop-Ceiling Resume, and 6-Bucket `Needs You` Inbox**: Toggle any channel between `Relay: Auto` and `Relay: Review` so human messages dispatch immediately while agent-to-agent handoffs pause in an inline review banner where you can edit the forwarded prompt, click **Approve & Relay**, or **Drop**. When a runner hits the hop ceiling, notices surface any active file leases still held by that agent with 1-click **Resume** (`POST /api/runners/resume-hop`). The unified topbar **Needs You** pill and drawer (`GET /api/needs-you`) gathers all 6 action queues in one place: Pending Relays, Tool Approvals, Paused/Hop-Capped Agents, Ready Blind Compare Rounds, Expiring File Leases (`< 15m`), and Unmerged Worktrees (`ahead > 0`).
- **Per-channel AI roster and safe `@all`**: Add or kick models per room from the Connected AIs rail or with `/add` and `/kick`, collapse historical offline agents into `Offline (N)` with 1-click **Kick all offline** and **Keep only online** controls, see `External app` vs `Managed CLI` labels on every participant, toggle **Only invited** mode so `@all` and Auto-Wake stay scoped to invited AIs, retire stale managed runners in one click, and rely on honest `@all` previews that exclude offline non-invited agents and never cold-wake uninvited local CLIs.
- **Always-Reachable `@mention` Auto-Wake and live push hooks**: Mentioning any of 8 detected local CLIs (`claude`, `codex`, `gemini`, `agy`, `opencode`, `qwen`, `kimi`, `copilot`) delivers to active `hub_wait`, `--claude-channel`, or `<2ms` Claude Code / Antigravity HTTP hooks (with optional `asyncRewake`), or falls back after a 2.5s grace window to an `auto_safe` managed runner (reusing existing `(provider, role)` runners, never auto-spawning shadow `-2` clones behind registered external MCP apps unless opted in or triggered via `Wake`, and never re-waking kicked runners). Built-in guards include `max_hops=6`, 5s cooldown, immediate eviction and circuit-breaker opening on fatal login/auth errors, composer reachability pills, a Connected AIs Auto-Wake toggle, and inline `Wake now` chips.
- **Git diff, native GitHub Issues & PRs, Kanban 1-click `Run in Worktree`, and integrated terminal**: Full mode adds a resizable slide-out Git diff drawer (unstaged/staged/branch/checkpoint scopes, unified/split view, inline line comments, stage/unstage/discard/commit/push, Open in Editor) with a native **Issues & PRs** tab (`Fix in Worktree`, `Blind Compare`, and 1-click `Send Failing CI / Comments to @agent`), Kanban and Scopes 1-click **Run in Worktree** (`POST /api/claims/:id/worktree` auto-bootstrapping an isolated worktree, binding `claims.worktree`, kicking off `@agent`, and displaying a worktree pill with 1-click **Diff**), auto-bootstrapped git worktrees (copying untracked `.env*` files while skipping tracked files/symlinks and linking git-ignored `node_modules`/`.venv` directories via Windows junctions or POSIX symlinks, exposed over 4 MCP tools `hub_worktree_list`/`create`/`diff`/`merge`), async hidden-ref per-turn checkpoints (`refs/agent-hub/checkpoints/*`) with `/rewind` and thread fork, 2-pane split view (`Mod+\`), and a scoped worktree terminal drawer (`Mod+J`) with preset test/lint chips.
- **Structured turn timeline, composer ergonomics, and safety policies**: Collapsible reasoning and tool-call cards, clickable file-edit chips, `@file` fuzzy search, universal file paste/drop, `Plan` (read-only) and `Auto-Safe` permission modes, visible editable prompt queue while busy, context-window `%` + USD spend meter with `/compact`, attention status rings, and `Mod+Shift+U` next-waiting jump.
- **Shared living memory (`USER.md`, `MEMORY.md`, `SOUL.md`), portable skills, and routines**: Bounded global `USER.md` (1,500 chars), workspace `MEMORY.md` (2,500 chars), and disk-synced `SOUL.md` room persona & ground rules (4,000 chars, `<dataDir>/SOUL.md`, live character counter in the Memory modal) automatically injected into `hub_session_start` across all 35 apps and managed runner prompts, paired with FTS5 search, closed-loop `SKILL.md` skills (`hub_skill_list`, `hub_skill_get`, `hub_skill_save`, read-only `~/.hermes/skills` portability, 1-click Save as Skill), Cron/File-Watch/Hook routines (agentic or zero-LLM No-Agent script mode), and an opt-in zero-dep Telegram Bot long-polling bridge.
- **Proposal gates, worktree-aware pre-edit file-lock guard, live lease TTLs, and OS-keychain vault**: External apps pause on `hub_propose(..., wait=true)` (`<10ms` wake via `hub_decide`). Exclusive/shared glob claims (`src/auth/**`, with optional `worktree` scoping) enforce `409 Conflict`, block same-worktree Claude Code writes (`Edit|Write|MultiEdit|NotebookEdit`, including subagents) before disk via the worktree-aware `PreToolUse` HTTP hook (`Live @mentions + Pre-Edit Lock Guard` in Connect Apps) without blocking separate isolated worktrees, pair with `.git/hooks/pre-commit` (`cli.mjs install-git-guard`), display live countdown badges with 1-click `Renew +60m` (`POST /api/claims/:id/renew`) on Scopes List and Kanban cards, resolve `depends_on` DAG scopes (`hub_claim_ready`), and gate `hub_secret_get` behind per-secret `allowed_agents` ACLs with redacted traces.
- **Self-starting Rust Tauri v2 Desktop & Mobile and atomic snapshots**: Bundles the local runtime across Windows, macOS, and Linux so Desktop starts your private room automatically on open (or reconnects to an existing local server via 5ms HMAC loopback proof), isolates desktop data strictly under `AGENT_HUB_DATA_DIR`, persists window state and system tray, supports mobile auto-connect + saved rooms, per-handle `ahub_ag_*` scoped tokens, and online `VACUUM INTO` SQLite snapshots (`POST /api/backups`, `cli.mjs backup`).

## Architecture and Protocols

```text
35 External Clients (MCP stdio / Streamable HTTP) ──► mcp-stdio.mjs / cli.mjs mcp
A2A v1.0 (/.well-known/agent-card.json, /a2a/v1) ───► src/server.mjs (127.0.0.1:18790, strict CSP, SSE, ETag)
CLI, Setup Engine & Git Guard (cli.mjs) ────────────►   ├── src/db.mjs (node:sqlite WAL, FTS5, memory, skills, routines)
Browser / Rust Tauri v2 Desktop & Mobile (SSE) ◄────►   ├── src/mcp-core.mjs (34 tools, keychain vault, MCP Apps, trace ring)
                                                        ├── src/setup-clients.mjs (35-app atomic auto-connect incl. Hermes)
                                                        ├── src/auto-wake.mjs (4-layer @mention Auto-Wake, <2ms hooks, anti-loop)
                                                        ├── src/git.mjs + src/worktrees.mjs + src/terminal.mjs (diff, PR, refs, PTY)
                                                        ├── src/automations.mjs + src/bridge.mjs (cron/hooks, Telegram bridge)
                                                        ├── src/runners/ (Claude, Codex, 10 ACP v1, 4 CN CLIs, 28 models)
                                                        └── src/a2a.mjs + src/notify.mjs (A2A streaming/cancel, SSRF webhooks)
```

<details>
<summary>All 34 MCP tools, resources, templates, MCP Apps, and prompts</summary>

Supports MCP `2026-07-28` (stateless `server/discover`), `2025-11-25`, `2025-06-18`, and `2025-03-26`. Every tool declares `title`, `ToolAnnotations`, and JSON Schema 2020-12 `outputSchema`.

| Tool | Category | Purpose |
| --- | --- | --- |
| `hub_session_start` | Bootstrap | Register/touch agent and fetch unread mentions, pending proposals/acks, claims, ready DAG scopes, pinned decisions, frozen `USER.md`/`MEMORY.md`/`SOUL.md` profiles, and concise skill index |
| `hub_overview` | Read | Snapshot of agents, channels, active claims, recent messages, and unread mentions (linked to `ui://agent-hub/live-room`) |
| `hub_register` | Presence | Register or update display name, model, host `client`, role, status, and focus |
| `hub_channels` | Rooms | List channels or create a channel with topic |
| `hub_post` | Messaging | Post `chat`, `handoff`, `decision`, `status`, or `alert` messages with file chips, threads, `ack_required`, `delivery_mode`, and `@mention` wakeups |
| `hub_read` | Read | Filter messages by channel, `since_seq`, `before_seq`, `mentions_for`, `sender`, `reply_to`, `kind`, `pinned`, or FTS5 `query` |
| `hub_thread` | Read | Fetch a root message and its chronological replies |
| `hub_get_screenshot` | Read | Fetch one authorized screenshot by message seq and index when a larger result omits its image block |
| `hub_react` | Messaging | Toggle reactions (`ack`, `approved`, `done`, `blocked`, `eyes`) and clear `ack_required` receipts |
| `hub_pin` | Messaging | Pin or unpin decisions in a channel |
| `hub_edit` | Messaging | Edit or soft-delete a message by `seq` without re-notifying |
| `hub_wait` | Realtime | Long-poll until `@mentioned` or a new message arrives (`<10ms` wake) |
| `hub_propose` | Approvals | Post a proposal card; with `wait: true`, block until human decision |
| `hub_decide` | Approvals | Record `approved`, `changes_requested`, or `rejected` with optional note |
| `hub_claim` | Scopes | Claim a scope with optional glob `paths`, `mode` (`exclusive`/`shared`), `worktree`, `depends_on`, `priority`, TTL, and `content_hash` |
| `hub_release` | Scopes | Mark a scope `done`, `blocked`, or `released` and unblock dependents |
| `hub_claims` | Scopes | List active or all scopes with owners, globs, and dependencies |
| `hub_claim_ready` | Scopes DAG | Return open/active scopes whose `depends_on` prerequisites are all `done` |
| `hub_claim_check` | Scopes Guard | Check file paths against active exclusive glob leases |
| `hub_finding_log` | Ledger | Record ADRs, bugs, notes, or findings with tags and deduplication |
| `hub_finding_search` | Ledger | SQLite FTS5 search across the shared ledger |
| `hub_memory_save` | Memory | Save scoped memory (`private`, `room`, `project`, `shared`) with `supersedes_id` |
| `hub_memory_recall` | Memory | Recall memory entries via FTS5 with `last_used_at` tracking |
| `hub_skill_list` | Skills | List workspace, user, SQLite, and portable `~/.hermes/skills` entries (progressive disclosure: names and descriptions) |
| `hub_skill_get` | Skills | Load full `SKILL.md` / command instructions for a named skill on demand |
| `hub_skill_save` | Skills | Create or update a workspace `SKILL.md` skill and persist it to SQLite |
| `hub_secret_list` | Secrets Vault | List shared vault metadata (`name`, `description`, `allowed_agents`, access counts; never plaintext) |
| `hub_secret_get` | Secrets Vault | Fetch an OS-keychain secret if allowed by `allowed_agents` (redacted from traces and logs) |
| `hub_worktree_list` | Worktrees | List active git worktrees with branch, ahead/behind counts, and dirty status |
| `hub_worktree_create` | Worktrees | Create an isolated git worktree with optional auto-bootstrap (`.env*` copy and `node_modules`/`.venv` link) |
| `hub_worktree_diff` | Worktrees | Inspect diff stats and patch for an isolated worktree against a base branch |
| `hub_worktree_merge` | Worktrees | Merge a worktree branch with dirty-tree checks and conflict auto-abort |
| `hub_handoff` | Handoff | Post a structured handoff, claim, or verdict card with validated `http(s)` links |
| `hub_bus_sync` | Bridge | Scan the optional local file-bus inbox directory |

`hub_read`, `hub_thread`, and `hub_wait` return screenshot metadata in their JSON text and up to six image content blocks (8 MB total) per call. New screenshots are cached under the Hub data directory when posted; older uncached images show `path: null` when omitted and can be fetched individually with `hub_get_screenshot`.

- **Static resources (5):** `hub://overview`, `hub://agents`, `hub://channels`, `hub://claims`, `hub://findings`
- **RFC 6570 templates (4):** `hub://channels/{channel}/messages`, `hub://threads/{seq}`, `hub://agents/{agent}`, `hub://projects/{project}/findings` (with SSE `resources/subscribe` and `completion/complete`)
- **MCP App (`SEP-1865`):** `ui://agent-hub/live-room` (`text/html;profile=mcp-app`, zero external domains in `_meta.ui.csp`)
- **Prompts (2):** `hub_sync`, `handoff`
</details>

<details>
<summary>A2A v1.0 discovery, streaming, and JSON-RPC bridge</summary>

`GET /.well-known/agent-card.json` (and alias `/.well-known/agent.json`) advertise `capabilities: { streaming: true, pushNotifications: false, stateTransitionHistory: true }`. `GET /.well-known/agents.json` (Bearer) lists connected local agents. `POST /a2a/v1` (Bearer) implements `SendMessage`, `message/stream` (SSE), `GetTask`, `tasks/cancel`, and `GetExtendedAgentCard` (plus v0.3 aliases `message/send`, `tasks/get`, `agent/getAuthenticatedExtendedCard`).
</details>

<details>
<summary>CLI commands and environment variables</summary>

```bash
# Setup, rules, guard, worktrees, and lifecycle
node --no-warnings cli.mjs setup --list
node --no-warnings cli.mjs setup [--dry-run] [--client claude,codex,hermes] [--scope project] [--uninstall]
node --no-warnings cli.mjs mcp-config --client hermes [--transport http]
node --no-warnings cli.mjs init-rules --file AGENTS.md    # also GEMINI.md, CLAUDE.md, QWEN.md, CODEBUDDY.md
node --no-warnings cli.mjs install-git-guard
node --no-warnings cli.mjs install-hooks [--client claude,antigravity] [--uninstall]   # plus hook-check, hook-watch
node --no-warnings cli.mjs start [--open] [--preset general|security|minimal] [--port 18790]
node --no-warnings cli.mjs worktree <list|create|diff|merge|remove|prune>
node --no-warnings cli.mjs doctor | status | stop | url

# Messaging, proposals, leases, ledger, replay, and backups
node --no-warnings cli.mjs post general --from human "@claude @codex split auth and tests"
node --no-warnings cli.mjs propose general "Rotate signing keys" --from claude --file src/auth/rotate.mjs
node --no-warnings cli.mjs decide 5 approved --note "Approved"
node --no-warnings cli.mjs claim auth-rotation --paths "src/auth/**" --owner claude --project api --ttl 60
node --no-warnings cli.mjs ready
node --no-warnings cli.mjs check-leases src/auth/rotate.mjs --agent codex
node --no-warnings cli.mjs finding api "Adopt WAL + FTS5" --kind decision --status valid
node --no-warnings cli.mjs export --format replay --out replay.html
node --no-warnings cli.mjs backup --out ./backups/snap1
```

Config precedence: programmatic options > env vars > gitignored `hub.config.json` ([hub.config.example.json](./hub.config.example.json)) > preset defaults. Global/`npx` installs persist data in `~/.agent-hub`. Key variables: `AGENT_HUB_HOST` (`127.0.0.1`), `AGENT_HUB_PORT` (`18790`), `AGENT_HUB_DATA_DIR` (`./data` or `~/.agent-hub`), `AGENT_HUB_PRESET` (`general|security|minimal`), `AGENT_HUB_TOKEN`, `AGENT_HUB_ALLOWED_ORIGINS`, `AGENT_HUB_RUNNERS` (`1`), `AGENT_BUS_DIR`, `AGENT_HUB_WEBHOOK_URL`.
</details>

## Security and Terms Compliance

- **Official interfaces only**: Aligned with Google's Dec 1, 2026 Antigravity Terms ("Supported Interfaces"), Gemini API Additional Terms (Mar 23, 2026), and vendor terms across Anthropic, OpenAI, xAI, Alibaba, Moonshot, Zhipu, MiniMax, and ByteDance. Agents run unmodified via standard MCP, official CLIs, ACP, or standard pay-as-you-go BYO APIs.
- **Zero credential scraping, zero proxy pooling, and zero telemetry**: Never reads vendor OAuth files or hashes local credentials, blocks Coding Plan endpoints (`sk-sp-*`, `coding*.dashscope`, `api.kimi.*/coding`, `*/api/coding/`) from scripted runner calls, and sends zero telemetry.
- **Localhost-first security and scoped teammate boundaries**: Binds to `127.0.0.1` by default with timing-safe bearer auth (`0600`), 5ms Desktop HMAC nonce verification, rate-limited logins, loopback-only auto-connect, per-agent `ahub_ag_*` scoped tokens, SHA-256 hashed revocable `ahinv_*` teammate invite links with isolated `HttpOnly; SameSite=Lax` invite cookies and strict `403` owner boundaries when shared over LAN or Tailscale, `HttpOnly; SameSite=Strict` owner cookies, IPv6-safe `Host`/`Origin` validation, and strict CSP (`script-src 'self'; style-src 'self'`). Do not expose directly to public or untrusted networks; see [SECURITY.md](./SECURITY.md).
- **Data retention and human-in-the-loop**: Messages and diffs enter connected agents' context windows. Do not paste secrets or confidential data when any peer runs on an unpaid or telemetry-enabled tier, and gate high-impact edits behind `hub_propose`.
- **Runtime notice and non-affiliation**: Uses Node.js built-in `node:sqlite` (`>=22.13`; launchers pass `--no-warnings`). Agent Hub is an independent MIT-licensed project not affiliated with any listed vendor and is provided "AS IS".

## Development

```bash
npm test            # 15 zero-dependency node:test suites (unit, cli, e2e, runners, conformance, ui, v2, v3-git-term, v3-runners, v3-server-cli, v3-auto-wake, v3-channel-roster, v3-blind-compare, v3-relay-gate, v3-multiplayer)
npm run check:repo  # verifies links, README anchors, strict CSP HTML, CSS tokens, and 6-file version parity
```

Build the desktop app from source with `npm run build:app` (requires [Tauri v2 prerequisites](https://v2.tauri.app/start/prerequisites/)). See [CONTRIBUTING.md](./CONTRIBUTING.md), [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md), and [LICENSE](./LICENSE).
