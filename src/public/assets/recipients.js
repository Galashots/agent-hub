// "Will notify" preview: who a draft will reach, computed with the same rules the server uses
// (extractMentions + RunnerManager.onMessage): exact handle wins, @role -> least-busy instance,
// @role* -> every instance, @role#instance / @role#ins_uid -> that instance only, unknown -> nobody.
import { escHtml } from './markdown.js';

const PROVIDER_LABEL = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity', 'openai-compat': 'BYO' };

function lev(a, b) {
  if (a === b) return 0;
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return dp[a.length][b.length];
}

function closest(name, candidates) {
  let best = null;
  let bestD = Infinity;
  for (const c of candidates) {
    const d = c.startsWith(name) || name.startsWith(c) ? 1 : lev(name, c);
    if (d < bestD) {
      best = c;
      bestD = d;
    }
  }
  return bestD <= 2 ? best : null;
}

export function describeParticipant(agent) {
  if (!agent) return { kind: 'unknown', label: '' };
  if (agent.metadata?.managed) {
    return { kind: 'managed', label: `${PROVIDER_LABEL[agent.metadata.provider] || 'Agent'} · Managed` };
  }
  return { kind: 'external', label: agent.client ? `External · ${agent.client}` : 'External' };
}

/**
 * @returns {{ recipients: Array<{id,name,kind,label,via}>, problems: Array<{token,message,fix}>, everyone: boolean }}
 */
export function resolveRecipients(text, { agents = [], managed = {}, aliases = {}, defaultHuman = 'human', sender = '', channel = 'general' }) {
  const byId = new Map(agents.map((a) => [a.id, a]));
  const uidToId = new Map();
  for (const a of agents) if (a.metadata?.instance_uid) uidToId.set(String(a.metadata.instance_uid).toLowerCase(), a.id);
  const roles = new Map();
  for (const m of Object.values(managed)) {
    if (!m.config.enabled) continue;
    if (!roles.has(m.config.role)) roles.set(m.config.role, []);
    roles.get(m.config.role).push(m);
  }
  const listensHere = (m) => !m.config.channels?.length || m.config.channels.includes(channel);
  const recipients = new Map();
  const problems = [];
  let everyone = false;
  const add = (id, via = '') => {
    if (!id || id === sender || id === 'system' || recipients.has(id)) return;
    const a = byId.get(id);
    const d = describeParticipant(a);
    recipients.set(id, { id, name: a?.display_name && a.display_name !== id ? a.display_name : '', kind: d.kind, label: d.label, via });
  };

  const stripped = String(text || '').replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]+`/g, ' ');
  const re = /(?:^|[^a-zA-Z0-9_.-])@([a-zA-Z][a-zA-Z0-9_-]{0,31})(?:#([A-Za-z0-9_-]{1,40}))?(\*)?/g;
  let m;
  while ((m = re.exec(stripped)) !== null) {
    const name = m[1].toLowerCase();
    const qual = (m[2] || '').toLowerCase();
    const star = Boolean(m[3]);
    if (['all', 'everyone', 'team'].includes(name)) {
      everyone = true;
      continue;
    }
    if (qual && /[a-z]/.test(qual)) {
      const target = byId.has(qual) ? qual : uidToId.get(qual) || '';
      const role = target ? byId.get(target)?.metadata?.role : '';
      if (target && (role === name || target === name)) {
        add(target, `@${name}#${qual}`);
      } else {
        const pool = (roles.get(name) || []).map((x) => x.config.id);
        const fix = closest(qual, pool) || (pool.length === 1 ? pool[0] : null);
        problems.push({
          token: `@${name}#${m[2]}`,
          message: `@${name}#${m[2]} matches no agent with role @${name}, so it would reach nobody`,
          fix: fix ? `@${fix}` : null,
        });
      }
      continue;
    }
    const resolved = aliases[name] || name;
    const exact = byId.get(resolved);
    if (star && roles.has(name)) {
      if (exact) add(exact.id);
      for (const inst of roles.get(name)) if (listensHere(inst)) add(inst.config.id, `@${name}*`);
      continue;
    }
    if (exact) {
      add(exact.id);
      continue;
    }
    if (roles.has(name)) {
      const pool = roles.get(name).filter(listensHere);
      const pick = pool.slice().sort((a, b) => (a.state.run_id ? 1 : 0) - (b.state.run_id ? 1 : 0) || a.state.queue - b.state.queue)[0];
      if (pick) add(pick.config.id, `role @${name} → least busy of ${pool.length}`);
      continue;
    }
    const fix = closest(name, [...byId.keys(), ...roles.keys()].filter((x) => x !== 'system'));
    problems.push({ token: `@${m[1]}${star ? '*' : ''}`, message: `@${m[1]} isn't anyone here, so it notifies nobody`, fix: fix ? `@${fix}` : null });
  }

  // Human-only channel listeners wake on the owner's own posts in their channels.
  if (sender === defaultHuman) {
    for (const inst of Object.values(managed)) {
      if (inst.config.enabled && inst.config.trigger === 'channel' && listensHere(inst)) add(inst.config.id, `listens in #${channel}`);
    }
  }
  return { recipients: [...recipients.values()], problems, everyone };
}

export function renderNotifyBar(result) {
  const { recipients, problems, everyone } = result;
  if (!recipients.length && !problems.length && !everyone) return '';
  const chips = recipients
    .map(
      (r) => `<span class="notify-chip notify-${escHtml(r.kind)}" title="${escHtml(r.via || r.label)}">
        ${r.name ? `<strong>${escHtml(r.name)}</strong> ` : ''}<span class="mono-meta">@${escHtml(r.id)}</span>
        <span class="notify-kind">${escHtml(r.label || '')}</span>${r.via ? `<span class="notify-via">${escHtml(r.via)}</span>` : ''}
      </span>`,
    )
    .join('');
  const all = everyone ? '<span class="notify-chip notify-all"><strong>Everyone</strong> <span class="mono-meta">@all</span></span>' : '';
  const warn = problems
    .map(
      (p) => `<span class="notify-problem" role="alert">⚠ ${escHtml(p.message)}${
        p.fix
          ? ` <button type="button" class="btn-secondary btn-xs" data-fix-token="${escHtml(p.token)}" data-fix-to="${escHtml(p.fix)}">Use ${escHtml(p.fix)}</button>`
          : ` <button type="button" class="btn-secondary btn-xs" data-fix-token="${escHtml(p.token)}" data-fix-to="">Remove</button>`
      }</span>`,
    )
    .join('');
  return `${recipients.length || everyone ? `<span class="notify-label">Will notify:</span>${all}${chips}` : ''}${warn}`;
}
