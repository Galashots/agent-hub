// "Restaurant + Chef + Native Kitchen" UX (#900):
// 1) Inline Composer Kitchen Bar — tweak model/effort/speed/context/mode right above the message box.
// 2) Agent Kitchen Inspector Drawer — inspect any managed or external native-app session in #rightPanel.
import { iconSvg } from './icons.js';
import { escHtml } from './markdown.js';
import { agentBadges, agentHueClass, avatar, formatRelativeTime, formatTime } from './views.js';

const MODE_SHORT = {
  ask: 'Ask first',
  auto_safe: 'Auto-Safe',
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

function buildChefModelList(c, s, providerInfo) {
  const p = (providerInfo?.providers || []).find((x) => x.id === c.provider) || null;
  const preset =
    c.provider === 'acp' && c.preset
      ? (providerInfo?.acpPresets || providerInfo?.presets || []).find((x) => x.id === c.preset) || null
      : null;
  const collected = [];
  const push = (id) => {
    const clean = String(id || '').trim();
    if (clean && !collected.includes(clean)) collected.push(clean);
  };
  for (const m of s?.available_models || []) push(typeof m === 'string' ? m : m?.id);
  for (const m of preset?.liveModels || []) push(typeof m === 'string' ? m : m?.id);
  for (const m of p?.liveModels || []) push(typeof m === 'string' ? m : m?.id);
  for (const m of c.fallbackModels || []) push(m);
  for (const m of preset?.models || []) push(m);
  for (const m of p?.models || []) push(m);
  const modelChoices = collected.length ? ['', ...collected] : [];
  const modelList = [...new Set([c.model || '', ...modelChoices])];
  return { p, modelChoices, modelList };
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
  usage = null,
  uiMode = 'full',
  gitStatus = null,
  channelWorktree = null,
  worktrees = [],
  planMode = false,
  contextPct = null,
} = {}) {
  if (!runnersEnabled) return '';

  // Simple mode: zero developer clutter. When built-in AIs exist, show a quiet chip + 1-click model picker.
  if (uiMode === 'simple') {
    if (!managedAgents.length || !chef) return '';
    const c = chef.config;
    const s = chef.state || {};
    const { p, modelChoices, modelList } = buildChefModelList(c, s, providerInfo);
    const modelDisp = c.model || p?.label || PROVIDER_KITCHEN_LABEL[c.provider] || c.provider;
    const simpleModelControl = modelChoices.length > 1
      ? `<select class="kitchen-select kitchen-simple-model" data-kitchen-field="model" data-chef-id="${escHtml(c.id)}" aria-label="Model for @${escHtml(c.id)}" title="Switch model for @${escHtml(c.id)}">
           ${modelList.map((m) => `<option value="${escHtml(m)}" ${m === (c.model || '') ? 'selected' : ''}>${escHtml(m || 'Default model')}</option>`).join('')}
         </select>`
      : modelDisp
        ? ` (${escHtml(modelDisp)})`
        : '';
    return `<div class="kitchen-bar kitchen-bar-simple" data-active-chef="${escHtml(c.id)}">
      <span class="kitchen-simple-text">Using: <strong>@${escHtml(c.id)}</strong>${modelChoices.length > 1 ? '' : simpleModelControl}</span>
      ${modelChoices.length > 1 ? simpleModelControl : ''}
      <span class="kitchen-simple-sep" aria-hidden="true">·</span>
      <button type="button" class="kitchen-simple-change" data-open-agents="1">Change</button>
    </div>`;
  }

  // Discovery strip when no managed runner has been created yet, surfacing auto-detected local CLIs (#897).
  if (!managedAgents.length) {
    const detected = (providerInfo?.providers || []).filter((p) => p.command && p.detected?.found);
    if (!detected.length) {
      return `<div class="kitchen-bar kitchen-bar-empty">
        <span class="kitchen-label">${iconSvg('sliders')} <strong>Runners</strong></span>
        <span class="mono-meta">Run Claude Code, Codex, Ollama, or API models right inside Agent Hub.</span>
        <button type="button" class="btn-secondary btn-xs" data-open-agents="1">${iconSvg('plus')} Add Runner</button>
      </div>`;
    }
    const chips = detected
      .slice(0, 3)
      .map((p) => `<button type="button" class="kitchen-detect-chip" data-quick-add-provider="${escHtml(p.id)}" title="Add ${escHtml(p.label)} to Agent Hub">${iconSvg('plus')} <span>${escHtml(p.label)}</span></button>`)
      .join('');
    return `<div class="kitchen-bar kitchen-bar-empty">
      <span class="kitchen-label">${iconSvg('sliders')} <strong>Detected CLIs</strong></span>
      <div class="kitchen-detect-list">${chips}
        <button type="button" class="kitchen-detect-chip kitchen-detect-more" data-open-agents="1" title="Browse all detected CLIs and BYO model APIs">+ More</button>
      </div>
      <button type="button" class="ghost-icon-btn kitchen-dismiss-btn" data-dismiss-kitchen-discovery="1" title="Dismiss banner (you can always add agents from the Agents button)" aria-label="Dismiss detected tools banner">${iconSvg('close')}</button>
    </div>`;
  }

  if (!chef) return '';
  const c = chef.config;
  const s = chef.state || {};
  const { p, modelChoices, modelList } = buildChefModelList(c, s, providerInfo);
  const hue = agentHueClass(c.id);

  const chefOpts = managedAgents
    .map((a) => {
      const label = `@${a.config.id} · ${PROVIDER_KITCHEN_LABEL[a.config.provider] || a.config.provider}`;
      return `<option value="${escHtml(a.config.id)}" ${a.config.id === c.id ? 'selected' : ''}>${escHtml(label)}</option>`;
    })
    .join('');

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
  const isBudgetPaused = s.status === 'budget_paused' || Boolean(s.budget_paused);
  const budgetTag = isBudgetPaused
    ? `<span class="tag-pill sev-medium budget-paused-pill" title="Runner auto-paused after reaching its dollar budget cap">Budget paused</span>`
    : '';
  const sessionTag = s.session_id
    ? `<span class="kitchen-session-dot" title="Native session ${escHtml(s.session_id)}">session</span>`
    : '';
  const spendBadge = usage
    ? (() => {
        const usd = Number(usage.total_cost_usd ?? usage.totals?.spent_usd ?? 0);
        const toks =
          Number(usage.total_input_tokens ?? usage.totals?.input_tokens ?? 0) +
          Number(usage.total_output_tokens ?? usage.totals?.output_tokens ?? 0);
        const usdLabel = usd >= 0.0001 ? `$${usd.toFixed(usd < 0.01 ? 4 : 2)}` : '$0.00';
        const tokLabel = fmtTokens(toks) || '0';
        return `<button type="button" class="spend-summary-pill kitchen-spend-pill" data-open-usage="1" title="Workspace token spend &amp; budget breakdown">${iconSvg('dollar')}<span>${escHtml(`${usdLabel} · ${tokLabel} tok`)}</span></button>`;
      })()
    : '';

  const isPlanActive = Boolean(planMode || c.approvalMode === 'plan');
  const planToggle = `<button type="button" class="kitchen-plan-pill${isPlanActive ? ' is-plan' : ''}" data-toggle-plan-mode="${escHtml(c.id)}" aria-pressed="${isPlanActive ? 'true' : 'false'}" title="Toggle Plan (read-only) vs Build mode (press Tab on empty composer)">${isPlanActive ? 'Plan' : 'Build'}</button>`;

  let worktreeControl = '';
  if (gitStatus?.isGit) {
    const activeWtId = channelWorktree?.worktree_id || '';
    const mainLabel = `Branch: ${gitStatus.branch || 'main'}`;
    const wtOpts = [
      `<option value=""${!activeWtId ? ' selected' : ''}>${escHtml(mainLabel)}</option>`,
      ...(worktrees || [])
        .filter((w) => w && !w.is_main)
        .map((w) => {
          const id = String(w.id || w.slug || w.branch || '');
          const lbl = `Worktree: ${w.branch || id}`;
          return `<option value="${escHtml(id)}"${id === activeWtId ? ' selected' : ''}>${escHtml(lbl)}</option>`;
        }),
      '<option value="__new__">+ New isolated worktree…</option>',
    ].join('');
    worktreeControl = `<select class="kitchen-select kitchen-wt-select" data-channel-worktree-select="1" aria-label="Room git branch or worktree" title="Bind room to an isolated Git worktree">${wtOpts}</select>`;
  }

  const liveCtxPct =
    contextPct != null
      ? Number(contextPct)
      : liveRun?.usage_live?.pct != null
        ? Number(liveRun.usage_live.pct)
        : null;
  const ctxPill =
    liveCtxPct != null && Number.isFinite(liveCtxPct)
      ? `<button type="button" class="kitchen-ctx-pill${liveCtxPct >= 80 ? ' is-warn' : ''}" data-compact-agent="${escHtml(c.id)}" title="Context ${Math.round(liveCtxPct)}% used — click to compact session (/compact)">${iconSvg('scissors')}<span>ctx ${Math.min(100, Math.max(0, Math.round(liveCtxPct)))}%</span></button>`
      : '';

  const mcpLoads = Array.isArray(s.mcp?.loads) ? s.mcp.loads : [];
  const mcpFailedCount = Array.isArray(s.mcp?.health?.failed) ? s.mcp.health.failed.length : 0;
  const mcpSuppressedCount = Number(s.mcp?.suppressed_count || (Array.isArray(s.mcp?.off) ? s.mcp.off.length : 0));
  const mcpHasWarn = mcpFailedCount > 0 || (!c.inheritUserMcp && mcpSuppressedCount > 0);
  const mcpBadge = s.mcp
    ? `<button type="button" class="kitchen-mcp-pill${mcpHasWarn ? ' is-warn' : ''}" data-inspect-agent="${escHtml(c.id)}" title="${escHtml(mcpFailedCount > 0 ? `${mcpFailedCount} MCP server failed to connect` : !c.inheritUserMcp && mcpSuppressedCount > 0 ? `${mcpLoads.length} loaded · ${mcpSuppressedCount} user MCP server(s) off (click to inspect)` : `Loaded MCP servers: ${mcpLoads.join(', ') || 'Hub MCP only'}`)}"><span>MCP: ${mcpLoads.length}</span>${mcpHasWarn ? '<span class="mcp-status-dot is-warn" aria-hidden="true"></span>' : ''}</button>`
    : '';

  return `<div class="kitchen-bar ${hue}" data-active-chef="${escHtml(c.id)}">
    <div class="kitchen-bar-controls">
      <label class="sr-only" for="kitchenChefSelect">Active runner</label>
      <select id="kitchenChefSelect" class="kitchen-select kitchen-chef-select" data-kitchen-select="1">${chefOpts}</select>
      ${modelControl}
      ${effortControl}
      ${speedControl}
      ${contextControl}
      ${planToggle}
      ${modeControl}
      ${worktreeControl}
      ${mcpBadge}
      ${budgetTag}
      ${sessionTag}
    </div>
    <div class="kitchen-bar-actions">
      ${ctxPill}
      ${spendBadge}
      ${isBusy ? `<button type="button" class="btn-danger btn-xs" data-kitchen-stop="${escHtml(c.id)}" title="Interrupt @${escHtml(c.id)}">${iconSvg('stop')} Stop</button>` : ''}
      <button type="button" class="btn-secondary btn-xs" data-kitchen-reset="${escHtml(c.id)}" title="Start a fresh native session for @${escHtml(c.id)}">New</button>
      <button type="button" class="btn-secondary btn-xs" data-inspect-agent="${escHtml(c.id)}" title="Open Runner Inspector for @${escHtml(c.id)}">${iconSvg('sliders')} Inspector</button>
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
  if (s.includes('claude desktop')) return 'claude-desktop';
  if (s.includes('claude')) return 'claude';
  if (s.includes('codex')) return 'codex';
  if (s.includes('antigravity') || /\bagy\b/.test(s)) return 'antigravity';
  if (s.includes('gemini')) return 'gemini-cli';
  if (s.includes('cursor')) return 'cursor';
  if (s.includes('windsurf')) return 'windsurf';
  if (s.includes('copilot cli') || s.includes('copilot-cli')) return 'copilot-cli';
  if (s.includes('vscode') || s.includes('vs code') || s.includes('copilot')) return 'vscode';
  if (s.includes('opencode')) return 'opencode';
  if (s.includes('trae cn') || s.includes('trae-cn')) return 'trae-cn';
  if (/\btrae\b/.test(s) || s.includes('marscode')) return 'trae';
  if (/\bqwen\b/.test(s)) return 'qwen';
  if (/\bkimi\b/.test(s) || s.includes('moonshot')) return 'kimi';
  if (s.includes('qoder') || s.includes('lingma')) return 'qoder';
  if (s.includes('codebuddy')) return 'codebuddy';
  if (s.includes('comate')) return 'comate';
  if (/\bgrok\b/.test(s)) return 'grok';
  if (/\bvibe\b/.test(s) || s.includes('mistral')) return 'vibe';
  if (s.includes('lm studio') || s.includes('lmstudio')) return 'lmstudio';
  if (s.includes('cline') && !s.includes('roo')) return 'cline';
  if (s.includes('roo-code') || s.includes('roo code') || /\broo\b/.test(s)) return 'roo-code';
  if (s.includes('kilo-code') || s.includes('kilo code') || /\bkilo\b/.test(s)) return 'kilo-code';
  if (/\bzed\b/.test(s)) return 'zed';
  if (/\bkiro\b/.test(s)) return 'kiro';
  if (s.includes('amazon q') || s.includes('amazonq')) return 'amazonq';
  if (/\bamp\b/.test(s) || s.includes('sourcegraph')) return 'amp';
  if (s.includes('goose')) return 'goose';
  if (s.includes('droid') || s.includes('factory')) return 'droid';
  if (s.includes('auggie') || s.includes('augment')) return 'auggie';
  if (s.includes('continue')) return 'continue';
  if (s.includes('junie') || s.includes('jetbrains')) return 'junie';
  if (/\bwarp\b/.test(s)) return 'warp';
  if (s.includes('openhands')) return 'openhands';
  if (s.includes('hermes')) return 'hermes';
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
  return `<div class="detected-clients-head"><span class="detected-clients-title"><span class="status-dot status-dot-green" aria-hidden="true"></span><strong>Detected on this PC</strong></span><span class="mono-meta">${escHtml(when.replace(/^ · /, ''))}</span></div><div class="detected-clients-pills">${pills}</div>`;
}

/**
 * Render detected local AI apps from `GET /api/setup/clients` with live green `Connected` dots
 * and a 1-click "Connect All Detected" button whenever 2+ detected apps are unconnected.
 */
export function renderSetupDetectedBar(setupData, { applyingAll = false } = {}) {
  if (!setupData || !Array.isArray(setupData.clients)) return '';
  const detected = setupData.clients.filter((c) => c && (c.detected || c.configured));
  if (!detected.length) return '';
  const unconnected = detected.filter((c) => c.detected && !c.configured);
  const configuredCount = detected.filter((c) => c.configured).length;
  const canBulk = Boolean(setupData.local_setup_available) && unconnected.length >= 2;
  const summary = configuredCount
    ? `${detected.length} found · ${configuredCount} connected`
    : `${detected.length} found on this computer`;

  const pills = detected
    .map((c) => {
      const id = String(c.id || '');
      const label = String(c.label || id);
      const isConn = Boolean(c.configured);
      return `<button type="button" class="kitchen-detect-chip${isConn ? ' is-configured' : ''}" data-detected-tab="${escHtml(id)}" title="${escHtml(isConn ? `${label} · Connected` : `Select ${label} to connect`)}">${isConn ? '<span class="status-dot status-dot-green" aria-hidden="true"></span>' : ''}<span>${escHtml(label)}</span>${isConn ? '<span class="detect-connected-tag">Connected</span>' : ''}</button>`;
    })
    .join('');

  const bulkBtn = canBulk
    ? `<button type="button" class="btn-primary btn-xs" data-connect-all-detected="1"${applyingAll ? ' disabled' : ''}>${iconSvg('plug')}<span>${applyingAll ? 'Connecting…' : `Connect All Detected (${unconnected.length})`}</span></button>`
    : '';

  return `<div class="detected-clients-head">
      <div class="detected-clients-meta">
        <span class="detected-clients-title"><span class="status-dot status-dot-green" aria-hidden="true"></span><strong>Detected on this computer</strong></span>
        <span class="mono-meta">${escHtml(summary)}</span>
      </div>
      ${bulkBtn}
    </div>
    <div class="detected-clients-pills">${pills}</div>`;
}

let diffCommentHandler = null;
let diffEventsBound = false;

function stripDiffPrefix(rawPath) {
  const clean = String(rawPath || '').trim().replace(/^"(.*)"$/, '$1');
  if (!clean || clean === '/dev/null') return '';
  return clean.replace(/^[ab]\//, '');
}

/**
 * Parse a unified diff patch into structured lines with file path and line numbers.
 */
export function parseDiffLines(patch, fallbackFile = 'diff', maxLines = 160) {
  const rawLines = String(patch || '').split('\n').slice(0, maxLines);
  let currentFile = String(fallbackFile || 'diff');
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  const out = [];

  for (const line of rawLines) {
    if (line.startsWith('diff --git ')) {
      const m = /^diff --git\s+(?:"?a\/(.+?)"?)\s+(?:"?b\/(.+?)"?)$/.exec(line);
      if (m) currentFile = m[2] || m[1] || currentFile;
      inHunk = false;
      out.push({ cls: 'meta', text: line, file: currentFile, line: null, commentable: false });
      continue;
    }
    if (line.startsWith('--- ')) {
      const p = stripDiffPrefix(line.slice(4).split('\t')[0]);
      if (p) currentFile = p;
      out.push({ cls: 'meta', text: line, file: currentFile, line: null, commentable: false });
      continue;
    }
    if (line.startsWith('+++ ')) {
      const p = stripDiffPrefix(line.slice(4).split('\t')[0]);
      if (p) currentFile = p;
      out.push({ cls: 'meta', text: line, file: currentFile, line: null, commentable: false });
      continue;
    }
    if (line.startsWith('@@')) {
      const m = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/.exec(line);
      if (m) {
        oldLine = Number(m[1]) || 1;
        newLine = Number(m[2]) || 1;
        inHunk = true;
      }
      out.push({ cls: 'hunk', text: line, file: currentFile, line: null, commentable: false });
      continue;
    }
    if (line.startsWith('+')) {
      const ln = inHunk ? newLine : null;
      if (inHunk) newLine += 1;
      out.push({ cls: 'add', text: line, file: currentFile, line: ln, commentable: Boolean(ln && ln > 0) });
      continue;
    }
    if (line.startsWith('-')) {
      const ln = inHunk ? oldLine : null;
      if (inHunk) oldLine += 1;
      out.push({ cls: 'del', text: line, file: currentFile, line: ln, commentable: Boolean(ln && ln > 0) });
      continue;
    }
    if (line.startsWith('\\ No newline')) {
      out.push({ cls: 'meta', text: line, file: currentFile, line: null, commentable: false });
      continue;
    }
    const ln = inHunk ? newLine : null;
    if (inHunk) {
      oldLine += 1;
      newLine += 1;
    }
    out.push({ cls: 'ctx', text: line, file: currentFile, line: ln, commentable: Boolean(ln && ln > 0) });
  }
  return out;
}

function removeDiffPopovers(scope) {
  if (!scope || typeof scope.querySelectorAll !== 'function') return;
  scope.querySelectorAll('[data-diff-popover]').forEach((el) => el.remove());
}

function openDiffCommentPopover(lineEl) {
  const box = lineEl.closest('.kitchen-diff-box');
  if (!box || typeof document === 'undefined') return;

  const existing = lineEl.nextElementSibling;
  if (existing && existing.matches('[data-diff-popover]')) {
    existing.remove();
    return;
  }
  removeDiffPopovers(box);

  const file = String(lineEl.dataset.diffFile || 'diff');
  const line = Number(lineEl.dataset.diffLine || 0);
  const lineText = String(lineEl.dataset.diffText || '');
  if (!(line > 0)) return;

  const form = document.createElement('form');
  form.className = 'diff-comment-popover';
  form.dataset.diffPopover = '1';
  form.dataset.diffFile = file;
  form.dataset.diffLine = String(line);
  form.dataset.diffText = lineText;

  const head = document.createElement('div');
  head.className = 'diff-comment-popover-head';
  const refCode = document.createElement('code');
  refCode.className = 'diff-comment-ref';
  refCode.textContent = `${file}:L${line}`;
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'ghost-icon-btn diff-comment-cancel';
  closeBtn.dataset.diffPopoverCancel = '1';
  closeBtn.setAttribute('aria-label', 'Cancel diff comment');
  closeBtn.textContent = '×';
  head.append(refCode, closeBtn);

  const row = document.createElement('div');
  row.className = 'diff-comment-popover-row';
  const input = document.createElement('input');
  input.type = 'text';
  input.name = 'comment';
  input.className = 'field-input compact diff-comment-input flex-1';
  input.maxLength = 400;
  input.autocomplete = 'off';
  input.placeholder = 'Review comment (optional — Enter to attach chip)…';
  input.setAttribute('aria-label', `Review comment for ${file} line ${line}`);
  const submitBtn = document.createElement('button');
  submitBtn.type = 'submit';
  submitBtn.className = 'btn-primary btn-xs';
  submitBtn.textContent = 'Attach chip';
  row.append(input, submitBtn);

  form.append(head, row);
  lineEl.insertAdjacentElement('afterend', form);
  input.focus();
}

function ensureDiffCommentDelegation() {
  if (diffEventsBound || typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
  diffEventsBound = true;

  const activateLine = (lineEl, instant) => {
    if (typeof diffCommentHandler !== 'function') return;
    const file = String(lineEl.dataset.diffFile || 'diff');
    const line = Number(lineEl.dataset.diffLine || 0);
    const lineText = String(lineEl.dataset.diffText || '');
    if (!(line > 0)) return;
    if (instant) {
      lineEl.classList.add('is-commented');
      diffCommentHandler({ file, line, lineText, comment: '' });
      return;
    }
    openDiffCommentPopover(lineEl);
  };

  document.addEventListener('click', (e) => {
    const target = e.target;
    if (!target || typeof target.closest !== 'function') return;

    const cancelBtn = target.closest('[data-diff-popover-cancel]');
    if (cancelBtn) {
      const pop = cancelBtn.closest('[data-diff-popover]');
      if (pop) pop.remove();
      return;
    }

    const lineEl = target.closest('.diff-line.is-commentable');
    if (lineEl && lineEl.closest('.kitchen-diff-box')) {
      activateLine(lineEl, Boolean(e.shiftKey));
    }
  });

  document.addEventListener('keydown', (e) => {
    const target = e.target;
    if (!target || typeof target.closest !== 'function') return;

    if (e.key === 'Escape') {
      const pop = target.closest('[data-diff-popover]');
      if (pop) {
        e.preventDefault();
        const prevLine = pop.previousElementSibling;
        pop.remove();
        if (prevLine && typeof prevLine.focus === 'function') prevLine.focus();
        return;
      }
    }

    if (e.key === 'Enter' || e.key === ' ') {
      const lineEl = target.closest('.diff-line.is-commentable');
      if (lineEl && lineEl === target && lineEl.closest('.kitchen-diff-box')) {
        e.preventDefault();
        activateLine(lineEl, Boolean(e.shiftKey));
      }
    }
  });

  document.addEventListener('submit', (e) => {
    const form = e.target?.closest?.('[data-diff-popover]');
    if (!form) return;
    e.preventDefault();
    const file = String(form.dataset.diffFile || 'diff');
    const line = Number(form.dataset.diffLine || 0);
    const lineText = String(form.dataset.diffText || '');
    const input = form.querySelector('input[name="comment"]');
    const comment = String(input?.value || '').trim();
    const prevLine = form.previousElementSibling;
    form.remove();
    if (prevLine && prevLine.classList) prevLine.classList.add('is-commented');
    if (typeof diffCommentHandler === 'function' && line > 0) {
      diffCommentHandler({ file, line, lineText, comment });
    }
  });
}

/**
 * Register a callback invoked when a user comments on or clicks a diff line.
 * Callback receives `{ file, line, lineText, comment }`.
 */
export function setDiffCommentHandler(fn) {
  diffCommentHandler = typeof fn === 'function' ? fn : null;
  if (diffCommentHandler) ensureDiffCommentDelegation();
}

/** Render a compact, CSP-safe unified diff preview for a managed agent run (with line review chips & safe Revert). */
export function renderRunDiff(diff, { runId = '' } = {}) {
  if (!diff || (!diff.patch && !(diff.files || []).length)) {
    return `<div class="kitchen-diff-box"><span class="mono-meta">No file changes captured for this run.</span></div>`;
  }
  const files = Array.isArray(diff.files) ? diff.files : [];
  const filesHtml = files
    .slice(0, 20)
    .map((f) => {
      const stats = f.untracked ? 'new' : `+${Number(f.added || 0)} -${Number(f.deleted || 0)}`;
      return `<button type="button" class="diff-file-pill" data-open-file="${escHtml(f.path)}" data-copy-text="${escHtml(f.path)}" title="Open ${escHtml(f.path)} in editor or copy path"><span>${escHtml(f.path)}</span><span class="mono-meta">${escHtml(stats)}</span></button>`;
    })
    .join('');

  const fallbackFile = files[0]?.path || 'diff';
  const parsed = diff.patch ? parseDiffLines(diff.patch, fallbackFile, 160) : [];
  const lines = parsed
    .map((entry) => {
      if (entry.commentable && entry.line) {
        const ref = `${entry.file}:L${entry.line}`;
        return `<div class="diff-line ${entry.cls} is-commentable" data-diff-file="${escHtml(entry.file)}" data-diff-line="${entry.line}" data-diff-text="${escHtml(entry.text)}" role="button" tabindex="0" title="Click to add review comment chip for ${escHtml(ref)} (Shift+click for instant chip)"><span class="diff-lineno">${entry.line}</span><span class="diff-code">${escHtml(entry.text || ' ')}</span><span class="diff-comment-hint" aria-hidden="true">+</span></div>`;
      }
      return `<div class="diff-line ${entry.cls}"><span class="diff-lineno"></span><span class="diff-code">${escHtml(entry.text || ' ')}</span></div>`;
    })
    .join('');

  const revertControl = diff.reverted_at
    ? `<span class="tag-pill">Reverted</span>`
    : runId && diff.patch && !diff.truncated
      ? `<button type="button" class="btn-danger btn-xs" data-revert-run-diff="${escHtml(runId)}" title="Dry-run check and reverse-apply this patch with git apply --reverse">Revert</button>`
      : '';
  return `<div class="kitchen-diff-box">
    <div class="kitchen-diff-head">
      <div class="kitchen-diff-head-row">
        <span class="mono-meta kitchen-diff-stats">${escHtml(`${files.length} file${files.length === 1 ? '' : 's'} · +${Number(diff.added || 0)} -${Number(diff.deleted || 0)}${diff.truncated ? ' (truncated)' : ''}`)}</span>
        ${revertControl}
      </div>
      <span class="diff-review-tip mono-meta">Click any line to attach review chip</span>
    </div>
    ${filesHtml ? `<div class="kitchen-diff-files">${filesHtml}</div>` : ''}
    ${lines ? `<div class="kitchen-diff-code" role="region" aria-label="Unified diff">${lines}</div>` : ''}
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
    return `<div class="empty-state compact"><p>Select an agent to inspect its runner and session.</p></div>`;
  }
  const c = managed?.config || null;
  const s = managed?.state || null;
  const hue = agentHueClass(agent.id);
  const rawStatus = liveRun?.status || (s?.budget_paused ? 'budget_paused' : s?.status) || agent.status || 'offline';
  const status = rawStatus === 'running' ? 'working' : rawStatus === 'waiting' ? 'listening' : rawStatus;
  const statusLabel = status === 'awaiting_approval' ? 'needs approval' : status === 'budget_paused' ? 'Budget paused' : status;
  const providerMeta = c ? (providerInfo?.providers || []).find((p) => p.id === c.provider) : null;

  const kitchenTitle = c
    ? PROVIDER_KITCHEN_LABEL[c.provider] || providerMeta?.label || c.provider
    : agent.client
      ? `Native app · ${agent.client}`
      : 'External MCP participant';

  const totalCost = runs.reduce((acc, r) => acc + (Number(r.cost_usd) || 0), 0);

  // Telemetry key-value specs
  const specs = [];
  specs.push(['Runner', kitchenTitle]);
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
    if (c.maxBudgetUsd > 0) specs.push(['Max budget', `$${Number(c.maxBudgetUsd).toFixed(2)} cap`]);
    if (totalCost >= 0.0001) specs.push(['Recent spend', `${fmtUsd(totalCost)} (${runs.length} ${runs.length === 1 ? 'run' : 'runs'})`]);
    const agentUsage = Array.isArray(usage?.by_agent) ? usage.by_agent.find((u) => u.agent_id === agent.id) : null;
    if (agentUsage) {
      if (agentUsage.daily_budget_usd != null || agentUsage.today_usd != null) {
        const capStr = agentUsage.daily_budget_usd != null ? ` / $${Number(agentUsage.daily_budget_usd).toFixed(2)} cap` : '';
        const todayStr = `${fmtUsd(agentUsage.today_usd) || '$0.00'}${capStr} (${agentUsage.today_runs || 0} today)`;
        specs.push(['Daily budget', todayStr]);
      }
      const spent = agentUsage.spent_usd ?? agentUsage.cost_usd ?? 0;
      const runCount = agentUsage.runs ?? agentUsage.turns ?? 0;
      const tokTotal = Number(agentUsage.input_tokens || 0) + Number(agentUsage.output_tokens || 0);
      if (tokTotal > 0 || runCount > 0) {
        const tokPart = tokTotal > 0 ? ` · ${fmtTokens(tokTotal)} tok` : '';
        specs.push([`${usage.days ? `${usage.days}d usage` : 'Workspace usage'}`, `${runCount} ${runCount === 1 ? 'run' : 'runs'} · ${fmtUsd(spent) || '$0.00'}${tokPart}`]);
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

  // Dedicated MCP Servers health panel for managed agents
  let mcpSection = '';
  if (c && s?.mcp) {
    const loads = Array.isArray(s.mcp.loads) ? s.mcp.loads : [];
    const offList = Array.isArray(s.mcp.off)
      ? s.mcp.off
      : Array.isArray(s.mcp.suppressed_non_hub)
        ? s.mcp.suppressed_non_hub
        : [];
    const failedSet = new Set((s.mcp.health?.failed || []).map((x) => String(typeof x === 'string' ? x : x?.name || '').toLowerCase()).filter(Boolean));
    const missingSet = new Set((s.mcp.health?.missing || []).map((x) => String(typeof x === 'string' ? x : x?.name || '').toLowerCase()).filter(Boolean));
    const items = [];
    for (const name of loads) {
      const low = String(name).toLowerCase();
      const cls = failedSet.has(low) ? 'is-failed' : missingSet.has(low) ? 'is-warn' : 'is-ok';
      const label = failedSet.has(low) ? 'Failed' : missingSet.has(low) ? 'Missing' : 'Connected';
      items.push(`<li class="mcp-health-item"><span class="mcp-status-dot ${cls}" aria-hidden="true"></span><span class="mcp-health-name">${escHtml(name)}</span><span class="mono-meta">${label}</span></li>`);
    }
    for (const f of s.mcp.health?.failed || []) {
      const name = typeof f === 'string' ? f : f?.name || '';
      if (!name || loads.some((l) => String(l).toLowerCase() === name.toLowerCase())) continue;
      const err = typeof f === 'object' && f?.error ? ` · ${f.error}` : '';
      items.push(`<li class="mcp-health-item"><span class="mcp-status-dot is-failed" aria-hidden="true"></span><span class="mcp-health-name">${escHtml(name)}</span><span class="mono-meta">Failed${escHtml(err.slice(0, 80))}</span></li>`);
    }
    for (const name of offList) {
      items.push(`<li class="mcp-health-item is-off"><span class="mcp-status-dot is-off" aria-hidden="true"></span><span class="mcp-health-name">${escHtml(name)}</span><span class="mono-meta">Off</span></li>`);
    }
    const notesHtml = Array.isArray(s.mcp.notes) && s.mcp.notes.length
      ? `<p class="mono-meta mcp-health-note">${escHtml(s.mcp.notes[0])}</p>`
      : '';
    const enableUserMcpBtn = !c.inheritUserMcp && (offList.length > 0 || Number(s.mcp.suppressed_count || 0) > 0)
      ? `<div class="mcp-health-actions"><button type="button" class="btn-secondary btn-xs" data-enable-user-mcp="${escHtml(agent.id)}">Enable Inherit User MCP (${offList.length || s.mcp.suppressed_count})</button></div>`
      : '';
    mcpSection = `<section class="kitchen-section">
      <h3 class="kitchen-sec-title">MCP Servers <span class="mono-meta">${loads.length} active${offList.length ? ` · ${offList.length} off` : ''}</span></h3>
      <ul class="mcp-health-list">${items.length ? items.join('') : '<li class="mono-meta">Hub MCP only</li>'}</ul>
      ${notesHtml}
      ${enableUserMcpBtn}
    </section>`;
  }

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
      const meta = [r.channel ? `#${r.channel}` : '', dur, cost, toks ? `${toks} tok` : '', formatRelativeTime(r.started_at || r.created_at)].filter(Boolean).join(' · ');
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
      const retryBtn = r.status === 'error'
        ? `<button type="button" class="tag-pill clickable" data-inspector-retry-run="${escHtml(r.id)}" title="Retry this failed turn">Retry</button>`
        : '';
      const diffHtml = selectedDiffRunId === r.id && selectedDiff ? renderRunDiff(selectedDiff, { runId: r.id }) : '';
      const outHtml = selectedOutputRunId === r.id && selectedOutput ? renderRunOutput(selectedOutput) : '';
      return `<li class="kitchen-list-item">
        <div class="kitchen-item-main">
          <div class="kitchen-run-top">
            <span class="tag-pill st-${escHtml(r.status === 'done' ? 'active' : r.status === 'error' ? 'blocked' : 'open')}">${escHtml(r.status)}</span>
            ${jump}
            ${retryBtn}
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
        <h3 class="kitchen-sec-title">Runner memory <span class="mono-meta">${memory.length}</span></h3>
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
                    <span class="mono-meta">${escHtml(r.agent_id === '*' ? 'all runners' : `@${r.agent_id}`)}</span>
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
    ${mcpSection}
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
