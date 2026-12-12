---
name: lattice
description: Design, build, dry-run, run, and explain Lattice routines using the `graph` CLI. Use when asked to build a loop or routine to a spec, design an autonomous agent workflow, edit `.lattice/routines/*.json`, or explain how Lattice works.
---

# Lattice (`graph` CLI)

Lattice is an outer harness: you compose **routines** (nested trees of seven blocks) in plain `.json` files, and the **runner** steers inner-harness sessions (Claude Code, `agy`, `pi`, Codex) within guardrails.

Use this skill and its companion [patterns.md](patterns.md) together with the repo's [README.md](../../README.md) (`## Routine reference`) and [CONTEXT.md](../../CONTEXT.md) (domain terms). You do not need to read `src/` to design, build, run, or explain routines.

**Session host** is independent of the harness. `--host headless` (default) and `--host herdr` support all four harnesses. An individual step can set `run.host`. Start inside Herdr for interactive runs. Herdr needs fresh sessions. Codex and Herdr need minute and iteration limits only. Codex workers run with full access in both modes. Judges stay headless. Replace every host used in a dry run, including `--codex-bin` for headless Codex and `--herdr-bin` for interactive agents. Command steps still execute.

## 1. Design workflow

Follow this order whenever turning a spec or a vague intent into a working routine:

1. **Write the contract first** (before any `graph` command). State four things in plain prose:
   - **Goal:** what the routine produces or maintains.
   - **Done condition:** the verifiable exit (`tests`, `check`, or `judge` with what it inspects) — never the agent's own say-so.
   - **Human checkpoint:** where a person approves (`approval` gate) or answers an escalation, if any.
   - **Budget:** per-step caps (`usd`, `minutes`; leave `turns` unset) and loop `limits` (`iterations`, `usd`).
2. **Pick a pattern** from [patterns.md](patterns.md) (each maps spec wording to a validated starter routine in `examples/starter/.lattice/routines/`).
3. **Create the routine file** with `graph new <project>/.lattice/routines/<name>.json`.
   - Any folder works; git is optional. `graph` resolves the project from the `.lattice/` directory in the file path, wherever you invoke it from.
   - `graph new` automatically seeds starter roles (`builder`, `writer`, `judge`) into `<project>/.lattice/roles/` if none exist (without overwriting existing roles).
4. **Write custom roles if needed** in `<project>/.lattice/roles/<name>.md`:
   ```markdown
   ---
   skills: []
   hooks: []
   ---
   You are a careful writer. Follow the prompt and keep edits minimal.
   ```
   Front matter (`skills`, `hooks`) is optional. Skills live in `.lattice/skills/<name>/` or `~/.claude/skills/<name>/`; hooks live in `.lattice/hooks/<name>.json`.
5. **Build through `graph` alone** — never hand-edit routine JSON when `graph` can do it:
   - Use `graph add`, `graph wrap`, `graph set`, `graph rm` (pass `-` to read block JSON from stdin when prompts have quotes).
   - Run `graph show <file>` (or `graph show <file> --json`) after edits to inspect block ids and issues.
   - An edit that introduces a validator error is refused and leaves the file unchanged (`--force` writes it anyway, except malformed `shape` errors).
6. **Validate and read the cost ceiling:**
   ```bash
   npm run graph -- validate <file> --json
   ```
   Confirm `ok: true`, resolve any warnings you didn't intend, and check `ceiling.usd`.
7. **Dry-run free with the fake agent** (zero LLM spend):
   ```bash
   npm run graph -- run <file> --yes --json --claude-bin "$(pwd)/src/node/fixtures/fake-agent.mjs"
   npm run graph -- run <file> --yes --json --harness pi --pi-bin "$(pwd)/src/node/fixtures/fake-pi-agent.mjs"
   ```
   Any `--claude-bin`/`--agy-bin`/`--pi-bin` override marks the run as a dry run in its log, so it never counts in a block's history; do not pass one for a real run.
   - Always pass an **absolute path** to the host binary (sessions spawn in the attempt directory, so a relative path fails with `ENOENT`).
   - `fake-pi-agent.mjs` is the same recipe on the `pi` host; `fake-agy-agent.mjs` does it for `--harness agy`.
   - `fake-agent.mjs` writes `{ status: "done", summary: "ok", outputs: { done: true } }` by default.
   - Set `FAKE_RESULT='{"status":"done","summary":"ok","outputs":{"kind":"bug"}}'` when a step declares custom `out` fields or a branch/check reads them.
   - If the routine has an approval gate, pipe `printf 'y\n'` on stdin (with closed stdin, approvals fail as `no` and escalations pause with exit `4`).
8. **Run once on Haiku** (small budget, e.g. `model: "haiku"`, `usd: 0.1`, loop `limits.usd <= 0.3`):
   ```bash
   npm run graph -- run <file> --yes --json
   # other default harness, model or reasoning level for steps that don't set their own:
   npm run graph -- run <file> --yes --json --harness pi --model <model> --effort low
   ```
   A step's own `run.harness`, `run.model` and `run.effort` win over the run-level defaults (`--harness`, `--model`, `--effort`), and each step routes to its resolved host. Judges keep their own model (Haiku on `claude`, or the run-level model on `pi`/`agy` when the judge omits `model`) and never inherit the run-level effort.
9. **Read the run log and report:** inspect `<runDir>/log.jsonl` (final `end` line gives `state` and total `usd`) and `<runDir>/<step>/<n>/manifest.json` + `result.json`, then report the routine path, ceiling, dry-run result, and live run state + spend.

## 2. Invoking `graph` from anywhere

From the Lattice repo root:
```bash
npm run graph -- <command> <args...>
```
Or directly from any directory:
```bash
graph <command> <args...>
# or: node <lattice-repo>/src/node/cli.ts <command> <args...>
```
Run `graph` (or `npm run graph`) with no arguments to print the full command usage, including paths to `README.md`, `model.ts`, and this skill.

**Projects & routine file CRUD:**
```bash
graph project list [--json]                  # list registered projects
graph project add [dir] [--json]             # register a folder (defaults to cwd) and seed starter roles
graph project rm <id> [--json]               # unregister a project (never deletes files on disk)
graph ls [dir | project-id] [--json]         # list routines in a project (defaults to cwd)
graph new <file.json> [--name <name>]        # create a blank routine (seeds starter roles)
graph delete <file.json> [--json]            # delete an editable .json routine file
```

**Exit codes for `graph run`:** `0` done, `2` stopped at a limit, `3` waiting, `4` paused (unanswered escalation or pin change), `1` failed or refused.

## 3. Question-to-docs map

| Question | Answer / Where to look |
| --- | --- |
| **How is a loop kept from grading itself?** | Two mechanisms: (1) `until` is a condition object (`tests`, `check`, `judge`, `approval`) — never the agent's own say-so; an agent's work stays `claimed` until a test, check, or person verifies it. (2) **`pin`** fingerprints the routine snapshot, roles, and every glob listed in `pin` at loop start and before every exit. If any pinned file changes (or a new file matches a glob), the exit fails, `pin-changed` is logged, and the loop escalates and **pauses (exit code `4`)**. See `README.md` → *Guardrails* and `CONTEXT.md` → *Pinned*. |
| **What is the cost ceiling?** | The worst-case spend of a run, computed before it starts as the sum of every cap: each agent step's `budget.usd` × iterations that can reach it, plus **$0.25** per judge condition, plus any `call`ed routines' ceilings (loops with `limits.usd` cap at `limits.usd` + one round; branches take their dearest case; maps multiply by `max`). Shown by `graph validate` and before `graph run`; **`graph run` asks for confirmation above $5 or when unbounded** (`--yes` skips the confirmation). See `README.md` → *Cost ceiling*. |
| **How do I try a routine without spending money?** | Point the host at a fixture: `--claude-bin <lattice-repo>/src/node/fixtures/fake-agent.mjs` to `graph run` (with `--yes`). Override step outputs via the `FAKE_RESULT` env var. For `--harness agy`, use `--agy-bin <lattice-repo>/src/node/fixtures/fake-agy-agent.mjs`; for `--harness pi`, `--pi-bin <lattice-repo>/src/node/fixtures/fake-pi-agent.mjs`. |
| **Which inner harness, model and reasoning level?** | Each agent step may set `run.harness` (`claude`, `agy`, `pi`), `run.model` and `run.effort` (e.g. `graph set <file> <id> run.harness pi`, `--unset` to clear). `graph run` takes `--harness claude\|agy\|pi\|codex` (default `claude`), `--model <model>` and `--effort off\|minimal\|low\|medium\|high\|xhigh\|max` as run-level defaults for steps that don't set their own. Each step routes to its own host: `claude` and `agy` drop `off` and clamp `minimal` to `low`; `pi` and `agy` drop Claude aliases (`haiku`, `sonnet`, `opus`). Judges keep their own rules (run-level harness, judge model or `haiku`/run-level model, no run-level effort). The app's Toolbar sets the run-level defaults and the Inspector sets per-step choices, both fed by `GET /api/harnesses`. |
| **Where is a run's evidence stored?** | In `<project>/.lattice/runs/<id>/`: `routine.json` (snapshot as run), `log.jsonl` (append-only run log; the runner is its sole writer; ends with an `end` line carrying total `usd`), per-attempt `<step>/<n>/` (`instructions.md`, `prompt.md`, `manifest.json`, `result.json`, `transcript.jsonl`), and `judges/<n>/` for judge sessions. See `README.md` → *Editing a routine*. |
| **How does a person answer a question (approval or escalation)?** | (1) **In the app:** the question strip under the toolbar (**Approve**/**Reject**, or **Continue**/**Stop run**/**Pause run** with an optional note). (2) **On the terminal:** `y`/`n` for approvals, `y\|continue\|n\|stop [note]` for escalations (piped stdin works; closed stdin fails approvals and pauses escalations with exit `4`). (3) **Headless scripts/agents:** `graph run --yes --inbox` writes questions to `<runDir>/questions.jsonl` and reads matching replies from `<runDir>/answers.jsonl`. See `README.md` → *Answering from the CLI*. |
| **How do I add a block in the app?** | Point at a connection in the Design canvas and click the **+** that appears (or click the case **+** beside a branch case chip); or select a block and press **`/`** to add after it (at the end of a selected loop or map body, otherwise after the selected block). Type to filter the seven blocks, `Enter` adds, and **Undo** removes it. See `README.md` → *The app*. |
| **How do I work against a run on another machine?** | Remote environments: `graph env add <name> <url> [--token <secret>] [--ssh <target>]` registers another machine's `graph ui`, proxied under `/api/env/<id>/` (`graph env list`, `graph env ping <id>`, `graph env rm <id>`). Serve it there with `graph ui --host <ip> --token <secret> --allow-host <magicdns-name>`, and prefer `LATTICE_TOKEN` / `LATTICE_ALLOW_HOSTS` over `--token` so the secret stays out of shell history. See `README.md` → *Remote environments*. |
| **What are all the block and condition shapes?** | `README.md` → *Routine reference* (*Blocks*, *Conditions*, *Roles*) and [patterns.md](patterns.md). |
| **What do the domain terms mean?** | `CONTEXT.md` (Project, Routine, Block, Condition, Verdict, Citation, Manifest, Claimed vs Verified, Limit vs Budget, Pinned, Escalation, Question, Join, Scope). |
| **What does `settings: "isolated"` vs `"inherit"` do?** | `isolated` (default) keeps personal `~/.claude/CLAUDE.md` out while loading your plugins/hooks/MCP plus the role's skills and hooks. `inherit` lets `~/.claude/CLAUDE.md` in (and skips role skills/hooks). Judges always run in `--safe-mode` on Haiku by default, inspecting only what `inspects` allows. On `pi`, `--no-context-files` stops pi loading context files itself; Lattice still passes the project's `CLAUDE.md`/`AGENTS.md` in the step instructions, and a judge's default `haiku` is replaced by the run-level model. |

## 4. Referencing outputs and special fields

Steps declare outputs with `"out": ["field1", "field2"]` and read earlier outputs with `"in": ["stepId.field1"]` (or `"stepId"` for all of its outputs):

- **Earlier step output:** `"plan.files"`, `"work.done"`
- **Loop feedback** (why the previous round failed): `"<loopId>.feedback"` (available to steps inside the loop body)
- **Escalation answer:** `"<stepId>.answer"` (available to later steps)
- **Human step result:** `"<stepId>.approved"` (boolean)
- **Command step result:** `"<stepId>.code"` (exit status), `"<stepId>.output"` (stdout/stderr)
- **Parallel / map join results:** `"<id>.results"` (list) or `"<id>.result"` (winner for `first` / `best`). Never reference a step inside a `map` body from outside the map.
- **Best join condition:** reads `"candidate.<field>"` (e.g. `"candidate.words"`).
- **Child routine (`call`) outputs:** `"<callId>.<stepId>.<field>"`.

## 5. Common mistakes

- **Setting a turn cap:** Leave `budget.turns` unset. A turn is one model reply (pi counts one per batch of tool calls), and a cap kills the agent mid-task, often after it has finished but before the run checks its work. Cap spend with `usd` and time with `minutes`.
- **Unpinned test exits (`pin-tests` warning):** Always add `"pin": ["tests/**"]` (or the spec/rubric globs the exit reads) on any loop with a `tests` or `judge` exit.
- **Missing `limits.iterations` or `until`:** Every loop requires both `until` and `limits: { iterations: N }` (`N >= 1`). Add `limits.usd` so the cost ceiling stays bounded.
- **Forgetting `else` on a value `branch`:** A value not listed in `cases` fails the run. Always include `"else": [...]`. (A condition `branch` uses cases `"pass"` and `"fail"`.)
- **Concurrent writers (`parallel-writers` warning):** Two non-readonly agent steps in a `parallel` (or a `map` with `concurrency > 1`) share one working tree. Set `"readonly": true` on exploratory/review steps or set `"concurrency": 1`.
- **Missing `out` on `best` join candidates:** Every branch of a `parallel` or body of a `map` using `"join": { "best": ... }` must end in a `step` with non-empty `"out"`.
- **Trying to edit `.ts` routines:** `graph add/set/wrap/rm` only edit `.json` files. Start editable routines with `graph new <file.json>`.
- **Using deferred features:** `channels`, `workers`, `inspects: ["app"]`, and escalating to `{ "step": ... }` or `{ "routine": ... }` are rejected by the validator as `not-yet`. Escalate to `{ "person": "you" }` and inspect `["files"]` or `["transcript"]`.
- **Remembering that agents work in the project root:** Write prompts referring to project-relative paths (e.g. `README.md`, `haiku.txt`, `src/slugify.js`), and tell the agent the exact `outputs` JSON keys it must report.
