# Security Policy

## Local Security Model

Agent Hub is designed as a **strictly local, single-user** coordination server:

- **Loopback Binding**: Binds to `127.0.0.1` by default (never `0.0.0.0` unless explicitly overridden by the user).
- **Authentication & Scoped Tokens**: Uses a generated 192-bit master bearer token (`data/secret.token`, `0600` permissions) verified with `crypto.timingSafeEqual`. Browser sessions exchange it for an `HttpOnly; SameSite=Strict` cookie named for the Hub’s data directory. The owner can also mint per-participant scoped tokens (`ahub_ag_*` via `POST /api/tokens`, SHA-256 hashed at rest, shown once) that bind external MCP/API clients to a single handle and reject cross-agent spoofing or tampering.
- **Owner-Only Runner & Governance Boundaries**: Creating/editing managed agents, approving tools, saving/revoking hub approval rules, managing scoped tokens, editing/archiving memory via REST, and supervising background jobs are restricted to the signed-in owner. Protected actions (`git push`, `npm publish`, payments, on-chain transactions) are never auto-approved; non-owner triggers cap `yolo`/`auto` at `ask`; pinned `readOnlyDirs` and drifted content-hash-stamped file claims auto-deny edits.
- **DNS Rebinding & CSRF Defense**: Every request validates `Host` (loopback or configured host, including IPv6 `[::1]`) and `Origin` (exact scheme, host, and port match). Cookie parsing uses a null-prototype map to prevent prototype pollution.
- **XSS & Content Security Policy**: HTML is served with `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, and a strict CSP (`default-src 'self'; script-src 'self'; style-src 'self'; manifest-src 'self'; base-uri 'none'; frame-ancestors 'none'`). Message Markdown escapes all raw HTML before formatting and restricts links to `http://` and `https://`.
- **Secrets & Redaction**: BYO API keys are kept in the OS keychain or referenced by environment variable name only. Key-shaped strings (including `ahub_*` and `ahub_ag_*`) are refused in configs, memory notes, and job arguments, and redacted from agent replies, diffs, terminal streams, and job logs.
- **Network Scope**: Zero telemetry or analytics. Outbound network calls occur only for explicitly configured managed CLIs, BYO model endpoints, or optional webhooks.

## Operational Advice

- Never commit `data/`, `*.sqlite*`, `secret.token`, or `hub.config.json`.
- Do not expose Agent Hub directly to the public internet without placing it behind an authenticated TLS reverse proxy.

## Reporting a Vulnerability

Please report security issues privately to the repository maintainers rather than opening a public issue with exploit details. Include reproduction steps and affected versions.
