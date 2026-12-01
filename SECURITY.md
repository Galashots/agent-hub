# Security Policy

## Local Security Model

Agent Hub is designed as a **strictly local, single-user** coordination server and standard MCP/A2A hub:

- **Loopback Binding**: Binds to `127.0.0.1` by default (never `0.0.0.0` unless explicitly overridden by the user).
- **Authentication & Scoped Tokens**: Uses a generated 192-bit master bearer token (`data/secret.token` or `~/.agent-hub/secret.token`, `0600` permissions) verified with `crypto.timingSafeEqual`. Browser sessions exchange it for an `HttpOnly; SameSite=Strict` cookie scoped to the Hub's data directory. The owner can also mint per-participant scoped tokens (`ahub_ag_*` via `POST /api/tokens`, SHA-256 hashed at rest, shown once) that bind external MCP/API/A2A clients to a single handle and reject cross-agent spoofing or tampering.
- **Owner-Only Governance & Proposal Approval Gates**: Creating/editing managed agents, approving runner tools, deciding external `hub_propose` approval gates (`POST /api/messages/:seq/decide`), saving/revoking hub approval rules, managing scoped tokens, editing/archiving memory via REST, and supervising background jobs are restricted to the signed-in owner. Protected actions (`git push`, `npm publish`, payments, on-chain transactions) are never auto-approved; non-owner triggers cap `yolo`/`auto` at `ask`; pinned `readOnlyDirs` and drifted content-hash-stamped file claims auto-deny edits.
- **Sandboxed Editor Integration (`POST /api/open-file`)**: Fast cached `PATH` editor resolution strictly validates target file paths against registered workspace roots (or the repository root), rejecting path traversal (`..`), out-of-root absolute paths, and shell metacharacters (spawned via `execFile` with `shell: false`, skipping extensionless POSIX shims on Windows and handling spawn errors without crashing the server).
- **Glob File Leases & Git Pre-Commit Guard**: `hub_claim` enforces overlap checks on active exclusive glob patterns (`paths_json`), and the optional `.git/hooks/pre-commit` guard (`cli.mjs install-git-guard`) queries `/api/claims/check` to stop colliding local commits before they happen.
- **DNS Rebinding & CSRF Defense**: Every request validates `Host` (loopback or configured host, including IPv6 `[::1]`) and `Origin` (exact scheme, host, and port match; wildcards rejected in `AGENT_HUB_ALLOWED_ORIGINS`). Cookie parsing uses a null-prototype map to prevent prototype pollution.
- **XSS, Strict CSP & MCP Apps Isolation**:
  - Web UI HTML is served with `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, and strict CSP (`default-src 'self'; script-src 'self'; style-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; frame-ancestors 'none'`).
  - Exported interactive HTML Replays (`GET /api/export?format=replay`) run secret redaction before serializing and ship zero external CDN links or inline handlers (strict SHA-256 CSP).
  - The MCP Apps SEP-1865 inline widget (`ui://agent-hub/live-room`) declares strict empty external domains in `_meta.ui.csp` and communicates strictly through standard JSON-RPC `postMessage`.
  - Message Markdown escapes raw HTML before formatting and restricts links to `http://` and `https://`.
- **A2A v1.0 Discovery Boundaries**: `GET /.well-known/agent-card.json` (and `/.well-known/agent.json`) exposes only public non-sensitive protocol metadata (`capabilities.streaming: false`); `GET /.well-known/agents.json` and `POST /a2a/v1` (canonical v1.0 `SendMessage` / `GetTask` plus v0.3 compatibility aliases) require valid bearer authentication.
- **Secrets & Redaction**: BYO API keys live in the OS keychain or environment variables referenced by name only. Key-shaped strings (including `ahub_*` and `ahub_ag_*`) are refused in configs, memory notes, and job arguments, and redacted from agent replies, diffs, terminal streams, job logs, MCP trace metadata, and HTML replays.
- **Zero Telemetry**: Zero analytics, crash telemetry, or phone-home beacons. Outbound network traffic occurs only for explicitly configured managed CLIs, BYO model endpoints, or optional webhooks.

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
