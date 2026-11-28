import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_ALIASES, normalizeAgent, normalizeChannel, nowIso } from './config.mjs';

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
    for (const rawTarget of targets) {
      const target = normalizeAgent(rawTarget, this.aliases);
      if (!this.isWakeable(target)) continue;
      if (this.db.isAgentRemoved?.(target)) continue;
      if (this.db.getAgentExcludedChannels?.(target)?.has(message.channel)) continue;
      if (!forceWake && activeWaiters.has(target)) continue;

      const targetDir = path.join(inboxRoot, target);
      try {
        fs.mkdirSync(targetDir, { recursive: true });
      } catch {
        continue;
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
    const body = JSON.stringify({ event: eventType, ts: nowIso(), data: payload });
    const headers = {
      'Content-Type': 'application/json',
      'User-Agent': 'agent-hub-webhook/2.0',
    };
    if (this.webhook.secret) {
      const sig = crypto.createHmac('sha256', this.webhook.secret).update(body).digest('hex');
      headers['X-Hub-Signature-256'] = `sha256=${sig}`;
    }
    // Fire-and-forget with tight timeout; never blocks local message posting
    fetch(this.webhook.url, {
      method: 'POST',
      headers,
      body,
      signal: AbortSignal.timeout(4000),
    }).catch(() => {});
  }
}
