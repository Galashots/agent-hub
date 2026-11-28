// Actions that must never be auto-approved: pushing code, publishing packages or releases, payments,
// submissions, and on-chain transactions. In modes where the CLI decides by itself (auto, yolo) they are
// denied outright with CLI deny rules; in asking modes they always surface as a protected approval card
// with no "always allow". See docs/APP-PLAN.md §4 & §11 #9.
import { findReadOnlyMatch, isInsideDir } from './workspace.mjs';

// Commands treated as protected (also turned into Claude Code deny rules for auto/yolo).
export const PROTECTED_BASH_PREFIXES = [
  'git push',
  'gh pr create',
  'gh pr merge',
  'gh release create',
  'gh repo create',
  'gh gist create',
  'npm publish',
  'pnpm publish',
  'yarn npm publish',
  'bun publish',
  'cargo publish',
  'twine upload',
  'cast send',
  'cast publish',
  'cast mktx',
  'forge create',
];

// git global options that take a separate value: `git -C <dir> push`, `git -c k=v push`, …
const GIT_OPTS = String.raw`(?:\s+(?:-C|-c|--git-dir|--work-tree|--namespace|--exec-path)\s+\S+|\s+--?[A-Za-z][\w-]*(?:=\S+)?)*`;

const PROTECTED_COMMAND_RES = [
  new RegExp(String.raw`(^|[\s;&|(\`'"])git(?:\.exe)?${GIT_OPTS}\s+push\b`),
  /\bgh(?:\.exe)?\s+(pr\s+(create|merge)|release\s+create|repo\s+create|gist\s+create)\b/,
  /\b(npm|pnpm|bun)(?:\.cmd|\.exe)?\s+publish\b/,
  /\byarn\s+npm\s+publish\b/,
  /\bcargo(?:\.exe)?\s+publish\b/,
  /\btwine\s+upload\b/,
  // Transactions are protected whatever the RPC; read-only calls (`cast call`, `forge test --fork-url …`) are not.
  /\bcast(?:\.exe)?\s+(send|publish|mktx)\b/,
  /\bforge(?:\.exe)?\s+create\b/,
  /\bforge(?:\.exe)?\s+script\b[^\n]*--broadcast\b/,
];

// Shell-like tools across adapters (Claude Bash/PowerShell, Codex app-server exec_command, …).
const SHELL_TOOLS = new Set(['Bash', 'PowerShell', 'shell', 'local_shell', 'exec_command', 'shell_command', 'run_command']);

// File-editing tools across adapters (Claude Edit/Write/MultiEdit, Codex file_change, ACP file_change, …).
const FILE_WRITE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'file_change', 'apply_patch', 'Replace', 'CreateFile', 'DeleteFile']);

// Shell constructs that mutate files/working trees (read-only commands like git status/log/rg stay allowed).
const MUTATING_SHELL_RE = /(?:^|[\s;&|(`'"])(?:rm|del|erase|rmdir|rd|mv|move|cp|copy|touch|truncate|chmod|chown|tee|dd|patch|mkdir|Remove-Item|Set-Content|Add-Content|Clear-Content|Out-File|New-Item|Move-Item|Copy-Item|Rename-Item)\b|(?:^|[\s;&|])(?:sed|perl)\s+[^\n]*-i\b|\bgit(?:\.exe)?\s+(?:checkout|reset|clean|apply|am|cherry-pick|revert|commit|add|rm|mv|merge|rebase|stash)\b|(?<![12&])>>?(?![&])|(?:\bnode|\bpython3?|\bpowershell|\bpwsh)\b[^\n]*(?:writeFile|unlink|rmSync|rmdirSync|open\([^)]*['"][wa])/i;

// MCP / custom tool names that act on the outside world.
const PROTECTED_TOOL_RE = /(submit|publish|send_?(message|mail|email|transaction|tx)|transfer|purchase|checkout|payment|pay_|create_pull_request|merge_pull_request|create_release)/i;

/** Claude Code deny rules for auto/yolo: each protected command as a prefix, inside compound commands, and behind `git -C`. */
export function claudeProtectedDenyRules() {
  const rules = [];
  for (const p of PROTECTED_BASH_PREFIXES) rules.push(`Bash(${p}:*)`, `Bash(* ${p}*)`);
  rules.push('Bash(git -C * push*)', 'Bash(git -c * push*)', 'Bash(forge script * --broadcast*)');
  return rules;
}

function commandText(input) {
  const c = input?.command ?? input?.cmd ?? '';
  return Array.isArray(c) ? c.join(' ') : String(c);
}

/** Returns a short reason when a tool call is a protected action, else ''. */
export function protectedReason(toolName, input = {}) {
  const name = String(toolName || '');
  if (SHELL_TOOLS.has(name)) {
    const cmd = commandText(input);
    if (PROTECTED_COMMAND_RES.some((re) => re.test(cmd))) return 'pushes, publishes, pays, submits or sends a transaction';
    return '';
  }
  if (PROTECTED_TOOL_RE.test(name)) return 'acts outside this machine (submit / send / publish / pay)';
  return '';
}

function collectInputPaths(input = {}) {
  const out = [];
  for (const k of ['file_path', 'path', 'target_file', 'notebook_path', 'grantRoot', 'destination', 'dest']) {
    if (typeof input[k] === 'string' && input[k].trim()) out.push(input[k].trim());
  }
  if (Array.isArray(input.paths)) {
    for (const p of input.paths) if (typeof p === 'string' && p.trim()) out.push(p.trim());
  }
  if (Array.isArray(input.edits)) {
    for (const e of input.edits) if (typeof e?.file_path === 'string' && e.file_path.trim()) out.push(e.file_path.trim());
  }
  return out;
}

function extractCommandPathTokens(cmd) {
  const tokens = [];
  const re = /"([^"]+)"|'([^']+)'|([^\s;|&`()]+)/g;
  let m;
  while ((m = re.exec(String(cmd || ''))) !== null) {
    const raw = (m[1] ?? m[2] ?? m[3] ?? '').replace(/^[><]+/, '');
    if (!raw || raw.startsWith('-')) continue;
    // Only inspect path-like tokens (slashes, backslashes, drive prefixes, or relative dot paths)
    if (/[\\/]/.test(raw) || /^[A-Za-z]:/.test(raw) || raw === '.' || raw === '..') {
      tokens.push(raw);
    }
  }
  return tokens;
}

/**
 * Enforced read-only pinned folders check (APP-PLAN §11 #9).
 * Returns a non-empty reason string when a file mutation or mutating shell command targets a pinned folder.
 */
export function readOnlyDirReason(toolName, input = {}, readOnlyDirs = [], cwd = '') {
  const dirs = (readOnlyDirs || []).map((d) => String(d || '').trim()).filter(Boolean);
  if (!dirs.length) return '';
  const name = String(toolName || '');
  const baseCwd = String(input?.cwd || cwd || '');

  if (FILE_WRITE_TOOLS.has(name)) {
    const matched = findReadOnlyMatch(collectInputPaths(input), dirs, baseCwd);
    if (matched) return `pinned read-only folder (${matched})`;
    return '';
  }

  if (SHELL_TOOLS.has(name)) {
    const cmd = commandText(input);
    if (!MUTATING_SHELL_RE.test(cmd)) return '';
    // 1. Shell command running inside a pinned read-only directory
    if (baseCwd) {
      for (const d of dirs) {
        if (isInsideDir(baseCwd, d)) return `mutating command inside pinned read-only folder (${d})`;
      }
    }
    // 2. Shell command targeting a path inside a pinned read-only directory
    const matched = findReadOnlyMatch(extractCommandPathTokens(cmd), dirs, baseCwd);
    if (matched) return `mutating command targets pinned read-only folder (${matched})`;
  }
  return '';
}
