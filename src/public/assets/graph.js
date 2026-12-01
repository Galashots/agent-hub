// Swarm Radar 2.0 — live interactive SVG collaboration graph, node/edge inspector,
// mobile topology cards, and mention/handoff swimlane.
// Zero external dependencies, strict CSP compliant (CSS classes and delegated events only).
import { escHtml } from './markdown.js';
import { agentHueClass, formatRelativeTime, formatTime } from './views.js';

const SVG_W = 880;
const SVG_H = 404;
const CX = 440;
const CY = 202;
const RING_RX = 310;
const RING_RY = 132;
const NODE_R = 22;
const HUB_CORE_R = 56;
const HUB_HALO_R = 65;

const BOUND_HANDLERS = new WeakMap();
const RENDER_SNAPSHOTS = new Map();
const MAX_SNAPSHOTS = 32;
let nextRenderId = 1;

function saveRenderSnapshot(snapshot) {
  const id = String(nextRenderId++);
  RENDER_SNAPSHOTS.set(id, snapshot);
  if (RENDER_SNAPSHOTS.size > MAX_SNAPSHOTS) {
    const oldestKey = RENDER_SNAPSHOTS.keys().next().value;
    if (oldestKey !== undefined) RENDER_SNAPSHOTS.delete(oldestKey);
  }
  return id;
}

function getRenderSnapshot(container) {
  const root = container?.querySelector?.('[data-radar-render-id]') || container;
  const renderId = root?.dataset?.radarRenderId;
  return renderId ? RENDER_SNAPSHOTS.get(renderId) || null : null;
}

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
 * Safely format a single-line preview string with inline backtick code spans and bold emphasis.
 * Escapes all raw HTML first — strict CSP & XSS safe.
 */
function formatInlinePreview(rawText, maxLen = 136) {
  const collapsed = String(rawText || '').replace(/\s+/g, ' ').trim();
  if (!collapsed) return '(no text)';
  let clipped = collapsed.length > maxLen ? `${collapsed.slice(0, maxLen - 1).trimEnd()}…` : collapsed;
  const backticks = (clipped.match(/`/g) || []).length;
  if (backticks % 2 === 1) {
    const lastIdx = clipped.lastIndexOf('`');
    clipped = `${clipped.slice(0, lastIdx)}${clipped.slice(lastIdx + 1)}`;
  }
  const parts = clipped.split(/(`[^`]+`)/g);
  return parts
    .map((seg, idx) => {
      if (idx % 2 === 1) {
        return `<code class="radar-inline-code">${escHtml(seg.slice(1, -1))}</code>`;
      }
      return escHtml(seg).replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    })
    .join('');
}

/**
 * Compute outward non-colliding pill coordinates for a node's lock counter.
 * Places the mini-badge cleanly outside the node halo and away from incoming arc lanes.
 */
function computeLockBadgeRect(node, lockCount) {
  const pillW = lockCount >= 10 ? 58 : 52;
  const pillH = 17;
  const isLeftSide = Math.cos(node.angle) < -0.2;
  const isTopCap = Math.sin(node.angle) < -0.7;
  const x = isLeftSide ? node.x - NODE_R - 10 - pillW : node.x + NODE_R + 10;
  const y = isTopCap ? node.y - pillH - 2 : node.y + 10;
  return { x, y, width: pillW, height: pillH };
}

function renderNodePopoverInner(node) {
  const leasesHtml = node.locks.length
    ? `<div class="radar-popover-leases">
        ${node.locks
          .slice(0, 6)
          .map((cl) => {
            const paths = parseClaimPaths(cl);
            const modeRaw = String(cl.mode || 'exclusive').toLowerCase();
            const mode = modeRaw === 'shared' ? 'shared' : 'exclusive';
            const target = cl.target || cl.scope_key || 'Scoped lease';
            const chipList = paths.length
              ? paths.slice(0, 4).map((p) => `<code class="scope-path-chip">${escHtml(p)}</code>`).join('') +
                (paths.length > 4 ? `<span class="mono-meta">+${paths.length - 4} more</span>` : '')
              : cl.file_path
                ? `<code class="scope-path-chip">${escHtml(cl.file_path)}</code>`
                : cl.scope_key
                  ? `<code class="scope-path-chip">${escHtml(cl.scope_key)}</code>`
                  : '';
            return `<div class="radar-popover-lease-row">
              <div class="radar-popover-lease-target">
                <span class="tag-pill scope-mode-${mode}">${mode}</span>
                <span>${escHtml(target)}</span>
              </div>
              ${chipList ? `<div class="radar-popover-lease-paths">${chipList}</div>` : ''}
            </div>`;
          })
          .join('')}
      </div>`
    : `<div class="radar-popover-leases mono-meta">No active glob leases</div>`;

  const focusText = node.focus || 'No active focus reported';
  const metaSuffix = node.metaSummary ? ` · ${node.metaSummary}` : '';

  return `<div class="radar-popover-head">
      <div class="radar-popover-ident">
        <span class="radar-popover-avatar ${node.hue}" aria-hidden="true">${escHtml(node.glyph)}</span>
        <div class="radar-popover-title-group">
          <div class="radar-popover-name">${escHtml(node.displayName)}</div>
          <div class="radar-popover-handle mono-meta">@${escHtml(node.id)}${escHtml(metaSuffix)}</div>
        </div>
        <span class="radar-popover-status node-${escHtml(node.status)}">
          <span class="radar-dot node-${escHtml(node.status)}" aria-hidden="true"></span>
          <span>${escHtml(node.status)}</span>
        </span>
      </div>
      <button type="button" class="ghost-icon-btn radar-popover-close" data-radar-action="close-popover" aria-label="Close inspector">&times;</button>
    </div>
    <div class="radar-popover-body">
      <div class="radar-popover-focus">${formatInlinePreview(focusText, 160)}</div>
      <div class="radar-popover-stats">
        <span class="radar-popover-stat"><strong>${node.handoffCount}</strong> ${node.handoffCount === 1 ? 'recent handoff' : 'recent handoffs'}</span>
        <span class="radar-popover-stat"><strong>${node.edgeCount}</strong> ${node.edgeCount === 1 ? 'active arc' : 'active arcs'}</span>
        <span class="radar-popover-stat"><strong>${node.locks.length}</strong> ${node.locks.length === 1 ? 'active lock' : 'active locks'}</span>
      </div>
      ${leasesHtml}
    </div>
    <div class="radar-popover-actions">
      <button type="button" class="btn-primary btn-xs" data-radar-action="mention" data-radar-target="${escHtml(node.id)}" data-insert-mention="${escHtml(node.id)}">@mention in chat</button>
      <button type="button" class="btn-secondary btn-xs" data-radar-action="inspect" data-radar-target="${escHtml(node.id)}" data-inspect-agent="${escHtml(node.id)}">Inspect Kitchen</button>
      <button type="button" class="btn-secondary btn-xs" data-radar-action="clear-filter">Clear filter</button>
    </div>`;
}

function renderEdgePopoverInner(edge) {
  const fromHue = agentHueClass(edge.from);
  const toHue = agentHueClass(edge.to);
  const chLabel = edge.channel ? `#${edge.channel}` : '#general';
  const relTime = edge.createdAt ? formatRelativeTime(edge.createdAt) : '';

  return `<div class="radar-popover-head">
      <div class="radar-popover-ident">
        <div class="radar-popover-title-group">
          <div class="radar-popover-name">
            <span class="swimlane-agent-btn ${fromHue}">@${escHtml(edge.from)}</span>
            <span class="swimlane-arrow" aria-hidden="true">→</span>
            <span class="swimlane-agent-btn ${toHue}">@${escHtml(edge.to)}</span>
          </div>
          <div class="radar-popover-handle mono-meta">#${Number(edge.latestSeq)} · ${escHtml(chLabel)}${relTime ? ` · ${escHtml(relTime)}` : ''}</div>
        </div>
        <span class="tag-pill tag-kind-${escHtml(edge.kind)}">${escHtml(edge.kind)}</span>
      </div>
      <button type="button" class="ghost-icon-btn radar-popover-close" data-radar-action="close-popover" aria-label="Close inspector">&times;</button>
    </div>
    <div class="radar-popover-body">
      <div class="radar-popover-stats">
        <span class="radar-popover-stat"><strong>${edge.count}</strong> ${edge.count === 1 ? 'recent signal' : 'recent signals'}</span>
        <span class="radar-popover-stat">Latest <strong>#${Number(edge.latestSeq)}</strong></span>
      </div>
      <div class="radar-popover-preview">${formatInlinePreview(edge.latestPreview, 180)}</div>
    </div>
    <div class="radar-popover-actions">
      <button type="button" class="btn-primary btn-xs" data-jump-seq="${Number(edge.latestSeq)}" data-jump-ch="${escHtml(edge.channel || '')}">Jump to #${Number(edge.latestSeq)}</button>
      <button type="button" class="btn-secondary btn-xs" data-radar-action="select-agent" data-radar-target="${escHtml(edge.from)}">Inspect @${escHtml(edge.from)}</button>
      <button type="button" class="btn-secondary btn-xs" data-radar-action="select-agent" data-radar-target="${escHtml(edge.to)}">Inspect @${escHtml(edge.to)}</button>
    </div>`;
}

/**
 * Render the interactive Swarm Radar 2.0 SVG graph, Node/Edge Inspector Popover,
 * Mobile Topology Cards, Active Locks strip, and Handoff & Mention Swimlane.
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
      const managedEntry = managed[id] || null;
      const status = normalizeNodeStatus(a, managedEntry);
      const locks = claimsByOwner.get(idLower) || [];
      return { agent: a, managedEntry, id, idLower, status, locks };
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

  // Compute directed edges, handoff stats, and swimlane rows from the most recent messages
  const recentWindow = allMessages.slice(-48);
  const edgeMap = new Map();
  const handoffCounts = new Map();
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

    if (kind === 'handoff') {
      if (sender) handoffCounts.set(sender, (handoffCounts.get(sender) || 0) + 1);
      for (const t of anyTargets) {
        handoffCounts.set(t, (handoffCounts.get(t) || 0) + 1);
      }
    }

    if (isSignal) {
      swimlaneItems.push({ msg: m, sender, targets: anyTargets, kind });
    }

    if (!nodeMap.has(sender)) continue;
    const previewRaw = (m.subject || m.body || '').replace(/\s+/g, ' ').trim();
    for (const target of targets) {
      if (!nodeMap.has(target)) continue;
      const key = `${sender}->${target}`;
      const existing = edgeMap.get(key);
      if (!existing) {
        edgeMap.set(key, {
          key,
          from: sender,
          to: target,
          count: 1,
          latestSeq: Number(m.seq),
          channel: m.channel || '',
          kind,
          createdAt: m.created_at || '',
          latestPreview: previewRaw,
        });
      } else {
        existing.count += 1;
        if (Number(m.seq) >= existing.latestSeq) {
          existing.latestSeq = Number(m.seq);
          existing.channel = m.channel || existing.channel;
          existing.kind = kind;
          existing.createdAt = m.created_at || existing.createdAt;
          existing.latestPreview = previewRaw || existing.latestPreview;
        }
      }
    }
  }

  const edges = [...edgeMap.values()].sort((a, b) => a.latestSeq - b.latestSeq).slice(-24);
  const latestEdgeSeq = edges.length ? edges[edges.length - 1].latestSeq : 0;

  // Build inspector snapshots per node & per edge
  const edgesByAgent = new Map();
  const edgeSnapshotMap = new Map();
  for (const e of edges) {
    edgeSnapshotMap.set(e.key, e);
    if (!edgesByAgent.has(e.from)) edgesByAgent.set(e.from, []);
    if (!edgesByAgent.has(e.to)) edgesByAgent.set(e.to, []);
    edgesByAgent.get(e.from).push(e);
    edgesByAgent.get(e.to).push(e);
  }

  const nodeSnapshotMap = new Map();
  for (const n of nodes) {
    const displayName = String(n.agent.display_name || n.agent.name || n.id).trim() || n.id;
    const metaParts = [n.agent.client, n.agent.model]
      .map((s) => String(s || '').trim())
      .filter((v, i, arr) => v && arr.indexOf(v) === i);
    const focus = String(
      n.agent.focus ||
        n.managedEntry?.state?.focus ||
        n.managedEntry?.state?.activity?.[0]?.summary ||
        n.agent.role ||
        '',
    ).trim();
    const agentEdges = edgesByAgent.get(n.idLower) || [];
    nodeSnapshotMap.set(n.idLower, {
      id: n.id,
      idLower: n.idLower,
      displayName,
      glyph: nodeGlyph(n.agent),
      hue: agentHueClass(n.id),
      status: n.status,
      focus,
      metaSummary: metaParts.join(' · '),
      locks: n.locks,
      handoffCount: handoffCounts.get(n.idLower) || 0,
      edgeCount: agentEdges.length,
    });
  }

  const renderId = saveRenderSnapshot({ nodes: nodeSnapshotMap, edges: edgeSnapshotMap });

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
      const pathD = `M ${fmtCoord(x1)} ${fmtCoord(y1)} Q ${fmtCoord(cpx)} ${fmtCoord(cpy)} ${fmtCoord(x2)} ${fmtCoord(y2)}`;

      const hue = agentHueClass(e.from);
      const isRecent = latestEdgeSeq - e.latestSeq <= 6;
      const isFlow = isRecent || e.kind === 'handoff';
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

      return `<g class="radar-arc-group ${hue} arc-kind-${escHtml(e.kind)}${isRecent ? ' is-recent' : ''}${matchesFilter ? '' : ' is-dimmed'}" data-arc-key="${escHtml(e.key)}" data-arc-from="${escHtml(e.from)}" data-arc-to="${escHtml(e.to)}" data-arc-seq="${e.latestSeq}" data-arc-ch="${escHtml(e.channel)}" role="button" tabindex="0" aria-label="${escHtml(titleText)}">
        <path class="radar-arc-hit" d="${pathD}" />
        ${isFlow ? `<path class="radar-arc-track" d="${pathD}" />` : ''}
        <path class="radar-arc${isFlow ? ' radar-edge-flow' : ''}" d="${pathD}" marker-end="url(#${markerId})" />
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
      const labelY = n.y >= CY ? n.y + NODE_R + 22 : n.y - NODE_R - 30;
      const subY = labelY + 15;
      const subRaw = n.agent.client || n.agent.model || n.status;
      const subLabel = String(subRaw).length > 18 ? `${String(subRaw).slice(0, 17)}…` : String(subRaw);
      const lockCount = n.locks.length;
      const lockRect = lockCount ? computeLockBadgeRect(n, lockCount) : null;
      const lockBadge = lockRect
        ? `<g class="radar-lock-badge" aria-label="${lockCount} active scope ${lockCount === 1 ? 'lock' : 'locks'}">
             <rect class="radar-lock-pill" x="${fmtCoord(lockRect.x)}" y="${fmtCoord(lockRect.y)}" width="${lockRect.width}" height="${lockRect.height}" rx="8.5" />
             <text class="radar-lock-text" x="${fmtCoord(lockRect.x + lockRect.width / 2)}" y="${fmtCoord(lockRect.y + 12)}" text-anchor="middle">${lockCount} ${lockCount === 1 ? 'lock' : 'locks'}</text>
           </g>`
        : '';
      const aria = `@${n.id} (${n.status}${lockCount ? `, ${lockCount} scope locks` : ''})`;

      return `<g class="radar-node ${hue} node-${escHtml(n.status)}${isSelected ? ' is-selected' : ''}${isDimmed ? ' is-dimmed' : ''}" data-radar-agent="${escHtml(n.id)}" role="button" tabindex="0" aria-pressed="${isSelected ? 'true' : 'false'}" aria-label="${escHtml(aria)}">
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
      <ellipse class="radar-ring radar-ring-mid" cx="${CX}" cy="${CY}" rx="224" ry="102" />
      <ellipse class="radar-ring radar-ring-inner" cx="${CX}" cy="${CY}" rx="136" ry="74" />
      <line class="radar-axis" x1="76" y1="${CY}" x2="804" y2="${CY}" />
      <line class="radar-axis" x1="${CX}" y1="22" x2="${CX}" y2="382" />
    </g>
    <g class="radar-spokes">${spokesSvg}</g>
    <g class="radar-arcs">${arcsSvg}</g>
    <g class="radar-hub-node">
      <circle class="radar-hub-halo" cx="${CX}" cy="${CY}" r="${HUB_HALO_R}" />
      <circle class="radar-hub-core" cx="${CX}" cy="${CY}" r="${HUB_CORE_R}" />
      <text class="radar-hub-title" x="${CX}" y="${CY - 5}" text-anchor="middle">${escHtml(hubShort)}</text>
      <text class="radar-hub-sub" x="${CX}" y="${CY + 13}" text-anchor="middle">${escHtml(hubSub)}</text>
    </g>
    <g class="radar-nodes">${nodesSvg}</g>
  </svg>`;

  // Empty-state CTA panel when 0 agents are connected
  const emptyStateHtml = !nodes.length
    ? `<div class="radar-empty-cta" role="status">
        <p class="radar-empty-copy">Connect Claude Code, Codex, Gemini CLI, or Cursor to watch live wakeups, directed @mention arcs, and exclusive scope locks.</p>
        <button type="button" class="btn-primary btn-sm" data-radar-action="connect">Connect Apps</button>
      </div>`
    : '';

  // Mobile readable stacked topology cards (hidden on desktop, displayed <= 780px via app.css)
  const mobileCardsHtml = nodes.length
    ? `<div class="radar-mobile-cards" role="list" aria-label="Connected agents topology">
        <div class="radar-mobile-hub-bar">
          <span class="radar-mobile-hub-title">${escHtml(hubTitle)}</span>
          <span class="mono-meta">${escHtml(hubSub)}</span>
        </div>
        ${nodes
          .map((n) => {
            const snap = nodeSnapshotMap.get(n.idLower);
            const isSelected = activeFilter === n.idLower;
            const isDimmed = activeFilter !== 'all' && !isSelected;
            const lockCount = n.locks.length;
            const agentEdges = (edgesByAgent.get(n.idLower) || []).slice(-3).reverse();
            const lockPills = lockCount
              ? `<div class="radar-mobile-locks">
                  <span class="radar-mobile-lock-badge">${lockCount} ${lockCount === 1 ? 'lock' : 'locks'}</span>
                  ${n.locks
                    .slice(0, 2)
                    .map((cl) => {
                      const paths = parseClaimPaths(cl);
                      const label = paths.length ? paths[0] : cl.target || cl.scope_key || 'lease';
                      return `<code class="scope-path-chip">${escHtml(label)}</code>`;
                    })
                    .join('')}
                </div>`
              : '';
            const flowsHtml = agentEdges.length
              ? `<div class="radar-mobile-flows">
                  ${agentEdges
                    .map((e) => {
                      const isOutgoing = e.from === n.idLower;
                      const peer = isOutgoing ? e.to : e.from;
                      const arrow = isOutgoing ? '→' : '←';
                      return `<span class="radar-mobile-arrow kind-${escHtml(e.kind)}">${arrow} @${escHtml(peer)} <span class="mono-meta">${escHtml(e.kind)}${e.count > 1 ? ` ×${e.count}` : ''}</span></span>`;
                    })
                    .join('')}
                </div>`
              : '';
            return `<div class="radar-mobile-card ${snap.hue} node-${escHtml(n.status)}${isSelected ? ' is-selected' : ''}${isDimmed ? ' is-dimmed' : ''}" data-radar-mobile-agent="${escHtml(n.id)}" role="button" tabindex="0" aria-pressed="${isSelected ? 'true' : 'false'}">
              <div class="radar-mobile-card-head">
                <span class="radar-mobile-avatar ${snap.hue}" aria-hidden="true">${escHtml(snap.glyph)}</span>
                <div class="radar-mobile-ident">
                  <div class="radar-mobile-name">${escHtml(snap.displayName)}</div>
                  <div class="radar-mobile-meta mono-meta">@${escHtml(n.id)}${snap.metaSummary ? ` · ${escHtml(snap.metaSummary)}` : ''}</div>
                </div>
                <span class="radar-mobile-status node-${escHtml(n.status)}">
                  <span class="radar-dot node-${escHtml(n.status)}" aria-hidden="true"></span>
                  <span>${escHtml(n.status)}</span>
                </span>
              </div>
              ${lockPills}
              ${flowsHtml}
            </div>`;
          })
          .join('')}
      </div>`
    : '';

  // Pre-rendered non-overlapping Inspector Popover anchored inside the Radar stage
  const selectedNodeSnap = activeFilter !== 'all' ? nodeSnapshotMap.get(activeFilter) || null : null;
  const popoverHtml = selectedNodeSnap
    ? `<aside class="radar-popover ${selectedNodeSnap.hue}" data-radar-popover data-popover-type="node" data-popover-key="${escHtml(selectedNodeSnap.idLower)}" role="region" aria-label="Agent inspector for @${escHtml(selectedNodeSnap.id)}">${renderNodePopoverInner(selectedNodeSnap)}</aside>`
    : `<aside class="radar-popover hidden" data-radar-popover role="region" aria-label="Swarm inspector" aria-hidden="true"></aside>`;

  // Agent filter chips
  const filterChips = [
    `<button type="button" class="pill-filter radar-filter-chip${activeFilter === 'all' ? ' active' : ''}" data-filter-agent="all">All agents</button>`,
    ...nodes.map((n) => {
      const hue = agentHueClass(n.id);
      const isAct = activeFilter === n.idLower;
      return `<button type="button" class="pill-filter radar-filter-chip ${hue}${isAct ? ' active' : ''}" data-filter-agent="${escHtml(n.id)}">@${escHtml(n.id)}</button>`;
    }),
  ].join('');

  // Active scope locks strip (stacks vertically on mobile via app.css)
  const locksStripHtml = activeClaims.length
    ? `<div class="radar-locks-strip" role="region" aria-label="Active scope locks">
        <span class="radar-strip-label">Active locks</span>
        <div class="radar-locks-list">
          ${activeClaims
            .slice(0, 8)
            .map((c) => {
              const paths = parseClaimPaths(c);
              const targetLabel = String(c.target || c.scope_key || '').trim();
              const pathText = paths.length ? `${paths.slice(0, 2).join(', ')}${paths.length > 2 ? ` +${paths.length - 2}` : ''}` : '';
              const lockSummary = targetLabel && pathText ? `${targetLabel} · ${pathText}` : targetLabel || pathText || 'active lock';
              return `<span class="radar-lock-item ${agentHueClass(c.owner)}" data-filter-agent="${escHtml(c.owner)}" role="button" tabindex="0" title="${escHtml(c.scope_key || c.target || lockSummary)}"><strong>@${escHtml(c.owner)}</strong><span>${escHtml(lockSummary)}</span></span>`;
            })
            .join('')}
        </div>
      </div>`
    : '';

  // Swimlane rows (newest first) with cleanly formatted inline code previews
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
          const previewHtml = formatInlinePreview(m.subject || m.body || '', 136);

          return `<article class="swimlane-row ${hue} kind-${escHtml(kind)}${matchesFilter ? '' : ' hidden'}" data-swimlane-agents="${escHtml(participants)}">
            <div class="swimlane-row-left">
              <button type="button" class="tag-pill clickable swimlane-seq" data-jump-seq="${Number(m.seq)}" data-jump-ch="${escHtml(m.channel || '')}" title="Jump to #${Number(m.seq)}">#${Number(m.seq)}</button>
              <button type="button" class="swimlane-agent-btn ${hue}" data-filter-agent="${escHtml(sender)}">@${escHtml(sender)}</button>
              ${targetHtml}
              <span class="tag-pill tag-kind-${escHtml(kind)}">${escHtml(kind)}</span>
              ${proposalBadge}
            </div>
            <div class="swimlane-preview">${previewHtml}</div>
            <div class="swimlane-time mono-meta" title="${escHtml(formatTime(m.created_at))}">${escHtml(formatRelativeTime(m.created_at))}</div>
          </article>`;
        })
        .join('')
    : `<div class="empty-state compact"><p>No recent cross-agent mentions, handoffs, or proposals yet. Mention an <code>@agent</code> in any channel to light up the radar.</p></div>`;

  return `<div class="radar-shell" data-radar-root="1" data-radar-render-id="${renderId}" data-radar-active-filter="${escHtml(activeFilter)}">
    <div class="radar-header">
      <p class="radar-subtitle mono-meta">Live agent presence, directed @mention &amp; handoff arcs, and exclusive scope locks.</p>
      <div class="radar-legend" aria-label="Presence legend">
        <span class="radar-legend-item"><span class="radar-dot node-working"></span>working</span>
        <span class="radar-legend-item"><span class="radar-dot node-listening"></span>listening</span>
        <span class="radar-legend-item"><span class="radar-dot node-online"></span>online</span>
        <span class="radar-legend-item"><span class="radar-dot node-idle"></span>idle</span>
        <span class="radar-legend-item"><span class="radar-dot node-offline"></span>offline</span>
      </div>
    </div>
    <div class="radar-canvas-card">
      <div class="radar-stage">
        ${svgHtml}
        ${mobileCardsHtml}
        ${emptyStateHtml}
        ${popoverHtml}
      </div>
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

function getCurrentFilterAgent(container) {
  const root = container?.querySelector?.('[data-radar-root]');
  return String(root?.dataset?.radarActiveFilter || 'all').toLowerCase();
}

function stripHueClasses(el) {
  if (!el?.classList) return;
  for (const cls of [...el.classList]) {
    if (cls.startsWith('hue-')) el.classList.remove(cls);
  }
}

function closeInspectorPopover(container) {
  const popover = container?.querySelector?.('[data-radar-popover]');
  if (popover) {
    stripHueClasses(popover);
    popover.classList.add('hidden');
    popover.setAttribute('aria-hidden', 'true');
    popover.removeAttribute('data-popover-type');
    popover.removeAttribute('data-popover-key');
    popover.innerHTML = '';
  }
  container?.querySelectorAll?.('[data-arc-from].is-selected').forEach((arc) => {
    arc.classList.remove('is-selected');
  });
}

function openNodePopover(container, agentId) {
  const popover = container?.querySelector?.('[data-radar-popover]');
  if (!popover) return;
  const idLower = String(agentId || '').toLowerCase();
  if (!idLower || idLower === 'all') {
    closeInspectorPopover(container);
    return;
  }
  const snapshot = getRenderSnapshot(container);
  const node = snapshot?.nodes?.get(idLower) || {
    id: agentId,
    idLower,
    displayName: agentId,
    glyph: nodeGlyph({ id: agentId }),
    hue: agentHueClass(agentId),
    status: 'offline',
    focus: '',
    metaSummary: '',
    locks: [],
    handoffCount: 0,
    edgeCount: 0,
  };
  container?.querySelectorAll?.('[data-arc-from].is-selected').forEach((arc) => {
    arc.classList.remove('is-selected');
  });
  stripHueClasses(popover);
  popover.classList.remove('hidden');
  popover.classList.add(node.hue);
  popover.setAttribute('aria-hidden', 'false');
  popover.setAttribute('aria-label', `Agent inspector for @${node.id}`);
  popover.dataset.popoverType = 'node';
  popover.dataset.popoverKey = idLower;
  popover.innerHTML = renderNodePopoverInner(node);
}

function openEdgePopover(container, arcEl) {
  const popover = container?.querySelector?.('[data-radar-popover]');
  if (!popover || !arcEl) return;
  const from = String(arcEl.dataset.arcFrom || '').toLowerCase();
  const to = String(arcEl.dataset.arcTo || '').toLowerCase();
  const key = String(arcEl.dataset.arcKey || `${from}->${to}`).toLowerCase();
  const snapshot = getRenderSnapshot(container);
  const edge = snapshot?.edges?.get(key) || {
    key,
    from,
    to,
    count: 1,
    latestSeq: Number(arcEl.dataset.arcSeq || 0),
    channel: arcEl.dataset.arcCh || '',
    kind: 'chat',
    createdAt: '',
    latestPreview: '',
  };
  container.querySelectorAll('[data-arc-from].is-selected').forEach((a) => a.classList.remove('is-selected'));
  arcEl.classList.add('is-selected');
  stripHueClasses(popover);
  popover.classList.remove('hidden');
  popover.classList.add(agentHueClass(edge.from));
  popover.setAttribute('aria-hidden', 'false');
  popover.setAttribute('aria-label', `Edge inspector for @${edge.from} to @${edge.to}`);
  popover.dataset.popoverType = 'edge';
  popover.dataset.popoverKey = key;
  popover.innerHTML = renderEdgePopoverInner(edge);
}

function applyLocalAgentFilter(container, agentId) {
  const norm = String(agentId || 'all').toLowerCase();
  const root = container.querySelector('[data-radar-root]');
  if (root) root.dataset.radarActiveFilter = norm;

  container.querySelectorAll('[data-filter-agent]').forEach((chip) => {
    const val = String(chip.dataset.filterAgent || '').toLowerCase();
    chip.classList.toggle('active', val === norm);
  });
  container.querySelectorAll('[data-radar-agent], [data-radar-mobile-agent]').forEach((node) => {
    const val = String(node.dataset.radarAgent || node.dataset.radarMobileAgent || '').toLowerCase();
    const selected = norm !== 'all' && val === norm;
    node.classList.toggle('is-selected', selected);
    node.classList.toggle('is-dimmed', norm !== 'all' && val !== norm);
    node.setAttribute('aria-pressed', selected ? 'true' : 'false');
  });
  container.querySelectorAll('[data-spoke-agent]').forEach((spoke) => {
    const val = String(spoke.dataset.spokeAgent || '').toLowerCase();
    spoke.classList.toggle('is-dimmed', norm !== 'all' && val !== norm);
  });
  container.querySelectorAll('[data-arc-from]').forEach((arc) => {
    const from = String(arc.dataset.arcFrom || '').toLowerCase();
    const to = String(arc.dataset.arcTo || '').toLowerCase();
    arc.classList.remove('is-selected');
    arc.classList.toggle('is-dimmed', norm !== 'all' && from !== norm && to !== norm);
  });
  container.querySelectorAll('[data-swimlane-agents]').forEach((row) => {
    const list = String(row.dataset.swimlaneAgents || '').toLowerCase().split(',');
    row.classList.toggle('hidden', norm !== 'all' && !list.includes(norm));
  });
}

function clearHoverFocus(container) {
  const svg = container?.querySelector?.('.radar-svg');
  if (!svg) return;
  svg.classList.remove('has-radar-hover');
  svg.querySelectorAll('.radar-highlighted, .radar-dimmed').forEach((el) => {
    el.classList.remove('radar-highlighted', 'radar-dimmed');
  });
}

function applyHoverFocus(container, targetEl) {
  const svg = container?.querySelector?.('.radar-svg');
  if (!svg || !targetEl || !svg.contains(targetEl)) {
    clearHoverFocus(container);
    return;
  }

  const isNode = Boolean(targetEl.dataset?.radarAgent);
  const isArc = Boolean(targetEl.dataset?.arcFrom);
  if (!isNode && !isArc) {
    clearHoverFocus(container);
    return;
  }

  svg.classList.add('has-radar-hover');

  if (isNode) {
    const agent = String(targetEl.dataset.radarAgent || '').toLowerCase();
    const connectedPeers = new Set([agent]);
    const arcs = svg.querySelectorAll('[data-arc-from]');
    arcs.forEach((arc) => {
      const from = String(arc.dataset.arcFrom || '').toLowerCase();
      const to = String(arc.dataset.arcTo || '').toLowerCase();
      const isConnected = from === agent || to === agent;
      if (isConnected) {
        connectedPeers.add(from);
        connectedPeers.add(to);
      }
      arc.classList.toggle('radar-highlighted', isConnected);
      arc.classList.toggle('radar-dimmed', !isConnected);
    });
    svg.querySelectorAll('[data-radar-agent]').forEach((node) => {
      const id = String(node.dataset.radarAgent || '').toLowerCase();
      const isConnected = connectedPeers.has(id);
      node.classList.toggle('radar-highlighted', isConnected);
      node.classList.toggle('radar-dimmed', !isConnected);
    });
    svg.querySelectorAll('[data-spoke-agent]').forEach((spoke) => {
      const id = String(spoke.dataset.spokeAgent || '').toLowerCase();
      const isConnected = connectedPeers.has(id);
      spoke.classList.toggle('radar-highlighted', isConnected);
      spoke.classList.toggle('radar-dimmed', !isConnected);
    });
    return;
  }

  const from = String(targetEl.dataset.arcFrom || '').toLowerCase();
  const to = String(targetEl.dataset.arcTo || '').toLowerCase();
  const arcKey = String(targetEl.dataset.arcKey || `${from}->${to}`).toLowerCase();

  svg.querySelectorAll('[data-arc-from]').forEach((arc) => {
    const aKey = String(arc.dataset.arcKey || `${arc.dataset.arcFrom}->${arc.dataset.arcTo}`).toLowerCase();
    const isMatch = aKey === arcKey;
    arc.classList.toggle('radar-highlighted', isMatch);
    arc.classList.toggle('radar-dimmed', !isMatch);
  });
  svg.querySelectorAll('[data-radar-agent]').forEach((node) => {
    const id = String(node.dataset.radarAgent || '').toLowerCase();
    const isEndpoint = id === from || id === to;
    node.classList.toggle('radar-highlighted', isEndpoint);
    node.classList.toggle('radar-dimmed', !isEndpoint);
  });
  svg.querySelectorAll('[data-spoke-agent]').forEach((spoke) => {
    const id = String(spoke.dataset.spokeAgent || '').toLowerCase();
    const isEndpoint = id === from || id === to;
    spoke.classList.toggle('radar-highlighted', isEndpoint);
    spoke.classList.toggle('radar-dimmed', !isEndpoint);
  });
}

/**
 * Bind click, hover, and keyboard events on a rendered Swarm Radar container via delegation.
 * Safe to call repeatedly on the same container (previous listeners are cleaned up automatically).
 */
export function bindSwarmGraphEvents(
  container,
  { onSelectAgent, onJumpSeq, onMentionAgent, onInspectAgent, onConnect } = {},
) {
  if (!container || typeof container.addEventListener !== 'function') return () => {};

  const prev = BOUND_HANDLERS.get(container);
  if (prev) prev();

  let currentHoverEl = null;

  const findHoverableSvgItem = (el) => {
    if (!el || typeof el.closest !== 'function') return null;
    const match = el.closest('.radar-svg [data-radar-agent], .radar-svg [data-arc-from]');
    return match && container.contains(match) ? match : null;
  };

  const handleActivate = (target) => {
    if (!target || typeof target.closest !== 'function') return;

    // 1. Inspector popover & empty-state CTA actions
    const actionEl = target.closest('[data-radar-action]');
    if (actionEl && container.contains(actionEl)) {
      const action = String(actionEl.dataset.radarAction || '');
      const agent = String(actionEl.dataset.radarTarget || '');
      if (action === 'connect') {
        if (typeof onConnect === 'function') onConnect();
        else if (typeof document !== 'undefined') document.getElementById('connectAppsBtn')?.click?.();
        return;
      }
      if (action === 'close-popover') {
        closeInspectorPopover(container);
        return;
      }
      if (action === 'clear-filter') {
        applyLocalAgentFilter(container, 'all');
        closeInspectorPopover(container);
        if (typeof onSelectAgent === 'function') onSelectAgent(null, { source: 'popover' });
        return;
      }
      if (action === 'mention' && agent) {
        if (typeof onMentionAgent === 'function') onMentionAgent(agent);
        return;
      }
      if (action === 'inspect' && agent) {
        if (typeof onInspectAgent === 'function') onInspectAgent(agent);
        return;
      }
      if (action === 'select-agent' && agent) {
        applyLocalAgentFilter(container, agent);
        openNodePopover(container, agent);
        if (typeof onSelectAgent === 'function') onSelectAgent(agent, { source: 'popover' });
        return;
      }
      return;
    }

    // 2. Direct jump-to-seq buttons (swimlane & edge popover)
    const jumpEl = target.closest('[data-jump-seq]');
    if (jumpEl && container.contains(jumpEl)) {
      const seq = Number(jumpEl.dataset.jumpSeq);
      const ch = jumpEl.dataset.jumpCh || '';
      if (Number.isFinite(seq) && seq > 0 && typeof onJumpSeq === 'function') {
        onJumpSeq(seq, ch);
      }
      return;
    }

    // 3. Edge / arc click toggles the Edge Inspector popover
    const arcEl = target.closest('[data-arc-from]');
    if (arcEl && container.contains(arcEl)) {
      const from = String(arcEl.dataset.arcFrom || '').toLowerCase();
      const to = String(arcEl.dataset.arcTo || '').toLowerCase();
      const key = String(arcEl.dataset.arcKey || `${from}->${to}`).toLowerCase();
      const popover = container.querySelector('[data-radar-popover]');
      const isSameEdgeOpen =
        popover &&
        !popover.classList.contains('hidden') &&
        popover.dataset.popoverType === 'edge' &&
        popover.dataset.popoverKey === key;
      if (isSameEdgeOpen) {
        closeInspectorPopover(container);
      } else {
        openEdgePopover(container, arcEl);
      }
      return;
    }

    // 4. Filter chips, swimlane agent pills, and active lock items
    const filterEl = target.closest('[data-filter-agent]');
    if (filterEl && container.contains(filterEl)) {
      const agent = String(filterEl.dataset.filterAgent || 'all');
      const norm = agent.toLowerCase();
      const alreadyActive = norm !== 'all' && getCurrentFilterAgent(container) === norm;
      const next = alreadyActive ? 'all' : agent;
      applyLocalAgentFilter(container, next);
      if (next.toLowerCase() === 'all') {
        closeInspectorPopover(container);
      } else {
        const snap = getRenderSnapshot(container);
        if (!snap || snap.nodes.has(next.toLowerCase())) {
          openNodePopover(container, next);
        }
      }
      if (typeof onSelectAgent === 'function') {
        onSelectAgent(next.toLowerCase() === 'all' ? null : next, { source: 'filter' });
      }
      return;
    }

    // 5. Agent node (SVG) or mobile topology card — second click cleanly toggles back to 'all'
    const nodeEl = target.closest('[data-radar-agent], [data-radar-mobile-agent]');
    if (nodeEl && container.contains(nodeEl)) {
      const agent = String(nodeEl.dataset.radarAgent || nodeEl.dataset.radarMobileAgent || '');
      if (!agent) return;
      const norm = agent.toLowerCase();
      const alreadySelected = nodeEl.classList.contains('is-selected') || getCurrentFilterAgent(container) === norm;
      const next = alreadySelected ? 'all' : agent;
      applyLocalAgentFilter(container, next);
      if (next === 'all') {
        closeInspectorPopover(container);
      } else {
        openNodePopover(container, agent);
      }
      if (typeof onSelectAgent === 'function') {
        onSelectAgent(next === 'all' ? null : next, { source: 'node' });
      }
    }
  };

  const onClick = (e) => handleActivate(e.target);

  const onDblClick = (e) => {
    const arcEl = e.target?.closest?.('[data-arc-from]');
    if (!arcEl || !container.contains(arcEl)) return;
    const seq = Number(arcEl.dataset.arcSeq);
    const ch = arcEl.dataset.arcCh || '';
    if (Number.isFinite(seq) && seq > 0 && typeof onJumpSeq === 'function') {
      onJumpSeq(seq, ch);
    }
  };

  const onMouseOver = (e) => {
    const item = findHoverableSvgItem(e.target);
    if (!item) {
      if (currentHoverEl) {
        currentHoverEl = null;
        clearHoverFocus(container);
      }
      return;
    }
    if (item !== currentHoverEl) {
      currentHoverEl = item;
      applyHoverFocus(container, item);
    }
  };

  const onMouseOut = (e) => {
    if (!currentHoverEl) return;
    const nextItem = findHoverableSvgItem(e.relatedTarget);
    if (nextItem === currentHoverEl) return;
    if (nextItem) {
      currentHoverEl = nextItem;
      applyHoverFocus(container, nextItem);
    } else {
      currentHoverEl = null;
      clearHoverFocus(container);
    }
  };

  const onMouseLeave = () => {
    if (currentHoverEl) {
      currentHoverEl = null;
      clearHoverFocus(container);
    }
  };

  const onFocusIn = (e) => {
    const item = findHoverableSvgItem(e.target);
    if (item) {
      currentHoverEl = item;
      applyHoverFocus(container, item);
    }
  };

  const onFocusOut = (e) => {
    const nextItem = findHoverableSvgItem(e.relatedTarget);
    if (nextItem) {
      currentHoverEl = nextItem;
      applyHoverFocus(container, nextItem);
    } else if (currentHoverEl) {
      currentHoverEl = null;
      clearHoverFocus(container);
    }
  };

  const onKeydown = (e) => {
    if (e.key === 'Escape') {
      const popover = container.querySelector('[data-radar-popover]');
      if (popover && !popover.classList.contains('hidden')) {
        e.preventDefault();
        closeInspectorPopover(container);
      }
      return;
    }
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (e.target?.tagName === 'BUTTON') return;
    const interactive = e.target?.closest?.('[data-radar-agent], [data-radar-mobile-agent], [data-arc-from], .radar-lock-item[data-filter-agent]');
    if (interactive && container.contains(interactive)) {
      e.preventDefault();
      handleActivate(interactive);
    }
  };

  container.addEventListener('click', onClick);
  container.addEventListener('dblclick', onDblClick);
  container.addEventListener('mouseover', onMouseOver);
  container.addEventListener('mouseout', onMouseOut);
  container.addEventListener('mouseleave', onMouseLeave);
  container.addEventListener('focusin', onFocusIn);
  container.addEventListener('focusout', onFocusOut);
  container.addEventListener('keydown', onKeydown);

  const cleanup = () => {
    container.removeEventListener('click', onClick);
    container.removeEventListener('dblclick', onDblClick);
    container.removeEventListener('mouseover', onMouseOver);
    container.removeEventListener('mouseout', onMouseOut);
    container.removeEventListener('mouseleave', onMouseLeave);
    container.removeEventListener('focusin', onFocusIn);
    container.removeEventListener('focusout', onFocusOut);
    container.removeEventListener('keydown', onKeydown);
    clearHoverFocus(container);
    BOUND_HANDLERS.delete(container);
  };
  BOUND_HANDLERS.set(container, cleanup);
  return cleanup;
}
