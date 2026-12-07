// Integrated Worktree Terminal Drawer (Agent Hub v3.0)
// Pure, strict-CSP safe ANSI-to-CSS renderer (zero inline styles) + command history helpers.
import { iconSvg } from './icons.js';
import { escHtml } from './markdown.js';

const TERM_HISTORY_KEY = 'ahub_term_history_v1';
const MAX_HISTORY = 50;

const FG_MAP = {
  30: 'ansi-fg-black',
  31: 'ansi-fg-red',
  32: 'ansi-fg-green',
  33: 'ansi-fg-yellow',
  34: 'ansi-fg-blue',
  35: 'ansi-fg-magenta',
  36: 'ansi-fg-cyan',
  37: 'ansi-fg-white',
  90: 'ansi-fg-bright-black',
  91: 'ansi-fg-bright-red',
  92: 'ansi-fg-bright-green',
  93: 'ansi-fg-bright-yellow',
  94: 'ansi-fg-bright-blue',
  95: 'ansi-fg-bright-magenta',
  96: 'ansi-fg-bright-cyan',
  97: 'ansi-fg-bright-white',
};

const BG_MAP = {
  40: 'ansi-bg-black',
  41: 'ansi-bg-red',
  42: 'ansi-bg-green',
  43: 'ansi-bg-yellow',
  44: 'ansi-bg-blue',
  45: 'ansi-bg-magenta',
  46: 'ansi-bg-cyan',
  47: 'ansi-bg-white',
};

/**
 * Fallback browser-side ANSI SGR parser producing strictly CSP-safe `{ text, cls }` tokens
 * (matches `src/terminal.mjs` `parseAnsi` output contract; strips OSC/non-SGR sequences).
 */
export function parseAnsiLocal(raw) {
  const clean = String(raw || '')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?]*[A-LN-Za-ln-z]/g, '');
  const tokens = [];
  const re = /\x1b\[([0-9;]*)m/g;
  let last = 0;
  let bold = false;
  let dim = false;
  let fg = '';
  let bg = '';
  const currentCls = () => [bold ? 'ansi-bold' : '', dim ? 'ansi-dim' : '', fg, bg].filter(Boolean).join(' ');

  let m;
  while ((m = re.exec(clean)) !== null) {
    if (m.index > last) {
      tokens.push({ text: clean.slice(last, m.index), cls: currentCls() });
    }
    const codes = (m[1] || '0').split(';').map((x) => Number(x || 0));
    for (const c of codes) {
      if (c === 0) {
        bold = false;
        dim = false;
        fg = '';
        bg = '';
      } else if (c === 1) bold = true;
      else if (c === 2) dim = true;
      else if (c === 22) {
        bold = false;
        dim = false;
      } else if (c === 39) fg = '';
      else if (c === 49) bg = '';
      else if (FG_MAP[c]) fg = FG_MAP[c];
      else if (BG_MAP[c]) bg = BG_MAP[c];
    }
    last = re.lastIndex;
  }
  if (last < clean.length) {
    tokens.push({ text: clean.slice(last), cls: currentCls() });
  }
  return tokens;
}

function sanitizeAnsiClass(rawCls) {
  return String(rawCls || '')
    .split(/\s+/)
    .filter((c) => /^ansi-[a-z0-9-]+$/i.test(c))
    .join(' ');
}

/**
 * Render an array of terminal chunks (`{ stream, text, segments }`) into strict-CSP HTML.
 */
export function renderAnsiChunks(chunks = []) {
  if (!Array.isArray(chunks) || !chunks.length) {
    return '<span class="mono-meta term-drawer-empty">Run a preset or type a command below. Output stays scoped to this room’s worktree folder.</span>';
  }
  return chunks
    .slice(-300)
    .map((chunk) => {
      const streamCls = chunk.stream === 'stderr' ? 'term-stream-stderr' : 'term-stream-stdout';
      const segs = Array.isArray(chunk.segments) && chunk.segments.length
        ? chunk.segments
        : parseAnsiLocal(chunk.text || '');
      const inner = segs
        .map((seg) => {
          const cls = sanitizeAnsiClass(seg.cls);
          const safe = escHtml(seg.text || '');
          return cls ? `<span class="${cls}">${safe}</span>` : safe;
        })
        .join('');
      return `<span class="term-drawer-chunk ${streamCls}">${inner}</span>`;
    })
    .join('');
}

export function loadTerminalHistory(storage) {
  if (!storage || typeof storage.getItem !== 'function') return [];
  try {
    const parsed = JSON.parse(storage.getItem(TERM_HISTORY_KEY) || '[]');
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string' && x.trim()).slice(-MAX_HISTORY) : [];
  } catch {
    return [];
  }
}

export function pushTerminalHistory(storage, command) {
  const cmd = String(command || '').trim();
  const list = loadTerminalHistory(storage);
  if (!cmd) return list;
  const next = [...list.filter((c) => c !== cmd), cmd].slice(-MAX_HISTORY);
  if (storage && typeof storage.setItem === 'function') {
    try {
      storage.setItem(TERM_HISTORY_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  }
  return next;
}

function chunksForRun(run) {
  if (!run) return [];
  if (Array.isArray(run.chunks) && run.chunks.length) return run.chunks;
  if (Array.isArray(run.segments) && run.segments.length) return [{ stream: 'stdout', segments: run.segments, text: run.output || '' }];
  if (typeof run.output === 'string' && run.output.length) return [{ stream: 'stdout', text: run.output }];
  return [];
}

/**
 * Build a clean markdown snippet of the active terminal output to send directly to `@agent`.
 */
export function buildSendOutputPrompt(run, targetAgent = '') {
  if (!run) return '';
  const chunks = chunksForRun(run);
  const plain = chunks
    .map((c) => (Array.isArray(c.segments) ? c.segments.map((s) => s.text || '').join('') : String(c.text || '')))
    .join('')
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
    .trim();
  const tail = plain.length > 3500 ? `...(truncated)\n${plain.slice(-3500)}` : plain;
  const lead = targetAgent ? `@${targetAgent} ` : '';
  const exitInfo = run.exitCode != null ? ` (exit ${run.exitCode})` : '';
  return `${lead}Command \`${run.command || 'terminal'}\`${exitInfo} output:\n\`\`\`text\n${tail || '(no output)'}\n\`\`\`\n`;
}

/**
 * Render the collapsible Worktree Terminal Drawer HTML.
 */
export function renderTerminalDrawer({
  cwd = '',
  branch = '',
  presets = [],
  runs = [],
  activeRunId = null,
  activeAgent = '',
} = {}) {
  const activeRun = (runs || []).find((r) => r.id === activeRunId) || (runs || [])[0] || null;
  const isRunning = activeRun?.status === 'running';
  const exitLabel =
    activeRun?.status === 'killed' || activeRun?.status === 'stopped'
      ? 'stopped'
      : activeRun?.status === 'timed_out'
        ? 'timed out'
        : `exit ${activeRun?.exitCode ?? 0}`;
  const exitBadge =
    activeRun && activeRun.status !== 'running'
      ? `<span class="tag-pill ${Number(activeRun.exitCode) === 0 && activeRun.status !== 'stopped' && activeRun.status !== 'killed' && activeRun.status !== 'timed_out' ? 'st-active' : 'sev-high'}">${exitLabel}</span>`
      : isRunning
        ? '<span class="tag-pill st-working">running</span>'
        : '';

  const presetsHtml = (presets || [])
    .slice(0, 6)
    .map(
      (p) =>
        `<button type="button" class="term-preset-chip" data-term-preset="${escHtml(p.command)}" data-term-label="${escHtml(p.label || p.id)}" title="${escHtml(p.command)}">${escHtml(p.label || p.id)}</button>`,
    )
    .join('');

  const runsSelectHtml =
    runs && runs.length > 1
      ? `<select class="field-select compact term-run-select" data-term-select-run="1" aria-label="Recent terminal runs">
          ${runs
            .slice(0, 15)
            .map(
              (r) =>
                `<option value="${escHtml(r.id)}"${r.id === activeRun?.id ? ' selected' : ''}>${escHtml(
                  `${r.label || r.command || r.id} (${r.status === 'running' ? 'running' : `exit ${r.exitCode ?? 0}`})`,
                )}</option>`,
            )
            .join('')}
        </select>`
      : '';

  const sendLabel = activeAgent ? `Send to @${activeAgent}` : 'Send to chat';

  return `<div class="term-drawer-inner">
    <div class="term-drawer-head">
      <div class="term-drawer-title">
        ${iconSvg('terminal')}
        <strong>Terminal</strong>
        ${branch ? `<span class="tag-pill mono-meta">${escHtml(branch)}</span>` : ''}
        ${cwd ? `<span class="mono-meta term-cwd" title="${escHtml(cwd)}">${escHtml(cwd)}</span>` : ''}
        ${exitBadge}
      </div>
      <div class="term-drawer-actions">
        ${runsSelectHtml}
        ${activeRun ? `<button type="button" class="btn-secondary btn-xs" data-term-send-agent="1" title="Insert recent terminal output into composer">${iconSvg('send')}<span>${escHtml(sendLabel)}</span></button>` : ''}
        ${isRunning ? `<button type="button" class="btn-danger btn-xs" data-term-stop="${escHtml(activeRun.id)}">${iconSvg('stop')}<span>Stop</span></button>` : ''}
        <button type="button" class="btn-secondary btn-xs" data-term-clear="1">Clear</button>
        <button type="button" class="ghost-icon-btn" data-term-close="1" title="Close terminal (Ctrl+J)" aria-label="Close terminal drawer">${iconSvg('close')}</button>
      </div>
    </div>
    ${presetsHtml ? `<div class="term-preset-row" role="group" aria-label="Workspace command presets">${presetsHtml}</div>` : ''}
    <pre class="term-drawer-output" id="termDrawerOutput" data-term-output="1" role="log" aria-live="polite">${renderAnsiChunks(chunksForRun(activeRun))}</pre>
    <form class="term-drawer-form" data-term-form="1" autocomplete="off">
      <span class="term-prompt-sigil mono-meta" aria-hidden="true">$</span>
      <input id="termCmdInput" type="text" class="field-input compact mono-input flex-1" name="command" placeholder="Run a command in this workspace (↑/↓ for history)…" aria-label="Terminal command" />
      <button type="submit" class="btn-primary btn-xs">Run</button>
    </form>
  </div>`;
}
