// Bounded, read-only per-run diff capture and unified-diff summary helpers.
// Used both for live diffs streamed by Codex app-server / ACP and for read-only git working-tree
// diff snapshots after a managed agent completes a run. All patches pass through redactSecrets().
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import { redactSecrets } from './schema.mjs';

const DEFAULT_MAX_BYTES = 64 * 1024;
const GIT_TIMEOUT_MS = 3500;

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

/**
 * Parse a unified diff string into a compact, secret-redacted summary object:
 *   { source, files: [{ path, added, deleted }], added, deleted, truncated, patch }
 */
export function summarizeUnifiedDiff(rawDiff, { source = 'adapter', maxBytes = DEFAULT_MAX_BYTES } = {}) {
  const clean = redactSecrets(String(rawDiff || '').replace(/\r\n/g, '\n')).trim();
  if (!clean) return null;

  const files = [];
  let current = null;
  let totalAdded = 0;
  let totalDeleted = 0;

  for (const line of clean.split('\n')) {
    if (line.startsWith('diff --git ')) {
      const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      current = { path: m ? m[2] : line.slice(11), added: 0, deleted: 0 };
      files.push(current);
      continue;
    }
    if (line.startsWith('+++ ')) {
      const p = line.slice(4).trim().replace(/^b\//, '');
      if (p && p !== '/dev/null') {
        if (!current) {
          current = { path: p, added: 0, deleted: 0 };
          files.push(current);
        } else if (!current.path) {
          current.path = p;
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

  let patch = clean;
  let truncated = false;
  if (Buffer.byteLength(patch, 'utf8') > maxBytes) {
    patch = patch.slice(0, maxBytes);
    truncated = true;
  }

  return {
    source,
    files: files.slice(0, 100),
    added: totalAdded,
    deleted: totalDeleted,
    truncated,
    patch,
  };
}

/**
 * Read-only git working-tree diff snapshot for `cwd`. Returns null if `cwd` is not a git repo
 * or has no changes. Never modifies the repository.
 */
export async function captureGitDiff(cwd, { maxBytes = DEFAULT_MAX_BYTES, env = process.env } = {}) {
  if (!cwd || !fs.existsSync(cwd)) return null;
  const inside = await runGit(['rev-parse', '--is-inside-work-tree'], cwd, env);
  if (!inside || inside.trim() !== 'true') return null;

  const hasHead = (await runGit(['rev-parse', '--verify', 'HEAD'], cwd, env)) !== null;
  const diffArgs = hasHead ? ['diff', '--no-color', 'HEAD'] : ['diff', '--no-color'];
  const patchOut = await runGit(diffArgs, cwd, env);
  const statusOut = await runGit(['status', '--porcelain'], cwd, env);

  const untracked = String(statusOut || '')
    .split(/\r?\n/)
    .filter((l) => l.startsWith('?? '))
    .map((l) => l.slice(3).trim())
    .filter(Boolean);

  const summary = summarizeUnifiedDiff(patchOut || '', { source: 'git', maxBytes });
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
    const child = spawn('git', args, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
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
      try {
        child.kill();
      } catch {
        /* ignore */
      }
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
