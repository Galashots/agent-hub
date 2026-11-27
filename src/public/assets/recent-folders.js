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

  let folders = [];
  try {
    folders = await checkFolders(stored);
  } catch {
    // The owner can still type a folder or clear local history while the hub is unavailable.
  }
  if (version !== renderVersion) return;
  for (const folder of folders) select.add(new Option(folder, folder));
  select.add(new Option('Clear recent folders', 'clear'));
  select.classList.remove('hidden');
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
