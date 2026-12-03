# Claude Code settings of your user

`settings.json` here is the one rule that the system this kit comes from keeps in the Claude Code settings of the Mac
user: the command `memo` runs without a question, also in a Claude Code session that you start yourself, outside Memo.

`npm run setup` writes it to `my-setup/claude/settings.json`. Setup never writes into `~/.claude`. Put it in by hand:

- No `~/.claude/settings.json` yet: copy the file there.
- You have one: add the line `"Bash(memo *)"` to its `permissions.allow` list and keep the rest.

## The second account

Claude Code keeps one settings folder per sign-in. The agent `second` runs with `CLAUDE_CONFIG_DIR` set to
[SECOND_CLAUDE_CONFIG_DIR] (README step 10), so it reads `[SECOND_CLAUDE_CONFIG_DIR]/settings.json`, not the file
above. Do the same there: copy the file, or add the line. With one account only (you answered `~/.claude` for that
folder), there is one file and nothing more to do.

To check which file a session reads: `CLAUDE_CONFIG_DIR=[SECOND_CLAUDE_CONFIG_DIR] claude auth status` names the
second account, and plain `claude auth status` names the first.

## What does not go here

The rules of the Memo agents are not in these files. The agents get their `allow`, `deny` and hook from
`app/local/agent-settings.json` at each start ([WHERE-EVERYTHING-LIVES.md](../../WHERE-EVERYTHING-LIVES.md)). Keep
the user settings small, so a session you start by hand behaves like the agents do.

Plugins are also per account. The system this kit comes from had one plugin of its own organisation (a review bot for
pull requests); the kit needs none. If you install one, install it once for each settings folder.

Never copy `~/.claude.json`, `[SECOND_CLAUDE_CONFIG_DIR]/.claude.json` or the `projects/` folders anywhere: they hold
your sign-in, your transcripts and the memory files.
