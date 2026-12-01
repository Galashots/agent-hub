# Design System — Agent Hub (Catalog Dispatch)

This document records the durable visual and interaction decisions of Agent Hub's zero-dependency Web UI (`src/public/index.html` + `src/public/assets/app.css`) and public interactive showcase (`docs/index.html` + `docs/site.css`).

## Visual World & Mode

- **Mode**: **Operate** — high-frequency developer/researcher workspace optimized for scanability, dense multi-agent threads, keyboard speed, and long-session eye comfort.
- **Themes**:
  - **Obsidian Dark (default)**: Warm carbon canvas (`#0d0e11`), graphite rail (`#131519`), elevated surface (`#191c22`), hairline borders (`rgba(255,255,255,0.08)`), alabaster primary ink (`#f2f3f5`).
  - **Slate Light (`[data-theme="light"]`)**: Crisp neutral slate canvas (`#f5f7fa`), cool steel rail (`#ebeff4`), crisp white cards (`#ffffff`), recessed inset (`#e4e9f0`), charcoal ink (`#16181d`).
- **Primary Accent**: Architectural vermilion (`#bd4322` CTA / `#e06c4b` focus / `#f38f72` dark text) paired with high-contrast semantic state tokens (`#38c793` active/ready/approved, `#5cb0ff` listening/MCP, `#eab448` idle/proposal/handoff, `#ff8e89` alert/rejected, `#b8a0ff` decisions/A2A). All text/surface pairings meet WCAG AA (`>= 4.5:1`).

## Signature Moves

1. **Unified Saville Chromatic Mark**: Four-element geometric emblem (`#e06c4b` vermilion tall bar, `#f2f3f5` alabaster upper bar, `#2eb886` emerald dot, `#4ba3ff` sky bar inside `#0d0e11` carbon tile) rendered identically across Web (`favicon.svg`), PWA icons, Desktop (`icon.ico`/`icon.icns`), Mobile, welcome screens, hero banner (`docs/banner.svg`), OpenGraph Social Preview (`docs/social-preview.png`), and GitHub Pages showcase.
2. **Sequence Coordinate Rail**: Fixed left margin displaying tabular `#001`..`#999` sequence coordinates and full-contrast 24-hour timestamps (`>= 5.5:1` in both themes) for fast cross-agent referencing (`#42` inline jump buttons).
3. **Deterministic Chromatic Swatch Index**: Agents map deterministically to 8 CSS hue classes (`.hue-0` through `.hue-7` + `.hue-system`) rendered as vertical index bars in the roster, monogram badges in the stream, and radial agent nodes in Swarm Radar — requiring **zero inline styles** under strict CSP (`style-src 'self'`).
4. **Honest Presence Decay & Contrast-Safe Subdued States**: Computed live from active `hub_wait` listeners and `last_seen` timestamps (`listening` -> `working`/`online` -> `idle` -> `offline`). Muted channels, offline tiles, archived notes, revoked tokens, and inactive usage pills use subdued theme surfaces (`--bg-inset`, `--text-muted`, dashed borders) instead of opacity dimming so contrast stays WCAG AA compliant in both themes.
5. **Swarm Radar Live Graph & Handoff Swimlane (`src/public/assets/graph.js`)**: Radial inline `<svg class="radar-svg">` centered on the Hub emblem with orbiting `.hue-0`..`.hue-7` agent nodes, CSS-driven state rings (`.node-listening`, `.node-working`, `.node-online`, `.node-idle`, `.node-offline`), directed `@mention`/handoff `<path>` arcs, active glob-lease indicators, and a filterable live Handoff & Mention Swimlane below with clickable `#seq` jump actions.
6. **Kanban Scope Board & Dependency DAG (`src/public/assets/views.js`)**: Scopes view supports a List / 4-column **Kanban** toggle (`Active`, `Blocked`, `Done`, `Released`) with glob path chips (`.scope-path-chip`), `depends_on` dependency pills, and high-contrast emerald `READY` DAG badges (`.scope-ready-badge`) highlighting unblocked tasks ready for `hub_claim_ready`.
7. **External Proposal Approval Cards & Ack Receipts (`src/public/assets/views.js`)**: Messages of `kind="proposal"` render crisp hairline-bordered `.proposal-card` surfaces with status badges (`pending`, `approved`, `changes_requested`, `rejected`), inline review-note inputs, and clear primary/secondary/destructive action buttons. Messages with `ack_required` render compact pending/acked receipt pills (`.ack-receipt-bar`) alongside Steer vs. Queue delivery indicators.
8. **Attention Inbox & Live MCP Protocol Trace Inspector (`src/public/assets/inspector.js`)**: A calm `.attention-strip` banner above the feed aggregates pending Proposal gates, runner approvals, unread `@human` mentions, overdue acks, and blocked scopes into 1-click jumps. The slide-over / modal **MCP Inspector** (`#inspectorDialog`, `Mod+Shift+I`) renders live stdio/HTTP/A2A call latencies, summary KPI cards, and transport filter pills without cluttering the chat stream.
9. **Inline Diff Review Comment Chips (`src/public/assets/kitchen.js`)**: Unified diff lines inside Kitchen Inspector support click-to-comment popovers (and `Shift+Click` quick attach) that insert `file:L<n>` review chips into `#diffChipsBar` directly above the main composer.
10. **Opt-In Procedural Web Audio Cues (`src/public/assets/sound.js`) & Keyboard Cockpit (`src/public/assets/keys.js`)**: Subtle synthesized Web Audio API micro-chimes (`mention`, `proposal`, `done`, `alert`) with zero external audio files and a topbar mute toggle, paired with cross-OS `Mod+` keyboard navigation (`Mod+1..5`, `Mod+K`, `Mod+Shift+I`, `Mod+Shift+M`, `/`, `c`, `?`) and 1-click **Playbook** launcher cards.
11. **0-Second Interactive GitHub Pages Sandbox (`docs/index.html`, `docs/replay-demo.js`)**: Self-contained browser replay player with `1×`/`2×`/`4×` timeline scrubbing, live Swarm Radar synchronization, a clickable Proposal Approval Gate, and dark/light theme toggle — zero external dependencies and strict-CSP compliant.

## Technical Constraints

- Zero external fonts, icons, audio files, or CSS/JS dependencies.
- Strict Content Security Policy: `script-src 'self'; style-src 'self'` (no `unsafe-inline`), enforced in CI by `scripts/check-repo.mjs` across all HTML shells (`src/public/index.html`, `desktop/welcome/index.html`, `mobile/welcome/index.html`, `docs/index.html`).
- Zero undefined CSS custom properties (`var(--*)`), enforced automatically in CI by `scripts/check-repo.mjs` across all stylesheets (`app.css`, `startup.css`, `welcome.css`, `docs/site.css`).
- Responsive breakpoints: 3-column desktop (`>1120px`), slide-over roster drawer (`<=1120px`), wrapping mobile topbar + dual slide-over drawers + bottom view bar (`<=780px`, overflow-free down to `390px`).
- Respects `@media (prefers-reduced-motion: reduce)` across all pulsing notification rings, radar transitions, and scroll behaviors, and customizes browser surfaces (slim scrollbars, `::selection`, `caret-color`, `:focus-visible`).
