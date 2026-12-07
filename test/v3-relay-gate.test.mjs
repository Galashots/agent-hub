/**
 * Agent Hub v3.4.0 — Controlled Relay Gate, Hop-Ceiling Lease Visibility & Resume,
 * Unified Needs You Aggregator, Claims Worktree Scoping & GitHub Issues/PRs REST Routes.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

import { HubDB } from '../src/db.mjs';
import { createHubServer } from '../src/server.mjs';

const TOKEN = `v34tok_${crypto.randomBytes(12).toString('hex')}`;

function mkTmp(prefix = 'ahub-v34-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmSafe(dir) {
  if (!dir) return;
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
  } catch {
    /* ignore Windows handle release lag */
  }
}

function initTempGitRepo(dir) {
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@agent-hub.local'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Agent Hub Test'], { cwd: dir, stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, '.gitignore'), '.env.local\nnode_modules/\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'README.md'), '# Relay Gate Repo\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'app.js'), 'export const v = 1;\n', 'utf8');
  execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' });
}

function createMockGhShim(dir) {
  const scriptPath = path.join(dir, 'mock-gh.mjs');
  const scriptBody = `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === 'issue' && args[1] === 'list') {
  console.log(JSON.stringify([
    {
      number: 7,
      title: 'Fix auth token refresh race',
      state: 'OPEN',
      labels: [{ name: 'bug' }, { name: 'security' }],
      author: { login: 'octocat' },
      updatedAt: '2026-12-07T10:00:00Z',
      url: 'https://github.com/acme/repo/issues/7',
      body: 'Concurrent refresh requests invalidate the active session.',
    },
    {
      number: 8,
      title: 'Optimize diff parser memory usage',
      state: 'OPEN',
      labels: [{ name: 'perf' }],
      author: { login: 'alice' },
      updatedAt: '2026-12-07T11:00:00Z',
      url: 'https://github.com/acme/repo/issues/8',
      body: 'Avoid copying huge buffers when parsing diffs.',
    },
  ]));
  process.exit(0);
}
if (args[0] === 'pr' && args[1] === 'list') {
  console.log(JSON.stringify([
    {
      number: 42,
      title: 'Add relay gate API',
      state: 'OPEN',
      headRefName: 'feat/relay-gate',
      baseRefName: 'main',
      author: { login: 'bob' },
      updatedAt: '2026-12-07T12:00:00Z',
      url: 'https://github.com/acme/repo/pull/42',
      isDraft: false,
      reviewDecision: 'CHANGES_REQUESTED',
      statusCheckRollup: [
        { name: 'unit-tests', conclusion: 'FAILURE', detailsUrl: 'https://ci.example/1' },
        { name: 'lint', conclusion: 'SUCCESS', detailsUrl: 'https://ci.example/2' },
        { name: 'codeql', conclusion: 'ERROR', detailsUrl: 'https://ci.example/3' },
      ],
    },
  ]));
  process.exit(0);
}
if (args[0] === 'pr' && args[1] === 'view' && args[2] === '42') {
  console.log(JSON.stringify({
    number: 42,
    title: 'Add relay gate API',
    url: 'https://github.com/acme/repo/pull/42',
    headRefName: 'feat/relay-gate',
    baseRefName: 'main',
    statusCheckRollup: [
      { name: 'unit-tests', conclusion: 'FAILURE', detailsUrl: 'https://ci.example/1' },
      { name: 'codeql', conclusion: 'ERROR', detailsUrl: 'https://ci.example/3' },
    ],
    reviews: [
      { author: { login: 'reviewer1' }, body: 'Please guard empty edited_body.', submittedAt: '2026-12-07T12:05:00Z', state: 'CHANGES_REQUESTED' },
      { author: { login: 'reviewer2' }, body: '   ', submittedAt: '2026-12-07T12:06:00Z', state: 'COMMENTED' },
    ],
    comments: [
      { author: { login: 'maintainer' }, body: 'Also add a regression test for 409 on double approve.', createdAt: '2026-12-07T12:10:00Z' },
    ],
  }));
  process.exit(0);
}
console.error('unexpected gh args: ' + args.join(' '));
process.exit(1);
`;
  fs.writeFileSync(scriptPath, scriptBody, 'utf8');
  return [process.execPath, scriptPath];
}

class MockAdapterSession extends EventEmitter {
  constructor(handler) {
    super();
    this.persistent = true;
    this.handler = handler;
    this.alive = true;
    this.turns = [];
    this.permissionResponses = [];
    this.stopped = false;
  }

  supportsLiveOverride() {
    return true;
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
        headers: cookie ? { Cookie: cookie } : { Authorization: `Bearer ${TOKEN}` },
        signal: ac.signal,
      });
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
              const data = JSON.parse(line.slice(5).trim());
              if (evName === 'ready') markReady();
              notify({ event: evName, data });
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
        reject(new Error(`Timed out waiting for ${label}; saw: ${events.map((e) => e.event).join(', ')}`));
      }, timeoutMs);
      waiters.push({ pred, resolve, timer });
    });
  };

  return { events, ready, waitFor, close: () => ac.abort() };
}

async function startHub(opts = {}) {
  const dataDir = mkTmp('ahub-v34-data-');
  const rootDir = opts.rootDir || mkTmp('ahub-v34-root-');
  const hub = createHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir,
    rootDir,
    token: TOKEN,
    seed: opts.seed ?? true,
    bridgeEnabled: false,
    runnersEnabled: opts.runnersEnabled ?? true,
    runnerApiAdmin: opts.runnerApiAdmin ?? false,
    runnerApiApprovals: opts.runnerApiApprovals ?? false,
    runnerMaxHops: opts.runnerMaxHops ?? 4,
    runnerSessionFactory: opts.runnerSessionFactory || null,
    runnerEnv: opts.runnerEnv || process.env,
    ghBin: opts.ghBin || undefined,
    autoWakeEnabled: false,
  });
  const { url } = await hub.listen();

  const loginRes = await fetch(`${url}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: TOKEN }),
  });
  assert.equal(loginRes.status, 200);
  const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];

  const req = async (method, p, body = undefined, { asOwner = true, headers = {} } = {}) => {
    const res = await fetch(`${url}${p}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(asOwner ? { Cookie: cookie } : { Authorization: `Bearer ${TOKEN}` }),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* non-json */
    }
    return { status: res.status, headers: res.headers, text, json };
  };

  return {
    hub,
    dataDir,
    rootDir,
    url,
    cookie,
    owner: (method, p, body) => req(method, p, body, { asOwner: true }),
    api: (method, p, body, extraHeaders = {}) => req(method, p, body, { asOwner: false, headers: extraHeaders }),
    async cleanup() {
      await hub.close();
      rmSafe(dataDir);
      if (!opts.rootDir) rmSafe(rootDir);
    },
  };
}

// ---------------------------------------------------------------------------
// 1. SQLite Migrations, Channel Relay Mode, Pending Relays & Claims Worktree
// ---------------------------------------------------------------------------

test('v3.4 DB: safe migration adds relay_mode, claims.worktree & pending_relays; db.claim + checkFileLeases expose worktree', () => {
  const dir = mkTmp('ahub-v34-db-');
  const dbPath = path.join(dir, 'legacy.sqlite');
  try {
    // Seed a pre-v3.4 schema lacking channels.relay_mode, claims.worktree, and pending_relays
    const raw = new DatabaseSync(dbPath);
    raw.exec(`
      CREATE TABLE channels (
        name TEXT PRIMARY KEY,
        topic TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL DEFAULT 'system',
        created_at TEXT NOT NULL
      );
      CREATE TABLE claims (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        scope_key TEXT NOT NULL UNIQUE,
        contest TEXT DEFAULT '',
        target TEXT NOT NULL,
        owner TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        summary TEXT DEFAULT '',
        notes TEXT DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    const ts = new Date().toISOString();
    raw.prepare('INSERT INTO channels (name, topic, created_by, created_at) VALUES (?, ?, ?, ?)').run('general', 'Main', 'system', ts);
    raw
      .prepare('INSERT INTO claims (scope_key, target, owner, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run('legacy-scope', 'src/legacy.mjs', 'claude', ts, ts);
    raw.close();

    const db = new HubDB(dbPath);
    try {
      // Relay mode defaults to 'auto' and validates cleanly
      assert.equal(db.getChannelRelayMode('general'), 'auto');
      assert.equal(db.getChannelRelayMode('nonexistent'), 'auto');
      const toggled = db.setChannelRelayMode('general', 'review');
      assert.equal(toggled.relay_mode, 'review');
      assert.equal(db.getChannelRelayMode('general'), 'review');
      assert.throws(() => db.setChannelRelayMode('general', 'manual'), (err) => err.status === 400);
      assert.throws(() => db.setChannelRelayMode('no-such-room', 'review'), (err) => err.status === 404);

      // Legacy claim survived with empty worktree; new db.claim() persists trimmed worktree (max 120 chars)
      const legacy = db.getClaim('legacy-scope');
      assert.ok(legacy);
      assert.equal(legacy.worktree, '');

      const longWt = `  hub:${'x'.repeat(150)}  `;
      const claimed = db.claim({
        scope_key: 'wt-lease',
        target: 'src/auth.mjs',
        owner: 'codex',
        paths: ['src/auth/**'],
        worktree: longWt,
      });
      assert.equal(claimed.ok, true);
      assert.equal(claimed.claim.worktree.length, 120);
      assert.ok(claimed.claim.worktree.startsWith('hub:xxxx'));

      const listed = db.listClaims({ status: 'active' });
      const wtRow = listed.find((c) => c.scope_key === 'wt-lease');
      assert.ok(wtRow);
      assert.equal(wtRow.worktree, claimed.claim.worktree);

      const check = db.checkFileLeases(['src/auth/token.mjs'], 'claude');
      assert.equal(check.conflict, true);
      assert.equal(check.conflicts.length, 1);
      assert.equal(check.conflicts[0].worktree, claimed.claim.worktree);

      // pending_relays lifecycle & atomic resolve
      const r1 = db.createPendingRelay({
        channel: 'general',
        source_seq: 10,
        from_agent: 'claude',
        target_agent: 'codex',
        original_body: '@codex review src/auth.mjs',
        hop: 1,
      });
      assert.ok(r1.id.startsWith('rly_'));
      assert.equal(r1.status, 'pending');
      assert.equal(r1.hop, 1);
      assert.equal(r1.resolved_at, null);

      const pendingList = db.listPendingRelays({ channel: 'general', status: 'pending' });
      assert.equal(pendingList.length, 1);
      assert.equal(pendingList[0].id, r1.id);

      assert.throws(() => db.resolvePendingRelay(r1.id, { status: 'invalid' }), (err) => err.status === 400);
      const resolved = db.resolvePendingRelay(r1.id, { status: 'approved', edited_body: '  focus on token expiry  ' });
      assert.equal(resolved.status, 'approved');
      assert.equal(resolved.edited_body, 'focus on token expiry');
      assert.ok(typeof resolved.resolved_at === 'number' && resolved.resolved_at > 0);

      // Second resolve is atomic no-op -> null
      assert.equal(db.resolvePendingRelay(r1.id, { status: 'dropped' }), null);
      assert.equal(db.listPendingRelays({ status: 'pending' }).length, 0);
      assert.equal(db.listPendingRelays({ status: 'approved' }).length, 1);
    } finally {
      db.close();
    }
  } finally {
    rmSafe(dir);
  }
});

// ---------------------------------------------------------------------------
// 2. Controlled Relay Gate E2E: toggle, human bypass, queue, edit+approve, drop
// ---------------------------------------------------------------------------

test('v3.4 Controlled Relay Gate: human bypasses review gate; agent-to-agent queues relay_pending, approve with edited_body wakes target, drop cancels', async () => {
  const receivedTurns = { alpha: [], beta: [] };

  const ctx = await startHub({
    runnerSessionFactory: (_provider, opts) => {
      const id = opts.config.id;
      return new MockAdapterSession((s, text) => {
        receivedTurns[id]?.push(text);
        const reply = id === 'alpha' ? '@beta please review the auth patch' : `beta received: ${text.includes('CUSTOM_EDITED_PROMPT') ? 'EDITED_OK' : 'RAW_OK'}`;
        s.emit('text', { delta: reply });
        s.emit('turn_end', {
          ok: true,
          resultText: '',
          costUsd: 0.001,
          usage: { input_tokens: 40, output_tokens: 20 },
          sessionId: `sess_${id}`,
          error: null,
          denials: [],
        });
      });
    },
  });

  const sse = sseCollector(ctx.url, { cookie: ctx.cookie });
  try {
    await sse.ready;

    // Create two managed agents
    const mkA = await ctx.owner('POST', '/api/runner/agents', { id: 'alpha', provider: 'claude', role: 'coder', enabled: true });
    const mkB = await ctx.owner('POST', '/api/runner/agents', { id: 'beta', provider: 'claude', role: 'reviewer', enabled: true });
    assert.equal(mkA.status, 201);
    assert.equal(mkB.status, 201);

    // Owner-only enforcement on relay-mode & relays endpoints
    const forbiddenToggle = await ctx.api('PATCH', '/api/channels/general/relay-mode', { relay_mode: 'review' });
    assert.equal(forbiddenToggle.status, 403);
    const forbiddenList = await ctx.api('GET', '/api/relays');
    assert.equal(forbiddenList.status, 403);

    // Invalid relay_mode -> 400
    const badMode = await ctx.owner('PATCH', '/api/channels/general/relay-mode', { relay_mode: 'bogus' });
    assert.equal(badMode.status, 400);

    // Toggle #general to 'review' -> broadcasts channel_updated
    const toggleRes = await ctx.owner('PATCH', '/api/channels/general/relay-mode', { relay_mode: 'review' });
    assert.equal(toggleRes.status, 200);
    assert.equal(toggleRes.json.ok, true);
    assert.equal(toggleRes.json.relay_mode, 'review');
    assert.equal(toggleRes.json.channel.relay_mode, 'review');

    const chUpdEv = await sse.waitFor((e) => e.event === 'channel_updated' && e.data?.relay_mode === 'review', 5000, 'channel_updated');
    assert.equal(chUpdEv.data.channel.name, 'general');

    // 1. Human message mentioning @alpha ALWAYS dispatches immediately (bypasses review gate!)
    const humanPost = await ctx.owner('POST', '/api/messages', {
      channel: 'general',
      body: '@alpha start the auth refactor',
    });
    assert.equal(humanPost.status, 201);

    // Wait for @alpha to run and reply mentioning @beta -> that agent-to-agent reply MUST queue pending_relays!
    const relayPendingEv = await sse.waitFor(
      (e) => e.event === 'relay_pending' && e.data?.relay?.from_agent === 'alpha' && e.data?.relay?.target_agent === 'beta',
      8000,
      'relay_pending',
    );
    const relay1 = relayPendingEv.data.relay;
    assert.equal(relay1.status, 'pending');
    assert.match(relay1.original_body, /please review the auth patch/);
    assert.equal(receivedTurns.alpha.length, 1, 'Human message must wake @alpha immediately');
    assert.equal(receivedTurns.beta.length, 0, '@beta must NOT wake before owner approves relay');

    // Verify GET /api/relays lists it
    const listPending = await ctx.owner('GET', '/api/relays?status=pending&channel=general');
    assert.equal(listPending.status, 200);
    assert.equal(listPending.json.ok, true);
    assert.equal(listPending.json.relays.length, 1);
    assert.equal(listPending.json.relays[0].id, relay1.id);

    // 2. Approve with edited_body -> resolves relay, broadcasts relay_resolved, wakes @beta with EDITED prompt!
    const approveRes = await ctx.owner('POST', `/api/relays/${encodeURIComponent(relay1.id)}/approve`, {
      edited_body: 'CUSTOM_EDITED_PROMPT: check only JWT verification',
    });
    assert.equal(approveRes.status, 200);
    assert.equal(approveRes.json.ok, true);
    assert.equal(approveRes.json.relay.status, 'approved');
    assert.equal(approveRes.json.relay.edited_body, 'CUSTOM_EDITED_PROMPT: check only JWT verification');
    assert.ok(approveRes.json.run_id);

    await sse.waitFor((e) => e.event === 'relay_resolved' && e.data?.relay?.id === relay1.id && e.data?.relay?.status === 'approved', 5000, 'relay_resolved approved');

    // Wait for @beta's run to post its reply proving it received the edited body
    await sse.waitFor((e) => e.event === 'message' && e.data?.sender === 'beta' && /EDITED_OK/.test(e.data?.body || ''), 8000, 'beta reply with edited body');
    assert.equal(receivedTurns.beta.length, 1);
    assert.match(receivedTurns.beta[0], /CUSTOM_EDITED_PROMPT: check only JWT verification/);
    assert.doesNotMatch(receivedTurns.beta[0], /please review the auth patch/);

    // Double-approving returns 409
    const dupApprove = await ctx.owner('POST', `/api/relays/${encodeURIComponent(relay1.id)}/approve`, {});
    assert.equal(dupApprove.status, 409);

    // 3. Another agent-to-agent message via API (sender: 'alpha') -> queued, then dropped via POST /api/relays/:id/drop
    const apiAgentPost = await ctx.api('POST', '/api/messages', {
      channel: 'general',
      sender: 'alpha',
      body: '@beta drop this noisy ping',
    });
    assert.equal(apiAgentPost.status, 201);

    const relayPending2 = await sse.waitFor(
      (e) => e.event === 'relay_pending' && e.data?.relay?.id !== relay1.id && e.data?.relay?.target_agent === 'beta',
      5000,
      'second relay_pending',
    );
    const relay2 = relayPending2.data.relay;

    const dropRes = await ctx.owner('POST', `/api/relays/${encodeURIComponent(relay2.id)}/drop`, {});
    assert.equal(dropRes.status, 200);
    assert.equal(dropRes.json.ok, true);
    assert.equal(dropRes.json.relay.status, 'dropped');

    await sse.waitFor((e) => e.event === 'relay_resolved' && e.data?.relay?.id === relay2.id && e.data?.relay?.status === 'dropped', 5000, 'relay_resolved dropped');

    // Confirm @beta was NOT woken again
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(receivedTurns.beta.length, 1, 'Dropped relay must not wake target runner');
    const dupDrop = await ctx.owner('POST', `/api/relays/${encodeURIComponent(relay2.id)}/drop`, {});
    assert.equal(dupDrop.status, 409);
  } finally {
    sse.close();
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 3. Hop-Ceiling Lease Visibility + 1-Click Resume (POST /api/runners/resume-hop)
// ---------------------------------------------------------------------------

test('v3.4 Hop-Ceiling Lease Visibility & 1-Click Resume: notice lists sender leases, SSE hop_ceiling fires, needs-you surfaces it, resume-hop re-enqueues at hop=0', async () => {
  let betaTurns = 0;
  const ctx = await startHub({
    runnerMaxHops: 2,
    runnerSessionFactory: (_provider, opts) => {
      const id = opts.config.id;
      return new MockAdapterSession((s) => {
        if (id === 'alpha') {
          s.emit('text', { delta: '@beta handoff round' });
        } else {
          betaTurns += 1;
          s.emit('text', { delta: betaTurns === 1 ? '@alpha bounce back' : 'resumed after hop ceiling OK' });
        }
        s.emit('turn_end', {
          ok: true,
          resultText: '',
          costUsd: 0.001,
          usage: { input_tokens: 30, output_tokens: 15 },
          sessionId: `sess_${id}`,
          error: null,
          denials: [],
        });
      });
    },
  });

  const sse = sseCollector(ctx.url, { cookie: ctx.cookie });
  try {
    await sse.ready;

    await ctx.owner('POST', '/api/runner/agents', { id: 'alpha', provider: 'claude', role: 'coder', enabled: true });
    await ctx.owner('POST', '/api/runner/agents', { id: 'beta', provider: 'claude', role: 'reviewer', enabled: true });

    // Give @alpha active file leases so hop-ceiling visibility includes them when @alpha hits hop=2 -> @beta
    const leaseRes = ctx.hub.db.claim({
      scope_key: 'lease:auth-core',
      target: 'Auth core',
      owner: 'alpha',
      paths: ['src/auth.mjs', 'src/tokens.mjs'],
      worktree: 'hub:alpha-auth',
      ttl_minutes: 60,
    });
    assert.equal(leaseRes.ok, true);

    // Kick off ping-pong: human -> @alpha (hop 0) -> @beta (hop 1) -> @alpha (hop 2 blocked!)
    // Wait: human->alpha is hop=0, alpha->beta is hop=1, beta->alpha is hop=2 (hits maxHops=2!).
    // Give @beta an active lease too so whoever hits hop=2 has an active lease!
    ctx.hub.db.claim({
      scope_key: 'lease:reviewer-files',
      target: 'Review checklist',
      owner: 'beta',
      paths: ['src/review.mjs'],
      worktree: 'hub:beta-rev',
      ttl_minutes: 60,
    });

    await ctx.owner('POST', '/api/messages', { channel: 'general', body: '@alpha kick off ping pong' });

    const hopEv = await sse.waitFor((e) => e.event === 'hop_ceiling', 8000, 'hop_ceiling SSE event');
    assert.equal(hopEv.data.channel, 'general');
    assert.equal(hopEv.data.maxHops, 2);
    assert.ok(hopEv.data.hop >= 2);
    assert.equal(hopEv.data.target, 'alpha');
    assert.equal(hopEv.data.from, 'beta');
    assert.ok(Array.isArray(hopEv.data.active_leases) && hopEv.data.active_leases.length === 1);
    assert.equal(hopEv.data.active_leases[0].scope, 'lease:reviewer-files');
    assert.equal(hopEv.data.active_leases[0].owner, 'beta');

    // Verify system notice in channel mentions the active file lease path
    const msgs = await ctx.owner('GET', '/api/messages?channel=general');
    const notice = msgs.json.messages.find((m) => m.sender === 'system' && /agent-to-agent hops/.test(m.body));
    assert.ok(notice, 'System hop-ceiling notice must be posted');
    assert.match(notice.body, /Active file leases still held by @beta:/);
    assert.match(notice.body, /src\/review\.mjs/);

    // Verify GET /api/needs-you surfaces the hop-capped agent with active_leases
    const needsBefore = await ctx.owner('GET', '/api/needs-you');
    assert.equal(needsBefore.status, 200);
    const hopEntry = needsBefore.json.paused_agents.find((p) => p.reason === 'hop_ceiling' && p.agent === 'alpha');
    assert.ok(hopEntry, 'hop-capped agent must appear in /api/needs-you paused_agents');
    assert.equal(hopEntry.seq, hopEv.data.seq);
    assert.ok(hopEntry.active_leases.some((l) => l.owner === 'alpha' && l.scope_key === 'lease:auth-core'));
    assert.ok(hopEntry.active_leases.some((l) => l.owner === 'beta' && l.scope_key === 'lease:reviewer-files'));

    // Non-owner cannot call resume-hop
    const forbiddenResume = await ctx.api('POST', '/api/runners/resume-hop', {
      channel: 'general',
      seq: hopEv.data.seq,
      agent: 'alpha',
    });
    assert.equal(forbiddenResume.status, 403);

    // 1-Click Resume clears hopPauses and re-enqueues @alpha at hop = 0 -> @alpha -> @beta completes!
    const resumeRes = await ctx.owner('POST', '/api/runners/resume-hop', {
      channel: 'general',
      seq: hopEv.data.seq,
      agent: 'alpha',
    });
    assert.equal(resumeRes.status, 200);
    assert.equal(resumeRes.json.ok, true);
    assert.equal(resumeRes.json.queued, true);
    assert.ok(resumeRes.json.run_id);

    await sse.waitFor((e) => e.event === 'message' && e.data?.sender === 'beta' && /resumed after hop ceiling OK/.test(e.data?.body || ''), 8000, 'resumed turn completion');

    // Hop pause must be cleared in /api/needs-you now
    const needsAfter = await ctx.owner('GET', '/api/needs-you');
    assert.equal(needsAfter.status, 200);
    assert.ok(!needsAfter.json.paused_agents.some((p) => p.reason === 'hop_ceiling' && p.agent === 'alpha'));
  } finally {
    sse.close();
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 4. Unified GET /api/needs-you Aggregation (all 6 buckets + total_count)
// ---------------------------------------------------------------------------

test('v3.4 GET /api/needs-you aggregates all 6 buckets (relays, approvals, paused agents, expiring leases, ready blind rounds, unmerged worktrees)', async () => {
  const repoDir = mkTmp('ahub-v34-needs-git-');
  initTempGitRepo(repoDir);

  let releaseApproval = null;
  const ctx = await startHub({
    rootDir: repoDir,
    runnerSessionFactory: (_provider, opts) => {
      return new MockAdapterSession(async (s) => {
        if (opts.config.id === 'approver') {
          await new Promise((resolve) => {
            releaseApproval = resolve;
            s.emit('permission', {
              requestId: 'req_needs_you_1',
              toolName: 'Bash',
              input: { command: 'rm -rf ./tmp' },
              summary: 'rm -rf ./tmp',
              suggestions: [],
            });
          });
        }
        s.emit('text', { delta: 'done' });
        s.emit('turn_end', { ok: true, resultText: '', costUsd: 0, usage: null, sessionId: 's_ny', error: null, denials: [] });
      });
    },
  });

  try {
    // Non-owner blocked with 403
    const denied = await ctx.api('GET', '/api/needs-you');
    assert.equal(denied.status, 403);

    // 1. Pending relay
    ctx.hub.db.createPendingRelay({
      channel: 'general',
      source_seq: 1,
      from_agent: 'claude',
      target_agent: 'codex',
      original_body: '@codex check schema',
      hop: 1,
    });

    // 2. Pending runner approval
    await ctx.owner('POST', '/api/runner/agents', { id: 'approver', provider: 'claude', role: 'coder', enabled: true, approvalMode: 'ask' });
    await ctx.owner('POST', '/api/messages', { channel: 'general', body: '@approver run risky cmd' });
    // Wait until approval is recorded in runner store
    for (let i = 0; i < 40; i++) {
      const appr = ctx.hub.runtime.runner.store.listApprovals({ status: 'pending' });
      if (appr.length > 0) break;
      await new Promise((r) => setTimeout(r, 40));
    }

    // 3. Auth-paused runner with an active lease
    await ctx.owner('POST', '/api/runner/agents', { id: 'pausedbot', provider: 'claude', role: 'ops', enabled: true });
    const pausedSt = ctx.hub.runtime.runner.agents.get('pausedbot');
    pausedSt.authPaused = true;
    pausedSt.authPausedReason = '401 Unauthorized';
    ctx.hub.db.claim({
      scope_key: 'lease:paused-bot',
      target: 'src/ops.mjs',
      owner: 'pausedbot',
      paths: ['src/ops.mjs'],
      ttl_minutes: 60, // NOT expiring within 15m -> tests separation of buckets!
    });

    // 4. Expiring lease (< 15 min) + already expired lease (not yet swept)
    ctx.hub.db.claim({
      scope_key: 'lease:expiring-soon',
      target: 'src/soon.mjs',
      owner: 'codex',
      paths: ['src/soon.mjs'],
      ttl_minutes: 5,
    });
    const expSoon = ctx.hub.db.claim({
      scope_key: 'lease:already-expired',
      target: 'src/stale.mjs',
      owner: 'gemini',
      paths: ['src/stale.mjs'],
      ttl_minutes: 5,
    });
    const pastIso = new Date(Date.now() - 120_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    ctx.hub.db.db.prepare('UPDATE claims SET expires_at = ? WHERE id = ?').run(pastIso, expSoon.claim.id);

    // 5. Ready sealed blind compare round (all targeted agents responded, still sealed awaiting reveal)
    const blindMsg = ctx.hub.db.postMessage({
      channel: 'general',
      sender: 'human',
      to: ['claude', 'codex'],
      body: '@claude @codex compare cache strategies',
      meta: { blind_compare: true },
    });
    const roundId = blindMsg.meta.blind_round.id;
    // Simulate a sealed round whose targets have all responded while status stays 'sealed'
    const updatedMeta = {
      ...blindMsg.meta,
      blind_round: {
        ...blindMsg.meta.blind_round,
        submitted: ['claude', 'codex'],
        status: 'sealed',
      },
    };
    ctx.hub.db.db.prepare('UPDATE messages SET meta_json = ? WHERE seq = ?').run(JSON.stringify(updatedMeta), blindMsg.seq);

    // 6. Unmerged worktree with ahead > 0
    const wtRes = await ctx.owner('POST', '/api/worktrees', { agent: 'codex', slug: 'ahead-branch', bootstrap: false });
    assert.equal(wtRes.status, 201);
    const wtPath = wtRes.json.worktree.path;
    fs.writeFileSync(path.join(wtPath, 'feature.js'), 'export const feat = true;\n', 'utf8');
    execFileSync('git', ['add', 'feature.js'], { cwd: wtPath, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'feat: add feature'], { cwd: wtPath, stdio: 'ignore' });

    // Query GET /api/needs-you
    const res = await ctx.owner('GET', '/api/needs-you');
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);

    assert.equal(res.json.pending_relays.length, 1);
    assert.equal(res.json.pending_approvals.length, 1);

    const pausedEntry = res.json.paused_agents.find((p) => p.agent === 'pausedbot');
    assert.ok(pausedEntry, 'Auth-paused agent must be in paused_agents');
    assert.equal(pausedEntry.reason, 'auth');
    assert.equal(pausedEntry.active_leases.length, 1);
    assert.equal(pausedEntry.active_leases[0].scope_key, 'lease:paused-bot');

    assert.equal(res.json.expiring_leases.length, 2, 'Only <15m and expired leases should appear (not the 60m lease)');
    assert.ok(res.json.expiring_leases.some((l) => l.scope_key === 'lease:expiring-soon' && l.expired === false));
    assert.ok(res.json.expiring_leases.some((l) => l.scope_key === 'lease:already-expired' && l.expired === true));

    assert.equal(res.json.ready_blind_rounds.length, 1);
    assert.equal(res.json.ready_blind_rounds[0].id, roundId);
    assert.equal(res.json.ready_blind_rounds[0].responded_count, 2);

    assert.equal(res.json.unmerged_worktrees.length, 1);
    assert.equal(res.json.unmerged_worktrees[0].id, 'codex-ahead-branch');
    assert.equal(res.json.unmerged_worktrees[0].ahead, 1);

    const expectedTotal =
      res.json.pending_relays.length +
      res.json.pending_approvals.length +
      res.json.paused_agents.length +
      res.json.expiring_leases.length +
      res.json.ready_blind_rounds.length +
      res.json.unmerged_worktrees.length;
    assert.equal(res.json.total_count, expectedTotal);
    assert.equal(res.json.total_count, 7);
  } finally {
    if (releaseApproval) releaseApproval();
    await ctx.cleanup();
    rmSafe(repoDir);
  }
});

// ---------------------------------------------------------------------------
// 5. Native GitHub Issues & PRs REST Routes (mock gh + worktree auto-bootstrap)
// ---------------------------------------------------------------------------

test('v3.4 GitHub Issues & PRs REST routes: list issues/PRs, PR feedback, issue worktree (single + blind), send-feedback', async () => {
  const repoDir = mkTmp('ahub-v34-gh-repo-');
  const binDir = mkTmp('ahub-v34-gh-bin-');
  initTempGitRepo(repoDir);
  // Seed untracked .env.local so worktree auto-bootstrap copies it
  fs.writeFileSync(path.join(repoDir, '.env.local'), 'DEMO_KEY=123\n', 'utf8');
  const mockGh = createMockGhShim(binDir);

  const ctx = await startHub({
    rootDir: repoDir,
    runnersEnabled: false,
    ghBin: mockGh,
  });

  try {
    // Non-owner blocked 403
    assert.equal((await ctx.api('GET', '/api/git/issues')).status, 403);
    assert.equal((await ctx.api('GET', '/api/git/prs')).status, 403);

    // 1. GET /api/git/issues
    const issuesRes = await ctx.owner('GET', '/api/git/issues');
    assert.equal(issuesRes.status, 200);
    assert.equal(issuesRes.json.ok, true);
    assert.equal(issuesRes.json.available, true);
    assert.equal(issuesRes.json.issues.length, 2);
    assert.equal(issuesRes.json.issues[0].number, 7);
    assert.deepEqual(issuesRes.json.issues[0].labels, ['bug', 'security']);

    // 2. GET /api/git/prs
    const prsRes = await ctx.owner('GET', '/api/git/prs');
    assert.equal(prsRes.status, 200);
    assert.equal(prsRes.json.ok, true);
    assert.equal(prsRes.json.available, true);
    assert.equal(prsRes.json.prs.length, 1);
    assert.equal(prsRes.json.prs[0].number, 42);
    assert.equal(prsRes.json.prs[0].failedChecksCount, 2);

    // 3. GET /api/git/prs/:num/feedback (+ validation on bad num)
    assert.equal((await ctx.owner('GET', '/api/git/prs/0/feedback')).status, 400);
    assert.equal((await ctx.owner('GET', '/api/git/prs/abc/feedback')).status, 400);

    const fbRes = await ctx.owner('GET', '/api/git/prs/42/feedback');
    assert.equal(fbRes.status, 200);
    assert.equal(fbRes.json.ok, true);
    assert.equal(fbRes.json.failedChecks.length, 2);
    assert.equal(fbRes.json.reviewComments.length, 2); // empty review skipped
    assert.match(fbRes.json.summaryMarkdown, /Failing CI Checks \(2\)/);

    // 4. POST /api/git/issues/7/worktree (single agent -> bootstrapped worktree + channel brief)
    const wtSingle = await ctx.owner('POST', '/api/git/issues/7/worktree', {
      agent: 'codex',
      channel: 'general',
    });
    assert.equal(wtSingle.status, 201);
    assert.equal(wtSingle.json.ok, true);
    assert.equal(wtSingle.json.worktree.branch, 'agent/codex/issue-7');
    assert.ok(wtSingle.json.bootstrapped.copied.includes('.env.local'));
    assert.ok(fs.existsSync(path.join(wtSingle.json.worktree.path, '.env.local')));
    assert.equal(wtSingle.json.blind_round, null);
    assert.match(wtSingle.json.message.body, /@codex/);
    assert.match(wtSingle.json.message.body, /Fix auth token refresh race/);

    // 5. POST /api/git/issues/8/worktree (blind: true with 2 agents -> opens sealed blind compare round!)
    const wtBlind = await ctx.owner('POST', '/api/git/issues/8/worktree', {
      agents: ['claude', 'codex'],
      blind: true,
      channel: 'general',
    });
    assert.equal(wtBlind.status, 201);
    assert.equal(wtBlind.json.ok, true);
    assert.equal(wtBlind.json.worktree.branch, 'agent/claude/issue-8');
    assert.ok(wtBlind.json.blind_round, 'blind: true with >= 2 agents must create a sealed blind_round');
    assert.equal(wtBlind.json.blind_round.status, 'sealed');
    assert.deepEqual(wtBlind.json.blind_round.targets, ['claude', 'codex']);

    // 6. POST /api/git/prs/42/send-feedback
    const sendFb = await ctx.owner('POST', '/api/git/prs/42/send-feedback', {
      agent: 'codex',
      channel: 'general',
    });
    assert.equal(sendFb.status, 201);
    assert.equal(sendFb.json.ok, true);
    assert.equal(sendFb.json.failedChecksCount, 2);
    assert.equal(sendFb.json.reviewCommentsCount, 2);
    assert.match(sendFb.json.message.body, /@codex/);
    assert.match(sendFb.json.message.body, /unit-tests/);
    assert.match(sendFb.json.message.body, /Please guard empty edited_body/);
  } finally {
    await ctx.cleanup();
    rmSafe(repoDir);
    rmSafe(binDir);
  }
});
