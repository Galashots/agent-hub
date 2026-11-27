import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import './prepare-desktop.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
run('cargo', ['build', '--locked', '--release', '--manifest-path', 'desktop/Cargo.toml']);
if (process.platform === 'win32') run(process.execPath, ['scripts/build-launcher.mjs']);
