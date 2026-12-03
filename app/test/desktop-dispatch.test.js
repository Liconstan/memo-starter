import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createStore } from '../src/memos.js';
import { createDesktopDispatch } from '../src/desktop-dispatch.js';
import { taskCapability, pickSpecialist } from '../ui/specialists.js';
import { pickAgent } from '../ui/agentstate.js';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { parseCodexLimits } from '../src/codex-usage.js';
import { makeApp, call, LIAISON_TOKEN } from './helpers.js';

const thread = '01a1bd0a-8401-7282-86c1-f400c82ad641';
const config = [{ name: 'gpt', kind: 'remote', runtime: 'codex-desktop', desktopThread: thread, model: 'gpt-6.1-terra', desktopVerified: true }];
// clock.t: the time of the dispatch, in milliseconds. contact(): the worker asks for news one second later
// (news_at of the status table, as agents.contact sets it), which shows that it read its desktop queue.
function setup(queue, { names = ['cam', 'gpt'] } = {}) {
  const db = openDb();
  const store = createStore(db, { owner: 'cam', names, forwardTo: names.slice(1), workstreams: { SYS: 'System' } });
  const clock = { t: Date.parse('2026-11-30T15:00:00Z') };
  const args = { db, config, root: '/tmp/memo root', owner: 'cam', queue, store, now: () => new Date(clock.t), log: () => {} };
  const contact = () => {
    clock.t += 1000;
    db.prepare('UPDATE desktop_workers SET pickup_at = ? WHERE agent = ?').run(new Date(clock.t).toISOString(), 'gpt');
    clock.t += 1000;
  };
  return { db, store, args, clock, contact, dispatch: createDesktopDispatch(args) };
}
const MIN = 60000;
// The token a wakeup carries, which the worker gives back on the inbox read that the wakeup started.
const token = (message) => message.match(/--wakeup ([a-f0-9]{8})/)[1];
const states = (db) => Object.fromEntries(db.prepare('SELECT event, state FROM desktop_wakeups').all().map(r => [r.event.split(':').slice(0, 2).join(':'), r.state]));

test('desktop dispatch does no model work for an empty or unchanged queue, including restart', async () => {
  const calls = [];
  const { store, args, dispatch, contact } = setup(async (...a) => { calls.push(a); return 'queue-1'; });
  dispatch.scan(); await dispatch.settled();
  assert.equal(calls.length, 0);
  store.send({ from: 'cam', to: 'gpt', text: 'Observe a page' });
  dispatch.arrived('gpt'); dispatch.arrived('gpt'); await dispatch.settled();
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], thread);
  assert.match(calls[0][1], /memo:1/);
  assert.match(calls[0][1], /arrival-triggered/);
  dispatch.scan(); await dispatch.settled();
  const restarted = createDesktopDispatch(args); restarted.scan(); await restarted.settled();
  assert.equal(calls.length, 1);
  assert.equal(restarted.status('gpt').state, 'queued');
  store.edit(1, 'Changed instructions');
  restarted.scan(); await restarted.settled();
  assert.equal(calls.length, 1, 'no second message while the first wakeup is not picked up');
  contact(); restarted.scan(); await restarted.settled();
  assert.equal(calls.length, 2, 'an edited task gets a new wakeup after contact');
});

test('arrivals during a pending send are picked up without interrupting or losing the new work', async () => {
  let release;
  const calls = [];
  const { db, store, dispatch, contact } = setup(async (...a) => {
    calls.push(a);
    if (calls.length === 1) await new Promise(r => { release = r; });
    return `queue-${calls.length}`;
  });
  store.send({ from: 'cam', to: 'gpt', text: 'First' }); dispatch.arrived('gpt');
  store.send({ from: 'cam', to: 'gpt', text: 'Second' }); dispatch.arrived('gpt');
  release(); await dispatch.settled();
  assert.equal(calls.length, 1, 'the second arrival waits for the first wakeup to be picked up');
  assert.deepEqual(states(db), { 'memo:1': 'queued', 'memo:2': 'pending' });
  contact(); dispatch.scan(); await dispatch.settled();
  assert.equal(calls.length, 2);
  assert.match(calls[1][1], /memo:2/);
});

test('one outstanding wakeup: later events wait and go as one message after contact', async () => {
  const calls = [];
  const { db, store, dispatch, contact, clock } = setup(async (...a) => { calls.push(a); return `queue-${calls.length}`; });
  store.send({ from: 'cam', to: 'gpt', text: 'First' }); dispatch.scan(); await dispatch.settled();
  for (const text of ['Second', 'Third', 'Fourth']) {
    clock.t += MIN; store.send({ from: 'cam', to: 'gpt', text }); dispatch.arrived('gpt'); await dispatch.settled();
  }
  assert.equal(calls.length, 1, 'a chat that is not live gets one message, not a burst');
  assert.equal(dispatch.status('gpt').unpicked, '2026-11-30T15:00:00.000Z');
  contact(); dispatch.scan(); await dispatch.settled();
  assert.equal(calls.length, 2);
  assert.match(calls[1][1], /\(memo:2:\w+, memo:3:\w+, memo:4:\w+\)/);
  assert.deepEqual(states(db), { 'memo:1': 'consumed', 'memo:2': 'queued', 'memo:3': 'queued', 'memo:4': 'queued' });
  dispatch.scan(); await dispatch.settled();
  assert.equal(calls.length, 2);
});

test('stall alarm: one memo to main after 15 minutes, one to the owner after 60, none again after a restart', async () => {
  const calls = [];
  const nudged = [];
  const { db, store, args, contact, clock } = setup(async (...a) => { calls.push(a); return 'queue'; }, { names: ['cam', 'gpt', 'main'] });
  const all = [...config, { name: 'main', kind: 'long' }];
  let dispatch = createDesktopDispatch({ ...args, config: all, arrived: (name) => nudged.push(name) });
  const pass = async (minutes) => { clock.t += minutes * MIN; dispatch.scan(); await dispatch.settled(); };
  const memos = (to) => store.list(to).filter(m => /not picked up work/.test(m.title || ''));
  store.send({ from: 'cam', to: 'gpt', text: 'First' }); await pass(0);
  store.send({ from: 'cam', to: 'gpt', text: 'Second' });
  await pass(14);
  assert.equal(memos('main').length, 0);
  await pass(1); await pass(1);
  assert.equal(memos('main').length, 1, 'one memo to main, not one per scan');
  const m = memos('main')[0];
  assert.equal(m.sender, 'cam'); assert.equal(m.ws, 'SYS');
  assert.match(m.text, /Landon \(gpt\) has not picked up work since Mon, Nov 30, 10:00 AM/);
  assert.match(m.text, /Pending: memo 1, memo 2\./);
  assert.deepEqual(nudged, ['main']);
  assert.equal(memos('cam').length, 0);
  // A restart keeps the level.
  dispatch = createDesktopDispatch({ ...args, config: all });
  await pass(20);
  assert.equal(memos('main').length, 1);
  await pass(24); await pass(5);
  assert.equal(memos('main').length, 1);
  assert.equal(memos('cam').length, 1);
  const o = memos('cam')[0];
  assert.equal(o.impact, 4); assert.equal(o.effort, 'micro');
  assert.match(o.text, /Open the chat of Landon in the Codex app and type: Resume\. Process the gpt queue now\./);
  dispatch = createDesktopDispatch({ ...args, config: all });
  await pass(600);
  assert.equal(memos('main').length, 1); assert.equal(memos('cam').length, 1);
  assert.equal(calls.length, 1, 'the alarm queues nothing');
  // Contact ends the stall: the memo to the owner closes, the pending event goes, and a new stall alarms again.
  contact(); await pass(0);
  assert.equal(memos('cam').length, 0);
  assert.equal(store.get(o.id).state, 'closed');
  assert.equal(calls.length, 2);
  assert.equal(db.prepare("SELECT alarm FROM desktop_workers WHERE agent = 'gpt'").get().alarm, 0);
  await pass(16);
  assert.equal(memos('main').length, 2);
});

test('no stall alarm when the work that waits is no longer actionable', async () => {
  const { store, dispatch, clock } = setup(async () => 'queue', { names: ['cam', 'gpt', 'main'] });
  const task = store.send({ from: 'cam', to: 'gpt', text: 'First' }).memo;
  dispatch.scan(); await dispatch.settled();
  store.close(task.id, 'Taken back', 'cam');
  clock.t += 120 * MIN; dispatch.scan(); await dispatch.settled();
  assert.equal(store.list('main').length, 0); assert.equal(store.list('cam').length, 0);
});

test('pause holds wakeups and alarms across a restart; resume sends the pending events as one message', async () => {
  const calls = [];
  const { store, args, dispatch, clock } = setup(async (...a) => { calls.push(a); return 'queue'; }, { names: ['cam', 'gpt', 'main'] });
  assert.equal(dispatch.status('gpt').paused, false);
  assert.deepEqual(dispatch.pause('gpt'), { name: 'gpt', paused: true });
  assert.throws(() => dispatch.pause('main'), /not a desktop worker/);
  store.send({ from: 'cam', to: 'gpt', text: 'First' }); dispatch.arrived('gpt'); await dispatch.settled();
  store.send({ from: 'cam', to: 'gpt', text: 'Second' });
  const restarted = createDesktopDispatch(args);
  clock.t += 120 * MIN; restarted.scan(); await restarted.settled();
  assert.equal(calls.length, 0);
  assert.equal(restarted.status('gpt').paused, true);
  assert.equal(store.list('main').length, 0);
  restarted.resume('gpt'); await restarted.settled();
  assert.equal(calls.length, 1);
  assert.match(calls[0][1], /\(memo:1:\w+, memo:2:\w+\)/);
  assert.equal(restarted.status('gpt').paused, false);
});

test('a pause during a stall is not counted as stall time, and resume --clear gives up on the outstanding wakeup', async () => {
  const calls = [];
  const { db, store, dispatch, clock } = setup(async (...a) => { calls.push(a); return 'queue'; }, { names: ['cam', 'gpt', 'main'] });
  store.send({ from: 'cam', to: 'gpt', text: 'First' }); dispatch.scan(); await dispatch.settled();
  store.send({ from: 'cam', to: 'gpt', text: 'Second' });
  dispatch.pause('gpt');
  clock.t += 120 * MIN; dispatch.scan(); await dispatch.settled();
  dispatch.resume('gpt'); await dispatch.settled();
  assert.equal(calls.length, 1, 'resume still waits for contact on the outstanding wakeup');
  assert.equal(store.list('main').length, 0, 'no alarm at once for the time of the pause');
  clock.t += 16 * MIN; dispatch.scan(); await dispatch.settled();
  assert.equal(store.list('main').length, 1);
  assert.deepEqual(dispatch.resume('gpt', { clear: true }), { name: 'gpt', paused: false, cleared: true });
  await dispatch.settled();
  assert.equal(calls.length, 2);
  assert.match(calls[1][1], /\(memo:1:\w+, memo:2:\w+\)/, 'the event of the lost wakeup goes again, with the pending one');
  assert.deepEqual(states(db), { 'memo:1': 'queued', 'memo:2': 'queued' });
});

test('resume --clear with no other pending event sends the lost events again, and the alarm stays until real contact', async () => {
  const calls = [];
  const { db, store, dispatch, clock, contact } = setup(async (...a) => { calls.push(a); return `queue-${calls.length}`; }, { names: ['cam', 'gpt', 'main'] });
  const pass = async (minutes) => { clock.t += minutes * MIN; dispatch.scan(); await dispatch.settled(); };
  const memos = (to) => store.list(to).filter(m => /not picked up work/.test(m.title || ''));
  const level = () => db.prepare("SELECT alarm FROM desktop_workers WHERE agent = 'gpt'").get().alarm;
  // The chat is closed: the wakeup is queued and not read, and after 60 minutes the owner has the alarm memo.
  store.send({ from: 'cam', to: 'gpt', text: 'First' });
  const gone = store.send({ from: 'cam', to: 'gpt', text: 'Taken back later' }).memo;
  await pass(0);
  store.close(gone.id, 'Taken back', 'cam');
  await pass(61);
  assert.equal(calls.length, 1);
  assert.equal(memos('cam').length, 1);
  const o = memos('cam')[0];
  // The clear is no contact: the event that is still wanted goes in a new message now, and the alarm memo stays open.
  clock.t += MIN;
  dispatch.resume('gpt', { clear: true }); await dispatch.settled();
  assert.equal(calls.length, 2);
  assert.match(calls[1][1], /\(memo:1:\w+\)/);
  assert.deepEqual(states(db), { 'memo:1': 'queued', 'memo:2': 'cleared' }, 'an event that is no longer wanted is not sent again');
  assert.equal(dispatch.status('gpt').unpicked, new Date(clock.t).toISOString(), 'the new wakeup is outstanding');
  assert.equal(store.get(o.id).state, 'open');
  assert.equal(level(), 2);
  // A second clear sends once more and still closes nothing.
  clock.t += MIN;
  dispatch.resume('gpt', { clear: true }); await dispatch.settled();
  assert.equal(calls.length, 3);
  assert.equal(store.get(o.id).state, 'open');
  await pass(120);
  assert.equal(calls.length, 3);
  assert.equal(memos('cam').length, 1, 'no second alarm memo for the same stall');
  // Contact after the queue time ends the stall.
  contact(); await pass(0);
  assert.equal(states(db)['memo:1'], 'consumed');
  assert.equal(store.get(o.id).state, 'closed');
  assert.equal(level(), 0);
});

test('resume --clear with nothing left to send keeps the alarm until the worker makes contact', async () => {
  const calls = [];
  const { db, store, dispatch, clock, contact } = setup(async (...a) => { calls.push(a); return 'queue'; }, { names: ['cam', 'gpt', 'main'] });
  const pass = async (minutes) => { clock.t += minutes * MIN; dispatch.scan(); await dispatch.settled(); };
  const task = store.send({ from: 'cam', to: 'gpt', text: 'First' }).memo;
  await pass(0); await pass(61);
  const o = store.list('cam').find(m => /not picked up work/.test(m.title || ''));
  assert.ok(o);
  store.close(task.id, 'Taken back', 'cam');
  dispatch.resume('gpt', { clear: true }); await dispatch.settled();
  await pass(5);
  assert.equal(calls.length, 1);
  assert.equal(states(db)['memo:1'], 'cleared');
  assert.equal(store.get(o.id).state, 'open', 'no contact yet');
  contact(); await pass(0);
  assert.equal(store.get(o.id).state, 'closed');
});

test('pause and resume through the API and the Agents list: the owner or main only', async () => {
  const calls = [];
  const { app, store } = makeApp({ config: [{ name: 'main', kind: 'long', dir: '/tmp', model: 'm' }, ...config],
    desktop: ({ db, store }) => createDesktopDispatch({ db, config, root: '/tmp/memo root', owner: 'cam', store, queue: async (...a) => { calls.push(a); return 'queue'; } }) });
  let r = await call(app, '/api/agent/pause', { name: 'gpt', by: 'gpt' });
  assert.equal(r.status, 403);
  r = await call(app, '/api/agent/pause', { name: 'gpt' });
  assert.equal(r.status, 403);
  r = await call(app, '/api/agent/pause', { name: 'gpt', by: 'cam' }, LIAISON_TOKEN);
  assert.equal(r.status, 403);
  r = await call(app, '/api/agent/pause', { name: 'main', by: 'cam' });
  assert.equal(r.status, 400);
  r = await call(app, '/api/agent/pause', { name: 'gpt', by: 'main' });
  assert.equal(r.status, 200); assert.equal(r.data.paused, true);
  store.send({ from: 'cam', to: 'gpt', text: 'Observe a page' });
  r = await call(app, '/api/agents');
  assert.equal(r.data.find(a => a.name === 'gpt').dispatch.paused, true);
  assert.equal(calls.length, 0);
  r = await call(app, '/api/agent/resume', { name: 'gpt', by: 'cam' });
  assert.equal(r.status, 200); assert.equal(r.data.paused, false);
  await new Promise(done => setImmediate(done));
  assert.equal(calls.length, 1);
  r = await call(app, '/api/agents');
  assert.equal(r.data.find(a => a.name === 'gpt').dispatch.paused, false);
});

test('ambiguous queue failures do not retry and potentially duplicate work', async () => {
  let calls = 0;
  const { store, args, dispatch } = setup(async () => { calls++; throw Error('timeout after possible acceptance'); });
  store.send({ from: 'cam', to: 'gpt', text: 'First' }); dispatch.scan(); await dispatch.settled();
  dispatch.scan(); await dispatch.settled();
  const restarted = createDesktopDispatch(args); restarted.scan(); await restarted.settled();
  assert.equal(calls, 1);
  assert.equal(restarted.status('gpt').state, 'uncertain');
});

test('postponed tasks are not dispatched before due; replies and notes wake their owner once', async () => {
  const calls = [];
  const { db, store, dispatch, contact } = setup(async (...a) => { calls.push(a); return 'queue'; });
  const task = store.send({ from: 'cam', to: 'gpt', text: 'Later' }).memo;
  db.prepare('UPDATE memos SET until = ? WHERE id = ?').run('2099-01-01T00:00:00Z', task.id);
  dispatch.scan(); await dispatch.settled(); assert.equal(calls.length, 0);
  db.prepare('UPDATE memos SET until = NULL WHERE id = ?').run(task.id);
  dispatch.scan(); await dispatch.settled(); assert.equal(calls.length, 1);
  contact(); store.reply(task.id, 'Done');
  const question = store.send({ from: 'gpt', to: 'cam', text: 'Choose one', impact: 2, effort: 'micro' }).memo;
  store.note(question.id, 'cam', 'Choose A');
  dispatch.scan(); await dispatch.settled(); assert.match(calls.at(-1)[1], /note:/);
  contact(); store.reply(question.id, 'Proceed');
  dispatch.scan(); await dispatch.settled(); assert.match(calls.at(-1)[1], /result:/);
  assert.equal(calls.length, 3);
});

const verified = { name: 'gpt', runtime: 'codex-desktop', dispatch: { verified: true, model: 'gpt-6.1-terra', state: 'queued' } };
test('specialist routing requires verified model and transport, with fresh quota checks', () => {
  assert.equal(pickSpecialist([verified], 'computer-use').name, 'gpt');
  assert.equal(pickSpecialist([{ ...verified, dispatch: { ...verified.dispatch, verified: false } }], 'computer-use'), null);
  assert.equal(pickSpecialist([{ ...verified, dispatch: { ...verified.dispatch, state: 'uncertain' } }], 'computer-use'), null);
  assert.equal(pickSpecialist([{ ...verified, dispatch: { ...verified.dispatch, model: 'other' } }], 'computer-use'), null);
  const exhausted = { ...verified, usage: { at: '2026-11-08T22:00:00Z', windows: [{ percent: 100, resets_at: '2026-11-09T00:00:00Z' }] } };
  assert.equal(pickSpecialist([exhausted], 'computer-use', new Date('2026-11-08T22:01:00Z')), null);
  assert.equal(pickSpecialist([exhausted], 'computer-use', new Date('2026-11-08T22:30:00Z')).name, 'gpt');
});

test('exhausted allowance can use confirmed existing credits, only for the exhausted bucket', () => {
  const now = new Date('2026-11-08T22:01:00Z');
  const bucket = credits => ({ primary: { usedPercent: 100 }, credits });
  const pick = buckets => pickSpecialist([{ ...verified, usage: {
    ...parseCodexLimits({ rateLimitsByLimitId: buckets }), at: '2026-11-08T22:00:00Z',
  } }], 'computer-use', now);
  for (const credits of [{ hasCredits: true, unlimited: false, balance: null }, { hasCredits: false, unlimited: true }]) {
    assert.equal(pick({ codex: bucket(credits) }).name, 'gpt');
    assert.match(pick({ codex: bucket(credits) }).hint, /included allowance exhausted; credits available/);
  }
  for (const credits of [undefined, {}, { hasCredits: false, unlimited: false }, { hasCredits: 'true', balance: '20' }]) {
    assert.equal(pick({ codex: bucket(credits) }), null);
  }
  assert.equal(pick({ codex: bucket({ hasCredits: false }), other: bucket({ hasCredits: true }) }), null);
  assert.equal(pick({ codex: bucket({ hasCredits: true }), other: { primary: { usedPercent: 20 } } }).name, 'gpt');
  assert.equal(pick({ codex: bucket({ hasCredits: true }), other: bucket({}) }), null);
});

test('suggestions recognize explicit visual requests without hijacking ordinary coding or analysis', () => {
  for (const text of ['Generate an image of a tree', 'Please edit this photo', '[image] A blue cover']) assert.equal(taskCapability(text), 'image-generation');
  for (const text of ['Use Chrome to check the form', '[computer] Fill in the draft']) assert.equal(taskCapability(text), 'computer-use');
  for (const text of ['Write code for image uploads', 'Compare computer use models', 'Research image generation costs']) assert.equal(taskCapability(text), 'general');
});

const browserRequests = [
  'login to linkedin and extract all the conference people',
  'open up linkedin and scrape the conference people I talked to into a csv with all of our convos',
  'Can you please sign in to LinkedIn?', 'Please log into my account',
  'open and login to linkedin', 'open and log in to LinkedIn',
  'Could you open the browser and check my messages?', 'Open https://example.org',
  'Go to example.com', 'Open Airtable and log in', 'Export my conversations from LinkedIn',
];
test('natural browser actions route to GPT; conceptual and code requests remain general', () => {
  for (const text of browserRequests) {
    assert.equal(taskCapability(text), 'computer-use', text);
    assert.equal(pickAgent([{ name: 'main', kind: 'long' }, verified], { task: text }).name, 'gpt', text);
    const unavailable = pickAgent([{ name: 'main', kind: 'long' }], { task: text });
    assert.equal(unavailable.name, '', text);
    assert.match(unavailable.hint, /GPT browser worker unavailable/);
  }
  for (const text of ['Explain how to login to LinkedIn', 'Fix the LinkedIn login code',
    'Write a scraper for LinkedIn', 'Compare browser automation tools', 'Open a pull request for login',
    'Create a login page', 'Can you explain browser sessions?', 'Review the code to open Chrome',
    'I cannot login to LinkedIn', 'Analyze a CSV exported from LinkedIn']) {
    assert.equal(taskCapability(text), 'general', text);
  }
});

test('capture submits auto, preserves explicit choice, and blocks stale fallback when GPT disappears', async () => {
  const page = readFileSync(new URL('../ui/inbox.html', import.meta.url), 'utf8');
  const handlers = {};
  const to = { value: 'main', addEventListener: (event, fn) => { handlers.change = fn; },
    replaceChildren(...options) { this.value = options.find(o => o.selected)?.value || ''; } };
  const text = { value: browserRequests[0], addEventListener() {}, dispatchEvent() {} };
  const hint = {};
  const agents = [{ name: 'main', kind: 'long' }, { ...verified, kind: 'remote' }];
  const calls = [];
  let pending;
  const context = { agents, pickAgent, fableShortNote: () => '',
    capture: { elements: { to, text }, querySelector: () => ({}), addEventListener: (event, fn) => { handlers[event] = fn; } },
    document: { getElementById: () => hint }, el: (tag, props) => props,
    api: async (path, body) => { calls.push(body); }, send: (button, fn) => { pending = fn(); },
    note: msg => { context.notice = msg; }, Event: class {}, renderAgents() {}, track() {}, displayName: (name) => name };
  runInNewContext(page.slice(page.indexOf('let handPicked = false;'), page.indexOf('// The capture field grows')), context);
  context.chooseAgent();
  assert.equal(to.value, 'gpt');
  handlers.submit({ preventDefault() {} }); await pending;
  assert.equal(calls.at(-1).to, 'auto');
  text.value = browserRequests[0]; context.chooseAgent();
  to.value = 'main'; handlers.change();
  handlers.submit({ preventDefault() {} }); await pending;
  assert.equal(calls.at(-1).to, 'main');
  text.value = browserRequests[0];
  agents.pop(); context.chooseAgent();
  assert.equal(to.value, ''); assert.equal(hint.hidden, false);
  handlers.submit({ preventDefault() {} });
  assert.equal(calls.length, 2);
  assert.match(context.notice, /GPT browser worker unavailable/);
  assert.equal(text.value, browserRequests[0]);
});

test('API routes auto capabilities, honors an explicit recipient and protects the liaison boundary', async () => {
  const { app, agents } = makeApp({ config: [{ name: 'main', kind: 'long', dir: '/tmp', model: 'm' }, ...config] });
  const originalList = agents.list;
  agents.list = () => originalList().map(a => a.name === 'gpt' ? { ...a, dispatch: verified.dispatch } : a);
  let r = await call(app, '/api/send', { from: 'cam', to: 'auto', capability: 'computer-use', text: 'Observe a page' });
  assert.equal(r.status, 200); assert.equal(r.data.memo.recipient, 'gpt');
  for (const text of browserRequests) {
    r = await call(app, '/api/send', { from: 'cam', to: 'auto', text });
    assert.equal(r.status, 200); assert.equal(r.data.memo.recipient, 'gpt', text);
  }
  r = await call(app, '/api/send', { from: 'cam', to: 'main', capability: 'computer-use', text: 'Plan this first' });
  assert.equal(r.data.memo.recipient, 'main');
  agents.list = originalList;
  r = await call(app, '/api/send', { from: 'cam', to: 'auto', text: browserRequests[0] });
  assert.equal(r.status, 409, 'a stale UI snapshot cannot silently send browser work to Claude');
  r = await call(app, '/api/send', { from: 'cam', to: 'auto', capability: 'computer-use', text: 'Observe' });
  assert.equal(r.status, 409);
  r = await call(app, '/api/send', { from: 'cam', to: 'auto', capability: 'unknown', text: 'Observe' });
  assert.equal(r.status, 400);
  r = await call(app, '/api/send', { from: 'liaison', to: 'auto', capability: 'computer-use', text: 'Observe' }, LIAISON_TOKEN);
  assert.equal(r.status, 403);
});


test('ordinary heartbeat does not acknowledge delivery; paused inbox does not expose tasks', async () => {
  const calls = [];
  const {db, store, dispatch, clock} = setup(async (...args) => { calls.push(args); return 'q'; });
  store.send({from:'cam', to:'gpt', text:'private task'});
  dispatch.scan(); await dispatch.settled();
  clock.t += 1000;
  db.prepare('INSERT INTO status(agent, news_at) VALUES (?, ?)').run('gpt', new Date(clock.t).toISOString());
  dispatch.scan(); await dispatch.settled();
  assert.equal(dispatch.status('gpt').state, 'queued');
  dispatch.pause('gpt');
  assert.deepEqual(dispatch.inbox('gpt'), {paused:true, to_you:[], results:[], noted:[]});
  assert.throws(() => dispatch.checkpoint('gpt', 1, 'working'), /paused/);
  assert.equal(calls.length, 1);
});

test('compact inbox, one active task, durable checkpoints, changed blocker and fresh-chat guard', async () => {
  const calls = [];
  const {db, store, dispatch, args, clock} = setup(async (...a) => { calls.push(a); return 'q'; });
  store.send({from:'cam', to:'gpt', text:'A'.repeat(10000)});
  store.send({from:'cam', to:'gpt', text:'Second task'});
  dispatch.scan(); await dispatch.settled(); clock.t += 1000;
  assert.ok(JSON.stringify(dispatch.inbox('gpt', 0, token(calls[0][1]))).length < 1000);
  assert.equal(dispatch.status('gpt').state, 'consumed');
  dispatch.checkpoint('gpt', 1, 'working', 'Next: download');
  assert.throws(() => dispatch.checkpoint('gpt', 2, 'working'), /Another task/);
  assert.throws(() => dispatch.checkpoint('gpt', 1, 'done'), /Reply/);
  dispatch.checkpoint('gpt', 1, 'blocked', 'Needs device approval');
  assert.throws(() => dispatch.checkpoint('gpt', 1, 'working'), /no changed instructions/);
  const restarted = createDesktopDispatch(args);
  assert.equal(restarted.read('gpt', 1).checkpoint.checkpoint, 'Needs device approval');
  store.edit(1, 'New authorization');
  restarted.checkpoint('gpt', 1, 'working');
  restarted.checkpoint('gpt', 1, 'ready', 'Saved file /tmp/example; next verify');
  db.prepare('UPDATE desktop_workers SET tasks_started = 8').run();
  assert.equal(restarted.inbox('gpt').context_due, true);
  assert.throws(() => restarted.checkpoint('gpt', 2, 'working'), /Context handoff/);
  restarted.pause('gpt');
  const fresh = '11111111-1111-1111-1111-111111111111';
  assert.equal(restarted.handoff('gpt', fresh).paused, true);
  const again = createDesktopDispatch(args);
  assert.equal(again.status('gpt').context_due, false);
  assert.equal(again.read('gpt', 1).checkpoint.checkpoint, 'Saved file /tmp/example; next verify');
  assert.equal(again.status('gpt').paused, true);
});


test('finishing one task rearms unprocessed tasks from the same wakeup, without retrying blockers', async () => {
  const calls = [];
  const {store, dispatch, clock} = setup(async (...a) => {calls.push(a); return 'q';});
  store.send({from:'cam', to:'gpt', text:'First'});
  store.send({from:'cam', to:'gpt', text:'Second'});
  dispatch.scan(); await dispatch.settled(); clock.t += 1000;
  dispatch.inbox('gpt', 0, token(calls[0][1]));
  dispatch.checkpoint('gpt', 1, 'working');
  dispatch.scan(); await dispatch.settled();
  assert.equal(calls.length, 1);
  dispatch.checkpoint('gpt', 1, 'blocked', 'User device approval needed');
  dispatch.scan(); await dispatch.settled();
  assert.equal(calls.length, 2);
  assert.match(calls[1][1], /memo:2:/);
  assert.doesNotMatch(calls[1][1], /memo:1:/);
});

test('worker API respects pause, bounds inbox and isolates a selected task', async () => {
  const {app, store, db} = makeApp({config, desktop: ({db,store}) => createDesktopDispatch({db,store,config,root:'/tmp',owner:'cam',queue:async () => 'fake'})});
  for (let i=0;i<25;i++) store.send({from:'cam',to:'gpt',text:'Task '+i+' '+ 'x'.repeat(1000)});
  let r = await call(app, '/api/agent/pause', {name:'gpt',by:'cam'});
  assert.equal(r.status, 200);
  r = await call(app, '/api/news?for=gpt');
  assert.equal(r.data.paused, true); assert.deepEqual(r.data.to_you, []);
  r = await call(app, '/api/worker', {action:'checkpoint',name:'gpt',id:1,state:'working'});
  assert.equal(r.status, 409);
  db.prepare("UPDATE desktop_workers SET paused=0 WHERE agent='gpt'").run();
  r = await call(app, '/api/worker', {action:'inbox',name:'gpt'});
  assert.equal(r.data.to_you.length, 20); assert.equal(r.data.next_offset, 20);
  assert.ok(JSON.stringify(r.data).length < 6000);
  r = await call(app, '/api/worker', {action:'inbox',name:'gpt',offset:20});
  assert.equal(r.data.to_you.length, 5);
  r = await call(app, '/api/worker', {action:'read',name:'gpt',id:1});
  assert.equal(r.data.memo.text, store.get(1).text);
  r = await call(app, '/api/worker', {action:'inbox',name:'gpt'}, LIAISON_TOKEN);
  assert.equal(r.status, 403);
});

test('a turn that works through several tasks gets one more wakeup at most, not one per task', async () => {
  const calls = [];
  const {store, dispatch, clock} = setup(async (...a) => { calls.push(a); return `q${calls.length}`; });
  for (const text of ['T1', 'T2', 'T3', 'T4']) store.send({from:'cam', to:'gpt', text});
  dispatch.scan(); await dispatch.settled();
  // One Codex turn: the wakeup starts it, then the worker reads its inbox without a token between tasks.
  clock.t += 1000; dispatch.inbox('gpt', 0, token(calls[0][1]));
  for (const id of [1, 2, 3, 4]) {
    if (id > 1) { clock.t += 1000; dispatch.inbox('gpt'); }
    dispatch.checkpoint('gpt', id, 'working');
    clock.t += 1000; store.reply(id, 'Done', 'gpt');
    dispatch.checkpoint('gpt', id, 'done');
    clock.t += 31000; dispatch.scan(); await dispatch.settled();
  }
  assert.equal(calls.length, 2, 'the wakeup queued during the turn waits for it; no second one is stacked behind it');
  // The turn ends; Codex delivers the waiting wakeup, which finds nothing left and clears.
  clock.t += 1000; dispatch.inbox('gpt', 0, token(calls[1][1]));
  dispatch.scan(); await dispatch.settled();
  assert.equal(calls.length, 2);
  assert.equal(dispatch.status('gpt').unpicked, null);
});

test('an inbox read before codex queue returns counts as the pickup of that wakeup', async () => {
  const calls = [];
  let dispatch;
  const ctx = setup(async (...a) => {
    calls.push(a);
    ctx.clock.t += 1000; dispatch.inbox('gpt', 0, token(a[1])); ctx.clock.t += 3000;
    return `q${calls.length}`;
  });
  dispatch = ctx.dispatch;
  ctx.store.send({from:'cam', to:'gpt', text:'T1'});
  dispatch.scan(); await dispatch.settled();
  assert.equal(dispatch.status('gpt').unpicked, null);
  ctx.store.send({from:'cam', to:'gpt', text:'T2'});
  dispatch.scan(); await dispatch.settled();
  assert.equal(calls.length, 2, 'the next arrival is not held back');
  ctx.clock.t += 61 * MIN; dispatch.scan(); await dispatch.settled();
  assert.deepEqual(ctx.store.list('cam').map(m => m.title), [], 'no stall alarm');
});

test('a chat that keeps reading its inbox during a long turn gets no stall alarm', async () => {
  const calls = [];
  const {store, dispatch, clock} = setup(async (...a) => { calls.push(a); return `q${calls.length}`; }, { names: ['cam', 'gpt', 'main'] });
  store.send({from:'cam', to:'gpt', text:'T1'});
  dispatch.scan(); await dispatch.settled();
  // 70 minutes: contact holds the alarm back for 60 minutes after the queue time, then the 15 minutes run.
  for (let i = 0; i < 7; i++) { clock.t += 10 * MIN; dispatch.inbox('gpt'); dispatch.scan(); await dispatch.settled(); }
  assert.deepEqual(store.list('cam').map(m => m.title), []);
  assert.deepEqual(store.list('main').map(m => m.title), []);
  assert.notEqual(dispatch.status('gpt').unpicked, null, 'a read without the token is contact, not pickup');
});

const alarms = (store, to) => store.list(to).filter(m => /not picked up work/.test(m.title || ''));

test('a lost wakeup: after the alarm, an inbox read without the token is the pickup and ends the stall', async () => {
  const calls = [];
  const {db, store, dispatch, clock} = setup(async (...a) => { calls.push(a); return `q${calls.length}`; }, { names: ['cam', 'gpt', 'main'] });
  store.send({from:'cam', to:'gpt', text:'T1'});
  dispatch.scan(); await dispatch.settled();
  // Codex lost the message. Nothing reads the inbox; main and the owner get their memos.
  clock.t += 61 * MIN; dispatch.scan(); await dispatch.settled();
  assert.equal(alarms(store, 'main').length, 1);
  assert.equal(alarms(store, 'cam').length, 1);
  // The owner types "Resume. Process the gpt queue now." in the chat: the worker reads its inbox with no token.
  clock.t += 1000;
  assert.equal(dispatch.inbox('gpt').counts.tasks, 1);
  assert.equal(dispatch.status('gpt').unpicked, null, 'the read ended the stall');
  assert.equal(alarms(store, 'cam').length, 0, "the owner's memo closed by itself");
  assert.equal(db.prepare('SELECT alarm FROM desktop_workers').get().alarm, 0);
  dispatch.checkpoint('gpt', 1, 'working'); clock.t += 1000; store.reply(1, 'Done', 'gpt'); dispatch.checkpoint('gpt', 1, 'done');
  // The next task gets its wakeup, and that one follows the token rule again.
  store.send({from:'cam', to:'gpt', text:'T2'});
  clock.t += 31000; dispatch.scan(); await dispatch.settled();
  assert.equal(calls.length, 2, 'a new wakeup is queued');
  clock.t += 1000; dispatch.inbox('gpt');
  assert.notEqual(dispatch.status('gpt').unpicked, null, 'no alarm now: a read without the token is contact only');
});

test('contact holds the alarm back for 60 minutes at most; then the alarm fires and the next read frees the queue', async () => {
  const calls = [];
  const {store, dispatch, clock} = setup(async (...a) => { calls.push(a); return `q${calls.length}`; }, { names: ['cam', 'gpt', 'main'] });
  store.send({from:'cam', to:'gpt', text:'T1'});
  dispatch.scan(); await dispatch.settled();
  // The wakeup is lost, and something reads the inbox without a token every 10 minutes.
  const poll = async () => { clock.t += 10 * MIN; dispatch.inbox('gpt'); dispatch.scan(); await dispatch.settled(); };
  for (let i = 0; i < 7; i++) await poll();
  assert.equal(alarms(store, 'main').length, 0, '70 minutes: held back');
  assert.notEqual(dispatch.status('gpt').unpicked, null);
  await poll();
  assert.equal(alarms(store, 'main').length, 1, '80 minutes: 60 of contact and 15 more are over');
  assert.equal(alarms(store, 'cam').length, 0);
  store.send({from:'cam', to:'gpt', text:'T2'});
  await poll();
  assert.equal(calls.length, 2, 'the read after the alarm was the pickup, so the new task got its wakeup');
  for (let i = 0; i < 12; i++) await poll();
  assert.equal(alarms(store, 'cam').length, 0, 'the owner gets no memo while the reads go on');
});

test('the wakeup command is in backticks, and a token copied badly is no error', async () => {
  const calls = [];
  const {store, dispatch, clock} = setup(async (...a) => { calls.push(a); return `q${calls.length}`; });
  store.send({from:'cam', to:'gpt', text:'T1'});
  dispatch.scan(); await dispatch.settled();
  assert.match(calls[0][1], /Run `\S.* worker inbox --as gpt --wakeup [a-f0-9]{8}` /);
  const t = token(calls[0][1]);
  // Not the token: contact only, and the inbox still comes back.
  for (const bad of ['', 'TOKEN', 'zzzzzzzz', t.slice(0, 7), 12345678, [t], {}]) {
    clock.t += 1000;
    assert.equal(dispatch.inbox('gpt', 0, bad).counts.tasks, 1);
    assert.notEqual(dispatch.status('gpt').unpicked, null, `${JSON.stringify(bad)} is no pickup`);
  }
  // The token with the full stop or the backtick next to it, in capitals: still the token.
  clock.t += 1000; dispatch.inbox('gpt', 0, ` ${t.toUpperCase()}\`. `);
  assert.equal(dispatch.status('gpt').unpicked, null);
});
