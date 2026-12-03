# Codex files (optional)

Only for the optional GPT worker in the Codex desktop app ([app/docs/gpt-desktop.md](../../app/docs/gpt-desktop.md)).
Skip this folder if your agents are Claude only.

`npm run setup` writes these files, with your folders filled in, to `my-setup/codex/`. Copy them from there by hand;
setup never writes into `~/.codex`.

| File | Copy to | What it is |
|---|---|---|
| `AGENTS.md` | `~/.codex/AGENTS.md` | The standing rules Codex reads in every session: where the Memo charter, the workflow and the shared lessons are, and who owns browser work. Its last section, routine sign-in without asking, is **off by default**; read it before you switch it on. |
| `default.rules` | `~/.codex/rules/default.rules` | The commands Codex may run without asking. |
| `config.toml` | Do not copy it whole. Add the lines you miss to `~/.codex/config.toml`. | The model, the notify program, one trusted folder, and the plugins as comments. |

Never copy `~/.codex/auth.json`, the `sessions/` folder or the memory files anywhere: they hold your sign-in and your
chats.
