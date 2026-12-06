// Bounded, read-only per-run diff capture and unified-diff summary helpers.
// Used both for live diffs streamed by Codex app-server / ACP and for read-only git working-tree
// diff snapshots after a managed agent completes a run. Display previews pass through redactSecrets();
// raw revert patches are preserved unredacted so `git apply --reverse` never fails on secret-shaped lines.
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { killTree } from './env.mjs';
import { redactSecrets } from './schema.mjs';

const DEFAULT_MAX_BYTES = 64 * 1024;
const GIT_TIMEOUT_MS = 3500;

/** Truncate a string to at most `maxBytes` UTF-8 bytes without splitting a multibyte codepoint. */
export function truncateUtf8Bytes(str, maxBytes = DEFAULT_MAX_BYTES) {
  const s = String(str ?? '');
  const limit = Math.max(0, Number(maxBytes) || 0);
  const buf = Buffer.from(s, 'utf8');
  if (buf.length <= limit) return { text: s, truncated: false };
  let end = limit;
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end--;
  return { text: buf.subarray(0, end).toString('utf8'), truncated: true };
}

/** Unquote a git C-escaped path (e.g. `"dir/file with \\303\\251.txt"` -> `dir/file with é.txt`). */
export function unquoteGitPath(raw) {
  const s = String(raw || '').trim();
  if (!s.startsWith('"') || !s.endsWith('"') || s.length < 2) return s;
  const inner = s.slice(1, -1);
  const bytes = [];
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === '\\' && i + 1 < inner.length) {
      const next = inner[i + 1];
      if (next >= '0' && next <= '7') {
        const oct = inner.slice(i + 1, i + 4);
        if (/^[0-7]{3}$/.test(oct)) {
          bytes.push(parseInt(oct, 8));
          i += 3;
          continue;
        }
      }
      const map = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 };
      if (map[next] !== undefined) {
        bytes.push(map[next]);
        i += 1;
        continue;
      }
    }
    const encoded = Buffer.from(ch, 'utf8');
    for (const b of encoded) bytes.push(b);
  }
  return Buffer.from(bytes).toString('utf8');
}

function parseDiffGitLine(line) {
  const rest = line.slice('diff --git '.length).trim();
  if (!rest) return '';
  // Parse two tokens (each optionally double-quoted with C escapes)
  const tokens = [];
  let i = 0;
  while (i < rest.length && tokens.length < 2) {
    while (i < rest.length && rest[i] === ' ') i++;
    if (i >= rest.length) break;
    if (rest[i] === '"') {
      let j = i + 1;
      while (j < rest.length) {
        if (rest[j] === '\\' && j + 1 < rest.length) {
          j += 2;
          continue;
        }
        if (rest[j] === '"') {
          j++;
          break;
        }
        j++;
      }
      tokens.push(unquoteGitPath(rest.slice(i, j)));
      i = j;
    } else {
      // Unquoted path (may contain spaces in unquoted `a/... b/...` headers)
      if (tokens.length === 0) {
        const splitIdx = rest.indexOf(' b/', i);
        const splitQuotedIdx = rest.indexOf(' "b/', i);
        const cut = splitIdx >= 0 && (splitQuotedIdx < 0 || splitIdx < splitQuotedIdx) ? splitIdx : splitQuotedIdx;
        if (cut >= 0) {
          tokens.push(rest.slice(i, cut));
          i = cut + 1;
          continue;
        }
      }
      tokens.push(rest.slice(i));
      i = rest.length;
    }
  }
  const target = tokens[1] || tokens[0] || rest;
  return target.replace(/^[ab]\//, '');
}

function runGit(args, cwd, env) {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      { cwd, env, windowsHide: true, timeout: GIT_TIMEOUT_MS, maxBuffer: 512 * 1024 },
      (err, stdout) => {
        if (err) return resolve(null);
        resolve(String(stdout || ''));
      },
    );
  });
}

/** Strip raw unredacted revert patches before returning a diff object over HTTP/SSE. */
export function redactDiffForDisplay(diff) {
  if (!diff || typeof diff !== 'object') return diff;
  const { raw_patch: _drop, ...safe } = diff;
  if (typeof safe.patch === 'string') {
    safe.patch = redactSecrets(safe.patch);
  }
  return safe;
}

/**
 * Parse a unified diff string into a compact summary object:
 *   { source, files: [{ path, added, deleted }], added, deleted, truncated, patch, raw_patch? }
 * `patch` is secret-redacted for safe UI display unless `redact: false` is passed;
 * `raw_patch` preserves the unredacted patch (byte-safe UTF-8 truncated) for clean `git apply --reverse`.
 */
export function summarizeUnifiedDiff(rawDiff, { source = 'adapter', maxBytes = DEFAULT_MAX_BYTES, redact = true } = {}) {
  const normalized = String(rawDiff || '').replace(/\r\n/g, '\n');
  if (!normalized.trim()) return null;
  const displayRaw = redact ? redactSecrets(normalized) : normalized;
  const cleanRaw = normalized.trimEnd();
  const cleanDisplay = displayRaw.trimEnd();
  if (!cleanDisplay.trim()) return null;

  const files = [];
  let current = null;
  let totalAdded = 0;
  let totalDeleted = 0;

  for (const line of cleanRaw.split('\n')) {
    if (line.startsWith('diff --git ')) {
      current = { path: parseDiffGitLine(line), added: 0, deleted: 0 };
      files.push(current);
      continue;
    }
    if (line.startsWith('+++ ')) {
      const rawPath = line.slice(4).trim().replace(/\t.*$/, '');
      const unquoted = unquoteGitPath(rawPath).replace(/^b\//, '');
      if (unquoted && unquoted !== '/dev/null') {
        if (!current) {
          current = { path: unquoted, added: 0, deleted: 0 };
          files.push(current);
        } else {
          current.path = unquoted;
        }
      }
      continue;
    }
    if (line.startsWith('--- ') || line.startsWith('@@ ')) continue;
    if (line.startsWith('+')) {
      totalAdded++;
      if (current) current.added++;
    } else if (line.startsWith('-')) {
      totalDeleted++;
      if (current) current.deleted++;
    }
  }

  const rawTrunc = truncateUtf8Bytes(cleanRaw, maxBytes);
  const displayTrunc = redact ? truncateUtf8Bytes(cleanDisplay, maxBytes) : rawTrunc;
  const truncated = rawTrunc.truncated || displayTrunc.truncated;

  return {
    source,
    files: files.slice(0, 100),
    added: totalAdded,
    deleted: totalDeleted,
    truncated,
    patch: displayTrunc.text,
    ...(redact ? { raw_patch: rawTrunc.text } : {}),
  };
}

function sha256(text) {
  return crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex');
}

function parseUntrackedFromStatus(statusOut) {
  const untracked = [];
  if (!statusOut) return untracked;
  const entries = statusOut.split('\0');
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry) continue;
    if (entry.startsWith('?? ')) {
      const p = entry.slice(3);
      if (p) untracked.push(p);
    } else if (/^[RC]/.test(entry) || /^.[RC]/.test(entry)) {
      // Rename/copy in -z format consumes an extra NUL-terminated path entry
      i++;
    }
  }
  return untracked;
}

/**
 * Capture a lightweight read-only baseline of the git working tree before a turn starts,
 * so pre-existing untracked files or unchanged dirty diffs are never falsely attributed to a run.
 */
export async function captureGitBaseline(cwd, { env = process.env } = {}) {
  if (!cwd || !fs.existsSync(cwd)) return null;
  const inside = await runGit(['rev-parse', '--is-inside-work-tree'], cwd, env);
  if (!inside || inside.trim() !== 'true') return null;

  const hasHead = (await runGit(['rev-parse', '--verify', 'HEAD'], cwd, env)) !== null;
  const diffArgs = hasHead
    ? ['-c', 'core.quotepath=false', 'diff', '--no-color', 'HEAD']
    : ['-c', 'core.quotepath=false', 'diff', '--no-color'];
  const [patchOut, statusOut] = await Promise.all([
    runGit(diffArgs, cwd, env),
    runGit(['-c', 'core.quotepath=false', 'status', '--porcelain', '-z'], cwd, env),
  ]);
  if (patchOut === null && statusOut === null) return null;
  return {
    untracked: new Set(parseUntrackedFromStatus(statusOut)),
    patchHash: sha256(patchOut || ''),
  };
}

/**
 * Read-only git working-tree diff snapshot for `cwd`. Returns null if `cwd` is not a git repo
 * or has no changes relative to `baseline` (when provided). Never modifies the repository.
 */
export async function captureGitDiff(cwd, { maxBytes = DEFAULT_MAX_BYTES, env = process.env, redact = true, baseline = null } = {}) {
  if (!cwd || !fs.existsSync(cwd)) return null;
  const inside = await runGit(['rev-parse', '--is-inside-work-tree'], cwd, env);
  if (!inside || inside.trim() !== 'true') return null;

  const hasHead = (await runGit(['rev-parse', '--verify', 'HEAD'], cwd, env)) !== null;
  const diffArgs = hasHead
    ? ['-c', 'core.quotepath=false', 'diff', '--no-color', 'HEAD']
    : ['-c', 'core.quotepath=false', 'diff', '--no-color'];
  const [patchOut, statusOut] = await Promise.all([
    runGit(diffArgs, cwd, env),
    runGit(['-c', 'core.quotepath=false', 'status', '--porcelain', '-z'], cwd, env),
  ]);

  const allUntracked = parseUntrackedFromStatus(statusOut);
  const baselineUntracked =
    baseline?.untracked instanceof Set
      ? baseline.untracked
      : Array.isArray(baseline?.untracked)
        ? new Set(baseline.untracked)
        : null;
  const untracked = baselineUntracked ? allUntracked.filter((p) => !baselineUntracked.has(p)) : allUntracked;

  const patchText = patchOut || '';
  const patchUnchanged = Boolean(baseline && typeof baseline.patchHash === 'string' && sha256(patchText) === baseline.patchHash);
  if (patchUnchanged && untracked.length === 0) return null;

  const summary = patchUnchanged ? null : summarizeUnifiedDiff(patchText, { source: 'git', maxBytes, redact });
  if (!summary && !untracked.length) return null;

  if (!summary) {
    return {
      source: 'git',
      files: untracked.slice(0, 100).map((p) => ({ path: p, added: 0, deleted: 0, untracked: true })),
      added: 0,
      deleted: 0,
      truncated: false,
      patch: '',
    };
  }

  const seen = new Set(summary.files.map((f) => f.path));
  for (const p of untracked) {
    if (!seen.has(p) && summary.files.length < 100) {
      summary.files.push({ path: p, added: 0, deleted: 0, untracked: true });
    }
  }
  return summary;
}

function runGitStdin(args, input, cwd, env = process.env) {
  return new Promise((resolve) => {
    const child = spawn('git', args, {
      cwd,
      env,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let done = false;
    const finish = (ok, code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ ok, code, stdout: stdout.trim(), stderr: stderr.trim() });
    };
    const timer = setTimeout(() => {
      killTree(child);
      finish(false, -1);
    }, 8000);
    timer.unref?.();
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', (err) => {
      stderr = err.message;
      finish(false, -1);
    });
    child.on('close', (code) => finish(code === 0, code));
    child.stdin.on('error', () => {});
    child.stdin.end(String(input || '').endsWith('\n') ? String(input || '') : `${String(input || '')}\n`);
  });
}

/**
 * Dry-run check and reverse-apply a unified diff patch (`git apply --reverse --check` then `--reverse`).
 * Never force-overwrites conflicting edits: returns `{ ok: false, status: 409, error }` on mismatch.
 */
export async function revertUnifiedDiff(cwd, patch, { env = process.env } = {}) {
  if (!cwd || !fs.existsSync(cwd)) {
    return { ok: false, status: 400, error: `working folder does not exist: ${cwd || '(empty)'}` };
  }
  const inside = await runGit(['rev-parse', '--is-inside-work-tree'], cwd, env);
  if (!inside || inside.trim() !== 'true') {
    return { ok: false, status: 400, error: 'revert requires a git working tree' };
  }
  const cleanPatch = String(patch || '').replace(/\r\n/g, '\n');
  if (!cleanPatch.trim()) {
    return { ok: false, status: 400, error: 'run diff has no unified patch to revert' };
  }
  const check = await runGitStdin(['apply', '--reverse', '--check', '-'], cleanPatch, cwd, env);
  if (!check.ok) {
    return {
      ok: false,
      status: 409,
      error: `cannot revert cleanly (files may have changed since this run): ${check.stderr.slice(0, 400) || 'git apply --reverse --check failed'}`,
    };
  }
  const applied = await runGitStdin(['apply', '--reverse', '-'], cleanPatch, cwd, env);
  if (!applied.ok) {
    return {
      ok: false,
      status: 500,
      error: `git apply --reverse failed: ${applied.stderr.slice(0, 400) || 'unknown error'}`,
    };
  }
  return { ok: true, reverted_at: new Date().toISOString() };
}
