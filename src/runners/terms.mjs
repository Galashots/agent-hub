// Accounts & terms: what each provider allows a local app like Agent Hub to do, and the checks that
// enforce it. Pages read 2026-12-01; see docs/APP-PLAN.md "Accounts & terms" for the per-provider table.
//
// Ground rules:
//   1. Agent Hub only launches each vendor's official, unmodified CLI, which signs in with the user's own
//      login through the vendor's own flow. It never reads, copies, proxies or reuses OAuth or session
//      tokens (no ~/.claude/.credentials.json, ~/.codex/auth.json, Gemini/Antigravity keyring entries).
//   2. API keys are bring-your-own: an env var name or an OS keychain entry. Never stored in the DB.
//   3. What a provider's terms forbid is blocked; what they discourage is shown as a warning.

import { blockedEndpoint, blockedKeyKind } from './presets.mjs';

export const TERMS_CHECKED = '2026-12-01';

export const PROVIDER_TERMS = {
  claude: {
    label: 'Claude Code CLI',
    signIn: 'The unmodified claude binary signs in itself: `claude auth login` (Claude plan) or your own Console API key.',
    allowed: [
      'Signing in to the unmodified Claude Code binary with your own Claude plan, including when another program starts it.',
      'Your own Anthropic API key (env var or keychain).',
    ],
    forbidden: [
      'An app offering its own Claude.ai login, or reading, storing or passing on Claude.ai OAuth or session tokens.',
      'Routing Free/Pro/Max/Ultra plan credentials through another product or gateway.',
    ],
    warnings: ['Plan limits assume ordinary, individual use: many Claude agents working at once draw on the same 5-hour and weekly limits.'],
    sources: ['https://code.claude.com/docs/en/legal-and-compliance', 'https://www.anthropic.com/legal/consumer-terms', 'https://www.anthropic.com/legal/commercial-terms'],
  },
  codex: {
    label: 'Codex CLI',
    signIn: 'The codex binary signs in itself: `codex login` (ChatGPT plan) or your own OpenAI API key.',
    allowed: ['`codex exec` with the CLI\'s own saved login.', 'Your own OpenAI API key (recommended by OpenAI for automation).'],
    forbidden: [
      'Reading or reusing Codex\'s auth.json tokens in another client.',
      'Sharing a login, or rotating or pooling accounts to get around limits.',
    ],
    warnings: ['On a ChatGPT login, Agent Hub runs Codex turns one at a time: OpenAI says not to use one auth.json across concurrent jobs.'],
    sources: ['https://learn.chatgpt.com/docs/auth', 'https://learn.chatgpt.com/docs/auth/ci-cd-auth', 'https://openai.com/policies/terms-of-use'],
  },
  antigravity: {
    label: 'Antigravity CLI (agy)',
    signIn: 'The unmodified agy binary signs in itself via Google Antigravity Supported Interfaces (ACP, headless CLI, or MCP) with your own Google account, Google Cloud project (Pay As You Go), or Gemini Enterprise license.',
    allowed: [
      'Running the unmodified Antigravity harness (`agy acp` or `agy -p`) through its Supported Interfaces (ACP, headless CLI, MCP) with your own individual account, Google Cloud project (Pay As You Go), or Gemini Enterprise license (Dec 1, 2026 Antigravity Terms).',
      'Gemini models through your own AI Studio API key (the "Gemini API" model preset, Mar 23, 2026 Gemini API terms).',
    ],
    forbidden: [
      'Extracting, copying, or reusing Antigravity or Google OAuth/session tokens outside the unmodified agy binary.',
      'Proxying raw Antigravity model endpoints, modifying or patching the agy runtime, or sharing/pooling accounts to bypass quota limits.',
    ],
    warnings: [
      'Use only the official, unmodified agy binary via its Supported Interfaces (ACP / headless CLI / MCP); never extract tokens, proxy raw endpoints, modify the runtime, or pool accounts.',
    ],
    sources: ['https://antigravity.google/terms', 'https://antigravity.google/docs/faq/'],
  },
  'openai-compat': {
    label: 'API model (BYO key)',
    signIn: 'Your own API key for that provider, from an env var or the OS keychain (local servers need no key).',
    allowed: ['Your own API key with the provider\'s documented standard pay-as-you-go OpenAI-compatible endpoint, or a local model server (Ollama / LM Studio / llama.cpp / vLLM).'],
    forbidden: ['Using a subscription or "coding plan" credential outside the clients its provider names.', 'A Claude subscription token used as an API key.'],
    warnings: ['No local file or shell tools (in-process Agent Hub MCP tools only when enabled). Use a CLI harness for file/shell work.'],
    sources: [],
  },
  omp: {
    label: 'Oh My Pi (omp) — ACP',
    signIn: 'Bring-your-own API key (env var or OS keychain) or a local OpenAI-compatible endpoint. Agent Hub isolates PI_CODING_AGENT_DIR so subscription OAuth logins are never reused.',
    allowed: ['Your own provider API key (env var or keychain) or a local model server (Ollama / LM Studio).'],
    forbidden: ['Using Claude/Codex/coding-plan subscription OAuth tokens inside omp from Agent Hub.'],
    warnings: ['Runs omp acp in an isolated agent directory with API keys only.'],
    sources: ['https://omp.sh/docs/providers', 'https://code.claude.com/docs/en/legal-and-compliance'],
  },
  acp: {
    label: 'ACP Agent (stdio)',
    signIn: 'Uses the configured ACP binary and any BYO API key you supply.',
    allowed: ['Any ACP v1 stdio agent using API keys or vendor-approved sign-in (Grok CLI, Mistral Vibe, Gemini CLI, OpenCode, Kiro, Goose, Copilot, Augment, Cline, Droid).'],
    forbidden: ['Passing subscription OAuth or coding-plan tokens as API keys.'],
    warnings: ['Custom ACP command runs locally under its configured approval mode.'],
    sources: ['https://agentclientprotocol.com/'],
  },
  qwen: {
    label: 'Qwen Code CLI',
    signIn: 'The unmodified `qwen` binary signs in itself or uses your own standard DashScope API key.',
    allowed: ['Official Qwen Code CLI (`qwen -p`) under your own login or standard Model Studio API key.'],
    forbidden: ['Passing a Coding Plan (`sk-sp-*`) key directly to non-supported API gateways.'],
    warnings: ['Headless per-turn mode uses `--approval-mode plan` or `auto-edit` (no interactive approval prompts).'],
    sources: ['https://www.alibabacloud.com/help/en/model-studio/related-agreements'],
  },
  kimi: {
    label: 'Kimi Code CLI',
    signIn: 'The unmodified `kimi` binary signs in itself or uses your own Moonshot API key.',
    allowed: ['Official Kimi Code CLI (`kimi -p`) under your own account or API key.'],
    forbidden: ['Routing Kimi Code membership credentials through third-party proxies.'],
    warnings: ['Headless per-turn mode cannot prompt for interactive approvals.'],
    sources: ['https://platform.kimi.ai/docs/agreement/modeluse'],
  },
  codebuddy: {
    label: 'CodeBuddy CLI',
    signIn: 'The unmodified `codebuddy` binary signs in itself using your Tencent CodeBuddy account.',
    allowed: ['Official CodeBuddy CLI (`codebuddy -p`) under your own login.'],
    forbidden: ['Extracting or reusing CLI login tokens outside CodeBuddy.'],
    warnings: ['Headless per-turn mode cannot prompt for interactive approvals.'],
    sources: [],
  },
  qoder: {
    label: 'Qoder CLI',
    signIn: 'The unmodified `qodercli` binary signs in itself using your Qoder account.',
    allowed: ['Official Qoder CLI (`qodercli -p`) under your own login.'],
    forbidden: ['Extracting or reusing CLI login tokens outside Qoder.'],
    warnings: ['Headless per-turn mode cannot prompt for interactive approvals.'],
    sources: [],
  },
};

/** Account types an owner can declare for agy (Agent Hub cannot see which login agy holds). */
export const AGY_ACCOUNTS = ['consumer', 'cloud-project', 'enterprise'];

/** Claude subscription OAuth tokens (from `claude setup-token` or the CLI's own store) start like this. */
export function looksLikeClaudeOAuth(value) {
  return /^sk-ant-oat\d*-/i.test(String(value || '').trim());
}

/**
 * Check one agent config against the rules above. `resolveKey()` returns the key the agent would use
 * (env var or keychain), only to recognise its kind; it is never logged or returned.
 * Returns { block: string | null, warnings: string[] }.
 */
export function checkTerms(config, { resolveKey = () => '' } = {}) {
  const warnings = [];
  const p = config.provider;
  const key = (() => {
    try {
      return resolveKey() || '';
    } catch {
      return '';
    }
  })();
  if (p === 'antigravity') {
    // Dec 1, 2026 Antigravity "Supported Interfaces" terms permit running the unmodified agy binary
    // via ACP, headless CLI, or MCP across consumer, Cloud project, and Enterprise plans.
    // Keep hard bans on raw model proxying (custom baseUrl), OAuth token extraction, and coding-plan keys.
    if (config.baseUrl) {
      return {
        block:
          'Routing Antigravity through a custom baseUrl or raw model proxy is prohibited under Antigravity terms (https://antigravity.google/terms). ' +
          'Run the unmodified agy binary directly via its Supported Interfaces (ACP / headless CLI / MCP), or use the "Gemini API" preset with your own AI Studio API key.',
        warnings,
      };
    }
    const kind = blockedKeyKind(key);
    if (kind) return { block: `That key is ${kind}.`, warnings };
    if (looksLikeClaudeOAuth(key)) {
      return { block: 'That key is a Claude subscription (OAuth) token and may not be passed to an Antigravity agent.', warnings };
    }
  }
  if (p === 'omp') {
    if (!config.apiKeyEnv && !config.apiKeyRef && !config.baseUrl) {
      return {
        block:
          'Oh My Pi (omp) in Agent Hub uses BYO API keys (or a local model baseUrl) only, never subscription OAuth logins. Set apiKeyEnv, apiKeyRef, or a local baseUrl.',
        warnings,
      };
    }
    const ep = config.baseUrl ? blockedEndpoint(config.baseUrl) : null;
    if (ep) return { block: `${ep.why} (${ep.source}) Use a standard API endpoint with a pay-as-you-go key.`, warnings };
    const kind = blockedKeyKind(key);
    if (kind) return { block: `That key is ${kind}. Use a standard pay-as-you-go API key.`, warnings };
    if (looksLikeClaudeOAuth(key)) {
      return { block: 'That key is a Claude subscription (OAuth) token. Anthropic allows it only inside Claude Code itself, never inside omp (https://code.claude.com/docs/en/legal-and-compliance). Use a Console API key.', warnings };
    }
  }
  if (p === 'acp' || ['qwen', 'kimi', 'codebuddy', 'qoder'].includes(p)) {
    const ep = config.baseUrl ? blockedEndpoint(config.baseUrl) : null;
    if (ep) return { block: `${ep.why} (${ep.source})`, warnings };
    const kind = blockedKeyKind(key);
    if (kind) return { block: `That key is ${kind}.`, warnings };
    if (looksLikeClaudeOAuth(key)) {
      return { block: `That key is a Claude subscription (OAuth) token and may not be passed as an API key to a ${p} agent.`, warnings };
    }
  }
  if (p === 'openai-compat') {
    const ep = blockedEndpoint(config.baseUrl);
    if (ep) return { block: `${ep.why} (${ep.source}) Use the provider's normal API endpoint with a pay-as-you-go key.`, warnings };
    const kind = blockedKeyKind(key);
    if (kind) return { block: `That key is ${kind}. Use a normal Model Studio API key (https://www.alibabacloud.com/help/en/model-studio/coding-plan).`, warnings };
  }
  if (p === 'openai-compat' && looksLikeClaudeOAuth(key)) {
    return { block: 'That key is a Claude subscription (OAuth) token. Anthropic allows it only inside Claude Code itself, never as an API key in another client (https://code.claude.com/docs/en/legal-and-compliance). Use a Console API key.', warnings };
  }
  if (p === 'claude' && config.baseUrl && looksLikeClaudeOAuth(key)) {
    return { block: 'A Claude subscription token cannot be sent to a custom base URL or gateway: Anthropic does not allow routing plan credentials through other products (https://code.claude.com/docs/en/legal-and-compliance). Remove the base URL, or use a Console API key.', warnings };
  }
  for (const w of PROVIDER_TERMS[p]?.warnings || []) warnings.push(w);
  return { block: null, warnings };
}

/** Files Agent Hub must never read: vendor login stores. A test greps the source for these. */
export const FORBIDDEN_CREDENTIAL_FILES = ['.credentials.json', 'auth.json', 'oauth_creds.json', 'google_accounts.json'];
