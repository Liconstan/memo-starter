// `memo checklist [keywords...]` (memo 1724, fix 1 for helpers): the block that an agent pastes into the brief of a
// helper. A helper has no charter, no lessons.md and no Claude Code memory of its manager, so the block carries the
// retrieval checklist, the safety lines, and the lines of scripts/lessons.md and of the memory index of the calling
// agent that match the keywords of the task. On only with "checklist": true in local/memory-fixes.json.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CHECKLIST, SAFETY } from './memory-fixes.js';

const MAX_LINES = 12;
const MAX_LINE = 160;

// The memory index files of the Claude account of the caller: $CLAUDE_CONFIG_DIR/projects/*/memory/MEMORY.md, or
// ~/.claude/projects/... for the main account. The project of the current folder alone when it has one (Claude Code
// names a project by its path with "-" for each other character), else each project of the account.
export function memoryIndexFiles(env = process.env, cwd = process.cwd()) {
  const home = (p) => (p.startsWith('~/') ? join(homedir(), p.slice(2)) : p);
  const projects = join(home(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')), 'projects');
  let names = [];
  try { names = readdirSync(projects).sort(); } catch { return []; }
  const file = (name) => join(projects, name, 'memory', 'MEMORY.md');
  const own = cwd.replace(/[^A-Za-z0-9]/g, '-');
  if (names.includes(own) && existsSync(file(own))) return [file(own)];
  return names.map(file).filter((f) => existsSync(f));
}

const one = (line) => line.replace(/\s+/g, ' ').trim();
const short = (line) => (line.length > MAX_LINE ? `${line.slice(0, MAX_LINE - 3)}...` : line);

// The lines that hold a keyword, in any case: those with more of the keywords first, then the memory index before the
// lessons, then the order of the file. Keywords of one or two letters are left out. At most MAX_LINES lines.
export function matchingLines({ vault, keywords, memoryFiles = [] }) {
  const words = [...new Set(keywords.map((k) => k.toLowerCase().trim()).filter((k) => k.length >= 3))];
  if (!words.length) return [];
  const hits = [];
  const scan = (path, source, keep) => {
    let text;
    try { text = readFileSync(path, 'utf8'); } catch { return; }
    text.split('\n').forEach((raw, i) => {
      if (!keep(raw)) return;
      const low = raw.toLowerCase();
      const score = words.filter((w) => low.includes(w)).length;
      // "- [Title](file.md) — what it says": the bullet and the link target go out, the words stay.
      const words_ = one(raw.replace(/^\s*[-*]\s+/, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1'));
      if (score) hits.push({ score, order: hits.length, text: `- ${source(i + 1)}: ${short(words_)}` });
    });
  };
  // A line of a memory index: a bullet.
  for (const f of memoryFiles) scan(f, () => 'manager memory', (l) => /^\s*[-*]\s+\S/.test(l));
  // A lesson: a numbered entry of scripts/lessons.md.
  scan(join(vault, 'scripts', 'lessons.md'), (n) => `lessons.md line ${n}`, (l) => /^\s*\d+\.\s+\S/.test(l));
  return hits.sort((a, b) => b.score - a.score || a.order - b.order).slice(0, MAX_LINES).map((h) => h.text);
}

export function helperBlock({ vault, keywords = [], memoryFiles = [] }) {
  const lines = [CHECKLIST, '', SAFETY];
  const words = keywords.map((k) => k.trim()).filter(Boolean);
  if (words.length) {
    const hits = matchingLines({ vault, keywords: words, memoryFiles });
    lines.push('');
    if (hits.length) lines.push(`Rules that match this task (${words.join(', ')}), from scripts/lessons.md of the vault and the memory of your manager:`, ...hits);
    else lines.push(`No line of scripts/lessons.md or of the memory of your manager matches: ${words.join(', ')}.`);
  }
  return `${lines.join('\n')}\n`;
}
