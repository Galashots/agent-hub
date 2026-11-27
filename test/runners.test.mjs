import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildClaudeArgs, claudePermissionMode } from '../src/runners/adapters/claude.mjs';
import { buildAgyArgs, buildCodexArgs, codexUserMcpServers } from '../src/runners/adapters/per-turn.mjs';
import { buildChildEnv, resolveCommand } from '../src/runners/env.mjs';
import { looksLikeSecret, normalizeAgentConfig } from '../src/runners/schema.mjs';
import { createHubServer } from '../src/server.mjs';
import { startMockAnthropic } from './fixtures/mock-anthropic.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FAKE_CLAUDE = path.join(__dirname, 'fixtures', 'fake-claude.mjs');
const TOKEN = 'ahub_test_token_runner_0123456789abcdef0123456789';

// ---------------- Unit: schema ----------------

test('normalizeAgentConfig applies defaults and validates per-provider options', () => {
  const c = normalizeAgentConfig({ id: 'CC', provider: 'claude' });
  assert.equal(c.id, 'cc');
  assert.equal(c.approvalMode, 'ask');
  assert.equal(c.speed, 'standard');
  assert.equal(c.context, 'default');
  assert.equal(c.hubTools, true);
  assert.equal(c.inheritUserMcp, false);
  assert.deepEqual(c.channels, []);

  assert.throws(() => normalizeAgentConfig({ id: 'x', provider: 'claude', effort: 'ludicrous' }), /invalid effort/);
  assert.throws(() => normalizeAgentConfig({ id: 'human' }), /reserved/);
  assert.throws(() => normalizeAgentConfig({ id: '9lives' }), /id must be/);
  assert.throws(() => normalizeAgentConfig({ id: 'cx', provider: 'codex', approvalMode: 'ask' }), /invalid approvalMode/);
  assert.throws(() => normalizeAgentConfig({ id: 'byo', provider: 'openai-compat', model: 'm' }), /baseUrl/);
  assert.equal(normalizeAgentConfig({ id: 'byo', provider: 'openai-compat', model: 'm', baseUrl: 'http://127.0.0.1:1234/v1' }).approvalMode, 'read-only');
  assert.throws(() => normalizeAgentConfig({ id: 'a', autocompact: 5000 }), /autocompact/);
  assert.equal(normalizeAgentConfig({ id: 'a', autocompact: 200000 }).autocompact, 200000);
});

test('normalizeAgentConfig refuses secrets and gates yolo behind explicit confirmation', () => {
  assert.equal(looksLikeSecret('sk-ant-api03-abcdefghijklmnopqrstuvwxyz'), true);
  assert.equal(looksLikeSecret('claude-opus-5-5'), false);
  assert.throws(() => normalizeAgentConfig({ id: 'a', systemPrompt: 'use key sk-ant-api03-abcdefghijklmnopqrstuvwx' }), /looks like a secret/);
  assert.throws(() => normalizeAgentConfig({ id: 'a', apiKeyEnv: 'sk-live-123' }), /apiKeyEnv must be an environment variable NAME/);
  assert.throws(() => normalizeAgentConfig({ id: 'a', env: { MY_API_KEY: 'whatever' } }), /looks like a credential/);
  assert.throws(() => normalizeAgentConfig({ id: 'a', env: { AGENT_HUB_TOKEN: 'x' } }), /cannot be overridden/);
  assert.throws(() => normalizeAgentConfig({ id: 'a', approvalMode: 'yolo' }), /confirmYolo/);
  const yolo = normalizeAgentConfig({ id: 'a', approvalMode: 'yolo', confirmYolo: true });
  assert.equal(yolo.approvalMode, 'yolo');
  // Re-saving an agent that is already yolo does not need the confirmation again.
  assert.equal(normalizeAgentConfig({ model: 'opus' }, yolo).approvalMode, 'yolo');
  assert.throws(() => normalizeAgentConfig({ id: 'b' }, yolo), /id cannot be changed/);
});

// ---------------- Unit: argument building ----------------

test('buildClaudeArgs maps approval mode, model, effort, speed, context and hub tools', () => {
  assert.equal(claudePermissionMode('ask'), 'default');
  assert.equal(claudePermissionMode('auto-edits'), 'acceptEdits');
  assert.equal(claudePermissionMode('read-only'), 'dontAsk');
  assert.equal(claudePermissionMode('yolo'), 'bypassPermissions');

  const base = normalizeAgentConfig({ id: 'cc', model: 'opus', effort: 'high', context: '1m', speed: 'fast', autocompact: 300000 });
  const args = buildClaudeArgs(base, { mcpConfigFile: 'E:/x/mcp.json', systemPrompt: 'be brief', resumeSessionId: 'abc' });
  const after = (flag) => args[args.indexOf(flag) + 1];
  assert.ok(args.includes('-p'));
  assert.equal(after('--input-format'), 'stream-json');
  assert.equal(after('--output-format'), 'stream-json');
  assert.equal(after('--permission-prompt-tool'), 'stdio', 'approvals only reach the host with the stdio prompt tool');
  assert.equal(after('--permission-mode'), 'default');
  assert.equal(after('--model'), 'opus[1m]');
  assert.equal(after('--effort'), 'high');
  assert.deepEqual(JSON.parse(after('--settings')), { fastMode: true, fastModePerSessionOptIn: true });
  assert.equal(after('--autocompact'), '300000');
  assert.equal(after('--append-system-prompt'), 'be brief');
  assert.equal(after('--mcp-config'), 'E:/x/mcp.json');
  assert.ok(args.includes('--strict-mcp-config'));
  assert.match(after('--allowedTools'), /mcp__agent-hub/);
  assert.equal(after('--resume'), 'abc');
  assert.ok(!args.includes('--allow-dangerously-skip-permissions'));

  const yolo = buildClaudeArgs(normalizeAgentConfig({ id: 'y', approvalMode: 'yolo', confirmYolo: true, inheritUserMcp: true }));
  assert.ok(yolo.includes('--allow-dangerously-skip-permissions'));
  assert.equal(yolo[yolo.indexOf('--permission-mode') + 1], 'bypassPermissions');
  assert.ok(!yolo.includes('--strict-mcp-config'));
  assert.ok(!yolo.includes('--model'));
});

test('codex and antigravity args follow their CLIs (verified flags)', () => {
  const cx = buildCodexArgs(normalizeAgentConfig({ id: 'cx', provider: 'codex', model: 'gpt-x', effort: 'high', approvalMode: 'auto-edits' }));
  assert.deepEqual(cx.slice(0, 3), ['exec', '--json', '--skip-git-repo-check']);
  assert.ok(cx.includes('model_reasoning_effort="high"'));
  assert.ok(cx.includes('sandbox_mode="workspace-write"'));
  assert.equal(cx[cx.length - 1], '-');
  const cxResume = buildCodexArgs(normalizeAgentConfig({ id: 'cx', provider: 'codex' }), { resumeId: 'thread-1' });
  assert.deepEqual(cxResume.slice(0, 2), ['exec', 'resume']);
  assert.equal(cxResume[cxResume.length - 2], 'thread-1');

  const toml = `model = "x"\n[mcp_servers.agent-hub]\ncommand = 'node'\n[mcp_servers.agent-hub.env]\nA = "1"\n[mcp_servers."quoted name"]\n[mcp_servers.context7]\n[profiles.fast]\n`;
  assert.deepEqual(codexUserMcpServers(toml), ['agent-hub', 'quoted name', 'context7']);
  const isolated = buildCodexArgs(normalizeAgentConfig({ id: 'cx', provider: 'codex' }), {
    disableMcp: ['agent-hub', 'quoted name'],
    hubMcp: { command: 'C:\\node.exe', args: ['E:\\hub\\mcp-stdio.mjs', '--agent', 'cx'] },
  });
  assert.ok(isolated.includes('mcp_servers.agent-hub.enabled=false'));
  assert.ok(!isolated.some((a) => a.includes('quoted name')), 'names that are not bare keys are skipped, never injected');
  assert.ok(isolated.includes("mcp_servers.agent_hub_runner.command='C:\\node.exe'"));
  assert.ok(isolated.includes("mcp_servers.agent_hub_runner.args=['E:\\hub\\mcp-stdio.mjs', '--agent', 'cx']"));

  const agy = buildAgyArgs(normalizeAgentConfig({ id: 'ag', provider: 'antigravity', approvalMode: 'plan', effort: 'low' }), 'hello', { resumeId: 'conv-9' });
  assert.deepEqual(agy.slice(0, 4), ['-p', 'hello', '--output-format', 'stream-json']);
  assert.equal(agy[agy.indexOf('--conversation') + 1], 'conv-9');
  assert.equal(agy[agy.indexOf('--mode') + 1], 'plan');
});

// ---------------- Unit: child env & command resolution ----------------

test('buildChildEnv strips host-session vars only when nested inside an agent host', () => {
  const nested = buildChildEnv(
    { EXTRA: '1' },
    {
      PATH: '/bin',
      CLAUDECODE: '1',
      CLAUDE_CODE_ENTRYPOINT: 'desktop',
      CLAUDE_CODE_SESSION_ID: 's',
      CLAUDE_CODE_USE_BEDROCK: '1',
      CLAUDE_AGENT_SDK_VERSION: '9',
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:9/host-proxy',
      HOME: '/home/x',
    },
  );
  assert.equal(nested.CLAUDECODE, undefined);
  assert.equal(nested.CLAUDE_CODE_SESSION_ID, undefined);
  assert.equal(nested.CLAUDE_AGENT_SDK_VERSION, undefined);
  assert.equal(nested.ANTHROPIC_BASE_URL, undefined);
  assert.equal(nested.CLAUDE_CODE_USE_BEDROCK, '1', 'user provider selection survives');
  assert.equal(nested.HOME, '/home/x');
  assert.equal(nested.EXTRA, '1');

  const standalone = buildChildEnv({}, { PATH: '/bin', ANTHROPIC_BASE_URL: 'https://gateway.example', CLAUDE_CODE_SESSION_ID: 'mine' });
  assert.equal(standalone.ANTHROPIC_BASE_URL, 'https://gateway.example');
  assert.equal(standalone.CLAUDE_CODE_SESSION_ID, 'mine');
});

test('resolveCommand finds absolute executables and refuses unknown names', () => {
  const node = resolveCommand(process.execPath);
  assert.equal(node.file, process.execPath);
  assert.equal(resolveCommand('definitely-not-a-real-cli-xyz', { env: { PATH: os.tmpdir() } }), null);
});

// ---------------- E2E: managed agent through HTTP + SSE with the fake CLI ----------------

function sseCollector(url) {
  const events = [];
  const waiters = [];
  const ac = new AbortController();
  const ready = (async () => {
    const res = await fetch(`${url}/events`, { headers: { Authorization: `Bearer ${TOKEN}` }, signal: ac.signal });
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let idx;
          while ((idx = buf.indexOf('\n\n')) !== -1) {
            const chunk = buf.slice(0, idx);
            buf = buf.slice(idx + 2);
            const ev = /^event: (.+)$/m.exec(chunk)?.[1];
            const data = /^data: (.+)$/m.exec(chunk)?.[1];
            if (!ev || !data) continue;
            const item = { event: ev, data: JSON.parse(data) };
            events.push(item);
            for (const w of [...waiters]) {
              if (w.pred(item)) {
                waiters.splice(waiters.indexOf(w), 1);
                w.resolve(item);
              }
            }
          }
        }
      } catch {
        /* aborted */
      }
    })();
  })();
  return {
    events,
    ready,
    close: () => ac.abort(),
    waitFor(pred, timeoutMs = 15000, label = 'event') {
      const hit = events.find(pred);
      if (hit) return Promise.resolve(hit);
      return new Promise((resolve, reject) => {
        const w = { pred, resolve };
        waiters.push(w);
        setTimeout(() => {
          const i = waiters.indexOf(w);
          if (i >= 0) {
            waiters.splice(i, 1);
            reject(new Error(`timed out waiting for ${label}; saw: ${events.map((e) => e.event).slice(-15).join(', ')}`));
          }
        }, timeoutMs).unref?.();
      });
    },
  };
}

async function startHub(extra = {}) {
  const base = process.env.AGENT_HUB_TEST_TMP || os.tmpdir();
  const tmpDir = fs.mkdtempSync(path.join(base, 'ahub-runner-'));
  const hub = createHubServer({ host: '127.0.0.1', port: 0, dataDir: tmpDir, token: TOKEN, seed: true, bridgeEnabled: false, ...extra });
  const { url } = await hub.listen();
  const headers = { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' };
  const call = async (method, p, body) => {
    const res = await fetch(`${url}${p}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json };
  };
  return { hub, url, call, tmpDir, cleanup: async () => { await hub.close(); fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } };
}

test('E2E: managed Claude agent streams, asks for approval, can be interrupted, and hands off with a hop limit', async () => {
  const base = process.env.AGENT_HUB_TEST_TMP || os.tmpdir();
  const scratch = fs.mkdtempSync(path.join(base, 'ahub-fake-'));
  const argsFile = path.join(scratch, 'args.jsonl');
  const promptsFile = path.join(scratch, 'prompts.jsonl');
  const runnerEnv = { ...process.env, CLAUDECODE: '1', FAKE_CLAUDE_ARGS_FILE: argsFile, FAKE_CLAUDE_PROMPTS_FILE: promptsFile };
  const { url, call, cleanup } = await startHub({ runnerEnv, runnerMaxHops: 3 });
  const sse = sseCollector(url);
  await sse.ready;
  const fakeCmd = [process.execPath, FAKE_CLAUDE];
  const lastMessageFrom = async (sender) => {
    const r = await call('GET', `/api/messages?channel=general&sender=${sender}&limit=1&mark_read=false`);
    return r.json.messages[r.json.messages.length - 1];
  };
  try {
    // Providers are described with capability metadata.
    const prov = await call('GET', '/api/runner/providers');
    assert.equal(prov.status, 200);
    assert.ok(prov.json.providers.some((p) => p.id === 'claude' && p.interactiveApprovals === true));
    assert.ok(prov.json.approvalModes.ask);

    // Validation errors come back as 400 and nothing is stored.
    assert.equal((await call('POST', '/api/runner/agents', { id: 'bad', systemPrompt: 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz' })).status, 400);
    assert.equal((await call('POST', '/api/runner/agents', { id: 'openai' })).status, 400, 'alias ids are refused');

    const created = await call('POST', '/api/runner/agents', {
      id: 'cc',
      display_name: 'Claude (managed)',
      provider: 'claude',
      command: fakeCmd,
      model: 'opus',
      effort: 'high',
      approvalMode: 'ask',
      hubTools: false,
      contextMessages: 5,
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    assert.equal((await call('POST', '/api/runner/agents', { id: 'cc', command: fakeCmd })).status, 409);
    const agents = await call('GET', '/api/agents');
    const row = agents.json.agents.find((a) => a.id === 'cc');
    assert.equal(row.metadata.managed, true);
    assert.equal(row.client, 'agent-hub');

    // Memory notes are injected into the next turn.
    assert.equal((await call('POST', '/api/runner/agents/cc/memory', { content: 'Prefer pnpm over npm in this repo' })).status, 201);

    // 1. @mention -> streamed reply posted as one message, threaded to the trigger.
    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: 'context line before the ask' });
    const trig = await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@cc hello managed world' });
    const trigSeq = trig.json.message.seq;
    const started = await sse.waitFor((e) => e.event === 'run_started' && e.data.run.agent === 'cc', 15000, 'run_started');
    await sse.waitFor((e) => e.event === 'run_delta' && e.data.run_id === started.data.run.run_id, 15000, 'run_delta');
    const fin = await sse.waitFor((e) => e.event === 'run_finished' && e.data.run_id === started.data.run.run_id, 15000, 'run_finished');
    assert.equal(fin.data.status, 'done');
    let reply = await lastMessageFrom('cc');
    assert.equal(reply.seq, fin.data.message_seq);
    assert.equal(reply.reply_to, trigSeq);
    assert.match(reply.body, /^Echo \(opus\/default\):/);
    assert.equal(reply.meta.managed, true);
    assert.equal(reply.meta.status, 'done');
    assert.ok(reply.meta.cost_usd > 0);

    const firstArgs = JSON.parse(fs.readFileSync(argsFile, 'utf8').trim().split('\n')[0]);
    const after = (flag) => firstArgs.argv[firstArgs.argv.indexOf(flag) + 1];
    assert.equal(after('--permission-prompt-tool'), 'stdio');
    assert.equal(after('--model'), 'opus');
    assert.equal(after('--effort'), 'high');
    assert.equal(firstArgs.hasHostVar, false, 'host session variables must not leak into the child');
    const firstPrompt = JSON.parse(fs.readFileSync(promptsFile, 'utf8').trim().split('\n')[0]).text;
    assert.match(firstPrompt, /Prefer pnpm over npm/);
    assert.match(firstPrompt, /context line before the ask/);
    assert.match(firstPrompt, /New message for you:\n\[#general\] @human/);

    // 2. Approval: allow always (session scoped).
    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@cc NEED_APPROVAL: npm run build' });
    const req1 = await sse.waitFor((e) => e.event === 'approval_requested', 15000, 'approval_requested');
    assert.equal(req1.data.approval.tool_name, 'Bash');
    assert.equal(req1.data.approval.summary, 'npm run build');
    assert.equal(req1.data.approval.can_always, true);
    const live = await call('GET', '/api/runner/live');
    assert.equal(live.json.runs.length, 1);
    assert.equal(live.json.runs[0].status, 'awaiting_approval');
    const pending = await call('GET', '/api/runner/approvals');
    assert.equal(pending.json.approvals.length, 1);
    assert.equal((await call('POST', `/api/runner/approvals/${req1.data.approval.id}`, { decision: 'maybe' })).status, 400);
    const dec = await call('POST', `/api/runner/approvals/${req1.data.approval.id}`, { decision: 'allow_always' });
    assert.equal(dec.status, 200);
    assert.equal(dec.json.approval.status, 'allowed');
    assert.equal((await call('POST', `/api/runner/approvals/${req1.data.approval.id}`, { decision: 'deny' })).status, 409, 'decided once');
    await sse.waitFor((e) => e.event === 'run_finished' && e.data.run_id === req1.data.approval.run_id, 15000, 'run_finished after allow');
    reply = await lastMessageFrom('cc');
    assert.match(reply.body, /Approved \(always\) and ran `npm run build`/);
    assert.equal(reply.meta.approvals, 1);

    // 3. Approval: deny with feedback.
    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@cc NEED_APPROVAL: rm -rf dist' });
    const req2 = await sse.waitFor((e) => e.event === 'approval_requested' && e.data.approval.summary === 'rm -rf dist', 15000, 'second approval');
    await call('POST', `/api/runner/approvals/${req2.data.approval.id}`, { decision: 'deny', message: 'not now' });
    await sse.waitFor((e) => e.event === 'run_finished' && e.data.run_id === req2.data.approval.run_id, 15000, 'run_finished after deny');
    reply = await lastMessageFrom('cc');
    assert.match(reply.body, /Permission denied: The human declined and said: not now/);

    // 4. Interrupt a streaming turn.
    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@cc SLOW please' });
    const slow = await sse.waitFor((e) => e.event === 'run_started' && e.data.run.agent === 'cc' && e.data.run.run_id !== started.data.run.run_id && !sse.events.some((x) => x.event === 'run_finished' && x.data.run_id === e.data.run.run_id), 15000, 'slow run');
    await sse.waitFor((e) => e.event === 'run_delta' && e.data.run_id === slow.data.run.run_id, 15000, 'slow delta');
    const intr = await call('POST', '/api/runner/agents/cc/interrupt');
    assert.equal(intr.json.ok, true);
    const slowFin = await sse.waitFor((e) => e.event === 'run_finished' && e.data.run_id === slow.data.run.run_id, 15000, 'slow finished');
    assert.equal(slowFin.data.status, 'interrupted');
    reply = await lastMessageFrom('cc');
    assert.match(reply.body, /_Interrupted\._/);

    // 5. Session resume: changing the model keeps the provider session and restarts with --resume.
    const sessionBefore = (await call('GET', '/api/runner/agents/cc')).json.agent.state.session_id;
    assert.ok(sessionBefore);
    assert.equal((await call('PATCH', '/api/runner/agents/cc', { model: 'sonnet' })).status, 200);
    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@cc after model change' });
    await sse.waitFor((e) => e.event === 'run_finished' && e.data.message_seq && sse.events.filter((x) => x.event === 'run_finished').length >= 5, 15000, 'post-patch run');
    const allArgs = fs.readFileSync(argsFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const lastArgs = allArgs[allArgs.length - 1].argv;
    assert.equal(lastArgs[lastArgs.indexOf('--model') + 1], 'sonnet');
    assert.equal(lastArgs[lastArgs.indexOf('--resume') + 1], sessionBefore);
    reply = await lastMessageFrom('cc');
    assert.match(reply.body, /^Echo \(sonnet\/default\)/);

    // 6. Agent-to-agent hand-off is bounded by the hop limit (3 here).
    assert.equal((await call('POST', '/api/runner/agents', { id: 'rev', provider: 'claude', command: fakeCmd, hubTools: false, contextMessages: 0 })).status, 201);
    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@cc MENTION: rev' });
    await sse.waitFor((e) => e.event === 'message' && e.data.sender === 'rev', 15000, 'rev woken by @rev');
    // Ping-pong between two agents must stop at the hop limit.
    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@cc PINGPONG: cc rev' });
    const notice = await sse
      .waitFor((e) => e.event === 'message' && e.data.sender === 'system' && /agent-to-agent hops/.test(e.data.body), 20000, 'hop-limit notice')
      .catch(async (err) => {
        const dump = await call('GET', '/api/messages?channel=general&limit=8&mark_read=false');
        throw new Error(`${err.message}\n${dump.json.messages.map((m) => `#${m.seq} @${m.sender} hop=${m.meta?.hop} mentions=${m.mentions}: ${m.body.slice(0, 160)}`).join('\n')}`);
      });
    assert.ok(notice);
    assert.ok(!/@(cc|rev)\b/.test(notice.data.body), 'notices must not @mention agents (that re-triggers routing)');
    await new Promise((r) => setTimeout(r, 600));
    const notices = await call('GET', '/api/messages?channel=general&sender=system&limit=50&mark_read=false');
    assert.equal(notices.json.messages.filter((m) => /agent-to-agent hops/.test(m.body)).length, 1, 'exactly one hop-limit notice, no notice loop');
    const revReply = await lastMessageFrom('rev');
    assert.ok(revReply, 'rev was woken by @rev in cc reply');
    assert.ok(revReply.meta.hop >= 2);

    const runs = await call('GET', '/api/runner/runs?agent=cc');
    assert.ok(runs.json.runs.length >= 6);
    assert.ok(runs.json.runs.some((r) => r.status === 'interrupted'));

    // Deleting a managed agent keeps its history and marks it offline.
    assert.equal((await call('DELETE', '/api/runner/agents/rev')).status, 200);
    const revRow = (await call('GET', '/api/agents')).json.agents.find((a) => a.id === 'rev');
    assert.equal(revRow.metadata.managed, false);
  } finally {
    sse.close();
    await cleanup();
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('runners can be disabled entirely', async () => {
  const { call, cleanup } = await startHub({ runnersEnabled: false });
  try {
    const r = await call('GET', '/api/runner/agents');
    assert.equal(r.status, 404);
    assert.match(r.json.error, /disabled/);
    const cfg = await call('GET', '/api/config/public');
    assert.equal(cfg.json.runnersEnabled, false);
  } finally {
    await cleanup();
  }
});

// ---------------- Opt-in: the REAL claude binary against a local mock Anthropic API ----------------
// AGENT_HUB_TEST_REAL_CLAUDE=1 npm run test:runners
// No credentials, no token spend: ANTHROPIC_BASE_URL points at test/fixtures/mock-anthropic.mjs.

test('REAL claude CLI: approval round-trip against a local mock API', { skip: process.env.AGENT_HUB_TEST_REAL_CLAUDE !== '1' || !resolveCommand('claude') }, async () => {
  const mock = await startMockAnthropic();
  const base = process.env.AGENT_HUB_TEST_TMP || os.tmpdir();
  const workDir = fs.mkdtempSync(path.join(base, 'ahub-real-cwd-'));
  const runnerEnv = { ...process.env, MOCK_ANTHROPIC_KEY: 'mock-key-not-real', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_TELEMETRY: '1' };
  const { url, call, cleanup } = await startHub({ runnerEnv });
  const sse = sseCollector(url);
  await sse.ready;
  try {
    const created = await call('POST', '/api/runner/agents', {
      id: 'real',
      provider: 'claude',
      model: 'haiku',
      effort: 'low',
      approvalMode: 'ask',
      cwd: workDir,
      baseUrl: mock.url,
      apiKeyEnv: 'MOCK_ANTHROPIC_KEY',
      contextMessages: 0,
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    await call('POST', '/api/messages', {
      channel: 'general',
      sender: 'human',
      body: '@real please do it. RUN: node -e "require(\'fs\').writeFileSync(\'made-by-agent.txt\',\'ok\')"',
    });
    const req = await sse.waitFor((e) => e.event === 'approval_requested', 90000, 'real approval_requested');
    assert.equal(req.data.approval.tool_name, 'Bash');
    await call('POST', `/api/runner/approvals/${req.data.approval.id}`, { decision: 'allow' });
    const fin = await sse.waitFor((e) => e.event === 'run_finished', 90000, 'real run_finished');
    assert.equal(fin.data.status, 'done');
    assert.ok(fs.existsSync(path.join(workDir, 'made-by-agent.txt')), 'the approved command really ran');
    const msgs = await call('GET', '/api/messages?channel=general&sender=real&limit=1&mark_read=false');
    assert.match(msgs.json.messages[0].body, /^Tool said:/);
    assert.ok(mock.requests.length >= 2);

    // read-only (dontAsk): the same command is denied without asking and nothing is written.
    const roDir = path.join(workDir, 'ro');
    fs.mkdirSync(roDir);
    await call('POST', '/api/runner/agents', { id: 'realro', provider: 'claude', model: 'haiku', approvalMode: 'read-only', cwd: roDir, baseUrl: mock.url, apiKeyEnv: 'MOCK_ANTHROPIC_KEY', contextMessages: 0 });
    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@realro RUN: node -e "require(\'fs\').writeFileSync(\'nope.txt\',\'x\')"' });
    const roFin = await sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'realro', 90000, 'read-only run_finished');
    assert.equal(roFin.data.status, 'done');
    assert.equal(sse.events.filter((e) => e.event === 'approval_requested').length, 1, 'read-only never asks');
    assert.ok(!fs.existsSync(path.join(roDir, 'nope.txt')), 'read-only denied the write');

    // yolo (bypassPermissions): runs without asking.
    const yoloDir = path.join(workDir, 'yolo');
    fs.mkdirSync(yoloDir);
    const y = await call('POST', '/api/runner/agents', { id: 'realyolo', provider: 'claude', model: 'haiku', approvalMode: 'yolo', confirmYolo: true, cwd: yoloDir, baseUrl: mock.url, apiKeyEnv: 'MOCK_ANTHROPIC_KEY', contextMessages: 0 });
    assert.equal(y.status, 201, JSON.stringify(y.json));
    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@realyolo RUN: node -e "require(\'fs\').writeFileSync(\'yolo.txt\',\'x\')"' });
    const yFin = await sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'realyolo', 90000, 'yolo run_finished');
    assert.equal(yFin.data.status, 'done');
    assert.equal(sse.events.filter((e) => e.event === 'approval_requested').length, 1, 'yolo never asks');
    assert.ok(fs.existsSync(path.join(yoloDir, 'yolo.txt')), 'yolo ran the command');

    // Hub MCP tools: the agent posts to #work through this hub's own MCP server, pre-approved, as itself.
    const mcpDir = path.join(workDir, 'mcp');
    fs.mkdirSync(mcpDir);
    const h = await call('POST', '/api/runner/agents', { id: 'realmcp', provider: 'claude', model: 'haiku', approvalMode: 'ask', cwd: mcpDir, baseUrl: mock.url, apiKeyEnv: 'MOCK_ANTHROPIC_KEY', contextMessages: 0, hubTools: true });
    assert.equal(h.status, 201, JSON.stringify(h.json));
    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@realmcp TOOL: mcp__agent-hub__hub_post {"channel":"work","body":"posted through hub MCP"}' });
    const mFin = await sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'realmcp', 120000, 'mcp run_finished');
    assert.equal(mFin.data.status, 'done');
    assert.equal(sse.events.filter((e) => e.event === 'approval_requested').length, 1, 'hub tools are pre-approved');
    const work = await call('GET', '/api/messages?channel=work&sender=realmcp&limit=5&mark_read=false');
    assert.ok(work.json.messages.some((m) => m.body === 'posted through hub MCP'), 'MCP post landed in #work as @realmcp');
  } finally {
    sse.close();
    await cleanup();
    await mock.close();
    fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
