# Phase 1: A Loop That Really Runs, Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking. In this repo the Lead dispatches each task to an agent in Herdr. Agents never commit: the Lead reviews each task and commits it.

**Status: Done, 2026-12-06.** Accepted on real Haiku runs (git-ignored, under `.gw/runs/`):
- `2026-12-06T14-22-31-200Z-6a89` (smoke): two attempts, each with instructions, manifest, result and transcript; the loop stopped flagged at its iteration limit; the log ends `exit limit`, `end limit`; about $0.006.
- `2026-12-06T14-33-11-589Z-3178` (isolation probe): watched live on the canvas with `?run=` mid-session, then at its end.
- Finding: `isolated` (`--setting-sources project,local --strict-mcp-config`) does **not** keep the user's `~/.claude/CLAUDE.md` out; run `2026-12-06T14-33-40-748Z-4173` quoted a tool name only that file contains. `claude -p --safe-mode` drops both the user's and the repo's `CLAUDE.md` and keeps the login. Phase 2's isolation uses it.

**Goal:** `gw run <routine.ts>` runs a routine whose agent steps are real headless Claude Code sessions. It writes a run folder, stays within its budgets and limits, and shows the run live on the canvas.

**Architecture:** One Node process per run. Files are the database, and there are no new dependencies. The pure core in `src/core` (model, validator, conditions, runner) reaches the outside only through the `Executor` type in `run.ts`. A new I/O shell in `src/node` supplies that executor: the run folder, the Claude Code host, the executor and the `gw` CLI. The canvas only reads the run's files.

**Tech Stack:** TypeScript run directly by Node 26 (types must erase). Tests use `node:test` and `node:assert/strict`. Lint is `oxlint`. The build is `tsc -b && vite build`. Only `node:child_process`, `fs`, `readline` and `util.parseArgs` are used, plus the existing Vite dev server, React 19 and `@xyflow/react` 13.

**Spec:** the vault note `Projects/graph-wizard/Architecture — trial run.md` (read with `obsidian read path="Projects/graph-wizard/Architecture — trial run.md" vault=brain`). That means v3, its System design, and **"Building blocks, typed first (agreed 2026-12-06)"**, whose `model.ts` is the target. Also read `CLAUDE.md`, `CONTEXT.md` and `docs/adr/0001`.

## Global Constraints

- No new dependencies. Any library proposal goes to Archie first: it needs 5,000+ stars or 1M+ weekly downloads, a recognised maintainer, a commit in the last 3 months and an OSI licence.
- Types must erase (`erasableSyntaxOnly`): unions over enums, no namespaces, no parameter properties.
- `src/core` stays pure: no `node:` imports. Everything outside reaches it through `Executor`.
- The runner is the only writer of `log.jsonl`. "The runner reads results, never terminal text" (`CONTEXT.md`, Result).
- "Hitting a limit is flagged, never reported as done" (`CONTEXT.md`, Limit).
- No test runs the real `claude`. A paid `claude -p` run needs the Lead's go-ahead.
- Use `CONTEXT.md` terms in code, comments and messages: routine, block, step, run, runner, run log, result, verdict, manifest, inner harness, session, attempt, limit, budget.
- Every task ends green on `npm test`, `npm run lint` and `npm run build`.

## Review Focus

These are inputs that no happy-path test covers. Each one has its test pinned in the owning task.

1. **Claude Code is missing or not logged in.** The step should fail with Claude's own error text, not crash `gw`. Pinned in Task C: `a missing binary ends as error, not a throw`.
2. **The agent writes a malformed `result.json`** (wrong `status`, `outputs` not an object, invalid JSON). The step should fail with a reason naming the step, the attempt and the problem. Pinned in Task E: `a malformed result fails with a named reason`.
3. **A step id containing `/` or `..`.** The run's files must never be written outside its folder. Pinned in Task A: `ids must be safe folder names`.
4. **`session: 'resume'` when the previous attempt never got a session** (it died before init). The executor should start fresh instead of resuming nothing. Pinned in Task E: `resume falls back to start when there is no earlier session`.
5. **A context source that prints megabytes, with no `maxTokens` set.** It should be cut to a default cap, with the cut recorded, never sent whole. Pinned in Task E: `context is cut to the default cap when maxTokens is unset`.

## Domain model changes (proposed, for the Lead to apply in Task A's commit)

The plan uses two terms that `CONTEXT.md` lacks. Proposed entries, in its format:

```markdown
**Cost ceiling**:
The worst-case spend of a run, computed before it starts as the sum of every cap: each step's budget times the iterations that can reach it.
_Avoid_: estimate, forecast

**Global layer**:
Instructions and context a routine adds to every agent step after its role.
_Avoid_: system prompt, preamble
```

## File structure

| File | Task | Responsibility |
|---|---|---|
| `src/core/model.ts` | A | The v3 vocabulary, typed in full (the agreed draft, verbatim) |
| `src/core/{conditions,validate,run,walk,factory,examples}.ts`, `core.test.ts` | A | Renames; the `not-yet` and `id-format` rules; `attempt` events; loop-scoped `usd` |
| `tsconfig.app.json`, `tsconfig.node.json`, `package.json` (scripts), `.gitignore` | A | Node types for `src/node`; test path pattern; the `gw` script; ignore `.gw/runs/` |
| `src/node/run-folder.ts` (+ test) | B | Run id, `routine.json`, the one appender for `log.jsonl`, attempt folders |
| `src/node/host-claude.ts` (+ test), `src/node/fixtures/fake-claude.mjs` | C | Every `claude -p` flag, the stream-json parse, the transcript, the minute budget |
| `src/live.ts` (+ test), `src/App.tsx`, `src/node/fixtures/grow-log.mjs` | D | The canvas reads `?run=<id>` from the run log |
| `src/node/executor.ts` (+ test), `.gw/roles/example.md` | E | Roles, context assembly, attempts, sessions, results, manifests, effects |
| `src/core/ceiling.ts`, `src/node/gw.ts` (+ tests), `src/node/fixtures/{one-step,limit-loop}.ts`, `.gw/routines/smoke.ts`, `README.md` | F | The CLI, the cost ceiling, terminal approvals, the README |

**Order:** A runs first and alone. Then B, C and D run in parallel, each in its own worktree at `~/dev/worktrees/graph-wizard-prototype/<task>`. Then E, then F. No two tasks write the same file.

---

### Task A: The core model to v3, with the renames

**Skills:** mattpocock-skills:tdd, codebase-design, superpowers:verification-before-completion, ponytail

**Files:**
- Modify: `src/core/model.ts`, which becomes the agreed draft verbatim
- Modify: `src/core/conditions.ts`, `validate.ts`, `run.ts`, `walk.ts`, `factory.ts`, `examples.ts`, `core.test.ts`
- Modify, only where a rename forces it: `src/demo.ts`, `src/graph.ts`, `src/nodes.tsx`
- Modify: `tsconfig.app.json` (add `"exclude": ["src/**/*.test.ts", "src/node"]`), `tsconfig.node.json` (add `"src/node"` to `include`), `package.json` (`"test": "node --test \"src/**/*.test.ts\""`, `"gw": "node src/node/gw.ts"`), `.gitignore` (`.gw/runs/`)

**Interfaces:**
- Consumes: nothing new.
- Produces:
  - Every type in the agreed `model.ts`: `Routine`, `Block` (all seven kinds), `AgentRun`, `Budget`, `Limits`, `Context`, `Source`, `Join`, `Escalation`, `Result`, `Role`, and `RunState` including `paused`.
  - `iterations(n, label?)` in place of `turns`, and `judge(criteria, inspects, sees?, threshold?, label?)`.
  - In `run.ts`:
    ```ts
    export type Attempt = { n: number; session?: string; usd: number; dir: string; ended: string; status?: Result['status'] }
    // Executor.step may now return { output?, usd?, attempt?: Attempt }
    export type RunEvent = … | { type: 'attempt'; step: string; attempt: Attempt }
    ```

**Renames:**

| From | To |
|---|---|
| `runner` and `skill` | `role` |
| `context: 'fresh' \| 'carry'` | `session: 'fresh' \| 'resume'` |
| `turns` | `iterations` |
| judges | gain `inspects` (the examples use `['files']`) |
| gate `onFail: 'fail'` | `'stop'` |

`walk.children` returns `[]` for `branch`, `map` and `call`: they are rejected, so nothing walks into them yet.

- [ ] **Step 1: Apply the renames to `core.test.ts` alone, then run `npm test`.** Expected: it fails on type-level names such as `iterations` and `'stop'`, because the code is not renamed yet.
- [ ] **Step 2: Paste the agreed `model.ts` and apply the renames through the files listed above.** Run `npm test`. Expected: the 13 existing tests pass.
- [ ] **Step 3: Write the failing tests:**
  ```ts
  test('blocks phase 1 cannot run are rejected with their phase')
  // a routine holding a branch, a map and a call → rules include 'error:not-yet:<id>' for each,
  // and messages say 'arrives in phase 6'. Also: join 'any' → phase 6; gate onFail {to:…},
  // Routine.escalation, Loop.pin → phase 2; AgentRun.workers, Routine.channels → phase 4.
  test('ids must be safe folder names')                 // id 'a/b' and '..' → 'error:id-format:<id>'; 'build-1' passes
  test('a loop usd limit counts only spend since the loop started')
  // outer agent step reports usd 5, then inner loop {limits:{iterations:2, usd:1}} → its body runs at least once
  test('an attempt the executor reports is logged between running and claimed')
  // exec.step returns {attempt:{n:1,…}} → event types for that step: running, attempt, claimed
  ```
- [ ] **Step 4: Run `npm test`.** Expected: the four new tests fail.
- [ ] **Step 5: Implement.** In `validate()`, add rule `not-yet` (with the phase number in the message) and rule `id-format` (`/^[A-Za-z0-9][\w.-]*$/`, excluding `..`). In `run()`, the loop records `usdAtStart` and compares `usd - usdAtStart`, and `step()` emits `{type:'attempt'}` when the executor returns one. Make the tsconfig, `package.json` and `.gitignore` edits.
- [ ] **Step 6: Verify.** `npm test` gives 17 passing tests, and `npm run lint` and `npm run build` exit 0. Run `npm run dev` and take a screenshot from the isolated browser: the demo still animates.
- [ ] **Step 7: Report to the Lead,** including the proposed `CONTEXT.md` entries above. The Lead commits.

### Task B: The run folder and run log (worktree)

**Skills:** mattpocock-skills:tdd, superpowers:using-git-worktrees, codebase-design, superpowers:verification-before-completion, ponytail

**Files:** Create `src/node/run-folder.ts` and `src/node/run-folder.test.ts`.

**Interfaces:**
- Consumes: `Routine` from `model.ts`, and `RunEvent` from `run.ts` (Task A).
- Produces:
  ```ts
  export type LogLine = { seq: number; at: string; event: RunEvent }
  export type RunFolder = { id: string; dir: string; append: (e: RunEvent) => void; attemptDir: (step: string, n: number) => string }
  export function createRun(root: string, routine: Routine): RunFolder   // root is <repo>/.gw/runs; writes routine.json
  export function readLog(dir: string): LogLine[]
  ```

- [ ] **Step 1: Write the failing tests** (each one uses a temp dir from `fs.mkdtempSync`):
  ```ts
  test('routine.json is the routine')                 // JSON.parse(read) deepEquals routine
  test('appends read back in order')                  // 100 appends → readLog().map(l => l.seq) deepEquals [0..99]
  test('a torn last line is skipped')                 // append 2, then write '{"seq":2,' → readLog length 2
  test('two runs in the same millisecond get different ids')
  test('attemptDir creates <dir>/<step>/<n>/')        // existsSync, and the path ends with 'work/1'
  ```
- [ ] **Step 2: Run `node --test src/node/run-folder.test.ts`.** Expected: it fails, because the module is not found.
- [ ] **Step 3: Implement.** The id is `new Date().toISOString().replace(/[:.]/g, '-')` plus `-` and 4 hex characters from `crypto.randomBytes`. `append` calls `appendFileSync` with one `JSON.stringify(line) + '\n'`.
- [ ] **Step 4: Verify.** The test file passes, and `npm test`, `npm run lint` and `npm run build` exit 0.
- [ ] **Step 5: Report to the Lead** with the worktree path.

### Task C: The headless Claude Code host, with a fake (worktree)

**Skills:** mattpocock-skills:tdd, superpowers:using-git-worktrees, codebase-design, superpowers:verification-before-completion, ponytail

**Files:** Create `src/node/host-claude.ts`, `src/node/host-claude.test.ts` and `src/node/fixtures/fake-claude.mjs`. The fake writes its argv to `$FAKE_ARGV`, then plays a scenario chosen by `$FAKE_SCENARIO` (`success`, `max_turns`, `max_budget`, `sleep` or `crash`) as stream-json lines.

**Interfaces:**
- Consumes: `Budget` and `AgentRun['effort']` from `model.ts`.
- Produces:
  ```ts
  export type SessionSpec = {
    cwd: string; prompt: string; instructionsFile: string; settings: 'isolated' | 'inherit'
    model?: string; effort?: AgentRun['effort']; budget?: Budget
    jsonSchema?: object; tools?: string[]
    transcript: string; bin?: string           // bin defaults to 'claude'
  }
  export type Loaded = { model: string; tools: string[]; mcp_servers: { name: string; status: string }[]
                         skills: string[]; plugins: { name: string; path: string }[]; claude_code_version: string; permissionMode: string }
  export type SessionOutcome = { session: string; ended: 'success' | 'max_turns' | 'max_budget' | 'timeout' | 'error'
                                 usd: number; turns: number; loaded?: Loaded; structured?: unknown; error?: string }
  export function start(spec: SessionSpec): Promise<SessionOutcome>
  export function resume(id: string, spec: SessionSpec): Promise<SessionOutcome>
  ```
  Neither function ever throws: every failure is an outcome. The test fake doubles as the second adapter, so this is a real seam.

**Flags:**
- Always: `-p <prompt> --output-format stream-json --verbose --append-system-prompt-file <file> --dangerously-skip-permissions`, plus `--setting-sources project,local --strict-mcp-config` when `settings` is `isolated` and neither when it is `inherit` (open question 1).
- `start` adds `--session-id <randomUUID>`. `resume` adds `--resume <id>`.
- Only when set: `--model`, `--effort`, `--max-turns <budget.turns>`, `--max-budget-usd <budget.usd>`, `--json-schema <JSON>`, `--tools <a,b,c>`.

- [ ] **Step 1: Write the failing tests:**
  ```ts
  test('a success session reports its id, cost and what loaded')       // session === fake's id; usd === 0.0123; loaded.tools includes 'Read'
  test('the transcript is stdout byte for byte')
  test('start passes the full flag set')                                 // argv deepEquals the expected list, order-insensitive pairs
  test('resume passes --resume and no --session-id')
  test('isolated drops user settings, inherit keeps them')               // isolated → argv has '--setting-sources','project,local'; inherit → neither flag
  test('turn and budget caps map to ended')                              // max_turns → 'max_turns'; max_budget → 'max_budget'
  test('a minute budget kills the session')                              // scenario sleep, minutes 0.001 → 'timeout' in < 1000 ms, pid gone
  test('a crash with no result line ends as error with stderr')
  test('a missing binary ends as error, not a throw')                    // bin '/nonexistent' → ended 'error', error matches /ENOENT/
  test('a json schema result returns structured output')                 // structured deepEquals {score:0.9, reason:'ok'}
  ```
- [ ] **Step 2: Run `node --test src/node/host-claude.test.ts`.** Expected: it fails, because the module is not found.
- [ ] **Step 3: Implement** with `spawn(bin, args, { cwd })`. Read stdout through `readline` and append each line to the transcript. Take `loaded` from `{type:'system', subtype:'init'}`. Take `usd = total_cost_usd`, `turns = num_turns`, `structured_output` and `ended` (from `subtype`) from `{type:'result'}`. Use `setTimeout(() => child.kill('SIGTERM'), minutes * 60_000)`. Catch the `'error'` event for ENOENT.
- [ ] **Step 4: Verify.** The test file passes, and `npm test`, `npm run lint` and `npm run build` exit 0.
- [ ] **Step 5: Report to the Lead** with the worktree path.

### Task D: The canvas on the run log (worktree)

**Skills:** superpowers:using-git-worktrees, codebase-design, superpowers:verification-before-completion, ponytail

**Files:**
- Create: `src/live.ts`, `src/live.test.ts`, `src/node/fixtures/grow-log.mjs`.
- Modify: `src/App.tsx`, and `vite.config.ts` only if Vite refuses to serve `/.gw/runs/`.
- `grow-log.mjs` copies a recorded run folder to `.gw/runs/fixture/`, writing one log line a second.

**Interfaces:**
- Consumes: `LogLine` (Task B; import the type only) and `RunEvent` (Task A). Also the action stream `src/demo.ts` already produces. Read `demo.ts`'s `Action` type and reuse it, don't fork it.
- Produces:
  ```ts
  export function toActions(lines: LogLine[], after: number): Action[]   // pure; lines with seq > after, mapped to the demo's actions
  export function follow(runId: string, onAction: (a: Action) => void): () => void   // fetches routine.json once, polls log.jsonl every 500 ms; returns stop
  ```
  `App.tsx` uses `follow` when the URL has `?run=<id>`, and the demo otherwise (see open question 7).

- [ ] **Step 1: Write the failing tests:** `test('log lines map to the demo actions')`, which checks that a fixture of `step running`, `attempt`, `step claimed` and `exit limit` gives the expected actions, and `test('lines already seen are skipped')`, which checks that `after = 1` drops seq 0 and 1.
- [ ] **Step 2: Run `node --test src/live.test.ts`.** Expected: it fails.
- [ ] **Step 3: Implement `toActions` and `follow`.** In `App.tsx`, pick the source. Each `attempt` event shows `#n · $usd` on its step node. The final `exit` with `state: 'limit'` uses the existing limit styling.
- [ ] **Step 4: Verify.** The tests pass, and `npm test`, `npm run lint` and `npm run build` exit 0. Run `npm run dev` and `node src/node/fixtures/grow-log.mjs`. Isolated-browser screenshots of `http://localhost:5173/?run=fixture`, taken at 2 s and at the end, show the canvas advancing and then the limit flag. Without `?run`, the demo still plays.
- [ ] **Step 5: Report to the Lead** with the screenshots and the worktree path.

### Task E: The executor

**Skills:** mattpocock-skills:tdd, codebase-design, superpowers:verification-before-completion, ponytail

**Files:** Create `src/node/executor.ts`, `src/node/executor.test.ts` and `.gw/roles/example.md`. Role parsing lives inside `executor.ts`, because it has one caller.

**Interfaces:**
- Consumes: `createRun`, `RunFolder` (B); `start`, `resume`, `SessionOutcome` (C); `Executor`, `Attempt` (A); `resolve` (`conditions.ts`).
- Produces:
  ```ts
  export type ExecutorDeps = {
    repo: string; run: RunFolder; routine: Routine
    host: { start: typeof start; resume: typeof resume }   // the real host, or a fake in tests
    ask: (question: string) => Promise<boolean>
    judgeUsd: number
  }
  export function createExecutor(d: ExecutorDeps): Executor
  export const DEFAULT_CONTEXT_TOKENS = 20_000   // default, review
  ```

**Behaviour:**
- **Attempts.** A per-step counter numbers attempts across the whole run (`ctx.iteration` only counts the innermost loop).
- **Instructions.** `instructions.md` holds, in order: the role's body (frontmatter `skills` and `hooks` are hand-parsed `key: [a, b]` lines), then `global.instructions`, then global and step context sources, each under a heading. The whole is cut at `maxTokens × 4` characters (`DEFAULT_CONTEXT_TOKENS` when unset), with what was cut recorded. It ends with the result contract: write a JSON `Result` to `<attempt>/result.json`, whose `outputs` keys are the step's `out`.
- **Prompt.** The step's `prompt` plus its `in` refs as JSON.
- **Settings.** Passes `settings ?? 'isolated'` to the host and records it in the manifest.
- **Session.** With `session: 'resume'` and an earlier session id for this step, call `resume`. Otherwise call `start`.
- **Outcome.**
  - `ended !== 'success'` throws: `step <id> attempt <n>: hit its <turn|dollar|minute> budget`, or Claude's error text.
  - Otherwise, read and validate `result.json`. Anything but `status: 'done'` with every `out` key present throws `step <id> attempt <n>: <reason>`.
  - Return `{ output: outputs, usd, attempt }`.
- **Manifest.** `manifest.json` holds `{ step, attempt, session, resumed, settings, role, skills, hooks, instructionsFile, sources, cut, model, effort, budget, loaded, ended, usd, turns }`. It is written before the result is checked, so failed attempts have one too.
- **Effects.**
  - `command`: `sh -c` in `repo`, returning the exit code and combined output.
  - `judge`: a `start` with `jsonSchema {score:number, reason:string}`, `tools ['Read','Grep','Glob']`, `budget.usd = judgeUsd` and files under `<run>/judges/<n>/`. `inspects` goes into its manifest.
  - `approve` and human steps: `ask`.

- [ ] **Step 1: Write the failing tests** (fake host: an object whose `start` and `resume` record calls, write a scripted `result.json` into the attempt folder, and return an outcome):
  ```ts
  test('each attempt gets its own folder with instructions, manifest and result')   // two loop iterations → work/1, work/2
  test('session resume continues the earlier session')                              // attempt 2 calls resume(id of attempt 1)
  test('resume falls back to start when there is no earlier session')               // attempt 1 outcome has no session → attempt 2 calls start
  test('instructions are role, then global layer, then context')                    // indexOf order in instructions.md
  test('context is cut to the default cap when maxTokens is unset')                 // a 200 kB file source → instructions ≤ 80 kB + contract; manifest.cut lists it
  test('a malformed result fails with a named reason')                             // status 'finished' → run state 'failed', reason matches /step work attempt 1: .*status/
  test('a blocked result fails the run with its summary')
  test('a turn cap hit fails the step with the budget named')                       // ended 'max_turns' → /hit its turn budget/
  test('a judge scores through a read-only structured session')                     // fake structured {score:0.9} → verdict pass; tools deepEqual ['Read','Grep','Glob']
  ```
- [ ] **Step 2: Run `node --test src/node/executor.test.ts`.** Expected: it fails.
- [ ] **Step 3: Implement `createExecutor`** to make the tests pass. Write `.gw/roles/example.md`, which tells the agent to write its result to the given path.
- [ ] **Step 4: Verify.** The test file passes, and `npm test`, `npm run lint` and `npm run build` exit 0.
- [ ] **Step 5: Report to the Lead.**

### Task F: The `gw` CLI, the cost ceiling, terminal approvals and the README

**Skills:** mattpocock-skills:tdd, codebase-design, superpowers:verification-before-completion, ponytail

**Files:**
- Create: `src/core/ceiling.ts` (pure), `src/node/gw.ts`, `src/core/ceiling.test.ts`, `src/node/gw.test.ts`, `src/node/fixtures/one-step.ts`, `src/node/fixtures/limit-loop.ts`, `.gw/routines/smoke.ts`.
- Modify: `README.md`.
- Modify, for the review fixes below: `src/core/run.ts`, `src/core/conditions.ts`, `src/core/core.test.ts`, `src/node/executor.ts`, `src/node/executor.test.ts`, `src/demo.ts`, `src/live.ts`, `src/live.test.ts`.

**Review fixes, added by the Lead after Tasks D and E landed (do these first, test-first):**
1. **All spend counts toward a loop's `usd` limit.** `Effects.judge` may return `usd`, and the runner adds it. An attempt that fails still spent money: the executor throws an error carrying `usd`, and the runner adds it before handling the failure. Test: a loop with `limits.usd` stops when judge spend plus failed-attempt spend reaches it.
2. **The run log ends with an explicit line.** `run()` emits `{ type: 'end', state }` as its last event, whatever the outcome. The canvas uses it to finish a run, replacing its guess from the last block's state in `useRunLog`. `demo.ts`'s reducer handles it.

**Interfaces:**
- Consumes: `validate` (A), `createRun` (B), `start`/`resume` (C), `createExecutor` (E), `run` (A).
- Produces:
  ```ts
  export function ceiling(r: Routine, judgeUsd: number): { usd: number | null; unbounded: string[] }
  ```
- CLI:
  - `gw validate <file> [--json]` and `gw run <file> [--yes] [--json] [--claude-bin <path>]`. `--json` prints the issues, or the run id, folder, state and ceiling, as one JSON object for agents. Both are parsed with `node:util` `parseArgs`. A routine file's default export is a `Routine`, loaded with `import()`.
  - `gw run` prompts above `CONFIRM_ABOVE_USD = 5` (default, review), or when the ceiling is unbounded, unless `--yes` is given.
  - `gw run` prints the run folder and `http://localhost:5173/?run=<id>`.
  - Exit codes: 0 for done, 2 for limit, 3 for waiting, 1 for failed or refused.
  - Approvals and human steps ask y/N through `node:readline`.

**Ceiling rules:**
- Each agent step adds `budget.usd ×` the product of its enclosing loops' `iterations`.
- A loop with `limits.usd` contributes at most `limits.usd` plus the largest single step cap inside it, because limits are checked between iterations.
- `parallel` adds up all its branches.
- Each judge leaf adds `judgeUsd ×` the iterations that reach it.
- An agent step without `budget.usd` makes `usd` null, and the step is listed in `unbounded`.

- [ ] **Step 1: Write the failing tests:**
  ```ts
  test('ceiling multiplies step budgets by enclosing iterations')    // step usd 1 in loop 3 in loop 2 → 6
  test('a loop usd limit caps its contribution')                       // step usd 1 × 10 iterations, limits.usd 2 → 3
  test('a step without a dollar cap makes the ceiling unbounded')      // {usd:null, unbounded:['work']}
  test('gw run with the fake exits 0 and writes a run folder')         // temp repo; log first event step running, has attempt, last is exit
  test('a loop that hits its limit exits 2 and logs it')               // limit-loop.ts → code 2, last exit state 'limit'
  test('declining the cost prompt exits 1 and creates no run')         // stdin 'n\n', no --yes → code 1, .gw/runs absent
  test('a validation error exits 1 for validate and run')
  test('validate --json prints the issues as JSON')                    // JSON.parse(stdout).issues[0].rule === 'loop-limit'
  ```
- [ ] **Step 2: Run `npm test`.** Expected: the new tests fail.
- [ ] **Step 3: Implement `ceiling` and `gw.ts`.** Write `smoke.ts` as specified in the phase acceptance test below.
- [ ] **Step 4: Update `README.md`.** Update "Current state", "The model", "Run it" and "Next": seven blocks, of which phase 1 runs four; conditions with `iterations`; routines as TypeScript files (no YAML); `gw run` and `gw validate`; the run folder layout; `?run=<id>` on the canvas. Check: `grep -nE "turns\(|YAML|four block" README.md` returns nothing except a "no YAML" line.
- [ ] **Step 5: Verify.** `npm test`, `npm run lint` and `npm run build` exit 0.
- [ ] **Step 6: Report to the Lead.**

---

## Phase acceptance test (one paid run; needs the Lead's go-ahead when reached)

`.gw/routines/smoke.ts` has a loop with `limits: { iterations: 2, usd: 0.30 }` and `until: check('work.done', '==', true)`. Its body is one agent step, `work`, with:

- `role: 'example'`, `model: 'haiku'`, `effort: 'low'`;
- `budget: { usd: 0.10, turns: 3, minutes: 2 }`;
- `out: ['done']`;
- a prompt telling it to report `outputs: { done: false }`, so the loop must stop at its limit.

The expected spend is under $0.30.

- [ ] Run `npm run dev`. Run `gw run .gw/routines/smoke.ts --yes`, then open the printed `?run=` URL in the isolated browser.
- [ ] The run exits **2**.
- [ ] `.gw/runs/<id>/` holds `routine.json` and `log.jsonl`, plus `work/1/` and `work/2/`, each with `result.json`, `manifest.json`, `instructions.md` and a non-empty `transcript.jsonl`.
- [ ] The last `exit` event in `log.jsonl` is `{ at: <loop id>, state: 'limit' }`.
- [ ] Each manifest shows a Haiku model id, the real tools list, `ended: 'success'`, and `usd` > 0 and ≤ 0.10.
- [ ] Screenshots taken during the run show the canvas advancing, then the loop's limit flag.
- [ ] Each manifest's `loaded` shows no user-level plugins or hooks, and the transcript's system context has no text from `~/.claude/CLAUDE.md` (open question 1).

## Claude CLI facts the host relies on

Checked against `claude` **2.1.337** (`claude --help`, and strings in the installed binary `~/.local/share/claude/versions/2.1.337`). Message shapes were checked against `@anthropic-ai/claude-agent-sdk@0.3.263/sdk.d.ts` (built for CLI 2.1.263, found under `~/dev/tools/upstream/deepseek-harness/node_modules`). Transcript usage was checked in one of this machine's own session files. No `claude -p` was run.

| # | Fact | Evidence | Status |
|---|---|---|---|
| 1 | `-p` with `--output-format stream-json` streams JSON lines | `--help` | Supported |
| 2 | With `-p`, stream-json output **requires `--verbose`** | binary: "When using --print, --output-format=stream-json requires --verbose"; the SDK always passes it | Supported, required flag |
| 3 | `--input-format stream-json` (phase 4) needs `-p` and stream-json output | `--help`; binary error strings | Supported (phase 4) |
| 4 | `--resume <id>` resumes by id; `--session-id <uuid>` fixes a new session's id | `--help`; the SDK passes `--resume=<id>` | Supported |
| 5 | `--json-schema` puts its output in `structured_output` on the result line; exhausted retries give `error_max_structured_output_retries` | `--help`; `sdk.d.ts` `SDKResultSuccess`/`SDKResultError` | Supported |
| 6 | Each `result` line carries `total_cost_usd`, `num_turns`, `usage`, `modelUsage` (per model: tokens, `costUSD`, `contextWindow`), `subtype` and `session_id` | `sdk.d.ts` | Supported |
| 7 | `total_cost_usd` is cumulative within one process, and "resumed sessions start fresh" | `sdk.d.ts` comment | Supported; the runner sums attempts |
| 8 | **Effort:** `--effort <low\|medium\|high\|xhigh\|max>` has no print-mode restriction, and the SDK passes it to its `-p` child | `--help`; `sdk.mjs` | **Supported with `-p`** |
| 9 | **Per-message token usage is recorded.** Each `assistant` line carries `message.usage` (input, cache creation, cache read, output, and thinking tokens). One API response spans several lines, one per content block, each repeating the same usage: 26 lines over 14 `message.id`s in a local transcript. There is no per-message cost | `sdk.d.ts` `SDKAssistantMessage`; local session file under `~/.claude/projects/-Users-archiebrown-dev-projects-graph-wizard-prototype/` | **Supported.** Dedupe by `message.id` when summing (phase 3). Phase 1 takes totals from `result` |
| 10 | `system/init` lists `tools`, `mcp_servers`, `skills`, `plugins`, `model`, `permissionMode` and `claude_code_version` | `sdk.d.ts` `SDKSystemMessage` | Supported |
| 11 | `--model <alias\|name>` | `--help` | Supported |
| 12 | `--max-budget-usd` stops with `error_max_budget_usd` | `--help`; `sdk.d.ts` | Supported |
| 13 | `--max-turns` stops with `error_max_turns` | not in `--help`; in the binary flag table and "the run reached its --max-turns limit"; the SDK passes it | Supported, **undocumented** |
| 14 | There is no minutes flag | `--help`, SDK options | The host kills the process on a timer |
| 15 | `--append-system-prompt-file <path>` | not in `--help`; in the binary flag table | Supported, **undocumented**; fallback `--append-system-prompt` |
| 16 | `--system-prompt-snapshot` is on by default, so a resumed session keeps its first system prompt | `--help` | A resumed attempt keeps its original instructions |
| 17 | Isolation flags: `--setting-sources`, `--settings`, `--strict-mcp-config` with `--mcp-config`, `--plugin-dir`, `--disable-slash-commands` | `--help`; `sdk.d.ts` `settingSources` | Supported; see M2 |
| 18 | `--dangerously-skip-permissions` | `--help` | Supported |

**Mismatches and risks:**
- **M1.** `--max-turns` and `--append-system-prompt-file` are undocumented, but Anthropic's SDK uses both. The acceptance run checks them for real.
- **M2. `isolated` is not one flag.** `--bare` reads auth only from `ANTHROPIC_API_KEY`, so it breaks a subscription login. Whether leaving `user` out of `--setting-sources` also drops `~/.claude/CLAUDE.md` and user hooks is **unverified**; the acceptance run's last check tests it.
- **M3.** Cost is "an estimate, not a billing statement", and it is notional on a subscription login.

## Open questions

1. **Settings, specified per step (Archie, 2026-12-06).** Phase 1 honours `AgentRun.settings`, and an agent can change it like any other field.
   - `isolated` (default) loads the role, the global layer, and the target repo's own `CLAUDE.md` and project settings. It does not load the user's personal setup: `~/.claude/CLAUDE.md`, user hooks and plugins. Flags: `--setting-sources project,local --strict-mcp-config`.
   - `inherit` loads everything.

   The rest of isolation (only the role's skills and hooks) stays in phase 2. Still to verify in the acceptance run: that the flags really drop the user's `CLAUDE.md` (M2), and whether Claude Code loads a repo's `AGENTS.md` at all or only `CLAUDE.md`. If only `CLAUDE.md`, the executor adds `AGENTS.md` as a context source.
2. **A `blocked` or `escalate` result, or a bad `result.json`, fails the run** with a named reason. Making it a failed attempt that the loop retries would need a new signal in `run.ts`. Decided by Archie, 2026-12-06.
3. **A minimal judge in phase 1** (Task E), because both shipped examples use judges. `inspects` is recorded but not enforced until phase 2. Default, review.
4. **A role's `skills` and `hooks`** are recorded in the manifest but not loaded on their own until phase 2. Under `isolated`, user-level skills don't load; project skills do.
5. **An unbounded cost ceiling** asks for confirmation; it is not an error. The threshold is $5, and `DEFAULT_CONTEXT_TOKENS` is 20,000. Defaults, review.
6. **"Resume" means two things:** session resume (phase 1) and `gw run --resume` (phase 3). The System design's `run(…, prior?)` waits for phase 3.
7. **The canvas keeps the demo** when there is no `?run=`, rather than deleting `demo.ts`, so the published Loop graph artifact still works. Decided by Archie, 2026-12-06.
8. **Runs are assumed to live in this repo's `.gw/runs/`,** which Vite serves. A run in another repo would need `server.fs.allow`.
9. **Routine files import the core by relative path,** which works only in this repo. That is fine for the prototype.
10. **The CLI as the routine-building API.** Archie wants every edit available through the CLI, so an agent can build a whole loop on the canvas with the same tools (`gw new`, `add`, `wrap`, `set`, `validate`). Phase 1 ships only `gw validate` and `gw run`; agents write routine `.ts` files directly and get feedback from `validate`. Phase options for the editing commands:
    - (a) A phase 1 Task G, after F.
    - (b) Their own phase before or alongside the canvas writing back.

    **Decided (b)** by Archie, 2026-12-06: their own phase, alongside the canvas writing back. The commands share one design with canvas editing: both change the same routine data.
11. **Licence:** Claude Code is proprietary and runs on the machine only, outside the open-source bar (Archie, 2026-12-06).

**Cut by ponytail in this pass:**
- per-session token totals in the manifest (phase 3 needs them, from the transcript);
- a `--confirm-above` flag (a constant until someone needs a different value);
- a separate `roles.ts` (one caller);
- walking into `branch`, `map` and `call` (they are rejected).
