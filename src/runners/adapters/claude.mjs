// Claude Code adapter: one long-lived `claude -p` process per managed agent, speaking stream-json.
//
// Protocol (verified against Claude Code 2.1.331, see docs/APP-PLAN.md §3):
//   stdin  <- {"type":"user","message":{"role":"user","content":[...]}}         one line per turn
//   stdin  <- {"type":"control_response","response":{"subtype":"success","request_id":..,"response":{behavior,...}}}
//   stdin  <- {"type":"control_request","request_id":..,"request":{"subtype":"interrupt"}}
//   stdout -> {"type":"system","subtype":"init","session_id":..}
//   stdout -> {"type":"stream_event","event":{content_block_delta/text_delta ...}}   (--include-partial-messages)
//   stdout -> {"type":"assistant"|"user", message:{content:[tool_use|tool_result|text]}}
//   stdout -> {"type":"control_request","request_id":..,"request":{"subtype":"can_use_tool",tool_name,input,...}}
//   stdout -> {"type":"result", is_error, result, total_cost_usd, usage, session_id}
// Approval prompts only reach the host when `--permission-prompt-tool stdio` is passed; without it the
// CLI silently denies ("This command requires approval").
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import readline from 'node:readline';
import { killTree } from '../env.mjs';
import { estimateTurnCost, getContextWindow } from '../presets.mjs';
import { claudeProtectedDenyRules } from '../protected.mjs';
import { claudeReadOnlyDenyRules } from '../workspace.mjs';
import { summarizeToolInput } from './summaries.mjs';

const PERMISSION_MODE = {
  ask: 'default',
  'auto-edits': 'acceptEdits',
  auto_safe: 'default',
  auto: 'auto',
  plan: 'plan',
  'read-only': 'dontAsk',
  yolo: 'bypassPermissions',
};

export function claudePermissionMode(approvalMode) {
  return PERMISSION_MODE[approvalMode] || 'default';
}

export function claudeModelArg(config) {
  const model = String(config.model || '').trim();
  if (!model) return null;
  if (config.context === '1m' && !/\[1m\]$/i.test(model)) return `${model}[1m]`;
  return model;
}

/**
 * Build the CLI argument list for a Claude managed agent.
 * The appended system prompt is fixed at a session's first request (later resumes replay it), so the
 * runner starts a new session when it changes.
 */
export function buildClaudeArgs(config, { resumeSessionId = null, systemPrompt = '', mcpConfigFile = null, readOnlyDirs = [] } = {}) {
  const args = [
    '-p',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--permission-prompt-tool', 'stdio',
    '--permission-mode', claudePermissionMode(config.approvalMode),
  ];
  const model = claudeModelArg(config);
  if (model) args.push('--model', model);
  if (config.effort) args.push('--effort', config.effort);
  if (config.speed === 'fast') {
    args.push('--settings', JSON.stringify({ fastMode: true, fastModePerSessionOptIn: true }));
  }
  if (config.approvalMode === 'yolo') args.push('--allow-dangerously-skip-permissions');
  if (config.autocompact) args.push('--autocompact', String(config.autocompact));
  if (systemPrompt) args.push('--append-system-prompt', systemPrompt);
  if (mcpConfigFile) args.push('--mcp-config', mcpConfigFile);
  if (!config.inheritUserMcp) args.push('--strict-mcp-config');
  const allowed = [...(config.allowedTools || [])];
  if (mcpConfigFile && config.hubTools) allowed.push('mcp__agent-hub');
  if (allowed.length) args.push('--allowedTools', allowed.join(','));
  // In modes where the CLI decides on its own, protected actions are denied outright (deny rules win).
  // Pinned read-only folders are always denied for Edit/Write in every mode (APP-PLAN §11 #9).
  const denied = [...(config.disallowedTools || []), ...claudeReadOnlyDenyRules(readOnlyDirs.length ? readOnlyDirs : config.readOnlyDirs || [])];
  if (config.approvalMode === 'yolo' || config.approvalMode === 'auto') denied.push(...claudeProtectedDenyRules());
  if (denied.length) args.push('--disallowedTools', [...new Set(denied)].join(','));
  for (const d of config.addDirs || []) args.push('--add-dir', d);
  if (config.maxBudgetUsd) args.push('--max-budget-usd', String(config.maxBudgetUsd));
  if (resumeSessionId) args.push('--resume', resumeSessionId);
  return args;
}

/**
 * Events emitted:
 *   session {sessionId, model, tools}
 *   text {delta}
 *   tool {id, name, input, summary}
 *   tool_result {id, ok, summary}
 *   permission {requestId, toolName, input, summary, reason, suggestions, toolUseId}
 *   turn_end {ok, resultText, costUsd, usage, sessionId, error, denials}
 *   log {stream, text}
 *   exit {code, signal}
 */
export class ClaudeSession extends EventEmitter {
  constructor({ config, command, cwd, env, resumeSessionId = null, systemPrompt = '', mcpConfigFile = null, readOnlyDirs = [] }) {
    super();
    this.persistent = true;
    this.config = config;
    this.command = command; // { file, prefixArgs }
    this.cwd = cwd || process.cwd();
    this.env = env;
    this.sessionId = resumeSessionId;
    this.systemPrompt = systemPrompt;
    this.mcpConfigFile = mcpConfigFile;
    this.readOnlyDirs = readOnlyDirs || [];
    this.child = null;
    this.busy = false;
    this.exited = false;
    this.pendingPermissions = new Map();
    this.toolNames = new Map();
    this.startedToolIds = new Set();
    this.toolStartedAt = new Map();
    this.textSeenForMessage = new Set();
    this.currentMessageId = null;
    this.activeModel = config.model || '';
    this.activeApprovalMode = config.approvalMode || 'ask';
    this.inThinkingBlock = false;
    this.currentThinking = '';
    this.turnThinking = '';
    this.lastStepUsage = null;
    this.emittedText = false;
    this.lastEmittedTool = false;
    this.turnText = '';
    this.lastTextBlockKey = null;
    this.currentTextBlockKey = null;
    this.stderrTail = '';
    this.exitFallbackTimer = null;
  }

  get alive() {
    return Boolean(this.child) && !this.exited;
  }

  supportsLiveOverride(changedKeys = []) {
    return Array.isArray(changedKeys) && changedKeys.every((k) => ['model', 'approvalMode', 'planMode'].includes(k));
  }

  start() {
    if (this.alive) return;
    const args = [
      ...this.command.prefixArgs,
      ...buildClaudeArgs(this.config, {
        resumeSessionId: this.sessionId,
        systemPrompt: this.systemPrompt,
        mcpConfigFile: this.mcpConfigFile,
        readOnlyDirs: this.readOnlyDirs,
      }),
    ];
    this.exited = false;
    this.stderrTail = '';
    if (this.exitFallbackTimer) {
      clearTimeout(this.exitFallbackTimer);
      this.exitFallbackTimer = null;
    }
    const child = spawn(this.command.file, args, {
      cwd: this.cwd,
      env: this.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
    });
    this.child = child;
    child.stdin.on('error', () => {});
    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', (line) => this.#onLine(line));
    child.stderr.on('data', (d) => {
      const chunk = String(d);
      this.stderrTail = (this.stderrTail + chunk).slice(-2048);
      this.emit('log', { stream: 'stderr', text: chunk.slice(0, 4000) });
    });
    child.on('error', (err) => {
      this.emit('log', { stream: 'spawn', text: err.message });
      this.#onExit(null, null, err.message);
    });
    // 'close' fires once stdout has drained, so a final `result` line is never lost. If a grandchild keeps
    // the pipe open after the CLI exited, fall back to the exit event shortly after.
    child.on('close', (code, signal) => this.#onExit(code, signal));
    child.on('exit', (code, signal) => {
      this.exitFallbackTimer = setTimeout(() => this.#onExit(code, signal), 2000);
      this.exitFallbackTimer.unref?.();
    });
  }

  sendTurn(text, turnOpts = {}) {
    if (!this.alive) this.start();
    const overrides = turnOpts?.overrides && typeof turnOpts.overrides === 'object' ? turnOpts.overrides : null;
    if (overrides) {
      const nextMode = overrides.planMode === true ? 'plan' : overrides.approvalMode || null;
      if (nextMode && nextMode !== this.activeApprovalMode) {
        this.activeApprovalMode = nextMode;
        this.#write({
          type: 'control_request',
          request_id: crypto.randomUUID(),
          request: { subtype: 'set_permission_mode', mode: claudePermissionMode(nextMode) },
        });
      }
      if (overrides.model && overrides.model !== this.activeModel) {
        const mappedModel = claudeModelArg({ ...this.config, model: overrides.model }) || overrides.model;
        this.activeModel = mappedModel;
        this.#write({
          type: 'control_request',
          request_id: crypto.randomUUID(),
          request: { subtype: 'set_model', model: mappedModel },
        });
      }
    }
    this.busy = true;
    this.emittedText = false;
    this.lastEmittedTool = false;
    this.turnText = '';
    this.lastTextBlockKey = null;
    this.currentTextBlockKey = null;
    this.startedToolIds.clear();
    this.toolStartedAt.clear();
    this.inThinkingBlock = false;
    this.currentThinking = '';
    this.turnThinking = '';
    this.lastStepUsage = null;
    const content = [];
    for (const img of Array.isArray(turnOpts?.images) ? turnOpts.images : []) {
      if (img?.base64 && img?.mime) {
        content.push({
          type: 'image',
          source: { type: 'base64', media_type: img.mime, data: img.base64 },
        });
      }
    }
    content.push({ type: 'text', text });
    this.#write({
      type: 'user',
      message: { role: 'user', content },
      parent_tool_use_id: null,
      session_id: this.sessionId || undefined,
    });
  }

  respondPermission(requestId, decision) {
    const req = this.pendingPermissions.get(requestId);
    if (!req) return false;
    this.pendingPermissions.delete(requestId);
    let response;
    if (decision.behavior === 'allow') {
      response = { behavior: 'allow', updatedInput: decision.updatedInput || req.input };
      if (decision.always && Array.isArray(req.suggestions) && req.suggestions.length) {
        // Session-scoped "always allow": reuse the CLI's own suggested rule, but never persist to disk.
        response.updatedPermissions = req.suggestions.map((s) => ({ ...s, destination: 'session' }));
      }
    } else {
      response = { behavior: 'deny', message: decision.message || 'Denied by the human in Agent Hub.' };
      if (decision.interrupt) response.interrupt = true;
    }
    this.#write({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } });
    return true;
  }

  interrupt() {
    if (!this.alive) return false;
    // Deny anything still waiting so the CLI can unwind.
    for (const id of [...this.pendingPermissions.keys()]) {
      this.respondPermission(id, { behavior: 'deny', message: 'Interrupted by the human.', interrupt: true });
    }
    this.#write({ type: 'control_request', request_id: crypto.randomUUID(), request: { subtype: 'interrupt' } });
    return true;
  }

  /** Close stdin, kill after a grace period; resolves once the process has exited. */
  stop() {
    if (!this.child || this.exited) return Promise.resolve();
    const c = this.child;
    const exited = new Promise((resolve) => c.once('close', resolve));
    try {
      c.stdin.end();
    } catch {
      /* ignore */
    }
    const t = setTimeout(() => {
      if (!this.exited) killTree(c); // the CLI and every tool process it started
    }, 1500);
    t.unref?.();
    return Promise.race([exited, new Promise((r) => setTimeout(r, 4000).unref?.())]).finally(() => clearTimeout(t));
  }

  #write(obj) {
    if (!this.child || this.exited) return;
    try {
      this.child.stdin.write(`${JSON.stringify(obj)}\n`);
    } catch (err) {
      this.emit('log', { stream: 'stdin', text: err.message });
    }
  }

  #emitText(delta, blockKey = null) {
    if (!delta) return;
    const sameBlock = Boolean(blockKey && this.lastTextBlockKey && blockKey === this.lastTextBlockKey);
    const newBlock = Boolean(blockKey && this.lastTextBlockKey && blockKey !== this.lastTextBlockKey);
    const safeNoKeyBoundary =
      (!blockKey || !this.lastTextBlockKey) && (!this.turnText || /[\s.!?:)\]"']$/.test(this.turnText));
    if (this.lastEmittedTool && this.emittedText && !this.turnText.endsWith('\n\n') && (newBlock || safeNoKeyBoundary)) {
      this.turnText += '\n\n';
      this.emit('text', { delta: '\n\n' });
      this.lastEmittedTool = false;
    } else if (!sameBlock) {
      this.lastEmittedTool = false;
    }
    if (blockKey) this.lastTextBlockKey = blockKey;
    this.emittedText = true;
    this.turnText += delta;
    this.emit('text', { delta });
  }

  #onLine(line) {
    const trimmed = line.trim();
    if (!trimmed) return;
    let ev;
    try {
      ev = JSON.parse(trimmed);
    } catch {
      this.emit('log', { stream: 'stdout', text: trimmed.slice(0, 2000) });
      return;
    }
    switch (ev.type) {
      case 'system':
        if (ev.subtype === 'init') {
          this.sessionId = ev.session_id || this.sessionId;
          if (ev.model) this.activeModel = ev.model;
          this.emit('session', {
            sessionId: this.sessionId,
            model: ev.model || '',
            tools: ev.tools || [],
            inventory: {
              version: ev.claude_code_version || '',
              model: ev.model || '',
              cwd: ev.cwd || '',
              permissionMode: ev.permissionMode || '',
              tools: ev.tools || [],
              mcpServers: (ev.mcp_servers || []).map((m) => ({ name: m.name, status: m.status })),
              skills: ev.skills || [],
              plugins: (ev.plugins || []).map((p) => p.name || p),
              agents: ev.agents || [],
              memory: ev.memory_paths || null,
              at: new Date().toISOString(),
            },
          });
        }
        return;
      case 'stream_event': {
        const e = ev.event || {};
        if (e.type === 'message_start') {
          this.currentMessageId = e.message?.id || null;
          this.currentTextBlockKey = null;
          if (e.message?.model) this.activeModel = e.message.model;
          if (e.message?.usage) {
            this.lastStepUsage = { ...e.message.usage };
            this.#emitLiveUsage(this.lastStepUsage);
          }
        } else if (e.type === 'message_delta' && e.usage) {
          this.lastStepUsage = { ...(this.lastStepUsage || {}), ...e.usage };
          this.#emitLiveUsage(this.lastStepUsage);
        } else if (e.type === 'content_block_start') {
          const cb = e.content_block || {};
          const blockKey = e.index !== undefined ? `${this.currentMessageId || 'msg'}:${e.index}` : null;
          if (cb.type === 'text') {
            this.currentTextBlockKey = blockKey;
          } else if (cb.type === 'tool_use') {
            this.lastEmittedTool = true;
            const id = cb.id || crypto.randomUUID().slice(0, 10);
            const name = cb.name || 'tool';
            const input = cb.input && typeof cb.input === 'object' ? cb.input : {};
            this.startedToolIds.add(id);
            this.toolStartedAt.set(id, Date.now());
            this.toolNames.set(id, name);
            this.emit('tool', { id, name, input, summary: summarizeToolInput(name, input) });
          } else if (cb.type === 'thinking') {
            this.inThinkingBlock = true;
            this.currentThinking = String(cb.thinking || '');
          }
        } else if (e.type === 'content_block_delta') {
          if (e.delta?.type === 'text_delta') {
            if (this.currentMessageId) this.textSeenForMessage.add(this.currentMessageId);
            const blockKey = e.index !== undefined ? `${this.currentMessageId || 'msg'}:${e.index}` : this.currentTextBlockKey;
            this.#emitText(e.delta.text, blockKey);
          } else if (e.delta?.type === 'thinking_delta') {
            const delta = String(e.delta.thinking ?? e.delta.text ?? '');
            if (delta) {
              this.inThinkingBlock = true;
              this.currentThinking += delta;
              this.turnThinking += delta;
              this.emit('thinking_delta', { delta });
            }
          }
        } else if (e.type === 'content_block_stop') {
          if (e.index !== undefined && this.currentTextBlockKey === `${this.currentMessageId || 'msg'}:${e.index}`) {
            this.currentTextBlockKey = null;
          }
          if (this.inThinkingBlock) {
            this.inThinkingBlock = false;
            if (this.currentThinking.trim()) {
              this.emit('thinking', { text: this.currentThinking });
            }
            this.currentThinking = '';
          }
        }
        return;
      }
      case 'assistant': {
        const msg = ev.message || {};
        if (msg.model) this.activeModel = msg.model;
        if (msg.usage) {
          this.lastStepUsage = { ...msg.usage };
          this.#emitLiveUsage(this.lastStepUsage);
        }
        for (let idx = 0; idx < (msg.content || []).length; idx++) {
          const block = msg.content[idx];
          if (block.type === 'text' && !this.textSeenForMessage.has(msg.id)) {
            const blockKey = msg.id ? `${msg.id}:${idx}` : null;
            this.#emitText(block.text, blockKey);
          } else if (block.type === 'thinking' && block.thinking) {
            if (!this.turnThinking) {
              this.turnThinking = String(block.thinking);
              this.emit('thinking', { text: this.turnThinking });
            }
          } else if (block.type === 'tool_use') {
            this.lastEmittedTool = true;
            if (block.id && block.name) this.toolNames.set(block.id, block.name);
            const alreadyStarted = Boolean(block.id && this.startedToolIds.has(block.id));
            if (block.id && !this.toolStartedAt.has(block.id)) this.toolStartedAt.set(block.id, Date.now());
            this.emit('tool', {
              id: block.id,
              name: block.name,
              input: block.input,
              summary: summarizeToolInput(block.name, block.input),
              update: alreadyStarted,
            });
          }
        }
        return;
      }
      case 'user': {
        for (const block of ev.message?.content || []) {
          if (block && block.type === 'tool_result') {
            const content = Array.isArray(block.content)
              ? block.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n')
              : String(block.content ?? '');
            const id = block.tool_use_id || '';
            const startedAt = id ? this.toolStartedAt.get(id) : null;
            const durationMs = startedAt ? Math.max(0, Date.now() - startedAt) : undefined;
            if (content) {
              this.emit('output', {
                id,
                tool: this.toolNames.get(id) || 'tool',
                stream: block.is_error ? 'stderr' : 'stdout',
                text: content,
              });
            }
            this.emit('tool_result', {
              id,
              ok: !block.is_error,
              summary: content.slice(0, 300),
              output: content.slice(0, 2000),
              durationMs,
            });
          }
        }
        return;
      }
      case 'control_request': {
        const req = ev.request || {};
        if (req.subtype === 'can_use_tool') {
          const record = {
            requestId: ev.request_id,
            toolName: req.tool_name,
            input: req.input || {},
            suggestions: req.permission_suggestions || [],
            reason: req.decision_reason || req.description || '',
            toolUseId: req.tool_use_id || null,
          };
          this.pendingPermissions.set(ev.request_id, record);
          this.emit('permission', { ...record, summary: summarizeToolInput(req.tool_name, req.input) });
        } else {
          // Unknown host callbacks (hooks, SDK MCP): answer so the CLI never hangs.
          this.#write({
            type: 'control_response',
            response: { subtype: 'error', request_id: ev.request_id, error: `Agent Hub does not handle '${req.subtype}'` },
          });
        }
        return;
      }
      case 'result': {
        this.busy = false;
        this.sessionId = ev.session_id || this.sessionId;
        const modelUsageEntry =
          ev.modelUsage && typeof ev.modelUsage === 'object'
            ? Object.values(ev.modelUsage).find((m) => m && typeof m === 'object' && Number(m.contextWindow) > 0)
            : null;
        const model = this.activeModel || this.config.model || '';
        const contextWindow =
          Number(modelUsageEntry?.contextWindow || 0) ||
          getContextWindow(model, { provider: 'claude', context: this.config.context });
        const reportedCost = Number(ev.total_cost_usd || 0);
        const costUsd = reportedCost > 0 ? reportedCost : estimateTurnCost(model, ev.usage, { provider: 'claude', context: this.config.context });
        const lastStepUsage = this.lastStepUsage;
        this.textSeenForMessage.clear();
        this.toolNames.clear();
        this.startedToolIds.clear();
        this.toolStartedAt.clear();
        this.inThinkingBlock = false;
        this.currentThinking = '';
        this.turnThinking = '';
        this.lastStepUsage = null;
        this.turnText = '';
        this.lastTextBlockKey = null;
        this.currentTextBlockKey = null;
        const extraErrors = Array.isArray(ev.errors) && ev.errors.length
          ? ev.errors.map((e) => (typeof e === 'string' ? e : e?.message || JSON.stringify(e))).filter(Boolean).join('; ')
          : '';
        const errText = ev.is_error
          ? [typeof ev.result === 'string' ? ev.result.trim() : '', extraErrors].filter(Boolean).join(' — ') || String(ev.subtype || 'error')
          : null;
        this.emit('turn_end', {
          ok: !ev.is_error,
          resultText: typeof ev.result === 'string' ? ev.result : '',
          costUsd,
          usage: ev.usage || null,
          lastStepUsage,
          contextWindow,
          model,
          sessionId: this.sessionId,
          error: errText,
          denials: ev.permission_denials || [],
        });
        return;
      }
      case 'control_response': {
        const resp = ev.response || {};
        if (resp.subtype === 'error' || resp.error) {
          this.emit('log', { stream: 'warning', text: `Claude control error: ${String(resp.error || JSON.stringify(resp)).slice(0, 400)}` });
        }
        return;
      }
      default:
        return;
    }
  }

  #emitLiveUsage(u) {
    if (!u || typeof u !== 'object') return;
    const model = this.activeModel || this.config.model || '';
    const inputTokens = Number(u.input_tokens || 0);
    const cachedTokens = Number(u.cache_read_input_tokens || 0) + Number(u.cache_creation_input_tokens || 0);
    const outputTokens = Number(u.output_tokens || 0);
    const contextUsed = inputTokens + cachedTokens;
    const contextWindow = getContextWindow(model, { provider: 'claude', context: this.config.context });
    const costUsd = estimateTurnCost(model, u, { provider: 'claude', context: this.config.context });
    this.emit('usage', { inputTokens, cachedTokens, outputTokens, contextUsed, contextWindow, costUsd, model });
  }

  #onExit(code, signal, errMessage = null) {
    if (this.exited) return;
    this.exited = true;
    if (this.exitFallbackTimer) {
      clearTimeout(this.exitFallbackTimer);
      this.exitFallbackTimer = null;
    }
    this.pendingPermissions.clear();
    if (this.busy) {
      this.busy = false;
      const tail = this.stderrTail
        .trim()
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .slice(-3)
        .join(' | ')
        .slice(0, 400);
      const baseMsg = errMessage || `claude exited (code ${code ?? 'null'}${signal ? `, ${signal}` : ''})`;
      this.emit('turn_end', {
        ok: false,
        resultText: '',
        costUsd: 0,
        usage: null,
        sessionId: this.sessionId,
        error: tail && !baseMsg.includes(tail) ? `${baseMsg}: ${tail}` : baseMsg,
        denials: [],
      });
    }
    this.emit('exit', { code, signal });
  }
}
