// UI-2 Command Board: at-a-glance mission control across all chefs, approvals, scopes, and handoffs.
// Zero new DB tables — composed live from existing agents, runs, approvals, claims, messages, and ledger entries.
import { iconSvg } from './icons.js';
import { escHtml } from './markdown.js';
import { agentBadges, agentHueClass, avatar, formatRelativeTime, formatTime, renderHandoffCard } from './views.js';

const STATUS_RANK = {
  awaiting_approval: 0,
  working: 1,
  running: 1,
  listening: 2,
  waiting: 2,
  online: 3,
  idle: 4,
  disabled: 5,
  offline: 6,
};

function agentStatus(agent, managed, liveRun) {
  if (liveRun) return liveRun.status === 'running' ? 'working' : liveRun.status;
  const raw = managed?.state?.status || agent.status || 'offline';
  if (raw === 'running') return 'working';
  if (raw === 'waiting') return 'listening';
  if (raw === 'idle' && managed?.config?.enabled && !managed.config.noChannels) return 'listening';
  return raw;
}

/**
 * Pure data model builder for the Command Board so sorting/filtering rules stay unit-testable.
 */
export function buildBoardModel({
  agents = [],
  managed = {},
  liveRuns = [],
  approvals = [],
  recovery = [],
  claims = [],
  messages = [],
  findings = [],
  defaultHuman = 'human',
} = {}) {
  const runByAgent = new Map(liveRuns.map((r) => [r.agent, r]));
  const activeClaimCounts = new Map();
  for (const cl of claims) {
    if (cl.status === 'active') {
      activeClaimCounts.set(cl.owner, (activeClaimCounts.get(cl.owner) || 0) + 1);
    }
  }

  const team = agents
    .filter((a) => a.id !== 'system' && a.id !== defaultHuman && !a.metadata?.retired_at)
    .map((a) => {
      const m = managed[a.id] || null;
      const run = runByAgent.get(a.id) || null;
      const status = agentStatus(a, m, run);
      const step = run?.activity?.findLast?.((x) => x.status === 'running') || null;
      const pendingApproval = approvals.find((ap) => ap.agent_id === a.id && ap.status === 'pending') || null;
      return {
        agent: a,
        managed: m,
        run,
        status: pendingApproval ? 'awaiting_approval' : status,
        step,
        pendingApproval,
        claimCount: activeClaimCounts.get(a.id) || 0,
      };
    })
    .sort((a, b) => (STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9) || a.agent.id.localeCompare(b.agent.id));

  const pendingApprovals = approvals
    .filter((a) => a.status === 'pending')
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));

  const humanMentions = messages
    .filter((m) => {
      if (m.deleted_at || m.sender === defaultHuman || m.sender === 'system') return false;
      const targets = new Set([...(m.mentions || []), ...(m.to || [])]);
      if (!targets.has(defaultHuman)) return false;
      const rx = m.reactions || {};
      const ackedByHuman = ['ack', 'done', 'approved'].some((k) => (rx[k] || []).includes(defaultHuman));
      return !ackedByHuman;
    })
    .slice(-8)
    .reverse();

  const activeWork = claims
    .filter((c) => c.status === 'active')
    .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));

  const openHandoffs = messages
    .filter((m) => {
      if (m.deleted_at || m.kind !== 'handoff') return false;
      const rx = m.reactions || {};
      return !(rx.done?.length || rx.approved?.length);
    })
    .slice(-12)
    .reverse();

  const doneClaims = claims
    .filter((c) => c.status === 'done')
    .slice(0, 6)
    .map((c) => ({ kind: 'claim', time: c.updated_at, title: c.target, owner: c.owner, project: c.project || c.contest || 'general', data: c }));

  const decisions = messages
    .filter((m) => !m.deleted_at && m.kind === 'decision')
    .slice(-6)
    .map((m) => ({ kind: 'decision', time: m.created_at, title: m.subject || m.body.slice(0, 90), owner: m.sender, channel: m.channel, seq: m.seq, data: m }));

  const recentLedger = findings
    .slice(0, 6)
    .map((f) => ({ kind: 'ledger', time: f.updated_at || f.created_at, title: f.title, owner: f.owner || 'team', severity: f.severity, status: f.status, data: f }));

  const recentDone = [...doneClaims, ...decisions, ...recentLedger]
    .sort((a, b) => String(b.time || '').localeCompare(String(a.time || '')))
    .slice(0, 12);

  const pinnedMessages = messages.filter((m) => !m.deleted_at && m.pinned).slice(-6).reverse();

  return {
    team,
    pendingApprovals,
    recovery,
    humanMentions,
    activeWork,
    openHandoffs,
    recentDone,
    pinnedMessages,
  };
}

export function renderBoardView(model, { defaultHuman = 'human', runnersEnabled = false, paused = false } = {}) {
  const needsCount = model.pendingApprovals.length + model.recovery.length + model.humanMentions.length;

  const teamTiles = model.team.length
    ? model.team
        .map(({ agent: a, managed: m, run, status, step, pendingApproval, claimCount }) => {
          const c = m?.config;
          const hue = agentHueClass(a.id);
          const statusLabel = status === 'awaiting_approval' ? 'needs approval' : status;
          const sub = c
            ? [c.provider, c.model || 'default', c.effort].filter(Boolean).join(' · ')
            : [a.client, a.model].filter(Boolean).join(' · ') || 'connected agent';
          const activityLine = pendingApproval
            ? `Needs approval: ${pendingApproval.tool_name}`
            : step
              ? `${step.name}${step.summary ? ` — ${step.summary}` : ''}`
              : run?.text
                ? 'Writing a reply…'
                : a.focus || a.role || 'Ready';

          return `<article class="board-agent-tile ${hue} ${status === 'awaiting_approval' ? 'needs-approval' : ''} ${status === 'offline' ? 'is-offline' : ''}" data-board-agent="${escHtml(a.id)}">
            <div class="board-tile-head">
              ${avatar(a, c, status, defaultHuman)}
              <div class="board-tile-id">
                <strong>${escHtml(a.display_name || a.id)}</strong>
                <span class="mono-meta">@${escHtml(a.id)}</span>
              </div>
              <span class="presence-pill presence-${escHtml(status)}"><span class="p-dot" aria-hidden="true"></span><span>${escHtml(statusLabel)}</span></span>
            </div>
            <div class="board-tile-badges">
              ${agentBadges(a, c, defaultHuman)}
              <span class="mono-meta">${escHtml(sub)}</span>
              ${claimCount ? `<span class="tag-pill st-active">${claimCount} ${claimCount === 1 ? 'scope' : 'scopes'}</span>` : ''}
            </div>
            <p class="board-tile-focus">${escHtml(activityLine.slice(0, 120))}</p>
            <div class="board-tile-actions">
              ${pendingApproval
                ? `<button type="button" class="btn-primary btn-xs" data-board-jump-approval="${escHtml(pendingApproval.id)}">${iconSvg('shield')} Review</button>`
                : run
                  ? `<button type="button" class="btn-danger btn-xs" data-kitchen-stop="${escHtml(a.id)}">${iconSvg('stop')} Stop</button>`
                  : `<button type="button" class="btn-secondary btn-xs" data-board-ping="${escHtml(a.id)}">@ Ping</button>`}
              <button type="button" class="btn-secondary btn-xs" data-inspect-agent="${escHtml(a.id)}">${iconSvg('sliders')} Kitchen</button>
            </div>
          </article>`;
        })
        .join('')
    : `<div class="empty-state compact"><h3>No active chefs yet</h3><p>Add a managed agent or connect Claude Code, Codex, or Antigravity over MCP.</p></div>`;

  // Column 1: Needs Kurt
  const needsItems = [
    ...model.pendingApprovals.map((ap) => `<article class="board-card board-card-amber">
      <div class="board-card-head">
        <span class="tag-pill sev-medium">${iconSvg('shield')} Approval</span>
        <span class="mono-meta">@${escHtml(ap.agent_id)}</span>
      </div>
      <div class="board-card-title">${escHtml(ap.tool_name)}${ap.summary ? `: ${escHtml(ap.summary.slice(0, 90))}` : ''}</div>
      <div class="board-card-foot">
        <span class="mono-meta">${escHtml(formatRelativeTime(ap.created_at))}</span>
        <button type="button" class="btn-primary btn-xs" data-board-jump-approval="${escHtml(ap.id)}">Review</button>
      </div>
    </article>`),
    ...model.recovery.map((r) => `<article class="board-card board-card-amber">
      <div class="board-card-head">
        <span class="tag-pill sev-medium">Interrupted</span>
        <span class="mono-meta">@${escHtml(r.agent_id)} · #${escHtml(r.channel)}</span>
      </div>
      <div class="board-card-title">${r.status === 'not_started' ? 'Queued request never started' : 'Run stopped mid-flight on restart'}</div>
      <div class="board-card-foot">
        ${r.trigger_seq ? `<button type="button" class="tag-pill clickable" data-board-jump-msg="${Number(r.trigger_seq)}" data-board-ch="${escHtml(r.channel)}">#${Number(r.trigger_seq)}</button>` : '<span></span>'}
        <button type="button" class="btn-secondary btn-xs" data-board-go-chat="${escHtml(r.channel)}">Open room</button>
      </div>
    </article>`),
    ...model.humanMentions.map((m) => `<article class="board-card ${agentHueClass(m.sender)}">
      <div class="board-card-head">
        <span class="tag-pill">@${escHtml(m.sender)}</span>
        <span class="mono-meta">#${escHtml(m.channel)} · #${Number(m.seq)}</span>
      </div>
      <div class="board-card-title">${escHtml((m.subject || m.body || '').slice(0, 120))}</div>
      <div class="board-card-foot">
        <span class="mono-meta">${escHtml(formatRelativeTime(m.created_at))}</span>
        <div class="board-card-btns">
          <button type="button" class="btn-secondary btn-xs" data-board-ack="${Number(m.seq)}">Ack</button>
          <button type="button" class="btn-secondary btn-xs" data-board-jump-msg="${Number(m.seq)}" data-board-ch="${escHtml(m.channel)}">Jump</button>
        </div>
      </div>
    </article>`),
  ];

  // Column 2: Active Work (Claims)
  const activeItems = model.activeWork.map((cl) => {
    const proj = cl.project || cl.contest || 'general';
    return `<article class="board-card ${agentHueClass(cl.owner)}">
      <div class="board-card-head">
        <span class="tag-pill">@${escHtml(cl.owner)}</span>
        <span class="tag-pill">${escHtml(proj)}</span>
        ${cl.expires_at ? `<span class="mono-meta">${cl.expired ? 'expired' : `until ${formatTime(cl.expires_at)}`}</span>` : ''}
      </div>
      <div class="board-card-title">${escHtml(cl.target)}</div>
      ${cl.summary ? `<p class="board-card-sub">${escHtml(cl.summary.slice(0, 110))}</p>` : ''}
      <div class="board-card-foot">
        <span class="mono-meta">${escHtml(formatRelativeTime(cl.updated_at))}</span>
        <div class="board-card-btns">
          <button type="button" class="btn-secondary btn-xs" data-board-claim-status="done" data-key="${escHtml(cl.scope_key)}">Done</button>
          <button type="button" class="btn-secondary btn-xs" data-board-claim-status="blocked" data-key="${escHtml(cl.scope_key)}">Blocked</button>
        </div>
      </div>
    </article>`;
  });

  // Column 3: Open Handoffs
  const handoffItems = model.openHandoffs.map((m) => {
    const toList = [...new Set([...(m.to || []), ...(m.mentions || [])])].filter(Boolean);
    const route = toList.length ? `@${m.sender} → ${toList.map((t) => '@' + t).join(', ')}` : `@${m.sender}`;
    const cardBar = m.meta?.handoff ? renderHandoffCard(m.meta.handoff) : '';
    return `<article class="board-card board-card-handoff ${agentHueClass(m.sender)}">
      <div class="board-card-head">
        <span class="mono-meta">${escHtml(route)}</span>
        <span class="tag-pill">#${escHtml(m.channel)}</span>
      </div>
      ${cardBar}
      <div class="board-card-title">${escHtml((m.subject || m.body || '').slice(0, 120))}</div>
      <div class="board-card-foot">
        <span class="mono-meta">#${Number(m.seq)} · ${escHtml(formatRelativeTime(m.created_at))}</span>
        <div class="board-card-btns">
          <button type="button" class="btn-secondary btn-xs" data-board-ack="${Number(m.seq)}">Ack</button>
          <button type="button" class="btn-secondary btn-xs" data-board-jump-msg="${Number(m.seq)}" data-board-ch="${escHtml(m.channel)}">Open</button>
        </div>
      </div>
    </article>`;
  });

  // Column 4: Recently Completed
  const doneItems = model.recentDone.map((item) => {
    const badge = item.kind === 'claim' ? 'Scope done' : item.kind === 'decision' ? 'Decision' : `Ledger · ${item.severity || 'info'}`;
    const jump = item.seq
      ? `<button type="button" class="btn-secondary btn-xs" data-board-jump-msg="${Number(item.seq)}" data-board-ch="${escHtml(item.channel)}">#${Number(item.seq)}</button>`
      : '';
    return `<article class="board-card ${agentHueClass(item.owner)}">
      <div class="board-card-head">
        <span class="tag-pill st-active">${escHtml(badge)}</span>
        <span class="mono-meta">@${escHtml(item.owner)}</span>
      </div>
      <div class="board-card-title">${escHtml(String(item.title || '').slice(0, 120))}</div>
      <div class="board-card-foot">
        <span class="mono-meta">${escHtml(formatRelativeTime(item.time))}</span>
        ${jump}
      </div>
    </article>`;
  });

  const pinnedHtml = model.pinnedMessages.length
    ? model.pinnedMessages
        .map((m) => `<button type="button" class="board-pin-chip" data-board-jump-msg="${Number(m.seq)}" data-board-ch="${escHtml(m.channel)}">
          ${iconSvg('pin')} <strong>#${Number(m.seq)}</strong> <span>${escHtml((m.subject || m.body || '').slice(0, 72))}</span>
        </button>`)
        .join('')
    : '<span class="mono-meta">No pinned decisions yet. Pin key messages in any room to anchor them here.</span>';

  return `
    <div class="board-toolbar">
      <div class="board-toolbar-copy">
        ${paused ? '<span class="tag-pill sev-medium">Chefs paused</span> ' : ''}<span class="mono-meta">${model.team.length} chefs · ${model.activeWork.length} active scopes · ${needsCount} needing attention</span>
      </div>
      <div class="board-toolbar-actions">
        ${runnersEnabled ? (paused
          ? `<button type="button" class="btn-primary btn-xs" data-board-resume="1">${iconSvg('zap')} Resume all</button>`
          : `<button type="button" class="btn-danger btn-xs" data-board-pause="1" title="Pause all managed chefs (keeps queues intact)">${iconSvg('stop')} Pause all</button>`) : ''}
        ${runnersEnabled ? `<button type="button" class="btn-primary btn-xs" data-open-agents="1">${iconSvg('plus')} Add Chef</button>` : ''}
        <button type="button" class="btn-secondary btn-xs" data-board-action="claim">${iconSvg('lock')} Claim Scope</button>
        <button type="button" class="btn-secondary btn-xs" data-board-action="memory">Memory</button>
        <button type="button" class="btn-secondary btn-xs" data-board-action="refresh">${iconSvg('refresh')} Refresh</button>
      </div>
    </div>

    <section class="board-section" aria-label="Team pulse">
      <div class="board-section-head">
        <h3>Kitchen Floor</h3>
        <span class="mono-meta">Click Kitchen on any chef to inspect its native harness &amp; turns</span>
      </div>
      <div class="board-team-grid">${teamTiles}</div>
    </section>

    <section class="board-columns" aria-label="Coordination board">
      <div class="board-col">
        <div class="board-col-head"><h4>Needs You</h4><span class="nav-badge ${needsCount ? '' : 'hidden'}">${needsCount}</span></div>
        <div class="board-col-body">${needsItems.length ? needsItems.join('') : '<p class="board-col-empty">All clear — nothing waiting on you.</p>'}</div>
      </div>
      <div class="board-col">
        <div class="board-col-head"><h4>Active Work</h4><span class="mono-meta">${activeItems.length}</span></div>
        <div class="board-col-body">${activeItems.length ? activeItems.join('') : '<p class="board-col-empty">No active scope claims.</p>'}</div>
      </div>
      <div class="board-col">
        <div class="board-col-head"><h4>Open Handoffs</h4><span class="mono-meta">${handoffItems.length}</span></div>
        <div class="board-col-body">${handoffItems.length ? handoffItems.join('') : '<p class="board-col-empty">No open handoffs.</p>'}</div>
      </div>
      <div class="board-col">
        <div class="board-col-head"><h4>Recently Completed</h4><span class="mono-meta">${doneItems.length}</span></div>
        <div class="board-col-body">${doneItems.length ? doneItems.join('') : '<p class="board-col-empty">Completed scopes and decisions appear here.</p>'}</div>
      </div>
    </section>

    <section class="board-pins" aria-label="Pinned decisions">
      <span class="board-pins-label">Pinned</span>
      <div class="board-pins-list">${pinnedHtml}</div>
    </section>
  `;
}
