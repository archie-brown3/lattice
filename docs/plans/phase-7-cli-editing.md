# Phase 7: Editing Routines Through the CLI, Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking. In this repo the Lead dispatches each task to an agent in Herdr. Agents never commit: the Lead reviews each task and commits it.

**Status: Built and accepted 2026-12-06** (Tasks A-D at `fe72c6f`, `a568ee3`, `4d9274f`, `0c88b25`). **Acceptance run:** Haiku built `probe-built.json` from the brief through `gw` alone in 9 turns for $0.0064: new, add (loop with its step inline), set `pin` after the pin-tests warning, add the gate `--after fix`, then `show --json` and `validate` (exit 0); no refused edits; its other Bash calls only read. Earlier status: approved with Plain JSON format (2026-12-06); builds right after Phase 2, alongside the App Shell MVP. Open questions 1 and 2 were settled by Archie on 2026-12-06 (see ADR 0002): editable routines are **plain JSON** (`.gw/routines/*.json`), while `gw run` and `gw show` continue to load hand-written `.ts` files. `routine-file.ts` is dropped; `edit-file.ts` reads and writes `.json` directly. Projects are any folder holding `.gw/`, never assumed to be `process.cwd()`. **Reconciled against `main` at `43d1924`** (phase 2 and the `agy` host landed); Tasks B to D were rewritten for ADR 0002, and Task A is unchanged. Note: when Phase 6 lands next, `Place` gains `case?: string` for `branch` blocks and `FIELDS` gains `Routine.inputs`.

**Goal:** an agent can build a whole routine from natural language through the CLI, one edit at a time, with validator feedback after each edit:
- `gw new <file.json>` starts a routine file;
- `gw add`, `gw wrap`, `gw set` and `gw rm` edit it;
- `gw show <file>` lists its blocks, their ids and its issues;
- every command takes `--json`.

**Architecture:** The edit operations live in one pure module, `src/core/edit.ts`: `apply(routine, edit)` changes the data, and `tryEdit` validates the result and lists the errors the edit introduced. The canvas can call the same module later. An editable routine is a plain `.json` file holding a `Routine` (ADR 0002), so writing back is one `JSON.stringify`. A thin node module, `src/node/edit-file.ts`, reads the file, applies the edit, refuses it if it adds an error, and writes atomically. A `.ts` routine runs and shows, but edits refuse it. `gw.ts` only parses arguments. The validator gains a `shape` pass so malformed JSON from an agent gets a clear error instead of a crash.

**Tech Stack:** as in phases 1 and 2: Node 26 running `.ts` directly (types must erase), `node:test`, `oxlint`, `tsc -b && vite build`. Only `node:fs`, `node:path`, `node:url` and `node:util` (`parseArgs`). No routine-file parser: `JSON.parse` and `JSON.stringify`. No new dependencies.

**Spec:** the vault note `Projects/graph-wizard/Architecture — trial run.md`, read with `obsidian read path="Projects/graph-wizard/Architecture — trial run.md" vault=brain`. The relevant sections:
- Interfaces ("CLI: what agents use to design routines from natural language");
- Build order ("YAML routine files: TypeScript routines until agents need to write routines through the CLI");
- System design (no YAML; superseded for editable routines by `docs/adr/0002`: plain JSON);
- "Building blocks, typed first" (the `model.ts` every edit must produce).

Also read `CONTEXT.md`, `docs/adr/0001`, **`docs/adr/0002`** (plain JSON routines, git-optional projects, the HTTP API boundary), phase 1's open question 10 (Archie decided this is its own phase, sharing one design with canvas editing), and the vault note `research/synthesis/Pillar 3 — Routines as Code and CLI.md`, Requirements 7 to 9 and Design principles.

## The file format (ADR 0002)

An editable routine is `<project>/.gw/routines/<name>.json`: the `Routine` object as `JSON.stringify(routine, null, 2)` plus a final newline, and nothing else. It needs no wrapper, so it loads the same on any machine without this repo installed. Hand-written `.ts` routines, such as `.gw/routines/smoke.ts`, still run, validate and show (`editable: false`), and edits refuse them with the next step.

**Where the project is:** the folder holding the `.gw/` that the routine file sits under, found from the file's path. A routine at `/x/notes/.gw/routines/a.json` belongs to `/x/notes`, wherever `gw` runs from. A file outside any `.gw/` (test fixtures, for example) falls back to `process.cwd()`. Runs, roles and the role check all use that project, never the current directory.

**Ponytail cut** the TS wrapper (`export default <JSON> satisfies Routine`), its parser and renderer, and the relative `import type` path problem that came with it.

## Depends on phase 2 and later

The Lead reconciles these against `main` before dispatch. Each row says what this plan assumes and what to do if the code differs.

| # | Interface | Landed at `43d1924` | Used by | Action |
|---|---|---|---|---|
| Q1 | `validate(r: Routine): Issue[]` in `src/core/validate.ts`, `Issue = { level, at, rule, message }`, rules added inside the function | **Matches.** Phase 2's rules (`pin-tests`, `not-yet` for agent and routine targets and `inspects: ['app']`) are in | A, C | none |
| Q2 | The stored types in `model.ts` | **Matches.** Phase 2 added only `Answer`, `Citation` and `Verdict.inspects`/`citations`, none of them stored. `AgentRun` has no `harness` field: the harness is the `--harness claude\|agy` runtime switch | A | none; Task A's `FIELDS` table is complete |
| Q3 | `gw.ts` after phase 2 Task F | **Differs, in our favour:** `roleIssues(repo, r, home?)` is already exported, so Task D's extraction edit is gone. `EXIT` has `paused: 4`. `terminal()` gives `ask` and `answer`. The parse options add `harness`, `claude-bin` and `agy-bin`. **But** `const repo = process.cwd()` is still the project for `validate` and `run`, which ADR 0002 rules out | D | Task D adds `projectOf(file)` and uses it for `validate`, `run`, `show` and the edits |
| Q4 | `load(file)` in `gw.ts` | **Differs:** it already reads `.json` with `JSON.parse`, and `import()`s anything else | D | `gw show` reuses it unchanged |
| Q5 | Later phases adding stored fields | Phases 3 to 5 are deferred (CLAUDE.md build order). Phase 6 adds `Routine.inputs` and `Place.case` (status line) | A | unchanged: each adds its keys to `FIELDS` |
| Q6 | `README.md`, as phase 2 Task F left it | Landed | D | none |
| Q7 | `createExecutor` needs `{ repo, home, run, routine, host, ask, answer, harness, judgeUsd }`; `pickHost(harness, claudeBin?, agyBin?)` in `gw.ts` | New since the draft | D | Task D passes `projectOf(file)` as `repo` and leaves the rest alone |

## Global Constraints

- Everything in phase 1's and phase 2's Global Constraints still applies: no new dependencies, types that erase, a pure `src/core` (no `node:` imports), `CONTEXT.md` terms, and no test calling the real `claude`.
- **Main builds and passes after every task** (Lead, 2026-12-06, learned from phase 2 Task A). `npm test`, `npm run lint` and `npm run build` exit 0 after each task on its own. When a task changes an interface that later tasks consume, that same task makes the minimal compatibility edits (call-site updates, or stubs marked `// <task> replaces this`), and lists them in its **Files**. Every task in this plan is additive, so each lists "Compatibility edits: none" or names them.
- Small Haiku experiments (cents) need no sign-off (Lead, 2026-12-06).
- Editable routines are plain `.json` files; `.ts` routines are run- and show-only (ADR 0002). No YAML.
- A project is the folder holding the routine's `.gw/`, git optional; nothing assumes `process.cwd()` or a git repo (ADR 0002).
- "One validator for every editor: the canvas, the CLI and agents get the same errors in the same words" (`validate.ts` header). Edits use `validate`, never a second rule set.
- Agent-facing output: "non-interactive JSON output and labelled exit codes … Error messages should state the next step" (Pillar 3, Requirement 8). Every refusal message names what to run or change next.
- "One way to do each thing in the file format, so agent output is predictable" (Pillar 3, Design principles): blocks go in as JSON, one form only.
- An edit writes the whole file or nothing: write a temp file in the same folder, then rename it over the original.

## Review Focus

Each of these is pinned to a test in the task that owns it.

1. **An agent sends a malformed block** (no `run`, an unknown `kind`, `body` as an object, a condition with no `kind`). Expected: the edit is refused with a `shape` error naming the block and the field, the file is unchanged, and `validate` never throws. Pinned in Task A: `malformed blocks give shape errors, never a throw`. Pinned in Task D: `a malformed block is refused and the file is unchanged`.
2. **An edit is aimed at a `.ts` routine** (like `.gw/routines/smoke.ts`). Expected: refused, the file byte-for-byte unchanged, and the message names `gw new <name>.json`; `gw show` still reads it, with `editable: false`. Pinned in Task C: `a .ts routine is refused untouched`. Pinned in Task D: `edits refuse a .ts routine and show still reads it`.
3. **An edit would leave the routine broken**, such as renaming a step another step reads, or adding a `branch` block (not yet runnable). Expected: refused, listing the introduced errors; `--force` writes it anyway, but never past a `shape` error. Pinned in Task C: `an edit that introduces an error is refused unless forced` and `force never writes a shape error`.
4. **A prompt with quotes and newlines**, which shell quoting mangles. Expected: the block can be piped on stdin with `-`, and round-trips exactly. Pinned in Task D: `a block read from stdin keeps quotes and newlines`.
5. **A routine in a project folder that isn't the current directory** (and isn't a git repo). Expected: `gw validate` finds that project's roles, and `gw run` writes its run folder under that project's `.gw/runs/`, never under the cwd. Pinned in Task D: `a routine in another project uses that project, not the cwd`.

## Domain model changes (proposed, for the Lead to apply in Task B's commit)

```markdown
**Edit**:
One change to a routine file, made through the CLI or the canvas: add, wrap, set or remove. An edit never adds a validator error unless it is forced, and it applies from the next run.
_Avoid_: patch, mutation, change (too general)
```

A **Proposal** stays what `CONTEXT.md` says: a suggested change waiting for approval. Phase 5 can carry a proposal's change as a list of edits (see open question 3).

## File structure

| File | Task | Responsibility |
|---|---|---|
| `src/core/shape.ts` (create), `src/core/shape.test.ts` (create), `src/core/validate.ts` (one call) | A | Structural checks on untyped routine data: required fields, known kinds, known keys |
| `src/core/edit.ts` (create), `src/core/edit.test.ts` (create) | B | `apply(routine, edit)` |
| `src/core/edit.ts` (add `tryEdit`), `src/node/edit-file.ts` (create), `src/node/edit-file.test.ts` (create) | C | Validate an edit, refuse new errors, read and atomically write `.json`, a new file |
| `src/node/gw.ts`, `src/node/gw.test.ts`, `README.md`, `.gw/routines/build-probe.md` (create) | D | `projectOf(file)`; the `new`, `show`, `add`, `wrap`, `set` and `rm` commands; usage; the README; the acceptance brief |

**Order:** A and B run in parallel, each in its own worktree at `~/dev/worktrees/graph-wizard-prototype/<task>` (no shared files). Then C, then D. Phase 2 Task F has landed, so nothing else gates D.

---

### Task A: The shape check in the validator (worktree)

**Skills:** mattpocock-skills:tdd, superpowers:using-git-worktrees, codebase-design, superpowers:verification-before-completion, ponytail

**Files:**
- Create: `src/core/shape.ts`, `src/core/shape.test.ts`.
- Modify: `src/core/validate.ts`, adding one early return at the top of `validate`.
- Compatibility edits: none. `validate`'s signature is unchanged, and the required fields below are exactly those whose absence would crash `validate` today, so existing fixtures cast with `as unknown as Routine` (for example in `core.test.ts`, a loop with no `until`) still reach their rules.

**Interfaces:**
- Consumes: `Issue` from `validate.ts`; the types in `model.ts`.
- Produces:
  ```ts
  // src/core/shape.ts
  /** Structural problems in routine data that came from outside the type system (JSON from an agent, a hand edit).
   *  Errors use rule 'shape'; unknown keys are warnings with rule 'unknown-field'. Never throws. */
  export function shapeIssues(r: unknown): Issue[]
  export const FIELDS: Record<string, string[]>   // the known keys per kind; later phases add theirs here
  ```
  In `validate`: `const shape = shapeIssues(r); if (shape.some((i) => i.level === 'error')) return shape` comes first. Otherwise the `unknown-field` warnings are added to the issues returned.

**What it checks.** `at` is the block's id when it is a non-empty string, otherwise its path from the routine, such as `blocks.2` or `blocks.0.body.1`. Messages name the field and what it must be: `step "build": run.kind must be one of agent, command, human`.

| Where | Required (error `shape` when missing or of the wrong kind) | Known keys (any other key: warning `unknown-field`) |
|---|---|---|
| routine | `name` string; `trigger` object whose `kind` is `manual`, `cron` or `event`; `blocks` array | `name, trigger, global, channels, escalation, blocks` |
| every block | an object; `id` string; `kind` one of the seven | `id, title, kind` plus its kind's keys |
| `step` | `run` object whose `kind` is `agent` (needs `role` string), `command` (needs `command` string) or `human` (needs `who` and `ask` strings); `in` and `out`, when present, arrays | `run, in, out`; agent run: `kind, role, prompt, model, effort, context, session, budget, settings, readonly, workers`; command: `kind, command`; human: `kind, who, ask` |
| `loop` | `body` array; `until`, when present, a condition; `limits`, when present, an object | `body, until, checkAfter, limits, onLimit, pin, backpressure` |
| `gate` | `pass` a condition | `pass, onFail` |
| `parallel` | `branches` an array of arrays | `branches, join` |
| `branch` | `cases` an object of arrays; `else`, when present, an array | `on, cases, else` |
| `map` | `body` array | `over, as, body, max, concurrency, join` |
| `call` | `routine` string | `routine, with` |
| condition | an object whose `kind` is one of `tests` (needs `command`), `check` (`ref`, `op`, `value`), `judge` (`criteria` and `inspects` arrays), `iterations` (`n`), `approval` (`who`), `all` or `any` (`of`, an array of conditions, checked recursively) | each kind's fields from `model.ts`, plus `label` |

Children are checked recursively: `body`, every `branches` list, every `cases` list and `else`. A condition string in `branch.on` is allowed. Scalar types beyond the table (for example `budget.usd` being a number) are not checked: the existing rules and the cost ceiling already cover the ones that matter.

- [ ] **Step 1: Write the failing tests** in `src/core/shape.test.ts`:
  ```ts
  test('malformed blocks give shape errors, never a throw')    // each of: step without run; kind 'stp'; loop body {}; gate pass {}; parallel branches [{}]; blocks 'x'; null block
                                                               //   → validate(r as unknown as Routine) does not throw, and every error it returns has rule `shape`
  test('the error names the block and the field')              // step id 'build' with run {kind:'agent'} → at 'build', message /run.role/
  test('a block with no id is located by its path')            // blocks[0].body[1] = {kind:'step'} → at 'blocks.0.body.1'
  test('an unknown key warns and the rest still validates')    // agent run with 'budjet' → warning unknown-field at the step, and loop rules still run (a loop-limit error still appears)
  test('conditions nested in all and any are checked')          // until all(tests('t'), {kind:'nope'}) → shape error at the loop, message /until.of.1.kind/
  test('the shipped examples and fixtures have no shape issues')// effectMigration, featureFactory → shapeIssues deepEquals []
  ```
- [ ] **Step 2: Run `node --test src/core/shape.test.ts`.** Expected: it fails, because `shape.ts` does not exist.
- [ ] **Step 3: Implement `shapeIssues`** with a recursive function per block, per run and per condition. Add the early return to `validate`.
- [ ] **Step 4: Verify.** `npm test` (every existing `core.test.ts` test still passes unchanged), `npm run lint` and `npm run build` exit 0.
- [ ] **Step 5: Report to the Lead** with the worktree path.

### Task B: Edit operations (worktree)

**Skills:** mattpocock-skills:tdd, superpowers:using-git-worktrees, codebase-design, superpowers:verification-before-completion, ponytail

**Files:**
- Create: `src/core/edit.ts`, `src/core/edit.test.ts`.
- Compatibility edits: none (new modules only).

**Interfaces:**
- Consumes: `Routine`, `Block`, `Loop`, `Parallel` from `model.ts`.
- Produces:
  ```ts
  // src/core/edit.ts
  /** Where a new block goes. At most one of in, after and before; none means the end of the routine's blocks. */
  export type Place = { in?: string; branch?: number; after?: string; before?: string }
  /** The routine itself, for `set`. Ids must start with a letter or digit, so this can't clash with one. */
  export const ROUTINE = '@routine'
  export type Edit =
    | { op: 'add'; block: Block; at?: Place }
    | { op: 'wrap'; ids: string[]; into: Block }                 // into: a loop or parallel without body/branches
    | { op: 'set'; target: string; path: string; value?: unknown } // value undefined: delete the field
    | { op: 'rm'; id: string }
  /** Returns a changed copy; never mutates r. Throws Error with a message that names the next step. */
  export function apply(r: Routine, e: Edit): Routine
  ```

**Behaviour of `apply`.** All lookups by id search every child list: loop and map `body`, each parallel branch, each branch case and `else`. Error messages, verbatim except for the values in angle brackets:

| Op | Does | Refuses with |
|---|---|---|
| `add` | Inserts `block` at the place. `in: <loop or map>` appends to its body. `in: <parallel>` with `branch: n` appends to branch `n`, where `n === branches.length` makes a new branch. `after` and `before` insert next to a sibling, in that sibling's list | `no block "<id>"; run gw show <file> to list ids` · `"<id>" is a <kind>; only loop, map and parallel hold blocks` · `"<id>" is a parallel: add --branch <0..n>, where n makes a new branch` · `use one of --in, --after and --before` · `the block must be a JSON object with a kind and an id` |
| `wrap` | Replaces the named blocks with `into`, holding them in document order: a loop gets them as its `body`, a parallel gets one branch per block | `no block "<id>"; …` (as above) · `"<a>" and "<b>" are not side by side in the same list; wrap only neighbours` · `only a loop or a parallel can wrap blocks` · `leave out body and branches: wrap fills them with the blocks it wraps` |
| `set` | Walks the dotted `path` from the block (or the routine for `@routine`). Numeric segments index arrays. Missing objects along the way are created. `value === undefined` deletes the last key | `no block "<id>"; …` · `"<path>" changes structure; use gw add, wrap or rm` (first segment `kind`, `body`, `branches`, `cases` or `else`, or `blocks` on `@routine`) · `"<segment>" in "<path>" is not an object` |
| `rm` | Removes the block and everything inside it. A parallel branch left empty is removed | `no block "<id>"; …` |

`apply` does not check ids are unique, references resolve, or the block is well formed: `validate` does that (Task C).

- [ ] **Step 1: Write the failing tests** in `src/core/edit.test.ts` (fixtures are small routines built inline):
  ```ts
  test('add appends to the routine, a loop, or a parallel branch')    // three applies; ids land where expected; n === branches.length makes a new branch
  test('add after and before place next to a sibling inside a loop')
  test('add refuses a bad place with the next step')                   // unknown id /run gw show/; a step as --in /only loop, map and parallel/; parallel without branch /--branch/
  test('wrap puts neighbours in a loop body, in document order')       // ids given as ['b','a'] → body [a, b]
  test('wrap into a parallel makes one branch per block')
  test('wrap refuses blocks that are not neighbours')                  // a and c with b between; a at the root and x inside a loop
  test('set writes a nested path, creating objects on the way')        // set build run.budget.usd 0.5 on a step with no budget
  test('set with no value deletes the field')
  test('set on @routine changes the trigger')
  test('set refuses structural paths')                                 // 'body', 'kind', '@routine blocks' → /use gw add, wrap or rm/
  test('rm removes a block and drops an emptied parallel branch')
  test('apply never mutates its input')                                // deepEqual(before, structuredClone(before)) after each op
  ```
- [ ] **Step 2: Run `node --test src/core/edit.test.ts`.** Expected: it fails.
- [ ] **Step 3: Implement** `apply` on a `structuredClone` of the routine, with one private `locate(r, id): { list: Block[]; index: number; owner?: Block }` used by every op.
- [ ] **Step 4: Verify.** `npm test`, `npm run lint` and `npm run build` exit 0.
- [ ] **Step 5: Report to the Lead** with the worktree path.

### Task C: Checked edits and the atomic write

**Skills:** mattpocock-skills:tdd, codebase-design, superpowers:verification-before-completion, ponytail

**Files:**
- Modify: `src/core/edit.ts` (add `tryEdit`), `src/core/edit.test.ts`.
- Create: `src/node/edit-file.ts`, `src/node/edit-file.test.ts`.
- Compatibility edits: none (additive).

**Interfaces:**
- Consumes: Task A's `validate` with the shape pass; Task B's `apply` and `Edit`.
- Produces:
  ```ts
  // src/core/edit.ts (pure, for the CLI now and the canvas later)
  /** apply, then validate. introduced: errors present after the edit and not before, matched on rule, at and message. Throws what apply throws. */
  export function tryEdit(r: Routine, e: Edit): { routine: Routine; issues: Issue[]; introduced: Issue[] }

  // src/node/edit-file.ts
  export type EditOutcome = { written: boolean; ok: boolean; issues: Issue[]; introduced: Issue[]; error?: string }
  /** Reads the .json, edits, validates, writes atomically. Refuses (written: false, file untouched) when the file isn't an editable .json routine,
   *  the edit can't apply, or it introduces an error. force writes past introduced errors, but never past a 'shape' error. */
  export function editFile(file: string, e: Edit, o?: { force?: boolean }): EditOutcome
  /** Writes { name, trigger: { kind: 'manual' }, blocks: [] }. Refuses when the file exists or doesn't end in .json. name defaults to the basename without .json. */
  export function newFile(file: string, name?: string): EditOutcome
  /** Whether edits accept this file: a .json whose text parses to an object. */
  export function editable(file: string): boolean
  ```
  `ok` is true when `issues` has no error. On refusal, `error` holds the reason, verbatim except for the values in angle brackets:
- a `.ts` (or any non-`.json`) file: `<file> is not a .json routine: gw runs and shows it, but edits only .json routines. Start one with gw new <name>.json`;
- text that isn't JSON: `<file> is not valid JSON (<JSON.parse message>); fix it by hand or start again with gw new`;
- apply's message;
- `the edit adds <n> error(s); fix them in the same edit, or pass --force`.

**Behaviour:**
- The text written is `JSON.stringify(routine, null, 2) + '\n'`, to `<file>.gw-<pid>.tmp` in the same folder, then `renameSync`'d over `file`.
- `newFile` creates missing folders, so `gw new notes/.gw/routines/a.json` works in a fresh folder.

- [ ] **Step 1: Write the failing tests:**
  ```ts
  // src/core/edit.test.ts
  test('tryEdit lists only the errors the edit introduced')        // routine already has an unknown-ref error; add a branch block → introduced is only the not-yet error
  // src/node/edit-file.test.ts (temp dirs)
  test('an edit that introduces an error is refused unless forced')// set build id 'b2' while 'gate' reads build.ok → written false, introduced has unknown-ref; with force → written true
  test('force never writes a shape error')                         // add {kind:'step', id:'x'} with force → written false, error /shape|run/
  test('a refused edit leaves the file byte-for-byte unchanged')
  test('a written edit is pretty JSON and leaves no temp file')   // text === JSON.stringify(r, null, 2)+'\n'; readdir has no .tmp
  test('a .ts routine is refused untouched')                       // copy .gw/routines/smoke.ts → written false, error /not a .json routine/ and /gw new/; bytes equal
  test('invalid JSON is refused with the parse message')
  test('newFile writes an editable empty routine and refuses to overwrite or a non-.json name')
  ```
- [ ] **Step 2: Run `node --test src/core/edit.test.ts src/node/edit-file.test.ts`.** Expected: the new tests fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Verify.** `npm test`, `npm run lint` and `npm run build` exit 0.
- [ ] **Step 5: Report to the Lead.**

### Task D: The editing commands, the README and the acceptance brief

**Skills:** mattpocock-skills:tdd, codebase-design, superpowers:verification-before-completion, ponytail

**Files:**
- Modify: `src/node/gw.ts`, `src/node/gw.test.ts`, `README.md`.
- Create: `.gw/routines/build-probe.md` (the acceptance brief below).
- Compatibility edits: `validate` and `run` switch from `process.cwd()` to `projectOf(file)` for `repo` (Q3). Their arguments, output and exit codes are unchanged, and for a file outside any `.gw/`, `projectOf` returns the cwd, so the existing tests and fixtures behave as before.

**Interfaces:**
- Consumes: Task C's `editFile`, `newFile`, `editable` and `EditOutcome`; Task B's `Edit`, `Place` and `ROUTINE`; `gw.ts` as landed (`load`, `EXIT`, `roleIssues`, `pickHost`, `terminal`; Q3, Q4, Q7).
- Produces:
  ```ts
  /** The project a routine belongs to: the folder holding the .gw/ the file sits under; process.cwd() when it sits under none. */
  export function projectOf(file: string): string
  ```
  Plus the commands.

**Commands** (`USAGE` lists them exactly like this, followed by the line `Block and field shapes: <absolute path to src/core/model.ts>`):
```
gw new <file.json> [--name <name>] [--json]
gw show <file> [--json]
gw add <file> <block-json | -> [--in <id> [--branch <n>] | --after <id> | --before <id>] [--force] [--json]
gw wrap <file> <id,id,...> <block-json | -> [--force] [--json]
gw set <file> <id | @routine> <path> [<value> | -] [--unset] [--force] [--json]
gw rm <file> <id> [--force] [--json]
```
- `-` reads the JSON (or the value) from stdin.
- **`set` values** are parsed as JSON. Text that doesn't parse is taken as a string, so `gw set f build run.prompt Fix the tests` works. Words after `<path>` are joined with spaces. `--unset` deletes the field, and a value given with it is an error.
- **`--branch`** must be a non-negative integer.
- **Edit commands** print, without `--json`: `wrote <file>` or `refused: <error>`, then one line per issue, `<level> <rule> at <at>: <message>` (the same as `validate`). With `--json` they print the `EditOutcome`. Exit 0 when written, 1 when refused or on a usage error.
- **`gw show`** loads the file with `load` (so `.ts` routines work too), then validates it, including `roleIssues(projectOf(file), routine)`. Without `--json`, it prints the tree, one block per line, `<two spaces per depth><kind> <id>`, plus ` — <title>` when there is one. Each parallel branch is a line `<indent>  [<n>]` above its blocks. The issues follow. With `--json`: `{ ok, editable, issues, routine }`, where `editable` is Task C's `editable(file)`. Exit 0 when loaded, 1 when it can't load.

- [ ] **Step 1: Write the failing tests** in `src/node/gw.test.ts`, each running `gw` as a real process in a temp repo, as the existing tests do:
  ```ts
  test('an agent can build a runnable loop with new, add and set')    // new .gw/routines/r.json → add loop {until check work.done == true, limits {iterations:2}} → add step --in loop → set work run.budget.usd 0.1
                                                                      //   → each --json has written true; gw validate exits 0; gw run with the fake and FAKE_RESULT {status:"done",summary:"no",outputs:{done:false}} (as the existing limit-loop test sets it) exits 2
  test('show lists every block id and says the file is editable')     // --json: editable true, routine.blocks[0].body[0].id 'work'; text has '  step work'
  test('a malformed block is refused and the file is unchanged')      // add '{"kind":"step","id":"x"}' → exit 1, introduced/issues has rule shape; file bytes equal
  test('edits refuse a .ts routine and show still reads it')          // copy .gw/routines/smoke.ts in → add exits 1 /gw new/; show --json editable false, exit 0
  test('a block read from stdin keeps quotes and newlines')           // add f - with input {"kind":"step","id":"s","run":{"kind":"agent","role":"example","prompt":"it's \"x\"\nnext"}} → show --json prompt deepEquals
  test('a routine in another project uses that project, not the cwd') // temp folder P (no .git) with .gw/roles/example.md; gw new P/.gw/routines/r.json, add a step with role example;
                                                                      //   run gw from a different cwd → validate exits 0 (role found in P); run with the fake → P/.gw/runs/<id>/log.jsonl exists, cwd has no .gw/runs
  test('projectOf finds the folder above .gw, else the cwd')         // unit: '/a/b/.gw/routines/x.json' → '/a/b'; 'src/node/fixtures/one-step.ts' → process.cwd()
  test('wrap and rm through the CLI')                                 // add a, add b, wrap a,b into a loop → show nests them; rm the loop → blocks []
  test('set takes plain words as a string and --unset deletes')
  ```
- [ ] **Step 2: Run `node --test src/node/gw.test.ts`.** Expected: the new tests fail, and the phase 1 and 2 tests still pass.
- [ ] **Step 3: Implement.** `main` dispatches on the command: `validate` and `run` as before; `new`, `show` and the edits go to small functions. Extend `parseArgs` options with `in`, `after`, `before`, `branch`, `name` (strings), `force` and `unset` (booleans).
- [ ] **Step 4: Update `README.md`.** In "Current state", the CLI row lists the new commands. Add a section "Editing a routine" with the six usage lines, the file form (a plain `.json` `Routine` under `<project>/.gw/routines/`; `.ts` routines run but aren't edited), how the project is found, the refuse-unless-forced rule, and one worked example: the three commands from the first test.
- [ ] **Step 5: Write `.gw/routines/build-probe.md`,** the acceptance brief (below).
- [ ] **Step 6: Verify.** `npm test`, `npm run lint` and `npm run build` exit 0.
- [ ] **Step 7: Report to the Lead.**

---

## Phase acceptance test (one small Haiku run; no sign-off needed)

An agent builds a routine from a natural-language brief using only the CLI. It runs on Haiku, with a budget of 30 turns and $0.30.

1. `.gw/routines/build-probe.md` holds the brief: "Using only `npm run gw --` commands (run it with no arguments for usage), build `.gw/routines/probe-built.json`, a routine named probe-built: a loop `fix`, at most 3 iterations and $0.50, that exits when `node --test probe/` passes. Inside it, an agent step `build` with role `example`, model `haiku` and a budget of $0.10 and 4 turns, whose prompt is 'Make the tests in probe/ pass.' After the loop, a gate `review` that needs approval from `@archie`. Run `gw show` after every edit and fix any error it reports. Do not write the file any other way."
2. Run it from the repo root: `claude -p "$(cat .gw/routines/build-probe.md)" --model haiku --safe-mode --max-turns 30 --max-budget-usd 0.30 --allowedTools "Bash(npm run gw:*)" --output-format stream-json --verbose > /tmp/build-probe.jsonl`. Check the flag names against `claude --help` first; `--max-turns` is accepted though `--help` omits it (CLAUDE.md).
3. Check:
   - [ ] `npm run gw -- validate .gw/routines/probe-built.json` exits 0 (warnings allowed).
   - [ ] `npm run gw -- show .gw/routines/probe-built.json --json` shows `editable: true`, a loop `fix` holding a step `build`, and a gate `review` after it, with the brief's limits, budget and conditions.
   - [ ] The transcript shows only `npm run gw` commands writing the file (no `Write` or `Edit` tool use on it), and at least one `gw show` between edits.
   - [ ] `npm run gw -- run .gw/routines/probe-built.json --yes --json --claude-bin src/node/fixtures/fake-agent.mjs < /dev/null` gets past validation and the cost ceiling (it ends at the approval gate or a limit, not with a load or validation error).
4. Record the run's spend, the number of edits, any refused edits and their messages in this plan's status line. A refused edit the agent then fixed is a pass; it is the feedback loop working.

## Decisions settled in this plan (default, review)

1. **Edits refuse new errors.** An edit that would add a validator error is refused, and the file is unchanged; `--force` writes it anyway, except a `shape` error. The file is then valid after every step, and each error arrives with the edit that caused it. A rename that breaks references needs `--force` and then a fix of the references, or a `rm` and `add`. Writing every edit and only reporting was the alternative; it lets broken files reach the canvas and `gw run`.
2. **Blocks go in as JSON**, one form, with stdin for anything shell quoting would mangle. Per-field flags (`--role`, `--prompt`, …) would double the surface and drift from `model.ts`.
3. **Blocks are addressed by id**, which the validator already keeps unique and folder-safe. The routine itself is `@routine`, which no id can be (ids start with a letter or digit).
4. **Unknown keys warn, they don't error,** so a phase that adds a field and forgets `FIELDS` breaks nothing, while a typo like `budjet` still shows in `gw show`.
5. **`rm` is in, though not in Archie's list.** An agent building from natural language will add something wrong, and without `rm` it can't undo it.
6. **Roles stay markdown files an agent writes with its own file tools.** `gw show` and `gw validate` report a missing role (phase 2's `role-missing`), but an edit doesn't refuse one, so a routine can be built before its roles are written.

## Decisions (approved 2026-12-06; were open questions)

1. **The file format — Decided: Plain JSON (`.gw/routines/*.json`)** (ADR 0002). Works identically across any project folder, Mac or VPS, and deletes the TS-wrapper parser (`routine-file.ts`) from Task B. Hand-written `.ts` routines (like `.gw/routines/smoke.ts`) remain loadable by `gw run` and `gw show` (`editable: false`), while `gw new/add/wrap/set/rm` and the App Shell edit `.json` routines directly.
2. **App Shell & write-back — Decided: Option A (thin local HTTP JSON API)** (ADR 0002). Built right alongside CLI editing: Vite middleware / `gw ui` exposes `/api/projects/...` directly off disk (no persistent daemon yet, so a cloud/VPS daemon can implement the same HTTP contract later). The App Shell MVP includes Projects, Routines Design view, Runs history/live view, Start/Stop/Approve/Escalate controls, progressive-disclosure Node Inspector, and a minimal in-app NL prompt bar backed by `gw`. Direct visual node editing layers on top of `tryEdit` + `editFile` (with a base hash) after Phase 6.
3. **Proposals as edits (Phase 5, deferred):** remains the planned hook when Phase 5 is revisited.

**Cut by ponytail:**
- the TS wrapper format, AST rewriting of arbitrary TypeScript, and JSON sidecars (ADR 0002);
- `gw fmt` to convert `.ts` routines to `.json` (they're probes; rewrite by hand if needed);
- `unwrap` and `move` (`rm` plus `add` covers both);
- automatic reference renaming on an id change (`--force` plus `set` covers it);
- per-field flags on `add`;
- a `gw role` command (roles are markdown an agent writes directly);
- scalar type checks in `shape` beyond the required fields (the existing rules and the cost ceiling catch the ones that matter);
- concurrency control on CLI edits (atomic rename prevents torn files; lost updates between two simultaneous editors wait for open question 2's base hash).
