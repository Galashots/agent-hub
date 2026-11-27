// Actions that must never be auto-approved: pushing code, publishing packages or releases, payments,
// submissions, and on-chain transactions. In modes where the CLI decides by itself (auto, yolo) they are
// denied outright with CLI deny rules; in asking modes they always surface as a protected approval card
// with no "always allow". See docs/APP-PLAN.md §4.

// Claude Code deny rules (prefix form `Bash(<prefix>:*)`), applied in auto and yolo modes.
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

const PROTECTED_COMMAND_RES = [
  /(^|[\s;&|(])git\s+(-\S+\s+)*push\b/,
  /\bgh\s+(pr\s+(create|merge)|release\s+create|repo\s+create|gist\s+create)\b/,
  /\b(npm|pnpm|bun)\s+publish\b/,
  /\byarn\s+npm\s+publish\b/,
  /\bcargo\s+publish\b/,
  /\btwine\s+upload\b/,
  /\bcast\s+(send|publish|mktx)\b/,
  /\bforge\s+create\b/,
  /\bforge\s+script\b[^\n]*--broadcast\b/,
  /--rpc-url[=\s]+\S*mainnet/i,
];

// MCP / custom tool names that act on the outside world.
const PROTECTED_TOOL_RE = /(submit|publish|send_?(message|mail|email|transaction|tx)|transfer|purchase|checkout|payment|pay_|create_pull_request|merge_pull_request|create_release)/i;

export function claudeProtectedDenyRules() {
  return [...PROTECTED_BASH_PREFIXES.map((p) => `Bash(${p}:*)`), 'Bash(forge script * --broadcast*)'];
}

/** Returns a short reason when a tool call is a protected action, else ''. */
export function protectedReason(toolName, input = {}) {
  const name = String(toolName || '');
  if (name === 'Bash' || name === 'PowerShell' || name === 'shell') {
    const cmd = String(input?.command || '');
    if (PROTECTED_COMMAND_RES.some((re) => re.test(cmd))) return 'pushes, publishes, pays, submits or sends a transaction';
    return '';
  }
  if (PROTECTED_TOOL_RE.test(name)) return 'acts outside this machine (submit / send / publish / pay)';
  return '';
}
