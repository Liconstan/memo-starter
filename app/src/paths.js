import { existsSync } from 'node:fs';
import { join } from 'node:path';

// The files of one installation (the agent list and the charters) are in local/, which git ignores.
// A file that is not there comes from the examples in the repository. MEMO_LOCAL gives a different directory.
export function localFile(root, ...parts) {
  const own = join(process.env.MEMO_LOCAL || join(root, 'local'), ...parts);
  return existsSync(own) ? own : join(root, ...parts);
}

// The open Asana tasks of the owner, for the widget "Asana: due next" of the Inbox (memo 1623): data/asana-mine.json.
// The agents write the file; the server only reads it (GET /api/asana/mine in src/app.js).
export const ASANA_FILE = 'asana-mine.json';
export const asanaFile = (dataDir) => join(dataDir, ASANA_FILE);
// What the owner is to do today, with the minutes that the time tracker tracked on each thing, for the card "Today's focus" of
// the Inbox (SYS-183): data/focus-today.json. The agents write the file; the server only reads it (GET /api/focus/today).
export const FOCUS_FILE = 'focus-today.json';
export const focusFile = (dataDir) => join(dataDir, FOCUS_FILE);
