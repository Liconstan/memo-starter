import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FOCUS_FILE, focusFile } from '../src/paths.js';
import { FOCUS_TITLE, focusTime, focusUrl, focusModel, focusFrom, focusCard } from '../ui/dash.js';
import { MINIMAL_WIDGETS, parseMinimal } from '../ui/filter.js';
import { makeApp, call, TOKEN, LIAISON_TOKEN, ROOT } from './helpers.js';

// The card "Today's focus" of the Inbox (SYS-183): the file that an agent writes (data/focus-today.json), the route
// that gives it (GET /api/focus/today), the model and the card of ui/dash.js, and its box in the minimal view.
// A small stand-in for a DOM element, enough for the builder of ui/dash.js.
function el(tag, props = {}, ...children) {
  const node = { tag, ...props, children: [], attrs: {}, vars: {},
    style: { setProperty(k, v) { node.vars[k] = v; } },
    append(...more) { for (const c of more) if (c !== '') node.children.push(c); },
    setAttribute(k, v) { node.attrs[k] = v; } };
  node.append(...children);
  return node;
}
const textOf = (node) => (typeof node === 'string' ? node : node.children.map(textOf).join(''));
const find = (node, ok) => (typeof node === 'string' ? [] : [...(ok(node) ? [node] : []), ...node.children.flatMap((c) => find(c, ok))]);

const TODAY = '2026-11-15';
const FILE = { updated: '2026-11-15T18:00:00Z', date: TODAY, note: 'Two things are due today.', items: [
  { title: 'Draft the MEL plan', why: 'due today in Asana', url: 'https://app.asana.com/0/0/123', source: 'asana', spent_min: 65, matched: ['MEL framework scoping'] },
  { title: 'Answer the grant memo', why: 'memo 1739 waits for you', url: '/inbox#memo-1739', source: 'memo', spent_min: 130, matched: [] },
  { title: 'Board call', why: 'on the calendar at 3 PM', url: null, source: 'calendar', spent_min: 0, matched: [] },
], other: [{ task: 'Summit planning and networking', min: 25 }, { task: 'Email', min: 105 }], tracked_min: 325 };
const age = () => '25 min ago';

test('minutes in words, and the addresses the card may link to (SYS-183)', () => {
  assert.deepEqual([65, 130, 25, 60, 0, 59.6, -5, null, 'x', NaN].map(focusTime), ['1 h 05 m', '2 h 10 m', '25 m', '1 h 00 m', '0 m', '1 h 00 m', '0 m', '0 m', '0 m', '0 m']);
  for (const url of ['https://app.asana.com/0/0/123', '/inbox#memo-1739', '/']) assert.equal(focusUrl(url), url);
  for (const url of ['javascript:alert(1)', 'http://app.asana.com/0/0/1', 'https://app.asana.com.evil.example/0/0/1', 'https://example.com/', '//example.com/x', '/\\example.com', '/a b', 'inbox', '', 7, null, undefined]) assert.equal(focusUrl(url), '', String(url));
});

test('the model: the rows of today with their time and bar; a file of another day gives no card (SYS-183)', () => {
  const m = focusModel(FILE, TODAY);
  assert.deepEqual(m.rows.map((r) => [r.title, r.time, r.pct, r.url, r.external]), [
    ['Draft the MEL plan', '1 h 05 m', 50, 'https://app.asana.com/0/0/123', true],
    ['Answer the grant memo', '2 h 10 m', 100, '/inbox#memo-1739', false],
    ['Board call', '0 m', 0, '', false],
  ]);
  assert.deepEqual([m.otherMin, m.note, m.updated], [130, 'Two things are due today.', FILE.updated]);
  assert.deepEqual(m.other.map((t) => [t.task, t.time]), [['Summit planning and networking', '25 m'], ['Email', '1 h 45 m']]);
  // No time on any row: no bar is full, and nothing divides by zero.
  assert.deepEqual(focusModel({ date: TODAY, items: [{ title: 'A' }, { title: 'B', spent_min: 'x' }] }, TODAY).rows.map((r) => r.pct), [0, 0]);
  // No file, a file of yesterday or of tomorrow, or one with no day: no card.
  for (const none of [null, undefined, {}, 'x', { ...FILE, date: '2026-11-14' }, { ...FILE, date: '2026-11-16' }, { ...FILE, date: null }, { updated: null, date: null, items: [] }]) assert.equal(focusModel(none, TODAY), null);
  // A file of today with nothing in it is still a card.
  assert.deepEqual(focusModel({ date: TODAY }, TODAY), { rows: [], other: [], otherMin: 0, note: '', updated: null });
});

test('the card: plain words, a link only to Asana or to this server, the time, a bar, the other time in a details, and the source (SYS-183)', () => {
  const card = focusCard(focusModel(FILE, TODAY), el, { age });
  const rows = find(card, (n) => n.className === 'focus-item');
  assert.deepEqual(rows.map((r) => r.children.filter((c) => c.className !== 'focus-bar').map(textOf)), [
    ['Draft the MEL plan', '1 h 05 m', 'due today in Asana'],
    ['Answer the grant memo', '2 h 10 m', 'memo 1739 waits for you'],
    ['Board call', '0 m', 'on the calendar at 3 PM'],
  ]);
  const links = find(card, (n) => n.tag === 'a');
  assert.deepEqual(links.map((a) => [a.href, a.target, a.rel]), [['https://app.asana.com/0/0/123', '_blank', 'noopener noreferrer'], ['/inbox#memo-1739', undefined, undefined]]);
  assert.equal(find(card, (n) => n.className === 'focus-name')[2].tag, 'span');
  // The bar is sized against the largest row, and a reader of the screen does not get it: the words say the time.
  const bars = find(card, (n) => n.className === 'focus-bar');
  assert.deepEqual(bars.map((b) => [b.attrs['aria-hidden'], b.children[0].vars['--pct']]), [['true', '50%'], ['true', '100%'], ['true', '0%']]);
  assert.equal(rows[0].title, 'Tracked as: MEL framework scoping');
  assert.equal(find(card, (n) => n.tag === 'small').length, 3);
  // The other time: one line, with the tasks behind it.
  const details = find(card, (n) => n.tag === 'details');
  assert.equal(details.length, 1);
  assert.equal(textOf(find(details[0], (n) => n.tag === 'summary')[0]), 'Other tracked time: 2 h 10 m');
  assert.deepEqual(find(details[0], (n) => n.tag === 'li').map((li) => li.children.map(textOf)), [['Summit planning and networking', '25 m'], ['Email', '1 h 45 m']]);
  assert.deepEqual(find(card, (n) => n.tag === 'p').map(textOf), ['Two things are due today.', 'tracked time · updated 25 min ago']);
  assert.equal(focusFrom(null, age), 'tracked time · the file gives no time');
  // Text stays text: the builder gets each word as a child (a text node on the page), never as HTML.
  const sharp = focusCard(focusModel({ date: TODAY, items: [{ title: '<img src=x onerror=alert(1)>', why: '<b>why</b>', url: 'javascript:alert(1)', spent_min: 5 }], other: [{ task: '<script>x</script>', min: 1 }] }, TODAY), el, { age });
  assert.equal(find(sharp, (n) => ['img', 'script', 'b', 'a'].includes(n.tag)).length, 0);
  assert.equal(find(sharp, (n) => 'innerHTML' in n).length, 0);
  assert.equal(textOf(find(sharp, (n) => n.className === 'focus-name')[0]), '<img src=x onerror=alert(1)>');
  assert.ok(!/innerHTML|insertAdjacentHTML/.test(String(focusCard)));
  // Nothing listed and no other time.
  const bare = focusCard(focusModel({ date: TODAY, updated: FILE.updated }, TODAY), el, { age });
  assert.deepEqual(find(bare, (n) => n.tag === 'p').map(textOf), ['Nothing is listed for today.', 'Other tracked time: 0 m', 'tracked time · updated 25 min ago']);
  assert.equal(find(bare, (n) => n.tag === 'details').length, 0);
});

test('GET /api/focus/today gives the file of the agent, the owner only, and writes nothing (SYS-183)', async () => {
  const { app, dataDir } = makeApp();
  const file = focusFile(dataDir);
  assert.equal(file, join(dataDir, 'focus-today.json'));
  assert.equal(FOCUS_FILE, 'focus-today.json');
  const NONE = { updated: null, date: null, note: '', items: [], other: [], tracked_min: 0 };
  const before = readdirSync(dataDir);
  // No file yet.
  const none = await app.request('/api/focus/today', { headers: { Authorization: `Bearer ${TOKEN}` } });
  assert.equal(none.status, 200);
  assert.equal(none.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await none.json(), NONE);
  assert.equal(focusModel(NONE, TODAY), null, 'the page hides the card');
  assert.deepEqual(readdirSync(dataDir), before, 'a read makes no file');
  // The owner only.
  for (const [token, status] of [[null, 401], ['wrong-token-0123456789', 401], [LIAISON_TOKEN, 403]]) assert.equal((await call(app, '/api/focus/today', undefined, token)).status, status);
  // A broken file, an empty one and one of another shape give no day.
  for (const text of ['', '{"date": "2026-11-15", "items": [', 'null', '[]', '"words"', '{"date": "2026-11-15"}', '{"items": []}', '{"date": "2026-02-31", "items": []}', '{"date": "today", "items": []}', '{"date": "2026-11-15", "items": {}}']) {
    writeFileSync(file, text);
    assert.deepEqual((await call(app, '/api/focus/today')).data, NONE, text);
  }
  // The file as the agent writes it.
  const text = `${JSON.stringify(FILE)}\n`;
  writeFileSync(file, text);
  const r = await call(app, '/api/focus/today');
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { ...FILE, items: FILE.items.map((t) => ({ ...t, url: t.url || '' })) });
  assert.deepEqual(focusModel(r.data, TODAY).rows.map((x) => [x.title, x.time]), [['Draft the MEL plan', '1 h 05 m'], ['Answer the grant memo', '2 h 10 m'], ['Board call', '0 m']]);
  // What is not an item is left out, minutes that are no number are 0, and only an address of Asana or a path of this
  // server is kept; a field the card does not use does not pass.
  writeFileSync(file, JSON.stringify({ updated: 'this morning', date: TODAY, note: 7, extra: 'x', tracked_min: '90', items: [null, 'x', { title: '' },
    { title: ' Padded ', why: 3, url: 'javascript:alert(1)', source: 'slack', spent_min: '65', matched: 'x', notes: 'private' },
    { title: 'Other site', url: 'https://example.com/0/0/1', spent_min: -4, matched: ['a', '', 5, null] }, { title: 'Two slashes', url: '//example.com/x', spent_min: 12.4 }],
  other: [null, { task: '' }, { task: 'Mail', min: 9 }, { task: 'No number', min: null }] }));
  assert.deepEqual((await call(app, '/api/focus/today')).data, { updated: null, date: TODAY, note: '7', tracked_min: 0, items: [
    { title: 'Padded', why: '3', url: '', source: '', spent_min: 0, matched: [] },
    { title: 'Other site', why: '', url: '', source: '', spent_min: 0, matched: ['a', '5'] },
    { title: 'Two slashes', why: '', url: '', source: '', spent_min: 12, matched: [] }],
  other: [{ task: 'Mail', min: 9 }, { task: 'No number', min: 0 }] });
  // Read only: no write to the route, the file is as the agent left it, and nothing else is in the folder.
  writeFileSync(file, text);
  for (const method of ['POST', 'PUT', 'DELETE']) {
    const w = await app.request('/api/focus/today', { method, headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify(NONE) });
    assert.equal(w.status, 404, method);
  }
  await call(app, '/api/focus/today');
  assert.equal(readFileSync(file, 'utf8'), text);
  assert.deepEqual(readdirSync(dataDir), [...before, FOCUS_FILE].sort());
  // Not among the reads of the GitHub copy of the Inbox: nothing of her day leaves the computer.
  assert.ok(!/focus-today|api\/focus/i.test(readFileSync(join(ROOT, 'src', 'ledger.js'), 'utf8')));
});

test('the page: the card "Today\'s focus" over the Asana card, its box in the minimal view, and both themes (SYS-183)', () => {
  const page = readFileSync(join(ROOT, 'ui', 'inbox.html'), 'utf8');
  const css = readFileSync(join(ROOT, 'ui', 'common.css'), 'utf8');
  assert.equal(FOCUS_TITLE, "Today's focus");
  const card = `<section class="card dash-card focus-card" id="focus-card" aria-labelledby="h-focus" hidden><div class="card-head"><h2 id="h-focus">${FOCUS_TITLE}</h2></div>`;
  assert.ok(page.includes(card));
  assert.ok(page.indexOf('<aside class="col-side">') < page.indexOf(card) && page.indexOf(card) < page.indexOf('id="asana-card"'));
  // The data is that of the route, today is the day in the zone that the server gives, and the GitHub copy has no card.
  assert.ok(page.includes("focusData = await api('/api/focus/today')"));
  assert.ok(page.includes('dash.focusModel(focusData, todayIn(zone))'));
  assert.ok(page.includes('if (!dash?.focusCard || globalThis.MEMO_LEDGER) return;'));
  // The same times as the Asana card: the start, each 5 minutes, the Refresh button, and a change of the zone.
  assert.ok(page.includes('renderSuggest(); loadFocus(); loadAsana(); })'));
  assert.ok(page.includes('setInterval(loadFocus, 5 * 60000);'));
  assert.ok(page.includes('loadFocus(), loadAsana()]);'));
  assert.ok(page.includes('renderAsana(); renderFocus(); }'));
  // The minimal view.
  assert.deepEqual(MINIMAL_WIDGETS.find((w) => w.key === 'focus'), { key: 'focus', label: "Today's focus" });
  assert.deepEqual(parseMinimal('asana,focus,top3'), ['top3', 'focus', 'asana']);
  assert.ok(css.includes('html.adhd-off:not(.mv-focus) .app.inbox .focus-card { display: none !important; }'));
  for (const line of css.split('\n').filter((l) => l.includes(':not(.mv-focus):not('))) assert.ok(line.includes(':not(.mv-focus):not(.mv-asana)'), line);
  // The colors of the card are only the variables of the themes, so the day and the night theme both work.
  const rules = css.split('\n').filter((l) => /^(a|details)?\.focus-/.test(l));
  assert.ok(rules.length >= 12);
  for (const line of rules) assert.ok(!/#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i.test(line), line);
  assert.ok(rules.some((l) => l.startsWith('.focus-fill') && l.includes('var(--pct, 0%)') && l.includes('var(--accent)')));
  assert.ok(rules.some((l) => l.startsWith('a.focus-name:focus-visible') && l.includes('outline')));
});
