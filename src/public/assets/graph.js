// Swarm Radar — live interactive SVG collaboration graph & mention/handoff swimlane.
// Zero external dependencies, strict CSP compliant (CSS classes and delegated events only).
import { escHtml } from './markdown.js';
import { agentHueClass, formatRelativeTime, formatTime } from './views.js';

const SVG_W = 880;
const SVG_H = 380;
const CX = 440;
const CY = 190;
const RING_RX = 304;
const RING_RY = 122;
const NODE_R = 22;

const BOUND_HANDLERS = new WeakMap();

function normalizeNodeStatus(agent, managedEntry) {
  const raw = String(managedEntry?.state?.status || agent?.status || 'offline').toLowerCase();
  if (raw === 'running' || raw === 'working') return 'working';
  if (raw === 'waiting' || raw === 'listening') return 'listening';
  if (raw === 'awaiting_approval') return 'working';
  if (raw === 'idle' && managedEntry?.config?.enabled && !managedEntry?.config?.noChannels) return 'listening';
  if (raw === 'online') return 'online';
  if (raw === 'idle') return 'idle';
  return 'offline';
}

function nodeGlyph(agent) {
  const id = String(agent?.id || '?').trim();
  const parts = id.split(/[-_\s]+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return id.slice(0, 2).toUpperCase();
}

function collectRecentMessages(state) {
  const bySeq = new Map();
  for (const list of [state?.boardMessages, state?.messages]) {
    if (!Array.isArray(list)) continue;
    for (const m of list) {
      if (!m || m.deleted_at || m.seq == null) continue;
      bySeq.set(Number(m.seq), m);
    }
  }
  return [...bySeq.values()].sort((a, b) => Number(a.seq) - Number(b.seq));
}

function extractTargets(msg, knownIds) {
  const sender = String(msg?.sender || '').toLowerCase();
  const raw = [
    ...(Array.isArray(msg?.to) ? msg.to : []),
    ...(Array.isArray(msg?.mentions) ? msg.mentions : []),
    ...(Array.isArray(msg?.delivered_to) ? msg.delivered_to.map((d) => d?.agent) : []),
  ];
  const seen = new Set();
  const out = [];
  for (const id of raw) {
    const norm = String(id || '').trim().toLowerCase();
    if (!norm || norm === '*' || norm === 'all' || norm === sender || seen.has(norm)) continue;
    if (knownIds && !knownIds.has(norm)) continue;
    seen.add(norm);
    out.push(norm);
  }
  return out;
}

function parseClaimPaths(c) {
  if (Array.isArray(c?.paths)) return c.paths.filter(Boolean);
  if (typeof c?.paths_json === 'string' && c.paths_json.trim()) {
    try {
      const arr = JSON.parse(c.paths_json);
      return Array.isArray(arr) ? arr.filter(Boolean) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function fmtCoord(n) {
  return Number(n).toFixed(1);
}

/**
 * Render the interactive Swarm Radar SVG graph + Handoff & Mention Swimlane.
 */
export function renderSwarmGraph(state = {}) {
  const managed = state.managed || {};
  const defaultHuman = String(state.publicConfig?.defaultHuman || 'human').toLowerCase();
  const hubTitle = String(state.publicConfig?.hubName || 'Agent Hub');
  const activeFilter = String(state.radarFilterAgent || 'all').toLowerCase();

  const rawAgents = Array.isArray(state.agents) ? state.agents : [];
  const allMessages = collectRecentMessages(state);
  const allClaims = Array.isArray(state.claims) ? state.claims : [];
  const activeClaims = allClaims.filter((c) => c && c.status === 'active');

  const claimsByOwner = new Map();
  for (const cl of activeClaims) {
    const owner = String(cl.owner || '').toLowerCase();
    if (!owner) continue;
    if (!claimsByOwner.has(owner)) claimsByOwner.set(owner, []);
    claimsByOwner.get(owner).push(cl);
  }

  // Pick visible agents (exclude system/removed/retired; cap cleanly at 12 radial nodes)
  const statusRank = { working: 0, listening: 1, online: 2, idle: 3, offline: 4 };
  const visibleAgents = rawAgents
    .filter((a) => a && a.id && a.id !== 'system' && !a.metadata?.removed_at && !a.metadata?.retired_at)
    .map((a) => {
      const id = String(a.id);
      const idLower = id.toLowerCase();
      const status = normalizeNodeStatus(a, managed[id]);
      const locks = claimsByOwner.get(idLower) || [];
      return { agent: a, id, idLower, status, locks };
    })
    .sort((a, b) => {
      const ra = statusRank[a.status] ?? 5;
      const rb = statusRank[b.status] ?? 5;
      if (ra !== rb) return ra - rb;
      if (a.idLower === defaultHuman) return -1;
      if (b.idLower === defaultHuman) return 1;
      return a.idLower.localeCompare(b.idLower);
    })
    .slice(0, 12);

  // Place nodes radially around central Hub
  const nodeMap = new Map();
  const count = visibleAgents.length;
  const nodes = visibleAgents.map((item, idx) => {
    const angle = count === 1 ? -Math.PI / 2 : -Math.PI / 2 + (2 * Math.PI * idx) / count;
    const x = CX + Math.cos(angle) * RING_RX;
    const y = CY + Math.sin(angle) * RING_RY;
    const placed = { ...item, x, y, angle };
    nodeMap.set(item.idLower, placed);
    return placed;
  });

  // Compute directed edges from the most recent messages
  const recentWindow = allMessages.slice(-48);
  const edgeMap = new Map();
  const swimlaneItems = [];

  for (const m of recentWindow) {
    const sender = String(m.sender || '').toLowerCase();
    const kind = String(m.kind || 'chat').toLowerCase();
    const targets = extractTargets(m, nodeMap);
    const anyTargets = extractTargets(m, null);
    const isSignal =
      ['handoff', 'proposal', 'decision', 'alert'].includes(kind) ||
      anyTargets.length > 0 ||
      Boolean(m.ack_required);

    if (isSignal) {
      swimlaneItems.push({ msg: m, sender, targets: anyTargets, kind });
    }

    if (!nodeMap.has(sender)) continue;
    for (const target of targets) {
      if (!nodeMap.has(target)) continue;
      const key = `${sender}->${target}`;
      const existing = edgeMap.get(key);
      if (!existing) {
        edgeMap.set(key, {
          from: sender,
          to: target,
          count: 1,
          latestSeq: Number(m.seq),
          channel: m.channel || '',
          kind,
          createdAt: m.created_at || '',
        });
      } else {
        existing.count += 1;
        if (Number(m.seq) >= existing.latestSeq) {
          existing.latestSeq = Number(m.seq);
          existing.channel = m.channel || existing.channel;
          existing.kind = kind;
          existing.createdAt = m.created_at || existing.createdAt;
        }
      }
    }
  }

  const edges = [...edgeMap.values()].sort((a, b) => a.latestSeq - b.latestSeq).slice(-24);
  const latestEdgeSeq = edges.length ? edges[edges.length - 1].latestSeq : 0;

  // Build radial hub spokes
  const spokesSvg = nodes
    .map((n) => {
      const isHot = n.status === 'working' || n.status === 'listening' || n.status === 'online';
      const isDimmed = activeFilter !== 'all' && activeFilter !== n.idLower;
      return `<line class="radar-spoke ${isHot ? 'spoke-active' : 'spoke-idle'}${isDimmed ? ' is-dimmed' : ''}" x1="${CX}" y1="${CY}" x2="${fmtCoord(n.x)}" y2="${fmtCoord(n.y)}" data-spoke-agent="${escHtml(n.id)}" />`;
    })
    .join('');

  // Build directed mention/handoff Bezier arcs
  const arcsSvg = edges
    .map((e) => {
      const src = nodeMap.get(e.from);
      const dst = nodeMap.get(e.to);
      if (!src || !dst) return '';

      const dx = dst.x - src.x;
      const dy = dst.y - src.y;
      const dist = Math.hypot(dx, dy) || 1;
      const ux = dx / dist;
      const uy = dy / dist;

      // Start & end on node perimeter so arrow tips land cleanly outside node circles
      const x1 = src.x + ux * (NODE_R + 5);
      const y1 = src.y + uy * (NODE_R + 5);
      const x2 = dst.x - ux * (NODE_R + 9);
      const y2 = dst.y - uy * (NODE_R + 9);

      // Perpendicular bow (separates A->B from B->A cleanly)
      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2;
      const bow = Math.min(64, Math.max(24, dist * 0.18));
      const cpx = mx - uy * bow;
      const cpy = my + ux * bow;

      const hue = agentHueClass(e.from);
      const isRecent = latestEdgeSeq - e.latestSeq <= 4;
      const matchesFilter = activeFilter === 'all' || e.from === activeFilter || e.to === activeFilter;
      const markerId =
        e.kind === 'proposal'
          ? 'radarArrowProposal'
          : e.kind === 'handoff'
            ? 'radarArrowHandoff'
            : e.kind === 'alert'
              ? 'radarArrowAlert'
              : 'radarArrow';
      const titleText = `@${e.from} → @${e.to} · #${e.latestSeq} (${e.kind}${e.count > 1 ? `, ${e.count}x` : ''})`;

      return `<g class="radar-arc-group ${hue} arc-kind-${escHtml(e.kind)}${isRecent ? ' is-recent' : ''}${matchesFilter ? '' : ' is-dimmed'}" data-jump-seq="${e.latestSeq}" data-jump-ch="${escHtml(e.channel)}" data-arc-from="${escHtml(e.from)}" data-arc-to="${escHtml(e.to)}" role="button" tabindex="0" aria-label="${escHtml(titleText)}">
        <path class="radar-arc-hit" d="M ${fmtCoord(x1)} ${fmtCoord(y1)} Q ${fmtCoord(cpx)} ${fmtCoord(cpy)} ${fmtCoord(x2)} ${fmtCoord(y2)}" />
        <path class="radar-arc" d="M ${fmtCoord(x1)} ${fmtCoord(y1)} Q ${fmtCoord(cpx)} ${fmtCoord(cpy)} ${fmtCoord(x2)} ${fmtCoord(y2)}" marker-end="url(#${markerId})" />
        <title>${escHtml(titleText)}</title>
      </g>`;
    })
    .join('');

  // Build radial agent nodes
  const nodesSvg = nodes
    .map((n) => {
      const hue = agentHueClass(n.id);
      const isSelected = activeFilter === n.idLower;
      const isDimmed = activeFilter !== 'all' && !isSelected;
      const labelY = n.y >= CY ? n.y + NODE_R + 20 : n.y - NODE_R - 29;
      const subY = labelY + 16;
      const subRaw = n.agent.client || n.agent.model || n.status;
      const subLabel = String(subRaw).length > 18 ? `${String(subRaw).slice(0, 17)}…` : String(subRaw);
      const lockCount = n.locks.length;
      const lockBadge = lockCount
        ? `<g class="radar-lock-badge" aria-label="${lockCount} active scope ${lockCount === 1 ? 'lock' : 'locks'}">
             <rect class="radar-lock-pill" x="${fmtCoord(n.x + 12)}" y="${fmtCoord(n.y - 26)}" width="44" height="16" rx="8" />
             <text class="radar-lock-text" x="${fmtCoord(n.x + 34)}" y="${fmtCoord(n.y - 15)}" text-anchor="middle">${lockCount} ${lockCount === 1 ? 'lock' : 'locks'}</text>
           </g>`
        : '';
      const aria = `@${n.id} (${n.status}${lockCount ? `, ${lockCount} scope locks` : ''})`;

      return `<g class="radar-node ${hue} node-${escHtml(n.status)}${isSelected ? ' is-selected' : ''}${isDimmed ? ' is-dimmed' : ''}" data-radar-agent="${escHtml(n.id)}" role="button" tabindex="0" aria-label="${escHtml(aria)}">
        <circle class="radar-node-halo" cx="${fmtCoord(n.x)}" cy="${fmtCoord(n.y)}" r="29" />
        <circle class="radar-node-core" cx="${fmtCoord(n.x)}" cy="${fmtCoord(n.y)}" r="${NODE_R}" />
        <text class="radar-node-glyph" x="${fmtCoord(n.x)}" y="${fmtCoord(n.y + 4)}" text-anchor="middle">${escHtml(nodeGlyph(n.agent))}</text>
        <circle class="radar-node-dot" cx="${fmtCoord(n.x + 15)}" cy="${fmtCoord(n.y + 15)}" r="4.5" />
        <text class="radar-node-label" x="${fmtCoord(n.x)}" y="${fmtCoord(labelY)}" text-anchor="middle">@${escHtml(n.id)}</text>
        <text class="radar-node-sub" x="${fmtCoord(n.x)}" y="${fmtCoord(subY)}" text-anchor="middle">${escHtml(subLabel)}</text>
        ${lockBadge}
        <title>${escHtml(aria)}</title>
      </g>`;
    })
    .join('');

  const activeAgentCount = nodes.filter((n) => ['working', 'listening', 'online'].includes(n.status)).length;
  const hubSub = `${activeAgentCount} active · ${activeClaims.length} ${activeClaims.length === 1 ? 'lock' : 'locks'}`;
  const hubShort = hubTitle.length > 14 ? `${hubTitle.slice(0, 13)}…` : hubTitle;

  const emptyGraphHint = !nodes.length
    ? `<text class="radar-empty-text" x="${CX}" y="${CY + 64}" text-anchor="middle">Connect Claude Code, Codex, Gemini CLI, or Cursor to watch live wakeups and handoff arcs.</text>`
    : '';

  const svgHtml = `<svg class="radar-svg" viewBox="0 0 ${SVG_W} ${SVG_H}" role="img" aria-label="Swarm Radar live collaboration graph">
    <defs>
      <marker id="radarArrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path class="radar-marker-path" d="M 0 1 L 10 5 L 0 9 z" />
      </marker>
      <marker id="radarArrowHandoff" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path class="radar-marker-path marker-handoff" d="M 0 1 L 10 5 L 0 9 z" />
      </marker>
      <marker id="radarArrowProposal" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path class="radar-marker-path marker-proposal" d="M 0 1 L 10 5 L 0 9 z" />
      </marker>
      <marker id="radarArrowAlert" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path class="radar-marker-path marker-alert" d="M 0 1 L 10 5 L 0 9 z" />
      </marker>
    </defs>
    <g class="radar-backdrop" aria-hidden="true">
      <ellipse class="radar-ring radar-ring-outer" cx="${CX}" cy="${CY}" rx="${RING_RX}" ry="${RING_RY}" />
      <ellipse class="radar-ring radar-ring-mid" cx="${CX}" cy="${CY}" rx="212" ry="90" />
      <ellipse class="radar-ring radar-ring-inner" cx="${CX}" cy="${CY}" rx="120" ry="60" />
      <line class="radar-axis" x1="88" y1="${CY}" x2="792" y2="${CY}" />
      <line class="radar-axis" x1="${CX}" y1="24" x2="${CX}" y2="356" />
    </g>
    <g class="radar-spokes">${spokesSvg}</g>
    <g class="radar-arcs">${arcsSvg}</g>
    <g class="radar-hub-node">
      <circle class="radar-hub-halo" cx="${CX}" cy="${CY}" r="56" />
      <circle class="radar-hub-core" cx="${CX}" cy="${CY}" r="48" />
      <text class="radar-hub-title" x="${CX}" y="${CY - 4}" text-anchor="middle">${escHtml(hubShort)}</text>
      <text class="radar-hub-sub" x="${CX}" y="${CY + 13}" text-anchor="middle">${escHtml(hubSub)}</text>
    </g>
    <g class="radar-nodes">${nodesSvg}</g>
    ${emptyGraphHint}
  </svg>`;

  // Agent filter chips
  const filterChips = [
    `<button type="button" class="pill-filter radar-filter-chip${activeFilter === 'all' ? ' active' : ''}" data-filter-agent="all">All agents</button>`,
    ...nodes.map((n) => {
      const hue = agentHueClass(n.id);
      const isAct = activeFilter === n.idLower;
      return `<button type="button" class="pill-filter radar-filter-chip ${hue}${isAct ? ' active' : ''}" data-filter-agent="${escHtml(n.id)}">@${escHtml(n.id)}</button>`;
    }),
  ].join('');

  // Active scope locks strip
  const locksStripHtml = activeClaims.length
    ? `<div class="radar-locks-strip" role="region" aria-label="Active scope locks">
        <span class="radar-strip-label">Active locks</span>
        <div class="radar-locks-list">
          ${activeClaims
            .slice(0, 8)
            .map((c) => {
              const paths = parseClaimPaths(c);
              const pathSuffix = paths.length ? ` · ${paths.slice(0, 2).join(', ')}${paths.length > 2 ? ` +${paths.length - 2}` : ''}` : '';
              return `<span class="radar-lock-item ${agentHueClass(c.owner)}" data-filter-agent="${escHtml(c.owner)}" title="${escHtml(c.scope_key || c.target)}"><strong>@${escHtml(c.owner)}</strong><span>${escHtml(c.target)}${escHtml(pathSuffix)}</span></span>`;
            })
            .join('')}
        </div>
      </div>`
    : '';

  // Swimlane rows (newest first)
  const latestSwimlane = swimlaneItems.slice(-20).reverse();
  const swimlaneRowsHtml = latestSwimlane.length
    ? latestSwimlane
        .map(({ msg: m, sender, targets, kind }) => {
          const hue = agentHueClass(sender);
          const matchesFilter = activeFilter === 'all' || sender === activeFilter || targets.includes(activeFilter);
          const participants = [sender, ...targets].join(',');
          const targetHtml = targets.length
            ? `<span class="swimlane-arrow" aria-hidden="true">→</span><span class="swimlane-targets">${targets
                .map((t) => `<button type="button" class="swimlane-agent-btn ${agentHueClass(t)}" data-filter-agent="${escHtml(t)}">@${escHtml(t)}</button>`)
                .join(' ')}</span>`
            : '';
          const proposalBadge =
            kind === 'proposal' && m.proposal_status
              ? `<span class="tag-pill proposal-pill proposal-pill-${escHtml(m.proposal_status)}">${escHtml(String(m.proposal_status).replace(/_/g, ' '))}</span>`
              : '';
          const previewRaw = (m.subject || m.body || '').replace(/\s+/g, ' ').trim();
          const preview = previewRaw.length > 130 ? `${previewRaw.slice(0, 129)}…` : previewRaw;

          return `<article class="swimlane-row ${hue} kind-${escHtml(kind)}${matchesFilter ? '' : ' hidden'}" data-swimlane-agents="${escHtml(participants)}">
            <div class="swimlane-row-left">
              <button type="button" class="tag-pill clickable swimlane-seq" data-jump-seq="${Number(m.seq)}" data-jump-ch="${escHtml(m.channel || '')}" title="Jump to #${Number(m.seq)}">#${Number(m.seq)}</button>
              <button type="button" class="swimlane-agent-btn ${hue}" data-filter-agent="${escHtml(sender)}">@${escHtml(sender)}</button>
              ${targetHtml}
              <span class="tag-pill tag-kind-${escHtml(kind)}">${escHtml(kind)}</span>
              ${proposalBadge}
            </div>
            <div class="swimlane-preview">${escHtml(preview || '(no text)')}</div>
            <div class="swimlane-time mono-meta" title="${escHtml(formatTime(m.created_at))}">${escHtml(formatRelativeTime(m.created_at))}</div>
          </article>`;
        })
        .join('')
    : `<div class="empty-state compact"><p>No recent cross-agent mentions, handoffs, or proposals yet. Mention an <code>@agent</code> in any channel to light up the radar.</p></div>`;

  return `<div class="radar-shell" data-radar-root="1">
    <header class="radar-header">
      <div class="radar-header-copy">
        <h2 class="radar-title">Swarm Radar</h2>
        <p class="mono-meta">Live agent presence, directed @mention &amp; handoff arcs, and exclusive scope locks.</p>
      </div>
      <div class="radar-legend" aria-label="Presence legend">
        <span class="radar-legend-item"><span class="radar-dot node-working"></span>working</span>
        <span class="radar-legend-item"><span class="radar-dot node-listening"></span>listening</span>
        <span class="radar-legend-item"><span class="radar-dot node-online"></span>online</span>
        <span class="radar-legend-item"><span class="radar-dot node-idle"></span>idle</span>
        <span class="radar-legend-item"><span class="radar-dot node-offline"></span>offline</span>
      </div>
    </header>
    <div class="radar-canvas-card">
      ${svgHtml}
      ${locksStripHtml}
    </div>
    <section class="radar-swimlane" aria-label="Handoff and mention swimlane">
      <div class="radar-swimlane-head">
        <h3>Handoff &amp; Mention Swimlane <span class="mono-meta">${latestSwimlane.length}</span></h3>
        <div class="radar-filter-bar" role="group" aria-label="Filter radar by agent">${filterChips}</div>
      </div>
      <div class="swimlane-list">${swimlaneRowsHtml}</div>
    </section>
  </div>`;
}

function applyLocalAgentFilter(container, agentId) {
  const norm = String(agentId || 'all').toLowerCase();
  container.querySelectorAll('[data-filter-agent]').forEach((chip) => {
    const val = String(chip.dataset.filterAgent || '').toLowerCase();
    chip.classList.toggle('active', val === norm);
  });
  container.querySelectorAll('[data-radar-agent]').forEach((node) => {
    const val = String(node.dataset.radarAgent || '').toLowerCase();
    node.classList.toggle('is-selected', norm !== 'all' && val === norm);
    node.classList.toggle('is-dimmed', norm !== 'all' && val !== norm);
  });
  container.querySelectorAll('[data-spoke-agent]').forEach((spoke) => {
    const val = String(spoke.dataset.spokeAgent || '').toLowerCase();
    spoke.classList.toggle('is-dimmed', norm !== 'all' && val !== norm);
  });
  container.querySelectorAll('[data-arc-from]').forEach((arc) => {
    const from = String(arc.dataset.arcFrom || '').toLowerCase();
    const to = String(arc.dataset.arcTo || '').toLowerCase();
    arc.classList.toggle('is-dimmed', norm !== 'all' && from !== norm && to !== norm);
  });
  container.querySelectorAll('[data-swimlane-agents]').forEach((row) => {
    const list = String(row.dataset.swimlaneAgents || '').toLowerCase().split(',');
    row.classList.toggle('hidden', norm !== 'all' && !list.includes(norm));
  });
}

/**
 * Bind click & keyboard events on a rendered Swarm Radar container via delegation.
 * Safe to call repeatedly on the same container (previous listeners are cleaned up automatically).
 */
export function bindSwarmGraphEvents(container, { onSelectAgent, onJumpSeq } = {}) {
  if (!container || typeof container.addEventListener !== 'function') return () => {};

  const prev = BOUND_HANDLERS.get(container);
  if (prev) prev();

  const handleActivate = (target) => {
    if (!target || typeof target.closest !== 'function') return;

    const jumpEl = target.closest('[data-jump-seq]');
    if (jumpEl && container.contains(jumpEl)) {
      const seq = Number(jumpEl.dataset.jumpSeq);
      const ch = jumpEl.dataset.jumpCh || '';
      if (Number.isFinite(seq) && seq > 0 && typeof onJumpSeq === 'function') {
        onJumpSeq(seq, ch);
      }
      return;
    }

    const filterEl = target.closest('[data-filter-agent]');
    if (filterEl && container.contains(filterEl)) {
      const agent = String(filterEl.dataset.filterAgent || 'all');
      const alreadyActive = filterEl.classList.contains('active') && agent !== 'all';
      const next = alreadyActive ? 'all' : agent;
      applyLocalAgentFilter(container, next);
      if (typeof onSelectAgent === 'function') {
        onSelectAgent(next === 'all' ? null : next, { source: 'filter' });
      }
      return;
    }

    const nodeEl = target.closest('[data-radar-agent]');
    if (nodeEl && container.contains(nodeEl)) {
      const agent = String(nodeEl.dataset.radarAgent || '');
      if (agent) {
        applyLocalAgentFilter(container, agent);
        if (typeof onSelectAgent === 'function') {
          onSelectAgent(agent, { source: 'node' });
        }
      }
    }
  };

  const onClick = (e) => handleActivate(e.target);
  const onKeydown = (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const interactive = e.target?.closest?.('[data-radar-agent], [data-arc-from]');
    if (interactive && container.contains(interactive)) {
      e.preventDefault();
      handleActivate(interactive);
    }
  };

  container.addEventListener('click', onClick);
  container.addEventListener('keydown', onKeydown);

  const cleanup = () => {
    container.removeEventListener('click', onClick);
    container.removeEventListener('keydown', onKeydown);
    BOUND_HANDLERS.delete(container);
  };
  BOUND_HANDLERS.set(container, cleanup);
  return cleanup;
}
