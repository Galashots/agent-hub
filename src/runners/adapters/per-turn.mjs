// Per-turn process adapters:
//   - Codex (`codex exec --json`)
//   - Antigravity (`agy -p --output-format stream-json`)
//   - Chinese coding CLIs: Qwen Code (`qwen -p <text> -o stream-json`), Kimi Code (`kimi -p <text> --output-format stream-json`),
//     CodeBuddy (`codebuddy -p <text> --output-format stream-json`), Qoder (`qodercli -p <text> --output-format json`).
//
// Each turn spawns one process that prints JSONL/JSON/text and exits; the conversation continues via
// the CLI's own resume id when supported. These CLIs cannot ask for approvals in headless mode, so
// the approval mode is applied as a sandbox / mode flag up front (see docs/APP-PLAN.md §4).
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import readline from 'node:readline';
import { killTree } from '../env.mjs';
import { estimateTurnCost, getContextWindow } from '../presets.mjs';
import { summarizeToolInput } from './summaries.mjs';

const CODEX_SANDBOX = { 'read-only': 'read-only', 'auto-edits': 'workspace-write' };
const AGY_MODE = { plan: 'plan', 'auto-edits': 'accept-edits', auto: 'auto' };
const MAX_ARG_PROMPT = 24000; // stay well under the Windows 32k command-line limit

function clipArgPrompt(prompt, maxChars = MAX_ARG_PROMPT) {
  const str = String(prompt || '');
  if (str.length <= maxChars) return str;
  const closeIdx = str.indexOf('</instructions>');
  if (str.startsWith('<instructions>') && closeIdx > 0) {
    const prefixEnd = closeIdx + '</instructions>'.length;
    const prefix = str.slice(0, prefixEnd);
    const budget = maxChars - prefix.length - 4;
    if (budget > 200) {
      return `${prefix}\n\n${str.slice(-budget)}`;
    }
  }
  return str.slice(-maxChars);
}

export const CHINESE_CLI_PROVIDERS = Object.freeze(['qwen', 'kimi', 'codebuddy', 'qoder']);

/** TOML literal string ('...') when possible, so Windows paths need no escaping. */
function tomlString(s) {
  const str = String(s);
  return str.includes("'") || /[\r\n]/.test(str) ? JSON.stringify(str) : `'${str}'`;
}

/**
 * List MCP server names in a Codex config.toml (top-level [mcp_servers.<name>] tables only).
 * Used to switch the user's own servers off for a managed agent, so it cannot reach another hub.
 */
export function codexUserMcpServers(tomlText) {
  const names = new Set();
  const re = /^\s*\[mcp_servers\.(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\]\s*$/gm;
  let m;
  while ((m = re.exec(String(tomlText || ''))) !== null) names.add(m[1] || m[2] || m[3]);
  return [...names];
}

/** User MCP servers whose names cannot be switched off with `-c` (dots, spaces…). */
export function codexUnisolatableServers(names = []) {
  return names.filter((n) => !/^[A-Za-z0-9_-]+$/.test(n));
}

export function buildCodexArgs(config, { resumeId = null, disableMcp = [], hubMcp = null, imagePaths = [] } = {}) {
  const args = ['exec'];
  if (resumeId) args.push('resume');
  args.push('--json', '--skip-git-repo-check');
  if (config.model) args.push('-m', config.model);
  if (config.effort) args.push('-c', `model_reasoning_effort="${config.effort}"`);
  // Only bare names: codex reads `mcp_servers."a.b"` as a new server literally named with quotes and then
  // refuses to start ("invalid transport", checked with codex-cli 0.172.0). Non-bare names are reported
  // to the operator instead (see codexUnisolatableServers).
  for (const name of disableMcp) {
    if (/^[A-Za-z0-9_-]+$/.test(name)) args.push('-c', `mcp_servers.${name}.enabled=false`);
  }
  if (hubMcp) {
    args.push('-c', `mcp_servers.agent_hub_runner.command=${tomlString(hubMcp.command)}`);
    args.push('-c', `mcp_servers.agent_hub_runner.args=[${hubMcp.args.map(tomlString).join(', ')}]`);
  }
  for (const imgPath of Array.isArray(imagePaths) ? imagePaths : []) {
    if (imgPath) args.push('-i', String(imgPath));
  }
  // No yolo for Codex: `exec` cannot ask, so the hub could not stop a push or a transaction.
  args.push('-c', `sandbox_mode="${CODEX_SANDBOX[config.approvalMode] || 'read-only'}"`);
  // Network stays off inside the sandbox, so pushes, publishes and transactions cannot leave the machine.
  args.push('-c', 'sandbox_workspace_write.network_access=false');
  if (resumeId) args.push(resumeId);
  args.push('-'); // prompt on stdin
  return args;
}

export function buildAgyArgs(config, prompt, { resumeId = null, allowHubMcp = false, allowMcpServers = [] } = {}) {
  const args = ['-p', clipArgPrompt(prompt), '--output-format', 'stream-json'];
  if (resumeId) args.push('--conversation', resumeId);
  // Headless agy denies every MCP call it would have to ask about. Pre-approve this hub's own server
  // (written by Agent Hub into the agent's home as `agent-hub`) plus any explicitly inherited user MCP servers.
  // Rule format and --settings key checked with agy 1.5.18: mcp(<server>/*) under permissions.allow.
  const allowRules = [];
  if (allowHubMcp) allowRules.push('mcp(agent-hub/*)');
  for (const srv of Array.isArray(allowMcpServers) ? allowMcpServers : []) {
    const clean = String(srv || '').trim();
    if (clean && clean !== 'agent-hub' && /^[A-Za-z0-9_.:-]+$/.test(clean)) {
      allowRules.push(`mcp(${clean}/*)`);
    }
  }
  if (allowRules.length) {
    args.push('--settings', JSON.stringify({ permissions: { allow: [...new Set(allowRules)] } }));
  }
  // No yolo/auto for agy: headless mode cannot ask, so protected actions could not be stopped.
  args.push('--mode', AGY_MODE[config.approvalMode] || 'plan');
  if (config.model) args.push('--model', config.model);
  if (config.effort) args.push('--effort', config.effort);
  for (const d of config.addDirs || []) args.push('--add-dir', d);
  return args;
}

export function buildQwenArgs(config, prompt, { resumeId = null } = {}) {
  const args = ['-p', clipArgPrompt(prompt), '-o', 'stream-json'];
  if (resumeId) args.push('--resume', resumeId);
  const mode = config.approvalMode === 'auto-edits' ? 'auto-edit' : 'plan';
  args.push('--approval-mode', mode);
  if (config.model) args.push('--model', config.model);
  return args;
}

export function buildKimiArgs(config, prompt) {
  const args = ['-p', clipArgPrompt(prompt), '--output-format', 'stream-json'];
  if (config.model) args.push('-m', config.model);
  return args;
}

export function buildCodebuddyArgs(config, prompt, { mcpConfigFile = null } = {}) {
  const args = ['-p', clipArgPrompt(prompt), '--output-format', 'stream-json'];
  if (config.model) args.push('--model', config.model);
  if (mcpConfigFile) {
    args.push('--mcp-config', mcpConfigFile);
    if (!config.inheritUserMcp) args.push('--strict-mcp-config');
  }
  return args;
}

export function buildQoderArgs(config, prompt) {
  const args = ['-p', clipArgPrompt(prompt), '--output-format', 'json'];
  if (config.model) args.push('--model', config.model);
  return args;
}

export function buildPerTurnArgs(kind, config, prompt, opts = {}) {
  switch (kind) {
    case 'codex':
      return buildCodexArgs(config, opts);
    case 'antigravity':
      return buildAgyArgs(config, prompt, opts);
    case 'qwen':
      return buildQwenArgs(config, prompt, opts);
    case 'kimi':
      return buildKimiArgs(config, prompt, opts);
    case 'codebuddy':
      return buildCodebuddyArgs(config, prompt, opts);
    case 'qoder':
      return buildQoderArgs(config, prompt, opts);
    default:
      return ['-p', clipArgPrompt(prompt)];
  }
}

function parseCodex(ev, emit, state) {
  switch (ev.type) {
    case 'thread.started':
      state.sessionId = ev.thread_id || state.sessionId;
      emit('session', { sessionId: state.sessionId });
      return;
    case 'item.started':
    case 'item.completed': {
      const item = ev.item || {};
      if (item.type === 'agent_message' && ev.type === 'item.completed') {
        emit('text', { delta: (state.wroteText ? '\n\n' : '') + String(item.text || '') });
        state.wroteText = true;
      } else if (item.type === 'reasoning' && ev.type === 'item.completed') {
        const txt = String(item.text || item.summary || '').trim();
        if (txt) emit('thinking', { text: txt });
      } else if (item.type === 'command_execution') {
        if (ev.type === 'item.started') {
          if (item.id) state.toolStartedAt.set(item.id, Date.now());
          emit('tool', { id: item.id, name: 'shell', input: { command: item.command || '' }, summary: String(item.command || '').slice(0, 160) });
        } else {
          // Strict exit_code check: Codex sets status='completed' even on non-zero exit codes.
          const hasExitCode = typeof item.exit_code === 'number' && Number.isFinite(item.exit_code);
          const ok = hasExitCode ? item.exit_code === 0 : item.status === 'completed';
          const outText = String(item.aggregated_output || '');
          const startedAt = item.id ? state.toolStartedAt.get(item.id) : null;
          const durationMs = startedAt ? Math.max(0, Date.now() - startedAt) : undefined;
          if (outText) {
            emit('output', { id: item.id || '', tool: 'shell', stream: ok ? 'stdout' : 'stderr', text: outText });
          }
          emit('tool_result', {
            id: item.id,
            ok,
            exitCode: hasExitCode ? item.exit_code : null,
            summary: outText.slice(0, 300),
            output: outText.slice(0, 2000),
            durationMs,
          });
        }
      } else if (item.type === 'file_change' && ev.type === 'item.completed') {
        const paths = (item.changes || []).map((c) => c.path).filter(Boolean);
        const files = paths.join(', ');
        emit('tool', { id: item.id, name: 'file_change', input: { paths }, summary: files.slice(0, 160) });
        emit('tool_result', {
          id: item.id,
          ok: item.status !== 'failed',
          summary: files.slice(0, 300),
          ...(paths.length ? { fileEdit: { path: paths[0], paths } } : {}),
        });
      } else if (item.type === 'error' && ev.type === 'item.completed') {
        emit('log', { stream: 'warning', text: String(item.message || '').slice(0, 500) });
      }
      return;
    }
    case 'turn.completed':
      state.usage = ev.usage || null;
      state.ok = true;
      return;
    case 'turn.failed':
      state.error = ev.error?.message || 'turn failed';
      return;
    case 'error':
      state.error = ev.message || 'error';
      return;
    default:
      return;
  }
}

function parseAgy(ev, emit, state) {
  if (ev.event === 'init') {
    state.sessionId = ev.conversation_id || state.sessionId;
    emit('session', { sessionId: state.sessionId });
    return;
  }
  if (ev.event === 'step_update') {
    const s = ev.step_update || {};
    if (s.step_type === 'agent_response' && s.text_delta) {
      emit('text', { delta: s.text_delta });
    } else if ((s.step_type === 'thinking' || s.step_type === 'reasoning') && (s.text_delta || s.text)) {
      const delta = String(s.text_delta || s.text || '');
      if (delta) {
        state.turnThinking = (state.turnThinking || '') + delta;
        emit('thinking_delta', { delta });
      }
    } else if (s.step_type && s.step_type !== 'user_input' && s.step_type !== 'agent_response' && s.step_type !== 'thinking' && s.step_type !== 'reasoning' && s.state === 'ACTIVE' && !state.seenSteps.has(s.step_index)) {
      state.seenSteps.add(s.step_index);
      const id = `step-${s.step_index}`;
      state.toolStartedAt.set(id, Date.now());
      emit('tool', { id, name: s.step_type, summary: String(s.tool_name || s.description || '').slice(0, 160) });
    }
    return;
  }
  if (ev.event === 'result') {
    const r = ev.result || {};
    state.usage = r.usage || null;
    state.resultText = r.response || '';
    if (String(r.status).toUpperCase() === 'SUCCESS') state.ok = true;
    else state.error = r.error || `status ${r.status}`;
  }
}

function extractBlocksText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((b) => {
      if (typeof b === 'string') return b;
      if (b && (b.type === 'text' || b.type === 'output_text') && typeof b.text === 'string') return b.text;
      return '';
    })
    .join('');
}

/**
 * Resilient parser for stream-json / JSON output emitted by Qwen Code, Kimi Code CLI,
 * CodeBuddy CLI, and Qoder CLI.
 */
function parseStreamJsonCli(ev, emit, state) {
  if (!ev || typeof ev !== 'object') return;
  const sid = ev.session_id || ev.sessionId || ev.conversation_id || ev.thread_id;
  if (sid && sid !== state.sessionId) {
    state.sessionId = String(sid);
    emit('session', { sessionId: state.sessionId });
  }
  const type = String(ev.type || ev.event || '').toLowerCase();
  if (type === 'assistant' || type === 'message') {
    const msg = ev.message || ev;
    const content = msg.content;
    if (Array.isArray(content)) {
      for (const block of content) {
        if (!block || typeof block !== 'object') continue;
        if ((block.type === 'text' || block.type === 'output_text') && block.text) {
          emit('text', { delta: block.text });
          state.wroteText = true;
          state.resultText += block.text;
        } else if ((block.type === 'thinking' || block.type === 'reasoning') && (block.thinking || block.text)) {
          const txt = String(block.thinking || block.text || '').trim();
          if (txt) {
            state.turnThinking = (state.turnThinking ? `${state.turnThinking}\n` : '') + txt;
            emit('thinking', { text: txt });
          }
        } else if (block.type === 'tool_use' || block.type === 'tool_call') {
          const input = block.input && typeof block.input === 'object' ? block.input : {};
          const id = block.id || '';
          if (id) state.toolStartedAt.set(id, Date.now());
          emit('tool', { id, name: block.name || 'tool', input, summary: summarizeToolInput(block.name || 'tool', input) });
        }
      }
    } else {
      const txt = extractBlocksText(content ?? msg.text);
      if (txt) {
        emit('text', { delta: txt });
        state.wroteText = true;
        state.resultText += txt;
      }
    }
    return;
  }
  if (type === 'thinking' || type === 'reasoning' || type === 'thinking_delta') {
    const delta = String(ev.delta?.thinking ?? ev.delta?.text ?? ev.thinking ?? ev.text ?? ev.content ?? '');
    if (delta) {
      state.turnThinking = (state.turnThinking || '') + delta;
      emit(type === 'thinking_delta' ? 'thinking_delta' : 'thinking', type === 'thinking_delta' ? { delta } : { text: delta });
    }
    return;
  }
  if (type === 'content_block_delta' || type === 'text' || type === 'delta' || type === 'chunk') {
    if (ev.delta?.type === 'thinking_delta') {
      const tDelta = String(ev.delta.thinking ?? ev.delta.text ?? '');
      if (tDelta) {
        state.turnThinking = (state.turnThinking || '') + tDelta;
        emit('thinking_delta', { delta: tDelta });
      }
      return;
    }
    const delta =
      typeof ev.delta === 'string'
        ? ev.delta
        : typeof ev.delta?.text === 'string'
          ? ev.delta.text
          : typeof ev.text === 'string'
            ? ev.text
            : typeof ev.content === 'string'
              ? ev.content
              : '';
    if (delta) {
      emit('text', { delta });
      state.wroteText = true;
      state.resultText += delta;
    }
    return;
  }
  if (type === 'tool_use' || type === 'tool_call') {
    const name = ev.name || ev.tool_name || ev.tool || 'tool';
    const input = ev.input && typeof ev.input === 'object' ? ev.input : {};
    const id = ev.id || ev.tool_use_id || '';
    if (id) state.toolStartedAt.set(id, Date.now());
    emit('tool', { id, name, input, summary: summarizeToolInput(name, input) });
    return;
  }
  if (type === 'tool_result') {
    const ok = ev.is_error !== true && ev.ok !== false && ev.status !== 'failed';
    const summary = typeof ev.content === 'string' ? ev.content : extractBlocksText(ev.content) || String(ev.output || '');
    const id = ev.tool_use_id || ev.id || '';
    const startedAt = id ? state.toolStartedAt.get(id) : null;
    const durationMs = startedAt ? Math.max(0, Date.now() - startedAt) : undefined;
    emit('tool_result', { id, ok, summary: summary.slice(0, 300), output: summary.slice(0, 2000), durationMs });
    return;
  }
  if (type === 'result' || type === 'done' || type === 'completed') {
    state.usage = ev.usage || ev.result?.usage || state.usage;
    const text =
      typeof ev.result === 'string'
        ? ev.result
        : extractBlocksText(ev.result?.response ?? ev.result?.text ?? ev.response ?? ev.text ?? ev.output ?? ev.message?.content);
    if (text && !state.wroteText) {
      emit('text', { delta: text });
      state.wroteText = true;
    }
    if (text) state.resultText = text;
    if (ev.is_error || ev.error || String(ev.status || '').toLowerCase() === 'error') {
      state.error = typeof ev.error === 'string' ? ev.error : ev.error?.message || ev.result?.error || 'CLI returned an error';
    } else {
      state.ok = true;
    }
    return;
  }
  if (type === 'error') {
    state.error = typeof ev.error === 'string' ? ev.error : ev.error?.message || ev.message || 'CLI error';
    return;
  }
  // Single-object JSON payload (e.g. `qodercli -p <text> --output-format json`) without an explicit `type` field.
  const fallbackText =
    typeof ev.result === 'string'
      ? ev.result
      : extractBlocksText(ev.response ?? ev.text ?? ev.output ?? ev.content ?? ev.message?.content);
  if (fallbackText) {
    if (!state.wroteText) {
      emit('text', { delta: fallbackText });
      state.wroteText = true;
    }
    state.resultText = fallbackText;
    state.usage = ev.usage || state.usage;
    if (ev.error || ev.is_error) state.error = typeof ev.error === 'string' ? ev.error : ev.error?.message || 'CLI error';
    else state.ok = true;
  }
}

export class PerTurnSession extends EventEmitter {
  constructor({ kind, config, command, cwd, env, resumeSessionId = null, codexMcp = {}, agyAllowHubMcp = false, agyAllowMcpServers = [], mcpConfigFile = null, systemPrompt = '' }) {
    super();
    this.persistent = false;
    this.agyAllowHubMcp = agyAllowHubMcp; // pre-approve this hub's own MCP server (see buildAgyArgs)
    this.agyAllowMcpServers = Array.isArray(agyAllowMcpServers) ? agyAllowMcpServers : [];
    this.mcpConfigFile = mcpConfigFile; // e.g. CodeBuddy --mcp-config
    this.systemPrompt = systemPrompt;
    this.kind = kind; // 'codex' | 'antigravity' | 'qwen' | 'kimi' | 'codebuddy' | 'qoder'
    this.codexMcp = codexMcp; // { disableMcp: [], hubMcp: {command, args} | null }
    this.config = config;
    this.command = command;
    this.cwd = cwd || process.cwd();
    this.env = env;
    this.sessionId = resumeSessionId;
    this.child = null;
    this.busy = false;
    this.interrupted = false;
  }

  get alive() {
    return true; // nothing long-lived to keep alive
  }

  start() {}

  supportsLiveOverride(changedKeys = []) {
    return Array.isArray(changedKeys) && changedKeys.every((k) => ['model', 'effort', 'approvalMode', 'planMode', 'cwd', 'worktreeCwd'].includes(k));
  }

  sendTurn(rawText, turnOpts = {}) {
    this.busy = true;
    this.interrupted = false;
    const overrides = turnOpts?.overrides && typeof turnOpts.overrides === 'object' ? turnOpts.overrides : {};
    const effectiveConfig = {
      ...this.config,
      ...(overrides.model !== undefined ? { model: overrides.model } : {}),
      ...(overrides.effort !== undefined ? { effort: overrides.effort } : {}),
      ...(overrides.planMode === true
        ? { approvalMode: this.kind === 'codex' ? 'read-only' : 'plan' }
        : overrides.approvalMode
          ? { approvalMode: overrides.approvalMode }
          : {}),
    };
    const effectiveCwd = overrides.worktreeCwd || overrides.cwd || this.cwd;
    const text =
      !this.sessionId && this.systemPrompt
        ? `<instructions>\n${this.systemPrompt}\n</instructions>\n\n${rawText}`
        : rawText;
    const state = {
      sessionId: this.sessionId,
      ok: false,
      error: null,
      usage: null,
      resultText: '',
      turnThinking: '',
      wroteText: false,
      seenSteps: new Set(),
      toolStartedAt: new Map(),
      parsedJson: false,
      rawStdout: '',
    };
    const imagePaths = Array.isArray(turnOpts?.images) ? turnOpts.images.map((i) => i?.path).filter(Boolean) : [];
    const args = buildPerTurnArgs(this.kind, effectiveConfig, text, {
      resumeId: this.sessionId,
      allowHubMcp: this.agyAllowHubMcp,
      allowMcpServers: this.agyAllowMcpServers,
      mcpConfigFile: this.mcpConfigFile,
      imagePaths,
      ...this.codexMcp,
    });
    const child = spawn(this.command.file, [...this.command.prefixArgs, ...args], {
      cwd: effectiveCwd,
      env: this.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
    });
    this.child = child;
    child.stdin.on('error', () => {});
    if (this.kind === 'codex') child.stdin.end(text);
    else child.stdin.end();
    const emit = (name, payload) => this.emit(name, payload);
    const isChineseCli = CHINESE_CLI_PROVIDERS.includes(this.kind);
    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', (line) => {
      const t = line.trim();
      if (!t) return;
      if (this.kind === 'qoder') state.rawStdout += `${line}\n`;
      let ev;
      try {
        ev = JSON.parse(t);
      } catch {
        this.emit('log', { stream: 'stdout', text: t.slice(0, 1000) });
        return;
      }
      state.parsedJson = true;
      if (this.kind === 'codex') parseCodex(ev, emit, state);
      else if (this.kind === 'antigravity') parseAgy(ev, emit, state);
      else parseStreamJsonCli(ev, emit, state);
      if (state.sessionId) this.sessionId = state.sessionId;
    });
    let stderrTail = '';
    child.stderr.on('data', (d) => {
      stderrTail = (stderrTail + String(d)).slice(-2000);
      this.emit('log', { stream: 'stderr', text: String(d).slice(0, 2000) });
    });
    const finish = (code, errMsg = null) => {
      if (!this.busy) return;
      this.busy = false;
      this.child = null;
      clearTimeout(exitFallback);
      // Multi-line JSON output (e.g. `qodercli --output-format json`) parsed as one object on EOF.
      if (this.kind === 'qoder' && !state.parsedJson && state.rawStdout.trim()) {
        try {
          const obj = JSON.parse(state.rawStdout.trim());
          parseStreamJsonCli(obj, emit, state);
          if (state.sessionId) this.sessionId = state.sessionId;
        } catch {
          if (code === 0 && !state.wroteText) {
            state.resultText = state.rawStdout.trim();
            emit('text', { delta: state.resultText });
            state.wroteText = true;
          }
        }
      }
      if (isChineseCli && code === 0 && !state.error && (state.wroteText || state.resultText.trim())) {
        state.ok = true;
      }
      if (state.turnThinking && this.kind === 'antigravity') {
        emit('thinking', { text: state.turnThinking.trim() });
      }
      const emptyWithoutSuccess = !state.ok && !state.wroteText && !state.resultText.trim();
      const failed = this.interrupted || errMsg || (!state.ok && (state.error || code !== 0 || emptyWithoutSuccess));
      const model = effectiveConfig.model || '';
      const costUsd = estimateTurnCost(model, state.usage, { provider: this.kind });
      const contextWindow = getContextWindow(model, { provider: this.kind });
      const stderrSnippet = stderrTail
        .trim()
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .slice(-3)
        .join(' | ')
        .slice(0, 400);
      this.emit('turn_end', {
        ok: !failed,
        resultText: state.resultText,
        costUsd,
        usage: state.usage,
        lastStepUsage: state.usage,
        contextWindow,
        model,
        sessionId: this.sessionId,
        error: failed
          ? this.interrupted
            ? 'Interrupted by the human.'
            : errMsg ||
              state.error ||
              (code !== 0
                ? `${this.kind} exited with code ${code}${stderrSnippet ? `: ${stderrSnippet}` : ''}`
                : `${this.kind} exited without a reply${stderrSnippet ? `: ${stderrSnippet}` : ''}`)
          : null,
        denials: [],
      });
    };
    let exitFallback = null;
    child.on('error', (err) => finish(null, err.message));
    // 'close' fires after stdout/stderr have drained, so the last JSONL line is never lost.
    child.on('close', (code) => finish(code));
    child.on('exit', (code) => {
      exitFallback = setTimeout(() => finish(code), 2000);
      exitFallback.unref?.();
    });
  }

  respondPermission() {
    return false;
  }

  interrupt() {
    if (!this.child) return false;
    this.interrupted = true;
    killTree(this.child); // the CLI and anything it started
    return true;
  }

  stop() {
    const c = this.child;
    if (!c) return Promise.resolve();
    const exited = new Promise((resolve) => c.once('close', resolve));
    this.interrupt();
    return Promise.race([exited, new Promise((r) => setTimeout(r, 4000).unref?.())]);
  }
}
