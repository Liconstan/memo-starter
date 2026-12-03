// The block that the start text of an agent gets after its charter (memo 1724, fix 1): the retrieval checklist, and
// the rule changes of the last 7 days in the vault, so the newest correction is in front of the agent before its own
// Claude Code memory. On only with "checklist": true in local/memory-fixes.json (src/memory-fixes.js).
import { spawnSync } from 'node:child_process';
import { CHECKLIST } from './memory-fixes.js';

// The files of the vault that hold the rules: a commit that touches one is a rule change.
export const RULE_PATHS = ['scripts/lessons.md', 'scripts/nightly-sync.md', 'skills/agent'];
// 10 lines of at most 110 letters: with the checklist, the start text grows by less than 300 words.
const MAX_CHANGES = 10;
const MAX_CHANGE_LINE = 110;

const gitLog = (vault, days) => spawnSync('git', ['-C', vault, 'log', `--since=${days}.days`, '--format=%cs %s', '--', ...RULE_PATHS], { encoding: 'utf8', timeout: 3000 });

// The commits of the last `days` days that changed a rule file, the newest first: "2026-11-16 <subject>", at most
// MAX_CHANGES lines. No git, no vault or an error gives '' and the start text has the checklist only.
export function recentRuleChanges(vault, days = 7, run = gitLog) {
  let lines;
  try {
    const r = run(vault, days);
    if (!r || r.status !== 0 || typeof r.stdout !== 'string') return '';
    lines = r.stdout.split('\n').map((l) => l.trim()).filter(Boolean);
  } catch { return ''; }
  if (!lines.length) return '';
  const short = (l) => (l.length > MAX_CHANGE_LINE ? `${l.slice(0, MAX_CHANGE_LINE - 3)}...` : l);
  const out = lines.slice(0, MAX_CHANGES).map((l) => `- ${short(l)}`);
  if (lines.length > MAX_CHANGES) out.push(`- (${lines.length - MAX_CHANGES} more: git log --since=${days}.days -- ${RULE_PATHS.join(' ')} in the vault)`);
  return out.join('\n');
}

export function startBlock(vault, days = 7, run = gitLog) {
  let text = `\n\n${CHECKLIST}\n`;
  const changes = recentRuleChanges(vault, days, run);
  if (changes) text += `\n## Rule changes in the last ${days} days (newest wins)\n\nVault commits to lessons.md, nightly-sync.md and the skills. Read the file when one touches your task.\n\n${changes}\n`;
  return text;
}
