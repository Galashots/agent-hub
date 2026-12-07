// Live CLI model discovery and official CLI self-update helpers for built-in managed providers.
// Strictly uses each tool's official binary & subcommand with shell: false (no arbitrary shell execution),
// bounded output capture, secret redaction, and safe parsing.

import { spawn } from 'node:child_process';
import { buildChildEnv, killTree, resolveCommand } from './env.mjs';
import { acpPresetById } from './presets.mjs';
import { PROVIDERS, redactSecrets } from './schema.mjs';

const MODEL_ID_RE = /^[A-Za-z0-9._:/@\-[\]]{1,120}$/;
const ANSI_RE = /\x1B\][^\x07\x1B]*(?:\x07|\x1B\\)|\x1B\[[0-9;?]*[ -/]*[@-~]/g;
const BINARY_CACHE_TTL_MS = 60_000;
const presetBinaryCache = new Map();

export const CLI_TOOL_SPECS = Object.freeze({
  claude: Object.freeze({
    id: 'claude',
    label: 'Claude Code',
    updateArgs: Object.freeze(['update']),
    modelsArgs: null,
    updateNote: 'Runs `claude update` (official Claude Code updater).',
  }),
  codex: Object.freeze({
    id: 'codex',
    label: 'Codex CLI',
    updateArgs: Object.freeze(['update']),
    modelsArgs: Object.freeze(['app-server', '--stdio']),
    modelsMode: 'codex-app-server',
    updateNote: 'Runs `codex update` (official Codex CLI updater) and queries live models, efforts & speed tiers via `codex app-server`.',
  }),
  antigravity: Object.freeze({
    id: 'antigravity',
    label: 'Antigravity CLI (agy)',
    updateArgs: Object.freeze(['update']),
    modelsArgs: Object.freeze(['models']),
    updateNote: 'Runs `agy update` (official Antigravity CLI updater) and queries `agy models` live.',
  }),
  omp: Object.freeze({
    id: 'omp',
    label: 'Oh My Pi (omp)',
    updateArgs: null,
    modelsArgs: null,
    updateNote: 'Update via your package manager.',
  }),
  grok: Object.freeze({
    id: 'grok',
    label: 'Grok CLI',
    updateArgs: null,
    modelsArgs: Object.freeze(['models']),
    updateNote: 'Update via your package manager; live models discovered via `grok models`.',
  }),
  opencode: Object.freeze({
    id: 'opencode',
    label: 'OpenCode',
    updateArgs: null,
    modelsArgs: Object.freeze(['models']),
    updateNote: 'Update via your package manager; live models discovered via `opencode models`.',
  }),
  qwen: Object.freeze({
    id: 'qwen',
    label: 'Qwen Code',
    updateArgs: null,
    modelsArgs: null,
    updateNote: 'Update via `npm i -g @qwen-code/qwen-code`.',
  }),
  kimi: Object.freeze({
    id: 'kimi',
    label: 'Kimi Code CLI',
    updateArgs: null,
    modelsArgs: null,
    updateNote: 'Update via `npm i -g @moonshot-ai/kimi-code`.',
  }),
  codebuddy: Object.freeze({
    id: 'codebuddy',
    label: 'CodeBuddy CLI',
    updateArgs: null,
    modelsArgs: null,
    updateNote: 'Update via `npm i -g @tencent-ai/codebuddy-code`.',
  }),
  qoder: Object.freeze({
    id: 'qoder',
    label: 'Qoder CLI',
    updateArgs: null,
    modelsArgs: null,
    updateNote: 'Update via `npm i -g @qoder-ai/qodercli`.',
  }),
});

export function clearPresetBinaryCache() {
  presetBinaryCache.clear();
}

/**
 * Fast, cached, Windows `.cmd`-safe binary presence detector for `ACP_PRESETS` and `CLI_PRESETS`.
 * Uses `resolveCommand` (sync PATH stat + npm shim resolution, zero shell execution, zero child spawns)
 * with a 60s TTL cache so `/api/runner/presets` incurs zero startup or request slowdown.
 */
export function detectPresetBinaries(presets = [], { env = process.env, platform = process.platform, refresh = false, ttlMs = BINARY_CACHE_TTL_MS } = {}) {
  const list = Array.isArray(presets) ? presets : [];
  const pathVal = String(env?.PATH || env?.Path || '');
  const key = `${platform}\0${pathVal}\0${list.map((p) => `${p.id}:${p.command}`).join(',')}`;
  const now = Date.now();
  const cached = presetBinaryCache.get(key);
  if (!refresh && cached && now - cached.at < ttlMs) {
    return cached.value;
  }
  const value = list.map((preset) => {
    if (!preset?.command) {
      return { ...preset, detected: { found: false, path: null } };
    }
    const resolved = resolveCommand(preset.command, { env, platform });
    return {
      ...preset,
      detected: resolved
        ? { found: true, path: resolved.prefixArgs[0] || resolved.file }
        : { found: false, path: null },
    };
  });
  presetBinaryCache.set(key, { at: now, value });
  if (presetBinaryCache.size > 32) {
    const firstKey = presetBinaryCache.keys().next().value;
    if (firstKey !== undefined) presetBinaryCache.delete(firstKey);
  }
  return value;
}

export function stripAnsi(text) {
  return String(text || '').replace(ANSI_RE, '');
}

/**
 * Parse tab- or multi-space-separated `agy models` output into clean `{ id, label }` objects.
 * Ignores status lines like "Fetching available models..." and invalid/duplicate model IDs.
 */
export function parseAgyModelsOutput(rawOutput) {
  const clean = stripAnsi(rawOutput);
  const seen = new Set();
  const out = [];
  for (const rawLine of clean.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^fetching\b/i.test(line) || /^loading\b/i.test(line) || /^available\b/i.test(line)) continue;
    let id = '';
    let label = '';
    let isDefault = false;
    if (line.includes('\t')) {
      const parts = line.split('\t').map((s) => s.trim()).filter(Boolean);
      id = parts[0] || '';
      if (/^(model(_?id)?|id)$/i.test(id)) continue;
      const tail = parts.slice(1);
      if (tail.length >= 2 && /^(default|available|recommended|active|deprecated)$/i.test(tail[tail.length - 1])) {
        isDefault = /^default$/i.test(tail.pop());
      }
      label = tail.join(' · ');
    } else {
      const m = /^([A-Za-z0-9._:/@\-[\]]{2,120})(?:\s{2,}(.+))?$/.exec(line);
      if (!m) continue;
      id = m[1];
      if (/^(model(_?id)?|id)$/i.test(id)) continue;
      label = (m[2] || '').trim();
    }
    if (!id || !MODEL_ID_RE.test(id) || id.includes('...') || seen.has(id)) continue;
    // Skip prose words that lack any digit, dash, slash, dot, or colon unless paired with an explicit label
    if (!label && !/[-./:\d]/.test(id)) continue;
    seen.add(id);
    out.push({ id, label: label || id, ...(isDefault ? { isDefault: true } : {}) });
    if (out.length >= 120) break;
  }
  return out;
}

export function spawnCapture(file, args, { env = process.env, timeoutMs = 15000, maxBytes = 64 * 1024 } = {}) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;

    const finish = (code, error = '') => {
      if (settled) return;
      settled = true;
      resolve({
        ok: !timedOut && !error && code === 0,
        code: typeof code === 'number' ? code : -1,
        timedOut,
        error,
        stdout: redactSecrets(stripAnsi(stdout)),
        stderr: redactSecrets(stripAnsi(stderr)),
      });
    };

    let child;
    try {
      child = spawn(file, args, {
        env: buildChildEnv({}, env),
        windowsHide: true,
        detached: process.platform !== 'win32',
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      return finish(-1, err?.message || String(err));
    }

    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
      finish(-1, `Timed out after ${Math.round(timeoutMs / 1000)}s`);
    }, timeoutMs);
    timer.unref?.();

    const append = (cur, chunk) => {
      if (cur.length >= maxBytes) return cur;
      return cur + String(chunk).slice(0, maxBytes - cur.length);
    };
    child.stdout?.on('data', (d) => {
      stdout = append(stdout, d);
    });
    child.stderr?.on('data', (d) => {
      stderr = append(stderr, d);
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      finish(-1, err?.message || String(err));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      finish(code ?? -1);
    });
  });
}

export async function readCliVersion(cmd, { env = process.env, timeoutMs = 8000 } = {}) {
  if (!cmd?.file) return null;
  const res = await spawnCapture(cmd.file, [...(cmd.prefixArgs || []), '--version'], { env, timeoutMs, maxBytes: 8192 });
  const combined = `${res.stdout}\n${res.stderr}`;
  const line = combined.split(/\r?\n/).find((l) => /\d+\.\d+/.test(l)) || '';
  return line.trim().slice(0, 80) || null;
}

/**
 * Parse a `codex app-server` JSON-RPC `model/list` result into normalized per-model capability descriptors
 * including exact model IDs (e.g. `gpt-daybreak-blue-latest`), display names, supported reasoning efforts,
 * and supported speed tiers (`standard`, `fast`, `ultrafast`).
 */
export function parseCodexModelListResult(result) {
  const rows = Array.isArray(result?.data) ? result.data : Array.isArray(result) ? result : [];
  const seen = new Set();
  const out = [];
  for (const item of rows) {
    if (!item || typeof item !== 'object' || item.hidden === true) continue;
    const id = String(item.id || item.model || '').trim();
    if (!id || !MODEL_ID_RE.test(id) || seen.has(id)) continue;
    seen.add(id);
    const efforts = Array.isArray(item.supportedReasoningEfforts)
      ? item.supportedReasoningEfforts
          .map((e) => String(typeof e === 'string' ? e : e?.reasoningEffort || '').trim().toLowerCase())
          .filter((e) => ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'].includes(e))
      : [];
    const tiers = new Set(['standard']);
    for (const t of Array.isArray(item.additionalSpeedTiers) ? item.additionalSpeedTiers : []) {
      const clean = String(t || '').trim().toLowerCase();
      if (clean === 'fast' || clean === 'priority') tiers.add('fast');
      if (clean === 'ultrafast') tiers.add('ultrafast');
    }
    for (const st of Array.isArray(item.serviceTiers) ? item.serviceTiers : []) {
      const sid = String(st?.id || '').trim().toLowerCase();
      if (sid === 'priority' || sid === 'fast') tiers.add('fast');
      if (sid === 'ultrafast') tiers.add('ultrafast');
    }
    out.push({
      id,
      label: String(item.displayName || id).trim().slice(0, 80),
      description: String(item.description || '').trim().slice(0, 160),
      isDefault: Boolean(item.isDefault),
      efforts: [...new Set(efforts)],
      defaultEffort: String(item.defaultReasoningEffort || '').trim().toLowerCase(),
      speeds: [...tiers],
    });
    if (out.length >= 120) break;
  }
  return out;
}

export function discoverCodexAppServerModels(cmd, { env = process.env, timeoutMs = 10000 } = {}) {
  return new Promise((resolve) => {
    if (!cmd?.file) return resolve({ ok: false, models: [], error: 'codex binary not found' });
    let settled = false;
    let buf = '';
    let stderr = '';
    let child;
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (child) killTree(child);
      resolve(payload);
    };
    const timer = setTimeout(() => {
      finish({ ok: false, models: [], error: `codex app-server timed out after ${Math.round(timeoutMs / 1000)}s` });
    }, timeoutMs);
    timer.unref?.();

    try {
      child = spawn(cmd.file, [...(cmd.prefixArgs || []), 'app-server', '--stdio'], {
        env: buildChildEnv({}, env),
        windowsHide: true,
        detached: process.platform !== 'win32',
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      return finish({ ok: false, models: [], error: err?.message || String(err) });
    }

    child.stdin?.on('error', () => {});
    child.stderr?.on('data', (d) => {
      if (stderr.length < 4096) stderr += String(d);
    });
    child.stdout?.on('data', (d) => {
      buf += String(d);
      let idx;
      while ((idx = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.id === 1) {
            if (msg.error) return finish({ ok: false, models: [], error: msg.error.message || 'initialize failed' });
            child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'initialized' })}\n`);
            child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'model/list', params: { includeHidden: false } })}\n`);
          } else if (msg.id === 2) {
            if (msg.error) return finish({ ok: false, models: [], error: msg.error.message || 'model/list failed' });
            const models = parseCodexModelListResult(msg.result);
            return finish({ ok: models.length > 0, models, error: models.length ? '' : 'Empty model list' });
          }
        } catch {
          /* ignore non-JSON lines */
        }
      }
    });
    child.on('error', (err) => finish({ ok: false, models: [], error: err?.message || String(err) }));
    child.on('close', () => {
      if (!settled) {
        finish({ ok: false, models: [], error: redactSecrets(stripAnsi(stderr)).trim().slice(0, 200) || 'codex app-server exited before returning models' });
      }
    });

    try {
      child.stdin.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { clientInfo: { name: 'agent-hub', version: '1.5.0' }, capabilities: {} },
        })}\n`,
      );
    } catch (err) {
      finish({ ok: false, models: [], error: err?.message || String(err) });
    }
  });
}

/**
 * Discover live models from an installed CLI when supported (`codex app-server` `model/list`, `agy models`),
 * or return the provider's default preset hints honestly when no non-interactive list command exists.
 */
export async function discoverCliModels(providerId, cmd, { env = process.env, timeoutMs = 15000 } = {}) {
  const pid = String(providerId || '').trim().toLowerCase();
  const spec = CLI_TOOL_SPECS[pid];
  const preset = PROVIDERS[pid] || acpPresetById(pid);
  const checkedAt = new Date().toISOString();

  if (!preset) {
    return { ok: false, provider: pid, models: [], source: 'unknown', checked_at: checkedAt, error: `Unknown provider '${pid}'` };
  }

  if (spec?.modelsMode === 'codex-app-server' && cmd?.file) {
    const res = await discoverCodexAppServerModels(cmd, { env, timeoutMs: Math.min(timeoutMs, 12000) });
    if (res.ok && res.models.length > 0) {
      return {
        ok: true,
        provider: pid,
        models: res.models,
        source: 'cli',
        checked_at: checkedAt,
        note: `Discovered ${res.models.length} live models & per-model options directly from Codex CLI.`,
      };
    }
    return {
      ok: false,
      provider: pid,
      models: (preset.models || []).filter(Boolean).map((id) => ({ id, label: id })),
      source: 'preset',
      checked_at: checkedAt,
      error: res.error || 'Could not query Codex CLI model list',
    };
  }

  if (spec?.modelsArgs && cmd?.file) {
    const res = await spawnCapture(cmd.file, [...(cmd.prefixArgs || []), ...spec.modelsArgs], { env, timeoutMs });
    if (res.ok) {
      const parsed = parseAgyModelsOutput(res.stdout);
      if (parsed.length > 0) {
        return {
          ok: true,
          provider: pid,
          models: parsed,
          source: 'cli',
          checked_at: checkedAt,
          note: `Discovered ${parsed.length} live models directly from \`${preset.command} ${spec.modelsArgs.join(' ')}\`.`,
        };
      }
    }
    return {
      ok: false,
      provider: pid,
      models: (preset.models || []).filter(Boolean).map((id) => ({ id, label: id })),
      source: 'preset',
      checked_at: checkedAt,
      error: res.error || res.stderr.trim().slice(0, 200) || 'No models returned by CLI',
    };
  }

  return {
    ok: true,
    provider: pid,
    models: (preset.models || []).filter(Boolean).map((id) => ({ id, label: id })),
    source: 'preset',
    checked_at: checkedAt,
    note: 'Leave Model blank ("Tool\'s default") to automatically inherit the newest default model after CLI updates.',
  };
}

/**
 * Run a provider's official self-update command (`claude update`, `codex update`, `agy update`)
 * and return before/after version telemetry + secret-redacted summary.
 */
export async function runCliUpdate(providerId, cmd, { env = process.env, timeoutMs = 120000 } = {}) {
  const pid = String(providerId || '').trim().toLowerCase();
  const spec = CLI_TOOL_SPECS[pid];
  const updatedAt = new Date().toISOString();
  if (!spec || !spec.updateArgs) {
    return {
      ok: false,
      provider: pid,
      before_version: null,
      after_version: null,
      changed: false,
      summary: spec?.updateNote || `Self-update is not supported for '${pid}'.`,
      output: '',
      updated_at: updatedAt,
    };
  }
  if (!cmd?.file) {
    return {
      ok: false,
      provider: pid,
      before_version: null,
      after_version: null,
      changed: false,
      summary: `${spec.label} binary is not installed on PATH.`,
      output: '',
      updated_at: updatedAt,
    };
  }

  const before = await readCliVersion(cmd, { env });
  const res = await spawnCapture(cmd.file, [...(cmd.prefixArgs || []), ...spec.updateArgs], {
    env,
    timeoutMs,
    maxBytes: 32 * 1024,
  });
  const after = await readCliVersion(cmd, { env });
  const combined = [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join('\n').slice(0, 2000);
  const changed = Boolean(before && after && before !== after);
  const firstMeaningful =
    combined
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !/^checking\b/i.test(l))
      .slice(-1)[0] || '';
  const summary = res.ok
    ? changed
      ? `Updated ${spec.label}: ${before} → ${after}`
      : firstMeaningful || `${spec.label} is up to date${after ? ` (${after})` : ''}`
    : res.error || firstMeaningful || `${spec.label} update exited with code ${res.code}`;

  return {
    ok: res.ok,
    provider: pid,
    before_version: before,
    after_version: after || before,
    changed,
    summary: summary.slice(0, 240),
    output: combined,
    updated_at: updatedAt,
  };
}
