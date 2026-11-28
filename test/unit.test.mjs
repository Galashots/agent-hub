import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseBusMarkdown } from '../src/bridge.mjs';
import { extractMentions, loadConfig } from '../src/config.mjs';
import { HubDB, buildSafeFtsQuery } from '../src/db.mjs';
import { renderMarkdown } from '../src/public/assets/markdown.js';
import { parseAgyModelsOutput, parseCodexModelListResult } from '../src/runners/cli-tools.mjs';
import { normalizeAgentConfig } from '../src/runners/schema.mjs';

test('channel deletion exports the same messages it removes while another writer is active', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-channel-export-'));
  const file = path.join(dir, 'room.sqlite');
  const room = new HubDB(file);
  const other = new HubDB(file);
  t.after(() => {
    other.close();
    room.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  room.ensureChannel('art');
  room.postMessage({ channel: 'art', sender: 'artist', body: 'Saved sketch' });
  other.db.exec('PRAGMA busy_timeout = 0');
  const exportChannel = room.exportChannel.bind(room);
  room.exportChannel = (name) => {
    const snapshot = exportChannel(name);
    assert.throws(() => other.postMessage({ channel: name, sender: 'artist', body: 'Late sketch' }), /locked|busy/i);
    return snapshot;
  };
  assert.throws(() => room.deleteChannel('art', { exportDir: file }));
  assert.equal(room.readMessages({ channel: 'art' }).length, 1);
  const result = room.deleteChannel('art', { exportDir: dir });
  assert.equal(result.messages, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(result.exportPath, 'utf8')).messages.map(m => m.body), ['Saved sketch']);
  assert.equal(room.deleteChannel('art', { exportDir: dir }), null);
});

test('owner memory filters the room and audience before limiting results', () => {
  const db = new HubDB(':memory:');
  try {
    db.ensureChannel('art');
    db.ensureChannel('general');
    const note = db.saveMemory({ scope: 'room', channel: 'art', content: 'Draft caption' });
    db.saveMemory({ scope: 'room', channel: 'general', content: 'Draft layout' });
    db.saveMemory({ scope: 'shared', content: 'Draft schedule' });
    for (const query of ['', 'Draft']) {
      const results = db.recallMemory({ all: true, channel: 'art', scope: 'room', query, limit: 1 });
      assert.deepEqual(results.map((n) => n.id), [note.id]);
    }
  } finally {
    db.close();
  }
});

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

test('HubDB: original delivery is immutable across edits; old databases are upgraded once without inventing recipients', () => {
  const dir = fs.mkdtempSync(path.join(process.env.AGENT_HUB_TEST_TMP || os.tmpdir(), 'ahub-deliveries-'));
  const dbPath = path.join(dir, 'hub.sqlite');
  try {
    let db = new HubDB(dbPath);
    for (const id of ['alice', 'bob', 'carol']) db.upsertAgent({ id });
    const m1 = db.postMessage({ sender: 'human', body: 'hi @alice @bob', to: ['bob'] });
    assert.deepEqual(m1.delivered_to.map((d) => d.agent), ['alice', 'bob'], 'To + text overlap is delivered once');
    assert.deepEqual(m1.mentions, ['alice', 'bob']);
    assert.deepEqual(m1.to, ['bob']);
    assert.ok(m1.delivered_to.every((d) => d.origin === 'send' && d.at === m1.created_at));
    const m2 = db.postMessage({ sender: 'human', body: 'heads up @all' });
    assert.deepEqual(m2.delivered_to.map((d) => d.agent), ['alice', 'bob', 'carol'], '@all is snapshotted at send time');
    db.upsertAgent({ id: 'dave' });
    assert.ok(!db.getMessage(m2.seq).delivered_to.some((d) => d.agent === 'dave'), 'later signups gain no original delivery');

    // Editing changes current mentions and search, never the original delivery.
    const before = JSON.stringify(m1.delivered_to);
    const e1 = db.editMessage(m1.seq, { body: 'actually @carol' });
    assert.deepEqual(e1.mentions, ['carol']);
    assert.equal(JSON.stringify(e1.delivered_to), before);
    assert.ok(db.readMessages({ mentions_for: 'carol' }).some((m) => m.seq === m1.seq), 'search follows the text');
    assert.ok(!db.readMessages({ delivered_for: 'carol' }).some((m) => m.seq === m1.seq), 'edits deliver to nobody new');
    assert.ok(db.readMessages({ delivered_for: 'alice' }).some((m) => m.seq === m1.seq), 'original recipient keeps it');
    assert.ok(db.readMessages({ mentions_for: 'bob' }).some((m) => m.seq === m1.seq), 'explicit To stays searchable');

    // Simulate a pre-upgrade database: no delivery rows, no marker, and an edit made by old code
    // (text changed, mention index left as originally routed).
    const m3 = db.postMessage({ sender: 'human', body: 'ping @alice' });
    db.db.exec('DELETE FROM message_deliveries; DELETE FROM hub_meta;');
    db.db.prepare("UPDATE messages SET body = 'ping @carol', edited_at = '2026-01-01T00:00:00Z' WHERE seq = ?").run(m3.seq);
    db.close();

    db = new HubDB(dbPath);
    const r3 = db.getMessage(m3.seq);
    assert.deepEqual(r3.delivered_to, [{ agent: 'alice', at: m3.created_at, origin: 'reconstructed' }], 'original target kept, labelled reconstructed');
    assert.deepEqual(r3.mentions, ['carol'], 'current text re-parsed on upgrade');
    assert.ok(db.readMessages({ mentions_for: 'carol' }).some((m) => m.seq === m3.seq));
    assert.ok(!db.readMessages({ delivered_for: 'carol' }).some((m) => m.seq === m3.seq));
    const r2 = db.getMessage(m2.seq);
    assert.ok(r2.delivered_to.some((d) => d.agent === '*' && d.origin === 'reconstructed'), 'a surviving wildcard stays a wildcard');
    assert.ok(!r2.delivered_to.some((d) => d.agent === 'dave'), 'no invented people');
    const snapshot = JSON.stringify(db.db.prepare('SELECT * FROM message_deliveries ORDER BY seq, agent_id').all());
    db.close();

    db = new HubDB(dbPath); // second open: migration does not run again
    assert.equal(JSON.stringify(db.db.prepare('SELECT * FROM message_deliveries ORDER BY seq, agent_id').all()), snapshot, 'no duplicates, timestamps unchanged');
    const m4 = db.postMessage({ sender: 'human', body: 'new @dave' });
    assert.deepEqual(m4.delivered_to.map((d) => [d.agent, d.origin]), [['dave', 'send']]);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('HubDB upgrade: old rows get text-only mentions after their original delivery is preserved (idempotent)', () => {
  const dir = fs.mkdtempSync(path.join(process.env.AGENT_HUB_TEST_TMP || os.tmpdir(), 'ahub-mentions-text-'));
  const dbPath = path.join(dir, 'hub.sqlite');
  try {
    let db = new HubDB(dbPath);
    db.upsertAgent({ id: 'bob' });
    db.upsertAgent({ id: 'carol' });
    const toOnly = db.postMessage({ sender: 'human', body: 'no mention in this text', to: ['bob'] });
    const mixed = db.postMessage({ sender: 'human', body: 'hey @carol', to: ['bob'] });
    // Simulate rows written by the old code: To recipients folded into `mentions`, and no upgrade marker.
    db.db.prepare("UPDATE messages SET mentions_json = '[\"bob\"]' WHERE seq = ?").run(toOnly.seq);
    db.db.prepare("UPDATE messages SET mentions_json = '[\"carol\",\"bob\"]' WHERE seq = ?").run(mixed.seq);
    db.db.exec("DELETE FROM hub_meta WHERE key = 'mentions_text_v1'");
    const deliveriesBefore = JSON.stringify(db.db.prepare('SELECT * FROM message_deliveries ORDER BY seq, agent_id').all());
    db.close();

    db = new HubDB(dbPath);
    const a = db.getMessage(toOnly.seq);
    assert.deepEqual(a.mentions, [], 'a To-only message mentions nobody in its text');
    assert.deepEqual(a.to, ['bob']);
    assert.deepEqual(db.getMessage(mixed.seq).mentions, ['carol']);
    assert.ok(db.readMessages({ mentions_for: 'bob' }).some((m) => m.seq === toOnly.seq), 'To recipient still finds it');
    assert.ok(db.readMessages({ delivered_for: 'bob' }).some((m) => m.seq === toOnly.seq), 'original delivery intact');
    assert.equal(JSON.stringify(db.db.prepare('SELECT * FROM message_deliveries ORDER BY seq, agent_id').all()), deliveriesBefore, 'deliveries untouched');
    const after = JSON.stringify(db.db.prepare('SELECT seq, mentions_json, meta_json FROM messages ORDER BY seq').all());
    db.close();

    db = new HubDB(dbPath);
    assert.equal(JSON.stringify(db.db.prepare('SELECT seq, mentions_json, meta_json FROM messages ORDER BY seq').all()), after, 'second open changes nothing');
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('renderMarkdown strips trailing punctuation on bare URLs and renders strikethrough, hr, and task checkboxes safely', () => {
  const input = [
    'See https://github.com/org/repo. Also (https://en.wikipedia.org/wiki/Foo_(bar)), and ~~deprecated~~.',
    '',
    '---',
    '',
    '- [x] Done item <script>x</script>',
    '- [ ] Pending item',
  ].join('\n');
  const html = renderMarkdown(input, ['neon']);
  assert.ok(
    html.includes('href="https://github.com/org/repo" target="_blank" rel="noopener noreferrer">https://github.com/org/repo</a>.'),
    'trailing period stays outside link',
  );
  assert.ok(
    html.includes('href="https://en.wikipedia.org/wiki/Foo_(bar)" target="_blank" rel="noopener noreferrer">https://en.wikipedia.org/wiki/Foo_(bar)</a>),'),
    'balanced parens stay in link while outer paren and comma stay outside',
  );
  assert.ok(html.includes('<del>deprecated</del>'));
  assert.ok(html.includes('<hr class="md-hr" />'));
  assert.ok(html.includes('<ul class="md-task-list">'));
  assert.ok(html.includes('<li class="md-task is-done">'));
  assert.ok(html.includes('<li class="md-task">'));
  assert.ok(!html.includes('<script>'));
});

test('Phase 9: live CLI model parsers (Codex app-server & Antigravity agy) extract models, efforts, and speeds cleanly', () => {
  const codexParsed = parseCodexModelListResult({
    data: [
      {
        id: 'gpt-daybreak-blue-latest',
        displayName: 'Daybreak Blue',
        description: 'Frontier coding & reasoning model',
        isDefault: false,
        hidden: false,
        supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }, { reasoningEffort: 'ultra' }],
        additionalSpeedTiers: [],
        serviceTiers: ['default'],
      },
      {
        id: 'gpt-6.2-astra',
        displayName: 'GPT-6.2-Astra',
        isDefault: true,
        hidden: false,
        supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }, { reasoningEffort: 'high' }, { reasoningEffort: 'xhigh' }],
        additionalSpeedTiers: ['fast', 'ultrafast'],
        serviceTiers: ['priority', 'ultrafast'],
      },
      {
        id: 'hidden-internal',
        displayName: 'Internal Only',
        hidden: true,
      },
    ],
  });
  assert.equal(codexParsed.length, 2, 'hidden models are excluded');
  const daybreak = codexParsed.find((m) => m.id === 'gpt-daybreak-blue-latest');
  assert.ok(daybreak);
  assert.equal(daybreak.label, 'Daybreak Blue');
  assert.deepEqual(daybreak.efforts, ['low', 'high', 'ultra']);
  assert.deepEqual(daybreak.speeds, ['standard']);
  const astra = codexParsed.find((m) => m.id === 'gpt-6.2-astra');
  assert.equal(astra.isDefault, true);
  assert.deepEqual(astra.speeds, ['standard', 'fast', 'ultrafast']);

  const agyParsed = parseAgyModelsOutput([
    'MODEL_ID\tDISPLAY_NAME\tSTATUS',
    'gemini-4-neon-high\tGemini 4 Neon (High)\tdefault',
    'claude-opus-5-5-high\tClaude Opus 5.5 (High)\tavailable',
    'gemini-4-neon-high\tDuplicate\tavailable',
  ].join('\n'));
  assert.equal(agyParsed.length, 2);
  assert.equal(agyParsed[0].id, 'gemini-4-neon-high');
  assert.equal(agyParsed[0].label, 'Gemini 4 Neon (High)');
  assert.equal(agyParsed[0].isDefault, true);
  assert.equal(agyParsed[1].id, 'claude-opus-5-5-high');
});

test('Phase 9: guarded Timed Full Auto (yolo) works on Codex app-server and Antigravity ACP, and refuses unsafe transports or unconfirmed grants', () => {
  // Missing confirmation refuses yolo
  assert.throws(
    () => normalizeAgentConfig({ id: 'codex-1', provider: 'codex', approvalMode: 'yolo' }),
    /confirmYolo/i,
  );
  // Legacy exec transport refuses yolo on Codex
  assert.throws(
    () => normalizeAgentConfig({ id: 'codex-1', provider: 'codex', transport: 'exec', approvalMode: 'yolo', confirmYolo: true, yoloMinutes: 60 }),
    /app-server|interactive/i,
  );
  // Valid Codex app-server yolo succeeds with bounded expiry & ultrafast speed
  const cx = normalizeAgentConfig({
    id: 'codex-1',
    provider: 'codex',
    model: 'gpt-daybreak-blue-latest',
    effort: 'ultra',
    speed: 'ultrafast',
    approvalMode: 'yolo',
    confirmYolo: true,
    yoloMinutes: 90,
  });
  assert.equal(cx.approvalMode, 'yolo');
  assert.equal(cx.speed, 'ultrafast');
  assert.equal(cx.effort, 'ultra');
  assert.ok(cx.yoloExpiresAt && Date.parse(cx.yoloExpiresAt) > Date.now());

  // Legacy per-turn transport refuses yolo on Antigravity
  assert.throws(
    () => normalizeAgentConfig({ id: 'agy-1', provider: 'antigravity', agyAccount: 'enterprise', transport: 'per-turn', approvalMode: 'yolo', confirmYolo: true }),
    /ACP|interactive/i,
  );
  // Valid Antigravity ACP yolo succeeds
  const agy = normalizeAgentConfig({
    id: 'agy-1',
    provider: 'antigravity',
    agyAccount: 'enterprise',
    approvalMode: 'yolo',
    confirmYolo: true,
    yoloMinutes: 45,
  });
  assert.equal(agy.approvalMode, 'yolo');
  assert.ok(agy.yoloExpiresAt && Date.parse(agy.yoloExpiresAt) > Date.now());
});
