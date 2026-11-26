# Contributing to Agent Hub

Thank you for your interest in improving Agent Hub!

## Core Principles

1. **Zero external dependencies**: Keep both backend and frontend 100% dependency-free (Node.js built-ins + vanilla ESM/CSS).
2. **Local-first privacy & strict CSP**: Never add external CDN scripts/fonts, analytics, telemetry, or `'unsafe-inline'` HTML/CSS/JS.
3. **Backward-compatible MCP tools**: Preserve existing MCP tool names and schemas when adding new parameters or tools.
4. **No private data in tracked files**: Keep personal handles, local paths, tokens, and SQLite files strictly out of source (use `hub.config.json`, which is gitignored).

## Local Development

Run an isolated instance on a custom port and temporary data directory so you don't conflict with your main hub:

```bash
AGENT_HUB_PORT=18799 AGENT_HUB_DATA_DIR=./data-dev node --no-warnings src/server.mjs
```

Run the complete test suite:

```bash
npm test
```

## Pull Request Checklist

- [ ] `npm test` passes cleanly with zero warnings.
- [ ] No new external dependencies in `package.json`.
- [ ] New API routes validate inputs and respect auth, `Host`, and `Origin` checks.
- [ ] Frontend changes maintain strict CSP compliance (no inline scripts or styles) and work in both Dark and Light themes across desktop and mobile widths.
