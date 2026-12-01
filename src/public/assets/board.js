// UI-2 Command Board: at-a-glance mission control across all chefs, approvals, scopes, and handoffs.
// Zero new DB tables — composed live from existing agents, runs, approvals, claims, messages, and ledger entries.
import { iconSvg } from './icons.js';
import { escHtml } from './markdown.js';
import { agentBadges, agentHueClass, avatar, formatRelativeTime, formatTime, renderHandoffCard } from './views.js';

const STATUS_RANK = {
  awaiting_approval: 0,
  budget_paused: 1,
  working: 2,
  running: 2,
  listening: 3,
  waiting: 3,
  online: 4,
  idle: 5,
  disabled: 6,
  offline: 7,
};

function agentStatus(agent, managed, liveRun) {
  if (liveRun) return liveRun.status === 'running' ? 'working' : liveRun.status;
  if (managed?.state?.budget_paused || managed?.state?.status === 'budget_paused') return 'budget_paused';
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

function fmtUsdVal(v) {
  const n = Number(v || 0);
  if (!(n >= 0.0001)) return '$0.00';
  return `$${n.toFixed(n < 0.01 ? 4 : 2)}`;
}

function fmtTokCompact(n) {
  const v = Number(n || 0);
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}k`;
  return String(Math.round(v));
}

/**
 * Render the Cost & Usage Dashboard panel for Command Board (strict CSP: uses native <progress>, zero inline styles).
 */
export function renderUsagePanel(usage, { paused = false } = {}) {
  if (!usage || !usage.totals) return '';
  const t = usage.totals;
  const days = Number(usage.days || 7);
  const agents = (usage.by_agent || []).filter((a) => a.daily_budget_usd != null || a.spent_usd > 0 || a.runs > 0);
  const hasActivity = Number(t.runs || 0) > 0 || Number(t.spent_usd || 0) > 0 || agents.length > 0;
  const maxSpend = Math.max(0.0001, ...agents.map((a) => Number(a.spent_usd || 0)));

  const agentRows = agents.length
    ? agents
        .slice(0, 8)
        .map((a) => {
          const cap = a.daily_budget_usd != null ? Number(a.daily_budget_usd) : null;
          const pct = cap != null && cap > 0 ? Math.min(100, Math.round((Number(a.today_usd || 0) / cap) * 100)) : Math.min(100, Math.round((Number(a.spent_usd || 0) / maxSpend) * 100));
          const meterCls = a.exceeded ? 'is-exceeded' : cap != null && pct >= 80 ? 'is-warn' : '';
          const totalTok = Number(a.input_tokens || 0) + Number(a.output_tokens || 0);
          const capText = cap != null ? `${fmtUsdVal(a.today_usd)} / $${cap.toFixed(2)} daily cap` : `${fmtUsdVal(a.spent_usd)} (${days}d)`;
          return `<div class="usage-agent-row">
            <div class="usage-agent-head">
              <button type="button" class="usage-agent-name" data-inspect-agent="${escHtml(a.agent_id)}">@${escHtml(a.agent_id)}</button>
              ${a.exceeded ? '<span class="tag-pill sev-high">Cap hit</span>' : ''}
              <span class="mono-meta">${escHtml(capText)}</span>
            </div>
            <progress class="usage-meter ${meterCls}" value="${pct}" max="100" aria-label="Spend for @${escHtml(a.agent_id)}"></progress>
            <div class="usage-agent-meta mono-meta">${a.runs} ${a.runs === 1 ? 'run' : 'runs'}${totalTok > 0 ? ` · ${fmtTokCompact(totalTok)} tokens` : ''}</div>
          </div>`;
        })
        .join('')
    : '<p class="mono-meta">No managed agent spend recorded in this window yet.</p>';

  const dayPills = (usage.daily || [])
    .map((d) => {
      const active = d.runs > 0 || d.spent_usd > 0;
      return `<div class="usage-day-pill${active ? ' has-activity' : ''}">
        <span class="usage-day-date">${escHtml(String(d.date || '').slice(5))}</span>
        <strong class="usage-day-val">${escHtml(fmtUsdVal(d.spent_usd))}</strong>
        <span class="mono-meta">${d.runs}r</span>
      </div>`;
    })
    .join('');

  if (!hasActivity) {
    return `<details class="board-disclosure board-usage-collapsed" aria-label="Cost and usage dashboard">
      <summary class="board-disclosure-head">
        <span class="board-disclosure-title">Cost &amp; Usage (${days}d)</span>
        <span class="mono-meta">${paused ? 'Paused · ' : ''}${escHtml(fmtUsdVal(t.spent_usd))} · ${Number(t.runs || 0)} runs</span>
      </summary>
      <div class="board-disclosure-body">
        <div class="usage-kpis">
          <div class="usage-kpi"><span class="mono-meta">Today</span><strong>${escHtml(fmtUsdVal(t.today_usd))}</strong><span class="mono-meta">${t.today_runs} runs</span></div>
          <div class="usage-kpi"><span class="mono-meta">Last ${days} days</span><strong>${escHtml(fmtUsdVal(t.spent_usd))}</strong><span class="mono-meta">${t.runs} runs</span></div>
          <div class="usage-kpi"><span class="mono-meta">Tokens (${days}d)</span><strong>${escHtml(fmtTokCompact(Number(t.input_tokens || 0) + Number(t.output_tokens || 0)))}</strong><span class="mono-meta">${escHtml(fmtTokCompact(t.input_tokens || 0))} in · ${escHtml(fmtTokCompact(t.output_tokens || 0))} out</span></div>
        </div>
        <div class="usage-agents">${agentRows}</div>
      </div>
    </details>`;
  }

  return `<section class="board-section board-usage" aria-label="Cost and usage dashboard">
    <div class="board-section-head">
      <h3>Cost &amp; Usage (${days}d)</h3>
      <span class="mono-meta">${paused ? 'Chefs paused · ' : ''}Today ${escHtml(fmtUsdVal(t.today_usd))} (${t.today_runs} runs)</span>
    </div>
    <div class="usage-kpis">
      <div class="usage-kpi"><span class="mono-meta">Today</span><strong>${escHtml(fmtUsdVal(t.today_usd))}</strong><span class="mono-meta">${t.today_runs} runs</span></div>
      <div class="usage-kpi"><span class="mono-meta">Last ${days} days</span><strong>${escHtml(fmtUsdVal(t.spent_usd))}</strong><span class="mono-meta">${t.runs} runs</span></div>
      <div class="usage-kpi"><span class="mono-meta">Tokens (${days}d)</span><strong>${escHtml(fmtTokCompact(Number(t.input_tokens || 0) + Number(t.output_tokens || 0)))}</strong><span class="mono-meta">${escHtml(fmtTokCompact(t.input_tokens || 0))} in · ${escHtml(fmtTokCompact(t.output_tokens || 0))} out</span></div>
    </div>
    <div class="usage-agents">${agentRows}</div>
    ${dayPills ? `<div class="usage-days">${dayPills}</div>` : ''}
  </section>`;
}

/** Render low-disk health warnings from GET /api/runner/system (hidden when every volume is healthy). */
export function renderDiskAlert(system) {
  const warnings = Array.isArray(system?.warnings) ? system.warnings : [];
  if (!warnings.length) return '';
  const critical = system.status === 'critical' || warnings.some((w) => w.level === 'critical');
  const items = warnings
    .map((w) => `<li>${escHtml(w.message || '')}</li>`)
    .join('');
  return `<section class="board-disk-alert ${critical ? 'is-critical' : 'is-warn'}" role="status" aria-label="Disk space warning">
    <div class="board-disk-head">${iconSvg('alert')} <strong>${critical ? 'Critical disk space' : 'Low disk space warning'}</strong></div>
    <ul>${items}</ul>
  </section>`;
}

/** Render the supervised background jobs & watchers panel for Command Board (APP-PLAN §11 #7, strict CSP). */
export function renderJobsPanel(jobs = [], { showForm = false, selectedJobId = null, selectedJobLogs = null } = {}) {
  const list = Array.isArray(jobs) ? jobs : [];
  const runningCount = list.filter((j) => j.status === 'running' || j.status === 'scheduled').length;

  const formHtml = showForm
    ? `<form id="boardJobForm" class="board-job-form">
        <div class="board-job-grid">
          <input name="name" class="field-input compact" type="text" required maxlength="80" placeholder="Job name (e.g. Test Watcher)" />
          <input name="command" class="field-input compact mono-input" type="text" required maxlength="260" placeholder="Command (e.g. node, npm)" />
          <input name="args" class="field-input compact mono-input" type="text" maxlength="500" placeholder="Args (space-separated, optional)" />
          <input name="cwd" class="field-input compact mono-input" type="text" maxlength="500" placeholder="Working folder (defaults to Hub folder)" />
          <select name="restart_policy" class="field-select compact" aria-label="Restart policy">
            <option value="on-failure">Restart on failure</option>
            <option value="always">Always restart</option>
            <option value="never">Never restart</option>
          </select>
          <input name="interval_sec" class="field-input compact mono-input" type="number" min="0" max="86400" value="0" placeholder="Interval sec (0 = daemon)" title="0 for continuous daemon, or seconds between runs" />
        </div>
        <div class="board-job-form-foot">
          <label class="check-row"><input name="auto_start" type="checkbox" /><span>Auto-start on Hub boot</span></label>
          <label class="check-row"><input name="start" type="checkbox" checked /><span>Start immediately</span></label>
          <span class="flex-1"></span>
          <button type="button" class="btn-secondary btn-xs" data-board-toggle-job-form="0">Cancel</button>
          <button type="submit" class="btn-primary btn-xs">Create Job</button>
        </div>
      </form>`
    : '';

  const rowsHtml = list.length
    ? list
        .map((j) => {
          const isRunning = j.status === 'running';
          const isScheduled = j.status === 'scheduled';
          const active = isRunning || isScheduled;
          const cmdText = [j.command, ...(j.args || [])].join(' ');
          const metaParts = [
            j.interval_sec > 0 ? `every ${j.interval_sec}s` : `policy: ${j.restart_policy}`,
            j.pid ? `pid ${j.pid}` : '',
            j.last_exit_code != null ? `exit ${j.last_exit_code}` : '',
            j.restart_count > 0 ? `${j.restart_count} ${j.interval_sec > 0 ? 'runs' : 'restarts'}` : '',
            j.auto_start ? 'auto-start' : '',
          ].filter(Boolean);
          const statusCls = isRunning
            ? 'st-active'
            : isScheduled
              ? 'sev-info'
              : j.status === 'failed' || j.status === 'crashed'
                ? 'sev-high'
                : j.status === 'interrupted'
                  ? 'sev-medium'
                  : '';
          const logsOpen = selectedJobId === j.id;
          const logsBlock = logsOpen
            ? `<div class="job-logs-box">
                ${selectedJobLogs && selectedJobLogs.length
                  ? `<pre class="job-logs-pre">${selectedJobLogs
                      .map((l) => `<span class="job-log-line is-${escHtml(l.stream || 'stdout')}">${escHtml(`[${formatTime(l.at)}] ${l.text}`)}</span>`)
                      .join('\n')}</pre>`
                  : '<p class="mono-meta">No output captured yet.</p>'}
              </div>`
            : '';
          return `<article class="board-job-row" data-job-id="${escHtml(j.id)}">
            <div class="board-job-main">
              <div class="board-job-head">
                <strong>${escHtml(j.name)}</strong>
                <span class="tag-pill ${statusCls}">${escHtml(j.status)}</span>
                <span class="mono-meta">${escHtml(metaParts.join(' · '))}</span>
              </div>
              <code class="board-job-cmd">${escHtml(cmdText.slice(0, 180))}</code>
              ${logsBlock}
            </div>
            <div class="board-job-actions">
              ${active
                ? `<button type="button" class="btn-danger btn-xs" data-job-action="stop" data-job-id="${escHtml(j.id)}">Stop</button>
                   <button type="button" class="btn-secondary btn-xs" data-job-action="restart" data-job-id="${escHtml(j.id)}">Restart</button>`
                : `<button type="button" class="btn-primary btn-xs" data-job-action="start" data-job-id="${escHtml(j.id)}">Start</button>`}
              <button type="button" class="btn-secondary btn-xs" data-job-logs="${escHtml(j.id)}">${logsOpen ? 'Hide logs' : 'Logs'}</button>
              <button type="button" class="btn-secondary btn-xs" data-job-action="delete" data-job-id="${escHtml(j.id)}">Delete</button>
            </div>
          </article>`;
        })
        .join('')
    : '<p class="mono-meta">No supervised background jobs configured yet. Add watchers, test runners, or periodic scripts managed directly by Agent Hub.</p>';

  if (!list.length && !showForm) {
    return `<section class="board-section board-jobs-compact" aria-label="Supervised background jobs">
      <span class="board-disclosure-title">Background Jobs</span>
      <span class="mono-meta">0 active</span>
      <button type="button" class="btn-secondary btn-xs" data-board-toggle-job-form="1">+ New Job</button>
    </section>`;
  }

  return `<section class="board-section board-jobs" aria-label="Supervised background jobs">
    <div class="board-section-head">
      <h3>Background Jobs &amp; Watchers</h3>
      <div class="board-jobs-head-right">
        <span class="mono-meta">${runningCount} active · ${list.length} total</span>
        <button type="button" class="btn-secondary btn-xs" data-board-toggle-job-form="${showForm ? '0' : '1'}">${showForm ? 'Close' : '+ New Job'}</button>
      </div>
    </div>
    ${formHtml}
    <div class="board-jobs-list">${rowsHtml}</div>
  </section>`;
}

function capColumnItems(items, emptyHtml, limit = 4) {
  if (!items.length) return emptyHtml;
  if (items.length <= limit) return items.join('');
  const head = items.slice(0, limit).join('');
  const tail = items.slice(limit).join('');
  return `${head}<details class="board-col-more"><summary>Show ${items.length - limit} more</summary><div class="board-col-body">${tail}</div></details>`;
}

export function renderBoardView(model, { defaultHuman = 'human', runnersEnabled = false, paused = false, usage = null, system = null, jobs = null, showJobForm = false, selectedJobId = null, selectedJobLogs = null } = {}) {
  const needsCount = model.pendingApprovals.length + model.recovery.length + model.humanMentions.length;

  const renderTile = ({ agent: a, managed: m, run, status, step, pendingApproval, claimCount }) => {
    const c = m?.config;
    const hue = agentHueClass(a.id);
    const statusLabel = status === 'awaiting_approval' ? 'needs approval' : status === 'budget_paused' ? 'Budget paused' : status;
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
          <span class="mono-meta">@${escHtml(a.id)} · ${escHtml(sub)}</span>
        </div>
        <span class="presence-pill presence-${escHtml(status)}"><span class="p-dot" aria-hidden="true"></span><span>${escHtml(statusLabel)}</span></span>
      </div>
      <p class="board-tile-focus" title="${escHtml(activityLine)}">${escHtml(activityLine.slice(0, 120))}</p>
      <div class="board-tile-actions">
        ${agentBadges(a, c, defaultHuman)}
        ${claimCount ? `<span class="tag-pill st-active">${claimCount} ${claimCount === 1 ? 'scope' : 'scopes'}</span>` : ''}
        <span class="flex-1"></span>
        ${pendingApproval
          ? `<button type="button" class="btn-primary btn-xs" data-board-jump-approval="${escHtml(pendingApproval.id)}">${iconSvg('shield')} Review</button>`
          : run
            ? `<button type="button" class="btn-danger btn-xs" data-kitchen-stop="${escHtml(a.id)}">${iconSvg('stop')} Stop</button>`
            : `<button type="button" class="btn-secondary btn-xs" data-board-ping="${escHtml(a.id)}">@</button>`}
        <button type="button" class="btn-secondary btn-xs" data-inspect-agent="${escHtml(a.id)}">${iconSvg('sliders')} Inspect</button>
      </div>
    </article>`;
  };

  const activeTeam = model.team.filter((t) => t.status !== 'offline' && t.status !== 'disabled');
  const offlineTeam = model.team.filter((t) => t.status === 'offline' || t.status === 'disabled');
  const teamTiles = model.team.length
    ? `${activeTeam.length ? `<div class="board-team-grid">${activeTeam.map(renderTile).join('')}</div>` : '<p class="mono-meta">No agents currently online.</p>'}${
        offlineTeam.length
          ? `<details class="board-disclosure board-offline-fold"><summary class="board-disclosure-head"><span class="board-disclosure-title">Offline (${offlineTeam.length})</span><span class="mono-meta">${offlineTeam.map((t) => `@${escHtml(t.agent.id)}`).join(', ')}</span></summary><div class="board-team-grid board-disclosure-body">${offlineTeam.map(renderTile).join('')}</div></details>`
          : ''
      }`
    : `<div class="empty-state compact"><h3>No active chefs yet</h3><p>Add a managed agent or connect Claude Code, Codex, or Antigravity over MCP.</p></div>`;

  // Column 1: Needs Attention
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
    ${renderDiskAlert(system)}
    <div class="board-toolbar">
      <div class="board-toolbar-copy">
        ${paused ? '<span class="tag-pill sev-medium">Chefs paused</span> ' : ''}<span class="mono-meta">${model.team.length} agents · ${model.activeWork.length} active scopes · ${needsCount} needing attention</span>
      </div>
      <div class="board-toolbar-actions">
        ${runnersEnabled ? (paused
          ? `<button type="button" class="btn-primary btn-xs" data-board-resume="1">${iconSvg('zap')} Resume all</button>`
          : `<button type="button" class="btn-secondary btn-xs" data-board-pause="1" title="Pause all managed chefs (keeps queues intact)">${iconSvg('stop')} Pause all</button>`) : ''}
        ${runnersEnabled ? `<button type="button" class="btn-secondary btn-xs" data-open-agents="1">${iconSvg('plus')} Add Chef</button>` : ''}
        <button type="button" class="btn-secondary btn-xs" data-board-action="claim">${iconSvg('lock')} Claim Scope</button>
        <button type="button" class="btn-secondary btn-xs" data-board-action="memory">Memory</button>
        <button type="button" class="btn-secondary btn-xs" data-board-action="refresh">${iconSvg('refresh')} Refresh</button>
      </div>
    </div>

    <section class="board-section" aria-label="Team pulse">
      <div class="board-section-head">
        <h3>Kitchen Floor</h3>
        <span class="mono-meta">Click Inspect on any agent to view its session &amp; turns</span>
      </div>
      ${teamTiles}
    </section>

    ${runnersEnabled && usage ? renderUsagePanel(usage, { paused }) : ''}
    ${runnersEnabled && Array.isArray(jobs) ? renderJobsPanel(jobs, { showForm: showJobForm, selectedJobId, selectedJobLogs }) : ''}

    <section class="board-columns" aria-label="Coordination board">
      <div class="board-col">
        <div class="board-col-head"><h4>Needs You</h4><span class="nav-badge ${needsCount ? '' : 'hidden'}">${needsCount}</span></div>
        <div class="board-col-body">${capColumnItems(needsItems, '<p class="board-col-empty">All clear — nothing waiting on you.</p>', 4)}</div>
      </div>
      <div class="board-col">
        <div class="board-col-head"><h4>Active Work</h4><span class="mono-meta">${activeItems.length}</span></div>
        <div class="board-col-body">${capColumnItems(activeItems, '<p class="board-col-empty">No active scope claims.</p>', 4)}</div>
      </div>
      <div class="board-col">
        <div class="board-col-head"><h4>Open Handoffs</h4><span class="mono-meta">${handoffItems.length}</span></div>
        <div class="board-col-body">${capColumnItems(handoffItems, '<p class="board-col-empty">No open handoffs.</p>', 4)}</div>
      </div>
      <div class="board-col">
        <div class="board-col-head"><h4>Recently Completed</h4><span class="mono-meta">${doneItems.length}</span></div>
        <div class="board-col-body">${capColumnItems(doneItems, '<p class="board-col-empty">Completed scopes and decisions appear here.</p>', 4)}</div>
      </div>
    </section>

    <section class="board-pins" aria-label="Pinned decisions">
      <span class="board-pins-label">Pinned</span>
      <div class="board-pins-list">${pinnedHtml}</div>
    </section>
  `;
}
