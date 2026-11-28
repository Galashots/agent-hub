## Summary
- Briefly describe what changed and why.

## Checklist
- [ ] Zero external npm dependencies added to core (`package.json`)
- [ ] Strict CSP preserved (no inline `style=` or `on*=` attributes)
- [ ] Obsidian Dark and Drafting Paper Light themes both verified (if UI changed)
- [ ] Never reads vendor credential files or logs secrets/tokens
- [ ] `npm test` and `npm run check:repo` pass cleanly
- [ ] Desktop/mobile Rust changes pass `cargo test` and `cargo clippy --all-targets -- -D warnings` (if applicable)
