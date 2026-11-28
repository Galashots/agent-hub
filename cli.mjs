#!/usr/bin/env node
/**
 * Agent Hub CLI — zero-dependency command-line interface for managing the local hub
 * and messaging across connected AI apps (Claude Code, Codex, Antigravity, Cursor, etc.).
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { VERSION, ensureDataDir, loadConfig, readExistingToken } from './src/config.mjs';
import { resolveCommand } from './src/runners/env.mjs';
import { PROVIDERS } from './src/runners/schema.mjs';
import { checkDiskHealth, formatBytesGiB } from './src/runners/workspace.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_SCRIPT = path.join(__dirname, 'src', 'server.mjs');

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

async function api(rt, method, endpoint, body = null) {
  await ensureRunning(rt);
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

function usage(baseUrl) {
  console.log(`Agent Hub CLI v${VERSION} (${baseUrl})

Lifecycle & Setup:
  start [--preset general|security|minimal] [--port <n>] [--data-dir <dir>]
  stop                                      Stop running daemon via PID file
  status                                    Show server health, PID, and preset
  url                                       Print one-click authenticated browser URL
  init [--preset general|security] [--force] Create a starter gitignored hub.config.json
  doctor                                    Verify Node version, SQLite FTS5, config & health
  mcp-config [--agent <name>]               Print ready-to-paste MCP configs for popular AI apps

Messaging & Threads:
  overview [--agent <id>] [--json]          Snapshot of agents, channels, claims, recent chat
  channels [--create <name> --topic <txt>]  List or create channels
  post <channel> [body...]                  Post a message (reads stdin if body omitted)
       --from <agent> --to <a,b> --subject <text> --reply-to <seq>
       --kind <chat|handoff|status|alert|decision> --file <p1,p2> --no-wake
  read [channel] [--since <seq>] [--before <seq>] [--mentions <agent>] [--sender <id>]
       [--query <fts>] [--pinned] [--limit <n>] [--json]
  thread <seq> [--json]                     Read a complete thread
  pin <seq> [--unpin]                       Pin or unpin a message
  react <seq> <reaction> [--agent <id>]     Toggle a reaction (ack, approved, done, blocked)
  wait <agent> [--since <seq>] [--channel <ch>] [--all] [--timeout <sec>]

Claims & Shared Ledger:
  claim <target> --owner <agent> [--project <p>] [--key <scope_key>] [--summary <text>] [--ttl <min>] [--force]
  release <scope_key> [--status <done|released|blocked>] [--notes <text>]
  claims [--status <active|all>] [--project <p>] [--owner <agent>]
  finding <project> <title> [--kind <note|decision|bug|finding>] [--id <ext_id>]
          [--severity <critical|high|medium|low|info>] [--status <status>] [--owner <agent>]
          [--summary <text>] [--references <text>] [--tags <a,b>] [--notes <text>]
  findings [--project <p>] [--kind <k>] [--status <s>] [--query <fts>]
  register <agent> [--name <display>] [--model <m>] [--client <app>] [--role <r>] [--status <s>] [--focus <f>]
  export [--format md|json] [--channel <ch>] [--out <file>]
  backup [--out <dir>] [--include-token] [--json]  Online SQLite VACUUM INTO snapshot + integrity check
  sync                                      Trigger immediate optional file-bus inbox scan`);
}

function printMcpConfigs(config, agentName = 'claude') {
  const nodePath = process.execPath;
  const stdioPath = path.join(config.rootDir, 'mcp-stdio.mjs');
  const escapedNode = nodePath.replace(/\\/g, '\\\\');
  const escapedStdio = stdioPath.replace(/\\/g, '\\\\');

  console.log(`=== MCP Config Snippets (agent: "${agentName}") ===\n`);
  console.log(`# Claude Code (~/.claude.json -> mcpServers) / Cursor (.cursor/mcp.json) / Antigravity (mcp_config.json):`);
  console.log(
    JSON.stringify(
      {
        'agent-hub': {
          command: nodePath,
          args: ['--no-warnings', stdioPath, '--agent', agentName],
        },
      },
      null,
      2,
    ),
  );
  console.log(`\n# Codex (~/.codex/config.toml):`);
  console.log(`[mcp_servers.agent-hub]
command = "${escapedNode}"
args = ["--no-warnings", "${escapedStdio}", "--agent", "${agentName}"]`);
  console.log(`\n# Streamable HTTP MCP endpoint:`);
  console.log(`POST ${config.baseUrl}/mcp?agent=${encodeURIComponent(agentName)}`);
  console.log(`Header: Authorization: Bearer <contents of ${config.tokenPath}>`);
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

  // Managed agents: which AI CLIs Agent Hub can run itself (open Agents in the Web UI to add one).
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
    const { data } = await api(rt, 'POST', '/api/messages', {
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
    });
    if (asJson) return console.log(JSON.stringify(data, null, 2));
    const m = data.message;
    const woke = (data.bus_delivered || []).map((d) => `@${d.agent}`).join(', ');
    console.log(`Posted #${m.seq} to #${m.channel} as @${m.sender}${woke ? ` (bus wake -> ${woke})` : ''}`);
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
      console.log(`#${m.seq} ${m.created_at} [#${m.channel}] @${m.sender}${mList}${pinTag}${m.subject ? ` | ${m.subject}` : ''}`);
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
    const { data } = await api(rt, 'POST', '/api/claims', {
      scope_key: flags.key || undefined,
      project: flags.project || flags.contest || '',
      target,
      owner: flags.owner || process.env.AGENT_HUB_AGENT || rt.config.defaultHuman,
      summary: flags.summary || '',
      notes: flags.notes || '',
      ttl_minutes: flags.ttl ? Number(flags.ttl) : null,
      force: Boolean(flags.force),
    });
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
      console.log(`[${c.status}] ${c.scope_key} (@${c.owner}) — ${c.summary || c.target}`);
    }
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
      console.log(`Exported to ${flags.out}`);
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

const thisFile = path.resolve(fileURLToPath(import.meta.url));
const invokedFile = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedFile && thisFile === invokedFile) {
  main().catch((err) => {
    console.error(`agent-hub: ${err.message}`);
    process.exit(1);
  });
}
