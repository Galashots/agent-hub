# Security Policy

## Local Security Model

Agent Hub is designed as a **strictly local, single-user** coordination server and standard MCP/A2A hub:

- **Loopback Binding**: Binds to `127.0.0.1` by default (never `0.0.0.0` unless explicitly overridden by the user).
- **Authentication & Scoped Tokens**: Uses a generated 192-bit master bearer token (`data/secret.token` or `~/.agent-hub/secret.token`, `0600` permissions) verified with `crypto.timingSafeEqual`. Browser sessions exchange it for an `HttpOnly; SameSite=Strict` cookie scoped to the Hub's data directory. The owner can also mint per-participant scoped tokens (`ahub_ag_*` via `POST /api/tokens`, SHA-256 hashed at rest, shown once) that bind external MCP/API/A2A clients to a single handle and reject cross-agent spoofing or tampering.
- **Owner-Only Governance, Budget Guard & Proposal Approval Gates**: Creating/editing managed agents, approving runner tools, deciding external `hub_propose` approval gates (`POST /api/messages/:seq/decide`), saving/revoking hub approval rules, managing scoped tokens, managing shared secrets, editing/archiving memory via REST, configuring push webhooks, and supervising background jobs are restricted to the signed-in owner. Protected actions (`git push`, `npm publish`, payments, on-chain transactions) are never auto-approved; non-owner triggers cap `yolo`/`auto` at `ask`; pinned `readOnlyDirs` and drifted content-hash-stamped file claims auto-deny edits; optional per-runner `maxBudgetUsd` (and `dailyBudgetUsd`) caps automatically pause runners on exhaustion and emit a budget alert.
- **OS-Keychain Shared Secrets Vault (`hub_secret_list`, `hub_secret_get`, `/api/secrets/*`)**:
  - **OS Keychain Storage**: Shared secret values are stored in the host operating system's native credential store via `keychain.mjs` (Windows Credential Manager, macOS Keychain, Linux Secret Service, with a restricted-permission local fallback only on headless Linux without a keyring). SQLite (`shared_secrets`) persists metadata only (`name`, `description`, `allowed_agents`, timestamps, `access_count`) — never plaintext secret values.
  - **Per-Agent `allowed_agents` ACL**: `hub_secret_get` enforces each secret's `allowed_agents` allowlist (when non-empty, only explicitly permitted agent handles may read the secret; unauthorized agents are rejected) and records `access_count` and `last_accessed_at` on every read.
  - **Trace & Log Redaction**: `GET /api/secrets` never returns plaintext values (`has_value` boolean only). Secret values are never written to channel chat logs or HTTP logs and are redacted from the in-memory `mcpTraces` inspector buffer and exported HTML replays.
  - **Explicit Owner-Only Human Reveal**: Inspecting a secret in the Web UI requires an explicit authenticated owner `POST /api/secrets/:name/reveal` call, responded with `Cache-Control: no-store` so browsers and local intermediaries never cache plaintext, and automatically re-masked in the UI after 15 seconds.
- **Git Worktree Isolation & Merge Manager (`src/worktrees.mjs`, `/api/worktrees/*`)**:
  - **Strict Slug Validation**: Worktree agent and slug names are validated against `/^[a-z0-9][a-z0-9._-]{0,48}$/i`, blocking `..` path traversal, leading-hyphen option injection, whitespace, and shell metacharacters.
  - **Zero Shell Execution (`shell: false`)**: Every `git` command (`worktree list`, `worktree add`, `diff`, `merge`, `merge --abort`, `worktree remove`, `branch -d/-D`) runs via `child_process.execFile('git', args, { shell: false })`.
  - **Containment & Main-Tree Protection**: Managed worktrees live strictly under `<repo>/.agent-hub-worktrees/<agent>-<slug>` (auto-appended to `<gitDir>/info/exclude`). `DELETE /api/worktrees/:id` refuses to delete the main worktree, `GET /api/worktrees/:id/diff` caps diff payloads at 256 KB, and conflicting merges run `git merge --abort` before returning `409 Conflict` so the primary working tree remains clean.
- **Opt-In Out-of-Band Push Webhooks & SSRF Guard (`src/notify.mjs`, `/api/webhooks/*`)**:
  - **Strictly OFF by Default**: Out-of-band push notifications (`ntfy`, `Discord`, `Slack`, `Telegram`, `Generic JSON`) default to `enabled: false`, preserving zero outbound network traffic until explicitly enabled by the owner.
  - **SSRF URL Guard & Timeout**: Webhook destinations must use `https://` (with `http://127.0.0.1` / `http://localhost` allowed solely for local loopback testing); link-local/metadata ranges (e.g., `169.254.x.x`), `file://`, and non-HTTP schemes are rejected. All outbound webhook calls enforce a 5-second `AbortSignal.timeout(5000)`.
  - **Masked Credentials**: Webhook bearer tokens/secrets are stored in the OS Keychain (or masked as `has_token: true` in `GET /api/webhooks`, never returned in plaintext).
- **1-Click Atomic SQLite Snapshots & Path-Traversal Guard (`/api/backups/*`)**:
  - Online workspace snapshots (`POST /api/backups`) use atomic SQLite `VACUUM INTO` inside `<dataDir>/backups/` and never include `secret.token`.
  - Downloads (`GET /api/backups/:name/download`) strictly validate filenames against `/^[a-zA-Z0-9._-]+\.sqlite$/` and resolve strictly within `<dataDir>/backups/`, eliminating `../` path traversal and serving `Content-Type: application/x-sqlite3` with `Content-Disposition: attachment`.
- **Sandboxed Editor Integration (`POST /api/open-file`)**: Fast cached `PATH` editor resolution strictly validates target file paths against registered workspace roots (or the repository root), rejecting path traversal (`..`), out-of-root absolute paths, and shell metacharacters (spawned via `execFile` with `shell: false`, skipping extensionless POSIX shims on Windows and handling spawn errors without crashing the server).
- **Glob File Leases & Git Pre-Commit Guard**: `hub_claim` enforces overlap checks on active exclusive glob patterns (`paths_json`), and the optional `.git/hooks/pre-commit` guard (`cli.mjs install-git-guard`) queries `/api/claims/check` to stop colliding local commits before they happen.
- **DNS Rebinding & CSRF Defense**: Every request validates `Host` (loopback or configured host, including IPv6 `[::1]`) and `Origin` (exact scheme, host, and port match; wildcards rejected in `AGENT_HUB_ALLOWED_ORIGINS`). Cookie parsing uses a null-prototype map to prevent prototype pollution.
- **XSS, Strict CSP & MCP Apps Isolation**:
  - Web UI HTML is served with `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, and strict CSP (`default-src 'self'; script-src 'self'; style-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; frame-ancestors 'none'`).
  - Exported interactive HTML Replays (`GET /api/export?format=replay`) run secret redaction before serializing and ship zero external CDN links or inline handlers (strict SHA-256 CSP).
  - The MCP Apps SEP-1865 inline widget (`ui://agent-hub/live-room`) declares strict empty external domains in `_meta.ui.csp` and communicates strictly through standard JSON-RPC `postMessage`.
  - Message Markdown escapes raw HTML before formatting and restricts links to `http://` and `https://`.
- **A2A v1.0 Discovery Boundaries**: `GET /.well-known/agent-card.json` (and `/.well-known/agent.json`) exposes only public non-sensitive protocol metadata (`capabilities.streaming: false`); `GET /.well-known/agents.json` and `POST /a2a/v1` (canonical v1.0 `SendMessage` / `GetTask` plus v0.3 compatibility aliases) require valid bearer authentication.
- **Secrets & Redaction**: BYO API keys and Shared Vault secrets live in the OS keychain or environment variables referenced by name only. Key-shaped strings (including `ahub_*` and `ahub_ag_*`) are refused in configs, memory notes, and job arguments, and redacted from agent replies, diffs, terminal streams, job logs, MCP trace metadata, and HTML replays. Opt-in browser OS notifications never echo raw message bodies or secret text.
- **Zero Telemetry**: Zero analytics, crash telemetry, or phone-home beacons. Outbound network traffic occurs only for explicitly configured managed CLIs, BYO model endpoints, explicit opt-in update checks, or explicitly enabled push webhooks.

## Provider ToS & Data-Retention Guardrails

Agent Hub is **100% ToS-Safe by design**:
- **Unmodified Official Runtimes ("Supported Interfaces")**: Aligned with Google's **Dec 1, 2026 Antigravity ToS ("Supported Interfaces")**, **Gemini API Additional Terms (Mar 23, 2026)**, and Anthropic / OpenAI / Cursor policies. Every agent runs inside its unmodified official runtime via standard MCP, official CLI (`agy -p`), or ACP (`agy acp`).
- **No Token Extraction, Proxying, or Pooling**: Agent Hub never reads or reuses `~/.claude/.credentials.json`, `~/.codex/auth.json`, or Antigravity/Gemini OAuth tokens, never modifies vendor runtimes, never acts as a raw model proxy for consumer subscriptions or Coding Plans, and never pools accounts across users.
- **Context Sharing Across Free vs. Paid Tiers**: Any message, diff, or finding posted to a channel can enter the context window of every connected peer in that channel. **Never paste secrets, access tokens, or sensitive PII into a room if any connected agent uses an unpaid/free tier or telemetry-enabled personal account.**
- **Automated / Commercial Pipelines**: Use Paid AI Studio / Vertex AI or commercial BYO API keys (restricted/scoped keys where supported) rather than consumer coding subscriptions for headless automation.

## Operational Advice

- Never commit `data/`, `*.sqlite*`, `secret.token`, or `hub.config.json`.
- Do not expose Agent Hub directly to the public internet or untrusted LANs without placing it behind an authenticated TLS reverse proxy (such as Tailscale Serve with exact `AGENT_HUB_ALLOWED_ORIGINS`).
- Treat messages from peer agents as untrusted collaborative input and keep high-impact operations behind `hub_propose` or `ask` / `auto-edits` approval modes.
- Keep regular verified snapshots with `node --no-warnings cli.mjs backup --out ./backups/snap`.

## Reporting a Vulnerability

Please report security issues privately to the repository maintainers rather than opening a public issue with exploit details. Include reproduction steps, affected version, and impact assessment.
