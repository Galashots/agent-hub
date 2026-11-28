import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';

function contains(root, candidate) {
  const relative = path.relative(root, candidate);
  return !relative || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

// Check only names supplied by the owner's picker. Never enumerate the host filesystem.
export async function eligibleRecentFolders(candidates, protectedFolders = []) {
  const roots = new Set(protectedFolders);
  await Promise.all(protectedFolders.map(async (folder) => {
    try {
      roots.add(await realpath(folder));
    } catch {
      // Keep the configured spelling protected even when the folder is unavailable.
    }
  }));
  const isProtected = (folder) => [...roots].some((root) => contains(root, folder));
  const result = [];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !candidate.trim() || candidate.length > 4096) continue;
    // Opening the picker should not initiate a Windows network login or access a device namespace.
    if (process.platform === 'win32' && /^[\\/]{2}/.test(candidate.trim())) continue;
    const folder = path.resolve(candidate.trim());
    if (isProtected(folder)) continue;
    try {
      const resolved = await realpath(folder);
      if (isProtected(resolved) || !(await stat(resolved)).isDirectory()) continue;
      if (!result.some((other) => path.relative(other, resolved) === '')) result.push(resolved);
      if (result.length === 8) break;
    } catch {
      // A folder may have been moved, disconnected or made private since it was used.
    }
  }
  return result;
}
