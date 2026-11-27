// Minimal local mock of the Anthropic Messages API (streaming + non-streaming).
// Used to drive the real `claude` CLI end to end without credentials or token spend:
//   ANTHROPIC_BASE_URL=http://127.0.0.1:<port> ANTHROPIC_API_KEY=mock-key claude -p ...
//
// Behaviour (deterministic):
//   - last user turn carries a tool_result  -> text "Tool said: <output>"
//   - last user text contains "RUN: <cmd>"  -> tool_use Bash { command: <cmd> }
//   - anything else                          -> text "Mock reply: <first 80 chars of user text>"
import http from 'node:http';

function lastUserContent(messages = []) {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') return messages[i].content;
  }
  return '';
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((b) => b && b.type === 'text')
    .map((b) => b.text)
    .join('\n');
}

export function planReply(body) {
  const content = lastUserContent(body.messages);
  const blocks = Array.isArray(content) ? content : [];
  const toolResult = blocks.find((b) => b && b.type === 'tool_result');
  if (toolResult) {
    const out = Array.isArray(toolResult.content) ? textOf(toolResult.content) : String(toolResult.content ?? '');
    return { kind: 'text', text: `Tool said: ${out.trim().slice(0, 200)}` };
  }
  // Only look at the human's own text, not system reminders the CLI may prepend.
  const userText = textOf(content);
  const run = /RUN:\s*(.+)$/m.exec(userText);
  if (run) return { kind: 'tool', name: 'Bash', input: { command: run[1].trim(), description: 'mock command' } };
  // TOOL: <tool_name> <json input>   e.g. TOOL: mcp__agent-hub__hub_post {"channel":"work","body":"hi"}
  const tool = /TOOL:\s*([A-Za-z0-9_-]+)\s+(\{.*\})\s*$/m.exec(userText);
  if (tool) {
    try {
      return { kind: 'tool', name: tool[1], input: JSON.parse(tool[2]) };
    } catch {
      /* fall through to text */
    }
  }
  const lines = userText.split(/\r?\n/).filter((l) => l.trim() && !l.startsWith('<'));
  return { kind: 'text', text: `Mock reply: ${(lines[lines.length - 1] || '').slice(0, 80)}` };
}

function sse(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export function startMockAnthropic({ port = 0, host = '127.0.0.1' } = {}) {
  const requests = [];
  let n = 0;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      let body = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      } catch {
        /* ignore */
      }
      requests.push({ method: req.method, url: req.url });
      if (!req.url.startsWith('/v1/messages')) {
        res.writeHead(404, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'mock' } }));
      }
      if (req.url.startsWith('/v1/messages/count_tokens')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ input_tokens: 42 }));
      }
      n += 1;
      const id = `msg_mock_${n}`;
      const model = body.model || 'mock-model';
      const plan = planReply(body);
      const usage = { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
      const contentBlock =
        plan.kind === 'tool'
          ? { type: 'tool_use', id: `toolu_mock_${n}`, name: plan.name, input: plan.input }
          : { type: 'text', text: plan.text };
      const stopReason = plan.kind === 'tool' ? 'tool_use' : 'end_turn';

      if (!body.stream) {
        res.writeHead(200, { 'content-type': 'application/json', 'request-id': `req_mock_${n}` });
        return res.end(
          JSON.stringify({ id, type: 'message', role: 'assistant', model, content: [contentBlock], stop_reason: stopReason, stop_sequence: null, usage }),
        );
      }

      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'request-id': `req_mock_${n}` });
      sse(res, 'message_start', {
        type: 'message_start',
        message: { id, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage },
      });
      if (plan.kind === 'tool') {
        sse(res, 'content_block_start', { type: 'content_block_start', index: 0, content_block: { ...contentBlock, input: {} } });
        sse(res, 'content_block_delta', {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'input_json_delta', partial_json: JSON.stringify(plan.input) },
        });
      } else {
        sse(res, 'content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
        const words = plan.text.split(/(?<= )/);
        for (const w of words) {
          sse(res, 'content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: w } });
        }
      }
      sse(res, 'content_block_stop', { type: 'content_block_stop', index: 0 });
      sse(res, 'message_delta', { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 5 } });
      sse(res, 'message_stop', { type: 'message_stop' });
      res.end();
    });
  });
  return new Promise((resolve) => {
    server.listen(port, host, () => {
      const addr = server.address();
      resolve({
        url: `http://${host}:${addr.port}`,
        requests,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

// Run standalone: node test/fixtures/mock-anthropic.mjs [port]
if (process.argv[1] && process.argv[1].endsWith('mock-anthropic.mjs')) {
  startMockAnthropic({ port: Number(process.argv[2] || 0) }).then(({ url }) => console.log(`[mock-anthropic] ${url}`));
}
