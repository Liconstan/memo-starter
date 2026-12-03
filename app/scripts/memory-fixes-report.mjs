// The weekly report on the memory fixes (memo 1724): node scripts/memory-fixes-report.mjs [days]
// Reads local/metrics/memory-fixes.jsonl and prints, for each event, the count and the median and p90 time, and the
// bytes that the checklist adds to a start text. Default: the last 7 days. See src/memory-fixes.js.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixesPaths, report } from '../src/memory-fixes.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const days = process.argv[2] === undefined ? 7 : Number(process.argv[2]);
if (!(days > 0)) {
  console.error('Usage: node scripts/memory-fixes-report.mjs [days]');
  process.exit(1);
}
console.log(report(fixesPaths(root), days));
