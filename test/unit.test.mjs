import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseBusMarkdown } from '../src/bridge.mjs';
import { extractMentions, loadConfig } from '../src/config.mjs';
import { HubDB, buildSafeFtsQuery } from '../src/db.mjs';
import { renderMarkdown } from '../src/public/assets/markdown.js';

test('config layering respects preset, config file, and opt-in bridge defaults', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ahub-cfg-'));
  try {
    const cfgPath = path.join(tmp, 'custom.json');
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        hubName: 'Team Desk',
        preset: 'security',
        port: 19001,
        aliases: { mybot: 'reviewer' },
      }),
      'utf8',
    );
    const cfg = loadConfig({ dataDir: path.join(tmp, 'data'), configPath: cfgPath });
    assert.equal(cfg.hubName, 'Team Desk');
    assert.equal(cfg.preset, 'security');
    assert.equal(cfg.port, 19001);
    assert.equal(cfg.aliases.mybot, 'reviewer');
    assert.equal(cfg.bridge.enabled, false, 'Bridge must stay disabled unless explicitly configured with a dir');

    const defaultCfg = loadConfig({ dataDir: path.join(tmp, 'data2'), configPath: path.join(tmp, 'missing.json') });
    assert.equal(defaultCfg.preset, 'general');
    assert.ok(defaultCfg.channels.some((c) => c.name === 'work'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('extractMentions resolves dynamic roster, aliases, @all, and ignores code blocks', () => {
  const body = 'Check `@claude` in code:\n```\n@codex inside fence\n```\nReal ping for @reviewer and @antigravity!';
  const { mentions, mentionAll } = extractMentions(body, [], {
    knownAgents: [{ id: 'reviewer' }, { id: 'gemini' }, { id: 'human' }],
    defaultHuman: 'human',
  });
  assert.equal(mentionAll, false);
  assert.deepEqual(mentions.sort(), ['gemini', 'reviewer']);

  const allRes = extractMentions('Heads up @all', [], {
    knownAgents: [{ id: 'claude' }, { id: 'codex' }, { id: 'human' }, { id: 'system' }],
    defaultHuman: 'human',
  });
  assert.equal(allRes.mentionAll, true);
  assert.deepEqual(allRes.mentions.sort(), ['claude', 'codex']);
});

test('HubDB FTS5 search handles multi-word and punctuation-heavy queries safely', () => {
  const db = new HubDB(':memory:');
  try {
    assert.equal(buildSafeFtsQuery('C++ #191 E:\\work\\file.ts'), '"C++"* AND "#191"* AND "E:\\work\\file.ts"*');
    db.postMessage({ channel: 'work', sender: 'claude', subject: 'Parser fix', body: 'Fixed C++ token parser in src/lexer.cpp for #191' });
    db.postMessage({ channel: 'work', sender: 'codex', body: 'Unrelated UI styling update' });

    const hits = db.readMessages({ query: 'parser lexer' });
    assert.equal(hits.length, 1);
    assert.match(hits[0].body, /lexer\.cpp/);

    const punctHits = db.readMessages({ query: 'C++ #191' });
    assert.equal(punctHits.length, 1);

    db.logFinding({
      project: 'core',
      kind: 'decision',
      title: 'Adopt WAL + FTS5 for search',
      summary: 'Sub-millisecond multi-term lookup',
      tags: ['sqlite', 'perf'],
    });
    const fHits = db.searchFindings({ query: 'sqlite WAL' });
    assert.equal(fHits.length, 1);
    assert.equal(fHits[0].kind, 'decision');
  } finally {
    db.close();
  }
});

test('HubDB indexed mentions_for remains exact beyond 550 intervening messages', () => {
  const db = new HubDB(':memory:');
  try {
    db.upsertAgent({ id: 'claude' });
    db.upsertAgent({ id: 'codex' });
    for (let i = 0; i < 520; i++) {
      db.postMessage({ channel: 'general', sender: 'claude', body: `filler message ${i}` });
    }
    const target = db.postMessage({ channel: 'general', sender: 'claude', body: 'Ping @codex after 520 messages' });
    const found = db.readMessages({ since_seq: 0, mentions_for: 'codex', limit: 10 });
    assert.equal(found.length, 1);
    assert.equal(found[0].seq, target.seq);
  } finally {
    db.close();
  }
});

test('HubDB presence decay, reactions, threads, pins, edit/delete, and claim TTL work accurately', () => {
  const db = new HubDB(':memory:', { presence: { onlineMinutes: 5, idleMinutes: 30 } });
  try {
    db.upsertAgent({ id: 'fresh', status: 'online' });
    db.upsertAgent({ id: 'stale', status: 'online' });
    // Force stale agent last_seen to 2 hours ago
    const oldIso = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    db.db.prepare('UPDATE agents SET last_seen = ? WHERE id = ?').run(oldIso, 'stale');

    const agents = db.listAgents(new Set(['stale']));
    assert.equal(agents.find((a) => a.id === 'fresh').status, 'online');
    assert.equal(agents.find((a) => a.id === 'stale').status, 'waiting', 'Active waiter overrides stale timestamp');
    assert.equal(db.listAgents(new Set()).find((a) => a.id === 'stale').status, 'offline', '2h old agent decays to offline');

    const root = db.postMessage({ channel: 'work', sender: 'fresh', body: 'Root spec' });
    const reply = db.postMessage({ channel: 'work', sender: 'stale', reply_to: root.seq, body: 'Looks good' });
    db.toggleReaction(root.seq, 'stale', 'ack');
    db.pinMessage(root.seq, true);

    const thread = db.getThread(reply.seq);
    assert.equal(thread.root.seq, root.seq);
    assert.equal(thread.root.pinned, true);
    assert.deepEqual(thread.root.reactions.ack, ['stale']);
    assert.equal(thread.root.reply_count, 1);
    assert.equal(thread.replies.length, 1);
    assert.equal(thread.replies[0].reply_preview.sender, 'fresh');

    const edited = db.editMessage(reply.seq, { body: 'Looks great now' });
    assert.equal(edited.body, 'Looks great now');
    assert.ok(edited.edited_at);

    db.deleteMessage(reply.seq);
    assert.equal(db.readMessages({ channel: 'work' }).length, 1);

    // Expired claim allows another owner to claim without force
    const c1 = db.claimTarget({ scope_key: 'app:auth', project: 'app', target: 'Auth', owner: 'fresh', ttl_minutes: 10 });
    assert.equal(c1.ok, true);
    db.db.prepare('UPDATE claims SET expires_at = ? WHERE scope_key = ?').run(oldIso, 'app:auth');
    const c2 = db.claimTarget({ scope_key: 'app:auth', project: 'app', target: 'Auth', owner: 'stale' });
    assert.equal(c2.ok, true);
    assert.equal(c2.claim.owner, 'stale');
  } finally {
    db.close();
  }
});

test('parseBusMarkdown handles UTF-8 BOM, CRLF, and quoted frontmatter', () => {
  const raw = '\uFEFF---\r\nto: "codex"\r\nfrom: claude\r\nsubject: "Build check"\r\nhub_channel: work\r\n---\r\n\r\nReady to merge.';
  const parsed = parseBusMarkdown(raw, 'fallback.md');
  assert.equal(parsed.to, 'codex');
  assert.equal(parsed.from, 'claude');
  assert.equal(parsed.subject, 'Build check');
  assert.equal(parsed.channel, 'work');
  assert.equal(parsed.body, 'Ready to merge.');
});

test('renderMarkdown neutralizes XSS vectors and renders safe formatting + mentions + #seq', () => {
  const malicious = '<script>alert(1)</script> [click](javascript:alert(2)) [safe](https://example.com) **bold** @reviewer see #42\n\n```js\nconst x = "<img onerror=alert(3)>";\n```';
  const html = renderMarkdown(malicious, ['reviewer']);
  assert.ok(!html.includes('<script>'));
  assert.ok(!html.includes('href="javascript:'));
  assert.ok(!html.includes('<img onerror'));
  assert.ok(html.includes('href="https://example.com"'));
  assert.ok(html.includes('<strong>bold</strong>'));
  assert.ok(html.includes('<span class="mention-tag">@reviewer</span>'));
  assert.ok(html.includes('data-jump-seq="42"'));
  assert.ok(html.includes('data-copy-code="true"'));
});
