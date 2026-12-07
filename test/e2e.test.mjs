import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createHubServer } from '../src/server.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STDIO_SCRIPT = path.resolve(__dirname, '..', 'mcp-stdio.mjs');

test('owner notifications only accompany new, direct, non-silent room messages', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-owner-mention-'));
  const token = 'fixture-token';
  const owner = 'fixtureowner';
  const hub = createHubServer({ host: '127.0.0.1', port: 0, dataDir, token, defaultHuman: owner, aliases: { boss: owner }, seed: false, bridgeEnabled: false, runnersEnabled: false });
  const stop = new AbortController();
  try {
    const { url } = await hub.listen();
    const auth = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    async function post(body, options = {}) {
      const response = await fetch(url + '/api/messages', { method: 'POST', headers: auth, body: JSON.stringify({ body, sender: 'teammate', ...options }) });
      assert.equal(response.status, 201);
      return (await response.json()).message.seq;
    }
    await post('hello', { sender: owner });
    await post('@boss older mention');
    const login = await fetch(url + '/api/auth/login', { method: 'POST', headers: auth, body: JSON.stringify({ token }) });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(8000)]);
    const streams = await Promise.all([{ Cookie: cookie }, auth].map(headers => fetch(url + '/events?since_seq=0', { headers, signal })));
    const direct = await post('@boss private words');
    const addressed = await post('separate private words', { to: [owner] });
    await post('@all room announcement');
    await post('@boss silent mention', { wake: false });
    await post('@boss note to myself', { sender: owner });
    const edit = await post('ordinary text');
    const updated = await fetch(`${url}/api/messages/${edit}`, { method: 'PATCH', headers: auth, body: JSON.stringify({ body: '@boss edited words' }) });
    assert.ok(updated.ok);
    const end = await post('end of test');
    const notifications = await Promise.all(streams.map(async stream => {
      assert.ok(stream.ok);
      const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
      let text = '';
      while (!text.includes(`id: ${end}\nevent: message\n`)) {
        const { value, done } = await reader.read();
        assert.equal(done, false);
        text += value;
      }
      return [...text.matchAll(/^event: owner_mention\ndata: (.+)$/gm)].map(match => JSON.parse(match[1]));
    }));
    assert.deepEqual(notifications, [[direct, addressed].map(seq => ({ seq, channel: 'general', sender: 'teammate' })), []]);
  } finally {
    stop.abort();
    await hub.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('signed-in users can see the desktop scan time and app names when managed agents are disabled', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-client-list-'));
  const desktopInventoryFile = path.join(dataDir, 'fixture-inventory.json');
  const token = 'fixture-token';
  const hub = createHubServer({ host: '127.0.0.1', port: 0, dataDir, desktopInventoryFile, token, seed: false, bridgeEnabled: false, runnersEnabled: false });
  try {
    const { url } = await hub.listen();
    const endpoint = url + '/api/runner/detected-clients';
    assert.equal((await fetch(endpoint)).status, 401);
    assert.equal((await fetch(endpoint, { headers: { Authorization: `Bearer ${token}` } })).status, 403);
    const login = await fetch(url + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
    const headers = { Cookie: login.headers.get('set-cookie').split(';')[0] };
    assert.deepEqual(await (await fetch(endpoint, { headers })).json(), { available: false, checked_at: null, clients: [] });
    const now = Date.now();
    for (const clients of [['Codex desktop', 'Oh My Pi CLI'], []]) {
      fs.writeFileSync(desktopInventoryFile, JSON.stringify({ checked_at_ms: now, clients }));
      assert.deepEqual(await (await fetch(endpoint, { headers })).json(), { available: true, checked_at: new Date(now).toISOString(), clients });
    }
    fs.writeFileSync(desktopInventoryFile, '{');
    assert.equal((await fetch(endpoint, { headers })).status, 503);
  } finally {
    await hub.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('screenshots stay private, survive restarts, and are exported before deleting their channel', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-image-'));
  const fixtures = [
    { mime: 'image/png', base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aS7sAAAAASUVORK5CYII=' },
    { mime: 'image/gif', base64: 'R0lGODdhAgACAIEAAAAA/wAAAAAAAAAAACwAAAAAAgACAAAIBgABCAQQEAA7' },
    { mime: 'image/webp', base64: 'UklGRjoAAABXRUJQVlA4IC4AAACQAQCdASoCAAIAAUAmJaACdLoAA5gA/vtV4/+lwf/S4P/pcH/pcH8bss4bpAAA' },
  ];
  const options = { host: '127.0.0.1', port: 0, dataDir, token: 'fixture-token', seed: false, bridgeEnabled: false, runnersEnabled: false };
  const headers = { Authorization: 'Bearer fixture-token', 'Content-Type': 'application/json', 'X-Hub-Screenshot': '1' };
  let hub = createHubServer(options);
  try {
    let { url } = await hub.listen();
    const submit = (image) => fetch(`${url}/api/messages`, { method: 'POST', headers, body: JSON.stringify({ channel: 'sketches', screenshot: image }) });
    assert.equal((await submit('YWJj')).status, 400);
    const saved = [];
    const imageUrl = (seq, index = 0) => `${url}/api/messages/${seq}/screenshot?index=${index}`;
    for (const fixture of fixtures) {
      const truncated = Buffer.from(fixture.base64, 'base64').subarray(0, -1).toString('base64');
      assert.equal((await submit(truncated)).status, 400);
      const response = await submit(fixture.base64);
      assert.equal(response.status, 201);
      const { message } = await response.json();
      assert.equal(message.meta.screenshot, true);
      assert.equal(message.body, 'Screenshot');
      assert.ok(!JSON.stringify(message).includes(fixture.base64));
      assert.equal((await fetch(imageUrl(message.seq))).status, 401);
      saved.push({ seq: message.seq, ...fixture });
    }
    const submitGroup = (screenshots, extra = {}) => fetch(`${url}/api/messages`, {
      method: 'POST', headers, body: JSON.stringify({ channel: 'sketches', screenshots, ...extra }),
    });
    const images = fixtures.map(({ base64 }) => base64);
    assert.equal((await submitGroup([...images, 'not-an-image'])).status, 400);
    assert.equal((await submitGroup(Array(9).fill(images[0]))).status, 413);
    assert.equal((await submitGroup([])).status, 400);
    const response = await submitGroup(images, { reply_to: saved[0].seq });
    assert.equal(response.status, 201);
    const { message: group } = await response.json();
    assert.equal(group.seq, saved.at(-1).seq + 1);
    assert.equal(group.reply_to, saved[0].seq);
    assert.equal(group.meta.screenshot_count, 3);
    assert.equal(group.body, '3 screenshots');
    fixtures.forEach((fixture, index) => {
      assert.ok(!JSON.stringify(group).includes(fixture.base64));
      saved.push({ seq: group.seq, ...(index ? { index } : {}), ...fixture });
    });
    assert.equal((await fetch(imageUrl(group.seq, 1))).status, 401);
    assert.equal((await fetch(imageUrl(group.seq, 1) + '&workspace_id=another', { headers })).status, 404);
    assert.equal((await fetch(imageUrl(group.seq, 3), { headers })).status, 404);
    const deleted = (await (await submitGroup(images)).json()).message;
    assert.equal((await fetch(`${url}/api/messages/${deleted.seq}`, { method: 'DELETE', headers })).status, 200);
    assert.equal((await fetch(imageUrl(deleted.seq, 1), { headers })).status, 404);
    await hub.close();
    hub = createHubServer(options);
    ({ url } = await hub.listen());
    for (const { seq, index, mime, base64 } of saved) {
      const image = await fetch(imageUrl(seq, index), { headers });
      assert.equal(image.headers.get('content-type'), mime);
      assert.deepEqual(Buffer.from(await image.arrayBuffer()), Buffer.from(base64, 'base64'));
    }
    const login = await fetch(url + '/api/auth/login', { method: 'POST', headers, body: JSON.stringify({ token: options.token }) });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const deletion = await fetch(url + '/api/channels/sketches', { method: 'DELETE', headers: { Cookie: cookie } });
    assert.equal(deletion.status, 200);
    const { export_path } = await deletion.json();
    assert.deepEqual(JSON.parse(fs.readFileSync(export_path, 'utf8')).screenshots, saved);
    for (const { seq, index } of saved) assert.equal((await fetch(imageUrl(seq, index), { headers })).status, 404);
  } finally {
    await hub.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('MCP reads, threads, waits, and inbox files deliver authorized screenshots with bounded image blocks', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-mcp-images-'));
  const busDir = path.join(dataDir, 'bus');
  fs.mkdirSync(path.join(busDir, 'inbox', 'viewer'), { recursive: true });
  const token = 'fixture-token';
  const hub = createHubServer({ host: '127.0.0.1', port: 0, dataDir, busDir, token,
    defaultHuman: 'owner', seed: false, bridgeEnabled: true, runnersEnabled: false });
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aS7sAAAAASUVORK5CYII=';
  const gif = 'R0lGODdhAgACAIEAAAAA/wAAAAAAAAAAACwAAAAAAgACAAAIBgABCAQQEAA7';
  const webp = 'UklGRjoAAABXRUJQVlA4IC4AAACQAQCdASoCAAIAAUAmJaACdLoAA5gA/vtV4/+lwf/S4P/pcH/pcH8bss4bpAAA';
  try {
    const { url } = await hub.listen();
    hub.db.upsertAgent({ id: 'viewer', status: 'online' });
    const scopedToken = hub.db.createParticipantToken({ agent_id: 'viewer' }).token;
    const ownerHeaders = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    const scopedHeaders = { Authorization: `Bearer ${scopedToken}`, 'Content-Type': 'application/json' };
    const post = async (body) => {
      const response = await fetch(`${url}/api/messages`, { method: 'POST',
        headers: { ...ownerHeaders, 'X-Hub-Screenshot': body.screenshots ? '1' : '0' },
        body: JSON.stringify({ sender: 'sender', channel: 'general', ...body }) });
      assert.equal(response.status, 201);
      return (await response.json()).message;
    };
    const mcpCall = async (name, args = {}) => {
      const response = await fetch(`${url}/mcp`, { method: 'POST', headers: scopedHeaders,
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
      assert.equal(response.status, 200);
      return (await response.json()).result;
    };
    const imageBlocks = (result) => result.content.filter((block) => block.type === 'image');

    const root = await post({ body: 'gallery for viewer', to: ['viewer'], screenshots: [png, gif, webp] });
    const screenshotDir = path.join(dataDir, 'screenshots');
    assert.equal(fs.existsSync(path.join(screenshotDir, `${root.seq}_2.webp`)), true, 'new screenshots are cached on post');
    const read = await mcpCall('hub_read', { since_seq: root.seq - 1, limit: 1 });
    assert.equal(read.isError, false);
    assert.deepEqual(imageBlocks(read).map((block) => block.mimeType), ['image/png', 'image/gif', 'image/webp']);
    assert.deepEqual(imageBlocks(read).map((block) => block.data), [png, gif, webp]);
    assert.deepEqual(JSON.parse(read.content[0].text), read.structuredContent);
    const metadata = read.structuredContent.messages[0].screenshots;
    assert.deepEqual(metadata.map(({ index, path: filePath }) => [index, filePath]), [
      [0, path.join(screenshotDir, `${root.seq}_0.png`)],
      [1, path.join(screenshotDir, `${root.seq}_1.gif`)],
      [2, path.join(screenshotDir, `${root.seq}_2.webp`)],
    ]);
    for (const item of metadata) {
      assert.equal(item.delivery, 'image');
      assert.deepEqual(fs.readFileSync(item.path), Buffer.from([png, gif, webp][item.index], 'base64'));
    }
    const inbox = fs.readdirSync(path.join(busDir, 'inbox', 'viewer'))
      .map((name) => fs.readFileSync(path.join(busDir, 'inbox', 'viewer', name), 'utf8'))
      .find((body) => body.includes(`hub_seq: ${root.seq}`));
    assert.ok(inbox);
    const inboxMetadata = JSON.parse(/^screenshots: (.+)$/m.exec(inbox)[1]);
    assert.deepEqual(inboxMetadata, metadata.map(({ index, mime, bytes, path: filePath }) => ({ index, mime, bytes, path: filePath })));

    const plain = await post({ body: 'no image' });
    const plainRead = await mcpCall('hub_read', { since_seq: root.seq, limit: 1 });
    assert.deepEqual(plainRead.structuredContent.messages[0].screenshots, []);
    assert.deepEqual(imageBlocks(plainRead), []);
    assert.equal(plainRead.content.length, 1);

    const reply = await post({ body: 'reply image', reply_to: root.seq, screenshots: [gif] });
    const thread = await mcpCall('hub_thread', { seq: reply.seq });
    assert.deepEqual([thread.structuredContent.root.seq, ...thread.structuredContent.replies.map((m) => m.seq)], [root.seq, reply.seq]);
    assert.deepEqual(imageBlocks(thread).map((block) => block.data), [png, gif, webp, gif]);

    const waited = await post({ body: 'wait image', to: ['viewer'], screenshots: [webp] });
    const wait = await mcpCall('hub_wait', { since_seq: reply.seq, timeout_seconds: 1 });
    assert.deepEqual(wait.structuredContent.messages.map((m) => m.seq), [waited.seq]);
    assert.deepEqual(imageBlocks(wait).map((block) => block.data), [webp]);

    const deleted = await post({ body: 'delete image', to: ['viewer'], screenshots: [png] });
    const deletedPath = path.join(screenshotDir, `${deleted.seq}_0.png`);
    assert.equal(fs.existsSync(deletedPath), true);
    assert.equal((await fetch(`${url}/api/messages/${deleted.seq}`, { method: 'DELETE', headers: ownerHeaders })).status, 200);
    assert.equal(fs.existsSync(deletedPath), false);
    const deletedThread = await mcpCall('hub_thread', { seq: deleted.seq });
    assert.deepEqual(deletedThread.structuredContent.root.screenshots, []);
    assert.deepEqual(imageBlocks(deletedThread), []);

    hub.db.upsertAgent({ id: 'viewer', metadata: { excluded_channels: ['private'] } });
    const hidden = await post({ channel: 'private', body: 'private image', to: ['viewer'], reply_to: root.seq, screenshots: [png] });
    assert.equal(fs.existsSync(path.join(screenshotDir, `${hidden.seq}_0.png`)), true);
    const filtered = await mcpCall('hub_read', { channel: 'all', since_seq: hidden.seq - 1 });
    assert.equal(filtered.structuredContent.messages.some((m) => m.seq === hidden.seq), false);
    assert.deepEqual(imageBlocks(filtered), []);
    const filteredThread = await mcpCall('hub_thread', { seq: root.seq });
    assert.equal(filteredThread.structuredContent.replies.some((m) => m.seq === hidden.seq), false);
    assert.equal((await mcpCall('hub_thread', { seq: hidden.seq })).isError, true);
    assert.equal((await mcpCall('hub_wait', { channel: 'private', timeout_seconds: 1 })).isError, true);
    assert.equal((await fetch(`${url}/api/messages/${root.seq}/screenshot`, { headers: scopedHeaders })).status, 200);
    assert.equal((await fetch(`${url}/api/messages/${hidden.seq}/screenshot`, { headers: scopedHeaders })).status, 403);
    assert.equal((await mcpCall('hub_get_screenshot', { seq: hidden.seq, index: 0 })).isError, true);
    const resourceCall = async (seq) => {
      const response = await fetch(`${url}/mcp`, { method: 'POST', headers: scopedHeaders,
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'resources/read', params: { uri: `hub://threads/${seq}` } }) });
      assert.equal(response.status, 200);
      return await response.json();
    };
    const resourceThread = await resourceCall(root.seq);
    assert.equal(JSON.parse(resourceThread.result.contents[0].text).replies.some((m) => m.seq === hidden.seq), false);
    assert.equal((await resourceCall(hidden.seq)).error.code, -32003);

    const nextSeq = hub.db.getLatestSeq() + 1;
    const stale = Buffer.from(png, 'base64');
    stale[20] ^= 1;
    fs.writeFileSync(path.join(screenshotDir, `${nextSeq}_0.png`), stale);
    const capped = hub.db.postMessage({ channel: 'general', sender: 'sender', body: 'eight screenshots',
      screenshots: Array.from({ length: 8 }, () => ({ mime: 'image/png', image: Buffer.from(png, 'base64') })) });
    assert.equal(capped.seq, nextSeq);
    assert.deepEqual(fs.readFileSync(path.join(screenshotDir, `${capped.seq}_0.png`)), Buffer.from(png, 'base64'));
    fs.unlinkSync(path.join(screenshotDir, `${capped.seq}_7.png`)); // Simulate a pre-cache legacy image.
    const capResult = await mcpCall('hub_read', { since_seq: capped.seq - 1 });
    assert.equal(imageBlocks(capResult).length, 6);
    assert.deepEqual(capResult.structuredContent.messages[0].screenshots.map((item) => item.delivery),
      ['image', 'image', 'image', 'image', 'image', 'image', 'omitted', 'omitted']);
    assert.deepEqual(capResult.structuredContent.messages[0].screenshots.slice(6).map((item) => item.omit_reason), ['image_limit', 'image_limit']);
    assert.equal(capResult.structuredContent.messages[0].screenshots[7].path, null);
    assert.equal(fs.existsSync(path.join(screenshotDir, `${capped.seq}_7.png`)), false);
    const fetched = await mcpCall('hub_get_screenshot', { seq: capped.seq, index: 7 });
    assert.deepEqual(imageBlocks(fetched).map((block) => block.data), [png]);
    assert.equal(fs.existsSync(fetched.structuredContent.screenshot.path), true);

    const large = Buffer.alloc(5 * 1024 * 1024);
    large.write('GIF89a'); large.writeUInt16LE(1, 6); large.writeUInt16LE(1, 8); large[large.length - 1] = 0x3b;
    const byteCapped = hub.db.postMessage({ channel: 'general', sender: 'sender', body: 'large screenshots',
      screenshots: [{ mime: 'image/gif', image: large }, { mime: 'image/gif', image: large }] });
    fs.unlinkSync(path.join(screenshotDir, `${byteCapped.seq}_1.gif`)); // Simulate a pre-cache legacy image.
    const byteResult = await mcpCall('hub_read', { since_seq: byteCapped.seq - 1 });
    assert.equal(imageBlocks(byteResult).length, 1);
    assert.equal(byteResult.structuredContent.messages[0].screenshots[1].omit_reason, 'byte_limit');
    assert.equal(byteResult.structuredContent.messages[0].screenshots[1].path, null);
    assert.equal(fs.existsSync(path.join(screenshotDir, `${byteCapped.seq}_1.gif`)), false);
    const fetchedLarge = await mcpCall('hub_get_screenshot', { seq: byteCapped.seq, index: 1 });
    assert.equal(imageBlocks(fetchedLarge).length, 1);
    assert.equal(fs.existsSync(fetchedLarge.structuredContent.screenshot.path), true);
  } finally {
    await hub.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('browser sessions are stable across restarts and distinct for each Hub data directory', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-cookie-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  async function cookieFor(directory) {
    const hub = createHubServer({ host: '127.0.0.1', port: 0, dataDir: path.join(root, directory),
      token: 'fixture-token', seed: false, bridgeEnabled: false, runnersEnabled: false });
    try {
      const { url } = await hub.listen();
      const response = await fetch(`${url}/api/auth/login`, { method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: 'ahub_session=live-fixture' },
        body: JSON.stringify({ token: 'fixture-token' }) });
      assert.equal(response.status, 200);
      const [cookie] = response.headers.getSetCookie();
      assert.match(cookie, /^ahub_session_[a-f0-9]{20}=/);
      return cookie.split(';')[0];
    } finally {
      await hub.close();
    }
  }
  const first = await cookieFor('one');
  assert.equal(await cookieFor('one'), first);
  assert.notEqual(await cookieFor('two'), first);
});

test('Full E2E: auth, security headers, REST CRUD, SSE replay, abortable wait, bridge, and concurrent MCP', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-e2e-'));
  const busDir = path.join(tmpDir, 'bus');
  fs.mkdirSync(path.join(busDir, 'inbox', 'claude'), { recursive: true });
  fs.mkdirSync(path.join(busDir, 'inbox', 'codex'), { recursive: true });
  fs.mkdirSync(path.join(busDir, 'inbox', 'gemini'), { recursive: true });

  const token = 'ahub_test_token_0123456789abcdef0123456789abcdef';
  const hub = createHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: tmpDir,
    token,
    busDir,
    bridgeEnabled: true,
    bridgeRoutingRules: [{ pattern: 'database|sqlite', channel: 'decisions' }],
    seed: true,
  });

  const { url } = await hub.listen();
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };

  try {
    // 1. Health, Auth, Origin, Strict CSP, and Static Asset Security
    const health = await fetch(`${url}/health`);
    assert.equal(health.status, 200);
    const healthJson = await health.json();
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.fts, true);

    assert.equal((await fetch(`${url}/api/overview`)).status, 401);
    assert.equal(
      (await fetch(`${url}/api/overview`, { headers: { ...headers, Origin: 'https://evil.example.com' } })).status,
      403,
    );

    const htmlRes = await fetch(`${url}/`);
    assert.equal(htmlRes.status, 200);
    const csp = htmlRes.headers.get('content-security-policy') || '';
    assert.ok(csp.includes("script-src 'self'"));
    assert.ok(!csp.includes('unsafe-inline'), `CSP must not allow unsafe-inline: ${csp}`);
    assert.equal(htmlRes.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(htmlRes.headers.get('x-frame-options'), 'DENY');

    const cssRes = await fetch(`${url}/assets/app.css`);
    assert.equal(cssRes.status, 200);
    const jsRes = await fetch(`${url}/assets/app.js`);
    assert.equal(jsRes.status, 200);
    const favRes = await fetch(`${url}/favicon.svg`);
    assert.equal(favRes.status, 200);
    const manRes = await fetch(`${url}/manifest.webmanifest`);
    assert.equal(manRes.status, 200);
    assert.match(manRes.headers.get('content-type') || '', /application\/manifest\+json/i);
    const manifest = await manRes.json();
    assert.equal(manifest.display, 'standalone');
    assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 2);

    // Path traversal blocked (both normalized and encoded)
    const travRes = await fetch(`${url}/assets/%2e%2e/server.mjs`, { headers });
    assert.ok(travRes.status === 403 || travRes.status === 404, `Expected 403/404, got ${travRes.status}`);
    const travRes2 = await fetch(`${url}/assets/..%2f..%2fserver.mjs`, { headers });
    assert.equal(travRes2.status, 403, `Encoded traversal inside /assets must return 403, got ${travRes2.status}`);

    // 2. One-click login cookie & logout
    const expiredLink = await fetch(`${url}/?token=expired`, { redirect: 'manual' });
    assert.equal(expiredLink.status, 302);
    assert.equal(expiredLink.headers.get('location'), '/');
    assert.equal(expiredLink.headers.get('set-cookie'), null);
    const loginRedirect = await fetch(`${url}/?token=${token}`, { redirect: 'manual' });
    assert.equal(loginRedirect.status, 302);
    const setCookie = loginRedirect.headers.get('set-cookie') || '';
    assert.match(setCookie, /^ahub_session_[a-f0-9]{20}=/);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Strict/i);
    const cookieHeader = setCookie.split(';')[0];
    assert.equal((await fetch(`${url}/api/overview`, { headers: { Cookie: cookieHeader } })).status, 200);
    const [cookieName, value] = cookieHeader.split('=');
    const legacy = `ahub_session=${value}`;
    assert.equal((await fetch(`${url}/api/overview`, { headers: { Cookie: legacy } })).status, 401);
    const logout = await fetch(`${url}/api/auth/logout`, { method:'POST', headers:{ Cookie: `${legacy}; ${cookieHeader}` } });
    assert.equal(logout.headers.get('set-cookie').split(';')[0], `${cookieName}=`);

    // 3. Messages, Threads, Pagination, Reactions, Pins, Edit, Delete
    const post1 = await (
      await fetch(`${url}/api/messages`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          channel: 'work',
          sender: 'gemini',
          kind: 'handoff',
          subject: 'API refactor ready',
          body: 'Hey @claude and @codex, review src/server.mjs changes.',
          files: ['src/server.mjs'],
        }),
      })
    ).json();
    assert.equal(post1.message.sender, 'gemini');
    assert.ok(post1.message.mentions.includes('claude'));
    assert.ok(post1.message.mentions.includes('codex'));
    assert.equal(post1.bus_delivered.length, 2, 'Must drop wake files for claude and codex');

    // Bridge zero-echo verification
    const sync0 = await (await fetch(`${url}/api/bridge/sync`, { method: 'POST', headers })).json();
    assert.equal(sync0.imported, 0, 'Outbound hub wake file must never re-import');

    // Inbound bridge import with custom routing rule
    fs.writeFileSync(
      path.join(busDir, 'inbox', 'gemini', '20261126T040000Z-from-claude-sqlite-note.md'),
      '---\nto: gemini\nfrom: claude\nsubject: SQLite WAL indexing note\nsent_utc: 2026-11-26T04:00:00Z\n---\n\nDatabase FTS5 looks solid.',
      'utf8',
    );
    const sync1 = await (await fetch(`${url}/api/bridge/sync`, { method: 'POST', headers })).json();
    assert.equal(sync1.imported, 1);
    const decMsgs = await (await fetch(`${url}/api/messages?channel=decisions`, { headers })).json();
    assert.ok(decMsgs.messages.some((m) => m.body.includes('Database FTS5 looks solid')));

    // Reply + thread + reaction + pin + edit
    const replyRes = await (
      await fetch(`${url}/api/messages`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          channel: 'work',
          sender: 'claude',
          reply_to: post1.message.seq,
          body: 'Reviewing now!',
        }),
      })
    ).json();

    const reactRes = await (
      await fetch(`${url}/api/messages/${post1.message.seq}/reactions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ agent: 'codex', reaction: 'ack' }),
      })
    ).json();
    assert.equal(reactRes.added, true);

    await fetch(`${url}/api/messages/${post1.message.seq}/pin`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ pinned: true }),
    });

    const threadJson = await (await fetch(`${url}/api/messages/${replyRes.message.seq}/thread`, { headers })).json();
    assert.equal(threadJson.root.seq, post1.message.seq);
    assert.equal(threadJson.root.pinned, true);
    assert.equal(threadJson.replies.length, 1);

    const pinnedOnly = await (await fetch(`${url}/api/messages?channel=work&pinned=true`, { headers })).json();
    assert.equal(pinnedOnly.messages.length, 1);

    const beforeRes = await (await fetch(`${url}/api/messages?channel=work&before_seq=${replyRes.message.seq}`, { headers })).json();
    assert.ok(beforeRes.messages.every((m) => m.seq < replyRes.message.seq));

    // 4. SSE Last-Event-ID replay
    const replayController = new AbortController();
    const sseRes = await fetch(`${url}/events`, {
      headers: { Authorization: `Bearer ${token}`, 'Last-Event-ID': String(post1.message.seq - 1) },
      signal: replayController.signal,
    });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();
    let sseBuf = '';
    for (let i = 0; i < 6; i++) {
      const { value, done } = await reader.read();
      if (done) break;
      sseBuf += decoder.decode(value, { stream: true });
      if (sseBuf.includes(`id: ${post1.message.seq}`)) break;
    }
    replayController.abort();
    assert.ok(sseBuf.includes(`id: ${post1.message.seq}`), 'SSE must replay missed messages after Last-Event-ID');

    // 5. Abortable wait cleanup + fast wakeup
    const abortCtrl = new AbortController();
    const abortedWait = fetch(`${url}/api/wait?agent=cursor&since_seq=999999&timeout=30`, {
      headers,
      signal: abortCtrl.signal,
    }).catch(() => {});
    await new Promise((r) => setTimeout(r, 60));
    abortCtrl.abort();
    await abortedWait;
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(hub.runtime.getActiveWaiters().has('cursor'), false, 'Disconnected waiter must be removed immediately');

    // 6. Claims conflict + PATCH + DELETE & Ledger CRUD
    const c1 = await fetch(`${url}/api/claims`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ scope_key: 'web:ui-theme', project: 'web', target: 'Theme system', owner: 'gemini' }),
    });
    assert.equal(c1.status, 200);
    const cConflict = await fetch(`${url}/api/claims`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ scope_key: 'web:ui-theme', project: 'web', target: 'Theme system', owner: 'codex' }),
    });
    assert.equal(cConflict.status, 409);

    const fCreate = await (
      await fetch(`${url}/api/findings`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ project: 'web', kind: 'decision', title: 'Use strict CSP', severity: 'high', status: 'valid', owner: 'gemini' }),
      })
    ).json();
    assert.ok(fCreate.finding.id);

    const fPatch = await (
      await fetch(`${url}/api/findings/${fCreate.finding.id}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ status: 'resolved' }),
      })
    ).json();
    assert.equal(fPatch.finding.status, 'resolved');

    // 7. Streamable HTTP MCP round-trip (tools, resources, prompts)
    const initRes = await fetch(`${url}/mcp?agent=claude`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }),
    });
    assert.equal(initRes.status, 200);
    const sid = initRes.headers.get('mcp-session-id');
    assert.ok(sid);

    const toolsJson = await (
      await fetch(`${url}/mcp`, {
        method: 'POST',
        headers: { ...headers, 'Mcp-Session-Id': sid },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
      })
    ).json();
    assert.ok(toolsJson.result.tools.length >= 15);

    const promptsJson = await (
      await fetch(`${url}/mcp`, {
        method: 'POST',
        headers: { ...headers, 'Mcp-Session-Id': sid },
        body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'prompts/list', params: {} }),
      })
    ).json();
    assert.ok(promptsJson.result.prompts.length >= 2);

    // 8. Concurrent Stdio MCP proxy — hub_wait MUST NOT block concurrent ping!
    const latestSeq = hub.db.getLatestSeq();
    const stdioEvents = await new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        ['--no-warnings', STDIO_SCRIPT, '--agent', 'codex', '--url', url, '--data-dir', tmpDir],
        { env: { ...process.env, AGENT_HUB_TOKEN: token }, stdio: ['pipe', 'pipe', 'pipe'] },
      );
      const received = [];
      let buf = '';
      let err = '';
      let wokePosted = false;
      child.stdout.on('data', (d) => {
        buf += d.toString('utf8');
        let idx;
        while ((idx = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (line) {
            const parsed = JSON.parse(line);
            received.push({ ts: Date.now(), msg: parsed });
            // Deterministically post wake message ONLY after concurrent ping (id=21) succeeds
            if (parsed.id === 21 && !wokePosted) {
              wokePosted = true;
              fetch(`${url}/api/messages`, {
                method: 'POST',
                headers,
                body: JSON.stringify({ channel: 'general', sender: 'human', body: 'Wake up @codex!' }),
              }).then(() => child.stdin.end());
            }
          }
        }
      });
      child.stderr.on('data', (d) => { err += d.toString('utf8'); });
      child.on('error', reject);
      child.on('close', () => resolve({ received, err }));

      // Fire a 10s blocking hub_wait FIRST, then immediately send ping
      child.stdin.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: 20,
          method: 'tools/call',
          params: { name: 'hub_wait', arguments: { since_seq: latestSeq, timeout_seconds: 10 } },
        })}\n`,
      );
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 21, method: 'ping', params: {} })}\n`);
    });

    assert.equal(stdioEvents.received.length, 2, `Expected 2 pure JSON-RPC lines; stderr=${stdioEvents.err}`);
    // Ping (id 21) MUST arrive BEFORE hub_wait (id 20) wakes at 250ms!
    assert.equal(stdioEvents.received[0].msg.id, 21, 'Concurrent ping must not be head-of-line blocked by hub_wait');
    assert.equal(stdioEvents.received[1].msg.id, 20);
    assert.equal(stdioEvents.received[1].msg.result.structuredContent.woke, true);

    // 9. Structured handoff card via MCP hub_handoff (APP-PLAN §11 #13)
    const handoffRes = await (
      await fetch(`${url}/mcp?agent=neon`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 30,
          method: 'tools/call',
          params: {
            name: 'hub_handoff',
            arguments: {
              channel: 'work',
              to: ['claude'],
              kind: 'card',
              title: 'Rounding dust liquidation candidate',
              severity: 'high',
              payout_range: '$5k–$25k',
              source_url: 'https://github.com/org/repo/blob/main/src/Vault.sol#L42',
              files: ['src/Vault.sol:42'],
              status: 'needs-review',
              body: '@claude please verify PoC.',
            },
          },
        }),
      })
    ).json();
    assert.equal(handoffRes.result.isError, false);
    assert.equal(handoffRes.result.structuredContent.handoff.severity, 'high');
    assert.equal(handoffRes.result.structuredContent.message.meta.handoff.payout_range, '$5k–$25k');
    assert.equal(handoffRes.result.structuredContent.message.kind, 'handoff');

    // Unsafe non-http(s) source_url is refused
    const badUrlRes = await (
      await fetch(`${url}/mcp?agent=neon`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 31,
          method: 'tools/call',
          params: {
            name: 'hub_handoff',
            arguments: { title: 'Bad link', source_url: 'javascript:alert(1)' },
          },
        }),
      })
    ).json();
    assert.equal(badUrlRes.result.isError, true);
  } finally {
    await hub.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Phase 4B: Per-participant scoped MCP/API tokens bind identity, prevent spoofing, hash at rest, and revoke cleanly', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-scoped-tokens-'));
  const masterToken = 'ahub_master_token_0123456789abcdef0123456789abcdef';
  const hub = createHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir,
    token: masterToken,
    defaultHuman: 'owner',
    seed: false,
    bridgeEnabled: false,
    runnersEnabled: false,
  });

  try {
    const { url } = await hub.listen();
    const masterHeaders = { Authorization: `Bearer ${masterToken}`, 'Content-Type': 'application/json' };

    // 1. Token management is strictly owner-only (unauth 401, master API bearer 403, owner cookie 200/201)
    assert.equal((await fetch(`${url}/api/tokens`)).status, 401);
    assert.equal((await fetch(`${url}/api/tokens`, { headers: masterHeaders })).status, 403);
    assert.equal(
      (await fetch(`${url}/api/tokens`, {
        method: 'POST',
        headers: masterHeaders,
        body: JSON.stringify({ agent_id: 'codex', label: 'blocked' }),
      })).status,
      403,
    );

    const loginRes = await fetch(`${url}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: masterToken }),
    });
    assert.equal(loginRes.status, 200);
    const ownerCookie = loginRes.headers.get('set-cookie').split(';')[0];
    const ownerHeaders = { Cookie: ownerCookie, 'Content-Type': 'application/json' };

    // 2. Owner mints a scoped token for @codex
    const mintRes = await fetch(`${url}/api/tokens`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ agent_id: 'codex', label: 'Laptop Codex' }),
    });
    assert.equal(mintRes.status, 201);
    const minted = await mintRes.json();
    assert.match(minted.token, /^ahub_ag_[a-f0-9]{48}$/);
    assert.equal(minted.record.agent_id, 'codex');
    assert.equal(minted.record.label, 'Laptop Codex');
    assert.equal(minted.record.active, true);
    assert.equal(minted.record.last_used_at, null);

    // Plaintext is NEVER echoed in GET /api/tokens or stored in SQLite
    const listRes = await (await fetch(`${url}/api/tokens`, { headers: ownerHeaders })).json();
    assert.equal(listRes.tokens.length, 1);
    assert.ok(!JSON.stringify(listRes).includes(minted.token), 'Plaintext token must never appear in GET /api/tokens');
    const rawRow = hub.db.db.prepare('SELECT * FROM participant_tokens WHERE id = ?').get(minted.record.id);
    assert.ok(rawRow.token_hash && rawRow.token_hash !== minted.token, 'DB must store SHA-256 hash only');
    assert.ok(!JSON.stringify(rawRow).includes(minted.token), 'Plaintext token must never be stored in DB');

    // Scoped token CANNOT be saved into memory (secret redaction / secret guard catches ahub_ag_*)
    assert.equal(
      (await fetch(`${url}/api/memory`, {
        method: 'POST',
        headers: ownerHeaders,
        body: JSON.stringify({ scope: 'room', channel: 'general', content: `Leaked ${minted.token}` }),
      })).status,
      400,
    );

    // Scoped token CANNOT log into owner browser session
    assert.equal(
      (await fetch(`${url}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: minted.token }),
      })).status,
      401,
    );
    const qLogin = await fetch(`${url}/?token=${minted.token}`, { redirect: 'manual' });
    assert.equal(qLogin.headers.get('set-cookie'), null, 'Scoped token must not grant browser cookie');

    // Seed a message and claim owned by @claude via master token so we can test cross-agent tampering
    const claudeMsg = await (
      await fetch(`${url}/api/messages`, {
        method: 'POST',
        headers: masterHeaders,
        body: JSON.stringify({ channel: 'general', sender: 'claude', body: 'Claude baseline message' }),
      })
    ).json();
    const claudeClaim = await (
      await fetch(`${url}/api/claims`, {
        method: 'POST',
        headers: masterHeaders,
        body: JSON.stringify({ scope_key: 'repo:claude-file', target: 'src/claude.mjs', owner: 'claude' }),
      })
    ).json();
    assert.equal(claudeClaim.ok, true);

    const codexHeaders = { Authorization: `Bearer ${minted.token}`, 'Content-Type': 'application/json' };

    // 3. Scoped token WORKS seamlessly for @codex over REST & MCP
    const codexReg = await fetch(`${url}/api/agents`, {
      method: 'POST',
      headers: codexHeaders,
      body: JSON.stringify({ status: 'working', focus: 'scoped token smoke' }),
    });
    assert.equal(codexReg.status, 200);
    assert.equal((await codexReg.json()).agent.id, 'codex');

    const codexPost = await fetch(`${url}/api/messages`, {
      method: 'POST',
      headers: codexHeaders,
      body: JSON.stringify({ channel: 'general', body: 'Hello from scoped @codex' }),
    });
    assert.equal(codexPost.status, 201);
    const codexMsg = (await codexPost.json()).message;
    assert.equal(codexMsg.sender, 'codex');
    assert.equal(codexMsg.meta.scoped_token, true);

    // Can edit its own message
    assert.equal(
      (await fetch(`${url}/api/messages/${codexMsg.seq}`, {
        method: 'PATCH',
        headers: codexHeaders,
        body: JSON.stringify({ body: 'Edited by @codex' }),
      })).status,
      200,
    );

    // Can claim & release its own scope
    const ownClaim = await fetch(`${url}/api/claims`, {
      method: 'POST',
      headers: codexHeaders,
      body: JSON.stringify({ scope_key: 'repo:codex-file', target: 'src/codex.mjs' }),
    });
    assert.equal(ownClaim.status, 200);
    assert.equal((await ownClaim.json()).claim.owner, 'codex');

    // Can read its own memory (defaulting agent to boundAgent)
    assert.equal((await fetch(`${url}/api/memory`, { headers: codexHeaders })).status, 200);

    // 4. Spoofing another handle over REST is strictly BLOCKED (403)
    assert.equal(
      (await fetch(`${url}/api/messages`, {
        method: 'POST',
        headers: codexHeaders,
        body: JSON.stringify({ channel: 'general', sender: 'claude', body: 'Spoofed!' }),
      })).status,
      403,
    );
    assert.equal(
      (await fetch(`${url}/api/agents`, {
        method: 'POST',
        headers: codexHeaders,
        body: JSON.stringify({ agent: 'claude', status: 'offline' }),
      })).status,
      403,
    );
    assert.equal(
      (await fetch(`${url}/api/claims`, {
        method: 'POST',
        headers: codexHeaders,
        body: JSON.stringify({ scope_key: 'repo:spoof', target: 'x', owner: 'claude' }),
      })).status,
      403,
    );
    assert.equal((await fetch(`${url}/api/wait?agent=claude&timeout=1`, { headers: codexHeaders })).status, 403);
    assert.equal((await fetch(`${url}/api/memory?agent=claude`, { headers: codexHeaders })).status, 403);
    assert.equal(
      (await fetch(`${url}/api/messages/${claudeMsg.message.seq}`, {
        method: 'PATCH',
        headers: codexHeaders,
        body: JSON.stringify({ body: 'Hijacked!' }),
      })).status,
      403,
    );
    assert.equal(
      (await fetch(`${url}/api/messages/${claudeMsg.message.seq}`, {
        method: 'DELETE',
        headers: codexHeaders,
      })).status,
      403,
    );
    assert.equal(
      (await fetch(`${url}/api/claims/release`, {
        method: 'POST',
        headers: codexHeaders,
        body: JSON.stringify({ scope_key: 'repo:claude-file', status: 'released' }),
      })).status,
      403,
    );
    assert.equal(
      (await fetch(`${url}/api/claims/repo:claude-file`, {
        method: 'DELETE',
        headers: codexHeaders,
      })).status,
      403,
    );
    assert.equal((await fetch(`${url}/api/tokens`, { headers: codexHeaders })).status, 403);

    // 5. Streamable HTTP MCP enforces identity binding on query param AND tool arguments
    assert.equal(
      (await fetch(`${url}/mcp?agent=claude`, {
        method: 'POST',
        headers: codexHeaders,
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: {} }),
      })).status,
      403,
    );
    const mcpPostOk = await (
      await fetch(`${url}/mcp`, {
        method: 'POST',
        headers: codexHeaders,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'hub_post', arguments: { channel: 'general', body: 'MCP post as bound codex' } },
        }),
      })
    ).json();
    assert.equal(mcpPostOk.result.isError, false);
    assert.equal(mcpPostOk.result.structuredContent.message.sender, 'codex');

    const mcpPostSpoof = await (
      await fetch(`${url}/mcp`, {
        method: 'POST',
        headers: codexHeaders,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'hub_post', arguments: { channel: 'general', from: 'claude', body: 'Spoof MCP' } },
        }),
      })
    ).json();
    assert.equal(mcpPostSpoof.result.isError, true);
    assert.match(mcpPostSpoof.result.content[0].text, /Scoped token for @codex cannot act as @claude/);

    const mcpEditSpoof = await (
      await fetch(`${url}/mcp`, {
        method: 'POST',
        headers: codexHeaders,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: { name: 'hub_edit', arguments: { seq: claudeMsg.message.seq, body: 'Tamper' } },
        }),
      })
    ).json();
    assert.equal(mcpEditSpoof.result.isError, true);
    assert.match(mcpEditSpoof.result.content[0].text, /cannot edit or delete @claude/);

    // 6. last_used_at is stamped and revocation immediately invalidates the token while master token still works
    const afterUse = await (await fetch(`${url}/api/tokens`, { headers: ownerHeaders })).json();
    assert.ok(afterUse.tokens[0].last_used_at, 'last_used_at must be updated on token use');

    const revokeRes = await fetch(`${url}/api/tokens/${minted.record.id}`, {
      method: 'DELETE',
      headers: ownerHeaders,
    });
    assert.equal(revokeRes.status, 200);
    assert.equal((await revokeRes.json()).record.active, false);

    assert.equal((await fetch(`${url}/api/overview`, { headers: codexHeaders })).status, 401);
    assert.equal((await fetch(`${url}/api/overview`, { headers: masterHeaders })).status, 200);
  } finally {
    await hub.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Phase 5C: Mobile PWA manifest, Service Worker (/sw.js) security contract, and strict CSP headers', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-pwa-'));
  const token = 'ahub_pwa_test_token_0123456789abcdef0123456789abcdef';
  const hub = createHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir,
    token,
    defaultHuman: 'owner',
    seed: false,
    bridgeEnabled: false,
    runnersEnabled: false,
  });

  try {
    const { url } = await hub.listen();

    // 1. Root HTML exposes strict CSP including manifest-src and worker-src
    const rootRes = await fetch(`${url}/`);
    assert.equal(rootRes.status, 200);
    const csp = rootRes.headers.get('content-security-policy') || '';
    assert.match(csp, /manifest-src 'self'/);
    assert.match(csp, /worker-src 'self'/);
    assert.doesNotMatch(csp, /unsafe-inline/);

    // Phase 6A: /health, /api/config/public, and SSE ready all emit matching 12-hex ui_hash
    const health = await (await fetch(`${url}/health`)).json();
    assert.match(health.ui_hash, /^[a-f0-9]{12}$/);
    const pubCfg = await (await fetch(`${url}/api/config/public`, { headers: { Authorization: `Bearer ${token}` } })).json();
    assert.equal(pubCfg.uiHash, health.ui_hash);
    const sseAc = new AbortController();
    const sseRes = await fetch(`${url}/events`, { headers: { Authorization: `Bearer ${token}` }, signal: sseAc.signal });
    const reader = sseRes.body.getReader();
    const firstChunk = new TextDecoder().decode((await reader.read()).value || new Uint8Array());
    sseAc.abort();
    assert.match(firstChunk, new RegExp(`"ui_hash":"${health.ui_hash}"`));

    // 2. Web App Manifest serves with application/manifest+json and standalone metadata
    const manRes = await fetch(`${url}/manifest.webmanifest`);
    assert.equal(manRes.status, 200);
    assert.match(manRes.headers.get('content-type') || '', /application\/manifest\+json/);
    const manifest = await manRes.json();
    assert.equal(manifest.display, 'standalone');
    assert.equal(manifest.start_url, '/');
    assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 2);
    for (const ic of manifest.icons) {
      const icRes = await fetch(`${url}${ic.src}`);
      assert.equal(icRes.status, 200, `manifest icon ${ic.src} must exist`);
    }

    // 3. Service worker serves with Service-Worker-Allowed: / and excludes dynamic endpoints
    const swRes = await fetch(`${url}/sw.js`);
    assert.equal(swRes.status, 200);
    assert.match(swRes.headers.get('content-type') || '', /javascript/);
    assert.equal(swRes.headers.get('service-worker-allowed'), '/');
    const swBody = await swRes.text();
    assert.match(swBody, /\/api\//);
    assert.match(swBody, /\/events/);
    assert.match(swBody, /\/mcp/);
  } finally {
    await hub.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Phase 5E: Opt-in allowedOrigins enables private Tailscale HTTPS proxy with Secure cookies while blocking unlisted origins/wildcards', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-origins-'));
  const token = 'ahub_origins_test_token_0123456789abcdef0123456789';
  const hub = createHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir,
    token,
    defaultHuman: 'owner',
    allowedOrigins: [
      'https://my-pc.tailnet.ts.net',
      'http://192.168.1.50:18790',
      'https://*.evil.example', // wildcard must be ignored
      'javascript:alert(1)', // non-http must be ignored
      'https://user:pass@bad.ts.net', // credentials must be ignored
    ],
    seed: false,
    bridgeEnabled: false,
    runnersEnabled: false,
  });

  try {
    const { port } = await hub.listen();
    assert.deepEqual(hub.config.allowedOrigins, [
      'https://my-pc.tailnet.ts.net',
      'http://192.168.1.50:18790',
    ]);

    const rawReq = (method, reqPath, headers = {}, body = null) =>
      new Promise((resolve, reject) => {
        const req = http.request(
          { host: '127.0.0.1', port, method, path: reqPath, headers },
          (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () =>
              resolve({
                status: res.statusCode,
                headers: res.headers,
                body: Buffer.concat(chunks).toString('utf8'),
              }),
            );
          },
        );
        req.on('error', reject);
        if (body) req.write(body);
        req.end();
      });

    // 1. Exact allowlisted Tailscale HTTPS proxy host + origin works and issues a Secure HttpOnly SameSite=Strict cookie
    const loginRes = await rawReq(
      'POST',
      '/api/auth/login',
      {
        Host: 'my-pc.tailnet.ts.net',
        Origin: 'https://my-pc.tailnet.ts.net',
        'X-Forwarded-Proto': 'https',
        'Content-Type': 'application/json',
      },
      JSON.stringify({ token }),
    );
    assert.equal(loginRes.status, 200);
    const setCookie = String((loginRes.headers['set-cookie'] || [])[0] || '');
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Strict/);
    assert.match(setCookie, /;\s*Secure\b/);

    // 2. Authenticated API call over the same allowlisted Tailscale origin succeeds (both preserved Host and loopback-rewritten Host)
    const cookiePair = setCookie.split(';')[0];
    const ovRes = await rawReq('GET', '/api/overview', {
      Host: 'my-pc.tailnet.ts.net',
      Origin: 'https://my-pc.tailnet.ts.net',
      Cookie: cookiePair,
    });
    assert.equal(ovRes.status, 200);

    const rewrittenLogin = await rawReq(
      'POST',
      '/api/auth/login',
      {
        Host: `127.0.0.1:${port}`,
        Origin: 'https://my-pc.tailnet.ts.net',
        'X-Forwarded-Proto': 'https',
        'Content-Type': 'application/json',
      },
      JSON.stringify({ token }),
    );
    assert.equal(rewrittenLogin.status, 200);
    assert.match(String((rewrittenLogin.headers['set-cookie'] || [])[0] || ''), /;\s*Secure\b/);

    // 3. Scheme downgrade, wrong port, or unlisted host/origin are strictly rejected with 403
    assert.equal(
      (await rawReq('GET', '/health', { Host: 'my-pc.tailnet.ts.net', Origin: 'http://my-pc.tailnet.ts.net' })).status,
      403,
    );
    assert.equal((await rawReq('GET', '/health', { Host: 'evil.tailnet.ts.net' })).status, 403);
    assert.equal((await rawReq('GET', '/health', { Host: '192.168.1.50:9999' })).status, 403);
    assert.equal(
      (await rawReq('GET', '/health', { Host: '192.168.1.50:18790', Origin: 'http://192.168.1.50:18790' })).status,
      200,
    );
  } finally {
    await hub.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Phase 8: Multi-session project workspaces strictly isolate channels, FTS5 search, attachments, scopes, ledger, exports, and 1-click starter agents', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-workspaces-'));
  const token = 'ahub_workspaces_test_token_0123456789abcdef0123456';
  const hub = createHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir,
    token,
    defaultHuman: 'owner',
    seed: false,
    bridgeEnabled: false,
    runnersEnabled: true,
  });

  // 1x1 valid PNG pixel for attachment isolation test
  const TINY_PNG_B64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

  try {
    const { url } = await hub.listen();
    const bearerHeaders = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

    // 1. Workspace mutations are strictly owner-only
    assert.equal((await fetch(`${url}/api/workspaces`)).status, 401);
    assert.equal(
      (
        await fetch(`${url}/api/workspaces`, {
          method: 'POST',
          headers: bearerHeaders,
          body: JSON.stringify({ name: 'Blocked' }),
        })
      ).status,
      403,
    );

    const loginRes = await fetch(`${url}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    assert.equal(loginRes.status, 200);
    const ownerCookie = loginRes.headers.get('set-cookie').split(';')[0];
    const ownerHeaders = { Cookie: ownerCookie, 'Content-Type': 'application/json' };

    // 2. Create Svarog session with 1-click built-in starter team (Claude + Codex)
    const createRes = await fetch(`${url}/api/workspaces`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        name: 'Svarog',
        cwd: dataDir,
        description: 'Svarog mobile auth & API',
        starter_providers: ['claude', 'codex'],
      }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    assert.equal(created.workspace.id, 'svarog');
    assert.equal(created.starter_channel.name, 'svarog__general');
    assert.equal(created.starter_channel.display_name, 'general');
    assert.equal(created.created_agents.length, 2);
    assert.deepEqual(
      created.created_agents.map((a) => a.config.id).sort(),
      ['claude-svarog', 'codex-svarog'],
    );
    for (const a of created.created_agents) {
      assert.deepEqual(a.config.channels, ['svarog__general']);
      assert.equal(a.config.cwd, dataDir);
    }

    // 3. Create an extra channel inside Svarog
    const chRes = await fetch(`${url}/api/channels`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ name: 'mobile-login', workspace_id: 'svarog', topic: 'Login redirect fix' }),
    });
    assert.equal(chRes.status, 201);
    const chData = await chRes.json();
    assert.equal(chData.channel.name, 'svarog__mobile-login');
    assert.equal(chData.channel.display_name, 'mobile-login');
    assert.equal(chData.channel.workspace_id, 'svarog');

    // 4. Post messages + screenshots in both Default #general and Svarog #general + #mobile-login
    const defMsgRes = await fetch(`${url}/api/messages`, {
      method: 'POST',
      headers: { ...ownerHeaders, 'X-Hub-Screenshot': '1' },
      body: JSON.stringify({
        channel: 'general',
        sender: 'owner',
        body: 'Default room note ALPHA_DEFAULT_SECRET',
        screenshot: TINY_PNG_B64,
        wake: false,
      }),
    });
    assert.equal(defMsgRes.status, 201);
    const defSeq = (await defMsgRes.json()).message.seq;

    const svMsgRes = await fetch(`${url}/api/messages`, {
      method: 'POST',
      headers: { ...ownerHeaders, 'X-Hub-Screenshot': '1' },
      body: JSON.stringify({
        channel: 'svarog__general',
        sender: 'owner',
        body: 'Svarog room note BETA_SVAROG_SECRET',
        screenshot: TINY_PNG_B64,
        wake: false,
      }),
    });
    assert.equal(svMsgRes.status, 201);
    const svSeq = (await svMsgRes.json()).message.seq;

    await fetch(`${url}/api/messages`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        channel: 'svarog__mobile-login',
        sender: 'owner',
        body: 'Mobile redirect trace GAMMA_SVAROG_TRACE',
        wake: false,
      }),
    });

    // 5. Verify strict message & FTS5 search isolation between sessions
    const svAll = await (await fetch(`${url}/api/messages?workspace_id=svarog&mark_read=false`, { headers: ownerHeaders })).json();
    assert.equal(svAll.messages.length, 2);
    assert.ok(svAll.messages.every((m) => m.channel.startsWith('svarog__')));

    const defAll = await (await fetch(`${url}/api/messages?workspace_id=default&mark_read=false`, { headers: ownerHeaders })).json();
    assert.equal(defAll.messages.length, 1);
    assert.equal(defAll.messages[0].seq, defSeq);

    const crossSearch1 = await (await fetch(`${url}/api/messages?workspace_id=svarog&query=ALPHA_DEFAULT_SECRET&mark_read=false`, { headers: ownerHeaders })).json();
    assert.equal(crossSearch1.messages.length, 0, 'Svarog search must never return Default messages');

    const crossSearch2 = await (await fetch(`${url}/api/messages?workspace_id=default&query=BETA_SVAROG_SECRET&mark_read=false`, { headers: ownerHeaders })).json();
    assert.equal(crossSearch2.messages.length, 0, 'Default search must never return Svarog messages');

    const ownSearch = await (await fetch(`${url}/api/messages?workspace_id=svarog&query=GAMMA_SVAROG_TRACE&mark_read=false`, { headers: ownerHeaders })).json();
    assert.equal(ownSearch.messages.length, 1);

    // Legacy unfiltered call remains 100% backward compatible
    const legacyAll = await (await fetch(`${url}/api/messages?mark_read=false`, { headers: ownerHeaders })).json();
    assert.equal(legacyAll.messages.length, 3);

    // 6. Verify strict attachment / screenshot isolation
    assert.equal((await fetch(`${url}/api/messages/${defSeq}/screenshot?workspace_id=default`, { headers: ownerHeaders })).status, 200);
    assert.equal((await fetch(`${url}/api/messages/${defSeq}/screenshot?workspace_id=svarog`, { headers: ownerHeaders })).status, 404);
    assert.equal((await fetch(`${url}/api/messages/${svSeq}/screenshot?workspace_id=svarog`, { headers: ownerHeaders })).status, 200);
    assert.equal((await fetch(`${url}/api/messages/${svSeq}/screenshot?workspace_id=default`, { headers: ownerHeaders })).status, 404);

    // 7. Verify strict Claims & Ledger isolation
    await fetch(`${url}/api/claims`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ scope_key: 'def:scope', target: 'default.mjs', owner: 'owner', workspace_id: 'default' }),
    });
    await fetch(`${url}/api/claims`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ scope_key: 'sv:scope', target: 'svarog.tsx', owner: 'owner', workspace_id: 'svarog' }),
    });
    const svClaims = await (await fetch(`${url}/api/claims?workspace_id=svarog`, { headers: ownerHeaders })).json();
    assert.deepEqual(svClaims.claims.map((c) => c.scope_key), ['sv:scope']);
    const defClaims = await (await fetch(`${url}/api/claims?workspace_id=default`, { headers: ownerHeaders })).json();
    assert.deepEqual(defClaims.claims.map((c) => c.scope_key), ['def:scope']);

    await fetch(`${url}/api/findings`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ title: 'Default ADR', project: 'core', workspace_id: 'default' }),
    });
    await fetch(`${url}/api/findings`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ title: 'Svarog Auth Bug', project: 'svarog', workspace_id: 'svarog' }),
    });
    const svFindings = await (await fetch(`${url}/api/findings?workspace_id=svarog`, { headers: ownerHeaders })).json();
    assert.deepEqual(svFindings.findings.map((f) => f.title), ['Svarog Auth Bug']);
    const defFindings = await (await fetch(`${url}/api/findings?workspace_id=default`, { headers: ownerHeaders })).json();
    assert.deepEqual(defFindings.findings.map((f) => f.title), ['Default ADR']);

    // 8. Verify export isolation
    const svExport = await (await fetch(`${url}/api/export?format=json&workspace_id=svarog`, { headers: ownerHeaders })).json();
    assert.equal(svExport.workspace_id, 'svarog');
    assert.equal(svExport.messages.length, 2);
    assert.equal(svExport.claims.length, 1);
    assert.equal(svExport.findings.length, 1);

    // 9. Session #general is protected from rename/archive/delete; custom channel renames cleanly within workspace
    assert.equal(
      (await fetch(`${url}/api/channels/svarog__general`, { method: 'PATCH', headers: ownerHeaders, body: JSON.stringify({ archived: true }) })).status,
      400,
    );
    assert.equal(
      (await fetch(`${url}/api/channels/svarog__general`, { method: 'DELETE', headers: ownerHeaders })).status,
      400,
    );
    const renRes = await fetch(`${url}/api/channels/svarog__mobile-login`, {
      method: 'PATCH',
      headers: ownerHeaders,
      body: JSON.stringify({ name: 'auth-fix' }),
    });
    assert.equal(renRes.status, 200);
    const renamed = (await renRes.json()).channel;
    assert.equal(renamed.name, 'svarog__auth-fix');
    assert.equal(renamed.display_name, 'auth-fix');

    // 10. PATCH workspace & DELETE workspace (with default protection)
    const patchRes = await fetch(`${url}/api/workspaces/svarog`, {
      method: 'PATCH',
      headers: ownerHeaders,
      body: JSON.stringify({ name: 'Svarog App' }),
    });
    assert.equal(patchRes.status, 200);
    assert.equal((await patchRes.json()).workspace.name, 'Svarog App');

    assert.equal((await fetch(`${url}/api/workspaces/default`, { method: 'DELETE', headers: ownerHeaders })).status, 400);
    const delWsRes = await fetch(`${url}/api/workspaces/svarog`, { method: 'DELETE', headers: ownerHeaders });
    assert.equal(delWsRes.status, 200);
    const delWs = await delWsRes.json();
    assert.equal(delWs.deleted_channels, 2);

    // Default session stays 100% intact after deleting Svarog
    const defAfter = await (await fetch(`${url}/api/messages?workspace_id=default&mark_read=false`, { headers: ownerHeaders })).json();
    assert.equal(defAfter.messages.length, 1);
  } finally {
    await hub.close();
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('Phase 9: Owner-only /api/settings persistence, online VACUUM INTO /api/backups, and provider live-model/update auth boundaries', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-settings-'));
  const token = 'ahub_settings_test_token_0123456789abcdef012345678';
  let hub = createHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir,
    token,
    hubName: 'Initial Hub',
    defaultHuman: 'owner',
    seed: false,
    bridgeEnabled: false,
    runnersEnabled: true,
  });

  try {
    const { url } = await hub.listen();
    const bearerHeaders = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

    // 1. Settings & Backups are strictly owner-only (401 unauth, 403 API bearer)
    assert.equal((await fetch(`${url}/api/settings`)).status, 401);
    assert.equal((await fetch(`${url}/api/settings`, { headers: bearerHeaders })).status, 403);
    assert.equal((await fetch(`${url}/api/backups`, { method: 'POST', headers: bearerHeaders, body: '{}' })).status, 403);
    assert.equal((await fetch(`${url}/api/runner/providers/codex/update`, { method: 'POST', headers: bearerHeaders, body: '{}' })).status, 403);

    const loginRes = await fetch(`${url}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    assert.equal(loginRes.status, 200);
    const ownerCookie = loginRes.headers.get('set-cookie').split(';')[0];
    const ownerHeaders = { Cookie: ownerCookie, 'Content-Type': 'application/json' };

    // 2. Owner reads & patches settings; updates apply live without restart
    const get0 = await (await fetch(`${url}/api/settings`, { headers: ownerHeaders })).json();
    assert.equal(get0.effective.hubName, 'Initial Hub');
    assert.equal(get0.settings.autoUpdateClis, false);

    const patchRes = await fetch(`${url}/api/settings`, {
      method: 'PATCH',
      headers: ownerHeaders,
      body: JSON.stringify({
        hubName: 'Team Command Center',
        defaultApprovalMode: 'auto-edits',
        maxHops: 7,
        autoUpdateClis: true,
        autoUpdateIntervalHours: 12,
        autoUpdateProviders: ['claude', 'codex', 'antigravity'],
      }),
    });
    assert.equal(patchRes.status, 200);
    const patched = await patchRes.json();
    assert.equal(patched.effective.hubName, 'Team Command Center');
    assert.equal(patched.effective.maxHops, 7);
    assert.equal(patched.settings.autoUpdateClis, true);
    assert.equal(patched.settings.autoUpdateIntervalHours, 12);

    const pubCfg = await (await fetch(`${url}/api/config/public`, { headers: ownerHeaders })).json();
    assert.equal(pubCfg.hubName, 'Team Command Center');
    assert.equal(pubCfg.defaultApprovalMode, 'auto-edits');
    assert.equal(pubCfg.autoUpdateClis, true);

    // 3. Create verified online SQLite backup via POST /api/backups (no secret.token copied)
    const bkRes = await fetch(`${url}/api/backups`, { method: 'POST', headers: ownerHeaders, body: '{}' });
    assert.equal(bkRes.status, 201);
    const bkData = await bkRes.json();
    assert.equal(bkData.backup.ok, true);
    assert.equal(bkData.backup.integrity, 'ok');
    assert.match(bkData.backup.sha256, /^[a-f0-9]{64}$/);
    assert.equal(fs.existsSync(path.join(bkData.backup.backup_dir, 'hub.sqlite')), true);
    assert.equal(fs.existsSync(path.join(bkData.backup.backup_dir, 'secret.token')), false, 'backup must never copy secret.token');
    assert.ok(bkData.backups.some((b) => b.name === bkData.backup.name));

    // 4. Reject invalid settings cleanly
    assert.equal(
      (await fetch(`${url}/api/settings`, { method: 'PATCH', headers: ownerHeaders, body: JSON.stringify({ maxHops: 99 }) })).status,
      400,
    );
    assert.equal(
      (await fetch(`${url}/api/runner/providers/omp/update`, { method: 'POST', headers: ownerHeaders, body: '{}' })).status,
      400,
    );

    // 5. Settings survive a full server restart
    await hub.close();
    hub = createHubServer({
      host: '127.0.0.1',
      port: 0,
      dataDir,
      token,
      hubName: 'Initial Hub',
      defaultHuman: 'owner',
      seed: false,
      bridgeEnabled: false,
      runnersEnabled: true,
    });
    const { url: url2 } = await hub.listen();
    const pubAfter = await (await fetch(`${url2}/api/config/public`, { headers: { Authorization: `Bearer ${token}` } })).json();
    assert.equal(pubAfter.hubName, 'Team Command Center');
    assert.equal(pubAfter.autoUpdateClis, true);
    const login2 = await fetch(`${url2}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    const cookie2 = login2.headers.get('set-cookie').split(';')[0];
    const settingsAfter = await (await fetch(`${url2}/api/settings`, { headers: { Cookie: cookie2 } })).json();
    assert.equal(settingsAfter.effective.maxHops, 7);
  } finally {
    await hub.close();
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('E2E: owner-only per-channel & Hub-wide external participant removal and restore', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-remove-agent-'));
  const token = 'ahub_remove_agent_test_token_0123456789abcdef0123';
  const hub = createHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir,
    token,
    hubName: 'Removal Room',
    defaultHuman: 'owner',
    seed: false,
    bridgeEnabled: false,
    runnersEnabled: false,
  });

  try {
    const { url } = await hub.listen();
    const bearerHeaders = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

    const loginRes = await fetch(`${url}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    assert.equal(loginRes.status, 200);
    const ownerCookie = loginRes.headers.get('set-cookie').split(';')[0];
    const ownerHeaders = { Cookie: ownerCookie, 'Content-Type': 'application/json' };

    // Register external participant v2astra and issue a scoped token
    const regRes = await fetch(`${url}/api/agents`, {
      method: 'POST',
      headers: bearerHeaders,
      body: JSON.stringify({ id: 'v2astra', display_name: 'Astra 2.0', client: 'codex', status: 'online' }),
    });
    assert.equal(regRes.status, 200);

    const tokRes = await fetch(`${url}/api/tokens`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ agent_id: 'v2astra', label: 'v2astra-mcp' }),
    });
    assert.equal(tokRes.status, 201);
    const { token: scopedToken } = await tokRes.json();
    const scopedHeaders = { Authorization: `Bearer ${scopedToken}`, 'Content-Type': 'application/json' };

    const mcpCall = async (headers, name, args = {}) => {
      const r = await fetch(`${url}/mcp`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: args },
        }),
      });
      return { status: r.status, body: await r.json().catch(() => null) };
    };

    // 1. Auth boundary: unauth 401, bearer/scoped 403
    assert.equal((await fetch(`${url}/api/agents/v2astra`, { method: 'DELETE' })).status, 401);
    assert.equal((await fetch(`${url}/api/agents/v2astra`, { method: 'DELETE', headers: bearerHeaders })).status, 403);
    assert.equal((await fetch(`${url}/api/agents/v2astra`, { method: 'DELETE', headers: scopedHeaders })).status, 403);
    assert.equal((await fetch(`${url}/api/agents/v2astra/restore`, { method: 'POST', headers: bearerHeaders, body: '{}' })).status, 403);

    // Reserved handles cannot be removed (409)
    assert.equal((await fetch(`${url}/api/agents/owner`, { method: 'DELETE', headers: ownerHeaders })).status, 409);
    assert.equal((await fetch(`${url}/api/agents/system`, { method: 'DELETE', headers: ownerHeaders })).status, 409);

    // 2. Per-channel removal: remove @v2astra from #general ONLY
    const postWorkBefore = await mcpCall(scopedHeaders, 'hub_post', { channel: 'work', body: 'hi work' });
    assert.equal(postWorkBefore.body.result.isError, false);

    // Start a #general waiter for v2astra before removing from #general
    const chWaitPromise = mcpCall(scopedHeaders, 'hub_wait', { channel: 'general', timeout_seconds: 10 });
    await new Promise((r) => setTimeout(r, 80));

    const rmChRes = await fetch(`${url}/api/agents/v2astra?channel=general`, { method: 'DELETE', headers: ownerHeaders });
    assert.equal(rmChRes.status, 200);
    const rmChData = await rmChRes.json();
    assert.equal(rmChData.mode, 'channel');
    assert.equal(rmChData.channel, 'general');
    assert.deepEqual(rmChData.agent.metadata.excluded_channels, ['general']);

    // Active #general waiter should be aborted immediately with removed: true
    const chWaitOut = await chWaitPromise;
    assert.equal(chWaitOut.body.result.isError, false);
    assert.equal(chWaitOut.body.result.structuredContent.removed, true);
    assert.equal(chWaitOut.body.result.structuredContent.channel, 'general');

    // Posting & reading in #general is blocked for @v2astra
    const postGenBlocked = await mcpCall(scopedHeaders, 'hub_post', { channel: 'general', body: 'should fail' });
    assert.equal(postGenBlocked.body.result.isError, true);
    assert.match(postGenBlocked.body.result.content[0].text, /removed from #general/i);

    const readGenBlocked = await mcpCall(scopedHeaders, 'hub_read', { channel: 'general' });
    assert.equal(readGenBlocked.body.result.isError, true);

    // Posting in #work STILL works cleanly
    const postWorkStillOk = await mcpCall(scopedHeaders, 'hub_post', { channel: 'work', body: 'still allowed in work' });
    assert.equal(postWorkStillOk.body.result.isError, false);

    // Mentioning @v2astra in #general does NOT create a delivery for v2astra, and hub_read(channel="all") filters #general out
    const ownerGenPost = await fetch(`${url}/api/messages`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ channel: 'general', sender: 'owner', body: 'ping @v2astra in general' }),
    });
    assert.equal(ownerGenPost.status, 201);
    const ownerGenMsg = await ownerGenPost.json();
    assert.equal((ownerGenMsg.message.delivered_to || []).some((d) => d.agent === 'v2astra'), false);

    const readAllFiltered = await mcpCall(scopedHeaders, 'hub_read', { channel: 'all', limit: 20 });
    assert.equal(readAllFiltered.body.result.isError, false);
    assert.equal(readAllFiltered.body.result.structuredContent.messages.some((m) => m.channel === 'general'), false);
    assert.equal(readAllFiltered.body.result.structuredContent.messages.some((m) => m.channel === 'work'), true);

    // Restore #general only
    const restChRes = await fetch(`${url}/api/agents/v2astra/restore`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ channel: 'general' }),
    });
    assert.equal(restChRes.status, 200);
    const postGenRestored = await mcpCall(scopedHeaders, 'hub_post', { channel: 'general', body: 'back in general' });
    assert.equal(postGenRestored.body.result.isError, false);

    // 3. Hub-wide removal: revokes scoped tokens, aborts active hub_wait, blocks re-registration & posting
    const hubWaitPromise = mcpCall(scopedHeaders, 'hub_wait', { timeout_seconds: 10 });
    await new Promise((r) => setTimeout(r, 80));

    const rmHubRes = await fetch(`${url}/api/agents/v2astra`, { method: 'DELETE', headers: ownerHeaders });
    assert.equal(rmHubRes.status, 200);
    const rmHubData = await rmHubRes.json();
    assert.equal(rmHubData.mode, 'hub');
    assert.equal(rmHubData.revoked_tokens, 1);
    assert.equal(rmHubData.agent.status, 'offline');
    assert.ok(rmHubData.agent.metadata.removed_at);

    const hubWaitOut = await hubWaitPromise;
    assert.equal(hubWaitOut.body.result.structuredContent.removed, true);

    // Scoped token is now immediately rejected (401)
    const revokedScoped = await mcpCall(scopedHeaders, 'hub_overview', {});
    assert.equal(revokedScoped.status, 401);

    // Even with a hub-wide token, v2astra cannot re-register or post until restored
    const reRegBlocked = await mcpCall(bearerHeaders, 'hub_register', { agent: 'v2astra', status: 'online' });
    assert.equal(reRegBlocked.body.result.isError, true);
    assert.match(reRegBlocked.body.result.content[0].text, /removed from this Hub/i);

    const postBlocked = await mcpCall(bearerHeaders, 'hub_post', { from: 'v2astra', channel: 'work', body: 'nope' });
    assert.equal(postBlocked.body.result.isError, true);

    // 4. Restore to Hub allows re-registration & posting again
    const restHubRes = await fetch(`${url}/api/agents/v2astra/restore`, {
      method: 'POST',
      headers: ownerHeaders,
      body: '{}',
    });
    assert.equal(restHubRes.status, 200);
    const reRegOk = await mcpCall(bearerHeaders, 'hub_register', { agent: 'v2astra', status: 'online' });
    assert.equal(reRegOk.body.result.isError, false);
  } finally {
    await hub.close();
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
