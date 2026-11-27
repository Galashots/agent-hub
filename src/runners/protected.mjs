// Actions that must never be auto-approved: pushing code, publishing packages or releases, payments,
// submissions, and on-chain transactions. In modes where the CLI decides by itself (auto, yolo) they are
// denied outright with CLI deny rules; in asking modes they always surface as a protected approval card
// with no "always allow". See docs/APP-PLAN.md §4.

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
