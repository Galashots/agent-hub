import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  SUPPORTED_SETUP_CLIENTS,
  initRulesFile,
  installGitGuard,
  removeTomlSection,
  setupClients,
  upsertTomlSection,
} from '../cli.mjs';
import { VERSION, loadConfig, resolveDefaultDataDir } from '../src/config.mjs';
import { leasePatternsOverlap, normalizeLeasePath, pathMatchesLeasePattern } from '../src/db.mjs';
import {
  LATEST_MCP_VERSION,
  MCP_APP_MIME_TYPE,
  MCP_APP_RESOURCE_URI,
  SUPPORTED_MCP_VERSIONS,
} from '../src/mcp-core.mjs';
import { renderSwarmGraph } from '../src/public/assets/graph.js';
import { renderAttentionStrip, renderMcpInspector } from '../src/public/assets/inspector.js';
import { createKeyRegistry, formatKeyCombo, parseKeyCombo } from '../src/public/assets/keys.js';
import { parseDiffLines } from '../src/public/assets/kitchen.js';
import { isSoundEnabled, playCue, setSoundEnabled } from '../src/public/assets/sound.js';
import {
  PLAYBOOK_TEMPLATES,
  buildConnectSnippet,
  renderPlaybookCards,
  renderScopesKanban,
} from '../src/public/assets/views.js';
import { createHubServer } from '../src/server.mjs';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const CLI_PATH = path.join(ROOT_DIR, 'cli.mjs');
const STDIO_PATH = path.join(ROOT_DIR, 'mcp-stdio.mjs');

async function startTestHub(extra = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ahub-v2-'));
  const token = 'ahub_v2_test_token_0123456789abcdef0123456789ab';
  const hub = createHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir,
    token,
    seed: true,
    bridgeEnabled: false,
    runnersEnabled: false,
    ...extra,
  });
  const { url } = await hub.listen();
  const bearer = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const loginRes = await fetch(`${url}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  assert.equal(loginRes.status, 200);
  const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];
  const owner = { Cookie: cookie, 'Content-Type': 'application/json' };

  async function mcpRpc(method, params = {}, opts = {}) {
    const reqHeaders = {
      ...(opts.headers || bearer),
      ...(opts.sid ? { 'Mcp-Session-Id': opts.sid } : {}),
      ...(opts.protocolVersion ? { 'MCP-Protocol-Version': opts.protocolVersion } : {}),
    };
    const qs = opts.agent ? `?agent=${encodeURIComponent(opts.agent)}` : '';
    const res = await fetch(`${url}/mcp${qs}`, {
      method: 'POST',
      headers: reqHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', id: opts.id ?? 1, method, params }),
    });
    const json = await res.json().catch(() => null);
    return { status: res.status, headers: res.headers, json };
  }

  return {
    hub,
    url,
    dataDir,
    token,
    bearer,
    owner,
    mcpRpc,
    async cleanup() {
      await hub.close();
      fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
    },
  };
}

// ---------------------------------------------------------------------------
// 1. MCP 2026-07-28, Annotations/OutputSchema, Templates, Subscribe, Complete & SEP-1865 Apps
// ---------------------------------------------------------------------------

test('v2 MCP 2026-07-28: server/discover, -32022 version errors, stateless /mcp, 24 annotated tools, templates, subscribe, complete, MCP App & hub_session_start', async () => {
  const ctx = await startTestHub();
  try {
    // 1a. Stateless server/discover (2026-07-28) without Mcp-Session-Id
    const disc = await ctx.mcpRpc('server/discover', { clientInfo: { name: 'v2-verifier' } }, { agent: 'claude' });
    assert.equal(disc.status, 200);
    assert.equal(disc.headers.get('mcp-session-id'), null, 'stateless server/discover must not force a session id');
    assert.equal(disc.headers.get('mcp-protocol-version'), LATEST_MCP_VERSION);
    assert.equal(disc.json.result.resultType, 'complete');
    assert.deepEqual(disc.json.result.supportedVersions, SUPPORTED_MCP_VERSIONS);
    assert.equal(disc.json.result.capabilities.resources.subscribe, true);
    assert.ok(disc.json.result.capabilities.completions);
    assert.deepEqual(
      disc.json.result.capabilities.extensions['io.modelcontextprotocol/ui'].mimeTypes,
      [MCP_APP_MIME_TYPE],
    );
    assert.equal(disc.json.result.serverInfo.version, VERSION);

    // 1b. Invalid MCP-Protocol-Version header -> HTTP 400 + JSON-RPC -32022 UnsupportedProtocolVersionError
    const badHdr = await ctx.mcpRpc('tools/list', {}, { protocolVersion: '1999-01-01', id: 77 });
    assert.equal(badHdr.status, 400);
    assert.equal(badHdr.json.id, 77);
    assert.equal(badHdr.json.error.code, -32022);
    assert.match(badHdr.json.error.message, /UnsupportedProtocolVersionError/);
    assert.equal(badHdr.json.error.data.requested, '1999-01-01');
    assert.deepEqual(badHdr.json.error.data.supported, SUPPORTED_MCP_VERSIONS);

    // Invalid protocolVersion inside initialize params -> JSON-RPC -32022
    const badInit = await ctx.mcpRpc('initialize', { protocolVersion: '2020-01-01' }, { id: 78 });
    assert.equal(badInit.json.error.code, -32022);
    assert.match(badInit.json.error.message, /UnsupportedProtocolVersionError/);

    // Invalid protocolVersion inside _meta -> JSON-RPC -32022
    const badMeta = await ctx.mcpRpc(
      'ping',
      { _meta: { 'io.modelcontextprotocol/protocolVersion': '2019-12-31' } },
      { id: 79 },
    );
    assert.equal(badMeta.json.error.code, -32022);

    // 1c. Stateless /mcp call with MCP-Protocol-Version: 2026-07-28 and NO Mcp-Session-Id
    const statelessTools = await ctx.mcpRpc('tools/list', {}, { protocolVersion: '2026-07-28', id: 2 });
    assert.equal(statelessTools.status, 200);
    assert.equal(statelessTools.headers.get('mcp-session-id'), null, 'stateless 2026-07-28 must not require or issue Mcp-Session-Id');
    assert.equal(statelessTools.headers.get('mcp-protocol-version'), '2026-07-28');

    // 1d. All 24 tools have title + annotations + outputSchema
    const tools = statelessTools.json.result.tools;
    assert.equal(tools.length, 24, `expected exactly 24 MCP tools, got ${tools.length}`);
    for (const tool of tools) {
      assert.equal(typeof tool.title, 'string', `${tool.name} missing title`);
      assert.ok(tool.title.trim().length > 0, `${tool.name} title empty`);
      assert.ok(tool.annotations && typeof tool.annotations === 'object', `${tool.name} missing annotations`);
      assert.equal(typeof tool.annotations.readOnlyHint, 'boolean', `${tool.name} readOnlyHint`);
      assert.equal(typeof tool.annotations.destructiveHint, 'boolean', `${tool.name} destructiveHint`);
      assert.equal(typeof tool.annotations.idempotentHint, 'boolean', `${tool.name} idempotentHint`);
      assert.equal(tool.annotations.openWorldHint, false, `${tool.name} openWorldHint must be false`);
      assert.ok(tool.outputSchema && tool.outputSchema.type === 'object', `${tool.name} missing object outputSchema`);
      assert.ok(tool.outputSchema.properties && Object.keys(tool.outputSchema.properties).length > 0, `${tool.name} outputSchema.properties`);
    }
    const byName = new Map(tools.map((t) => [t.name, t]));
    assert.equal(byName.get('hub_overview')._meta?.ui?.resourceUri, MCP_APP_RESOURCE_URI);
    assert.equal(byName.get('hub_session_start')._meta?.ui?.resourceUri, MCP_APP_RESOURCE_URI);

    // 1e. SEP-1865 MCP App ui://agent-hub/live-room resource listing & read with strict empty CSP domains
    const resList = await ctx.mcpRpc('resources/list', {}, { protocolVersion: '2026-07-28' });
    const appEntry = resList.json.result.resources.find((r) => r.uri === MCP_APP_RESOURCE_URI);
    assert.ok(appEntry, 'ui://agent-hub/live-room must be listed in resources/list');
    assert.equal(appEntry.mimeType, MCP_APP_MIME_TYPE);
    assert.deepEqual(appEntry._meta?.ui?.csp, {
      connectDomains: [],
      resourceDomains: [],
      frameDomains: [],
      baseUriDomains: [],
    });

    const appRead = await ctx.mcpRpc(
      'resources/read',
      { uri: MCP_APP_RESOURCE_URI },
      { protocolVersion: '2026-07-28' },
    );
    assert.equal(appRead.status, 200);
    const appContent = appRead.json.result.contents[0];
    assert.equal(appContent.uri, MCP_APP_RESOURCE_URI);
    assert.equal(appContent.mimeType, MCP_APP_MIME_TYPE);
    assert.deepEqual(appContent._meta?.ui?.csp, {
      connectDomains: [],
      resourceDomains: [],
      frameDomains: [],
      baseUriDomains: [],
    });
    assert.match(appContent.text, /<!doctype html>/i);
    assert.match(appContent.text, /ui\/initialize/);
    assert.match(appContent.text, /ui\/notifications\/tool-result/);

    // 1f. Seed messages, thread, finding, memory, and test resources/templates/list + resources/read templates
    const postRoot = await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_post', arguments: { channel: 'work', from: 'claude', body: 'Template check @codex' } },
      { protocolVersion: '2026-07-28', agent: 'claude' },
    );
    assert.equal(postRoot.json.result.isError, false);
    const rootSeq = postRoot.json.result.structuredContent.message.seq;

    await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_post', arguments: { channel: 'work', from: 'codex', reply_to: rootSeq, body: 'Thread reply ok' } },
      { protocolVersion: '2026-07-28', agent: 'codex' },
    );
    await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_finding_log', arguments: { project: 'alpha-proj', kind: 'decision', title: 'Use WAL mode', owner: 'claude' } },
      { protocolVersion: '2026-07-28', agent: 'claude' },
    );
    await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_memory_save', arguments: { agent: 'codex', scope: 'private', content: 'Prefer zero-dep tests' } },
      { protocolVersion: '2026-07-28', agent: 'codex' },
    );

    const tplList = await ctx.mcpRpc('resources/templates/list', {}, { protocolVersion: '2026-07-28' });
    const templateUris = tplList.json.result.resourceTemplates.map((t) => t.uriTemplate);
    assert.deepEqual(templateUris, [
      'hub://channels/{channel}/messages',
      'hub://threads/{seq}',
      'hub://agents/{agent}',
      'hub://projects/{project}/findings',
    ]);

    const chRead = await ctx.mcpRpc('resources/read', { uri: 'hub://channels/work/messages' }, { protocolVersion: '2026-07-28' });
    const chPayload = JSON.parse(chRead.json.result.contents[0].text);
    assert.equal(chPayload.channel, 'work');
    assert.ok(chPayload.messages.some((m) => m.seq === rootSeq));

    const threadRead = await ctx.mcpRpc('resources/read', { uri: `hub://threads/${rootSeq}` }, { protocolVersion: '2026-07-28' });
    const threadPayload = JSON.parse(threadRead.json.result.contents[0].text);
    assert.equal(threadPayload.root.seq, rootSeq);
    assert.equal(threadPayload.replies.length, 1);

    const agentRead = await ctx.mcpRpc('resources/read', { uri: 'hub://agents/claude' }, { protocolVersion: '2026-07-28' });
    const agentPayload = JSON.parse(agentRead.json.result.contents[0].text);
    assert.equal(agentPayload.agent.id, 'claude');

    const projRead = await ctx.mcpRpc('resources/read', { uri: 'hub://projects/alpha-proj/findings' }, { protocolVersion: '2026-07-28' });
    const projPayload = JSON.parse(projRead.json.result.contents[0].text);
    assert.equal(projPayload.project, 'alpha-proj');
    assert.equal(projPayload.count, 1);
    assert.equal(projPayload.findings[0].title, 'Use WAL mode');

    // 1g. completion/complete for channels, agents, projects, seq
    const compCh = await ctx.mcpRpc(
      'completion/complete',
      { ref: { type: 'ref/resource', uri: 'hub://channels/{channel}/messages' }, argument: { name: 'channel', value: 'wo' } },
      { protocolVersion: '2026-07-28' },
    );
    assert.ok(compCh.json.result.completion.values.includes('work'));
    assert.equal(compCh.json.result.completion.hasMore, false);

    const compAgent = await ctx.mcpRpc(
      'completion/complete',
      { ref: { type: 'ref/prompt', name: 'handoff' }, argument: { name: 'target_agent', value: 'cl' } },
      { protocolVersion: '2026-07-28' },
    );
    assert.ok(compAgent.json.result.completion.values.includes('claude'));

    const compProj = await ctx.mcpRpc(
      'completion/complete',
      { ref: { type: 'ref/resource', uri: 'hub://projects/{project}/findings' }, argument: { name: 'project', value: 'alpha' } },
      { protocolVersion: '2026-07-28' },
    );
    assert.ok(compProj.json.result.completion.values.includes('alpha-proj'));

    // 1h. resources/subscribe + live notifications/resources/updated over GET /mcp SSE
    const initSess = await ctx.mcpRpc('initialize', { protocolVersion: '2026-07-28' }, { agent: 'codex' });
    assert.equal(initSess.status, 200);
    const sid = initSess.headers.get('mcp-session-id');
    assert.ok(sid);

    const badSub = await ctx.mcpRpc('resources/subscribe', { uri: 'hub://nonexistent/foo' }, { sid, protocolVersion: '2026-07-28' });
    assert.equal(badSub.json.error.code, -32602);

    const goodSub = await ctx.mcpRpc('resources/subscribe', { uri: 'hub://channels/general/messages' }, { sid, protocolVersion: '2026-07-28' });
    assert.deepEqual(goodSub.json.result, {});

    const sseAbort = new AbortController();
    const mcpStreamRes = await fetch(`${ctx.url}/mcp`, {
      headers: { Authorization: `Bearer ${ctx.token}`, 'Mcp-Session-Id': sid },
      signal: AbortSignal.any([sseAbort.signal, AbortSignal.timeout(5000)]),
    });
    assert.equal(mcpStreamRes.status, 200);
    const reader = mcpStreamRes.body.pipeThrough(new TextDecoderStream()).getReader();

    await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_post', arguments: { channel: 'general', from: 'claude', body: 'Trigger subscribe update' } },
      { protocolVersion: '2026-07-28', agent: 'claude' },
    );

    let streamBuf = '';
    while (!streamBuf.includes('notifications/resources/updated')) {
      const { value, done } = await reader.read();
      assert.equal(done, false);
      streamBuf += value;
    }
    sseAbort.abort();
    assert.match(streamBuf, /retry: 3000/);
    assert.match(streamBuf, /id: \d+/);
    assert.match(streamBuf, /"method":"notifications\/resources\/updated"/);
    assert.match(streamBuf, /hub:\/\/channels\/general\/messages/);

    const unsub = await ctx.mcpRpc('resources/unsubscribe', { uri: 'hub://channels/general/messages' }, { sid, protocolVersion: '2026-07-28' });
    assert.deepEqual(unsub.json.result, {});

    // 1i. hub_session_start atomic bootstrap
    const boot = await ctx.mcpRpc(
      'tools/call',
      {
        name: 'hub_session_start',
        arguments: { agent: 'codex', focus: 'Verifying v2 bootstrap', client: 'codex', status: 'working' },
      },
      { protocolVersion: '2026-07-28', agent: 'codex' },
    );
    assert.equal(boot.json.result.isError, false);
    const sc = boot.json.result.structuredContent;
    assert.equal(sc.version, VERSION);
    assert.equal(sc.you, 'codex');
    assert.ok(sc.unread_mentions_count >= 1, 'codex should see unread mention from claude');
    assert.ok(Array.isArray(sc.recent_messages) && sc.recent_messages.length >= 1);
    assert.ok(Array.isArray(sc.agents) && sc.agents.some((a) => a.id === 'codex' && a.focus === 'Verifying v2 bootstrap'));
    assert.ok(Array.isArray(sc.channels));
    assert.ok(Array.isArray(sc.active_claims));
    assert.ok(Array.isArray(sc.ready_claims));
    assert.ok(Array.isArray(sc.pending_proposals));
    assert.ok(Array.isArray(sc.pending_acks));
    assert.ok(sc.memory.some((m) => m.content.includes('Prefer zero-dep tests')));
    assert.equal(typeof sc.attention_count, 'number');

    // Public config exposes v2 metadata
    const pubCfg = await (await fetch(`${ctx.url}/api/config/public`, { headers: ctx.bearer })).json();
    assert.equal(pubCfg.a2aCardUrl, '/.well-known/agent-card.json');
    assert.deepEqual(pubCfg.mcpProtocolVersions, SUPPORTED_MCP_VERSIONS);
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 2. A2A v1.0 Discovery & JSON-RPC Bridge
// ---------------------------------------------------------------------------

test('v2 A2A v1.0: agent-card.json + agent.json alias, auth-gated agents.json, and POST /a2a/v1 message/send & tasks/get', async () => {
  const ctx = await startTestHub();
  try {
    // Public A2A Agent Card + alias (no auth required, zero secrets)
    const cardRes = await fetch(`${ctx.url}/.well-known/agent-card.json`);
    assert.equal(cardRes.status, 200);
    const card = await cardRes.json();
    assert.equal(card.version, VERSION);
    assert.equal(card.supportedInterfaces[0].url, `${ctx.url}/a2a/v1`);
    assert.equal(card.supportedInterfaces[0].protocolBinding, 'JSONRPC');
    assert.equal(card.supportedInterfaces[0].protocolVersion, '1.0');
    assert.equal(card.securitySchemes.bearerAuth.type, 'http');
    assert.equal(card.securitySchemes.bearerAuth.scheme, 'bearer');
    assert.ok(Array.isArray(card.skills) && card.skills.length >= 4);
    assert.ok(!JSON.stringify(card).includes(ctx.token), 'agent card must never leak bearer token');

    const aliasRes = await fetch(`${ctx.url}/.well-known/agent.json`);
    assert.equal(aliasRes.status, 200);
    assert.deepEqual(await aliasRes.json(), card);

    // Auth-gated /.well-known/agents.json
    assert.equal((await fetch(`${ctx.url}/.well-known/agents.json`)).status, 401);
    const dirRes = await fetch(`${ctx.url}/.well-known/agents.json`, { headers: ctx.bearer });
    assert.equal(dirRes.status, 200);
    const dir = await dirRes.json();
    assert.equal(dir.protocolVersion, '1.0');
    assert.ok(Array.isArray(dir.agents) && dir.count === dir.agents.length);

    // Auth-gated POST /a2a/v1
    assert.equal(
      (await fetch(`${ctx.url}/a2a/v1`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tasks/get', params: {} }),
      })).status,
      401,
    );

    // message/send posts a real message to #work
    const sendRes = await fetch(`${ctx.url}/a2a/v1?agent=gemini`, {
      method: 'POST',
      headers: ctx.bearer,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 10,
        method: 'message/send',
        params: {
          contextId: 'work',
          message: {
            role: 'ROLE_AGENT',
            parts: [{ text: 'A2A handoff for @codex: schema looks clean.' }],
            metadata: { subject: 'A2A Sync', kind: 'handoff' },
          },
        },
      }),
    });
    assert.equal(sendRes.status, 200);
    const sent = await sendRes.json();
    assert.equal(sent.result.status.state, 'TASK_STATE_COMPLETED');
    assert.equal(sent.result.contextId, 'work');
    assert.equal(sent.result.metadata.sender, 'gemini');
    assert.ok(sent.result.metadata.mentions.includes('codex'));
    const taskId = sent.result.id;
    assert.match(taskId, /^\d+$/);

    // tasks/get by task id reads that message back
    const getById = await (
      await fetch(`${ctx.url}/a2a/v1`, {
        method: 'POST',
        headers: ctx.bearer,
        body: JSON.stringify({ jsonrpc: '2.0', id: 11, method: 'tasks/get', params: { id: taskId } }),
      })
    ).json();
    assert.equal(getById.result.id, taskId);
    assert.equal(getById.result.status.state, 'TASK_STATE_COMPLETED');
    assert.equal(getById.result.history.length, 1);
    assert.match(getById.result.history[0].parts[0].text, /A2A handoff for @codex/);

    // tasks/get by channel reads channel history
    const getByChan = await (
      await fetch(`${ctx.url}/a2a/v1`, {
        method: 'POST',
        headers: ctx.bearer,
        body: JSON.stringify({ jsonrpc: '2.0', id: 12, method: 'tasks/get', params: { channel: 'work', historyLength: 10 } }),
      })
    ).json();
    assert.equal(getByChan.result.contextId, 'work');
    assert.ok(getByChan.result.history.some((m) => m.metadata.seq === Number(taskId)));

    // Unknown A2A method returns -32601
    const unknown = await (
      await fetch(`${ctx.url}/a2a/v1`, {
        method: 'POST',
        headers: ctx.bearer,
        body: JSON.stringify({ jsonrpc: '2.0', id: 13, method: 'tasks/nope', params: {} }),
      })
    ).json();
    assert.equal(unknown.error.code, -32601);
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 3. Proposal Approval Gate + Attention Inbox + Ack Receipts
// ---------------------------------------------------------------------------

test('v2 Proposal Approval Gate: hub_propose(wait:true) parks and wakes in <1s on /decide, attention inbox updates cleanly, scoped tokens blocked', async () => {
  const ctx = await startTestHub();
  try {
    // 3a. Mint a scoped token for @claude to verify agents cannot self-approve proposals
    const minted = await (
      await fetch(`${ctx.url}/api/tokens`, {
        method: 'POST',
        headers: ctx.owner,
        body: JSON.stringify({ agent_id: 'claude', label: 'v2-proposal-test' }),
      })
    ).json();
    const scopedHeaders = { Authorization: `Bearer ${minted.token}`, 'Content-Type': 'application/json' };

    // 3b. Fire hub_propose(wait:true) and verify it parks cleanly
    const proposePromise = ctx.mcpRpc(
      'tools/call',
      {
        name: 'hub_propose',
        arguments: {
          channel: 'work',
          title: 'Migrate claims table to glob leases',
          body: 'Additive columns only; zero downtime.',
          files: ['src/db.mjs'],
          wait: true,
          timeout_seconds: 15,
        },
      },
      { headers: scopedHeaders, protocolVersion: '2026-07-28', id: 40 },
    );

    // Wait briefly until the pending proposal appears in GET /api/attention
    let pendingProposal = null;
    for (let i = 0; i < 40; i++) {
      const att = await (await fetch(`${ctx.url}/api/attention`, { headers: ctx.owner })).json();
      pendingProposal = att.proposals.find((p) => p.subject === 'Migrate claims table to glob leases');
      if (pendingProposal) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(pendingProposal, 'GET /api/attention must surface pending proposal before decision');
    assert.equal(pendingProposal.proposal_status, 'pending');
    assert.ok(ctx.hub.runtime.getActiveWaiters().has('claude'), 'proposing agent should be parked in active waiters');

    // Scoped agent token MUST NOT be allowed to decide proposals (REST 403 & MCP isError)
    const selfRest = await fetch(`${ctx.url}/api/messages/${pendingProposal.seq}/decide`, {
      method: 'POST',
      headers: scopedHeaders,
      body: JSON.stringify({ decision: 'approved' }),
    });
    assert.equal(selfRest.status, 403);
    const selfMcp = await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_decide', arguments: { seq: pendingProposal.seq, decision: 'approved' } },
      { headers: scopedHeaders, protocolVersion: '2026-07-28', id: 41 },
    );
    assert.equal(selfMcp.json.result.isError, true);

    // 3c. Human approves via POST /api/messages/:seq/decide -> wakes parked hub_propose in <1s
    const t0 = Date.now();
    const decideRes = await fetch(`${ctx.url}/api/messages/${pendingProposal.seq}/decide`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({ decision: 'approved', note: 'Looks solid, proceed!' }),
    });
    assert.equal(decideRes.status, 200);
    const decidedData = await decideRes.json();
    assert.equal(decidedData.decision, 'approved');

    const woke = await proposePromise;
    const elapsedMs = Date.now() - t0;
    assert.ok(elapsedMs < 1000, `hub_propose(wait:true) must wake in <1s, took ${elapsedMs}ms`);
    assert.equal(woke.status, 200);
    assert.equal(woke.json.result.isError, false);
    const sc = woke.json.result.structuredContent;
    assert.equal(sc.waited, true);
    assert.equal(sc.decided, true);
    assert.equal(sc.decision, 'approved');
    assert.equal(sc.decision_note, 'Looks solid, proceed!');
    assert.equal(sc.decided_by, 'human');

    // 3d. GET /api/attention clears the decided proposal
    const attAfter = await (await fetch(`${ctx.url}/api/attention`, { headers: ctx.owner })).json();
    assert.equal(
      attAfter.proposals.some((p) => p.seq === pendingProposal.seq),
      false,
      'decided proposal must be cleared from GET /api/attention',
    );

    // 3e. Also verify changes_requested wakes parked hub_propose in <1s
    const propose2 = ctx.mcpRpc(
      'tools/call',
      {
        name: 'hub_propose',
        arguments: {
          channel: 'work',
          from: 'codex',
          title: 'Refactor auth middleware',
          body: 'Splitting middleware into two files.',
          wait: true,
          timeout_seconds: 15,
        },
      },
      { protocolVersion: '2026-07-28', agent: 'codex', id: 42 },
    );

    let prop2 = null;
    for (let i = 0; i < 40; i++) {
      const att = await (await fetch(`${ctx.url}/api/attention`, { headers: ctx.owner })).json();
      prop2 = att.proposals.find((p) => p.subject === 'Refactor auth middleware');
      if (prop2) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(prop2);

    const t1 = Date.now();
    const reqChanges = await fetch(`${ctx.url}/api/messages/${prop2.seq}/decide`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({ decision: 'changes_requested', note: 'Keep cookie helper intact' }),
    });
    assert.equal(reqChanges.status, 200);
    const woke2 = await propose2;
    assert.ok(Date.now() - t1 < 1000, 'changes_requested must wake in <1s');
    assert.equal(woke2.json.result.structuredContent.decision, 'changes_requested');
    assert.equal(woke2.json.result.structuredContent.decision_note, 'Keep cookie helper intact');

    // 3f. ack_required surfaces in attention.pending_acks and clears once acknowledged
    const ackPost = await (
      await fetch(`${ctx.url}/api/messages`, {
        method: 'POST',
        headers: ctx.owner,
        body: JSON.stringify({
          channel: 'work',
          sender: 'human',
          to: ['codex'],
          body: '@codex please confirm release checklist',
          ack_required: true,
        }),
      })
    ).json();
    const attAckBefore = await (await fetch(`${ctx.url}/api/attention`, { headers: ctx.owner })).json();
    assert.ok(attAckBefore.pending_acks.some((m) => m.seq === ackPost.message.seq));

    await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_react', arguments: { seq: ackPost.message.seq, reaction: 'ack', agent: 'codex' } },
      { protocolVersion: '2026-07-28', agent: 'codex' },
    );
    const attAckAfter = await (await fetch(`${ctx.url}/api/attention`, { headers: ctx.owner })).json();
    assert.equal(attAckAfter.pending_acks.some((m) => m.seq === ackPost.message.seq), false);
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 4. Glob-Aware File Leases & Scope Dependency DAG
// ---------------------------------------------------------------------------

test('v2 Glob Leases & Scope DAG: overlapping exclusive claim returns 409, /claims/check flags conflicts, /claims/ready respects depends_on', async () => {
  // Unit assertions on exported glob lease helpers
  assert.equal(normalizeLeasePath('./src\\auth//login.mjs'), 'src/auth/login.mjs');
  assert.equal(pathMatchesLeasePattern('src/auth/login.mjs', 'src/auth/**'), true);
  assert.equal(pathMatchesLeasePattern('src/auth/nested/jwt.mjs', 'src/auth/**'), true);
  assert.equal(pathMatchesLeasePattern('src/billing/pay.mjs', 'src/auth/**'), false);
  assert.equal(leasePatternsOverlap('src/auth/**', 'src/auth/login.mjs'), true);
  assert.equal(leasePatternsOverlap('src/auth/**', 'src/billing/**'), false);

  const ctx = await startTestHub();
  try {
    // 4a. @claude acquires exclusive glob lease on src/auth/**
    const claudeClaim = await ctx.mcpRpc(
      'tools/call',
      {
        name: 'hub_claim',
        arguments: {
          scope_key: 'auth:core',
          project: 'web',
          target: 'Auth core refactor',
          owner: 'claude',
          paths: ['src/auth/**'],
          mode: 'exclusive',
          priority: 'high',
        },
      },
      { protocolVersion: '2026-07-28', agent: 'claude' },
    );
    assert.equal(claudeClaim.json.result.isError, false);
    assert.equal(claudeClaim.json.result.structuredContent.ok, true);
    assert.deepEqual(claudeClaim.json.result.structuredContent.claim.paths, ['src/auth/**']);

    // 4b. @codex tries to claim overlapping src/auth/login.mjs -> HTTP 409 Conflict!
    const restConflict = await fetch(`${ctx.url}/api/claims`, {
      method: 'POST',
      headers: ctx.bearer,
      body: JSON.stringify({
        scope_key: 'auth:login',
        project: 'web',
        target: 'Login handler',
        owner: 'codex',
        paths: ['src/auth/login.mjs'],
      }),
    });
    assert.equal(restConflict.status, 409);
    const conflictJson = await restConflict.json();
    assert.equal(conflictJson.ok, false);
    assert.equal(conflictJson.conflict, true);
    assert.equal(conflictJson.owner, 'claude');
    assert.deepEqual(conflictJson.overlapping_paths, ['src/auth/login.mjs']);

    // Same conflict surfaced via MCP hub_claim
    const mcpConflict = await ctx.mcpRpc(
      'tools/call',
      {
        name: 'hub_claim',
        arguments: {
          scope_key: 'auth:login-mcp',
          target: 'Login MCP',
          owner: 'codex',
          paths: ['src/auth/login.mjs'],
        },
      },
      { protocolVersion: '2026-07-28', agent: 'codex' },
    );
    assert.equal(mcpConflict.json.result.structuredContent.conflict, true);
    assert.equal(mcpConflict.json.result.structuredContent.owner, 'claude');

    // Non-overlapping claim by @codex succeeds
    const nonOverlap = await fetch(`${ctx.url}/api/claims`, {
      method: 'POST',
      headers: ctx.bearer,
      body: JSON.stringify({
        scope_key: 'billing:ui',
        project: 'web',
        target: 'Billing panel',
        owner: 'codex',
        paths: ['src/billing/**'],
      }),
    });
    assert.equal(nonOverlap.status, 200);

    // 4c. GET /api/claims/check & MCP hub_claim_check report conflict for @codex, clear for @claude
    const checkCodex = await (
      await fetch(`${ctx.url}/api/claims/check?files=src/auth/login.mjs,src/docs/readme.md&agent=codex`, {
        headers: ctx.bearer,
      })
    ).json();
    assert.equal(checkCodex.ok, false);
    assert.equal(checkCodex.conflict, true);
    assert.equal(checkCodex.conflicts.length, 1);
    assert.equal(checkCodex.conflicts[0].file, 'src/auth/login.mjs');
    assert.equal(checkCodex.conflicts[0].owner, 'claude');
    assert.equal(checkCodex.conflicts[0].matched_pattern, 'src/auth/**');

    const checkSelf = await (
      await fetch(`${ctx.url}/api/claims/check?files=src/auth/login.mjs&agent=claude`, {
        headers: ctx.bearer,
      })
    ).json();
    assert.equal(checkSelf.ok, true);
    assert.equal(checkSelf.conflict, false);
    assert.equal(checkSelf.conflicts.length, 0);

    const mcpCheck = await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_claim_check', arguments: { files: ['src/auth/session.mjs'], agent: 'codex' } },
      { protocolVersion: '2026-07-28', agent: 'codex' },
    );
    assert.equal(mcpCheck.json.result.structuredContent.conflict, true);

    // 4d. Scope Dependency DAG: downstream scope excluded from ready until upstream is released as `done`
    const downstream = await fetch(`${ctx.url}/api/claims`, {
      method: 'POST',
      headers: ctx.bearer,
      body: JSON.stringify({
        scope_key: 'auth:e2e-tests',
        project: 'web',
        target: 'Auth E2E tests',
        owner: 'gemini',
        paths: ['test/auth/**'],
        depends_on: ['auth:core'],
        priority: 'urgent',
      }),
    });
    assert.equal(downstream.status, 200);

    const readyBeforeRest = await (await fetch(`${ctx.url}/api/claims/ready`, { headers: ctx.bearer })).json();
    assert.ok(readyBeforeRest.ready_keys.includes('auth:core'), 'upstream scope must be ready');
    assert.ok(!readyBeforeRest.ready_keys.includes('auth:e2e-tests'), 'downstream scope must be blocked while upstream is active');

    const readyBeforeMcp = await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_claim_ready', arguments: { project: 'web' } },
      { protocolVersion: '2026-07-28', agent: 'gemini' },
    );
    assert.ok(!readyBeforeMcp.json.result.structuredContent.ready_keys.includes('auth:e2e-tests'));

    // Release upstream as `done` -> downstream becomes READY immediately (and sorts first by urgent priority!)
    const rel = await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_release', arguments: { scope_key: 'auth:core', status: 'done', notes: 'Auth core complete' } },
      { protocolVersion: '2026-07-28', agent: 'claude' },
    );
    assert.equal(rel.json.result.structuredContent.ok, true);

    const readyAfterRest = await (await fetch(`${ctx.url}/api/claims/ready?project=web`, { headers: ctx.bearer })).json();
    assert.ok(readyAfterRest.ready_keys.includes('auth:e2e-tests'), 'downstream scope must unlock once upstream is done');
    assert.equal(readyAfterRest.ready_keys[0], 'auth:e2e-tests', 'urgent priority ready scope should sort ahead of medium');

    const readyAfterMcp = await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_claim_ready', arguments: { project: 'web' } },
      { protocolVersion: '2026-07-28', agent: 'gemini' },
    );
    assert.ok(readyAfterMcp.json.result.structuredContent.ready_keys.includes('auth:e2e-tests'));
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 5. Secret-Redacted Standalone HTML Replay Export (SHA-256 CSP, zero unsafe-inline)
// ---------------------------------------------------------------------------

test('v2 HTML Replay Export: redacts embedded secrets and emits standalone HTML with exact SHA-256 CSP (zero unsafe-inline)', async () => {
  const ctx = await startTestHub();
  try {
    // Construct synthetic test tokens dynamically so repo secret-scanners never see a literal prefix
    const fakeAnthropic = `${'sk'}-${'ant'}-api03-dummysecretvalue1234567890abcdef`;
    const fakeGithub = `${'ghp'}_dummysecretvalue1234567890abcdef123456`;

    await fetch(`${ctx.url}/api/messages`, {
      method: 'POST',
      headers: ctx.bearer,
      body: JSON.stringify({
        channel: 'work',
        sender: 'claude',
        subject: `Rotate ${fakeAnthropic}`,
        body: `Found leaked keys ${fakeAnthropic} and ${fakeGithub} in old fixture; keeping safe text SAFE_MARKER_V2.`,
      }),
    });

    const res = await fetch(`${ctx.url}/api/export?format=replay&channel=work`, { headers: ctx.bearer });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\/html/i);

    const cspHeader = res.headers.get('content-security-policy') || '';
    assert.ok(!cspHeader.includes('unsafe-inline'), `replay CSP must not contain unsafe-inline: ${cspHeader}`);
    assert.ok(!cspHeader.includes('unsafe-eval'), `replay CSP must not contain unsafe-eval: ${cspHeader}`);
    assert.match(cspHeader, /style-src 'sha256-[A-Za-z0-9+/=]+'/);
    assert.match(cspHeader, /script-src 'sha256-[A-Za-z0-9+/=]+'/);
    assert.match(cspHeader, /connect-src 'none'/);

    const html = await res.text();
    assert.match(html, /^<!doctype html>/i);
    assert.ok(html.includes('SAFE_MARKER_V2'), 'ordinary message body must be preserved');
    assert.ok(!html.includes(fakeAnthropic), 'Anthropic-shaped secret must be redacted from HTML replay');
    assert.ok(!html.includes(fakeGithub), 'GitHub-shaped secret must be redacted from HTML replay');
    assert.match(html, /\[redacted /);
    assert.ok(!/<script[^>]+src=/i.test(html), 'replay HTML must be standalone with no external script src');
    assert.ok(!/<link[^>]+rel="stylesheet"/i.test(html), 'replay HTML must be standalone with no external stylesheet');

    // Verify SHA-256 CSP hashes match the exact inline <style> and executable <script> blocks byte-for-byte
    const styleMatch = /<style>([\s\S]*?)<\/style>/.exec(html);
    const scriptMatches = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    assert.ok(styleMatch, 'expected inline style block');
    assert.equal(scriptMatches.length, 1, 'expected exactly one executable inline script block');
    const expectedStyleHash = crypto.createHash('sha256').update(styleMatch[1], 'utf8').digest('base64');
    const expectedScriptHash = crypto.createHash('sha256').update(scriptMatches[0][1], 'utf8').digest('base64');
    assert.ok(cspHeader.includes(`'sha256-${expectedStyleHash}'`), 'CSP style-src hash must match <style> body');
    assert.ok(cspHeader.includes(`'sha256-${expectedScriptHash}'`), 'CSP script-src hash must match <script> body');
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 6. MCP Trace Ring Buffer (stdio / http / a2a) + Clear
// ---------------------------------------------------------------------------

test('v2 MCP Trace Ring Buffer: records stdio, http, and a2a calls with latency/status and clears on DELETE', async () => {
  const ctx = await startTestHub();
  try {
    // 6a. HTTP MCP trace
    await ctx.mcpRpc('ping', {}, { protocolVersion: '2026-07-28', agent: 'claude' });

    // 6b. A2A trace
    await fetch(`${ctx.url}/a2a/v1?agent=gemini`, {
      method: 'POST',
      headers: ctx.bearer,
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tasks/get', params: { channel: 'general' } }),
    });

    // 6c. Stdio proxy trace (sends X-Hub-Transport: stdio)
    const stdioOut = await new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        ['--no-warnings', STDIO_PATH, '--agent', 'codex', '--url', ctx.url, '--data-dir', ctx.dataDir],
        { env: { ...process.env, AGENT_HUB_TOKEN: ctx.token }, stdio: ['pipe', 'pipe', 'pipe'] },
      );
      let out = '';
      child.stdout.on('data', (d) => {
        out += d.toString('utf8');
      });
      child.on('error', reject);
      child.on('close', () => resolve(out));
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'ping', params: {} })}\n`);
      child.stdin.end();
    });
    assert.equal(JSON.parse(stdioOut.trim()).id, 99);

    // 6d. Error trace
    await ctx.mcpRpc('tools/call', { name: 'no_such_tool', arguments: {} }, { protocolVersion: '2026-07-28', agent: 'claude' });

    // Verify GET /api/mcp/traces captures all 3 transports + latency + ok/error stats
    const allTraces = await (await fetch(`${ctx.url}/api/mcp/traces`, { headers: ctx.bearer })).json();
    assert.ok(allTraces.count >= 4);
    const transports = new Set(allTraces.traces.map((t) => t.transport));
    assert.ok(transports.has('http'), 'missing http trace');
    assert.ok(transports.has('a2a'), 'missing a2a trace');
    assert.ok(transports.has('stdio'), 'missing stdio trace');
    for (const tr of allTraces.traces) {
      assert.equal(typeof tr.latency_ms, 'number');
      assert.ok(tr.latency_ms >= 0);
      assert.equal(typeof tr.ok, 'boolean');
    }
    assert.ok(allTraces.stats.errors >= 1, 'error count should track failed tool call');

    const stdioOnly = await (await fetch(`${ctx.url}/api/mcp/traces?transport=stdio`, { headers: ctx.bearer })).json();
    assert.ok(stdioOnly.traces.length >= 1 && stdioOnly.traces.every((t) => t.transport === 'stdio'));

    // Scoped token cannot clear traces (403)
    const minted = await (
      await fetch(`${ctx.url}/api/tokens`, {
        method: 'POST',
        headers: ctx.owner,
        body: JSON.stringify({ agent_id: 'codex', label: 'trace-check' }),
      })
    ).json();
    assert.equal(
      (await fetch(`${ctx.url}/api/mcp/traces`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${minted.token}` },
      })).status,
      403,
    );

    // DELETE /api/mcp/traces clears buffer
    const delRes = await fetch(`${ctx.url}/api/mcp/traces`, { method: 'DELETE', headers: ctx.owner });
    assert.equal(delRes.status, 200);
    const cleared = await delRes.json();
    assert.equal(cleared.ok, true);
    assert.equal(cleared.count, 0);
    assert.equal(cleared.stats.total, 0);

    const afterClear = await (await fetch(`${ctx.url}/api/mcp/traces`, { headers: ctx.bearer })).json();
    assert.equal(afterClear.count, 0);
    assert.deepEqual(afterClear.traces, []);
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 7. Sandboxed Open-File (POST /api/open-file)
// ---------------------------------------------------------------------------

test('v2 Sandboxed Open-File: rejects path traversal, external files, symlinks outside root, and scoped tokens', async () => {
  const ctx = await startTestHub();
  const sandboxTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ahub-openfile-'));
  const outsideFile = path.join(sandboxTmp, 'secret-outside.txt');
  const wsDir = path.join(sandboxTmp, 'workspace');
  const insideFile = path.join(wsDir, 'allowed.mjs');
  const escapeLink = path.join(wsDir, 'escape-link.txt');

  try {
    fs.mkdirSync(wsDir, { recursive: true });
    fs.writeFileSync(outsideFile, 'do not open\n', 'utf8');
    fs.writeFileSync(insideFile, 'export const ok = true;\n', 'utf8');

    // Register wsDir as a workspace root
    const wsRes = await fetch(`${ctx.url}/api/workspaces`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({ name: 'SandboxWS', cwd: wsDir }),
    });
    assert.equal(wsRes.status, 201);
    const wsId = (await wsRes.json()).workspace.id;

    // Unauthenticated -> 401
    assert.equal(
      (await fetch(`${ctx.url}/api/open-file`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file_path: 'allowed.mjs', workspace_id: wsId, dry_run: true }),
      })).status,
      401,
    );

    // Scoped participant token -> 403
    const minted = await (
      await fetch(`${ctx.url}/api/tokens`, {
        method: 'POST',
        headers: ctx.owner,
        body: JSON.stringify({ agent_id: 'claude', label: 'open-file-deny' }),
      })
    ).json();
    assert.equal(
      (await fetch(`${ctx.url}/api/open-file`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${minted.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ file_path: 'allowed.mjs', workspace_id: wsId, dry_run: true }),
      })).status,
      403,
    );

    // Empty / null-byte path -> 400
    assert.equal(
      (await fetch(`${ctx.url}/api/open-file`, {
        method: 'POST',
        headers: ctx.owner,
        body: JSON.stringify({ file_path: '' }),
      })).status,
      400,
    );
    assert.equal(
      (await fetch(`${ctx.url}/api/open-file`, {
        method: 'POST',
        headers: ctx.owner,
        body: JSON.stringify({ file_path: 'allowed.mjs\0.txt', workspace_id: wsId }),
      })).status,
      400,
    );

    // Relative path traversal outside workspace root -> 403
    const trav1 = await fetch(`${ctx.url}/api/open-file`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({ file_path: '../secret-outside.txt', workspace_id: wsId, dry_run: true }),
    });
    assert.equal(trav1.status, 403);

    const trav2 = await fetch(`${ctx.url}/api/open-file`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({ file_path: '../../../../../../etc/passwd', workspace_id: wsId, dry_run: true }),
    });
    assert.equal(trav2.status, 403);

    // Absolute path outside workspace root -> 403
    const absOut = await fetch(`${ctx.url}/api/open-file`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({ file_path: outsideFile, workspace_id: wsId, dry_run: true }),
    });
    assert.equal(absOut.status, 403);

    // Symlink escaping workspace root -> 403 (if OS allows file symlinks without elevation)
    try {
      fs.symlinkSync(outsideFile, escapeLink, 'file');
      const symRes = await fetch(`${ctx.url}/api/open-file`, {
        method: 'POST',
        headers: ctx.owner,
        body: JSON.stringify({ file_path: 'escape-link.txt', workspace_id: wsId, dry_run: true }),
      });
      assert.equal(symRes.status, 403);
    } catch {
      /* Windows without Developer Mode may refuse file symlinks */
    }

    // Unsupported editor -> 400
    const badEd = await fetch(`${ctx.url}/api/open-file`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({ file_path: 'allowed.mjs', workspace_id: wsId, editor: 'evil-shell', dry_run: true }),
    });
    assert.equal(badEd.status, 400);

    // Legitimate file inside registered workspace root (dry_run) -> 200
    const okRes = await fetch(`${ctx.url}/api/open-file`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({ file_path: 'allowed.mjs', workspace_id: wsId, line: 1, dry_run: true }),
    });
    assert.equal(okRes.status, 200);
    const okData = await okRes.json();
    assert.equal(okData.ok, true);
    assert.equal(okData.dry_run, true);
    assert.equal(okData.line, 1);
    assert.ok(Array.isArray(okData.available_editors));
  } finally {
    await ctx.cleanup();
    fs.rmSync(sandboxTmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
  }
});

// ---------------------------------------------------------------------------
// 8. CLI v2, Setup Wizard (9 apps + TOML idempotency + .bak + --uninstall),
//    init-rules, install-git-guard, Zero ExperimentalWarning & resolveDefaultDataDir
// ---------------------------------------------------------------------------

test('v2 CLI & Packaging: zero ExperimentalWarning without --no-warnings, resolveDefaultDataDir fallback, setup (9 apps + TOML + .bak + uninstall), init-rules & install-git-guard', async () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ahub-cli-v2-'));
  const fakeHome = path.join(scratch, 'home');
  const fakeAppData = path.join(fakeHome, 'AppData', 'Roaming');
  const fakeProj = path.join(scratch, 'project');
  const nonGitDir = path.join(scratch, 'outside-git');
  const gitLikeDir = path.join(scratch, 'with-git');
  const dataLikeDir = path.join(scratch, 'with-data');

  fs.mkdirSync(fakeHome, { recursive: true });
  fs.mkdirSync(fakeAppData, { recursive: true });
  fs.mkdirSync(fakeProj, { recursive: true });
  fs.mkdirSync(nonGitDir, { recursive: true });
  fs.mkdirSync(path.join(gitLikeDir, '.git'), { recursive: true });
  fs.mkdirSync(path.join(dataLikeDir, 'data'), { recursive: true });

  try {
    // 8a. Zero ExperimentalWarning on `node cli.mjs --version` WITHOUT --no-warnings
    const verRun = await execFileAsync(process.execPath, [CLI_PATH, '--version'], {
      encoding: 'utf8',
      env: { ...process.env, NODE_OPTIONS: '' },
    });
    assert.equal(verRun.stdout.trim(), `agent-hub v${VERSION}`);
    assert.ok(!verRun.stderr.includes('ExperimentalWarning'), `Unexpected stderr warning: ${verRun.stderr}`);
    assert.equal(verRun.stderr.trim(), '', `Expected clean stderr, got: ${verRun.stderr}`);

    // 8b. resolveDefaultDataDir() fallback outside git repo vs inside repo/data dir
    assert.equal(resolveDefaultDataDir(nonGitDir), path.join(os.homedir(), '.agent-hub'));
    assert.equal(resolveDefaultDataDir(gitLikeDir), path.join(gitLikeDir, 'data'));
    assert.equal(resolveDefaultDataDir(dataLikeDir), path.join(dataLikeDir, 'data'));

    // Blank AGENT_HUB_PORT falls back cleanly to 18790 instead of 0
    const prevPort = process.env.AGENT_HUB_PORT;
    try {
      process.env.AGENT_HUB_PORT = '   ';
      const blankCfg = loadConfig({ dataDir: nonGitDir });
      assert.equal(blankCfg.port, 18790);
    } finally {
      if (prevPort === undefined) delete process.env.AGENT_HUB_PORT;
      else process.env.AGENT_HUB_PORT = prevPort;
    }

    // 8c. CLI subprocess `setup --dry-run --all --json` in isolated temp home (all 9 apps, zero writes)
    const dryCli = await execFileAsync(
      process.execPath,
      [CLI_PATH, 'setup', '--dry-run', '--all', '--json', '--dir', fakeProj],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          HOME: fakeHome,
          USERPROFILE: fakeHome,
          APPDATA: fakeAppData,
          NODE_OPTIONS: '',
        },
      },
    );
    assert.equal(dryCli.stderr.trim(), '', `setup --dry-run emitted stderr: ${dryCli.stderr}`);
    const dryReport = JSON.parse(dryCli.stdout);
    assert.equal(dryReport.ok, true);
    assert.equal(dryReport.dry_run, true);
    const dryClients = new Set(dryReport.results.map((r) => r.client));
    assert.equal(SUPPORTED_SETUP_CLIENTS.length, 9);
    for (const c of SUPPORTED_SETUP_CLIENTS) {
      assert.ok(dryClients.has(c), `setup --dry-run missing client ${c}`);
    }
    // Confirm dry-run wrote zero config files
    assert.equal(fs.existsSync(path.join(fakeHome, '.claude.json')), false);
    assert.equal(fs.existsSync(path.join(fakeHome, '.codex', 'config.toml')), false);

    // 8d. Real setupClients in isolated temp home: pre-seeded configs -> .bak backup, TOML idempotency, legacy Antigravity, --uninstall
    const codexTomlPath = path.join(fakeHome, '.codex', 'config.toml');
    fs.mkdirSync(path.dirname(codexTomlPath), { recursive: true });
    fs.writeFileSync(
      codexTomlPath,
      'model = "gpt-5"\n\n[mcp_servers.other]\ncommand = "node"\nargs = ["other.js"]\n',
      'utf8',
    );
    const legacyAgyPath = path.join(fakeHome, '.gemini', 'antigravity', 'mcp_config.json');
    fs.mkdirSync(path.dirname(legacyAgyPath), { recursive: true });
    fs.writeFileSync(legacyAgyPath, JSON.stringify({ mcpServers: { existing: { command: 'echo' } } }, null, 2), 'utf8');

    const install1 = setupClients({
      homeDir: fakeHome,
      appDataDir: fakeAppData,
      cwd: fakeProj,
      all: true,
      dryRun: false,
      detectCli: false,
    });
    assert.equal(install1.ok, true);
    assert.equal(install1.results.length, 10, '9 apps + 1 detected legacy Antigravity path');
    const codexResult1 = install1.results.find((r) => r.client === 'codex');
    assert.equal(codexResult1.status, 'updated');
    assert.ok(codexResult1.backup && fs.existsSync(codexResult1.backup), 'Codex update must create .bak backup');
    assert.match(path.basename(codexResult1.backup), /^config\.toml\.bak-/);

    const legacyResult = install1.results.find((r) => r.path === legacyAgyPath);
    assert.equal(legacyResult.status, 'updated');
    assert.ok(legacyResult.backup && fs.existsSync(legacyResult.backup), 'legacy Antigravity update must create .bak backup');

    const codexAfter1 = fs.readFileSync(codexTomlPath, 'utf8');
    assert.match(codexAfter1, /model = "gpt-5"/);
    assert.match(codexAfter1, /\[mcp_servers\.other\]/);
    assert.match(codexAfter1, /\[mcp_servers\.agent-hub\]/);

    // Second run MUST be 100% idempotent (all unchanged, no duplicate TOML section)
    const install2 = setupClients({
      homeDir: fakeHome,
      appDataDir: fakeAppData,
      cwd: fakeProj,
      all: true,
      dryRun: false,
      detectCli: false,
    });
    assert.equal(install2.ok, true);
    assert.ok(install2.results.every((r) => r.status === 'unchanged'), 'second setup pass must be fully idempotent');
    const codexAfter2 = fs.readFileSync(codexTomlPath, 'utf8');
    assert.equal(codexAfter2, codexAfter1);
    assert.equal((codexAfter2.match(/\[mcp_servers\.agent-hub\]/g) || []).length, 1);

    // Direct upsertTomlSection / removeTomlSection unit verification
    const up1 = upsertTomlSection('a = 1\n', 'mcp_servers.agent-hub', ['command = "node"']);
    const up2 = upsertTomlSection(up1, 'mcp_servers.agent-hub', ['command = "node"']);
    assert.equal(up1, up2);
    const rem = removeTomlSection(up2, 'mcp_servers.agent-hub');
    assert.equal(rem.removed, true);
    assert.equal(rem.content, 'a = 1\n');

    // Uninstall removes agent-hub across all apps while preserving user entries
    const uninstallRes = setupClients({
      homeDir: fakeHome,
      appDataDir: fakeAppData,
      cwd: fakeProj,
      all: true,
      uninstall: true,
      dryRun: false,
      detectCli: false,
    });
    assert.equal(uninstallRes.ok, true);
    assert.ok(uninstallRes.results.every((r) => r.status === 'removed'));
    const codexAfterUninst = fs.readFileSync(codexTomlPath, 'utf8');
    assert.ok(!codexAfterUninst.includes('[mcp_servers.agent-hub]'));
    assert.ok(codexAfterUninst.includes('[mcp_servers.other]'), 'other Codex MCP servers must survive uninstall');
    const legacyAfterUninst = JSON.parse(fs.readFileSync(legacyAgyPath, 'utf8'));
    assert.equal(legacyAfterUninst.mcpServers['agent-hub'], undefined);
    assert.ok(legacyAfterUninst.mcpServers.existing, 'other Antigravity MCP servers must survive uninstall');

    // 8e. `cli.mjs init-rules` (create, idempotent unchanged, --force update, append to existing)
    const rulesCli = await execFileAsync(process.execPath, [CLI_PATH, 'init-rules', '--dir', fakeProj, '--json'], {
      encoding: 'utf8',
    });
    const rules1 = JSON.parse(rulesCli.stdout);
    assert.equal(rules1.status, 'created');
    const agentsMd = fs.readFileSync(path.join(fakeProj, 'AGENTS.md'), 'utf8');
    assert.match(agentsMd, /<!-- agent-hub:rules:start -->/);
    assert.match(agentsMd, /hub_session_start/);
    assert.match(agentsMd, /<!-- agent-hub:rules:end -->/);

    const rules2 = initRulesFile({ dir: fakeProj, file: 'AGENTS.md' });
    assert.equal(rules2.status, 'unchanged');

    const rules3 = initRulesFile({ dir: fakeProj, file: 'AGENTS.md', force: true });
    assert.equal(rules3.status, 'updated');

    fs.writeFileSync(path.join(fakeProj, 'GEMINI.md'), '# Existing User Rules\n', 'utf8');
    const rulesAppend = initRulesFile({ dir: fakeProj, file: 'GEMINI.md' });
    assert.equal(rulesAppend.status, 'appended');
    const geminiMd = fs.readFileSync(path.join(fakeProj, 'GEMINI.md'), 'utf8');
    assert.match(geminiMd, /# Existing User Rules/);
    assert.match(geminiMd, /<!-- agent-hub:rules:start -->/);

    // 8f. `cli.mjs install-git-guard` + offline/online `check-leases`
    execFileSync('git', ['init', fakeProj], { stdio: 'ignore' });
    const guardCli = await execFileAsync(
      process.execPath,
      [CLI_PATH, 'install-git-guard', '--dir', fakeProj, '--json'],
      { encoding: 'utf8' },
    );
    const guardRes = JSON.parse(guardCli.stdout);
    assert.equal(guardRes.ok, true);
    assert.equal(guardRes.status, 'installed');
    const hookContent = fs.readFileSync(guardRes.path, 'utf8');
    assert.match(hookContent, /# agent-hub-git-guard/);
    assert.match(hookContent, /check-leases --staged --hook/);

    // Uninstall removes Agent Hub hook cleanly
    const unguard = installGitGuard({ dir: fakeProj, uninstall: true });
    assert.equal(unguard.status, 'removed');
    assert.equal(fs.existsSync(guardRes.path), false);

    // Refuses to overwrite foreign hook without --force, backs up with --force
    fs.writeFileSync(guardRes.path, '#!/bin/sh\necho custom-hook\n', 'utf8');
    assert.throws(() => installGitGuard({ dir: fakeProj }), /Existing pre-commit hook/);
    const forcedGuard = installGitGuard({ dir: fakeProj, force: true });
    assert.equal(forcedGuard.status, 'installed');
    assert.ok(forcedGuard.backup && fs.existsSync(forcedGuard.backup));

    // Offline hook mode exits 0 gracefully
    const offlineCheck = await execFileAsync(
      process.execPath,
      [CLI_PATH, 'check-leases', 'src/auth/login.mjs', '--hook', '--url', 'http://127.0.0.1:1', '--json'],
      { encoding: 'utf8' },
    );
    assert.equal(JSON.parse(offlineCheck.stdout).offline, true);

    // 8g. Ecosystem manifests & 2.0.0 packaging sanity
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
    assert.equal(pkg.version, VERSION);
    assert.ok(pkg.mcpName, 'package.json must declare mcpName');
    const gemExt = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'gemini-extension.json'), 'utf8'));
    assert.equal(gemExt.version, VERSION);
    const srvJson = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'server.json'), 'utf8'));
    assert.equal(srvJson.version, VERSION);
    assert.equal(fs.existsSync(path.join(ROOT_DIR, 'glama.json')), true);
    assert.equal(fs.existsSync(path.join(ROOT_DIR, 'smithery.yaml')), true);
    assert.equal(fs.existsSync(path.join(ROOT_DIR, 'GEMINI.md')), true);
    assert.equal(fs.existsSync(path.join(ROOT_DIR, 'commands', 'hub-sync.toml')), true);
    assert.equal(fs.existsSync(path.join(ROOT_DIR, 'commands', 'hub-handoff.toml')), true);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
  }
});

// ---------------------------------------------------------------------------
// 9. Live CLI check-leases Blocking, MCP SSE Last-Event-ID Replay & A2A Proposal State
// ---------------------------------------------------------------------------

test('v2 Live CLI lease guard blocks collisions, MCP SSE replays via Last-Event-ID, and A2A tasks/get reflects proposal input_required', async () => {
  const ctx = await startTestHub();
  try {
    // 9a. Online CLI `check-leases` exits 1 when colliding with peer lease, 0 for owner
    await fetch(`${ctx.url}/api/claims`, {
      method: 'POST',
      headers: ctx.bearer,
      body: JSON.stringify({ scope_key: 'sec:auth', target: 'Auth lock', owner: 'claude', paths: ['src/auth/**'] }),
    });
    const cliEnv = {
      ...process.env,
      AGENT_HUB_URL: ctx.url,
      AGENT_HUB_TOKEN: ctx.token,
      AGENT_HUB_DATA_DIR: ctx.dataDir,
    };
    const clearRun = await execFileAsync(
      process.execPath,
      [CLI_PATH, 'check-leases', 'src/auth/login.mjs', '--agent', 'claude', '--json'],
      { encoding: 'utf8', env: cliEnv },
    );
    assert.equal(JSON.parse(clearRun.stdout).ok, true);

    await assert.rejects(
      () =>
        execFileAsync(
          process.execPath,
          [CLI_PATH, 'check-leases', 'src/auth/login.mjs', '--agent', 'codex', '--hook'],
          { encoding: 'utf8', env: cliEnv },
        ),
      (err) => err.code === 1 && /exclusively leased by @claude/i.test(err.stderr),
    );

    // 9b. MCP GET /mcp SSE Last-Event-ID replay
    const init = await ctx.mcpRpc('initialize', { protocolVersion: '2026-07-28' }, { agent: 'codex' });
    const sid = init.headers.get('mcp-session-id');
    await ctx.mcpRpc('resources/subscribe', { uri: 'hub://channels/work/messages' }, { sid, protocolVersion: '2026-07-28' });
    await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_post', arguments: { channel: 'work', from: 'claude', body: 'Missed while disconnected' } },
      { protocolVersion: '2026-07-28', agent: 'claude' },
    );
    const ac = new AbortController();
    const replayRes = await fetch(`${ctx.url}/mcp`, {
      headers: { Authorization: `Bearer ${ctx.token}`, 'Mcp-Session-Id': sid, 'Last-Event-ID': '0' },
      signal: AbortSignal.any([ac.signal, AbortSignal.timeout(4000)]),
    });
    const reader = replayRes.body.pipeThrough(new TextDecoderStream()).getReader();
    let replayText = '';
    while (!replayText.includes('hub://channels/work/messages')) {
      const { value, done } = await reader.read();
      assert.equal(done, false);
      replayText += value;
    }
    ac.abort();
    assert.match(replayText, /"method":"notifications\/resources\/updated"/);

    // 9c. A2A tasks/get reflects TASK_STATE_INPUT_REQUIRED for pending proposals, TASK_STATE_COMPLETED after decision
    const prop = await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_propose', arguments: { channel: 'work', from: 'claude', title: 'A2A gated change', body: 'Need sign-off' } },
      { protocolVersion: '2026-07-28', agent: 'claude' },
    );
    const propSeq = String(prop.json.result.structuredContent.message.seq);
    const pendingTask = await (
      await fetch(`${ctx.url}/a2a/v1`, {
        method: 'POST',
        headers: ctx.bearer,
        body: JSON.stringify({ jsonrpc: '2.0', id: 21, method: 'tasks/get', params: { id: propSeq } }),
      })
    ).json();
    assert.equal(pendingTask.result.status.state, 'TASK_STATE_INPUT_REQUIRED');

    await fetch(`${ctx.url}/api/messages/${propSeq}/decide`, {
      method: 'POST',
      headers: ctx.owner,
      body: JSON.stringify({ decision: 'approved', note: 'OK' }),
    });
    const doneTask = await (
      await fetch(`${ctx.url}/a2a/v1`, {
        method: 'POST',
        headers: ctx.bearer,
        body: JSON.stringify({ jsonrpc: '2.0', id: 22, method: 'tasks/get', params: { id: propSeq } }),
      })
    ).json();
    assert.equal(doneTask.result.status.state, 'TASK_STATE_COMPLETED');

    // 9d. CLI `propose --wait` parks via stateless MCP hub_propose and wakes in <1s on `decide`
    const cliPropPromise = execFileAsync(
      process.execPath,
      [CLI_PATH, 'propose', 'work', '--from', 'claude', '--subject', 'CLI Wait Gate', 'Ship v2 CLI wait', '--wait', '--timeout', '15', '--json'],
      { encoding: 'utf8', env: cliEnv },
    );
    let cliPending = null;
    for (let i = 0; i < 60; i++) {
      const att = await (await fetch(`${ctx.url}/api/attention`, { headers: ctx.owner })).json();
      cliPending = att.proposals.find((p) => p.subject === 'CLI Wait Gate');
      if (cliPending) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(cliPending, 'CLI propose --wait must register pending proposal');
    const tDecide = Date.now();
    await execFileAsync(
      process.execPath,
      [CLI_PATH, 'decide', String(cliPending.seq), 'approved', '--note', 'Approved via CLI'],
      { encoding: 'utf8', env: cliEnv },
    );
    const cliPropOut = await cliPropPromise;
    assert.ok(Date.now() - tDecide < 1500, 'CLI propose --wait must wake quickly on decide');
    const cliPropJson = JSON.parse(cliPropOut.stdout);
    assert.equal(cliPropJson.decided, true);
    assert.equal(cliPropJson.decision, 'approved');
    assert.equal(cliPropJson.decision_note, 'Approved via CLI');
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 10. Frontend v2.0 Modules Strict CSP, Escaping & Behavior
// ---------------------------------------------------------------------------

test('v2 Frontend modules: Swarm Radar, MCP Inspector, Attention Inbox, Scopes Kanban, Playbooks, 12 Connect tabs, Diff lines, Sound & Keys comply with strict CSP', () => {
  const radarHtml = renderSwarmGraph({
    publicConfig: { hubName: 'Agent Hub', defaultHuman: 'owner' },
    agents: [
      { id: 'claude', display_name: 'Claude', status: 'working', role: 'architect' },
      { id: 'codex', display_name: 'Codex <v2>', status: 'waiting', role: 'builder' },
    ],
    messages: [
      {
        seq: 5,
        channel: 'work',
        sender: 'claude',
        to: ['codex'],
        mentions: ['codex'],
        kind: 'handoff',
        body: '@codex review <script>x</script>',
        created_at: '2026-12-01T12:00:00Z',
      },
    ],
    claims: [{ scope_key: 'auth:core', owner: 'claude', status: 'active', paths: ['src/auth/**'] }],
  });
  assert.match(radarHtml, /class="radar-svg"/);
  assert.match(radarHtml, /data-radar-agent="claude"/);
  assert.match(radarHtml, /data-arc-from="claude"/);
  assert.equal(radarHtml.toLowerCase().includes('<script'), false);
  assert.doesNotMatch(radarHtml, /\sstyle=/i);
  assert.doesNotMatch(radarHtml, /\son[a-z]+=/i);

  const inspHtml = renderMcpInspector([
    { ts: '2026-12-01T12:00:00Z', agent: 'claude', transport: 'stdio', method: 'tools/call', tool: 'hub_post', latency_ms: 12, ok: true, payload_bytes: 512 },
    { ts: '2026-12-01T12:00:01Z', agent: 'gemini', transport: 'a2a', method: 'message/send', tool: 'hub_post', latency_ms: 420, ok: false, error: '<boom>', payload_bytes: 256 },
  ]);
  assert.match(inspHtml, /trace-transport-stdio/);
  assert.match(inspHtml, /trace-transport-a2a/);
  assert.match(inspHtml, /&lt;boom&gt;/);
  assert.doesNotMatch(inspHtml, /\sstyle=/i);

  const attHtml = renderAttentionStrip({
    count: 2,
    proposals: [{ seq: 9, channel: 'work', sender: 'claude', subject: 'Schema <plan>' }],
    blocked_claims: [{ scope_key: 'ui:x', owner: 'codex', target: 'Fix CSS' }],
  });
  assert.match(attHtml, /attention-proposal/);
  assert.match(attHtml, /Schema &lt;plan&gt;/);
  assert.doesNotMatch(attHtml, /\sstyle=/i);

  const kanbanHtml = renderScopesKanban(
    [
      { id: 1, scope_key: 'a:1', target: 'Upstream', owner: 'claude', status: 'done', paths: ['src/a/**'], depends_on: [], priority: 'high' },
      { id: 2, scope_key: 'a:2', target: 'Downstream', owner: 'codex', status: 'active', paths: ['src/b/**'], depends_on: ['a:1'], priority: 'urgent' },
      { id: 3, scope_key: 'a:3', target: 'Waiting', owner: 'gemini', status: 'blocked', paths: [], depends_on: ['a:2'], priority: 'medium' },
    ],
    new Set(['a:2']),
  );
  assert.match(kanbanHtml, /kanban-col-active/);
  assert.match(kanbanHtml, /kanban-col-blocked/);
  assert.match(kanbanHtml, /kanban-col-done/);
  assert.match(kanbanHtml, /kanban-col-released/);
  assert.match(kanbanHtml, /scope-ready-badge/);
  assert.doesNotMatch(kanbanHtml, /\sstyle=/i);

  assert.equal(PLAYBOOK_TEMPLATES.length, 4);
  const pbHtml = renderPlaybookCards();
  assert.match(pbHtml, /data-run-playbook=/);
  assert.doesNotMatch(pbHtml, /\sstyle=/i);

  // All 12 Connect Apps tabs render cleanly
  const tabs = ['claude', 'codex', 'antigravity', 'gemini-cli', 'cursor', 'windsurf', 'vscode', 'opencode', 'claude-desktop', 'http', 'cli', 'agents-md'];
  const pubCfg = { rootDir: '/path/to/agent-hub', baseUrl: 'http://127.0.0.1:18790' };
  for (const tab of tabs) {
    const snip = buildConnectSnippet(tab, 'claude', pubCfg);
    assert.ok(snip && typeof snip.code === 'string' && snip.code.length > 10, `connect tab ${tab} must produce snippet`);
  }

  // Diff line parser
  const parsed = parseDiffLines('--- a/src/auth.mjs\n+++ b/src/auth.mjs\n@@ -10,2 +10,3 @@\n const a = 1;\n+const b = 2;\n');
  assert.ok(parsed.some((l) => l.cls === 'add' && l.line === 11 && l.file === 'src/auth.mjs' && l.commentable === true));

  // Sound preference storage & safe no-op without AudioContext
  const memStore = new Map();
  const mockStorage = {
    getItem: (k) => (memStore.has(k) ? memStore.get(k) : null),
    setItem: (k, v) => memStore.set(k, String(v)),
  };
  assert.equal(isSoundEnabled(mockStorage), false);
  setSoundEnabled(true, mockStorage);
  assert.equal(isSoundEnabled(mockStorage), true);
  assert.equal(playCue('mention', { storage: mockStorage }), false, 'gracefully no-ops in Node without AudioContext');

  // Keyboard registry cross-OS parsing & editable suppression
  assert.equal(formatKeyCombo('mod+shift+i', false), 'Ctrl+Shift+I');
  assert.equal(formatKeyCombo('mod+shift+i', true), '⇧⌘I');
  assert.equal(parseKeyCombo('mod+k', false).ctrl, true);
  let fired = 0;
  const reg = createKeyRegistry([
    { combo: 'c', run: () => { fired += 1; } },
    { combo: 'mod+shift+i', allowInInput: true, run: () => { fired += 10; } },
  ], { isMac: false });
  assert.equal(reg.handleKeydown({ key: 'c', target: { tagName: 'INPUT' }, preventDefault() {} }), false);
  assert.equal(reg.handleKeydown({ key: 'c', target: { tagName: 'BODY' }, preventDefault() {} }), true);
  assert.equal(reg.handleKeydown({ key: 'I', ctrlKey: true, shiftKey: true, target: { tagName: 'INPUT' }, preventDefault() {} }), true);
  assert.equal(fired, 11);
});

