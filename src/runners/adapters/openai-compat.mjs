// Bring-your-own OpenAI-compatible endpoint (OpenRouter, LM Studio, Ollama, vLLM, xAI, Google's
// OpenAI-compatible Gemini endpoint, …). Chat only: no tools, so nothing ever needs approval.
// The API key is read at call time from the environment variable named in `apiKeyEnv`; it is never
// stored in the DB, the config, or any message.
import { EventEmitter } from 'node:events';

const MAX_HISTORY_TURNS = 20;

export class OpenAICompatSession extends EventEmitter {
  constructor({ config, env = process.env, systemPrompt = '', fetchImpl = globalThis.fetch }) {
    super();
    this.config = config;
    this.env = env;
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

  async sendTurn(text) {
    this.busy = true;
    const ac = new AbortController();
    this.abort = ac;
    const messages = [];
    if (this.systemPrompt) messages.push({ role: 'system', content: this.systemPrompt });
    messages.push(...this.history.slice(-MAX_HISTORY_TURNS * 2), { role: 'user', content: text });
    const headers = { 'content-type': 'application/json', accept: 'text/event-stream' };
    const key = this.config.apiKeyEnv ? this.env[this.config.apiKeyEnv] : '';
    if (this.config.apiKeyEnv && !key) {
      this.busy = false;
      this.emit('turn_end', { ok: false, resultText: '', costUsd: 0, usage: null, sessionId: null, error: `environment variable ${this.config.apiKeyEnv} is not set`, denials: [] });
      return;
    }
    if (key) headers.authorization = `Bearer ${key}`;
    const body = { model: this.config.model, messages, stream: true };
    if (this.config.effort) body.reasoning_effort = this.config.effort;
    let full = '';
    let usage = null;
    try {
      const url = `${this.config.baseUrl.replace(/\/+$/, '')}/chat/completions`;
      const res = await this.fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(body), signal: ac.signal });
      if (!res.ok) {
        const errText = (await res.text().catch(() => '')).slice(0, 300);
        throw new Error(`HTTP ${res.status}${errText ? `: ${errText}` : ''}`);
      }
      const decoder = new TextDecoder();
      let buf = '';
      for await (const chunk of res.body) {
        buf += decoder.decode(chunk, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (data === '[DONE]') continue;
          try {
            const j = JSON.parse(data);
            const delta = j.choices?.[0]?.delta?.content;
            if (delta) {
              full += delta;
              this.emit('text', { delta });
            }
            if (j.usage) usage = j.usage;
          } catch {
            /* ignore keep-alives */
          }
        }
      }
      this.history.push({ role: 'user', content: text }, { role: 'assistant', content: full });
      this.busy = false;
      this.emit('turn_end', { ok: true, resultText: full, costUsd: 0, usage, sessionId: null, error: null, denials: [] });
    } catch (err) {
      this.busy = false;
      const msg = ac.signal.aborted ? 'Interrupted by the human.' : err.message;
      this.emit('turn_end', { ok: false, resultText: full, costUsd: 0, usage, sessionId: null, error: msg, denials: [] });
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
