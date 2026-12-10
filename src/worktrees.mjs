// Git Worktree Isolation & Merge Manager (zero external dependencies, shell: false, 100% async I/O).
// Unifies Hub-managed worktrees (<repo>/.agent-hub-worktrees/<agent>-<slug> on agent/<agent>/<slug>)
// and runner-managed worktrees (<dataDir>/runners/<agentId>/worktree on ahub/<agentId>), with strict
// slug validation, untracked-aware byte-safe unified diffs, dirty-checked merge/squash/rebase/ff-only
// with automatic conflict abort, async worktree removal, and untouched clean worktree auto-pruning.

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

function statusError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}
import {
  MAX_DIFF_BYTES,
  execGit,
  parseNumstatZ,
  synthesizeUntrackedDiff,
  truncateUtf8Bytes,
} from './git.mjs';
import { loadProjectConfig, sanitizeSafeRelativePath } from './project-config.mjs';

export { MAX_DIFF_BYTES };
export const WORKTREE_DIR_NAME = '.agent-hub-worktrees';
export const SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,48}$/i;
export const WORKTREE_ID_RE = /^[a-z0-9][a-z0-9._-]{0,100}$/i;
export const BASE_BRANCH_RE = /^[a-z0-9][a-z0-9._/-]{0,120}$/i;

const IS_WIN = process.platform === 'win32';
const BOOTSTRAP_ENV_FILES = Object.freeze(['.env', '.env.local', '.env.development', '.env.test']);
const BOOTSTRAP_DEP_DIRS = Object.freeze(['node_modules', '.venv', 'venv']);

/**
 * Pure string-only worktree key detector (zero FS access).
 * - Paths containing `/.agent-hub-worktrees/<id>` (case-insensitive segment) -> `'hub:' + id.toLowerCase()`
 * - Paths containing `/runners/<id>/worktree` (case-insensitive segments) -> `'runner:' + id.toLowerCase()`
 * - Everything else -> `'main'`
 */
export function detectWorktreeKey(cwdPath) {
  if (!cwdPath || typeof cwdPath !== 'string') return 'main';
  const norm = cwdPath.trim().replace(/\\/g, '/');
  if (!norm) return 'main';
  const segments = norm.split('/').filter(Boolean);
  for (let i = 0; i < segments.length; i++) {
    if (segments[i].toLowerCase() === WORKTREE_DIR_NAME && i + 1 < segments.length) {
      const id = segments[i + 1];
      if (WORKTREE_ID_RE.test(id) && !id.includes('..')) {
        return `hub:${id.toLowerCase()}`;
      }
    }
  }
  for (let i = 0; i < segments.length; i++) {
    if (
      segments[i].toLowerCase() === 'runners' &&
      i + 2 < segments.length &&
      segments[i + 2].toLowerCase() === 'worktree'
    ) {
      const id = segments[i + 1];
      if (WORKTREE_ID_RE.test(id) && !id.includes('..')) {
        return `runner:${id.toLowerCase()}`;
      }
    }
  }
  return 'main';
}

function matchSimpleGlob(pattern, candidate) {
  // Linear-time iterative glob matcher (no backtracking/ReDoS):
  // supports '**' (cross-segment), '*' (single segment), and '?' (single non-slash char).
  const patSegs = String(pattern || '').split('/');
  const candSegs = String(candidate || '').split('/');

  const matchSegment = (pSeg, cSeg) => {
    let pi = 0;
    let ci = 0;
    let starPi = -1;
    let starCi = -1;
    while (ci < cSeg.length) {
      if (pi < pSeg.length && (pSeg[pi] === '?' || pSeg[pi] === cSeg[ci])) {
        pi += 1;
        ci += 1;
      } else if (pi < pSeg.length && pSeg[pi] === '*') {
        starPi = pi;
        starCi = ci;
        pi += 1;
      } else if (starPi !== -1) {
        pi = starPi + 1;
        starCi += 1;
        ci = starCi;
      } else {
        return false;
      }
    }
    while (pi < pSeg.length && pSeg[pi] === '*') pi += 1;
    return pi === pSeg.length;
  };

  let pi = 0;
  let ci = 0;
  let dblPi = -1;
  let dblCi = -1;
  while (ci < candSegs.length) {
    if (pi < patSegs.length && patSegs[pi] === '**') {
      dblPi = pi;
      dblCi = ci;
      pi += 1;
    } else if (pi < patSegs.length && matchSegment(patSegs[pi], candSegs[ci])) {
      pi += 1;
      ci += 1;
    } else if (dblPi !== -1) {
      pi = dblPi + 1;
      dblCi += 1;
      ci = dblCi;
    } else {
      return false;
    }
  }
  while (pi < patSegs.length && patSegs[pi] === '**') pi += 1;
  return pi === patSegs.length;
}

async function hasNoSymlinkSegments(baseDir, relPosix) {
  const segs = String(relPosix || '').split('/').filter(Boolean);
  let cur = baseDir;
  for (const seg of segs) {
    cur = path.join(cur, seg);
    try {
      const st = await fs.lstat(cur);
      if (st.isSymbolicLink()) return false;
    } catch (err) {
      if (err?.code === 'ENOENT') return true;
      return false;
    }
  }
  return true;
}

async function isStrictChildPath(targetPath, rootPath) {
  const [normTarget, normRoot] = await Promise.all([
    normPathForCompare(targetPath),
    normPathForCompare(rootPath),
  ]);
  const rootPrefix = normRoot.endsWith(path.sep) ? normRoot : `${normRoot}${path.sep}`;
  return normTarget !== normRoot && normTarget.startsWith(rootPrefix);
}

export async function bootstrapWorktree(repoRoot, wtPath, env = process.env, gitCommonDir = '') {
  const copied = [];
  const linked = [];
  const excludeNeeded = [];

  // Load optional repo-level config (agent-hub.json / t3.json / .worktreeinclude) non-fatally
  let projectConfig = null;
  try {
    projectConfig = loadProjectConfig(repoRoot);
  } catch {
    projectConfig = null;
  }

  const copyEntries = [];
  const copySeen = new Set();
  for (const raw of [...BOOTSTRAP_ENV_FILES, ...(projectConfig?.worktree?.copyIgnored || [])]) {
    const safe = sanitizeSafeRelativePath(String(raw ?? ''), { allowWildcards: true, allowTrailingSlash: false });
    if (!safe || copySeen.has(safe)) continue;
    copySeen.add(safe);
    copyEntries.push(safe);
  }

  // Expand any wildcard entries strictly against untracked/ignored files inside repoRoot
  const concreteFiles = [];
  const concreteFileSeen = new Set();
  const wildcardPatterns = [];
  for (const entry of copyEntries) {
    if (/[*?[\]{}]/.test(entry)) {
      wildcardPatterns.push(entry);
    } else if (!concreteFileSeen.has(entry)) {
      concreteFileSeen.add(entry);
      concreteFiles.push(entry);
    }
  }

  if (wildcardPatterns.length > 0) {
    try {
      const [ignoredUntracked, otherUntracked] = await Promise.all([
        execGit(['ls-files', '--others', '--ignored', '--exclude-standard', '-z'], repoRoot, { env }),
        execGit(['ls-files', '--others', '--exclude-standard', '-z'], repoRoot, { env }),
      ]);
      const candidates = new Set();
      for (const res of [ignoredUntracked, otherUntracked]) {
        if (!res.ok || !res.stdout) continue;
        for (const item of res.stdout.split('\0')) {
          if (!item) continue;
          const safe = sanitizeSafeRelativePath(item, { allowWildcards: false, allowTrailingSlash: false });
          if (safe) candidates.add(safe);
        }
      }
      let wildcardHits = 0;
      for (const cand of candidates) {
        if (wildcardHits >= 100) break;
        if (concreteFileSeen.has(cand)) continue;
        if (wildcardPatterns.some((pat) => matchSimpleGlob(pat, cand))) {
          concreteFileSeen.add(cand);
          concreteFiles.push(cand);
          wildcardHits += 1;
        }
      }
    } catch {
      /* best-effort non-fatal */
    }
  }

  // 1. Copy untracked regular local files (never follow symlinks, never escape repoRoot, never overwrite tracked/existing)
  for (const rel of concreteFiles) {
    try {
      const safeRel = sanitizeSafeRelativePath(rel, { allowWildcards: false, allowTrailingSlash: false });
      if (!safeRel) continue;
      const src = path.resolve(repoRoot, safeRel);
      const dst = path.resolve(wtPath, safeRel);
      if (!(await isStrictChildPath(src, repoRoot)) || !(await isStrictChildPath(dst, wtPath))) continue;
      if (!(await hasNoSymlinkSegments(repoRoot, safeRel))) continue;
      const srcStat = await fs.lstat(src);
      if (!srcStat.isFile() || srcStat.isSymbolicLink()) continue;
      const tracked = await execGit(['ls-files', '--error-unmatch', '--', safeRel], repoRoot, { env });
      if (tracked.ok) continue;
      let dstExists = false;
      try {
        await fs.lstat(dst);
        dstExists = true;
      } catch {
        dstExists = false;
      }
      if (dstExists) continue;
      const dstDir = path.dirname(dst);
      if (dstDir !== wtPath) {
        const parentRel = safeRel.split('/').slice(0, -1).join('/');
        if (parentRel && !(await hasNoSymlinkSegments(wtPath, parentRel))) continue;
        await fs.mkdir(dstDir, { recursive: true });
      }
      await fs.copyFile(src, dst, fs.constants.COPYFILE_EXCL);
      copied.push(safeRel);
    } catch {
      /* best-effort non-fatal */
    }
  }

  // 2. Link git-ignored dependency / shared directories (NTFS junction on Windows, dir symlink on POSIX)
  const sharedDirs = [];
  const sharedDirSeen = new Set();
  for (const raw of [...BOOTSTRAP_DEP_DIRS, ...(projectConfig?.worktree?.sharedDirectories || [])]) {
    const safe = sanitizeSafeRelativePath(String(raw ?? ''), { allowWildcards: false, allowTrailingSlash: true });
    if (!safe || sharedDirSeen.has(safe)) continue;
    sharedDirSeen.add(safe);
    sharedDirs.push(safe);
  }

  for (const rel of sharedDirs) {
    try {
      const src = path.resolve(repoRoot, rel);
      const dst = path.resolve(wtPath, rel);
      if (!(await isStrictChildPath(src, repoRoot)) || !(await isStrictChildPath(dst, wtPath))) continue;
      if (!(await hasNoSymlinkSegments(repoRoot, rel))) continue;
      const srcStat = await fs.lstat(src);
      if (!srcStat.isDirectory() || srcStat.isSymbolicLink()) continue;
      const ignored = await execGit(['check-ignore', '-q', '--', rel], repoRoot, { env });
      if (!ignored.ok) continue;
      let dstExists = false;
      try {
        await fs.lstat(dst);
        dstExists = true;
      } catch {
        dstExists = false;
      }
      if (dstExists) continue;
      const dstDir = path.dirname(dst);
      if (dstDir !== wtPath) {
        const parentRel = rel.split('/').slice(0, -1).join('/');
        if (parentRel && !(await hasNoSymlinkSegments(wtPath, parentRel))) continue;
        await fs.mkdir(dstDir, { recursive: true });
      }
      await fs.symlink(src, dst, IS_WIN ? 'junction' : 'dir');
      linked.push(rel);
      // On POSIX, .gitignore trailing-slash rules like "node_modules/" ignore real directories
      // but NOT symlinks (S_IFLNK), leaving newly bootstrapped worktrees dirty. Add a root-anchored
      // non-trailing-slash rule ("/<rel>") to .git/info/exclude when git still reports it unignored.
      if (gitCommonDir) {
        const wtIgnored = await execGit(['check-ignore', '-q', '--', rel], wtPath, { env });
        if (!wtIgnored.ok) {
          excludeNeeded.push(`/${rel}`);
        }
      }
    } catch {
      /* best-effort non-fatal */
    }
  }

  if (gitCommonDir && excludeNeeded.length) {
    await ensureInfoExcludeEntries(gitCommonDir, excludeNeeded);
  }

  return { copied, linked };
}

async function pathExists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

function stripTrailingPathSeps(normalized, resolved) {
  let end = normalized.length;
  while (end > 0) {
    const ch = normalized.charCodeAt(end - 1);
    if (ch !== 47 && ch !== 92) break;
    end -= 1;
  }
  const trailingCount = normalized.length - end;
  if (trailingCount <= 1 || /^[A-Za-z]:\\$/.test(resolved)) {
    return normalized;
  }
  return end === 0 ? normalized[0] : normalized.slice(0, end);
}

async function normPathForCompare(p) {
  let resolved = path.resolve(String(p || ''));
  try {
    resolved = await fs.realpath(resolved);
  } catch {
    /* path may not exist yet */
  }
  const trimmed = stripTrailingPathSeps(path.normalize(resolved), resolved);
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

async function resolveGitContext(repoHint, env = process.env) {
  const candidate = repoHint && String(repoHint).trim() ? path.resolve(String(repoHint).trim()) : process.cwd();
  if (!(await pathExists(candidate))) {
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

async function ensureInfoExcludeEntries(gitCommonDir, entries = []) {
  try {
    if (!gitCommonDir || !entries.length) return;
    const infoDir = path.join(gitCommonDir, 'info');
    const excludePath = path.join(infoDir, 'exclude');
    await fs.mkdir(infoDir, { recursive: true });
    let existing = '';
    try {
      existing = await fs.readFile(excludePath, 'utf8');
    } catch {
      existing = '';
    }
    const lines = new Set(existing.split(/\r?\n/).map((l) => l.trim()));
    const toAdd = [];
    for (const raw of entries) {
      const entry = String(raw || '').trim();
      if (!entry) continue;
      const bare = entry.replace(/^\/+|\/+$/g, '');
      const hasMatch = entry.endsWith('/')
        ? lines.has(entry) || lines.has(bare) || lines.has(`/${bare}`) || lines.has(`/${bare}/`)
        : lines.has(entry) || lines.has(bare);
      if (!hasMatch) {
        lines.add(entry);
        toAdd.push(entry);
      }
    }
    if (toAdd.length) {
      const prefix = existing && !existing.endsWith('\n') ? '\n' : '';
      await fs.appendFile(excludePath, `${prefix}${toAdd.join('\n')}\n`, 'utf8');
    }
  } catch {
    /* non-fatal if exclude file is read-only */
  }
}

async function ensureWorktreeExclude(gitCommonDir) {
  await ensureInfoExcludeEntries(gitCommonDir, [`${WORKTREE_DIR_NAME}/`]);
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

function extractAgentAndSlug(branch, dirName, source, runnerAgentId = '') {
  const mAgent = /^agent\/([^/]+)\/(.+)$/.exec(String(branch || ''));
  if (mAgent) return { agent: mAgent[1], slug: mAgent[2] };
  const mAhub = /^ahub\/([^/]+)$/.exec(String(branch || ''));
  if (mAhub) return { agent: mAhub[1], slug: 'runner' };
  if (source === 'runner' && runnerAgentId) {
    return { agent: runnerAgentId, slug: 'runner' };
  }
  if (source === 'hub' && dirName) {
    const idx = dirName.indexOf('-');
    if (idx > 0 && idx < dirName.length - 1) {
      return { agent: dirName.slice(0, idx), slug: dirName.slice(idx + 1) };
    }
    return { agent: dirName, slug: '' };
  }
  return { agent: '', slug: '' };
}

async function detectRunnerWorktree(wtAbs, entry, normRunnersRoot) {
  if (path.basename(wtAbs).toLowerCase() !== 'worktree') return null;
  const agentDir = path.dirname(wtAbs);
  const runnersDir = path.dirname(agentDir);
  if (path.basename(runnersDir).toLowerCase() !== 'runners') return null;
  const rawAgentId = path.basename(agentDir);
  if (!SLUG_RE.test(rawAgentId) || rawAgentId.includes('..')) return null;

  if (normRunnersRoot) {
    const normCurRunners = await normPathForCompare(runnersDir);
    if (normCurRunners === normRunnersRoot) {
      return { agentId: rawAgentId };
    }
  }
  if (/^ahub\//i.test(String(entry.branch || ''))) {
    return { agentId: rawAgentId };
  }
  if (entry.detached) {
    const dataCandidate = path.dirname(runnersDir);
    const [hasDb, hasLegacyDb, hasTok] = await Promise.all([
      pathExists(path.join(dataCandidate, 'hub.sqlite')),
      pathExists(path.join(dataCandidate, 'hub.db')),
      pathExists(path.join(dataCandidate, 'secret.token')),
    ]);
    if (hasDb || hasLegacyDb || hasTok) {
      return { agentId: rawAgentId };
    }
  }
  return null;
}

async function countDirtyEntries(wtPath, env) {
  if (!(await pathExists(wtPath))) return 0;
  const st = await execGit(['status', '--porcelain', '-z'], wtPath, { env });
  if (!st.ok || !st.stdout) return 0;
  const tokens = st.stdout.split('\0');
  let count = 0;
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (!tok) continue;
    count += 1;
    // Porcelain v1 -z emits an extra NUL-terminated origPath for renames/copies (R or C in XY)
    if (tok.length >= 2 && (tok[0] === 'R' || tok[0] === 'C' || tok[1] === 'R' || tok[1] === 'C')) {
      i += 1;
    }
  }
  return count;
}

export async function listWorktrees(repoHint, { env = process.env, dataDir = '' } = {}) {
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
  const [normManagedRoot, normRepoRoot, normRunnersRoot] = await Promise.all([
    normPathForCompare(managedRoot),
    normPathForCompare(ctx.repo_root),
    dataDir ? normPathForCompare(path.join(path.resolve(String(dataDir)), 'runners')) : Promise.resolve(''),
  ]);

  const mainEntry = parsed[0] || null;
  let baseBranch = mainEntry?.branch || '';
  if (!baseBranch) {
    const sym = await execGit(['symbolic-ref', '--short', 'HEAD'], ctx.repo_root, { env });
    baseBranch = sym.ok && sym.stdout.trim() ? sym.stdout.trim() : 'HEAD';
  }

  const usedIds = new Set();
  const worktrees = await Promise.all(
    parsed.map(async (entry, idx) => {
      const wtAbs = path.resolve(entry.path);
      const [normWt, normParent] = await Promise.all([
        normPathForCompare(wtAbs),
        normPathForCompare(path.dirname(wtAbs)),
      ]);
      const isMain = idx === 0;
      const isHubManaged = !isMain && normParent === normManagedRoot;
      const runnerMatch = !isMain && !isHubManaged ? await detectRunnerWorktree(wtAbs, entry, normRunnersRoot) : null;
      const isRunnerManaged = Boolean(runnerMatch);
      const managed = isHubManaged || isRunnerManaged;
      const source = isMain ? 'main' : isHubManaged ? 'hub' : isRunnerManaged ? 'runner' : 'external';
      const dirName = path.basename(wtAbs);

      let id;
      if (isMain) {
        id = 'main';
      } else if (isHubManaged) {
        id = dirName;
      } else if (isRunnerManaged) {
        id = `runner-${runnerMatch.agentId.toLowerCase()}`;
      } else {
        id = `ext-${crypto.createHash('sha256').update(normWt).digest('hex').slice(0, 10)}`;
      }
      if (usedIds.has(id)) {
        id = `${id}-${crypto.createHash('sha256').update(normWt).digest('hex').slice(0, 6)}`;
      }
      usedIds.add(id);

      const branch = entry.branch || (entry.detached ? '(detached)' : '');
      const { agent, slug } = extractAgentAndSlug(entry.branch, dirName, source, runnerMatch?.agentId || '');

      const dirtyCount = await countDirtyEntries(wtAbs, env);

      let ahead = 0;
      let behind = 0;
      if (!isMain && entry.head && baseBranch && baseBranch !== 'HEAD' && entry.branch !== baseBranch) {
        const ab = await execGit(['rev-list', '--left-right', '--count', `${baseBranch}...${entry.head}`], ctx.repo_root, {
          env,
        });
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
        source,
        prunable: Boolean(entry.prunable),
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

export async function createWorktree(
  repoHint,
  { agent, slug, base_branch = '', bootstrap = true } = {},
  { env = process.env, dataDir = '' } = {},
) {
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
  const [normWtParent, normManagedRoot] = await Promise.all([
    normPathForCompare(path.dirname(wtPath)),
    normPathForCompare(managedRoot),
  ]);
  if (normWtParent !== normManagedRoot) {
    throw statusError(400, 'Invalid worktree target path');
  }
  const branchName = `agent/${cleanAgent}/${cleanSlug}`;

  if (await pathExists(wtPath)) {
    throw statusError(409, `Worktree '${id}' already exists`);
  }
  const refCheck = await execGit(['show-ref', '--verify', '--quiet', `refs/heads/${branchName}`], ctx.repo_root, { env });
  if (refCheck.ok) {
    throw statusError(409, `Branch '${branchName}' already exists`);
  }

  await ensureWorktreeExclude(ctx.git_common_dir);
  await fs.mkdir(managedRoot, { recursive: true });

  const addRes = await execGit(['worktree', 'add', '-b', branchName, wtPath, baseRef], ctx.repo_root, { env });
  if (!addRes.ok) {
    throw statusError(500, `Failed to create worktree: ${(addRes.stderr || addRes.stdout || 'unknown git error').trim()}`);
  }

  const bootstrapped =
    bootstrap !== false ? await bootstrapWorktree(ctx.repo_root, wtPath, env, ctx.git_common_dir) : { copied: [], linked: [] };

  const listing = await listWorktrees(ctx.repo_root, { env, dataDir });
  const created = listing.worktrees.find((w) => w.id === id) || {
    id,
    path: wtPath,
    branch: branchName,
    head: '',
    is_main: false,
    managed: true,
    source: 'hub',
    prunable: false,
    dirty_count: 0,
    ahead: 0,
    behind: 0,
    agent: cleanAgent,
    slug: cleanSlug,
    base_branch: baseRef,
  };
  return { ok: true, worktree: created, base_branch: baseRef, bootstrapped };
}

export async function getWorktreeDiff(
  repoHint,
  rawId,
  { base_branch = '', maxBytes = MAX_DIFF_BYTES } = {},
  { env = process.env, dataDir = '' } = {},
) {
  const id = validateWorktreeId(rawId);
  const cleanBase = validateBaseBranch(base_branch);
  const listing = await listWorktrees(repoHint, { env, dataDir });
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

  const [numstatRes, diffRes, untrackedRes] = await Promise.all([
    execGit(['diff', '--numstat', '-z', diffRef], wt.path, { env }),
    execGit(['-c', 'core.quotepath=false', 'diff', '--no-color', diffRef], wt.path, { env, maxBuffer: 8 * 1024 * 1024 }),
    execGit(['ls-files', '--others', '--exclude-standard', '-z'], wt.path, { env }),
  ]);

  let filesChanged = 0;
  let additions = 0;
  let deletions = 0;
  if (numstatRes.ok && numstatRes.stdout) {
    const numMap = parseNumstatZ(numstatRes.stdout);
    for (const stat of numMap.values()) {
      filesChanged += 1;
      additions += stat.additions;
      deletions += stat.deletions;
    }
  }

  const diffParts = [];
  if (diffRes.ok && diffRes.stdout) {
    diffParts.push(diffRes.stdout);
  }

  const untrackedFiles = untrackedRes.ok && untrackedRes.stdout ? untrackedRes.stdout.split('\0').filter(Boolean) : [];
  let synthBudget = Math.max(maxBytes * 2, MAX_DIFF_BYTES);
  for (const relPath of untrackedFiles) {
    filesChanged += 1;
    if (synthBudget > 0) {
      const synth = await synthesizeUntrackedDiff(wt.path, relPath, { maxBytes: synthBudget });
      additions += synth.additions;
      if (synth.rawDiff) {
        diffParts.push(synth.rawDiff);
        synthBudget -= Buffer.byteLength(synth.rawDiff, 'utf8');
      }
    }
  }

  const combinedDiff = diffParts.filter(Boolean).join('\n').replace(/\n{2,}diff --git /g, '\ndiff --git ');
  const { text: diffText, truncated } = truncateUtf8Bytes(combinedDiff, maxBytes);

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
    untracked_count: untrackedFiles.length,
  };
}

async function assertMainRepoCleanForMerge(repoRoot, env) {
  const [mergeHead, rebaseHead, dirtyCount] = await Promise.all([
    execGit(['rev-parse', '--verify', '-q', 'MERGE_HEAD'], repoRoot, { env }),
    execGit(['rev-parse', '--verify', '-q', 'REBASE_HEAD'], repoRoot, { env }),
    countDirtyEntries(repoRoot, env),
  ]);
  if (mergeHead.ok) {
    throw statusError(409, 'Main repository already has an in-progress merge; resolve or abort it first');
  }
  if (rebaseHead.ok) {
    throw statusError(409, 'Main repository already has an in-progress rebase; resolve or abort it first');
  }
  if (dirtyCount > 0) {
    throw statusError(
      409,
      `Main repository working tree has ${dirtyCount} uncommitted change(s); commit, stash, or discard them before merging`,
    );
  }
}

export async function mergeWorktree(
  repoHint,
  rawId,
  { strategy = 'merge', remove_after = false, message = '' } = {},
  { env = process.env, dataDir = '' } = {},
) {
  const id = validateWorktreeId(rawId);
  const cleanStrategy = String(strategy || 'merge').trim().toLowerCase();
  if (!['merge', 'ff-only', 'squash', 'rebase'].includes(cleanStrategy)) {
    throw statusError(400, "strategy must be 'merge', 'ff-only', 'squash', or 'rebase'");
  }

  const listing = await listWorktrees(repoHint, { env, dataDir });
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

  // Always validate main repo cleanliness before attempting any merge strategy
  await assertMainRepoCleanForMerge(listing.repo_root, env);

  let output = '';

  if (cleanStrategy === 'merge' || cleanStrategy === 'ff-only') {
    const mergeArgs =
      cleanStrategy === 'ff-only' ? ['merge', '--ff-only', '--', wt.branch] : ['merge', '--no-edit', '--', wt.branch];
    const mergeRes = await execGit(mergeArgs, listing.repo_root, { env });
    if (!mergeRes.ok) {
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
        strategy: cleanStrategy,
        error: detail,
      };
    }
    output = (mergeRes.stdout || '').trim().slice(0, 600);
  } else if (cleanStrategy === 'squash') {
    const squashRes = await execGit(['merge', '--squash', '--', wt.branch], listing.repo_root, { env });
    if (!squashRes.ok) {
      // Main repo was verified 100% clean prior to squash; reset working tree + remove SQUASH_MSG cleanly
      await execGit(['reset', '--hard', 'HEAD'], listing.repo_root, { env });
      const gitDirRes = await execGit(['rev-parse', '--git-dir'], listing.repo_root, { env });
      if (gitDirRes.ok && gitDirRes.stdout.trim()) {
        const gd = path.isAbsolute(gitDirRes.stdout.trim())
          ? gitDirRes.stdout.trim()
          : path.resolve(listing.repo_root, gitDirRes.stdout.trim());
        await fs.rm(path.join(gd, 'SQUASH_MSG'), { force: true }).catch(() => {});
      }
      await execGit(['clean', '-fd'], listing.repo_root, { env });
      const detail = (squashRes.stderr || squashRes.stdout || 'Squash merge conflict detected').trim().slice(0, 600);
      return {
        ok: false,
        status: 409,
        conflict: true,
        id: wt.id,
        branch: wt.branch,
        base_branch: listing.base_branch,
        strategy: cleanStrategy,
        error: detail,
      };
    }

    const stagedCheck = await execGit(['diff', '--cached', '--quiet'], listing.repo_root, { env });
    if (!stagedCheck.ok) {
      const commitMsg =
        String(message || '').trim() || `Squash merge '${wt.branch}' into ${listing.base_branch || 'HEAD'}`;
      const commitRes = await execGit(['commit', '-m', commitMsg], listing.repo_root, { env });
      if (!commitRes.ok) {
        await execGit(['reset', '--hard', 'HEAD'], listing.repo_root, { env });
        throw statusError(500, `Squash commit failed: ${(commitRes.stderr || commitRes.stdout || 'unknown error').trim()}`);
      }
      output = `${squashRes.stdout}\n${commitRes.stdout}`.trim().slice(0, 600);
    } else {
      output = (squashRes.stdout || 'Already up to date.').trim().slice(0, 600);
    }
  } else if (cleanStrategy === 'rebase') {
    if (wt.dirty_count > 0) {
      throw statusError(409, `Worktree '${id}' has ${wt.dirty_count} uncommitted change(s); commit them before rebase merge`);
    }
    const targetBase = listing.base_branch || 'HEAD';
    const rebaseRes = await execGit(['rebase', '--', targetBase], wt.path, { env });
    if (!rebaseRes.ok) {
      await execGit(['rebase', '--abort'], wt.path, { env });
      const detail = (rebaseRes.stderr || rebaseRes.stdout || 'Rebase conflict detected').trim().slice(0, 600);
      return {
        ok: false,
        status: 409,
        conflict: true,
        id: wt.id,
        branch: wt.branch,
        base_branch: listing.base_branch,
        strategy: cleanStrategy,
        error: detail,
      };
    }
    const ffRes = await execGit(['merge', '--ff-only', '--', wt.branch], listing.repo_root, { env });
    if (!ffRes.ok) {
      const detail = (ffRes.stderr || ffRes.stdout || 'Fast-forward after rebase failed').trim().slice(0, 600);
      return {
        ok: false,
        status: 409,
        conflict: true,
        id: wt.id,
        branch: wt.branch,
        base_branch: listing.base_branch,
        strategy: cleanStrategy,
        error: detail,
      };
    }
    output = `${rebaseRes.stdout}\n${ffRes.stdout}`.trim().slice(0, 600);
  }

  let removed = false;
  if (remove_after === true && wt.managed) {
    try {
      const rm = await removeWorktree(
        listing.repo_root,
        wt.id,
        { force: false, forceBranchDelete: cleanStrategy === 'squash' },
        { env, dataDir },
      );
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
    output,
  };
}

export async function removeWorktree(
  repoHint,
  rawId,
  { force = false, forceBranchDelete = false } = {},
  { env = process.env, dataDir = '' } = {},
) {
  const id = validateWorktreeId(rawId);
  const listing = await listWorktrees(repoHint, { env, dataDir });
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
    throw statusError(
      403,
      `Only Agent Hub managed worktrees (${WORKTREE_DIR_NAME}/ or runner worktrees) can be removed`,
    );
  }
  if (wt.dirty_count > 0 && !force) {
    throw statusError(409, `Worktree '${id}' has ${wt.dirty_count} uncommitted change(s); commit them or pass force=true`);
  }

  const rmArgs = ['worktree', 'remove', ...(force ? ['--force'] : []), wt.path];
  const rmRes = await execGit(rmArgs, listing.repo_root, { env });
  if (!rmRes.ok) {
    if (force) {
      await fs.rm(wt.path, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
      await execGit(['worktree', 'prune'], listing.repo_root, { env });
    } else {
      throw statusError(409, `Failed to remove worktree: ${(rmRes.stderr || rmRes.stdout || 'git error').trim()}`);
    }
  }

  let branchDeleted = false;
  if (wt.branch && wt.branch !== '(detached)') {
    const delFlag = force || forceBranchDelete ? '-D' : '-d';
    const brRes = await execGit(['branch', delFlag, '--', wt.branch], listing.repo_root, { env });
    branchDeleted = brRes.ok;
  }
  await execGit(['worktree', 'prune'], listing.repo_root, { env });

  return {
    ok: true,
    id: wt.id,
    branch: wt.branch,
    source: wt.source,
    removed: true,
    branch_deleted: branchDeleted,
  };
}

async function hasUnpushedCommits(wt, env) {
  if (!wt.branch || wt.branch === '(detached)') return false;
  // Check if branch has an upstream and is ahead of it
  const up = await execGit(['rev-list', '--count', '@{u}..HEAD'], wt.path, { env });
  if (up.ok && Number(up.stdout.trim()) > 0) return true;
  return false;
}

/**
 * Automatically prune untouched clean managed worktrees while preserving dirty worktrees
 * or branches that have commits ahead of base / unpushed commits.
 */
export async function pruneCleanWorktrees(repoRoot, { env = process.env, dataDir = '', maxAgeMs = 0 } = {}) {
  const listing = await listWorktrees(repoRoot, { env, dataDir });
  if (!listing.is_git) {
    return { ok: true, is_git: false, repo_root: '', pruned: [], kept: [] };
  }

  const pruned = [];
  const kept = [];
  const now = Date.now();

  for (const wt of listing.worktrees) {
    if (wt.is_main || !wt.managed) continue;

    if (wt.dirty_count > 0) {
      kept.push({ id: wt.id, branch: wt.branch, reason: 'dirty' });
      continue;
    }
    if (wt.ahead > 0) {
      kept.push({ id: wt.id, branch: wt.branch, reason: 'commits_ahead' });
      continue;
    }
    if (!wt.prunable && (await pathExists(wt.path)) && (await hasUnpushedCommits(wt, env))) {
      kept.push({ id: wt.id, branch: wt.branch, reason: 'unpushed' });
      continue;
    }
    if (maxAgeMs > 0 && !wt.prunable) {
      try {
        const st = await fs.stat(wt.path);
        if (now - st.mtimeMs < maxAgeMs) {
          kept.push({ id: wt.id, branch: wt.branch, reason: 'recent' });
          continue;
        }
      } catch {
        /* proceed if missing */
      }
    }

    try {
      const res = await removeWorktree(listing.repo_root, wt.id, { force: wt.prunable }, { env, dataDir });
      pruned.push({ id: wt.id, branch: wt.branch, source: wt.source, branch_deleted: res.branch_deleted });
    } catch (err) {
      kept.push({ id: wt.id, branch: wt.branch, reason: err?.message || 'remove_failed' });
    }
  }

  await execGit(['worktree', 'prune'], listing.repo_root, { env });

  return {
    ok: true,
    is_git: true,
    repo_root: listing.repo_root,
    pruned,
    kept,
  };
}
