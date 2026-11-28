const STORAGE_KEY = 'ahub_mobile_room_url';
const form = document.getElementById('connectForm');
const input = document.getElementById('roomUrl');
const statusEl = document.getElementById('status');
const connectBtn = document.getElementById('connectBtn');
const clearBtn = document.getElementById('clearBtn');

function setStatus(text, isError = false) {
  statusEl.textContent = text;
  statusEl.classList.toggle('is-error', isError);
}

function normalizeRoomUrl(raw) {
  let trimmed = String(raw || '').trim();
  if (!trimmed) throw new Error('Enter your Agent Hub room URL.');
  if (!/^https?:\/\//i.test(trimmed)) trimmed = `https://${trimmed}`;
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

clearBtn.addEventListener('click', () => {
  localStorage.removeItem(STORAGE_KEY);
  input.value = '';
  clearBtn.classList.add('hidden');
  setStatus('Saved room URL cleared.');
});

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  let roomUrl;
  try {
    roomUrl = normalizeRoomUrl(input.value);
  } catch (err) {
    setStatus(err.message, true);
    return;
  }

  connectBtn.disabled = true;
  setStatus('Checking room health…');
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(`${roomUrl}health`, { signal: controller.signal, cache: 'no-store' });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`Room replied HTTP ${res.status}.`);
    const health = await res.json().catch(() => null);
    if (!health || health.service !== 'agent-hub' || health.ok !== true) {
      throw new Error('This endpoint did not verify as an Agent Hub server.');
    }
    localStorage.setItem(STORAGE_KEY, roomUrl);
    setStatus(`Connected to Agent Hub v${health.version || ''}…`);
    window.location.assign(roomUrl);
  } catch (err) {
    // Allow direct navigation if CORS blocked the preflight /health fetch from the local WebView origin.
    if (err instanceof TypeError) {
      localStorage.setItem(STORAGE_KEY, roomUrl);
      setStatus('Opening room…');
      window.location.assign(roomUrl);
      return;
    }
    setStatus(err.name === 'AbortError' ? 'Timed out reaching that room. Check Tailscale/LAN and try again.' : err.message, true);
    connectBtn.disabled = false;
  }
});
