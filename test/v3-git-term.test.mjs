import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import {
  CHECKPOINT_REF_PREFIX,
  checkoutBranch,
  commitChanges,
  createCheckpoint,
  createPr,
  diffCheckpoint,
  discardFiles,
  getGitDiff,
  getGitStatus,
  getPrFeedback,
  getPrStatus,
  listBranches,
  listCheckpoints,
  listGitHubIssues,
  listGitHubPrs,
  pullBranch,
  pushBranch,
  resolveSafeRepoPath,
  rewindToCheckpoint,
  stageFiles,
  truncateUtf8Bytes,
  unquoteGitPath,
  unstageFiles,
} from '../src/git.mjs';

import {
  createWorktree,
  detectWorktreeKey,
  getWorktreeDiff,
  listWorktrees,
  mergeWorktree,
  pruneCleanWorktrees,
  removeWorktree,
} from '../src/worktrees.mjs';

import { DEFAULT_ALIASES } from '../src/config.mjs';
import { HubDB } from '../src/db.mjs';
import { MCP_TOOLS, handleMcpRpc } from '../src/mcp-core.mjs';

import {
  createTerminalManager,
  detectPresets,
  parseAnsi,
} from '../src/terminal.mjs';

import {
  createAutomationEngine,
  deleteWorkspaceSkill,
  expandSkillPrompt,
  invalidateFileCache,
  listWorkspaceFiles,
  loadWorkspaceSkills,
  matchesCron,
  saveWorkspaceSkill,
  validateCron,
} from '../src/automations.mjs';

const execFileAsync = promisify(execFile);

async function runGit(args, cwd) {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    windowsHide: true,
    encoding: 'utf8',
  });
  return stdout.trim();
}

async function initTempRepo(prefix = 'ahub-v3-git-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  await runGit(['init', '-b', 'main'], dir);
  await runGit(['config', 'user.email', 'tester@agent-hub.local'], dir);
  await runGit(['config', 'user.name', 'Agent Hub Tester'], dir);
  await runGit(['config', 'commit.gpgsign', 'false'], dir);
  await runGit(['config', 'core.autocrlf', 'false'], dir);
  await fs.writeFile(path.join(dir, 'README.md'), '# Test Repo\nline 2\n', 'utf8');
  await fs.writeFile(path.join(dir, 'shared.txt'), 'base line 1\nbase line 2\n', 'utf8');
  await runGit(['add', '.'], dir);
  await runGit(['commit', '-m', 'initial commit'], dir);
  return dir;
}

async function rmTemp(dir) {
  if (!dir) return;
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 120 }).catch(() => {});
}

// ============================================================================
// 1. src/git.mjs — Helpers, Status, Diff, Write/Branch, PR & Checkpoints
// ============================================================================

test('git helpers: byte-safe UTF-8 truncation, git C-path unquoting & strict path traversal guards', async (t) => {
  const repoDir = await initTempRepo('ahub-v3-helpers-');
  t.after(() => rmTemp(repoDir));

  // Byte-safe UTF-8 truncation: emoji (4 bytes), CJK (3 bytes), accented (2 bytes)
  const sample = 'ab🚀中文é!';
  for (let limit = 0; limit <= Buffer.byteLength(sample, 'utf8') + 2; limit++) {
    const res = truncateUtf8Bytes(sample, limit);
    assert.ok(res.byteLength <= limit, `byteLength ${res.byteLength} exceeded limit ${limit}`);
    assert.equal(Buffer.byteLength(res.text, 'utf8'), res.byteLength);
    assert.equal(res.text.includes('\uFFFD'), false, `split UTF-8 codepoint at limit=${limit}`);
  }
  // Specifically cutting right inside 🚀 (bytes 2..5) at limit=4 must yield 'ab' (2 bytes), not U+FFFD
  const cutEmoji = truncateUtf8Bytes('ab🚀x', 4);
  assert.equal(cutEmoji.text, 'ab');
  assert.equal(cutEmoji.truncated, true);
  assert.equal(cutEmoji.byteLength, 2);

  // Unquoting git paths (octal UTF-8 + escaped quotes)
  assert.equal(unquoteGitPath('"dir/\\344\\270\\255\\346\\226\\207 \\"hi\\".txt"'), 'dir/中文 "hi".txt');
  assert.equal(unquoteGitPath('plain/file name.txt'), 'plain/file name.txt');

  // Strict path traversal & .git rejection
  for (const bad of ['../outside.txt', 'a/../../outside.txt', '.git/config', 'sub/.git/HEAD', '', 'bad\0path']) {
    await assert.rejects(
      () => resolveSafeRepoPath(repoDir, bad),
      (err) => err?.status === 400,
      `expected 400 for forbidden path: ${JSON.stringify(bad)}`,
    );
  }
  const ok = await resolveSafeRepoPath(repoDir, 'src/hello world.txt');
  assert.equal(ok.relPosix, 'src/hello world.txt');
});

test('git status & diff: porcelain v2 -z, spaces/unicode paths, untracked synthesis, unredacted patches & scopes', async (t) => {
  const repoDir = await initTempRepo('ahub-v3-diff-');
  const nonGitDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ahub-v3-nongit-'));
  t.after(async () => {
    await rmTemp(repoDir);
    await rmTemp(nonGitDir);
  });

  // Non-git gracefully returns isGit: false
  const nonGitStatus = await getGitStatus(nonGitDir);
  assert.equal(nonGitStatus.ok, true);
  assert.equal(nonGitStatus.isGit, false);
  assert.equal(nonGitStatus.clean, true);

  // Create staged edit, unstaged edit, space + unicode untracked file, and secret-like token
  await fs.writeFile(path.join(repoDir, 'README.md'), '# Test Repo\nline 2\nstaged line\n', 'utf8');
  await stageFiles(repoDir, ['README.md']);

  await fs.writeFile(path.join(repoDir, 'shared.txt'), 'base line 1\nchanged unstaged\n', 'utf8');
  const fakeToken = 'sk-proj-1234567890abcdefghijklmnopqrstuvwxyz123456';
  await fs.writeFile(
    path.join(repoDir, 'space file 中文.txt'),
    `hello 🚀\ntoken=${fakeToken}\n`,
    'utf8',
  );
  // Binary untracked file
  await fs.writeFile(path.join(repoDir, 'bin.dat'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]));

  const st = await getGitStatus(repoDir);
  assert.equal(st.ok, true);
  assert.equal(st.isGit, true);
  assert.equal(st.branch, 'main');
  assert.equal(st.clean, false);

  const byPath = new Map(st.files.map((f) => [f.path, f]));
  assert.equal(byPath.get('README.md')?.staged, true);
  assert.equal(byPath.get('README.md')?.additions, 1);
  assert.equal(byPath.get('shared.txt')?.unstaged, true);
  assert.equal(byPath.get('shared.txt')?.additions, 1);
  assert.equal(byPath.get('shared.txt')?.deletions, 1);
  assert.equal(byPath.get('space file 中文.txt')?.untracked, true);
  assert.equal(byPath.get('space file 中文.txt')?.additions, 2);
  assert.equal(byPath.get('bin.dat')?.binary, true);
  assert.equal(st.totals.files, 4);

  // Unstaged diff includes synthesized untracked file AND preserves raw unredacted token
  const unstagedDiff = await getGitDiff(repoDir, { scope: 'unstaged' });
  assert.equal(unstagedDiff.ok, true);
  assert.equal(unstagedDiff.scope, 'unstaged');
  assert.match(unstagedDiff.diff, /new file mode 100644/);
  assert.match(unstagedDiff.diff, new RegExp(fakeToken), 'raw patch must NOT redact secrets');
  assert.ok(unstagedDiff.files.some((f) => f.path === 'space file 中文.txt' && f.status === 'A' && f.additions === 2));
  assert.ok(unstagedDiff.files.some((f) => f.path === 'shared.txt' && f.status === 'M'));
  assert.ok(unstagedDiff.files.some((f) => f.path === 'bin.dat' && f.binary === true));

  // Staged diff includes only README.md
  const stagedDiff = await getGitDiff(repoDir, { scope: 'staged' });
  assert.equal(stagedDiff.ok, true);
  assert.equal(stagedDiff.files.length, 1);
  assert.equal(stagedDiff.files[0].path, 'README.md');

  // All diff includes staged + unstaged + untracked
  const allDiff = await getGitDiff(repoDir, { scope: 'all' });
  assert.equal(allDiff.ok, true);
  assert.ok(allDiff.files.length >= 4);

  // Single file filter + UTF-8 safe truncation
  const singleFile = await getGitDiff(repoDir, { scope: 'unstaged', file: 'space file 中文.txt', maxBytes: 120 });
  assert.equal(singleFile.ok, true);
  assert.equal(singleFile.truncated, true);
  assert.equal(singleFile.diff.includes('\uFFFD'), false);

  // Branch scope vs main
  await checkoutBranch(repoDir, { branch: 'feat/branch-diff', create: true });
  await commitChanges(repoDir, { message: 'feature commit', stageAll: true });
  const branchDiff = await getGitDiff(repoDir, { scope: 'branch', base: 'main' });
  assert.equal(branchDiff.ok, true);
  assert.equal(branchDiff.branch, 'feat/branch-diff');
  assert.ok(branchDiff.files.some((f) => f.path === 'space file 中文.txt'));
});

test('git write, branch, remote push/pull & graceful gh missing', async (t) => {
  const repoDir = await initTempRepo('ahub-v3-write-');
  const bareDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ahub-v3-bare-'));
  t.after(async () => {
    await rmTemp(repoDir);
    await rmTemp(bareDir);
  });

  await runGit(['init', '--bare'], bareDir);
  await runGit(['remote', 'add', 'origin', bareDir], repoDir);

  // Stage, unstage, discard (tracked vs untracked guard)
  await fs.writeFile(path.join(repoDir, 'shared.txt'), 'dirty edit\n', 'utf8');
  await fs.writeFile(path.join(repoDir, 'temp-note.txt'), 'keep unless includeUntracked\n', 'utf8');

  await stageFiles(repoDir, ['shared.txt']);
  let st = await getGitStatus(repoDir);
  assert.equal(st.files.find((f) => f.path === 'shared.txt')?.staged, true);

  await unstageFiles(repoDir, ['shared.txt']);
  st = await getGitStatus(repoDir);
  assert.equal(st.files.find((f) => f.path === 'shared.txt')?.staged, false);
  assert.equal(st.files.find((f) => f.path === 'shared.txt')?.unstaged, true);

  const disc1 = await discardFiles(repoDir, ['shared.txt', 'temp-note.txt'], { includeUntracked: false });
  assert.deepEqual(disc1.discarded, ['shared.txt']);
  assert.deepEqual(disc1.skippedUntracked, ['temp-note.txt']);
  assert.equal(await fs.readFile(path.join(repoDir, 'shared.txt'), 'utf8'), 'base line 1\nbase line 2\n');
  assert.equal(await fs.readFile(path.join(repoDir, 'temp-note.txt'), 'utf8'), 'keep unless includeUntracked\n');

  const disc2 = await discardFiles(repoDir, ['temp-note.txt'], { includeUntracked: true });
  assert.deepEqual(disc2.removedUntracked, ['temp-note.txt']);
  await assert.rejects(() => fs.access(path.join(repoDir, 'temp-note.txt')));

  // Branch create, commit, amend, list, push, pull
  await checkoutBranch(repoDir, { branch: 'feat/ops', create: true });
  await fs.writeFile(path.join(repoDir, 'ops.txt'), 'v1\n', 'utf8');
  const c1 = await commitChanges(repoDir, { message: 'add ops', stageAll: true });
  assert.equal(c1.ok, true);
  assert.ok(c1.commit.length >= 40);

  await fs.writeFile(path.join(repoDir, 'ops.txt'), 'v2\n', 'utf8');
  const c2 = await commitChanges(repoDir, { message: 'add ops v2', amend: true, stageAll: true });
  assert.equal(c2.amended, true);
  assert.notEqual(c2.commit, c1.commit);

  const branches = await listBranches(repoDir);
  assert.equal(branches.ok, true);
  assert.equal(branches.current, 'feat/ops');
  assert.ok(branches.local.some((b) => b.name === 'main'));
  assert.ok(branches.local.some((b) => b.name === 'feat/ops' && b.current));

  const pushed = await pushBranch(repoDir, { remote: 'origin', setUpstream: true });
  assert.equal(pushed.ok, true);

  const pulled = await pullBranch(repoDir);
  assert.equal(pulled.ok, true);

  // Graceful ghMissing when gh CLI is unavailable (while git remains available)
  const prSt = await getPrStatus(repoDir, { ghBin: 'gh-nonexistent-binary-v3-test' });
  assert.equal(prSt.ok, false);
  assert.equal(prSt.ghMissing, true);

  const prCreate = await createPr(repoDir, {
    title: 'Test PR',
    body: 'Body',
    ghBin: 'gh-nonexistent-binary-v3-test',
  });
  assert.equal(prCreate.ok, false);
  assert.equal(prCreate.ghMissing, true);
});

test('git hidden-ref checkpoints: non-mutating snapshot, listing, diffing, worktree safety gate & surgical rewind', async (t) => {
  const repoDir = await initTempRepo('ahub-v3-cp-');
  t.after(() => rmTemp(repoDir));

  // Add .gitignore for node_modules and .env
  await fs.writeFile(path.join(repoDir, '.gitignore'), 'node_modules/\n.env\n', 'utf8');
  await commitChanges(repoDir, { message: 'add gitignore', stageAll: true });

  // Create isolated worktree for testing surgical rewind
  const wtCreated = await createWorktree(repoDir, { agent: 'claude', slug: 'cp-test' });
  const wtPath = wtCreated.worktree.path;

  // Put ignored files in worktree that MUST survive rewind
  await fs.mkdir(path.join(wtPath, 'node_modules', 'dep'), { recursive: true });
  await fs.writeFile(path.join(wtPath, 'node_modules', 'dep', 'index.js'), 'module.exports = 42;\n', 'utf8');
  await fs.writeFile(path.join(wtPath, '.env'), 'LOCAL_DEV=1\n', 'utf8');

  // Create a staged change, an unstaged change, and an untracked file BEFORE checkpoint 1
  await fs.writeFile(path.join(wtPath, 'README.md'), '# Staged edit\n', 'utf8');
  await stageFiles(wtPath, ['README.md']);
  await fs.writeFile(path.join(wtPath, 'shared.txt'), 'turn-1 edit\n', 'utf8');
  await fs.writeFile(path.join(wtPath, 'untracked-t1.txt'), 'from turn 1\n', 'utf8');

  const statusBeforeCp = await runGit(['status', '--porcelain=v2', '-z'], wtPath);
  const cp1 = await createCheckpoint(wtPath, {
    channel: 'feature/room',
    runId: 'run-001',
    label: 'After turn 1',
    meta: { turn: 1 },
  });
  const statusAfterCp = await runGit(['status', '--porcelain=v2', '-z'], wtPath);

  assert.equal(cp1.ok, true);
  assert.ok(cp1.ref.startsWith(CHECKPOINT_REF_PREFIX));
  assert.equal(statusAfterCp, statusBeforeCp, 'createCheckpoint must NEVER mutate real index or working tree');

  // Make destructive turn-2 edits + new untracked nested file + delete untracked-t1.txt
  await fs.writeFile(path.join(wtPath, 'shared.txt'), 'turn-2 broken edit\n', 'utf8');
  await fs.rm(path.join(wtPath, 'untracked-t1.txt'));
  await fs.mkdir(path.join(wtPath, 'newdir', 'nested'), { recursive: true });
  await fs.writeFile(path.join(wtPath, 'newdir', 'nested', 'junk.txt'), 'post-checkpoint junk\n', 'utf8');

  const cp2 = await createCheckpoint(wtPath, {
    channel: 'feature/room',
    runId: 'run-002',
    label: 'After turn 2',
    meta: { turn: 2 },
  });
  assert.equal(cp2.ok, true);

  // List checkpoints
  const listed = await listCheckpoints(wtPath, 'feature/room');
  assert.equal(listed.ok, true);
  assert.equal(listed.checkpoints.length, 2);
  assert.ok(listed.checkpoints.some((c) => c.runId === 'run-001' && c.label === 'After turn 1'));
  assert.ok(listed.checkpoints.some((c) => c.runId === 'run-002' && c.label === 'After turn 2'));

  // Diff between checkpoint 1 and checkpoint 2
  const cpDiff = await diffCheckpoint(wtPath, cp1.ref, cp2.ref);
  assert.equal(cpDiff.ok, true);
  assert.match(cpDiff.diff, /turn-2 broken edit/);
  assert.match(cpDiff.diff, /post-checkpoint junk/);
  assert.ok(cpDiff.files.some((f) => f.path === 'newdir/nested/junk.txt' && f.status === 'A'));
  assert.ok(cpDiff.files.some((f) => f.path === 'untracked-t1.txt' && f.status === 'D'));

  // Diff checkpoint 1 against live working tree (no toRef)
  const wtDiff = await diffCheckpoint(wtPath, cp1.ref);
  assert.equal(wtDiff.ok, true);
  assert.match(wtDiff.diff, /turn-2 broken edit/);
  assert.match(wtDiff.diff, /post-checkpoint junk/);

  // Rewind MUST refuse main (non-worktree) repo unless allowNonWorktree: true
  await assert.rejects(
    () => rewindToCheckpoint(repoDir, cp1.ref),
    (err) => err?.status === 403,
    'rewindToCheckpoint must refuse non-worktree repo by default',
  );

  // Rewind worktree back to cp1
  const rewound = await rewindToCheckpoint(wtPath, cp1.ref);
  assert.equal(rewound.ok, true);
  assert.ok(rewound.backupRef.startsWith(`${CHECKPOINT_REF_PREFIX}pre-rewind/`));
  assert.ok(rewound.removedUntracked.includes('newdir/nested/junk.txt'));

  // Verify exact file restoration + untracked cleanup + ignored & .git preservation
  assert.equal(await fs.readFile(path.join(wtPath, 'shared.txt'), 'utf8'), 'turn-1 edit\n');
  assert.equal(await fs.readFile(path.join(wtPath, 'README.md'), 'utf8'), '# Staged edit\n');
  assert.equal(await fs.readFile(path.join(wtPath, 'untracked-t1.txt'), 'utf8'), 'from turn 1\n');
  await assert.rejects(() => fs.access(path.join(wtPath, 'newdir', 'nested', 'junk.txt')));
  assert.equal(await fs.readFile(path.join(wtPath, 'node_modules', 'dep', 'index.js'), 'utf8'), 'module.exports = 42;\n');
  assert.equal(await fs.readFile(path.join(wtPath, '.env'), 'utf8'), 'LOCAL_DEV=1\n');
  assert.equal((await fs.lstat(path.join(wtPath, '.git'))).isFile(), true);

  // Rewind back forward using backupRef proves safety snapshot works!
  const undoRewind = await rewindToCheckpoint(wtPath, rewound.backupRef);
  assert.equal(undoRewind.ok, true);
  assert.equal(await fs.readFile(path.join(wtPath, 'shared.txt'), 'utf8'), 'turn-2 broken edit\n');
  assert.equal(await fs.readFile(path.join(wtPath, 'newdir', 'nested', 'junk.txt'), 'utf8'), 'post-checkpoint junk\n');
});

// ============================================================================
// 2. src/worktrees.mjs — Unified Discovery, Untracked Diff, Squash/Rebase, Prune
// ============================================================================

test('worktrees v3: unified hub+runner discovery/deletion, untracked diff, dirty main check, squash/rebase & pruneCleanWorktrees', async (t) => {
  const repoDir = await initTempRepo('ahub-v3-wt-');
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ahub-v3-data-'));
  const extDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ahub-v3-ext-'));
  t.after(async () => {
    await rmTemp(repoDir);
    await rmTemp(dataDir);
    await rmTemp(extDir);
  });

  // 1. Create a Hub worktree, a Runner-managed worktree (data/runners/codex/worktree), and an external worktree
  const hubWt = (await createWorktree(repoDir, { agent: 'claude', slug: 'alpha' })).worktree;
  const runnerWtPath = path.join(dataDir, 'runners', 'codex', 'worktree');
  await fs.mkdir(path.dirname(runnerWtPath), { recursive: true });
  await runGit(['worktree', 'add', '-B', 'ahub/codex', runnerWtPath, 'HEAD'], repoDir);

  const extWtPath = path.join(extDir, 'outside-wt');
  await runGit(['worktree', 'add', '-b', 'ext/branch', extWtPath, 'HEAD'], repoDir);

  const listing = await listWorktrees(repoDir, { dataDir });
  assert.equal(listing.is_git, true);
  const foundHub = listing.worktrees.find((w) => w.id === 'claude-alpha');
  const foundRunner = listing.worktrees.find((w) => w.id === 'runner-codex');
  const foundExt = listing.worktrees.find((w) => w.source === 'external');

  assert.equal(foundHub?.managed, true);
  assert.equal(foundHub?.source, 'hub');
  assert.equal(foundRunner?.managed, true);
  assert.equal(foundRunner?.source, 'runner');
  assert.equal(foundRunner?.agent, 'codex');
  assert.equal(foundExt?.managed, false);

  // Removing external unmanaged worktree MUST still throw 403
  await assert.rejects(
    () => removeWorktree(repoDir, foundExt.id, { force: true }, { dataDir }),
    (err) => err?.status === 403,
  );

  // Removing runner worktree MUST succeed (no 403 mismatch!)
  const rmRunner = await removeWorktree(repoDir, 'runner-codex', { force: false }, { dataDir });
  assert.equal(rmRunner.ok, true);
  assert.equal(rmRunner.removed, true);
  assert.equal(rmRunner.source, 'runner');

  // 2. getWorktreeDiff includes untracked files + byte-safe UTF-8 truncation
  await fs.writeFile(path.join(hubWt.path, 'brand new 🚀.txt'), 'untracked line 1\nuntracked line 2\n', 'utf8');
  const wtDiff = await getWorktreeDiff(repoDir, 'claude-alpha');
  assert.equal(wtDiff.ok, true);
  assert.equal(wtDiff.untracked_count, 1);
  assert.equal(wtDiff.files_changed, 1);
  assert.equal(wtDiff.additions, 2);
  assert.match(wtDiff.diff, /new file mode 100644/);
  assert.match(wtDiff.diff, /\+untracked line 1/);

  const wtDiffTrunc = await getWorktreeDiff(repoDir, 'claude-alpha', { maxBytes: 75 });
  assert.equal(wtDiffTrunc.truncated, true);
  assert.equal(wtDiffTrunc.diff.includes('\uFFFD'), false);

  // Commit changes in hubWt (2 commits) to test squash merge
  await runGit(['add', '.'], hubWt.path);
  await runGit(['commit', '-m', 'commit 1'], hubWt.path);
  await fs.writeFile(path.join(hubWt.path, 'brand new 🚀.txt'), 'untracked line 1\nuntracked line 2\nline 3\n', 'utf8');
  await runGit(['add', '.'], hubWt.path);
  await runGit(['commit', '-m', 'commit 2'], hubWt.path);

  // 3. mergeWorktree MUST refuse if main repo is dirty
  await fs.writeFile(path.join(repoDir, 'dirty-main.txt'), 'uncommitted\n', 'utf8');
  await assert.rejects(
    () => mergeWorktree(repoDir, 'claude-alpha', { strategy: 'squash' }),
    (err) => err?.status === 409,
    'mergeWorktree must reject dirty main repository',
  );
  await fs.rm(path.join(repoDir, 'dirty-main.txt'));

  // Squash merge + remove_after: true
  const commitsBefore = Number(await runGit(['rev-list', '--count', 'HEAD'], repoDir));
  const sqRes = await mergeWorktree(repoDir, 'claude-alpha', {
    strategy: 'squash',
    remove_after: true,
    message: 'Squash alpha feature',
  });
  assert.equal(sqRes.ok, true);
  assert.equal(sqRes.strategy, 'squash');
  assert.equal(sqRes.merged, true);
  assert.equal(sqRes.removed, true);
  const commitsAfter = Number(await runGit(['rev-list', '--count', 'HEAD'], repoDir));
  assert.equal(commitsAfter, commitsBefore + 1, 'squash merge must add exactly 1 commit to main');
  assert.equal(
    await fs.readFile(path.join(repoDir, 'brand new 🚀.txt'), 'utf8'),
    'untracked line 1\nuntracked line 2\nline 3\n',
  );

  // 4. Rebase merge (both clean and conflict-abort)
  const rbWt = (await createWorktree(repoDir, { agent: 'gemini', slug: 'rebase-ok' })).worktree;
  await fs.writeFile(path.join(rbWt.path, 'rebased.txt'), 'rebased content\n', 'utf8');
  await runGit(['add', '.'], rbWt.path);
  await runGit(['commit', '-m', 'gemini rebased commit'], rbWt.path);

  // Advance main on a non-conflicting file so rebase actually replays the commit
  await fs.writeFile(path.join(repoDir, 'main-advance.txt'), 'main moved\n', 'utf8');
  await runGit(['add', '.'], repoDir);
  await runGit(['commit', '-m', 'main advances'], repoDir);

  const rbRes = await mergeWorktree(repoDir, 'gemini-rebase-ok', { strategy: 'rebase', remove_after: true });
  assert.equal(rbRes.ok, true);
  assert.equal(rbRes.strategy, 'rebase');
  assert.equal(rbRes.merged, true);
  assert.equal(rbRes.removed, true);
  assert.equal(await fs.readFile(path.join(repoDir, 'rebased.txt'), 'utf8'), 'rebased content\n');

  // Rebase conflict must abort cleanly leaving both worktree and main clean
  const rbConflictWt = (await createWorktree(repoDir, { agent: 'gemini', slug: 'rebase-bad' })).worktree;
  await fs.writeFile(path.join(rbConflictWt.path, 'shared.txt'), 'wt conflict line\n', 'utf8');
  await runGit(['add', '.'], rbConflictWt.path);
  await runGit(['commit', '-m', 'wt conflict'], rbConflictWt.path);

  await fs.writeFile(path.join(repoDir, 'shared.txt'), 'main conflict line\n', 'utf8');
  await runGit(['add', '.'], repoDir);
  await runGit(['commit', '-m', 'main conflict'], repoDir);

  const rbBad = await mergeWorktree(repoDir, 'gemini-rebase-bad', { strategy: 'rebase' });
  assert.equal(rbBad.ok, false);
  assert.equal(rbBad.conflict, true);
  assert.equal(await runGit(['status', '--porcelain'], repoDir), '');
  assert.equal(await runGit(['status', '--porcelain'], rbConflictWt.path), '');

  // 5. pruneCleanWorktrees: cleans untouched clean worktrees, preserves dirty & ahead worktrees
  const untouchedWt = (await createWorktree(repoDir, { agent: 'codex', slug: 'untouched' })).worktree;
  const dirtyWt = (await createWorktree(repoDir, { agent: 'codex', slug: 'dirty-keep' })).worktree;
  await fs.writeFile(path.join(dirtyWt.path, 'wip.txt'), 'uncommitted wip\n', 'utf8');

  const pruneRes = await pruneCleanWorktrees(repoDir);
  assert.equal(pruneRes.ok, true);
  assert.ok(pruneRes.pruned.some((p) => p.id === untouchedWt.id), 'untouched clean worktree must be pruned');
  assert.ok(pruneRes.kept.some((k) => k.id === dirtyWt.id && k.reason === 'dirty'), 'dirty worktree must be kept');
  assert.ok(
    pruneRes.kept.some((k) => k.id === rbConflictWt.id && k.reason === 'commits_ahead'),
    'worktree with commits ahead must be kept',
  );
  await assert.rejects(() => fs.access(untouchedWt.path));
  await fs.access(dirtyWt.path);

  // Clean up external worktree before temp removal
  await runGit(['worktree', 'remove', '--force', extWtPath], repoDir);
});

// ============================================================================
// 3. src/terminal.mjs — ANSI Parser, Presets & Streaming Terminal Manager
// ============================================================================

test('terminal: CSP-safe parseAnsi strips unsafe escapes & maps SGR to pure CSS classes', () => {
  const raw =
    '\x1b]0;Window Title Injection\x07\x1b[2J' +
    '\x1b[1;31mERROR\x1b[0m: \x1b[32m<script>ok</script>\x1b[2;36m dim-cyan\x1b[0m' +
    '\x1b]8;;https://evil.example\x1b\\link\x1b]8;;\x1b\\\x1b[38;2;255;0;0m truecolor';

  const segs = parseAnsi(raw);
  const fullText = segs.map((s) => s.text).join('');
  assert.equal(fullText.includes('Window Title Injection'), false, 'OSC window title must be stripped');
  assert.equal(
    fullText,
    'ERROR: <script>ok</script> dim-cyanlink truecolor',
    'OSC window title and OSC-8 hyperlink URI must be completely stripped',
  );
  assert.equal(/https?:\/\//i.test(fullText), false, 'OSC hyperlink URI must be stripped');
  assert.equal(fullText.includes('\x1b'), false, 'no raw ESC characters may remain');

  assert.equal(segs[0].text, 'ERROR');
  assert.equal(segs[0].cls, 'ansi-red ansi-bold');
  assert.equal(segs[1].text, ': ');
  assert.equal(segs[1].cls, '');
  assert.equal(segs[2].text, '<script>ok</script>');
  assert.equal(segs[2].cls, 'ansi-green');
  assert.equal(segs[3].text, ' dim-cyan');
  assert.equal(segs[3].cls, 'ansi-cyan ansi-dim');

  for (const seg of segs) {
    assert.equal(seg.cls.includes('style'), false, 'must never emit inline styles');
    assert.equal(seg.cls.includes('<'), false, 'must never emit HTML tags in cls');
  }
});

test('terminal: detectPresets inspects package.json, Cargo.toml, go.mod, pyproject.toml, Makefile & .git', async (t) => {
  const nodeRepo = await initTempRepo('ahub-v3-preset-node-');
  const rustDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ahub-v3-preset-rust-'));
  t.after(async () => {
    await rmTemp(nodeRepo);
    await rmTemp(rustDir);
  });

  await fs.writeFile(
    path.join(nodeRepo, 'package.json'),
    JSON.stringify({ scripts: { test: 'node --test', lint: 'eslint .', build: 'tsc' } }),
    'utf8',
  );
  await fs.writeFile(path.join(nodeRepo, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n', 'utf8');

  const nodePresets = await detectPresets(nodeRepo);
  assert.ok(nodePresets.length >= 3 && nodePresets.length <= 6);
  assert.ok(nodePresets.some((p) => p.label === 'Tests' && p.command === 'pnpm test'));
  assert.ok(nodePresets.some((p) => p.label === 'Lint' && p.command === 'pnpm run lint'));
  assert.ok(nodePresets.some((p) => p.label === 'Build' && p.command === 'pnpm run build'));
  assert.ok(nodePresets.some((p) => p.label === 'Git Status' && p.command === 'git status -sb'));

  await fs.writeFile(path.join(rustDir, 'Cargo.toml'), '[package]\nname = "demo"\n', 'utf8');
  const rustPresets = await detectPresets(rustDir);
  assert.ok(rustPresets.some((p) => p.command === 'cargo test'));
  assert.ok(rustPresets.some((p) => p.command === 'cargo clippy -- -D warnings'));
  assert.ok(rustPresets.some((p) => p.command === 'cargo build'));
});

test('terminal manager: streaming events, protected/destructive guards, timeout, stop & buffer capping', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ahub-v3-term-'));
  const events = [];
  const mgr = createTerminalManager({
    maxBufferBytes: 256,
    onEvent(name, payload) {
      events.push({ name, payload });
    },
  });
  t.after(async () => {
    await mgr.shutdown();
    await rmTemp(dir);
  });

  // 1. Refuse protected and destructive commands
  await assert.rejects(
    () => mgr.run({ cwd: dir, command: 'git push origin main' }),
    (err) => err?.status === 403,
  );
  await assert.rejects(
    () => mgr.run({ cwd: dir, command: 'rm -rf /' }),
    (err) => err?.status === 403,
  );
  await assert.rejects(
    () => mgr.run({ cwd: path.join(dir, 'missing-dir'), command: 'node -v' }),
    (err) => err?.status === 400,
  );

  // 2. Run a real command emitting ANSI output and verify events
  const run1 = await mgr.run({
    cwd: dir,
    command: [process.execPath, '-e', "process.stdout.write('\\x1b[32mhello-ansi\\x1b[0m\\n')"],
    channel: 'work',
    workspaceId: 'ws-a',
    label: 'Ansi Test',
  });
  const done1 = await mgr.wait(run1.id);
  assert.equal(done1.status, 'completed');
  assert.equal(done1.exitCode, 0);
  assert.match(done1.output, /hello-ansi/);
  assert.ok(done1.segments.some((s) => s.text.includes('hello-ansi') && s.cls === 'ansi-green'));
  assert.ok(events.some((e) => e.name === 'term_start' && e.payload.id === run1.id));
  assert.ok(events.some((e) => e.name === 'term_chunk' && e.payload.id === run1.id));
  assert.ok(events.some((e) => e.name === 'term_exit' && e.payload.id === run1.id && e.payload.exitCode === 0));

  // 3. Buffer cap + UTF-8 safety
  const runBuf = await mgr.run({
    cwd: dir,
    command: [process.execPath, '-e', "process.stdout.write('🚀'.repeat(200))"],
    workspaceId: 'ws-a',
  });
  const doneBuf = await mgr.wait(runBuf.id);
  assert.equal(doneBuf.truncated, true);
  assert.ok(Buffer.byteLength(doneBuf.output, 'utf8') <= 256);
  assert.equal(doneBuf.output.includes('\uFFFD'), false);

  // 4. Timeout enforcement
  const runTimeout = await mgr.run({
    cwd: dir,
    command: [process.execPath, '-e', 'setTimeout(() => {}, 10000)'],
    timeoutMs: 250,
    workspaceId: 'ws-b',
  });
  const doneTimeout = await mgr.wait(runTimeout.id);
  assert.equal(doneTimeout.status, 'timed_out');

  // 5. Manual stop
  const runStop = await mgr.run({
    cwd: dir,
    command: [process.execPath, '-e', 'setTimeout(() => {}, 10000)'],
    timeoutMs: 10_000,
    workspaceId: 'ws-b',
  });
  const stopped = await mgr.stop(runStop.id);
  assert.equal(stopped.status, 'stopped');

  // 6. list(workspaceId) filtering & get(id)
  assert.equal(mgr.list('ws-a').length, 2);
  assert.equal(mgr.list('ws-b').length, 2);
  assert.equal(mgr.list().length, 4);
  assert.equal(mgr.get(run1.id)?.status, 'completed');
});

// ============================================================================
// 4. src/automations.mjs — @file Search, Slash Skills, Cron & Automation Engine
// ============================================================================

test('automations: listWorkspaceFiles TTL cache, git ls-files vs fs fallback & fuzzy ranking', async (t) => {
  const repoDir = await initTempRepo('ahub-v3-files-');
  const plainDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ahub-v3-plain-'));
  t.after(async () => {
    invalidateFileCache();
    await rmTemp(repoDir);
    await rmTemp(plainDir);
  });

  await fs.writeFile(path.join(repoDir, '.gitignore'), 'node_modules/\n', 'utf8');
  await fs.mkdir(path.join(repoDir, 'node_modules', 'pkg'), { recursive: true });
  await fs.writeFile(path.join(repoDir, 'node_modules', 'pkg', 'ignored.js'), 'x\n', 'utf8');
  await fs.mkdir(path.join(repoDir, 'src', 'deep', 'nested'), { recursive: true });
  await fs.writeFile(path.join(repoDir, 'src', 'git.mjs'), '// git\n', 'utf8');
  await fs.writeFile(path.join(repoDir, 'src', 'deep', 'nested', 'digital.mjs'), '// digital\n', 'utf8');

  const r1 = await listWorkspaceFiles(repoDir, 'git', 10);
  assert.equal(r1.ok, true);
  assert.equal(r1.cached, false);
  assert.equal(r1.source, 'git');
  assert.equal(r1.files[0].path, 'src/git.mjs', 'basename prefix match must rank first');
  assert.equal(r1.files.some((f) => f.path.includes('node_modules')), false);

  // Second call hits TTL cache
  const r2 = await listWorkspaceFiles(repoDir, 'git', 10);
  assert.equal(r2.cached, true);

  // Add new file & invalidate cache
  await fs.writeFile(path.join(repoDir, 'src', 'git-helper.mjs'), '// helper\n', 'utf8');
  invalidateFileCache(repoDir);
  const r3 = await listWorkspaceFiles(repoDir, 'git-helper', 10);
  assert.equal(r3.cached, false);
  assert.equal(r3.files[0].path, 'src/git-helper.mjs');

  // Non-git fallback skips node_modules and dist
  await fs.mkdir(path.join(plainDir, 'node_modules'), { recursive: true });
  await fs.mkdir(path.join(plainDir, 'dist'), { recursive: true });
  await fs.mkdir(path.join(plainDir, 'lib'), { recursive: true });
  await fs.writeFile(path.join(plainDir, 'node_modules', 'a.js'), 'x', 'utf8');
  await fs.writeFile(path.join(plainDir, 'dist', 'bundle.js'), 'x', 'utf8');
  await fs.writeFile(path.join(plainDir, 'lib', 'auth.mjs'), 'x', 'utf8');

  const pRes = await listWorkspaceFiles(plainDir, 'auth', 10);
  assert.equal(pRes.ok, true);
  assert.equal(pRes.source, 'fs');
  assert.equal(pRes.files.length, 1);
  assert.equal(pRes.files[0].path, 'lib/auth.mjs');
});

test('automations: loadWorkspaceSkills frontmatter + merge priority & expandSkillPrompt', async (t) => {
  const wsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ahub-v3-skills-ws-'));
  const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ahub-v3-skills-home-'));
  t.after(async () => {
    await rmTemp(wsDir);
    await rmTemp(homeDir);
  });

  await fs.mkdir(path.join(wsDir, '.agent-hub', 'commands'), { recursive: true });
  await fs.mkdir(path.join(wsDir, '.claude', 'commands'), { recursive: true });
  await fs.mkdir(path.join(wsDir, '.agent-hub', 'skills', 'audit-sec'), { recursive: true });
  await fs.mkdir(path.join(homeDir, '.agent-hub', 'commands'), { recursive: true });
  await fs.mkdir(path.join(homeDir, '.hermes', 'skills', 'hermes-deploy'), { recursive: true });

  await fs.writeFile(
    path.join(wsDir, '.agent-hub', 'commands', 'review.md'),
    '---\nname: review\ndescription: "Workspace review command"\nagent: claude\nmode: plan\n---\nReview $1 for $2 ($ARGUMENTS)\n',
    'utf8',
  );
  // Duplicate in user home should lose to workspace-hub
  await fs.writeFile(
    path.join(homeDir, '.agent-hub', 'commands', 'review.md'),
    'User fallback review\n',
    'utf8',
  );
  await fs.writeFile(
    path.join(homeDir, '.agent-hub', 'commands', 'standup.md'),
    '# Daily Standup\nSummarize yesterday and today.\n',
    'utf8',
  );
  await fs.writeFile(
    path.join(wsDir, '.claude', 'commands', 'fix-ci.md'),
    'Inspect CI failure: $ARGUMENTS\n',
    'utf8',
  );
  await fs.writeFile(
    path.join(wsDir, '.agent-hub', 'skills', 'audit-sec', 'SKILL.md'),
    '---\nname: audit-sec\ndescription: Security audit skill\n---\nAudit $1 thoroughly.\n',
    'utf8',
  );
  await fs.writeFile(
    path.join(homeDir, '.hermes', 'skills', 'hermes-deploy', 'SKILL.md'),
    '---\nname: hermes-deploy\ndescription: Portable Hermes skill\n---\nDeploy $1 safely.\n',
    'utf8',
  );

  const skills = await loadWorkspaceSkills(
    wsDir,
    [{ id: 'custom-recipe', name: 'Custom Recipe', prompt: 'Do $1 now' }],
    { homeDir },
  );
  const byId = new Map(skills.map((s) => [s.id, s]));

  assert.equal(byId.get('review')?.source, 'workspace-hub');
  assert.equal(byId.get('review')?.description, 'Workspace review command');
  assert.equal(byId.get('review')?.agent, 'claude');
  assert.equal(byId.get('review')?.mode, 'plan');
  assert.equal(byId.get('audit-sec')?.source, 'workspace-skill');
  assert.equal(byId.get('fix-ci')?.source, 'workspace-claude');
  assert.equal(byId.get('standup')?.source, 'user-hub');
  assert.equal(byId.get('hermes-deploy')?.source, 'hermes-skill');
  assert.equal(byId.get('custom-recipe')?.source, 'recipe');

  // Save & delete workspace skill round-trip
  const saved = await saveWorkspaceSkill(wsDir, {
    name: 'triage-bug',
    description: 'Triage failing tests',
    prompt: 'Investigate $ARGUMENTS',
    kind: 'skill',
  });
  assert.equal(saved.ok, true);
  const reloadedSkills = await loadWorkspaceSkills(wsDir, [], { homeDir });
  assert.ok(reloadedSkills.some((s) => s.id === 'triage-bug' && s.source === 'workspace-skill'));
  const deleted = await deleteWorkspaceSkill(wsDir, 'triage-bug');
  assert.equal(deleted.deleted, true);

  // expandSkillPrompt: quoted args, $1..$9, $ARGUMENTS, and no double-expansion
  assert.equal(
    expandSkillPrompt('Target $1 focus $2 all=[$ARGUMENTS]', '"src/auth.mjs" security'),
    'Target src/auth.mjs focus security all=["src/auth.mjs" security]',
  );
  assert.equal(
    expandSkillPrompt('A=$1 B=$2 C=$3', '"literal $2" second'),
    'A=literal $2 B=second C=',
  );
});

test('automations: pure-JS 5-field cron matcher & shortcuts', () => {
  // 2026-12-07 is Monday (dow=1), 09:30 local
  const mon0930 = new Date(2026, 11, 7, 9, 30, 0);
  // 2026-12-06 is Sunday (dow=0), 00:00 local
  const sun0000 = new Date(2026, 11, 6, 0, 0, 0);

  assert.equal(matchesCron('* * * * *', mon0930), true);
  assert.equal(matchesCron('*/15 9-17 * * 1-5', mon0930), true);
  assert.equal(matchesCron('*/15 9-17 * * MON-FRI', mon0930), true);
  assert.equal(matchesCron('0,30 9 7 DEC *', mon0930), true);
  assert.equal(matchesCron('15 9 * * *', mon0930), false);
  assert.equal(matchesCron('@hourly', sun0000), true);
  assert.equal(matchesCron('@daily', sun0000), true);
  assert.equal(matchesCron('@weekly', sun0000), true);
  assert.equal(matchesCron('@daily', mon0930), false);
  assert.equal(matchesCron('0 0 * * 7', sun0000), true, 'dow 7 must match Sunday');

  assert.equal(validateCron('*/5 * * * *').ok, true);
  assert.equal(validateCron('not a cron').ok, false);
  assert.equal(matchesCron('99 * * * *', mon0930), false);
});

test('automations engine: cron ticks, overlap guard, retries, debounced file_watch & deterministic hooks', async (t) => {
  const watchDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ahub-v3-watch-'));
  const runs = [];
  const hookLogs = [];
  const broadcasts = [];
  let retryCounter = 0;
  let releaseSlow;
  const slowGate = new Promise((r) => {
    releaseSlow = r;
  });

  const automations = [
    {
      id: 'cron-retry',
      name: 'Cron Retry Job',
      enabled: true,
      trigger_kind: 'cron',
      cron_expr: '30 9 * * *',
      max_retries: 2,
      prompt: 'Run report',
    },
    {
      id: 'slow-manual',
      name: 'Slow Job',
      enabled: true,
      trigger_kind: 'manual',
      prompt: 'Hold lock',
    },
    {
      id: 'watch-src',
      name: 'Watch Src',
      enabled: true,
      trigger_kind: 'file_watch',
      watch_cwd: watchDir,
      watch_glob: '**/*.mjs',
      debounce_ms: 80,
      cooldown_ms: 1000,
      prompt: 'Check changed files',
    },
    {
      id: 'hook-cmd-ok',
      name: 'Hook Safe Command',
      enabled: true,
      trigger_kind: 'hook',
      hook_event: 'on_turn_done',
      action_kind: 'command',
      command: `"${process.execPath}" -e "console.log('hook-ran-ok')"`,
      cwd: watchDir,
    },
    {
      id: 'hook-cmd-blocked',
      name: 'Hook Blocked Command',
      enabled: true,
      trigger_kind: 'hook',
      hook_event: 'on_turn_done',
      action_kind: 'command',
      command: 'git push origin main',
      cwd: watchDir,
    },
    {
      id: 'hook-prompt',
      name: 'Hook Proposal',
      enabled: true,
      trigger_kind: 'hook',
      hook_event: 'on_proposal',
      prompt: 'Notify reviewer',
    },
  ];

  const watchDispatches = [];
  const engine = createAutomationEngine({
    autoStart: false,
    retryDelayMs: 15,
    listAutomations: () => automations,
    recordRun: (entry) => runs.push(entry),
    onHookLog: (entry) => hookLogs.push(entry),
    broadcast: (ev, data) => broadcasts.push({ ev, data }),
    onDispatch: async (auto, ctx) => {
      if (auto.id === 'cron-retry') {
        retryCounter += 1;
        if (retryCounter < 2) return { ok: false, error: 'transient failure' };
        return { ok: true, output: 'succeeded on attempt 2' };
      }
      if (auto.id === 'slow-manual') {
        await slowGate;
        return { ok: true };
      }
      if (auto.id === 'watch-src') {
        watchDispatches.push(ctx);
        return { ok: true };
      }
      return { ok: true, event: ctx.event };
    },
  });

  t.after(async () => {
    releaseSlow();
    await engine.shutdown();
    await rmTemp(watchDir);
  });

  // 1. Cron tick with retry + same-minute deduplication
  const t0930 = new Date(2026, 11, 7, 9, 30, 0);
  const res1 = await engine.tick(t0930);
  assert.equal(res1.length, 1);
  assert.equal(res1[0].ok, true);
  assert.equal(res1[0].run.attempts, 2);
  assert.equal(retryCounter, 2);

  // Same minute must NOT double-trigger
  const resDup = await engine.tick(t0930);
  assert.equal(resDup.length, 0);

  // 2. Overlap guard on manual trigger
  const slowPromise = engine.triggerManual('slow-manual');
  await new Promise((r) => setTimeout(r, 20));
  const overlap = await engine.triggerManual('slow-manual');
  assert.equal(overlap.skipped, true);
  assert.equal(overlap.reason, 'already_running');
  releaseSlow();
  const slowDone = await slowPromise;
  assert.equal(slowDone.ok, true);

  // 3. Deterministic hooks: safe command runs, protected command refused, prompt hook dispatched
  const hookResults = await engine.fireHook('on_turn_done', { channel: 'general', runId: 'r1' });
  assert.equal(hookResults.length, 2);
  const okHook = hookResults.find((h) => h.run?.automationId === 'hook-cmd-ok');
  const badHook = hookResults.find((h) => h.run?.automationId === 'hook-cmd-blocked');
  assert.equal(okHook?.ok, true);
  assert.match(okHook?.run?.output || '', /hook-ran-ok/);
  assert.equal(badHook?.ok, false);
  assert.match(badHook?.run?.error || '', /refused/i);

  const propHooks = await engine.fireHook('on_proposal', { seq: 42 });
  assert.equal(propHooks.length, 1);
  assert.equal(propHooks[0].ok, true);
  assert.ok(hookLogs.length >= 3);
  assert.ok(broadcasts.some((b) => b.ev === 'automation_run'));

  // 4. Debounced file_watch ignoring node_modules and triggering once for rapid writes
  const reloaded = await engine.reload();
  assert.equal(reloaded.ok, true);
  assert.equal(reloaded.watchers, 1);

  await fs.mkdir(path.join(watchDir, 'node_modules'), { recursive: true });
  await fs.writeFile(path.join(watchDir, 'node_modules', 'ignore.mjs'), 'ignored\n', 'utf8');
  await fs.writeFile(path.join(watchDir, 'app.mjs'), 'v1\n', 'utf8');
  await fs.writeFile(path.join(watchDir, 'app.mjs'), 'v2\n', 'utf8');

  for (let i = 0; i < 40 && watchDispatches.length === 0; i++) {
    await new Promise((r) => setTimeout(r, 40));
  }
  assert.equal(watchDispatches.length, 1, 'debounced file_watch should coalesce rapid writes into 1 dispatch');
  assert.ok(watchDispatches[0].files.some((f) => f.endsWith('app.mjs')));
  assert.equal(
    watchDispatches[0].files.some((f) => f.includes('node_modules')),
    false,
    'node_modules changes must be ignored',
  );
});

// ============================================================================
// 5. v3.4.0 — Worktree Auto-Bootstrap, Key Detection, GitHub Issues/PRs & MCP Worktree Tools
// ============================================================================

test('worktrees v3.4: detectWorktreeKey pure string path classification (hub, runner, main)', () => {
  assert.equal(detectWorktreeKey(''), 'main');
  assert.equal(detectWorktreeKey(null), 'main');
  assert.equal(detectWorktreeKey('/repo/project'), 'main');
  assert.equal(detectWorktreeKey('C:\\Users\\dev\\repo'), 'main');

  // Hub-managed worktrees (POSIX, Windows, mixed case, nested subdirs)
  assert.equal(detectWorktreeKey('/repo/.agent-hub-worktrees/codex-auth'), 'hub:codex-auth');
  assert.equal(detectWorktreeKey('C:\\repo\\.agent-hub-worktrees\\Claude-Fix\\src\\auth'), 'hub:claude-fix');
  assert.equal(detectWorktreeKey('C:\\repo\\.AGENT-HUB-WORKTREES\\Gemini-PR-12\\'), 'hub:gemini-pr-12');

  // Runner-managed worktrees (POSIX, Windows, mixed case, nested subdirs)
  assert.equal(detectWorktreeKey('/tmp/data/runners/codex/worktree'), 'runner:codex');
  assert.equal(detectWorktreeKey('C:\\data\\runners\\Claude-2\\worktree\\src'), 'runner:claude-2');
  assert.equal(detectWorktreeKey('C:\\data\\Runners\\Opencode\\Worktree'), 'runner:opencode');

  // Non-matching runner path or traversal segments must fall back safely to 'main'
  assert.equal(detectWorktreeKey('/tmp/data/runners/codex/other'), 'main');
  assert.equal(detectWorktreeKey('/repo/.agent-hub-worktrees/..'), 'main');
  assert.equal(detectWorktreeKey('/repo/.agent-hub-worktrees/bad..id'), 'main');
});

test('worktrees v3.4: createWorktree auto-bootstrap copies untracked .env*, skips tracked/symlinks, links ignored deps', async (t) => {
  const repoDir = await initTempRepo('ahub-v34-boot-');
  const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ahub-v34-outside-'));
  t.after(async () => {
    await rmTemp(repoDir);
    await rmTemp(outsideDir);
  });

  // Track .env (MUST be skipped by bootstrap because it is git-tracked!)
  await fs.writeFile(path.join(repoDir, '.gitignore'), '.env.local\n.env.development\n.env.test\nnode_modules/\n.venv/\n', 'utf8');
  await fs.writeFile(path.join(repoDir, '.env'), 'TRACKED_ENV=1\n', 'utf8');
  await commitChanges(repoDir, { message: 'commit gitignore and tracked .env', stageAll: true });

  // Untracked regular env files (MUST be copied)
  await fs.writeFile(path.join(repoDir, '.env.local'), 'LOCAL_SECRET=hello-local\n', 'utf8');
  await fs.writeFile(path.join(repoDir, '.env.development'), 'DEV_MODE=true\n', 'utf8');

  // Symlinked .env.test (MUST be skipped!)
  const outsideSecret = path.join(outsideDir, 'secret.txt');
  await fs.writeFile(outsideSecret, 'DO_NOT_COPY=1\n', 'utf8');
  let symlinkCreated = false;
  try {
    await fs.symlink(outsideSecret, path.join(repoDir, '.env.test'), 'file');
    symlinkCreated = true;
  } catch {
    // Fallback to junction when Windows file symlinks require Developer Mode
    await fs.symlink(outsideDir, path.join(repoDir, '.env.test'), 'junction');
    symlinkCreated = true;
  }
  assert.equal(symlinkCreated, true);

  // Ignored dependency dirs (MUST be linked)
  await fs.mkdir(path.join(repoDir, 'node_modules', 'demo-pkg'), { recursive: true });
  await fs.writeFile(path.join(repoDir, 'node_modules', 'demo-pkg', 'index.js'), 'export const v = 42;\n', 'utf8');
  await fs.mkdir(path.join(repoDir, '.venv', 'bin'), { recursive: true });
  await fs.writeFile(path.join(repoDir, '.venv', 'bin', 'marker.txt'), 'venv-ok\n', 'utf8');

  // Non-ignored venv dir (MUST NOT be linked)
  await fs.mkdir(path.join(repoDir, 'venv'), { recursive: true });
  await fs.writeFile(path.join(repoDir, 'venv', 'unignored.txt'), 'nope\n', 'utf8');

  // 1. Default bootstrap=true
  const res = await createWorktree(repoDir, { agent: 'codex', slug: 'boot-on' });
  assert.equal(res.ok, true);
  assert.deepEqual(res.bootstrapped.copied, ['.env.local', '.env.development']);
  assert.equal(res.bootstrapped.copied.includes('.env'), false, 'git-tracked .env must not be copied');
  assert.equal(res.bootstrapped.copied.includes('.env.test'), false, 'symlinked .env.test must be skipped');
  assert.deepEqual(res.bootstrapped.linked, ['node_modules', '.venv']);
  assert.equal(res.bootstrapped.linked.includes('venv'), false, 'non-ignored venv dir must not be linked');

  const wtPath = res.worktree.path;
  assert.equal(await fs.readFile(path.join(wtPath, '.env.local'), 'utf8'), 'LOCAL_SECRET=hello-local\n');
  assert.equal(await fs.readFile(path.join(wtPath, '.env.development'), 'utf8'), 'DEV_MODE=true\n');
  await assert.rejects(() => fs.lstat(path.join(wtPath, '.env.test')), 'symlinked .env.test must not exist in worktree');
  await assert.rejects(() => fs.lstat(path.join(wtPath, 'venv')), 'non-ignored venv must not be linked');

  const nmStat = await fs.lstat(path.join(wtPath, 'node_modules'));
  assert.equal(nmStat.isSymbolicLink(), true, 'node_modules must be linked as symlink/junction');
  assert.equal(
    await fs.readFile(path.join(wtPath, 'node_modules', 'demo-pkg', 'index.js'), 'utf8'),
    'export const v = 42;\n',
  );
  assert.equal(await fs.readFile(path.join(wtPath, '.venv', 'bin', 'marker.txt'), 'utf8'), 'venv-ok\n');

  assert.equal(res.worktree.dirty_count, 0, 'bootstrapped worktree must remain git-clean (incl. POSIX symlinks)');

  // Removing the bootstrapped worktree must NOT delete repoDir/node_modules contents!
  const rmRes = await removeWorktree(repoDir, 'codex-boot-on', { force: false });
  assert.equal(rmRes.removed, true);
  assert.equal(
    await fs.readFile(path.join(repoDir, 'node_modules', 'demo-pkg', 'index.js'), 'utf8'),
    'export const v = 42;\n',
    'removing worktree must preserve source node_modules contents',
  );

  // 2. bootstrap: false disables copying and linking
  const noBoot = await createWorktree(repoDir, { agent: 'codex', slug: 'boot-off', bootstrap: false });
  assert.equal(noBoot.ok, true);
  assert.deepEqual(noBoot.bootstrapped, { copied: [], linked: [] });
  await assert.rejects(() => fs.lstat(path.join(noBoot.worktree.path, '.env.local')));
  await assert.rejects(() => fs.lstat(path.join(noBoot.worktree.path, 'node_modules')));
});

test('git v3.4: listGitHubIssues, listGitHubPrs & getPrFeedback with mock gh CLI + validation + unavailable fallback', async (t) => {
  const repoDir = await initTempRepo('ahub-v34-gh-');
  const nonGitDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ahub-v34-nongit-'));
  const binDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ahub-v34-ghbin-'));
  t.after(async () => {
    await rmTemp(repoDir);
    await rmTemp(nonGitDir);
    await rmTemp(binDir);
  });

  async function writeMockGh(name, scriptBody) {
    const mjsPath = path.join(binDir, `${name}.mjs`);
    await fs.writeFile(mjsPath, `#!/usr/bin/env node\n${scriptBody}\n`, 'utf8');
    if (process.platform === 'win32') {
      const cmdPath = path.join(binDir, `${name}.cmd`);
      await fs.writeFile(cmdPath, `@echo off\r\nnode "%~dp0\\${name}.mjs" %*\r\n`, 'utf8');
      return cmdPath;
    }
    await fs.chmod(mjsPath, 0o755);
    return mjsPath;
  }

  const okGh = await writeMockGh(
    'mock-gh-ok',
    `
const args = process.argv.slice(2);
if (args[0] === 'issue' && args[1] === 'list') {
  const limitIdx = args.indexOf('--limit');
  const limitVal = limitIdx !== -1 ? args[limitIdx + 1] : '';
  const stateIdx = args.indexOf('--state');
  const stateVal = stateIdx !== -1 ? args[stateIdx + 1] : '';
  const longBody = 'x'.repeat(2500);
  process.stdout.write(JSON.stringify([
    {
      number: 42,
      title: 'Fix auth race (state=' + stateVal + ',limit=' + limitVal + ')',
      state: 'OPEN',
      labels: [{ name: 'bug' }, { name: 'security' }],
      author: { login: 'alice' },
      updatedAt: '2026-12-07T10:00:00Z',
      url: 'https://github.com/org/repo/issues/42',
      body: longBody,
    },
  ]));
  process.exit(0);
}
if (args[0] === 'pr' && args[1] === 'list') {
  process.stdout.write(JSON.stringify([
    {
      number: 77,
      title: 'Add worktree auto-bootstrap',
      state: 'OPEN',
      headRefName: 'feat/worktree-boot',
      baseRefName: 'main',
      author: { login: 'bob' },
      updatedAt: '2026-12-07T11:00:00Z',
      url: 'https://github.com/org/repo/pull/77',
      isDraft: false,
      reviewDecision: 'CHANGES_REQUESTED',
      statusCheckRollup: [
        { name: 'CI / unit', conclusion: 'SUCCESS' },
        { name: 'CI / lint', conclusion: 'FAILURE' },
        { name: 'CI / build', state: 'ERROR' },
        { name: 'CI / e2e', conclusion: 'TIMED_OUT' },
        { name: 'CI / security', conclusion: 'ACTION_REQUIRED' },
        { name: 'CI / macos', conclusion: 'CANCELLED' },
        { name: 'CI / deploy', status: 'IN_PROGRESS', conclusion: '' },
      ],
    },
  ]));
  process.exit(0);
}
if (args[0] === 'pr' && args[1] === 'view') {
  process.stdout.write(JSON.stringify({
    number: Number(args[2]),
    title: 'Add worktree auto-bootstrap',
    url: 'https://github.com/org/repo/pull/' + args[2],
    headRefName: 'feat/worktree-boot',
    baseRefName: 'main',
    statusCheckRollup: [
      { name: 'CI / unit', conclusion: 'SUCCESS', detailsUrl: 'https://github.com/org/repo/runs/1' },
      { name: 'CI / lint', conclusion: 'FAILURE', detailsUrl: 'https://github.com/org/repo/runs/2' },
      { context: 'codeql', state: 'ERROR', targetUrl: 'https://github.com/org/repo/runs/3' },
    ],
    reviews: [
      { author: { login: 'carol' }, body: '   ', submittedAt: '2026-12-07T11:05:00Z', state: 'COMMENTED' },
      { author: { login: 'dave' }, body: 'Please guard symlink copies with lstat.', submittedAt: '2026-12-07T11:10:00Z', state: 'CHANGES_REQUESTED' },
    ],
    comments: [
      { author: { login: 'eve' }, body: 'Lint failed on unused import.', createdAt: '2026-12-07T11:15:00Z' },
    ],
  }));
  process.exit(0);
}
process.stderr.write('unexpected args: ' + args.join(' '));
process.exit(1);
`,
  );

  const unauthGh = await writeMockGh(
    'mock-gh-unauth',
    `process.stderr.write('You are not logged into any GitHub hosts. Run gh auth login to authenticate.'); process.exit(1);`,
  );

  // 1. listGitHubIssues: normalization, body truncation (2000 chars), state & limit clamping
  const issuesRes = await listGitHubIssues(repoDir, { state: 'all', limit: 999, ghBin: okGh });
  assert.equal(issuesRes.ok, true);
  assert.equal(issuesRes.available, true);
  assert.equal(issuesRes.issues.length, 1);
  assert.equal(issuesRes.issues[0].number, 42);
  assert.match(issuesRes.issues[0].title, /state=all,limit=50/);
  assert.deepEqual(issuesRes.issues[0].labels, ['bug', 'security']);
  assert.equal(issuesRes.issues[0].author, 'alice');
  assert.equal(issuesRes.issues[0].body.length, 2000);

  await assert.rejects(
    () => listGitHubIssues(repoDir, { state: 'invalid', ghBin: okGh }),
    (err) => err?.status === 400,
  );

  // Graceful unavailable cases (missing gh, unauthenticated gh, non-git dir)
  const missingIssues = await listGitHubIssues(repoDir, { ghBin: 'gh-nonexistent-v34-test' });
  assert.equal(missingIssues.ok, true);
  assert.equal(missingIssues.available, false);
  assert.deepEqual(missingIssues.issues, []);

  const unauthIssues = await listGitHubIssues(repoDir, { ghBin: unauthGh });
  assert.equal(unauthIssues.ok, true);
  assert.equal(unauthIssues.available, false);
  assert.match(unauthIssues.reason, /auth/i);
  assert.deepEqual(unauthIssues.issues, []);

  const nonGitIssues = await listGitHubIssues(nonGitDir, { ghBin: okGh });
  assert.equal(nonGitIssues.ok, true);
  assert.equal(nonGitIssues.available, false);
  assert.deepEqual(nonGitIssues.issues, []);

  // 2. listGitHubPrs: failedChecksCount counts FAILURE/ERROR/TIMED_OUT/ACTION_REQUIRED/CANCELLED
  const prsRes = await listGitHubPrs(repoDir, { state: 'open', limit: 10, ghBin: okGh });
  assert.equal(prsRes.ok, true);
  assert.equal(prsRes.available, true);
  assert.equal(prsRes.prs.length, 1);
  assert.equal(prsRes.prs[0].number, 77);
  assert.equal(prsRes.prs[0].author, 'bob');
  assert.equal(prsRes.prs[0].failedChecksCount, 5);
  assert.equal(prsRes.prs[0].checks.failed, 5);
  assert.equal(prsRes.prs[0].checks.passed, 1);
  assert.equal(prsRes.prs[0].checks.pending, 1);

  await assert.rejects(
    () => listGitHubPrs(repoDir, { state: 'bogus', ghBin: okGh }),
    (err) => err?.status === 400,
  );

  const missingPrs = await listGitHubPrs(repoDir, { ghBin: 'gh-nonexistent-v34-test' });
  assert.equal(missingPrs.ok, true);
  assert.equal(missingPrs.available, false);
  assert.deepEqual(missingPrs.prs, []);

  // 3. getPrFeedback: strict prNumber validation, failedChecks, empty-review skip, summaryMarkdown
  for (const badNum of [0, -1, 1.5, 10_000_000, '12abc', '12 --flag', '', null]) {
    await assert.rejects(
      () => getPrFeedback(repoDir, badNum, { ghBin: okGh }),
      (err) => err?.status === 400,
      `expected 400 for invalid prNumber=${JSON.stringify(badNum)}`,
    );
  }

  const fb = await getPrFeedback(repoDir, 77, { ghBin: okGh });
  assert.equal(fb.ok, true);
  assert.equal(fb.available, true);
  assert.equal(fb.pr.number, 77);
  assert.equal(fb.failedChecks.length, 2);
  assert.deepEqual(fb.failedChecks[0], {
    name: 'CI / lint',
    state: 'FAILURE',
    link: 'https://github.com/org/repo/runs/2',
  });
  assert.deepEqual(fb.failedChecks[1], {
    name: 'codeql',
    state: 'ERROR',
    link: 'https://github.com/org/repo/runs/3',
  });
  // Empty review from 'carol' MUST be skipped; 'dave' review + 'eve' comment kept in order
  assert.equal(fb.reviewComments.length, 2);
  assert.equal(fb.reviewComments[0].author, 'dave');
  assert.equal(fb.reviewComments[0].state, 'CHANGES_REQUESTED');
  assert.equal(fb.reviewComments[1].author, 'eve');
  assert.equal(fb.reviewComments[1].state, 'COMMENT');
  assert.match(fb.summaryMarkdown, /PR #77: Add worktree auto-bootstrap/);
  assert.match(fb.summaryMarkdown, /CI \/ lint/);
  assert.match(fb.summaryMarkdown, /Please guard symlink copies with lstat/);
  assert.match(fb.summaryMarkdown, /Lint failed on unused import/);

  const missingFb = await getPrFeedback(repoDir, 77, { ghBin: 'gh-nonexistent-v34-test' });
  assert.equal(missingFb.ok, false);
  assert.equal(missingFb.available, false);
  assert.equal(missingFb.ghMissing, true);
});

test('mcp v3.4: 44 MCP tools including hub_worktree_list/create/diff/merge & hub_claim worktree arg', async (t) => {
  const repoDir = await initTempRepo('ahub-v34-mcp-');
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ahub-v34-mcpdata-'));
  const db = new HubDB(':memory:', { aliases: DEFAULT_ALIASES, defaultHuman: 'human' });
  t.after(async () => {
    db.close();
    await rmTemp(repoDir);
    await rmTemp(dataDir);
  });

  // Prepare an untracked .env.local to verify MCP hub_worktree_create returns bootstrapped summary
  await fs.writeFile(path.join(repoDir, '.gitignore'), '.env.local\n', 'utf8');
  await commitChanges(repoDir, { message: 'add gitignore', stageAll: true });
  await fs.writeFile(path.join(repoDir, '.env.local'), 'MCP_BOOT=1\n', 'utf8');

  const events = [];
  const runtime = {
    db,
    config: {
      hubName: 'Test Hub',
      preset: 'coding',
      rootDir: repoDir,
      dataDir,
      aliases: DEFAULT_ALIASES,
      defaultHuman: 'human',
    },
    broadcastEvent: (ev, payload) => events.push({ ev, payload }),
    getActiveWaiters: () => new Set(),
    postAndBroadcast: (p) => ({ message: db.postMessage(p) }),
    waitForMessages: async () => ({ woke: false, timeout: true, messages: [] }),
  };

  // 1. tools/list exposes 44 tools including the 4 worktree tools
  assert.equal(MCP_TOOLS.length, 44);
  const listRpc = await handleMcpRpc(runtime, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, 'claude');
  const toolNames = new Set(listRpc.result.tools.map((tool) => tool.name));
  assert.equal(listRpc.result.tools.length, 44);
  for (const name of ['hub_worktree_list', 'hub_worktree_create', 'hub_worktree_diff', 'hub_worktree_merge']) {
    assert.ok(toolNames.has(name), `expected MCP tool ${name}`);
  }
  const claimSchema = listRpc.result.tools.find((tool) => tool.name === 'hub_claim')?.inputSchema;
  assert.equal(claimSchema?.properties?.worktree?.type, 'string');

  // 2. hub_worktree_create
  const createRpc = await handleMcpRpc(
    runtime,
    {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'hub_worktree_create', arguments: { agent: 'codex', slug: 'mcp-feat' } },
    },
    'codex',
  );
  assert.equal(createRpc.result.isError, false);
  const created = createRpc.result.structuredContent;
  assert.equal(created.ok, true);
  assert.equal(created.worktree.id, 'codex-mcp-feat');
  assert.deepEqual(created.bootstrapped.copied, ['.env.local']);

  // 3. hub_worktree_list
  const wtListRpc = await handleMcpRpc(
    runtime,
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'hub_worktree_list', arguments: {} } },
    'codex',
  );
  assert.equal(wtListRpc.result.isError, false);
  assert.ok(wtListRpc.result.structuredContent.worktrees.some((w) => w.id === 'codex-mcp-feat'));

  // 4. Write & commit a change in the worktree, then inspect via hub_worktree_diff
  await fs.writeFile(path.join(created.worktree.path, 'feature.txt'), 'mcp worktree diff line\n', 'utf8');
  const diffRpc = await handleMcpRpc(
    runtime,
    {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'hub_worktree_diff', arguments: { id: 'codex-mcp-feat' } },
    },
    'codex',
  );
  assert.equal(diffRpc.result.isError, false);
  assert.equal(diffRpc.result.structuredContent.files_changed, 1);
  assert.match(diffRpc.result.structuredContent.diff, /mcp worktree diff line/);

  await runGit(['add', 'feature.txt'], created.worktree.path);
  await runGit(['commit', '-m', 'add feature via mcp'], created.worktree.path);

  // 5. hub_worktree_merge (squash + remove_after)
  const mergeRpc = await handleMcpRpc(
    runtime,
    {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'hub_worktree_merge',
        arguments: {
          id: 'codex-mcp-feat',
          strategy: 'squash',
          remove_after: true,
          message: 'Merge mcp-feat cleanly',
        },
      },
    },
    'codex',
  );
  assert.equal(mergeRpc.result.isError, false);
  assert.equal(mergeRpc.result.structuredContent.ok, true);
  assert.equal(mergeRpc.result.structuredContent.merged, true);
  assert.equal(mergeRpc.result.structuredContent.removed, true);
  assert.equal(await fs.readFile(path.join(repoDir, 'feature.txt'), 'utf8'), 'mcp worktree diff line\n');

  // 6. hub_claim passes optional worktree arg through to db.claimTarget & preserves it on update when omitted
  const claimRpc = await handleMcpRpc(
    runtime,
    {
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: {
        name: 'hub_claim',
        arguments: {
          scope_key: 'wt:auth',
          target: 'Auth worktree scope',
          owner: 'codex',
          paths: ['src/auth/**'],
          worktree: 'hub:codex-auth',
        },
      },
    },
    'codex',
  );
  assert.equal(claimRpc.result.isError, false);
  assert.equal(claimRpc.result.structuredContent.ok, true);
  assert.equal(claimRpc.result.structuredContent.claim.worktree, 'hub:codex-auth');

  // Re-claiming without worktree preserves existing worktree
  const claimUpdateRpc = await handleMcpRpc(
    runtime,
    {
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: {
        name: 'hub_claim',
        arguments: {
          scope_key: 'wt:auth',
          target: 'Auth worktree scope updated',
          owner: 'codex',
          paths: ['src/auth/**'],
        },
      },
    },
    'codex',
  );
  assert.equal(claimUpdateRpc.result.isError, false);
  assert.equal(claimUpdateRpc.result.structuredContent.claim.worktree, 'hub:codex-auth');
});
