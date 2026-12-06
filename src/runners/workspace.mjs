// Workspace safety helpers (APP-PLAN §11 #9):
// 1. Canonical path matching & Claude Code deny rules for enforced read-only pinned folders.
// 2. Per-agent git worktree isolation (create, inspect, safe remove under data/runners/<id>/worktree).
// 3. Built-in fs.statfs disk-quota health checks (zero dependencies).
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const GIT_TIMEOUT_MS = 8000;
const IS_WIN = process.platform === 'win32';

/** Resolve a filesystem path to its canonical form, walking up to the nearest existing ancestor for new files. */
export function canonicalPath(inputPath, baseCwd = '') {
  const raw = String(inputPath || '').trim();
  if (!raw) return '';
  const abs = baseCwd && !path.isAbsolute(raw) ? path.resolve(baseCwd, raw) : path.resolve(raw);
  let resolved = abs;
  try {
    resolved = fs.realpathSync.native(abs);
  } catch {
    // Walk up until an existing directory is found so symlinks/8.3 aliases on ancestors still resolve.
    const tail = [];
    let cur = abs;
    for (let i = 0; i < 40; i++) {
      const parent = path.dirname(cur);
      if (parent === cur) break;
      tail.unshift(path.basename(cur));
      cur = parent;
      try {
        resolved = path.join(fs.realpathSync.native(cur), ...tail);
        break;
      } catch {
        /* keep walking */
      }
    }
  }
  const norm = path.normalize(resolved).replace(/[\\/]+$/, (m) => (m.length > 1 && !/^[A-Za-z]:\\$/.test(resolved) ? '' : m));
  return IS_WIN ? norm.toLowerCase() : norm;
}

/** True when `targetPath` is equal to or nested inside `dirPath`. */
export function isInsideDir(targetPath, dirPath, baseCwd = '') {
  const t = canonicalPath(targetPath, baseCwd);
  const d = canonicalPath(dirPath);
  if (!t || !d) return false;
  if (t === d) return true;
  const rel = path.relative(d, t);
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** Return the first matching read-only directory if any candidate path falls inside `readOnlyDirs`, else ''. */
export function findReadOnlyMatch(candidates = [], readOnlyDirs = [], baseCwd = '') {
  const dirs = (readOnlyDirs || []).map((d) => String(d || '').trim()).filter(Boolean);
  if (!dirs.length) return '';
  for (const cand of candidates) {
    const c = String(cand || '').trim();
    if (!c) continue;
    for (const dir of dirs) {
      if (isInsideDir(c, dir, baseCwd)) return dir;
    }
  }
  return '';
}

/** Claude Code `--disallowedTools` rules blocking edits/writes inside pinned read-only folders. */
export function claudeReadOnlyDenyRules(readOnlyDirs = []) {
  const rules = [];
  for (const raw of readOnlyDirs || []) {
    const dir = String(raw || '').trim();
    if (!dir) continue;
    const posix = path.resolve(dir).replace(/\\/g, '/').replace(/\/+$/, '');
    rules.push(
      `Edit(${posix}/**)`,
      `Write(${posix}/**)`,
      `MultiEdit(${posix}/**)`,
      `NotebookEdit(${posix}/**)`,
    );
  }
  return rules;
}

// ---------------- Per-agent git worktree isolation ----------------

export function worktreePathFor(dataDir, agentId) {
  return path.join(dataDir, 'runners', String(agentId), 'worktree');
}

function runGitSync(args, cwd, env = process.env) {
  try {
    return {
      ok: true,
      stdout: execFileSync('git', args, {
        cwd,
        env,
        windowsHide: true,
        timeout: GIT_TIMEOUT_MS,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim(),
      stderr: '',
    };
  } catch (err) {
    return {
      ok: false,
      stdout: String(err.stdout || '').trim(),
      stderr: String(err.stderr || err.message || '').trim(),
    };
  }
}

function runGitAsync(args, cwd, env = process.env) {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      { cwd, env, windowsHide: true, timeout: GIT_TIMEOUT_MS, maxBuffer: 256 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          resolve({ ok: false, stdout: String(stdout || '').trim(), stderr: String(stderr || err.message || '').trim() });
        } else {
          resolve({ ok: true, stdout: String(stdout || '').trim(), stderr: String(stderr || '').trim() });
        }
      },
    );
  });
}

/** Read-only status of an existing worktree directory. */
export function inspectWorktreeSync(worktreeDir, env = process.env) {
  if (!worktreeDir || !fs.existsSync(worktreeDir)) {
    return { exists: false, path: worktreeDir, branch: '', head: '', dirty: false, files_changed: 0 };
  }
  const headRes = runGitSync(['rev-parse', '--short', 'HEAD'], worktreeDir, env);
  if (!headRes.ok) {
    return { exists: false, path: worktreeDir, branch: '', head: '', dirty: false, files_changed: 0 };
  }
  const branchRes = runGitSync(['rev-parse', '--abbrev-ref', 'HEAD'], worktreeDir, env);
  const statusRes = runGitSync(['status', '--porcelain'], worktreeDir, env);
  const lines = statusRes.ok && statusRes.stdout ? statusRes.stdout.split(/\r?\n/).filter(Boolean) : [];
  return {
    exists: true,
    path: worktreeDir,
    branch: branchRes.ok ? branchRes.stdout : '',
    head: headRes.stdout,
    dirty: lines.length > 0,
    files_changed: lines.length,
  };
}

export async function inspectWorktree(worktreeDir, env = process.env) {
  if (!worktreeDir || !fs.existsSync(worktreeDir)) {
    return { exists: false, path: worktreeDir, branch: '', head: '', dirty: false, files_changed: 0 };
  }
  const headRes = await runGitAsync(['rev-parse', '--short', 'HEAD'], worktreeDir, env);
  if (!headRes.ok) {
    return { exists: false, path: worktreeDir, branch: '', head: '', dirty: false, files_changed: 0 };
  }
  const [branchRes, statusRes] = await Promise.all([
    runGitAsync(['rev-parse', '--abbrev-ref', 'HEAD'], worktreeDir, env),
    runGitAsync(['status', '--porcelain'], worktreeDir, env),
  ]);
  const lines = statusRes.ok && statusRes.stdout ? statusRes.stdout.split(/\r?\n/).filter(Boolean) : [];
  return {
    exists: true,
    path: worktreeDir,
    branch: branchRes.ok ? branchRes.stdout : '',
    head: headRes.stdout,
    dirty: lines.length > 0,
    files_changed: lines.length,
  };
}

/**
 * Async creation (or reuse) of an isolated git worktree for `agentId` under `worktreeDir`,
 * leaving `repoDir` untouched without blocking the event loop.
 */
export async function ensureAgentWorktree({ repoDir, worktreeDir, agentId, env = process.env }) {
  if (!repoDir || !fs.existsSync(repoDir)) {
    throw new Error(`worktree source folder does not exist: ${repoDir || '(empty)'}`);
  }
  const top = await runGitAsync(['rev-parse', '--show-toplevel'], repoDir, env);
  if (!top.ok || !top.stdout) {
    throw new Error(`worktree isolation requires a git repository (${repoDir} is not a git repo)`);
  }
  const hasHead = await runGitAsync(['rev-parse', '--verify', 'HEAD'], top.stdout, env);
  if (!hasHead.ok) {
    throw new Error(`git repository at ${top.stdout} has no commits yet; make an initial commit before using worktrees`);
  }

  const existing = await inspectWorktree(worktreeDir, env);
  if (existing.exists) {
    return { created: false, repo: top.stdout, ...existing };
  }

  await fs.promises.mkdir(path.dirname(worktreeDir), { recursive: true });
  const branchName = `ahub/${String(agentId).replace(/[^a-z0-9_-]/gi, '-')}`;
  let add = await runGitAsync(['worktree', 'add', '-B', branchName, worktreeDir, 'HEAD'], top.stdout, env);
  if (!add.ok) {
    add = await runGitAsync(['worktree', 'add', '--detach', worktreeDir, 'HEAD'], top.stdout, env);
  }
  if (!add.ok) {
    throw new Error(`failed to create git worktree: ${add.stderr || 'unknown git error'}`);
  }
  return { created: true, repo: top.stdout, ...(await inspectWorktree(worktreeDir, env)) };
}

/**
 * Create (or reuse) an isolated git worktree for `agentId` under `worktreeDir`, leaving `repoDir` untouched.
 * Legacy synchronous wrapper retained for backwards compatibility; prefer async `ensureAgentWorktree`.
 */
export function ensureAgentWorktreeSync({ repoDir, worktreeDir, agentId, env = process.env }) {
  if (!repoDir || !fs.existsSync(repoDir)) {
    throw new Error(`worktree source folder does not exist: ${repoDir || '(empty)'}`);
  }
  const top = runGitSync(['rev-parse', '--show-toplevel'], repoDir, env);
  if (!top.ok || !top.stdout) {
    throw new Error(`worktree isolation requires a git repository (${repoDir} is not a git repo)`);
  }
  const hasHead = runGitSync(['rev-parse', '--verify', 'HEAD'], top.stdout, env);
  if (!hasHead.ok) {
    throw new Error(`git repository at ${top.stdout} has no commits yet; make an initial commit before using worktrees`);
  }

  const existing = inspectWorktreeSync(worktreeDir, env);
  if (existing.exists) {
    return { created: false, repo: top.stdout, ...existing };
  }

  fs.mkdirSync(path.dirname(worktreeDir), { recursive: true });
  const branchName = `ahub/${String(agentId).replace(/[^a-z0-9_-]/gi, '-')}`;
  // Try creating/resetting a dedicated branch; fall back to detached HEAD if that branch is checked out elsewhere.
  let add = runGitSync(['worktree', 'add', '-B', branchName, worktreeDir, 'HEAD'], top.stdout, env);
  if (!add.ok) {
    add = runGitSync(['worktree', 'add', '--detach', worktreeDir, 'HEAD'], top.stdout, env);
  }
  if (!add.ok) {
    throw new Error(`failed to create git worktree: ${add.stderr || 'unknown git error'}`);
  }
  return { created: true, repo: top.stdout, ...inspectWorktreeSync(worktreeDir, env) };
}

/** Remove an agent's isolated worktree; refuses dirty worktrees unless `force: true`. */
export async function removeAgentWorktree({ repoDir, worktreeDir, force = false, env = process.env }) {
  const info = await inspectWorktree(worktreeDir, env);
  if (!info.exists) {
    return { ok: true, removed: false, dirty: false };
  }
  if (info.dirty && !force) {
    const err = new Error(`worktree has ${info.files_changed} uncommitted change(s); inspect or commit them first, or pass force: true`);
    err.status = 409;
    throw err;
  }
  const top = repoDir && fs.existsSync(repoDir) ? await runGitAsync(['rev-parse', '--show-toplevel'], repoDir, env) : { ok: false, stdout: '' };
  const gitCwd = top.ok && top.stdout ? top.stdout : path.dirname(worktreeDir);
  const args = ['worktree', 'remove', ...(force ? ['--force'] : []), worktreeDir];
  const rm = await runGitAsync(args, gitCwd, env);
  if (!rm.ok) {
    if (force) {
      await fs.promises.rm(worktreeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
      await runGitAsync(['worktree', 'prune'], gitCwd, env);
      return { ok: true, removed: true, dirty: info.dirty };
    }
    throw new Error(`failed to remove git worktree: ${rm.stderr || 'unknown git error'}`);
  }
  return { ok: true, removed: true, dirty: info.dirty };
}

// ---------------- Disk-quota health checks (fs.statfs) ----------------

function nearestExistingDir(p) {
  let cur = path.resolve(String(p || ''));
  for (let i = 0; i < 40; i++) {
    if (fs.existsSync(cur)) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) return '';
    cur = parent;
  }
  return '';
}

function volumeKey(targetPath, stat) {
  if (IS_WIN) {
    const root = path.parse(targetPath).root.toUpperCase();
    if (root) return root;
  }
  return `${stat.bsize}:${stat.blocks}`;
}

export function formatBytesGiB(bytes) {
  const n = Number(bytes || 0);
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GiB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(0)} MiB`;
  return `${n} B`;
}

/**
 * Inspect free disk space on the volumes backing `entries` (`[{ label, path }]`) using built-in `fs.promises.statfs`.
 * Returns `{ checked_at, status: 'ok'|'warn'|'critical', volumes, warnings }`.
 */
export async function checkDiskHealth(
  entries = [],
  {
    warnFreeBytes = 10 * 1024 ** 3,
    criticalFreeBytes = 2 * 1024 ** 3,
    warnFreePct = 10,
    criticalFreePct = 3,
  } = {},
) {
  const seen = new Map(); // volumeKey -> volume record
  const volumes = [];
  const warnings = [];
  let worst = 'ok';

  for (const item of entries || []) {
    const label = String(item?.label || item?.path || 'volume');
    const existing = nearestExistingDir(item?.path);
    if (!existing) continue;
    let st;
    try {
      st = await fs.promises.statfs(existing);
    } catch {
      continue;
    }
    const key = volumeKey(existing, st);
    if (seen.has(key)) {
      const rec = seen.get(key);
      if (!rec.labels.includes(label)) rec.labels.push(label);
      continue;
    }
    const bsize = Number(st.bsize || 0);
    const totalBytes = Math.max(0, Number(st.blocks || 0) * bsize);
    const freeBytes = Math.max(0, Number(st.bavail || st.bfree || 0) * bsize);
    const freePct = totalBytes > 0 ? Number(((freeBytes / totalBytes) * 100).toFixed(1)) : 100;
    const status =
      freeBytes < criticalFreeBytes || freePct < criticalFreePct
        ? 'critical'
        : freeBytes < warnFreeBytes || freePct < warnFreePct
          ? 'warn'
          : 'ok';
    if (status === 'critical') worst = 'critical';
    else if (status === 'warn' && worst === 'ok') worst = 'warn';

    const mount = IS_WIN ? path.parse(existing).root || existing : existing;
    const rec = {
      mount,
      path: existing,
      labels: [label],
      total_bytes: totalBytes,
      free_bytes: freeBytes,
      free_gib: Number((freeBytes / 1024 ** 3).toFixed(2)),
      total_gib: Number((totalBytes / 1024 ** 3).toFixed(2)),
      free_pct: freePct,
      status,
    };
    seen.set(key, rec);
    volumes.push(rec);
    if (status !== 'ok') {
      warnings.push({
        level: status,
        mount,
        labels: rec.labels,
        message: `${mount} (${rec.labels.join(', ')}) is low on disk space: ${formatBytesGiB(freeBytes)} free (${freePct}% of ${formatBytesGiB(totalBytes)})`,
      });
    }
  }

  return {
    checked_at: new Date().toISOString(),
    status: worst,
    volumes,
    warnings,
  };
}
