// Pure daily-driver UX helpers (draft persistence, window title badges, textarea sizing,
// ArrowUp last-message lookup, safe 2-step delete arming) — unit-testable under Node.

export const DRAFTS_STORAGE_KEY = 'ahub_drafts_v1';
const MAX_SAVED_CHANNELS = 40;
const MAX_DRAFT_LENGTH = 12000;

/**
 * Format browser/desktop window title with live approval and unread counters.
 */
export function formatWindowTitle({ hubName = 'Agent Hub', approvals = 0, unread = 0 } = {}) {
  const base = String(hubName || 'Agent Hub').trim() || 'Agent Hub';
  const ap = Math.max(0, Number(approvals) || 0);
  const un = Math.max(0, Number(unread) || 0);
  if (ap > 0 && un > 0) return `(!${ap} · ${un}) ${base}`;
  if (ap > 0) return `(!${ap}) ${base}`;
  if (un > 0) return `(${un}) ${base}`;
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
export function saveChannelDraft(storage, channel, text) {
  const ch = String(channel || '').trim();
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
