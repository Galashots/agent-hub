// Bring-your-own OpenAI-compatible endpoint (DeepSeek, Qwen/DashScope, Kimi, GLM, OpenRouter, LM Studio,
// Ollama, vLLM, …). Chat only: no tools, so nothing ever needs approval.
// The API key comes from the environment variable named in `apiKeyEnv`, or from the OS keychain entry
// named in `apiKeyRef` (resolved by the runner and passed in as `apiKey`); it is never stored in the DB,
// the config, or any message.
//
// A turn succeeds only with a real, non-empty model reply. A provider error inside an SSE stream, an
// HTTP 200 JSON error body, or an empty reply all fail with the provider's own message (Astra #625).
import { EventEmitter } from 'node:events';

const MAX_HISTORY_TURNS = 20;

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

export class OpenAICompatSession extends EventEmitter {
  constructor({ config, env = process.env, apiKey = '', systemPrompt = '', fetchImpl = globalThis.fetch }) {
    super();
    this.persistent = false;
    this.config = config;
    this.env = env;
    this.apiKey = apiKey;
    this.systemPrompt = systemPrompt;
    this.fetchImpl = fetchImpl;
    this.history = [];
    this.busy = false;
    this.abort = null;
    this.sessionId = null;
  }

  get alive() {
    return true;
  }

  start() {}

  #key() {
    if (this.apiKey) return this.apiKey;
    return this.config.apiKeyEnv ? this.env[this.config.apiKeyEnv] || '' : '';
  }

  /**
   * One request. Resolves { text, usage, finishReason } or throws with the provider's error.
   * `onDelta` receives streamed text.
   */
  async request(messages, { onDelta = () => {}, signal, maxTokens } = {}) {
    const headers = { 'content-type': 'application/json', accept: 'text/event-stream' };
    const key = this.#key();
    if (key) headers.authorization = `Bearer ${key}`;
    const body = { model: this.config.model, messages, stream: true };
    if (this.config.effort) body.reasoning_effort = this.config.effort;
    if (maxTokens) body.max_tokens = maxTokens;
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
      throw new Error(`HTTP ${res.status}${detail ? `: ${detail}` : ''}`);
    }
    let text = '';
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
      text = messageText(choice?.message?.content);
      finishReason = choice?.finish_reason || null;
      usage = j.usage || null;
      if (text) onDelta(text);
    } else {
      const decoder = new TextDecoder();
      let buf = '';
      let streamError = null;
      outer: for await (const chunk of res.body) {
        buf += decoder.decode(chunk, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (data === '[DONE]') continue;
          let j;
          try {
            j = JSON.parse(data);
          } catch {
            continue; // keep-alives and comments
          }
          const err = providerError(j);
          if (err) {
            streamError = err;
            break outer;
          }
          const choice = j.choices?.[0];
          const delta = messageText(choice?.delta?.content) || messageText(choice?.message?.content);
          if (delta) {
            text += delta;
            onDelta(delta);
          }
          if (choice?.finish_reason) finishReason = choice.finish_reason;
          if (j.usage) usage = j.usage;
        }
      }
      if (streamError) throw new Error(`Provider error: ${streamError}`);
    }
    if (!text.trim()) {
      throw new Error(`The model sent an empty reply${finishReason ? ` (finish_reason: ${finishReason})` : ''}. Check the model id and the account's quota.`);
    }
    return { text, usage, finishReason };
  }

  async sendTurn(text) {
    this.busy = true;
    const ac = new AbortController();
    this.abort = ac;
    const messages = [];
    if (this.systemPrompt) messages.push({ role: 'system', content: this.systemPrompt });
    messages.push(...this.history.slice(-MAX_HISTORY_TURNS * 2), { role: 'user', content: text });
    if (!this.#key() && this.config.apiKeyEnv) {
      this.busy = false;
      this.emit('turn_end', { ok: false, resultText: '', costUsd: 0, usage: null, sessionId: null, error: `environment variable ${this.config.apiKeyEnv} is not set`, denials: [] });
      return;
    }
    let full = '';
    try {
      const r = await this.request(messages, {
        signal: ac.signal,
        onDelta: (delta) => {
          full += delta;
          this.emit('text', { delta });
        },
      });
      this.history.push({ role: 'user', content: text }, { role: 'assistant', content: r.text });
      this.busy = false;
      this.emit('turn_end', { ok: true, resultText: r.text, costUsd: 0, usage: r.usage, sessionId: null, error: null, denials: [] });
    } catch (err) {
      this.busy = false;
      const msg = ac.signal.aborted ? 'Interrupted by the human.' : err.message;
      this.emit('turn_end', { ok: false, resultText: full, costUsd: 0, usage: null, sessionId: null, error: msg, denials: [] });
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
