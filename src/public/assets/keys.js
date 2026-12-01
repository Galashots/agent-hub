// Declarative cross-OS keyboard shortcut registry for Agent Hub v2.0.
// Supports mod+ normalization (Ctrl on Win/Linux, Meta on macOS), context guards (`when`),
// and automatic single-key suppression inside editable inputs unless `allowInInput: true`.

const SHIFT_PRODUCED_SYMBOLS = new Set([
  '?', '!', '@', '#', '$', '%', '^', '&', '*', '(', ')', '_', '+', '{', '}', '|', ':', '"', '<', '>', '~',
]);

const KEY_ALIASES = {
  esc: 'escape',
  return: 'enter',
  space: ' ',
  spacebar: ' ',
  up: 'arrowup',
  down: 'arrowdown',
  left: 'arrowleft',
  right: 'arrowright',
  del: 'delete',
};

function detectMac() {
  if (typeof navigator === 'undefined') return false;
  const plat = String(navigator.platform || navigator.userAgentData?.platform || navigator.userAgent || '');
  return /mac|iphone|ipad|ipod/i.test(plat);
}

function isEditableElement(el) {
  if (!el) return false;
  const tag = String(el.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  if (typeof el.closest === 'function') {
    if (el.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]')) {
      return true;
    }
  }
  return false;
}

/**
 * Parse a shortcut combo string such as "mod+k", "mod+shift+i", "alt+2", "/", "?", or "c".
 */
export function parseKeyCombo(combo, isMac = detectMac()) {
  const raw = String(combo || '').trim();
  const parsed = {
    raw,
    ctrl: false,
    meta: false,
    alt: false,
    shift: false,
    key: '',
    isSingleKey: true,
  };
  if (!raw) return parsed;

  // Handle literal "+" key cleanly (e.g. "+" or "mod++")
  const tokens = [];
  if (raw === '+') {
    tokens.push('+');
  } else {
    let buf = '';
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (ch === '+' && buf) {
        tokens.push(buf);
        buf = '';
      } else {
        buf += ch;
      }
    }
    if (buf) tokens.push(buf);
  }

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i].trim().toLowerCase();
    const isLast = i === tokens.length - 1;
    if (!isLast) {
      if (t === 'mod') {
        if (isMac) parsed.meta = true;
        else parsed.ctrl = true;
        continue;
      }
      if (t === 'ctrl' || t === 'control') {
        parsed.ctrl = true;
        continue;
      }
      if (t === 'meta' || t === 'cmd' || t === 'command') {
        parsed.meta = true;
        continue;
      }
      if (t === 'alt' || t === 'opt' || t === 'option') {
        parsed.alt = true;
        continue;
      }
      if (t === 'shift') {
        parsed.shift = true;
        continue;
      }
    }
    parsed.key = KEY_ALIASES[t] ?? t;
  }

  parsed.isSingleKey = !parsed.ctrl && !parsed.meta && !parsed.alt;
  return parsed;
}

/**
 * Format a shortcut combo for human display (e.g. "Ctrl+Shift+I" or "⌘⇧I").
 */
export function formatKeyCombo(combo, isMac = detectMac()) {
  const p = parseKeyCombo(combo, isMac);
  if (!p.key) return String(combo || '');
  const keyDisp =
    p.key === ' '
      ? 'Space'
      : p.key === 'escape'
        ? 'Esc'
        : p.key.length === 1
          ? p.key.toUpperCase()
          : p.key[0].toUpperCase() + p.key.slice(1);

  if (isMac) {
    const mods = [];
    if (p.ctrl) mods.push('⌃');
    if (p.alt) mods.push('⌥');
    if (p.shift) mods.push('⇧');
    if (p.meta) mods.push('⌘');
    return `${mods.join('')}${keyDisp}`;
  }
  const mods = [];
  if (p.ctrl) mods.push('Ctrl');
  if (p.alt) mods.push('Alt');
  if (p.shift) mods.push('Shift');
  if (p.meta) mods.push('Meta');
  mods.push(keyDisp);
  return mods.join('+');
}

function matchesParsed(event, parsed) {
  if (!event || !parsed.key) return false;
  if (Boolean(event.ctrlKey) !== parsed.ctrl) return false;
  if (Boolean(event.metaKey) !== parsed.meta) return false;
  if (Boolean(event.altKey) !== parsed.alt) return false;

  if (parsed.shift) {
    if (!event.shiftKey) return false;
  } else if (!SHIFT_PRODUCED_SYMBOLS.has(parsed.key) && event.shiftKey) {
    return false;
  }

  const rawKey = String(event.key || '');
  const evKey = KEY_ALIASES[rawKey.toLowerCase()] ?? rawKey.toLowerCase();
  if (evKey === parsed.key) return true;

  // Handle Alt+Digit on macOS where Option+1..9 emits dead/symbol characters
  const code = String(event.code || '');
  if (parsed.alt && /^[0-9]$/.test(parsed.key) && code === `Digit${parsed.key}`) {
    return true;
  }
  return false;
}

/**
 * Create a declarative keybinding registry.
 * Each binding: { id, combo, label, category, when, run, allowInInput }
 * Returns { attach, detach, listBindings, handleKeydown }.
 */
export function createKeyRegistry(bindings = [], options = {}) {
  const isMac = typeof options.isMac === 'boolean' ? options.isMac : detectMac();
  const defaultTarget = options.target ?? (typeof document !== 'undefined' ? document : null);

  const normalized = (Array.isArray(bindings) ? bindings : [])
    .filter((b) => b && b.combo && typeof b.run === 'function')
    .map((b, idx) => {
      const combos = Array.isArray(b.combo) ? b.combo : [b.combo];
      const parsedCombos = combos.map((c) => parseKeyCombo(c, isMac)).filter((p) => p.key);
      return {
        id: String(b.id || `key_${idx}`),
        combo: combos[0],
        combos,
        parsedCombos,
        label: String(b.label || b.id || combos[0]),
        category: String(b.category || 'General'),
        when: b.when,
        run: b.run,
        allowInInput: b.allowInInput,
      };
    })
    .filter((b) => b.parsedCombos.length > 0);

  let attachedTarget = null;

  function handleKeydown(event) {
    if (!event || event.defaultPrevented || event.isComposing) return false;
    const inInput = isEditableElement(event.target);

    for (const binding of normalized) {
      const matched = binding.parsedCombos.find((p) => matchesParsed(event, p));
      if (!matched) continue;

      // Suppress single-key shortcuts inside inputs unless allowInInput: true;
      // also honor explicit allowInInput: false on modifier combos.
      if (inInput) {
        if (matched.isSingleKey && binding.allowInInput !== true) continue;
        if (!matched.isSingleKey && binding.allowInInput === false) continue;
      }

      if (typeof binding.when === 'function') {
        try {
          if (!binding.when(event)) continue;
        } catch {
          continue;
        }
      } else if (binding.when === false) {
        continue;
      }

      if (typeof event.preventDefault === 'function') event.preventDefault();
      binding.run(event);
      return true;
    }
    return false;
  }

  function attach(target = defaultTarget) {
    const el = target || defaultTarget;
    if (!el || typeof el.addEventListener !== 'function') return;
    if (attachedTarget === el) return;
    detach();
    el.addEventListener('keydown', handleKeydown);
    attachedTarget = el;
  }

  function detach() {
    if (attachedTarget && typeof attachedTarget.removeEventListener === 'function') {
      attachedTarget.removeEventListener('keydown', handleKeydown);
    }
    attachedTarget = null;
  }

  function listBindings() {
    return normalized.map((b) => ({
      id: b.id,
      combo: b.combo,
      displayCombo: formatKeyCombo(b.combo, isMac),
      label: b.label,
      category: b.category,
      allowInInput: Boolean(b.allowInInput),
    }));
  }

  return { attach, detach, listBindings, handleKeydown };
}
