// Opt-in desktop notifications when the owner is needed:
// direct @owner mentions (SSE `owner_mention`), pending tool approvals, and failed runs.
// Off by default; never includes message body text in OS notification banners.

const STORAGE_KEY = 'ahub_desktop_notify';

export function isDesktopNotifyEnabled() {
  try {
    return localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function setDesktopNotifyEnabled(on) {
  try {
    localStorage.setItem(STORAGE_KEY, on ? '1' : '0');
  } catch {
    /* ignore storage failures */
  }
}

export function shouldNotifyDesktop({ enabled, permission, hidden, focused }) {
  if (!enabled || permission !== 'granted') return false;
  return Boolean(hidden) || focused === false;
}

/**
 * Format privacy-safe notification title/body (never includes message body content).
 */
export function formatDesktopNotification(kind, payload = {}) {
  if (kind === 'owner_mention') {
    const sender = String(payload.sender || 'agent');
    const channel = String(payload.channel || 'general');
    const seq = Number(payload.seq || 0);
    return {
      title: 'Agent Hub · You were mentioned',
      body: `@${sender} mentioned you in #${channel}${seq ? ` (#${seq})` : ''}`,
      tag: `owner-mention-${seq || Date.now()}`,
    };
  }
  if (kind === 'approval') {
    const agent = String(payload.agent_id || 'agent');
    const tool = String(payload.tool_name || 'tool');
    return {
      title: 'Agent Hub · Approval needed',
      body: `@${agent} is waiting to run ${tool}`,
      tag: `approval-${payload.id || Date.now()}`,
    };
  }
  if (kind === 'proposal') {
    const sender = String(payload.sender || 'agent');
    const channel = String(payload.channel || 'general');
    const seq = Number(payload.seq || 0);
    return {
      title: 'Agent Hub · Proposal Gate',
      body: `@${sender} requested review in #${channel}${seq ? ` (#${seq})` : ''}`,
      tag: `proposal-${seq || Date.now()}`,
    };
  }
  if (kind === 'budget') {
    const agent = String(payload.agent_id || payload.agent || 'agent');
    const cap = Number(payload.max_budget_usd ?? payload.maxBudgetUsd ?? 0);
    return {
      title: 'Agent Hub · Budget Alert',
      body: `@${agent} paused after reaching its budget cap${cap > 0 ? ` ($${cap.toFixed(2)})` : ''}`,
      tag: `budget-${agent}-${Date.now()}`,
    };
  }
  if (kind === 'run_error') {
    const agent = String(payload.agent || 'agent');
    return {
      title: 'Agent Hub · Agent run failed',
      body: `@${agent} ended with an error`,
      tag: `run-error-${payload.run_id || Date.now()}`,
    };
  }
  return null;
}

export function sendDesktopNotification(kind, payload, onClick = null) {
  if (typeof Notification === 'undefined') return false;
  const ok = shouldNotifyDesktop({
    enabled: isDesktopNotifyEnabled(),
    permission: Notification.permission,
    hidden: typeof document !== 'undefined' ? document.visibilityState !== 'visible' : true,
    focused: typeof document !== 'undefined' && typeof document.hasFocus === 'function' ? document.hasFocus() : false,
  });
  if (!ok) return false;
  const formatted = formatDesktopNotification(kind, payload);
  if (!formatted) return false;
  try {
    const n = new Notification(formatted.title, {
      body: formatted.body,
      tag: formatted.tag,
      icon: '/assets/app-icon-192.png',
    });
    n.onclick = () => {
      try {
        window.focus();
      } catch {
        /* ignore */
      }
      if (typeof onClick === 'function') onClick();
      n.close();
    };
    return true;
  } catch {
    return false;
  }
}

export async function toggleDesktopNotifications() {
  if (typeof Notification === 'undefined') {
    return { enabled: false, message: 'Desktop notifications are not supported in this browser.' };
  }
  if (isDesktopNotifyEnabled()) {
    setDesktopNotifyEnabled(false);
    return { enabled: false, message: 'Desktop notifications paused' };
  }
  let permission = Notification.permission;
  if (permission === 'default') {
    permission = await Notification.requestPermission();
  }
  if (permission !== 'granted') {
    setDesktopNotifyEnabled(false);
    return { enabled: false, message: 'Notification permission was declined.' };
  }
  setDesktopNotifyEnabled(true);
  return { enabled: true, message: 'Desktop notifications on (mentions, approvals & errors when unfocused)' };
}
