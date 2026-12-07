// Zero-dependency Worktree Command & Terminal Runner + CSP-Safe ANSI Parser + Project Preset Detector.
// Uses Node >=22.13.0 built-ins only. Enforces protectedReason() and destructive-command guards,
// resolves Windows shims safely, enforces timeout caps (default 120s, max 600s), kills full process
// trees on stop/timeout/shutdown, and emits structured CSP-safe ANSI segments (CSS classes only).

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { truncateUtf8Bytes } from './git.mjs';

function statusError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}
import { buildChildEnv, killTree as defaultKillTree, resolveCommand as defaultResolveCommand } from './runners/env.mjs';
import { protectedReason as defaultProtectedReason } from './runners/protected.mjs';
import { redactSecrets } from './runners/schema.mjs';

export const DEFAULT_TIMEOUT_MS = 120_000;
export const MAX_TIMEOUT_MS = 600_000;
export const DEFAULT_MAX_BUFFER_BYTES = 128 * 1024;

const IS_WIN = process.platform === 'win32';

const FG_CLASSES = Object.freeze({
  30: 'ansi-black',
  31: 'ansi-red',
  32: 'ansi-green',
  33: 'ansi-yellow',
  34: 'ansi-blue',
  35: 'ansi-magenta',
  36: 'ansi-cyan',
  37: 'ansi-white',
  90: 'ansi-bright-black',
  91: 'ansi-bright-red',
  92: 'ansi-bright-green',
  93: 'ansi-bright-yellow',
  94: 'ansi-bright-blue',
  95: 'ansi-bright-magenta',
  96: 'ansi-bright-cyan',
  97: 'ansi-bright-white',
});

const BG_CLASSES = Object.freeze({
  40: 'ansi-bg-black',
  41: 'ansi-bg-red',
  42: 'ansi-bg-green',
  43: 'ansi-bg-yellow',
  44: 'ansi-bg-blue',
  45: 'ansi-bg-magenta',
  46: 'ansi-bg-cyan',
  47: 'ansi-bg-white',
  100: 'ansi-bg-bright-black',
  101: 'ansi-bg-bright-red',
  102: 'ansi-bg-bright-green',
  103: 'ansi-bg-bright-yellow',
  104: 'ansi-bg-bright-blue',
  105: 'ansi-bg-bright-magenta',
  106: 'ansi-bg-bright-cyan',
  107: 'ansi-bg-bright-white',
});

const ANSI_256_BASE16_FG = Object.freeze([
  'ansi-black',
  'ansi-red',
  'ansi-green',
  'ansi-yellow',
  'ansi-blue',
  'ansi-magenta',
  'ansi-cyan',
  'ansi-white',
  'ansi-bright-black',
  'ansi-bright-red',
  'ansi-bright-green',
  'ansi-bright-yellow',
  'ansi-bright-blue',
  'ansi-bright-magenta',
  'ansi-bright-cyan',
  'ansi-bright-white',
]);

const ANSI_256_BASE16_BG = Object.freeze([
  'ansi-bg-black',
  'ansi-bg-red',
  'ansi-bg-green',
  'ansi-bg-yellow',
  'ansi-bg-blue',
  'ansi-bg-magenta',
  'ansi-bg-cyan',
  'ansi-bg-white',
  'ansi-bg-bright-black',
  'ansi-bg-bright-red',
  'ansi-bg-bright-green',
  'ansi-bg-bright-yellow',
  'ansi-bg-bright-blue',
  'ansi-bg-bright-magenta',
  'ansi-bg-bright-cyan',
  'ansi-bg-bright-white',
]);

// Unsafe terminal control sequences stripped before SGR tokenization:
// OSC (BEL or ST), DCS/SOS/PM/APC, non-SGR CSI, charset selects, and single-char ESC.
const UNSAFE_ESC_RE =
  /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[PX^_][\s\S]*?(?:\x1b\\|\x07|$)|\x1b\[[0-?]*[ -/]*[@A-LN-Za-ln-z~]|\x1b[()][A-Za-z0-9]|\x1b[@A-Z\\\]^_\-=>78]/g;
const SGR_RE = /\x1b\[([0-9;]*)m/g;
// Strip stray C0/C1 control chars except \t (0x09) and \n (0x0a)
const STRAY_CTRL_RE = /[\x00-\x08\x0b-\x1f\x7f]/g;

function buildAnsiClass(state) {
  const classes = [];
  if (state.fg) classes.push(state.fg);
  if (state.bg) classes.push(state.bg);
  if (state.bold) classes.push('ansi-bold');
  if (state.dim) classes.push('ansi-dim');
  if (state.italic) classes.push('ansi-italic');
  if (state.underline) classes.push('ansi-underline');
  if (state.strike) classes.push('ansi-strike');
  return classes.join(' ');
}

function applySgrCodes(state, rawParams) {
  const parts = rawParams === '' ? [0] : rawParams.split(';').map((p) => (p === '' ? 0 : Number.parseInt(p, 10)));
  for (let i = 0; i < parts.length; i++) {
    const code = parts[i];
    if (!Number.isFinite(code)) continue;
    if (code === 0) {
      state.fg = '';
      state.bg = '';
      state.bold = false;
      state.dim = false;
      state.italic = false;
      state.underline = false;
      state.strike = false;
    } else if (code === 1) {
      state.bold = true;
    } else if (code === 2) {
      state.dim = true;
    } else if (code === 3) {
      state.italic = true;
    } else if (code === 4) {
      state.underline = true;
    } else if (code === 9) {
      state.strike = true;
    } else if (code === 22) {
      state.bold = false;
      state.dim = false;
    } else if (code === 23) {
      state.italic = false;
    } else if (code === 24) {
      state.underline = false;
    } else if (code === 29) {
      state.strike = false;
    } else if (code === 39) {
      state.fg = '';
    } else if (code === 49) {
      state.bg = '';
    } else if (FG_CLASSES[code]) {
      state.fg = FG_CLASSES[code];
    } else if (BG_CLASSES[code]) {
      state.bg = BG_CLASSES[code];
    } else if (code === 38 || code === 48) {
      // Extended 256-color (5;n) or truecolor (2;r;g;b): consume safely without inline styles (strict CSP).
      const mode = parts[i + 1];
      if (mode === 5 && i + 2 < parts.length) {
        const idx = parts[i + 2];
        if (idx >= 0 && idx < 16) {
          if (code === 38) state.fg = ANSI_256_BASE16_FG[idx];
          else state.bg = ANSI_256_BASE16_BG[idx];
        }
        i += 2;
      } else if (mode === 2 && i + 4 < parts.length) {
        i += 4;
      }
    }
  }
}

/**
 * Convert ANSI SGR escape sequences into CSP-safe structured segments `[{ text, cls }]`.
 * Strips unsafe OSC/CSI/DCS/control sequences and never emits raw HTML or inline styles.
 */
export function parseAnsi(text) {
  const raw = String(text ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (!raw) return [];

  const sanitized = raw.replace(UNSAFE_ESC_RE, '');
  const state = {
    fg: '',
    bg: '',
    bold: false,
    dim: false,
    italic: false,
    underline: false,
    strike: false,
  };

  const segments = [];
  let lastIndex = 0;
  SGR_RE.lastIndex = 0;
  let match;

  const pushText = (chunk) => {
    const clean = chunk.replace(STRAY_CTRL_RE, '');
    if (!clean) return;
    const cls = buildAnsiClass(state);
    const prev = segments[segments.length - 1];
    if (prev && prev.cls === cls) {
      prev.text += clean;
    } else {
      segments.push({ text: clean, cls });
    }
  };

  while ((match = SGR_RE.exec(sanitized)) !== null) {
    if (match.index > lastIndex) {
      pushText(sanitized.slice(lastIndex, match.index));
    }
    applySgrCodes(state, match[1] || '');
    lastIndex = SGR_RE.lastIndex;
  }
  if (lastIndex < sanitized.length) {
    pushText(sanitized.slice(lastIndex));
  }

  return segments;
}

// ---------------- Safe Project Command Presets ----------------

async function exists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function readTextSafe(p, maxBytes = 128 * 1024) {
  let fh;
  try {
    fh = await fs.open(p, 'r');
    const st = await fh.stat();
    if (!st.isFile() || st.size > maxBytes) return null;
    return await fh.readFile({ encoding: 'utf8' });
  } catch {
    return null;
  } finally {
    await fh?.close().catch(() => {});
  }
}

async function detectPackageManager(cwd) {
  const [hasPnpm, hasYarn, hasBunB, hasBunText] = await Promise.all([
    exists(path.join(cwd, 'pnpm-lock.yaml')),
    exists(path.join(cwd, 'yarn.lock')),
    exists(path.join(cwd, 'bun.lockb')),
    exists(path.join(cwd, 'bun.lock')),
  ]);
  if (hasPnpm) return 'pnpm';
  if (hasYarn) return 'yarn';
  if (hasBunB || hasBunText) return 'bun';
  return 'npm';
}

function runScriptCmd(pm, scriptName) {
  if (scriptName === 'test') return `${pm} test`;
  if (pm === 'yarn') return `yarn ${scriptName}`;
  return `${pm} run ${scriptName}`;
}

/**
 * Inspect workspace project manifests asynchronously and return 3-6 safe quick presets.
 */
export async function detectPresets(cwd) {
  const dir = cwd && String(cwd).trim() ? path.resolve(String(cwd).trim()) : process.cwd();
  try {
    const st = await fs.stat(dir);
    if (!st.isDirectory()) return [];
  } catch {
    return [];
  }

  const [pkgRaw, cargoRaw, pyRaw, goRaw, makeRaw, isGit] = await Promise.all([
    readTextSafe(path.join(dir, 'package.json')),
    readTextSafe(path.join(dir, 'Cargo.toml')),
    readTextSafe(path.join(dir, 'pyproject.toml')),
    readTextSafe(path.join(dir, 'go.mod')),
    readTextSafe(path.join(dir, 'Makefile')),
    exists(path.join(dir, '.git')),
  ]);

  const presets = [];
  const seenCmds = new Set();
  const seenIds = new Set();
  const addPreset = (id, label, command, category) => {
    if (presets.length >= 6) return;
    if (seenCmds.has(command) || seenIds.has(id)) return;
    if (defaultProtectedReason('Bash', { command }) || destructiveTerminalReason(command)) return;
    seenCmds.add(command);
    seenIds.add(id);
    presets.push({ id, label, command, category });
  };

  if (pkgRaw) {
    try {
      const pkg = JSON.parse(pkgRaw);
      const scripts = pkg && typeof pkg.scripts === 'object' && pkg.scripts ? pkg.scripts : {};
      const pm = await detectPackageManager(dir);
      if (scripts.test) addPreset('test', 'Tests', runScriptCmd(pm, 'test'), 'test');
      if (scripts.lint) addPreset('lint', 'Lint', runScriptCmd(pm, 'lint'), 'lint');
      else if (scripts.check) addPreset('check', 'Check', runScriptCmd(pm, 'check'), 'lint');
      if (scripts.typecheck) addPreset('typecheck', 'Typecheck', runScriptCmd(pm, 'typecheck'), 'check');
      if (scripts.build) addPreset('build', 'Build', runScriptCmd(pm, 'build'), 'build');
    } catch {
      /* malformed package.json */
    }
  }

  if (cargoRaw) {
    addPreset('cargo-test', 'Cargo Test', 'cargo test', 'test');
    addPreset('cargo-clippy', 'Clippy', 'cargo clippy -- -D warnings', 'lint');
    addPreset('cargo-build', 'Cargo Build', 'cargo build', 'build');
  }

  if (pyRaw) {
    addPreset('pytest', 'Tests', 'pytest', 'test');
    if (/ruff/i.test(pyRaw)) {
      addPreset('ruff', 'Lint', 'ruff check .', 'lint');
    }
  }

  if (goRaw) {
    addPreset('go-test', 'Go Test', 'go test ./...', 'test');
    addPreset('go-vet', 'Go Vet', 'go vet ./...', 'lint');
    addPreset('go-build', 'Go Build', 'go build ./...', 'build');
  }

  if (makeRaw && presets.length < 5) {
    const targets = new Set();
    for (const line of makeRaw.split(/\r?\n/)) {
      const m = /^([a-zA-Z0-9_-]+)\s*:/.exec(line);
      if (m) targets.add(m[1]);
    }
    if (targets.has('test')) addPreset('make-test', 'Make Test', 'make test', 'test');
    if (targets.has('lint')) addPreset('make-lint', 'Make Lint', 'make lint', 'lint');
    if (targets.has('build')) addPreset('make-build', 'Make Build', 'make build', 'build');
  }

  if (isGit) {
    addPreset('git-status', 'Git Status', 'git status -sb', 'git');
    if (presets.length < 4) addPreset('git-diff', 'Diff Stat', 'git diff --stat', 'git');
    if (presets.length < 4) addPreset('git-log', 'Recent Commits', 'git log -n 10 --oneline', 'git');
  }

  return presets.slice(0, 6);
}

// ---------------- Destructive Command Guard & Safe Execution ----------------

const DESTRUCTIVE_TERMINAL_RES = [
  { re: /\brm\s+(?:-[a-eg-qs-zA-EG-QS-Z]*[rf][a-zA-Z]*\s+)+(?:\/|~|\$HOME|\*|\.\.)(?:\s|$|[;&|])/i, reason: 'recursive delete targeting root, home, or wildcard' },
  { re: /\brm\s+-[a-qs-zA-QS-Z]*r[a-zA-Z]*\s+-[a-eg-zA-EG-Z]*f[a-zA-Z]*\s+(?:\/|~|\*|\.\.)(?:\s|$|[;&|])/i, reason: 'recursive delete targeting root, home, or wildcard' },
  { re: /\b(?:mkfs(?:\.[a-z0-9]+)?|fdisk|parted|wipefs)\b/i, reason: 'disk formatting/partitioning command' },
  { re: /\bdd\b[^\n]*\bof=\/dev\/(?:sd|nvme|hd|vd|disk|xvd)/i, reason: 'raw block device write' },
  { re: /\bformat\s+[a-z]:/i, reason: 'Windows volume format command' },
  { re: /\b(?:shutdown|reboot|poweroff|halt)\b/i, reason: 'system shutdown/reboot command' },
  { re: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/, reason: 'fork bomb pattern' },
  { re: /\bRemove-Item\b[^\n]*(?:-Recurse|-Force)[^\n]*(?:[A-Za-z]:\\(?:\s|$|["'])|\/(?:\s|$|["'])|\$HOME|~)/i, reason: 'destructive recursive Remove-Item' },
  { re: /\b(?:rd|rmdir)\s+(?:\/s\s+\/q|\/q\s+\/s)\s+(?:[A-Za-z]:\\|\/)/i, reason: 'destructive recursive directory wipe' },
  { re: /\bgit(?:\.exe)?\s+push\b[^\n]*(?:--force(?!=|-with-lease|-if-includes)(?:\s|$)|-f(?:\s|$))/i, reason: 'force push to remote' },
];

const SHELL_META_CHAR_RE = /[|&;<>`$()\n\r*?{}~]/;

// Static allowlist of direct developer toolchain binaries (resolved cleanly without a shell).
const SAFE_DIRECT_BINARIES = new Map([
  ['node', 'node'],
  ['npm', 'npm'],
  ['npx', 'npx'],
  ['pnpm', 'pnpm'],
  ['yarn', 'yarn'],
  ['bun', 'bun'],
  ['deno', 'deno'],
  ['git', 'git'],
  ['gh', 'gh'],
  ['cargo', 'cargo'],
  ['rustc', 'rustc'],
  ['rustup', 'rustup'],
  ['go', 'go'],
  ['python', 'python'],
  ['python3', 'python3'],
  ['pip', 'pip'],
  ['pip3', 'pip3'],
  ['pytest', 'pytest'],
  ['uv', 'uv'],
  ['ruff', 'ruff'],
  ['mypy', 'mypy'],
  ['make', 'make'],
  ['cmake', 'cmake'],
  ['mvn', 'mvn'],
  ['gradle', 'gradle'],
  ['dotnet', 'dotnet'],
  ['ruby', 'ruby'],
  ['bundle', 'bundle'],
  ['php', 'php'],
  ['composer', 'composer'],
  ['tsc', 'tsc'],
  ['eslint', 'eslint'],
  ['prettier', 'prettier'],
  ['vitest', 'vitest'],
  ['jest', 'jest'],
  ['biome', 'biome'],
  ['docker', 'docker'],
  ['kubectl', 'kubectl'],
  ['terraform', 'terraform'],
  ['rg', 'rg'],
  ['fd', 'fd'],
  ['grep', 'grep'],
  ['find', 'find'],
  ['ls', 'ls'],
  ['cat', 'cat'],
  ['head', 'head'],
  ['tail', 'tail'],
  ['wc', 'wc'],
  ['sort', 'sort'],
  ['uniq', 'uniq'],
  ['diff', 'diff'],
  ['echo', 'echo'],
  ['pwd', 'pwd'],
  ['which', 'which'],
  ['where', 'where'],
  ['true', 'true'],
  ['false', 'false'],
  ['jq', 'jq'],
  ['sed', 'sed'],
  ['awk', 'awk'],
  ['tr', 'tr'],
  ['cut', 'cut'],
  ['tee', 'tee'],
  ['xargs', 'xargs'],
  ['sleep', 'sleep'],
  ['date', 'date'],
  ['uname', 'uname'],
  ['whoami', 'whoami'],
  ['env', 'env'],
  ['claude', 'claude'],
  ['codex', 'codex'],
  ['gemini', 'gemini'],
  ['agy', 'agy'],
  ['opencode', 'opencode'],
  ['qwen', 'qwen'],
  ['kimi', 'kimi'],
  ['copilot', 'copilot'],
]);

const ALLOWED_POSIX_SHELLS = Object.freeze(['/bin/sh', '/bin/bash', '/bin/zsh']);
const TIMEOUT_WATCHDOG_TICK_MS = 100;

export function destructiveTerminalReason(command) {
  const cmd = String(command || '').trim();
  for (const rule of DESTRUCTIVE_TERMINAL_RES) {
    if (rule.re.test(cmd)) return rule.reason;
  }
  return '';
}

function tokenizeSimpleCommand(cmdStr) {
  const tokens = [];
  let cur = '';
  let quote = '';
  for (let i = 0; i < cmdStr.length; i++) {
    const ch = cmdStr[i];
    if (quote) {
      if (quote === '"' && (ch === '$' || ch === '`')) {
        // Double-quoted variable/command expansion must run in the shell
        return null;
      }
      if (ch === '\\' && quote === '"' && i + 1 < cmdStr.length && (cmdStr[i + 1] === '"' || cmdStr[i + 1] === '\\')) {
        cur += cmdStr[++i];
      } else if (ch === quote) {
        quote = '';
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (SHELL_META_CHAR_RE.test(ch)) {
      return null;
    } else if (/\s/.test(ch)) {
      if (cur.length > 0) {
        tokens.push(cur);
        cur = '';
      }
    } else {
      cur += ch;
    }
  }
  if (quote) return null; // unclosed quote -> fall back to shell parser
  if (cur.length > 0) tokens.push(cur);
  return tokens;
}

function resolveStaticDirectBinary(rawBin, childEnv, resolveCommandFn) {
  const s = String(rawBin || '').trim();
  if (!s) return null;
  const isNodeSelf = IS_WIN ? s.toLowerCase() === process.execPath.toLowerCase() : s === process.execPath;
  if (isNodeSelf) {
    return { file: process.execPath, prefixArgs: [] };
  }
  if (s.includes('/') || s.includes('\\')) return null;
  const key = s.toLowerCase().replace(/\.(?:exe|cmd|bat|com)$/i, '');
  const literalBin = SAFE_DIRECT_BINARIES.get(key);
  if (!literalBin || typeof resolveCommandFn !== 'function') return null;
  const resolved = resolveCommandFn(literalBin, { env: childEnv });
  if (!resolved?.file) return null;
  return { file: resolved.file, prefixArgs: Array.isArray(resolved.prefixArgs) ? resolved.prefixArgs : [] };
}

function spawnDirectProcess(file, args, { cwd, env }) {
  return spawn(file, args, {
    cwd,
    env,
    shell: false,
    windowsHide: true,
    detached: !IS_WIN,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function resolveAllowedPosixShell() {
  for (const shellPath of ALLOWED_POSIX_SHELLS) {
    if (await exists(shellPath)) return shellPath;
  }
  return ALLOWED_POSIX_SHELLS[0];
}

async function spawnAllowedShellProcess(cmdStr, { cwd, env }) {
  if (IS_WIN) {
    // Static system shell (never reading untrusted ComSpec); pass command cleanly over stdin with shell: false
    const child = spawn('cmd.exe', ['/d', '/q', '/k', '@echo off'], {
      cwd,
      env,
      shell: false,
      windowsHide: true,
      detached: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdin?.on('error', () => {});
    child.stdin?.end(`${cmdStr}\r\nexit %ERRORLEVEL%\r\n`);
    return child;
  }
  const posixShell = await resolveAllowedPosixShell();
  const child = spawn(posixShell, ['-s'], {
    cwd,
    env,
    shell: false,
    windowsHide: true,
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdin?.on('error', () => {});
  child.stdin?.end(`${cmdStr}\n`);
  return child;
}

function killProcessTreeSafely(child, killTreeFn) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  try {
    killTreeFn(child);
  } catch {
    /* fallback below */
  }
  if (!IS_WIN && child.pid) {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      try {
        child.kill('SIGTERM');
      } catch {
        /* ignore */
      }
    }
    const esc = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          try {
            child.kill('SIGKILL');
          } catch {
            /* ignore */
          }
        }
      }
    }, 1500);
    esc.unref?.();
  }
}

/**
 * Create a scoped Worktree Command & Terminal Manager with live streaming events,
 * protected/destructive command guards, bounded UTF-8 buffers, timeouts, and clean tree teardown.
 */
export function createTerminalManager({
  onEvent = () => {},
  resolveCommand = defaultResolveCommand,
  protectedReason = defaultProtectedReason,
  killTree = defaultKillTree,
  maxBufferBytes = DEFAULT_MAX_BUFFER_BYTES,
  maxRuns = 50,
  baseEnv = process.env,
} = {}) {
  const runs = new Map(); // id -> internal run state
  const bufferCap = Math.max(64, Number(maxBufferBytes) || DEFAULT_MAX_BUFFER_BYTES);
  const runCap = Math.max(5, Number(maxRuns) || 50);
  let closed = false;

  const safeEmit = (eventName, payload) => {
    try {
      onEvent(eventName, payload);
    } catch {
      /* never let subscriber errors break terminal process handling */
    }
  };

  const toPublic = (r) => ({
    id: r.id,
    cwd: r.cwd,
    command: r.command,
    channel: r.channel,
    workspaceId: r.workspaceId,
    label: r.label,
    status: r.status,
    pid: r.pid,
    exitCode: r.exitCode,
    signal: r.signal,
    startedAt: r.startedAt,
    finishedAt: r.finishedAt,
    durationMs: r.finishedAt ? r.durationMs : Date.now() - r.startedMs,
    output: r.output,
    segments: parseAnsi(r.output),
    truncated: r.truncated,
  });

  const pruneOldRuns = () => {
    if (runs.size <= runCap) return;
    for (const [id, r] of runs) {
      if (runs.size <= runCap) break;
      if (r.status !== 'running') {
        runs.delete(id);
      }
    }
  };

  const appendChunk = (r, stream, rawText) => {
    const cleanText = redactSecrets(String(rawText ?? ''));
    if (!cleanText) return;
    r.seq += 1;

    if (r.bufferBytes < bufferCap) {
      const remaining = bufferCap - r.bufferBytes;
      const { text: piece, truncated, byteLength } = truncateUtf8Bytes(cleanText, remaining);
      r.output += piece;
      r.bufferBytes += byteLength;
      if (truncated) r.truncated = true;
    } else {
      r.truncated = true;
    }

    const segments = parseAnsi(cleanText);
    safeEmit('term_chunk', {
      id: r.id,
      stream,
      text: cleanText,
      segments,
      seq: r.seq,
      ts: new Date().toISOString(),
      workspaceId: r.workspaceId,
      channel: r.channel,
    });
  };

  async function run({
    cwd,
    command,
    channel = 'general',
    workspaceId = 'default',
    label = '',
    timeoutMs = DEFAULT_TIMEOUT_MS,
  } = {}) {
    if (closed) {
      throw statusError(503, 'Terminal manager is shutting down');
    }

    const rawCwd = String(cwd || '').trim();
    if (!rawCwd || /[\0\r\n]/.test(rawCwd)) {
      throw statusError(400, 'Valid working directory (cwd) is required');
    }
    const resolvedCwd = path.resolve(rawCwd);
    let cwdStat;
    try {
      cwdStat = await fs.stat(resolvedCwd);
    } catch {
      throw statusError(400, `Working directory does not exist: ${resolvedCwd}`);
    }
    if (!cwdStat.isDirectory()) {
      throw statusError(400, `Working path is not a directory: ${resolvedCwd}`);
    }

    const isArrayCmd = Array.isArray(command);
    const cmdStr = isArrayCmd ? command.map((c) => String(c ?? '')).join(' ').trim() : String(command ?? '').trim();
    if (!cmdStr || cmdStr.length > 4096 || cmdStr.includes('\0')) {
      throw statusError(400, 'Command must be a non-empty string (<= 4096 chars)');
    }

    const prot = typeof protectedReason === 'function' ? protectedReason('Bash', { command: cmdStr }) : '';
    if (prot) {
      const reason = typeof prot === 'string' ? prot : prot.label || 'protected command';
      throw statusError(403, `Command refused: ${reason}`);
    }
    const destructive = destructiveTerminalReason(cmdStr);
    if (destructive) {
      throw statusError(403, `Command refused: ${destructive}`);
    }

    const effectiveTimeout = Math.min(
      MAX_TIMEOUT_MS,
      Math.max(100, Number.isFinite(Number(timeoutMs)) ? Math.floor(Number(timeoutMs)) : DEFAULT_TIMEOUT_MS),
    );

    const childEnv = buildChildEnv({ FORCE_COLOR: '1', CLICOLOR_FORCE: '1' }, baseEnv);
    let directExec = null;

    if (isArrayCmd && command.length > 0) {
      const resolved = resolveStaticDirectBinary(command[0], childEnv, resolveCommand);
      if (resolved) {
        const rest = command.slice(1).map((a) => String(a ?? ''));
        directExec = { file: resolved.file, args: [...resolved.prefixArgs, ...rest] };
      }
    } else {
      const tokens = tokenizeSimpleCommand(cmdStr);
      if (tokens && tokens.length > 0) {
        const resolved = resolveStaticDirectBinary(tokens[0], childEnv, resolveCommand);
        if (resolved) {
          directExec = { file: resolved.file, args: [...resolved.prefixArgs, ...tokens.slice(1)] };
        }
      }
    }

    const id = `term-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    const startedMs = Date.now();
    const startedAt = new Date(startedMs).toISOString();

    let resolveDone;
    const donePromise = new Promise((resolve) => {
      resolveDone = resolve;
    });

    const record = {
      id,
      cwd: resolvedCwd,
      command: cmdStr,
      channel: String(channel || 'general'),
      workspaceId: String(workspaceId || 'default'),
      label: String(label || '').trim().slice(0, 120) || cmdStr.slice(0, 60),
      status: 'running',
      pid: null,
      exitCode: null,
      signal: null,
      startedMs,
      startedAt,
      finishedAt: null,
      durationMs: 0,
      output: '',
      bufferBytes: 0,
      truncated: false,
      seq: 0,
      child: null,
      timer: null,
      timedOut: false,
      stopped: false,
      settled: false,
      donePromise,
      resolveDone,
    };

    runs.set(id, record);
    pruneOldRuns();

    const finalize = (code, signal) => {
      if (record.settled) return;
      record.settled = true;
      if (record.timer) {
        clearInterval(record.timer);
        record.timer = null;
      }
      record.child = null;
      record.exitCode = typeof code === 'number' ? code : null;
      record.signal = signal || null;
      record.finishedAt = new Date().toISOString();
      record.durationMs = Math.max(0, Date.now() - record.startedMs);
      if (record.timedOut) {
        record.status = 'timed_out';
      } else if (record.stopped) {
        record.status = 'stopped';
      } else {
        record.status = record.exitCode === 0 ? 'completed' : 'failed';
      }
      safeEmit('term_exit', {
        id: record.id,
        cwd: record.cwd,
        command: record.command,
        channel: record.channel,
        workspaceId: record.workspaceId,
        label: record.label,
        exitCode: record.exitCode,
        signal: record.signal,
        status: record.status,
        durationMs: record.durationMs,
        finishedAt: record.finishedAt,
        truncated: record.truncated,
      });
      record.resolveDone(toPublic(record));
    };

    let child;
    try {
      child = directExec
        ? spawnDirectProcess(directExec.file, directExec.args, { cwd: resolvedCwd, env: childEnv })
        : await spawnAllowedShellProcess(cmdStr, { cwd: resolvedCwd, env: childEnv });
    } catch (err) {
      appendChunk(record, 'system', `Failed to start command: ${err.message}\n`);
      finalize(1, null);
      return toPublic(record);
    }

    record.child = child;
    record.pid = child.pid ?? null;

    safeEmit('term_start', {
      id: record.id,
      cwd: record.cwd,
      command: record.command,
      channel: record.channel,
      workspaceId: record.workspaceId,
      label: record.label,
      pid: record.pid,
      startedAt: record.startedAt,
      status: 'running',
    });

    const deadlineMs = startedMs + effectiveTimeout;
    record.timer = setInterval(() => {
      if (record.settled) {
        clearInterval(record.timer);
        record.timer = null;
        return;
      }
      if (Date.now() < deadlineMs) return;
      clearInterval(record.timer);
      record.timer = null;
      record.timedOut = true;
      appendChunk(record, 'system', `\n[Process timed out after ${effectiveTimeout}ms]\n`);
      killProcessTreeSafely(child, killTree);
      const hardFinish = setTimeout(() => finalize(null, 'SIGKILL'), 2000);
      hardFinish.unref?.();
    }, TIMEOUT_WATCHDOG_TICK_MS);
    record.timer.unref?.();

    child.stdout?.on('data', (chunk) => appendChunk(record, 'stdout', chunk.toString('utf8')));
    child.stderr?.on('data', (chunk) => appendChunk(record, 'stderr', chunk.toString('utf8')));
    child.on('error', (err) => {
      appendChunk(record, 'system', `Process error: ${err.message}\n`);
      finalize(1, null);
    });
    child.once('close', (code, signal) => {
      finalize(code, signal);
    });

    return toPublic(record);
  }

  async function stop(id) {
    const r = runs.get(String(id || ''));
    if (!r) return null;
    if (r.settled || !r.child) return toPublic(r);
    r.stopped = true;
    appendChunk(r, 'system', '\n[Process stopped by user]\n');
    const child = r.child;
    killProcessTreeSafely(child, killTree);
    const stopWaitMs = IS_WIN ? 8000 : 2500;
    await Promise.race([
      r.donePromise,
      new Promise((resolve) => {
        const t = setTimeout(resolve, stopWaitMs);
        t.unref?.();
      }),
    ]);
    if (!r.settled) {
      try {
        child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
    }
    return toPublic(r);
  }

  function get(id) {
    const r = runs.get(String(id || ''));
    return r ? toPublic(r) : null;
  }

  async function wait(id) {
    const r = runs.get(String(id || ''));
    if (!r) return null;
    return r.donePromise;
  }

  function list(workspaceId = '') {
    const filterWs = String(workspaceId || '').trim();
    const out = [];
    for (const r of runs.values()) {
      if (filterWs && filterWs !== 'all' && r.workspaceId !== filterWs) continue;
      out.push(toPublic(r));
    }
    return out.sort((a, b) => (a.startedAt < b.startedAt ? 1 : a.startedAt > b.startedAt ? -1 : 0));
  }

  async function shutdown() {
    closed = true;
    const activeIds = [];
    for (const [id, r] of runs) {
      if (r.timer) {
        clearTimeout(r.timer);
        r.timer = null;
      }
      if (!r.settled && r.child) {
        activeIds.push(id);
      }
    }
    await Promise.all(activeIds.map((id) => stop(id).catch(() => {})));
  }

  return {
    run,
    stop,
    get,
    wait,
    list,
    shutdown,
  };
}
