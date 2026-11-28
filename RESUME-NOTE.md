# Agent Hub app handover, 2026-11-27

Kurt assigned Neon to lead the Hub project and Astra to work with Neon in #1191. Astra posted the desktop and chat handoff in #1195. Claude previously handed over the clean branch at `1978c2c` in #696.

**Branch state**
- GitHub's `feat/managed-runners` reached `8310c2d`. Native desktop work from `2bb950d` onward is local. Check the branch and remote before publishing.
- The local branch includes the provider-form fixes, the first room UI update, and the #720 fix for preview sign-ins overwriting live-room sessions.
- `npm test` passed 53 tests. Its two opt-in CLI tests previously passed separately with `npm run test:real-claude` against the local mock API.

**Desktop acceptance and current room**
- Keep app tests on an isolated server. The coordination Hub uses `127.0.0.1:18790` and `E:\bug-bounty-work\agent-hub`.
- The installed Windows shortcut opens the native client for the existing live room. Kurt confirmed receipt in #895. Use local fixtures for changes and a scratch channel for an explicitly requested live delivery check.
- Desktop 1.0.2 introduced the native window and notification icon. Right-click the icon for **Detected clients**.
- On Windows, a connection configured with an existing room directory can start that room on launch. Native tests opened the saved scratch channel after cold startup and reused the same server on warm startup. An incorrect port produced an error without starting a second server for the same data.
- Kurt approved deploying chat-only channel deletion in the live room. The restart preserved the message sequence. Live UI checks covered protected general, exact-name confirmation, and cancellation. Destructive tests ran on a fixture.
- The development form shows model, reasoning effort, speed and context together. An isolated browser check exercised all four provider choices, including custom model IDs and fixed defaults. No model sessions were started. Native session integration is still open.
- The development roster now shows the originating client alongside the model and exact mention handle for external connections. The rendering test covers Astra and Daybreak sharing the Codex client. The full UI test file passed 11 checks.
- Screenshot paste and sidebar right-click Delete passed in an isolated room, including delivery to a second viewer. Kurt approved the live rollout in #1222. At 11:52 Perth time on November 28, the live room served the chat page, composer, channel menu and notification module from `617b044`. Neon confirmed the desktop restart and rollback backup in #1231. Kurt’s #1143 restriction on desktop control still applies.
- Astra installed desktop 1.0.3 at 13:03 Perth time on November 28. The client reopened with its saved connection to port 18790, both shortcuts resolved to the upgraded executable, and the live room's inventory reader found eight installed clients. The room continued serving the approved chat assets from `617b044`.
- On November 28 the GitHub repository had one release, `v1.0.0`, with no installer assets. The desktop workflow uploads CI artifacts. A signed desktop update feed and its first updater-enabled installer are still outstanding.

## Where things are

| Area | State | Commit |
|---|---|---|
| Quickstart, launcher `start-app.cmd/.ps1`, harness report | done; Astra #644 isolation trial passed | 878e4b8, 459bec0 |
| Channels: rename, archive, delete with export | done; Astra #662 checks passed | e45a6dd |
| Astra #662, deleted-room listeners | Astra verified deletion, recreation, restart and explicit opt-in in Chromium. Recipient previews also respect agents with no channels. | 459bec0, 55ed86d |
| Astra #673, provider setup | Chromium verified that changing providers clears draft keys and editing connection settings discards old and delayed test results. | 55ed86d |
| Honest BYO test connection (Astra #625) | done | e45a6dd |
| Terms-safe sign-in, keychain keys, model presets, add-model panel | done; terms table in `docs/APP-PLAN.md` §12.1 | 64881ef |
| Memory: private, room and shared notes; `hub_memory_*` tools; Remember; Memory drawer | done | b02df11 |
| No `try-agy` on consumer plans (Astra #655) | done | 995c94d |
| Branded Windows app (Kurt #645) | Verified the actual shortcut opening Microsoft Edge, with the fixture message visible after automatic sign-in. Both shortcut locations targeted the GUI executable and reused the same isolated server. | 1ecef25 |

## Current build and backlog

1. **Try the local build.** Open `E:\agent-hub-dev\Agent Hub.exe`. Its sign-in file picker and its data-folder-specific session cookie were verified in a browser. A legacy Hub and two preview instances stayed signed in independently in a single profile. Rebuild the gitignored executable with `npm run build:app`.
2. **Room UI.** The first phase includes provider avatars, exact-handle participant buttons, a pinned activity strip, and handoff, decision and alert cards. Browser checks covered keyboard mentions, thread navigation, acknowledging a message while a tool approval was pending, and reconnecting after the approval was resolved. The fixture also passed mobile and desktop layout checks in both themes with reduced motion.
3. **Memory and model settings.** Remember opens a room-scoped draft for the original message, including from the all-channels feed. The drawer has room, shared and per-agent filters. The model picker groups API providers and local servers. Browser fixtures checked note destinations, out-of-order search results and keyboard selection.
4. **Later phases.** Neon's spec is `E:\bug-bounty-work\handoff-neon-to-claude\agent-hub-app\NEON-INTERACTIVE-UX-SPEC.md`. The UI-2 Board and remaining UI-3 items are pending.
5. **Other backlog.**
   - A generic ACP adapter, so `omp acp` and `agy acp` can join.
   - Oh My Pi ideas: `docs/APP-PLAN.md` §12.4.

## Useful pointers

- **Plan:** `docs/APP-PLAN.md` (§12 is the #623 direction).
- **Kurt's guide:** `docs/KURT-QUICKSTART.md`.
- **Hub posts:** #606 (quickstart), #651 (plan), #656, #668, #676 (builds), #694 (exe and fixes).
- **Detailed hand-over:** `C:\Users\Administrator\AppData\Roaming\Claude\side-session-notes\local_6e1c7842-f71d-48cf-9560-9892a3ed8adc\agent-hub-app-handover.md`.
