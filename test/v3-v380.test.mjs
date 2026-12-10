import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  COMPUTER_AUDIT_GENESIS_HASH,
  createComputerUseManager,
  validateClickArgs,
  validateTypeArgs,
  verifyComputerAuditChain,
} from '../src/computer-use.mjs';
import { MCP_TOOLS, executeTool } from '../src/mcp-core.mjs';
import { createHubServer } from '../src/server.mjs';

// Valid 1x1 PNG image (base64, >= 45 bytes with PNG signature, IHDR, IDAT, IEND)
const MOCK_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function createTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function removeTempDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* ignore Windows file-handle races in temp cleanup */
  }
}

async function waitFor(predicate, { timeoutMs = 4000, intervalMs = 20 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await predicate();
    if (val) return val;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}

function createMockDriver() {
  const calls = {
    screenshot: [],
    windows: [],
    click: [],
    type: [],
  };
  return {
    calls,
    driver: {
      async screenshot() {
        calls.screenshot.push({ at: Date.now() });
        const buf = Buffer.from(MOCK_PNG_B64, 'base64');
        return {
          base64: MOCK_PNG_B64,
          mimeType: 'image/png',
          bytes: buf.length,
          width: 1920,
          height: 1080,
        };
      },
      async windows() {
        calls.windows.push({ at: Date.now() });
        return {
          windows: [
            { title: 'Agent Hub — Main', app: 'chrome', bounds: { x: 0, y: 0, width: 1280, height: 800 } },
            { title: 'Terminal', app: 'pwsh', bounds: { x: 100, y: 120, width: 900, height: 600 } },
          ],
        };
      },
      async click(args) {
        calls.click.push({ ...args });
        return { x: args.x, y: args.y, button: args.button };
      },
      async type(args) {
        calls.type.push({ ...args });
        return { typed_length: String(args.text || '').length, key: args.key || null };
      },
    },
  };
}

async function startTestHub(extraOpts = {}) {
  const ownDataDir = !extraOpts.dataDir;
  const dataDir = extraOpts.dataDir || createTempDir('ahub-v380-data-');
  const testToken = extraOpts.token || 'ahub_v380_test_token_0123456789abcdef0123456789ab';
  const hub = createHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir,
    token: testToken,
    writePidFile: false,
    automationsAutoStart: false,
    ...extraOpts,
  });
  const addr = await hub.listen();
  const url = addr.url;

  const loginRes = await fetch(`${url}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: testToken }),
  });
  assert.equal(loginRes.status, 200);
  const rawCookie = loginRes.headers.get('set-cookie');
  const ownerCookie = rawCookie ? rawCookie.split(';')[0] : '';
  assert.ok(ownerCookie.length > 0, 'owner session cookie must be issued');

  const ownerHeaders = { Cookie: ownerCookie, 'Content-Type': 'application/json' };
  const bearerHeaders = { Authorization: `Bearer ${testToken}`, 'Content-Type': 'application/json' };

  const scoped = hub.db.createParticipantToken({ agent_id: 'codex', label: 'v380-scoped' });
  const scopedHeaders = { Authorization: `Bearer ${scoped.token}`, 'Content-Type': 'application/json' };

  const invite = hub.db.createHumanInvite({ handle: 'alex', display_name: 'Alex', created_by: 'human' });
  const teammateHeaders = { 'X-Invite-Token': invite.raw_token, 'Content-Type': 'application/json' };

  async function mcpRpc(method, params = {}, { headers = bearerHeaders, agent = 'claude', id = 1, protocolVersion = '2026-07-28' } = {}) {
    const qs = agent ? `?agent=${encodeURIComponent(agent)}` : '';
    const res = await fetch(`${url}/mcp${qs}`, {
      method: 'POST',
      headers: {
        ...headers,
        'MCP-Protocol-Version': protocolVersion,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: res.status, json, text };
  }

  return {
    hub,
    url,
    dataDir,
    ownerHeaders,
    bearerHeaders,
    scopedHeaders,
    teammateHeaders,
    mcpRpc,
    async close({ keepDataDir = false } = {}) {
      await hub.close();
      if (ownDataDir && !keepDataDir) {
        removeTempDir(dataDir);
      }
    },
  };
}

// ---------------------------------------------------------------------------
// 1. Unit Tests: Strict Input Validation, Fail-Closed Timeout, Abort, & Audit Chain
// ---------------------------------------------------------------------------

test('v3.8.0 Computer Use unit: strict input validation, fail-closed timeout, requireApprovalForRead, abort & SHA-256 chain tamper detection', async () => {
  // 1a. validateClickArgs bounds & button allowlist
  assert.deepEqual(validateClickArgs({ x: 0, y: 0 }), { x: 0, y: 0, button: 'left', reason: '' });
  assert.deepEqual(validateClickArgs({ x: 7680, y: 4320, button: 'double', reason: 'Submit' }), {
    x: 7680,
    y: 4320,
    button: 'double',
    reason: 'Submit',
  });
  assert.deepEqual(validateClickArgs({ x: 120, y: 240, button: 'right' }), {
    x: 120,
    y: 240,
    button: 'right',
    reason: '',
  });
  for (const bad of [
    { x: -1, y: 10 },
    { x: 7681, y: 10 },
    { x: 10, y: -1 },
    { x: 10, y: 4321 },
    { x: 12.5, y: 10 },
    { x: '100', y: 10 },
    { x: 10, y: 10, button: 'middle' },
    { x: 10, y: 10, button: '__proto__' },
    { x: 10, y: 10, reason: 'bad\0null' },
  ]) {
    assert.throws(() => validateClickArgs(bad), (err) => err?.status === 400, `expected 400 for click ${JSON.stringify(bad)}`);
  }

  // 1b. validateTypeArgs text bounds, null-byte guard, & key allowlist
  assert.deepEqual(validateTypeArgs({ text: 'hello world' }), { text: 'hello world', key: '', reason: '' });
  assert.deepEqual(validateTypeArgs({ key: 'Ctrl+C' }), { text: '', key: 'Ctrl+C', reason: '' });
  assert.deepEqual(validateTypeArgs({ text: 'npm test', key: 'Enter', reason: 'Run tests' }), {
    text: 'npm test',
    key: 'Enter',
    reason: 'Run tests',
  });
  for (const bad of [
    {},
    { text: '' },
    { text: 'a'.repeat(501) },
    { text: 'abc\0def' },
    { key: 'Alt+F4' },
    { key: 'Win+R' },
    { text: 12345 },
    { key: 13 },
  ]) {
    assert.throws(() => validateTypeArgs(bad), (err) => err?.status === 400, `expected 400 for type ${JSON.stringify(bad)}`);
  }

  // 1c. Manager fail-closed timeout (NEVER auto-approves), AbortSignal, & requireApprovalForRead
  const mock = createMockDriver();
  const mgr = createComputerUseManager({
    driver: mock.driver,
    approvalTimeoutMs: 90,
  });

  // OFF by default -> throws 403 and records blocked_disabled
  assert.equal(mgr.status().enabled, false);
  await assert.rejects(() => mgr.screenshot({ agent: 'claude' }), (err) => err?.status === 403);
  assert.equal(mgr.getAuditLog()[0].event, 'blocked_disabled');
  assert.equal(mgr.getAuditLog()[0].prev_hash, COMPUTER_AUDIT_GENESIS_HASH);

  // Enable with requireApprovalForRead = true
  mgr.setEnabled(true, { requireApprovalForRead: true, actor: 'human' });
  assert.equal(mgr.status().enabled, true);
  assert.equal(mgr.status().requireApprovalForRead, true);

  // Read-only screenshot must park when requireApprovalForRead === true, and fail-closed on timeout
  const timedOutShot = await mgr.screenshot({ agent: 'claude' });
  assert.equal(timedOutShot.ok, false);
  assert.equal(timedOutShot.approved, false);
  assert.equal(timedOutShot.status, 'timed_out');
  assert.equal(timedOutShot.timed_out, true);
  assert.equal(mock.calls.screenshot.length, 0, 'timed-out action must never execute driver');

  // AbortSignal cancels parked click cleanly
  const ac = new AbortController();
  const abortPromise = mgr.click({ x: 50, y: 60 }, { agent: 'claude', signal: ac.signal });
  assert.equal(mgr.listPendingApprovals().length, 1);
  ac.abort();
  const abortRes = await abortPromise;
  assert.equal(abortRes.ok, false);
  assert.equal(abortRes.approved, false);
  assert.equal(abortRes.status, 'aborted');
  assert.equal(mgr.listPendingApprovals().length, 0);
  assert.equal(mock.calls.click.length, 0);

  // Verify SHA-256 chain passes cleanly and detects single-byte tamper
  const entries = mgr.getAuditLog();
  assert.ok(entries.length >= 4);
  const validCheck = verifyComputerAuditChain(entries);
  assert.equal(validCheck.ok, true);
  assert.equal(validCheck.count, entries.length);

  const tampered = structuredClone(entries);
  tampered[1].note = `${tampered[1].note}!`;
  const tamperedCheck = verifyComputerAuditChain(tampered);
  assert.equal(tamperedCheck.ok, false);
  assert.match(tamperedCheck.error, /Tamper detected/i);

  mgr.close();
});

// ---------------------------------------------------------------------------
// 2. 30-Second First-Run Onboarding Wizard (Status, Connect-All w/ Backups & Hooks, Dismiss, Persistence, 403)
// ---------------------------------------------------------------------------

test('v3.8.0 Onboarding Wizard: status, connect-all with .bak backups & lock guards, dismiss persistence, and 403 enforcement', async () => {
  const fakeHome = createTempDir('ahub-v380-home-');
  const dataDir = createTempDir('ahub-v380-onb-data-');
  let ctx = null;
  try {
    // Seed pre-existing configs for Claude Code, Cursor, and Codex in isolated fake home
    const claudeCfgPath = path.join(fakeHome, '.claude.json');
    fs.writeFileSync(claudeCfgPath, `${JSON.stringify({ existingKey: 'keep-me', mcpServers: {} }, null, 2)}\n`, 'utf8');
    fs.mkdirSync(path.join(fakeHome, '.claude'), { recursive: true });

    const cursorDir = path.join(fakeHome, '.cursor');
    fs.mkdirSync(cursorDir, { recursive: true });
    const cursorMcpPath = path.join(cursorDir, 'mcp.json');
    fs.writeFileSync(cursorMcpPath, `${JSON.stringify({ mcpServers: { other: { command: 'echo' } } }, null, 2)}\n`, 'utf8');

    const codexDir = path.join(fakeHome, '.codex');
    fs.mkdirSync(codexDir, { recursive: true });
    const codexCfgPath = path.join(codexDir, 'config.toml');
    fs.writeFileSync(codexCfgPath, 'model = "gpt-5.4"\n', 'utf8');

    ctx = await startTestHub({
      dataDir,
      setupHomeDir: fakeHome,
      setupDetectCli: false,
    });

    // 2a. Non-owner auth checks -> 403 for teammate, scoped token, non-owner bearer, and proxied loopback
    for (const badHeaders of [ctx.teammateHeaders, ctx.scopedHeaders, ctx.bearerHeaders]) {
      assert.equal((await fetch(`${ctx.url}/api/onboarding/status`, { headers: badHeaders })).status, 403);
      assert.equal(
        (await fetch(`${ctx.url}/api/onboarding/connect-all`, { method: 'POST', headers: badHeaders, body: '{}' })).status,
        403,
      );
      assert.equal(
        (await fetch(`${ctx.url}/api/onboarding/dismiss`, { method: 'POST', headers: badHeaders, body: '{}' })).status,
        403,
      );
    }
    const proxiedConnect = await fetch(`${ctx.url}/api/onboarding/connect-all`, {
      method: 'POST',
      headers: { ...ctx.ownerHeaders, 'X-Forwarded-For': '203.0.113.5' },
      body: '{}',
    });
    assert.equal(proxiedConnect.status, 403);

    // 2b. Initial GET /api/onboarding/status
    const stRes = await fetch(`${ctx.url}/api/onboarding/status`, { headers: ctx.ownerHeaders });
    assert.equal(stRes.status, 200);
    const st = await stRes.json();
    assert.equal(st.ok, true);
    assert.equal(st.dismissed, false);
    assert.equal(st.showWizard, true);
    assert.equal(st.isFreshRoom, true);
    const detectedIds = new Set(st.detectedClients.map((c) => c.id));
    assert.ok(detectedIds.has('claude'));
    assert.ok(detectedIds.has('cursor'));
    assert.ok(detectedIds.has('codex'));
    assert.equal(st.unconnectedCount, 3);
    assert.equal(st.hooksAvailable.claudeCode, true);
    assert.equal(st.hooksAvailable.cursor, true);
    assert.ok(Array.isArray(st.starterPrompts) && st.starterPrompts.length >= 3);
    for (const sp of st.starterPrompts) {
      assert.equal(typeof sp.id, 'string');
      assert.equal(typeof sp.label, 'string');
      assert.equal(typeof sp.prompt, 'string');
      assert.equal(typeof sp.blind, 'boolean');
    }

    // 2c. POST /api/onboarding/connect-all connects all 3 clients with .bak backups + installs Claude & Cursor lock guards
    const connRes = await fetch(`${ctx.url}/api/onboarding/connect-all`, {
      method: 'POST',
      headers: ctx.ownerHeaders,
      body: JSON.stringify({ includeLockGuards: true }),
    });
    assert.equal(connRes.status, 200);
    const conn = await connRes.json();
    assert.equal(conn.ok, true);
    const connectedIds = new Set(conn.connected.map((c) => c.client));
    assert.ok(connectedIds.has('claude'));
    assert.ok(connectedIds.has('cursor'));
    assert.ok(connectedIds.has('codex'));
    assert.ok(conn.backups.length >= 3, `expected >= 3 .bak backups, got ${conn.backups.length}`);
    for (const bak of conn.backups) {
      assert.ok(bak.includes('.bak-'), `backup path should include .bak-: ${bak}`);
      assert.ok(fs.existsSync(bak), `backup file must exist on disk: ${bak}`);
    }

    // Verify existing user keys were preserved and agent-hub MCP server added
    const updatedClaude = JSON.parse(fs.readFileSync(claudeCfgPath, 'utf8'));
    assert.equal(updatedClaude.existingKey, 'keep-me');
    assert.ok(updatedClaude.mcpServers['agent-hub']);
    const updatedCursor = JSON.parse(fs.readFileSync(cursorMcpPath, 'utf8'));
    assert.ok(updatedCursor.mcpServers.other);
    assert.ok(updatedCursor.mcpServers['agent-hub']);
    const updatedCodex = fs.readFileSync(codexCfgPath, 'utf8');
    assert.ok(updatedCodex.includes('[mcp_servers.agent-hub]'));

    // Verify Claude Code & Cursor lock guards installed
    const installedHookClients = new Set(conn.hooksInstalled.map((h) => h.client));
    assert.ok(installedHookClients.has('claude-code'));
    assert.ok(installedHookClients.has('cursor'));
    assert.ok(fs.existsSync(path.join(fakeHome, '.claude', 'settings.json')));
    assert.ok(fs.existsSync(path.join(fakeHome, '.cursor', 'hooks.json')));
    const claudeSettings = JSON.parse(fs.readFileSync(path.join(fakeHome, '.claude', 'settings.json'), 'utf8'));
    assert.ok(Array.isArray(claudeSettings.hooks?.PreToolUse) && claudeSettings.hooks.PreToolUse.length > 0);
    const cursorHooks = JSON.parse(fs.readFileSync(path.join(fakeHome, '.cursor', 'hooks.json'), 'utf8'));
    assert.ok(Array.isArray(cursorHooks.hooks?.preToolUse) && cursorHooks.hooks.preToolUse.length > 0);
    assert.equal(typeof conn.summary, 'string');

    // After connect-all, onboarding is marked completed -> showWizard === false, unconnectedCount === 0
    const afterConn = await (await fetch(`${ctx.url}/api/onboarding/status`, { headers: ctx.ownerHeaders })).json();
    assert.equal(afterConn.showWizard, false);
    assert.equal(afterConn.unconnectedCount, 0);

    // 2d. POST /api/onboarding/dismiss persists across server restarts
    const disRes = await fetch(`${ctx.url}/api/onboarding/dismiss`, {
      method: 'POST',
      headers: ctx.ownerHeaders,
      body: '{}',
    });
    assert.equal(disRes.status, 200);
    const disJson = await disRes.json();
    assert.equal(disJson.ok, true);
    assert.equal(disJson.dismissed, true);

    await ctx.close({ keepDataDir: true });
    ctx = await startTestHub({
      dataDir,
      setupHomeDir: fakeHome,
      setupDetectCli: false,
    });
    const afterRestart = await (await fetch(`${ctx.url}/api/onboarding/status`, { headers: ctx.ownerHeaders })).json();
    assert.equal(afterRestart.dismissed, true);
    assert.equal(afterRestart.showWizard, false);
  } finally {
    if (ctx) await ctx.close({ keepDataDir: true });
    removeTempDir(fakeHome);
    removeTempDir(dataDir);
  }
});

// ---------------------------------------------------------------------------
// 3. Live Usage & Window Reset Tracker (5h, 24h UTC, 7d, Budget %, Alerts, Needs You, 403)
// ---------------------------------------------------------------------------

test('v3.8.0 Live Usage & Window Reset Tracker: exact 5h/24h/7d sums, resets_at, budget_pct, alerts, Needs You integration, & 403', async () => {
  const ctx = await startTestHub();
  try {
    const runner = ctx.hub.runtime.runner;
    assert.ok(runner, 'runner manager must be active');

    // Create 3 managed agents with distinct daily budget caps & fallback models
    runner.createAgent({
      id: 'claude-a',
      provider: 'claude',
      model: 'opus',
      fallbackModels: ['sonnet', 'haiku'],
      dailyBudgetUsd: 10,
      approvalMode: 'ask',
    });
    runner.createAgent({
      id: 'codex-b',
      provider: 'codex',
      model: 'gpt-5.4',
      fallbackModels: ['gpt-5.4-mini'],
      dailyBudgetUsd: 5,
      approvalMode: 'ask',
    });
    runner.createAgent({
      id: 'gemini-c',
      provider: 'antigravity',
      model: 'gemini-3-pro',
      dailyBudgetUsd: 20,
      approvalMode: 'plan',
    });

    // Seed synthetic runner_runs across 5h, 24h UTC, 7d, and >7d timestamps
    const nowMs = Date.now();
    const HOUR_MS = 60 * 60 * 1000;
    const DAY_MS = 24 * HOUR_MS;
    const todayStartMs = Date.UTC(
      new Date(nowMs).getUTCFullYear(),
      new Date(nowMs).getUTCMonth(),
      new Date(nowMs).getUTCDate(),
    );

    // Ensure our 5h runs are ALSO strictly within today UTC (handle tests running right after UTC midnight!)
    const elapsedTodayMs = Math.max(0, nowMs - todayStartMs);
    const offsetOldest5hMs = Math.min(2 * HOUR_MS, Math.floor(elapsedTodayMs * 0.7));
    const offsetMid5hMs = Math.min(1 * HOUR_MS, Math.floor(elapsedTodayMs * 0.4));
    const offsetRecent5hMs = Math.min(30 * 60 * 1000, Math.floor(elapsedTodayMs * 0.2));

    const tsOldest5h = new Date(nowMs - offsetOldest5hMs).toISOString();
    const tsMid5h = new Date(nowMs - offsetMid5hMs).toISOString();
    const tsRecent5h = new Date(nowMs - offsetRecent5hMs).toISOString();
    const ts3DaysAgo = new Date(nowMs - 3 * DAY_MS).toISOString();
    const ts10DaysAgo = new Date(nowMs - 10 * DAY_MS).toISOString();

    const ins = ctx.hub.db.db.prepare(`
      INSERT INTO runner_runs (
        id, agent_id, instance_uid, channel, status, hop, session_id,
        cost_usd, input_tokens, output_tokens, model, error, started_at, ended_at
      ) VALUES (?, ?, '', 'general', 'done', 0, '', ?, ?, ?, ?, '', ?, ?)
    `);

    // 5h & today UTC: claude-a ($4.50 + $4.00 = $8.50 -> 85% of $10 budget!)
    ins.run('run_5h_1', 'claude-a', 4.5, 1000, 500, 'opus', tsOldest5h, tsOldest5h);
    ins.run('run_5h_2', 'claude-a', 4.0, 2000, 1000, 'opus', tsMid5h, tsMid5h);
    // 5h & today UTC: codex-b ($5.50 -> 110% of $5 budget!)
    ins.run('run_5h_3', 'codex-b', 5.5, 500, 250, 'gpt-5.4', tsRecent5h, tsRecent5h);
    // 3 days ago (inside 7d, outside 5h & 24h UTC): gemini-c ($3.00)
    ins.run('run_3d_1', 'gemini-c', 3.0, 4000, 2000, 'gemini-3-pro', ts3DaysAgo, ts3DaysAgo);
    // 10 days ago (outside ALL windows!): gemini-c ($99.00)
    ins.run('run_10d_1', 'gemini-c', 99.0, 9000, 9000, 'gemini-3-pro', ts10DaysAgo, ts10DaysAgo);

    // Open Auto-Wake circuit breaker on gemini-c so circuit_open alert fires
    ctx.hub.autoWake.recordWakeOutcome('gemini-c', { ok: false, fatalAuth: true, error: 'auth expired' });

    // 3a. Non-owner auth checks -> 403
    for (const badHeaders of [ctx.teammateHeaders, ctx.scopedHeaders, ctx.bearerHeaders]) {
      assert.equal((await fetch(`${ctx.url}/api/usage/windows`, { headers: badHeaders })).status, 403);
    }

    // 3b. Owner GET /api/usage/windows -> exact window totals & agent breakdowns
    const winRes = await fetch(`${ctx.url}/api/usage/windows`, { headers: ctx.ownerHeaders });
    assert.equal(winRes.status, 200);
    const data = await winRes.json();
    assert.equal(data.ok, true);

    // 5h rolling window assertions
    assert.equal(data.window_5h.tokens_in, 3500);
    assert.equal(data.window_5h.tokens_out, 1750);
    assert.equal(data.window_5h.total_tokens, 5250);
    assert.equal(data.window_5h.cost_usd, 14);
    assert.equal(data.window_5h.runs, 3);
    assert.equal(data.window_5h.resets_at, new Date(Date.parse(tsOldest5h) + 5 * HOUR_MS).toISOString());

    // 24h / today UTC window assertions
    assert.equal(data.window_24h.tokens_in, 3500);
    assert.equal(data.window_24h.tokens_out, 1750);
    assert.equal(data.window_24h.total_tokens, 5250);
    assert.equal(data.window_24h.cost_usd, 14);
    assert.equal(data.window_24h.runs, 3);
    assert.equal(data.window_24h.resets_at, new Date(todayStartMs + DAY_MS).toISOString());

    // 7-day window assertions (includes 3-day run, excludes 10-day run!)
    assert.equal(data.window_7d.tokens_in, 7500);
    assert.equal(data.window_7d.tokens_out, 3750);
    assert.equal(data.window_7d.total_tokens, 11250);
    assert.equal(data.window_7d.cost_usd, 17);
    assert.equal(data.window_7d.runs, 4);

    // Per-agent breakdown assertions
    const byId = new Map(data.agents.map((a) => [a.id, a]));
    const claudeA = byId.get('claude-a');
    assert.equal(claudeA.provider, 'claude');
    assert.equal(claudeA.model, 'opus');
    assert.equal(claudeA.daily_budget_usd, 10);
    assert.equal(claudeA.today_cost_usd, 8.5);
    assert.equal(claudeA.budget_pct, 85);
    assert.equal(claudeA.window_5h_tokens, 4500);
    assert.equal(claudeA.window_5h_cost_usd, 8.5);
    assert.equal(claudeA.window_5h_resets_at, new Date(Date.parse(tsOldest5h) + 5 * HOUR_MS).toISOString());
    assert.deepEqual(claudeA.fallback_models, ['sonnet', 'haiku']);

    const codexB = byId.get('codex-b');
    assert.equal(codexB.daily_budget_usd, 5);
    assert.equal(codexB.today_cost_usd, 5.5);
    assert.equal(codexB.budget_pct, 110);
    assert.equal(codexB.window_5h_tokens, 750);

    const geminiC = byId.get('gemini-c');
    assert.equal(geminiC.today_cost_usd, 0);
    assert.equal(geminiC.budget_pct, 0);
    assert.equal(geminiC.window_5h_tokens, 0);
    assert.equal(geminiC.window_5h_resets_at, null);
    assert.equal(geminiC.circuit_open, true);

    // Alerts assertions
    const alertByAgent = new Map(data.alerts.map((a) => [`${a.agent_id}:${a.kind}`, a]));
    assert.ok(alertByAgent.has('claude-a:budget_high'), 'claude-a at 85% must raise budget_high alert');
    assert.equal(alertByAgent.get('claude-a:budget_high').severity, 'warning');
    assert.ok(alertByAgent.has('codex-b:budget_high'), 'codex-b at 110% must raise budget_high alert');
    assert.equal(alertByAgent.get('codex-b:budget_high').severity, 'critical');
    assert.ok(alertByAgent.has('gemini-c:circuit_open'), 'gemini-c open breaker must raise circuit_open alert');

    // 3c. GET /api/needs-you surfaces usage_alerts
    const nyRes = await fetch(`${ctx.url}/api/needs-you`, { headers: ctx.ownerHeaders });
    assert.equal(nyRes.status, 200);
    const ny = await nyRes.json();
    assert.ok(Array.isArray(ny.usage_alerts));
    assert.equal(ny.usage_alerts.length, data.alerts.length);
    assert.ok(Array.isArray(ny.computer_approvals));
  } finally {
    await ctx.close();
  }
});

// ---------------------------------------------------------------------------
// 4. End-to-End Computer Use: 45 MCP Tools, OFF-by-Default, Approval Gate, Needs You, Kill-Switch, Redaction, Audit, & 403
// ---------------------------------------------------------------------------

test('v3.8.0 Computer Use E2E: 45 MCP tools, OFF by default, inline screenshot, approval approve/deny, kill-switch, secret redaction, SHA-256 audit & 403 guards', async () => {
  const mock = createMockDriver();
  const dataDir = createTempDir('ahub-v380-cu-data-');
  let ctx = await startTestHub({
    dataDir,
    computerUseDriver: mock.driver,
    computerUseApprovalTimeoutMs: 15_000,
  });

  try {
    // 4a. Verify 45 MCP tools & metadata annotations for all 4 hub_computer_* tools
    assert.equal(MCP_TOOLS.length, 45);
    const listRes = await ctx.mcpRpc('tools/list', {}, { id: 1 });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.json.result.tools.length, 45);
    const byName = new Map(listRes.json.result.tools.map((t) => [t.name, t]));
    for (const [name, readOnly, destructive] of [
      ['hub_computer_screenshot', true, false],
      ['hub_computer_windows', true, false],
      ['hub_computer_click', false, true],
      ['hub_computer_type', false, true],
    ]) {
      const t = byName.get(name);
      assert.ok(t, `expected MCP tool ${name}`);
      assert.equal(t.annotations.readOnlyHint, readOnly, `${name} readOnlyHint`);
      assert.equal(t.annotations.destructiveHint, destructive, `${name} destructiveHint`);
      assert.equal(t.annotations.idempotentHint, false, `${name} idempotentHint`);
      assert.equal(t.annotations.openWorldHint, false, `${name} openWorldHint`);
      assert.equal(t.outputSchema.type, 'object');
    }

    // 4b. OFF by default: status is disabled, MCP hub_computer_* returns 403 / isError & logs blocked_disabled
    const initStatus = await (await fetch(`${ctx.url}/api/computer/status`, { headers: ctx.ownerHeaders })).json();
    assert.equal(initStatus.ok, true);
    assert.equal(initStatus.enabled, false);
    assert.equal(initStatus.pendingCount, 0);

    await assert.rejects(
      () => executeTool(ctx.hub.runtime, 'hub_computer_screenshot', {}, 'claude'),
      (err) => err?.status === 403 && /disabled/i.test(err.message),
    );
    const disabledRpc = await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_computer_windows', arguments: {} },
      { agent: 'claude', id: 2 },
    );
    assert.equal(disabledRpc.status, 200);
    assert.equal(disabledRpc.json.result.isError, true);
    assert.match(disabledRpc.json.result.content[0].text, /Computer Use is disabled/i);

    const disabledAudit = await (await fetch(`${ctx.url}/api/computer/audit`, { headers: ctx.ownerHeaders })).json();
    assert.equal(disabledAudit.ok, true);
    assert.equal(disabledAudit.verified, true);
    assert.equal(disabledAudit.entries.filter((e) => e.event === 'blocked_disabled').length, 2);

    // 4c. Strict 403 guards for teammates, scoped agent tokens, non-owner bearer, and proxied loopback
    for (const badHeaders of [ctx.teammateHeaders, ctx.scopedHeaders, ctx.bearerHeaders]) {
      assert.equal((await fetch(`${ctx.url}/api/computer/status`, { headers: badHeaders })).status, 403);
      assert.equal((await fetch(`${ctx.url}/api/computer/approvals`, { headers: badHeaders })).status, 403);
      assert.equal((await fetch(`${ctx.url}/api/computer/audit`, { headers: badHeaders })).status, 403);
      assert.equal(
        (await fetch(`${ctx.url}/api/computer/toggle`, { method: 'POST', headers: badHeaders, body: JSON.stringify({ enabled: true }) })).status,
        403,
      );
      assert.equal(
        (await fetch(`${ctx.url}/api/computer/approvals/cu_fake`, { method: 'POST', headers: badHeaders, body: JSON.stringify({ decision: 'approve' }) })).status,
        403,
      );
    }
    const proxiedToggle = await fetch(`${ctx.url}/api/computer/toggle`, {
      method: 'POST',
      headers: { ...ctx.ownerHeaders, 'X-Forwarded-For': '198.51.100.7' },
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(proxiedToggle.status, 403);

    // Enable via local owner cookie
    const toggleOnRes = await fetch(`${ctx.url}/api/computer/toggle`, {
      method: 'POST',
      headers: ctx.ownerHeaders,
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(toggleOnRes.status, 200);
    const toggleOn = await toggleOnRes.json();
    assert.equal(toggleOn.ok, true);
    assert.equal(toggleOn.enabled, true);

    // Teammate & scoped agent tokens remain strictly blocked 403 on MCP hub_computer_* even when enabled!
    for (const toolName of ['hub_computer_screenshot', 'hub_computer_windows', 'hub_computer_click', 'hub_computer_type']) {
      await assert.rejects(
        () => executeTool(ctx.hub.runtime, toolName, { x: 10, y: 20, text: 'hi' }, 'alex', null, { actor: 'teammate', boundAgent: 'alex' }),
        (err) => err?.status === 403,
        `teammate must be blocked 403 on ${toolName}`,
      );
      await assert.rejects(
        () => executeTool(ctx.hub.runtime, toolName, { x: 10, y: 20, text: 'hi' }, 'codex', null, { actor: 'api', boundAgent: 'codex' }),
        (err) => err?.status === 403,
        `scoped token must be blocked 403 on ${toolName}`,
      );
    }
    const teammateMcpHttp = await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_computer_screenshot', arguments: {} },
      { headers: ctx.teammateHeaders, agent: 'alex', id: 3 },
    );
    assert.equal(teammateMcpHttp.status, 403);
    const scopedMcpHttp = await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_computer_screenshot', arguments: {} },
      { headers: ctx.scopedHeaders, agent: 'codex', id: 4 },
    );
    assert.equal(scopedMcpHttp.status, 200);
    assert.equal(scopedMcpHttp.json.result.isError, true);
    assert.match(scopedMcpHttp.json.result.content[0].text, /Scoped token/i);

    // 4d. MCP hub_computer_screenshot returns inline MCP image block without leaking _inlineImage or base64 in JSON
    const shotRpc = await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_computer_screenshot', arguments: {} },
      { agent: 'claude', id: 5 },
    );
    assert.equal(shotRpc.status, 200);
    assert.equal(shotRpc.json.result.isError, false);
    const shotSc = shotRpc.json.result.structuredContent;
    assert.equal(shotSc.ok, true);
    assert.equal(shotSc.action, 'screenshot');
    assert.equal(shotSc.mimeType, 'image/png');
    assert.equal(shotSc.width, 1920);
    assert.equal(shotSc.height, 1080);
    assert.equal(shotSc._inlineImage, undefined);
    assert.equal(shotSc.base64, undefined);
    assert.match(shotSc.audit_hash, /^[0-9a-f]{64}$/);
    const imgBlock = shotRpc.json.result.content.find((b) => b.type === 'image');
    assert.ok(imgBlock, 'hub_computer_screenshot must include an inline MCP image block');
    assert.equal(imgBlock.mimeType, 'image/png');
    assert.equal(imgBlock.data, MOCK_PNG_B64);

    // 4e. MCP hub_computer_windows returns visible windows list
    const winRpc = await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_computer_windows', arguments: {} },
      { agent: 'claude', id: 6 },
    );
    assert.equal(winRpc.status, 200);
    assert.equal(winRpc.json.result.isError, false);
    assert.equal(winRpc.json.result.structuredContent.ok, true);
    assert.equal(winRpc.json.result.structuredContent.windows.length, 2);
    assert.equal(winRpc.json.result.structuredContent.windows[0].app, 'chrome');

    // 4f. Approval-gated hub_computer_click -> parks -> surfaced in /api/needs-you -> owner APPROVES -> mock driver executes
    const clickCallPromise = ctx.mcpRpc(
      'tools/call',
      { name: 'hub_computer_click', arguments: { x: 420, y: 310, button: 'double', reason: 'Open deployment modal' } },
      { agent: 'claude', id: 7 },
    );
    const pendingClick = await waitFor(async () => {
      const r = await (await fetch(`${ctx.url}/api/computer/approvals`, { headers: ctx.ownerHeaders })).json();
      return r.approvals.length === 1 ? r.approvals[0] : null;
    });
    assert.equal(pendingClick.action, 'click');
    assert.equal(pendingClick.agent, 'claude');
    assert.equal(pendingClick.status, 'pending');
    assert.equal(mock.calls.click.length, 0, 'driver.click must NOT execute before human approval');

    // Surfaced in GET /api/needs-you with total_count updated
    const needsYou = await (await fetch(`${ctx.url}/api/needs-you`, { headers: ctx.ownerHeaders })).json();
    assert.equal(needsYou.computer_approvals.length, 1);
    assert.equal(needsYou.computer_approvals[0].id, pendingClick.id);
    assert.ok(needsYou.total_count >= 1);

    // Proxied approval decision must fail 403
    const proxiedDecide = await fetch(`${ctx.url}/api/computer/approvals/${encodeURIComponent(pendingClick.id)}`, {
      method: 'POST',
      headers: { ...ctx.ownerHeaders, 'X-Forwarded-For': '198.51.100.8' },
      body: JSON.stringify({ decision: 'approve' }),
    });
    assert.equal(proxiedDecide.status, 403);

    // Local owner approves
    const approveClickRes = await fetch(`${ctx.url}/api/computer/approvals/${encodeURIComponent(pendingClick.id)}`, {
      method: 'POST',
      headers: ctx.ownerHeaders,
      body: JSON.stringify({ decision: 'approve', note: 'Approved click' }),
    });
    assert.equal(approveClickRes.status, 200);
    const approveClickJson = await approveClickRes.json();
    assert.equal(approveClickJson.ok, true);
    assert.equal(approveClickJson.approval.status, 'approved');

    const clickRpc = await clickCallPromise;
    assert.equal(clickRpc.status, 200);
    assert.equal(clickRpc.json.result.isError, false);
    assert.equal(clickRpc.json.result.structuredContent.ok, true);
    assert.equal(clickRpc.json.result.structuredContent.approved, true);
    assert.equal(clickRpc.json.result.structuredContent.x, 420);
    assert.equal(clickRpc.json.result.structuredContent.y, 310);
    assert.equal(clickRpc.json.result.structuredContent.button, 'double');
    assert.match(clickRpc.json.result.structuredContent.audit_hash, /^[0-9a-f]{64}$/);
    assert.equal(mock.calls.click.length, 1);
    assert.deepEqual(mock.calls.click[0], { x: 420, y: 310, button: 'double' });

    // 4g. Approval-gated hub_computer_type with secret -> redacted in approvals & audit -> owner DENIES -> driver NOT called
    const secretVal = 'sk-projSuperSecretApiKey9876543210abcd';
    const denyTypePromise = ctx.mcpRpc(
      'tools/call',
      { name: 'hub_computer_type', arguments: { text: `KEY=${secretVal}`, key: 'Enter', reason: `Paste ${secretVal}` } },
      { agent: 'claude', id: 8 },
    );
    const pendingDenyType = await waitFor(async () => {
      const r = await (await fetch(`${ctx.url}/api/computer/approvals`, { headers: ctx.ownerHeaders })).json();
      return r.approvals.length === 1 ? r.approvals[0] : null;
    });
    assert.ok(!pendingDenyType.summary.includes(secretVal), 'secret plaintext must be redacted in approval summary');
    assert.ok(!JSON.stringify(pendingDenyType.params_redacted).includes(secretVal), 'secret plaintext must be redacted in params_redacted');
    assert.equal(pendingDenyType.params_redacted.redacted, true);

    const denyRes = await fetch(`${ctx.url}/api/computer/approvals/${encodeURIComponent(pendingDenyType.id)}`, {
      method: 'POST',
      headers: ctx.ownerHeaders,
      body: JSON.stringify({ decision: 'deny', note: 'Refused secret typing' }),
    });
    assert.equal(denyRes.status, 200);
    const denyTypeRpc = await denyTypePromise;
    assert.equal(denyTypeRpc.status, 200);
    assert.equal(denyTypeRpc.json.result.isError, false);
    assert.equal(denyTypeRpc.json.result.structuredContent.ok, false);
    assert.equal(denyTypeRpc.json.result.structuredContent.approved, false);
    assert.equal(denyTypeRpc.json.result.structuredContent.status, 'denied');
    assert.ok(!denyTypeRpc.text.includes(secretVal), 'MCP response must NEVER echo secret plaintext');
    assert.equal(mock.calls.type.length, 0, 'denied type must NOT call driver');

    // 4h. Approval-gated hub_computer_type with secret -> owner APPROVES -> driver gets text, response & audit NEVER leak plaintext
    const ghSecret = 'ghp_1234567890abcdefghij1234567890';
    const approveTypePromise = ctx.mcpRpc(
      'tools/call',
      { name: 'hub_computer_type', arguments: { text: ghSecret, key: 'Tab' } },
      { agent: 'claude', id: 9 },
    );
    const pendingApproveType = await waitFor(async () => {
      const r = await (await fetch(`${ctx.url}/api/computer/approvals`, { headers: ctx.ownerHeaders })).json();
      return r.approvals.length === 1 ? r.approvals[0] : null;
    });
    const appTypeRes = await fetch(`${ctx.url}/api/computer/approvals/${encodeURIComponent(pendingApproveType.id)}`, {
      method: 'POST',
      headers: ctx.ownerHeaders,
      body: JSON.stringify({ decision: 'approve' }),
    });
    assert.equal(appTypeRes.status, 200);
    const approveTypeRpc = await approveTypePromise;
    assert.equal(approveTypeRpc.json.result.structuredContent.ok, true);
    assert.equal(approveTypeRpc.json.result.structuredContent.approved, true);
    assert.equal(approveTypeRpc.json.result.structuredContent.typed_length, ghSecret.length);
    assert.equal(approveTypeRpc.json.result.structuredContent.key, 'Tab');
    assert.ok(!approveTypeRpc.text.includes(ghSecret), 'MCP response must NEVER echo secret plaintext on approve');
    assert.equal(mock.calls.type.length, 1);
    assert.deepEqual(mock.calls.type[0], { text: ghSecret, key: 'Tab' });

    // 4i. Global Kill-Switch: immediately cancels ALL pending approvals & logs kill_switch
    const killCall1 = ctx.mcpRpc(
      'tools/call',
      { name: 'hub_computer_click', arguments: { x: 100, y: 100, reason: 'Pending #1' } },
      { agent: 'claude', id: 10 },
    );
    const killCall2 = ctx.mcpRpc(
      'tools/call',
      { name: 'hub_computer_type', arguments: { text: 'pending text', reason: 'Pending #2' } },
      { agent: 'claude', id: 11 },
    );
    await waitFor(async () => {
      const r = await (await fetch(`${ctx.url}/api/computer/approvals`, { headers: ctx.ownerHeaders })).json();
      return r.approvals.length === 2;
    });

    const killRes = await fetch(`${ctx.url}/api/computer/toggle`, {
      method: 'POST',
      headers: ctx.ownerHeaders,
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(killRes.status, 200);
    const killStatus = await killRes.json();
    assert.equal(killStatus.enabled, false);
    assert.equal(killStatus.pendingCount, 0);

    const [killed1, killed2] = await Promise.all([killCall1, killCall2]);
    for (const k of [killed1, killed2]) {
      assert.equal(k.status, 200);
      assert.equal(k.json.result.structuredContent.ok, false);
      assert.equal(k.json.result.structuredContent.approved, false);
      assert.equal(k.json.result.structuredContent.status, 'denied');
      assert.match(k.json.result.structuredContent.reason, /global kill-switch/i);
    }
    assert.equal(mock.calls.click.length, 1, 'kill-switched click must NOT execute');
    assert.equal(mock.calls.type.length, 1, 'kill-switched type must NOT execute');

    // 4j. Verify SHA-256 Audit Chain endpoint, secret redaction, kill_switch record, & tamper failure
    const auditRes = await fetch(`${ctx.url}/api/computer/audit`, { headers: ctx.ownerHeaders });
    assert.equal(auditRes.status, 200);
    const auditJson = await auditRes.json();
    assert.equal(auditJson.ok, true);
    assert.equal(auditJson.verified, true);
    assert.equal(auditJson.count, auditJson.entries.length);
    assert.ok(auditJson.entries.some((e) => e.event === 'kill_switch'), 'audit must record kill_switch event');
    assert.ok(auditJson.entries.some((e) => e.event === 'executed'), 'audit must record executed events');
    assert.ok(auditJson.entries.some((e) => e.event === 'denied'), 'audit must record denied events');
    const serializedAudit = JSON.stringify(auditJson.entries);
    assert.ok(!serializedAudit.includes(secretVal), 'audit log must NEVER contain secretVal');
    assert.ok(!serializedAudit.includes(ghSecret), 'audit log must NEVER contain ghSecret');
    assert.equal(verifyComputerAuditChain(auditJson.entries).ok, true);

    const tamperedEntries = structuredClone(auditJson.entries);
    tamperedEntries[tamperedEntries.length - 1].action = 'tampered';
    assert.equal(verifyComputerAuditChain(tamperedEntries).ok, false);

    // 4k. Persistence check: toggle ON, restart Hub on same dataDir -> enabled stays true & audit chain stays intact
    await fetch(`${ctx.url}/api/computer/toggle`, {
      method: 'POST',
      headers: ctx.ownerHeaders,
      body: JSON.stringify({ enabled: true }),
    });
    await ctx.close({ keepDataDir: true });
    ctx = await startTestHub({
      dataDir,
      computerUseDriver: mock.driver,
    });
    const reloadedStatus = await (await fetch(`${ctx.url}/api/computer/status`, { headers: ctx.ownerHeaders })).json();
    assert.equal(reloadedStatus.enabled, true);
    const reloadedAudit = await (await fetch(`${ctx.url}/api/computer/audit`, { headers: ctx.ownerHeaders })).json();
    assert.equal(reloadedAudit.verified, true);
    assert.ok(reloadedAudit.count >= auditJson.count);
  } finally {
    await ctx.close({ keepDataDir: true });
    removeTempDir(dataDir);
  }
});
