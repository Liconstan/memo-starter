# Where everything lives

This page is the map of a full Memo setup: every part, the computer it is on, the folder it is in, and what starts it. Read it when you are new and want the whole picture before the steps of [README.md](README.md), or later when you ask "where is that kept?".

After `npm run setup`, read the copy in `my-setup/WHERE-EVERYTHING-LIVES.md`: it has your own folders and names in the place of the placeholders.

## The short version

- **Two repositories hold the kit.** `memo-starter` is the app and the setup. `second-brain-starter` is the template of the vault (the notes).
- **One Mac runs everything.** The Memo server, the database, the agents, the schedule and the vault are all on "the Mac that runs Memo". Your phone and your laptop only show its pages.
- **Three kinds of files are never in a public repository:** your answers and token (`my-setup/`, `app/.env`), your installation (`app/local/`, `app/data/`), and your vault (its own private repository).

## The repositories

| Repository | Public or private | On which computer | What it holds |
|---|---|---|---|
| `memo-starter` (this kit) | Public template. Your fork or copy can be private. | The Mac that runs Memo, at `~/memo-starter` | The Memo app (`app/`), the setup program, the templates of your installation, this page. |
| `second-brain-starter` | Public template | The same Mac, at `~/second-brain-starter` | The vault template (`vault/`). Setup reads it and never changes it. |
| Your vault | **Private**, always | The same Mac, at `[VAULT_PATH]`; backed up to `[VAULT_GITHUB_REPO]` (README step 12) | Your notes on people, meetings, mail, projects; the playbooks; the skills; the lessons. The agents write it every night. |
| Your own copy of the Memo code (optional) | Private | The same Mac | Only if you change the app and want a backup of your changes. The System page shows whether it is in sync. |

The owner of the system this kit comes from works the same way: she changes her private copies every day, and the public starters are refreshed from them from time to time, with everything personal taken out.

## Which computer has what

| Device | What is on it | What it needs |
|---|---|---|
| **The Mac that runs Memo** (a Mac mini that is always on is best) | The server, `app/data/memo.db`, the agents (Claude Code sessions in tmux), the launchd jobs, the vault, the Claude sign-ins, Chrome for the agents | Everything in README Part A. It must be on and logged in. |
| **Your phone** | A home-screen icon that opens the Inbox | Tailscale, signed in with [TAILSCALE_LOGIN] (README Part B) |
| **Your laptop** | A bookmark to the Inbox. Optionally Screen Sharing or SSH to the Mac that runs Memo (README Part C) | Tailscale |

Rule: **never run two Memo servers.** If you move Memo from a laptop to a Mac mini, switch the old launchd jobs off on the laptop first (move their files out of `~/Library/LaunchAgents/`). Two servers would both type into the agents.

## On the Mac that runs Memo: every folder

| Place | What it is | Who writes it | In git? |
|---|---|---|---|
| `~/memo-starter/app/` (`[MEMO_APP_PATH]`) | The Memo app: `src/` server, `ui/` pages, `scripts/` commands, `test/` | You, by `git pull` | Yes, the kit |
| `~/memo-starter/app/.env` | The token of the pages, the port, your short name, the Tailscale host and login, optional switches | Setup, then you. **The agents are denied this file.** | No |
| `~/memo-starter/app/local/` | Your installation: see the next table | Setup, you on the System page, the agents | No (the charter is copied to the vault each night, as its backup) |
| `~/memo-starter/app/data/` | What the server keeps: see the table after that | The server and the agents | No |
| `~/memo-starter/my-setup/` | Your answers (`answers.json`), your filled-in README, this page, the launchd files to copy, and the settings files to copy for Claude Code (`claude/`) and Codex (`codex/`) | Setup | No |
| `[VAULT_PATH]` | The vault | The agents (nightly sync), you on the System page | Its own private repository |
| `[AGENT_WORK_DIR]` | The folder each agent starts in, for scratch files. `[AGENT_WORK_DIR]/.claude/skills` is a link to `[VAULT_PATH]/skills/agent`, so every skill in the vault is a skill of the agents. | Setup makes the link; the agents write scratch files | No |
| `[OUTBOX_PATH]` | Files an agent made for you to open yourself (a PDF, a spreadsheet) | The agents | No |
| `~/.claude/` | The Claude Code folder of your first account: the sign-in, `settings.json` (one allow rule, for the command `memo`: copy it from `my-setup/claude/`), your personal skills in `skills/`, and the memory files Claude Code keeps per project in `projects/` | Claude Code, and you for `settings.json` | No. Never copy `projects/` or the sign-in anywhere. |
| `[SECOND_CLAUDE_CONFIG_DIR]` | The same for the second account, which runs the agent `second`. It has its own `settings.json`: put the same rule there. | Claude Code, and you for `settings.json` | No |
| `~/.codex/` (optional) | Only with the GPT worker: the Codex sign-in, `AGENTS.md` (the standing rules Codex reads in every session), `rules/default.rules` (commands it may run without asking) and `config.toml` (model, trusted folders, plugins). Copy the first two from `my-setup/codex/`; take single lines from its `config.toml`. | The Codex app, and you for those three files | No. Never copy `auth.json` or `sessions/` anywhere. |
| `~/Library/LaunchAgents/memo.*.plist` | The schedule: one file per job (table below) | You copy them from `my-setup/launchd/` | No |
| `~/memo-backups/` | The nightly copies of the database, 14 kept | The job `memo.db-backup` | No |
| iCloud Drive, folder `Memo backups` | A second copy of the same, when iCloud Drive is on | The same job | No |
| `~/memo-pets/` (optional) | Your own pictures for the pets ([PETS.md](PETS.md)) | You | No |

### Inside `app/local/` (your installation)

| File | What it is |
|---|---|
| `agents.json` | The agents: name, kind, start folder, model, and the Claude configuration folder of each. |
| `agent-settings.json` | What the agents may do without asking: `allow`, `deny`, and the hook that checks a mail or chat draft before it is saved (`scripts/draft_lint_hook.py`). |
| `charters/team.md` | The charter: the rules every agent reads at each start. Edit it on the System page. Old texts are kept in `charters/.history/`. |
| `workstreams.json` | The workstream codes (OPS, FUND, ...). |
| `schedule.json` | The list behind the Scheduled view of the Inbox. The agents keep it current. |
| `memory-fixes.json` | The switches of `memo checklist`, `memo who` and the people index. |
| `place.js` | Your city, for the day and night colors. |
| `scan-patterns.txt`, `scan-allow.txt` | Your own name, email and host for the scan before a push, and your exceptions. |
| `metrics/` | Small timing logs. |

### Inside `app/data/` (what the server keeps)

| File or folder | What it is |
|---|---|
| `memo.db` | Every memo, reply and event. **This is the one file to back up.** |
| `images/`, `files/` | What you attached to memos. |
| `server.log`, `scheduled.log`, `db-backup.log`, `nightly-cleanup.log` | The logs of the server and of the jobs. |
| `focus-today.json` | The card "Today's focus". An agent writes it (skill `focus-card`); the server only reads it. |
| `asana-mine.json` | The card of your next due tasks. The nightly sync and the daily review write it from your task manager; the server only reads it. |

## The schedule (launchd)

launchd is the part of macOS that starts programs by the clock. Each job is one file in `~/Library/LaunchAgents/`. Setup writes them to `my-setup/launchd/`; you copy and load the ones you want (README steps 6 and 13).

| Job (file `<name>.plist`) | When (clock of the Mac) | What it runs | Needed? |
|---|---|---|---|
| `memo.server` | At login, and again if it stops | `app/scripts/start.sh`: the server on port 3280 | Yes |
| `memo.db-backup` | 2:30 every day | `app/scripts/backup-db.sh`: copies the database, checks the copy, keeps 14, logs memory and swap | Recommended |
| `memo.nightly-cleanup` | 2:45 every day | `app/scripts/nightly-cleanup.sh`: quits the foreground apps that are not on a keep list, trims Chrome to one tab | Optional: only for a Mac with little memory that nobody uses at night |
| `memo.nightly-restart` | [NIGHTLY_SYNC_HOUR]:00 every day | Restarts `main` and `second`, each with a recap | Yes |
| `memo.vault-sync` | [NIGHTLY_SYNC_HOUR]:30 every day | Sends `second` the memo "Nightly vault sync" (playbook `scripts/nightly-sync.md` in the vault) | Yes |
| `memo.daily-review` | [DAILY_REVIEW_HOUR]:00, Monday to Friday | Sends `second` the memo "Daily review" (playbook `scripts/daily-review.md`) | Recommended |
| `memo.focus-refresh` | 10:00, 12:00, 14:00, 16:00, 18:00 every day | Sends `main` the memo "Focus card refresh" (skill `focus-card`) | Optional: needs a time tracker with a connector |

To see what is loaded: `launchctl list | grep memo`. The jobs that send a memo do nothing else: the agent does the work, in its own session, and you see it on the Agents page.

## The agents

| Agent | What it is | Where it runs | Its sign-in |
|---|---|---|---|
| `main` | A long Claude Code session. Takes your tasks. | tmux session `memo-main`, started in `[AGENT_WORK_DIR]` | `~/.claude` ([FIRST_CLAUDE_ACCOUNT_EMAIL]) |
| `second` | The same, with its own limits. Runs the nightly sync and the daily review. | tmux session `memo-second` | `[SECOND_CLAUDE_CONFIG_DIR]` |
| `gpt` (optional) | A worker in the Codex desktop app, woken by Memo | The desktop app on the same Mac | Its own account ([app/docs/gpt-desktop.md](app/docs/gpt-desktop.md)). Its rules: `~/.codex/AGENTS.md`, the charter `app/local/charters/gpt.md`, and [app/docs/agent-workflow.md](app/docs/agent-workflow.md) |
| Helpers | Short subagents that a long agent starts for one task | Inside the session of that agent | The account of that agent |

An agent has no rule file of its own in `[AGENT_WORK_DIR]` or `~/.claude`. Its rules come from Memo at each start, in this order: the charter (`app/local/charters/team.md`), the retrieval checklist with the rule changes of the last 7 days, and its last recap. The charter sends it to the shared lessons (`[VAULT_PATH]/scripts/lessons.md`) and to the skills. To see exactly what an agent gets: `memo prompt --as main`. How a task is handed from one agent to another, what context to load and how a result is checked: [app/docs/agent-workflow.md](app/docs/agent-workflow.md).

## Skills: three places, one source

| Kind | Where the text is | How the agents get it |
|---|---|---|
| **Agent skills** (written by the agents, corrected by you) | `[VAULT_PATH]/skills/agent/<name>/SKILL.md` | The link `[AGENT_WORK_DIR]/.claude/skills` |
| **Hand-made skills** (the ones you made in your Claude account) | `[VAULT_PATH]/skills/<name>/`, with copies in `~/.claude/skills/<name>` and `[SECOND_CLAUDE_CONFIG_DIR]/skills/<name>` | `app/scripts/skills-sync.js` runs in the nightly sync, takes the newest copy and writes it to the other places |
| **The copy claude.ai downloads** | `~/.claude/skills/synced/` | Read only. The sync reads it and never writes it. |

The System page lists both kinds, with a pencil to edit, rate and see old versions.

## The command `memo`

`app/scripts/memo` is the command the agents use, and you can use it in Terminal too. The script that starts an agent puts it on the path of that agent. The ones to know:

| Command | What it does |
|---|---|
| `memo send --from <name> --to <name> ... <text>` | Sends a memo. An answer to one of your memos carries `--re <id>`. |
| `memo list --to <name>`, `memo search <words>` | Reads the queue; finds old memos. |
| `memo close <id>` | Closes a memo. A memo from you closes only after its answer went to you as its own memo; `--routine` is for a scheduled memo that needs no answer. |
| `memo who <name>` | The people files a name can mean, so an agent does not mix up two people with the same first name. |
| `memo checklist [<keyword> ...]` | The block an agent pastes into the brief of a helper: where to look before asking, the safety lines, and the lessons that match. |
| `memo prompt --as <agent>` | The start text of an agent. |
| `memo helper`, `memo status`, `memo recap` | What the Agents page shows about each agent. |

The full list: `memo help`, and "The command `memo`" in [app/README.md](app/README.md).

## The pages

| Page | Address on the Mac | What it is for |
|---|---|---|
| Inbox | `http://127.0.0.1:3280/inbox` | Your memos, the field for a new task, the Today card, the focus and task cards |
| Agents | `http://127.0.0.1:3280/agents` | What each agent does now, Start and Stop, the pets |
| System | `http://127.0.0.1:3280/system` | The sync with GitHub, the charter, the lessons, the skills |

From the phone and the laptop the same pages are at `https://[TAILSCALE_HOST]:8443/...`, through Tailscale only.

## Connectors: your own tools

The agents reach your tools through connectors that you switch on in your Claude account (README step 9). The kit holds no key for any of them. What the playbooks and skills expect:

| Kind of tool | Used for | Needed? |
|---|---|---|
| Mail | Reading, and drafts only. Sending is denied. | Yes |
| Calendar | The Today card, meeting follow-ups, travel | Yes |
| Team chat ([CHAT_TOOL]) | Reading, and drafts only | Yes, if your team uses one |
| Task manager ([TASK_MANAGER]) | The source of truth for tasks; the task card | Yes |
| Meeting notes ([MEETING_NOTES_TOOL]) | Transcripts and notes of your meetings | Yes |
| Documents and a file drive | Reading documents, making drafts | Recommended |
| A browser the agents can use (Chrome with the Claude extension) | Pages that have no connector | Optional |
| Time tracker, booking tool, CRM, forms, bookkeeping | Only for the skill that names it (focus card, booking availability, guest lists, gifts and pledges) | Optional |

Each connector is switched on once per Claude account, so with two accounts you do step 9 twice. A connector that is missing does not break the rest: the skill that needs it stops and tells you.

## Standing facts for the Mac that runs Memo

- **Never two servers** (above).
- **After you rename the Mac in Tailscale**, change the Tailscale host in `app/.env` (you do it; the agents are denied that file), and run `tailscale cert <the new name>` once. Until then the pages fail from the phone.
- **To test Tailscale from that Mac**, use `tailscale ping <the name of your phone>`. Opening its own address from itself proves nothing.
- **Watch the memory.** Two agents, their helpers and a browser fill a Mac with 8 GB. The backup job logs the free memory and the swap each night and sends `main` a memo when the swap is over 8 GB. If that memo keeps coming, load `memo.nightly-cleanup`, or use a Mac with 16 GB or more.
- **Code changes to Memo:** run `npm test` in `~/memo-starter` before each commit, and restart the server after (`launchctl kickstart -k gui/$(id -u)/memo.server`).

## From zero: the order

1. Get a Mac that can stay on. Make one user on it for Memo.
2. README steps 1 to 4: the tools, Claude Code, and the two repositories side by side.
3. README step 5: `npm run setup`. It asks your answers once and writes `app/.env`, `app/local/`, your vault and `my-setup/`.
4. README steps 6 and 7: start the server, open the Inbox on the Mac.
5. README step 8: Tailscale, so the phone and the laptop reach it.
6. README step 9: switch on your connectors. Step 10: the second account. Then copy `my-setup/claude/settings.json` to `~/.claude/` and to [SECOND_CLAUDE_CONFIG_DIR] (or add its one line to the file that is there): `my-setup/claude/README.md`.
7. README step 11: start the agents and send a first memo.
8. README step 12: the private backup of the vault.
9. README step 13: load the schedule. Start with the server, the backup, the restart and the sync. Add the daily review after the first good sync, and the optional jobs when you want them.
10. README Parts B to D: the phone, the remote settings, the laptop.
11. Optional, later: the GPT worker. Follow [app/docs/gpt-desktop.md](app/docs/gpt-desktop.md), then copy the Codex files from `my-setup/codex/` as `my-setup/codex/README.md` says.
12. Live with it for a week. Correct the agents in plain words: they write your corrections into `[VAULT_PATH]/scripts/lessons.md` and into the skills, and that is how the system becomes yours.

## What you will not find in the kit, and why

- Nobody's memory files, drafts, people notes, logs or data. Yours fill in as the agents work.
- The health strip, the chat bridge and the skills of one organisation (README, "What is not in the kit"). The hourly cloud agent and the system map page are optional playbooks of the vault template (`scripts/cloud-agent.md`, `scripts/system-map/`).
- Any token, address or ID. Every place where one goes has a placeholder, and [VARIABLES.md](VARIABLES.md) lists them all.
