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
  { id: 'github', label: 'Issues & PRs' },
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

function safeHttpUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  try {
    const parsed = new URL(s);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
  } catch {
    return '';
  }
  return '';
}

/**
 * Render the multi-repo repository selector in the Diff Drawer header (strict CSP, XSS-safe).
 * Omitted cleanly when 0 or 1 repository is present.
 */
export function renderRepoSwitcherHtml(repos = [], selectedRepo = '') {
  const list = Array.isArray(repos) ? repos.filter((r) => r && typeof r === 'object') : [];
  if (list.length <= 1) return '';

  const normalized = list.map((r) => {
    const value = String(r.relPath ?? r.id ?? r.name ?? '').trim();
    const name = String(r.name || r.relPath || r.id || 'repo').trim();
    const branch = String(r.branch || '').trim();
    const dirtyCount = Math.max(0, Number(r.dirtyCount ?? r.dirty_count ?? 0) || 0);
    return {
      value,
      name,
      branch,
      dirtyCount,
      isRoot: Boolean(r.isRoot),
    };
  });

  const wanted = String(selectedRepo ?? '').trim();
  const active =
    normalized.find((r) => r.value === wanted) ||
    normalized.find((r) => r.isRoot) ||
    normalized[0];

  const optionsHtml = normalized
    .map((r) => {
      const parts = [r.name];
      if (r.branch) parts.push(`(${r.branch})`);
      if (r.dirtyCount > 0) parts.push(`· ${r.dirtyCount} dirty`);
      const label = parts.join(' ');
      return `<option value="${escHtml(r.value)}"${r.value === active.value ? ' selected' : ''}>${escHtml(label)}</option>`;
    })
    .join('');

  const dirtyBadgeHtml =
    active.dirtyCount > 0
      ? `<span class="tag-pill diff-repo-dirty-badge" title="${active.dirtyCount} uncommitted ${active.dirtyCount === 1 ? 'change' : 'changes'} in ${escHtml(active.name)}">${active.dirtyCount} dirty</span>`
      : `<span class="tag-pill diff-repo-count-badge">${normalized.length} repos</span>`;

  return `<div class="diff-repo-switcher">
    <select id="diffRepoSelect" class="field-select field-select-xs" data-diff-repo-select="1" aria-label="Select repository">${optionsHtml}</select>
    ${dirtyBadgeHtml}
  </div>`;
}

/**
 * Render clickable `agent-hub.json` project script chips & Preview URL shortcuts,
 * or a clean `Create agent-hub.json` CTA when no project config exists (strict CSP, XSS-safe).
 */
export function renderProjectScriptsBar(projectConfig = null) {
  if (!projectConfig || !projectConfig.found) {
    return `<div class="project-scripts-bar is-empty" role="region" aria-label="Project scripts">
      <span class="project-scripts-label">Project Config</span>
      <button type="button" class="btn-secondary btn-xs project-config-init-btn" data-init-project-config="1">${iconSvg('plus')}<span>Create agent-hub.json</span></button>
    </div>`;
  }

  const scripts = (Array.isArray(projectConfig.scripts) ? projectConfig.scripts : []).filter(
    (s) => s && typeof s === 'object' && String(s.command || '').trim(),
  );

  if (!scripts.length) {
    const srcLabel = String(projectConfig.source || 'agent-hub.json').trim() || 'agent-hub.json';
    return `<div class="project-scripts-bar is-empty" role="region" aria-label="Project scripts">
      <span class="project-scripts-label">${escHtml(srcLabel)}</span>
      <span class="mono-meta">No scripts configured</span>
    </div>`;
  }

  const chipsHtml = scripts
    .slice(0, 12)
    .map((s) => {
      const name = String(s.name || s.command || 'Script').trim();
      const command = String(s.command || '').trim();
      const previewUrl = safeHttpUrl(s.previewUrl);
      const autoPreview = Boolean(s.autoOpenPreview && previewUrl);
      const previewBtn = previewUrl
        ? `<button type="button" class="project-script-preview-btn" data-open-preview-url="${escHtml(previewUrl)}" title="Open Browser Preview at ${escHtml(previewUrl)}" aria-label="Preview ${escHtml(name)}">${iconSvg('eye')}<span>Preview</span></button>`
        : '';
      return `<span class="project-script-group${previewUrl ? ' has-preview' : ''}">
        <button type="button" class="project-script-chip" data-run-project-script="${escHtml(command)}" data-project-script-name="${escHtml(name)}"${previewUrl ? ` data-project-script-preview="${escHtml(previewUrl)}"` : ''}${autoPreview ? ' data-project-script-auto-preview="1"' : ''} title="${escHtml(command)}">${iconSvg('play')}<span>${escHtml(name)}</span></button>${previewBtn}
      </span>`;
    })
    .join('');

  return `<div class="project-scripts-bar" role="region" aria-label="Project scripts">
    <span class="project-scripts-label">Scripts</span>
    <div class="project-scripts-list">${chipsHtml}</div>
  </div>`;
}

function normalizeAuthor(author) {
  if (!author) return '';
  if (typeof author === 'string') return author.trim();
  if (typeof author === 'object') return String(author.login || author.name || author.id || '').trim();
  return '';
}

function normalizeLabels(labels) {
  if (!Array.isArray(labels)) return [];
  return labels
    .map((l) => (typeof l === 'string' ? l.trim() : String(l?.name || l?.label || '').trim()))
    .filter(Boolean);
}

function reviewDecisionBadge(decision) {
  const raw = String(decision || '').trim().toUpperCase();
  if (!raw) return '';
  if (raw === 'APPROVED') return '<span class="tag-pill gh-pr-approved">Approved</span>';
  if (raw === 'CHANGES_REQUESTED') return '<span class="tag-pill gh-pr-changes">Changes requested</span>';
  if (raw === 'REVIEW_REQUIRED') return '<span class="tag-pill gh-pr-review">Review required</span>';
  return `<span class="tag-pill">${escHtml(raw.toLowerCase().replace(/_/g, ' '))}</span>`;
}

/**
 * Render the native GitHub Issues & PRs tab body inside the Diff Drawer (strict CSP).
 */
export function renderGitHubIssuesAndPrs({
  issuesData = null,
  prsData = null,
  agents = [],
  selectedAgent = '',
  compareAgent = '',
  loading = false,
  busyAction = '',
  error = '',
} = {}) {
  if (loading && !issuesData && !prsData) {
    return '<div class="diff-empty-note mono-meta">Loading GitHub issues and pull requests…</div>';
  }
  const unavailable =
    (issuesData && issuesData.available === false) ||
    (prsData && prsData.available === false);
  if (unavailable) {
    return `<div class="empty-state compact diff-gh-unavailable">
      <h3>GitHub CLI not connected</h3>
      <p>Run <code>gh auth login</code> in a GitHub repo to list issues and pull requests here.</p>
    </div>`;
  }

  const agentList = [...new Set((Array.isArray(agents) ? agents : []).map((a) => String(a || '').trim()).filter(Boolean))];
  const primaryAgent = (selectedAgent && agentList.includes(selectedAgent) ? selectedAgent : selectedAgent || agentList[0] || 'claude').trim();
  const secondaryFallback = agentList.find((a) => a !== primaryAgent) || (primaryAgent === 'codex' ? 'claude' : 'codex');
  const secondAgent = (compareAgent && compareAgent !== primaryAgent ? compareAgent : secondaryFallback).trim();
  const selectableAgents = [...new Set([primaryAgent, secondAgent, ...agentList])].filter(Boolean);

  const issues = Array.isArray(issuesData)
    ? issuesData
    : Array.isArray(issuesData?.issues)
      ? issuesData.issues
      : [];
  const prs = Array.isArray(prsData)
    ? prsData
    : Array.isArray(prsData?.prs)
      ? prsData.prs
      : [];

  const agentBarHtml = `<div class="diff-gh-agent-bar">
    <label class="diff-gh-agent-field">
      <span class="mono-meta">Target AI</span>
      <select class="field-select compact" data-gh-agent-select="1" aria-label="Target agent for issue worktree and PR feedback">
        ${selectableAgents
          .map((id) => `<option value="${escHtml(id)}"${id === primaryAgent ? ' selected' : ''}>@${escHtml(id)}</option>`)
          .join('')}
      </select>
    </label>
    <label class="diff-gh-agent-field">
      <span class="mono-meta">Compare with</span>
      <select class="field-select compact" data-gh-compare-agent-select="1" aria-label="Second agent for blind compare">
        ${selectableAgents
          .map((id) => `<option value="${escHtml(id)}"${id === secondAgent ? ' selected' : ''}>@${escHtml(id)}</option>`)
          .join('')}
      </select>
    </label>
  </div>`;

  const issuesCardsHtml = issues.length
    ? issues
        .map((issue) => {
          const num = Number(issue?.number || 0);
          const title = String(issue?.title || `Issue #${num}`);
          const url = safeHttpUrl(issue?.url);
          const author = normalizeAuthor(issue?.author);
          const labels = normalizeLabels(issue?.labels);
          const fixBusy = busyAction === `issue-${num}`;
          const blindBusy = busyAction === `issue-blind-${num}`;
          const numHtml = url
            ? `<a class="gh-item-num" href="${escHtml(url)}" target="_blank" rel="noopener noreferrer">#${num}</a>`
            : `<span class="gh-item-num">#${num}</span>`;
          const labelsHtml = labels.length
            ? `<div class="gh-label-row">${labels.slice(0, 6).map((l) => `<span class="tag-pill gh-label-pill">${escHtml(l)}</span>`).join('')}</div>`
            : '';
          return `<article class="gh-item-card" data-gh-issue="${num}">
            <div class="gh-item-head">
              <div class="gh-item-title-row">
                ${numHtml}
                <strong class="gh-item-title">${escHtml(title)}</strong>
              </div>
              ${author ? `<span class="mono-meta">by ${escHtml(author)}</span>` : ''}
            </div>
            ${labelsHtml}
            <div class="gh-item-actions">
              <button type="button" class="btn-primary btn-xs" data-gh-fix-issue="${num}"${fixBusy ? ' disabled' : ''}>${iconSvg('gitBranch')}<span>${fixBusy ? 'Starting…' : 'Fix in Worktree'}</span></button>
              <button type="button" class="btn-secondary btn-xs" data-gh-blind-issue="${num}"${blindBusy ? ' disabled' : ''}>${iconSvg('eyeOff')}<span>${blindBusy ? 'Launching…' : 'Blind Compare'}</span></button>
            </div>
          </article>`;
        })
        .join('')
    : '<div class="diff-empty-note mono-meta">No open issues found.</div>';

  const prsCardsHtml = prs.length
    ? prs
        .map((pr) => {
          const num = Number(pr?.number || 0);
          const title = String(pr?.title || `PR #${num}`);
          const url = safeHttpUrl(pr?.url);
          const author = normalizeAuthor(pr?.author);
          const headRef = String(pr?.headRefName || '').trim();
          const baseRef = String(pr?.baseRefName || '').trim();
          const failedCount = Math.max(0, Number(pr?.failedChecksCount || 0));
          const feedbackBusy = busyAction === `pr-feedback-${num}`;
          const numHtml = url
            ? `<a class="gh-item-num" href="${escHtml(url)}" target="_blank" rel="noopener noreferrer">#${num}</a>`
            : `<span class="gh-item-num">#${num}</span>`;
          const branchText = headRef ? (baseRef ? `${headRef} -> ${baseRef}` : headRef) : '';
          const draftPill = pr?.isDraft ? '<span class="tag-pill gh-pr-draft">Draft</span>' : '';
          const reviewPill = reviewDecisionBadge(pr?.reviewDecision);
          const failPill =
            failedCount > 0
              ? `<span class="tag-pill gh-ci-fail-badge">${failedCount} failing ${failedCount === 1 ? 'check' : 'checks'}</span>`
              : '';
          return `<article class="gh-item-card" data-gh-pr="${num}">
            <div class="gh-item-head">
              <div class="gh-item-title-row">
                ${numHtml}
                <strong class="gh-item-title">${escHtml(title)}</strong>
              </div>
              ${author ? `<span class="mono-meta">by ${escHtml(author)}</span>` : ''}
            </div>
            <div class="gh-pr-meta-row">
              ${branchText ? `<span class="gh-branch-pill">${iconSvg('gitBranch')}<code>${escHtml(branchText)}</code></span>` : ''}
              ${draftPill}
              ${reviewPill}
              ${failPill}
            </div>
            <div class="gh-item-actions">
              <button type="button" class="btn-secondary btn-xs gh-send-feedback-btn" data-gh-send-pr-feedback="${num}"${feedbackBusy ? ' disabled' : ''}>${iconSvg('send')}<span>${feedbackBusy ? 'Sending…' : `Send Failing CI / Comments to @${escHtml(primaryAgent)}`}</span></button>
            </div>
          </article>`;
        })
        .join('')
    : '<div class="diff-empty-note mono-meta">No open pull requests found.</div>';

  return `<div class="diff-gh-pane" role="region" aria-label="GitHub Issues and Pull Requests">
    ${error ? `<div class="form-error" role="alert">${escHtml(error)}</div>` : ''}
    ${agentBarHtml}
    <section class="diff-gh-section" aria-label="Open GitHub Issues">
      <div class="diff-gh-section-head">
        <h3>Open Issues</h3>
        <span class="mono-meta">${issues.length}</span>
      </div>
      <div class="diff-gh-list">${issuesCardsHtml}</div>
    </section>
    <section class="diff-gh-section" aria-label="Open GitHub Pull Requests">
      <div class="diff-gh-section-head">
        <h3>Open Pull Requests</h3>
        <span class="mono-meta">${prs.length}</span>
      </div>
      <div class="diff-gh-list">${prsCardsHtml}</div>
    </section>
  </div>`;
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
  repos = [],
  selectedRepo = '',
  projectConfig = null,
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
  githubIssues = null,
  githubPrs = null,
  githubLoading = false,
  githubError = '',
  githubAgents = [],
  githubSelectedAgent = '',
  githubCompareAgent = '',
} = {}) {
  const isGithubTab = scope === 'github';
  const repoSwitcherHtml = renderRepoSwitcherHtml(repos, selectedRepo);
  const projectScriptsHtml = projectConfig !== null ? renderProjectScriptsBar(projectConfig) : '';
  if (status && status.isGit === false && !isGithubTab) {
    const topBar =
      repoSwitcherHtml || projectScriptsHtml
        ? `<div class="diff-drawer-top">${repoSwitcherHtml ? `<div class="diff-branch-row">${repoSwitcherHtml}</div>` : ''}${projectScriptsHtml}</div>`
        : '';
    return `${topBar}<div class="empty-state compact">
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

  const modeToggleHtml = !isGithubTab
    ? `<div class="segmented-toggle diff-mode-toggle" role="group" aria-label="Diff layout">
          <button type="button" class="segmented-btn${viewMode === 'unified' ? ' active' : ''}" data-diff-view="unified" aria-pressed="${viewMode === 'unified' ? 'true' : 'false'}">Unified</button>
          <button type="button" class="segmented-btn${viewMode === 'split' ? ' active' : ''}" data-diff-view="split" aria-pressed="${viewMode === 'split' ? 'true' : 'false'}">Split</button>
        </div>`
    : '';

  const bodyHtml = isGithubTab
    ? `<div class="diff-drawer-body diff-drawer-body-gh">${renderGitHubIssuesAndPrs({
        issuesData: githubIssues,
        prsData: githubPrs,
        agents: githubAgents,
        selectedAgent: githubSelectedAgent,
        compareAgent: githubCompareAgent,
        loading: githubLoading || loading,
        busyAction,
        error: githubError,
      })}</div>`
    : `<div class="diff-drawer-body">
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
    </div>`;

  const footerHtml = !isGithubTab
    ? `<div class="diff-drawer-footer">
      ${prFormHtml}
      <form class="diff-commit-row" data-diff-commit-form="1">
        <input type="text" name="message" class="field-input compact flex-1" value="${escHtml(commitMessage)}" maxlength="200" placeholder="Commit message…" aria-label="Git commit message" />
        <button type="submit" class="btn-primary btn-xs"${busyAction === 'commit' ? ' disabled' : ''}>${busyAction === 'commit' ? 'Committing…' : stagedCount > 0 ? `Commit (${stagedCount})` : 'Commit all'}</button>
        <button type="button" class="btn-secondary btn-xs" data-diff-push="1"${busyAction === 'push' ? ' disabled' : ''} title="Push current branch">${busyAction === 'push' ? 'Pushing…' : 'Push'}</button>
        <button type="button" class="btn-secondary btn-xs" data-diff-pull="1"${busyAction === 'pull' ? ' disabled' : ''} title="Pull latest from upstream">Pull</button>
        ${prBtnHtml}
      </form>
    </div>`
    : '';

  return `<div class="diff-drawer-shell kitchen-diff-box">
    <div class="diff-drawer-top">
      <div class="diff-branch-row">
        ${repoSwitcherHtml}
        ${branchSelectHtml}
        ${syncMeta ? `<span class="tag-pill mono-meta">${escHtml(syncMeta)}</span>` : ''}
        ${ciPillHtml}
        <span class="flex-1"></span>
        <button type="button" class="ghost-icon-btn" data-diff-refresh="1" title="Refresh git status, diff &amp; GitHub" aria-label="Refresh diff">${iconSvg('refresh')}</button>
        ${!isGithubTab && activeFilePath ? `<button type="button" class="btn-secondary btn-xs" data-open-file="${escHtml(activeFilePath)}" title="Open ${escHtml(activeFilePath)} in external editor">${iconSvg('externalLink')}<span>Editor</span></button>` : ''}
      </div>
      <div class="diff-scope-row">
        <div class="diff-scope-tabs" role="tablist" aria-label="Diff scope">${scopeTabsHtml}</div>
        ${modeToggleHtml}
      </div>
      ${projectScriptsHtml}
      ${checkpointPickerHtml}
      ${error ? `<div class="form-error" role="alert">${escHtml(error)}</div>` : ''}
    </div>
    ${bodyHtml}
    ${footerHtml}
  </div>`;
}
