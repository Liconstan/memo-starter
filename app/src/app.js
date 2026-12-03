import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { etag } from 'hono/etag';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { MemoError, SERVER_ACTOR } from './memos.js';
import { disposition } from './files.js';
import { FILE_MAX_BYTES, FILE_MAX_LABEL, videoLinks } from '../ui/attach.js';
import { placeTicks } from './ticks.js';
import { dueSoon } from './rank.js';
import { parseCalendar, eventsOn, validZone } from './ical.js';
import { CAPABILITIES, pickSpecialist, taskCapability } from '../ui/specialists.js';
import { pickAgent } from '../ui/agentstate.js';
import { parseMinimal } from '../ui/filter.js';
import { asanaFile, focusFile } from './paths.js';
import { createPetArt, PET_ROUTE } from './pets.js';
import { predictAll, othersAll, spreadLine } from './registry.js';

// The only files that /ui/<name> gives.
const UI = {
  'filter.js': 'text/javascript; charset=utf-8',
  'common.js': 'text/javascript; charset=utf-8',
  'markdown.js': 'text/javascript; charset=utf-8',
  'keys.js': 'text/javascript; charset=utf-8',
  'attach.js': 'text/javascript; charset=utf-8',
  'feedback.js': 'text/javascript; charset=utf-8',
  'usage.js': 'text/javascript; charset=utf-8',
  'pacing.js': 'text/javascript; charset=utf-8',
  'lightbox.js': 'text/javascript; charset=utf-8',
  'calendar.js': 'text/javascript; charset=utf-8',
  'drafts.js': 'text/javascript; charset=utf-8',
  'agentstate.js': 'text/javascript; charset=utf-8',
  'recent.js': 'text/javascript; charset=utf-8',
  'specialists.js': 'text/javascript; charset=utf-8',
  'blocked.js': 'text/javascript; charset=utf-8',
  'pets.js': 'text/javascript; charset=utf-8',
  'petview.js': 'text/javascript; charset=utf-8',
  'theme.js': 'text/javascript; charset=utf-8',
  'place.js': 'text/javascript; charset=utf-8',
  'skillmodal.js': 'text/javascript; charset=utf-8',
  'linenumbers.js': 'text/javascript; charset=utf-8',
  'sendstage.js': 'text/javascript; charset=utf-8',
  'skills.js': 'text/javascript; charset=utf-8',
  'dash.js': 'text/javascript; charset=utf-8',
  'meeting.js': 'text/javascript; charset=utf-8',
  'common.css': 'text/css; charset=utf-8',
  // The home screen icon, tab icon, and sidebar logo: a 180 px crop of an illustration of the cat Peeve.
  'icon.png': 'image/png',
};
const LIAISON = 'liaison';
const digest = (s) => createHash('sha256').update(s).digest();
const same = (a, b) => timingSafeEqual(digest(a), digest(b));

// ticksOn: the ticks are an optional part. They are off unless MEMO_TICKS is set (see README.md).
// schedulePath: the file of the Scheduled view, local/schedule.json (MEMO_LOCAL gives a different directory).
// The Today card of the Inbox reads the calendar of the owner from its secret iCal address (MEMO_CALENDAR_ICS, or
// data/calendars.json for an address added on the Inbox page). The server keeps the text 5 minutes. The address is a
// secret: it never goes into a log or an answer.
const CALENDAR_CACHE_MS = 5 * 60 * 1000;
export async function fetchCalendar(url) {
  const r = await fetch(url.replace(/^webcals?:\/\//i, 'https://'), { signal: AbortSignal.timeout(15000), redirect: 'follow' });
  if (!r.ok) throw new Error(`Google Calendar gave status ${r.status}.`);
  return r.text();
}
// A secret address of Google Calendar, as the page may add it: https:// or webcal://, the iCal path, .ics at the end, one piece.
const CALENDAR_ADDRESS = /^(https|webcal):\/\/calendar\.google\.com\/calendar\/ical\/[^\s,]+\.ics$/;
const CALENDAR_HELP = 'That is not a Google Calendar secret address. In Google Calendar on the web: Settings, click your calendar, Integrate calendar, then copy Secret address in iCal format.';
// The address of the owner, from a secret address: the id of a primary calendar (the segment after /calendar/ical/) is
// her email. A group calendar (xxx@group.calendar.google.com) has no owner; it gives ''. Only the decoded id is kept, in memory.
export function calendarOwner(url) {
  const m = /\/calendar\/ical\/([^/]+)\//i.exec(url);
  if (!m) return '';
  let id;
  try { id = decodeURIComponent(m[1]); } catch { return ''; }
  return id.includes('@') && !/calendar\.google\.com$/i.test(id) ? id : '';
}

// The secret addresses that the owner added on the Inbox page: data/calendars.json, {"urls": [...]}, mode 600. No file,
// or a file that does not parse, gives none. The Today card and the meeting follow-ups (src/followups.js) both read it here.
export function pageCalendars(dataDir) {
  try {
    const { urls } = JSON.parse(readFileSync(join(dataDir, 'calendars.json'), 'utf8'));
    return Array.isArray(urls) ? urls.filter((u) => typeof u === 'string') : [];
  } catch { return []; }
}
// The addresses of MEMO_CALENDAR_ICS: several secret addresses, separated by commas or spaces.
export const envCalendars = (value) => (value ? String(value).split(/[\s,]+/).filter(Boolean) : []);

// calendarUrl: the secret iCal address of the calendar of the owner, or nothing. getCalendar: gets its text (a test gives its own).
// dataDir: the directory of data/client-tz.json, the time zone of the browser of the owner, and of data/calendars.json.
// system: the System page (src/system.js), or nothing.
// registry: the skill registry (src/registry.js), or nothing: then the skill routes answer 503 and the pages show no skill marks.
// videos: the store of videos (src/videos.js), or nothing: then a video upload is refused. frames: the still frames of
// a video (src/frames.js), or nothing: then a video comes with no frames.
// meetings: the meetings of the time block (src/meeting.js), or nothing: then 503.
export function createApp({ store, agents, images, files, videos, frames, ticks, ticksOn = false, system, registry, meetings, root, token, liaisonToken, owner = 'owner', tailscale, now = () => new Date(),
  schedulePath = join(process.env.MEMO_LOCAL || join(root, 'local'), 'schedule.json'),
  calendarUrl, getCalendar = fetchCalendar, dataDir = join(root, 'data'),
  // ledgerPage: the address of the GitHub Pages Inbox (README.md, "Inbox from anywhere"), or nothing. It is only for the
  // setup link that the Agents page makes ("Set up phone").
  // onDraft: runs after each saved draft (POST /api/draft), so the ledger publishes it to the phone at once.
  // started: the time of the start of this server. GET /api/queue gives it, so a page that is open across a restart
  // loads itself again (ui/inbox.html): the pages and ui/ come from disk at each request, the routes come with a start.
  // petsDir: the folder of the pictures of the pets (README.md, "Pictures of the pets"); the default is
  // ~/memo-pets. The folder need not exist: then every pet is drawn in code.
  ledgerPage, onDraft, started = new Date().toISOString(), petsDir }) {
  const app = new Hono();
  const petArt = createPetArt({ dir: petsDir, now });

  app.onError((err, c) => {
    if (err instanceof MemoError) return c.json({ error: err.message }, err.status);
    console.error(err);
    return c.json({ error: 'The server has an error. See data/server.log.' }, 500);
  });

  // The short tailnet name (for example http://memo/inbox, through Tailscale Serve on port 80) goes to the full
  // HTTPS name. There the browser keeps the token and the Tailscale check applies. A redirect gives no data.
  if (tailscale) {
    const short = tailscale.host.split('.')[0];
    app.use('*', async (c, next) => {
      const host = c.req.header('Host') || '';
      if (host !== short && host !== `${short}:80`) return next();
      const url = new URL(c.req.url);
      return c.redirect(`https://${tailscale.host}${url.pathname}${url.search}`, 308);
    });
  }

  app.get('/health', (c) => c.json({ ok: true }));
  app.get('/', (c) => c.redirect('/inbox'));
  // The pages talk only to this server. A frame of a memo has no src (it uses srcdoc in a sandbox), so frame-src is 'none'.
  const PAGE_RULE = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; "
    + "connect-src 'self'; frame-src 'none'; base-uri 'none'; form-action 'none'";
  // A page gets the name of the owner in the place of __OWNER__.
  const fill = (text) => text.replaceAll('__OWNER__', owner);
  const page = (file) => (c) => c.html(fill(readFileSync(join(root, 'ui', file), 'utf8')), 200, { 'Content-Security-Policy': PAGE_RULE });
  // The pages and the files of ui/ are read from disk at each request. A browser keeps a copy only with a check at each
  // use (no-cache, with an ETag): a refresh always gets the files of this moment, in one short 304 when nothing changed.
  const fresh = async (c, next) => { await next(); c.header('Cache-Control', 'no-cache'); };
  app.use('/inbox', fresh, etag());
  app.use('/agents', fresh, etag());
  app.use('/system', fresh, etag());
  app.use('/ui/*', fresh, etag());
  // A picture of a pet from the pets folder: /ui/pet/<agent>/<feeling>, the file <agent>-<feeling>.webp (or .gif,
  // .png, .jpg, in that order), or <agent>.webp with no file for that feeling; "any" asks for the plain one. With
  // ?still=1 the still file of the same stem goes out when there is one (for reduced motion). The two names are checked
  // against a fixed form and the fixed list of feelings before they touch a path, so the route gives only files of
  // that folder.
  app.get(PET_ROUTE, (c) => {
    const found = petArt.file(c.req.param('agent'), c.req.param('feeling'), { still: c.req.query('still') === '1' });
    return found ? c.body(found.bytes, 200, { 'Content-Type': found.type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache' }) : c.notFound();
  });
  app.get('/inbox', page('inbox.html'));
  app.get('/agents', page('agents.html'));
  app.get('/system', page('system.html'));
  app.get('/ui/:file', (c) => {
    const file = c.req.param('file');
    // The picture of the owner lives in local/ (git ignores it), so a personal photo never goes into the repository.
    if (file === 'owner.png') {
      const path = join(root, 'local', 'owner.png');
      return existsSync(path) ? c.body(readFileSync(path), 200, { 'Content-Type': 'image/png' }) : c.notFound();
    }
    if (!Object.hasOwn(UI, file)) return c.notFound();
    // The place of the day and night theme: local/place.js (git ignores it; `npm run setup` writes it), or the example.
    if (file === 'place.js' && existsSync(join(root, 'local', 'place.js'))) return c.body(readFileSync(join(root, 'local', 'place.js'), 'utf8'), 200, { 'Content-Type': UI[file] });
    const binary = !UI[file].includes('charset');
    return c.body(readFileSync(join(root, 'ui', file), binary ? undefined : 'utf8'), 200, { 'Content-Type': UI[file] });
  });

  // Tailscale Serve sets Tailscale-User-Login and removes a value that the client sent. The owner then needs no token.
  // The Host must be the Tailscale name, so a page that points its own name at this server (DNS rebinding) gets nothing.
  // The Origin and Sec-Fetch-Site checks stop a page of a different site that sends a request from the browser of the owner.
  const fromOwnerTailnet = (c) => {
    if (!tailscale) return false;
    const header = (name) => c.req.header(name) || '';
    if (!same(header('Tailscale-User-Login'), tailscale.login) || header('Host') !== tailscale.host) return false;
    if (header('Origin') && header('Origin') !== `https://${tailscale.host}`) return false;
    return !header('Sec-Fetch-Site') || header('Sec-Fetch-Site') === 'same-origin';
  };

  app.use('/api/*', async (c, next) => {
    const given = (c.req.header('Authorization') || '').replace(/^Bearer\s*/, '');
    if (given && same(given, token)) c.set('role', 'full');
    else if (given && liaisonToken && same(given, liaisonToken)) c.set('role', LIAISON);
    else if (!given && fromOwnerTailnet(c)) c.set('role', 'full');
    else throw new MemoError(401, 'The token is missing or wrong.');
    await next();
  });

  // The liaison run reads text from other people. Its token can do only what `permitted` says.
  const only = (c, permitted) => {
    if (c.get('role') !== 'full' && !permitted) throw new MemoError(403, 'This token cannot do that.');
  };
  const body = async (c) => {
    let b = null;
    try { b = await c.req.json(); } catch { /* handled below */ }
    if (!b || typeof b !== 'object' || Array.isArray(b)) throw new MemoError(400, 'The request body must be a JSON object.');
    return b;
  };
  // The actor of a change, for the event log (src/memos.js who): the name in `by` of the request (the Inbox page
  // gives the owner, memo ... --as gives the agent), or nothing: then the store takes the party the change belongs
  // to. The liaison token is always the liaison.
  // No request can name the server as the actor.
  const by = (c, b) => {
    if (b.by === SERVER_ACTOR) throw new MemoError(400, `by cannot be ${SERVER_ACTOR}.`);
    return c.get('role') === 'full' ? b.by : LIAISON;
  };

  app.post('/api/send', async (c) => {
    const b = await body(c);
    only(c, b.from === LIAISON && b.to === owner);
    if (c.get('role') !== 'full') delete b.trusted;
    if (b.capability !== undefined && !CAPABILITIES.includes(b.capability)) throw new MemoError(400, 'Unknown capability. Use general, image-generation or computer-use.');
    if (b.to === 'auto') {
      const capability = b.capability || taskCapability(b.text);
      const available = agents.list();
      const picked = capability === 'general' ? pickAgent(available, { task: b.text }) : pickSpecialist(available, capability);
      if (!picked?.name) throw new MemoError(409, `No verified worker is available for ${capability}. Select an agent explicitly or wait for the desktop connection.`);
      b.to = picked.name;
    }
    // A memo from an agent to the owner with no --re takes the current memo of the agent as its origin: the memo that
    // its status line names (memo status --as main "Memo 1941: ..."), so the answer is linked to the task with no
    // more work (memo SYS-178). no_re: true (memo send --no-re) turns this off for one memo.
    if (b.no_re !== undefined && typeof b.no_re !== 'boolean') throw new MemoError(400, 'no_re must be true or false.');
    const noRe = b.re === undefined || b.re === null || b.re === '' || (Array.isArray(b.re) && !b.re.length);
    const current = b.to === owner && b.from !== owner && noRe && !b.no_re ? agents.currentMemo(b.from) : null;
    if (current) b.re = [current.id];
    delete b.no_re;
    const sent = { ...store.send(b), ...(current ? { re_filled: current } : {}) };
    // A long agent that sits idle at its prompt gets a nudge to read its queue. See agents.arrived.
    // nudged: the server typed that wake-up (or queued the wakeup of a desktop worker), so the Inbox can say so in the
    // line that follows a memo from Send to its agent (memo 1407, ui/sendstage.js).
    const nudged = agents.arrived(sent.memo.recipient) === true;
    return c.json(nudged ? { ...sent, nudged } : sent);
  });
  // A memo that ends (a reply, a close, a compact) takes its videos with it: each video it links to is deleted now,
  // unless another open memo still links to it. The still frames are images and stay. carried: the text that ends
  // the memo (the reply). A video that this text links to is new, so it stays and lives its 48 hours.
  const releaseVideos = (memo, carried = '') => {
    if (!videos) return;
    const text = [memo.text, memo.reply || '', ...(memo.notes || []).map((n) => n.text)].join('\n');
    const fresh = new Set(videoLinks(carried).map((v) => v.name));
    for (const { name } of videoLinks(text)) {
      if (fresh.has(name) || store.holdsOpen(`video:${name}`)) continue;
      try { videos.remove(name); } catch (err) { console.error(`video ${name}: ${err.message}`); }
    }
  };
  app.post('/api/reply', async (c) => {
    const b = await body(c);
    only(c, false);
    const memo = store.reply(b.id, b.text, by(c, b));
    agents.arrived(memo.sender);
    releaseVideos(memo, memo.reply);
    return c.json(memo);
  });
  app.post('/api/close', async (c) => {
    const b = await body(c);
    only(c, store.get(b.id).recipient === LIAISON);
    // An agent that closes a memo from the owner needs its answer in the Inbox first, or --routine or --cancelled.
    const why = { routine: b.routine, cancelled: b.cancelled };
    store.checkAnswered(b.id, by(c, b), why);
    const memo = store.close(b.id, b.text, by(c, b), why);
    agents.arrived(memo.sender);
    releaseVideos(memo, memo.reply || '');
    return c.json(memo);
  });
  app.post('/api/edit', async (c) => {
    const b = await body(c);
    only(c, false);
    return c.json(store.edit(b.id, b.text, by(c, b)));
  });
  app.post('/api/brief', async (c) => {
    const b = await body(c);
    only(c, false);
    return c.json(store.brief(b.id, { title: b.title, next: b.next }, by(c, b)));
  });
  app.post('/api/note', async (c) => {
    const b = await body(c);
    only(c, false);
    const memo = store.note(b.id, b.from, b.text);
    // A note of the owner is news for the sender of the memo.
    if (b.from === owner) agents.arrived(memo.sender);
    return c.json(memo);
  });
  // The sender (from) closes an open memo to the owner and sends a short new memo in its place.
  app.post('/api/compact', async (c) => {
    const b = await body(c);
    only(c, false);
    const done = store.compact(b.id, b.from, { text: b.text, title: b.title, next: b.next });
    releaseVideos(done.old);
    return c.json(done);
  });
  app.post('/api/seen', async (c) => {
    const b = await body(c);
    only(c, false);
    return c.json(store.seen(b.ids));
  });
  app.post('/api/check', async (c) => {
    const b = await body(c);
    only(c, false);
    return c.json(store.check(b.id, b.n, b.on));
  });
  app.post('/api/adjust', async (c) => {
    const b = await body(c);
    only(c, false);
    return c.json(store.adjust(b.id, b.delta, by(c, b)));
  });
  app.post('/api/tag', async (c) => {
    const b = await body(c);
    only(c, false);
    return c.json(store.tag(b.id, b.tag, b.on, by(c, b)));
  });
  // date: YYYY-MM-DD, or null to bring the memo back now.
  app.post('/api/postpone', async (c) => {
    const b = await body(c);
    only(c, false);
    return c.json(store.postpone(b.id, b.date ?? null, by(c, b)));
  });
  app.get('/api/postponed', (c) => {
    only(c, false);
    return c.json(store.postponed());
  });
  // Read only: the thread of a memo, for the Back and Forward buttons of the open memo (README.md, "The thread of a memo").
  app.get('/api/thread', (c) => {
    only(c, false);
    return c.json(store.thread(c.req.query('id')));
  });
  // Read only: the threads of the open memos to the owner, by memo id, for the ledger.
  app.get('/api/threads', (c) => {
    only(c, false);
    return c.json(store.threads());
  });
  // Read only: the memos that the owner answered or closed in the last 7 days.
  app.get('/api/answered', (c) => {
    only(c, false);
    return c.json(store.answered());
  });
  // Read only: the list of the things that run on a schedule, local/schedule.json. The agent edits the file by hand,
  // so the server reads it on each request. No file: an empty list. This route gives only that one file.
  app.get('/api/schedule', (c) => {
    only(c, false);
    let text;
    try { text = readFileSync(schedulePath, 'utf8'); } catch (err) {
      if (err.code === 'ENOENT') return c.json({ items: [] });
      throw err;
    }
    let data;
    try { data = JSON.parse(text); } catch (err) {
      return c.json({ error: `local/schedule.json is not valid JSON: ${err.message}` }, 500);
    }
    if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.items)) {
      return c.json({ error: 'local/schedule.json must be a JSON object with an "items" list.' }, 500);
    }
    return c.json(data);
  });
  // The time zone of the browser of the owner. The Inbox sends it at each load, so the agents know where the owner is
  // (memo tz). The file is data/client-tz.json: {"timeZone": "America/New_York", "seen": "<ISO time>"}.
  const tzPath = join(dataDir, 'client-tz.json');
  const clientTz = () => {
    try { return JSON.parse(readFileSync(tzPath, 'utf8')); } catch { return { timeZone: null, seen: null }; }
  };
  app.post('/api/client-tz', async (c) => {
    const b = await body(c);
    only(c, false);
    if (!validZone(b.timeZone)) throw new MemoError(400, 'timeZone must be an IANA time zone name, for example America/New_York.');
    const data = { timeZone: b.timeZone, seen: now().toISOString() };
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(tzPath, `${JSON.stringify(data)}\n`);
    // The page sends its zone at each load: the event log keeps the time, for the time the owner takes to answer.
    store.inboxLoaded({ time_zone: b.timeZone });
    return c.json(data);
  });
  app.get('/api/client-tz', (c) => {
    only(c, false);
    return c.json(clientTz());
  });
  // The preferences of the owner for the pages (memo 1537), so each of her devices shows the same: ADHD mode on or
  // off, and the widgets of the minimal view (ui/filter.js). The file is data/prefs.json:
  // {"adhd": "off", "minimal": "top3,agents", "updated": "<ISO time>"}. A value that she never set is null. Only the
  // owner reads and writes it (the full token, or her Tailscale identity). A write names one or both values; a name
  // that is no preference, and a value that is not valid, are refused, so the file stays small.
  const prefsPath = join(dataDir, 'prefs.json');
  const readPrefs = () => {
    let p = {};
    try { p = JSON.parse(readFileSync(prefsPath, 'utf8')) || {}; } catch { /* no file yet */ }
    return { adhd: p.adhd === 'on' || p.adhd === 'off' ? p.adhd : null, minimal: typeof p.minimal === 'string' ? parseMinimal(p.minimal).join(',') : null, updated: typeof p.updated === 'string' ? p.updated : null };
  };
  app.get('/api/prefs', (c) => {
    only(c, false);
    return c.json(readPrefs());
  });
  const writePrefs = async (c) => {
    const b = await body(c);
    only(c, false);
    const names = Object.keys(b);
    const unknown = names.filter((k) => k !== 'adhd' && k !== 'minimal');
    if (unknown.length || !names.length) throw new MemoError(400, 'Give adhd ("on" or "off"), minimal (the keys of the widgets, with commas), or both. Nothing else is a preference.');
    const next = readPrefs();
    if ('adhd' in b) {
      if (b.adhd !== 'on' && b.adhd !== 'off') throw new MemoError(400, 'adhd must be "on" or "off".');
      next.adhd = b.adhd;
    }
    if ('minimal' in b) {
      if (typeof b.minimal !== 'string' || b.minimal.length > 300 || !/^([a-z0-9]{1,20}(,[a-z0-9]{1,20})*)?$/.test(b.minimal)) throw new MemoError(400, 'minimal must be the keys of widgets in small letters and digits, with commas, for example top3,agents.');
      const keys = parseMinimal(b.minimal);
      if (keys.length !== new Set(b.minimal.split(',').filter(Boolean)).size) throw new MemoError(400, 'minimal names a widget that the Inbox does not have.');
      next.minimal = keys.join(',');
    }
    next.updated = now().toISOString();
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(prefsPath, `${JSON.stringify(next)}\n`);
    return c.json(next);
  };
  app.put('/api/prefs', writePrefs);
  // The pages send every write as a POST (ui/common.js api).
  app.post('/api/prefs', writePrefs);
  // Read only: the open Asana tasks of the owner, for the widget "Asana: due next" of the Inbox (memo 1623). The server
  // has no Asana token and asks Asana nothing: the agents write data/asana-mine.json,
  // {"updated": "<ISO time>", "tasks": [{"gid", "name", "due_on": "YYYY-MM-DD", "project", "parent", "url"}]}, and
  // this route gives it. No file, a file that does not parse, or one of another shape gives no list (updated null).
  // A task with no name is left out; a due date that is no day counts as none; the address is kept only when it is
  // one of app.asana.com, so the page never makes a link to another place. The owner only. The route writes nothing,
  // and it is not among the reads of the ledger (src/ledger.js, READS): no task goes to the GitHub copy of the Inbox.
  const asanaPath = asanaFile(dataDir);
  const ASANA_MAX = 500;
  const asanaText = (v, max) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim().slice(0, max) : '');
  // A day of the calendar: 2026-02-31 is none.
  const asanaDay = (v) => {
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
    const at = Date.parse(`${v}T12:00:00Z`);
    return !Number.isNaN(at) && new Date(at).toISOString().slice(0, 10) === v ? v : null;
  };
  const asanaMine = () => {
    let data = null;
    try { data = JSON.parse(readFileSync(asanaPath, 'utf8')); } catch { /* no file yet, or a broken one */ }
    if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.tasks)) return { updated: null, tasks: [] };
    const tasks = data.tasks.filter((t) => t && typeof t === 'object' && asanaText(t.name, 500)).slice(0, ASANA_MAX).map((t) => {
      const gid = asanaText(t.gid, 40);
      const url = asanaText(t.url, 500);
      return { gid, name: asanaText(t.name, 500), due_on: asanaDay(t.due_on), project: asanaText(t.project, 200), parent: asanaText(t.parent, 300),
        url: /^https:\/\/app\.asana\.com\/[^\s]*$/.test(url) ? url : /^\d+$/.test(gid) ? `https://app.asana.com/0/0/${gid}` : '' };
    });
    return { updated: typeof data.updated === 'string' && !Number.isNaN(Date.parse(data.updated)) ? data.updated : null, tasks };
  };
  app.get('/api/asana/mine', (c) => {
    only(c, false);
    return c.json(asanaMine(), 200, { 'Cache-Control': 'no-store' });
  });
  // Read only: what the owner is to do today and the time she spent on each thing, for the card "Today's focus" of
  // the Inbox (SYS-183). The server has no token of a time tracker and no Asana token and asks neither: an agent writes
  // data/focus-today.json,
  // {"updated": "<ISO time>", "date": "YYYY-MM-DD", "note", "items": [{"title", "why", "url", "source": "asana" |
  // "memo" | "calendar", "spent_min", "matched": [..]}], "other": [{"task", "min"}], "tracked_min"}, and this route
  // gives it. No file, a file that does not parse, or one of another shape gives no day (date null), and the page then
  // hides the card. An item with no title is left out; minutes that are no number count as 0; the address is kept only
  // when it is one of app.asana.com or a path of this server ("/inbox#memo-1739"), so the page never makes a link to
  // another place. The owner only. The route writes nothing, and it is not among the reads of the ledger.
  const focusPath = focusFile(dataDir);
  const FOCUS_MAX = 50;
  const FOCUS_NONE = { updated: null, date: null, note: '', items: [], other: [], tracked_min: 0 };
  const focusMin = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.min(Math.round(v), 1440) : 0);
  const focusUrl = (v) => {
    const url = asanaText(v, 500);
    return /^https:\/\/app\.asana\.com\/[^\s]*$/.test(url) || /^\/(?![\/\\])[^\s\\]*$/.test(url) ? url : '';
  };
  const focusToday = () => {
    let data = null;
    try { data = JSON.parse(readFileSync(focusPath, 'utf8')); } catch { /* no file yet, or a broken one */ }
    if (!data || typeof data !== 'object' || Array.isArray(data) || !asanaDay(data.date) || !Array.isArray(data.items)) return FOCUS_NONE;
    const items = data.items.filter((t) => t && typeof t === 'object' && asanaText(t.title, 500)).slice(0, FOCUS_MAX).map((t) => ({
      title: asanaText(t.title, 500), why: asanaText(t.why, 300), url: focusUrl(t.url),
      source: ['asana', 'memo', 'calendar'].includes(t.source) ? t.source : '', spent_min: focusMin(t.spent_min),
      matched: Array.isArray(t.matched) ? t.matched.map((m) => asanaText(m, 300)).filter(Boolean).slice(0, FOCUS_MAX) : [],
    }));
    const other = Array.isArray(data.other) ? data.other.filter((t) => t && typeof t === 'object' && asanaText(t.task, 300)).slice(0, FOCUS_MAX).map((t) => ({ task: asanaText(t.task, 300), min: focusMin(t.min) })) : [];
    return { updated: typeof data.updated === 'string' && !Number.isNaN(Date.parse(data.updated)) ? data.updated : null, date: data.date, note: asanaText(data.note, 500), items, other, tracked_min: focusMin(data.tracked_min) };
  };
  app.get('/api/focus/today', (c) => {
    only(c, false);
    return c.json(focusToday(), 200, { 'Cache-Control': 'no-store' });
  });
  // Read only: the events of one day of the calendar of the owner. ?date=YYYY-MM-DD; ?tz= the zone of that day
  // (default: the last zone of the browser, then that of this computer).
  let calendarCache = null; // { at, cals }
  // MEMO_CALENDAR_ICS can hold several secret addresses, separated by commas or spaces: for example a work and a personal calendar.
  const envUrls = envCalendars(calendarUrl);
  // The addresses that the owner added on the Inbox page are in data/calendars.json: {"urls": [...]}, mode 600.
  // The server reads the file each time it gets the calendars again, so an address added on the page counts with no restart.
  const calendarsPath = join(dataDir, 'calendars.json');
  const pageUrls = () => pageCalendars(dataDir);
  const savePageUrls = (urls) => {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(calendarsPath, `${JSON.stringify({ urls })}\n`, { mode: 0o600 });
    chmodSync(calendarsPath, 0o600);
    calendarCache = null;
  };
  // All the addresses, those of .env first. The place of an address in this list names it to the owner ("Calendar 2").
  const allUrls = () => [...envUrls, ...pageUrls()];
  // The calendars, parsed, kept 5 minutes: [{ cal, self }]. A calendar that does not load stops the request with 502.
  async function loadCalendars(calendarUrls) {
    if (calendarCache && now() - calendarCache.at <= CALENDAR_CACHE_MS) return calendarCache.cals;
    const cals = [];
    for (const [i, url] of calendarUrls.entries()) {
      // With more than one calendar, the message says which one, by its place in the list (the Inbox page shows the same number).
      const which = calendarUrls.length > 1 ? `Calendar ${i + 1} did not load.` : 'The calendar did not load.';
      let text;
      // The message never has the address: the error of fetch can contain it.
      try { text = await getCalendar(url); } catch (err) {
        const known = /^Google Calendar gave status \d+\.$/.test(err?.message || '') ? err.message : 'Google Calendar did not answer.';
        throw new MemoError(502, `${which} ${known}`);
      }
      if (!/BEGIN:VCALENDAR/i.test(text)) throw new MemoError(502, `${which} The answer is not an iCal calendar; check the address.`);
      cals.push({ cal: parseCalendar(text), self: calendarOwner(url) });
    }
    calendarCache = { at: now(), cals };
    return cals;
  }
  // The time block of the Inbox (src/meeting.js, memo 1422): the meeting that runs, the next one with what exists as
  // its brief, and the last one with the state of its follow-up. The owner only: a brief can hold her prep notes, so
  // these routes are not among the reads of the ledger. ?tz= the zone of the browser, as for /api/calendar.
  const needMeetings = (c) => {
    only(c, false);
    if (!meetings) throw new MemoError(503, 'The meeting block is not set up on this server.');
    return meetings;
  };
  const meetingZone = (c, b = {}) => {
    const zone = b.tz || c.req.query('tz') || clientTz().timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!validZone(zone)) throw new MemoError(400, 'tz must be an IANA time zone name.');
    return zone;
  };
  app.get('/api/meeting', async (c) => {
    const m = needMeetings(c);
    const urls = allUrls();
    if (!urls.length) return c.json({ configured: false });
    return c.json({ configured: true, ...m.view(await loadCalendars(urls), meetingZone(c)) }, 200, { 'Cache-Control': 'no-store' });
  });
  // She asks the agent for a brief of a meeting, or for its follow-up now. One memo per occurrence.
  app.post('/api/meeting/brief', async (c) => {
    const b = await body(c);
    const m = needMeetings(c);
    return c.json(m.askBrief(await loadCalendars(allUrls()), meetingZone(c, b), String(b.key ?? '')));
  });
  app.post('/api/meeting/followup', async (c) => {
    const b = await body(c);
    const m = needMeetings(c);
    return c.json(m.askFollowup(await loadCalendars(allUrls()), meetingZone(c, b), String(b.key ?? '')));
  });
  // Send: her edited follow-up goes to the agent as her reply on its memo, with the fixed first words that are her
  // go-ahead (ui/meeting.js SEND_LINE). The server sends nothing to Slack or mail itself.
  app.post('/api/meeting/send', async (c) => {
    const b = await body(c);
    return c.json(needMeetings(c).send(b.memo, b.text));
  });
  app.get('/api/calendar', async (c) => {
    only(c, false);
    const calendarUrls = allUrls();
    if (!calendarUrls.length) return c.json({ configured: false });
    const date = c.req.query('date') || '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) throw new MemoError(400, 'date must be YYYY-MM-DD.');
    const zone = c.req.query('tz') || clientTz().timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!validZone(zone)) throw new MemoError(400, 'tz must be an IANA time zone name.');
    await loadCalendars(calendarUrls);
    // The events of all the calendars in one list. An event that is on two calendars (the same title, start and end) shows once.
    const seen = new Set();
    const events = calendarCache.cals.flatMap(({ cal, self }) => eventsOn(cal, date, zone, { self })).filter((e) => {
      const key = `${e.title}|${e.start}|${e.end}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).sort((a, b) => (b.allDay - a.allDay) || a.start.localeCompare(b.start) || a.end.localeCompare(b.end) || a.title.localeCompare(b.title));
    return c.json({ configured: true, date, timeZone: zone, events });
  });
  // The calendars of the Today card, for the form on the Inbox page: how many, and which ones the page may remove
  // (source "page"; an address of MEMO_CALENDAR_ICS has source "env"). No answer of these routes has an address or a part of one.
  const calendarList = () => {
    const items = allUrls().map((url, index) => ({ index, source: index < envUrls.length ? 'env' : 'page' }));
    return { count: items.length, items };
  };
  app.get('/api/calendars', (c) => {
    only(c, false);
    return c.json(calendarList());
  });
  app.post('/api/calendars/add', async (c) => {
    const b = await body(c);
    only(c, false);
    const url = typeof b.url === 'string' ? b.url.trim() : '';
    if (!CALENDAR_ADDRESS.test(url)) throw new MemoError(400, CALENDAR_HELP);
    if (allUrls().includes(url)) throw new MemoError(409, 'That calendar is already in Memo.');
    savePageUrls([...pageUrls(), url]);
    return c.json(calendarList());
  });
  app.post('/api/calendars/remove', async (c) => {
    const b = await body(c);
    only(c, false);
    const urls = pageUrls();
    const at = Number.isInteger(b.index) ? b.index - envUrls.length : -1;
    if (at < 0 || at >= urls.length) throw new MemoError(400, 'Only a calendar added on this page can be removed here. One from .env goes out of MEMO_CALENDAR_ICS.');
    urls.splice(at, 1);
    savePageUrls(urls);
    return c.json(calendarList());
  });
  app.post('/api/ack', async (c) => {
    const b = await body(c);
    only(c, store.get(b.id).sender === LIAISON);
    return c.json(store.ack(b.id, by(c, b)));
  });
  app.post('/api/forward', async (c) => {
    const b = await body(c);
    const sent = store.forward(b.id, b.to ?? agents.defaultAgent());
    agents.arrived(sent.memo.recipient);
    return c.json(sent);
  });
  app.post('/api/status', async (c) => {
    const b = await body(c);
    only(c, b.agent === LIAISON);
    return c.json(agents.setStatus(b.agent, b.text));
  });
  app.post('/api/recap', async (c) => {
    const b = await body(c);
    only(c, false);
    return c.json(agents.recap(b.agent, b.text));
  });
  // The helpers (subagents) of an agent, for the Agents page. As the status line, the liaison can set only its own.
  app.post('/api/helper/start', async (c) => {
    const b = await body(c);
    only(c, b.agent === LIAISON);
    return c.json(agents.startHelper(b.agent, b.label, b.model));
  });
  app.post('/api/helper/done', async (c) => {
    const b = await body(c);
    only(c, b.agent === LIAISON);
    return c.json(agents.endHelper(b.agent, b.label));
  });
  app.post('/api/agent/start', async (c) => {
    const b = await body(c);
    only(c, false);
    return c.json(agents.start(b.name));
  });
  app.post('/api/agent/stop', async (c) => {
    const b = await body(c);
    only(c, false);
    return c.json(agents.stop(b.name, { now: b.now === true }));
  });
  app.post('/api/agent/answer', async (c) => {
    const b = await body(c);
    only(c, false);
    return c.json(agents.answer(b.name, b.key));
  });
  // The pause switch of a desktop worker (memo pause --agent gpt, memo resume --agent gpt). The owner or the agent
  // main only: `by` names who asks, as for the event log.
  const workerSwitch = (c, b) => {
    only(c, false);
    if (b.by !== owner && b.by !== 'main') throw new MemoError(403, `Only ${owner} or main can pause or resume a worker.`);
  };
  app.post('/api/agent/pause', async (c) => {
    const b = await body(c);
    workerSwitch(c, b);
    return c.json(agents.pauseWorker(b.name));
  });
  app.post('/api/agent/resume', async (c) => {
    const b = await body(c);
    workerSwitch(c, b);
    return c.json(agents.resumeWorker(b.name, { clear: b.clear === true }));
  });
  app.post('/api/worker', async (c) => {
    const b = await body(c);
    only(c, false);
    if (b.action === 'handoff') workerSwitch(c, b);
    if (!['inbox', 'read', 'checkpoint', 'handoff'].includes(b.action)) throw new MemoError(400, 'Unknown worker action.');
    const args = b.action === 'checkpoint' ? [b.id, b.state, b.text] : b.action === 'read' ? [b.id] : b.action === 'handoff' ? [b.thread] : [b.offset ?? 0, b.wakeup ?? null];
    return c.json(agents.workerAction(b.action, b.name, ...args));
  });
  app.get('/api/list', (c) => {
    const to = c.req.query('to');
    only(c, to === LIAISON);
    // The client shows the postponed memos of the owner too, with their return time.
    return c.json(store.list(to, { withPostponed: true }));
  });
  // Read only: memos that hold each word of q. Not for the liaison token, which reads text from other people.
  app.get('/api/search', (c) => {
    only(c, false);
    return c.json(store.search(c.req.query('q'), { limit: c.req.query('limit') }));
  });
  // Read only: all memos in a short form, for the ledger copy that the cloud agent searches.
  app.get('/api/archive', (c) => {
    only(c, false);
    return c.json(store.archive());
  });
  app.get('/api/news', (c) => {
    const who = c.req.query('for');
    only(c, who === LIAISON);
    if (agents.isDesktop(who)) return c.json(agents.workerAction('inbox', who));
    const news = store.news(who);
    // No news: the agent keeps waiting (memo wait asks again in 30 seconds). News: it goes to work.
    agents.contact(who, { wait: !(news.to_you.length || news.results.length || news.noted.length) });
    return c.json(news);
  });
  // Each agent carries `art`: the pictures of its pet in the pets folder, { any, feelings } or null (src/pets.js).
  app.get('/api/agents', (c) => {
    only(c, false);
    return c.json(agents.list().map((a) => ({ ...a, art: petArt.of(a.name) })));
  });
  // The Inbox: the open memos to the owner in their order, and the ticks of now with their places in that order.
  app.get('/api/queue', (c) => {
    only(c, false);
    const memos = store.list(owner);
    return c.json({
      memos,
      ticks: ticksOn ? placeTicks(memos, ticks.due(), dueSoon(now())) : [],
      // For the "Postponed (n)" button, and for the dates of the postpone picker.
      postponed: store.postponed().length,
      timeZone: store.timeZone,
      // The unsent reply text of each memo, so the same draft is on the phone and on the computer (README.md, "Drafts").
      drafts: store.drafts(),
      // By memo id, the time of the owner's latest action tied to the memo: the Inbox marks the latest in green and
      // the next few in gold (memo 1236; ui/recent.js).
      fired: store.fired(memos),
      // The time of the start of this server: a page from before a restart loads itself again.
      started,
    });
  });
  // The owner typed in the reply field of a memo: the Inbox saves the text as a draft, with the time of the change.
  // An older draft never replaces a newer one; an empty text removes the draft. The answer is the draft that is stored.
  app.post('/api/draft', async (c) => {
    const b = await body(c);
    only(c, false);
    const saved = store.draft(b.id, b.text, b.updated);
    onDraft?.(saved);
    return c.json(saved);
  });
  const needTicks = () => {
    if (!ticksOn) throw new MemoError(400, 'Ticks are off. To use them, set MEMO_TICKS=1 in .env and start the server again.');
  };
  app.get('/api/ticks', (c) => {
    only(c, false);
    needTicks();
    return c.json(c.req.query('log') ? ticks.log(Number(c.req.query('log'))) : ticks.list());
  });
  const tick = (path, fn) => app.post(`/api/tick/${path}`, async (c) => {
    const b = await body(c);
    only(c, false);
    needTicks();
    return c.json(fn(b));
  });
  tick('add', (b) => ticks.add(b));
  tick('set', (b) => ticks.set(b.id, b));
  tick('adjust', (b) => ticks.adjust(b.id, b.delta));
  tick('remove', (b) => ticks.remove(b.id));
  tick('done', (b) => ticks.done(b.id));
  tick('skip', (b) => ticks.skip(b.id));
  tick('undo', (b) => ticks.undo(b.id));
  // An image for a memo. The pages get it with the token, so a memo can show a screenshot and stay private.
  app.post('/api/image', async (c) => {
    only(c, false);
    return c.json(images.save(await c.req.arrayBuffer()));
  });
  app.get('/api/image/:name', (c) => {
    only(c, false);
    const { bytes, type } = images.read(c.req.param('name'));
    return c.body(bytes, 200, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=31536000, immutable' });
  });
  // A file for a memo (PDF, Office, or text). The name of the file on the computer of the owner is in ?name=.
  // A body over the limit stops early, so a large upload does not fill the memory.
  const fileLimit = bodyLimit({ maxSize: FILE_MAX_BYTES, onError: (c) => c.json({ error: `A file must be ${FILE_MAX_LABEL} or smaller.` }, 413) });
  app.post('/api/file', fileLimit, async (c) => {
    only(c, false);
    return c.json(files.save(await c.req.arrayBuffer(), c.req.query('name') || ''));
  });
  // Always a download with a fixed type: the browser never shows a file as a page.
  app.get('/api/file/:name', (c) => {
    only(c, false);
    const { bytes, type, original } = files.read(c.req.param('name'));
    return c.body(bytes, 200, {
      'Content-Type': type, 'Content-Disposition': disposition(original), 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox", 'Cache-Control': 'private, max-age=31536000, immutable',
    });
  });
  // A video for a memo (README.md, "A video from the owner"). The body goes to the disk as a stream, never into
  // memory; the type comes from the first bytes; the limit is 500 MB. The answer has the name, the original name,
  // the time of the delete, and the still frames that were made of it, as stored images: {image, seconds}.
  const needVideos = () => { if (!videos) throw new MemoError(400, 'This server does not take videos.'); return videos; };
  app.post('/api/video', async (c) => {
    only(c, false);
    const saved = await needVideos().save(c.req.raw.body, c.req.query('name') || '', { length: c.req.header('Content-Length') });
    const made = [];
    if (frames) {
      for (const f of await frames.make(saved.path)) {
        try { made.push({ image: images.save(f.bytes).name, seconds: f.seconds }); } catch (err) { console.error(`video frame: ${err.message}`); }
      }
    }
    return c.json({ name: saved.name, original: saved.original, expires: saved.expires, size: saved.size, frames: made });
  });
  // What the page shows next to a video: its name, its time of delete, and whether it was deleted.
  app.get('/api/video/:name/meta', (c) => {
    only(c, false);
    return c.json(needVideos().info(c.req.param('name')));
  });
  // The video itself, as a download from the disk, in pieces when the client asks for a range. 410 after the delete.
  app.get('/api/video/:name', (c) => {
    only(c, false);
    const { path, size, type, original } = needVideos().read(c.req.param('name'));
    const headers = { 'Content-Type': type, 'Content-Disposition': disposition(original), 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox", 'Cache-Control': 'private, no-store', 'Accept-Ranges': 'bytes' };
    const range = /^bytes=(\d*)-(\d*)$/.exec(c.req.header('Range') || '');
    let start = 0, end = size - 1, status = 200;
    if (range && (range[1] || range[2])) {
      start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
      end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : end;
      if (start > end || start >= size) return c.body(null, 416, { 'Content-Range': `bytes */${size}` });
      status = 206;
      headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    }
    headers['Content-Length'] = String(end - start + 1);
    if (!size) return c.body(null, status, headers);
    return c.body(Readable.toWeb(createReadStream(path, { start, end })), status, headers);
  });
  app.get('/api/agent/prompt', (c) => {
    only(c, false);
    return c.text(agents.prompt(c.req.query('name')));
  });

  // The GitHub Pages Inbox ("Set up phone" on the Agents page). Local only: the GitHub copy never reaches these routes
  // (src/ledger.js has its own list of paths). The key and the link are secrets: they never go into a log.
  app.get('/api/ledger/status', (c) => {
    only(c, false);
    return c.json({ configured: Boolean(ledgerPage), page: ledgerPage || null });
  });
  app.post('/api/ledger/setup-link', async (c) => {
    const b = await body(c);
    only(c, false);
    if (!ledgerPage) throw new MemoError(400, 'The GitHub Inbox is not set up on this computer.');
    const key = typeof b.ghKey === 'string' ? b.ghKey.trim() : '';
    if (!/^[A-Za-z0-9_]{20,255}$/.test(key)) throw new MemoError(400, 'That does not look like a GitHub key. It starts with github_pat_.');
    // The same link as scripts/setup-link.mjs; ui/ledger.js reads it (setupFromLink).
    const code = Buffer.from(`${key}\n${token}`).toString('base64url');
    return c.json({ link: `${ledgerPage.replace(/#.*$/, '')}#setup=${code}` });
  });

  // The System page (src/system.js). The owner only: the files are the charters and the rules of the agents.
  const needSystem = (c) => {
    only(c, false);
    if (!system) throw new MemoError(503, 'The System page is not set up on this server.');
    return system;
  };
  app.get('/api/system', (c) => c.json(needSystem(c).summary()));
  app.get('/api/system/version', (c) => c.json(needSystem(c).version()));
  app.get('/api/system/map', (c) => c.json(needSystem(c).mapHtml()));
  app.get('/api/system/file', (c) => c.json(needSystem(c).read(c.req.query('id'))));
  // The text of a file before its latest change (memo 1513), for the "Latest change" of the dialog of the Inbox.
  app.get('/api/system/previous', async (c) => c.json(await needSystem(c).previous(c.req.query('id'))));
  app.post('/api/system/save', async (c) => {
    const b = await body(c);
    const saved = await needSystem(c).save(b.id, b.text, b.base);
    // A saved skill can have a new description, a new category, or be a new skill: the registry reads the files again.
    registry?.refresh();
    return c.json(saved);
  });
  // The skills (src/registry.js, memo 1418; a trial). The owner only. The answers hold names, descriptions and
  // who has a skill, never the text of a skill. These routes are not among the reads of the ledger (src/ledger.js,
  // READS), so nothing about skills goes to the GitHub copy of the Inbox.
  const needRegistry = (c) => {
    only(c, false);
    if (!registry) throw new MemoError(503, 'The skill registry is not set up on this server.');
    return registry.get();
  };
  // Every skill with its category and the agents that have it; `spread` is the line of the System page.
  app.get('/api/skills', (c) => {
    const r = needRegistry(c);
    return c.json({ skills: r.skills.map((s) => ({ ...s, spread: spreadLine(s) })), agents: r.agents, categories: r.categories });
  });
  // The day a hand-made skill was last named comes from the closed memos of the store (memo 1420).
  registry?.setMentions?.(() => store.closedTexts());
  // The log of one skill (memo 1420): its version now, whether she rated it, its old versions and every rating.
  app.get('/api/skills/log', (c) => c.json(needSystem(c).skillLog(c.req.query('name'))));
  // The text of one old version, for the list of versions in the editor.
  app.get('/api/skills/version', (c) => c.json(needSystem(c).skillVersion(c.req.query('name'), c.req.query('file'))));
  // Her rating of the text a skill has now, 1 to 5, with what she would change. The rating is a line of
  // skills/ratings.jsonl in the vault. A rating with words also sends one memo from her to the first long agent,
  // "Skill feedback: <name>", in the workstream SYS: that memo is how the skill gets its next version.
  app.post('/api/skills/rate', async (c) => {
    const b = await body(c);
    const s = needSystem(c);
    const done = await s.rate({ name: b.name, score: b.score, notes: b.notes, memo: b.memo });
    registry?.refresh();
    let sent = null;
    if (done.rating.notes) {
      const long = agents.list().filter((a) => a.kind === 'long').map((a) => a.name);
      const to = long.includes('main') ? 'main' : long[0];
      if (to) {
        try {
          const r = done.rating;
          let known = false;
          try { known = r.memo !== null && Boolean(store.get(r.memo)); } catch { /* a memo that is gone: no link */ }
          const from = known ? ` She rated it from memo ${r.memo}.` : '';
          const file = r.kind === 'hand' ? `skills/${r.skill}/SKILL.md` : `skills/agent/${r.skill}/SKILL.md`;
          const text = [
            `**The owner rated the skill \`${r.skill}\` ${r.score} of 5 and wrote what she would change. Revise the skill from her notes.**${from}`,
            `Her notes, on version ${r.version}:`,
            r.notes.split('\n').map((line) => `> ${line}`).join('\n'),
            `How: in the vault, pull, keep the old text with \`scripts/skill-version ${r.skill}\` (in the Memo folder), edit \`${file}\` in place, commit both files and push.${r.kind === 'hand' ? ' It is a hand-made skill: the vault copy is the one the nightly skills sync spreads to the agents.' : ''} Her rating is in \`skills/ratings.jsonl\`; do not edit that file. Close this memo with one line that says what changed, so she can rate the new version.`,
          ].join('\n\n');
          const memo = store.send({ from: owner, to, text, title: `Skill feedback: ${r.skill}`, ...(Object.hasOwn(store.workstreams || {}, 'SYS') ? { ws: 'SYS' } : {}), ...(from ? { re: [r.memo] } : {}) }).memo;
          agents.arrived(to);
          sent = { id: memo.id, code: memo.code ?? null, to };
        } catch (error) { done.error = [done.error, `The rating is saved, but the memo to the agent was not sent: ${error.message}`].filter(Boolean).join(' '); }
      }
    }
    return c.json({ ...done, memo: sent });
  });
  // By memo id of the Inbox: the skill that the memo most likely needs, or a suggestion for a skill that is not
  // there, or no entry. The agent of the access line is the sender of the memo when that is an agent, else the
  // first long agent, which gets the tasks by default.
  app.get('/api/skills/predictions', (c) => {
    const r = needRegistry(c);
    const names = agents.list().filter((a) => a.kind !== 'short').map((a) => a.name);
    const agentOf = (memo) => (names.includes(memo.sender) ? memo.sender : names[0] ?? 'main');
    return c.json({ predictions: predictAll(store.list(owner), store.titles(), r, { agentOf }) });
  });
  // By memo id of the Inbox: up to 3 other skills next to the prediction, for the chips of the Skill Suggestion card
  // (memo 1421): the other matches of the words, then the skills of the workstream of the memo.
  app.get('/api/skills/others', (c) => {
    const r = needRegistry(c);
    const names = agents.list().filter((a) => a.kind !== 'short').map((a) => a.name);
    const agentOf = (memo) => (names.includes(memo.sender) ? memo.sender : names[0] ?? 'main');
    return c.json({ others: othersAll(store.list(owner), r, { agentOf }) });
  });
  // The draft of a new agent skill for the editor of the System page, from a suggestion: the schema of the vault with
  // the name and the description filled in. Nothing is written; the save of the System page writes it.
  app.get('/api/skills/draft', (c) => {
    const q = (name) => c.req.query(name);
    return c.json(needSystem(c).draft({ name: q('name'), description: q('description'), category: q('category'), memo: q('memo') }));
  });
  app.post('/api/system/check', async (c) => {
    const s = needSystem(c);
    await s.checkSync();
    return c.json(s.summary());
  });
  app.post('/api/system/rebuild', async (c) => {
    const s = needSystem(c);
    await s.rebuild();
    return c.json(s.mapHtml());
  });

  return app;
}
