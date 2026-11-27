#!/usr/bin/env node
// Builds "Agent Hub.exe" (no console window, Agent Hub icon) from launcher/AgentHubLauncher.cs with the
// C# compiler that ships with Windows (.NET Framework 4.x csc.exe). No downloads, no npm packages.
// Usage: node scripts/build-launcher.mjs      (Windows only)
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (process.platform !== 'win32') {
  console.error('Agent Hub.exe is a Windows launcher; on macOS/Linux use start-app.ps1 equivalents or the CLI.');
  process.exit(1);
}
const windir = process.env.WINDIR || 'C:\\Windows';
const csc = [path.join(windir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'), path.join(windir, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe')].find((p) => fs.existsSync(p));
if (!csc) {
  console.error('csc.exe (.NET Framework 4.x) was not found under %WINDIR%\\Microsoft.NET.');
  process.exit(1);
}
const icon = path.join(ROOT, 'launcher', 'agent-hub.ico');
if (!fs.existsSync(icon)) spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'build-icons.mjs')], { stdio: 'inherit' });
const out = path.join(ROOT, 'Agent Hub.exe');
const r = spawnSync(
  csc,
  ['/nologo', '/target:winexe', '/optimize+', '/platform:anycpu', `/win32icon:${icon}`, `/out:${out}`, '/reference:System.Windows.Forms.dll', path.join(ROOT, 'launcher', 'AgentHubLauncher.cs')],
  { encoding: 'utf8' },
);
process.stdout.write(r.stdout || '');
process.stderr.write(r.stderr || '');
if (r.status !== 0) process.exit(r.status || 1);
console.log(`built ${out} (${fs.statSync(out).size} bytes)`);
