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
export const SHELL_TOOLS = new Set(['Bash', 'PowerShell', 'shell', 'local_shell', 'exec_command', 'shell_command', 'run_command']);

// File-editing tools across adapters (Claude Edit/Write/MultiEdit, Codex file_change, ACP file_change, …).
export const FILE_WRITE_TOOLS = new Set([
  'Edit',
  'Write',
  'MultiEdit',
  'NotebookEdit',
  'file_change',
  'apply_patch',
  'Replace',
  'CreateFile',
  'DeleteFile',
  'edit_file',
  'write_file',
]);

// Routine read-only workspace inspection tools across adapters.
export const READ_ONLY_TOOLS = new Set([
  'Read',
  'Glob',
  'Grep',
  'LS',
  'ListDir',
  'FindFiles',
  'View',
  'WebSearch',
  'WebFetch',
  'read_file',
  'list_dir',
  'grep_search',
  'find_by_name',
]);

// Shell constructs that mutate files/working trees (read-only commands like git status/log/rg stay allowed).
export const MUTATING_SHELL_RE = /(?:^|[\s;&|(`'"])(?:rm|del|erase|rmdir|rd|mv|move|cp|copy|touch|truncate|chmod|chown|tee|dd|patch|mkdir|Remove-Item|Set-Content|Add-Content|Clear-Content|Out-File|New-Item|Move-Item|Copy-Item|Rename-Item)\b|(?:^|[\s;&|])(?:sed|perl)\s+[^\n]*-i\b|\bgit(?:\.exe)?\s+(?:checkout|reset|clean|apply|am|cherry-pick|revert|commit|add|rm|mv|merge|rebase|stash|push|pull)\b|(?<![12&])>>?(?![&])|(?:\bnode|\bpython3?|\bpowershell|\bpwsh)\b[^\n]*(?:writeFile|unlink|rmSync|rmdirSync|open\([^)]*['"][wa])/i;

// Destructive or high-blast-radius shell patterns that must always require human approval in auto_safe mode.
const DESTRUCTIVE_SHELL_RE = /\b(?:rm\s+-[a-z]*[rf]|del\s+\/[a-z]*[sqf]|rmdir\s+\/s|remove-item\b[^\n]*-recurse|git(?:\.exe)?\s+(?:reset\s+--hard|clean\s+-[a-z]*f|branch\s+-D|push\b)|mkfs\b|format\s+[a-z]:|dd\s+if=|shutdown\b|reboot\b|chmod\s+-R|chown\s+-R|invoke-expression\b|\biex\b)|\b(?:curl|wget)\b[^\n]*\|\s*(?:sh|bash|zsh|pwsh|powershell)\b/i;

// Strictly read-only shell command prefixes safe for auto_safe inspection (only when unchained and non-mutating).
const SAFE_READ_ONLY_SHELL_RE = /^\s*(?:git(?:\.exe)?\s+(?:status|diff|log|show|branch(?:\s+(?:--list|-a|-v|-vv|--show-current))?|rev-parse|ls-files)\b|(?:ls|dir|pwd|cat|head|tail|wc|rg|grep|which|where|type|Get-Content|Select-String|Get-ChildItem)\b)/i;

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

export function collectInputPaths(input = {}) {
  const out = [];
  for (const k of ['file_path', 'path', 'target_file', 'notebook_path', 'grantRoot', 'destination', 'dest']) {
    if (typeof input[k] === 'string' && input[k].trim()) out.push(input[k].trim());
  }
  if (Array.isArray(input.paths)) {
    for (const p of input.paths) if (typeof p === 'string' && p.trim()) out.push(p.trim());
  }
  if (Array.isArray(input.edits)) {
    for (const e of input.edits) {
      const ep = e?.file_path || e?.path;
      if (typeof ep === 'string' && ep.trim()) out.push(ep.trim());
    }
  }
  return [...new Set(out)];
}

function isWindowsDriveOrUnc(p) {
  return /^[A-Za-z]:[\\/]/.test(p) || /^\\\\/.test(p);
}

function isUnsafeDynamicPathToken(p) {
  return /^~(?:[\\/]|$)/.test(p) || /\$[A-Za-z_{(]/.test(p) || /%[^%\s]+%/.test(p);
}

function isPathTokenInsideRoots(token, readableRoots, baseCwd) {
  const t = String(token || '').trim();
  if (!t) return true;
  if (isUnsafeDynamicPathToken(t)) return false;
  if (process.platform !== 'win32' && isWindowsDriveOrUnc(t)) {
    const normT = t.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    return readableRoots.some((r) => {
      if (!isWindowsDriveOrUnc(r)) return false;
      const normR = String(r).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
      return normT === normR || normT.startsWith(`${normR}/`);
    });
  }
  return readableRoots.some((r) => isInsideDir(t, r, baseCwd));
}

function extractCommandPathTokens(cmd) {
  const tokens = [];
  const re = /"([^"]+)"|'([^']+)'|([^\s;|&`()]+)/g;
  let m;
  while ((m = re.exec(String(cmd || ''))) !== null) {
    let raw = (m[1] ?? m[2] ?? m[3] ?? '').replace(/^[><]+/, '');
    if (!raw) continue;
    if (raw.startsWith('-')) {
      const sepIdx = raw.search(/[:=]/);
      if (sepIdx === -1) continue;
      raw = raw.slice(sepIdx + 1).replace(/^["']|["']$/g, '');
      if (!raw) continue;
    }
    // Inspect path-like tokens (slashes, backslashes, drive prefixes, relative dot/tilde paths, or env-expanded paths)
    if (
      /[\\/]/.test(raw) ||
      /^[A-Za-z]:/.test(raw) ||
      raw === '.' ||
      raw === '..' ||
      raw === '~' ||
      isUnsafeDynamicPathToken(raw)
    ) {
      tokens.push(raw);
    }
  }
  return tokens;
}

const WINDOWS_PS_EXE_RE =
  /^(?:"[^"'`;&|()]*(?:^|[\\/])(?:pwsh|powershell)(?:\.exe)?"|'[^"'`;&|()]*(?:^|[\\/])(?:pwsh|powershell)(?:\.exe)?'|[A-Za-z]:\\[^"'`;&|()]*?[\\/](?:pwsh|powershell)(?:\.exe)?|(?:[^\s"'`;&|()]*[\\/])?(?:pwsh|powershell)(?:\.exe)?)(?=\s|$)/i;
const WINDOWS_CMD_EXE_RE =
  /^(?:"[^"'`;&|()]*(?:^|[\\/])cmd(?:\.exe)?"|'[^"'`;&|()]*(?:^|[\\/])cmd(?:\.exe)?'|[A-Za-z]:\\[^"'`;&|()]*?[\\/]cmd(?:\.exe)?|(?:[^\s"'`;&|()]*[\\/])?cmd(?:\.exe)?)(?=\s|$)/i;
const PS_SIMPLE_FLAG_RE = /^-(?:nologo|nol|noprofile|nop|noninteractive|noni|noexit|noe|sta|mta)(?=\s|$)/i;
const PS_VALUE_FLAG_RE = /^-(?:executionpolicy|ep|windowstyle|w|inputformat|outputformat)\s+[A-Za-z0-9_-]+(?=\s|$)/i;
const CMD_SIMPLE_FLAG_RE = /^\/(?:d|s|q|a|u|e:(?:on|off)|f:(?:on|off)|v:(?:on|off))(?=\s|$)/i;

function unwrapSingleQuotedOuter(rest) {
  const s = String(rest || '').trim();
  if (!s) return null;
  const q = s[0];
  if (q === '"') {
    let i = 1;
    while (i < s.length) {
      if (s[i] === '\\' && i + 1 < s.length && s[i + 1] === '"') {
        i += 2;
        continue;
      }
      if (s[i] === '"') {
        if (i !== s.length - 1) return null; // trailing tokens/chaining outside quotes
        return s.slice(1, -1).replace(/\\"/g, '"').trim();
      }
      i += 1;
    }
    return null;
  }
  if (q === "'") {
    let i = 1;
    while (i < s.length) {
      if (s[i] === "'" && s[i + 1] === "'") {
        i += 2;
        continue;
      }
      if (s[i] === "'") {
        if (i !== s.length - 1) return null; // trailing tokens/chaining outside quotes
        return s.slice(1, -1).replace(/''/g, "'").trim();
      }
      i += 1;
    }
    return null;
  }
  if (SHELL_CHAIN_RE.test(s)) return null;
  return s;
}

/**
 * Unwrap a single outer Windows shell wrapper (`pwsh.exe -Command "..."`, `powershell.exe -Command '...'`,
 * `cmd.exe /c "..."`) into its inner command string ONLY when there is no chaining outside the wrapper.
 * Returns the original trimmed command unchanged when not a clean single-layer wrapper.
 */
export function unwrapWindowsShellCommand(cmd) {
  const trimmed = String(cmd || '').trim();
  if (!trimmed) return '';

  const psMatch = WINDOWS_PS_EXE_RE.exec(trimmed);
  if (psMatch) {
    let rest = trimmed.slice(psMatch[0].length).trimStart();
    for (let i = 0; i < 12; i++) {
      const mVal = PS_VALUE_FLAG_RE.exec(rest);
      if (mVal) {
        rest = rest.slice(mVal[0].length).trimStart();
        continue;
      }
      const mSimple = PS_SIMPLE_FLAG_RE.exec(rest);
      if (mSimple) {
        rest = rest.slice(mSimple[0].length).trimStart();
        continue;
      }
      break;
    }
    const cmdFlag = /^-(?:command|c)(?=\s)/i.exec(rest);
    if (!cmdFlag) return trimmed;
    const innerRaw = rest.slice(cmdFlag[0].length).trim();
    const inner = unwrapSingleQuotedOuter(innerRaw);
    return inner || trimmed;
  }

  const cmdMatch = WINDOWS_CMD_EXE_RE.exec(trimmed);
  if (cmdMatch) {
    let rest = trimmed.slice(cmdMatch[0].length).trimStart();
    for (let i = 0; i < 8; i++) {
      const mFlag = CMD_SIMPLE_FLAG_RE.exec(rest);
      if (!mFlag) break;
      rest = rest.slice(mFlag[0].length).trimStart();
    }
    const cFlag = /^\/c(?=\s)/i.exec(rest);
    if (!cFlag) return trimmed;
    const innerRaw = rest.slice(cFlag[0].length).trim();
    const inner = unwrapSingleQuotedOuter(innerRaw);
    return inner || trimmed;
  }

  return trimmed;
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

const RULE_AGENT_RE = /^(\*|[a-z][a-z0-9_-]{0,31})$/;
const RULE_TOOL_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const RULE_FORBIDDEN_TOOLS = new Set(['ExitPlanMode', 'AskUserQuestion']);
const SHELL_CHAIN_RE = /(?:&&|\|\||[;|`]|\$\()/;

/**
 * Validate and normalize an owner-saved per-tool hub approval rule (APP-PLAN §4).
 * Refuses overly broad wildcards, interactive-only tools, and protected actions.
 */
export function normalizeApprovalRule(input = {}) {
  const agent_id = String(input.agent_id ?? '*').trim().toLowerCase().replace(/^@/, '') || '*';
  if (!RULE_AGENT_RE.test(agent_id)) {
    throw new Error("rule agent_id must be '*' or a valid agent handle");
  }
  const tool_name = String(input.tool_name || '').trim();
  if (!RULE_TOOL_RE.test(tool_name)) {
    throw new Error('rule tool_name must be 1-64 characters (letters, digits, _, ., -)');
  }
  if (RULE_FORBIDDEN_TOOLS.has(tool_name)) {
    throw new Error(`tool '${tool_name}' always requires interactive review and cannot have an auto-allow rule`);
  }
  const pattern = String(input.pattern || '').trim();
  if (!pattern || pattern.length > 200) {
    throw new Error('rule pattern must be 1-200 characters');
  }
  const literalChars = pattern.replace(/[\s*]/g, '');
  if (literalChars.length < 2) {
    throw new Error('rule pattern is too broad; include at least 2 literal characters');
  }
  const sampleCmd = pattern.replace(/\*/g, ' ');
  if (protectedReason(tool_name, { command: sampleCmd })) {
    throw new Error('cannot save an auto-approval rule for a protected action');
  }
  const cwd_prefix = String(input.cwd_prefix || '').trim().slice(0, 500);
  return { agent_id, tool_name, pattern, cwd_prefix };
}

function globToRegex(pattern) {
  const escaped = String(pattern || '').replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`, 'i');
}

/**
 * Check whether an approval request matches a persisted hub approval rule.
 * Defense-in-depth: never matches shell chaining (`&&`, `||`, `;`, `|`, backticks, `$()`)
 * unless the saved pattern itself explicitly includes that operator.
 */
export function matchesApprovalRule(rule, { agentId = '', toolName = '', summary = '', input = {}, cwd = '' } = {}) {
  if (!rule || !rule.tool_name || !rule.pattern) return false;
  if (rule.agent_id !== '*' && rule.agent_id !== String(agentId || '').toLowerCase()) return false;
  if (rule.tool_name !== String(toolName || '')) return false;

  const effectiveCwd = String(input?.cwd || cwd || '');
  if (rule.cwd_prefix) {
    if (!effectiveCwd || !isInsideDir(effectiveCwd, rule.cwd_prefix)) return false;
  }

  const target = SHELL_TOOLS.has(rule.tool_name)
    ? (commandText(input) || String(summary || '')).trim()
    : String(summary || input?.file_path || input?.path || '').trim();
  if (!target) return false;

  if (SHELL_TOOLS.has(rule.tool_name) && SHELL_CHAIN_RE.test(target) && !SHELL_CHAIN_RE.test(rule.pattern)) {
    return false;
  }

  return globToRegex(rule.pattern).test(target);
}

/**
 * Returns a non-empty reason string when a tool call must be blocked in `plan` (read-only) mode.
 */
export function planModeBlockReason(toolName, input = {}) {
  const name = String(toolName || '');
  if (FILE_WRITE_TOOLS.has(name)) {
    return `plan mode is read-only; file mutation tool '${name}' is blocked`;
  }
  const guard = protectedReason(name, input);
  if (guard) return `plan mode is read-only; protected action (${guard}) is blocked`;
  if (SHELL_TOOLS.has(name)) {
    const cmd = commandText(input);
    if (MUTATING_SHELL_RE.test(cmd) || DESTRUCTIVE_SHELL_RE.test(cmd)) {
      return 'plan mode is read-only; mutating or destructive shell command is blocked';
    }
  }
  return '';
}

/**
 * Smart `auto_safe` permission evaluator:
 * - Auto-approves routine reads and file edits strictly inside `allowedRoots` (leased paths / worktree).
 * - Always requires human approval for `readOnlyDirs`, `protectedReason`, destructive/mutating shell commands,
 *   writes outside `allowedRoots`, `ExitPlanMode`, and `AskUserQuestion`.
 */
export function evaluateAutoSafe(toolName, input = {}, { allowedRoots = [], readOnlyDirs = [], cwd = '' } = {}) {
  const name = String(toolName || '');
  if (name === 'ExitPlanMode' || name === 'AskUserQuestion') {
    return { allow: false, reason: 'interactive prompt requires human decision' };
  }
  const guard = protectedReason(name, input);
  if (guard) return { allow: false, reason: `protected action (${guard})` };
  const ro = readOnlyDirReason(name, input, readOnlyDirs, cwd);
  if (ro) return { allow: false, reason: ro };

  const baseCwd = String(input?.cwd || cwd || '');
  const roots = (allowedRoots || []).map((r) => String(r || '').trim()).filter(Boolean);
  const roList = (readOnlyDirs || []).map((r) => String(r || '').trim()).filter(Boolean);

  if (READ_ONLY_TOOLS.has(name)) {
    const targets = collectInputPaths(input);
    if (!targets.length) return { allow: true, reason: 'read-only inspection tool' };
    const readableRoots = [...roots, ...roList];
    if (!readableRoots.length) return { allow: false, reason: 'no allowed workspace root' };
    const allInside = targets.every((p) => readableRoots.some((r) => isInsideDir(p, r, baseCwd)));
    return allInside
      ? { allow: true, reason: 'read inside workspace/worktree' }
      : { allow: false, reason: 'read targets path outside workspace/worktree' };
  }

  if (FILE_WRITE_TOOLS.has(name)) {
    const targets = collectInputPaths(input);
    if (!targets.length) return { allow: false, reason: 'write tool has no inspectable target path' };
    if (!roots.length) return { allow: false, reason: 'no leased or worktree directory configured' };
    const allInside = targets.every((p) => roots.some((r) => isInsideDir(p, r, baseCwd)));
    if (!allInside) return { allow: false, reason: 'write path is outside leased/worktree directory' };
    return { allow: true, reason: 'file edit inside leased/worktree directory' };
  }

  if (SHELL_TOOLS.has(name)) {
    const cmd = commandText(input).trim();
    if (!cmd) return { allow: false, reason: 'empty shell command' };
    const unwrapped = unwrapWindowsShellCommand(cmd);
    const candidates = unwrapped && unwrapped !== cmd ? [cmd, unwrapped] : [cmd];
    for (const candidate of candidates) {
      const candInput = candidate === cmd ? input : { ...input, command: candidate, cmd: candidate };
      const candGuard = protectedReason(name, candInput);
      if (candGuard) return { allow: false, reason: `protected action (${candGuard})` };
      const candRo = readOnlyDirReason(name, candInput, readOnlyDirs, cwd);
      if (candRo) return { allow: false, reason: candRo };
      if (DESTRUCTIVE_SHELL_RE.test(candidate) || MUTATING_SHELL_RE.test(candidate) || SHELL_CHAIN_RE.test(candidate)) {
        return { allow: false, reason: 'mutating, destructive, or chained shell command requires approval' };
      }
    }
    const targetCmd = unwrapped || cmd;
    if (!SAFE_READ_ONLY_SHELL_RE.test(targetCmd)) {
      return { allow: false, reason: 'shell command requires approval in auto_safe mode' };
    }
    const tokens = extractCommandPathTokens(targetCmd);
    if (tokens.length) {
      const readableRoots = [...roots, ...roList];
      if (!readableRoots.length) {
        return { allow: false, reason: 'no allowed workspace root' };
      }
      const allInside = tokens.every((t) => isPathTokenInsideRoots(t, readableRoots, baseCwd));
      if (!allInside) return { allow: false, reason: 'shell command references path outside workspace/worktree' };
    }
    return { allow: true, reason: 'read-only shell inspection' };
  }

  return { allow: false, reason: `tool '${name}' requires human approval` };
}
