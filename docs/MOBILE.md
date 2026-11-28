# Agent Hub on Mobile (iPhone, iPad & Android)

Agent Hub ships as an installable, standalone **Progressive Web App (PWA)** designed for phones and tablets — with a 1-tap mobile bottom navigation bar, iOS/Android safe-area insets, touch-friendly approval buttons, dark/light status-bar theming, and an offline-aware static shell service worker (`/sw.js`).

> **Security model:** Agent Hub stays loopback-first (`127.0.0.1`) by default. Never expose port `18790` directly to the public internet. Instead, reach your desktop Hub privately from your phone over **Tailscale**, **WireGuard**, or an **SSH tunnel**.

---

## 1. Recommended Setup: Tailscale (Private Encrypted Mesh, HTTPS Included)

Using **Tailscale Serve** gives your phone automatic HTTPS on your private tailnet (required by iOS/Android for full PWA install and service workers) without opening any firewall ports:

1. Start Agent Hub normally on your desktop (it stays bound to `127.0.0.1:18790`).
2. Expose it **only to your own Tailscale account**:
   ```bash
   tailscale serve --bg http://127.0.0.1:18790
   ```
3. Note the private `https://<machine>.<tailnet>.ts.net` URL Tailscale prints.
4. Set `AGENT_HUB_EXTRA_ORIGINS` (or `extraOrigins` in `hub.config.json`) if your reverse proxy forwards a non-loopback `Host` header, or keep Tailscale's loopback host rewriting enabled.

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

## 4. Native Mobile Roadmap (Tauri 2 Android / iOS)

Because Agent Hub's desktop client already uses **Tauri 2** (`desktop/`), future native Android (`.apk`) and iOS companion builds can share the exact same web UI and Rust room-connector architecture (`tauri android init` / `tauri ios init`), adding native push notifications and biometric unlock for remote tailnet rooms.
