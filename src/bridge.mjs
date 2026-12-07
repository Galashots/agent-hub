import crypto from 'node:crypto';
import dns from 'node:dns';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { DEFAULT_ALIASES, normalizeAgent, normalizeChannel, nowIso } from './config.mjs';
import { assertResolvedHostSafe, isLoopbackHostname, isPrivateOrReservedIp, validateWebhookUrl } from './notify.mjs';
import { redactSecrets } from './runners/schema.mjs';

export const TELEGRAM_TOKEN_KEY = 'telegram.bot_token';
const DEFAULT_TELEGRAM_API_BASE = 'https://api.telegram.org';
const TELEGRAM_BOT_TOKEN_RE = /^\d{5,15}:[A-Za-z0-9_-]{20,64}$/;
const ALLOWED_TELEGRAM_METHODS = new Map([
  ['getMe', 'getMe'],
  ['sendMessage', 'sendMessage'],
  ['getUpdates', 'getUpdates'],
]);

function stripTrailingSlashes(raw) {
  const s = String(raw || '');
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 47) end -= 1;
  return end === s.length ? s : s.slice(0, end);
}

function validateTelegramBotToken(raw) {
  const tok = String(raw || '').trim();
  if (!tok) throw new Error('Telegram bot token is not configured');
  if (!TELEGRAM_BOT_TOKEN_RE.test(tok)) {
    throw new Error('Telegram bot token has invalid format');
  }
  return tok;
}

function resolveTelegramApiBase(rawBase) {
  const candidate = stripTrailingSlashes(rawBase || DEFAULT_TELEGRAM_API_BASE);
  if (!candidate || candidate === DEFAULT_TELEGRAM_API_BASE) {
    return DEFAULT_TELEGRAM_API_BASE;
  }
  const safe = validateWebhookUrl(candidate);
  const parsed = new URL(safe);
  if (parsed.protocol !== 'https:') {
    throw new Error('Telegram API base URL must use https://');
  }
  return stripTrailingSlashes(`${parsed.origin}${parsed.pathname}`);
}

function sanitizeTelegramError(err) {
  const rawMsg = typeof err?.message === 'string' && err.message ? err.message : 'Telegram request failed';
  return redactSecrets(rawMsg)
    .replace(/\/bot[^/\s]+/gi, '/bot[redacted]')
    .slice(0, 240);
}

function slug(s) {
  return String(s || 'msg')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 44) || 'msg';
}

export function parseBusMarkdown(raw, filename = 'message.md', aliases = DEFAULT_ALIASES) {
  const normalized = String(raw || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const meta = {};
  let body = normalized;
  const fmMatch = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(normalized);
  if (fmMatch) {
    const fm = fmMatch[1];
    body = normalized.slice(fmMatch[0].length).trim();
    for (const line of fm.split('\n')) {
      const idx = line.indexOf(':');
      if (idx > 0) {
        const k = line.slice(0, idx).trim().toLowerCase();
        const v = line.slice(idx + 1).trim().replace(/^['"]|['"]$/g, '');
        meta[k] = v;
      }
    }
  }
  return {
    to: normalizeAgent(meta.to || '', aliases),
    from: normalizeAgent(meta.from || '', aliases),
    subject: meta.subject || filename.replace(/\.md$/i, ''),
    channel: meta.hub_channel ? normalizeChannel(meta.hub_channel) : null,
    sent_utc: meta.sent_utc || null,
    hub_origin: meta.hub_origin === 'true',
    body: body || normalized.trim(),
  };
}

/**
 * Optional bidirectional filesystem mailbox bridge + optional webhook notifier.
 * Strictly opt-in: disabled unless a bridge directory (or webhook URL) is configured.
 */
export class AgentBusBridge {
  constructor(db, onImportedMessage, options = {}) {
    this.db = db;
    this.onImportedMessage = onImportedMessage;
    this.aliases = options.aliases || DEFAULT_ALIASES;
    this.defaultHuman = options.defaultHuman || 'human';
    this.busDir = options.busDir || '';
    this.enabled = Boolean(options.enabled && this.busDir);
    this.pollMs = Math.max(500, Number(options.pollMs || 2500));
    this.cliCommand = options.cliCommand || 'agent-hub';
    this.wakeableAgents = options.wakeableAgents ? new Set(options.wakeableAgents) : null;
    this.routingRules = (options.routingRules || [])
      .map((r) => {
        try {
          return r?.pattern && r?.channel
            ? { regex: new RegExp(r.pattern, 'i'), channel: normalizeChannel(r.channel) }
            : null;
        } catch {
          return null;
        }
      })
      .filter(Boolean);
    this.webhook = options.webhook || { url: '', secret: '', events: [] };
    this.fetchImpl = options.fetchImpl || null;
    this.timer = null;
    this.activeWaitersFn = options.getActiveWaiters || (() => new Set());
  }

  inferChannel(subject, body, explicitChannel = null) {
    if (explicitChannel) return normalizeChannel(explicitChannel);
    const hay = `${subject || ''}\n${body || ''}`;
    for (const rule of this.routingRules) {
      if (rule.regex.test(hay)) return rule.channel;
    }
    return 'general';
  }

  isWakeable(agentId) {
    if (!agentId || agentId === 'system' || agentId === this.defaultHuman) return false;
    if (this.wakeableAgents) return this.wakeableAgents.has(agentId);
    return true;
  }

  start() {
    if (!this.enabled) return;
    if (!fs.existsSync(this.busDir)) return;
    this.scanInboxes({ initial: true });
    this.timer = setInterval(() => {
      try {
        this.scanInboxes({ initial: false });
      } catch {
        // non-fatal background poll error
      }
    }, this.pollMs);
    if (this.timer.unref) this.timer.unref();
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  scanInboxes({ initial = false } = {}) {
    if (!this.enabled || !this.busDir) return 0;
    const inboxRoot = path.join(this.busDir, 'inbox');
    if (!fs.existsSync(inboxRoot)) return 0;
    let imported = 0;

    let agentDirs = [];
    try {
      agentDirs = fs.readdirSync(inboxRoot, { withFileTypes: true }).filter((d) => d.isDirectory());
    } catch {
      return 0;
    }

    for (const dir of agentDirs) {
      const targetAgent = normalizeAgent(dir.name, this.aliases);
      const dirPath = path.join(inboxRoot, dir.name);
      let files = [];
      try {
        files = fs
          .readdirSync(dirPath)
          .filter((f) => f.endsWith('.md') && !f.endsWith('.partial'))
          .sort();
      } catch {
        continue;
      }

      if (initial && files.length > 8) {
        for (const oldFile of files.slice(0, -8)) {
          this.db.recordBridgeFile(`inbox/${dir.name}/${oldFile}`, 'skipped', null);
        }
      }
      const slice = initial ? files.slice(-8) : files;
      for (const file of slice) {
        const key = `inbox/${dir.name}/${file}`;
        if (this.db.hasBridgeFile(key)) continue;

        const fullPath = path.join(dirPath, file);
        let raw;
        try {
          raw = fs.readFileSync(fullPath, 'utf8');
        } catch {
          continue;
        }
        const parsed = parseBusMarkdown(raw, file, this.aliases);
        if (parsed.hub_origin) {
          this.db.recordBridgeFile(key, 'outbound', null);
          continue;
        }

        const recipient = parsed.to || targetAgent;
        const sender = parsed.from || 'system';
        const channel = this.inferChannel(parsed.subject, parsed.body, parsed.channel);

        const msg = this.db.postMessage({
          channel,
          sender,
          to: recipient ? [recipient] : [],
          kind: 'bus-import',
          subject: parsed.subject,
          body: parsed.body,
          meta: {
            source: 'agent-bus',
            bus_file: fullPath,
          },
          created_at: parsed.sent_utc || undefined,
        });
        this.db.recordBridgeFile(key, 'inbound', msg.seq);
        imported += 1;
        if (this.onImportedMessage) {
          this.onImportedMessage(msg, { initial });
        }
      }
    }
    return imported;
  }

  emitWakeFiles(message, { forceWake = false } = {}) {
    if (!this.enabled || !this.busDir) return [];
    const inboxRoot = path.join(this.busDir, 'inbox');
    if (!fs.existsSync(inboxRoot)) return [];

    const activeWaiters = this.activeWaitersFn();
    const targets = new Set([...(message.mentions || []), ...(message.to || [])]);
    targets.delete(message.sender);

    const delivered = [];
    let screenshots = null;
    const chRow = this.db.getChannel?.(message.channel);
    const workspaceId = chRow?.workspace_id || 'default';
    const isBroadcastAll = Boolean(message.meta?.mention_all);
    for (const rawTarget of targets) {
      const target = normalizeAgent(rawTarget, this.aliases);
      if (!this.isWakeable(target)) continue;
      if (this.db.isAgentRemoved?.(target)) continue;
      if (this.db.getAgentExcludedChannels?.(target)?.has(message.channel)) continue;
      if (
        typeof this.db.isAgentAllowedInChannel === 'function' &&
        !this.db.isAgentAllowedInChannel(message.channel, target, { workspaceId, isBroadcastAll })
      ) {
        continue;
      }
      if (!forceWake && activeWaiters.has(target)) continue;

      const targetDir = path.join(inboxRoot, target);
      try {
        fs.mkdirSync(targetDir, { recursive: true });
      } catch {
        continue;
      }

      if (screenshots === null) {
        screenshots = message.meta?.screenshot
          ? this.db.getScreenshotMetadataForSeqs([message.seq]).get(message.seq) || []
          : [];
      }

      const tsCompact = nowIso().replace(/[-:]/g, '');
      const subjectLine = message.subject
        ? `[#${message.channel} #${message.seq}] ${message.subject}`
        : `[#${message.channel} #${message.seq}] from ${message.sender}`;
      const filename = `${tsCompact}-from-${message.sender}-hub-${message.seq}-${slug(message.subject || message.channel)}.md`;
      const finalPath = path.join(targetDir, filename);
      const tmpPath = `${finalPath}.partial`;

      const lines = [
        '---',
        `to: ${target}`,
        `from: ${message.sender}`,
        `subject: ${subjectLine}`,
        `sent_utc: ${message.created_at}`,
        'hub_origin: true',
        `hub_seq: ${message.seq}`,
        `hub_channel: ${message.channel}`,
        ...(screenshots.length ? [`screenshots: ${JSON.stringify(screenshots)}`] : []),
        '---',
        '',
        message.body,
        '',
      ];
      if (message.files?.length) {
        lines.push('Files:', ...message.files.map((f) => `- ${f}`), '');
      }
      lines.push(
        '---',
        `Reply in Agent Hub channel #${message.channel} (reply_to: ${message.seq}) via MCP tool \`hub_post\` or CLI:`,
        `\`${this.cliCommand} post ${message.channel} --from ${target} --reply-to ${message.seq} --to ${message.sender} "your reply"\``,
      );

      // Record BEFORE atomic rename so inbound scanner never re-imports our own wake file
      this.db.recordBridgeFile(`inbox/${target}/${filename}`, 'outbound', message.seq);
      try {
        fs.writeFileSync(tmpPath, `${lines.join('\n')}\n`, 'utf8');
        fs.renameSync(tmpPath, finalPath);
        delivered.push({ agent: target, file: finalPath });
      } catch {
        try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
      }
    }
    return delivered;
  }

  dispatchWebhook(eventType, payload) {
    if (!this.webhook?.url) return;
    if (this.webhook.events?.length && !this.webhook.events.includes(eventType) && !this.webhook.events.includes('*')) {
      return;
    }
    let safeUrl;
    try {
      safeUrl = validateWebhookUrl(this.webhook.url);
    } catch {
      return;
    }
    const rawBody = JSON.stringify({ event: eventType, ts: nowIso(), data: payload });
    const body = redactSecrets(rawBody);
    const headers = {
      'Content-Type': 'application/json',
      'User-Agent': 'agent-hub-webhook/3.0',
    };
    if (this.webhook.secret) {
      const sig = crypto.createHmac('sha256', this.webhook.secret).update(body).digest('hex');
      headers['X-Hub-Signature-256'] = `sha256=${sig}`;
    }
    const doFetch = this.fetchImpl || globalThis.fetch;
    // Fire-and-forget with DNS-rebinding SSRF check, redirect: 'error', secret redaction, and tight timeout
    void (async () => {
      try {
        if (!this.fetchImpl) {
          const parsed = new URL(safeUrl);
          const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
          if (!isLoopbackHostname(host) && !net.isIP(host)) {
            const records = await dns.promises.lookup(host, { all: true });
            for (const rec of records || []) {
              if (isPrivateOrReservedIp(rec.address)) return;
            }
          }
        }
        await doFetch(safeUrl, {
          method: 'POST',
          headers,
          body,
          redirect: 'error',
          signal: AbortSignal.timeout(4000),
        });
      } catch {
        /* never block local message posting */
      }
    })();
  }
}

/**
 * Opt-in zero-dependency Telegram Bot Long-Polling Bridge (`getUpdates` + `sendMessage`).
 * Strictly OFF by default. Enforces explicit `allowed_chat_ids` allowlist and never logs bot tokens.
 */
export class TelegramBridge {
  constructor({
    db,
    secretKeychain,
    postAndBroadcast,
    defaultHuman = 'human',
    hubName = 'Agent Hub',
    apiBaseUrl = DEFAULT_TELEGRAM_API_BASE,
    fetchImpl = null,
    onStatus = () => {},
  } = {}) {
    this.db = db;
    this.secretKeychain = secretKeychain;
    this.postAndBroadcast = postAndBroadcast;
    this.defaultHuman = defaultHuman;
    this.hubName = hubName;
    this.apiBaseUrl = resolveTelegramApiBase(apiBaseUrl);
    this.fetchImpl = fetchImpl || null;
    this.onStatus = onStatus;

    this.running = false;
    this.stopped = false;
    this.loopGen = 0;
    this.pollAbort = null;
    this.retryTimer = null;
    this.retryResolve = null;
    this.lastError = '';
    this.lastPollAt = null;
    this.botUsername = '';
    this.inboundCount = 0;
    this.outboundCount = 0;
  }

  async #readToken() {
    if (!this.secretKeychain) return '';
    try {
      if (typeof this.secretKeychain.getAsync === 'function') {
        return (await this.secretKeychain.getAsync(TELEGRAM_TOKEN_KEY)) || '';
      }
      return this.secretKeychain.get(TELEGRAM_TOKEN_KEY) || '';
    } catch {
      return '';
    }
  }

  async #callApi(botToken, method, body = null, { timeoutMs = 15000, signal = null } = {}) {
    const validToken = validateTelegramBotToken(botToken);
    const safeMethod = ALLOWED_TELEGRAM_METHODS.get(String(method || ''));
    if (!safeMethod) throw new Error(`Unsupported Telegram API method: ${method}`);
    const originBase = this.apiBaseUrl === DEFAULT_TELEGRAM_API_BASE ? DEFAULT_TELEGRAM_API_BASE : resolveTelegramApiBase(this.apiBaseUrl);
    const url = `${originBase}/bot${encodeURIComponent(validToken)}/${safeMethod}`;
    validateWebhookUrl(url);
    if (!this.fetchImpl) {
      await assertResolvedHostSafe(url);
    }
    const doFetch = this.fetchImpl || globalThis.fetch;
    const timeoutSig = AbortSignal.timeout(timeoutMs);
    const combinedSignal = signal ? AbortSignal.any([signal, timeoutSig]) : timeoutSig;
    const res = await doFetch(url, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json; charset=utf-8' } : {},
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal: combinedSignal,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) {
      throw new Error(data?.description || `Telegram API HTTP ${res.status}`);
    }
    return data.result;
  }

  async sendMessage(chatId, text, { tokenOverride = '' } = {}) {
    const botToken = tokenOverride || (await this.#readToken());
    const safeText = redactSecrets(String(text || '').trim()).slice(0, 4000);
    if (!safeText) return { ok: false, error: 'Message text is empty' };
    try {
      const result = await this.#callApi(
        botToken,
        'sendMessage',
        {
          chat_id: String(chatId),
          text: safeText,
          disable_web_page_preview: true,
        },
        { timeoutMs: 8000 },
      );
      this.outboundCount += 1;
      return { ok: true, message_id: result?.message_id ?? null };
    } catch (err) {
      return { ok: false, error: sanitizeTelegramError(err) };
    }
  }

  async testConnection({ token = '', chatId = '' } = {}) {
    const effectiveToken = String(token || '').trim() || (await this.#readToken());
    if (!effectiveToken) {
      return { ok: false, error: 'Telegram bot token is required' };
    }
    try {
      const me = await this.#callApi(effectiveToken, 'getMe', null, { timeoutMs: 8000 });
      this.botUsername = me?.username || '';
      let sent = false;
      const targetChat = String(chatId || '').trim() || this.db?.getTelegramConfig?.()?.allowed_chat_ids?.[0] || '';
      if (targetChat) {
        const sendRes = await this.sendMessage(
          targetChat,
          'Agent Hub Telegram bridge is connected.',
          { tokenOverride: effectiveToken },
        );
        if (!sendRes.ok) return { ok: false, bot: { id: me?.id, username: me?.username || '' }, error: sendRes.error };
        sent = true;
      }
      return {
        ok: true,
        bot: { id: me?.id ?? null, username: me?.username || '', first_name: me?.first_name || '' },
        sent,
      };
    } catch (err) {
      return { ok: false, error: sanitizeTelegramError(err) };
    }
  }

  async processUpdates(updates = []) {
    if (!Array.isArray(updates) || !updates.length) return { processed: 0, ignored: 0 };
    const cfg = this.db.getTelegramConfig();
    const allowSet = new Set(cfg.allowed_chat_ids || []);
    let maxUpdateId = cfg.last_update_id || 0;
    let processed = 0;
    let ignored = 0;

    for (const upd of updates) {
      const uid = Number(upd?.update_id);
      if (Number.isInteger(uid) && uid > maxUpdateId) maxUpdateId = uid;
      const msg = upd?.message || upd?.edited_message;
      const rawText = typeof msg?.text === 'string' ? msg.text.trim() : '';
      const chatId = msg?.chat?.id != null ? String(msg.chat.id) : '';
      if (!rawText || !chatId) {
        ignored += 1;
        continue;
      }
      // Strict owner allowlist: drop unauthorized chats completely
      if (!allowSet.size || !allowSet.has(chatId)) {
        ignored += 1;
        continue;
      }

      let channel = cfg.default_channel || 'general';
      let body = rawText;
      const chMatch = /^#([a-z0-9_-]{1,48})\s+([\s\S]+)$/i.exec(body);
      if (chMatch) {
        channel = normalizeChannel(chMatch[1]);
        body = chMatch[2].trim();
      }
      if (cfg.default_agent && !/(?:^|\s)@[a-zA-Z]/.test(body)) {
        body = `@${cfg.default_agent} ${body}`;
      }
      const fromLabel = msg?.from?.username || msg?.from?.first_name || 'telegram';
      this.postAndBroadcast({
        channel,
        sender: this.defaultHuman,
        kind: 'chat',
        body,
        meta: {
          actor: 'human',
          source: 'telegram',
          telegram_chat_id: chatId,
          telegram_message_id: msg?.message_id ?? null,
          telegram_from: String(fromLabel).slice(0, 64),
        },
        wake: true,
        client: 'telegram',
      });
      processed += 1;
      this.inboundCount += 1;
    }

    if (maxUpdateId > (cfg.last_update_id || 0)) {
      this.db.saveTelegramConfig({ last_update_id: maxUpdateId });
    }
    return { processed, ignored, last_update_id: maxUpdateId };
  }

  async notifyMessage(message) {
    if (!message || message.meta?.source === 'telegram') return;
    const cfg = this.db?.getTelegramConfig?.();
    if (!cfg?.enabled || !cfg.allowed_chat_ids?.length) return;
    if (message.sender === this.defaultHuman && !message.meta?.automation_id) return;
    const botToken = await this.#readToken();
    if (!botToken) return;
    const header = message.subject ? `[#${message.channel}] @${message.sender} — ${message.subject}` : `[#${message.channel}] @${message.sender}`;
    const text = `${header}\n\n${message.body || ''}`;
    for (const chatId of cfg.allowed_chat_ids) {
      await this.sendMessage(chatId, text, { tokenOverride: botToken }).catch(() => {});
    }
  }

  async #pollLoop(gen) {
    this.running = true;
    try {
      while (!this.stopped && gen === this.loopGen) {
        const cfg = this.db?.getTelegramConfig?.();
        if (!cfg?.enabled) break;
        const botToken = await this.#readToken();
        if (this.stopped || gen !== this.loopGen) break;
        if (!botToken) {
          this.lastError = 'Telegram bot token missing from keychain';
          break;
        }
        const ac = new AbortController();
        this.pollAbort = ac;
        try {
          const timeoutSec = Math.max(5, Math.min(50, Number(cfg.poll_timeout_sec) || 25));
          const offset = cfg.last_update_id > 0 ? cfg.last_update_id + 1 : undefined;
          const updates = await this.#callApi(
            botToken,
            'getUpdates',
            {
              ...(offset ? { offset } : {}),
              timeout: timeoutSec,
              allowed_updates: ['message'],
            },
            { timeoutMs: (timeoutSec + 10) * 1000, signal: ac.signal },
          );
          if (this.stopped || gen !== this.loopGen) break;
          this.lastPollAt = nowIso();
          this.lastError = '';
          await this.processUpdates(updates);
        } catch (err) {
          if (this.stopped || gen !== this.loopGen || ac.signal.aborted) break;
          this.lastError = sanitizeTelegramError(err);
          await new Promise((resolve) => {
            this.retryResolve = resolve;
            this.retryTimer = setTimeout(() => {
              this.retryTimer = null;
              this.retryResolve = null;
              resolve();
            }, 4000);
            this.retryTimer.unref?.();
          });
        } finally {
          if (this.pollAbort === ac) this.pollAbort = null;
        }
      }
    } finally {
      if (gen === this.loopGen) {
        this.running = false;
      }
    }
  }

  start() {
    const cfg = this.db?.getTelegramConfig?.();
    if (!cfg?.enabled) return false;
    if (this.running && !this.stopped) return true;
    this.stopped = false;
    const gen = ++this.loopGen;
    this.#pollLoop(gen).catch(() => {});
    return true;
  }

  stop() {
    this.stopped = true;
    this.loopGen += 1;
    this.running = false;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.retryResolve) {
      const resolve = this.retryResolve;
      this.retryResolve = null;
      resolve();
    }
    if (this.pollAbort) {
      try {
        this.pollAbort.abort();
      } catch {
        /* ignore */
      }
      this.pollAbort = null;
    }
  }

  reload() {
    this.stop();
    const cfg = this.db?.getTelegramConfig?.();
    if (cfg?.enabled) {
      this.start();
    }
  }

  getStatus() {
    const cfg = this.db?.getTelegramConfig?.() || { enabled: false, allowed_chat_ids: [], default_channel: 'general' };
    return {
      enabled: Boolean(cfg.enabled),
      running: Boolean(this.running && !this.stopped),
      bot_username: this.botUsername || null,
      allowed_chat_ids: cfg.allowed_chat_ids || [],
      allowedChatIds: cfg.allowed_chat_ids || [],
      default_channel: cfg.default_channel || 'general',
      channel: cfg.default_channel || 'general',
      default_agent: cfg.default_agent || '',
      has_token: Boolean(cfg.has_token_hint),
      last_poll_at: this.lastPollAt,
      last_error: this.lastError || null,
      inbound_count: this.inboundCount,
      outbound_count: this.outboundCount,
    };
  }
}
