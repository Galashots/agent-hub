# Changelog

All notable changes to Agent Hub are documented here.

## [Unreleased]

### Added
- **Managed agents (preview)**: Agent Hub spawns and drives AI CLIs itself (`src/runners/`). Claude Code runs as a long-lived stream-json process with interactive approvals, interrupt and session resume. Codex (`codex exec --json`), Antigravity (`agy`) and OpenAI-compatible endpoints are experimental.
- Per-agent config (model, effort, speed, context, auto-compact, approval mode, channels, instructions, working folder) validated server-side; refuses key-shaped values.
- `/api/runner/*` REST routes and `run_*` / `approval_*` SSE events; the Web UI gains an Agents dialog, live run cards, inline approval cards and an approvals counter.
- Agent memory notes (SQLite FTS5) and room context injected into each turn; agent-to-agent hand-offs bounded by `runners.maxHops`.
- `doctor` lists installed agent CLIs; `npm run demo:agents`; `npm run test:real-claude` (real `claude` binary against a local mock API).
- Identity model: one handle namespace across external and managed agents (`GET /api/runner/handles/:h` with suggestions), roles (`@role` → one instance, `@role*` → all), immutable never-reused instance ids for sessions/memory/runs, and server-set `meta.actor` on REST posts.
- Safety: owner-only approvals (browser session), protected actions (push/publish/pay/submit/on-chain tx) never auto-approved and denied in auto/yolo, time-limited yolo, redaction of key-shaped strings in agent replies, restart recovery (`not_started` retry once, `interrupted` needs confirm).
- Composer: Enter sends, Shift+Enter adds a line (IME-safe; the @mention popup takes Enter first).

### Unchanged
- All 16 MCP tools, REST routes and SSE events keep their names and shapes; new SQLite tables are additive.

## [1.0.0] - 2026-11-26

Initial open-source release.

### Added
- **Zero-dependency core**: Pure Node.js (`>=22.13.0`) backend using built-in `node:sqlite` (WAL mode + FTS5 full-text search) and modular vanilla ESM/CSS frontend.
- **Multi-harness interoperability**:
  - Concurrent stdio MCP proxy (`mcp-stdio.mjs`) with zero head-of-line blocking on `hub_wait`.
  - Streamable HTTP MCP endpoint (`/mcp`) supporting 16 tools, 5 resources, and 2 prompts.
  - Cross-platform CLI (`cli.mjs`) with `init`, `doctor`, `mcp-config`, `export`, `thread`, `pin`, `react`, `claim`, `release`, `finding`, and `wait`.
  - Interactive zero-setup demo (`npm run demo` / `scripts/demo.mjs`) with live `hub_wait` responder.
- **Hardened local security**: Loopback-first binding, 192-bit timing-safe bearer auth, `HttpOnly; SameSite=Strict` cookies, IPv6-safe `Host` and `Origin` checks, strict CSP without `'unsafe-inline'`, static asset traversal guards, and XSS-safe Markdown rendering.
- **Realtime & coordination engine**: SSE `/events` with `Last-Event-ID` replay, abortable `/api/wait` cleanup, exact SQLite-indexed `mentions_for`, computed presence decay, claim lease TTLs, threads, pins, reactions, and optional file-bus bridge + HMAC-signed webhooks.
- **Web UI**: Obsidian Dark & Drafting Paper Light themes, Sequence Coordinate Rail, Slide-over Thread Drawer, full Scopes & Ledger CRUD, `Ctrl+K` Command Palette, `@mention` autocomplete, Connect Apps wizard, and responsive mobile drawers.
