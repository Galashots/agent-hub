// Opt-in Out-of-Band Push Webhooks (strictly OFF by default, zero external dependencies).
// Supports ntfy, Discord, Slack, Telegram, and Generic JSON webhooks with strict SSRF URL guards,
// DNS-rebinding private-IP checks, 5-second AbortSignal timeouts, and secret redaction.
import dns from 'node:dns';
import net from 'node:net';
import { statusError } from './db.mjs';
import { redactSecrets } from './runners/schema.mjs';

export const WEBHOOK_KINDS = Object.freeze(['ntfy', 'discord', 'slack', 'telegram', 'generic']);
export const WEBHOOK_EVENTS = Object.freeze(['proposal', 'blocked', 'budget', 'mention']);
export const WEBHOOK_TOKEN_KEY = 'webhook.token';
const WEBHOOK_TIMEOUT_MS = 5000;

const BLOCKED_HOSTNAMES = new Set([
  'metadata.google.internal',
  'metadata',
  'instance-data',
  'metadata.aws.internal',
]);

export function isLoopbackHostname(rawHost) {
  const h = String(rawHost || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '127.0.0.1' || h === '::1';
}

function isPrivateIpv4(ip) {
  const parts = ip.split('.').map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud IMDS
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 0 && parts[2] === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
  if (a >= 224) return true; // multicast & reserved
  return false;
}

export function isPrivateOrReservedIp(rawIp) {
  const ip = String(rawIp || '').trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  const ipVer = net.isIP(ip);
  if (ipVer === 4) return isPrivateIpv4(ip);
  if (ipVer === 6) {
    if (ip === '::' || ip === '::1') return true;
    // IPv4-mapped IPv6 (e.g. ::ffff:169.254.169.254 or ::ffff:a9fe:a9fe)
    const mappedDotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
    if (mappedDotted) return isPrivateIpv4(mappedDotted[1]);
    const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip);
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16);
      const lo = parseInt(mappedHex[2], 16);
      return isPrivateIpv4(`${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`);
    }
    const firstHextet = parseInt(ip.split(':')[0] || '0', 16);
    if (!Number.isFinite(firstHextet)) return true;
    if ((firstHextet & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((firstHextet & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((firstHextet & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    if ((firstHextet & 0xffc0) === 0xfec0) return true; // deprecated site-local
    return false;
  }
  return false;
}

/**
 * Strict SSRF guard for webhook URLs:
 * - Allows ONLY https:// for public non-private hosts, OR http(s)://127.0.0.1 / localhost / [::1] for local testing.
 * - Rejects file://, ftp://, plain http:// to non-loopback hosts, RFC1918 private IPs,
 *   169.254.x.x link-local / cloud IMDS, IPv6 ULA/link-local/mapped-private, and *.internal metadata domains.
 */
export function validateWebhookUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) throw statusError(400, 'Webhook URL is required');
  if (s.length > 1000 || /[\r\n\0\s]/.test(s)) {
    throw statusError(400, 'Webhook URL contains invalid characters or exceeds length limit');
  }
  let parsed;
  try {
    parsed = new URL(s);
  } catch {
    throw statusError(400, 'Invalid webhook URL');
  }
  const proto = parsed.protocol.toLowerCase();
  if (proto !== 'https:' && proto !== 'http:') {
    throw statusError(400, 'Webhook URL must use https:// (or http://localhost / http://127.0.0.1 for local testing)');
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) throw statusError(400, 'Webhook URL must include a hostname');

  const loopback = isLoopbackHostname(host);
  if (proto === 'http:' && !loopback) {
    throw statusError(400, 'Plain http:// webhook URLs are only allowed for localhost / 127.0.0.1; use https://');
  }
  if (!loopback) {
    if (BLOCKED_HOSTNAMES.has(host) || host.endsWith('.internal') || host.endsWith('.local')) {
      throw statusError(400, `Webhook host '${host}' is blocked by SSRF guard`);
    }
    if (net.isIP(host) && isPrivateOrReservedIp(host)) {
      throw statusError(400, `Webhook IP '${host}' is private or link-local and blocked by SSRF guard`);
    }
  }
  return parsed.toString();
}

export function validateWebhookConfigInput(input = {}, existing = {}, { hasStoredToken = false } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw statusError(400, 'Webhook configuration must be an object');
  }
  const enabled = input.enabled !== undefined ? Boolean(input.enabled) : Boolean(existing.enabled);
  const rawKind = input.kind !== undefined ? String(input.kind || '').trim().toLowerCase() : existing.kind || 'ntfy';
  if (!WEBHOOK_KINDS.includes(rawKind)) {
    throw statusError(400, `kind must be one of: ${WEBHOOK_KINDS.join(', ')}`);
  }

  let url = input.url !== undefined ? String(input.url || '').trim() : String(existing.url || '').trim();
  const chatId = input.chat_id !== undefined ? String(input.chat_id || '').trim() : String(existing.chat_id || '').trim();
  if (chatId && !/^-?[a-zA-Z0-9_@.-]{1,64}$/.test(chatId)) {
    throw statusError(400, 'chat_id must be 1-64 alphanumeric, _, -, @, or . characters');
  }

  let events = Array.isArray(existing.events) ? existing.events : [...WEBHOOK_EVENTS];
  if (input.events !== undefined) {
    if (!Array.isArray(input.events)) throw statusError(400, 'events must be an array');
    events = [...new Set(input.events.map((e) => String(e || '').trim().toLowerCase()).filter((e) => WEBHOOK_EVENTS.includes(e)))];
  }

  const clearToken = input.clear_token === true || input.token === null;
  const rawToken = typeof input.token === 'string' ? input.token.trim() : '';
  const nextToken = rawToken || null;
  const effectiveHasToken = clearToken ? false : Boolean(nextToken || hasStoredToken);

  if (rawKind === 'telegram' && !url && enabled && effectiveHasToken) {
    url = 'https://api.telegram.org';
  }
  if (url) {
    url = validateWebhookUrl(url);
  } else if (enabled) {
    throw statusError(400, 'Webhook URL is required when push webhooks are enabled');
  }
  if (enabled && rawKind === 'telegram' && !chatId) {
    throw statusError(400, 'Telegram webhooks require chat_id');
  }

  return {
    config: {
      enabled,
      kind: rawKind,
      url,
      chat_id: chatId,
      events,
    },
    nextToken,
    clearToken,
  };
}

function buildProviderRequest({ kind, url, token = '', chat_id = '', event, title, body, hubName, details = {} }) {
  const safeTitle = redactSecrets(String(title || `Agent Hub · ${event}`)).slice(0, 200);
  const safeBody = redactSecrets(String(body || '')).slice(0, 2000);
  const ts = new Date().toISOString();

  if (kind === 'ntfy') {
    const priority = event === 'budget' || event === 'blocked' ? 'high' : 'default';
    const headers = {
      'Content-Type': 'text/plain; charset=utf-8',
      Title: safeTitle.replace(/[\r\n]+/g, ' '),
      Priority: priority,
      Tags: `agent-hub,${event}`,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };
    return { targetUrl: url, headers, payload: safeBody || safeTitle };
  }

  if (kind === 'discord') {
    const colorMap = { proposal: 0x3b9eff, blocked: 0xe06c4b, budget: 0xd49b35, mention: 0x2eb886, test: 0x3b9eff };
    return {
      targetUrl: url,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      payload: JSON.stringify({
        username: hubName || 'Agent Hub',
        embeds: [
          {
            title: safeTitle,
            description: safeBody || safeTitle,
            color: colorMap[event] ?? 0x3b9eff,
            timestamp: ts,
            footer: { text: `${hubName || 'Agent Hub'} · ${event}` },
          },
        ],
      }),
    };
  }

  if (kind === 'slack') {
    return {
      targetUrl: url,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      payload: JSON.stringify({
        text: `*${safeTitle}*\n${safeBody}`.trim(),
      }),
    };
  }

  if (kind === 'telegram') {
    let targetUrl = url || 'https://api.telegram.org';
    const parsed = new URL(targetUrl);
    if (!/\/sendMessage\/?$/i.test(parsed.pathname)) {
      if (!token) throw statusError(400, 'Telegram bot token is required unless full sendMessage URL is supplied');
      const base = targetUrl.replace(/\/+$/, '');
      targetUrl = `${base}/bot${encodeURIComponent(token)}/sendMessage`;
    }
    return {
      targetUrl,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      payload: JSON.stringify({
        chat_id,
        text: `${safeTitle}\n\n${safeBody}`.trim(),
        disable_web_page_preview: true,
      }),
    };
  }

  // Generic JSON webhook
  let safeDetails = details;
  if (details && typeof details === 'object') {
    try {
      safeDetails = JSON.parse(redactSecrets(JSON.stringify(details)).replace(/\/bot[^/\s"]+/gi, '/bot[redacted]'));
    } catch {
      safeDetails = {};
    }
  }
  return {
    targetUrl: url,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...(token ? { Authorization: `Bearer ${token}`, 'X-Hub-Webhook-Token': token } : {}),
    },
    payload: JSON.stringify({
      event,
      hub_name: hubName || 'Agent Hub',
      title: safeTitle,
      body: safeBody,
      timestamp: ts,
      details: safeDetails,
    }),
  };
}

export async function assertResolvedHostSafe(rawUrl) {
  const parsed = new URL(rawUrl);
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (isLoopbackHostname(host) || net.isIP(host)) return;
  const records = await dns.promises.lookup(host, { all: true });
  for (const rec of records || []) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw statusError(400, `Webhook host '${host}' resolved to private/link-local IP and was blocked by SSRF guard`);
    }
  }
}

export async function sendWebhookNotification({
  config,
  token = '',
  event = 'test',
  title = '',
  body = '',
  hubName = 'Agent Hub',
  details = {},
  fetchImpl = null,
} = {}) {
  const kind = String(config?.kind || 'ntfy').toLowerCase();
  if (!WEBHOOK_KINDS.includes(kind)) {
    throw statusError(400, `Unsupported webhook kind '${kind}'`);
  }
  const baseUrl = config?.url || (kind === 'telegram' ? 'https://api.telegram.org' : '');
  const validatedUrl = validateWebhookUrl(baseUrl);
  if (kind === 'telegram' && !config?.chat_id) {
    throw statusError(400, 'Telegram webhooks require chat_id');
  }

  const { targetUrl, headers, payload } = buildProviderRequest({
    kind,
    url: validatedUrl,
    token,
    chat_id: config?.chat_id || '',
    event,
    title,
    body,
    hubName,
    details,
  });

  // Re-validate final URL and enforce DNS-rebinding check on real network dispatches
  validateWebhookUrl(targetUrl);
  if (!fetchImpl) {
    await assertResolvedHostSafe(targetUrl);
  }

  const doFetch = fetchImpl || globalThis.fetch;
  try {
    const res = await doFetch(targetUrl, {
      method: 'POST',
      headers,
      body: payload,
      redirect: 'error',
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
    });
    if (!res.ok) {
      return {
        ok: false,
        kind,
        status: res.status,
        error: `Webhook endpoint returned HTTP ${res.status}`,
      };
    }
    return {
      ok: true,
      kind,
      status: res.status,
      delivered: true,
    };
  } catch (err) {
    const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    const safeErr = redactSecrets(String(err?.message || err))
      .replace(/\/bot[^/\s]+/gi, '/bot[redacted]')
      .slice(0, 240);
    return {
      ok: false,
      kind,
      status: 0,
      error: isTimeout ? 'Webhook request timed out after 5s' : safeErr,
    };
  }
}
