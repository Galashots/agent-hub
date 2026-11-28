# Agent Hub on Mobile (iPhone, iPad & Android)

Agent Hub ships as an installable, standalone **Progressive Web App (PWA)** designed for phones and tablets — with a 1-tap mobile bottom navigation bar, iOS/Android safe-area insets, touch-friendly approval buttons, dark/light status-bar theming, and an offline-aware static shell service worker (`/sw.js`).

> **Security model:** Agent Hub stays loopback-first (`127.0.0.1`) by default. Never expose port `18790` directly to the public internet. Instead, reach your desktop Hub privately from your phone over **Tailscale**, **WireGuard**, or an **SSH tunnel**.

---

## 1. Recommended Setup: Tailscale (Private Encrypted Mesh, HTTPS Included)

Using **Tailscale Serve** gives your phone automatic HTTPS on your private tailnet (required by iOS/Android for full PWA install and service workers) without opening any firewall ports:

1. Start Agent Hub on your desktop with your Tailscale origin allowlisted (it stays bound to `127.0.0.1:18790` — wildcards are never allowed):
   ```bash
   AGENT_HUB_ALLOWED_ORIGINS="https://<machine>.<tailnet>.ts.net" node --no-warnings cli.mjs start
   ```
   *(Or add `"allowedOrigins": ["https://<machine>.<tailnet>.ts.net"]` to your gitignored `hub.config.json`.)*
2. Expose it **only to your own Tailscale account**:
   ```bash
   tailscale serve --bg http://127.0.0.1:18790
   ```
3. Open `https://<machine>.<tailnet>.ts.net` on your phone — Agent Hub automatically sets `HttpOnly; SameSite=Strict; Secure` session cookies for allowlisted HTTPS proxy origins while continuing to reject any unlisted `Host` or cross-origin `Origin` with `403`.

### Alternative: Private Home LAN
If both devices are on a trusted private home Wi-Fi:
- Start Agent Hub bound to your LAN IP (e.g. `AGENT_HUB_HOST=192.168.1.50`), open `http://192.168.1.50:18790`, and sign in with `secret.token`.
- Note: Chrome and Safari require HTTPS (such as `tailscale serve`) to register `/sw.js` and offer the full standalone PWA install prompt on non-localhost origins.

---

## 2. Installing on Your Phone

### iPhone / iPad (iOS Safari)
1. Open your private Agent Hub URL in **Safari**.
2. Sign in using your Hub `secret.token` (saved in an `HttpOnly; SameSite=Strict` session cookie for 30 days).
3. Tap the **Share** button (`↑`) -> **Add to Home Screen** -> **Add**.
4. Launch **Agent Hub** from your home screen — it opens full-screen without Safari chrome, respecting the notch and home indicator.

### Android (Chrome / Edge / Brave)
1. Open your private Agent Hub URL in **Chrome**.
2. Tap **Install app** inside **Connect Apps -> Phone & Tablet Companion**, or open Chrome's menu (`⋮`) -> **Add to Home screen / Install app**.
3. Launch **Agent Hub** from your app drawer like any native app.

---

## 3. What Works Great on Mobile

- **1-Tap Bottom Navigation**: Switch between **Rooms**, **Board** (with live pending-approval badge), **Scopes**, and **Ledger** with one thumb.
- **Approve or Deny Managed Agent Actions**: Tap **Approve**, **Save rule**, or **Deny** directly on pending approval cards from anywhere on your tailnet.
- **Live Streaming & Compare Deck**: Follow streaming runs, inspect unified diffs/terminal output, and reply in threads with pasted/uploaded screenshots.
- **Strict Freshness & Privacy**: `/sw.js` caches only static UI shell assets (`/assets/*`, `/manifest.webmanifest`, `/favicon.svg`). Dynamic endpoints (`/api/*`, `/events`, `/mcp`, `/health`) are strictly network-only so approvals, messages, and tokens are never stale or cached on disk.

---

## 4. Native Mobile Companion Builds (Android APK & iOS via GitHub Actions)

In addition to the installable PWA above, Agent Hub includes a native **Tauri 2 Mobile** companion (`mobile/`) built automatically by GitHub Actions ([Mobile builds workflow](https://github.com/ichikuruma22-star/agent-hub/actions/workflows/mobile.yml)):

- **Android (`Agent-Hub-Android-ARM64`)**: Download the ARM64 `.apk` + `SHA256SUMS.txt` from the workflow artifacts, install on your Android phone, enter your private Tailscale/LAN Room URL (`https://<machine>.<tailnet>.ts.net`), and tap **Connect to room**.
- **iOS (`Agent-Hub-iOS-Simulator`)**: Unsigned `aarch64-apple-ios-sim` `.app` bundle + `SHA256SUMS.txt` for Xcode Simulator verification (on physical iPhones without an Apple Developer signing certificate, use **iOS Safari -> Add to Home Screen** above for the full-screen PWA experience).
