#!/usr/bin/env node
// Fake `claude -p --input-format stream-json --output-format stream-json` for deterministic tests.
// Mirrors the event shapes of Claude Code 2.1.331 (system/init, stream_event deltas, assistant/user
// messages, control_request can_use_tool, result). Triggers in the user text:
//   NEED_APPROVAL: <cmd>   -> asks permission for Bash(<cmd>), then reports allow/deny
//   SLOW                   -> streams slowly so the test can interrupt
//   MENTION: <agent>       -> replies "Handing over to @<agent>"
//   anything else          -> "Echo (<model>/<mode>): <last line>"
import crypto from 'node:crypto';
import fs from 'node:fs';
import readline from 'node:readline';

const argv = process.argv.slice(2);
if (process.env.FAKE_CLAUDE_ARGS_FILE) {
  fs.appendFileSync(process.env.FAKE_CLAUDE_ARGS_FILE, `${JSON.stringify({ argv, cwd: process.cwd(), hasHostVar: Boolean(process.env.CLAUDECODE) })}\n`);
}
const flag = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : null;
};
const model = flag('--model') || 'default';
const mode = flag('--permission-mode') || 'default';
const sessionId = flag('--resume') || crypto.randomUUID();
let initSent = false;
let pending = null; // { requestId, resolve }
let interrupted = false;
let n = 0;

const out = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function init() {
  if (initSent) return;
  initSent = true;
  out({ type: 'system', subtype: 'init', cwd: process.cwd(), session_id: sessionId, model, permissionMode: mode, tools: ['Bash', 'Read'] });
}

async function streamText(text, delayMs = 0) {
  n += 1;
  const id = `msg_fake_${n}`;
  out({ type: 'stream_event', event: { type: 'message_start', message: { id, role: 'assistant', content: [] } }, session_id: sessionId });
  out({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }, session_id: sessionId });
  for (const w of text.split(/(?<= )/)) {
    if (interrupted) return false;
    out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: w } }, session_id: sessionId });
    if (delayMs) await sleep(delayMs);
  }
  out({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 }, session_id: sessionId });
  out({ type: 'assistant', message: { id, role: 'assistant', content: [{ type: 'text', text }] }, session_id: sessionId });
  return true;
}

function result(text, isError = false) {
  out({ type: 'result', subtype: isError ? 'error_during_execution' : 'success', is_error: isError, result: text, session_id: sessionId, total_cost_usd: 0.0012, usage: { input_tokens: 12, output_tokens: 7 }, permission_denials: [] });
}

async function handleTurn(fullText) {
  if (process.env.FAKE_CLAUDE_PROMPTS_FILE) fs.appendFileSync(process.env.FAKE_CLAUDE_PROMPTS_FILE, `${JSON.stringify({ text: fullText })}\n`);
  // Act only on the new message (and its thread root), not on directives quoted in room context.
  const idx = fullText.search(/This is a reply in the thread started by:|New message for you:/);
  const text = idx >= 0 ? fullText.slice(idx) : fullText;
  init();
  interrupted = false;
  const lastLine = text.split(/\r?\n/).filter(Boolean).slice(-1)[0] || '';
  const editFile = /EDIT_FILE:\s*(\S+)/i.exec(text);
  if (editFile) {
    n += 1;
    const toolId = `toolu_edit_${n}`;
    const filePath = editFile[1].trim();
    const input = { file_path: filePath, old_string: 'a', new_string: 'b' };
    out({ type: 'assistant', message: { id: `msg_fake_${n}`, role: 'assistant', content: [{ type: 'tool_use', id: toolId, name: 'Edit', input }] }, session_id: sessionId });
    const requestId = crypto.randomUUID();
    const decision = await new Promise((resolve) => {
      pending = { requestId, resolve };
      out({
        type: 'control_request',
        request_id: requestId,
        request: {
          subtype: 'can_use_tool',
          tool_name: 'Edit',
          display_name: 'Edit',
          input,
          permission_suggestions: [],
          decision_reason: 'Approve file edit',
          tool_use_id: toolId,
        },
      });
    });
    if (decision.behavior === 'allow') {
      out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolId, content: `edited ${filePath}`, is_error: false }] }, session_id: sessionId });
      await streamText(`Edited ${filePath}.`);
      return result('ok');
    }
    out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolId, content: decision.message || 'denied', is_error: true }] }, session_id: sessionId });
    await streamText(`Edit denied: ${decision.message || 'no reason'}`);
    return result('ok');
  }
  const approval = /NEED_APPROVAL:\s*(.+)$/m.exec(text);
  if (approval) {
    n += 1;
    const toolId = `toolu_fake_${n}`;
    const input = { command: approval[1].trim(), description: 'fake command' };
    out({ type: 'assistant', message: { id: `msg_fake_${n}`, role: 'assistant', content: [{ type: 'tool_use', id: toolId, name: 'Bash', input }] }, session_id: sessionId });
    const requestId = crypto.randomUUID();
    const decision = await new Promise((resolve) => {
      pending = { requestId, resolve };
      out({
        type: 'control_request',
        request_id: requestId,
        request: {
          subtype: 'can_use_tool',
          tool_name: 'Bash',
          display_name: 'Bash',
          input,
          permission_suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: input.command }], behavior: 'allow', destination: 'localSettings' }],
          decision_reason: 'This command requires approval',
          tool_use_id: toolId,
        },
      });
    });
    if (decision.behavior === 'allow') {
      out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolId, content: `ran: ${input.command}`, is_error: false }] }, session_id: sessionId });
      const always = Array.isArray(decision.updatedPermissions) ? ' (always)' : '';
      await streamText(`Approved${always} and ran \`${input.command}\`.`);
      return result('ok');
    }
    out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolId, content: decision.message || 'denied', is_error: true }] }, session_id: sessionId });
    if (decision.interrupt) return result('interrupted', true);
    await streamText(`Permission denied: ${decision.message || 'no reason'}`);
    return result('ok');
  }
  if (/SLOW/.test(text)) {
    const handOff = /MENTION:\s*@?([a-z][a-z0-9_-]*)/.exec(text)?.[1];
    const finished = await streamText('one two three four five six seven eight nine ten eleven twelve' + (handOff ? ` over to @${handOff}` : ''), 150);
    return finished ? result('ok') : result('Request interrupted by user', true);
  }
  const pingpong = /PINGPONG:\s*([a-z0-9_\- ]+)/.exec(text);
  if (pingpong) {
    const me = /You are @([a-z0-9_-]+)/.exec(flag('--append-system-prompt') || '')?.[1];
    const other = pingpong[1].trim().split(/\s+/).find((id) => id !== me);
    await streamText(`Your turn @${other}.`);
    return result('ok');
  }
  const mention = /MENTION:\s*@?([a-z][a-z0-9_-]*)/.exec(text);
  if (mention) {
    await streamText(`Handing over to @${mention[1]} for review.`);
    return result('ok');
  }
  // Drop "@" so an echo never re-mentions anyone (that would start agent-to-agent hops in tests).
  await streamText(`Echo (${model}/${mode}): ${lastLine.replace(/@/g, '').slice(0, 120)}`);
  return result('ok');
}

let chain = Promise.resolve();
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.type === 'control_response' && pending && msg.response?.request_id === pending.requestId) {
    const p = pending;
    pending = null;
    p.resolve(msg.response.response || {});
    return;
  }
  if (msg.type === 'control_request' && msg.request?.subtype === 'interrupt') {
    interrupted = true;
    out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id } });
    return;
  }
  if (msg.type === 'user') {
    const content = msg.message?.content;
    const text = typeof content === 'string' ? content : (content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
    chain = chain.then(() => handleTurn(text));
  }
});
rl.on('close', () => chain.then(() => process.exit(0)));
