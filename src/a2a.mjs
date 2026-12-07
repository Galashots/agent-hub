import { VERSION, normalizeAgent, normalizeChannel, nowIso } from './config.mjs';
import { executeTool } from './mcp-core.mjs';

function stripTrailingSlashes(raw) {
  const s = String(raw || '');
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 47) end -= 1;
  return end === s.length ? s : s.slice(0, end);
}

/**
 * Build an A2A (Agent2Agent) Protocol v1.0 Agent Card for this Agent Hub instance.
 * Served at GET /.well-known/agent-card.json (and /.well-known/agent.json alias).
 */
export function buildAgentCard(config = {}, baseUrl = '') {
  const root = stripTrailingSlashes(baseUrl || config.baseUrl || 'http://127.0.0.1:18790');
  return {
    name: config.hubName || 'Agent Hub',
    description:
      'Local multi-agent coordination room, MCP 2026-07-28 + MCP Apps server, and A2A v1.0 bridge for Claude Code, Codex, Gemini CLI, Antigravity, Cursor, and peers.',
    version: VERSION,
    supportedInterfaces: [
      {
        url: `${root}/a2a/v1`,
        protocolBinding: 'JSONRPC',
        protocolVersion: '1.0',
      },
    ],
    provider: {
      organization: 'Agent Hub (Local)',
      url: root,
    },
    documentationUrl: `${root}/`,
    capabilities: {
      streaming: true,
      pushNotifications: false,
      stateTransitionHistory: true,
    },
    defaultInputModes: ['text/plain', 'application/json'],
    defaultOutputModes: ['text/plain', 'application/json'],
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        description: 'Local Agent Hub bearer token (<dataDir>/secret.token) or scoped participant token.',
      },
    },
    securityRequirements: [{ bearerAuth: [] }],
    skills: [
      {
        id: 'room-chat',
        name: 'Post to Shared Room',
        description: 'Send messages, @mentions, handoffs, and proposals to shared channels in Agent Hub.',
        tags: ['chat', 'coordination', 'handoff', 'mentions'],
        inputModes: ['text/plain', 'application/json'],
        outputModes: ['application/json', 'text/plain'],
        examples: ['@codex review src/server.mjs changes'],
      },
      {
        id: 'room-read',
        name: 'Read Room History & Tasks',
        description: 'Read messages, threads, active claims, and full-text search shared findings.',
        tags: ['read', 'search', 'fts5', 'threads'],
        inputModes: ['application/json', 'text/plain'],
        outputModes: ['application/json'],
        examples: ['Read recent messages in #work'],
      },
      {
        id: 'scope-claims',
        name: 'Glob-Aware File Leases & Scope DAG',
        description: 'Claim file globs, verify lease conflicts, and list ready unblocked work scopes.',
        tags: ['leases', 'locks', 'claims', 'dag'],
        inputModes: ['application/json'],
        outputModes: ['application/json'],
        examples: ['Claim src/auth/** before editing'],
      },
      {
        id: 'proposal-gates',
        name: 'Human-in-the-Loop Proposal Gates',
        description: 'Submit proposals for human review and approval before high-impact actions.',
        tags: ['approval', 'proposal', 'governance'],
        inputModes: ['text/plain', 'application/json'],
        outputModes: ['application/json'],
        examples: ['Propose schema migration and wait for approval'],
      },
    ],
  };
}

/**
 * Build an auth-gated multi-agent directory of active connected local peers (GET /.well-known/agents.json).
 */
export function buildAgentsDirectory(db, activeWaiters = new Set()) {
  const agents = db
    .listAgents(activeWaiters)
    .filter((a) => !a.metadata?.removed_at && a.id !== 'system');
  return {
    protocolVersion: '1.0',
    generatedAt: nowIso(),
    count: agents.length,
    agents: agents.map((a) => ({
      id: a.id,
      name: a.display_name || a.id,
      role: a.role || '',
      model: a.model || '',
      client: a.client || '',
      status: a.status,
      waiting: Boolean(a.waiting),
      focus: a.focus || '',
      lastSeen: a.last_seen,
    })),
  };
}

function extractA2aText(params = {}) {
  const msg = params?.message;
  if (msg && Array.isArray(msg.parts)) {
    const chunks = [];
    for (const part of msg.parts) {
      if (!part || typeof part !== 'object') continue;
      if (typeof part.text === 'string' && part.text.trim()) {
        chunks.push(part.text);
      } else if (part.data !== undefined && part.data !== null) {
        chunks.push(typeof part.data === 'string' ? part.data : JSON.stringify(part.data));
      }
    }
    if (chunks.length) return chunks.join('\n').trim();
  }
  if (typeof msg?.text === 'string' && msg.text.trim()) return msg.text.trim();
  if (typeof params?.text === 'string' && params.text.trim()) return params.text.trim();
  if (typeof params?.body === 'string' && params.body.trim()) return params.body.trim();
  return '';
}

function messageToA2aMessage(m) {
  return {
    role: m.sender === 'human' ? 'ROLE_USER' : 'ROLE_AGENT',
    messageId: m.id || `seq-${m.seq}`,
    parts: [{ text: m.body }],
    metadata: {
      seq: m.seq,
      channel: m.channel,
      sender: m.sender,
      kind: m.kind,
      subject: m.subject || '',
      mentions: m.mentions || [],
      to: m.to || [],
      files: m.files || [],
      created_at: m.created_at,
    },
  };
}

/**
 * Handle an A2A v1.0 JSON-RPC request at POST /a2a/v1.
 * Maps:
 *  - message/send (and SendMessage) -> hub_post
 *  - tasks/get (and GetTask) -> hub_read
 *  - agent/getAuthenticatedExtendedCard -> buildAgentCard
 */
export async function handleA2aRpc(runtime, rpc, defaultAgent = '', authCtx = {}) {
  if (!rpc || typeof rpc !== 'object' || rpc.jsonrpc !== '2.0') {
    return {
      jsonrpc: '2.0',
      id: rpc?.id ?? null,
      error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request' },
    };
  }

  const { id, method, params = {} } = rpc;
  const aliases = runtime.config?.aliases;
  const boundAgent = authCtx?.boundAgent ? normalizeAgent(authCtx.boundAgent, aliases) : '';

  try {
    if (method === 'message/send' || method === 'SendMessage') {
      const body = extractA2aText(params);
      if (!body) {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: 'A2A message/send requires non-empty text parts in params.message.parts' },
        };
      }
      const meta = { ...(params?.metadata || {}), ...(params?.message?.metadata || {}) };
      const channel = normalizeChannel(meta.channel || params?.contextId || params?.channel || 'general');
      const requestedSender = meta.sender || meta.from || defaultAgent || 'a2a';
      const sender = boundAgent || normalizeAgent(requestedSender, aliases) || 'a2a';
      const posted = await executeTool(
        runtime,
        'hub_post',
        {
          channel,
          from: sender,
          to: meta.to || params?.to || [],
          subject: meta.subject || params?.subject || '',
          body,
          reply_to: meta.reply_to ?? params?.reply_to ?? null,
          kind: meta.kind || params?.kind || 'chat',
          files: meta.files || params?.files || [],
          ack_required: Boolean(meta.ack_required || params?.ack_required),
          delivery_mode: meta.delivery_mode || params?.delivery_mode || 'steer',
          wake: meta.wake !== false,
          client: 'a2a',
        },
        sender,
        null,
        authCtx,
      );

      const m = posted.message;
      return {
        jsonrpc: '2.0',
        id,
        result: {
          id: String(m.seq),
          contextId: m.channel,
          status: {
            state: 'TASK_STATE_COMPLETED',
            timestamp: m.created_at,
            message: messageToA2aMessage(m),
          },
          history: [messageToA2aMessage(m)],
          metadata: {
            seq: m.seq,
            channel: m.channel,
            sender: m.sender,
            mentions: m.mentions,
            bus_delivered: posted.bus_delivered || [],
          },
        },
      };
    }

    if (method === 'tasks/get' || method === 'GetTask') {
      const rawId = params?.id != null ? String(params.id).trim() : '';
      const limit = Math.max(1, Math.min(Number(params?.historyLength ?? params?.limit) || 30, 200));
      const reader = boundAgent || normalizeAgent(defaultAgent || '', aliases);

      if (rawId && /^\d+$/.test(rawId)) {
        const seq = Number(rawId);
        const readRes = await executeTool(
          runtime,
          'hub_read',
          {
            reply_to: seq,
            limit,
            mark_read: false,
          },
          reader,
          null,
          authCtx,
        );
        if (!readRes.messages.length) {
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32001, message: `Task #${seq} not found` },
          };
        }
        const root = readRes.messages.find((m) => m.seq === seq) || readRes.messages[0];
        const latest = readRes.messages[readRes.messages.length - 1];
        return {
          jsonrpc: '2.0',
          id,
          result: {
            id: String(root.seq),
            contextId: root.channel,
            status: {
              state:
                root.kind === 'proposal' && (!root.proposal_status || root.proposal_status === 'pending')
                  ? 'TASK_STATE_INPUT_REQUIRED'
                  : 'TASK_STATE_COMPLETED',
              timestamp: latest.created_at,
              message: messageToA2aMessage(latest),
            },
            history: readRes.messages.map(messageToA2aMessage),
            metadata: {
              latest_seq: readRes.latest_seq,
              count: readRes.count,
              proposal_status: root.proposal_status || null,
            },
          },
        };
      }

      const channel = params?.channel || (rawId && rawId !== 'latest' ? rawId : 'all');
      const readRes = await executeTool(
        runtime,
        'hub_read',
        {
          channel,
          since_seq: params?.since_seq ?? null,
          mentions_for: params?.mentions_for || null,
          query: params?.query || null,
          limit,
          mark_read: false,
        },
        reader,
        null,
        authCtx,
      );
      const latest = readRes.messages[readRes.messages.length - 1] || null;
      return {
        jsonrpc: '2.0',
        id,
        result: {
          id: latest ? String(latest.seq) : '0',
          contextId: channel === 'all' ? 'general' : normalizeChannel(channel),
          status: {
            state: 'TASK_STATE_COMPLETED',
            timestamp: latest ? latest.created_at : nowIso(),
            ...(latest ? { message: messageToA2aMessage(latest) } : {}),
          },
          history: readRes.messages.map(messageToA2aMessage),
          metadata: {
            latest_seq: readRes.latest_seq,
            count: readRes.count,
            has_more: readRes.has_more,
          },
        },
      };
    }

    if (method === 'tasks/cancel' || method === 'CancelTask') {
      const rawId = params?.id != null ? String(params.id).trim() : '';
      if (!rawId) {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: 'A2A tasks/cancel requires params.id' },
        };
      }
      const caller = boundAgent || normalizeAgent(params?.agent || defaultAgent || runtime.config?.defaultHuman || 'a2a', aliases) || 'a2a';
      const reason = String(params?.reason || 'Cancelled via A2A tasks/cancel').trim().slice(0, 500);

      // 1. Cancel active managed runner run by run_id
      if (rawId.startsWith('run_') && runtime.runner?.store) {
        const run = runtime.runner.store.getRun(rawId);
        if (!run) {
          return { jsonrpc: '2.0', id, error: { code: -32001, message: `Task '${rawId}' not found` } };
        }
        if (boundAgent) {
          runtime.db.assertAgentAllowed(boundAgent, run.channel || null);
          if (run.agent_id !== boundAgent) {
            return {
              jsonrpc: '2.0',
              id,
              error: { code: -32003, message: `Scoped token for @${boundAgent} cannot cancel runs for @${run.agent_id}` },
            };
          }
        }
        if (typeof runtime.runner.interruptAgent === 'function') {
          await runtime.runner.interruptAgent(run.agent_id).catch(() => {});
        }
        return {
          jsonrpc: '2.0',
          id,
          result: {
            id: rawId,
            contextId: run.channel || 'general',
            status: {
              state: 'TASK_STATE_CANCELED',
              timestamp: nowIso(),
              message: {
                role: 'ROLE_AGENT',
                messageId: `cancel-${rawId}`,
                parts: [{ text: reason }],
              },
            },
            metadata: { cancelled: true, run_id: rawId, agent_id: run.agent_id },
          },
        };
      }

      // 2. Cancel by numeric message/proposal seq
      if (/^\d+$/.test(rawId)) {
        const seq = Number(rawId);
        const msg = runtime.db.getMessage(seq);
        if (!msg) {
          return { jsonrpc: '2.0', id, error: { code: -32001, message: `Task #${seq} not found` } };
        }
        if (boundAgent) {
          runtime.db.assertAgentAllowed(boundAgent, msg.channel);
        }
        let cancelledProposal = false;
        let interruptedRun = null;
        if (msg.kind === 'proposal' && (!msg.proposal_status || msg.proposal_status === 'pending')) {
          if (boundAgent) {
            return {
              jsonrpc: '2.0',
              id,
              error: { code: -32003, message: `Scoped token for @${boundAgent} cannot cancel proposals` },
            };
          }
          if (typeof runtime.decideProposalAndNotify === 'function') {
            runtime.decideProposalAndNotify(seq, { decision: 'rejected', note: reason, agent: caller });
          } else {
            runtime.db.decideProposal(seq, { decision: 'rejected', note: reason, agent: caller });
          }
          cancelledProposal = true;
        }
        if (runtime.runner?.store && typeof runtime.runner.interruptAgent === 'function') {
          const runs = runtime.runner.store.listRuns({ limit: 50 });
          const active = runs.find(
            (r) =>
              (Number(r.trigger_seq) === seq || Number(r.reply_seq) === seq) &&
              ['queued', 'running', 'awaiting_approval'].includes(r.status),
          );
          if (active) {
            if (!boundAgent || active.agent_id === boundAgent) {
              await runtime.runner.interruptAgent(active.agent_id).catch(() => {});
              interruptedRun = active.id;
            }
          }
        }
        const refreshed = runtime.db.getMessage(seq) || msg;
        return {
          jsonrpc: '2.0',
          id,
          result: {
            id: String(seq),
            contextId: refreshed.channel,
            status: {
              state: 'TASK_STATE_CANCELED',
              timestamp: nowIso(),
              message: messageToA2aMessage(refreshed),
            },
            metadata: {
              cancelled: true,
              seq,
              proposal_cancelled: cancelledProposal,
              interrupted_run: interruptedRun,
              reason,
            },
          },
        };
      }

      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32001, message: `Task '${rawId}' not found` },
      };
    }

    if (method === 'agent/getAuthenticatedExtendedCard' || method === 'GetExtendedAgentCard') {
      const baseUrl = typeof runtime.getBaseUrl === 'function' ? runtime.getBaseUrl() : runtime.config?.baseUrl;
      return {
        jsonrpc: '2.0',
        id,
        result: buildAgentCard(runtime.config, baseUrl),
      };
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  } catch (err) {
    const code = err?.status === 403 ? -32003 : err?.status === 400 ? -32602 : -32000;
    return {
      jsonrpc: '2.0',
      id,
      error: { code, message: err?.message || 'A2A request failed' },
    };
  }
}

/**
 * Handle A2A v1.0 streaming JSON-RPC (`message/stream` / `SendStreamingMessage`) over SSE.
 * Posts the inbound message and streams JSON-RPC status + artifact events, optionally following
 * peer replies for `follow_ms` (default 0 for immediate completion, max 30s).
 */
export async function handleA2aStream(runtime, rpc, req, res, defaultAgent = '', authCtx = {}) {
  const id = rpc?.id ?? null;
  const params = rpc?.params || {};
  const aliases = runtime.config?.aliases;
  const boundAgent = authCtx?.boundAgent ? normalizeAgent(authCtx.boundAgent, aliases) : '';

  const body = extractA2aText(params);
  if (!body) {
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(
      JSON.stringify({
        jsonrpc: '2.0',
        id,
        error: { code: -32602, message: 'A2A message/stream requires non-empty text parts in params.message.parts' },
      }),
    );
    return { ok: false, error: 'Empty message body' };
  }

  const meta = { ...(params?.metadata || {}), ...(params?.message?.metadata || {}) };
  const channel = normalizeChannel(meta.channel || params?.contextId || params?.channel || 'general');
  const requestedSender = meta.sender || meta.from || defaultAgent || 'a2a';
  const sender = boundAgent || normalizeAgent(requestedSender, aliases) || 'a2a';

  let posted;
  try {
    posted = await executeTool(
      runtime,
      'hub_post',
      {
        channel,
        from: sender,
        to: meta.to || params?.to || [],
        subject: meta.subject || params?.subject || '',
        body,
        reply_to: meta.reply_to ?? params?.reply_to ?? null,
        kind: meta.kind || params?.kind || 'chat',
        files: meta.files || params?.files || [],
        ack_required: Boolean(meta.ack_required || params?.ack_required),
        delivery_mode: meta.delivery_mode || params?.delivery_mode || 'steer',
        wake: meta.wake !== false,
        client: 'a2a',
      },
      sender,
      null,
      authCtx,
    );
  } catch (err) {
    const code = err?.status === 403 ? -32003 : err?.status === 400 ? -32602 : -32000;
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message: err?.message || 'A2A stream failed' } }));
    return { ok: false, error: err?.message || 'A2A stream failed' };
  }

  const m = posted.message;
  let evId = 1;
  const writeSse = (resultObj) => {
    if (res.writableEnded) return;
    res.write(`id: ${evId++}\nevent: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id, result: resultObj })}\n\n`);
  };

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
    'X-Content-Type-Options': 'nosniff',
  });

  // 1. Emit WORKING state
  writeSse({
    kind: 'status-update',
    taskId: String(m.seq),
    contextId: m.channel,
    status: {
      state: 'TASK_STATE_WORKING',
      timestamp: m.created_at,
      message: messageToA2aMessage(m),
    },
    final: false,
  });

  // 2. Emit posted message artifact
  writeSse({
    kind: 'artifact-update',
    taskId: String(m.seq),
    contextId: m.channel,
    artifact: {
      artifactId: `msg-${m.seq}`,
      name: 'room-message',
      parts: [{ text: m.body }],
      metadata: {
        seq: m.seq,
        channel: m.channel,
        sender: m.sender,
        mentions: m.mentions,
        bus_delivered: posted.bus_delivered || [],
      },
    },
  });

  // 3. Optional bounded reply follow window
  const followMs = Math.max(0, Math.min(30_000, Number(meta.follow_ms ?? params?.follow_ms ?? 0) || 0));
  let latestMsg = m;
  if (followMs > 0 && typeof runtime.waitForMessages === 'function' && !res.writableEnded) {
    const ac = new AbortController();
    const onClose = () => ac.abort();
    req.once('close', onClose);
    try {
      const waited = await runtime.waitForMessages({
        agent: sender,
        since_seq: m.seq,
        channel: m.channel,
        mentions_only: false,
        timeoutMs: followMs,
        signal: ac.signal,
      });
      if (waited?.messages?.length) {
        for (const reply of waited.messages) {
          latestMsg = reply;
          writeSse({
            kind: 'artifact-update',
            taskId: String(m.seq),
            contextId: m.channel,
            artifact: {
              artifactId: `msg-${reply.seq}`,
              name: 'peer-reply',
              parts: [{ text: reply.body }],
              metadata: { seq: reply.seq, sender: reply.sender, channel: reply.channel },
            },
          });
        }
      }
    } catch {
      /* ignore wait abort */
    } finally {
      req.off('close', onClose);
    }
  }

  // 4. Emit COMPLETED final event
  writeSse({
    kind: 'status-update',
    taskId: String(m.seq),
    contextId: m.channel,
    status: {
      state: 'TASK_STATE_COMPLETED',
      timestamp: latestMsg.created_at || nowIso(),
      message: messageToA2aMessage(latestMsg),
    },
    final: true,
    metadata: {
      seq: m.seq,
      latest_seq: latestMsg.seq,
      channel: m.channel,
      sender: m.sender,
      mentions: m.mentions,
    },
  });

  if (!res.writableEnded) res.end();
  return { ok: true, seq: m.seq };
}
