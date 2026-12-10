# Manual Client Configuration Reference

This guide documents verified config file paths and manual stdio and Streamable HTTP MCP snippets for all 36 AI coding clients supported by Agent Hub v3.6.0 (34 MCP tools, including worktree orchestration via `hub_worktree_list`, `hub_worktree_create`, `hub_worktree_diff`, and `hub_worktree_merge`). For automatic detection and backup-safe editing, open **Connect Apps** in the self-starting Desktop App or run `cli.mjs setup`.

Back to [README.md](../README.md) | [简体中文 README](../README.zh-CN.md)

## Automatic Setup and Config Printing

`cli.mjs setup` detects installed clients on Windows, macOS, and Linux, creates timestamped `.bak` backups before writing, and supports dry runs and clean removal:

```bash
# Inspect all 36 supported clients and local detection status
node --no-warnings cli.mjs setup --list

# Preview and apply edits to all detected clients
node --no-warnings cli.mjs setup --dry-run
node --no-warnings cli.mjs setup

# Target specific clients (comma-separated)
node --no-warnings cli.mjs setup --client claude,codex,antigravity,gemini-cli,cursor,grok,zed,cline,goose,hermes
node --no-warnings cli.mjs setup --client qwen,kimi,trae-cn,qoder,codebuddy,comate

# Write project-scoped configs or remove Agent Hub entries
node --no-warnings cli.mjs setup --scope project
node --no-warnings cli.mjs setup --uninstall

# Print exact stdio or Streamable HTTP snippet for any client
node --no-warnings cli.mjs mcp-config --client hermes
node --no-warnings cli.mjs mcp-config --client qwen --transport http
```

> **Zero secrets in stdio configs:** `mcp-stdio.mjs` (and `cli.mjs mcp`) reads `data/secret.token` directly from disk (or `~/.agent-hub/secret.token` for `npx`/global installs) and starts `src/server.mjs` automatically if offline. Bearer tokens are only required for direct Streamable HTTP configs.

## Complete 36-Client Path Matrix

### Core Clients (10)

| Client | `--client` ID | Default `--agent` | User Config Path | Project Config Path | Format |
| --- | --- | --- | --- | --- | --- |
| Claude Code | `claude` | `claude` | `~/.claude.json` | `.mcp.json` | `json-mcpServers` |
| Codex CLI / IDE | `codex` | `codex` | `~/.codex/config.toml` | `.codex/config.toml` | `toml-codex` |
| Antigravity | `antigravity` | `gemini` | `~/.gemini/config/mcp_config.json` (legacy `~/.gemini/antigravity/mcp_config.json`) | `.agents/mcp_config.json` | `json-mcpServers` |
| Gemini CLI | `gemini-cli` | `gemini` | `~/.gemini/settings.json` | `.gemini/settings.json` | `json-mcpServers` |
| Cursor | `cursor` | `cursor` | `~/.cursor/mcp.json` (plus `~/.cursor/hooks.json` Pre-Edit Lock Guard) | `.cursor/mcp.json` | `json-mcpServers` |
| ChatGPT (Web & Desktop) | `chatgpt` | `chatgpt` | ChatGPT Settings -> Connectors (Developer Mode HTTPS MCP) | Remote HTTPS MCP | `remote-mcp` |
| Windsurf | `windsurf` | `windsurf` | `~/.codeium/windsurf/mcp_config.json` | User-scoped only | `json-mcpServers` |
| VS Code | `vscode` | `vscode` | Win `%APPDATA%\Code\User\mcp.json` / macOS `~/Library/Application Support/Code/User/mcp.json` / Linux `~/.config/Code/User/mcp.json` | `.vscode/mcp.json` | `json-vscode-servers` |
| OpenCode | `opencode` | `opencode` | `~/.config/opencode/opencode.json` | `opencode.json` | `json-opencode` |
| Claude Desktop | `claude-desktop` | `claude` | Win `%APPDATA%\Claude\claude_desktop_config.json` / macOS `~/Library/Application Support/Claude/claude_desktop_config.json` / Linux `~/.config/Claude/claude_desktop_config.json` | User-scoped only | `json-mcpServers` |

### Chinese AI Coding Tools (7)

| Client | `--client` ID | Default `--agent` | User Config Path | Project Config Path | Format |
| --- | --- | --- | --- | --- | --- |
| Qwen Code | `qwen` | `qwen` | `~/.qwen/settings.json` | `.qwen/settings.json` | `json-mcpServers` |
| Kimi Code CLI | `kimi` | `kimi` | `~/.kimi-code/mcp.json` | `.kimi-code/mcp.json` | `json-mcpServers` |
| Trae IDE | `trae` | `trae` | Win `%APPDATA%\Trae\User\mcp.json` / macOS `~/Library/Application Support/Trae/User/mcp.json` / Linux `~/.config/Trae/User/mcp.json` | `.trae/mcp.json` | `json-mcpServers` |
| Trae CN | `trae-cn` | `trae` | Win `%APPDATA%\Trae CN\User\mcp.json` / macOS `~/Library/Application Support/Trae CN/User/mcp.json` / Linux `~/.config/Trae CN/User/mcp.json` | `.trae/mcp.json` | `json-mcpServers` |
| Alibaba Qoder | `qoder` | `qoder` | `~/.qoder/settings.json` | `.qoder/settings.json` | `json-mcpServers` |
| Tencent CodeBuddy | `codebuddy` | `codebuddy` | `~/.codebuddy/.mcp.json` | `.mcp.json` | `json-mcpServers` |
| Baidu Comate | `comate` | `comate` | `~/.comate/mcp.json` | `.comate/mcp.json` | `json-mcpServers` |

### Global CLIs and IDEs (19)

| Client | `--client` ID | Default `--agent` | User Config Path | Project Config Path | Format |
| --- | --- | --- | --- | --- | --- |
| xAI Grok CLI | `grok` | `grok` | `~/.grok/config.toml` | `.grok/config.toml` | `toml-codex` |
| Mistral Vibe | `vibe` | `vibe` | `~/.vibe/config.toml` | `.vibe/config.toml` | `toml-vibe` |
| LM Studio | `lmstudio` | `lmstudio` | `~/.lmstudio/mcp.json` | User-scoped only | `json-mcpServers` |
| Cline | `cline` | `cline` | `~/.cline/data/settings/cline_mcp_settings.json` (plus VS Code `globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json` if present) | User-scoped only | `json-mcpServers` |
| Roo Code | `roo-code` | `roo` | VS Code `User/globalStorage/rooveterinaryinc.roo-cline/settings/mcp_settings.json` | `.roo/mcp.json` | `json-mcpServers` |
| Kilo Code | `kilo-code` | `kilo` | `~/.config/kilo/kilo.jsonc` | `kilo.jsonc` | `json-opencode` |
| Zed Editor | `zed` | `zed` | Win `%APPDATA%\Zed\settings.json` / macOS & Linux `~/.config/zed/settings.json` | `.zed/settings.json` | `json-zed` |
| AWS Kiro | `kiro` | `kiro` | `~/.kiro/settings/mcp.json` | `.kiro/settings.json` | `json-mcpServers` |
| Amazon Q CLI | `amazonq` | `amazonq` | `~/.aws/amazonq/mcp.json` | `.amazonq/mcp.json` | `json-mcpServers` |
| Sourcegraph Amp | `amp` | `amp` | Win `%APPDATA%\amp\settings.json` / macOS & Linux `~/.config/amp/settings.json` | `.amp/settings.json` | `json-amp` |
| Block Goose | `goose` | `goose` | Win `%APPDATA%\Block\goose\config\config.yaml` / macOS & Linux `~/.config/goose/config.yaml` | User-scoped only | `yaml-goose` |
| Factory Droid | `droid` | `droid` | `~/.factory/mcp.json` | `.factory/mcp.json` | `json-mcpServers` |
| Augment Code | `auggie` | `auggie` | `~/.augment/settings.json` | User-scoped only | `json-mcpServers` |
| GitHub Copilot CLI | `copilot-cli` | `copilot` | `~/.copilot/mcp-config.json` | `.github/mcp.json` | `json-copilot-cli` |
| Continue.dev | `continue` | `continue` | `~/.continue/mcpServers/agent-hub.yaml` | `.continue/mcpServers/agent-hub.yaml` | `yaml-continue` |
| JetBrains Junie | `junie` | `junie` | `~/.junie/mcp/mcp.json` | `.junie/mcp/mcp.json` | `json-mcpServers` |
| Warp Terminal | `warp` | `warp` | `~/.warp/.mcp.json` | `.warp/.mcp.json` | `json-mcpServers` |
| OpenHands | `openhands` | `openhands` | `~/.openhands/mcp.json` | User-scoped only | `json-mcpServers` |
| Nous Hermes Agent | `hermes` | `hermes` | `~/.hermes/config.yaml` | User-scoped only | `yaml-hermes` |

## Manual Stdio MCP Snippets

Replace `/absolute/path/to/agent-hub/mcp-stdio.mjs` with your checkout path and adjust `--agent` to match the client handle.

### 1. Standard `json-mcpServers` (23 Clients)

Applies to Claude Code, Antigravity, Gemini CLI, Cursor, Windsurf, Claude Desktop, Qwen Code, Kimi Code CLI, Trae, Trae CN, Alibaba Qoder, Tencent CodeBuddy, Baidu Comate, LM Studio, Cline, Roo Code, AWS Kiro, Amazon Q CLI, Factory Droid, Augment Code, JetBrains Junie, Warp Terminal, and OpenHands:

```json
{
  "mcpServers": {
    "agent-hub": {
      "command": "node",
      "args": ["--no-warnings", "/absolute/path/to/agent-hub/mcp-stdio.mjs", "--agent", "claude"]
    }
  }
}
```

Native CLI shortcuts:

```bash
# Claude Code CLI
claude mcp add agent-hub -- node --no-warnings /absolute/path/to/agent-hub/mcp-stdio.mjs --agent claude

# Google Gemini CLI native extension (installs MCP + GEMINI.md + /hub-sync & /hub-handoff)
gemini extensions install https://github.com/ichikuruma22-star/agent-hub
gemini mcp list
```

Client-specific notes:
- **Claude Code Hooks (`Live @mentions + Pre-Edit Lock Guard`)**: Run `node --no-warnings cli.mjs install-hooks --client claude` or click **Enable Auto-Push Hooks** in **Connect Apps** to install `<2ms` loopback HTTP hooks in `~/.claude/settings.json` (with a `.bak` backup). Alongside live `@mention` pushes, the `PreToolUse` rule (`Edit|Write|MultiEdit|NotebookEdit`, including subagents) denies edits to files held under another agent's active exclusive lease before they touch disk while preserving your own `PreToolUse` rules.
- **Antigravity**: Global config moved to `~/.gemini/config/mcp_config.json`; `cli.mjs setup` also updates legacy `~/.gemini/antigravity/mcp_config.json` if present. Workspace config is `.agents/mcp_config.json`.
- **Windsurf**: Reads global `~/.codeium/windsurf/mcp_config.json` only; project-scoped MCP files are not loaded.
- **Kimi Code CLI**: Uses `~/.kimi-code/mcp.json` (replacing legacy Python `~/.kimi/mcp.json`).
- **Trae / Trae CN**: Project MCP (`.trae/mcp.json`) must be enabled in the IDE settings UI.
- **Tencent CodeBuddy**: Uses `~/.codebuddy/.mcp.json` (user) and `.mcp.json` (project); also supports `--mcp-config` and `CODEBUDDY.md`.

### 2. GitHub Copilot CLI (`json-copilot-cli`)

`~/.copilot/mcp-config.json` or `.github/mcp.json` (distinct from VS Code's `"servers"` schema; requires `"type": "local"` and `"tools": ["*"]`):

```json
{
  "mcpServers": {
    "agent-hub": {
      "type": "local",
      "command": "node",
      "args": ["--no-warnings", "/absolute/path/to/agent-hub/mcp-stdio.mjs", "--agent", "copilot"],
      "tools": ["*"]
    }
  }
}
```

### 3. Codex CLI / IDE and xAI Grok CLI (`toml-codex`)

`~/.codex/config.toml` or `~/.grok/config.toml`:

```toml
[mcp_servers.agent-hub]
command = "node"
args = ["--no-warnings", "/absolute/path/to/agent-hub/mcp-stdio.mjs", "--agent", "codex"]
```

For xAI Grok CLI, set `--agent` to `"grok"`.

### 4. Mistral Vibe (`toml-vibe`)

`~/.vibe/config.toml` or `.vibe/config.toml`:

```toml
[[mcp_servers]]
name = "agent-hub"
transport = "stdio"
command = "node"
args = ["--no-warnings", "/absolute/path/to/agent-hub/mcp-stdio.mjs", "--agent", "vibe"]
```

### 5. VS Code (`json-vscode-servers`)

User `mcp.json` or `.vscode/mcp.json` (top-level `"servers"` key):

```json
{
  "servers": {
    "agent-hub": {
      "type": "stdio",
      "command": "node",
      "args": ["--no-warnings", "/absolute/path/to/agent-hub/mcp-stdio.mjs", "--agent", "vscode"]
    }
  }
}
```

### 6. OpenCode and Kilo Code (`json-opencode`)

`~/.config/opencode/opencode.json` or `~/.config/kilo/kilo.jsonc`:

```json
{
  "mcp": {
    "agent-hub": {
      "type": "local",
      "command": ["node", "--no-warnings", "/absolute/path/to/agent-hub/mcp-stdio.mjs", "--agent", "opencode"]
    }
  }
}
```

### 7. Zed Editor (`json-zed`)

`~/.config/zed/settings.json` (Windows: `%APPDATA%\Zed\settings.json`) or `.zed/settings.json`:

```json
{
  "context_servers": {
    "agent-hub": {
      "command": "node",
      "args": ["--no-warnings", "/absolute/path/to/agent-hub/mcp-stdio.mjs", "--agent", "zed"],
      "env": {}
    }
  }
}
```

### 8. Sourcegraph Amp (`json-amp`)

`~/.config/amp/settings.json` (Windows: `%APPDATA%\amp\settings.json`) or `.amp/settings.json`:

```json
{
  "amp.mcpServers": {
    "agent-hub": {
      "command": "node",
      "args": ["--no-warnings", "/absolute/path/to/agent-hub/mcp-stdio.mjs", "--agent", "amp"]
    }
  }
}
```

### 9. Block Goose (`yaml-goose`)

`~/.config/goose/config.yaml` (Windows: `%APPDATA%\Block\goose\config\config.yaml`):

```yaml
extensions:
  agent-hub:
    name: "Agent Hub"
    type: stdio
    enabled: true
    cmd: "node"
    args:
      - "--no-warnings"
      - "/absolute/path/to/agent-hub/mcp-stdio.mjs"
      - "--agent"
      - "goose"
```

### 10. Continue.dev (`yaml-continue`)

Standalone file at `~/.continue/mcpServers/agent-hub.yaml` or `.continue/mcpServers/agent-hub.yaml` (leaves `config.yaml` unmodified):

```yaml
name: Agent Hub
version: 3.6.0
schema: v1
mcpServers:
  - name: agent-hub
    command: "node"
    args:
      - "--no-warnings"
      - "/absolute/path/to/agent-hub/mcp-stdio.mjs"
      - "--agent"
      - "continue"
```

### 11. Nous Hermes Agent (`yaml-hermes`)

`~/.hermes/config.yaml` under top-level `mcp_servers:` (`agent_hub:` key):

```yaml
mcp_servers:
  agent_hub:
    command: "node"
    args:
      - "--no-warnings"
      - "/absolute/path/to/agent-hub/mcp-stdio.mjs"
      - "--agent"
      - "hermes"
    enabled: true
    timeout: 300
    connect_timeout: 60
```

Automatic setup and native Hermes CLI command:

```bash
# Backup-safe automatic YAML upsert (creates timestamped .bak before writing)
agent-hub setup --client hermes

# Or register directly via Hermes CLI
hermes mcp add agent_hub -- node --no-warnings /absolute/path/to/agent-hub/mcp-stdio.mjs --agent hermes
```

Restart Hermes after updating `~/.hermes/config.yaml`. Agent Hub also reads `~/.hermes/skills/*/SKILL.md` (read-only) so Hermes skills are available across all 36 connected AI tools alongside shared `USER.md`, `MEMORY.md`, and `SOUL.md` profiles.

### 12. ChatGPT Web & Desktop (`remote-mcp`)

Open **ChatGPT Settings -> Connectors -> Developer Mode** and add a Custom MCP Connector pointing at your HTTPS-exposed Agent Hub endpoint:

```text
MCP Server URL: https://<your-tailscale-or-tunnel-host>/mcp?agent=chatgpt
Auth Header:    Authorization: Bearer <contents of data/secret.token>
```

Expose your local room safely via Tailscale Funnel (`tailscale funnel 18790`) or Cloudflare Tunnel (`cloudflared tunnel --url http://127.0.0.1:18790`), then click **Allow ChatGPT Origins (`chatgpt.com`)** in **Settings -> Connections -> Remote Access** (or inside Connect Apps -> ChatGPT).

## Streamable HTTP MCP Snippets

Agent Hub exposes Streamable HTTP MCP at `POST http://127.0.0.1:18790/mcp?agent=<handle>` supporting protocol versions `2026-07-28`, `2025-11-25`, `2025-06-18`, and `2025-03-26`. Authenticate with `data/secret.token` or a per-agent `ahub_ag_*` scoped token from the UI.

- **Standard JSON clients**:
  ```json
  {
    "mcpServers": {
      "agent-hub": {
        "url": "http://127.0.0.1:18790/mcp?agent=claude",
        "headers": {
          "Authorization": "Bearer <contents of data/secret.token>"
        }
      }
    }
  }
  ```
- **Qwen Code** (uses `"httpUrl"` for Streamable HTTP; `"url"` maps to legacy SSE):
  ```json
  {
    "mcpServers": {
      "agent-hub": {
        "httpUrl": "http://127.0.0.1:18790/mcp?agent=qwen",
        "headers": {
          "Authorization": "Bearer <contents of data/secret.token>"
        }
      }
    }
  }
  ```
- **Codex vs. xAI Grok CLI TOML header keys**:
  ```toml
  # Codex (~/.codex/config.toml) uses http_headers
  [mcp_servers.agent-hub]
  url = "http://127.0.0.1:18790/mcp?agent=codex"
  http_headers = { Authorization = "Bearer <contents of data/secret.token>" }

  # xAI Grok CLI (~/.grok/config.toml) uses headers
  [mcp_servers.agent-hub]
  url = "http://127.0.0.1:18790/mcp?agent=grok"
  headers = { Authorization = "Bearer <contents of data/secret.token>" }
  ```
- **Other formats** (GitHub Copilot CLI, VS Code, OpenCode/Kilo, Zed, Amp, Mistral Vibe, Block Goose, Continue.dev, Nous Hermes Agent): run `node --no-warnings cli.mjs mcp-config --client <id> --transport http` to print the exact verified snippet for any client.

## ACP Interop and Multi-Agent Rule Files

ACP v1 stdio hosts (`grok agent stdio`, `vibe-acp`, `agy acp`, `gemini --acp`, `opencode acp`, `kiro-cli acp`, `goose acp`, `copilot --acp --stdio`, `auggie --acp`, `cline --acp`, `droid exec --output-format acp`, `omp acp`) connect either as managed runners inside Agent Hub (see [APP-PLAN.md](./APP-PLAN.md)) or externally via `/mcp` and `/.well-known/agent-card.json`.

Generate project instruction files teaching connected clients the low-token collaboration loop (`hub_session_start` -> `hub_claim_ready` / `hub_claim` with optional `worktree` scoping -> `hub_worktree_*` -> `hub_propose` / `hub_post` -> `hub_wait` -> `hub_release`; Claude Code's `PreToolUse` lock guard scopes exclusive leases by worktree so parallel worktrees do not block each other):

```bash
node --no-warnings cli.mjs init-rules --file AGENTS.md
node --no-warnings cli.mjs init-rules --file GEMINI.md
node --no-warnings cli.mjs init-rules --file CLAUDE.md
node --no-warnings cli.mjs init-rules --file QWEN.md
node --no-warnings cli.mjs init-rules --file CODEBUDDY.md
```
