import { api, showToast } from './api.js';

const storageKey = 'ahub_recent_working_folders';
let renderVersion = 0;
let clearVersion = 0;

function storedFolders() {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey) || '[]');
    return Array.isArray(value) ? value.filter((folder) => typeof folder === 'string').slice(0, 8) : [];
  } catch {
    return [];
  }
}

async function checkFolders(folders) {
  const result = await api('/api/runner/recent-folders/check', { method: 'POST', body: JSON.stringify({ folders }) });
  return result.folders;
}

export async function refreshRecentFolders() {
  const version = ++renderVersion;
  const select = document.getElementById('acRecentFolders');
  const stored = storedFolders();
  select.classList.add('hidden');
  select.replaceChildren(new Option('Recent folders…', ''));
  if (!stored.length) return;

  let folders = null;
  try {
    folders = await checkFolders(stored);
  } catch {
    folders = null;
  }
  if (version !== renderVersion) return;
  const next = nextFolderHistory(stored, folders);
  if (next.changed) {
    try {
      if (next.history.length) localStorage.setItem(storageKey, JSON.stringify(next.history));
      else localStorage.removeItem(storageKey);
    } catch {
      /* storage unavailable: the picker still reflects the check */
    }
  }
  if (!next.show.length) return; // nothing valid to offer (or the hub could not check): stay hidden
  for (const folder of next.show) select.add(new Option(folder, folder));
  select.add(new Option('Clear recent folders', 'clear'));
  select.classList.remove('hidden');
}

/**
 * What to keep and show after a folder check.
 * - The check failed (`checked` is null): keep the stored history as it is, show nothing.
 * - The check succeeded: keep and show only the folders that are still valid; none left means
 *   the history is forgotten and the picker stays hidden.
 */
export function nextFolderHistory(stored, checked) {
  if (!Array.isArray(checked)) return { history: stored, show: [], changed: false };
  const history = checked.filter((f) => typeof f === 'string').slice(0, 8);
  const changed = history.length !== stored.length || history.some((f, i) => f !== stored[i]);
  return { history, show: history, changed };
}

export async function rememberWorkingFolder(folder) {
  if (!folder) return;
  const version = clearVersion;
  try {
    const [resolved] = await checkFolders([folder]);
    if (!resolved || version !== clearVersion) return;
    const updated = [resolved, ...storedFolders().filter((item) => item !== resolved)].slice(0, 8);
    localStorage.setItem(storageKey, JSON.stringify(updated));
    await refreshRecentFolders();
  } catch {
    // Saving an agent does not depend on browser storage or on recent-folder suggestions.
  }
}

export function bindRecentFolders() {
  const input = document.getElementById('acCwd');
  const select = document.getElementById('acRecentFolders');
  let selection = 0;
  document.getElementById('acHubFolder').addEventListener('click', () => {
    ++selection;
    input.value = '';
    input.focus();
  });
  select.addEventListener('change', async () => {
    const request = ++selection;
    const choice = select.value;
    select.selectedIndex = 0;
    if (!choice) return;
    if (choice === 'clear') {
      ++clearVersion;
      try { localStorage.removeItem(storageKey); } catch { /* storage unavailable */ }
      await refreshRecentFolders();
      input.focus();
      return;
    }
    const version = renderVersion;
    const before = input.value;
    try {
      const [folder] = await checkFolders([choice]);
      if (folder && version === renderVersion && request === selection && input.value === before) {
        input.value = folder;
        input.focus();
        return;
      }
    } catch { /* Revalidate again when the picker reopens. */ }
    if (version !== renderVersion || request !== selection || input.value !== before) return;
    showToast('That working folder is unavailable.', 'info');
    await refreshRecentFolders();
  });
  window.addEventListener('storage', (event) => {
    if (event.key !== null && event.key !== storageKey) return;
    if (!event.newValue) ++clearVersion;
    if (document.getElementById('agentConfigForm').offsetParent) refreshRecentFolders();
  });
}
