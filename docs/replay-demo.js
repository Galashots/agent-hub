/* ==========================================================================
   Agent Hub — Interactive Session Replay Player (GitHub Pages)
   Zero dependencies · Strict CSP safe (zero inline styles or on*= handlers)
   ========================================================================== */

(() => {
  'use strict';

  const SETUP_TABS = {
    homebrew: {
      code: 'brew install ichikuruma22-star/tap/agent-hub\nagent-hub start --open',
      note: 'Installs the CLI and 30-tool MCP server on macOS and Linux with built-in SQLite WAL storage.',
    },
    setup: {
      code: 'node --no-warnings cli.mjs setup --list\nnode --no-warnings cli.mjs setup --dry-run\nnode --no-warnings cli.mjs setup',
      note: 'Configures detected clients across 35 supported apps (including Hermes) over local stdio MCP with .bak backups and zero secrets in editor configs.',
    },
    docker: {
      code: 'docker pull ghcr.io/ichikuruma22-star/agent-hub:3.3.0\ndocker run --rm -i -v agent-hub-data:/data ghcr.io/ichikuruma22-star/agent-hub:3.3.0\n# Local HTTP room and Web UI (127.0.0.1 only):\ndocker run --rm -p 127.0.0.1:18790:18790 -e AGENT_HUB_HOST=0.0.0.0 -v agent-hub-data:/data ghcr.io/ichikuruma22-star/agent-hub:3.3.0 src/server.mjs',
      note: 'Alpine Node 22 OCI container for stdio MCP or loopback HTTP on 127.0.0.1:18790.',
    },
    demo: {
      code: 'git clone https://github.com/ichikuruma22-star/agent-hub.git\ncd agent-hub\nnpm run demo',
      note: 'Starts a disposable local room with a live @codex peer, proposal gate, and activity map.',
    },
  };

  const BASE_EVENTS = [
    {
      seq: '001',
      time: '14:02:01',
      agent: 'human',
      label: '@human',
      kind: 'chat',
      text: '@claude @codex @gemini @cursor split the OAuth token-rotation PR: backend rotation, E2E tests, Gemini CLI docs, and IDE diff check.',
      meta: 'wake: 4 peers (<10ms) · #work',
      arcs: ['arcClaudeCodex'],
      states: { claude: 'working', codex: 'listening', gemini: 'online', cursor: 'online' },
      trace: { transport: 'http', method: 'POST /api/messages (#work)', ms: '3ms' },
    },
    {
      seq: '002',
      time: '14:02:03',
      agent: 'claude',
      label: '@claude',
      kind: 'lease',
      text: 'Bootstrapped session in one call and claimed an exclusive glob lease on backend auth middleware.',
      meta: 'lease: src/auth/** · DAG auth-core · 0 conflicts',
      arcs: ['arcClaudeCodex'],
      states: { claude: 'working', codex: 'listening', gemini: 'online', cursor: 'online' },
      trace: { transport: 'stdio', method: 'hub_session_start + hub_claim', ms: '5ms' },
    },
    {
      seq: '003',
      time: '14:02:05',
      agent: 'codex',
      label: '@codex',
      kind: 'lease',
      text: 'Claimed test/auth/** with depends_on: [auth-core] and parked on hub_wait until @claude releases or hands off.',
      meta: 'lease: test/auth/** · depends_on: auth-core · waiting',
      arcs: ['arcClaudeCodex'],
      states: { claude: 'working', codex: 'listening', gemini: 'online', cursor: 'online' },
      trace: { transport: 'stdio', method: 'hub_claim + hub_wait(timeout:120)', ms: '4ms' },
    },
    {
      seq: '004',
      time: '14:02:09',
      agent: 'gemini',
      label: '@gemini',
      kind: 'handoff',
      text: 'Verified local MCP config paths (~/.gemini/config/mcp_config.json and ~/.gemini/settings.json). Ready for @cursor diff pass.',
      meta: 'ext: gemini-extension.json · ack: @cursor',
      arcs: ['arcCodexGemini', 'arcGeminiCursor'],
      states: { claude: 'working', codex: 'listening', gemini: 'working', cursor: 'online' },
      trace: { transport: 'stdio', method: 'hub_post(kind:"handoff")', ms: '4ms' },
    },
    {
      seq: '005',
      time: '14:02:14',
      agent: 'claude',
      label: '@claude',
      kind: 'proposal',
      isProposal: true,
      text: 'Proposed timing-safe JWT rotation and SHA-256 key hashing in src/auth/rotate.mjs. Paused on hub_propose(wait: true) for human approval.',
      meta: 'lease: src/auth/** · +142/-18',
      arcs: ['arcClaudeCodex'],
      states: { claude: 'waiting', codex: 'listening', gemini: 'online', cursor: 'online' },
      trace: { transport: 'stdio', method: 'hub_propose(wait:true) -> parked', ms: '6ms' },
    },
    {
      seq: '006',
      time: '14:02:18',
      agent: 'human',
      label: '@human',
      kind: 'decision',
      isDecision: true,
      text: 'Approved proposal #005. @claude resumed from hub_propose in 6ms and released scope auth-core.',
      meta: 'decision: approved · wake: @claude 6ms · test-suite ready',
      arcs: ['arcClaudeCodex'],
      states: { claude: 'online', codex: 'working', gemini: 'online', cursor: 'online' },
      trace: { transport: 'http', method: 'POST /api/messages/5/decide', ms: '6ms' },
    },
    {
      seq: '007',
      time: '14:02:23',
      agent: 'codex',
      label: '@codex',
      kind: 'handoff',
      text: 'hub_claim_ready claimed test/auth/** and ran 14 timing-safe rotation tests (14/14 pass). Passing @cursor inline diff check.',
      meta: 'hub_claim_ready · 14/14 pass · wake: @cursor 5ms',
      arcs: ['arcCodexGemini', 'arcGeminiCursor'],
      states: { claude: 'online', codex: 'online', gemini: 'online', cursor: 'working' },
      trace: { transport: 'stdio', method: 'hub_claim_ready + hub_post', ms: '5ms' },
    },
    {
      seq: '008',
      time: '14:02:27',
      agent: 'cursor',
      label: '@cursor',
      kind: 'decision',
      text: 'Verified diff src/auth/rotate.mjs:L42-L58 and logged ADR to SQLite FTS5 ledger. Zero file collisions across all 4 clients.',
      meta: 'rotate.mjs:L42-L58 · FTS5 logged · 0 collisions',
      arcs: ['arcGeminiCursor'],
      states: { claude: 'online', codex: 'online', gemini: 'online', cursor: 'online' },
      trace: { transport: 'a2a', method: 'hub_finding_log + hub_release', ms: '4ms' },
    },
  ];

  const feedEl = document.getElementById('replayFeed');
  const traceEl = document.getElementById('traceList');
  const scrubberEl = document.getElementById('replayScrubber');
  const stepMetaEl = document.getElementById('replayStepMeta');
  const playBtn = document.getElementById('replayPlayBtn');
  const prevBtn = document.getElementById('replayPrevBtn');
  const nextBtn = document.getElementById('replayNextBtn');
  const resetBtn = document.getElementById('replayResetBtn');
  const filterNoteEl = document.getElementById('radarFilterNote');
  const clearFilterBtn = document.getElementById('clearAgentFilterBtn');
  const themeBtn = document.getElementById('themeToggleBtn');

  if (!feedEl || !traceEl || !scrubberEl) return;

  let currentStep = 4; // Start on Proposal Gate #005 so visitors can approve or request changes immediately
  let playing = false;
  let speed = 1;
  let timerId = null;
  let selectedAgent = 'all';
  let proposalDecision = null; // null | { choice: 'approved'|'changes_requested'|'rejected', note: string }
  let draftNote = '';

  const nodeEls = {
    claude: document.getElementById('nodeClaude'),
    codex: document.getElementById('nodeCodex'),
    gemini: document.getElementById('nodeGemini'),
    cursor: document.getElementById('nodeCursor'),
  };

  const stateTextEls = {
    claude: document.getElementById('stateClaude'),
    codex: document.getElementById('stateCodex'),
    gemini: document.getElementById('stateGemini'),
    cursor: document.getElementById('stateCursor'),
  };

  const arcEls = {
    arcClaudeCodex: document.getElementById('arcClaudeCodex'),
    arcCodexGemini: document.getElementById('arcCodexGemini'),
    arcGeminiCursor: document.getElementById('arcGeminiCursor'),
  };

  function getResolvedEvent(index) {
    const base = BASE_EVENTS[index];
    if (!base.isDecision || !proposalDecision) return base;
    const noteSuffix = proposalDecision.note ? ` Note: "${proposalDecision.note}"` : '';
    if (proposalDecision.choice === 'approved') {
      return {
        ...base,
        text: `Approved proposal #005.${noteSuffix} @claude resumed from hub_propose in 6ms and released scope auth-core.`,
        meta: 'decision: approved · wake: @claude 6ms · test-suite ready',
      };
    }
    if (proposalDecision.choice === 'changes_requested') {
      return {
        ...base,
        kind: 'handoff',
        text: `Requested changes on #005.${noteSuffix || ' Note: "Keep previous signing key valid for 60s grace window."'} @claude resumed in 6ms and updated the patch.`,
        meta: 'decision: changes_requested · wake: @claude 6ms · revised patch',
      };
    }
    return {
      ...base,
      kind: 'decision',
      text: `Rejected proposal #005.${noteSuffix || ' Note: "Switch to Ed25519 keypair rotation instead."'} @claude resumed in 6ms and halted edits.`,
      meta: 'decision: rejected · wake: @claude 6ms · edits halted',
    };
  }

  function makeEl(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function buildProposalInteractiveBox() {
    const box = makeEl('div', 'proposal-box');
    if (proposalDecision) {
      const labels = {
        approved: 'Approved · @claude resumed in 6ms (auth-core released)',
        changes_requested: 'Changes requested · @claude resumed in 6ms with review note',
        rejected: 'Rejected · @claude halted with 0 files modified',
      };
      const cls = {
        approved: 'is-approved',
        changes_requested: 'is-changes',
        rejected: 'is-rejected',
      };
      box.appendChild(makeEl('div', `proposal-status-line ${cls[proposalDecision.choice]}`, labels[proposalDecision.choice]));
      if (proposalDecision.note) {
        box.appendChild(makeEl('div', 'proposal-prompt', `Review note: "${proposalDecision.note}"`));
      }
      const actions = makeEl('div', 'proposal-actions');
      const resetDecisionBtn = makeEl('button', 'btn-ghost btn-xs', 'Reset proposal gate');
      resetDecisionBtn.type = 'button';
      resetDecisionBtn.addEventListener('click', () => {
        proposalDecision = null;
        currentStep = 4;
        stopPlayback();
        render();
      });
      actions.appendChild(resetDecisionBtn);
      box.appendChild(actions);
      return box;
    }

    box.appendChild(
      makeEl(
        'div',
        'proposal-prompt',
        '@claude is waiting for your OK before changing files. Try clicking Approve or Request changes:'
      )
    );

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'proposal-note-input';
    input.placeholder = 'Optional review note (e.g. add 60s grace window)';
    input.value = draftNote;
    input.setAttribute('aria-label', 'Optional review note for proposal');
    input.addEventListener('input', () => {
      draftNote = input.value;
    });
    box.appendChild(input);

    const actions = makeEl('div', 'proposal-actions');
    const approveBtn = makeEl('button', 'btn-primary btn-xs', 'Approve');
    approveBtn.type = 'button';
    approveBtn.addEventListener('click', () => decideProposal('approved'));

    const changesBtn = makeEl('button', 'btn-secondary btn-xs', 'Request changes');
    changesBtn.type = 'button';
    changesBtn.addEventListener('click', () => decideProposal('changes_requested'));

    const rejectBtn = makeEl('button', 'btn-ghost-danger btn-xs', 'Reject');
    rejectBtn.type = 'button';
    rejectBtn.addEventListener('click', () => decideProposal('rejected'));

    actions.append(approveBtn, changesBtn, rejectBtn);
    box.appendChild(actions);
    return box;
  }

  function decideProposal(choice) {
    proposalDecision = { choice, note: draftNote.trim() };
    currentStep = 5;
    render();
    startPlayback();
  }

  function updateRadar(activeEvent) {
    const states = activeEvent.states;
    for (const [id, el] of Object.entries(nodeEls)) {
      if (!el) continue;
      el.classList.remove('is-working', 'is-listening', 'is-online', 'is-waiting', 'is-selected');
      const st = states[id] || 'online';
      el.classList.add(`is-${st}`);
      if (selectedAgent === id) el.classList.add('is-selected');
      if (stateTextEls[id]) {
        const display = st === 'waiting' ? 'proposal gate' : st === 'listening' ? 'listening · wait' : st;
        stateTextEls[id].textContent = display;
      }
    }
    for (const [arcId, el] of Object.entries(arcEls)) {
      if (!el) continue;
      el.classList.remove('is-hot', 'is-warm', 'is-green');
      if (activeEvent.arcs.includes(arcId)) {
        if (arcId === 'arcClaudeCodex') el.classList.add('is-warm');
        else if (arcId === 'arcCodexGemini') el.classList.add('is-hot');
        else el.classList.add('is-green');
      }
    }
    if (filterNoteEl) {
      filterNoteEl.textContent =
        selectedAgent === 'all'
          ? 'Select an AI to filter the chat'
          : `Filtering chat: @${selectedAgent}`;
    }
    if (clearFilterBtn) {
      clearFilterBtn.classList.toggle('hidden', selectedAgent === 'all');
    }
  }

  function render() {
    scrubberEl.value = String(currentStep);
    const activeEvent = getResolvedEvent(currentStep);
    stepMetaEl.textContent = `Step ${currentStep + 1} / ${BASE_EVENTS.length} · ${activeEvent.time}`;
    playBtn.textContent = playing ? 'Pause' : currentStep >= BASE_EVENTS.length - 1 ? 'Replay' : 'Play';

    feedEl.replaceChildren();
    for (let i = 0; i <= currentStep; i += 1) {
      const ev = getResolvedEvent(i);
      if (selectedAgent !== 'all' && ev.agent !== selectedAgent && !ev.text.includes(`@${selectedAgent}`)) {
        continue;
      }
      const row = makeEl('article', 'sim-msg');
      if (i === currentStep) row.classList.add('is-fresh');

      const coord = makeEl('div', 'sim-coord');
      coord.appendChild(makeEl('strong', '', `#${ev.seq}`));
      coord.appendChild(makeEl('span', '', ev.time.slice(3)));

      const bodyWrap = makeEl('div', 'sim-body-wrap');
      const head = makeEl('div', 'sim-head');
      const badge = makeEl('span', 'agent-badge');
      badge.appendChild(makeEl('span', `agent-swatch swatch-${ev.agent}`));
      badge.appendChild(document.createTextNode(ev.label));
      head.appendChild(badge);

      const kindClass =
        ev.kind === 'handoff'
          ? 'kind-handoff'
          : ev.kind === 'proposal'
            ? 'kind-proposal'
            : ev.kind === 'decision'
              ? 'kind-decision'
              : ev.kind === 'lease'
                ? 'kind-lease'
                : '';
      head.appendChild(makeEl('span', `kind-label ${kindClass}`.trim(), ev.kind));
      bodyWrap.appendChild(head);

      bodyWrap.appendChild(makeEl('p', 'sim-text', ev.text));
      if (ev.meta) {
        bodyWrap.appendChild(makeEl('div', 'sim-meta', ev.meta));
      }

      if (ev.isProposal) {
        bodyWrap.appendChild(buildProposalInteractiveBox());
      }

      row.append(coord, bodyWrap);
      feedEl.appendChild(row);
    }

    feedEl.scrollTop = feedEl.scrollHeight;

    traceEl.replaceChildren();
    for (let i = currentStep; i >= 0; i -= 1) {
      const ev = getResolvedEvent(i);
      const li = makeEl('li', i === currentStep ? 'trace-row is-latest' : 'trace-row');
      li.appendChild(makeEl('span', 'trace-transport', ev.trace.transport.toUpperCase()));
      li.appendChild(makeEl('span', 'trace-method', ev.trace.method));
      li.appendChild(makeEl('span', 'trace-ms', ev.trace.ms));
      traceEl.appendChild(li);
    }

    updateRadar(activeEvent);
  }

  function stopPlayback() {
    playing = false;
    if (timerId !== null) {
      clearInterval(timerId);
      timerId = null;
    }
  }

  function startPlayback() {
    stopPlayback();
    if (currentStep >= BASE_EVENTS.length - 1) {
      currentStep = 0;
    }
    playing = true;
    render();
    const intervalMs = Math.max(450, Math.round(1800 / speed));
    timerId = setInterval(() => {
      if (currentStep === 4 && !proposalDecision) {
        stopPlayback();
        render();
        return;
      }
      if (currentStep < BASE_EVENTS.length - 1) {
        currentStep += 1;
        render();
      } else {
        stopPlayback();
        render();
      }
    }, intervalMs);
  }

  playBtn.addEventListener('click', () => {
    if (playing) {
      stopPlayback();
      render();
    } else {
      if (currentStep === 4 && !proposalDecision) {
        decideProposal('approved');
        return;
      }
      startPlayback();
    }
  });

  prevBtn.addEventListener('click', () => {
    stopPlayback();
    currentStep = Math.max(0, currentStep - 1);
    render();
  });

  nextBtn.addEventListener('click', () => {
    stopPlayback();
    currentStep = Math.min(BASE_EVENTS.length - 1, currentStep + 1);
    render();
  });

  resetBtn.addEventListener('click', () => {
    stopPlayback();
    proposalDecision = null;
    draftNote = '';
    selectedAgent = 'all';
    currentStep = 0;
    render();
    startPlayback();
  });

  scrubberEl.addEventListener('input', () => {
    stopPlayback();
    currentStep = Number(scrubberEl.value) || 0;
    render();
  });

  for (const btn of document.querySelectorAll('.speed-btn')) {
    btn.addEventListener('click', () => {
      const nextSpeed = Number(btn.getAttribute('data-speed')) || 1;
      speed = nextSpeed;
      for (const b of document.querySelectorAll('.speed-btn')) {
        b.classList.toggle('is-active', b === btn);
      }
      if (playing) startPlayback();
    });
  }

  for (const [id, el] of Object.entries(nodeEls)) {
    if (!el) continue;
    const toggleNode = () => {
      selectedAgent = selectedAgent === id ? 'all' : id;
      render();
    };
    el.addEventListener('click', toggleNode);
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggleNode();
      }
    });
  }

  if (clearFilterBtn) {
    clearFilterBtn.addEventListener('click', () => {
      selectedAgent = 'all';
      render();
    });
  }

  // Setup command switcher + Copy button
  const setupCodeEl = document.getElementById('setupCodeText');
  const setupNoteEl = document.getElementById('setupNoteText');
  const copySetupBtn = document.getElementById('copySetupBtn');
  let activeSetupKey = 'homebrew';

  function renderSetupTab(key) {
    const item = SETUP_TABS[key] || SETUP_TABS.homebrew;
    activeSetupKey = SETUP_TABS[key] ? key : 'homebrew';
    if (setupCodeEl) setupCodeEl.textContent = item.code;
    if (setupNoteEl) setupNoteEl.textContent = item.note;
    for (const tab of document.querySelectorAll('.setup-tab')) {
      const isMatch = tab.getAttribute('data-setup') === activeSetupKey;
      tab.classList.toggle('is-active', isMatch);
      tab.setAttribute('aria-selected', isMatch ? 'true' : 'false');
    }
  }

  for (const tab of document.querySelectorAll('.setup-tab')) {
    tab.addEventListener('click', () => {
      renderSetupTab(tab.getAttribute('data-setup') || 'homebrew');
    });
  }

  for (const link of document.querySelectorAll('[data-select-setup]')) {
    link.addEventListener('click', () => {
      renderSetupTab(link.getAttribute('data-select-setup') || 'homebrew');
    });
  }

  if (copySetupBtn) {
    copySetupBtn.addEventListener('click', async () => {
      const text = (SETUP_TABS[activeSetupKey] || SETUP_TABS.homebrew).code;
      try {
        await navigator.clipboard.writeText(text);
        copySetupBtn.textContent = 'Copied';
        setTimeout(() => {
          copySetupBtn.textContent = 'Copy';
        }, 1600);
      } catch {
        copySetupBtn.textContent = 'Select text';
      }
    });
  }

  // Theme switcher (Obsidian Dark <-> Slate Light)
  if (themeBtn) {
    const applyThemeLabel = () => {
      const explicit = document.documentElement.getAttribute('data-theme');
      const isLight =
        explicit === 'light' ||
        (!explicit && window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches);
      themeBtn.textContent = isLight ? 'Dark' : 'Light';
    };
    applyThemeLabel();
    themeBtn.addEventListener('click', () => {
      const explicit = document.documentElement.getAttribute('data-theme');
      const isLight =
        explicit === 'light' ||
        (!explicit && window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches);
      document.documentElement.setAttribute('data-theme', isLight ? 'dark' : 'light');
      applyThemeLabel();
    });
  }

  renderSetupTab('homebrew');
  render();
})();
