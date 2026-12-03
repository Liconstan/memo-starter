// `memo who <name>` (memo 1724, fix 3): who a name can be, from the people files of the vault. It gives each
// candidate, never one settled answer: a match by the slug or the name, by a nickname (Dave for David), by an alias
// of the file, or by a line of people/_settled.md that names the person. Each candidate has its organisation and its
// last contact, so the agent can tell two people with one name apart. A match by alias alone is a candidate to
// confirm, not a fact: the alias "catarina" on Katarina's file is not proof that a new Catarina is Katarina. On only with "who": true in local/memory-fixes.json.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// A short name and the full names it can stand for. Each direction counts: "David" also finds a file named Dave.
const NICKNAMES = {
  dave: ['david'], dan: ['daniel'], liz: ['elizabeth'], rob: ['robert'], bob: ['robert'], mike: ['michael'],
  alex: ['alexander', 'alexandra'], ollie: ['oliver'], sam: ['samuel', 'samantha'], chris: ['christopher', 'christine'],
  kate: ['katherine'], katie: ['katherine'],
};
const FULL = {};
for (const [nick, fulls] of Object.entries(NICKNAMES)) for (const f of fulls) (FULL[f] ||= []).push(nick);
// The other forms of a word: the full names of a nickname, the nicknames of a full name.
export const variants = (word) => [...(NICKNAMES[word] || []), ...(FULL[word] || [])];

// Lower case, no accents, the words only: "Lopez-Hidalgo" gives lopez and hidalgo.
export const words = (text) => String(text || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

const unquote = (v) => v.trim().replace(/^["']|["']$/g, '').trim();
function frontmatter(text) {
  const out = {};
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (m) for (const line of m[1].split('\n')) {
    const k = line.match(/^([A-Za-z_]+):\s*(.*)$/);
    if (k) out[k[1]] = k[2].trim();
  }
  return out;
}
const list = (v) => String(v || '').replace(/^\[|\]$/g, '').split(',').map(unquote).filter(Boolean);

// The last contact of a person file: the line "- Last contact: <date>" of "At a glance", or the newest line of the
// interaction log that is not a mention ("meeting (mention)"), or "none". The same rule as scripts/people-index.py.
export function lastContact(text) {
  const glance = text.match(/^- Last contact:\s*(\d{4}-\d{2}-\d{2})/m);
  if (glance) return glance[1];
  let newest = '';
  for (const m of text.matchAll(/^- (\d{4}-\d{2}-\d{2})\s+[—–-]\s+([^—–\n]*)/gm)) {
    if (/mention/i.test(m[2])) continue;
    if (m[1] > newest) newest = m[1];
  }
  return newest || 'none';
}

// Each person file of the vault: people/*.md, without the files that start with "_" and without _merged/.
export function loadPeople(vault) {
  const dir = join(vault, 'people');
  let names = [];
  try { names = readdirSync(dir).filter((n) => n.endsWith('.md') && !n.startsWith('_')).sort(); } catch { return []; }
  const people = [];
  for (const file of names) {
    let text;
    try { text = readFileSync(join(dir, file), 'utf8'); } catch { continue; }
    const fm = frontmatter(text);
    const slug = file.slice(0, -3);
    people.push({
      slug, name: unquote(fm.name || '') || slug, org: unquote(fm.org || ''), aliases: list(fm.aliases),
      emails: [...list(fm.email), ...list(fm.emails)].map((e) => e.toLowerCase()),
      sensitive: Boolean(fm.sensitive && !/^(false|no)$/i.test(unquote(fm.sensitive))), last: lastContact(text),
    });
  }
  return people;
}

// The lines of people/_settled.md ("- <name or question> — <answer> — <memo, date>") that hold each word of the name.
function settledLines(vault, query) {
  let text;
  try { text = readFileSync(join(vault, 'people', '_settled.md'), 'utf8'); } catch { return []; }
  return text.split('\n').filter((l) => /^\s*-\s+\S/.test(l)).map((l) => l.replace(/^\s*-\s+/, '').trim())
    .filter((l) => { const w = new Set(words(l)); return query.every((q) => w.has(q)); });
}

const KIND_ORDER = { name: 0, nickname: 1, alias: 2, settled: 3 };

// who(vault, 'Dave') gives { query, candidates: [{ slug, name, org, last, sensitive, kind, via, settled }], settled: [lines],
// verdict: 'none' | 'one' | 'confirm' | 'ambiguous' }. "confirm": one candidate, by alias or _settled only.
export function who(vault, name) {
  const raw = String(name || '').trim();
  const query = words(raw);
  const people = loadPeople(vault);
  const candidates = [];
  const seen = new Set();
  const add = (p, kind, via) => { if (!seen.has(p.slug)) { seen.add(p.slug); candidates.push({ slug: p.slug, name: p.name, org: p.org, last: p.last, sensitive: p.sensitive, kind, via }); } };
  // word matches a set of words as itself, or as a nickname form.
  const direct = (set) => query.every((q) => set.has(q));
  const loose = (set) => query.every((q) => set.has(q) || variants(q).some((v) => set.has(v)));
  if (query.length) {
    const email = raw.includes('@') ? raw.toLowerCase() : null;
    for (const p of people) {
      const own = new Set([...words(p.name), ...words(p.slug)]);
      if (email && p.emails.includes(email)) add(p, 'name', 'email');
      else if (direct(own)) add(p, 'name', 'name');
      else if (loose(own)) add(p, 'nickname', `nickname: ${query.filter((q) => !own.has(q)).map((q) => `${q} for ${variants(q).find((v) => own.has(v))}`).join(', ')}`);
      else {
        const alias = p.aliases.find((a) => loose(new Set(words(a))));
        if (alias) add(p, 'alias', `alias "${alias}"`);
      }
    }
  }
  const settled = query.length ? settledLines(vault, query) : [];
  // A person whose full name is in a settled line that holds the name: "Kaley" of one meeting is Kailey Sharman.
  // Only a line that names one or two people counts: a line with a list of names says nothing about this name.
  const named = new Set();
  for (const line of settled) {
    const flat = ` ${words(line).join(' ')} `;
    const inLine = people.filter((p) => { const full = words(p.name); return full.length >= 2 && flat.includes(` ${full.join(' ')} `); });
    if (inLine.length > 2) continue;
    for (const p of inLine) { named.add(p.slug); add(p, 'settled', '_settled.md line'); }
  }
  for (const c of candidates) c.settled = named.has(c.slug);
  const first = (c) => (words(c.name)[0] === query[0] || variants(query[0] || '').includes(words(c.name)[0]) ? 0 : 1);
  candidates.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || b.settled - a.settled || first(a) - first(b) || (a.last === 'none') - (b.last === 'none') || b.last.localeCompare(a.last) || a.slug.localeCompare(b.slug));
  const strong = candidates.filter((c) => c.kind === 'name' || c.kind === 'nickname').length;
  const verdict = !candidates.length ? 'none' : candidates.length > 1 ? 'ambiguous' : strong ? 'one' : 'confirm';
  return { query: raw, candidates, settled, verdict, strong };
}

const MAX_SHOWN = 12;
const MAX_SETTLED = 5;
const cut = (t, n) => (t.length > n ? `${t.slice(0, n - 3)}...` : t);

// The answer as text, for the agent.
export function whoText(r) {
  const n = r.candidates.length;
  const weakOnly = n > 0 && r.strong === 0;
  const head = {
    none: `memo who "${r.query}": no file: check the CRM, if there is one.`,
    one: `memo who "${r.query}": 1 candidate.`,
    confirm: `memo who "${r.query}": candidate, confirm by org or email (matched by ${r.candidates[0]?.kind === 'settled' ? '_settled.md' : 'alias'} only). No file under this name: check the CRM, if there is one.`,
    ambiguous: `memo who "${r.query}": ambiguous: ${n} candidates.${weakOnly ? ' All by alias or _settled.md only: confirm by org or email. No file under this name: check the CRM, if there is one.' : ' Tell them apart by org and last contact; if the context does not settle it, ask.'}`,
  }[r.verdict];
  const lines = [head];
  for (const c of r.candidates.slice(0, MAX_SHOWN)) {
    const weak = c.kind === 'alias' || c.kind === 'settled';
    lines.push(`- people/${c.slug}.md | ${c.name} | ${cut(c.org || 'org not in file', 70)} | last contact ${c.last} | by ${c.via}${weak && !weakOnly ? ' (confirm by org or email)' : ''}${c.settled && c.kind !== 'settled' ? ' | named in a _settled.md line below' : ''}${c.sensitive ? ' | sensitive: read the file first' : ''}`);
  }
  if (n > MAX_SHOWN) lines.push(`- and ${n - MAX_SHOWN} more: give a second name or the organisation.`);
  if (r.settled.length) {
    lines.push('people/_settled.md:');
    for (const l of r.settled.slice(0, MAX_SETTLED)) lines.push(`- ${cut(l, 240)}`);
    if (r.settled.length > MAX_SETTLED) lines.push(`- and ${r.settled.length - MAX_SETTLED} more lines.`);
  }
  return `${lines.join('\n')}\n`;
}
