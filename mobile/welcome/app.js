const STORAGE_KEY = 'ahub_mobile_room_url';
const form = document.getElementById('connectForm');
const input = document.getElementById('roomUrl');
const statusEl = document.getElementById('status');
const connectBtn = document.getElementById('connectBtn');
const openAnywayBtn = document.getElementById('openAnywayBtn');
const clearBtn = document.getElementById('clearBtn');

let pendingFallbackUrl = '';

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

const saved = localStorage.getItem(STORAGE_KEY) || '';
if (saved) {
  input.value = saved;
  clearBtn.classList.remove('hidden');
}

input.addEventListener('input', () => {
  hideOpenAnyway();
});

if (openAnywayBtn) {
  openAnywayBtn.addEventListener('click', () => {
    let targetUrl;
    try {
      targetUrl = normalizeRoomUrl(pendingFallbackUrl || input.value);
    } catch (err) {
      hideOpenAnyway();
      setStatus(err.message, true);
      return;
    }
    localStorage.setItem(STORAGE_KEY, targetUrl);
    setStatus('Opening room…');
    window.location.assign(targetUrl);
  });
}

clearBtn.addEventListener('click', () => {
  localStorage.removeItem(STORAGE_KEY);
  input.value = '';
  clearBtn.classList.add('hidden');
  hideOpenAnyway();
  setStatus('Saved room URL cleared.');
});

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  hideOpenAnyway();

  let roomUrl;
  try {
    roomUrl = normalizeRoomUrl(input.value);
  } catch (err) {
    setStatus(err.message, true);
    return;
  }

  connectBtn.disabled = true;
  setStatus('Checking room health…');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(`${roomUrl}health`, { signal: controller.signal, cache: 'no-store' });
    if (!res.ok) throw new Error(`Room replied HTTP ${res.status}.`);
    const health = await res.json().catch(() => null);
    if (!health || health.service !== 'agent-hub' || health.ok !== true) {
      throw new Error('This endpoint did not verify as an Agent Hub server.');
    }
    localStorage.setItem(STORAGE_KEY, roomUrl);
    setStatus(`Connected to Agent Hub v${health.version || ''}…`);
    window.location.assign(roomUrl);
  } catch (err) {
    if (err instanceof TypeError) {
      showOpenAnyway(roomUrl);
      setStatus('Could not reach that server (offline, DNS, or CORS).', true);
    } else {
      setStatus(
        err.name === 'AbortError'
          ? 'Timed out reaching that room. Check Tailscale/LAN and try again.'
          : err.message,
        true,
      );
    }
    connectBtn.disabled = false;
  } finally {
    clearTimeout(timer);
  }
});
