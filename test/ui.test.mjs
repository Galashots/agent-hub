// Browser-module logic run under Node: the "Will notify" preview and the recent-folders picker.
import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveRecipients } from '../src/public/assets/recipients.js';

const agent = (id, extra = {}) => ({ id, display_name: id, client: '', metadata: {}, ...extra });
const managedAgent = (id, role, extra = {}) =>
  agent(id, { metadata: { managed: true, provider: 'claude', role, instance_uid: `ins_${id}x0000000000` }, ...extra });
const inst = (id, role, config = {}) => ({
  config: { id, role, enabled: true, channels: [], trigger: 'mention', ...config },
  state: { run_id: null, queue: 0 },
});

function room({ disabled = false, channels = [] } = {}) {
  return {
    agents: [agent('human'), agent('codex', { client: 'codex' }), managedAgent('astra', 'reviewer'), managedAgent('ops-bot', 'ops')],
    managed: {
      astra: inst('astra', 'reviewer', { enabled: !disabled }),
      'ops-bot': inst('ops-bot', 'ops', { channels }),
    },
    defaultHuman: 'human',
    sender: 'human',
    channel: 'general',
  };
}

test('preview: a disabled managed agent reaches its inbox but starts no run', () => {
  const r = resolveRecipients('please check @astra', room({ disabled: true }));
  const astra = r.recipients.find((x) => x.id === 'astra');
  assert.equal(astra.run, false, 'never promise a run the server will skip');
  assert.match(astra.note, /disabled.*inbox.*will not start a run/);
  // Its role with no enabled instance reaches nobody: say so instead of staying silent.
  const byRole = resolveRecipients('please check @reviewer', room({ disabled: true }));
  assert.equal(byRole.recipients.length, 0);
  assert.match(byRole.problems[0].message, /@reviewer starts no run here \(@astra is disabled\)/);
  // Enabled: a run.
  assert.equal(resolveRecipients('please check @astra', room()).recipients.find((x) => x.id === 'astra').run, true);
});

test('preview: a channel-restricted agent says it only listens elsewhere', () => {
  const here = resolveRecipients('status @ops-bot', room({ channels: ['ops'] }));
  const bot = here.recipients.find((x) => x.id === 'ops-bot');
  assert.equal(bot.run, false);
  assert.match(bot.note, /only listens in #ops/);
  const viaRole = resolveRecipients('status @ops', room({ channels: ['ops'] }));
  assert.match(viaRole.problems[0].message, /@ops starts no run here \(@ops-bot only listens in #ops\)/);
  assert.equal(viaRole.problems[0].fix, '@ops-bot');
  const inOps = resolveRecipients('status @ops-bot', { ...room({ channels: ['ops'] }), channel: 'ops' });
  assert.equal(inOps.recipients.find((x) => x.id === 'ops-bot').run, true, 'in #ops it does start');
});

test('preview: an agent with no channels receives a direct mention without starting a run', () => {
  const ctx = room();
  Object.assign(ctx.managed.astra.config, { noChannels: true, trigger: 'channel' });
  const direct = resolveRecipients('@astra', ctx).recipients.find((r) => r.id === 'astra');
  assert.equal(direct.run, false);
  assert.match(direct.note, /no channels/);
  assert.equal(resolveRecipients('hello', ctx).recipients.length, 0);
  assert.match(resolveRecipients('@reviewer', ctx).problems[0].message, /no channels/);
  assert.equal(resolveRecipients('@all', ctx).everyoneRuns, 1);
});

test('preview: a wrong-role qualified handle offers the exact handle, not just Remove', () => {
  const r = resolveRecipients('please @codex#astra take this', room());
  assert.equal(r.recipients.length, 0, 'nothing is delivered for the wrong role');
  assert.equal(r.problems.length, 1);
  assert.equal(r.problems[0].token, '@codex#astra');
  assert.equal(r.problems[0].fix, '@astra');
  assert.match(r.problems[0].message, /@astra exists but is in role @reviewer, not @codex/);
  // The correct role resolves normally.
  assert.deepEqual(resolveRecipients('@reviewer#astra go', room()).recipients.map((x) => x.id), ['astra']);
  // External agents stay external (woken only if listening): no run promise either way.
  assert.equal(resolveRecipients('@codex hi', room()).recipients[0].run, null);
});

// ---------------- Recent folders: prune on a successful check, keep on a failed one ----------------

function installDom(fetchImpl) {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  const classes = new Set(['hidden']);
  const select = {
    options: [],
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
    replaceChildren(...opts) {
      this.options = opts;
    },
    add(opt) {
      this.options.push(opt);
    },
  };
  globalThis.Option = class {
    constructor(text, value) {
      this.text = text;
      this.value = value;
    }
  };
  globalThis.document = { getElementById: (id) => (id === 'acRecentFolders' ? select : null) };
  globalThis.fetch = fetchImpl;
  return { store, select, hidden: () => classes.has('hidden') };
}

const checkReply = (folders) => async () =>
  new Response(JSON.stringify({ folders }), { status: 200, headers: { 'content-type': 'application/json' } });

test('recent folders: a successful check with nothing valid forgets the history and hides the picker', async () => {
  const { nextFolderHistory, refreshRecentFolders } = await import('../src/public/assets/recent-folders.js');
  assert.deepEqual(nextFolderHistory(['A', 'B'], null), { history: ['A', 'B'], show: [], changed: false });
  assert.deepEqual(nextFolderHistory(['A', 'B'], []), { history: [], show: [], changed: true });
  assert.deepEqual(nextFolderHistory(['A', 'B'], ['B']), { history: ['B'], show: ['B'], changed: true });

  const dom = installDom(checkReply([]));
  dom.store.set('ahub_recent_working_folders', JSON.stringify(['E:\\gone', 'E:\\also-gone']));
  await refreshRecentFolders();
  assert.equal(dom.store.has('ahub_recent_working_folders'), false, 'history forgotten');
  assert.equal(dom.hidden(), true, 'picker hidden, no lone "Clear" option');

  const partial = installDom(checkReply(['E:\\kept']));
  partial.store.set('ahub_recent_working_folders', JSON.stringify(['E:\\kept', 'E:\\gone']));
  await refreshRecentFolders();
  assert.deepEqual(JSON.parse(partial.store.get('ahub_recent_working_folders')), ['E:\\kept'], 'pruned to valid folders');
  assert.equal(partial.hidden(), false);
  assert.deepEqual(partial.select.options.map((o) => o.value), ['', 'E:\\kept', 'clear']);
});

test('recent folders: a failed check keeps the history untouched', async () => {
  const { refreshRecentFolders } = await import('../src/public/assets/recent-folders.js');
  const dom = installDom(async () => {
    throw new TypeError('fetch failed');
  });
  const saved = JSON.stringify(['E:\\work', 'E:\\other']);
  dom.store.set('ahub_recent_working_folders', saved);
  await refreshRecentFolders();
  assert.equal(dom.store.get('ahub_recent_working_folders'), saved, 'history kept when the hub cannot check');
  assert.equal(dom.hidden(), true, 'nothing unverified is offered');

  const serverError = installDom(async () => new Response(JSON.stringify({ error: 'boom' }), { status: 500, headers: { 'content-type': 'application/json' } }));
  serverError.store.set('ahub_recent_working_folders', saved);
  await refreshRecentFolders();
  assert.equal(serverError.store.get('ahub_recent_working_folders'), saved, 'an HTTP error is a failed check too');
});

test('grouped room messages keep the edited indicator', async () => {
  const { renderMessageHtml } = await import('../src/public/assets/views.js');
  const state = { agents: [{ id: 'human', metadata: {} }], channel: 'general', publicConfig: { defaultHuman: 'human' }, threadData: null, currentSender: 'human' };
  const msg = {
    seq: 7, channel: 'general', sender: 'human', to: [], mentions: [], reply_to: null, reply_count: 0, kind: 'chat', subject: '',
    body: 'second line in a group', files: [], meta: {}, pinned: false, reactions: {}, created_at: '2026-11-27T10:00:00Z',
    edited_at: '2026-11-27T10:05:00Z', delivered_to: [{ agent: 'codex', at: '2026-11-27T10:00:00Z', origin: 'send' }],
  };
  const grouped = renderMessageHtml(msg, state, { grouped: true });
  assert.match(grouped, /msg-edited-detail/, 'the disclosure survives grouping');
  assert.match(grouped, /notified @codex \(mention removed in edit\)/);
  const plainGrouped = renderMessageHtml({ ...msg, edited_at: null }, state, { grouped: true });
  assert.doesNotMatch(plainGrouped, /msg-head/, 'unedited grouped rows stay compact');
});
