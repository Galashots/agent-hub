// Zero-dependency native Chrome DevTools Protocol (CDP) browser engine for Agent Hub.
// Uses Node >= 22.13 built-ins only (node:child_process, node:fs, node:net, node:os, node:path, global WebSocket & fetch).

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { nowIso } from './config.mjs';
import { statusError } from './db.mjs';
import { killTree } from './runners/env.mjs';
import { redactSecrets } from './runners/schema.mjs';

const ALLOWED_BROWSER_BASENAME_RE =
  /^(chrome|msedge|chromium|chromium-browser|brave|brave-browser|google-chrome)(\.exe)?$/i;

const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;
const MAX_URL_LENGTH = 2048;
const MAX_CONSOLE_ENTRIES = 200;
const MAX_NETWORK_ERRORS = 100;
const MAX_REQUEST_URLS = 500;
const DEFAULT_VIEWPORT = Object.freeze({ width: 1280, height: 800 });

function isRegularFile(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function browserNameFromBasename(base) {
  const lower = String(base || '').toLowerCase();
  if (lower.includes('edge')) return 'Edge';
  if (lower.includes('brave')) return 'Brave';
  if (lower.includes('chromium')) return 'Chromium';
  return 'Chrome';
}

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function delay(ms) {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    t.unref?.();
  });
}

function pushRing(arr, item, max) {
  arr.push(item);
  if (arr.length > max) {
    arr.splice(0, arr.length - max);
  }
}

/**
 * Locate an allowlisted local Chromium/Chrome/Edge/Brave binary without ever executing arbitrary user strings.
 * Honors AGENT_HUB_BROWSER_PATH only when it resolves to an existing regular file whose basename matches
 * an allowlisted Chromium-family executable name (checked on both path and realpath).
 */
export function findBrowserBinary(env = process.env, platform = process.platform) {
  const customRaw = typeof env?.AGENT_HUB_BROWSER_PATH === 'string' ? env.AGENT_HUB_BROWSER_PATH.trim() : '';
  if (customRaw && !CONTROL_CHARS_RE.test(customRaw) && customRaw.length <= 1024) {
    const resolved = path.resolve(customRaw);
    const base = path.basename(resolved);
    if (ALLOWED_BROWSER_BASENAME_RE.test(base) && isRegularFile(resolved)) {
      let real = resolved;
      try {
        real = fs.realpathSync(resolved);
      } catch {
        real = '';
      }
      if (real && isRegularFile(real) && ALLOWED_BROWSER_BASENAME_RE.test(path.basename(real))) {
        return { path: real, name: browserNameFromBasename(path.basename(real)) };
      }
    }
  }

  const candidates = [];
  if (platform === 'win32') {
    const pf = env?.ProgramFiles || 'C:\\Program Files';
    const pf86 = env?.['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const localAppData = env?.LOCALAPPDATA || '';
    const roots = [pf, pf86, localAppData].filter(Boolean);
    const rels = [
      { rel: path.join('Google', 'Chrome', 'Application', 'chrome.exe'), name: 'Chrome' },
      { rel: path.join('Microsoft', 'Edge', 'Application', 'msedge.exe'), name: 'Edge' },
      { rel: path.join('BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'), name: 'Brave' },
      { rel: path.join('Chromium', 'Application', 'chrome.exe'), name: 'Chromium' },
    ];
    for (const entry of rels) {
      for (const root of roots) {
        candidates.push({ path: path.join(root, entry.rel), name: entry.name });
      }
    }
  } else if (platform === 'darwin') {
    const home = env?.HOME || os.homedir();
    const appRoots = ['/Applications', home ? path.join(home, 'Applications') : ''].filter(Boolean);
    const rels = [
      { rel: path.join('Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome'), name: 'Chrome' },
      { rel: path.join('Microsoft Edge.app', 'Contents', 'MacOS', 'Microsoft Edge'), name: 'Edge' },
      { rel: path.join('Brave Browser.app', 'Contents', 'MacOS', 'Brave Browser'), name: 'Brave' },
      { rel: path.join('Chromium.app', 'Contents', 'MacOS', 'Chromium'), name: 'Chromium' },
    ];
    for (const entry of rels) {
      for (const root of appRoots) {
        candidates.push({ path: path.join(root, entry.rel), name: entry.name });
      }
    }
  } else {
    candidates.push(
      { path: '/usr/bin/google-chrome', name: 'Chrome' },
      { path: '/usr/bin/google-chrome-stable', name: 'Chrome' },
      { path: '/usr/bin/chromium', name: 'Chromium' },
      { path: '/usr/bin/chromium-browser', name: 'Chromium' },
      { path: '/usr/bin/microsoft-edge', name: 'Edge' },
      { path: '/usr/bin/microsoft-edge-stable', name: 'Edge' },
      { path: '/usr/bin/brave-browser', name: 'Brave' },
      { path: '/snap/bin/chromium', name: 'Chromium' },
      { path: '/usr/local/bin/google-chrome', name: 'Chrome' },
      { path: '/usr/local/bin/chromium', name: 'Chromium' },
    );
  }

  for (const cand of candidates) {
    if (isRegularFile(cand.path)) {
      return { path: cand.path, name: cand.name };
    }
  }
  return null;
}

function stripIpv6Brackets(host) {
  return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
}

function isBlockedBrowserHost(bareHost) {
  if (!bareHost) return true;
  if (
    bareHost === '0.0.0.0' ||
    bareHost === '::' ||
    bareHost === '0:0:0:0:0:0:0:0' ||
    bareHost === '::ffff:0:0' ||
    bareHost === '::ffff:0.0.0.0' ||
    bareHost === '0:0:0:0:0:ffff:0:0'
  ) {
    return true;
  }
  if (/^169\.254\./.test(bareHost)) return true;
  if (/^::ffff:169\.254\./i.test(bareHost)) return true;
  if (/^(?:::ffff:|0:0:0:0:0:ffff:)a9fe:/i.test(bareHost)) return true;
  // IPv6 link-local fe80::/10 (fe80: .. febf:)
  if (/^fe[89ab][0-9a-f]:/i.test(bareHost)) return true;
  // Common cloud metadata hostnames
  if (bareHost === 'metadata.google.internal' || bareHost === 'metadata.goog') return true;
  return false;
}

function isLoopbackHost(bareHost) {
  return bareHost === 'localhost' || bareHost === '127.0.0.1' || bareHost === '::1';
}

/**
 * Validate and normalize a browser navigation URL.
 * Strictly requires http(s), blocks credentials/control chars/dangerous schemes, blocks unspecified and
 * link-local/cloud-metadata addresses even when allowRemote=true, and strictly requires loopback unless allowRemote=true.
 */
export function validateBrowserUrl(rawUrl, { allowRemote = false } = {}) {
  if (typeof rawUrl !== 'string') {
    throw statusError(400, 'URL must be a non-empty string');
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) {
    throw statusError(400, 'URL must be a non-empty string up to 2048 characters');
  }
  if (CONTROL_CHARS_RE.test(trimmed)) {
    throw statusError(400, 'URL must not contain control characters');
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw statusError(400, 'Invalid browser URL');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw statusError(400, `Disallowed URL scheme '${parsed.protocol}' (only http: and https: are permitted)`);
  }
  if (parsed.username || parsed.password) {
    throw statusError(400, 'URLs with embedded credentials are not allowed');
  }

  const host = parsed.hostname.toLowerCase();
  const bareHost = stripIpv6Brackets(host);

  if (isBlockedBrowserHost(bareHost)) {
    throw statusError(400, `Blocked target address '${host}'`);
  }

  if (!allowRemote && !isLoopbackHost(bareHost)) {
    throw statusError(400, 'Only localhost/loopback URLs are allowed unless allowRemote is explicitly enabled');
  }

  return parsed.href;
}

function validateLoopbackWsUrl(rawWsUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawWsUrl || ''));
  } catch {
    throw statusError(502, 'Invalid CDP WebSocket debugger URL');
  }
  if (parsed.protocol !== 'ws:') {
    throw statusError(502, 'CDP WebSocket debugger URL must use ws://');
  }
  const bareHost = stripIpv6Brackets(parsed.hostname.toLowerCase());
  if (!isLoopbackHost(bareHost)) {
    throw statusError(502, 'CDP WebSocket debugger URL must point to a loopback address');
  }
  return parsed.href;
}

function allocateFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => {
        if (err) return reject(err);
        if (!port) return reject(new Error('Failed to allocate free loopback port'));
        resolve(port);
      });
    });
  });
}

function normalizeConsoleLevel(raw) {
  const lower = String(raw || 'log').trim().toLowerCase();
  if (lower === 'warning') return 'warn';
  if (lower === 'assert') return 'error';
  if (['error', 'warn', 'info', 'log', 'debug'].includes(lower)) return lower;
  return 'log';
}

function formatRemoteArg(arg) {
  if (!arg || typeof arg !== 'object') return String(arg ?? '');
  if (Object.prototype.hasOwnProperty.call(arg, 'value')) {
    const v = arg.value;
    if (typeof v === 'string') return v;
    try {
      return JSON.stringify(v);
    } catch {
      return String(v);
    }
  }
  if (typeof arg.description === 'string' && arg.description) return arg.description;
  if (typeof arg.unserializableValue === 'string' && arg.unserializableValue) return arg.unserializableValue;
  return String(arg.type || '');
}

function buildSnapshotExpression(maxNodes) {
  return `/* ahub:snapshot */ ((maxNodes) => {
    function esc(s) {
      if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(s);
      return String(s).replace(/([^a-zA-Z0-9_-])/g, '\\\\$1');
    }
    function buildSelector(el) {
      if (!el || el.nodeType !== 1) return '';
      if (el.id) {
        const byId = '#' + esc(el.id);
        try { if (document.querySelectorAll(byId).length === 1) return byId; } catch {}
      }
      const parts = [];
      let cur = el;
      let depth = 0;
      while (cur && cur.nodeType === 1 && depth < 5) {
        let part = cur.tagName.toLowerCase();
        if (cur.id) {
          parts.unshift('#' + esc(cur.id));
          break;
        }
        const nameAttr = cur.getAttribute && cur.getAttribute('name');
        if (nameAttr && depth === 0) {
          part += '[name="' + nameAttr.replace(/["\\\\]/g, '\\\\$&') + '"]';
        } else if (cur.classList && cur.classList.length > 0) {
          const cls = Array.from(cur.classList).slice(0, 2).map((c) => '.' + esc(c)).join('');
          if (cls) part += cls;
        }
        if (cur.parentElement) {
          const siblings = Array.from(cur.parentElement.children).filter((s) => s.tagName === cur.tagName);
          if (siblings.length > 1) {
            part += ':nth-of-type(' + (siblings.indexOf(cur) + 1) + ')';
          }
        }
        parts.unshift(part);
        const candidate = parts.join(' > ');
        try { if (document.querySelectorAll(candidate).length === 1) return candidate; } catch {}
        cur = cur.parentElement;
        depth++;
      }
      return parts.join(' > ');
    }
    const query = 'a, button, input, textarea, select, [role="button"], [role="link"], h1, h2, h3, label, form';
    const els = Array.from(document.querySelectorAll(query));
    const nodes = [];
    for (const el of els) {
      if (nodes.length >= maxNodes) break;
      const style = window.getComputedStyle ? window.getComputedStyle(el) : null;
      if (style && (style.display === 'none' || style.visibility === 'hidden')) continue;
      const r = el.getBoundingClientRect();
      const txt = (
        el.innerText ||
        (typeof el.value === 'string' ? el.value : '') ||
        el.getAttribute('aria-label') ||
        el.getAttribute('placeholder') ||
        el.textContent ||
        ''
      ).replace(/\\s+/g, ' ').trim().slice(0, 160);
      nodes.push({
        idx: nodes.length,
        tag: el.tagName.toLowerCase(),
        role: el.getAttribute('role') || '',
        text: txt,
        name: el.getAttribute('name') || '',
        id: el.id || '',
        selector: buildSelector(el),
        rect: {
          x: Math.round(r.x),
          y: Math.round(r.y),
          width: Math.round(r.width),
          height: Math.round(r.height),
        },
      });
    }
    const rawText = (document.body && document.body.innerText) || (document.documentElement && document.documentElement.textContent) || '';
    const text = rawText.replace(/[ \\t]+\\n/g, '\\n').replace(/\\n{3,}/g, '\\n\\n').trim().slice(0, 6000);
    return {
      url: String(location.href || ''),
      title: String(document.title || ''),
      nodes,
      text,
    };
  })(${maxNodes})`;
}

function buildInspectAtExpression(nx, ny) {
  return `/* ahub:inspectAt */ ((x, y) => {
    function esc(s) {
      if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(s);
      return String(s).replace(/([^a-zA-Z0-9_-])/g, '\\\\$1');
    }
    function buildSelector(el) {
      if (!el || el.nodeType !== 1) return '';
      if (el.id) {
        const byId = '#' + esc(el.id);
        try { if (document.querySelectorAll(byId).length === 1) return byId; } catch {}
      }
      const parts = [];
      let cur = el;
      let depth = 0;
      while (cur && cur.nodeType === 1 && depth < 5) {
        let part = cur.tagName.toLowerCase();
        if (cur.id) {
          parts.unshift('#' + esc(cur.id));
          break;
        }
        if (cur.classList && cur.classList.length > 0) {
          part += Array.from(cur.classList).slice(0, 2).map((c) => '.' + esc(c)).join('');
        }
        if (cur.parentElement) {
          const siblings = Array.from(cur.parentElement.children).filter((s) => s.tagName === cur.tagName);
          if (siblings.length > 1) {
            part += ':nth-of-type(' + (siblings.indexOf(cur) + 1) + ')';
          }
        }
        parts.unshift(part);
        const candidate = parts.join(' > ');
        try { if (document.querySelectorAll(candidate).length === 1) return candidate; } catch {}
        cur = cur.parentElement;
        depth++;
      }
      return parts.join(' > ');
    }
    const el = document.elementFromPoint(x, y);
    if (!el) return { found: false };
    const r = el.getBoundingClientRect();
    const cs = window.getComputedStyle(el);
    return {
      found: true,
      tag: el.tagName.toLowerCase(),
      id: el.id || '',
      classes: el.classList ? Array.from(el.classList).slice(0, 16) : [],
      selector: buildSelector(el),
      role: el.getAttribute('role') || '',
      text: (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 400),
      outerHtml: String(el.outerHTML || '').slice(0, 800),
      rect: {
        x: Math.round(r.x),
        y: Math.round(r.y),
        width: Math.round(r.width),
        height: Math.round(r.height),
      },
      styles: {
        display: cs.display || '',
        position: cs.position || '',
        fontFamily: cs.fontFamily || '',
        fontSize: cs.fontSize || '',
        fontWeight: cs.fontWeight || '',
        color: cs.color || '',
        backgroundColor: cs.backgroundColor || '',
        padding: cs.padding || '',
        margin: cs.margin || '',
        borderRadius: cs.borderRadius || '',
        width: cs.width || '',
        height: cs.height || '',
        gap: cs.gap || '',
        zIndex: cs.zIndex || '',
      },
    };
  })(${nx}, ${ny})`;
}

function buildClickTargetExpression(selector) {
  return `/* ahub:clickTarget */ ((sel) => {
    const el = document.querySelector(sel);
    if (!el) return { found: false };
    if (typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'center', inline: 'center' });
    }
    const r = el.getBoundingClientRect();
    return {
      found: true,
      x: r.left + r.width / 2,
      y: r.top + r.height / 2,
    };
  })(${JSON.stringify(String(selector))})`;
}

function buildTypeTargetExpression(selector, clear) {
  return `/* ahub:typeTarget */ ((sel, shouldClear) => {
    const el = document.querySelector(sel);
    if (!el) return { found: false };
    if (typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'center', inline: 'center' });
    }
    if (typeof el.focus === 'function') el.focus();
    if (shouldClear) {
      if ('value' in el) {
        el.value = '';
        el.dispatchEvent(new Event('input', { bubbles: true }));
      } else if (el.isContentEditable) {
        el.textContent = '';
      }
    }
    return { found: true };
  })(${JSON.stringify(String(selector))}, ${Boolean(clear)})`;
}

const PAGE_INFO_EXPRESSION = `/* ahub:pageInfo */ (() => ({ url: String(location.href || ''), title: String(document.title || '') }))()`;

/**
 * Create a native zero-dependency Chrome DevTools Protocol browser manager.
 * Supports real isolated headless Chromium/Edge/Brave launch AND deterministic mockCdpWsUrl for tests.
 */
export function createBrowserCdpManager({
  idleTimeoutMs = 10 * 60_000,
  mockCdpWsUrl = null,
  findBinary = findBrowserBinary,
  commandTimeoutMs = 20_000,
  settleDelayMs = 120,
} = {}) {
  let child = null;
  let profileDir = '';
  let ws = null;
  let nextCmdId = 0;
  const pending = new Map(); // id -> { resolve, reject, timer, method }
  const loadWaiters = new Set();
  const consoleEntries = [];
  const networkErrors = [];
  const requestUrls = new Map(); // requestId -> url
  let viewport = { ...DEFAULT_VIEWPORT };
  let currentUrl = '';
  let currentTitle = '';
  let idleTimer = null;
  let connectPromise = null;
  let closingPromise = null;

  function isWsOpen() {
    return Boolean(ws && ws.readyState === globalThis.WebSocket.OPEN);
  }

  function clearIdleTimer() {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  }

  function touchIdleTimer() {
    clearIdleTimer();
    const timeout = Number(idleTimeoutMs);
    if (!Number.isFinite(timeout) || timeout <= 0) return;
    idleTimer = setTimeout(() => {
      void close().catch(() => {});
    }, timeout);
    idleTimer.unref?.();
  }

  function countConsoleErrors() {
    let count = 0;
    for (const entry of consoleEntries) {
      if (entry.level === 'error') count += 1;
    }
    return count;
  }

  function getRecentErrors(limit = 10) {
    const errs = [];
    for (let i = consoleEntries.length - 1; i >= 0 && errs.length < limit; i--) {
      if (consoleEntries[i].level === 'error') {
        errs.push({ ...consoleEntries[i], text: redactSecrets(consoleEntries[i].text) });
      }
    }
    return errs.reverse();
  }

  function rejectAllPending(reason) {
    for (const [id, item] of pending.entries()) {
      clearTimeout(item.timer);
      item.reject(statusError(502, `${reason} (${item.method})`));
      pending.delete(id);
    }
    for (const resolveLoad of loadWaiters) {
      resolveLoad(false);
    }
    loadWaiters.clear();
  }

  function handleCdpEvent(method, params = {}) {
    if (method === 'Runtime.consoleAPICalled') {
      const args = Array.isArray(params.args) ? params.args : [];
      const text = redactSecrets(args.map(formatRemoteArg).join(' ').trim().slice(0, 2000));
      pushRing(
        consoleEntries,
        {
          level: normalizeConsoleLevel(params.type),
          text,
          ts: nowIso(),
          source: 'console',
        },
        MAX_CONSOLE_ENTRIES,
      );
      return;
    }

    if (method === 'Log.entryAdded') {
      const entry = params.entry || {};
      const rawText = `${entry.text || ''}${entry.url ? ` (${entry.url})` : ''}`.trim().slice(0, 2000);
      pushRing(
        consoleEntries,
        {
          level: normalizeConsoleLevel(entry.level || 'info'),
          text: redactSecrets(rawText),
          ts: nowIso(),
          source: String(entry.source || 'log'),
        },
        MAX_CONSOLE_ENTRIES,
      );
      return;
    }

    if (method === 'Runtime.exceptionThrown') {
      const det = params.exceptionDetails || {};
      const rawText = String(det.exception?.description || det.text || 'Uncaught exception').trim().slice(0, 2000);
      pushRing(
        consoleEntries,
        {
          level: 'error',
          text: redactSecrets(rawText),
          ts: nowIso(),
          source: 'exception',
        },
        MAX_CONSOLE_ENTRIES,
      );
      return;
    }

    if (method === 'Network.requestWillBeSent') {
      const reqId = String(params.requestId || '');
      const reqUrl = String(params.request?.url || '').slice(0, 1000);
      if (reqId && reqUrl) {
        requestUrls.set(reqId, reqUrl);
        if (requestUrls.size > MAX_REQUEST_URLS) {
          const oldestKey = requestUrls.keys().next().value;
          if (oldestKey !== undefined) requestUrls.delete(oldestKey);
        }
      }
      return;
    }

    if (method === 'Network.loadingFailed') {
      const reqId = String(params.requestId || '');
      const url = redactSecrets(String(requestUrls.get(reqId) || params.url || '').slice(0, 1000));
      const errorText = redactSecrets(String(params.errorText || 'Network loading failed').slice(0, 500));
      pushRing(
        networkErrors,
        {
          url,
          status: 0,
          errorText,
          ts: nowIso(),
        },
        MAX_NETWORK_ERRORS,
      );
      return;
    }

    if (method === 'Network.responseReceived') {
      const resp = params.response || {};
      const status = Number(resp.status);
      if (Number.isFinite(status) && status >= 400) {
        const url = redactSecrets(String(resp.url || '').slice(0, 1000));
        const errorText = redactSecrets(String(resp.statusText || `HTTP ${status}`).slice(0, 500));
        pushRing(
          networkErrors,
          {
            url,
            status,
            errorText,
            ts: nowIso(),
          },
          MAX_NETWORK_ERRORS,
        );
      }
      return;
    }

    if (method === 'Page.loadEventFired') {
      for (const resolveLoad of loadWaiters) {
        resolveLoad(true);
      }
      loadWaiters.clear();
      return;
    }

    if (method === 'Page.frameNavigated') {
      if (!params.frame?.parentId && typeof params.frame?.url === 'string' && params.frame.url) {
        currentUrl = params.frame.url;
      }
    }
  }

  function sendCdp(method, params = {}) {
    if (!isWsOpen()) {
      return Promise.reject(statusError(503, 'Browser CDP session is not connected'));
    }
    return new Promise((resolve, reject) => {
      const id = ++nextCmdId;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(statusError(504, `CDP command '${method}' timed out`));
      }, commandTimeoutMs);
      timer.unref?.();
      pending.set(id, { resolve, reject, timer, method });
      try {
        ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        pending.delete(id);
        reject(statusError(502, `Failed to send CDP command '${method}': ${err?.message || err}`));
      }
    });
  }

  function openWebSocket(wsUrl) {
    const safeWsUrl = validateLoopbackWsUrl(wsUrl);
    return new Promise((resolve, reject) => {
      const socket = new globalThis.WebSocket(safeWsUrl);
      let settled = false;
      const connectTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          socket.close();
        } catch {
          /* ignore */
        }
        reject(statusError(504, 'Timed out connecting to browser CDP WebSocket'));
      }, Math.min(commandTimeoutMs, 10_000));
      connectTimer.unref?.();

      socket.addEventListener('open', () => {
        if (settled) return;
        settled = true;
        clearTimeout(connectTimer);
        ws = socket;
        resolve(socket);
      });

      socket.addEventListener('message', (event) => {
        let msg;
        try {
          const text = typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString('utf8');
          msg = JSON.parse(text);
        } catch {
          return;
        }
        if (!msg || typeof msg !== 'object') return;
        if (msg.id != null && pending.has(msg.id)) {
          const item = pending.get(msg.id);
          pending.delete(msg.id);
          clearTimeout(item.timer);
          if (msg.error) {
            item.reject(statusError(502, `CDP ${item.method} failed: ${msg.error.message || 'Unknown error'}`));
          } else {
            item.resolve(msg.result || {});
          }
          return;
        }
        if (typeof msg.method === 'string') {
          handleCdpEvent(msg.method, msg.params || {});
        }
      });

      socket.addEventListener('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(connectTimer);
          reject(statusError(502, `CDP WebSocket error: ${err?.message || 'connection failed'}`));
        }
      });

      socket.addEventListener('close', () => {
        if (!settled) {
          settled = true;
          clearTimeout(connectTimer);
          reject(statusError(502, 'CDP WebSocket closed before connecting'));
        }
        if (ws === socket) {
          ws = null;
          clearIdleTimer();
          rejectAllPending('Browser CDP WebSocket closed');
        }
      });
    });
  }

  async function waitForDevToolsWsUrl(debugPort, proc, stderrChunks, timeoutMs = 10_000) {
    const deadline = Date.now() + timeoutMs;
    const listUrl = `http://127.0.0.1:${debugPort}/json/list`;
    while (Date.now() < deadline) {
      if (proc && (proc.exitCode !== null || proc.signalCode !== null)) {
        const diag = redactSecrets(stderrChunks.join('').trim().slice(-400));
        throw statusError(502, `Browser exited before DevTools became ready${diag ? `: ${diag}` : ''}`);
      }
      try {
        const resp = await fetch(listUrl, { signal: AbortSignal.timeout(1500) });
        if (resp.ok) {
          const targets = await resp.json();
          if (Array.isArray(targets)) {
            const page = targets.find(
              (t) => t && t.type === 'page' && typeof t.webSocketDebuggerUrl === 'string' && t.webSocketDebuggerUrl,
            );
            if (page) {
              return validateLoopbackWsUrl(page.webSocketDebuggerUrl);
            }
          }
        }
      } catch {
        /* retry until deadline */
      }
      await delay(100);
    }
    throw statusError(504, 'Timed out waiting for headless browser DevTools endpoint');
  }

  async function ensureConnected(initialViewport = viewport) {
    if (isWsOpen()) return;
    if (connectPromise) return connectPromise;

    connectPromise = (async () => {
      let spawnedProc = null;
      let tempDir = '';
      try {
        let wsUrl;
        if (mockCdpWsUrl) {
          wsUrl = validateLoopbackWsUrl(mockCdpWsUrl);
        } else {
          const bin = findBinary();
          if (!bin || !bin.path) {
            throw statusError(
              503,
              'No supported Chromium/Chrome/Edge/Brave browser found. Install Chrome/Edge/Chromium or set AGENT_HUB_BROWSER_PATH.',
            );
          }
          const debugPort = await allocateFreePort();
          tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-cdp-'));
          const args = [
            '--headless=new',
            `--remote-debugging-port=${debugPort}`,
            '--remote-debugging-address=127.0.0.1',
            `--user-data-dir=${tempDir}`,
            '--no-first-run',
            '--no-default-browser-check',
            '--disable-background-networking',
            '--disable-sync',
            '--metrics-recording-only',
            '--disable-default-apps',
            '--disable-extensions',
            '--mute-audio',
            `--window-size=${initialViewport.width},${initialViewport.height}`,
            'about:blank',
          ];
          const stderrChunks = [];
          spawnedProc = spawn(bin.path, args, {
            shell: false,
            windowsHide: true,
            stdio: ['ignore', 'ignore', 'pipe'],
            detached: process.platform !== 'win32',
          });
          spawnedProc.stderr?.on('data', (chunk) => {
            if (stderrChunks.length < 20) stderrChunks.push(chunk.toString('utf8'));
          });
          spawnedProc.once('exit', () => {
            if (child === spawnedProc) {
              child = null;
            }
          });
          wsUrl = await waitForDevToolsWsUrl(debugPort, spawnedProc, stderrChunks);
          child = spawnedProc;
          profileDir = tempDir;
        }

        await openWebSocket(wsUrl);
        await sendCdp('Page.enable');
        await sendCdp('Runtime.enable');
        await sendCdp('Log.enable');
        await sendCdp('Network.enable');
        touchIdleTimer();
      } catch (err) {
        if (spawnedProc) {
          killTree(spawnedProc);
          if (child === spawnedProc) child = null;
        }
        if (tempDir) {
          try {
            fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
          } catch {
            /* ignore cleanup error */
          }
          if (profileDir === tempDir) profileDir = '';
        }
        throw err;
      } finally {
        connectPromise = null;
      }
    })();

    return connectPromise;
  }

  function requireRunning() {
    if (!isWsOpen()) {
      throw statusError(400, 'Browser is not running. Call open(url) first.');
    }
  }

  async function evaluateValue(expression) {
    const res = await sendCdp('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: false,
    });
    if (res?.exceptionDetails) {
      const msg = res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Evaluation error';
      throw statusError(502, `Page script failed: ${redactSecrets(String(msg).slice(0, 300))}`);
    }
    return res?.result?.value;
  }

  async function refreshPageInfo(fallbackUrl = '') {
    try {
      const info = await evaluateValue(PAGE_INFO_EXPRESSION);
      if (info && typeof info === 'object') {
        if (typeof info.url === 'string' && info.url) currentUrl = info.url;
        else if (fallbackUrl) currentUrl = fallbackUrl;
        currentTitle = typeof info.title === 'string' ? info.title : '';
        return;
      }
    } catch {
      /* keep fallback */
    }
    if (fallbackUrl) currentUrl = fallbackUrl;
  }

  function waitForLoadEvent(timeoutMs = 6000) {
    let finish;
    const promise = new Promise((resolve) => {
      let done = false;
      finish = (loaded) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        loadWaiters.delete(finish);
        resolve(loaded);
      };
      const timer = setTimeout(() => finish(false), timeoutMs);
      timer.unref?.();
      loadWaiters.add(finish);
    });
    return { promise, cancel: () => finish(false) };
  }

  function status() {
    const bin = findBinary();
    return {
      ok: true,
      available: Boolean(mockCdpWsUrl || bin),
      binaryName: bin?.name || (mockCdpWsUrl ? 'Mock CDP' : null),
      running: isWsOpen(),
      url: currentUrl,
      title: currentTitle,
      viewport: { ...viewport },
      consoleErrorCount: countConsoleErrors(),
      networkErrorCount: networkErrors.length,
    };
  }

  async function open({ url, viewport: reqViewport, width, height, allowRemote = false } = {}) {
    const safeUrl = validateBrowserUrl(url, { allowRemote: Boolean(allowRemote) });
    const nextWidth = clampInt(reqViewport?.width ?? width, 320, 1920, viewport.width || DEFAULT_VIEWPORT.width);
    const nextHeight = clampInt(reqViewport?.height ?? height, 320, 1200, viewport.height || DEFAULT_VIEWPORT.height);
    const nextViewport = { width: nextWidth, height: nextHeight };

    await ensureConnected(nextViewport);
    await sendCdp('Emulation.setDeviceMetricsOverride', {
      width: nextViewport.width,
      height: nextViewport.height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    viewport = nextViewport;

    const isSameDocHashNav = (() => {
      if (!currentUrl) return false;
      try {
        const prev = new URL(currentUrl);
        const next = new URL(safeUrl);
        return (
          prev.origin === next.origin &&
          prev.pathname === next.pathname &&
          prev.search === next.search &&
          prev.hash !== next.hash
        );
      } catch {
        return false;
      }
    })();

    const loadWait = waitForLoadEvent(Math.min(commandTimeoutMs, 8000));
    let navRes;
    try {
      navRes = await sendCdp('Page.navigate', { url: safeUrl });
    } catch (err) {
      loadWait.cancel();
      throw err;
    }
    if (navRes?.errorText) {
      loadWait.cancel();
      throw statusError(502, `Navigation failed: ${redactSecrets(String(navRes.errorText).slice(0, 300))}`);
    }
    if (isSameDocHashNav) {
      loadWait.cancel();
    } else {
      await loadWait.promise;
    }
    if (settleDelayMs > 0) await delay(settleDelayMs);
    await refreshPageInfo(safeUrl);
    touchIdleTimer();

    return {
      ok: true,
      url: currentUrl,
      title: currentTitle,
      viewport: { ...viewport },
      console_error_count: countConsoleErrors(),
      network_error_count: networkErrors.length,
    };
  }

  async function snapshot({ maxNodes = 80 } = {}) {
    requireRunning();
    const capped = clampInt(maxNodes, 1, 250, 80);
    const evaluated = (await evaluateValue(buildSnapshotExpression(capped))) || {};
    if (typeof evaluated.url === 'string' && evaluated.url) currentUrl = evaluated.url;
    if (typeof evaluated.title === 'string') currentTitle = evaluated.title;
    const nodes = Array.isArray(evaluated.nodes) ? evaluated.nodes.slice(0, capped) : [];
    const text = String(evaluated.text || '').slice(0, 6000);
    touchIdleTimer();
    return {
      ok: true,
      url: currentUrl,
      title: currentTitle,
      viewport: { ...viewport },
      node_count: nodes.length,
      nodes,
      text,
      console_error_count: countConsoleErrors(),
      network_error_count: networkErrors.length,
      recent_errors: getRecentErrors(10),
    };
  }

  async function inspectAt({ x, y } = {}) {
    requireRunning();
    const nx = Number(x);
    const ny = Number(y);
    if (!Number.isFinite(nx) || !Number.isFinite(ny) || nx < 0 || ny < 0 || nx > viewport.width || ny > viewport.height) {
      throw statusError(400, `Coordinates (${x}, ${y}) must be finite numbers within viewport ${viewport.width}x${viewport.height}`);
    }

    const rawEl = await evaluateValue(buildInspectAtExpression(nx, ny));
    const element = rawEl && typeof rawEl === 'object' ? rawEl : { found: false };
    let cropBase64 = null;
    let cropDataUrl = null;

    if (
      element.found &&
      element.rect &&
      Number(element.rect.width) > 0 &&
      Number(element.rect.height) > 0
    ) {
      const pad = 24;
      const cx = Math.max(0, Math.floor(Number(element.rect.x) - pad));
      const cy = Math.max(0, Math.floor(Number(element.rect.y) - pad));
      const right = Math.min(viewport.width, Math.ceil(Number(element.rect.x) + Number(element.rect.width) + pad));
      const bottom = Math.min(viewport.height, Math.ceil(Number(element.rect.y) + Number(element.rect.height) + pad));
      const cw = Math.max(1, right - cx);
      const ch = Math.max(1, bottom - cy);
      const shot = await sendCdp('Page.captureScreenshot', {
        format: 'png',
        clip: { x: cx, y: cy, width: cw, height: ch, scale: 1 },
      });
      if (typeof shot?.data === 'string' && shot.data) {
        cropBase64 = shot.data;
        cropDataUrl = `data:image/png;base64,${cropBase64}`;
      }
    }

    touchIdleTimer();
    return {
      ok: true,
      x: nx,
      y: ny,
      element,
      cropBase64,
      cropDataUrl,
      consoleErrors: getRecentErrors(10),
    };
  }

  async function click({ selector, x, y } = {}) {
    requireRunning();
    const hasSelector = typeof selector === 'string' && selector.trim().length > 0;
    let cx;
    let cy;
    let clicked;

    if (hasSelector) {
      const cleanSel = selector.trim();
      const target = await evaluateValue(buildClickTargetExpression(cleanSel));
      if (!target || !target.found || !Number.isFinite(Number(target.x)) || !Number.isFinite(Number(target.y))) {
        throw statusError(404, `Element not found for selector '${cleanSel}'`);
      }
      cx = Number(target.x);
      cy = Number(target.y);
      clicked = cleanSel;
    } else {
      const nx = Number(x);
      const ny = Number(y);
      if (!Number.isFinite(nx) || !Number.isFinite(ny) || nx < 0 || ny < 0 || nx > viewport.width || ny > viewport.height) {
        throw statusError(400, 'click requires a selector or finite (x, y) coordinates within the viewport');
      }
      cx = nx;
      cy = ny;
      clicked = `(${Math.round(cx)}, ${Math.round(cy)})`;
    }

    await sendCdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cx, y: cy, button: 'none', clickCount: 0 });
    await sendCdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', clickCount: 1 });
    await sendCdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'left', clickCount: 1 });
    if (settleDelayMs > 0) await delay(settleDelayMs);
    await refreshPageInfo();
    touchIdleTimer();

    return {
      ok: true,
      clicked,
      x: Math.round(cx),
      y: Math.round(cy),
      url: currentUrl,
      title: currentTitle,
      console_error_count: countConsoleErrors(),
    };
  }

  async function type({ selector, text = '', clear = false, submit = false } = {}) {
    requireRunning();
    const cleanSel = typeof selector === 'string' ? selector.trim() : '';
    if (!cleanSel) {
      throw statusError(400, 'selector is required for type');
    }
    const strText = String(text ?? '');
    const target = await evaluateValue(buildTypeTargetExpression(cleanSel, Boolean(clear)));
    if (!target || !target.found) {
      throw statusError(404, `Element not found for selector '${cleanSel}'`);
    }
    if (strText.length > 0) {
      await sendCdp('Input.insertText', { text: strText });
    }
    if (submit) {
      await sendCdp('Input.dispatchKeyEvent', {
        type: 'keyDown',
        key: 'Enter',
        code: 'Enter',
        windowsVirtualKeyCode: 13,
        nativeVirtualKeyCode: 13,
        text: '\r',
      });
      await sendCdp('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: 'Enter',
        code: 'Enter',
        windowsVirtualKeyCode: 13,
        nativeVirtualKeyCode: 13,
      });
    }
    if (settleDelayMs > 0) await delay(settleDelayMs);
    await refreshPageInfo();
    touchIdleTimer();

    return {
      ok: true,
      selector: cleanSel,
      typedLength: strText.length,
      submitted: Boolean(submit),
      url: currentUrl,
      title: currentTitle,
    };
  }

  async function screenshot({ fullPage = false, clip = null } = {}) {
    requireRunning();
    const params = { format: 'png' };
    if (fullPage) {
      params.captureBeyondViewport = true;
    }
    if (clip && typeof clip === 'object') {
      const cx = Number(clip.x);
      const cy = Number(clip.y);
      const cw = Number(clip.width);
      const ch = Number(clip.height);
      const scale = Number.isFinite(Number(clip.scale)) && Number(clip.scale) > 0 ? Number(clip.scale) : 1;
      if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(cw) || !Number.isFinite(ch) || cw <= 0 || ch <= 0) {
        throw statusError(400, 'Invalid screenshot clip dimensions');
      }
      params.clip = { x: cx, y: cy, width: cw, height: ch, scale };
    }
    const res = await sendCdp('Page.captureScreenshot', params);
    const base64 = typeof res?.data === 'string' ? res.data : '';
    if (!base64) {
      throw statusError(502, 'Browser returned empty screenshot data');
    }
    const bytes = Buffer.from(base64, 'base64').length;
    touchIdleTimer();

    return {
      ok: true,
      mimeType: 'image/png',
      base64,
      dataUrl: `data:image/png;base64,${base64}`,
      bytes,
      url: currentUrl,
      title: currentTitle,
      viewport: { ...viewport },
    };
  }

  function consoleLogs({ limit = 50, level = 'all', clear = false } = {}) {
    const cappedLimit = clampInt(limit, 1, MAX_CONSOLE_ENTRIES, 50);
    const rawLevel = String(level || 'all').trim().toLowerCase();
    const normLevel = rawLevel === 'warning' ? 'warn' : rawLevel || 'all';
    const filtered =
      normLevel === 'all'
        ? consoleEntries
        : consoleEntries.filter((entry) => entry.level === normLevel);
    const entries = filtered.slice(-cappedLimit).map((entry) => ({
      level: entry.level,
      text: redactSecrets(entry.text),
      ts: entry.ts,
      source: entry.source,
    }));
    const netErrors = networkErrors.map((err) => ({
      url: redactSecrets(err.url),
      status: err.status,
      errorText: redactSecrets(err.errorText),
      ts: err.ts,
    }));

    if (clear) {
      consoleEntries.length = 0;
      networkErrors.length = 0;
      requestUrls.clear();
    }

    return {
      ok: true,
      count: entries.length,
      entries,
      network_errors: netErrors,
    };
  }

  async function close() {
    if (closingPromise) return closingPromise;
    closingPromise = (async () => {
      clearIdleTimer();
      rejectAllPending('Browser session closed');

      const activeWs = ws;
      ws = null;
      if (activeWs) {
        try {
          activeWs.close();
        } catch {
          /* ignore */
        }
      }

      const activeChild = child;
      child = null;
      if (activeChild && activeChild.exitCode === null && activeChild.signalCode === null) {
        const exited = new Promise((resolve) => {
          const timer = setTimeout(resolve, 600);
          timer.unref?.();
          activeChild.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
        });
        killTree(activeChild);
        await exited;
      }

      const activeDir = profileDir;
      profileDir = '';
      if (activeDir) {
        try {
          fs.rmSync(activeDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
        } catch {
          /* ignore cleanup error */
        }
      }

      currentUrl = '';
      currentTitle = '';
      consoleEntries.length = 0;
      networkErrors.length = 0;
      requestUrls.clear();
      return { ok: true, closed: true };
    })();

    try {
      return await closingPromise;
    } finally {
      closingPromise = null;
    }
  }

  return {
    status,
    open,
    snapshot,
    inspectAt,
    click,
    type,
    screenshot,
    console: consoleLogs,
    close,
  };
}
