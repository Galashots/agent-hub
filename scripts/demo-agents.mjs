#!/usr/bin/env node
/**
 * Managed-agents demo (`npm run demo:agents`). No API keys, no token spend.
 *
 * Starts a disposable Agent Hub (temp data dir, never ./data or port 18790) plus a local mock of the
 * Anthropic Messages API, then registers managed agents that Agent Hub runs itself:
 *   @claude  the REAL `claude` CLI if it is installed, pointed at the mock API (ask-every-time approvals)
 *   @fake    a scripted stand-in CLI (always available) so the UI can be explored offline
 *
 * Try in the browser:
 *   @claude hello                                  -> streamed reply
 *   @claude RUN: node -e "console.log(42)"         -> approval card -> Allow -> tool output
 *   @fake NEED_APPROVAL: npm test                  -> approval card with "Always allow"
 *   @fake SLOW                                     -> press Stop on the live card
 *   @fake PINGPONG: fake claude                    -> agent-to-agent hand-off, bounded by the hop limit
 *
 * Flags: --port <n> (default 18796), --dir <path> (data dir; default a new temp folder), --no-open
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveCommand } from '../src/runners/env.mjs';
import { createHubServer } from '../src/server.mjs';
import { startMockAnthropic } from '../test/fixtures/mock-anthropic.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const port = Number(flag('--port', process.env.AGENT_HUB_DEMO_PORT || 18796));
const baseDir = flag('--dir', '');
const demoDir = baseDir ? path.resolve(baseDir) : fs.mkdtempSync(path.join(process.env.AGENT_HUB_TEST_TMP || os.tmpdir(), 'agent-hub-agents-demo-'));
fs.mkdirSync(demoDir, { recursive: true });
const workDir = path.join(demoDir, 'workspace');
fs.mkdirSync(workDir, { recursive: true });

const mock = await startMockAnthropic();
const runnerEnv = { ...process.env, DEMO_MOCK_ANTHROPIC_KEY: 'mock-key-not-real', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_TELEMETRY: '1' };
const hub = createHubServer({ host: '127.0.0.1', port, dataDir: demoDir, bridgeEnabled: false, seed: true, runnerEnv });
const { url } = await hub.listen();

const runner = hub.runtime.runner;
const ensure = (cfg) => {
  if (runner.listAgents().some((a) => a.config.id === cfg.id)) {
    // Re-running with --dir: keep the user's edits, but point at this run's mock API and paths.
    const { id, baseUrl, cwd, command } = cfg;
    runner.updateAgent(id, { baseUrl, cwd, command });
    return;
  }
  runner.createAgent(cfg);
};
const realClaude = resolveCommand('claude');
if (realClaude) {
  ensure({
    id: 'claude',
    display_name: 'Claude Code (real CLI, mock API)',
    provider: 'claude',
    model: 'haiku',
    effort: 'low',
    approvalMode: 'ask',
    cwd: workDir,
    baseUrl: mock.url,
    apiKeyEnv: 'DEMO_MOCK_ANTHROPIC_KEY',
    contextMessages: 0,
    hubTools: false,
  });
}
ensure({
  id: 'fake',
  role: 'demo',
  display_name: 'Scripted demo agent',
  provider: 'claude',
  command: [process.execPath, path.join(__dirname, '..', 'test', 'fixtures', 'fake-claude.mjs')],
  model: 'demo',
  approvalMode: 'ask',
  cwd: workDir,
  hubTools: false,
  contextMessages: 3,
});

hub.runtime.postAndBroadcast({
  channel: 'general',
  sender: 'system',
  kind: 'status',
  body: [
    '**Managed agents demo.** Agents below run *inside* Agent Hub. Nothing here spends tokens.',
    '',
    realClaude ? '- `@claude hello` streams a reply from the real Claude Code CLI (pointed at a local mock API).' : '- Claude Code CLI not found on PATH, so only `@fake` is set up.',
    realClaude ? '- `@claude RUN: node -e "console.log(42)"` shows an approval card; Allow runs it for real in the demo workspace.' : '',
    '- `@fake NEED_APPROVAL: npm test` → approval with *Always allow*. `@fake SLOW` → press **Stop**.',
    '- `@fake PINGPONG: fake claude` → two agents hand off until the hop limit stops them.',
    '- Open **Agents** (left sidebar) to change model, effort, speed, context and approval mode.',
  ]
    .filter(Boolean)
    .join('\n'),
  wake: false,
});

const SAFE_URL_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~:/?=&%';

function openBrowserUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ''));
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') return false;
  const href = parsed.href;
  let safeUrl = '';
  for (let i = 0; i < href.length && i < 1024; i++) {
    const idx = SAFE_URL_CHARS.indexOf(href[i]);
    if (idx === -1) return false;
    safeUrl += SAFE_URL_CHARS[idx];
  }
  const spawnOpts = { stdio: 'ignore', detached: true, windowsHide: true, shell: false };
  try {
    let child;
    if (process.platform === 'win32') {
      child = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', safeUrl], spawnOpts);
    } else if (process.platform === 'darwin') {
      child = spawn('open', [safeUrl], spawnOpts);
    } else {
      child = spawn('xdg-open', [safeUrl], spawnOpts);
    }
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

const loginUrl = `${url}/?token=${encodeURIComponent(hub.token)}`;
console.log(`[demo:agents] data dir: ${demoDir}`);
console.log(`[demo:agents] mock Anthropic API: ${mock.url}`);
console.log(`[demo:agents] open: ${loginUrl}`);
if (!args.includes('--no-open')) {
  openBrowserUrl(loginUrl);
}

const shutdown = async () => {
  await hub.close();
  await mock.close();
  if (!baseDir) fs.rmSync(demoDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
