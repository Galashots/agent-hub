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
export function buildChildEnv(extra = {}, baseEnv = process.env, { platform = process.platform } = {}) {
  const nested = isNestedInAgentHost(baseEnv);
  const caseInsensitive = platform === 'win32';
  const out = {};
  const keyByLower = new Map();
  const removeKey = (name) => {
    if (caseInsensitive) {
      const lower = name.toLowerCase();
      const existing = keyByLower.get(lower);
      if (existing !== undefined) {
        delete out[existing];
        keyByLower.delete(lower);
      }
    }
    delete out[name];
  };
  const setKey = (name, val) => {
    if (caseInsensitive) removeKey(name);
    out[name] = val;
    if (caseInsensitive) keyByLower.set(name.toLowerCase(), name);
  };
  for (const [k, v] of Object.entries(baseEnv)) {
    if (v === undefined) continue;
    if (nested && HOST_SESSION_VAR_RE.test(k) && !KEEP_PROVIDER_VAR_RE.test(k)) continue;
    // The host's base URL points at the host's private proxy, not at the user's endpoint.
    if (nested && (caseInsensitive ? k.toLowerCase() === 'anthropic_base_url' : k === 'ANTHROPIC_BASE_URL')) continue;
    setKey(k, v);
  }
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined || v === null) removeKey(k);
    else setKey(k, String(v));
  }
  return out;
}

function readEnvPath(env = process.env) {
  if (!env || typeof env !== 'object') return '';
  if (env.PATH) return String(env.PATH);
  if (env.Path) return String(env.Path);
  for (const [k, v] of Object.entries(env)) {
    if (k.toLowerCase() === 'path' && v) return String(v);
  }
  return '';
}

function isPeExecutable(file) {
  try {
    const buf = fs.readFileSync(file);
    return buf.length >= 2 && buf[0] === 0x4d && buf[1] === 0x5a; // "MZ"
  } catch {
    return false;
  }
}

function hasNodeShebang(file) {
  try {
    const buf = fs.readFileSync(file);
    const firstLine = buf.subarray(0, 128).toString('utf8').split(/\r?\n/, 1)[0] || '';
    return /^#!.*\bnode(?:\.exe)?\b/i.test(firstLine);
  } catch {
    return false;
  }
}

/**
 * Resolve a bare command name to an executable that `child_process.spawn` can run without a shell.
 * On Windows, npm installs `.cmd` shims, which cannot be spawned without `shell: true` (unsafe with
 * user text). We prefer `.exe`, and for `.cmd`/`.bat` shims we resolve the underlying `node script.js`.
 * Returns { file, prefixArgs } or null when not found.
 */
export function resolveCommand(name, { env = process.env, platform = process.platform } = {}) {
  if (!name) return null;
  if (path.isAbsolute(name) || name.includes('/') || name.includes('\\')) {
    const probeExts = platform === 'win32' && !path.extname(name) ? ['', '.exe', '.com', '.cmd', '.bat'] : [''];
    for (const ext of probeExts) {
      const candidate = name + ext;
      const resolved = resolveWindowsShim(candidate, platform);
      if (resolved) return resolved;
    }
    return null;
  }
  const dirs = readEnvPath(env).split(path.delimiter).filter(Boolean);
  const hasExt = Boolean(path.extname(name));
  const exts = platform === 'win32' ? (hasExt ? [''] : ['.exe', '.com', '.cmd', '.bat']) : [''];
  // Dir-outer, ext-inner so earlier PATH directories win just like OS PATH resolution
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, name + ext);
      const resolved = resolveWindowsShim(candidate, platform);
      if (resolved) return resolved;
    }
  }
  return null;
}

function isRegularFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function resolveWindowsShim(file, platform) {
  if (platform !== 'win32') return isRegularFile(file) ? { file, prefixArgs: [] } : null;
  if (/\.(?:exe|com)$/i.test(file)) return isRegularFile(file) ? { file, prefixArgs: [] } : null;
  if (!/\.(?:cmd|bat)$/i.test(file)) {
    // Reject extensionless POSIX shell shims (e.g. npm's #!/bin/sh) on win32; only accept real PE binaries
    return isPeExecutable(file) ? { file, prefixArgs: [] } : null;
  }
  // Supports both npm-style "%dp0%\node_modules\..." AND standard batch "%~dp0\..." / "%~dp0..."
  // (pnpm, yarn, custom shims) for both JS scripts, extensionless node scripts, and native .exe wrappers.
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
        if (isRegularFile(script)) return { file: process.execPath, prefixArgs: [script] };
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
        if (isRegularFile(exe)) return { file: exe, prefixArgs: [] };
      }
    }
    // Also handle extensionless Node CLI bin targets referenced via %dp0% / %~dp0 (e.g. node "%dp0%\node_modules\pkg\bin\cli")
    const genericPatterns = [
      /"%(?:~dp0%?|dp0%)[\\/]?([^"]+)"/gi,
      /(?:^|\s)%(?:~dp0%?|dp0%)[\\/]?([^\s"]+)(?:\s|$)/gi,
    ];
    for (const re of genericPatterns) {
      let mAny;
      while ((mAny = re.exec(text)) !== null) {
        const rel = mAny[1].replace(/\\/g, path.sep).replace(/["']+$/g, '');
        if (!rel || /\.(?:cmd|bat|exe|com|ps1)$/i.test(rel)) continue;
        const candidate = path.resolve(dir, rel);
        if (hasNodeShebang(candidate)) {
          return { file: process.execPath, prefixArgs: [candidate] };
        }
      }
    }
  } catch {
    /* fall through */
  }
  return null; // refuse to run arbitrary .cmd/.bat through a shell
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
