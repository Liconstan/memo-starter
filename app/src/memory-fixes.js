// The memory fixes of memo 1724 (SYS-179): the retrieval checklist in the start text of an agent, `memo checklist`
// for the briefs of helpers, and `memo who` with the people index of the vault. This file holds what the three share:
// the switch file, the timing log, the report on that log, and the text of the checklist.
//
// The switch: local/memory-fixes.json, { "checklist": true, "who": true, "index": true, "since": "2026-11-17" }.
// A feature is on only when its key is true. No file, a file that is not JSON, or false: the old behaviour.
// The timing log: local/metrics/memory-fixes.jsonl, one JSON line per event:
// { ts, event: "prompt_inject" | "checklist" | "who" | "index_build", ms, extra }.
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

// The vault is where the rest of Memo reads it (src/server.js): MEMO_VAULT, or ~/memo-vault.
export function fixesPaths(root, env = process.env) {
  const local = env.MEMO_LOCAL || join(root, 'local');
  return {
    switchPath: join(local, 'memory-fixes.json'),
    metricsPath: join(local, 'metrics', 'memory-fixes.jsonl'),
    vault: env.MEMO_VAULT || join(homedir(), 'memo-vault'),
  };
}

export function readSwitch(paths) {
  try {
    const data = JSON.parse(readFileSync(paths.switchPath, 'utf8'));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch { return {}; }
}
// key: "checklist" (the start text and `memo checklist`), "who" (`memo who`), "index" (scripts/people-index.py of the vault).
export const fixOn = (paths, key) => Boolean(paths) && readSwitch(paths)[key] === true;

// A stopwatch: const done = timer(); ...; done() gives the milliseconds.
export const timer = () => { const t = performance.now(); return () => performance.now() - t; };

// A line in the timing log. A log that cannot be written never stops the feature.
export function logFix(paths, event, ms, extra = {}, now = new Date()) {
  try {
    mkdirSync(dirname(paths.metricsPath), { recursive: true });
    appendFileSync(paths.metricsPath, `${JSON.stringify({ ts: now.toISOString(), event, ms: Math.round(ms * 10) / 10, extra })}\n`);
  } catch { /* no log: the feature still works */ }
}

// The checklist of the start text and of the helper briefs. Keep it short: each agent reads it in each session.
export const CHECKLIST = `## Before you draft, decide or ask (retrieval checklist)
1. Every person named or copied: \`memo who <name>\` (people files, aliases, nicknames, _settled.md). No file: say "no file" and check the CRM, if there is one.
2. The topic: \`memo search <2-3 key words>\` and \`summaries/topic-map.md\`.
3. Dates, membership, "already done": check the live tool (calendar, chat, sent mail, the task manager) before you state or ask.
4. Say "not found" or "I cannot see X" when a source is missing; never infer absence.
5. Rules: the charter and scripts/lessons.md win over your Claude Code memory when they disagree.
Skip steps 1 to 3 for a self-contained question (public facts, no people and no earlier work of ours).`;

// The safety lines of a helper brief (memory "Helper briefs avoid prompts", memo 333).
export const SAFETY = 'Safety: never delete or replace a vault folder (no rm -rf, no move over a folder); edit files in place. '
  + 'Put each script in a file and run it as one plain command: no heredocs, no long command chains.';

const sorted = (list) => [...list].sort((a, b) => a - b);
export function median(list) {
  if (!list.length) return null;
  const s = sorted(list);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
export function p90(list) {
  if (!list.length) return null;
  const s = sorted(list);
  return s[Math.ceil(0.9 * s.length) - 1];
}

// The events of the last `days` days, by event: the count, the median, 90th percentile and largest time, and the
// median of each number in "extra" (bytes, candidates, files). Lines that are not JSON are left out.
export function summarise(paths, days = 7, now = new Date()) {
  let raw = '';
  try { raw = readFileSync(paths.metricsPath, 'utf8'); } catch { /* no log yet */ }
  const from = now.getTime() - days * 86400000;
  const events = {};
  for (const line of raw.split('\n')) {
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (!e || typeof e.event !== 'string' || typeof e.ms !== 'number' || !(Date.parse(e.ts) >= from)) continue;
    const g = events[e.event] ||= { ms: [], extra: {}, verdicts: {} };
    g.ms.push(e.ms);
    for (const [k, v] of Object.entries(e.extra || {})) {
      if (typeof v === 'number') (g.extra[k] ||= []).push(v);
      else if (k === 'verdict' && typeof v === 'string') g.verdicts[v] = (g.verdicts[v] || 0) + 1;
    }
  }
  const out = {};
  for (const [event, g] of Object.entries(events)) {
    out[event] = {
      count: g.ms.length, median_ms: median(g.ms), p90_ms: p90(g.ms), max_ms: Math.max(...g.ms),
      extra: Object.fromEntries(Object.entries(g.extra).map(([k, v]) => [k, { median: median(v), max: Math.max(...v) }])),
      ...(Object.keys(g.verdicts).length ? { verdicts: g.verdicts } : {}),
    };
  }
  return out;
}

const EVENT_WORDS = {
  prompt_inject: 'checklist added to a start text',
  checklist: 'memo checklist (helper brief block)',
  who: 'memo who',
  index_build: 'people index rebuilt (scripts/people-index.py)',
};

// The report as text, for the weekly memo.
export function report(paths, days = 7, now = new Date()) {
  const sw = readSwitch(paths);
  const lines = [
    `Memory fixes, last ${days} days (to ${now.toISOString().slice(0, 10)}).`,
    `Switch (${paths.switchPath}): checklist ${sw.checklist === true ? 'on' : 'off'}, who ${sw.who === true ? 'on' : 'off'}, index ${sw.index === true ? 'on' : 'off'}${sw.since ? `, since ${sw.since}` : ''}.`,
  ];
  const sum = summarise(paths, days, now);
  const ms = (n) => (n >= 100 ? String(Math.round(n)) : n.toFixed(1));
  for (const event of ['prompt_inject', 'checklist', 'who', 'index_build', ...Object.keys(sum).filter((k) => !EVENT_WORDS[k])]) {
    const s = sum[event];
    if (!s) { lines.push(`- ${event} (${EVENT_WORDS[event]}): no events.`); continue; }
    const extra = Object.entries(s.extra).map(([k, v]) => `${k} median ${Math.round(v.median)}, largest ${v.max}`);
    const verdicts = s.verdicts ? Object.entries(s.verdicts).map(([k, n]) => `${k} ${n}`).join(', ') : '';
    lines.push(`- ${event} (${EVENT_WORDS[event] || 'other'}): ${s.count} events, median ${ms(s.median_ms)} ms, p90 ${ms(s.p90_ms)} ms, largest ${ms(s.max_ms)} ms`
      + (extra.length ? `; ${extra.join('; ')}` : '') + (verdicts ? `; results: ${verdicts}` : '') + '.');
  }
  const bytes = sum.prompt_inject?.extra.bytes;
  if (bytes) lines.push(`Start text added per session: median ${Math.round(bytes.median)} bytes (about ${Math.round(bytes.median / 6)} words), largest ${bytes.max} bytes.`);
  return lines.join('\n');
}
