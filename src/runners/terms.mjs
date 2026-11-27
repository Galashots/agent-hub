// Accounts & terms: what each provider allows a local app like Agent Hub to do, and the checks that
// enforce it. Pages read 2026-11-27; see docs/APP-PLAN.md "Accounts & terms" for the per-provider table.
//
// Ground rules (Kurt, hub #623):
//   1. Agent Hub only launches each vendor's official, unmodified CLI, which signs in with the user's own
//      login through the vendor's own flow. It never reads, copies, proxies or reuses OAuth or session
//      tokens (no ~/.claude/.credentials.json, ~/.codex/auth.json, Gemini/Antigravity keyring entries).
//   2. API keys are bring-your-own: an env var name or an OS keychain entry. Never stored in the DB.
//   3. What a provider's terms forbid is blocked; what they discourage is shown as a warning.

import { blockedEndpoint, blockedKeyKind } from './presets.mjs';

export const TERMS_CHECKED = '2026-11-27';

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
    signIn: 'The agy binary signs in itself. Allowed here only with a Google Cloud project (Pay As You Go) or a Gemini Enterprise license.',
    allowed: ['agy signed in with your own Google Cloud project (Pay As You Go) or a Gemini Enterprise license.', 'Gemini models through your own AI Studio API key (the "Gemini API" model preset).'],
    forbidden: [
      'Wrapping agy inside third-party applications on a consumer plan (free, Google AI Pro/Ultra): "not supported under consumer plans".',
      'Using third-party software with an Antigravity login; Google says this can suspend the account.',
    ],
    warnings: [],
    sources: ['https://antigravity.google/docs/faq/', 'https://antigravity.google/terms'],
  },
  'openai-compat': {
    label: 'API model (BYO key)',
    signIn: 'Your own API key for that provider, from an env var or the OS keychain.',
    allowed: ['Your own API key with the provider\'s documented OpenAI-compatible endpoint.'],
    forbidden: ['Using a subscription or "coding plan" credential outside the clients its provider names.', 'A Claude subscription token used as an API key.'],
    warnings: ['Chat only: no file or shell tools. Use a CLI harness for tool work.'],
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
  if (p === 'antigravity') {
    if (!['cloud-project', 'enterprise'].includes(config.agyAccount)) {
      return {
        block:
          'Google does not support wrapping agy in other applications on consumer plans (free, Google AI Pro/Ultra), and says it can suspend the account (https://antigravity.google/docs/faq/). ' +
          'Sign agy in with your own Google Cloud project (Pay As You Go) or a Gemini Enterprise license and set this agent\'s account to match, or use Gemini through the "Gemini API" model preset with your own AI Studio key.',
        warnings,
      };
    }
  }
  const key = (() => {
    try {
      return resolveKey() || '';
    } catch {
      return '';
    }
  })();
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
