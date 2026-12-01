import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { parseFlags } from '../cli.mjs';
import { createHubServer } from '../src/server.mjs';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, '..', 'cli.mjs');

test('CLI parseFlags does not let boolean flags swallow following positional arguments', () => {
  const { flags, pos } = parseFlags(['general', '--no-wake', '--from', 'claude', 'Hello team!']);
  assert.equal(flags['no-wake'], true);
  assert.equal(flags.from, 'claude');
  assert.deepEqual(pos, ['general', 'Hello team!']);

  const r2 = parseFlags(['--json', '--all', 'codex', '--timeout=15']);
  assert.equal(r2.flags.json, true);
  assert.equal(r2.flags.all, true);
  assert.equal(r2.flags.timeout, '15');
  assert.deepEqual(r2.pos, ['codex']);
});

test('CLI doctor, mcp-config, post, read, thread, react, pin, and export work end-to-end', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ahub-cli-'));
  const token = 'ahub_cli_test_token_0123456789abcdef0123456789ab';
  const hub = createHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: tmpDir,
    token,
    bridgeEnabled: false,
    seed: true,
  });

  const { url } = await hub.listen();
  const env = {
    ...process.env,
    AGENT_HUB_URL: url,
    AGENT_HUB_TOKEN: token,
    AGENT_HUB_DATA_DIR: tmpDir,
  };

  const runCli = async (...args) => {
    const { stdout } = await execFileAsync(process.execPath, ['--no-warnings', CLI_PATH, ...args], {
      env,
      encoding: 'utf8',
    });
    return stdout;
  };

  try {
    const doctorOut = await runCli('doctor');
    assert.match(doctorOut, /Built-in SQLite \+ FTS5/);
    assert.match(doctorOut, /ONLINE/);

    const mcpOut = await runCli('mcp-config', '--agent', 'cursor');
    assert.match(mcpOut, /"cursor"/);
    assert.match(mcpOut, /mcp-stdio\.mjs/);

    const postOut = await runCli('post', 'work', '--no-wake', '--from', 'claude', 'Testing boolean flag fix!');
    assert.match(postOut, /Posted #\d+ to #work as @claude/);

    const readJson = JSON.parse(await runCli('read', 'work', '--json'));
    const posted = readJson.messages.find((m) => m.body === 'Testing boolean flag fix!');
    assert.ok(posted);

    await runCli('react', String(posted.seq), 'ack', '--agent', 'codex');
    await runCli('pin', String(posted.seq));

    const exportPath = path.join(tmpDir, 'out.md');
    await runCli('export', '--format', 'md', '--channel', 'work', '--out', exportPath);
    const exported = fs.readFileSync(exportPath, 'utf8');
    assert.match(exported, /Testing boolean flag fix!/);

    // Phase 5D: Online SQLite VACUUM INTO backup works while server is live and excludes secret.token by default
    const backupDir = path.join(tmpDir, 'snap-1');
    const backupJson = JSON.parse(await runCli('backup', '--out', backupDir, '--json'));
    assert.equal(backupJson.ok, true);
    assert.equal(backupJson.integrity, 'ok');
    assert.match(backupJson.sha256, /^[a-f0-9]{64}$/);
    assert.ok(backupJson.counts.messages >= 1);
    assert.ok(fs.existsSync(path.join(backupDir, 'hub.sqlite')));
    assert.ok(!fs.existsSync(path.join(backupDir, 'secret.token')), 'secret.token must not be copied unless --include-token');
  } finally {
    await hub.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Phase 5D: scripts/upgrade-room.mjs validates backup + migration dry-run and preserves data/ + custom files', async () => {
  const { upgradeRoom } = await import('../scripts/upgrade-room.mjs');
  const roomDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ahub-room-upgrade-'));
  const dataDir = path.join(roomDir, 'data');
  const token = 'ahub_upgrade_test_token_0123456789abcdef0123456789';
  const hub = createHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir,
    token,
    bridgeEnabled: false,
    runnersEnabled: false,
    seed: true,
  });

  try {
    await hub.listen();
    fs.writeFileSync(path.join(roomDir, 'custom_watcher.py'), '# custom script preserved\n', 'utf8');
    fs.writeFileSync(path.join(dataDir, 'hub.config.json'), JSON.stringify({ port: 18790, defaultHuman: 'owner' }), 'utf8');

    // 1. Dry-run backs up and validates migration without writing runtime files
    const dry = await upgradeRoom({ target: roomDir, dryRun: true });
    assert.equal(dry.ok, true);
    assert.equal(dry.dry_run, true);
    assert.equal(dry.counts_after_probe.integrity, 'ok');
    assert.equal(dry.updated_entries.length, 0);
    assert.ok(!fs.existsSync(path.join(roomDir, 'cli.mjs')));

    // 2. Real upgrade syncs core files while strictly preserving data/ and custom scripts
    const live = await upgradeRoom({ target: roomDir, dryRun: false });
    assert.equal(live.ok, true);
    assert.ok(live.updated_entries.includes('src'));
    assert.ok(live.updated_entries.includes('cli.mjs'));
    assert.ok(fs.existsSync(path.join(roomDir, 'cli.mjs')));
    assert.ok(fs.existsSync(path.join(roomDir, 'src', 'public', 'sw.js')));
    assert.equal(fs.readFileSync(path.join(roomDir, 'custom_watcher.py'), 'utf8'), '# custom script preserved\n');
    assert.ok(fs.existsSync(path.join(dataDir, 'hub.config.json')));
    assert.ok(fs.existsSync(path.join(live.backup_dir, 'hub.sqlite')));
  } finally {
    await hub.close();
    fs.rmSync(roomDir, { recursive: true, force: true });
  }
});
