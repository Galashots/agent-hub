import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createBrowserCdpManager, findBrowserBinary, validateBrowserUrl } from '../src/browser-cdp.mjs';
import { MCP_TOOLS, executeTool } from '../src/mcp-core.mjs';
import { createHubServer } from '../src/server.mjs';

// Two distinct valid PNG images (>= 45 bytes, valid PNG signature + IHDR + IDAT + IEND)
const FULL_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const CROP_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const ANNOTATED_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

// Minimal zero-dependency RFC 6455 WebSocket mock CDP server for deterministic tests
function encodeWsFrame(payloadBuf, opcode = 0x1) {
  const len = payloadBuf.length;
  let header;
  if (len <= 125) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len <= 65535) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payloadBuf]);
}

function tryDecodeWsFrame(buf) {
  if (buf.length < 2) return null;
  const b0 = buf[0];
  const b1 = buf[1];
  const opcode = b0 & 0x0f;
  const masked = (b1 & 0x80) !== 0;
  let payloadLen = b1 & 0x7f;
  let offset = 2;
  if (payloadLen === 126) {
    if (buf.length < offset + 2) return null;
    payloadLen = buf.readUInt16BE(offset);
    offset += 2;
  } else if (payloadLen === 127) {
    if (buf.length < offset + 8) return null;
    payloadLen = Number(buf.readBigUInt64BE(offset));
    offset += 8;
  }
  const maskLen = masked ? 4 : 0;
  if (buf.length < offset + maskLen + payloadLen) return null;
  let payload = Buffer.from(buf.subarray(offset + maskLen, offset + maskLen + payloadLen));
  if (masked) {
    const mask = buf.subarray(offset, offset + 4);
    for (let i = 0; i < payload.length; i++) {
      payload[i] ^= mask[i & 3];
    }
  }
  return {
    opcode,
    payload,
    remaining: buf.subarray(offset + maskLen + payloadLen),
  };
}

async function startMockCdpServer() {
  const calls = [];
  const state = {
    url: 'about:blank',
    title: '',
    viewport: { width: 1280, height: 800 },
    clicks: [],
    typed: [],
    keys: [],
    sockets: new Set(),
  };

  function sendJson(socket, obj) {
    if (socket.destroyed) return;
    socket.write(encodeWsFrame(Buffer.from(JSON.stringify(obj), 'utf8'), 0x1));
  }

  function handleCdpCommand(socket, msg) {
    const { id, method, params = {} } = msg;
    calls.push({ method, params });

    if (method === 'Page.enable' || method === 'Runtime.enable' || method === 'Log.enable' || method === 'Network.enable') {
      return sendJson(socket, { id, result: {} });
    }

    if (method === 'Emulation.setDeviceMetricsOverride') {
      state.viewport = { width: params.width, height: params.height };
      return sendJson(socket, { id, result: {} });
    }

    if (method === 'Page.navigate') {
      state.url = params.url;
      let pathPart = '/';
      try {
        pathPart = new URL(params.url).pathname || '/';
      } catch {
        /* ignore */
      }
      state.title = `Mock Page ${pathPart}`;
      sendJson(socket, { id, result: { frameId: 'frame-main' } });

      // Emit realistic CDP lifecycle + console + exception + network events (including secret-like values to verify redaction)
      queueMicrotask(() => {
        sendJson(socket, {
          method: 'Page.frameNavigated',
          params: { frame: { id: 'frame-main', url: state.url } },
        });
        sendJson(socket, {
          method: 'Runtime.consoleAPICalled',
          params: {
            type: 'log',
            args: [{ type: 'string', value: 'App boot ok' }],
          },
        });
        sendJson(socket, {
          method: 'Runtime.consoleAPICalled',
          params: {
            type: 'error',
            args: [
              { type: 'string', value: 'Auth header failed with token sk-projTestSecretKey1234567890abcd' },
            ],
          },
        });
        sendJson(socket, {
          method: 'Log.entryAdded',
          params: {
            entry: {
              level: 'warning',
              source: 'deprecation',
              text: 'Deprecated API called using ghp_1234567890abcdefghij1234567890',
              url: `${state.url}#app.js`,
            },
          },
        });
        sendJson(socket, {
          method: 'Runtime.exceptionThrown',
          params: {
            exceptionDetails: {
              text: 'Uncaught TypeError',
              exception: { description: 'TypeError: cannot read ahub_abcdef0123456789abcdef0123456789' },
            },
          },
        });
        sendJson(socket, {
          method: 'Network.requestWillBeSent',
          params: {
            requestId: 'req-1',
            request: { url: 'http://localhost:4173/api/data?key=sk-testSecretKey1234567890abcdef' },
          },
        });
        sendJson(socket, {
          method: 'Network.loadingFailed',
          params: { requestId: 'req-1', errorText: 'net::ERR_CONNECTION_REFUSED' },
        });
        sendJson(socket, {
          method: 'Network.responseReceived',
          params: {
            requestId: 'req-2',
            response: {
              url: 'http://localhost:4173/api/missing',
              status: 500,
              statusText: 'Internal Server Error',
            },
          },
        });
        sendJson(socket, { method: 'Page.loadEventFired', params: { timestamp: Date.now() / 1000 } });
      });
      return;
    }

    if (method === 'Runtime.evaluate') {
      const expr = String(params.expression || '');
      if (expr.includes('ahub:pageInfo')) {
        return sendJson(socket, {
          id,
          result: { result: { type: 'object', value: { url: state.url, title: state.title } } },
        });
      }
      if (expr.includes('ahub:snapshot')) {
        return sendJson(socket, {
          id,
          result: {
            result: {
              type: 'object',
              value: {
                url: state.url,
                title: state.title,
                nodes: [
                  {
                    idx: 0,
                    tag: 'h1',
                    role: '',
                    text: 'Dashboard',
                    name: '',
                    id: 'hero-title',
                    selector: '#hero-title',
                    rect: { x: 40, y: 24, width: 320, height: 48 },
                  },
                  {
                    idx: 1,
                    tag: 'button',
                    role: 'button',
                    text: 'Deploy Now',
                    name: 'deploy',
                    id: 'deploy-btn',
                    selector: '#deploy-btn',
                    rect: { x: 100, y: 120, width: 140, height: 42 },
                  },
                  {
                    idx: 2,
                    tag: 'input',
                    role: '',
                    text: '',
                    name: 'q',
                    id: 'search-input',
                    selector: '#search-input',
                    rect: { x: 100, y: 180, width: 280, height: 36 },
                  },
                ],
                text: 'Dashboard\nDeploy Now\nStatus: Ready',
              },
            },
          },
        });
      }
      if (expr.includes('ahub:inspectAt')) {
        const m = /\)\((\d+(?:\.\d+)?),\s*(\d+(?:\.\d+)?)\)\s*$/.exec(expr);
        const ix = m ? Number(m[1]) : 0;
        if (ix >= 990) {
          return sendJson(socket, {
            id,
            result: { result: { type: 'object', value: { found: false } } },
          });
        }
        return sendJson(socket, {
          id,
          result: {
            result: {
              type: 'object',
              value: {
                found: true,
                tag: 'button',
                id: 'deploy-btn',
                classes: ['btn', 'btn-primary'],
                selector: '#deploy-btn',
                role: 'button',
                text: 'Deploy Now',
                outerHtml: '<button id="deploy-btn" class="btn btn-primary">Deploy Now</button>',
                rect: { x: 100, y: 120, width: 140, height: 42 },
                styles: {
                  display: 'inline-flex',
                  position: 'relative',
                  fontFamily: 'Inter, sans-serif',
                  fontSize: '14px',
                  fontWeight: '600',
                  color: 'rgb(255, 255, 255)',
                  backgroundColor: 'rgb(59, 158, 255)',
                  padding: '10px 18px',
                  margin: '0px',
                  borderRadius: '8px',
                  width: '140px',
                  height: '42px',
                  gap: '8px',
                  zIndex: '1',
                },
              },
            },
          },
        });
      }
      if (expr.includes('ahub:clickTarget')) {
        if (expr.includes('#missing')) {
          return sendJson(socket, {
            id,
            result: { result: { type: 'object', value: { found: false } } },
          });
        }
        return sendJson(socket, {
          id,
          result: { result: { type: 'object', value: { found: true, x: 170, y: 141 } } },
        });
      }
      if (expr.includes('ahub:typeTarget')) {
        if (expr.includes('#missing')) {
          return sendJson(socket, {
            id,
            result: { result: { type: 'object', value: { found: false } } },
          });
        }
        return sendJson(socket, {
          id,
          result: { result: { type: 'object', value: { found: true } } },
        });
      }
      return sendJson(socket, { id, result: { result: { type: 'undefined' } } });
    }

    if (method === 'Input.dispatchMouseEvent') {
      state.clicks.push(params);
      return sendJson(socket, { id, result: {} });
    }

    if (method === 'Input.insertText') {
      state.typed.push(params.text);
      return sendJson(socket, { id, result: {} });
    }

    if (method === 'Input.dispatchKeyEvent') {
      state.keys.push(params);
      return sendJson(socket, { id, result: {} });
    }

    if (method === 'Page.captureScreenshot') {
      const data = params.clip ? CROP_PNG_B64 : FULL_PNG_B64;
      return sendJson(socket, { id, result: { data } });
    }

    return sendJson(socket, { id, error: { code: -32601, message: `Unsupported mock CDP method: ${method}` } });
  }

  const server = http.createServer((_req, res) => {
    res.writeHead(404);
    res.end();
  });

  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    if (!key) {
      socket.destroy();
      return;
    }
    const accept = crypto
      .createHash('sha1')
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    state.sockets.add(socket);

    let pendingBuf = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      pendingBuf = Buffer.concat([pendingBuf, chunk]);
      while (true) {
        const frame = tryDecodeWsFrame(pendingBuf);
        if (!frame) break;
        pendingBuf = frame.remaining;
        if (frame.opcode === 0x8) {
          socket.write(encodeWsFrame(Buffer.alloc(0), 0x8));
          socket.end();
          return;
        }
        if (frame.opcode === 0x9) {
          socket.write(encodeWsFrame(frame.payload, 0xa));
          continue;
        }
        if (frame.opcode === 0x1) {
          let parsed;
          try {
            parsed = JSON.parse(frame.payload.toString('utf8'));
          } catch {
            continue;
          }
          handleCdpCommand(socket, parsed);
        }
      }
    });
    socket.on('close', () => state.sockets.delete(socket));
    socket.on('error', () => state.sockets.delete(socket));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const wsUrl = `ws://127.0.0.1:${port}/devtools/page/mock-1`;

  return {
    wsUrl,
    calls,
    state,
    async close() {
      for (const s of state.sockets) {
        try {
          s.destroy();
        } catch {
          /* ignore */
        }
      }
      state.sockets.clear();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

async function startBrowserTestHub(mockWsUrl) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ahub-v37-cdp-'));
  const token = 'test_v37_browser_cdp_master_token_9012';
  const hub = createHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: tmpDir,
    token,
    seed: true,
    bridge: { enabled: false },
    runners: { enabled: false },
    automationsAutoStart: false,
    writePidFile: false,
    browserCdpOptions: {
      mockCdpWsUrl: mockWsUrl,
      settleDelayMs: 5,
      findBinary: () => null,
    },
  });
  const { url } = await hub.listen();

  const loginRes = await fetch(`${url}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  assert.equal(loginRes.status, 200);
  const ownerCookie = loginRes.headers.get('set-cookie').split(';')[0];

  const ownerHeaders = { 'Content-Type': 'application/json', Cookie: ownerCookie };
  const bearerHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };

  async function mcpRpc(method, params = {}, opts = {}) {
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(opts.headers || bearerHeaders),
      ...(opts.protocolVersion ? { 'MCP-Protocol-Version': opts.protocolVersion } : {}),
    };
    const res = await fetch(`${url}/mcp${opts.agent ? `?agent=${encodeURIComponent(opts.agent)}` : ''}`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: opts.id ?? 1, method, params }),
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* ignore */
    }
    return { status: res.status, headers: res.headers, json, text };
  }

  return {
    hub,
    url,
    token,
    ownerCookie,
    ownerHeaders,
    bearerHeaders,
    mcpRpc,
    async cleanup() {
      await hub.close();
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
    },
  };
}

// ---------------------------------------------------------------------------
// 1. URL Validator & Binary Discovery Security Tests
// ---------------------------------------------------------------------------

test('v3.7.0 validateBrowserUrl enforces loopback-by-default and blocks SSRF/scheme/credential bypasses', () => {
  // Allowed loopback URLs by default
  assert.equal(validateBrowserUrl('http://localhost:3000/app'), 'http://localhost:3000/app');
  assert.equal(validateBrowserUrl('http://127.0.0.1:5173/dashboard?a=1'), 'http://127.0.0.1:5173/dashboard?a=1');
  assert.equal(validateBrowserUrl('http://[::1]:8080/test'), 'http://[::1]:8080/test');
  assert.equal(validateBrowserUrl('https://localhost:8443'), 'https://localhost:8443/');

  // Remote blocked by default with 400
  assert.throws(
    () => validateBrowserUrl('https://example.com'),
    (err) => err.status === 400 && /Only localhost\/loopback URLs are allowed unless allowRemote is explicitly enabled/i.test(err.message),
  );
  assert.throws(
    () => validateBrowserUrl('http://100.64.12.34:3000/'),
    (err) => err.status === 400 && /allowRemote/i.test(err.message),
  );

  // Remote & Tailscale allowed when allowRemote: true
  assert.equal(validateBrowserUrl('https://example.com/docs', { allowRemote: true }), 'https://example.com/docs');
  assert.equal(validateBrowserUrl('http://100.64.12.34:3000/', { allowRemote: true }), 'http://100.64.12.34:3000/');

  // Always blocked even with allowRemote: true
  const alwaysBlocked = [
    '',
    '   ',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'data:text/html,<h1>x</h1>',
    'chrome://settings',
    'edge://settings',
    'about:blank',
    'http://user:pass@localhost:3000/',
    'https://admin:secret@example.com/',
    'http://localhost:3000/\r\nX-Test: 1',
    'http://localhost:3000/\x00foo',
    'http://169.254.169.254/latest/meta-data/',
    'http://169.254.0.1/',
    'http://0.0.0.0:3000/',
    'http://[::]:3000/',
    'http://[fe80::1]/',
    'http://[::ffff:169.254.169.254]/',
    'http://metadata.google.internal/computeMetadata/v1/',
  ];
  for (const bad of alwaysBlocked) {
    assert.throws(
      () => validateBrowserUrl(bad, { allowRemote: true }),
      (err) => err.status === 400,
      `Expected 400 for blocked URL: ${JSON.stringify(bad)}`,
    );
  }
});

test('v3.7.0 findBrowserBinary honors allowlisted AGENT_HUB_BROWSER_PATH and rejects arbitrary binaries', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ahub-v37-bin-'));
  try {
    const fakeChrome = path.join(dir, process.platform === 'win32' ? 'chrome.exe' : 'chromium');
    const fakeEvil = path.join(dir, process.platform === 'win32' ? 'cmd.exe' : 'sh');
    fs.writeFileSync(fakeChrome, 'stub');
    fs.writeFileSync(fakeEvil, 'stub');

    const ok = findBrowserBinary({ AGENT_HUB_BROWSER_PATH: fakeChrome }, 'linux');
    assert.ok(ok);
    assert.equal(ok.path, fs.realpathSync(fakeChrome));
    assert.ok(ok.name === 'Chrome' || ok.name === 'Chromium');

    // Disallowed executable basename MUST NOT be returned from AGENT_HUB_BROWSER_PATH
    const rejected = findBrowserBinary({ AGENT_HUB_BROWSER_PATH: fakeEvil }, 'win32');
    assert.ok(!rejected || rejected.path !== fakeEvil, 'must never select arbitrary executable from AGENT_HUB_BROWSER_PATH');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 2. BrowserCdpManager Full Lifecycle Against Mock CDP Server
// ---------------------------------------------------------------------------

test('v3.7.0 BrowserCdpManager full lifecycle: open, snapshot, inspectAt, click, type, screenshot, redacted console, close', async () => {
  const mock = await startMockCdpServer();
  const mgr = createBrowserCdpManager({
    mockCdpWsUrl: mock.wsUrl,
    settleDelayMs: 5,
    findBinary: () => null,
  });

  try {
    const st0 = mgr.status();
    assert.equal(st0.ok, true);
    assert.equal(st0.available, true);
    assert.equal(st0.running, false);

    // Rejects remote URL without allowRemote
    await assert.rejects(
      () => mgr.open({ url: 'https://example.com' }),
      (err) => err.status === 400 && /allowRemote/i.test(err.message),
    );

    // Open loopback URL with custom viewport
    const opened = await mgr.open({
      url: 'http://localhost:4173/dashboard',
      viewport: { width: 1024, height: 768 },
    });
    assert.equal(opened.ok, true);
    assert.equal(opened.url, 'http://localhost:4173/dashboard');
    assert.equal(opened.title, 'Mock Page /dashboard');
    assert.deepEqual(opened.viewport, { width: 1024, height: 768 });
    assert.ok(opened.console_error_count >= 2, 'should capture console.error + uncaught exception');
    assert.equal(opened.network_error_count, 2, 'should capture loadingFailed + HTTP 500');
    assert.equal(mgr.status().running, true);

    // Snapshot DOM outline + text + recent errors
    const snap = await mgr.snapshot({ maxNodes: 50 });
    assert.equal(snap.ok, true);
    assert.equal(snap.node_count, 3);
    assert.equal(snap.nodes[1].selector, '#deploy-btn');
    assert.match(snap.text, /Deploy Now/);
    assert.ok(snap.recent_errors.length >= 2);
    for (const errEntry of snap.recent_errors) {
      assert.ok(!errEntry.text.includes('sk-projTestSecretKey'), 'recent_errors must redact secrets');
      assert.ok(!errEntry.text.includes('ahub_abcdef0123456789'), 'recent_errors must redact ahub tokens');
    }

    // inspectAt with element hit -> returns selector, styles, and cropped PNG (+24px clip)
    const insp = await mgr.inspectAt({ x: 150, y: 135 });
    assert.equal(insp.ok, true);
    assert.equal(insp.x, 150);
    assert.equal(insp.y, 135);
    assert.equal(insp.element.found, true);
    assert.equal(insp.element.selector, '#deploy-btn');
    assert.equal(insp.element.styles.backgroundColor, 'rgb(59, 158, 255)');
    assert.equal(insp.element.styles.borderRadius, '8px');
    assert.equal(insp.element.styles.display, 'inline-flex');
    assert.equal(insp.cropBase64, CROP_PNG_B64);
    assert.equal(insp.cropDataUrl, `data:image/png;base64,${CROP_PNG_B64}`);
    const lastShotCall = [...mock.calls].reverse().find((c) => c.method === 'Page.captureScreenshot');
    assert.deepEqual(lastShotCall.params.clip, { x: 76, y: 96, width: 188, height: 90, scale: 1 });

    // inspectAt miss returns found: false and no crop
    const miss = await mgr.inspectAt({ x: 995, y: 100 });
    assert.equal(miss.ok, true);
    assert.equal(miss.element.found, false);
    assert.equal(miss.cropBase64, null);
    assert.equal(miss.cropDataUrl, null);

    // inspectAt out-of-viewport rejected with 400
    await assert.rejects(() => mgr.inspectAt({ x: 5000, y: 10 }), (err) => err.status === 400);

    // click by selector & by coordinates
    const clickedSel = await mgr.click({ selector: '#deploy-btn' });
    assert.equal(clickedSel.ok, true);
    assert.equal(clickedSel.clicked, '#deploy-btn');
    assert.equal(clickedSel.x, 170);
    assert.equal(clickedSel.y, 141);
    assert.ok(mock.state.clicks.some((e) => e.type === 'mousePressed' && e.x === 170 && e.y === 141));
    assert.ok(mock.state.clicks.some((e) => e.type === 'mouseReleased' && e.x === 170 && e.y === 141));

    const clickedCoord = await mgr.click({ x: 250, y: 300 });
    assert.equal(clickedCoord.ok, true);
    assert.equal(clickedCoord.clicked, '(250, 300)');

    await assert.rejects(() => mgr.click({ selector: '#missing' }), (err) => err.status === 404);

    // type with clear + submit
    const typed = await mgr.type({ selector: '#search-input', text: 'agent hub', clear: true, submit: true });
    assert.equal(typed.ok, true);
    assert.equal(typed.selector, '#search-input');
    assert.equal(typed.typedLength, 9);
    assert.equal(typed.submitted, true);
    assert.deepEqual(mock.state.typed, ['agent hub']);
    assert.ok(mock.state.keys.some((k) => k.type === 'keyDown' && k.key === 'Enter'));

    await assert.rejects(() => mgr.type({ selector: '#missing', text: 'x' }), (err) => err.status === 404);

    // screenshot fullPage
    const shot = await mgr.screenshot({ fullPage: true });
    assert.equal(shot.ok, true);
    assert.equal(shot.mimeType, 'image/png');
    assert.equal(shot.base64, FULL_PNG_B64);
    assert.equal(shot.dataUrl, `data:image/png;base64,${FULL_PNG_B64}`);
    assert.ok(shot.bytes >= 45);

    // console logs & secret redaction & level filtering & clear
    const allLogs = mgr.console({ limit: 50, level: 'all' });
    assert.equal(allLogs.ok, true);
    assert.equal(allLogs.count, 4);
    assert.equal(allLogs.network_errors.length, 2);
    const serialized = JSON.stringify(allLogs);
    assert.ok(!serialized.includes('sk-projTestSecretKey'), 'sk- secret must be redacted');
    assert.ok(!serialized.includes('sk-testSecretKey'), 'network url sk- secret must be redacted');
    assert.ok(!serialized.includes('ghp_1234567890abcdefghij'), 'ghp_ secret must be redacted');
    assert.ok(!serialized.includes('ahub_abcdef0123456789'), 'ahub_ secret must be redacted');
    assert.match(serialized, /\[redacted /);

    const onlyErrors = mgr.console({ limit: 50, level: 'error' });
    assert.equal(onlyErrors.count, 2);
    assert.ok(onlyErrors.entries.every((e) => e.level === 'error'));

    const cleared = mgr.console({ limit: 50, level: 'all', clear: true });
    assert.equal(cleared.count, 4);
    const afterClear = mgr.console({ limit: 50, level: 'all' });
    assert.equal(afterClear.count, 0);
    assert.equal(afterClear.network_errors.length, 0);

    // close
    const closed = await mgr.close();
    assert.deepEqual(closed, { ok: true, closed: true });
    assert.equal(mgr.status().running, false);
  } finally {
    await mgr.close();
    await mock.close();
  }
});

// ---------------------------------------------------------------------------
// 3. Six Browser MCP Tools (/mcp 2026-07-28) + Teammate Blocking
// ---------------------------------------------------------------------------

test('v3.7.0 MCP 6 browser tools over POST /mcp (2026-07-28): inline image block, channel post, & teammate block', async () => {
  const mock = await startMockCdpServer();
  const ctx = await startBrowserTestHub(mock.wsUrl);
  try {
    // 1. tools/list has all 40 tools including all 6 hub_browser_* tools
    assert.equal(MCP_TOOLS.length, 40);
    const listRes = await ctx.mcpRpc('tools/list', {}, { protocolVersion: '2026-07-28', id: 1 });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.json.result.resultType, 'complete');
    assert.equal(listRes.json.result.tools.length, 40);
    const byName = new Map(listRes.json.result.tools.map((t) => [t.name, t]));
    const browserTools = [
      'hub_browser_open',
      'hub_browser_snapshot',
      'hub_browser_click',
      'hub_browser_type',
      'hub_browser_screenshot',
      'hub_browser_console',
    ];
    for (const name of browserTools) {
      const t = byName.get(name);
      assert.ok(t, `Expected MCP tool ${name}`);
      assert.equal(t.annotations.openWorldHint, false);
      assert.equal(t.annotations.destructiveHint, false);
      assert.equal(t.outputSchema.type, 'object');
    }

    // 2. hub_browser_open
    const openRes = await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_browser_open', arguments: { url: 'http://localhost:4173/pricing', width: 1200, height: 800 } },
      { protocolVersion: '2026-07-28', agent: 'claude', id: 2 },
    );
    assert.equal(openRes.status, 200);
    assert.equal(openRes.json.result.resultType, 'complete');
    assert.equal(openRes.json.result.isError, false);
    assert.equal(openRes.json.result.structuredContent.url, 'http://localhost:4173/pricing');

    // 3. hub_browser_snapshot
    const snapRes = await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_browser_snapshot', arguments: { max_nodes: 25 } },
      { protocolVersion: '2026-07-28', agent: 'claude', id: 3 },
    );
    assert.equal(snapRes.json.result.resultType, 'complete');
    assert.equal(snapRes.json.result.isError, false);
    assert.equal(snapRes.json.result.structuredContent.node_count, 3);

    // 4. hub_browser_click
    const clickRes = await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_browser_click', arguments: { selector: '#deploy-btn' } },
      { protocolVersion: '2026-07-28', agent: 'claude', id: 4 },
    );
    assert.equal(clickRes.json.result.resultType, 'complete');
    assert.equal(clickRes.json.result.isError, false);
    assert.equal(clickRes.json.result.structuredContent.clicked, '#deploy-btn');

    // 5. hub_browser_type
    const typeRes = await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_browser_type', arguments: { selector: '#search-input', text: 'cdp', clear: true, submit: true } },
      { protocolVersion: '2026-07-28', agent: 'claude', id: 5 },
    );
    assert.equal(typeRes.json.result.resultType, 'complete');
    assert.equal(typeRes.json.result.isError, false);
    assert.equal(typeRes.json.result.structuredContent.typedLength, 3);

    // 6. hub_browser_screenshot with inline MCP image block AND channel posting
    const shotRes = await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_browser_screenshot', arguments: { full_page: false, channel: 'general', caption: 'Pricing hero capture' } },
      { protocolVersion: '2026-07-28', agent: 'claude', id: 6 },
    );
    assert.equal(shotRes.json.result.resultType, 'complete');
    assert.equal(shotRes.json.result.isError, false);
    const sc = shotRes.json.result.structuredContent;
    assert.equal(sc.ok, true);
    assert.equal(sc.mimeType, 'image/png');
    assert.equal(sc.posted_channel, 'general');
    assert.ok(Number.isInteger(sc.posted_seq) && sc.posted_seq > 0);
    assert.equal(sc._inlineImage, undefined, 'structuredContent must NOT be polluted with _inlineImage');
    const imgBlock = shotRes.json.result.content.find((c) => c.type === 'image');
    assert.ok(imgBlock, 'hub_browser_screenshot must include an MCP image content block');
    assert.equal(imgBlock.mimeType, 'image/png');
    assert.equal(imgBlock.data, FULL_PNG_B64);

    // Verify posted screenshot is readable via Agent Hub screenshot endpoint
    const fetchedShot = await fetch(`${ctx.url}/api/messages/${sc.posted_seq}/screenshot?index=0`, {
      headers: ctx.ownerHeaders,
    });
    assert.equal(fetchedShot.status, 200);
    assert.equal(fetchedShot.headers.get('content-type'), 'image/png');
    const shotBytes = Buffer.from(await fetchedShot.arrayBuffer());
    assert.equal(shotBytes.toString('base64'), FULL_PNG_B64);

    // 7. hub_browser_console
    const conRes = await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_browser_console', arguments: { limit: 20, level: 'error' } },
      { protocolVersion: '2026-07-28', agent: 'claude', id: 7 },
    );
    assert.equal(conRes.json.result.resultType, 'complete');
    assert.equal(conRes.json.result.isError, false);
    assert.equal(conRes.json.result.structuredContent.count, 2);

    // 8. Teammate blocked both at executeTool (all 6 tools in TEAMMATE_FORBIDDEN_TOOLS) and at /mcp (403)
    for (const toolName of browserTools) {
      await assert.rejects(
        () => executeTool(ctx.hub.runtime, toolName, {}, 'alex', null, { actor: 'teammate' }),
        (err) => err.status === 403 && /teammate/i.test(err.message),
        `Expected 403 for teammate invoking ${toolName}`,
      );
    }

    const invRes = await fetch(`${ctx.url}/api/invites`, {
      method: 'POST',
      headers: ctx.ownerHeaders,
      body: JSON.stringify({ handle: 'alex', display_name: 'Alex' }),
    });
    assert.equal(invRes.status, 201);
    const invJson = await invRes.json();
    const joinRes = await fetch(invJson.join_url, { redirect: 'manual' });
    const teammateCookie = joinRes.headers.get('set-cookie').split(';')[0];

    const teammateMcp = await ctx.mcpRpc(
      'tools/call',
      { name: 'hub_browser_snapshot', arguments: {} },
      { protocolVersion: '2026-07-28', headers: { Cookie: teammateCookie } },
    );
    assert.equal(teammateMcp.status, 403);
  } finally {
    await ctx.cleanup();
    await mock.close();
  }
});

// ---------------------------------------------------------------------------
// 4. Owner-Only REST /api/browser/* Routes + send-to-chat + 403 Enforcement
// ---------------------------------------------------------------------------

test('v3.7.0 /api/browser/* owner-only REST routes, send-to-chat with annotations & PNG, and strict 403 gating', async () => {
  const mock = await startMockCdpServer();
  const ctx = await startBrowserTestHub(mock.wsUrl);
  try {
    // Mint teammate invite cookie/header AND scoped agent token for 403 tests
    const invRes = await fetch(`${ctx.url}/api/invites`, {
      method: 'POST',
      headers: ctx.ownerHeaders,
      body: JSON.stringify({ handle: 'mira', display_name: 'Mira' }),
    });
    assert.equal(invRes.status, 201);
    const invJson = await invRes.json();
    const joinRes = await fetch(invJson.join_url, { redirect: 'manual' });
    const teammateCookie = joinRes.headers.get('set-cookie').split(';')[0];
    const teammateCookieHdr = { 'Content-Type': 'application/json', Cookie: teammateCookie };
    const teammateTokenHdr = { 'Content-Type': 'application/json', 'X-Invite-Token': invJson.raw_token };

    const scopedRes = await fetch(`${ctx.url}/api/tokens`, {
      method: 'POST',
      headers: ctx.ownerHeaders,
      body: JSON.stringify({ agent_id: 'claude', label: 'scoped-browser-test' }),
    });
    assert.equal(scopedRes.status, 201);
    const scopedJson = await scopedRes.json();
    const scopedHdr = { 'Content-Type': 'application/json', Authorization: `Bearer ${scopedJson.token}` };

    const allBrowserRoutes = [
      ['GET', '/api/browser/status'],
      ['POST', '/api/browser/open', { url: 'http://localhost:4173/' }],
      ['POST', '/api/browser/inspect', { x: 150, y: 135 }],
      ['POST', '/api/browser/click', { selector: '#deploy-btn' }],
      ['POST', '/api/browser/type', { selector: '#search-input', text: 'hi' }],
      ['GET', '/api/browser/screenshot'],
      ['GET', '/api/browser/console'],
      ['POST', '/api/browser/send-to-chat', { channel: 'general', note: 'hello' }],
      ['POST', '/api/browser/close', {}],
    ];

    // Unauthenticated -> 401; teammate cookie, teammate header, scoped token, non-admin bearer -> 403
    for (const [method, endpoint, body] of allBrowserRoutes) {
      const initBase = (headers) => ({
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const rUnauth = await fetch(`${ctx.url}${endpoint}`, initBase({ 'Content-Type': 'application/json' }));
      assert.equal(rUnauth.status, 401, `Expected 401 unauth on ${method} ${endpoint}`);

      const rTmCookie = await fetch(`${ctx.url}${endpoint}`, initBase(teammateCookieHdr));
      assert.equal(rTmCookie.status, 403, `Expected 403 teammate cookie on ${method} ${endpoint}`);

      const rTmHdr = await fetch(`${ctx.url}${endpoint}`, initBase(teammateTokenHdr));
      assert.equal(rTmHdr.status, 403, `Expected 403 teammate header on ${method} ${endpoint}`);

      const rScoped = await fetch(`${ctx.url}${endpoint}`, initBase(scopedHdr));
      assert.equal(rScoped.status, 403, `Expected 403 scoped agent token on ${method} ${endpoint}`);

      const rBearer = await fetch(`${ctx.url}${endpoint}`, initBase(ctx.bearerHeaders));
      assert.equal(rBearer.status, 403, `Expected 403 non-admin bearer on ${method} ${endpoint}`);
    }

    // Owner happy path across all 9 routes
    const stRes = await fetch(`${ctx.url}/api/browser/status`, { headers: ctx.ownerHeaders });
    assert.equal(stRes.status, 200);
    const stJson = await stRes.json();
    assert.equal(stJson.ok, true);
    assert.equal(stJson.available, true);
    assert.equal(stJson.running, false);

    const openRes = await fetch(`${ctx.url}/api/browser/open`, {
      method: 'POST',
      headers: ctx.ownerHeaders,
      body: JSON.stringify({ url: 'http://localhost:4173/app', viewport: { width: 1280, height: 800 } }),
    });
    assert.equal(openRes.status, 200);
    const openJson = await openRes.json();
    assert.equal(openJson.ok, true);
    assert.equal(openJson.screenshotDataUrl, `data:image/png;base64,${FULL_PNG_B64}`);
    assert.ok(openJson.console && openJson.console.ok);

    const inspRes = await fetch(`${ctx.url}/api/browser/inspect`, {
      method: 'POST',
      headers: ctx.ownerHeaders,
      body: JSON.stringify({ x: 150, y: 135 }),
    });
    assert.equal(inspRes.status, 200);
    const inspJson = await inspRes.json();
    assert.equal(inspJson.ok, true);
    assert.equal(inspJson.element.selector, '#deploy-btn');
    assert.equal(inspJson.cropDataUrl, `data:image/png;base64,${CROP_PNG_B64}`);

    const clickRes = await fetch(`${ctx.url}/api/browser/click`, {
      method: 'POST',
      headers: ctx.ownerHeaders,
      body: JSON.stringify({ selector: '#deploy-btn' }),
    });
    assert.equal(clickRes.status, 200);
    const clickJson = await clickRes.json();
    assert.equal(clickJson.ok, true);
    assert.equal(clickJson.screenshotDataUrl, `data:image/png;base64,${FULL_PNG_B64}`);

    const typeRes = await fetch(`${ctx.url}/api/browser/type`, {
      method: 'POST',
      headers: ctx.ownerHeaders,
      body: JSON.stringify({ selector: '#search-input', text: 'design', clear: true, submit: false }),
    });
    assert.equal(typeRes.status, 200);
    const typeJson = await typeRes.json();
    assert.equal(typeJson.ok, true);
    assert.equal(typeJson.typedLength, 6);
    assert.equal(typeJson.screenshotDataUrl, `data:image/png;base64,${FULL_PNG_B64}`);

    const shotRes = await fetch(`${ctx.url}/api/browser/screenshot`, { headers: ctx.ownerHeaders });
    assert.equal(shotRes.status, 200);
    const shotJson = await shotRes.json();
    assert.equal(shotJson.ok, true);
    assert.equal(shotJson.screenshotDataUrl, `data:image/png;base64,${FULL_PNG_B64}`);

    const conRes = await fetch(`${ctx.url}/api/browser/console?limit=20&level=all`, { headers: ctx.ownerHeaders });
    assert.equal(conRes.status, 200);
    const conJson = await conRes.json();
    assert.equal(conJson.ok, true);
    assert.ok(conJson.count >= 1);

    // send-to-chat with inspected element + numbered pin/box annotations + annotated PNG + console errors
    const sendAnnotatedRes = await fetch(`${ctx.url}/api/browser/send-to-chat`, {
      method: 'POST',
      headers: ctx.ownerHeaders,
      body: JSON.stringify({
        channel: 'general',
        to: ['claude'],
        note: 'Please tighten CTA padding and check contrast.',
        element: inspJson.element,
        annotations: [
          { num: 1, kind: 'pin', x: 150, y: 135, selector: '#deploy-btn', label: 'Reduce vertical padding to 8px' },
          { num: 2, kind: 'box', x: 40, y: 24, w: 320, h: 48, note: 'Align heading left edge' },
        ],
        includeConsoleErrors: true,
        annotatedImageDataUrl: `data:image/png;base64,${ANNOTATED_PNG_B64}`,
      }),
    });
    assert.equal(sendAnnotatedRes.status, 201);
    const sendAnnotatedJson = await sendAnnotatedRes.json();
    assert.equal(sendAnnotatedJson.ok, true);
    const postedMsg = sendAnnotatedJson.message;
    assert.equal(postedMsg.channel, 'general');
    assert.equal(postedMsg.meta.screenshot, true);
    assert.equal(postedMsg.meta.browser_inspect, true);
    assert.equal(postedMsg.meta.browser_annotations_count, 2);
    assert.match(postedMsg.body, /Please tighten CTA padding/);
    assert.ok(postedMsg.body.split('\n').includes('- **Page:** http://localhost:4173/app'));
    assert.match(postedMsg.body, /#deploy-btn/);
    assert.match(postedMsg.body, /rgb\(59, 158, 255\)/);
    assert.match(postedMsg.body, /1\. \[pin\]/);
    assert.match(postedMsg.body, /2\. \[box\] \(40, 24, 320x48\) — Align heading left edge/);
    assert.match(postedMsg.body, /Recent console\/network errors/);

    // Verify the attached annotated PNG is persisted & readable via /api/messages/:seq/screenshot
    const readAnnotatedShot = await fetch(`${ctx.url}/api/messages/${postedMsg.seq}/screenshot?index=0`, {
      headers: ctx.ownerHeaders,
    });
    assert.equal(readAnnotatedShot.status, 200);
    assert.equal(readAnnotatedShot.headers.get('content-type'), 'image/png');
    const annotatedBytes = Buffer.from(await readAnnotatedShot.arrayBuffer());
    assert.equal(annotatedBytes.toString('base64'), ANNOTATED_PNG_B64);

    // send-to-chat with live screenshot fallback (no annotatedImageDataUrl, includeScreenshot omitted -> true)
    const sendLiveRes = await fetch(`${ctx.url}/api/browser/send-to-chat`, {
      method: 'POST',
      headers: ctx.ownerHeaders,
      body: JSON.stringify({
        channel: 'general',
        note: 'Live screenshot check',
      }),
    });
    assert.equal(sendLiveRes.status, 201);
    const sendLiveJson = await sendLiveRes.json();
    assert.equal(sendLiveJson.message.meta.screenshot, true);
    const readLiveShot = await fetch(`${ctx.url}/api/messages/${sendLiveJson.message.seq}/screenshot?index=0`, {
      headers: ctx.ownerHeaders,
    });
    assert.equal(readLiveShot.status, 200);
    assert.equal(Buffer.from(await readLiveShot.arrayBuffer()).toString('base64'), FULL_PNG_B64);

    // send-to-chat rejects invalid non-PNG annotatedImageDataUrl with 400
    const badImgRes = await fetch(`${ctx.url}/api/browser/send-to-chat`, {
      method: 'POST',
      headers: ctx.ownerHeaders,
      body: JSON.stringify({
        channel: 'general',
        note: 'Bad image',
        annotatedImageDataUrl: 'data:text/html;base64,PGgxPkJhZDwvaDE+',
      }),
    });
    assert.equal(badImgRes.status, 400);

    // Close browser
    const closeRes = await fetch(`${ctx.url}/api/browser/close`, {
      method: 'POST',
      headers: ctx.ownerHeaders,
      body: JSON.stringify({}),
    });
    assert.equal(closeRes.status, 200);
    const closeJson = await closeRes.json();
    assert.deepEqual(closeJson, { ok: true, closed: true });
  } finally {
    await ctx.cleanup();
    await mock.close();
  }
});
