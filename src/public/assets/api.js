// Fetch wrapper, toast notifications, and clipboard utilities

let onUnauthorizedCb = () => {};

export function setUnauthorizedHandler(fn) {
  onUnauthorizedCb = fn;
}

export function showToast(message, variant = 'info', durationMs = 3400) {
  const region = document.getElementById('toastRegion');
  if (!region) return;
  const el = document.createElement('div');
  el.className = `toast toast-${variant}`;
  el.textContent = message;
  region.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, durationMs);
}

export async function copyToClipboard(text, label = 'Copied to clipboard') {
  try {
    await navigator.clipboard.writeText(text);
    showToast(label, 'success', 2200);
    return true;
  } catch {
    showToast('Clipboard access denied by browser', 'error');
    return false;
  }
}

export async function api(path, opts = {}) {
  const res = await fetch(path, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  });

  if (res.status === 401) {
    onUnauthorizedCb();
    const err = new Error('Unauthorized');
    err.status = 401;
    throw err;
  }

  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json().catch(() => ({})) : await res.text();

  if (!res.ok) {
    if (res.status === 409 && opts.allowConflict) {
      return { status: 409, data };
    }
    const err = new Error((typeof data === 'object' && data?.error) || `Request failed (HTTP ${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }

  return opts.allowConflict ? { status: res.status, data } : data;
}

function toQueryString(params = {}) {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params || {})) {
    if (value === undefined || value === null || value === '') continue;
    qs.set(key, String(value));
  }
  const str = qs.toString();
  return str ? `?${str}` : '';
}

/**
 * Toggle relay gate mode ('auto' | 'review') on a channel.
 * @param {string} channel
 * @param {'auto'|'review'} relayMode
 * @returns {Promise<{ ok: boolean, channel: string, relay_mode: 'auto'|'review' }>}
 */
export function setChannelRelayMode(channel, relayMode) {
  const mode = String(relayMode || '').toLowerCase() === 'review' ? 'review' : 'auto';
  return api(`/api/channels/${encodeURIComponent(String(channel || 'general'))}/relay-mode`, {
    method: 'PATCH',
    body: JSON.stringify({ relay_mode: mode }),
  });
}

/**
 * Fetch pending relay items waiting for human review.
 * @param {{ channel?: string, workspace_id?: string, status?: string }} [opts]
 * @returns {Promise<{ ok: boolean, relays: Array<object> }>}
 */
export function getPendingRelays(opts = {}) {
  const qs = toQueryString({
    status: opts.status || 'pending',
    channel: opts.channel,
    workspace_id: opts.workspace_id,
  });
  return api(`/api/relays${qs}`);
}

/**
 * Approve a pending relay, optionally overriding the forwarded prompt body.
 * @param {string|number} id
 * @param {string} [editedBody]
 * @returns {Promise<{ ok: boolean, relay: object, run_id?: string }>}
 */
export function approveRelay(id, editedBody) {
  const payload = editedBody !== undefined ? { edited_body: String(editedBody) } : {};
  return api(`/api/relays/${encodeURIComponent(String(id))}/approve`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

/**
 * Drop a pending relay without waking the target agent.
 * @param {string|number} id
 * @returns {Promise<{ ok: boolean, relay: object }>}
 */
export function dropRelay(id) {
  return api(`/api/relays/${encodeURIComponent(String(id))}/drop`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

/**
 * Resume an agent paused by the 4-hop ceiling on a message sequence.
 * @param {{ channel: string, seq: number, agent: string }} payload
 * @returns {Promise<{ ok: boolean, queued?: boolean, run_id?: string }>}
 */
export function resumeHopCeiling({ channel, seq, agent } = {}) {
  return api('/api/runners/resume-hop', {
    method: 'POST',
    body: JSON.stringify({
      channel: String(channel || 'general'),
      seq: Number(seq),
      agent: String(agent || ''),
    }),
  });
}

/**
 * Fetch unified "Needs You" inbox snapshot across relays, approvals, paused agents, leases, blind rounds & worktrees.
 * @param {{ workspace_id?: string, channel?: string }} [opts]
 * @returns {Promise<{ ok: boolean, total_count: number, pending_relays: Array<object>, pending_approvals: Array<object>, paused_agents: Array<object>, expiring_leases: Array<object>, ready_blind_rounds: Array<object>, unmerged_worktrees: Array<object> }>}
 */
export function getNeedsYou(opts = {}) {
  const qs = toQueryString({
    workspace_id: opts.workspace_id,
    channel: opts.channel,
  });
  return api(`/api/needs-you${qs}`);
}

/**
 * List open GitHub issues for the active git workspace via `gh`.
 * @param {{ workspace?: string, channel?: string, state?: string, limit?: number }} [opts]
 * @returns {Promise<{ ok: boolean, available: boolean, issues: Array<object> }>}
 */
export function getGitHubIssues(opts = {}) {
  const qs = toQueryString({
    workspace: opts.workspace,
    channel: opts.channel,
    state: opts.state,
    limit: opts.limit,
  });
  return api(`/api/git/issues${qs}`);
}

/**
 * List open GitHub pull requests and CI check summaries via `gh`.
 * @param {{ workspace?: string, channel?: string, state?: string, limit?: number }} [opts]
 * @returns {Promise<{ ok: boolean, available: boolean, prs: Array<object> }>}
 */
export function getGitHubPrs(opts = {}) {
  const qs = toQueryString({
    workspace: opts.workspace,
    channel: opts.channel,
    state: opts.state,
    limit: opts.limit,
  });
  return api(`/api/git/prs${qs}`);
}

/**
 * Fetch failing CI checks and review comments for a GitHub PR.
 * @param {number|string} num
 * @param {{ workspace?: string, channel?: string }} [opts]
 * @returns {Promise<{ ok: boolean, pr: object, failedChecks: Array<object>, reviewComments: Array<object>, summaryMarkdown: string }>}
 */
export function getPrFeedback(num, opts = {}) {
  const qs = toQueryString({
    workspace: opts.workspace,
    channel: opts.channel,
  });
  return api(`/api/git/prs/${encodeURIComponent(String(num))}/feedback${qs}`);
}

/**
 * Launch an isolated worktree (or Blind Compare pair) to fix a GitHub issue.
 * @param {number|string} num
 * @param {{ agent?: string, agents?: string[], blind?: boolean, base_branch?: string, channel?: string, workspace?: string }} [payload]
 * @returns {Promise<{ ok: boolean, worktree?: object, bootstrapped?: boolean, message?: object, blind_round?: object }>}
 */
export function startIssueWorktree(num, payload = {}) {
  return api(`/api/git/issues/${encodeURIComponent(String(num))}/worktree`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

/**
 * Post failing CI checks & review comments for a PR to an agent in a channel.
 * @param {number|string} num
 * @param {{ agent?: string, channel?: string, workspace?: string }} [payload]
 * @returns {Promise<{ ok: boolean, message?: object, failedChecksCount?: number, reviewCommentsCount?: number }>}
 */
export function sendPrFeedback(num, payload = {}) {
  return api(`/api/git/prs/${encodeURIComponent(String(num))}/send-feedback`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

/**
 * List active and revoked multiplayer teammate invites (owner only).
 * @returns {Promise<{ ok: boolean, invites: Array<object> }>}
 */
export function listInvites() {
  return api('/api/invites');
}

/**
 * Create a multiplayer teammate invite link (owner only).
 * @param {{ handle: string, display_name?: string, ttl_hours?: number|string|null }} payload
 * @returns {Promise<{ ok: boolean, invite: object, raw_token: string, join_url: string }>}
 */
export function createInvite({ handle, display_name, ttl_hours } = {}) {
  const payload = { handle: String(handle || '').trim() };
  if (display_name !== undefined && String(display_name).trim() !== '') {
    payload.display_name = String(display_name).trim();
  }
  if (ttl_hours === null || ttl_hours === '' || ttl_hours === 0 || ttl_hours === '0') {
    payload.ttl_hours = 0;
  } else if (ttl_hours !== undefined) {
    const hours = Number(ttl_hours);
    if (Number.isFinite(hours) && hours >= 0) {
      payload.ttl_hours = hours;
    }
  }
  return api('/api/invites', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

/**
 * Revoke a multiplayer teammate invite by ID (owner only).
 * @param {string|number} id
 * @returns {Promise<{ ok: boolean, invite: object }>}
 */
export function revokeInvite(id) {
  return api(`/api/invites/${encodeURIComponent(String(id))}`, {
    method: 'DELETE',
  });
}

/**
 * Create/bind an isolated git worktree for an active scope claim and start its agent.
 * @param {string|number} id
 * @param {{ agent?: string, base_branch?: string, channel?: string, workspace_id?: string }} [payload]
 * @returns {Promise<{ ok: boolean, claim: object, worktree: object, bootstrapped: boolean, message?: object }>}
 */
export function runClaimInWorktree(id, payload = {}) {
  const body = {};
  if (payload?.agent) body.agent = String(payload.agent).trim();
  if (payload?.base_branch) body.base_branch = String(payload.base_branch).trim();
  if (payload?.channel) body.channel = String(payload.channel).trim();
  if (payload?.workspace_id) body.workspace_id = String(payload.workspace_id).trim();
  return api(`/api/claims/${encodeURIComponent(String(id))}/worktree`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

/**
 * Fetch local/LAN URLs, Tailscale MagicDNS status, allowed remote origins, and tunnel commands (owner only).
 * @returns {Promise<{ ok: boolean, port?: number, localUrl?: string, lanUrls?: string[], tailscale?: { installed?: boolean, running?: boolean, dnsName?: string, httpsUrl?: string, ip?: string }, allowedOrigins?: string[], chatgptOriginsEnabled?: boolean, tunnelCommands?: { tailscaleFunnel?: string, cloudflared?: string } }>}
 */
export function getRemoteAccess() {
  return api('/api/remote-access');
}

/**
 * Update remote CORS/Origin allowlist or toggle ChatGPT Web & Desktop origins (owner only).
 * @param {{ enableChatGPT?: boolean, addOrigin?: string, removeOrigin?: string }} [payload]
 * @returns {Promise<{ ok: boolean, allowedOrigins: string[], chatgptOriginsEnabled: boolean }>}
 */
export function updateRemoteOrigins(payload = {}) {
  const body = {};
  if (typeof payload?.enableChatGPT === 'boolean') body.enableChatGPT = payload.enableChatGPT;
  if (payload?.addOrigin !== undefined && String(payload.addOrigin).trim() !== '') {
    body.addOrigin = String(payload.addOrigin).trim();
  }
  if (payload?.removeOrigin !== undefined && String(payload.removeOrigin).trim() !== '') {
    body.removeOrigin = String(payload.removeOrigin).trim();
  }
  return api('/api/remote-access/origins', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

/**
 * Fetch local Chromium/Edge/CDP browser preview status (owner only).
 * @returns {Promise<{ ok: boolean, available: boolean, binaryName?: string, running: boolean, url?: string, title?: string, viewport?: { width: number, height: number }, consoleErrorCount?: number, networkErrorCount?: number }>}
 */
export function getBrowserStatus() {
  return api('/api/browser/status');
}

/**
 * Open or navigate the headless CDP browser preview to a URL (owner only).
 * @param {{ url: string, viewport?: { width: number, height: number }, allowRemote?: boolean }} payload
 * @returns {Promise<{ ok: boolean, url: string, title: string, viewport: { width: number, height: number }, console_error_count?: number, network_error_count?: number, screenshotDataUrl: string, console?: { entries: Array<object>, network_errors: Array<object> } }>}
 */
export function openBrowserPreview({ url, viewport, allowRemote } = {}) {
  const body = { url: String(url || '').trim() };
  if (viewport && typeof viewport === 'object') {
    const width = Number(viewport.width);
    const height = Number(viewport.height);
    if (Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0) {
      body.viewport = { width: Math.round(width), height: Math.round(height) };
    }
  }
  if (typeof allowRemote === 'boolean') body.allowRemote = allowRemote;
  return api('/api/browser/open', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

/**
 * Inspect the DOM element at logical viewport coordinates (x, y) in Design Mode.
 * Accepts either `({ x, y })` or `(x, y)`.
 * @param {{ x: number, y: number }|number} xOrCoords
 * @param {number} [maybeY]
 * @returns {Promise<{ ok: boolean, x: number, y: number, element: object, cropDataUrl?: string, consoleErrors?: Array<object> }>}
 */
export function inspectBrowserAt(xOrCoords, maybeY) {
  const x = typeof xOrCoords === 'object' && xOrCoords !== null ? Number(xOrCoords.x) : Number(xOrCoords);
  const y = typeof xOrCoords === 'object' && xOrCoords !== null ? Number(xOrCoords.y) : Number(maybeY);
  return api('/api/browser/inspect', {
    method: 'POST',
    body: JSON.stringify({
      x: Number.isFinite(x) ? Math.round(x) : 0,
      y: Number.isFinite(y) ? Math.round(y) : 0,
    }),
  });
}

/**
 * Click a CSS selector or logical viewport coordinate (x, y) in the live browser preview.
 * @param {{ selector?: string, x?: number, y?: number }} [payload]
 * @returns {Promise<{ ok: boolean, url: string, title: string, screenshotDataUrl: string, console?: { entries: Array<object>, network_errors: Array<object> } }>}
 */
export function clickBrowserPreview({ selector, x, y } = {}) {
  const body = {};
  if (selector !== undefined && String(selector).trim() !== '') {
    body.selector = String(selector).trim();
  }
  if (x !== undefined && y !== undefined && Number.isFinite(Number(x)) && Number.isFinite(Number(y))) {
    body.x = Math.round(Number(x));
    body.y = Math.round(Number(y));
  }
  return api('/api/browser/click', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

/**
 * Type text into an element matching a CSS selector in the live browser preview.
 * @param {{ selector: string, text: string, clear?: boolean, submit?: boolean }} payload
 * @returns {Promise<{ ok: boolean, url: string, title: string, screenshotDataUrl: string, console?: { entries: Array<object>, network_errors: Array<object> } }>}
 */
export function typeBrowserPreview({ selector, text, clear, submit } = {}) {
  const body = {
    selector: String(selector || '').trim(),
    text: String(text ?? ''),
  };
  if (typeof clear === 'boolean') body.clear = clear;
  if (typeof submit === 'boolean') body.submit = submit;
  return api('/api/browser/type', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

/**
 * Capture a fresh screenshot and console snapshot of the active browser preview.
 * @returns {Promise<{ ok: boolean, url: string, title: string, viewport: { width: number, height: number }, screenshotDataUrl: string, console?: { entries: Array<object>, network_errors: Array<object> } }>}
 */
export function getBrowserScreenshot() {
  return api('/api/browser/screenshot');
}

/**
 * Fetch buffered console entries and HTTP >= 400 network errors from the active browser preview.
 * @returns {Promise<{ ok: boolean, count: number, entries: Array<object>, network_errors: Array<object> }>}
 */
export function getBrowserConsole() {
  return api('/api/browser/console');
}

/**
 * Post an inspected element, numbered annotated screenshot, or console errors directly to an Agent Hub room.
 * @param {{ channel: string, to?: string|string[], note?: string, element?: object, includeScreenshot?: boolean, annotations?: Array<{ num: number, kind: 'pin'|'box', x: number, y: number, w?: number, h?: number, note?: string }>, annotatedImageDataUrl?: string }} payload
 * @returns {Promise<{ ok: boolean, message: object }>}
 */
export function sendBrowserToChat(payload = {}) {
  const body = {
    channel: String(payload?.channel || 'general').trim() || 'general',
  };
  if (payload?.to !== undefined && payload.to !== null && payload.to !== '') {
    if (Array.isArray(payload.to)) {
      const cleaned = payload.to.map((t) => String(t || '').trim().replace(/^@/, '')).filter(Boolean);
      if (cleaned.length) body.to = cleaned;
    } else {
      const cleaned = String(payload.to).trim().replace(/^@/, '');
      if (cleaned) body.to = cleaned;
    }
  }
  if (payload?.note !== undefined && String(payload.note).trim() !== '') {
    body.note = String(payload.note).trim();
  }
  if (payload?.element && typeof payload.element === 'object') {
    body.element = payload.element;
  }
  if (typeof payload?.includeScreenshot === 'boolean') {
    body.includeScreenshot = payload.includeScreenshot;
  }
  if (Array.isArray(payload?.annotations)) {
    body.annotations = payload.annotations;
  }
  if (typeof payload?.annotatedImageDataUrl === 'string' && payload.annotatedImageDataUrl.trim() !== '') {
    body.annotatedImageDataUrl = payload.annotatedImageDataUrl;
  }
  return api('/api/browser/send-to-chat', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

/**
 * Stop and close the headless browser preview session (owner only).
 * @returns {Promise<{ ok: boolean, closed: boolean }>}
 */
export function closeBrowserPreview() {
  return api('/api/browser/close', {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

/**
 * Fetch 30-second first-run onboarding status, detected clients, hooks availability, and starter prompts (owner only).
 * @returns {Promise<{ ok: boolean, dismissed: boolean, showWizard: boolean, isFreshRoom: boolean, detectedClients: Array<object>, unconnectedCount: number, hooksAvailable: { claudeCode?: boolean, cursor?: boolean }, starterPrompts: Array<object> }>}
 */
export function getOnboardingStatus() {
  return api('/api/onboarding/status');
}

/**
 * Connect all detected supported AI tools in one click and optionally enable Claude Code & Cursor lock guards (owner only).
 * @param {{ includeLockGuards?: boolean }} [payload]
 * @returns {Promise<{ ok: boolean, connected: Array<object>, skipped: Array<object>, hooksInstalled: Array<object>, backups: Array<string>, summary: string }>}
 */
export function onboardingConnectAll(payload = {}) {
  const body = {};
  if (typeof payload?.includeLockGuards === 'boolean') {
    body.includeLockGuards = payload.includeLockGuards;
  }
  return api('/api/onboarding/connect-all', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

/**
 * Dismiss the first-run setup wizard so it no longer auto-opens (owner only).
 * @returns {Promise<{ ok: boolean, dismissed: boolean }>}
 */
export function dismissOnboarding() {
  return api('/api/onboarding/dismiss', {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

/**
 * Fetch rolling 5h, 24h, and 7d usage windows, per-agent budget progress, reset times, and quota alerts (owner only).
 * @param {{ workspace_id?: string }} [opts]
 * @returns {Promise<{ ok: boolean, window_5h: object, window_24h: object, window_7d: object, agents: Array<object>, alerts: Array<object> }>}
 */
export function getUsageWindows(opts = {}) {
  const qs = toQueryString({
    workspace_id: opts?.workspace_id,
  });
  return api(`/api/usage/windows${qs}`);
}

/**
 * Fetch opt-in approval-gated Computer Use status and audit chain summary (owner only).
 * @returns {Promise<{ ok: boolean, enabled: boolean, requireApprovalForRead: boolean, pendingCount: number, auditCount: number, auditRootHash?: string, platform?: string }>}
 */
export function getComputerUseStatus() {
  return api('/api/computer/status');
}

/**
 * Enable or kill-switch disable opt-in Computer Use, or toggle read-action approvals (owner only).
 * @param {{ enabled: boolean, requireApprovalForRead?: boolean }} payload
 * @returns {Promise<{ ok: boolean, enabled: boolean, requireApprovalForRead: boolean, pendingCount: number, auditCount: number, auditRootHash?: string, platform?: string }>}
 */
export function toggleComputerUse({ enabled, requireApprovalForRead } = {}) {
  const body = { enabled: Boolean(enabled) };
  if (typeof requireApprovalForRead === 'boolean') {
    body.requireApprovalForRead = requireApprovalForRead;
  }
  return api('/api/computer/toggle', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

/**
 * Fetch pending approval-gated Computer Use desktop action requests (owner only).
 * @returns {Promise<{ ok: boolean, approvals: Array<object> }>}
 */
export function getComputerApprovals() {
  return api('/api/computer/approvals');
}

/**
 * Approve or deny a pending Computer Use desktop action request (owner only).
 * Accepts `(id, { decision, note })` or `(id, 'approve' | 'deny', note)`.
 * @param {string|number} id
 * @param {{ decision?: 'approve'|'deny', note?: string }|'approve'|'deny'} [decisionOrOpts]
 * @param {string} [maybeNote]
 * @returns {Promise<{ ok: boolean, approval: object }>}
 */
export function decideComputerApproval(id, decisionOrOpts = {}, maybeNote) {
  const opts =
    typeof decisionOrOpts === 'string'
      ? { decision: decisionOrOpts, note: maybeNote }
      : decisionOrOpts && typeof decisionOrOpts === 'object'
        ? decisionOrOpts
        : {};
  const decision = String(opts.decision || '').trim().toLowerCase() === 'approve' ? 'approve' : 'deny';
  const body = { decision };
  if (opts.note !== undefined && String(opts.note).trim() !== '') {
    body.note = String(opts.note).trim();
  }
  return api(`/api/computer/approvals/${encodeURIComponent(String(id))}`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

/**
 * Fetch the SHA-256 hash-chained Computer Use audit log and verification state (owner only).
 * @param {{ limit?: number }} [opts]
 * @returns {Promise<{ ok: boolean, entries: Array<object>, count: number, root_hash?: string, verified: boolean }>}
 */
export function getComputerAudit(opts = {}) {
  const qs = toQueryString({
    limit: opts?.limit,
  });
  return api(`/api/computer/audit${qs}`);
}

/**
 * Fetch active workspace project configuration (`agent-hub.json` / `.agent-hub.json`, owner only).
 * @param {{ workspace?: string, workspace_id?: string, cwd?: string }} [opts]
 * @returns {Promise<{ ok: boolean, found: boolean, source?: string, defaultWorktreeMode?: string, ignoreRepositories?: string[], worktree?: { copyIgnored?: string[], sharedDirectories?: string[] }, scripts?: Array<{ name: string, command: string, runOnWorktreeCreate?: boolean, previewUrl?: string, autoOpenPreview?: boolean }>, defaultAgents?: string[], rules?: string[] }>}
 */
export function getProjectConfig(opts = {}) {
  const qs = toQueryString({
    workspace: opts?.workspace,
    workspace_id: opts?.workspace_id,
    cwd: opts?.cwd,
  });
  return api(`/api/project-config${qs}`);
}

/**
 * Create a starter `agent-hub.json` project config in the active workspace (owner only).
 * @param {{ dryRun?: boolean, overwrite?: boolean, workspace?: string, cwd?: string }} [payload]
 * @returns {Promise<{ ok: boolean, created: boolean, path?: string, config?: object }>}
 */
export function initProjectConfig(payload = {}) {
  const body = {};
  if (typeof payload?.dryRun === 'boolean') body.dryRun = payload.dryRun;
  if (typeof payload?.overwrite === 'boolean') body.overwrite = payload.overwrite;
  if (payload?.workspace !== undefined && String(payload.workspace).trim() !== '') {
    body.workspace = String(payload.workspace).trim();
  }
  if (payload?.cwd !== undefined && String(payload.cwd).trim() !== '') {
    body.cwd = String(payload.cwd).trim();
  }
  return api('/api/project-config/init', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

/**
 * Discover Git repositories under the active workspace for multi-repo switching (owner only).
 * @param {{ workspace?: string, workspace_id?: string, cwd?: string }} [opts]
 * @returns {Promise<{ ok: boolean, rootDir?: string, multiRepo: boolean, count: number, repos: Array<{ id: string, name: string, relPath: string, path: string, branch?: string, dirtyCount?: number, isRoot?: boolean }> }>}
 */
export function getWorkspaceRepos(opts = {}) {
  const qs = toQueryString({
    workspace: opts?.workspace,
    workspace_id: opts?.workspace_id,
    cwd: opts?.cwd,
  });
  return api(`/api/workspaces/repos${qs}`);
}

/**
 * Fetch Git repository status for the active workspace or selected child repository (owner only).
 * @param {{ channel?: string, workspace?: string, workspace_id?: string, cwd?: string, repo?: string }} [opts]
 * @returns {Promise<object>}
 */
export function getGitStatus(opts = {}) {
  const repo = typeof opts?.repo === 'string' ? opts.repo.trim() : '';
  const qs = toQueryString({
    channel: opts?.channel,
    workspace: opts?.workspace,
    workspace_id: opts?.workspace_id,
    cwd: opts?.cwd,
    repo: repo || undefined,
  });
  return api(`/api/git/status${qs}`);
}

/**
 * Fetch Git diff for the active workspace or selected child repository (owner only).
 * @param {{ scope?: string, file?: string, base?: string, from?: string, to?: string, fromRef?: string, toRef?: string, channel?: string, workspace?: string, workspace_id?: string, cwd?: string, repo?: string }} [opts]
 * @returns {Promise<object>}
 */
export function getGitDiff(opts = {}) {
  const repo = typeof opts?.repo === 'string' ? opts.repo.trim() : '';
  const qs = toQueryString({
    scope: opts?.scope,
    file: opts?.file,
    base: opts?.base,
    from: opts?.from ?? opts?.fromRef,
    to: opts?.to ?? opts?.toRef,
    channel: opts?.channel,
    workspace: opts?.workspace,
    workspace_id: opts?.workspace_id,
    cwd: opts?.cwd,
    repo: repo || undefined,
  });
  return api(`/api/git/diff${qs}`);
}

/**
 * Hand off the active thread mid-conversation to another agent with portable context (owner only).
 * @param {{ from_agent?: string, to_agent: string, channel?: string, prompt?: string, max_chars?: number }} payload
 * @returns {Promise<{ ok: boolean, from_agent?: string, to_agent: string, channel: string, handoff_seq?: number, context_chars?: number }>}
 */
export function handoffAgentRun(payload = {}) {
  const toAgent = String(payload?.to_agent || '').trim().replace(/^@/, '');
  const body = { to_agent: toAgent };
  if (payload?.from_agent !== undefined && String(payload.from_agent).trim() !== '') {
    body.from_agent = String(payload.from_agent).trim().replace(/^@/, '');
  }
  if (payload?.channel !== undefined && String(payload.channel).trim() !== '') {
    body.channel = String(payload.channel).trim();
  }
  if (payload?.prompt !== undefined && String(payload.prompt).trim() !== '') {
    body.prompt = String(payload.prompt).trim();
  }
  if (payload?.max_chars !== undefined && Number.isFinite(Number(payload.max_chars)) && Number(payload.max_chars) > 0) {
    body.max_chars = Math.round(Number(payload.max_chars));
  }
  return api('/api/runner/handoff', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}
