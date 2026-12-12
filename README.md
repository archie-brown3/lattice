<div align="center">



<p align="center">
  <img src="docs/lattice-logo.png" width="360" height="189" alt="Lattice" />
</p>

**OPEN-SOURCE AGENT ORCHESTRATION**

*Compose. Execute. Observe.*

Lattice is an open-source framework for building agent-powered workflows, loops and graph-based systems.

Compose complex routines from individual agents, with built-in context management, memory and guardrails to keep execution controlled and reliable.

Design, run and observe everything from simple agent loops to interconnected workflows. Get started quickly with ready-to-use templates.

<br/>

<p align="center">
  <img src="docs/screenshot-design.png" width="840" alt="Lattice visual routine designer — branch workflow canvas, plain-English node inspector, and prompt bar" />
</p>
<p align="center"><sub><b>Design view</b> — structured routine canvas, plain-English Node Inspector, and natural-language prompt bar.</sub></p>

<br/>

<p align="center">
  <img src="docs/screenshot-run.png" width="840" alt="Lattice live run observation — nested loops, live step telemetry, spend budgets, and verification gates" />
</p>
<p align="center"><sub><b>Live run observation</b> — nested agent loops, real-time step telemetry, spend ceilings, and verification gates.</sub></p>

</div>

## Start here

```bash
npm install
npm run dev            # open http://localhost:5173
```

1. Click **Add the example project**. It copies `examples/starter` into your lattice config folder, so runs never touch this repo.
2. Open **fix-the-tests** and press **Start run**. A Haiku agent fixes `src/slugify.js` until `node --test` passes (the tests are pinned, so it can't edit the bar), then the run asks you to approve. About a cent.
3. Click a block to open the Node Inspector: what it is, its settings, and each attempt's cost, manifest and `claude --resume` command.
4. Build your own: describe a routine in the prompt bar at the bottom ("a loop that…"), or use the CLI (`npm run graph -- new|add|set|show`, see "Editing a routine"). Then add your own folder in the sidebar: any folder works, git optional.

Real runs spend money: every routine shows its cost ceiling, and each step has its own budget.

## Current state

Early prototype, December 2026. Nothing here is stable.

| Part | State |
| --- | --- |
| Core model (`src/core`) | Built and tested. All seven blocks are typed; the runner runs step, loop, gate, parallel, branch, map and call, with the joins all, any, first and best by, pinning, escalation (pause default) and citation-checked judge verdicts. |
| Run shell (`src/node`) | Built and tested against fakes and real runs. One Node process per run: run folder and run log, role snapshots (`role-kit.ts`), headless Claude Code, `agy` CLI and `pi -p --mode json` hosts, the guardrailed executor, the project registry and the local HTTP API (`api.ts`). |
| CLI (`graph`) | Project registry (`project list\|add\|rm`), routine file CRUD (`ls`, `new`, `delete`), `validate` (including role/skill/hook checks), `run` (with `--harness claude\|agy\|pi\|codex`, `--model`, `--effort`, `--pi-bin`, terminal approvals and escalations, exit code 4 on pause), block editing on plain JSON (`show`, `add`, `wrap`, `set`, `rm`), and `graph ui`. |
| App (`src/shell`, `src/canvas.tsx`) | Working. Projects (native macOS folder picker + paste fallback), routines and runs; Design and Runs views; `+` insert points on the canvas and `/` to add a block after the selection; distinct block silhouettes; plain-English Node Inspector with inline field, condition, and branch-case editing + Undo; start, stop, approve and answer escalations; and an NL prompt bar backed by `graph`. |
| Routine files | Plain JSON (`.lattice/routines/*.json`) for CLI- and UI-editable routines; hand-written TypeScript files (`.ts`) with a default `Routine` export are also runnable. |
| Real agents | Proven on Haiku: loops that stop at their limit, pinned files that pause a run, escalations answered in the app, judges that must cite, and an agent building a routine through `graph` alone. |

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
- **Child runs.** A called routine runs in its own folder under `.lattice/runs/` with its own log and a `parent.json`. The parent's call node links to it, and it opens as its own `?run=`. The runs list shows parents only. Stop on the parent cancels the child too.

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
- **Cost ceiling.** Before a run starts, `graph run` adds up every cap (each step's budget times the iterations that can reach it) and asks first if it is above $5 or unbounded.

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

A routine is a plain `.json` file, or a TypeScript file whose default export is a `Routine` (see `.lattice/routines/smoke.ts`). Every field is in the [Routine reference](#routine-reference). An agent step names a role, a markdown file in `.lattice/roles/`.

```bash
npm run graph -- validate <routine.json|routine.ts> [--json]
npm run graph -- run <routine.json|routine.ts> [--yes] [--json] [--inbox] [--harness claude|agy|pi|codex] [--host headless|herdr] [--model <model>] [--effort off|minimal|low|medium|high|xhigh|max] [--claude-bin <path>] [--agy-bin <path>] [--pi-bin <path>] [--codex-bin <path>] [--herdr-bin <path>]
```

- `validate` prints the validator's issues (including missing roles, skills, or hooks, and a `call`'s callees: `call-missing`, `call-cycle`, `call-inputs`, `call-invalid`) and exits 1 on any error. It ends with `Cost ceiling: …`, callees included. `--json` prints `{ ok, issues, ceiling }` as one object, for agents.
- `run` validates, shows the cost ceiling, runs the routine in the current directory's project folder (git optional), and prints the run folder and the canvas URL, `http://localhost:5173/?run=<id>`. `--harness claude|agy|pi|codex`, `--model` and `--effort` set run-level defaults for agent steps that don't specify their own `run.harness`, `run.model` or `run.effort` (a step's own fields win, and each step routes to its own host; judges keep their own model, falling back to `haiku` on `claude` or the run-level model on `pi`/`agy`, with no run-level effort); `--claude-bin`, `--agy-bin` and `--pi-bin` replace the host binary; `--yes` skips the cost confirmation (approvals and escalations still ask). `--json` prints the run id, folder, state, harness, ceiling, and `paused` details if paused.
- Free dry run: point a host at a fixture, e.g. `--pi-bin "$(pwd)/src/node/fixtures/fake-pi-agent.mjs"` (or `fake-agent.mjs`, `fake-agy-agent.mjs`). Absolute paths only: sessions spawn in the attempt directory. `FAKE_RESULT` overrides what the fake agent reports.
- Exit codes: 0 done, 2 stopped at a limit, 3 waiting, 4 paused (unanswered escalation), 1 failed or refused.
- A real run starts sessions in the chosen harness and spends money. Only the cost ceiling and the step budgets stand between a routine and your bill.

### Session host and harness

In Preflight choose **Harness** (Claude, agy, pi or Codex) and **Session host** (Headless or Herdr). These choices are independent. Headless is the default. Each step can override either field in the Inspector. Choose **Run default** to inherit a field again.

```sh
graph run routine.json --harness codex --host headless
graph run routine.json --harness pi --host herdr
graph set routine.json review run.host herdr
graph set routine.json review run.host --unset
```

Start `graph ui` or `graph run` in the Herdr workspace where tabs should appear. Each interactive attempt opens a named tab without taking focus. Lattice samples visible text every two seconds and reads recent history at completion. This can miss lines or capture partial text. The pane closes on completion, failure or Stop. A valid `result.json` is still required. Headless Codex uses `codex exec --json`. Both modes pass the chosen model at launch.

**Use trusted routines only.** Codex workers use `--yolo`, including review steps. Interactive Claude and agy bypass permission prompts and pi trusts local files. Review-only instructions are advisory in these modes. The agent receives role instructions and uses its own setup. Claude-specific plugin isolation and role hooks only apply on the headless Claude host.

Herdr requires fresh sessions. Codex and Herdr support minute and iteration limits only. Remove unsupported dollar or turn caps before starting. Spend totals exclude sessions without cost data. Lattice judges use the run harness headlessly even when workers run in Herdr.

For fixture runs use `--codex-bin "$(pwd)/src/node/fixtures/fake-codex.mjs"` for headless Codex or `--host herdr --herdr-bin "$(pwd)/src/node/fixtures/fake-herdr.mjs"` for Herdr. Command steps still execute, and mixed routines need fixtures for every host used.

## The app

Run it with `npm run dev`, or `npm run build && npm run graph -- ui` (serves on 127.0.0.1:4317).

- **Projects.** Any folder works; git is optional. Click **Add a folder…** in the sidebar to choose one via the native Finder dialog on macOS (with a **Paste path** fallback). A folder that has moved shows as "missing" with a Remove button, and Remove never touches the folder.
- **Design** shows a routine's blocks on the canvas with distinct silhouettes per block kind, its validity, and its cost ceiling. Create a routine directly in the app (**New loop** / **Blank routine** or **+ New routine** in the sidebar), add a block with the **+** that appears where you point (between blocks, at the end of a loop or below the last block; **/** does the same from the selected block), and click any block (including loop exits and joins) to edit its settings, conditions, or branch cases in plain English in the Node Inspector (with one-level Undo / `⌘Z`). **Start run** opens Preflight first: the environment, each step's harness and model (editable per step on this machine), the cost ceiling and its rounds. Starting from that sheet is the confirmation; it stays read-only for a remote copy or **Run again**.
- **Runs** lists past and live runs, newest first. A live run's canvas follows its log, and **Stop** ends it. The **Logs** tab streams the outer harness, every attempt's native transcript (thinking, messages, tool calls and tool results, untruncated, with long lines clamped to a few lines and expandable in place, plus Raw and Errors toggles), stderr, commands and judges. When a run asks a question (an approval or an escalation), a strip under the toolbar shows it. Approve or Reject, or Continue, Stop run or Pause run with an optional note. Answers are written to the run folder, so they survive a server restart.
- **Prompt bar.** Describe a routine, or a change to the open one, in plain words. One Sonnet agent carries it out with the `graph` editing commands, at most 40 turns and $0.50 a prompt, with no conversation history.
- **Legacy routes.** `?demo` plays the scripted demo, and `?run=<id>` opens the old single-run view of `/.lattice/runs/<id>/`. The bare URL opens the app.

## Remote environments

A remote is another machine's `graph ui`, reached through this one's `/api/env/<id>/`, so one window works on runs on your Mac and on a VPS. Entries live in `~/.config/lattice/environments.json` (mode 0600, because they hold bearer tokens).

```bash
# on the remote: serve the API on its tailnet address, behind a token
graph ui --host 100.95.96.20 --token <secret> --allow-host <magicdns-name>

# on this machine: register it, check it, remove it
graph env add <name> <url> [--token <secret>] [--ssh <target>] [--json]
graph env list [--json]
graph env ping <id> [--json]
graph env rm <id> [--json]
```

- **Prefer the environment over the argument.** `graph ui` and `graph env add` read `LATTICE_TOKEN` and `LATTICE_ALLOW_HOSTS` (comma-separated), so a token does not have to sit in shell history or `ps`.
- **The Host gate.** With a token set and no `--allow-host`, only localhost names and the address the server was told to bind answer; anything else is 403. Pass `--allow-host` (or `LATTICE_ALLOW_HOSTS`) for the name a browser will actually use, such as the machine's MagicDNS name.
- **What the proxy relays.** Only `application/json`, `text/plain` and `text/event-stream`, under `nosniff` and `Content-Security-Policy: sandbox; default-src 'none'`; a 3xx from a remote is refused rather than followed (a redirect could replay a write into the local API), and a body over 32 MB is cut.
- Logging in hands the browser a random session id, not the access token, so a sibling service on the same tailnet host reading cookies learns nothing.

## Editing a routine

```bash
graph project list [--json]
graph project add [dir] [--json]
graph project rm <id> [--json]
graph ls [dir | project-id] [--json]
graph new <file.json> [--name <name>] [--json]
graph delete <file.json> [--json]
graph show <file> [--json]
graph add <file> <block-json | -> [--in <id> [--branch <n> | --case <name|else>] | --after <id> | --before <id>] [--force] [--json]
graph wrap <file> <id,id,...> <block-json | -> [--force] [--json]
graph set <file> <id | @routine> <path> [<value> | -] [--unset] [--force] [--json]
graph rm <file> <id> [--force] [--json]
```

- **The file.** An editable routine is a plain `.json` `Routine` under `<project>/.lattice/routines/`. `.ts` routines run and show (`editable: false`) but edits refuse them; start a `.json` with `graph new`.
- **The project** is the folder holding the `.lattice/` the file sits under, wherever `graph` runs from, so roles and runs use that project. A file outside any `.lattice/` uses the current directory.
- **Branches and maps.** `--in <map>` adds to a map's body, `--in <branch> --case <name>` to one case of a branch, and `--case else` to its else list. `show` prints each case as `[case <name>]`, the else as `[else]`, and a map's body like a loop's.
- **Blocks go in as JSON**; pass `-` to read from stdin when shell quoting would mangle a prompt. `set` values are JSON, or plain words taken as a string; `--unset` deletes the field. `@routine` addresses the routine itself.
- **Refused unless forced.** An edit that would add a validator error is refused and the file stays unchanged; `--force` writes it anyway, except a `shape` error (a malformed block). `show` lists block ids and issues after every edit. Block shapes are in the [Routine reference](#routine-reference).

A step that writes a file, checked by a command (runs on Haiku for about a cent):

```bash
npm run graph -- new .lattice/routines/r.json
npm run graph -- add .lattice/routines/r.json '{"kind":"step","id":"work","out":["done"],"run":{"kind":"agent","role":"example","model":"haiku","budget":{"usd":0.1,"minutes":3},"prompt":"Create hello.txt containing the word hello. Report outputs { \"done\": true }."}}'
npm run graph -- add .lattice/routines/r.json '{"kind":"gate","id":"check","pass":{"kind":"tests","command":"grep -q hello hello.txt"},"onFail":"stop"}'
npm run graph -- set .lattice/routines/r.json work run.budget.usd 0.2
npm run graph -- run .lattice/routines/r.json
```

A run lives in `.lattice/runs/<id>/` of the repo it ran in (git-ignored). The run log is its checkpoint and the canvas's only source:

```
.lattice/runs/<id>/
  routine.json        the routine as it ran
  log.jsonl           the run log: one writer, the runner; ends with an `end` line
  <step>/<n>/         one folder per attempt
    instructions.md   role, global layer, context, and the result contract
    prompt.md         what the agent was told: an escalation's answer, the prompt, its inputs
    manifest.json     what the session was given and what loaded, spend, how it ended
    result.json       what the agent reported
    transcript.jsonl  the inner harness's stream, byte for byte
  judges/<n>/         the same, for each judge session
```

## Routine reference

A routine is `{ "name", "trigger": { "kind": "manual" }, "blocks": [...] }`, which is what `graph new` writes. Optional on the routine: `"inputs": ["topic"]` (what a `call` passes in), `"escalation": { "to": { "person": "you" } }` (who agents ask) and `"global": { "instructions": "…" }`. Every block has an `id` and may have a `title`.

### Blocks

The examples below build one routine: each can be added with `graph add` in this order, and later ones read earlier ones by `"<id>.<field>"`. They use the roles `builder`, `writer` and `judge`.

**Step, agent.** `out` names the fields it must report; `in` reads earlier outputs. Also: `harness` (`claude`, `agy`, `pi` or `codex`; omits to use the run default), `effort`, `readonly` (reports only), `session` (`fresh` or `resume`), `settings`, `context`.

```json
{ "kind": "step", "id": "plan", "out": ["kind", "files"],
  "run": { "kind": "agent", "role": "builder", "model": "haiku",
    "budget": { "usd": 0.1, "minutes": 3 },
    "prompt": "Read the project. Report outputs { \"kind\": \"bug\" or \"feature\", \"files\": [up to 3 paths to change] }." } }
```

**Step, command.** Its outputs are `code` and `output`. A non-zero exit does not fail the step: gate on `lint.code` if it should.

```json
{ "kind": "step", "id": "lint", "run": { "kind": "command", "command": "echo lint ok" } }
```

**Step, human.** Asks yes or no; the answer is `ok.approved`.

```json
{ "kind": "step", "id": "ok", "run": { "kind": "human", "who": "you", "ask": "Is the plan right?" } }
```

**Loop.** Repeats `body` until `until` holds, at most `limits.iterations` times (`usd` and `minutes` optional). `pin` lists files the agent must not change. `<loop>.feedback` says why the last round failed. Also: `checkAfter` (a step id), `onLimit` (`flag` or `fail`).

```json
{ "kind": "loop", "id": "fix",
  "until": { "kind": "tests", "command": "node --test tests/" },
  "pin": ["tests/**"],
  "limits": { "iterations": 3, "usd": 0.3 },
  "body": [
    { "kind": "step", "id": "build", "in": ["plan", "fix.feedback"],
      "run": { "kind": "agent", "role": "builder", "model": "haiku", "budget": { "usd": 0.1, "minutes": 5 }, "prompt": "Make the tests pass." } }
  ] }
```

**Gate.** `onFail` is `"stop"`, `"retry"` (the default: the enclosing loop goes round again; outside a loop the run fails) or an escalation.

```json
{ "kind": "gate", "id": "signoff",
  "pass": { "kind": "approval", "who": "you" },
  "onFail": { "to": { "person": "you" }, "fallback": "pause" } }
```

**Parallel with a join.** `join` is `"all"` (default), `"any"`, `"first"` or `{ "best": <condition on candidate.<field>> }`. Under `best`, every branch must end in a step with `out`.

```json
{ "kind": "parallel", "id": "drafts", "join": { "best": { "kind": "check", "ref": "candidate.words", "op": ">", "value": 0 } },
  "branches": [
    [ { "kind": "step", "id": "short", "out": ["words"], "run": { "kind": "agent", "role": "writer", "model": "haiku", "readonly": true, "budget": { "usd": 0.1 }, "prompt": "Describe the project in one sentence. Report outputs { \"words\": <word count> }." } } ],
    [ { "kind": "step", "id": "long", "out": ["words"], "run": { "kind": "agent", "role": "writer", "model": "haiku", "readonly": true, "budget": { "usd": 0.1 }, "prompt": "Describe the project in three sentences. Report outputs { \"words\": <word count> }." } } ]
  ] }
```

**Branch.** `on` is a ref (each case is one of its values; add `else`) or a condition (cases `pass` and `fail`).

```json
{ "kind": "branch", "id": "route", "on": "plan.kind",
  "cases": { "bug": [ { "kind": "step", "id": "note-bug", "run": { "kind": "command", "command": "echo bug" } } ] },
  "else": [ { "kind": "step", "id": "note-other", "run": { "kind": "command", "command": "echo other" } } ] }
```

**Map.** Runs `body` once per item of the list at `over`, each bound to `as`. `max` is required; `concurrency` defaults to 1; `join` as for a parallel. Read results as `each.results`.

```json
{ "kind": "map", "id": "each", "over": "plan.files", "as": "file", "max": 3,
  "body": [
    { "kind": "step", "id": "review", "in": ["file"], "run": { "kind": "agent", "role": "writer", "model": "haiku", "readonly": true, "budget": { "usd": 0.1 }, "prompt": "Review the file." } }
  ] }
```

**Call.** Runs another routine, which must exist. The path is from the project folder; `with` maps its `inputs` to refs; its outputs are read as `report.<step>.<field>`.

```json
{ "kind": "call", "id": "report", "routine": ".lattice/routines/child.json", "with": { "topic": "plan.kind" } }
```

### Conditions

Used by a loop's `until`, a gate's `pass`, a branch's `on` and a `best` join. Any of them takes a `label`.

```json
[
  { "kind": "tests", "command": "node --test tests/" },
  { "kind": "check", "ref": "plan.kind", "op": "==", "value": "bug" },
  { "kind": "judge", "criteria": ["README.md says how to install"], "inspects": ["files"], "sees": ["plan"], "threshold": 0.8, "role": "judge", "model": "haiku" },
  { "kind": "iterations", "n": 2 },
  { "kind": "approval", "who": "you" },
  { "kind": "all", "of": [ { "kind": "tests", "command": "node --test tests/" }, { "kind": "approval", "who": "you" } ] },
  { "kind": "any", "of": [ { "kind": "iterations", "n": 3 }, { "kind": "approval", "who": "you" } ] }
]
```

`op` is one of `== != < <= > >=`. A judge's `inspects` is `files`, `transcript` or both; `sees` names the steps whose outputs (and transcripts) it is shown.

### Roles

`.lattice/roles/<name>.md`: optional front matter, then the rules the agent is given. A project with no roles gets the starter ones (`builder`, `writer`, `judge`) when you add it in the app or start a routine in it with `graph new`; roles in your lattice config folder's `roles/` are copied in too. Nothing already there is overwritten.

```markdown
---
skills: [check-skill]
hooks: [log-start]
---
You are a careful builder. Do what the prompt asks and no more.
```

Both lists are optional and written inline, as above. A skill is a folder in `.lattice/skills/<name>/` or `~/.claude/skills/<name>/`; a hook is `.lattice/hooks/<name>.json`, in Claude Code's hooks format. A step with `"settings": "inherit"` gets the role's rules but not its skills or hooks.

### Answering from the CLI

A run asks on the terminal. An approval takes `y` or `n`. An escalation takes `y`, `continue`, `n` or `stop`, then an optional note (`y use notes.md`). Piped input works (`printf 'y\n' | npm run graph -- run <file>`); with stdin closed an approval counts as no and an escalation as unanswered, which pauses the run (exit 4).

For an agent or a script, `graph run <file> --yes --inbox` first prints `{"started": <id>, "dir": <run folder>}`, then writes each question to `<dir>/questions.jsonl` and waits for a line with the same `id` in `<dir>/answers.jsonl`:

```bash
echo '{"id":"q1","kind":"approve","approved":true}' >> <dir>/answers.jsonl
echo '{"id":"q2","kind":"escalation","decision":"continue","note":"use notes.md","by":"you"}' >> <dir>/answers.jsonl
```

`decision` is `continue`, `stop` or `later` (pause).

### Cost ceiling

`graph validate` prints the most a run can spend:

- An agent step counts its `budget.usd`; without one the ceiling is unbounded. Command and human steps count nothing.
- Each judge condition counts $0.25, a judge session's fixed cap.
- A loop counts (its body + its judges) × `limits.iterations`. With `limits.usd`, it is at most that limit plus one more round, because the limit is checked between rounds. So one $0.08 step and a judge, 3 rounds, `limits.usd` 0.30: $0.30 + $0.33 = $0.63.
- A branch counts its dearest case, a parallel all branches, a map `max` × its body, a call the called routine's ceiling.
- Spend is what the harness reports. A provider that reports zero cost (an OAuth or subscription provider such as `openai-codex`, or `ollama`) never trips a dollar cap, so there the ceiling is not a guarantee.

## Layout

```
src/core/      pure: model, conditions, validator, runner, cost ceiling, factory template, examples, tests
src/node/      the I/O shell: graph CLI, executor, Claude Code, agy and pi hosts, run folder, projects, HTTP API, launcher
src/shell/     the app: sidebar, Design and Runs views, Node Inspector, questions, prompt bar
src/canvas.tsx the canvas the app and the legacy routes share
src/graph.ts   routine tree → canvas nodes and edges (edges are derived, never stored)
src/layout.ts  ELK layout; each loop is laid out on its own and grows with its contents
src/demo.ts    scripted world that drives the real runner for the canvas
src/live.ts    the run log → canvas actions, for ?run=<id>
src/nodes.tsx  step, loop, exit and join nodes
examples/      the starter project the app offers on first run
skills/        agent skills shipped with Lattice (start with skills/lattice/SKILL.md)
.lattice/roles/     roles: markdown instructions an agent step takes on
.lattice/routines/  routine files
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

- Prompt-bar diff highlighting and one-click Revert (Task C of `docs/plans/visual-editing-proposal.md`).
- Later: memory and `--resume` (phase 3), orchestration (phase 4), self-improvement proposals (phase 5), stricter isolation, and a persistent daemon for cloud or VPS runs behind the same HTTP API.
