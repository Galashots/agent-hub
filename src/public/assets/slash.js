// Pure composer slash-command registry, parser, and autocomplete matcher.
// Keeps common chef/kitchen actions one keystroke away without opening modals.

export const SLASH_COMMANDS = [
  { name: 'add', usage: '/add @agent', desc: 'Add an AI to this room' },
  { name: 'invite', usage: '/invite @agent', desc: 'Alias for /add — add an AI to this room' },
  { name: 'kick', usage: '/kick @agent', desc: 'Remove an AI from this room and stop its active run here' },
  { name: 'remove', usage: '/remove @agent', desc: 'Alias for /kick — remove an AI from this room' },
  { name: 'members', usage: '/members', desc: 'Show AIs in this room and open the room roster', zeroArg: true },
  { name: 'model', usage: '/model [@agent] <model-id>', desc: 'Switch the active runner’s model (or "default")' },
  { name: 'effort', usage: '/effort [@agent] <low|medium|high|xhigh|ultra|max>', desc: 'Change reasoning effort', devOnly: true },
  { name: 'speed', usage: '/speed [@agent] <standard|fast>', desc: 'Toggle standard vs fast speed', devOnly: true },
  { name: 'context', usage: '/context [@agent] <default|1m>', desc: 'Toggle default vs 1M context window', devOnly: true },
  { name: 'mode', usage: '/mode [@agent] <ask|auto-safe|auto-edits|auto|plan|read-only>', desc: 'Change approval mode', devOnly: true },
  { name: 'compare', usage: '/compare [--blind] @a @b [@c] <prompt>', desc: 'Run the same prompt on 2+ agents side by side' },
  { name: 'blind', usage: '/blind @a @b [@c] <prompt>', desc: 'Ask 2+ AIs independently — answers stay sealed until everyone submits' },
  { name: 'diff', usage: '/diff', desc: 'Open the Git Diff, inline review & PR drawer', zeroArg: true, devOnly: true },
  { name: 'terminal', usage: '/terminal', desc: 'Toggle the integrated Worktree Terminal drawer', zeroArg: true, devOnly: true },
  { name: 'compact', usage: '/compact [@agent]', desc: 'Compact active session context to save tokens', devOnly: true },
  { name: 'rewind', usage: '/rewind', desc: 'Rewind this room to a previous turn checkpoint', zeroArg: true, devOnly: true },
  { name: 'fork', usage: '/fork [room-name]', desc: 'Fork this room from the latest turn', devOnly: true },
  { name: 'automations', usage: '/automations', desc: 'Open Routines, Cron Inbox & Skills', zeroArg: true, devOnly: true },
  { name: 'skills', usage: '/skills', desc: 'Browse and manage reusable /skills', zeroArg: true, devOnly: true },
  { name: 'new', usage: '/new [@agent]', desc: 'Start a fresh native session for the runner' },
  { name: 'stop', usage: '/stop [@agent]', desc: 'Interrupt a running agent' },
  { name: 'inspect', usage: '/inspect [@agent]', desc: 'Open the Runner Inspector drawer', devOnly: true },
  { name: 'board', usage: '/board', desc: 'Open the Command Board view', zeroArg: true, devOnly: true },
  { name: 'secrets', usage: '/secrets', desc: 'Open the Shared Secrets Vault in Ledger', zeroArg: true, devOnly: true },
  { name: 'worktrees', usage: '/worktrees', desc: 'Open the Git Worktrees isolation & merge view', zeroArg: true, devOnly: true },
  { name: 'usage', usage: '/usage', desc: 'Open live Token Spend & Dollar Budget telemetry', zeroArg: true, devOnly: true },
  { name: 'claim', usage: '/claim <target>', desc: 'Open Claim Scope pre-filled with target', devOnly: true },
  { name: 'memory', usage: '/memory <note>', desc: 'Save a room memory note in this channel' },
  { name: 'keys', usage: '/keys', desc: 'Open the keyboard shortcuts & commands cheatsheet', zeroArg: true },
  { name: 'about', usage: '/about', desc: 'Open About Agent Hub & system diagnostics', zeroArg: true },
  { name: 'version', usage: '/version', desc: 'Show Agent Hub version & system diagnostics', zeroArg: true },
  { name: 'help', usage: '/help', desc: 'List available slash commands', zeroArg: true },
];

const VALUE_SUGGESTIONS = {
  effort: ['low', 'medium', 'high', 'xhigh', 'ultra', 'max', 'minimal', 'default'],
  speed: ['standard', 'fast'],
  context: ['default', '1m'],
  mode: ['ask', 'auto-safe', 'auto-edits', 'auto', 'plan', 'read-only'],
};

const VALID_EFFORTS = new Set(['', 'default', 'minimal', 'low', 'medium', 'high', 'xhigh', 'ultra', 'max']);
const VALID_SPEEDS = new Set(['standard', 'fast']);
const VALID_CONTEXTS = new Set(['default', '1m']);
const VALID_MODES = new Set(['ask', 'auto_safe', 'auto-safe', 'auto-edits', 'auto', 'plan', 'read-only', 'yolo']);

/**
 * Return autocomplete candidates when the composer input begins with `/`.
 * Supports completing both command names (`/ef`), known enum values (`/effort h`), and workspace `/skills`.
 */
export function matchSlashCommands(rawInput, { skills = [], simpleMode = false } = {}) {
  const text = String(rawInput || '');
  if (!text.startsWith('/') || text.includes('\n')) return [];
  const rest = text.slice(1);
  if (!/\s/.test(rest)) {
    const q = rest.toLowerCase();
    const builtIn = SLASH_COMMANDS
      .filter((c) => (!simpleMode || !c.devOnly) && c.name.startsWith(q))
      .map((c) => ({
        insert: c.zeroArg ? `/${c.name}` : `/${c.name} `,
        title: `/${c.name}`,
        hint: c.desc,
        usage: c.usage,
        zeroArg: Boolean(c.zeroArg),
      }));
    const builtInNames = new Set(SLASH_COMMANDS.map((c) => c.name));
    const skillHits = (Array.isArray(skills) ? skills : [])
      .filter((s) => {
        const slug = String(s?.id || s?.slug || s?.name || '').trim().toLowerCase();
        if (!slug || builtInNames.has(slug)) return false;
        return slug.startsWith(q) || String(s?.name || '').toLowerCase().includes(q);
      })
      .slice(0, 6)
      .map((s) => {
        const slug = String(s.id || s.slug || s.name).trim();
        return {
          insert: `/${slug} `,
          title: `/${slug}`,
          hint: s.description ? `Skill · ${s.description}` : 'Workspace skill',
          usage: `/${slug} [args]`,
          zeroArg: false,
          isSkill: true,
          skill: s,
        };
      });
    return [...builtIn, ...skillHits];
  }
  const parts = rest.split(/\s+/);
  const cmd = parts[0].toLowerCase();
  if (cmd === 'compare' && parts.length === 2 && parts[1].startsWith('-')) {
    const prefix = parts[1].toLowerCase();
    if ('--blind'.startsWith(prefix)) {
      return [
        {
          insert: '/compare --blind ',
          title: '/compare --blind',
          hint: 'Ask 2+ AIs independently — answers stay sealed until everyone submits',
          usage: '/compare --blind @a @b [@c] <prompt>',
        },
      ];
    }
    return [];
  }
  const options = VALUE_SUGGESTIONS[cmd];
  if (!options) return [];
  // Allow `/effort @claude-1 hi` or `/effort hi`
  const hasAgent = parts.length >= 2 && parts[1].startsWith('@');
  const valIdx = hasAgent ? 2 : 1;
  if (parts.length > valIdx + 1) return [];
  const prefix = (parts[valIdx] || '').toLowerCase();
  const lead = hasAgent ? `/${cmd} ${parts[1]} ` : `/${cmd} `;
  return options
    .filter((v) => v.startsWith(prefix))
    .map((v) => ({
      insert: `${lead}${v}`,
      title: `${lead}${v}`,
      hint: `Set ${cmd} to ${v}`,
      usage: `${lead}${v}`,
    }));
}

/**
 * Parse a composer input line into a structured slash-command intent, or null if normal chat text.
 * Never silently grants `yolo`: returns `{ requiresConfirmation: true }` so the UI opens confirmation.
 */
export function parseSlashCommand(rawInput, { defaultAgentId = null, managedIds = [] } = {}) {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed.startsWith('/')) return null;
  // Ignore URL paths or multi-line messages that happen to start with a path like `/api/...`
  if (trimmed.includes('\n') || /^\/[a-z0-9_-]+\//i.test(trimmed)) return null;

  const match = /^\/([a-z]+)(?:\s+(.*))?$/i.exec(trimmed);
  if (!match) return null;
  const command = match[1].toLowerCase();
  const known = SLASH_COMMANDS.some((c) => c.name === command);
  if (!known) return null;

  const rawArgs = (match[2] || '').trim();
  const tokens = rawArgs ? rawArgs.split(/\s+/) : [];

  if (
    command === 'members' ||
    command === 'board' ||
    command === 'secrets' ||
    command === 'worktrees' ||
    command === 'usage' ||
    command === 'diff' ||
    command === 'terminal' ||
    command === 'rewind' ||
    command === 'automations' ||
    command === 'skills' ||
    command === 'help' ||
    command === 'keys' ||
    command === 'about' ||
    command === 'version'
  ) {
    return { command, agentId: null, value: '', args: rawArgs };
  }
  if (command === 'add' || command === 'invite' || command === 'kick' || command === 'remove') {
    const rawTarget = tokens[0] || '';
    const targetId = rawTarget.replace(/^@/, '').toLowerCase().replace(/[^a-z0-9_-]/g, '');
    if (!targetId) {
      return { command, error: `Usage: /${command} @agent` };
    }
    return { command, agentId: targetId, value: targetId, args: rawArgs };
  }
  if (command === 'fork') {
    return { command, agentId: null, value: rawArgs, args: rawArgs };
  }
  if (command === 'claim' || command === 'memory') {
    if (!rawArgs) return { command, error: `Usage: /${command} <text>` };
    return { command, agentId: null, value: rawArgs, args: rawArgs };
  }
  if (command === 'compare' || command === 'blind') {
    let blind = command === 'blind';
    const agents = [];
    let i = 0;
    while (i < tokens.length) {
      const tok = tokens[i];
      if (tok.toLowerCase() === '--blind' || tok.toLowerCase() === '-b') {
        blind = true;
        i++;
        continue;
      }
      if (tok.startsWith('@')) {
        const h = tok.slice(1).toLowerCase().replace(/[^a-z0-9_-]/g, '');
        if (h && !agents.includes(h)) agents.push(h);
        i++;
        continue;
      }
      break;
    }
    const prompt = tokens.slice(i).join(' ').trim();
    if (agents.length < 2 || !prompt) {
      return {
        command,
        error:
          command === 'blind'
            ? 'Usage: /blind @agent1 @agent2 [@agent3] <prompt>'
            : 'Usage: /compare [--blind] @agent1 @agent2 [@agent3] <prompt>',
      };
    }
    if (agents.length > 6) {
      return { command, error: `${blind ? 'Blind compare' : 'Compare'} supports up to 6 agents at once.` };
    }
    return { command, compare: true, blind, agentId: null, agents, value: prompt, args: rawArgs };
  }

  // Remaining commands optionally accept `@agent` as first token.
  let agentId = defaultAgentId || managedIds[0] || null;
  let restTokens = tokens;
  if (tokens[0] && tokens[0].startsWith('@')) {
    agentId = tokens[0].slice(1).toLowerCase();
    restTokens = tokens.slice(1);
  }

  if (command === 'inspect' || command === 'compact') {
    return { command, agentId, value: restTokens.join(' '), args: restTokens.join(' ') };
  }
  if (command === 'new' || command === 'stop') {
    if (!agentId) return { command, error: 'No managed agent selected. Pass @handle or add an agent first.' };
    return { command, agentId, value: '', args: restTokens.join(' ') };
  }

  const valueRaw = restTokens.join(' ').trim();
  if (!agentId) return { command, error: 'No managed agent selected. Pass @handle or add an agent first.' };
  if (!valueRaw) return { command, error: `Usage: /${command} [@agent] <value>` };

  if (command === 'model') {
    const normalized = valueRaw.toLowerCase() === 'default' ? '' : valueRaw;
    return { command, agentId, value: normalized, patch: { model: normalized } };
  }
  if (command === 'effort') {
    const v = valueRaw.toLowerCase();
    if (!VALID_EFFORTS.has(v)) {
      return { command, error: `Unknown effort "${valueRaw}". Try: low, medium, high, xhigh, max, default.` };
    }
    const normalized = v === 'default' ? '' : v;
    return { command, agentId, value: normalized, patch: { effort: normalized } };
  }
  if (command === 'speed') {
    const v = valueRaw.toLowerCase();
    if (!VALID_SPEEDS.has(v)) {
      return { command, error: `Unknown speed "${valueRaw}". Use standard or fast.` };
    }
    return { command, agentId, value: v, patch: { speed: v } };
  }
  if (command === 'context') {
    const v = valueRaw.toLowerCase();
    if (!VALID_CONTEXTS.has(v)) {
      return { command, error: `Unknown context "${valueRaw}". Use default or 1m.` };
    }
    return { command, agentId, value: v, patch: { context: v } };
  }
  if (command === 'mode') {
    const v = valueRaw.toLowerCase();
    if (!VALID_MODES.has(v)) {
      return { command, error: `Unknown mode "${valueRaw}". Try: ask, auto-safe, auto-edits, auto, plan, read-only.` };
    }
    if (v === 'yolo') {
      return {
        command,
        agentId,
        value: 'yolo',
        requiresConfirmation: true,
        error: null,
      };
    }
    const normalized = v === 'auto-safe' ? 'auto_safe' : v;
    return { command, agentId, value: normalized, patch: { approvalMode: normalized } };
  }
  return null;
}
