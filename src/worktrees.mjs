// Git Worktree Isolation & Merge Manager (zero external dependencies, shell: false).
// Manages isolated agent worktrees under <repo>/.agent-hub-worktrees/<agent>-<slug>
// on branch agent/<agent>/<slug>, with strict slug validation, unified diff capping,
// conflict-safe merge + automatic git merge --abort, and safe worktree removal.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { statusError } from './db.mjs';

export const WORKTREE_DIR_NAME = '.agent-hub-worktrees';
export const SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,48}$/i;
export const WORKTREE_ID_RE = /^[a-z0-9][a-z0-9._-]{0,100}$/i;
export const BASE_BRANCH_RE = /^[a-z0-9][a-z0-9._/-]{0,120}$/i;
export const MAX_DIFF_BYTES = 256 * 1024;

const GIT_TIMEOUT_MS = 15_000;
const IS_WIN = process.platform === 'win32';

function normPathForCompare(p) {
  let resolved = path.resolve(String(p || ''));
  try {
    resolved = fs.realpathSync.native(resolved);
  } catch {
    /* path may not exist yet */
  }
  const trimmed = path.normalize(resolved).replace(/[\\/]+$/, (m) => (m.length > 1 && !/^[A-Za-z]:\\$/.test(resolved) ? '' : m));
  return IS_WIN ? trimmed.toLowerCase() : trimmed;
}

export function validateSlug(raw, fieldName = 'slug') {
  const s = String(raw || '').trim();
  if (!SLUG_RE.test(s) || s.includes('..') || /\.lock$/i.test(s)) {
    throw statusError(400, `${fieldName} must match /^[a-z0-9][a-z0-9._-]{0,48}$/i without ".."`);
  }
  return s;
}

export function validateBaseBranch(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (
    !BASE_BRANCH_RE.test(s) ||
    s.includes('..') ||
    s.includes('@{') ||
    s.includes('//') ||
    s.endsWith('/') ||
    s.endsWith('.') ||
    /\.lock$/i.test(s)
  ) {
    throw statusError(400, 'Invalid base_branch name');
  }
  return s;
}

export function validateWorktreeId(raw) {
  const s = String(raw || '').trim();
  if (!WORKTREE_ID_RE.test(s) || s.includes('..')) {
    throw statusError(400, 'Invalid worktree id');
  }
  return s;
}

function execGit(args, cwd, { env = process.env, timeout = GIT_TIMEOUT_MS, maxBuffer = 2 * 1024 * 1024 } = {}) {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      {
        cwd,
        env,
        shell: false,
        windowsHide: true,
        timeout,
        maxBuffer,
        encoding: 'utf8',
      },
      (err, stdout, stderr) => {
        if (err) {
          resolve({
            ok: false,
            code: typeof err.code === 'number' ? err.code : 1,
            stdout: String(stdout || ''),
            stderr: String(stderr || err.message || ''),
          });
        } else {
          resolve({
            ok: true,
            code: 0,
            stdout: String(stdout || ''),
            stderr: String(stderr || ''),
          });
        }
      },
    );
  });
}

async function resolveGitContext(repoHint, env = process.env) {
  const candidate = repoHint && String(repoHint).trim() ? path.resolve(String(repoHint).trim()) : process.cwd();
  if (!fs.existsSync(candidate)) {
    return { is_git: false, repo_root: '', git_common_dir: '' };
  }
  const top = await execGit(['rev-parse', '--show-toplevel'], candidate, { env });
  if (!top.ok || !top.stdout.trim()) {
    return { is_git: false, repo_root: '', git_common_dir: '' };
  }
  const repoRoot = path.resolve(top.stdout.trim());
  const common = await execGit(['rev-parse', '--git-common-dir'], repoRoot, { env });
  const rawCommon = common.ok && common.stdout.trim() ? common.stdout.trim() : '.git';
  const gitCommonDir = path.isAbsolute(rawCommon) ? path.resolve(rawCommon) : path.resolve(repoRoot, rawCommon);
  return { is_git: true, repo_root: repoRoot, git_common_dir: gitCommonDir };
}

function ensureWorktreeExclude(gitCommonDir) {
  try {
    const infoDir = path.join(gitCommonDir, 'info');
    const excludePath = path.join(infoDir, 'exclude');
    fs.mkdirSync(infoDir, { recursive: true });
    let existing = '';
    if (fs.existsSync(excludePath)) {
      existing = fs.readFileSync(excludePath, 'utf8');
    }
    const lines = existing.split(/\r?\n/).map((l) => l.trim());
    if (!lines.includes(`${WORKTREE_DIR_NAME}/`) && !lines.includes(WORKTREE_DIR_NAME)) {
      const prefix = existing && !existing.endsWith('\n') ? '\n' : '';
      fs.appendFileSync(excludePath, `${prefix}${WORKTREE_DIR_NAME}/\n`, 'utf8');
    }
  } catch {
    /* non-fatal if exclude file is read-only */
  }
}

export function parseWorktreePorcelain(stdout) {
  const entries = [];
  let cur = null;
  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line) {
      if (cur && cur.path) entries.push(cur);
      cur = null;
      continue;
    }
    if (line.startsWith('worktree ')) {
      if (cur && cur.path) entries.push(cur);
      cur = {
        path: line.slice('worktree '.length).trim(),
        head: '',
        branch: '',
        detached: false,
        bare: false,
        prunable: false,
      };
      continue;
    }
    if (!cur) continue;
    if (line.startsWith('HEAD ')) {
      cur.head = line.slice('HEAD '.length).trim();
    } else if (line.startsWith('branch ')) {
      const ref = line.slice('branch '.length).trim();
      cur.branch = ref.replace(/^refs\/heads\//, '');
    } else if (line === 'detached') {
      cur.detached = true;
    } else if (line === 'bare') {
      cur.bare = true;
    } else if (line.startsWith('prunable')) {
      cur.prunable = true;
    }
  }
  if (cur && cur.path) entries.push(cur);
  return entries;
}

function extractAgentAndSlug(branch, dirName, managed) {
  const m = /^agent\/([^/]+)\/(.+)$/.exec(String(branch || ''));
  if (m) return { agent: m[1], slug: m[2] };
  if (managed && dirName) {
    const idx = dirName.indexOf('-');
    if (idx > 0 && idx < dirName.length - 1) {
      return { agent: dirName.slice(0, idx), slug: dirName.slice(idx + 1) };
    }
    return { agent: dirName, slug: '' };
  }
  return { agent: '', slug: '' };
}

export async function listWorktrees(repoHint, { env = process.env } = {}) {
  const ctx = await resolveGitContext(repoHint, env);
  if (!ctx.is_git) {
    return { ok: true, is_git: false, repo_root: '', base_branch: '', worktrees: [] };
  }

  const listRes = await execGit(['worktree', 'list', '--porcelain'], ctx.repo_root, { env });
  if (!listRes.ok) {
    return { ok: true, is_git: false, repo_root: ctx.repo_root, base_branch: '', worktrees: [] };
  }

  const parsed = parseWorktreePorcelain(listRes.stdout);
  const managedRoot = path.join(ctx.repo_root, WORKTREE_DIR_NAME);
  const normManagedRoot = normPathForCompare(managedRoot);
  const normRepoRoot = normPathForCompare(ctx.repo_root);

  const mainEntry = parsed.find((w, i) => i === 0 || normPathForCompare(w.path) === normRepoRoot) || parsed[0] || null;
  let baseBranch = mainEntry?.branch || '';
  if (!baseBranch) {
    const sym = await execGit(['symbolic-ref', '--short', 'HEAD'], ctx.repo_root, { env });
    baseBranch = sym.ok && sym.stdout.trim() ? sym.stdout.trim() : 'HEAD';
  }

  const worktrees = await Promise.all(
    parsed.map(async (entry, idx) => {
      const wtAbs = path.resolve(entry.path);
      const normWt = normPathForCompare(wtAbs);
      const normParent = normPathForCompare(path.dirname(wtAbs));
      const isMain = idx === 0 || normWt === normRepoRoot;
      const managed = !isMain && normParent === normManagedRoot;
      const dirName = path.basename(wtAbs);
      const id = isMain
        ? 'main'
        : managed
          ? dirName
          : `ext-${crypto.createHash('sha256').update(normWt).digest('hex').slice(0, 10)}`;
      const branch = entry.branch || (entry.detached ? '(detached)' : '');
      const { agent, slug } = extractAgentAndSlug(entry.branch, dirName, managed);

      let dirtyCount = 0;
      if (fs.existsSync(wtAbs)) {
        const st = await execGit(['status', '--porcelain'], wtAbs, { env });
        if (st.ok && st.stdout) {
          dirtyCount = st.stdout.split(/\r?\n/).filter((l) => l.trim().length > 0).length;
        }
      }

      let ahead = 0;
      let behind = 0;
      if (!isMain && entry.head && baseBranch && baseBranch !== 'HEAD' && entry.branch !== baseBranch) {
        const ab = await execGit(['rev-list', '--left-right', '--count', `${baseBranch}...${entry.head}`], ctx.repo_root, { env });
        if (ab.ok && ab.stdout.trim()) {
          const parts = ab.stdout.trim().split(/\s+/);
          if (parts.length >= 2) {
            behind = Number(parts[0]) || 0;
            ahead = Number(parts[1]) || 0;
          }
        }
      }

      return {
        id,
        path: wtAbs,
        branch,
        head: entry.head ? entry.head.slice(0, 12) : '',
        is_main: isMain,
        managed,
        dirty_count: dirtyCount,
        ahead,
        behind,
        agent,
        slug,
        base_branch: baseBranch,
      };
    }),
  );

  return {
    ok: true,
    is_git: true,
    repo_root: ctx.repo_root,
    base_branch: baseBranch,
    worktrees,
  };
}

export async function createWorktree(repoHint, { agent, slug, base_branch = '' } = {}, { env = process.env } = {}) {
  const cleanAgent = validateSlug(agent, 'agent').toLowerCase();
  const cleanSlug = validateSlug(slug, 'slug').toLowerCase();
  const cleanBase = validateBaseBranch(base_branch);

  const ctx = await resolveGitContext(repoHint, env);
  if (!ctx.is_git) {
    throw statusError(400, 'Workspace is not a git repository');
  }

  const headCheck = await execGit(['rev-parse', '--verify', 'HEAD'], ctx.repo_root, { env });
  if (!headCheck.ok) {
    throw statusError(400, 'Git repository has no commits yet; make an initial commit before creating worktrees');
  }

  let baseRef = 'HEAD';
  if (cleanBase) {
    const verifyBase = await execGit(['rev-parse', '--verify', `${cleanBase}^{commit}`], ctx.repo_root, { env });
    if (!verifyBase.ok) {
      throw statusError(400, `Base branch or ref '${cleanBase}' does not exist`);
    }
    baseRef = cleanBase;
  } else {
    const sym = await execGit(['symbolic-ref', '--short', 'HEAD'], ctx.repo_root, { env });
    if (sym.ok && sym.stdout.trim()) baseRef = sym.stdout.trim();
  }

  const managedRoot = path.resolve(ctx.repo_root, WORKTREE_DIR_NAME);
  const id = `${cleanAgent}-${cleanSlug}`;
  const wtPath = path.resolve(managedRoot, id);
  if (normPathForCompare(path.dirname(wtPath)) !== normPathForCompare(managedRoot)) {
    throw statusError(400, 'Invalid worktree target path');
  }
  const branchName = `agent/${cleanAgent}/${cleanSlug}`;

  if (fs.existsSync(wtPath)) {
    throw statusError(409, `Worktree '${id}' already exists`);
  }
  const refCheck = await execGit(['show-ref', '--verify', '--quiet', `refs/heads/${branchName}`], ctx.repo_root, { env });
  if (refCheck.ok) {
    throw statusError(409, `Branch '${branchName}' already exists`);
  }

  ensureWorktreeExclude(ctx.git_common_dir);
  fs.mkdirSync(managedRoot, { recursive: true });

  const addRes = await execGit(['worktree', 'add', '-b', branchName, wtPath, baseRef], ctx.repo_root, { env });
  if (!addRes.ok) {
    throw statusError(500, `Failed to create worktree: ${(addRes.stderr || addRes.stdout || 'unknown git error').trim()}`);
  }

  const listing = await listWorktrees(ctx.repo_root, { env });
  const created = listing.worktrees.find((w) => w.id === id) || {
    id,
    path: wtPath,
    branch: branchName,
    head: '',
    is_main: false,
    managed: true,
    dirty_count: 0,
    ahead: 0,
    behind: 0,
    agent: cleanAgent,
    slug: cleanSlug,
    base_branch: baseRef,
  };
  return { ok: true, worktree: created, base_branch: baseRef };
}

export async function getWorktreeDiff(repoHint, rawId, { base_branch = '' } = {}, { env = process.env } = {}) {
  const id = validateWorktreeId(rawId);
  const cleanBase = validateBaseBranch(base_branch);
  const listing = await listWorktrees(repoHint, { env });
  if (!listing.is_git) {
    throw statusError(400, 'Workspace is not a git repository');
  }
  const wt = listing.worktrees.find((w) => w.id === id);
  if (!wt) {
    throw statusError(404, `Worktree '${id}' not found`);
  }

  const targetBase = cleanBase || listing.base_branch || 'HEAD';
  let diffRef = 'HEAD';
  if (!wt.is_main && targetBase && targetBase !== wt.branch) {
    const mb = await execGit(['merge-base', targetBase, 'HEAD'], wt.path, { env });
    diffRef = mb.ok && mb.stdout.trim() ? mb.stdout.trim() : targetBase;
  }

  const [numstatRes, diffRes] = await Promise.all([
    execGit(['diff', '--numstat', diffRef], wt.path, { env }),
    execGit(['diff', diffRef], wt.path, { env, maxBuffer: 4 * 1024 * 1024 }),
  ]);

  let filesChanged = 0;
  let additions = 0;
  let deletions = 0;
  if (numstatRes.ok && numstatRes.stdout) {
    for (const line of numstatRes.stdout.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const parts = line.split('\t');
      if (parts.length < 3) continue;
      filesChanged += 1;
      const add = Number(parts[0]);
      const del = Number(parts[1]);
      if (Number.isFinite(add)) additions += add;
      if (Number.isFinite(del)) deletions += del;
    }
  }

  let diffText = diffRes.ok ? diffRes.stdout : '';
  let truncated = false;
  if (Buffer.byteLength(diffText, 'utf8') > MAX_DIFF_BYTES) {
    diffText = Buffer.from(diffText, 'utf8').subarray(0, MAX_DIFF_BYTES).toString('utf8');
    truncated = true;
  }

  return {
    ok: true,
    id: wt.id,
    branch: wt.branch,
    base_branch: targetBase,
    diff: diffText,
    truncated,
    files_changed: filesChanged,
    additions,
    deletions,
  };
}

export async function mergeWorktree(repoHint, rawId, { strategy = 'merge', remove_after = false } = {}, { env = process.env } = {}) {
  const id = validateWorktreeId(rawId);
  const cleanStrategy = String(strategy || 'merge').trim().toLowerCase();
  if (cleanStrategy !== 'merge' && cleanStrategy !== 'ff-only') {
    throw statusError(400, "strategy must be 'merge' or 'ff-only'");
  }

  const listing = await listWorktrees(repoHint, { env });
  if (!listing.is_git) {
    throw statusError(400, 'Workspace is not a git repository');
  }
  const wt = listing.worktrees.find((w) => w.id === id);
  if (!wt) {
    throw statusError(404, `Worktree '${id}' not found`);
  }
  if (wt.is_main) {
    throw statusError(400, 'Cannot merge the main worktree into itself');
  }
  if (!wt.branch || wt.branch === '(detached)') {
    throw statusError(400, `Worktree '${id}' is on a detached HEAD and has no branch to merge`);
  }

  const mergeArgs = cleanStrategy === 'ff-only' ? ['merge', '--ff-only', '--', wt.branch] : ['merge', '--no-edit', '--', wt.branch];
  const mergeRes = await execGit(mergeArgs, listing.repo_root, { env });
  if (!mergeRes.ok) {
    // Always abort any in-progress merge so the main working tree remains completely clean!
    const inMerge = await execGit(['rev-parse', '--verify', '-q', 'MERGE_HEAD'], listing.repo_root, { env });
    if (inMerge.ok || /CONFLICT|Automatic merge failed|unmerged/i.test(`${mergeRes.stdout}\n${mergeRes.stderr}`)) {
      await execGit(['merge', '--abort'], listing.repo_root, { env });
    }
    const detail = (mergeRes.stderr || mergeRes.stdout || 'Merge conflict detected').trim().slice(0, 600);
    return {
      ok: false,
      status: 409,
      conflict: true,
      id: wt.id,
      branch: wt.branch,
      base_branch: listing.base_branch,
      error: detail,
    };
  }

  let removed = false;
  if (remove_after === true && wt.managed) {
    try {
      const rm = await removeWorktree(listing.repo_root, wt.id, { force: false }, { env });
      removed = Boolean(rm.removed);
    } catch {
      removed = false;
    }
  }

  return {
    ok: true,
    id: wt.id,
    branch: wt.branch,
    base_branch: listing.base_branch,
    strategy: cleanStrategy,
    merged: true,
    removed,
    output: (mergeRes.stdout || '').trim().slice(0, 600),
  };
}

export async function removeWorktree(repoHint, rawId, { force = false } = {}, { env = process.env } = {}) {
  const id = validateWorktreeId(rawId);
  const listing = await listWorktrees(repoHint, { env });
  if (!listing.is_git) {
    throw statusError(400, 'Workspace is not a git repository');
  }
  const wt = listing.worktrees.find((w) => w.id === id);
  if (!wt) {
    throw statusError(404, `Worktree '${id}' not found`);
  }
  if (wt.is_main) {
    throw statusError(400, 'Cannot delete the main worktree');
  }
  if (!wt.managed) {
    throw statusError(403, `Only Agent Hub managed worktrees inside ${WORKTREE_DIR_NAME}/ can be removed`);
  }
  if (wt.dirty_count > 0 && !force) {
    throw statusError(409, `Worktree '${id}' has ${wt.dirty_count} uncommitted change(s); commit them or pass force=true`);
  }

  const rmArgs = ['worktree', 'remove', ...(force ? ['--force'] : []), wt.path];
  const rmRes = await execGit(rmArgs, listing.repo_root, { env });
  if (!rmRes.ok) {
    if (force) {
      fs.rmSync(wt.path, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
      await execGit(['worktree', 'prune'], listing.repo_root, { env });
    } else {
      throw statusError(409, `Failed to remove worktree: ${(rmRes.stderr || rmRes.stdout || 'git error').trim()}`);
    }
  }

  let branchDeleted = false;
  if (wt.branch && wt.branch !== '(detached)') {
    const delFlag = force ? '-D' : '-d';
    const brRes = await execGit(['branch', delFlag, '--', wt.branch], listing.repo_root, { env });
    branchDeleted = brRes.ok;
  }
  await execGit(['worktree', 'prune'], listing.repo_root, { env });

  return {
    ok: true,
    id: wt.id,
    branch: wt.branch,
    removed: true,
    branch_deleted: branchDeleted,
  };
}
