#!/usr/bin/env node
// Fake `codex exec --json [resume <id>] -` for tests. Reads the prompt from stdin, prints codex-shaped
// JSONL (thread.started, item.completed agent_message, turn.completed) and exits right after the last
// line, which exercises the adapter's "wait for stdout to drain" handling.
import crypto from 'node:crypto';

const argv = process.argv.slice(2);
const resumeIdx = argv.indexOf('resume');
const threadId = resumeIdx >= 0 ? argv[argv.length - 2] : crypto.randomUUID();
let input = '';
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
  out({ type: 'thread.started', thread_id: threadId });
  out({ type: 'turn.started' });
  const hasInstructions = input.includes('<instructions>');
  const me = /You are @([a-z0-9_-]+)/.exec(input)?.[1] || 'unknown';
  // MCP servers this turn was told to switch off (-c mcp_servers.<name>.enabled=false), for the MCP tests.
  const off = argv.map((x) => /^mcp_servers.([A-Za-z0-9_-]+).enabled=false$/.exec(x)?.[1]).filter(Boolean);
  const hub = argv.some((x) => x.startsWith('mcp_servers.agent_hub_runner.command='));
  const text = `codex-fake resumed=${resumeIdx >= 0} instructions=${hasInstructions} me=${me} off=${off.join(',') || '-'} hub=${hub}`;
  out({ type: 'item.completed', item: { id: 'item_1', type: 'agent_message', text } });
  // Last line written immediately before exit: lost if the adapter finishes on 'exit' too early.
  process.stdout.write(`${JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 3, output_tokens: 2 } })}\n`, () => process.exit(0));
});
