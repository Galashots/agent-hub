const STORAGE_KEY = 'ahub_mobile_room_url';
const SAVED_ROOMS_KEY = 'ahub_mobile_saved_rooms';
const MAX_SAVED_ROOMS = 12;

const autoConnectPanel = document.getElementById('autoConnectPanel');
const autoStatusEl = document.getElementById('autoStatus');
const autoTargetEl = document.getElementById('autoTarget');
const changeRoomBtn = document.getElementById('changeRoomBtn');
const pairingPanel = document.getElementById('pairingPanel');
const savedRoomsSection = document.getElementById('savedRoomsSection');
const savedRoomsList = document.getElementById('savedRoomsList');
const form = document.getElementById('connectForm');
const input = document.getElementById('roomUrl');
const labelInput = document.getElementById('roomLabel');
const statusEl = document.getElementById('status');
const connectBtn = document.getElementById('connectBtn');
const openAnywayBtn = document.getElementById('openAnywayBtn');
const clearBtn = document.getElementById('clearBtn');

let pendingFallbackUrl = '';
let activeController = null;
let autoConnectCancelled = false;

function setStatus(text, isError = false) {
  statusEl.textContent = text;
  statusEl.classList.toggle('is-error', isError);
}

function hideOpenAnyway() {
  pendingFallbackUrl = '';
  if (openAnywayBtn) openAnywayBtn.classList.add('hidden');
}

function showOpenAnyway(roomUrl) {
  pendingFallbackUrl = roomUrl;
  if (openAnywayBtn) openAnywayBtn.classList.remove('hidden');
}

function normalizeRoomUrl(raw) {
  let trimmed = String(raw || '').trim();
  if (!trimmed) throw new Error('Enter your Agent Hub room URL.');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) && !/^[a-z][a-z0-9+.-]*:[^0-9/]/i.test(trimmed)) {
    trimmed = `https://${trimmed}`;
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('That does not look like a valid http:// or https:// URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// Agent Hub rooms are supported.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Remove embedded credentials from the URL; sign in on the next screen.');
  }
  let base = `${parsed.origin}${parsed.pathname}`;
  while (base.endsWith('/')) base = base.slice(0, -1);
  return `${base}/`;
}

function defaultLabelForUrl(roomUrl) {
  try {
    const parsed = new URL(roomUrl);
    return parsed.host || roomUrl;
  } catch {
    return roomUrl;
  }
}

function loadSavedRooms() {
  let list = [];
  try {
    const parsed = JSON.parse(localStorage.getItem(SAVED_ROOMS_KEY) || '[]');
    if (Array.isArray(parsed)) {
      list = parsed
        .filter((item) => item && typeof item.url === 'string')
        .map((item) => {
          try {
            const url = normalizeRoomUrl(item.url);
            return {
              url,
              label: String(item.label || '').trim() || defaultLabelForUrl(url),
              version: typeof item.version === 'string' ? item.version : '',
              lastConnectedAt: Number(item.lastConnectedAt || 0),
            };
          } catch {
            return null;
          }
        })
        .filter(Boolean);
    }
  } catch {
    list = [];
  }

  // Migrate any legacy single-room URL into the saved rooms list automatically.
  const active = localStorage.getItem(STORAGE_KEY) || '';
  if (active) {
    try {
      const normalized = normalizeRoomUrl(active);
      if (!list.some((item) => item.url === normalized)) {
        list.unshift({
          url: normalized,
          label: defaultLabelForUrl(normalized),
          version: '',
          lastConnectedAt: Date.now(),
        });
        persistSavedRooms(list);
      }
    } catch {
      /* ignore corrupt legacy value */
    }
  }
  return list;
}

function persistSavedRooms(rooms) {
  const deduped = [];
  const seen = new Set();
  for (const room of rooms) {
    if (!room || seen.has(room.url)) continue;
    seen.add(room.url);
    deduped.push(room);
    if (deduped.length >= MAX_SAVED_ROOMS) break;
  }
  localStorage.setItem(SAVED_ROOMS_KEY, JSON.stringify(deduped));
  return deduped;
}

function upsertSavedRoom(roomUrl, label = '', version = '') {
  const rooms = loadSavedRooms();
  const existing = rooms.find((r) => r.url === roomUrl);
  const resolvedLabel = String(label || '').trim() || existing?.label || defaultLabelForUrl(roomUrl);
  const entry = {
    url: roomUrl,
    label: resolvedLabel,
    version: version || existing?.version || '',
    lastConnectedAt: Date.now(),
  };
  const updated = persistSavedRooms([entry, ...rooms.filter((r) => r.url !== roomUrl)]);
  localStorage.setItem(STORAGE_KEY, roomUrl);
  return updated;
}

function removeSavedRoom(roomUrl) {
  const remaining = persistSavedRooms(loadSavedRooms().filter((r) => r.url !== roomUrl));
  if (localStorage.getItem(STORAGE_KEY) === roomUrl) {
    if (remaining.length > 0) {
      localStorage.setItem(STORAGE_KEY, remaining[0].url);
    } else {
      localStorage.removeItem(STORAGE_KEY);
    }
  }
  renderSavedRooms();
}

async function pinRoomOriginInNative(roomUrl) {
  const invoke = window.__TAURI__?.core?.invoke;
  if (typeof invoke !== 'function') return;
  await invoke('set_paired_room', { url: roomUrl || null });
}

function showAutoConnectView(roomUrl, label) {
  if (autoStatusEl) autoStatusEl.textContent = `Connecting to ${label || defaultLabelForUrl(roomUrl)}…`;
  if (autoTargetEl) autoTargetEl.textContent = roomUrl;
  autoConnectPanel?.classList.remove('hidden');
  pairingPanel?.classList.add('hidden');
}

function showPairingView() {
  autoConnectPanel?.classList.add('hidden');
  pairingPanel?.classList.remove('hidden');
  renderSavedRooms();
}

function renderSavedRooms() {
  if (!savedRoomsSection || !savedRoomsList) return;
  const rooms = loadSavedRooms();
  const activeUrl = localStorage.getItem(STORAGE_KEY) || '';
  if (clearBtn) clearBtn.classList.toggle('hidden', !activeUrl);
  savedRoomsList.textContent = '';

  if (rooms.length === 0) {
    savedRoomsSection.classList.add('hidden');
    return;
  }
  savedRoomsSection.classList.remove('hidden');

  for (const room of rooms) {
    const li = document.createElement('li');
    li.className = 'saved-room-row';

    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'saved-room-open';
    openBtn.addEventListener('click', () => {
      input.value = room.url;
      if (labelInput) labelInput.value = room.label;
      connectToRoom(room.url, { label: room.label, fromAutoConnect: false });
    });

    const top = document.createElement('span');
    top.className = 'saved-room-top';
    const nameEl = document.createElement('span');
    nameEl.className = 'saved-room-name';
    nameEl.textContent = room.label;
    top.appendChild(nameEl);

    if (room.url === activeUrl) {
      const badge = document.createElement('span');
      badge.className = 'saved-room-badge';
      badge.textContent = 'Default';
      top.appendChild(badge);
    }

    const urlEl = document.createElement('span');
    urlEl.className = 'saved-room-url';
    urlEl.textContent = room.version ? `${room.url} · v${room.version}` : room.url;

    openBtn.appendChild(top);
    openBtn.appendChild(urlEl);

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'saved-room-remove';
    removeBtn.setAttribute('aria-label', `Remove ${room.label}`);
    removeBtn.title = `Remove ${room.label}`;
    removeBtn.textContent = '×';
    removeBtn.addEventListener('click', () => {
      removeSavedRoom(room.url);
      setStatus(`Removed ${room.label}.`);
    });

    li.appendChild(openBtn);
    li.appendChild(removeBtn);
    savedRoomsList.appendChild(li);
  }
}

async function openRoomDirectly(targetUrl, label = '', version = '') {
  await pinRoomOriginInNative(targetUrl);
  upsertSavedRoom(targetUrl, label, version);
  window.location.assign(targetUrl);
}

async function connectToRoom(rawUrl, { label = '', fromAutoConnect = false } = {}) {
  hideOpenAnyway();
  let roomUrl;
  try {
    roomUrl = normalizeRoomUrl(rawUrl);
  } catch (err) {
    if (fromAutoConnect) showPairingView();
    setStatus(err.message, true);
    return;
  }

  if (activeController) {
    activeController.abort();
  }
  const controller = new AbortController();
  activeController = controller;
  autoConnectCancelled = false;

  if (fromAutoConnect) {
    const existing = loadSavedRooms().find((r) => r.url === roomUrl);
    showAutoConnectView(roomUrl, label || existing?.label);
  } else {
    connectBtn.disabled = true;
    setStatus('Checking room health…');
  }

  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(`${roomUrl}health`, { signal: controller.signal, cache: 'no-store' });
    if (!res.ok) throw new Error(`Room replied HTTP ${res.status}.`);
    const health = await res.json().catch(() => null);
    if (!health || health.service !== 'agent-hub' || health.ok !== true) {
      throw new Error('This endpoint did not verify as an Agent Hub server.');
    }
    if (autoConnectCancelled) return;
    const version = health.version ? String(health.version) : '';
    if (fromAutoConnect && autoStatusEl) {
      autoStatusEl.textContent = `Connected to Agent Hub${version ? ` v${version}` : ''}…`;
    } else {
      setStatus(`Connected to Agent Hub${version ? ` v${version}` : ''}…`);
    }
    await openRoomDirectly(roomUrl, label, version);
  } catch (err) {
    if (autoConnectCancelled) return;
    if (fromAutoConnect) {
      input.value = roomUrl;
      showPairingView();
    }
    if (err instanceof TypeError) {
      showOpenAnyway(roomUrl);
      setStatus('Could not reach that server (offline, DNS, or CORS).', true);
    } else if (err && err.name === 'AbortError') {
      setStatus('Timed out reaching that room. Check Tailscale/LAN and try again.', true);
    } else {
      setStatus(err?.message || 'Could not connect to that room.', true);
    }
    connectBtn.disabled = false;
  } finally {
    clearTimeout(timer);
    if (activeController === controller) {
      activeController = null;
    }
  }
}

input.addEventListener('input', () => {
  hideOpenAnyway();
});

if (changeRoomBtn) {
  changeRoomBtn.addEventListener('click', () => {
    autoConnectCancelled = true;
    if (activeController) {
      activeController.abort();
      activeController = null;
    }
    pinRoomOriginInNative(null).catch(() => {});
    connectBtn.disabled = false;
    showPairingView();
    setStatus('Choose a saved room or enter a new room URL.');
  });
}

if (openAnywayBtn) {
  openAnywayBtn.addEventListener('click', async () => {
    let targetUrl;
    try {
      targetUrl = normalizeRoomUrl(pendingFallbackUrl || input.value);
    } catch (err) {
      hideOpenAnyway();
      setStatus(err.message, true);
      return;
    }
    setStatus('Opening room…');
    try {
      await openRoomDirectly(targetUrl, labelInput?.value || '');
    } catch (err) {
      setStatus(String(err || 'Could not pin room origin.'), true);
    }
  });
}

clearBtn.addEventListener('click', () => {
  localStorage.removeItem(STORAGE_KEY);
  pinRoomOriginInNative(null).catch(() => {});
  input.value = '';
  if (labelInput) labelInput.value = '';
  clearBtn.classList.add('hidden');
  hideOpenAnyway();
  renderSavedRooms();
  setStatus('Active room URL cleared.');
});

form.addEventListener('submit', (e) => {
  e.preventDefault();
  connectToRoom(input.value, { label: labelInput?.value || '', fromAutoConnect: false });
});

// Boot: populate saved rooms and auto-connect immediately if a paired room is saved.
const params = new URLSearchParams(window.location.search);
const manualMode = params.get('switch') === '1' || params.get('manual') === '1';
const saved = localStorage.getItem(STORAGE_KEY) || '';
renderSavedRooms();

if (saved) {
  input.value = saved;
  const savedEntry = loadSavedRooms().find((r) => r.url === saved);
  if (labelInput && savedEntry) labelInput.value = savedEntry.label;
  if (!manualMode) {
    connectToRoom(saved, { label: savedEntry?.label || '', fromAutoConnect: true });
  }
}
