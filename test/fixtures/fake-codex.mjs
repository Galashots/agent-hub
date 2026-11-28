#!/usr/bin/env node
// Fake `codex` binary for tests. Supports:
//   1. `codex login status` -> reports ChatGPT (or API key if FAKE_CODEX_LOGIN=api-key)
//   2. `codex app-server --stdio` -> JSON-RPC v2 long-lived server with interactive approvals,
//      live `turn/diff/updated`, `turn/interrupt`, and session resume.
//   3. `codex exec --json [resume <id>] -` -> legacy per-turn JSONL mode.
// Prompt triggers in app-server mode:
//   SLOW                  -> streams delta and waits 700 ms (or cancels on turn/interrupt)
//   NEED_APPROVAL: <cmd>  -> sends item/commandExecution/requestApproval
//   EDIT_FILE: <path>     -> sends item/fileChange/requestApproval + turn/diff/updated
import crypto from 'node:crypto';
import readline from 'node:readline';

const argv = process.argv.slice(2);

if (argv[0] === 'login' && argv[1] === 'status') {
  process.stdout.write(process.env.FAKE_CODEX_LOGIN === 'api-key' ? 'Logged in using an API key\n' : 'Logged in using ChatGPT\n');
  process.exit(0);
}

const off = argv.map((x) => /^mcp_servers\.([A-Za-z0-9_-]+)\.enabled=false$/.exec(x)?.[1]).filter(Boolean);
const hub = argv.some((x) => x.startsWith('mcp_servers.agent_hub_runner.command='));

if (argv[0] === 'app-server') {
  const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
  let threadId = null;
  let resumed = false;
  let hasInstructions = false;
  let me = 'unknown';
  let turnCounter = 0;
  let nextReqId = 100;
  let activeTurn = null;
  const pendingApproval = new Map();

  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', async (line) => {
    const t = line.trim();
    if (!t) return;
    let msg;
    try {
      msg = JSON.parse(t);
    } catch {
      return;
    }

    // Response from client to one of our reverse approval requests
    if (msg.id !== undefined && !msg.method) {
      const cb = pendingApproval.get(msg.id);
      if (cb) {
        pendingApproval.delete(msg.id);
        cb(msg.result || {});
      }
      return;
    }

    if (msg.method === 'initialize') {
      out({
        id: msg.id,
        result: {
          codexHome: process.cwd(),
          platformFamily: process.platform === 'win32' ? 'windows' : 'unix',
          platformOs: process.platform,
          userAgent: 'fake-codex-app-server/0.172.0',
        },
      });
      return;
    }

    if (msg.method === 'initialized') return;

    if (msg.method === 'thread/start') {
      threadId = crypto.randomUUID();
      resumed = false;
      const dev = String(msg.params?.developerInstructions || '');
      hasInstructions = dev.length > 0;
      me = /You are @([a-z0-9_-]+)/.exec(dev)?.[1] || 'unknown';
      out({
        id: msg.id,
        result: {
          approvalPolicy: msg.params?.approvalPolicy || 'untrusted',
          approvalsReviewer: {},
          cwd: msg.params?.cwd || process.cwd(),
          model: msg.params?.model || 'gpt-5-codex',
          modelProvider: 'openai',
          sandbox: { mode: msg.params?.sandbox || 'workspace-write' },
          thread: { id: threadId, cliVersion: '0.172.0', createdAt: Math.floor(Date.now() / 1000), cwd: process.cwd(), ephemeral: false, modelProvider: 'openai' },
        },
      });
      return;
    }

    if (msg.method === 'thread/resume') {
      threadId = msg.params?.threadId || crypto.randomUUID();
      resumed = true;
      hasInstructions = false;
      out({
        id: msg.id,
        result: {
          approvalPolicy: msg.params?.approvalPolicy || 'untrusted',
          approvalsReviewer: {},
          cwd: msg.params?.cwd || process.cwd(),
          model: msg.params?.model || 'gpt-5-codex',
          modelProvider: 'openai',
          sandbox: { mode: msg.params?.sandbox || 'workspace-write' },
          thread: { id: threadId, cliVersion: '0.172.0', createdAt: Math.floor(Date.now() / 1000), cwd: process.cwd(), ephemeral: false, modelProvider: 'openai' },
        },
      });
      return;
    }

    if (msg.method === 'turn/interrupt') {
      out({ id: msg.id, result: {} });
      if (activeTurn) {
        activeTurn.interrupted = true;
        if (activeTurn.timer) clearTimeout(activeTurn.timer);
        if (activeTurn.finish) activeTurn.finish('interrupted');
      }
      return;
    }

    if (msg.method === 'turn/start') {
      const turnId = `turn_${++turnCounter}`;
      const startedAt = Date.now();
      const inputText = (msg.params?.input || []).map((x) => x.text || '').join('\n');
      const turnNum = turnCounter;
      const effectiveResumed = resumed || turnNum > 1;
      const effectiveInstructions = turnNum === 1 ? hasInstructions : false;
      out({ id: msg.id, result: { turn: { id: turnId, items: [], status: 'inProgress' } } });
      out({ method: 'turn/started', params: { threadId, turn: { id: turnId, items: [], status: 'inProgress' } } });

      const turnState = { id: turnId, interrupted: false, timer: null, finish: null };
      activeTurn = turnState;

      const finish = (status = 'completed', replyText = '') => {
        if (activeTurn !== turnState) return;
        activeTurn = null;
        if (replyText) {
          out({ method: 'item/agentMessage/delta', params: { threadId, turnId, itemId: `msg_${turnId}`, delta: replyText } });
          out({ method: 'item/completed', params: { threadId, turnId, completedAtMs: Date.now(), item: { id: `msg_${turnId}`, type: 'agentMessage', text: replyText } } });
        }
        out({
          method: 'thread/tokenUsage/updated',
          params: {
            threadId,
            turnId,
            tokenUsage: {
              last: { inputTokens: 10, cachedInputTokens: 0, outputTokens: 5, reasoningOutputTokens: 0, totalTokens: 15 },
              total: { inputTokens: 10 * turnNum, cachedInputTokens: 0, outputTokens: 5 * turnNum, reasoningOutputTokens: 0, totalTokens: 15 * turnNum },
            },
          },
        });
        out({ method: 'turn/completed', params: { threadId, turn: { id: turnId, items: [], status } } });
      };
      turnState.finish = finish;

      const needCmd = /NEED_APPROVAL:\s*(.+)/i.exec(inputText);
      const editFile = /EDIT_FILE:\s*(\S+)/i.exec(inputText);
      const streamOut = /STREAM_OUTPUT:\s*(.+)/i.exec(inputText);

      if (streamOut) {
        const payload = streamOut[1].trim();
        const itemId = `cmd_${turnId}`;
        out({ method: 'item/started', params: { threadId, turnId, startedAtMs: Date.now(), item: { id: itemId, type: 'commandExecution', command: 'echo test', cwd: process.cwd(), status: 'inProgress' } } });
        out({ method: 'item/commandExecution/outputDelta', params: { threadId, turnId, itemId, delta: `line 1: ${payload}\n` } });
        out({ method: 'item/commandExecution/outputDelta', params: { threadId, turnId, itemId, delta: 'line 2: done\n' } });
        out({ method: 'item/completed', params: { threadId, turnId, completedAtMs: Date.now(), item: { id: itemId, type: 'commandExecution', command: 'echo test', exitCode: 0, status: 'completed', aggregatedOutput: `line 1: ${payload}\nline 2: done\n` } } });
        finish('completed', `Streamed command output for ${itemId}`);
        return;
      }

      if (needCmd) {
        const command = needCmd[1].trim();
        const itemId = `cmd_${turnId}`;
        out({ method: 'item/started', params: { threadId, turnId, startedAtMs: Date.now(), item: { id: itemId, type: 'commandExecution', command, cwd: process.cwd(), status: 'inProgress' } } });
        const reqId = nextReqId++;
        pendingApproval.set(reqId, (res) => {
          const dec = res.decision || 'decline';
          const ok = dec === 'accept' || dec === 'acceptForSession';
          out({ method: 'item/completed', params: { threadId, turnId, completedAtMs: Date.now(), item: { id: itemId, type: 'commandExecution', command, exitCode: ok ? 0 : 1, status: ok ? 'completed' : 'declined', aggregatedOutput: ok ? 'ran ok' : 'denied' } } });
          finish(
            dec === 'cancel' ? 'interrupted' : 'completed',
            ok ? `Codex approved (${dec}) and ran \`${command}\`` : `Codex declined \`${command}\` (${dec})`,
          );
        });
        out({
          id: reqId,
          method: 'item/commandExecution/requestApproval',
          params: { threadId, turnId, itemId, command, cwd: process.cwd(), reason: 'Needs owner approval', startedAtMs: Date.now() },
        });
        return;
      }

      if (editFile) {
        const filePath = editFile[1].trim();
        const itemId = `fc_${turnId}`;
        out({ method: 'item/started', params: { threadId, turnId, startedAtMs: Date.now(), item: { id: itemId, type: 'fileChange', changes: [{ path: filePath, kind: 'update' }], status: 'inProgress' } } });
        const reqId = nextReqId++;
        pendingApproval.set(reqId, (res) => {
          const dec = res.decision || 'decline';
          const ok = dec === 'accept' || dec === 'acceptForSession';
          if (ok) {
            const diff = `diff --git a/${filePath} b/${filePath}\n--- a/${filePath}\n+++ b/${filePath}\n@@ -1,1 +1,2 @@\n line1\n+added by codex\n`;
            out({ method: 'turn/diff/updated', params: { threadId, turnId, diff } });
          }
          out({ method: 'item/completed', params: { threadId, turnId, completedAtMs: Date.now(), item: { id: itemId, type: 'fileChange', changes: [{ path: filePath, kind: 'update' }], status: ok ? 'completed' : 'declined' } } });
          finish('completed', ok ? `Edited ${filePath} (${dec})` : `Declined edit to ${filePath}`);
        });
        out({
          id: reqId,
          method: 'item/fileChange/requestApproval',
          params: { threadId, turnId, itemId, grantRoot: filePath, reason: 'Approve file edit', startedAtMs: Date.now() },
        });
        return;
      }

      if (inputText.includes('SLOW')) {
        out({ method: 'item/agentMessage/delta', params: { threadId, turnId, itemId: `msg_${turnId}`, delta: 'working... ' } });
        turnState.timer = setTimeout(() => {
          const text = `codex-app-server resumed=${effectiveResumed} instructions=${effectiveInstructions} me=${me} off=${off.join(',') || '-'} hub=${hub} window=${startedAt}-${Date.now()}`;
          finish('completed', text);
        }, 700);
        return;
      }

      const text = `codex-app-server resumed=${effectiveResumed} instructions=${effectiveInstructions} me=${me} off=${off.join(',') || '-'} hub=${hub} window=${startedAt}-${Date.now()}`;
      finish('completed', text);
    }
  });
  rl.on('close', () => process.exit(0));
} else {
  // Legacy `codex exec --json [resume <id>] -`
  const resumeIdx = argv.indexOf('resume');
  const threadId = resumeIdx >= 0 ? argv[argv.length - 2] : crypto.randomUUID();
  let input = '';
  process.stdin.on('data', (d) => (input += d));
  process.stdin.on('end', async () => {
    const startedAt = Date.now();
    if (input.includes('SLOW')) await new Promise((r) => setTimeout(r, 700));
    const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
    out({ type: 'thread.started', thread_id: threadId });
    out({ type: 'turn.started' });
    const hasInstructions = input.includes('<instructions>');
    const me = /You are @([a-z0-9_-]+)/.exec(input)?.[1] || 'unknown';
    const text = `codex-fake resumed=${resumeIdx >= 0} instructions=${hasInstructions} me=${me} off=${off.join(',') || '-'} hub=${hub} window=${startedAt}-${Date.now()}`;
    out({ type: 'item.completed', item: { id: 'item_1', type: 'agent_message', text } });
    process.stdout.write(`${JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 3, output_tokens: 2 } })}\n`, () => process.exit(0));
  });
}
