/**
 * Agent Hub v3.5.0 — Multi-Human Teammate Invite Links, 1-Click Scope Run-in-Worktree,
 * and Readable SOUL.md Room Persona Memory verification suite.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { HubDB, SOUL_PROFILE_CHAR_CAP } from '../src/db.mjs';
import { createHubServer } from '../src/server.mjs';

function mkTmp(prefix = 'ahub-v35-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmSafe(dir) {
  if (!dir) return;
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
  } catch {
    /* ignore late Windows handle release */
  }
}

function initTempGitRepo(dir) {
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@agent-hub.local'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Agent Hub Test'], { cwd: dir, stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, '.gitignore'), '.env.local\nnode_modules/\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'README.md'), '# Multiplayer Repo\n', 'utf8');
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'auth.mjs'), 'export const auth = true;\n', 'utf8');
  execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' });
}

class MockAdapterSession extends EventEmitter {
  constructor(handler) {
    super();
    this.persistent = true;
    this.handler = handler;
    this.alive = true;
    this.turns = [];
    this.stopped = false;
  }

  supportsLiveOverride() {
    return true;
  }

  sendTurn(text, turnOpts = {}) {
    this.turns.push({ text, turnOpts });
    Promise.resolve().then(() => this.handler(this, text, turnOpts));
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
        headers: cookie ? { Cookie: cookie } : {},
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

async function startTestHub(extraOpts = {}) {
  const dataDir = mkTmp('ahub-v35-data-');
  const rootDir = extraOpts.rootDir || mkTmp('ahub-v35-root-');
  const token = extraOpts.token || `v35tok_${crypto.randomBytes(12).toString('hex')}`;
  const hub = createHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir,
    rootDir,
    token,
    bridgeEnabled: false,
    runnersEnabled: extraOpts.runnersEnabled ?? false,
    runnerApiAdmin: extraOpts.runnerApiAdmin ?? false,
    runnerMaxHops: extraOpts.runnerMaxHops ?? 4,
    runnerSessionFactory: extraOpts.runnerSessionFactory || null,
    autoWakeEnabled: false,
    seed: extraOpts.seed ?? true,
    ...extraOpts,
  });
  const info = await hub.listen();
  const baseUrl = info.url;

  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  assert.equal(loginRes.status, 200);
  const ownerCookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];

  const req = async (method, p, body = undefined, { cookie = ownerCookie, headers = {}, redirect = 'follow' } = {}) => {
    const h = {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers,
    };
    const res = await fetch(`${baseUrl}${p}`, {
      method,
      headers: h,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      redirect,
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

  const mcpRpc = async (method, params = {}, extraHeaders = {}) => {
    return req(
      'POST',
      '/mcp?agent=claude',
      { jsonrpc: '2.0', id: 1, method, params },
      {
        cookie: '',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json, text/event-stream',
          'MCP-Protocol-Version': '2026-07-28',
          ...extraHeaders,
        },
      },
    );
  };

  return {
    hub,
    dataDir,
    rootDir,
    token,
    ownerCookie,
    url: baseUrl,
    req,
    mcpRpc,
    async cleanup() {
      await hub.close();
      rmSafe(dataDir);
      if (!extraOpts.rootDir) rmSafe(rootDir);
    },
  };
}

// ---------------------------------------------------------------------------
// 1. Multi-Human Teammate Invite CRUD, Validation, Hashing & Reserved Handles
// ---------------------------------------------------------------------------

test('v3.5.0 human_invites CRUD: token hashing, reserved/invalid handle 400s, TTL bounds, and revocation', async () => {
  const ctx = await startTestHub();
  try {
    // Initial list is empty
    const emptyList = await ctx.req('GET', '/api/invites');
    assert.equal(emptyList.status, 200);
    assert.equal(emptyList.json.ok, true);
    assert.deepEqual(emptyList.json.invites, []);

    // Reserved handles rejected with 400
    for (const bad of ['human', 'HUMAN', 'owner', 'system', 'all', 'admin', 'everyone', 'here', 'bot']) {
      const r = await ctx.req('POST', '/api/invites', { handle: bad });
      assert.equal(r.status, 400, `Expected 400 for reserved handle "${bad}", got ${r.status}`);
    }

    // Invalid syntax handles rejected with 400
    for (const bad of ['', '   ', '-leading', '.dot', 'has space', '@alex', 'a'.repeat(33), '../escape']) {
      const r = await ctx.req('POST', '/api/invites', { handle: bad });
      assert.equal(r.status, 400, `Expected 400 for invalid handle "${bad}", got ${r.status}`);
    }

    // Create invite with mixed case handle & display_name
    const created = await ctx.req('POST', '/api/invites', {
      handle: 'Alex.Dev',
      display_name: 'Alex Chen',
      ttl_hours: 48,
    });
    assert.equal(created.status, 201);
    assert.equal(created.json.ok, true);
    assert.equal(created.json.invite.handle, 'alex.dev');
    assert.equal(created.json.invite.display_name, 'Alex Chen');
    assert.equal(created.json.invite.token_hash, undefined, 'token_hash must NEVER be exposed');
    assert.equal(created.json.invite.revoked_at, null);
    assert.equal(created.json.invite.last_used_at, null);
    assert.ok(created.json.invite.expires_at > created.json.invite.created_at);
    assert.match(created.json.raw_token, /^ahinv_[a-f0-9]{48}$/);
    assert.equal(
      created.json.join_url,
      `${ctx.url}/join?invite=${encodeURIComponent(created.json.raw_token)}`,
    );

    // SQLite stores ONLY sha256(raw_token), never raw token
    const rawRow = ctx.hub.db.db
      .prepare('SELECT id, token_hash FROM human_invites WHERE id = ?')
      .get(created.json.invite.id);
    const expectedHash = crypto.createHash('sha256').update(created.json.raw_token).digest('hex');
    assert.equal(rawRow.token_hash, expectedHash);
    assert.notEqual(rawRow.token_hash, created.json.raw_token);

    // No-expiry invite (ttl_hours: 0 and ttl_hours: null)
    const noExp = await ctx.req('POST', '/api/invites', { handle: 'sam', ttl_hours: 0 });
    assert.equal(noExp.status, 201);
    assert.equal(noExp.json.invite.expires_at, null);

    const nullExp = await ctx.req('POST', '/api/invites', { handle: 'kai', ttl_hours: null });
    assert.equal(nullExp.status, 201);
    assert.equal(nullExp.json.invite.expires_at, null);

    // List invites returns sanitized rows ordered newest-first without token_hash
    const listRes = await ctx.req('GET', '/api/invites');
    assert.equal(listRes.status, 200);
    assert.equal(listRes.json.invites.length, 3);
    for (const inv of listRes.json.invites) {
      assert.equal('token_hash' in inv, false, 'listHumanInvites must never include token_hash');
    }

    // Revoke unknown id -> 404
    const revMissing = await ctx.req('DELETE', '/api/invites/inv_doesnotexist');
    assert.equal(revMissing.status, 404);

    // Revoke existing invite -> 200 with revoked_at populated
    const revOk = await ctx.req('DELETE', `/api/invites/${encodeURIComponent(noExp.json.invite.id)}`);
    assert.equal(revOk.status, 200);
    assert.equal(revOk.json.ok, true);
    assert.ok(typeof revOk.json.invite.revoked_at === 'number' && revOk.json.invite.revoked_at > 0);
    assert.equal('token_hash' in revOk.json.invite, false);
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 2. Invite Redemption (/join & /api/auth/invite), currentActor & Owner Precedence
// ---------------------------------------------------------------------------

test('v3.5.0 GET /join, POST /api/auth/invite, currentActor identity & owner cookie precedence', async () => {
  const ctx = await startTestHub();
  try {
    const created = await ctx.req('POST', '/api/invites', {
      handle: 'alex',
      display_name: 'Alex Rivera',
      ttl_hours: 168,
    });
    assert.equal(created.status, 201);
    const rawToken = created.json.raw_token;

    // Invalid GET /join returns 401 HTML with strict CSP
    const badJoin = await ctx.req('GET', '/join?invite=ahinv_deadbeef', undefined, { cookie: '', redirect: 'manual' });
    assert.equal(badJoin.status, 401);
    assert.match(badJoin.headers.get('content-type') || '', /text\/html/i);
    assert.match(badJoin.headers.get('content-security-policy') || '', /script-src 'self'/);
    assert.match(badJoin.text, /Invalid, expired, or revoked invite link\./);

    // Valid GET /join sets HttpOnly SameSite=Lax invite cookie, registers teammate agent, and 302 -> /
    const goodJoin = await ctx.req('GET', `/join?invite=${encodeURIComponent(rawToken)}`, undefined, {
      cookie: '',
      redirect: 'manual',
    });
    assert.equal(goodJoin.status, 302);
    assert.equal(goodJoin.headers.get('location'), '/');
    const setCookie = goodJoin.headers.get('set-cookie') || '';
    assert.match(setCookie, /ahub_session_[a-f0-9]{20}_invite=ahinv_[a-f0-9]{48}/);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Lax/i);
    assert.match(setCookie, /Path=\//i);
    const teammateCookie = setCookie.split(';')[0];

    // Teammate is registered online in agents table
    const agentsRes = await ctx.req('GET', '/api/agents');
    const alexAgent = agentsRes.json.agents.find((a) => a.id === 'alex');
    assert.ok(alexAgent, 'Teammate must be registered in agents table on /join');
    assert.equal(alexAgent.role, 'human');
    assert.equal(alexAgent.client, 'teammate');
    assert.equal(alexAgent.metadata?.teammate, true);
    assert.equal(alexAgent.metadata?.display_name, 'Alex Rivera');

    // POST /api/auth/invite validates and sets cookie
    const badAuth = await ctx.req('POST', '/api/auth/invite', { token: 'ahinv_bad' }, { cookie: '' });
    assert.equal(badAuth.status, 401);

    const goodAuth = await ctx.req('POST', '/api/auth/invite', { token: rawToken }, { cookie: '' });
    assert.equal(goodAuth.status, 200);
    assert.equal(goodAuth.json.ok, true);
    assert.deepEqual(goodAuth.json.actor, { role: 'teammate', handle: 'alex', displayName: 'Alex Rivera' });
    assert.match(goodAuth.headers.get('set-cookie') || '', /_invite=ahinv_/);

    // GET /api/config/public currentActor for owner vs teammate (cookie & header)
    const ownerPub = await ctx.req('GET', '/api/config/public');
    assert.equal(ownerPub.status, 200);
    assert.deepEqual(ownerPub.json.currentActor, {
      role: 'owner',
      handle: 'human',
      displayName: 'human',
    });

    const teammateCookiePub = await ctx.req('GET', '/api/config/public', undefined, { cookie: teammateCookie });
    assert.equal(teammateCookiePub.status, 200);
    assert.deepEqual(teammateCookiePub.json.currentActor, {
      role: 'teammate',
      handle: 'alex',
      displayName: 'Alex Rivera',
    });

    const teammateHeaderPub = await ctx.req('GET', '/api/config/public', undefined, {
      cookie: '',
      headers: { 'X-Invite-Token': rawToken },
    });
    assert.equal(teammateHeaderPub.status, 200);
    assert.deepEqual(teammateHeaderPub.json.currentActor, {
      role: 'teammate',
      handle: 'alex',
      displayName: 'Alex Rivera',
    });

    // Owner cookie ALWAYS takes precedence over invite cookie (owner never downgrades!)
    const bothCookiesPub = await ctx.req('GET', '/api/config/public', undefined, {
      cookie: `${ctx.ownerCookie}; ${teammateCookie}`,
    });
    assert.equal(bothCookiesPub.status, 200);
    assert.equal(bothCookiesPub.json.currentActor.role, 'owner');
    assert.equal(bothCookiesPub.json.currentActor.handle, 'human');
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 3. Teammate Anti-Spoofing, 403 Owner Boundaries, Revocation & Expiry
// ---------------------------------------------------------------------------

test('v3.5.0 teammate anti-spoofing, strict 403 on owner-only endpoints, and immediate revocation/expiry invalidation', async () => {
  const ctx = await startTestHub();
  try {
    // Seed a secret as owner so we verify teammate cannot see or touch secrets
    const secCreate = await ctx.req('POST', '/api/secrets', {
      name: 'PROD_API_KEY',
      value: 'sk-test-secret-value-9999',
      description: 'Owner secret',
    });
    assert.equal(secCreate.status, 201);

    // Create invite & redeem
    const invRes = await ctx.req('POST', '/api/invites', {
      handle: 'jordan',
      display_name: 'Jordan Lee',
      ttl_hours: 24,
    });
    const inviteId = invRes.json.invite.id;
    const rawToken = invRes.json.raw_token;

    const joinRes = await ctx.req('GET', `/join?invite=${encodeURIComponent(rawToken)}`, undefined, {
      cookie: '',
      redirect: 'manual',
    });
    const tmCookie = (joinRes.headers.get('set-cookie') || '').split(';')[0];

    // 1. Anti-spoofing on POST /api/messages (attempting sender: 'human' & overrides)
    const msgRes = await ctx.req(
      'POST',
      '/api/messages',
      {
        channel: 'general',
        sender: 'human',
        from: 'claude',
        body: 'Hello team from Jordan',
        overrides: { model: 'evil', approvalMode: 'yolo' },
      },
      { cookie: tmCookie },
    );
    assert.equal(msgRes.status, 201);
    assert.equal(msgRes.json.message.sender, 'jordan', 'Teammate sender must be unconditionally forced to bound handle');
    assert.equal(msgRes.json.message.meta.human_teammate, true);
    assert.equal(msgRes.json.message.meta.actor, 'teammate');
    assert.equal(msgRes.json.message.meta.overrides, undefined, 'Teammate must not inject runner overrides');
    const msgSeq = msgRes.json.message.seq;

    // 2. Anti-spoofing on POST /api/claims (attempting owner: 'human')
    const claimRes = await ctx.req(
      'POST',
      '/api/claims',
      {
        scope_key: 'ui:teammate-scope',
        target: 'Navbar polish',
        owner: 'human',
        paths: ['src/nav.js'],
      },
      { cookie: tmCookie },
    );
    assert.equal(claimRes.status, 200);
    assert.equal(claimRes.json.claim.owner, 'jordan', 'Teammate claim owner must be forced to bound handle');

    // 3. Anti-spoofing on POST /api/findings (attempting owner: 'human', author: 'claude')
    const findRes = await ctx.req(
      'POST',
      '/api/findings',
      {
        title: 'Teammate finding',
        owner: 'human',
        author: 'claude',
        severity: 'low',
      },
      { cookie: tmCookie },
    );
    assert.equal(findRes.status, 201);
    assert.equal(findRes.json.finding.owner, 'jordan', 'Teammate finding owner must be forced to bound handle');

    // 4. Anti-spoofing on POST /api/messages/:seq/react AND /reactions
    const react1 = await ctx.req(
      'POST',
      `/api/messages/${msgSeq}/react`,
      { agent: 'human', sender: 'claude', reaction: 'eyes' },
      { cookie: tmCookie },
    );
    assert.equal(react1.status, 200);
    assert.deepEqual(react1.json.message.reactions.eyes, ['jordan']);

    const react2 = await ctx.req(
      'POST',
      `/api/messages/${msgSeq}/reactions`,
      { agent: 'human', reaction: 'ack' },
      { cookie: tmCookie },
    );
    assert.equal(react2.status, 200);
    assert.deepEqual(react2.json.message.reactions.ack, ['jordan']);

    // 5. Teammate receives strict 403 on ALL owner-only, MCP, A2A, and trace endpoints
    const ownerOnlyChecks = [
      ['GET', '/api/settings'],
      ['PATCH', '/api/settings', { hubName: 'Hijacked' }],
      ['GET', '/api/secrets'],
      ['POST', '/api/secrets', { name: 'EVIL', value: '1234' }],
      ['POST', '/api/secrets/PROD_API_KEY/reveal', {}],
      ['GET', '/api/invites'],
      ['POST', '/api/invites', { handle: 'rogue' }],
      ['DELETE', `/api/invites/${encodeURIComponent(inviteId)}`],
      ['PATCH', '/api/channels/general/relay-mode', { relay_mode: 'review' }],
      ['PUT', '/api/memory/profiles', { scope: 'soul', content: 'Hacked soul' }],
      ['POST', `/api/claims/${claimRes.json.claim.id}/worktree`, {}],
      ['GET', '/api/needs-you'],
      ['GET', '/api/mcp/traces'],
      ['GET', '/mcp'],
      ['POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'hub_secret_list', arguments: {} } }],
      ['POST', '/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'hub_secret_get', arguments: { name: 'PROD_API_KEY' } } }],
      ['POST', '/mcp', { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'hub_worktree_create', arguments: { agent: 'jordan', slug: 'escape' } } }],
      ['POST', '/mcp', { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'hub_memory_save', arguments: { key: 'k', value: 'v' } } }],
      ['POST', '/a2a/v1', { jsonrpc: '2.0', id: 5, method: 'message/send', params: { message: { role: 'user', parts: [{ kind: 'text', text: 'hi' }] } } }],
    ];
    for (const [method, endpoint, body] of ownerOnlyChecks) {
      const r = await ctx.req(method, endpoint, body, { cookie: tmCookie });
      assert.equal(r.status, 403, `Expected 403 for teammate cookie on ${method} ${endpoint}, got ${r.status}`);
      const rHdr = await ctx.req(method, endpoint, body, { cookie: '', headers: { 'X-Invite-Token': rawToken } });
      assert.equal(rHdr.status, 403, `Expected 403 for teammate X-Invite-Token on ${method} ${endpoint}, got ${rHdr.status}`);
    }

    // Teammate browser bootstrap reads (/api/overview, /api/attention) work scoped to teammate
    const ov = await ctx.req('GET', '/api/overview?agent=human', undefined, { cookie: tmCookie });
    assert.equal(ov.status, 200);
    assert.equal(ov.json.you, 'jordan');

    const att = await ctx.req('GET', '/api/attention?agent=human', undefined, { cookie: tmCookie });
    assert.equal(att.status, 200);
    assert.equal(att.json.agent, 'jordan');

    // 6. Revocation immediately invalidates teammate cookie, header, and /join
    const revRes = await ctx.req('DELETE', `/api/invites/${encodeURIComponent(inviteId)}`);
    assert.equal(revRes.status, 200);

    const afterRevCookie = await ctx.req('GET', '/api/config/public', undefined, { cookie: tmCookie });
    assert.equal(afterRevCookie.status, 401);
    const afterRevHeader = await ctx.req('GET', '/api/config/public', undefined, {
      cookie: '',
      headers: { 'X-Invite-Token': rawToken },
    });
    assert.equal(afterRevHeader.status, 401);
    const afterRevJoin = await ctx.req('GET', `/join?invite=${encodeURIComponent(rawToken)}`, undefined, {
      cookie: '',
      redirect: 'manual',
    });
    assert.equal(afterRevJoin.status, 401);

    // 7. Expiry immediately invalidates teammate auth & /join
    const expInv = await ctx.req('POST', '/api/invites', { handle: 'tempuser', ttl_hours: 1 });
    const expId = expInv.json.invite.id;
    const expTok = expInv.json.raw_token;
    const beforeExp = await ctx.req('GET', '/api/config/public', undefined, {
      cookie: '',
      headers: { 'X-Invite-Token': expTok },
    });
    assert.equal(beforeExp.status, 200);
    assert.equal(beforeExp.json.currentActor.handle, 'tempuser');

    // Force expires_at into the past
    ctx.hub.db.db.prepare('UPDATE human_invites SET expires_at = ? WHERE id = ?').run(Date.now() - 1000, expId);

    const afterExp = await ctx.req('GET', '/api/config/public', undefined, {
      cookie: '',
      headers: { 'X-Invite-Token': expTok },
    });
    assert.equal(afterExp.status, 401);
    const afterExpJoin = await ctx.req('GET', `/join?invite=${encodeURIComponent(expTok)}`, undefined, {
      cookie: '',
      redirect: 'manual',
    });
    assert.equal(afterExpJoin.status, 401);
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 4. Teammate @mention Wakes Managed Runner (Relay Gate Bypass & Hop Reset)
// ---------------------------------------------------------------------------

test('v3.5.0 teammate @mention bypasses review relay gate, resets hop count, and wakes managed runner cleanly', async () => {
  const receivedTurns = [];
  const ctx = await startTestHub({
    runnersEnabled: true,
    runnerMaxHops: 2,
    runnerSessionFactory: (_kind, opts) => {
      return new MockAdapterSession((session, text) => {
        receivedTurns.push({ agent: opts.config.id, text });
        session.emit('text', { delta: `Ack from @${opts.config.id}: received teammate prompt` });
        session.emit('turn_end', {
          ok: true,
          resultText: '',
          costUsd: 0.001,
          usage: { input_tokens: 10, output_tokens: 12 },
          sessionId: `sess_${opts.config.id}`,
          error: null,
          denials: [],
        });
      });
    },
  });
  try {
    // Create a managed runner @claude
    const addRunner = await ctx.req('POST', '/api/runner/agents', {
      id: 'claude',
      provider: 'claude',
      role: 'coder',
      display_name: 'Claude',
      enabled: true,
    });
    assert.equal(addRunner.status, 201);

    // Switch #general into strict 'review' relay mode (agent-to-agent mentions are held for owner review)
    const setReview = await ctx.req('PATCH', '/api/channels/general/relay-mode', { relay_mode: 'review' });
    assert.equal(setReview.status, 200);
    assert.equal(setReview.json.relay_mode, 'review');

    // Sanity check: an external agent mention in review mode creates a pending relay (not direct wake)
    const agentPost = await ctx.req(
      'POST',
      '/api/messages',
      { channel: 'general', sender: 'codex', body: '@claude agent handoff test' },
      { cookie: '', headers: { Authorization: `Bearer ${ctx.token}` } },
    );
    assert.equal(agentPost.status, 201);
    const pendingRelaysBefore = await ctx.req('GET', '/api/relays?status=pending&channel=general');
    assert.equal(pendingRelaysBefore.json.relays.length, 1, 'Agent-to-agent mention must hit relay gate in review mode');
    assert.equal(receivedTurns.length, 0);

    // Create & redeem teammate invite
    const inv = await ctx.req('POST', '/api/invites', { handle: 'mira', display_name: 'Mira' });
    const join = await ctx.req('GET', `/join?invite=${encodeURIComponent(inv.json.raw_token)}`, undefined, {
      cookie: '',
      redirect: 'manual',
    });
    const miraCookie = (join.headers.get('set-cookie') || '').split(';')[0];

    // Teammate cannot view /api/runner/keys
    const keysDenied = await ctx.req('GET', '/api/runner/keys', undefined, { cookie: miraCookie });
    assert.equal(keysDenied.status, 403);

    // Teammate @mentions @claude in review-mode channel -> bypasses relay gate & wakes @claude directly!
    const tmPost = await ctx.req(
      'POST',
      '/api/messages',
      { channel: 'general', body: '@claude please verify login flow' },
      { cookie: miraCookie },
    );
    assert.equal(tmPost.status, 201);
    assert.equal(tmPost.json.message.sender, 'mira');
    assert.equal(tmPost.json.message.meta.human_teammate, true);

    // Wait for @claude mock runner to finish its turn and post reply
    const deadline = Date.now() + 5000;
    let replyMsg = null;
    while (Date.now() < deadline) {
      const msgs = await ctx.req('GET', '/api/messages?channel=general');
      replyMsg = msgs.json.messages.find((m) => m.sender === 'claude' && m.body.includes('received teammate prompt'));
      if (replyMsg) break;
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.ok(replyMsg, 'Managed runner @claude must wake and reply directly to teammate @mention');
    assert.equal(receivedTurns.length, 1);
    assert.match(receivedTurns[0].text, /@mira/);

    // Verify no extra pending relay was created for the teammate message
    const pendingRelaysAfter = await ctx.req('GET', '/api/relays?status=pending&channel=general');
    assert.equal(pendingRelaysAfter.json.relays.length, 1);

    // Verify hop reset: a non-human message at hop 99 is blocked (max_hops_reached), while human_teammate resets hop to 0
    const blockedHop = ctx.hub.runtime.runner.onMessage({
      seq: 9998,
      channel: 'general',
      sender: 'codex',
      mentions: ['claude'],
      to: ['claude'],
      body: '@claude over hop ceiling',
      meta: { hop: 99 },
    });
    assert.ok(
      blockedHop.some((d) => d.agent === 'claude' && d.reason === 'max_hops_reached'),
      `Expected non-human message at hop 99 to hit max_hops_reached, got: ${JSON.stringify(blockedHop)}`,
    );

    const deliveries = ctx.hub.runtime.runner.onMessage({
      seq: 9999,
      channel: 'general',
      sender: 'mira',
      mentions: ['claude'],
      to: ['claude'],
      body: '@claude hop reset check',
      meta: { human_teammate: true, hop: 99 },
    });
    assert.ok(
      deliveries.some((d) => d.agent === 'claude' && d.status === 'queued'),
      `Expected teammate message with high hop to reset hop and queue, got: ${JSON.stringify(deliveries)}`,
    );
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 5. Kanban Card -> 1-Click Run in Worktree (POST /api/claims/:id/worktree)
// ---------------------------------------------------------------------------

test('v3.5.0 POST /api/claims/:id/worktree creates bootstrapped worktree, binds claim, broadcasts SSE & posts @agent kickoff', async () => {
  const repoDir = mkTmp('ahub-v35-wt-');
  initTempGitRepo(repoDir);
  const ctx = await startTestHub({ rootDir: repoDir });
  const sse = sseCollector(ctx.url, { cookie: ctx.ownerCookie });
  try {
    await sse.ready;

    // Create a scope claim owned by @codex
    const createdClaim = await ctx.req('POST', '/api/claims', {
      scope_key: 'auth:jwt-refresh',
      target: 'Fix JWT Refresh Race',
      owner: 'codex',
      summary: 'Serialize concurrent token refresh requests',
      paths: ['src/auth.mjs'],
    });
    assert.equal(createdClaim.status, 200);
    const claimId = createdClaim.json.claim.id;
    assert.equal(createdClaim.json.claim.worktree, '');

    // Unknown claim -> 404
    const missing = await ctx.req('POST', '/api/claims/999999/worktree', {});
    assert.equal(missing.status, 404);

    // Non-owner bearer token -> 403
    const denied = await ctx.req(
      'POST',
      `/api/claims/${claimId}/worktree`,
      {},
      { cookie: '', headers: { Authorization: `Bearer ${ctx.token}` } },
    );
    assert.equal(denied.status, 403);

    // Owner triggers 1-click Run in Worktree
    const runWt = await ctx.req('POST', `/api/claims/${claimId}/worktree`, {
      channel: 'general',
    });
    assert.equal(runWt.status, 200, `Unexpected error: ${runWt.text}`);
    assert.equal(runWt.json.ok, true);
    assert.ok(runWt.json.worktree?.id, 'Must return created worktree metadata');
    assert.ok(fs.existsSync(runWt.json.worktree.path), 'Created worktree directory must exist on disk');
    assert.match(runWt.json.worktree.branch, /^agent\/codex\/scope-/);
    assert.ok(runWt.json.bootstrapped && typeof runWt.json.bootstrapped === 'object');
    assert.equal(runWt.json.claim.worktree, `hub:${runWt.json.worktree.id}`);

    // Kickoff message posted in #general mentioning @codex with scope, files, branch & path
    const kickoff = runWt.json.message;
    assert.ok(kickoff, 'Must post kickoff message');
    assert.equal(kickoff.channel, 'general');
    assert.ok(kickoff.mentions.includes('codex') || kickoff.to.includes('codex'));
    assert.match(kickoff.body, /@codex/);
    assert.match(kickoff.body, /Fix JWT Refresh Race/);
    assert.match(kickoff.body, /src\/auth\.mjs/);
    assert.match(kickoff.body, new RegExp(runWt.json.worktree.branch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));

    // SSE broadcast claims_updated carries updated worktree field
    const sseEv = await sse.waitFor(
      (ev) => ev.event === 'claims_updated' && ev.data?.claim?.id === claimId && ev.data?.claim?.worktree === `hub:${runWt.json.worktree.id}`,
      5000,
      'claims_updated SSE with bound worktree',
    );
    assert.equal(sseEv.data.claim.worktree, `hub:${runWt.json.worktree.id}`);

    // Verify persistence in GET /api/claims
    const claimsList = await ctx.req('GET', '/api/claims?status=active');
    const persisted = claimsList.json.claims.find((c) => c.id === claimId);
    assert.equal(persisted.worktree, `hub:${runWt.json.worktree.id}`);

    // Test db.updateClaimWorktree directly (returns null on missing)
    assert.equal(ctx.hub.db.updateClaimWorktree(999999, 'hub:none'), null);
    const updatedByKey = ctx.hub.db.updateClaimWorktree('auth:jwt-refresh', '  hub:custom-wt  ');
    assert.equal(updatedByKey.worktree, 'hub:custom-wt');
  } finally {
    sse.close();
    await ctx.cleanup();
    rmSafe(repoDir);
  }
});

// ---------------------------------------------------------------------------
// 6. Readable SOUL.md Room Persona Memory (DB, REST, Disk Sync & MCP hub_session_start)
// ---------------------------------------------------------------------------

test('v3.5.0 SOUL.md profile: 4000-char cap, disk sync, GET/PUT /api/memory/profiles, disk fallback & hub_session_start injection', async () => {
  const ctx = await startTestHub();
  try {
    // Initial GET /api/memory/profiles includes empty soul object with maxChars: 4000
    const initial = await ctx.req('GET', '/api/memory/profiles?workspace=default');
    assert.equal(initial.status, 200);
    assert.equal(initial.json.ok, true);
    assert.equal(initial.json.soul.scope, 'soul');
    assert.equal(initial.json.soul.content, '');
    assert.equal(initial.json.soul.chars, 0);
    assert.equal(initial.json.soul.maxChars, SOUL_PROFILE_CHAR_CAP);
    assert.equal(SOUL_PROFILE_CHAR_CAP, 4000);

    // Budget enforcement (> 4000 chars rejected with 400)
    const tooBig = await ctx.req('PUT', '/api/memory/profiles', {
      scope: 'soul',
      content: 's'.repeat(4001),
    });
    assert.equal(tooBig.status, 400);
    assert.match(tooBig.json.error, /SOUL\.md/);

    // Secret-like payload rejected with 400
    const secretSoul = await ctx.req('PUT', '/api/memory/profiles', {
      scope: 'soul',
      content: 'OPENAI_API_KEY=sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456',
    });
    assert.equal(secretSoul.status, 400);

    // Save SOUL.md with syncDisk: true -> persists in SQLite AND writes <dataDir>/SOUL.md
    const soulText = '# Room Persona & Ground Rules\n- Zero external npm dependencies.\n- Verify every fix with regression tests.';
    const saved = await ctx.req('PUT', '/api/memory/profiles', {
      scope: 'soul',
      content: soulText,
      syncDisk: true,
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.json.ok, true);
    assert.equal(saved.json.profile.scope, 'soul');
    assert.equal(saved.json.profile.chars, soulText.length);
    assert.equal(saved.json.profile.maxChars, 4000);
    assert.ok(saved.json.profile.updated_at);
    const expectedDiskPath = path.join(ctx.dataDir, 'SOUL.md');
    assert.equal(saved.json.profile.disk_path, expectedDiskPath);
    assert.ok(fs.existsSync(expectedDiskPath), 'SOUL.md must be written to dataDir when syncDisk=true');
    assert.equal(fs.readFileSync(expectedDiskPath, 'utf8'), soulText);

    // GET /api/memory/profiles returns updated soul metadata & content
    const fetched = await ctx.req('GET', '/api/memory/profiles?workspace=default');
    assert.equal(fetched.status, 200);
    assert.equal(fetched.json.soul.scope, 'soul');
    assert.equal(fetched.json.soul.content, soulText);
    assert.equal(fetched.json.soul.chars, soulText.length);
    assert.equal(fetched.json.soul.maxChars, 4000);
    assert.equal(fetched.json.soul.disk_path, expectedDiskPath);
    assert.equal(fetched.json.soul_profile, soulText);

    // MCP hub_session_start automatically injects SOUL.md alongside user_profile & workspace_memory
    const sessionRes = await ctx.mcpRpc('tools/call', {
      name: 'hub_session_start',
      arguments: { agent: 'claude' },
    });
    assert.equal(sessionRes.status, 200);
    assert.equal(Boolean(sessionRes.json.result.isError), false);
    const sc = sessionRes.json.result.structuredContent;
    assert.equal(sc.soul, soulText);
    assert.equal(sc.soul_profile, soulText);

    // Disk fallback test: fresh HubDB with pre-existing <dataDir>/SOUL.md reads directly from disk
    const freshDir = mkTmp('ahub-v35-souldisk-');
    try {
      const diskSoul = 'Always prefer small focused PRs.';
      fs.writeFileSync(path.join(freshDir, 'SOUL.md'), diskSoul, 'utf8');
      const freshDb = new HubDB(path.join(freshDir, 'hub.sqlite'));
      try {
        const profiles = freshDb.getMemoryProfiles('default', { dataDir: freshDir });
        assert.equal(profiles.soul.source, 'disk');
        assert.equal(profiles.soul.content, diskSoul);
        assert.equal(profiles.soul.chars, diskSoul.length);
        assert.equal(profiles.soul.maxChars, 4000);
        assert.equal(profiles.soul.disk_path, path.join(freshDir, 'SOUL.md'));
      } finally {
        freshDb.close();
      }
    } finally {
      rmSafe(freshDir);
    }
  } finally {
    await ctx.cleanup();
  }
});
