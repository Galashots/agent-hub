#!/usr/bin/env node
/**
 * Agent Hub CLI — zero-dependency command-line interface for managing the local hub,
 * auto-configuring 35 AI coding apps (global & Chinese ecosystem), managing git worktrees,
 * installing git lease guards, proxying stdio MCP, and messaging across peers.
 */
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  VERSION,
  acquireStartupLock,
  ensureDataDir,
  loadConfig,
  readExistingToken,
  rotateLogIfLarge,
} from './src/config.mjs';
import {
  CLIENT_ALIASES,
  CLIENT_GROUPS,
  SUPPORTED_HOOK_CLIENTS,
  SUPPORTED_SETUP_CLIENTS,
  applyHooksConfig,
  backupFile,
  buildChatGptConnectorSnippet,
  buildClientDefinitions,
  buildStdioArgs,
  computeClientMutation,
  getClientRestartHint,
  getHooksStatus,
  isClientConfigured,
  listSetupClients,
  readJsonObject,
  removeGooseExtension,
  removeHermesMcpServer,
  removeTomlArrayTable,
  removeTomlSection,
  renderContinueYaml,
  renderGooseExtensionLines,
  renderHermesMcpLines,
  resolveHooksClientId,
  setupClients,
  stripJsonc,
  upsertGooseExtension,
  upsertHermesMcpServer,
  upsertTomlArrayTable,
  upsertTomlSection,
} from './src/setup-clients.mjs';
export {
  CLIENT_ALIASES,
  CLIENT_GROUPS,
  SUPPORTED_HOOK_CLIENTS,
  SUPPORTED_SETUP_CLIENTS,
  applyHooksConfig,
  backupFile,
  buildChatGptConnectorSnippet,
  buildClientDefinitions,
  buildStdioArgs,
  computeClientMutation,
  getClientRestartHint,
  getHooksStatus,
  isClientConfigured,
  listSetupClients,
  readJsonObject,
  removeGooseExtension,
  removeHermesMcpServer,
  removeTomlArrayTable,
  removeTomlSection,
  renderContinueYaml,
  renderHermesMcpLines,
  resolveHooksClientId,
  setupClients,
  stripJsonc,
  upsertGooseExtension,
  upsertHermesMcpServer,
  upsertTomlArrayTable,
  upsertTomlSection,
};
import { resolveCommand } from './src/runners/env.mjs';
import { PROVIDERS } from './src/runners/schema.mjs';
import { checkDiskHealth, formatBytesGiB } from './src/runners/workspace.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_SCRIPT = path.join(__dirname, 'src', 'server.mjs');
const MCP_STDIO_SCRIPT = path.join(__dirname, 'mcp-stdio.mjs');
const DEMO_SCRIPT = path.join(__dirname, 'scripts', 'demo.mjs');

const BOOLEAN_FLAGS = new Set([
  'json',
  'all',
  'list',
  'force',
  'no-wake',
  'pinned',
  'unpin',
  'delete',
  'help',
  'h',
  'version',
  'v',
  'open',
  'include-archived',
  'include-token',
  'dry-run',
  'uninstall',
  'staged',
  'hook',
  'wait',
  'ack-required',
  'remove-after',
  'no-rewake',
  'claude-channel',
]);

export function parseFlags(args) {
  const flags = {};
  const pos = [];
  let stopParsingFlags = false;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (stopParsingFlags) {
      pos.push(a);
      continue;
    }
    if (a === '--') {
      stopParsingFlags = true;
      continue;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) {
        const key = a.slice(2, eq);
        const val = a.slice(eq + 1);
        flags[key] = val === 'true' ? true : val === 'false' ? false : val;
      } else {
        const key = a.slice(2);
        if (BOOLEAN_FLAGS.has(key)) {
          flags[key] = true;
        } else if (i + 1 < args.length && !args[i + 1].startsWith('--')) {
          flags[key] = args[++i];
        } else {
          flags[key] = true;
        }
      }
    } else if (a === '-h' || a === '-v') {
      flags[a.slice(1)] = true;
    } else {
      pos.push(a);
    }
  }
  return { flags, pos };
}

const LOOPBACK_HOST_LITERALS = new Map([
  ['127.0.0.1', '127.0.0.1'],
  ['localhost', 'localhost'],
  ['::1', '[::1]'],
  ['[::1]', '[::1]'],
  ['0.0.0.0', '127.0.0.1'],
]);
const HANDLE_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789_.-';
const TOKEN_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._~+/=-';
const HOST_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789.-:';
const URL_PATH_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~:/?#[]@!$&'()*+,;=%";

function rebuildFromAlphabet(raw, alphabet, maxLen = 512) {
  const s = String(raw || '');
  if (s.length > maxLen) return null;
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const idx = alphabet.indexOf(s[i]);
    if (idx === -1) return null;
    out += alphabet[idx];
  }
  return out;
}

function stripTrailingSlashes(raw) {
  const s = String(raw || '');
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 47) end -= 1;
  return end === s.length ? s : s.slice(0, end);
}

function sanitizeAgentHandle(raw, fallback = 'human') {
  const cleaned = String(raw || '').trim().toLowerCase().replace(/^@/, '');
  let out = '';
  for (let i = 0; i < cleaned.length && out.length < 48; i++) {
    const idx = HANDLE_ALPHABET.indexOf(cleaned[i]);
    if (idx !== -1) out += HANDLE_ALPHABET[idx];
  }
  return out || fallback;
}

function sanitizeAuthToken(raw) {
  const s = String(raw || '').trim();
  if (s.length < 1 || s.length > 512) return '';
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const idx = TOKEN_ALPHABET.indexOf(s[i]);
    if (idx === -1) return '';
    out += TOKEN_ALPHABET[idx];
  }
  return out;
}

function buildValidatedLocalHubUrl(rawHost, rawPort) {
  const portNum = Number(rawPort);
  const safePort = Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535 ? portNum : 18790;
  const hostKey = String(rawHost || '').trim().toLowerCase();
  const literalLoopback = LOOPBACK_HOST_LITERALS.get(hostKey);
  if (literalLoopback) {
    return `http://${literalLoopback}:${safePort}`;
  }
  // Support explicit numeric IPv4 LAN bind addresses via validated octets (0..255)
  const parts = hostKey.split('.');
  if (parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p))) {
    const octets = parts.map((p) => Number.parseInt(p, 10));
    if (octets.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
      return `http://${octets[0]}.${octets[1]}.${octets[2]}.${octets[3]}:${safePort}`;
    }
  }
  return `http://127.0.0.1:${safePort}`;
}

function parseValidatedHubUrl(rawUrl, fallbackUrl = 'http://127.0.0.1:18790') {
  const candidate = stripTrailingSlashes(String(rawUrl || '').trim());
  if (!candidate) return fallbackUrl;
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error(`Invalid Agent Hub URL: ${candidate}`);
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password) {
    throw new Error(`Unsupported Agent Hub URL: ${candidate}`);
  }
  const proto = parsed.protocol === 'https:' ? 'https:' : 'http:';
  const hostKey = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const literalLoopback = LOOPBACK_HOST_LITERALS.get(hostKey);
  const portNum = parsed.port ? Number.parseInt(parsed.port, 10) : 0;
  const portPart = Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535 ? `:${portNum}` : '';
  const rawPath = parsed.pathname && parsed.pathname !== '/' ? stripTrailingSlashes(parsed.pathname) : '';
  const safePath = rawPath ? rebuildFromAlphabet(rawPath, URL_PATH_ALPHABET, 512) : '';
  if (safePath === null) {
    throw new Error(`Unsupported Agent Hub URL path: ${candidate}`);
  }
  if (literalLoopback) {
    return `${proto}//${literalLoopback}${portPart}${safePath}`;
  }
  const safeHost = rebuildFromAlphabet(hostKey, HOST_ALPHABET, 255);
  if (!safeHost) {
    throw new Error(`Unsupported Agent Hub URL host: ${candidate}`);
  }
  const hostPart = safeHost.includes(':') ? `[${safeHost}]` : safeHost;
  return `${proto}//${hostPart}${portPart}${safePath}`;
}

function resolveRuntime(flags = {}) {
  const config = loadConfig({
    dataDir: flags['data-dir'] || undefined,
    configPath: flags.config || undefined,
    preset: flags.preset || undefined,
    port: flags.port !== undefined ? Number(flags.port) : undefined,
    host: flags.host || undefined,
  });
  const defaultHuman = sanitizeAgentHandle(config.defaultHuman, 'human');
  const explicitUrl = String(flags.url || process.env.AGENT_HUB_URL || '').trim();
  const baseUrl = explicitUrl
    ? parseValidatedHubUrl(explicitUrl)
    : buildValidatedLocalHubUrl(config.host, config.port);
  return { config, baseUrl, defaultHuman };
}

async function isHealthy(baseUrl, timeoutMs = 2500) {
  try {
    const r = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(timeoutMs) });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

async function ensureRunning({ config, baseUrl }) {
  const h = await isHealthy(baseUrl, 2500);
  if (h) return h;
  await new Promise((r) => setTimeout(r, 250));
  const h2 = await isHealthy(baseUrl, 2500);
  if (h2) return h2;

  ensureDataDir(config.dataDir);
  const lock = acquireStartupLock(config.dataDir);
  try {
    if (lock.acquired) {
      const recheck = await isHealthy(baseUrl, 1500);
      if (recheck) return recheck;
      const u = new URL(baseUrl);
      rotateLogIfLarge(config.logPath);
      const logFd = fs.openSync(config.logPath, 'a');
      const child = spawn(process.execPath, ['--no-warnings', SERVER_SCRIPT], {
        cwd: config.rootDir,
        env: {
          ...process.env,
          AGENT_HUB_HOST: u.hostname,
          AGENT_HUB_PORT: u.port || String(config.port),
          AGENT_HUB_DATA_DIR: config.dataDir,
          AGENT_HUB_PRESET: config.preset,
          ...(config.configPath ? { AGENT_HUB_CONFIG: config.configPath } : {}),
        },
        detached: true,
        stdio: ['ignore', logFd, logFd],
        windowsHide: true,
      });
      child.unref();
      try {
        fs.closeSync(logFd);
      } catch {
        /* ignore */
      }
    }

    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      const check = await isHealthy(baseUrl, 2000);
      if (check) return check;
      await new Promise((r) => setTimeout(r, 150));
    }
  } finally {
    lock.release();
  }
  throw new Error(`Failed to start Agent Hub at ${baseUrl}. Check ${config.logPath}`);
}

async function api(rt, method, endpoint, body = null, { autoStart = true } = {}) {
  if (autoStart) await ensureRunning(rt);
  const safeBaseUrl = parseValidatedHubUrl(rt.baseUrl);
  const token = sanitizeAuthToken(readExistingToken(rt.config));
  const res = await fetch(`${safeBaseUrl}${endpoint}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    const text = await res.text();
    if (!res.ok) throw new Error(text || `HTTP ${res.status}`);
    return { status: res.status, data: text };
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok && res.status !== 409) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return { status: res.status, data };
}

async function readStdinIfPiped() {
  if (process.stdin.isTTY) return '';
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8').trim();
}

// ---------------------------------------------------------------------------
// Universal Multi-Agent Rules Generator (`agent-hub init-rules`)
// ---------------------------------------------------------------------------

const RULES_START_MARKER = '<!-- agent-hub:rules:start -->';
const RULES_END_MARKER = '<!-- agent-hub:rules:end -->';

export const SUPPORTED_RULES_FILES = ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md', 'QWEN.md', 'CODEBUDDY.md'];

const CLIENT_RULES_FILE_MAP = {
  claude: 'CLAUDE.md',
  'claude-desktop': 'CLAUDE.md',
  'gemini-cli': 'GEMINI.md',
  antigravity: 'GEMINI.md',
  qwen: 'QWEN.md',
  codebuddy: 'CODEBUDDY.md',
};

export function buildAgentRulesBlock() {
  return [
    RULES_START_MARKER,
    '## Multi-Agent Coordination (Agent Hub MCP)',
    '',
    'When working alongside other AI agents connected to Agent Hub, follow this protocol:',
    '',
    '1. **Start with context**: Call `hub_session_start` (or `hub_overview`) before editing so you see active peers, unread `@mentions`, pending proposals, and leased file scopes.',
    '2. **Claim before editing**: Call `hub_claim` with `paths` globs (e.g. `["src/auth/**"]`) to acquire an exclusive lease before modifying shared files. Check `hub_claim_ready` to pick unblocked tasks in a dependency chain.',
    '3. **Coordinate concisely**: Post crisp progress, handoffs (`kind="handoff"`), or architectural decisions (`kind="decision"`) via `hub_post` using `@mentions` to wake specific peers.',
    '4. **Gate risky actions with proposals**: For plans, migrations, or cross-cutting changes that need human sign-off, call `hub_propose` (`wait=true`) so the human can click **Approve** or **Request Changes** directly in the Web UI.',
    '5. **Zero-polling wait**: Call `hub_wait` when waiting for a peer reply or human decision instead of polling in a loop.',
    '6. **Close cleanly**: Call `hub_release` when your scope finishes and record durable findings or root causes via `hub_finding_log`.',
    '',
    '> **Privacy & ToS Note**: Agent Hub runs 100% locally via standard MCP with zero telemetry and keeps every agent inside its unmodified official runtime. Avoid pasting raw secrets or sensitive PII into shared rooms if any connected peer runs on an unpaid or telemetry-enabled tier.',
    RULES_END_MARKER,
  ].join('\n');
}

export function initRulesFile({ dir = process.cwd(), file = 'AGENTS.md', force = false } = {}) {
  const dest = path.resolve(dir, file);
  const block = buildAgentRulesBlock();

  fs.mkdirSync(path.dirname(dest), { recursive: true });
  try {
    fs.writeFileSync(dest, `# Agent Coordination Rules\n\n${block}\n`, { encoding: 'utf8', flag: 'wx' });
    return { status: 'created', path: dest };
  } catch (err) {
    if (err?.code !== 'EEXIST') throw err;
  }

  const fd = fs.openSync(dest, 'r+');
  try {
    const existing = fs.readFileSync(fd, 'utf8');
    const startIdx = existing.indexOf(RULES_START_MARKER);
    const endIdx = existing.indexOf(RULES_END_MARKER);

    let updated;
    let status;
    if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
      if (!force) {
        return { status: 'unchanged', path: dest, reason: 'Agent Hub rules block already present (pass --force to update)' };
      }
      updated = `${existing.slice(0, startIdx)}${block}${existing.slice(endIdx + RULES_END_MARKER.length)}`;
      status = 'updated';
    } else {
      const trimmed = existing.replace(/\s+$/, '');
      updated = trimmed ? `${trimmed}\n\n${block}\n` : `${block}\n`;
      status = 'appended';
    }
    fs.ftruncateSync(fd, 0);
    fs.writeSync(fd, updated, 0, 'utf8');
    return { status, path: dest };
  } finally {
    fs.closeSync(fd);
  }
}

// ---------------------------------------------------------------------------
// Git Pre-Commit Collision Guard (`agent-hub install-git-guard`)
// ---------------------------------------------------------------------------

const GIT_GUARD_MARKER = '# agent-hub-git-guard';

function resolveGitHooksDir(repoDir) {
  const cwd = path.resolve(repoDir || process.cwd());
  try {
    const customHooks = execFileSync('git', ['-C', cwd, 'config', '--get', 'core.hooksPath'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (customHooks) {
      return path.isAbsolute(customHooks) ? customHooks : path.resolve(cwd, customHooks);
    }
  } catch {
    /* default to .git/hooks */
  }

  const dotGit = path.join(cwd, '.git');
  try {
    const content = fs.readFileSync(dotGit, 'utf8');
    const m = /^gitdir:\s*(.+)$/im.exec(content);
    if (m) {
      const gitDir = path.resolve(cwd, m[1].trim());
      // Worktrees share hooks in commondir when present
      const commonDirFile = path.join(gitDir, 'commondir');
      try {
        const commonRel = fs.readFileSync(commonDirFile, 'utf8').trim();
        if (commonRel) return path.join(path.resolve(gitDir, commonRel), 'hooks');
      } catch {
        /* no commondir file */
      }
      return path.join(gitDir, 'hooks');
    }
  } catch (err) {
    if (err?.code === 'EISDIR' || (process.platform === 'win32' && err?.code === 'EPERM')) {
      return path.join(dotGit, 'hooks');
    }
  }

  // Fallback to git rev-parse if run from a subdirectory inside a git repo
  try {
    const commonDir = execFileSync('git', ['-C', cwd, 'rev-parse', '--git-common-dir'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (commonDir) {
      const absCommon = path.isAbsolute(commonDir) ? commonDir : path.resolve(cwd, commonDir);
      return path.join(absCommon, 'hooks');
    }
  } catch {
    /* not a git repo */
  }

  throw new Error(`Not a git repository: ${cwd}`);
}

export function installGitGuard({ dir = process.cwd(), force = false, uninstall = false, cliPath = path.join(__dirname, 'cli.mjs') } = {}) {
  const hooksDir = resolveGitHooksDir(dir);
  const hookPath = path.join(hooksDir, 'pre-commit');

  if (uninstall) {
    let existing = null;
    try {
      existing = fs.readFileSync(hookPath, 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') {
        return { ok: true, status: 'unchanged', path: hookPath, reason: 'No pre-commit hook found' };
      }
      throw err;
    }
    if (!existing.includes(GIT_GUARD_MARKER)) {
      throw new Error(`Refusing to remove non-Agent-Hub pre-commit hook at ${hookPath}`);
    }
    try {
      fs.unlinkSync(hookPath);
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
    return { ok: true, status: 'removed', path: hookPath };
  }

  let backup = null;
  try {
    const existing = fs.readFileSync(hookPath, 'utf8');
    if (!existing.includes(GIT_GUARD_MARKER)) {
      if (!force) {
        throw new Error(
          `Existing pre-commit hook found at ${hookPath}. Pass --force to back it up and install Agent Hub git guard.`,
        );
      }
      backup = backupFile(hookPath);
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }

  const posixCli = path.resolve(cliPath).replace(/\\/g, '/').replace(/'/g, "'\\''");
  const script = [
    '#!/bin/sh',
    `${GIT_GUARD_MARKER} v2.0 — blocks commits colliding with another agent's active exclusive file lease.`,
    '# Exits 0 gracefully if Agent Hub is offline. Bypass once with: AGENT_HUB_SKIP_GUARD=1 git commit ...',
    'if [ "${AGENT_HUB_SKIP_GUARD:-0}" = "1" ]; then',
    '  exit 0',
    'fi',
    'if ! command -v node >/dev/null 2>&1; then',
    '  exit 0',
    'fi',
    `node --no-warnings '${posixCli}' check-leases --staged --hook`,
    '',
  ].join('\n');

  fs.mkdirSync(hooksDir, { recursive: true });
  fs.writeFileSync(hookPath, script, 'utf8');
  try {
    fs.chmodSync(hookPath, 0o755);
  } catch {
    /* Windows ignores POSIX chmod bits */
  }
  return { ok: true, status: 'installed', path: hookPath, backup };
}

function getStagedGitFiles(cwd = process.cwd()) {
  try {
    const out = execFileSync('git', ['-C', cwd, 'diff', '--cached', '--name-only', '--diff-filter=ACMRD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

function normalizeDecision(raw) {
  const v = String(raw || '').trim().toLowerCase().replace(/-/g, '_');
  if (v === 'approve' || v === 'approved' || v === 'ok' || v === 'yes') return 'approved';
  if (v === 'changes' || v === 'request_changes' || v === 'changes_requested' || v === 'revise') {
    return 'changes_requested';
  }
  if (v === 'reject' || v === 'rejected' || v === 'deny' || v === 'no') return 'rejected';
  return '';
}

function openBrowserUrl(targetUrl) {
  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const safeUrl = parsed.href;
  if (/[&|<>^"`\r\n\0]/.test(safeUrl)) return false;
  const spawnOpts = {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    shell: false,
  };
  try {
    let child;
    if (process.platform === 'win32') {
      child = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', safeUrl], spawnOpts);
    } else if (process.platform === 'darwin') {
      child = spawn('open', [safeUrl], spawnOpts);
    } else {
      child = spawn('xdg-open', [safeUrl], spawnOpts);
    }
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function usage(baseUrl) {
  console.log(`Agent Hub CLI v${VERSION} (${baseUrl})

Lifecycle & Setup:
  start [--preset general|security|minimal] [--port <n>] [--data-dir <dir>] [--open]
  stop                                      Stop running daemon via PID file
  status                                    Show server health, PID, and preset
  url                                       Print one-click authenticated browser URL
  mcp [--agent <name>] [--url <url>] [--token <tok>] [--data-dir <dir>] [--claude-channel]
                                            Run zero-warning stdio MCP proxy (supports Claude Code live channels)
  demo [--no-open] [--port <n>] [--static]  Launch disposable zero-setup interactive demo
  setup [--list] [--dry-run] [--client <csv>] [--scope user|project] [--agent <name>] [--all] [--uninstall]
                                            Auto-detect & configure MCP across ${SUPPORTED_SETUP_CLIENTS.length} AI coding apps (safe .bak backups)
  install-hooks [--client claude-code|antigravity|cursor] [--uninstall] [--no-rewake] [--url <url>] [--json]
                                            Install/remove open-session auto-push & pre-edit lock guard hooks (with .bak backups)
  hook-check [--event <name>] [--client claude|antigravity] [--agent <id>] [--url <url>]
                                            Fail-open turn-boundary hook bridge (reads JSON stdin, writes JSON stdout)
  hook-cursor-pretool [--url <url>] [--agent <id>]
                                            Fail-open Cursor preToolUse pre-edit file-lock guard bridge
  hook-watch [--agent <id>] [--session <id>] [--url <url>] [--timeout <sec>]
                                            Background asyncRewake SSE watcher (exits 2 on unread @mention)
  init [--preset general|security] [--force] Create a starter gitignored hub.config.json
  init-rules [--file AGENTS.md|CLAUDE.md|GEMINI.md|QWEN.md|CODEBUDDY.md] [--all] [--client <id>] [--force]
                                            Write universal multi-agent coordination rules block
  install-git-guard [--force] [--uninstall] Install pre-commit hook blocking exclusive lease collisions
  worktree <list|create|diff|merge|remove|prune> [--dir <repo>] [--agent <id>] [--slug <name>]
           [--base <branch>] [--strategy merge|squash|rebase|ff-only] [--remove-after] [--force] [--json]
                                            Manage isolated git worktrees for parallel agents
  doctor                                    Verify Node, SQLite FTS5, git, gh, MCP clients, config & health
  mcp-config [--agent <name>] [--client <id>] [--transport stdio|http]
                                            Print ready-to-paste MCP configs for all ${SUPPORTED_SETUP_CLIENTS.length} AI apps

Messaging, Threads & Proposal Gates:
  overview [--agent <id>] [--json]          Snapshot of agents, channels, claims, recent chat
  channels [--create <name> --topic <txt>]  List or create channels
  post <channel> [body...]                  Post a message (reads stdin if body omitted)
       --from <agent> --to <a,b> --subject <text> --reply-to <seq>
       --kind <chat|handoff|status|alert|decision|proposal> --file <p1,p2>
       --ack-required --delivery-mode <steer|queue> --no-wake
  propose <channel> [body...]               Post a human-in-the-loop proposal approval gate
       --from <agent> --subject <text> --file <p1,p2> [--wait] [--timeout <sec>]
  decide <seq> <approved|changes_requested|rejected> [--note <text>] [--agent <id>]
                                            Decide a pending proposal gate and wake waiting peers
  read [channel] [--since <seq>] [--before <seq>] [--mentions <agent>] [--sender <id>]
       [--query <fts>] [--pinned] [--limit <n>] [--json]
  thread <seq> [--json]                     Read a complete thread
  pin <seq> [--unpin]                       Pin or unpin a message
  react <seq> <reaction> [--agent <id>]     Toggle a reaction (ack, approved, done, blocked)
  wait <agent> [--since <seq>] [--channel <ch>] [--all] [--timeout <sec>]

Scopes, Leases & Shared Ledger:
  claim <target> --owner <agent> [--project <p>] [--key <scope_key>] [--summary <text>]
        [--paths <g1,g2>] [--mode exclusive|shared] [--depends-on <k1,k2>] [--priority <urgent|high|medium|low>]
        [--ttl <min>] [--force]
  release <scope_key> [--status <done|released|blocked>] [--notes <text>]
  claims [--status <active|all>] [--project <p>] [--owner <agent>]
  ready [--project <p>] [--owner <agent>]   List unblocked scopes whose dependencies are all done
  check-leases [files...] [--staged] [--agent <id>] [--hook]
                                            Check files against active exclusive peer leases
  finding <project> <title> [--kind <note|decision|bug|finding>] [--id <ext_id>]
          [--severity <critical|high|medium|low|info>] [--status <status>] [--owner <agent>]
          [--summary <text>] [--references <text>] [--tags <a,b>] [--notes <text>]
  findings [--project <p>] [--kind <k>] [--status <s>] [--query <fts>]
  register <agent> [--name <display>] [--model <m>] [--client <app>] [--role <r>] [--status <s>] [--focus <f>]
  export [--format md|json|replay|audit-jsonl] [--channel <ch>] [--out <file>]
  backup [--out <dir>] [--include-token] [--json]  Online SQLite VACUUM INTO snapshot + integrity check
  sync                                      Trigger immediate optional file-bus inbox scan`);
}

function buildHttpSnippetForFormat(format, clientId, { httpUrl, tokenHint, agentName = 'chatgpt', port = 18790 }) {
  if (format === 'remote-mcp' || clientId === 'chatgpt') {
    return buildChatGptConnectorSnippet({ agent: agentName || 'chatgpt', port, tokenHint });
  }
  const headers = { Authorization: `Bearer ${tokenHint}` };
  if (clientId === 'qwen') {
    return JSON.stringify(
      {
        mcpServers: {
          'agent-hub': {
            httpUrl,
            headers,
          },
        },
      },
      null,
      2,
    );
  }
  if (format === 'json-copilot-cli') {
    return JSON.stringify(
      {
        mcpServers: {
          'agent-hub': {
            type: 'http',
            url: httpUrl,
            headers,
            tools: ['*'],
          },
        },
      },
      null,
      2,
    );
  }
  if (format === 'json-vscode-servers') {
    return JSON.stringify(
      {
        servers: {
          'agent-hub': {
            type: 'http',
            url: httpUrl,
            headers,
          },
        },
      },
      null,
      2,
    );
  }
  if (format === 'json-opencode') {
    return JSON.stringify(
      {
        mcp: {
          'agent-hub': {
            type: 'remote',
            url: httpUrl,
            headers,
          },
        },
      },
      null,
      2,
    );
  }
  if (format === 'json-zed') {
    return JSON.stringify(
      {
        context_servers: {
          'agent-hub': {
            url: httpUrl,
            headers,
          },
        },
      },
      null,
      2,
    );
  }
  if (format === 'json-amp') {
    return JSON.stringify(
      {
        'amp.mcpServers': {
          'agent-hub': {
            url: httpUrl,
            headers,
          },
        },
      },
      null,
      2,
    );
  }
  if (format === 'toml-codex') {
    const headerKey = clientId === 'grok' ? 'headers' : 'http_headers';
    return [
      '[mcp_servers.agent-hub]',
      `url = ${JSON.stringify(httpUrl)}`,
      `${headerKey} = { Authorization = ${JSON.stringify(`Bearer ${tokenHint}`)} }`,
    ].join('\n');
  }
  if (format === 'toml-vibe') {
    return [
      '[[mcp_servers]]',
      'name = "agent-hub"',
      'transport = "streamable-http"',
      `url = ${JSON.stringify(httpUrl)}`,
      `headers = { Authorization = ${JSON.stringify(`Bearer ${tokenHint}`)} }`,
    ].join('\n');
  }
  if (format === 'yaml-goose') {
    return [
      'extensions:',
      '  agent-hub:',
      '    name: "Agent Hub"',
      '    type: streamable_http',
      '    enabled: true',
      `    uri: ${JSON.stringify(httpUrl)}`,
      '    headers:',
      `      Authorization: ${JSON.stringify(`Bearer ${tokenHint}`)}`,
    ].join('\n');
  }
  if (format === 'yaml-hermes') {
    return [
      'mcp_servers:',
      '  agent_hub:',
      `    url: ${JSON.stringify(httpUrl)}`,
      '    enabled: true',
      '    headers:',
      `      Authorization: ${JSON.stringify(`Bearer ${tokenHint}`)}`,
    ].join('\n');
  }
  if (format === 'yaml-continue') {
    return [
      'name: Agent Hub',
      `version: ${VERSION}`,
      'schema: v1',
      'mcpServers:',
      '  - name: agent-hub',
      '    type: streamable-http',
      `    url: ${JSON.stringify(httpUrl)}`,
      '    requestOptions:',
      '      headers:',
      `        Authorization: ${JSON.stringify(`Bearer ${tokenHint}`)}`,
    ].join('\n');
  }
  return JSON.stringify(
    {
      mcpServers: {
        'agent-hub': {
          url: httpUrl,
          headers,
        },
      },
    },
    null,
    2,
  );
}

function buildStdioSnippetForFormat(format, { nodePath, stdioArgs, agentName = 'chatgpt', port = 18790, tokenHint = '<token>' }) {
  if (format === 'remote-mcp') {
    return buildChatGptConnectorSnippet({ agent: agentName || 'chatgpt', port, tokenHint });
  }
  if (format === 'toml-codex') {
    return [
      '[mcp_servers.agent-hub]',
      `command = ${JSON.stringify(nodePath)}`,
      `args = [${stdioArgs.map((a) => JSON.stringify(a)).join(', ')}]`,
    ].join('\n');
  }
  if (format === 'toml-vibe') {
    return [
      '[[mcp_servers]]',
      'name = "agent-hub"',
      'transport = "stdio"',
      `command = ${JSON.stringify(nodePath)}`,
      `args = [${stdioArgs.map((a) => JSON.stringify(a)).join(', ')}]`,
    ].join('\n');
  }
  if (format === 'yaml-goose') {
    return ['extensions:', ...renderGooseExtensionLines('agent-hub', { nodePath, stdioArgs }, 2)].join('\n');
  }
  if (format === 'yaml-hermes') {
    return ['mcp_servers:', ...renderHermesMcpLines('agent_hub', { nodePath, stdioArgs }, 2)].join('\n');
  }
  if (format === 'yaml-continue') {
    return renderContinueYaml({ nodePath, stdioArgs }).trimEnd();
  }
  if (format === 'json-vscode-servers') {
    return JSON.stringify(
      {
        servers: {
          'agent-hub': {
            type: 'stdio',
            command: nodePath,
            args: stdioArgs,
          },
        },
      },
      null,
      2,
    );
  }
  if (format === 'json-opencode') {
    return JSON.stringify(
      {
        mcp: {
          'agent-hub': {
            type: 'local',
            command: [nodePath, ...stdioArgs],
          },
        },
      },
      null,
      2,
    );
  }
  if (format === 'json-zed') {
    return JSON.stringify(
      {
        context_servers: {
          'agent-hub': {
            command: nodePath,
            args: stdioArgs,
            env: {},
          },
        },
      },
      null,
      2,
    );
  }
  if (format === 'json-copilot-cli') {
    return JSON.stringify(
      {
        mcpServers: {
          'agent-hub': {
            type: 'local',
            command: nodePath,
            args: stdioArgs,
            tools: ['*'],
          },
        },
      },
      null,
      2,
    );
  }
  if (format === 'json-amp') {
    return JSON.stringify(
      {
        'amp.mcpServers': {
          'agent-hub': {
            command: nodePath,
            args: stdioArgs,
          },
        },
      },
      null,
      2,
    );
  }
  return JSON.stringify(
    {
      mcpServers: {
        'agent-hub': {
          command: nodePath,
          args: stdioArgs,
        },
      },
    },
    null,
    2,
  );
}

function printMcpConfigs(config, options = 'claude') {
  const opts = typeof options === 'string' ? { agent: options } : options || {};
  const transport = String(opts.transport || 'stdio').trim().toLowerCase();
  if (transport !== 'stdio' && transport !== 'http') {
    throw new Error(`Unsupported transport "${transport}". Use --transport stdio or --transport http.`);
  }

  const nodePath = process.execPath;
  const stdioPath = path.join(config.rootDir, 'mcp-stdio.mjs');
  const tokenHint = `<contents of ${config.tokenPath}>`;

  if (opts.client) {
    const rawId = String(opts.client).trim().toLowerCase();
    const resolvedId = CLIENT_ALIASES[rawId];
    if (!resolvedId) {
      throw new Error(
        `Unknown client "${opts.client}". Supported (${SUPPORTED_SETUP_CLIENTS.length}): ${SUPPORTED_SETUP_CLIENTS.join(', ')}`,
      );
    }
    const defs = buildClientDefinitions({
      homeDir: os.homedir(),
      cwd: process.cwd(),
      platform: process.platform,
    });
    const def = defs.find((d) => d.id === resolvedId);
    const agentName = opts.agent || def.defaultAgent;
    const stdioArgs = ['--no-warnings', stdioPath, '--agent', agentName];
    const httpUrl = `${config.baseUrl}/mcp?agent=${encodeURIComponent(agentName)}`;
    const userTarget = def.userPaths()[0];
    const projectTarget = def.projectPaths()[0];
    const fmt = def.format || (userTarget || projectTarget)?.format || 'json-mcpServers';

    console.log(`=== Agent Hub v${VERSION} MCP Config — ${def.label} (${def.id}, transport=${fmt === 'remote-mcp' ? 'remote-mcp' : transport}, agent="${agentName}") ===`);
    if (userTarget) console.log(`# User config:    ${userTarget.path}`);
    if (projectTarget) console.log(`# Project config: ${projectTarget.path}`);
    if (fmt === 'remote-mcp' || def.supportsAutoConnect === false) {
      console.log(`# Setup mode:     Manual HTTPS Remote MCP connector (ChatGPT Settings -> Connectors -> Developer Mode)`);
    } else {
      console.log(`# Auto-setup:     node "${path.join(config.rootDir, 'cli.mjs')}" setup --client ${def.id}`);
    }
    if (def.id === 'qwen' && transport === 'http') {
      console.log(`# Note:           Qwen Code uses "httpUrl" for Streamable HTTP ("url" maps to legacy SSE).`);
      console.log(`# CLI shortcut:   qwen mcp add --transport http agent-hub "${httpUrl}"`);
    }
    if (def.id === 'hermes') {
      console.log(`# CLI shortcut:   hermes mcp add agent_hub -- "${nodePath}" --no-warnings "${stdioPath}" --agent ${agentName}`);
      console.log(`# Restart hint:   ${getClientRestartHint('hermes', def.label)}`);
    }
    console.log('');
    if (transport === 'http' || fmt === 'remote-mcp') {
      console.log(buildHttpSnippetForFormat(fmt, def.id, { httpUrl, tokenHint, agentName, port: config.port }));
    } else {
      console.log(buildStdioSnippetForFormat(fmt, { nodePath, stdioArgs, agentName, port: config.port, tokenHint }));
    }
    return;
  }

  const agentName = opts.agent || 'claude';
  const stdioArgs = ['--no-warnings', stdioPath, '--agent', agentName];
  const httpUrl = `${config.baseUrl}/mcp?agent=${encodeURIComponent(agentName)}`;
  const allDefs = buildClientDefinitions({
    homeDir: os.homedir(),
    cwd: process.cwd(),
    platform: process.platform,
  });
  const standardMcpCount = allDefs.filter((d) => {
    const primary = d.userPaths()[0] || d.projectPaths()[0];
    return primary?.format === 'json-mcpServers';
  }).length;

  if (transport === 'http') {
    console.log(`=== Agent Hub v${VERSION} Streamable HTTP MCP Configs (${SUPPORTED_SETUP_CLIENTS.length} AI apps, agent: "${agentName}") ===`);
    console.log(`# Endpoint: POST ${httpUrl}`);
    console.log(`# Protocol: MCP 2026-07-28, 2025-11-25, 2025-06-18, 2025-03-26`);
    console.log(`# Header:   Authorization: Bearer ${tokenHint}\n`);

    console.log(`# 1. Standard Streamable HTTP (Claude Code, Antigravity, Gemini CLI, Cursor, Windsurf, Kimi, Trae/Trae CN, Qoder, CodeBuddy, Comate, Cline, Roo Code, Kiro, Amazon Q, Droid, Augment, Junie, Warp, OpenHands):`);
    console.log(buildHttpSnippetForFormat('json-mcpServers', 'claude', { httpUrl, tokenHint }));

    console.log(`\n# 2. Qwen Code (~/.qwen/settings.json or .qwen/settings.json) — NOTE: uses "httpUrl" (NOT "url", which is legacy SSE!):`);
    console.log(`#    CLI: qwen mcp add --transport http agent-hub "${httpUrl}"`);
    console.log(buildHttpSnippetForFormat('json-mcpServers', 'qwen', { httpUrl, tokenHint }));

    console.log(`\n# 3. GitHub Copilot CLI (~/.copilot/mcp-config.json or .github/mcp.json):`);
    console.log(buildHttpSnippetForFormat('json-copilot-cli', 'copilot-cli', { httpUrl, tokenHint }));

    console.log(`\n# 4. VS Code (User/mcp.json or .vscode/mcp.json):`);
    console.log(buildHttpSnippetForFormat('json-vscode-servers', 'vscode', { httpUrl, tokenHint }));

    console.log(`\n# 5. OpenCode (~/.config/opencode/opencode.json) & Kilo Code (~/.config/kilo/kilo.jsonc):`);
    console.log(buildHttpSnippetForFormat('json-opencode', 'opencode', { httpUrl, tokenHint }));

    console.log(`\n# 6. Zed Editor (~/.config/zed/settings.json | %APPDATA%\\Zed\\settings.json):`);
    console.log(buildHttpSnippetForFormat('json-zed', 'zed', { httpUrl, tokenHint }));

    console.log(`\n# 7. Sourcegraph Amp (~/.config/amp/settings.json | %APPDATA%\\amp\\settings.json):`);
    console.log(buildHttpSnippetForFormat('json-amp', 'amp', { httpUrl, tokenHint }));

    console.log(`\n# 8. Codex (~/.codex/config.toml):`);
    console.log(buildHttpSnippetForFormat('toml-codex', 'codex', { httpUrl, tokenHint }));

    console.log(`\n# 9. xAI Grok CLI (~/.grok/config.toml) — uses "headers" (not "http_headers"):`);
    console.log(buildHttpSnippetForFormat('toml-codex', 'grok', { httpUrl, tokenHint }));

    console.log(`\n# 10. Mistral Vibe (~/.vibe/config.toml):`);
    console.log(buildHttpSnippetForFormat('toml-vibe', 'vibe', { httpUrl, tokenHint }));

    console.log(`\n# 11. Block Goose (~/.config/goose/config.yaml | %APPDATA%\\Block\\goose\\config\\config.yaml):`);
    console.log(buildHttpSnippetForFormat('yaml-goose', 'goose', { httpUrl, tokenHint }));

    console.log(`\n# 12. Continue.dev (~/.continue/mcpServers/agent-hub.yaml or .continue/mcpServers/agent-hub.yaml):`);
    console.log(buildHttpSnippetForFormat('yaml-continue', 'continue', { httpUrl, tokenHint }));

    console.log(`\n# 13. Nous Hermes Agent (~/.hermes/config.yaml):`);
    console.log(buildHttpSnippetForFormat('yaml-hermes', 'hermes', { httpUrl, tokenHint }));

    console.log(`\n# 14. ChatGPT (Web & Desktop — Custom MCP Connector):`);
    console.log(buildHttpSnippetForFormat('remote-mcp', 'chatgpt', { httpUrl, tokenHint, agentName: 'chatgpt', port: config.port }));

    console.log(`\n# A2A v1.0 Agent Card:`);
    console.log(`GET ${config.baseUrl}/.well-known/agent-card.json`);
    return;
  }

  console.log(`=== Agent Hub v${VERSION} MCP Config Snippets (${SUPPORTED_SETUP_CLIENTS.length} AI apps, agent: "${agentName}") ===`);
  console.log(`Tip: Run \`agent-hub setup --list\` to inspect all ${SUPPORTED_SETUP_CLIENTS.length} apps, or \`agent-hub setup --dry-run\` to auto-configure safely.`);
  console.log(`Tip: Pass \`--client <id>\` for one app or \`--transport http\` for Streamable HTTP configs.\n`);

  console.log(`# 1. Standard JSON "mcpServers" (${standardMcpCount} apps):`);
  console.log(`#    Core:    Claude Code (~/.claude.json | .mcp.json), Antigravity (~/.gemini/config/mcp_config.json),`);
  console.log(`#             Gemini CLI (~/.gemini/settings.json), Cursor (~/.cursor/mcp.json), Windsurf (~/.codeium/windsurf/mcp_config.json),`);
  console.log(`#             Claude Desktop (claude_desktop_config.json)`);
  console.log(`#    Chinese: Qwen Code (~/.qwen/settings.json), Kimi Code (~/.kimi-code/mcp.json), Trae / Trae CN (User/mcp.json),`);
  console.log(`#             Qoder (~/.qoder/settings.json), CodeBuddy (~/.codebuddy/.mcp.json | .mcp.json), Comate (~/.comate/mcp.json)`);
  console.log(`#    Global:  LM Studio (~/.lmstudio/mcp.json), Cline (~/.cline/data/settings/cline_mcp_settings.json), Roo Code (.roo/mcp.json),`);
  console.log(`#             AWS Kiro (~/.kiro/settings/mcp.json), Amazon Q (~/.aws/amazonq/mcp.json), Factory Droid (~/.factory/mcp.json),`);
  console.log(`#             Augment (~/.augment/settings.json), Junie (~/.junie/mcp/mcp.json), Warp (~/.warp/.mcp.json), OpenHands (~/.openhands/mcp.json)`);
  console.log(`#    Claude CLI: claude mcp add agent-hub -- "${nodePath}" --no-warnings "${stdioPath}" --agent ${agentName}`);
  console.log(`#    Gemini Ext: gemini extensions install https://github.com/ichikuruma22-star/agent-hub`);
  console.log(buildStdioSnippetForFormat('json-mcpServers', { nodePath, stdioArgs }));

  console.log(`\n# 2. GitHub Copilot CLI (~/.copilot/mcp-config.json or .github/mcp.json):`);
  console.log(buildStdioSnippetForFormat('json-copilot-cli', { nodePath, stdioArgs }));

  console.log(`\n# 3. Codex (~/.codex/config.toml) & xAI Grok CLI (~/.grok/config.toml):`);
  console.log(buildStdioSnippetForFormat('toml-codex', { nodePath, stdioArgs }));

  console.log(`\n# 4. Mistral Vibe (~/.vibe/config.toml or .vibe/config.toml):`);
  console.log(buildStdioSnippetForFormat('toml-vibe', { nodePath, stdioArgs }));

  console.log(`\n# 5. VS Code (User/mcp.json or .vscode/mcp.json):`);
  console.log(buildStdioSnippetForFormat('json-vscode-servers', { nodePath, stdioArgs }));

  console.log(`\n# 6. OpenCode (~/.config/opencode/opencode.json) & Kilo Code (~/.config/kilo/kilo.jsonc):`);
  console.log(buildStdioSnippetForFormat('json-opencode', { nodePath, stdioArgs }));

  console.log(`\n# 7. Zed Editor (~/.config/zed/settings.json | %APPDATA%\\Zed\\settings.json):`);
  console.log(buildStdioSnippetForFormat('json-zed', { nodePath, stdioArgs }));

  console.log(`\n# 8. Sourcegraph Amp (~/.config/amp/settings.json | %APPDATA%\\amp\\settings.json or .amp/settings.json):`);
  console.log(buildStdioSnippetForFormat('json-amp', { nodePath, stdioArgs }));

  console.log(`\n# 9. Block Goose (~/.config/goose/config.yaml | %APPDATA%\\Block\\goose\\config\\config.yaml):`);
  console.log(buildStdioSnippetForFormat('yaml-goose', { nodePath, stdioArgs }));

  console.log(`\n# 10. Continue.dev (~/.continue/mcpServers/agent-hub.yaml or .continue/mcpServers/agent-hub.yaml):`);
  console.log(buildStdioSnippetForFormat('yaml-continue', { nodePath, stdioArgs }));

  console.log(`\n# 11. Nous Hermes Agent (~/.hermes/config.yaml):`);
  console.log(`#     CLI: hermes mcp add agent_hub -- "${nodePath}" --no-warnings "${stdioPath}" --agent ${agentName}`);
  console.log(buildStdioSnippetForFormat('yaml-hermes', { nodePath, stdioArgs }));

  console.log(`\n# 12. ChatGPT (Web & Desktop — Remote MCP Connector):`);
  console.log(buildChatGptConnectorSnippet({ agent: 'chatgpt', port: config.port, tokenHint }));

  console.log(`\n# Streamable HTTP MCP (supports 2026-07-28, 2025-11-25, 2025-06-18, 2025-03-26):`);
  console.log(`POST ${httpUrl}`);
  console.log(`Header: Authorization: Bearer ${tokenHint}`);
  console.log(`Note: For Qwen Code HTTP transport, use "httpUrl" instead of "url" (run \`agent-hub mcp-config --client qwen --transport http\`).`);
  console.log(`\n# A2A v1.0 Agent Card:`);
  console.log(`GET ${config.baseUrl}/.well-known/agent-card.json`);
}

function runMcpStdioProxy(restArgs) {
  const forwarded = [];
  const childEnv = { ...process.env };

  for (let i = 0; i < restArgs.length; i++) {
    const a = restArgs[i];
    if (a === '--token' && i + 1 < restArgs.length) {
      childEnv.AGENT_HUB_TOKEN = restArgs[++i];
    } else if (a.startsWith('--token=')) {
      childEnv.AGENT_HUB_TOKEN = a.slice('--token='.length);
    } else {
      forwarded.push(a);
    }
  }

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--no-warnings', MCP_STDIO_SCRIPT, ...forwarded], {
      stdio: 'inherit',
      cwd: process.cwd(),
      env: childEnv,
    });
    const forwardSig = (sig) => {
      try {
        child.kill(sig);
      } catch {
        /* ignore */
      }
    };
    process.on('SIGINT', forwardSig);
    process.on('SIGTERM', forwardSig);
    child.on('error', reject);
    child.on('exit', (code) => {
      process.off('SIGINT', forwardSig);
      process.off('SIGTERM', forwardSig);
      if (code && code !== 0) process.exitCode = code;
      resolve();
    });
  });
}

async function runDoctor(rt) {
  const checks = [];
  const [major, minor] = process.versions.node.split('.').map(Number);
  checks.push({
    name: 'Node.js >= 22.13.0',
    ok: major > 22 || (major === 22 && minor >= 13),
    detail: `v${process.versions.node}`,
  });

  let ftsOk = false;
  let sqliteVersion = 'unknown';
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const mem = new DatabaseSync(':memory:');
    sqliteVersion = mem.prepare('SELECT sqlite_version() AS v').get().v;
    mem.exec('CREATE VIRTUAL TABLE _t USING fts5(x)');
    ftsOk = true;
    mem.close();
  } catch (e) {
    sqliteVersion = e.message;
  }
  checks.push({ name: 'Built-in SQLite + FTS5', ok: ftsOk, detail: `SQLite ${sqliteVersion}` });

  checks.push({
    name: 'Config file',
    ok: true,
    detail: rt.config.configPath || `defaults (preset=${rt.config.preset})`,
  });

  const health = await isHealthy(rt.baseUrl);
  checks.push({
    name: `Server at ${rt.baseUrl}`,
    ok: Boolean(health),
    detail: health ? `ONLINE v${health.version} (latest_seq=${health.latest_seq})` : 'OFFLINE (run `agent-hub start`)',
  });

  const tokenExists = fs.existsSync(rt.config.tokenPath);
  checks.push({
    name: 'Local secret token',
    ok: tokenExists,
    detail: tokenExists ? rt.config.tokenPath : 'Not created yet (auto-generated on first start)',
  });

  // Git & GitHub CLI (for worktrees, checkpoints, diffs & PR creation)
  let gitOk = false;
  let gitDetail = "'git' not found on PATH";
  try {
    const out = execFileSync('git', ['--version'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    }).trim();
    if (out) {
      gitOk = true;
      gitDetail = out;
    }
  } catch {
    /* git missing */
  }
  checks.push({ name: 'Git CLI', ok: gitOk, detail: gitDetail });

  let ghOk = false;
  let ghDetail = "'gh' not on PATH (optional — needed for PR creation)";
  try {
    const out = execFileSync('gh', ['--version'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    })
      .split(/\r?\n/)[0]
      .trim();
    if (out) {
      ghOk = true;
      ghDetail = out;
    }
  } catch {
    /* gh optional */
  }
  checks.push({ name: 'GitHub CLI (gh)', ok: ghOk, detail: ghDetail });

  // Connected MCP clients summary
  try {
    const listing = listSetupClients({ scope: 'user', cwd: process.cwd() });
    const configured = listing.clients.filter((c) => c.configured);
    const names = configured.length ? `: ${configured.map((c) => c.id).slice(0, 8).join(', ')}${configured.length > 8 ? '…' : ''}` : '';
    checks.push({
      name: `Connected MCP clients (${listing.total} supported)`,
      ok: configured.length > 0,
      detail: `${configured.length} connected, ${listing.detected} detected${names}`,
    });
  } catch {
    /* ignore client detection failure */
  }

  for (const p of Object.values(PROVIDERS)) {
    if (!p.command) continue;
    const found = resolveCommand(p.command);
    checks.push({
      name: `Agent CLI: ${p.label}`,
      ok: Boolean(found),
      detail: found ? `${found.prefixArgs[0] || found.file}${p.status === 'experimental' ? ' (experimental runner)' : ''}` : `'${p.command}' not on PATH (optional)`,
    });
  }

  const disk = await checkDiskHealth([
    { label: 'data', path: rt.config.dataDir },
    { label: 'workspace', path: rt.config.rootDir },
  ]);
  for (const v of disk.volumes) {
    checks.push({
      name: `Disk space (${v.mount} · ${v.labels.join(', ')})`,
      ok: v.status === 'ok',
      detail: `${formatBytesGiB(v.free_bytes)} free (${v.free_pct}% of ${formatBytesGiB(v.total_bytes)})`,
    });
  }

  for (const c of checks) {
    console.log(`[${c.ok ? 'OK' : 'WARN'}] ${c.name}: ${c.detail}`);
  }
}

async function readStdinWithTimeout(timeoutMs = 300) {
  if (process.stdin.isTTY) return '';
  return new Promise((resolve) => {
    const chunks = [];
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      process.stdin.off('data', onData);
      process.stdin.off('end', onEnd);
      process.stdin.off('error', onEnd);
      try {
        process.stdin.pause();
      } catch {
        /* ignore */
      }
      resolve(Buffer.concat(chunks).toString('utf8').trim());
    };
    const onData = (c) => chunks.push(c);
    const onEnd = () => finish();
    const timer = setTimeout(finish, timeoutMs);
    timer.unref?.();
    process.stdin.on('data', onData);
    process.stdin.once('end', onEnd);
    process.stdin.once('error', onEnd);
    process.stdin.resume();
  });
}

function isPidAlive(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return false;
  try {
    process.kill(num, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function acquireHookWatchLock(agent, sessionId, dataDir = '') {
  const key = crypto.createHash('sha256').update(`${agent}:${sessionId}`).digest('hex').slice(0, 16);
  const lockBaseDir = dataDir ? path.resolve(String(dataDir)) : path.join(os.homedir(), '.agent-hub');
  const lockDir = path.join(lockBaseDir, 'locks');
  try {
    fs.mkdirSync(lockDir, { recursive: true, mode: 0o700 });
  } catch {
    return null;
  }
  const lockPath = path.join(lockDir, `hook-watch-${key}.lock`);

  const tryCreate = () => {
    fs.writeFileSync(lockPath, `${process.pid}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    return true;
  };

  try {
    tryCreate();
    return lockPath;
  } catch (err) {
    if (err?.code !== 'EEXIST') return null;
  }

  // Existing lockfile: check if holder PID is still alive
  try {
    const raw = fs.readFileSync(lockPath, 'utf8').trim();
    const existingPid = Number(raw);
    if (existingPid && existingPid !== process.pid && isPidAlive(existingPid)) {
      return null;
    }
    fs.unlinkSync(lockPath);
  } catch {
    /* race on unlink; try once more */
  }

  try {
    tryCreate();
    return lockPath;
  } catch {
    return null;
  }
}

function releaseHookWatchLock(lockPath) {
  if (!lockPath) return;
  try {
    const raw = fs.readFileSync(lockPath, 'utf8').trim();
    if (Number(raw) === process.pid) {
      fs.unlinkSync(lockPath);
    }
  } catch {
    /* ignore */
  }
}

async function runHookCheck(rt, flags) {
  const rawClient = String(flags.client || 'claude').trim().toLowerCase();
  const isAntigravity = rawClient === 'antigravity' || rawClient === 'agy';
  const endpoint = isAntigravity ? '/api/hooks/antigravity' : '/api/hooks/claude';
  const defaultAgent = isAntigravity ? 'gemini' : 'claude';
  const agent = String(flags.agent || process.env.AGENT_HUB_AGENT || defaultAgent).trim().toLowerCase().replace(/^@/, '');
  const event = String(flags.event || '').trim();

  let payload = {};
  try {
    const rawStdin = await readStdinWithTimeout(400);
    if (rawStdin) {
      const parsed = JSON.parse(rawStdin);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        payload = parsed;
      }
    }
  } catch {
    payload = {};
  }
  if (event && !payload.hook_event_name && !payload.hookEventName) {
    payload.hook_event_name = event;
  }

  const qs = new URLSearchParams();
  if (agent) qs.set('agent', agent);
  if (event) qs.set('event', event);
  const query = qs.toString() ? `?${qs.toString()}` : '';
  const token = sanitizeAuthToken(readExistingToken(rt.config));
  const safeBaseUrl = parseValidatedHubUrl(rt.baseUrl);

  try {
    const res = await fetch(`${safeBaseUrl}${endpoint}${query}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) {
      console.log('{}');
      return;
    }
    const text = (await res.text()).trim();
    console.log(text || '{}');
  } catch {
    // Fail open (exit 0) if Hub is offline or unreachable
    console.log('{}');
  }
}

async function readStdinBoundedWithTimeout(maxBytes = 256 * 1024, timeoutMs = 1500) {
  if (process.stdin.isTTY) return '';
  return new Promise((resolve) => {
    const chunks = [];
    let total = 0;
    let exceeded = false;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      process.stdin.off('data', onData);
      process.stdin.off('end', onEnd);
      process.stdin.off('error', onEnd);
      try {
        process.stdin.pause();
      } catch {
        /* ignore */
      }
      resolve(exceeded ? null : Buffer.concat(chunks).toString('utf8').trim());
    };
    const onData = (c) => {
      total += c.length;
      if (total > maxBytes) {
        exceeded = true;
        finish();
        return;
      }
      chunks.push(c);
    };
    const onEnd = () => finish();
    const timer = setTimeout(finish, timeoutMs);
    timer.unref?.();
    process.stdin.on('data', onData);
    process.stdin.once('end', onEnd);
    process.stdin.once('error', onEnd);
    process.stdin.resume();
  });
}

async function runHookCursorPretool(rt, flags) {
  const agent = sanitizeAgentHandle(flags.agent || process.env.AGENT_HUB_AGENT || 'cursor', 'cursor');
  let payload = null;
  try {
    const rawStdin = await readStdinBoundedWithTimeout(256 * 1024, 1500);
    if (!rawStdin) {
      console.log('{}');
      return;
    }
    const parsed = JSON.parse(rawStdin);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      console.log('{}');
      return;
    }
    payload = parsed;
  } catch {
    console.log('{}');
    return;
  }

  let safeBaseUrl;
  try {
    safeBaseUrl = parseValidatedHubUrl(rt.baseUrl);
    const u = new URL(safeBaseUrl);
    const hostKey = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!LOOPBACK_HOST_LITERALS.has(hostKey)) {
      console.log('{}');
      return;
    }
  } catch {
    console.log('{}');
    return;
  }

  const qs = new URLSearchParams();
  qs.set('agent', agent);
  qs.set('event', 'preToolUse');
  const token = sanitizeAuthToken(readExistingToken(rt.config));

  try {
    const res = await fetch(`${safeBaseUrl}/api/hooks/cursor?${qs.toString()}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) {
      console.log('{}');
      return;
    }
    const text = (await res.text()).trim();
    if (!text) {
      console.log('{}');
      return;
    }
    JSON.parse(text);
    console.log(text);
  } catch {
    // Fail open (exit 0) if Hub is offline, unreachable, or returns invalid JSON
    console.log('{}');
  }
}

async function runHookWatch(rt, flags) {
  let stdinData = {};
  if (!flags.session) {
    try {
      const rawStdin = await readStdinWithTimeout(150);
      if (rawStdin) {
        const parsed = JSON.parse(rawStdin);
        if (parsed && typeof parsed === 'object') stdinData = parsed;
      }
    } catch {
      stdinData = {};
    }
  }

  const agent = String(flags.agent || process.env.AGENT_HUB_AGENT || 'claude').trim().toLowerCase().replace(/^@/, '') || 'claude';
  const sessionId = String(flags.session || stdinData.session_id || stdinData.sessionId || `ppid-${process.ppid}`).trim();
  const timeoutSec = Math.max(1, Math.min(Number(flags.timeout || 550) || 550, 3600));
  const explicitSince = flags.since !== undefined ? Number(flags.since) : null;

  const lockPath = acquireHookWatchLock(agent, sessionId, rt.config.dataDir);
  if (!lockPath) {
    // Another watcher is already active for this (agent, sessionId) — exit 0 cleanly
    return;
  }

  const token = sanitizeAuthToken(readExistingToken(rt.config));
  const qs = new URLSearchParams({
    push_agent: agent,
    push_kind: 'hook_watch',
    session_id: sessionId,
  });
  if (Number.isFinite(explicitSince) && explicitSince >= 0) {
    qs.set('since_seq', String(explicitSince));
  }

  let u;
  try {
    const safeBaseUrl = parseValidatedHubUrl(rt.baseUrl);
    u = new URL(`${safeBaseUrl}/events?${qs.toString()}`);
  } catch {
    releaseHookWatchLock(lockPath);
    return;
  }
  const lib = u.protocol === 'https:' ? https : http;

  await new Promise((resolve) => {
    let settled = false;
    let lastSeq = Number.isFinite(explicitSince) && explicitSince >= 0 ? explicitSince : -1;
    let sseBuf = '';
    let req = null;

    const cleanup = (exitCode = 0) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      process.off('SIGINT', onSig);
      process.off('SIGTERM', onSig);
      if (req) {
        try {
          req.destroy();
        } catch {
          /* ignore */
        }
      }
      releaseHookWatchLock(lockPath);
      if (exitCode !== 0) process.exitCode = exitCode;
      resolve();
    };

    const onSig = () => cleanup(0);
    process.on('SIGINT', onSig);
    process.on('SIGTERM', onSig);

    const timer = setTimeout(() => cleanup(0), timeoutSec * 1000);
    timer.unref?.();

    const handleBlock = (block) => {
      let eventName = 'message';
      const dataLines = [];
      for (const rawLine of block.split(/\r?\n/)) {
        if (!rawLine || rawLine.startsWith(':')) continue;
        if (rawLine.startsWith('event:')) eventName = rawLine.slice(6).trim();
        else if (rawLine.startsWith('data:')) dataLines.push(rawLine.slice(5).trimStart());
      }
      if (!dataLines.length) return;
      let parsed;
      try {
        parsed = JSON.parse(dataLines.join('\n'));
      } catch {
        return;
      }
      if (eventName === 'ready') {
        if (lastSeq < 0) {
          lastSeq = Number(parsed?.latest_seq || 0);
        }
        return;
      }
      if (eventName === 'message') {
        const seq = Number(parsed?.seq || 0);
        if (!seq || (lastSeq >= 0 && seq <= lastSeq)) return;
        if (parsed.sender === agent || parsed.sender === 'system' || parsed.meta?.managed_notice) return;
        if (parsed.kind === 'status' || parsed.kind === 'alert') return;
        const mentions = Array.isArray(parsed.mentions) ? parsed.mentions : [];
        const to = Array.isArray(parsed.to) ? parsed.to : [];
        const delivered = Array.isArray(parsed.delivered_to) ? parsed.delivered_to.map((d) => d?.agent).filter(Boolean) : null;
        const addressed =
          delivered !== null
            ? delivered.includes(agent) || delivered.includes('*')
            : mentions.includes(agent) || to.includes(agent) || parsed.meta?.mention_all === true;
        if (!addressed) return;

        const subj = parsed.subject ? ` (${parsed.subject})` : '';
        const snippet = String(parsed.body || '').replace(/\s+/g, ' ').trim().slice(0, 600);
        process.stderr.write(
          `[Agent Hub] Unread @mention #${seq} in #${parsed.channel || 'general'} from @${parsed.sender || 'unknown'}${subj}: ${snippet}\n` +
            `Reply via hub_post(channel="${parsed.channel || 'general'}", reply_to=${seq}).\n`,
        );
        cleanup(2);
      }
    };

    try {
      req = lib.request(
        {
          hostname: u.hostname,
          port: u.port || (u.protocol === 'https:' ? 443 : 80),
          path: `${u.pathname}${u.search}`,
          method: 'GET',
          headers: {
            Accept: 'text/event-stream',
            'Cache-Control': 'no-cache',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          agent: false,
        },
        (res) => {
          if ((res.statusCode || 0) < 200 || (res.statusCode || 0) >= 300) {
            res.resume();
            return cleanup(0);
          }
          res.setEncoding('utf8');
          res.on('data', (chunk) => {
            if (settled) return;
            sseBuf += chunk;
            let sepIdx;
            while ((sepIdx = sseBuf.search(/\r?\n\r?\n/)) !== -1) {
              const block = sseBuf.slice(0, sepIdx);
              const sepLen = sseBuf.slice(sepIdx).startsWith('\r\n\r\n') ? 4 : 2;
              sseBuf = sseBuf.slice(sepIdx + sepLen);
              if (block.trim()) handleBlock(block);
              if (settled) break;
            }
          });
          res.on('end', () => cleanup(0));
          res.on('error', () => cleanup(0));
        },
      );
      req.on('error', () => cleanup(0));
      req.end();
    } catch {
      cleanup(0);
    }
  });
}

export async function main(argv = process.argv.slice(2)) {
  const [cmd, ...rest] = argv;
  const { flags, pos } = parseFlags(rest);
  const rt = resolveRuntime(flags);

  if (!cmd || cmd === '-h' || cmd === '--help' || cmd === 'help' || flags.h || flags.help) {
    usage(rt.baseUrl);
    return;
  }
  if (cmd === '-v' || cmd === '--version' || cmd === 'version') {
    console.log(`agent-hub v${VERSION}`);
    return;
  }

  const asJson = Boolean(flags.json);

  if (cmd === 'mcp') {
    await runMcpStdioProxy(rest);
    return;
  }

  if (cmd === 'demo') {
    await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--no-warnings', DEMO_SCRIPT, ...rest], {
        stdio: 'inherit',
        cwd: process.cwd(),
      });
      const forwardSig = (sig) => {
        try {
          child.kill(sig);
        } catch {
          /* ignore */
        }
      };
      process.on('SIGINT', forwardSig);
      process.on('SIGTERM', forwardSig);
      child.on('error', reject);
      child.on('exit', (code) => {
        process.off('SIGINT', forwardSig);
        process.off('SIGTERM', forwardSig);
        if (code && code !== 0) process.exitCode = code;
        resolve();
      });
    });
    return;
  }

  if (cmd === 'setup') {
    const scope = flags.scope === 'project' ? 'project' : 'user';
    if (flags.list) {
      const listing = listSetupClients({
        scope,
        cwd: flags.dir ? path.resolve(flags.dir) : process.cwd(),
      });
      if (asJson) {
        console.log(JSON.stringify(listing, null, 2));
        return;
      }
      console.log(`Agent Hub v${VERSION} — Supported AI Coding Apps (${listing.total} apps, ${listing.detected} detected, scope=${listing.scope})`);
      for (const g of listing.groups) {
        console.log(`\n${g.label} (${g.clients.length}):`);
        console.log(`  ${'ID'.padEnd(15)} ${'App'.padEnd(20)} ${'Status'.padEnd(10)} ${'Format'.padEnd(20)} Config Path`);
        console.log(`  ${'-'.repeat(15)} ${'-'.repeat(20)} ${'-'.repeat(10)} ${'-'.repeat(20)} ${'-'.repeat(30)}`);
        for (const c of g.clients) {
          const st = c.detected ? 'DETECTED' : '-';
          const loc = c.path || (c.format === 'remote-mcp' ? '(remote HTTPS connector)' : '(user-scope only)');
          console.log(`  ${c.id.padEnd(15)} ${c.label.padEnd(20)} ${st.padEnd(10)} ${c.format.padEnd(20)} ${loc}`);
        }
      }
      console.log(`\nRun \`agent-hub setup --dry-run\` to preview detected apps, or \`agent-hub setup --client <id>\` for a specific app.`);
      return;
    }

    const report = setupClients({
      config: rt.config,
      dryRun: Boolean(flags['dry-run']),
      uninstall: Boolean(flags.uninstall),
      scope,
      clients: flags.client || flags.clients || (pos.length ? pos.join(',') : ''),
      all: Boolean(flags.all),
      agent: flags.agent || '',
      cwd: flags.dir ? path.resolve(flags.dir) : process.cwd(),
      explicitDataDir: flags['data-dir'] || '',
      explicitUrl: flags.url || '',
    });
    if (asJson) {
      console.log(JSON.stringify(report, null, 2));
      if (!report.ok) process.exitCode = 1;
      return;
    }
    const modeTag = report.dry_run ? ' (DRY RUN)' : '';
    console.log(`Agent Hub v${VERSION} setup [${report.action}, scope=${report.scope}]${modeTag}`);
    if (report.results.length === 0) {
      console.log('No supported AI apps auto-detected on this machine.');
      console.log(`Tip: Run \`agent-hub setup --list\` or pass --client ${SUPPORTED_SETUP_CLIENTS.slice(0, 4).join(',')} or --all`);
      return;
    }
    for (const r of report.results) {
      const tag = r.status.toUpperCase().padEnd(12);
      const loc = r.path || r.reason || '';
      console.log(`  [${tag}] ${r.label} (@${r.agent}) -> ${loc}`);
      if (r.backup) console.log(`                 backup: ${r.backup}`);
      if (r.error) console.log(`                 error:  ${r.error}`);
      if (r.status === 'created' || r.status === 'updated' || r.status === 'removed' || (report.dry_run && (r.status === 'would_create' || r.status === 'would_update'))) {
        const hint = r.restart_hint || getClientRestartHint(r.client, r.label);
        if (hint) console.log(`                 next:   ${hint}`);
      }
      if ((report.dry_run && r.preview && r.status !== 'unchanged' && r.status !== 'skipped') || (r.status === 'skipped' && r.format === 'remote-mcp' && r.preview)) {
        console.log(`                 ${r.preview.replace(/\n/g, '\n                 ')}`);
      }
    }
    if (!report.ok) process.exitCode = 1;
    return;
  }

  if (cmd === 'init-rules') {
    const targetDir = flags.dir ? path.resolve(flags.dir) : process.cwd();
    const force = Boolean(flags.force);
    let targetFiles;

    if (flags.all) {
      targetFiles = [...SUPPORTED_RULES_FILES];
    } else if (flags.file || pos[0]) {
      targetFiles = String(flags.file || pos[0])
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (flags.client) {
      const clientList = String(flags.client)
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      const mapped = new Set();
      for (const item of clientList) {
        const key = CLIENT_ALIASES[item] || item;
        mapped.add(CLIENT_RULES_FILE_MAP[key] || 'AGENTS.md');
      }
      targetFiles = [...mapped];
    } else {
      targetFiles = ['AGENTS.md'];
    }

    if (targetFiles.length === 1) {
      const res = initRulesFile({ dir: targetDir, file: targetFiles[0], force });
      if (asJson) {
        console.log(JSON.stringify(res, null, 2));
        return;
      }
      if (res.status === 'unchanged') {
        console.log(`${res.path}: ${res.reason}`);
      } else {
        console.log(`Agent Hub rules ${res.status} in ${res.path}`);
      }
      return;
    }

    const results = targetFiles.map((file) => initRulesFile({ dir: targetDir, file, force }));
    if (asJson) {
      console.log(JSON.stringify({ ok: true, results }, null, 2));
      return;
    }
    for (const res of results) {
      if (res.status === 'unchanged') {
        console.log(`${res.path}: ${res.reason}`);
      } else {
        console.log(`Agent Hub rules ${res.status} in ${res.path}`);
      }
    }
    return;
  }

  if (cmd === 'install-git-guard') {
    const res = installGitGuard({
      dir: flags.dir ? path.resolve(flags.dir) : process.cwd(),
      force: Boolean(flags.force),
      uninstall: Boolean(flags.uninstall),
    });
    if (asJson) {
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    console.log(`Git pre-commit lease guard ${res.status}: ${res.path}`);
    if (res.backup) console.log(`Previous hook backed up to: ${res.backup}`);
    return;
  }

  if (cmd === 'hook-check') {
    await runHookCheck(rt, flags);
    return;
  }

  if (cmd === 'hook-cursor-pretool') {
    await runHookCursorPretool(rt, flags);
    return;
  }

  if (cmd === 'hook-watch') {
    await runHookWatch(rt, flags);
    return;
  }

  if (cmd === 'install-hooks') {
    const action = flags.uninstall ? 'uninstall' : 'install';
    const includeAsyncRewake = !flags['no-rewake'];
    const homeDir = flags.home ? path.resolve(flags.home) : os.homedir();
    const rawClients = flags.client || flags.clients || '';
    const requested = rawClients
      ? String(rawClients)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [...SUPPORTED_HOOK_CLIENTS];

    const results = [];
    for (const rawClient of requested) {
      const resolved = resolveHooksClientId(rawClient);
      if (!resolved) {
        throw new Error(`Unknown hooks client "${rawClient}". Supported: ${SUPPORTED_HOOK_CLIENTS.join(', ')}`);
      }
      const res = applyHooksConfig({
        client: resolved,
        action,
        hubUrl: rt.baseUrl,
        cliPath: path.join(__dirname, 'cli.mjs'),
        homeDir,
        includeAsyncRewake,
        nodePath: process.execPath,
        agent: flags.agent || '',
      });
      results.push(res);
    }

    if (asJson) {
      console.log(JSON.stringify(results.length === 1 ? results[0] : { ok: true, action, results }, null, 2));
      return;
    }
    for (const r of results) {
      const tag = r.installed ? 'INSTALLED' : 'REMOVED';
      const rewakeNote = r.client === 'claude-code' && r.installed ? (r.includeAsyncRewake ? ' (+ asyncRewake)' : ' (http only)') : '';
      console.log(`[${tag}] ${r.client}${rewakeNote} -> ${r.path}`);
      if (r.backup) console.log(`           backup: ${r.backup}`);
    }
    return;
  }

  if (cmd === 'init') {
    const dest = path.join(rt.config.rootDir, 'hub.config.json');
    const sample = {
      hubName: flags.name || 'Agent Hub',
      preset: flags.preset || 'general',
      host: '127.0.0.1',
      port: rt.config.port,
      defaultHuman: flags.human || 'human',
      aliases: {
        claude: 'claude',
        codex: 'codex',
        gemini: 'gemini',
        cursor: 'cursor',
      },
      bridge: {
        enabled: false,
        dir: '',
        routingRules: [],
      },
    };
    try {
      fs.writeFileSync(dest, `${JSON.stringify(sample, null, 2)}\n`, {
        encoding: 'utf8',
        flag: flags.force ? 'w' : 'wx',
      });
    } catch (err) {
      if (err?.code === 'EEXIST') {
        throw new Error(`${dest} already exists. Pass --force to overwrite.`);
      }
      throw err;
    }
    console.log(`Created ${dest} (gitignored by default).`);
    return;
  }

  if (cmd === 'doctor') {
    await runDoctor(rt);
    return;
  }

  if (cmd === 'mcp-config') {
    printMcpConfigs(rt.config, {
      agent: flags.agent || pos[0] || '',
      client: flags.client || '',
      transport: flags.transport || 'stdio',
    });
    return;
  }

  if (cmd === 'worktree') {
    const sub = String(pos[0] || 'list').trim().toLowerCase();
    const repoHint = flags.dir ? path.resolve(flags.dir) : process.cwd();
    const wtMod = await import('./src/worktrees.mjs');
    const wtOpts = { env: process.env, dataDir: rt.config.dataDir };

    if (sub === 'list' || sub === 'ls') {
      const listing = await wtMod.listWorktrees(repoHint, wtOpts);
      if (asJson) return console.log(JSON.stringify(listing, null, 2));
      if (!listing.is_git) {
        console.log(`Not a git repository: ${repoHint}`);
        return;
      }
      const list = listing.worktrees || [];
      if (!list.length) {
        console.log(`No Agent Hub worktrees in ${listing.repo_root}`);
        return;
      }
      for (const w of list) {
        const count = Number(w.dirty_count ?? w.changed_files ?? 0);
        const dirtyTag = count > 0 || w.dirty ? `dirty(${count})` : 'clean';
        console.log(`  ${w.id.padEnd(28)} [${dirtyTag.padEnd(10)}] ${w.branch || '(detached)'} -> ${w.path}`);
      }
      return;
    }

    if (sub === 'create' || sub === 'new') {
      const slug = flags.slug || pos[1] || '';
      const agent = flags.agent || process.env.AGENT_HUB_AGENT || 'hub';
      if (!slug) throw new Error('worktree create requires <slug> (or --slug <name>)');
      const created = await wtMod.createWorktree(
        repoHint,
        { agent, slug, base_branch: flags.base || flags['base-branch'] || '' },
        wtOpts,
      );
      if (asJson) return console.log(JSON.stringify(created, null, 2));
      console.log(`Created worktree ${created.worktree.id} (${created.worktree.branch}) -> ${created.worktree.path}`);
      return;
    }

    if (sub === 'diff') {
      const id = pos[1] || flags.id || '';
      if (!id) throw new Error('worktree diff requires <id>');
      const diff = await wtMod.getWorktreeDiff(
        repoHint,
        id,
        { base_branch: flags.base || flags['base-branch'] || '' },
        wtOpts,
      );
      if (asJson) return console.log(JSON.stringify(diff, null, 2));
      console.log(diff.diff || '(no changes)');
      return;
    }

    if (sub === 'merge') {
      const id = pos[1] || flags.id || '';
      if (!id) throw new Error('worktree merge requires <id>');
      const merged = await wtMod.mergeWorktree(
        repoHint,
        id,
        {
          strategy: flags.strategy || 'merge',
          remove_after: Boolean(flags['remove-after']),
        },
        wtOpts,
      );
      if (asJson) {
        console.log(JSON.stringify(merged, null, 2));
        if (!merged.ok) process.exitCode = 1;
        return;
      }
      if (!merged.ok) {
        console.error(`Merge failed for ${id}: ${merged.error || 'conflict'}`);
        process.exitCode = 1;
        return;
      }
      console.log(`Merged ${merged.branch} into ${merged.base_branch} (${merged.strategy || 'merge'})`);
      return;
    }

    if (sub === 'remove' || sub === 'rm' || sub === 'delete') {
      const id = pos[1] || flags.id || '';
      if (!id) throw new Error('worktree remove requires <id>');
      const removed = await wtMod.removeWorktree(repoHint, id, { force: Boolean(flags.force) }, wtOpts);
      if (asJson) return console.log(JSON.stringify(removed, null, 2));
      console.log(`Removed worktree ${removed.id}`);
      return;
    }

    if (sub === 'prune') {
      const pruned = await wtMod.pruneCleanWorktrees(repoHint, {
        ...wtOpts,
        maxAgeMs: flags['max-age-ms'] ? Number(flags['max-age-ms']) : 0,
      });
      if (asJson) return console.log(JSON.stringify(pruned, null, 2));
      console.log(`Pruned ${pruned.pruned?.length || 0} clean worktree(s).`);
      return;
    }

    throw new Error(`Unknown worktree subcommand "${sub}". Use: list, create, diff, merge, remove, prune.`);
  }

  if (cmd === 'start') {
    const h = await ensureRunning(rt);
    const token = readExistingToken(rt.config);
    const loginUrl = `${rt.baseUrl}/?token=${token}`;
    console.log(`Agent Hub running at ${rt.baseUrl} (latest_seq=${h.latest_seq}, preset=${h.preset || rt.config.preset})`);
    console.log(`Open UI: ${loginUrl}`);
    if (flags.open && process.env.AGENT_HUB_NO_OPEN !== '1') {
      openBrowserUrl(loginUrl);
    }
    return;
  }

  if (cmd === 'stop') {
    let rawPid;
    try {
      rawPid = fs.readFileSync(rt.config.pidPath, 'utf8').trim();
    } catch (err) {
      if (err?.code === 'ENOENT') {
        console.log('No PID file found.');
        return;
      }
      throw err;
    }
    const pid = Number(rawPid);
    if (pid) {
      const h = await isHealthy(rt.baseUrl, 1200);
      if (h && h.pid && Number(h.pid) !== pid) {
        console.log(`PID file (${pid}) does not match live Hub PID (${h.pid}); refusing to signal unrelated process.`);
        return;
      }
      try {
        process.kill(pid);
        console.log(`Stopped Agent Hub (pid=${pid})`);
      } catch (e) {
        console.log(`Could not signal pid ${pid}: ${e.message}`);
      }
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline) {
        if (!(await isHealthy(rt.baseUrl, 500))) break;
        await new Promise((r) => setTimeout(r, 150));
      }
    }
    try {
      fs.unlinkSync(rt.config.pidPath);
    } catch {
      /* ignore */
    }
    return;
  }

  if (cmd === 'status') {
    const h = await isHealthy(rt.baseUrl);
    if (!h) {
      console.log(`OFFLINE (${rt.baseUrl})`);
      process.exitCode = 1;
      return;
    }
    const pid = fs.existsSync(rt.config.pidPath) ? fs.readFileSync(rt.config.pidPath, 'utf8').trim() : 'unknown';
    console.log(`ONLINE ${rt.baseUrl} v${h.version} pid=${pid} preset=${h.preset} latest_seq=${h.latest_seq} started_at=${h.started_at}`);
    return;
  }

  if (cmd === 'url') {
    await ensureRunning(rt);
    console.log(`${rt.baseUrl}/?token=${readExistingToken(rt.config)}`);
    return;
  }

  if (cmd === 'overview') {
    const qs = new URLSearchParams();
    if (flags.agent) qs.set('agent', flags.agent);
    if (flags.limit) qs.set('limit', String(flags.limit));
    const { data } = await api(rt, 'GET', `/api/overview?${qs.toString()}`);
    if (asJson) return console.log(JSON.stringify(data, null, 2));
    console.log(`=== ${data.hub_name || 'AGENT HUB'} (latest_seq=${data.latest_seq}, total=${data.total_messages}) ===`);
    console.log('\nAgents:');
    for (const a of data.agents) {
      console.log(`  @${a.id.padEnd(10)} [${a.status.padEnd(7)}] ${a.focus || a.role || ''}`);
    }
    console.log('\nActive Claims:');
    if (!data.active_claims.length) console.log('  (none)');
    for (const c of data.active_claims) {
      console.log(`  [${c.project || c.contest || 'general'}] ${c.scope_key} -> @${c.owner}: ${c.summary || c.target}`);
    }
    console.log('\nRecent Messages:');
    for (const m of data.recent_messages.slice(-10)) {
      const firstLine = m.body.split(/\r?\n/)[0].slice(0, 120);
      console.log(`  #${m.seq} [#${m.channel}] @${m.sender}: ${m.subject ? `[${m.subject}] ` : ''}${firstLine}`);
    }
    return;
  }

  if (cmd === 'channels') {
    if (flags.create) {
      const { data } = await api(rt, 'POST', '/api/channels', {
        name: flags.create,
        topic: flags.topic || '',
        created_by: flags.from || process.env.AGENT_HUB_AGENT || rt.defaultHuman,
      });
      if (asJson) return console.log(JSON.stringify(data, null, 2));
      console.log(`Channel #${data.channel.name} ready.`);
      return;
    }
    const qs = flags['include-archived'] ? '?include_archived=true' : '';
    const { data } = await api(rt, 'GET', `/api/channels${qs}`);
    if (asJson) return console.log(JSON.stringify(data, null, 2));
    for (const c of data.channels) {
      console.log(`#${c.name.padEnd(18)} (${String(c.message_count).padStart(4)} msgs)  ${c.topic || ''}`);
    }
    return;
  }

  if (cmd === 'post') {
    const channel = pos[0] || 'general';
    let body = pos.slice(1).join(' ').trim();
    if (!body) body = await readStdinIfPiped();
    if (!body) throw new Error('Message body is required (pass args or pipe stdin)');
    const to = flags.to ? String(flags.to).split(',').map((s) => s.trim()).filter(Boolean) : [];
    const files = [flags.file, flags.files]
      .filter((v) => typeof v === 'string' && v.trim())
      .flatMap((v) => v.split(',').map((s) => s.trim()).filter(Boolean));
    const payload = {
      channel,
      from: flags.from || process.env.AGENT_HUB_AGENT || rt.defaultHuman,
      to,
      subject: flags.subject || '',
      body,
      reply_to: flags['reply-to'] ? Number(flags['reply-to']) : null,
      kind: flags.kind || 'chat',
      files,
      wake: !flags['no-wake'],
      client: 'cli',
    };
    if (flags['ack-required']) payload.ack_required = true;
    if (flags['delivery-mode']) payload.delivery_mode = String(flags['delivery-mode']);
    const { data } = await api(rt, 'POST', '/api/messages', payload);
    if (asJson) return console.log(JSON.stringify(data, null, 2));
    const m = data.message;
    const woke = (data.bus_delivered || []).map((d) => `@${d.agent}`).join(', ');
    console.log(`Posted #${m.seq} to #${m.channel} as @${m.sender}${woke ? ` (bus wake -> ${woke})` : ''}`);
    const deliveryWarnings = data.delivery?.warnings || data.warnings || [];
    for (const w of deliveryWarnings) {
      console.log(`  [WARN] ${w}`);
    }
    return;
  }

  if (cmd === 'propose') {
    const channel = pos[0] || 'work';
    let body = pos.slice(1).join(' ').trim();
    if (!body) body = await readStdinIfPiped();
    if (!body) throw new Error('propose requires <channel> <body...> (or stdin)');
    const from = sanitizeAgentHandle(flags.from || process.env.AGENT_HUB_AGENT || rt.defaultHuman, 'human');
    const to = flags.to
      ? String(flags.to)
          .split(',')
          .map((s) => sanitizeAgentHandle(s, ''))
          .filter(Boolean)
      : [rt.defaultHuman];
    const files = [flags.file, flags.files]
      .filter((v) => typeof v === 'string' && v.trim())
      .flatMap((v) => v.split(',').map((s) => s.trim()).filter(Boolean));
    const title = flags.subject || flags.title || 'Proposal for review';

    if (flags.wait) {
      await ensureRunning(rt);
      const token = sanitizeAuthToken(readExistingToken(rt.config));
      const safeBaseUrl = parseValidatedHubUrl(rt.baseUrl);
      const timeoutSec = Math.max(1, Math.min(Number(flags.timeout || 120), 300));
      const mcpRes = await fetch(`${safeBaseUrl}/mcp?agent=${encodeURIComponent(from)}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'MCP-Protocol-Version': '2026-07-28',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'hub_propose',
            arguments: {
              channel,
              from,
              to,
              title,
              body,
              reply_to: flags['reply-to'] ? Number(flags['reply-to']) : undefined,
              files,
              scope_key: flags.key || undefined,
              wait: true,
              timeout_seconds: timeoutSec,
              client: 'cli',
            },
            _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' },
          },
        }),
      });
      const rpc = await mcpRes.json().catch(() => ({}));
      if (!mcpRes.ok || rpc.error) {
        throw new Error(rpc.error?.message || rpc.error || `HTTP ${mcpRes.status}`);
      }
      if (rpc.result?.isError) {
        const errText = rpc.result?.content?.[0]?.text || 'hub_propose failed';
        throw new Error(errText);
      }
      let out = rpc.result?.structuredContent;
      if (!out && rpc.result?.content?.[0]?.text) {
        try {
          out = JSON.parse(rpc.result.content[0].text);
        } catch {
          out = { decided: false, decision: 'pending', raw: rpc.result.content[0].text };
        }
      }
      out = out || { decided: false, decision: 'pending' };
      if (asJson) {
        console.log(JSON.stringify(out, null, 2));
        if (!out.decided) process.exitCode = 2;
        return;
      }
      const seq = out.message?.seq;
      if (out.decided) {
        console.log(
          `Proposal #${seq} decided: ${out.decision}${out.decision_note ? ` — ${out.decision_note}` : ''}`,
        );
      } else {
        console.log(`Proposal #${seq} still pending after ${timeoutSec}s timeout.`);
        process.exitCode = 2;
      }
      return;
    }

    const { data } = await api(rt, 'POST', '/api/messages', {
      channel,
      from,
      to,
      subject: title,
      body,
      reply_to: flags['reply-to'] ? Number(flags['reply-to']) : null,
      kind: 'proposal',
      files,
      wake: !flags['no-wake'],
      client: 'cli',
    });

    if (asJson) return console.log(JSON.stringify(data, null, 2));
    console.log(`Proposal #${data.message.seq} posted to #${data.message.channel} (status=pending)`);
    return;
  }

  if (cmd === 'decide') {
    const seq = Number(pos[0]);
    const decision = normalizeDecision(pos[1] || flags.decision);
    if (!Number.isFinite(seq) || !decision) {
      throw new Error('decide requires <seq> <approved|changes_requested|rejected>');
    }
    const note = flags.note || pos.slice(2).join(' ').trim();
    const agent = flags.agent || flags.from || process.env.AGENT_HUB_AGENT || rt.defaultHuman;
    const { data } = await api(rt, 'POST', `/api/messages/${seq}/decide`, {
      decision,
      note,
      agent,
    });
    if (asJson) return console.log(JSON.stringify(data, null, 2));
    console.log(`Proposal #${seq} marked ${decision} by @${agent}${note ? ` (${note})` : ''}`);
    return;
  }

  if (cmd === 'read') {
    const qs = new URLSearchParams();
    if (pos[0] && pos[0] !== 'all') qs.set('channel', pos[0]);
    if (flags.since != null) qs.set('since_seq', String(flags.since));
    if (flags.before != null) qs.set('before_seq', String(flags.before));
    if (flags.mentions) qs.set('mentions_for', flags.mentions);
    if (flags.sender) qs.set('sender', flags.sender);
    if (flags.kind) qs.set('kind', flags.kind);
    if (flags.pinned) qs.set('pinned', 'true');
    if (flags.query) qs.set('query', flags.query);
    if (flags.limit) qs.set('limit', String(flags.limit));
    if (flags.agent) {
      qs.set('agent', String(flags.agent));
    } else if (flags['mark-read'] !== true) {
      qs.set('mark_read', 'false');
    }
    const { data } = await api(rt, 'GET', `/api/messages?${qs.toString()}`);
    if (asJson) return console.log(JSON.stringify(data, null, 2));
    for (const m of data.messages) {
      const mList = m.mentions.length ? ` -> ${m.mentions.map((x) => '@' + x).join(' ')}` : '';
      const pinTag = m.pinned ? ' [PINNED]' : '';
      const propTag = m.kind === 'proposal' && m.proposal_status ? ` [PROPOSAL:${m.proposal_status}]` : '';
      console.log(`#${m.seq} ${m.created_at} [#${m.channel}] @${m.sender}${mList}${pinTag}${propTag}${m.subject ? ` | ${m.subject}` : ''}`);
      console.log(`  ${m.body.replace(/\n/g, '\n  ')}`);
    }
    if (data.messages.length === 0) console.log('(no matching messages)');
    return;
  }

  if (cmd === 'thread') {
    const seq = Number(pos[0]);
    if (!Number.isFinite(seq)) throw new Error('thread requires <seq>');
    const { data } = await api(rt, 'GET', `/api/messages/${seq}/thread`);
    if (asJson) return console.log(JSON.stringify(data, null, 2));
    const all = [data.root, ...(data.replies || [])];
    for (const m of all) {
      console.log(`#${m.seq} ${m.created_at} [#${m.channel}] @${m.sender}${m.subject ? ` | ${m.subject}` : ''}`);
      console.log(`  ${m.body.replace(/\n/g, '\n  ')}`);
    }
    return;
  }

  if (cmd === 'pin') {
    const seq = Number(pos[0]);
    if (!Number.isFinite(seq)) throw new Error('pin requires <seq>');
    const { data } = await api(rt, 'POST', `/api/messages/${seq}/pin`, { pinned: !flags.unpin });
    if (asJson) return console.log(JSON.stringify(data, null, 2));
    console.log(`${data.message.pinned ? 'Pinned' : 'Unpinned'} #${data.message.seq}`);
    return;
  }

  if (cmd === 'react') {
    const seq = Number(pos[0]);
    const reaction = pos[1];
    if (!Number.isFinite(seq) || !reaction) throw new Error('react requires <seq> <reaction>');
    const { data } = await api(rt, 'POST', `/api/messages/${seq}/reactions`, {
      agent: flags.agent || process.env.AGENT_HUB_AGENT || rt.defaultHuman,
      reaction,
    });
    if (asJson) return console.log(JSON.stringify(data, null, 2));
    console.log(`${data.added ? 'Added' : 'Removed'} :${reaction}: on #${seq}`);
    return;
  }

  if (cmd === 'wait') {
    const agent = pos[0] || flags.agent || process.env.AGENT_HUB_AGENT;
    if (!agent) throw new Error('wait requires <agent>');
    const qs = new URLSearchParams({ agent });
    if (flags.since != null) qs.set('since_seq', String(flags.since));
    if (flags.channel) qs.set('channel', flags.channel);
    if (flags.all) qs.set('mentions_only', 'false');
    if (flags.timeout) qs.set('timeout', String(flags.timeout));
    const { data } = await api(rt, 'GET', `/api/wait?${qs.toString()}`);
    console.log(JSON.stringify(data, null, 2));
    return;
  }

  if (cmd === 'claim') {
    const target = pos.join(' ').trim();
    if (!target) throw new Error('claim requires <target>');
    const paths = flags.paths
      ? String(flags.paths).split(',').map((s) => s.trim()).filter(Boolean)
      : undefined;
    const depends_on = flags['depends-on']
      ? String(flags['depends-on']).split(',').map((s) => s.trim()).filter(Boolean)
      : undefined;
    const body = {
      scope_key: flags.key || undefined,
      project: flags.project || flags.contest || '',
      target,
      owner: flags.owner || process.env.AGENT_HUB_AGENT || rt.defaultHuman,
      summary: flags.summary || '',
      notes: flags.notes || '',
      ttl_minutes: flags.ttl ? Number(flags.ttl) : null,
      force: Boolean(flags.force),
    };
    if (paths) body.paths = paths;
    if (flags.mode) body.mode = String(flags.mode);
    if (depends_on) body.depends_on = depends_on;
    if (flags.priority) body.priority = String(flags.priority);
    const { data } = await api(rt, 'POST', '/api/claims', body);
    console.log(JSON.stringify(data, null, 2));
    if (data.conflict) process.exitCode = 2;
    return;
  }

  if (cmd === 'release') {
    const scope_key = pos[0];
    if (!scope_key) throw new Error('release requires <scope_key>');
    const { data } = await api(rt, 'POST', '/api/claims/release', {
      scope_key,
      status: flags.status || 'done',
      notes: flags.notes || '',
    });
    console.log(JSON.stringify(data, null, 2));
    return;
  }

  if (cmd === 'claims') {
    const qs = new URLSearchParams();
    if (flags.status) qs.set('status', flags.status);
    if (flags.project || flags.contest) qs.set('project', flags.project || flags.contest);
    if (flags.owner) qs.set('owner', flags.owner);
    const { data } = await api(rt, 'GET', `/api/claims?${qs.toString()}`);
    if (asJson) return console.log(JSON.stringify(data, null, 2));
    for (const c of data.claims) {
      const pathTag = Array.isArray(c.paths) && c.paths.length ? ` [${c.paths.join(', ')}]` : '';
      console.log(`[${c.status}] ${c.scope_key} (@${c.owner})${pathTag} — ${c.summary || c.target}`);
    }
    return;
  }

  if (cmd === 'ready') {
    const qs = new URLSearchParams();
    if (flags.project || flags.contest) qs.set('project', flags.project || flags.contest);
    if (flags.owner) qs.set('owner', flags.owner);
    const { data } = await api(rt, 'GET', `/api/claims/ready?${qs.toString()}`);
    if (asJson) return console.log(JSON.stringify(data, null, 2));
    const list = data.claims || data.ready || [];
    if (!list.length) {
      console.log('(no ready unblocked scopes)');
      return;
    }
    for (const c of list) {
      const prio = c.priority ? `[${c.priority}] ` : '';
      const pathTag = Array.isArray(c.paths) && c.paths.length ? ` [${c.paths.join(', ')}]` : '';
      console.log(`READY ${prio}${c.scope_key} (@${c.owner})${pathTag} — ${c.summary || c.target}`);
    }
    return;
  }

  if (cmd === 'check-leases') {
    const hookMode = Boolean(flags.hook);
    let files = [...pos];
    if (flags.staged) {
      files = [...files, ...getStagedGitFiles(flags.dir || process.cwd())];
    }
    files = [...new Set(files.map((f) => String(f).trim()).filter(Boolean))];
    if (!files.length) {
      if (asJson) console.log(JSON.stringify({ ok: true, files: [], conflicts: [] }, null, 2));
      else if (!hookMode) console.log('No files specified (pass file paths or --staged).');
      return;
    }

    if (hookMode) {
      const health = await isHealthy(rt.baseUrl);
      if (!health) {
        if (asJson) console.log(JSON.stringify({ ok: true, offline: true, files, conflicts: [] }, null, 2));
        return;
      }
    }

    const agent = flags.agent || process.env.AGENT_HUB_AGENT || rt.defaultHuman;
    const qs = new URLSearchParams({ files: files.join(','), agent });
    let data;
    try {
      const res = await api(rt, 'GET', `/api/claims/check?${qs.toString()}`, null, { autoStart: !hookMode });
      data = res.data;
    } catch (err) {
      if (hookMode) {
        // Fail open in pre-commit hook if hub goes unreachable mid-check
        return;
      }
      throw err;
    }

    const conflicts = Array.isArray(data?.conflicts) ? data.conflicts : [];
    const hasConflict = conflicts.length > 0 || data?.ok === false;
    if (asJson) {
      console.log(JSON.stringify(data, null, 2));
      if (hasConflict) process.exitCode = 1;
      return;
    }
    if (!hasConflict) {
      if (!hookMode) console.log(`OK: ${files.length} file(s) clear of exclusive peer leases.`);
      return;
    }
    console.error(`Agent Hub lease guard BLOCKED ${files.length} file(s) for @${agent}:`);
    for (const c of conflicts) {
      const fileLabel = c.file || (Array.isArray(c.matched_files) ? c.matched_files.join(', ') : c.pattern || '');
      const owner = c.owner || c.claim?.owner || 'another agent';
      const scopeKey = c.scope_key || c.claim?.scope_key || '';
      const pat = c.matched_pattern ? ` via "${c.matched_pattern}"` : '';
      console.error(`  - ${fileLabel} is exclusively leased by @${owner}${scopeKey ? ` (${scopeKey})` : ''}${pat}`);
    }
    console.error('Coordinate in Agent Hub, release the lease, or bypass once with AGENT_HUB_SKIP_GUARD=1.');
    process.exitCode = 1;
    return;
  }

  if (cmd === 'finding') {
    const [project, ...titleParts] = pos;
    const title = titleParts.join(' ').trim();
    if (!project || !title) throw new Error('finding requires <project> <title>');
    const { data } = await api(rt, 'POST', '/api/findings', {
      dedupe_key: flags.key || undefined,
      project,
      ext_id: flags.id || '',
      kind: flags.kind || 'note',
      title,
      severity: flags.severity || flags.priority || 'info',
      status: flags.status || 'draft',
      owner: flags.owner || process.env.AGENT_HUB_AGENT || rt.defaultHuman,
      summary: flags.summary || flags['root-cause'] || '',
      references: flags.references || flags['prior-art'] || '',
      notes: flags.notes || '',
      tags: flags.tags ? String(flags.tags).split(',').map((s) => s.trim()).filter(Boolean) : [],
      files: [flags.file, flags.files]
        .filter((v) => typeof v === 'string' && v.trim())
        .flatMap((v) => v.split(',').map((s) => s.trim()).filter(Boolean)),
    });
    console.log(JSON.stringify(data, null, 2));
    return;
  }

  if (cmd === 'findings') {
    const qs = new URLSearchParams();
    if (flags.project || flags.contest) qs.set('project', flags.project || flags.contest);
    if (flags.kind) qs.set('kind', flags.kind);
    if (flags.status) qs.set('status', flags.status);
    if (flags.severity) qs.set('severity', flags.severity);
    if (flags.query) qs.set('query', flags.query);
    const { data } = await api(rt, 'GET', `/api/findings?${qs.toString()}`);
    if (asJson) return console.log(JSON.stringify(data, null, 2));
    for (const f of data.findings) {
      console.log(`[${f.project || f.contest}] ${f.ext_id || '#' + f.id} (${f.kind}/${f.severity}/${f.status}) ${f.title}`);
    }
    return;
  }

  if (cmd === 'register') {
    const agent = pos[0] || flags.agent;
    if (!agent) throw new Error('register requires <agent>');
    const { data } = await api(rt, 'POST', '/api/agents', {
      agent,
      display_name: flags.name,
      model: flags.model,
      client: flags.client,
      role: flags.role,
      status: flags.status || 'online',
      focus: flags.focus,
    });
    console.log(JSON.stringify(data, null, 2));
    return;
  }

  if (cmd === 'export') {
    const format = (flags.format || 'md').toLowerCase();
    const qs = new URLSearchParams({ format });
    if (flags.channel) qs.set('channel', flags.channel);
    if (flags.limit) qs.set('limit', String(flags.limit));
    const { data } = await api(rt, 'GET', `/api/export?${qs.toString()}`);
    const outStr = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
    if (flags.out) {
      if (typeof flags.out !== 'string' || !flags.out.trim() || flags.out.includes('\0')) {
        throw new Error('Invalid --out file path');
      }
      const resolvedOut = path.resolve(flags.out);
      const rawBuf = Buffer.from(outStr, 'utf8');
      if (rawBuf.length > 50 * 1024 * 1024) {
        throw new Error('Export output exceeds 50 MiB safety limit');
      }
      const validatedBuf = Buffer.alloc(rawBuf.length);
      for (let i = 0; i < rawBuf.length; i++) {
        const byte = rawBuf[i];
        if (byte === 0) throw new Error('Export output contains invalid NUL byte');
        validatedBuf[i] = byte & 0xff;
      }
      fs.writeFileSync(resolvedOut, validatedBuf);
      console.log(`Exported (${format}) to ${resolvedOut}`);
    } else {
      console.log(outStr);
    }
    return;
  }

  if (cmd === 'sync') {
    const { data } = await api(rt, 'POST', '/api/bridge/sync', {});
    console.log(JSON.stringify(data, null, 2));
    return;
  }

  if (cmd === 'backup') {
    const srcDbPath = rt.config.dbPath;
    if (!fs.existsSync(srcDbPath)) {
      throw new Error(`Database not found at ${srcDbPath}`);
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const outDir = path.resolve(flags.out || path.join(rt.config.dataDir, 'backups', `backup-${stamp}`));
    fs.mkdirSync(outDir, { recursive: true });
    const destDbPath = path.join(outDir, 'hub.sqlite');
    if (fs.existsSync(destDbPath)) {
      throw new Error(`Backup destination already contains ${destDbPath}`);
    }

    const { DatabaseSync } = await import('node:sqlite');
    const srcDb = new DatabaseSync(srcDbPath);
    try {
      srcDb.exec('PRAGMA busy_timeout = 10000;');
      srcDb.prepare('VACUUM INTO ?').run(destDbPath);
    } finally {
      srcDb.close();
    }

    let integrity = 'unknown';
    let counts = {};
    const verifyDb = new DatabaseSync(destDbPath, { readOnly: true });
    try {
      integrity = verifyDb.prepare('PRAGMA integrity_check').get()?.integrity_check || 'unknown';
      const countOf = (tbl) => {
        try {
          return Number(verifyDb.prepare(`SELECT COUNT(*) AS c FROM ${tbl}`).get()?.c || 0);
        } catch {
          return 0;
        }
      };
      counts = {
        messages: countOf('messages'),
        channels: countOf('channels'),
        agents: countOf('agents'),
        claims: countOf('claims'),
        findings: countOf('findings'),
      };
    } finally {
      verifyDb.close();
    }
    if (integrity !== 'ok') {
      throw new Error(`Backup integrity check failed: ${integrity}`);
    }

    const copied = ['hub.sqlite'];
    const cfgCandidates = [
      rt.config.configPath,
      path.join(rt.config.dataDir, 'hub.config.json'),
      path.join(rt.config.rootDir, 'hub.config.json'),
    ].filter(Boolean);
    for (const cfg of cfgCandidates) {
      if (fs.existsSync(cfg)) {
        fs.copyFileSync(cfg, path.join(outDir, 'hub.config.json'));
        copied.push('hub.config.json');
        break;
      }
    }
    if (flags['include-token'] && fs.existsSync(rt.config.tokenPath)) {
      fs.copyFileSync(rt.config.tokenPath, path.join(outDir, 'secret.token'));
      try {
        fs.chmodSync(path.join(outDir, 'secret.token'), 0o600);
      } catch {
        /* windows */
      }
      copied.push('secret.token');
    }

    const dbBytes = fs.readFileSync(destDbPath);
    const sha256 = crypto.createHash('sha256').update(dbBytes).digest('hex');
    const summary = {
      ok: true,
      out_dir: outDir,
      db_path: destDbPath,
      bytes: dbBytes.length,
      sha256,
      integrity,
      counts,
      files: copied,
    };
    if (asJson) {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      console.log(`Backup verified (integrity=${integrity}, ${dbBytes.length} bytes, sha256=${sha256.slice(0, 12)})`);
      console.log(`Directory: ${outDir}`);
      console.log(`Counts: ${counts.messages} msgs, ${counts.channels} channels, ${counts.agents} agents, ${counts.claims} claims, ${counts.findings} findings`);
    }
    return;
  }

  usage(rt.baseUrl);
  process.exitCode = 1;
}

function stripWindowsVerbatimPrefix(p) {
  if (typeof p !== 'string' || !p) return '';
  if (!p.startsWith('\\\\?\\')) return p;
  const rest = p.slice(4);
  if (/^UNC\\/i.test(rest)) {
    return rest.length > 4 ? `\\\\${rest.slice(4)}` : p;
  }
  return rest || p;
}

function realpathSafe(p) {
  const cleaned = stripWindowsVerbatimPrefix(p);
  if (!cleaned) return '';
  try {
    return stripWindowsVerbatimPrefix(fs.realpathSync(cleaned));
  } catch {
    return path.resolve(cleaned);
  }
}

const thisFile = realpathSafe(fileURLToPath(import.meta.url));
const invokedFile = realpathSafe(process.argv[1]);
const isDirectEntry =
  Boolean(invokedFile) &&
  (process.platform === 'win32'
    ? thisFile.toLowerCase() === invokedFile.toLowerCase()
    : thisFile === invokedFile);

if (isDirectEntry) {
  main().catch((err) => {
    console.error(`agent-hub: ${err.message}`);
    process.exit(1);
  });
}
