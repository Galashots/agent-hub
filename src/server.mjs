import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { URL, fileURLToPath } from 'node:url';
import { AgentBusBridge } from './bridge.mjs';
import {
  VERSION,
  ensureDataDir,
  loadConfig,
  loadOrCreateToken,
  normalizeAgent,
  normalizeChannel,
  nowIso,
  timingSafeTokenEqual,
} from './config.mjs';
import { HubDB } from './db.mjs';
import { MAX_SCREENSHOTS, MAX_SCREENSHOT_BYTES, MAX_GALLERY_BYTES } from './public/assets/chat-images.js';
import { desktopInventoryFile, readDesktopClients } from './desktop-clients.mjs';
import { executeTool, handleMcpRpc } from './mcp-core.mjs';
import { RunnerManager } from './runners/manager.mjs';

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MCP_SESSION_TTL_MS = 24 * 60 * 60 * 1000;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const BASE_SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
};

const STRICT_HTML_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "connect-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "manifest-src 'self'",
  "worker-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function decodeScreenshot(base64) {
  if (typeof base64 !== 'string' || !base64.length) throw new HttpError(400, 'Missing screenshot data');
  if (base64.length > 4 * Math.ceil(MAX_SCREENSHOT_BYTES / 3)) throw new HttpError(413, 'Screenshot exceeds 8 MB');
  const image = Buffer.from(base64, 'base64');
  if (image.length > MAX_SCREENSHOT_BYTES) throw new HttpError(413, 'Screenshot exceeds 8 MB');
  if (image.toString('base64') !== base64) throw new HttpError(400, 'Invalid screenshot data');
  if (image.length >= 45 && image.readUInt32BE(0) === 0x89504e47 && image.readUInt32BE(4) === 0x0d0a1a0a &&
      image.toString('ascii', 12, 16) === 'IHDR' && image.toString('ascii', image.length - 8, image.length - 4) === 'IEND') {
    return { mime: 'image/png', image };
  }
  if (image.length >= 4 && image[0] === 0xff && image[1] === 0xd8 && image[2] === 0xff && image.readUInt16BE(image.length - 2) === 0xffd9) {
    return { mime: 'image/jpeg', image };
  }
  if (image.length >= 26 && ['GIF87a', 'GIF89a'].includes(image.toString('latin1', 0, 6)) &&
      image.readUInt16LE(6) > 0 && image.readUInt16LE(8) > 0 && image.at(-1) === 0x3b) {
    return { mime: 'image/gif', image };
  }
  if (image.length >= 24 && image.toString('latin1', 0, 4) === 'RIFF' &&
      image.readUInt32LE(4) === image.length - 8 && image.toString('latin1', 8, 12) === 'WEBP' &&
      ['VP8 ', 'VP8L', 'VP8X'].includes(image.toString('latin1', 12, 16)) &&
      image.readUInt32LE(16) > 0 && image.readUInt32LE(16) <= image.length - 20) {
    return { mime: 'image/webp', image };
  }
  throw new HttpError(400, 'Choose a PNG, JPEG, GIF or WebP image');
}

function parseCookies(header) {
  const out = new Map();
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const key = part.slice(0, idx).trim();
      if (!key) continue;
      const rawVal = part.slice(idx + 1).trim();
      try {
        out.set(key, decodeURIComponent(rawVal));
      } catch {
        out.set(key, rawVal);
      }
    }
  }
  return out;
}

function readJsonBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let failed = false;
    req.on('data', (chunk) => {
      if (failed) return;
      total += chunk.length;
      if (total > limit) {
        failed = true;
        reject(new HttpError(413, 'Request body too large'));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (failed) return;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        const parsed = JSON.parse(raw);
        if (parsed === null || typeof parsed !== 'object') {
          return reject(new HttpError(400, 'JSON payload must be an object or array'));
        }
        resolve(parsed);
      } catch {
        reject(new HttpError(400, 'Invalid JSON payload'));
      }
    });
    req.on('error', (err) => {
      if (!failed) reject(err);
    });
  });
}

function sendJson(res, status, data, extraHeaders = {}) {
  if (res.writableEnded) return;
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    ...BASE_SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(payload);
}

function sendText(res, status, text, contentType = 'text/plain; charset=utf-8', extraHeaders = {}) {
  if (res.writableEnded) return;
  res.writeHead(status, {
    ...BASE_SECURITY_HEADERS,
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(text);
}

export function createHubServer(options = {}) {
  const config = loadConfig(options);
  const host = config.host;
  const port = config.port;
  const db = new HubDB(config.dbPath, {
    aliases: config.aliases,
    defaultHuman: config.defaultHuman,
    presence: config.presence,
  });
  const token = options.token || loadOrCreateToken(config);
  const uiBuildHash = (() => {
    const h = crypto.createHash('sha256').update(String(VERSION));
    for (const rel of ['index.html', 'assets/app.js', 'assets/app.css']) {
      try {
        h.update('\0');
        h.update(fs.readFileSync(path.join(config.publicDir, rel)));
      } catch {
        /* ignore missing fixture asset */
      }
    }
    return h.digest('hex').slice(0, 12);
  })();
  const sessionSecret = crypto.createHash('sha256').update(`session:${token}`).digest('hex');
  // Browsers share cookies across ports. The data folder identifies this Hub even when its preview port changes.
  const folder = config.dataDir;
  const instance = crypto.createHash('sha256').update(process.platform === 'win32' ? folder.toLowerCase() : folder).digest('hex').slice(0, 20);
  const cookieName = `ahub_session_${instance}`;

  const baseHubName = config.hubName;
  const baseDefaultHuman = config.defaultHuman;
  const baseMaxHops = config.runners.maxHops;
  const initialSettings = db.getHubSettings();
  if (initialSettings.hubName) config.hubName = initialSettings.hubName;
  if (initialSettings.defaultHuman) {
    config.defaultHuman = initialSettings.defaultHuman;
    db.defaultHuman = initialSettings.defaultHuman;
  }
  if (initialSettings.maxHops) config.runners.maxHops = initialSettings.maxHops;

  if (options.seed !== false) {
    db.seedWorkspace(config);
  }

  const sseClients = new Map();
  const mcpStreams = new Set();
  const waiters = new Set();
  const mcpSessions = new Map();
  let serverPort = port;

  function getActiveWaiters() {
    const set = new Set();
    for (const w of waiters) set.add(w.agent);
    return set;
  }

  function broadcastEvent(event, data, eventId = null, ownerOnly = false) {
    const idPrefix = eventId != null ? `id: ${eventId}\n` : '';
    const chunk = `${idPrefix}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const [res, actor] of sseClients) {
      if (ownerOnly && actor !== 'human') continue;
      try {
        res.write(chunk);
      } catch {
        sseClients.delete(res);
      }
    }
  }

  function broadcastNewMessage(message, wake) {
    broadcastEvent('message', message, message.seq);
    const owner = config.defaultHuman;
    if (wake && message.sender !== owner && (message.mentions.includes(owner) || message.to.includes(owner))) {
      const { seq, channel, sender } = message;
      broadcastEvent('owner_mention', { seq, channel, sender }, null, true);
    }
  }

  function matchesWaiter(msg, w) {
    if (msg.seq <= w.since_seq) return false;
    if (msg.sender === w.agent) return false;
    if (w.channel && msg.channel !== w.channel) return false;
    if (db.isAgentRemoved(w.agent)) return false;
    if (db.getAgentExcludedChannels(w.agent).has(msg.channel)) return false;
    if (w.mentions_only) {
      return (
        msg.mentions.includes(w.agent) ||
        msg.to.includes(w.agent) ||
        msg.meta?.mention_all === true
      );
    }
    return true;
  }

  function abortWaitersForAgent(agentId, { channel = null } = {}) {
    const norm = normalizeAgent(agentId, config.aliases);
    const normCh = channel ? normalizeChannel(channel) : null;
    let changed = false;
    for (const w of [...waiters]) {
      if (w.agent !== norm) continue;
      if (normCh && w.channel !== normCh) continue;
      changed = true;
      w.resolve({
        woke: false,
        removed: true,
        ...(normCh ? { channel: normCh } : {}),
        latest_seq: db.getLatestSeq(),
        messages: [],
      });
    }
    if (changed) {
      broadcastEvent('agents_updated', { agents: db.listAgents(getActiveWaiters()) });
    }
  }

  function notifyWaiters(msg) {
    let wokeAny = false;
    for (const w of [...waiters]) {
      if (matchesWaiter(msg, w)) {
        clearTimeout(w.timer);
        if (w.onAbort && w.signal) w.signal.removeEventListener('abort', w.onAbort);
        waiters.delete(w);
        wokeAny = true;
        const excluded = db.getAgentExcludedChannels(w.agent);
        const pending = db
          .readMessages({
            since_seq: w.since_seq,
            channel: w.channel,
            delivered_for: w.mentions_only ? w.agent : null,
            limit: 50,
          })
          .filter((m) => m.sender !== w.agent && !excluded.has(m.channel));
        w.resolve({
          woke: true,
          latest_seq: db.getLatestSeq(),
          messages: pending.length ? pending : [msg],
        });
      }
    }
    if (wokeAny) {
      broadcastEvent('agents_updated', { agents: db.listAgents(getActiveWaiters()) });
    }
  }

  function waitForMessages({ agent, since_seq, channel = null, mentions_only = true, timeoutMs = 60000, signal = null }) {
    const normAgent = normalizeAgent(agent, config.aliases);
    db.assertAgentAllowed(normAgent, channel);
    db.touchAgent(normAgent, 'waiting');
    broadcastEvent('agents_updated', { agents: db.listAgents(getActiveWaiters()) });

    const excluded = db.getAgentExcludedChannels(normAgent);
    const existing = db
      .readMessages({
        since_seq,
        channel,
        delivered_for: mentions_only ? normAgent : null,
        limit: 50,
      })
      .filter((m) => m.sender !== normAgent && !excluded.has(m.channel));

    if (existing.length > 0) {
      db.touchAgent(normAgent, 'online');
      broadcastEvent('agents_updated', { agents: db.listAgents(getActiveWaiters()) });
      return Promise.resolve({
        woke: true,
        latest_seq: db.getLatestSeq(),
        messages: existing,
      });
    }

    if (signal?.aborted) {
      db.touchAgent(normAgent, 'online');
      broadcastEvent('agents_updated', { agents: db.listAgents(getActiveWaiters()) });
      return Promise.resolve({ woke: false, aborted: true, latest_seq: db.getLatestSeq(), messages: [] });
    }

    return new Promise((resolve) => {
      let settled = false;
      const finish = (val, nextStatus) => {
        if (settled) return;
        settled = true;
        clearTimeout(waiter.timer);
        waiters.delete(waiter);
        if (signal && waiter.onAbort) signal.removeEventListener('abort', waiter.onAbort);
        db.touchAgent(normAgent, nextStatus);
        broadcastEvent('agents_updated', { agents: db.listAgents(getActiveWaiters()) });
        resolve(val);
      };

      const waiter = {
        agent: normAgent,
        since_seq,
        channel,
        mentions_only,
        signal,
        resolve: (val) => finish(val, 'online'),
        timer: null,
        onAbort: null,
      };

      waiter.timer = setTimeout(() => {
        finish(
          {
            woke: false,
            timeout: true,
            latest_seq: db.getLatestSeq(),
            messages: [],
          },
          'idle',
        );
      }, timeoutMs);

      if (signal) {
        waiter.onAbort = () => {
          finish(
            {
              woke: false,
              aborted: true,
              latest_seq: db.getLatestSeq(),
              messages: [],
            },
            'online',
          );
        };
        signal.addEventListener('abort', waiter.onAbort, { once: true });
      }

      waiters.add(waiter);
      broadcastEvent('agents_updated', { agents: db.listAgents(getActiveWaiters()) });
    });
  }

  let bridge = null;
  let runner = null;

  function routeToRunners(message) {
    if (!runner) return;
    try {
      runner.onMessage(message);
    } catch (err) {
      console.error('[agent-hub] runner routing failed:', err?.message || err);
    }
  }

  function postAndBroadcast({ wake = true, forceWake = false, ...msgParams }) {
    const message = db.postMessage(msgParams);
    let bus_delivered = [];
    if (wake && bridge) {
      if (bridge.enabled) {
        bus_delivered = bridge.emitWakeFiles(message, { forceWake });
      }
      if (message.mentions.length > 0 || (message.to || []).length > 0 || message.meta?.mention_all) {
        bridge.dispatchWebhook('mention', message);
      }
      if (message.kind === 'alert' || message.kind === 'handoff') {
        bridge.dispatchWebhook(message.kind, message);
      }
    }
    broadcastNewMessage(message, wake);
    broadcastEvent('agents_updated', { agents: db.listAgents(getActiveWaiters()) });
    notifyWaiters(message);
    routeToRunners(message);
    return { message, bus_delivered };
  }

  bridge = new AgentBusBridge(
    db,
    (importedMsg, { initial }) => {
      if (!initial) {
        broadcastNewMessage(importedMsg, true);
        notifyWaiters(importedMsg);
        routeToRunners(importedMsg);
      }
    },
    {
      aliases: config.aliases,
      defaultHuman: config.defaultHuman,
      busDir: config.bridge.dir,
      enabled: config.bridge.enabled,
      pollMs: config.bridge.pollMs,
      routingRules: config.bridge.routingRules,
      wakeableAgents: config.bridge.wakeableAgents,
      cliCommand: config.bridge.cliCommand,
      webhook: config.webhook,
      getActiveWaiters,
    },
  );

  const runtime = {
    db,
    config,
    bridge,
    postAndBroadcast,
    waitForMessages,
    broadcastEvent,
    getActiveWaiters,
    runner: null,
  };

  if (config.runners.enabled) {
    runner = new RunnerManager(runtime, {
      token,
      getBaseUrl: () => `http://${host}:${serverPort}`,
      maxHops: config.runners.maxHops,
      sessionFactory: options.runnerSessionFactory || null,
      env: options.runnerEnv || process.env,
      keychain: options.runnerKeychain || undefined, // tests: an in-memory keychain
    });
    runtime.runner = runner;
  }

  const allowedOriginSet = new Set();
  const allowedHostPorts = new Set();
  const allowedHttpsHosts = new Set();
  for (const rawOrigin of config.allowedOrigins || []) {
    try {
      const u = new URL(rawOrigin);
      allowedOriginSet.add(u.origin);
      const normPort = u.port || (u.protocol === 'https:' ? '443' : '80');
      const hostKey = `${u.hostname.toLowerCase()}:${normPort}`;
      allowedHostPorts.add(hostKey);
      // Reverse proxies like `tailscale serve` may send `Host: <name>.ts.net` without `:443`
      if (!u.port) allowedHostPorts.add(u.hostname.toLowerCase());
      if (u.protocol === 'https:') {
        allowedHttpsHosts.add(hostKey);
        if (!u.port) allowedHttpsHosts.add(u.hostname.toLowerCase());
      }
    } catch {
      /* already validated in config */
    }
  }

  function isLoopbackHost(hostname) {
    return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]' || hostname === '::1';
  }

  function isValidHost(req) {
    const h = (req.headers.host || '').trim();
    if (!h) return req.httpVersionMajor < 1 || (req.httpVersionMajor === 1 && req.httpVersionMinor === 0);
    try {
      const parsed = new URL(`http://${h}`);
      const hostname = parsed.hostname.toLowerCase();
      if (isLoopbackHost(hostname)) return true;
      if (host !== '127.0.0.1' && hostname === host.toLowerCase()) return true;
      if (parsed.port) {
        if (allowedHostPorts.has(`${hostname}:${parsed.port}`)) return true;
      } else if (allowedHostPorts.has(hostname)) {
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  function isValidOrigin(req) {
    const origin = req.headers.origin;
    if (!origin) return true; // Non-browser clients (CLI, MCP, scripts)
    try {
      const u = new URL(origin);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
      if (allowedOriginSet.has(u.origin)) return true;
      const hostname = u.hostname.toLowerCase();
      const okHost = isLoopbackHost(hostname) || (host !== '127.0.0.1' && hostname === host.toLowerCase());
      const effectivePort = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
      return okHost && effectivePort === Number(serverPort);
    } catch {
      return false;
    }
  }

  function isHttpsProxyRequest(req) {
    const origin = (req.headers.origin || '').trim();
    if (origin && origin.startsWith('https://') && allowedOriginSet.has(origin)) return true;
    const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
    const h = (req.headers.host || '').trim();
    if (!h) return false;
    try {
      const parsed = new URL(`http://${h}`);
      const hostname = parsed.hostname.toLowerCase();
      const key = parsed.port ? `${hostname}:${parsed.port}` : hostname;
      if (allowedHttpsHosts.has(key)) return true;
      return proto === 'https' && (allowedHostPorts.has(key) || (isLoopbackHost(hostname) && allowedHttpsHosts.size > 0));
    } catch {
      return false;
    }
  }

  function sessionCookieHeader(req, value, maxAge = 2592000) {
    const secure = isHttpsProxyRequest(req) ? '; Secure' : '';
    return `${cookieName}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure}`;
  }

  /**
   * Authenticate an incoming request via master token, per-participant scoped token, or owner session cookie.
   * Returns { method, actor, boundAgent, tokenId } or null.
   */
  function authenticateRequest(req, urlObj) {
    const checkCandidate = (raw, method) => {
      if (!raw) return null;
      const candidate = String(raw).trim();
      if (!candidate) return null;
      if (timingSafeTokenEqual(candidate, token)) {
        return { method, actor: 'api', boundAgent: null, tokenId: null };
      }
      const scoped = db.verifyParticipantToken(candidate);
      if (scoped) {
        return { method, actor: 'api', boundAgent: scoped.agent_id, tokenId: scoped.id };
      }
      return null;
    };

    const auth = req.headers.authorization || '';
    if (auth.startsWith('Bearer ')) {
      const matched = checkCandidate(auth.slice(7), 'bearer');
      if (matched) return matched;
    }
    const headerTok = req.headers['x-hub-token'];
    if (typeof headerTok === 'string') {
      const matched = checkCandidate(headerTok, 'header');
      if (matched) return matched;
    }
    const queryTok = urlObj.searchParams.get('token');
    if (queryTok) {
      const matched = checkCandidate(queryTok, 'query');
      if (matched) return matched;
    }
    const cookies = parseCookies(req.headers.cookie || '');
    const sessionCookie = cookies.get(cookieName);
    if (sessionCookie && timingSafeTokenEqual(sessionCookie, sessionSecret)) {
      return { method: 'cookie', actor: 'human', boundAgent: null, tokenId: null };
    }
    return null;
  }

  function serveStaticAsset(res, relPath, extraHeaders = {}) {
    let decoded;
    try {
      decoded = decodeURIComponent(relPath);
    } catch {
      return sendJson(res, 400, { error: 'Malformed path' });
    }
    if (decoded.includes('\0') || decoded.includes('\\')) {
      return sendJson(res, 403, { error: 'Forbidden path' });
    }
    const publicRoot = path.resolve(config.publicDir);
    const cleaned = decoded.replace(/^\/+/, '');
    const fullPath = path.resolve(publicRoot, cleaned);
    if (!fullPath.startsWith(`${publicRoot}${path.sep}`)) {
      return sendJson(res, 403, { error: 'Forbidden path' });
    }
    let content;
    let fd;
    try {
      fd = fs.openSync(fullPath, 'r');
      const st = fs.fstatSync(fd);
      if (!st.isFile()) return sendJson(res, 404, { error: 'Asset not found' });
      content = fs.readFileSync(fd);
    } catch {
      return sendJson(res, 404, { error: 'Asset not found' });
    } finally {
      if (fd !== undefined) {
        try {
          fs.closeSync(fd);
        } catch {
          /* ignore */
        }
      }
    }
    const ext = path.extname(fullPath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    res.writeHead(200, {
      ...BASE_SECURITY_HEADERS,
      'Content-Type': contentType,
      'Cache-Control': 'no-cache',
      ...extraHeaders,
    });
    res.end(content);
  }

  function pruneMcpSessions() {
    const cutoff = Date.now() - MCP_SESSION_TTL_MS;
    for (const [sid, session] of mcpSessions.entries()) {
      if (session.lastActive < cutoff) mcpSessions.delete(sid);
    }
  }

  const sessionPruneTimer = setInterval(pruneMcpSessions, 60 * 60 * 1000);
  if (sessionPruneTimer.unref) sessionPruneTimer.unref();

  const server = http.createServer(async (req, res) => {
    try {
      if (!isValidHost(req)) {
        return sendJson(res, 403, { error: 'Forbidden host header' });
      }
      if (!isValidOrigin(req)) {
        return sendJson(res, 403, { error: 'Cross-origin request rejected' });
      }

      const urlObj = new URL(req.url || '/', `http://${req.headers.host || `${host}:${serverPort}`}`);
      const pathname = urlObj.pathname;

      // Health endpoint (minimal, unauthenticated for local probes)
      if (req.method === 'GET' && pathname === '/health') {
        return sendJson(res, 200, {
          ok: true,
          service: 'agent-hub',
          version: VERSION,
          ui_hash: uiBuildHash,
          preset: config.preset,
          started_at: startedAt,
          latest_seq: db.getLatestSeq(),
          fts: db.ftsAvailable,
        });
      }

      // Public static Web UI shell + assets (strict CSP, zero inline scripts/styles)
      if (req.method === 'GET' && pathname === '/') {
        const qTok = urlObj.searchParams.get('token');
        if (qTok !== null) {
          const valid = qTok && timingSafeTokenEqual(qTok.trim(), token);
          res.writeHead(302, {
            ...BASE_SECURITY_HEADERS,
            Location: '/',
            ...(valid ? { 'Set-Cookie': sessionCookieHeader(req, sessionSecret) } : {}),
            'Cache-Control': 'no-store',
          });
          return res.end();
        }
        const indexPath = path.join(config.publicDir, 'index.html');
        const html = fs.readFileSync(indexPath, 'utf8');
        res.writeHead(200, {
          ...BASE_SECURITY_HEADERS,
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Security-Policy': STRICT_HTML_CSP,
        });
        return res.end(html);
      }

      if (req.method === 'GET' && (pathname === '/favicon.svg' || pathname === '/favicon.ico')) {
        return serveStaticAsset(res, 'favicon.svg');
      }

      if (req.method === 'GET' && pathname === '/manifest.webmanifest') {
        return serveStaticAsset(res, 'manifest.webmanifest');
      }

      if (req.method === 'GET' && pathname === '/sw.js') {
        return serveStaticAsset(res, 'sw.js', { 'Service-Worker-Allowed': '/' });
      }

      if (req.method === 'GET' && pathname.startsWith('/assets/')) {
        return serveStaticAsset(res, pathname);
      }

      // Auth endpoints
      if (req.method === 'POST' && pathname === '/api/auth/login') {
        const body = await readJsonBody(req);
        if (!timingSafeTokenEqual(String(body.token || '').trim(), token)) {
          return sendJson(res, 401, { error: 'Invalid access token' });
        }
        return sendJson(
          res,
          200,
          { ok: true },
          {
            'Set-Cookie': sessionCookieHeader(req, sessionSecret),
          },
        );
      }

      if (req.method === 'POST' && pathname === '/api/auth/logout') {
        return sendJson(
          res,
          200,
          { ok: true },
          {
            'Set-Cookie': sessionCookieHeader(req, '', 0),
          },
        );
      }

      // Everything below requires valid Bearer token (master or scoped participant token) or session cookie
      const auth = authenticateRequest(req, urlObj);
      if (!auth) {
        return sendJson(res, 401, { error: 'Unauthorized — supply Bearer token or login cookie' });
      }
      // Server-established actor type: only the owner's browser session (cookie) counts as the human.
      // Token holders (CLI, scripts, MCP clients, agents) are 'api'. Used for approvals and human-only triggers.
      const actor = auth.actor;
      const boundAgent = auth.boundAgent;
      const authCtx = boundAgent ? { boundAgent } : {};
      const requireOwner = (what) => {
        if (boundAgent || (actor !== 'human' && !config.runners?.apiAdmin)) {
          throw new HttpError(403, what);
        }
      };
      const requireBoundMatch = (claimed, fieldName = 'agent') => {
        if (!boundAgent) return '';
        const norm = normalizeAgent(claimed || '', config.aliases);
        if (norm && norm !== boundAgent) {
          throw new HttpError(403, `Scoped token for @${boundAgent} cannot act as @${norm} (${fieldName})`);
        }
        return boundAgent;
      };

      // ---------------- Streamable HTTP MCP Endpoint (/mcp) ----------------
      if (pathname === '/mcp') {
        const reqSid = req.headers['mcp-session-id'] ? String(req.headers['mcp-session-id']) : null;
        const existingSession = reqSid ? mcpSessions.get(reqSid) : null;
        const explicitAgent = normalizeAgent(
          urlObj.searchParams.get('agent') || req.headers['x-hub-agent'] || '',
          config.aliases,
        );
        if (boundAgent) {
          requireBoundMatch(explicitAgent, 'agent');
          if (existingSession?.agent && existingSession.agent !== boundAgent) {
            throw new HttpError(403, `Scoped token for @${boundAgent} cannot reuse MCP session for @${existingSession.agent}`);
          }
        }
        const agentParam = boundAgent || explicitAgent || existingSession?.agent || '';

        if (req.method === 'DELETE') {
          if (reqSid) mcpSessions.delete(reqSid);
          res.writeHead(204, BASE_SECURITY_HEADERS);
          return res.end();
        }

        if (req.method === 'GET') {
          res.writeHead(200, {
            ...BASE_SECURITY_HEADERS,
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
          });
          mcpStreams.add(res);
          res.write(': connected to agent-hub mcp\n\n');
          const ka = setInterval(() => {
            try {
              res.write(': ping\n\n');
            } catch {
              clearInterval(ka);
              mcpStreams.delete(res);
            }
          }, 25000);
          req.on('close', () => {
            clearInterval(ka);
            mcpStreams.delete(res);
          });
          return;
        }

        if (req.method === 'POST') {
          const payload = await readJsonBody(req);
          let sid = reqSid;
          if (!sid) {
            sid = crypto.randomUUID();
            mcpSessions.set(sid, { agent: agentParam, created_at: nowIso(), lastActive: Date.now() });
          } else {
            mcpSessions.set(sid, {
              agent: agentParam || existingSession?.agent || '',
              created_at: existingSession?.created_at || nowIso(),
              lastActive: Date.now(),
            });
          }

          const ac = new AbortController();
          res.on('close', () => {
            if (!res.writableEnded) ac.abort();
          });

          if (Array.isArray(payload)) {
            const responses = [];
            for (const item of payload) {
              const r = await handleMcpRpc(runtime, item, agentParam, ac.signal, authCtx);
              if (r !== null) responses.push(r);
            }
            if (responses.length === 0) {
              res.writeHead(202, { ...BASE_SECURITY_HEADERS, 'Mcp-Session-Id': String(sid) });
              return res.end();
            }
            return sendJson(res, 200, responses, { 'Mcp-Session-Id': String(sid) });
          }

          const response = await handleMcpRpc(runtime, payload, agentParam, ac.signal, authCtx);
          if (response === null) {
            res.writeHead(202, { ...BASE_SECURITY_HEADERS, 'Mcp-Session-Id': String(sid) });
            return res.end();
          }
          return sendJson(res, 200, response, { 'Mcp-Session-Id': String(sid) });
        }

        return sendJson(res, 405, { error: 'Method not allowed on /mcp' });
      }

      // ---------------- Live SSE Stream (/events) with Last-Event-ID Replay ----------------
      if (req.method === 'GET' && pathname === '/events') {
        res.writeHead(200, {
          ...BASE_SECURITY_HEADERS,
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        sseClients.set(res, actor);

        const lastEventHeader = req.headers['last-event-id'];
        const sinceRaw = urlObj.searchParams.get('since_seq') ?? lastEventHeader;
        const sinceSeq = sinceRaw != null && /^\d+$/.test(String(sinceRaw).trim()) ? Number(sinceRaw) : null;

        res.write(`retry: 3000\nevent: ready\ndata: ${JSON.stringify({ latest_seq: db.getLatestSeq(), version: VERSION, ui_hash: uiBuildHash, ts: nowIso() })}\n\n`);

        if (sinceSeq != null && sinceSeq < db.getLatestSeq()) {
          const missed = db.readMessages({ since_seq: sinceSeq, limit: 200 });
          for (const msg of missed) {
            res.write(`id: ${msg.seq}\nevent: message\ndata: ${JSON.stringify(msg)}\n\n`);
          }
        }

        const ka = setInterval(() => {
          try {
            res.write(': keepalive\n\n');
          } catch {
            clearInterval(ka);
            sseClients.delete(res);
          }
        }, 20000);
        req.on('close', () => {
          clearInterval(ka);
          sseClients.delete(res);
        });
        return;
      }

      // ---------------- REST API (/api/*) ----------------

      if (req.method === 'GET' && pathname === '/api/config/public') {
        const s = db.getHubSettings();
        return sendJson(res, 200, {
          hubName: config.hubName,
          version: VERSION,
          uiHash: uiBuildHash,
          preset: config.preset,
          labels: config.labels,
          baseUrl: `http://${host}:${serverPort}`,
          rootDir: process.env.AGENT_HUB_DISPLAY_ROOT || config.rootDir,
          defaultHuman: config.defaultHuman,
          bridgeEnabled: Boolean(bridge?.enabled),
          runnersEnabled: Boolean(runner),
          aliases: config.aliases, // lets the composer preview resolve @aliases exactly like the server
          ftsAvailable: db.ftsAvailable,
          projects: db.listProjects(),
          workspaces: db.listWorkspaces(),
          defaultApprovalMode: s.defaultApprovalMode || 'ask',
          autoUpdateClis: Boolean(s.autoUpdateClis),
        });
      }

      // ---------------- Hub Settings & Online Backups (Phase 9, owner-only) ----------------
      if (pathname === '/api/settings' && req.method === 'GET') {
        requireOwner('Viewing full hub settings is limited to the owner in the web UI');
        const settings = db.getHubSettings();
        return sendJson(res, 200, {
          settings,
          effective: {
            hubName: config.hubName,
            defaultHuman: config.defaultHuman,
            maxHops: runner ? runner.maxHops : config.runners.maxHops,
            preset: config.preset,
            host,
            port: serverPort,
            baseUrl: `http://${host}:${serverPort}`,
            rootDir: process.env.AGENT_HUB_DISPLAY_ROOT || config.rootDir,
            version: VERSION,
            uiHash: uiBuildHash,
            allowedOrigins: config.allowedOrigins,
            bridgeEnabled: Boolean(bridge?.enabled),
            runnersEnabled: Boolean(runner),
            protectedFolders: config.runners.protectedFolders,
          },
          dbStats: db.getDbStats(),
          backups: db.listBackups(path.join(config.dataDir, 'backups')),
        });
      }
      if (pathname === '/api/settings' && req.method === 'PATCH') {
        requireOwner('Changing hub settings is limited to the owner in the web UI');
        const body = await readJsonBody(req);
        const settings = db.updateHubSettings(body);
        config.hubName = settings.hubName || baseHubName;
        config.defaultHuman = settings.defaultHuman || baseDefaultHuman;
        db.defaultHuman = config.defaultHuman;
        const effectiveMaxHops = settings.maxHops || baseMaxHops;
        config.runners.maxHops = effectiveMaxHops;
        if (runner) runner.maxHops = effectiveMaxHops;
        const effective = {
          hubName: config.hubName,
          defaultHuman: config.defaultHuman,
          maxHops: effectiveMaxHops,
          preset: config.preset,
          host,
          port: serverPort,
          baseUrl: `http://${host}:${serverPort}`,
          rootDir: process.env.AGENT_HUB_DISPLAY_ROOT || config.rootDir,
          version: VERSION,
          uiHash: uiBuildHash,
          allowedOrigins: config.allowedOrigins,
          bridgeEnabled: Boolean(bridge?.enabled),
          runnersEnabled: Boolean(runner),
          protectedFolders: config.runners.protectedFolders,
        };
        broadcastEvent('settings_updated', { settings, effective }, null, true);
        return sendJson(res, 200, { settings, effective });
      }
      if (pathname === '/api/backups' && req.method === 'GET') {
        requireOwner('Viewing backups is limited to the owner in the web UI');
        return sendJson(res, 200, { backups: db.listBackups(path.join(config.dataDir, 'backups')) });
      }
      if (pathname === '/api/backups' && req.method === 'POST') {
        requireOwner('Creating backups is limited to the owner in the web UI');
        const backup = db.createOnlineBackup(path.join(config.dataDir, 'backups'));
        return sendJson(res, 201, { backup, backups: db.listBackups(path.join(config.dataDir, 'backups')) });
      }

      // ---------------- Workspaces / Multi-Session Projects (Phase 8) ----------------
      if (pathname === '/api/workspaces' && req.method === 'GET') {
        const includeArchived = urlObj.searchParams.get('include_archived') === 'true';
        return sendJson(res, 200, { workspaces: db.listWorkspaces({ includeArchived }) });
      }
      if (pathname === '/api/workspaces' && req.method === 'POST') {
        requireOwner('Creating a session is limited to the owner in the web UI');
        const body = await readJsonBody(req);
        const created = db.createWorkspace({
          name: body.name,
          id: body.id || '',
          cwd: body.cwd || '',
          description: body.description || '',
          createdBy: config.defaultHuman,
        });
        const createdAgents = [];
        const agentWarnings = [];
        if (Array.isArray(body.starter_providers) && body.starter_providers.length && runner) {
          const LABEL = { claude: 'Claude', codex: 'Codex', omp: 'Oh My Pi', antigravity: 'Antigravity', acp: 'ACP' };
          for (const rawProv of body.starter_providers.slice(0, 6)) {
            const prov = String(rawProv || '').trim().toLowerCase();
            if (!LABEL[prov]) continue;
            const baseHandle = `${prov}-${created.workspace.id}`.slice(0, 32);
            const check = runner.checkHandle(baseHandle);
            const handle = check.free ? baseHandle : check.suggestion;
            try {
              const a = runner.createAgent({
                id: handle,
                display_name: `${LABEL[prov]} (${created.workspace.name})`,
                provider: prov,
                role: prov,
                cwd: created.workspace.cwd || '',
                channels: [created.starter_channel.name],
                approvalMode: 'ask',
                enabled: true,
              });
              createdAgents.push(a);
            } catch (err) {
              agentWarnings.push(`${prov}: ${err?.message || err}`);
            }
          }
        }
        const workspaces = db.listWorkspaces({ includeArchived: true });
        const channels = db.listChannels({ includeArchived: true });
        broadcastEvent('workspaces_updated', { workspaces });
        broadcastEvent('channels_updated', { channels });
        return sendJson(res, 201, {
          ...created,
          workspaces,
          channels,
          created_agents: createdAgents,
          agent_warnings: agentWarnings,
        });
      }
      const wsMatch = /^\/api\/workspaces\/([^/]+)$/.exec(pathname);
      if (wsMatch) {
        const wsId = decodeURIComponent(wsMatch[1]).toLowerCase();
        if (req.method === 'PATCH') {
          requireOwner('Updating a session is limited to the owner in the web UI');
          const body = await readJsonBody(req);
          const updated = db.updateWorkspace(wsId, {
            name: body.name,
            cwd: body.cwd,
            description: body.description,
            archived: body.archived,
          });
          if (!updated) throw new HttpError(404, `Session '${wsId}' not found`);
          const workspaces = db.listWorkspaces({ includeArchived: true });
          broadcastEvent('workspaces_updated', { workspaces });
          return sendJson(res, 200, { workspace: updated, workspaces });
        }
        if (req.method === 'DELETE') {
          requireOwner('Deleting a session is limited to the owner in the web UI');
          const existingChannels = db.listChannels({ includeArchived: true, workspace_id: wsId });
          const result = db.deleteWorkspace(wsId, { exportDir: path.join(config.dataDir, 'exports') });
          if (!result) throw new HttpError(404, `Session '${wsId}' not found`);
          if (runner) {
            for (const ch of existingChannels) runner.onChannelDeleted(ch.name);
          }
          const workspaces = db.listWorkspaces({ includeArchived: true });
          const channels = db.listChannels({ includeArchived: true });
          broadcastEvent('workspaces_updated', { workspaces });
          broadcastEvent('channels_updated', { channels });
          return sendJson(res, 200, { ...result, workspaces, channels });
        }
      }

      // ---------------- Scoped Participant Tokens (owner-only, APP-PLAN §11 #3) ----------------
      if (pathname === '/api/tokens' && req.method === 'GET') {
        requireOwner('Viewing scoped agent tokens is limited to the owner in the web UI');
        const includeRevoked = urlObj.searchParams.get('include_revoked') === 'true';
        const agentFilter = urlObj.searchParams.get('agent') || null;
        return sendJson(res, 200, { tokens: db.listParticipantTokens({ agent_id: agentFilter, include_revoked: includeRevoked }) });
      }
      if (pathname === '/api/tokens' && req.method === 'POST') {
        requireOwner('Creating scoped agent tokens is limited to the owner in the web UI');
        const body = await readJsonBody(req);
        const created = db.createParticipantToken({
          agent_id: body.agent_id || body.agent || '',
          label: body.label || '',
          created_by: config.defaultHuman,
        });
        broadcastEvent('tokens_updated', { id: created.record.id, agent_id: created.record.agent_id }, null, true);
        return sendJson(res, 201, created);
      }
      const tokenMatch = /^\/api\/tokens\/(\d+)$/.exec(pathname);
      if (tokenMatch && req.method === 'DELETE') {
        requireOwner('Revoking scoped agent tokens is limited to the owner in the web UI');
        const record = db.revokeParticipantToken(Number(tokenMatch[1]));
        if (!record) throw new HttpError(404, 'Scoped token not found');
        broadcastEvent('tokens_updated', { id: record.id, revoked: true }, null, true);
        return sendJson(res, 200, { ok: true, record });
      }

      // ---------------- Managed agents (/api/runner/*) ----------------
      if (req.method === 'GET' && pathname === '/api/runner/detected-clients') {
        if (actor !== 'human') return sendJson(res, 403, { error: 'Sign in to view installed apps' });
        try {
          const inventory = await readDesktopClients(options.desktopInventoryFile ?? desktopInventoryFile());
          return sendJson(res, 200, inventory);
        } catch {
          return sendJson(res, 503, { error: 'The desktop client list could not be read' });
        }
      }
      if (pathname.startsWith('/api/runner/')) {
        if (!runner) return sendJson(res, 404, { error: 'Managed agents are disabled (AGENT_HUB_RUNNERS=0)' });
        const handled = await runner.handleHttp(req, res, urlObj, { readJsonBody, sendJson, defaultHuman: config.defaultHuman, actor, boundAgent });
        if (handled) return;
      }

      if (req.method === 'GET' && pathname === '/api/overview') {
        const requestedAgent = urlObj.searchParams.get('agent') || '';
        const agent = boundAgent ? requireBoundMatch(requestedAgent, 'agent') : requestedAgent;
        const limit = Number(urlObj.searchParams.get('limit') || 30);
        const data = await executeTool(runtime, 'hub_overview', { agent, recent_limit: limit }, agent, null, authCtx);
        return sendJson(res, 200, data);
      }

      if (req.method === 'GET' && pathname === '/api/agents') {
        return sendJson(res, 200, { agents: db.listAgents(getActiveWaiters()) });
      }

      if (req.method === 'POST' && pathname === '/api/agents') {
        const body = await readJsonBody(req);
        if (boundAgent) requireBoundMatch(body.agent || body.id, 'agent');
        const agent = await executeTool(runtime, 'hub_register', body, boundAgent || body.agent || body.id, null, authCtx);
        return sendJson(res, 200, { agent });
      }

      const removeAgentMatch = /^\/api\/agents\/([^/]+)$/.exec(pathname);
      if (req.method === 'DELETE' && removeAgentMatch) {
        requireOwner('Removing an agent is limited to the room owner in the web UI');
        const targetId = normalizeAgent(decodeURIComponent(removeAgentMatch[1]), config.aliases);
        if (!targetId) throw new HttpError(400, 'Invalid agent id');
        if (runner?.agents?.has(targetId)) {
          throw new HttpError(409, `Built-in managed agent @${targetId} must be configured or deleted in the Agents dialog`);
        }
        const body = await readJsonBody(req).catch(() => ({}));
        const channel = urlObj.searchParams.get('channel') || body?.channel || null;
        const result = db.removeAgent(targetId, { channel, removedBy: config.defaultHuman });
        if (!result) throw new HttpError(404, `Agent @${targetId} not found`);
        abortWaitersForAgent(targetId, { channel: result.channel });
        const agents = db.listAgents(getActiveWaiters());
        broadcastEvent('agents_updated', { agents });
        return sendJson(res, 200, { ok: true, ...result, agents });
      }

      const restoreAgentMatch = /^\/api\/agents\/([^/]+)\/restore$/.exec(pathname);
      if (req.method === 'POST' && restoreAgentMatch) {
        requireOwner('Restoring an agent is limited to the room owner in the web UI');
        const targetId = normalizeAgent(decodeURIComponent(restoreAgentMatch[1]), config.aliases);
        if (!targetId) throw new HttpError(400, 'Invalid agent id');
        const body = await readJsonBody(req).catch(() => ({}));
        const channel = urlObj.searchParams.get('channel') || body?.channel || null;
        const agent = db.restoreAgent(targetId, { channel });
        if (!agent) throw new HttpError(404, `Agent @${targetId} not found`);
        const agents = db.listAgents(getActiveWaiters());
        broadcastEvent('agents_updated', { agents });
        return sendJson(res, 200, { ok: true, agent, agents });
      }

      // ---------- Memory notes (APP-PLAN §12.5) ----------
      // The owner sees and manages every note; an agent token reads what that agent may recall.
      if (pathname === '/api/memory' && req.method === 'GET') {
        const ch = urlObj.searchParams.get('channel') || '';
        const query = urlObj.searchParams.get('query') || '';
        const projectDir = urlObj.searchParams.get('project_dir') || '';
        const includeArchived = urlObj.searchParams.get('include_archived') === 'true';
        if (actor === 'human') {
          const scope = urlObj.searchParams.get('scope') || '';
          return sendJson(res, 200, { memory: db.recallMemory({ all: true, query, channel: ch, project_dir: projectDir, scope, include_archived: includeArchived, limit: 200 }) });
        }
        const rawWho = String(urlObj.searchParams.get('agent') || '').toLowerCase();
        const who = boundAgent ? requireBoundMatch(rawWho, 'agent') : rawWho;
        if (!who) throw new HttpError(400, 'agent is required');
        const managedCfg = runner?.agents?.get(who)?.config;
        const uid = managedCfg?.uid || `ext:${who}`;
        return sendJson(res, 200, {
          memory: db.recallMemory({
            owner_uid: uid,
            channel: ch || 'general',
            project_dir: projectDir || managedCfg?.cwd || config.rootDir,
            query,
            include_archived: includeArchived,
            touch: true,
            limit: 100,
          }),
        });
      }
      if (pathname === '/api/memory' && req.method === 'POST') {
        requireOwner('saving notes from the API is limited to the owner (agents use hub_memory_save)');
        const body = await readJsonBody(req);
        const scope = body.scope || 'room';
        let owner = '';
        let agentId = config.defaultHuman;
        if (scope === 'private') {
          agentId = String(body.agent || '').toLowerCase().replace(/^@/, '');
          if (!agentId) throw new HttpError(400, 'a note for one agent needs agent');
          owner = runner?.agents?.get(agentId)?.config?.uid || `ext:${agentId}`;
        }
        const note = db.saveMemory({
          agent_id: agentId,
          owner_uid: owner,
          scope,
          channel: body.channel || 'general',
          project_dir: body.project_dir || (scope === 'project' ? config.rootDir : ''),
          supersedes_id: body.supersedes_id ?? null,
          content: body.content,
          tags: body.tags || [],
          source: `owner:${config.defaultHuman}${body.from_seq ? ` from #${Number(body.from_seq)}` : ''}`,
        });
        broadcastEvent('memory_updated', { id: note.id });
        return sendJson(res, 201, { note });
      }
      const memoryArchiveMatch = /^\/api\/memory\/(\d+)\/archive$/.exec(pathname);
      if (memoryArchiveMatch && req.method === 'POST') {
        requireOwner('archiving notes is limited to the owner');
        const body = await readJsonBody(req);
        const note = db.archiveMemoryNote(Number(memoryArchiveMatch[1]), body.archived !== false);
        if (!note) throw new HttpError(404, 'note not found');
        broadcastEvent('memory_updated', { id: note.id, archived: note.archived });
        return sendJson(res, 200, { note });
      }
      const memoryMatch = /^\/api\/memory\/(\d+)$/.exec(pathname);
      if (memoryMatch && req.method === 'DELETE') {
        requireOwner('deleting notes is limited to the owner');
        if (!db.deleteMemoryNote(Number(memoryMatch[1]))) throw new HttpError(404, 'note not found');
        broadcastEvent('memory_updated', { id: Number(memoryMatch[1]), deleted: true });
        return sendJson(res, 200, { ok: true });
      }

      if (req.method === 'GET' && pathname === '/api/channels') {
        const includeArchived = urlObj.searchParams.get('include_archived') === 'true';
        const workspaceId = urlObj.searchParams.get('workspace_id') || null;
        return sendJson(res, 200, { channels: db.listChannels({ includeArchived, workspace_id: workspaceId }) });
      }

      if (req.method === 'POST' && pathname === '/api/channels') {
        const body = await readJsonBody(req);
        if (!body.name || !String(body.name).trim()) {
          throw new HttpError(400, 'name is required');
        }
        const wsId = body.workspace_id ? String(body.workspace_id).trim().toLowerCase() : 'default';
        const rawNorm = normalizeChannel(body.name);
        const lookupName = wsId !== 'default' && !rawNorm.startsWith(`${wsId}__`) ? `${wsId}__${rawNorm}`.slice(0, 64) : rawNorm;
        const prior = db.getChannel(lookupName);
        if (prior?.archived) throw new HttpError(409, `#${prior.display_name || prior.name} exists and is archived. Unarchive it instead.`);
        const ch = db.ensureChannel(body.name, body.topic || '', boundAgent || body.created_by || config.defaultHuman, {
          workspace_id: wsId,
        });
        // Optional: managed agents that should listen in the new channel (owner only).
        if (Array.isArray(body.agents) && body.agents.length && runner) {
          requireOwner('choosing listening agents is limited to the owner in the web UI');
          for (const id of body.agents) {
            const a = runner.listAgents().find((x) => x.config.id === id);
            if (a && a.config.channels.length && !a.config.channels.includes(ch.name)) runner.updateAgent(id, { channels: [...a.config.channels, ch.name] });
          }
        }
        const channels = db.listChannels({ includeArchived: true });
        broadcastEvent('channels_updated', { channels });
        return sendJson(res, 201, { channel: ch, channels });
      }

      const channelMatch = /^\/api\/channels\/([^/]+)$/.exec(pathname);
      if (channelMatch) {
        const chName = decodeURIComponent(channelMatch[1]);
        // Rename, archive, unarchive and delete are the owner's (web UI session); topic edits stay open.
        const ownerOnly = (what) => {
          requireOwner(`${what} a channel is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)`);
        };
        if (req.method === 'PATCH') {
          const body = await readJsonBody(req);
          let current = db.getChannel(chName);
          if (!current) throw new HttpError(404, `Channel '${chName}' not found`);
          if (body.archived !== undefined && Boolean(body.archived) !== Boolean(current.archived)) ownerOnly(body.archived ? 'Archiving' : 'Unarchiving');
          if (body.name !== undefined && String(body.name).replace(/^#/, '') !== current.name) {
            ownerOnly('Renaming');
            const from = current.name;
            current = db.renameChannel(from, body.name);
            runner?.onChannelRenamed(from, current.name);
            broadcastEvent('channel_renamed', { from, to: current.name });
          }
          if (db.isDefaultGeneralChannel(current) && body.archived) throw new HttpError(400, 'Cannot archive the default #general channel');
          const updated = db.updateChannel(current.name, { topic: body.topic, archived: body.archived });
          const channels = db.listChannels({ includeArchived: true });
          broadcastEvent('channels_updated', { channels });
          return sendJson(res, 200, { channel: updated, channels });
        }
        if (req.method === 'DELETE') {
          ownerOnly('Deleting');
          // A JSON export is written to <data>/exports first; then the channel and all its rows go at once.
          const result = db.deleteChannel(chName, { exportDir: path.join(config.dataDir, 'exports') });
          if (!result) throw new HttpError(404, `Channel '${chName}' not found`);
          const stranded = runner ? runner.onChannelDeleted(String(chName).replace(/^#/, '').toLowerCase()) : [];
          const channels = db.listChannels({ includeArchived: true });
          broadcastEvent('channels_updated', { channels });
          broadcastEvent('channel_deleted', { name: chName, messages: result.messages });
          return sendJson(res, 200, { ok: true, deleted_messages: result.messages, export_path: result.exportPath, agents_without_channels: stranded, channels });
        }
      }

      if (req.method === 'GET' && pathname === '/api/messages') {
        const data = await executeTool(
          runtime,
          'hub_read',
          {
            channel: urlObj.searchParams.get('channel') || null,
            workspace_id: urlObj.searchParams.get('workspace_id') || null,
            since_seq: urlObj.searchParams.has('since_seq') ? Number(urlObj.searchParams.get('since_seq')) : null,
            before_seq: urlObj.searchParams.has('before_seq') ? Number(urlObj.searchParams.get('before_seq')) : null,
            mentions_for: urlObj.searchParams.get('mentions_for') || null,
            sender: urlObj.searchParams.get('sender') || null,
            reply_to: urlObj.searchParams.has('reply_to') ? Number(urlObj.searchParams.get('reply_to')) : null,
            kind: urlObj.searchParams.get('kind') || null,
            pinned: urlObj.searchParams.get('pinned') === 'true' ? true : null,
            query: urlObj.searchParams.get('query') || null,
            limit: urlObj.searchParams.has('limit') ? Number(urlObj.searchParams.get('limit')) : 60,
            mark_read: urlObj.searchParams.get('mark_read') !== 'false',
          },
          boundAgent || urlObj.searchParams.get('agent') || '',
          null,
          authCtx,
        );
        return sendJson(res, 200, data);
      }

      const screenshotMatch = /^\/api\/messages\/(\d+)\/screenshot$/.exec(pathname);
      if (req.method === 'GET' && screenshotMatch) {
        const seq = Number(screenshotMatch[1]);
        const wsFilter = urlObj.searchParams.get('workspace_id');
        if (wsFilter && wsFilter !== 'all') {
          const msg = db.getMessage(seq);
          const ch = msg ? db.getChannel(msg.channel) : null;
          if (!ch || (ch.workspace_id || 'default') !== wsFilter.trim().toLowerCase()) {
            throw new HttpError(404, 'Screenshot unavailable');
          }
        }
        const index = urlObj.searchParams.get('index') ?? '0';
        if (!/^\d+$/.test(index) || Number(index) >= MAX_SCREENSHOTS) throw new HttpError(404, 'Screenshot unavailable');
        const screenshot = db.getScreenshot(seq, Number(index));
        if (!screenshot) throw new HttpError(404, 'Screenshot unavailable');
        res.writeHead(200, { ...BASE_SECURITY_HEADERS, 'Content-Type': screenshot.mime,
          'Cache-Control': 'private, no-store', 'Content-Security-Policy': "default-src 'none'; sandbox" });
        return res.end(screenshot.image);
      }

      if (req.method === 'POST' && pathname === '/api/messages') {
        const hasScreenshot = req.headers['x-hub-screenshot'] === '1';
        // Each independently base64-encoded image may contribute its own padding.
        const body = await readJsonBody(req, hasScreenshot ? MAX_BODY_BYTES + 4 * (Math.ceil(MAX_GALLERY_BYTES / 3) + MAX_SCREENSHOTS) : MAX_BODY_BYTES);
        if (body.screenshot !== undefined && body.screenshots !== undefined) throw new HttpError(400, 'Use one screenshot field');
        const images = body.screenshots === undefined ? (body.screenshot === undefined ? [] : [body.screenshot]) : body.screenshots;
        if (!Array.isArray(images) || ((hasScreenshot || body.screenshots !== undefined) && !images.length)) throw new HttpError(400, 'Missing screenshot');
        if (images.length > MAX_SCREENSHOTS) throw new HttpError(413, `Choose up to ${MAX_SCREENSHOTS} screenshots`);
        const screenshots = images.map(decodeScreenshot);
        if (screenshots.reduce((bytes, item) => bytes + item.image.length, 0) > MAX_GALLERY_BYTES) throw new HttpError(413, 'Screenshots exceed 24 MB total');
        if (hasScreenshot) {
          delete body.screenshot;
          delete body.screenshots;
          if (Buffer.byteLength(JSON.stringify(body)) > MAX_BODY_BYTES) throw new HttpError(413, 'Message exceeds size limit');
        }
        const sender = boundAgent
          ? requireBoundMatch(body.sender || body.from, 'sender')
          : normalizeAgent(body.sender || body.from || config.defaultHuman, config.aliases);
        const result = postAndBroadcast({
          channel: normalizeChannel(body.channel || 'general'),
          sender,
          // Additive meta: who really posted (set by the server, never taken from the request body).
          meta: {
            actor: actor === 'human' && sender === config.defaultHuman ? 'human' : actor === 'human' ? 'web' : 'api',
            ...(boundAgent ? { scoped_token: true } : {}),
          },
          to: body.to || [],
          reply_to: body.reply_to ?? null,
          kind: body.kind || 'chat',
          subject: body.subject || '',
          body: String(body.body ?? '').trim() || (screenshots.length > 1 ? `${screenshots.length} screenshots` : screenshots.length ? 'Screenshot' : ''),
          screenshots,
          files: body.files || [],
          wake: body.wake !== false,
          forceWake: Boolean(body.force_wake),
          client: body.client || 'web',
        });
        return sendJson(res, 201, result);
      }

      const msgThreadMatch = /^\/api\/messages\/(\d+)\/thread$/.exec(pathname);
      if (msgThreadMatch && req.method === 'GET') {
        const thread = db.getThread(Number(msgThreadMatch[1]));
        if (!thread) throw new HttpError(404, `Message #${msgThreadMatch[1]} not found`);
        return sendJson(res, 200, thread);
      }

      const msgPinMatch = /^\/api\/messages\/(\d+)\/pin$/.exec(pathname);
      if (msgPinMatch && req.method === 'POST') {
        const body = await readJsonBody(req);
        const msg = db.pinMessage(Number(msgPinMatch[1]), body.pinned !== false);
        if (!msg) throw new HttpError(404, `Message #${msgPinMatch[1]} not found`);
        broadcastEvent('message_updated', msg);
        broadcastEvent('channels_updated', { channels: db.listChannels({ includeArchived: true }) });
        return sendJson(res, 200, { message: msg });
      }

      const msgReactMatch = /^\/api\/messages\/(\d+)\/reactions$/.exec(pathname);
      if (msgReactMatch && req.method === 'POST') {
        const body = await readJsonBody(req);
        const reactor = boundAgent
          ? requireBoundMatch(body.agent || body.sender, 'agent')
          : body.agent || body.sender || config.defaultHuman;
        const resReact = db.toggleReaction(
          Number(msgReactMatch[1]),
          reactor,
          body.reaction,
        );
        if (!resReact) throw new HttpError(404, `Message #${msgReactMatch[1]} not found`);
        broadcastEvent('message_updated', resReact.message);
        return sendJson(res, 200, resReact);
      }

      const msgMatch = /^\/api\/messages\/(\d+)$/.exec(pathname);
      if (msgMatch) {
        const seq = Number(msgMatch[1]);
        if (req.method === 'GET') {
          const msg = db.getMessage(seq);
          if (!msg) throw new HttpError(404, `Message #${seq} not found`);
          return sendJson(res, 200, { message: msg });
        }
        if (req.method === 'PATCH') {
          if (boundAgent) {
            const existing = db.getMessage(seq);
            if (!existing) throw new HttpError(404, `Message #${seq} not found`);
            if (existing.sender !== boundAgent) {
              throw new HttpError(403, `Scoped token for @${boundAgent} cannot edit @${existing.sender}'s message`);
            }
          }
          const body = await readJsonBody(req);
          const msg = db.editMessage(seq, { body: body.body, subject: body.subject });
          if (!msg) throw new HttpError(404, `Message #${seq} not found`);
          broadcastEvent('message_updated', msg);
          return sendJson(res, 200, { message: msg });
        }
        if (req.method === 'DELETE') {
          if (boundAgent) {
            const existing = db.getMessage(seq);
            if (!existing) throw new HttpError(404, `Message #${seq} not found`);
            if (existing.sender !== boundAgent) {
              throw new HttpError(403, `Scoped token for @${boundAgent} cannot delete @${existing.sender}'s message`);
            }
          }
          const msg = db.deleteMessage(seq);
          if (!msg) throw new HttpError(404, `Message #${seq} not found`);
          broadcastEvent('message_deleted', msg);
          broadcastEvent('channels_updated', { channels: db.listChannels({ includeArchived: true }) });
          return sendJson(res, 200, { ok: true, message: msg });
        }
      }

      if (req.method === 'GET' && pathname === '/api/wait') {
        const rawWaitAgent = urlObj.searchParams.get('agent') || '';
        const agent = boundAgent
          ? requireBoundMatch(rawWaitAgent, 'agent')
          : normalizeAgent(rawWaitAgent, config.aliases);
        if (!agent) throw new HttpError(400, 'agent query parameter is required');
        const since = urlObj.searchParams.has('since_seq')
          ? Number(urlObj.searchParams.get('since_seq'))
          : db.getCursor(agent);
        const channel = urlObj.searchParams.get('channel') || null;
        const mentionsOnly = urlObj.searchParams.get('mentions_only') !== 'false';
        const timeoutSec = Math.max(1, Math.min(Number(urlObj.searchParams.get('timeout') || 60), 120));

        const ac = new AbortController();
        res.on('close', () => {
          if (!res.writableEnded) ac.abort();
        });

        const resWait = await waitForMessages({
          agent,
          since_seq: since,
          channel: channel ? normalizeChannel(channel) : null,
          mentions_only: mentionsOnly,
          timeoutMs: timeoutSec * 1000,
          signal: ac.signal,
        });
        if (resWait.messages.length > 0) {
          db.setCursor(agent, resWait.messages[resWait.messages.length - 1].seq);
        }
        return sendJson(res, 200, resWait);
      }

      if (req.method === 'GET' && pathname === '/api/claims') {
        const claims = db.listClaims({
          status: urlObj.searchParams.get('status') || 'active',
          contest: urlObj.searchParams.get('contest') || null,
          project: urlObj.searchParams.get('project') || null,
          workspace_id: urlObj.searchParams.get('workspace_id') || null,
          owner: urlObj.searchParams.get('owner') || null,
        });
        return sendJson(res, 200, { claims });
      }

      if (req.method === 'POST' && pathname === '/api/claims') {
        const body = await readJsonBody(req);
        if (boundAgent) requireBoundMatch(body.owner, 'owner');
        const result = await executeTool(runtime, 'hub_claim', body, boundAgent || body.owner || config.defaultHuman, null, authCtx);
        return sendJson(res, result.conflict ? 409 : 200, result);
      }

      if (req.method === 'POST' && pathname === '/api/claims/release') {
        const body = await readJsonBody(req);
        const result = await executeTool(runtime, 'hub_release', body, boundAgent || config.defaultHuman, null, authCtx);
        return sendJson(res, result.ok ? 200 : 404, result);
      }

      const claimVerifyMatch = /^\/api\/claims\/([^/]+)\/verify$/.exec(pathname);
      if (claimVerifyMatch && req.method === 'GET') {
        const idOrKey = decodeURIComponent(claimVerifyMatch[1]);
        const result = db.verifyClaim(idOrKey);
        if (!result) throw new HttpError(404, `Claim '${idOrKey}' not found`);
        return sendJson(res, 200, result);
      }

      const claimMatch = /^\/api\/claims\/([^/]+)$/.exec(pathname);
      if (claimMatch) {
        const idOrKey = decodeURIComponent(claimMatch[1]);
        if (req.method === 'PATCH') {
          const body = await readJsonBody(req);
          if (boundAgent) {
            const existing = db.getClaim(idOrKey);
            if (!existing) throw new HttpError(404, `Claim '${idOrKey}' not found`);
            if (existing.owner !== boundAgent) {
              throw new HttpError(403, `Scoped token for @${boundAgent} cannot modify claim owned by @${existing.owner}`);
            }
            if (body.owner !== undefined) requireBoundMatch(body.owner, 'owner');
          }
          const updated = db.updateClaim(idOrKey, body);
          if (!updated) throw new HttpError(404, `Claim '${idOrKey}' not found`);
          broadcastEvent('claims_updated', { claim: updated });
          return sendJson(res, 200, { claim: updated });
        }
        if (req.method === 'DELETE') {
          if (boundAgent) {
            const existing = db.getClaim(idOrKey);
            if (!existing) throw new HttpError(404, `Claim '${idOrKey}' not found`);
            if (existing.owner !== boundAgent) {
              throw new HttpError(403, `Scoped token for @${boundAgent} cannot delete claim owned by @${existing.owner}`);
            }
          }
          const ok = db.deleteClaim(idOrKey);
          if (!ok) throw new HttpError(404, `Claim '${idOrKey}' not found`);
          broadcastEvent('claims_updated', { deleted: idOrKey });
          return sendJson(res, 200, { ok: true });
        }
      }

      if (req.method === 'GET' && pathname === '/api/findings') {
        const findings = db.searchFindings({
          contest: urlObj.searchParams.get('contest') || null,
          project: urlObj.searchParams.get('project') || null,
          workspace_id: urlObj.searchParams.get('workspace_id') || null,
          kind: urlObj.searchParams.get('kind') || null,
          status: urlObj.searchParams.get('status') || null,
          severity: urlObj.searchParams.get('severity') || null,
          query: urlObj.searchParams.get('query') || null,
          limit: Number(urlObj.searchParams.get('limit') || 150),
        });
        return sendJson(res, 200, { findings, projects: db.listProjects() });
      }

      if (req.method === 'POST' && pathname === '/api/findings') {
        const body = await readJsonBody(req);
        if (boundAgent) requireBoundMatch(body.owner, 'owner');
        const finding = await executeTool(runtime, 'hub_finding_log', body, boundAgent || body.owner || config.defaultHuman, null, authCtx);
        return sendJson(res, 201, { finding, projects: db.listProjects() });
      }

      const findingMatch = /^\/api\/findings\/(\d+)$/.exec(pathname);
      if (findingMatch) {
        const id = Number(findingMatch[1]);
        if (req.method === 'PATCH') {
          const body = await readJsonBody(req);
          if (boundAgent) {
            const existing = db.getFinding(id);
            if (!existing) throw new HttpError(404, `Ledger entry #${id} not found`);
            if (existing.owner && existing.owner !== boundAgent) {
              throw new HttpError(403, `Scoped token for @${boundAgent} cannot modify ledger entry owned by @${existing.owner}`);
            }
            if (body.owner !== undefined) requireBoundMatch(body.owner, 'owner');
          }
          const updated = db.updateFinding(id, body);
          if (!updated) throw new HttpError(404, `Ledger entry #${id} not found`);
          broadcastEvent('findings_updated', { finding: updated });
          return sendJson(res, 200, { finding: updated, projects: db.listProjects() });
        }
        if (req.method === 'DELETE') {
          if (boundAgent) {
            const existing = db.getFinding(id);
            if (!existing) throw new HttpError(404, `Ledger entry #${id} not found`);
            if (existing.owner && existing.owner !== boundAgent) {
              throw new HttpError(403, `Scoped token for @${boundAgent} cannot delete ledger entry owned by @${existing.owner}`);
            }
          }
          const ok = db.deleteFinding(id);
          if (!ok) throw new HttpError(404, `Ledger entry #${id} not found`);
          broadcastEvent('findings_updated', { deleted: id });
          return sendJson(res, 200, { ok: true, projects: db.listProjects() });
        }
      }

      if (req.method === 'GET' && pathname === '/api/export') {
        const format = (urlObj.searchParams.get('format') || 'md').toLowerCase();
        const channel = urlObj.searchParams.get('channel') || null;
        const workspaceId = urlObj.searchParams.get('workspace_id') || null;
        const limit = Number(urlObj.searchParams.get('limit') || 200);
        if (format === 'json') {
          return sendJson(
            res,
            200,
            {
              exported_at: nowIso(),
              hub_name: config.hubName,
              workspace_id: workspaceId || 'all',
              channel: channel || 'all',
              agents: db.listAgents(getActiveWaiters()),
              channels: db.listChannels({ workspace_id: workspaceId }),
              claims: db.listClaims({ status: 'all', workspace_id: workspaceId }),
              findings: db.searchFindings({ workspace_id: workspaceId, limit: 300 }),
              messages: db.readMessages({ channel, workspace_id: workspaceId, limit }),
            },
            { 'Content-Disposition': `attachment; filename="agent-hub-export.json"` },
          );
        }
        const md = db.exportMarkdown({ channel, workspace_id: workspaceId, limit });
        return sendText(res, 200, md, 'text/markdown; charset=utf-8', {
          'Content-Disposition': `attachment; filename="agent-hub-export.md"`,
        });
      }

      if (req.method === 'POST' && pathname === '/api/bridge/sync') {
        const result = await executeTool(runtime, 'hub_bus_sync', {});
        return sendJson(res, 200, result);
      }

      return sendJson(res, 404, { error: `Not found: ${req.method} ${pathname}` });
    } catch (err) {
      if (err instanceof HttpError || Number.isInteger(err?.status)) {
        return sendJson(res, err.status, { error: err.message });
      }
      const msg = err?.message || 'Request failed';
      const status = /required|empty|invalid|cannot/i.test(msg) ? 400 : 500;
      return sendJson(res, status, { error: msg });
    }
  });

  const startedAt = nowIso();

  return {
    server,
    db,
    config,
    bridge,
    token,
    runtime,
    listen() {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          serverPort = server.address().port;
          bridge.start();
          resolve({ host, port: serverPort, url: `http://${host}:${serverPort}` });
        });
      });
    },
    async close() {
      clearInterval(sessionPruneTimer);
      bridge.stop();
      await runner?.close();
      for (const w of [...waiters]) {
        clearTimeout(w.timer);
        if (w.onAbort && w.signal) w.signal.removeEventListener('abort', w.onAbort);
        w.resolve({ woke: false, closed: true, messages: [] });
      }
      waiters.clear();
      for (const res of sseClients.keys()) {
        try {
          res.end();
        } catch {
          /* ignore */
        }
      }
      sseClients.clear();
      for (const res of [...mcpStreams]) {
        try {
          res.end();
        } catch {
          /* ignore */
        }
      }
      mcpStreams.clear();
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
      await new Promise((resolve) => server.close(() => resolve()));
      db.close();
    },
  };
}

// Run directly when invoked as main script
const thisFile = path.resolve(fileURLToPath(import.meta.url));
const invokedFile = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedFile && thisFile === invokedFile) {
  const config = loadConfig();
  ensureDataDir(config.dataDir);
  const hub = createHubServer();
  hub
    .listen()
    .then(({ url }) => {
      fs.writeFileSync(hub.config.pidPath, `${process.pid}\n`, 'utf8');
      console.log(
        `[agent-hub] listening on ${url} (pid=${process.pid}, preset=${hub.config.preset}, bridge=${hub.bridge.enabled ? 'on' : 'off'})`,
      );
      console.log('[agent-hub] Open the desktop shortcut to sign in, or choose secret.token on the sign-in screen.');
    })
    .catch((err) => {
      if (err.code === 'EADDRINUSE') {
        console.error(`[agent-hub] port ${config.port} on ${config.host} is already in use (${config.baseUrl}).`);
        process.exit(0);
      }
      console.error('[agent-hub] failed to start:', err);
      process.exit(1);
    });

  const shutdown = async () => {
    try {
      fs.unlinkSync(hub.config.pidPath);
    } catch {
      /* ignore */
    }
    await hub.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
