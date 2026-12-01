// Live MCP Protocol Trace Inspector & Attention Inbox Strip for Agent Hub v2.0.
// Zero external dependencies, strict CSP compliant (CSS classes and delegated events only).
import { iconSvg } from './icons.js';
import { escHtml } from './markdown.js';
import { agentHueClass, formatTime } from './views.js';

function formatPayloadBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function normalizeTrace(raw) {
  const t = raw && typeof raw === 'object' ? raw : {};
  const at = t.at || t.timestamp || t.ts || t.created_at || '';
  const agent = String(t.agent || t.agent_id || 'anonymous');
  const transportRaw = String(t.transport || 'http').toLowerCase();
  const transport = ['stdio', 'http', 'a2a'].includes(transportRaw) ? transportRaw : transportRaw || 'http';
  const method = String(t.method || '');
  const tool = String(t.tool || t.tool_name || '');
  const latencyMs = Number(t.latency_ms ?? t.duration_ms ?? t.ms ?? 0);
  const isError = t.ok === false || t.status === 'error' || t.status === 'err' || Boolean(t.error);
  const errorText = typeof t.error === 'string' ? t.error : t.error?.message || '';
  const bytes = t.bytes ?? t.payload_bytes ?? t.size_bytes ?? null;
  return {
    at,
    agent,
    transport,
    method,
    tool,
    label: tool ? `${tool}${method && method !== 'tools/call' ? ` (${method})` : ''}` : method || 'mcp',
    latencyMs: Number.isFinite(latencyMs) && latencyMs >= 0 ? latencyMs : 0,
    isError,
    errorText,
    bytes,
  };
}

function latencyBucket(ms) {
  if (ms < 50) return 'trace-latency-fast';
  if (ms < 300) return 'trace-latency-mid';
  return 'trace-latency-slow';
}

/**
 * Render the live MCP Protocol Trace Inspector (summary metrics + filter controls + trace table).
 */
export function renderMcpInspector(traces = [], filter = { query: '', agent: 'all' }) {
  const list = (Array.isArray(traces) ? traces : []).map(normalizeTrace);
  const activeAgent = String(filter?.agent || 'all');
  const query = String(filter?.query || '').trim();
  const queryLower = query.toLowerCase();

  const agents = [...new Set(list.map((t) => t.agent).filter(Boolean))].sort((a, b) => a.localeCompare(b));

  const filtered = list.filter((t) => {
    if (activeAgent && activeAgent !== 'all' && t.agent.toLowerCase() !== activeAgent.toLowerCase()) {
      return false;
    }
    if (queryLower) {
      const hay = `${t.agent} ${t.transport} ${t.method} ${t.tool} ${t.isError ? 'err error' : 'ok'} ${t.errorText}`.toLowerCase();
      if (!hay.includes(queryLower)) return false;
    }
    return true;
  });

  // Sort newest first while preserving original order for equal/missing timestamps
  const ordered = filtered
    .map((item, idx) => ({ item, idx, ms: Date.parse(item.at || '') || 0 }))
    .sort((a, b) => (b.ms !== a.ms ? b.ms - a.ms : b.idx - a.idx))
    .map((x) => x.item);

  const totalCalls = ordered.length;
  const errCount = ordered.filter((t) => t.isError).length;
  const avgMs = totalCalls
    ? ordered.reduce((sum, t) => sum + t.latencyMs, 0) / totalCalls
    : 0;
  const avgLabel = avgMs >= 100 ? `${Math.round(avgMs)} ms` : `${avgMs.toFixed(1)} ms`;

  const agentOptions = [
    `<option value="all"${activeAgent === 'all' ? ' selected' : ''}>All agents (${agents.length})</option>`,
    ...agents.map(
      (id) =>
        `<option value="${escHtml(id)}"${activeAgent.toLowerCase() === id.toLowerCase() ? ' selected' : ''}>@${escHtml(id)}</option>`,
    ),
  ].join('');

  const rowsHtml = ordered.length
    ? ordered
        .slice(0, 200)
        .map((t) => {
          const hue = agentHueClass(t.agent);
          const latStr = t.latencyMs >= 100 ? `${Math.round(t.latencyMs)} ms` : `${t.latencyMs.toFixed(1)} ms`;
          const statusCls = t.isError ? 'trace-status-err' : 'trace-status-ok';
          const statusTitle = t.isError && t.errorText ? t.errorText : t.isError ? 'Error response' : 'Success';
          return `<tr class="mcp-trace-row${t.isError ? ' is-error' : ''}">
            <td class="mono-meta trace-col-time">${escHtml(formatTime(t.at) || '—')}</td>
            <td class="trace-col-agent"><span class="trace-agent-pill ${hue}">@${escHtml(t.agent)}</span></td>
            <td class="trace-col-transport"><span class="tag-pill trace-transport trace-transport-${escHtml(t.transport)}">${escHtml(t.transport)}</span></td>
            <td class="trace-col-method"><code class="trace-method">${escHtml(t.label)}</code>${t.isError && t.errorText ? `<span class="trace-err-detail" title="${escHtml(t.errorText)}">${escHtml(t.errorText.slice(0, 80))}</span>` : ''}</td>
            <td class="trace-col-latency"><span class="trace-latency-pill ${latencyBucket(t.latencyMs)}">${escHtml(latStr)}</span></td>
            <td class="trace-col-status"><span class="tag-pill ${statusCls}" title="${escHtml(statusTitle)}">${t.isError ? 'err' : 'ok'}</span></td>
            <td class="mono-meta trace-col-bytes">${escHtml(formatPayloadBytes(t.bytes))}</td>
          </tr>`;
        })
        .join('')
    : '';

  const tableBlock = ordered.length
    ? `<div class="mcp-trace-table-wrap">
        <table class="mcp-trace-table">
          <thead>
            <tr>
              <th scope="col">Time</th>
              <th scope="col">Agent</th>
              <th scope="col">Transport</th>
              <th scope="col">Tool / Method</th>
              <th scope="col">Latency</th>
              <th scope="col">Status</th>
              <th scope="col">Bytes</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>`
    : `<div class="empty-state compact">
        <p>${list.length ? 'No MCP traces match your current filter.' : 'No live MCP or A2A calls recorded yet. Connected apps over stdio, HTTP, or A2A stream here in real time.'}</p>
      </div>`;

  return `<div class="mcp-inspector">
    <div class="mcp-inspector-summary">
      <div class="mcp-metric">
        <span class="mcp-metric-label">Total calls</span>
        <strong class="mcp-metric-value">${totalCalls}</strong>
      </div>
      <div class="mcp-metric">
        <span class="mcp-metric-label">Avg latency</span>
        <strong class="mcp-metric-value">${escHtml(avgLabel)}</strong>
      </div>
      <div class="mcp-metric${errCount > 0 ? ' is-error' : ''}">
        <span class="mcp-metric-label">Errors</span>
        <strong class="mcp-metric-value">${errCount}</strong>
      </div>
    </div>
    <div class="mcp-inspector-toolbar">
      <select class="field-select compact" data-trace-agent="1" aria-label="Filter traces by agent">${agentOptions}</select>
      <input type="search" class="field-input compact flex-1" data-trace-query="1" value="${escHtml(query)}" placeholder="Filter tool, method, transport, error…" aria-label="Filter MCP traces" />
      <button type="button" class="btn-secondary btn-xs" data-trace-clear="1" title="Clear filters or traces">Clear</button>
    </div>
    ${tableBlock}
  </div>`;
}

function shortSnippet(text, max = 56) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/**
 * Render the compact 36px collapsible Attention Inbox bar above the workspace.
 * Shows top priority chips inline, a "+N more" expandable popover, and a "Mark all read" action.
 * Returns empty string when there are no actionable items.
 */
export function renderAttentionStrip(attention, { expanded = false } = {}) {
  const count = Number(attention?.count || 0);
  if (!attention || !(count > 0)) return '';

  const items = [];

  // 1. Pending Proposal gates (highest priority)
  const proposals = Array.isArray(attention.proposals) ? attention.proposals : [];
  for (const p of proposals) {
    if (!p || p.seq == null) continue;
    const snip = shortSnippet(p.subject || p.body, 40);
    items.push(
      `<button type="button" class="attention-item attention-proposal" data-jump-seq="${Number(p.seq)}" data-jump-ch="${escHtml(p.channel || '')}" title="Review proposal #${Number(p.seq)} from @${escHtml(p.sender || 'agent')}">
        <span class="att-dot" aria-hidden="true"></span>
        <span class="attention-kind">Proposal</span>
        <span class="attention-item-text">#${Number(p.seq)} @${escHtml(p.sender || 'agent')}${snip ? ` · ${escHtml(snip)}` : ''}</span>
      </button>`,
    );
  }

  // 2. Managed runner approvals
  const approvals = Array.isArray(attention.approvals)
    ? attention.approvals
    : Array.isArray(attention.runner_approvals)
      ? attention.runner_approvals
      : [];
  for (const ap of approvals) {
    if (!ap) continue;
    const who = ap.agent_id || ap.agent || 'agent';
    const tool = ap.tool_name || 'action';
    items.push(
      `<button type="button" class="attention-item attention-approval" data-open-board="1" data-board-jump-approval="${escHtml(ap.id || '')}" title="Open Command Board to decide approval">
        <span class="att-dot" aria-hidden="true"></span>
        <span class="attention-kind">Approval</span>
        <span class="attention-item-text">@${escHtml(who)} · ${escHtml(tool)}</span>
      </button>`,
    );
  }

  // 3. Unread @human mentions
  const mentions = Array.isArray(attention.unread_mentions)
    ? attention.unread_mentions
    : Array.isArray(attention.mentions)
      ? attention.mentions
      : [];
  for (const m of mentions) {
    if (!m || m.seq == null) continue;
    const snip = shortSnippet(m.subject || m.body, 36);
    items.push(
      `<button type="button" class="attention-item attention-mention" data-jump-seq="${Number(m.seq)}" data-jump-ch="${escHtml(m.channel || '')}" title="Jump to mention #${Number(m.seq)}">
        <span class="att-dot" aria-hidden="true"></span>
        <span class="attention-kind">Mention</span>
        <span class="attention-item-text">@${escHtml(m.sender || 'agent')} #${Number(m.seq)}${snip ? ` · ${escHtml(snip)}` : ''}</span>
      </button>`,
    );
  }

  // 4. Pending ack_required receipts
  const pendingAcks = Array.isArray(attention.pending_acks) ? attention.pending_acks : [];
  for (const a of pendingAcks) {
    if (!a || a.seq == null) continue;
    items.push(
      `<button type="button" class="attention-item attention-ack" data-jump-seq="${Number(a.seq)}" data-jump-ch="${escHtml(a.channel || '')}" title="Acknowledge #${Number(a.seq)}">
        <span class="att-dot" aria-hidden="true"></span>
        <span class="attention-kind">Ack</span>
        <span class="attention-item-text">#${Number(a.seq)} @${escHtml(a.sender || 'agent')}</span>
      </button>`,
    );
  }

  // 5. Blocked scope claims
  const blocked = Array.isArray(attention.blocked_claims) ? attention.blocked_claims : [];
  for (const c of blocked) {
    if (!c) continue;
    items.push(
      `<button type="button" class="attention-item attention-blocked" data-open-claims="1" data-scope-key="${escHtml(c.scope_key || '')}" title="Open Scopes view to unblock ${escHtml(c.target || c.scope_key || 'scope')}">
        <span class="att-dot" aria-hidden="true"></span>
        <span class="attention-kind">Blocked</span>
        <span class="attention-item-text">${escHtml(shortSnippet(c.target || c.scope_key, 36))}${c.owner ? ` (@${escHtml(c.owner)})` : ''}</span>
      </button>`,
    );
  }

  const MAX_INLINE = 3;
  const visible = items.slice(0, MAX_INLINE);
  const overflow = Math.max(0, items.length - visible.length);
  const overflowBtn =
    overflow > 0
      ? `<button type="button" class="attention-item attention-more" data-attention-toggle="1" aria-expanded="${expanded ? 'true' : 'false'}" aria-controls="attentionPopover">+${overflow} more</button>`
      : '';
  const fallbackItem = !visible.length
    ? `<button type="button" class="attention-item attention-approval" data-open-board="1"><span class="attention-item-text">Review ${count} pending ${count === 1 ? 'item' : 'items'}</span></button>`
    : '';
  const popoverHtml =
    overflow > 0 && expanded
      ? `<div id="attentionPopover" class="attention-popover" role="region" aria-label="All attention items">
          <div class="attention-popover-head">
            <span class="mono-meta">All ${items.length} attention items</span>
            <button type="button" class="ghost-icon-btn attention-popover-close" data-attention-toggle="1" aria-label="Collapse attention popover">${iconSvg('close')}</button>
          </div>
          <div class="attention-popover-list">${items.join('')}</div>
        </div>`
      : '';

  return `<div class="attention-strip${expanded && overflow > 0 ? ' is-expanded' : ''}" role="region" aria-label="Attention inbox">
    <div class="attention-bar-row">
      <div class="attention-head">
        <span class="attention-icon">${iconSvg('bell')}</span>
        <strong class="attention-title">Attention</strong>
        <span class="attention-count-pill">${count}</span>
      </div>
      <div class="attention-items">${visible.join('')}${fallbackItem}</div>
      <div class="attention-bar-actions">
        ${overflowBtn}
        <button type="button" class="btn-ghost-xs attention-read-btn" data-attention-mark-read="1" title="Mark unread attention items read">
          ${iconSvg('check')}
          <span>Mark all read</span>
        </button>
      </div>
    </div>
    ${popoverHtml}
  </div>`;
}
