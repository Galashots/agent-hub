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
