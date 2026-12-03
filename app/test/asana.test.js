import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ASANA_FILE, asanaFile } from '../src/paths.js';
import { ASANA_TITLE, ASANA_MAX, ASANA_NONE, asanaDue, asanaModel, asanaCount, asanaUpdated, asanaCard } from '../ui/dash.js';
import { MINIMAL_WIDGETS, parseMinimal, todayIn } from '../ui/filter.js';
import { makeApp, call, TOKEN, LIAISON_TOKEN, ROOT } from './helpers.js';

// The widget "Asana: due next" of the Inbox (memo 1623): the file that the agents write (data/asana-mine.json), the
// route that gives it (GET /api/asana/mine), the model and the card of ui/dash.js, and its box in the minimal view.
// A small stand-in for a DOM element, enough for the builder of ui/dash.js.
function el(tag, props = {}, ...children) {
  const node = { tag, ...props, children: [], attrs: {}, listeners: {},
    append(...more) { for (const c of more) if (c !== '') node.children.push(c); },
    setAttribute(k, v) { node.attrs[k] = v; },
    addEventListener(name, fn) { node.listeners[name] = fn; } };
  node.append(...children);
  return node;
}
const textOf = (node) => (typeof node === 'string' ? node : node.children.map(textOf).join(''));
const find = (node, ok) => (typeof node === 'string' ? [] : [...(ok(node) ? [node] : []), ...node.children.flatMap((c) => find(c, ok))]);

const TODAY = '2026-11-13'; // a Friday
const FILE = { updated: '2026-11-13T16:30:00Z', tasks: [
  { gid: '11', name: 'Thank-you letters', due_on: '2026-11-20', project: 'Fundraising', url: 'https://app.asana.com/0/0/11' },
  { gid: '12', name: 'Board pre-read', due_on: '2026-11-13', project: 'Board', url: 'https://app.asana.com/0/0/12' },
  { gid: '13', name: 'Someday idea', due_on: null, project: 'Ideas', url: 'https://app.asana.com/0/0/13' },
  { gid: '14', name: 'Call the printer', due_on: '2026-11-14', project: 'Events', parent: 'Year-end appeal', url: 'https://app.asana.com/0/0/14' },
  { gid: '15', name: 'File the receipts', due_on: '2026-11-10', project: 'Finance', url: 'https://app.asana.com/0/0/15' },
  { gid: '16', name: 'Renew the domain', due_on: '2026-11-12', project: '', url: 'https://app.asana.com/0/0/16' },
] };

test('when a task is due, in words relative to today (memo 1623)', () => {
  assert.equal(asanaDue('2026-11-13', TODAY), 'today');
  assert.equal(asanaDue('2026-11-14', TODAY), 'tomorrow');
  assert.equal(asanaDue('2026-11-15', TODAY), 'Sun Nov 15');
  assert.equal(asanaDue('2026-11-20', TODAY), 'Fri Nov 20');
  assert.equal(asanaDue('2026-11-12', TODAY), '1 day overdue');
  assert.equal(asanaDue('2026-11-10', TODAY), '3 days overdue');
  assert.equal(asanaDue('2026-10-13', TODAY), '31 days overdue');
  // Another year has its year; the change of the clocks (Nov 1) adds or loses no day.
  assert.equal(asanaDue('2027-01-04', TODAY), 'Mon Jan 4, 2027');
  assert.equal(asanaDue('2026-11-02', '2026-10-31'), 'Mon Nov 2');
  assert.equal(asanaDue('2026-10-31', '2026-11-02'), '2 days overdue');
});

test('the model: the tasks with a date, the soonest first and the overdue at the top; the others only counted (memo 1623)', () => {
  const m = asanaModel(FILE, TODAY);
  assert.equal(m.state, 'list');
  assert.deepEqual(m.rows.map((r) => [r.name, r.words, r.late, r.today]), [
    ['File the receipts', '3 days overdue', true, false],
    ['Renew the domain', '1 day overdue', true, false],
    ['Board pre-read', 'today', false, true],
    ['Call the printer', 'tomorrow', false, false],
    ['Thank-you letters', 'Fri Nov 20', false, false],
  ]);
  assert.deepEqual(m.rows.map((r) => r.from), ['Finance', '', 'Board', 'Events · part of Year-end appeal', 'Fundraising']);
  assert.equal(m.rows[0].url, 'https://app.asana.com/0/0/15');
  assert.deepEqual([m.more, m.undated, m.updated], [0, 1, '2026-11-13T16:30:00Z']);
  assert.ok(!m.rows.some((r) => r.name === 'Someday idea'), 'a task with no due date is not in the list');
  assert.equal(asanaCount(m), '1 task has no due date.');
  // At most 10 rows; the rest is a count. The same day keeps the order of the file.
  const many = { updated: FILE.updated, tasks: [...Array.from({ length: 14 }, (_, i) => ({ name: `Task ${i + 1}`, due_on: i < 3 ? '2026-11-16' : `2026-12-${String(i + 1).padStart(2, '0')}` })), { name: 'No date' }, { name: 'Bad date', due_on: 'soon' }, { name: 'No such day', due_on: '2026-02-31' }] };
  const long = asanaModel(many, TODAY);
  assert.equal(ASANA_MAX, 10);
  assert.equal(long.rows.length, 10);
  assert.deepEqual(long.rows.slice(0, 4).map((r) => r.name), ['Task 1', 'Task 2', 'Task 3', 'Task 4']);
  assert.deepEqual([long.more, long.undated], [4, 3]);
  assert.equal(asanaCount(long), '4 more tasks with a due date. 3 tasks have no due date.');
  assert.equal(asanaCount({ more: 1, undated: 0 }), '1 more task with a due date.');
  assert.equal(asanaCount({ more: 0, undated: 0 }), '');
  // Only an address of Asana becomes a link.
  for (const url of ['javascript:alert(1)', 'http://app.asana.com/0/0/1', 'https://app.asana.com.evil.example/0/0/1', 'https://example.com/', 7, null, undefined]) {
    assert.equal(asanaModel({ updated: FILE.updated, tasks: [{ name: 'A', due_on: TODAY, url }] }, TODAY).rows[0].url, '', String(url));
  }
  // No file yet, or an empty one: no list. A file with a time and no task is a list with nothing in it.
  for (const none of [null, undefined, {}, { updated: null, tasks: [] }, { tasks: 'x' }, { updated: 'not a time', tasks: [{ name: '  ' }, null, 4] }]) {
    assert.deepEqual(asanaModel(none, TODAY), { state: 'none', rows: [], more: 0, undated: 0, updated: null });
  }
  assert.deepEqual(asanaModel({ updated: FILE.updated, tasks: [] }, TODAY), { state: 'list', rows: [], more: 0, undated: 0, updated: FILE.updated });
});

test('the card: a list of plain words, each name a link to Asana in a new tab, "overdue" as a word, and the time of the file (memo 1623)', () => {
  const card = asanaCard(asanaModel(FILE, TODAY), el, { timeZone: 'America/Los_Angeles' });
  const list = find(card, (n) => n.tag === 'ul');
  assert.equal(list.length, 1);
  const rows = list[0].children;
  assert.deepEqual(rows.map((r) => r.tag), ['li', 'li', 'li', 'li', 'li']);
  assert.deepEqual(rows.map((r) => r.children.map(textOf)), [
    ['File the receipts', '3 days overdue', 'Finance'],
    ['Renew the domain', '1 day overdue'],
    ['Board pre-read', 'due today', 'Board'],
    ['Call the printer', 'due tomorrow', 'Events · part of Year-end appeal'],
    ['Thank-you letters', 'due Fri Nov 20', 'Fundraising'],
  ]);
  const links = find(card, (n) => n.tag === 'a');
  assert.equal(links.length, 5);
  for (const a of links) {
    assert.match(a.href, /^https:\/\/app\.asana\.com\/0\/0\/\d+$/);
    assert.deepEqual([a.target, a.rel], ['_blank', 'noopener noreferrer']);
    assert.match(a.title, /new tab/);
  }
  // The overdue rows have the class of the color, and the word; no row says it with a picture or a color alone.
  assert.deepEqual(rows.map((r) => r.children[1].className), ['asana-due late', 'asana-due late', 'asana-due today', 'asana-due', 'asana-due']);
  assert.equal(find(card, (n) => ['img', 'svg', 'i', 'button'].includes(n.tag)).length, 0);
  assert.equal(rows[0].children[2].tag, 'small');
  const lines = find(card, (n) => n.tag === 'p').map(textOf);
  assert.deepEqual(lines, ['1 task has no due date.', 'Updated Fri, Nov 13, 8:30 AM']);
  // The time of the file is in her zone.
  assert.equal(asanaUpdated('2026-11-13T16:30:00Z', 'America/New_York'), 'Updated Fri, Nov 13, 11:30 AM');
  assert.equal(asanaUpdated('2026-11-13T16:30:00Z', 'No/Zone'), 'Updated Fri, Nov 13, 4:30 PM');
  assert.equal(asanaUpdated(null, 'UTC'), 'Updated: the file gives no time.');
  // A name with no address of Asana is words with no link.
  const plain = asanaCard(asanaModel({ updated: FILE.updated, tasks: [{ name: 'No link', due_on: TODAY, url: 'javascript:alert(1)' }] }, TODAY), el);
  assert.equal(find(plain, (n) => n.tag === 'a').length, 0);
  assert.equal(textOf(find(plain, (n) => n.className === 'asana-name')[0]), 'No link');
  // No file yet.
  const none = asanaCard(asanaModel(null, TODAY), el);
  assert.equal(textOf(none), ASANA_NONE);
  assert.equal(ASANA_NONE, 'No Asana list yet.');
  // A file with only tasks that have no date: no list, the count, the time.
  const undated = asanaCard(asanaModel({ updated: FILE.updated, tasks: [{ name: 'A' }, { name: 'B' }] }, TODAY), el, { timeZone: 'UTC' });
  assert.deepEqual(find(undated, (n) => n.tag === 'p').map(textOf), ['No open task with a due date.', '2 tasks have no due date.', 'Updated Fri, Nov 13, 4:30 PM']);
  assert.equal(find(undated, (n) => n.tag === 'ul').length, 0);
});

test('GET /api/asana/mine gives the file of the agents, the owner only, and writes nothing (memo 1623)', async () => {
  const { app, dataDir } = makeApp();
  const file = asanaFile(dataDir);
  assert.equal(file, join(dataDir, 'asana-mine.json'));
  assert.equal(ASANA_FILE, 'asana-mine.json');
  const before = readdirSync(dataDir);
  // No file yet.
  const none = await app.request('/api/asana/mine', { headers: { Authorization: `Bearer ${TOKEN}` } });
  assert.equal(none.status, 200);
  assert.equal(none.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await none.json(), { updated: null, tasks: [] });
  assert.deepEqual(readdirSync(dataDir), before, 'a read makes no file');
  // The owner only.
  for (const [token, status] of [[null, 401], ['wrong-token-0123456789', 401], [LIAISON_TOKEN, 403]]) assert.equal((await call(app, '/api/asana/mine', undefined, token)).status, status);
  // A broken file, an empty one and one of another shape give no list.
  for (const text of ['', '{"updated": "2026-11-13T16:30:00Z", "tasks": [', 'null', '[]', '"words"', '{"updated": "2026-11-13T16:30:00Z"}', '{"tasks": {}}']) {
    writeFileSync(file, text);
    assert.deepEqual((await call(app, '/api/asana/mine')).data, { updated: null, tasks: [] }, text);
  }
  // The file as the agents write it.
  const text = `${JSON.stringify(FILE)}\n`;
  writeFileSync(file, text);
  const r = await call(app, '/api/asana/mine');
  assert.equal(r.status, 200);
  assert.equal(r.data.updated, FILE.updated);
  assert.deepEqual(r.data.tasks.map((t) => [t.gid, t.name, t.due_on, t.project, t.parent, t.url]), FILE.tasks.map((t) => [t.gid, t.name, t.due_on, t.project, t.parent || '', t.url]));
  assert.deepEqual(asanaModel(r.data, TODAY).rows.map((x) => x.name), ['File the receipts', 'Renew the domain', 'Board pre-read', 'Call the printer', 'Thank-you letters']);
  // What is not a task is left out, a date that is no day is none, and only an address of Asana is kept: a task
  // with a number for its gid gets the address of Asana for it.
  writeFileSync(file, JSON.stringify({ updated: 'yesterday', extra: 'x', tasks: [null, 'x', { name: '' }, { gid: 21, name: ' Padded ', due_on: '2026-11-14T10:00:00Z', url: 'javascript:alert(1)', notes: 'private' },
    { gid: 'abc', name: 'Other site', due_on: '2026-02-31', url: 'https://example.com/0/0/1' }, { name: 'Bare', due_on: '2026-11-14' }] }));
  assert.deepEqual((await call(app, '/api/asana/mine')).data, { updated: null, tasks: [
    { gid: '21', name: 'Padded', due_on: null, project: '', parent: '', url: 'https://app.asana.com/0/0/21' },
    { gid: 'abc', name: 'Other site', due_on: null, project: '', parent: '', url: '' },
    { gid: '', name: 'Bare', due_on: '2026-11-14', project: '', parent: '', url: '' }] });
  // Read only: no write to the route, the file is as the agent left it, and nothing else is in the folder.
  writeFileSync(file, text);
  for (const method of ['POST', 'PUT', 'DELETE']) {
    const w = await app.request('/api/asana/mine', { method, headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ updated: null, tasks: [] }) });
    assert.equal(w.status, 404, method);
  }
  await call(app, '/api/asana/mine');
  assert.equal(readFileSync(file, 'utf8'), text);
  assert.deepEqual(readdirSync(dataDir), [...before, ASANA_FILE].sort());
  // Not among the reads of the GitHub copy of the Inbox: no task leaves the computer.
  assert.ok(!/asana/i.test(readFileSync(join(ROOT, 'src', 'ledger.js'), 'utf8')));
});

test('the page: the card "Asana: due next" in the side column, with a heading, its box in the minimal view, and both themes (memo 1623)', async () => {
  const page = readFileSync(join(ROOT, 'ui', 'inbox.html'), 'utf8');
  const css = readFileSync(join(ROOT, 'ui', 'common.css'), 'utf8');
  // A section of the side column, between Skill Suggestion and Today, named by its heading, hidden until the data is there.
  assert.equal(ASANA_TITLE, 'Asana: due next');
  const card = `<section class="card dash-card asana-card" id="asana-card" aria-labelledby="h-asana" hidden><div class="card-head"><h2 id="h-asana">${ASANA_TITLE}</h2></div>`;
  assert.ok(page.includes(card));
  assert.ok(page.indexOf('<aside class="col-side">') < page.indexOf(card) && page.indexOf('id="skill-suggest"') < page.indexOf(card) && page.indexOf(card) < page.indexOf('<section class="card today">'));
  // The data is that of the route, today is the day in the zone that the server gives, and the GitHub copy has no card.
  assert.ok(page.includes("asanaData = await api('/api/asana/mine')"));
  assert.ok(page.includes('dash.asanaModel(asanaData, todayIn(zone))'));
  assert.ok(page.includes('dash.asanaCard(model, el, { timeZone: zone })'));
  assert.ok(page.includes('if (!dash?.asanaCard || globalThis.MEMO_LEDGER) return;'));
  assert.ok(page.includes('loadFocus(), loadAsana()]);'), 'the Refresh button asks again');
  assert.equal(todayIn('America/Los_Angeles', new Date('2026-11-14T07:30:00Z')), '2026-11-13');
  // The minimal view: the box, the key that the server takes, the rule that hides the card, and the side column
  // stays while the card is picked.
  assert.deepEqual(MINIMAL_WIDGETS.find((w) => w.key === 'asana'), { key: 'asana', label: 'Asana due next' });
  assert.deepEqual(parseMinimal('asana,top3'), ['top3', 'asana']);
  assert.ok(css.includes('html.adhd-off:not(.mv-asana) .app.inbox .asana-card { display: none !important; }'));
  for (const line of css.split('\n').filter((l) => l.includes(':not(.mv-focus):not('))) assert.ok(line.includes(':not(.mv-focus):not(.mv-asana):not(.mv-suggest)'), line);
  const { app } = makeApp({ now: () => new Date('2026-11-13T20:00:00Z') });
  assert.equal((await call(app, '/api/prefs', { minimal: 'top3,asana' })).data.minimal, 'top3,asana');
  assert.equal((await call(app, '/api/prefs')).data.minimal, 'top3,asana');
  // The colors of the card are only the variables of the themes, so the day and the night theme both work.
  const rules = css.split('\n').filter((l) => /^(a)?\.asana-/.test(l));
  assert.ok(rules.length >= 8);
  for (const line of rules) assert.ok(!/#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i.test(line), line);
  assert.ok(rules.some((l) => l.startsWith('.asana-due.late') && l.includes('var(--hi-ink)')));
  assert.ok(rules.some((l) => l.startsWith('a.asana-name:focus-visible') && l.includes('outline')));
});
