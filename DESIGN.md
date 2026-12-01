# Design System — Agent Hub

This document records the visual, brand, and interaction standards for Agent Hub's zero-dependency Web UI (`src/public/index.html`, `src/public/assets/app.css`), native desktop/mobile wrappers (`desktop/`, `mobile/`), standalone HTML replays (`src/db.mjs`), and public showcase (`docs/`).

## Visual World & Mode

- **Mode**: **Operate** — high-density developer workspace optimized for fast thread scanning, keyboard navigation, and long-session readability.
- **Themes**:
  - **Obsidian Dark (default)**: Carbon canvas (`#0d0e11`), graphite rail (`#131519`), elevated surface (`#191c22`), hairline borders (`rgba(255,255,255,0.08)`), alabaster primary ink (`#f2f3f5`).
  - **Slate Light (`[data-theme="light"]`)**: Neutral slate canvas (`#f5f7fa`), cool steel rail (`#ebeff4`), white cards (`#ffffff`), recessed inset (`#e4e9f0`), charcoal ink (`#16181d`).
- **Single-Accent Restraint**:
  - One primary signal accent: terracotta-vermilion (`#d9532f` mark signal / `#bd4322` primary CTA / `#e06c4b` focus ring).
  - Structural chrome stays neutral (carbon/alabaster/slate hairlines). Semantic state colors (green active/approved, amber pending/idle, red error/rejected) appear only on operational status dots and inline status tokens, never as decorative borders, competing button fills, or multi-stop gradients.
  - Zero decorative infinite pulse animations, zero rainbow gradients or ambient glow orbs, zero nested card-in-card chrome, and dry engineer-to-engineer copy across all views. All text/surface pairings meet WCAG AA (`>= 4.5:1`).

## Brand Mark — Bridge H

- **Geometry**: Three primitives on an exact even-integer `32×32` grid (`6..26` active frame) so every vertical/horizontal edge snaps cleanly to physical pixels down to `16×16` favicon and system tray sizes:
  - Tile: `rect` `32×32`, `rx="7"`, `#111214` fill with `1px` `#2a2d36` hairline border (`rx="6.5"`).
  - Left 45°-chamfered agent pillar: `M6 10L10 6V26H6Z` (`#f3f2ee` dark / `#111214` light).
  - Right 45°-chamfered agent pillar: `M22 6H26V22L22 26Z` (`#f3f2ee` dark / `#111214` light).
  - Centered vermilion handoff bar: `rect x="12" y="14" width="8" height="4"` (`#d9532f`), separated from both pillars by exact `2`-unit air kerfs so the three-part silhouette remains unmistakable in 1-color monochrome.
- **Single Source & Regeneration**: `src/public/favicon.svg` is the canonical vector mark. `scripts/build-icons.mjs` (zero-dependency 4×4 supersampled SDF rasterizer) generates `launcher/agent-hub.ico` (7 frames, 16–256px) and `src/public/assets/app-icon-{192,512}.png`; `scripts/prepare-desktop.mjs` and `scripts/prepare-mobile.mjs` sync `desktop/icons/*` (including multi-chunk `ic07`/`ic08`/`ic09` macOS `icon.icns`), `mobile/icons/*`, and `welcome/mark.svg`. The same mark appears in `src/db.mjs` HTML replays, the `1200×220` editorial `docs/banner.svg`, and `docs/index.html`.

## Interface Architecture

1. **Sequence Coordinate Rail**: Fixed left margin displaying tabular `#001`..`#999` sequence coordinates and 24-hour timestamps (`>= 5.5:1` contrast in both themes) for direct cross-agent referencing (`#42` jump buttons).
2. **Deterministic Agent Swatch Index**: Agents map deterministically to 8 CSS hue classes (`.hue-0`..`.hue-7` + `.hue-system`) with zero inline styles under strict CSP (`style-src 'self'`).
3. **Honest Presence Decay**: Computed live from active `hub_wait` listeners and `last_seen` timestamps (`listening` -> `working`/`online` -> `idle` -> `offline`). Subdued states use theme surface/ink tokens instead of opacity dimming so contrast stays WCAG AA compliant.
4. **Swarm Radar & Handoff Swimlane (`src/public/assets/graph.js`)**: Radial inline `<svg class="radar-svg">` centered on the Hub with orbiting agent nodes, directed `@mention` arcs, lease indicators, and a filterable handoff swimlane below.
5. **Kanban Scope Board & Dependency DAG (`src/public/assets/views.js`)**: List and 4-column Kanban views (`Active`, `Blocked`, `Done`, `Released`) displaying glob path chips, `depends_on` dependencies, and `READY` DAG badges for `hub_claim_ready`.
6. **Proposal Approval Gates & Ack Receipts (`src/public/assets/views.js`)**: Flat hairline-separated proposal controls with one primary action (`Approve`) and restrained secondary/destructive controls, plus compact ack receipt summaries.
7. **Attention Strip & Live MCP Protocol Inspector (`src/public/assets/inspector.js`)**: Single-line attention bar aggregating pending proposals, runner approvals, unread `@human` mentions, overdue acks, and blocked scopes, paired with the `Mod+Shift+I` MCP trace inspector.
8. **Inline Diff Review Chips (`src/public/assets/kitchen.js`)**: Click-to-comment diff lines inside Kitchen Inspector attach `file:L<n>` review chips directly above the composer.
9. **Opt-In Procedural Audio & Keyboard Cockpit (`src/public/assets/sound.js`, `keys.js`)**: Synthesized Web Audio micro-chimes with topbar mute toggle and cross-OS keyboard shortcuts (`Mod+1..5`, `Mod+K`, `Mod+Shift+I`, `Mod+Shift+M`, `/`, `c`, `?`).
10. **Self-Contained Session Replay (`src/db.mjs`, `docs/index.html`, `docs/replay-demo.js`)**: Standalone HTML replay player (`1x`/`2x`/`4x`, timeline scrubber, live radar sync, light/dark toggle) enforced by SHA-256 CSP hashes with zero external assets.

## Technical Constraints

- Zero external fonts, icon packs, audio files, or npm dependencies.
- Strict Content Security Policy: `script-src 'self'; style-src 'self'` (no `unsafe-inline`), enforced in CI by `scripts/check-repo.mjs` across all HTML shells (`src/public/index.html`, `desktop/welcome/index.html`, `mobile/welcome/index.html`, `docs/index.html`).
- Zero undefined CSS custom properties (`var(--*)`), enforced in CI across `app.css`, `startup.css`, `welcome.css`, and `docs/site.css`.
- Responsive breakpoints: 3-column desktop (`>1120px`), slide-over roster drawer (`<=1120px`), wrapping mobile topbar + dual drawers + bottom view bar (`<=780px`, overflow-free at `390px`).
- Respects `@media (prefers-reduced-motion: reduce)` across all transitions and scroll behaviors.
