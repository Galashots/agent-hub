// Per-turn process adapters: Codex (`codex exec --json`) and Antigravity (`agy -p --output-format stream-json`).
// Each turn spawns one process that prints JSONL and exits; the conversation continues via the CLI's own
// resume id. These CLIs cannot ask for approvals in headless mode, so the approval mode is applied as a
// sandbox / mode flag up front (see docs/APP-PLAN.md §4).
//
// Event shapes verified 2026-11-27 against codex-cli 0.172.0 and agy 1.5.17:
//   codex: thread.started{thread_id} turn.started item.started|item.completed{item{type,text,...}}
//          turn.completed{usage} turn.failed{error} error{message}
//   agy:   init{conversation_id} step_update{step_update{step_type,state,text_delta,usage}} result{result{status,response,usage}}
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import readline from 'node:readline';
import { killTree } from '../env.mjs';

const CODEX_SANDBOX = { 'read-only': 'read-only', 'auto-edits': 'workspace-write' };
const AGY_MODE = { plan: 'plan', 'auto-edits': 'accept-edits', auto: 'auto' };
const MAX_ARG_PROMPT = 24000; // stay well under the Windows 32k command-line limit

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

export function buildCodexArgs(config, { resumeId = null, disableMcp = [], hubMcp = null } = {}) {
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
  // No yolo for Codex: `exec` cannot ask, so the hub could not stop a push or a transaction.
  args.push('-c', `sandbox_mode="${CODEX_SANDBOX[config.approvalMode] || 'read-only'}"`);
  // Network stays off inside the sandbox, so pushes, publishes and transactions cannot leave the machine.
  args.push('-c', 'sandbox_workspace_write.network_access=false');
  if (resumeId) args.push(resumeId);
  args.push('-'); // prompt on stdin
  return args;
}

export function buildAgyArgs(config, prompt, { resumeId = null, allowHubMcp = false } = {}) {
  const args = ['-p', prompt.slice(-MAX_ARG_PROMPT), '--output-format', 'stream-json'];
  if (resumeId) args.push('--conversation', resumeId);
  // Headless agy denies every MCP call it would have to ask about. Pre-approve this hub's own server only
  // (written by Agent Hub into the agent's home as `agent-hub`), like Claude's --allowedTools mcp__agent-hub.
  // Rule format and --settings key checked with agy 1.5.18: mcp(<server>/*) under permissions.allow.
  if (allowHubMcp) args.push('--settings', JSON.stringify({ permissions: { allow: ['mcp(agent-hub/*)'] } }));
  // No yolo/auto for agy: headless mode cannot ask, so protected actions could not be stopped.
  args.push('--mode', AGY_MODE[config.approvalMode] || 'plan');
  if (config.model) args.push('--model', config.model);
  if (config.effort) args.push('--effort', config.effort);
  for (const d of config.addDirs || []) args.push('--add-dir', d);
  return args;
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
      } else if (item.type === 'command_execution') {
        if (ev.type === 'item.started') emit('tool', { id: item.id, name: 'shell', summary: String(item.command || '').slice(0, 160) });
        else {
          const ok = item.exit_code === 0 || item.status === 'completed';
          if (item.aggregated_output) {
            emit('output', { id: item.id || '', tool: 'shell', stream: ok ? 'stdout' : 'stderr', text: String(item.aggregated_output) });
          }
          emit('tool_result', { id: item.id, ok, summary: String(item.aggregated_output || '').slice(0, 300) });
        }
      } else if (item.type === 'file_change' && ev.type === 'item.completed') {
        const files = (item.changes || []).map((c) => c.path).join(', ');
        emit('tool', { id: item.id, name: 'edit', summary: files.slice(0, 160) });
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
    } else if (s.step_type && s.step_type !== 'user_input' && s.step_type !== 'agent_response' && s.state === 'ACTIVE' && !state.seenSteps.has(s.step_index)) {
      state.seenSteps.add(s.step_index);
      emit('tool', { id: `step-${s.step_index}`, name: s.step_type, summary: String(s.tool_name || s.description || '').slice(0, 160) });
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

export class PerTurnSession extends EventEmitter {
  constructor({ kind, config, command, cwd, env, resumeSessionId = null, codexMcp = {}, agyAllowHubMcp = false, systemPrompt = '' }) {
    super();
    this.persistent = false;
    this.agyAllowHubMcp = agyAllowHubMcp; // pre-approve this hub's own MCP server (see buildAgyArgs)
    this.systemPrompt = systemPrompt;
    this.kind = kind; // 'codex' | 'antigravity'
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

  sendTurn(rawText) {
    this.busy = true;
    this.interrupted = false;
    const text =
      !this.sessionId && this.systemPrompt
        ? `<instructions>\n${this.systemPrompt}\n</instructions>\n\n${rawText}`
        : rawText;
    const state = { sessionId: this.sessionId, ok: false, error: null, usage: null, resultText: '', wroteText: false, seenSteps: new Set() };
    const args =
      this.kind === 'codex'
        ? buildCodexArgs(this.config, { resumeId: this.sessionId, ...this.codexMcp })
        : buildAgyArgs(this.config, text, { resumeId: this.sessionId, allowHubMcp: this.agyAllowHubMcp });
    const child = spawn(this.command.file, [...this.command.prefixArgs, ...args], {
      cwd: this.cwd,
      env: this.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child = child;
    child.stdin.on('error', () => {});
    if (this.kind === 'codex') child.stdin.end(text);
    else child.stdin.end();
    const emit = (name, payload) => this.emit(name, payload);
    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', (line) => {
      const t = line.trim();
      if (!t) return;
      let ev;
      try {
        ev = JSON.parse(t);
      } catch {
        this.emit('log', { stream: 'stdout', text: t.slice(0, 1000) });
        return;
      }
      if (this.kind === 'codex') parseCodex(ev, emit, state);
      else parseAgy(ev, emit, state);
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
      const failed = this.interrupted || errMsg || (!state.ok && (state.error || code !== 0));
      this.emit('turn_end', {
        ok: !failed,
        resultText: state.resultText,
        costUsd: 0,
        usage: state.usage,
        sessionId: this.sessionId,
        error: failed
          ? this.interrupted
            ? 'Interrupted by the human.'
            : errMsg || state.error || `${this.kind} exited with code ${code}: ${stderrTail.trim().split(/\r?\n/).slice(-1)[0] || ''}`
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
