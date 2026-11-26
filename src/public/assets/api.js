// Fetch wrapper, toast notifications, and clipboard utilities

let onUnauthorizedCb = () => {};

export function setUnauthorizedHandler(fn) {
  onUnauthorizedCb = fn;
}

export function showToast(message, variant = 'info', durationMs = 3400) {
  const region = document.getElementById('toastRegion');
  if (!region) return;
  const el = document.createElement('div');
  el.className = `toast toast-${variant}`;
  el.textContent = message;
  region.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, durationMs);
}

export async function copyToClipboard(text, label = 'Copied to clipboard') {
  try {
    await navigator.clipboard.writeText(text);
    showToast(label, 'success', 2200);
    return true;
  } catch {
    showToast('Clipboard access denied by browser', 'error');
    return false;
  }
}

export async function api(path, opts = {}) {
  const res = await fetch(path, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  });

  if (res.status === 401) {
    onUnauthorizedCb();
    const err = new Error('Unauthorized');
    err.status = 401;
    throw err;
  }

  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json().catch(() => ({})) : await res.text();

  if (!res.ok) {
    if (res.status === 409 && opts.allowConflict) {
      return { status: 409, data };
    }
    const err = new Error((typeof data === 'object' && data?.error) || `Request failed (HTTP ${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }

  return opts.allowConflict ? { status: res.status, data } : data;
}
