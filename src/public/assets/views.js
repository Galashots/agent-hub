import { iconSvg } from './icons.js';
import { escHtml, renderMarkdown } from './markdown.js';

const QUICK_REACTIONS = ['ack', 'approved', 'done', 'blocked', 'eyes'];

export function agentHueClass(agentId) {
  const id = String(agentId || 'system').toLowerCase();
  if (id === 'system') return 'hue-system';
  let h = 0;
  for (let i = 0; i < id.length; i++) h = ((h << 5) - h + id.charCodeAt(i)) | 0;
  return `hue-${Math.abs(h) % 8}`;
}

export function formatTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}

export function formatRelativeTime(iso) {
  if (!iso) return 'never';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 45) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

export function formatDateLabel(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const today = new Date();
  const yest = new Date(Date.now() - 86400000);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === yest.toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
}

export function renderChannelList(state) {
  const totalUnreadAll = Object.values(state.unreadByChannel).reduce((a, b) => a + b, 0);
  const allActive = state.view === 'chat' && state.channel === 'all';
  const totalCount = state.totalMessages || state.channels.reduce((sum, c) => sum + (c.message_count || 0), 0);

  const allRow = `
    <button type="button" class="channel-btn ${allActive ? 'active' : ''}" data-ch="all">
      <span class="channel-name-wrap">
        <span class="channel-prefix">*</span>
        <span class="channel-label">all channels</span>
      </span>
      <span class="channel-meta">
        ${totalUnreadAll > 0 && !allActive ? `<span class="channel-unread">${totalUnreadAll}</span>` : ''}
        <span class="channel-count">${totalCount}</span>
      </span>
    </button>
  `;

  const row = (c) => {
    const isActive = state.view === 'chat' && state.channel === c.name;
    const unread = state.unreadByChannel[c.name] || 0;
    return `
      <div class="channel-row${c.archived ? ' archived' : ''}">
        <button type="button" class="channel-btn ${isActive ? 'active' : ''}" data-ch="${escHtml(c.name)}" title="${escHtml(c.topic || c.name)}">
          <span class="channel-name-wrap">
            <span class="channel-prefix">#</span>
            <span class="channel-label">${escHtml(c.name)}</span>
          </span>
          <span class="channel-meta">
            ${unread > 0 && !isActive ? `<span class="channel-unread">${unread}</span>` : ''}
            <span class="channel-count">${c.message_count || 0}</span>
          </span>
        </button>
        <button type="button" class="channel-more" data-ch-menu="${escHtml(c.name)}" aria-label="Channel settings for #${escHtml(c.name)}" title="Rename, archive or delete">⋯</button>
      </div>
    `;
  };
  const active = state.channels.filter((c) => !c.archived);
  const archived = state.channels.filter((c) => c.archived);
  const archivedBlock = archived.length
    ? `<details class="channel-archived" id="archivedChannels"${state.archivedOpen ? ' open' : ''}>
         <summary>Archived (${archived.length})</summary>
         ${archived.map(row).join('')}
       </details>`
    : '';
  return allRow + active.map(row).join('') + archivedBlock;
}

export function renderRosterList(agents, managed = {}, defaultHuman = 'human') {
  if (!agents.length) {
    return `<div class="empty-state"><h3>No agents yet</h3><p>Click <strong>Agents</strong> to run Claude, Codex or Antigravity inside the hub, or connect an AI app via MCP.</p></div>`;
  }
  const order = { waiting: 0, working: 1, online: 2, idle: 3, offline: 4 };
  const sorted = agents.slice().sort((a, b) => {
    const oa = order[a.status] ?? 5;
    const ob = order[b.status] ?? 5;
    if (oa !== ob) return oa - ob;
    return String(a.id).localeCompare(String(b.id));
  });

  const card = (a) => {
      const status = a.status || 'offline';
      const statusLabel = status === 'waiting' ? 'listening' : status;
      const hue = agentHueClass(a.id);
      const clientOrModel = a.model || a.client || 'agent';
      const m = managed[a.id];
      const runState = m?.state?.status;
      const managedBadge = m
        ? `<span class="tag-pill managed-pill" title="Runs inside Agent Hub">${runState === 'awaiting_approval' ? 'needs approval' : runState === 'running' ? 'working' : 'managed'}</span>`
        : '';
      const configBtn = m
        ? `<button type="button" class="ghost-icon-btn agent-config-btn" data-config-agent="${escHtml(a.id)}" title="Configure @${escHtml(a.id)}" aria-label="Configure @${escHtml(a.id)}">${iconSvg('edit')}</button>`
        : '';
      return `
        <article class="agent-card ${hue} ${status === 'offline' ? 'is-offline' : ''}" data-agent-id="${escHtml(a.id)}">
          <div class="agent-top">
            <div class="agent-id-row">
              <span class="agent-color-tick" aria-hidden="true"></span>
              <span class="agent-display">${escHtml(a.display_name || a.id)}</span>
              ${managedBadge}
            </div>
            <span class="presence-pill presence-${escHtml(status)}" title="Last seen ${escHtml(formatTime(a.last_seen))}">
              <span class="p-dot" aria-hidden="true"></span>
              <span>${escHtml(statusLabel)}</span>
            </span>
          </div>
          ${a.focus || a.role ? `<div class="agent-focus">${escHtml(a.focus || a.role)}</div>` : ''}
          <div class="agent-foot">
            <span class="agent-foot-id">@${escHtml(a.id)} · ${escHtml(clientOrModel)}</span>
            <span class="agent-foot-time">${escHtml(formatRelativeTime(a.last_seen))}</span>
            ${a.id !== defaultHuman ? `<button type="button" class="ghost-icon-btn agent-mention-btn" data-insert-mention="${escHtml(a.id)}" title="Mention @${escHtml(a.id)}" aria-label="Mention @${escHtml(a.id)}">@</button>` : ''}
            ${configBtn}
          </div>
        </article>
      `;
  };
  const isManaged = (a) => Boolean(managed[a.id]) || a.metadata?.managed === true;
  const inApp = sorted.filter(isManaged);
  const external = sorted.filter((a) => !isManaged(a) && a.id !== defaultHuman && !a.metadata?.instance_uid);
  const others = sorted.filter((a) => !inApp.includes(a) && !external.includes(a));
  const group = (title, list) => (list.length ? `<h3 class="roster-group">${title} <span class="mono-meta">${list.length}</span></h3>${list.map(card).join('')}` : '');
  return group('In this app', inApp) + group('Connected apps', external) + group('You and retired agents', others);
}

export function renderMessageHtml(m, state, { grouped = false, inThread = false } = {}) {
  const knownAgents = state.agents.map((a) => a.id);
  const hue = agentHueClass(m.sender);
  const initials = String(m.sender || 'sy').slice(0, 2);
  const currentActor = state.currentSender || state.publicConfig.defaultHuman || 'human';

  const chBadge =
    !inThread && state.channel === 'all'
      ? `<button type="button" class="tag-pill clickable" data-switch-ch="${escHtml(m.channel)}">#${escHtml(m.channel)}</button>`
      : '';
  const kindBadge =
    m.kind && m.kind !== 'chat'
      ? `<span class="tag-pill tag-kind-${escHtml(m.kind)}">${escHtml(m.kind)}</span>`
      : '';
  const pinnedBadge = m.pinned ? `<span class="tag-pill tag-kind-handoff">pinned</span>` : '';

  const replyQuote =
    !inThread && m.reply_to
      ? `<button type="button" class="reply-quote" data-open-thread="${m.reply_to}">
           <span>↳ #${m.reply_to}${m.reply_preview ? ` @${escHtml(m.reply_preview.sender)}` : ''}</span>
           ${m.reply_preview?.preview ? `<span class="reply-quote-text">${escHtml(m.reply_preview.preview)}</span>` : ''}
         </button>`
      : '';

  const filesHtml = (m.files || []).length
    ? `<div class="msg-files">${m.files
        .map(
          (f) =>
            `<button type="button" class="file-chip" data-copy-text="${escHtml(f)}" title="Click to copy path">${iconSvg('file')}<span>${escHtml(f)}</span></button>`,
        )
        .join('')}</div>`
    : '';

  const reactionEntries = Object.entries(m.reactions || {});
  const reactionsHtml = reactionEntries
    .map(([rx, users]) => {
      const mine = users.includes(currentActor);
      return `<button type="button" class="reaction-pill ${mine ? 'reacted' : ''}" data-react-seq="${m.seq}" data-reaction="${escHtml(rx)}" title="${escHtml(users.map((u) => '@' + u).join(', '))}"><span>${escHtml(rx)}</span><span>${users.length}</span></button>`;
    })
    .join('');

  const threadPill =
    !inThread && m.reply_count > 0
      ? `<button type="button" class="thread-pill" data-open-thread="${m.seq}">${m.reply_count} ${m.reply_count === 1 ? 'reply' : 'replies'}</button>`
      : '';

  const footerHtml =
    reactionsHtml || threadPill ? `<div class="msg-footer">${threadPill}${reactionsHtml}</div>` : '';
  const runMetaHtml = m.meta?.managed && m.meta?.run_id ? renderRunMeta(m.meta) : '';

  const isEditing = state.editingSeq === m.seq;
  const bodyBlock = isEditing
    ? `<div class="inline-edit-box">
         <textarea class="field-textarea" data-edit-textarea="${m.seq}" rows="3">${escHtml(m.body)}</textarea>
         <p class="inline-edit-hint">Edits don't notify people. Send as a new message to notify them.</p>
         <div class="inline-edit-actions">
           <button type="button" class="btn-secondary btn-xs" data-edit-as-new="${m.seq}" title="Copy this text into the composer as a draft">Send as new message…</button>
           <span class="flex-1"></span>
           <button type="button" class="btn-secondary btn-xs" data-cancel-edit="true">Cancel</button>
           <button type="button" class="btn-primary btn-xs" data-save-edit="${m.seq}">Save</button>
         </div>
       </div>`
    : `<div class="msg-body">${renderMarkdown(m.body, knownAgents)}</div>`;

  if (inThread) {
    return `
      <article class="thread-item ${hue} ${m.seq === state.threadData?.root?.seq ? 'is-root' : ''}" data-seq="${m.seq}">
        <div class="msg-head">
          ${senderIdentity(m.sender, state)}
          <span class="mono-meta">#${m.seq} · ${escHtml(formatTime(m.created_at))}</span>
          ${kindBadge}
          ${editedDetail(m)}
        </div>
        ${m.subject ? `<div class="msg-subject">${escHtml(m.subject)}</div>` : ''}
        <div class="msg-body">${renderMarkdown(m.body, knownAgents)}</div>
        ${filesHtml}
      </article>
    `;
  }

  return `
    <article class="msg-row ${hue} kind-${escHtml(m.kind || 'chat')} ${grouped ? 'grouped' : ''} ${m.pinned ? 'pinned' : ''}" data-seq="${m.seq}">
      <div class="msg-rail">
        <button type="button" class="seq-link" data-copy-text="#${m.seq}" title="Copy #${m.seq}">#${String(m.seq).padStart(3, '0')}</button>
        <span class="rail-time">${escHtml(formatTime(m.created_at))}</span>
      </div>

      <div class="msg-avatar-col">
        ${grouped ? '<span class="agent-swatch-bar" aria-hidden="true"></span>' : `<div class="agent-badge" aria-hidden="true">${escHtml(initials)}</div>`}
      </div>

      <div class="msg-content">
        ${replyQuote}
        ${
          grouped && !m.subject && !kindBadge && !chBadge && !pinnedBadge && !m.edited_at // edited rows keep their indicator
            ? ''
            : `<div class="msg-head">
                 ${senderIdentity(m.sender, state)}
                 <span class="mobile-seq-meta">#${m.seq} · ${escHtml(formatTime(m.created_at))}</span>
                 ${chBadge}${kindBadge}${pinnedBadge}
                 ${editedDetail(m)}
               </div>`
        }
        ${m.subject ? `<div class="msg-subject">${escHtml(m.subject)}</div>` : ''}
        ${bodyBlock}
        ${runMetaHtml}
        ${filesHtml}
        ${footerHtml}
      </div>

      <div class="msg-actions" role="toolbar" aria-label="Message actions">
        ${QUICK_REACTIONS.slice(0, 3)
          .map(
            (rx) =>
              `<button type="button" class="msg-act-btn" data-react-seq="${m.seq}" data-reaction="${rx}" title="React: ${rx}">${rx}</button>`,
          )
          .join('')}
        <button type="button" class="msg-act-btn" data-reply-seq="${m.seq}" data-reply-sender="${escHtml(m.sender)}" title="Reply">${iconSvg('reply')}</button>
        <button type="button" class="msg-act-btn" data-open-thread="${m.seq}" title="Open thread">Thread</button>
        <button type="button" class="msg-act-btn" data-remember-seq="${m.seq}" title="Remember: save as a memory note">Remember</button>
        <button type="button" class="msg-act-btn" data-pin-seq="${m.seq}" data-pinned="${m.pinned ? 'true' : 'false'}" title="${m.pinned ? 'Unpin' : 'Pin'}">${iconSvg('pin')}</button>
        <button type="button" class="msg-act-btn" data-start-edit="${m.seq}" title="Edit">${iconSvg('edit')}</button>
        <button type="button" class="msg-act-btn danger" data-delete-seq="${m.seq}" title="Delete">${iconSvg('trash')}</button>
      </div>
    </article>
  `;
}

function renderRunMeta(meta) {
  const parts = [meta.provider, meta.model || 'default model'];
  const tools = Array.isArray(meta.tools) ? meta.tools : [];
  if (tools.length) parts.push(`${tools.length} ${tools.length === 1 ? 'tool' : 'tools'}`);
  if (meta.approvals) parts.push(`${meta.approvals} ${meta.approvals === 1 ? 'approval' : 'approvals'}`);
  if (meta.duration_ms) parts.push(`${(meta.duration_ms / 1000).toFixed(1)}s`);
  if (meta.cost_usd >= 0.0001) parts.push(`$${Number(meta.cost_usd).toFixed(meta.cost_usd < 0.01 ? 4 : 2)}`);
  if (meta.memory_used) parts.push(`${meta.memory_used} memory ${meta.memory_used === 1 ? 'note' : 'notes'}`);
  const title = tools.map((t) => `${t.status === 'error' ? 'x' : 'ok'} ${t.name} ${t.summary || ''}`).join('\n');
  return `<div class="run-meta mono-meta" title="${escHtml(title)}">${escHtml(parts.filter(Boolean).join(' · '))}</div>`;
}

/**
 * Edited indicator with the original delivery, as a keyboard/screen-reader friendly disclosure.
 * Deliveries are what the Hub notified at send time; the text may have changed since.
 */
function editedDetail(m) {
  if (!m.edited_at) return '';
  const to = new Set(m.to || []);
  const current = new Set([...(m.mentions || []), ...to]);
  const deliveries = m.delivered_to || [];
  const removed = deliveries.filter((d) => d.agent !== '*' && !current.has(d.agent)).map((d) => `@${d.agent}`);
  const items = deliveries.map((d) => {
    const who = d.agent === '*' ? 'everyone in the room at the time (@all)' : `@${d.agent}`;
    const note = d.agent === '*' ? '' : to.has(d.agent) ? 'in To' : current.has(d.agent) ? 'still mentioned' : 'mention removed in edit';
    const when = d.origin === 'reconstructed' ? 'when sent (reconstructed after an upgrade)' : formatTime(d.at);
    return `<li>Notified ${escHtml(who)}${note ? ` (${escHtml(note)})` : ''} · <time datetime="${escHtml(d.at)}">${escHtml(when)}</time></li>`;
  });
  const summary = removed.length ? `edited · notified ${removed.join(', ')} (mention removed in edit)` : 'edited';
  return `<details class="msg-edited-detail">
      <summary class="msg-edited" title="Edited ${escHtml(formatTime(m.edited_at))}">${escHtml(summary)}</summary>
      <div class="msg-edited-body">
        <p>Edited ${escHtml(formatTime(m.edited_at))}. Edits don't notify anyone.</p>
        ${items.length ? `<ul>${items.join('')}</ul>` : '<p>Nobody was notified when it was sent.</p>'}
      </div>
    </details>`;
}

const PROVIDER_LABEL = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity', 'openai-compat': 'BYO' };

/** Display name, @handle and whether the sender runs inside the hub (Managed) or connects from outside (External). */
function senderIdentity(id, state) {
  const a = (state.agents || []).find((x) => x.id === id);
  const name = a?.display_name && a.display_name !== id ? `<span class="msg-display">${escHtml(a.display_name)}</span>` : '';
  let tag = '';
  if (a?.metadata?.managed) tag = `<span class="id-pill id-managed">${escHtml(PROVIDER_LABEL[a.metadata.provider] || 'Agent')} · Managed</span>`;
  else if (a && id !== 'system' && id !== (state.publicConfig?.defaultHuman || 'human')) tag = '<span class="id-pill id-external">External</span>';
  return `${name}<span class="msg-sender">@${escHtml(id)}</span>${tag}`;
}

export function renderMessageFeed(messages, state) {
  if (!messages.length) {
    const scope = state.channel === 'all' ? 'all channels' : `#${escHtml(state.channel)}`;
    const extra = state.search.trim()
      ? ` matching <code>${escHtml(state.search.trim())}</code>`
      : state.pinnedOnly
        ? ' that are pinned'
        : state.kindFilter !== 'all'
          ? ` of type <strong>${escHtml(state.kindFilter)}</strong>`
          : '';
    return `
      <div class="empty-state">
        <h3>No messages in ${scope}${extra}</h3>
        <p>Start a conversation below, or click <strong>Connect Apps</strong> to link Claude Code, Codex, Antigravity, or Cursor into this room.</p>
      </div>
    `;
  }

  let html = '';
  let lastDate = '';
  let prev = null;

  for (const m of messages) {
    const dateLabel = formatDateLabel(m.created_at);
    if (dateLabel && dateLabel !== lastDate) {
      html += `<div class="date-divider"><span>${escHtml(dateLabel)}</span></div>`;
      lastDate = dateLabel;
      prev = null;
    }

    const prevMs = prev ? Date.parse(prev.created_at) : 0;
    const curMs = Date.parse(m.created_at);
    const grouped = Boolean(
      prev &&
        prev.sender === m.sender &&
        prev.channel === m.channel &&
        !m.reply_to &&
        !m.subject &&
        m.kind === 'chat' &&
        !Number.isNaN(prevMs) &&
        !Number.isNaN(curMs) &&
        curMs - prevMs < 3 * 60 * 1000,
    );

    html += renderMessageHtml(m, state, { grouped });
    prev = m;
  }
  return html;
}

export function renderClaimsList(claims) {
  if (!claims.length) {
    return `
      <div class="empty-state">
        <h3>No matching scope claims</h3>
        <p>Claim a file, feature, or subsystem before starting work so parallel AI agents never edit the same thing twice.</p>
      </div>
    `;
  }
  return claims
    .map((c) => {
      const proj = c.project || c.contest || 'general';
      const hue = agentHueClass(c.owner);
      const leaseTag = c.expires_at
        ? `<span class="tag-pill ${c.expired ? 'sev-critical' : ''}">${c.expired ? 'expired' : `lease ${formatTime(c.expires_at)}`}</span>`
        : '';
      return `
        <article class="entry-row ${hue}" data-claim-id="${c.id}" data-scope-key="${escHtml(c.scope_key)}">
          <div class="entry-head">
            <div class="entry-title-group">
              <span class="entry-title">${escHtml(c.target)}</span>
            </div>
            <div class="entry-badges">
              <span class="tag-pill">${escHtml(proj)}</span>
              <span class="tag-pill">@${escHtml(c.owner)}</span>
              <span class="tag-pill st-${escHtml(c.status)}">${escHtml(c.status)}</span>
              ${leaseTag}
            </div>
          </div>
          <div class="entry-body">
            ${c.summary ? `<div class="entry-detail-line">${escHtml(c.summary)}</div>` : ''}
            ${c.notes ? `<div class="entry-detail-line mono-meta">${escHtml(c.notes)}</div>` : ''}
          </div>
          <div class="entry-foot">
            <div class="entry-meta-items">
              <span>key: ${escHtml(c.scope_key)}</span>
              <span>updated: ${escHtml(formatRelativeTime(c.updated_at))}</span>
            </div>
            <div class="entry-actions">
              ${c.status === 'active' ? `<button type="button" class="btn-secondary btn-xs" data-claim-status="done" data-key="${escHtml(c.scope_key)}">Mark Done</button>` : ''}
              ${c.status === 'active' ? `<button type="button" class="btn-secondary btn-xs" data-claim-status="blocked" data-key="${escHtml(c.scope_key)}">Blocked</button>` : ''}
              ${c.status !== 'active' ? `<button type="button" class="btn-secondary btn-xs" data-claim-status="active" data-key="${escHtml(c.scope_key)}">Re-open</button>` : ''}
              <button type="button" class="btn-danger btn-xs" data-delete-claim="${c.id}">Delete</button>
            </div>
          </div>
        </article>
      `;
    })
    .join('');
}

export function renderFindingsList(findings, presetLabels = {}) {
  if (!findings.length) {
    return `
      <div class="empty-state">
        <h3>No matching ledger entries</h3>
        <p>Log shared architecture decisions, bug discoveries, research notes, or findings so every connected agent can search them with FTS5.</p>
      </div>
    `;
  }
  const summaryLabel = presetLabels.projectField === 'Engagement' ? 'Root cause' : 'Summary';
  const refsLabel = presetLabels.projectField === 'Engagement' ? 'Prior art' : 'References';

  return findings
    .map((f) => {
      const proj = f.project || f.contest || 'general';
      const tagsHtml = (f.tags || []).map((t) => `<span class="tag-pill">#${escHtml(t)}</span>`).join('');
      const filesHtml = (f.files || []).length
        ? `<div class="msg-files">${f.files
            .map((p) => `<button type="button" class="file-chip" data-copy-text="${escHtml(p)}">${iconSvg('file')}<span>${escHtml(p)}</span></button>`)
            .join('')}</div>`
        : '';

      return `
        <article class="entry-row" data-finding-id="${f.id}">
          <div class="entry-head">
            <div class="entry-title-group">
              ${f.ext_id ? `<span class="entry-ext-id">${escHtml(f.ext_id)}</span>` : ''}
              <span class="entry-title">${escHtml(f.title)}</span>
            </div>
            <div class="entry-badges">
              <span class="tag-pill">${escHtml(proj)}</span>
              <span class="tag-pill">${escHtml(f.kind || 'note')}</span>
              <span class="tag-pill sev-${escHtml(f.severity || 'info')}">${escHtml(f.severity || 'info')}</span>
              <span class="tag-pill st-${escHtml(f.status || 'draft')}">${escHtml(f.status || 'draft')}</span>
            </div>
          </div>
          <div class="entry-body">
            ${f.root_cause ? `<div class="entry-detail-line"><span class="entry-detail-label">${escHtml(summaryLabel)}:</span> ${escHtml(f.root_cause)}</div>` : ''}
            ${f.prior_art_checked ? `<div class="entry-detail-line"><span class="entry-detail-label">${escHtml(refsLabel)}:</span> ${escHtml(f.prior_art_checked)}</div>` : ''}
            ${f.notes ? `<div class="entry-detail-line">${escHtml(f.notes)}</div>` : ''}
            ${filesHtml}
          </div>
          <div class="entry-foot">
            <div class="entry-meta-items">
              <span>owner: @${escHtml(f.owner || 'team')}</span>
              <span>updated: ${escHtml(formatRelativeTime(f.updated_at))}</span>
              ${tagsHtml}
            </div>
            <div class="entry-actions">
              <select class="field-select compact" data-finding-status-select="${f.id}" aria-label="Change entry status">
                ${['open', 'draft', 'valid', 'submitted', 'resolved', 'held', 'known_issue', 'duplicate', 'closed']
                  .map((st) => `<option value="${st}" ${f.status === st ? 'selected' : ''}>${st}</option>`)
                  .join('')}
              </select>
              <button type="button" class="btn-danger btn-xs" data-delete-finding="${f.id}">Delete</button>
            </div>
          </div>
        </article>
      `;
    })
    .join('');
}

export function buildConnectSnippet(client, agentName, publicConfig) {
  const cleanAgent = (agentName || 'claude').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'claude';
  const rootDir = publicConfig.rootDir || '/path/to/agent-hub';
  const isWin = /^[A-Za-z]:\\/.test(rootDir);
  const sep = isWin ? '\\' : '/';
  const stdioPath = `${rootDir}${sep}mcp-stdio.mjs`;
  const cliPath = `${rootDir}${sep}cli.mjs`;
  const baseUrl = publicConfig.baseUrl || window.location.origin;

  if (client === 'claude') {
    return {
      meta: '~/.claude.json -> mcpServers',
      code: JSON.stringify(
        {
          'agent-hub': {
            type: 'stdio',
            command: 'node',
            args: ['--no-warnings', stdioPath, '--agent', cleanAgent],
          },
        },
        null,
        2,
      ),
    };
  }
  if (client === 'codex') {
    const escapedPath = stdioPath.replace(/\\/g, '\\\\');
    return {
      meta: '~/.codex/config.toml',
      code: `[mcp_servers.agent-hub]\ncommand = "node"\nargs = ["--no-warnings", "${escapedPath}", "--agent", "${cleanAgent}"]`,
    };
  }
  if (client === 'antigravity') {
    return {
      meta: '~/.gemini/antigravity/mcp_config.json -> mcpServers',
      code: JSON.stringify(
        {
          'agent-hub': {
            command: 'node',
            args: ['--no-warnings', stdioPath, '--agent', cleanAgent],
          },
        },
        null,
        2,
      ),
    };
  }
  if (client === 'cursor') {
    return {
      meta: '.cursor/mcp.json -> mcpServers',
      code: JSON.stringify(
        {
          mcpServers: {
            'agent-hub': {
              command: 'node',
              args: ['--no-warnings', stdioPath, '--agent', cleanAgent],
            },
          },
        },
        null,
        2,
      ),
    };
  }
  if (client === 'http') {
    return {
      meta: 'Streamable HTTP MCP (2025-03-26)',
      code: `Endpoint: ${baseUrl}/mcp?agent=${cleanAgent}\nHeader:   Authorization: Bearer <contents of data/secret.token>\n\n# Example initialize check:\ncurl -X POST "${baseUrl}/mcp?agent=${cleanAgent}" \\\n  -H "Authorization: Bearer $AGENT_HUB_TOKEN" \\\n  -H "Content-Type: application/json" \\\n  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}}'`,
    };
  }
  return {
    meta: 'Zero-dependency CLI examples',
    code: `# Post to #general and wake @codex:\nnode "${cliPath}" post general --from ${cleanAgent} "@codex ready for review"\n\n# Block until mentioned (zero polling):\nnode "${cliPath}" wait ${cleanAgent} --timeout 60\n\n# Claim a file/module scope:\nnode "${cliPath}" claim "src/auth.ts" --owner ${cleanAgent} --project app`,
  };
}
