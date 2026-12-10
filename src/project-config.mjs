// Project Configuration (agent-hub.json / t3.json / .worktreeinclude) & Multi-Repo Workspace Discovery.
// Zero external dependencies (Node >= 22.13 built-ins only). All file/path inputs are strictly
// validated against traversal, drive letters, absolute paths, null bytes, and symlink escapes.

import fs from 'node:fs';
import path from 'node:path';

const MAX_CONFIG_FILE_BYTES = 256 * 1024;
const MAX_INCLUDE_FILE_BYTES = 64 * 1024;
const MAX_SCRIPTS = 32;
const MAX_DEFAULT_AGENTS = 12;
const MAX_COPY_IGNORED = 64;
const MAX_SHARED_DIRS = 32;
const MAX_IGNORE_REPOS = 64;
const MAX_RULES_CHARS = 8000;
const AGENT_HANDLE_RE = /^[a-z][a-z0-9_-]{0,31}$/i;

const SKIP_DISCOVERY_DIRS = new Set([
  '.git',
  'node_modules',
  '.agent-hub-worktrees',
  '.venv',
  'venv',
  'target',
  'dist',
  'build',
]);

function statusError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function isPathInsideRoot(targetPath, rootPath) {
  const isWin = process.platform === 'win32';
  const normTarget = isWin ? targetPath.toLowerCase() : targetPath;
  const normRoot = isWin ? rootPath.toLowerCase() : rootPath;
  const trimmedRoot = normRoot.replace(/[\\/]+$/, '');
  return normTarget === trimmedRoot || normTarget.startsWith(`${trimmedRoot}${path.sep}`);
}

/**
 * Validate a relative path entry for copyIgnored / sharedDirectories / .worktreeinclude / ignoreRepositories.
 * Strictly rejects absolute paths, leading slashes, Windows drive letters, null bytes, newlines,
 * `..` segments/substrings, `.` segments, and `.git` segments.
 * Returns normalized POSIX relative path string, or null when invalid.
 */
export function sanitizeSafeRelativePath(raw, { allowWildcards = false, allowTrailingSlash = false } = {}) {
  if (typeof raw !== 'string') return null;
  if (raw.includes('\0') || /[\r\n]/.test(raw)) return null;
  let trimmed = raw.trim();
  if (!trimmed || trimmed.length > 240) return null;

  // Reject Windows drive letters (e.g. C:\foo or C:foo) and UNC / root-anchored paths
  if (/^[A-Za-z]:/.test(trimmed)) return null;
  if (trimmed.startsWith('/') || trimmed.startsWith('\\') || trimmed.startsWith('~')) return null;

  // Normalize separators to POSIX
  let norm = trimmed.replace(/\\/g, '/');

  // Reject any parent traversal token outright
  if (norm.includes('..')) return null;

  if (allowTrailingSlash) {
    norm = norm.replace(/\/+$/, '');
  } else if (norm.endsWith('/')) {
    return null;
  }
  if (!norm) return null;

  if (!allowWildcards && /[*?[\]{}]/.test(norm)) return null;

  const segments = norm.split('/');
  const cleanSegs = [];
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') return null;
    if (seg.toLowerCase() === '.git') return null;
    if (/[\x00-\x1f\x7f]/.test(seg)) return null;
    cleanSegs.push(seg);
  }
  if (cleanSegs.length === 0) return null;
  return cleanSegs.join('/');
}

function normalizeWorktreeMode(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === 'local') return 'local';
  if (s === 'worktree' || s === 'new-worktree' || s === 'isolated') return 'worktree';
  if (s === 'auto') return 'auto';
  return 'auto';
}

function sanitizePreviewUrl(raw) {
  if (typeof raw !== 'string') return '';
  const s = raw.trim();
  if (!s || s.length > 500 || /[\0\r\n]/.test(s)) return '';
  try {
    const parsed = new URL(s);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.href;
  } catch {
    return '';
  }
}

function normalizeScripts(rawScripts) {
  const list = [];
  if (Array.isArray(rawScripts)) {
    for (const item of rawScripts) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const name = String(item.name ?? '').trim().slice(0, 80);
      const command = String(item.command ?? '').trim().slice(0, 1000);
      if (!name || !command || name.includes('\0') || command.includes('\0') || /[\r\n]/.test(command)) continue;
      list.push({
        name,
        command,
        runOnWorktreeCreate: Boolean(item.runOnWorktreeCreate ?? item.run_on_worktree_create),
        previewUrl: sanitizePreviewUrl(item.previewUrl ?? item.preview_url ?? ''),
        autoOpenPreview: Boolean(item.autoOpenPreview ?? item.auto_open_preview),
      });
      if (list.length >= MAX_SCRIPTS) break;
    }
  } else if (rawScripts && typeof rawScripts === 'object') {
    for (const [k, v] of Object.entries(rawScripts)) {
      const name = String(k || '').trim().slice(0, 80);
      if (!name || name.includes('\0')) continue;
      if (typeof v === 'string') {
        const command = v.trim().slice(0, 1000);
        if (!command || command.includes('\0') || /[\r\n]/.test(command)) continue;
        list.push({
          name,
          command,
          runOnWorktreeCreate: false,
          previewUrl: '',
          autoOpenPreview: false,
        });
      } else if (v && typeof v === 'object' && !Array.isArray(v)) {
        const command = String(v.command ?? '').trim().slice(0, 1000);
        if (!command || command.includes('\0') || /[\r\n]/.test(command)) continue;
        list.push({
          name,
          command,
          runOnWorktreeCreate: Boolean(v.runOnWorktreeCreate ?? v.run_on_worktree_create),
          previewUrl: sanitizePreviewUrl(v.previewUrl ?? v.preview_url ?? ''),
          autoOpenPreview: Boolean(v.autoOpenPreview ?? v.auto_open_preview),
        });
      }
      if (list.length >= MAX_SCRIPTS) break;
    }
  }
  return list;
}

function readBoundedFileInsideRoot(rootReal, fileName, maxBytes) {
  const candidate = path.join(rootReal, fileName);
  try {
    const lst = fs.lstatSync(candidate);
    if (!lst.isFile() || lst.isSymbolicLink()) return null;
    if (lst.size > maxBytes) return null;
    const real = fs.realpathSync(candidate);
    if (!isPathInsideRoot(real, rootReal)) return null;
    return fs.readFileSync(real, 'utf8');
  } catch {
    return null;
  }
}

function parseWorktreeInclude(text) {
  const entries = [];
  const seen = new Set();
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    // Strip inline comments only if preceded by whitespace (`foo # comment`), never `#` inside filenames
    const line = trimmed.replace(/\s+#.*$/, '').trim();
    if (!line) continue;
    const safe = sanitizeSafeRelativePath(line, { allowWildcards: true, allowTrailingSlash: false });
    if (!safe || seen.has(safe)) continue;
    seen.add(safe);
    entries.push(safe);
    if (entries.length >= MAX_COPY_IGNORED) break;
  }
  return entries;
}

function defaultProjectConfig() {
  return {
    found: false,
    source: null,
    defaultWorktreeMode: 'auto',
    ignoreRepositories: [],
    worktree: {
      copyIgnored: [],
      sharedDirectories: [],
    },
    scripts: [],
    defaultAgents: [],
    rules: '',
  };
}

/**
 * Load and normalize repository project configuration from `rootDir`:
 * 1. Primary: `agent-hub.json`
 * 2. Fallback: `t3.json` (T3 Code compatibility: `scripts`, `ignoreRepositories`, `defaultThreadEnvMode`)
 * 3. Merge `.worktreeinclude` line-by-line relative patterns into `worktree.copyIgnored`.
 * Completely non-fatal on missing directory or invalid JSON.
 */
export function loadProjectConfig(rootDir) {
  const out = defaultProjectConfig();
  if (!rootDir || typeof rootDir !== 'string' || !rootDir.trim()) {
    return out;
  }

  let rootReal;
  try {
    const resolved = path.resolve(rootDir.trim());
    const st = fs.statSync(resolved);
    if (!st.isDirectory()) return out;
    rootReal = fs.realpathSync(resolved);
  } catch {
    return out;
  }

  let parsedObj = null;
  let primarySource = null;

  const hubJsonRaw = readBoundedFileInsideRoot(rootReal, 'agent-hub.json', MAX_CONFIG_FILE_BYTES);
  if (hubJsonRaw !== null) {
    try {
      const parsed = JSON.parse(hubJsonRaw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        parsedObj = parsed;
        primarySource = 'agent-hub.json';
      }
    } catch {
      /* non-fatal on invalid JSON */
    }
  }

  if (!parsedObj && hubJsonRaw === null) {
    const t3JsonRaw = readBoundedFileInsideRoot(rootReal, 't3.json', MAX_CONFIG_FILE_BYTES);
    if (t3JsonRaw !== null) {
      try {
        const parsed = JSON.parse(t3JsonRaw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          parsedObj = parsed;
          primarySource = 't3.json';
        }
      } catch {
        /* non-fatal on invalid JSON */
      }
    }
  }

  const copyIgnored = [];
  const copySeen = new Set();
  const addCopyIgnored = (raw) => {
    if (copyIgnored.length >= MAX_COPY_IGNORED) return;
    const safe = sanitizeSafeRelativePath(raw, { allowWildcards: true, allowTrailingSlash: false });
    if (!safe || copySeen.has(safe)) return;
    copySeen.add(safe);
    copyIgnored.push(safe);
  };

  const sharedDirectories = [];
  const sharedSeen = new Set();
  const addSharedDir = (raw) => {
    if (sharedDirectories.length >= MAX_SHARED_DIRS) return;
    const safe = sanitizeSafeRelativePath(raw, { allowWildcards: false, allowTrailingSlash: true });
    if (!safe || sharedSeen.has(safe)) return;
    sharedSeen.add(safe);
    sharedDirectories.push(safe);
  };

  const ignoreRepositories = [];
  const ignoreRepoSeen = new Set();
  const addIgnoreRepo = (raw) => {
    if (ignoreRepositories.length >= MAX_IGNORE_REPOS) return;
    const safe = sanitizeSafeRelativePath(raw, { allowWildcards: false, allowTrailingSlash: true });
    if (!safe || ignoreRepoSeen.has(safe)) return;
    ignoreRepoSeen.add(safe);
    ignoreRepositories.push(safe);
  };

  if (parsedObj) {
    out.found = true;
    out.source = primarySource;
    out.defaultWorktreeMode = normalizeWorktreeMode(
      parsedObj.defaultWorktreeMode ?? parsedObj.defaultThreadEnvMode ?? parsedObj.default_worktree_mode,
    );

    const rawIgnoreRepos = Array.isArray(parsedObj.ignoreRepositories)
      ? parsedObj.ignoreRepositories
      : Array.isArray(parsedObj.ignore_repositories)
        ? parsedObj.ignore_repositories
        : [];
    for (const item of rawIgnoreRepos) addIgnoreRepo(item);

    const wtObj =
      parsedObj.worktree && typeof parsedObj.worktree === 'object' && !Array.isArray(parsedObj.worktree)
        ? parsedObj.worktree
        : {};
    const rawCopy = Array.isArray(wtObj.copyIgnored)
      ? wtObj.copyIgnored
      : Array.isArray(wtObj.copy_ignored)
        ? wtObj.copy_ignored
        : Array.isArray(parsedObj.copyIgnored)
          ? parsedObj.copyIgnored
          : [];
    for (const item of rawCopy) addCopyIgnored(item);

    const rawShared = Array.isArray(wtObj.sharedDirectories)
      ? wtObj.sharedDirectories
      : Array.isArray(wtObj.shared_directories)
        ? wtObj.shared_directories
        : Array.isArray(parsedObj.sharedDirectories)
          ? parsedObj.sharedDirectories
          : [];
    for (const item of rawShared) addSharedDir(item);

    out.scripts = normalizeScripts(parsedObj.scripts);

    const rawAgents = Array.isArray(parsedObj.defaultAgents)
      ? parsedObj.defaultAgents
      : Array.isArray(parsedObj.default_agents)
        ? parsedObj.default_agents
        : [];
    const seenAgents = new Set();
    for (const item of rawAgents) {
      const handle = String(item ?? '').trim().toLowerCase().replace(/^@/, '');
      if (!handle || !AGENT_HANDLE_RE.test(handle) || seenAgents.has(handle)) continue;
      seenAgents.add(handle);
      out.defaultAgents.push(handle);
      if (out.defaultAgents.length >= MAX_DEFAULT_AGENTS) break;
    }

    if (typeof parsedObj.rules === 'string') {
      out.rules = parsedObj.rules.replace(/\r\n/g, '\n').trim().slice(0, MAX_RULES_CHARS);
    }
  }

  const wtIncludeRaw = readBoundedFileInsideRoot(rootReal, '.worktreeinclude', MAX_INCLUDE_FILE_BYTES);
  if (wtIncludeRaw !== null) {
    const includeEntries = parseWorktreeInclude(wtIncludeRaw);
    for (const entry of includeEntries) addCopyIgnored(entry);
    if (!out.found) {
      out.found = true;
      out.source = '.worktreeinclude';
    }
  }

  out.ignoreRepositories = ignoreRepositories;
  out.worktree = {
    copyIgnored,
    sharedDirectories,
  };
  return out;
}

function detectStarterScripts(rootReal) {
  const scripts = [];
  const pkgRaw = readBoundedFileInsideRoot(rootReal, 'package.json', MAX_CONFIG_FILE_BYTES);
  if (pkgRaw !== null) {
    try {
      const pkg = JSON.parse(pkgRaw);
      const pkgScripts = pkg && typeof pkg.scripts === 'object' && !Array.isArray(pkg.scripts) ? pkg.scripts : {};
      let pm = 'npm';
      if (fs.existsSync(path.join(rootReal, 'pnpm-lock.yaml'))) pm = 'pnpm';
      else if (fs.existsSync(path.join(rootReal, 'yarn.lock'))) pm = 'yarn';
      else if (fs.existsSync(path.join(rootReal, 'bun.lockb')) || fs.existsSync(path.join(rootReal, 'bun.lock'))) pm = 'bun';

      const formatCmd = (name) => {
        if (pm === 'npm') return name === 'test' || name === 'start' ? `npm ${name}` : `npm run ${name}`;
        return `${pm} ${name}`;
      };

      const priority = ['dev', 'start', 'test', 'lint', 'typecheck', 'build'];
      for (const key of priority) {
        if (typeof pkgScripts[key] === 'string' && pkgScripts[key].trim()) {
          scripts.push({
            name: key,
            command: formatCmd(key),
            runOnWorktreeCreate: false,
            previewUrl: '',
            autoOpenPreview: false,
          });
        }
      }
      return { scripts, hasNodeProject: true };
    } catch {
      /* ignore malformed package.json */
    }
  }

  if (fs.existsSync(path.join(rootReal, 'Cargo.toml'))) {
    scripts.push({
      name: 'test',
      command: 'cargo test',
      runOnWorktreeCreate: false,
      previewUrl: '',
      autoOpenPreview: false,
    });
  } else if (fs.existsSync(path.join(rootReal, 'pyproject.toml'))) {
    scripts.push({
      name: 'test',
      command: 'pytest',
      runOnWorktreeCreate: false,
      previewUrl: '',
      autoOpenPreview: false,
    });
  }

  return { scripts, hasNodeProject: false };
}

/**
 * Generate a clean starter `agent-hub.json` in `rootDir` (auto-detecting `package.json` scripts).
 * Refuses to overwrite an existing file unless `overwrite: true` (throws 409).
 */
export function initProjectConfig(rootDir, { dryRun = false, overwrite = false } = {}) {
  if (!rootDir || typeof rootDir !== 'string' || !rootDir.trim()) {
    throw statusError(400, 'rootDir is required');
  }
  let rootReal;
  try {
    const resolved = path.resolve(rootDir.trim());
    const st = fs.statSync(resolved);
    if (!st.isDirectory()) throw statusError(400, 'Project root directory does not exist');
    rootReal = fs.realpathSync(resolved);
  } catch (err) {
    if (err?.status) throw err;
    throw statusError(400, 'Project root directory does not exist');
  }

  const targetPath = path.join(rootReal, 'agent-hub.json');
  const { scripts, hasNodeProject } = detectStarterScripts(rootReal);
  const sharedDirectories = hasNodeProject || fs.existsSync(path.join(rootReal, 'node_modules')) ? ['node_modules'] : [];

  const config = {
    defaultWorktreeMode: 'auto',
    ignoreRepositories: [],
    worktree: {
      copyIgnored: ['.env', '.env.local'],
      sharedDirectories,
    },
    scripts,
    defaultAgents: [],
    rules: '',
  };

  const jsonText = `${JSON.stringify(config, null, 2)}\n`;
  if (dryRun) {
    try {
      const existingLst = fs.lstatSync(targetPath);
      if (existingLst.isSymbolicLink()) {
        throw statusError(400, 'Refusing to overwrite symlinked agent-hub.json');
      }
      if (!overwrite) {
        throw statusError(409, 'agent-hub.json already exists; pass overwrite: true to replace it');
      }
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
    return {
      ok: true,
      dryRun: true,
      written: false,
      path: targetPath,
      config,
      preview: jsonText,
    };
  }

  const openFlags =
    (overwrite
      ? fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC
      : fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL) |
    (fs.constants.O_NOFOLLOW || 0);
  let fd;
  try {
    fd = fs.openSync(targetPath, openFlags, 0o600);
  } catch (err) {
    if (err?.code === 'EEXIST') {
      throw statusError(409, 'agent-hub.json already exists; pass overwrite: true to replace it');
    }
    if (err?.code === 'ELOOP') {
      throw statusError(400, 'Refusing to overwrite symlinked agent-hub.json');
    }
    throw err;
  }
  try {
    fs.writeFileSync(fd, jsonText, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
  return {
    ok: true,
    dryRun: false,
    written: true,
    path: targetPath,
    config,
  };
}

function classifyGitEntry(dirPath) {
  const dotGit = path.join(dirPath, '.git');
  const readFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
  let fd;
  try {
    fd = fs.openSync(dotGit, readFlags);
  } catch (err) {
    if (err?.code === 'EISDIR' || err?.code === 'EPERM') {
      try {
        fs.readlinkSync(dotGit);
        return 'none';
      } catch {
        // Not a symlink; confirm it is a readable directory
      }
      try {
        fs.readdirSync(dotGit);
        return 'repo';
      } catch {
        return 'none';
      }
    }
    return 'none';
  }
  try {
    const st = fs.fstatSync(fd);
    if (st.isDirectory()) return 'repo';
    if (!st.isFile()) return 'none';
    const buf = Buffer.alloc(1024);
    const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
    const raw = buf.subarray(0, bytesRead).toString('utf8');
    const match = /^gitdir:\s*(.+)$/im.exec(raw);
    if (!match) return 'none';
    const gitdirRaw = match[1].trim().replace(/\\/g, '/');
    if (!gitdirRaw) return 'none';
    // Skip secondary git worktrees pointing into `/.git/worktrees/`
    if (/(?:^|\/)\.git\/worktrees(?:\/|$)/i.test(gitdirRaw)) {
      return 'worktree';
    }
    const resolvedGitDir = path.isAbsolute(gitdirRaw)
      ? path.normalize(gitdirRaw).replace(/\\/g, '/')
      : path.resolve(dirPath, gitdirRaw).replace(/\\/g, '/');
    if (/(?:^|\/)\.git\/worktrees(?:\/|$)/i.test(resolvedGitDir)) {
      return 'worktree';
    }
    return 'repo';
  } catch {
    return 'none';
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      /* ignore */
    }
  }
}

function makeRepoId(relPath, usedIds) {
  let base =
    relPath === '.'
      ? 'root'
      : relPath
          .toLowerCase()
          .replace(/[^a-z0-9._-]+/g, '-')
          .replace(/^-+|-+$/g, '') || 'repo';
  if (!usedIds.has(base)) {
    usedIds.add(base);
    return base;
  }
  let suffix = 2;
  while (usedIds.has(`${base}-${suffix}`)) suffix += 1;
  const unique = `${base}-${suffix}`;
  usedIds.add(unique);
  return unique;
}

/**
 * Discover Git repositories inside `rootDir`:
 * - Includes `rootDir` itself when `rootDir/.git` exists (`relPath: '.'`, `isRoot: true`).
 * - Scans depth-1 child directories AND depth-2 child directories inside non-repo folders
 *   (e.g. `packages/`, `services/`, `apps/`).
 * - Skips `.git`, `node_modules`, `.agent-hub-worktrees`, `.venv`, `venv`, `target`, `dist`, `build`,
 *   symlinked directories, secondary git worktrees (`/.git/worktrees/`), and `ignoreRepositories`.
 */
export function discoverWorkspaceRepos(rootDir, { ignoreRepositories = [], maxRepos = 32 } = {}) {
  const cap = Math.max(1, Math.min(Number(maxRepos) || 32, 128));
  if (!rootDir || typeof rootDir !== 'string' || !rootDir.trim()) {
    return { rootDir: '', multiRepo: false, count: 0, repos: [] };
  }

  let rootReal;
  try {
    const resolved = path.resolve(rootDir.trim());
    const st = fs.statSync(resolved);
    if (!st.isDirectory()) return { rootDir: resolved, multiRepo: false, count: 0, repos: [] };
    rootReal = fs.realpathSync(resolved);
  } catch {
    return { rootDir: path.resolve(rootDir.trim()), multiRepo: false, count: 0, repos: [] };
  }

  const ignoreSet = new Set();
  for (const raw of Array.isArray(ignoreRepositories) ? ignoreRepositories : []) {
    const safe = sanitizeSafeRelativePath(String(raw ?? ''), { allowWildcards: false, allowTrailingSlash: true });
    if (!safe) continue;
    ignoreSet.add(safe);
    ignoreSet.add(safe.toLowerCase());
  }

  const isIgnored = (relPosix) => ignoreSet.has(relPosix) || ignoreSet.has(relPosix.toLowerCase());
  const repos = [];
  const usedIds = new Set();

  if (classifyGitEntry(rootReal) === 'repo') {
    repos.push({
      id: makeRepoId('.', usedIds),
      name: path.basename(rootReal) || 'root',
      relPath: '.',
      path: rootReal,
      isRoot: true,
    });
  }

  let depth1Entries = [];
  try {
    depth1Entries = fs.readdirSync(rootReal, { withFileTypes: true });
  } catch {
    depth1Entries = [];
  }
  depth1Entries.sort((a, b) => a.name.localeCompare(b.name));

  for (const d1 of depth1Entries) {
    if (repos.length >= cap) break;
    if (!d1.isDirectory() || d1.isSymbolicLink()) continue;
    if (SKIP_DISCOVERY_DIRS.has(d1.name) || d1.name.startsWith('.')) continue;

    const rel1 = d1.name;
    if (isIgnored(rel1)) continue;

    const abs1 = path.join(rootReal, d1.name);
    const kind1 = classifyGitEntry(abs1);
    if (kind1 === 'repo') {
      repos.push({
        id: makeRepoId(rel1, usedIds),
        name: d1.name,
        relPath: rel1,
        path: abs1,
        isRoot: false,
      });
      continue;
    }
    if (kind1 === 'worktree') continue;

    // Non-repo folder: scan depth-2 child directories (e.g. packages/*, services/*, apps/*)
    let depth2Entries = [];
    try {
      depth2Entries = fs.readdirSync(abs1, { withFileTypes: true });
    } catch {
      depth2Entries = [];
    }
    depth2Entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const d2 of depth2Entries) {
      if (repos.length >= cap) break;
      if (!d2.isDirectory() || d2.isSymbolicLink()) continue;
      if (SKIP_DISCOVERY_DIRS.has(d2.name) || d2.name.startsWith('.')) continue;

      const rel2 = `${d1.name}/${d2.name}`;
      if (isIgnored(rel2)) continue;

      const abs2 = path.join(abs1, d2.name);
      const kind2 = classifyGitEntry(abs2);
      if (kind2 === 'repo') {
        repos.push({
          id: makeRepoId(rel2, usedIds),
          name: d2.name,
          relPath: rel2,
          path: abs2,
          isRoot: false,
        });
      }
    }
  }

  return {
    rootDir: rootReal,
    multiRepo: repos.length > 1,
    count: repos.length,
    repos,
  };
}

/**
 * Look up a repository strictly inside `discoverWorkspaceRepos(rootDir, opts).repos`
 * by exact `relPath` or `id`. Never accepts arbitrary paths outside the discovered allowlist.
 * Returns the full repo metadata object `{ id, name, relPath, path, isRoot }`, or null.
 */
export function resolveWorkspaceRepo(rootDir, repoRelPath, opts = {}) {
  if (typeof repoRelPath !== 'string') return null;
  if (repoRelPath.includes('\0') || /[\r\n]/.test(repoRelPath)) return null;
  const raw = repoRelPath.trim();
  if (!raw || raw.length > 240) return null;

  // Immediately reject absolute paths, drive letters, leading slashes, or traversal
  if (/^[A-Za-z]:/.test(raw) || raw.startsWith('/') || raw.startsWith('\\') || raw.includes('..')) {
    return null;
  }

  let needle = raw.replace(/\\/g, '/').replace(/\/+$/, '');
  if (needle === '' || needle === './') needle = '.';
  else if (needle.startsWith('./')) needle = needle.slice(2);
  if (!needle) return null;

  if (needle !== '.') {
    const safe = sanitizeSafeRelativePath(needle, { allowWildcards: false, allowTrailingSlash: false });
    if (!safe) return null;
    needle = safe;
  }

  const discovered = discoverWorkspaceRepos(rootDir, opts);
  const exact = discovered.repos.find((r) => r.relPath === needle || r.id === needle);
  if (!exact) return null;

  // Double-check resolved path stays inside rootDir
  if (discovered.rootDir && !isPathInsideRoot(exact.path, discovered.rootDir)) {
    return null;
  }
  return exact;
}

/**
 * Strict allowlist lookup returning the resolved absolute repository path string (or null if disallowed/missing).
 */
export function resolveWorkspaceRepoPath(rootDir, repoRelPath, opts = {}) {
  const matched = resolveWorkspaceRepo(rootDir, repoRelPath, opts);
  return matched ? matched.path : null;
}
