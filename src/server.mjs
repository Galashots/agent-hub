import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { URL, fileURLToPath } from 'node:url';
import { buildAgentCard, buildAgentsDirectory, handleA2aRpc } from './a2a.mjs';
import { AgentBusBridge } from './bridge.mjs';
import {
  SUPPORTED_SETUP_CLIENTS,
  VERSION,
  compareSemver,
  ensureDataDir,
  loadConfig,
  loadOrCreateToken,
  normalizeAgent,
  normalizeChannel,
  nowIso,
  resolveDefaultDataDir,
  timingSafeTokenEqual,
} from './config.mjs';
import { HubDB, extractReplayCsp } from './db.mjs';
import { MAX_SCREENSHOTS, MAX_SCREENSHOT_BYTES, MAX_GALLERY_BYTES } from './public/assets/chat-images.js';
import { desktopInventoryFile, readDesktopClients } from './desktop-clients.mjs';
import {
  buildClientDefinitions,
  getClientRestartHint,
  isClientConfigured,
  listSetupClients,
  resolveSetupClientId,
  setupClients,
} from './setup-clients.mjs';
import {
  LATEST_MCP_VERSION,
  MCP_TOOLS,
  SUPPORTED_MCP_VERSIONS,
  createMcpTraceBuffer,
  executeTool,
  handleMcpRpc,
} from './mcp-core.mjs';
import { Keychain, KEY_NAME_RE } from './runners/keychain.mjs';
import { RunnerManager } from './runners/manager.mjs';
import { ACP_PRESETS, CLI_PRESETS, MODEL_PRESETS } from './runners/presets.mjs';
import { redactSecrets } from './runners/schema.mjs';
import { createWorktree, getWorktreeDiff, listWorktrees, mergeWorktree, removeWorktree } from './worktrees.mjs';
import { WEBHOOK_TOKEN_KEY, sendWebhookNotification, validateWebhookConfigInput } from './notify.mjs';

export { compareSemver };

const ABOUT_LINKS = Object.freeze({
  repo: 'https://github.com/ichikuruma22-star/agent-hub',
  releases: 'https://github.com/ichikuruma22-star/agent-hub/releases',
  docs: 'https://ichikuruma22-star.github.io/agent-hub/',
});
const GITHUB_RELEASES_LATEST_API = 'https://api.github.com/repos/ichikuruma22-star/agent-hub/releases/latest';

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MCP_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const PATH_DIR_CACHE_TTL_MS = 30_000;

const pathDirCache = new Map(); // dir -> { at, entries: Map<lowerName, actualName> }

const ALLOWED_EDITORS = [
  { id: 'cursor', bins: ['cursor'], exeNames: ['Cursor.exe'], gotoArgs: (f, l) => (l ? ['--goto', `${f}:${l}`] : [f]) },
  { id: 'antigravity', bins: ['antigravity', 'agy'], exeNames: ['Antigravity.exe'], gotoArgs: (f, l) => (l ? ['--goto', `${f}:${l}`] : [f]) },
  { id: 'code', bins: ['code'], exeNames: ['Code.exe'], gotoArgs: (f, l) => (l ? ['--goto', `${f}:${l}`] : [f]) },
  { id: 'code-insiders', bins: ['code-insiders'], exeNames: ['Code - Insiders.exe'], gotoArgs: (f, l) => (l ? ['--goto', `${f}:${l}`] : [f]) },
  { id: 'windsurf', bins: ['windsurf'], exeNames: ['Windsurf.exe'], gotoArgs: (f, l) => (l ? ['--goto', `${f}:${l}`] : [f]) },
  { id: 'zed', bins: ['zed'], exeNames: ['zed.exe', 'Zed.exe'], gotoArgs: (f, l) => (l ? [`${f}:${l}`] : [f]) },
  { id: 'subl', bins: ['subl'], exeNames: ['subl.exe', 'sublime_text.exe'], gotoArgs: (f, l) => (l ? [`${f}:${l}`] : [f]) },
  { id: 'codium', bins: ['codium'], exeNames: ['VSCodium.exe'], gotoArgs: (f, l) => (l ? ['--goto', `${f}:${l}`] : [f]) },
];

function readCachedPathDir(dir) {
  const now = Date.now();
  const cached = pathDirCache.get(dir);
  if (cached && now - cached.at < PATH_DIR_CACHE_TTL_MS) {
    return cached.entries;
  }
  const entries = new Map();
  try {
    for (const name of fs.readdirSync(dir)) {
      entries.set(name.toLowerCase(), name);
    }
  } catch {
    /* ignore unreadable PATH entry */
  }
  pathDirCache.set(dir, { at: now, entries });
  return entries;
}

function isRegularFile(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

const WIN_CMD_UNSAFE_RE = /[&|<>^%!\r\n"]/;

function resolveEditorExecutable(candidatePath, spec, platform = process.platform) {
  if (platform !== 'win32') {
    return { file: candidatePath, prefixArgs: [] };
  }
  if (/\.(exe|com)$/i.test(candidatePath)) {
    return { file: candidatePath, prefixArgs: [] };
  }
  if (!/\.(cmd|bat)$/i.test(candidatePath)) {
    // On Windows, never select extensionless POSIX bash shims (they fail with ENOENT under shell: false).
    return null;
  }
  const dir = path.dirname(candidatePath);
  const searchDirs = [
    ...new Set([
      dir,
      path.resolve(dir, '..'),
      path.resolve(dir, '..', '..'),
      path.resolve(dir, '..', '..', '..'),
    ]),
  ];
  for (const exeName of spec.exeNames || []) {
    for (const candidateDir of searchDirs) {
      const exePath = path.join(candidateDir, exeName);
      if (isRegularFile(exePath)) return { file: exePath, prefixArgs: [] };
    }
  }
  try {
    const shim = fs.readFileSync(candidatePath, 'utf8');
    const exeMatch = /"%(?:~?dp0|dp0)%[\\/]([^"]+?\.(?:exe|com))"/i.exec(shim);
    if (exeMatch) {
      const exePath = path.resolve(dir, exeMatch[1]);
      if (isRegularFile(exePath)) return { file: exePath, prefixArgs: [] };
    }
    const jsMatch = /"%(?:~?dp0|dp0)%[\\/]([^"]+?\.(?:m?js|cjs))"/i.exec(shim);
    if (jsMatch) {
      const script = path.resolve(dir, jsMatch[1]);
      if (isRegularFile(script)) return { file: process.execPath, prefixArgs: [script] };
    }
  } catch {
    /* ignore */
  }
  // Fallback: invoke the .cmd/.bat shim via cmd.exe /d /c call (validated against metacharacters before spawn).
  const comspec = process.env.ComSpec || 'cmd.exe';
  return { file: comspec, prefixArgs: ['/d', '/c', 'call', candidatePath], viaCmd: true };
}

function detectInstalledEditors(env = process.env, platform = process.platform) {
  const rawPath = String(env.PATH || env.Path || '');
  const dirs = [...new Set(rawPath.split(path.delimiter).map((d) => d.trim()).filter(Boolean))];
  const dirMaps = dirs.map((dir) => ({ dir, entries: readCachedPathDir(dir) }));
  // On Windows, NEVER select extensionless POSIX bash shims (ext === '').
  const exts = platform === 'win32' ? ['.exe', '.com', '.cmd', '.bat'] : [''];
  const found = [];

  for (const spec of ALLOWED_EDITORS) {
    let hit = null;
    outer: for (const bin of spec.bins) {
      for (const ext of exts) {
        const needle = `${bin}${ext}`.toLowerCase();
        for (const { dir, entries } of dirMaps) {
          const actual = entries.get(needle);
          if (!actual) continue;
          const full = path.join(dir, actual);
          const resolved = resolveEditorExecutable(full, spec, platform);
          if (resolved) {
            hit = { id: spec.id, ...resolved, gotoArgs: spec.gotoArgs };
            break outer;
          }
        }
      }
    }
    if (hit) found.push(hit);
  }
  return found;
}

function isPathInsideRoot(targetPath, rootPath) {
  const normTarget = process.platform === 'win32' ? targetPath.toLowerCase() : targetPath;
  const normRoot = process.platform === 'win32' ? rootPath.toLowerCase() : rootPath;
  const trimmedRoot = normRoot.replace(/[\\/]+$/, '');
  return normTarget === trimmedRoot || normTarget.startsWith(`${trimmedRoot}${path.sep}`);
}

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

function createResilientKeychain(dataDir, token) {
  const primary = new Keychain();
  const vaultPath = path.join(dataDir, 'secrets.vault.json');
  const encKey = crypto.createHash('sha256').update(`agent-hub-vault-v1:${String(token || '')}`).digest();
  const cache = new Map();
  const missingCache = new Map(); // name -> timestamp ms (avoids repeated OS keychain probes for absent keys)
  let usingFallback = false;

  const readVault = () => {
    try {
      if (!fs.existsSync(vaultPath)) return {};
      const parsed = JSON.parse(fs.readFileSync(vaultPath, 'utf8'));
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  };

  const writeVault = (entries) => {
    fs.mkdirSync(path.dirname(vaultPath), { recursive: true });
    const tmp = `${vaultPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(entries, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    try {
      fs.chmodSync(tmp, 0o600);
    } catch {
      /* chmod unsupported on Windows */
    }
    fs.renameSync(tmp, vaultPath);
  };

  const encryptVal = (plain) => {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', encKey, iv);
    const ct = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return { v: 1, iv: iv.toString('base64'), tag: tag.toString('base64'), ct: ct.toString('base64') };
  };

  const decryptVal = (rec) => {
    if (!rec || typeof rec !== 'object' || !rec.iv || !rec.tag || !rec.ct) return null;
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', encKey, Buffer.from(rec.iv, 'base64'));
      decipher.setAuthTag(Buffer.from(rec.tag, 'base64'));
      const out = Buffer.concat([decipher.update(Buffer.from(rec.ct, 'base64')), decipher.final()]);
      return out.toString('utf8');
    } catch {
      return null;
    }
  };

  return {
    get storeName() {
      return usingFallback ? 'Local Encrypted Vault (0600 fallback)' : primary.storeName;
    },
    set(name, secret) {
      if (!KEY_NAME_RE.test(name)) throw new Error('key names use a-z, 0-9, ., - and _ (up to 64)');
      const value = String(secret ?? '');
      if (!value.trim()) throw new Error('the key is empty');
      if (value.length > 8192) throw new Error('the key is too long');
      try {
        primary.set(name, value);
        missingCache.delete(name);
        cache.set(name, value);
        if (fs.existsSync(vaultPath)) {
          const v = readVault();
          if (Object.prototype.hasOwnProperty.call(v, name)) {
            delete v[name];
            writeVault(v);
          }
        }
        return true;
      } catch {
        usingFallback = true;
        const v = readVault();
        v[name] = encryptVal(value);
        writeVault(v);
        missingCache.delete(name);
        cache.set(name, value);
        return true;
      }
    },
    get(name) {
      if (!KEY_NAME_RE.test(name)) return null;
      if (cache.has(name)) return cache.get(name);
      const missedAt = missingCache.get(name);
      if (missedAt && Date.now() - missedAt < 30_000) return null;
      try {
        const val = primary.get(name);
        if (val != null) {
          missingCache.delete(name);
          cache.set(name, val);
          return val;
        }
      } catch {
        usingFallback = true;
      }
      const v = readVault();
      if (Object.prototype.hasOwnProperty.call(v, name)) {
        const dec = decryptVal(v[name]);
        if (dec != null) {
          usingFallback = true;
          missingCache.delete(name);
          cache.set(name, dec);
          return dec;
        }
      }
      missingCache.set(name, Date.now());
      return null;
    },
    delete(name) {
      cache.delete(name);
      missingCache.set(name, Date.now());
      if (!KEY_NAME_RE.test(name)) return false;
      let removed = false;
      try {
        if (primary.delete(name)) removed = true;
      } catch {
        /* ignore unavailable OS keyring on delete */
      }
      if (fs.existsSync(vaultPath)) {
        const v = readVault();
        if (Object.prototype.hasOwnProperty.call(v, name)) {
          delete v[name];
          writeVault(v);
          removed = true;
        }
      }
      return removed;
    },
  };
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
  if (options.rootDir) config.rootDir = path.resolve(options.rootDir);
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
  const mcpStreams = new Map(); // res -> { sid, agent }
  const mcpSubscriptions = new Map(); // sessionKey ('*' or sid) -> Set<uri>
  const mcpEventLog = []; // [{ id, uri, notification }]
  const MAX_MCP_EVENT_LOG = 200;
  let mcpEventSeq = 0;
  const mcpTraces = createMcpTraceBuffer(500);
  const waiters = new Set();
  const proposalWaiters = new Map(); // seq -> Set<waiter>
  const mcpSessions = new Map();
  let serverPort = port;
  const startedAtMs = Date.now();
  const startedAt = nowIso();

  function getActiveWaiters() {
    const set = new Set();
    for (const w of waiters) set.add(w.agent);
    for (const pSet of proposalWaiters.values()) {
      for (const w of pSet) {
        if (w.agent) set.add(w.agent);
      }
    }
    return set;
  }

  function subscribeResource(sessionKey, uri) {
    const key = sessionKey || '*';
    if (!mcpSubscriptions.has(key)) mcpSubscriptions.set(key, new Set());
    mcpSubscriptions.get(key).add(uri);
  }

  function unsubscribeResource(sessionKey, uri) {
    const key = sessionKey || '*';
    const set = mcpSubscriptions.get(key);
    if (!set) return;
    set.delete(uri);
    if (set.size === 0) mcpSubscriptions.delete(key);
  }

  function isStreamSubscribedTo(info, uri) {
    if (info?.sid && mcpSubscriptions.get(info.sid)?.has(uri)) return true;
    if (mcpSubscriptions.get('*')?.has(uri)) return true;
    return false;
  }

  function notifyResourceUpdated(uris = []) {
    if (!uris.length) return;
    const unique = [...new Set(uris.filter(Boolean))];
    for (const uri of unique) {
      const evId = ++mcpEventSeq;
      const notification = {
        jsonrpc: '2.0',
        method: 'notifications/resources/updated',
        params: { uri },
      };
      mcpEventLog.push({ id: evId, uri, notification });
      if (mcpEventLog.length > MAX_MCP_EVENT_LOG) {
        mcpEventLog.splice(0, mcpEventLog.length - MAX_MCP_EVENT_LOG);
      }
      if (!mcpStreams.size) continue;
      const chunk = `id: ${evId}\nevent: message\ndata: ${JSON.stringify(notification)}\n\n`;
      for (const [streamRes, info] of [...mcpStreams.entries()]) {
        if (!isStreamSubscribedTo(info, uri)) continue;
        try {
          streamRes.write(chunk);
        } catch {
          mcpStreams.delete(streamRes);
        }
      }
    }
  }

  function resourceUrisForEvent(event, data) {
    if (!data || typeof data !== 'object') return [];
    if (event === 'message' || event === 'message_updated' || event === 'message_deleted') {
      const uris = ['hub://overview'];
      if (data.channel) uris.push(`hub://channels/${data.channel}/messages`);
      const threadRoot = data.reply_to || data.seq;
      if (threadRoot) uris.push(`hub://threads/${threadRoot}`);
      if (data.sender) uris.push(`hub://agents/${data.sender}`);
      return uris;
    }
    if (event === 'agents_updated') return ['hub://overview', 'hub://agents'];
    if (event === 'channels_updated') return ['hub://overview', 'hub://channels'];
    if (event === 'claims_updated') {
      const uris = ['hub://overview', 'hub://claims'];
      if (data.claim?.owner) uris.push(`hub://agents/${data.claim.owner}`);
      return uris;
    }
    if (event === 'findings_updated') {
      const uris = ['hub://overview', 'hub://findings'];
      if (data.finding?.project) uris.push(`hub://projects/${data.finding.project}/findings`);
      return uris;
    }
    return [];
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
    if (!ownerOnly && mcpSubscriptions.size > 0) {
      const uris = resourceUrisForEvent(event, data);
      if (uris.length) notifyResourceUpdated(uris);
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

  function getAttentionPayload({ agent = config.defaultHuman, workspaceId = null } = {}) {
    const cleanAgent = normalizeAgent(agent || config.defaultHuman, config.aliases) || config.defaultHuman;
    const cleanWs =
      workspaceId && String(workspaceId).trim() && String(workspaceId).trim().toLowerCase() !== 'all'
        ? String(workspaceId).trim().toLowerCase()
        : null;
    const summary = db.getAttentionSummary(cleanAgent, { workspaceId: cleanWs });
    let runnerApprovals = [];
    if (runner?.store && typeof runner.store.listApprovals === 'function') {
      try {
        runnerApprovals = runner.store.listApprovals({ status: 'pending', limit: 50 });
      } catch {
        runnerApprovals = [];
      }
    }
    return {
      ...summary,
      runner_approvals: runnerApprovals,
      count: summary.count + runnerApprovals.length,
    };
  }

  function broadcastAttention() {
    broadcastEvent('attention_updated', getAttentionPayload(), null, true);
  }

  function waitForProposalDecision({ seq, agent = '', timeoutMs = 60000, signal = null }) {
    const numSeq = Number(seq);
    const normAgent = agent ? normalizeAgent(agent, config.aliases) : '';
    const current = db.getMessage(numSeq);
    if (!current) {
      return Promise.resolve({ decided: false, decision: 'pending', note: '', decided_by: null, message: null });
    }
    if (current.proposal_status && current.proposal_status !== 'pending') {
      return Promise.resolve({
        decided: true,
        decision: current.proposal_status,
        note: current.proposal_decision_note || '',
        decided_by: current.proposal_decided_by || null,
        message: current,
      });
    }
    if (signal?.aborted) {
      return Promise.resolve({
        decided: false,
        aborted: true,
        decision: 'pending',
        note: '',
        decided_by: null,
        message: current,
      });
    }

    if (normAgent && normAgent !== 'system') {
      db.touchAgent(normAgent, 'waiting');
    }

    return new Promise((resolve) => {
      let settled = false;
      const finish = (val, nextStatus) => {
        if (settled) return;
        settled = true;
        clearTimeout(waiter.timer);
        const set = proposalWaiters.get(numSeq);
        if (set) {
          set.delete(waiter);
          if (set.size === 0) proposalWaiters.delete(numSeq);
        }
        if (signal && waiter.onAbort) signal.removeEventListener('abort', waiter.onAbort);
        if (normAgent && normAgent !== 'system') {
          db.touchAgent(normAgent, nextStatus);
        }
        broadcastEvent('agents_updated', { agents: db.listAgents(getActiveWaiters()) });
        resolve(val);
      };

      const waiter = {
        seq: numSeq,
        agent: normAgent,
        signal,
        resolve: (val) => finish(val, 'online'),
        timer: null,
        onAbort: null,
      };

      waiter.timer = setTimeout(() => {
        finish(
          {
            decided: false,
            timeout: true,
            decision: 'pending',
            note: '',
            decided_by: null,
            message: db.getMessage(numSeq),
          },
          'idle',
        );
      }, timeoutMs);

      if (signal) {
        waiter.onAbort = () => {
          finish(
            {
              decided: false,
              aborted: true,
              decision: 'pending',
              note: '',
              decided_by: null,
              message: db.getMessage(numSeq),
            },
            'online',
          );
        };
        signal.addEventListener('abort', waiter.onAbort, { once: true });
      }

      if (!proposalWaiters.has(numSeq)) proposalWaiters.set(numSeq, new Set());
      proposalWaiters.get(numSeq).add(waiter);
      broadcastEvent('agents_updated', { agents: db.listAgents(getActiveWaiters()) });
    });
  }

  function decideProposalAndNotify(seq, { decision, note = '', agent = config.defaultHuman } = {}) {
    const res = db.decideProposal(seq, { decision, note, agent });
    if (!res) return null;
    broadcastEvent('message_updated', res.message);
    broadcastEvent('proposal_decided', res);
    broadcastAttention();

    const set = proposalWaiters.get(res.seq);
    if (set && set.size > 0) {
      for (const w of [...set]) {
        w.resolve({
          decided: true,
          decision: res.decision,
          note: res.note,
          decided_by: res.decided_by,
          message: res.message,
        });
      }
    }
    return res;
  }

  function routeToRunners(message) {
    if (!runner) return;
    try {
      runner.onMessage(message);
    } catch (err) {
      console.error('[agent-hub] runner routing failed:', err?.message || err);
    }
  }

  const secretKeychain = options.secretKeychain || options.runnerKeychain || createResilientKeychain(config.dataDir, token);

  function dispatchWebhookNotification(event, payload = {}) {
    try {
      const whCfg = db.getWebhookConfig();
      if (!whCfg.enabled) return;
      if (!Array.isArray(whCfg.events) || !whCfg.events.includes(event)) return;
      let whToken = '';
      if (whCfg.has_token_hint) {
        try {
          whToken = secretKeychain.get(WEBHOOK_TOKEN_KEY) || '';
        } catch {
          whToken = '';
        }
      }
      void sendWebhookNotification({
        config: whCfg,
        token: whToken,
        event,
        title: payload.title || `Agent Hub · ${event}`,
        body: payload.body || '',
        hubName: config.hubName,
        details: payload,
        fetchImpl: options.webhookFetchImpl || null,
      }).catch(() => {});
    } catch {
      /* never block caller on webhook failure */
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
    const mentionsHuman =
      wake &&
      message.sender !== config.defaultHuman &&
      (message.mentions.includes(config.defaultHuman) || message.to.includes(config.defaultHuman));
    if (message.kind === 'proposal' || message.ack_required || mentionsHuman) {
      broadcastAttention();
    }
    if (message.kind === 'proposal') {
      dispatchWebhookNotification('proposal', {
        title: message.subject || `Proposal from @${message.sender}`,
        body: message.body,
        sender: message.sender,
        channel: message.channel,
        seq: message.seq,
      });
    } else if (mentionsHuman && !message.meta?.budget_exceeded) {
      dispatchWebhookNotification('mention', {
        title: `@${message.sender} mentioned @${config.defaultHuman} in #${message.channel}`,
        body: message.body,
        sender: message.sender,
        channel: message.channel,
        seq: message.seq,
      });
    }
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
    waitForProposalDecision,
    decideProposalAndNotify,
    broadcastAttention,
    dispatchWebhookNotification,
    subscribeResource,
    unsubscribeResource,
    mcpTraces,
    secretKeychain,
    getBaseUrl: () => `http://${host}:${serverPort}`,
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
      keychain: secretKeychain, // shared OS keychain (or test in-memory keychain)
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

  function isLoopbackRemoteIp(remoteAddress) {
    const ip = String(remoteAddress || '').trim().toLowerCase();
    return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
  }

  function isDirectLoopbackRequest(req) {
    if (!isLoopbackRemoteIp(req.socket?.remoteAddress)) return false;
    if (req.headers['x-forwarded-for'] !== undefined || req.headers.forwarded !== undefined) return false;
    const h = (req.headers.host || '').trim();
    if (!h) return false;
    try {
      const parsed = new URL(`http://${h}`);
      return isLoopbackHost(parsed.hostname.toLowerCase());
    } catch {
      return false;
    }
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

      // A2A v1.0 Agent Card discovery (public metadata only, zero secrets)
      if (req.method === 'GET' && (pathname === '/.well-known/agent-card.json' || pathname === '/.well-known/agent.json')) {
        const scheme = isHttpsProxyRequest(req) ? 'https' : 'http';
        const reqHost = (req.headers.host || `${host}:${serverPort}`).trim();
        return sendJson(res, 200, buildAgentCard(config, `${scheme}://${reqHost}`));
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
      const requireLocalOwner = (reqObj, what) => {
        requireOwner(what);
        if (boundAgent || actor !== 'human') {
          throw new HttpError(403, what);
        }
        if (!isDirectLoopbackRequest(reqObj)) {
          throw new HttpError(403, 'Automatic app setup is only available directly on the computer running Agent Hub');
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

      // ---------------- A2A v1.0 Auth-Gated Endpoints ----------------
      if (req.method === 'GET' && pathname === '/.well-known/agents.json') {
        return sendJson(res, 200, buildAgentsDirectory(db, getActiveWaiters()));
      }

      if (req.method === 'POST' && pathname === '/a2a/v1') {
        const payload = await readJsonBody(req);
        const explicitAgent = normalizeAgent(
          urlObj.searchParams.get('agent') || req.headers['x-hub-agent'] || '',
          config.aliases,
        );
        if (boundAgent) requireBoundMatch(explicitAgent, 'agent');
        const agentParam = boundAgent || explicitAgent || '';
        const t0 = performance.now();
        const reqBytes = Buffer.byteLength(JSON.stringify(payload || {}));
        const response = await handleA2aRpc(runtime, payload, agentParam, authCtx);
        const resBytes = response ? Buffer.byteLength(JSON.stringify(response)) : 0;
        const trace = mcpTraces.record({
          agent: agentParam || payload?.params?.metadata?.sender || 'a2a',
          transport: 'a2a',
          protocol_version: '1.0',
          method: payload?.method || 'a2a',
          tool: payload?.method === 'message/send' ? 'hub_post' : payload?.method === 'tasks/get' ? 'hub_read' : '',
          latency_ms: performance.now() - t0,
          ok: !response?.error,
          error: response?.error?.message || '',
          request_bytes: reqBytes,
          response_bytes: resBytes,
        });
        broadcastEvent('mcp_trace', trace);
        return sendJson(res, 200, response);
      }

      // ---------------- Streamable HTTP MCP Endpoint (/mcp) ----------------
      if (pathname === '/mcp') {
        const reqSid = req.headers['mcp-session-id'] ? String(req.headers['mcp-session-id']) : null;
        const existingSession = reqSid ? mcpSessions.get(reqSid) : null;
        const headerProtocolVersion = req.headers['mcp-protocol-version']
          ? String(req.headers['mcp-protocol-version']).trim()
          : '';
        const transportName = String(req.headers['x-hub-transport'] || '').trim().toLowerCase() === 'stdio' ? 'stdio' : 'http';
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

        if (headerProtocolVersion && !SUPPORTED_MCP_VERSIONS.includes(headerProtocolVersion)) {
          let rpcId = null;
          if (req.method === 'POST') {
            try {
              const badPayload = await readJsonBody(req);
              if (badPayload && !Array.isArray(badPayload)) rpcId = badPayload.id ?? null;
            } catch {
              /* ignore body read error on bad protocol version */
            }
          }
          const errBody = {
            jsonrpc: '2.0',
            id: rpcId,
            error: {
              code: -32022,
              message: `UnsupportedProtocolVersionError: Unsupported MCP-Protocol-Version '${headerProtocolVersion}'`,
              data: { requested: headerProtocolVersion, supported: SUPPORTED_MCP_VERSIONS },
            },
          };
          const trace = mcpTraces.record({
            agent: agentParam || 'anonymous',
            transport: transportName,
            protocol_version: headerProtocolVersion,
            method: 'protocol/version',
            tool: '',
            latency_ms: 0,
            ok: false,
            error: errBody.error.message,
            request_bytes: 0,
            response_bytes: Buffer.byteLength(JSON.stringify(errBody)),
          });
          broadcastEvent('mcp_trace', trace);
          return sendJson(res, 400, errBody);
        }

        if (req.method === 'DELETE') {
          if (reqSid) {
            mcpSessions.delete(reqSid);
            mcpSubscriptions.delete(reqSid);
          }
          res.writeHead(204, BASE_SECURITY_HEADERS);
          return res.end();
        }

        if (req.method === 'GET') {
          const streamInfo = { sid: reqSid || '*', agent: agentParam };
          res.writeHead(200, {
            ...BASE_SECURITY_HEADERS,
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
          });
          mcpStreams.set(res, streamInfo);
          res.write('retry: 3000\n: connected to agent-hub mcp\n\n');

          const lastEventRaw = req.headers['last-event-id'];
          const lastEventId = lastEventRaw != null && /^\d+$/.test(String(lastEventRaw).trim()) ? Number(lastEventRaw) : null;
          if (lastEventId != null && mcpEventLog.length > 0) {
            for (const ev of mcpEventLog) {
              if (ev.id <= lastEventId) continue;
              if (mcpSubscriptions.size > 0 && !isStreamSubscribedTo(streamInfo, ev.uri)) continue;
              res.write(`id: ${ev.id}\nevent: message\ndata: ${JSON.stringify(ev.notification)}\n\n`);
            }
          }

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
          const singleMetaVersion = !Array.isArray(payload)
            ? String(payload?.params?._meta?.['io.modelcontextprotocol/protocolVersion'] || '').trim()
            : '';
          const singleMethod = !Array.isArray(payload) ? payload?.method : '';
          const isStateless2026 =
            !reqSid &&
            (headerProtocolVersion === '2026-07-28' ||
              singleMetaVersion === '2026-07-28' ||
              singleMethod === 'server/discover');

          let sid = reqSid;
          const negotiatedVer = headerProtocolVersion || singleMetaVersion || existingSession?.protocolVersion || '';
          if (!isStateless2026) {
            if (!sid) {
              sid = crypto.randomUUID();
              mcpSessions.set(sid, {
                agent: agentParam,
                protocolVersion: negotiatedVer || '2025-03-26',
                created_at: nowIso(),
                lastActive: Date.now(),
              });
            } else {
              mcpSessions.set(sid, {
                agent: agentParam || existingSession?.agent || '',
                protocolVersion: negotiatedVer || existingSession?.protocolVersion || '2025-03-26',
                created_at: existingSession?.created_at || nowIso(),
                lastActive: Date.now(),
              });
            }
          }

          const ac = new AbortController();
          res.on('close', () => {
            if (!res.writableEnded) ac.abort();
          });

          const rpcOpts = {
            protocolVersion: headerProtocolVersion || undefined,
            sessionId: sid || '*',
          };

          const dispatchAndTrace = async (item) => {
            const t0 = performance.now();
            const reqBytes = Buffer.byteLength(JSON.stringify(item || {}));
            const r = await handleMcpRpc(runtime, item, agentParam, ac.signal, authCtx, rpcOpts);
            const resBytes = r ? Buffer.byteLength(JSON.stringify(r)) : 0;
            const itemVer =
              headerProtocolVersion ||
              item?.params?._meta?.['io.modelcontextprotocol/protocolVersion'] ||
              (item?.method === 'initialize' ? item?.params?.protocolVersion : '') ||
              existingSession?.protocolVersion ||
              '';
            if (sid && item?.method === 'initialize' && r?.result?.protocolVersion) {
              const cur = mcpSessions.get(sid);
              if (cur) cur.protocolVersion = r.result.protocolVersion;
            }
            const calledTool = item?.method === 'tools/call' ? item?.params?.name || '' : '';
            const isSecretRead = calledTool === 'hub_secret_get';
            const errMsg = r?.error?.message || (r?.result?.isError ? r?.result?.content?.[0]?.text || 'tool error' : '');
            const trace = mcpTraces.record({
              agent: agentParam || item?.params?.arguments?.agent || item?.params?.arguments?.from || 'anonymous',
              transport: transportName,
              protocol_version: itemVer,
              method: item?.method || 'unknown',
              tool: calledTool,
              latency_ms: performance.now() - t0,
              ok: !r?.error && !r?.result?.isError,
              error: errMsg ? redactSecrets(errMsg) : '',
              request_bytes: reqBytes,
              response_bytes: isSecretRead ? 0 : resBytes,
            });
            broadcastEvent('mcp_trace', trace);
            return r;
          };

          const extraHeaders = {};
          if (sid) extraHeaders['Mcp-Session-Id'] = String(sid);

          if (Array.isArray(payload)) {
            const responses = [];
            for (const item of payload) {
              const r = await dispatchAndTrace(item);
              if (r !== null) responses.push(r);
            }
            if (responses.length === 0) {
              res.writeHead(202, { ...BASE_SECURITY_HEADERS, ...extraHeaders });
              return res.end();
            }
            return sendJson(res, 200, responses, extraHeaders);
          }

          const response = await dispatchAndTrace(payload);
          const respVersion =
            response?.result?.protocolVersion ||
            headerProtocolVersion ||
            singleMetaVersion ||
            (singleMethod === 'server/discover' ? '2026-07-28' : '');
          if (respVersion) extraHeaders['MCP-Protocol-Version'] = String(respVersion);
          if (response === null) {
            res.writeHead(202, { ...BASE_SECURITY_HEADERS, ...extraHeaders });
            return res.end();
          }
          return sendJson(res, 200, response, extraHeaders);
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
          a2aCardUrl: '/.well-known/agent-card.json',
          mcpProtocolVersions: SUPPORTED_MCP_VERSIONS,
        });
      }

      // ---------------- About & Diagnostics (Opt-In Update Check) ----------------
      if (req.method === 'GET' && pathname === '/api/about') {
        const stats = db.getDbStats();
        return sendJson(res, 200, {
          name: 'Agent Hub',
          version: VERSION,
          node: process.version,
          platform: process.platform,
          arch: process.arch,
          uptime_sec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
          bind: config.bind || host,
          port: serverPort,
          data_dir: config.dataDir,
          zero_telemetry: true,
          zero_dependencies: true,
          license: 'MIT',
          protocols: {
            mcp: LATEST_MCP_VERSION,
            mcp_apps: 'SEP-1865',
            a2a: '1.0',
          },
          counts: {
            mcp_tools: MCP_TOOLS.length,
            setup_clients: SUPPORTED_SETUP_CLIENTS.length,
            model_presets: MODEL_PRESETS.length,
            acp_presets: ACP_PRESETS.length,
            cli_presets: CLI_PRESETS.length,
            channels: stats.channels,
            messages: stats.messages,
            agents: stats.agents,
            claims: stats.claims,
            findings: stats.findings,
            memories: stats.memories,
            secrets: stats.secrets,
          },
          links: ABOUT_LINKS,
        });
      }

      if (req.method === 'GET' && pathname === '/api/about/check-update') {
        const fetchFn = options.fetchImpl || globalThis.fetch;
        const apiUrl = options.updateCheckUrl || GITHUB_RELEASES_LATEST_API;
        try {
          const upstream = await fetchFn(apiUrl, {
            method: 'GET',
            headers: {
              Accept: 'application/vnd.github+json',
              'User-Agent': `agent-hub/${VERSION}`,
            },
            signal: AbortSignal.timeout(5000),
          });
          if (!upstream.ok) {
            const reason =
              upstream.status === 403 || upstream.status === 429
                ? 'GitHub API rate limit reached — try again later.'
                : `Release check returned HTTP ${upstream.status}.`;
            return sendJson(res, 200, {
              ok: false,
              current: VERSION,
              error: reason,
            });
          }
          const data = await upstream.json();
          const rawTag = String(data?.tag_name || '').trim();
          const latest = rawTag.replace(/^v/i, '');
          if (!latest || !/^\d+\.\d+\.\d+/.test(latest)) {
            return sendJson(res, 200, {
              ok: false,
              current: VERSION,
              error: 'Latest release tag could not be parsed.',
            });
          }
          const rawUrl = String(data?.html_url || '').trim();
          const releaseUrl = /^https:\/\/github\.com\/ichikuruma22-star\/agent-hub\//i.test(rawUrl)
            ? rawUrl
            : ABOUT_LINKS.releases;
          return sendJson(res, 200, {
            ok: true,
            current: VERSION,
            latest,
            update_available: compareSemver(latest, VERSION) > 0,
            release_url: releaseUrl,
            published_at: typeof data?.published_at === 'string' ? data.published_at : null,
          });
        } catch (err) {
          const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
          return sendJson(res, 200, {
            ok: false,
            current: VERSION,
            error: isTimeout
              ? 'Update check timed out (offline or blocked network).'
              : 'Could not reach GitHub Releases (offline or network unavailable).',
          });
        }
      }

      // ---------------- Attention Inbox, MCP Traces & Open-File ----------------
      if (req.method === 'GET' && pathname === '/api/attention') {
        const rawAgent = urlObj.searchParams.get('agent') || '';
        const targetAgent = boundAgent
          ? requireBoundMatch(rawAgent, 'agent')
          : normalizeAgent(rawAgent, config.aliases) || config.defaultHuman;
        const workspaceId = urlObj.searchParams.get('workspace_id') || urlObj.searchParams.get('workspaceId') || null;
        return sendJson(res, 200, getAttentionPayload({ agent: targetAgent, workspaceId }));
      }

      if (req.method === 'POST' && pathname === '/api/attention/read') {
        const body = await readJsonBody(req);
        const rawAgent = body?.agent || '';
        const targetAgent = boundAgent
          ? requireBoundMatch(rawAgent, 'agent')
          : normalizeAgent(rawAgent || config.defaultHuman, config.aliases) || config.defaultHuman;
        const rawWs = body?.workspace_id ?? body?.workspaceId ?? null;
        const workspaceId =
          rawWs && String(rawWs).trim() && String(rawWs).trim().toLowerCase() !== 'all'
            ? String(rawWs).trim().toLowerCase()
            : null;
        let targetSeq;
        if (body?.seq !== undefined && body?.seq !== null && body?.seq !== '') {
          const parsedSeq = Number(body.seq);
          if (!Number.isInteger(parsedSeq) || parsedSeq < 0) {
            throw new HttpError(400, 'seq must be a non-negative integer');
          }
          targetSeq = parsedSeq;
        } else {
          targetSeq = db.getLatestSeq(workspaceId);
        }
        const cursor = db.setCursor(targetAgent, targetSeq);
        broadcastAttention();
        const summary = getAttentionPayload({ agent: targetAgent, workspaceId });
        return sendJson(res, 200, {
          ok: true,
          agent: targetAgent,
          cursor,
          ...summary,
        });
      }

      if (pathname === '/api/mcp/traces') {
        if (req.method === 'GET') {
          const traces = mcpTraces.list({
            limit: urlObj.searchParams.get('limit') || 150,
            agent: urlObj.searchParams.get('agent') || '',
            transport: urlObj.searchParams.get('transport') || '',
            method: urlObj.searchParams.get('method') || '',
            tool: urlObj.searchParams.get('tool') || '',
            query: urlObj.searchParams.get('query') || '',
          });
          return sendJson(res, 200, {
            count: traces.length,
            traces,
            stats: mcpTraces.stats(),
          });
        }
        if (req.method === 'DELETE') {
          if (boundAgent) throw new HttpError(403, 'Scoped agent tokens cannot clear MCP traces');
          mcpTraces.clear();
          return sendJson(res, 200, { ok: true, count: 0, traces: [], stats: mcpTraces.stats() });
        }
      }

      if (req.method === 'POST' && pathname === '/api/open-file') {
        if (boundAgent) {
          throw new HttpError(403, 'Scoped agent tokens cannot open files in a local editor');
        }
        const body = await readJsonBody(req);
        const rawFile = String(body.file_path ?? body.file ?? body.path ?? '').trim();
        if (!rawFile || rawFile.includes('\0')) {
          throw new HttpError(400, 'file_path is required');
        }

        const workspaces = db.listWorkspaces({ includeArchived: false });
        const allowedRoots = [];
        const addRoot = (dir) => {
          if (!dir || typeof dir !== 'string') return;
          try {
            const real = fs.realpathSync(path.resolve(dir));
            if (!allowedRoots.includes(real)) allowedRoots.push(real);
          } catch {
            const resolved = path.resolve(dir);
            if (!allowedRoots.includes(resolved)) allowedRoots.push(resolved);
          }
        };
        addRoot(config.rootDir);
        for (const ws of workspaces) {
          if (ws.cwd) addRoot(ws.cwd);
        }

        // Resolve relative file_path against selected workspace cwd or ROOT_DIR
        let baseDir = config.rootDir;
        if (body.workspace_id) {
          const ws = db.getWorkspace(body.workspace_id);
          if (ws?.cwd) baseDir = ws.cwd;
        }
        const candidatePath = path.isAbsolute(rawFile) ? path.resolve(rawFile) : path.resolve(baseDir, rawFile);
        if (!fs.existsSync(candidatePath)) {
          // Check containment before returning 404 so outside paths always get 403
          if (!allowedRoots.some((root) => isPathInsideRoot(candidatePath, root))) {
            throw new HttpError(403, 'Path is outside registered workspace roots');
          }
          throw new HttpError(404, `File not found: ${rawFile}`);
        }

        let targetReal;
        try {
          targetReal = fs.realpathSync(candidatePath);
        } catch {
          throw new HttpError(404, `File not found: ${rawFile}`);
        }
        if (!allowedRoots.some((root) => isPathInsideRoot(targetReal, root))) {
          throw new HttpError(403, 'Path is outside registered workspace roots');
        }
        let st;
        try {
          st = fs.statSync(targetReal);
        } catch {
          throw new HttpError(404, `File not found: ${rawFile}`);
        }
        if (!st.isFile()) {
          throw new HttpError(400, 'Target path must be a regular file');
        }

        const lineNum = body.line != null && Number.isInteger(Number(body.line)) && Number(body.line) > 0 ? Number(body.line) : null;
        const detected = detectInstalledEditors(process.env, process.platform);
        const requestedEditor = body.editor ? String(body.editor).trim().toLowerCase() : '';
        if (requestedEditor && !ALLOWED_EDITORS.some((e) => e.id === requestedEditor)) {
          throw new HttpError(400, `Unsupported editor '${requestedEditor}'`);
        }
        const chosen = requestedEditor ? detected.find((e) => e.id === requestedEditor) || null : detected[0] || null;
        const availableEditors = detected.map((e) => e.id);

        if (body.dry_run === true || body.detect_only === true) {
          return sendJson(res, 200, {
            ok: true,
            dry_run: true,
            file: targetReal,
            line: lineNum,
            editor: chosen ? chosen.id : null,
            available_editors: availableEditors,
          });
        }
        if (!chosen) {
          return sendJson(res, 404, {
            error: 'No supported local editor found on PATH',
            file: targetReal,
            available_editors: availableEditors,
          });
        }

        const args = [...chosen.prefixArgs, ...chosen.gotoArgs(targetReal, lineNum)];
        if (chosen.viaCmd && args.some((a) => WIN_CMD_UNSAFE_RE.test(String(a)))) {
          return sendJson(res, 500, {
            ok: false,
            error: `Cannot safely launch ${chosen.id} via .cmd shim for path containing shell metacharacters`,
          });
        }
        try {
          await new Promise((resolve, reject) => {
            let settled = false;
            const done = (fn, val) => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              fn(val);
            };
            const timer = setTimeout(() => done(resolve), 1500);
            timer.unref?.();
            let child;
            try {
              child = spawn(chosen.file, args, {
                detached: true,
                stdio: 'ignore',
                windowsHide: true,
                shell: false,
              });
            } catch (err) {
              return done(reject, err);
            }
            // Attach error handler BEFORE unref() so async spawn errors (e.g. ENOENT) never crash Node.
            child.on('error', (err) => {
              if (!settled) done(reject, err);
            });
            child.once('spawn', () => {
              try {
                child.unref();
              } catch {
                /* ignore */
              }
              done(resolve);
            });
          });
        } catch (err) {
          return sendJson(res, 500, {
            ok: false,
            error: `Failed to launch ${chosen.id}: ${err?.message || err}`,
          });
        }
        return sendJson(res, 200, {
          ok: true,
          file: targetReal,
          line: lineNum,
          editor: chosen.id,
          available_editors: availableEditors,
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
        return sendJson(res, 200, { ok: true, backups: db.listBackups(path.join(config.dataDir, 'backups')) });
      }
      if (pathname === '/api/backups' && req.method === 'POST') {
        requireOwner('Creating backups is limited to the owner in the web UI');
        const backupsDir = path.join(config.dataDir, 'backups');
        const backup = db.createOnlineBackup(backupsDir);
        return sendJson(res, 201, {
          ok: true,
          name: backup.name,
          size_bytes: backup.size_bytes,
          bytes: backup.bytes,
          created_at: backup.created_at,
          sha256: backup.sha256,
          integrity: backup.integrity,
          backup,
          backups: db.listBackups(backupsDir),
        });
      }
      const backupDownloadMatch = /^\/api\/backups\/([^/]+)\/download$/.exec(pathname);
      if (backupDownloadMatch && req.method === 'GET') {
        requireOwner('Downloading backups is limited to the owner in the web UI');
        let rawName;
        try {
          rawName = decodeURIComponent(backupDownloadMatch[1]);
        } catch {
          throw new HttpError(400, 'Malformed backup filename');
        }
        const resolved = db.resolveBackupFile(path.join(config.dataDir, 'backups'), rawName);
        if (!resolved) throw new HttpError(404, `Backup '${rawName}' not found`);
        res.writeHead(200, {
          ...BASE_SECURITY_HEADERS,
          'Content-Type': 'application/x-sqlite3',
          'Content-Disposition': `attachment; filename="${resolved.name}"`,
          'Content-Length': String(resolved.size_bytes),
          'Cache-Control': 'no-store',
        });
        const stream = fs.createReadStream(resolved.fullPath);
        stream.on('error', () => {
          if (!res.writableEnded) res.end();
        });
        stream.pipe(res);
        return;
      }

      // ---------------- Shared Secrets Vault (OS Keychain-backed, never plaintext in logs/traces) ----------------
      if (pathname === '/api/secrets' && req.method === 'GET') {
        const agentFilter = boundAgent || (urlObj.searchParams.get('agent') ? normalizeAgent(urlObj.searchParams.get('agent'), config.aliases) : null);
        const secrets = db.listSecrets({ agent: agentFilter }).map((s) => {
          let hasValue = false;
          try {
            hasValue = secretKeychain.get(`secret.${s.name}`) != null;
          } catch {
            hasValue = false;
          }
          return { ...s, has_value: hasValue };
        });
        return sendJson(
          res,
          200,
          {
            ok: true,
            store: secretKeychain.storeName,
            secrets,
          },
          { 'Cache-Control': 'no-store' },
        );
      }

      if (pathname === '/api/secrets' && req.method === 'POST') {
        requireOwner('Managing shared secrets is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        const body = await readJsonBody(req);
        const normName = db.normalizeSecretName(body.name);
        const existingMeta = db.getSecretMeta(normName);
        const hasNewValue = body.value !== undefined && String(body.value).trim() !== '';
        if (!hasNewValue && !existingMeta) {
          throw new HttpError(400, 'Secret value is required');
        }
        if (hasNewValue) {
          secretKeychain.set(`secret.${normName}`, String(body.value));
        }
        const createdBy = normalizeAgent(body.sender || body.created_by || config.defaultHuman, config.aliases) || config.defaultHuman;
        const allowedAgents =
          body.allowed_agents !== undefined ? body.allowed_agents : existingMeta ? existingMeta.allowed_agents : [];
        const description =
          body.description !== undefined ? body.description : existingMeta ? existingMeta.description : '';
        const { secret, rotated } = db.upsertSecretMeta({
          name: normName,
          description,
          allowed_agents: allowedAgents,
          created_by: createdBy,
        });
        const enrichedSecret = {
          ...secret,
          has_value: secretKeychain.get(`secret.${normName}`) != null,
        };
        broadcastEvent('secrets_updated', { name: normName, rotated });

        let announcement = null;
        if (body.announce === true) {
          const ch = normalizeChannel(body.channel || 'general');
          const unrestricted = !secret.allowed_agents.length || secret.allowed_agents.includes('*');
          const recipients = unrestricted ? [] : secret.allowed_agents;
          const targetText = unrestricted ? 'all connected agents' : recipients.map((a) => `@${a}`).join(', ');
          const verb = rotated ? 'rotated' : 'shared';
          const descNote = secret.description ? ` — ${secret.description}` : '';
          announcement = postAndBroadcast({
            channel: ch,
            sender: createdBy,
            to: recipients,
            kind: 'status',
            subject: `Secret ${verb}: ${normName}`,
            body: `Secret \`${normName}\` ${verb} with ${targetText}${descNote}. Value stored in ${secretKeychain.storeName} (not in chat/DB). Authorized agents: call \`hub_secret_get({ name: "${normName}" })\`.`,
            meta: {
              actor: actor === 'human' ? 'human' : 'api',
              secret_notice: normName,
              ...(unrestricted ? { mention_all: true } : {}),
            },
            wake: body.wake !== false,
            client: 'web',
          });
        }
        return sendJson(
          res,
          201,
          { ok: true, secret: enrichedSecret, rotated, announced_seq: announcement?.message?.seq ?? null },
          { 'Cache-Control': 'no-store' },
        );
      }

      const secretRevealMatch = /^\/api\/secrets\/([^/]+)\/reveal$/.exec(pathname);
      if (secretRevealMatch && req.method === 'POST') {
        requireOwner('Revealing secret values is limited to the owner in the web UI');
        let decodedName;
        try {
          decodedName = decodeURIComponent(secretRevealMatch[1]);
        } catch {
          throw new HttpError(400, 'Malformed secret name');
        }
        const normName = db.normalizeSecretName(decodedName);
        const meta = db.getSecretMeta(normName);
        if (!meta) throw new HttpError(404, `Secret "${normName}" not found`);
        const value = secretKeychain.get(`secret.${normName}`);
        if (value == null) throw new HttpError(404, `Secret "${normName}" is missing from OS Keychain`);
        db.recordSecretAccess(normName, config.defaultHuman, 'reveal');
        return sendJson(res, 200, { ok: true, name: normName, value }, { 'Cache-Control': 'no-store' });
      }

      const secretAuditMatch = /^\/api\/secrets\/([^/]+)\/audit$/.exec(pathname);
      if (secretAuditMatch && req.method === 'GET') {
        requireOwner('Viewing secret access audit logs is limited to the owner in the web UI');
        let decodedName;
        try {
          decodedName = decodeURIComponent(secretAuditMatch[1]);
        } catch {
          throw new HttpError(400, 'Malformed secret name');
        }
        const normName = db.normalizeSecretName(decodedName);
        return sendJson(res, 200, { ok: true, name: normName, log: db.listSecretAccessLog(normName) }, { 'Cache-Control': 'no-store' });
      }

      const secretItemMatch = /^\/api\/secrets\/([^/]+)$/.exec(pathname);
      if (secretItemMatch && req.method === 'DELETE') {
        requireOwner('Deleting shared secrets is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        let decodedName;
        try {
          decodedName = decodeURIComponent(secretItemMatch[1]);
        } catch {
          throw new HttpError(400, 'Malformed secret name');
        }
        const normName = db.normalizeSecretName(decodedName);
        const deleted = db.deleteSecretMeta(normName, config.defaultHuman);
        secretKeychain.delete(`secret.${normName}`);
        if (!deleted) throw new HttpError(404, `Secret "${normName}" not found`);
        broadcastEvent('secrets_updated', { name: normName, deleted: true });
        return sendJson(res, 200, { ok: true, deleted: true, name: normName }, { 'Cache-Control': 'no-store' });
      }

      // ---------------- Git Worktree Isolation & Merge Manager ----------------
      const resolveWorktreeRepoRoot = (workspaceId) => {
        const cleanWs = workspaceId && String(workspaceId).trim() && String(workspaceId).trim().toLowerCase() !== 'all'
          ? String(workspaceId).trim().toLowerCase()
          : '';
        if (cleanWs) {
          const ws = db.getWorkspace(cleanWs);
          if (ws?.cwd) return ws.cwd;
        }
        const defWs = db.getWorkspace('default');
        return defWs?.cwd || config.rootDir || process.cwd();
      };

      if (pathname === '/api/worktrees' && req.method === 'GET') {
        const wsId = urlObj.searchParams.get('workspace_id') || '';
        const repoHint = resolveWorktreeRepoRoot(wsId);
        const listing = await listWorktrees(repoHint, { env: options.runnerEnv || process.env });
        return sendJson(res, 200, listing);
      }

      if (pathname === '/api/worktrees' && req.method === 'POST') {
        requireOwner('Creating git worktrees is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        const body = await readJsonBody(req);
        const repoHint = resolveWorktreeRepoRoot(body.workspace_id || '');
        const created = await createWorktree(
          repoHint,
          { agent: body.agent, slug: body.slug, base_branch: body.base_branch || '' },
          { env: options.runnerEnv || process.env },
        );
        broadcastEvent('worktrees_updated', { action: 'created', id: created.worktree.id, workspace_id: body.workspace_id || 'default' });
        return sendJson(res, 201, created);
      }

      const wtDiffMatch = /^\/api\/worktrees\/([^/]+)\/diff$/.exec(pathname);
      if (wtDiffMatch && req.method === 'GET') {
        let wtId;
        try {
          wtId = decodeURIComponent(wtDiffMatch[1]);
        } catch {
          throw new HttpError(400, 'Malformed worktree id');
        }
        const wsId = urlObj.searchParams.get('workspace_id') || '';
        const baseBranch = urlObj.searchParams.get('base_branch') || '';
        const repoHint = resolveWorktreeRepoRoot(wsId);
        const diff = await getWorktreeDiff(repoHint, wtId, { base_branch: baseBranch }, { env: options.runnerEnv || process.env });
        return sendJson(res, 200, diff);
      }

      const wtMergeMatch = /^\/api\/worktrees\/([^/]+)\/merge$/.exec(pathname);
      if (wtMergeMatch && req.method === 'POST') {
        requireOwner('Merging git worktrees is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        let wtId;
        try {
          wtId = decodeURIComponent(wtMergeMatch[1]);
        } catch {
          throw new HttpError(400, 'Malformed worktree id');
        }
        const body = await readJsonBody(req);
        const repoHint = resolveWorktreeRepoRoot(body.workspace_id || '');
        const result = await mergeWorktree(
          repoHint,
          wtId,
          { strategy: body.strategy || 'merge', remove_after: body.remove_after === true },
          { env: options.runnerEnv || process.env },
        );
        if (!result.ok && result.conflict) {
          return sendJson(res, 409, {
            ok: false,
            conflict: true,
            id: result.id,
            branch: result.branch,
            base_branch: result.base_branch,
            error: result.error,
          });
        }
        broadcastEvent('worktrees_updated', { action: 'merged', id: result.id, workspace_id: body.workspace_id || 'default' });
        return sendJson(res, 200, result);
      }

      const wtItemMatch = /^\/api\/worktrees\/([^/]+)$/.exec(pathname);
      if (wtItemMatch && req.method === 'DELETE') {
        requireOwner('Removing git worktrees is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        let wtId;
        try {
          wtId = decodeURIComponent(wtItemMatch[1]);
        } catch {
          throw new HttpError(400, 'Malformed worktree id');
        }
        const body = await readJsonBody(req).catch(() => ({}));
        const wsId = urlObj.searchParams.get('workspace_id') || body.workspace_id || '';
        const force =
          urlObj.searchParams.get('force') === 'true' ||
          urlObj.searchParams.get('force') === '1' ||
          body.force === true;
        const repoHint = resolveWorktreeRepoRoot(wsId);
        const result = await removeWorktree(repoHint, wtId, { force }, { env: options.runnerEnv || process.env });
        broadcastEvent('worktrees_updated', { action: 'removed', id: result.id, workspace_id: wsId || 'default' });
        return sendJson(res, 200, result);
      }

      // ---------------- Token Usage & Cost Telemetry ----------------
      if (pathname === '/api/usage' && req.method === 'GET') {
        const wsId = urlObj.searchParams.get('workspace_id') || null;
        const runnerAgents = runner ? runner.listAgents() : [];
        return sendJson(res, 200, db.getUsageSummary({ workspace_id: wsId, runnerAgents }));
      }

      // ---------------- Opt-In Out-of-Band Push Webhooks (Strictly OFF by default) ----------------
      const toPublicWebhook = (cfg, hasToken) => ({
        enabled: Boolean(cfg.enabled),
        kind: cfg.kind,
        url: cfg.url,
        chat_id: cfg.chat_id,
        events: cfg.events,
        has_token: Boolean(hasToken),
      });

      const readWebhookHasToken = (cfg) => {
        if (!cfg?.has_token_hint) return false;
        try {
          return Boolean(secretKeychain.get(WEBHOOK_TOKEN_KEY));
        } catch {
          return false;
        }
      };

      if (pathname === '/api/webhooks' && req.method === 'GET') {
        if (boundAgent) {
          throw new HttpError(403, `Scoped token for @${boundAgent} cannot view webhook settings`);
        }
        const cfg = db.getWebhookConfig();
        const masked = toPublicWebhook(cfg, readWebhookHasToken(cfg));
        return sendJson(res, 200, { ok: true, ...masked, webhook: masked }, { 'Cache-Control': 'no-store' });
      }

      if (pathname === '/api/webhooks' && req.method === 'PUT') {
        requireOwner('Configuring push webhooks is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        const body = await readJsonBody(req);
        const existing = db.getWebhookConfig();
        const hasStoredToken = readWebhookHasToken(existing);
        const { config: nextCfg, nextToken, clearToken } = validateWebhookConfigInput(body, existing, { hasStoredToken });
        let nextHasToken = hasStoredToken;
        if (clearToken) {
          secretKeychain.delete(WEBHOOK_TOKEN_KEY);
          nextHasToken = false;
        } else if (nextToken) {
          secretKeychain.set(WEBHOOK_TOKEN_KEY, nextToken);
          nextHasToken = true;
        }
        const saved = db.saveWebhookConfig({ ...nextCfg, has_token_hint: nextHasToken });
        const masked = toPublicWebhook(saved, nextHasToken);
        broadcastEvent('webhooks_updated', masked, null, true);
        return sendJson(res, 200, { ok: true, ...masked, webhook: masked }, { 'Cache-Control': 'no-store' });
      }

      if (pathname === '/api/webhooks/test' && req.method === 'POST') {
        requireOwner('Testing push webhooks is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        const body = await readJsonBody(req).catch(() => ({}));
        const saved = db.getWebhookConfig();
        let storedToken = '';
        if (saved.has_token_hint) {
          try {
            storedToken = secretKeychain.get(WEBHOOK_TOKEN_KEY) || '';
          } catch {
            storedToken = '';
          }
        }
        const mergedCfg = {
          kind: body.kind !== undefined ? String(body.kind).trim().toLowerCase() : saved.kind,
          url: body.url !== undefined ? String(body.url).trim() : saved.url,
          chat_id: body.chat_id !== undefined ? String(body.chat_id).trim() : saved.chat_id,
        };
        const effectiveToken = typeof body.token === 'string' && body.token.trim() ? body.token.trim() : storedToken;
        const result = await sendWebhookNotification({
          config: mergedCfg,
          token: effectiveToken,
          event: 'test',
          title: `Test notification from ${config.hubName}`,
          body: 'Agent Hub push webhooks are connected and working.',
          hubName: config.hubName,
          details: { test: true },
          fetchImpl: options.webhookFetchImpl || null,
        });
        return sendJson(res, result.ok ? 200 : 502, result, { 'Cache-Control': 'no-store' });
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

      // ---------------- 1-Click Local App Auto-Setup (/api/setup/*, loopback owner-only) ----------------
      if (pathname.startsWith('/api/setup/')) {
        const DESKTOP_CLIENT_INVENTORY_MAP = {
          'claude code cli': 'claude',
          'claude code': 'claude',
          'claude desktop': 'claude-desktop',
          'codex cli': 'codex',
          'codex desktop': 'codex',
          'gemini cli': 'gemini-cli',
          cursor: 'cursor',
          antigravity: 'antigravity',
          windsurf: 'windsurf',
          'vs code': 'vscode',
          'visual studio code': 'vscode',
          'lm studio': 'lmstudio',
          zed: 'zed',
          'zed editor': 'zed',
          'trae ide': 'trae',
          trae: 'trae',
          'trae cn': 'trae-cn',
          'warp terminal': 'warp',
          warp: 'warp',
        };

        const buildLocalSetupOptions = ({ scope = 'user', cwd = config.rootDir } = {}) => {
          const defaultDataDir = path.resolve(resolveDefaultDataDir(config.rootDir));
          const currentDataDir = path.resolve(config.dataDir);
          const isDefaultDataDir =
            process.platform === 'win32'
              ? currentDataDir.toLowerCase() === defaultDataDir.toLowerCase()
              : currentDataDir === defaultDataDir;
          const explicitDataDir = isDefaultDataDir ? '' : currentDataDir;
          const isDefaultUrl = host === '127.0.0.1' && Number(serverPort) === 18790;
          const explicitUrl = isDefaultUrl ? '' : `http://${host}:${serverPort}`;

          const setupEnv = options.setupEnv || process.env;
          const setupHomeDir = options.setupHomeDir || undefined;
          const setupAppDataDir =
            options.setupAppDataDir ||
            (options.setupEnv && options.setupEnv.APPDATA) ||
            (setupHomeDir ? path.join(setupHomeDir, 'AppData', 'Roaming') : undefined);
          const detectCli =
            options.setupDetectCli !== undefined
              ? Boolean(options.setupDetectCli)
              : options.setupEnv !== undefined
                ? true
                : !setupHomeDir;

          return {
            config,
            scope,
            cwd,
            homeDir: setupHomeDir,
            appDataDir: setupAppDataDir,
            env: setupEnv,
            detectCli,
            nodePath: process.execPath,
            stdioPath: path.join(config.rootDir, 'mcp-stdio.mjs'),
            explicitDataDir,
            explicitUrl,
          };
        };

        const parseSetupPayload = (body, { allowMultiple = false } = {}) => {
          if (!body || typeof body !== 'object' || Array.isArray(body)) {
            throw new HttpError(400, 'Request body must be a JSON object');
          }
          if (body.path !== undefined || body.targetPath !== undefined || body.cwd !== undefined) {
            throw new HttpError(400, 'Raw config paths and arbitrary cwd are not allowed; use workspace_id for project scope');
          }
          const action =
            body.action === undefined || body.action === ''
              ? 'connect'
              : String(body.action).trim().toLowerCase();
          if (action !== 'connect' && action !== 'disconnect') {
            throw new HttpError(400, `Unsupported setup action '${action}' (expected 'connect' or 'disconnect')`);
          }
          const scope =
            body.scope === undefined || body.scope === ''
              ? 'user'
              : String(body.scope).trim().toLowerCase();
          if (scope !== 'user' && scope !== 'project') {
            throw new HttpError(400, `Unsupported setup scope '${scope}' (expected 'user' or 'project')`);
          }
          let cwd = config.rootDir;
          if (scope === 'project') {
            const wsId = String(body.workspace_id || body.workspaceId || 'default').trim().toLowerCase();
            const ws = db.getWorkspace(wsId);
            if (!ws) throw new HttpError(404, `Workspace '${wsId}' not found`);
            cwd = ws.cwd || config.rootDir;
          }

          let agent = '';
          if (body.agent !== undefined && body.agent !== null && String(body.agent).trim() !== '') {
            const rawAgent = String(body.agent).trim();
            const normAgent = normalizeAgent(rawAgent, config.aliases);
            if (!normAgent || normAgent.length > 40) {
              throw new HttpError(400, `Invalid agent handle '${rawAgent}'`);
            }
            agent = normAgent;
          }

          const clientIds = [];
          const addClient = (raw) => {
            if (typeof raw !== 'string' || !raw.trim()) {
              throw new HttpError(400, 'Client ID must be a non-empty string');
            }
            const resolved = resolveSetupClientId(raw);
            if (!resolved) {
              throw new HttpError(
                400,
                `Unknown client '${raw}'. Must be one of the ${SUPPORTED_SETUP_CLIENTS.length} supported apps.`,
              );
            }
            if (!clientIds.includes(resolved)) clientIds.push(resolved);
          };

          if (allowMultiple && Array.isArray(body.clients)) {
            if (body.clients.length === 0) {
              throw new HttpError(400, 'clients array must not be empty');
            }
            if (body.clients.length > SUPPORTED_SETUP_CLIENTS.length) {
              throw new HttpError(400, 'Too many clients specified');
            }
            for (const item of body.clients) addClient(item);
          } else if (body.client !== undefined) {
            addClient(body.client);
          } else {
            throw new HttpError(400, allowMultiple ? 'client or clients is required' : 'client is required');
          }

          return { action, scope, cwd, agent, clientIds };
        };

        if (req.method === 'GET' && pathname === '/api/setup/clients') {
          requireOwner('Viewing automatic app setup is limited to the owner in the web UI');
          if (boundAgent || actor !== 'human') {
            throw new HttpError(403, 'Viewing automatic app setup is limited to the owner in the web UI');
          }
          if (!isDirectLoopbackRequest(req)) {
            return sendJson(res, 200, {
              ok: true,
              local_setup_available: false,
              total: 0,
              detected: 0,
              configured_count: 0,
              clients: [],
            });
          }

          const setupOpts = buildLocalSetupOptions({ scope: 'user' });
          const listing = listSetupClients(setupOpts);
          const clients = listing.clients.map((c) => ({
            ...c,
            detectedBy: [...c.detectedBy],
            configuredPaths: [...c.configuredPaths],
            restart_hint: c.restartHint,
          }));
          const byId = new Map(clients.map((c) => [c.id, c]));
          const byLowerLabel = new Map(clients.map((c) => [c.label.toLowerCase(), c]));

          try {
            const invFile =
              options.desktopInventoryFile !== undefined
                ? options.desktopInventoryFile
                : options.setupHomeDir
                  ? null
                  : desktopInventoryFile();
            if (invFile) {
              const inv = await readDesktopClients(invFile);
              if (inv.available && Array.isArray(inv.clients)) {
                for (const rawName of inv.clients) {
                  const key = String(rawName || '').trim().toLowerCase();
                  if (!key) continue;
                  const mappedId = DESKTOP_CLIENT_INVENTORY_MAP[key] || resolveSetupClientId(key);
                  const entry = (mappedId ? byId.get(mappedId) : null) || byLowerLabel.get(key) || null;
                  if (entry) {
                    entry.detected = true;
                    if (!entry.detectedBy.includes('desktop-app')) entry.detectedBy.push('desktop-app');
                  }
                }
              }
            }
          } catch {
            /* desktop inventory is optional; ignore unreadable inventory */
          }

          return sendJson(res, 200, {
            ok: true,
            local_setup_available: true,
            total: clients.length,
            detected: clients.filter((c) => c.detected).length,
            configured_count: clients.filter((c) => c.configured).length,
            clients,
          });
        }

        if (req.method === 'POST' && pathname === '/api/setup/preview') {
          requireLocalOwner(req, 'Automatic app setup is limited to the local owner in the web UI');
          const body = await readJsonBody(req);
          const { action, scope, cwd, agent, clientIds } = parseSetupPayload(body, { allowMultiple: false });
          const clientId = clientIds[0];
          const setupOpts = buildLocalSetupOptions({ scope, cwd });
          const defs = buildClientDefinitions({
            homeDir: setupOpts.homeDir || os.homedir(),
            cwd: setupOpts.cwd,
            platform: process.platform,
            appDataDir: setupOpts.appDataDir,
            env: setupOpts.env,
          });
          const def = defs.find((d) => d.id === clientId);
          const report = setupClients({
            ...setupOpts,
            clients: [clientId],
            agent,
            dryRun: true,
            uninstall: action === 'disconnect',
          });
          const files = report.results.map((r) => {
            const exists = Boolean(r.path && fs.existsSync(r.path));
            return {
              path: r.path,
              format: r.format,
              exists,
              status: r.status,
              backup_guaranteed: exists,
              preview: r.preview || '',
              ...(r.reason ? { reason: r.reason } : {}),
              ...(r.error ? { error: r.error } : {}),
            };
          });
          const alreadyConnected = files.some((f) => Boolean(f.path && f.format && isClientConfigured(f.path, f.format)));
          const label = def?.label || report.results[0]?.label || clientId;
          const resolvedAgent = agent || def?.defaultAgent || report.results[0]?.agent || clientId;
          const restartHint = getClientRestartHint(clientId, label);

          return sendJson(res, 200, {
            ok: report.ok,
            client: clientId,
            label,
            agent: resolvedAgent,
            action,
            already_connected: alreadyConnected,
            restart_hint: restartHint,
            files,
          });
        }

        if (req.method === 'POST' && pathname === '/api/setup/apply') {
          requireLocalOwner(req, 'Automatic app setup is limited to the local owner in the web UI');
          const body = await readJsonBody(req);
          const { action, scope, cwd, agent, clientIds } = parseSetupPayload(body, { allowMultiple: true });
          const setupOpts = buildLocalSetupOptions({ scope, cwd });
          const defs = buildClientDefinitions({
            homeDir: setupOpts.homeDir || os.homedir(),
            cwd: setupOpts.cwd,
            platform: process.platform,
            appDataDir: setupOpts.appDataDir,
            env: setupOpts.env,
          });
          const report = setupClients({
            ...setupOpts,
            clients: clientIds,
            agent,
            dryRun: false,
            uninstall: action === 'disconnect',
          });
          const results = report.results.map((r) => ({
            client: r.client,
            label: r.label,
            agent: r.agent,
            path: r.path,
            status: r.status,
            backup: r.backup || null,
            ...(r.reason ? { reason: r.reason } : {}),
            ...(r.error ? { error: r.error } : {}),
          }));
          const connected =
            action === 'connect'
              ? Boolean(
                  report.ok &&
                    results.some((r) => r.status === 'created' || r.status === 'updated' || r.status === 'unchanged'),
                )
              : false;
          const primaryDef = defs.find((d) => d.id === clientIds[0]);
          const restartHint =
            clientIds.length === 1
              ? getClientRestartHint(clientIds[0], primaryDef?.label || results[0]?.label || clientIds[0])
              : action === 'connect'
                ? 'Restart your newly connected AI apps to load Agent Hub'
                : 'Restart your disconnected AI apps to apply changes';

          broadcastEvent(
            'setup_updated',
            {
              action,
              clients: clientIds,
              connected,
              ok: report.ok,
            },
            null,
            true,
          );

          return sendJson(res, 200, {
            ok: report.ok,
            action,
            connected,
            restart_hint: restartHint,
            results,
          });
        }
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
          ack_required: Boolean(body.ack_required),
          delivery_mode: body.delivery_mode || 'steer',
          proposal_status: body.proposal_status || null,
          wake: body.wake !== false,
          forceWake: Boolean(body.force_wake),
          client: body.client || 'web',
        });
        return sendJson(res, 201, result);
      }

      const msgDecideMatch = /^\/api\/messages\/(\d+)\/decide$/.exec(pathname);
      if (msgDecideMatch && req.method === 'POST') {
        if (boundAgent) {
          throw new HttpError(403, `Scoped token for @${boundAgent} cannot approve or reject proposals`);
        }
        const seq = Number(msgDecideMatch[1]);
        const body = await readJsonBody(req);
        const decider = normalizeAgent(body.agent || config.defaultHuman, config.aliases) || config.defaultHuman;
        const result = decideProposalAndNotify(seq, {
          decision: body.decision,
          note: body.note || '',
          agent: decider,
        });
        if (!result) throw new HttpError(404, `Message #${seq} not found`);
        return sendJson(res, 200, result);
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
        if (String(body.reaction || '').trim().toLowerCase() === 'ack') {
          broadcastAttention();
        }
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

      if (req.method === 'GET' && pathname === '/api/claims/ready') {
        const claims = db.listReadyClaims({
          contest: urlObj.searchParams.get('contest') || null,
          project: urlObj.searchParams.get('project') || null,
          workspace_id: urlObj.searchParams.get('workspace_id') || null,
          owner: urlObj.searchParams.get('owner') || null,
          priority: urlObj.searchParams.get('priority') || null,
        });
        return sendJson(res, 200, {
          count: claims.length,
          ready_keys: claims.map((c) => c.scope_key),
          claims,
        });
      }

      if (req.method === 'GET' && pathname === '/api/claims/check') {
        const filesList = [];
        const rawFiles = urlObj.searchParams.get('files');
        if (rawFiles) {
          for (const f of rawFiles.split(',')) {
            const clean = f.trim();
            if (clean) filesList.push(clean);
          }
        }
        for (const f of urlObj.searchParams.getAll('file')) {
          const clean = String(f || '').trim();
          if (clean) filesList.push(clean);
        }
        const rawAgent = urlObj.searchParams.get('agent') || '';
        const agent = boundAgent ? requireBoundMatch(rawAgent, 'agent') : rawAgent;
        const wsId = urlObj.searchParams.get('workspace_id') || null;
        return sendJson(res, 200, db.checkFileLeases(filesList, agent, wsId));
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
          if (body.status !== undefined) broadcastAttention();
          if (updated.status === 'blocked') {
            dispatchWebhookNotification('blocked', {
              title: `Scope blocked: ${updated.scope_key}`,
              body: updated.notes || updated.target || updated.scope_key,
              scope_key: updated.scope_key,
              owner: updated.owner,
            });
          }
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
        if (format === 'replay' || format === 'html') {
          const html = db.exportReplayHtml({
            channel,
            workspace_id: workspaceId,
            limit,
            hubName: config.hubName,
          });
          const disposition = urlObj.searchParams.get('download') === '1' ? 'attachment' : 'inline';
          return sendText(res, 200, html, 'text/html; charset=utf-8', {
            'Content-Disposition': `${disposition}; filename="agent-hub-replay.html"`,
            'Content-Security-Policy': extractReplayCsp(html),
          });
        }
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
      for (const set of [...proposalWaiters.values()]) {
        for (const w of [...set]) {
          clearTimeout(w.timer);
          if (w.onAbort && w.signal) w.signal.removeEventListener('abort', w.onAbort);
          w.resolve({ decided: false, closed: true, decision: 'pending', note: '', decided_by: null, message: null });
        }
      }
      proposalWaiters.clear();
      for (const res of sseClients.keys()) {
        try {
          res.end();
        } catch {
          /* ignore */
        }
      }
      sseClients.clear();
      for (const res of mcpStreams.keys()) {
        try {
          res.end();
        } catch {
          /* ignore */
        }
      }
      mcpStreams.clear();
      mcpSubscriptions.clear();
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
