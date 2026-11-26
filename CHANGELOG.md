# Changelog

All notable changes to Agent Hub are documented here.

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
