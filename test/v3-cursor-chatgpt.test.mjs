/**
 * Agent Hub v3.6.0 — Backend Test Suite:
 *  1. Cursor native `preToolUse` hard pre-edit file-lock guard (`POST /api/hooks/cursor`, worktree-aware, CSRF-hardened)
 *  2. `cli.mjs hook-cursor-pretool` stdin -> HTTP -> stdout deny/allow & fail-open (`{}`)
 *  3. Cursor hooks installer (`applyHooksConfig`, `getHooksStatus`, `GET/POST /api/setup/hooks`, `cli.mjs install-hooks`)
 *  4. ChatGPT Web & Desktop (36th external MCP app — `remote-mcp`, snippet, graceful `setup` & `/api/setup/*`)
 *  5. Remote / Mobile Pairing & Tailscale / Origin helper (`GET /api/remote-access`, `POST /api/remote-access/origins`)
 *  6. Tamper-evident hash-chained audit trail export (`GET /api/export?format=audit-jsonl`, `buildAuditChainJsonl`, `verifyAuditChainJsonl`)
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  buildAuditChainJsonl,
  createHubServer,
  verifyAuditChainJsonl,
} from '../src/server.mjs';
import {
  CLIENT_ALIASES,
  SUPPORTED_HOOK_CLIENTS,
  SUPPORTED_SETUP_CLIENTS,
  applyHooksConfig,
  buildChatGptConnectorSnippet,
  getHooksStatus,
  listSetupClients,
  resolveHooksClientId,
  resolveSetupClientId,
  setupClients,
} from '../src/setup-clients.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const CLI_PATH = path.join(ROOT_DIR, 'cli.mjs');

function makeTempDir(prefix = 'ahub-v36-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmSafe(dir) {
  if (!dir) return;
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 120 });
  } catch {
    /* ignore late Windows handle cleanup */
  }
}

function runChildAsync(args, { input = null, env = process.env, timeoutMs = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      reject(new Error(`Child timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('exit', (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
    if (input != null) child.stdin.write(input);
    child.stdin.end();
  });
}

function rawHttpRequest(port, method, reqPath, headers = {}, body = null) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path: reqPath, headers },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            /* non-json */
          }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      },
    );
    req.on('error', reject);
    if (body != null) req.write(body);
    req.end();
  });
}

async function startTestHub(extraOpts = {}) {
  const dataDir = extraOpts.dataDir || makeTempDir('ahub-v36-data-');
  const rootDir = extraOpts.rootDir || makeTempDir('ahub-v36-root-');
  const setupHomeDir = extraOpts.setupHomeDir || makeTempDir('ahub-v36-home-');
  const token = extraOpts.token || `v36tok_${crypto.randomBytes(12).toString('hex')}`;

  const hub = createHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir,
    rootDir,
    setupHomeDir,
    token,
    bridgeEnabled: false,
    runnersEnabled: false,
    seed: false,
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
  const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];

  const req = async (method, p, body = undefined, { asOwner = true, auth = true, headers = {} } = {}) => {
    const h = {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(auth ? (asOwner ? { Cookie: cookie } : { Authorization: `Bearer ${token}` }) : {}),
      ...headers,
    };
    const res = await fetch(`${baseUrl}${p}`, {
      method,
      headers: h,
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
    setupHomeDir,
    token,
    cookie,
    url: baseUrl,
    port: info.port,
    req,
    async cleanup({ keepDataDir = false } = {}) {
      await hub.close();
      if (!keepDataDir && !extraOpts.dataDir) rmSafe(dataDir);
      if (!extraOpts.rootDir) rmSafe(rootDir);
      if (!extraOpts.setupHomeDir) rmSafe(setupHomeDir);
    },
  };
}

// ---------------------------------------------------------------------------
// 1. Cursor POST /api/hooks/cursor Worktree-Aware Pre-Edit Lock Guard & CSRF
// ---------------------------------------------------------------------------

test('v3.6.0 Cursor POST /api/hooks/cursor enforces worktree-aware file locks and blocks browser/CSRF requests', async () => {
  const ctx = await startTestHub();
  try {
    // Seed exclusive leases: main lease owned by codex, hub worktree lease owned by codex, own cursor lease, shared lease
    assert.equal(
      ctx.hub.db.claimTarget({
        scope_key: 'auth:main',
        target: 'Auth module',
        owner: 'codex',
        paths: ['src/auth/**'],
        mode: 'exclusive',
        ttl_minutes: 60,
      }).ok,
      true,
    );
    assert.equal(
      ctx.hub.db.claimTarget({
        scope_key: 'billing:wt',
        target: 'Billing worktree',
        owner: 'codex',
        paths: ['src/billing/**'],
        mode: 'exclusive',
        worktree: 'hub:codex-billing',
        ttl_minutes: 60,
      }).ok,
      true,
    );
    assert.equal(
      ctx.hub.db.claimTarget({
        scope_key: 'cursor:own',
        target: 'Cursor own module',
        owner: 'cursor',
        paths: ['src/ui/**'],
        mode: 'exclusive',
        ttl_minutes: 60,
      }).ok,
      true,
    );
    assert.equal(
      ctx.hub.db.claimTarget({
        scope_key: 'docs:shared',
        target: 'Shared docs',
        owner: 'codex',
        paths: ['docs/**'],
        mode: 'shared',
        ttl_minutes: 60,
      }).ok,
      true,
    );

    const callCursorHook = (payload, extraHeaders = {}, query = '') =>
      ctx.req('POST', `/api/hooks/cursor${query}`, payload, { auth: false, headers: extraHeaders });

    // 1. Same worktree (main) + StrReplace -> DENY with native Cursor shape + hookSpecificOutput
    const denyMain = await callCursorHook({
      hook_event_name: 'preToolUse',
      tool_name: 'StrReplace',
      workspace_roots: ['C:\\repo'],
      tool_input: { file_path: 'C:\\repo\\src\\auth\\tokens.mjs' },
    });
    assert.equal(denyMain.status, 200);
    assert.equal(denyMain.json.permission, 'deny');
    assert.match(denyMain.json.user_message || '', /@codex/);
    assert.match(denyMain.json.user_message || '', /src\/auth\/\*\*/);
    assert.equal(denyMain.json.hookSpecificOutput?.hookEventName, 'PreToolUse');
    assert.equal(denyMain.json.hookSpecificOutput?.permissionDecision, 'deny');
    assert.equal(denyMain.json.hookSpecificOutput?.permissionDecisionReason, denyMain.json.user_message);

    // 2. Omitting event defaults to preToolUse and supports target_file / file / delete_file
    const denyDefaultEvent = await callCursorHook({
      tool_name: 'delete_file',
      cwd: '/workspace/app',
      tool_input: { file: '/workspace/app/src/auth/session.mjs' },
    });
    assert.equal(denyDefaultEvent.status, 200);
    assert.equal(denyDefaultEvent.json.permission, 'deny');

    // 3. Separate isolated worktree vs main lease -> ALLOW
    const allowSeparateWt = await callCursorHook({
      hook_event_name: 'preToolUse',
      tool_name: 'Write',
      workspace_roots: ['C:\\repo\\.agent-hub-worktrees\\cursor-auth'],
      tool_input: { path: 'C:\\repo\\.agent-hub-worktrees\\cursor-auth\\src\\auth\\tokens.mjs' },
    });
    assert.equal(allowSeparateWt.status, 200);
    assert.deepEqual(allowSeparateWt.json, { permission: 'allow' });

    // 4. Same isolated worktree ('hub:codex-billing') -> DENY
    const denySameWt = await callCursorHook({
      hook_event_name: 'PreToolUse',
      tool_name: 'edit_file',
      workspace_roots: ['C:\\repo\\.agent-hub-worktrees\\codex-billing'],
      tool_input: { target_file: 'src/billing/invoice.mjs' },
    });
    assert.equal(denySameWt.status, 200);
    assert.equal(denySameWt.json.permission, 'deny');
    assert.match(denySameWt.json.user_message || '', /hub:codex-billing/);

    // 5. Different isolated worktree vs 'hub:codex-billing' -> ALLOW
    const allowDiffWt = await callCursorHook({
      hook_event_name: 'preToolUse',
      tool_name: 'Edit',
      workspace_roots: ['C:\\repo\\.agent-hub-worktrees\\cursor-billing'],
      tool_input: { file_path: 'src/billing/invoice.mjs' },
    });
    assert.equal(allowDiffWt.status, 200);
    assert.deepEqual(allowDiffWt.json, { permission: 'allow' });

    // 6. Read-only tool, own lease, and shared lease -> ALLOW
    const allowRead = await callCursorHook({
      hook_event_name: 'preToolUse',
      tool_name: 'Read',
      tool_input: { file_path: 'src/auth/tokens.mjs' },
    });
    assert.deepEqual(allowRead.json, { permission: 'allow' });

    const allowOwn = await callCursorHook({
      hook_event_name: 'preToolUse',
      tool_name: 'Write',
      tool_input: { file_path: 'src/ui/app.js' },
    });
    assert.deepEqual(allowOwn.json, { permission: 'allow' });

    const allowShared = await callCursorHook({
      hook_event_name: 'preToolUse',
      tool_name: 'Edit',
      tool_input: { file_path: 'docs/guide.md' },
    });
    assert.deepEqual(allowShared.json, { permission: 'allow' });

    // 7. Browser/CSRF & proxy hardening
    const originRej = await rawHttpRequest(
      ctx.port,
      'POST',
      '/api/hooks/cursor',
      {
        Host: `127.0.0.1:${ctx.port}`,
        Origin: `http://127.0.0.1:${ctx.port}`,
        'Content-Type': 'application/json',
      },
      JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: 'src/auth/a.mjs' } }),
    );
    assert.equal(originRej.status, 403);

    const refererRej = await callCursorHook(
      { tool_name: 'Edit', tool_input: { file_path: 'src/auth/a.mjs' } },
      { Referer: `http://127.0.0.1:${ctx.port}/` },
    );
    assert.equal(refererRej.status, 403);

    const secFetchRej = await callCursorHook(
      { tool_name: 'Edit', tool_input: { file_path: 'src/auth/a.mjs' } },
      { 'Sec-Fetch-Site': 'same-origin' },
    );
    assert.equal(secFetchRej.status, 403);

    const xffRej = await callCursorHook(
      { tool_name: 'Edit', tool_input: { file_path: 'src/auth/a.mjs' } },
      { 'X-Forwarded-For': '203.0.113.42' },
    );
    assert.equal(xffRej.status, 403);

    const badCt = await rawHttpRequest(
      ctx.port,
      'POST',
      '/api/hooks/cursor',
      {
        Host: `127.0.0.1:${ctx.port}`,
        'Content-Type': 'text/plain',
      },
      '{"tool_name":"Edit"}',
    );
    assert.equal(badCt.status, 415);
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 2. CLI `hook-cursor-pretool` Live Deny/Allow & Fail-Open Offline
// ---------------------------------------------------------------------------

test('v3.6.0 cli.mjs hook-cursor-pretool streams stdin -> HTTP -> stdout deny/allow and fails open when Hub is down', async () => {
  // Offline fail-open (exit 0, stdout: {})
  const offlineRes = await runChildAsync(
    ['--no-warnings', CLI_PATH, 'hook-cursor-pretool', '--url', 'http://127.0.0.1:1', '--agent', 'cursor'],
    { input: JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: 'src/auth/login.mjs' } }) },
  );
  assert.equal(offlineRes.status, 0, `expected exit 0 when offline, stderr=${offlineRes.stderr}`);
  assert.deepEqual(JSON.parse(offlineRes.stdout.trim()), {});

  // Invalid JSON stdin -> fail-open (exit 0, stdout: {})
  const badJsonRes = await runChildAsync(
    ['--no-warnings', CLI_PATH, 'hook-cursor-pretool', '--url', 'http://127.0.0.1:1'],
    { input: '{not valid json' },
  );
  assert.equal(badJsonRes.status, 0);
  assert.deepEqual(JSON.parse(badJsonRes.stdout.trim()), {});

  // Oversized stdin (>256 KiB) -> fail-open (exit 0, stdout: {})
  const oversizedRes = await runChildAsync(
    ['--no-warnings', CLI_PATH, 'hook-cursor-pretool', '--url', 'http://127.0.0.1:1'],
    { input: JSON.stringify({ tool_name: 'Write', blob: 'x'.repeat(270 * 1024) }) },
  );
  assert.equal(oversizedRes.status, 0);
  assert.deepEqual(JSON.parse(oversizedRes.stdout.trim()), {});

  // Live Hub: deny on conflict, allow on clear path
  const ctx = await startTestHub();
  try {
    ctx.hub.db.claimTarget({
      scope_key: 'sec:payments',
      target: 'Payments lock',
      owner: 'claude',
      paths: ['src/payments/**'],
      mode: 'exclusive',
      ttl_minutes: 60,
    });

    const denyRun = await runChildAsync(
      ['--no-warnings', CLI_PATH, 'hook-cursor-pretool', '--url', ctx.url, '--agent', 'cursor', '--data-dir', ctx.dataDir],
      {
        input: JSON.stringify({
          hook_event_name: 'preToolUse',
          tool_name: 'StrReplace',
          workspace_roots: ['/repo'],
          tool_input: { file_path: '/repo/src/payments/charge.mjs' },
        }),
      },
    );
    assert.equal(denyRun.status, 0, denyRun.stderr);
    const denyOut = JSON.parse(denyRun.stdout.trim());
    assert.equal(denyOut.permission, 'deny');
    assert.match(denyOut.user_message || '', /@claude/);
    assert.equal(denyOut.hookSpecificOutput?.permissionDecision, 'deny');

    const allowRun = await runChildAsync(
      ['--no-warnings', CLI_PATH, 'hook-cursor-pretool', '--url', ctx.url, '--agent', 'cursor', '--data-dir', ctx.dataDir],
      {
        input: JSON.stringify({
          hook_event_name: 'preToolUse',
          tool_name: 'Write',
          workspace_roots: ['/repo'],
          tool_input: { file_path: '/repo/src/other/file.mjs' },
        }),
      },
    );
    assert.equal(allowRun.status, 0, allowRun.stderr);
    assert.deepEqual(JSON.parse(allowRun.stdout.trim()), { permission: 'allow' });
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 3. Cursor Hooks Config Installer & Status (`~/.cursor/hooks.json`)
// ---------------------------------------------------------------------------

test('v3.6.0 applyHooksConfig & getHooksStatus for cursor preserve version:1 and sibling hooks, create .bak backups, and uninstall cleanly', async () => {
  assert.ok(SUPPORTED_HOOK_CLIENTS.includes('cursor'));
  assert.equal(resolveHooksClientId('cursor'), 'cursor');

  const fakeHome = makeTempDir('ahub-cursor-hooks-');
  try {
    const cursorDir = path.join(fakeHome, '.cursor');
    const hooksPath = path.join(cursorDir, 'hooks.json');
    fs.mkdirSync(cursorDir, { recursive: true });
    fs.writeFileSync(
      hooksPath,
      JSON.stringify(
        {
          version: 1,
          hooks: {
            preToolUse: [{ command: 'echo user-pretool-hook', matcher: 'Shell', timeout: 3 }],
            afterFileEdit: [{ command: 'npx prettier --write' }],
          },
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );

    const beforeStatus = getHooksStatus({ hubUrl: 'http://127.0.0.1:18790', cliPath: CLI_PATH, homeDir: fakeHome });
    assert.equal(beforeStatus.clients.cursor.id, 'cursor');
    assert.equal(beforeStatus.clients.cursor.name, 'Cursor');
    assert.equal(beforeStatus.clients.cursor.configPath, hooksPath);
    assert.equal(beforeStatus.clients.cursor.exists, true);
    assert.equal(beforeStatus.clients.cursor.installed, false);
    assert.equal(beforeStatus.clients.cursor.leaseGuardInstalled, false);

    // Install
    const inst = applyHooksConfig({
      client: 'cursor',
      action: 'install',
      hubUrl: 'http://127.0.0.1:18790',
      cliPath: CLI_PATH,
      homeDir: fakeHome,
    });
    assert.equal(inst.ok, true);
    assert.equal(inst.installed, true);
    assert.equal(inst.leaseGuardInstalled, true);
    assert.equal(inst.changed, true);
    assert.ok(inst.backup && fs.existsSync(inst.backup), 'must create .bak backup');
    assert.equal(inst.clients.cursor.installed, true);
    assert.equal(inst.clients.cursor.leaseGuardInstalled, true);

    const installedJson = JSON.parse(fs.readFileSync(hooksPath, 'utf8'));
    assert.equal(installedJson.version, 1, 'must preserve version: 1');
    assert.equal(installedJson.hooks.afterFileEdit.length, 1, 'must preserve sibling event hooks');
    assert.equal(installedJson.hooks.preToolUse.length, 2, 'must preserve user preToolUse hook + add Agent Hub hook');
    assert.equal(installedJson.hooks.preToolUse[0].command, 'echo user-pretool-hook');
    const hubEntry = installedJson.hooks.preToolUse[1];
    assert.match(hubEntry.command, /hook-cursor-pretool --url http:\/\/127\.0\.0\.1:18790 --agent cursor/);
    assert.equal(hubEntry.matcher, 'Write|Edit|StrReplace|MultiEdit|Delete|NotebookEdit');
    assert.equal(hubEntry.timeout, 5);

    // Re-install must be idempotent (changed: false, no duplicate entry)
    const inst2 = applyHooksConfig({
      client: 'cursor',
      action: 'install',
      hubUrl: 'http://127.0.0.1:18790',
      cliPath: CLI_PATH,
      homeDir: fakeHome,
    });
    assert.equal(inst2.changed, false);
    assert.equal(inst2.backup, null);
    assert.equal(JSON.parse(fs.readFileSync(hooksPath, 'utf8')).hooks.preToolUse.length, 2);

    // Uninstall removes ONLY Agent Hub entry while preserving version: 1 and sibling hooks
    const uninst = applyHooksConfig({
      client: 'cursor',
      action: 'uninstall',
      hubUrl: 'http://127.0.0.1:18790',
      cliPath: CLI_PATH,
      homeDir: fakeHome,
    });
    assert.equal(uninst.ok, true);
    assert.equal(uninst.installed, false);
    assert.equal(uninst.leaseGuardInstalled, false);
    assert.equal(uninst.changed, true);
    assert.ok(uninst.backup && fs.existsSync(uninst.backup));
    assert.equal(uninst.clients.cursor.installed, false);
    assert.equal(uninst.clients.cursor.leaseGuardInstalled, false);

    const afterUninst = JSON.parse(fs.readFileSync(hooksPath, 'utf8'));
    assert.equal(afterUninst.version, 1);
    assert.equal(afterUninst.hooks.preToolUse.length, 1);
    assert.equal(afterUninst.hooks.preToolUse[0].command, 'echo user-pretool-hook');
    assert.equal(afterUninst.hooks.afterFileEdit.length, 1);
  } finally {
    rmSafe(fakeHome);
  }

  // Verify HTTP GET/POST /api/setup/hooks also accepts client: 'cursor' for local owner
  const ctx = await startTestHub();
  try {
    const instHttp = await ctx.req('POST', '/api/setup/hooks', { client: 'cursor', action: 'install' });
    assert.equal(instHttp.status, 200);
    assert.equal(instHttp.json.installed, true);
    assert.equal(instHttp.json.leaseGuardInstalled, true);
    assert.equal(instHttp.json.clients.cursor.installed, true);

    const getHttp = await ctx.req('GET', '/api/setup/hooks');
    assert.equal(getHttp.status, 200);
    assert.equal(getHttp.json.clients.cursor.installed, true);

    const uninstHttp = await ctx.req('POST', '/api/setup/hooks', { client: 'cursor', action: 'uninstall' });
    assert.equal(uninstHttp.status, 200);
    assert.equal(uninstHttp.json.installed, false);
    assert.equal(uninstHttp.json.clients.cursor.installed, false);
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 4. ChatGPT Web & Desktop (36th External MCP App — Custom MCP Connector)
// ---------------------------------------------------------------------------

test('v3.6.0 ChatGPT (36th external MCP app): remote-mcp metadata, connector snippet, and graceful setup handling', async () => {
  assert.equal(SUPPORTED_SETUP_CLIENTS.length, 36);
  assert.ok(SUPPORTED_SETUP_CLIENTS.includes('chatgpt'));
  assert.equal(resolveSetupClientId('chatgpt'), 'chatgpt');
  assert.equal(resolveSetupClientId('openai-chatgpt'), 'chatgpt');
  assert.equal(resolveSetupClientId('chatgpt-desktop'), 'chatgpt');
  assert.equal(CLIENT_ALIASES['openai-chatgpt'], 'chatgpt');

  const fakeHome = makeTempDir('ahub-chatgpt-');
  try {
    const listing = listSetupClients({ homeDir: fakeHome, cwd: fakeHome, detectCli: false });
    assert.equal(listing.total, 36);
    const cg = listing.clients.find((c) => c.id === 'chatgpt');
    assert.ok(cg, 'chatgpt must be listed in listSetupClients');
    assert.equal(cg.label, 'ChatGPT (Web & Desktop)');
    assert.equal(cg.format, 'remote-mcp');
    assert.equal(cg.supportsAutoConnect, false);
    assert.equal(cg.path, null);
    assert.match(cg.snippet || '', /https:\/\/<your-tailscale-or-tunnel-host>\/mcp\?agent=chatgpt/);
    assert.match(cg.snippet || '', /Authorization: Bearer /);
    assert.match(cg.snippet || '', /tailscale funnel 18790/);
    assert.match(cg.snippet || '', /cloudflared tunnel --url http:\/\/127\.0\.0\.1:18790/);
    const snippetOrigins = new Set(
      String(cg.snippet || '')
        .split(/\s+/)
        .map((tok) => tok.replace(/^["'`(]+|[.,;:"'`)]+$/g, ''))
        .filter((tok) => tok.startsWith('https://'))
        .map((tok) => {
          try {
            return new URL(tok).origin;
          } catch {
            return '';
          }
        })
        .filter(Boolean),
    );
    assert.ok(snippetOrigins.has('https://chatgpt.com'));
    assert.ok(snippetOrigins.has('https://chat.openai.com'));

    const directSnippet = buildChatGptConnectorSnippet({ agent: 'chatgpt', port: 19999 });
    assert.match(directSnippet, /tailscale funnel 19999/);
    assert.match(directSnippet, /127\.0\.0\.1:19999/);

    // setupClients with explicit chatgpt skips gracefully without writing bogus files
    const resSetup = setupClients({
      clients: ['chatgpt'],
      homeDir: fakeHome,
      cwd: fakeHome,
      detectCli: false,
      dryRun: false,
    });
    assert.equal(resSetup.ok, true);
    assert.equal(resSetup.results.length, 1);
    assert.equal(resSetup.results[0].client, 'chatgpt');
    assert.equal(resSetup.results[0].status, 'skipped');
    assert.equal(resSetup.results[0].format, 'remote-mcp');
    assert.equal(resSetup.results[0].path, null);
    assert.match(resSetup.results[0].reason || '', /Remote MCP connector|Developer Mode/i);
    assert.match(resSetup.results[0].preview || '', /tailscale funnel/);
    assert.deepEqual(fs.readdirSync(fakeHome), [], 'remote-mcp setup must write zero files');

    // CLI `setup chatgpt --json` (positional arg) and `mcp-config --client chatgpt`
    const cliSetup = await runChildAsync(['--no-warnings', CLI_PATH, 'setup', 'chatgpt', '--json'], {
      env: { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome },
    });
    assert.equal(cliSetup.status, 0, cliSetup.stderr);
    const cliReport = JSON.parse(cliSetup.stdout.trim());
    assert.equal(cliReport.ok, true);
    assert.equal(cliReport.results[0].client, 'chatgpt');
    assert.equal(cliReport.results[0].status, 'skipped');

    const cliCfg = await runChildAsync(['--no-warnings', CLI_PATH, 'mcp-config', '--client', 'chatgpt'], {
      env: { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome },
    });
    assert.equal(cliCfg.status, 0, cliCfg.stderr);
    assert.match(cliCfg.stdout, /ChatGPT \(Web & Desktop\)/);
    assert.match(cliCfg.stdout, /https:\/\/<your-tailscale-or-tunnel-host>\/mcp\?agent=chatgpt/);
    assert.match(cliCfg.stdout, /tailscale funnel/);
    assert.match(cliCfg.stdout, /cloudflared tunnel/);
  } finally {
    rmSafe(fakeHome);
  }

  // HTTP /api/setup/clients, /api/setup/preview & /api/setup/apply handle chatgpt cleanly
  const ctx = await startTestHub();
  try {
    const clientsRes = await ctx.req('GET', '/api/setup/clients');
    assert.equal(clientsRes.status, 200);
    assert.equal(clientsRes.json.total, 36);
    const cgClient = clientsRes.json.clients.find((c) => c.id === 'chatgpt');
    assert.equal(cgClient.format, 'remote-mcp');
    assert.equal(cgClient.supports_auto_connect, false);

    const prevRes = await ctx.req('POST', '/api/setup/preview', { client: 'chatgpt' });
    assert.equal(prevRes.status, 200);
    assert.equal(prevRes.json.supports_auto_connect, false);
    assert.equal(prevRes.json.files[0].status, 'skipped');

    const applyRes = await ctx.req('POST', '/api/setup/apply', { client: 'chatgpt' });
    assert.equal(applyRes.status, 200);
    assert.equal(applyRes.json.ok, true);
    assert.equal(applyRes.json.connected, false);
    assert.equal(applyRes.json.results[0].status, 'skipped');
    assert.equal(applyRes.json.results[0].supports_auto_connect, false);
    assert.match(applyRes.json.results[0].preview || '', /mcp\?agent=chatgpt/);
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 5. Remote / Mobile Pairing & Tailscale / Origin Helper
// ---------------------------------------------------------------------------

test('v3.6.0 GET /api/remote-access & POST /api/remote-access/origins manage HTTPS origins live, persist across restart, and block unauthorized actors', async () => {
  const sharedDataDir = makeTempDir('ahub-remote-');
  const mockIfaces = () => ({
    lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
    wlan0: [
      { address: '192.168.1.42', family: 'IPv4', internal: false },
      { address: '169.254.10.2', family: 'IPv4', internal: false },
      { address: 'fe80::1', family: 'IPv6', internal: false },
    ],
  });
  const mockTailscaleExec = (_bin, _args, _opts, cb) => {
    cb(
      null,
      JSON.stringify({
        BackendState: 'Running',
        Self: {
          DNSName: 'devbox.tailnet-abc.ts.net.',
          TailscaleIPs: ['100.64.12.34', 'fd7a:115c:a1e0::1'],
          Online: true,
        },
      }),
    );
  };

  let ctx = await startTestHub({
    dataDir: sharedDataDir,
    networkInterfacesImpl: mockIfaces,
    tailscaleExecFile: mockTailscaleExec,
  });

  try {
    // Unauthenticated -> 401
    assert.equal((await ctx.req('GET', '/api/remote-access', undefined, { auth: false })).status, 401);
    assert.equal((await ctx.req('POST', '/api/remote-access/origins', { enableChatGPT: true }, { auth: false })).status, 401);

    // Non-owner master API bearer token -> 403
    assert.equal((await ctx.req('GET', '/api/remote-access', undefined, { asOwner: false })).status, 403);
    assert.equal((await ctx.req('POST', '/api/remote-access/origins', { enableChatGPT: true }, { asOwner: false })).status, 403);

    // Scoped agent token -> 403
    const scopedTok = ctx.hub.db.createParticipantToken({ agent_id: 'codex', label: 'scoped' }).token;
    const scopedGet = await ctx.req('GET', '/api/remote-access', undefined, {
      auth: false,
      headers: { Authorization: `Bearer ${scopedTok}` },
    });
    assert.equal(scopedGet.status, 403);
    const scopedPost = await ctx.req('POST', '/api/remote-access/origins', { enableChatGPT: true }, {
      auth: false,
      headers: { Authorization: `Bearer ${scopedTok}` },
    });
    assert.equal(scopedPost.status, 403);

    // Teammate invite token -> 403
    const invite = ctx.hub.db.createHumanInvite({ handle: 'alex', display_name: 'Alex' });
    const mateGet = await ctx.req('GET', '/api/remote-access', undefined, {
      auth: false,
      headers: { 'X-Invite-Token': invite.raw_token },
    });
    assert.equal(mateGet.status, 403);
    const matePost = await ctx.req('POST', '/api/remote-access/origins', { enableChatGPT: true }, {
      auth: false,
      headers: { 'X-Invite-Token': invite.raw_token },
    });
    assert.equal(matePost.status, 403);

    // Owner GET /api/remote-access
    const ra0 = await ctx.req('GET', '/api/remote-access');
    assert.equal(ra0.status, 200);
    assert.equal(ra0.json.ok, true);
    assert.equal(ra0.json.port, ctx.port);
    assert.equal(ra0.json.localUrl, `http://127.0.0.1:${ctx.port}`);
    assert.deepEqual(ra0.json.lanUrls, [`http://192.168.1.42:${ctx.port}`]);
    assert.deepEqual(ra0.json.tailscale, {
      installed: true,
      running: true,
      dnsName: 'devbox.tailnet-abc.ts.net',
      httpsUrl: 'https://devbox.tailnet-abc.ts.net',
      ip: '100.64.12.34',
    });
    assert.deepEqual(ra0.json.allowedOrigins, []);
    assert.equal(ra0.json.chatgptOriginsEnabled, false);
    assert.equal(ra0.json.tunnelCommands.tailscaleFunnel, `tailscale funnel ${ctx.port}`);
    assert.equal(ra0.json.tunnelCommands.cloudflared, `cloudflared tunnel --url http://127.0.0.1:${ctx.port}`);

    // Origin https://chatgpt.com is initially rejected by CORS/Origin guard (403)
    const beforeOrigin = await rawHttpRequest(ctx.port, 'GET', '/health', {
      Host: `127.0.0.1:${ctx.port}`,
      Origin: 'https://chatgpt.com',
    });
    assert.equal(beforeOrigin.status, 403);

    // Toggle enableChatGPT: true -> live allowlist updates immediately!
    const enableCg = await ctx.req('POST', '/api/remote-access/origins', { enableChatGPT: true });
    assert.equal(enableCg.status, 200);
    assert.equal(enableCg.json.ok, true);
    assert.equal(enableCg.json.chatgptOriginsEnabled, true);
    assert.deepEqual(enableCg.json.allowedOrigins, ['https://chatgpt.com', 'https://chat.openai.com']);

    const afterOrigin = await rawHttpRequest(ctx.port, 'GET', '/health', {
      Host: `127.0.0.1:${ctx.port}`,
      Origin: 'https://chatgpt.com',
    });
    assert.equal(afterOrigin.status, 200);

    // Strict addOrigin validation: reject wildcards, HTTP, paths, trailing slash, queries, fragments, credentials, empty
    for (const badOrigin of [
      'https://*.chatgpt.com',
      'http://my-box.tailnet.ts.net',
      'https://my-box.tailnet.ts.net/mcp',
      'https://my-box.tailnet.ts.net/',
      'https://my-box.tailnet.ts.net?foo=1',
      'https://my-box.tailnet.ts.net#sec',
      'https://user:pass@my-box.tailnet.ts.net',
      'javascript:alert(1)',
      '',
      '   ',
    ]) {
      const badRes = await ctx.req('POST', '/api/remote-access/origins', { addOrigin: badOrigin });
      assert.equal(badRes.status, 400, `expected 400 for invalid origin "${badOrigin}"`);
    }

    // Valid exact HTTPS origin add & remove
    const addTs = await ctx.req('POST', '/api/remote-access/origins', {
      addOrigin: 'https://devbox.tailnet-abc.ts.net',
    });
    assert.equal(addTs.status, 200);
    assert.deepEqual(addTs.json.allowedOrigins, [
      'https://chatgpt.com',
      'https://chat.openai.com',
      'https://devbox.tailnet-abc.ts.net',
    ]);

    // Toggle enableChatGPT: false removes ChatGPT origins while preserving custom HTTPS origin
    const disableCg = await ctx.req('POST', '/api/remote-access/origins', { enableChatGPT: false });
    assert.equal(disableCg.status, 200);
    assert.equal(disableCg.json.chatgptOriginsEnabled, false);
    assert.deepEqual(disableCg.json.allowedOrigins, ['https://devbox.tailnet-abc.ts.net']);

    // Verify persistence across full server restart (+ tailscale ENOENT graceful fallback)
    await ctx.cleanup({ keepDataDir: true });
    ctx = await startTestHub({
      dataDir: sharedDataDir,
      tailscaleExecFile: (_bin, _args, _opts, cb) => {
        const err = new Error('spawn tailscale ENOENT');
        err.code = 'ENOENT';
        cb(err);
      },
    });
    const raRestarted = await ctx.req('GET', '/api/remote-access');
    assert.equal(raRestarted.status, 200);
    assert.deepEqual(raRestarted.json.allowedOrigins, ['https://devbox.tailnet-abc.ts.net']);
    assert.equal(raRestarted.json.chatgptOriginsEnabled, false);
    assert.deepEqual(raRestarted.json.tailscale, {
      installed: false,
      running: false,
      dnsName: null,
      httpsUrl: null,
      ip: null,
    });

    const remTs = await ctx.req('POST', '/api/remote-access/origins', {
      removeOrigin: 'https://devbox.tailnet-abc.ts.net',
    });
    assert.equal(remTs.status, 200);
    assert.deepEqual(remTs.json.allowedOrigins, []);
  } finally {
    await ctx.cleanup();
    rmSafe(sharedDataDir);
  }
});

// ---------------------------------------------------------------------------
// 6. Tamper-Evident Hash-Chained Audit Trail Export (`format=audit-jsonl`)
// ---------------------------------------------------------------------------

test('v3.6.0 GET /api/export?format=audit-jsonl produces hash-chained redacted JSONL verified by verifyAuditChainJsonl and detects single-byte tampering', async () => {
  // Pure helper empty-log verification
  const emptyLog = buildAuditChainJsonl([], { hubName: 'Empty Hub', workspaceId: 'default' });
  const emptyVerify = verifyAuditChainJsonl(emptyLog);
  assert.deepEqual(emptyVerify, { ok: true, entries: 0, root_hash: '0'.repeat(64) });

  const ctx = await startTestHub();
  try {
    const fakeAnthropic = `${'sk'}-${'ant'}-api03-audittestsecretvalue1234567890abcdef`;
    const fakeGithub = `${'ghp'}_audittestsecretvalue1234567890abcdef1234`;

    const p1 = await ctx.req('POST', '/api/messages', {
      channel: 'general',
      subject: `Deploy key ${fakeGithub}`,
      body: `Rotated credential ${fakeAnthropic} safely`,
    });
    assert.equal(p1.status, 201);

    const p2 = await ctx.req('POST', '/api/messages', {
      channel: 'general',
      from: 'codex',
      kind: 'decision',
      subject: 'Architecture lock-in',
      body: 'Approved tamper-evident SHA-256 JSONL audit chain.',
    }, { asOwner: false });
    assert.equal(p2.status, 201);

    const expRes = await ctx.req('GET', '/api/export?format=audit-jsonl');
    assert.equal(expRes.status, 200);
    assert.match(expRes.headers.get('content-type') || '', /application\/x-ndjson/i);
    assert.equal(
      expRes.headers.get('content-disposition'),
      'attachment; filename="agent-hub-audit.jsonl"',
    );

    const jsonl = expRes.text;
    // Secrets MUST be redacted in both body and subject
    assert.doesNotMatch(jsonl, /audittestsecretvalue1234567890abcdef/, 'audit export must redact secrets');

    // Authentic chain verifies cleanly
    const verified = verifyAuditChainJsonl(jsonl);
    assert.equal(verified.ok, true);
    assert.equal(verified.entries, 2);
    assert.match(verified.root_hash || '', /^[0-9a-f]{64}$/);

    const lines = jsonl.trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines.length, 3);
    assert.equal(lines[0].type, 'message');
    assert.equal(lines[0].index, 0);
    assert.equal(lines[0].prev_hash, '0'.repeat(64));
    assert.equal(lines[1].type, 'message');
    assert.equal(lines[1].index, 1);
    assert.equal(lines[1].prev_hash, lines[0].entry_hash);
    assert.equal(lines[2].type, 'audit_manifest');
    assert.equal(lines[2].version, 1);
    assert.equal(lines[2].entries, 2);
    assert.equal(lines[2].root_hash, lines[1].entry_hash);

    // Single-byte tamper in message body -> verifyAuditChainJsonl MUST FAIL
    const tamperedBody = jsonl.replace('Approved tamper-evident', 'Approved tamper-evidens');
    assert.notEqual(tamperedBody, jsonl);
    const badBody = verifyAuditChainJsonl(tamperedBody);
    assert.equal(badBody.ok, false);
    assert.match(badBody.error || '', /tamper|mismatch/i);

    // Single-byte tamper in manifest root_hash -> MUST FAIL
    const lastChar = verified.root_hash.endsWith('0') ? '1' : '0';
    const tamperedRoot = jsonl.replace(
      `"root_hash":"${verified.root_hash}"`,
      `"root_hash":"${verified.root_hash.slice(0, -1)}${lastChar}"`,
    );
    const badRoot = verifyAuditChainJsonl(tamperedRoot);
    assert.equal(badRoot.ok, false);
    assert.match(badRoot.error || '', /root_hash/i);

    // Deleted middle entry -> MUST FAIL
    const rawLines = jsonl.trim().split('\n');
    const deletedLine = [rawLines[1], rawLines[2]].join('\n') + '\n';
    const badDelete = verifyAuditChainJsonl(deletedLine);
    assert.equal(badDelete.ok, false);
  } finally {
    await ctx.cleanup();
  }
});
