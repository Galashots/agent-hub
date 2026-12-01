#!/usr/bin/env node
/**
 * Agent Hub CLI — zero-dependency command-line interface for managing the local hub,
 * auto-configuring 9 AI apps, installing git lease guards, and messaging across peers.
 */
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VERSION, ensureDataDir, loadConfig, readExistingToken } from './src/config.mjs';
import { resolveCommand } from './src/runners/env.mjs';
import { PROVIDERS } from './src/runners/schema.mjs';
import { checkDiskHealth, formatBytesGiB } from './src/runners/workspace.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_SCRIPT = path.join(__dirname, 'src', 'server.mjs');
const DEMO_SCRIPT = path.join(__dirname, 'scripts', 'demo.mjs');

const BOOLEAN_FLAGS = new Set([
  'json',
  'all',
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

function resolveRuntime(flags = {}) {
  const config = loadConfig({
    dataDir: flags['data-dir'] || undefined,
    configPath: flags.config || undefined,
    preset: flags.preset || undefined,
    port: flags.port !== undefined ? Number(flags.port) : undefined,
    host: flags.host || undefined,
  });
  let baseUrl = String(flags.url || process.env.AGENT_HUB_URL || config.baseUrl);
  while (baseUrl.endsWith('/')) baseUrl = baseUrl.slice(0, -1);
  return { config, baseUrl };
}

async function isHealthy(baseUrl) {
  try {
    const r = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(1200) });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

async function ensureRunning({ config, baseUrl }) {
  const h = await isHealthy(baseUrl);
  if (h) return h;
  ensureDataDir(config.dataDir);
  const u = new URL(baseUrl);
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

  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const check = await isHealthy(baseUrl);
    if (check) return check;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Failed to start Agent Hub at ${baseUrl}. Check ${config.logPath}`);
}

async function api(rt, method, endpoint, body = null, { autoStart = true } = {}) {
  if (autoStart) await ensureRunning(rt);
  const token = readExistingToken(rt.config);
  const res = await fetch(`${rt.baseUrl}${endpoint}`, {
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
// TOML-safe section upsert/remove helpers (used for Codex ~/.codex/config.toml)
// ---------------------------------------------------------------------------

function normalizeTomlHeader(header) {
  return String(header || '')
    .trim()
    .split('.')
    .map((seg) => seg.trim().replace(/^["']|["']$/g, ''))
    .join('.');
}

function findTomlSectionRange(lines, sectionName) {
  const target = normalizeTomlHeader(sectionName);
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*\[([^\[\]]+)\]\s*(?:#.*)?$/.exec(lines[i]);
    if (m && normalizeTomlHeader(m[1]) === target) {
      start = i;
      break;
    }
  }
  if (start === -1) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\s*\[/.test(lines[i])) {
      end = i;
      break;
    }
  }
  return { start, end };
}

export function upsertTomlSection(content, sectionName, bodyLines) {
  const raw = String(content || '');
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const cleanBody = Array.isArray(bodyLines) ? bodyLines.map((l) => String(l)) : [];
  const block = [`[${sectionName}]`, ...cleanBody];

  if (!raw.trim()) {
    return `${block.join(eol)}${eol}`;
  }

  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  // Strip single trailing empty element from final newline so line math stays clean
  if (lines.length && lines[lines.length - 1] === '') lines.pop();

  const range = findTomlSectionRange(lines, sectionName);
  let nextLines;
  if (range) {
    const before = lines.slice(0, range.start);
    const after = lines.slice(range.end);
    // Keep exactly one blank line before following section if there is one
    const sepAfter = after.length > 0 && after[0].trim() !== '' ? [''] : [];
    nextLines = [...before, ...block, ...sepAfter, ...after];
  } else {
    const trimmed = [...lines];
    while (trimmed.length && trimmed[trimmed.length - 1].trim() === '') trimmed.pop();
    nextLines = trimmed.length ? [...trimmed, '', ...block] : [...block];
  }

  while (nextLines.length && nextLines[nextLines.length - 1].trim() === '') nextLines.pop();
  return `${nextLines.join(eol)}${eol}`;
}

export function removeTomlSection(content, sectionName) {
  const raw = String(content || '');
  if (!raw.trim()) return { content: raw, removed: false };
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();

  const range = findTomlSectionRange(lines, sectionName);
  if (!range) return { content: raw, removed: false };

  const before = lines.slice(0, range.start);
  const after = lines.slice(range.end);
  while (before.length && before[before.length - 1].trim() === '') before.pop();
  while (after.length && after[0].trim() === '') after.shift();

  const nextLines = before.length && after.length ? [...before, '', ...after] : [...before, ...after];
  if (!nextLines.length) return { content: '', removed: true };
  return { content: `${nextLines.join(eol)}${eol}`, removed: true };
}

// ---------------------------------------------------------------------------
// Auto-Setup Wizard for 9 AI Apps (`agent-hub setup`)
// ---------------------------------------------------------------------------

const CLIENT_ALIASES = {
  claude: 'claude',
  'claude-code': 'claude',
  claudecode: 'claude',
  codex: 'codex',
  'codex-cli': 'codex',
  antigravity: 'antigravity',
  agy: 'antigravity',
  'gemini-cli': 'gemini-cli',
  gemini: 'gemini-cli',
  cursor: 'cursor',
  windsurf: 'windsurf',
  vscode: 'vscode',
  'vs-code': 'vscode',
  copilot: 'vscode',
  opencode: 'opencode',
  'claude-desktop': 'claude-desktop',
  desktop: 'claude-desktop',
};

export const SUPPORTED_SETUP_CLIENTS = [
  'claude',
  'codex',
  'antigravity',
  'gemini-cli',
  'cursor',
  'windsurf',
  'vscode',
  'opencode',
  'claude-desktop',
];

function backupFile(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const bakPath = `${filePath}.bak-${stamp}`;
  fs.copyFileSync(filePath, bakPath);
  return bakPath;
}

function readJsonObject(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '').trim();
  if (!raw) return {};
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Expected JSON object in ${filePath}`);
  }
  return parsed;
}

function claudeDesktopConfigPath(home, platform, appDataDir) {
  if (platform === 'win32') {
    const base = appDataDir || process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    return path.join(base, 'Claude', 'claude_desktop_config.json');
  }
  if (platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
  }
  return path.join(home, '.config', 'Claude', 'claude_desktop_config.json');
}

function buildClientDefinitions({ homeDir, cwd, platform, appDataDir }) {
  const desktopPath = claudeDesktopConfigPath(homeDir, platform, appDataDir);
  return [
    {
      id: 'claude',
      label: 'Claude Code',
      defaultAgent: 'claude',
      cliBin: 'claude',
      userPaths: () => [{ path: path.join(homeDir, '.claude.json'), format: 'json-mcpServers' }],
      projectPaths: () => [{ path: path.join(cwd, '.mcp.json'), format: 'json-mcpServers' }],
      detectPaths: () => [path.join(homeDir, '.claude.json'), path.join(homeDir, '.claude')],
    },
    {
      id: 'codex',
      label: 'Codex',
      defaultAgent: 'codex',
      cliBin: 'codex',
      userPaths: () => [{ path: path.join(homeDir, '.codex', 'config.toml'), format: 'toml-codex' }],
      projectPaths: () => [{ path: path.join(cwd, '.codex', 'config.toml'), format: 'toml-codex' }],
      detectPaths: () => [path.join(homeDir, '.codex', 'config.toml'), path.join(homeDir, '.codex')],
    },
    {
      id: 'antigravity',
      label: 'Antigravity',
      defaultAgent: 'gemini',
      cliBin: 'agy',
      userPaths: () => {
        const targets = [{ path: path.join(homeDir, '.gemini', 'config', 'mcp_config.json'), format: 'json-mcpServers' }];
        const legacy = path.join(homeDir, '.gemini', 'antigravity', 'mcp_config.json');
        if (fs.existsSync(legacy)) {
          targets.push({ path: legacy, format: 'json-mcpServers', legacy: true });
        }
        return targets;
      },
      projectPaths: () => [{ path: path.join(cwd, '.agents', 'mcp_config.json'), format: 'json-mcpServers' }],
      detectPaths: () => [
        path.join(homeDir, '.gemini', 'config', 'mcp_config.json'),
        path.join(homeDir, '.gemini', 'config'),
        path.join(homeDir, '.gemini', 'antigravity', 'mcp_config.json'),
        path.join(homeDir, '.gemini', 'antigravity'),
      ],
    },
    {
      id: 'gemini-cli',
      label: 'Gemini CLI',
      defaultAgent: 'gemini',
      cliBin: 'gemini',
      userPaths: () => [{ path: path.join(homeDir, '.gemini', 'settings.json'), format: 'json-mcpServers' }],
      projectPaths: () => [{ path: path.join(cwd, '.gemini', 'settings.json'), format: 'json-mcpServers' }],
      detectPaths: () => [path.join(homeDir, '.gemini', 'settings.json'), path.join(homeDir, '.gemini')],
    },
    {
      id: 'cursor',
      label: 'Cursor',
      defaultAgent: 'cursor',
      cliBin: 'cursor',
      userPaths: () => [{ path: path.join(homeDir, '.cursor', 'mcp.json'), format: 'json-mcpServers' }],
      projectPaths: () => [{ path: path.join(cwd, '.cursor', 'mcp.json'), format: 'json-mcpServers' }],
      detectPaths: () => [path.join(homeDir, '.cursor', 'mcp.json'), path.join(homeDir, '.cursor')],
    },
    {
      id: 'windsurf',
      label: 'Windsurf',
      defaultAgent: 'windsurf',
      cliBin: 'windsurf',
      userPaths: () => [{ path: path.join(homeDir, '.codeium', 'windsurf', 'mcp_config.json'), format: 'json-mcpServers' }],
      projectPaths: () => [{ path: path.join(cwd, '.codeium', 'windsurf', 'mcp_config.json'), format: 'json-mcpServers' }],
      detectPaths: () => [
        path.join(homeDir, '.codeium', 'windsurf', 'mcp_config.json'),
        path.join(homeDir, '.codeium', 'windsurf'),
      ],
    },
    {
      id: 'vscode',
      label: 'VS Code / Copilot',
      defaultAgent: 'vscode',
      cliBin: 'code',
      userPaths: () => [{ path: path.join(homeDir, '.copilot', 'mcp-config.json'), format: 'json-mcpServers' }],
      projectPaths: () => [{ path: path.join(cwd, '.vscode', 'mcp.json'), format: 'json-vscode-servers' }],
      detectPaths: () => [path.join(homeDir, '.copilot', 'mcp-config.json'), path.join(homeDir, '.copilot')],
    },
    {
      id: 'opencode',
      label: 'OpenCode',
      defaultAgent: 'opencode',
      cliBin: 'opencode',
      userPaths: () => [{ path: path.join(homeDir, '.config', 'opencode', 'opencode.json'), format: 'json-opencode' }],
      projectPaths: () => [{ path: path.join(cwd, 'opencode.json'), format: 'json-opencode' }],
      detectPaths: () => [
        path.join(homeDir, '.config', 'opencode', 'opencode.json'),
        path.join(homeDir, '.config', 'opencode'),
      ],
    },
    {
      id: 'claude-desktop',
      label: 'Claude Desktop',
      defaultAgent: 'claude',
      cliBin: null,
      userPaths: () => [{ path: desktopPath, format: 'json-mcpServers' }],
      projectPaths: () => [],
      detectPaths: () => [desktopPath, path.dirname(desktopPath)],
    },
  ];
}

function buildStdioArgs({ stdioPath, agentName, dataDir, url }) {
  const args = ['--no-warnings', stdioPath, '--agent', agentName];
  if (dataDir) args.push('--data-dir', dataDir);
  if (url) args.push('--url', url);
  return args;
}

function computeClientMutation({ targetPath, format, nodePath, stdioArgs, uninstall }) {
  const exists = fs.existsSync(targetPath);

  if (format === 'toml-codex') {
    const current = exists ? fs.readFileSync(targetPath, 'utf8') : '';
    if (uninstall) {
      if (!exists) return { changed: false, exists, nextContent: current, preview: '(file not found)' };
      const { content: nextContent, removed } = removeTomlSection(current, 'mcp_servers.agent-hub');
      return {
        changed: removed,
        exists,
        nextContent,
        preview: removed ? '- remove [mcp_servers.agent-hub]' : '(not configured)',
      };
    }
    const bodyLines = [
      `command = ${JSON.stringify(nodePath)}`,
      `args = [${stdioArgs.map((a) => JSON.stringify(a)).join(', ')}]`,
    ];
    const nextContent = upsertTomlSection(current, 'mcp_servers.agent-hub', bodyLines);
    const changed = nextContent !== current;
    return {
      changed,
      exists,
      nextContent,
      preview: `[mcp_servers.agent-hub]\n${bodyLines.join('\n')}`,
    };
  }

  // JSON-based formats
  const currentRaw = exists ? fs.readFileSync(targetPath, 'utf8') : '';
  const data = readJsonObject(targetPath);
  const containerKey =
    format === 'json-vscode-servers' ? 'servers' : format === 'json-opencode' ? 'mcp' : 'mcpServers';

  if (uninstall) {
    if (!exists || !data[containerKey] || !Object.prototype.hasOwnProperty.call(data[containerKey], 'agent-hub')) {
      return { changed: false, exists, nextContent: currentRaw, preview: '(not configured)' };
    }
    delete data[containerKey]['agent-hub'];
    const nextContent = `${JSON.stringify(data, null, 2)}\n`;
    return {
      changed: true,
      exists,
      nextContent,
      preview: `- remove ${containerKey}["agent-hub"]`,
    };
  }

  let entry;
  if (format === 'json-vscode-servers') {
    entry = { type: 'stdio', command: nodePath, args: stdioArgs };
  } else if (format === 'json-opencode') {
    entry = { type: 'local', command: [nodePath, ...stdioArgs] };
  } else {
    entry = { command: nodePath, args: stdioArgs };
  }

  if (!data[containerKey] || typeof data[containerKey] !== 'object' || Array.isArray(data[containerKey])) {
    data[containerKey] = {};
  }
  const existingEntry = data[containerKey]['agent-hub'];
  const alreadyMatches = existingEntry && JSON.stringify(existingEntry) === JSON.stringify(entry);
  data[containerKey]['agent-hub'] = entry;
  const nextContent = `${JSON.stringify(data, null, 2)}\n`;
  return {
    changed: !exists || !alreadyMatches,
    exists,
    nextContent,
    preview: JSON.stringify({ [containerKey]: { 'agent-hub': entry } }, null, 2),
  };
}

export function setupClients(options = {}) {
  const homeDir = options.homeDir || os.homedir();
  const cwd = options.cwd || process.cwd();
  const platform = options.platform || process.platform;
  const appDataDir = options.appDataDir;
  const scope = options.scope === 'project' ? 'project' : 'user';
  const dryRun = Boolean(options.dryRun);
  const uninstall = Boolean(options.uninstall);
  const selectAll = Boolean(options.all);
  const explicitAgent = options.agent ? String(options.agent).trim() : '';
  const config = options.config || loadConfig();
  const nodePath = options.nodePath || process.execPath;
  const stdioPath = options.stdioPath || path.join(config.rootDir, 'mcp-stdio.mjs');
  const detectCli = options.detectCli !== undefined ? Boolean(options.detectCli) : !options.homeDir;

  const defs = buildClientDefinitions({ homeDir, cwd, platform, appDataDir });
  let selectedIds = null;

  if (options.clients && String(options.clients).trim() && String(options.clients).trim().toLowerCase() !== 'all') {
    selectedIds = new Set();
    const rawList = Array.isArray(options.clients)
      ? options.clients
      : String(options.clients)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
    for (const item of rawList) {
      const key = CLIENT_ALIASES[item.toLowerCase()];
      if (!key) {
        throw new Error(
          `Unknown client "${item}". Supported: ${SUPPORTED_SETUP_CLIENTS.join(', ')}`,
        );
      }
      selectedIds.add(key);
    }
  }

  const results = [];
  for (const def of defs) {
    const targets = scope === 'project' ? def.projectPaths() : def.userPaths();

    if (selectedIds) {
      if (!selectedIds.has(def.id)) continue;
      if (targets.length === 0) {
        results.push({
          client: def.id,
          label: def.label,
          agent: explicitAgent || def.defaultAgent,
          path: null,
          format: null,
          status: 'skipped',
          reason: `${def.label} only supports --scope user`,
          backup: null,
          preview: '',
        });
        continue;
      }
    } else if (!selectAll) {
      if (targets.length === 0) continue;
      const detectedByFile = def.detectPaths().some((p) => fs.existsSync(p));
      const detectedByProject = scope === 'project' && targets.some((t) => fs.existsSync(t.path) || fs.existsSync(path.dirname(t.path)));
      const detectedByBin = detectCli && def.cliBin ? Boolean(resolveCommand(def.cliBin)) : false;
      if (!detectedByFile && !detectedByProject && !detectedByBin) continue;
    } else if (targets.length === 0) {
      continue;
    }

    const agentName = explicitAgent || def.defaultAgent;
    const stdioArgs = buildStdioArgs({
      stdioPath,
      agentName,
      dataDir: options.explicitDataDir || '',
      url: options.explicitUrl || '',
    });

    for (const t of targets) {
      try {
        const mut = computeClientMutation({
          targetPath: t.path,
          format: t.format,
          nodePath,
          stdioArgs,
          uninstall,
        });

        let status;
        let backup = null;
        if (!mut.changed) {
          status = 'unchanged';
        } else if (dryRun) {
          status = uninstall ? 'would_remove' : mut.exists ? 'would_update' : 'would_create';
        } else {
          fs.mkdirSync(path.dirname(t.path), { recursive: true });
          if (mut.exists) backup = backupFile(t.path);
          fs.writeFileSync(t.path, mut.nextContent, 'utf8');
          status = uninstall ? 'removed' : mut.exists ? 'updated' : 'created';
        }

        results.push({
          client: def.id,
          label: t.legacy ? `${def.label} (legacy)` : def.label,
          agent: agentName,
          path: t.path,
          format: t.format,
          status,
          backup,
          preview: mut.preview,
        });
      } catch (err) {
        results.push({
          client: def.id,
          label: def.label,
          agent: agentName,
          path: t.path,
          format: t.format,
          status: 'error',
          error: err.message,
          backup: null,
          preview: '',
        });
      }
    }
  }

  return {
    ok: results.every((r) => r.status !== 'error'),
    action: uninstall ? 'uninstall' : 'install',
    scope,
    dry_run: dryRun,
    results,
  };
}

// ---------------------------------------------------------------------------
// Universal Multi-Agent Rules Generator (`agent-hub init-rules`)
// ---------------------------------------------------------------------------

const RULES_START_MARKER = '<!-- agent-hub:rules:start -->';
const RULES_END_MARKER = '<!-- agent-hub:rules:end -->';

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

  if (!fs.existsSync(dest)) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, `# Agent Coordination Rules\n\n${block}\n`, 'utf8');
    return { status: 'created', path: dest };
  }

  const existing = fs.readFileSync(dest, 'utf8');
  const startIdx = existing.indexOf(RULES_START_MARKER);
  const endIdx = existing.indexOf(RULES_END_MARKER);

  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    if (!force) {
      return { status: 'unchanged', path: dest, reason: 'Agent Hub rules block already present (pass --force to update)' };
    }
    const updated = `${existing.slice(0, startIdx)}${block}${existing.slice(endIdx + RULES_END_MARKER.length)}`;
    fs.writeFileSync(dest, updated, 'utf8');
    return { status: 'updated', path: dest };
  }

  const trimmed = existing.replace(/\s+$/, '');
  const updated = trimmed ? `${trimmed}\n\n${block}\n` : `${block}\n`;
  fs.writeFileSync(dest, updated, 'utf8');
  return { status: 'appended', path: dest };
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
  if (fs.existsSync(dotGit)) {
    const stat = fs.statSync(dotGit);
    if (stat.isDirectory()) return path.join(dotGit, 'hooks');
    if (stat.isFile()) {
      const content = fs.readFileSync(dotGit, 'utf8');
      const m = /^gitdir:\s*(.+)$/im.exec(content);
      if (m) {
        const gitDir = path.resolve(cwd, m[1].trim());
        // Worktrees share hooks in commondir when present
        const commonDirFile = path.join(gitDir, 'commondir');
        if (fs.existsSync(commonDirFile)) {
          const commonRel = fs.readFileSync(commonDirFile, 'utf8').trim();
          return path.join(path.resolve(gitDir, commonRel), 'hooks');
        }
        return path.join(gitDir, 'hooks');
      }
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
    if (!fs.existsSync(hookPath)) {
      return { ok: true, status: 'unchanged', path: hookPath, reason: 'No pre-commit hook found' };
    }
    const existing = fs.readFileSync(hookPath, 'utf8');
    if (!existing.includes(GIT_GUARD_MARKER)) {
      throw new Error(`Refusing to remove non-Agent-Hub pre-commit hook at ${hookPath}`);
    }
    fs.unlinkSync(hookPath);
    return { ok: true, status: 'removed', path: hookPath };
  }

  let backup = null;
  if (fs.existsSync(hookPath)) {
    const existing = fs.readFileSync(hookPath, 'utf8');
    if (!existing.includes(GIT_GUARD_MARKER)) {
      if (!force) {
        throw new Error(
          `Existing pre-commit hook found at ${hookPath}. Pass --force to back it up and install Agent Hub git guard.`,
        );
      }
      backup = backupFile(hookPath);
    }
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

function usage(baseUrl) {
  console.log(`Agent Hub CLI v${VERSION} (${baseUrl})

Lifecycle & Setup:
  start [--preset general|security|minimal] [--port <n>] [--data-dir <dir>]
  stop                                      Stop running daemon via PID file
  status                                    Show server health, PID, and preset
  url                                       Print one-click authenticated browser URL
  demo [--no-open] [--port <n>] [--static]  Launch disposable zero-setup v2.0 interactive demo
  setup [--dry-run] [--client <csv>] [--scope user|project] [--agent <name>] [--all] [--uninstall]
                                            Auto-detect & configure MCP across 9 AI apps (safe .bak backups)
  init [--preset general|security] [--force] Create a starter gitignored hub.config.json
  init-rules [--file AGENTS.md|GEMINI.md|CLAUDE.md] [--force]
                                            Write universal multi-agent coordination rules block
  install-git-guard [--force] [--uninstall] Install pre-commit hook blocking exclusive lease collisions
  doctor                                    Verify Node version, SQLite FTS5, config & health
  mcp-config [--agent <name>]               Print ready-to-paste MCP configs for all 9 AI apps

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
  export [--format md|json|replay] [--channel <ch>] [--out <file>]
  backup [--out <dir>] [--include-token] [--json]  Online SQLite VACUUM INTO snapshot + integrity check
  sync                                      Trigger immediate optional file-bus inbox scan`);
}

function printMcpConfigs(config, agentName = 'claude') {
  const nodePath = process.execPath;
  const stdioPath = path.join(config.rootDir, 'mcp-stdio.mjs');
  const standardJson = JSON.stringify(
    {
      mcpServers: {
        'agent-hub': {
          command: nodePath,
          args: ['--no-warnings', stdioPath, '--agent', agentName],
        },
      },
    },
    null,
    2,
  );
  const vscodeProjectJson = JSON.stringify(
    {
      servers: {
        'agent-hub': {
          type: 'stdio',
          command: nodePath,
          args: ['--no-warnings', stdioPath, '--agent', agentName],
        },
      },
    },
    null,
    2,
  );
  const openCodeJson = JSON.stringify(
    {
      mcp: {
        'agent-hub': {
          type: 'local',
          command: [nodePath, '--no-warnings', stdioPath, '--agent', agentName],
        },
      },
    },
    null,
    2,
  );

  console.log(`=== Agent Hub v${VERSION} MCP Config Snippets (agent: "${agentName}") ===`);
  console.log(`Tip: Run \`agent-hub setup --dry-run\` to auto-detect & configure installed apps safely.\n`);

  console.log(`# 1. Claude Code (~/.claude.json or project .mcp.json)`);
  console.log(`#    CLI: claude mcp add agent-hub -- "${nodePath}" --no-warnings "${stdioPath}" --agent ${agentName}`);
  console.log(`# 2. Antigravity (global ~/.gemini/config/mcp_config.json, legacy ~/.gemini/antigravity/mcp_config.json, workspace .agents/mcp_config.json)`);
  console.log(`# 3. Gemini CLI (global ~/.gemini/settings.json, project .gemini/settings.json)`);
  console.log(`#    Extension: gemini extensions install https://github.com/ichikuruma22-star/agent-hub`);
  console.log(`# 4. Cursor (~/.cursor/mcp.json or .cursor/mcp.json)`);
  console.log(`# 5. Windsurf (~/.codeium/windsurf/mcp_config.json)`);
  console.log(`# 6. VS Code / Copilot user (~/.copilot/mcp-config.json)`);
  console.log(`# 7. Claude Desktop (%APPDATA%\\Claude\\claude_desktop_config.json | ~/Library/Application Support/Claude/claude_desktop_config.json)`);
  console.log(standardJson);

  console.log(`\n# 8. Codex (~/.codex/config.toml):`);
  console.log(`[mcp_servers.agent-hub]`);
  console.log(`command = ${JSON.stringify(nodePath)}`);
  console.log(`args = ["--no-warnings", ${JSON.stringify(stdioPath)}, "--agent", ${JSON.stringify(agentName)}]`);

  console.log(`\n# 9a. VS Code project workspace (.vscode/mcp.json):`);
  console.log(vscodeProjectJson);

  console.log(`\n# 9b. OpenCode (~/.config/opencode/opencode.json):`);
  console.log(openCodeJson);

  console.log(`\n# Streamable HTTP MCP (supports 2026-07-28, 2025-11-25, 2025-06-18, 2025-03-26):`);
  console.log(`POST ${config.baseUrl}/mcp?agent=${encodeURIComponent(agentName)}`);
  console.log(`Header: Authorization: Bearer <contents of ${config.tokenPath}>`);
  console.log(`\n# A2A v1.0 Agent Card:`);
  console.log(`GET ${config.baseUrl}/.well-known/agent-card.json`);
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
    const report = setupClients({
      config: rt.config,
      dryRun: Boolean(flags['dry-run']),
      uninstall: Boolean(flags.uninstall),
      scope,
      clients: flags.client || flags.clients || '',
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
      console.log(`Tip: Pass --client ${SUPPORTED_SETUP_CLIENTS.slice(0, 4).join(',')} or --all`);
      return;
    }
    for (const r of report.results) {
      const tag = r.status.toUpperCase().padEnd(12);
      const loc = r.path || r.reason || '';
      console.log(`  [${tag}] ${r.label} (@${r.agent}) -> ${loc}`);
      if (r.backup) console.log(`                 backup: ${r.backup}`);
      if (r.error) console.log(`                 error:  ${r.error}`);
      if (report.dry_run && r.preview && r.status !== 'unchanged' && r.status !== 'skipped') {
        console.log(`                 ${r.preview.replace(/\n/g, '\n                 ')}`);
      }
    }
    if (!report.ok) process.exitCode = 1;
    return;
  }

  if (cmd === 'init-rules') {
    const targetFile = flags.file || pos[0] || 'AGENTS.md';
    const res = initRulesFile({
      dir: flags.dir ? path.resolve(flags.dir) : process.cwd(),
      file: targetFile,
      force: Boolean(flags.force),
    });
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
    printMcpConfigs(rt.config, flags.agent || pos[0] || 'claude');
    return;
  }

  if (cmd === 'start') {
    const h = await ensureRunning(rt);
    const token = readExistingToken(rt.config);
    console.log(`Agent Hub running at ${rt.baseUrl} (latest_seq=${h.latest_seq}, preset=${h.preset || rt.config.preset})`);
    console.log(`Open UI: ${rt.baseUrl}/?token=${token}`);
    return;
  }

  if (cmd === 'stop') {
    if (!fs.existsSync(rt.config.pidPath)) {
      console.log('No PID file found.');
      return;
    }
    const pid = Number(fs.readFileSync(rt.config.pidPath, 'utf8').trim());
    if (pid) {
      try {
        process.kill(pid);
        console.log(`Stopped Agent Hub (pid=${pid})`);
      } catch (e) {
        console.log(`Could not signal pid ${pid}: ${e.message}`);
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
        created_by: flags.from || process.env.AGENT_HUB_AGENT || rt.config.defaultHuman,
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
    const files = flags.file ? String(flags.file).split(',').map((s) => s.trim()).filter(Boolean) : [];
    const payload = {
      channel,
      from: flags.from || process.env.AGENT_HUB_AGENT || rt.config.defaultHuman,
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
    return;
  }

  if (cmd === 'propose') {
    const channel = pos[0] || 'work';
    let body = pos.slice(1).join(' ').trim();
    if (!body) body = await readStdinIfPiped();
    if (!body) throw new Error('propose requires <channel> <body...> (or stdin)');
    const from = flags.from || process.env.AGENT_HUB_AGENT || rt.config.defaultHuman;
    const to = flags.to
      ? String(flags.to).split(',').map((s) => s.trim()).filter(Boolean)
      : [rt.config.defaultHuman];
    const files = flags.file ? String(flags.file).split(',').map((s) => s.trim()).filter(Boolean) : [];
    const title = flags.subject || flags.title || 'Proposal for review';

    if (flags.wait) {
      await ensureRunning(rt);
      const token = readExistingToken(rt.config);
      const timeoutSec = Math.max(1, Math.min(Number(flags.timeout || 120), 300));
      const mcpRes = await fetch(`${rt.baseUrl}/mcp?agent=${encodeURIComponent(from)}`, {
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
    const agent = flags.agent || flags.from || process.env.AGENT_HUB_AGENT || rt.config.defaultHuman;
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
      agent: flags.agent || process.env.AGENT_HUB_AGENT || rt.config.defaultHuman,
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
      owner: flags.owner || process.env.AGENT_HUB_AGENT || rt.config.defaultHuman,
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

    const agent = flags.agent || process.env.AGENT_HUB_AGENT || rt.config.defaultHuman;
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
      owner: flags.owner || process.env.AGENT_HUB_AGENT || rt.config.defaultHuman,
      summary: flags.summary || flags['root-cause'] || '',
      references: flags.references || flags['prior-art'] || '',
      notes: flags.notes || '',
      tags: flags.tags ? String(flags.tags).split(',').map((s) => s.trim()).filter(Boolean) : [],
      files: flags.file ? String(flags.file).split(',').map((s) => s.trim()).filter(Boolean) : [],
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
      fs.writeFileSync(flags.out, outStr, 'utf8');
      console.log(`Exported (${format}) to ${flags.out}`);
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

function realpathSafe(p) {
  if (!p) return '';
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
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
