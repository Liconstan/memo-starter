import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CHECKLIST, fixesPaths, fixOn, logFix, median, p90, report, summarise } from '../src/memory-fixes.js';

const paths = () => fixesPaths('/nowhere', { MEMO_LOCAL: mkdtempSync(join(tmpdir(), 'memo-fixes-')), MEMO_VAULT: '/vault' });

test('the paths come from MEMO_LOCAL and MEMO_VAULT, or from local/ of the root', () => {
  const p = fixesPaths('/r', { MEMO_LOCAL: '/l', MEMO_VAULT: '/v' });
  assert.deepEqual(p, { switchPath: '/l/memory-fixes.json', metricsPath: '/l/metrics/memory-fixes.jsonl', vault: '/v' });
  assert.equal(fixesPaths('/r', {}).switchPath, '/r/local/memory-fixes.json');
  assert.match(fixesPaths('/r', {}).vault, /memo-vault$/);
});

test('a feature is on only when the switch file has true for its key', () => {
  const p = paths();
  assert.equal(fixOn(p, 'who'), false, 'no file: off');
  assert.equal(fixOn(null, 'who'), false, 'no paths: off');
  writeFileSync(p.switchPath, '{"checklist": true, "who": false, "index": "yes"}');
  assert.equal(fixOn(p, 'checklist'), true);
  assert.equal(fixOn(p, 'who'), false);
  assert.equal(fixOn(p, 'index'), false, 'only true is on');
  writeFileSync(p.switchPath, 'not json');
  assert.equal(fixOn(p, 'checklist'), false, 'a broken file: off');
});

test('the timing log gets one JSON line per event, and the report counts them', () => {
  const p = paths();
  const now = new Date('2026-11-24T12:00:00Z');
  for (const ms of [10, 20, 30, 40, 100]) logFix(p, 'who', ms, { candidates: 2, verdict: 'ambiguous' }, new Date('2026-11-20T00:00:00Z'));
  logFix(p, 'who', 5000, { candidates: 0, verdict: 'none' }, new Date('2026-11-01T00:00:00Z')); // older than 7 days
  logFix(p, 'prompt_inject', 31.26, { bytes: 1200 }, new Date('2026-11-23T00:00:00Z'));
  const lines = readFileSync(p.metricsPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 7);
  assert.deepEqual(lines[6], { ts: '2026-11-23T00:00:00.000Z', event: 'prompt_inject', ms: 31.3, extra: { bytes: 1200 } });
  const sum = summarise(p, 7, now);
  assert.equal(sum.who.count, 5);
  assert.equal(sum.who.median_ms, 30);
  assert.equal(sum.who.p90_ms, 100);
  assert.deepEqual(sum.who.verdicts, { ambiguous: 5 });
  assert.equal(sum.prompt_inject.extra.bytes.median, 1200);
  writeFileSync(p.switchPath, '{"checklist": true, "who": true, "index": false, "since": "2026-11-17"}');
  const text = report(p, 7, now);
  assert.match(text, /checklist on, who on, index off, since 2026-11-17/);
  assert.match(text, /- who \(memo who\): 5 events, median 30\.0 ms, p90 100 ms/);
  assert.match(text, /- checklist .*: no events\./);
  assert.match(text, /Start text added per session: median 1200 bytes \(about 200 words\)/);
  assert.equal(summarise(p, 30, now).who.count, 6);
});

test('median and p90', () => {
  assert.equal(median([]), null);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  assert.equal(p90([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), 9);
  assert.equal(p90([7]), 7);
});

test('the checklist is short and points to memo who and memo search', () => {
  assert.match(CHECKLIST, /memo who <name>/);
  assert.match(CHECKLIST, /memo search/);
  assert.match(CHECKLIST, /charter and scripts\/lessons\.md win over your Claude Code memory/);
  assert.ok(CHECKLIST.split(/\s+/).length <= 130, 'at most about 120 words');
});
