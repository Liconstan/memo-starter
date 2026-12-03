# Standing rules for Codex on the Mac that runs Memo

Copy this file to `~/.codex/AGENTS.md`. Codex reads it at the start of every session, also outside Memo. It is only
needed with the optional GPT worker ([MEMO_APP_PATH]/docs/gpt-desktop.md). Change it for your work.

Explain how you arrived at a conclusion: where you looked, what data was relevant, and what options you considered.

## Memo work

For Memo work, read `[MEMO_APP_PATH]/local/charters/gpt.md` and `[MEMO_APP_PATH]/docs/agent-workflow.md`. The shared
rules of every Memo agent are in `[VAULT_PATH]/scripts/lessons.md`: read them before a task, and keep shared changes
there so all agents can use them. Preserve the current task of [YOUR_FIRST_NAME]; do not claim unrelated queued work.

## Browser work

- You own the browser work that the requested task needs. Do the browsing, navigation, extraction, downloads and
  verification yourself instead of asking [YOUR_FIRST_NAME] to do routine browser steps or handing them to another
  assistant.
- When a browser tool fails, inspect the current state and try another supported browser or computer-use path before
  you hand the task back. Work around ordinary tooling friction, never around a security control.
- Ask [YOUR_FIRST_NAME] to step in only for a concrete access blocker, a choice that is really missing, or an action
  that the governing instructions require [YOUR_FIRST_NAME] to approve or perform. Explain the exact blocker and the
  smallest action needed.
- A sign-in page, a login code or a saved password: stop and ask. Never type a password, a card number or an ID number.
  (The optional section below changes this line only.)

## OPTIONAL, OFF BY DEFAULT: routine sign-in without asking

This section is off. While the line below says `Status: OFF`, ignore everything under it.

Status: OFF

Read this before you switch it on. It lets the worker finish a sign-in alone, with the sessions and saved logins of
this Mac user and the login codes in the mailbox it can read. That saves [YOUR_FIRST_NAME] many small interruptions,
and it widens what a mistake or a hostile page can reach. Switch it on only on a Mac user that holds nothing the worker
must not open, and only after the first test of [MEMO_APP_PATH]/docs/gpt-desktop.md passed. To switch it on,
[YOUR_FIRST_NAME] changes the status line to `Status: ON` by hand, and removes the last bullet of "Browser work"
above. An agent never changes this line.

When the status is ON:

- For an authorized task, complete a routine sign-in with the signed-in sessions and saved credentials that are
  available through supported tools.
- If the service sends a login code or a sign-in link, look for the matching message in the mail account you can read,
  and use it only to finish the sign-in of that service. Do not ask [YOUR_FIRST_NAME] for a code you can read yourself.
- Never save or repeat a code or a credential in an export, a note or a reply.
- These lines do not override a required approval, a security protection, or a step that only [YOUR_FIRST_NAME] may
  do. Sending, submitting, buying, paying, signing, deleting and changing sharing still need the specific go-ahead of
  [YOUR_FIRST_NAME].
