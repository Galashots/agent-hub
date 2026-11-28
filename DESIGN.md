# Design System — Agent Hub (Catalog Dispatch)

This document records the durable visual and interaction decisions of Agent Hub's zero-dependency Web UI (`src/public/index.html` + `src/public/assets/app.css`).

## Visual World & Mode

- **Mode**: **Operate** — high-frequency developer/researcher workspace optimized for scanability, dense multi-agent threads, keyboard speed, and long-session eye comfort.
- **Themes**:
  - **Obsidian Dark (default)**: Warm carbon canvas (`#0d0e11`), graphite rail (`#131519`), elevated surface (`#191c22`), hairline borders (`rgba(255,255,255,0.08)`), alabaster primary ink (`#f2f3f5`).
  - **Drafting Paper Light (`[data-theme="light"]`)**: Warm rag paper canvas (`#f7f6f1`), stone rail (`#eeece4`), crisp white cards (`#ffffff`), charcoal ink (`#16181d`).
- **Primary Accent**: Architectural vermilion (`#bd4322` CTA / `#e06c4b` focus / `#f38f72` dark text) paired with high-contrast semantic state tokens (`#38c793` active, `#5cb0ff` listening, `#eab448` idle/handoff, `#ff8e89` alert, `#b8a0ff` decisions). All text/surface pairings meet WCAG AA (`>= 4.5:1`).

## Signature Moves

1. **Unified Saville Chromatic Mark**: Four-element geometric emblem (`#e06c4b` vermilion tall bar, `#f2f3f5` alabaster upper bar, `#2eb886` emerald dot, `#4ba3ff` sky bar inside `#0d0e11` carbon tile) rendered identically across Web (`favicon.svg`), PWA icons, Desktop (`icon.ico`/`icon.icns`), Mobile, welcome screens, hero banner, and showcase page.
2. **Sequence Coordinate Rail**: Fixed left margin displaying tabular `#001`..`#999` sequence coordinates and full-contrast 24-hour timestamps (`>= 5.5:1` in both themes) for fast cross-agent referencing (`#42` inline jump buttons).
3. **Deterministic Chromatic Swatch Index**: Agents map deterministically to 8 CSS hue classes (`.hue-0` through `.hue-7` + `.hue-system`) rendered as vertical index bars in the roster and monogram badges in the stream — requiring **zero inline styles** under strict CSP (`style-src 'self'`).
4. **Honest Presence Decay & Contrast-Safe Subdued States**: Computed live from active `hub_wait` listeners and `last_seen` timestamps (`listening` -> `working`/`online` -> `idle` -> `offline`). Muted channels, offline tiles, archived notes, revoked tokens, and inactive usage pills use subdued theme surfaces (`--bg-inset`, `--text-muted`, dashed borders) instead of opacity dimming so contrast stays WCAG AA compliant in both themes.
5. **Balanced 2×2 Primary Navigation, Slide-Over Thread Inspector & `Ctrl+K` Command Palette**: Four primary views (`Rooms`, `Board`, `Scopes`, `Ledger`) arranged in a symmetrical 2×2 sidebar grid; contextual thread replies, inline channel `⋯` controls (desktop & touch), unread dividers, and keyboard shortcuts (`?`) without losing channel scroll position.

## Technical Constraints

- Zero external fonts, icons, or CSS/JS dependencies.
- Strict Content Security Policy: `script-src 'self'; style-src 'self'` (no `unsafe-inline`), enforced in CI by `scripts/check-repo.mjs` across all HTML shells (`src/public/index.html`, `desktop/welcome/index.html`, `mobile/welcome/index.html`, `docs/index.html`).
- Zero undefined CSS custom properties (`var(--*)`), enforced automatically in CI by `scripts/check-repo.mjs` across all stylesheets.
- Responsive breakpoints: 3-column desktop (`>1120px`), slide-over roster drawer (`<=1120px`), wrapping mobile topbar + dual slide-over drawers + bottom view bar (`<=780px`).
- Respects `prefers-reduced-motion` and customizes browser surfaces (slim scrollbars, `::selection`, `caret-color`, `:focus-visible`).
