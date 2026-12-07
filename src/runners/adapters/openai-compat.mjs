// Bring-your-own OpenAI-compatible endpoint (xAI Grok, Meta Llama, DeepSeek, Qwen/DashScope, Kimi,
// GLM, MiniMax, Doubao, Mistral, Cohere, StepFun, SiliconFlow, OpenRouter, Groq, Together, Fireworks,
// Ollama, LM Studio, llama.cpp / vLLM, …).
//
// Supports autonomous in-process Agent Hub MCP tool calling when `toolExecutor` + `tools` are wired
// (zero HTTP hop, zero child process, bounded abortable loop with automatic chat-only fallback when
// an upstream endpoint rejects `tools` / `tool_choice` with HTTP 400/422).
//
// The API key comes from the environment variable named in `apiKeyEnv`, or from the OS keychain entry
// named in `apiKeyRef` (resolved by the runner and passed in as `apiKey`); it is never stored in the DB,
// the config, or any message.
//
// A turn succeeds only with a real, non-empty model reply. A provider error inside an SSE stream, an
// HTTP 200 JSON error body, or an empty reply all fail with the provider's own message (Astra #625).
import { EventEmitter } from 'node:events';
import { estimateTurnCost, getContextWindow } from '../presets.mjs';
import { redactSecrets } from '../schema.mjs';
import { summarizeToolInput } from './summaries.mjs';

const MAX_HISTORY_TURNS = 20;
const FALLBACK_RETRY_STATUSES = new Set([402, 429, 502, 503, 504, 529]);
const FALLBACK_ERROR_TEXT_RE =
  /\b(rate[- ]?limit|too many requests|quota|insufficient[_ ]?quota|credit|billing|overloaded|temporarily unavailable|model[- ]?not[- ]?found|unknown model|invalid model|model .* not available|does not exist|capacity)\b/i;
const MAX_TOOL_RESULT_CHARS = 24_000;

export const DEFAULT_MAX_TOOL_ROUNDS = 8;

/**
 * Curated Agent Hub MCP tools exposed to OpenAI-compatible models when `hubTools` is enabled.
 * Strictly excludes `hub_wait` (blocking wait makes no sense inside a single turn) and `hub_decide`
 * (scoped agents cannot approve or reject proposals).
 */
export const CURATED_HUB_TOOL_NAMES = Object.freeze([
  'hub_overview',
  'hub_session_start',
  'hub_channels',
  'hub_read',
  'hub_thread',
  'hub_post',
  'hub_react',
  'hub_propose',
  'hub_claim',
  'hub_claims',
  'hub_claim_ready',
  'hub_claim_check',
  'hub_release',
  'hub_finding_search',
  'hub_finding_log',
  'hub_memory_save',
  'hub_memory_recall',
  'hub_handoff',
]);

/** Compatibility aliases in case a model emits legacy memory tool names. */
export const HUB_TOOL_ALIASES = Object.freeze({
  hub_memory_add: 'hub_memory_save',
  hub_memory_search: 'hub_memory_recall',
});

export function isFallbackRetryableStatus(status) {
  return FALLBACK_RETRY_STATUSES.has(Number(status));
}

export function isFallbackRetryableError(err) {
  if (!err) return false;
  const status = Number(err.httpStatus);
  if (FALLBACK_RETRY_STATUSES.has(status)) return true;
  const msg = String(err.message || '');
  if (status === 404 && /\b(model|not found|does not exist|unavailable)\b/i.test(msg)) return true;
  // Pre-delta HTTP 200 JSON / SSE stream provider error indicating quota, rate-limit, overload, or unavailable model
  if (!status && FALLBACK_ERROR_TEXT_RE.test(msg)) return true;
  return false;
}

function sleepAbortable(ms, signal) {
  if (!ms || ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('aborted'));
    const onAbort = () => {
      clearTimeout(t);
      reject(new Error('aborted'));
    };
    const t = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

/** The provider's error text in any of the shapes seen in OpenAI-compatible APIs, or null. */
export function providerError(j) {
  if (!j || typeof j !== 'object') return null;
  const e = j.error;
  if (e) {
    if (typeof e === 'string') return e;
    const msg = e.message || e.msg || e.detail || '';
    const code = e.code || e.type || '';
    return (msg ? `${msg}${code ? ` (${code})` : ''}` : JSON.stringify(e)).slice(0, 500);
  }
  // DashScope / some gateways: top-level { code, message } with no choices.
  if (!j.choices && (j.code || j.error_code) && (j.message || j.error_msg)) return `${j.message || j.error_msg} (${j.code || j.error_code})`.slice(0, 500);
  return null;
}

function messageText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((p) => (typeof p === 'string' ? p : p?.text || '')).join('');
  return '';
}

/** Normalize an MCP `inputSchema` into a strict, universally accepted OpenAI JSON Schema object. */
export function sanitizeJsonSchema(schema, isRoot = true) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return isRoot ? { type: 'object', properties: {} } : { type: 'string' };
  }
  const out = {};
  if (Array.isArray(schema.type)) {
    const nonNull = schema.type.find((t) => t && t !== 'null');
    out.type = nonNull || 'string';
  } else if (typeof schema.type === 'string' && schema.type) {
    out.type = schema.type;
  } else if (isRoot) {
    out.type = 'object';
  }
  if (typeof schema.description === 'string' && schema.description) {
    out.description = schema.description;
  }
  if (Array.isArray(schema.enum) && schema.enum.length) {
    out.enum = schema.enum.slice();
  }
  if (out.type === 'object' || schema.properties) {
    out.type = 'object';
    const props = {};
    if (schema.properties && typeof schema.properties === 'object') {
      for (const [k, v] of Object.entries(schema.properties)) {
        props[k] = sanitizeJsonSchema(v, false);
      }
    }
    out.properties = props;
    if (Array.isArray(schema.required) && schema.required.length) {
      const validReq = schema.required.filter((r) => typeof r === 'string' && Object.prototype.hasOwnProperty.call(props, r));
      if (validReq.length) out.required = validReq;
    }
  } else if (out.type === 'array') {
    out.items = schema.items ? sanitizeJsonSchema(schema.items, false) : { type: 'string' };
  }
  return out;
}

/**
 * Format curated Agent Hub MCP tools into OpenAI `tools` definitions:
 * `[{ type: 'function', function: { name, description, parameters } }]`.
 */
export function buildOpenAiTools(mcpTools = [], allowedNames = CURATED_HUB_TOOL_NAMES) {
  const allow = new Set((allowedNames || CURATED_HUB_TOOL_NAMES).filter((n) => n && n !== 'hub_wait' && n !== 'hub_decide'));
  const out = [];
  for (const tool of Array.isArray(mcpTools) ? mcpTools : []) {
    if (!tool || typeof tool.name !== 'string' || !allow.has(tool.name)) continue;
    out.push({
      type: 'function',
      function: {
        name: tool.name,
        description: String(tool.description || tool.title || tool.name).slice(0, 1024),
        parameters: sanitizeJsonSchema(tool.inputSchema, true),
      },
    });
  }
  return out;
}

/** Heuristic check for HTTP 400/422 errors explicitly rejecting `tools` / `tool_choice`. */
export function isToolCallUnsupportedError(err) {
  const status = Number(err?.httpStatus);
  if (status !== 400 && status !== 422) return false;
  const msg = String(err?.message || '');
  return /\b(tools?|tool_choice|function[_ ]?call(?:ing)?|functions?)\b|工具调用|不支持.*(工具|function)/i.test(msg);
}

/** Heuristic check for HTTP 400/422 errors rejecting `stream_options` / `include_usage`. */
export function isStreamOptionsUnsupportedError(err) {
  const status = Number(err?.httpStatus);
  if (status !== 400 && status !== 422) return false;
  const msg = String(err?.message || '');
  return /\b(stream_options|include_usage)\b/i.test(msg);
}

/** True if a 400/422 clearly points to a non-tool problem (model not found, auth, quota, context length). */
function isClearlyNonToolClientError(err) {
  const msg = String(err?.message || '');
  return /\b(model\s+not\s+found|invalid\s+model|unknown\s+model|context\s+length|maximum\s+context|api\s*key|unauthorized|insufficient|balance|quota|billing)\b/i.test(
    msg,
  );
}

function parseToolArgs(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return { ok: true, args: {} };
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { ok: true, args: parsed };
    }
    return { ok: false, args: {}, error: 'Tool arguments must be a JSON object.' };
  } catch (err) {
    return { ok: false, args: {}, error: `Invalid JSON arguments: ${err.message}` };
  }
}

function serializeToolResult(result) {
  let json;
  try {
    json = JSON.stringify(result ?? null);
  } catch {
    json = JSON.stringify({ result: String(result ?? '') });
  }
  if (json.length <= MAX_TOOL_RESULT_CHARS) return json;
  return JSON.stringify({
    truncated: true,
    total_chars: json.length,
    preview: json.slice(0, MAX_TOOL_RESULT_CHARS),
  });
}

function summarizeToolResult(result) {
  if (result == null) return 'ok';
  if (typeof result === 'string') return redactSecrets(result).slice(0, 300);
  if (typeof result === 'object') {
    if (result.message?.seq) return `posted #${result.message.seq}`;
    if (result.claim?.scope_key) return `claim ${result.claim.scope_key} (${result.claim.status || 'active'})`;
    if (result.note?.id) return `saved memory #${result.note.id}`;
    if (typeof result.count === 'number') return `${result.count} item${result.count === 1 ? '' : 's'}`;
    if (result.id && result.title) return `${result.title}`.slice(0, 200);
  }
  try {
    return redactSecrets(JSON.stringify(result)).slice(0, 300);
  } catch {
    return 'ok';
  }
}

function mergeUsage(acc, next) {
  if (!next || typeof next !== 'object') return acc;
  if (!acc) return { ...next };
  const merged = { ...acc };
  for (const key of ['prompt_tokens', 'completion_tokens', 'total_tokens', 'input_tokens', 'output_tokens']) {
    const a = Number(acc[key] || 0);
    const b = Number(next[key] || 0);
    if (a || b) merged[key] = a + b;
  }
  return merged;
}

function normalizeCompleteToolCalls(list = []) {
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const tc = list[i];
    if (!tc || typeof tc !== 'object') continue;
    const fn = tc.function || {};
    const name = String(fn.name || '').trim();
    if (!name) continue;
    const args = typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments ?? {});
    out.push({
      id: String(tc.id || `call_${i}_${Date.now().toString(36)}`),
      type: 'function',
      function: { name, arguments: args },
    });
  }
  return out;
}

export class OpenAICompatSession extends EventEmitter {
  constructor({
    config,
    env = process.env,
    apiKey = '',
    systemPrompt = '',
    fetchImpl = globalThis.fetch,
    fallbackDelayMs = 150,
    tools = null,
    toolExecutor = null,
    maxToolRounds = DEFAULT_MAX_TOOL_ROUNDS,
  }) {
    super();
    this.persistent = false;
    this.config = config;
    this.env = env;
    this.apiKey = apiKey;
    this.systemPrompt = systemPrompt;
    this.fetchImpl = fetchImpl;
    this.fallbackDelayMs = Math.max(0, Number(fallbackDelayMs ?? 150));
    this.tools = Array.isArray(tools) ? tools : [];
    this.toolExecutor = typeof toolExecutor === 'function' ? toolExecutor : null;
    this.maxToolRounds = Math.max(1, Math.min(Number(maxToolRounds) || DEFAULT_MAX_TOOL_ROUNDS, 16));
    this.toolsUnsupported = false;
    this.streamOptionsUnsupported = false;
    this.history = [];
    this.busy = false;
    this.abort = null;
    this.sessionId = null;
  }

  get alive() {
    return true;
  }

  supportsLiveOverride(changedKeys = []) {
    return Array.isArray(changedKeys) && changedKeys.every((k) => ['model', 'effort', 'approvalMode', 'planMode'].includes(k));
  }

  start() {}

  #key() {
    if (this.apiKey) return this.apiKey;
    return this.config.apiKeyEnv ? this.env[this.config.apiKeyEnv] || '' : '';
  }

  /**
   * One completion request. Resolves `{ text, thinking, toolCalls, usage, finishReason, model }` or throws
   * with the provider's error. `onDelta` receives streamed text chunks; `onThinking` receives reasoning chunks.
   */
  async request(
    messages,
    {
      onDelta = () => {},
      onThinking = () => {},
      onToolStart = () => {},
      signal,
      maxTokens,
      modelOverride,
      effortOverride,
      tools = null,
      includeStreamOptions = true,
    } = {},
  ) {
    const reqModel = modelOverride || this.config.model;
    const reqEffort = effortOverride !== undefined ? effortOverride : this.config.effort;
    const headers = { 'content-type': 'application/json', accept: 'text/event-stream' };
    const key = this.#key();
    if (key) headers.authorization = `Bearer ${key}`;
    const body = { model: reqModel, messages, stream: true };
    const useStreamOptions = includeStreamOptions && !this.streamOptionsUnsupported;
    if (useStreamOptions) {
      body.stream_options = { include_usage: true };
    }
    if (reqEffort) body.reasoning_effort = reqEffort;
    if (maxTokens) body.max_tokens = maxTokens;
    if (Array.isArray(tools) && tools.length > 0) {
      body.tools = tools;
      body.tool_choice = 'auto';
    }
    const url = `${String(this.config.baseUrl || '').replace(/\/+$/, '')}/chat/completions`;
    const res = await this.fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
    const type = String(res.headers?.get?.('content-type') || '');
    if (!res.ok) {
      const raw = await res.text().catch(() => '');
      let detail = raw.slice(0, 300);
      try {
        detail = providerError(JSON.parse(raw)) || detail;
      } catch {
        /* not JSON */
      }
      const err = new Error(`HTTP ${res.status}${detail ? `: ${detail}` : ''}`);
      err.httpStatus = res.status;
      const ra = Number(res.headers?.get?.('retry-after'));
      if (Number.isFinite(ra) && ra > 0) err.retryAfterMs = Math.min(ra * 1000, 2000);
      if (useStreamOptions && !signal?.aborted && isStreamOptionsUnsupportedError(err)) {
        this.streamOptionsUnsupported = true;
        return this.request(messages, {
          onDelta,
          onThinking,
          onToolStart,
          signal,
          maxTokens,
          modelOverride,
          effortOverride,
          tools,
          includeStreamOptions: false,
        });
      }
      throw err;
    }
    let text = '';
    let thinking = '';
    let toolCalls = [];
    let usage = null;
    let finishReason = null;
    if (!type.includes('event-stream')) {
      // Some servers ignore stream:true and answer with one JSON body (success or error, often with 200).
      const raw = await res.text();
      let j;
      try {
        j = JSON.parse(raw);
      } catch {
        throw new Error(`The endpoint answered ${res.status} with ${type || 'no content type'}, not a chat completion: ${raw.slice(0, 200)}`);
      }
      const err = providerError(j);
      if (err) throw new Error(`Provider error: ${err}`);
      const choice = j.choices?.[0];
      const rText = String(choice?.message?.reasoning_content ?? choice?.message?.reasoning ?? '');
      if (rText) {
        thinking = rText;
        onThinking(rText);
      }
      text = messageText(choice?.message?.content);
      if (Array.isArray(choice?.message?.tool_calls) && choice.message.tool_calls.length) {
        toolCalls = normalizeCompleteToolCalls(choice.message.tool_calls);
      } else if (choice?.message?.function_call?.name) {
        toolCalls = normalizeCompleteToolCalls([{ id: `call_0_${Date.now().toString(36)}`, type: 'function', function: choice.message.function_call }]);
      }
      finishReason = choice?.finish_reason || null;
      usage = j.usage || null;
      if (text) onDelta(text);
    } else {
      const decoder = new TextDecoder();
      let buf = '';
      let streamError = null;
      const toolCallSlots = new Map();
      const announcedToolSlots = new Set();
      const ingestToolCallDelta = (tc, fallbackIdx) => {
        if (!tc || typeof tc !== 'object') return;
        let slotKey = Number.isInteger(tc.index) ? tc.index : fallbackIdx;
        let acc = toolCallSlots.get(slotKey);
        if (acc && tc.id && acc.id && acc.id !== String(tc.id)) {
          // Some local servers reuse index 0 with distinct call ids.
          slotKey = `${slotKey}:${tc.id}`;
          acc = toolCallSlots.get(slotKey);
        }
        if (!acc) {
          acc = { id: '', type: 'function', function: { name: '', arguments: '' } };
          toolCallSlots.set(slotKey, acc);
        }
        if (tc.id) acc.id = String(tc.id);
        if (tc.type) acc.type = String(tc.type);
        if (tc.function && typeof tc.function === 'object') {
          if (typeof tc.function.name === 'string') acc.function.name += tc.function.name;
          if (typeof tc.function.arguments === 'string') {
            acc.function.arguments += tc.function.arguments;
          } else if (tc.function.arguments && typeof tc.function.arguments === 'object') {
            acc.function.arguments = JSON.stringify(tc.function.arguments);
          }
        }
        if (acc.function.name.trim() && !announcedToolSlots.has(slotKey)) {
          announcedToolSlots.add(slotKey);
          const id = acc.id || `call_${slotKey}_${Date.now().toString(36)}`;
          acc.id = id;
          onToolStart({ id, name: acc.function.name.trim() });
        }
      };

      const processLine = (rawLine) => {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) return true;
        const data = line.slice(5).trim();
        if (!data || data === '[DONE]') return true;
        let j;
        try {
          j = JSON.parse(data);
        } catch {
          return true; // keep-alives and comments
        }
        const err = providerError(j);
        if (err) {
          streamError = err;
          return false;
        }
        const choice = j.choices?.[0];
        const rDelta = choice?.delta?.reasoning_content ?? choice?.delta?.reasoning ?? choice?.message?.reasoning_content ?? choice?.message?.reasoning ?? '';
        if (typeof rDelta === 'string' && rDelta) {
          thinking += rDelta;
          onThinking(rDelta);
        }
        const delta = messageText(choice?.delta?.content) || messageText(choice?.message?.content);
        if (delta) {
          text += delta;
          onDelta(delta);
        }
        if (Array.isArray(choice?.delta?.tool_calls)) {
          for (let i = 0; i < choice.delta.tool_calls.length; i++) {
            ingestToolCallDelta(choice.delta.tool_calls[i], toolCallSlots.size + i);
          }
        } else if (choice?.delta?.function_call) {
          ingestToolCallDelta({ index: 0, function: choice.delta.function_call }, 0);
        } else if (Array.isArray(choice?.message?.tool_calls) && toolCallSlots.size === 0) {
          // Non-standard SSE servers that send full message.tool_calls in one chunk.
          for (let i = 0; i < choice.message.tool_calls.length; i++) {
            ingestToolCallDelta(choice.message.tool_calls[i], i);
          }
        }
        if (choice?.finish_reason) finishReason = choice.finish_reason;
        if (j.usage) usage = j.usage;
        return true;
      };

      outer: for await (const chunk of res.body) {
        buf += decoder.decode(chunk, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, idx);
          buf = buf.slice(idx + 1);
          if (!processLine(line)) break outer;
        }
      }
      // Flush remaining buffered bytes and any final SSE `data:` line lacking a trailing newline.
      if (!streamError) {
        buf += decoder.decode();
        if (buf.trim()) {
          for (const tailLine of buf.split('\n')) {
            if (!processLine(tailLine)) break;
          }
        }
      }
      if (streamError) throw new Error(`Provider error: ${streamError}`);
      let seq = 0;
      for (const acc of toolCallSlots.values()) {
        const name = acc.function.name.trim();
        if (!name) continue;
        toolCalls.push({
          id: acc.id || `call_${seq}_${Date.now().toString(36)}`,
          type: 'function',
          function: { name, arguments: acc.function.arguments },
        });
        seq++;
      }
    }
    if (!text.trim() && toolCalls.length === 0) {
      throw new Error(`The model sent an empty reply${finishReason ? ` (finish_reason: ${finishReason})` : ''}. Check the model id and the account's quota.`);
    }
    return { text, thinking, toolCalls, usage, finishReason, model: reqModel };
  }

  async sendTurn(text, turnOpts = {}) {
    this.busy = true;
    const ac = new AbortController();
    this.abort = ac;
    const overrides = turnOpts?.overrides && typeof turnOpts.overrides === 'object' ? turnOpts.overrides : {};
    const primaryModel = overrides.model || this.config.model;
    const effortOverride = overrides.effort !== undefined ? overrides.effort : undefined;
    const images = Array.isArray(turnOpts?.images) ? turnOpts.images.filter((i) => i?.base64 && i?.mime) : [];
    const userContent = images.length
      ? [
          { type: 'text', text },
          ...images.map((img) => ({
            type: 'image_url',
            image_url: { url: `data:${img.mime};base64,${img.base64}` },
          })),
        ]
      : text;

    const messages = [];
    if (this.systemPrompt) messages.push({ role: 'system', content: this.systemPrompt });
    messages.push(...this.history.slice(-MAX_HISTORY_TURNS * 2), { role: 'user', content: userContent });
    if (!this.#key() && this.config.apiKeyEnv) {
      this.busy = false;
      this.emit('turn_end', { ok: false, resultText: '', costUsd: 0, usage: null, sessionId: null, error: `environment variable ${this.config.apiKeyEnv} is not set`, denials: [] });
      return;
    }
    const chain = [primaryModel, ...(Array.isArray(this.config.fallbackModels) ? this.config.fallbackModels : [])]
      .filter((m, idx, arr) => Boolean(m) && arr.indexOf(m) === idx);
    let activeTools =
      !this.toolsUnsupported && this.toolExecutor && Array.isArray(this.tools) && this.tools.length > 0
        ? this.tools
        : [];
    let full = '';
    let turnThinking = '';
    let lastReason = '';
    let usedIdx = 0;
    let totalUsage = null;
    let lastRoundUsage = null;
    let lastModel = chain[0] || primaryModel;
    let needParagraphBreak = false;
    const startedToolIds = new Set();
    const pricingOpts = { provider: 'openai-compat', preset: this.config.preset, baseUrl: this.config.baseUrl };

    const emitTextDelta = (delta) => {
      if (!delta) return;
      if (needParagraphBreak && full.length > 0 && !full.endsWith('\n')) {
        full += '\n\n';
        this.emit('text', { delta: '\n\n' });
      }
      needParagraphBreak = false;
      full += delta;
      this.emit('text', { delta });
    };

    const emitThinkingDelta = (delta) => {
      if (!delta) return;
      turnThinking += delta;
      this.emit('thinking_delta', { delta });
    };

    const emitToolStartEarly = ({ id, name }) => {
      if (!id || startedToolIds.has(id)) return;
      startedToolIds.add(id);
      this.emit('tool', { id, name, input: {}, summary: '' });
    };

    const emitLiveUsage = (stepUsage, modelName) => {
      if (!stepUsage) return;
      const inputTokens = Number(stepUsage.prompt_tokens ?? stepUsage.input_tokens ?? 0);
      const cachedTokens = Number(stepUsage.prompt_tokens_details?.cached_tokens ?? stepUsage.cached_tokens ?? 0);
      const outputTokens = Number(stepUsage.completion_tokens ?? stepUsage.output_tokens ?? 0);
      const contextWindow = getContextWindow(modelName, pricingOpts);
      const costUsd = estimateTurnCost(modelName, totalUsage || stepUsage, pricingOpts);
      this.emit('usage', {
        inputTokens,
        cachedTokens,
        outputTokens,
        contextUsed: inputTokens,
        contextWindow,
        costUsd,
        model: modelName,
      });
    };

    try {
      // Round 0 supports model fallback chain (429/5xx) and one-shot chat-only fallback (400/422 rejecting tools).
      const runRound0 = async () => {
        for (let i = 0; i < chain.length; i++) {
          let emittedDelta = false;
          try {
            const r = await this.request(messages, {
              signal: ac.signal,
              modelOverride: chain[i],
              effortOverride,
              tools: activeTools,
              onDelta: (delta) => {
                emittedDelta = true;
                emitTextDelta(delta);
              },
              onThinking: (delta) => emitThinkingDelta(delta),
              onToolStart: (t) => emitToolStartEarly(t),
            });
            usedIdx = i;
            return r;
          } catch (err) {
            // Graceful fallback when upstream rejects `tools` / `tool_choice` with HTTP 400/422 on round 0.
            const status = Number(err?.httpStatus);
            const mayBeToolRejection =
              !ac.signal.aborted &&
              !emittedDelta &&
              activeTools.length > 0 &&
              (status === 400 || status === 422) &&
              (isToolCallUnsupportedError(err) || !isClearlyNonToolClientError(err));
            if (mayBeToolRejection) {
              const explicit = isToolCallUnsupportedError(err);
              try {
                const retry = await this.request(messages, {
                  signal: ac.signal,
                  modelOverride: chain[i],
                  effortOverride,
                  tools: null,
                  onDelta: (delta) => {
                    emittedDelta = true;
                    emitTextDelta(delta);
                  },
                  onThinking: (delta) => emitThinkingDelta(delta),
                });
                activeTools = [];
                this.toolsUnsupported = true;
                this.emit('log', {
                  stream: 'info',
                  text: 'Provider does not support function calling; continuing in chat-only mode',
                });
                usedIdx = i;
                return retry;
              } catch (retryErr) {
                if (explicit) {
                  activeTools = [];
                  this.toolsUnsupported = true;
                  this.emit('log', {
                    stream: 'info',
                    text: 'Provider does not support function calling; continuing in chat-only mode',
                  });
                }
                const retryFallback =
                  !ac.signal.aborted &&
                  !emittedDelta &&
                  i + 1 < chain.length &&
                  isFallbackRetryableError(retryErr);
                if (!retryFallback) throw explicit ? retryErr : err;
                lastReason = retryErr.httpStatus
                  ? `${chain[i]} returned HTTP ${retryErr.httpStatus}`
                  : `${chain[i]} failed: ${String(retryErr.message || '').slice(0, 120)}`;
                this.emit('log', { stream: 'fallback', text: `${lastReason}; switching to ${chain[i + 1]}` });
                const baseDelay = retryErr.retryAfterMs ?? this.fallbackDelayMs;
                const jitter = baseDelay > 0 ? Math.floor(Math.random() * Math.min(80, Math.ceil(baseDelay / 2))) : 0;
                await sleepAbortable(baseDelay + jitter, ac.signal);
                continue;
              }
            }
            const canFallback =
              !ac.signal.aborted &&
              !emittedDelta &&
              i + 1 < chain.length &&
              isFallbackRetryableError(err);
            if (!canFallback) throw err;
            lastReason = err.httpStatus
              ? `${chain[i]} returned HTTP ${err.httpStatus}`
              : `${chain[i]} failed: ${String(err.message || '').slice(0, 120)}`;
            this.emit('log', { stream: 'fallback', text: `${lastReason}; switching to ${chain[i + 1]}` });
            const baseDelay = err.retryAfterMs ?? this.fallbackDelayMs;
            const jitter = baseDelay > 0 ? Math.floor(Math.random() * Math.min(80, Math.ceil(baseDelay / 2))) : 0;
            await sleepAbortable(baseDelay + jitter, ac.signal);
          }
        }
        throw new Error('No model available in fallback chain');
      };

      let r = await runRound0();
      totalUsage = mergeUsage(totalUsage, r.usage);
      lastRoundUsage = r.usage || lastRoundUsage;
      lastModel = r.model;
      emitLiveUsage(r.usage, lastModel);

      // Bounded abortable tool-execution loop (up to `maxToolRounds` tool rounds, then one final text-only summary round).
      let round = 0;
      while (r.toolCalls.length > 0 && this.toolExecutor && activeTools.length > 0 && round < this.maxToolRounds) {
        if (ac.signal.aborted) throw new Error('aborted');
        messages.push({
          role: 'assistant',
          content: r.text || '',
          tool_calls: r.toolCalls.map((tc) => ({
            id: tc.id,
            type: 'function',
            function: { name: tc.function.name, arguments: tc.function.arguments },
          })),
        });
        needParagraphBreak = true;

        for (const tc of r.toolCalls) {
          if (ac.signal.aborted) throw new Error('aborted');
          const toolName = tc.function.name;
          const parsed = parseToolArgs(tc.function.arguments);
          const alreadyStarted = startedToolIds.has(tc.id);
          startedToolIds.add(tc.id);
          const t0 = Date.now();
          this.emit('tool', {
            id: tc.id,
            name: toolName,
            input: parsed.args,
            summary: summarizeToolInput(toolName, parsed.args),
            update: alreadyStarted,
          });
          if (!parsed.ok) {
            this.emit('tool_result', {
              id: tc.id,
              ok: false,
              summary: parsed.error.slice(0, 300),
              output: parsed.error.slice(0, 2000),
              durationMs: Date.now() - t0,
            });
            messages.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify({ error: parsed.error }) });
            continue;
          }
          try {
            const result = await this.toolExecutor(toolName, parsed.args, { signal: ac.signal, toolCallId: tc.id });
            const summary = summarizeToolResult(result);
            const serialized = serializeToolResult(result);
            this.emit('tool_result', {
              id: tc.id,
              ok: true,
              summary,
              output: redactSecrets(serialized).slice(0, 2000),
              durationMs: Date.now() - t0,
            });
            messages.push({ role: 'tool', tool_call_id: tc.id, content: serialized });
          } catch (toolErr) {
            if (ac.signal.aborted) throw new Error('aborted');
            const errText = String(toolErr?.message || toolErr || 'tool execution failed').slice(0, 500);
            this.emit('tool_result', {
              id: tc.id,
              ok: false,
              summary: errText.slice(0, 300),
              output: errText.slice(0, 2000),
              durationMs: Date.now() - t0,
            });
            messages.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify({ error: errText }) });
          }
        }

        round++;
        const nextTools = round < this.maxToolRounds ? activeTools : null;
        let roundDelta = false;
        try {
          r = await this.request(messages, {
            signal: ac.signal,
            modelOverride: lastModel,
            effortOverride,
            tools: nextTools,
            onDelta: (delta) => {
              roundDelta = true;
              emitTextDelta(delta);
            },
            onThinking: (delta) => emitThinkingDelta(delta),
            onToolStart: (t) => emitToolStartEarly(t),
          });
        } catch (roundErr) {
          if (!ac.signal.aborted && !roundDelta && isFallbackRetryableStatus(roundErr?.httpStatus)) {
            const delayMs = roundErr.retryAfterMs ?? Math.max(this.fallbackDelayMs, 250);
            this.emit('log', { stream: 'retry', text: `Transient HTTP ${roundErr.httpStatus} on tool round ${round}; retrying once` });
            await sleepAbortable(delayMs, ac.signal);
            r = await this.request(messages, {
              signal: ac.signal,
              modelOverride: lastModel,
              effortOverride,
              tools: nextTools,
              onDelta: (delta) => emitTextDelta(delta),
              onThinking: (delta) => emitThinkingDelta(delta),
              onToolStart: (t) => emitToolStartEarly(t),
            });
          } else {
            throw roundErr;
          }
        }
        totalUsage = mergeUsage(totalUsage, r.usage);
        lastRoundUsage = r.usage || lastRoundUsage;
        lastModel = r.model;
        emitLiveUsage(r.usage, lastModel);
      }

      if (turnThinking.trim()) {
        this.emit('thinking', { text: turnThinking.trim() });
      }
      const finalText = full || r.text || '';
      const costUsd = estimateTurnCost(lastModel, totalUsage, pricingOpts);
      const contextWindow = getContextWindow(lastModel, pricingOpts);
      this.history.push({ role: 'user', content: text }, { role: 'assistant', content: finalText });
      this.busy = false;
      this.emit('turn_end', {
        ok: true,
        resultText: finalText,
        costUsd,
        usage: totalUsage,
        lastStepUsage: lastRoundUsage || totalUsage,
        contextWindow,
        sessionId: null,
        error: null,
        denials: [],
        model: lastModel,
        ...(usedIdx > 0 ? { fallbackFrom: chain[0], fallbackReason: lastReason } : {}),
      });
    } catch (err) {
      this.busy = false;
      const msg = ac.signal.aborted ? 'Interrupted by the human.' : err.message;
      const costUsd = estimateTurnCost(lastModel, totalUsage, pricingOpts);
      this.emit('turn_end', {
        ok: false,
        resultText: full,
        costUsd,
        usage: totalUsage,
        lastStepUsage: lastRoundUsage || totalUsage,
        contextWindow: getContextWindow(lastModel, pricingOpts),
        model: lastModel,
        sessionId: null,
        error: msg,
        denials: [],
      });
    } finally {
      this.abort = null;
    }
  }

  respondPermission() {
    return false;
  }

  interrupt() {
    if (!this.abort) return false;
    this.abort.abort();
    return true;
  }

  stop() {
    this.interrupt();
    return Promise.resolve();
  }
}

/**
 * "Test connection": one tiny request that must come back with a real reply. Never reports success on
 * an error body, a stream error or an empty reply. The result says this checks the protocol with the
 * key given; a vendor is only "live-verified" by an authorised test with a real key.
 */
export async function testConnection({ baseUrl, model, apiKey = '', fetchImpl = globalThis.fetch, timeoutMs = 30000 }) {
  const started = Date.now();
  const s = new OpenAICompatSession({ config: { baseUrl, model }, apiKey, fetchImpl });
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await s.request([{ role: 'user', content: 'Reply with the single word OK.' }], { signal: ac.signal, maxTokens: 16 });
    return { ok: true, reply: r.text.trim().slice(0, 200), ms: Date.now() - started, capability: 'chat-only' };
  } catch (err) {
    return { ok: false, error: ac.signal.aborted ? `No answer within ${Math.round(timeoutMs / 1000)} s` : err.message, ms: Date.now() - started, capability: 'chat-only' };
  } finally {
    clearTimeout(timer);
  }
}

/** GET {baseUrl}/models → model ids, or { error }. */
export async function listModels({ baseUrl, apiKey = '', fetchImpl = globalThis.fetch, timeoutMs = 15000 }) {
  const headers = apiKey ? { authorization: `Bearer ${apiKey}` } : {};
  try {
    const res = await fetchImpl(`${String(baseUrl).replace(/\/+$/, '')}/models`, { headers, signal: AbortSignal.timeout(timeoutMs) });
    const raw = await res.text();
    let j = null;
    try {
      j = JSON.parse(raw);
    } catch {
      /* not JSON */
    }
    if (!res.ok || !j) return { error: `HTTP ${res.status}${providerError(j) ? `: ${providerError(j)}` : ''}` };
    const err = providerError(j);
    if (err) return { error: err };
    const rows = Array.isArray(j.data) ? j.data : Array.isArray(j.models) ? j.models : [];
    return { models: rows.map((m) => (typeof m === 'string' ? m : m.id || m.name)).filter(Boolean).slice(0, 300) };
  } catch (err) {
    return { error: err.message };
  }
}
