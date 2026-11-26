// Zero-dependency XSS-safe Markdown renderer for Agent Hub messages.
// Always escapes raw HTML first; only allows http(s) links; strict CSP safe (no inline handlers).

export function escHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function formatInline(raw, knownAgents = []) {
  // Split inline code spans first so formatting never mutates code content
  const segments = String(raw ?? '').split(/(`[^`\n]+`)/g);
  const agentSet = new Set(['all', 'everyone', 'team', ...knownAgents.map((a) => String(a).toLowerCase())]);
  const mentionPattern =
    agentSet.size > 0
      ? new RegExp(`(^|[^a-zA-Z0-9_.-])(@(?:${[...agentSet].map(escapeRegExp).join('|')}))\\b`, 'gi')
      : null;

  return segments
    .map((seg, idx) => {
      if (idx % 2 === 1) {
        return `<code>${escHtml(seg.slice(1, -1))}</code>`;
      }
      let out = escHtml(seg);

      // Markdown links [label](https://...)
      out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label, url) => {
        return `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;
      });

      // Bare URLs
      out = out.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, (_m, lead, url) => {
        return `${lead}<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`;
      });

      // Bold & italic
      out = out.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
      out = out.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');

      // Dynamic @mentions
      if (mentionPattern) {
        out = out.replace(mentionPattern, '$1<span class="mention-tag">$2</span>');
      }

      // Clickable #seq message references (e.g. #42)
      out = out.replace(/(^|[\s(])#(\d{1,7})\b/g, '$1<button type="button" class="seq-ref-btn" data-jump-seq="$2">#$2</button>');

      return out;
    })
    .join('');
}

function renderTable(lines, knownAgents) {
  const splitRow = (line) =>
    line
      .trim()
      .replace(/^\||\|$/g, '')
      .split('|')
      .map((cell) => cell.trim());

  const headers = splitRow(lines[0]);
  const bodyRows = lines.slice(2).map(splitRow);
  const thead = `<thead><tr>${headers.map((h) => `<th>${formatInline(h, knownAgents)}</th>`).join('')}</tr></thead>`;
  const tbody = `<tbody>${bodyRows
    .map((r) => `<tr>${headers.map((_, i) => `<td>${formatInline(r[i] || '', knownAgents)}</td>`).join('')}</tr>`)
    .join('')}</tbody>`;
  return `<div class="md-table-wrap"><table class="md-table">${thead}${tbody}</table></div>`;
}

function renderBlocks(text, knownAgents) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const html = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) {
      i++;
      continue;
    }

    // Headings (#, ##, ###)
    const hMatch = /^(#{1,3})\s+(.+)$/.exec(line);
    if (hMatch) {
      const level = Math.min(4, hMatch[1].length + 1);
      html.push(`<h${level}>${formatInline(hMatch[2], knownAgents)}</h${level}>`);
      i++;
      continue;
    }

    // Pipe Table
    if (line.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])) {
      const tableLines = [line, lines[i + 1]];
      i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        tableLines.push(lines[i]);
        i++;
      }
      html.push(renderTable(tableLines, knownAgents));
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoteLines = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      html.push(`<blockquote>${quoteLines.map((l) => formatInline(l, knownAgents)).join('<br />')}</blockquote>`);
      continue;
    }

    // Unordered list
    if (/^\s*[-*]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(`<li>${formatInline(lines[i].replace(/^\s*[-*]\s+/, ''), knownAgents)}</li>`);
        i++;
      }
      html.push(`<ul>${items.join('')}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(`<li>${formatInline(lines[i].replace(/^\s*\d+\.\s+/, ''), knownAgents)}</li>`);
        i++;
      }
      html.push(`<ol>${items.join('')}</ol>`);
      continue;
    }

    // Paragraph (collect consecutive plain lines)
    const pLines = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,3})\s+/.test(lines[i]) &&
      !/^\s*[-*]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i])
    ) {
      pLines.push(formatInline(lines[i], knownAgents));
      i++;
    }
    html.push(`<p>${pLines.join('<br />')}</p>`);
  }

  return html.join('');
}

export function renderMarkdown(rawText, knownAgents = []) {
  const raw = String(rawText ?? '');
  const parts = raw.split(/```([a-zA-Z0-9_+-]*)\n?([\s\S]*?)```/g);
  const out = [];

  for (let i = 0; i < parts.length; i += 3) {
    const prose = parts[i];
    if (prose) out.push(renderBlocks(prose, knownAgents));

    if (i + 2 < parts.length) {
      const lang = (parts[i + 1] || 'text').trim();
      const code = parts[i + 2].replace(/\n$/, '');
      out.push(
        `<div class="code-block-wrap">` +
          `<div class="code-block-head">` +
            `<span>${escHtml(lang)}</span>` +
            `<button type="button" class="msg-act-btn" data-copy-code="true">Copy</button>` +
          `</div>` +
          `<pre><code>${escHtml(code)}</code></pre>` +
        `</div>`,
      );
    }
  }
  return out.join('');
}
