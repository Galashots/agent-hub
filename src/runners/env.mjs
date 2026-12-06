// Child-process environment and command resolution for managed agents.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Kill a child and everything it started.
 * - Windows: `child.kill()` ends only the one process (and libuv lets grandchildren break away),
 *   so use `taskkill /T /F` for the tree.
 * - Unix: when spawned with `detached: true`, kill the whole process group (`-pid`) with SIGTERM,
 *   escalating to SIGKILL after `graceMs` if the process is still alive.
 * Errors are ignored (the process may already be gone).
 */
export function killTree(child, { graceMs = 1500 } = {}) {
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
  const signalUnix = (sig) => {
    if (child.pid) {
      try {
        process.kill(-child.pid, sig);
        return;
      } catch {
        /* child may not be a process group leader; fall back to direct kill */
      }
    }
    try {
      child.kill(sig);
    } catch {
      /* ignore */
    }
  };
  signalUnix('SIGTERM');
  if (process.platform !== 'win32' && graceMs > 0) {
    const timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        signalUnix('SIGKILL');
      }
    }, graceMs);
    timer.unref?.();
    const clear = () => clearTimeout(timer);
    child.once('exit', clear);
    child.once('close', clear);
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
  // Supports both npm-style "%dp0%\node_modules\..." AND standard batch "%~dp0\..." / "%~dp0..."
  // (pnpm, yarn, custom shims) for both JS scripts and native .exe wrappers.
  try {
    const text = fs.readFileSync(file, 'utf8');
    const dir = path.dirname(file);
    const jsPatterns = [
      /"%(?:~dp0%?|dp0%)[\\/]?([^"]+?\.(?:m?js|cjs))"/i,
      /(?:^|\s)%(?:~dp0%?|dp0%)[\\/]?([^\s"]+?\.(?:m?js|cjs))(?:\s|$)/i,
    ];
    for (const re of jsPatterns) {
      const m = re.exec(text);
      if (m) {
        const script = path.resolve(dir, m[1].replace(/\\/g, path.sep));
        if (fs.existsSync(script)) return { file: process.execPath, prefixArgs: [script] };
      }
    }
    const exePatterns = [
      /"%(?:~dp0%?|dp0%)[\\/]?([^"]+?\.exe)"/i,
      /(?:^|\s)%(?:~dp0%?|dp0%)[\\/]?([^\s"]+?\.exe)(?:\s|$)/i,
    ];
    for (const re of exePatterns) {
      const mExe = re.exec(text);
      if (mExe) {
        const exe = path.resolve(dir, mExe[1].replace(/\\/g, path.sep));
        if (fs.existsSync(exe)) return { file: exe, prefixArgs: [] };
      }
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
