// Procedural Web Audio API micro-chimes for Agent Hub v2.0.
// Zero external audio files, strict CSP compliant, safely no-ops if muted or unavailable.

export const SOUND_STORAGE_KEY = 'ahub_sound';

let sharedCtx = null;
const lastPlayedByKind = new Map();
const MIN_CUE_INTERVAL_MS = 140;

function getAudioContext() {
  if (typeof globalThis === 'undefined') return null;
  const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (typeof Ctor !== 'function') return null;
  try {
    if (!sharedCtx) sharedCtx = new Ctor();
    if (sharedCtx.state === 'suspended' && typeof sharedCtx.resume === 'function') {
      sharedCtx.resume().catch(() => {});
    }
    return sharedCtx;
  } catch {
    return null;
  }
}

/**
 * Return true when opt-in procedural audio cues are enabled.
 */
export function isSoundEnabled(storage = globalThis.localStorage) {
  if (!storage || typeof storage.getItem !== 'function') return false;
  try {
    return storage.getItem(SOUND_STORAGE_KEY) === 'on';
  } catch {
    return false;
  }
}

/**
 * Persist opt-in procedural audio cue preference ('on' | 'off').
 */
export function setSoundEnabled(enabled, storage = globalThis.localStorage) {
  const next = Boolean(enabled);
  if (storage && typeof storage.setItem === 'function') {
    try {
      storage.setItem(SOUND_STORAGE_KEY, next ? 'on' : 'off');
    } catch {
      /* ignore storage quota / private-mode errors */
    }
  }
  return next;
}

const CUE_PATTERNS = {
  // Crisp warm rising fifth for @mentions and wakeups
  mention: [
    { freq: 880, offset: 0, dur: 0.085, gain: 0.045, type: 'sine' },
    { freq: 1318.51, offset: 0.075, dur: 0.12, gain: 0.04, type: 'triangle' },
  ],
  // Attentive ascending triad bell for pending Proposal gates / approvals
  proposal: [
    { freq: 523.25, offset: 0, dur: 0.09, gain: 0.045, type: 'triangle' },
    { freq: 659.25, offset: 0.08, dur: 0.09, gain: 0.045, type: 'triangle' },
    { freq: 783.99, offset: 0.16, dur: 0.16, gain: 0.04, type: 'sine' },
  ],
  // Soft clean confirmation interval for completed turns/handoffs
  done: [
    { freq: 783.99, offset: 0, dur: 0.075, gain: 0.038, type: 'sine' },
    { freq: 1046.5, offset: 0.07, dur: 0.11, gain: 0.036, type: 'sine' },
  ],
  // Distinct two-pulse amber cadence for alerts / blocked scopes / errors
  alert: [
    { freq: 698.46, offset: 0, dur: 0.09, gain: 0.05, type: 'triangle' },
    { freq: 587.33, offset: 0.105, dur: 0.13, gain: 0.045, type: 'triangle' },
  ],
};

/**
 * Play a subtle procedural oscillator micro-chime.
 * Supported kinds: 'mention' | 'proposal' | 'done' | 'alert'.
 */
export function playCue(kind = 'mention', { storage = globalThis.localStorage, force = false } = {}) {
  if (!force && !isSoundEnabled(storage)) return false;

  const key = Object.prototype.hasOwnProperty.call(CUE_PATTERNS, kind) ? kind : 'mention';
  const nowMs = Date.now();
  const prevMs = lastPlayedByKind.get(key) || 0;
  if (nowMs - prevMs < MIN_CUE_INTERVAL_MS) return false;

  const ctx = getAudioContext();
  if (!ctx || typeof ctx.createOscillator !== 'function' || typeof ctx.createGain !== 'function') {
    return false;
  }

  try {
    const startBase = Number(ctx.currentTime || 0) + 0.005;
    const notes = CUE_PATTERNS[key];
    for (const note of notes) {
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      const t0 = startBase + note.offset;
      const t1 = t0 + note.dur;

      osc.type = note.type;
      osc.frequency.setValueAtTime(note.freq, t0);

      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(note.gain, t0 + 0.012);
      env.gain.exponentialRampToValueAtTime(0.0001, t1);

      osc.connect(env);
      env.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t1 + 0.015);
    }
    lastPlayedByKind.set(key, nowMs);
    return true;
  } catch {
    return false;
  }
}
