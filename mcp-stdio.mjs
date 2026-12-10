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
import { acquireStartupLock, ensureDataDir, loadConfig, normalizeAgent, readExistingToken, rotateLogIfLarge } from './src/config.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_SCRIPT = path.join(__dirname, 'src', 'server.mjs');

const LOOPBACK_HOST_LITERALS = new Map([
  ['127.0.0.1', '127.0.0.1'],
  ['localhost', 'localhost'],
  ['::1', '[::1]'],
  ['[::1]', '[::1]'],
  ['0.0.0.0', '127.0.0.1'],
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

function buildValidatedLocalHubUrl(rawHost, rawPort) {
  const portNum = Number(rawPort);
  const safePort = Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535 ? portNum : 18790;
  const hostKey = String(rawHost || '').trim().toLowerCase();
  const literalLoopback = LOOPBACK_HOST_LITERALS.get(hostKey);
  if (literalLoopback) return `http://${literalLoopback}:${safePort}`;
  const parts = hostKey.split('.');
  if (parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p))) {
    const octets = parts.map((p) => Number.parseInt(p, 10));
    if (octets.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
      return `http://${octets[0]}.${octets[1]}.${octets[2]}.${octets[3]}:${safePort}`;
    }
  }
  return `http://127.0.0.1:${safePort}`;
}

function parseValidatedHubUrl(rawUrl, fallbackUrl = 'http://127.0.0.1:18790') {
  const candidate = stripTrailingSlashes(String(rawUrl || '').trim());
  if (!candidate) return fallbackUrl;
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error(`Invalid Agent Hub URL: ${candidate}`);
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password) {
    throw new Error(`Unsupported Agent Hub URL: ${candidate}`);
  }
  const proto = parsed.protocol === 'https:' ? 'https:' : 'http:';
  const hostKey = parsed.hostname.toLowerCase();
  const literalLoopback = LOOPBACK_HOST_LITERALS.get(hostKey);
  const portPart = parsed.port ? `:${Number.parseInt(parsed.port, 10)}` : '';
  const pathPart = parsed.pathname && parsed.pathname !== '/' ? stripTrailingSlashes(parsed.pathname) : '';
  if (literalLoopback) return `${proto}//${literalLoopback}${portPart}${pathPart}`;
  return stripTrailingSlashes(`${parsed.origin}${pathPart}`);
}

function parseArgs(argv) {
  let agent = process.env.AGENT_HUB_AGENT || '';
  let baseUrl = process.env.AGENT_HUB_URL || '';
  let dataDir = process.env.AGENT_HUB_DATA_DIR || '';
  let configPath = process.env.AGENT_HUB_CONFIG || '';
  let preset = process.env.AGENT_HUB_PRESET || '';
  let claudeChannel = process.env.AGENT_HUB_CLAUDE_CHANNEL === '1' || process.env.AGENT_HUB_CLAUDE_CHANNEL === 'true';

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
    else if (a === '--claude-channel') claudeChannel = true;
    else if (a.startsWith('--claude-channel=')) claudeChannel = a.slice('--claude-channel='.length) !== 'false';
  }

  const config = loadConfig({
    dataDir: dataDir || undefined,
    configPath: configPath || undefined,
    preset: preset || undefined,
  });

  const resolvedAgent = normalizeAgent(agent || (claudeChannel ? 'claude' : ''), config.aliases);

  const resolvedBaseUrl = baseUrl
    ? parseValidatedHubUrl(baseUrl)
    : buildValidatedLocalHubUrl(config.host, config.port);

  return {
    config,
    agent: resolvedAgent,
    baseUrl: resolvedBaseUrl,
    dataDir,
    configPath,
    preset,
    claudeChannel,
  };
}

const CLAUDE_CHANNEL_PROTOCOL_VERSION = '2025-11-25';
const CLAUDE_CHANNEL_INSTRUCTIONS =
  'Agent Hub @mentions arrive as <channel source="agent-hub" seq="..." from_agent="..." channel_id="...">. Reply via hub_post.';

const opts = parseArgs(process.argv.slice(2));
const { config, agent, baseUrl, claudeChannel } = opts;
let stdoutClosed = false;
const activeHttpReqs = new Map();

function abortActiveRequests({ longPollOnly = false, reason = 'closed' } = {}) {
  for (const [req, meta] of [...activeHttpReqs.entries()]) {
    if (longPollOnly && !meta.longPoll) continue;
    activeHttpReqs.delete(req);
    try {
      req.destroy(new Error(reason));
    } catch {
      /* ignore */
    }
  }
}

const onStdoutClosed = (err) => {
  if (err && err.code && err.code !== 'EPIPE') throw err;
  stdoutClosed = true;
  stopClaudeChannelStream();
  abortActiveRequests({ longPollOnly: false, reason: 'stdout closed' });
};
const ignoreBrokenPipe = (err) => {
  if (err?.code !== 'EPIPE') throw err;
};
process.stdout?.on('error', onStdoutClosed);
process.stdout?.on('close', () => onStdoutClosed());
process.stderr?.on('error', ignoreBrokenPipe);
let mcpSessionId = null;
let mcpProtocolVersion = null;
let framingMode = 'ndjson';
let startServerPromise = null;
let channelSseReq = null;
let channelReconnectTimer = null;
let channelStarted = false;
let lastChannelSeq = 0;
let channelReadySeen = false;

function httpRequest(urlStr, { method = 'GET', headers = {}, body = null, timeoutMs = 130000, longPoll = false } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const lib = u.protocol === 'https:' ? https : http;
    const reqHeaders = { Connection: 'close', ...headers };
    const bodyBuf = body != null ? Buffer.from(body, 'utf8') : null;
    if (bodyBuf) reqHeaders['Content-Length'] = String(bodyBuf.length);

    let gotHeaders = false;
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
        gotHeaders = true;
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          activeHttpReqs.delete(req);
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    activeHttpReqs.set(req, { longPoll: Boolean(longPoll) });
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error('Request timed out'));
    });
    req.on('error', (err) => {
      activeHttpReqs.delete(req);
      err.beforeHeaders = !gotHeaders;
      reject(err);
    });
    req.on('close', () => {
      activeHttpReqs.delete(req);
    });
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

async function isHealthy(timeoutMs = 2500) {
  try {
    const res = await httpRequest(`${baseUrl}/health`, { method: 'GET', timeoutMs });
    return res.status >= 200 && res.status < 300;
  } catch {
    return false;
  }
}

async function ensureServerRunning() {
  if (await isHealthy(2500)) return true;
  if (startServerPromise) return startServerPromise;

  startServerPromise = (async () => {
    try {
      // One quick retry before spawning so transient stalls (backups/AV/GC) never trigger duplicate spawns.
      await new Promise((r) => setTimeout(r, 250));
      if (await isHealthy(2500)) return true;

      ensureDataDir(config.dataDir);
      const lock = acquireStartupLock(config.dataDir);
      try {
        if (lock.acquired) {
          if (await isHealthy(1500)) return true;
          const u = new URL(baseUrl);
          const childEnv = {
            ...process.env,
            AGENT_HUB_HOST: u.hostname,
            AGENT_HUB_PORT: u.port || '18790',
            AGENT_HUB_DATA_DIR: config.dataDir,
          };
          if (opts.configPath) childEnv.AGENT_HUB_CONFIG = opts.configPath;
          if (opts.preset) childEnv.AGENT_HUB_PRESET = opts.preset;

          rotateLogIfLarge(config.logPath);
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
        }

        const deadline = Date.now() + 10000;
        while (Date.now() < deadline) {
          if (await isHealthy(2000)) return true;
          await new Promise((r) => setTimeout(r, 150));
        }
        return false;
      } finally {
        lock.release();
      }
    } finally {
      startServerPromise = null;
    }
  })();

  return startServerPromise;
}

function writeMessage(obj) {
  if (stdoutClosed) return;
  const json = JSON.stringify(obj);
  if (framingMode === 'content-length') {
    const byteLen = Buffer.byteLength(json, 'utf8');
    process.stdout.write(`Content-Length: ${byteLen}\r\n\r\n${json}`);
  } else {
    process.stdout.write(`${json}\n`);
  }
}

function sanitizeChannelMeta(rawMeta = {}) {
  const out = {};
  for (const [k, v] of Object.entries(rawMeta)) {
    if (!/^[a-zA-Z0-9_]+$/.test(k)) continue;
    if (v === undefined || v === null) continue;
    out[k] = String(v);
  }
  return out;
}

function emitClaudeChannelMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  const seq = Number(msg.seq || 0);
  if (!seq || seq <= lastChannelSeq) return;
  const targetAgent = agent || 'claude';
  if (msg.sender === targetAgent || msg.sender === 'system' || msg.meta?.managed_notice) return;
  if (msg.kind === 'status' || msg.kind === 'alert') return;

  const mentions = Array.isArray(msg.mentions) ? msg.mentions : [];
  const to = Array.isArray(msg.to) ? msg.to : [];
  const deliveredTo = Array.isArray(msg.delivered_to) ? msg.delivered_to : null;
  if (deliveredTo && deliveredTo.length > 0) {
    const deliveredMatch = deliveredTo.some((d) => {
      const a = typeof d === 'string' ? d : d?.agent;
      return a === targetAgent || a === '*';
    });
    if (!deliveredMatch) return;
  } else if (deliveredTo && deliveredTo.length === 0 && msg.meta?.delivery_checked) {
    return;
  }
  const addressed = mentions.includes(targetAgent) || to.includes(targetAgent) || msg.meta?.mention_all === true;
  if (!addressed) return;

  lastChannelSeq = seq;
  const subj = msg.subject ? ` (${msg.subject})` : '';
  const body = String(msg.body || '').trim();
  const content = `[#${msg.channel || 'general'}] @${msg.sender || 'unknown'}${subj}: ${body}`;
  const meta = sanitizeChannelMeta({
    seq: String(seq),
    from_agent: String(msg.sender || 'unknown'),
    channel_id: String(msg.channel || 'general'),
  });

  writeMessage({
    jsonrpc: '2.0',
    method: 'notifications/claude/channel',
    params: { content, meta },
  });
}

function stopClaudeChannelStream() {
  if (channelReconnectTimer) {
    clearTimeout(channelReconnectTimer);
    channelReconnectTimer = null;
  }
  if (channelSseReq) {
    try {
      channelSseReq.destroy();
    } catch {
      /* ignore */
    }
    channelSseReq = null;
  }
}

function scheduleChannelReconnect(delayMs = 1500) {
  if (!claudeChannel || stdinEnded) return;
  if (channelReconnectTimer) return;
  channelReconnectTimer = setTimeout(() => {
    channelReconnectTimer = null;
    if (!stdinEnded) connectClaudeChannelSse(Math.min(delayMs * 2, 5000));
  }, delayMs);
  channelReconnectTimer.unref?.();
}

function connectClaudeChannelSse(backoffMs = 1000) {
  if (!claudeChannel || stdinEnded) return;
  stopClaudeChannelStream();

  const targetAgent = agent || 'claude';
  const qs = new URLSearchParams({
    push_agent: targetAgent,
    push_kind: 'claude_channel',
  });
  if (channelReadySeen && lastChannelSeq > 0) {
    qs.set('since_seq', String(lastChannelSeq));
  }
  const safeOrigin = parseValidatedHubUrl(baseUrl);
  const u = new URL(`${safeOrigin}/events?${qs.toString()}`);
  const lib = u.protocol === 'https:' ? https : http;
  const token = sanitizeAuthToken(readExistingToken(config));
  const headers = {
    Accept: 'text/event-stream',
    'Cache-Control': 'no-cache',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };

  let sseBuf = '';
  const processEventBlock = (block) => {
    let eventName = 'message';
    const dataLines = [];
    for (const rawLine of block.split(/\r?\n/)) {
      if (!rawLine || rawLine.startsWith(':')) continue;
      if (rawLine.startsWith('event:')) eventName = rawLine.slice(6).trim();
      else if (rawLine.startsWith('data:')) dataLines.push(rawLine.slice(5).trimStart());
    }
    if (!dataLines.length) return;
    const rawData = dataLines.join('\n');
    let parsed;
    try {
      parsed = JSON.parse(rawData);
    } catch {
      return;
    }
    if (eventName === 'ready') {
      if (!channelReadySeen) {
        channelReadySeen = true;
        const latest = Number(parsed?.latest_seq || 0);
        if (latest > lastChannelSeq) lastChannelSeq = latest;
      }
      return;
    }
    if (eventName === 'message') {
      emitClaudeChannelMessage(parsed);
    }
  };

  const req = lib.request(
    {
      hostname: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: `${u.pathname}${u.search}`,
      method: 'GET',
      headers,
      agent: false,
    },
    (res) => {
      if ((res.statusCode || 0) < 200 || (res.statusCode || 0) >= 300) {
        res.resume();
        if (channelSseReq === req) channelSseReq = null;
        scheduleChannelReconnect(backoffMs);
        return;
      }
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        sseBuf += chunk;
        let sepIdx;
        while ((sepIdx = sseBuf.search(/\r?\n\r?\n/)) !== -1) {
          const block = sseBuf.slice(0, sepIdx);
          const sepLen = sseBuf.slice(sepIdx).startsWith('\r\n\r\n') ? 4 : 2;
          sseBuf = sseBuf.slice(sepIdx + sepLen);
          if (block.trim()) processEventBlock(block);
        }
      });
      res.on('end', () => {
        if (channelSseReq === req) channelSseReq = null;
        scheduleChannelReconnect(1000);
      });
      res.on('error', () => {
        if (channelSseReq === req) channelSseReq = null;
        scheduleChannelReconnect(backoffMs);
      });
    },
  );
  req.on('error', () => {
    if (channelSseReq === req) channelSseReq = null;
    scheduleChannelReconnect(backoffMs);
  });
  channelSseReq = req;
  req.end();
}

function startClaudeChannelStream() {
  if (!claudeChannel || channelStarted || stdinEnded) return;
  channelStarted = true;
  connectClaudeChannelSse(1000);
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

  const token = sanitizeAuthToken(readExistingToken(config));
  const targetUrl = agent ? `${baseUrl}/mcp?agent=${encodeURIComponent(agent)}` : `${baseUrl}/mcp`;
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    'X-Hub-Transport': 'stdio',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  if (mcpSessionId) headers['Mcp-Session-Id'] = mcpSessionId;
  const reqMetaVersion =
    typeof rpc?.params?._meta?.['io.modelcontextprotocol/protocolVersion'] === 'string'
      ? rpc.params._meta['io.modelcontextprotocol/protocolVersion'].trim()
      : '';
  const effectiveProtocolVersion = claudeChannel ? mcpProtocolVersion : reqMetaVersion || mcpProtocolVersion;
  if (effectiveProtocolVersion && rpc?.method !== 'initialize' && rpc?.method !== 'server/discover') {
    headers['MCP-Protocol-Version'] = effectiveProtocolVersion;
  }

  const outboundRpc =
    claudeChannel && rpc?.method === 'initialize'
      ? {
          ...rpc,
          params: {
            ...(rpc.params || {}),
            protocolVersion: CLAUDE_CHANNEL_PROTOCOL_VERSION,
          },
        }
      : rpc;

  const calledTool = rpc?.method === 'tools/call' ? String(rpc?.params?.name || '') : '';
  const isLongPoll = calledTool === 'hub_wait';
  const argTimeoutSec = Number(rpc?.params?.arguments?.timeout_seconds || 0);
  const rpcTimeoutMs =
    calledTool === 'hub_propose'
      ? Math.max(330000, (Math.min(argTimeoutSec || 60, 300) + 30) * 1000)
      : Math.max(130000, (Math.min(argTimeoutSec || 60, 300) + 30) * 1000);

  try {
    let res;
    try {
      res = await httpRequest(targetUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(outboundRpc),
        timeoutMs: rpcTimeoutMs,
        longPoll: isLongPoll,
      });
    } catch (firstErr) {
      if (
        firstErr?.beforeHeaders &&
        (firstErr?.code === 'ECONNREFUSED' || firstErr?.code === 'ECONNRESET') &&
        !stdoutClosed &&
        !(isLongPoll && stdinEnded)
      ) {
        const restarted = await ensureServerRunning();
        if (restarted) {
          res = await httpRequest(targetUrl, {
            method: 'POST',
            headers,
            body: JSON.stringify(outboundRpc),
            timeoutMs: rpcTimeoutMs,
            longPoll: isLongPoll,
          });
        } else {
          throw firstErr;
        }
      } else {
        throw firstErr;
      }
    }
    const newSid = res.headers['mcp-session-id'];
    if (newSid) mcpSessionId = Array.isArray(newSid) ? newSid[0] : newSid;
    const newVer = res.headers['mcp-protocol-version'];
    if (newVer) mcpProtocolVersion = claudeChannel ? CLAUDE_CHANNEL_PROTOCOL_VERSION : Array.isArray(newVer) ? newVer[0] : newVer;

    if (res.status === 202 || res.status === 204) {
      if (claudeChannel && rpc?.method === 'notifications/initialized') {
        startClaudeChannelStream();
      }
      return;
    }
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

    if (claudeChannel && rpc?.method === 'initialize' && parsed?.result) {
      mcpProtocolVersion = CLAUDE_CHANNEL_PROTOCOL_VERSION;
      parsed.result.protocolVersion = CLAUDE_CHANNEL_PROTOCOL_VERSION;
      const caps = parsed.result.capabilities && typeof parsed.result.capabilities === 'object' ? parsed.result.capabilities : {};
      const exp = caps.experimental && typeof caps.experimental === 'object' ? caps.experimental : {};
      parsed.result.capabilities = {
        ...caps,
        experimental: {
          ...exp,
          'claude/channel': {},
        },
      };
      const baseInstr = String(parsed.result.instructions || '').trim();
      parsed.result.instructions = baseInstr ? `${baseInstr}\n${CLAUDE_CHANNEL_INSTRUCTIONS}` : CLAUDE_CHANNEL_INSTRUCTIONS;
      startClaudeChannelStream();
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
  stopClaudeChannelStream();
  // Let normal in-flight RPCs finish and flush their JSON-RPC response to stdout for piped
  // one-shot callers (write + end); only cancel long-poll hub_wait requests that would hang.
  abortActiveRequests({ longPollOnly: true, reason: 'stdin closed' });
  maybeExit();
});

const onTerminateSignal = () => {
  stdinEnded = true;
  stdoutClosed = true;
  stopClaudeChannelStream();
  abortActiveRequests({ longPollOnly: false, reason: 'terminated' });
  process.exitCode = 0;
};
process.on('SIGTERM', onTerminateSignal);
process.on('SIGINT', onTerminateSignal);
