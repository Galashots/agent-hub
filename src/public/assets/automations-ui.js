// Hermes-Beating Memory Profiles (USER.md / MEMORY.md), Routines / Cron Inbox,
// Skills Manager, and Opt-In Telegram Messaging Bridge UI (Agent Hub v3.0)
// Pure, zero-dependency, strict-CSP safe renderers.
import { iconSvg } from './icons.js';
import { escHtml } from './markdown.js';
import { formatRelativeTime } from './views.js';

export const USER_PROFILE_LIMIT = 1500;
export const WORKSPACE_MEMORY_LIMIT = 2500;

const HOOK_EVENTS = [
  { id: 'on_turn_done', label: 'After agent turn completes' },
  { id: 'on_proposal', label: 'When a proposal is posted' },
  { id: 'on_lease_conflict', label: 'On file lease conflict (409)' },
  { id: 'on_budget_warn', label: 'On budget cap warning' },
];

/**
 * Render editable `USER.md` (About Me, 1,500 chars) or `MEMORY.md` (Workspace Memory, 2,500 chars)
 * profile panel inside `#memoryDialog`. Strictly CSP-safe using `<progress>` meters.
 */
export function renderMemoryProfileEditor({
  scope = 'user',
  content = '',
  updatedAt = '',
  diskPath = '',
  syncDisk = true,
  saving = false,
  uiMode = 'full',
} = {}) {
  const isUser = scope === 'user';
  const limit = isUser ? USER_PROFILE_LIMIT : WORKSPACE_MEMORY_LIMIT;
  const text = String(content || '');
  const len = text.length;
  const pct = Math.min(100, Math.round((len / limit) * 100));
  const meterCls = len > limit ? 'is-exceeded' : pct >= 85 ? 'is-warn' : '';
  const heading = isUser
    ? 'About Me (USER.md)'
    : uiMode === 'simple'
      ? 'Project Memory'
      : 'Workspace Memory (MEMORY.md)';
  const desc = isUser
    ? 'Your personal style, tone, and durable preferences. Injected as a frozen session-start snapshot across every connected AI app to keep prompt caching intact.'
    : 'Shared conventions, architecture notes, and facts for this workspace. Shared across all 35 connected MCP apps and built-in runners.';
  const placeholder = isUser
    ? 'e.g. Prefer concise answers with concrete examples. Ask before deleting files. Primary stack: TypeScript, Rust, Node.'
    : 'e.g. Run `npm test` before finishing changes. All UI modules must follow strict CSP with zero inline styles.';

  return `<form class="memory-profile-form" data-memory-profile-form="${escHtml(scope)}">
    <div class="memory-profile-head">
      <div>
        <h3 class="memory-profile-title">${escHtml(heading)}</h3>
        <p class="modal-desc tight">${escHtml(desc)}</p>
      </div>
      <div class="memory-profile-budget">
        <span class="mono-meta" data-profile-count="${escHtml(scope)}">${len} / ${limit} chars</span>
        <progress class="usage-meter ${meterCls}" data-profile-meter="${escHtml(scope)}" value="${pct}" max="100" aria-label="Character budget"></progress>
      </div>
    </div>
    <textarea class="field-textarea mono-input memory-profile-ta" name="content" rows="9" maxlength="${limit}" placeholder="${escHtml(placeholder)}" aria-label="${escHtml(heading)}">${escHtml(text)}</textarea>
    <div class="memory-profile-foot">
      <label class="check-row" data-dev-only="1">
        <input type="checkbox" name="syncDisk" ${syncDisk ? 'checked' : ''} />
        <span>Sync to disk${diskPath ? ` (<code>${escHtml(diskPath)}</code>)` : isUser ? ' (<code>USER.md</code>)' : ' (<code>.agent-hub/MEMORY.md</code>)'}</span>
      </label>
      <span class="flex-1"></span>
      ${updatedAt ? `<span class="mono-meta">Saved ${escHtml(formatRelativeTime(updatedAt))}</span>` : ''}
      <button type="submit" class="btn-primary btn-xs"${saving ? ' disabled' : ''}>${saving ? 'Saving…' : 'Save profile'}</button>
    </div>
  </form>`;
}

/**
 * Render the Full-mode Automations, Cron Inbox & Skills view (`#viewAutomations`).
 */
export function renderAutomationsView({
  activeTab = 'routines',
  automations = [],
  runs = [],
  skills = [],
  channels = [],
  agents = [],
  showCreateForm = false,
  showSkillForm = false,
  loading = false,
} = {}) {
  const activeRunsCount = (runs || []).length;
  const routinesCount = (automations || []).length;
  const skillsCount = (skills || []).length;

  const tabsHtml = `<div class="ledger-subtabs" role="tablist" aria-label="Routines and skills sections">
    <button type="button" class="ledger-subtab${activeTab === 'routines' ? ' active' : ''}" data-auto-tab="routines" role="tab" aria-selected="${activeTab === 'routines'}">
      <span>Routines</span>
      <span class="subtab-count">${routinesCount}</span>
    </button>
    <button type="button" class="ledger-subtab${activeTab === 'inbox' ? ' active' : ''}" data-auto-tab="inbox" role="tab" aria-selected="${activeTab === 'inbox'}">
      <span>Cron Inbox</span>
      <span class="subtab-count">${activeRunsCount}</span>
    </button>
    <button type="button" class="ledger-subtab${activeTab === 'skills' ? ' active' : ''}" data-auto-tab="skills" role="tab" aria-selected="${activeTab === 'skills'}">
      <span>Skills</span>
      <span class="subtab-count">${skillsCount}</span>
    </button>
  </div>`;

  let bodyHtml = '';

  if (activeTab === 'routines') {
    const chOptions = (channels || [])
      .filter((c) => !c.archived)
      .map((c) => `<option value="${escHtml(c.name)}">#${escHtml(c.display_name || c.name)}</option>`)
      .join('');
    const agentOptions = (agents || [])
      .map((a) => `<option value="${escHtml(a.config?.id || a.id)}">@${escHtml(a.config?.id || a.id)}</option>`)
      .join('');
    const hookOptions = HOOK_EVENTS.map((h) => `<option value="${escHtml(h.id)}">${escHtml(h.label)}</option>`).join('');

    const createForm = showCreateForm
      ? `<form class="create-panel" data-auto-create-form="1" autocomplete="off">
          <div class="form-grid two-col">
            <label class="field-label">
              <span>Routine name</span>
              <input class="field-input" name="name" type="text" required maxlength="80" placeholder="e.g. Nightly test check, Post-turn formatter" />
            </label>
            <label class="field-label">
              <span>Trigger type</span>
              <select class="field-select" name="trigger_type" data-auto-trigger-type="1">
                <option value="cron">Cron schedule</option>
                <option value="file_watch">File watch glob</option>
                <option value="hook">Workspace hook</option>
              </select>
            </label>
            <label class="field-label" data-auto-field-cron="1">
              <span>Cron expression (5-field)</span>
              <input class="field-input mono-input" name="cron_expr" type="text" placeholder="0 9 * * 1-5" />
            </label>
            <label class="field-label hidden" data-auto-field-watch="1">
              <span>Watch file glob</span>
              <input class="field-input mono-input" name="watch_glob" type="text" placeholder="src/**/*.mjs" />
            </label>
            <label class="field-label hidden" data-auto-field-hook="1">
              <span>Hook event</span>
              <select class="field-select" name="hook_event">${hookOptions}</select>
            </label>
            <label class="field-label">
              <span>Action mode</span>
              <select class="field-select" name="action_type" data-auto-action-type="1">
                <option value="agent">Agent Run (LLM turn)</option>
                <option value="command">No-Agent Script (zero-LLM stdout)</option>
              </select>
            </label>
            <label class="field-label">
              <span>Target room</span>
              <select class="field-select" name="channel">${chOptions || '<option value="general">#general</option>'}</select>
            </label>
            <label class="field-label" data-auto-field-agent="1">
              <span>Runner agent</span>
              <select class="field-select" name="agent_id">${agentOptions || '<option value="">Any enabled runner</option>'}</select>
            </label>
          </div>
          <label class="field-label" data-auto-field-prompt="1">
            <span>Prompt</span>
            <textarea class="field-textarea" name="prompt" rows="2" placeholder="Summarize overnight changes and flag failing checks."></textarea>
          </label>
          <label class="field-label hidden" data-auto-field-command="1">
            <span>Shell command (No-Agent script)</span>
            <input class="field-input mono-input" name="command" type="text" placeholder="npm test" />
          </label>
          <div class="form-actions">
            <label class="check-row"><input type="checkbox" name="worktree" /><span>Run in isolated worktree</span></label>
            <span class="flex-1"></span>
            <button type="button" class="btn-secondary btn-sm" data-auto-toggle-form="0">Cancel</button>
            <button type="submit" class="btn-primary btn-sm">Create Routine</button>
          </div>
        </form>`
      : '';

    const cards = (automations || []).length
      ? automations
          .map((a) => {
            const enabled = a.enabled !== 0 && a.enabled !== false;
            const triggerDesc =
              a.trigger_type === 'cron'
                ? `cron: ${a.cron_expr || 'manual'}`
                : a.trigger_type === 'file_watch' || a.trigger_type === 'watch'
                  ? `watch: ${a.watch_glob || '*'}`
                  : `hook: ${a.hook_event || 'on_turn_done'}`;
            const isScript = a.action_type === 'command' || a.action_type === 'script';
            const modeTag = isScript
              ? '<span class="tag-pill">No-Agent Script</span>'
              : `<span class="tag-pill tag-hub-tools">Agent${a.agent_id ? ` · @${escHtml(a.agent_id)}` : ''}</span>`;
            return `<article class="entry-row${enabled ? '' : ' is-archived'}" data-auto-id="${escHtml(a.id)}">
              <div class="entry-head">
                <div class="entry-title-group">
                  <span class="entry-title">${escHtml(a.name)}</span>
                  <code class="scope-path-chip">${escHtml(triggerDesc)}</code>
                </div>
                <div class="entry-badges">
                  ${modeTag}
                  ${a.channel ? `<span class="tag-pill">#${escHtml(a.channel)}</span>` : ''}
                  <span class="tag-pill ${enabled ? 'st-active' : ''}">${enabled ? 'Active' : 'Paused'}</span>
                </div>
              </div>
              <div class="entry-body">
                <div class="entry-detail-line mono-meta">${escHtml(isScript ? a.command || '' : a.prompt || '')}</div>
              </div>
              <div class="entry-foot">
                <div class="entry-meta-items">
                  ${a.last_run_at ? `<span>last run: ${escHtml(formatRelativeTime(a.last_run_at))}</span>` : '<span>never run</span>'}
                  ${a.next_run_at ? `<span>next: ${escHtml(formatRelativeTime(a.next_run_at))}</span>` : ''}
                </div>
                <div class="entry-actions">
                  <button type="button" class="btn-primary btn-xs" data-auto-run="${escHtml(a.id)}">${iconSvg('play')}<span>Run now</span></button>
                  <button type="button" class="btn-secondary btn-xs" data-auto-toggle-enabled="${escHtml(a.id)}" data-enabled="${enabled ? '1' : '0'}">${enabled ? 'Pause' : 'Enable'}</button>
                  <button type="button" class="btn-ghost-danger btn-xs" data-auto-delete="${escHtml(a.id)}">Delete</button>
                </div>
              </div>
            </article>`;
          })
          .join('')
      : `<div class="empty-state">
          <h3>No routines configured yet</h3>
          <p>Schedule recurring Cron jobs, file-watch checks, or deterministic workspace hooks. Supports both Agent runs and zero-LLM No-Agent scripts.</p>
          <div class="empty-state-actions">
            <button type="button" class="btn-primary btn-xs" data-auto-toggle-form="1">${iconSvg('plus')}<span>New Routine</span></button>
          </div>
        </div>`;

    bodyHtml = `<div class="pane-toolbar">
      <div class="toolbar-group"><span class="mono-meta">${routinesCount} ${routinesCount === 1 ? 'routine' : 'routines'}</span></div>
      <div class="toolbar-group">
        <button type="button" class="btn-secondary btn-xs" data-auto-refresh="1">${iconSvg('refresh')}<span>Refresh</span></button>
        <button type="button" class="btn-primary btn-sm" data-auto-toggle-form="${showCreateForm ? '0' : '1'}">${iconSvg('plus')}<span>New Routine</span></button>
      </div>
    </div>
    ${createForm}
    <div class="entry-list">${loading && !routinesCount ? '<p class="mono-meta">Loading routines…</p>' : cards}</div>`;
  } else if (activeTab === 'inbox') {
    const byId = new Map((automations || []).map((a) => [a.id, a]));
    const rows = (runs || []).length
      ? runs
          .map((r) => {
            const parent = byId.get(r.automation_id);
            const name = parent?.name || r.automation_name || r.automation_id || 'Routine';
            const stNorm = String(r.status || '').toLowerCase();
            const ok = stNorm === 'ok' || stNorm === 'done' || stNorm === 'success' || stNorm === 'succeeded' || stNorm === 'completed';
            const running = stNorm === 'running';
            const statusCls = ok ? 'st-active' : running ? 'st-working' : 'sev-high';
            const output = String(r.output || r.error || '').trim();
            return `<article class="entry-row">
              <div class="entry-head">
                <div class="entry-title-group">
                  <span class="entry-title">${escHtml(name)}</span>
                  ${r.trigger_source ? `<span class="mono-meta">${escHtml(r.trigger_source)}</span>` : ''}
                </div>
                <div class="entry-badges">
                  <span class="tag-pill ${statusCls}">${escHtml(r.status || 'done')}</span>
                  ${r.message_seq ? `<button type="button" class="tag-pill clickable" data-jump-seq="${Number(r.message_seq)}">#${Number(r.message_seq)}</button>` : ''}
                </div>
              </div>
              ${output ? `<div class="entry-body"><pre class="auto-run-output">${escHtml(output.slice(0, 1200))}</pre></div>` : ''}
              <div class="entry-foot">
                <div class="entry-meta-items">
                  <span>started ${escHtml(formatRelativeTime(r.started_at))}</span>
                  ${r.finished_at ? `<span>finished ${escHtml(formatRelativeTime(r.finished_at))}</span>` : ''}
                </div>
              </div>
            </article>`;
          })
          .join('')
      : `<div class="empty-state">
          <h3>Cron Inbox is quiet</h3>
          <p>Completed routine runs and No-Agent script outputs appear here as they run.</p>
        </div>`;

    bodyHtml = `<div class="pane-toolbar">
      <div class="toolbar-group"><span class="mono-meta">${activeRunsCount} recent ${activeRunsCount === 1 ? 'run' : 'runs'}</span></div>
      <div class="toolbar-group">
        <button type="button" class="btn-secondary btn-xs" data-auto-refresh="1">${iconSvg('refresh')}<span>Refresh</span></button>
      </div>
    </div>
    <div class="entry-list">${rows}</div>`;
  } else {
    // Skills tab
    const skillForm = showSkillForm
      ? `<form class="create-panel" data-skill-create-form="1" autocomplete="off">
          <div class="form-grid two-col">
            <label class="field-label">
              <span>Skill name / slash slug</span>
              <input class="field-input mono-input" name="name" type="text" required maxlength="64" placeholder="e.g. review-pr, security-checklist" />
            </label>
            <label class="field-label">
              <span>Short description</span>
              <input class="field-input" name="description" type="text" maxlength="160" placeholder="Shown in / autocomplete and MCP progressive disclosure" />
            </label>
          </div>
          <label class="field-label">
            <span>Skill prompt / instructions (supports <code>$ARGUMENTS</code>)</span>
            <textarea class="field-textarea mono-input" name="prompt" rows="4" required placeholder="Inspect the diff for edge cases and cite file:line. Target: $ARGUMENTS"></textarea>
          </label>
          <div class="form-actions">
            <button type="button" class="btn-secondary btn-sm" data-skill-toggle-form="0">Cancel</button>
            <button type="submit" class="btn-primary btn-sm">Save Skill</button>
          </div>
        </form>`
      : '';

    const skillCards = (skills || []).length
      ? skills
          .map((s) => {
            const src = String(s.source || 'workspace');
            const badgeLabel = src.includes('hermes')
              ? '~/.hermes'
              : src.includes('claude')
                ? '.claude'
                : src.includes('agents')
                  ? '~/.agents'
                  : src === 'db' || src === 'sqlite'
                    ? 'workspace db'
                    : '.agent-hub';
            const deletable = !src.includes('hermes') && !src.includes('agents') && s.readOnly !== true;
            const slug = s.id || s.slug || s.name;
            return `<article class="entry-row" data-skill-id="${escHtml(slug)}">
              <div class="entry-head">
                <div class="entry-title-group">
                  <code class="secret-name-code">/${escHtml(slug)}</code>
                  <span class="entry-title">${escHtml(s.name || slug)}</span>
                </div>
                <div class="entry-badges">
                  <span class="tag-pill">${escHtml(badgeLabel)}</span>
                </div>
              </div>
              <div class="entry-body">
                ${s.description ? `<div class="entry-detail-line">${escHtml(s.description)}</div>` : ''}
                ${s.prompt ? `<div class="entry-detail-line mono-meta">${escHtml(String(s.prompt).slice(0, 220))}${String(s.prompt).length > 220 ? '…' : ''}</div>` : ''}
              </div>
              <div class="entry-foot">
                <div class="entry-meta-items">
                  ${s.filePath ? `<span>${escHtml(s.filePath)}</span>` : ''}
                </div>
                <div class="entry-actions">
                  <button type="button" class="btn-primary btn-xs" data-skill-use="${escHtml(slug)}">Use in chat</button>
                  ${deletable ? `<button type="button" class="btn-ghost-danger btn-xs" data-skill-delete="${escHtml(slug)}">Delete</button>` : ''}
                </div>
              </div>
            </article>`;
          })
          .join('')
      : `<div class="empty-state">
          <h3>No skills discovered yet</h3>
          <p>Create reusable <code>SKILL.md</code> prompts or save any completed AI reply as a skill in one click. Skills in <code>.agent-hub/</code>, <code>.claude/</code>, and <code>~/.hermes/skills/</code> appear automatically.</p>
          <div class="empty-state-actions">
            <button type="button" class="btn-primary btn-xs" data-skill-toggle-form="1">${iconSvg('plus')}<span>Create Skill</span></button>
          </div>
        </div>`;

    bodyHtml = `<div class="pane-toolbar">
      <div class="toolbar-group"><span class="mono-meta">${skillsCount} ${skillsCount === 1 ? 'skill' : 'skills'} available via /</span></div>
      <div class="toolbar-group">
        <button type="button" class="btn-secondary btn-xs" data-auto-refresh="1">${iconSvg('refresh')}<span>Refresh</span></button>
        <button type="button" class="btn-primary btn-sm" data-skill-toggle-form="${showSkillForm ? '0' : '1'}">${iconSvg('plus')}<span>New Skill</span></button>
      </div>
    </div>
    ${skillForm}
    <div class="entry-list">${skillCards}</div>`;
  }

  return `${tabsHtml}${bodyHtml}`;
}

/**
 * Render the opt-in Telegram Bot Long-Polling Bridge card inside Settings → Push Webhooks / Bridges.
 */
export function renderTelegramBridgeCard({
  bridge = {},
  channels = [],
  testResult = null,
  saving = false,
  testing = false,
} = {}) {
  const cfg = bridge && typeof bridge === 'object' ? bridge : {};
  const enabled = Boolean(cfg.enabled);
  const hasToken = Boolean(cfg.has_token || cfg.hasToken || cfg.has_token_hint);
  const allowedChatIds = Array.isArray(cfg.allowedChatIds || cfg.allowed_chat_ids)
    ? (cfg.allowedChatIds || cfg.allowed_chat_ids).join(', ')
    : String(cfg.allowedChatIds || cfg.allowed_chat_ids || '');
  const defaultChannel = String(cfg.channel || cfg.default_channel || cfg.defaultChannel || 'general');
  const chOpts = (channels || [])
    .filter((c) => !c.archived)
    .map(
      (c) =>
        `<option value="${escHtml(c.name)}"${c.name === defaultChannel ? ' selected' : ''}>#${escHtml(c.display_name || c.name)}</option>`,
    )
    .join('');

  const resultHtml = testResult
    ? `<p class="test-result ${testResult.ok ? 'ok' : 'bad'}" aria-live="polite">${escHtml(testResult.message || (testResult.ok ? 'Telegram bot connected.' : 'Telegram test failed.'))}</p>`
    : '';

  return `<form class="settings-card" data-settings-telegram-form="1" autocomplete="off">
    <div class="settings-card-head">
      <div>
        <h3>Messaging Bridge: Telegram Bot</h3>
        <p class="mono-meta">Strictly opt-in (OFF by default). Uses long-polling (no public URL needed) so you can message @agents from Telegram and receive Cron Inbox digests.</p>
      </div>
      <label class="settings-switch">
        <input type="checkbox" name="enabled" ${enabled ? 'checked' : ''} />
        <span>${enabled ? 'Enabled' : 'Off'}</span>
      </label>
    </div>

    <div class="form-grid two-col">
      <label class="field-label">
        <span class="webhook-token-label">
          <span>Bot Token (from @BotFather)</span>
          ${hasToken ? '<span class="tag-pill st-active">Saved in keychain</span>' : ''}
        </span>
        <input class="field-input mono-input" type="password" name="token" autocomplete="new-password" placeholder="${hasToken ? 'Saved safely (leave blank to keep)' : '123456:ABC-DEF…'}" />
      </label>
      <label class="field-label">
        <span>Allowed Chat IDs (comma-separated, required)</span>
        <input class="field-input mono-input" type="text" name="allowedChatIds" value="${escHtml(allowedChatIds)}" placeholder="e.g. 123456789" />
      </label>
      <label class="field-label">
        <span>Default Room</span>
        <select class="field-select" name="channel">${chOpts || '<option value="general">#general</option>'}</select>
      </label>
    </div>

    ${resultHtml}

    <div class="form-actions">
      <button type="button" class="btn-secondary btn-xs" data-settings-test-telegram="1"${testing ? ' disabled' : ''}>${testing ? 'Testing…' : 'Test Bot'}</button>
      <button type="submit" class="btn-primary btn-xs"${saving ? ' disabled' : ''}>${saving ? 'Saving…' : 'Save Bridge'}</button>
    </div>
  </form>`;
}
