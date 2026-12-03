import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { MemoError, SERVER_ACTOR } from './memos.js';
// The names the pages show for the agents (memo 1408): gpt is Landon.
import { displayName } from '../ui/agentstate.js';

const exec = promisify(execFile);

// Uses the saved desktop session, not a new CLI model. Never use --resume here:
// that can resume on a separate CLI daemon without the desktop's native tools.
export async function queueDesktop(thread, message) {
  const { stdout } = await exec('codex', ['queue', '--thread', thread, '--message', message],
    { timeout: 20000, maxBuffer: 65536 });
  const match = stdout.match(/Queued message ([a-f0-9-]+) for thread ([a-f0-9-]+)\./i);
  if (!match || match[2] !== thread) throw new Error('Codex did not confirm the desktop queue destination.');
  return match[1];
}

// A queued wakeup older than this with no contact gives one memo to the manager, then one to the owner.
export const STALL_MAIN_MS = 15 * 60000;
export const STALL_OWNER_MS = 60 * 60000;
// An inbox read without the wakeup's token (contact) holds back the stall alarm for at most this long after the queue
// time. A turn that still reads its inbox an hour after the wakeup was queued is rare (a worker does a bounded batch),
// and without a limit a wakeup that Codex lost would stay outstanding for good with no alarm, as long as anything
// reads the inbox every few minutes.
export const CONTACT_HOLD_MS = 60 * 60000;
export const resumeLine = (name) => `Resume. Process the ${name} queue now.`;

// A durable outbox of wakeups. Acceptance means queued, never proof of execution.
// Restarting a server must not replay a successfully queued wakeup. An interrupted
// send is ambiguous, so retain it for inspection instead of risking duplicate work.
//
// Delivery acceptance is not execution evidence. A wakeup
// stays 'queued' until the worker explicitly reads its inbox after the queue time (pickup_at); then it is
// 'consumed'. One wakeup is outstanding per worker: later events wait as 'pending'
// and go as one message after that contact. desktop_workers keeps the alarm level of
// the stall and the paused flag, so a restart sends no alarm a second time.
//
// store: src/memos.js, for the alarm memos (no alarm without it). manager: the agent
// that gets the first alarm. arrived(name): the nudge of src/agents.js, for the manager.
export function createDesktopDispatch({ db, config, root, owner, store = null, manager = 'main', arrived: notify = () => {},
  queue = queueDesktop, now = () => new Date(), log = console.error }) {
  db.exec(`CREATE TABLE IF NOT EXISTS desktop_wakeups (
    agent TEXT NOT NULL, thread TEXT NOT NULL, event TEXT NOT NULL,
    state TEXT NOT NULL, at TEXT NOT NULL, queue_id TEXT,
    PRIMARY KEY(agent, thread, event)
  )`);
  // alarm: 0 none, 1 the manager has the memo, 2 the owner has one too. alarm_memo: the open memo to the owner.
  db.exec(`CREATE TABLE IF NOT EXISTS desktop_workers (
    agent TEXT PRIMARY KEY, paused INTEGER NOT NULL DEFAULT 0, alarm INTEGER NOT NULL DEFAULT 0,
    alarm_memo INTEGER, resumed_at TEXT
  )`);
  db.prepare("UPDATE desktop_wakeups SET state = 'uncertain' WHERE state = 'sending'").run();
  const workers = config.filter(a => a.runtime === 'codex-desktop' && a.desktopThread);
  for (const a of workers) db.prepare('INSERT OR IGNORE INTO desktop_workers (agent) VALUES (?)').run(a.name);
  // wakeup: the token in the text of a queued wakeup. The worker gives it back on the inbox read that the wakeup
  // started, so an inbox read in the middle of a turn does not count as the pickup of a wakeup still waiting in Codex.
  if (!db.prepare('PRAGMA table_info(desktop_wakeups)').all().some(c => c.name === 'wakeup')) db.exec('ALTER TABLE desktop_wakeups ADD COLUMN wakeup TEXT');
  // contact_at: the last inbox read of any kind. It shows the chat is alive, so it holds back the stall alarm.
  for (const [column, type] of Object.entries({ pickup_at: 'TEXT', thread: 'TEXT', tasks_started: 'INTEGER NOT NULL DEFAULT 0', context_started: 'TEXT', contact_at: 'TEXT' })) {
    if (!db.prepare('PRAGMA table_info(desktop_workers)').all().some(c => c.name === column)) {
      db.exec(`ALTER TABLE desktop_workers ADD COLUMN ${column} ${type}`);
      if (column === 'context_started') db.exec(`UPDATE desktop_workers SET context_started =
        (SELECT MIN(at) FROM desktop_wakeups WHERE desktop_wakeups.agent = desktop_workers.agent AND queue_id IS NOT NULL)`);
    }
  }
  db.exec(`CREATE TABLE IF NOT EXISTS desktop_tasks (
    agent TEXT NOT NULL, memo_id INTEGER NOT NULL, state TEXT NOT NULL,
    checkpoint TEXT NOT NULL DEFAULT '', updated TEXT NOT NULL, revision TEXT NOT NULL,
    PRIMARY KEY(agent, memo_id)
  )`);
  for (const a of workers) {
    const saved = db.prepare('SELECT thread FROM desktop_workers WHERE agent = ?').get(a.name);
    if (saved.thread) a.desktopThread = saved.thread;
    else db.prepare('UPDATE desktop_workers SET thread = ? WHERE agent = ?').run(a.desktopThread, a.name);
  }
  const inFlight = new Map();
  const insert = db.prepare('INSERT OR IGNORE INTO desktop_wakeups (agent, thread, event, state, at) VALUES (?, ?, ?, ?, ?)');
  const update = db.prepare('UPDATE desktop_wakeups SET state = ?, at = ?, queue_id = ?, wakeup = ? WHERE agent = ? AND thread = ? AND event = ?');
  const worker = (name) => db.prepare('SELECT * FROM desktop_workers WHERE agent = ?').get(name);
  const setWorker = (name, fields) => {
    const keys = Object.keys(fields);
    db.prepare(`UPDATE desktop_workers SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE agent = ?`).run(...keys.map(k => fields[k]), name);
  };
  // The queued wakeups that no contact followed, the oldest first.
  const unpicked = (a) => db.prepare("SELECT event, at FROM desktop_wakeups WHERE agent = ? AND thread = ? AND state = 'queued' ORDER BY at")
    .all(a.name, a.desktopThread);

  function events(name) {
    const at = now().toISOString();
    const incoming = db.prepare("SELECT id, text FROM memos WHERE recipient = ? AND state = 'open' AND (until IS NULL OR until <= ?)").all(name, at)
      .filter(m => { const t = task(name, m.id); return !t || t.state !== 'blocked' || t.revision !== revision(m); });
    const results = db.prepare("SELECT id FROM memos WHERE sender = ? AND state != 'open' AND acked = 0").all(name);
    const notes = db.prepare(`SELECT n.id FROM notes n JOIN memos m ON m.id = n.memo_id
      WHERE m.sender = ? AND m.state = 'open' AND n.author = ? AND n.read = 0`).all(name, owner);
    return [...incoming.map(m => `memo:${m.id}:${createHash('sha256').update(m.text).digest('hex').slice(0, 12)}`),
      ...results.map(m => `result:${m.id}`), ...notes.map(n => `note:${n.id}`)];
  }

  // Explicit inbox pickup after the queue time acknowledges delivery, not task completion. With nothing outstanding the stall
  // is over: the alarm level goes back to 0 and the memo to the owner closes by itself. memo resume --clear is no
  // contact: with no wakeup outstanding after it, the alarm stays until the worker makes contact after the time of
  // the last wakeup (`at` of the rows that were queued, which keep their queue_id, and of a send with no answer).
  function settle(a) {
    const seen = worker(a.name).pickup_at;
    if (seen) {
      db.prepare("UPDATE desktop_wakeups SET state = 'consumed' WHERE agent = ? AND thread = ? AND state = 'queued' AND at <= ?")
        .run(a.name, a.desktopThread, seen);
    }
    const w = worker(a.name);
    if (!w.alarm || unpicked(a).length) return;
    const last = db.prepare("SELECT MAX(at) AS at FROM desktop_wakeups WHERE agent = ? AND thread = ? AND (queue_id IS NOT NULL OR state IN ('sending', 'uncertain'))")
      .get(a.name, a.desktopThread).at;
    if (!seen || (last && !(last < seen))) return;
    if (w.alarm_memo) {
      try { store.close(w.alarm_memo, `${displayName(a.name)} works again.`, SERVER_ACTOR); } catch { /* the owner closed it already */ }
    }
    setWorker(a.name, { alarm: 0, alarm_memo: null });
  }

  // The memos behind the events, for the alarm text: "memo 12, memo 15".
  function memoList(list) {
    const ids = new Set();
    for (const event of list) {
      const [kind, id] = event.split(':');
      const memo = kind === 'note' ? db.prepare('SELECT memo_id FROM notes WHERE id = ?').get(Number(id))?.memo_id : Number(id);
      if (memo) ids.add(memo);
    }
    return [...ids].sort((x, y) => x - y).map(id => `memo ${id}`).join(', ');
  }

  // At most one memo of each level per stall. No alarm when nothing that waits is still actionable.
  function alarm(a, out, wanted) {
    const w = worker(a.name);
    if (!store || w.alarm >= 2) return;
    const waiting = db.prepare("SELECT event FROM desktop_wakeups WHERE agent = ? AND thread = ? AND state IN ('queued', 'pending') ORDER BY at")
      .all(a.name, a.desktopThread).map(x => x.event).filter(e => wanted.includes(e));
    if (!waiting.length) return;
    // A pause is not a stall: after memo resume the time counts from the resume. A chat that still reads its inbox
    // (a long turn, with the wakeup waiting behind it in Codex) is not stalled either, but only up to CONTACT_HOLD_MS
    // after that start: then the time runs, the alarm fires, and the next inbox read counts as the pickup (received).
    const start = Math.max(Date.parse(out[0].at), w.resumed_at ? Date.parse(w.resumed_at) : 0);
    const age = now().getTime() - Math.max(start, Math.min(w.contact_at ? Date.parse(w.contact_at) : 0, start + CONTACT_HOLD_MS));
    const who = displayName(a.name);
    const since = new Intl.DateTimeFormat('en-US', { timeZone: store.timeZone, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
      .format(new Date(out[0].at));
    const ws = store.workstreams && Object.hasOwn(store.workstreams, 'SYS') ? 'SYS' : undefined;
    const pending = `Pending: ${memoList(waiting)}.`;
    if (age >= STALL_MAIN_MS && w.alarm < 1) {
      try {
        store.send({ from: owner, to: manager, impact: 3, effort: 'micro', ws, title: `${who} has not picked up work`,
          text: `Automatic alarm from the Memo server: ${who} (${a.name}) has not picked up work since ${since}. `
            + `Queue delivery was accepted, but the worker has not acknowledged reading its inbox. The cause is not known. ${pending} `
            + `No more wakeups are queued until ${a.name} makes contact. If that takes ${STALL_OWNER_MS / 60000} minutes, `
            + `${owner} gets a memo with the step to open the chat. No reply needed.` });
        notify(manager);
      } catch (err) { log(`desktop stall memo to ${manager}: ${err.message}`); }
      setWorker(a.name, { alarm: 1 });
    }
    if (age >= STALL_OWNER_MS) {
      let memo = null;
      try {
        memo = store.send({ from: config.some(x => x.name === manager) ? manager : a.name, to: owner, impact: 4, effort: 'micro', ws,
          title: `${who} has not picked up work`, next: `Open the chat of ${who} in the Codex app`,
          text: `${who} (${a.name}) has not picked up work since ${since}. Open the chat of ${who} in the Codex app and type: ${resumeLine(a.name)}\n\n`
            + `${pending} This memo closes by itself when ${who} makes contact.` }).memo;
      } catch (err) { log(`desktop stall memo to ${owner}: ${err.message}`); }
      setWorker(a.name, { alarm: 2, alarm_memo: memo?.id ?? null });
    }
  }

  async function drain(a) {
    for (;;) {
      const wanted = events(a.name);
      for (const event of wanted) insert.run(a.name, a.desktopThread, event, 'pending', now().toISOString());
      settle(a);
      // Paused: the events stay pending, nothing is queued and no alarm fires.
      if (worker(a.name).paused || contextDue(a.name) || active(a.name)) return;
      if (db.prepare("SELECT 1 FROM desktop_wakeups WHERE agent = ? AND thread = ? AND state = 'uncertain' LIMIT 1").get(a.name, a.desktopThread)) return;
      // One outstanding wakeup per worker: the next message waits for contact (or memo resume --clear).
      const out = unpicked(a);
      if (out.length) { alarm(a, out, wanted); return; }
      const pending = db.prepare("SELECT event FROM desktop_wakeups WHERE agent = ? AND thread = ? AND state = 'pending'")
        .all(a.name, a.desktopThread).map(x => x.event).filter(e => wanted.includes(e));
      if (!pending.length) return;
      // The time before the send: a worker that is idle may read its inbox before codex queue returns, and that read
      // must count as the pickup of this wakeup.
      const sentAt = now().toISOString();
      const token = randomBytes(4).toString('hex');
      for (const event of pending) update.run('sending', sentAt, null, token, a.name, a.desktopThread, event);
      const message = `Memo arrival for ${a.name} (${pending.slice(0, 5).join(', ')}${pending.length > 5 ? ', more pending' : ''}). Run \`${join(root, 'scripts/memo')} worker inbox --as ${a.name} --wakeup ${token}\` with that token. `
        + `If paused or context_due, stop quietly. Otherwise read the current charter if needed, then use worker read <id> `
        + `and worker checkpoint <id> working before acting. Process one task, checkpoint progress, and reply on its original memo. `
        + `Do not resume a user pause. This is an arrival-triggered wakeup.`;
      try {
        const id = await queue(a.desktopThread, message);
        for (const event of pending) update.run('queued', sentAt, id, token, a.name, a.desktopThread, event);
      } catch {
        // The child might have queued before failing or timing out. No blind retry.
        for (const event of pending) update.run('uncertain', now().toISOString(), null, token, a.name, a.desktopThread, event);
        return;
      }
    }
  }

  function arrived(name) {
    const a = workers.find(w => w.name === name);
    if (!a) return false;
    if (!inFlight.has(name)) {
      const run = drain(a).catch(() => {
        console.error(`Desktop dispatch failed for ${name}; inspect desktop_wakeups before retrying.`);
      }).finally(() => inFlight.delete(name));
      inFlight.set(name, run);
    }
    return true;
  }
  // paused: memo pause holds the wakeups. unpicked: the queue time of the oldest wakeup that no contact followed, or null.
  function status(name) {
    const a = workers.find(w => w.name === name);
    if (!a) return null;
    const latest = db.prepare('SELECT state, at FROM desktop_wakeups WHERE agent = ? AND thread = ? ORDER BY at DESC LIMIT 1').get(name, a.desktopThread);
    const uncertain = db.prepare("SELECT COUNT(*) AS n FROM desktop_wakeups WHERE agent = ? AND thread = ? AND state = 'uncertain'").get(name, a.desktopThread).n;
    return { configured: true, verified: a.desktopVerified === true, model: a.model || null,
      state: uncertain ? 'uncertain' : latest?.state || 'ready', at: latest?.at || null,
      paused: worker(name).paused === 1, context_due: contextDue(name), active: active(name), progress_stale: Boolean(active(name) && now().getTime() - Date.parse(active(name).updated) > STALL_MAIN_MS), unpicked: unpicked(a)[0]?.at || null };
  }
  const known = (name) => {
    const a = workers.find(w => w.name === name);
    if (!a) throw new MemoError(400, `${displayName(name)} is not a desktop worker with a chat to wake.`);
    return a;
  };

  const revision = (m) => createHash('sha256').update(m.text).digest('hex');
  const task = (name, id) => db.prepare('SELECT * FROM desktop_tasks WHERE agent = ? AND memo_id = ?').get(name, id);
  const active = (name) => db.prepare(`SELECT t.memo_id, t.updated FROM desktop_tasks t JOIN memos m ON m.id = t.memo_id
    WHERE t.agent = ? AND t.state = 'working' AND m.state = 'open' AND m.recipient = ? LIMIT 1`).get(name, name) || null;
  // A conservative task/time guard, not a claim to measure Codex tokens.
  const contextDue = (name) => { const w = worker(name); return w.tasks_started >= 8 ||
    Boolean(w.context_started && now().getTime() - Date.parse(w.context_started) >= 24 * 60 * 60000); };
  // An inbox read is the pickup of the outstanding wakeup only when it gives back that wakeup's token, or when no
  // wakeup with a token is outstanding (nothing queued, or a wakeup from before tokens). A read without the token in the
  // middle of a turn is contact only: the wakeup still waits in the Codex queue, and counting it as picked up let the
  // next wakeup be queued behind it, one for each task of the turn.
  // After the stall alarm has fired (alarm >= 1) any inbox read is the pickup. Contact holds the alarm back during a
  // turn, so a fired alarm means the wakeup is lost or the worker dropped the token; the owner's step ("Resume. Process
  // the queue now.") gives a read without a token, and it must end the stall.
  function received(name, wakeup = null) {
    const a = known(name);
    const at = now().toISOString();
    const tokens = db.prepare("SELECT DISTINCT wakeup FROM desktop_wakeups WHERE agent = ? AND thread = ? AND state IN ('queued', 'sending') AND wakeup IS NOT NULL")
      .all(a.name, a.desktopThread).map(r => r.wakeup);
    const pickup = !tokens.length || tokens.includes(wakeup) || worker(name).alarm >= 1;
    setWorker(name, pickup ? { contact_at: at, pickup_at: at } : { contact_at: at });
    settle(a);
  }
  // The token as the worker gave it back. A model may copy it with the backtick or the full stop next to it, or in
  // capitals: that is still the token. Anything else is no token (contact only), never an error: an inbox read that
  // fails gives the worker no inbox and Memo no contact.
  const tokenOf = (wakeup) => (typeof wakeup === 'string' && wakeup.trim().toLowerCase().match(/^[`'"]?([a-f0-9]{8})[`'".,;:]*$/)?.[1]) || null;
  function inbox(name, offset = 0, wakeup = null) {
    if (!Number.isInteger(offset) || offset < 0) throw new MemoError(400, 'Offset must be a nonnegative integer.');
    known(name);
    if (worker(name).paused) return { paused: true, to_you: [], results: [], noted: [] };
    received(name, tokenOf(wakeup));
    const news = store.news(name);
    const short = m => ({ id: m.id, sender: m.sender, title: (m.title || m.text.split('\n')[0]).slice(0, 160),
      state: m.state, progress: task(name, m.id)?.state || 'ready' });
    return { paused: false, context_due: contextDue(name), active: active(name),
      counts: { tasks: news.to_you.length, results: news.results.length, notes: news.noted.length },
      next_offset: Math.max(news.to_you.length, news.results.length, news.noted.length) > offset + 20 ? offset + 20 : null,
      to_you: news.to_you.slice(offset, offset + 20).map(short), results: news.results.slice(offset, offset + 20).map(short), noted: news.noted.slice(offset, offset + 20).map(short) };
  }
  function read(name, id) {
    known(name);
    const m = store.get(id);
    if (m.recipient !== name && m.sender !== name) throw new MemoError(403, 'This memo does not belong to this worker.');
    return { paused: Boolean(worker(name).paused), memo: m, checkpoint: task(name, m.id) || null };
  }
  function checkpoint(name, id, state, text = '') {
    known(name);
    const m = store.get(id);
    if (m.recipient !== name) throw new MemoError(403, 'Only assigned tasks can be checkpointed.');
    if (!['working', 'ready', 'blocked', 'done'].includes(state)) throw new MemoError(400, 'State must be working, ready, blocked or done.');
    if (typeof text !== 'string' || text.length > 4000) throw new MemoError(400, 'Checkpoint must be at most 4000 characters.');
    if (state === 'done' && m.state === 'open') throw new MemoError(409, 'Reply on the original memo before marking done.');
    const previous = task(name, m.id);
    if (state === 'working') {
      if (worker(name).paused) throw new MemoError(409, 'Worker is paused.');
      if (m.state !== 'open' || (m.until && m.until > now().toISOString())) throw new MemoError(409, 'Task is not actionable.');
      if (contextDue(name)) throw new MemoError(409, 'Context handoff required. Save checkpoints and bind a fresh chat while paused.');
      const busy = active(name);
      if (busy && busy.memo_id !== m.id) throw new MemoError(409, 'Another task is working. Checkpoint it before switching.');
      if (previous?.state === 'blocked' && previous.revision === revision(m)) throw new MemoError(409, 'Blocked task has no changed instructions. Explicitly mark ready only after new evidence.');
      if (previous?.state !== 'working') {
        const w = worker(name);
        setWorker(name, { tasks_started: w.tasks_started + 1, context_started: w.context_started || now().toISOString() });
      }
    }
    db.prepare(`INSERT INTO desktop_tasks (agent, memo_id, state, checkpoint, updated, revision) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(agent, memo_id) DO UPDATE SET state=excluded.state, checkpoint=excluded.checkpoint,
      updated=excluded.updated, revision=excluded.revision`).run(name, m.id, state, text || previous?.checkpoint || '', now().toISOString(), revision(m));
    if (state !== 'working') {
      const a = known(name);
      // Other tasks may have shared the consumed inbox wakeup. Release them for the next bounded batch.
      for (const event of events(name).filter(e => e.startsWith('memo:'))) {
        db.prepare("UPDATE desktop_wakeups SET state = 'pending' WHERE agent = ? AND thread = ? AND event = ? AND state = 'consumed'")
          .run(name, a.desktopThread, event);
      }
    }
    return task(name, m.id);
  }
  function handoff(name, thread) {
    const a = known(name);
    if (!worker(name).paused || inFlight.has(name)) throw new MemoError(409, 'Pause the worker and wait for dispatch to settle first.');
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(thread || '') || thread === a.desktopThread)
      throw new MemoError(400, 'Supply a different, verified desktop chat UUID.');
    if (active(name)) throw new MemoError(409, 'Save the active task as ready or blocked before handoff.');
    setWorker(name, { thread, tasks_started: 0, context_started: null, pickup_at: null });
    a.desktopThread = thread;
    return { name, thread, paused: true };
  }
  function pause(name) {
    known(name);
    setWorker(name, { paused: 1 });
    return { name, paused: true };
  }
  // The pending events go as one message. clear: an outstanding wakeup counts as lost, so the message goes now and
  // not after the next contact of the worker. The events of the lost wakeup that are still wanted go back to
  // 'pending' and are in that message; the others are 'cleared'.
  function resume(name, { clear = false } = {}) {
    const a = known(name);
    if (worker(name).paused) {
      const wanted = events(name);
      for (const event of wanted) db.prepare("UPDATE desktop_wakeups SET state = 'pending' WHERE agent = ? AND thread = ? AND event = ? AND state = 'consumed'").run(name, a.desktopThread, event);
    }
    setWorker(name, { paused: 0, resumed_at: now().toISOString() });
    if (clear) {
      const wanted = events(name);
      const set = db.prepare("UPDATE desktop_wakeups SET state = ? WHERE agent = ? AND thread = ? AND event = ? AND state = 'queued'");
      for (const { event } of unpicked(a)) set.run(wanted.includes(event) ? 'pending' : 'cleared', name, a.desktopThread, event);
    }
    arrived(name);
    return { name, paused: false, cleared: clear };
  }
  return { arrived, status, pause, resume, received, inbox, read, checkpoint, handoff, scan: () => workers.forEach(a => arrived(a.name)),
    settled: () => Promise.all([...inFlight.values()]) };
}
