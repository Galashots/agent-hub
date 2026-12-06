// Slide-Out Git Diff, Inline Review Comments & Commit/Push/PR/CI Drawer (Agent Hub v3.0)
// Pure, zero-dependency, strict-CSP safe renderers + unified/split diff parser.
import { iconSvg } from './icons.js';
import { escHtml } from './markdown.js';
import { parseDiffLines } from './kitchen.js';

export const DIFF_SCOPES = [
  { id: 'unstaged', label: 'Unstaged' },
  { id: 'staged', label: 'Staged' },
  { id: 'all', label: 'All' },
  { id: 'branch', label: 'Branch' },
  { id: 'checkpoint', label: 'Checkpoint' },
];

const STATUS_BADGE = {
  M: { cls: 'diff-st-m', label: 'M', title: 'Modified' },
  A: { cls: 'diff-st-a', label: 'A', title: 'Added' },
  D: { cls: 'diff-st-d', label: 'D', title: 'Deleted' },
  R: { cls: 'diff-st-r', label: 'R', title: 'Renamed' },
  '??': { cls: 'diff-st-u', label: '??', title: 'Untracked' },
  U: { cls: 'diff-st-u', label: 'U', title: 'Unmerged' },
};

function statusInfo(raw) {
  const s = String(raw || 'M').trim().toUpperCase();
  if (s === '??' || s === '?') return STATUS_BADGE['??'];
  return STATUS_BADGE[s[0]] || STATUS_BADGE.M;
}

/**
 * Pair unified diff lines into side-by-side split rows for Split Diff mode.
 * Pure & deterministic; preserves line numbers and commentability on both sides.
 */
export function buildSplitDiffRows(parsedLines = []) {
  const rows = [];
  let i = 0;
  while (i < parsedLines.length) {
    const cur = parsedLines[i];
    if (cur.cls === 'meta' || cur.cls === 'hunk') {
      rows.push({ kind: cur.cls, text: cur.text, file: cur.file });
      i++;
      continue;
    }
    if (cur.cls === 'ctx') {
      rows.push({ kind: 'pair', left: cur, right: cur });
      i++;
      continue;
    }
    const dels = [];
    const adds = [];
    while (i < parsedLines.length && parsedLines[i].cls === 'del') {
      dels.push(parsedLines[i]);
      i++;
    }
    while (i < parsedLines.length && parsedLines[i].cls === 'add') {
      adds.push(parsedLines[i]);
      i++;
    }
    const count = Math.max(dels.length, adds.length);
    for (let k = 0; k < count; k++) {
      rows.push({ kind: 'pair', left: dels[k] || null, right: adds[k] || null });
    }
  }
  return rows;
}

function renderUnifiedRows(parsed, commentedSet) {
  if (!parsed.length) {
    return '<div class="diff-empty-note mono-meta">No diff lines in this view.</div>';
  }
  return parsed
    .map((entry) => {
      if (entry.commentable && entry.line) {
        const ref = `${entry.file}:L${entry.line}`;
        const commented = commentedSet.has(ref) ? ' is-commented' : '';
        return `<div class="diff-line ${entry.cls} is-commentable${commented}" data-diff-file="${escHtml(entry.file)}" data-diff-line="${entry.line}" data-diff-text="${escHtml(entry.text)}" role="button" tabindex="0" title="Click to add inline review comment on ${escHtml(ref)} (Shift+click for instant chip)"><span class="diff-lineno">${entry.line}</span><span class="diff-code">${escHtml(entry.text || ' ')}</span><span class="diff-comment-hint" aria-hidden="true">+</span></div>`;
      }
      return `<div class="diff-line ${entry.cls}"><span class="diff-lineno"></span><span class="diff-code">${escHtml(entry.text || ' ')}</span></div>`;
    })
    .join('');
}

function renderSplitCell(entry, side, commentedSet) {
  if (!entry) {
    return `<div class="diff-split-cell diff-split-empty" data-side="${side}"><span class="diff-lineno"></span><span class="diff-code"> </span></div>`;
  }
  if (entry.commentable && entry.line) {
    const ref = `${entry.file}:L${entry.line}`;
    const commented = commentedSet.has(ref) ? ' is-commented' : '';
    return `<div class="diff-split-cell diff-line ${entry.cls} is-commentable${commented}" data-side="${side}" data-diff-file="${escHtml(entry.file)}" data-diff-line="${entry.line}" data-diff-text="${escHtml(entry.text)}" role="button" tabindex="0" title="Click to add review comment on ${escHtml(ref)}"><span class="diff-lineno">${entry.line}</span><span class="diff-code">${escHtml(entry.text || ' ')}</span><span class="diff-comment-hint" aria-hidden="true">+</span></div>`;
  }
  return `<div class="diff-split-cell diff-line ${entry.cls}" data-side="${side}"><span class="diff-lineno"></span><span class="diff-code">${escHtml(entry.text || ' ')}</span></div>`;
}

function renderSplitRows(parsed, commentedSet) {
  const rows = buildSplitDiffRows(parsed);
  if (!rows.length) {
    return '<div class="diff-empty-note mono-meta">No diff lines in this view.</div>';
  }
  return rows
    .map((r) => {
      if (r.kind === 'meta' || r.kind === 'hunk') {
        return `<div class="diff-split-banner diff-line ${r.kind}"><span class="diff-code">${escHtml(r.text || ' ')}</span></div>`;
      }
      return `<div class="diff-split-row">${renderSplitCell(r.left, 'old', commentedSet)}${renderSplitCell(r.right, 'new', commentedSet)}</div>`;
    })
    .join('');
}

function formatCiPill(pr) {
  if (!pr || !pr.pr) return '';
  const info = pr.pr;
  const checksSummary =
    pr.checks && !Array.isArray(pr.checks) && typeof pr.checks === 'object' ? pr.checks : null;
  const checksList = Array.isArray(pr.checks)
    ? pr.checks
    : Array.isArray(info.statusCheckRollup)
      ? info.statusCheckRollup
      : Array.isArray(info.checks)
        ? info.checks
        : [];
  let stateCls = 'ci-neutral';
  let label = 'PR';
  if (checksSummary && Number(checksSummary.total || 0) > 0) {
    const total = Number(checksSummary.total || 0);
    const failed = Number(checksSummary.failed || 0);
    const pending = Number(checksSummary.pending || 0);
    const passed = Number(checksSummary.passed || 0);
    if (failed > 0 || checksSummary.state === 'fail') {
      stateCls = 'ci-fail';
      label = `CI ${failed} failed`;
    } else if (pending > 0 || checksSummary.state === 'pending') {
      stateCls = 'ci-pending';
      label = `CI ${pending} running`;
    } else {
      stateCls = 'ci-pass';
      label = `CI ${passed || total}/${total} passed`;
    }
  } else if (checksList.length) {
    const failed = checksList.filter((c) => /fail|error|cancel|timed_out/i.test(String(c.state || c.conclusion || c.bucket || ''))).length;
    const pending = checksList.filter((c) => /pending|queued|in_progress|running/i.test(String(c.state || c.status || c.bucket || ''))).length;
    if (failed > 0) {
      stateCls = 'ci-fail';
      label = `CI ${failed} failed`;
    } else if (pending > 0) {
      stateCls = 'ci-pending';
      label = `CI ${pending} running`;
    } else {
      stateCls = 'ci-pass';
      label = `CI ${checksList.length}/${checksList.length} passed`;
    }
  } else if (info.state) {
    label = String(info.state).toLowerCase();
  }
  const num = info.number ? `#${info.number}` : 'PR';
  const safeUrl = /^https?:\/\/[^\s]+$/i.test(String(info.url || '')) ? String(info.url) : '';
  if (safeUrl) {
    return `<a class="diff-ci-pill ${stateCls}" href="${escHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" title="${escHtml(info.title || 'Open Pull Request')}">${iconSvg('externalLink')}<span>${escHtml(`${num} · ${label}`)}</span></a>`;
  }
  return `<span class="diff-ci-pill ${stateCls}">${escHtml(`${num} · ${label}`)}</span>`;
}

/**
 * Render the complete Slide-Out Git Diff, Inline Review & Commit/Push/PR/CI Drawer body.
 */
export function renderDiffDrawer({
  status = null,
  diffData = null,
  branches = null,
  checkpoints = [],
  prStatus = null,
  scope = 'unstaged',
  viewMode = 'unified',
  selectedFile = '',
  fileFilter = '',
  selectedCheckpoint = '',
  commitMessage = '',
  prFormOpen = false,
  loading = false,
  busyAction = '',
  error = '',
  diffChips = [],
} = {}) {
  if (status && status.isGit === false) {
    return `<div class="empty-state compact">
      <h3>Not a Git workspace</h3>
      <p>Point this session at a Git repository in Session Settings to inspect diffs, attach inline review comments, commit, push, or open PRs.</p>
    </div>`;
  }

  const branchName = status?.branch || diffData?.branch || 'HEAD';
  const ahead = Number(status?.ahead || 0);
  const behind = Number(status?.behind || 0);
  const syncMeta = ahead || behind ? `${ahead ? `↑${ahead}` : ''}${ahead && behind ? ' ' : ''}${behind ? `↓${behind}` : ''}` : '';
  const statusFiles = Array.isArray(status?.files) ? status.files : [];
  const diffFiles = Array.isArray(diffData?.files) ? diffData.files : [];

  // Build unified file list depending on scope
  const mergedFiles =
    scope === 'unstaged'
      ? statusFiles.filter((f) => f.unstaged || f.untracked)
      : scope === 'staged'
        ? statusFiles.filter((f) => f.staged)
        : scope === 'all'
          ? statusFiles
          : diffFiles;

  const q = String(fileFilter || '').trim().toLowerCase();
  const visibleFiles = q
    ? mergedFiles.filter((f) => String(f.path || '').toLowerCase().includes(q))
    : mergedFiles;

  const activeFilePath =
    selectedFile && visibleFiles.some((f) => f.path === selectedFile)
      ? selectedFile
      : visibleFiles[0]?.path || '';

  const branchList = Array.isArray(branches?.local) && branches.local.length
    ? branches.local
    : Array.isArray(branches?.branches)
      ? branches.branches
      : Array.isArray(branches)
        ? branches
        : [];

  const branchSelectHtml = branchList.length
    ? `<select class="field-select compact diff-branch-select" data-diff-branch-select="1" aria-label="Switch git branch">
        ${branchList
          .slice(0, 40)
          .map((b) => {
            const name = typeof b === 'string' ? b : b.name || b.branch || '';
            if (!name) return '';
            return `<option value="${escHtml(name)}"${name === branchName ? ' selected' : ''}>${escHtml(name)}</option>`;
          })
          .join('')}
      </select>`
    : `<span class="diff-branch-chip">${iconSvg('gitBranch')}<code>${escHtml(branchName)}</code></span>`;

  const scopeTabsHtml = DIFF_SCOPES.map(
    (s) =>
      `<button type="button" class="diff-scope-tab${scope === s.id ? ' active' : ''}" data-diff-scope="${escHtml(s.id)}" aria-pressed="${scope === s.id ? 'true' : 'false'}">${escHtml(s.label)}</button>`,
  ).join('');

  const checkpointPickerHtml =
    scope === 'checkpoint'
      ? `<div class="diff-checkpoint-row">
          <label class="sr-only" for="diffCheckpointSelect">Turn checkpoint</label>
          <select id="diffCheckpointSelect" class="field-select compact flex-1" data-diff-checkpoint-select="1">
            ${
              checkpoints.length
                ? checkpoints
                    .map((cp) => {
                      const ref = cp.ref || '';
                      const lbl = [cp.label || cp.runId || ref.split('/').pop(), cp.createdAt ? new Date(cp.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''].filter(Boolean).join(' · ');
                      return `<option value="${escHtml(ref)}"${ref === selectedCheckpoint ? ' selected' : ''}>${escHtml(lbl)}</option>`;
                    })
                    .join('')
                : '<option value="">No turn checkpoints recorded yet</option>'
            }
          </select>
        </div>`
      : '';

  const filesTreeHtml = visibleFiles.length
    ? visibleFiles
        .map((f) => {
          const st = statusInfo(f.untracked ? '??' : f.status);
          const add = Number(f.additions ?? f.added ?? 0);
          const del = Number(f.deletions ?? f.deleted ?? 0);
          const isSelected = f.path === activeFilePath;
          const stageBtn =
            scope === 'unstaged' || scope === 'all'
              ? f.staged && !f.unstaged
                ? `<button type="button" class="diff-file-act" data-diff-unstage="${escHtml(f.path)}" title="Unstage ${escHtml(f.path)}">−</button>`
                : `<button type="button" class="diff-file-act" data-diff-stage="${escHtml(f.path)}" title="Stage ${escHtml(f.path)}">+</button>`
              : scope === 'staged'
                ? `<button type="button" class="diff-file-act" data-diff-unstage="${escHtml(f.path)}" title="Unstage ${escHtml(f.path)}">−</button>`
                : '';
          const discardBtn =
            scope === 'unstaged' || scope === 'all'
              ? `<button type="button" class="diff-file-act diff-file-act-danger" data-diff-discard="${escHtml(f.path)}" data-untracked="${f.untracked ? '1' : '0'}" title="Discard changes in ${escHtml(f.path)}">×</button>`
              : '';
          return `<div class="diff-file-item${isSelected ? ' active' : ''}">
            <button type="button" class="diff-file-btn" data-diff-select-file="${escHtml(f.path)}" title="${escHtml(f.path)}">
              <span class="diff-st-badge ${st.cls}" title="${escHtml(st.title)}">${escHtml(st.label)}</span>
              <span class="diff-file-name">${escHtml(f.path)}</span>
              <span class="diff-file-stat mono-meta">${add || del ? `+${add} -${del}` : f.binary ? 'bin' : ''}</span>
            </button>
            ${stageBtn}${discardBtn}
          </div>`;
        })
        .join('')
    : `<div class="diff-empty-note mono-meta">${loading ? 'Loading changes…' : q ? 'No files match filter.' : 'Working tree is clean for this scope.'}</div>`;

  // Extract patch for active file or full diff
  let activePatch = '';
  let activeFileObj = null;
  if (activeFilePath && diffFiles.length) {
    activeFileObj = diffFiles.find((f) => f.path === activeFilePath) || null;
  }
  if (activeFileObj?.rawDiff) {
    activePatch = activeFileObj.rawDiff;
  } else if (diffData?.diff) {
    activePatch = diffData.diff;
  } else if (diffData?.patch) {
    activePatch = diffData.patch;
  }

  const parsedLines = activePatch ? parseDiffLines(activePatch, activeFilePath || 'diff', 600) : [];
  const commentedSet = new Set((diffChips || []).map((c) => `${c.file}:L${c.line}`));
  const diffCodeHtml = loading && !parsedLines.length
    ? '<div class="diff-empty-note mono-meta">Loading diff…</div>'
    : activeFileObj?.binary
      ? '<div class="diff-empty-note mono-meta">Binary file changed — preview unavailable.</div>'
      : viewMode === 'split'
        ? `<div class="diff-split-table" role="region" aria-label="Split diff view">${renderSplitRows(parsedLines, commentedSet)}</div>`
        : `<div class="kitchen-diff-code diff-drawer-code" role="region" aria-label="Unified diff view">${renderUnifiedRows(parsedLines, commentedSet)}</div>`;

  const ciPillHtml = formatCiPill(prStatus);
  const prBtnHtml = prStatus?.ghMissing
    ? ''
    : prStatus?.pr
      ? ''
      : `<button type="button" class="btn-secondary btn-xs" data-diff-toggle-pr="1"${busyAction ? ' disabled' : ''}>Create PR</button>`;

  const prFormHtml = prFormOpen
    ? `<form class="diff-pr-form" data-diff-pr-form="1">
        <input type="text" name="title" class="field-input compact" required maxlength="160" placeholder="Pull request title" value="${escHtml(commitMessage || '')}" />
        <textarea name="body" class="field-textarea" rows="2" placeholder="Optional PR summary…"></textarea>
        <div class="diff-pr-actions">
          <label class="check-row"><input type="checkbox" name="draft" /><span>Draft PR</span></label>
          <span class="flex-1"></span>
          <button type="button" class="btn-secondary btn-xs" data-diff-toggle-pr="0">Cancel</button>
          <button type="submit" class="btn-primary btn-xs"${busyAction === 'pr' ? ' disabled' : ''}>${busyAction === 'pr' ? 'Creating…' : 'Open PR'}</button>
        </div>
      </form>`
    : '';

  const stagedCount = statusFiles.filter((f) => f.staged).length;
  const unstagedCount = statusFiles.filter((f) => f.unstaged || f.untracked).length;

  return `<div class="diff-drawer-shell kitchen-diff-box">
    <div class="diff-drawer-top">
      <div class="diff-branch-row">
        ${branchSelectHtml}
        ${syncMeta ? `<span class="tag-pill mono-meta">${escHtml(syncMeta)}</span>` : ''}
        ${ciPillHtml}
        <span class="flex-1"></span>
        <button type="button" class="ghost-icon-btn" data-diff-refresh="1" title="Refresh git status &amp; diff" aria-label="Refresh diff">${iconSvg('refresh')}</button>
        ${activeFilePath ? `<button type="button" class="btn-secondary btn-xs" data-open-file="${escHtml(activeFilePath)}" title="Open ${escHtml(activeFilePath)} in external editor">${iconSvg('externalLink')}<span>Editor</span></button>` : ''}
      </div>
      <div class="diff-scope-row">
        <div class="diff-scope-tabs" role="tablist" aria-label="Diff scope">${scopeTabsHtml}</div>
        <div class="segmented-toggle diff-mode-toggle" role="group" aria-label="Diff layout">
          <button type="button" class="segmented-btn${viewMode === 'unified' ? ' active' : ''}" data-diff-view="unified" aria-pressed="${viewMode === 'unified' ? 'true' : 'false'}">Unified</button>
          <button type="button" class="segmented-btn${viewMode === 'split' ? ' active' : ''}" data-diff-view="split" aria-pressed="${viewMode === 'split' ? 'true' : 'false'}">Split</button>
        </div>
      </div>
      ${checkpointPickerHtml}
      ${error ? `<div class="form-error" role="alert">${escHtml(error)}</div>` : ''}
    </div>

    <div class="diff-drawer-body">
      <div class="diff-file-pane">
        <div class="diff-file-toolbar">
          <input type="search" class="field-input compact diff-file-filter" data-diff-filter="1" value="${escHtml(fileFilter)}" placeholder="Filter ${mergedFiles.length} files…" aria-label="Filter changed files" />
          ${unstagedCount > 0 && scope !== 'branch' && scope !== 'checkpoint' ? `<button type="button" class="btn-secondary btn-xs" data-diff-stage-all="1" title="Stage all changes"${busyAction ? ' disabled' : ''}>Stage all</button>` : ''}
          ${stagedCount > 0 && scope === 'staged' ? `<button type="button" class="btn-secondary btn-xs" data-diff-unstage-all="1" title="Unstage all changes"${busyAction ? ' disabled' : ''}>Unstage all</button>` : ''}
        </div>
        <div class="diff-file-list" role="listbox" aria-label="Changed files">${filesTreeHtml}</div>
      </div>

      <div class="diff-viewer-pane">
        <div class="diff-viewer-head">
          <span class="mono-meta diff-active-file-label">${escHtml(activeFilePath || 'All changes')}${diffData?.truncated ? ' (truncated)' : ''}</span>
          <span class="mono-meta">Click any line to comment</span>
        </div>
        ${diffCodeHtml}
      </div>
    </div>

    <div class="diff-drawer-footer">
      ${prFormHtml}
      <form class="diff-commit-row" data-diff-commit-form="1">
        <input type="text" name="message" class="field-input compact flex-1" value="${escHtml(commitMessage)}" maxlength="200" placeholder="Commit message…" aria-label="Git commit message" />
        <button type="submit" class="btn-primary btn-xs"${busyAction === 'commit' ? ' disabled' : ''}>${busyAction === 'commit' ? 'Committing…' : stagedCount > 0 ? `Commit (${stagedCount})` : 'Commit all'}</button>
        <button type="button" class="btn-secondary btn-xs" data-diff-push="1"${busyAction === 'push' ? ' disabled' : ''} title="Push current branch">${busyAction === 'push' ? 'Pushing…' : 'Push'}</button>
        <button type="button" class="btn-secondary btn-xs" data-diff-pull="1"${busyAction === 'pull' ? ' disabled' : ''} title="Pull latest from upstream">Pull</button>
        ${prBtnHtml}
      </form>
    </div>
  </div>`;
}
