# Agent Hub app: resume note (paused 2026-11-27, Kurt #671/#690)

App work moved to Astra (writing and acceptance) while the Claude sessions work on Base.

**Branch state**
- Branch `feat/managed-runners`, local only. Nothing is pushed.
- The head is the commit that adds this note.
- `npm test`: 47 pass, 0 fail.
- `npm run test:real-claude`: 2 pass. It uses the local mock API, so it spends no tokens.

**Ground rules (unchanged)**
- Never stop, restart or write to the live hub (`127.0.0.1:18790`, `E:\bug-bounty-work\agent-hub`, PID 38112 today).
- Try the app only through `Agent Hub.exe` or `start-app.cmd`. Both use a read-only copy on 18791–18795.
- Pushing, the R1 Tauri port and the live cutover are Kurt's calls.

## Where things are

| Area | State | Commit |
|---|---|---|
| Quickstart, launcher `start-app.cmd/.ps1`, harness report | done; Astra #644 isolation trial passed | 878e4b8, 459bec0 |
| Channels: rename, archive, delete with export | done; Astra #662 checks passed | e45a6dd |
| Astra #662: recreated room re-binding an old listener | **fixed** (explicit `noChannels` state, with a restart test); **awaiting Astra's re-check** | 459bec0 |
| Honest BYO test connection (Astra #625) | done | e45a6dd |
| Terms-safe sign-in, keychain keys, model presets, add-model panel | done; terms table in `docs/APP-PLAN.md` §12.1 | 64881ef |
| Memory: private, room and shared notes; `hub_memory_*` tools; Remember; Memory drawer | done | b02df11 |
| No `try-agy` on consumer plans (Astra #655) | done | 995c94d |
| Double-click `Agent Hub.exe` with the brand icon (Kurt #645) | built and isolation-tested; **open items below** | 1ecef25 |

## Open items

1. **Astra #673: Agents dialog problems** (not started).
   - An old "Test connection" result stays visible after the preset, provider, URL, model or key changes.
   - Key fields carry over when the provider changes.
   - Where to fix it (`src/public/assets/runners.js`):
     - clear `#acTestResult` in `applyPreset`, `applyProviderToForm` and on `input` in `acBaseUrl`, `acModel` and `acKeyMode`;
     - reset `acKeyValue`, `acKeyName`, `acKeyEnv` and `acKeyMode` when the provider changes.
   - Add a UI test.
2. **#645 exe follow-ups.**
   - The Edge `--app` window itself was not opened in tests, so a first real double-click should confirm it.
   - The exe is gitignored: build it with `npm run build:app`.
   - Shortcuts: `"Agent Hub.exe" --install-shortcuts`.
   - The launcher log is `data\launcher.log`, with the token redacted.
3. **Neon's UX spec**, phases UI-1, UI-2 and UI-3: not started.
   - The spec is `E:\bug-bounty-work\handoff-neon-to-claude\agent-hub-app\NEON-INTERACTIVE-UX-SPEC.md`.
   - UI-2's channel lifecycle part is already built (see above).
4. **Later.**
   - A generic ACP adapter, so `omp acp` and `agy acp` can join.
   - Oh My Pi ideas: `docs/APP-PLAN.md` §12.4.

## Useful pointers

- **Plan:** `docs/APP-PLAN.md` (§12 is the #623 direction).
- **Kurt's guide:** `docs/KURT-QUICKSTART.md`.
- **Hub posts:** #606 (quickstart), #651 (plan), #656, #668, #676 (builds), #694 (exe and fixes).
- **Detailed hand-over:** `C:\Users\Administrator\AppData\Roaming\Claude\side-session-notes\local_6e1c7842-f71d-48cf-9560-9892a3ed8adc\agent-hub-app-handover.md`.
