#!/usr/bin/env node
// Harness report: for each agent CLI on this machine,
//   1. the MCP servers its native app loads (from its config files),
//   2. what a managed agent of that provider loads: by default, and with "Use my own MCP servers" on,
//   3. for managed agents on a running hub: what each one actually got, next to its native app's list.
// It reads config files and the hub's read-only API. It never starts or connects to an MCP server, and it
// prints server names and hosts only, never args or env (they can hold tokens).
//
// Usage: node scripts/harness-report.mjs [--hub http://127.0.0.1:18791] [--data-dir <hub data dir>] [--cwd <folder>] [--json]
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveCommand } from '../src/runners/env.mjs';
import { claudeConfigFile, codexConfigFile, agyConfigFiles, describeEntry, homeOf, planUserMcp, readUserMcp } from '../src/runners/user-mcp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, dflt) => {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
};
const hubUrl = arg('--hub', 'http://127.0.0.1:18791').replace(/\/+$/, '');
const dataDir = arg('--data-dir', path.join(ROOT, 'data', 'live-copy'));
const cwd = path.resolve(arg('--cwd', process.cwd()));
const asJson = process.argv.includes('--json');
const env = process.env;

const PROVIDERS = [
  { id: 'claude', label: 'Claude Code CLI', bin: 'claude', files: () => [claudeConfigFile(env), path.join(cwd, '.mcp.json')] },
  { id: 'codex', label: 'Codex CLI', bin: 'codex', files: () => [codexConfigFile(env)] },
  { id: 'antigravity', label: 'Antigravity CLI (agy)', bin: 'agy', files: () => agyConfigFiles(env) },
];

function version(bin) {
  const cmd = resolveCommand(bin, { env });
  if (!cmd) return null;
  const r = spawnSync(cmd.file, [...cmd.prefixArgs, '--version'], { encoding: 'utf8', timeout: 20000, windowsHide: true });
  return String(r.stdout || r.stderr || '').trim().split(/\r?\n/)[0] || 'installed';
}

function claudePlugins() {
  const base = env.CLAUDE_CONFIG_DIR || path.join(homeOf(env), '.claude');
  try {
    const s = JSON.parse(fs.readFileSync(path.join(base, 'settings.json'), 'utf8'));
    return Object.entries(s.enabledPlugins || {}).filter(([, on]) => on).map(([id]) => id);
  } catch {
    return [];
  }
}

const plain = (s) => String(s).replace(/ \(.*\)$/, '');

async function managedAgents() {
  let token = env.AGENT_HUB_TOKEN || '';
  try {
    token ||= fs.readFileSync(path.join(dataDir, 'secret.token'), 'utf8').trim();
  } catch {}
  if (!token) return { error: `no token (looked in ${path.join(dataDir, 'secret.token')})` };
  try {
    const res = await fetch(`${hubUrl}/api/runner/agents`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000) });
    if (!res.ok) return { error: `${hubUrl} answered ${res.status}` };
    return { agents: (await res.json()).agents || [] };
  } catch (e) {
    return { error: `${hubUrl} not reachable (${e.cause?.code || e.message})` };
  }
}

const report = { generated: new Date().toISOString(), cwd, providers: [], managed: null };
for (const p of PROVIDERS) {
  const native = readUserMcp(p.id, env, cwd).map((u) => ({ name: u.name, scope: u.scope, transport: describeEntry(u.entry), enabled: u.enabled, agentHub: u.hub }));
  const managedDefault = planUserMcp(p.id, { inherit: false, hubTools: true, env, cwd });
  const managedInherit = planUserMcp(p.id, { inherit: true, hubTools: true, env, cwd });
  const strip = ({ loads, off, warnings, error }) => ({ loads, off, warnings, error });
  report.providers.push({
    id: p.id,
    label: p.label,
    version: version(p.bin),
    configFiles: p.files().filter((f) => fs.existsSync(f)),
    native,
    plugins: p.id === 'claude' ? claudePlugins() : undefined,
    managedDefault: strip(managedDefault),
    managedInherit: strip(managedInherit),
  });
}

const m = await managedAgents();
if (m.error) report.managed = { hub: hubUrl, error: m.error };
else {
  report.managed = { hub: hubUrl, agents: [] };
  for (const a of m.agents) {
    const c = a.config;
    const st = a.state || {};
    const nativeNames = readUserMcp(c.provider, { ...env, ...(c.env || {}) }, c.cwd || cwd).filter((u) => u.enabled && !u.hub).map((u) => u.name);
    const h = st.harness;
    let loaded;
    let source;
    if (h && Array.isArray(h.mcpServers)) {
      loaded = h.mcpServers.filter((s) => s.status === 'connected').map((s) => s.name);
      source = `reported by the CLI at ${h.at}`;
    } else if (st.mcp) {
      loaded = st.mcp.loads.map(plain);
      source = 'planned at session start (the CLI does not report its MCP servers)';
    } else {
      loaded = null;
      source = 'not run yet: mention it once, then run this again';
    }
    const ours = new Set(['agent-hub', 'agent_hub_runner']);
    const shadowed = new Set((st.mcp?.off || []).filter((o) => /switched off/.test(o)).map(plain));
    const got = loaded ? loaded.filter((n) => !ours.has(n) && !shadowed.has(n)) : null;
    const toolsByServer = {};
    for (const t of h?.tools || []) {
      const mm = /^mcp__(.+?)__/.exec(t);
      const key = mm ? mm[1] : '(built-in)';
      toolsByServer[key] = (toolsByServer[key] || 0) + 1;
    }
    report.managed.agents.push({
      id: c.id,
      provider: c.provider,
      inheritUserMcp: Boolean(c.inheritUserMcp),
      hubTools: Boolean(c.hubTools),
      cwd: c.cwd || '',
      source,
      loaded,
      missingVsNative: got ? nativeNames.filter((n) => !got.includes(n)) : null,
      extraVsNative: got ? got.filter((n) => !nativeNames.includes(n)) : null,
      switchedOff: st.mcp?.off || [],
      toolsByServer: h ? toolsByServer : undefined,
      skills: h ? (h.skills || []).length : undefined,
      plugins: h ? h.plugins : undefined,
      cliVersion: h?.version,
    });
  }
}

if (asJson) {
  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}

const out = [];
out.push(`Agent Hub harness report  ${report.generated}`);
out.push(`Folder used for Claude's project/local servers: ${cwd}`);
for (const p of report.providers) {
  out.push('', `== ${p.label}: ${p.version || 'not installed'}`);
  out.push(`   config: ${p.configFiles.join(', ') || '(none found)'}`);
  if (!p.native.length) out.push('   native MCP servers: none');
  else {
    out.push('   native MCP servers (what the app itself loads):');
    for (const s of p.native) out.push(`     ${s.enabled ? ' ' : 'x'} ${s.name.padEnd(22)} ${s.scope.padEnd(8)} ${s.transport.padEnd(32)} ${s.agentHub ? '<- Agent Hub entry' : ''}`);
  }
  if (p.plugins) out.push(`   enabled plugins: ${p.plugins.join(', ') || 'none'} (their MCP servers, if any, load in the CLI too)`);
  if (p.id === 'claude') out.push('   not in any file: claude.ai connectors (they load in the CLI when signed in with a claude.ai account) and the Desktop app\'s own tools (browser pane, terminal, sessions)');
  for (const [label, plan] of [['managed agent, default      ', p.managedDefault], ['managed agent, own servers on', p.managedInherit]]) {
    if (plan.error) out.push(`   ${label}: REFUSES TO START: ${plan.error}`);
    else out.push(`   ${label}: loads ${plan.loads.join(', ') || 'nothing'}; off: ${plan.off.join(', ') || 'none'}`);
    for (const w of plan.warnings) out.push(`     warning: ${w}`);
  }
}
out.push('', `== Managed agents on ${report.managed.hub}`);
if (report.managed.error) out.push(`   ${report.managed.error}`);
else if (!report.managed.agents.length) out.push('   none yet');
for (const a of report.managed.agents || []) {
  out.push(`   @${a.id} (${a.provider}, own servers ${a.inheritUserMcp ? 'on' : 'off'}, hub tools ${a.hubTools ? 'on' : 'off'})`);
  out.push(`     MCP servers: ${a.loaded ? a.loaded.join(', ') || 'none' : '-'}  [${a.source}]`);
  if (a.missingVsNative) out.push(`     native app has, this agent lacks: ${a.missingVsNative.join(', ') || 'nothing'}`);
  if (a.extraVsNative?.length) out.push(`     this agent has, native config lacks: ${a.extraVsNative.join(', ')}`);
  if (a.switchedOff.length) out.push(`     switched off: ${a.switchedOff.join(', ')}`);
  if (a.toolsByServer) out.push(`     tools: ${Object.entries(a.toolsByServer).map(([k, v]) => `${k} ${v}`).join(', ')}; skills ${a.skills}; plugins ${(a.plugins || []).join(', ') || 'none'}; CLI ${a.cliVersion || '?'}`);
}
console.log(out.join('\n'));
