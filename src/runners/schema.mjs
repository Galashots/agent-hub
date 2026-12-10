// Managed-agent configuration schema, validation, and provider capability metadata.
// A managed agent is an AI CLI (or BYO endpoint) that Agent Hub itself spawns and drives.
// Configs live in SQLite (runner_agents.config_json). They must never contain secrets:
// API keys are referenced by environment-variable NAME only (apiKeyEnv).

import { acpPresetById } from './presets.mjs';

export const PROVIDERS = {
  claude: {
    id: 'claude',
    label: 'Claude Code',
    command: 'claude',
    status: 'stable',
    models: ['', 'fable', 'opus', 'sonnet', 'haiku'],
    efforts: ['', 'low', 'medium', 'high', 'xhigh', 'max'],
    speeds: ['standard', 'fast'],
    contexts: ['default', '1m'],
    approvalModes: ['ask', 'auto-edits', 'auto_safe', 'auto', 'plan', 'read-only', 'yolo'],
    interactiveApprovals: true,
    defaultRole: 'claude',
    notes: 'Long-lived `claude -p` process speaking stream-json on stdin/stdout; tool approvals arrive as control_request/can_use_tool.',
  },
  codex: {
    id: 'codex',
    label: 'Codex CLI',
    command: 'codex',
    status: 'experimental',
    models: [''],
    efforts: ['', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
    speeds: ['standard', 'fast', 'ultrafast'],
    contexts: ['default'],
    approvalModes: ['read-only', 'ask', 'auto-edits', 'auto_safe', 'plan', 'yolo'],
    interactiveApprovals: true,
    defaultRole: 'codex',
    notes: 'Long-lived `codex app-server` JSON-RPC v2 session with live model discovery, interactive approvals, guarded Timed full auto (yolo), and live diffs (set transport="exec" for per-turn `codex exec`). Workspace-write sandbox keeps network off.',
  },
  antigravity: {
    id: 'antigravity',
    label: 'Antigravity CLI (agy) — Gemini models',
    command: 'agy',
    status: 'experimental',
    models: [''],
    efforts: ['', 'low', 'medium', 'high', 'xhigh', 'max'],
    speeds: ['standard'],
    contexts: ['default'],
    approvalModes: ['plan', 'auto-edits', 'ask', 'auto_safe', 'yolo'],
    interactiveApprovals: true,
    defaultRole: 'agy',
    notes:
      'Uses `agy acp` (Agent Client Protocol v1 over stdio) for interactive approvals & guarded Timed full auto (yolo), or `agy -p --output-format stream-json` per turn otherwise. Live models discovered via `agy models`. Each agy agent keeps an isolated home folder with filtered MCP config.',
  },
  omp: {
    id: 'omp',
    label: 'Oh My Pi (omp) — ACP',
    command: 'omp',
    status: 'experimental',
    models: [''],
    efforts: ['', 'low', 'medium', 'high', 'xhigh'],
    speeds: ['standard'],
    contexts: ['default'],
    approvalModes: ['ask', 'auto-edits', 'auto_safe', 'plan', 'read-only'],
    interactiveApprovals: true,
    defaultRole: 'omp',
    notes: 'Long-lived `omp acp` (Agent Client Protocol v1 over stdio) with interactive approvals. Uses an isolated agent directory and BYO API keys (or local model endpoint) only — never subscription OAuth.',
  },
  acp: {
    id: 'acp',
    label: 'ACP Agent (stdio)',
    command: null,
    status: 'experimental',
    models: [''],
    efforts: [''],
    speeds: ['standard'],
    contexts: ['default'],
    approvalModes: ['ask', 'auto-edits', 'auto_safe', 'plan', 'read-only'],
    interactiveApprovals: true,
    defaultRole: 'acp',
    notes: 'Generic Agent Client Protocol (ACP v1) stdio adapter for Grok CLI (`grok agent stdio`), Mistral Vibe (`vibe-acp`), Gemini CLI (`gemini --acp`), OpenCode (`opencode acp`), Kiro, Goose, Copilot, Augment, Cline, Droid, or any ACP CLI.',
  },
  qwen: {
    id: 'qwen',
    label: 'Qwen Code CLI',
    command: 'qwen',
    status: 'experimental',
    models: ['', 'qwen4-max', 'qwen3-coder-plus', 'qwen3-coder-flash', 'qwen3.7-max'],
    efforts: [''],
    speeds: ['standard'],
    contexts: ['default'],
    approvalModes: ['plan', 'auto-edits'],
    interactiveApprovals: false,
    defaultRole: 'qwen',
    notes: 'Per-turn headless Alibaba Qwen Code CLI (`qwen -p <text> -o stream-json`).',
  },
  kimi: {
    id: 'kimi',
    label: 'Kimi Code CLI',
    command: 'kimi',
    status: 'experimental',
    models: ['', 'kimi-k3.1-pro', 'kimi-k3.1-pro-highspeed'],
    efforts: [''],
    speeds: ['standard'],
    contexts: ['default'],
    approvalModes: ['read-only', 'auto-edits'],
    interactiveApprovals: false,
    defaultRole: 'kimi',
    notes: 'Per-turn headless Moonshot Kimi Code CLI (`kimi -p <text> --output-format stream-json`).',
  },
  codebuddy: {
    id: 'codebuddy',
    label: 'CodeBuddy CLI',
    command: 'codebuddy',
    status: 'experimental',
    models: [''],
    efforts: [''],
    speeds: ['standard'],
    contexts: ['default'],
    approvalModes: ['read-only', 'auto-edits'],
    interactiveApprovals: false,
    defaultRole: 'codebuddy',
    notes: 'Per-turn headless Tencent CodeBuddy CLI (`codebuddy -p <text> --output-format stream-json`).',
  },
  qoder: {
    id: 'qoder',
    label: 'Qoder CLI',
    command: 'qodercli',
    status: 'experimental',
    models: [''],
    efforts: [''],
    speeds: ['standard'],
    contexts: ['default'],
    approvalModes: ['read-only', 'auto-edits'],
    interactiveApprovals: false,
    defaultRole: 'qoder',
    notes: 'Per-turn headless Alibaba Qoder CLI (`qodercli -p <text> --output-format json`).',
  },
  'openai-compat': {
    id: 'openai-compat',
    label: 'OpenAI-compatible endpoint (BYO)',
    command: null,
    status: 'stable',
    models: [],
    efforts: ['', 'low', 'medium', 'high'],
    speeds: ['standard'],
    contexts: ['default'],
    approvalModes: ['read-only'],
    interactiveApprovals: false,
    defaultRole: 'byo',
    notes: 'Streams /chat/completions from 28 global, Chinese & local providers (xAI Grok, Meta Llama, DeepSeek, Qwen, Kimi, GLM, MiniMax, Doubao, StepFun, SiliconFlow, Mistral, Cohere, OpenRouter, Groq, Together, Fireworks, Ollama, LM Studio, llama.cpp/vLLM…). Supports autonomous in-process Agent Hub MCP tool calling when hubTools is enabled, with graceful chat-only fallback.',
  },
};

export const APPROVAL_MODES = {
  ask: 'Each tool that needs permission shows an approval card in the room.',
  'auto-edits': 'File edits go through; commands and other tools still ask.',
  auto_safe: 'Auto-approves routine reads and edits strictly inside your leased or worktree folder; asks for commands, outside paths, read-only folders, and protected actions.',
  auto: "The provider's own safety classifier decides; anything it escalates asks you.",
  plan: 'Read-only until the plan is approved (or auto-accepted).',
  'read-only': 'Never asks: anything that would need approval is denied.',
  yolo: 'Commands and edits run without asking, for a limited time. Push, publish, payments, submissions and on-chain transactions stay blocked. Needs explicit confirmation.',
};

const ID_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const AGENT_HANDLE_RE = /^[a-z][a-z0-9_-]{0,31}$/i;
const MODEL_RE = /^[A-Za-z0-9._:/@\-[\]]{0,120}$/;
const ENV_NAME_RE = /^[A-Z_][A-Z0-9_]{0,63}$/;
const TOOL_RE = /^[A-Za-z0-9_*:()\-./ "'=,]{1,200}$/;
const RESERVED_IDS = new Set(['human', 'system', 'all', 'everyone', 'team', 'user', 'me']);

// Values that look like credentials. Configs are stored in SQLite and shown in the UI, so we refuse them.
const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{16,}/, // OpenAI / Anthropic style
  /\bsk-ant-[A-Za-z0-9_-]{8,}/,
  /\bahub_(?:ag_)?[a-f0-9]{24,}/, // Agent Hub master & scoped participant tokens
  /\bgh[pousr]_[A-Za-z0-9]{20,}/, // GitHub tokens
  /\bAIza[0-9A-Za-z_-]{30,}/, // Google API keys
  /\bxai-[A-Za-z0-9]{20,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

/** Replace secret-shaped substrings (API keys, tokens, private keys) before text is stored or broadcast. */
export function redactSecrets(text) {
  let out = String(text ?? '');
  for (const re of SECRET_PATTERNS) {
    out = out.replace(new RegExp(re.source, 'g'), (m) => `[redacted ${m.slice(0, 4)}…]`);
  }
  return out;
}

export function looksLikeSecret(value) {
  const s = String(value ?? '');
  return SECRET_PATTERNS.some((re) => re.test(s));
}

function scanForSecrets(obj, pathPrefix = '') {
  if (obj == null) return null;
  if (typeof obj === 'string') return looksLikeSecret(obj) ? pathPrefix || 'value' : null;
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i++) {
      const hit = scanForSecrets(obj[i], `${pathPrefix}[${i}]`);
      if (hit) return hit;
    }
    return null;
  }
  if (typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      const hit = scanForSecrets(v, pathPrefix ? `${pathPrefix}.${k}` : k);
      if (hit) return hit;
    }
  }
  return null;
}

function pickEnum(value, allowed, fallback, field) {
  if (value === undefined || value === null) return fallback;
  const v = String(value).trim();
  if (!allowed.includes(v)) {
    throw new Error(`invalid ${field} '${v}' (allowed: ${allowed.filter(Boolean).join(', ') || 'none'})`);
  }
  return v;
}

function cleanList(value, re, field, max = 50) {
  if (value === undefined || value === null || value === '') return [];
  const list = Array.isArray(value) ? value : String(value).split(',');
  const out = [];
  for (const item of list) {
    const s = String(item).trim();
    if (!s) continue;
    if (!re.test(s)) throw new Error(`invalid ${field} entry '${s.slice(0, 40)}'`);
    out.push(s);
  }
  return out.slice(0, max);
}

function cleanPathList(value, field, max = 10) {
  if (value === undefined || value === null || value === '') return [];
  const raw = Array.isArray(value) ? value : String(value).split(/\r?\n/);
  const out = [];
  for (const item of raw) {
    const s = String(item || '').trim();
    if (!s) continue;
    if (s.length > 500) throw new Error(`invalid ${field} entry '${s.slice(0, 40)}'`);
    if (!out.includes(s)) out.push(s);
  }
  return out.slice(0, max);
}

function cleanText(value, max) {
  if (value === undefined || value === null) return '';
  return String(value).replace(/\r\n/g, '\n').slice(0, max);
}

/**
 * Validate and normalize a managed-agent config. `existing` is the stored config when patching.
 * Throws Error with a human-readable message on invalid input.
 */
export function normalizeAgentConfig(input = {}, existing = null) {
  const defined = Object.fromEntries(Object.entries(input || {}).filter(([, v]) => v !== undefined));
  const merged = { ...(existing || {}), ...defined };
  const secretPath = scanForSecrets(input);
  if (secretPath) {
    throw new Error(
      `field '${secretPath}' looks like a secret. Store keys in an environment variable and reference it by name with apiKeyEnv.`,
    );
  }

  const id = String(merged.id || '').trim().toLowerCase().replace(/^@/, '');
  if (!ID_RE.test(id)) throw new Error('id must be 1-32 chars: lowercase letters, digits, - or _, starting with a letter');
  if (RESERVED_IDS.has(id)) throw new Error(`id '${id}' is reserved`);
  if (existing && existing.id && existing.id !== id) throw new Error('id cannot be changed; create a new agent instead');

  const providerId = pickEnum(merged.provider, Object.keys(PROVIDERS), 'claude', 'provider');
  const p = PROVIDERS[providerId];

  const model = String(merged.model ?? '').trim();
  if (!MODEL_RE.test(model)) throw new Error('invalid model name');
  const fallbackModels = cleanList(merged.fallbackModels, MODEL_RE, 'fallbackModels', 20)
    .filter((m, i, arr) => m !== model && arr.indexOf(m) === i)
    .slice(0, 5);
  const rawFallbackAgents = Array.isArray(merged.fallbackAgents)
    ? merged.fallbackAgents.map((a) => String(a ?? '').trim().toLowerCase().replace(/^@/, ''))
    : typeof merged.fallbackAgents === 'string'
      ? merged.fallbackAgents.split(',').map((a) => a.trim().toLowerCase().replace(/^@/, ''))
      : merged.fallbackAgents;
  const fallbackAgents = cleanList(rawFallbackAgents, AGENT_HANDLE_RE, 'fallbackAgents', 10)
    .filter((a, i, arr) => a !== id && !RESERVED_IDS.has(a) && arr.indexOf(a) === i);

  const approvalMode = pickEnum(merged.approvalMode, p.approvalModes, p.approvalModes[0], 'approvalMode');
  const prevMode = existing?.approvalMode;
  const enteringYolo = approvalMode === 'yolo' && (prevMode !== 'yolo' || input.confirmYolo === true);
  if (approvalMode === 'yolo' && prevMode !== 'yolo' && input.confirmYolo !== true) {
    throw new Error("approvalMode 'yolo' bypasses permission checks; resend with confirmYolo: true to enable it");
  }
  // Yolo is always time-limited; when it lapses the runner drops the agent back to 'ask'.
  const yoloMinutes = Math.max(5, Math.min(Number(merged.yoloMinutes ?? 60) || 60, 480));
  // Server-controlled: never taken from input, only set when entering (or re-confirming) yolo.
  let yoloExpiresAt = approvalMode === 'yolo' ? existing?.yoloExpiresAt || null : null;
  if (enteringYolo) yoloExpiresAt = new Date(Date.now() + yoloMinutes * 60_000).toISOString();

  // Role: groups instances. @role reaches one instance, @role* all of them.
  const role = String(merged.role ?? p.defaultRole ?? providerId).trim().toLowerCase().replace(/^@/, '');
  if (!ID_RE.test(role)) throw new Error('role must be 1-32 chars: lowercase letters, digits, - or _, starting with a letter');
  if (RESERVED_IDS.has(role)) throw new Error(`role '${role}' is reserved`);
  // role === id is allowed: an exact handle always wins, so @<id> simply addresses this instance.

  const cwd = cleanText(merged.cwd, 500).trim();
  const baseUrl = cleanText(merged.baseUrl, 300).trim();
  if (providerId === 'openai-compat') {
    if (!/^https?:\/\/[^\s]+$/i.test(baseUrl)) throw new Error('baseUrl (http/https) is required for openai-compat agents');
    if (!model) throw new Error('model is required for openai-compat agents');
  } else if (baseUrl && !/^https?:\/\/[^\s]+$/i.test(baseUrl)) {
    throw new Error('baseUrl must be an http(s) URL');
  }

  // A key in the OS keychain, by name only ("keychain:deepseek"); see src/runners/keychain.mjs.
  const apiKeyRefRaw = String(merged.apiKeyRef ?? '').trim();
  if (apiKeyRefRaw && !/^keychain:[a-z0-9][a-z0-9_.-]{0,63}$/.test(apiKeyRefRaw)) {
    throw new Error('apiKeyRef must look like keychain:<name> (a-z, 0-9, ., - and _)');
  }
  const apiKeyRef = apiKeyRefRaw;
  // agy: optional Google account type label (consumer, cloud-project, or enterprise). Unmodified agy via
  // Supported Interfaces (ACP / headless CLI / MCP) is allowed across plans per Dec 1, 2026 terms; see src/runners/terms.mjs.
  const agyAccount = providerId === 'antigravity' ? pickEnum(merged.agyAccount, ['', 'consumer', 'cloud-project', 'enterprise'], '', 'agyAccount') : '';
  const apiKeyEnv = String(merged.apiKeyEnv ?? '').trim();
  if (apiKeyEnv && !ENV_NAME_RE.test(apiKeyEnv)) throw new Error('apiKeyEnv must be an environment variable NAME (e.g. OPENROUTER_API_KEY), not the key itself');

  const preset = /^[a-z0-9-]{1,32}$/.test(String(merged.preset || '')) ? String(merged.preset) : '';

  let command = merged.command ?? null;
  if (command !== null && command !== '') {
    const parts = Array.isArray(command) ? command : [command];
    command = parts.map((c) => String(c)).filter(Boolean).slice(0, 8);
    if (!command.length) command = null;
  } else {
    command = null;
  }
  if (providerId === 'acp' && !command && preset) {
    const acpPreset = acpPresetById(preset);
    if (acpPreset) command = [acpPreset.command, ...acpPreset.args];
  }
  if (providerId === 'acp' && !command) {
    throw new Error('command is required for generic acp agents');
  }
  const transport = pickEnum(merged.transport, ['', 'app-server', 'exec', 'acp', 'per-turn'], '', 'transport');
  if (approvalMode === 'yolo' && providerId === 'codex' && transport === 'exec') {
    throw new Error('Timed full auto (yolo) for Codex requires the default app-server transport so protected actions stay guarded');
  }
  if (approvalMode === 'yolo' && providerId === 'antigravity' && transport === 'per-turn') {
    throw new Error('Timed full auto (yolo) for Antigravity requires ACP transport so protected actions stay guarded');
  }

  const budget =
    input?.maxBudgetUsd !== undefined
      ? input.maxBudgetUsd
      : input?.max_budget_usd !== undefined
        ? input.max_budget_usd
        : merged.maxBudgetUsd;
  const maxBudgetUsd = budget === undefined || budget === null || budget === '' ? null : Number(budget);
  if (maxBudgetUsd !== null && (!Number.isFinite(maxBudgetUsd) || maxBudgetUsd <= 0 || maxBudgetUsd > 10000)) {
    throw new Error('maxBudgetUsd must be a positive number up to 10000');
  }
  const daily = merged.dailyBudgetUsd;
  const dailyBudgetUsd = daily === undefined || daily === null || daily === '' ? null : Number(daily);
  if (dailyBudgetUsd !== null && (!Number.isFinite(dailyBudgetUsd) || dailyBudgetUsd <= 0 || dailyBudgetUsd > 10000)) {
    throw new Error('dailyBudgetUsd must be a positive number up to 10000');
  }

  const ac = merged.autocompact;
  const autocompact = ac === undefined || ac === null || ac === '' || ac === 'auto' ? null : Number(ac);
  if (autocompact !== null && (!Number.isInteger(autocompact) || autocompact < 100000 || autocompact > 2000000)) {
    throw new Error('autocompact must be a token count between 100000 and 2000000 (or empty for the CLI default)');
  }

  const envIn = merged.env && typeof merged.env === 'object' && !Array.isArray(merged.env) ? merged.env : {};
  const env = {};
  for (const [k, v] of Object.entries(envIn).slice(0, 20)) {
    if (!ENV_NAME_RE.test(k)) throw new Error(`invalid env name '${String(k).slice(0, 40)}'`);
    if (/^(AGENT_HUB_|PATH$|PATHEXT$|SYSTEMROOT$)/i.test(k)) throw new Error(`env '${k}' cannot be overridden per agent`);
    if (/(KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/i.test(k)) {
      throw new Error(`env '${k}' looks like a credential; set it in your shell and reference it with apiKeyEnv instead`);
    }
    env[k] = String(v ?? '').slice(0, 1000);
  }

  const channels = cleanList(merged.channels, /^[a-z0-9_-]{1,64}$/, 'channels', 30);
  const trigger = pickEnum(merged.trigger, ['mention', 'channel'], 'mention', 'trigger');

  return {
    id,
    uid: existing?.uid || null, // assigned by the server on create, never taken from input
    role,
    display_name: cleanText(merged.display_name || merged.displayName || '', 80).trim() || id,
    provider: providerId,
    transport,
    command,
    cwd,
    worktree: Boolean(merged.worktree),
    addDirs: cleanList(merged.addDirs, /^.{1,500}$/, 'addDirs', 10),
    readOnlyDirs: cleanPathList(merged.readOnlyDirs, 'readOnlyDirs', 10),
    model,
    fallbackModels,
    fallbackAgents,
    effort: pickEnum(merged.effort, p.efforts, '', 'effort'),
    speed: pickEnum(merged.speed, p.speeds, 'standard', 'speed'),
    context: pickEnum(merged.context, p.contexts, 'default', 'context'),
    autocompact: providerId === 'claude' ? autocompact : null,
    approvalMode,
    yoloMinutes,
    yoloExpiresAt,
    autoAcceptPlan: Boolean(merged.autoAcceptPlan),
    allowedTools: cleanList(merged.allowedTools, TOOL_RE, 'allowedTools'),
    disallowedTools: cleanList(merged.disallowedTools, TOOL_RE, 'disallowedTools'),
    systemPrompt: cleanText(merged.systemPrompt, 8000),
    channels,
    // An explicit "listens nowhere" state (an empty channel list means every channel). Set when the only
    // channel an agent listened in is deleted, so a room re-created under that name never re-binds it
    // (Astra #662). Choosing channels again clears it; the owner can also clear it to listen everywhere.
    noChannels: channels.length === 0 && Boolean(merged.noChannels),
    trigger,
    hubTools: merged.hubTools !== false,
    inheritUserMcp: Boolean(merged.inheritUserMcp),
    contextMessages: Math.max(0, Math.min(Number(merged.contextMessages ?? 20) || 0, 100)),
    maxBudgetUsd,
    dailyBudgetUsd,
    approvalTimeoutSec: Math.max(30, Math.min(Number(merged.approvalTimeoutSec ?? 900) || 900, 86400)),
    baseUrl,
    apiKeyEnv,
    apiKeyRef,
    agyAccount,
    preset,
    env,
    enabled: merged.enabled !== false,
  };
}

/** Public, UI-safe view of providers + modes. */
export function describeProviders() {
  return {
    providers: Object.values(PROVIDERS),
    approvalModes: APPROVAL_MODES,
  };
}
