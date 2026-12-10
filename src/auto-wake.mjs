/**
 * Always-Reachable @mention Auto-Wake & Live Push Engine (v3.0.3).
 *
 * 4-Layer Dispatch Architecture:
 *   P1: Active `hub_wait` waiter OR already-configured enabled managed runner -> no duplicate wake.
 *   P2: Active live push channel (`claude/channel` SSE subscriber or `hook-watch` asyncRewake) ->
 *       pushes immediately over SSE; cancels fallback if ACK/read/post arrives within `grace_ms`.
 *   P3: Turn-boundary HTTP hooks (`POST /api/hooks/claude`, `POST /api/hooks/antigravity`) ->
 *       <2ms pull of unread @mentions with atomic per-session watermark & Stop loop cap.
 *   P4: Universal Auto-Wake Fallback -> after `grace_ms`, reuses or creates a managed runner for
 *       the detected local CLI (`approvalMode: 'auto_safe'` where supported) and dispatches cleanly.
 *
 * Anti-Loop & Safety Guards:
 *   - Single-flight mutex + debounce per target agent (coalesces mention bursts into 1 turn).
 *   - Monotonic `last_woken_seq` watermark per (workspace, channel, agent).
 *   - Never re-wakes on self-mentions, system/status/alert messages, or already-claimed seqs.
 *   - Autonomous agent-to-agent bounce cap (`max_hops = 6`, reset on human messages).
 *   - Minimum cold-wake cooldown (`5000ms`) per agent.
 *   - Circuit breaker opening after 3 consecutive failed/empty wakes (reset by manual wake or config toggle).
 *   - Persisted config in `<dataDir>/auto-wake.json`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { normalizeAgent, normalizeChannel, nowIso } from './config.mjs';
import { resolveCommand } from './runners/env.mjs';
import { PROVIDERS } from './runners/schema.mjs';
import { detectWorktreeKey } from './worktrees.mjs';

export const DEFAULT_AUTO_WAKE_CONFIG = Object.freeze({
  enabled: true,
  grace_ms: 2500,
  max_hops: 6,
  per_agent: {},
});

const DEFAULT_COOLDOWN_MS = 5000;
const CIRCUIT_BREAKER_THRESHOLD = 3;
const CLI_DETECT_CACHE_TTL_MS = 30_000;
const MAX_STOP_CONTINUATIONS = 2;
const MAX_HOOK_CONTEXT_CHARS = 6000;
const PRE_TOOL_EDIT_RE = /^(Edit|Write|MultiEdit|NotebookEdit)$/i;
const CURSOR_PRE_TOOL_EDIT_RE = /^(Write|Edit|StrReplace|MultiEdit|Delete|NotebookEdit|edit_file|write_file|delete_file)$/i;
const PRE_TOOL_PATH_KEYS = ['file_path', 'path', 'target_file', 'file', 'notebook_path'];

function normalizePurePath(raw) {
  const s = String(raw || '').trim().replace(/\\/g, '/');
  if (!s) return '';
  const winDrive = /^([a-zA-Z]):(\/.*)?$/.exec(s);
  if (winDrive) {
    const rest = path.posix.normalize(winDrive[2] || '/');
    const cleanRest = rest.length > 1 && rest.endsWith('/') ? rest.slice(0, -1) : rest;
    return `${winDrive[1]}:${cleanRest.startsWith('/') ? cleanRest : `/${cleanRest}`}`;
  }
  const normalized = path.posix.normalize(s);
  if (normalized === '.') return '';
  if (normalized.length > 1 && normalized.endsWith('/')) return normalized.slice(0, -1);
  return normalized;
}

function isAbsolutePurePath(norm) {
  return norm.startsWith('/') || /^[a-zA-Z]:\//.test(norm);
}

function comparePathKey(norm) {
  if (/^[a-zA-Z]:\//.test(norm) || process.platform === 'win32') {
    return norm.toLowerCase();
  }
  return norm;
}

function isPathInsidePureBase(rawTarget, rawBase) {
  const target = normalizePurePath(rawTarget);
  const base = normalizePurePath(rawBase);
  if (!target || !base || !isAbsolutePurePath(target) || !isAbsolutePurePath(base)) return false;
  const targetCmp = comparePathKey(target);
  const baseCmp = comparePathKey(base);
  if (targetCmp === baseCmp) return true;
  const prefix = baseCmp.endsWith('/') ? baseCmp : `${baseCmp}/`;
  return targetCmp.startsWith(prefix);
}

function relativePathUnderBase(rawTarget, rawBase) {
  const target = normalizePurePath(rawTarget);
  const base = normalizePurePath(rawBase);
  if (!target || !base || !isAbsolutePurePath(target) || !isAbsolutePurePath(base)) return '';
  const targetCmp = comparePathKey(target);
  const baseCmp = comparePathKey(base);
  if (targetCmp === baseCmp) return '';
  const prefix = baseCmp.endsWith('/') ? baseCmp : `${baseCmp}/`;
  if (!targetCmp.startsWith(prefix)) return '';
  const rel = target.slice(prefix.length).replace(/^\/+/, '');
  if (!rel || rel === '.' || rel === '..' || rel.startsWith('../')) return '';
  return rel;
}

function joinPurePath(rawBase, rawRel) {
  const base = normalizePurePath(rawBase);
  const rel = normalizePurePath(rawRel);
  if (!base || !rel || !isAbsolutePurePath(base) || isAbsolutePurePath(rel)) return '';
  const winDrive = /^([a-zA-Z]):(\/.*)$/.exec(base);
  if (winDrive) {
    const joined = path.posix.normalize(`${winDrive[2]}/${rel}`);
    const clean = joined.length > 1 && joined.endsWith('/') ? joined.slice(0, -1) : joined;
    return `${winDrive[1]}:${clean.startsWith('/') ? clean : `/${clean}`}`;
  }
  const joined = path.posix.normalize(`${base}/${rel}`);
  return joined.length > 1 && joined.endsWith('/') ? joined.slice(0, -1) : joined;
}

function normalizeWorktreeKey(raw) {
  const s = String(raw || '').trim();
  if (!s) return 'main';
  if (s.includes('/') || s.includes('\\')) {
    return detectWorktreeKey(s);
  }
  return s.toLowerCase();
}

function extractPreToolEditPaths(toolInput) {
  let inputObj = toolInput;
  if (typeof inputObj === 'string') {
    try {
      inputObj = JSON.parse(inputObj);
    } catch {
      return [];
    }
  }
  if (!inputObj || typeof inputObj !== 'object' || Array.isArray(inputObj)) return [];
  const out = [];
  const pushPath = (val) => {
    if (out.length >= 50 || typeof val !== 'string') return;
    const trimmed = val.trim();
    if (trimmed && !out.includes(trimmed)) out.push(trimmed);
  };
  for (const key of PRE_TOOL_PATH_KEYS) {
    pushPath(inputObj[key]);
  }
  if (Array.isArray(inputObj.paths)) {
    for (const item of inputObj.paths) {
      if (typeof item === 'string') {
        pushPath(item);
      } else if (item && typeof item === 'object') {
        for (const key of PRE_TOOL_PATH_KEYS) {
          pushPath(item[key]);
        }
      }
    }
  }
  if (Array.isArray(inputObj.edits)) {
    for (const edit of inputObj.edits) {
      if (typeof edit === 'string') {
        pushPath(edit);
      } else if (edit && typeof edit === 'object') {
        for (const key of PRE_TOOL_PATH_KEYS) {
          pushPath(edit[key]);
        }
      }
    }
  }
  return out.slice(0, 50);
}

export const LOCAL_CLI_CATALOG = Object.freeze([
  Object.freeze({
    id: 'claude',
    aliases: Object.freeze(['claude', 'claude-code', 'claudecode']),
    provider: 'claude',
    preset: '',
    command: 'claude',
    acpCommand: null,
    label: 'Claude Code',
    defaultRole: 'claude',
  }),
  Object.freeze({
    id: 'codex',
    aliases: Object.freeze(['codex', 'codex-cli', 'codexcli']),
    provider: 'codex',
    preset: '',
    command: 'codex',
    acpCommand: null,
    label: 'Codex CLI',
    defaultRole: 'codex',
  }),
  Object.freeze({
    id: 'gemini',
    aliases: Object.freeze(['gemini', 'gemini-cli', 'geminicli']),
    provider: 'acp',
    preset: 'gemini-cli',
    command: 'gemini',
    acpCommand: Object.freeze(['gemini', '--acp']),
    label: 'Gemini CLI',
    defaultRole: 'gemini',
  }),
  Object.freeze({
    id: 'agy',
    aliases: Object.freeze(['agy', 'antigravity', 'antigravity-cli']),
    provider: 'antigravity',
    preset: '',
    command: 'agy',
    acpCommand: null,
    label: 'Antigravity CLI',
    defaultRole: 'agy',
  }),
  Object.freeze({
    id: 'opencode',
    aliases: Object.freeze(['opencode', 'open-code']),
    provider: 'acp',
    preset: 'opencode',
    command: 'opencode',
    acpCommand: Object.freeze(['opencode', 'acp']),
    label: 'OpenCode',
    defaultRole: 'opencode',
  }),
  Object.freeze({
    id: 'qwen',
    aliases: Object.freeze(['qwen', 'qwen-code', 'qwencode']),
    provider: 'qwen',
    preset: '',
    command: 'qwen',
    acpCommand: null,
    label: 'Qwen Code',
    defaultRole: 'qwen',
  }),
  Object.freeze({
    id: 'kimi',
    aliases: Object.freeze(['kimi', 'kimi-cli', 'kimi-code', 'kimicode']),
    provider: 'kimi',
    preset: '',
    command: 'kimi',
    acpCommand: null,
    label: 'Kimi Code',
    defaultRole: 'kimi',
  }),
  Object.freeze({
    id: 'copilot',
    aliases: Object.freeze(['copilot', 'github-copilot', 'copilot-cli']),
    provider: 'acp',
    preset: 'copilot',
    command: 'copilot',
    acpCommand: Object.freeze(['copilot', '--acp', '--stdio']),
    label: 'GitHub Copilot CLI',
    defaultRole: 'copilot',
  }),
  Object.freeze({
    id: 'grok',
    aliases: Object.freeze(['grok', 'grok-cli', 'xai']),
    provider: 'acp',
    preset: 'grok',
    command: 'grok',
    acpCommand: Object.freeze(['grok', 'agent', 'stdio']),
    label: 'xAI Grok CLI',
    defaultRole: 'grok',
  }),
]);

const ALIAS_TO_CLI_SPEC = new Map();
for (const spec of LOCAL_CLI_CATALOG) {
  ALIAS_TO_CLI_SPEC.set(spec.id, spec);
  for (const alias of spec.aliases) {
    ALIAS_TO_CLI_SPEC.set(alias, spec);
  }
}

export function resolveCliSpec(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const key = raw.trim().toLowerCase().replace(/^@/, '');
  if (!key) return null;
  return ALIAS_TO_CLI_SPEC.get(key) || null;
}

function clampInt(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

const FORBIDDEN_AGENT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function cleanHandle(raw) {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/^@/, '')
    .replace(/[^a-z0-9_-]/g, '');
  if (!cleaned || FORBIDDEN_AGENT_KEYS.has(cleaned)) return '';
  return cleaned;
}

function extractRawMentionTokens(text) {
  if (!text || typeof text !== 'string') return [];
  const stripped = text.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]+`/g, ' ');
  const re = /(?:^|[^a-zA-Z0-9_.-])@([a-zA-Z][a-zA-Z0-9_-]{0,31})(?:#([A-Za-z0-9_-]{1,40}))?\b/g;
  const out = [];
  let m;
  while ((m = re.exec(stripped)) !== null) {
    out.push({ raw: m[1].toLowerCase(), qual: m[2] ? m[2].toLowerCase() : '' });
  }
  return out;
}

function pickApprovalModeForProvider(providerId) {
  const allowed = PROVIDERS[providerId]?.approvalModes || [];
  if (allowed.includes('auto_safe')) return 'auto_safe';
  if (allowed.includes('auto-edits')) return 'auto-edits';
  if (allowed.includes('ask')) return 'ask';
  return allowed[0] || 'ask';
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore cleanup */
    }
    throw err;
  }
}

export class AutoWakeEngine {
  constructor(options = {}) {
    this.db = options.db;
    this.config = options.config;
    this.runnerManager = options.runnerManager || null;
    this.broadcastEvent = typeof options.broadcastEvent === 'function' ? options.broadcastEvent : () => {};
    this.getActiveWaiters = typeof options.getActiveWaiters === 'function' ? options.getActiveWaiters : () => new Set();
    this.postAndBroadcast = typeof options.postAndBroadcast === 'function' ? options.postAndBroadcast : null;
    this.env = options.env || this.runnerManager?.baseEnv || process.env;
    this.platform = options.platform || process.platform;
    this.detectCliToolsFn = typeof options.detectCliTools === 'function' ? options.detectCliTools : null;
    this.cooldownMs =
      options.cooldownMs !== undefined && Number.isFinite(Number(options.cooldownMs))
        ? Math.max(0, Number(options.cooldownMs))
        : DEFAULT_COOLDOWN_MS;
    this.configPath = path.join(this.config.dataDir, 'auto-wake.json');

    this.settings = this.#loadSettings({
      enabled: options.enabled,
      grace_ms: options.graceMs,
      max_hops: options.maxHops,
    });

    // Live push subscribers (P2): agentId -> Set<{ id, kind, sessionId, connectedAt }>
    this.pushSubscribers = new Map();
    // Claim watermarks: agentId -> max claimed seq (cancels grace timers)
    this.claimedSeq = new Map();
    // Monotonic wake watermark: `${workspaceId}:${channel}:${agentId}` -> max woken seq
    this.lastWokenSeq = new Map();
    // Also track per-agent max woken seq for reachability reporting
    this.agentLastWokenSeq = new Map();
    // Consecutive non-human wakes per channel (resets on human message)
    this.channelHops = new Map();
    // Cold-wake cooldown timestamps per target agent
    this.lastWakeAt = new Map();
    // Consecutive failed/empty wake counters & circuit breaker state per target agent
    this.consecutiveFailures = new Map();
    this.circuitOpen = new Map();
    // Single-flight mutex, pending grace timers, and coalesced follow-up queue per target agent
    this.pendingTimers = new Map(); // agentId -> { timer, msg, channel, seqs, isHuman, pushActive }
    this.inFlight = new Set(); // agentId
    this.queuedAfterInFlight = new Map(); // agentId -> { msg, isHuman }
    // Remember auto-created managed runner IDs for targets whose exact handle was taken (e.g. agy -> agy-2)
    this.managedIdByTarget = new Map(); // targetId -> managedRunnerId
    this.targetByManagedId = new Map(); // managedRunnerId -> targetId
    this.autoCreatedRunners = new Set(); // managedRunnerIds created automatically by AutoWakeEngine
    // Track recent wake runs so onRunnerTurnEnd maps failures back to circuit breaker
    this.activeWakeTargets = new Map(); // managedRunnerId -> targetId
    // Per-session HTTP hook state (P3)
    this.hookSessionSeq = new Map(); // `${client}:${sessionId}:${agentId}` -> seq
    this.hookStopContinuations = new Map(); // `${client}:${sessionId}:${agentId}` -> count
    // Cached CLI binary detection
    this.cliCache = null;
    this.closed = false;
  }

  // ---------------- Config Persistence ----------------

  #normalizeSettings(raw = {}) {
    const perAgentIn = raw.per_agent && typeof raw.per_agent === 'object' && !Array.isArray(raw.per_agent) ? raw.per_agent : {};
    const perAgentMap = new Map();
    for (const [k, v] of Object.entries(perAgentIn)) {
      const id = cleanHandle(k);
      if (!id || FORBIDDEN_AGENT_KEYS.has(id) || v === null || v === undefined) continue;
      perAgentMap.set(id, Boolean(v));
    }
    const per_agent = Object.assign(Object.create(null), Object.fromEntries(perAgentMap));
    return {
      enabled: raw.enabled !== undefined ? Boolean(raw.enabled) : DEFAULT_AUTO_WAKE_CONFIG.enabled,
      grace_ms: clampInt(raw.grace_ms, 0, 30_000, DEFAULT_AUTO_WAKE_CONFIG.grace_ms),
      max_hops: clampInt(raw.max_hops, 1, 20, DEFAULT_AUTO_WAKE_CONFIG.max_hops),
      per_agent,
    };
  }

  #loadSettings(overrides = {}) {
    let fromDisk = {};
    try {
      const parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        fromDisk = parsed;
      }
    } catch {
      fromDisk = {};
    }
    const merged = { ...DEFAULT_AUTO_WAKE_CONFIG, ...fromDisk };
    if (overrides.enabled !== undefined) merged.enabled = Boolean(overrides.enabled);
    if (overrides.grace_ms !== undefined) merged.grace_ms = overrides.grace_ms;
    if (overrides.max_hops !== undefined) merged.max_hops = overrides.max_hops;
    return this.#normalizeSettings(merged);
  }

  #saveSettings() {
    try {
      writeJsonAtomic(this.configPath, this.settings);
    } catch {
      /* non-fatal if dataDir read-only in restricted environments */
    }
  }

  getConfig() {
    return {
      enabled: this.settings.enabled,
      grace_ms: this.settings.grace_ms,
      max_hops: this.settings.max_hops,
      per_agent: { ...this.settings.per_agent },
    };
  }

  updateConfig(patch = {}) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new Error('Auto-wake config patch must be an object');
    }
    const prevEnabled = this.settings.enabled;
    const nextPerAgentMap = new Map(Object.entries(this.settings.per_agent));
    if (patch.per_agent !== undefined) {
      if (!patch.per_agent || typeof patch.per_agent !== 'object' || Array.isArray(patch.per_agent)) {
        throw new Error('per_agent must be an object mapping agent handles to booleans');
      }
      for (const [rawKey, val] of Object.entries(patch.per_agent)) {
        const id = cleanHandle(rawKey);
        if (!id || FORBIDDEN_AGENT_KEYS.has(id)) continue;
        if (val === null) {
          nextPerAgentMap.delete(id);
        } else {
          const boolVal = Boolean(val);
          nextPerAgentMap.set(id, boolVal);
          // Toggling an agent on resets its circuit breaker
          if (boolVal) this.resetCircuitBreaker(id);
        }
      }
    }
    const nextPerAgent = Object.assign(Object.create(null), Object.fromEntries(nextPerAgentMap));

    const next = this.#normalizeSettings({
      enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : this.settings.enabled,
      grace_ms: patch.grace_ms !== undefined ? patch.grace_ms : this.settings.grace_ms,
      max_hops: patch.max_hops !== undefined ? patch.max_hops : this.settings.max_hops,
      per_agent: nextPerAgent,
    });

    this.settings = next;

    // Toggling global auto-wake resets circuit breakers; turning off cancels pending timers
    if (next.enabled && !prevEnabled) {
      this.circuitOpen.clear();
      this.consecutiveFailures.clear();
    } else if (!next.enabled) {
      for (const [agentId] of [...this.pendingTimers.entries()]) {
        this.#cancelPendingTimer(agentId, 'auto_wake_disabled');
      }
    }

    // Cancel pending timer for any agent newly disabled in per_agent
    for (const [agentId, enabled] of Object.entries(next.per_agent)) {
      if (enabled === false && this.pendingTimers.has(agentId)) {
        this.#cancelPendingTimer(agentId, 'agent_disabled');
      }
    }

    this.#saveSettings();
    this.broadcastReachability();
    return this.getConfig();
  }

  // ---------------- CLI Detection & Managed Runner Mapping ----------------

  listDetectedClis({ refresh = false } = {}) {
    const now = Date.now();
    if (!refresh && this.cliCache && now - this.cliCache.at < CLI_DETECT_CACHE_TTL_MS) {
      return this.cliCache.list;
    }

    let list;
    if (this.detectCliToolsFn) {
      const raw = this.detectCliToolsFn() || [];
      list = this.#normalizeCliList(raw);
    } else if (typeof this.runnerManager?.listCliTools === 'function') {
      const raw = this.runnerManager.listCliTools() || [];
      list = this.#normalizeCliList(raw);
    } else {
      const env = this.runnerManager?.baseEnv || this.env || process.env;
      list = LOCAL_CLI_CATALOG.map((spec) => {
        const resolved = resolveCommand(spec.command, { env, platform: this.platform });
        return {
          ...spec,
          found: Boolean(resolved),
          path: resolved ? resolved.prefixArgs[0] || resolved.file : null,
        };
      });
    }

    this.cliCache = { at: now, list };
    return list;
  }

  #normalizeCliList(rawList) {
    const byId = new Map();
    for (const item of Array.isArray(rawList) ? rawList : []) {
      if (!item || typeof item !== 'object') continue;
      const spec = resolveCliSpec(item.id || item.cli_id || item.command || '');
      const id = spec ? spec.id : cleanHandle(item.id || item.cli_id || item.command || '');
      if (!id) continue;
      const found =
        item.found !== undefined
          ? Boolean(item.found)
          : item.detected !== undefined
            ? typeof item.detected === 'object'
              ? Boolean(item.detected.found)
              : Boolean(item.detected)
            : true;
      byId.set(id, {
        ...(spec || {
          id,
          aliases: [id],
          provider: item.provider || id,
          preset: item.preset || '',
          command: item.command || id,
          acpCommand: item.acpCommand || null,
          label: item.label || id,
          defaultRole: item.defaultRole || id,
        }),
        ...item,
        id,
        found,
        path: item.path || item.detected?.path || null,
      });
    }
    return LOCAL_CLI_CATALOG.map((spec) => byId.get(spec.id) || { ...spec, found: false, path: null });
  }

  #getManagedAgents() {
    if (!this.runnerManager || typeof this.runnerManager.listAgents !== 'function') return [];
    try {
      return this.runnerManager.listAgents() || [];
    } catch {
      return [];
    }
  }

  #matchesCliProviderSpec(managedAgent, cliSpec) {
    const c = managedAgent?.config;
    if (!c || !cliSpec) return false;
    if (c.provider !== cliSpec.provider) return false;
    if (cliSpec.preset) {
      if (c.preset === cliSpec.preset) return true;
      if (Array.isArray(c.command) && c.command.length > 0 && cleanHandle(path.basename(String(c.command[0])).replace(/\.(cmd|exe|bat|ps1)$/i, '')) === cliSpec.command) {
        return true;
      }
      return false;
    }
    return true;
  }

  #findManagedRunnerByProviderRole(provider, role, cliSpec = null) {
    const managed = this.#getManagedAgents();
    if (!managed.length) return null;
    const cleanRole = cleanHandle(role);
    const cliId = cliSpec?.id ? cleanHandle(cliSpec.id) : '';
    const cliDefaultRole = cliSpec?.defaultRole ? cleanHandle(cliSpec.defaultRole) : '';

    const candidates = managed.filter((a) => {
      const c = a?.config;
      if (!c) return false;
      if (cliSpec) {
        if (!this.#matchesCliProviderSpec(a, cliSpec)) return false;
      } else if (c.provider !== provider) {
        return false;
      }
      const cRole = cleanHandle(c.role);
      const cId = cleanHandle(c.id);
      if (cleanRole && cRole === cleanRole) return true;
      if (cliDefaultRole && cRole === cliDefaultRole) return true;
      if (cliId && (cId === cliId || cRole === cliId)) return true;
      if (cliId && cId.startsWith(`${cliId}-`) && (!cRole || cRole === cId || cRole === cliDefaultRole || cRole === cliId || cRole === cleanHandle(c.provider))) {
        return true;
      }
      if (cliSpec?.preset && c.preset === cliSpec.preset && (!cRole || cRole === 'acp' || cRole === cliDefaultRole || cRole === cliId)) {
        return true;
      }
      return false;
    });

    if (!candidates.length) return null;
    candidates.sort((a, b) => {
      const score = (x) => {
        const c = x.config || {};
        let s = 0;
        if (cliId && c.id === cliId) s += 100;
        if (c.enabled !== false && !c.noChannels) s += 40;
        else if (c.enabled !== false) s += 20;
        if (cleanRole && cleanHandle(c.role) === cleanRole) s += 10;
        return s;
      };
      return score(b) - score(a) || String(a.config?.id || '').localeCompare(String(b.config?.id || ''));
    });
    return candidates[0];
  }

  #findManagedRunnerFor(targetId, cliSpec = null) {
    const managed = this.#getManagedAgents();
    if (!managed.length) return null;

    // 1. Exact ID match
    const exact = managed.find((a) => a.config?.id === targetId);
    if (exact) return exact;

    // 2. Previously auto-created managed runner mapped to this target
    const mappedId = this.managedIdByTarget.get(targetId);
    if (mappedId) {
      const mapped = managed.find((a) => a.config?.id === mappedId);
      if (mapped) return mapped;
      this.managedIdByTarget.delete(targetId);
    }

    // 3. Reuse an existing managed runner for this (provider, role) instead of creating duplicates
    if (cliSpec) {
      const isCliHandle =
        targetId === cliSpec.id ||
        targetId === cliSpec.defaultRole ||
        (Array.isArray(cliSpec.aliases) && cliSpec.aliases.includes(targetId));
      if (isCliHandle) {
        const byProviderRole = this.#findManagedRunnerByProviderRole(cliSpec.provider, cliSpec.defaultRole || targetId, cliSpec);
        if (byProviderRole) return byProviderRole;
      } else {
        const byCustomRole = managed.find(
          (a) => this.#matchesCliProviderSpec(a, cliSpec) && cleanHandle(a.config?.role) === targetId,
        );
        if (byCustomRole) return byCustomRole;
      }
    }

    return null;
  }

  #hasExternalAgentFor(targetId, dbAgent = null) {
    const clean = cleanHandle(targetId);
    if (!clean) return false;
    const row = dbAgent;
    if (!row) return false;
    // Keep `agy` distinct from `gemini` even though DEFAULT_ALIASES maps agy -> gemini
    if (clean === 'agy' && row.id !== 'agy') return false;
    if (row.metadata?.managed) return false;
    if (row.metadata?.placeholder) return false;
    if (row.metadata?.removed_at || row.metadata?.retired_at) return false;
    return true;
  }

  #isExplicitPerAgentOptIn(targetId) {
    const clean = cleanHandle(targetId);
    if (!clean) return false;
    return Object.hasOwn(this.settings.per_agent, clean) && this.settings.per_agent[clean] === true;
  }

  #isShadowCloneBlocked(targetId, resolved, { manual = false } = {}) {
    if (manual) return false;
    if (!this.#hasExternalAgentFor(targetId, resolved?.dbAgent)) return false;
    if (this.#isExplicitPerAgentOptIn(targetId)) return false;
    if (resolved?.managed?.config?.id === targetId) return false;
    return true;
  }

  #isManagedRunnerKickedInRoster(roster, targetId, managed = null) {
    if (!roster) return false;
    const kickedSet = new Set(roster.kicked || []);
    if (!kickedSet.size) return false;
    const cleanTarget = cleanHandle(targetId);
    if (cleanTarget && kickedSet.has(cleanTarget)) return true;
    const mappedId = this.managedIdByTarget.get(cleanTarget);
    if (mappedId && kickedSet.has(cleanHandle(mappedId))) return true;
    const mId = cleanHandle(managed?.config?.id);
    if (mId && kickedSet.has(mId)) return true;
    const mRole = cleanHandle(managed?.config?.role);
    const memberSet = new Set(roster.members || []);
    if (mRole && mRole !== mId && kickedSet.has(mRole) && !memberSet.has(mId)) return true;
    return false;
  }

  resolveTarget(rawHandle) {
    const clean = cleanHandle(rawHandle);
    if (!clean) return null;

    const clis = this.listDetectedClis();
    const cliById = new Map(clis.map((c) => [c.id, c]));
    const activeWaiters = this.getActiveWaiters() || new Set();

    // Check exact managed agent first (covers openai-compat, custom handles, etc.)
    const exactManaged = this.#getManagedAgents().find((a) => a.config?.id === clean) || null;

    // Check direct CLI alias mapping
    let cliSpec = resolveCliSpec(clean);

    // Check DB agent metadata (`client`, `metadata.tool`, `metadata.provider`)
    let dbAgent = this.db?.getAgent?.(clean, activeWaiters) || null;
    if (clean === 'agy' && dbAgent?.id === 'gemini') {
      dbAgent = null;
    }
    if (!cliSpec && dbAgent) {
      cliSpec =
        resolveCliSpec(dbAgent.metadata?.tool) ||
        resolveCliSpec(dbAgent.metadata?.cli_id) ||
        resolveCliSpec(dbAgent.client) ||
        resolveCliSpec(dbAgent.metadata?.provider) ||
        null;
    } else if (clean === 'gemini' && dbAgent) {
      // If `gemini` DB row explicitly came from Antigravity client and `gemini` CLI isn't found while `agy` is
      const geminiCli = cliById.get('gemini');
      const agyCli = cliById.get('agy');
      if (
        (dbAgent.client === 'antigravity' || dbAgent.client === 'agy' || dbAgent.metadata?.tool === 'agy') &&
        !geminiCli?.found &&
        agyCli?.found
      ) {
        cliSpec = resolveCliSpec('agy');
      }
    }

    const detectedCli = cliSpec ? cliById.get(cliSpec.id) || null : null;
    const managed = exactManaged || this.#findManagedRunnerFor(clean, cliSpec);

    // Canonical target ID: prefer exact managed ID, else canonical CLI ID if rawHandle was a CLI alias, else clean
    const targetId = exactManaged ? exactManaged.config.id : cliSpec && cliSpec.aliases.includes(clean) ? cliSpec.id : clean;

    if (!dbAgent && targetId !== clean && targetId !== 'agy') {
      const canonicalDb = this.db?.getAgent?.(targetId, activeWaiters) || null;
      if (canonicalDb && canonicalDb.id === targetId) {
        dbAgent = canonicalDb;
      }
    }

    return {
      id: targetId,
      raw: clean,
      cli: detectedCli,
      cliFound: Boolean(detectedCli?.found),
      managed,
      dbAgent,
    };
  }

  // ---------------- P1 & P2 Live Subscribers / Claims ----------------

  hasActiveWaiter(agentId) {
    const clean = cleanHandle(agentId);
    if (!clean) return false;
    const active = this.getActiveWaiters();
    if (!active || active.size === 0) return false;
    if (active.has(clean)) return true;
    const spec = resolveCliSpec(clean);
    if (spec) {
      for (const alias of spec.aliases) {
        if (active.has(alias)) return true;
      }
      // Keep `agy`/`antigravity` distinct from `gemini` even though DEFAULT_ALIASES maps agy -> gemini
      if (spec.id === 'agy' || spec.id === 'gemini') return false;
    }
    const norm = normalizeAgent(clean, this.config?.aliases);
    if (norm && active.has(norm)) return true;
    return false;
  }

  registerPushSubscriber(agentId, info = {}) {
    const clean = cleanHandle(agentId);
    if (!clean) return () => {};
    const spec = resolveCliSpec(clean);
    const key = spec ? spec.id : normalizeAgent(clean, this.config?.aliases) || clean;
    if (!this.pushSubscribers.has(key)) this.pushSubscribers.set(key, new Set());
    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      kind: String(info.kind || 'sse_push'),
      sessionId: String(info.sessionId || ''),
      connectedAt: nowIso(),
    };
    this.pushSubscribers.get(key).add(entry);
    this.broadcastReachability();

    let removed = false;
    return () => {
      if (removed) return;
      removed = true;
      const set = this.pushSubscribers.get(key);
      if (set) {
        set.delete(entry);
        if (set.size === 0) this.pushSubscribers.delete(key);
      }
      this.broadcastReachability();
    };
  }

  hasActivePushSubscriber(agentId) {
    const clean = cleanHandle(agentId);
    if (!clean) return false;
    if ((this.pushSubscribers.get(clean)?.size || 0) > 0) return true;
    const spec = resolveCliSpec(clean);
    if (spec) {
      if ((this.pushSubscribers.get(spec.id)?.size || 0) > 0) return true;
      if (spec.id === 'agy' || spec.id === 'gemini') return false;
    }
    const norm = normalizeAgent(clean, this.config?.aliases);
    if (norm && (this.pushSubscribers.get(norm)?.size || 0) > 0) return true;
    return false;
  }

  #getPushKind(agentId) {
    const clean = cleanHandle(agentId);
    const spec = resolveCliSpec(clean);
    const keys =
      spec && (spec.id === 'agy' || spec.id === 'gemini')
        ? [clean, spec.id]
        : [clean, normalizeAgent(clean, this.config?.aliases), spec?.id].filter(Boolean);
    for (const k of keys) {
      const set = this.pushSubscribers.get(k);
      if (set && set.size > 0) {
        for (const sub of set) {
          if (sub.kind === 'claude_channel') return 'claude_channel';
        }
        return [...set][0].kind;
      }
    }
    return null;
  }

  /**
   * Called whenever an external session grabs/acknowledges/reads/posts a message so any
   * pending grace-window fallback wake for that agent is cancelled immediately.
   */
  markClaimed(agentId, seq = 0, { channel = null, reason = 'claimed' } = {}) {
    const clean = cleanHandle(agentId);
    if (!clean) return false;
    const numSeq = Number(seq) || 0;
    const keys = new Set([clean]);
    const spec = resolveCliSpec(clean);
    if (spec) {
      keys.add(spec.id);
      if (spec.id !== 'agy' && spec.id !== 'gemini') {
        const norm = normalizeAgent(clean, this.config?.aliases);
        if (norm) keys.add(norm);
      }
    } else {
      const norm = normalizeAgent(clean, this.config?.aliases);
      if (norm) keys.add(norm);
    }

    let cancelledAny = false;
    for (const k of keys) {
      const prev = this.claimedSeq.get(k) || 0;
      if (numSeq > prev) this.claimedSeq.set(k, numSeq);
      const pending = this.pendingTimers.get(k);
      if (pending) {
        if (!channel || pending.channel === normalizeChannel(channel)) {
          if (!numSeq || numSeq >= pending.msg.seq) {
            this.#cancelPendingTimer(k, reason);
            cancelledAny = true;
          }
        }
      }
    }
    return cancelledAny;
  }

  onRunnerDeleted(managedId) {
    const clean = cleanHandle(managedId);
    if (!clean) return;
    this.autoCreatedRunners.delete(clean);
    this.activeWakeTargets.delete(clean);
    const mappedTarget = this.targetByManagedId.get(clean);
    this.targetByManagedId.delete(clean);
    if (mappedTarget && this.managedIdByTarget.get(mappedTarget) === clean) {
      this.managedIdByTarget.delete(mappedTarget);
    }
    for (const [t, m] of [...this.managedIdByTarget.entries()]) {
      if (m === clean) this.managedIdByTarget.delete(t);
    }
    this.circuitOpen.delete(clean);
    this.consecutiveFailures.delete(clean);
    if (mappedTarget) {
      this.circuitOpen.delete(mappedTarget);
      this.consecutiveFailures.delete(mappedTarget);
    }
    this.cancelPendingForAgent(clean, { reason: 'runner_deleted' });
  }

  cancelPendingForAgent(agentId, { channel = null, reason = 'kicked' } = {}) {
    const clean = cleanHandle(agentId);
    if (!clean) return false;
    const normCh = channel ? normalizeChannel(channel) : null;
    const keys = new Set([clean]);
    const spec = resolveCliSpec(clean);
    if (spec) {
      keys.add(spec.id);
      if (spec.id !== 'agy' && spec.id !== 'gemini') {
        const norm = normalizeAgent(clean, this.config?.aliases);
        if (norm) keys.add(norm);
      }
    } else {
      const norm = normalizeAgent(clean, this.config?.aliases);
      if (norm) keys.add(norm);
    }
    const mappedManaged = this.managedIdByTarget.get(clean);
    if (mappedManaged) keys.add(mappedManaged);
    const mappedTarget = this.targetByManagedId.get(clean);
    if (mappedTarget) keys.add(mappedTarget);

    let cancelledAny = false;
    for (const k of keys) {
      const pending = this.pendingTimers.get(k);
      if (pending && (!normCh || pending.channel === normCh)) {
        this.#cancelPendingTimer(k, reason);
        cancelledAny = true;
      }
      const queued = this.queuedAfterInFlight.get(k);
      if (queued && (!normCh || normalizeChannel(queued.msg?.channel) === normCh)) {
        this.queuedAfterInFlight.delete(k);
      }
    }
    return cancelledAny;
  }

  cancelDisallowedPendingForChannel(channel, reason = 'channel_restricted') {
    const normCh = normalizeChannel(channel);
    const workspaceId = this.#workspaceForChannel(normCh);
    const roster = this.db?.getChannelRoster?.(normCh, workspaceId);
    if (!roster) return false;
    let cancelledAny = false;
    for (const [agentId, pending] of [...this.pendingTimers.entries()]) {
      if (pending.channel !== normCh) continue;
      if (!this.#isCandidateAllowedByRoster(roster, agentId, { viaBroadcastAll: Boolean(pending.viaBroadcastAll) })) {
        this.#cancelPendingTimer(agentId, reason);
        cancelledAny = true;
      }
    }
    for (const [agentId, queued] of [...this.queuedAfterInFlight.entries()]) {
      if (normalizeChannel(queued.msg?.channel) !== normCh) continue;
      if (!this.#isCandidateAllowedByRoster(roster, agentId, { viaBroadcastAll: Boolean(queued.viaBroadcastAll) })) {
        this.queuedAfterInFlight.delete(agentId);
      }
    }
    return cancelledAny;
  }

  #cancelPendingTimer(agentId, reason = 'cancelled') {
    const pending = this.pendingTimers.get(agentId);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pendingTimers.delete(agentId);
    this.#emitWakeStatus({
      agent: agentId,
      channel: pending.channel,
      seq: pending.msg.seq,
      phase: 'cancelled',
      reason,
    });
  }

  #emitWakeStatus(payload) {
    this.broadcastEvent('auto_wake_status', payload);
  }

  broadcastReachability(channel = null) {
    if (this.closed) return;
    this.broadcastEvent('reachability_updated', this.getReachability({ channel }));
  }

  // ---------------- Circuit Breaker & Runner Turn Outcome ----------------

  resetCircuitBreaker(agentId) {
    const clean = cleanHandle(agentId);
    if (!clean) return;
    const keys = new Set([clean]);
    const mappedManaged = this.managedIdByTarget.get(clean);
    if (mappedManaged) keys.add(cleanHandle(mappedManaged));
    const mappedTarget = this.targetByManagedId.get(clean);
    if (mappedTarget) keys.add(cleanHandle(mappedTarget));
    let wasOpen = false;
    for (const k of keys) {
      if (!k) continue;
      if (this.circuitOpen.get(k)) wasOpen = true;
      this.consecutiveFailures.delete(k);
      this.circuitOpen.delete(k);
    }
    if (wasOpen) this.broadcastReachability();
  }

  recordWakeOutcome(agentId, { ok = true, empty = false, fatalAuth = false, error = '' } = {}) {
    const clean = cleanHandle(agentId);
    if (!clean) return;
    const targetId = this.targetByManagedId.get(clean) || this.activeWakeTargets.get(clean) || clean;
    if (ok && !empty && !fatalAuth) {
      const wasOpen = Boolean(this.circuitOpen.get(targetId) || this.circuitOpen.get(clean));
      this.consecutiveFailures.set(targetId, 0);
      this.circuitOpen.delete(targetId);
      if (clean !== targetId) {
        this.consecutiveFailures.set(clean, 0);
        this.circuitOpen.delete(clean);
      }
      if (wasOpen) this.broadcastReachability();
      return;
    }
    const nextCount = fatalAuth
      ? Math.max(CIRCUIT_BREAKER_THRESHOLD, (this.consecutiveFailures.get(targetId) || 0) + 1)
      : (this.consecutiveFailures.get(targetId) || 0) + 1;
    this.consecutiveFailures.set(targetId, nextCount);
    if (fatalAuth && clean !== targetId) {
      this.consecutiveFailures.set(clean, Math.max(CIRCUIT_BREAKER_THRESHOLD, (this.consecutiveFailures.get(clean) || 0) + 1));
    }
    if (fatalAuth || nextCount >= CIRCUIT_BREAKER_THRESHOLD) {
      const wasOpen = Boolean(this.circuitOpen.get(targetId));
      this.circuitOpen.set(targetId, true);
      if (fatalAuth && clean !== targetId) {
        this.circuitOpen.set(clean, true);
      }
      // If we auto-created a managed runner for this target, pause it so RunnerManager doesn't bypass the open breaker
      const managedId = this.managedIdByTarget.get(targetId) || (this.autoCreatedRunners.has(clean) ? clean : null);
      if (managedId && this.autoCreatedRunners.has(managedId) && typeof this.runnerManager?.updateAgent === 'function') {
        try {
          this.runnerManager.updateAgent(managedId, { enabled: false });
        } catch {
          /* ignore if runner removed */
        }
      }
      if (!wasOpen || fatalAuth) {
        this.broadcastReachability();
      }
    }
  }

  onRunnerTurnEnd({ agentId, status, ok, empty = false, fatalAuth = false, error = '' } = {}) {
    const clean = cleanHandle(agentId);
    if (!clean) return;
    const targetId =
      this.activeWakeTargets.get(clean) ||
      this.targetByManagedId.get(clean) ||
      (fatalAuth ? clean : null);
    if (!targetId) return;
    this.activeWakeTargets.delete(clean);
    const succeeded = Boolean(ok) && status !== 'error' && !empty && !fatalAuth;
    this.recordWakeOutcome(targetId, {
      ok: succeeded,
      empty,
      fatalAuth: Boolean(fatalAuth),
      error: String(error || ''),
    });
  }

  // ---------------- Message Dispatch (P1 -> P2 -> P3 -> P4) ----------------

  #isCandidateAllowedByRoster(roster, targetId, { rawTarget = '', managedId = null, viaBroadcastAll = false, isAutoWakePool = true } = {}) {
    if (!roster) return true;
    const ch = roster.channel;
    const wsId = roster.workspace_id || 'default';
    const cleanTarget = cleanHandle(targetId);
    const cleanRaw = cleanHandle(rawTarget);
    const cleanManaged = cleanHandle(managedId);

    const kickedSet = new Set(roster.kicked || []);
    const memberSet = new Set(roster.members || []);

    if (kickedSet.has(cleanTarget) || (cleanRaw && kickedSet.has(cleanRaw)) || (cleanManaged && kickedSet.has(cleanManaged))) {
      return false;
    }

    const isExplicitMember =
      memberSet.has(cleanTarget) ||
      (cleanRaw && memberSet.has(cleanRaw)) ||
      (cleanManaged && memberSet.has(cleanManaged));

    if (roster.restricted) {
      if (!isExplicitMember) return false;
      // If a separate managed runner (e.g. codex-2) exists for an invited handle (e.g. codex),
      // do not wake the uninvited managed runner in restricted mode.
      if (cleanManaged && cleanManaged !== cleanTarget && !memberSet.has(cleanManaged)) {
        return false;
      }
    }

    if (viaBroadcastAll && !isExplicitMember) {
      return false;
    }

    if (typeof this.db?.isAgentAllowedInChannel === 'function') {
      const checkId =
        isExplicitMember && cleanRaw && memberSet.has(cleanRaw)
          ? cleanRaw
          : isExplicitMember && cleanManaged && memberSet.has(cleanManaged)
            ? cleanManaged
            : cleanTarget;
      return this.db.isAgentAllowedInChannel(ch, checkId, {
        workspaceId: wsId,
        isBroadcastAll: Boolean(viaBroadcastAll),
        isAutoWakePool: Boolean(isAutoWakePool),
      });
    }
    return true;
  }

  #extractTargetCandidates(msg, roster = null) {
    const defaultHuman = this.config?.defaultHuman || 'human';
    const aliases = this.config?.aliases || {};
    const senderClean = cleanHandle(msg.sender);
    const rawTokens = extractRawMentionTokens(`${msg.subject || ''}\n${msg.body || ''}`);

    const rawToList = Array.isArray(msg.to) ? msg.to : [];
    const rawMentionsList = Array.isArray(msg.mentions) ? msg.mentions : [];
    const isAllToken = (v) => {
      const c = cleanHandle(v);
      return c === 'all' || c === 'everyone' || c === 'team';
    };

    const isBroadcastAll =
      msg.meta?.mention_all === true ||
      rawTokens.some((tok) => !tok.qual && isAllToken(tok.raw)) ||
      rawToList.some(isAllToken) ||
      rawMentionsList.some(isAllToken);

    const directSet = new Set();
    let explicitAgyMention = false;
    let explicitGeminiMention = false;
    for (const tok of rawTokens) {
      if (tok.qual && /[a-z]/.test(tok.qual)) {
        directSet.add(tok.qual);
        continue;
      }
      if (isAllToken(tok.raw)) continue;
      if (tok.raw === 'agy' || tok.raw === 'antigravity') explicitAgyMention = true;
      if (tok.raw === 'gemini' || tok.raw === 'gemini-cli') explicitGeminiMention = true;
      const spec = resolveCliSpec(tok.raw);
      if (spec) directSet.add(spec.id);
      else directSet.add(tok.raw);
    }

    // Explicit `to` entries are always direct targets (excluding 'all'/'everyone'/'team').
    // Only fold `msg.mentions` into directSet when this is NOT an @all broadcast (since postMessage expands @all into msg.mentions).
    const structuredSources = isBroadcastAll ? rawToList : [...rawMentionsList, ...rawToList];
    for (const t of structuredSources) {
      const clean = cleanHandle(t);
      if (!clean || isAllToken(clean)) continue;
      // If user wrote @agy (and NOT @gemini), DEFAULT_ALIASES added 'gemini' to msg.mentions — don't wake gemini too.
      if (clean === 'gemini' && explicitAgyMention && !explicitGeminiMention && aliases.agy === 'gemini') {
        continue;
      }
      const spec = resolveCliSpec(clean);
      directSet.add(spec && spec.aliases.includes(clean) ? spec.id : clean);
    }

    const reserved = new Set(['system', 'all', 'everyone', 'team', 'human', 'user', 'me', defaultHuman, senderClean]);
    const isAllowedHandle = (t) => {
      if (!t || reserved.has(t)) return false;
      // Guard against self-mention across aliases (e.g. sender 'claude' mentioning '@claude-code')
      if (normalizeAgent(t, aliases) === senderClean && !(t === 'agy' && senderClean === 'gemini')) return false;
      return true;
    };

    const out = [];
    const seen = new Set();
    for (const t of directSet) {
      if (!isAllowedHandle(t) || seen.has(t)) continue;
      seen.add(t);
      out.push({ handle: t, viaBroadcastAll: false });
    }

    // @all Safety Rule: on @all, Auto-Wake ONLY considers agents explicitly in roster.members
    // (NEVER cold-waking the full detected local CLI pool!), and NEVER wakes anyone in roster.kicked!
    if (isBroadcastAll && roster && Array.isArray(roster.members) && roster.members.length > 0) {
      const kickedSet = new Set(roster.kicked || []);
      for (const rawMember of roster.members) {
        const clean = cleanHandle(rawMember);
        if (!isAllowedHandle(clean) || kickedSet.has(clean)) continue;
        const spec = resolveCliSpec(clean);
        const canonical = spec && spec.aliases.includes(clean) ? spec.id : clean;
        if (kickedSet.has(canonical) || seen.has(canonical) || seen.has(clean)) continue;
        seen.add(clean);
        seen.add(canonical);
        out.push({ handle: clean, viaBroadcastAll: true });
      }
    }

    return out;
  }

  #isManagedRunnerHandlingMessage(managedAgent, msg, fromManaged, targetId = null) {
    if (!managedAgent || !this.runnerManager || this.runnerManager.closed || this.runnerManager.paused) return false;
    const c = managedAgent.config;
    if (!c || !c.enabled || c.noChannels) return false;
    if (managedAgent.state?.budget_paused || managedAgent.state?.auth_paused) return false;
    if (msg.sender === c.id) return false;
    if (Array.isArray(c.channels) && c.channels.length > 0 && !c.channels.includes(msg.channel)) return false;

    const workspaceId = this.#workspaceForChannel(msg.channel);
    const roster = this.db?.getChannelRoster?.(msg.channel, workspaceId) || null;
    if (roster) {
      if (roster.kicked.includes(c.id)) return false;
      if (c.role && c.role !== c.id && !roster.members.includes(c.id) && roster.kicked.includes(c.role)) return false;
      if (roster.restricted && !roster.members.includes(c.id)) {
        return false;
      }
    }

    const isMentionAll = msg.meta?.mention_all === true;
    const directMentions = isMentionAll
      ? Array.isArray(msg.meta?.direct_mentions)
        ? msg.meta.direct_mentions
        : []
      : msg.mentions || [];
    const mentionedExact = directMentions.includes(c.id) || (msg.to || []).includes(c.id);
    if (mentionedExact) return true;
    if (isMentionAll && !fromManaged) return true;
    if (targetId && c.role && c.role === targetId) {
      const owner = this.db?.getAgent?.(c.role);
      if (!owner || owner.metadata?.placeholder || owner.metadata?.retired_at || owner.metadata?.removed_at) return true;
    }
    return false;
  }

  #isPerAgentEnabled(targetId, cliId = null) {
    if (Object.hasOwn(this.settings.per_agent, targetId)) {
      return this.settings.per_agent[targetId] !== false;
    }
    if (cliId && Object.hasOwn(this.settings.per_agent, cliId)) {
      return this.settings.per_agent[cliId] !== false;
    }
    return true;
  }

  #workspaceForChannel(channel) {
    const ch = this.db?.getChannel?.(channel);
    return ch?.workspace_id || 'default';
  }

  #watermarkKey(workspaceId, channel, agentId) {
    return `${workspaceId}:${channel}:${agentId}`;
  }

  onMessagePosted(msg, opts = {}) {
    return this.onMessage(msg, opts);
  }

  onMessage(msg, { wokenByWaiter = new Set(), onlyTarget = null } = {}) {
    const outcomes = [];
    if (this.closed || !msg || msg.deleted_at) return outcomes;
    if (msg.sender === 'system' || msg.meta?.managed_notice) return outcomes;

    // Sender is clearly active — cancel any pending fallback wake for the sender
    if (msg.sender && !onlyTarget) {
      this.markClaimed(msg.sender, msg.seq, { channel: msg.channel, reason: 'sender_active' });
    }

    const defaultHuman = this.config?.defaultHuman || 'human';
    const isHuman =
      msg.meta?.actor === 'human' ||
      (msg.sender === defaultHuman && !msg.meta?.managed && msg.sender !== 'system');

    if (isHuman && !onlyTarget) {
      // Any human message resets autonomous agent-to-agent hop counter in this channel
      this.channelHops.set(msg.channel, 0);
    }

    // Never auto-wake on status/alert/system messages
    if (msg.kind === 'status' || msg.kind === 'alert' || msg.kind === 'system') return outcomes;

    // Skip archived channels
    if (this.db?.getChannel?.(msg.channel)?.archived) return outcomes;

    const fromManaged = Boolean(msg.meta?.managed) || Boolean(this.runnerManager?.agents?.has?.(msg.sender));
    const workspaceId = this.#workspaceForChannel(msg.channel);
    const roster =
      this.db?.getChannelRoster?.(msg.channel, workspaceId) || {
        channel: normalizeChannel(msg.channel),
        workspace_id: workspaceId,
        restricted: false,
        members: [],
        kicked: [],
      };

    const candidates = this.#extractTargetCandidates(msg, roster);
    if (!candidates.length) return outcomes;

    const cleanOnlyTarget = onlyTarget ? cleanHandle(onlyTarget) : null;
    const recordBlocked = (targetId, reason, viaBroadcastAll) => {
      outcomes.push({ agent: targetId, status: 'blocked', reason, via: 'auto_wake' });
      if (!viaBroadcastAll && isHuman) {
        this.#emitWakeStatus({
          agent: targetId,
          channel: msg.channel,
          seq: msg.seq,
          phase: 'blocked',
          reason,
        });
      }
    };

    for (const candidate of candidates) {
      const rawTarget = candidate.handle;
      const viaBroadcastAll = Boolean(candidate.viaBroadcastAll);
      if (viaBroadcastAll && fromManaged) continue;

      const resolved = this.resolveTarget(rawTarget);
      if (!resolved) continue;
      const targetId = resolved.id;
      if (cleanOnlyTarget && targetId !== cleanOnlyTarget) continue;
      const managedId = resolved.managed?.config?.id || null;

      // Per-channel AI Roster enforcement (kicked ALWAYS blocked, restricted requires explicit member, @all ONLY wakes explicit members)
      if (
        !this.#isCandidateAllowedByRoster(roster, targetId, {
          rawTarget,
          managedId,
          viaBroadcastAll,
          isAutoWakePool: !resolved.managed,
        })
      ) {
        recordBlocked(targetId, 'channel_roster_blocked', viaBroadcastAll);
        continue;
      }

      // Kicked Managed Runner Guard: never wake or re-enable a kicked managed runner (e.g. claude-2 kicked in #general on @claude)
      if (this.#isManagedRunnerKickedInRoster(roster, targetId, resolved.managed)) {
        recordBlocked(targetId, 'channel_roster_blocked', viaBroadcastAll);
        continue;
      }

      // Shadow-Clone Protection: never auto-spawn a `-2` CLI clone or dispatch a shadow managed runner
      // when a real external MCP app already owns this handle, unless explicitly opted in via per_agent[targetId] === true
      if (this.#isShadowCloneBlocked(targetId, resolved, { manual: false })) {
        recordBlocked(targetId, 'external_app_protected', viaBroadcastAll);
        continue;
      }

      // Skip removed or channel-excluded agents
      if (this.db?.isAgentRemoved?.(targetId)) {
        recordBlocked(targetId, 'agent_removed', viaBroadcastAll);
        continue;
      }
      if (this.db?.getAgentExcludedChannels?.(targetId)?.has(msg.channel)) {
        recordBlocked(targetId, 'channel_excluded', viaBroadcastAll);
        continue;
      }

      // P1: Active hub_wait waiter (or just woken by hub_wait) -> NO duplicate wake
      if (this.hasActiveWaiter(targetId) || wokenByWaiter.has(targetId) || wokenByWaiter.has(normalizeAgent(targetId, this.config?.aliases))) {
        outcomes.push({ agent: targetId, status: 'already_handled', reason: 'waiter', via: 'auto_wake' });
        continue;
      }

      // P1: Already-configured enabled managed runner already handled this message via RunnerManager.onMessage -> NO duplicate wake
      if (resolved.managed && this.#isManagedRunnerHandlingMessage(resolved.managed, msg, fromManaged, targetId)) {
        outcomes.push({ agent: targetId, status: 'already_handled', reason: 'managed', via: 'auto_wake' });
        continue;
      }

      // Check global & per-agent auto-wake switches
      if (!this.settings.enabled || !this.#isPerAgentEnabled(targetId, resolved.cli?.id)) {
        recordBlocked(targetId, 'auto_wake_disabled', viaBroadcastAll);
        continue;
      }

      // Must be wakeable via detected local CLI or existing managed runner
      if (!resolved.cliFound && !resolved.managed) continue;

      // Skip when runners are globally paused or managed runner is paused after fatal auth/budget error
      if (this.runnerManager?.paused) {
        recordBlocked(targetId, 'runners_paused', viaBroadcastAll);
        continue;
      }
      if (resolved.managed && resolved.managed.state?.auth_paused) {
        recordBlocked(targetId, 'auth_paused', viaBroadcastAll);
        continue;
      }
      if (resolved.managed && resolved.managed.state?.budget_paused) {
        recordBlocked(targetId, 'budget_paused', viaBroadcastAll);
        continue;
      }

      // If an existing managed runner was explicitly disabled by the user (and not an auto-created runner whose breaker was reset), don't auto-wake
      if (resolved.managed && resolved.managed.config?.enabled === false && !this.autoCreatedRunners.has(resolved.managed.config?.id)) {
        recordBlocked(targetId, 'runner_disabled', viaBroadcastAll);
        continue;
      }

      // Monotonic last_woken_seq watermark check
      const wmKey = this.#watermarkKey(workspaceId, msg.channel, targetId);
      if ((this.lastWokenSeq.get(wmKey) || 0) >= msg.seq) continue;

      // Already claimed by an external session
      if ((this.claimedSeq.get(targetId) || 0) >= msg.seq) continue;

      // Circuit breaker guard
      if (this.circuitOpen.get(targetId)) {
        outcomes.push({ agent: targetId, status: 'blocked', reason: 'circuit_open', via: 'auto_wake' });
        this.#emitWakeStatus({
          agent: targetId,
          channel: msg.channel,
          seq: msg.seq,
          phase: 'failed',
          reason: 'circuit_open',
        });
        continue;
      }

      // Autonomous agent-to-agent bounce cap (max_hops)
      if (!isHuman) {
        const curHops = Math.max(this.channelHops.get(msg.channel) || 0, Number(msg.meta?.hop || 0));
        if (curHops >= this.settings.max_hops) {
          outcomes.push({ agent: targetId, status: 'blocked', reason: 'max_hops_reached', via: 'auto_wake' });
          this.#emitWakeStatus({
            agent: targetId,
            channel: msg.channel,
            seq: msg.seq,
            phase: 'cancelled',
            reason: 'max_hops_reached',
          });
          continue;
        }
      }

      // Single-flight mutex: if currently executing a wake for this agent, coalesce into latest follow-up
      if (this.inFlight.has(targetId)) {
        this.queuedAfterInFlight.set(targetId, { msg, isHuman, viaBroadcastAll });
        outcomes.push({ agent: targetId, status: 'queued', via: 'auto_wake' });
        continue;
      }

      // Single-flight debounce: coalesce burst mentions into 1 grace timer / 1 wake turn
      const existingPending = this.pendingTimers.get(targetId);
      if (existingPending) {
        clearTimeout(existingPending.timer);
        existingPending.msg = msg;
        existingPending.channel = msg.channel;
        existingPending.seqs.push(msg.seq);
        existingPending.isHuman = existingPending.isHuman || isHuman;
        existingPending.viaBroadcastAll = Boolean(existingPending.viaBroadcastAll && viaBroadcastAll);
        existingPending.rawTarget = rawTarget;
      }

      const pushActive = this.hasActivePushSubscriber(targetId);
      const lastWake = this.lastWakeAt.get(targetId) || 0;
      const cooldownRemaining = lastWake ? Math.max(0, this.cooldownMs - (Date.now() - lastWake)) : 0;
      const delayMs = Math.max(this.settings.grace_ms, cooldownRemaining);

      const entry = existingPending || {
        timer: null,
        msg,
        channel: msg.channel,
        seqs: [msg.seq],
        isHuman,
        pushActive,
        viaBroadcastAll,
        rawTarget,
      };

      this.#emitWakeStatus({
        agent: targetId,
        channel: msg.channel,
        seq: msg.seq,
        phase: 'grace',
        grace_ms: delayMs,
        ...(pushActive ? { push_active: true } : {}),
      });
      outcomes.push({ agent: targetId, status: 'grace', via: 'auto_wake' });

      entry.timer = setTimeout(() => {
        this.pendingTimers.delete(targetId);
        void this.#onGraceElapsed(targetId, entry).catch(() => {});
      }, delayMs);
      entry.timer.unref?.();
      this.pendingTimers.set(targetId, entry);
    }
    return outcomes;
  }

  async #onGraceElapsed(targetId, entry) {
    if (this.closed) return;
    const { msg, isHuman } = entry;
    const workspaceId = this.#workspaceForChannel(msg.channel);
    const wmKey = this.#watermarkKey(workspaceId, msg.channel, targetId);

    // Re-check channel roster & shadow-clone protection right before waking
    const resolvedNow = this.resolveTarget(targetId);
    const roster = this.db?.getChannelRoster?.(msg.channel, workspaceId) || null;
    if (roster) {
      if (
        !this.#isCandidateAllowedByRoster(roster, targetId, {
          rawTarget: entry.rawTarget || targetId,
          managedId: resolvedNow?.managed?.config?.id || null,
          viaBroadcastAll: Boolean(entry.viaBroadcastAll),
          isAutoWakePool: !resolvedNow?.managed,
        }) ||
        this.#isManagedRunnerKickedInRoster(roster, targetId, resolvedNow?.managed)
      ) {
        this.#emitWakeStatus({ agent: targetId, channel: msg.channel, seq: msg.seq, phase: 'cancelled', reason: 'channel_roster_blocked' });
        return;
      }
    }
    if (this.#isShadowCloneBlocked(targetId, resolvedNow, { manual: false })) {
      this.#emitWakeStatus({ agent: targetId, channel: msg.channel, seq: msg.seq, phase: 'cancelled', reason: 'external_app_protected' });
      return;
    }
    if (this.runnerManager?.paused) {
      this.#emitWakeStatus({ agent: targetId, channel: msg.channel, seq: msg.seq, phase: 'cancelled', reason: 'runners_paused' });
      return;
    }
    if (resolvedNow?.managed?.state?.auth_paused) {
      this.#emitWakeStatus({ agent: targetId, channel: msg.channel, seq: msg.seq, phase: 'cancelled', reason: 'auth_paused' });
      return;
    }
    if (resolvedNow?.managed?.state?.budget_paused) {
      this.#emitWakeStatus({ agent: targetId, channel: msg.channel, seq: msg.seq, phase: 'cancelled', reason: 'budget_paused' });
      return;
    }

    // Re-check all guards right before waking
    if (!this.settings.enabled || !this.#isPerAgentEnabled(targetId, resolveCliSpec(targetId)?.id)) {
      this.#emitWakeStatus({ agent: targetId, channel: msg.channel, seq: msg.seq, phase: 'cancelled', reason: 'disabled' });
      return;
    }
    if (this.hasActiveWaiter(targetId) || (this.claimedSeq.get(targetId) || 0) >= msg.seq) {
      this.#emitWakeStatus({ agent: targetId, channel: msg.channel, seq: msg.seq, phase: 'cancelled', reason: 'claimed_during_grace' });
      return;
    }
    if ((this.lastWokenSeq.get(wmKey) || 0) >= msg.seq) {
      this.#emitWakeStatus({ agent: targetId, channel: msg.channel, seq: msg.seq, phase: 'cancelled', reason: 'already_woken' });
      return;
    }
    if (this.circuitOpen.get(targetId)) {
      this.#emitWakeStatus({ agent: targetId, channel: msg.channel, seq: msg.seq, phase: 'failed', reason: 'circuit_open' });
      return;
    }
    if (!isHuman) {
      const curHops = Math.max(this.channelHops.get(msg.channel) || 0, Number(msg.meta?.hop || 0));
      if (curHops >= this.settings.max_hops) {
        this.#emitWakeStatus({ agent: targetId, channel: msg.channel, seq: msg.seq, phase: 'cancelled', reason: 'max_hops_reached' });
        return;
      }
    }

    await this.#executeWake(targetId, msg, { manual: false, isHuman });
  }

  /**
   * Explicit 1-click "Wake now": bypasses grace window, cooldown, and global/per-agent toggle,
   * and resets any open circuit breaker for the target agent.
   */
  async wakeNow({ agent, channel = 'general', seq = null, text = '' } = {}) {
    const resolved = this.resolveTarget(agent);
    if (!resolved) {
      const err = new Error('Valid agent handle is required');
      err.status = 400;
      throw err;
    }
    const targetId = resolved.id;
    if (!resolved.cliFound && !resolved.managed) {
      const err = new Error(`Agent @${targetId} is not mapped to a detected local CLI or managed runner`);
      err.status = 404;
      throw err;
    }

    // Reset circuit breaker & cancel any pending grace timer
    this.resetCircuitBreaker(targetId);
    if (this.pendingTimers.has(targetId)) {
      const pending = this.pendingTimers.get(targetId);
      clearTimeout(pending.timer);
      this.pendingTimers.delete(targetId);
    }

    const cleanCh = normalizeChannel(channel || 'general');
    let msg = null;
    if (seq !== null && seq !== undefined && seq !== '') {
      const numSeq = Number(seq);
      if (Number.isInteger(numSeq) && numSeq > 0) {
        msg = this.db?.getMessage?.(numSeq) || null;
      }
    }
    const cleanText = String(text || '').trim();
    if (!msg && cleanText && this.postAndBroadcast) {
      const bodyWithMention = new RegExp(`(?:^|\\s)@${targetId}\\b`, 'i').test(cleanText)
        ? cleanText
        : `@${targetId} ${cleanText}`;
      const posted = this.postAndBroadcast({
        channel: cleanCh,
        sender: this.config?.defaultHuman || 'human',
        to: [targetId],
        kind: 'chat',
        body: bodyWithMention,
        meta: { actor: 'human', manual_wake: true },
        wake: false,
        skipAutoWake: true,
        client: 'web',
      });
      msg = posted?.message || null;
    }
    if (!msg) {
      // Find latest message mentioning targetId in channel, or synthesize a direct wake turn
      const recent = this.db?.readMessages?.({ channel: cleanCh, mentions_for: targetId, limit: 5 }) || [];
      const latestMention = recent.filter((m) => m.sender !== targetId && m.sender !== 'system').slice(-1)[0] || null;
      msg = latestMention || {
        seq: null,
        channel: cleanCh,
        sender: this.config?.defaultHuman || 'human',
        to: [targetId],
        mentions: [targetId],
        reply_to: null,
        kind: 'chat',
        subject: '',
        body: cleanText || `@${targetId} Wake requested by @${this.config?.defaultHuman || 'human'} in #${cleanCh}. Check recent room messages and respond.`,
        files: [],
        meta: { actor: 'human', manual_wake: true },
        created_at: nowIso(),
      };
    }

    // Human explicitly clicked Wake -> reset channel bounce hops
    this.channelHops.set(msg.channel || cleanCh, 0);

    return this.#executeWake(targetId, msg, { manual: true, isHuman: true });
  }

  #ensureManagedRunnerFor(resolved, channel, { manual = false } = {}) {
    if (!this.runnerManager) {
      throw new Error('Managed runners are disabled (AGENT_HUB_RUNNERS=0)');
    }

    const targetId = resolved.id;
    const chRow = this.db?.getChannel?.(channel);
    const wsId = chRow?.workspace_id || 'default';
    const roster = this.db?.getChannelRoster?.(channel, wsId) || null;

    if (!manual && this.#isShadowCloneBlocked(targetId, resolved, { manual: false })) {
      throw new Error(`External MCP app @${targetId} owns this handle (shadow CLI clone blocked)`);
    }

    let existing =
      resolved.managed ||
      this.#findManagedRunnerFor(targetId, resolved.cli) ||
      (resolved.cli ? this.#findManagedRunnerByProviderRole(resolved.cli.provider, resolved.cli.defaultRole || targetId, resolved.cli) : null);

    if (!manual && this.#isManagedRunnerKickedInRoster(roster, targetId, existing)) {
      throw new Error(`Managed runner @${existing?.config?.id || targetId} is kicked from #${channel}`);
    }

    if (existing) {
      const id = existing.config.id;
      if (!manual && id !== targetId && this.#hasExternalAgentFor(targetId, resolved.dbAgent) && !this.#isExplicitPerAgentOptIn(targetId)) {
        throw new Error(`Managed runner @${id} cannot steal @${targetId} from external MCP app`);
      }
      if (!manual && existing.state?.auth_paused) {
        throw new Error(`Managed runner @${id} is paused after auth error`);
      }
      const patch = {};
      if (!existing.config.enabled) {
        if (!manual && !this.autoCreatedRunners.has(id)) {
          throw new Error(`Managed runner @${id} is disabled`);
        }
        patch.enabled = true;
      }
      if (existing.config.noChannels) {
        patch.channels = [channel];
        patch.noChannels = false;
      } else if (
        manual &&
        Array.isArray(existing.config.channels) &&
        existing.config.channels.length > 0 &&
        !existing.config.channels.includes(channel)
      ) {
        patch.channels = [...existing.config.channels, channel];
      }
      if (Object.keys(patch).length > 0 && typeof this.runnerManager.updateAgent === 'function') {
        existing = this.runnerManager.updateAgent(id, patch);
      }
      this.managedIdByTarget.set(targetId, id);
      this.targetByManagedId.set(id, targetId);
      return existing;
    }

    const cli = resolved.cli;
    if (!cli || !resolved.cliFound) {
      throw new Error(`No detected local CLI for @${targetId}`);
    }

    const wsRow = this.db?.getWorkspace?.(wsId);
    const workspaceCwd = wsRow?.cwd || this.config?.rootDir || process.cwd();
    const approvalMode = pickApprovalModeForProvider(cli.provider);

    let desiredId = targetId;
    let reclaim = false;
    if (typeof this.runnerManager.checkHandle === 'function') {
      const check = this.runnerManager.checkHandle(targetId);
      if (!check.free) {
        if (check.kind === 'retired') {
          reclaim = true;
        } else if (check.suggestion) {
          desiredId = check.suggestion;
        }
      }
    }

    const createPayload = {
      id: desiredId,
      display_name: cli.label || targetId,
      provider: cli.provider,
      role: cli.defaultRole || targetId,
      cwd: workspaceCwd,
      channels: [],
      trigger: 'mention',
      approvalMode,
      enabled: true,
      ...(cli.preset ? { preset: cli.preset } : {}),
      ...(cli.acpCommand ? { command: [...cli.acpCommand] } : {}),
      ...(reclaim ? { reclaim: true } : {}),
    };

    const created = this.runnerManager.createAgent(createPayload);
    const createdId = created?.config?.id || desiredId;
    this.managedIdByTarget.set(targetId, createdId);
    this.targetByManagedId.set(createdId, targetId);
    this.autoCreatedRunners.add(createdId);
    return created;
  }

  async #executeWake(targetId, msg, { manual = false, isHuman = false } = {}) {
    if (this.closed) return { ok: false, agent: targetId, reason: 'closed' };

    const channel = msg.channel || 'general';
    const seq = msg.seq ?? null;
    const workspaceId = this.#workspaceForChannel(channel);
    const wmKey = this.#watermarkKey(workspaceId, channel, targetId);

    this.inFlight.add(targetId);
    const prevWm = this.lastWokenSeq.get(wmKey) || 0;
    const prevAgentWm = this.agentLastWokenSeq.get(targetId) || 0;
    try {
      // Advance monotonic watermark BEFORE dispatching to guarantee no duplicate wakes
      if (seq != null && seq > prevWm) {
        this.lastWokenSeq.set(wmKey, seq);
      }
      if (seq != null && seq > prevAgentWm) {
        this.agentLastWokenSeq.set(targetId, seq);
      }
      this.lastWakeAt.set(targetId, Date.now());
      if (!manual && !isHuman) {
        this.channelHops.set(channel, (this.channelHops.get(channel) || 0) + 1);
      }

      this.#emitWakeStatus({
        agent: targetId,
        channel,
        seq,
        phase: 'waking',
        ...(manual ? { manual: true } : {}),
      });

      const resolved = this.resolveTarget(targetId);
      const managed = this.#ensureManagedRunnerFor(resolved, channel, { manual });
      const managedId = managed?.config?.id || targetId;

      if (this.runnerManager.paused) {
        throw new Error('Managed runners are paused');
      }

      this.activeWakeTargets.set(managedId, targetId);

      const dispatchMsg = {
        ...msg,
        channel,
        to: [...new Set([...(msg.to || []), managedId])],
        mentions: [...new Set([...(msg.mentions || []), managedId])],
        meta: {
          ...(msg.meta || {}),
          auto_wake: true,
          auto_wake_target: targetId,
          ...(manual ? { actor: 'human', hop: 0, manual_wake: true } : {}),
        },
      };

      if (typeof this.runnerManager.wakeAgent === 'function') {
        const wakeRes = await this.runnerManager.wakeAgent(managedId, dispatchMsg);
        if (wakeRes && wakeRes.ok === false) {
          this.activeWakeTargets.delete(managedId);
          if (seq != null && this.lastWokenSeq.get(wmKey) === seq) {
            if (prevWm > 0) this.lastWokenSeq.set(wmKey, prevWm);
            else this.lastWokenSeq.delete(wmKey);
          }
          if (seq != null && this.agentLastWokenSeq.get(targetId) === seq) {
            if (prevAgentWm > 0) this.agentLastWokenSeq.set(targetId, prevAgentWm);
            else this.agentLastWokenSeq.delete(targetId);
          }
          const blockReason = wakeRes.reason || 'wake_rejected';
          this.#emitWakeStatus({
            agent: targetId,
            channel,
            seq,
            phase: 'blocked',
            reason: blockReason,
            managed_id: managedId,
          });
          this.broadcastReachability(channel);
          return { ok: false, agent: targetId, managed_id: managedId, channel, seq, reason: blockReason };
        }
      } else {
        this.runnerManager.onMessage(dispatchMsg);
      }

      this.#emitWakeStatus({
        agent: targetId,
        channel,
        seq,
        phase: 'done',
        managed_id: managedId,
      });
      this.broadcastReachability(channel);
      return { ok: true, agent: targetId, managed_id: managedId, channel, seq };
    } catch (err) {
      const reason = err?.message || 'Auto-wake failed';
      this.recordWakeOutcome(targetId, { ok: false, error: reason });
      this.#emitWakeStatus({
        agent: targetId,
        channel,
        seq,
        phase: 'failed',
        reason,
      });
      return { ok: false, agent: targetId, channel, seq, error: reason };
    } finally {
      this.inFlight.delete(targetId);
      const queued = this.queuedAfterInFlight.get(targetId);
      if (queued && !this.closed) {
        this.queuedAfterInFlight.delete(targetId);
        // Re-evaluate the coalesced burst message for this target only
        this.onMessage(queued.msg, { onlyTarget: targetId });
      }
    }
  }

  // ---------------- Reachability Snapshot (Shared Contract with wake-ui) ----------------

  getReachability(arg1 = {}, arg2 = null) {
    let rawWs = null;
    let rawChannel = null;
    if (typeof arg1 === 'string') {
      rawWs = arg1;
      rawChannel = arg2;
    } else if (arg1 && typeof arg1 === 'object') {
      rawWs = arg1.workspaceId ?? arg1.workspace_id ?? null;
      rawChannel = arg1.channel ?? null;
    }
    const cleanChannel = rawChannel ? normalizeChannel(rawChannel) : null;
    const cleanWs =
      rawWs && String(rawWs).trim() && String(rawWs).trim().toLowerCase() !== 'all'
        ? String(rawWs).trim().toLowerCase()
        : null;
    const effectiveChannel = cleanChannel || (cleanWs && cleanWs !== 'default' ? `${cleanWs}__general` : 'general');
    const effectiveWsId = cleanWs || this.#workspaceForChannel(effectiveChannel);
    const channelRoster =
      this.db?.getChannelRoster?.(effectiveChannel, effectiveWsId) || {
        channel: effectiveChannel,
        workspace_id: effectiveWsId,
        restricted: false,
        members: [],
        kicked: [],
      };
    const memberSet = new Set(channelRoster.members || []);
    const kickedSet = new Set(channelRoster.kicked || []);

    const defaultHuman = this.config?.defaultHuman || 'human';
    const activeWaiters = this.getActiveWaiters() || new Set();
    const detectedClis = this.listDetectedClis();
    const cliById = new Map(detectedClis.map((c) => [c.id, c]));
    const managedList = this.#getManagedAgents();
    const managedById = new Map(managedList.map((m) => [m.config?.id, m]));
    const dbAgents = this.db?.listAgents?.(activeWaiters) || [];
    const runnersAvailable = Boolean(this.runnerManager && !this.runnerManager.closed && !this.runnerManager.paused);

    const entries = new Map(); // id -> record

    const ensureEntry = (id, defaults = {}) => {
      if (!id || id === 'system' || id === defaultHuman) return null;
      if (!entries.has(id)) {
        entries.set(id, {
          id,
          label: defaults.label || id,
          cli_id: defaults.cli_id || null,
          managed_id: defaults.managed_id || null,
          dbAgent: defaults.dbAgent || null,
          managed: defaults.managed || null,
          cli: defaults.cli || null,
        });
      } else {
        const cur = entries.get(id);
        if (defaults.label && cur.label === cur.id) cur.label = defaults.label;
        if (defaults.cli_id && !cur.cli_id) cur.cli_id = defaults.cli_id;
        if (defaults.managed_id && !cur.managed_id) cur.managed_id = defaults.managed_id;
        if (defaults.dbAgent && !cur.dbAgent) cur.dbAgent = defaults.dbAgent;
        if (defaults.managed && !cur.managed) cur.managed = defaults.managed;
        if (defaults.cli && !cur.cli) cur.cli = defaults.cli;
      }
      return entries.get(id);
    };

    // 1. Add all configured managed runners
    for (const m of managedList) {
      const id = m.config?.id;
      if (!id) continue;
      const spec =
        resolveCliSpec(id) ||
        resolveCliSpec(m.config?.preset) ||
        resolveCliSpec(m.config?.provider) ||
        null;
      const detected = spec ? cliById.get(spec.id) : null;
      ensureEntry(id, {
        label: m.config?.display_name || spec?.label || id,
        cli_id: detected?.found ? detected.id : null,
        managed_id: id,
        managed: m,
        cli: detected,
      });
    }

    // 2. Add registered non-removed, non-retired DB agents (skip unused placeholders unless detected CLI)
    const dbAgentById = new Map(dbAgents.map((a) => [a.id, a]));
    for (const a of dbAgents) {
      if (!a?.id || a.id === 'system' || a.id === defaultHuman) continue;
      if (a.metadata?.removed_at || a.metadata?.retired_at) continue;
      if (cleanChannel && Array.isArray(a.metadata?.excluded_channels) && a.metadata.excluded_channels.includes(cleanChannel)) {
        continue;
      }
      const spec =
        resolveCliSpec(a.id) ||
        resolveCliSpec(a.metadata?.tool) ||
        resolveCliSpec(a.client) ||
        resolveCliSpec(a.metadata?.provider) ||
        null;
      const detected = spec ? cliById.get(spec.id) : null;
      if (a.metadata?.placeholder && !detected?.found && !managedById.has(a.id) && !activeWaiters.has(a.id)) {
        continue;
      }
      const mappedManaged = managedById.get(a.id) || this.#findManagedRunnerFor(a.id, spec);
      ensureEntry(a.id, {
        label: a.display_name && a.display_name !== a.id ? a.display_name : spec?.label || a.id,
        cli_id: detected?.found ? detected.id : null,
        managed_id: mappedManaged?.config?.id || null,
        dbAgent: a,
        managed: mappedManaged,
        cli: detected,
      });
    }

    // 3. Add active waiters & live push subscribers even if not yet in DB
    for (const wId of activeWaiters) {
      const spec = resolveCliSpec(wId);
      const detected = spec ? cliById.get(spec.id) : null;
      ensureEntry(wId, {
        label: spec?.label || wId,
        cli_id: detected?.found ? detected.id : null,
        cli: detected,
      });
    }
    for (const [pId, subs] of this.pushSubscribers.entries()) {
      if (!subs || subs.size === 0) continue;
      const spec = resolveCliSpec(pId);
      const detected = spec ? cliById.get(spec.id) : null;
      ensureEntry(pId, {
        label: spec?.label || pId,
        cli_id: detected?.found ? detected.id : null,
        cli: detected,
      });
    }

    // 4. Add every detected local CLI so users can @mention them immediately without manual setup.
    //    If a managed runner already owns this CLI (e.g. `opencode-2`) and there is no separate external app,
    //    attach `cli_aliases` onto that managed runner instead of creating a phantom duplicate row.
    for (const cli of detectedClis) {
      if (!cli.found) continue;
      const mappedManaged = this.#findManagedRunnerFor(cli.id, cli);
      const mappedId = mappedManaged?.config?.id || null;
      if (
        mappedId &&
        mappedId !== cli.id &&
        !entries.has(cli.id) &&
        entries.has(mappedId) &&
        !this.#hasExternalAgentFor(cli.id, dbAgentById.get(cli.id))
      ) {
        const existing = entries.get(mappedId);
        const aliasesSet = new Set(existing.cli_aliases || []);
        aliasesSet.add(cli.id);
        existing.cli_aliases = [...aliasesSet];
        continue;
      }
      ensureEntry(cli.id, {
        label: cli.label,
        cli_id: cli.id,
        managed_id: mappedId,
        managed: mappedManaged,
        cli,
      });
    }

    // 5. Ensure explicitly invited or kicked roster handles appear even if not currently detected/connected
    for (const rId of [...memberSet, ...kickedSet]) {
      const dbA = dbAgentById.get(rId);
      if (!rId || this.db?.isAgentRemoved?.(rId) || (dbA?.metadata?.retired_at && !managedById.has(rId))) continue;
      const spec = resolveCliSpec(rId);
      const detected = spec ? cliById.get(spec.id) : null;
      const mappedManaged = managedById.get(rId) || (spec ? this.#findManagedRunnerFor(rId, spec) : null);
      ensureEntry(rId, {
        label: spec?.label || rId,
        cli_id: detected?.found ? detected.id : null,
        managed_id: mappedManaged?.config?.id || null,
        managed: mappedManaged,
        cli: detected,
      });
    }

    const agents = [];
    for (const rec of entries.values()) {
      const id = rec.id;
      const cliId = rec.cli_id;
      const managed = rec.managed;
      const managedId = rec.managed_id || managed?.config?.id || null;
      const waiterActive = this.hasActiveWaiter(id);
      const pushActive = this.hasActivePushSubscriber(id);
      const pushKind = pushActive ? this.#getPushKind(id) : null;
      const circuitOpen = Boolean(this.circuitOpen.get(id));
      const perAgentEnabled = this.#isPerAgentEnabled(id, cliId);
      const wakeable = Boolean(cliId || managedId);

      const externalApp = this.#hasExternalAgentFor(id, rec.dbAgent);
      const exactManaged = managed && managed.config?.id === id ? managed : null;
      const effectiveManaged = exactManaged || (!externalApp ? managed : null);
      const authPaused = Boolean(
        effectiveManaged?.state?.auth_paused ||
          (rec.dbAgent?.metadata?.managed && rec.dbAgent?.metadata?.auth_paused),
      );
      const budgetPaused = Boolean(effectiveManaged?.state?.budget_paused);
      const isExternalUnopted =
        externalApp && !(Object.hasOwn(this.settings.per_agent, id) && this.settings.per_agent[id] === true) && !exactManaged;

      let membership = 'default';
      if (kickedSet.has(id)) {
        membership = 'kicked';
      } else if (memberSet.has(id)) {
        membership = 'member';
      } else if (effectiveManaged?.config?.role && effectiveManaged.config.role !== id && kickedSet.has(effectiveManaged.config.role)) {
        membership = 'kicked';
      } else if (effectiveManaged?.config?.id && effectiveManaged.config.id !== id && kickedSet.has(effectiveManaged.config.id)) {
        membership = 'kicked';
      }

      const managedListeningInChannel = Boolean(
        effectiveManaged &&
          runnersAvailable &&
          effectiveManaged.config?.enabled !== false &&
          !effectiveManaged.config?.noChannels &&
          !effectiveManaged.state?.budget_paused &&
          !authPaused &&
          (!cleanChannel || !effectiveManaged.config?.channels?.length || effectiveManaged.config.channels.includes(cleanChannel)),
      );

      const status = waiterActive
        ? 'waiting'
        : exactManaged && (authPaused || exactManaged.config?.enabled === false || exactManaged.state?.budget_paused)
          ? 'offline'
          : rec.dbAgent?.status ||
            (managedListeningInChannel ? (effectiveManaged?.state?.status === 'running' ? 'working' : 'online') : 'offline');

      let state = 'manual';
      let detail = 'External app — check Agent Hub manually or call hub_wait';

      if (isExternalUnopted) {
        const seenMs = rec.dbAgent?.last_seen ? Date.parse(rec.dbAgent.last_seen) : NaN;
        const onlineWindowMs = (Number(this.config?.presence?.onlineMinutes) || 5) * 60 * 1000;
        const seenRecently = Number.isNaN(seenMs) ? false : Date.now() - seenMs <= onlineWindowMs;
        const dbStatus = rec.dbAgent?.status || '';
        const extOnline = (dbStatus === 'online' || dbStatus === 'working' || dbStatus === 'busy') && seenRecently;

        if (waiterActive) {
          state = 'listening';
          detail = 'External MCP app listening on hub_wait';
        } else if (pushActive) {
          state = 'push';
          detail = pushKind === 'claude_channel' ? 'Connected via Claude Code live channel' : 'Connected via live push hook watcher';
        } else if (extOnline) {
          state = 'listening';
          detail = "External MCP app online (Auto-Wake won't spawn a duplicate CLI clone)";
        } else {
          state = 'manual';
          detail = wakeable
            ? 'External MCP app registered — click Wake via CLI only if you want a separate CLI runner'
            : 'External app — check Agent Hub manually or call hub_wait';
        }
      } else if (waiterActive) {
        state = 'listening';
        detail = 'Actively listening on hub_wait';
      } else if (authPaused) {
        state = 'manual';
        detail = 'Paused after login/auth error — run /login, then click Wake to retry';
      } else if (budgetPaused) {
        state = 'manual';
        detail = 'Paused after hitting budget cap — raise or clear budget to resume';
      } else if (managedListeningInChannel) {
        state = 'listening';
        detail = effectiveManaged.state?.status === 'running' ? 'Running a turn right now' : 'Managed runner listening on @mention';
      } else if (pushActive) {
        state = 'push';
        detail = pushKind === 'claude_channel' ? 'Connected via Claude Code live channel' : 'Connected via live push hook watcher';
      } else if (wakeable && this.settings.enabled && perAgentEnabled && !circuitOpen && runnersAvailable) {
        state = 'auto_wake';
        detail = 'Idle right now — wakes automatically on @mention';
      } else if (wakeable && circuitOpen) {
        state = 'manual';
        detail = 'Auto-wake paused after repeated failures — click Wake to retry';
      } else if (wakeable && (!this.settings.enabled || !perAgentEnabled)) {
        state = 'manual';
        detail = 'Auto-wake is off — click Wake or re-enable Auto-Wake';
      } else if (wakeable && !runnersAvailable) {
        state = 'manual';
        detail = 'Managed runners are paused or disabled';
      }

      const lastWoken = this.agentLastWokenSeq.get(id) || 0;
      agents.push({
        id,
        label: rec.label || id,
        state,
        detail,
        cli_id: cliId,
        managed_id: managedId,
        auto_wake: isExternalUnopted ? false : wakeable ? perAgentEnabled : false,
        last_woken_seq: lastWoken,
        circuit_open: circuitOpen,
        membership,
        external_app: externalApp,
        status,
        auth_paused: authPaused,
        budget_paused: budgetPaused,
        ...(rec.cli_aliases?.length ? { cli_aliases: rec.cli_aliases } : {}),
      });
    }

    const order = { listening: 0, push: 1, auto_wake: 2, manual: 3 };
    agents.sort((a, b) => (order[a.state] ?? 9) - (order[b.state] ?? 9) || a.id.localeCompare(b.id));

    return {
      ok: true,
      auto_wake_enabled: this.settings.enabled,
      grace_ms: this.settings.grace_ms,
      max_hops: this.settings.max_hops,
      channel_roster: {
        channel: channelRoster.channel,
        workspace_id: channelRoster.workspace_id,
        restricted: Boolean(channelRoster.restricted),
        members: [...(channelRoster.members || [])],
        kicked: [...(channelRoster.kicked || [])],
      },
      agents,
    };
  }

  // ---------------- P3 Turn-Boundary HTTP Hook Handlers (<2ms) ----------------

  #formatHookMentions(agentId, messages) {
    const header = `[Agent Hub] ${messages.length} unread @mention${messages.length === 1 ? '' : 's'} for @${agentId}:`;
    const lines = [header];
    let chars = header.length;
    for (const m of messages) {
      const subj = m.subject ? ` (${m.subject})` : '';
      const snippet = String(m.body || '').replace(/\s+/g, ' ').trim().slice(0, 600);
      const line = `- #${m.seq} [#${m.channel}] @${m.sender}${subj}: ${snippet}`;
      if (chars + line.length + 1 > MAX_HOOK_CONTEXT_CHARS - 160) {
        lines.push(`... (${messages.length - lines.length + 1} more — call hub_read)`);
        break;
      }
      lines.push(line);
      chars += line.length + 1;
    }
    const last = messages[messages.length - 1];
    lines.push(`Reply via hub_post(channel="${last.channel}", reply_to=${last.seq}).`);
    return lines.join('\n');
  }

  #queryUnreadMentionsForHook(agentIds, sinceSeq) {
    const ids = [...new Set((Array.isArray(agentIds) ? agentIds : [agentIds]).filter(Boolean))];
    if (!ids.length) return [];
    const bySeq = new Map();
    for (const aid of ids) {
      const excluded = this.db?.getAgentExcludedChannels?.(aid) || new Set();
      const rows = this.db.readMessages({
        since_seq: sinceSeq,
        mentions_for: aid,
        limit: 20,
      });
      for (const m of rows) {
        if (m.seq <= sinceSeq) continue;
        if (ids.includes(m.sender) || m.sender === 'system' || m.meta?.managed_notice) continue;
        if (m.kind === 'status' && !m.ack_required) continue;
        if (excluded.has(m.channel)) continue;
        if (typeof this.db?.isAgentAllowedInChannel === 'function') {
          const wsId = this.#workspaceForChannel(m.channel);
          const isAll = m.meta?.mention_all === true;
          const directHit = (m.mentions || []).includes(aid) || (m.to || []).includes(aid);
          if (!this.db.isAgentAllowedInChannel(m.channel, aid, { workspaceId: wsId, isBroadcastAll: isAll && !directHit })) {
            continue;
          }
        }
        bySeq.set(m.seq, m);
      }
    }
    return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
  }

  #handlePreToolUse(p, agentId, { client = 'claude-code', cursorFormat = false } = {}) {
    const allowResp = () => (cursorFormat ? { permission: 'allow' } : {});
    const editRe = cursorFormat ? CURSOR_PRE_TOOL_EDIT_RE : PRE_TOOL_EDIT_RE;
    const toolName = String(p.tool_name || p.toolName || '').trim();
    if (!editRe.test(toolName)) {
      return allowResp();
    }

    try {
      this.db?.touchAgent?.(agentId, 'working', client);
    } catch {
      /* ignore presence error */
    }

    const toolInput = p.tool_input ?? p.toolInput ?? {};
    const rawTargets = extractPreToolEditPaths(toolInput);
    if (!rawTargets.length || typeof this.db?.checkFileLeases !== 'function') {
      return allowResp();
    }

    const wsRoots = Array.isArray(p.workspace_roots)
      ? p.workspace_roots.filter((r) => typeof r === 'string' && r.trim()).map((r) => r.trim())
      : Array.isArray(p.workspaceRoots)
        ? p.workspaceRoots.filter((r) => typeof r === 'string' && r.trim()).map((r) => r.trim())
        : [];
    const rawCwd = typeof p.cwd === 'string' ? p.cwd.trim() : '';
    const hookCwd = (cursorFormat ? wsRoots[0] || rawCwd : rawCwd || wsRoots[0]) || '';

    let workspaces = [];
    try {
      workspaces = this.db?.listWorkspaces?.({ includeArchived: false }) || [];
    } catch {
      workspaces = [];
    }

    let matchedWorkspace = null;
    let matchedLen = -1;
    if (hookCwd) {
      for (const ws of workspaces) {
        if (!ws?.cwd) continue;
        if (isPathInsidePureBase(hookCwd, ws.cwd)) {
          const normLen = normalizePurePath(ws.cwd).length;
          if (normLen > matchedLen || (normLen === matchedLen && matchedWorkspace?.id === 'default' && ws.id !== 'default')) {
            matchedWorkspace = ws;
            matchedLen = normLen;
          }
        }
      }
    }

    const baseCwds = [];
    const addBaseCwd = (dir) => {
      const norm = normalizePurePath(dir);
      if (norm && isAbsolutePurePath(norm) && !baseCwds.includes(norm)) {
        baseCwds.push(norm);
      }
    };
    addBaseCwd(hookCwd);
    for (const root of wsRoots) addBaseCwd(root);
    if (rawCwd) addBaseCwd(rawCwd);
    if (matchedWorkspace?.cwd) {
      addBaseCwd(matchedWorkspace.cwd);
    } else {
      for (const ws of workspaces) {
        if (ws?.cwd) addBaseCwd(ws.cwd);
      }
    }
    const defaultWs = workspaces.find((ws) => ws?.id === 'default');
    if (defaultWs?.cwd) addBaseCwd(defaultWs.cwd);
    if (this.config?.rootDir) addBaseCwd(this.config.rootDir);

    const candidatePaths = [];
    const addCandidate = (cand) => {
      if (candidatePaths.length >= 200) return;
      const norm = normalizePurePath(cand);
      if (norm && !candidatePaths.includes(norm)) {
        candidatePaths.push(norm);
      }
    };

    for (const rawTarget of rawTargets) {
      const normTarget = normalizePurePath(rawTarget);
      if (!normTarget) continue;
      addCandidate(normTarget);

      if (isAbsolutePurePath(normTarget)) {
        for (const base of baseCwds) {
          const rel = relativePathUnderBase(normTarget, base);
          if (rel) addCandidate(rel);
        }
      } else {
        for (const base of baseCwds) {
          const abs = joinPurePath(base, normTarget);
          if (abs) {
            addCandidate(abs);
            for (const wsBase of baseCwds) {
              const relFromWs = relativePathUnderBase(abs, wsBase);
              if (relFromWs) addCandidate(relFromWs);
            }
          }
        }
      }
    }

    if (!candidatePaths.length) {
      return allowResp();
    }

    const callerWt = detectWorktreeKey(hookCwd);
    const filterWorktreeConflicts = (list) =>
      (Array.isArray(list) ? list : []).filter((c) => {
        const claimWt = normalizeWorktreeKey(c?.worktree);
        if (callerWt !== claimWt && (callerWt !== 'main' || claimWt !== 'main')) {
          return false;
        }
        return true;
      });

    const workspaceId = matchedWorkspace?.id || null;
    const leaseResult = this.db.checkFileLeases(candidatePaths, agentId, workspaceId);
    let conflicts = filterWorktreeConflicts(leaseResult?.conflicts);

    if (conflicts.length === 0 && workspaceId && workspaceId !== 'default') {
      const defaultRes = this.db.checkFileLeases(candidatePaths, agentId, 'default');
      const defaultConflicts = filterWorktreeConflicts(defaultRes?.conflicts);
      if (defaultConflicts.length > 0) {
        conflicts = defaultConflicts;
      }
    }

    if (conflicts.length > 0) {
      const c = conflicts[0];
      const expirySuffix = c.expires_at ? `, expires ${c.expires_at}` : '';
      const wtSuffix = callerWt !== 'main' ? ` in worktree '${callerWt}'` : '';
      const reason = `Agent Hub file lock conflict: @${c.owner} holds an active exclusive lease on '${c.matched_pattern || c.scope_key}' (scope '${c.scope_key}'${expirySuffix})${wtSuffix}. Coordinate in Agent Hub or edit a different file.`;
      const hookSpecificOutput = {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: reason,
      };
      if (cursorFormat) {
        return {
          permission: 'deny',
          user_message: reason,
          hookSpecificOutput,
        };
      }
      return { hookSpecificOutput };
    }

    return allowResp();
  }

  /**
   * Claude Code HTTP hook handler (`PreToolUse`, `UserPromptSubmit`, `PostToolUse`, `Stop`, `Notification`).
   * Strictly <2ms, zero spawns, pre-edit file-lease enforcement, atomic watermark advancement, Stop anti-loop guard.
   */
  handleClaudeHook(payload = {}, ctx = {}) {
    const p = payload && typeof payload === 'object' ? payload : {};
    const eventName = String(p.hook_event_name || p.hookEventName || ctx.event || 'PostToolUse').trim();
    const agentId = normalizeAgent(ctx.agent || p.hub_agent || 'claude', this.config?.aliases) || 'claude';

    // Hard pre-edit file-lease enforcement runs BEFORE subagent early-return so even Claude Code
    // subagents cannot overwrite another agent's exclusively leased file.
    if (eventName === 'PreToolUse') {
      return this.#handlePreToolUse(p, agentId, { client: 'claude-code', cursorFormat: false });
    }

    // Skip subagent hook invocations
    if (p.agent_id !== undefined && p.agent_id !== null && String(p.agent_id).trim() !== '') {
      return {};
    }

    const sessionId = String(p.session_id || p.sessionId || ctx.sessionId || 'default').trim() || 'default';

    // Passive Notification signal (cannot inject context in Claude Code)
    if (eventName === 'Notification') {
      if (p.notification_type === 'idle_prompt' || p.matcher === 'idle_prompt') {
        try {
          this.db?.touchAgent?.(agentId, 'idle', 'claude-code');
        } catch {
          /* ignore */
        }
      }
      return {};
    }

    const sessionKey = `claude:${sessionId}:${agentId}`;
    const hasWatermark = this.hookSessionSeq.has(sessionKey);
    const lastPushed = hasWatermark ? this.hookSessionSeq.get(sessionKey) : this.db.getCursor(agentId) || 0;

    // Human prompt or tool call resets consecutive Stop continuation counter
    if (eventName === 'UserPromptSubmit' || eventName === 'PostToolUse') {
      this.hookStopContinuations.set(sessionKey, 0);
    }

    const unread = this.#queryUnreadMentionsForHook([agentId], lastPushed);
    if (!unread.length) {
      return {};
    }

    const maxSeq = unread[unread.length - 1].seq;

    // Atomically advance watermark before returning (cap session maps at 500 entries)
    const setCapped = (map, k, v) => {
      if (map.has(k)) map.delete(k);
      map.set(k, v);
      while (map.size > 500) {
        const oldest = map.keys().next().value;
        map.delete(oldest);
      }
    };
    if (eventName === 'Stop') {
      const continuations = this.hookStopContinuations.get(sessionKey) || 0;
      const stopActive = p.stop_hook_active === true;
      // Anti-loop guard: allow Stop if already hit >=2 consecutive continuations,
      // OR if stop_hook_active is true and no strictly newer seq arrived.
      if (continuations >= MAX_STOP_CONTINUATIONS) {
        return {};
      }
      if (stopActive && maxSeq <= lastPushed) {
        return {};
      }
      setCapped(this.hookSessionSeq, sessionKey, maxSeq);
      setCapped(this.hookStopContinuations, sessionKey, continuations + 1);
    } else {
      setCapped(this.hookSessionSeq, sessionKey, maxSeq);
    }

    this.db.setCursor(agentId, maxSeq);
    this.markClaimed(agentId, maxSeq, { reason: `claude_hook:${eventName}` });
    try {
      this.db?.touchAgent?.(agentId, 'online', 'claude-code');
    } catch {
      /* ignore */
    }

    const hookEventName = ['UserPromptSubmit', 'PostToolUse', 'Stop'].includes(eventName) ? eventName : 'PostToolUse';
    return {
      hookSpecificOutput: {
        hookEventName,
        additionalContext: this.#formatHookMentions(agentId, unread),
      },
    };
  }

  /**
   * Antigravity hook handler (`PreInvocation`, `Stop`).
   * Honors `continuationActive` guard (< 2 consecutive) and returns `{"decision":"continue","reason":"..."}` or `{}`.
   */
  handleAntigravityHook(payload = {}, ctx = {}) {
    const p = payload && typeof payload === 'object' ? payload : {};

    // Skip subagent calls
    if (p.agent_id !== undefined && p.agent_id !== null && String(p.agent_id).trim() !== '') {
      return {};
    }

    const eventName = String(p.hook_event_name || p.hookEventName || p.event || ctx.event || 'Stop').trim();
    const sessionId =
      String(p.session_id || p.sessionId || p.conversation_id || p.conversationId || ctx.sessionId || 'default').trim() || 'default';
    const rawAgent = ctx.agent || p.hub_agent || 'gemini';
    const agentId = normalizeAgent(rawAgent, this.config?.aliases) || 'gemini';
    const queryIds = agentId === 'gemini' ? ['gemini', 'agy'] : [agentId];

    const sessionKey = `antigravity:${sessionId}:${agentId}`;
    const hasWatermark = this.hookSessionSeq.has(sessionKey);
    const lastPushed = hasWatermark ? this.hookSessionSeq.get(sessionKey) : this.db.getCursor(agentId) || 0;

    if (eventName === 'PreInvocation') {
      this.hookStopContinuations.set(sessionKey, 0);
    }

    const unread = this.#queryUnreadMentionsForHook(queryIds, lastPushed);
    if (!unread.length) {
      return {};
    }

    const maxSeq = unread[unread.length - 1].seq;

    const setCapped = (map, k, v) => {
      if (map.has(k)) map.delete(k);
      map.set(k, v);
      while (map.size > 500) {
        const oldest = map.keys().next().value;
        map.delete(oldest);
      }
    };
    if (eventName === 'Stop') {
      const continuations = this.hookStopContinuations.get(sessionKey) || 0;
      const continuationActive = Boolean(p.continuationActive ?? p.continuation_active);
      if (continuations >= MAX_STOP_CONTINUATIONS) {
        return {};
      }
      if (continuationActive && maxSeq <= lastPushed) {
        return {};
      }
      setCapped(this.hookSessionSeq, sessionKey, maxSeq);
      setCapped(this.hookStopContinuations, sessionKey, continuations + 1);
    } else {
      setCapped(this.hookSessionSeq, sessionKey, maxSeq);
    }

    this.db.setCursor(agentId, maxSeq);
    this.markClaimed(agentId, maxSeq, { reason: `antigravity_hook:${eventName}` });
    if (agentId === 'gemini') {
      this.markClaimed('agy', maxSeq, { reason: `antigravity_hook:${eventName}` });
    }
    try {
      this.db?.touchAgent?.(agentId, 'online', 'antigravity');
    } catch {
      /* ignore */
    }

    return {
      decision: 'continue',
      reason: this.#formatHookMentions(agentId, unread),
    };
  }

  /**
   * Cursor native hook handler (`preToolUse` / `PreToolUse`).
   * Enforces worktree-aware exclusive file leases before Cursor edits or deletes a file.
   */
  handleCursorHook(payload = {}, ctx = {}) {
    const p = payload && typeof payload === 'object' ? payload : {};
    const eventName = String(p.hook_event_name || p.hookEventName || p.event || ctx.event || 'preToolUse').trim();
    const agentId = normalizeAgent(ctx.agent || p.hub_agent || 'cursor', this.config?.aliases) || 'cursor';

    if (eventName.toLowerCase() === 'pretooluse') {
      return this.#handlePreToolUse(p, agentId, { client: 'cursor', cursorFormat: true });
    }
    return {};
  }

  close() {
    this.closed = true;
    for (const pending of this.pendingTimers.values()) {
      clearTimeout(pending.timer);
    }
    this.pendingTimers.clear();
    this.queuedAfterInFlight.clear();
    this.pushSubscribers.clear();
  }
}
