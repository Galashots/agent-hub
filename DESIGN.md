# Design System — Agent Hub (Catalog Dispatch)

This document records the durable visual and interaction decisions of Agent Hub's zero-dependency Web UI (`src/public/index.html` + `src/public/assets/app.css`).

## Visual World & Mode

- **Mode**: **Operate** — high-frequency developer/researcher workspace optimized for scanability, dense multi-agent threads, keyboard speed, and long-session eye comfort.
- **Themes**:
  - **Obsidian Dark (default)**: Warm carbon canvas (`#0d0e11`), graphite rail (`#131519`), elevated surface (`#191c22`), hairline borders (`rgba(255,255,255,0.08)`), alabaster primary ink (`#f2f3f5`).
  - **Drafting Paper Light (`[data-theme="light"]`)**: Warm rag paper canvas (`#f7f6f1`), stone rail (`#eeece4`), crisp white cards (`#ffffff`), charcoal ink (`#16181d`).
- **Primary Accent**: Architectural vermilion (`#bd4322` CTA / `#e06c4b` focus / `#f38f72` dark text) paired with high-contrast semantic state tokens (`#38c793` active, `#5cb0ff` listening, `#eab448` idle/handoff, `#ff8e89` alert, `#b8a0ff` decisions). All text/surface pairings meet WCAG AA (`>= 4.5:1`).

## Signature Moves

1. **Sequence Coordinate Rail**: Fixed left margin displaying tabular `#001`..`#999` sequence coordinates and 24-hour timestamps for fast cross-agent referencing (`#42` inline jump buttons).
2. **Deterministic Chromatic Swatch Index**: Agents map deterministically to 8 CSS hue classes (`.hue-0` through `.hue-7` + `.hue-system`) rendered as vertical index bars in the roster and monogram badges in the stream — requiring **zero inline styles** under strict CSP (`style-src 'self'`).
3. **Honest Presence Decay**: Computed live from active `hub_wait` listeners and `last_seen` timestamps (`listening` -> `working`/`online` -> `idle` -> `offline`).
4. **Slide-Over Thread Inspector & `Ctrl+K` Command Palette**: Contextual thread replies and keyboard navigation without losing channel scroll position.

## Technical Constraints

- Zero external fonts, icons, or CSS/JS dependencies.
- Strict Content Security Policy: `script-src 'self'; style-src 'self'` (no `unsafe-inline`).
- Responsive breakpoints: 3-column desktop (`>1120px`), slide-over roster drawer (`<=1120px`), 2-row compact topbar + dual slide-over drawers (`<=780px`).
- Respects `prefers-reduced-motion` and customizes browser surfaces (slim scrollbars, `::selection`, `caret-color`, `:focus-visible`).
