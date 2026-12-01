// The user's own MCP servers, as each agent CLI would load them: read from the CLIs' config files only,
// never by connecting. Used to keep managed agents away from other Agent Hub servers (a managed agent
// connected to another hub would show up there under that entry's handle) and by the harness report.
//
// Where each CLI reads its list (checked on this machine 2026-11-27):
//   Claude Code 2.1.x : <CLAUDE_CONFIG_DIR or home>/.claude.json  mcpServers (user scope)
//                       and projects["<folder>"].mcpServers (local scope); <folder>/.mcp.json (project scope)
//   Codex 0.172       : <CODEX_HOME or ~/.codex>/config.toml  [mcp_servers.<name>] tables
//   agy 1.5.18        : <home>/.gemini/antigravity/mcp_config.json (and .gemini/config/mcp_config.json);
//                       agy follows USERPROFILE/HOME for this, and has no flag or setting to drop a server.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function homeOf(env = process.env) {
  return env.USERPROFILE || env.HOME || os.homedir();
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Does this MCP entry point at an Agent Hub (any hub: the live one, this one, another copy)?
 * Yes when the entry is named like one, runs Agent Hub's mcp-stdio.mjs, or uses a hub port (1879x).
 * Paths that merely contain "agent-hub" (a work folder, say) do not count.
 */
export function isHubEntry(name, entry = {}) {
  if (/agent[-_ ]?hub/i.test(String(name || ''))) return true;
  const argv = [entry.command, ...(Array.isArray(entry.args) ? entry.args : [])].filter(Boolean).map(String);
  if (argv.some((a) => /(^|[\\/])mcp-stdio\.mjs$/i.test(a))) return true;
  const url = entry.url || entry.serverUrl || entry.httpUrl;
  if (url && /:\/\/[^/]*:1879\d(\/|$)/.test(String(url))) return true;
  return argv.some((a) => /^--url$/.test(a)) && argv.some((a) => /:\/\/[^/]*:1879\d(\/|$)/.test(a));
}

/** Short, secret-free description of an entry: transport plus program name or host. Never the args. */
export function describeEntry(entry = {}) {
  const url = entry.url || entry.serverUrl || entry.httpUrl;
  if (url) {
    try {
      return `${entry.type || 'http'} ${new URL(url).host}`;
    } catch {
      return entry.type || 'http';
    }
  }
  if (entry.command) return `stdio ${path.basename(String(entry.command))}`;
  return entry.type || 'unknown';
}

/** The folder and each parent: Claude keys local-scope servers by project folder. */
function folderChain(cwd) {
  const out = [];
  let dir = path.resolve(cwd);
  for (;;) {
    out.push(dir);
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return out;
}

export function claudeConfigFile(env = process.env) {
  return env.CLAUDE_CONFIG_DIR ? path.join(env.CLAUDE_CONFIG_DIR, '.claude.json') : path.join(homeOf(env), '.claude.json');
}

/** [{ name, scope: user|local|project, entry, enabled, hub }] for Claude Code started in `cwd`. */
export function readClaudeMcp(env = process.env, cwd = null) {
  const out = [];
  const add = (name, scope, entry) => out.push({ name, scope, entry, enabled: true, hub: isHubEntry(name, entry) });
  const j = readJson(claudeConfigFile(env));
  for (const [name, e] of Object.entries(j?.mcpServers || {})) add(name, 'user', e);
  if (cwd) {
    const keys = new Set(folderChain(cwd).map((d) => d.replace(/\\/g, '/').toLowerCase()));
    for (const [k, p] of Object.entries(j?.projects || {})) {
      if (!keys.has(k.replace(/\\/g, '/').toLowerCase())) continue;
      for (const [name, e] of Object.entries(p?.mcpServers || {})) add(name, 'local', e);
    }
    for (const dir of folderChain(cwd)) {
      const pj = readJson(path.join(dir, '.mcp.json'));
      for (const [name, e] of Object.entries(pj?.mcpServers || {})) add(name, 'project', e);
    }
  }
  return out;
}

export function codexConfigFile(env = process.env) {
  return path.join(env.CODEX_HOME || path.join(homeOf(env), '.codex'), 'config.toml');
}

function tomlValue(raw) {
  const v = String(raw).trim();
  if (v.startsWith("'")) return v.slice(1, v.indexOf("'", 1));
  if (v.startsWith('"')) {
    try {
      return JSON.parse(v.slice(0, v.lastIndexOf('"') + 1));
    } catch {
      return v.slice(1, -1);
    }
  }
  return v;
}

/** [{ name, scope: 'user', entry: {command,args,url}, enabled, hub, bare }] from Codex's config.toml. */
export function readCodexMcp(env = process.env) {
  let text = '';
  try {
    text = fs.readFileSync(codexConfigFile(env), 'utf8');
  } catch {
    return [];
  }
  const out = [];
  const header = /^\s*\[mcp_servers\.(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\]\s*$/gm;
  let m;
  while ((m = header.exec(text)) !== null) {
    const name = m[1] || m[2] || m[3];
    const rest = text.slice(header.lastIndex);
    const next = rest.search(/^\s*\[/m);
    const body = next >= 0 ? rest.slice(0, next) : rest;
    const entry = {};
    const cmd = body.match(/^\s*command\s*=\s*(.+)$/m);
    if (cmd) entry.command = tomlValue(cmd[1]);
    const url = body.match(/^\s*url\s*=\s*(.+)$/m);
    if (url) entry.url = tomlValue(url[1]);
    const args = body.match(/^\s*args\s*=\s*\[([\s\S]*?)\]/m);
    if (args) entry.args = [...args[1].matchAll(/'[^']*'|"(?:[^"\\]|\\.)*"/g)].map((a) => tomlValue(a[0]));
    const enabled = !/^\s*enabled\s*=\s*false\b/m.test(body);
    out.push({ name, scope: 'user', entry, enabled, hub: isHubEntry(name, entry), bare: /^[A-Za-z0-9_-]+$/.test(name) });
  }
  return out;
}

export function agyConfigFiles(env = process.env) {
  const g = path.join(homeOf(env), '.gemini');
  return [path.join(g, 'antigravity', 'mcp_config.json'), path.join(g, 'config', 'mcp_config.json')];
}

/** [{ name, scope: 'user', entry, enabled, hub }] from agy's mcp_config.json files (merged by name). */
export function readAgyMcp(env = process.env) {
  const byName = new Map();
  for (const f of agyConfigFiles(env)) {
    const j = readJson(f);
    for (const [name, e] of Object.entries(j?.mcpServers || {})) {
      if (!byName.has(name)) byName.set(name, { name, scope: 'user', entry: e, enabled: !e?.disabled, hub: isHubEntry(name, e) });
    }
  }
  return [...byName.values()];
}

/** Raw agy server map (for writing a filtered copy into a managed agent's own home). */
export function readAgyServerMap(env = process.env) {
  const merged = {};
  for (const f of agyConfigFiles(env).reverse()) Object.assign(merged, readJson(f)?.mcpServers || {});
  return merged;
}

export function readUserMcp(provider, env = process.env, cwd = null) {
  if (provider === 'claude') return readClaudeMcp(env, cwd);
  if (provider === 'codex') return readCodexMcp(env);
  if (provider === 'antigravity') return readAgyMcp(env);
  return [];
}

/**
 * Which of the user's MCP servers a managed agent gets. One decision used by the runner (which then
 * writes the files) and by scripts/harness-report.mjs (which only prints it).
 *   inherit false (default): none of them; this hub's server only (when hubTools).
 *   inherit true: all of them except Agent Hub entries.
 * Returns { loads, off, warnings, notes, error, claudeShadow[], codexDisable[], agyKeep{} }.
 */
export function planUserMcp(provider, { inherit = false, hubTools = true, env = process.env, cwd = null } = {}) {
  const plan = { provider, inherit: Boolean(inherit), loads: [], off: [], warnings: [], notes: [], error: null, claudeShadow: [], codexDisable: [], agyKeep: {} };
  if (provider === 'claude') {
    const taken = new Set(hubTools ? ['agent-hub'] : []);
    for (const u of readClaudeMcp(env, cwd)) {
      if (!inherit) plan.off.push(`${u.name} (${u.scope})`);
      else if (!u.hub) plan.loads.push(`${u.name} (${u.scope})`);
      else if (taken.has(u.name)) plan.off.push(`${u.name} (${u.scope}; replaced by this hub)`);
      else {
        taken.add(u.name);
        plan.claudeShadow.push(u.name);
        plan.off.push(`${u.name} (${u.scope}; Agent Hub entry, switched off)`);
      }
    }
    if (hubTools) plan.loads.unshift('agent-hub (this hub)');
    plan.notes.push(
      inherit
        ? 'claude.ai connectors and plugin MCP servers also load, as in the CLI; the agent card lists what actually connected'
        : '--strict-mcp-config: only the servers Agent Hub passes',
    );
  } else if (provider === 'codex') {
    const user = readCodexMcp(env).filter((u) => u.enabled);
    const drop = inherit ? user.filter((u) => u.hub) : user;
    const stuck = drop.filter((u) => !u.bare);
    const stuckHub = stuck.filter((u) => u.hub);
    if (stuckHub.length) {
      plan.error = `Codex MCP server ${stuckHub.map((u) => `"${u.name}"`).join(', ')} points at an Agent Hub and cannot be switched off for this agent (its name is not a bare TOML key). Rename it in ~/.codex/config.toml (letters, digits, - and _ only).`;
    } else if (stuck.length) {
      plan.warnings.push(`These Codex MCP servers cannot be switched off for this agent (name is not a bare TOML key) and will load: ${stuck.map((u) => u.name).join(', ')}`);
    }
    plan.codexDisable = drop.filter((u) => u.bare).map((u) => u.name);
    if (hubTools) plan.loads.push('agent_hub_runner (this hub)');
    for (const u of user) {
      if (plan.codexDisable.includes(u.name)) plan.off.push(u.hub ? `${u.name} (Agent Hub entry)` : u.name);
      else plan.loads.push(u.name);
    }
  } else if (provider === 'antigravity') {
    for (const [name, e] of Object.entries(readAgyServerMap(env))) {
      const hub = isHubEntry(name, e);
      if (inherit && !hub && !e?.disabled) {
        plan.agyKeep[name] = e;
        plan.loads.push(name);
      } else {
        plan.off.push(hub ? `${name} (Agent Hub entry)` : name);
      }
    }
    if (hubTools) plan.loads.unshift('agent-hub (this hub)');
    plan.notes.push('own home folder: this agent keeps its own agy history and knowledge, apart from the agy app');
  } else if (provider === 'openai-compat') {
    if (hubTools) {
      plan.loads.push('agent-hub (in-process MCP)');
      plan.notes.push('in-process Agent Hub MCP tool loop (zero HTTP hop, bound to this agent)');
    } else {
      plan.notes.push('chat-only mode (hub tools disabled)');
    }
  } else if (provider === 'codebuddy') {
    if (hubTools) {
      plan.loads.push('agent-hub (this hub)');
      plan.notes.push('--mcp-config passed directly to CodeBuddy CLI');
    }
  }
  return plan;
}
