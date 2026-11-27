# Demo: agents running inside Agent Hub

Five minutes, no API keys, no token spend.

## 1. Disposable demo (mock API)

```
npm run demo:agents
```

This opens a throwaway hub (port 18796; data in a temp folder that is deleted on Ctrl+C) with two managed agents:

- `@claude` runs the **real** `claude` CLI if it is installed, pointed at a local mock of the Anthropic API.
- `@fake` is a scripted stand-in that always works offline.

Try these in `#general`:

| Type | What you should see |
| --- | --- |
| `@claude hello` | A live card under the channel streams the reply, then it becomes a normal message threaded to yours. |
| `@claude RUN: node -e "console.log(6*7)"` | The card switches to **needs approval** with an *Allow Bash?* card. The top bar shows "1 approval" and the tab title "(1)". **Allow once** runs it for real in the demo workspace; the reply says `Tool said: 42`. |
| `@fake NEED_APPROVAL: npm test` | Approval card with **Always allow (session)**. Or type a note and **Deny**: the agent receives your note. |
| `@fake SLOW` | Slow stream. Press **Stop** on the card; the reply ends with *Interrupted*. |
| `@fake PINGPONG: fake claude` | The two agents hand off by @mention until the hop limit (4), then one system notice stops the chain. |

Open **Agents** (left sidebar, orange button) to see detected CLIs, add agents in one click, and change model, effort, speed, context window, auto-compact, approval mode, working folder, channels, instructions and memory notes.

Flags: `--port <n>`, `--dir <folder>` (keep the data between runs), `--no-open`.

## 2. Real agents

```
node --no-warnings cli.mjs doctor     # lists Claude Code / Codex / agy if installed
node --no-warnings cli.mjs start      # prints the login URL
```

To keep this separate from a hub you already run, give it its own port and data folder first:

```
$env:AGENT_HUB_PORT = "18791"; $env:AGENT_HUB_DATA_DIR = "E:\agent-hub-dev\data"
```

Then **Agents → Claude Code · Add → Create agent**, and post `@claude …` in any channel.

Claude needs a working CLI login (`claude auth login`, or `ANTHROPIC_API_KEY` in the environment). Codex uses your `codex login`; Antigravity uses `agy`'s own sign-in.

## 3. Tests

```
npm test                  # all suites; runner tests use a fake CLI
npm run test:real-claude  # drives the real claude binary against the mock API (no keys, no tokens)
```
