import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createHubServer } from '../src/server.mjs';
import { executeTool } from '../src/mcp-core.mjs';
import { resolveCommand } from '../src/runners/env.mjs';

class MockAdapterSession extends EventEmitter {
  constructor(handler, { persistent = true } = {}) {
    super();
    this.persistent = persistent;
    this.handler = handler;
    this.alive = true;
    this.turns = [];
  }
  supportsLiveOverride() {
    return true;
  }
  sendTurn(text, turnOpts = {}) {
    this.turns.push({ text, turnOpts });
    Promise.resolve().then(() => this.handler(this, text, turnOpts));
  }
  respondPermission() {
    return true;
  }
  interrupt() {
    return true;
  }
  stop() {
    this.alive = false;
    return Promise.resolve();
  }
}

const TOKEN = 'ahub_test_token_blind_compare_0123456789abcdef0123';

// 1x1 transparent PNG
const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

function mkTmp(prefix) {
  const base = process.env.AGENT_HUB_TEST_TMP || os.tmpdir();
  return fs.mkdtempSync(path.join(base, prefix));
}

async function startHub(opts = {}) {
  const dir = mkTmp('ahub-v3-blind-');
  const hub = createHubServer({
    port: 0,
    host: '127.0.0.1',
    dataDir: dir,
    rootDir: dir,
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
  const asScoped = (scopedToken) => (method, p, body) =>
    req(method, p, body, { authorization: `Bearer ${scopedToken}` });

  const cleanup = async () => {
    await hub.close();
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
    } catch {
      /* best-effort temp dir cleanup on Windows */
    }
  };

  return { hub, dir, url, owner, call, asScoped, req, cookie, cleanup };
}

function sseCollector(url, { cookie = '', bearer = TOKEN } = {}) {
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
        headers: cookie ? { cookie } : { authorization: `Bearer ${bearer}` },
        signal: ac.signal,
      });
      const dec = new TextDecoder();
      let buf = '';
      let evName = 'message';
      for await (const chunk of res.body) {
        buf += dec.decode(chunk, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n\n')) !== -1) {
          const frame = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          let dataLines = [];
          evName = 'message';
          for (const line of frame.split(/\r?\n/)) {
            if (line.startsWith('event:')) evName = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
          }
          if (!dataLines.length) continue;
          let parsed = null;
          try {
            parsed = JSON.parse(dataLines.join('\n'));
          } catch {
            parsed = dataLines.join('\n');
          }
          if (evName === 'ready') markReady();
          notify({ event: evName, data: parsed });
        }
      }
    } catch {
      markReady?.();
    }
  })();

  const waitFor = (pred, timeoutMs = 4000) => {
    const existing = events.find(pred);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = waiters.findIndex((w) => w.timer === timer);
        if (idx !== -1) waiters.splice(idx, 1);
        reject(new Error(`Timed out waiting for SSE event (${events.map((e) => e.event).join(', ')})`));
      }, timeoutMs);
      waiters.push({ pred, resolve, timer });
    });
  };

  const close = () => {
    ac.abort();
    for (const w of waiters) clearTimeout(w.timer);
    waiters.length = 0;
  };

  return { events, ready, waitFor, close };
}

test('1-3: Blind Compare full lifecycle — creation, sealing, anti-anchoring isolation across MCP/REST/SSE, and auto-unseal', async () => {
  const { hub, url, owner, call, asScoped, cookie, cleanup } = await startHub();
  const ownerSse = sseCollector(url, { cookie });
  let codexSse = null;
  try {
    await ownerSse.ready;

    // Issue scoped participant tokens for @claude and @codex
    const tokClaudeRes = await owner('POST', '/api/tokens', { agent_id: 'claude', label: 'claude-blind' });
    const tokCodexRes = await owner('POST', '/api/tokens', { agent_id: 'codex', label: 'codex-blind' });
    assert.equal(tokClaudeRes.status, 201);
    assert.equal(tokCodexRes.status, 201);
    const claudeApi = asScoped(tokClaudeRes.json.token);
    const codexApi = asScoped(tokCodexRes.json.token);

    codexSse = sseCollector(url, { bearer: tokCodexRes.json.token });
    await codexSse.ready;

    // 1. Create blind round with @claude @codex (plus noise targets human/system/all that must be excluded)
    const createRes = await owner('POST', '/api/messages', {
      channel: 'general',
      to: ['claude', 'codex', 'human', 'system', 'all', 'claude'],
      body: '@claude @codex Compare PostgreSQL vs SQLite for local-first apps.',
      meta: { blind_compare: true, compare: true },
    });
    assert.equal(createRes.status, 201);
    const promptMsg = createRes.json.message;
    const round = promptMsg.meta?.blind_round;
    assert.ok(round, 'blind_round should be created on prompt');
    assert.match(round.id, /^bld_[a-f0-9-]{12}$/);
    assert.deepEqual(round.targets, ['claude', 'codex']);
    assert.deepEqual(round.submitted, []);
    assert.equal(round.status, 'sealed');
    assert.equal(round.revealed_at, null);
    assert.equal(promptMsg.meta.compare, true);
    assert.equal(promptMsg.meta.blind_compare, true);

    // Active blind rounds helper finds it
    const active = hub.db.getActiveBlindRounds('general');
    assert.equal(active.length, 1);
    assert.equal(active[0].seq, promptMsg.seq);

    // Owner SSE received blind_round_updated on creation
    const evCreated = await ownerSse.waitFor(
      (e) => e.event === 'blind_round_updated' && e.data?.round?.id === round.id && e.data?.round?.submitted?.length === 0,
    );
    assert.equal(evCreated.data.round.status, 'sealed');

    // A blind prompt with < 2 targets must NOT create a blind_round
    const singleRes = await owner('POST', '/api/messages', {
      channel: 'general',
      to: ['claude'],
      body: '@claude Single target should not seal',
      meta: { blind_compare: true },
    });
    assert.equal(singleRes.status, 201);
    assert.equal(singleRes.json.message.meta?.blind_round, undefined);

    // Start a live hub_wait for @codex BEFORE @claude submits (mentions_only: false!)
    // to verify @claude's sealed reply (even mentioning @codex!) does NOT wake @codex.
    const codexWaitPromise = executeTool(
      hub.runtime,
      'hub_wait',
      { agent: 'codex', since_seq: singleRes.json.message.seq, channel: 'general', mentions_only: false, timeout_seconds: 1 },
      'codex',
      null,
      { boundAgent: 'codex' },
    );

    // 2. @claude submits its independent answer (with canary text, screenshot, files, AND mentioning @codex!)
    const claudePostRes = await claudeApi('POST', '/api/messages', {
      channel: 'general',
      sender: 'claude',
      body: '@codex SECRET_CLAUDE_CANARY_9912: SQLite WAL wins for local-first zero-ops.',
      files: ['src/db.mjs'],
      screenshot: TINY_PNG_B64,
    });
    assert.equal(claudePostRes.status, 201);
    const claudeReply = claudePostRes.json.message;
    assert.equal(claudeReply.meta?.blind_round_id, round.id);
    assert.equal(claudeReply.meta?.blind_sealed, true);
    assert.equal(claudeReply.reply_to, promptMsg.seq, 'reply_to should default to blind prompt seq');

    // Wait for @codex's parked hub_wait to time out without waking on @claude's sealed reply!
    const codexWaitRes = await codexWaitPromise;
    assert.equal(codexWaitRes.woke, false, 'hub_wait must NOT wake @codex on @claude sealed reply');
    assert.equal(codexWaitRes.timeout, true);
    assert.deepEqual(codexWaitRes.messages, []);

    // Owner SSE got blind_round_updated (1/2 submitted), while @codex SSE did NOT see @claude's message or reply body
    const evSubmitted = await ownerSse.waitFor(
      (e) => e.event === 'blind_round_updated' && e.data?.round?.id === round.id && e.data?.round?.submitted?.includes('claude'),
    );
    assert.deepEqual(evSubmitted.data.round.submitted, ['claude']);
    assert.equal(evSubmitted.data.round.status, 'sealed');

    // Give SSE a brief tick and verify @codex SSE never received the canary
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(
      JSON.stringify(codexSse.events).includes('SECRET_CLAUDE_CANARY_9912'),
      false,
      'scoped SSE stream for @codex must NEVER contain @claude sealed draft',
    );

    // Verify @codex sees ZERO trace of @claude's sealed reply across ALL MCP & REST interfaces:
    // (a) MCP hub_read (channel, sender filter, reply_to filter, FTS5 query)
    const codexReadAll = await executeTool(hub.runtime, 'hub_read', { channel: 'general', limit: 50 }, 'codex', null, { boundAgent: 'codex' });
    assert.equal(codexReadAll.messages.some((m) => m.seq === claudeReply.seq), false);
    assert.equal(JSON.stringify(codexReadAll).includes('SECRET_CLAUDE_CANARY_9912'), false);

    const codexReadQuery = await executeTool(
      hub.runtime,
      'hub_read',
      { channel: 'general', query: 'SECRET_CLAUDE_CANARY_9912' },
      'codex',
      null,
      { boundAgent: 'codex' },
    );
    assert.equal(codexReadQuery.messages.length, 0);

    const codexReadSender = await executeTool(
      hub.runtime,
      'hub_read',
      { channel: 'general', sender: 'claude' },
      'codex',
      null,
      { boundAgent: 'codex' },
    );
    assert.equal(codexReadSender.messages.some((m) => m.seq === claudeReply.seq), false);

    // (b) MCP hub_thread
    const codexThread = await executeTool(hub.runtime, 'hub_thread', { seq: promptMsg.seq }, 'codex', null, { boundAgent: 'codex' });
    assert.equal(codexThread.root.seq, promptMsg.seq);
    assert.equal(codexThread.replies.length, 0, 'hub_thread must hide @claude sealed reply from @codex');

    await assert.rejects(
      () => executeTool(hub.runtime, 'hub_thread', { seq: claudeReply.seq }, 'codex', null, { boundAgent: 'codex' }),
      /sealed/i,
    );

    // (c) MCP hub_overview & hub_session_start
    const codexOverview = await executeTool(hub.runtime, 'hub_overview', { agent: 'codex' }, 'codex', null, { boundAgent: 'codex' });
    assert.equal(JSON.stringify(codexOverview).includes('SECRET_CLAUDE_CANARY_9912'), false);

    const codexSession = await executeTool(hub.runtime, 'hub_session_start', { agent: 'codex', channel: 'general' }, 'codex', null, { boundAgent: 'codex' });
    assert.equal(JSON.stringify(codexSession).includes('SECRET_CLAUDE_CANARY_9912'), false);

    // (d) MCP hub_wait called AFTER @claude submitted must ALSO not return @claude's sealed reply
    const codexWaitAfter = await executeTool(
      hub.runtime,
      'hub_wait',
      { agent: 'codex', since_seq: singleRes.json.message.seq, channel: 'general', mentions_only: false, timeout_seconds: 1 },
      'codex',
      null,
      { boundAgent: 'codex' },
    );
    assert.equal(codexWaitAfter.woke, false);
    assert.deepEqual(codexWaitAfter.messages, []);

    // (e) MCP hub_get_screenshot refuses fetching @claude's sealed screenshot for @codex, allows for @claude
    await assert.rejects(
      () => executeTool(hub.runtime, 'hub_get_screenshot', { seq: claudeReply.seq, index: 0 }, 'codex', null, { boundAgent: 'codex' }),
      /sealed/i,
    );
    const claudeOwnShot = await executeTool(
      hub.runtime,
      'hub_get_screenshot',
      { seq: claudeReply.seq, index: 0 },
      'claude',
      null,
      { boundAgent: 'claude' },
    );
    assert.equal(claudeOwnShot.seq, claudeReply.seq);

    // (f) REST GET /api/messages?agent=codex (both master token + ?agent=codex AND scoped token)
    const restAgentQuery = await call('GET', '/api/messages?channel=general&agent=codex&mark_read=false');
    assert.equal(restAgentQuery.status, 200);
    assert.equal(restAgentQuery.json.messages.some((m) => m.seq === claudeReply.seq), false);

    const restScopedMsgs = await codexApi('GET', '/api/messages?channel=general&mark_read=false');
    assert.equal(restScopedMsgs.status, 200);
    assert.equal(restScopedMsgs.json.messages.some((m) => m.seq === claudeReply.seq), false);

    const restScopedSingle = await codexApi('GET', `/api/messages/${claudeReply.seq}`);
    assert.equal(restScopedSingle.status, 403);

    const restScopedShot = await codexApi('GET', `/api/messages/${claudeReply.seq}/screenshot`);
    assert.equal(restScopedShot.status, 403);

    const restBlindAsCodex = await codexApi('GET', `/api/blind/${round.id}`);
    assert.equal(restBlindAsCodex.status, 200);
    assert.equal(restBlindAsCodex.json.round.status, 'sealed');
    assert.deepEqual(restBlindAsCodex.json.replies, [], 'GET /api/blind/:id must hide sibling sealed replies from @codex');

    // (g) Meanwhile, OWNER still sees round progress (1/2 submitted) and full round state!
    const restBlindAsOwner = await owner('GET', `/api/blind/${round.id}`);
    assert.equal(restBlindAsOwner.status, 200);
    assert.equal(restBlindAsOwner.json.round.status, 'sealed');
    assert.deepEqual(restBlindAsOwner.json.round.submitted, ['claude']);
    assert.equal(restBlindAsOwner.json.replies.length, 1);
    assert.equal(restBlindAsOwner.json.replies[0].seq, claudeReply.seq);

    // (h) And @claude can still read its OWN sealed draft!
    const claudeOwnRead = await claudeApi('GET', '/api/messages?channel=general&mark_read=false');
    assert.equal(claudeOwnRead.json.messages.some((m) => m.seq === claudeReply.seq), true);

    // 3. @codex submits its independent answer -> AUTO-UNSEAL!
    const codexPostRes = await codexApi('POST', '/api/messages', {
      channel: 'general',
      sender: 'codex',
      body: 'SECRET_CODEX_CANARY_7744: PostgreSQL wins for multi-writer durability and MVCC.',
    });
    assert.equal(codexPostRes.status, 201);
    const codexReply = codexPostRes.json.message;
    assert.equal(codexReply.meta?.blind_round_id, round.id);
    assert.equal(codexReply.meta?.blind_sealed, false, 'final submission auto-unseals immediately');
    assert.equal(codexReply.reply_to, promptMsg.seq);

    // blind_round_revealed SSE event fired
    const evRevealed = await ownerSse.waitFor(
      (e) => e.event === 'blind_round_revealed' && e.data?.round?.id === round.id,
    );
    assert.equal(evRevealed.data.round.status, 'revealed');
    assert.equal(evRevealed.data.round.revealed_by, 'auto');
    assert.ok(evRevealed.data.round.revealed_at);
    assert.deepEqual(evRevealed.data.round.submitted, ['claude', 'codex']);
    assert.equal(evRevealed.data.replies.length, 2);
    assert.ok(evRevealed.data.replies.every((r) => r.meta?.blind_sealed === false));

    // No active sealed blind rounds left
    assert.equal(hub.db.getActiveBlindRounds('general').length, 0);

    // Both models can now read EACH OTHER's answers and screenshots!
    const codexAfterRead = await executeTool(hub.runtime, 'hub_read', { channel: 'general', limit: 50 }, 'codex', null, { boundAgent: 'codex' });
    assert.equal(codexAfterRead.messages.some((m) => m.seq === claudeReply.seq), true);
    assert.equal(codexAfterRead.messages.some((m) => m.seq === codexReply.seq), true);

    const claudeAfterThread = await executeTool(hub.runtime, 'hub_thread', { seq: promptMsg.seq }, 'claude', null, { boundAgent: 'claude' });
    assert.equal(claudeAfterThread.replies.length, 2);

    const codexAfterShot = await executeTool(
      hub.runtime,
      'hub_get_screenshot',
      { seq: claudeReply.seq, index: 0 },
      'codex',
      null,
      { boundAgent: 'codex' },
    );
    assert.equal(codexAfterShot.seq, claudeReply.seq);

    const codexAfterBlind = await codexApi('GET', `/api/blind/${round.id}`);
    assert.equal(codexAfterBlind.status, 200);
    assert.equal(codexAfterBlind.json.round.status, 'revealed');
    assert.equal(codexAfterBlind.json.replies.length, 2);
  } finally {
    ownerSse.close();
    codexSse?.close();
    await cleanup();
  }
});

test('4: Manual POST /api/blind/:id/reveal unseals incomplete round (owner-only; scoped agent gets 403)', async () => {
  const { url, owner, asScoped, cookie, cleanup } = await startHub();
  const ownerSse = sseCollector(url, { cookie });
  try {
    await ownerSse.ready;

    const tokClaude = (await owner('POST', '/api/tokens', { agent_id: 'claude' })).json.token;
    const tokCodex = (await owner('POST', '/api/tokens', { agent_id: 'codex' })).json.token;
    const claudeApi = asScoped(tokClaude);
    const codexApi = asScoped(tokCodex);

    // 3-agent blind round
    const promptRes = await owner('POST', '/api/messages', {
      channel: 'general',
      body: '@claude @codex @gemini What is the safest lock strategy?',
      meta: { blind: true },
    });
    assert.equal(promptRes.status, 201);
    const roundId = promptRes.json.message.meta.blind_round.id;
    assert.deepEqual(promptRes.json.message.meta.blind_round.targets, ['claude', 'codex', 'gemini']);

    // Only @claude submits (1/3)
    const c1 = await claudeApi('POST', '/api/messages', {
      channel: 'general',
      sender: 'claude',
      body: 'INCOMPLETE_ROUND_CANARY_42: Use SQLite BEGIN IMMEDIATE.',
    });
    assert.equal(c1.status, 201);
    assert.equal(c1.json.message.meta.blind_sealed, true);

    // Scoped agent @codex attempts manual reveal -> MUST get 403!
    const forbiddenReveal = await codexApi('POST', `/api/blind/${roundId}/reveal`, {});
    assert.equal(forbiddenReveal.status, 403);

    // Confirm round is STILL sealed and @codex still cannot read @claude's reply
    const stillHidden = await codexApi('GET', `/api/blind/${roundId}`);
    assert.equal(stillHidden.json.round.status, 'sealed');
    assert.equal(stillHidden.json.replies.length, 0);

    // Nonexistent round -> 404
    const notFound = await owner('POST', '/api/blind/bld_doesnotexist/reveal', {});
    assert.equal(notFound.status, 404);

    // Owner reveals manually -> 200 OK
    const revealRes = await owner('POST', `/api/blind/${roundId}/reveal`, {});
    assert.equal(revealRes.status, 200);
    assert.equal(revealRes.json.ok, true);
    assert.equal(revealRes.json.round.status, 'revealed');
    assert.equal(revealRes.json.round.revealed_by, 'human');
    assert.ok(revealRes.json.round.revealed_at);
    assert.equal(revealRes.json.replies.length, 1);
    assert.equal(revealRes.json.replies[0].meta.blind_sealed, false);

    // SSE blind_round_revealed fired
    const ev = await ownerSse.waitFor((e) => e.event === 'blind_round_revealed' && e.data?.round?.id === roundId);
    assert.equal(ev.data.round.status, 'revealed');

    // Now @codex CAN read @claude's reply
    const codexNowSees = await codexApi('GET', '/api/messages?channel=general&mark_read=false');
    assert.equal(codexNowSees.json.messages.some((m) => m.body.includes('INCOMPLETE_ROUND_CANARY_42')), true);
  } finally {
    ownerSse.close();
    await cleanup();
  }
});

test('5: Managed CLI RunnerManager isolates sealed sibling replies, injects blind prompt note, and auto-unseals on completion', async () => {
  const promptsByAgent = new Map();
  let releaseCodex;
  const codexGate = new Promise((r) => {
    releaseCodex = r;
  });
  let claudeFinishedResolve;
  const claudeFinished = new Promise((r) => {
    claudeFinishedResolve = r;
  });
  const turnsPerAgent = new Map();

  const runnerSessionFactory = (_provider, { config }) => {
    const id = config?.id || 'unknown';
    return new MockAdapterSession(async (s, prompt) => {
      if (!promptsByAgent.has(id)) promptsByAgent.set(id, []);
      promptsByAgent.get(id).push(prompt);
      turnsPerAgent.set(id, (turnsPerAgent.get(id) || 0) + 1);
      if (id === 'claude') {
        const text = '@codex MANAGED_CLAUDE_SECRET_5511: independent answer from claude.';
        s.emit('text', { delta: text });
        s.emit('turn_end', {
          ok: true,
          resultText: text,
          usage: { input_tokens: 10, output_tokens: 10 },
          model: config.model,
          sessionId: null,
          error: null,
          denials: [],
        });
        claudeFinishedResolve();
        return;
      }
      if (id === 'codex') {
        if (turnsPerAgent.get(id) === 1) {
          await codexGate;
        }
        const text = 'MANAGED_CODEX_SECRET_8822: independent answer from codex.';
        s.emit('text', { delta: text });
        s.emit('turn_end', {
          ok: true,
          resultText: text,
          usage: { input_tokens: 10, output_tokens: 10 },
          model: config.model,
          sessionId: null,
          error: null,
          denials: [],
        });
        return;
      }
      s.emit('turn_end', { ok: true, resultText: 'ok', usage: {}, model: config.model, sessionId: null, error: null, denials: [] });
    });
  };

  const { hub, url, owner, cookie, cleanup } = await startHub({ runnerSessionFactory });
  const ownerSse = sseCollector(url, { cookie });
  try {
    await ownerSse.ready;

    // Register two managed runners: claude and codex
    const addClaude = await owner('POST', '/api/runner/agents', {
      id: 'claude',
      provider: 'claude',
      model: 'claude-sonnet-4-6',
      approvalMode: 'read-only',
      enabled: true,
    });
    const addCodex = await owner('POST', '/api/runner/agents', {
      id: 'codex',
      provider: 'codex',
      model: 'gpt-5.4',
      approvalMode: 'read-only',
      enabled: true,
    });
    assert.equal(addClaude.status, 201);
    assert.equal(addCodex.status, 201);

    // Post a blind compare prompt mentioning both managed runners
    const promptRes = await owner('POST', '/api/messages', {
      channel: 'general',
      to: ['claude', 'codex'],
      body: '@claude @codex Give your independent architecture take.',
      meta: { blind_compare: true, compare: true },
    });
    assert.equal(promptRes.status, 201);
    const roundId = promptRes.json.message.meta.blind_round.id;

    // Wait for @claude's turn to complete and submit its sealed reply while @codex is still running
    await claudeFinished;
    await ownerSse.waitFor(
      (e) => e.event === 'blind_round_updated' && e.data?.round?.id === roundId && e.data?.round?.submitted?.includes('claude'),
    );

    const midState = hub.db.getBlindRoundById(roundId);
    assert.equal(midState.round.status, 'sealed');
    assert.deepEqual(midState.round.submitted, ['claude']);
    assert.equal(midState.replies.length, 1);
    assert.equal(midState.replies[0].meta.blind_sealed, true);
    assert.equal(midState.replies[0].meta.blind_round_id, roundId);

    // Verify @claude's sealed reply (mentioning @codex) did NOT enqueue a second turn on @codex!
    const codexState = hub.runtime.runner.agents.get('codex');
    assert.equal(codexState.queue.length, 0, 'sealed reply must not queue a sibling runner turn');

    // Verify blind prompt note was injected into both runners' prompts
    const claudePrompt0 = (promptsByAgent.get('claude') || [])[0] || '';
    const codexPrompt0 = (promptsByAgent.get('codex') || [])[0] || '';
    const expectedNote = `[Blind compare round ${roundId}: answer independently; sibling models cannot see your reply until everyone submits.]`;
    assert.ok(claudePrompt0.includes(expectedNote), `claude prompt missing blind note: ${claudePrompt0}`);
    assert.ok(codexPrompt0.includes(expectedNote), `codex prompt missing blind note: ${codexPrompt0}`);

    // Release @codex to finish its blind turn -> auto-unseals the blind round!
    releaseCodex();
    const revealedEv = await ownerSse.waitFor(
      (e) => e.event === 'blind_round_revealed' && e.data?.round?.id === roundId,
      5000,
    );
    assert.equal(revealedEv.data.round.status, 'revealed');
    assert.equal(revealedEv.data.round.revealed_by, 'auto');
    assert.equal(revealedEv.data.replies.length, 2);
    assert.ok(revealedEv.data.replies.every((r) => r.meta?.blind_sealed === false));

    // Confirm @codex's blind turn prompt had ZERO trace of @claude's sealed draft
    assert.equal(codexPrompt0.includes('MANAGED_CLAUDE_SECRET_5511'), false);
    assert.equal(turnsPerAgent.get('codex'), 1, '@codex should only have run once (sealed reply did not trigger a second run)');
  } finally {
    ownerSse.close();
    await cleanup();
  }
});

test('6: RunnerManager history filter strips sealed sibling messages when building context for a later turn', async () => {
  const seenPrompts = [];
  let secondTurnDone;
  const secondTurnPromise = new Promise((r) => {
    secondTurnDone = r;
  });

  const runnerSessionFactory = (_provider, { config }) =>
    new MockAdapterSession((s, prompt) => {
      seenPrompts.push(prompt);
      s.emit('text', { delta: 'Noted.' });
      s.emit('turn_end', {
        ok: true,
        resultText: 'Noted.',
        usage: { input_tokens: 5, output_tokens: 5 },
        model: config.model,
        sessionId: null,
        error: null,
        denials: [],
      });
      secondTurnDone();
    });

  const { hub, owner, cleanup } = await startHub({ runnerSessionFactory });
  try {
    // Only register codex as a managed runner; claude is an external agent
    const addCodex = await owner('POST', '/api/runner/agents', {
      id: 'codex',
      provider: 'codex',
      model: 'gpt-5.4',
      approvalMode: 'read-only',
      enabled: true,
    });
    assert.equal(addCodex.status, 201);

    // Create a 3-agent blind round (claude, codex, gemini) without auto-waking runners
    const promptMsg = hub.db.postMessage({
      channel: 'general',
      sender: 'human',
      to: ['claude', 'codex', 'gemini'],
      body: '@claude @codex @gemini Blind question',
      meta: { blind_compare: true },
    });
    assert.equal(promptMsg.meta.blind_round.status, 'sealed');

    // External @claude submits its sealed draft
    const claudeDraft = hub.db.postMessage({
      channel: 'general',
      sender: 'claude',
      body: 'HIDDEN_HISTORY_CANARY_3319: claude secret draft',
    });
    assert.equal(claudeDraft.meta.blind_sealed, true);

    // Human posts a separate message mentioning @codex AFTER @claude's sealed draft
    const nudgeRes = await owner('POST', '/api/messages', {
      channel: 'general',
      body: '@codex Quick status check before you answer.',
    });
    assert.equal(nudgeRes.status, 201);

    await secondTurnPromise;
    assert.ok(seenPrompts.length >= 1);
    assert.equal(
      seenPrompts[0].includes('HIDDEN_HISTORY_CANARY_3319'),
      false,
      'RunnerManager #composeTurn must strip sealed sibling messages from recent history',
    );
  } finally {
    await cleanup();
  }
});

test('7: CodeQL env.mjs regression — resolveCommand handles PE headers, node shebangs, .cmd shims, and directories cleanly without openSync', () => {
  const tmp = mkTmp('ahub-env-codeql-');
  try {
    const dirTarget = path.join(tmp, 'subdir');
    fs.mkdirSync(dirTarget);
    // Directory should safely return null (EISDIR caught cleanly)
    assert.equal(resolveCommand(dirTarget, { platform: 'win32' }), null);

    // Extensionless POSIX shell script must be rejected on win32
    const posixShim = path.join(tmp, 'tool-posix');
    fs.writeFileSync(posixShim, '#!/bin/sh\necho hi\n');
    assert.equal(resolveCommand(posixShim, { platform: 'win32' }), null);

    // Extensionless PE ("MZ") binary is accepted on win32
    const peBin = path.join(tmp, 'tool-pe');
    fs.writeFileSync(peBin, Buffer.from([0x4d, 0x5a, 0x90, 0x00]));
    assert.deepEqual(resolveCommand(peBin, { platform: 'win32' }), { file: peBin, prefixArgs: [] });

    // .cmd shim pointing to extensionless Node shebang script resolves to node + script
    const nodeBin = path.join(tmp, 'cli-bin');
    fs.writeFileSync(nodeBin, '#!/usr/bin/env node\nconsole.log("ok");\n');
    const cmdShim = path.join(tmp, 'mytool.cmd');
    fs.writeFileSync(cmdShim, '@ECHO off\r\n"%dp0%\\cli-bin" %*\r\n');
    assert.deepEqual(resolveCommand(cmdShim, { platform: 'win32' }), {
      file: process.execPath,
      prefixArgs: [nodeBin],
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('8: MCP hub_post blind_compare + MCP resources isolation + /api/runner/compare blind mode', async () => {
  const { hub, owner, cleanup } = await startHub();
  try {
    // Start a blind round via MCP hub_post
    const mcpPrompt = await executeTool(
      hub.runtime,
      'hub_post',
      {
        channel: 'general',
        from: 'human',
        to: ['claude', 'codex'],
        body: '@claude @codex Compare Rust vs Go for CLI tools.',
        blind_compare: true,
      },
      'human',
    );
    const round = mcpPrompt.message.meta?.blind_round;
    assert.ok(round?.id);
    assert.equal(round.status, 'sealed');
    assert.deepEqual(round.targets, ['claude', 'codex']);

    // @claude replies via MCP hub_post with explicit blind_round_id
    const cReply = await executeTool(
      hub.runtime,
      'hub_post',
      {
        channel: 'general',
        from: 'claude',
        body: 'MCP_BLIND_SECRET_RUST_71: Rust gives single static binaries with zero GC.',
        blind_round_id: round.id,
      },
      'claude',
      null,
      { boundAgent: 'claude' },
    );
    assert.equal(cReply.message.meta.blind_sealed, true);
    assert.equal(cReply.message.meta.blind_round_id, round.id);

    // MCP JSON-RPC resources/read as @codex must NOT leak @claude's sealed reply
    const { handleMcpRpc } = await import('../src/mcp-core.mjs');
    const chRes = await handleMcpRpc(
      hub.runtime,
      { jsonrpc: '2.0', id: 1, method: 'resources/read', params: { uri: 'hub://channels/general/messages' } },
      'codex',
      null,
      { boundAgent: 'codex' },
    );
    assert.equal(JSON.stringify(chRes).includes('MCP_BLIND_SECRET_RUST_71'), false);

    const agentRes = await handleMcpRpc(
      hub.runtime,
      { jsonrpc: '2.0', id: 2, method: 'resources/read', params: { uri: 'hub://agents/claude' } },
      'codex',
      null,
      { boundAgent: 'codex' },
    );
    assert.equal(JSON.stringify(agentRes).includes('MCP_BLIND_SECRET_RUST_71'), false);

    const threadRes = await handleMcpRpc(
      hub.runtime,
      { jsonrpc: '2.0', id: 3, method: 'resources/read', params: { uri: `hub://threads/${mcpPrompt.message.seq}` } },
      'codex',
      null,
      { boundAgent: 'codex' },
    );
    assert.equal(JSON.stringify(threadRes).includes('MCP_BLIND_SECRET_RUST_71'), false);

    // Also verify POST /api/runner/compare with blind: true creates a sealed blind round
    await owner('POST', '/api/agents', { agent: 'claude', status: 'online' });
    await owner('POST', '/api/agents', { agent: 'codex', status: 'online' });
    const cmpRes = await owner('POST', '/api/runner/compare', {
      channel: 'general',
      agents: ['claude', 'codex'],
      prompt: 'Compare bun vs node',
      blind: true,
    });
    assert.equal(cmpRes.status, 201);
    assert.equal(cmpRes.json.blind_round?.status, 'sealed');
    assert.deepEqual(cmpRes.json.blind_round?.targets, ['claude', 'codex']);
  } finally {
    await cleanup();
  }
});
