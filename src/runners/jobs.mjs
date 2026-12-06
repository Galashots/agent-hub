// App-owned supervised background jobs & watchers (docs/APP-PLAN.md §11 #7 & #11).
// Runs local commands without a shell (shell: false), enforces protected-action guards,
// redacts secrets from stdout/stderr ring buffers, supports restart policies + interval schedules,
// and tears down entire process trees cleanly on stop and hub shutdown.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { nowIso } from '../config.mjs';
import { resolveCommand } from './env.mjs';
import { protectedReason } from './protected.mjs';
import { looksLikeSecret, redactSecrets } from './schema.mjs';

const VALID_POLICIES = new Set(['never', 'on-failure', 'always']);
const MAX_LOG_CHUNKS = 100;
const MAX_LOG_BYTES = 32 * 1024;
const MAX_CRASH_WINDOW_MS = 60_000;
const MAX_FAST_CRASHES = 5;

export function normalizeJobConfig(input = {}, { defaultCwd = '' } = {}) {
  const name = String(input.name || '').trim().slice(0, 80);
  if (!name) throw new Error('job name is required');
  if (looksLikeSecret(name)) throw new Error('job name looks like a secret');

  const command = String(input.command || '').trim();
  if (!command || command.length > 260 || /[\0\r\n]/.test(command)) {
    throw new Error('job command must be a valid executable path or name');
  }
  if (looksLikeSecret(command)) throw new Error('job command looks like a secret');

  const rawArgs = Array.isArray(input.args)
    ? input.args
    : typeof input.args === 'string' && input.args.trim()
      ? input.args.trim().split(/\s+/)
      : [];
  const args = rawArgs.map((a) => String(a ?? '')).slice(0, 32);
  for (const a of args) {
    if (a.length > 1000 || a.includes('\0')) throw new Error('invalid job argument');
    if (looksLikeSecret(a)) throw new Error('job args look like a secret; pass via environment instead');
  }

  // Enforce the same protected-action guard (blocks git push, npm publish, cast send, etc.)
  const fullCmd = [command, ...args].join(' ');
  const blocked = protectedReason('Bash', { command: fullCmd });
  if (blocked) {
    throw new Error(`job command refused (${blocked}): protected actions cannot run unattended`);
  }

  const cwd = String(input.cwd ?? '').trim().slice(0, 500) || defaultCwd;
  if (cwd && /[\0\r\n]/.test(cwd)) throw new Error('invalid job working folder');
  if (cwd && !fs.existsSync(cwd)) throw new Error(`job working folder does not exist: ${cwd}`);

  const restart_policy = String(input.restart_policy || 'on-failure').trim();
  if (!VALID_POLICIES.has(restart_policy)) {
    throw new Error("restart_policy must be 'never', 'on-failure', or 'always'");
  }

  const intervalRaw = Number(input.interval_sec ?? 0);
  const interval_sec = Number.isFinite(intervalRaw) && intervalRaw > 0 ? Math.min(Math.round(intervalRaw), 86400) : 0;

  return {
    name,
    command,
    args,
    cwd,
    restart_policy,
    interval_sec,
    auto_start: Boolean(input.auto_start),
  };
}

function killProcessTree(child) {
  if (!child || !child.pid) return;
  const pid = child.pid;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
        timeout: 3000,
      });
    } else {
      try {
        process.kill(-pid, 'SIGTERM');
      } catch {
        child.kill('SIGTERM');
      }
    }
  } catch {
    /* ignore */
  }
  try {
    child.kill('SIGKILL');
  } catch {
    /* ignore */
  }
}

export class JobSupervisor {
  constructor(store, { defaultCwd = '', baseEnv = process.env, broadcast = () => {}, backoffBaseMs = 400 } = {}) {
    this.store = store;
    this.defaultCwd = defaultCwd;
    this.baseEnv = baseEnv;
    this.broadcast = broadcast;
    this.backoffBaseMs = Math.max(50, Number(backoffBaseMs) || 400);
    this.live = new Map(); // id -> { child, timer, stopping, crashTimes, logs, bytes }
    this.closed = false;
  }

  startAutoJobs() {
    if (this.closed) return;
    for (const job of this.store.listJobs()) {
      if (job.auto_start && job.status !== 'running') {
        try {
          this.startJob(job.id);
        } catch {
          /* recorded on job */
        }
      }
    }
  }

  listJobs() {
    return this.store.listJobs().map((j) => {
      const rt = this.live.get(j.id);
      return {
        ...j,
        pid: rt?.child?.pid ?? j.pid ?? null,
      };
    });
  }

  getJobLogs(id) {
    const job = this.store.getJob(id);
    if (!job) return null;
    const rt = this.live.get(id);
    const logs = rt ? rt.logs.slice() : this.store.getJobLogs(id);
    return { id: job.id, name: job.name, status: job.status, logs };
  }

  createJob(input, { createdBy = 'owner', start = false } = {}) {
    const norm = normalizeJobConfig(input, { defaultCwd: this.defaultCwd });
    const job = this.store.createJob({ ...norm, created_by: createdBy });
    this.broadcast('job_updated', { job });
    if (start || norm.auto_start) {
      return this.startJob(job.id);
    }
    return job;
  }

  startJob(id) {
    if (this.closed) throw new Error('hub is shutting down');
    const job = this.store.getJob(id);
    if (!job) return null;
    let rt = this.live.get(id);
    if (rt?.child) return job;
    if (rt?.timer) {
      clearTimeout(rt.timer);
      rt.timer = null;
    }
    const existingLogs = rt ? rt.logs : this.store.getJobLogs(id);
    const existingBytes = existingLogs.reduce((n, l) => n + String(l.text || '').length, 0);
    rt = {
      child: null,
      timer: null,
      stopping: false,
      crashTimes: rt?.crashTimes || [],
      logs: existingLogs,
      bytes: existingBytes,
    };
    this.live.set(id, rt);
    this.#spawn(job, rt);
    return this.store.getJob(id);
  }

  async stopJob(id) {
    const job = this.store.getJob(id);
    if (!job) return null;
    const rt = this.live.get(id);
    if (rt) {
      rt.stopping = true;
      if (rt.timer) {
        clearTimeout(rt.timer);
        rt.timer = null;
      }
      const child = rt.child;
      if (child) {
        await new Promise((resolve) => {
          let settled = false;
          const done = () => {
            if (settled) return;
            settled = true;
            clearTimeout(fallback);
            resolve();
          };
          const fallback = setTimeout(done, 2500);
          child.once('close', done);
          killProcessTree(child);
        });
      }
      this.#flushLogs(id, rt);
      this.live.delete(id);
    }
    const updated = this.store.updateJob(id, {
      status: 'stopped',
      pid: null,
      last_stopped_at: nowIso(),
    });
    this.broadcast('job_updated', { job: updated });
    return updated;
  }

  async restartJob(id) {
    const existing = this.store.getJob(id);
    if (!existing) return null;
    await this.stopJob(id);
    return this.startJob(id);
  }

  async deleteJob(id) {
    const existing = this.store.getJob(id);
    if (!existing) return false;
    await this.stopJob(id);
    const ok = this.store.deleteJob(id);
    if (ok) this.broadcast('job_updated', { id, deleted: true });
    return ok;
  }

  async close() {
    this.closed = true;
    const ids = [...this.live.keys()];
    await Promise.all(ids.map((id) => this.stopJob(id).catch(() => {})));
  }

  #appendLog(id, rt, stream, rawText) {
    const text = redactSecrets(String(rawText || '')).slice(0, 4096);
    if (!text) return;
    const entry = { at: nowIso(), stream, text };
    rt.logs.push(entry);
    rt.bytes += text.length;
    while (rt.logs.length > MAX_LOG_CHUNKS || rt.bytes > MAX_LOG_BYTES) {
      const dropped = rt.logs.shift();
      if (!dropped) break;
      rt.bytes = Math.max(0, rt.bytes - String(dropped.text || '').length);
    }
    this.broadcast('job_log', { job_id: id, ...entry }, true);
  }

  #flushLogs(id, rt) {
    try {
      this.store.updateJob(id, { logs_json: JSON.stringify(rt.logs) });
    } catch {
      /* ignore if deleted or closed */
    }
  }

  #spawn(job, rt) {
    if (this.closed || rt.stopping) return;
    let child;
    try {
      const resolved = resolveCommand(job.command, { env: this.baseEnv });
      const file = resolved ? resolved.file : job.command;
      const spawnArgs = resolved ? [...resolved.prefixArgs, ...(job.args || [])] : job.args || [];
      child = spawn(file, spawnArgs, {
        cwd: job.cwd || this.defaultCwd || process.cwd(),
        env: { ...this.baseEnv },
        shell: false,
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      this.#appendLog(job.id, rt, 'system', `Failed to start: ${err.message}`);
      this.#flushLogs(job.id, rt);
      const updated = this.store.updateJob(job.id, {
        status: 'failed',
        pid: null,
        last_stopped_at: nowIso(),
      });
      this.broadcast('job_updated', { job: updated });
      return;
    }

    rt.child = child;
    const startedAt = nowIso();
    const running = this.store.updateJob(job.id, {
      status: 'running',
      pid: child.pid ?? null,
      last_started_at: startedAt,
    });
    this.broadcast('job_updated', { job: running });

    child.stdout?.on('data', (chunk) => this.#appendLog(job.id, rt, 'stdout', chunk.toString('utf8')));
    child.stderr?.on('data', (chunk) => this.#appendLog(job.id, rt, 'stderr', chunk.toString('utf8')));
    child.on('error', (err) => {
      this.#appendLog(job.id, rt, 'system', `Process error: ${err.message}`);
    });

    child.once('close', (code) => {
      if (rt.child === child) rt.child = null;
      const exitCode = Number.isInteger(code) ? code : 1;
      this.#flushLogs(job.id, rt);
      if (this.closed || rt.stopping) return;

      const latest = this.store.getJob(job.id);
      if (!latest) return;

      // Scheduled interval job: park in 'scheduled' and re-trigger after interval_sec
      if (latest.interval_sec > 0) {
        const parked = this.store.updateJob(job.id, {
          status: 'scheduled',
          pid: null,
          last_exit_code: exitCode,
          last_stopped_at: nowIso(),
        });
        this.broadcast('job_updated', { job: parked });
        rt.timer = setTimeout(() => {
          rt.timer = null;
          if (this.closed || rt.stopping) return;
          const fresh = this.store.getJob(job.id);
          if (!fresh) return;
          this.store.updateJob(job.id, { restart_count: (fresh.restart_count || 0) + 1 });
          this.#spawn(fresh, rt);
        }, latest.interval_sec * 1000);
        if (rt.timer.unref) rt.timer.unref();
        return;
      }

      // Long-running daemon job: evaluate restart_policy
      const shouldRestart =
        latest.restart_policy === 'always' ||
        (latest.restart_policy === 'on-failure' && exitCode !== 0);

      if (!shouldRestart) {
        const finalStatus = exitCode === 0 ? 'stopped' : 'failed';
        const done = this.store.updateJob(job.id, {
          status: finalStatus,
          pid: null,
          last_exit_code: exitCode,
          last_stopped_at: nowIso(),
        });
        this.live.delete(job.id);
        this.broadcast('job_updated', { job: done });
        return;
      }

      // Crash-loop breaker: pause if > MAX_FAST_CRASHES inside MAX_CRASH_WINDOW_MS
      const now = Date.now();
      rt.crashTimes = rt.crashTimes.filter((t) => now - t < MAX_CRASH_WINDOW_MS);
      rt.crashTimes.push(now);
      if (rt.crashTimes.length > MAX_FAST_CRASHES) {
        this.#appendLog(job.id, rt, 'system', `Crash loop detected (${rt.crashTimes.length} restarts in 60s); pausing job.`);
        this.#flushLogs(job.id, rt);
        const crashed = this.store.updateJob(job.id, {
          status: 'crashed',
          pid: null,
          last_exit_code: exitCode,
          last_stopped_at: nowIso(),
        });
        this.live.delete(job.id);
        this.broadcast('job_updated', { job: crashed });
        return;
      }

      const nextCount = (latest.restart_count || 0) + 1;
      const delayMs = Math.min(this.backoffBaseMs * Math.pow(2, Math.min(rt.crashTimes.length - 1, 5)), 30_000);
      this.#appendLog(job.id, rt, 'system', `Exited with code ${exitCode}; restarting in ${delayMs}ms (attempt #${nextCount}).`);
      this.#flushLogs(job.id, rt);
      const restarting = this.store.updateJob(job.id, {
        status: 'scheduled',
        pid: null,
        last_exit_code: exitCode,
        restart_count: nextCount,
        last_stopped_at: nowIso(),
      });
      this.broadcast('job_updated', { job: restarting });
      rt.timer = setTimeout(() => {
        rt.timer = null;
        if (this.closed || rt.stopping) return;
        const fresh = this.store.getJob(job.id);
        if (fresh) this.#spawn(fresh, rt);
      }, delayMs);
      if (rt.timer.unref) rt.timer.unref();
    });
  }
}
