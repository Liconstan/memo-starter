import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CHECKLIST, SAFETY } from '../src/memory-fixes.js';
import { helperBlock, matchingLines, memoryIndexFiles } from '../src/helper-checklist.js';

const run = promisify(execFile);
const CLI = join(import.meta.dirname, '..', 'scripts', 'memo.mjs');

// A vault with three lessons, and a Claude account with the memory index of one project.
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'memo-helper-'));
  const vault = join(dir, 'vault');
  mkdirSync(join(vault, 'scripts'), { recursive: true });
  writeFileSync(join(vault, 'scripts', 'lessons.md'), [
    '---', 'type: playbook', '---', '', '# Lessons', '', 'Why it matters: Slack is not a rule line.', '',
    '1. Never post to Slack as her; write a draft and send a review memo.',
    '2. A date in a memo carries its weekday.',
    `3. Before you list a name as unsure, search the Slack users and the CRM. ${'More words. '.repeat(30)}`,
  ].join('\n'));
  const account = join(dir, 'claude');
  mkdirSync(join(account, 'projects', '-work', 'memory'), { recursive: true });
  writeFileSync(join(account, 'projects', '-work', 'memory', 'MEMORY.md'), [
    '- [Unknown names: search Slack](unknown-names-search-slack.md) — search SF Slack users and old meetings before listing a name as unsure (memo 1507)',
    '- [Asana verify parent](asana-verify-parent.md) — default_parent can fail silently',
  ].join('\n'));
  const local = join(dir, 'local');
  mkdirSync(local);
  return { vault, account, local, memory: join(account, 'projects', '-work', 'memory', 'MEMORY.md') };
}
const memo = async (args, f) => {
  const { stdout } = await run('node', [CLI, ...args], { env: { ...process.env, MEMO_LOCAL: f.local, MEMO_VAULT: f.vault, CLAUDE_CONFIG_DIR: f.account, MEMO_TOKEN: '' } });
  return stdout;
};

test('memo checklist prints the checklist, the safety lines and the matching rules, and logs the time', async () => {
  const f = fixture();
  writeFileSync(join(f.local, 'memory-fixes.json'), '{"checklist": true}');
  const out = await memo(['checklist', 'slack', 'Names'], f);
  assert.ok(out.startsWith(CHECKLIST));
  assert.ok(out.includes(SAFETY));
  assert.match(out, /Rules that match this task \(slack, Names\)/);
  const rules = out.split('\n').filter((l) => /^- (manager memory|lessons\.md line \d+): /.test(l));
  assert.equal(rules.length, 3);
  assert.equal(rules[0], '- manager memory: Unknown names: search Slack — search SF Slack users and old meetings before listing a name as unsure (memo 1507)', 'both keywords: first, with no link target');
  assert.match(rules[1], /^- lessons\.md line 9: 1\. Never post to Slack as her/);
  assert.match(rules[2], /^- lessons\.md line 11: 3\. Before you list a name as unsure.*\.\.\.$/);
  assert.ok(rules[2].length <= 185, 'a long lesson is cut');
  assert.doesNotMatch(out, /Why it matters|Asana verify/);
  const events = readFileSync(join(f.local, 'metrics', 'memory-fixes.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(events.length, 1);
  assert.equal(events[0].event, 'checklist');
  assert.deepEqual(events[0].extra, { bytes: Buffer.byteLength(out), keywords: 2, matches: 3 });
});

test('memo checklist with no keyword, and with a keyword that nothing holds', async () => {
  const f = fixture();
  writeFileSync(join(f.local, 'memory-fixes.json'), '{"checklist": true}');
  assert.equal(await memo(['checklist'], f), `${CHECKLIST}\n\n${SAFETY}\n`);
  assert.match(await memo(['checklist', 'zebra'], f), /No line of scripts\/lessons\.md or of the memory of your manager matches: zebra\./);
});

test('memo checklist is off without the switch, and needs no token', async () => {
  const f = fixture();
  assert.match(await memo(['checklist', 'slack'], f), /^memo checklist is off \(.*memory-fixes\.json\)\. Write the brief as before\.\n$/);
  writeFileSync(join(f.local, 'memory-fixes.json'), '{"checklist": false, "who": true}');
  assert.match(await memo(['checklist', 'slack'], f), /^memo checklist is off/);
  assert.throws(() => readFileSync(join(f.local, 'metrics', 'memory-fixes.jsonl')), 'no timing line');
});

test('the matching lines: at most 12, short keywords left out, a vault with no lessons gives none', () => {
  const f = fixture();
  writeFileSync(f.memory, Array.from({ length: 30 }, (_, i) => `- [Rule ${i}](r${i}.md) — about Slack`).join('\n'));
  assert.equal(matchingLines({ vault: f.vault, keywords: ['slack'], memoryFiles: [f.memory] }).length, 12);
  assert.deepEqual(matchingLines({ vault: f.vault, keywords: ['a', 'to'], memoryFiles: [f.memory] }), []);
  assert.deepEqual(matchingLines({ vault: join(f.vault, 'none'), keywords: ['slack'] }), []);
  assert.ok(helperBlock({ vault: f.vault, keywords: ['slack'], memoryFiles: [f.memory] }).split(/\s+/).length <= 400);
});

test('the memory index: the project of the current folder, else each project of the account', () => {
  const f = fixture();
  mkdirSync(join(f.account, 'projects', '-other', 'memory'), { recursive: true });
  writeFileSync(join(f.account, 'projects', '-other', 'memory', 'MEMORY.md'), '- x');
  mkdirSync(join(f.account, 'projects', '-empty'));
  assert.deepEqual(memoryIndexFiles({ CLAUDE_CONFIG_DIR: f.account }, '/work'), [f.memory]);
  assert.deepEqual(memoryIndexFiles({ CLAUDE_CONFIG_DIR: f.account }, '/elsewhere'), [join(f.account, 'projects', '-other', 'memory', 'MEMORY.md'), f.memory]);
  assert.deepEqual(memoryIndexFiles({ CLAUDE_CONFIG_DIR: join(f.account, 'none') }, '/work'), []);
});
