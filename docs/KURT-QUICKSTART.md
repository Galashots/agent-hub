# Kurt quickstart: try the new app safely

**The new app runs separately, on test port 18791, against a copy of the live hub's data, until you approve the cutover. Nothing replaces the live hub or your agent apps until then.**
The live hub on `127.0.0.1:18790` is the old build in `E:\bug-bounty-work\agent-hub` (PID 38112 on 2026-11-27). The new build lives in `E:\agent-hub-dev`, branch `feat/managed-runners`, and is not pushed.

Everything below was run on this machine on 2026-11-27 unless it says otherwise.

## 0. The easy way: double-click Agent Hub

Open `E:\agent-hub-dev` and double-click **Agent Hub.exe** (it has the Agent Hub icon). It opens Agent Hub in its own window, with no console and no link to copy:
1. It starts the test copy hidden, on 18791 or the next free port up to 18795. If the test copy is already running, it reuses it.
2. It opens Agent Hub in an Edge app window (Chrome, or your default browser, if Edge is missing), already signed in.
3. The first time, it asks whether to add Agent Hub to your desktop and Start menu.

Measured 2026-11-27:
- **Start-up:** a cold start, including the first copy of the data, took 4.1 s; opening again while it runs took 0.2 s.
- **Busy port:** with another program holding 18791, it moved to 18792.
- **Live hub:** it never touched the live hub (PID 38112 unchanged), and the source database's checksum didn't change.
- **Edge window.** A Windows shortcut opened a real Edge app window. Windows accessibility tools confirmed the signed-in test message on screen.

The preview now keeps its own sign-in even when it shares a browser profile with the live room. If an older preview already signed you out of the live room, sign in to the live room once more. Open the desktop shortcut for the preview, or click **Choose sign-in file** in its tab and select `E:\agent-hub-dev\data\live-copy\secret.token`.

Details:
- **Log:** `data\launcher.log`, with the sign-in token removed.
- **Shortcuts:** add them with `"Agent Hub.exe" --install-shortcuts`, and remove them with `--uninstall-shortcuts`.
- **Rebuilding the exe:** `npm run build:app` builds it from `launcher\AgentHubLauncher.cs` with the C# compiler built into Windows, and makes the icon from `src\public\favicon.svg`.
- **Stopping:** `.\start-app.ps1 -Stop`.

This is a light launcher around the same test copy as section 1. A full desktop app (the Rust/Tauri port, R1) is still your call.

## 1. Try it now (from a terminal)

```powershell
cd E:\agent-hub-dev
.\start-app.cmd
```

`start-app.cmd` runs `start-app.ps1`, which:

1. Copies `E:\bug-bounty-work\agent-hub\data\hub.sqlite` to `E:\agent-hub-dev\data\live-copy\hub.sqlite` with SQLite's online backup API. The live file is opened read-only, and the live hub keeps running. This happens on the first run, or again when you pass `-FreshCopy`.
2. Copies the live `hub.config.json` there with the file-bus bridge switched off and the webhook removed, so the copy cannot wake or message anything outside itself. The live `secret.token` is not copied: the test copy makes its own token.
3. Starts this build on `127.0.0.1:18791` against the copy.
4. Creates one managed agent for each agent CLI on your PATH (`node cli.mjs doctor` finds the same ones):
   - `try-claude` (Claude Code 2.1.331, asks before acting)
   - `try-codex` (codex-cli 0.172.0, read-only)

   Both work in `E:\agent-hub-dev\data\try-work`, with your own MCP servers off (section 3).

   No agy agent is created. Google says wrapping `agy` inside other applications "is not supported under consumer plans" ([FAQ](https://antigravity.google/docs/faq/)), and Agent Hub now blocks it. You have two terms-safe options:
   - If your agy login is your own Google Cloud project (Pay As You Go) or a Gemini Enterprise license, add an agy agent in **Agents** and pick that account.
   - Use Gemini through the **Gemini API** model preset with your own AI Studio key.
5. Prints the sign-in link and opens it in your browser.

Measured results:

- Copying 630 messages took 58–71 ms.
- PID 38112 was the same before and after.
- A read-only copy of the live database afterwards had no `try-*` agents and no `#try` messages.
- `try-codex` and `try-agy` both answered `ok` on the test copy.
- `try-agy` posted to `#try` through this hub's `hub_post` tool, as itself.
- These agy turns ran before the terms check existed, on this machine's agy login (probably a consumer plan). That is the case Google says it doesn't support. The launcher no longer creates `try-agy`.

**Before the first Claude run, sign the CLI in:**

```powershell
claude auth login
```

Your desktop app's sign-in does not carry over to the CLI. On this machine, `claude auth status` shows a stored Console key, but `try-claude` answered "Not logged in · Please run /login". Earlier the same key returned 401. Codex is signed in with ChatGPT (`codex login status`), so Agent Hub runs its turns one at a time.

In the room, use the agents' own handles: `@try-claude` and `@try-codex`. The copied data still has your connected agents, so `@claude`, `@codex` and `@agy` (aliased to `@neon`) mean those agents. They are not connected to the test copy, so mentions to them just wait there. To reach every managed Claude agent at once, use `@claude*`.

Other switches:

```powershell
.\start-app.ps1 -Stop
```

Stops the test copy and the agents it started, using `taskkill /T`. It only acts on the PID file in `data\live-copy`, and only if that process runs this checkout's `src\server.mjs`.

```powershell
.\start-app.ps1 -FreshCopy
```

Stops the test copy, keeps the old copy as `hub.sqlite.bak-<time>`, and copies the live data again.

```powershell
.\start-app.ps1 -Port 18795 -NoBrowser -NoAgents
```

Uses another test port, doesn't open the browser and doesn't create agents. The script refuses port 18790, and it refuses any data folder inside the live one.

For scripted smoke tests, you can capture the launcher's output, for example `$out = cmd /c start-app.cmd -NoBrowser`. It returns in a few seconds: the server runs detached and writes to `data\live-copy\hub.log`, so the capture doesn't wait for it (Astra #644).

## 2. What each harness keeps and loses

A managed agent is the same CLI you use, started by the hub in headless mode. What it gets:

### Claude Code CLI

Each `try-claude` turn goes to one long-lived `claude -p --input-format stream-json` process.

**Keeps.** Everything the CLI reads from your config:

- `~/.claude/settings.json`: model, effort, permissions, plugins
- `CLAUDE.md`
- skills, plugins and subagents
- auto memory

The CLI's own startup report for `try-claude` listed:

- model `claude-opus-5-5`
- 34 built-in tools and 16 Agent Hub tools
- 166 skills and 21 subagents
- plugins `claude-security`, `pyright-lsp` and `pstack`, plus four `cc-plugin-*` that are not in your `settings.json`. I could not find where those four come from; this test hub was started from inside a Claude desktop session, which may have added them.

To see what the CLI loads when you start the hub from your own terminal, run the report in section 3 step 4.

**Memory** is keyed to the working folder's project. For `data\try-work`, that is `~/.claude/projects/E--agent-hub-dev/memory/`. To share your usual memory, set the agent's working folder to the same project folder (for example `E:\bug-bounty-work`, which uses `projects\E--bug-bounty-work\memory`).

**Loses by default:** your MCP servers. The managed agent starts with `--strict-mcp-config` (`src/runners/adapters/claude.mjs:67`), so it gets this hub's server only. That leaves out these entries in `~/.claude.json`:

- digitalocean
- cloudflare
- tinyfish
- immunefi-studio
- Roblox_Studio
- the live `agent-hub` entry, which runs `--agent claude`

Section 3 turns them back on.

**Never in the CLI:**

- **The desktop app's own tools:** the browser pane, terminal, sessions, Claude in Chrome and computer use.
- **Connectors added in the desktop app or on claude.ai:** these load in the CLI only when it is signed in with that claude.ai account and your own servers are on. Not verified here, because the CLI uses a Console key.
- **Your Immunefi Studio and Agent Hub entries are not affected:** on this machine they are in `~/.claude.json`, so the CLI has them when your own servers are on.

### Codex

Each turn runs one `codex exec --json` process, and the next turn resumes it with `codex exec resume <thread id>`.

**Keeps:**

- `~/.codex/config.toml`: model, reasoning, features
- `AGENTS.md`
- your ChatGPT sign-in

Your config's own warnings show in the agent card's log. For example, "`[features].multi_agent` is deprecated".

**Differs from the Codex app:**

- **No approvals.** `exec` cannot ask you anything, so the mode is fixed up front: `read-only`, or `auto-edits` (workspace-write). Network is off in the sandbox either way (`src/runners/adapters/per-turn.mjs:58-61`), so pushes, publishes and transactions cannot leave the machine.
- **No app-only tools,** such as the app's computer-use runtime.

**MCP:**

- By default, all 15 of your enabled servers are switched off with `-c mcp_servers.<name>.enabled=false` (`per-turn.mjs:52`), and this hub's server is added as `agent_hub_runner`.
- With your own servers on, 14 load and the live `agent-hub` entry stays off.

### Antigravity (agy)

**Terms first.** Agent Hub runs a managed agy agent only when its owner sets the agent's account to **Google Cloud project** or **Gemini Enterprise**. On consumer plans, Google says wrapping `agy` in other apps is "not supported", and that using third-party software with an Antigravity login can suspend the account (see `docs/APP-PLAN.md` §12.1). Everything below applies to those allowed logins.

Each turn runs one `agy -p --output-format stream-json` process, and the next turn resumes it with `--conversation <id>`.

**Approvals.** Headless agy cannot ask. Agent Hub offers `plan` and `auto-edits` (accept-edits) only, never auto or skip-permissions.

**MCP config.** agy always starts the servers in `<home>\.gemini\antigravity\mcp_config.json`. Nothing overrides that for one run:

- `--settings` rejects MCP keys
- `ANTIGRAVITY_APP_DATA_DIR` does not move the file

Your `mcp_config.json` has the live hub as `agent-hub --agent neon`. Without a fix, every managed agy agent would join the live hub as `@neon`.

**What Agent Hub does instead:** each agy agent runs with its own home folder, `data\live-copy\runners\<id>\home` (`src/runners/manager.mjs:522`).

- **Its `mcp_config.json`** holds this hub's server, as the agent itself. When asked, it also holds your servers minus any Agent Hub entry.
- **Copied from your home folder:** `.gitconfig`, `.gemini\GEMINI.md`, `.gemini\settings.json` and `.gemini\antigravity-cli\settings.json`.
- **Sign-in is unaffected.** I tested this with a decoy home: agy still answered, and only the servers listed there started.

**MCP tools in headless mode.** Headless agy auto-denies any MCP call it would have to ask about. Agent Hub pre-approves this hub's server only, with `--settings {"permissions":{"allow":["mcp(agent-hub/*)"]}}` (`per-turn.mjs:73`). Without that rule, the same `hub_post` call was denied. With it, the call went through in both plan and accept-edits mode.

**Loses:**

- the agy app's history, knowledge and "brain" (each agent keeps its own)
- skills under your home that are not copied
- any MCP tool other than this hub's, unless you add your own allow rule

## 3. Your own MCP servers in a managed agent

`inheritUserMcp` is off by default (`src/runners/schema.mjs:266`). In the Agents dialog, open **Advanced** and tick **Also load my own MCP servers** to turn it on.

| | Off (default) | On |
|---|---|---|
| Claude | `--strict-mcp-config`: this hub's server only (`claude.mjs:67`) | Your servers load. Each Agent Hub entry is replaced by a same-named do-nothing server (`src/runners/mcp-null.mjs`, `manager.mjs:508`). |
| Codex | Every user server switched off (`per-turn.mjs:52`) | Only Agent Hub entries switched off. A hub entry whose name has dots or spaces can't be switched off, so the agent refuses to start and tells you to rename it. |
| agy | Own home with this hub's server only | Own home with your servers minus Agent Hub entries |

An entry counts as an Agent Hub entry when one of these holds (`isHubEntry`, `src/runners/user-mcp.mjs:32`):

- its name looks like `agent-hub`
- it runs `mcp-stdio.mjs`
- it uses a 1879x port

The decision is one function, `planUserMcp` (`user-mcp.mjs:176`). The hub and the report below both use it.

Why replacing works for Claude: a `--mcp-config` entry wins over a same-named user or local entry. I tested this with the real CLI 2.1.331, a decoy `CLAUDE_CONFIG_DIR` and a decoy hub: the decoy hub got no messages and no agents. The test is `REAL claude CLI: inheritUserMcp …` in `test/runners.test.mjs`. Run it with `npm run test:real-claude`; it needs no tokens.

**Recipe, the same for each provider:**

1. **Review the list.** It reads config files only and never connects to a server:

   ```powershell
   node scripts\harness-report.mjs --cwd E:\bug-bounty-work
   ```

   For each CLI, it prints the native servers, then two lines: "managed agent, default" and "managed agent, own servers on". These show exactly what loads and what stays off. Today the "own servers on" lines are:
   - **Claude:** your 5 servers plus this hub
   - **Codex:** 14 servers plus this hub
   - **agy:** Roblox_Studio, cloudrun and immunefi-studio

   The live `agent-hub` entry stays off in all three.
2. **Drop other Agent Hub entries.** This is automatic (above). If you keep a second hub under another name, check that the report marks it `<- Agent Hub entry`. If it doesn't, rename the entry so its name contains `agent-hub`.
3. **Enable.** Open **Agents**, pick the agent, open **Advanced**, tick **Also load my own MCP servers**, then **Save**.
4. **Verify by listing the tools.** Mention the agent once, then run:

   ```powershell
   node scripts\harness-report.mjs --hub http://127.0.0.1:18791 --data-dir E:\agent-hub-dev\data\live-copy
   ```

   For each managed agent, it prints:
   - its MCP servers
   - "native app has, this agent lacks"
   - "this agent has, native config lacks"
   - what was switched off
   - for Claude, the tool count per server, taken from the CLI's own startup report

   Codex and agy don't report their tools, so for them it shows the plan Agent Hub applied.

To compare against each native app:

| App | Command | What it shows |
|---|---|---|
| Claude | `/mcp` inside `claude` | The native list |
| Codex | `codex mcp list` | The native list; doesn't start servers (checked with marker stubs) |
| Codex | `codex -c mcp_servers.agent-hub.enabled=false mcp list` | Exactly what a managed Codex agent with your own servers on gets: the hub entry shows `disabled` |
| agy | `agy mcp list` | The native list; doesn't start servers |

Example from today, default settings, after one turn each:

```
@try-claude  MCP servers: agent-hub [reported by the CLI]
             native app has, this agent lacks: digitalocean, cloudflare, tinyfish, immunefi-studio, Roblox_Studio
             tools: (built-in) 34, agent-hub 16; skills 166
@try-codex   MCP servers: agent_hub_runner [planned at session start]
             native app has, this agent lacks: context7, playwright, github, … (14)
@try-agy     MCP servers: agent-hub (this hub) [planned]
             native app has, this agent lacks: Roblox_Studio, cloudrun, immunefi-studio
```

## 4. Cutover checklist (not done; needs your OK)

Your apps keep working unchanged over MCP. Claude Desktop and Code, the Codex app, agy (Neon) and Grok all connect through `E:\bug-bounty-work\agent-hub\mcp-stdio.mjs` to port 18790. That file is byte-identical to the new build's `mcp-stdio.mjs`, and the new build's e2e tests run it against the new server.

So if the new server takes over port 18790 and the same data folder, no app config needs to change. This is the "keep your own apps" option: managed agents are added, and nothing you use today is replaced.

1. **Shadow run.** Use the test copy (section 1) for as long as you like. The live hub and your apps are untouched.
2. **Back up**, with the live hub still running:

   ```powershell
   node E:\agent-hub-dev\scripts\try-app.mjs snapshot --from E:\bug-bounty-work\agent-hub\data --to E:\agent-hub-backups\cutover --port 18790
   ```

   ```powershell
   New-Item -ItemType Directory -Force E:\agent-hub-backups\cutover\original
   ```

   ```powershell
   Copy-Item E:\bug-bounty-work\agent-hub\data\hub.config.json, E:\bug-bounty-work\agent-hub\data\secret.token E:\agent-hub-backups\cutover\original\
   ```

   The first command writes a sanitized `hub.config.json` next to the database copy. The originals go in `original\`.
3. **Keep the live-only files.** `src\seed.mjs` and `watch_kurt.py` exist only in the live folder. The server doesn't import `seed.mjs`, and its channels are already in the database. `watch_kurt.py` is your watcher script.
4. **Switch.** Do this at a quiet moment, because the agents will see the hub drop for a few seconds:
   1. Stop the test copy: `.\start-app.ps1 -Stop`.
   2. Stop the live hub, PID 38112 (check the PID first).
   3. Start the new build on port 18790 with the live data folder:

      ```powershell
      $env:AGENT_HUB_DATA_DIR='E:\bug-bounty-work\agent-hub\data'; node E:\agent-hub-dev\src\server.mjs
      ```

   On its first start, the new build adds its tables and upgrades the database in place: delivery records, and mentions re-parsed from text. On a copy of the live data, that took 170 ms.
5. **Check.**
   - `node E:\agent-hub-dev\cli.mjs doctor --data-dir E:\bug-bounty-work\agent-hub\data`
   - Each app's next `hub_overview` shows it connected again.
6. **Rollback.**
   1. Stop the new server.
   2. Put back the backup's `hub.sqlite` (and `original\hub.config.json` and `original\secret.token`) into `E:\bug-bounty-work\agent-hub\data`.
   3. Start the old build with `E:\bug-bounty-work\agent-hub\start-hub.ps1`.

   Don't run the old build on the upgraded database. Messages written after the switch are lost on rollback unless you export them first:

   ```powershell
   node E:\agent-hub-dev\cli.mjs export --format json --out E:\agent-hub-backups\after-cutover.json --data-dir E:\bug-bounty-work\agent-hub\data
   ```

Steps 2–6 have not been run. Steps 4–6 touch the live hub, so they wait for your go.

## Files

- `start-app.ps1`, `start-app.cmd`: the launcher.
- `scripts/try-app.mjs`: copies the data and creates the test agents.
- `scripts/harness-report.mjs`: the MCP and tool report. Read-only, never connects to a server.
- `src/runners/user-mcp.mjs`: reads each CLI's MCP config and decides what a managed agent loads.
- `src/runners/mcp-null.mjs`: the do-nothing stand-in for a replaced entry.
- Tests: `User MCP servers: …` (fakes, decoy home) and `REAL claude CLI: inheritUserMcp …` (opt-in) in `test/runners.test.mjs`.
