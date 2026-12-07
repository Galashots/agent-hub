// "Will notify" preview: who a draft will reach, computed with the same rules the server uses
// (extractMentions + RunnerManager.onMessage): exact handle wins, @role -> least-busy instance,
// @role* -> every instance, @role#instance / @role#ins_uid -> that instance only, unknown -> nobody.
import { escHtml } from './markdown.js';
import { getAgentChannelMembership, normalizeChannelRoster } from './ux.js';

const PROVIDER_LABEL = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity',
  omp: 'Oh My Pi',
  acp: 'ACP',
  opencode: 'OpenCode',
  'gemini-cli': 'Gemini CLI',
  grok: 'Grok',
  qwen: 'Qwen',
  kimi: 'Kimi',
  codebuddy: 'CodeBuddy',
  qoder: 'Qoder',
  'openai-compat': 'BYO',
};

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
    const provKey = agent.metadata.preset || agent.metadata.provider || '';
    const provLabel = PROVIDER_LABEL[provKey] || PROVIDER_LABEL[agent.metadata.provider] || provKey || 'Agent';
    return { kind: 'managed', label: `${provLabel} · Managed` };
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
  {
    agents = [],
    managed = {},
    aliases = {},
    defaultHuman = 'human',
    sender = '',
    channel = 'general',
    channelLabel = '',
    reachability = null,
    channelRoster = null,
    runnersPaused = false,
    deliveryMode = 'steer',
    liveRuns = [],
  } = {},
) {
  const byId = new Map(agents.map((a) => [a.id, a]));
  const byIdLower = new Map(agents.map((a) => [String(a.id).toLowerCase(), a]));
  const liveByAgent = new Map(
    (Array.isArray(liveRuns) ? liveRuns : [])
      .filter((r) => r && r.agent)
      .map((r) => [String(r.agent).toLowerCase(), r]),
  );
  const uidToId = new Map();
  for (const a of agents) if (a.metadata?.instance_uid) uidToId.set(String(a.metadata.instance_uid).toLowerCase(), a.id);
  const reachAgents = Array.isArray(reachability?.agents) ? reachability.agents : [];
  const reachById = new Map(reachAgents.filter((r) => r?.id).map((r) => [String(r.id).toLowerCase(), r]));
  const rawRoster =
    channelRoster && (!channel || !channelRoster.channel || channelRoster.channel === channel)
      ? channelRoster
      : reachability?.channel_roster && (!channel || !reachability.channel_roster.channel || reachability.channel_roster.channel === channel)
        ? reachability.channel_roster
        : null;
  const roster = rawRoster ? normalizeChannelRoster(rawRoster, channel) : null;
  const restricted = Boolean(roster?.restricted);
  const displayChannel = channelLabel || channel || 'general';
  const humanLower = String(defaultHuman || 'human').toLowerCase();
  const senderLower = String(sender || '').toLowerCase();

  const blockedReasonFor = (id) => {
    const low = String(id || '').trim().toLowerCase();
    if (!low || low === 'system' || low === humanLower) return null;
    const a = byId.get(id) || byIdLower.get(low) || null;
    const m = managed[id] || managed[low] || null;
    const mem = getAgentChannelMembership(id, {
      channelRoster: roster,
      reachability,
      channel,
      agent: a,
      role: m?.config?.role || a?.metadata?.role || '',
    });
    if (mem === 'kicked') return 'kicked';
    if (restricted && mem !== 'member') return 'uninvited';
    return null;
  };

  const listensHere = (m) => !m.config.noChannels && (!m.config.channels?.length || m.config.channels.includes(channel));
  // Same eligibility as the server: enabled, not the sender, listening in this channel, and allowed by channel roster.
  const eligible = (m) => m.config.enabled && m.config.id !== sender && listensHere(m) && !blockedReasonFor(m.config.id);
  const whyNoRun = (m) => {
    if (blockedReasonFor(m.config.id)) return `not in #${displayChannel}: will not start a run here`;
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

  const describeRecipient = (id, via = '', runHint = undefined) => {
    const low = String(id || '').toLowerCase();
    const a = byId.get(id) || byIdLower.get(low) || null;
    const canonicalId = a?.id || reachById.get(low)?.id || id;
    const reach = reachById.get(low) || null;
    const d = a
      ? describeParticipant(a)
      : reach
        ? { kind: reach.cli_id ? 'auto_wake' : 'external', label: reach.label || reach.cli_id || 'Local CLI' }
        : { kind: 'unknown', label: '' };
    const m = managed[canonicalId] || managed[low] || null;
    const blockedInChannel = blockedReasonFor(canonicalId);
    const authPaused = Boolean(m?.state?.auth_paused || a?.metadata?.auth_paused || reach?.auth_paused);
    const budgetPaused = Boolean(m?.state?.budget_paused || reach?.budget_paused);
    const isRunnersPaused = Boolean(runnersPaused && m);
    const isBusy = Boolean(liveByAgent.has(low) || m?.state?.status === 'running' || m?.state?.status === 'awaiting_approval');
    const modeVal = deliveryMode === 'queue' ? 'queue' : 'steer';
    const rawRun = m ? (blockedInChannel ? false : runHint !== undefined ? runHint : eligible(m)) : null;
    const run = m && (isRunnersPaused || budgetPaused || authPaused) ? false : rawRun;
    let note = '';
    if (m && run === false) {
      if (blockedInChannel) note = whyNoRun(m);
      else if (isRunnersPaused) note = 'runners paused — will queue until resumed';
      else if (budgetPaused) note = 'budget paused — raise cap in Agents to resume';
      else if (authPaused) note = 'auth paused — run /login, then click Wake';
      else note = whyNoRun(m);
    } else if (m && run === true && isBusy) {
      note = modeVal === 'queue' ? 'busy · will queue after current turn' : 'busy · will steer active turn';
    }
    let reachState = null;
    if (run !== false && !blockedInChannel) {
      if (reach && ['listening', 'push', 'auto_wake', 'manual'].includes(reach.state)) {
        reachState = reach.state;
      } else if (reachability) {
        if (m && run === true) reachState = 'listening';
        else if (a?.status === 'waiting') reachState = 'listening';
        else if (a && a.id !== defaultHuman && !m) reachState = 'manual';
      } else if (m && run === true) {
        reachState = 'listening';
      } else if (a?.status === 'waiting') {
        reachState = 'listening';
      }
    }
    const displayName = a?.display_name && a.display_name !== canonicalId
      ? a.display_name
      : !a && reach?.label && reach.label.toLowerCase() !== canonicalId.toLowerCase()
        ? reach.label
        : '';
    const externalApp = Boolean(reach?.external_app || (a && !m && !a.metadata?.managed && a.id !== defaultHuman && a.id !== 'system'));
    return {
      id: canonicalId,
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
      authPaused,
      budgetPaused,
      runnersPaused: isRunnersPaused,
      isBusy,
      deliveryMode: modeVal,
      externalApp,
      blockedInChannel,
      blockedChannel: blockedInChannel ? channel : '',
      blockedChannelLabel: blockedInChannel ? displayChannel : '',
    };
  };

  const add = (id, via = '', runHint = undefined) => {
    if (!id || String(id).toLowerCase() === senderLower || id === 'system') return;
    const entry = describeRecipient(id, via, runHint);
    if (recipients.has(entry.id)) return;
    recipients.set(entry.id, entry);
  };
  const roleProblem = (token, role) => {
    const all = rolesAll.get(role) || [];
    const reasons = all.map((m) => {
      if (blockedReasonFor(m.config.id)) return `@${m.config.id} is not in #${displayChannel}`;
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
      const qualAgent = byIdLower.get(qual) || null;
      const target = qualAgent ? qualAgent.id : uidToId.get(qual) || '';
      const role = target ? (byId.get(target) || byIdLower.get(target.toLowerCase()))?.metadata?.role : '';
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
    const exact = byId.get(resolved) || byIdLower.get(resolved);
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
    const inRosterLists = Boolean(
      roster &&
        (roster.kicked.includes(resolved) ||
          roster.members.includes(resolved) ||
          (Array.isArray(roster.available) && roster.available.includes(resolved))),
    );
    if (inRosterLists) {
      add(resolved);
      continue;
    }
    const candidateIds = new Set([
      ...byId.keys(),
      ...rolesAll.keys(),
      ...reachById.keys(),
      ...(roster?.members || []),
      ...(roster?.kicked || []),
      ...(Array.isArray(roster?.available) ? roster.available : []),
    ]);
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
  const everyoneTargets = [];
  if (everyone) {
    const seenAll = new Set();
    const pushTarget = (rawId) => {
      const clean = String(rawId || '').trim();
      const low = clean.toLowerCase();
      if (!clean || low === 'system' || low === senderLower || low === humanLower || seenAll.has(low)) return;
      const agentObj = byId.get(clean) || byIdLower.get(low) || null;
      if (agentObj?.metadata?.removed_at || agentObj?.metadata?.retired_at) return;
      seenAll.add(low);
      everyoneTargets.push(describeRecipient(clean, '', undefined));
    };

    if (Array.isArray(roster?.effective_all)) {
      for (const id of roster.effective_all) pushTarget(id);
    } else {
      const ids = [];
      for (const a of agents) {
        if (!a?.id) continue;
        const low = String(a.id).toLowerCase();
        if (low === 'system' || low === senderLower || low === humanLower) continue;
        if (a.metadata?.removed_at || a.metadata?.retired_at) continue;
        if (!managed[a.id] && !a.metadata?.managed && a.metadata?.instance_uid) continue;
        if (blockedReasonFor(a.id)) continue;
        const mInst = managed[a.id];
        if (mInst && !eligible(mInst)) continue;
        if (!mInst && !a.metadata?.managed) {
          const mem = getAgentChannelMembership(a.id, { channelRoster: roster, reachability, channel, agent: a });
          const reach = reachById.get(low) || null;
          if (mem !== 'member' && String(a.status || '').toLowerCase() === 'offline' && reach?.state !== 'listening' && reach?.state !== 'push') {
            continue;
          }
        }
        ids.push(a.id);
      }
      for (const r of reachAgents) {
        if (!r?.id) continue;
        const low = String(r.id).toLowerCase();
        if (low === 'system' || low === senderLower || low === humanLower) continue;
        if (blockedReasonFor(r.id)) continue;
        const mem = getAgentChannelMembership(r.id, { channelRoster: roster, reachability, channel });
        // Safe @all: cold local CLIs are only included in @all when explicitly added as room members.
        if (mem === 'member') ids.push(r.id);
      }
      if (roster?.members?.length) {
        for (const mid of roster.members) {
          if (!blockedReasonFor(mid)) ids.push(mid);
        }
      }
      ids.sort((a, b) => String(a).localeCompare(String(b)));
      for (const id of ids) pushTarget(id);
    }
  }

  return {
    recipients: [...recipients.values()],
    problems,
    everyone,
    everyoneRuns,
    everyoneTargets,
    channel,
    channelLabel: displayChannel,
    restricted,
  };
}

function reachabilityPresentation(r) {
  if (r.authPaused) {
    return {
      dot: 'failed',
      text: 'Auth paused · /login',
      tip: 'Paused after login/auth error — run /login, then click Wake',
    };
  }
  if (r.budgetPaused) {
    return {
      dot: 'failed',
      text: 'budget paused',
      tip: 'Paused after hitting budget cap — raise or clear budget in Agents',
    };
  }
  if (r.runnersPaused) {
    return {
      dot: 'manual',
      text: 'runners paused',
      tip: 'Managed runners are paused — message will queue until Resume',
    };
  }
  if (r.isBusy && r.run === true) {
    const modeLabel = r.deliveryMode === 'queue' ? 'will queue' : 'will steer';
    return {
      dot: 'listening',
      text: `busy · ${modeLabel}`,
      tip: `Currently running a turn — this message ${modeLabel} next`,
    };
  }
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
        dot: 'failed',
        text: 'circuit open',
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
      text: 'offline · won\'t wake',
      tip: r.reachDetail || 'Manual IDE — check Agent Hub inside its own app window to reply',
    };
  }
  return null;
}

export function renderNotifyBar(result, { uiMode = 'full' } = {}) {
  const {
    recipients = [],
    problems = [],
    everyone = false,
    everyoneTargets = [],
    channel = 'general',
    channelLabel = '',
  } = result || {};
  if (!recipients.length && !problems.length && !everyone) return '';
  const chDisplay = channelLabel || channel || 'general';
  const outcome = (r) => (r.run === true ? 'starts a run' : r.run === false ? 'inbox only' : '');
  const isSimple = uiMode === 'simple';

  const renderChip = (r) => {
    if (r.blockedInChannel) {
      const targetCh = r.blockedChannel || channel || 'general';
      const targetChLabel = r.blockedChannelLabel || chDisplay;
      const tip =
        r.blockedInChannel === 'kicked'
          ? `@${r.id} is not in #${targetChLabel} — click + Add to invite it back`
          : `#${targetChLabel} only reaches invited AIs — click + Add to include @${r.id}`;
      return `<span class="notify-chip notify-blocked" title="${escHtml(tip)}">
        <span class="reach-dot reach-dot-blocked" aria-hidden="true"></span>
        <span class="notify-reach-main"><span class="mono-meta">@${escHtml(r.id)}</span> <span class="notify-reach-sep" aria-hidden="true">·</span> <span class="notify-reach-state">not in #${escHtml(targetChLabel)}</span></span>
        <button type="button" class="btn-secondary btn-xs notify-inline-add-btn" data-add-agent="${escHtml(r.id)}" data-add-channel="${escHtml(targetCh)}">+ Add</button>
      </span>`;
    }
    if (r.run !== false || r.authPaused || r.budgetPaused || r.runnersPaused) {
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
  };

  const warn = problems
    .map(
      (p) => `<span class="notify-problem" role="alert">⚠ ${escHtml(p.message)}${
        p.fix
          ? ` <button type="button" class="btn-secondary btn-xs" data-fix-token="${escHtml(p.token)}" data-fix-to="${escHtml(p.fix)}">Use ${escHtml(p.fix)}</button>`
          : ` <button type="button" class="btn-secondary btn-xs" data-fix-token="${escHtml(p.token)}" data-fix-to="">Remove</button>`
      }</span>`,
    )
    .join('');

  if (everyone) {
    const allIds = new Set(everyoneTargets.map((t) => String(t.id).toLowerCase()));
    const extraRecipients = recipients.filter(
      (r) => r.blockedInChannel || r.run === false || !allIds.has(String(r.id).toLowerCase()),
    );
    const extraChips = extraRecipients.map(renderChip).join('');
    if (everyoneTargets.length > 0) {
      const targetChips = everyoneTargets.map(renderChip).join('');
      const manageLink = `<button type="button" class="notify-manage-link" data-open-room-roster="1">Manage room</button>`;
      return `<span class="notify-label">Will notify (${everyoneTargets.length} in #${escHtml(chDisplay)}):</span>${targetChips}${extraChips}${manageLink}${warn}`;
    }
    const emptyNotice = `<span class="notify-empty-room" role="status">No AIs in #${escHtml(chDisplay)} yet — <button type="button" class="notify-manage-link is-cta" data-open-room-roster="add">click + Add AI</button></span>`;
    return `${emptyNotice}${extraChips}${warn}`;
  }

  const chips = recipients.map(renderChip).join('');
  return `${recipients.length ? `<span class="notify-label">Will notify:</span>${chips}` : ''}${warn}`;
}
