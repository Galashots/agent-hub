// Pure, CSP-safe render helpers for the tabbed Settings modal (Phase 9).
// Unit-testable under Node without a DOM.

import { iconSvg } from './icons.js';
import { escHtml } from './markdown.js';
import { formatRelativeTime } from './views.js';
import { renderTelegramBridgeCard } from './automations-ui.js';

const SETTINGS_TABS = [
  { id: 'general', label: 'General' },
  { id: 'tools', label: 'AI Tools & Updates' },
  { id: 'safety', label: 'Safety & Approvals' },
  { id: 'connections', label: 'Connections' },
  { id: 'webhooks', label: 'Bridges & Webhooks' },
  { id: 'data', label: 'Data & Backups' },
];

export function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatUptime(totalSec) {
  const sec = Math.max(0, Math.floor(Number(totalSec) || 0));
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  const remSec = sec % 60;
  if (mins < 60) return remSec ? `${mins}m ${remSec}s` : `${mins}m`;
  const hours = Math.floor(mins / 60);
  const remMin = mins % 60;
  if (hours < 24) return remMin ? `${hours}h ${remMin}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remHr = hours % 24;
  return remHr ? `${days}d ${remHr}h` : `${days}d`;
}

export function buildAboutDiagnosticsMarkdown(info = {}) {
  const ver = info.version ? `v${String(info.version).replace(/^v/i, '')}` : 'unknown';
  const proto = info.protocols || {};
  const counts = info.counts || {};
  const runtime = [
    info.node ? `Node ${info.node}` : '',
    info.platform && info.arch ? `${info.platform}/${info.arch}` : info.platform || '',
  ]
    .filter(Boolean)
    .join(' · ');
  const protocols = [
    proto.mcp ? `MCP ${proto.mcp}` : '',
    proto.mcp_apps ? proto.mcp_apps : '',
    proto.a2a ? `A2A v${proto.a2a}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const ecosystem = `${Number(counts.setup_clients || 0)} apps · ${Number(counts.model_presets || 0)} model presets · ${Number(counts.acp_presets || 0)} ACP · ${Number(counts.cli_presets || 0)} CLI · ${Number(counts.mcp_tools || 0)} MCP tools`;
  const totals = `${Number(counts.channels || 0)} channels · ${Number(counts.messages || 0)} messages · ${Number(counts.agents || 0)} agents · ${Number(counts.claims || 0)} scopes · ${Number(counts.findings || 0)} ledger · ${Number(counts.memories || 0)} memories`;
  const flags = [
    info.license || 'MIT',
    info.zero_dependencies ? 'Zero Dependencies' : '',
    info.zero_telemetry ? 'Zero Telemetry' : '',
  ]
    .filter(Boolean)
    .join(' · ');

  return [
    '### Agent Hub Diagnostics',
    `- **Version:** ${ver}`,
    `- **Runtime:** ${runtime || 'unknown'}`,
    `- **Protocols:** ${protocols || 'MCP 2026-07-28 · SEP-1865 · A2A v1.0'}`,
    `- **Uptime:** ${formatUptime(info.uptime_sec)}`,
    `- **Guarantees:** ${flags}`,
    `- **Ecosystem:** ${ecosystem}`,
    `- **Room Totals:** ${totals}`,
  ].join('\n');
}

export function renderSettingsNav(activeTab = 'general') {
  return SETTINGS_TABS.map(
    (t) =>
      `<button type="button" class="settings-nav-btn${t.id === activeTab ? ' active' : ''}" role="tab" aria-selected="${t.id === activeTab ? 'true' : 'false'}" data-settings-tab="${escHtml(t.id)}">${escHtml(t.label)}</button>`,
  ).join('');
}

export function renderToolsSettingsTab({ providers = [], settings = {}, updatingProvider = null, runnersEnabled = true } = {}) {
  if (!runnersEnabled) {
    return `<div class="empty-state compact"><h3>Managed CLI tools are disabled</h3><p>Start Agent Hub without <code>AGENT_HUB_RUNNERS=0</code> to manage Claude Code, Codex CLI, and Antigravity inside the hub.</p></div>`;
  }
  const cliProviders = (providers || []).filter((p) => p.command || p.id === 'omp');
  const autoOn = Boolean(settings.autoUpdateClis);
  const interval = Number(settings.autoUpdateIntervalHours || 24);
  const selectedProvs = new Set(Array.isArray(settings.autoUpdateProviders) ? settings.autoUpdateProviders : ['claude', 'codex', 'antigravity']);
  const log = Array.isArray(settings.cliUpdateLog) ? settings.cliUpdateLog.slice().reverse() : [];

  const autoCard = `
    <form class="settings-card" data-settings-autoupdate-form="1">
      <div class="settings-card-head">
        <div>
          <h3>Automatic CLI Updates</h3>
          <p class="mono-meta">Keep installed AI tools on their newest versions and tools automatically while idle — never interrupts an active run.</p>
        </div>
        <label class="settings-switch">
          <input type="checkbox" name="autoUpdateClis" ${autoOn ? 'checked' : ''} />
          <span>${autoOn ? 'Enabled' : 'Off'}</span>
        </label>
      </div>
      <div class="settings-inline-controls">
        <label class="field-label">
          <span>Check frequency</span>
          <select class="field-select compact" name="autoUpdateIntervalHours">
            <option value="6"${interval === 6 ? ' selected' : ''}>Every 6 hours</option>
            <option value="12"${interval === 12 ? ' selected' : ''}>Every 12 hours</option>
            <option value="24"${interval === 24 ? ' selected' : ''}>Daily (24 hours)</option>
            <option value="168"${interval === 168 ? ' selected' : ''}>Weekly (7 days)</option>
          </select>
        </label>
        <div class="field-label flex-1">
          <span>Tools included</span>
          <div class="ws-starter-list">
            ${['claude', 'codex', 'antigravity']
              .map((pid) => {
                const lbl = pid === 'claude' ? 'Claude Code' : pid === 'codex' ? 'Codex CLI' : 'Antigravity (agy)';
                return `<label class="ws-starter-chip"><input type="checkbox" name="autoUpdateProviders" value="${pid}" ${selectedProvs.has(pid) ? 'checked' : ''} /><span>${lbl}</span></label>`;
              })
              .join('')}
          </div>
        </div>
        <button type="submit" class="btn-primary btn-xs">Save</button>
      </div>
      ${settings.lastCliUpdateCheckAt ? `<p class="mono-meta">Last check: ${escHtml(formatRelativeTime(settings.lastCliUpdateCheckAt))}</p>` : ''}
    </form>
  `;

  const toolCards = cliProviders
    .map((p) => {
      const found = Boolean(p.detected?.found);
      const busy = Boolean(p.updating || updatingProvider === p.id);
      const models = Array.isArray(p.liveModels) ? p.liveModels : [];
      const modelPreview = models.length
        ? `<div class="settings-model-chips">${models
            .slice(0, 8)
            .map((m) => `<span class="tag-pill" title="${escHtml(m.id)}">${escHtml(m.label || m.id)}</span>`)
            .join('')}${models.length > 8 ? `<span class="mono-meta">+${models.length - 8} more</span>` : ''}</div>`
        : '';
      return `
        <article class="settings-tool-card">
          <div class="settings-tool-head">
            <div>
              <strong>${escHtml(p.label)}</strong>
              <span class="tag-pill ${found ? 'st-active' : ''}">${found ? escHtml(p.detected?.version || 'Installed') : 'Not installed'}</span>
            </div>
            <div class="settings-tool-actions">
              ${p.supportsLiveModels && found ? `<button type="button" class="btn-secondary btn-xs" data-refresh-cli-models="${escHtml(p.id)}" ${busy ? 'disabled' : ''}>Refresh models</button>` : ''}
              ${p.updateSupported && found ? `<button type="button" class="btn-secondary btn-xs" data-update-cli="${escHtml(p.id)}" ${busy ? 'disabled' : ''}>${busy ? 'Updating…' : 'Update now'}</button>` : ''}
            </div>
          </div>
          ${p.detected?.path ? `<div class="mono-meta settings-path">${escHtml(p.detected.path)}</div>` : ''}
          <p class="mono-meta">${escHtml(p.updateNote || 'Leave Model on "Tool\'s default" to track the latest default automatically.')}</p>
          ${modelPreview}
        </article>
      `;
    })
    .join('');

  const logHtml = log.length
    ? `<section class="settings-card">
         <h3>Recent Update Activity</h3>
         <ul class="settings-log-list">
           ${log
             .slice(0, 8)
             .map(
               (entry) => `<li>
                 <span class="tag-pill ${entry.ok ? 'st-active' : 'sev-high'}">${entry.ok ? (entry.changed ? 'updated' : 'ok') : 'error'}</span>
                 <strong>${escHtml(entry.provider)}</strong>
                 <span>${escHtml(entry.summary)}</span>
                 <span class="mono-meta">${escHtml(formatRelativeTime(entry.at))}</span>
               </li>`,
             )
             .join('')}
         </ul>
       </section>`
    : '';

  return `${autoCard}<div class="settings-tool-grid">${toolCards}</div>${logHtml}`;
}

function summarizeAgentPermission(entry) {
  const c = entry?.config || {};
  const s = entry?.state || {};
  const mode = c.approvalMode || 'ask';
  let whenAsks = 'Asks before commands & edits';
  if (mode === 'auto_safe') whenAsks = 'Auto-Safe (worktree + lease guarded)';
  else if (mode === 'auto-edits') whenAsks = 'Auto-edits files; asks before commands';
  else if (mode === 'auto') whenAsks = 'Provider classifier decides';
  else if (mode === 'plan') whenAsks = 'Plans first; asks before changes';
  else if (mode === 'read-only') whenAsks = 'Read-only (no edits or shell writes)';
  else if (mode === 'yolo') {
    const mins = c.yoloExpiresAt ? Math.max(0, Math.round((Date.parse(c.yoloExpiresAt) - Date.now()) / 60000)) : 0;
    whenAsks = mins > 0 ? `Timed full auto (${mins}m left; protected actions still ask)` : 'Timed full auto (expired → asks)';
  }

  let writable = 'None (chat only)';
  if (c.provider !== 'openai-compat') {
    if (mode === 'read-only') {
      writable = 'None (read-only)';
    } else if (c.worktree) {
      writable = s.worktree?.path ? `Worktree: ${s.worktree.path}` : `Isolated git worktree (${c.cwd || 'Hub folder'})`;
    } else {
      writable = c.cwd || 'Hub folder (default)';
    }
    if (Array.isArray(c.readOnlyDirs) && c.readOnlyDirs.length) {
      writable += ` · ${c.readOnlyDirs.length} pinned read-only`;
    }
  }

  let network = 'CLI / tool network policy';
  if (c.provider === 'openai-compat') {
    network = c.baseUrl ? `API endpoint only (${c.baseUrl})` : 'API endpoint only (no shell)';
  } else if (mode === 'read-only') {
    network = 'Restricted (read-only sandbox)';
  } else if (c.provider === 'codex') {
    network = 'Sandbox restricted (Codex default)';
  }
  return { writable, network, whenAsks, mode };
}

export function renderComputerUseSection(computerStatus = null, opts = {}) {
  const isOwner = opts?.isOwner !== false;
  if (!isOwner) return '';
  const st = computerStatus && typeof computerStatus === 'object' ? computerStatus : {};
  const enabled = Boolean(st.enabled);
  const requireApprovalForRead = st.requireApprovalForRead !== false;
  const pendingCount = Math.max(0, Number(st.pendingCount || 0));
  const auditCount = Math.max(0, Number(st.auditCount || 0));
  const auditRootHash = String(st.auditRootHash || st.root_hash || '').trim();
  const platform = String(st.platform || '').trim();
  const busy = Boolean(opts?.busy);
  const exporting = Boolean(opts?.exporting);
  const verified = opts?.auditVerified !== false && st.verified !== false;
  const shortHash = auditRootHash ? `${auditRootHash.slice(0, 14)}${auditRootHash.length > 14 ? '…' : ''}` : '';

  const statusBadgeHtml = enabled
    ? '<span class="tag-pill computer-status-badge is-enabled">Enabled (Approval-Gated)</span>'
    : '<span class="tag-pill computer-status-badge is-disabled">Disabled (Safe Default)</span>';

  const toggleBtnHtml = enabled
    ? `<button type="button" class="btn-danger btn-xs computer-toggle-btn is-killswitch" data-toggle-computer-use="disable" aria-pressed="true"${busy ? ' disabled' : ''}>${iconSvg('stop')}<span>${busy ? 'Disabling…' : 'Kill-Switch: Disable Computer Use'}</span></button>`
    : `<button type="button" class="btn-primary btn-xs computer-toggle-btn" data-toggle-computer-use="enable" aria-pressed="false"${busy ? ' disabled' : ''}>${iconSvg('shield')}<span>${busy ? 'Enabling…' : 'Enable Computer Use'}</span></button>`;

  const hashBadgeHtml = shortHash
    ? `<span class="tag-pill computer-hash-badge ${verified ? 'is-verified' : 'is-warn'}" title="${escHtml(auditRootHash)}">${iconSvg('checkCircle')}<span>${verified ? 'SHA-256 Verified' : 'SHA-256 Hash'} · ${escHtml(shortHash)}</span></span>`
    : '<span class="mono-meta">No desktop actions recorded yet</span>';

  return `
    <section class="settings-card computer-use-card${enabled ? ' is-enabled' : ''}" aria-label="Approval-Gated Computer Use">
      <div class="settings-card-head">
        <div>
          <div class="computer-use-title-row">
            <h3>Computer Use (Approval-Gated Desktop Control)</h3>
            ${statusBadgeHtml}
          </div>
          <p class="mono-meta">Strictly opt-in (OFF by default). Every mouse, keyboard, or desktop action pauses in <strong>Needs You</strong> for explicit human approval and is chained into a tamper-evident SHA-256 audit log.</p>
        </div>
      </div>

      <div class="computer-use-controls">
        ${toggleBtnHtml}
        <label class="computer-read-check">
          <input type="checkbox" data-toggle-computer-read-approval="1"${requireApprovalForRead ? ' checked' : ''}${busy ? ' disabled' : ''} />
          <span>Require approval for screenshots &amp; window lists too</span>
        </label>
      </div>

      <div class="computer-use-audit-bar">
        <div class="computer-use-audit-meta">
          <span class="tag-pill mono-meta">${auditCount} ${auditCount === 1 ? 'audit entry' : 'audit entries'}</span>
          ${pendingCount > 0 ? `<span class="tag-pill computer-pending-pill">${pendingCount} pending</span>` : ''}
          ${platform ? `<span class="tag-pill mono-meta">${escHtml(platform)}</span>` : ''}
          ${hashBadgeHtml}
        </div>
        <button type="button" class="btn-secondary btn-xs computer-audit-btn" data-export-computer-audit="1"${exporting ? ' disabled' : ''}>
          ${iconSvg('download')}
          <span>${exporting ? 'Exporting…' : 'Export Computer Audit'}</span>
        </button>
      </div>
    </section>
  `;
}

export function renderSafetySettingsTab({
  settings = {},
  paused = false,
  rules = [],
  protectedFolders = [],
  agents = [],
  allAgents = [],
  runnersEnabled = true,
  computerStatus = null,
  computerBusy = false,
  computerExporting = false,
  computerAuditVerified = null,
  isOwner = true,
} = {}) {
  const mode = settings.defaultApprovalMode || 'ask';
  const maxHops = settings.maxHops || 4;
  const agentList = Array.isArray(agents) ? agents : [];
  const permsHtml = agentList.length
    ? `<div class="settings-perm-wrap">
        <table class="settings-perm-table">
          <thead>
            <tr>
              <th>Agent</th>
              <th>Writable folder</th>
              <th>Network</th>
              <th>When it asks</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            ${agentList
              .map((entry) => {
                const c = entry.config || {};
                const p = summarizeAgentPermission(entry);
                const modeCls = p.mode === 'yolo' ? 'sev-high' : p.mode === 'read-only' ? 'st-done' : '';
                return `<tr>
                  <td><strong>@${escHtml(c.id)}</strong><div class="mono-meta">${escHtml(c.provider || '')}${c.enabled === false ? ' · disabled' : ''}</div></td>
                  <td class="mono-meta">${escHtml(p.writable)}</td>
                  <td class="mono-meta">${escHtml(p.network)}</td>
                  <td><span class="tag-pill ${modeCls}">${escHtml(p.whenAsks)}</span></td>
                  <td><button type="button" class="btn-secondary btn-xs" data-settings-edit-agent="${escHtml(c.id)}">Edit</button></td>
                </tr>`;
              })
              .join('')}
          </tbody>
        </table>
      </div>`
    : `<p class="mono-meta">No built-in managed agents configured yet. <button type="button" class="btn-secondary btn-xs" data-settings-open="agents">Add an agent…</button></p>`;

  const rulesHtml = rules.length
    ? `<ul class="settings-rules-list">${rules
        .map(
          (r) => `<li>
            <span class="mono-meta"><strong>${escHtml(r.tool_name)}</strong> · <code>${escHtml(r.pattern)}</code> · ${r.agent_id ? `@${escHtml(r.agent_id)}` : 'all agents'}</span>
            <button type="button" class="btn-secondary btn-xs" data-settings-revoke-rule="${escHtml(r.id)}">Revoke</button>
          </li>`,
        )
        .join('')}</ul>`
    : `<p class="mono-meta">No saved approval rules yet. Click "Allow &amp; save rule" on any approval card to add one.</p>`;

  const foldersHtml = protectedFolders.length
    ? `<ul class="settings-path-list">${protectedFolders.map((f) => `<li class="mono-meta"><code>${escHtml(f)}</code></li>`).join('')}</ul>`
    : `<p class="mono-meta">No extra protected folders configured in <code>hub.config.json</code>.</p>`;

  const restrictedExternal = (Array.isArray(allAgents) ? allAgents : []).filter(
    (a) =>
      a &&
      a.id !== 'system' &&
      (a.metadata?.removed_at || (Array.isArray(a.metadata?.excluded_channels) && a.metadata.excluded_channels.length > 0)),
  );
  const restrictedSection = restrictedExternal.length
    ? `<section class="settings-card">
         <h3>Removed &amp; Channel-Restricted External Agents (${restrictedExternal.length})</h3>
         <p class="mono-meta">External participants removed from a channel or from the Hub stay blocked until you restore them here.</p>
         <ul class="settings-rules-list">
           ${restrictedExternal
             .map((a) => {
               const removed = Boolean(a.metadata?.removed_at);
               const ex = Array.isArray(a.metadata?.excluded_channels) ? a.metadata.excluded_channels : [];
               const detail = removed
                 ? '<span class="tag-pill sev-high">Removed from Hub</span>'
                 : ex.map((ch) => `<span class="tag-pill">Blocked in #${escHtml(ch)}</span>`).join(' ');
               const btns = removed
                 ? `<button type="button" class="btn-primary btn-xs" data-settings-restore-agent="${escHtml(a.id)}">Restore to Hub</button>`
                 : ex
                     .map(
                       (ch) =>
                         `<button type="button" class="btn-secondary btn-xs" data-settings-restore-agent="${escHtml(a.id)}" data-channel="${escHtml(ch)}">Restore #${escHtml(ch)}</button>`,
                     )
                     .join('');
               return `<li>
                 <span class="mono-meta"><strong>@${escHtml(a.id)}</strong>${a.display_name && a.display_name !== a.id ? ` (${escHtml(a.display_name)})` : ''} ${detail}</span>
                 <span class="settings-restricted-actions">${btns}</span>
               </li>`;
             })
             .join('')}
         </ul>
       </section>`
    : '';

  return `
    ${
      runnersEnabled
        ? `<section class="settings-card">
             <div class="settings-card-head">
               <div>
                 <h3>Active Agent Permissions (${agentList.length})</h3>
                 <p class="mono-meta">At-a-glance summary of what each built-in agent can write to, its network boundary, and when it stops to ask.</p>
               </div>
               <button type="button" class="${paused ? 'btn-primary' : 'btn-danger'} btn-xs" data-settings-toggle-pause="${paused ? 'resume' : 'pause'}">${paused ? 'Resume all agents' : 'Pause all agents'}</button>
             </div>
             ${permsHtml}
           </section>`
        : ''
    }
    ${restrictedSection}
    ${renderComputerUseSection(computerStatus, {
      isOwner,
      busy: computerBusy,
      exporting: computerExporting,
      auditVerified: computerAuditVerified,
    })}
    <form class="settings-card" data-settings-safety-form="1">
      <h3>Defaults &amp; Limits</h3>
      <div class="form-grid two-col">
        <label class="field-label">
          <span>Default approval mode for new agents</span>
          <select class="field-select" name="defaultApprovalMode">
            <option value="ask"${mode === 'ask' ? ' selected' : ''}>Ask me first (recommended)</option>
            <option value="auto_safe"${mode === 'auto_safe' ? ' selected' : ''}>Auto-Safe (worktree &amp; lease guarded)</option>
            <option value="auto-edits"${mode === 'auto-edits' ? ' selected' : ''}>Auto-edit files</option>
            <option value="plan"${mode === 'plan' ? ' selected' : ''}>Plan first</option>
            <option value="read-only"${mode === 'read-only' ? ' selected' : ''}>Read-only</option>
          </select>
        </label>
        <label class="field-label">
          <span>Max agent-to-agent handoff hops (1–20)</span>
          <input class="field-input mono-input" type="number" name="maxHops" min="1" max="20" value="${Number(maxHops)}" />
        </label>
      </div>
      <div class="form-actions">
        <button type="submit" class="btn-primary btn-xs">Save safety defaults</button>
      </div>
    </form>
    <section class="settings-card">
      <h3>Saved Approval Rules (${rules.length})</h3>
      <p class="mono-meta">Protected actions (git push, publish, payments, on-chain tx) and pinned read-only folders can never be auto-approved.</p>
      ${rulesHtml}
    </section>
    <section class="settings-card">
      <h3>Protected Folders</h3>
      ${foldersHtml}
    </section>
  `;
}

function toEpochMs(ts) {
  if (ts == null || ts === '') return NaN;
  if (typeof ts === 'number') return Number.isFinite(ts) ? ts : NaN;
  const s = String(ts).trim();
  if (/^\d+$/.test(s)) return Number(s);
  return Date.parse(s);
}

function formatInviteRelTime(ts) {
  const ms = toEpochMs(ts);
  if (!Number.isFinite(ms)) return formatRelativeTime(ts);
  return formatRelativeTime(new Date(ms).toISOString());
}

function formatInviteExpiryLabel(expiresAt, nowMs = Date.now()) {
  if (expiresAt == null || expiresAt === '') return 'no expiry';
  const expMs = toEpochMs(expiresAt);
  if (!Number.isFinite(expMs)) return `expires ${expiresAt}`;
  const diffMs = expMs - nowMs;
  if (diffMs <= 0) return `expired ${formatInviteRelTime(expMs)}`;
  const mins = Math.max(1, Math.round(diffMs / 60000));
  if (mins < 60) return `expires in ${mins}m`;
  const hrs = Math.round(mins / 60);
  if (hrs < 48) return `expires in ${hrs}h`;
  const days = Math.round(hrs / 24);
  return `expires in ${days}d`;
}

export function renderTeammateInvitesSection({
  invites = [],
  createdInvite = null,
  creating = false,
  error = '',
  isOwner = true,
  baseUrl = '',
  nowMs = Date.now(),
} = {}) {
  if (!isOwner) return '';
  const list = Array.isArray(invites) ? invites : [];
  const rawJoinUrl = createdInvite
    ? String(createdInvite.join_url || (createdInvite.raw_token ? `/join?invite=${encodeURIComponent(createdInvite.raw_token)}` : ''))
    : '';
  const cleanBase = String(baseUrl || '').replace(/\/+$/, '');
  const shareUrl = rawJoinUrl && rawJoinUrl.startsWith('/') && cleanBase ? `${cleanBase}${rawJoinUrl}` : rawJoinUrl;
  const createdHandle = String(createdInvite?.invite?.handle || '').trim();

  const createdBoxHtml = shareUrl
    ? `<div class="invite-link-box" role="status" aria-live="polite">
         <div class="invite-link-head">
           <strong>${createdHandle ? `Invite link for @${escHtml(createdHandle)}` : 'Teammate invite link'} (shown once)</strong>
           <div class="invite-link-actions">
             <button type="button" class="btn-primary btn-xs" data-copy-invite-link="${escHtml(shareUrl)}">${iconSvg('copy')}<span>Copy Link</span></button>
             <button type="button" class="btn-secondary btn-xs" data-dismiss-invite-link="1">Done</button>
           </div>
         </div>
         <code class="invite-link-code">${escHtml(shareUrl)}</code>
         <p class="invite-helper-text">Share over LAN or Tailscale. Teammates chat as their own handle and cannot view secrets or owner settings.</p>
       </div>`
    : '';

  const errHtml = error ? `<p class="form-error" role="alert">${escHtml(error)}</p>` : '';

  const rowsHtml = list.length
    ? `<ul class="invite-list">${list
        .map((inv) => {
          const isRevoked = Boolean(inv?.revoked_at);
          const expMs = toEpochMs(inv?.expires_at);
          const isExpired = !isRevoked && Number.isFinite(expMs) && expMs <= nowMs;
          const statusCls = isRevoked ? 'invite-status-revoked' : isExpired ? 'invite-status-expired' : 'invite-status-active';
          const statusLabel = isRevoked ? 'Revoked' : isExpired ? 'Expired' : 'Active';
          const handle = String(inv?.handle || '').trim();
          const displayName = String(inv?.display_name || '').trim();
          const metaParts = [
            inv?.created_at != null ? `created ${formatInviteRelTime(inv.created_at)}` : '',
            isRevoked ? `revoked ${formatInviteRelTime(inv.revoked_at)}` : formatInviteExpiryLabel(inv?.expires_at, nowMs),
            inv?.last_used_at != null ? `last used ${formatInviteRelTime(inv.last_used_at)}` : 'never used',
          ].filter(Boolean);
          return `<li class="invite-row${isRevoked ? ' is-revoked' : ''}" data-invite-id="${escHtml(String(inv?.id ?? ''))}">
            <div class="invite-row-main">
              <div class="invite-row-ident">
                <strong class="invite-handle">@${escHtml(handle)}</strong>
                ${displayName && displayName !== handle ? `<span class="invite-display-name">${escHtml(displayName)}</span>` : ''}
                <span class="tag-pill ${statusCls}">${statusLabel}</span>
              </div>
              <div class="invite-row-meta mono-meta">${escHtml(metaParts.join(' · '))}</div>
            </div>
            <div class="invite-row-actions">
              ${!isRevoked ? `<button type="button" class="btn-secondary btn-xs" data-revoke-invite="${escHtml(String(inv?.id ?? ''))}">Revoke</button>` : ''}
            </div>
          </li>`;
        })
        .join('')}</ul>`
    : `<p class="empty-inline mono-meta">No teammate invites created yet. Generate a link above to invite a teammate over LAN or Tailscale.</p>`;

  return `
    <section class="settings-card invite-settings-card" aria-label="Multiplayer Teammate Invites">
      <div class="settings-card-head">
        <div>
          <h3>Multiplayer Teammate Invites</h3>
          <p class="mono-meta">Share over LAN or Tailscale. Teammates chat as their own handle and cannot view secrets or owner settings.</p>
        </div>
      </div>
      <form class="invite-create-form" data-invite-create-form="1" autocomplete="off">
        <div class="invite-form-grid">
          <label class="field-label">
            <span>Handle</span>
            <input class="field-input mono-input" type="text" name="handle" required maxlength="32" placeholder="alex" autocomplete="off" />
          </label>
          <label class="field-label">
            <span>Display name (optional)</span>
            <input class="field-input" type="text" name="display_name" maxlength="64" placeholder="Alex" autocomplete="off" />
          </label>
          <label class="field-label">
            <span>Link expiry</span>
            <select class="field-select" name="ttl_hours">
              <option value="24">24h</option>
              <option value="168" selected>7 days</option>
              <option value="720">30 days</option>
              <option value="0">No expiry</option>
            </select>
          </label>
        </div>
        <div class="form-actions">
          <button type="submit" class="btn-primary btn-xs" data-create-invite="1"${creating ? ' disabled' : ''}>${creating ? 'Creating…' : 'Create Invite Link'}</button>
        </div>
      </form>
      ${errHtml}
      ${createdBoxHtml}
      ${rowsHtml}
    </section>
  `;
}

export function renderRemoteAccessSection(remoteAccess = null, opts = {}) {
  const isOwner = opts?.isOwner !== false;
  if (!isOwner) return '';
  const ra = remoteAccess && typeof remoteAccess === 'object' ? remoteAccess : null;
  const busy = Boolean(opts?.busy ?? opts?.togglingChatGPT);

  let port = Number(ra?.port || 0);
  if (!Number.isFinite(port) || port <= 0) {
    try {
      const parsed = new URL(String(ra?.localUrl || opts?.fallbackBaseUrl || 'http://127.0.0.1:18790'));
      port = Number(parsed.port) || 18790;
    } catch {
      port = 18790;
    }
  }
  const localUrl = String(ra?.localUrl || opts?.fallbackBaseUrl || `http://127.0.0.1:${port}`).trim();
  const lanUrls = Array.isArray(ra?.lanUrls)
    ? ra.lanUrls.map((u) => String(u || '').trim()).filter(Boolean)
    : [];
  const ts = ra?.tailscale && typeof ra.tailscale === 'object' ? ra.tailscale : null;
  const tsHttpsUrl = ts?.running && ts?.httpsUrl ? String(ts.httpsUrl).trim() : '';
  const tsDnsName = String(ts?.dnsName || '').trim();
  const tsIp = String(ts?.ip || '').trim();
  const allowedOrigins = Array.isArray(ra?.allowedOrigins)
    ? ra.allowedOrigins
    : Array.isArray(opts?.fallbackOrigins)
      ? opts.fallbackOrigins
      : [];
  const chatgptEnabled =
    typeof ra?.chatgptOriginsEnabled === 'boolean'
      ? ra.chatgptOriginsEnabled
      : allowedOrigins.some((o) => String(o || '').trim().toLowerCase() === 'https://chatgpt.com');
  const tsFunnelCmd = String(ra?.tunnelCommands?.tailscaleFunnel || `tailscale funnel ${port}`).trim();
  const cfCmd = String(ra?.tunnelCommands?.cloudflared || `cloudflared tunnel --url http://127.0.0.1:${port}`).trim();

  const tailscaleMeta = [tsDnsName && !tsHttpsUrl.includes(tsDnsName) ? tsDnsName : '', tsIp].filter(Boolean).join(' · ');
  const tailscaleRowHtml = tsHttpsUrl
    ? `<li class="remote-url-row is-tailscale">
         <div class="remote-url-main">
           <span class="tag-pill st-active remote-url-badge">Tailscale HTTPS</span>
           <code class="remote-url-code">${escHtml(tsHttpsUrl)}</code>
           ${tailscaleMeta ? `<span class="mono-meta">${escHtml(tailscaleMeta)}</span>` : ''}
         </div>
         <button type="button" class="btn-secondary btn-xs remote-copy-btn" data-copy-remote-text="${escHtml(tsHttpsUrl)}" data-copy-label="Tailscale HTTPS URL copied">${iconSvg('copy')}<span>Copy</span></button>
       </li>`
    : '';
  const lanRowsHtml = lanUrls
    .map(
      (url) => `<li class="remote-url-row">
         <div class="remote-url-main">
           <span class="tag-pill remote-url-badge">LAN</span>
           <code class="remote-url-code">${escHtml(url)}</code>
         </div>
         <button type="button" class="btn-secondary btn-xs remote-copy-btn" data-copy-remote-text="${escHtml(url)}" data-copy-label="LAN URL copied">${iconSvg('copy')}<span>Copy</span></button>
       </li>`,
    )
    .join('');

  const urlsListHtml =
    tailscaleRowHtml || lanRowsHtml
      ? `<ul class="remote-url-list">${tailscaleRowHtml}${lanRowsHtml}</ul>`
      : '';

  const tailscaleHintHtml = !tsHttpsUrl
    ? `<p class="remote-hint-text">${
        ts?.installed
          ? 'Tailscale is installed but not running. Start Tailscale to get an automatic MagicDNS HTTPS URL for phones and remote teammates.'
          : 'Tailscale not detected. Install Tailscale for an automatic MagicDNS HTTPS URL across your devices.'
      }</p>`
    : '';

  const noLanHintHtml = !lanUrls.length
    ? `<p class="remote-hint-text mono-meta">No LAN interfaces detected right now (loopback: <code>${escHtml(localUrl)}</code>).</p>`
    : '';

  return `
    <section class="settings-card remote-access-card" aria-label="Remote Access, ChatGPT Connector and Audit Log">
      <div class="settings-card-head">
        <div>
          <h3>Remote Access, ChatGPT Connector &amp; Audit Trail</h3>
          <p class="mono-meta">Open Agent Hub from your phone over LAN or Tailscale, connect ChatGPT Web &amp; Desktop via HTTPS tunnel, or export a tamper-evident audit log.</p>
        </div>
      </div>

      <div class="remote-access-block">
        <div class="remote-block-head">
          <h4 class="remote-block-title">Phone &amp; LAN URLs</h4>
          ${tsHttpsUrl ? '<span class="tag-pill st-active remote-origin-pill">Tailscale MagicDNS Ready</span>' : ''}
        </div>
        ${urlsListHtml}
        ${tailscaleHintHtml}
        ${noLanHintHtml}
      </div>

      <div class="remote-access-block">
        <div class="remote-block-head">
          <h4 class="remote-block-title">ChatGPT Web &amp; Desktop MCP Connector</h4>
          <span class="tag-pill ${chatgptEnabled ? 'st-active' : ''} remote-origin-pill">${chatgptEnabled ? 'chatgpt.com Allowed' : 'Loopback Only'}</span>
        </div>
        <p class="remote-hint-text">Expose your local Hub over HTTPS, point ChatGPT Connectors to <code>/mcp?agent=chatgpt</code>, and allow ChatGPT web origins below.</p>
        <ul class="remote-cmd-list">
          <li class="remote-cmd-row">
            <div class="remote-cmd-main">
              <span class="remote-cmd-label">Tailscale Funnel</span>
              <code class="remote-cmd-code">${escHtml(tsFunnelCmd)}</code>
            </div>
            <button type="button" class="btn-secondary btn-xs remote-copy-btn" data-copy-remote-text="${escHtml(tsFunnelCmd)}" data-copy-label="Tailscale Funnel command copied">${iconSvg('copy')}<span>Copy</span></button>
          </li>
          <li class="remote-cmd-row">
            <div class="remote-cmd-main">
              <span class="remote-cmd-label">Cloudflare Tunnel</span>
              <code class="remote-cmd-code">${escHtml(cfCmd)}</code>
            </div>
            <button type="button" class="btn-secondary btn-xs remote-copy-btn" data-copy-remote-text="${escHtml(cfCmd)}" data-copy-label="Cloudflare tunnel command copied">${iconSvg('copy')}<span>Copy</span></button>
          </li>
        </ul>
        <div class="remote-action-row">
          <button type="button" class="${chatgptEnabled ? 'btn-secondary' : 'btn-primary'} btn-xs remote-chatgpt-toggle" data-toggle-chatgpt-origins="${chatgptEnabled ? 'disable' : 'enable'}" aria-pressed="${chatgptEnabled ? 'true' : 'false'}"${busy ? ' disabled' : ''}>
            ${iconSvg('shield')}
            <span>${busy ? 'Updating…' : chatgptEnabled ? 'Disable ChatGPT Origins (chatgpt.com)' : 'Allow ChatGPT Origins (chatgpt.com)'}</span>
          </button>
        </div>
      </div>

      <div class="remote-access-block remote-audit-block">
        <div class="remote-audit-row">
          <div class="remote-audit-copy">
            <h4 class="remote-block-title">Signed Audit Trail Export</h4>
            <p class="remote-hint-text">Download a SHA-256 hash-chained JSONL audit log of room events, tool approvals, file leases, and admin actions.</p>
          </div>
          <button type="button" class="btn-secondary btn-xs remote-audit-btn" data-export-audit-jsonl="1">
            ${iconSvg('download')}
            <span>Export Audit Log (SHA-256 JSONL)</span>
          </button>
        </div>
      </div>
    </section>
  `;
}

export function renderConnectionsSettingsTab({
  effective = {},
  activeWorkspace = null,
  invites = [],
  createdInvite = null,
  creatingInvite = false,
  inviteError = '',
  isOwner = true,
  nowMs = Date.now(),
  remoteAccess = null,
  togglingChatGPT = false,
} = {}) {
  const origins = Array.isArray(remoteAccess?.allowedOrigins)
    ? remoteAccess.allowedOrigins
    : Array.isArray(effective.allowedOrigins)
      ? effective.allowedOrigins
      : [];
  const invitesHtml = renderTeammateInvitesSection({
    invites,
    createdInvite,
    creating: creatingInvite,
    error: inviteError,
    isOwner,
    baseUrl: effective.baseUrl || '',
    nowMs,
  });
  const remoteAccessHtml = renderRemoteAccessSection(remoteAccess, {
    isOwner,
    busy: togglingChatGPT,
    fallbackBaseUrl: effective.baseUrl || '',
    fallbackOrigins: origins,
  });
  return `
    <section class="settings-card">
      <h3>Local Hub Endpoint</h3>
      <dl class="settings-kv">
        <dt>Room URL</dt><dd><code>${escHtml(effective.baseUrl || '')}</code></dd>
        <dt>Active Session</dt><dd>${escHtml(activeWorkspace?.name || 'Default Workspace')}${activeWorkspace?.cwd ? ` · <code>${escHtml(activeWorkspace.cwd)}</code>` : ''}</dd>
        <dt>Preset</dt><dd>${escHtml(effective.preset || 'general')}</dd>
        <dt>File-Bus Bridge</dt><dd>${effective.bridgeEnabled ? 'Enabled' : 'Disabled'}</dd>
        <dt>Managed Runners</dt><dd>${effective.runnersEnabled ? 'Enabled' : 'Disabled'}</dd>
        <dt>Allowed Remote Origins</dt><dd>${origins.length ? origins.map((o) => `<code>${escHtml(o)}</code>`).join(', ') : '<span class="mono-meta">Loopback only (127.0.0.1)</span>'}</dd>
      </dl>
      <div class="settings-action-row">
        ${isOwner ? '<button type="button" class="btn-primary btn-xs" data-settings-open="onboarding">Open Setup Wizard</button>' : ''}
        <button type="button" class="btn-secondary btn-xs" data-settings-open="connect">Connect External Apps &amp; Scoped Tokens…</button>
        ${effective.runnersEnabled ? '<button type="button" class="btn-secondary btn-xs" data-settings-open="agents">Configure Built-in Agents…</button>' : ''}
      </div>
    </section>
    ${invitesHtml}
    ${remoteAccessHtml}
  `;
}

export function renderWebhooksSettingsTab({
  webhook = {},
  testResult = null,
  saving = false,
  testing = false,
  telegramBridge = null,
  telegramTestResult = null,
  telegramSaving = false,
  telegramTesting = false,
  channels = [],
} = {}) {
  const cfg = webhook && typeof webhook === 'object' ? webhook : {};
  const enabled = Boolean(cfg.enabled);
  const kind = ['ntfy', 'discord', 'slack', 'telegram', 'generic'].includes(cfg.kind) ? cfg.kind : 'ntfy';
  const url = String(cfg.url || '');
  const chatId = String(cfg.chat_id || '');
  const hasToken = Boolean(cfg.has_token);
  const events = new Set(Array.isArray(cfg.events) ? cfg.events : ['proposal', 'blocked', 'budget', 'mention']);
  const providers = [
    { id: 'ntfy', label: 'ntfy' },
    { id: 'discord', label: 'Discord' },
    { id: 'slack', label: 'Slack' },
    { id: 'telegram', label: 'Telegram' },
    { id: 'generic', label: 'Generic JSON' },
  ];
  const eventOpts = [
    { id: 'proposal', label: 'Proposal Gates' },
    { id: 'blocked', label: 'Blocked Scopes' },
    { id: 'budget', label: 'Budget Alerts' },
    { id: 'mention', label: '@human Mentions' },
  ];
  const resultHtml = testResult
    ? `<p class="test-result ${testResult.ok ? 'ok' : 'bad'}" aria-live="polite">${escHtml(testResult.message || (testResult.ok ? 'Test webhook delivered.' : 'Webhook test failed.'))}</p>`
    : '';

  return `
    <form class="settings-card" data-settings-webhook-form="1" autocomplete="off">
      <div class="settings-card-head">
        <div>
          <h3>Out-of-Band Push Webhooks</h3>
          <p class="mono-meta">Strictly opt-in (OFF by default). Dispatches HTTPS alerts for high-priority events while you are away — never broadcasts full chat transcripts.</p>
        </div>
        <label class="settings-switch">
          <input type="checkbox" name="enabled" ${enabled ? 'checked' : ''} />
          <span>${enabled ? 'Enabled' : 'Off'}</span>
        </label>
      </div>

      <div class="form-grid two-col">
        <label class="field-label">
          <span>Provider</span>
          <select class="field-select" name="kind" data-webhook-kind="1">
            ${providers
              .map((p) => `<option value="${escHtml(p.id)}"${p.id === kind ? ' selected' : ''}>${escHtml(p.label)}</option>`)
              .join('')}
          </select>
        </label>
        <label class="field-label">
          <span>Webhook URL (HTTPS)</span>
          <input class="field-input mono-input" type="url" name="url" value="${escHtml(url)}" placeholder="https://ntfy.sh/your-topic or https://discord.com/api/webhooks/…" />
        </label>
        <label class="field-label">
          <span class="webhook-token-label">
            <span>Bearer Token / Secret (optional)</span>
            ${hasToken ? '<span class="tag-pill st-active">Token saved</span>' : ''}
          </span>
          <input class="field-input mono-input" type="password" name="token" autocomplete="new-password" placeholder="${hasToken ? 'Saved in keychain — leave blank to keep' : 'Optional auth token or bot token'}" />
        </label>
        <label class="field-label${kind === 'telegram' ? '' : ' hidden'}" data-webhook-telegram-wrap="1">
          <span>Telegram Chat ID</span>
          <input class="field-input mono-input" type="text" name="chat_id" value="${escHtml(chatId)}" placeholder="e.g. -1001234567890" />
        </label>
      </div>

      <div class="field-label">
        <span>Trigger Events</span>
        <div class="ws-starter-list">
          ${eventOpts
            .map(
              (ev) => `<label class="ws-starter-chip"><input type="checkbox" name="events" value="${escHtml(ev.id)}" ${events.has(ev.id) ? 'checked' : ''} /><span>${escHtml(ev.label)}</span></label>`,
            )
            .join('')}
        </div>
      </div>

      ${resultHtml}

      <div class="form-actions">
        <button type="button" class="btn-secondary btn-xs" data-settings-test-webhook="1" ${testing ? 'disabled' : ''}>${testing ? 'Sending test…' : 'Send Test'}</button>
        <button type="submit" class="btn-primary btn-xs" ${saving ? 'disabled' : ''}>${saving ? 'Saving…' : 'Save'}</button>
      </div>
    </form>
    ${renderTelegramBridgeCard({
      bridge: telegramBridge || {},
      channels,
      testResult: telegramTestResult,
      saving: telegramSaving,
      testing: telegramTesting,
    })}
  `;
}

export function renderDataSettingsTab({ dbStats = {}, backups = [], effective = {}, system = null, lastBackup = null } = {}) {
  const diskFree = system?.disk?.free_bytes != null ? formatBytes(system.disk.free_bytes) : '—';
  const backupRows = (backups || []).length
    ? `<ul class="settings-log-list snapshot-list">${backups
        .map((b) => {
          const sizeBytes = b.size_bytes ?? b.bytes ?? 0;
          const dlHref = `/api/backups/${encodeURIComponent(b.name)}/download`;
          return `<li class="snapshot-row">
            <div class="snapshot-meta">
              <code>${escHtml(b.name)}</code>
              <span class="mono-meta" title="${escHtml(b.created_at || '')}">${escHtml(formatBytes(sizeBytes))} · ${escHtml(formatRelativeTime(b.created_at))}</span>
            </div>
            <a class="btn-secondary btn-xs snapshot-download-link" href="${escHtml(dlHref)}" download="${escHtml(b.name)}">${iconSvg('download')}<span>Download</span></a>
          </li>`;
        })
        .join('')}</ul>`
    : `<p class="mono-meta">No snapshots recorded yet. Create one to save an atomic SQLite copy you can download anytime.</p>`;

  const lastSize = lastBackup ? (lastBackup.size_bytes ?? lastBackup.bytes ?? 0) : 0;
  const lastHashPart = lastBackup?.sha256 ? `, sha256 <code>${escHtml(String(lastBackup.sha256).slice(0, 16))}…</code>` : '';

  return `
    <section class="settings-card">
      <h3>Database &amp; Storage</h3>
      <div class="settings-stat-grid">
        <div class="settings-stat"><span class="settings-stat-val">${Number(dbStats.messages || 0)}</span><span class="mono-meta">Messages</span></div>
        <div class="settings-stat"><span class="settings-stat-val">${Number(dbStats.workspaces || 1)}</span><span class="mono-meta">Sessions</span></div>
        <div class="settings-stat"><span class="settings-stat-val">${Number(dbStats.channels || 0)}</span><span class="mono-meta">Channels</span></div>
        <div class="settings-stat"><span class="settings-stat-val">${Number(dbStats.active_claims || 0)}</span><span class="mono-meta">Active Scopes</span></div>
        <div class="settings-stat"><span class="settings-stat-val">${Number(dbStats.findings || 0)}</span><span class="mono-meta">Ledger Entries</span></div>
        <div class="settings-stat"><span class="settings-stat-val">${escHtml(formatBytes(dbStats.db_bytes))}</span><span class="mono-meta">SQLite Size</span></div>
      </div>
      <p class="mono-meta">FTS5 search: ${dbStats.fts ? 'active' : 'fallback'} · Free disk: ${escHtml(diskFree)} · Server: v${escHtml(effective.version || '')} (${escHtml(effective.uiHash || '')})</p>
    </section>
    <section class="settings-card">
      <div class="settings-card-head">
        <div>
          <h3>Workspace Snapshots</h3>
          <p class="mono-meta">Creates an atomic SQLite <code>VACUUM INTO</code> snapshot with <code>PRAGMA integrity_check</code> verification (excludes <code>secret.token</code>).</p>
        </div>
        <button type="button" class="btn-primary btn-xs" data-settings-create-backup="1">Create Snapshot</button>
      </div>
      ${lastBackup ? `<p class="test-result ok">Verified snapshot saved: <code>${escHtml(lastBackup.name)}</code> (${escHtml(formatBytes(lastSize))}${lastHashPart})</p>` : ''}
      ${backupRows}
    </section>
    <section class="settings-card">
      <h3>Export Current Session</h3>
      <div class="settings-action-row">
        <button type="button" class="btn-secondary btn-xs" data-settings-export="md">Export Markdown (.md)</button>
        <button type="button" class="btn-secondary btn-xs" data-settings-export="json">Export JSON (.json)</button>
      </div>
    </section>
  `;
}
