// Zero-dependency @file Workspace Fuzzy Search, Slash Skills Loader, Pure-JS 5-Field Cron Matcher,
// and Automations + Deterministic Local Hooks Engine (Node >=22.13.0 built-ins only).

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execGit } from './git.mjs';
import { buildChildEnv, killTree, resolveCommand } from './runners/env.mjs';
import { protectedReason } from './runners/protected.mjs';
import { redactSecrets } from './runners/schema.mjs';
import { destructiveTerminalReason } from './terminal.mjs';

const IS_WIN = process.platform === 'win32';
const FILE_CACHE_TTL_MS = 15_000;
const FILE_CACHE_MAX_ENTRIES = 64;
const MAX_INDEXED_FILES = 15_000;
const MAX_WALK_DEPTH = 16;

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'target',
  'dist',
  '.next',
  'build',
  '.agent-hub-worktrees',
  '.venv',
  'venv',
  '__pycache__',
  'coverage',
  '.cache',
]);

// ---------------- 1. @file Workspace Search with TTL Cache & Fuzzy Scorer ----------------

const workspaceFileCache = new Map(); // normCwd -> { at, files, source }

function normCwdKey(cwd) {
  const abs = path.resolve(String(cwd || process.cwd()));
  const trimmed = path.normalize(abs).replace(/[\\/]+$/, (m) => (m.length > 1 && !/^[A-Za-z]:\\$/.test(abs) ? '' : m));
  return IS_WIN ? trimmed.toLowerCase() : trimmed;
}

export function invalidateFileCache(cwd = '') {
  if (!cwd || !String(cwd).trim()) {
    workspaceFileCache.clear();
    return;
  }
  const key = normCwdKey(cwd);
  workspaceFileCache.delete(key);
  const prefix = key.endsWith(path.sep) ? key : `${key}${path.sep}`;
  for (const existingKey of [...workspaceFileCache.keys()]) {
    if (existingKey.startsWith(prefix)) {
      workspaceFileCache.delete(existingKey);
    }
  }
}

async function walkWorkspaceFilesBounded(rootDir) {
  const files = [];
  const queue = [{ abs: rootDir, rel: '', depth: 0 }];

  while (queue.length > 0 && files.length < MAX_INDEXED_FILES) {
    const cur = queue.shift();
    if (cur.depth > MAX_WALK_DEPTH) continue;
    let entries;
    try {
      entries = await fsp.readdir(cur.abs, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (files.length >= MAX_INDEXED_FILES) break;
      const name = entry.name;
      if (!name || name === '.' || name === '..') continue;
      if (entry.isSymbolicLink()) continue;
      const relPosix = cur.rel ? `${cur.rel}/${name}` : name;
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(name)) continue;
        queue.push({ abs: path.join(cur.abs, name), rel: relPosix, depth: cur.depth + 1 });
      } else if (entry.isFile()) {
        files.push(relPosix);
      }
    }
  }
  return files;
}

async function scanWorkspaceFiles(resolvedCwd, env = process.env) {
  const gitRes = await execGit(['ls-files', '--cached', '--others', '--exclude-standard', '-z'], resolvedCwd, {
    env,
    timeout: 10_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (gitRes.ok) {
    const seen = new Set();
    const out = [];
    for (const raw of gitRes.stdout.split('\0')) {
      if (!raw) continue;
      const normalized = raw.replace(/\\/g, '/');
      if (seen.has(normalized)) continue;
      seen.add(normalized);
      out.push(normalized);
      if (out.length >= MAX_INDEXED_FILES) break;
    }
    return { files: out, source: 'git' };
  }
  const walked = await walkWorkspaceFilesBounded(resolvedCwd);
  return { files: walked, source: 'fs' };
}

function subsequenceScore(target, query) {
  let ti = 0;
  let qi = 0;
  let score = 0;
  let consecutive = 0;
  let firstMatchIdx = -1;

  while (ti < target.length && qi < query.length) {
    if (target[ti] === query[qi]) {
      if (firstMatchIdx === -1) firstMatchIdx = ti;
      consecutive += 1;
      score += 10 + consecutive * 6;
      // Boundary bonus at start or after separator
      if (ti === 0 || '/\\._- '.includes(target[ti - 1])) {
        score += 14;
      }
      qi += 1;
    } else {
      consecutive = 0;
    }
    ti += 1;
  }

  if (qi < query.length) return 0;
  // Prefer compact matches near the start
  score -= Math.min(40, firstMatchIdx);
  score -= Math.min(30, Math.floor((target.length - query.length) / 4));
  return Math.max(1, score);
}

/**
 * Fast subsequence fuzzy scorer prioritizing exact/prefix basename matches over deep path matches.
 */
export function fuzzyScorePath(filePath, rawQuery) {
  const q = String(rawQuery || '').trim().toLowerCase().replace(/\\/g, '/');
  if (!q) return 1;
  const p = String(filePath || '').toLowerCase().replace(/\\/g, '/');
  if (!p) return 0;
  const slashIdx = p.lastIndexOf('/');
  const base = slashIdx === -1 ? p : p.slice(slashIdx + 1);
  const depthPenalty = (p.match(/\//g) || []).length * 2;

  if (p === q) return 2000;
  if (base === q) return 1600 - depthPenalty;
  if (base.startsWith(q)) return 1200 - Math.min(80, base.length - q.length) - depthPenalty;
  if (p.startsWith(q)) return 950 - Math.min(80, p.length - q.length);

  const baseIdx = base.indexOf(q);
  if (baseIdx !== -1) {
    return 750 - baseIdx * 3 - Math.min(60, base.length - q.length) - depthPenalty;
  }
  const pathIdx = p.indexOf(q);
  if (pathIdx !== -1) {
    return 520 - Math.min(120, pathIdx) - depthPenalty;
  }

  const baseSub = subsequenceScore(base, q);
  if (baseSub > 0) {
    return 300 + baseSub - depthPenalty;
  }
  const pathSub = subsequenceScore(p, q);
  if (pathSub > 0) {
    return 100 + pathSub - depthPenalty;
  }
  return 0;
}

/**
 * List and fuzzy-search workspace files using a per-cwd 15s TTL cache backed by
 * `git ls-files --cached --others --exclude-standard -z` (with bounded async fs fallback).
 */
export async function listWorkspaceFiles(
  cwd,
  query = '',
  limit = 30,
  { env = process.env, ttlMs = FILE_CACHE_TTL_MS } = {},
) {
  const resolvedCwd = path.resolve(String(cwd || process.cwd()));
  try {
    const st = await fsp.stat(resolvedCwd);
    if (!st.isDirectory()) {
      return { ok: false, cwd: resolvedCwd, query: String(query || ''), total: 0, cached: false, files: [] };
    }
  } catch {
    return { ok: false, cwd: resolvedCwd, query: String(query || ''), total: 0, cached: false, files: [] };
  }

  const key = normCwdKey(resolvedCwd);
  const now = Date.now();
  let entry = workspaceFileCache.get(key);
  let cached = false;

  if (entry && now - entry.at < ttlMs) {
    cached = true;
  } else {
    const scanned = await scanWorkspaceFiles(resolvedCwd, env);
    entry = { at: now, files: scanned.files, source: scanned.source };
    workspaceFileCache.set(key, entry);
    if (workspaceFileCache.size > FILE_CACHE_MAX_ENTRIES) {
      const oldestKey = workspaceFileCache.keys().next().value;
      if (oldestKey !== undefined) workspaceFileCache.delete(oldestKey);
    }
  }

  const maxResults = Math.max(1, Math.min(200, Number(limit) || 30));
  const cleanQuery = String(query || '').trim();
  const toResultItem = (relPath, score) => {
    const idx = relPath.lastIndexOf('/');
    return {
      path: relPath,
      name: idx === -1 ? relPath : relPath.slice(idx + 1),
      dir: idx === -1 ? '' : relPath.slice(0, idx),
      score,
    };
  };

  if (!cleanQuery) {
    const slice = entry.files.slice(0, maxResults).map((p) => toResultItem(p, 1));
    return {
      ok: true,
      cwd: resolvedCwd,
      query: '',
      total: entry.files.length,
      cached,
      source: entry.source,
      files: slice,
    };
  }

  const scored = [];
  for (const relPath of entry.files) {
    const score = fuzzyScorePath(relPath, cleanQuery);
    if (score > 0) {
      scored.push({ relPath, score });
    }
  }
  scored.sort((a, b) => b.score - a.score || a.relPath.length - b.relPath.length || a.relPath.localeCompare(b.relPath));

  return {
    ok: true,
    cwd: resolvedCwd,
    query: cleanQuery,
    total: entry.files.length,
    cached,
    source: entry.source,
    files: scored.slice(0, maxResults).map((s) => toResultItem(s.relPath, s.score)),
  };
}

// ---------------- 2. Custom Slash Skills & Prompt Template Loader ----------------

export function parseFrontmatter(rawContent) {
  const text = String(rawContent || '').replace(/\r\n/g, '\n');
  const m = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text);
  if (!m) {
    return { meta: {}, body: text.trim() };
  }
  const meta = {};
  for (const line of m[1].split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const colon = trimmed.indexOf(':');
    if (colon <= 0) continue;
    const key = trimmed.slice(0, colon).trim().toLowerCase();
    let val = trimmed.slice(colon + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    meta[key] = val;
  }
  const body = text.slice(m[0].length).trim();
  return { meta, body };
}

function firstLineDescription(body) {
  for (const line of String(body || '').split('\n')) {
    const cleaned = line.replace(/^#+\s*/, '').trim();
    if (cleaned) return cleaned.slice(0, 160);
  }
  return '';
}

function normalizeSkillId(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/^\/+/, '')
    .replace(/[^a-z0-9:._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

async function readTextFileWithinLimit(filePath, maxBytes) {
  let fh;
  try {
    fh = await fsp.open(filePath, 'r');
    const st = await fh.stat();
    if (!st.isFile() || st.size > maxBytes) return null;
    return await fh.readFile({ encoding: 'utf8' });
  } finally {
    await fh?.close().catch(() => {});
  }
}

async function scanMarkdownCommandsDir(dirPath, source, prefix = '', depth = 0) {
  if (depth > 2) return [];
  let entries;
  try {
    entries = await fsp.readdir(dirPath, { withFileTypes: true });
  } catch {
    return [];
  }
  const results = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      const subPrefix = prefix ? `${prefix}:${entry.name}` : entry.name;
      const nested = await scanMarkdownCommandsDir(full, source, subPrefix, depth + 1);
      results.push(...nested);
    } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
      try {
        const content = await readTextFileWithinLimit(full, 128 * 1024);
        if (content === null) continue;
        const { meta, body } = parseFrontmatter(content);
        const stem = entry.name.replace(/\.md$/i, '');
        const fallbackName = prefix ? `${prefix}:${stem}` : stem;
        const name = String(meta.name || fallbackName).trim();
        const id = normalizeSkillId(meta.id || name || fallbackName);
        if (!id || !body) continue;
        results.push({
          id,
          name,
          description: String(meta.description || firstLineDescription(body)).trim().slice(0, 200),
          prompt: body,
          source,
          agent: String(meta.agent || '').trim(),
          mode: String(meta.mode || '').trim(),
        });
      } catch {
        /* ignore unreadable skill file */
      }
    }
  }
  return results;
}

async function scanSkillsSubdirs(skillsRoot, source) {
  let entries;
  try {
    entries = await fsp.readdir(skillsRoot, { withFileTypes: true });
  } catch {
    return [];
  }
  const results = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
    const skillFile = path.join(skillsRoot, entry.name, 'SKILL.md');
    try {
      const content = await readTextFileWithinLimit(skillFile, 256 * 1024);
      if (content === null) continue;
      const { meta, body } = parseFrontmatter(content);
      const name = String(meta.name || entry.name).trim();
      const id = normalizeSkillId(meta.id || name || entry.name);
      if (!id || !body) continue;
      results.push({
        id,
        name,
        description: String(meta.description || firstLineDescription(body)).trim().slice(0, 200),
        prompt: body,
        source,
        agent: String(meta.agent || '').trim(),
        mode: String(meta.mode || '').trim(),
      });
    } catch {
      /* missing SKILL.md */
    }
  }
  return results;
}

/**
 * Load and merge workspace/user markdown slash commands, SKILL.md files (including optional
 * read-only portability from ~/.hermes/skills and ~/.agents/skills), and extra SQLite recipes.
 */
export async function loadWorkspaceSkills(
  cwd,
  extraRecipes = [],
  { homeDir = os.homedir(), includeExternalSkills = true } = {},
) {
  const resolvedCwd = cwd && String(cwd).trim() ? path.resolve(String(cwd).trim()) : '';
  const resolvedHome = homeDir && String(homeDir).trim() ? path.resolve(String(homeDir).trim()) : '';

  const [wsHubCmds, wsSkills, wsClaudeCmds, userHubCmds, hermesSkills, agentsSkills] = await Promise.all([
    resolvedCwd ? scanMarkdownCommandsDir(path.join(resolvedCwd, '.agent-hub', 'commands'), 'workspace-hub') : [],
    resolvedCwd ? scanSkillsSubdirs(path.join(resolvedCwd, '.agent-hub', 'skills'), 'workspace-skill') : [],
    resolvedCwd ? scanMarkdownCommandsDir(path.join(resolvedCwd, '.claude', 'commands'), 'workspace-claude') : [],
    resolvedHome ? scanMarkdownCommandsDir(path.join(resolvedHome, '.agent-hub', 'commands'), 'user-hub') : [],
    includeExternalSkills && resolvedHome
      ? scanSkillsSubdirs(path.join(resolvedHome, '.hermes', 'skills'), 'hermes-skill')
      : [],
    includeExternalSkills && resolvedHome
      ? scanSkillsSubdirs(path.join(resolvedHome, '.agents', 'skills'), 'agents-skill')
      : [],
  ]);

  const normalizedExtras = [];
  for (const r of Array.isArray(extraRecipes) ? extraRecipes : []) {
    if (!r || typeof r !== 'object') continue;
    const name = String(r.name || r.id || '').trim();
    const prompt = String(r.prompt || r.template || r.body || '').trim();
    const id = normalizeSkillId(r.id || name);
    if (!id || !prompt) continue;
    normalizedExtras.push({
      id,
      name: name || id,
      description: String(r.description || firstLineDescription(prompt)).trim().slice(0, 200),
      prompt,
      source: String(r.source || 'recipe').trim(),
      agent: String(r.agent || '').trim(),
      mode: String(r.mode || '').trim(),
    });
  }

  const seen = new Set();
  const merged = [];
  for (const bucket of [wsHubCmds, wsSkills, wsClaudeCmds, userHubCmds, hermesSkills, agentsSkills, normalizedExtras]) {
    for (const item of bucket) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      merged.push(item);
    }
  }

  return merged;
}

const SAFE_SKILL_SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

function formatYamlValue(val) {
  const s = String(val || '').replace(/[\r\n]+/g, ' ').trim();
  if (!s) return '';
  if (/[:#"'[\]{},&*?|>!%@`]/.test(s)) {
    return JSON.stringify(s);
  }
  return s;
}

/**
 * Persist an agentskills.io-compatible skill (`<cwd>/.agent-hub/skills/<slug>/SKILL.md`)
 * or slash command (`<cwd>/.agent-hub/commands/<slug>.md`) safely inside `cwd`.
 */
export async function saveWorkspaceSkill(
  cwd,
  { id = '', name = '', description = '', prompt = '', agent = '', mode = '', kind = 'skill' } = {},
) {
  const resolvedCwd = path.resolve(String(cwd || ''));
  const st = await fsp.stat(resolvedCwd).catch(() => null);
  if (!st?.isDirectory()) {
    const err = new Error(`Workspace directory does not exist: ${resolvedCwd}`);
    err.status = 400;
    throw err;
  }
  const slug = normalizeSkillId(id || name).replace(/:/g, '-');
  if (!SAFE_SKILL_SLUG_RE.test(slug) || slug.includes('..')) {
    const err = new Error('Skill slug must match /^[a-z0-9][a-z0-9._-]{0,63}$/ without ".."');
    err.status = 400;
    throw err;
  }
  const body = String(prompt || '').trim();
  if (!body || body.length > 128 * 1024) {
    const err = new Error('Skill prompt is required (<= 128 KB)');
    err.status = 400;
    throw err;
  }

  const cleanKind = kind === 'command' ? 'command' : 'skill';
  const cleanName = String(name || slug).trim().slice(0, 80);
  const cleanDesc = String(description || firstLineDescription(body)).trim().slice(0, 200);
  const cleanAgent = String(agent || '').trim().slice(0, 48);
  const cleanMode = String(mode || '').trim().slice(0, 32);

  const fmLines = ['---', `name: ${formatYamlValue(cleanName)}`];
  if (cleanDesc) fmLines.push(`description: ${formatYamlValue(cleanDesc)}`);
  if (cleanAgent) fmLines.push(`agent: ${formatYamlValue(cleanAgent)}`);
  if (cleanMode) fmLines.push(`mode: ${formatYamlValue(cleanMode)}`);
  fmLines.push('---', '', body, '');

  const filePath =
    cleanKind === 'command'
      ? path.join(resolvedCwd, '.agent-hub', 'commands', `${slug}.md`)
      : path.join(resolvedCwd, '.agent-hub', 'skills', slug, 'SKILL.md');

  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  await fsp.writeFile(filePath, fmLines.join('\n'), 'utf8');

  return {
    ok: true,
    skill: {
      id: slug,
      name: cleanName,
      description: cleanDesc,
      prompt: body,
      source: cleanKind === 'command' ? 'workspace-hub' : 'workspace-skill',
      agent: cleanAgent,
      mode: cleanMode,
    },
    filePath,
  };
}

export async function deleteWorkspaceSkill(cwd, rawId) {
  const resolvedCwd = path.resolve(String(cwd || ''));
  const slug = normalizeSkillId(rawId).replace(/:/g, '-');
  if (!SAFE_SKILL_SLUG_RE.test(slug) || slug.includes('..')) {
    const err = new Error('Invalid skill id');
    err.status = 400;
    throw err;
  }
  const cmdFile = path.join(resolvedCwd, '.agent-hub', 'commands', `${slug}.md`);
  const skillDir = path.join(resolvedCwd, '.agent-hub', 'skills', slug);
  let deleted = false;
  if (await fsp.access(cmdFile).then(() => true).catch(() => false)) {
    await fsp.rm(cmdFile, { force: true });
    deleted = true;
  }
  if (await fsp.access(path.join(skillDir, 'SKILL.md')).then(() => true).catch(() => false)) {
    await fsp.rm(skillDir, { recursive: true, force: true });
    deleted = true;
  }
  return { ok: true, id: slug, deleted };
}

function splitSkillArgs(argsText) {
  const s = String(argsText || '').trim();
  if (!s) return [];
  const args = [];
  let cur = '';
  let quote = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < s.length && (s[i + 1] === '"' || s[i + 1] === '\\')) {
        cur += s[++i];
      } else if (ch === quote) {
        quote = '';
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur.length > 0) {
        args.push(cur);
        cur = '';
      }
    } else {
      cur += ch;
    }
  }
  if (cur.length > 0) args.push(cur);
  return args;
}

/**
 * Expand `$ARGUMENTS` and positional `$1`..`$9` placeholders in a skill prompt template in a single pass.
 */
export function expandSkillPrompt(template, argsText = '', { appendUnusedArgs = false } = {}) {
  const tpl = String(template ?? '');
  const trimmedArgs = String(argsText ?? '').trim();
  const positional = splitSkillArgs(trimmedArgs);
  let matchedPlaceholder = false;

  const expanded = tpl.replace(/\$ARGUMENTS|\$([1-9])(?!\d)/g, (token, digit) => {
    matchedPlaceholder = true;
    if (token === '$ARGUMENTS') return trimmedArgs;
    const idx = Number(digit) - 1;
    return positional[idx] ?? '';
  });

  if (appendUnusedArgs && !matchedPlaceholder && trimmedArgs) {
    return `${expanded}\n\n${trimmedArgs}`;
  }
  return expanded;
}

// ---------------- 3. Pure-JS 5-Field Cron Matcher ----------------

const CRON_SHORTCUTS = Object.freeze({
  '@yearly': '0 0 1 1 *',
  '@annually': '0 0 1 1 *',
  '@monthly': '0 0 1 * *',
  '@weekly': '0 0 * * 0',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@hourly': '0 * * * *',
});

const MONTH_NAMES = Object.freeze({
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
});

const DOW_NAMES = Object.freeze({
  sun: 0,
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
});

function parseCronAtom(raw, min, max, names, isDow) {
  const clean = String(raw || '').trim().toLowerCase();
  if (!clean) return null;
  if (names && Object.prototype.hasOwnProperty.call(names, clean)) {
    return names[clean];
  }
  if (!/^\d+$/.test(clean)) return null;
  let num = Number.parseInt(clean, 10);
  if (isDow && num === 7) num = 0;
  if (num < min || num > max) return null;
  return num;
}

function parseCronField(fieldStr, min, max, names = null, isDow = false) {
  const raw = String(fieldStr || '').trim();
  if (!raw) return null;
  const wildcard = raw === '*';
  const values = new Set();

  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) return null;
    const slashParts = trimmed.split('/');
    if (slashParts.length > 2) return null;
    const base = slashParts[0];
    let step = 1;
    if (slashParts.length === 2) {
      if (!/^\d+$/.test(slashParts[1])) return null;
      step = Number.parseInt(slashParts[1], 10);
      if (step <= 0) return null;
    }

    if (base === '*') {
      for (let v = min; v <= max; v += step) {
        values.add(isDow && v === 7 ? 0 : v);
      }
      continue;
    }

    if (base.includes('-')) {
      const bounds = base.split('-');
      if (bounds.length !== 2) return null;
      // Handle e.g. 5-7 for dow (Fri-Sun) before mapping 7->0
      const startRaw = bounds[0].trim().toLowerCase();
      const endRaw = bounds[1].trim().toLowerCase();
      const start = names && Object.prototype.hasOwnProperty.call(names, startRaw)
        ? names[startRaw]
        : /^\d+$/.test(startRaw)
          ? Number.parseInt(startRaw, 10)
          : null;
      const end = names && Object.prototype.hasOwnProperty.call(names, endRaw)
        ? names[endRaw]
        : /^\d+$/.test(endRaw)
          ? Number.parseInt(endRaw, 10)
          : null;
      const maxAllowed = isDow ? 7 : max;
      if (start === null || end === null || start < min || end > maxAllowed || start > end) {
        return null;
      }
      for (let v = start; v <= end; v += step) {
        values.add(isDow && v === 7 ? 0 : v);
      }
      continue;
    }

    const single = parseCronAtom(base, min, max, names, isDow);
    if (single === null) return null;
    if (slashParts.length === 2) {
      for (let v = single; v <= max; v += step) {
        values.add(isDow && v === 7 ? 0 : v);
      }
    } else {
      values.add(single);
    }
  }

  return values.size > 0 ? { wildcard, values } : null;
}

function parseCronExpression(expr) {
  let raw = String(expr ?? '').trim();
  if (!raw) return null;
  const lower = raw.toLowerCase();
  if (CRON_SHORTCUTS[lower]) {
    raw = CRON_SHORTCUTS[lower];
  }
  const fields = raw.split(/\s+/);
  if (fields.length !== 5) return null;

  const minute = parseCronField(fields[0], 0, 59, null, false);
  const hour = parseCronField(fields[1], 0, 23, null, false);
  const dom = parseCronField(fields[2], 1, 31, null, false);
  const month = parseCronField(fields[3], 1, 12, MONTH_NAMES, false);
  const dow = parseCronField(fields[4], 0, 6, DOW_NAMES, true);
  if (!minute || !hour || !dom || !month || !dow) return null;
  return { minute, hour, dom, month, dow };
}

export function validateCron(expr) {
  const parsed = parseCronExpression(expr);
  if (!parsed) {
    return { ok: false, error: `Invalid cron expression: '${String(expr ?? '')}'` };
  }
  return { ok: true };
}

/**
 * Pure-JS 5-field cron matcher (`min hour dom mon dow` + `@hourly`, `@daily`, `@weekly`, `@monthly`, `@yearly`).
 */
export function matchesCron(expr, date = new Date(), { utc = false } = {}) {
  const parsed = parseCronExpression(expr);
  if (!parsed) return false;
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return false;

  const min = utc ? d.getUTCMinutes() : d.getMinutes();
  const hr = utc ? d.getUTCHours() : d.getHours();
  const day = utc ? d.getUTCDate() : d.getDate();
  const mon = (utc ? d.getUTCMonth() : d.getMonth()) + 1;
  const weekday = utc ? d.getUTCDay() : d.getDay();

  if (!parsed.minute.values.has(min)) return false;
  if (!parsed.hour.values.has(hr)) return false;
  if (!parsed.month.values.has(mon)) return false;

  const domMatch = parsed.dom.values.has(day);
  const dowMatch = parsed.dow.values.has(weekday);
  if (!parsed.dom.wildcard && !parsed.dow.wildcard) {
    return domMatch || dowMatch;
  }
  return domMatch && dowMatch;
}

// ---------------- 4. Glob Matching & Automation + Hooks Engine ----------------

function pathHasIgnoredSegment(relPosix) {
  for (const seg of String(relPosix || '').split('/')) {
    if (IGNORED_DIRS.has(seg)) return true;
  }
  return false;
}

function globToRegExp(glob) {
  let s = String(glob || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  let out = '^';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '*') {
      if (s[i + 1] === '*') {
        if (s[i + 2] === '/') {
          out += '(?:.*/)?';
          i += 2;
        } else {
          out += '.*';
          i += 1;
        }
      } else {
        out += '[^/]*';
      }
    } else if (ch === '?') {
      out += '[^/]';
    } else if ('.+^${}()|[]\\'.includes(ch)) {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
  }
  out += '$';
  return new RegExp(out, IS_WIN ? 'i' : '');
}

export function matchesWatchGlob(relPath, globSpec) {
  const target = String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!target || pathHasIgnoredSegment(target)) return false;
  const patterns = Array.isArray(globSpec)
    ? globSpec
    : String(globSpec || '**/*')
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);
  if (!patterns.length) return true;

  for (const pat of patterns) {
    const cleanPat = String(pat || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
    if (!cleanPat || cleanPat === '**' || cleanPat === '**/*') return true;
    try {
      if (typeof path.posix.matchesGlob === 'function' && path.posix.matchesGlob(target, cleanPat)) {
        return true;
      }
    } catch {
      /* fall back to regex */
    }
    if (globToRegExp(cleanPat).test(target)) return true;
  }
  return false;
}

function normalizeAutomation(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || '').trim();
  if (!id) return null;
  const triggerKind = String(raw.trigger_kind || raw.triggerKind || raw.type || 'manual')
    .trim()
    .toLowerCase();
  const actionKind = String(
    raw.action_kind || raw.actionKind || (raw.command && !raw.prompt ? 'command' : 'agent'),
  )
    .trim()
    .toLowerCase();

  return {
    raw,
    id,
    name: String(raw.name || id).trim(),
    enabled: raw.enabled !== false && raw.enabled !== 0,
    triggerKind,
    cronExpr: String(raw.cron_expr || raw.cronExpr || raw.schedule || '').trim(),
    watchCwd: String(raw.watch_cwd || raw.watchCwd || raw.cwd || '').trim(),
    watchGlob: raw.watch_glob || raw.watchGlob || raw.glob || '**/*',
    debounceMs: Math.max(50, Math.min(60_000, Number(raw.debounce_ms ?? raw.debounceMs) || 400)),
    cooldownMs: Math.max(0, Math.min(3_600_000, Number(raw.cooldown_ms ?? raw.cooldownMs ?? 5000))),
    hookEvent: String(raw.hook_event || raw.hookEvent || raw.event || '').trim(),
    actionKind,
    prompt: String(raw.prompt || '').trim(),
    command: String(raw.command || '').trim(),
    cwd: String(raw.cwd || raw.watch_cwd || raw.watchCwd || '').trim(),
    agent: String(raw.agent || '').trim(),
    channel: String(raw.channel || '').trim(),
    workspaceId: String(raw.workspace_id || raw.workspaceId || '').trim(),
    maxRetries: Math.max(0, Math.min(5, Number(raw.max_retries ?? raw.maxRetries) || 0)),
    timeoutMs: Math.max(100, Math.min(300_000, Number(raw.timeout_ms ?? raw.timeoutMs) || 60_000)),
  };
}

const ALLOWED_HOOK_POSIX_SHELLS = Object.freeze(['/bin/sh', '/bin/bash', '/bin/zsh']);

function spawnDirectHookProcess(file, args, { cwd, env }) {
  return spawn(file, args, {
    cwd,
    env,
    shell: false,
    windowsHide: true,
    detached: !IS_WIN,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function resolveAllowedHookPosixShell() {
  for (const shellPath of ALLOWED_HOOK_POSIX_SHELLS) {
    try {
      fs.accessSync(shellPath, fs.constants.X_OK);
      return shellPath;
    } catch {
      /* try next static shell */
    }
  }
  return ALLOWED_HOOK_POSIX_SHELLS[0];
}

function spawnShellHookProcess(cmdStr, { cwd, env }) {
  if (IS_WIN) {
    const child = spawn('cmd.exe', ['/d', '/q', '/k', '@echo off'], {
      cwd,
      env,
      shell: false,
      windowsHide: true,
      detached: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdin?.on('error', () => {});
    child.stdin?.end(`${cmdStr}\r\nexit %ERRORLEVEL%\r\n`);
    return child;
  }
  const posixShell = resolveAllowedHookPosixShell();
  const child = spawn(posixShell, ['-s'], {
    cwd,
    env,
    shell: false,
    windowsHide: true,
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdin?.on('error', () => {});
  child.stdin?.end(`${cmdStr}\n`);
  return child;
}

function defaultRunHookCommand(command, { cwd = process.cwd(), timeoutMs = 60_000, env = process.env } = {}) {
  return new Promise((resolve) => {
    const cmdStr = String(command || '').trim();
    const prot = protectedReason('Bash', { command: cmdStr });
    if (prot) {
      return resolve({ ok: false, exitCode: 1, output: '', error: `Hook command refused: ${prot}` });
    }
    const destr = destructiveTerminalReason(cmdStr);
    if (destr) {
      return resolve({ ok: false, exitCode: 1, output: '', error: `Hook command refused: ${destr}` });
    }

    const childEnv = buildChildEnv({}, env);
    let directExec = null;
    if (!/[|&;<>`$()\n\r*?{}~]/.test(cmdStr)) {
      const tokens = splitSkillArgs(cmdStr);
      if (tokens.length > 0) {
        const res = resolveCommand(tokens[0], { env: childEnv });
        if (res?.file) {
          directExec = { file: res.file, args: [...(res.prefixArgs || []), ...tokens.slice(1)] };
        }
      }
    }

    let settled = false;
    let out = '';
    const finish = (ok, exitCode, error = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok, exitCode, output: redactSecrets(out).slice(0, 16_384), error });
    };

    const effectiveCwd = cwd || process.cwd();
    let child;
    try {
      child = directExec
        ? spawnDirectHookProcess(directExec.file, directExec.args, { cwd: effectiveCwd, env: childEnv })
        : spawnShellHookProcess(cmdStr, { cwd: effectiveCwd, env: childEnv });
    } catch (err) {
      return finish(false, 1, err?.message || String(err));
    }

    const timer = setTimeout(() => {
      killTree(child);
      finish(false, -1, `Hook command timed out after ${timeoutMs}ms`);
    }, timeoutMs);
    timer.unref?.();

    const append = (chunk) => {
      if (out.length < 32_768) out += String(chunk);
    };
    child.stdout?.on('data', append);
    child.stderr?.on('data', append);
    child.on('error', (err) => finish(false, 1, err?.message || String(err)));
    child.once('close', (code) => {
      const exitCode = typeof code === 'number' ? code : 1;
      finish(exitCode === 0, exitCode, exitCode === 0 ? '' : `Exited with code ${exitCode}`);
    });
  });
}

function minuteStamp(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const h = String(date.getHours()).padStart(2, '0');
  const min = String(date.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${d}T${h}:${min}`;
}

/**
 * Create the Automations & Deterministic Local Hooks Engine:
 * - 1-minute aligned cron loop with overlap guard & maxRetries
 * - Debounced fs.watch file_watch watchers with glob filtering, ignore dirs & cooldown
 * - Deterministic local hooks (`on_turn_done`, `on_proposal`, `on_lease_conflict`, `on_budget_warn`)
 * - Manual trigger, hot reload, and clean shutdown.
 */
export function createAutomationEngine({
  listAutomations = () => [],
  recordRun = () => {},
  onDispatch = async () => ({ ok: true }),
  onHookLog = () => {},
  broadcast = () => {},
  runCommand = defaultRunHookCommand,
  now = () => new Date(),
  autoStart = true,
  retryDelayMs = 1000,
} = {}) {
  const inFlight = new Set(); // automationId currently running
  const lastCronMinute = new Map(); // automationId -> 'YYYY-MM-DDTHH:MM'
  const lastWatchFiredAt = new Map(); // automationId -> ms timestamp
  const watchers = new Map(); // automationId -> { watcher, cwd, glob, debounceTimer, pendingFiles: Set }
  const activeTimers = new Set();
  const pendingSleeps = new Set();

  let cronTimer = null;
  let closed = false;

  const safeCall = async (fn, ...args) => {
    try {
      return await fn(...args);
    } catch {
      return undefined;
    }
  };

  const trackTimeout = (fn, ms, { unref = true } = {}) => {
    const t = setTimeout(() => {
      activeTimers.delete(t);
      fn();
    }, ms);
    if (unref) t.unref?.();
    activeTimers.add(t);
    return t;
  };

  async function fetchAutomations() {
    try {
      const rawList = await listAutomations();
      if (!Array.isArray(rawList)) return [];
      return rawList.map(normalizeAutomation).filter(Boolean);
    } catch {
      return [];
    }
  }

  async function executeWithRetries(auto, context) {
    const runId = `auto-run-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    const startedMs = Date.now();
    const startedAt = new Date(startedMs).toISOString();
    let attempts = 0;
    let lastError = '';
    let result = null;
    let ok = false;

    const maxAttempts = 1 + auto.maxRetries;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (closed) {
        lastError = 'Automation engine shut down';
        break;
      }
      attempts = attempt;
      try {
        if (auto.actionKind === 'command' && auto.command) {
          result = await runCommand(auto.command, {
            cwd: auto.cwd || context?.payload?.cwd || process.cwd(),
            timeoutMs: auto.timeoutMs,
            automation: auto.raw,
            context,
          });
          ok = Boolean(result && result.ok !== false);
          if (!ok) lastError = String(result?.error || `Command exited with code ${result?.exitCode ?? 1}`);
        } else {
          result = await onDispatch(auto.raw, { ...context, runId, attempt });
          ok = result === undefined ? true : Boolean(result && result.ok !== false);
          if (!ok) lastError = String(result?.error || 'Dispatch returned failure');
        }
      } catch (err) {
        ok = false;
        lastError = err?.message || String(err);
      }

      if (ok) break;
      if (attempt < maxAttempts && !closed) {
        const delay = Math.min(30_000, retryDelayMs * attempt);
        await new Promise((resolve) => {
          const done = () => {
            pendingSleeps.delete(done);
            resolve();
          };
          pendingSleeps.add(done);
          trackTimeout(done, delay, { unref: false });
        });
      }
    }

    const finishedAt = new Date().toISOString();
    const durationMs = Math.max(0, Date.now() - startedMs);
    const entry = {
      id: runId,
      automationId: auto.id,
      name: auto.name,
      trigger: context.trigger,
      event: context.event || '',
      status: ok ? 'succeeded' : 'failed',
      ok,
      attempts,
      error: ok ? '' : lastError,
      output: typeof result?.output === 'string' ? result.output : '',
      result: result ?? null,
      startedAt,
      finishedAt,
      durationMs,
    };

    await safeCall(recordRun, entry);
    if (context.trigger === 'hook') {
      await safeCall(onHookLog, entry);
    }
    await safeCall(broadcast, 'automation_run', entry);
    return entry;
  }

  async function runGuarded(auto, context) {
    if (closed) return { ok: false, skipped: true, reason: 'closed' };
    if (inFlight.has(auto.id)) {
      return { ok: false, skipped: true, reason: 'already_running', automationId: auto.id };
    }
    inFlight.add(auto.id);
    try {
      const run = await executeWithRetries(auto, context);
      return { ok: run.ok, skipped: false, run };
    } finally {
      inFlight.delete(auto.id);
    }
  }

  async function tick(explicitDate) {
    if (closed) return [];
    const date = explicitDate ? (explicitDate instanceof Date ? explicitDate : new Date(explicitDate)) : now();
    const stamp = minuteStamp(date);
    const automations = await fetchAutomations();
    const triggered = [];

    for (const auto of automations) {
      if (!auto.enabled || auto.triggerKind !== 'cron' || !auto.cronExpr) continue;
      if (lastCronMinute.get(auto.id) === stamp) continue;
      if (!matchesCron(auto.cronExpr, date)) continue;
      lastCronMinute.set(auto.id, stamp);
      triggered.push(runGuarded(auto, { trigger: 'cron', scheduledAt: date.toISOString(), minute: stamp }));
    }

    return Promise.all(triggered);
  }

  function scheduleNextMinuteTick() {
    if (closed) return;
    if (cronTimer) {
      clearTimeout(cronTimer);
      cronTimer = null;
    }
    const cur = now().getTime();
    const msIntoMinute = cur % 60_000;
    const delay = Math.max(50, 60_000 - msIntoMinute + 25);
    cronTimer = setTimeout(() => {
      cronTimer = null;
      if (closed) return;
      tick().catch(() => {});
      scheduleNextMinuteTick();
    }, delay);
    cronTimer.unref?.();
  }

  function closeWatcher(id) {
    const state = watchers.get(id);
    if (!state) return;
    if (state.debounceTimer) {
      clearTimeout(state.debounceTimer);
      activeTimers.delete(state.debounceTimer);
    }
    try {
      state.watcher.close();
    } catch {
      /* ignore */
    }
    watchers.delete(id);
  }

  function attachWatcher(auto) {
    if (closed || !auto.watchCwd) return;
    const watchRoot = path.resolve(auto.watchCwd);
    let watcher;
    try {
      watcher = fs.watch(watchRoot, { recursive: true }, (_eventType, filename) => {
        if (closed || !filename) return;
        const relPosix = String(filename).replace(/\\/g, '/');
        if (!matchesWatchGlob(relPosix, auto.watchGlob)) return;

        const state = watchers.get(auto.id);
        if (!state) return;
        state.pendingFiles.add(relPosix);

        if (state.debounceTimer) {
          clearTimeout(state.debounceTimer);
          activeTimers.delete(state.debounceTimer);
        }
        state.debounceTimer = trackTimeout(() => {
          state.debounceTimer = null;
          if (closed) return;
          const files = [...state.pendingFiles];
          state.pendingFiles.clear();
          if (!files.length) return;

          const nowMs = Date.now();
          const lastFired = lastWatchFiredAt.get(auto.id) || 0;
          if (auto.cooldownMs > 0 && nowMs - lastFired < auto.cooldownMs) {
            return;
          }
          lastWatchFiredAt.set(auto.id, nowMs);
          runGuarded(auto, { trigger: 'file_watch', cwd: watchRoot, files }).catch(() => {});
        }, auto.debounceMs);
      });
      watcher.on('error', () => {
        /* non-fatal watcher error */
      });
    } catch {
      return;
    }

    watchers.set(auto.id, {
      watcher,
      cwd: watchRoot,
      glob: JSON.stringify(auto.watchGlob),
      debounceMs: auto.debounceMs,
      cooldownMs: auto.cooldownMs,
      debounceTimer: null,
      pendingFiles: new Set(),
    });
  }

  async function reload() {
    if (closed) return { ok: false, watchers: 0 };
    const automations = await fetchAutomations();
    const desiredIds = new Set();

    for (const auto of automations) {
      if (!auto.enabled || auto.triggerKind !== 'file_watch' || !auto.watchCwd) continue;
      desiredIds.add(auto.id);
      const watchRoot = path.resolve(auto.watchCwd);
      const globSig = JSON.stringify(auto.watchGlob);
      const existing = watchers.get(auto.id);
      if (
        existing &&
        existing.cwd === watchRoot &&
        existing.glob === globSig &&
        existing.debounceMs === auto.debounceMs &&
        existing.cooldownMs === auto.cooldownMs
      ) {
        continue;
      }
      if (existing) closeWatcher(auto.id);
      attachWatcher(auto);
    }

    for (const id of [...watchers.keys()]) {
      if (!desiredIds.has(id)) {
        closeWatcher(id);
      }
    }

    return { ok: true, watchers: watchers.size };
  }

  /**
   * Fire deterministic local hooks (`on_turn_done`, `on_proposal`, `on_lease_conflict`, `on_budget_warn`)
   * asynchronously without blocking or throwing back to callers.
   */
  async function fireHook(eventName, payload = {}) {
    if (closed) return [];
    const cleanEvent = String(eventName || '').trim();
    if (!cleanEvent) return [];

    const automations = await fetchAutomations();
    const matching = automations.filter((auto) => {
      if (!auto.enabled || auto.triggerKind !== 'hook') return false;
      if (auto.hookEvent !== cleanEvent && auto.hookEvent !== '*') return false;
      if (auto.workspaceId && payload?.workspaceId && auto.workspaceId !== payload.workspaceId) return false;
      if (auto.channel && payload?.channel && auto.channel !== payload.channel) return false;
      return true;
    });

    if (!matching.length) return [];

    const settled = await Promise.all(
      matching.map((auto) =>
        runGuarded(auto, { trigger: 'hook', event: cleanEvent, payload }).catch((err) => ({
          ok: false,
          skipped: false,
          error: err?.message || String(err),
        })),
      ),
    );
    return settled;
  }

  async function triggerManual(id, payload = {}) {
    if (closed) return { ok: false, error: 'Automation engine is shut down' };
    const cleanId = String(id || '').trim();
    if (!cleanId) return { ok: false, error: 'Automation id is required' };
    const automations = await fetchAutomations();
    const auto = automations.find((a) => a.id === cleanId);
    if (!auto) {
      return { ok: false, notFound: true, error: `Automation '${cleanId}' not found` };
    }
    return runGuarded(auto, { trigger: payload?.trigger || 'manual', payload });
  }

  function start() {
    if (closed) return;
    if (!cronTimer) scheduleNextMinuteTick();
  }

  async function shutdown() {
    closed = true;
    if (cronTimer) {
      clearTimeout(cronTimer);
      cronTimer = null;
    }
    for (const id of [...watchers.keys()]) {
      closeWatcher(id);
    }
    for (const t of activeTimers) {
      clearTimeout(t);
    }
    activeTimers.clear();
    for (const wake of [...pendingSleeps]) {
      wake();
    }
    pendingSleeps.clear();
  }

  function getStatus() {
    return {
      running: !closed,
      cronActive: Boolean(cronTimer),
      watcherCount: watchers.size,
      inFlight: [...inFlight],
    };
  }

  if (autoStart) {
    start();
  }

  return {
    start,
    tick,
    fireHook,
    triggerManual,
    reload,
    shutdown,
    getStatus,
  };
}
