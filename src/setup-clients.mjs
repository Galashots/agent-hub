/**
 * Shared 36-client MCP Auto-Setup Engine for Agent Hub.
 *
 * Used by both `cli.mjs setup` and the loopback-only, owner-authenticated
 * `/api/setup/*` HTTP endpoints in `src/server.mjs`.
 *
 * IMPORTANT: Never statically import `node:sqlite` here so `node cli.mjs --version`
 * stays completely free of Node's sqlite ExperimentalWarning on stderr.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SUPPORTED_SETUP_CLIENTS as BASE_SETUP_CLIENTS, VERSION, loadConfig } from './config.mjs';
import { resolveCommand } from './runners/env.mjs';

export const SUPPORTED_SETUP_CLIENTS = BASE_SETUP_CLIENTS.includes('chatgpt')
  ? BASE_SETUP_CLIENTS
  : [...BASE_SETUP_CLIENTS, 'chatgpt'];

// ---------------------------------------------------------------------------
// TOML-safe section upsert/remove helpers (used for Codex ~/.codex/config.toml)
// ---------------------------------------------------------------------------

function normalizeTomlHeader(header) {
  return String(header || '')
    .trim()
    .split('.')
    .map((seg) => seg.trim().replace(/^["']|["']$/g, ''))
    .join('.');
}

function findTomlSectionRange(lines, sectionName) {
  const target = normalizeTomlHeader(sectionName);
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*\[([^\[\]]+)\]\s*(?:#.*)?$/.exec(lines[i]);
    if (m && normalizeTomlHeader(m[1]) === target) {
      start = i;
      break;
    }
  }
  if (start === -1) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\s*\[/.test(lines[i])) {
      end = i;
      break;
    }
  }
  return { start, end };
}

export function upsertTomlSection(content, sectionName, bodyLines) {
  const raw = String(content || '');
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const cleanBody = Array.isArray(bodyLines) ? bodyLines.map((l) => String(l)) : [];
  const block = [`[${sectionName}]`, ...cleanBody];

  if (!raw.trim()) {
    return `${block.join(eol)}${eol}`;
  }

  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  // Strip single trailing empty element from final newline so line math stays clean
  if (lines.length && lines[lines.length - 1] === '') lines.pop();

  const range = findTomlSectionRange(lines, sectionName);
  let nextLines;
  if (range) {
    const before = lines.slice(0, range.start);
    const after = lines.slice(range.end);
    // Keep exactly one blank line before following section if there is one
    const sepAfter = after.length > 0 && after[0].trim() !== '' ? [''] : [];
    nextLines = [...before, ...block, ...sepAfter, ...after];
  } else {
    const trimmed = [...lines];
    while (trimmed.length && trimmed[trimmed.length - 1].trim() === '') trimmed.pop();
    nextLines = trimmed.length ? [...trimmed, '', ...block] : [...block];
  }

  while (nextLines.length && nextLines[nextLines.length - 1].trim() === '') nextLines.pop();
  return `${nextLines.join(eol)}${eol}`;
}

export function removeTomlSection(content, sectionName) {
  const raw = String(content || '');
  if (!raw.trim()) return { content: raw, removed: false };
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  let lines = raw.replace(/\r\n/g, '\n').split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();

  const targetNorm = normalizeTomlHeader(sectionName);
  let removed = false;
  // Remove exact section AND any nested subtables (e.g. [mcp_servers.agent-hub.env]).
  while (true) {
    let foundIdx = -1;
    let foundEnd = -1;
    for (let i = 0; i < lines.length; i++) {
      const m = /^\s*\[([^\[\]]+)\]\s*(?:#.*)?$/.exec(lines[i]);
      if (!m) continue;
      const h = normalizeTomlHeader(m[1]);
      if (h === targetNorm || h.startsWith(`${targetNorm}.`)) {
        foundIdx = i;
        foundEnd = lines.length;
        for (let j = i + 1; j < lines.length; j++) {
          if (/^\s*\[/.test(lines[j])) {
            foundEnd = j;
            break;
          }
        }
        break;
      }
    }
    if (foundIdx === -1) break;
    removed = true;
    const before = lines.slice(0, foundIdx);
    const after = lines.slice(foundEnd);
    while (before.length && before[before.length - 1].trim() === '') before.pop();
    while (after.length && after[0].trim() === '') after.shift();
    lines = before.length && after.length ? [...before, '', ...after] : [...before, ...after];
  }

  if (!removed) return { content: raw, removed: false };
  if (!lines.length) return { content: '', removed: true };
  return { content: `${lines.join(eol)}${eol}`, removed: true };
}

// ---------------------------------------------------------------------------
// TOML array-of-tables helpers (used for Mistral Vibe [[mcp_servers]])
// ---------------------------------------------------------------------------

function findTomlArrayTableRange(lines, tableName, matchKey, matchValue) {
  const target = normalizeTomlHeader(tableName);
  const keyLower = String(matchKey || '').trim().toLowerCase();
  const valExpected = String(matchValue ?? '');

  for (let i = 0; i < lines.length; i++) {
    const hdr = /^\s*\[\[([^\[\]]+)\]\]\s*(?:#.*)?$/.exec(lines[i]);
    if (!hdr || normalizeTomlHeader(hdr[1]) !== target) continue;

    let end = lines.length;
    for (let j = i + 1; j < lines.length; j++) {
      if (/^\s*\[\[/.test(lines[j])) {
        end = j;
        break;
      }
      const sub = /^\s*\[([^\[\]]+)\]\s*(?:#.*)?$/.exec(lines[j]);
      if (sub && !normalizeTomlHeader(sub[1]).startsWith(`${target}.`)) {
        end = j;
        break;
      }
    }

    for (let k = i + 1; k < end; k++) {
      if (/^\s*\[/.test(lines[k])) break; // stop at any nested subtable
      const assign = /^\s*([A-Za-z0-9_-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)')\s*(?:#.*)?$/.exec(lines[k]);
      if (!assign) continue;
      if (assign[1].toLowerCase() !== keyLower) continue;
      let parsedVal;
      if (assign[2] !== undefined) {
        try {
          parsedVal = JSON.parse(`"${assign[2]}"`);
        } catch {
          parsedVal = assign[2];
        }
      } else {
        parsedVal = assign[3];
      }
      if (parsedVal === valExpected) {
        return { start: i, end };
      }
    }
  }
  return null;
}

export function upsertTomlArrayTable(content, tableName, matchKey, matchValue, bodyLines) {
  const raw = String(content || '');
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const cleanBody = Array.isArray(bodyLines) ? bodyLines.map((l) => String(l)) : [];
  const block = [`[[${tableName}]]`, ...cleanBody];

  if (!raw.trim()) {
    return `${block.join(eol)}${eol}`;
  }

  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();

  const range = findTomlArrayTableRange(lines, tableName, matchKey, matchValue);
  let nextLines;
  if (range) {
    const before = lines.slice(0, range.start);
    const after = lines.slice(range.end);
    const sepAfter = after.length > 0 && after[0].trim() !== '' ? [''] : [];
    nextLines = [...before, ...block, ...sepAfter, ...after];
  } else {
    const trimmed = [...lines];
    while (trimmed.length && trimmed[trimmed.length - 1].trim() === '') trimmed.pop();
    nextLines = trimmed.length ? [...trimmed, '', ...block] : [...block];
  }

  while (nextLines.length && nextLines[nextLines.length - 1].trim() === '') nextLines.pop();
  return `${nextLines.join(eol)}${eol}`;
}

export function removeTomlArrayTable(content, tableName, matchKey, matchValue) {
  const raw = String(content || '');
  if (!raw.trim()) return { content: raw, removed: false };
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();

  const range = findTomlArrayTableRange(lines, tableName, matchKey, matchValue);
  if (!range) return { content: raw, removed: false };

  const before = lines.slice(0, range.start);
  const after = lines.slice(range.end);
  while (before.length && before[before.length - 1].trim() === '') before.pop();
  while (after.length && after[0].trim() === '') after.shift();

  const nextLines = before.length && after.length ? [...before, '', ...after] : [...before, ...after];
  if (!nextLines.length) return { content: '', removed: true };
  return { content: `${nextLines.join(eol)}${eol}`, removed: true };
}

// ---------------------------------------------------------------------------
// JSONC comment & trailing-comma stripper (for Kilo Code, Zed, Amp, VS Code)
// ---------------------------------------------------------------------------

export function stripJsonc(raw) {
  const s = String(raw || '').replace(/^\uFEFF/, '');
  let noComments = '';
  let inString = false;

  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inString) {
      noComments += ch;
      if (ch === '\\' && i + 1 < s.length) {
        noComments += s[++i];
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      noComments += ch;
      continue;
    }
    if (ch === '/' && s[i + 1] === '/') {
      i += 2;
      while (i < s.length && s[i] !== '\n' && s[i] !== '\r') i++;
      if (i < s.length) noComments += s[i];
      continue;
    }
    if (ch === '/' && s[i + 1] === '*') {
      i += 2;
      while (i + 1 < s.length && !(s[i] === '*' && s[i + 1] === '/')) i++;
      i++; // advance past '/'
      continue;
    }
    noComments += ch;
  }

  let out = '';
  inString = false;
  for (let i = 0; i < noComments.length; i++) {
    const ch = noComments[i];
    if (inString) {
      out += ch;
      if (ch === '\\' && i + 1 < noComments.length) {
        out += noComments[++i];
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === ',') {
      let j = i + 1;
      while (j < noComments.length && /\s/.test(noComments[j])) j++;
      if (noComments[j] === '}' || noComments[j] === ']') {
        continue;
      }
    }
    out += ch;
  }
  return out;
}

// ---------------------------------------------------------------------------
// YAML helpers (Block Goose config.yaml `extensions:` & Continue.dev standalone)
// ---------------------------------------------------------------------------

export function renderGooseExtensionLines(extKey, { nodePath, stdioArgs }, childIndent = 2) {
  const pad = ' '.repeat(childIndent);
  const inner = ' '.repeat(childIndent + 2);
  const item = ' '.repeat(childIndent + 4);
  return [
    `${pad}${extKey}:`,
    `${inner}name: "Agent Hub"`,
    `${inner}type: stdio`,
    `${inner}enabled: true`,
    `${inner}cmd: ${JSON.stringify(nodePath)}`,
    `${inner}args:`,
    ...stdioArgs.map((a) => `${item}- ${JSON.stringify(a)}`),
  ];
}

function findGooseExtensionsBlock(lines) {
  let extLine = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^extensions\s*:(?:\s*(?:\{\s*\}|null|~)?\s*(?:#.*)?)?$/.test(lines[i])) {
      extLine = i;
      break;
    }
  }
  if (extLine === -1) return null;

  let sectionEnd = lines.length;
  for (let i = extLine + 1; i < lines.length; i++) {
    const l = lines[i];
    if (l.trim() === '') continue;
    if (!/^\s/.test(l)) {
      sectionEnd = i;
      break;
    }
  }

  let childIndent = 2;
  let hasChildren = false;
  let lastChildLine = extLine;
  for (let i = extLine + 1; i < sectionEnd; i++) {
    const l = lines[i];
    if (l.trim() === '' || /^\s*#/.test(l)) continue;
    const indent = l.match(/^(\s*)/)[1].length;
    if (!hasChildren) {
      childIndent = indent > 0 ? indent : 2;
      hasChildren = true;
    }
    lastChildLine = i;
  }

  return { extLine, sectionEnd, childIndent, hasChildren, lastChildLine };
}

function findGooseExtensionEntry(lines, block, extKey) {
  const { extLine, sectionEnd, childIndent } = block;
  for (let i = extLine + 1; i < sectionEnd; i++) {
    const l = lines[i];
    if (l.trim() === '' || /^\s*#/.test(l)) continue;
    const m = /^(\s*)(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_.-]+))\s*:/.exec(l);
    if (!m) continue;
    if (m[1].length !== childIndent) continue;
    const key = m[2] ?? m[3] ?? m[4];
    if (key !== extKey) continue;

    let end = sectionEnd;
    for (let j = i + 1; j < sectionEnd; j++) {
      const next = lines[j];
      if (next.trim() === '') continue;
      const nextIndent = next.match(/^(\s*)/)[1].length;
      if (nextIndent <= childIndent) {
        end = j;
        break;
      }
    }
    while (end > i + 1 && lines[end - 1].trim() === '') end--;
    return { start: i, end };
  }
  return null;
}

export function upsertGooseExtension(content, extKey, spec) {
  const raw = String(content || '');
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';

  if (!raw.trim()) {
    const lines = ['extensions:', ...renderGooseExtensionLines(extKey, spec, 2)];
    return `${lines.join(eol)}${eol}`;
  }

  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();

  const block = findGooseExtensionsBlock(lines);
  let nextLines;
  if (!block) {
    const trimmed = [...lines];
    while (trimmed.length && trimmed[trimmed.length - 1].trim() === '') trimmed.pop();
    const added = ['extensions:', ...renderGooseExtensionLines(extKey, spec, 2)];
    nextLines = trimmed.length ? [...trimmed, '', ...added] : added;
  } else {
    const entryLines = renderGooseExtensionLines(extKey, spec, block.childIndent);
    const existing = findGooseExtensionEntry(lines, block, extKey);
    if (existing) {
      nextLines = [...lines.slice(0, existing.start), ...entryLines, ...lines.slice(existing.end)];
    } else {
      const updated = [...lines];
      updated[block.extLine] = 'extensions:';
      const insertAt = block.hasChildren ? block.lastChildLine + 1 : block.extLine + 1;
      nextLines = [...updated.slice(0, insertAt), ...entryLines, ...updated.slice(insertAt)];
    }
  }

  while (nextLines.length && nextLines[nextLines.length - 1].trim() === '') nextLines.pop();
  return `${nextLines.join(eol)}${eol}`;
}

export function removeGooseExtension(content, extKey) {
  const raw = String(content || '');
  if (!raw.trim()) return { content: raw, removed: false };
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();

  const block = findGooseExtensionsBlock(lines);
  if (!block) return { content: raw, removed: false };
  const existing = findGooseExtensionEntry(lines, block, extKey);
  if (!existing) return { content: raw, removed: false };

  let nextLines = [...lines.slice(0, existing.start), ...lines.slice(existing.end)];

  // If extensions: has no remaining child entries, remove the empty extensions: header too
  const nextBlock = findGooseExtensionsBlock(nextLines);
  if (nextBlock && !nextBlock.hasChildren) {
    const before = nextLines.slice(0, nextBlock.extLine);
    const after = nextLines.slice(nextBlock.sectionEnd);
    while (before.length && before[before.length - 1].trim() === '') before.pop();
    while (after.length && after[0].trim() === '') after.shift();
    nextLines = before.length && after.length ? [...before, '', ...after] : [...before, ...after];
  } else {
    while (nextLines.length && nextLines[nextLines.length - 1].trim() === '') nextLines.pop();
  }

  if (!nextLines.length) return { content: '', removed: true };
  return { content: `${nextLines.join(eol)}${eol}`, removed: true };
}

export function renderContinueYaml({ nodePath, stdioArgs }) {
  const lines = [
    'name: Agent Hub',
    `version: ${VERSION}`,
    'schema: v1',
    'mcpServers:',
    '  - name: agent-hub',
    `    command: ${JSON.stringify(nodePath)}`,
    '    args:',
    ...stdioArgs.map((a) => `      - ${JSON.stringify(a)}`),
  ];
  return `${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------------------
// YAML helpers (Hermes Agent ~/.hermes/config.yaml `mcp_servers:`)
// ---------------------------------------------------------------------------

export function renderHermesMcpLines(serverKey, { nodePath, stdioArgs }, childIndent = 2) {
  const pad = ' '.repeat(childIndent);
  const inner = ' '.repeat(childIndent + 2);
  const item = ' '.repeat(childIndent + 4);
  return [
    `${pad}${serverKey}:`,
    `${inner}command: ${JSON.stringify(nodePath)}`,
    `${inner}args:`,
    ...stdioArgs.map((a) => `${item}- ${JSON.stringify(a)}`),
    `${inner}enabled: true`,
    `${inner}timeout: 300`,
    `${inner}connect_timeout: 60`,
  ];
}

function findHermesMcpServersBlock(lines) {
  let blockLine = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^mcp_servers\s*:(?:\s*(?:\{\s*\}|null|~)?\s*(?:#.*)?)?$/.test(lines[i])) {
      blockLine = i;
      break;
    }
  }
  if (blockLine === -1) return null;

  let sectionEnd = lines.length;
  for (let i = blockLine + 1; i < lines.length; i++) {
    const l = lines[i];
    if (l.trim() === '') continue;
    if (!/^\s/.test(l)) {
      sectionEnd = i;
      break;
    }
  }

  let childIndent = 2;
  let hasChildren = false;
  let lastChildLine = blockLine;
  for (let i = blockLine + 1; i < sectionEnd; i++) {
    const l = lines[i];
    if (l.trim() === '' || /^\s*#/.test(l)) continue;
    const indent = l.match(/^(\s*)/)[1].length;
    if (!hasChildren) {
      childIndent = indent > 0 ? indent : 2;
      hasChildren = true;
    }
    lastChildLine = i;
  }

  return { extLine: blockLine, sectionEnd, childIndent, hasChildren, lastChildLine };
}

export function upsertHermesMcpServer(content, serverKey = 'agent_hub', spec) {
  const raw = String(content || '');
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';

  if (!raw.trim()) {
    const lines = ['mcp_servers:', ...renderHermesMcpLines(serverKey, spec, 2)];
    return `${lines.join(eol)}${eol}`;
  }

  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();

  const block = findHermesMcpServersBlock(lines);
  let nextLines;
  if (!block) {
    const trimmed = [...lines];
    while (trimmed.length && trimmed[trimmed.length - 1].trim() === '') trimmed.pop();
    const added = ['mcp_servers:', ...renderHermesMcpLines(serverKey, spec, 2)];
    nextLines = trimmed.length ? [...trimmed, '', ...added] : added;
  } else {
    const entryLines = renderHermesMcpLines(serverKey, spec, block.childIndent);
    const existing = findGooseExtensionEntry(lines, block, serverKey);
    if (existing) {
      nextLines = [...lines.slice(0, existing.start), ...entryLines, ...lines.slice(existing.end)];
    } else {
      const updated = [...lines];
      updated[block.extLine] = 'mcp_servers:';
      const insertAt = block.hasChildren ? block.lastChildLine + 1 : block.extLine + 1;
      nextLines = [...updated.slice(0, insertAt), ...entryLines, ...updated.slice(insertAt)];
    }
  }

  while (nextLines.length && nextLines[nextLines.length - 1].trim() === '') nextLines.pop();
  return `${nextLines.join(eol)}${eol}`;
}

export function removeHermesMcpServer(content, serverKey = 'agent_hub') {
  const raw = String(content || '');
  if (!raw.trim()) return { content: raw, removed: false };
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();

  const block = findHermesMcpServersBlock(lines);
  if (!block) return { content: raw, removed: false };
  const existing = findGooseExtensionEntry(lines, block, serverKey);
  if (!existing) return { content: raw, removed: false };

  let nextLines = [...lines.slice(0, existing.start), ...lines.slice(existing.end)];

  const nextBlock = findHermesMcpServersBlock(nextLines);
  if (nextBlock && !nextBlock.hasChildren) {
    const before = nextLines.slice(0, nextBlock.extLine);
    const after = nextLines.slice(nextBlock.sectionEnd);
    while (before.length && before[before.length - 1].trim() === '') before.pop();
    while (after.length && after[0].trim() === '') after.shift();
    nextLines = before.length && after.length ? [...before, '', ...after] : [...before, ...after];
  } else {
    while (nextLines.length && nextLines[nextLines.length - 1].trim() === '') nextLines.pop();
  }

  if (!nextLines.length) return { content: '', removed: true };
  return { content: `${nextLines.join(eol)}${eol}`, removed: true };
}

// ---------------------------------------------------------------------------
// Auto-Setup Wizard for 36 AI Coding Apps (`agent-hub setup` & `/api/setup/*`)
// ---------------------------------------------------------------------------

export const CLIENT_GROUPS = [
  { id: 'core', label: 'Popular / Core' },
  { id: 'chinese', label: 'Chinese AI Ecosystem' },
  { id: 'global', label: 'Global CLIs & IDEs' },
];

export const CLIENT_ALIASES = {
  // Popular / Core (10)
  claude: 'claude',
  'claude-code': 'claude',
  claudecode: 'claude',
  codex: 'codex',
  'codex-cli': 'codex',
  antigravity: 'antigravity',
  agy: 'antigravity',
  'gemini-cli': 'gemini-cli',
  gemini: 'gemini-cli',
  cursor: 'cursor',
  windsurf: 'windsurf',
  vscode: 'vscode',
  'vs-code': 'vscode',
  code: 'vscode',
  opencode: 'opencode',
  'claude-desktop': 'claude-desktop',
  desktop: 'claude-desktop',
  chatgpt: 'chatgpt',
  'openai-chatgpt': 'chatgpt',
  'chatgpt-desktop': 'chatgpt',
  'chatgpt-web': 'chatgpt',

  // Chinese Ecosystem (7)
  qwen: 'qwen',
  'qwen-code': 'qwen',
  qwencode: 'qwen',
  kimi: 'kimi',
  'kimi-code': 'kimi',
  'kimi-cli': 'kimi',
  trae: 'trae',
  'trae-ide': 'trae',
  'trae-cn': 'trae-cn',
  traecn: 'trae-cn',
  qoder: 'qoder',
  qodercli: 'qoder',
  'qoder-cn': 'qoder',
  lingma: 'qoder',
  codebuddy: 'codebuddy',
  'codebuddy-code': 'codebuddy',
  comate: 'comate',
  comatecli: 'comate',
  'baidu-comate': 'comate',

  // Global CLIs & IDEs (18)
  grok: 'grok',
  'grok-cli': 'grok',
  xai: 'grok',
  vibe: 'vibe',
  'mistral-vibe': 'vibe',
  'vibe-acp': 'vibe',
  lmstudio: 'lmstudio',
  'lm-studio': 'lmstudio',
  cline: 'cline',
  'roo-code': 'roo-code',
  roo: 'roo-code',
  roocode: 'roo-code',
  'kilo-code': 'kilo-code',
  kilo: 'kilo-code',
  kilocode: 'kilo-code',
  zed: 'zed',
  'zed-editor': 'zed',
  kiro: 'kiro',
  'aws-kiro': 'kiro',
  'kiro-cli': 'kiro',
  amazonq: 'amazonq',
  'amazon-q': 'amazonq',
  'q-cli': 'amazonq',
  amp: 'amp',
  'sourcegraph-amp': 'amp',
  goose: 'goose',
  'block-goose': 'goose',
  droid: 'droid',
  'factory-droid': 'droid',
  factory: 'droid',
  auggie: 'auggie',
  augment: 'auggie',
  'augment-code': 'auggie',
  'copilot-cli': 'copilot-cli',
  copilot: 'copilot-cli',
  'github-copilot': 'copilot-cli',
  continue: 'continue',
  'continue-dev': 'continue',
  cn: 'continue',
  junie: 'junie',
  'jetbrains-junie': 'junie',
  warp: 'warp',
  'warp-terminal': 'warp',
  openhands: 'openhands',
  'open-hands': 'openhands',
  hermes: 'hermes',
  'hermes-agent': 'hermes',
  'nous-hermes': 'hermes',
};

export const EVERYDAY_CLIENT_ORDER = [
  'claude-desktop',
  'claude',
  'cursor',
  'antigravity',
  'codex',
  'gemini-cli',
  'vscode',
  'windsurf',
  'lmstudio',
  'chatgpt',
];

export const CLIENT_RESTART_HINTS = {
  'claude-desktop': 'Quit and reopen Claude Desktop',
  claude: 'Open a new terminal for Claude Code',
  cursor: 'Reload Cursor',
  antigravity: 'Reload or reopen Antigravity',
  codex: 'Open a new terminal for Codex',
  'gemini-cli': 'Open a new terminal for Gemini CLI',
  vscode: 'Reload VS Code',
  windsurf: 'Reload Windsurf',
  opencode: 'Open a new terminal for OpenCode',
  lmstudio: 'Restart LM Studio',
  chatgpt: 'Add the HTTPS connector in ChatGPT Settings -> Connectors -> Developer Mode (enable ChatGPT origins in Settings -> Remote Access)',
  qwen: 'Open a new terminal for Qwen Code',
  kimi: 'Open a new terminal for Kimi Code CLI',
  trae: 'Restart Trae IDE',
  'trae-cn': 'Restart Trae CN',
  qoder: 'Open a new terminal for Alibaba Qoder',
  codebuddy: 'Open a new terminal for Tencent CodeBuddy',
  comate: 'Open a new terminal for Baidu Comate',
  grok: 'Open a new terminal for xAI Grok CLI',
  vibe: 'Open a new terminal for Mistral Vibe',
  cline: 'Reload VS Code or restart Cline',
  'roo-code': 'Reload VS Code',
  'kilo-code': 'Restart Kilo Code',
  zed: 'Restart Zed Editor',
  kiro: 'Open a new terminal for AWS Kiro',
  amazonq: 'Open a new terminal for Amazon Q CLI',
  amp: 'Open a new terminal for Sourcegraph Amp',
  goose: 'Open a new terminal for Block Goose',
  droid: 'Open a new terminal for Factory Droid',
  auggie: 'Open a new terminal for Augment Code',
  'copilot-cli': 'Open a new terminal for GitHub Copilot CLI',
  continue: 'Reload your IDE or start a new Continue session',
  junie: 'Restart your JetBrains IDE',
  warp: 'Restart Warp Terminal',
  openhands: 'Start a new OpenHands session',
  hermes: 'Restart Hermes Agent (or open a new `hermes` session)',
};

export function getClientRestartHint(clientId, label = '') {
  if (Object.prototype.hasOwnProperty.call(CLIENT_RESTART_HINTS, clientId)) {
    return CLIENT_RESTART_HINTS[clientId];
  }
  return label ? `Restart ${label}` : 'Restart your AI app';
}

export function getEverydayRank(clientId, fallbackIndex = 0) {
  const idx = EVERYDAY_CLIENT_ORDER.indexOf(clientId);
  if (idx !== -1) return idx + 1;
  return 100 + Math.max(0, Number(fallbackIndex) || 0);
}

export function resolveSetupClientId(raw) {
  if (typeof raw !== 'string') return null;
  const key = raw.trim().toLowerCase();
  if (!key) return null;
  return Object.prototype.hasOwnProperty.call(CLIENT_ALIASES, key) ? CLIENT_ALIASES[key] : null;
}

function stripTrailingSlashes(raw) {
  const s = String(raw || '');
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 47) end -= 1;
  return end === s.length ? s : s.slice(0, end);
}

function parseJsonObjectRaw(rawText, filePath) {
  const raw = stripJsonc(rawText).trim();
  if (!raw) return {};
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Expected JSON object in ${filePath}`);
  }
  return parsed;
}

export function backupFile(filePath) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let bakPath = `${filePath}.bak-${stamp}`;
  for (let suffix = 1; suffix <= 1000; suffix++) {
    try {
      fs.copyFileSync(filePath, bakPath, fs.constants.COPYFILE_EXCL);
      return bakPath;
    } catch (err) {
      if (err?.code === 'ENOENT') return null;
      if (err?.code === 'EEXIST') {
        bakPath = `${filePath}.bak-${stamp}-${suffix}`;
        continue;
      }
      throw err;
    }
  }
  throw new Error(`Could not allocate backup filename for ${filePath}`);
}

export function readJsonObject(filePath) {
  let rawText;
  try {
    rawText = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') return {};
    throw err;
  }
  return parseJsonObjectRaw(rawText, filePath);
}

function containerKeyForJsonFormat(format) {
  if (format === 'json-vscode-servers') return 'servers';
  if (format === 'json-opencode') return 'mcp';
  if (format === 'json-zed') return 'context_servers';
  if (format === 'json-amp') return 'amp.mcpServers';
  return 'mcpServers';
}

/**
 * Read-only check returning true if `targetPath` already configures `agent-hub`
 * for the given format. Gracefully catches I/O and parse errors so malformed
 * user configs never break status inspection.
 */
export function isClientConfigured(targetPath, format = 'json-mcpServers') {
  let fd = null;
  try {
    if (!targetPath || typeof targetPath !== 'string') return false;
    fd = fs.openSync(targetPath, 'r');
    if (!fs.fstatSync(fd).isFile()) return false;
    const raw = fs.readFileSync(fd, 'utf8');

    if (format === 'toml-codex') {
      if (!raw.trim()) return false;
      const lines = raw.replace(/\r\n/g, '\n').split('\n');
      return findTomlSectionRange(lines, 'mcp_servers.agent-hub') !== null;
    }

    if (format === 'toml-vibe') {
      if (!raw.trim()) return false;
      const lines = raw.replace(/\r\n/g, '\n').split('\n');
      return findTomlArrayTableRange(lines, 'mcp_servers', 'name', 'agent-hub') !== null;
    }

    if (format === 'yaml-goose') {
      if (!raw.trim()) return false;
      const lines = raw.replace(/\r\n/g, '\n').split('\n');
      const block = findGooseExtensionsBlock(lines);
      if (!block) return false;
      return findGooseExtensionEntry(lines, block, 'agent-hub') !== null;
    }

    if (format === 'yaml-continue') {
      if (!raw.trim()) return false;
      return /^\s*mcpServers\s*:/m.test(raw) && /\bagent-hub\b/.test(raw);
    }

    if (format === 'yaml-hermes') {
      if (!raw.trim()) return false;
      const lines = raw.replace(/\r\n/g, '\n').split('\n');
      const block = findHermesMcpServersBlock(lines);
      if (!block) return false;
      return (
        findGooseExtensionEntry(lines, block, 'agent_hub') !== null ||
        findGooseExtensionEntry(lines, block, 'agent-hub') !== null
      );
    }

    // JSON / JSONC formats
    const data = parseJsonObjectRaw(raw, targetPath);
    const containerKey = containerKeyForJsonFormat(format);
    const bucket = data[containerKey];
    return Boolean(
      bucket &&
        typeof bucket === 'object' &&
        !Array.isArray(bucket) &&
        Object.prototype.hasOwnProperty.call(bucket, 'agent-hub'),
    );
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

function appSupportDir(home, platform, appDataDir, env = process.env) {
  if (platform === 'win32') {
    return appDataDir || env?.APPDATA || path.join(home, 'AppData', 'Roaming');
  }
  if (platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support');
  }
  return path.join(home, '.config');
}

function xdgOrWinAppDataDir(home, platform, appDataDir, env = process.env) {
  if (platform === 'win32') {
    return appDataDir || env?.APPDATA || path.join(home, 'AppData', 'Roaming');
  }
  return path.join(home, '.config');
}

function resolveEffectiveAppDataDir(options, homeDir) {
  if (options.appDataDir) return options.appDataDir;
  if (options.env && options.env.APPDATA) return options.env.APPDATA;
  if (options.homeDir) return path.join(homeDir, 'AppData', 'Roaming');
  return undefined;
}

export function buildChatGptConnectorSnippet({ agent = 'chatgpt', port = 18790, tokenHint = '<token>' } = {}) {
  const portNum = Number(port);
  const safePort = Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535 ? portNum : 18790;
  const cleanAgent = String(agent || 'chatgpt').trim().toLowerCase().replace(/^@/, '') || 'chatgpt';
  return [
    '# ChatGPT (Web & Desktop) — Custom MCP Connector (Developer Mode)',
    '# 1. Expose Agent Hub over HTTPS with a quick tunnel:',
    `#      tailscale funnel ${safePort}`,
    '#    OR:',
    `#      cloudflared tunnel --url http://127.0.0.1:${safePort}`,
    '# 2. In Agent Hub -> Settings -> Remote Access, enable the 1-click toggle for',
    '#    https://chatgpt.com & https://chat.openai.com.',
    '# 3. In ChatGPT -> Settings -> Connectors -> Developer Mode, configure:',
    `MCP Server URL: https://<your-tailscale-or-tunnel-host>/mcp?agent=${encodeURIComponent(cleanAgent)}`,
    `Auth Header:    Authorization: Bearer ${tokenHint}`,
  ].join('\n');
}

export function buildClientDefinitions({ homeDir, cwd, platform, appDataDir, env = process.env }) {
  const appSupport = appSupportDir(homeDir, platform, appDataDir, env);
  const xdgWin = xdgOrWinAppDataDir(homeDir, platform, appDataDir, env);

  const claudeDesktopPath = path.join(appSupport, 'Claude', 'claude_desktop_config.json');
  const vscodeUserDir = path.join(appSupport, 'Code', 'User');
  const vscodeUserMcpPath = path.join(vscodeUserDir, 'mcp.json');
  const traeUserMcpPath = path.join(appSupport, 'Trae', 'User', 'mcp.json');
  const traeCnUserMcpPath = path.join(appSupport, 'Trae CN', 'User', 'mcp.json');
  const clineVscodeDir = path.join(vscodeUserDir, 'globalStorage', 'saoudrizwan.claude-dev');
  const clineVscodePath = path.join(clineVscodeDir, 'settings', 'cline_mcp_settings.json');
  const rooVscodeDir = path.join(vscodeUserDir, 'globalStorage', 'rooveterinaryinc.roo-cline');
  const rooVscodePath = path.join(rooVscodeDir, 'settings', 'mcp_settings.json');
  const zedConfigPath = path.join(xdgWin, platform === 'win32' ? 'Zed' : 'zed', 'settings.json');
  const ampConfigPath = path.join(xdgWin, 'amp', 'settings.json');
  const gooseConfigPath =
    platform === 'win32'
      ? path.join(xdgWin, 'Block', 'goose', 'config', 'config.yaml')
      : path.join(homeDir, '.config', 'goose', 'config.yaml');

  return [
    // --- Popular / Core (9) ---
    {
      id: 'claude',
      group: 'core',
      label: 'Claude Code',
      defaultAgent: 'claude',
      cliBin: 'claude',
      userPaths: () => [{ path: path.join(homeDir, '.claude.json'), format: 'json-mcpServers' }],
      projectPaths: () => [{ path: path.join(cwd, '.mcp.json'), format: 'json-mcpServers' }],
      detectPaths: () => [path.join(homeDir, '.claude.json'), path.join(homeDir, '.claude')],
    },
    {
      id: 'codex',
      group: 'core',
      label: 'Codex',
      defaultAgent: 'codex',
      cliBin: 'codex',
      userPaths: () => [{ path: path.join(homeDir, '.codex', 'config.toml'), format: 'toml-codex' }],
      projectPaths: () => [{ path: path.join(cwd, '.codex', 'config.toml'), format: 'toml-codex' }],
      detectPaths: () => [path.join(homeDir, '.codex', 'config.toml'), path.join(homeDir, '.codex')],
    },
    {
      id: 'antigravity',
      group: 'core',
      label: 'Antigravity',
      defaultAgent: 'gemini',
      cliBin: 'agy',
      userPaths: () => {
        const targets = [{ path: path.join(homeDir, '.gemini', 'config', 'mcp_config.json'), format: 'json-mcpServers' }];
        const legacy = path.join(homeDir, '.gemini', 'antigravity', 'mcp_config.json');
        if (fs.existsSync(legacy)) {
          targets.push({ path: legacy, format: 'json-mcpServers', legacy: true });
        }
        return targets;
      },
      projectPaths: () => [{ path: path.join(cwd, '.agents', 'mcp_config.json'), format: 'json-mcpServers' }],
      detectPaths: () => [
        path.join(homeDir, '.gemini', 'config', 'mcp_config.json'),
        path.join(homeDir, '.gemini', 'config'),
        path.join(homeDir, '.gemini', 'antigravity', 'mcp_config.json'),
        path.join(homeDir, '.gemini', 'antigravity'),
      ],
    },
    {
      id: 'gemini-cli',
      group: 'core',
      label: 'Gemini CLI',
      defaultAgent: 'gemini',
      cliBin: 'gemini',
      userPaths: () => [{ path: path.join(homeDir, '.gemini', 'settings.json'), format: 'json-mcpServers' }],
      projectPaths: () => [{ path: path.join(cwd, '.gemini', 'settings.json'), format: 'json-mcpServers' }],
      detectPaths: () => [path.join(homeDir, '.gemini', 'settings.json'), path.join(homeDir, '.gemini')],
    },
    {
      id: 'cursor',
      group: 'core',
      label: 'Cursor',
      defaultAgent: 'cursor',
      cliBin: 'cursor',
      userPaths: () => [{ path: path.join(homeDir, '.cursor', 'mcp.json'), format: 'json-mcpServers' }],
      projectPaths: () => [{ path: path.join(cwd, '.cursor', 'mcp.json'), format: 'json-mcpServers' }],
      detectPaths: () => [path.join(homeDir, '.cursor', 'mcp.json'), path.join(homeDir, '.cursor')],
    },
    {
      id: 'windsurf',
      group: 'core',
      label: 'Windsurf',
      defaultAgent: 'windsurf',
      cliBin: 'windsurf',
      userPaths: () => [{ path: path.join(homeDir, '.codeium', 'windsurf', 'mcp_config.json'), format: 'json-mcpServers' }],
      projectPaths: () => [],
      detectPaths: () => [
        path.join(homeDir, '.codeium', 'windsurf', 'mcp_config.json'),
        path.join(homeDir, '.codeium', 'windsurf'),
      ],
    },
    {
      id: 'vscode',
      group: 'core',
      label: 'VS Code',
      defaultAgent: 'vscode',
      cliBin: 'code',
      userPaths: () => [{ path: vscodeUserMcpPath, format: 'json-vscode-servers' }],
      projectPaths: () => [{ path: path.join(cwd, '.vscode', 'mcp.json'), format: 'json-vscode-servers' }],
      detectPaths: () => [vscodeUserMcpPath, vscodeUserDir],
    },
    {
      id: 'opencode',
      group: 'core',
      label: 'OpenCode',
      defaultAgent: 'opencode',
      cliBin: 'opencode',
      userPaths: () => [{ path: path.join(homeDir, '.config', 'opencode', 'opencode.json'), format: 'json-opencode' }],
      projectPaths: () => [{ path: path.join(cwd, 'opencode.json'), format: 'json-opencode' }],
      detectPaths: () => [
        path.join(homeDir, '.config', 'opencode', 'opencode.json'),
        path.join(homeDir, '.config', 'opencode'),
      ],
    },
    {
      id: 'claude-desktop',
      group: 'core',
      label: 'Claude Desktop',
      defaultAgent: 'claude',
      cliBin: null,
      userPaths: () => [{ path: claudeDesktopPath, format: 'json-mcpServers' }],
      projectPaths: () => [],
      detectPaths: () => [claudeDesktopPath, path.dirname(claudeDesktopPath)],
    },
    {
      id: 'chatgpt',
      group: 'core',
      label: 'ChatGPT (Web & Desktop)',
      defaultAgent: 'chatgpt',
      cliBin: null,
      format: 'remote-mcp',
      supportsAutoConnect: false,
      userPaths: () => [],
      projectPaths: () => [],
      detectPaths: () => [],
    },

    // --- Chinese Ecosystem (7) ---
    {
      id: 'qwen',
      group: 'chinese',
      label: 'Qwen Code',
      defaultAgent: 'qwen',
      cliBin: 'qwen',
      userPaths: () => [{ path: path.join(homeDir, '.qwen', 'settings.json'), format: 'json-mcpServers' }],
      projectPaths: () => [{ path: path.join(cwd, '.qwen', 'settings.json'), format: 'json-mcpServers' }],
      detectPaths: () => [path.join(homeDir, '.qwen', 'settings.json'), path.join(homeDir, '.qwen')],
    },
    {
      id: 'kimi',
      group: 'chinese',
      label: 'Kimi Code CLI',
      defaultAgent: 'kimi',
      cliBin: 'kimi',
      userPaths: () => [{ path: path.join(homeDir, '.kimi-code', 'mcp.json'), format: 'json-mcpServers' }],
      projectPaths: () => [{ path: path.join(cwd, '.kimi-code', 'mcp.json'), format: 'json-mcpServers' }],
      detectPaths: () => [path.join(homeDir, '.kimi-code', 'mcp.json'), path.join(homeDir, '.kimi-code')],
    },
    {
      id: 'trae',
      group: 'chinese',
      label: 'Trae IDE',
      defaultAgent: 'trae',
      cliBin: null,
      userPaths: () => [{ path: traeUserMcpPath, format: 'json-mcpServers' }],
      projectPaths: () => [{ path: path.join(cwd, '.trae', 'mcp.json'), format: 'json-mcpServers' }],
      detectPaths: () => [traeUserMcpPath, path.dirname(traeUserMcpPath)],
    },
    {
      id: 'trae-cn',
      group: 'chinese',
      label: 'Trae CN',
      defaultAgent: 'trae',
      cliBin: null,
      userPaths: () => [{ path: traeCnUserMcpPath, format: 'json-mcpServers' }],
      projectPaths: () => [{ path: path.join(cwd, '.trae', 'mcp.json'), format: 'json-mcpServers' }],
      detectPaths: () => [traeCnUserMcpPath, path.dirname(traeCnUserMcpPath)],
    },
    {
      id: 'qoder',
      group: 'chinese',
      label: 'Alibaba Qoder',
      defaultAgent: 'qoder',
      cliBin: 'qodercli',
      userPaths: () => [{ path: path.join(homeDir, '.qoder', 'settings.json'), format: 'json-mcpServers' }],
      projectPaths: () => [{ path: path.join(cwd, '.qoder', 'settings.json'), format: 'json-mcpServers' }],
      detectPaths: () => [path.join(homeDir, '.qoder', 'settings.json'), path.join(homeDir, '.qoder')],
    },
    {
      id: 'codebuddy',
      group: 'chinese',
      label: 'Tencent CodeBuddy',
      defaultAgent: 'codebuddy',
      cliBin: 'codebuddy',
      userPaths: () => [{ path: path.join(homeDir, '.codebuddy', '.mcp.json'), format: 'json-mcpServers' }],
      projectPaths: () => [{ path: path.join(cwd, '.mcp.json'), format: 'json-mcpServers' }],
      detectPaths: () => [
        path.join(homeDir, '.codebuddy', '.mcp.json'),
        path.join(homeDir, '.codebuddy', 'mcp.json'),
        path.join(homeDir, '.codebuddy'),
      ],
    },
    {
      id: 'comate',
      group: 'chinese',
      label: 'Baidu Comate',
      defaultAgent: 'comate',
      cliBin: 'comatecli',
      userPaths: () => [{ path: path.join(homeDir, '.comate', 'mcp.json'), format: 'json-mcpServers' }],
      projectPaths: () => [{ path: path.join(cwd, '.comate', 'mcp.json'), format: 'json-mcpServers' }],
      detectPaths: () => [path.join(homeDir, '.comate', 'mcp.json'), path.join(homeDir, '.comate')],
    },

    // --- Global CLIs & IDEs (18) ---
    {
      id: 'grok',
      group: 'global',
      label: 'xAI Grok CLI',
      defaultAgent: 'grok',
      cliBin: 'grok',
      userPaths: () => [{ path: path.join(homeDir, '.grok', 'config.toml'), format: 'toml-codex' }],
      projectPaths: () => [{ path: path.join(cwd, '.grok', 'config.toml'), format: 'toml-codex' }],
      detectPaths: () => [path.join(homeDir, '.grok', 'config.toml'), path.join(homeDir, '.grok')],
    },
    {
      id: 'vibe',
      group: 'global',
      label: 'Mistral Vibe',
      defaultAgent: 'vibe',
      cliBin: 'vibe',
      userPaths: () => [{ path: path.join(homeDir, '.vibe', 'config.toml'), format: 'toml-vibe' }],
      projectPaths: () => [{ path: path.join(cwd, '.vibe', 'config.toml'), format: 'toml-vibe' }],
      detectPaths: () => [path.join(homeDir, '.vibe', 'config.toml'), path.join(homeDir, '.vibe')],
    },
    {
      id: 'lmstudio',
      group: 'global',
      label: 'LM Studio',
      defaultAgent: 'lmstudio',
      cliBin: 'lms',
      userPaths: () => [{ path: path.join(homeDir, '.lmstudio', 'mcp.json'), format: 'json-mcpServers' }],
      projectPaths: () => [],
      detectPaths: () => [path.join(homeDir, '.lmstudio', 'mcp.json'), path.join(homeDir, '.lmstudio')],
    },
    {
      id: 'cline',
      group: 'global',
      label: 'Cline',
      defaultAgent: 'cline',
      cliBin: 'cline',
      userPaths: () => {
        const targets = [
          {
            path: path.join(homeDir, '.cline', 'data', 'settings', 'cline_mcp_settings.json'),
            format: 'json-mcpServers',
          },
        ];
        if (fs.existsSync(clineVscodePath) || fs.existsSync(clineVscodeDir)) {
          targets.push({ path: clineVscodePath, format: 'json-mcpServers', variant: 'VS Code' });
        }
        return targets;
      },
      projectPaths: () => [],
      detectPaths: () => [
        path.join(homeDir, '.cline', 'data', 'settings', 'cline_mcp_settings.json'),
        path.join(homeDir, '.cline'),
        clineVscodePath,
        clineVscodeDir,
      ],
    },
    {
      id: 'roo-code',
      group: 'global',
      label: 'Roo Code',
      defaultAgent: 'roo',
      cliBin: null,
      userPaths: () => [{ path: rooVscodePath, format: 'json-mcpServers' }],
      projectPaths: () => [{ path: path.join(cwd, '.roo', 'mcp.json'), format: 'json-mcpServers' }],
      detectPaths: () => [rooVscodePath, rooVscodeDir],
    },
    {
      id: 'kilo-code',
      group: 'global',
      label: 'Kilo Code',
      defaultAgent: 'kilo',
      cliBin: 'kilo',
      userPaths: () => [{ path: path.join(homeDir, '.config', 'kilo', 'kilo.jsonc'), format: 'json-opencode' }],
      projectPaths: () => [{ path: path.join(cwd, 'kilo.jsonc'), format: 'json-opencode' }],
      detectPaths: () => [
        path.join(homeDir, '.config', 'kilo', 'kilo.jsonc'),
        path.join(homeDir, '.config', 'kilo'),
      ],
    },
    {
      id: 'zed',
      group: 'global',
      label: 'Zed Editor',
      defaultAgent: 'zed',
      cliBin: 'zed',
      userPaths: () => [{ path: zedConfigPath, format: 'json-zed' }],
      projectPaths: () => [{ path: path.join(cwd, '.zed', 'settings.json'), format: 'json-zed' }],
      detectPaths: () => [zedConfigPath, path.dirname(zedConfigPath)],
    },
    {
      id: 'kiro',
      group: 'global',
      label: 'AWS Kiro',
      defaultAgent: 'kiro',
      cliBin: 'kiro-cli',
      userPaths: () => [{ path: path.join(homeDir, '.kiro', 'settings', 'mcp.json'), format: 'json-mcpServers' }],
      projectPaths: () => [{ path: path.join(cwd, '.kiro', 'settings', 'mcp.json'), format: 'json-mcpServers' }],
      detectPaths: () => [
        path.join(homeDir, '.kiro', 'settings', 'mcp.json'),
        path.join(homeDir, '.kiro'),
      ],
    },
    {
      id: 'amazonq',
      group: 'global',
      label: 'Amazon Q CLI',
      defaultAgent: 'amazonq',
      cliBin: 'q',
      userPaths: () => [{ path: path.join(homeDir, '.aws', 'amazonq', 'mcp.json'), format: 'json-mcpServers' }],
      projectPaths: () => [{ path: path.join(cwd, '.amazonq', 'mcp.json'), format: 'json-mcpServers' }],
      detectPaths: () => [
        path.join(homeDir, '.aws', 'amazonq', 'mcp.json'),
        path.join(homeDir, '.aws', 'amazonq'),
      ],
    },
    {
      id: 'amp',
      group: 'global',
      label: 'Sourcegraph Amp',
      defaultAgent: 'amp',
      cliBin: 'amp',
      userPaths: () => [{ path: ampConfigPath, format: 'json-amp' }],
      projectPaths: () => [{ path: path.join(cwd, '.amp', 'settings.json'), format: 'json-amp' }],
      detectPaths: () => [
        ampConfigPath,
        path.dirname(ampConfigPath),
      ],
    },
    {
      id: 'goose',
      group: 'global',
      label: 'Block Goose',
      defaultAgent: 'goose',
      cliBin: 'goose',
      userPaths: () => [{ path: gooseConfigPath, format: 'yaml-goose' }],
      projectPaths: () => [],
      detectPaths: () => [gooseConfigPath, path.dirname(gooseConfigPath)],
    },
    {
      id: 'droid',
      group: 'global',
      label: 'Factory Droid',
      defaultAgent: 'droid',
      cliBin: 'droid',
      userPaths: () => [{ path: path.join(homeDir, '.factory', 'mcp.json'), format: 'json-mcpServers' }],
      projectPaths: () => [{ path: path.join(cwd, '.factory', 'mcp.json'), format: 'json-mcpServers' }],
      detectPaths: () => [path.join(homeDir, '.factory', 'mcp.json'), path.join(homeDir, '.factory')],
    },
    {
      id: 'auggie',
      group: 'global',
      label: 'Augment Code',
      defaultAgent: 'auggie',
      cliBin: 'auggie',
      userPaths: () => [{ path: path.join(homeDir, '.augment', 'settings.json'), format: 'json-mcpServers' }],
      projectPaths: () => [],
      detectPaths: () => [path.join(homeDir, '.augment', 'settings.json'), path.join(homeDir, '.augment')],
    },
    {
      id: 'copilot-cli',
      group: 'global',
      label: 'GitHub Copilot CLI',
      defaultAgent: 'copilot',
      cliBin: 'copilot',
      userPaths: () => [{ path: path.join(homeDir, '.copilot', 'mcp-config.json'), format: 'json-copilot-cli' }],
      projectPaths: () => [{ path: path.join(cwd, '.github', 'mcp.json'), format: 'json-copilot-cli' }],
      detectPaths: () => [
        path.join(homeDir, '.copilot', 'mcp-config.json'),
        path.join(homeDir, '.copilot'),
      ],
    },
    {
      id: 'continue',
      group: 'global',
      label: 'Continue.dev',
      defaultAgent: 'continue',
      cliBin: 'cn',
      userPaths: () => [{ path: path.join(homeDir, '.continue', 'mcpServers', 'agent-hub.yaml'), format: 'yaml-continue' }],
      projectPaths: () => [{ path: path.join(cwd, '.continue', 'mcpServers', 'agent-hub.yaml'), format: 'yaml-continue' }],
      detectPaths: () => [
        path.join(homeDir, '.continue', 'mcpServers', 'agent-hub.yaml'),
        path.join(homeDir, '.continue', 'config.yaml'),
        path.join(homeDir, '.continue'),
      ],
    },
    {
      id: 'junie',
      group: 'global',
      label: 'JetBrains Junie',
      defaultAgent: 'junie',
      cliBin: null,
      userPaths: () => [{ path: path.join(homeDir, '.junie', 'mcp', 'mcp.json'), format: 'json-mcpServers' }],
      projectPaths: () => [{ path: path.join(cwd, '.junie', 'mcp', 'mcp.json'), format: 'json-mcpServers' }],
      detectPaths: () => [path.join(homeDir, '.junie', 'mcp', 'mcp.json'), path.join(homeDir, '.junie')],
    },
    {
      id: 'warp',
      group: 'global',
      label: 'Warp Terminal',
      defaultAgent: 'warp',
      cliBin: null,
      userPaths: () => [{ path: path.join(homeDir, '.warp', '.mcp.json'), format: 'json-mcpServers' }],
      projectPaths: () => [{ path: path.join(cwd, '.warp', '.mcp.json'), format: 'json-mcpServers' }],
      detectPaths: () => [path.join(homeDir, '.warp', '.mcp.json'), path.join(homeDir, '.warp')],
    },
    {
      id: 'openhands',
      group: 'global',
      label: 'OpenHands',
      defaultAgent: 'openhands',
      cliBin: 'openhands',
      userPaths: () => [{ path: path.join(homeDir, '.openhands', 'mcp.json'), format: 'json-mcpServers' }],
      projectPaths: () => [],
      detectPaths: () => [path.join(homeDir, '.openhands', 'mcp.json'), path.join(homeDir, '.openhands')],
    },
    {
      id: 'hermes',
      group: 'global',
      label: 'Hermes Agent',
      defaultAgent: 'hermes',
      cliBin: 'hermes',
      userPaths: () => [{ path: path.join(homeDir, '.hermes', 'config.yaml'), format: 'yaml-hermes' }],
      projectPaths: () => [],
      detectPaths: () => [path.join(homeDir, '.hermes', 'config.yaml'), path.join(homeDir, '.hermes')],
    },
  ];
}

export function buildStdioArgs({ stdioPath, agentName, dataDir, url }) {
  const args = ['--no-warnings', stdioPath, '--agent', agentName];
  if (dataDir) args.push('--data-dir', dataDir);
  if (url) args.push('--url', url);
  return args;
}

export function computeClientMutation({ targetPath, format, nodePath, stdioArgs, uninstall }) {
  const exists = fs.existsSync(targetPath);

  if (format === 'toml-codex') {
    const current = exists ? fs.readFileSync(targetPath, 'utf8') : '';
    if (uninstall) {
      if (!exists) return { changed: false, exists, nextContent: current, preview: '(file not found)' };
      const { content: nextContent, removed } = removeTomlSection(current, 'mcp_servers.agent-hub');
      return {
        changed: removed,
        exists,
        nextContent,
        preview: removed ? '- remove [mcp_servers.agent-hub]' : '(not configured)',
      };
    }
    const bodyLines = [
      `command = ${JSON.stringify(nodePath)}`,
      `args = [${stdioArgs.map((a) => JSON.stringify(a)).join(', ')}]`,
    ];
    const nextContent = upsertTomlSection(current, 'mcp_servers.agent-hub', bodyLines);
    const changed = nextContent !== current;
    return {
      changed,
      exists,
      nextContent,
      preview: `[mcp_servers.agent-hub]\n${bodyLines.join('\n')}`,
    };
  }

  if (format === 'toml-vibe') {
    const current = exists ? fs.readFileSync(targetPath, 'utf8') : '';
    if (uninstall) {
      if (!exists) return { changed: false, exists, nextContent: current, preview: '(file not found)' };
      const { content: nextContent, removed } = removeTomlArrayTable(current, 'mcp_servers', 'name', 'agent-hub');
      return {
        changed: removed,
        exists,
        nextContent,
        preview: removed ? '- remove [[mcp_servers]] name = "agent-hub"' : '(not configured)',
      };
    }
    const bodyLines = [
      'name = "agent-hub"',
      'transport = "stdio"',
      `command = ${JSON.stringify(nodePath)}`,
      `args = [${stdioArgs.map((a) => JSON.stringify(a)).join(', ')}]`,
    ];
    const nextContent = upsertTomlArrayTable(current, 'mcp_servers', 'name', 'agent-hub', bodyLines);
    const changed = nextContent !== current;
    return {
      changed,
      exists,
      nextContent,
      preview: `[[mcp_servers]]\n${bodyLines.join('\n')}`,
    };
  }

  if (format === 'yaml-goose') {
    const current = exists ? fs.readFileSync(targetPath, 'utf8') : '';
    if (uninstall) {
      if (!exists) return { changed: false, exists, nextContent: current, preview: '(file not found)' };
      const { content: nextContent, removed } = removeGooseExtension(current, 'agent-hub');
      return {
        changed: removed,
        exists,
        nextContent,
        preview: removed ? '- remove extensions.agent-hub' : '(not configured)',
      };
    }
    const nextContent = upsertGooseExtension(current, 'agent-hub', { nodePath, stdioArgs });
    const changed = nextContent !== current;
    return {
      changed,
      exists,
      nextContent,
      preview: ['extensions:', ...renderGooseExtensionLines('agent-hub', { nodePath, stdioArgs }, 2)].join('\n'),
    };
  }

  if (format === 'yaml-continue') {
    const current = exists ? fs.readFileSync(targetPath, 'utf8') : '';
    if (uninstall) {
      if (!exists) return { changed: false, exists, nextContent: current, preview: '(file not found)' };
      return {
        changed: true,
        exists,
        deleteFile: true,
        nextContent: '',
        preview: `- delete ${targetPath}`,
      };
    }
    const nextContent = renderContinueYaml({ nodePath, stdioArgs });
    const changed = !exists || nextContent !== current;
    return {
      changed,
      exists,
      nextContent,
      preview: nextContent.trimEnd(),
    };
  }

  if (format === 'yaml-hermes') {
    const current = exists ? fs.readFileSync(targetPath, 'utf8') : '';
    if (uninstall) {
      if (!exists) return { changed: false, exists, nextContent: current, preview: '(file not found)' };
      const r1 = removeHermesMcpServer(current, 'agent_hub');
      const r2 = removeHermesMcpServer(r1.content, 'agent-hub');
      const removed = r1.removed || r2.removed;
      return {
        changed: removed,
        exists,
        nextContent: r2.content,
        preview: removed ? '- remove mcp_servers.agent_hub' : '(not configured)',
      };
    }
    const nextContent = upsertHermesMcpServer(current, 'agent_hub', { nodePath, stdioArgs });
    const changed = nextContent !== current;
    return {
      changed,
      exists,
      nextContent,
      preview: ['mcp_servers:', ...renderHermesMcpLines('agent_hub', { nodePath, stdioArgs }, 2)].join('\n'),
    };
  }

  // JSON / JSONC-based formats
  const currentRaw = exists ? fs.readFileSync(targetPath, 'utf8') : '';
  const data = readJsonObject(targetPath);
  const containerKey = containerKeyForJsonFormat(format);

  if (uninstall) {
    if (!exists || !data[containerKey] || !Object.prototype.hasOwnProperty.call(data[containerKey], 'agent-hub')) {
      return { changed: false, exists, nextContent: currentRaw, preview: '(not configured)' };
    }
    delete data[containerKey]['agent-hub'];
    const nextContent = `${JSON.stringify(data, null, 2)}\n`;
    return {
      changed: true,
      exists,
      nextContent,
      preview: `- remove ${containerKey}["agent-hub"]`,
    };
  }

  let entry;
  if (format === 'json-vscode-servers') {
    entry = { type: 'stdio', command: nodePath, args: stdioArgs };
  } else if (format === 'json-opencode') {
    entry = { type: 'local', command: [nodePath, ...stdioArgs] };
  } else if (format === 'json-zed') {
    entry = { command: nodePath, args: stdioArgs, env: {} };
  } else if (format === 'json-copilot-cli') {
    entry = { type: 'local', command: nodePath, args: stdioArgs, tools: ['*'] };
  } else {
    entry = { command: nodePath, args: stdioArgs };
  }

  if (!data[containerKey] || typeof data[containerKey] !== 'object' || Array.isArray(data[containerKey])) {
    data[containerKey] = {};
  }
  const existingEntry = data[containerKey]['agent-hub'];
  const alreadyMatches = existingEntry && JSON.stringify(existingEntry) === JSON.stringify(entry);
  data[containerKey]['agent-hub'] = entry;
  const nextContent = `${JSON.stringify(data, null, 2)}\n`;
  return {
    changed: !exists || !alreadyMatches,
    exists,
    nextContent,
    preview: JSON.stringify({ [containerKey]: { 'agent-hub': entry } }, null, 2),
  };
}

function writeFileAtomically(targetPath, content) {
  const rand = Math.random().toString(16).slice(2, 10);
  const tmpPath = `${targetPath}.${process.pid}.${rand}.tmp`;
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
    let renamed = false;
    let lastErr = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        fs.renameSync(tmpPath, targetPath);
        renamed = true;
        break;
      } catch (err) {
        lastErr = err;
        if (!['EPERM', 'EACCES', 'EBUSY'].includes(err?.code)) break;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 * (attempt + 1));
      }
    }
    if (!renamed) throw lastErr;
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      /* ignore cleanup error */
    }
    throw err;
  }
}

export function listSetupClients(options = {}) {
  const homeDir = options.homeDir || os.homedir();
  const cwd = options.cwd || process.cwd();
  const platform = options.platform || process.platform;
  const env = options.env || process.env;
  const appDataDir = resolveEffectiveAppDataDir(options, homeDir);
  const scope = options.scope === 'project' ? 'project' : 'user';
  const detectCli = options.detectCli !== undefined ? Boolean(options.detectCli) : !options.homeDir;

  const defs = buildClientDefinitions({ homeDir, cwd, platform, appDataDir, env });
  const clients = defs.map((def, idx) => {
    const userTargets = def.userPaths();
    const projectTargets = def.projectPaths();
    const activeTargets = scope === 'project' ? projectTargets : userTargets;
    const detectedByFile = def.detectPaths().some((p) => fs.existsSync(p));
    const detectedByProject =
      scope === 'project' &&
      projectTargets.some((t) => fs.existsSync(t.path) || fs.existsSync(path.dirname(t.path)));
    const detectedByBin = detectCli && def.cliBin ? Boolean(resolveCommand(def.cliBin, { env, platform })) : false;
    const detected = detectedByFile || detectedByProject || detectedByBin;
    const detectedBy = [];
    if (detectedByFile) detectedBy.push('config');
    if (detectedByProject) detectedBy.push('project');
    if (detectedByBin) detectedBy.push(`bin:${def.cliBin}`);

    const configuredPaths = [];
    for (const t of activeTargets) {
      if (isClientConfigured(t.path, t.format)) {
        configuredPaths.push(t.path);
      }
    }
    const configured = configuredPaths.length > 0;
    const restartHint = getClientRestartHint(def.id, def.label);
    const everydayRank = getEverydayRank(def.id, idx);
    const format = def.format || (activeTargets[0] || userTargets[0])?.format || 'json-mcpServers';
    const supportsAutoConnect = def.supportsAutoConnect !== false && userTargets.length > 0;
    const snippet =
      format === 'remote-mcp'
        ? buildChatGptConnectorSnippet({
            agent: def.defaultAgent,
            port: options.port || options.config?.port || 18790,
          })
        : undefined;

    return {
      id: def.id,
      label: def.label,
      group: def.group,
      defaultAgent: def.defaultAgent,
      cliBin: def.cliBin,
      format,
      path: activeTargets[0]?.path || null,
      supportsProject: projectTargets.length > 0,
      supportsAutoConnect,
      ...(snippet ? { snippet } : {}),
      detected,
      detectedBy,
      configured,
      configuredPaths,
      restartHint,
      everydayRank,
    };
  });

  const groups = CLIENT_GROUPS.map((g) => ({
    id: g.id,
    label: g.label,
    clients: clients.filter((c) => c.group === g.id),
  }));

  return {
    scope,
    total: clients.length,
    detected: clients.filter((c) => c.detected).length,
    configuredCount: clients.filter((c) => c.configured).length,
    groups,
    clients,
  };
}

export function setupClients(options = {}) {
  const homeDir = options.homeDir || os.homedir();
  const cwd = options.cwd || process.cwd();
  const platform = options.platform || process.platform;
  const env = options.env || process.env;
  const appDataDir = resolveEffectiveAppDataDir(options, homeDir);
  const scope = options.scope === 'project' ? 'project' : 'user';
  const dryRun = Boolean(options.dryRun);
  const uninstall = Boolean(options.uninstall);
  const selectAll = Boolean(options.all);
  const explicitAgent = options.agent ? String(options.agent).trim() : '';
  const config = options.config || loadConfig();
  const nodePath = options.nodePath || process.execPath;
  const stdioPath = options.stdioPath || path.join(config.rootDir, 'mcp-stdio.mjs');
  const detectCli = options.detectCli !== undefined ? Boolean(options.detectCli) : !options.homeDir;

  const defs = buildClientDefinitions({ homeDir, cwd, platform, appDataDir, env });
  let selectedIds = null;

  const hasExplicitClients =
    Array.isArray(options.clients)
      ? options.clients.length > 0
      : Boolean(options.clients && String(options.clients).trim() && String(options.clients).trim().toLowerCase() !== 'all');

  if (hasExplicitClients) {
    selectedIds = new Set();
    const rawList = Array.isArray(options.clients)
      ? options.clients.map((s) => String(s ?? '').trim()).filter(Boolean)
      : String(options.clients)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
    for (const item of rawList) {
      const key = resolveSetupClientId(item);
      if (!key) {
        throw new Error(
          `Unknown client "${item}". Supported (${SUPPORTED_SETUP_CLIENTS.length}): ${SUPPORTED_SETUP_CLIENTS.join(', ')}`,
        );
      }
      selectedIds.add(key);
    }
  }

  const results = [];
  for (const def of defs) {
    const targets = scope === 'project' ? def.projectPaths() : def.userPaths();

    if (selectedIds) {
      if (!selectedIds.has(def.id)) continue;
      if (def.format === 'remote-mcp' || def.supportsAutoConnect === false) {
        const agentName = explicitAgent || def.defaultAgent;
        results.push({
          client: def.id,
          label: def.label,
          agent: agentName,
          path: null,
          format: def.format || 'remote-mcp',
          supportsAutoConnect: false,
          status: 'skipped',
          reason: `${def.label} requires a manual HTTPS Remote MCP connector (ChatGPT Settings -> Connectors -> Developer Mode). Run \`agent-hub mcp-config --client ${def.id}\` or open Settings -> Remote Access.`,
          backup: null,
          preview: buildChatGptConnectorSnippet({
            agent: agentName,
            port: options.port || config?.port || 18790,
          }),
        });
        continue;
      }
      if (targets.length === 0) {
        results.push({
          client: def.id,
          label: def.label,
          agent: explicitAgent || def.defaultAgent,
          path: null,
          format: null,
          status: 'skipped',
          reason: `${def.label} only supports --scope user`,
          backup: null,
          preview: '',
        });
        continue;
      }
    } else if (!selectAll) {
      if (targets.length === 0) continue;
      const detectedByFile = def.detectPaths().some((p) => fs.existsSync(p));
      const detectedByProject =
        scope === 'project' && targets.some((t) => fs.existsSync(t.path) || fs.existsSync(path.dirname(t.path)));
      const detectedByBin = detectCli && def.cliBin ? Boolean(resolveCommand(def.cliBin, { env, platform })) : false;
      if (!detectedByFile && !detectedByProject && !detectedByBin) continue;
    } else if (targets.length === 0) {
      continue;
    }

    const agentName = explicitAgent || def.defaultAgent;
    const stdioArgs = buildStdioArgs({
      stdioPath,
      agentName,
      dataDir: options.explicitDataDir || '',
      url: options.explicitUrl || '',
    });

    for (const t of targets) {
      try {
        const mut = computeClientMutation({
          targetPath: t.path,
          format: t.format,
          nodePath,
          stdioArgs,
          uninstall,
        });

        let status;
        let backup = null;
        if (!mut.changed) {
          status = 'unchanged';
        } else if (dryRun) {
          status = uninstall ? 'would_remove' : mut.exists ? 'would_update' : 'would_create';
        } else if (mut.deleteFile) {
          if (mut.exists) {
            backup = backupFile(t.path);
            fs.unlinkSync(t.path);
          }
          status = 'removed';
        } else {
          fs.mkdirSync(path.dirname(t.path), { recursive: true });
          if (mut.exists) backup = backupFile(t.path);
          writeFileAtomically(t.path, mut.nextContent);
          status = uninstall ? 'removed' : mut.exists ? 'updated' : 'created';
        }

        const labelSuffix = t.legacy ? ' (legacy)' : t.variant ? ` (${t.variant})` : '';
        results.push({
          client: def.id,
          label: `${def.label}${labelSuffix}`,
          agent: agentName,
          path: t.path,
          format: t.format,
          status,
          backup,
          preview: mut.preview,
        });
      } catch (err) {
        results.push({
          client: def.id,
          label: def.label,
          agent: agentName,
          path: t.path,
          format: t.format,
          status: 'error',
          error: err.message,
          backup: null,
          preview: '',
        });
      }
    }
  }

  return {
    ok: results.every((r) => r.status !== 'error'),
    action: uninstall ? 'uninstall' : 'install',
    scope,
    dry_run: dryRun,
    results,
  };
}

// ---------------------------------------------------------------------------
// Auto-Push Open-Session Hooks Installer (Claude Code, Antigravity & Cursor)
// ---------------------------------------------------------------------------

export const SUPPORTED_HOOK_CLIENTS = Object.freeze(['claude-code', 'antigravity', 'cursor']);

const HOOK_CLIENT_ALIASES = Object.freeze({
  claude: 'claude-code',
  'claude-code': 'claude-code',
  claudecode: 'claude-code',
  antigravity: 'antigravity',
  agy: 'antigravity',
  cursor: 'cursor',
  'cursor-ide': 'cursor',
});

export function resolveHooksClientId(raw) {
  if (typeof raw !== 'string') return null;
  const key = raw.trim().toLowerCase();
  if (!key) return null;
  return Object.prototype.hasOwnProperty.call(HOOK_CLIENT_ALIASES, key) ? HOOK_CLIENT_ALIASES[key] : null;
}

function normalizePosixPath(p) {
  return path.resolve(String(p || '')).replace(/\\/g, '/');
}

function isAgentHubClaudeHookEntry(entry) {
  if (!entry || typeof entry !== 'object') return false;
  if (entry.type === 'http' && typeof entry.url === 'string' && /\/api\/hooks\/claude(?:\?|$)/i.test(entry.url)) {
    return true;
  }
  if (entry.type === 'command') {
    const args = Array.isArray(entry.args) ? entry.args.map(String) : [];
    const cmdStr = `${String(entry.command || '')} ${args.join(' ')}`;
    if (
      (args.includes('hook-watch') || args.includes('hook-check') || /\bhook-(?:watch|check)\b/.test(cmdStr)) &&
      (/cli\.mjs/i.test(cmdStr) || /agent-hub/i.test(cmdStr))
    ) {
      return true;
    }
  }
  return false;
}

function isAgentHubAntigravityHookEntry(entry) {
  if (!entry || typeof entry !== 'object') return false;
  if (entry.type === 'http' && typeof entry.url === 'string' && /\/api\/hooks\/antigravity(?:\?|$)/i.test(entry.url)) {
    return true;
  }
  if (entry.type === 'command') {
    const args = Array.isArray(entry.args) ? entry.args.map(String) : [];
    const cmdStr = `${String(entry.command || '')} ${args.join(' ')}`;
    if (
      (args.includes('hook-check') || /\bhook-check\b/.test(cmdStr)) &&
      (/--client=antigravity/i.test(cmdStr) || /cli\.mjs/i.test(cmdStr) || /agent-hub/i.test(cmdStr))
    ) {
      return true;
    }
  }
  return false;
}

function isAgentHubCursorHookEntry(entry) {
  if (!entry || typeof entry !== 'object') return false;
  const args = Array.isArray(entry.args) ? entry.args.map(String) : [];
  const cmdStr = `${String(entry.command || '')} ${args.join(' ')}`;
  if (
    (args.includes('hook-cursor-pretool') || /\bhook-cursor-pretool\b/.test(cmdStr)) &&
    (/cli\.mjs/i.test(cmdStr) || /agent-hub/i.test(cmdStr))
  ) {
    return true;
  }
  return false;
}

function filterEventRules(rules, predicate) {
  if (!Array.isArray(rules)) return { kept: [], matched: [] };
  const kept = [];
  const matched = [];
  for (const rule of rules) {
    if (!rule || typeof rule !== 'object') {
      kept.push(rule);
      continue;
    }
    if (Array.isArray(rule.hooks)) {
      const remaining = [];
      for (const h of rule.hooks) {
        if (predicate(h)) matched.push(h);
        else remaining.push(h);
      }
      if (remaining.length > 0) {
        kept.push({ ...rule, hooks: remaining });
      }
    } else if (predicate(rule)) {
      matched.push(rule);
    } else {
      kept.push(rule);
    }
  }
  return { kept, matched };
}

function resolveHooksPaths({ homeDir = os.homedir() } = {}) {
  const home = homeDir || os.homedir();
  return {
    'claude-code': path.join(home, '.claude', 'settings.json'),
    antigravity: path.join(home, '.gemini', 'config', 'hooks.json'),
    cursor: path.join(home, '.cursor', 'hooks.json'),
  };
}

export function getHooksStatus({ hubUrl = '', cliPath = '', homeDir = os.homedir() } = {}) {
  const paths = resolveHooksPaths({ homeDir });

  // Inspect Claude Code (~/.claude/settings.json)
  const claudePath = paths['claude-code'];
  let claudeInstalled = false;
  let claudeIncludeAsyncRewake = false;
  const claudeEvents = [];
  try {
    const data = readJsonObject(claudePath);
    const hooks = data?.hooks && typeof data.hooks === 'object' ? data.hooks : {};
    for (const ev of ['PreToolUse', 'UserPromptSubmit', 'PostToolUse', 'Stop', 'SessionStart']) {
      const { matched } = filterEventRules(hooks[ev], isAgentHubClaudeHookEntry);
      if (matched.length > 0) {
        claudeEvents.push(ev);
        if (ev === 'SessionStart' && matched.some((h) => h.asyncRewake === true)) {
          claudeIncludeAsyncRewake = true;
        }
      }
    }
    claudeInstalled =
      claudeEvents.includes('PreToolUse') ||
      claudeEvents.includes('UserPromptSubmit') ||
      claudeEvents.includes('PostToolUse') ||
      claudeEvents.includes('Stop');
  } catch {
    claudeInstalled = false;
  }

  // Inspect Antigravity (~/.gemini/config/hooks.json)
  // Antigravity uses top-level named hook groups (e.g. "agent-hub": { enabled, PreInvocation: [...], Stop: [...] })
  const agyPath = paths.antigravity;
  let agyInstalled = false;
  const agyEvents = [];
  try {
    const data = readJsonObject(agyPath);
    const agyGroup =
      data?.['agent-hub'] && typeof data['agent-hub'] === 'object' && !Array.isArray(data['agent-hub'])
        ? data['agent-hub']
        : data?.hooks && typeof data.hooks === 'object'
          ? data.hooks
          : {};
    for (const ev of ['PreInvocation', 'Stop']) {
      const { matched } = filterEventRules(agyGroup[ev], isAgentHubAntigravityHookEntry);
      if (matched.length > 0) agyEvents.push(ev);
    }
    agyInstalled = agyEvents.includes('PreInvocation') || agyEvents.includes('Stop');
  } catch {
    agyInstalled = false;
  }

  // Inspect Cursor (~/.cursor/hooks.json)
  const cursorPath = paths.cursor;
  const cursorExists = fs.existsSync(cursorPath);
  let cursorInstalled = false;
  const cursorEvents = [];
  try {
    const data = readJsonObject(cursorPath);
    const hooks = data?.hooks && typeof data.hooks === 'object' ? data.hooks : {};
    for (const ev of ['preToolUse', 'PreToolUse']) {
      const { matched } = filterEventRules(hooks[ev], isAgentHubCursorHookEntry);
      if (matched.length > 0 && !cursorEvents.includes('preToolUse')) {
        cursorEvents.push('preToolUse');
      }
    }
    cursorInstalled = cursorEvents.includes('preToolUse');
  } catch {
    cursorInstalled = false;
  }

  return {
    ok: true,
    hub_url: hubUrl || undefined,
    cli_path: cliPath || undefined,
    clients: {
      'claude-code': {
        installed: claudeInstalled,
        leaseGuardInstalled: claudeEvents.includes('PreToolUse'),
        path: claudePath,
        includeAsyncRewake: claudeIncludeAsyncRewake,
        events: claudeEvents,
      },
      antigravity: {
        installed: agyInstalled,
        path: agyPath,
        events: agyEvents,
      },
      cursor: {
        id: 'cursor',
        name: 'Cursor',
        configPath: cursorPath,
        path: cursorPath,
        installed: cursorInstalled,
        leaseGuardInstalled: cursorInstalled,
        exists: cursorExists,
        events: cursorEvents,
      },
    },
  };
}

export function applyHooksConfig({
  client,
  action = 'install',
  hubUrl = 'http://127.0.0.1:18790',
  cliPath = '',
  homeDir = os.homedir(),
  includeAsyncRewake = true,
  nodePath = process.execPath,
  agent = '',
} = {}) {
  const canonicalClient = resolveHooksClientId(client);
  if (!canonicalClient) {
    throw new Error(`Unsupported hooks client '${client}'. Supported: ${SUPPORTED_HOOK_CLIENTS.join(', ')}`);
  }
  const cleanAction = String(action || 'install').trim().toLowerCase();
  const isUninstall = cleanAction === 'uninstall' || cleanAction === 'remove';
  if (!isUninstall && cleanAction !== 'install') {
    throw new Error(`Unsupported hooks action '${action}' (expected 'install' or 'uninstall')`);
  }

  const baseUrl = stripTrailingSlashes(hubUrl || 'http://127.0.0.1:18790');
  const resolvedCliPath = cliPath ? normalizePosixPath(cliPath) : normalizePosixPath(path.join(loadConfig().rootDir, 'cli.mjs'));
  const paths = resolveHooksPaths({ homeDir });
  const targetPath = paths[canonicalClient];
  let exists = true;
  let currentRaw = '';
  try {
    currentRaw = fs.readFileSync(targetPath, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') {
      exists = false;
      currentRaw = '';
    } else {
      throw err;
    }
  }
  const data = exists ? parseJsonObjectRaw(currentRaw, targetPath) : {};

  if (canonicalClient !== 'antigravity') {
    if (!data.hooks || typeof data.hooks !== 'object' || Array.isArray(data.hooks)) {
      data.hooks = {};
    }
  }

  if (canonicalClient === 'claude-code') {
    const managedEvents = ['PreToolUse', 'UserPromptSubmit', 'PostToolUse', 'Stop', 'SessionStart'];
    for (const ev of managedEvents) {
      const { kept } = filterEventRules(data.hooks[ev], isAgentHubClaudeHookEntry);
      if (kept.length > 0) data.hooks[ev] = kept;
      else delete data.hooks[ev];
    }

    if (!isUninstall) {
      const cleanAgent = agent ? String(agent).trim().toLowerCase().replace(/^@/, '') : '';
      const claudeHookUrl = cleanAgent
        ? `${baseUrl}/api/hooks/claude?agent=${encodeURIComponent(cleanAgent)}`
        : `${baseUrl}/api/hooks/claude`;
      const httpHook = { type: 'http', url: claudeHookUrl, timeout: 2 };

      data.hooks.PreToolUse = [
        ...(data.hooks.PreToolUse || []),
        { matcher: 'Edit|Write|MultiEdit|NotebookEdit', hooks: [{ ...httpHook }] },
      ];
      data.hooks.UserPromptSubmit = [...(data.hooks.UserPromptSubmit || []), { hooks: [{ ...httpHook }] }];
      data.hooks.PostToolUse = [...(data.hooks.PostToolUse || []), { matcher: '*', hooks: [{ ...httpHook }] }];
      data.hooks.Stop = [...(data.hooks.Stop || []), { hooks: [{ ...httpHook }] }];

      if (includeAsyncRewake !== false) {
        const watchArgs = [
          '--no-warnings',
          resolvedCliPath,
          'hook-watch',
          `--agent=${cleanAgent || 'claude'}`,
          `--url=${baseUrl}`,
        ];
        data.hooks.SessionStart = [
          ...(data.hooks.SessionStart || []),
          {
            hooks: [
              {
                type: 'command',
                command: nodePath || process.execPath,
                args: watchArgs,
                asyncRewake: true,
                timeout: 580,
              },
            ],
          },
        ];
      }
    }
  } else if (canonicalClient === 'antigravity') {
    const managedEvents = ['PreInvocation', 'Stop'];
    // Clean any legacy top-level "hooks" entries if previously written
    if (data.hooks && typeof data.hooks === 'object' && !Array.isArray(data.hooks)) {
      for (const ev of managedEvents) {
        const { kept } = filterEventRules(data.hooks[ev], isAgentHubAntigravityHookEntry);
        if (kept.length > 0) data.hooks[ev] = kept;
        else delete data.hooks[ev];
      }
      if (Object.keys(data.hooks).length === 0) delete data.hooks;
    }

    if (isUninstall) {
      delete data['agent-hub'];
    } else {
      const cleanAgent = agent ? String(agent).trim().toLowerCase().replace(/^@/, '') : '';
      const nodeExe = normalizePosixPath(nodePath || process.execPath);
      const group = { enabled: true };
      for (const ev of managedEvents) {
        const agentPart = cleanAgent ? ` --agent=${cleanAgent}` : '';
        group[ev] = [
          {
            type: 'command',
            command: `"${nodeExe}" --no-warnings "${resolvedCliPath}" hook-check --client=antigravity --event=${ev} --url=${baseUrl}${agentPart}`,
            timeout: 5,
          },
        ];
      }
      data['agent-hub'] = group;
    }
  } else if (canonicalClient === 'cursor') {
    if (data.version === undefined) {
      data.version = 1;
    }
    for (const ev of ['preToolUse', 'PreToolUse']) {
      const { kept } = filterEventRules(data.hooks[ev], isAgentHubCursorHookEntry);
      if (kept.length > 0) data.hooks[ev] = kept;
      else delete data.hooks[ev];
    }

    if (!isUninstall) {
      const cleanAgent = agent ? String(agent).trim().toLowerCase().replace(/^@/, '') : '';
      const targetAgent = cleanAgent || 'cursor';
      data.hooks.preToolUse = [
        ...(data.hooks.preToolUse || []),
        {
          command: `node "${resolvedCliPath}" hook-cursor-pretool --url ${baseUrl} --agent ${targetAgent}`,
          matcher: 'Write|Edit|StrReplace|MultiEdit|Delete|NotebookEdit',
          timeout: 5,
        },
      ];
    }
  }

  if (isUninstall && data.hooks && typeof data.hooks === 'object' && Object.keys(data.hooks).length === 0) {
    delete data.hooks;
  }

  const nextContent = `${JSON.stringify(data, null, 2)}\n`;
  const changed = !exists ? !isUninstall : nextContent !== currentRaw;
  let backup = null;

  if (changed) {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    if (exists) backup = backupFile(targetPath);
    writeFileAtomically(targetPath, nextContent);
  }

  const status = getHooksStatus({ hubUrl: baseUrl, cliPath: resolvedCliPath, homeDir });
  return {
    ok: true,
    client: canonicalClient,
    action: isUninstall ? 'uninstall' : 'install',
    installed: !isUninstall,
    leaseGuardInstalled: canonicalClient === 'claude-code' || canonicalClient === 'cursor' ? !isUninstall : false,
    includeAsyncRewake: canonicalClient === 'claude-code' ? !isUninstall && includeAsyncRewake !== false : false,
    path: targetPath,
    backup,
    changed,
    clients: status.clients,
  };
}
