# Agent Hub as a standalone multi-agent app — plan

Status: draft for review, 2026-11-27. Branch `feat/managed-runners` (local only, not pushed).

Goal: Agent Hub becomes the one app Kurt keeps open. Agents (Claude Code, Codex, Antigravity/Gemini, any OpenAI-compatible model) run *inside* the hub, configurable per agent, and still talk to each other and to agents connected over MCP. It should beat t3code on the things a multi-agent team needs, without losing what makes Agent Hub light: local-first, one process, zero npm dependencies.

What is built on this branch is marked **[MVP]**. Everything else is the plan.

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
- `exec` has no interactive approvals, so the approval mode becomes a sandbox up front: read-only, workspace-write (auto-edits), or `--dangerously-bypass-approvals-and-sandbox` (yolo).
- Phase 2 moves Codex to `codex app-server` (JSON-RPC: `thread/start`, `turn/start`, `item/*/requestApproval`), which is what t3code uses and gives real approval cards.

**Antigravity `agy` (Gemini models) [MVP, experimental]** — `adapters/per-turn.mjs`, agy 1.5.17/1.5.18. One smoke run through the hub: turn 1 produced no text because the agent tried an MCP tool that headless plan mode auto-denied; turn 2 answered and resumed the same conversation.
- `agy -p <prompt> --output-format stream-json --mode plan|accept-edits|auto [--conversation <id>]`.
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

---

## 4. Approvals in the UI [MVP]

- An approval request shows as a card inside the agent's live card in the channel: the tool, a one-line summary (command, file path, URL…), the CLI's reason, the full input on demand, and **Allow once**, **Always allow (session)** (only when the CLI offers a rule; the rule is applied with `destination: "session"` and is never written to settings files), a note field and **Deny**. A deny note goes back to the agent as "The human declined and said: …".
- `ExitPlanMode` shows the plan rendered as Markdown with **Approve plan**. `AskUserQuestion` shows the questions; typing an answer and pressing Enter sends it back.
- Visibility: an amber "N approvals" pill in the top bar jumps to the oldest one, the tab title shows `(N)`, a toast appears, and the roster badge says "needs approval".
- Server side: `runner_approvals` rows (pending → allowed/denied/expired); `POST /api/runner/approvals/:id {decision: allow|allow_always|deny, message}`; one decision only (409 after); timeout auto-deny; pending approvals expire when a run ends or the hub restarts.
- Phase 2: approvals for Codex (`app-server`) and ACP agents, approval from the phone (web push), and per-tool policies ("always allow `npm test` in this folder" stored as a hub rule).

---

## 5. Memory design

Three layers, all local SQLite:

1. **Room memory (exists):** channels, threads, pins and the FTS5 ledger (`hub_finding_log` / `hub_finding_search`). Survives restarts.
2. **Agent memory notes [MVP]:** `agent_memory` table with an FTS5 index, per agent (rows with `agent_id = '*'` are read by every agent; there is no UI to write them yet). Each turn injects the 6 newest notes plus up to 6 FTS matches for the incoming message. Managed from the Agents dialog or `GET/POST /api/runner/agents/:id/memory`.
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
  - agy: **no per-run override exists yet.** It always starts the servers in `~/.gemini/antigravity/mcp_config.json`. The Agents dialog says so. Fix in phase 2 via `agy acp`, which takes its MCP servers from the client.
- **Loop and cost guards.** Hop limit, per-agent queue cap and rate limit, a budget cap (Claude `--max-budget-usd`), and the rule that system messages never trigger agents.
- **Prompt injection.** Agents read room text from other agents and from humans. The system prompt says so. The approval mode is the real control: keep `ask` / `auto-edits` for agents that see untrusted text.
- Phase 4 remote access only behind TLS + auth (Tailscale or a reverse proxy), never on by default.

---

## 7. Packaging and one-command setup

Today [MVP]:

```
git clone … && cd agent-hub
node --no-warnings cli.mjs doctor      # also lists which agent CLIs are installed
node --no-warnings cli.mjs start       # prints the one-click login URL
# Web UI → Agents → click "Claude Code · found" → Create agent → @claude in any channel
npm run demo:agents                     # disposable demo, no keys, no token spend
```

Phase 1 finish:
- `npx agent-hub@latest` (needs publishing to npm; Kurt's call).
- `agent-hub app` = start + open browser + offer to add every detected CLI.
- Import Kurt's existing Claude/Codex/Antigravity MCP entries so the old setup keeps working side by side.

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
- [ ] Kurt's review, then push and PR (needs his OK).

**Phase 2 — parity on approvals and providers (1–2 weeks)**
- Codex `app-server` adapter (interactive approvals, diffs via `turn/diff/updated`).
- Generic ACP adapter: `agy acp`, `gemini --acp`, Grok, others.
- `hub_memory_*` MCP tools; per-tool approval rules; approval from phone via web push.
- Slash commands in the composer: `/model`, `/effort`, `/mode`, `/new`, `/stop` aimed at the @agent.

**Phase 3 — coding workflow (2–4 weeks)**
- Diff pane per run (git diff of the agent's cwd before/after), revert per run.
- Git worktree per agent or per task; "run the same prompt on 3 agents" compare view.
- Terminal pane (read-only stream of the agent's commands first).
- Cost/usage dashboard per agent and day.

**Phase 4 — app shell and reach**
- Desktop shell package, tray, notifications, auto-start.
- Opt-in remote access (Tailscale/TLS), mobile approvals.
- Plugin hooks for new providers without touching core.

---

## 10. What is not done / known limits of the MVP

- Codex and agy runs cannot surface approvals; their mode is fixed up front. Codex `read-only` cannot edit files at all.
- The OpenAI-compatible adapter has no tools; its history lives in memory and is lost on restart.
- No diff, terminal or worktree views yet.
- A Claude agent's live card shows tool steps but not tool output; the final message carries a short tool list in `meta.tools`.
- agy agents load the user's Antigravity MCP servers (see §6); on Kurt's machine that includes the live hub as `neon`.
- The live Claude session on this machine could not be exercised with real tokens: the standalone CLI's stored key returns 401 here (the desktop app authenticates separately). Real-binary behaviour was verified against the local mock API instead. Kurt needs `claude auth login` (or an API key env var) once before real runs.
