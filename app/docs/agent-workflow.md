# Shared execution workflow

For the long agents of Memo (the managers, `main` and `second`) and for the optional GPT worker (`gpt`,
[gpt-desktop.md](gpt-desktop.md)). It says who owns a task, how work is handed to a worker, what context to load, and
how to check a result. It grants no permission and replaces no rule of the charter, of the project or of the runtime.
This is an example from a system in daily use: change it as the owner corrects you.

## Decide once, execute with the right tools

Keep one accountable manager per task. `main` and `second` are two accounts to run work on, not two managers that
must each investigate every request. The manager owns the scope, the acceptance checks, the delegation and the
combined result. Do a simple lookup or edit yourself. Delegate only for a distinct capability, for work that can be
tested on its own, or for useful concurrency with no conflicting writes.

Route by the tools and permissions the work needs, then by proven quality, the deadline, the room left on each
account, and the total effort with retries. A workstream code is not a rule for picking a model. Subscription
allowances and API credits are separate resources: never switch to a paid API or upgrade a subscription without
the owner's say-so.

| Work | Operating choice |
| --- | --- |
| Unclear planning and decisions with consequences | A capable manager; do not downgrade it just to save tokens |
| Code | The helper model the charter names for code |
| Image generation and editing | `gpt`, with the real image tool; picking a text model does not switch that tool on |
| Graphical browser and desktop work | `gpt`, with desktop tools that you checked are there |
| Structured reads and writes in an app | A connector or an API under the existing authorization, before any graphical automation |
| Known extraction, classification, exports, removing duplicates | A script first; a focused model only for the judgment that is left |
| Review of work with stakes | A capable reviewer that did not do the work, with the original request and the evidence (the skill `check-work` of the vault) |

The `gpt` queue uses the model that is selected in the desktop chat. Sending it a memo does not change that model.
Report a mismatch of capability or model instead of claiming a tool was used. `memo send --to auto --capability
computer-use` or `--capability image-generation` picks the worker when it is verified and its allowance has room. The
model in the settings is the expected one; the desktop app can change it and Memo cannot enforce it. Check the model
that really ran.

## Browser ownership

When the GPT worker is set up, it owns the browser work a task needs: navigation, extraction, downloads, forms and
verification. The managers send those steps to `gpt` instead of to the owner. Without the worker, a manager uses the
browser tool it has, or asks. Whether the worker may finish a routine sign-in alone is the owner's choice: it is the
optional section of the Codex rules file (`templates/codex/AGENTS.md` of the kit), off by default. Required runtime
approvals always apply. Keep browser control on the one Mac that runs Memo, one task at a time.

## Batch browser work for the worker

The worker's allowance and the owner's attention are scarce, so a manager batches browser chores. Before you send
`gpt` a browser task, check `memo list` and the open memos of `gpt` for other browser work that waits, and send one
packet that lists every chore in order, each with its acceptance check. When the Mac is locked, queue the chores and
ask the owner for one unlock that covers them all. Prefer a connector, or a page read in the owner's signed-in
browser, when either can do the job.

## Give the worker a small, sufficient task packet

Put these fields in the delegated memo; leave out an optional field that is empty:

```
Parent memo / accountable manager:
Objective and deliverable:
Acceptance checks:
Required capabilities; preferred model (the real selection must be verified):
Relevant source paths/IDs and excerpts; freshness requirements:
Allowed writes and existing authorization:
Budget or stopping condition; dependencies:
Existing progress/artifacts; known blockers:
```

For a GPT assignment use `memo send --from <manager> --to gpt --re <parent-id>` with that packet as the text. Keep the
parent open until the result passes its acceptance checks. `gpt` replies on the delegated memo, so the manager that
sent it gets the result. Check for an existing child memo before you send a second one. Do not say the queued worker
has started without evidence that it ran. Use one level of delegation at first; a further handoff needs a concrete
benefit.

## Load context when it changes a decision

1. Read the required core and project instructions and the task packet. Reuse unchanged instructions that are
   already in the current context; obey every rule that says "read this first".
2. Search names, IDs and paths before you open files. Read the chosen skill, the overview of the project and the
   people files only when they matter to the task.
3. For writing in the owner's voice, load `me/writing-voice.md` of the vault and the accepted examples that fit. For
   a code change, read the affected code and its checks.
4. Use excerpts of the vault with their source paths; go to the originals when evidence is missing, contradictory, or
   has consequences. Do not load the whole vault, the last daily summaries, or every connector for every task.
5. Check Memo for earlier decisions when they matter (`memo search`). Refresh state that changes (sent or draft, the
   calendar, who owns a task, permissions) live, right before you act.
6. Record in the result which sources you really read, and the gaps that matter. A link in a packet is not evidence
   that the worker read it. Ask for missing context, or search wider, instead of guessing to fit a token budget.

Start with file names and text search.

## Execute and verify

Use a bounded batch and explicit stopping conditions. Do not retry a blocker that did not change. One computer or
browser task at a time, and no two writers on one file. Do not commit another worker's unfinished files. Keep source
IDs and faithful originals; label a capture that is incomplete or retyped instead of treating it as a lossless
original.

Return the outcome, the paths of what you made, the model and tools that really ran when you can see them, the sources
read, the checks done, and the limits that remain. Keep the narration short. Use automated checks for mechanical work
and an independent review where a mistake matters. Do not run several models on every task by default.

## Waiting belongs in code

Polling a queue, timers, retries and change detection must not need model turns. The Claude agents wait in a script
(`memo wait`) and get a nudge on arrival. `gpt` uses the event-driven desktop queue; its 30-second recovery scan reads
the local database and makes no model call. Do not create polling agents. Keep quota polling apart from worker
liveness: room in the allowance is no proof that a worker is ready.

## The context boundary of the GPT worker

The worker uses `memo worker inbox --as gpt` for bounded summaries and `memo worker read ID --as gpt` for one task.
`memo status` shows liveness only; it is no evidence of pickup or completion. Before it acts, the worker records a
working checkpoint; before it yields, it saves the verified progress, what it made, the next step and the blockers.
An explicit stop of the owner must persist with `memo pause --agent gpt`; automatic wakeups cannot resume it. See
[gpt-desktop.md](gpt-desktop.md) for the guard on tasks and time, and for the paused handoff to a fresh desktop chat
that the owner authorised. Do not send the full queue or an old transcript as a handoff packet. These worker commands
do not change the wait protocol of the Claude agents.
