# Starter project

A small, self-contained Lattice project: add this folder in the app (any folder with `.lattice/` is a project), then run its routines. Every agent step uses Haiku with a 10-cent budget, so each run costs about a cent or two (measured, December 2026).

| Routine | What it shows | Cost |
| --- | --- | --- |
| `fix-the-tests` | A loop that exits only when `node --test tests/` passes, with `tests/**` pinned so the agent can't edit the bar. A gate then waits for your approval. | ~$0.01 |
| `write-and-check` | A writer step writes `notes/summary.md`; a judge reads it and must quote it to pass the gate. | ~$0.01 |
| `ask-when-unsure` | The agent asks you a question (naming style), and the next step uses your answer. Reply `y snake_case` in the CLI, or answer in the app. | ~$0.02 |

`src/slugify.js` is deliberately buggy (no lowercasing, no dash collapsing) so `fix-the-tests` has something to fix.

**Reset:** `git checkout examples/starter && git clean -fdx examples/starter`, or copy the folder fresh. `notes/`, `names.js` and `.lattice/runs/` are git-ignored output.

Run from the repo root, e.g. `npm run graph -- run examples/starter/.lattice/routines/fix-the-tests.json`. Better: copy the folder first, so the repo copy stays clean.
