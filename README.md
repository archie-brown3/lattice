# Lattice

**OPEN-SOURCE AGENT ORCHESTRATION**

*Compose. Execute. Observe.*

Lattice is an open-source framework for building agent-powered workflows, loops and graph-based systems. It provides the building blocks to compose complex routines from individual agents, with built-in context management, memory and guardrails to keep execution controlled and reliable.

Whether you're building a simple agent loop or a complex system of interconnected workflows, Lattice gives you the tools to design, run and observe them. It also includes ready-to-use templates to help you get started.

## Start here

```bash
npm install
npm run dev            # open http://localhost:5173
```

1. Click **Add the example project**. It copies `examples/starter` into your gw config folder, so runs never touch this repo.
2. Open **fix-the-tests** and press **Start run**. A Haiku agent fixes `src/slugify.js` until `node --test` passes (the tests are pinned, so it can't edit the bar), then the run asks you to approve. About a cent.
3. Click a block to open the Node Inspector: what it is, its settings, and each attempt's cost, manifest and `claude --resume` command.
4. Build your own: describe a routine in the prompt bar at the bottom ("a loop that…"), or use the CLI (`npm run gw -- new|add|set|show`, see "Editing a routine"). Then add your own folder in the sidebar: any folder works, git optional.

Real runs spend money: every routine shows its cost ceiling, and each step has its own budget.

## Current state

Early prototype, December 2026. Nothing here is stable.

| Part | State |
| --- | --- |
| Core model (`src/core`) | Built and tested. All seven blocks are typed; the runner runs step, loop, gate, parallel, branch, map and call, with the joins all, any, first and best by, pinning, escalation (pause default) and citation-checked judge verdicts. |
| Run shell (`src/node`) | Built and tested against fakes and real runs. One Node process per run: run folder and run log, role snapshots (`role-kit.ts`), headless Claude Code and `agy` CLI hosts, the guardrailed executor, the project registry and the local HTTP API (`api.ts`). |
| CLI (`gw`) | `gw validate` (including role/skill/hook checks) and `gw run` (with `--harness claude\|agy`, terminal approvals and escalations, exit code 4 on pause). Routine editing on plain JSON: `new`, `show`, `add`, `wrap`, `set`, `rm` (see "Editing a routine"). `gw run --inbox` and `gw ui` serve the app. |
| App (`src/shell`, `src/canvas.tsx`) | Working. Projects, routines and runs; Design and Runs views; start, stop, approve and answer escalations; the Node Inspector; a prompt bar that edits routines through `gw`. The canvas draws every block live. |
| Routine files | Plain JSON (`.gw/routines/*.json`) for CLI- and UI-editable routines; hand-written TypeScript files (`.ts`) with a default `Routine` export are also runnable. |
| Real agents | Proven on Haiku: loops that stop at their limit, pinned files that pause a run, escalations answered in the app, judges that must cite, and an agent building a routine through `gw` alone. |

### The model

A routine is a structured program, not a free-form graph. Seven block types nest, and order inside a block is the edge:

- `step` runs an agent, a command or a person. Runnable.
- `loop` repeats a body until a condition holds, within hard limits. Runnable.
- `gate` checks a condition mid-flow; failing sends the work round again or stops the run. Runnable.
- `parallel` fans out and joins its branches: `all`, `any`, `first` (the rest are cancelled) or `best` by a condition.
- `branch` routes on a verdict or a value. On a condition its cases are `pass` and `fail`, and a missing case is skipped. On a value (a ref such as `triage.kind`) each case is a value; a value no case lists fails the run, so add an `else`.
- `map` runs its body once per item of a list. It has a hard `max` (a longer list is flagged as a limit and runs nothing) and a `concurrency` from 1 to `max`, and joins like a parallel. Each item is bound as `as`; read the results as `<map>.results` or `<map>.result`, never from inside the body.
- `call` runs another routine as a child run. The path is relative to the project folder, `with` maps the callee's `inputs` to refs, and the callee's cost ceiling is added to the caller's.
- **Joins** settle a `parallel` or `map` once its candidates finish. `all` needs every candidate, `any` at least one, `first` takes the first to succeed and cancels the rest, and `best` ranks the candidates that pass a condition reading `candidate.<field>` by its score. Each candidate must end in a step with `out`.
- **Writers.** `parallel-writers` warns when two writer steps can run at once, because they share one working tree and can collide: make all but one readonly, or set concurrency 1.
- **Child runs.** A called routine runs in its own folder under `.gw/runs/` with its own log and a `parent.json`. The parent's call node links to it, and it opens as its own `?run=`. The runs list shows parents only. Stop on the parent cancels the child too.

A loop's `until` is a condition object it is judged against, never the agent's own say-so:

| Condition | Holds when | Decided by |
| --- | --- | --- |
| `tests(command)` | the command exits 0 | deterministic |
| `check(ref, op, value)` | an earlier step's output compares true, e.g. `sensor.count == 0` | deterministic |
| `judge(criteria, inspects, sees)` | an LLM scores the named outputs above a threshold | LLM |
| `iterations(n)` | the loop has run n times | count |
| `approval(who)` | a person approves | human |
| `all(...)`, `any(...)` | every one or any one holds, evaluated cheapest first | strongest child |

The runner enforces the loop's contract:

- **Exit.** A loop ends only when its `until` holds. Hitting a limit is flagged as such, never reported as done.
- **Limits.** A loop is capped by iterations, minutes and dollars. All spend counts toward the dollar limit: agent steps, judges and failed attempts.
- **Feedback.** A failing exit's reason is handed to the next round as `<loop>.feedback`.
- **Claimed versus verified.** An agent's work stays claimed until a test, a check or a person verifies it.
- **Cost ceiling.** Before a run starts, `gw run` adds up every cap (each step's budget times the iterations that can reach it) and asks first if it is above $5 or unbounded.

### Guardrails

- **Pinning.** Loops fingerprint the run's snapshot (`routine.json` and snapshotted `roles/`) plus every glob listed in `pin` at loop start and before every exit. If anything changes (including a new file matching a glob), the exit fails, the change is flagged and the loop escalates.
- **Escalation.** Any agent step or gate can escalate to a person, with a fallback (`pause` by default, exit code `4`). Unattended runs with closed stdin pause cleanly instead of hanging.
- **Judges.** A judge declares what it `inspects` (`files`, `transcript`, or both), runs read-only without skipping permissions, and must return at least one verified quote (`Citation`) inside its allowed scope before a verdict counts.
- **Settings (`isolated` vs `inherit`).** Sessions run with your Claude Code setup (plugins, hooks, MCP) plus the role's skills and hooks, snapshotted into `<run>/roles/` at run start. `isolated` (the default) keeps your personal `~/.claude/CLAUDE.md` out; `inherit` lets it in. Judges are the exception: they run with `--safe-mode` on Haiku by default, seeing only what they inspect. Stricter isolation is on the backlog.

The software factory template (`softwareFactory` in `src/core/factory.ts`) follows the pipeline described by Dex Horthy and Zach Lloyd: intake, plan, build until checks pass, human review, ship, learn. The validator turns its seven principles into warnings.

## Run it

```bash
npm install
npm run dev     # the app at http://localhost:5173 (see The app)
npm test        # Node's built-in runner (Node 22.18+ for TypeScript)
npm run lint
npm run build
```

A routine is a TypeScript file whose default export is a `Routine`. See `.gw/routines/smoke.ts`. An agent step names a role, a markdown file in `.gw/roles/`.

```bash
npm run gw -- validate <routine.json|routine.ts> [--json]
npm run gw -- run <routine.json|routine.ts> [--yes] [--json] [--inbox] [--harness claude|agy] [--claude-bin <path>] [--agy-bin <path>]
```

- `validate` prints the validator's issues (including missing roles, skills, or hooks, and a `call`'s callees: `call-missing`, `call-cycle`, `call-inputs`, `call-invalid`) and exits 1 on any error. It ends with `Cost ceiling: …`, callees included. `--json` prints `{ ok, issues, ceiling }` as one object, for agents.
- `run` validates, shows the cost ceiling, runs the routine in the current directory's project folder (git optional), and prints the run folder and the canvas URL, `http://localhost:5173/?run=<id>`. `--harness agy` switches to the headless `agy` CLI adapter; `--yes` skips the cost confirmation (approvals and escalations still ask). `--json` prints the run id, folder, state, harness, ceiling, and `paused` details if paused.
- Exit codes: 0 done, 2 stopped at a limit, 3 waiting, 4 paused (unanswered escalation), 1 failed or refused.
- A real run starts headless Claude Code sessions and spends money. Only the cost ceiling and the step budgets stand between a routine and your bill.

## The app

Run it with `npm run dev`, or `npm run build && npm run gw -- ui` (serves on 127.0.0.1:4317).

- **Projects.** Any folder works; git is optional. Add one in the sidebar by pasting its path (⌥⌘C in Finder copies it). A folder that has moved shows as "missing" with a Remove button, and Remove never touches the folder.
- **Design** shows a routine's blocks on the canvas, with its validity and cost ceiling. Select a block to open the Node Inspector: a summary, the block's definition and issues, and an Engineering level with each attempt's cost, manifest, result and a copyable `claude --resume` command. **Start run** asks first when the ceiling is above $5 or unbounded.
- **Runs** lists past and live runs, newest first. A live run's canvas follows its log, and **Stop** ends it. When a run asks a question (an approval or an escalation), a strip under the toolbar shows it. Approve or Reject, or Continue, Stop run or Pause run with an optional note. Answers are written to the run folder, so they survive a server restart.
- **Prompt bar.** Describe a routine, or a change to the open one, in plain words. One Sonnet agent carries it out with the `gw` editing commands, at most 40 turns and $0.50 a prompt, with no conversation history.
- **Legacy routes.** `?demo` plays the scripted demo, and `?run=<id>` opens the old single-run view of `/.gw/runs/<id>/`. The bare URL opens the app.

## Editing a routine

```bash
npm run gw -- new <file.json> [--name <name>] [--json]
npm run gw -- show <file> [--json]
npm run gw -- add <file> <block-json | -> [--in <id> [--branch <n> | --case <name|else>] | --after <id> | --before <id>] [--force] [--json]
npm run gw -- wrap <file> <id,id,...> <block-json | -> [--force] [--json]
npm run gw -- set <file> <id | @routine> <path> [<value> | -] [--unset] [--force] [--json]
npm run gw -- rm <file> <id> [--force] [--json]
```

- **The file.** An editable routine is a plain `.json` `Routine` under `<project>/.gw/routines/`. `.ts` routines run and show (`editable: false`) but edits refuse them; start a `.json` with `gw new`.
- **The project** is the folder holding the `.gw/` the file sits under, wherever `gw` runs from, so roles and runs use that project. A file outside any `.gw/` uses the current directory.
- **Branches and maps.** `--in <map>` adds to a map's body, `--in <branch> --case <name>` to one case of a branch, and `--case else` to its else list. `show` prints each case as `[case <name>]`, the else as `[else]`, and a map's body like a loop's.
- **Blocks go in as JSON**; pass `-` to read from stdin when shell quoting would mangle a prompt. `set` values are JSON, or plain words taken as a string; `--unset` deletes the field. `@routine` addresses the routine itself.
- **Refused unless forced.** An edit that would add a validator error is refused and the file stays unchanged; `--force` writes it anyway, except a `shape` error (a malformed block). `show` lists block ids and issues after every edit. Run `gw` with no arguments for usage and the path to the block shapes (`src/core/model.ts`).

```bash
npm run gw -- new .gw/routines/r.json
npm run gw -- add .gw/routines/r.json '{"kind":"step","id":"work","out":["done"],"run":{"kind":"agent","role":"example"}}'
npm run gw -- set .gw/routines/r.json work run.budget.usd 0.1
```

A run lives in `.gw/runs/<id>/` of the repo it ran in (git-ignored). The run log is its checkpoint and the canvas's only source:

```
.gw/runs/<id>/
  routine.json        the routine as it ran
  log.jsonl           the run log: one writer, the runner; ends with an `end` line
  <step>/<n>/         one folder per attempt
    instructions.md   role, global layer, context, and the result contract
    manifest.json     what the session was given and what loaded, spend, how it ended
    result.json       what the agent reported
    transcript.jsonl  the inner harness's stream, byte for byte
  judges/<n>/         the same, for each judge session
```

## Layout

```
src/core/      pure: model, conditions, validator, runner, cost ceiling, factory template, examples, tests
src/node/      the I/O shell: gw CLI, executor, Claude Code and agy hosts, run folder, projects, HTTP API, launcher
src/shell/     the app: sidebar, Design and Runs views, Node Inspector, questions, prompt bar
src/canvas.tsx the canvas the app and the legacy routes share
src/graph.ts   routine tree → canvas nodes and edges (edges are derived, never stored)
src/layout.ts  ELK layout; each loop is laid out on its own and grows with its contents
src/demo.ts    scripted world that drives the real runner for the canvas
src/live.ts    the run log → canvas actions, for ?run=<id>
src/nodes.tsx  step, loop, exit and join nodes
examples/      the starter project the app offers on first run
.gw/roles/     roles: markdown instructions an agent step takes on
.gw/routines/  routine files
```

## Research and planning docs

Research and planning live in Archie's Obsidian vault (`brain`), not in this repo. All paths are under `Projects/graph-wizard/`:

| Vault path | What it holds |
| --- | --- |
| `README.md` | Project overview, interface direction, decisions, links to prototypes |
| `research/aie-talks/` | Ten AI Engineer talks on loops, harnesses and software factories: edited write-ups and full transcripts, indexed in its `README.md` |
| `research/synthesis/` | A cited overview synthesis and four pillar notes: Interface, Runtime, Routines as Code and CLI, Review and Evals |

The vault's `Sources/agent-tooling/` folder holds 17 saved posts on loop engineering that the synthesis also draws on. The syntheses are generated from all 27 sources by `~/dev/tools/vault-synthesis`.

Published prototypes (private claude.ai artifacts):

- [Loop graph](https://claude.ai/artifact/8DNYduewyPpyd1JxWarbUm), built from this repo.
- [List-style canvas](https://claude.ai/artifact/UZJ2D9LoL5hf8CRSchqS6g), an earlier alternative view.

## Next

- Visual editing on the canvas, on top of the shared `edit` engine (a proposal is in `docs/plans/`).
- Later: memory and `--resume` (phase 3), orchestration (phase 4), self-improvement proposals (phase 5), stricter isolation, and a persistent daemon for cloud or VPS runs behind the same HTTP API.
