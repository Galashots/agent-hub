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
 * Yes when the entry is named like one, runs Agent Hub's mcp-stdio.mjs, or uses a hub port (1879x or hubPort).
 * Paths that merely contain "agent-hub" (a work folder, say) do not count.
 */
export function isHubEntry(name, entry = {}, { hubPort = null } = {}) {
  if (/agent[-_ ]?hub/i.test(String(name || ''))) return true;
  const cmdArr = Array.isArray(entry.command) ? entry.command : [entry.command];
  const argv = [...cmdArr, ...(Array.isArray(entry.args) ? entry.args : [])].filter(Boolean).map(String);
  if (argv.some((a) => /(^|[\\/])mcp-stdio\.mjs$/i.test(a))) return true;
  const url = entry.url || entry.serverUrl || entry.httpUrl;
  const portRe = hubPort && Number(hubPort) > 0 ? new RegExp(`://[^/]*:(?:1879\\d|${Number(hubPort)})(/|$)`) : /:\/\/[^/]*:1879\d(\/|$)/;
  if (url && portRe.test(String(url))) return true;
  return argv.some((a) => /^--url$/.test(a)) && argv.some((a) => portRe.test(a));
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
  const cmd = Array.isArray(entry.command) ? entry.command[0] : entry.command;
  if (cmd) return `stdio ${path.basename(String(cmd))}`;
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
export function readClaudeMcp(env = process.env, cwd = null, opts = {}) {
  const out = [];
  const add = (name, scope, entry) => out.push({ name, scope, entry, enabled: true, hub: isHubEntry(name, entry, opts) });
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

function stripTomlComment(line) {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inDouble) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inDouble = false;
    } else if (inSingle) {
      if (ch === "'") inSingle = false;
    } else if (ch === '"') {
      inDouble = true;
    } else if (ch === "'") {
      inSingle = true;
    } else if (ch === '#') {
      return line.slice(0, i);
    }
  }
  return line;
}

function tomlValue(raw) {
  const v = stripTomlComment(String(raw)).trim();
  if (v.startsWith("'")) {
    const end = v.indexOf("'", 1);
    return end > 0 ? v.slice(1, end) : v.slice(1);
  }
  if (v.startsWith('"')) {
    try {
      return JSON.parse(v.slice(0, v.lastIndexOf('"') + 1));
    } catch {
      return v.slice(1, -1);
    }
  }
  return v;
}

function parseCodexToml(text, scope = 'user', opts = {}) {
  const out = [];
  const header = /^\s*\[mcp_servers\.(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\](?:\s*(?:#.*)?)?$/gm;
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
    const enabledLine = body.match(/^\s*enabled\s*=\s*(.+)$/m);
    const enabled = !(enabledLine && /^false\b/i.test(stripTomlComment(enabledLine[1]).trim()));
    out.push({ name, scope, entry, enabled, hub: isHubEntry(name, entry, opts), bare: /^[A-Za-z0-9_-]+$/.test(name) });
  }
  return out;
}

/** [{ name, scope: 'user'|'project', entry: {command,args,url}, enabled, hub, bare }] from Codex's config.toml. */
export function readCodexMcp(env = process.env, cwd = null, opts = {}) {
  const byName = new Map();
  const ingest = (file, scope) => {
    try {
      const text = fs.readFileSync(file, 'utf8');
      for (const item of parseCodexToml(text, scope, opts)) {
        byName.set(item.name, item);
      }
    } catch {
      /* missing file */
    }
  };
  ingest(codexConfigFile(env), 'user');
  if (cwd) {
    ingest(path.join(path.resolve(cwd), '.codex', 'config.toml'), 'project');
  }
  return [...byName.values()];
}

export function agyConfigFiles(env = process.env) {
  const g = path.join(homeOf(env), '.gemini');
  // Modern `.gemini/config/mcp_config.json` takes precedence over legacy `.gemini/antigravity/mcp_config.json`.
  return [path.join(g, 'config', 'mcp_config.json'), path.join(g, 'antigravity', 'mcp_config.json')];
}

/** [{ name, scope: 'user'|'project', entry, enabled, hub }] from agy's mcp_config.json files (merged by name). */
export function readAgyMcp(env = process.env, cwd = null, opts = {}) {
  const byName = new Map();
  const files = [];
  if (cwd) files.push({ file: path.join(path.resolve(cwd), '.agents', 'mcp_config.json'), scope: 'project' });
  for (const f of agyConfigFiles(env)) files.push({ file: f, scope: 'user' });
  for (const { file, scope } of files) {
    const j = readJson(file);
    for (const [name, e] of Object.entries(j?.mcpServers || {})) {
      if (!byName.has(name)) byName.set(name, { name, scope, entry: e, enabled: !e?.disabled, hub: isHubEntry(name, e, opts) });
    }
  }
  return [...byName.values()];
}

/** Raw agy server map (for writing a filtered copy into a managed agent's own home). */
export function readAgyServerMap(env = process.env, cwd = null) {
  const merged = {};
  for (const f of [...agyConfigFiles(env)].reverse()) Object.assign(merged, readJson(f)?.mcpServers || {});
  if (cwd) Object.assign(merged, readJson(path.join(path.resolve(cwd), '.agents', 'mcp_config.json'))?.mcpServers || {});
  return merged;
}

export function openCodeConfigFiles(env = process.env, cwd = null) {
  const xdg = env.XDG_CONFIG_HOME || path.join(homeOf(env), '.config');
  const files = [{ file: path.join(xdg, 'opencode', 'opencode.json'), scope: 'user' }];
  if (cwd) files.push({ file: path.join(path.resolve(cwd), 'opencode.json'), scope: 'project' });
  return files;
}

/** [{ name, scope, entry, enabled, hub }] from OpenCode's opencode.json (`mcp` or `mcpServers`). */
export function readOpenCodeMcp(env = process.env, cwd = null, opts = {}) {
  const byName = new Map();
  for (const { file, scope } of openCodeConfigFiles(env, cwd)) {
    const j = readJson(file);
    const map = j?.mcp || j?.mcpServers || null;
    if (!map || typeof map !== 'object') continue;
    for (const [name, e] of Object.entries(map)) {
      if (!e || typeof e !== 'object') continue;
      const enabled = e.enabled !== false && e.disabled !== true;
      byName.set(name, { name, scope, entry: e, enabled, hub: isHubEntry(name, e, opts) });
    }
  }
  return [...byName.values()];
}

/** [{ name, scope, entry, enabled, hub }] from Gemini CLI's settings.json (`mcpServers`). */
export function readGeminiCliMcp(env = process.env, cwd = null, opts = {}) {
  const byName = new Map();
  const files = [{ file: path.join(homeOf(env), '.gemini', 'settings.json'), scope: 'user' }];
  if (cwd) files.push({ file: path.join(path.resolve(cwd), '.gemini', 'settings.json'), scope: 'project' });
  for (const { file, scope } of files) {
    const j = readJson(file);
    for (const [name, e] of Object.entries(j?.mcpServers || {})) {
      if (!e || typeof e !== 'object') continue;
      byName.set(name, { name, scope, entry: e, enabled: e.disabled !== true && e.enabled !== false, hub: isHubEntry(name, e, opts) });
    }
  }
  return [...byName.values()];
}

function toAcpMcpServer(name, entry) {
  if (!entry || typeof entry !== 'object') return null;
  const envObj = entry.env || entry.environment || null;
  const envList =
    envObj && typeof envObj === 'object' && !Array.isArray(envObj)
      ? Object.entries(envObj).map(([k, v]) => ({ name: String(k), value: String(v ?? '') }))
      : [];
  const url = entry.url || entry.serverUrl || entry.httpUrl;
  if (url) {
    const headersObj = entry.headers || null;
    const headers =
      headersObj && typeof headersObj === 'object' && !Array.isArray(headersObj)
        ? Object.entries(headersObj).map(([k, v]) => ({ name: String(k), value: String(v ?? '') }))
        : [];
    return { name, type: entry.type === 'sse' ? 'sse' : 'http', url: String(url), headers };
  }
  if (Array.isArray(entry.command) && entry.command.length) {
    return { name, command: String(entry.command[0]), args: entry.command.slice(1).map(String), env: envList };
  }
  if (typeof entry.command === 'string' && entry.command.trim()) {
    const args = Array.isArray(entry.args) ? entry.args.map(String) : [];
    return { name, command: entry.command.trim(), args, env: envList };
  }
  return null;
}

export function readUserMcp(provider, env = process.env, cwd = null, opts = {}) {
  if (provider === 'claude') return readClaudeMcp(env, cwd, opts);
  if (provider === 'codex') return readCodexMcp(env, cwd, opts);
  if (provider === 'antigravity') return readAgyMcp(env, cwd, opts);
  if (provider === 'opencode') return readOpenCodeMcp(env, cwd, opts);
  if (provider === 'gemini-cli') return readGeminiCliMcp(env, cwd, opts);
  if (provider === 'acp') {
    const preset = String(opts?.preset || '').toLowerCase();
    if (preset === 'opencode') return readOpenCodeMcp(env, cwd, opts);
    if (preset === 'gemini-cli') return readGeminiCliMcp(env, cwd, opts);
    return readOpenCodeMcp(env, cwd, opts);
  }
  return [];
}

/**
 * Which of the user's MCP servers a managed agent gets. One decision used by the runner (which then
 * writes the files) and by scripts/harness-report.mjs (which only prints it).
 *   inherit false (default): none of them; this hub's server only (when hubTools).
 *   inherit true: all of them except Agent Hub entries.
 * Returns { loads, off, warnings, notes, error, claudeShadow[], codexDisable[], agyKeep{}, acpServers[], suppressedNonHub[] }.
 */
export function planUserMcp(provider, { inherit = false, hubTools = true, env = process.env, cwd = null, preset = '', hubPort = null } = {}) {
  const opts = { hubPort, preset };
  const plan = {
    provider,
    inherit: Boolean(inherit),
    loads: [],
    off: [],
    warnings: [],
    notes: [],
    error: null,
    claudeShadow: [],
    codexDisable: [],
    agyKeep: {},
    acpServers: [],
    suppressedNonHub: [],
  };
  if (provider === 'claude') {
    const taken = new Set(hubTools ? ['agent-hub'] : []);
    for (const u of readClaudeMcp(env, cwd, opts)) {
      if (!inherit) {
        plan.off.push(`${u.name} (${u.scope})`);
        if (!u.hub) plan.suppressedNonHub.push(u.name);
      } else if (!u.hub) {
        plan.loads.push(`${u.name} (${u.scope})`);
      } else if (taken.has(u.name)) {
        plan.off.push(`${u.name} (${u.scope}; replaced by this hub)`);
      } else {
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
    const user = readCodexMcp(env, cwd, opts).filter((u) => u.enabled);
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
      if (plan.codexDisable.includes(u.name)) {
        plan.off.push(u.hub ? `${u.name} (Agent Hub entry)` : u.name);
        if (!u.hub) plan.suppressedNonHub.push(u.name);
      } else {
        plan.loads.push(u.name);
      }
    }
  } else if (provider === 'antigravity') {
    for (const [name, e] of Object.entries(readAgyServerMap(env, cwd))) {
      const hub = isHubEntry(name, e, opts);
      if (inherit && !hub && !e?.disabled) {
        plan.agyKeep[name] = e;
        plan.loads.push(name);
      } else {
        plan.off.push(hub ? `${name} (Agent Hub entry)` : name);
        if (!inherit && !hub && !e?.disabled) plan.suppressedNonHub.push(name);
      }
    }
    if (hubTools) plan.loads.unshift('agent-hub (this hub)');
    plan.notes.push('own home folder: this agent keeps its own agy history and knowledge, apart from the agy app');
  } else if (provider === 'acp' || provider === 'omp') {
    if (hubTools) plan.loads.push('agent-hub (this hub)');
    const userEntries = provider === 'acp' ? readUserMcp('acp', env, cwd, opts).filter((u) => u.enabled) : [];
    for (const u of userEntries) {
      if (inherit && !u.hub) {
        const acpSpec = toAcpMcpServer(u.name, u.entry);
        if (acpSpec) {
          plan.acpServers.push(acpSpec);
          plan.loads.push(`${u.name} (${u.scope})`);
        } else {
          plan.off.push(`${u.name} (unsupported ACP format)`);
        }
      } else {
        plan.off.push(u.hub ? `${u.name} (Agent Hub entry)` : `${u.name} (${u.scope})`);
        if (!inherit && !u.hub) plan.suppressedNonHub.push(u.name);
      }
    }
    plan.notes.push(
      inherit
        ? 'ACP session/new passes agent-hub plus your non-hub MCP servers'
        : 'ACP session/new passes this hub server only; enable Inherit user MCP to forward your installed MCP servers',
    );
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
  if (!inherit && plan.suppressedNonHub.length > 0) {
    const sample = plan.suppressedNonHub.slice(0, 4).join(', ');
    const more = plan.suppressedNonHub.length > 4 ? ` +${plan.suppressedNonHub.length - 4} more` : '';
    plan.notes.push(`Installed user MCP servers are off (${sample}${more}). Enable "Inherit user MCP" to allow this agent to use them.`);
  }
  return plan;
}
