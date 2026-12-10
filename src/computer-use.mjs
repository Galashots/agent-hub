/**
 * Opt-In, Approval-Gated Computer Use Engine for Agent Hub (v3.8.0).
 *
 * Security model:
 * - Strictly OFF by default (`enabled: false`, persisted in SQLite `hub_meta` under `computer_use_v1`).
 * - Global kill-switch (`setEnabled(false)`) immediately persists disabled state, auto-denies ALL pending
 *   approvals with reason `'Computer Use disabled via global kill-switch'`, wakes parked MCP calls cleanly,
 *   and records a `'kill_switch'` entry in the SHA-256 hash-chained audit log.
 * - Strict input validation on coordinates (`0..7680`, `0..4320`), button allowlist, text length (`<= 500`,
 *   no null bytes), and key allowlist.
 * - Every mutating action (`click`, `type`) ALWAYS parks behind a mandatory human owner approval gate
 *   with `AbortSignal` + fail-closed timeout (`approvalTimeoutMs`, never auto-approves).
 * - Read-only actions (`screenshot`, `windows`) run directly when `enabled && !requireApprovalForRead`,
 *   or park behind human approval when `requireApprovalForRead === true`.
 * - Secret values in `type` text/reasons are redacted via `redactSecrets()` before entering approvals,
 *   events, or the SHA-256 hash-chained audit log, and `type` never echoes plaintext back to callers.
 * - Zero npm dependencies: Node >= 22.13 built-ins only; `shell: false`, `windowsHide: true`.
 */
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { nowIso, timingSafeTokenEqual } from './config.mjs';
import { statusError } from './db.mjs';
import { redactSecrets } from './runners/schema.mjs';

export const COMPUTER_META_KEY = 'computer_use_v1';
export const COMPUTER_AUDIT_META_KEY = 'computer_use_audit_v1';
export const COMPUTER_AUDIT_GENESIS_HASH = '0'.repeat(64);

export const MAX_SCREEN_X = 7680;
export const MAX_SCREEN_Y = 4320;
export const MAX_TYPE_TEXT_LEN = 500;
export const MAX_REASON_LEN = 300;
export const MAX_AUDIT_ENTRIES = 500;
export const DEFAULT_APPROVAL_TIMEOUT_MS = 120_000;
const NATIVE_CMD_TIMEOUT_MS = 8000;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

export const ALLOWED_CLICK_BUTTONS = Object.freeze(['left', 'right', 'double']);

export const ALLOWED_KEYS = Object.freeze([
  'Enter',
  'Tab',
  'Escape',
  'Backspace',
  'Space',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Ctrl+C',
  'Ctrl+V',
  'Ctrl+A',
  'Cmd+C',
  'Cmd+V',
  'Cmd+A',
]);

const ALLOWED_CLICK_BUTTON_SET = new Set(ALLOWED_CLICK_BUTTONS);
const ALLOWED_KEY_SET = new Set(ALLOWED_KEYS);

const KILL_SWITCH_DENY_REASON = 'Computer Use disabled via global kill-switch';
const DISABLED_ERROR_MSG = 'Computer Use is disabled (opt-in required in Settings -> Safety)';

// ---------------------------------------------------------------------------
// Strict Input Validators
// ---------------------------------------------------------------------------

function normalizeReason(raw) {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') {
    throw statusError(400, 'reason must be a string');
  }
  if (raw.includes('\0')) {
    throw statusError(400, 'reason must not contain null bytes');
  }
  return raw.trim().slice(0, MAX_REASON_LEN);
}

export function validateClickArgs(args = {}) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    throw statusError(400, 'Click arguments must be an object');
  }
  const { x, y } = args;
  if (typeof x !== 'number' || !Number.isInteger(x) || x < 0 || x > MAX_SCREEN_X) {
    throw statusError(400, `x must be an integer between 0 and ${MAX_SCREEN_X}`);
  }
  if (typeof y !== 'number' || !Number.isInteger(y) || y < 0 || y > MAX_SCREEN_Y) {
    throw statusError(400, `y must be an integer between 0 and ${MAX_SCREEN_Y}`);
  }
  const button = args.button === undefined || args.button === null || args.button === ''
    ? 'left'
    : String(args.button).trim().toLowerCase();
  if (!ALLOWED_CLICK_BUTTON_SET.has(button)) {
    throw statusError(400, `button must be one of: ${ALLOWED_CLICK_BUTTONS.join(', ')}`);
  }
  const reason = normalizeReason(args.reason);
  return { x, y, button, reason };
}

export function validateTypeArgs(args = {}) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    throw statusError(400, 'Type arguments must be an object');
  }
  let text = '';
  if (args.text !== undefined && args.text !== null) {
    if (typeof args.text !== 'string') {
      throw statusError(400, 'text must be a string');
    }
    if (args.text.includes('\0')) {
      throw statusError(400, 'text must not contain null bytes');
    }
    if (args.text.length > MAX_TYPE_TEXT_LEN) {
      throw statusError(400, `text exceeds maximum length of ${MAX_TYPE_TEXT_LEN} characters`);
    }
    text = args.text;
  }

  let key = '';
  if (args.key !== undefined && args.key !== null && args.key !== '') {
    if (typeof args.key !== 'string') {
      throw statusError(400, 'key must be a string');
    }
    if (!ALLOWED_KEY_SET.has(args.key)) {
      throw statusError(400, `key must be one of: ${ALLOWED_KEYS.join(', ')}`);
    }
    key = args.key;
  }

  if (!text && !key) {
    throw statusError(400, 'Either text or key is required');
  }

  const reason = normalizeReason(args.reason);
  return { text, key, reason };
}

// ---------------------------------------------------------------------------
// SHA-256 Hash-Chained Audit Log Helpers
// ---------------------------------------------------------------------------

function canonicalAuditPayload(rec) {
  return {
    index: rec.index,
    timestamp: String(rec.timestamp ?? ''),
    event: String(rec.event ?? ''),
    agent: String(rec.agent ?? ''),
    action: String(rec.action ?? ''),
    approval_id: rec.approval_id ?? null,
    params_redacted: rec.params_redacted ?? null,
    decided_by: rec.decided_by ?? null,
    note: String(rec.note ?? ''),
    error: String(rec.error ?? ''),
  };
}

function hashAuditRecord(prevHash, canonical) {
  return crypto
    .createHash('sha256')
    .update(`${prevHash}\n${JSON.stringify(canonical)}`)
    .digest('hex');
}

/**
 * Verify a Computer Use SHA-256 audit chain starting from genesis (`'0'.repeat(64)`).
 * Fails immediately on any single-byte modification, reordering, truncation, or bad hash.
 */
export function verifyComputerAuditChain(entries) {
  if (!Array.isArray(entries)) {
    return { ok: false, count: 0, root_hash: null, error: 'Audit entries must be an array' };
  }
  let prevHash = COMPUTER_AUDIT_GENESIS_HASH;
  for (let i = 0; i < entries.length; i++) {
    const rec = entries[i];
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) {
      return { ok: false, count: i, root_hash: null, error: `Invalid audit record at index ${i}` };
    }
    if (typeof rec.prev_hash !== 'string' || rec.prev_hash !== prevHash) {
      return {
        ok: false,
        count: i,
        root_hash: null,
        error: `Hash chain broken (prev_hash mismatch) at index ${i}`,
      };
    }
    if (typeof rec.entry_hash !== 'string' || !SHA256_HEX_RE.test(rec.entry_hash)) {
      return {
        ok: false,
        count: i,
        root_hash: null,
        error: `Invalid entry_hash at index ${i}`,
      };
    }
    const canonical = canonicalAuditPayload(rec);
    const expectedHash = hashAuditRecord(prevHash, canonical);
    if (!timingSafeTokenEqual(rec.entry_hash, expectedHash)) {
      return {
        ok: false,
        count: i,
        root_hash: null,
        error: `Tamper detected (entry_hash mismatch) at index ${i}`,
      };
    }
    prevHash = expectedHash;
  }
  return { ok: true, count: entries.length, root_hash: prevHash };
}

// ---------------------------------------------------------------------------
// Safe hub_meta Persistence Helpers (compatible with HubDB or in-memory mock)
// ---------------------------------------------------------------------------

function readHubMeta(db, key) {
  if (!db) return null;
  try {
    if (typeof db.getMeta === 'function') {
      const val = db.getMeta(key);
      return val === undefined ? null : val;
    }
    const rawDb = db.db && typeof db.db.prepare === 'function' ? db.db : typeof db.prepare === 'function' ? db : null;
    if (!rawDb) return null;
    const row = rawDb.prepare('SELECT value FROM hub_meta WHERE key = ?').get(key);
    return row?.value ?? null;
  } catch {
    return null;
  }
}

function writeHubMeta(db, key, value) {
  if (!db) return false;
  const serialized = typeof value === 'string' ? value : JSON.stringify(value);
  try {
    if (typeof db.setMeta === 'function') {
      db.setMeta(key, serialized);
      return true;
    }
    const rawDb = db.db && typeof db.db.prepare === 'function' ? db.db : typeof db.prepare === 'function' ? db : null;
    if (!rawDb) return false;
    rawDb
      .prepare('INSERT INTO hub_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, serialized);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Safe Native OS Driver (execFile with shell: false, windowsHide: true)
// ---------------------------------------------------------------------------

function runExecFile(file, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        shell: false,
        windowsHide: true,
        timeout: options.timeout ?? NATIVE_CMD_TIMEOUT_MS,
        maxBuffer: options.maxBuffer ?? 16 * 1024 * 1024,
        env: options.env ?? process.env,
      },
      (err, stdout, stderr) => {
        if (err) {
          err.stdout = stdout;
          err.stderr = stderr;
          return reject(err);
        }
        resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
      },
    );
  });
}

const WIN_SENDKEYS_MAP = Object.freeze({
  Enter: '{ENTER}',
  Tab: '{TAB}',
  Escape: '{ESC}',
  Backspace: '{BACKSPACE}',
  Space: ' ',
  ArrowUp: '{UP}',
  ArrowDown: '{DOWN}',
  ArrowLeft: '{LEFT}',
  ArrowRight: '{RIGHT}',
  'Ctrl+C': '^c',
  'Ctrl+V': '^v',
  'Ctrl+A': '^a',
  'Cmd+C': '^c',
  'Cmd+V': '^v',
  'Cmd+A': '^a',
});

const MAC_KEYCODE_MAP = Object.freeze({
  Enter: { code: 36, mods: [] },
  Tab: { code: 48, mods: [] },
  Escape: { code: 53, mods: [] },
  Backspace: { code: 51, mods: [] },
  Space: { code: 49, mods: [] },
  ArrowUp: { code: 126, mods: [] },
  ArrowDown: { code: 125, mods: [] },
  ArrowLeft: { code: 123, mods: [] },
  ArrowRight: { code: 124, mods: [] },
  'Ctrl+C': { stroke: 'c', mods: ['control down'] },
  'Ctrl+V': { stroke: 'v', mods: ['control down'] },
  'Ctrl+A': { stroke: 'a', mods: ['control down'] },
  'Cmd+C': { stroke: 'c', mods: ['command down'] },
  'Cmd+V': { stroke: 'v', mods: ['command down'] },
  'Cmd+A': { stroke: 'a', mods: ['command down'] },
});

const XDOTOOL_KEY_MAP = Object.freeze({
  Enter: 'Return',
  Tab: 'Tab',
  Escape: 'Escape',
  Backspace: 'BackSpace',
  Space: 'space',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  'Ctrl+C': 'ctrl+c',
  'Ctrl+V': 'ctrl+v',
  'Ctrl+A': 'ctrl+a',
  'Cmd+C': 'super+c',
  'Cmd+V': 'super+v',
  'Cmd+A': 'super+a',
});

export function createNativeComputerDriver({ platform = process.platform, execFileImpl = null } = {}) {
  const execFn = execFileImpl
    ? (file, args, opts) =>
        new Promise((resolve, reject) => {
          execFileImpl(
            file,
            args,
            {
              shell: false,
              windowsHide: true,
              timeout: opts?.timeout ?? NATIVE_CMD_TIMEOUT_MS,
              maxBuffer: opts?.maxBuffer ?? 16 * 1024 * 1024,
              env: opts?.env ?? process.env,
            },
            (err, stdout, stderr) => {
              if (err) return reject(err);
              resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
            },
          );
        })
    : runExecFile;

  const psFn = (script, opts = {}) => {
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    return execFn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], opts);
  };

  return {
    async screenshot() {
      if (platform === 'win32') {
        const ps = [
          'Add-Type -AssemblyName System.Windows.Forms',
          'Add-Type -AssemblyName System.Drawing',
          '$b = [System.Windows.Forms.SystemInformation]::VirtualScreen',
          '$bmp = New-Object System.Drawing.Bitmap($b.Width, $b.Height)',
          '$g = [System.Drawing.Graphics]::FromImage($bmp)',
          '$g.CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size)',
          '$ms = New-Object System.IO.MemoryStream',
          '$bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)',
          '$g.Dispose(); $bmp.Dispose()',
          '$b64 = [Convert]::ToBase64String($ms.ToArray())',
          '$ms.Dispose()',
          'Write-Output "$($b.Width)x$($b.Height):$b64"',
        ].join('\n');
        try {
          const { stdout } = await psFn(ps);
          const trimmed = stdout.trim();
          const sepIdx = trimmed.indexOf(':');
          if (sepIdx <= 0) throw statusError(503, 'Windows desktop screenshot returned empty output');
          const dims = trimmed.slice(0, sepIdx).split('x');
          const base64 = trimmed.slice(sepIdx + 1).replace(/\s+/g, '');
          const buf = Buffer.from(base64, 'base64');
          return {
            base64,
            mimeType: 'image/png',
            bytes: buf.length,
            width: Number(dims[0]) || null,
            height: Number(dims[1]) || null,
          };
        } catch (err) {
          if (err?.status) throw err;
          throw statusError(503, `Windows desktop screenshot failed: ${err?.message || 'PowerShell unavailable'}`);
        }
      }

      if (platform === 'darwin') {
        const tmpFile = path.join(os.tmpdir(), `ahub-cu-${crypto.randomBytes(8).toString('hex')}.png`);
        try {
          await execFn('screencapture', ['-x', '-t', 'png', tmpFile]);
          const buf = fs.readFileSync(tmpFile);
          return { base64: buf.toString('base64'), mimeType: 'image/png', bytes: buf.length, width: null, height: null };
        } catch (err) {
          if (err?.code === 'ENOENT') {
            throw statusError(501, 'macOS screenshot requires the built-in screencapture utility');
          }
          throw statusError(503, `macOS screenshot failed: ${err?.message || 'unknown error'}`);
        } finally {
          try {
            if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
          } catch {
            /* ignore cleanup */
          }
        }
      }

      if (platform === 'linux') {
        const tmpFile = path.join(os.tmpdir(), `ahub-cu-${crypto.randomBytes(8).toString('hex')}.png`);
        const tools = [
          { bin: 'scrot', args: [tmpFile] },
          { bin: 'gnome-screenshot', args: ['-f', tmpFile] },
        ];
        let lastErr = null;
        try {
          for (const t of tools) {
            try {
              await execFn(t.bin, t.args);
              const buf = fs.readFileSync(tmpFile);
              return { base64: buf.toString('base64'), mimeType: 'image/png', bytes: buf.length, width: null, height: null };
            } catch (err) {
              lastErr = err;
              if (err?.code === 'ENOENT') continue;
              break;
            }
          }
          if (lastErr?.code === 'ENOENT') {
            throw statusError(501, 'Linux desktop screenshot requires scrot or gnome-screenshot to be installed');
          }
          throw statusError(503, `Linux screenshot failed: ${lastErr?.message || 'display unavailable'}`);
        } finally {
          try {
            if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
          } catch {
            /* ignore cleanup */
          }
        }
      }

      throw statusError(501, `Native desktop screenshot is not supported on platform '${platform}'`);
    },

    async windows() {
      if (platform === 'win32') {
        const ps = [
          'Add-Type @"',
          'using System;',
          'using System.Runtime.InteropServices;',
          'public struct AhubRect { public int Left; public int Top; public int Right; public int Bottom; }',
          'public class AhubWin32 {',
          '  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out AhubRect rect);',
          '}',
          '"@',
          '$list = @()',
          'Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } | ForEach-Object {',
          '  $r = New-Object AhubRect',
          '  $ok = [AhubWin32]::GetWindowRect($_.MainWindowHandle, [ref]$r)',
          '  $bounds = if ($ok) { @{ x = $r.Left; y = $r.Top; width = [Math]::Max(0, $r.Right - $r.Left); height = [Math]::Max(0, $r.Bottom - $r.Top) } } else { $null }',
          '  $list += [PSCustomObject]@{ title = $_.MainWindowTitle; app = $_.ProcessName; bounds = $bounds }',
          '}',
          'ConvertTo-Json -InputObject $list -Depth 4 -Compress',
        ].join('\n');
        try {
          const { stdout } = await psFn(ps);
          const raw = stdout.trim();
          if (!raw) return { windows: [] };
          const parsed = JSON.parse(raw);
          const arr = Array.isArray(parsed) ? parsed : [parsed];
          return { windows: arr };
        } catch (err) {
          throw statusError(503, `Windows desktop window listing failed: ${err?.message || 'PowerShell unavailable'}`);
        }
      }

      if (platform === 'darwin') {
        const script = [
          'tell application "System Events"',
          '  set outLines to {}',
          '  repeat with p in (application processes whose visible is true)',
          '    set appName to name of p',
          '    repeat with w in (windows of p)',
          '      set wTitle to ""',
          '      try',
          '        set wTitle to name of w',
          '      end try',
          '      set end of outLines to appName & tab & wTitle',
          '    end repeat',
          '  end repeat',
          '  set AppleScript\'s text item delimiters to linefeed',
          '  return outLines as text',
          'end tell',
        ].join('\n');
        try {
          const { stdout } = await execFn('osascript', ['-e', script]);
          const windows = stdout
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean)
            .map((line) => {
              const [app = '', title = ''] = line.split('\t');
              return { title, app, bounds: null };
            });
          return { windows };
        } catch (err) {
          if (err?.code === 'ENOENT') throw statusError(501, 'macOS window listing requires osascript');
          throw statusError(503, `macOS window listing failed (check Accessibility permissions): ${err?.message || 'unknown error'}`);
        }
      }

      if (platform === 'linux') {
        try {
          const { stdout } = await execFn('wmctrl', ['-lG', '-x']);
          const windows = stdout
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean)
            .map((line) => {
              const parts = line.split(/\s+/);
              const x = Number(parts[2]) || 0;
              const y = Number(parts[3]) || 0;
              const width = Number(parts[4]) || 0;
              const height = Number(parts[5]) || 0;
              const app = parts[6] || '';
              const title = parts.slice(8).join(' ');
              return { title, app, bounds: { x, y, width, height } };
            });
          return { windows };
        } catch (err) {
          if (err?.code === 'ENOENT') {
            throw statusError(501, 'Linux window listing requires wmctrl to be installed');
          }
          throw statusError(503, `Linux window listing failed: ${err?.message || 'display unavailable'}`);
        }
      }

      throw statusError(501, `Native desktop window listing is not supported on platform '${platform}'`);
    },

    async click({ x, y, button = 'left' }) {
      const valid = validateClickArgs({ x, y, button });
      const ix = Math.trunc(valid.x);
      const iy = Math.trunc(valid.y);

      if (platform === 'win32') {
        const downFlag = valid.button === 'right' ? '0x0008' : '0x0002';
        const upFlag = valid.button === 'right' ? '0x0010' : '0x0004';
        const clickRepeat = valid.button === 'double' ? 2 : 1;
        const ps = [
          'Add-Type @"',
          'using System;',
          'using System.Runtime.InteropServices;',
          'public class AhubMouse {',
          '  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);',
          '  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);',
          '}',
          '"@',
          `[AhubMouse]::SetCursorPos(${ix}, ${iy}) | Out-Null`,
          `for ($i = 0; $i -lt ${clickRepeat}; $i++) {`,
          `  [AhubMouse]::mouse_event(${downFlag}, 0, 0, 0, [UIntPtr]::Zero)`,
          `  [AhubMouse]::mouse_event(${upFlag}, 0, 0, 0, [UIntPtr]::Zero)`,
          '  Start-Sleep -Milliseconds 30',
          '}',
        ].join('\n');
        try {
          await psFn(ps);
          return { x: ix, y: iy, button: valid.button };
        } catch (err) {
          throw statusError(503, `Windows desktop click failed: ${err?.message || 'PowerShell unavailable'}`);
        }
      }

      if (platform === 'darwin') {
        const op = valid.button === 'right' ? `rc:${ix},${iy}` : valid.button === 'double' ? `dc:${ix},${iy}` : `c:${ix},${iy}`;
        try {
          await execFn('cliclick', [op]);
          return { x: ix, y: iy, button: valid.button };
        } catch (err) {
          if (err?.code === 'ENOENT') {
            throw statusError(501, 'macOS click requires cliclick (install via: brew install cliclick)');
          }
          throw statusError(503, `macOS click failed: ${err?.message || 'unknown error'}`);
        }
      }

      if (platform === 'linux') {
        const btnNum = valid.button === 'right' ? '3' : '1';
        const args =
          valid.button === 'double'
            ? ['mousemove', '--sync', String(ix), String(iy), 'click', '--repeat', '2', '1']
            : ['mousemove', '--sync', String(ix), String(iy), 'click', btnNum];
        try {
          await execFn('xdotool', args);
          return { x: ix, y: iy, button: valid.button };
        } catch (err) {
          if (err?.code === 'ENOENT') {
            throw statusError(501, 'Linux click requires xdotool to be installed');
          }
          throw statusError(503, `Linux click failed: ${err?.message || 'display unavailable'}`);
        }
      }

      throw statusError(501, `Native desktop click is not supported on platform '${platform}'`);
    },

    async type({ text = '', key = '' }) {
      const valid = validateTypeArgs({ text, key });

      if (platform === 'win32') {
        // Pass text via base64 so raw characters are NEVER interpolated into PowerShell syntax.
        const textB64 = valid.text ? Buffer.from(valid.text, 'utf8').toString('base64') : '';
        const sendKeyToken = valid.key ? WIN_SENDKEYS_MAP[valid.key] : '';
        const lines = ['Add-Type -AssemblyName System.Windows.Forms'];
        if (textB64) {
          lines.push(`$raw = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${textB64}'))`);
          lines.push('$escaped = [Regex]::Replace($raw, "[+^%~(){}\\[\\]]", "{$0}")');
          lines.push('[System.Windows.Forms.SendKeys]::SendWait($escaped)');
        }
        if (sendKeyToken) {
          lines.push(`[System.Windows.Forms.SendKeys]::SendWait('${sendKeyToken}')`);
        }
        try {
          await psFn(lines.join('\n'));
          return { typed_length: valid.text.length, key: valid.key || null };
        } catch (err) {
          throw statusError(503, `Windows desktop type failed: ${err?.message || 'PowerShell unavailable'}`);
        }
      }

      if (platform === 'darwin') {
        try {
          if (valid.text) {
            const script = 'on run argv\ntell application "System Events" to keystroke (item 1 of argv)\nend run';
            await execFn('osascript', ['-e', script, '--', valid.text]);
          }
          if (valid.key) {
            const spec = MAC_KEYCODE_MAP[valid.key];
            if (spec) {
              const modClause = spec.mods.length ? ` using {${spec.mods.join(', ')}}` : '';
              const stmt =
                spec.code !== undefined
                  ? `tell application "System Events" to key code ${spec.code}${modClause}`
                  : `tell application "System Events" to keystroke "${spec.stroke}"${modClause}`;
              await execFn('osascript', ['-e', stmt]);
            }
          }
          return { typed_length: valid.text.length, key: valid.key || null };
        } catch (err) {
          if (err?.code === 'ENOENT') throw statusError(501, 'macOS type requires osascript');
          throw statusError(503, `macOS type failed: ${err?.message || 'unknown error'}`);
        }
      }

      if (platform === 'linux') {
        try {
          if (valid.text) {
            await execFn('xdotool', ['type', '--clearmodifiers', '--delay', '12', '--', valid.text]);
          }
          if (valid.key) {
            const mapped = XDOTOOL_KEY_MAP[valid.key];
            if (mapped) {
              await execFn('xdotool', ['key', '--clearmodifiers', mapped]);
            }
          }
          return { typed_length: valid.text.length, key: valid.key || null };
        } catch (err) {
          if (err?.code === 'ENOENT') throw statusError(501, 'Linux type requires xdotool to be installed');
          throw statusError(503, `Linux type failed: ${err?.message || 'display unavailable'}`);
        }
      }

      throw statusError(501, `Native desktop type is not supported on platform '${platform}'`);
    },
  };
}

// ---------------------------------------------------------------------------
// Computer Use Manager Factory
// ---------------------------------------------------------------------------

function clonePlain(obj) {
  if (obj === null || obj === undefined || typeof obj !== 'object') return obj;
  try {
    return structuredClone(obj);
  } catch {
    return JSON.parse(JSON.stringify(obj));
  }
}

export function createComputerUseManager({
  db = null,
  onApprovalChanged = null,
  onAuditEntry = null,
  driver = null,
  approvalTimeoutMs = DEFAULT_APPROVAL_TIMEOUT_MS,
} = {}) {
  const timeoutMs =
    Number.isFinite(Number(approvalTimeoutMs)) && Number(approvalTimeoutMs) >= 50
      ? Math.min(Math.round(Number(approvalTimeoutMs)), 600_000)
      : DEFAULT_APPROVAL_TIMEOUT_MS;

  const activeDriver = driver || createNativeComputerDriver();

  // Load persisted enabled / requireApprovalForRead state (STRICTLY OFF by default)
  let state = {
    enabled: false,
    requireApprovalForRead: false,
    updated_at: null,
  };
  const savedConfigRaw = readHubMeta(db, COMPUTER_META_KEY);
  if (savedConfigRaw) {
    try {
      const parsed = typeof savedConfigRaw === 'string' ? JSON.parse(savedConfigRaw) : savedConfigRaw;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        state = {
          enabled: parsed.enabled === true,
          requireApprovalForRead: parsed.requireApprovalForRead === true,
          updated_at: typeof parsed.updated_at === 'string' ? parsed.updated_at : null,
        };
      }
    } catch {
      /* corrupt meta falls back safely to OFF */
    }
  }

  // Load persisted audit log if intact, otherwise initialize cleanly from genesis
  const auditLog = [];
  let lastAuditHash = COMPUTER_AUDIT_GENESIS_HASH;
  let nextAuditIndex = 0;

  const savedAuditRaw = readHubMeta(db, COMPUTER_AUDIT_META_KEY);
  if (savedAuditRaw) {
    try {
      const parsed = typeof savedAuditRaw === 'string' ? JSON.parse(savedAuditRaw) : savedAuditRaw;
      if (Array.isArray(parsed) && parsed.length > 0) {
        const check = verifyComputerAuditChain(parsed);
        if (check.ok) {
          for (const rec of parsed.slice(-MAX_AUDIT_ENTRIES)) {
            auditLog.push(clonePlain(rec));
          }
          lastAuditHash = check.root_hash;
          nextAuditIndex = Number(auditLog[auditLog.length - 1].index) + 1;
        }
      }
    } catch {
      /* ignore malformed audit snapshot */
    }
  }

  // Pending approvals: id -> { record, publicMeta, executeFn, resolve, reject, timer, signal, onAbort }
  const pendingApprovals = new Map();
  // Recently resolved approvals ring map (for accurate 409 already-decided responses)
  const resolvedApprovals = new Map();
  const MAX_RESOLVED_HISTORY = 200;

  function persistState() {
    writeHubMeta(db, COMPUTER_META_KEY, state);
  }

  function persistAudit() {
    writeHubMeta(db, COMPUTER_AUDIT_META_KEY, auditLog);
  }

  function recordResolved(rec) {
    resolvedApprovals.set(rec.id, clonePlain(rec));
    if (resolvedApprovals.size > MAX_RESOLVED_HISTORY) {
      const oldest = resolvedApprovals.keys().next().value;
      if (oldest !== undefined) resolvedApprovals.delete(oldest);
    }
  }

  function appendAudit({
    event,
    agent = 'system',
    action = '',
    approvalId = null,
    paramsRedacted = null,
    decidedBy = null,
    note = '',
    error = '',
  }) {
    const canonical = canonicalAuditPayload({
      index: nextAuditIndex++,
      timestamp: nowIso(),
      event: String(event || 'event'),
      agent: String(agent || 'system').slice(0, 64),
      action: String(action || '').slice(0, 64),
      approval_id: approvalId ? String(approvalId) : null,
      params_redacted: paramsRedacted ? clonePlain(paramsRedacted) : null,
      decided_by: decidedBy ? String(decidedBy).slice(0, 64) : null,
      note: redactSecrets(String(note || '')).slice(0, 500),
      error: redactSecrets(String(error || '')).slice(0, 500),
    });
    const entryHash = hashAuditRecord(lastAuditHash, canonical);
    const entry = {
      ...canonical,
      prev_hash: lastAuditHash,
      entry_hash: entryHash,
    };
    lastAuditHash = entryHash;
    auditLog.push(entry);
    if (auditLog.length > MAX_AUDIT_ENTRIES) {
      auditLog.splice(0, auditLog.length - MAX_AUDIT_ENTRIES);
    }
    persistAudit();
    if (typeof onAuditEntry === 'function') {
      try {
        onAuditEntry(clonePlain(entry));
      } catch {
        /* never fail on observer callback */
      }
    }
    return entry;
  }

  function notifyApprovalChanged() {
    if (typeof onApprovalChanged === 'function') {
      try {
        onApprovalChanged();
      } catch {
        /* never fail on observer callback */
      }
    }
  }

  function status() {
    return {
      ok: true,
      enabled: state.enabled,
      requireApprovalForRead: state.requireApprovalForRead,
      pendingCount: pendingApprovals.size,
      auditCount: auditLog.length,
      auditRootHash: lastAuditHash,
      platform: process.platform,
      updated_at: state.updated_at,
    };
  }

  function listPendingApprovals() {
    return [...pendingApprovals.values()].map((p) => clonePlain(p.record));
  }

  function getAuditLog() {
    return auditLog.map((e) => clonePlain(e));
  }

  function assertEnabled({ agent = 'system', action = '', paramsRedacted = null }) {
    if (!state.enabled) {
      appendAudit({
        event: 'blocked_disabled',
        agent,
        action,
        paramsRedacted,
        note: 'Blocked while Computer Use is disabled',
      });
      throw statusError(403, DISABLED_ERROR_MSG);
    }
  }

  function setEnabled(enabled, { requireApprovalForRead, actor = 'human' } = {}) {
    if (typeof enabled !== 'boolean') {
      throw statusError(400, 'enabled must be a boolean');
    }
    if (requireApprovalForRead !== undefined && typeof requireApprovalForRead !== 'boolean') {
      throw statusError(400, 'requireApprovalForRead must be a boolean');
    }

    const prevEnabled = state.enabled;
    state = {
      enabled,
      requireApprovalForRead:
        requireApprovalForRead !== undefined ? requireApprovalForRead : state.requireApprovalForRead,
      updated_at: nowIso(),
    };
    persistState();

    if (!enabled) {
      const pendingList = [...pendingApprovals.values()];
      const cancelledIds = [];
      for (const pending of pendingList) {
        pendingApprovals.delete(pending.record.id);
        clearTimeout(pending.timer);
        if (pending.signal && pending.onAbort) {
          pending.signal.removeEventListener('abort', pending.onAbort);
        }
        pending.record.status = 'denied';
        pending.record.decided_by = String(actor || 'human');
        pending.record.decided_at = nowIso();
        pending.record.note = KILL_SWITCH_DENY_REASON;
        const denyAudit = appendAudit({
          event: 'denied',
          agent: pending.record.agent,
          action: pending.record.action,
          approvalId: pending.record.id,
          paramsRedacted: pending.record.params_redacted,
          decidedBy: actor,
          note: KILL_SWITCH_DENY_REASON,
        });
        pending.record.audit_hash = denyAudit.entry_hash;
        recordResolved(pending.record);
        cancelledIds.push(pending.record.id);
        pending.resolve({
          ok: false,
          approved: false,
          status: 'denied',
          killed: true,
          action: pending.record.action,
          ...pending.publicMeta,
          approval_id: pending.record.id,
          reason: KILL_SWITCH_DENY_REASON,
          audit_hash: denyAudit.entry_hash,
        });
      }

      appendAudit({
        event: 'kill_switch',
        agent: String(actor || 'human'),
        action: 'toggle',
        paramsRedacted: {
          enabled: false,
          previously_enabled: prevEnabled,
          cancelled_approvals: cancelledIds,
        },
        decidedBy: actor,
        note: KILL_SWITCH_DENY_REASON,
      });

      if (cancelledIds.length > 0) {
        notifyApprovalChanged();
      }
    } else {
      appendAudit({
        event: 'enabled',
        agent: String(actor || 'human'),
        action: 'toggle',
        paramsRedacted: {
          enabled: true,
          requireApprovalForRead: state.requireApprovalForRead,
        },
        decidedBy: actor,
        note: 'Computer Use opted in by owner',
      });
    }

    return status();
  }

  function parkForApproval({ agent, action, summary, paramsRedacted, publicMeta = {}, signal = null, executeFn }) {
    if (signal?.aborted) {
      const abortAudit = appendAudit({
        event: 'aborted',
        agent,
        action,
        paramsRedacted,
        note: 'Request aborted before approval could be queued',
      });
      return Promise.resolve({
        ok: false,
        approved: false,
        status: 'aborted',
        aborted: true,
        action,
        ...publicMeta,
        reason: 'Request aborted before approval',
        audit_hash: abortAudit.entry_hash,
      });
    }

    const id = `cu_${crypto.randomBytes(6).toString('hex')}`;
    const createdMs = Date.now();
    const record = {
      id,
      agent: String(agent || 'mcp').slice(0, 64),
      action: String(action),
      summary: redactSecrets(String(summary || action)).slice(0, 300),
      params_redacted: clonePlain(paramsRedacted),
      status: 'pending',
      created_at: new Date(createdMs).toISOString(),
      expires_at: new Date(createdMs + timeoutMs).toISOString(),
    };

    appendAudit({
      event: 'approval_requested',
      agent: record.agent,
      action: record.action,
      approvalId: id,
      paramsRedacted: record.params_redacted,
      note: record.summary,
    });

    return new Promise((resolve, reject) => {
      const entry = {
        record,
        publicMeta,
        executeFn,
        resolve,
        reject,
        timer: null,
        signal,
        onAbort: null,
      };

      entry.timer = setTimeout(() => {
        if (!pendingApprovals.has(id)) return;
        pendingApprovals.delete(id);
        if (signal && entry.onAbort) signal.removeEventListener('abort', entry.onAbort);
        record.status = 'timed_out';
        record.decided_at = nowIso();
        record.note = 'Approval timed out (fail-closed)';
        const toAudit = appendAudit({
          event: 'timed_out',
          agent: record.agent,
          action: record.action,
          approvalId: id,
          paramsRedacted: record.params_redacted,
          note: 'Approval timed out (fail-closed)',
        });
        record.audit_hash = toAudit.entry_hash;
        recordResolved(record);
        notifyApprovalChanged();
        resolve({
          ok: false,
          approved: false,
          status: 'timed_out',
          timed_out: true,
          action: record.action,
          ...publicMeta,
          approval_id: id,
          reason: 'Approval timed out (fail-closed)',
          audit_hash: toAudit.entry_hash,
        });
      }, timeoutMs);
      entry.timer.unref?.();

      if (signal) {
        entry.onAbort = () => {
          if (!pendingApprovals.has(id)) return;
          pendingApprovals.delete(id);
          clearTimeout(entry.timer);
          record.status = 'aborted';
          record.decided_at = nowIso();
          record.note = 'Request aborted before approval';
          const abAudit = appendAudit({
            event: 'aborted',
            agent: record.agent,
            action: record.action,
            approvalId: id,
            paramsRedacted: record.params_redacted,
            note: 'Request aborted before approval',
          });
          record.audit_hash = abAudit.entry_hash;
          recordResolved(record);
          notifyApprovalChanged();
          resolve({
            ok: false,
            approved: false,
            status: 'aborted',
            aborted: true,
            action: record.action,
            ...publicMeta,
            approval_id: id,
            reason: 'Request aborted before approval',
            audit_hash: abAudit.entry_hash,
          });
        };
        signal.addEventListener('abort', entry.onAbort, { once: true });
      }

      pendingApprovals.set(id, entry);
      notifyApprovalChanged();
    });
  }

  async function decideApproval(id, { decision, decidedBy = 'human', note = '' } = {}) {
    const cleanId = String(id || '').trim();
    if (!cleanId) throw statusError(400, 'Approval id is required');
    const cleanDecision = String(decision || '').trim().toLowerCase();
    if (cleanDecision !== 'approve' && cleanDecision !== 'deny') {
      throw statusError(400, "decision must be 'approve' or 'deny'");
    }

    const pending = pendingApprovals.get(cleanId);
    if (!pending) {
      const prior = resolvedApprovals.get(cleanId);
      if (prior) {
        throw statusError(409, `Computer Use approval '${cleanId}' is already '${prior.status}'`);
      }
      throw statusError(404, `Computer Use approval '${cleanId}' not found`);
    }

    // Atomically claim the approval before any async work
    pendingApprovals.delete(cleanId);
    clearTimeout(pending.timer);
    if (pending.signal && pending.onAbort) {
      pending.signal.removeEventListener('abort', pending.onAbort);
    }

    const decider = String(decidedBy || 'human').slice(0, 64);
    const safeNote = redactSecrets(String(note || '').trim()).slice(0, 500);
    const rec = pending.record;
    rec.decided_by = decider;
    rec.decided_at = nowIso();
    rec.note = safeNote;

    if (cleanDecision === 'deny' || !state.enabled) {
      const effectiveReason = !state.enabled ? KILL_SWITCH_DENY_REASON : safeNote || 'Denied by human owner';
      rec.status = 'denied';
      rec.note = effectiveReason;
      const denyAudit = appendAudit({
        event: 'denied',
        agent: rec.agent,
        action: rec.action,
        approvalId: rec.id,
        paramsRedacted: rec.params_redacted,
        decidedBy: decider,
        note: effectiveReason,
      });
      rec.audit_hash = denyAudit.entry_hash;
      recordResolved(rec);
      notifyApprovalChanged();
      pending.resolve({
        ok: false,
        approved: false,
        status: 'denied',
        action: rec.action,
        ...pending.publicMeta,
        approval_id: rec.id,
        reason: effectiveReason,
        audit_hash: denyAudit.entry_hash,
      });
      return clonePlain(rec);
    }

    rec.status = 'approved';
    try {
      const execResult = await pending.executeFn();
      const execAudit = appendAudit({
        event: 'executed',
        agent: rec.agent,
        action: rec.action,
        approvalId: rec.id,
        paramsRedacted: rec.params_redacted,
        decidedBy: decider,
        note: safeNote || 'Approved by human owner',
      });
      rec.audit_hash = execAudit.entry_hash;
      recordResolved(rec);
      notifyApprovalChanged();
      pending.resolve({
        ok: true,
        approved: true,
        status: 'approved',
        action: rec.action,
        ...pending.publicMeta,
        ...(execResult || {}),
        approval_id: rec.id,
        audit_hash: execAudit.entry_hash,
      });
      return clonePlain(rec);
    } catch (err) {
      const errMsg = redactSecrets(String(err?.message || 'Computer Use execution failed')).slice(0, 500);
      rec.status = 'failed';
      rec.error = errMsg;
      const errAudit = appendAudit({
        event: 'error',
        agent: rec.agent,
        action: rec.action,
        approvalId: rec.id,
        paramsRedacted: rec.params_redacted,
        decidedBy: decider,
        error: errMsg,
      });
      rec.audit_hash = errAudit.entry_hash;
      recordResolved(rec);
      notifyApprovalChanged();
      const wrapped = statusError(Number.isInteger(err?.status) ? err.status : 500, errMsg);
      pending.reject(wrapped);
      throw wrapped;
    }
  }

  function normalizeScreenshotOutput(raw) {
    if (!raw || typeof raw !== 'object') {
      throw statusError(503, 'Computer Use driver returned an invalid screenshot result');
    }
    let base64 = '';
    if (typeof raw.base64 === 'string' && raw.base64.length > 0) {
      base64 = raw.base64;
    } else if (typeof raw.data === 'string' && raw.data.length > 0) {
      base64 = raw.data;
    } else if (Buffer.isBuffer(raw.buffer) && raw.buffer.length > 0) {
      base64 = raw.buffer.toString('base64');
    }
    if (!base64) {
      throw statusError(503, 'Computer Use driver returned empty screenshot data');
    }
    const mimeType = typeof raw.mimeType === 'string' && raw.mimeType ? raw.mimeType : 'image/png';
    const bytes = Number.isInteger(raw.bytes) && raw.bytes >= 0 ? raw.bytes : Buffer.from(base64, 'base64').length;
    const width = Number.isInteger(raw.width) && raw.width > 0 ? raw.width : null;
    const height = Number.isInteger(raw.height) && raw.height > 0 ? raw.height : null;
    return { base64, mimeType, bytes, width, height };
  }

  function normalizeWindowsOutput(raw) {
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.windows) ? raw.windows : [];
    const windows = list.slice(0, 200).map((w) => {
      const b = w?.bounds && typeof w.bounds === 'object'
        ? {
            x: Number(w.bounds.x) || 0,
            y: Number(w.bounds.y) || 0,
            width: Math.max(0, Number(w.bounds.width) || 0),
            height: Math.max(0, Number(w.bounds.height) || 0),
          }
        : null;
      return {
        title: redactSecrets(String(w?.title ?? '')).slice(0, 300),
        app: String(w?.app ?? '').slice(0, 120),
        bounds: b,
      };
    });
    return { count: windows.length, windows };
  }

  async function screenshot({ agent = 'mcp', signal = null } = {}) {
    assertEnabled({ agent, action: 'screenshot', paramsRedacted: {} });
    const execScreenshot = async () => normalizeScreenshotOutput(await activeDriver.screenshot());

    if (state.requireApprovalForRead) {
      return parkForApproval({
        agent,
        action: 'screenshot',
        summary: `@${agent} wants to capture a desktop screenshot`,
        paramsRedacted: {},
        signal,
        executeFn: execScreenshot,
      });
    }

    try {
      const shot = await execScreenshot();
      const entry = appendAudit({
        event: 'executed',
        agent,
        action: 'screenshot',
        paramsRedacted: { bytes: shot.bytes, mimeType: shot.mimeType },
      });
      return {
        ok: true,
        approved: true,
        action: 'screenshot',
        ...shot,
        audit_hash: entry.entry_hash,
      };
    } catch (err) {
      const errMsg = redactSecrets(String(err?.message || 'Screenshot failed')).slice(0, 500);
      appendAudit({
        event: 'error',
        agent,
        action: 'screenshot',
        paramsRedacted: {},
        error: errMsg,
      });
      throw statusError(Number.isInteger(err?.status) ? err.status : 500, errMsg);
    }
  }

  async function windows({ agent = 'mcp', signal = null } = {}) {
    assertEnabled({ agent, action: 'windows', paramsRedacted: {} });
    const execWindows = async () => normalizeWindowsOutput(await activeDriver.windows());

    if (state.requireApprovalForRead) {
      return parkForApproval({
        agent,
        action: 'windows',
        summary: `@${agent} wants to list visible desktop windows`,
        paramsRedacted: {},
        signal,
        executeFn: execWindows,
      });
    }

    try {
      const res = await execWindows();
      const entry = appendAudit({
        event: 'executed',
        agent,
        action: 'windows',
        paramsRedacted: { count: res.count },
      });
      return {
        ok: true,
        approved: true,
        action: 'windows',
        ...res,
        audit_hash: entry.entry_hash,
      };
    } catch (err) {
      const errMsg = redactSecrets(String(err?.message || 'Listing windows failed')).slice(0, 500);
      appendAudit({
        event: 'error',
        agent,
        action: 'windows',
        paramsRedacted: {},
        error: errMsg,
      });
      throw statusError(Number.isInteger(err?.status) ? err.status : 500, errMsg);
    }
  }

  async function click(args = {}, { agent = 'mcp', signal = null } = {}) {
    if (!state.enabled) {
      assertEnabled({ agent, action: 'click', paramsRedacted: {} });
    }
    const valid = validateClickArgs(args);
    const safeReason = valid.reason ? redactSecrets(valid.reason) : '';
    const paramsRedacted = {
      x: valid.x,
      y: valid.y,
      button: valid.button,
      ...(safeReason ? { reason: safeReason } : {}),
    };

    const summary = safeReason
      ? `@${agent} wants to ${valid.button}-click (${valid.x}, ${valid.y}) — ${safeReason}`
      : `@${agent} wants to ${valid.button}-click (${valid.x}, ${valid.y})`;

    return parkForApproval({
      agent,
      action: 'click',
      summary,
      paramsRedacted,
      publicMeta: { x: valid.x, y: valid.y, button: valid.button },
      signal,
      executeFn: async () => {
        await activeDriver.click({ x: valid.x, y: valid.y, button: valid.button });
        return { x: valid.x, y: valid.y, button: valid.button };
      },
    });
  }

  async function type(args = {}, { agent = 'mcp', signal = null } = {}) {
    if (!state.enabled) {
      assertEnabled({ agent, action: 'type', paramsRedacted: {} });
    }
    const valid = validateTypeArgs(args);
    const safeReason = valid.reason ? redactSecrets(valid.reason) : '';
    const redactedText = valid.text ? redactSecrets(valid.text) : '';
    const paramsRedacted = {
      ...(valid.text
        ? {
            text: redactedText,
            text_length: valid.text.length,
            redacted: redactedText !== valid.text,
          }
        : {}),
      ...(valid.key ? { key: valid.key } : {}),
      ...(safeReason ? { reason: safeReason } : {}),
    };

    const previewParts = [];
    if (valid.text) {
      const snippet = redactedText.length > 60 ? `${redactedText.slice(0, 60)}…` : redactedText;
      previewParts.push(`type "${snippet}" (${valid.text.length} chars)`);
    }
    if (valid.key) {
      previewParts.push(`press ${valid.key}`);
    }
    const actionDesc = previewParts.join(' + ');
    const summary = safeReason ? `@${agent} wants to ${actionDesc} — ${safeReason}` : `@${agent} wants to ${actionDesc}`;

    return parkForApproval({
      agent,
      action: 'type',
      summary,
      paramsRedacted,
      // Never echo raw text back in public metadata or MCP return value
      publicMeta: { typed_length: valid.text.length, key: valid.key || null },
      signal,
      executeFn: async () => {
        await activeDriver.type({ text: valid.text, key: valid.key });
        return { typed_length: valid.text.length, key: valid.key || null };
      },
    });
  }

  function close() {
    for (const pending of [...pendingApprovals.values()]) {
      pendingApprovals.delete(pending.record.id);
      clearTimeout(pending.timer);
      if (pending.signal && pending.onAbort) {
        pending.signal.removeEventListener('abort', pending.onAbort);
      }
      pending.record.status = 'closed';
      pending.record.decided_at = nowIso();
      pending.resolve({
        ok: false,
        approved: false,
        status: 'closed',
        closed: true,
        action: pending.record.action,
        ...pending.publicMeta,
        approval_id: pending.record.id,
        reason: 'Hub server closing',
        audit_hash: lastAuditHash,
      });
    }
  }

  return {
    status,
    setEnabled,
    listPendingApprovals,
    decideApproval,
    getAuditLog,
    screenshot,
    windows,
    click,
    type,
    close,
  };
}
