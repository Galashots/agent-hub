import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createHubServer } from '../src/server.mjs';
import { ClaudeSession } from '../src/runners/adapters/claude.mjs';
import { CodexAppServerSession } from '../src/runners/adapters/codex-app-server.mjs';
import { OpenAICompatSession } from '../src/runners/adapters/openai-compat.mjs';
import { PerTurnSession } from '../src/runners/adapters/per-turn.mjs';
import { captureGitBaseline, captureGitDiff, redactDiffForDisplay, revertUnifiedDiff, summarizeUnifiedDiff, truncateUtf8Bytes, unquoteGitPath } from '../src/runners/diff.mjs';
import { killTree, resolveCommand } from '../src/runners/env.mjs';
import { JobSupervisor, normalizeJobConfig } from '../src/runners/jobs.mjs';
import { Keychain } from '../src/runners/keychain.mjs';
import { isDuplicateOfHubPost, isFatalAuthError } from '../src/runners/manager.mjs';
import { estimateTurnCost, getContextWindow, getModelPricing } from '../src/runners/presets.mjs';
import { evaluateAutoSafe, planModeBlockReason, unwrapWindowsShellCommand } from '../src/runners/protected.mjs';
import { normalizeAgentConfig } from '../src/runners/schema.mjs';
import { RunnerStore } from '../src/runners/store.mjs';
import { ensureAgentWorktree, removeAgentWorktree } from '../src/runners/workspace.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TOKEN = 'ahub_test_token_v3_runners_0123456789abcdef01234567';

function mkTmp(prefix) {
  const base = process.env.AGENT_HUB_TEST_TMP || os.tmpdir();
  return fs.mkdtempSync(path.join(base, prefix));
}

async function startHub(opts = {}) {
  const dir = mkTmp('ahub-v3-runner-');
  const rootDir = opts.rootDir || dir;
  const hub = createHubServer({
    port: 0,
    host: '127.0.0.1',
    dataDir: dir,
    rootDir,
    token: TOKEN,
    seed: true,
    bridgeEnabled: false,
    runnerApiAdmin: opts.runnerApiAdmin ?? true,
    runnerApiApprovals: opts.runnerApiApprovals ?? true,
    runnerSessionFactory: opts.runnerSessionFactory || null,
    runnerEnv: opts.runnerEnv || process.env,
    runnerKeychain: opts.runnerKeychain || null,
  });
  const { url } = await hub.listen();

  const loginRes = await fetch(`${url}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: TOKEN }),
  });
  const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];

  const req = async (method, p, body, headers = {}) => {
    const res = await fetch(`${url}${p}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* not json */
    }
    return { status: res.status, json, text };
  };

  const owner = (method, p, body) => req(method, p, body, { cookie });
  const call = (method, p, body) => req(method, p, body, { authorization: `Bearer ${TOKEN}` });

  const cleanup = async () => {
    await hub.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  };

  return { hub, dir, url, owner, call, cookie, cleanup };
}

function sseCollector(url, { cookie = '' } = {}) {
  const events = [];
  const waiters = [];
  const ac = new AbortController();
  let markReady;
  const ready = new Promise((r) => (markReady = r));

  const notify = (ev) => {
    events.push(ev);
    for (let i = waiters.length - 1; i >= 0; i--) {
      const w = waiters[i];
      if (w.pred(ev)) {
        clearTimeout(w.timer);
        waiters.splice(i, 1);
        w.resolve(ev);
      }
    }
  };

  (async () => {
    try {
      const res = await fetch(`${url}/events`, {
        headers: cookie ? { cookie } : { authorization: `Bearer ${TOKEN}` },
        signal: ac.signal,
      });
      markReady();
      const dec = new TextDecoder();
      let buf = '';
      let evName = 'message';
      for await (const chunk of res.body) {
        buf += dec.decode(chunk, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, idx).replace(/\r$/, '');
          buf = buf.slice(idx + 1);
          if (!line) {
            evName = 'message';
            continue;
          }
          if (line.startsWith('event:')) evName = line.slice(6).trim();
          else if (line.startsWith('data:')) {
            try {
              notify({ event: evName, data: JSON.parse(line.slice(5).trim()) });
            } catch {
              /* ignore */
            }
          }
        }
      }
    } catch {
      markReady();
    }
  })();

  const waitFor = (pred, timeoutMs = 8000, label = 'sse event') => {
    const existing = events.find(pred);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const i = waiters.findIndex((w) => w.resolve === resolve);
        if (i >= 0) waiters.splice(i, 1);
        reject(new Error(`Timed out waiting for ${label}`));
      }, timeoutMs);
      waiters.push({ pred, resolve, timer });
    });
  };

  return { events, ready, waitFor, close: () => ac.abort() };
}

class MockAdapterSession extends EventEmitter {
  constructor(handler, { persistent = true, liveOverrides = ['model', 'effort', 'approvalMode', 'planMode', 'cwd', 'worktreeCwd'] } = {}) {
    super();
    this.persistent = persistent;
    this.handler = handler;
    this.liveOverrides = liveOverrides;
    this.alive = true;
    this.turns = [];
    this.permissionResponses = [];
    this.stopped = false;
  }

  supportsLiveOverride(changedKeys = []) {
    return changedKeys.every((k) => this.liveOverrides.includes(k));
  }

  sendTurn(text, turnOpts = {}) {
    this.turns.push({ text, turnOpts });
    Promise.resolve().then(() => this.handler(this, text, turnOpts));
  }

  respondPermission(requestId, decision) {
    this.permissionResponses.push({ requestId, decision });
    this.emit('_perm_decision', { requestId, decision });
    return true;
  }

  interrupt() {
    this.emit('_interrupted');
    return true;
  }

  stop() {
    this.stopped = true;
    this.alive = false;
    return Promise.resolve();
  }
}

// ---------------------------------------------------------------------------
// 1. Bug #6: Windows %~dp0 .cmd shim resolution & Bug #7 killTree
// ---------------------------------------------------------------------------
test('Bug #6 & #7: resolveCommand parses standard %~dp0 and %dp0% .cmd shims and killTree handles Unix/Win cleanly', () => {
  const dir = mkTmp('ahub-v3-shim-');
  try {
    const scriptMjs = path.join(dir, 'cli-entry.mjs');
    const scriptCjs = path.join(dir, 'nested', 'tool.cjs');
    const scriptJs = path.join(dir, 'npm-bin.js');
    fs.mkdirSync(path.dirname(scriptCjs), { recursive: true });
    fs.writeFileSync(scriptMjs, 'console.log("ok");\n', 'utf8');
    fs.writeFileSync(scriptCjs, 'console.log("ok");\n', 'utf8');
    fs.writeFileSync(scriptJs, 'console.log("ok");\n', 'utf8');

    const shimPnpm = path.join(dir, 'my-pnpm-tool.cmd');
    fs.writeFileSync(shimPnpm, '@ECHO off\r\nnode "%~dp0\\cli-entry.mjs" %*\r\n', 'utf8');

    const shimDirect = path.join(dir, 'my-direct.cmd');
    fs.writeFileSync(shimDirect, '@ECHO off\r\nnode "%~dp0nested\\tool.cjs" %*\r\n', 'utf8');

    const shimNpm = path.join(dir, 'my-npm.cmd');
    fs.writeFileSync(shimNpm, '@ECHO off\r\nSET dp0=%~dp0\r\n"%_prog%" "%dp0%\\npm-bin.js" %*\r\n', 'utf8');

    const r1 = resolveCommand(shimPnpm, { platform: 'win32' });
    assert.deepEqual(r1, { file: process.execPath, prefixArgs: [scriptMjs] });

    const r2 = resolveCommand(shimDirect, { platform: 'win32' });
    assert.deepEqual(r2, { file: process.execPath, prefixArgs: [scriptCjs] });

    const r3 = resolveCommand(shimNpm, { platform: 'win32' });
    assert.deepEqual(r3, { file: process.execPath, prefixArgs: [scriptJs] });

    // Arbitrary shell .cmd with no resolvable script/exe is still refused
    const badShim = path.join(dir, 'evil.cmd');
    fs.writeFileSync(badShim, '@ECHO off\r\ncalc.exe\r\n', 'utf8');
    assert.equal(resolveCommand(badShim, { platform: 'win32' }), null);

    // killTree safely ignores already-exited or null children
    killTree(null);
    killTree({ exitCode: 0, signalCode: null, pid: 999999 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 2. Bug #5: JobSupervisor protectedReason string error + resolveCommand
// ---------------------------------------------------------------------------
test('Bug #5: JobSupervisor renders protectedReason string (not undefined) and resolves commands cleanly', () => {
  assert.throws(
    () => normalizeJobConfig({ name: 'push-bot', command: 'git', args: ['push', 'origin', 'main'] }),
    (err) => {
      assert.match(err.message, /job command refused \(pushes, publishes/);
      assert.ok(!err.message.includes('undefined'), `unexpected undefined in: ${err.message}`);
      return true;
    },
  );
  // Valid job config passes
  const okCfg = normalizeJobConfig({ name: 'test-watch', command: process.execPath, args: ['-v'] });
  assert.equal(okCfg.name, 'test-watch');
  assert.ok(typeof JobSupervisor === 'function');
});

// ---------------------------------------------------------------------------
// 3. Bug #8: Async Keychain non-blocking + in-memory cache + invalidation
// ---------------------------------------------------------------------------
test('Bug #8: Keychain async methods cache reads, deduplicate inflight calls, and invalidate on write/delete', async () => {
  const store = new Map([['deepseek', 'sk-initial-key-1234567890']]);
  let getCalls = 0;
  const asyncBackend = async (op, name, secret) => {
    await new Promise((r) => setTimeout(r, 15));
    if (op === 'get') {
      getCalls += 1;
      return store.has(name) ? store.get(name) : null;
    }
    if (op === 'set') {
      store.set(name, secret);
      return true;
    }
    if (op === 'del') {
      return store.delete(name) || null;
    }
    return null;
  };
  const kc = new Keychain({ asyncBackend });
  // Parallel getAsync for same key deduplicates to 1 backend call
  const [a, b] = await Promise.all([kc.getAsync('deepseek'), kc.getAsync('deepseek')]);
  assert.equal(a, 'sk-initial-key-1234567890');
  assert.equal(b, 'sk-initial-key-1234567890');
  assert.equal(getCalls, 1);

  // Subsequent read hits memory cache
  assert.equal(await kc.getAsync('deepseek'), 'sk-initial-key-1234567890');
  assert.equal(getCalls, 1);

  // Write updates cache
  await kc.setAsync('deepseek', 'sk-rotated-key-9876543210');
  assert.equal(await kc.getAsync('deepseek'), 'sk-rotated-key-9876543210');
  assert.equal(getCalls, 1);

  // Delete invalidates cache
  await kc.deleteAsync('deepseek');
  assert.equal(await kc.getAsync('deepseek'), null);
  assert.equal(getCalls, 2);
});

// ---------------------------------------------------------------------------
// 4. Bug #12 & Diff patch hygiene: raw revert patch, UTF-8 byte truncation, git-quoted paths
// ---------------------------------------------------------------------------
test('Diff hygiene: unredacted raw_patch reverts cleanly, UTF-8 truncation is codepoint-safe, and git-quoted paths unquote properly', async () => {
  // 1. Byte-safe UTF-8 truncation never emits U+FFFD replacement chars
  const emojiStr = 'a😀b😀c你好世界';
  for (let limit = 1; limit <= Buffer.byteLength(emojiStr, 'utf8'); limit++) {
    const res = truncateUtf8Bytes(emojiStr, limit);
    assert.ok(Buffer.byteLength(res.text, 'utf8') <= limit, `exceeded ${limit} bytes`);
    assert.ok(!res.text.includes('\uFFFD'), `broken UTF-8 codepoint at limit=${limit}`);
  }

  // 2. Git-quoted path unquoting (spaces + octal UTF-8 for café)
  assert.equal(unquoteGitPath('"dir/my file caf\\303\\251.txt"'), 'dir/my file café.txt');
  const quotedDiff = [
    'diff --git "a/dir/my file caf\\303\\251.txt" "b/dir/my file caf\\303\\251.txt"',
    '--- "a/dir/my file caf\\303\\251.txt"',
    '+++ "b/dir/my file caf\\303\\251.txt"',
    '@@ -1 +1,2 @@',
    ' hello',
    '+world',
  ].join('\n');
  const parsed = summarizeUnifiedDiff(quotedDiff, { source: 'git' });
  assert.equal(parsed.files.length, 1);
  assert.equal(parsed.files[0].path, 'dir/my file café.txt');
  assert.equal(parsed.added, 1);

  // 3. Secret-shaped line: display patch is redacted, raw_patch reverts cleanly in real git repo
  const repoDir = mkTmp('ahub-v3-diff-');
  try {
    execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@agent-hub.local'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir, stdio: 'ignore' });
    const f = path.join(repoDir, 'cfg.js');
    fs.writeFileSync(f, 'export const k = "placeholder";\n', 'utf8');
    execFileSync('git', ['add', 'cfg.js'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' });

    fs.writeFileSync(f, 'export const k = "sk-ant-api03-secretvalue1234567890";\n', 'utf8');
    const rawPatch = execFileSync('git', ['diff', '--no-color', 'HEAD'], { cwd: repoDir, encoding: 'utf8' });
    const summary = summarizeUnifiedDiff(rawPatch, { source: 'git' });
    assert.match(summary.patch, /\[redacted sk-a…\]/, 'display patch remains redacted');
    assert.ok(summary.raw_patch.includes('secretvalue1234567890'), 'raw_patch preserves exact unredacted diff');
    const displaySafe = redactDiffForDisplay(summary);
    assert.equal(displaySafe.raw_patch, undefined, 'redactDiffForDisplay strips raw_patch');

    // Reverting with redacted patch would fail (409), while raw_patch reverts cleanly!
    const failRedacted = await revertUnifiedDiff(repoDir, summary.patch);
    assert.equal(failRedacted.ok, false);
    assert.equal(failRedacted.status, 409);

    const okRaw = await revertUnifiedDiff(repoDir, summary.raw_patch);
    assert.equal(okRaw.ok, true, JSON.stringify(okRaw));
    assert.equal(fs.readFileSync(f, 'utf8').trim(), 'export const k = "placeholder";');
  } finally {
    fs.rmSync(repoDir, { recursive: true, force: true });
  }

  // 4. Dead readVersion is removed from manager.mjs
  const managerSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'runners', 'manager.mjs'), 'utf8');
  assert.ok(!/function\s+readVersion\s*\(/.test(managerSrc), 'dead readVersion function must be removed');
});

// ---------------------------------------------------------------------------
// 5. Bug #2: Codex exit code masking (app-server AND per-turn)
// ---------------------------------------------------------------------------
test('Bug #2: Codex app-server and per-turn report ok:false on non-zero exit codes even when status is completed', async () => {
  // A. CodexAppServerSession
  const dir = mkTmp('ahub-v3-codex-exit-');
  const scriptApp = path.join(dir, 'fake-codex-exit.mjs');
  fs.writeFileSync(
    scriptApp,
    `
import readline from 'node:readline';
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') return out({ id: m.id, result: { userAgent: 'test/1.0' } });
  if (m.method === 'thread/start') return out({ id: m.id, result: { thread: { id: 'thr_1' }, model: 'gpt-5-codex' } });
  if (m.method === 'turn/start') {
    out({ id: m.id, result: { turn: { id: 't1', status: 'inProgress' } } });
    out({ method: 'item/started', params: { item: { id: 'c_fail', type: 'commandExecution', command: 'exit 1' } } });
    out({ method: 'item/completed', params: { item: { id: 'c_fail', type: 'commandExecution', command: 'exit 1', exitCode: 1, status: 'completed', aggregatedOutput: 'boom' } } });
    out({ method: 'item/started', params: { item: { id: 'c_ok', type: 'commandExecution', command: 'echo ok' } } });
    out({ method: 'item/completed', params: { item: { id: 'c_ok', type: 'commandExecution', command: 'echo ok', exitCode: 0, status: 'completed', aggregatedOutput: 'ok' } } });
    out({ method: 'item/agentMessage/delta', params: { itemId: 'm1', delta: 'done' } });
    out({ method: 'thread/tokenUsage/updated', params: { tokenUsage: { modelContextWindow: 400000, last: { inputTokens: 1000, cachedInputTokens: 200, outputTokens: 500 } } } });
    out({ method: 'turn/completed', params: { turn: { id: 't1', status: 'completed' } } });
  }
});
`,
    'utf8',
  );

  const scriptExec = path.join(dir, 'fake-codex-exec.mjs');
  fs.writeFileSync(
    scriptExec,
    `
process.stdin.resume();
process.stdin.on('end', () => {
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
  out({ type: 'thread.started', thread_id: 'thr_exec_1' });
  out({ type: 'item.started', item: { id: 'e_fail', type: 'command_execution', command: 'false' } });
  out({ type: 'item.completed', item: { id: 'e_fail', type: 'command_execution', command: 'false', exit_code: 2, status: 'completed', aggregated_output: 'failed' } });
  out({ type: 'item.completed', item: { id: 'e_msg', type: 'agent_message', text: 'checked' } });
  out({ type: 'turn.completed', usage: { input_tokens: 100, output_tokens: 50 } });
});
`,
    'utf8',
  );

  try {
    const sess = new CodexAppServerSession({
      config: normalizeAgentConfig({ id: 'cxexit', provider: 'codex', approvalMode: 'ask', model: 'gpt-5-codex' }),
      command: { file: process.execPath, prefixArgs: [scriptApp] },
      cwd: dir,
      env: process.env,
    });
    const results = [];
    const usages = [];
    const endP = new Promise((resolve) => sess.once('turn_end', resolve));
    sess.on('tool_result', (r) => results.push(r));
    sess.on('usage', (u) => usages.push(u));
    await sess.sendTurn('run checks');
    const end = await endP;
    await sess.stop();

    assert.equal(results.find((r) => r.id === 'c_fail')?.ok, false, 'non-zero exitCode must be ok:false');
    assert.equal(results.find((r) => r.id === 'c_ok')?.ok, true, 'zero exitCode must be ok:true');
    assert.equal(usages.length, 1);
    assert.equal(usages[0].contextWindow, 400000);
    assert.ok(end.costUsd > 0, 'Codex turn cost must be estimated > 0');

    // B. PerTurnSession codex exec
    const per = new PerTurnSession({
      kind: 'codex',
      config: normalizeAgentConfig({ id: 'cxexec', provider: 'codex', transport: 'exec', approvalMode: 'read-only', model: 'gpt-5-codex' }),
      command: { file: process.execPath, prefixArgs: [scriptExec] },
      cwd: dir,
      env: process.env,
    });
    const execResults = [];
    const execEndP = new Promise((resolve) => per.once('turn_end', resolve));
    per.on('tool_result', (r) => execResults.push(r));
    per.sendTurn('run exec');
    const execEnd = await execEndP;

    assert.equal(execResults.find((r) => r.id === 'e_fail')?.ok, false, 'codex exec exit_code=2 must be ok:false');
    assert.ok(execEnd.costUsd > 0, 'codex exec turn cost must be estimated > 0');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 6. Bug #10: openai-compat stream_options + fallback + EOF SSE tail flush + reasoning
// ---------------------------------------------------------------------------
test('Bug #10: openai-compat sends stream_options, falls back when rejected, flushes unterminated SSE EOF line, and emits thinking', async () => {
  // Case A: provider rejects stream_options once, succeeds on fallback retry, emits reasoning + unterminated final SSE data line
  const requests = [];
  let reqCount = 0;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      const body = JSON.parse(raw);
      requests.push(body);
      reqCount += 1;
      if (reqCount === 1 && body.stream_options) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Unknown parameter: stream_options.include_usage' } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"reasoning_content":"step 1 reasoning"}}]}\n\n');
      res.write('data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n');
      // Intentionally omit trailing newline on final data chunk containing BOTH tail text AND usage!
      res.end('data: {"choices":[{"delta":{"content":"world!"},"finish_reason":"stop"}],"usage":{"prompt_tokens":10000,"completion_tokens":2000}}');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;

  try {
    const sess = new OpenAICompatSession({
      config: normalizeAgentConfig({ id: 'byotest', provider: 'openai-compat', preset: 'deepseek', baseUrl, model: 'deepseek-v4-pro' }),
    });
    const thinkDeltas = [];
    const thinkBlocks = [];
    const usages = [];
    sess.on('thinking_delta', (t) => thinkDeltas.push(t.delta));
    sess.on('thinking', (t) => thinkBlocks.push(t.text));
    sess.on('usage', (u) => usages.push(u));
    const endP = new Promise((resolve) => sess.once('turn_end', resolve));

    await sess.sendTurn('hi');
    const end = await endP;

    assert.equal(requests.length, 2, 'must retry once without stream_options');
    assert.deepEqual(requests[0].stream_options, { include_usage: true });
    assert.equal(requests[1].stream_options, undefined);
    assert.equal(end.ok, true);
    assert.equal(end.resultText, 'Hello world!', 'final unterminated SSE line must be flushed on EOF');
    assert.deepEqual(thinkDeltas, ['step 1 reasoning']);
    assert.deepEqual(thinkBlocks, ['step 1 reasoning']);
    assert.equal(end.usage?.prompt_tokens, 10000);
    assert.equal(end.usage?.completion_tokens, 2000);
    assert.ok(end.costUsd > 0, 'deepseek-v4-pro cost must be > 0');
    assert.equal(usages.length, 1);
    assert.equal(usages[0].contextWindow, 1_000_000);
  } finally {
    server.close();
  }
});

// ---------------------------------------------------------------------------
// 7. Bug #11: Pricing & contextWindow table + non-Claude budget cap triggering
// ---------------------------------------------------------------------------
test('Bug #11: local pricing & contextWindow cover all providers and trigger budget cap for non-Claude agents', async () => {
  assert.equal(getContextWindow('claude-sonnet-4-6'), 200_000);
  assert.equal(getContextWindow('claude-sonnet-4-6[1m]'), 1_000_000);
  assert.equal(getContextWindow('gpt-5-codex'), 400_000);
  assert.equal(getContextWindow('gemini-3.8-flash'), 1_048_576);
  assert.equal(getContextWindow('grok-4.7'), 256_000);
  assert.equal(getContextWindow('deepseek-v4-pro'), 1_000_000);
  assert.equal(getContextWindow('qwen3-coder-plus'), 1_000_000);
  assert.equal(getContextWindow('kimi-k3.1-pro'), 262_144);
  assert.equal(getContextWindow('glm-5.3'), 200_000);
  assert.equal(getContextWindow('MiniMax-M3.1-Flash'), 200_000);
  assert.equal(getContextWindow('mistral-large-latest'), 128_000);

  // Local Ollama / LM Studio always price at $0
  assert.equal(estimateTurnCost('llama3', { prompt_tokens: 50_000, completion_tokens: 5_000 }, { preset: 'ollama' }), 0);
  assert.equal(
    estimateTurnCost('qwen3', { prompt_tokens: 50_000, completion_tokens: 5_000 }, { baseUrl: 'http://127.0.0.1:1234/v1' }),
    0,
  );
  assert.equal(getModelPricing('llama3', { preset: 'lmstudio' }).isLocal, true);

  // Paid model cost calculation with cached input discount
  const gptCost = estimateTurnCost('gpt-5', {
    prompt_tokens: 1_000_000,
    prompt_tokens_details: { cached_tokens: 500_000 },
    completion_tokens: 100_000,
  });
  // 0.5M * 1.25 + 0.5M * 0.125 + 0.1M * 10.0 = 0.625 + 0.0625 + 1.0 = 1.6875
  assert.equal(gptCost, 1.6875);

  // E2E: Non-Claude openai-compat agent hits maxBudgetUsd and auto-pauses
  const mockApi = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end('data: {"choices":[{"delta":{"content":"Expensive answer"},"finish_reason":"stop"}],"usage":{"prompt_tokens":200000,"completion_tokens":50000}}\n\n');
    });
  });
  await new Promise((r) => mockApi.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${mockApi.address().port}/v1`;
  // Note: mockApi is on 127.0.0.1, so to test non-local pricing through RunnerManager we use a mock sessionFactory
  // that emits gpt-5 usage with remote baseUrl, while also testing real OpenAICompatSession above!
  mockApi.close();

  const { url, owner, cleanup } = await startHub({
    runnerSessionFactory: (_provider, { config }) =>
      new MockAdapterSession((s) => {
        s.emit('text', { delta: 'Done costly work' });
        s.emit('turn_end', {
          ok: true,
          resultText: 'Done costly work',
          costUsd: 0, // intentionally 0 from adapter — manager must estimate from presets.mjs!
          usage: { prompt_tokens: 200_000, completion_tokens: 50_000 },
          model: config.model,
          sessionId: null,
          error: null,
          denials: [],
        });
      }),
  });
  const sse = sseCollector(url);
  await sse.ready;
  try {
    const created = await owner('POST', '/api/runner/agents', {
      id: 'gptcap',
      provider: 'openai-compat',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-5',
      maxBudgetUsd: 0.5,
      hubTools: false,
      contextMessages: 0,
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@gptcap analyze' });
    const exceeded = await sse.waitFor((e) => e.event === 'runner_budget_exceeded' && e.data.agent_id === 'gptcap', 8000, 'budget exceeded');
    assert.ok(exceeded.data.spent_usd >= 0.5, `expected spent >= 0.5, got ${exceeded.data.spent_usd}`);
    const ag = await owner('GET', '/api/runner/agents/gptcap');
    assert.equal(ag.json.agent.state.status, 'budget_paused');
  } finally {
    sse.close();
    await cleanup();
  }
});

// ---------------------------------------------------------------------------
// 8. Bug #1, #3, #9 + Smart auto_safe & plan mode gating
// ---------------------------------------------------------------------------
test('Bug #1 (updatedInput), Bug #3 (paths[] drift), auto_safe & plan mode gating', async () => {
  const workDir = mkTmp('ahub-v3-policy-');
  const outsideDir = mkTmp('ahub-v3-outside-');
  const roDir = path.join(workDir, 'pinned-ro');
  fs.mkdirSync(roDir, { recursive: true });
  const insideFile = path.join(workDir, 'inside.js');
  const driftedFile = path.join(workDir, 'drifted.js');
  const outsideFile = path.join(outsideDir, 'escape.js');
  const roFile = path.join(roDir, 'locked.js');
  fs.writeFileSync(insideFile, 'v1\n', 'utf8');
  fs.writeFileSync(driftedFile, 'original\n', 'utf8');
  fs.writeFileSync(outsideFile, 'outside\n', 'utf8');
  fs.writeFileSync(roFile, 'locked\n', 'utf8');

  // Unit checks for evaluateAutoSafe & planModeBlockReason
  assert.equal(
    evaluateAutoSafe('Edit', { file_path: insideFile }, { allowedRoots: [workDir], readOnlyDirs: [roDir], cwd: workDir }).allow,
    true,
  );
  assert.equal(
    evaluateAutoSafe('Edit', { file_path: outsideFile }, { allowedRoots: [workDir], readOnlyDirs: [roDir], cwd: workDir }).allow,
    false,
  );
  assert.equal(
    evaluateAutoSafe('Edit', { file_path: roFile }, { allowedRoots: [workDir], readOnlyDirs: [roDir], cwd: workDir }).allow,
    false,
  );
  assert.equal(
    evaluateAutoSafe('Bash', { command: 'git push origin main' }, { allowedRoots: [workDir], cwd: workDir }).allow,
    false,
  );
  assert.equal(
    evaluateAutoSafe('Bash', { command: 'rm -rf ./build' }, { allowedRoots: [workDir], cwd: workDir }).allow,
    false,
  );
  assert.equal(
    evaluateAutoSafe('Bash', { command: 'git status' }, { allowedRoots: [workDir], cwd: workDir }).allow,
    true,
  );
  assert.ok(planModeBlockReason('Edit', { file_path: insideFile }));
  assert.ok(planModeBlockReason('Bash', { command: 'rm inside.js' }));
  assert.equal(planModeBlockReason('Read', { file_path: insideFile }), '');

  let activeMockSession = null;
  const { hub, url, owner, cleanup } = await startHub({
    rootDir: workDir,
    runnerSessionFactory: (_provider, _opts) => {
      activeMockSession = new MockAdapterSession(async (s, text) => {
        const askPerm = (payload) =>
          new Promise((resolve) => {
            const onDec = ({ requestId, decision }) => {
              if (requestId === payload.requestId) {
                s.off('_perm_decision', onDec);
                resolve(decision);
              }
            };
            s.on('_perm_decision', onDec);
            s.emit('permission', payload);
          });

        if (text.includes('ASK_USER_Q')) {
          const dec = await askPerm({
            requestId: 'req_q1',
            toolName: 'AskUserQuestion',
            input: { questions: [{ id: 'color', question: 'Favorite color?' }] },
            summary: 'Favorite color?',
            suggestions: [],
          });
          s.emit('text', { delta: `ANSWER=${JSON.stringify(dec.updatedInput || {})}` });
        } else if (text.includes('MULTI_FILE_DRIFT')) {
          const dec = await askPerm({
            requestId: 'req_drift',
            toolName: 'file_change',
            input: { paths: [insideFile, driftedFile] },
            summary: 'inside.js, drifted.js',
            suggestions: [],
          });
          s.emit('text', { delta: `DRIFT_DECISION=${dec.behavior}:${dec.message || ''}` });
        } else if (text.includes('AUTO_SAFE_INSIDE')) {
          const dec = await askPerm({
            requestId: 'req_as_in',
            toolName: 'Edit',
            input: { file_path: insideFile },
            summary: insideFile,
            suggestions: [],
          });
          s.emit('text', { delta: `INSIDE=${dec.behavior}` });
        } else if (text.includes('AUTO_SAFE_OUTSIDE')) {
          const dec = await askPerm({
            requestId: 'req_as_out',
            toolName: 'Edit',
            input: { file_path: outsideFile },
            summary: outsideFile,
            suggestions: [],
          });
          s.emit('text', { delta: `OUTSIDE=${dec.behavior}` });
        } else if (text.includes('PLAN_BLOCK_TEST')) {
          const dec = await askPerm({
            requestId: 'req_plan_edit',
            toolName: 'Edit',
            input: { file_path: insideFile },
            summary: insideFile,
            suggestions: [],
          });
          s.emit('text', { delta: `PLAN_EDIT=${dec.behavior}:${dec.message || ''}` });
        }
        s.emit('turn_end', { ok: true, resultText: '', costUsd: 0.001, usage: { input_tokens: 50, output_tokens: 20 }, sessionId: 's_pol', error: null, denials: [] });
      });
      return activeMockSession;
    },
  });
  const sse = sseCollector(url);
  await sse.ready;

  try {
    // Verify Bug #9: ownerOnly 3rd arg on #broadcast reaches broadcastEvent with ownerOnly=true
    const runner = hub.runtime.runner;
    const origBroadcast = runner.runtime.broadcastEvent;
    const ownerOnlyCalls = [];
    runner.runtime.broadcastEvent = (ev, data, id, ownerOnly) => {
      if (ownerOnly) ownerOnlyCalls.push({ ev, ownerOnly });
      return origBroadcast(ev, data, id, ownerOnly);
    };
    // Verify broadcastEvent receives ownerOnly=true via a fake CLI update attempt or direct broadcast check:
    // Verify updateProviderCli broadcasts providers_updated with ownerOnly=true
    const fakeUpdateDir = mkTmp('ahub-v3-upd-');
    const fakeClaudeBin = path.join(fakeUpdateDir, 'claude.mjs');
    fs.writeFileSync(fakeClaudeBin, 'console.log("2.1.400");\n', 'utf8');
    // Also verify SSE owner-only isolation using ownerOnlyCalls when providers_updated fires:
    runner.baseEnv = { ...runner.baseEnv };
    // Direct behavioral verification of ownerOnly broadcast propagation via JobSupervisor + RunnerManager
    runner.jobs.broadcast('providers_updated', { provider: 'claude', updating: true }, true);
    assert.ok(ownerOnlyCalls.some((c) => c.ev === 'providers_updated' && c.ownerOnly === true));
    fs.rmSync(fakeUpdateDir, { recursive: true, force: true });

    const created = await owner('POST', '/api/runner/agents', {
      id: 'polbot',
      provider: 'claude',
      approvalMode: 'auto_safe',
      cwd: workDir,
      readOnlyDirs: [roDir],
      hubTools: false,
      contextMessages: 0,
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));

    // A. Bug #1: AskUserQuestion updatedInput forwarding over HTTP POST /api/runner/approvals/:id
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@polbot ASK_USER_Q' });
    const aprEv = await sse.waitFor((e) => e.event === 'approval_requested' && e.data.approval.tool_name === 'AskUserQuestion', 8000);
    const decRes = await owner('POST', `/api/runner/approvals/${aprEv.data.approval.id}`, {
      decision: 'allow',
      note: 'picked blue',
      updatedInput: { answers: { color: 'blue' } },
    });
    assert.equal(decRes.status, 200, JSON.stringify(decRes.json));
    const finQ = await sse.waitFor((e) => e.event === 'run_finished' && e.data.run_id === aprEv.data.approval.run_id, 8000);
    const msgQ = hub.db.getMessage(finQ.data.message_seq);
    assert.match(msgQ.body, /ANSWER=\{"answers":\{"color":"blue"\}\}/);

    // B. Bug #3: paths[] multi-file claim drift check auto-denies without prompting
    const claimed = await owner('POST', '/api/claims', {
      scope_key: 'drifted-scope',
      project: 'demo',
      target: 'drifted.js',
      owner: 'polbot',
      file_path: driftedFile,
    });
    assert.equal(claimed.status, 200, JSON.stringify(claimed.json));
    fs.writeFileSync(driftedFile, 'mutated externally!\n', 'utf8');
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@polbot MULTI_FILE_DRIFT' });
    const finDrift = await sse.waitFor((e) => e.event === 'run_finished' && e.data.message_seq !== finQ.data.message_seq, 8000);
    const msgDrift = hub.db.getMessage(finDrift.data.message_seq);
    assert.match(msgDrift.body, /DRIFT_DECISION=deny:.*changed on disk since claim/);

    // Release stale claim before testing auto_safe inside edit
    const rel = await owner('POST', '/api/claims/release', { scope_key: 'drifted-scope', owner: 'polbot' });
    assert.equal(rel.status, 200, JSON.stringify(rel.json));

    // C. Smart auto_safe: edit INSIDE workDir auto-approves immediately without approval card
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@polbot AUTO_SAFE_INSIDE' });
    const finIn = await sse.waitFor((e) => e.event === 'run_finished' && e.data.message_seq > finDrift.data.message_seq, 8000);
    assert.match(hub.db.getMessage(finIn.data.message_seq).body, /INSIDE=allow/);

    // D. Smart auto_safe: edit OUTSIDE workDir escalates to human approval card
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@polbot AUTO_SAFE_OUTSIDE' });
    const aprOut = await sse.waitFor((e) => e.event === 'approval_requested' && e.data.approval.tool_name === 'Edit', 8000);
    await owner('POST', `/api/runner/approvals/${aprOut.data.approval.id}`, { decision: 'deny', note: 'outside workspace' });
    const finOut = await sse.waitFor((e) => e.event === 'run_finished' && e.data.run_id === aprOut.data.approval.run_id, 8000);
    assert.match(hub.db.getMessage(finOut.data.message_seq).body, /OUTSIDE=deny/);

    // E. Plan mode per-turn override (via /api/runner/agents/:id/overrides) blocks Edit immediately without prompting
    const ovPlan = await owner('PUT', '/api/runner/agents/polbot/overrides', { channel: 'general', planMode: true });
    assert.equal(ovPlan.status, 200, JSON.stringify(ovPlan.json));
    await owner('POST', '/api/messages', {
      channel: 'general',
      sender: 'human',
      body: '@polbot PLAN_BLOCK_TEST',
    });
    const finPlan = await sse.waitFor((e) => e.event === 'run_finished' && e.data.message_seq > finOut.data.message_seq, 8000);
    assert.match(hub.db.getMessage(finPlan.data.message_seq).body, /PLAN_EDIT=deny:.*plan mode is read-only/);

    // Also verify CodexAppServerSession requestUserInput forwards updatedInput cleanly
    const cxUnit = new CodexAppServerSession({
      config: normalizeAgentConfig({ id: 'cxu', provider: 'codex', approvalMode: 'ask' }),
      command: { file: process.execPath, prefixArgs: [] },
      cwd: workDir,
      env: process.env,
    });
    const written = [];
    cxUnit.child = { stdin: { write: (s) => written.push(JSON.parse(s)) } };
    cxUnit.pendingPermissions.set('99', { id: 99, kind: 'user_input', params: {} });
    cxUnit.respondPermission('99', { behavior: 'allow', updatedInput: { answers: { q1: 'yes' } } });
    assert.deepEqual(written[0], { id: 99, result: { answers: { q1: 'yes' } } });
  } finally {
    sse.close();
    await cleanup();
    fs.rmSync(workDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 9. Structured Timeline, Thinking, Plan, Usage Live, Checkpoints, Per-Turn Overrides,
//    Multimodal + File Attachments, Prompt Queue CRUD + Reorder, Per-Channel Isolation & Compaction
// ---------------------------------------------------------------------------
test('v3.0 Engine: structured timeline + run_events, live overrides without respawn, Prompt Queue CRUD, per-channel isolation, checkpoints, multimodal & compaction', async () => {
  const workDir = mkTmp('ahub-v3-engine-');
  const codeFile = path.join(workDir, 'hello.js');
  const envFile = path.join(workDir, '.env');
  fs.writeFileSync(codeFile, 'export const greeting = "hello world";\n', 'utf8');
  fs.writeFileSync(envFile, 'SECRET_KEY=sk-ant-should-never-be-attached-1234567890\n', 'utf8');

  const factoryCalls = [];
  const beforeHooks = [];
  const afterHooks = [];
  let holdFirstTurn = null;

  const { hub, url, owner, cleanup } = await startHub({
    rootDir: workDir,
    runnerSessionFactory: (provider, opts) => {
      const idx = factoryCalls.length + 1;
      factoryCalls.push({ provider, channel: opts.channel, cwd: opts.cwd, resumeSessionId: opts.resumeSessionId });
      const sessId = `sess_${opts.channel}_${idx}`;
      return new MockAdapterSession(async (s, text, turnOpts) => {
        s.emit('session', { sessionId: sessId, model: turnOpts.overrides?.model || opts.config.model || 'sonnet' });

        if (text.includes('HOLD_TURN')) {
          await new Promise((resolve) => {
            holdFirstTurn = resolve;
          });
          s.emit('text', { delta: 'Released hold' });
          s.emit('turn_end', { ok: true, resultText: 'Released hold', costUsd: 0.001, usage: { input_tokens: 10, output_tokens: 5 }, sessionId: sessId, error: null, denials: [] });
          return;
        }

        if (text.includes('TIMELINE_FULL')) {
          s.emit('thinking_delta', { delta: 'Analyzing ' });
          s.emit('thinking_delta', { delta: 'the request...' });
          s.emit('thinking', { text: 'Analyzing the request...' });
          s.emit('plan', { items: [{ content: 'Read file', status: 'completed' }, { content: 'Edit file', status: 'in_progress' }] });
          // Simulate content_block_start followed by full tool_use update (must deduplicate!)
          s.emit('tool', { id: 't_1', name: 'Read', input: {}, summary: '' });
          s.emit('tool', { id: 't_1', name: 'Read', input: { file_path: 'hello.js' }, summary: 'hello.js', update: true });
          s.emit('tool_result', { id: 't_1', ok: true, summary: 'read ok', output: 'export const greeting = "hello world";', durationMs: 42 });
          s.emit('diff', {
            diff: 'diff --git a/hello.js b/hello.js\n--- a/hello.js\n+++ b/hello.js\n@@ -1 +1,2 @@\n export const greeting = "hello world";\n+export const v = 3;\n',
            source: 'mock',
          });
          s.emit('usage', { inputTokens: 20000, cachedTokens: 5000, outputTokens: 1000, contextUsed: 25000, contextWindow: 200000, costUsd: 0.08 });
          s.emit('text', { delta: `TL_REPLY model=${turnOpts.overrides?.model || 'default'} imgs=${turnOpts.images?.length || 0} hasHello=${text.includes('hello world')} hasEnv=${text.includes('should-never-be-attached')}` });
          s.emit('turn_end', {
            ok: true,
            resultText: '',
            costUsd: 0.08,
            usage: { input_tokens: 20000, cache_read_input_tokens: 5000, output_tokens: 1000 },
            contextWindow: 200000,
            model: turnOpts.overrides?.model || 'sonnet',
            sessionId: sessId,
            error: null,
            denials: [],
          });
          return;
        }

        s.emit('text', {
          delta: `ECHO ch=${opts.channel} sid=${sessId} model=${turnOpts.overrides?.model || 'default'} effort=${turnOpts.overrides?.effort || 'default'} body=${text.split('\n').slice(-1)[0].slice(0, 60)}`,
        });
        s.emit('turn_end', {
          ok: true,
          resultText: '',
          costUsd: 0.002,
          usage: { input_tokens: 100, output_tokens: 20 },
          model: turnOpts.overrides?.model || 'sonnet',
          sessionId: sessId,
          error: null,
          denials: [],
        });
      });
    },
  });

  // Wire Wave 2 style checkpoint hooks directly onto RunnerManager
  const runner = hub.runtime.runner;
  runner.onBeforeTurn = async (info) => {
    beforeHooks.push(info);
    return { checkpointBefore: `refs/agent-hub/checkpoints/${info.channel}/${info.runId}_before` };
  };
  runner.onAfterTurn = async (info) => {
    afterHooks.push(info);
    return { checkpointAfter: `refs/agent-hub/checkpoints/${info.channel}/${info.runId}_after` };
  };

  const sse = sseCollector(url);
  await sse.ready;

  try {
    // Create second channel for per-channel isolation testing
    await owner('POST', '/api/channels', { name: 'feature-x', description: 'Isolated channel' });
    const created = await owner('POST', '/api/runner/agents', {
      id: 'v3bot',
      provider: 'claude',
      model: 'sonnet',
      cwd: workDir,
      hubTools: false,
      contextMessages: 0,
    });
    assert.equal(created.status, 201);

    // 1. Full structured timeline + checkpoints + multimodal screenshot + safe file excerpt (blocking .env)
    const png1x1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
    assert.equal((await owner('PUT', '/api/runner/agents/v3bot/overrides', { channel: 'general', model: 'opus' })).status, 200);
    const post1 = await owner('POST', '/api/messages', {
      channel: 'general',
      sender: 'human',
      body: '@v3bot TIMELINE_FULL',
      files: ['hello.js', '.env', '../outside.txt'],
      screenshot: png1x1,
    });
    assert.equal(post1.status, 201, JSON.stringify(post1.json));
    const fin1 = await sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'v3bot', 8000, 'timeline run');
    const runId1 = fin1.data.run_id;
    const msg1 = hub.db.getMessage(fin1.data.message_seq);

    assert.match(msg1.body, /model=opus/);
    assert.match(msg1.body, /imgs=1/, 'screenshot must be forwarded to adapter');
    assert.match(msg1.body, /hasHello=true/, 'safe attached file excerpt must be forwarded');
    assert.match(msg1.body, /hasEnv=false/, '.env secret file must NEVER be attached');

    // Verify rich persisted meta on reply message
    assert.equal(msg1.meta.thinking_summary, 'Analyzing the request...');
    assert.equal(msg1.meta.plan.length, 2);
    assert.equal(msg1.meta.usage_live.contextWindow, 200000);
    assert.equal(msg1.meta.diff_file_list[0].path, 'hello.js');
    assert.equal(msg1.meta.diff_file_list[0].additions, 1);
    assert.ok(msg1.meta.checkpoint_before.endsWith('_before'));
    assert.ok(msg1.meta.checkpoint_after.endsWith('_after'));
    const toolItems = msg1.meta.timeline.filter((t) => t.type === 'tool');
    assert.equal(toolItems.length, 1, 'content_block_start + tool_use update must deduplicate into 1 timeline item');
    assert.equal(toolItems[0].durationMs, 42);
    assert.equal(toolItems[0].ok, true);

    // Verify GET /api/runner/runs/:id/events returns persisted events & timeline
    const evRes = await owner('GET', `/api/runner/runs/${runId1}/events`);
    assert.equal(evRes.status, 200, JSON.stringify(evRes.json));
    const types = new Set(evRes.json.events.map((e) => e.type));
    assert.ok(types.has('thinking'));
    assert.ok(types.has('tool_start'));
    assert.ok(types.has('tool_end'));
    assert.ok(types.has('plan'));
    assert.ok(types.has('usage_live'));
    assert.ok(types.has('file_edit'));
    assert.ok(types.has('checkpoint'));
    assert.equal(beforeHooks.length, 1);
    assert.equal(afterHooks.length, 1);

    // Verify SSE run_event included thinking_delta too
    assert.ok(sse.events.some((e) => e.event === 'run_event' && e.data.type === 'thinking_delta'));

    // 2. Per-turn override on same channel (#general) reuses live session WITHOUT respawning!
    const countBeforeOverride = factoryCalls.length;
    // Also exercise direct msg.meta.overrides (Wave 2 contract) taking precedence over channel overrides!
    hub.runtime.postAndBroadcast({
      channel: 'general',
      sender: 'human',
      body: '@v3bot second turn live override',
      meta: { actor: 'human', overrides: { model: 'haiku', effort: 'low' } },
    });
    const fin2 = await sse.waitFor((e) => e.event === 'run_finished' && e.data.run_id !== runId1, 8000, 'override run');
    assert.equal(factoryCalls.length, countBeforeOverride, 'live per-turn override must NOT respawn persistent session');
    assert.match(hub.db.getMessage(fin2.data.message_seq).body, /model=haiku/);
    assert.match(hub.db.getMessage(fin2.data.message_seq).body, /effort=low/);

    // 3. Per-channel session isolation: #feature-x spawns its OWN isolated session with separate runner_sessions row!
    await owner('POST', '/api/messages', {
      channel: 'feature-x',
      sender: 'human',
      body: '@v3bot isolated channel turn',
    });
    const fin3 = await sse.waitFor((e) => e.event === 'run_finished' && e.data.message_seq > fin2.data.message_seq, 8000, 'feature-x run');
    assert.equal(factoryCalls.length, countBeforeOverride + 1, 'different channel must start its own session');
    const uid = runner.agents.get('v3bot').config.uid;
    const sessGeneral = runner.store.getSession(uid, 'general');
    const sessFeature = runner.store.getSession(uid, 'feature-x');
    assert.ok(sessGeneral && sessFeature);
    assert.notEqual(sessGeneral.session_id, sessFeature.session_id, 'channel sessions must have distinct provider session IDs');

    // 4. Visible Editable Prompt Queue: CRUD + reorder + steer + SSE run_queue
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@v3bot HOLD_TURN' });
    await sse.waitFor((e) => e.event === 'run_started' && e.data.run.trigger_seq > fin3.data.message_seq, 8000, 'hold start');
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@v3bot queued_alpha' });
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@v3bot queued_beta' });
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@v3bot queued_gamma' });

    const qList = await owner('GET', '/api/runner/agents/v3bot/queue');
    assert.equal(qList.status, 200);
    assert.equal(qList.json.queue.length, 3);
    const [qA, qB, qC] = qList.json.queue;

    // Edit beta text
    const patched = await owner('PATCH', `/api/runner/agents/v3bot/queue/${qB.id}`, { text: '@v3bot queued_beta_EDITED', mode: 'steer' });
    assert.equal(patched.status, 200);
    assert.equal(patched.json.queue[0].id, qB.id, 'steer mode promotes item to front');
    assert.equal(patched.json.queue[0].text, '@v3bot queued_beta_EDITED');

    // Reorder: gamma first, then beta, then alpha
    const reordered = await owner('POST', '/api/runner/agents/v3bot/queue/reorder', { orderedIds: [qC.id, qB.id, qA.id] });
    assert.equal(reordered.status, 200);
    assert.deepEqual(
      reordered.json.queue.map((x) => x.id),
      [qC.id, qB.id, qA.id],
    );

    // Delete alpha
    const deleted = await owner('DELETE', `/api/runner/agents/v3bot/queue/${qA.id}`);
    assert.equal(deleted.status, 200);
    assert.deepEqual(
      deleted.json.queue.map((x) => x.id),
      [qC.id, qB.id],
    );
    assert.ok(sse.events.some((e) => e.event === 'run_queue' && e.data.agent_id === 'v3bot'));

    // Release hold and verify gamma runs before beta_EDITED, and alpha never runs
    holdFirstTurn();
    const afterHoldMsgs = [];
    const finHold = await sse.waitFor((e) => e.event === 'run_finished' && e.data.message_seq > fin3.data.message_seq, 8000);
    const finGamma = await sse.waitFor((e) => e.event === 'run_finished' && e.data.message_seq > finHold.data.message_seq, 8000);
    const finBeta = await sse.waitFor((e) => e.event === 'run_finished' && e.data.message_seq > finGamma.data.message_seq, 8000);
    afterHoldMsgs.push(hub.db.getMessage(finGamma.data.message_seq).body, hub.db.getMessage(finBeta.data.message_seq).body);
    assert.match(afterHoldMsgs[0], /queued_gamma/);
    assert.match(afterHoldMsgs[1], /queued_beta_EDITED/);

    // 5. Session Compaction saves summary memory and clears channel session cleanly
    const compacted = await owner('POST', '/api/runner/agents/v3bot/compact', { channel: 'general' });
    assert.equal(compacted.status, 200, JSON.stringify(compacted.json));
    assert.equal(compacted.json.ok, true);
    assert.ok(compacted.json.memory_id);
    assert.equal(runner.store.getSession(uid, 'general'), null, '#general session cleared');
    assert.ok(runner.store.getSession(uid, 'feature-x'), '#feature-x session untouched');
  } finally {
    sse.close();
    await cleanup();
    try {
      fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      /* ignore transient Windows AV/handle locks on temp dir */
    }
  }
});

// ---------------------------------------------------------------------------
// 10. Legacy v2 runner_sessions migration + Async worktree helper
// ---------------------------------------------------------------------------
test('Legacy v2 runner_sessions migrates without data loss and async ensureAgentWorktree/removeAgentWorktree work cleanly', async () => {
  // 1. Legacy migration: simulate pre-v3.0 runner_sessions table (no channel_id column)
  const { DatabaseSync } = await import('node:sqlite');
  const rawDb = new DatabaseSync(':memory:');
  rawDb.exec(`
    CREATE TABLE runner_sessions (
      instance_uid TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      session_id TEXT NOT NULL,
      prompt_hash TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );
    INSERT INTO runner_sessions (instance_uid, agent_id, provider, session_id, prompt_hash, updated_at)
    VALUES ('uid_legacy_1', 'claude', 'claude', 'legacy_sess_abc', 'h1', '2026-11-01T00:00:00.000Z');
  `);
  const fakeHub = {
    db: rawDb,
    addColumnIfMissing(table, col, def) {
      const cols = rawDb.prepare(`PRAGMA table_info(${table})`).all();
      if (!cols.some((c) => c.name === col)) rawDb.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
    },
  };
  const store = new RunnerStore(fakeHub);
  // Existing global row preserved and accessible via #general fallback AND bare getSession(uid)
  assert.equal(store.getSession('uid_legacy_1', 'general')?.session_id, 'legacy_sess_abc');
  assert.equal(store.getSession('uid_legacy_1')?.session_id, 'legacy_sess_abc');
  // New distinct channel does NOT bleed legacy #general context!
  assert.equal(store.getSession('uid_legacy_1', 'other-room'), null);
  store.setSession('uid_legacy_1', 'claude', 'claude', 'other_sess_xyz', 'h1', 'other-room');
  assert.equal(store.getSession('uid_legacy_1', 'other-room')?.session_id, 'other_sess_xyz');
  assert.equal(store.getSession('uid_legacy_1', 'general')?.session_id, 'legacy_sess_abc');
  rawDb.close();

  // 2. Async ensureAgentWorktree + removeAgentWorktree
  const repoDir = mkTmp('ahub-v3-wt-repo-');
  const wtParent = mkTmp('ahub-v3-wt-out-');
  const wtDir = path.join(wtParent, 'wt');
  try {
    execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@agent-hub.local'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir, stdio: 'ignore' });
    fs.writeFileSync(path.join(repoDir, 'README.md'), 'init\n', 'utf8');
    execFileSync('git', ['add', 'README.md'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' });

    const created = await ensureAgentWorktree({ repoDir, worktreeDir: wtDir, agentId: 'wt-async' });
    assert.equal(created.exists, true);
    assert.equal(created.created, true);
    assert.equal(created.dirty, false);

    const reused = await ensureAgentWorktree({ repoDir, worktreeDir: wtDir, agentId: 'wt-async' });
    assert.equal(reused.created, false);

    const removed = await removeAgentWorktree({ repoDir, worktreeDir: wtDir, force: false });
    assert.equal(removed.ok, true);
    assert.equal(removed.removed, true);
  } finally {
    fs.rmSync(repoDir, { recursive: true, force: true });
    fs.rmSync(wtParent, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 11. ClaudeSession streaming thinking_delta + content_block_start tool_start + live usage + multimodal image
// ---------------------------------------------------------------------------
test('ClaudeSession emits thinking_delta, immediate content_block_start tool_start, live usage, and forwards base64 images', async () => {
  const dir = mkTmp('ahub-v3-claude-stream-');
  const fakeScript = path.join(dir, 'fake-claude-v3.mjs');
  fs.writeFileSync(
    fakeScript,
    `
import readline from 'node:readline';
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.type === 'user') {
    const content = msg.message.content;
    const hasImg = Array.isArray(content) && content.some((b) => b.type === 'image' && b.source?.type === 'base64');
    out({ type: 'system', subtype: 'init', session_id: 'cl_v3_1', model: 'claude-sonnet-4-6', tools: ['Read'] });
    out({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm1', model: 'claude-sonnet-4-6', usage: { input_tokens: 500, cache_read_input_tokens: 200, output_tokens: 0 } } } });
    out({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } } });
    out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Checking image...' } } });
    out({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } });
    out({ type: 'stream_event', event: { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tu_1', name: 'Read', input: {} } } });
    out({ type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 'tu_1', name: 'Read', input: { file_path: 'a.js' } }] } });
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: 'file ok', is_error: false }] } });
    out({ type: 'stream_event', event: { type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: 'hasImg=' + hasImg } } });
    out({ type: 'result', is_error: false, result: 'hasImg=' + hasImg, session_id: 'cl_v3_1', total_cost_usd: 0.01, usage: { input_tokens: 500, cache_read_input_tokens: 200, output_tokens: 40 }, modelUsage: { 'claude-sonnet-4-6': { contextWindow: 200000 } } });
  }
});
`,
    'utf8',
  );
  try {
    const sess = new ClaudeSession({
      config: normalizeAgentConfig({ id: 'clv3', provider: 'claude', model: 'sonnet' }),
      command: { file: process.execPath, prefixArgs: [fakeScript] },
      cwd: dir,
      env: process.env,
    });
    const events = [];
    sess.on('thinking_delta', (e) => events.push({ kind: 'thinking_delta', ...e }));
    sess.on('thinking', (e) => events.push({ kind: 'thinking', ...e }));
    sess.on('tool', (e) => events.push({ kind: 'tool', ...e }));
    sess.on('tool_result', (e) => events.push({ kind: 'tool_result', ...e }));
    sess.on('usage', (e) => events.push({ kind: 'usage', ...e }));
    const endP = new Promise((resolve) => sess.once('turn_end', resolve));

    sess.sendTurn('inspect image', {
      images: [{ mime: 'image/png', base64: 'AAAA' }],
    });
    const end = await endP;
    await sess.stop();

    assert.equal(end.ok, true);
    assert.equal(end.resultText, 'hasImg=true');
    assert.equal(end.contextWindow, 200000);
    assert.ok(events.some((e) => e.kind === 'thinking_delta' && e.delta === 'Checking image...'));
    assert.ok(events.some((e) => e.kind === 'thinking' && e.text === 'Checking image...'));
    const toolStarts = events.filter((e) => e.kind === 'tool');
    assert.equal(toolStarts.length, 2);
    assert.equal(toolStarts[0].update, undefined);
    assert.equal(toolStarts[1].update, true);
    assert.equal(toolStarts[1].summary, 'a.js');
    const tr = events.find((e) => e.kind === 'tool_result');
    assert.equal(tr.ok, true);
    assert.equal(typeof tr.durationMs, 'number');
    assert.ok(events.some((e) => e.kind === 'usage' && e.contextUsed === 700));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 12. v3.0.3 Fix #1: Mid-word \n\n streaming corruption (Codex & Claude)
// ---------------------------------------------------------------------------
test('v3.0.3 Fix #1: Codex & Claude never insert \\n\\n mid-word on interleaved parallel tool calls, but still separate new items/blocks', async () => {
  const dir = mkTmp('ahub-v303-stream-');
  const codexScript = path.join(dir, 'fake-codex-midword.mjs');
  fs.writeFileSync(
    codexScript,
    `
import readline from 'node:readline';
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') return out({ id: m.id, result: { userAgent: 'test/1.0' } });
  if (m.method === 'thread/start') return out({ id: m.id, result: { thread: { id: 'thr_mw' }, model: 'gpt-5-codex' } });
  if (m.method === 'turn/start') {
    const prompt = (m.params?.input || []).map((x) => x.text || '').join('');
    out({ id: m.id, result: { turn: { id: 't1', status: 'inProgress' } } });
    if (prompt.includes('CASE_SAME_ITEM')) {
      // Interleaved tool call while streaming the SAME itemId must NOT split "Clarity",
      // while a subsequent NEW itemId after the tool DOES get a paragraph break.
      out({ method: 'item/agentMessage/delta', params: { itemId: 'msg_1', delta: 'Cl' } });
      out({ method: 'item/started', params: { item: { id: 'cmd_1', type: 'commandExecution', command: 'git status' } } });
      out({ method: 'item/agentMessage/delta', params: { itemId: 'msg_1', delta: 'arity' } });
      out({ method: 'item/completed', params: { item: { id: 'cmd_1', type: 'commandExecution', exitCode: 0, status: 'completed' } } });
      out({ method: 'item/agentMessage/delta', params: { itemId: 'msg_2', delta: 'Next paragraph.' } });
    } else if (prompt.includes('CASE_NO_ID_MIDWORD')) {
      // Missing itemId mid-word ("The Stacks swap" + tool + " is merged") must NOT split;
      // sentence-ending punctuation before tool DOES split.
      out({ method: 'item/agentMessage/delta', params: { delta: 'The Stacks swap' } });
      out({ method: 'item/started', params: { item: { id: 'cmd_2', type: 'commandExecution', command: 'git status' } } });
      out({ method: 'item/agentMessage/delta', params: { delta: ' is merged.' } });
      out({ method: 'item/started', params: { item: { id: 'cmd_3', type: 'commandExecution', command: 'git diff' } } });
      out({ method: 'item/agentMessage/delta', params: { delta: 'All checks passed.' } });
    }
    out({ method: 'turn/completed', params: { turn: { id: 't1', status: 'completed' } } });
  }
});
`,
    'utf8',
  );

  const claudeScript = path.join(dir, 'fake-claude-midword.mjs');
  fs.writeFileSync(
    claudeScript,
    `
import readline from 'node:readline';
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.type === 'user') {
    out({ type: 'system', subtype: 'init', session_id: 'cl_mw_1', model: 'claude-sonnet-4-6', tools: ['Read'] });
    out({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm1', model: 'claude-sonnet-4-6' } } });
    out({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } });
    out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Cl' } } });
    // Parallel tool block interleaved with same text block m1:0
    out({ type: 'stream_event', event: { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tu_p1', name: 'Read', input: {} } } });
    out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'arity' } } });
    out({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } });
    // New text block after tool call MUST insert \\n\\n
    out({ type: 'stream_event', event: { type: 'content_block_start', index: 2, content_block: { type: 'text', text: '' } } });
    out({ type: 'stream_event', event: { type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: 'Done!' } } });
    out({ type: 'result', is_error: false, result: 'Clarity\\n\\nDone!', session_id: 'cl_mw_1', total_cost_usd: 0.002 });
  }
});
`,
    'utf8',
  );

  try {
    const cx = new CodexAppServerSession({
      config: normalizeAgentConfig({ id: 'cxmw', provider: 'codex', approvalMode: 'ask', model: 'gpt-5-codex' }),
      command: { file: process.execPath, prefixArgs: [codexScript] },
      cwd: dir,
      env: process.env,
    });
    let streamed1 = '';
    const onText1 = ({ delta }) => (streamed1 += delta);
    cx.on('text', onText1);
    let endP = new Promise((r) => cx.once('turn_end', r));
    await cx.sendTurn('CASE_SAME_ITEM');
    const end1 = await endP;
    assert.equal(streamed1, 'Clarity\n\nNext paragraph.');
    assert.equal(end1.resultText, 'Clarity\n\nNext paragraph.');

    cx.off('text', onText1);
    let streamed2 = '';
    cx.on('text', ({ delta }) => (streamed2 += delta));
    endP = new Promise((r) => cx.once('turn_end', r));
    await cx.sendTurn('CASE_NO_ID_MIDWORD');
    const end2 = await endP;
    assert.equal(streamed2, 'The Stacks swap is merged.\n\nAll checks passed.');
    assert.equal(end2.resultText, 'The Stacks swap is merged.\n\nAll checks passed.');
    await cx.stop();

    const cl = new ClaudeSession({
      config: normalizeAgentConfig({ id: 'clmw', provider: 'claude', model: 'sonnet' }),
      command: { file: process.execPath, prefixArgs: [claudeScript] },
      cwd: dir,
      env: process.env,
    });
    let clStreamed = '';
    cl.on('text', ({ delta }) => (clStreamed += delta));
    const clEndP = new Promise((r) => cl.once('turn_end', r));
    cl.sendTurn('test parallel tool');
    await clEndP;
    await cl.stop();
    assert.equal(clStreamed, 'Clarity\n\nDone!');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 13. v3.0.3 Fix #2: Codex app-server #onExit preserves model, costUsd, lastStepUsage, contextWindow
// ---------------------------------------------------------------------------
test('v3.0.3 Fix #2: Codex app-server captures activeModel across notifications and preserves costUsd/model/contextWindow on unexpected #onExit', async () => {
  const dir = mkTmp('ahub-v303-codex-crash-');
  const crashScript = path.join(dir, 'fake-codex-crash.mjs');
  fs.writeFileSync(
    crashScript,
    `
import readline from 'node:readline';
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') return out({ id: m.id, result: { userAgent: 'test/1.0' } });
  // Intentionally omit top-level res.model; supply model on turn/started and thread/tokenUsage/updated instead!
  if (m.method === 'thread/start') return out({ id: m.id, result: { thread: { id: 'thr_crash' } } });
  if (m.method === 'turn/start') {
    out({ id: m.id, result: { turn: { id: 't_crash', status: 'inProgress' } } });
    out({ method: 'turn/started', params: { turn: { id: 't_crash', model: 'gpt-5-codex' } } });
    out({ method: 'item/agentMessage/delta', params: { itemId: 'm1', delta: 'Partial progress...' } });
    out({
      method: 'thread/tokenUsage/updated',
      params: {
        tokenUsage: {
          modelContextWindow: 400000,
          last: { inputTokens: 100000, cachedInputTokens: 20000, outputTokens: 10000 },
        },
      },
    });
    setTimeout(() => process.exit(1), 40);
  }
});
`,
    'utf8',
  );

  try {
    const sess = new CodexAppServerSession({
      // Intentionally leave config.model blank to verify runtime model discovery
      config: normalizeAgentConfig({ id: 'cxcrash', provider: 'codex', approvalMode: 'ask', model: '' }),
      command: { file: process.execPath, prefixArgs: [crashScript] },
      cwd: dir,
      env: process.env,
    });
    const endP = new Promise((r) => sess.once('turn_end', r));
    await sess.sendTurn('do work then crash');
    const end = await endP;

    assert.equal(end.ok, false);
    assert.equal(end.model, 'gpt-5-codex', 'must capture model from turn/started when config.model is blank');
    assert.ok(end.costUsd > 0, `expected non-zero costUsd on crash exit, got ${end.costUsd}`);
    assert.equal(end.contextWindow, 400000);
    assert.deepEqual(end.lastStepUsage, { inputTokens: 100000, cachedInputTokens: 20000, outputTokens: 10000 });
    assert.equal(end.resultText, 'Partial progress...');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 14. v3.0.3 Fix #3: Fatal Auth Error Recovery, Error Deduplication, Stale Session Eviction & Offline Sync
// ---------------------------------------------------------------------------
test('v3.0.3 Fix #3: Fatal auth errors deduplicate error text, evict stale sessions, set auth_paused/offline, notify onAfterTurn, and clear on recovery', async () => {
  // Unit checks for isFatalAuthError
  for (const sample of [
    'Not logged in · Please run /login',
    'Please run /login to continue',
    'API Error: authentication_error',
    'invalid_api_key provided',
    'Invalid API key',
    'OAuth token has expired',
    'HTTP Unauthorized (401)',
    '401 Unauthorized',
    'Login required',
  ]) {
    assert.equal(isFatalAuthError(sample), true, `expected fatal auth match for: ${sample}`);
  }
  assert.equal(isFatalAuthError('Command exited with code 1'), false);
  assert.equal(isFatalAuthError('Request timed out'), false);

  const createdSessions = [];
  const afterTurns = [];
  let failWithAuth = true;

  const { hub, url, owner, cleanup } = await startHub({
    runnerSessionFactory: (_provider, opts) => {
      const idx = createdSessions.length + 1;
      const s = new MockAdapterSession((sess) => {
        sess.emit('session', { sessionId: `sess_auth_${idx}`, model: 'sonnet' });
        if (failWithAuth) {
          const errMsg = 'Not logged in · Please run /login';
          sess.emit('text', { delta: errMsg });
          sess.emit('turn_end', {
            ok: false,
            resultText: errMsg,
            costUsd: 0,
            usage: null,
            sessionId: `sess_auth_${idx}`,
            error: errMsg,
            denials: [],
          });
          return;
        }
        sess.emit('text', { delta: `Recovered cleanly on session #${idx}` });
        sess.emit('turn_end', {
          ok: true,
          resultText: `Recovered cleanly on session #${idx}`,
          costUsd: 0.001,
          usage: { input_tokens: 20, output_tokens: 10 },
          sessionId: `sess_auth_${idx}`,
          error: null,
          denials: [],
        });
      });
      s._resumeArg = opts.resumeSessionId;
      createdSessions.push(s);
      return s;
    },
  });

  const runner = hub.runtime.runner;
  const origAfter = runner.onAfterTurn;
  runner.onAfterTurn = async (info) => {
    afterTurns.push(info);
    return origAfter ? origAfter(info) : null;
  };

  const sse = sseCollector(url);
  await sse.ready;

  try {
    const created = await owner('POST', '/api/runner/agents', {
      id: 'authbot',
      provider: 'claude',
      hubTools: false,
      contextMessages: 0,
    });
    assert.equal(created.status, 201);

    // 1. Trigger fatal auth failure
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@authbot check status' });
    const fin1 = await sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'authbot', 8000, 'auth fail finish');
    assert.equal(fin1.data.status, 'error');

    // Error text must appear ONCE (deduplicated)
    const errMsg = hub.db.getMessage(fin1.data.message_seq);
    assert.equal(errMsg.body, '**Run failed:** Not logged in · Please run /login');

    // Stale persistent session must be stopped AND cleared from runner_sessions
    assert.equal(createdSessions.length, 1);
    assert.equal(createdSessions[0].stopped, true, 'stale CLI process must be stopped immediately');
    const uid = runner.agents.get('authbot').config.uid;
    assert.equal(runner.store.getSession(uid, 'general'), null, 'stale session_id must be evicted from store');

    // Agent state and DB row must reflect auth_paused + offline
    const agAfterFail = (await owner('GET', '/api/runner/agents/authbot')).json.agent;
    assert.equal(agAfterFail.state.auth_paused, true);
    assert.match(agAfterFail.state.auth_paused_reason, /Not logged in/);
    assert.equal(agAfterFail.state.status, 'auth_paused');
    const dbRow = hub.db.getAgent('authbot');
    assert.equal(dbRow.status, 'offline');
    assert.equal(dbRow.metadata.auth_paused, true);

    // onAfterTurn must receive fatalAuth: true + error string
    assert.equal(afterTurns.length, 1);
    assert.equal(afterTurns[0].fatalAuth, true);
    assert.match(afterTurns[0].error, /Not logged in/);

    // Auto-pausing (enabled: false) must NOT clear auth_paused
    await owner('PATCH', '/api/runner/agents/authbot', { enabled: false });
    assert.equal((await owner('GET', '/api/runner/agents/authbot')).json.agent.state.auth_paused, true);

    // Re-enabling via updateAgent({ enabled: true }) clears auth_paused
    await owner('PATCH', '/api/runner/agents/authbot', { enabled: true });
    assert.equal((await owner('GET', '/api/runner/agents/authbot')).json.agent.state.auth_paused, false);

    // Trigger fatal auth failure a second time, verify automatic mention is ignored while auth_paused,
    // then recover via wakeAgent(..., { meta: { manual_wake: true } }) with a brand-new session!
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@authbot second fail' });
    const fin2 = await sse.waitFor(
      (e) => e.event === 'run_finished' && e.data.agent === 'authbot' && e.data.run_id !== fin1.data.run_id,
      8000,
    );
    assert.equal((await owner('GET', '/api/runner/agents/authbot')).json.agent.state.auth_paused, true);

    // Ordinary mention while auth_paused must not spawn a 3rd session
    const countBeforeBlocked = createdSessions.length;
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@authbot ignored while paused' });
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(createdSessions.length, countBeforeBlocked, 'ordinary mention must not fire while auth_paused');

    // User runs /login and triggers manual wake via wakeAgent -> clears auth_paused & spawns fresh session (resumeSessionId: null)
    failWithAuth = false;
    const wakeRes = runner.wakeAgent('authbot', {
      seq: null,
      channel: 'general',
      sender: 'human',
      to: ['authbot'],
      mentions: ['authbot'],
      body: '@authbot wake after login',
      meta: { actor: 'human', manual_wake: true },
    });
    assert.equal(wakeRes.ok, true);
    const fin3 = await sse.waitFor(
      (e) => e.event === 'run_finished' && e.data.agent === 'authbot' && e.data.run_id !== fin1.data.run_id && e.data.run_id !== fin2.data.run_id,
      8000,
    );
    assert.equal(fin3.data.status, 'done');
    assert.equal(createdSessions[createdSessions.length - 1]._resumeArg, null, 'recovered session must NOT resume stale session_id');
    assert.match(hub.db.getMessage(fin3.data.message_seq).body, /Recovered cleanly/);
    assert.equal((await owner('GET', '/api/runner/agents/authbot')).json.agent.state.auth_paused, false);

    // Also verify resetSession clears auth_paused cleanly
    runner.agents.get('authbot').authPaused = true;
    runner.agents.get('authbot').authPausedReason = 'Login required';
    const resetRes = await owner('POST', '/api/runner/agents/authbot/reset', {});
    assert.equal(resetRes.status, 200);
    assert.equal((await owner('GET', '/api/runner/agents/authbot')).json.agent.state.auth_paused, false);
  } finally {
    sse.close();
    await cleanup();
  }
});

// ---------------------------------------------------------------------------
// 15. v3.0.3 Fix #4 & #5: Suppress empty "_Interrupted._" spam & duplicate hub_post dumps
// ---------------------------------------------------------------------------
test('v3.0.3 Fix #4 & #5: Suppress empty _Interrupted._ spam and duplicate hub_post dumps while keeping partial interrupts and status-ACK replies', async () => {
  // Unit checks for isDuplicateOfHubPost
  assert.equal(isDuplicateOfHubPost('', { kind: 'status', body: 'working' }), true);
  assert.equal(isDuplicateOfHubPost('Found the root cause in line 42.', { kind: 'status', body: 'Checking files...' }), false);
  assert.equal(isDuplicateOfHubPost('Posted my analysis in #general.', { kind: 'chat', body: 'Full analysis of the swap bug...' }), true);
  assert.equal(
    isDuplicateOfHubPost(
      'The Stacks Clarity swap contract had a reentrancy issue in swap-exact-tokens when fee recipient was untrusted and has been fixed and merged cleanly into main.',
      {
        kind: 'review',
        body: 'The Stacks Clarity swap contract had a reentrancy issue in swap-exact-tokens when fee recipient was untrusted and has been fixed and merged cleanly into main with unit tests.',
      },
    ),
    true,
  );

  let holdSilentInterrupt = null;
  let markSilentEntered = null;
  const silentEntered = new Promise((r) => (markSilentEntered = r));
  let holdPartialInterrupt = null;
  let capturedSystemPrompt = '';

  const { hub, url, owner, cleanup } = await startHub({
    runnerSessionFactory: (_provider, opts) => {
      capturedSystemPrompt = opts.systemPrompt || '';
      return new MockAdapterSession(async (s, text) => {
        if (text.includes('SILENT_INTERRUPT')) {
          await new Promise((resolve) => {
            holdSilentInterrupt = resolve;
            s.once('_interrupted', resolve);
            markSilentEntered();
          });
          // Zero streamed text AND zero resultText
          s.emit('turn_end', {
            ok: false,
            resultText: '',
            costUsd: 0.002,
            usage: { input_tokens: 50, output_tokens: 0 },
            sessionId: 's_int_1',
            error: 'Interrupted by the human.',
            denials: [],
          });
          return;
        }
        if (text.includes('PARTIAL_INTERRUPT')) {
          s.emit('text', { delta: 'Started investigating the issue' });
          await new Promise((resolve) => {
            holdPartialInterrupt = resolve;
            s.once('_interrupted', resolve);
          });
          s.emit('turn_end', {
            ok: false,
            resultText: '',
            costUsd: 0.003,
            usage: { input_tokens: 80, output_tokens: 15 },
            sessionId: 's_int_1',
            error: 'Interrupted by the human.',
            denials: [],
          });
          return;
        }
        if (text.includes('HUB_POST_DUP_CHAT')) {
          // Simulate managed agent calling hub_post (non-managed message) then repeating in final text
          const sharedBody =
            'Audit complete: verified all three Clarity swap invariants, checked slippage bounds, confirmed arithmetic overflow guards, and verified fee accounting matches spec.';
          hub.runtime.postAndBroadcast({
            channel: 'general',
            sender: 'dedupbot',
            kind: 'chat',
            body: sharedBody,
            meta: {},
          });
          s.emit('text', { delta: sharedBody });
          s.emit('turn_end', { ok: true, resultText: sharedBody, costUsd: 0.004, usage: { input_tokens: 100, output_tokens: 40 }, sessionId: 's_int_1', error: null, denials: [] });
          return;
        }
        if (text.includes('HUB_POST_EMPTY_FINAL')) {
          hub.runtime.postAndBroadcast({
            channel: 'general',
            sender: 'dedupbot',
            kind: 'decision',
            body: 'Decision: ship v3.0.3 after all tests pass.',
            meta: {},
          });
          s.emit('turn_end', { ok: true, resultText: '', costUsd: 0.001, usage: { input_tokens: 40, output_tokens: 5 }, sessionId: 's_int_1', error: null, denials: [] });
          return;
        }
        if (text.includes('HUB_POST_STATUS_ONLY')) {
          // Short early status ACK via hub_post, real answer ONLY in final text -> MUST post final text!
          hub.runtime.postAndBroadcast({
            channel: 'general',
            sender: 'dedupbot',
            kind: 'status',
            body: 'On it, checking the build logs...',
            meta: {},
          });
          const realAnswer = 'Build failed because NODE_ENV was unset in step 3; setting NODE_ENV=test fixes it.';
          s.emit('text', { delta: realAnswer });
          s.emit('turn_end', { ok: true, resultText: realAnswer, costUsd: 0.002, usage: { input_tokens: 60, output_tokens: 25 }, sessionId: 's_int_1', error: null, denials: [] });
        }
      });
    },
  });

  const sse = sseCollector(url);
  await sse.ready;

  try {
    const created = await owner('POST', '/api/runner/agents', {
      id: 'dedupbot',
      provider: 'claude',
      hubTools: true,
      contextMessages: 0,
    });
    assert.equal(created.status, 201);

    // A. Empty interrupt -> ZERO chat message posted, run still recorded cleanly
    const msgCountBeforeSilent = hub.db.readMessages({ channel: 'general', sender: 'dedupbot', limit: 50 }).length;
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@dedupbot SILENT_INTERRUPT' });
    const startSilent = await sse.waitFor((e) => e.event === 'run_started' && e.data.run.agent === 'dedupbot', 8000, 'silent start');
    await silentEntered;
    await owner('POST', '/api/runner/agents/dedupbot/interrupt');
    const finSilent = await sse.waitFor((e) => e.event === 'run_finished' && e.data.run_id === startSilent.data.run.run_id, 8000, 'silent finish');
    assert.equal(finSilent.data.status, 'interrupted');
    assert.equal(finSilent.data.message_seq, null, 'empty interrupt must not post a message');
    assert.equal(hub.db.readMessages({ channel: 'general', sender: 'dedupbot', limit: 50 }).length, msgCountBeforeSilent);
    const silentRun = hub.runtime.runner.store.getRun(startSilent.data.run.run_id);
    assert.equal(silentRun.status, 'interrupted');
    assert.equal(silentRun.reply_seq, null);
    assert.equal(silentRun.input_tokens, 50);
    // Also confirm system prompt has the hub_post anti-duplication instruction
    assert.match(capturedSystemPrompt, /do not repeat your final answer in both hub_post and your final text/i);

    // B. Partial text before interrupt -> posts partial text + _Interrupted._
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@dedupbot PARTIAL_INTERRUPT' });
    const startPartial = await sse.waitFor(
      (e) => e.event === 'run_started' && e.data.run.agent === 'dedupbot' && e.data.run.run_id !== startSilent.data.run.run_id,
      8000,
    );
    await sse.waitFor((e) => e.event === 'run_delta' && e.data.run_id === startPartial.data.run.run_id, 8000);
    await owner('POST', '/api/runner/agents/dedupbot/interrupt');
    const finPartial = await sse.waitFor((e) => e.event === 'run_finished' && e.data.run_id === startPartial.data.run.run_id, 8000);
    assert.equal(finPartial.data.status, 'interrupted');
    assert.ok(finPartial.data.message_seq > 0);
    assert.equal(hub.db.getMessage(finPartial.data.message_seq).body, 'Started investigating the issue\n\n_Interrupted._');

    // C. Duplicate hub_post (kind: 'chat') + overlapping final text -> suppresses duplicate & links reply_seq
    const beforeDup = hub.db.readMessages({ channel: 'general', sender: 'dedupbot', limit: 50 }).length;
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@dedupbot HUB_POST_DUP_CHAT' });
    const finDup = await sse.waitFor(
      (e) =>
        e.event === 'run_finished' &&
        e.data.agent === 'dedupbot' &&
        e.data.run_id !== startSilent.data.run.run_id &&
        e.data.run_id !== startPartial.data.run.run_id,
      8000,
    );
    const msgsAfterDup = hub.db.readMessages({ channel: 'general', sender: 'dedupbot', limit: 50 });
    assert.equal(msgsAfterDup.length, beforeDup + 1, 'must have ONLY the hub_post message, no duplicate managed dump');
    const hubPostMsg = msgsAfterDup[msgsAfterDup.length - 1];
    assert.equal(finDup.data.message_seq, hubPostMsg.seq);
    assert.equal(hub.runtime.runner.store.getRun(finDup.data.run_id).reply_seq, hubPostMsg.seq);

    // D. hub_post + empty final text -> suppresses _(no reply)_ & links reply_seq
    const beforeEmpty = hub.db.readMessages({ channel: 'general', sender: 'dedupbot', limit: 50 }).length;
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@dedupbot HUB_POST_EMPTY_FINAL' });
    const finEmpty = await sse.waitFor(
      (e) => e.event === 'run_finished' && e.data.agent === 'dedupbot' && e.data.message_seq > hubPostMsg.seq,
      8000,
    );
    const msgsAfterEmpty = hub.db.readMessages({ channel: 'general', sender: 'dedupbot', limit: 50 });
    assert.equal(msgsAfterEmpty.length, beforeEmpty + 1, 'must not post _(no reply)_ after hub_post');
    assert.equal(finEmpty.data.message_seq, msgsAfterEmpty[msgsAfterEmpty.length - 1].seq);

    // E. hub_post kind='status' ACK + real final answer -> MUST still post the real final answer!
    const beforeStatus = hub.db.readMessages({ channel: 'general', sender: 'dedupbot', limit: 50 }).length;
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@dedupbot HUB_POST_STATUS_ONLY' });
    const finStatus = await sse.waitFor(
      (e) => e.event === 'run_finished' && e.data.agent === 'dedupbot' && e.data.message_seq > finEmpty.data.message_seq,
      8000,
    );
    const msgsAfterStatus = hub.db.readMessages({ channel: 'general', sender: 'dedupbot', limit: 50 });
    assert.equal(msgsAfterStatus.length, beforeStatus + 2, 'must keep status ACK AND post real final answer');
    assert.match(hub.db.getMessage(finStatus.data.message_seq).body, /Build failed because NODE_ENV was unset/);
  } finally {
    if (holdSilentInterrupt) holdSilentInterrupt();
    if (holdPartialInterrupt) holdPartialInterrupt();
    sse.close();
    await cleanup();
  }
});

// ---------------------------------------------------------------------------
// 16. v3.0.3 Fix #6: Baseline git diff filtering (no false pre-existing untracked files)
// ---------------------------------------------------------------------------
test('v3.0.3 Fix #6: captureGitBaseline suppresses pre-existing untracked/dirty files and RunnerManager skips diff on untouched/failed runs', async () => {
  const repoDir = mkTmp('ahub-v303-baseline-');
  try {
    execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@agent-hub.local'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir, stdio: 'ignore' });
    const tracked = path.join(repoDir, 'app.js');
    fs.writeFileSync(tracked, 'export const v = 1;\n', 'utf8');
    execFileSync('git', ['add', 'app.js'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' });

    // Create 3 pre-existing untracked files + pre-existing dirty edit on app.js
    fs.writeFileSync(path.join(repoDir, 'watch_local.py'), '# local script\n', 'utf8');
    fs.writeFileSync(path.join(repoDir, 'watch_prs.py'), '# local script 2\n', 'utf8');
    fs.writeFileSync(path.join(repoDir, 'local_notes.md'), 'notes\n', 'utf8');
    fs.writeFileSync(tracked, 'export const v = 2;\n', 'utf8');

    const baseline = await captureGitBaseline(repoDir);
    assert.ok(baseline && baseline.untracked instanceof Set);
    assert.equal(baseline.untracked.size, 3);
    assert.ok(baseline.patchHash.length === 64);

    // 1. Untouched repo against baseline -> MUST return null (zero false "4 files changed"!)
    assert.equal(await captureGitDiff(repoDir, { baseline }), null);

    // 2. Adding a brand-new untracked file -> reports ONLY the newly created file (not the 3 pre-existing ones!)
    fs.writeFileSync(path.join(repoDir, 'created_in_run.txt'), 'new\n', 'utf8');
    const diffNewFile = await captureGitDiff(repoDir, { baseline });
    assert.ok(diffNewFile);
    assert.deepEqual(
      diffNewFile.files.map((f) => f.path),
      ['created_in_run.txt'],
    );

    // 3. Modifying tracked file after baseline -> reports tracked diff + only new untracked file
    fs.writeFileSync(tracked, 'export const v = 3;\n', 'utf8');
    const diffTracked = await captureGitDiff(repoDir, { baseline });
    assert.ok(diffTracked);
    const paths = diffTracked.files.map((f) => f.path);
    assert.ok(paths.includes('app.js'));
    assert.ok(paths.includes('created_in_run.txt'));
    assert.ok(!paths.includes('watch_local.py'), 'pre-existing untracked files must stay excluded');

    // 4. E2E RunnerManager: untouched run AND 0-tool failed run both record diff: null despite pre-existing untracked files
    const { url, owner, cleanup } = await startHub({
      rootDir: repoDir,
      runnerSessionFactory: () =>
        new MockAdapterSession(async (s, text) => {
          // Wait briefly so non-blocking captureGitBaseline completes
          await new Promise((r) => setTimeout(r, 120));
          if (text.includes('FAIL_ZERO_TOOLS')) {
            s.emit('turn_end', { ok: false, resultText: '', costUsd: 0, usage: null, sessionId: 's_b', error: 'API failure', denials: [] });
            return;
          }
          s.emit('text', { delta: 'Read-only answer' });
          s.emit('turn_end', { ok: true, resultText: 'Read-only answer', costUsd: 0.001, usage: { input_tokens: 10, output_tokens: 5 }, sessionId: 's_b', error: null, denials: [] });
        }),
    });
    const sse = sseCollector(url);
    await sse.ready;
    try {
      assert.equal(
        (await owner('POST', '/api/runner/agents', { id: 'diffbot', provider: 'claude', cwd: repoDir, hubTools: false, contextMessages: 0 })).status,
        201,
      );
      await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@diffbot inspect only' });
      const fin1 = await sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'diffbot', 8000);
      await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@diffbot FAIL_ZERO_TOOLS' });
      const fin2 = await sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'diffbot' && e.data.run_id !== fin1.data.run_id, 8000);
      // Let any pending async diff checks settle
      await new Promise((r) => setTimeout(r, 250));
      const d1 = await owner('GET', `/api/runner/runs/${fin1.data.run_id}/diff`);
      const d2 = await owner('GET', `/api/runner/runs/${fin2.data.run_id}/diff`);
      assert.equal(d1.json.diff, null, 'untouched read-only run must not attach pre-existing untracked files');
      assert.equal(d2.json.diff, null, '0-tool failed run must skip captureGitDiff completely');
    } finally {
      sse.close();
      await cleanup();
    }
  } finally {
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 17. v3.0.3 Fix #7: Windows pwsh/powershell/cmd unwrapping in evaluateAutoSafe
// ---------------------------------------------------------------------------
test('v3.0.3 Fix #7: unwrapWindowsShellCommand & evaluateAutoSafe allow safe in-workspace Windows shell reads and block escapes/chaining/mutations', () => {
  const workDir = mkTmp('ahub-v303-win-');
  const outsideDir = mkTmp('ahub-v303-win-out-');
  const roDir = path.join(workDir, 'pinned-ro');
  fs.mkdirSync(path.join(workDir, 'src'), { recursive: true });
  fs.mkdirSync(roDir, { recursive: true });
  const insideFile = path.join(workDir, 'src', 'app.js');
  const outsideFile = path.join(outsideDir, 'MEMORY.md');
  fs.writeFileSync(insideFile, 'console.log(1);\n', 'utf8');
  fs.writeFileSync(outsideFile, 'secret notes\n', 'utf8');

  try {
    // Direct unwrapWindowsShellCommand unit checks
    assert.equal(
      unwrapWindowsShellCommand('"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Command "git status"'),
      'git status',
    );
    assert.equal(
      unwrapWindowsShellCommand('pwsh -NoProfile -Command "Get-Content src/app.js"'),
      'Get-Content src/app.js',
    );
    assert.equal(
      unwrapWindowsShellCommand("powershell.exe -NoLogo -ExecutionPolicy Bypass -Command 'Select-String -Path src/app.js -Pattern foo'"),
      'Select-String -Path src/app.js -Pattern foo',
    );
    assert.equal(
      unwrapWindowsShellCommand('cmd.exe /c "git diff"'),
      'git diff',
    );
    assert.equal(
      unwrapWindowsShellCommand('"C:\\Windows\\System32\\cmd.exe" /d /s /c "dir src"'),
      'dir src',
    );
    // Outer chaining must NOT unwrap
    const chainedOuter = 'pwsh -Command "git status" && rm -rf .';
    assert.equal(unwrapWindowsShellCommand(chainedOuter), chainedOuter);
    // EncodedCommand must NOT unwrap
    const encoded = 'pwsh -EncodedCommand Z2l0IHN0YXR1cw==';
    assert.equal(unwrapWindowsShellCommand(encoded), encoded);

    const opts = { allowedRoots: [workDir], readOnlyDirs: [roDir], cwd: workDir };

    // ALLOWED: read-only git & PowerShell cmdlets strictly inside workspace
    assert.equal(
      evaluateAutoSafe('exec_command', { command: '"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Command "git status"' }, opts).allow,
      true,
    );
    assert.equal(
      evaluateAutoSafe('exec_command', { command: 'pwsh -NoProfile -Command "Get-Content src/app.js"' }, opts).allow,
      true,
    );
    assert.equal(
      evaluateAutoSafe('exec_command', { command: "powershell.exe -Command 'Select-String -Path src/app.js -Pattern console'" }, opts).allow,
      true,
    );
    assert.equal(
      evaluateAutoSafe('exec_command', { command: 'pwsh.exe -NoProfile -Command "Get-ChildItem src"' }, opts).allow,
      true,
    );
    assert.equal(
      evaluateAutoSafe('exec_command', { command: 'cmd.exe /c "git log -n 5"' }, opts).allow,
      true,
    );
    assert.equal(
      evaluateAutoSafe('exec_command', { command: `pwsh -Command "Get-Content '${insideFile}'"` }, opts).allow,
      true,
    );

    // BLOCKED: outside-workspace reads (Windows absolute path, temp outsideDir, .. traversal, ~, $env:)
    assert.equal(
      evaluateAutoSafe(
        'exec_command',
        { command: '"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Command "Get-Content C:\\Users\\dev\\.claude\\MEMORY.md"' },
        opts,
      ).allow,
      false,
      'outside Windows path MEMORY.md must be blocked',
    );
    assert.equal(
      evaluateAutoSafe('exec_command', { command: `pwsh -Command "Get-Content '${outsideFile}'"` }, opts).allow,
      false,
      'outsideFile must be blocked',
    );
    assert.equal(
      evaluateAutoSafe('exec_command', { command: 'pwsh -Command "Get-Content ../outside/secret.txt"' }, opts).allow,
      false,
    );
    assert.equal(
      evaluateAutoSafe('exec_command', { command: 'pwsh -Command "Get-Content ~/MEMORY.md"' }, opts).allow,
      false,
    );
    assert.equal(
      evaluateAutoSafe('exec_command', { command: 'pwsh -Command "Get-Content $env:USERPROFILE\\MEMORY.md"' }, opts).allow,
      false,
    );
    assert.equal(
      evaluateAutoSafe('exec_command', { command: 'pwsh -Command "Get-Content -Path:C:\\Users\\dev\\MEMORY.md"' }, opts).allow,
      false,
    );

    // BLOCKED: chaining (outer or inner), protected actions, mutations, destructive, encoded
    assert.equal(
      evaluateAutoSafe('exec_command', { command: 'pwsh -Command "git status" && rm -rf .' }, opts).allow,
      false,
    );
    assert.equal(
      evaluateAutoSafe('exec_command', { command: 'pwsh -Command "Get-Content src/app.js; Remove-Item src/app.js"' }, opts).allow,
      false,
    );
    assert.equal(
      evaluateAutoSafe('exec_command', { command: '"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Command "git push origin main"' }, opts).allow,
      false,
    );
    assert.equal(
      evaluateAutoSafe('exec_command', { command: 'powershell.exe -Command "Set-Content src/app.js hi"' }, opts).allow,
      false,
    );
    assert.equal(
      evaluateAutoSafe('exec_command', { command: `pwsh -Command "Set-Content '${path.join(roDir, 'locked.js')}' hi"` }, opts).allow,
      false,
    );
    assert.equal(
      evaluateAutoSafe('exec_command', { command: 'cmd.exe /c "git status && del src\\app.js"' }, opts).allow,
      false,
    );
    assert.equal(
      evaluateAutoSafe('exec_command', { command: 'pwsh -EncodedCommand Z2l0IHN0YXR1cw==' }, opts).allow,
      false,
    );
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('Batch 4 hardening: cross-provider fallbackModels auto-retry on quota error & POST /api/runner/runs/:id/retry with model switch', async () => {
  const attemptedModels = [];
  class QuotaSwitchSession extends EventEmitter {
    constructor(provider, opts) {
      super();
      this.provider = provider;
      this.opts = opts;
      this.alive = true;
      this.persistent = true;
    }
    sendTurn() {
      const model = this.opts.config.model || '';
      attemptedModels.push({ agent: this.opts.config.id, model });
      setTimeout(() => {
        if (!this.alive) return;
        if (model === 'quota-dead-model') {
          this.emit('turn_end', {
            ok: false,
            error: 'HTTP 402 Insufficient quota: credit balance exhausted for quota-dead-model',
          });
          return;
        }
        const reply = `Recovered on ${model}`;
        this.emit('text', { delta: reply });
        this.emit('turn_end', { ok: true, resultText: reply });
      }, 15);
    }
    interrupt() {}
    close() {
      this.alive = false;
    }
  }

  const ctx = await startHub({
    runnerSessionFactory: (provider, opts) => new QuotaSwitchSession(provider, opts),
  });
  try {
    // Part A: Automatic fallbackModels retry on non-openai-compat runner (ACP / OpenCode)
    const addAuto = await ctx.owner('POST', '/api/runner/agents', {
      id: 'oc-auto',
      provider: 'acp',
      preset: 'opencode',
      model: 'quota-dead-model',
      fallbackModels: ['healthy-backup-model'],
      approvalMode: 'auto_safe',
    });
    assert.equal(addAuto.status, 201);

    await ctx.owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@oc-auto run with fallback' });
    let autoMsg = null;
    for (let i = 0; i < 120; i++) {
      const msgs = (await ctx.call('GET', '/api/messages?channel=general&limit=20')).json.messages || [];
      autoMsg = msgs.find((m) => m.sender === 'oc-auto' && m.body.includes('Recovered on healthy-backup-model'));
      if (autoMsg) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(autoMsg, 'oc-auto must auto-retry on fallbackModels and post reply');
    assert.equal(autoMsg.meta?.fallback_from, 'quota-dead-model');
    assert.equal(autoMsg.meta?.model, 'healthy-backup-model');

    // Part B: Manual 1-click Switch Model & Retry on failed run (status === 'error')
    const addManual = await ctx.owner('POST', '/api/runner/agents', {
      id: 'oc-manual',
      provider: 'acp',
      preset: 'opencode',
      model: 'quota-dead-model',
      approvalMode: 'auto_safe',
    });
    assert.equal(addManual.status, 201);

    await ctx.owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@oc-manual hit quota' });
    let failedRun = null;
    for (let i = 0; i < 120; i++) {
      const runs = (await ctx.call('GET', '/api/runner/runs?agent=oc-manual')).json.runs || [];
      failedRun = runs.find((r) => r.status === 'error');
      if (failedRun) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(failedRun, 'oc-manual records failed run');
    assert.equal(failedRun.error_kind, 'quota');

    const retryRes = await ctx.owner('POST', `/api/runner/runs/${encodeURIComponent(failedRun.id)}/retry`, {
      model: 'switched-good-model',
      persistModel: true,
    });
    assert.equal(retryRes.status, 200, `expected 200 on failed run retry, got ${retryRes.status}: ${retryRes.text}`);

    let retryMsg = null;
    for (let i = 0; i < 120; i++) {
      const msgs = (await ctx.call('GET', '/api/messages?channel=general&limit=30')).json.messages || [];
      retryMsg = msgs.find((m) => m.sender === 'oc-manual' && m.body.includes('Recovered on switched-good-model'));
      if (retryMsg) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(retryMsg, 'retried run succeeds on newly switched model');

    const agentsAfter = (await ctx.call('GET', '/api/runner/agents')).json.agents || [];
    const manualAgent = agentsAfter.find((a) => a.config.id === 'oc-manual');
    assert.equal(manualAgent?.config?.model, 'switched-good-model', 'persistModel updates runner config');
  } finally {
    await ctx.cleanup();
  }
});
