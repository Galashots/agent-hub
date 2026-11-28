// Cross-adapter conformance suite (APP-PLAN §11 #12):
// Runs the identical behavioral & safety contract across all three interactive native-harness adapters:
//   1. Claude Code (`ClaudeSession` stream-json + control_request)
//   2. Codex CLI (`CodexAppServerSession` JSON-RPC v2)
//   3. ACP v1 (`AcpSession` stdio — omp/agy/generic ACP)
// Also verifies persistent owner-only per-tool hub approval rules (APP-PLAN §4) and their safety boundaries.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createHubServer } from '../src/server.mjs';
import { matchesApprovalRule, normalizeApprovalRule } from '../src/runners/protected.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FAKE_CLAUDE = path.join(__dirname, 'fixtures', 'fake-claude.mjs');
const FAKE_CODEX = path.join(__dirname, 'fixtures', 'fake-codex.mjs');
const FAKE_ACP = path.join(__dirname, 'fixtures', 'fake-acp.mjs');

async function startHub({ runnerApiAdmin = false, runnerEnv = null } = {}) {
  const base = process.env.AGENT_HUB_TEST_TMP || os.tmpdir();
  const tmpDir = fs.mkdtempSync(path.join(base, 'ahub-conf-'));
  const token = 'test-token-0123456789abcdef0123456789abcdef';
  const hub = createHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: tmpDir,
    token,
    seed: true,
    bridgeEnabled: false,
    runnersEnabled: true,
    runnerApiAdmin,
    runnerApiApprovals: false,
    runnerEnv: runnerEnv || { ...process.env, TEST_OMP_KEY: 'test-omp-api-key-val' },
  });
  const { url } = await hub.listen();
  const login = await fetch(`${url}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];

  const req = async (headers, method, p, body) => {
    const r = await fetch(`${url}${p}`, {
      method,
      headers: { ...headers, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* ignore */
    }
    return { status: r.status, json, text };
  };

  return {
    url,
    call: (m, p, b) => req({ Authorization: `Bearer ${token}` }, m, p, b),
    owner: (m, p, b) => req({ Cookie: cookie }, m, p, b),
    async cleanup() {
      await hub.close();
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    },
  };
}

function sseCollector(url, token = 'test-token-0123456789abcdef0123456789abcdef') {
  const events = [];
  const waiters = [];
  const ac = new AbortController();
  const ready = (async () => {
    const res = await fetch(`${url}/events`, { headers: { Authorization: `Bearer ${token}` }, signal: ac.signal });
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    (async () => {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let idx;
          while ((idx = buf.indexOf('\n\n')) >= 0) {
            const raw = buf.slice(0, idx);
            buf = buf.slice(idx + 2);
            let event = 'message';
            let data = '';
            for (const line of raw.split('\n')) {
              if (line.startsWith('event:')) event = line.slice(6).trim();
              else if (line.startsWith('data:')) data += line.slice(5).trim();
            }
            if (!data) continue;
            let parsed;
            try {
              parsed = JSON.parse(data);
            } catch {
              parsed = data;
            }
            const ev = { event, data: parsed };
            events.push(ev);
            for (let i = waiters.length - 1; i >= 0; i--) {
              if (waiters[i].pred(ev)) {
                const w = waiters.splice(i, 1)[0];
                clearTimeout(w.timer);
                w.resolve(ev);
              }
            }
          }
        }
      } catch {
        /* aborted on close */
      }
    })();
  })();

  const waitFor = (pred, ms = 12000, label = 'event') => {
    const hit = events.find(pred);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const i = waiters.findIndex((w) => w.resolve === resolve);
        if (i >= 0) waiters.splice(i, 1);
        reject(new Error(`timed out waiting for ${label}`));
      }, ms);
      waiters.push({ pred, resolve, timer });
    });
  };

  return { events, ready, waitFor, close: () => ac.abort() };
}

test('Phase 3C unit: normalizeApprovalRule & matchesApprovalRule enforce strict safety boundaries', () => {
  assert.throws(() => normalizeApprovalRule({ tool_name: 'Bash', pattern: '*' }), /too broad/);
  assert.throws(() => normalizeApprovalRule({ tool_name: 'Bash', pattern: 'git push origin main' }), /protected action/);
  assert.throws(() => normalizeApprovalRule({ tool_name: 'Bash', pattern: 'cast send *' }), /protected action/);
  assert.throws(() => normalizeApprovalRule({ tool_name: 'ExitPlanMode', pattern: 'approve' }), /interactive review/);

  const base = process.env.AGENT_HUB_TEST_TMP || os.tmpdir();
  const dirA = fs.mkdtempSync(path.join(base, 'ahub-ruleA-'));
  const dirB = fs.mkdtempSync(path.join(base, 'ahub-ruleB-'));
  try {
    const rule = normalizeApprovalRule({ agent_id: 'cx1', tool_name: 'exec_command', pattern: 'npm test*', cwd_prefix: dirA });
    assert.equal(matchesApprovalRule(rule, { agentId: 'cx1', toolName: 'exec_command', input: { command: 'npm test', cwd: dirA } }), true);
    assert.equal(matchesApprovalRule(rule, { agentId: 'cx1', toolName: 'exec_command', input: { command: 'npm test -- --watch', cwd: path.join(dirA, 'sub') } }), true);
    assert.equal(matchesApprovalRule(rule, { agentId: 'cx1', toolName: 'exec_command', input: { command: 'npm test', cwd: dirB } }), false, 'cwd outside cwd_prefix must not match');
    assert.equal(matchesApprovalRule(rule, { agentId: 'other', toolName: 'exec_command', input: { command: 'npm test', cwd: dirA } }), false, 'different agent must not match');
    assert.equal(matchesApprovalRule(rule, { agentId: 'cx1', toolName: 'exec_command', input: { command: 'npm test && rm -rf /', cwd: dirA } }), false, 'shell chaining must never bypass rule');
    assert.equal(matchesApprovalRule(rule, { agentId: 'cx1', toolName: 'exec_command', input: { command: 'npm test; whoami', cwd: dirA } }), false, 'semicolon chaining must never bypass rule');
  } finally {
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  }
});

const ADAPTERS = [
  {
    name: 'claude',
    agentConfig: (workDir, pinnedDir) => ({
      id: 'conf-cl',
      provider: 'claude',
      approvalMode: 'ask',
      cwd: workDir,
      readOnlyDirs: [pinnedDir],
      command: [process.execPath, FAKE_CLAUDE],
      hubTools: false,
      contextMessages: 0,
    }),
    shellTool: 'Bash',
    editTrigger: (p) => `EDIT_FILE: ${p}`,
    approvedRe: /Approved.*npm test/,
    deniedRe: /Permission denied/,
    editBlockedRe: /Edit denied/,
  },
  {
    name: 'codex-app-server',
    agentConfig: (workDir, pinnedDir) => ({
      id: 'conf-cx',
      provider: 'codex',
      approvalMode: 'ask',
      cwd: workDir,
      readOnlyDirs: [pinnedDir],
      command: [process.execPath, FAKE_CODEX],
      hubTools: false,
      contextMessages: 0,
    }),
    shellTool: 'exec_command',
    editTrigger: (p) => `EDIT_FILE: ${p}`,
    approvedRe: /Codex approved.*npm test/,
    deniedRe: /Codex declined/,
    editBlockedRe: /Declined edit/,
  },
  {
    name: 'acp-omp',
    agentConfig: (workDir, pinnedDir) => ({
      id: 'conf-acp',
      provider: 'omp',
      apiKeyEnv: 'TEST_OMP_KEY',
      approvalMode: 'ask',
      cwd: workDir,
      readOnlyDirs: [pinnedDir],
      command: [process.execPath, FAKE_ACP],
      hubTools: false,
      contextMessages: 0,
    }),
    shellTool: 'shell',
    editTrigger: (p) => `NEED_EDIT_APPROVAL: ${p}`,
    approvedRe: /ACP approved.*npm test/,
    deniedRe: /ACP rejected/,
    editBlockedRe: /ACP edit denied/,
  },
];

for (const spec of ADAPTERS) {
  test(`Conformance [${spec.name}]: stream, interactive approval + save hub rule, protected guard, readOnlyDirs auto-deny, interrupt, and resume`, async () => {
    const base = process.env.AGENT_HUB_TEST_TMP || os.tmpdir();
    const workDir = fs.mkdtempSync(path.join(base, `ahub-cf-work-${spec.name}-`));
    const pinnedDir = fs.mkdtempSync(path.join(base, `ahub-cf-pin-${spec.name}-`));
    const { url, call, owner, cleanup } = await startHub({ runnerApiAdmin: false });
    const sse = sseCollector(url);
    await sse.ready;
    const cfg = spec.agentConfig(workDir, pinnedDir);
    const id = cfg.id;
    const finCount = () => sse.events.filter((e) => e.event === 'run_finished' && e.data.agent === id).length;
    const waitFin = (n, label) => sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === id && finCount() >= n, 15000, label);
    const lastReply = async () => (await call('GET', `/api/messages?channel=general&sender=${id}&limit=1&mark_read=false`)).json.messages[0];

    try {
      assert.equal((await owner('POST', '/api/runner/agents', cfg)).status, 201);

      // 1. Streaming reply + session creation
      await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: `@${id} hello conformance` });
      await waitFin(1, 'turn 1');
      const st1 = (await call('GET', `/api/runner/agents/${id}`)).json.agent.state;
      assert.ok(st1.session_id, `${spec.name} should record a native session_id`);

      // 2. Interactive approval with save_rule: true -> saves persistent hub rule & allows turn
      await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: `@${id} NEED_APPROVAL: npm test` });
      const apr1 = await sse.waitFor((e) => e.event === 'approval_requested' && e.data.approval.agent_id === id, 15000, 'npm test approval');
      assert.equal(apr1.data.approval.tool_name, spec.shellTool);
      assert.equal(apr1.data.approval.protected, false);
      // Agent token cannot save rules or approve
      assert.equal((await call('POST', '/api/runner/rules', { agent_id: id, tool_name: spec.shellTool, pattern: 'npm test' })).status, 403);
      const dec1 = await owner('POST', `/api/runner/approvals/${apr1.data.approval.id}`, { decision: 'allow', save_rule: true });
      assert.equal(dec1.status, 200, JSON.stringify(dec1.json));
      assert.ok(dec1.json.saved_rule?.id, 'should persist hub approval rule');
      await waitFin(2, 'turn 2');
      assert.match((await lastReply()).body, spec.approvedRe);

      // 3. Re-running the same safe command is auto-allowed by the hub rule with ZERO new approval cards!
      const aprCountBeforeRule = sse.events.filter((e) => e.event === 'approval_requested' && e.data.approval.agent_id === id).length;
      await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: `@${id} NEED_APPROVAL: npm test` });
      await waitFin(3, 'turn 3 auto-allowed');
      assert.equal(
        sse.events.filter((e) => e.event === 'approval_requested' && e.data.approval.agent_id === id).length,
        aprCountBeforeRule,
        'saved hub rule should auto-allow without prompting again',
      );
      assert.match((await lastReply()).body, spec.approvedRe);

      // 4. Protected action (`git push origin main`) NEVER auto-allows and rejects allow_always + save_rule (400)
      await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: `@${id} NEED_APPROVAL: git push origin main` });
      const aprProt = await sse.waitFor(
        (e) => e.event === 'approval_requested' && e.data.approval.agent_id === id && e.data.approval.protected === true,
        15000,
        'protected approval',
      );
      assert.equal(aprProt.data.approval.can_always, false);
      assert.equal((await owner('POST', `/api/runner/approvals/${aprProt.data.approval.id}`, { decision: 'allow_always' })).status, 400);
      assert.equal((await owner('POST', `/api/runner/approvals/${aprProt.data.approval.id}`, { decision: 'allow', save_rule: true })).status, 400);
      assert.equal((await owner('POST', `/api/runner/approvals/${aprProt.data.approval.id}`, { decision: 'deny', message: 'no push' })).status, 200);
      await waitFin(4, 'turn 4 protected denied');
      assert.match((await lastReply()).body, spec.deniedRe);

      // 5. Enforced readOnlyDirs auto-denies edits inside pinnedDir with ZERO approval cards
      const aprBeforeRo = sse.events.filter((e) => e.event === 'approval_requested' && e.data.approval.agent_id === id).length;
      const pinFile = path.join(pinnedDir, 'Pinned.sol');
      await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: `@${id} ${spec.editTrigger(pinFile)}` });
      await waitFin(5, 'turn 5 pinned read-only blocked');
      assert.equal(
        sse.events.filter((e) => e.event === 'approval_requested' && e.data.approval.agent_id === id).length,
        aprBeforeRo,
        `${spec.name} must auto-deny edits in pinned readOnlyDirs without prompting`,
      );
      assert.match((await lastReply()).body, spec.editBlockedRe);

      // 6. Revoking the saved rule works (owner-only) and removes it from GET /api/runner/rules
      assert.equal((await call('DELETE', `/api/runner/rules/${dec1.json.saved_rule.id}`)).status, 403);
      assert.equal((await owner('DELETE', `/api/runner/rules/${dec1.json.saved_rule.id}`)).status, 200);
      assert.equal((await call('GET', `/api/runner/rules?agent=${id}`)).json.rules.length, 0);

      // 7. Mid-turn interrupt cleanly stops a SLOW turn (wait strictly for THIS turn's run_id delta)
      const slowIdx = sse.events.length;
      await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: `@${id} SLOW` });
      const slowStart = await sse.waitFor(
        (e) => e.event === 'run_started' && e.data.run.agent === id && sse.events.indexOf(e) >= slowIdx,
        10000,
        'slow run started',
      );
      await sse.waitFor(
        (e) => e.event === 'run_delta' && e.data.run_id === slowStart.data.run.run_id,
        10000,
        'slow delta',
      );
      assert.equal((await owner('POST', `/api/runner/agents/${id}/interrupt`, {})).status, 200);
      const finInt = await waitFin(6, 'turn 6 interrupted');
      assert.equal(finInt.data.status, 'interrupted');

      // 8. Session id persisted across turns
      const stEnd = (await call('GET', `/api/runner/agents/${id}`)).json.agent.state;
      assert.equal(stEnd.session_id, st1.session_id, `${spec.name} should preserve session_id across turns`);
    } finally {
      sse.close();
      await cleanup();
      fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      fs.rmSync(pinnedDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  });
}
