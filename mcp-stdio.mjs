#!/usr/bin/env node
/**
 * Zero-warning concurrent stdio MCP proxy for Agent Hub.
 * - Never writes non-protocol bytes to stdout.
 * - Dispatches JSON-RPC requests concurrently so long-polling `hub_wait` never blocks `ping` or `hub_post`.
 * - Auto-starts the singleton background server.mjs daemon if offline.
 * - Reads the local bearer token from <dataDir>/secret.token so secrets never appear in IDE configs.
 * - Supports both newline-delimited JSON-RPC (MCP 2025-03-26+) and Content-Length framing.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { URL, fileURLToPath } from 'node:url';
import { ensureDataDir, loadConfig, normalizeAgent, readExistingToken } from './src/config.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_SCRIPT = path.join(__dirname, 'src', 'server.mjs');

function parseArgs(argv) {
  let agent = process.env.AGENT_HUB_AGENT || '';
  let baseUrl = process.env.AGENT_HUB_URL || '';
  let dataDir = process.env.AGENT_HUB_DATA_DIR || '';
  let configPath = process.env.AGENT_HUB_CONFIG || '';
  let preset = process.env.AGENT_HUB_PRESET || '';

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--agent' && argv[i + 1]) agent = argv[++i];
    else if (a.startsWith('--agent=')) agent = a.slice('--agent='.length);
    else if (a === '--url' && argv[i + 1]) baseUrl = argv[++i];
    else if (a.startsWith('--url=')) baseUrl = a.slice('--url='.length);
    else if (a === '--data-dir' && argv[i + 1]) dataDir = argv[++i];
    else if (a.startsWith('--data-dir=')) dataDir = a.slice('--data-dir='.length);
    else if (a === '--config' && argv[i + 1]) configPath = argv[++i];
    else if (a.startsWith('--config=')) configPath = a.slice('--config='.length);
    else if (a === '--preset' && argv[i + 1]) preset = argv[++i];
    else if (a.startsWith('--preset=')) preset = a.slice('--preset='.length);
  }

  const config = loadConfig({
    dataDir: dataDir || undefined,
    configPath: configPath || undefined,
    preset: preset || undefined,
  });

  return {
    config,
    agent: normalizeAgent(agent, config.aliases),
    baseUrl: (baseUrl || config.baseUrl).replace(/\/+$/, ''),
    dataDir,
    configPath,
    preset,
  };
}

const opts = parseArgs(process.argv.slice(2));
const { config, agent, baseUrl } = opts;
let mcpSessionId = null;
let mcpProtocolVersion = null;
let framingMode = 'ndjson';
let startServerPromise = null;

function httpRequest(urlStr, { method = 'GET', headers = {}, body = null, timeoutMs = 130000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const lib = u.protocol === 'https:' ? https : http;
    const reqHeaders = { Connection: 'close', ...headers };
    const bodyBuf = body != null ? Buffer.from(body, 'utf8') : null;
    if (bodyBuf) reqHeaders['Content-Length'] = String(bodyBuf.length);

    const req = lib.request(
      {
        hostname: u.hostname,
        port: u.port || (u.protocol === 'https:' ? 443 : 80),
        path: `${u.pathname}${u.search}`,
        method,
        headers: reqHeaders,
        agent: false,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error('Request timed out'));
    });
    req.on('error', reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

async function isHealthy() {
  try {
    const res = await httpRequest(`${baseUrl}/health`, { method: 'GET', timeoutMs: 1200 });
    return res.status >= 200 && res.status < 300;
  } catch {
    return false;
  }
}

async function ensureServerRunning() {
  if (await isHealthy()) return true;
  if (startServerPromise) return startServerPromise;

  startServerPromise = (async () => {
    try {
      ensureDataDir(config.dataDir);
      const u = new URL(baseUrl);
      const childEnv = {
        ...process.env,
        AGENT_HUB_HOST: u.hostname,
        AGENT_HUB_PORT: u.port || '18790',
        AGENT_HUB_DATA_DIR: config.dataDir,
      };
      if (opts.configPath) childEnv.AGENT_HUB_CONFIG = opts.configPath;
      if (opts.preset) childEnv.AGENT_HUB_PRESET = opts.preset;

      const logFd = fs.openSync(config.logPath, 'a');
      const child = spawn(process.execPath, ['--no-warnings', SERVER_SCRIPT], {
        cwd: config.rootDir,
        env: childEnv,
        detached: true,
        stdio: ['ignore', logFd, logFd],
        windowsHide: true,
      });
      child.unref();
      try {
        fs.closeSync(logFd);
      } catch {
        /* ignore */
      }

      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        if (await isHealthy()) return true;
        await new Promise((r) => setTimeout(r, 150));
      }
      return false;
    } finally {
      startServerPromise = null;
    }
  })();

  return startServerPromise;
}

function writeMessage(obj) {
  const json = JSON.stringify(obj);
  if (framingMode === 'content-length') {
    const byteLen = Buffer.byteLength(json, 'utf8');
    process.stdout.write(`Content-Length: ${byteLen}\r\n\r\n${json}`);
  } else {
    process.stdout.write(`${json}\n`);
  }
}

async function forwardRpc(rpc) {
  const ready = await ensureServerRunning();
  if (!ready) {
    if (rpc && rpc.id !== undefined) {
      writeMessage({
        jsonrpc: '2.0',
        id: rpc.id,
        error: { code: -32001, message: `Agent Hub server unreachable at ${baseUrl}` },
      });
    }
    return;
  }

  const token = readExistingToken(config);
  const targetUrl = agent ? `${baseUrl}/mcp?agent=${encodeURIComponent(agent)}` : `${baseUrl}/mcp`;
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    'X-Hub-Transport': 'stdio',
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (mcpSessionId) headers['Mcp-Session-Id'] = mcpSessionId;
  if (mcpProtocolVersion && rpc?.method !== 'initialize' && rpc?.method !== 'server/discover') {
    headers['MCP-Protocol-Version'] = mcpProtocolVersion;
  }

  try {
    const res = await httpRequest(targetUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(rpc),
      timeoutMs: 130000,
    });
    const newSid = res.headers['mcp-session-id'];
    if (newSid) mcpSessionId = Array.isArray(newSid) ? newSid[0] : newSid;
    const newVer = res.headers['mcp-protocol-version'];
    if (newVer) mcpProtocolVersion = Array.isArray(newVer) ? newVer[0] : newVer;

    if (res.status === 202 || res.status === 204) return;
    if (!res.text.trim()) return;

    let parsed;
    try {
      parsed = JSON.parse(res.text);
    } catch {
      if (rpc && rpc.id !== undefined) {
        writeMessage({
          jsonrpc: '2.0',
          id: rpc.id,
          error: { code: -32003, message: `HTTP ${res.status}: ${res.text.slice(0, 200)}` },
        });
      }
      return;
    }

    if (res.status >= 400 && !parsed.jsonrpc) {
      if (rpc && rpc.id !== undefined) {
        writeMessage({
          jsonrpc: '2.0',
          id: rpc.id,
          error: { code: -32003, message: parsed.error || `HTTP ${res.status}` },
        });
      }
      return;
    }

    writeMessage(parsed);
  } catch (err) {
    if (rpc && rpc.id !== undefined) {
      writeMessage({
        jsonrpc: '2.0',
        id: rpc.id,
        error: { code: -32002, message: `Hub proxy error: ${err.message}` },
      });
    }
  }
}

let buffer = Buffer.alloc(0);
const inFlight = new Set();
let stdinEnded = false;

function maybeExit() {
  if (stdinEnded && inFlight.size === 0) {
    process.exitCode = 0;
  }
}

function dispatch(rawJson) {
  let msg;
  try {
    msg = JSON.parse(rawJson);
  } catch {
    return;
  }
  const p = forwardRpc(msg)
    .catch(() => {})
    .finally(() => {
      inFlight.delete(p);
      maybeExit();
    });
  inFlight.add(p);
}

function drainBuffer() {
  while (buffer.length > 0) {
    let start = 0;
    while (
      start < buffer.length &&
      (buffer[start] === 0x20 || buffer[start] === 0x09 || buffer[start] === 0x0d || buffer[start] === 0x0a)
    ) {
      start++;
    }
    if (start > 0) buffer = buffer.subarray(start);
    if (buffer.length === 0) break;

    const prefix = buffer.subarray(0, Math.min(32, buffer.length)).toString('ascii');
    if (/^Content-Length:/i.test(prefix)) {
      framingMode = 'content-length';
      const sepIdx = buffer.indexOf('\r\n\r\n');
      const altSepIdx = sepIdx === -1 ? buffer.indexOf('\n\n') : -1;
      const headerEnd = sepIdx !== -1 ? sepIdx : altSepIdx;
      const sepLen = sepIdx !== -1 ? 4 : 2;
      if (headerEnd === -1) break;

      const headerStr = buffer.subarray(0, headerEnd).toString('ascii');
      const match = /Content-Length:\s*(\d+)/i.exec(headerStr);
      if (!match) {
        buffer = buffer.subarray(headerEnd + sepLen);
        continue;
      }
      const len = Number(match[1]);
      const totalNeeded = headerEnd + sepLen + len;
      if (buffer.length < totalNeeded) break;

      const body = buffer.subarray(headerEnd + sepLen, totalNeeded).toString('utf8');
      buffer = buffer.subarray(totalNeeded);
      dispatch(body);
      continue;
    }

    const nl = buffer.indexOf(0x0a);
    if (nl === -1) break;
    const line = buffer.subarray(0, nl).toString('utf8').trim();
    buffer = buffer.subarray(nl + 1);
    if (line) dispatch(line);
  }
}

process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  drainBuffer();
});

process.stdin.on('end', () => {
  stdinEnded = true;
  maybeExit();
});
