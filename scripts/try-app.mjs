#!/usr/bin/env node
// Helpers for start-app.ps1 (try the new build next to the live hub, on a copy of its data).
//
//   node scripts/try-app.mjs snapshot --from <live data dir> --to <test data dir> --port <test port>
//     Copies the live database with SQLite's online backup API (the live file is opened read-only; the
//     live hub keeps running and is never written to), plus its hub.config.json with the file-bus bridge
//     and the webhook removed, so the test copy cannot wake or message anything outside itself.
//     The live secret.token is not copied: the test copy gets its own token.
//
//   node scripts/try-app.mjs agents --url <test hub url> --data-dir <test data dir> --work <folder>
//     Signs in as the owner with the test copy's own token and creates one managed agent per agent CLI
//     found on PATH (try-claude, try-codex, try-agy), working in <folder>. Existing ones are left alone.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';

const [cmd, ...rest] = process.argv.slice(2);
const flag = (name) => {
  const i = rest.indexOf(name);
  return i >= 0 ? rest[i + 1] : undefined;
};
const fail = (msg) => {
  console.error(`try-app: ${msg}`);
  process.exit(1);
};

const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const inside = (child, parent) => {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

async function snapshot() {
  const from = flag('--from');
  const to = flag('--to');
  const port = Number(flag('--port') || 18791);
  if (!from || !to) fail('usage: snapshot --from <live data dir> --to <test data dir> --port <port>');
  if (same(from, to) || inside(to, from)) fail(`the test data dir must be outside the live data dir (${from})`);
  const liveDb = path.join(from, 'hub.sqlite');
  if (!fs.existsSync(liveDb)) fail(`no database at ${liveDb}`);
  fs.mkdirSync(to, { recursive: true });
  const dest = path.join(to, 'hub.sqlite');
  if (fs.existsSync(dest)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    for (const ext of ['', '-wal', '-shm']) {
      if (fs.existsSync(dest + ext)) fs.renameSync(dest + ext, `${dest}${ext}.bak-${stamp}`);
    }
    console.log(`previous test copy kept as hub.sqlite.bak-${stamp}`);
  }
  const t0 = Date.now();
  const src = new DatabaseSync(liveDb, { readOnly: true });
  const tmp = `${dest}.partial`;
  fs.rmSync(tmp, { force: true });
  const pages = await backup(src, tmp);
  src.close();
  fs.renameSync(tmp, dest);
  const check = new DatabaseSync(dest, { readOnly: true });
  const msgs = check.prepare('SELECT COUNT(*) AS c, MAX(seq) AS s FROM messages').get();
  check.close();
  console.log(`copied ${liveDb} -> ${dest}: ${pages} pages, ${msgs.c} messages (latest #${msgs.s}) in ${Date.now() - t0} ms`);

  // Config: same names and aliases as the live hub; no bridge, no webhook, the test port.
  let cfg = {};
  const liveCfg = path.join(from, 'hub.config.json');
  if (fs.existsSync(liveCfg)) cfg = JSON.parse(fs.readFileSync(liveCfg, 'utf8'));
  delete cfg.webhook;
  cfg.bridge = { enabled: false };
  cfg.port = port;
  cfg.host = '127.0.0.1';
  cfg.hubName = `${cfg.hubName || 'Agent Hub'} (test copy)`;
  fs.writeFileSync(path.join(to, 'hub.config.json'), `${JSON.stringify(cfg, null, 2)}\n`, 'utf8');
  console.log(`config: ${path.join(to, 'hub.config.json')} (bridge off, webhook removed, port ${port})`);
}

const LOOPBACK_HOST_LITERALS = new Map([
  ['127.0.0.1', '127.0.0.1'],
  ['localhost', 'localhost'],
  ['::1', '[::1]'],
  ['[::1]', '[::1]'],
]);
const TOKEN_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._~+/=-';

function stripTrailingSlashes(raw) {
  const s = String(raw || '');
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 47) end -= 1;
  return end === s.length ? s : s.slice(0, end);
}

function sanitizeAuthToken(raw) {
  const s = String(raw || '').trim();
  if (s.length < 1 || s.length > 512) return '';
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const idx = TOKEN_ALPHABET.indexOf(s[i]);
    if (idx === -1) return '';
    out += TOKEN_ALPHABET[idx];
  }
  return out;
}

function buildValidatedLoopbackUrl(rawUrl) {
  const candidate = stripTrailingSlashes(String(rawUrl || 'http://127.0.0.1:18791').trim());
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    fail(`invalid --url: ${candidate}`);
  }
  if (parsed.protocol !== 'http:' || parsed.username || parsed.password) {
    fail('only local http:// loopback URLs are allowed for try-app');
  }
  const hostKey = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const safeHost = LOOPBACK_HOST_LITERALS.get(hostKey);
  if (!safeHost) {
    fail(`refusing non-loopback host '${parsed.hostname}'; agents are only created on the local test copy`);
  }
  const portNum = parsed.port ? Number.parseInt(parsed.port, 10) : 80;
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    fail(`invalid port in --url: ${candidate}`);
  }
  if (portNum === 18790) {
    fail('18790 is the live hub; agents are only created on the test copy');
  }
  return `http://${safeHost}:${portNum}`;
}

async function agents() {
  const baseUrl = buildValidatedLoopbackUrl(flag('--url') || 'http://127.0.0.1:18791');
  const dataDir = flag('--data-dir');
  const work = flag('--work');
  if (!dataDir || !work) fail('usage: agents --url <url> --data-dir <test data dir> --work <folder>');
  const token = sanitizeAuthToken(fs.readFileSync(path.join(dataDir, 'secret.token'), 'utf8'));
  if (!token) fail('secret.token is empty or contains invalid characters');
  fs.mkdirSync(work, { recursive: true });
  const login = await fetch(`${baseUrl}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
  if (!login.ok) fail(`owner sign-in failed: ${login.status}`);
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
  const api = async (method, p, body) => {
    const res = await fetch(`${baseUrl}${p}`, { method, headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  const { json: prov } = await api('GET', '/api/runner/providers?refresh=true');
  const have = new Set(((await api('GET', '/api/runner/agents')).json.agents || []).map((a) => a.config.id));
  const plans = [
    { provider: 'claude', id: 'try-claude', role: 'claude' },
    { provider: 'codex', id: 'try-codex', role: 'codex' },
    { provider: 'antigravity', id: 'try-agy', role: 'agy' },
  ];
  for (const p of plans) {
    const d = (prov.providers || []).find((x) => x.id === p.provider);
    if (!d?.detected?.found) {
      console.log(`- ${p.id}: skipped, ${d?.label || p.provider} not found on PATH`);
      continue;
    }
    if (have.has(p.id)) {
      console.log(`- ${p.id}: already there`);
      continue;
    }
    if (p.provider === 'antigravity') {
      // Google: wrapping agy in other applications is not supported on consumer plans (docs/APP-PLAN.md §12.1).
      console.log(`- ${p.id}: not created. Google does not support running agy inside other apps on consumer plans (https://antigravity.google/docs/faq/). If agy is signed in with your own Google Cloud project or Gemini Enterprise, add it in Agents and pick that account; or use the "Gemini API" model with your own key.`);
      continue;
    }
    // Defaults on purpose: asking/read-only/plan approval mode, own MCP servers off, a scratch folder.
    const r = await api('POST', '/api/runner/agents', { id: p.id, provider: p.provider, role: p.role, cwd: work });
    if (r.status === 201) {
      const c = r.json.agent.config;
      console.log(`- ${p.id}: created (${d.label} ${d.detected.version || ''}, approval ${c.approvalMode}, folder ${c.cwd})${r.json.agent.warning ? `; note: ${r.json.agent.warning}` : ''}`);
    } else {
      console.log(`- ${p.id}: not created (${r.status}: ${r.json.error || JSON.stringify(r.json)})`);
    }
  }
}

if (cmd === 'snapshot') await snapshot();
else if (cmd === 'agents') await agents();
else fail('commands: snapshot, agents');
