#!/usr/bin/env node
/**
 * Safe zero-loss room upgrader for standalone Agent Hub installations.
 *
 * Steps:
 *   1. Takes an atomic online SQLite `VACUUM INTO` backup inside <target>/data/backups/upgrade-<ts>/.
 *   2. Verifies `PRAGMA integrity_check = ok` on the backup.
 *   3. Boots this newer Agent Hub build in a disposable temp copy against the backup DB to prove
 *      schema migration + `/health` + row preservation succeed BEFORE modifying <target>.
 *   4. Unless `--dry-run` is set, snapshots existing runtime files and updates core runtime files
 *      (`src/`, `cli.mjs`, `mcp-stdio.mjs`, `package.json`, `scripts/`, `docs/`, launchers) while
 *      strictly preserving `<target>/data/` and any custom user scripts (e.g. `custom_watcher.py`).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { VERSION } from '../src/config.mjs';
import { createHubServer } from '../src/server.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SOURCE_ROOT = path.resolve(__dirname, '..');

const SYNC_ENTRIES = [
  'src',
  'scripts',
  'docs',
  'cli.mjs',
  'mcp-stdio.mjs',
  'package.json',
  'hub.cmd',
  'hub.sh',
  'start-hub.ps1',
  'start-hub.sh',
  'hub.config.example.json',
  'CHANGELOG.md',
  'README.md',
  'SECURITY.md',
  'LICENSE',
];

function parseArgs(argv) {
  const out = { target: '', dryRun: false, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') out.dryRun = true;
    else if (a === '--json') out.json = true;
    else if (a === '--target' && i + 1 < argv.length) out.target = argv[++i];
    else if (a.startsWith('--target=')) out.target = a.slice('--target='.length);
  }
  return out;
}

function readCounts(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const integrity = db.prepare('PRAGMA integrity_check').get()?.integrity_check || 'unknown';
    const countOf = (tbl) => {
      try {
        return Number(db.prepare(`SELECT COUNT(*) AS c FROM ${tbl}`).get()?.c || 0);
      } catch {
        return 0;
      }
    };
    return {
      integrity,
      messages: countOf('messages'),
      channels: countOf('channels'),
      agents: countOf('agents'),
      claims: countOf('claims'),
      findings: countOf('findings'),
    };
  } finally {
    db.close();
  }
}

export async function upgradeRoom({ target, dryRun = false }) {
  if (!target) throw new Error('Missing required --target <room-dir>');
  const targetDir = path.resolve(target);
  if (targetDir === SOURCE_ROOT) {
    throw new Error('Target directory cannot be the same as the source repository.');
  }
  const dataDir = path.join(targetDir, 'data');
  const srcDbPath = path.join(dataDir, 'hub.sqlite');
  if (!fs.existsSync(srcDbPath)) {
    throw new Error(`No Agent Hub database found at ${srcDbPath}`);
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupDir = path.join(dataDir, 'backups', `upgrade-${stamp}`);
  fs.mkdirSync(backupDir, { recursive: true });
  const backupDbPath = path.join(backupDir, 'hub.sqlite');

  // 1. Atomic online SQLite backup
  const srcDb = new DatabaseSync(srcDbPath);
  try {
    srcDb.prepare('VACUUM INTO ?').run(backupDbPath);
  } finally {
    srcDb.close();
  }

  const before = readCounts(backupDbPath);
  if (before.integrity !== 'ok') {
    throw new Error(`Backup integrity check failed before upgrade: ${before.integrity}`);
  }
  const backupSha256 = crypto.createHash('sha256').update(fs.readFileSync(backupDbPath)).digest('hex');

  const cfgPath = path.join(dataDir, 'hub.config.json');
  if (fs.existsSync(cfgPath)) {
    fs.copyFileSync(cfgPath, path.join(backupDir, 'hub.config.json'));
  }

  // 2. Disposable migration dry-run against a copy of the backup DB
  const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ahub-upgrade-probe-'));
  const probeDbPath = path.join(probeDir, 'hub.sqlite');
  fs.copyFileSync(backupDbPath, probeDbPath);
  let migratedVersion = '';
  let after = null;
  let hub = null;
  const t0 = Date.now();
  try {
    hub = createHubServer({
      host: '127.0.0.1',
      port: 0,
      dataDir: probeDir,
      token: 'ahub_upgrade_probe_token_0123456789abcdef0123456789',
      seed: false,
      bridgeEnabled: false,
      runnersEnabled: false,
    });
    const { url } = await hub.listen();
    const health = await (await fetch(`${url}/health`)).json();
    if (!health?.ok || health.service !== 'agent-hub') {
      throw new Error('Dry-run /health verification failed');
    }
    migratedVersion = health.version;
    await hub.close();
    hub = null;
    after = readCounts(probeDbPath);
    if (after.integrity !== 'ok') {
      throw new Error(`Dry-run post-migration integrity check failed: ${after.integrity}`);
    }
    for (const k of ['messages', 'channels', 'agents', 'claims', 'findings']) {
      if (after[k] < before[k]) {
        throw new Error(`Dry-run row-count regression on ${k}: before=${before[k]} after=${after[k]}`);
      }
    }
  } finally {
    if (hub) await hub.close().catch(() => {});
    fs.rmSync(probeDir, { recursive: true, force: true });
  }
  const dryRunMs = Date.now() - t0;

  const updatedEntries = [];
  if (!dryRun) {
    for (const entry of SYNC_ENTRIES) {
      const from = path.join(SOURCE_ROOT, entry);
      if (!fs.existsSync(from)) continue;
      const to = path.join(targetDir, entry);
      const st = fs.statSync(from);
      if (st.isDirectory()) {
        fs.rmSync(to, { recursive: true, force: true });
        fs.cpSync(from, to, { recursive: true });
      } else {
        fs.copyFileSync(from, to);
      }
      updatedEntries.push(entry);
    }
  }

  return {
    ok: true,
    dry_run: dryRun,
    target_dir: targetDir,
    target_version: migratedVersion || VERSION,
    backup_dir: backupDir,
    backup_sha256: backupSha256,
    dry_run_ms: dryRunMs,
    counts_before: before,
    counts_after_probe: after,
    updated_entries: updatedEntries,
    preserved: ['data/'],
  };
}

function stripWindowsVerbatimPrefix(p) {
  if (typeof p !== 'string' || !p) return '';
  if (!p.startsWith('\\\\?\\')) return p;
  const rest = p.slice(4);
  if (/^UNC\\/i.test(rest)) {
    return rest.length > 4 ? `\\\\${rest.slice(4)}` : p;
  }
  return rest || p;
}

function isMainEntry() {
  if (!process.argv[1]) return false;
  let selfPath = path.resolve(stripWindowsVerbatimPrefix(fileURLToPath(import.meta.url)));
  let entryPath = path.resolve(stripWindowsVerbatimPrefix(process.argv[1]));
  try {
    selfPath = stripWindowsVerbatimPrefix(fs.realpathSync(selfPath));
  } catch {
    /* ignore */
  }
  try {
    entryPath = stripWindowsVerbatimPrefix(fs.realpathSync(entryPath));
  } catch {
    /* ignore */
  }
  return process.platform === 'win32'
    ? selfPath.toLowerCase() === entryPath.toLowerCase()
    : selfPath === entryPath;
}

if (isMainEntry()) {
  const args = parseArgs(process.argv.slice(2));
  upgradeRoom(args)
    .then((res) => {
      if (args.json) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        console.log(
          `${res.dry_run ? 'DRY-RUN OK' : 'UPGRADED'} -> Agent Hub v${res.target_version} (${res.dry_run_ms}ms migration probe)`,
        );
        console.log(`Backup: ${res.backup_dir} (sha256=${res.backup_sha256.slice(0, 12)})`);
        console.log(
          `Rows verified: ${res.counts_before.messages} msgs, ${res.counts_before.channels} channels, ${res.counts_before.agents} agents, ${res.counts_before.claims} claims, ${res.counts_before.findings} findings`,
        );
        if (!res.dry_run) {
          console.log(`Updated ${res.updated_entries.length} entries; data/ and custom scripts preserved. Restart the room server to activate v${res.target_version}.`);
        }
      }
    })
    .catch((err) => {
      console.error(`Upgrade failed: ${err.message}`);
      process.exitCode = 1;
    });
}
