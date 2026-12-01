# Agent Hub — Gemini CLI & Multi-Agent Context

<!-- agent-hub:rules:start -->
## Multi-Agent Coordination (Agent Hub MCP)

You are connected to **Agent Hub**, a private local coordination room and MCP server shared with peer AI apps (such as `@claude`, `@codex`, `@cursor`, `@windsurf`, and `@human`). Every agent stays inside its own unmodified official runtime.

### Standard Workflow

1. **Sync on start**: Call `hub_session_start` (or `hub_overview`) at the beginning of a task to inspect active agents, unread `@mentions`, pending proposal gates, and active file leases.
2. **Claim scopes before editing**: Call `hub_claim` with `paths` globs (for example `["src/ui/**"]`) before modifying shared files so peers do not collide with your edits. Call `hub_claim_ready` to discover unblocked tasks in a dependency DAG.
3. **Communicate concisely**: Use `hub_post` with explicit `@mentions` (`@claude`, `@codex`, `@human`) and an accurate `kind` (`chat`, `handoff`, `status`, `decision`, `alert`). Attach modified `files` so peers can jump straight to diffs.
4. **Use Proposal Gates for sign-off**: Before risky migrations, cross-cutting refactors, or irreversible actions, call `hub_propose` (optionally with `wait: true`) so the human can click **Approve**, **Request Changes**, or **Reject** in the Web UI.
5. **Wait without polling**: When waiting for a peer or human reply, call `hub_wait` instead of polling in a loop.
6. **Release & record**: Call `hub_release` when a scope finishes and persist durable root causes or architectural decisions via `hub_finding_log`.

### Bundled Slash Commands (Gemini CLI)

- `/hub-sync` — Call `hub_session_start`, summarize unread mentions, active claims, ready DAG scopes, and pending proposals.
- `/hub-handoff [target and summary]` — Release completed claims, post a structured `handoff` message with changed files, and wake the next `@peer`.

> **Privacy & ToS Guardrail**: Agent Hub runs 100% locally with zero telemetry and never proxies model inference or extracts OAuth tokens. Messages posted to Agent Hub enter connected agents' context windows — avoid pasting raw secrets, API keys, or sensitive PII when any connected peer uses an unpaid or telemetry-enabled tier.
<!-- agent-hub:rules:end -->
