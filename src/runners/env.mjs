// Child-process environment and command resolution for managed agents.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Kill a child and everything it started. On Windows, `child.kill()` ends only the one process (and
 * libuv lets grandchildren break away), so use `taskkill /T /F` for the tree. Errors are ignored
 * (the process may already be gone).
 */
export function killTree(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32' && child.pid) {
    try {
      const k = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      k.on('error', () => {
        try {
          child.kill();
        } catch {
          /* ignore */
        }
      });
      return;
    } catch {
      /* fall through */
    }
  }
  try {
    child.kill('SIGTERM');
  } catch {
    /* ignore */
  }
}

// When Agent Hub itself is launched from inside a Claude Code / Agent SDK host session, that host's
// session variables leak into every child. A nested `claude` then tries to use the host's auth bridge
// and fails with "Not logged in". Strip host-session variables (never user provider settings).
const HOST_SESSION_VAR_RE = /^(CLAUDECODE|CLAUDE_CODE_[A-Z0-9_]+|CLAUDE_AGENT_SDK_[A-Z0-9_]+|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_PREVIEW_[A-Z0-9_]+)$/;
const KEEP_PROVIDER_VAR_RE = /^CLAUDE_CODE_(USE_BEDROCK|USE_VERTEX|USE_FOUNDRY|SKIP_BEDROCK_AUTH|SKIP_VERTEX_AUTH|MAX_OUTPUT_TOKENS|API_KEY_HELPER_TTL_MS|GIT_BASH_PATH)$/;

export function isNestedInAgentHost(env = process.env) {
  return Boolean(env.CLAUDECODE || env.CLAUDE_CODE_ENTRYPOINT || env.CLAUDE_AGENT_SDK_VERSION);
}

/**
 * Build the environment for a managed agent process.
 * - copies the parent env
 * - strips host-session variables when nested inside another agent host
 * - applies `extra` (explicit values set by the runner, e.g. AGENT_HUB_* for the hub MCP bridge)
 */
export function buildChildEnv(extra = {}, baseEnv = process.env) {
  const nested = isNestedInAgentHost(baseEnv);
  const out = {};
  for (const [k, v] of Object.entries(baseEnv)) {
    if (v === undefined) continue;
    if (nested && HOST_SESSION_VAR_RE.test(k) && !KEEP_PROVIDER_VAR_RE.test(k)) continue;
    // The host's base URL points at the host's private proxy, not at the user's endpoint.
    if (nested && k === 'ANTHROPIC_BASE_URL') continue;
    out[k] = v;
  }
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined || v === null) delete out[k];
    else out[k] = String(v);
  }
  return out;
}

/**
 * Resolve a bare command name to an executable that `child_process.spawn` can run without a shell.
 * On Windows, npm installs `.cmd` shims, which cannot be spawned without `shell: true` (unsafe with
 * user text). We prefer `.exe`, and for `.cmd` shims we resolve the underlying `node script.js`.
 * Returns { file, prefixArgs } or null when not found.
 */
export function resolveCommand(name, { env = process.env, platform = process.platform } = {}) {
  if (!name) return null;
  if (path.isAbsolute(name) || name.includes('/') || name.includes('\\')) {
    return fs.existsSync(name) ? resolveWindowsShim(name, platform) : null;
  }
  const dirs = String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
  const exts = platform === 'win32' ? ['.exe', '.com', '.cmd', ''] : [''];
  for (const ext of exts) {
    for (const dir of dirs) {
      const candidate = path.join(dir, name + ext);
      try {
        if (fs.statSync(candidate).isFile()) {
          const resolved = resolveWindowsShim(candidate, platform);
          if (resolved) return resolved;
        }
      } catch {
        /* keep looking */
      }
    }
  }
  return null;
}

function resolveWindowsShim(file, platform) {
  if (platform !== 'win32' || !/\.cmd$/i.test(file)) return { file, prefixArgs: [] };
  // npm shim: ...node_modules\<pkg>\<entry>.js referenced as "%dp0%\node_modules\..." (or native .exe wrapper).
  try {
    const text = fs.readFileSync(file, 'utf8');
    const m = /"%(?:~?dp0|dp0)%\\([^"]+?\.(?:m?js|cjs))"/i.exec(text);
    if (m) {
      const script = path.join(path.dirname(file), m[1]);
      if (fs.existsSync(script)) return { file: process.execPath, prefixArgs: [script] };
    }
    const mExe = /"%(?:~?dp0|dp0)%\\([^"]+?\.exe)"/i.exec(text);
    if (mExe) {
      const exe = path.join(path.dirname(file), mExe[1]);
      if (fs.existsSync(exe)) return { file: exe, prefixArgs: [] };
    }
  } catch {
    /* fall through */
  }
  return null; // refuse to run arbitrary .cmd through a shell
}

/** Resolve the command for an agent config: explicit `command` array/string wins over provider default. */
export function resolveAgentCommand(config, providerCommand, opts = {}) {
  if (Array.isArray(config.command) && config.command.length) {
    const [first, ...rest] = config.command;
    const base = resolveCommand(first, opts);
    if (!base) return null;
    return { file: base.file, prefixArgs: [...base.prefixArgs, ...rest] };
  }
  return providerCommand ? resolveCommand(providerCommand, opts) : null;
}
