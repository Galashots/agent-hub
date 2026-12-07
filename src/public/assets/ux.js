// Pure daily-driver UX helpers (draft persistence, window title badges, textarea sizing,
// ArrowUp last-message lookup, safe 2-step delete arming) — unit-testable under Node.

export const DRAFTS_STORAGE_KEY = 'ahub_drafts_v1';
export const LAST_READ_STORAGE_KEY = 'ahub_last_read_v1';
export const MUTED_STORAGE_KEY = 'ahub_muted_v1';
export const ACTIVE_WORKSPACE_STORAGE_KEY = 'ahub_workspace_v1';
export const WORKSPACE_MODE_STORAGE_KEY = 'ahub_workspace_mode_v1';
export const RIGHT_PANEL_WIDTH_STORAGE_KEY = 'ahub_right_panel_w_v1';
export const SPLIT_MODE_STORAGE_KEY = 'ahub_split_mode_v1';
export const DESKTOP_SHELL_SESSION_KEY = 'ahub_desktop_shell_v1';
const MAX_SAVED_CHANNELS = 80;
const MAX_DRAFT_LENGTH = 12000;
const MAX_TRACKED_READ_CHANNELS = 160;

/**
 * Resolve Workspace Mode ('simple' | 'full') with smart defaults:
 * - Explicit saved preference ('simple' or 'full') always wins.
 * - Security preset or returning v2.x developer storage keys default to 'full'.
 * - Fresh general installs default to 'simple'.
 */
export function loadWorkspaceMode(storage, { preset = 'general' } = {}) {
  const hasGet = Boolean(storage && typeof storage.getItem === 'function');
  if (hasGet) {
    try {
      const saved = String(storage.getItem(WORKSPACE_MODE_STORAGE_KEY) || '').trim().toLowerCase();
      if (saved === 'simple' || saved === 'full') return saved;
    } catch {
      /* ignore storage errors */
    }
  }
  if (String(preset || 'general').trim().toLowerCase() === 'security') return 'full';
  if (hasGet) {
    try {
      const hasClaimsView = Boolean(storage.getItem('ahub_claims_view'));
      const hasLastRead = Boolean(storage.getItem(LAST_READ_STORAGE_KEY));
      if (hasClaimsView || hasLastRead) return 'full';
    } catch {
      /* ignore storage errors */
    }
  }
  return 'simple';
}

/**
 * Persist Workspace Mode ('simple' | 'full') safely to Web Storage.
 */
export function saveWorkspaceMode(storage, mode) {
  const next = String(mode || '').trim().toLowerCase() === 'full' ? 'full' : 'simple';
  if (storage && typeof storage.setItem === 'function') {
    try {
      storage.setItem(WORKSPACE_MODE_STORAGE_KEY, next);
    } catch {
      /* ignore storage errors */
    }
  }
  return next;
}

/**
 * Scope a channel storage key by workspace/session id so two sessions that both
 * contain a `#general` channel never overwrite each other's drafts, read cursors, or mute state.
 * The default workspace keeps bare channel keys for 100% backward compatibility.
 */
export function scopeChannelKey(channel, workspaceId = 'default') {
  const ch = String(channel || '').trim();
  if (!ch) return '';
  const ws = String(workspaceId || 'default').trim().toLowerCase() || 'default';
  if (ws === 'default' || ch.startsWith('ws:') || ch.startsWith(`${ws}__`)) return ch;
  return `ws:${ws}:${ch}`;
}

export function loadActiveWorkspace(storage, fallback = 'default') {
  if (!storage || typeof storage.getItem !== 'function') return fallback;
  try {
    const raw = String(storage.getItem(ACTIVE_WORKSPACE_STORAGE_KEY) || '').trim().toLowerCase();
    return raw && /^[a-z0-9][a-z0-9_-]{0,31}$/.test(raw) ? raw : fallback;
  } catch {
    return fallback;
  }
}

export function saveActiveWorkspace(storage, workspaceId) {
  const ws = String(workspaceId || 'default').trim().toLowerCase() || 'default';
  if (storage && typeof storage.setItem === 'function') {
    try {
      storage.setItem(ACTIVE_WORKSPACE_STORAGE_KEY, ws);
    } catch {
      /* ignore storage errors */
    }
  }
  return ws;
}

export function getChannelDraft(drafts = {}, channel = '', workspaceId = 'default') {
  const key = scopeChannelKey(channel, workspaceId);
  return key && typeof drafts?.[key] === 'string' ? drafts[key] : '';
}

export function getLastRead(lastReadMap = {}, channel = '', workspaceId = 'default') {
  const key = scopeChannelKey(channel, workspaceId);
  return key ? Number(lastReadMap?.[key] || 0) : 0;
}

export function isChannelMuted(mutedSet, channel = '', workspaceId = 'default') {
  const key = scopeChannelKey(channel, workspaceId);
  if (!key) return false;
  if (mutedSet instanceof Set) return mutedSet.has(key);
  if (Array.isArray(mutedSet)) return mutedSet.includes(key);
  return false;
}

/**
 * Format browser/desktop window title with live approval, attention, and unread counters.
 */
export function formatWindowTitle({ hubName = 'Agent Hub', approvals = 0, unread = 0, attention = 0 } = {}) {
  const base = String(hubName || 'Agent Hub').trim() || 'Agent Hub';
  const ap = Math.max(0, Number(approvals) || 0);
  const un = Math.max(0, Number(unread) || 0);
  const att = Math.max(0, Number(attention) || 0);
  if (att > 0 && ap === 0 && un === 0) return `(${att}) ${base}`;
  const count = Math.max(un, att);
  if (ap > 0 && count > 0) return `(!${ap} · ${count}) ${base}`;
  if (ap > 0) return `(!${ap}) ${base}`;
  if (count > 0) return `(${count}) ${base}`;
  return base;
}

/**
 * Safely read the per-channel draft map from a Web Storage-like object.
 */
export function loadDrafts(storage) {
  if (!storage || typeof storage.getItem !== 'function') return {};
  try {
    const raw = storage.getItem(DRAFTS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof k === 'string' && k && typeof v === 'string' && v.trim()) {
        out[k] = v.slice(0, MAX_DRAFT_LENGTH);
      }
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * Persist or clear a channel's composer draft, returning the updated map.
 */
export function saveChannelDraft(storage, channel, text, workspaceId = 'default') {
  const ch = scopeChannelKey(channel, workspaceId);
  const drafts = loadDrafts(storage);
  if (!ch) return drafts;
  const val = String(text ?? '');
  if (val.trim()) {
    // Re-insert so most-recently-edited channels stay last when pruning.
    delete drafts[ch];
    drafts[ch] = val.slice(0, MAX_DRAFT_LENGTH);
    const keys = Object.keys(drafts);
    while (keys.length > MAX_SAVED_CHANNELS) {
      delete drafts[keys.shift()];
    }
  } else {
    delete drafts[ch];
  }
  if (storage && typeof storage.setItem === 'function') {
    try {
      if (Object.keys(drafts).length === 0 && typeof storage.removeItem === 'function') {
        storage.removeItem(DRAFTS_STORAGE_KEY);
      } else {
        storage.setItem(DRAFTS_STORAGE_KEY, JSON.stringify(drafts));
      }
    } catch {
      /* storage quota or private mode */
    }
  }
  return drafts;
}

/**
 * Compute an auto-growing textarea `rows` count (CSP-safe: no inline style mutations).
 */
export function computeTextareaRows(text, { minRows = 2, maxRows = 8, charsPerLine = 72 } = {}) {
  const raw = String(text ?? '');
  if (!raw) return minRows;
  const lines = raw.split('\n');
  let visualRows = 0;
  for (const line of lines) {
    visualRows += Math.max(1, Math.ceil(line.length / charsPerLine));
  }
  return Math.min(maxRows, Math.max(minRows, visualRows));
}

/**
 * Find the most recent editable message sent by `sender` in the visible message list
 * (powers Slack/Discord-style ArrowUp-in-empty-composer quick edit).
 */
export function findLastEditableSeq(messages = [], sender = '') {
  const who = String(sender || '').trim().toLowerCase();
  if (!who || !Array.isArray(messages)) return null;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!m || m.deleted_at) continue;
    if (String(m.sender || '').toLowerCase() === who) return Number(m.seq);
  }
  return null;
}

/**
 * Check whether a message mentions `actor` (direct @mention, explicit `to`, or `@all`).
 */
export function messageMentionsActor(msg, actor) {
  const who = String(actor || '').trim().toLowerCase();
  if (!msg || !who) return false;
  if (msg.meta?.mention_all) return true;
  const mentions = Array.isArray(msg.mentions) ? msg.mentions : [];
  const to = Array.isArray(msg.to) ? msg.to : [];
  return [...mentions, ...to].some((id) => {
    const norm = String(id || '').toLowerCase();
    return norm === who || norm === '*' || norm === 'all';
  });
}

/**
 * Parse a `#123` jump query typed into the Command Palette.
 */
export function parseSeqJumpQuery(rawQuery) {
  const m = /^#\s*(\d{1,7})$/.exec(String(rawQuery || '').trim());
  return m ? Number(m[1]) : null;
}

/**
 * Return true when an event target is an interactive text-entry element where
 * single-key shortcuts (`?`, `/`) must not fire.
 */
export function isEditableTarget(el) {
  if (!el) return false;
  const tag = String(el.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  return false;
}

/**
 * Load per-channel last-read seq map from Web Storage.
 */
export function loadLastRead(storage) {
  if (!storage || typeof storage.getItem !== 'function') return {};
  try {
    const raw = storage.getItem(LAST_READ_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out = {};
    for (const [k, v] of Object.entries(parsed)) {
      const n = Number(v);
      if (typeof k === 'string' && k && Number.isFinite(n) && n > 0) {
        out[k] = Math.floor(n);
      }
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * Advance a channel's last-read seq cursor monotonically in Web Storage.
 */
export function saveLastRead(storage, channel, seq, workspaceId = 'default') {
  const rawCh = String(channel || '').trim();
  const ch = scopeChannelKey(rawCh, workspaceId);
  const n = Math.floor(Number(seq) || 0);
  const map = loadLastRead(storage);
  if (!ch || rawCh === 'all' || n <= 0) return map;
  if ((map[ch] || 0) >= n) return map;
  delete map[ch];
  map[ch] = n;
  const keys = Object.keys(map);
  while (keys.length > MAX_TRACKED_READ_CHANNELS) {
    delete map[keys.shift()];
  }
  if (storage && typeof storage.setItem === 'function') {
    try {
      storage.setItem(LAST_READ_STORAGE_KEY, JSON.stringify(map));
    } catch {
      /* ignore storage errors */
    }
  }
  return map;
}

/**
 * Return the seq of the first unread message in `messages` after `lastReadSeq`
 * authored by someone other than `currentActor`, or null if none.
 */
export function findFirstUnreadSeq(messages = [], lastReadSeq = 0, currentActor = '') {
  const cursor = Math.floor(Number(lastReadSeq) || 0);
  if (cursor <= 0 || !Array.isArray(messages) || !messages.length) return null;
  const me = String(currentActor || '').trim().toLowerCase();
  for (const m of messages) {
    if (!m || m.deleted_at) continue;
    if (Number(m.seq) <= cursor) continue;
    if (me && String(m.sender || '').toLowerCase() === me) continue;
    return Number(m.seq);
  }
  return null;
}

/**
 * Load the set of muted channel names from Web Storage.
 */
export function loadMutedChannels(storage) {
  if (!storage || typeof storage.getItem !== 'function') return new Set();
  try {
    const raw = storage.getItem(MUTED_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()));
  } catch {
    return new Set();
  }
}

/**
 * Toggle mute state for a single channel and persist cleanly.
 */
export function toggleMutedChannel(storage, channel, workspaceId = 'default') {
  const rawCh = String(channel || '').trim();
  const ch = scopeChannelKey(rawCh, workspaceId);
  const muted = loadMutedChannels(storage);
  if (!ch || rawCh === 'all') return muted;
  if (muted.has(ch)) muted.delete(ch);
  else muted.add(ch);
  if (storage && typeof storage.setItem === 'function') {
    try {
      if (muted.size === 0 && typeof storage.removeItem === 'function') {
        storage.removeItem(MUTED_STORAGE_KEY);
      } else {
        storage.setItem(MUTED_STORAGE_KEY, JSON.stringify([...muted].sort()));
      }
    } catch {
      /* ignore storage errors */
    }
  }
  return muted;
}

/**
 * Sum unread counts across unmuted channels only (muted rooms stay quiet in tab/all-channels badges).
 */
export function countUnmutedUnread(unreadByChannel = {}, mutedChannels = new Set()) {
  let total = 0;
  const isMuted = (ch) =>
    mutedChannels instanceof Set
      ? mutedChannels.has(ch)
      : Array.isArray(mutedChannels)
        ? mutedChannels.includes(ch)
        : false;
  for (const [ch, count] of Object.entries(unreadByChannel || {})) {
    if (isMuted(ch)) continue;
    total += Math.max(0, Number(count) || 0);
  }
  return total;
}

/**
 * Load/save drag-resized right panel width (`260..820px`) cleanly.
 */
export function loadRightPanelWidth(storage, fallback = 296) {
  if (!storage || typeof storage.getItem !== 'function') return fallback;
  try {
    const n = Number(storage.getItem(RIGHT_PANEL_WIDTH_STORAGE_KEY));
    if (Number.isFinite(n) && n >= 260 && n <= 820) return Math.round(n);
  } catch {
    /* ignore */
  }
  return fallback;
}

export function saveRightPanelWidth(storage, widthPx) {
  const clamped = Math.max(260, Math.min(820, Math.round(Number(widthPx) || 296)));
  if (storage && typeof storage.setItem === 'function') {
    try {
      storage.setItem(RIGHT_PANEL_WIDTH_STORAGE_KEY, String(clamped));
    } catch {
      /* ignore */
    }
  }
  return clamped;
}

/**
 * Load/save 2-pane Split View mode (`off` | `diff` | `terminal` | `room`).
 */
export function loadSplitMode(storage) {
  if (!storage || typeof storage.getItem !== 'function') return 'off';
  try {
    const v = String(storage.getItem(SPLIT_MODE_STORAGE_KEY) || '').trim();
    if (['off', 'diff', 'terminal', 'room'].includes(v)) return v;
  } catch {
    /* ignore */
  }
  return 'off';
}

export function saveSplitMode(storage, mode) {
  const next = ['off', 'diff', 'terminal', 'room'].includes(mode) ? mode : 'off';
  if (storage && typeof storage.setItem === 'function') {
    try {
      storage.setItem(SPLIT_MODE_STORAGE_KEY, next);
    } catch {
      /* ignore */
    }
  }
  return next;
}

/**
 * Detect Tauri / WebView2 Desktop shell reliably across reloads and redirects.
 * Persists `?desktop=1` or `AgentHubDesktop` UA into sessionStorage so reloads never register `/sw.js`.
 */
export function isDesktopShell(win = typeof window !== 'undefined' ? window : null) {
  if (!win) return false;
  let detected = Boolean(win.__TAURI_INTERNALS__ || win.__TAURI__);
  try {
    if (!detected && typeof win.navigator?.userAgent === 'string' && win.navigator.userAgent.includes('AgentHubDesktop')) {
      detected = true;
    }
  } catch {
    /* ignore */
  }
  try {
    if (!detected && typeof win.location?.search === 'string') {
      const params = new URLSearchParams(win.location.search);
      if (params.get('desktop') === '1') detected = true;
    }
  } catch {
    /* ignore */
  }
  try {
    const ss = win.sessionStorage;
    if (detected && ss && typeof ss.setItem === 'function') {
      ss.setItem(DESKTOP_SHELL_SESSION_KEY, '1');
    } else if (!detected && ss && typeof ss.getItem === 'function') {
      if (ss.getItem(DESKTOP_SHELL_SESSION_KEY) === '1') detected = true;
    }
  } catch {
    /* ignore */
  }
  return detected;
}

const MENTION_SCAN_RE = /(?:^|[^a-zA-Z0-9_.-])@([a-zA-Z][a-zA-Z0-9_-]{0,31})(?:#[A-Za-z0-9_-]{1,40})?\*?/g;

/**
 * Extract wakeable agent handles mentioned in a message.
 * A handle is wakeable if reachability knows it has a local CLI or managed runner
 * (even when Auto-Wake is off or its circuit breaker is open), or if a managed runner exists for it.
 */
export function extractWakeableMentions(msg, { reachability = null, managed = {}, defaultHuman = 'human' } = {}) {
  if (!msg || msg.deleted_at) return [];
  const senderLower = String(msg.sender || '').trim().toLowerCase();
  const humanLower = String(defaultHuman || 'human').trim().toLowerCase();
  const reachAgents = Array.isArray(reachability?.agents) ? reachability.agents : [];
  const reachById = new Map(reachAgents.filter((a) => a?.id).map((a) => [String(a.id).toLowerCase(), a]));

  const rawTargets = new Set();
  for (const id of Array.isArray(msg.mentions) ? msg.mentions : []) {
    const clean = String(id || '').trim().replace(/^@/, '').toLowerCase();
    if (clean) rawTargets.add(clean);
  }
  for (const id of Array.isArray(msg.to) ? msg.to : []) {
    const clean = String(id || '').trim().replace(/^@/, '').toLowerCase();
    if (clean) rawTargets.add(clean);
  }
  const stripped = String(msg.body || '').replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]+`/g, ' ');
  MENTION_SCAN_RE.lastIndex = 0;
  let m;
  while ((m = MENTION_SCAN_RE.exec(stripped)) !== null) {
    const clean = String(m[1] || '').toLowerCase();
    if (clean) rawTargets.add(clean);
  }

  const out = [];
  for (const id of rawTargets) {
    if (!id || id === senderLower || id === humanLower || id === 'system' || id === 'all' || id === 'everyone' || id === 'team' || id === '*') {
      continue;
    }
    const reach = reachById.get(id) || null;
    const managedEntry = managed && typeof managed === 'object' ? managed[id] : null;
    const wakeable = Boolean(
      reach?.cli_id ||
      reach?.managed_id ||
      reach?.state === 'auto_wake' ||
      (managedEntry && managedEntry.config?.enabled !== false),
    );
    if (wakeable) {
      out.push(reach?.id || id);
    }
  }
  return out;
}

/**
 * Determine which wakeable @mentioned agents on a human message have not replied or started a run
 * after `nudgeDelayMs` (default 6s) and are not already showing an active wake chip.
 */
export function findUnansweredWakeTargets(
  msg,
  {
    messages = [],
    liveRuns = [],
    wakeStatusForSeq = null,
    reachability = null,
    channelRoster = null,
    managed = {},
    defaultHuman = 'human',
    currentSender = '',
    nowMs = Date.now(),
    nudgeDelayMs = 6000,
    maxAgeMs = 30 * 60 * 1000,
  } = {},
) {
  if (!msg || msg.deleted_at || !msg.seq) return [];
  const senderLower = String(msg.sender || '').trim().toLowerCase();
  const humanLower = String(defaultHuman || 'human').trim().toLowerCase();
  const actorLower = String(currentSender || '').trim().toLowerCase();
  // Only show the fallback Wake button on human-authored messages.
  if (!senderLower || (senderLower !== humanLower && (!actorLower || senderLower !== actorLower))) return [];
  if (['status', 'alert'].includes(String(msg.kind || '').toLowerCase())) return [];

  const createdMs = Date.parse(msg.created_at || '');
  if (Number.isNaN(createdMs)) return [];
  const ageMs = nowMs - createdMs;
  if (ageMs < nudgeDelayMs || ageMs > maxAgeMs) return [];

  const targets = extractWakeableMentions(msg, { reachability, managed, defaultHuman });
  if (!targets.length) return [];

  const seqNum = Number(msg.seq);
  const channel = String(msg.channel || '');
  const repliedAgents = new Set();
  for (const other of Array.isArray(messages) ? messages : []) {
    if (!other || other.deleted_at) continue;
    if (channel && other.channel && other.channel !== channel) continue;
    if (Number(other.seq) > seqNum || Number(other.reply_to) === seqNum) {
      const s = String(other.sender || '').trim().toLowerCase();
      if (s) repliedAgents.add(s);
    }
  }

  const runningAgents = new Set();
  for (const run of Array.isArray(liveRuns) ? liveRuns : []) {
    if (!run || !run.agent) continue;
    if (channel && run.channel && run.channel !== channel) continue;
    if (['running', 'queued', 'starting', 'awaiting_approval'].includes(String(run.status || 'running').toLowerCase())) {
      runningAgents.add(String(run.agent).trim().toLowerCase());
    }
  }

  const activeWakeSet = new Set();
  if (wakeStatusForSeq instanceof Map) {
    for (const [k, v] of wakeStatusForSeq.entries()) {
      if (v && ['grace', 'waking', 'failed'].includes(String(v.phase || '').toLowerCase())) {
        activeWakeSet.add(String(k).toLowerCase());
      }
    }
  } else if (wakeStatusForSeq && typeof wakeStatusForSeq === 'object') {
    for (const [k, v] of Object.entries(wakeStatusForSeq)) {
      if (v && ['grace', 'waking', 'failed'].includes(String(v.phase || '').toLowerCase())) {
        activeWakeSet.add(String(k).toLowerCase());
      }
    }
  }

  const effectiveRosterRaw =
    channelRoster && (!channel || !channelRoster.channel || channelRoster.channel === channel)
      ? channelRoster
      : reachability?.channel_roster && (!channel || !reachability.channel_roster.channel || reachability.channel_roster.channel === channel)
        ? reachability.channel_roster
        : null;
  const rosterRestricted = Boolean(effectiveRosterRaw?.restricted);

  return targets.filter((id) => {
    const low = String(id).toLowerCase();
    if (repliedAgents.has(low) || runningAgents.has(low) || activeWakeSet.has(low)) return false;
    if (effectiveRosterRaw || reachability) {
      const mEntry = managed && typeof managed === 'object' ? managed[id] || managed[low] : null;
      const mem = getAgentChannelMembership(id, {
        channelRoster: effectiveRosterRaw,
        reachability,
        channel,
        role: mEntry?.config?.role || '',
      });
      if (mem === 'kicked') return false;
      if (rosterRestricted && mem !== 'member') return false;
    }
    return true;
  });
}

/**
 * Normalize a per-channel AI roster payload (from GET /api/channels/:ch/members,
 * SSE channel_members_updated / channel_roster_updated, or GET /api/agents/reachability?channel=).
 * Supports both legacy string[] and v3.0.3 enriched object[] entries in `available`.
 */
export function normalizeChannelRoster(raw, fallbackChannel = '') {
  const ch = String(raw?.channel || fallbackChannel || '').trim();
  const normId = (item) => {
    const val = item && typeof item === 'object' ? (item.id ?? item.agent_id ?? item.agent ?? '') : item;
    return String(val || '').trim().replace(/^@/, '').toLowerCase();
  };
  const normList = (arr) => {
    if (!Array.isArray(arr)) return [];
    const seen = new Set();
    const out = [];
    for (const item of arr) {
      const id = normId(item);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
    return out;
  };
  const extractAvailableDetails = (arr) => {
    if (!Array.isArray(arr)) return null;
    const byId = {};
    for (const item of arr) {
      if (!item || typeof item !== 'object') continue;
      const id = normId(item);
      if (!id || byId[id]) continue;
      byId[id] = {
        id,
        label: String(item.label || item.display_name || id),
        state: String(item.state || ''),
        membership: String(item.membership || 'default'),
        online: typeof item.online === 'boolean' ? item.online : null,
        status: String(item.status || ''),
        external_app: Boolean(item.external_app),
        managed: Boolean(item.managed),
        auth_paused: Boolean(item.auth_paused),
        last_seen: item.last_seen || null,
      };
    }
    return Object.keys(byId).length ? byId : null;
  };
  const availableIds = Array.isArray(raw?.available) ? normList(raw.available) : null;
  let availableDetails = extractAvailableDetails(raw?.available);
  if (!availableDetails && raw?.available_details && typeof raw.available_details === 'object') {
    const allowed = availableIds ? new Set(availableIds) : null;
    const carried = {};
    for (const [k, v] of Object.entries(raw.available_details)) {
      if (!v || typeof v !== 'object') continue;
      const id = normId(k);
      if (!id || (allowed && !allowed.has(id))) continue;
      carried[id] = { ...v, id };
    }
    if (Object.keys(carried).length) availableDetails = carried;
  }
  const rawOffline = raw?.offline_count;
  const offlineCount =
    typeof rawOffline === 'number' && Number.isFinite(rawOffline) && rawOffline >= 0
      ? Math.floor(rawOffline)
      : null;
  return {
    channel: ch,
    workspace_id: String(raw?.workspace_id || '').trim() || 'default',
    restricted: Boolean(raw?.restricted),
    members: normList(raw?.members),
    kicked: normList(raw?.kicked),
    effective_all: Array.isArray(raw?.effective_all) ? normList(raw.effective_all) : null,
    available: availableIds,
    available_details: availableDetails,
    offline_count: offlineCount,
  };
}

/**
 * Resolve an agent's membership state ('kicked' | 'member' | 'default') in a channel.
 * Matches backend channel_members semantics (checking role alias when provided and legacy excluded_channels).
 */
export function getAgentChannelMembership(
  agentId,
  { channelRoster = null, reachability = null, channel = '', agent = null, role = '' } = {},
) {
  const low = String(agentId || '').trim().replace(/^@/, '').toLowerCase();
  if (!low) return 'default';
  const roleLow = String(role || agent?.metadata?.role || '').trim().toLowerCase();
  const ch = String(channel || channelRoster?.channel || reachability?.channel_roster?.channel || '').trim();

  const effectiveRaw =
    channelRoster && (!ch || !channelRoster.channel || channelRoster.channel === ch)
      ? channelRoster
      : reachability?.channel_roster && (!ch || !reachability.channel_roster.channel || reachability.channel_roster.channel === ch)
        ? reachability.channel_roster
        : null;
  const roster = effectiveRaw ? normalizeChannelRoster(effectiveRaw, ch) : null;

  if (ch && Array.isArray(agent?.metadata?.excluded_channels) && agent.metadata.excluded_channels.includes(ch)) {
    return 'kicked';
  }
  if (roster) {
    // Exact-ID overrides always win over role aliases (matches server & RunnerManager).
    if (roster.kicked.includes(low)) return 'kicked';
    if (roster.members.includes(low)) return 'member';
    // Only inherit role-level kick when the instance has no explicit override;
    // never auto-invite a separate managed instance via role alias under restricted=true.
    if (roleLow && roleLow !== low && roster.kicked.includes(roleLow)) return 'kicked';
    return 'default';
  }
  const reachAgents = Array.isArray(reachability?.agents) ? reachability.agents : [];
  const reachEntry = reachAgents.find((r) => r?.id && String(r.id).toLowerCase() === low) || null;
  if (reachEntry?.membership === 'kicked') return 'kicked';
  if (reachEntry?.membership === 'member') return 'member';
  return 'default';
}

/**
 * Determine whether an agent is active in a room under the active channel roster policy.
 * Cold local CLIs (detected via Auto-Wake but not connected/managed) only count as "in room"
 * once explicitly added, matching backend safe-@all enforcement.
 */
export function isAgentInChannelRoom(
  agentId,
  { channelRoster = null, reachability = null, channel = '', agent = null, role = '', isColdCli = false } = {},
) {
  const ch = String(channel || channelRoster?.channel || reachability?.channel_roster?.channel || '').trim();
  const effectiveRaw =
    channelRoster && (!ch || !channelRoster.channel || channelRoster.channel === ch)
      ? channelRoster
      : reachability?.channel_roster && (!ch || !reachability.channel_roster.channel || reachability.channel_roster.channel === ch)
        ? reachability.channel_roster
        : null;
  const restricted = Boolean(effectiveRaw?.restricted);
  const membership = getAgentChannelMembership(agentId, { channelRoster: effectiveRaw, reachability, channel: ch, agent, role });
  if (membership === 'kicked') return false;
  if (restricted) return membership === 'member';
  if (isColdCli) return membership === 'member';
  return true;
}

export { SLASH_COMMANDS, matchSlashCommands, parseSlashCommand } from './slash.js';

function normAgentList(arr) {
  if (!Array.isArray(arr)) return [];
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    const clean = String(item || '').trim().replace(/^@/, '').toLowerCase();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

/**
 * Extract normalized Blind Compare round metadata from a prompt message, or null if not a blind round.
 */
export function getBlindRound(msg) {
  const raw = msg?.meta?.blind_round;
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || '').trim();
  const targets = normAgentList(raw.targets);
  if (!id || targets.length < 2) return null;
  const submitted = normAgentList(raw.submitted);
  const status = String(raw.status || 'sealed').toLowerCase() === 'revealed' ? 'revealed' : 'sealed';
  return {
    id,
    targets,
    submitted,
    status,
    created_at: raw.created_at || null,
    revealed_at: raw.revealed_at || null,
    revealed_by: raw.revealed_by || null,
  };
}

/**
 * Return the ordered compare target list for either a blind compare round or a standard /compare prompt.
 */
export function getCompareTargets(msg) {
  const blind = getBlindRound(msg);
  if (blind) return blind.targets;
  const raw = msg?.meta?.compare?.agents;
  return normAgentList(raw);
}

/**
 * Build the 1-click composer prompt to cross-check revealed blind answers.
 */
export function buildBlindCrosscheckPrompt(targets = []) {
  const rawList = Array.isArray(targets) ? targets : String(targets || '').split(',');
  const list = normAgentList(rawList);
  const lead = list.length ? `${list.map((t) => `@${t}`).join(' ')} ` : '';
  return `${lead}Compare the blind answers above, call out where you disagree, and check which reasoning holds.`;
}

/**
 * Reconcile a `blind_round_updated`, `blind_round_revealed`, or `/api/blind/:id/reveal` payload
 * into an existing message array without mutating entries in place.
 */
export function mergeBlindRoundIntoMessages(messages = [], payload = {}, { revealed = false } = {}) {
  const list = Array.isArray(messages) ? messages : [];
  const prompt = payload?.prompt && Number(payload.prompt.seq) > 0 ? payload.prompt : null;
  const replyList = Array.isArray(payload?.replies)
    ? payload.replies.filter((r) => r && Number(r.seq) > 0)
    : payload?.reply && Number(payload.reply.seq) > 0
      ? [payload.reply]
      : [];
  const rawRound = payload?.round || prompt?.meta?.blind_round || null;
  const roundId = String(rawRound?.id || payload?.round_id || payload?.id || '').trim();
  const isRevealed = Boolean(
    revealed ||
      payload?.revealed ||
      String(rawRound?.status || '').toLowerCase() === 'revealed' ||
      String(prompt?.meta?.blind_round?.status || '').toLowerCase() === 'revealed',
  );
  const bySeq = new Map();
  if (prompt) bySeq.set(Number(prompt.seq), prompt);
  for (const r of replyList) bySeq.set(Number(r.seq), r);

  let changed = false;
  const next = list.map((m) => {
    if (!m) return m;
    const seqNum = Number(m.seq);
    if (bySeq.has(seqNum)) {
      changed = true;
      const incoming = bySeq.get(seqNum);
      if (prompt && seqNum === Number(prompt.seq) && replyList.length > Number(incoming.reply_count || 0)) {
        return { ...incoming, reply_count: Math.max(Number(incoming.reply_count || 0), replyList.length) };
      }
      return incoming;
    }
    if (roundId && m.meta?.blind_round?.id === roundId) {
      changed = true;
      const nextRound = {
        ...m.meta.blind_round,
        ...(rawRound && typeof rawRound === 'object' ? rawRound : {}),
        ...(isRevealed ? { status: 'revealed' } : {}),
      };
      const nextReplyCount = Math.max(
        Number(m.reply_count || 0),
        replyList.length,
        Array.isArray(nextRound.submitted) ? nextRound.submitted.length : 0,
      );
      return {
        ...m,
        reply_count: nextReplyCount,
        meta: {
          ...m.meta,
          blind_round: nextRound,
        },
      };
    }
    if (roundId && isRevealed && m.meta?.blind_round_id === roundId && m.meta?.blind_sealed === true) {
      changed = true;
      return {
        ...m,
        meta: {
          ...m.meta,
          blind_sealed: false,
        },
      };
    }
    return m;
  });

  return {
    messages: next,
    changed,
    roundId,
    promptSeq: prompt ? Number(prompt.seq) : null,
  };
}

/**
 * Format a file-lease expiry timestamp into a live countdown label + semantic tone.
 * - No expiry -> { text: 'No expiry', tone: 'neutral' }
 * - <= 0ms remaining -> { text: 'Expired', tone: 'expired' }
 * - < 15m remaining -> { text: 'Expires in <N>m', tone: 'soon' } (min 1m)
 * - < 60m remaining -> { text: 'Expires in <N>m', tone: 'ok' }
 * - >= 60m remaining -> { text: 'Expires in <H>h <M>m', tone: 'ok' } (or '<H>h' when M === 0)
 */
export function formatLeaseExpiry(expiresAt, nowMs = Date.now()) {
  if (expiresAt === null || expiresAt === undefined || expiresAt === '') {
    return { text: 'No expiry', tone: 'neutral' };
  }
  const expMs =
    typeof expiresAt === 'number'
      ? expiresAt
      : expiresAt instanceof Date
        ? expiresAt.getTime()
        : Date.parse(String(expiresAt).trim());
  if (!Number.isFinite(expMs)) {
    return { text: 'No expiry', tone: 'neutral' };
  }
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const diffMs = expMs - now;
  if (diffMs <= 0) {
    return { text: 'Expired', tone: 'expired' };
  }
  if (diffMs < 15 * 60000) {
    const mins = Math.max(1, Math.floor(diffMs / 60000));
    return { text: `Expires in ${mins}m`, tone: 'soon' };
  }
  if (diffMs < 60 * 60000) {
    const mins = Math.floor(diffMs / 60000);
    return { text: `Expires in ${mins}m`, tone: 'ok' };
  }
  const totalMins = Math.floor(diffMs / 60000);
  const hours = Math.floor(totalMins / 60);
  const remMins = totalMins % 60;
  return {
    text: remMins === 0 ? `Expires in ${hours}h` : `Expires in ${hours}h ${remMins}m`,
    tone: 'ok',
  };
}
