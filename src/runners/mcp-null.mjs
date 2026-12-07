#!/usr/bin/env node
// A do-nothing MCP server (stdio, newline-delimited JSON-RPC). Agent Hub registers it under the name of a
// user MCP entry that must not load for a managed Claude agent (another Agent Hub): a --mcp-config entry
// replaces a same-named entry from the user's own config, so the real one never starts. No tools.
const shadowIdx = process.argv.indexOf('--shadow');
const name = (shadowIdx >= 0 ? process.argv[shadowIdx + 1] : '') || 'shadowed';
process.stdout.on('error', (err) => {
  if (err?.code === 'EPIPE') process.exit(0);
});
process.stderr.on('error', (err) => {
  if (err?.code === 'EPIPE') process.exit(0);
});
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    if (msg.id === undefined || msg.id === null) continue; // notification
    let result;
    if (msg.method === 'initialize') {
      result = {
        protocolVersion: msg.params?.protocolVersion || '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: `agent-hub-shadow:${name}`, version: '1' },
        instructions: `The user's MCP server "${name}" is switched off for this managed agent by Agent Hub.`,
      };
    } else if (msg.method === 'tools/list') result = { tools: [] };
    else if (msg.method === 'ping') result = {};
    else {
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'method not found' } })}\n`);
      continue;
    }
    process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })}\n`);
  }
});
process.stdin.on('end', () => process.exit(0));
