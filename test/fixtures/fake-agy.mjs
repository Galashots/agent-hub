#!/usr/bin/env node
// Fake `agy -p <prompt> --output-format stream-json` for tests. Replies with the MCP servers agy would
// load: the ones in <USERPROFILE>/.gemini/antigravity/mcp_config.json, the way agy 1.5.18 reads them.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const conv = argv.includes('--conversation') ? argv[argv.indexOf('--conversation') + 1] : crypto.randomUUID();
const home = process.env.USERPROFILE || process.env.HOME || '';
let servers = {};
try {
  servers = JSON.parse(fs.readFileSync(path.join(home, '.gemini', 'antigravity', 'mcp_config.json'), 'utf8')).mcpServers || {};
} catch {}
const names = Object.keys(servers);
const hubArgs = servers['agent-hub']?.args || [];
const as = hubArgs.includes('--agent') ? hubArgs[hubArgs.indexOf('--agent') + 1] : '-';
const text = `agy-fake servers=${names.join(',') || '-'} hubAs=${as} home=${path.basename(home)}`;
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
out({ event: 'init', conversation_id: conv, init: { cwd: process.cwd(), tools: ['view_file'] } });
out({ event: 'step_update', step_update: { conversation_id: conv, step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: text } });
process.stdout.write(`${JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: text } })}\n`, () => process.exit(0));
