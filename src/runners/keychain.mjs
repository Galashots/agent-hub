// Bring-your-own API keys in the operating system's own secret store, with zero npm dependencies:
//   Windows : Credential Manager (generic credential "agent-hub:<name>") through Windows PowerShell and
//             the CredWrite/CredRead/CredDelete Win32 calls. The secret travels on stdin, never argv.
//   macOS   : Keychain via `security` (account "agent-hub", service "agent-hub:<name>").
//   Linux   : Secret Service via `secret-tool` (attributes service=agent-hub key=<name>); secret on stdin.
// Agent Hub keeps only the NAME of a key in its database (runner_keys); values are read when an agent
// starts, cached in memory for the process, and never written to the DB, logs, messages or responses.
import { spawn, spawnSync } from 'node:child_process';
import { killTree } from './env.mjs';

export const KEY_NAME_RE = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
const TARGET = (name) => `agent-hub:${name}`;

const WIN_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class AhCred {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct CREDENTIAL {
    public int Flags; public int Type; public string TargetName; public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public int CredentialBlobSize; public IntPtr CredentialBlob; public int Persist;
    public int AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName;
  }
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CredWriteW(ref CREDENTIAL c, int flags);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CredReadW(string target, int type, int flags, out IntPtr cred);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CredDeleteW(string target, int type, int flags);
  [DllImport("advapi32.dll")] static extern void CredFree(IntPtr p);
  public static void Write(string target, string secret) {
    byte[] b = Encoding.Unicode.GetBytes(secret);
    CREDENTIAL c = new CREDENTIAL();
    c.Type = 1; c.TargetName = target; c.UserName = "agent-hub"; c.Persist = 2;
    c.CredentialBlobSize = b.Length; c.CredentialBlob = Marshal.AllocHGlobal(b.Length);
    Marshal.Copy(b, 0, c.CredentialBlob, b.Length);
    try { if (!CredWriteW(ref c, 0)) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error()); }
    finally { Marshal.FreeHGlobal(c.CredentialBlob); }
  }
  public static string Read(string target) {
    IntPtr p;
    if (!CredReadW(target, 1, 0, out p)) return null;
    try {
      CREDENTIAL c = (CREDENTIAL)Marshal.PtrToStructure(p, typeof(CREDENTIAL));
      byte[] b = new byte[c.CredentialBlobSize];
      Marshal.Copy(c.CredentialBlob, b, 0, b.Length);
      return Encoding.Unicode.GetString(b);
    } finally { CredFree(p); }
  }
  public static bool Delete(string target) { return CredDeleteW(target, 1, 0); }
}
'@
$op = $env:AH_OP; $target = $env:AH_TARGET
if ($op -eq 'set') { $secret = [Console]::In.ReadToEnd(); [AhCred]::Write($target, $secret); 'ok' }
elseif ($op -eq 'get') { $s = [AhCred]::Read($target); if ($null -eq $s) { exit 3 } else { [Console]::Out.Write($s) } }
elseif ($op -eq 'del') { if ([AhCred]::Delete($target)) { 'ok' } else { exit 3 } }
`;

const WIN_SCRIPT_B64 = Buffer.from(WIN_SCRIPT, 'utf16le').toString('base64');

function run(cmd, args, { input = '', env = {} } = {}) {
  const r = spawnSync(cmd, args, { input, env: { ...process.env, ...env }, encoding: 'utf8', timeout: 30000, windowsHide: true });
  if (r.error) throw new Error(`${cmd}: ${r.error.message}`);
  return r;
}

function runAsync(cmd, args, { input = '', env = {}, timeoutMs = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let child;
    try {
      child = spawn(cmd, args, {
        env: { ...process.env, ...env },
        windowsHide: true,
        detached: process.platform !== 'win32',
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      return reject(new Error(`${cmd}: ${err.message}`));
    }
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      killTree(child);
      reject(new Error(`${cmd}: timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);
    timer.unref?.();
    child.stdout?.on('data', (d) => (stdout += d.toString('utf8')));
    child.stderr?.on('data', (d) => (stderr += d.toString('utf8')));
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`${cmd}: ${err.message}`));
    });
    child.on('close', (status) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
    child.stdin?.on('error', () => {});
    if (input) child.stdin?.end(String(input), 'utf8');
    else child.stdin?.end();
  });
}

function windows(op, name, secret = '') {
  const r = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', WIN_SCRIPT_B64], {
    input: secret,
    env: { AH_OP: op, AH_TARGET: TARGET(name) },
  });
  if (r.status === 3) return null;
  if (r.status !== 0) throw new Error(`Credential Manager: ${String(r.stderr || '').split(/\r?\n/).find((l) => l.trim()) || `exit ${r.status}`}`);
  return op === 'get' ? r.stdout : true;
}

async function windowsAsync(op, name, secret = '') {
  const r = await runAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', WIN_SCRIPT_B64], {
    input: secret,
    env: { AH_OP: op, AH_TARGET: TARGET(name) },
  });
  if (r.status === 3) return null;
  if (r.status !== 0) throw new Error(`Credential Manager: ${String(r.stderr || '').split(/\r?\n/).find((l) => l.trim()) || `exit ${r.status}`}`);
  return op === 'get' ? r.stdout : true;
}

function mac(op, name, secret = '') {
  if (op === 'set') {
    // `security` takes the password as an argument (no stdin form); it is visible to local process lists briefly.
    const r = run('security', ['add-generic-password', '-U', '-a', 'agent-hub', '-s', TARGET(name), '-w', secret]);
    if (r.status !== 0) throw new Error(`Keychain: ${String(r.stderr).trim() || `exit ${r.status}`}`);
    return true;
  }
  if (op === 'get') {
    const r = run('security', ['find-generic-password', '-a', 'agent-hub', '-s', TARGET(name), '-w']);
    return r.status === 0 ? r.stdout.replace(/\n$/, '') : null;
  }
  const r = run('security', ['delete-generic-password', '-a', 'agent-hub', '-s', TARGET(name)]);
  return r.status === 0 ? true : null;
}

async function macAsync(op, name, secret = '') {
  if (op === 'set') {
    const r = await runAsync('security', ['add-generic-password', '-U', '-a', 'agent-hub', '-s', TARGET(name), '-w', secret]);
    if (r.status !== 0) throw new Error(`Keychain: ${String(r.stderr).trim() || `exit ${r.status}`}`);
    return true;
  }
  if (op === 'get') {
    const r = await runAsync('security', ['find-generic-password', '-a', 'agent-hub', '-s', TARGET(name), '-w']);
    return r.status === 0 ? r.stdout.replace(/\n$/, '') : null;
  }
  const r = await runAsync('security', ['delete-generic-password', '-a', 'agent-hub', '-s', TARGET(name)]);
  return r.status === 0 ? true : null;
}

function linux(op, name, secret = '') {
  const attrs = ['service', 'agent-hub', 'key', name];
  if (op === 'set') {
    const r = run('secret-tool', ['store', `--label=Agent Hub: ${name}`, ...attrs], { input: secret });
    if (r.status !== 0) throw new Error(`Secret Service: ${String(r.stderr).trim() || `exit ${r.status}`}`);
    return true;
  }
  if (op === 'get') {
    const r = run('secret-tool', ['lookup', ...attrs]);
    return r.status === 0 && r.stdout ? r.stdout.replace(/\n$/, '') : null;
  }
  const r = run('secret-tool', ['clear', ...attrs]);
  return r.status === 0 ? true : null;
}

async function linuxAsync(op, name, secret = '') {
  const attrs = ['service', 'agent-hub', 'key', name];
  if (op === 'set') {
    const r = await runAsync('secret-tool', ['store', `--label=Agent Hub: ${name}`, ...attrs], { input: secret });
    if (r.status !== 0) throw new Error(`Secret Service: ${String(r.stderr).trim() || `exit ${r.status}`}`);
    return true;
  }
  if (op === 'get') {
    const r = await runAsync('secret-tool', ['lookup', ...attrs]);
    return r.status === 0 && r.stdout ? r.stdout.replace(/\n$/, '') : null;
  }
  const r = await runAsync('secret-tool', ['clear', ...attrs]);
  return r.status === 0 ? true : null;
}

export class Keychain {
  constructor({ platform = process.platform, backend = null, asyncBackend = null } = {}) {
    this.platform = platform;
    // backend(op, name, secret) for tests; otherwise the OS store.
    this.backend = backend || (platform === 'win32' ? windows : platform === 'darwin' ? mac : linux);
    this.asyncBackend =
      asyncBackend ||
      (backend
        ? async (op, name, secret) => backend(op, name, secret)
        : platform === 'win32'
          ? windowsAsync
          : platform === 'darwin'
            ? macAsync
            : linuxAsync);
    this.cache = new Map();
    this.inflightGets = new Map();
  }

  get storeName() {
    return this.platform === 'win32' ? 'Windows Credential Manager' : this.platform === 'darwin' ? 'macOS Keychain' : 'Secret Service (secret-tool)';
  }

  #validateWrite(name, secret) {
    if (!KEY_NAME_RE.test(name)) throw new Error('key names use a-z, 0-9, ., - and _ (up to 64)');
    const value = String(secret ?? '');
    if (!value.trim()) throw new Error('the key is empty');
    if (value.length > 8192) throw new Error('the key is too long');
    return value;
  }

  set(name, secret) {
    const value = this.#validateWrite(name, secret);
    this.backend('set', name, value);
    this.cache.set(name, value);
    this.inflightGets.delete(name);
    return true;
  }

  async setAsync(name, secret) {
    const value = this.#validateWrite(name, secret);
    await this.asyncBackend('set', name, value);
    this.cache.set(name, value);
    this.inflightGets.delete(name);
    return true;
  }

  get(name) {
    if (!KEY_NAME_RE.test(name)) return null;
    if (this.cache.has(name)) return this.cache.get(name);
    const v = this.backend('get', name);
    if (v != null) this.cache.set(name, v);
    return v ?? null;
  }

  async getAsync(name) {
    if (!KEY_NAME_RE.test(name)) return null;
    if (this.cache.has(name)) return this.cache.get(name);
    const existing = this.inflightGets.get(name);
    if (existing) return existing;
    const p = Promise.resolve(this.asyncBackend('get', name))
      .then((v) => {
        if (v != null) this.cache.set(name, v);
        return v ?? null;
      })
      .finally(() => {
        if (this.inflightGets.get(name) === p) this.inflightGets.delete(name);
      });
    this.inflightGets.set(name, p);
    return p;
  }

  delete(name) {
    this.cache.delete(name);
    this.inflightGets.delete(name);
    if (!KEY_NAME_RE.test(name)) return false;
    return Boolean(this.backend('del', name));
  }

  async deleteAsync(name) {
    this.cache.delete(name);
    this.inflightGets.delete(name);
    if (!KEY_NAME_RE.test(name)) return false;
    return Boolean(await this.asyncBackend('del', name));
  }

  invalidate(name = null) {
    if (name == null) {
      this.cache.clear();
      this.inflightGets.clear();
    } else {
      this.cache.delete(name);
      this.inflightGets.delete(name);
    }
  }
}

/** In-memory backend for tests and for platforms without a store. */
export function memoryBackend() {
  const m = new Map();
  return (op, name, secret) => {
    if (op === 'set') return m.set(name, secret) && true;
    if (op === 'get') return m.has(name) ? m.get(name) : null;
    return m.delete(name) || null;
  };
}
