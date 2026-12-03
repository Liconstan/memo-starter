import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { makeApp, call, TOKEN, LIAISON_TOKEN, ROOT } from './helpers.js';
import { statusMemoRefs } from '../src/agents.js';

// Each answer reaches the owner as a linked memo (audit fix D3, memo SYS-178):
// 1. memo status records the memo that its text names, and a memo to the owner with no --re takes it as its origin;
// 2. an agent cannot close a memo from the owner before a memo from that agent to the owner has --re <id>, unless
//    the close says --routine or --cancelled.
const task = (app, text = 'Find the price of the room.', to = 'main') => call(app, '/api/send', { from: 'cam', to, text }).then((r) => r.data.memo);
const answer = (app, fields = {}) => call(app, '/api/send', { from: 'main', to: 'cam', impact: 2, effort: 'micro', text: 'The room costs 40 dollars.', ...fields });
const status = (app, text, agent = 'main') => call(app, '/api/status', { agent, text }).then((r) => r.data);

test('statusMemoRefs: "memo N" first, then a code, then a number in brackets', () => {
  assert.deepEqual(statusMemoRefs('Memo 1941: the audit fixes'), [{ id: 1941 }]);
  assert.deepEqual(statusMemoRefs('Audit fixes (1941)'), [{ id: 1941 }]);
  assert.deepEqual(statusMemoRefs('sys-178: audit fixes'), [{ ws: 'SYS', n: 178 }]);
  assert.deepEqual(statusMemoRefs('Fixes (12) for SYS-178, see memo #1941 and memo 7'), [{ id: 1941 }, { id: 7 }, { ws: 'SYS', n: 178 }, { id: 12 }]);
  // No memo: a plain number, a date, a word with a hyphen, a number in brackets with other text.
  assert.deepEqual(statusMemoRefs('I update the README, 3 files, 2026-11-18, half-day (about 40 minutes)'), []);
  assert.deepEqual(statusMemoRefs(undefined), []);
});

test('status records the memo it names, and a memo to the owner with no re takes it as its origin', async () => {
  const { app, store } = makeApp();
  const t = await task(app);
  assert.deepEqual(await status(app, `Memo ${t.id}: I look for the price.`), { name: 'main', saved: true, memo: { id: 1, code: null } });
  const sent = (await answer(app)).data;
  assert.deepEqual(sent.memo.re, [1]);
  assert.deepEqual(sent.re_filled, { id: 1, code: null });
  assert.deepEqual(store.thread(1).memos.map((m) => m.id), [1, sent.memo.id], 'the answer is in the thread of the task');
  // no_re: no origin, and the answer says nothing of a fill.
  const alone = (await answer(app, { text: 'A different subject.', no_re: true })).data;
  assert.deepEqual(alone.memo.re, []);
  assert.equal('re_filled' in alone, false);
  assert.equal((await answer(app, { no_re: 'yes' })).status, 400);
  // A memo that names its origin keeps it.
  const other = await task(app, 'A second task.');
  const named = (await answer(app, { re: String(other.id) })).data;
  assert.deepEqual(named.memo.re, [other.id]);
  assert.equal('re_filled' in named, false);
  // Only a memo from the agent to the owner is filled: not a memo to an agent, not a memo of the owner.
  assert.deepEqual((await call(app, '/api/send', { from: 'main', to: 'liaison', text: 'For you.' })).data.memo.re, []);
  assert.deepEqual((await call(app, '/api/send', { from: 'cam', to: 'main', text: 'One more.' })).data.memo.re, []);
  // The status of one agent does nothing for a different sender.
  assert.deepEqual((await call(app, '/api/send', { from: 'liaison', to: 'cam', impact: 2, effort: 'micro', text: 'From the liaison.' })).data.memo.re, []);
});

test('status takes "(N)" and a code, and the filled memo stays in the workstream of the task', async () => {
  const { app } = makeApp();
  const t = (await call(app, '/api/send', { from: 'cam', to: 'main', text: 'Check the grant sheet.', ws: 'OPS' })).data.memo;
  assert.deepEqual((await status(app, 'Grant sheet check (1)')).memo, { id: 1, code: 'OPS-1' });
  assert.deepEqual((await status(app, 'ops-1: grant sheet check')).memo, { id: 1, code: 'OPS-1' });
  const sent = (await answer(app)).data;
  assert.deepEqual([sent.memo.re, sent.memo.code, sent.re_filled], [[t.id], 'OPS-2', { id: 1, code: 'OPS-1' }]);
});

test('status records only a memo of the agent: an open memo to it, or a memo it sent', async () => {
  const { app } = makeApp();
  await task(app, 'For the liaison.', 'liaison'); // 1: not a memo of main
  const mine = (await answer(app, { text: 'A plan. Is it right?' })).data.memo; // 2: main sent it
  // No such memo, a memo of a different agent, a year in brackets: no current memo, and no origin.
  for (const text of ['Memo 99: work', 'Memo 1: work', 'Residency plan (2026)', 'GPT-5 test', 'I update the README.']) {
    assert.equal((await status(app, text)).memo, null, text);
    assert.deepEqual((await answer(app, { text: 'A memo.' })).data.memo.re, [], text);
  }
  // The first memo of the agent in the line wins.
  assert.deepEqual((await status(app, 'Memo 1 and memo 2: work')).memo, { id: 2, code: null });
  // The owner answered the memo of the agent, and the work goes on: the next memo continues it.
  await call(app, '/api/reply', { id: mine.id, text: 'Yes, do it.', by: 'cam' });
  assert.deepEqual((await status(app, `Memo ${mine.id}: I do the plan.`)).memo, { id: 2, code: null });
  assert.deepEqual((await answer(app, { text: 'The plan is done.' })).data.memo.re, [2]);
  // A status line with no memo ends the current memo.
  assert.equal((await status(app, 'Idle.')).memo, null);
  assert.deepEqual((await answer(app, { text: 'Later.' })).data.memo.re, []);
  // A closed task is not a memo of the agent any more.
  const t = await task(app);
  await call(app, '/api/close', { id: t.id, by: 'main', cancelled: true });
  assert.equal((await status(app, `Memo ${t.id}: work`)).memo, null);
});

test('a status line that stays after the close of its task fills no later memo', async () => {
  const { app } = makeApp();
  const t = await task(app);
  await status(app, `Memo ${t.id}: I look for the price.`);
  await answer(app);
  assert.equal((await call(app, '/api/close', { id: t.id, text: 'Sent.', by: 'main' })).status, 200);
  const later = (await answer(app, { text: 'A new subject, with the old status line.' })).data;
  assert.deepEqual(later.memo.re, []);
  assert.equal('re_filled' in later, false);
});

test('close of a memo from the owner is refused until the agent sent a memo with re, and the refusal gives the command', async () => {
  const { app, store, db } = makeApp();
  const closes = () => db.prepare("SELECT * FROM events WHERE kind = 'close' ORDER BY id").all().map((e) => ({ ...JSON.parse(e.payload), actor: e.actor, memo_id: e.memo_id }));
  const t = await task(app);
  // C1 of the audit: the answer only in the text of the close.
  for (const body of [{ id: t.id, text: 'The room costs 40 dollars.', by: 'main' }, { id: t.id, text: 'The room costs 40 dollars.' }]) {
    const refused = await call(app, '/api/close', body);
    assert.equal(refused.status, 409);
    assert.match(refused.data.error, /^Memo 1 is from cam, and no memo from main to cam has --re 1\./);
    assert.match(refused.data.error, /\n {2}memo send --from main --to cam --impact <1-5> --effort <micro\|short\|hour\|half-day\|day> --title "<title>" --re 1 -- </);
    assert.match(refused.data.error, /close it with --routine\. If cam cancelled the task, close it with --cancelled\.$/);
  }
  assert.equal(store.get(t.id).state, 'open');
  assert.deepEqual(closes(), [], 'a refused close leaves no event');
  // C5 of the audit: a memo to the owner with no re does not count. Nor a memo with re that is not from the closing
  // agent, a memo with re that does not go to the owner, or a memo with re to a memo whose id starts the same.
  await answer(app, { no_re: true });
  await call(app, '/api/send', { from: 'liaison', to: 'cam', impact: 2, effort: 'micro', text: 'From the liaison.', re: [t.id] });
  await call(app, '/api/send', { from: 'main', to: 'liaison', text: 'For you.', re: [t.id] });
  for (let i = 0; i < 6; i++) await task(app, 'Filler.', 'liaison'); // ids 5 to 10
  const eleven = await task(app, 'Task eleven.');
  assert.equal(eleven.id, 11);
  await answer(app, { re: [eleven.id] });
  assert.equal((await call(app, '/api/close', { id: t.id, by: 'main' })).status, 409);
  // C2 of the audit: the memo with re is there. A second origin next to it changes nothing.
  await answer(app, { re: `${eleven.id},${t.id}` });
  const closed = await call(app, '/api/close', { id: t.id, text: 'Sent as its own memo.', by: 'main' });
  assert.equal(closed.status, 200);
  assert.equal(closed.data.state, 'closed');
  assert.equal((await call(app, '/api/close', { id: eleven.id })).status, 200, 'with no by, the closing agent is the recipient');
  assert.deepEqual(closes().map((e) => [e.memo_id, e.actor, e.routine, e.cancelled]), [[1, 'main', undefined, undefined], [11, 'main', undefined, undefined]]);
});

test('close --routine and --cancelled need no answer memo, and the event keeps the reason', async () => {
  const { app, db } = makeApp();
  const last = () => { const e = db.prepare("SELECT * FROM events WHERE kind = 'close' ORDER BY id DESC LIMIT 1").get(); return { actor: e.actor, ...JSON.parse(e.payload) }; };
  // C3 of the audit: a scheduled memo in the name of the owner.
  for (const text of ['Nightly second brain sync.', 'Daily review', 'Focus card refresh', 'Meeting ended: Weekly sync. Do the follow-ups.']) {
    const t = await task(app, text);
    assert.equal((await call(app, '/api/close', { id: t.id, by: 'main' })).status, 409, text);
    assert.equal((await call(app, '/api/close', { id: t.id, text: 'Done.', by: 'main', routine: true })).status, 200, text);
    assert.deepEqual([last().actor, last().routine, last().cancelled], ['main', true, undefined]);
  }
  // C4 of the audit: the owner took the task back.
  const t = await task(app, 'Answer the phishing replies.');
  assert.equal((await call(app, '/api/close', { id: t.id, by: 'main', cancelled: true })).status, 200);
  assert.deepEqual([last().routine, last().cancelled], [undefined, true]);
  // The reasons are true or false, nothing else.
  const u = await task(app);
  for (const body of [{ routine: 'yes' }, { cancelled: 1 }]) {
    const bad = await call(app, '/api/close', { id: u.id, by: 'main', ...body });
    assert.equal(bad.status, 400);
    assert.match(bad.data.error, /must be true or false/);
  }
  assert.equal((await call(app, '/api/close', { id: u.id, by: 'main', routine: false })).status, 409);
});

test('the check is only for an agent that closes a memo from the owner', async () => {
  const { app } = makeApp();
  // The owner closes her own memo to an agent.
  const own = await task(app);
  assert.equal((await call(app, '/api/close', { id: own.id, by: 'cam' })).status, 200);
  // The owner closes a memo to her, with and without by.
  const toCam = (await answer(app)).data.memo;
  assert.equal((await call(app, '/api/close', { id: toCam.id, by: 'cam' })).status, 200);
  const toCam2 = (await answer(app)).data.memo;
  assert.equal((await call(app, '/api/close', { id: toCam2.id })).status, 200);
  // A memo from an agent or from Discord to an agent.
  const fromMain = (await call(app, '/api/send', { from: 'main', to: 'liaison', text: 'For you.' })).data.memo;
  assert.equal((await call(app, '/api/close', { id: fromMain.id }, LIAISON_TOKEN)).status, 200);
  const fromDiscord = (await call(app, '/api/send', { from: 'discord', to: 'liaison', text: 'Discord, someone: hello' })).data.memo;
  assert.equal((await call(app, '/api/close', { id: fromDiscord.id, text: 'Read.' }, LIAISON_TOKEN)).status, 200);
  // The liaison is an agent too: a memo from the owner to it needs the answer, and the liaison token cannot name
  // the owner as the one who closes.
  const forLiaison = await task(app, 'A task for the liaison.', 'liaison');
  const refused = await call(app, '/api/close', { id: forLiaison.id, by: 'cam' }, LIAISON_TOKEN);
  assert.equal(refused.status, 409);
  assert.ok(refused.data.error.includes(`  memo send --from liaison --to cam --impact <1-5> --effort <micro|short|hour|half-day|day> --title "<title>" --re ${forLiaison.id} -- `));
  await call(app, '/api/send', { from: 'liaison', to: 'cam', impact: 2, effort: 'micro', text: 'The answer.', re: [forLiaison.id] }, LIAISON_TOKEN);
  assert.equal((await call(app, '/api/close', { id: forLiaison.id }, LIAISON_TOKEN)).status, 200);
  // A memo that is not open keeps its own message, and a memo that does not exist too.
  assert.equal((await call(app, '/api/close', { id: own.id, by: 'main' })).data.error, `Memo ${own.id} is closed. It cannot change.`);
  assert.equal((await call(app, '/api/close', { id: 99, by: 'main' })).status, 404);
});

test('a request of the owner that came through Discord is a memo from the owner: its close needs the answer', async () => {
  const { app, store } = makeApp();
  store.send({ from: 'discord', to: 'liaison', text: 'Discord, Cam (the owner): add a page', trusted: true });
  const forwarded = (await call(app, '/api/forward', { id: 1 })).data.memo;
  assert.deepEqual([forwarded.sender, forwarded.recipient], ['cam', 'main']);
  assert.equal((await call(app, '/api/close', { id: forwarded.id, text: 'The page is there.', by: 'main' })).status, 409);
  await status(app, `Memo ${forwarded.id}: I add the page.`);
  assert.deepEqual((await answer(app, { text: 'The page is there.' })).data.memo.re, [forwarded.id]);
  assert.equal((await call(app, '/api/close', { id: forwarded.id, text: 'Sent.', by: 'main' })).status, 200);
});

// The same through the client, as an agent runs it.
const run = promisify(execFile);
const CLI = join(ROOT, 'scripts', 'memo.mjs');
async function withServer(fn) {
  const made = makeApp();
  const server = await new Promise((done) => { const s = serve({ fetch: made.app.fetch, hostname: '127.0.0.1', port: 0 }, () => done(s)); });
  const url = `http://127.0.0.1:${server.address().port}`;
  const memo = async (args) => {
    try {
      const { stdout, stderr } = await run('node', [CLI, ...args], { env: { ...process.env, MEMO_URL: url, MEMO_TOKEN: TOKEN } });
      return { code: 0, stdout, stderr };
    } catch (e) {
      return { code: e.code, stdout: e.stdout, stderr: e.stderr };
    }
  };
  try { await fn({ ...made, memo }); } finally { server.close(); }
}
const SEND = ['send', '--from', 'main', '--to', 'cam', '--impact', '2', '--effort', 'micro'];

test('the client: status names the current memo, send says that it filled --re, and --no-re turns it off', () => withServer(async ({ memo, store }) => {
  store.send({ from: 'cam', to: 'main', text: 'Find the price of the room.', ws: 'OPS' });
  assert.equal((await memo(['status', '--as', 'main', 'I update the README.'])).stdout, 'The status is saved.\n');
  const plain = await memo([...SEND, 'No status memo yet.']);
  assert.equal(plain.stdout, 'Memo 2 is sent to cam.\n');
  assert.equal((await memo(['status', '--as', 'main', 'Memo 1: I look for the price.'])).stdout,
    'The status is saved. Your current memo is 1 OPS-1: memo send to the owner with no --re gets --re 1.\n');
  const sent = await memo([...SEND, '--title', 'Room price', 'The room costs 40 dollars.']);
  assert.equal(sent.code, 0);
  assert.equal(sent.stdout, 'Memo 3 OPS-2 is sent to cam.\n--re 1 OPS-1 filled from your status. For a memo on a different subject, use --no-re.\n');
  assert.deepEqual(store.get(3).re, [1]);
  const alone = await memo([...SEND, '--no-re', 'A different subject.']);
  assert.equal(alone.stdout, 'Memo 4 is sent to cam.\n');
  assert.deepEqual(store.get(4).re, []);
  // --no-re is a switch: the word after it is text, in each place of the command.
  const first = await memo(['send', '--no-re', '--from', 'main', '--to', 'cam', '--impact', '2', '--effort', 'micro', 'Switch', 'first.']);
  assert.equal(first.stdout, 'Memo 5 is sent to cam.\n');
  assert.equal(store.get(5).text, 'Switch first.');
  // A memo with its own --re says nothing of a fill.
  assert.equal((await memo([...SEND, '--re', '2', 'With its own origin.'])).stdout, 'Memo 6 is sent to cam.\n');
  assert.deepEqual(store.get(6).re, [2]);
}));

test('the client: close of a memo from the owner prints the command to run, then closes; --routine and --cancelled close at once', () => withServer(async ({ memo, store }) => {
  for (const text of ['Find the price of the room.', 'Nightly second brain sync.', 'Answer the phishing replies.', 'One more.']) store.send({ from: 'cam', to: 'main', text });
  const refused = await memo(['close', '1', '--as', 'main', 'The room costs 40 dollars.']);
  assert.equal(refused.code, 1);
  assert.equal(refused.stdout, '');
  assert.match(refused.stderr, /Memo 1 is from cam, and no memo from main to cam has --re 1\./);
  assert.match(refused.stderr, /^ {2}memo send --from main --to cam --impact <1-5> --effort <micro\|short\|hour\|half-day\|day> --title "<title>" --re 1 -- /m);
  assert.equal(store.get(1).state, 'open');
  // The command of the refusal, filled in.
  assert.equal((await memo(['send', '--from', 'main', '--to', 'cam', '--impact', '2', '--effort', 'micro', '--title', 'Room price', '--re', '1', '--', 'The room costs 40 dollars.'])).code, 0);
  assert.match((await memo(['close', '1', '--as', 'main', 'Sent as memo 5.'])).stdout, /Memo 1 is closed\./);
  assert.equal(store.get(1).reply, 'Sent as memo 5.');
  // The switches, before or after the text.
  assert.equal((await memo(['close', '2'])).code, 1);
  assert.match((await memo(['close', '2', '--routine', 'The sync ran.'])).stdout, /Memo 2 is closed\./);
  assert.equal(store.get(2).reply, 'The sync ran.');
  assert.match((await memo(['close', '3', 'She took it back.', '--cancelled'])).stdout, /Memo 3 is closed\./);
  assert.equal(store.get(3).reply, 'She took it back.');
  const two = await memo(['close', '4', '--routine', '--cancelled']);
  assert.equal(two.code, 1);
  assert.match(two.stderr, /Give --routine or --cancelled, not the two\./);
  assert.equal(store.get(4).state, 'open');
}));

test('the help of the client names the new switches', () => withServer(async ({ memo }) => {
  const help = await memo(['nothing']);
  const text = help.stdout + help.stderr;
  assert.match(text, /\[--re <id>,<id> \| --no-re\]/);
  assert.match(text, /memo close <id> \[--routine \| --cancelled\] \[<text>\]/);
  assert.match(text, /--re 1941 filled from your status/);
  assert.match(text, /--routine closes a scheduled memo/);
}));
