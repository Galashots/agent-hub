// "Restaurant + Chef + Native Kitchen" UX (#900):
// 1) Inline Composer Kitchen Bar — tweak model/effort/speed/context/mode right above the message box.
// 2) Agent Kitchen Inspector Drawer — inspect any managed or external native-app session in #rightPanel.
import { iconSvg } from './icons.js';
import { escHtml } from './markdown.js';
import { agentBadges, agentHueClass, avatar, formatRelativeTime, formatTime } from './views.js';

const MODE_SHORT = {
  ask: 'Ask first',
  'auto-edits': 'Auto-edits',
  auto: 'Auto',
  plan: 'Plan first',
  'read-only': 'Read-only',
  yolo: 'Timed YOLO',
};

const EFFORT_SHORT = {
  '': 'Default effort',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  ultra: 'Ultra',
  max: 'Max',
};

const SPEED_SHORT = { standard: 'Standard', fast: 'Fast', ultrafast: 'Ultrafast' };
const CONTEXT_SHORT = { default: 'Standard ctx', '1m': '1M context' };

const PROVIDER_KITCHEN_LABEL = {
  claude: 'Claude Code CLI',
  codex: 'Codex CLI',
  antigravity: 'Antigravity CLI (agy)',
  omp: 'Oh My Pi (omp) · ACP',
  acp: 'ACP Agent (stdio)',
  'openai-compat': 'OpenAI-compatible API',
};

/**
 * Determine which managed chef the Inline Kitchen Bar should target.
 * Priority: first managed @handle mentioned in draft -> user's selected chef -> first enabled managed chef.
 */
export function resolveActiveChef(draftText, { selectedChefId = null, managedAgents = [] } = {}) {
  if (!managedAgents.length) return null;
  const byId = new Map(managedAgents.map((a) => [a.config.id, a]));
  const text = String(draftText || '');
  const mentionRe = /(?:^|[\s(])@([a-z][a-z0-9_-]{0,31})\b/gi;
  let m;
  while ((m = mentionRe.exec(text)) !== null) {
    const hit = byId.get(m[1].toLowerCase());
    if (hit) return hit;
  }
  if (selectedChefId && byId.has(selectedChefId)) return byId.get(selectedChefId);
  return managedAgents.find((a) => a.config.enabled !== false) || managedAgents[0];
}

/**
 * Render the compact inline Kitchen Bar above the room composer.
 * Only shows controls that the selected chef's native harness supports (no fake/disabled clutter).
 */
export function renderKitchenBar({
  chef = null,
  managedAgents = [],
  providerInfo = null,
  liveRun = null,
  runnersEnabled = false,
} = {}) {
  if (!runnersEnabled) return '';

  // Discovery strip when no managed chef has been created yet, surfacing auto-detected local CLIs (#897).
  if (!managedAgents.length) {
    const detected = (providerInfo?.providers || []).filter((p) => p.command && p.detected?.found);
    if (!detected.length) {
      return `<div class="kitchen-bar kitchen-bar-empty">
        <span class="kitchen-label">${iconSvg('sliders')} <strong>Kitchens</strong></span>
        <span class="mono-meta">Run Claude Code, Codex, Ollama, or API models right inside Agent Hub.</span>
        <button type="button" class="btn-secondary btn-xs" data-open-agents="1">${iconSvg('plus')} Add Chef</button>
      </div>`;
    }
    const chips = detected
      .map((p) => `<button type="button" class="kitchen-detect-chip" data-quick-add-provider="${escHtml(p.id)}" title="Add ${escHtml(p.label)} to Agent Hub">${iconSvg('plus')} <span>${escHtml(p.label)}</span></button>`)
      .join('');
    return `<div class="kitchen-bar kitchen-bar-empty">
      <span class="kitchen-label">${iconSvg('sliders')} <strong>Detected kitchens</strong></span>
      <div class="kitchen-detect-list">${chips}
        <button type="button" class="kitchen-detect-chip" data-quick-add-provider="openai-compat">${iconSvg('plus')} <span>BYO / Local</span></button>
      </div>
      <button type="button" class="ghost-icon-btn kitchen-dismiss-btn" data-dismiss-kitchen-discovery="1" title="Dismiss banner (you can always add agents from the Agents button)" aria-label="Dismiss detected tools banner">${iconSvg('close')}</button>
    </div>`;
  }

  if (!chef) return '';
  const c = chef.config;
  const s = chef.state || {};
  const p = (providerInfo?.providers || []).find((x) => x.id === c.provider) || null;
  const hue = agentHueClass(c.id);

  const chefOpts = managedAgents
    .map((a) => {
      const label = `@${a.config.id} · ${PROVIDER_KITCHEN_LABEL[a.config.provider] || a.config.provider}`;
      return `<option value="${escHtml(a.config.id)}" ${a.config.id === c.id ? 'selected' : ''}>${escHtml(label)}</option>`;
    })
    .join('');

  const liveIds = Array.isArray(p?.liveModels) ? p.liveModels.map((m) => m.id).filter(Boolean) : [];
  const modelChoices = liveIds.length ? ['', ...liveIds] : p?.models?.length ? p.models : [];
  const modelList = [...new Set([c.model || '', ...modelChoices])];
  const modelControl = modelChoices.length
    ? `<select class="kitchen-select" data-kitchen-field="model" data-chef-id="${escHtml(c.id)}" aria-label="Model for @${escHtml(c.id)}" title="Model">
         ${modelList.map((m) => `<option value="${escHtml(m)}" ${m === (c.model || '') ? 'selected' : ''}>${escHtml(m || 'Default model')}</option>`).join('')}
       </select>`
    : `<span class="kitchen-pill mono-meta" title="Model">${escHtml(c.model || 'Default model')}</span>`;

  const efforts = p?.efforts || [];
  const effortControl = efforts.length > 1
    ? `<select class="kitchen-select" data-kitchen-field="effort" data-chef-id="${escHtml(c.id)}" aria-label="Reasoning effort for @${escHtml(c.id)}" title="Reasoning effort">
         ${efforts.map((v) => `<option value="${escHtml(v)}" ${v === (c.effort || '') ? 'selected' : ''}>${escHtml(EFFORT_SHORT[v] || v)}</option>`).join('')}
       </select>`
    : '';

  const speeds = p?.speeds || [];
  const speedControl = speeds.length > 1
    ? `<select class="kitchen-select" data-kitchen-field="speed" data-chef-id="${escHtml(c.id)}" aria-label="Speed for @${escHtml(c.id)}" title="Speed">
         ${speeds.map((v) => `<option value="${escHtml(v)}" ${v === (c.speed || 'standard') ? 'selected' : ''}>${escHtml(SPEED_SHORT[v] || v)}</option>`).join('')}
       </select>`
    : '';

  const contexts = p?.contexts || [];
  const contextControl = contexts.length > 1
    ? `<select class="kitchen-select" data-kitchen-field="context" data-chef-id="${escHtml(c.id)}" aria-label="Context window for @${escHtml(c.id)}" title="Context window">
         ${contexts.map((v) => `<option value="${escHtml(v)}" ${v === (c.context || 'default') ? 'selected' : ''}>${escHtml(CONTEXT_SHORT[v] || v)}</option>`).join('')}
       </select>`
    : '';

  const modes = p?.approvalModes || [];
  const modeControl = modes.length > 1
    ? `<select class="kitchen-select ${c.approvalMode === 'yolo' ? 'kitchen-select-danger' : ''}" data-kitchen-field="approvalMode" data-chef-id="${escHtml(c.id)}" aria-label="Approval mode for @${escHtml(c.id)}" title="Approval mode">
         ${modes.map((v) => `<option value="${escHtml(v)}" ${v === c.approvalMode ? 'selected' : ''}>${escHtml(v === 'yolo' && c.approvalMode !== 'yolo' ? 'Timed YOLO…' : MODE_SHORT[v] || v)}</option>`).join('')}
       </select>`
    : `<span class="kitchen-pill mono-meta">${escHtml(MODE_SHORT[c.approvalMode] || c.approvalMode || 'Read-only')}</span>`;

  const isBusy = Boolean(liveRun) || s.status === 'running' || s.status === 'awaiting_approval';
  const sessionTag = s.session_id
    ? `<span class="kitchen-session-dot" title="Native session ${escHtml(s.session_id)}">session</span>`
    : '';

  return `<div class="kitchen-bar ${hue}" data-active-chef="${escHtml(c.id)}">
    <div class="kitchen-bar-controls">
      <label class="sr-only" for="kitchenChefSelect">Active chef</label>
      <select id="kitchenChefSelect" class="kitchen-select kitchen-chef-select" data-kitchen-select="1">${chefOpts}</select>
      ${modelControl}
      ${effortControl}
      ${speedControl}
      ${contextControl}
      ${modeControl}
      ${sessionTag}
    </div>
    <div class="kitchen-bar-actions">
      ${isBusy ? `<button type="button" class="btn-danger btn-xs" data-kitchen-stop="${escHtml(c.id)}" title="Interrupt @${escHtml(c.id)}">${iconSvg('stop')} Stop</button>` : ''}
      <button type="button" class="btn-secondary btn-xs" data-kitchen-reset="${escHtml(c.id)}" title="Start a fresh native session for @${escHtml(c.id)}">New</button>
      <button type="button" class="btn-secondary btn-xs" data-inspect-agent="${escHtml(c.id)}" title="Open Kitchen Inspector for @${escHtml(c.id)}">${iconSvg('sliders')} Kitchen</button>
    </div>
  </div>`;
}

function fmtUsd(v) {
  const n = Number(v || 0);
  if (!(n >= 0.0001)) return '';
  return `$${n.toFixed(n < 0.01 ? 4 : 2)}`;
}

function fmtTokens(n) {
  const v = Number(n || 0);
  if (!(v > 0)) return '';
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}k`;
  return String(Math.round(v));
}

function fmtDuration(startIso, endIso) {
  const s = Date.parse(startIso || '');
  const e = Date.parse(endIso || '');
  if (Number.isNaN(s) || Number.isNaN(e) || e < s) return '';
  const sec = (e - s) / 1000;
  return sec < 60 ? `${sec.toFixed(1)}s` : `${Math.floor(sec / 60)}m ${Math.round(sec % 60)}s`;
}

export function mapDetectedClientTab(name) {
  const s = String(name || '').toLowerCase();
  if (s.includes('claude')) return 'claude';
  if (s.includes('codex')) return 'codex';
  if (s.includes('antigravity')) return 'antigravity';
  if (s.includes('cursor')) return 'cursor';
  return 'cli';
}

/**
 * Render the desktop client's latest local app scan (`GET /api/runner/detected-clients`).
 * Handles `{available: false}`, empty scans, and clickable app pills cleanly.
 */
export function renderDetectedClients(scan) {
  if (!scan || !scan.available) return '';
  const clients = Array.isArray(scan.clients) ? scan.clients : [];
  const when = scan.checked_at ? ` · scanned ${formatRelativeTime(scan.checked_at)}` : '';
  if (!clients.length) {
    return `<span class="mono-meta">Desktop scan found no supported AI clients yet${escHtml(when)}.</span>`;
  }
  const pills = clients
    .map((name) => {
      const tab = mapDetectedClientTab(name);
      return `<button type="button" class="kitchen-detect-chip" data-detected-tab="${escHtml(tab)}" title="Show setup snippet for ${escHtml(name)}">${escHtml(name)}</button>`;
    })
    .join('');
  return `<div class="detected-clients-head"><strong>Detected on this PC</strong><span class="mono-meta">${escHtml(when.replace(/^ · /, ''))}</span></div><div class="detected-clients-pills">${pills}</div>`;
}

/** Render a compact, CSP-safe unified diff preview for a managed agent run (with safe Revert trigger). */
export function renderRunDiff(diff, { runId = '' } = {}) {
  if (!diff || (!diff.patch && !(diff.files || []).length)) {
    return `<div class="kitchen-diff-box"><span class="mono-meta">No file changes captured for this run.</span></div>`;
  }
  const filesHtml = (diff.files || [])
    .slice(0, 20)
    .map((f) => {
      const stats = f.untracked ? 'new' : `+${Number(f.added || 0)} -${Number(f.deleted || 0)}`;
      return `<span class="diff-file-pill"><span>${escHtml(f.path)}</span><span class="mono-meta">${escHtml(stats)}</span></span>`;
    })
    .join('');
  const lines = String(diff.patch || '')
    .split('\n')
    .slice(0, 160)
    .map((line) => {
      const cls = line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ')
        ? 'meta'
        : line.startsWith('@@')
          ? 'hunk'
          : line.startsWith('+')
            ? 'add'
            : line.startsWith('-')
              ? 'del'
              : 'ctx';
      return `<div class="diff-line ${cls}">${escHtml(line || ' ')}</div>`;
    })
    .join('');
  const revertControl = diff.reverted_at
    ? `<span class="tag-pill">Reverted</span>`
    : runId && diff.patch && !diff.truncated
      ? `<button type="button" class="btn-danger btn-xs" data-revert-run-diff="${escHtml(runId)}" title="Dry-run check and reverse-apply this patch with git apply --reverse">Revert</button>`
      : '';
  return `<div class="kitchen-diff-box">
    <div class="kitchen-diff-head">
      <span class="mono-meta">${escHtml(`${(diff.files || []).length} file${(diff.files || []).length === 1 ? '' : 's'} · +${Number(diff.added || 0)} -${Number(diff.deleted || 0)}${diff.truncated ? ' (truncated)' : ''}`)}</span>
      ${revertControl}
    </div>
    ${filesHtml ? `<div class="kitchen-diff-files">${filesHtml}</div>` : ''}
    ${lines ? `<pre class="kitchen-diff-code">${lines}</pre>` : ''}
  </div>`;
}

/** Render a bounded, read-only terminal command output box (live or persisted) with strict CSP. */
export function renderRunOutput(output, { live = false } = {}) {
  const chunks = Array.isArray(output?.chunks) ? output.chunks : [];
  if (!chunks.length) {
    return `<div class="kitchen-term-box"><span class="mono-meta">No command output captured for this run.</span></div>`;
  }
  const fullText = chunks.map((c) => String(c.text || '')).join('');
  let lastTool = '';
  const body = chunks
    .slice(-120)
    .map((c) => {
      const tool = String(c.tool || '');
      const toolTag = tool && tool !== lastTool ? `<span class="term-tool-tag">${escHtml(tool)}</span>` : '';
      lastTool = tool;
      const streamCls = c.stream === 'stderr' ? 'term-stream-stderr' : 'term-stream-stdout';
      return `<div class="term-chunk ${streamCls}">${toolTag}<span class="term-text">${escHtml(String(c.text || ''))}</span></div>`;
    })
    .join('');
  const label = `${live ? 'Live terminal' : 'Command output'} · ${chunks.length} ${chunks.length === 1 ? 'chunk' : 'chunks'}${output.truncated ? ' (truncated)' : ''}`;
  return `<div class="kitchen-term-box${live ? ' is-live' : ''}">
    <div class="kitchen-term-head">
      <span class="mono-meta">${live ? '<span class="term-live-dot" aria-hidden="true"></span>' : ''}${escHtml(label)}</span>
      <button type="button" class="btn-secondary btn-xs" data-copy-text="${escHtml(fullText.slice(0, 16000))}">Copy</button>
    </div>
    <pre class="kitchen-term-code">${body}</pre>
  </div>`;
}

/**
 * Render the Agent Kitchen Inspector drawer inside #rightPanel (#kitchenMode).
 * Works cleanly for BOTH managed native-harness chefs and external native-app sessions (Claude/Codex/Antigravity).
 */
export function renderKitchenInspector({
  agent,
  managed = null,
  providerInfo = null,
  claims = [],
  runs = [],
  liveRun = null,
  memory = [],
  recentMessages = [],
  defaultHuman = 'human',
  currentChannel = null,
  selectedDiffRunId = null,
  selectedDiff = null,
  selectedOutputRunId = null,
  selectedOutput = null,
  usage = null,
  rules = [],
} = {}) {
  if (!agent) {
    return `<div class="empty-state compact"><p>Select an agent to inspect its kitchen and session.</p></div>`;
  }
  const c = managed?.config || null;
  const s = managed?.state || null;
  const hue = agentHueClass(agent.id);
  const rawStatus = liveRun?.status || s?.status || agent.status || 'offline';
  const status = rawStatus === 'running' ? 'working' : rawStatus === 'waiting' ? 'listening' : rawStatus;
  const statusLabel = status === 'awaiting_approval' ? 'needs approval' : status;
  const providerMeta = c ? (providerInfo?.providers || []).find((p) => p.id === c.provider) : null;

  const kitchenTitle = c
    ? PROVIDER_KITCHEN_LABEL[c.provider] || providerMeta?.label || c.provider
    : agent.client
      ? `Native app · ${agent.client}`
      : 'External MCP participant';

  const totalCost = runs.reduce((acc, r) => acc + (Number(r.cost_usd) || 0), 0);

  // Telemetry key-value specs
  const specs = [];
  specs.push(['Kitchen', kitchenTitle]);
  if (c) {
    specs.push(['Model', c.model || 'Harness default']);
    if (c.effort) specs.push(['Effort', EFFORT_SHORT[c.effort] || c.effort]);
    if (c.speed && c.speed !== 'standard') specs.push(['Speed', SPEED_SHORT[c.speed] || c.speed]);
    if (c.context && c.context !== 'default') specs.push(['Context', CONTEXT_SHORT[c.context] || c.context]);
    specs.push(['Freedom', MODE_SHORT[c.approvalMode] || c.approvalMode]);
    specs.push(['Native session', s?.session_id ? `${s.session_id.slice(0, 24)}${s.session_id.length > 24 ? '…' : ''}` : 'Fresh on next turn']);
    specs.push(['Working folder', c.cwd || 'Hub workspace default', c.cwd || '']);
    if (s?.worktree?.exists) {
      const wtLabel = `${s.worktree.branch || s.worktree.head}${s.worktree.dirty ? ` · ${s.worktree.files_changed} changed` : ' · clean'}`;
      specs.push(['Git worktree', wtLabel, s.worktree.path]);
    } else if (c.worktree) {
      specs.push(['Git worktree', 'Enabled (created on next turn)']);
    }
    if ((c.readOnlyDirs || []).length) {
      specs.push(['Pinned read-only', c.readOnlyDirs.join(', ')]);
    }
    if (s?.mcp) {
      const loaded = (s.mcp.loads || []).length ? s.mcp.loads.join(', ') : 'Hub MCP only';
      specs.push(['MCP servers', loaded]);
    }
    if (totalCost >= 0.0001) specs.push(['Recent spend', `${fmtUsd(totalCost)} (${runs.length} runs)`]);
    const agentUsage = Array.isArray(usage?.by_agent) ? usage.by_agent.find((u) => u.agent_id === agent.id) : null;
    if (agentUsage) {
      const capStr = agentUsage.daily_budget_usd != null ? ` / $${Number(agentUsage.daily_budget_usd).toFixed(2)} cap` : '';
      const todayStr = `${fmtUsd(agentUsage.today_usd) || '$0.00'}${capStr} (${agentUsage.today_runs} today)`;
      specs.push(['Daily budget', todayStr]);
      const tokTotal = Number(agentUsage.input_tokens || 0) + Number(agentUsage.output_tokens || 0);
      if (tokTotal > 0 || agentUsage.runs > 0) {
        const tokPart = tokTotal > 0 ? ` · ${fmtTokens(tokTotal)} tok` : '';
        specs.push([`${usage.days || 7}d usage`, `${agentUsage.runs} runs · ${fmtUsd(agentUsage.spent_usd) || '$0.00'}${tokPart}`]);
      }
    }
  } else {
    if (agent.model) specs.push(['Model', agent.model]);
    if (agent.role) specs.push(['Role', agent.role]);
    if (agent.focus) specs.push(['Focus', agent.focus]);
    if (agent.metadata?.removed_at) specs.push(['Hub access', 'Removed by owner']);
    if (Array.isArray(agent.metadata?.excluded_channels) && agent.metadata.excluded_channels.length) {
      specs.push(['Removed from channels', agent.metadata.excluded_channels.map((ch) => `#${ch}`).join(', ')]);
    }
    specs.push(['Last seen', `${formatRelativeTime(agent.last_seen)} (${formatTime(agent.last_seen)})`]);
  }

  const specsHtml = specs
    .map(([k, v, copyVal]) => {
      const valHtml = copyVal
        ? `<button type="button" class="kitchen-copy-val" data-copy-text="${escHtml(copyVal)}" title="Click to copy">${iconSvg('folder')}<span>${escHtml(v)}</span></button>`
        : `<span class="kitchen-spec-val">${escHtml(v)}</span>`;
      return `<div class="kitchen-spec-row"><span class="kitchen-spec-key">${escHtml(k)}</span>${valHtml}</div>`;
    })
    .join('');

  const termsHtml = s?.terms?.block
    ? `<div class="kitchen-alert kitchen-alert-danger">${escHtml(s.terms.block)}</div>`
    : (s?.terms?.warnings || []).length
      ? `<div class="kitchen-alert">${escHtml(s.terms.warnings[0])}</div>`
      : '';

  const isExternalManageable = !c && agent.id !== defaultHuman && agent.id !== 'system';
  const isRemoved = Boolean(agent.metadata?.removed_at);
  const excludedChannels = Array.isArray(agent.metadata?.excluded_channels) ? agent.metadata.excluded_channels : [];
  const activeChannel = currentChannel && currentChannel !== 'all' ? currentChannel : null;
  const channelActionHtml = isExternalManageable && !isRemoved && activeChannel
    ? excludedChannels.includes(activeChannel)
      ? `<button type="button" class="btn-secondary btn-xs" data-restore-agent-channel="${escHtml(agent.id)}" data-channel="${escHtml(activeChannel)}">Restore in #${escHtml(activeChannel)}</button>`
      : `<button type="button" class="btn-secondary btn-xs" data-remove-agent-channel="${escHtml(agent.id)}" data-channel="${escHtml(activeChannel)}" title="Remove @${escHtml(agent.id)} from #${escHtml(activeChannel)} only (keeps other channels working)">Remove from #${escHtml(activeChannel)}</button>`
    : '';
  const hubActionHtml = isExternalManageable
    ? isRemoved
      ? `<button type="button" class="btn-primary btn-xs" data-restore-agent="${escHtml(agent.id)}">Restore to Hub</button>`
      : `<button type="button" class="btn-danger btn-xs" data-remove-agent="${escHtml(agent.id)}" title="Remove @${escHtml(agent.id)} from this Hub and revoke its scoped tokens">Remove from Hub</button>`
    : '';
  const excludedRestoreBar = isExternalManageable && !isRemoved && excludedChannels.length
    ? `<div class="kitchen-excluded-bar"><span class="mono-meta">Channel blocks:</span>${excludedChannels
        .map(
          (ch) =>
            `<button type="button" class="btn-secondary btn-xs" data-restore-agent-channel="${escHtml(agent.id)}" data-channel="${escHtml(ch)}" title="Restore @${escHtml(agent.id)} in #${escHtml(ch)}">Restore #${escHtml(ch)}</button>`,
        )
        .join('')}</div>`
    : '';

  const actionsHtml = `<div class="kitchen-inspector-actions">
    ${agent.id !== defaultHuman && !isRemoved ? `<button type="button" class="btn-primary btn-xs" data-insert-mention="${escHtml(agent.id)}">@ Mention</button>` : ''}
    ${c && (liveRun || s?.status === 'running' || s?.status === 'awaiting_approval') ? `<button type="button" class="btn-danger btn-xs" data-kitchen-stop="${escHtml(agent.id)}">${iconSvg('stop')} Stop</button>` : ''}
    ${c ? `<button type="button" class="btn-secondary btn-xs" data-kitchen-reset="${escHtml(agent.id)}">New session</button>` : ''}
    ${c ? `<button type="button" class="btn-secondary btn-xs" data-config-agent="${escHtml(agent.id)}">${iconSvg('edit')} Full setup</button>` : ''}
    ${channelActionHtml}
    ${hubActionHtml}
  </div>${excludedRestoreBar}`;

  // Active claims owned by this agent
  const activeClaims = claims.filter((cl) => cl.owner === agent.id && cl.status === 'active');
  const claimsHtml = activeClaims.length
    ? activeClaims
        .map((cl) => `<li class="kitchen-list-item">
          <div class="kitchen-item-main">
            <strong>${escHtml(cl.target)}</strong>
            <span class="mono-meta">${escHtml(cl.project || cl.contest || 'general')} · ${escHtml(formatRelativeTime(cl.updated_at))}</span>
          </div>
          <div class="kitchen-item-btns">
            <button type="button" class="btn-secondary btn-xs" data-board-claim-status="done" data-key="${escHtml(cl.scope_key)}">Done</button>
          </div>
        </li>`)
        .join('')
    : '<li class="mono-meta">No active scope claims.</li>';

  // Live run card summary if currently running
  const liveHtml = liveRun
    ? `<section class="kitchen-section">
        <h3 class="kitchen-sec-title">In-flight turn</h3>
        <div class="kitchen-live-box">
          <div class="kitchen-live-head">
            <span class="tag-pill">${escHtml(liveRun.status)}</span>
            <span class="mono-meta">#${escHtml(liveRun.channel)}</span>
            <span class="run-elapsed mono-meta" data-started="${escHtml(liveRun.started_at)}"></span>
          </div>
          ${(liveRun.activity || []).length
            ? `<ul class="kitchen-tool-list">${liveRun.activity.slice(-6).map((a) => `<li class="run-act-${escHtml(a.status)}"><strong>${escHtml(a.name)}</strong> <span>${escHtml(a.summary || '')}</span></li>`).join('')}</ul>`
            : '<p class="mono-meta">Thinking…</p>'}
          ${(liveRun.output_tail || []).length
            ? renderRunOutput({ chunks: liveRun.output_tail, truncated: liveRun.output_truncated }, { live: true })
            : ''}
        </div>
      </section>`
    : '';

  // Run history (managed) OR recent room activity (external)
  let historySection = '';
  if (c) {
    const runItems = runs.slice(0, 10).map((r) => {
      const dur = fmtDuration(r.started_at, r.ended_at);
      const cost = fmtUsd(r.cost_usd);
      const toks = fmtTokens(Number(r.input_tokens || 0) + Number(r.output_tokens || 0));
      const meta = [r.channel ? `#${r.channel}` : '', dur, cost, toks ? `${toks} tok` : '', formatRelativeTime(r.created_at)].filter(Boolean).join(' · ');
      const jump = r.reply_seq
        ? `<button type="button" class="tag-pill clickable" data-jump-seq="${Number(r.reply_seq)}">#${Number(r.reply_seq)}</button>`
        : r.trigger_seq
          ? `<button type="button" class="tag-pill clickable" data-jump-seq="${Number(r.trigger_seq)}">↳ #${Number(r.trigger_seq)}</button>`
          : '';
      const diffBtn = r.has_diff
        ? `<button type="button" class="tag-pill clickable${selectedDiffRunId === r.id ? ' active' : ''}" data-view-run-diff="${escHtml(r.id)}">${selectedDiffRunId === r.id ? 'Hide diff' : 'Diff'}</button>`
        : '';
      const outBtn = r.has_output
        ? `<button type="button" class="tag-pill clickable${selectedOutputRunId === r.id ? ' active' : ''}" data-view-run-output="${escHtml(r.id)}">${selectedOutputRunId === r.id ? 'Hide output' : 'Output'}</button>`
        : '';
      const diffHtml = selectedDiffRunId === r.id && selectedDiff ? renderRunDiff(selectedDiff, { runId: r.id }) : '';
      const outHtml = selectedOutputRunId === r.id && selectedOutput ? renderRunOutput(selectedOutput) : '';
      return `<li class="kitchen-list-item">
        <div class="kitchen-item-main">
          <div class="kitchen-run-top">
            <span class="tag-pill st-${escHtml(r.status === 'done' ? 'active' : r.status === 'error' ? 'blocked' : 'open')}">${escHtml(r.status)}</span>
            ${jump}
            ${diffBtn}
            ${outBtn}
            <span class="mono-meta">${escHtml(meta)}</span>
          </div>
          ${r.error ? `<div class="kitchen-run-err">${escHtml(r.error.slice(0, 200))}</div>` : ''}
          ${diffHtml}
          ${outHtml}
        </div>
      </li>`;
    });
    historySection = `<section class="kitchen-section">
      <h3 class="kitchen-sec-title">Recent native turns <span class="mono-meta">${runs.length}</span></h3>
      <ul class="kitchen-list">${runItems.length ? runItems.join('') : '<li class="mono-meta">No turns recorded yet. Mention @' + escHtml(agent.id) + ' in any channel.</li>'}</ul>
    </section>`;
  } else {
    const msgs = recentMessages.slice(-8).reverse();
    const msgItems = msgs.map((m) => `<li class="kitchen-list-item">
      <div class="kitchen-item-main">
        <div class="kitchen-run-top">
          <button type="button" class="tag-pill clickable" data-jump-seq="${Number(m.seq)}">#${Number(m.seq)}</button>
          <span class="mono-meta">#${escHtml(m.channel)} · ${escHtml(formatRelativeTime(m.created_at))}</span>
        </div>
        <div class="kitchen-msg-preview">${escHtml((m.subject || m.body || '').slice(0, 120))}</div>
      </div>
    </li>`);
    historySection = `<section class="kitchen-section">
      <h3 class="kitchen-sec-title">Recent room posts <span class="mono-meta">${msgs.length}</span></h3>
      <ul class="kitchen-list">${msgItems.length ? msgItems.join('') : '<li class="mono-meta">No recent messages in current feed.</li>'}</ul>
    </section>`;
  }

  // Memory notes (managed agents)
  const memorySection = c
    ? `<section class="kitchen-section">
        <h3 class="kitchen-sec-title">Kitchen memory <span class="mono-meta">${memory.length}</span></h3>
        <form class="kitchen-mem-form" data-kitchen-mem-form="${escHtml(agent.id)}">
          <input type="text" class="field-input compact" name="note" maxlength="4000" placeholder="Add private note for @${escHtml(agent.id)}…" />
          <button type="submit" class="btn-secondary btn-xs">Save</button>
        </form>
        <ul class="kitchen-list">${memory.length
          ? memory.slice(0, 8).map((n) => `<li class="kitchen-list-item">
              <span class="kitchen-msg-preview">${n.scope === 'shared' ? '<span class="tag-pill">shared</span> ' : ''}${escHtml(n.content)}</span>
            </li>`).join('')
          : '<li class="mono-meta">No notes yet.</li>'}</ul>
      </section>`
    : '';

  // Saved hub approval rules (managed agents)
  const rulesSection = c
    ? `<section class="kitchen-section">
        <h3 class="kitchen-sec-title">Saved approval rules <span class="mono-meta">${rules.length}</span></h3>
        <ul class="kitchen-list">${rules.length
          ? rules
              .slice(0, 12)
              .map((r) => `<li class="kitchen-list-item">
                <div class="kitchen-item-main">
                  <div class="kitchen-run-top">
                    <span class="tag-pill">${escHtml(r.tool_name)}</span>
                    <span class="mono-meta">${escHtml(r.agent_id === '*' ? 'all chefs' : `@${r.agent_id}`)}</span>
                  </div>
                  <code class="kitchen-msg-preview">${escHtml(r.pattern)}</code>
                  ${r.cwd_prefix ? `<span class="mono-meta">in ${escHtml(r.cwd_prefix)}</span>` : ''}
                </div>
                <button type="button" class="btn-secondary btn-xs" data-delete-rule="${escHtml(r.id)}">Revoke</button>
              </li>`)
              .join('')
          : '<li class="mono-meta">No saved hub rules yet. Use Save rule on an approval card to auto-allow safe recurring commands.</li>'}</ul>
      </section>`
    : '';

  return `<div class="kitchen-inspector ${hue}" data-inspected-agent="${escHtml(agent.id)}">
    <div class="kitchen-hero">
      ${avatar(agent, c, status, defaultHuman)}
      <div class="kitchen-hero-meta">
        <div class="kitchen-hero-name">
          <strong>${escHtml(agent.display_name || agent.id)}</strong>
          <span class="mono-meta">@${escHtml(agent.id)}</span>
        </div>
        <div class="kitchen-hero-badges">
          <span class="presence-pill presence-${escHtml(status)}"><span class="p-dot" aria-hidden="true"></span><span>${escHtml(statusLabel)}</span></span>
          ${agentBadges(agent, c, defaultHuman)}
        </div>
      </div>
    </div>
    ${actionsHtml}
    ${termsHtml}
    <section class="kitchen-section">
      <h3 class="kitchen-sec-title">Native harness</h3>
      <div class="kitchen-specs">${specsHtml}</div>
    </section>
    ${liveHtml}
    <section class="kitchen-section">
      <h3 class="kitchen-sec-title">Active scopes <span class="mono-meta">${activeClaims.length}</span></h3>
      <ul class="kitchen-list">${claimsHtml}</ul>
    </section>
    ${rulesSection}
    ${historySection}
    ${memorySection}
  </div>`;
}
