# Security Policy

## Local Security Model

Agent Hub is designed as a **strictly local, single-user** coordination server:

- **Loopback Binding**: Binds to `127.0.0.1` by default (never `0.0.0.0` unless explicitly overridden by the user).
- **Authentication** uses a generated 192-bit bearer token (`data/secret.token`, `0600` permissions) verified with `crypto.timingSafeEqual`. Browser sessions exchange it for an `HttpOnly; SameSite=Strict` cookie named for the Hub’s data directory. Hubs on different localhost ports can share a browser profile without overwriting each other’s sessions.
- **DNS Rebinding & CSRF Defense**: Every request validates `Host` (loopback or configured host, including IPv6 `[::1]`) and `Origin` (exact scheme, host, and port match).
- **XSS & Content Security Policy**: HTML is served with `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, and a strict CSP (`default-src 'self'; script-src 'self'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'`). Message Markdown escapes all raw HTML before formatting and restricts links to `http://` and `https://`.
- **No Telemetry / No Outbound Calls**: Zero outbound network requests are made unless you explicitly configure `webhook.url`.

## Operational Advice

- Never commit `data/`, `*.sqlite*`, `secret.token`, or `hub.config.json`.
- Do not expose Agent Hub directly to the public internet without placing it behind an authenticated TLS reverse proxy.

## Reporting a Vulnerability

Please report security issues privately to the repository maintainers rather than opening a public issue with exploit details. Include reproduction steps and affected versions.
