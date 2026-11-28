#!/usr/bin/env node
// Fake Agent Client Protocol (ACP v1) stdio agent for tests (exercises omp acp, agy acp, and generic acp).
// Speaks JSON-RPC 2.0 over NDJSON stdio:
//   initialize, session/new, session/resume, session/set_mode, session/prompt, session/cancel
//   session/update (agent_message_chunk, tool_call, tool_call_update + diff), session/request_permission
// Prompt triggers:
//   NEED_APPROVAL: <cmd> -> sends session/request_permission (execute)
//   EDIT_FILE: <path>    -> emits tool_call_update with diff block
//   SLOW                 -> streams chunk and waits 700 ms (interruptible via session/cancel)
import crypto from 'node:crypto';
import path from 'node:path';
import readline from 'node:readline';

const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
let sessionId = null;
let resumed = false;
let currentMode = 'ask';
let nextReqId = 500;
let activePrompt = null;
const pendingPerm = new Map();

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const t = line.trim();
  if (!t) return;
  let msg;
  try {
    msg = JSON.parse(t);
  } catch {
    return;
  }

  // Client response to our reverse session/request_permission
  if (msg.id !== undefined && !msg.method) {
    const cb = pendingPerm.get(msg.id);
    if (cb) {
      pendingPerm.delete(msg.id);
      cb(msg.result || {});
    }
    return;
  }

  if (msg.method === 'initialize') {
    out({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: 'fake-acp', version: '1.0.0' },
        agentCapabilities: {
          loadSession: true,
          sessionCapabilities: { resume: {} },
          promptCapabilities: { embeddedContext: true },
        },
      },
    });
    return;
  }

  if (msg.method === 'session/new') {
    sessionId = `acp_${crypto.randomUUID().slice(0, 8)}`;
    resumed = false;
    out({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessionId,
        modes: {
          currentModeId: currentMode,
          availableModes: [
            { id: 'ask', name: 'Ask' },
            { id: 'plan', name: 'Plan' },
            { id: 'accept-edits', name: 'Accept Edits' },
          ],
        },
      },
    });
    return;
  }

  if (msg.method === 'session/resume' || msg.method === 'session/load') {
    sessionId = msg.params?.sessionId || `acp_${crypto.randomUUID().slice(0, 8)}`;
    resumed = true;
    out({ jsonrpc: '2.0', id: msg.id, result: { sessionId } });
    return;
  }

  if (msg.method === 'session/set_mode') {
    currentMode = msg.params?.modeId || currentMode;
    out({ jsonrpc: '2.0', id: msg.id, result: {} });
    return;
  }

  if (msg.method === 'session/cancel') {
    if (activePrompt) {
      if (activePrompt.timer) clearTimeout(activePrompt.timer);
      const p = activePrompt;
      activePrompt = null;
      out({ jsonrpc: '2.0', id: p.id, result: { stopReason: 'cancelled' } });
    }
    return;
  }

  if (msg.method === 'session/prompt') {
    const promptText = (msg.params?.prompt || []).map((b) => b.text || '').join('\n');
    const promptState = { id: msg.id, timer: null };
    activePrompt = promptState;

    const sendChunk = (text) => {
      out({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
        },
      });
    };

    const done = (text, stopReason = 'end_turn') => {
      if (activePrompt !== promptState) return;
      activePrompt = null;
      if (text) sendChunk(text);
      out({ jsonrpc: '2.0', id: msg.id, result: { stopReason } });
    };

    const needCmd = /NEED_APPROVAL:\s*(.+)/i.exec(promptText);
    const needEdit = /NEED_EDIT_APPROVAL:\s*(\S+)/i.exec(promptText);
    const editFile = /EDIT_FILE:\s*(\S+)/i.exec(promptText);

    if (needEdit) {
      const p = needEdit[1].trim();
      const toolCallId = `tc_edit_apr_${Date.now()}`;
      out({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId,
          update: { sessionUpdate: 'tool_call', toolCallId, title: `Edit ${p}`, kind: 'edit', locations: [{ path: p }] },
        },
      });
      const reqId = nextReqId++;
      pendingPerm.set(reqId, (res) => {
        const oc = res.outcome || {};
        const selected = oc.outcome === 'selected' ? oc.optionId : null;
        const ok = selected === 'opt_allow_once' || selected === 'opt_allow_always';
        out({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId,
            update: { sessionUpdate: 'tool_call_update', toolCallId, status: ok ? 'completed' : 'failed', content: [{ type: 'text', text: ok ? 'edited' : 'denied' }] },
          },
        });
        done(ok ? `ACP edited ${p}` : `ACP edit denied ${p}`);
      });
      out({
        jsonrpc: '2.0',
        id: reqId,
        method: 'session/request_permission',
        params: {
          sessionId,
          toolCall: { toolCallId, title: `Edit ${p}`, kind: 'edit', locations: [{ path: p }] },
          options: [
            { optionId: 'opt_allow_once', name: 'Allow once', kind: 'allow_once' },
            { optionId: 'opt_reject_once', name: 'Reject', kind: 'reject_once' },
          ],
        },
      });
      return;
    }

    if (needCmd) {
      const command = needCmd[1].trim();
      const toolCallId = `tc_${Date.now()}`;
      out({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId,
          update: { sessionUpdate: 'tool_call', toolCallId, title: `Run ${command}`, kind: 'execute', rawInput: { command } },
        },
      });
      const reqId = nextReqId++;
      pendingPerm.set(reqId, (res) => {
        const oc = res.outcome || {};
        const selected = oc.outcome === 'selected' ? oc.optionId : null;
        const ok = selected === 'opt_allow_once' || selected === 'opt_allow_always';
        out({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId,
            update: { sessionUpdate: 'tool_call_update', toolCallId, status: ok ? 'completed' : 'failed', content: [{ type: 'text', text: ok ? 'ok' : 'denied' }] },
          },
        });
        if (oc.outcome === 'cancelled') {
          done('', 'cancelled');
        } else {
          done(ok ? `ACP approved (${selected}) and ran \`${command}\`` : `ACP rejected \`${command}\` (${selected || 'cancelled'})`);
        }
      });
      out({
        jsonrpc: '2.0',
        id: reqId,
        method: 'session/request_permission',
        params: {
          sessionId,
          toolCall: { toolCallId, title: `Run ${command}`, kind: 'execute', rawInput: { command } },
          options: [
            { optionId: 'opt_allow_once', name: 'Allow once', kind: 'allow_once' },
            { optionId: 'opt_allow_always', name: 'Always allow', kind: 'allow_always' },
            { optionId: 'opt_reject_once', name: 'Reject', kind: 'reject_once' },
          ],
        },
      });
      return;
    }

    if (editFile) {
      const p = editFile[1].trim();
      const toolCallId = `tc_edit_${Date.now()}`;
      out({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId,
          update: { sessionUpdate: 'tool_call', toolCallId, title: `Edit ${p}`, kind: 'edit', locations: [{ path: p }] },
        },
      });
      out({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId,
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId,
            status: 'completed',
            content: [{ type: 'diff', path: p, oldText: 'old line', newText: 'new line by acp' }],
          },
        },
      });
      done(`ACP edited ${p}`);
      return;
    }

    if (promptText.includes('SLOW')) {
      sendChunk('acp-working... ');
      promptState.timer = setTimeout(() => done('acp-finished'), 700);
      return;
    }

    const ompDir = process.env.PI_CODING_AGENT_DIR ? path.basename(process.env.PI_CODING_AGENT_DIR) : '-';
    done(`acp-fake resumed=${resumed} mode=${currentMode} ompDir=${ompDir} argv=${process.argv.slice(2).join(',') || '-'}`);
  }
});
rl.on('close', () => process.exit(0));
