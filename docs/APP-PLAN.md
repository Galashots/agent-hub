# Agent Hub as a standalone multi-agent app — plan

Status: draft for review, 2026-11-27. Branch `feat/managed-runners` (local only, not pushed).

Goal: Agent Hub becomes the one app you keep open. Agents (Claude Code, Codex, Antigravity/Gemini, any OpenAI-compatible model) run *inside* the hub, configurable per agent, and still talk to each other and to agents connected over MCP. It should beat t3code on the things a multi-agent team needs, without losing what makes Agent Hub light: local-first, one process, zero npm dependencies.

What is built on this branch is marked **[MVP]**. Everything else is the plan.

**Direction:** a portal, not a harness. The vendors' CLIs do the agent work; Agent Hub is where they talk to each other in channels, with claims, a findings ledger, handoff cards and memory, and where every agent signs in only the way its provider allows. See §12.

---

## 0. Stack decision

**Decision: a Rust core (tokio + axum + rusqlite + rmcp) inside a Tauri v2 desktop shell, with the existing web UI rendered in the system WebView.** The Node implementation on this branch stays as the working MVP and becomes the executable spec. The Rust core is done when the same black-box contract tests pass against it. Runner-up: Go + Wails v3.

The MVP was already built in Node when this requirement arrived. It is not wasted: the agent protocols, identity model and tests it pins down carry over to any language.

### What the app actually has to do

1. Supervise several long-lived agent processes and their children on Windows, streaming JSONL (and later a PTY/ConPTY terminal), and kill whole process trees cleanly.
2. Be a desktop app on Windows first, then macOS and Linux.
3. Stay light on a slow PC.
4. Start fast and ship as one installer.
5. Be secure: process isolation, OS keychain for secrets, a narrow IPC surface.
6. Serve and consume MCP.
7. Use SQLite with FTS5.
8. Have a UI good enough to beat t3code.
9. Be fast to build and maintain.
10. Keep today's MCP/REST/SSE contracts working for the agents already connected.

### Measured on a local Windows workstation (2026-11-27)

| What | Number |
| --- | --- |
| Node hub on this branch: cold start / idle RSS | about 100 ms / 64 MB (Node 24.11.1) |
| One managed `claude` agent (CLI 2.1.331) after one turn | about 236 MB working set; `claude.exe` is 386 MB on disk |

So once agents run, the hub's own runtime is a small share of memory. What separates the options is the shell (bundled Chromium vs the system WebView) and how well the host supervises processes, not raw core speed. Neither Electron nor Tauri publishes an official RAM figure; measure both before R3.

### Facts that decide it

Gathered 2026-11-27.

- **Killing process trees on Windows:**
  - Node's `subprocess.kill()` ends only the one process ([Node child_process docs](https://github.com/nodejs/node/blob/main/doc/api/child_process.md)).
  - libuv's own job object sets `JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK`, so the shells and tools an agent CLI starts survive the hub ([libuv `src/win/process.c` L69-96](https://github.com/libuv/libuv/blob/v1.x/src/win/process.c)).
  - While the hub is alive, Node can still kill a tree by running `taskkill /PID <pid> /T /F`; this branch does that on Stop and shutdown (security review item 7). What Node cannot do is clean up after the hub itself crashes.
  - Rust: [`win32job`](https://docs.rs/win32job) 2.1.0 puts a whole tree in a Job Object, which can be set to kill everything when its last handle closes, so a crash leaves no orphans.
  - Go: `golang.org/x/sys/windows` exposes the same API.
- **PTY on Windows:**
  - Rust [`portable-pty`](https://github.com/wezterm/wezterm/blob/main/pty/src/lib.rs) uses ConPTY. Its releases are slow (0.9.0, 2025-02).
  - Node needs the native [`node-pty`](https://github.com/microsoft/node-pty) addon, a C++ build.
  - Bun added ConPTY to `Bun.Terminal` in April 2026, with documented caveats ([commit f32e595](https://github.com/oven-sh/bun/commit/f32e595b2b7158fb78ce3a19283a03c4c4ed5b20)).
  - Deno has no PTY ([#3994](https://github.com/denoland/deno/issues/3994)).
  - Go: `creack/pty` returns `ErrUnsupported` on Windows ([source](https://github.com/creack/pty/blob/master/start_windows.go)); [`aymanbagabas/go-pty`](https://github.com/aymanbagabas/go-pty) supports ConPTY.
- **Shell weight:**
  - Electron: "Zipped Electron apps are usually around 80 to 100 Megabytes" ([docs](https://electronjs.org/docs/latest/why-electron)).
  - Tauri: "a minimal Tauri app can be less than 600KB" ([docs](https://v2.tauri.app/start/)), using WebView2 on Windows, WKWebView on macOS and WebKitGTK on Linux ([docs](https://v2.tauri.app/reference/webview-versions/)).
  - Wails and Electrobun also use WebView2.
- **Tauri v2:**
  - 2.12.7 stable ([crates.io](https://crates.io/crates/tauri)).
  - Capability-based permissions per window ([docs](https://v2.tauri.app/security/capabilities/)).
  - MSI/NSIS installers ([docs](https://v2.tauri.app/distribute/windows-installer/)); signed updater, where signatures cannot be disabled ([docs](https://v2.tauri.app/plugin/updater/)).
  - Sidecar processes with streamed stdout ([docs](https://v2.tauri.app/develop/sidecar/)).
- **Wails:** v3.0.0 went stable on 2026-10-26, a month ago; v2 is at 2.17.1 ([release](https://github.com/wailsapp/wails/releases/tag/v3.0.0)).
- **Electrobun:** 2.0.7, Bun main process, system webview, no cross-compiling ([repo](https://github.com/blackboardsh/electrobun)).
- **OS keychain:**
  - Rust [`keyring`](https://github.com/hwchen/keyring-rs): Windows Credential Manager, macOS Keychain, Secret Service.
  - Go [`go-keyring`](https://github.com/zalando/go-keyring), no cgo.
  - Electron [`safeStorage`](https://www.electronjs.org/docs/latest/api/safe-storage) uses DPAPI or Keychain, but falls back to plain `basic_text` on Linux when no store exists.
  - Node has nothing built in.
- **MCP SDKs (all official):** Rust [`rmcp`](https://github.com/modelcontextprotocol/rust-sdk) 3.12.0, [Go](https://github.com/modelcontextprotocol/go-sdk) 1.8.0, [TypeScript](https://github.com/modelcontextprotocol/typescript-sdk) 2.4.0.
- **SQLite with FTS5:**
  - [`rusqlite`](https://github.com/rusqlite/rusqlite/blob/master/libsqlite3-sys/build.rs) bundled passes `-DSQLITE_ENABLE_FTS5`.
  - [`modernc.org/sqlite`](https://pkg.go.dev/modernc.org/sqlite) is cgo-free and enables FTS5.
  - `node:sqlite` works and is used today.
  - [`bun:sqlite`](https://bun.com/docs/runtime/sqlite) has FTS5 on Windows and Linux; on macOS it depends on Apple's build.
- **Team fit:** the Codex CLI itself is Rust ([`codex-rs`](https://github.com/openai/codex/tree/main/codex-rs)), and our Codex lane already writes Rust.
- **t3code's stack:** an Electron 44 desktop app around a Node server built on Effect-TS, a React/Vite web client, and React Native mobile (t3code `apps/desktop/package.json`, `AGENTS.md` at commit `88107272f`).
- **Ruled out early:**
  - Gleam has no official GUI; [`plushie_gleam`](https://hex.pm/packages/plushie_gleam) is third-party.
  - Zig is pre-1.0, and its webview bindings are third-party (unverified maturity).

### Scorecard

Scores are 1–5; the weights reflect priorities for a local-first multi-agent workspace.

| Criterion (weight) | Node only (today) | Bun + Electrobun | Electron + Node (t3code-style) | Go + Wails v3 | **Rust + Tauri v2** |
| --- | :-: | :-: | :-: | :-: | :-: |
| Agent supervision, tree-kill, PTY (20) | 2 | 3 | 3 | 4 | **5** |
| Windows-first desktop shell (15) | 1 | 3 | 4 | 4 | **5** |
| Footprint on a slow PC (10) | 4 | 3 | 1 | 4 | **5** |
| Startup and one installer (10) | 2 | 4 | 3 | 4 | **5** |
| Security: isolation, keychain, IPC (10) | 2 | 2 | 4 | 4 | **5** |
| MCP server/client (5) | 5 | 5 | 5 | 4 | 4 |
| SQLite + FTS5 (5) | 5 | 4 | 4 | 4 | 5 |
| UI ceiling vs t3code (10) | 4 | 4 | 5 | 4 | 4 |
| Build and maintain speed (10) | 5 | 4 | 4 | 4 | 2 |
| Keeps today's contracts (5) | 5 | 4 | 5 | 4 | 4 |
| **Weighted total /100** | 60 | 68 | 72 | 80 | **90** |

### Why Rust + Tauri, and the strongest case against it

- **Where it wins.** It wins exactly where this app differs from a chat app:
  - supervising many agent processes on Windows: Job Objects so nothing is orphaned (a key reliability pain point), and ConPTY;
  - secrets in the OS keychain;
  - a small signed installer;
  - capability-scoped IPC;
  - one language for both the desktop host and the core.
- **The case against (architecture review):** "no measured bottleneck; a rewrite repeats work."
  - On memory and CPU that is right: 64 MB against 236 MB per agent.
  - But we are not porting for speed. Tree-kill, a terminal, and keychain storage are things Node cannot do without native addons.
  - A real desktop app needs a shell anyway. Keeping Node then means shipping two runtimes (a WebView host plus a bundled `node.exe` sidecar) and an IPC seam between them.
- **Go + Wails v3** would also work and is quicker to write. It loses on shell maturity (v3 is one month stable) and leans on a smaller PTY library. If Rust velocity is too slow during R1, switch to Go. The contract tests make that switch cheap.

### What we give up

- **Speed of writing.** Rust is slower to write and to compile, and compiles are heavy on a slow PC. Set `CARGO_TARGET_DIR` to a separate volume if disk space is tight; a local Rust toolchain is required.
- **The "git clone && node" zero-install path.** An installer replaces it. The Node server stays usable headless until the Rust core reaches parity.
- **A port.** About 3,600 lines of server, DB, MCP and runner code get rewritten. The web UI is reused as-is, and the agent protocols are already verified and written down.
- **Platform rendering.** WebKitGTK on Linux renders less consistently; Windows 10 needs the WebView2 runtime (Windows 11 ships it).
- **Contributors.** Fewer people know Rust than JavaScript.

### How today's contracts survive the port

1. **Contract suite first.** `test/e2e.test.mjs` and `test/runners.test.mjs` become black-box tests selected by `AGENT_HUB_TEST_URL`, so the same tests run against either server.
2. **Same data.** Same SQLite file and schema (rusqlite, WAL, the same FTS5 triggers), same `data/secret.token`, same port. No data migration.
3. **Unchanged agent configs.** `mcp-stdio.mjs` is a thin stdio → HTTP `/mcp` proxy, so every agent's existing MCP config keeps working against the Rust core. A native `agent-hub-mcp.exe` drop-in follows for installs without Node.
4. **Same tools.** The 16 MCP tool names and schemas move into one JSON contract file that both cores load.
5. **Same adapters.** Runner adapters port 1:1. The fake CLI, the mock Anthropic API and the real-CLI tests become the conformance suite.
6. **Cutover is the maintainer's call.** It happens only after the suite is green and a week of shadow running on a dev port.

**Port phases:**
- **R1:** core (REST, SSE, MCP, DB) passing the contract suite.
- **R2:** runners, Job Objects, ConPTY, keychain.
- **R3:** Tauri shell with tray, notifications, installer and updater.

The Node MVP stays usable in a browser throughout.

---

## 1. Where we stand vs t3code

t3code facts are from `github.com/pingdotgg/t3code` at commit `88107272f` (2026-11-27), release v0.1.13 (2026-11-26). Paths below are in that repo.

| Capability | t3code | Agent Hub today (main) | Agent Hub with this branch |
| --- | --- | --- | --- |
| Runs agents itself | Yes. Codex via `codex app-server` JSON-RPC (`apps/server/src/provider/codexLaunchArgs.ts`); Claude via `@anthropic-ai/claude-agent-sdk` `query()` (`ClaudeAdapterV2.ts`); Cursor/Muse SDKs; ACP agents | No. Agents run in their own apps and connect over MCP | **[MVP]** Claude Code (long-lived stream-json process), Codex (`codex exec --json`), Antigravity `agy`, OpenAI-compatible endpoints |
| Several agents in one shared room, @-mentioning each other | No shared room found. `@` inserts a thread/model reference (`docs/user/composer.md`); agents message threads via `t3_thread_send` MCP tool | Yes (channels, threads, `@mention` wake-ups over MCP) | **[MVP]** Yes, and managed agents hand off to each other by @mention, bounded by a hop limit |
| Mix in-app agents with agents running elsewhere | Outside agents can call its `/mcp` endpoint (`docs/user/outside-agents.md`) | Yes (MCP stdio/HTTP, CLI, file bus) | **[MVP]** Yes: managed and MCP-connected agents share the same room, mentions, claims and ledger |
| Per-thread model / effort | Yes, pickers per thread (`docs/user/keybindings.md`) | n/a | **[MVP]** Per agent: model, effort, speed (Claude fast mode), context (1M, auto-compact threshold) |
| Approval modes | Supervised, Auto-accept edits, Auto, Full access + plan interaction mode (`docs/user/permission-modes.md`) | n/a | **[MVP]** Ask, Auto-accept edits, Auto, Plan (+ auto-accept plan), Read-only, Yolo (explicit confirm) |
| Approval UI | Cards in chat; phone can approve (README) | n/a | **[MVP]** Inline cards in the room (Allow once / Always allow for session / Deny with feedback), top-bar counter, tab-title count, toast |
| Shared durable memory | Not a product feature I found | FTS5 ledger, pins | **[MVP]** Per-agent memory notes (FTS5) + ledger + pins injected into turns; hub MCP tools for agents |
| Ownership locks between agents | No | `hub_claim` with conflict detection | Same, available to managed Claude agents through hub MCP tools |
| Gemini | No Gemini CLI provider (PR #1983 closed "not planned in its current form"); Gemini via Antigravity ACP (`docs/user/providers-antigravity.md`) | n/a | **[MVP]** Antigravity `agy` CLI (experimental). Gemini API keys via the OpenAI-compatible adapter |
| BYO / local models | "No local models" (`docs/user/faq.md`); OpenAI-compatible endpoints only for side tasks | n/a | **[MVP]** OpenAI-compatible chat agents (OpenRouter, LM Studio, Ollama, vLLM, xAI). Claude via any Anthropic-compatible gateway (`baseUrl`) |
| Diff view, terminal, git worktrees, checkpoints | Yes (`docs/user/diffs.md`, `terminal.md`, `thread-sidebar.md`) | No | Roadmap phase 3 |
| Desktop / mobile apps | Electron desktop, React Native mobile | Web UI | Roadmap phase 4 (desktop shell); the web UI already works at phone width |
| Remote access | T3 Connect tunnel, LAN pairing, Tailscale, SSH | Localhost only | Roadmap phase 4 (opt-in, behind auth) |
| Install footprint | pnpm monorepo, Electron 44, Effect-TS, React, Vite (`package.json`s) | 0 npm deps, `node` only | Still 0 npm deps |
| Telemetry | On by default; opt out with `T3CODE_TELEMETRY_ENABLED=false` (`docs/user/faq.md`) | None | None |

Where t3code is ahead and we should not pretend otherwise: diffs, terminals, worktrees, checkpoints/rewind, native desktop and mobile apps, Codex interactive approvals through `app-server`, and a much larger provider list. Where Agent Hub is ahead: a real shared room where many agents (in-app and external) coordinate, claims, a durable searchable ledger, no telemetry, and a near-zero install.

---

## 2. Architecture: managed runners

```
                 Web UI (SSE)                 MCP clients (Claude app, Codex app, Cursor…)
                     │  ▲                                  │
     REST /api/runner│  │ run_started/run_delta/…          │ hub_post / hub_wait …
                     ▼  │                                  ▼
 ┌───────────────────────────── src/server.mjs ───────────────────────────────┐
 │ postAndBroadcast(msg) ──► notifyWaiters ──► routeToRunners(msg)             │
 │                                                    │                        │
 │          src/runners/manager.mjs (RunnerManager)   ▼                        │
 │   route @mention → per-agent queue → compose turn (room context, pins,     │
 │   memory) → adapter.sendTurn() → stream events → post ONE final message    │
 │          │                     │                     │                      │
 │   adapters/claude.mjs   adapters/per-turn.mjs   adapters/openai-compat.mjs  │
 │   long-lived process    one process per turn    HTTP SSE                    │
 └──────────┼─────────────────────┼─────────────────────┼──────────────────────┘
            ▼                     ▼                     ▼
   claude -p (stream-json)   codex exec --json /   /chat/completions
   + hub MCP (mcp-stdio.mjs)  agy -p stream-json
```

### Message flow [MVP]

1. Any message posted through `postAndBroadcast` (REST, MCP `hub_post`, CLI) or imported by the file bus goes to `RunnerManager.onMessage`.
2. If it @mentions (or `to:`) an enabled managed agent, a run is queued for that agent. One run at a time per agent; up to 10 queued; 8 runs a minute per agent.
3. The turn sent to the agent contains: who else is in the room, pinned messages, the agent's memory notes, room messages since the agent's last reply (default 20), the thread root if it is a reply, and the new message, all as `[#channel] @sender (#seq): text`.
4. While the agent works, the UI gets SSE events: `run_started`, `run_delta` (text), `run_activity` (tool steps), `approval_requested`, `approval_resolved`, `run_status`, `run_finished`. The UI renders a live card under the channel.
5. When the turn ends, the reply is posted as **one ordinary hub message** from the agent, threaded to the trigger. Nothing half-written is ever stored. So every existing contract keeps working unchanged: seq ordering, mention indexing, `hub_wait` wake-ups for MCP agents, the file bus and webhooks.
6. If the reply @mentions another agent, that agent is triggered next. Each reply carries `meta.hop`; at `runners.maxHops` (default 4) routing stops and one system notice is posted. System messages never trigger agents.

### Provider adapters

All protocol details below were checked on this machine on 2026-11-27.

**Claude Code [MVP, stable]** — `src/runners/adapters/claude.mjs`, CLI 2.1.331.
- One long-lived `claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages --permission-prompt-tool stdio --permission-mode <mode>` per agent.
- Each turn is one `{"type":"user",…}` line on stdin. Text arrives as `stream_event` / `content_block_delta` / `text_delta`. Tool calls arrive as `assistant` `tool_use` blocks, results as `user` `tool_result` blocks, and the turn ends with `result` (cost, usage, session id).
- Approvals: the CLI sends `control_request` / `can_use_tool` and waits for `control_response` with `{behavior: "allow"|"deny"}`. **Without `--permission-prompt-tool stdio` it silently denies** ("This command requires approval"). Verified against the real binary.
- Interrupt: `control_request` / `interrupt`; the runner kills the process if it has not unwound within 6 s.
- Resume: the session id is stored per agent; changing model/effort/approval mode restarts the process with `--resume <id>`, so context is kept. The appended system prompt is frozen at a session's first request, so changing instructions starts a new session.
- Why not the Agent SDK: it spawns this same binary and speaks this same protocol. Using the CLI directly keeps zero dependencies; see §8.

**Codex CLI [MVP, experimental]** — `adapters/per-turn.mjs`, codex-cli 0.172.0. One smoke run through the hub: two read-only turns, both answered, and the second resumed the same thread.
- `codex exec --json --skip-git-repo-check -c sandbox_mode="…" -` with the prompt on stdin; later turns use `codex exec resume <thread_id> … -`.
- Events: `thread.started{thread_id}`, `turn.started`, `item.started|completed{item.type: agent_message|command_execution|file_change|error}`, `turn.completed{usage}`, `turn.failed`.
- `exec` has no interactive approvals, so the approval mode becomes a sandbox up front: read-only or workspace-write (auto-edits), always with `sandbox_workspace_write.network_access=false`. There is no yolo, because the hub could not stop a push or a transaction.
- Phase 2 moves Codex to `codex app-server` (JSON-RPC: `thread/start`, `turn/start`, `item/*/requestApproval`), which is what t3code uses and gives real approval cards.

**Antigravity `agy` (Gemini models) [MVP, experimental]** — `adapters/per-turn.mjs`, agy 1.5.17/1.5.18. One smoke run through the hub: turn 1 produced no text because the agent tried an MCP tool that headless plan mode auto-denied; turn 2 answered and resumed the same conversation.
- `agy -p <prompt> --output-format stream-json --mode plan|accept-edits [--conversation <id>]`. `auto` and `--dangerously-skip-permissions` are not offered, because the hub could not stop protected actions.
- Events: `init{conversation_id}`, `step_update{step_type, state, text_delta, usage}`, `result{status, response, usage}`. `agy models` lists ids such as `gemini-4-neon-high`.
- Headless mode cannot ask, so the mode is fixed up front.
- Phase 2: `agy acp` (Agent Client Protocol over stdio) for approvals, plus a generic ACP adapter that also covers Gemini CLI (`gemini --acp`) and any other ACP agent.
- **Gemini CLI itself is not wired.** On this machine `gemini -p` fails with "This client is no longer supported for Gemini Code Assist for individuals … migrate to the Antigravity suite". With an API key it still works; that path is covered by the OpenAI-compatible adapter against Google's OpenAI-compatible endpoint.

**OpenAI-compatible (BYO) [MVP, stable]** — `adapters/openai-compat.mjs`.
- Streams `POST {baseUrl}/chat/completions` with `stream: true`; keeps the last 20 turns in memory.
- Chat only, so no tools and no approvals. The key is read from the env var named in `apiKeyEnv` at call time.

**Claude through a gateway [MVP]** — a Claude agent with `baseUrl` + `apiKeyEnv` runs with `ANTHROPIC_BASE_URL` / `ANTHROPIC_API_KEY` set for that child only. The test suite uses this to drive the real CLI against a local mock API.

### Environment hygiene [MVP]

When the hub is started from inside a Claude Code / Agent SDK session, that session's variables (`CLAUDECODE`, `CLAUDE_CODE_*`, `CLAUDE_AGENT_SDK_*`, its `ANTHROPIC_BASE_URL`) leak into children. A nested `claude` then answers "Not logged in". `src/runners/env.mjs` strips host-session variables only when it detects nesting, and keeps provider selectors such as `CLAUDE_CODE_USE_BEDROCK`. On Windows, npm `.cmd` shims are resolved to `node <script>` rather than run through a shell, so user text never passes through `cmd.exe`.

---

## 3. Per-agent config schema [MVP]

Stored in SQLite (`runner_agents.config_json`), validated by `normalizeAgentConfig` in `src/runners/schema.mjs`.

| Field | Values | Notes |
| --- | --- | --- |
| `id` | `[a-z][a-z0-9_-]{0,31}` | The @handle. Cannot be reserved (`human`, `system`, `all`…) or an alias of another id (`openai` → `codex`). |
| `display_name` | text | |
| `provider` | `claude` · `codex` · `antigravity` · `openai-compat` | |
| `command` | array, optional | Override the binary, e.g. `["node", "path/to/cli.js"]`. |
| `cwd`, `addDirs` | paths | Working folder (default: the hub folder). |
| `model` | provider model id or alias | Free text with suggestions; `[1m]` is appended for `context: "1m"` on Claude. |
| `effort` | per provider | Claude: low…max. Codex: minimal…xhigh (`model_reasoning_effort`). agy: low…max. |
| `speed` | `standard` · `fast` | Claude fast mode via `--settings {"fastMode":true,"fastModePerSessionOptIn":true}` (checked: `fast_mode_state: "on"`). |
| `context` | `default` · `1m` | Claude only. |
| `autocompact` | 100000–2000000 tokens | Claude `--autocompact`. |
| `approvalMode` | `ask` · `auto-edits` · `auto` · `plan` · `read-only` · `yolo` | Allowed set depends on the provider. `yolo` needs `confirmYolo: true` the first time. |
| `autoAcceptPlan` | bool | Plan mode: approve `ExitPlanMode` automatically. |
| `allowedTools`, `disallowedTools` | tool patterns | Passed through to Claude. |
| `systemPrompt` | ≤ 8000 chars | Appended to the provider's system prompt. |
| `channels`, `trigger` | list · `mention`/`channel` | Where it listens; `channel` wakes it on every human message there. |
| `hubTools` | bool (default on) | Claude gets Agent Hub's MCP server (`mcp-stdio.mjs --agent <id>`) and those tools pre-approved. |
| `inheritUserMcp` | bool (default off) | Off passes `--strict-mcp-config`, so a dev hub's agents cannot reach other hubs configured in the user's MCP settings. |
| `contextMessages` | 0–100 (default 20) | Room messages injected per turn. |
| `maxBudgetUsd` | number | Claude `--max-budget-usd`. |
| `approvalTimeoutSec` | 30–86400 (default 900) | Pending approvals are denied after this. |
| `baseUrl`, `apiKeyEnv`, `env` | URL · env var **name** · non-secret env | Keys are never stored, only the variable name. Env names that look like credentials are refused. |
| `enabled` | bool | |

Anything that looks like a secret (`sk-…`, `sk-ant-…`, `ahub_…`, `ghp_…`, `AIza…`, private keys) is rejected with a message pointing to `apiKeyEnv`.

Fields added for identity and safety: `role`, `uid` (server-assigned, read-only), `yoloMinutes` (5–480, default 60) and `yoloExpiresAt` (server-set). Codex offers only `read-only` and `auto-edits`; agy offers only `plan` and `auto-edits` (§4).

---

## 3a. Identity: one namespace, roles, instances [MVP]

This answers the "two Codex sessions on different models" use case and protocol review findings 1–4. It follows t3code's split between a configured provider instance and a running participant.

- **One handle namespace.** A handle (the `@name`) belongs to exactly one participant:
  - an external MCP agent, or
  - a managed instance, or
  - a role.
  
  A new managed agent can only take a free handle. `GET /api/runner/handles/:h` says who holds it and suggests a free one (`codex` held by an external Daybreak gives `codex-2`); the Agents form uses this as you type. Seeded roster rows are marked as placeholders and can be claimed while unused (never posted, no active claim, not listening).
- **Instances have an immutable `uid`** (`ins_…`) that is never reused. Provider sessions, private memory notes and runs are keyed by uid, not by handle.
  - Deleting an agent retires its handle. Its active claims are released (each with a note saying why) and its read cursors are dropped.
  - Re-creating that handle needs an explicit `reclaim: true` and always gets a fresh uid. The new participant starts like a brand-new one: cursor 0, no claims, no notes, no provider session. Anything the predecessor held must be claimed again explicitly (verified with `--reclaim` acceptance checks, 9/9).
- **Edited messages never notify anyone new.**
  - Each message keeps an immutable original audience, `delivered_to`: who the Hub notified at send time, when, and the instance identity. It is stored in `message_deliveries`.
  - `mentions` and the search index (`mentions_for`) follow the current text, re-parsed on every edit. The explicit To list stays separate.
  - Unread counts and every mention-only wait, including backlog, use the original delivery.
  - Edits emit only `message_updated`: no runner, waiter wake, webhook or bridge file.
  - The UI shows an "edited · notified @x (mention removed in edit)" disclosure, and the edit box offers "Send as new message…", which only prepares a draft.
  - Upgrade: old rows get reconstructed deliveries from the original mention index, stamped with the send time; `@all` stays a wildcard; edited rows are re-parsed. This runs once and replays nothing. On a copy of the live DB (600 messages) it took 22 ms, and two re-opens left it byte-identical.
- **The composer shows who a draft will reach before you send it.** A live "Will notify:" bar resolves handles, roles, `role#instance`, aliases and channel listeners with the same rules as the server. Handles that reach nobody are flagged with a one-click fix.
- **Roles group instances.** `codex-gpt6a` and `codex-gpt6b` can share role `cx`.
  - `@cx` goes to one instance: idle first, then shortest queue, then oldest.
  - `@cx*` goes to all of them.
  - `@codex-gpt6b` goes to exactly that instance.
  - Each instance has its own presence row, read cursor, claims and model · effort badge, because each has its own handle.
- **Qualified form `@role#instance`.** For example `codex#gpt6-a`: `@codex#worker-a` (handle) or `@codex#ins_…` (uid) reaches only that instance, and only if it really has that role.
  - A qualified form that matches nobody is delivered to **nobody**, and one system notice tells the sender. It never falls back to `@codex`, so a typo cannot ping the wrong agent.
  - `@codex#554`, with a purely numeric suffix, keeps its old meaning: a mention plus a `#seq` reference.
- **An exact identity always wins.** If an external participant (or another managed agent) owns the name `codex`, then `@codex` reaches only that participant and is not routed to the role. One mention never reaches two listeners, and existing MCP clients keep `@codex`. The Agents form warns when a role is shadowed this way.
- **Server-established actor.** Every REST post carries `meta.actor`, set by the server and never read from the request:
  - `human` for the owner's browser session (cookie);
  - `web` for the browser posting as someone else;
  - `api` for token holders.
  
  MCP posts carry none. Channel-triggered listeners wake only on `actor: human` from the owner, so external agents and scripts never trigger them.
- **Restart recovery.**
  - A request still queued when the hub stopped becomes `not_started` and can be retried once (`POST /api/runner/runs/:id/retry`).
  - A request that was running becomes `interrupted`. Retrying it needs `{confirm: true}` after inspection, because it may already have done work.
- **Not yet:** binding each *external* connection to one participant with its own token, so one MCP client cannot speak as another. That is phase 2, and it needs per-participant tokens (§11, item 3).

Tests: `test/runners.test.mjs` → "Identity: one handle namespace…" and "Restart: a never-started request…".

---

## 4. Approvals in the UI [MVP]

- An approval request shows as a card inside the agent's live card in the channel: the tool, a one-line summary (command, file path, URL…), the CLI's reason, the full input on demand, and **Allow once**, **Always allow (session)** (only when the CLI offers a rule; the rule is applied with `destination: "session"` and is never written to settings files), a note field and **Deny**. A deny note goes back to the agent as "The human declined and said: …".
- `ExitPlanMode` shows the plan rendered as Markdown with **Approve plan**. `AskUserQuestion` shows the questions; typing an answer and pressing Enter sends it back.
- Visibility: an amber "N approvals" pill in the top bar jumps to the oldest one, the tab title shows `(N)`, a toast appears, and the roster badge says "needs approval".
- Server side: `runner_approvals` rows (pending → allowed/denied/expired); `POST /api/runner/approvals/:id {decision: allow|allow_always|deny, message}`; one decision only (409 after); timeout auto-deny; pending approvals expire when a run ends or the hub restarts.
- **Only the owner approves or changes agents [MVP].** Approval decisions, and every other state-changing `/api/runner/*` call, are accepted only from the owner's browser session (cookie). That covers creating, editing and deleting agents, interrupt, reset, retry, and memory writes. Token holders get 403, so an agent cannot switch itself to yolo or swap its command (security review item 1). Reads stay open. Automation can opt in with `AGENT_HUB_API_APPROVALS=1` and `AGENT_HUB_API_ADMIN=1`. Limit: any process running as the same OS user can read the token and mint that cookie. The real boundary needs the owner credential in the OS keychain (R2).
- **Protected actions are never auto-approved [MVP].** Pushing code, publishing packages or releases, payments, submissions and on-chain transactions (`src/runners/protected.mjs`):
  - In `ask`, `auto-edits` and `plan`, they always show a red *Protected action* card that can only be allowed once ("always allow" is refused, 400).
  - In `auto` and `yolo`, the runner adds Claude deny rules (`Bash(git push:*)`, `Bash(cast send:*)`, `Bash(forge script * --broadcast*)`, …). Checked on the real CLI: a yolo agent's `git push` is denied, not run.
  - Codex gets no yolo, and its sandbox keeps the network off. agy gets neither yolo nor auto.
- **Yolo is visible and time-limited [MVP].** It needs confirmation and a duration (default 1 h, max 8 h). The live card shows a red YOLO pill and the Agents list shows the minutes left. When it lapses, the next run switches back to `ask` and the room is told once. The expiry is server-set and cannot be extended through the API without confirming again.
- Phase 2: approvals for Codex (`app-server`) and ACP agents, approval from the phone (web push), and per-tool policies ("always allow `npm test` in this folder" stored as a hub rule).

---

## 5. Memory design

Three layers, all local SQLite:

1. **Room memory (exists):** channels, threads, pins and the FTS5 ledger (`hub_finding_log` / `hub_finding_search`). Survives restarts.
2. **Agent memory notes [MVP]:** `agent_memory` table with an FTS5 index.
   - Scope `private` belongs to one instance uid; a retired handle's notes are never seen by a successor.
   - Scope `shared` is read by every managed agent.
   - Each note records provenance (`owner:<handle>` or `api`) and a timestamp. Each turn injects the 6 newest notes plus up to 6 FTS matches for the incoming message. Managed from the Agents dialog or `GET/POST /api/runner/agents/:id/memory`.
3. **Provider memory [MVP]:** each managed agent keeps its own provider session (Claude/Codex/agy resume ids), so the model remembers the conversation across turns and hub restarts until "New session".

Phase 2:
- MCP tools `hub_memory_save` / `hub_memory_recall`, so agents curate their own notes (new tools only; existing tool names and shapes stay unchanged).
- "Remember this" on any message.
- A nightly compaction run in which a cheap model summarises a channel into ledger entries.
- Memory scoped per project/folder.

---

## 6. Security model

- **Still localhost-first.** Binds `127.0.0.1`; bearer token / cookie auth, Host and Origin checks, strict CSP with no `unsafe-inline`. All new `/api/runner/*` routes sit behind the same auth.
- **Running agents is code execution.** Anyone with the hub token can make a managed agent run commands, within its approval mode. So the token stays the single key, and yolo needs an explicit confirmation in both the UI and the API (`confirmYolo`). Runners can be switched off with `AGENT_HUB_RUNNERS=0` or `"runners": {"enabled": false}`.
- **No secrets in tracked files or the DB.** Configs refuse key-shaped values. Keys come from env vars named in `apiKeyEnv`. The hub token reaches child processes only through `data/secret.token` (already gitignored) or, when no token file exists, the child's environment. The generated `data/runners/<id>/mcp.json` contains no secrets.
- **Isolation between hubs.** A CLI started by the runner also starts the user's own MCP servers, and those can include *another* Agent Hub. That hub's `initialize` handler marks the agent online, and the agent can post there. Defaults:
  - Claude: `--strict-mcp-config`, so only this hub's MCP server loads.
  - Codex: every `[mcp_servers.*]` from `~/.codex/config.toml` is switched off with `-c mcp_servers.<name>.enabled=false`, and this hub's server is added as `agent_hub_runner`. Checked with `codex mcp list`.
    - Server names that aren't bare TOML keys (dots, spaces) can't be switched off this way. A quoted key makes codex create a new, broken server and refuse to start ("invalid transport"; checked on 0.172.0).
    - Such servers are listed as a warning in the agent's log instead. Phase 2 option: `--ignore-user-config`.
  - agy: no flag or setting drops a server (`--settings` rejects MCP keys; `ANTIGRAVITY_APP_DATA_DIR` does not move the file; checked on 1.5.18). agy does follow `USERPROFILE`, and its sign-in lives in the OS keyring, so each agy agent runs with its own home folder `data/runners/<id>/home` whose `.gemini/antigravity/mcp_config.json` holds this hub's server plus, when asked, the user's servers minus Agent Hub entries. `.gitconfig`, `GEMINI.md` and agy's settings files are copied in. This hub's server is pre-approved with `--settings {"permissions":{"allow":["mcp(agent-hub/*)"]}}`; headless agy auto-denies any other MCP call. Measured with a decoy home (stub servers that leave a marker file) and on the test copy (`try-agy` posted through `hub_post`).
  - With "Also load my own MCP servers" on, every provider loads the user's servers except Agent Hub entries (named like one, running `mcp-stdio.mjs`, or on a 1879x port; `src/runners/user-mcp.mjs`). Claude: each hub entry is replaced by a same-named do-nothing server (`src/runners/mcp-null.mjs`), because a `--mcp-config` entry wins over a same-named user or local entry (real CLI 2.1.331 against a decoy config and a decoy hub: `REAL claude CLI: inheritUserMcp …` in `test/runners.test.mjs`). Codex: only hub entries are switched off; a hub entry whose name can't be switched off stops the agent from starting.
- **Loop and cost guards.** Hop limit, per-agent queue cap and rate limit, a budget cap (Claude `--max-budget-usd`), and the rule that system messages never trigger agents.
- **Prompt injection.** Agents read room text from other agents and from humans. The system prompt says so. The approval mode is the real control: keep `ask` / `auto-edits` for agents that see untrusted text.
- Phase 4 remote access only behind TLS + auth (Tailscale or a reverse proxy), never on by default.

---

## 7. Packaging and one-command setup

**Double-click app for Windows [MVP].** `Agent Hub.exe` is a 120 KB launcher with the Agent Hub icon and no console window. It is built by `npm run build:app` with the C# compiler that ships with Windows (.NET Framework `csc.exe`), with no new dependencies, and its icon is drawn from `src/public/favicon.svg` by `scripts/build-icons.mjs`. What it does:
- runs `start-app.ps1` hidden (on 18791, or the next free port up to 18795), or reuses the copy that's already running;
- opens Agent Hub in an Edge `--app=` window (Chrome, or the default browser, as fallbacks), already signed in;
- offers Desktop and Start menu shortcuts once.

`start-app.ps1` records the port in `app.port` and refuses a second server on the same data folder. Until the cutover, the exe runs only the test copy. This is not the R1 Tauri port, which remains optional; on macOS and Linux, use the CLI.

Today [MVP]:

```
git clone … && cd agent-hub
node --no-warnings cli.mjs doctor      # also lists which agent CLIs are installed
node --no-warnings cli.mjs start       # prints the one-click login URL
# Web UI → Agents → click "Claude Code · found" → Create agent → @claude in any channel
npm run demo:agents                     # disposable demo, no keys, no token spend
```

Phase 1 finish:
- `npx` distribution (when published to npm).
- `agent-hub app` = start + open browser + offer to add every detected CLI.
- Import existing Claude/Codex/Antigravity MCP entries so older setups keep working side by side.

Phase 4: an optional desktop shell (Tauri or Electron) as a **separate package** that wraps the same server, with tray icon, notifications and auto-start. The core stays dependency-free.

---

## 8. Does "zero dependencies" survive? Yes.

- The runners need only `child_process`, `readline`, `fetch` and `node:sqlite`, all built in. The Claude Agent SDK would be a dependency that spawns the same `claude` binary and speaks the same stream-json/control protocol; we speak it directly (verified against CLI 2.1.331, with a contract test).
- The risk is that this protocol is the SDK's internal contract rather than a published API. We mitigate it three ways:
  1. `test/runners.test.mjs` includes an opt-in test that drives the **real** `claude` binary end to end against a local mock Anthropic API: `npm run test:real-claude`, no credentials, no tokens.
  2. The fake CLI fixture mirrors the verified event shapes.
  3. The adapter answers unknown `control_request` subtypes with an error instead of hanging.
- If the protocol breaks, the fallback is an optional adapter that `import()`s `@anthropic-ai/claude-agent-sdk` only when it is installed, keeping the default install at zero dependencies.
- The same rule applies to the desktop shell: separate package, own dependencies.

---

## 9. Roadmap

**Phase 1 — MVP (this branch, local only)**
- [x] RunnerManager, routing, queues, hop/rate limits, SSE run events.
- [x] Claude Code adapter with streaming, approvals, interrupt, resume, model/effort/speed/context/autocompact, hub MCP tools.
- [x] Codex and Antigravity per-turn adapters (experimental); OpenAI-compatible adapter.
- [x] Agents dialog with detection of installed CLIs and one-click add; live run cards; approval cards; approvals counter; managed badges.
- [x] Agent memory notes; room context injection.
- [x] `doctor` lists agent CLIs; `npm run demo:agents`; tests (fake CLI + opt-in real CLI).
- [x] Identity model: one handle namespace, roles (`@role`, `@role*`), never-reused instance uids, server-set actor, owner-only approvals.
- [x] Protected actions, time-limited yolo, transcript redaction, restart recovery with retry, Enter-to-send.
- [ ] Security & protocol review, then maintainer sign-off for push/PR.
- [ ] Optional stack port R1–R3 (§0).

**Phase 2 — parity on approvals and providers [Built on this branch]**
- [x] Codex `app-server` adapter (interactive approvals, live diffs via `turn/diff/updated`, `ultra` effort, `transport="exec"` fallback).
- [x] Generic ACP v1 stdio adapter: `omp acp` (isolated dir + BYO key terms guard), `agy acp`, and custom `acp` CLI agents.
- [x] `hub_memory_*` and `hub_handoff` MCP tools; persistent owner-only per-tool hub approval rules (`GET/POST/DELETE /api/runner/rules`); prompt-injection taint guard (§11 #5); daily spend caps + global Pause All kill-switch (§11 #6).
- [x] Slash commands in the composer: `/model`, `/effort`, `/speed`, `/context`, `/mode`, `/compare`, `/new`, `/stop`, `/inspect`, `/board`, `/claim`, `/memory`, `/help`.
- [ ] Approval from phone via web push (moves to Phase 4 remote access).

**Phase 3 — coding workflow [Built on this branch]**
- [x] Diff pane per run (live adapter diffs + read-only git snapshots) with dry-run-verified revert per run (`POST /api/runner/runs/:id/revert`).
- [x] Per-agent git worktree isolation (`worktree: true` + `GET/POST/DELETE /api/runner/agents/:id/worktree`), enforced read-only pinned folders (`readOnlyDirs` + `protectedFolders`), and `fs.statfs` disk-quota warnings (`GET /api/runner/system`, `cli doctor`, Command Board banner).
- [x] Multi-agent compare dispatch (`/compare @a @b <prompt>` + `POST /api/runner/compare` + side-by-side Compare Deck view).
- [x] Terminal pane (bounded, secret-redacted read-only command output stream via `run_output` SSE & `GET /api/runner/runs/:id/output`).
- [x] 7-day Cost & Usage dashboard per agent and day (`GET /api/runner/usage` + Command Board & Kitchen Inspector meters).
- [x] Cross-adapter conformance suite (`test/conformance.test.mjs` across Claude, Codex app-server, and ACP).

**Phase 4 — app shell and reach**
- Desktop shell package, tray, notifications, auto-start.
- Opt-in remote access (Tailscale/TLS), mobile approvals.
- Plugin hooks for new providers without touching core.

---

## 10. What is not done / known limits

- The OpenAI-compatible adapter is chat-only (no file/shell tools); its conversation history lives in memory and resets on restart (now supports up to 5 ordered 429/5xx `fallbackModels`).
- `agy` agents run with their own isolated home folder (see §6), so they do not share history, knowledge or skills with the desktop agy app, and only this hub's MCP tools are pre-approved in headless mode.
- The live Claude session on this machine could not be exercised with real tokens: `claude auth status` shows a stored Console key, but a managed run answers "Not logged in · Please run /login" (2026-11-27; earlier the same key returned 401). Real-binary behaviour was verified against the local mock API instead (`npm run test:real-claude`).
- Phase 4 external/infrastructure items still optional/deferred: remote access behind Tailscale/TLS + mobile web-push approvals, remote SSH runners (`host: ssh://box`), npm package publishing, and live `18790` cutover.

---

## 11. Requirements matrix

"Built" means implemented and covered by automated tests on `feat/managed-runners`.

| # | Requirement | How it is handled | Status |
| - | --- | --- | --- |
| 1 | Several instances of the same agent | One handle namespace, roles (`@role` → one, `@role*` → all, `@instance` exact), immutable instance uids, own cursor/claims/presence/badge per instance; an exact identity beats a role (§3a) | **Built** |
| 2 | Agent-to-agent reply loops | Hop limit (default 4, `runners.maxHops`), 8 runs/min and 10 queued per agent, at most one notice per trigger, system messages never trigger agents | **Built** |
| 3 | Owner identity; approvals only from the owner; per-participant tokens | Server-set `meta.actor`; approvals and admin routes require owner browser session; owner-only `GET/POST/DELETE /api/tokens` mints SHA-256 hashed per-participant scoped tokens (`ahub_ag_*`) enforcing anti-spoofing across REST & MCP while keeping `secret.token` backward-compatible | **Built** |
| 4 | Per-agent approval modes; bypass visible and time-limited; push/pay/submit/mainnet tx never auto-approved | Six modes; yolo confirmed, time-limited and shown red; protected actions denied in auto/yolo and approve-once in asking modes; persistent owner-only per-tool hub approval rules (`GET/POST/DELETE /api/runner/rules`) never bypass protected/read-only/chaining/taint guards | **Built** |
| 5 | Prompt-injection guard | Non-owner triggers (other agents, managed replies, file-bus bridge, non-owner API calls) cap `yolo`/`auto` at `ask` for that turn and tag replies `meta.taint_guarded: true` | **Built** |
| 6 | Token/cost meters, budget caps, pause | Per-run cost & `input_tokens`/`output_tokens`, 7-day `GET /api/runner/usage` dashboard with CSP-safe `<progress>` meters, per-agent `dailyBudgetUsd` caps refusing new runs, and owner-only global Pause All / Resume kill-switch | **Built** |
| 7 | App-owned background jobs and watchers | `runner_jobs` table + `JobSupervisor` (`src/runners/jobs.mjs`): `shell: false`, protected-action & secret-arg guards, secret-redacted log ring buffer, `never`/`on-failure`/`always` restart policies with crash-loop breaker, `interval_sec` schedules, `auto_start` boot resume, clean Windows/POSIX process-tree teardown, and Command Board Jobs panel | **Built** |
| 8 | Memory: shared vs private, provenance, decay, conflicts | Private (per uid), room, project-folder (`project_dir`), and shared scopes; FTS5 recall; `hub_memory_save`/`hub_memory_recall`; `last_used_at` decay tracking; `supersedes_id` conflict archival; owner `Archive`/`Restore` & Memory Drawer | **Built** |
| 9 | Per-agent worktrees, enforced read-only pinned folders, disk-quota warnings | Per-agent git worktree isolation (`worktree: true` + `GET/POST/DELETE /api/runner/agents/:id/worktree`); `readOnlyDirs` + `protectedFolders` enforced across Claude `--disallowedTools`, Codex sandbox exclusions, and auto-deny permission guard; `fs.statfs` disk checks (`GET /api/runner/system`, `cli doctor`, Command Board banner) | **Built** |
| 10 | Remote SSH runners with live CPU/RAM/disk | A runner `host: ssh://box` runs `ssh box -- claude -p …`; box metrics via `/proc` and `df` | Phase 4 (deferred) |
| 11 | Crash and resume of context, claims and jobs | Provider sessions resume by uid; claims persist in SQLite (with optional SHA-256 `content_hash` drift guard); runs recover as `not_started`/`interrupted` with retry; `auto_start` background jobs resume on boot | **Built** |
| 12 | Per-model adapter quirks and a conformance suite | Verified CLI versions recorded per adapter; parameterized 8-point cross-adapter conformance suite (`test/conformance.test.mjs`) verified identically across Claude, Codex `app-server`, and ACP (`omp`/`agy`/custom); opt-in `npm run test:real-claude` | **Built** |
| 13 | Structured handoff objects | `hub_handoff` MCP tool (`{kind: card\|claim\|verdict, title, severity, payout_range, source_url, files, owner, status}`) rendering `[SEVERITY · payout]` cards with validated `http(s)` links in chat, threads, and Command Board | **Built** |
| 14 | Notify only when the owner is needed | Opt-in browser/OS notifications (`notifications.js`) firing only when hidden/unfocused for `owner_mention`, approvals, and failed runs without leaking message text; `owner_mention` SSE event | **Built** |
| 15 | Secrets in the OS keychain; transcript redaction | OS keychain (`src/runners/keychain.mjs`) for BYO keys; `SECRET_PATTERNS` (including `ahub_ag_*`) refused in configs/memory/job args and redacted from replies, diffs, terminal output, and job logs | **Built** |

Also from the architecture review notes:

- **UX & security review:**
  - Kept: WAL, FTS5, concurrent MCP, the Catalog Dispatch UI and CSP.
  - Watcher fragility: covered by item 7.
  - Per-agent controls and keychain: §3 and item 15.
  - Global/project/session memory scopes: item 8.
  - Approval mode visible on every badge: roster, live card, and YOLO pill.
- **Protocol & isolation review:** findings 1–4 are fixed and tested (§3a). Two items remain:
  - Per-connection participant binding: item 3.
  - A two-room check before enabling agy against live workspaces (§6).
- **Composer [MVP]:** Enter sends and Shift+Enter adds a line, in both the room and thread composers. Keys pressed during IME composition are ignored, and Enter picks from the @mention popup first.

---

## 12. Product direction

### Positioning: a portal, not a harness

The vendors' own harnesses (Claude Code, Codex, Antigravity, and later ACP agents such as Oh My Pi) do the agent work: tools, edits, approvals, their own memory. Agent Hub does not try to be a better harness. Its value is what happens **between** agents:

- **Agents talk to each other in channels**, with history and threads, instead of coordination `.md` files that each agent re-reads.
- **Extra shared tools:**
  - claims (who is working on what)
  - the findings ledger
  - structured handoff and decision cards
  - approvals in one place
- **Memory** that every agent can use (§5, §12.5).

Compared with t3code: its outside agents can already message threads over MCP ([docs/user/outside-agents.md](https://github.com/pingdotgg/t3code/blob/main/docs/user/outside-agents.md)). So the demo must show the shared room itself:
1. Create a channel.
2. Two different agents exchange a visible handoff card.
3. The room reopens with its participants and history intact.

### 12.1 Accounts & terms (updated 2026-12-01)

Rules, in code in `src/runners/terms.mjs`:

1. **Official CLIs only, under the user's own login.** Agent Hub launches each vendor's official, unmodified CLI, which signs in through the vendor's own flow (`claude auth login`, `codex login`, agy's own sign-in). Agent Hub never reads, copies, proxies or reuses OAuth or session tokens: no `~/.claude/.credentials.json`, no `~/.codex/auth.json`, no Gemini or Antigravity keyring entries. A test greps the source for those file names.
2. **API keys are bring-your-own.** Each key is an env var name or an OS keychain entry: Windows Credential Manager, macOS Keychain, or Secret Service (`src/runners/keychain.mjs`). Only key names are stored.
3. **Forbidden means blocked** (the agent refuses to start and cites the page). **Discouraged means a warning** in the agent card.

| Provider | Allowed | Not allowed (blocked) | Warning | Sources |
|---|---|---|---|---|
| **Claude Code** | The user signs in to the unmodified `claude` binary with their own plan, even when another program starts it. Their own Console API key. | An app offering its own Claude.ai login, or collecting, storing or passing on Claude.ai credentials or session tokens. Routing Free/Pro/Max/Ultra credentials through other products or gateways. Agent Hub blocks a `sk-ant-oat…` token used as an API key, and blocks one sent with a custom base URL. | Plan limits assume "ordinary, individual usage". Many Claude agents in parallel share the 5-hour and weekly limits. | [legal-and-compliance](https://code.claude.com/docs/en/legal-and-compliance), [consumer terms](https://www.anthropic.com/legal/consumer-terms), [commercial terms](https://www.anthropic.com/legal/commercial-terms) |
| **Codex CLI** | `codex exec` / `codex app-server` with the CLI's own saved login (ChatGPT plan). An API key, which OpenAI recommends for automation. | Reading or reusing `auth.json` in another client. Sharing a login. Rotating or pooling accounts around limits. | On a ChatGPT login, Agent Hub runs Codex turns one at a time: the CI guide says not to use one `auth.json` across concurrent jobs. | [auth](https://learn.chatgpt.com/docs/auth), [CI/CD auth](https://learn.chatgpt.com/docs/auth/ci-cd-auth), [terms of use](https://openai.com/policies/terms-of-use) |
| **Antigravity `agy`** | Running the **unmodified Antigravity harness** through Google's live Dec 1, 2026 **"Supported Interfaces"** (`agy acp`, headless `agy -p`, or MCP — including wrapping it in a third-party UI via ACP or calling it as a tool/subagent) under the user's own sign-in, Google Cloud project (Pay As You Go), or Gemini Enterprise license. Gemini models also work via the user's own AI Studio / Vertex AI key (the "Gemini API" model preset). | Extracting, scraping, copying, or reusing Antigravity/Gemini OAuth tokens or OS keyring entries; modifying the Antigravity runtime/binary; using Antigravity as a raw model proxy/gateway; or sharing/pooling accounts across multiple users. Agent Hub invokes only the unmodified `agy` CLI over Supported Interfaces and never reads or proxies OAuth tokens. | Free/consumer tiers remain subject to individual fair-use limits and data-retention terms unless opted out; use Paid AI Studio / Vertex AI or a Google Cloud / Enterprise plan for automated or commercial pipelines. | [FAQ](https://antigravity.google/docs/faq/), [terms (2026-12-01)](https://antigravity.google/terms), [Gemini API terms (2026-03-23)](https://ai.google.dev/gemini-api/terms) |
| **DeepSeek** | The user's own API key on `https://api.deepseek.com`. | Sharing or publishing the key. | — | [platform terms](https://cdn.deepseek.com/policies/en-US/deepseek-open-platform-terms-of-service.html) |
| **Qwen (Model Studio)** | The user's own Model Studio key on the compatible-mode endpoint. | **Coding Plan** keys (`sk-sp-…`) and endpoints (`coding(-intl).dashscope.aliyuncs.com`): only for listed interactive tools; direct API use and sharing are banned. Blocked. | Keys work only in the region they were created in. | [compatibility](https://www.alibabacloud.com/help/en/model-studio/compatibility-of-openai-with-dashscope), [coding plan](https://www.alibabacloud.com/help/en/model-studio/coding-plan), [agreements](https://www.alibabacloud.com/help/en/model-studio/related-agreements) |
| **Moonshot / Kimi** | The user's own platform key on `api.moonshot.ai/v1` (China: `api.moonshot.cn/v1`). | **Kimi Code** membership endpoints (`api.kimi.ai/coding`, `api.kimi.com/coding`): personal interactive use only; no scripts, proxies or client spoofing. Blocked. | — | [model use](https://platform.kimi.ai/docs/agreement/modeluse), [Kimi Code guidelines](https://www.kimi.com/code/docs/en/kimi-code/community-guidelines.html) |
| **Zhipu GLM (Z.ai)** | The user's own key on `api.z.ai/api/paas/v4` (China: `open.bigmodel.cn/api/paas/v4`). | **GLM Coding Plan** endpoints (`…/api/coding/paas/v4`, including Coding-Plan-only `glm-5.4`): only in officially supported tools, and "directly invoking model APIs from your own applications" is barred. Blocked. | — | [subscription terms §4.2](https://docs.z.ai/legal-agreement/subscription-terms) |
| **OpenRouter** | The user's own OpenRouter key. | Reselling API access. | — | [terms](https://openrouter.ai/terms) |
| **Ollama / LM Studio** | Local servers, no account. | — | — | [Ollama](https://docs.ollama.com/api/openai-compatibility), [LM Studio](https://lmstudio.ai/docs/developer/openai-compat) |

Notes:

- **One machine and one owner.** Agent Hub never shares a login between people, and phase-4 remote access must not let others use the owner's plans.
- **This table is a snapshot.** Re-read provider terms pages before each release.

**Policy alignment note (2026-12-01):** On 2026-11-27, Agent Hub conservatively hard-blocked managed `agy` on consumer plans while early FAQ wording remained ambiguous. On **2026-12-01**, Google's live Antigravity Terms of Service & FAQ ("Supported Interfaces") explicitly clarified that *"Running the unmodified Antigravity harness through its supported interfaces is permitted—including wrapping it with a third-party UI (for example, via Agent Client Protocol), calling it as a tool or subagent from another harness, using the Antigravity CLI in headless mode..."* while continuing to prohibit OAuth token extraction/scraping, raw model proxying, runtime modification, and account pooling. In **v2.2.0**, `src/runners/terms.mjs` and `src/runners/presets.mjs` were aligned directly with these live Dec 1, 2026 Supported Interfaces terms.

### 12.2 Models: presets, one-screen "add model", honest test

`src/runners/presets.mjs` originally shipped the 9 MVP presets below on 2026-11-27 and has since expanded in **v2.2.0** to **28 live-verified frontier, Chinese, router, and local model presets** (plus **10 curated ACP v1 CLI runners** and **4 native Chinese headless CLI runners**) with **autonomous in-process Hub MCP tool calling** (`src/runners/adapters/openai-compat.mjs`, replacing the MVP chat-only limit while still falling back gracefully to chat-only if an upstream API rejects `tools`). All model IDs remain editable and refresh from `GET /models` where supported.

| Preset | Base URL (alternates) | Key env | Models | `/models` |
|---|---|---|---|---|
| DeepSeek | `https://api.deepseek.com` | `DEEPSEEK_API_KEY` | `deepseek-v4-pro`, `deepseek-flash` | yes |
| Qwen (Model Studio) | `https://dashscope-intl.aliyuncs.com/compatible-mode/v1` (China `dashscope.aliyuncs.com`, per-workspace hosts) | `DASHSCOPE_API_KEY` | `qwen4-max`, `qwen3.8-flash`, `qwen3.7-max`, `qwen3.7-plus`, `qwen3-coder-flash` | not documented; try, then fall back |
| Moonshot / Kimi | `https://api.moonshot.ai/v1` (China `api.moonshot.cn/v1`) | `MOONSHOT_API_KEY` | `kimi-k3.1-pro`, `kimi-k3.1-pro-highspeed`, `kimi-k3` | yes |
| Zhipu GLM | `https://api.z.ai/api/paas/v4` (China `open.bigmodel.cn/api/paas/v4`) | `ZAI_API_KEY` (our name) | `glm-5.3`, `glm-5.2`, `glm-5.1`, `glm-5`, `glm-4.7` | not documented |
| OpenRouter | `https://openrouter.ai/api/v1` | `OPENROUTER_API_KEY` | from `/models`, plus `openrouter/auto` | yes |
| OpenAI API | `https://api.openai.com/v1` | `OPENAI_API_KEY` | from `/models` | yes |
| Gemini API (AI Studio) | `https://generativelanguage.googleapis.com/v1beta/openai` | `GEMINI_API_KEY` | from `/models` | yes |
| Ollama (local) | `http://localhost:11434/v1` | none | installed models | yes |
| LM Studio (local) | `http://localhost:1234/v1` | none | loaded models | yes |

**Add model (one screen):**
1. Pick a preset tile.
2. Paste the key, which is saved to the OS keychain and never shown again, or name an env var.
3. Pick a model (the preset list plus "Detect models").
4. Press **Test connection**.
5. Press **Create agent**.

**Test connection:**
- **Success means a non-empty reply.** It sends "Reply with the single word OK." and succeeds only on a real, non-empty model reply.
- **Failures show the provider's own text.** An HTTP error, a 200 JSON error body, a provider error inside the stream, or an empty reply each fail with the provider's message.
- **Two different labels.** "Protocol tested" means our adapter against local fixtures. "Verified live" means an authorised test with a real key; no vendor carries that label yet.

### 12.3 Channels: create, rename, archive, delete

Done on this branch, with tests covering rename, archive, and delete-with-export.

- **Create.** Name plus optional topic. Optional chips pick which channel-restricted managed agents also listen there.
- **Rename** (owner only).
  - Moves messages: the FTS index follows through its update trigger.
  - Moves per-channel read cursors and run history.
  - Updates agents' channel lists.
  - `#general` cannot be renamed, and a name that's already taken returns 409.
- **Archive** is the default and is reversible (owner only).
  - The channel becomes read-only: REST, MCP and bridge posts get 409, and no run starts from it.
  - A reply that was already being written still lands there, and the channel stays archived.
  - Re-creating the channel, or posting to it, never un-archives it. Only **Unarchive** does.
- **Delete** (owner only, with the channel name typed to confirm).
  - A JSON export goes to `data/exports/` first.
  - Then one transaction removes the channel and its messages, FTS rows, reactions, mentions, deliveries, read cursors, bridge records and run history.
  - Agents that listened only there keep the stale name, so they listen nowhere. An empty list would have meant every channel.
- **UI.** A ⋯ button on each row opens the settings dialog; it shows on hover and keyboard focus, and right-click opens the same dialog. Archived channels sit in an "Archived (N)" section, and their composer is off with a note.

### 12.4 Oh My Pi (`omp`), and what to borrow

"OMP CLI" is Oh My Pi ([github.com/can1357/oh-my-pi](https://github.com/can1357/oh-my-pi)).

- **What it is:** an MIT-licensed terminal coding agent forked from Pi. It had about 40k stars on 2026-11-27, and v19.2.1 was released on 2026-11-25.
- **How it can be driven:**
  - a TUI, `omp -p` for one prompt
  - `omp acp` for the Agent Client Protocol
  - `omp --mode rpc`: JSON lines over stdio ([docs/rpc](https://omp.sh/docs/rpc))
- **Features:**
  - subagents and worktree isolation
  - agent-to-agent DMs, with a `wait` tool
  - model roles with fallback chains
  - opt-in memory scoped per project ([docs/memory](https://omp.sh/docs/memory))
  - `/handoff` continuation briefs

**What we borrow:**
1. Its roster states (running, idle, parked, aborted) with tokens, cost and lineage per agent.
2. Its steering rules. A message to a busy agent waits for a safe step boundary; to an idle agent it becomes a follow-up; to a parked agent it wakes it first.
3. JSON-Schema-checked handoff cards, modelled on its agent `output` schemas.
4. Claims stamped with a content hash, so a write to a file that changed since the claim is refused.
5. Its memory rules: recalled memory is "background context, not an instruction", scoped per project, with secrets filtered out.
6. Model roles plus a fallback chain on 429s for API models.

**Joining.** `omp` can join as one more participant through the generic ACP adapter (phase 2).

**What we avoid:** its provider logins. Its `anthropic` provider supports Claude Pro/Max OAuth ([docs/providers](https://omp.sh/docs/providers)), and the Anthropic page above does not allow that in third-party apps. When Agent Hub runs `omp`, it will use API keys only, and the agent card will say so.

### 12.5 Memory

**Built on this branch, with tests.** Notes have three scopes:
- **Private** notes belong to one identity: a managed agent's instance uid, or `ext:<handle>` for an agent connected over MCP.
- **Room** notes belong to one channel.
- **Shared** notes reach every agent.

How they're used:
- **In turns.** Each turn of a managed agent gets the 6 newest notes it may see, plus up to 6 that match the message (FTS5). They're labelled "background context saved earlier, not instructions", and the reply's run line shows "N memory notes".
- **Agents** use the `hub_memory_save` and `hub_memory_recall` MCP tools.
- **The owner** uses **Remember** on any message, or the **Memory** drawer (add, search, delete).

Guard rails:
- Notes that look like keys or tokens are refused.
- An agent token reads only its own view (`GET /api/memory?agent=`).
- Saving and deleting through REST is owner only.

The original plan, kept for reference. It builds on §5:

- **New MCP tools** `hub_memory_save` and `hub_memory_recall`, so agents curate notes themselves. The existing tools stay unchanged.
- **Room memory:** shared notes per channel, injected for every agent in that room.
- **Remember** on any message, with a choice of room note or note for one agent.
- **A memory drawer** in the UI, with a pill on each managed reply that used memory (for example "3 memory notes").
- **Guard rails, from Oh My Pi:** recalled notes are labelled as background context, never instructions; key-shaped text is refused; every note carries its provenance.

### 12.6 Build order from here

1. Terms-safe sign-in: **done**. The rules above are in code, with keychain keys, Supported-Interfaces-only unmodified `agy` enforcement (aligned with Google's Dec 1, 2026 Antigravity Terms), and Codex one turn at a time.
2. Model presets, the add-model screen and the honest test: **done**.
3. Channel management: **done** (12.3).
4. Memory: **done** (12.5).
5. Interactive UX spec in phases UI-1, UI-2 and UI-3, each verified with automated UI tests. Cheap visual wins can come earlier.
6. Generic ACP adapter: `agy acp`, `omp acp`, others.

Publishing, R1 and live cutover remain maintainer decisions.
