// Participant identity for a room that mixes managed agents and external (MCP-connected) agents.
//
// Rules (docs/APP-PLAN.md §3a):
// - One namespace. A handle (the @name) belongs to exactly one participant: an external agent, a managed
//   instance, or a role. New managed instances may only take a handle nobody holds.
// - A managed instance also has an immutable `uid` that is never reused. Provider sessions, private memory
//   and run history are keyed by uid, so a later agent that reuses a retired handle starts fresh.
// - A role groups managed instances: `@role` goes to one instance (least busy), `@role*` to all of them,
//   `@instance` to exactly one. When an external participant already owns the role's name, that exact
//   identity wins and `@role` is not routed to managed instances.
import crypto from 'node:crypto';
import { normalizeAgentWithAliases } from '../config.mjs';

export const RESERVED_HANDLES = new Set(['human', 'system', 'all', 'everyone', 'team', 'user', 'me', 'owner']);

export function newInstanceUid() {
  return `ins_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

/**
 * An external roster row is an unclaimed placeholder when it was seeded from config, never posted,
 * holds no active claim and is not listening right now. Placeholders can be taken by a managed agent.
 */
export function isUnclaimedPlaceholder(db, row, activeWaiters = new Set()) {
  if (!row?.metadata?.placeholder) return false;
  if (activeWaiters.has(row.id)) return false;
  const posted = db.db.prepare('SELECT 1 FROM messages WHERE sender = ? LIMIT 1').get(row.id);
  if (posted) return false;
  const claim = db.db.prepare("SELECT 1 FROM claims WHERE owner = ? AND status = 'active' LIMIT 1").get(row.id);
  return !claim;
}

/**
 * Who holds `handle`? Returns { free, kind, detail }.
 * kind: reserved | alias | external | managed | retired | role | placeholder | free
 * `managed` is a Map(handle -> config) of current managed instances.
 */
export function handleStatus(handle, { db, aliases, defaultHuman, managed, activeWaiters = new Set() }) {
  const h = String(handle || '').toLowerCase();
  if (RESERVED_HANDLES.has(h) || h === defaultHuman) return { free: false, kind: 'reserved', detail: `@${h} is reserved` };
  // Allow `agy` as a first-class Antigravity CLI handle even if legacy aliases map agy -> gemini
  const target = h === 'agy' ? 'agy' : normalizeAgentWithAliases(h, aliases);
  if (target !== h) return { free: false, kind: 'alias', detail: `@${h} is an alias of @${target}` };
  if (managed.has(h)) return { free: false, kind: 'managed', detail: `@${h} is a managed agent here` };
  for (const cfg of managed.values()) {
    if (cfg.role === h) return { free: false, kind: 'role', detail: `@${h} is the role of managed agent @${cfg.id}` };
  }
  const row = db.getAgent(h);
  if (row) {
    if (
      (row.metadata?.instance_uid && row.metadata?.managed === false) ||
      row.metadata?.retired_at ||
      row.metadata?.removed_at
    ) {
      return { free: false, kind: 'retired', detail: `@${h} belonged to a deleted or removed agent; pass reclaim to reuse the name with a fresh identity` };
    }
    if (isUnclaimedPlaceholder(db, row, activeWaiters)) return { free: true, kind: 'placeholder', detail: `@${h} is an unused roster placeholder` };
    return { free: false, kind: 'external', detail: `@${h} is already used by a connected agent (${row.client || 'mcp'})` };
  }
  return { free: true, kind: 'free', detail: '' };
}

/** First free handle among base, base-2, base-3… */
export function suggestHandle(base, isFree) {
  const clean = String(base || 'agent').toLowerCase().replace(/[^a-z0-9_-]/g, '').replace(/^[^a-z]+/, '') || 'agent';
  if (isFree(clean)) return clean;
  for (let i = 2; i < 100; i++) {
    const cand = `${clean.slice(0, 28)}-${i}`;
    if (isFree(cand)) return cand;
  }
  return `${clean.slice(0, 20)}-${crypto.randomUUID().slice(0, 6)}`;
}

/**
 * Role mentions in a message body: `@role` (one instance) and `@role*` (every instance).
 * Code spans are ignored, like extractMentions does. Only names in `roles` are returned.
 */
export function parseRoleMentions(text, roles) {
  const one = new Set();
  const all = new Set();
  if (!text || !roles.size) return { one, all };
  const stripped = String(text).replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]+`/g, ' ');
  // `(?![…#])`: a qualified @role#instance is resolved by extractMentions, never as a bare role.
  const re = /(?:^|[^a-zA-Z0-9_.-])@([a-zA-Z][a-zA-Z0-9_-]{0,31})(\*)?(?![a-zA-Z0-9_#-])/g;
  let m;
  while ((m = re.exec(stripped)) !== null) {
    const name = m[1].toLowerCase();
    if (!roles.has(name)) continue;
    if (m[2]) all.add(name);
    else one.add(name);
  }
  return { one, all };
}
