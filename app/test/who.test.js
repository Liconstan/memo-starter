import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lastContact, loadPeople, variants, who, whoText, words } from '../src/who.js';

const run = promisify(execFile);
const CLI = join(import.meta.dirname, '..', 'scripts', 'memo.mjs');

const person = ({ name, org = '', aliases, email, sensitive, glance, log = [] }) => [
  '---', 'type: person', `name: ${name}`, `org: ${org}`, 'role: x',
  ...(aliases ? [`aliases: [${aliases.join(', ')}]`] : []), ...(email ? [`email: ${email}`] : []), ...(sensitive ? [`sensitive: "${sensitive}"`] : []),
  '---', '', `# ${name}`, '', '## At a glance', ...(glance ? [`- Last contact: ${glance}`] : ['- Contact: email']), '', '## Interaction log', ...log, '',
].join('\n');

// A vault with made-up people: three Davids (one with the alias Dave), two Robs and a Robert, an Robin, a Katarina
// with the alias "catarina", a Kailey that a settled line calls "Kaley", and files that are not people.
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'memo-who-'));
  const vault = join(dir, 'vault');
  const people = join(vault, 'people');
  mkdirSync(join(people, '_merged'), { recursive: true });
  const put = (slug, p) => writeFileSync(join(people, `${slug}.md`), person(p));
  put('david-okoro', { name: 'David Okoro', org: 'River Fund', aliases: ['Dave Okoro'], log: ['- 2026-11-12 — meeting (mention) — named by a third person', '- 2026-04-23 — email — a thread'] });
  put('david-lindqvist', { name: 'David Lindqvist', org: 'Board', glance: '2026-11-15, meeting' });
  put('david-ames', { name: 'David Ames', org: 'Humane Test' });
  put('rob-ferrow', { name: 'Rob Ferrow', org: 'Home Org', glance: '2026-11-15' });
  put('rob-whitlock', { name: 'Rob Whitlock', org: 'Roads Project', glance: '2026-10-13' });
  put('robert-brannigan', { name: 'Robert Brannigan', glance: '2026-11-13' });
  put('robin-kestrel', { name: 'Robin Kestrel', org: 'Orchard Test' });
  put('katarina-sorek', { name: 'Katarina Sorek', org: 'Welfare Fund Test', aliases: ['katarina', 'catarina'], email: 'katarina@example.org', sensitive: 'grant terms', glance: '2026-11-04' });
  put('kailey-sharman', { name: 'Kailey Sharman', org: 'Home Org', glance: '2026-11-10' });
  put('kaley-brewer', { name: 'Kaley Brewer', org: 'Ethology Test', glance: '2026-04-29' });
  put('rene-osorio', { name: 'René Osorio', org: 'Test Lab' });
  writeFileSync(join(people, '_index.md'), '- [[people/dave-nobody]] | not a person file');
  writeFileSync(join(people, '_template.md'), person({ name: 'Dave Template' }));
  writeFileSync(join(people, '_merged', 'dave-merged.md'), person({ name: 'Dave Merged' }));
  writeFileSync(join(people, '_settled.md'), [
    '---', 'type: team', '---', '', '# Settled answers', '',
    '- "Kaley" of the website design review — Kailey Sharman — memo 646, 2026-11-02',
    '- New people (David Ames, Rob Ferrow, Rob Whitlock, Robin Kestrel) — spellings confirmed; Kaley not among them — memo 690',
    '- Zed, the caterer — Rene Osorio — memo 700',
  ].join('\n'));
  const local = join(dir, 'local');
  mkdirSync(local);
  return { vault, local };
}
const slugs = (r) => r.candidates.map((c) => c.slug);

test('a nickname finds each David, with the organisation and the last contact; the merged and "_" files are not people', () => {
  const { vault } = fixture();
  assert.equal(loadPeople(vault).length, 11);
  const r = who(vault, 'Dave');
  assert.equal(r.verdict, 'ambiguous');
  assert.deepEqual(slugs(r), ['david-lindqvist', 'david-okoro', 'david-ames'], 'the newest last contact first, no date last');
  assert.ok(r.candidates.every((c) => c.kind === 'nickname'));
  const okoro = r.candidates[1];
  assert.equal(okoro.org, 'River Fund');
  assert.equal(okoro.last, '2026-04-23', 'a mention is not a contact');
  const text = whoText(r);
  assert.match(text, /^memo who "Dave": ambiguous: 3 candidates\./);
  assert.match(text, /- people\/david-okoro\.md \| David Okoro \| River Fund \| last contact 2026-04-23 \| by nickname: dave for david\n/);
  assert.match(text, /- people\/david-ames\.md \| David Ames \| Humane Test \| last contact none \|/);
  assert.deepEqual(slugs(who(vault, 'Dave Okoro')), ['david-okoro']);
  assert.equal(who(vault, 'dave okoro').verdict, 'one');
});

test('Rob finds the Robs and the Robert, not Robin; a full name gives one candidate', () => {
  const { vault } = fixture();
  const r = who(vault, 'Rob');
  assert.deepEqual(slugs(r), ['rob-ferrow', 'rob-whitlock', 'robert-brannigan']);
  assert.deepEqual(r.candidates.map((c) => c.kind), ['name', 'name', 'nickname']);
  assert.match(whoText(r), /robert-brannigan\.md \| Robert Brannigan \| org not in file \|/);
  const one = who(vault, 'Rob Whitlock');
  assert.equal(one.verdict, 'one');
  assert.match(whoText(one), /^memo who "Rob Whitlock": 1 candidate\.\n- people\/rob-whitlock\.md \| Rob Whitlock \| Roads Project \| last contact 2026-10-13 \| by name\npeople\/_settled\.md:\n- New people /);
  assert.deepEqual(slugs(who(vault, 'Robert')), ['robert-brannigan', 'rob-ferrow', 'rob-whitlock'], 'a full name finds its nickname too');
});

test('a hit by alias alone is a candidate to confirm, never a settled answer (case R8)', () => {
  const { vault } = fixture();
  const r = who(vault, 'Catarina');
  assert.equal(r.verdict, 'confirm');
  assert.deepEqual(slugs(r), ['katarina-sorek']);
  assert.equal(r.candidates[0].kind, 'alias');
  const text = whoText(r);
  assert.match(text, /^memo who "Catarina": candidate, confirm by org or email \(matched by alias only\)\. No file under this name: check the CRM, if there is one\./);
  assert.match(text, /katarina-sorek\.md \| Katarina Sorek \| Welfare Fund Test \| last contact 2026-11-04 \| by alias "catarina" \| sensitive: read the file first/);
  assert.equal(who(vault, 'Katarina').verdict, 'one', 'her own name is a name match');
  assert.equal(who(vault, 'katarina@example.org').verdict, 'one', 'an email address of the file');
});

test('a settled line adds the person it names, and the lines are shown', () => {
  const { vault } = fixture();
  const r = who(vault, 'Kaley');
  assert.equal(r.verdict, 'ambiguous');
  assert.deepEqual(slugs(r), ['kaley-brewer', 'kailey-sharman'], 'the line with four names adds nobody');
  assert.equal(r.candidates[1].kind, 'settled');
  const text = whoText(r);
  assert.match(text, /kailey-sharman\.md \| Kailey Sharman \| Home Org \| last contact 2026-11-10 \| by _settled\.md line \(confirm by org or email\)/);
  assert.match(text, /people\/_settled\.md:\n- "Kaley" of the website design review — Kailey Sharman — memo 646, 2026-11-02\n- New people/);
  const zed = who(vault, 'Zed');
  assert.equal(zed.verdict, 'confirm');
  assert.deepEqual(slugs(zed), ['rene-osorio'], 'the accent does not matter');
  assert.match(whoText(zed), /matched by _settled\.md only/);
});

test('no file: check the CRM', () => {
  const { vault } = fixture();
  const r = who(vault, 'Zebedee');
  assert.equal(r.verdict, 'none');
  assert.equal(whoText(r), 'memo who "Zebedee": no file: check the CRM, if there is one.\n');
  assert.equal(who(join(vault, 'none'), 'Rob').verdict, 'none', 'a vault that is not there');
  assert.equal(who(vault, 'Aid').verdict, 'none', 'a part of a word is not a match');
});

test('words, nickname forms and the last contact', () => {
  assert.deepEqual(words('René  Lopez-Hidalgo'), ['rene', 'lopez', 'hidalgo']);
  assert.deepEqual(variants('bob'), ['robert']);
  assert.deepEqual(variants('robert').sort(), ['bob', 'rob']);
  assert.deepEqual(variants('alex').sort(), ['alexander', 'alexandra']);
  assert.deepEqual(variants('katherine').sort(), ['kate', 'katie']);
  for (const n of ['dave', 'rob', 'liz', 'mike', 'ollie', 'sam', 'chris']) assert.ok(variants(n).length >= 1, n);
  assert.equal(lastContact('- Last contact: 2026-11-10, meeting\n- 2026-11-12 — email — x'), '2026-11-10');
  assert.equal(lastContact('- 2026-03-01 — email — x\n- 2026-05-02 — slack — y\n- 2026-06-01 — meeting (mentioned) — z'), '2026-05-02');
  assert.equal(lastContact('# Nobody'), 'none');
});

test('memo who through the client: on with the switch, off without it, and a line in the timing log', async () => {
  const f = fixture();
  const memo = async (args) => (await run('node', [CLI, ...args], { env: { ...process.env, MEMO_LOCAL: f.local, MEMO_VAULT: f.vault, MEMO_TOKEN: '' } })).stdout;
  assert.match(await memo(['who', 'Dave']), /^memo who is off \(.*memory-fixes\.json\)\. Look in people\/ of the vault as before/);
  writeFileSync(join(f.local, 'memory-fixes.json'), '{"checklist": true, "who": false}');
  assert.match(await memo(['who', 'Dave']), /^memo who is off/);
  assert.throws(() => readFileSync(join(f.local, 'metrics', 'memory-fixes.jsonl')), 'no timing line while off');
  writeFileSync(join(f.local, 'memory-fixes.json'), '{"who": true}');
  assert.match(await memo(['who', 'Dave']), /^memo who "Dave": ambiguous: 3 candidates\./);
  assert.match(await memo(['who', 'Catarina']), /candidate, confirm by org or email/);
  assert.match(await memo(['who', 'Rob', 'Whitlock']), /^memo who "Rob Whitlock": 1 candidate\./);
  assert.match(await memo(['who', 'Zebedee']), /no file: check the CRM, if there is one/);
  const events = readFileSync(join(f.local, 'metrics', 'memory-fixes.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(events.map((e) => [e.event, e.extra]), [
    ['who', { candidates: 3, verdict: 'ambiguous' }], ['who', { candidates: 1, verdict: 'confirm' }],
    ['who', { candidates: 1, verdict: 'one' }], ['who', { candidates: 0, verdict: 'none' }],
  ]);
  await assert.rejects(run('node', [CLI, 'who'], { env: { ...process.env, MEMO_LOCAL: f.local, MEMO_VAULT: f.vault } }), /Give a name/);
});
