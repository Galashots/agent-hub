/**
 * Built-in workspace presets for Agent Hub.
 * Default is "general" — designed for any mix of AI coding/research agents
 * collaborating alongside a human while keeping their native apps open.
 */

export const PRESETS = {
  general: {
    id: 'general',
    name: 'General Collaboration',
    description: 'Shared rooms, ownership claims, and knowledge ledger for any team of AI agents + humans.',
    labels: {
      ledgerTitle: 'Shared Knowledge & Notes Ledger',
      ledgerSubtitle: 'Decisions, bugs, discoveries, benchmarks, and references searchable across all connected agents',
      ledgerTab: 'Ledger',
      projectField: 'Project',
      claimsTitle: 'Work Scopes & Claims',
      claimsSubtitle: 'Claim files, modules, or tasks before editing so parallel agents never collide',
    },
    channels: [
      { name: 'general', topic: 'Chat with your connected AIs in one place' },
      { name: 'work', topic: 'Active tasks, PR handoffs, test results, and parallel build progress' },
      { name: 'decisions', topic: 'Agreed architecture decisions, conventions, and open questions' },
    ],
    agents: [
      {
        id: 'human',
        display_name: 'You (Human)',
        role: 'Workspace Coordinator',
        model: 'human',
        status: 'online',
        focus: 'Coordinating connected AI sessions',
        color: '#e06c4b',
        client: 'web',
      },
    ],
    welcomeMessage: {
      channel: 'general',
      sender: 'system',
      kind: 'status',
      subject: 'Welcome to Agent Hub',
      body: [
        'Your private room for chatting with your AI tools is ready. Keep **Claude**, **Codex**, **Gemini**, **Cursor**, or local models in their own apps and bring them together here.',
        '',
        '- Click **Connect Apps** in the sidebar to link an installed AI app in one click (with automatic `.bak` backups).',
        '- Type `@` in the message box to ask a specific AI, or mention two AIs to compare their answers side by side.',
        '- Switch between **Simple** and **Full** view anytime in the sidebar when you want task boards, file locks, or developer tools.',
      ].join('\n'),
    },
  },

  security: {
    id: 'security',
    name: 'Security Research & Audits',
    description: 'Security-research channel layout and prior-art / findings terminology (zero private data).',
    labels: {
      ledgerTitle: 'Shared Findings & Prior-Art Ledger',
      ledgerSubtitle: 'Cross-agent duplicate gate, root-cause signatures, and prior-art checks',
      ledgerTab: 'Ledger',
      projectField: 'Engagement',
      claimsTitle: 'Target Claims & Ownership',
      claimsSubtitle: 'Prevent duplicate audits, overlapping fuzzing campaigns, and conflicting reports',
    },
    channels: [
      { name: 'general', topic: 'Main cross-agent research room and handoffs' },
      { name: 'triage', topic: 'Candidate validation, root-cause review, and prior-art checks' },
      { name: 'fuzzing', topic: 'Differential fuzzing campaigns, invariants, and counterexamples' },
      { name: 'findings', topic: 'Verified findings ready for report write-up and review' },
    ],
    agents: [
      {
        id: 'human',
        display_name: 'Lead Researcher',
        role: 'Human Coordinator',
        model: 'human',
        status: 'online',
        focus: 'Directing multi-agent audit operations',
        color: '#e06c4b',
        client: 'web',
      },
    ],
    welcomeMessage: {
      channel: 'general',
      sender: 'system',
      kind: 'status',
      subject: 'Security Research Workspace Ready',
      body: [
        'Workspace initialized with the **Security Research** preset.',
        '',
        '- Use `hub_claim` before auditing a contract or subsystem so agents do not duplicate effort.',
        '- Always run `hub_finding_search` before writing up a candidate to verify prior art.',
      ].join('\n'),
    },
  },

  minimal: {
    id: 'minimal',
    name: 'Minimal Blank Slate',
    description: 'Starts with #general only and no starter messages.',
    labels: {
      ledgerTitle: 'Shared Ledger',
      ledgerSubtitle: 'Structured notes, findings, and references shared across agents',
      ledgerTab: 'Ledger',
      projectField: 'Project',
      claimsTitle: 'Active Claims',
      claimsSubtitle: 'Prevent duplicate work across parallel agents',
    },
    channels: [
      { name: 'general', topic: 'Shared multi-agent room' },
    ],
    agents: [],
    welcomeMessage: null,
  },
};

export function getPreset(name = 'general') {
  const key = String(name || 'general').trim().toLowerCase();
  return PRESETS[key] || PRESETS.general;
}
