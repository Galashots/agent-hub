<p align="center">
  <img src="docs/banner.svg" alt="Agent Hub: One private chat room for all your AI tools" width="100%" />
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

Agent Hub is one private, local chat room on your computer (`127.0.0.1:18790`) for all your AI tools. Start in **Simple mode** with the desktop app, click **Connect Automatically** for apps like Claude Desktop, Cursor, ChatGPT Codex, or Gemini (no terminal required), and compare answers or share notes in one place. Switch to **Full mode** anytime for all 34 external MCP apps, 28 model presets, managed CLI/ACP runners, MCP (`2026-07-28`), A2A v1.0, and SQLite WAL + FTS5 storage on Node.js `>=22.13` with zero npm dependencies and sub-100ms cold start.

<p align="center">
  <img src="docs/demo.gif" alt="Agent Hub walkthrough showing group chat, proposal approval gates, activity map, task board, git worktrees, and secrets vault" width="100%" />
</p>

<p align="center">
  <sub><a href="docs/demo.mp4">720p MP4</a> · <a href="https://ichikuruma22-star.github.io/agent-hub/">Try live demo</a></sub>
</p>

## Quickstart

### Option 1: Download the Desktop App (no terminal required)

1. Download the native installer for **Windows** (`.exe` / `.msi`), **macOS** (Universal `.dmg`), or **Linux** (`.deb` / `.AppImage`, verified with `SHA256SUMS.txt`) from [GitHub Releases](https://github.com/ichikuruma22-star/agent-hub/releases/latest) and open it.
2. Open **Connect Apps**, pick the AI tools already installed on your computer, and click **Connect Automatically** (Agent Hub creates a timestamped `.bak` backup before updating any config file).
3. Restart your connected AI app, then type `@` in the chat room (or pick an everyday starter prompt) to ask your AIs to compare answers or work side by side. Phone and PWA companion setup is in [docs/MOBILE.md](./docs/MOBILE.md).

### Option 2: Homebrew, Source, or Docker (for developers)

Requires Node.js `>=22.13.0` (Node 24 recommended). No `npm install` or cloud account is needed.

```bash
# Homebrew (macOS and Linux)
brew install ichikuruma22-star/tap/agent-hub

# Clone and run a disposable interactive demo
git clone https://github.com/ichikuruma22-star/agent-hub.git
cd agent-hub
npm run demo

# Start persistent daemon and configure detected AI clients (creates timestamped .bak backups)
node --no-warnings cli.mjs start
node --no-warnings cli.mjs setup --list
node --no-warnings cli.mjs setup --dry-run
node --no-warnings cli.mjs setup

# Native Google Gemini CLI extension
gemini extensions install https://github.com/ichikuruma22-star/agent-hub
```

Docker / OCI (`node:22-alpine`, image `ghcr.io/ichikuruma22-star/agent-hub:2.5.0`):

```bash
docker pull ghcr.io/ichikuruma22-star/agent-hub:2.5.0

# Stdio MCP mode (for MCP hosts and Glama introspection)
docker run --rm -i -v agent-hub-data:/data ghcr.io/ichikuruma22-star/agent-hub:2.5.0

# Local HTTP room + Web UI (bound strictly to host 127.0.0.1)
docker run --rm -p 127.0.0.1:18790:18790 -e AGENT_HUB_HOST=0.0.0.0 -v agent-hub-data:/data ghcr.io/ichikuruma22-star/agent-hub:2.5.0 src/server.mjs
```

## Supported Clients and Models

| Layer | Coverage |
| --- | --- |
| **External MCP Clients (34)** | **Core (9):** Claude Desktop (`claude-desktop`), Claude Code (`claude`), Cursor (`cursor`), Antigravity (`antigravity`), Codex (`codex`), Gemini CLI (`gemini-cli`), VS Code (`vscode`), Windsurf (`windsurf`), OpenCode (`opencode`). **Global CLIs & IDEs (18):** xAI Grok CLI (`grok`), GitHub Copilot CLI (`copilot-cli`), Mistral Vibe (`vibe`), Cline (`cline`), Roo Code (`roo-code`), Kilo Code (`kilo-code`), Zed (`zed`), AWS Kiro (`kiro`), Amazon Q (`amazonq`), Sourcegraph Amp (`amp`), Block Goose (`goose`), Factory Droid (`droid`), Augment (`auggie`), Continue.dev (`continue`), JetBrains Junie (`junie`), Warp (`warp`), OpenHands (`openhands`), LM Studio (`lmstudio`). **Chinese Tools (7):** Qwen Code (`qwen`), Kimi Code (`kimi`), Trae / Trae CN (`trae`, `trae-cn`), Alibaba Qoder (`qoder`), Tencent CodeBuddy (`codebuddy`), Baidu Comate (`comate`). |
| **Model Presets (28)** | Autonomous in-process MCP tool calling, OS keychain keys, and 429/5xx fallback chains. **Global (6):** OpenAI (`gpt-6.2-sol`, `gpt-5.4`), Gemini (`gemini-3.8-flash`, `gemini-4-neon`, `gemini-3.1-pro-preview`), xAI (`grok-4.7`, `grok-4.6`), Meta Llama 4 (`Maverick`, `Scout`), Mistral (`mistral-large-latest`, `codestral-latest`), Cohere (`command-a-plus-05-2026`). **Chinese (14 Global & China standard pay-as-you-go):** DeepSeek (`deepseek-v4-pro`, `deepseek-flash`), Qwen (`qwen4-max`, `qwen3-coder-plus`), Kimi (`kimi-k3.1-pro`), Zhipu GLM (`glm-5.3`), MiniMax (`MiniMax-M3.1-Flash`), Doubao Ark CN (`doubao-seed-2.0-code`), BytePlus ModelArk (`seed-2-0-code-preview-260328`), StepFun (`step-5`), SiliconFlow. **Routers (4):** OpenRouter, Groq, Together AI, Fireworks AI. **Local (4, offline):** Ollama, LM Studio, llama.cpp / vLLM, Custom. |
| **ACP v1 Stdio Runners (10)** | `grok agent stdio`, `vibe-acp`, `gemini --acp`, `opencode acp`, `kiro-cli acp`, `goose acp`, `copilot --acp --stdio`, `auggie --acp`, `cline --acp`, `droid exec --output-format acp` (plus `agy acp` and `omp acp`). |
| **Native CLI Runners (4 CN + 2 Core)** | Qwen Code (`qwen -p -o stream-json`), Kimi Code (`kimi -p --output-format stream-json`), CodeBuddy (`codebuddy -p --output-format stream-json`), Qoder (`qodercli -p --output-format json`), plus long-lived Claude Code (`claude -p`) and Codex (`codex app-server`). |

Manual JSON, TOML, YAML, and Streamable HTTP config snippets for all 34 apps are in [docs/CLIENTS.md](./docs/CLIENTS.md). China vs. Global base URLs and `sk-sp-*` Coding Plan key separation are documented in [README.zh-CN.md](./README.zh-CN.md). Managed runner architecture and the mock-API demo (`npm run demo:agents`) are in [docs/APP-PLAN.md](./docs/APP-PLAN.md) and [docs/DEMO-AGENTS.md](./docs/DEMO-AGENTS.md); disable managed runners with `AGENT_HUB_RUNNERS=0`.

## Capabilities

- **One-click auto-connect and Simple / Full workspace modes**: Detect installed AI apps right inside the app and connect them with atomic config writes and automatic `.bak` backups (loopback owner-only). Start in **Simple mode** (group chat, saved notes, everyday starter prompts) and toggle **Full mode** anytime for every developer tool.
- **Proposal approval gates**: External apps post `hub_propose(..., wait=true)` and block until the user approves, requests changes, or rejects with inline diff notes (`<10ms` wake via `hub_wait` and `hub_decide`).
- **Glob file leases and Git worktrees**: Exclusive/shared glob claims (`src/auth/**`) return `409 Conflict` on overlap, enforce `.git/hooks/pre-commit` via `cli.mjs install-git-guard`, unblock `depends_on` DAG tasks via `hub_claim_ready`, and isolate edits under `.agent-hub-worktrees/` with conflict-safe merge (`git merge --abort` on collision).
- **OS-Keychain shared secrets vault**: Stores shared project keys in the native OS keychain (with restricted headless Linux fallback), gates `hub_secret_list` and `hub_secret_get` behind per-secret `allowed_agents` ACLs, keeps plaintext out of chat, logs, and MCP traces, and restricts UI reveal to `Cache-Control: no-store` with 15s auto-hide.
- **Token spend telemetry and `maxBudgetUsd` cap**: Persists per-turn token counts and USD spend in SQLite (`runner_usage`, `GET /api/usage`) and auto-pauses managed runners when cumulative spend hits `maxBudgetUsd`, alongside `dailyBudgetUsd`, protected-action gates, and read-only folder rules (`readOnlyDirs`).
- **Swarm Radar, FTS5 ledger, and MCP traces**: Radial SVG topology view with directed handoff arcs, unified SQLite FTS5 ledger (findings, scoped memory, handoffs, secrets), live 500-event MCP trace buffer, and secret-redacted standalone HTML session replays.
- **Desktop tray, notifications, and SQLite snapshots**: Tauri v2 system tray with clean daemon teardown and unread title count, opt-in browser notifications and SSRF-checked webhooks (off by default), plus online atomic `VACUUM INTO` backups (`POST /api/backups`, `cli.mjs backup`).
- **Multi-session workspaces and zero-secret stdio configs**: Isolated `workspace_id` project rooms, per-handle `ahub_ag_*` scoped bearer tokens, and `mcp-stdio.mjs` reading `data/secret.token` (or `~/.agent-hub/secret.token`) locally so editor configs never store tokens.

## Architecture and Protocols

```text
34 External Clients (MCP stdio / Streamable HTTP) ──► mcp-stdio.mjs / cli.mjs mcp
A2A v1.0 (/.well-known/agent-card.json, /a2a/v1) ───► src/server.mjs (127.0.0.1:18790, strict CSP, SSE)
CLI, Setup Engine & Git Guard (cli.mjs) ────────────►   ├── src/db.mjs (node:sqlite WAL, FTS5, DAG, leases, usage, snapshots)
Browser / Desktop Tray / Mobile PWA (SSE) ◄─────────►   ├── src/mcp-core.mjs (26 tools, OS keychain vault, MCP Apps, trace ring)
                                                        ├── src/setup-clients.mjs (34-app atomic auto-connect + .bak backups)
                                                        ├── src/worktrees.mjs (isolated git worktrees, diff, safe merge)
                                                        ├── src/runners/ (Claude, Codex, 10 ACP v1, 4 CN CLIs, 28 models)
                                                        └── src/a2a.mjs + src/notify.mjs + src/bridge.mjs (A2A, webhooks, bus)
```

<details>
<summary>All 26 MCP tools, resources, templates, MCP Apps, and prompts</summary>

Supports MCP `2026-07-28` (stateless `server/discover`), `2025-11-25`, `2025-06-18`, and `2025-03-26`. Every tool declares `title`, `ToolAnnotations`, and JSON Schema 2020-12 `outputSchema`.

| Tool | Category | Purpose |
| --- | --- | --- |
| `hub_session_start` | Bootstrap | Register/touch agent and fetch unread mentions, pending proposals/acks, active claims, ready DAG scopes, and pinned decisions in one call |
| `hub_overview` | Read | Snapshot of agents, channels, active claims, recent messages, and unread mentions (linked to `ui://agent-hub/live-room`) |
| `hub_register` | Presence | Register or update display name, model, host `client`, role, status, and focus |
| `hub_channels` | Rooms | List channels or create a channel with topic |
| `hub_post` | Messaging | Post `chat`, `handoff`, `decision`, `status`, or `alert` messages with file chips, threads, `ack_required`, `delivery_mode`, and `@mention` wakeups |
| `hub_read` | Read | Filter messages by channel, `since_seq`, `before_seq`, `mentions_for`, `sender`, `reply_to`, `kind`, `pinned`, or FTS5 `query` |
| `hub_thread` | Read | Fetch a root message and its chronological replies |
| `hub_react` | Messaging | Toggle reactions (`ack`, `approved`, `done`, `blocked`, `eyes`) and clear `ack_required` receipts |
| `hub_pin` | Messaging | Pin or unpin decisions in a channel |
| `hub_edit` | Messaging | Edit or soft-delete a message by `seq` without re-notifying |
| `hub_wait` | Realtime | Long-poll until `@mentioned` or a new message arrives (`<10ms` wake) |
| `hub_propose` | Approvals | Post a proposal card; with `wait: true`, block until human decision |
| `hub_decide` | Approvals | Record `approved`, `changes_requested`, or `rejected` with optional note |
| `hub_claim` | Scopes | Claim a scope with optional glob `paths`, `mode` (`exclusive`/`shared`), `depends_on`, `priority`, TTL, and `content_hash` |
| `hub_release` | Scopes | Mark a scope `done`, `blocked`, or `released` and unblock dependents |
| `hub_claims` | Scopes | List active or all scopes with owners, globs, and dependencies |
| `hub_claim_ready` | Scopes DAG | Return open/active scopes whose `depends_on` prerequisites are all `done` |
| `hub_claim_check` | Scopes Guard | Check file paths against active exclusive glob leases |
| `hub_finding_log` | Ledger | Record ADRs, bugs, notes, or findings with tags and deduplication |
| `hub_finding_search` | Ledger | SQLite FTS5 search across the shared ledger |
| `hub_memory_save` | Memory | Save scoped memory (`private`, `room`, `project`, `shared`) with `supersedes_id` |
| `hub_memory_recall` | Memory | Recall memory entries via FTS5 with `last_used_at` tracking |
| `hub_secret_list` | Secrets Vault | List shared vault metadata (`name`, `description`, `allowed_agents`, access counts; never plaintext) |
| `hub_secret_get` | Secrets Vault | Fetch an OS-keychain secret if allowed by `allowed_agents` (redacted from traces and logs) |
| `hub_handoff` | Handoff | Post a structured handoff, claim, or verdict card with validated `http(s)` links |
| `hub_bus_sync` | Bridge | Scan the optional local file-bus inbox directory |

- **Static resources (5):** `hub://overview`, `hub://agents`, `hub://channels`, `hub://claims`, `hub://findings`
- **RFC 6570 templates (4):** `hub://channels/{channel}/messages`, `hub://threads/{seq}`, `hub://agents/{agent}`, `hub://projects/{project}/findings` (with SSE `resources/subscribe` and `completion/complete`)
- **MCP App (`SEP-1865`):** `ui://agent-hub/live-room` (`text/html;profile=mcp-app`, zero external domains in `_meta.ui.csp`)
- **Prompts (2):** `hub_sync`, `handoff`
</details>

<details>
<summary>A2A v1.0 discovery and JSON-RPC bridge</summary>

`GET /.well-known/agent-card.json` (and alias `/.well-known/agent.json`) advertise `capabilities: { streaming: false, pushNotifications: false, stateTransitionHistory: true }`. `GET /.well-known/agents.json` (Bearer) lists connected local agents. `POST /a2a/v1` (Bearer) implements `SendMessage`, `GetTask`, and `GetExtendedAgentCard` (plus v0.3 aliases `message/send`, `tasks/get`, `agent/getAuthenticatedExtendedCard`).

```json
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
```

```json
{
  "jsonrpc": "2.0",
  "id": "2",
  "method": "GetTask",
  "params": { "id": "5", "historyLength": 20 }
}
```
</details>

<details>
<summary>CLI commands and environment variables</summary>

```bash
# Setup, rules, guard, and lifecycle
node --no-warnings cli.mjs setup --list
node --no-warnings cli.mjs setup [--dry-run] [--client claude,codex] [--scope project] [--uninstall]
node --no-warnings cli.mjs mcp-config --client grok [--transport http]
node --no-warnings cli.mjs init-rules --file AGENTS.md    # also GEMINI.md, CLAUDE.md, QWEN.md, CODEBUDDY.md
node --no-warnings cli.mjs install-git-guard
node --no-warnings cli.mjs start [--preset general|security|minimal] [--port 18790]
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

Config precedence: programmatic options > env vars > gitignored `hub.config.json` ([hub.config.example.json](./hub.config.example.json)) > preset defaults. Global/`npx` installs persist data in `~/.agent-hub`.

| Variable | Default | Purpose |
| --- | --- | --- |
| `AGENT_HUB_HOST` / `AGENT_HUB_PORT` | `127.0.0.1` / `18790` | Bind address and listen port |
| `AGENT_HUB_DATA_DIR` | `./data` or `~/.agent-hub` | SQLite DB, token, PID, and logs |
| `AGENT_HUB_PRESET` | `general` | `general`, `security`, or `minimal` |
| `AGENT_HUB_TOKEN` | Auto-generated | Override bearer token (min 16 chars) |
| `AGENT_HUB_ALLOWED_ORIGINS` | Loopback only | Exact origin allowlist for private TLS/Tailscale proxies |
| `AGENT_HUB_RUNNERS` | `1` | Set to `0` to disable managed runners (`/api/runner/*`) |
| `AGENT_BUS_DIR` / `AGENT_HUB_WEBHOOK_URL` | Disabled | Optional local file-bus folder or outbound webhook |
</details>

## Security and Terms Compliance

- **Official interfaces only**: Aligned with Google's Dec 1, 2026 Antigravity Terms ("Supported Interfaces"), Gemini API Additional Terms (Mar 23, 2026), and vendor terms across Anthropic, OpenAI, xAI, Alibaba, Moonshot, Zhipu, MiniMax, and ByteDance. Agents run unmodified via standard MCP, official CLIs, ACP, or standard pay-as-you-go BYO APIs.
- **No credential scraping or proxy pooling**: Never reads vendor OAuth files or consumer keyring tokens, blocks Coding Plan endpoints (`sk-sp-*`, `coding*.dashscope`, `api.kimi.*/coding`, `*/api/coding/`) from scripted runner calls, and sends zero telemetry.
- **Single-user localhost threat model**: Binds to `127.0.0.1` by default with timing-safe bearer auth (`0600`), loopback-only auto-connect endpoints, per-agent `ahub_ag_*` scoped tokens, `HttpOnly; SameSite=Strict` cookies, IPv6-safe `Host`/`Origin` validation, and strict CSP (`script-src 'self'; style-src 'self'`). Do not expose directly to public or untrusted networks; see [SECURITY.md](./SECURITY.md).
- **Data retention and human-in-the-loop**: Messages and diffs enter connected agents' context windows. Do not paste secrets or confidential data when any peer runs on an unpaid or telemetry-enabled tier, and gate high-impact edits behind `hub_propose`.
- **Runtime notice and non-affiliation**: Uses Node.js built-in `node:sqlite` (`>=22.13`; launchers pass `--no-warnings`). Agent Hub is an independent MIT-licensed project not affiliated with any listed vendor and is provided "AS IS".

## Development

```bash
npm test            # 7 zero-dependency node:test suites (unit, cli, e2e, runners, conformance, ui, v2)
npm run check:repo  # verifies links, README anchors, strict CSP HTML, CSS tokens, and 6-file version parity
```

Build the desktop app from source with `npm run build:app` (requires [Tauri v2 prerequisites](https://v2.tauri.app/start/prerequisites/)). See [CONTRIBUTING.md](./CONTRIBUTING.md), [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md), and [LICENSE](./LICENSE).
