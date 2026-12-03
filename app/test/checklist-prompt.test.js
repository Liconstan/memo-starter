import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.js';
import { createAgents } from '../src/agents.js';
import { CHECKLIST, fixesPaths } from '../src/memory-fixes.js';
import { recentRuleChanges, startBlock } from '../src/retrieval-checklist.js';

const CONFIG = [{ name: 'main', kind: 'long', dir: '~/p', model: 'm' }];
const tmux = { has: () => false, start() {}, kill() {}, send() {} };
const log = (lines) => () => ({ status: 0, stdout: lines.join('\n') });

// A root with one charter, and a local folder for the switch file and the timing log.
function make(switchText, ruleChanges = log(['2026-11-16 Lesson 16: Fable is for code only (memo 1579)'])) {
  const root = mkdtempSync(join(tmpdir(), 'memo-checklist-'));
  mkdirSync(join(root, 'charters'));
  writeFileSync(join(root, 'charters', 'main.md'), '# Charter: main\n');
  const memoryFixes = fixesPaths(root, { MEMO_LOCAL: mkdtempSync(join(tmpdir(), 'memo-local-')), MEMO_VAULT: join(root, 'vault') });
  if (switchText !== undefined) writeFileSync(memoryFixes.switchPath, switchText);
  const agents = createAgents({ db: openDb(), config: CONFIG, root, owner: 'cam', tmux, memoryFixes, ruleChanges });
  return { agents, memoryFixes };
}

test('with the switch on, the start text has the checklist and the rule changes after the charter, before the recap', () => {
  const { agents, memoryFixes } = make('{"checklist": true}');
  agents.recap('main', 'The sync is complete.');
  const p = agents.prompt('main');
  assert.ok(p.startsWith('# Charter: main\n'));
  assert.ok(p.includes(CHECKLIST));
  assert.match(p, /## Rule changes in the last 7 days \(newest wins\)/);
  assert.match(p, /- 2026-11-16 Lesson 16: Fable is for code only \(memo 1579\)/);
  assert.ok(p.indexOf('## Before you draft') < p.indexOf('## Rule changes'));
  assert.ok(p.indexOf('## Rule changes') < p.indexOf('## Recap from your last session'));
  const events = readFileSync(memoryFixes.metricsPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(events.length, 1);
  assert.equal(events[0].event, 'prompt_inject');
  assert.equal(events[0].extra.agent, 'main');
  assert.equal(events[0].extra.bytes, Buffer.byteLength(startBlock('', 7, log(['2026-11-16 Lesson 16: Fable is for code only (memo 1579)']))));
  assert.equal(typeof events[0].ms, 'number');
});

test('with the switch off, absent or broken, the start text is the charter as before', () => {
  for (const text of [undefined, '{"checklist": false, "who": true}', 'not json']) {
    const { agents, memoryFixes } = make(text);
    assert.equal(agents.prompt('main'), '# Charter: main\n');
    assert.throws(() => readFileSync(memoryFixes.metricsPath), 'no timing line');
  }
  const root = mkdtempSync(join(tmpdir(), 'memo-checklist-'));
  mkdirSync(join(root, 'charters'));
  writeFileSync(join(root, 'charters', 'main.md'), '# Charter: main\n');
  assert.equal(createAgents({ db: openDb(), config: CONFIG, root, owner: 'cam', tmux }).prompt('main'), '# Charter: main\n', 'no memoryFixes: off');
});

test('a git error leaves the checklist with no rule changes', () => {
  const { agents } = make('{"checklist": true}', () => ({ status: 128, stdout: '', stderr: 'fatal: not a git repository' }));
  assert.equal(agents.prompt('main'), `# Charter: main\n\n\n${CHECKLIST}\n`);
  assert.equal(recentRuleChanges('/x', 7, () => { throw new Error('no git'); }), '');
  assert.equal(recentRuleChanges('/x', 7, () => ({ status: 0, stdout: '\n' })), '');
  assert.equal(recentRuleChanges(join(tmpdir(), 'memo-no-vault-here')), '', 'the real git on a folder that is not there');
});

test('the rule changes are at most 10 short lines, with a count of the rest', () => {
  const lines = Array.from({ length: 20 }, (_, i) => `2026-11-${String(16 - (i % 7)).padStart(2, '0')} Change ${i} ${'x'.repeat(200)}`);
  const out = recentRuleChanges('/x', 7, log(lines)).split('\n');
  assert.equal(out.length, 11);
  assert.ok(out.slice(0, 10).every((l) => l.length <= 112 && l.endsWith('...')));
  assert.match(out[10], /^- \(10 more: git log --since=7\.days/);
  assert.ok(startBlock('/x', 7, log(lines)).split(/\s+/).length <= 300, 'the start text grows by at most 300 words');
});

test('the rule changes come from the git log of the rule files of the vault', (t) => {
  const vault = mkdtempSync(join(tmpdir(), 'memo-vault-'));
  const git = (...args) => spawnSync('git', ['-C', vault, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
  if (git('init', '-q').status !== 0) return t.skip('no git');
  mkdirSync(join(vault, 'scripts'));
  writeFileSync(join(vault, 'scripts', 'lessons.md'), '1. A rule.\n');
  writeFileSync(join(vault, 'other.md'), 'x\n');
  git('add', 'other.md');
  git('commit', '-q', '-m', 'A note that is not a rule');
  git('add', 'scripts/lessons.md');
  if (git('commit', '-q', '-m', 'Lesson 1 added (memo 9)').status !== 0) return t.skip('git cannot commit here');
  const out = recentRuleChanges(vault);
  assert.match(out, /^- \d{4}-\d{2}-\d{2} Lesson 1 added \(memo 9\)$/);
});
