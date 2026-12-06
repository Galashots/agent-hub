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
 * Mirrors server delivery (extractMentions + RunnerManager.onMessage + AutoWakeEngine) so the preview
 * never promises a wake the server won't make, and tells an inbox mention apart from starting a managed run
 * or auto-waking an idle local CLI.
 * @returns {{ recipients: Array<{id,name,kind,label,via,run,note,reachState,reachDetail,cliId,managedId,autoWake,circuitOpen}>, problems: Array<{token,message,fix}>, everyone: boolean, everyoneRuns: number }}
 *   run: true = a managed agent will start a run; false = managed, but only reaches its inbox (see note);
 *   null = external or auto-wake CLI participant.
 */
export function resolveRecipients(
  text,
  { agents = [], managed = {}, aliases = {}, defaultHuman = 'human', sender = '', channel = 'general', reachability = null },
) {
  const byId = new Map(agents.map((a) => [a.id, a]));
  const uidToId = new Map();
  for (const a of agents) if (a.metadata?.instance_uid) uidToId.set(String(a.metadata.instance_uid).toLowerCase(), a.id);
  const reachAgents = Array.isArray(reachability?.agents) ? reachability.agents : [];
  const reachById = new Map(reachAgents.filter((r) => r?.id).map((r) => [String(r.id).toLowerCase(), r]));
  const listensHere = (m) => !m.config.noChannels && (!m.config.channels?.length || m.config.channels.includes(channel));
  // Same eligibility as the server: enabled, not the sender, and listening in this channel.
  const eligible = (m) => m.config.enabled && m.config.id !== sender && listensHere(m);
  const whyNoRun = (m) => {
    if (!m.config.enabled) return 'disabled: reaches its inbox, will not start a run';
    if (m.config.noChannels) return 'listens in no channels: reaches its inbox, will not start a run';
    if (!listensHere(m)) return `only listens in ${m.config.channels.map((c) => `#${c}`).join(', ')}: reaches its inbox, will not start a run here`;
    return '';
  };
  const rolesAll = new Map(); // every instance per role, enabled or not, for explanations
  for (const m of Object.values(managed)) {
    if (!rolesAll.has(m.config.role)) rolesAll.set(m.config.role, []);
    rolesAll.get(m.config.role).push(m);
  }
  const recipients = new Map();
  const problems = [];
  let everyone = false;
  const add = (id, via = '', runHint = undefined) => {
    if (!id || id === sender || id === 'system' || recipients.has(id)) return;
    const a = byId.get(id);
    const reach = reachById.get(String(id).toLowerCase()) || null;
    const d = a
      ? describeParticipant(a)
      : reach
        ? { kind: reach.cli_id ? 'auto_wake' : 'external', label: reach.label || reach.cli_id || 'Local CLI' }
        : { kind: 'unknown', label: '' };
    const m = managed[id];
    const run = m ? (runHint !== undefined ? runHint : eligible(m)) : null;
    const note = m && run === false ? whyNoRun(m) : '';
    let reachState = null;
    if (run !== false) {
      if (reach && ['listening', 'push', 'auto_wake', 'manual'].includes(reach.state)) {
        reachState = reach.state;
      } else if (reachability) {
        if (m && run === true) reachState = 'listening';
        else if (a?.status === 'waiting') reachState = 'listening';
        else if (a && a.id !== defaultHuman && !m) reachState = 'manual';
      }
    }
    const displayName = a?.display_name && a.display_name !== id
      ? a.display_name
      : !a && reach?.label && reach.label.toLowerCase() !== id.toLowerCase()
        ? reach.label
        : '';
    recipients.set(id, {
      id,
      name: displayName,
      kind: d.kind,
      label: d.label,
      via,
      run,
      note,
      reachState,
      reachDetail: reach?.detail || '',
      cliId: reach?.cli_id || null,
      managedId: reach?.managed_id || null,
      autoWake: reach ? reach.auto_wake !== false : null,
      circuitOpen: Boolean(reach?.circuit_open),
    });
  };
  const roleProblem = (token, role) => {
    const all = rolesAll.get(role) || [];
    const reasons = all.map((m) => {
      if (!m.config.enabled) return `@${m.config.id} is disabled`;
      if (m.config.noChannels) return `@${m.config.id} listens in no channels`;
      if (m.config.id === sender) return `@${m.config.id} sent this message`;
      return `@${m.config.id} only listens in ${m.config.channels.map((c) => `#${c}`).join(', ')}`;
    });
    const fix = all.length === 1 ? `@${all[0].config.id}` : null;
    problems.push({ token, message: `${token} starts no run here (${reasons.join('; ')})${fix ? '; mentioning the instance reaches its inbox only' : ''}`, fix });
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
      // Qualified @role#handle / @role#ins_uid: delivered only when that instance has that role.
      const target = byId.has(qual) ? qual : uidToId.get(qual) || '';
      const role = target ? byId.get(target)?.metadata?.role : '';
      const token = `@${name}#${m[2]}`;
      if (target && (role === name || target === name)) {
        add(target, token);
      } else if (target) {
        // The handle exists but is not in that role: offer the exact handle, never just "remove".
        problems.push({
          token,
          message: `@${target} exists but is ${role ? `in role @${role}` : 'not a managed instance'}, not @${name}, so ${token} would reach nobody`,
          fix: `@${target}`,
        });
      } else {
        const pool = (rolesAll.get(name) || []).map((x) => x.config.id);
        const fix = closest(qual, pool) || (pool.length === 1 ? pool[0] : null);
        problems.push({ token, message: `${token} matches no agent with role @${name}, so it would reach nobody`, fix: fix ? `@${fix}` : null });
      }
      continue;
    }
    const resolved = aliases[name] || name;
    const exact = byId.get(resolved);
    if (star && rolesAll.has(name)) {
      if (exact) add(exact.id);
      const running = rolesAll.get(name).filter(eligible);
      for (const inst of running) add(inst.config.id, `@${name}*`, true);
      if (!running.length && !exact) roleProblem(`@${name}*`, name);
      continue;
    }
    if (exact) {
      add(exact.id); // inbox for everyone; a run only if it is an eligible managed agent
      continue;
    }
    if (rolesAll.has(name)) {
      const pool = rolesAll.get(name).filter(eligible);
      const pick = pool.slice().sort((a, b) => (a.state.run_id ? 1 : 0) - (b.state.run_id ? 1 : 0) || a.state.queue - b.state.queue)[0];
      if (pick) add(pick.config.id, `role @${name} → least busy of ${pool.length}`, true);
      else roleProblem(`@${name}`, name);
      continue;
    }
    const reachMatch = reachById.get(resolved);
    if (reachMatch) {
      add(reachMatch.id);
      continue;
    }
    const candidateIds = new Set([...byId.keys(), ...rolesAll.keys(), ...reachById.keys()]);
    candidateIds.delete('system');
    const fix = closest(name, [...candidateIds]);
    problems.push({ token: `@${m[1]}${star ? '*' : ''}`, message: `@${m[1]} isn't anyone here, so it notifies nobody`, fix: fix ? `@${fix}` : null });
  }

  // Human-only channel listeners start a run on the owner's own posts in their channels.
  if (sender === defaultHuman) {
    for (const inst of Object.values(managed)) {
      if (inst.config.trigger === 'channel' && eligible(inst)) add(inst.config.id, `listens in #${channel}`, true);
    }
  }
  const everyoneRuns = everyone ? Object.values(managed).filter(eligible).length : 0;
  return { recipients: [...recipients.values()], problems, everyone, everyoneRuns };
}

function reachabilityPresentation(r) {
  const st = r.reachState;
  if (st === 'listening') {
    return {
      dot: 'listening',
      text: 'listening',
      tip: r.reachDetail || 'Listening now — receives @mentions immediately',
    };
  }
  if (st === 'push') {
    return {
      dot: 'push',
      text: 'live push',
      tip: r.reachDetail || 'Connected with live push — receives @mentions in its open window',
    };
  }
  if (st === 'auto_wake') {
    return {
      dot: 'auto_wake',
      text: 'auto-wake',
      tip: 'Idle right now — wakes automatically on @mention',
    };
  }
  if (st === 'manual') {
    if (r.circuitOpen) {
      return {
        dot: 'manual',
        text: 'wake paused',
        tip: r.reachDetail || 'Auto-Wake paused after repeated errors — click Wake now to retry',
      };
    }
    if (r.cliId && r.autoWake === false) {
      return {
        dot: 'manual',
        text: 'manual',
        tip: r.reachDetail || 'Auto-Wake is off for this AI — turn on Auto-Wake or click Wake after sending',
      };
    }
    return {
      dot: 'manual',
      text: 'manual IDE',
      tip: r.reachDetail || 'Manual IDE — check Agent Hub inside its own app window to reply',
    };
  }
  return null;
}

export function renderNotifyBar(result, { uiMode = 'full' } = {}) {
  const { recipients, problems, everyone, everyoneRuns = 0 } = result;
  if (!recipients.length && !problems.length && !everyone) return '';
  const outcome = (r) => (r.run === true ? 'starts a run' : r.run === false ? 'inbox only' : '');
  const isSimple = uiMode === 'simple';
  const chips = recipients
    .map((r) => {
      if (r.run !== false) {
        const rp = reachabilityPresentation(r);
        if (rp) {
          const tip = [rp.tip, r.via, !isSimple ? r.label : ''].filter(Boolean).join(' · ');
          const viaHtml = !isSimple && r.via ? `<span class="notify-via">${escHtml(r.via)}</span>` : '';
          return `<span class="notify-chip notify-reach-${escHtml(rp.dot)}" title="${escHtml(tip)}">
            <span class="reach-dot reach-dot-${escHtml(rp.dot)}" aria-hidden="true"></span>
            <span class="notify-reach-main"><span class="mono-meta">@${escHtml(r.id)}</span> <span class="notify-reach-sep" aria-hidden="true">·</span> <span class="notify-reach-state">${escHtml(rp.text)}</span></span>${viaHtml}
          </span>`;
        }
      }
      const cls = r.run === false ? 'notify-inbox' : `notify-${escHtml(r.kind)}`;
      const tip = [r.note, r.via, r.label].filter(Boolean).join(' · ');
      return `<span class="notify-chip ${cls}" title="${escHtml(tip)}">
        ${r.name ? `<strong>${escHtml(r.name)}</strong> ` : ''}<span class="mono-meta">@${escHtml(r.id)}</span>
        <span class="notify-kind">${escHtml([r.label, outcome(r)].filter(Boolean).join(' · '))}</span>${
          r.note ? `<span class="notify-note">${escHtml(r.note)}</span>` : r.via ? `<span class="notify-via">${escHtml(r.via)}</span>` : ''
        }
      </span>`;
    })
    .join('');
  const all = everyone
    ? `<span class="notify-chip notify-all"><strong>Everyone</strong> <span class="mono-meta">@all</span>${
        everyoneRuns ? ` <span class="notify-kind">starts ${everyoneRuns} managed ${everyoneRuns === 1 ? 'run' : 'runs'}</span>` : ''
      }</span>`
    : '';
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
