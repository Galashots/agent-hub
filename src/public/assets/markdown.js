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

// Split trailing sentence punctuation from a bare URL without breaking balanced parens
// like https://en.wikipedia.org/wiki/Foo_(bar). Linear scan (ReDoS-free).
function splitBareUrlTrailing(rawUrl) {
  let end = rawUrl.length;
  let opens = 0;
  let closes = 0;
  let parensCounted = false;
  while (end > 8) {
    const ch = rawUrl.charCodeAt(end - 1);
    if (ch === 46 || ch === 44 || ch === 59 || ch === 58 || ch === 33 || ch === 63) {
      end -= 1;
      continue;
    }
    if (ch === 41) {
      if (!parensCounted) {
        for (let i = 0; i < end; i++) {
          const c = rawUrl.charCodeAt(i);
          if (c === 40) opens += 1;
          else if (c === 41) closes += 1;
        }
        parensCounted = true;
      }
      if (closes > opens) {
        closes -= 1;
        end -= 1;
        continue;
      }
    }
    break;
  }
  return { url: rawUrl.slice(0, end), trail: rawUrl.slice(end) };
}

// Linear-time O(n) Markdown link scanner for [label](https://...) allowing balanced parens
// inside URLs without nested-quantifier regex backtracking (ReDoS-free).
function replaceMarkdownLinks(input, holdLink) {
  let result = '';
  let pos = 0;
  const len = input.length;

  while (pos < len) {
    const openIdx = input.indexOf('[', pos);
    if (openIdx === -1) {
      result += input.slice(pos);
      break;
    }
    const closeIdx = input.indexOf(']', openIdx + 1);
    if (closeIdx === -1) {
      result += input.slice(pos);
      break;
    }

    const label = input.slice(openIdx + 1, closeIdx);
    const afterClose = closeIdx + 1;
    let schemeLen = 0;
    if (label.length > 0 && input.charCodeAt(afterClose) === 40) {
      if (input.startsWith('https://', afterClose + 1)) schemeLen = 8;
      else if (input.startsWith('http://', afterClose + 1)) schemeLen = 7;
    }

    if (!schemeLen) {
      result += input.slice(pos, closeIdx + 1);
      pos = closeIdx + 1;
      continue;
    }

    const urlStart = afterClose + 1;
    let j = urlStart + schemeLen;
    let parenDepth = 0;
    let urlEnd = -1;

    while (j < len) {
      const code = input.charCodeAt(j);
      // Stop on ASCII whitespace
      if (code === 32 || code === 9 || code === 10 || code === 13 || code === 12) {
        break;
      }
      if (code === 40) {
        parenDepth += 1;
      } else if (code === 41) {
        if (parenDepth === 0) {
          urlEnd = j;
          break;
        }
        parenDepth -= 1;
      }
      j += 1;
    }

    if (urlEnd === -1 || urlEnd <= urlStart + schemeLen) {
      result += input.slice(pos, closeIdx + 1);
      pos = closeIdx + 1;
      continue;
    }

    const url = input.slice(urlStart, urlEnd);
    result += input.slice(pos, openIdx);
    result += holdLink(`<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`);
    pos = urlEnd + 1;
  }

  return result;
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
      const linkHolders = [];
      const holdLink = (html) => {
        const token = `\x00LNK${linkHolders.length}\x00`;
        linkHolders.push(html);
        return token;
      };

      // Markdown links [label](https://...) allowing balanced parentheses inside URLs (linear scan, ReDoS-free)
      out = replaceMarkdownLinks(out, holdLink);

      // Bare URLs (trimming trailing sentence punctuation cleanly)
      out = out.replace(/(^|[\s(])(https?:\/\/[^\s<]+)/g, (_m, lead, rawUrl) => {
        const { url, trail } = splitBareUrlTrailing(rawUrl);
        if (!url || url === 'http://' || url === 'https://') return `${lead}${rawUrl}`;
        return `${lead}${holdLink(`<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`)}${trail}`;
      });

      // Bold, strikethrough & italic
      out = out.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
      out = out.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
      out = out.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');

      // Dynamic @mentions
      if (mentionPattern) {
        out = out.replace(mentionPattern, '$1<span class="mention-tag">$2</span>');
      }

      // Clickable #seq message references (e.g. #42)
      out = out.replace(/(^|[\s(])#(\d{1,7})\b/g, '$1<button type="button" class="seq-ref-btn" data-jump-seq="$2">#$2</button>');

      if (linkHolders.length) {
        out = out.replace(/\x00LNK(\d+)\x00/g, (_m, i) => linkHolders[Number(i)] || '');
      }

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

    // Horizontal rule (---, ***, ___)
    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      html.push('<hr class="md-hr" />');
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

    // Unordered list (with GitHub-style task checkboxes: - [x] / - [ ])
    if (/^\s*[-*]\s+/.test(line)) {
      const items = [];
      let hasTask = false;
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        const itemText = lines[i].replace(/^\s*[-*]\s+/, '');
        const taskMatch = /^\[( |x|X)\]\s+(.*)$/.exec(itemText);
        if (taskMatch) {
          hasTask = true;
          const checked = taskMatch[1].toLowerCase() === 'x';
          items.push(
            `<li class="md-task${checked ? ' is-done' : ''}"><span class="md-check" aria-hidden="true">${checked ? '✓' : ''}</span><span class="md-task-text">${formatInline(taskMatch[2], knownAgents)}</span></li>`,
          );
        } else {
          items.push(`<li>${formatInline(itemText, knownAgents)}</li>`);
        }
        i++;
      }
      html.push(`<ul${hasTask ? ' class="md-task-list"' : ''}>${items.join('')}</ul>`);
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
      !/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(lines[i]) &&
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
  const renderCodeBlock = (langRaw, codeRaw) => {
    const lang = (langRaw || 'text').trim();
    const code = String(codeRaw || '').replace(/\n$/, '');
    return (
      `<div class="code-block-wrap">` +
        `<div class="code-block-head">` +
          `<span>${escHtml(lang)}</span>` +
          `<button type="button" class="msg-act-btn" data-copy-code="true">Copy</button>` +
        `</div>` +
        `<pre><code>${escHtml(code)}</code></pre>` +
      `</div>`
    );
  };
  const parts = raw.split(/```([a-zA-Z0-9_+-]*)\n?([\s\S]*?)```/g);
  const out = [];

  for (let i = 0; i < parts.length; i += 3) {
    const prose = parts[i];
    if (prose) {
      // Handle an unclosed trailing code fence gracefully during live streaming
      const isLast = i + 2 >= parts.length;
      const openFence = isLast ? /(?:^|\n)```([a-zA-Z0-9_+-]*)\n?([\s\S]*)$/.exec(prose) : null;
      if (openFence) {
        const before = prose.slice(0, openFence.index);
        if (before) out.push(renderBlocks(before, knownAgents));
        out.push(renderCodeBlock(openFence[1], openFence[2]));
      } else {
        out.push(renderBlocks(prose, knownAgents));
      }
    }

    if (i + 2 < parts.length) {
      out.push(renderCodeBlock(parts[i + 1], parts[i + 2]));
    }
  }
  return out.join('');
}
