# Phase 6: The Remaining Blocks, Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking. In this repo the Lead dispatches each task to an agent in Herdr. Agents never commit: the Lead reviews each task and commits it.

**Status: Approved (2026-12-06), scheduled after CLI editing + App Shell MVP.** All five open questions were answered by Archie on 2026-12-06. **Reconciled against `main` at `ba2653e`** (D1 to D14; see **Open questions for the Lead** before dispatching B, D and F). Written 2026-12-06 against `e53db5d`.

**Goal:** run the three blocks and three joins that the validator now rejects as "arrives in phase 6", as minimum viable versions Archie can build on:
- **`branch`** routes on a verdict or a value.
- **`map`** fans one body out over a list produced at run time, bounded by `max` (ADR 0001).
- **`call`** runs another routine as a step.
- **Joins** for `parallel` and `map`: `any`, `first` and `best` by a condition, alongside `all`.

The canvas draws all of them, and the cost ceiling covers them.

**Architecture:** All the policy lives in the pure runner (`src/core/run.ts`):
- which case a branch takes;
- how a map binds each item;
- how a join settles its candidates;
- what a called routine hands back.

The runner gains a **scope** (outputs, iteration, item key, cancel signal), passed down through every block. That lets map items run concurrently without overwriting each other. The `Executor` seam gains two things:
- an optional `call` effect, which the node shell fulfils by starting a **child run** with its own folder and log;
- a `signal` in the step context, which the host turns into a killed `claude -p` process, so `first` stops its losers.

Called routines are loaded and validated once, at run start, alongside the routine itself, and kept as part of the run's snapshot.

**Tech Stack:** as in phases 1 and 2. Uses `AbortController` and `AbortSignal.any` (Node 20+), plus the `signal` option of `child_process.exec`. No new dependencies.

**Spec:** the vault note `Projects/graph-wizard/Architecture — trial run.md` (read with `obsidian read path="Projects/graph-wizard/Architecture — trial run.md" vault=brain`). The relevant sections:
- **Building blocks** and its joins line;
- **Build order** (row 6);
- **System design** and **"Building blocks, typed first"**, whose `model.ts` declares `Branch`, `MapBlock`, `Call` and `Join`.

Also read:
- `CONTEXT.md` (Block, Cost ceiling, Snapshot, Limit);
- `docs/adr/0001`;
- the vault note `Discussion — architecture review.md`: round 2, point 7 (branch, map and call), and round 3, point 5 ("map over candidates, score them with a condition, and join with best by that score").

## Depends on phase 2 and later

Reconciled against `main` at `ba2653e`, taking into account in-flight Phase 7 Tasks C–D (`tryEdit`, `edit-file.ts`, `projectOf`, `gw new/show/add/wrap/set/rm`) and App Shell Tasks B–C and E–F (`api.ts`, `--inbox`, `pid`, `SIGTERM`, `gw ui`, `launch.ts`, `src/shell/*`) that land before Phase 6 starts.

| # | Interface | Landed at `ba2653e` | Used by | Action |
|---|---|---|---|---|
| D1 | `Executor` in `src/core/run.ts`: `pin(l)`, `escalate(e)`, and `step` returning `{ output?, usd?, attempt?, escalate? }` | **Matches.** `EndState` is also exported as a named type | A, E | none; Task A adds optional `call` and `ctx.key?` / `ctx.signal?` additively |
| D2 | `Effects.judge(c, seen) → { score, reason, citations, usd? }` in `src/core/conditions.ts` (receives the whole condition; `run.ts` counts `usd?`) | **Matches** | A | none; Task A reads `score` in `conditions.ts` to fill `Verdict.score` |
| D3 | `Verdict` in `src/core/model.ts` has `inspects?` and `citations?`; a judge with no citation fails | **Matches** | A | none; Task A adds `score?: number` alongside (a `best` judge with no citation still fails and is ineligible) |
| D4 | `Signal`, `EndState` (`exit.state`, `end.state`, `RunResult.state`) and `RunState` include `'paused'` | **Matches** | A | none; joins treat `'paused'` like `'waiting'` (decision 7), and `'cancelled'` joins `RunState` and internal `Signal` only |
| D5 | `validate(r)` in `src/core/validate.ts`: `not-yet` rejects `to: { routine }` as phase 6; `noApp` rejects `inspects: ['app']`; `shapeIssues(r)` from `src/core/shape.ts` runs first | **Differs:** `validate` now runs `shapeIssues` first (`fe72c6f`), where `FIELDS.routine` lacks `'inputs'` and `shape.ts` does not check `r.inputs`, string `branch.on`, `map.over`/`as`, `join` (`{ best }`), or `call.with`; `noApp` only checks `loop.until` and `gate.pass`; `core.test.ts` (and `tryEdit` in `edit.test.ts` from Phase 7 Task C) assert `not-yet` / `phase 6` on `branch`, `map`, `call`, `join: 'any'` and `to: { routine }` | B | Task B also updates `shape.ts` + `shape.test.ts`, runs `noApp` on condition `branch.on` and `{ best }` joins, rewords `to: { routine }`, and updates the superseded `not-yet` assertions in `core.test.ts` and `edit.test.ts` |
| D6 | `createExecutor(ExecutorDeps)` in `src/node/executor.ts`: `snapshotRoles` in `role-kit.ts`, `referencedRoles(r)`, `assemble(..., dir, ...)`, and `pin(l)` hashing `routine.json` and `roles/` | **Differs:** (1) `assemble` **already** takes `dir` and writes `path.join(dir, 'result.json')`, so only `sessions` is still keyed by `s.id` alone; (2) `ExecutorDeps` gained `harness?: 'claude' \| 'agy'` (preserved via `{ ...d }`); (3) `referencedRoles(r)` misses judge roles on `branch.on` and `{ best }` joins, and `createExecutor` only snapshots `d.routine`, not callees in `d.calls` | E | Task E keys `sessions` per item, threads `ctx.signal` to `assemble`/`read`/`command`, extends `referencedRoles` to `branch.on` and `{ best }`, snapshots roles across `[d.routine, ...Object.values(d.calls ?? {})]` when `d.kits` is omitted, and hashes `calls.json` in `pin` |
| D7 | `SessionSpec`, `SessionOutcome` and `Host` in `src/node/host-claude.ts`, plus `src/node/host-agy.ts` | **Differs:** `--safe-mode` was dropped for v1 (`aa7c10e`, `59a15b3`), and `src/node/host-agy.ts` (`39d133c`) now implements the same `Host` contract (`fake-agy.mjs` already has a `sleep` scenario) | C | Task C adds `signal?: AbortSignal` and `ended: 'cancelled'` to **both** `host-claude.ts` and `host-agy.ts` (+ tests); neither touches isolation flags |
| D8 | `src/node/gw.ts`: `load(file)`, `roleIssues(repo, r)`, `EXIT.paused = 4`, `terminal()`, `--harness claude\|agy`; plus in-flight Phase 7 Task D (`projectOf`, `new/show/add/wrap/set/rm`) and App Shell Task C (`--inbox`, `pid`, `SIGTERM`, `gw ui`) | **Differs:** `load(file)` now reads **both** `.json` (`JSON.parse`) and `.ts` (`import()`) per ADR 0002; Phase 7 Task D switches `repo` from `process.cwd()` to `projectOf(file)` and adds `show`/edit commands; App Shell Task C adds `--inbox`, `pid`, `SIGTERM` and `gw ui`; `roleIssues` only checks `routine`, not callees | F | Task F moves the `.json` + `.ts` `load` to `routines.ts` as `loadRoutine`, passes `projectOf(file)` to `loadCalls`, and checks `roleIssues` across callees as well as `routine` (see Open questions 2 and 4) |
| D9 | `Live` and `reduce` in `src/demo.ts` (pins, escalations, `paused`, `end`) and `toActions` in `src/live.ts` | **Matches** (`live.ts` now takes `base: string` with `legacyBase(runId)`, leaving `toActions` and `reduce` unchanged) | A, D | none; Task A adds stub `reduce` cases and Task D replaces them |
| D10 | `run(…, prior?)` and `gw run --resume` replay the log | **Deferred** (`CLAUDE.md` build order item 5; `run` in `src/core/run.ts` takes 3 arguments today) | A | Task A adds `opts?: { inputs?, signal? }`; Phase 3 will add `prior` to the same `opts` object later |
| D11 | Orchestrator `workers` declared in the routine "(or a `map` body)" (ADR 0001) | **Deferred** (`CLAUDE.md` build order item 5; `validate.ts` still rejects `workers` and `channels` as phase 4) | B | none; Phase 6 adds no rule for it |
| D12 | Canvas component and run URLs (`src/canvas.tsx`, `src/App.tsx`, `src/live.ts`, and App Shell Tasks E–F) | **Differs:** `Canvas`, `describeBlock`, `summary` and layout moved out of `src/App.tsx` into **`src/canvas.tsx`** (`ba2653e`); projects live in any `<project>/.gw/runs/` (ADR 0002); App Shell Task E mounts `<Shell />` at `/`, moves the demo to `?demo`, and views runs at `?project=<p>&view=runs&run=<id>` | A, D, E | Task D modifies `src/canvas.tsx` instead of `src/App.tsx`; demo checks use `?demo` once App Shell Task E lands; see Open question 1 on `call` node links in the App Shell |
| D13 | `src/core/edit.ts` (`Place`, `Edit`, `apply`; plus in-flight `tryEdit` and `src/node/edit-file.ts`) and Phase 7 Task D CLI commands | **New since the draft** (`a568ee3`). `apply` searches `map.body` and `branch.cases`/`else`, and `add --in <map>` works, **but** `Place` has no `case?: string` (`add --in <branch>` refuses) and `set` blocks `cases`/`else`. Phase 7's status line deferred `Place.case` to Phase 6 | B, F | see Open question 2 (`Place.case`, `gw add --case`, and `gw show` formatting for `branch` and `map`) |
| D14 | `src/api-types.ts` and `src/node/projects.ts` (`readRoutine`, `listRoutines`, `listRuns`), plus in-flight `src/node/api.ts` | **New since the draft** (`a695d27`). `readRoutine` calls `validate`, `roleIssues` and `ceiling(r, JUDGE_USD)` without `loadCalls`, so App Shell Design view shows no ceiling and misses `call-*` issues on routines with `call`; `listRuns` lists child runs alongside parent runs | F | `ceiling`'s optional `calls?` keeps `projects.ts` compiling; see Open question 3 on wiring `loadCalls` into `projects.ts` and child-run `pid`/listing |

## Global Constraints

- Everything in phase 1's and phase 2's Global Constraints still applies:
  - no new dependencies;
  - types that erase;
  - a pure `src/core`;
  - one writer per `log.jsonl` (each child run has its own runner and log);
  - no test calling the real `claude`;
  - `CONTEXT.md` terms.
- **`main` builds and passes after every task** (Lead, 2026-12-06). When a task changes an interface that a later task consumes, that same task makes the smallest compatibility edits that keep `npm test`, `npm run lint` and `npm run build` green: stubs marked `// <task> replaces this`, and call-site updates. Its **Files** list names them.
- "An orchestrator controls only sessions of steps declared in the routine (or a `map` body)… a variable number of workers [is expressed] with `map` over a run-time list, which keeps the fan-out bounded and capped" (ADR 0001). `map.max` is a hard cap, and the ceiling counts it in full.
- "Hitting a limit is flagged, never reported as done" (`CONTEXT.md`, Limit). That covers a list longer than `max`.
- "A run reads only its snapshot" (`CONTEXT.md`, Snapshot). Called routines are loaded at run start and never re-read mid-run.
- Every new field is plain routine data that an agent can write in a routine `.ts` file and check with `gw validate --json`. CLI editing commands arrive in their own phase (phase 1, decision 10), so phase 6's CLI work is making `validate` cover the new blocks and their callees, and report the cost ceiling.
- Small Haiku experiments (cents) need no sign-off.

## Review Focus

Each of these is pinned to a test in the task that owns it.

1. **Concurrent items of one step race each other.** Two items of `build` run at once. Each must get its own result path, attempt folder and session. Today `assemble` reads `attempts.get(s.id)` after another item may have bumped it, and `sessions` is keyed by step id, so item 2 would resume item 1's session. Pinned in Task E: `concurrent items of one step get their own result path and session`.
2. **`over` is not a list.** The agent wrote a string, an object, or nothing. The map should fail with a reason naming the ref, before any item runs or spends. Pinned in Task A: `a map over a value that is not a list fails before any item runs`.
3. **A `first` loser keeps spending.** Its `claude -p` process must be killed when another candidate wins, not left to run to its budget. Pinned in Task C (`an abort kills the session and it ends cancelled`) and Task A (`first cancels the other candidates and logs them cancelled`).
4. **A branch value that no case lists,** such as `Fix` instead of `fix`. With no `else`, the run fails, naming the ref and the value, rather than silently skipping. Pinned in Task A: `a value with no case and no else fails the run naming the value`. The validator also warns at design time (Task B, `branch-else`).
5. **A call cycle or a missing callee** (A calls B calls A, or a mistyped path). `gw validate` and `gw run` must refuse before spending anything. Pinned in Task F: `gw validate reports a call cycle` and `gw validate reports a missing callee`.

## Domain model changes (proposed, for the Lead to apply in Task A's commit)

**`CONTEXT.md`, two new entries under Routines:**

```markdown
**Join**:
The rule that settles a parallel or a map once its candidates finish: all, any, first, or best by a condition.
_Avoid_: merge, reduce

**Candidate**:
One branch of a parallel or one item of a map, as its join sees it. Its result is the output of its last step.
_Avoid_: worker (reserve for orchestrated steps), fork
```

**`model.ts`, three additive changes:**
- `Routine.inputs?: string[]`: the names a called routine expects in `with` (open question 5);
- `RunState` gains `'cancelled'`, for a candidate stopped by `first`;
- `Verdict` gains `score?: number`, which `best` ranks by.

## File structure

| File | Task | Responsibility |
|---|---|---|
| `src/core/model.ts`, `walk.ts`, `run.ts`, `conditions.ts`, `core.test.ts`; compatibility edits in `src/demo.ts` and `src/nodes.tsx` | A | The scope; branch, map, call and the four joins in the runner; `Verdict.score`; new events |
| `src/core/validate.ts`, `shape.ts`, `shape.test.ts`, `ceiling.ts`, `ceiling.test.ts`, `core.test.ts`, `edit.test.ts`, plus a new `validate.test.ts` | B | Lift `not-yet`; shape checks and rules for the new blocks and `Routine.inputs`; the cost ceiling over branch, map, joins and calls |
| `src/node/host-claude.ts` (+ test), `src/node/host-agy.ts` (+ test), `src/node/fixtures/fake-claude.mjs` | C | `SessionSpec.signal`: an abort kills the session in both hosts, which ends `cancelled` |
| `src/graph.ts`, `src/layout.ts`, `src/nodes.tsx`, `src/canvas.tsx`, `src/demo.ts` (`Live`, `reduce`), `src/live.test.ts`, `src/node/fixtures/blocks-run/` | D | The canvas draws branch, parallel, map, call and joins, live |
| `src/node/executor.ts` (+ test) | E | Item-keyed sessions, a race-free result path, cancellation, the `call` effect with child runs, `calls.json` |
| `src/node/routines.ts` (+ test), `src/node/gw.ts` (+ test), `src/node/fixtures/blocks-*.ts`, `.gw/routines/blocks-*.ts`, `README.md` | F | Loading and checking callees, the ceiling with callees, `validate --json` reporting the ceiling, the README |

**Order:** A runs first and alone. Then B, C and D run in parallel, each in its own worktree at `~/dev/worktrees/graph-wizard-prototype/<task>`. Then E, then F. No two tasks write the same file at the same time; A's compatibility edits in `demo.ts` and `nodes.tsx` land before D starts.

---

### Task A: The runner runs branch, map, call and every join

**Skills:** mattpocock-skills:tdd, codebase-design, superpowers:verification-before-completion, ponytail

**Files:**
- Modify: `src/core/model.ts`, `walk.ts`, `run.ts`, `conditions.ts`, `core.test.ts`.
- **Compatibility edits:**
  - `src/demo.ts` `reduce`: add `case 'route': case 'item': case 'join': case 'call': return s // Task D replaces this`.
  - `src/nodes.tsx` `stateLabel`: add `cancelled: 'Cancelled'`. Task D styles it.
  - `ceiling.ts` and `validate.ts` are untouched: branch, map and call still cost 0 and are still rejected until Task B.

**Interfaces:**
- Consumes: D1 to D4 (phase 2's `Executor`, `Effects.judge`, `Verdict` and `'paused'`).
- Produces:
  ```ts
  // model.ts (additive)
  Routine.inputs?: string[]
  RunState += 'cancelled'
  Verdict.score?: number

  // run.ts
  type Outputs = Record<string, Record<string, unknown>>   // EvalContext['outputs'], unchanged
  export type JoinOutput = { results: (Record<string, unknown> | null)[]; ok: number; winner?: number; result?: Record<string, unknown> }
  export type CallOutcome = { run: string; state: RunResult['state']; outputs: Outputs; usd: number }
  export type Executor = /* phase 2's, plus: */ {
    step: (step: Step, ctx: { iteration: number; outputs: Outputs; key?: string; signal?: AbortSignal }) => Promise<…>  // key: '' at top level, else e.g. 'fan[2]/'
    call?: (c: Call, ctx: { inputs: Record<string, unknown>; signal?: AbortSignal; started: (run: string) => void }) => Promise<CallOutcome>
  }
  export type RunEvent = /* phase 2's, with `item?: string` added to step, attempt, verdict and exit, plus: */
    | { type: 'route'; at: string; case: string | null; value?: string; item?: string }
    | { type: 'item'; map: string; index: number; of: number }
    | { type: 'join'; at: string; join: 'all' | 'any' | 'first' | 'best'; ok: number; of: number; winner?: number; item?: string }
    | { type: 'call'; at: string; run: string; item?: string }
  export async function run(r: Routine, exec: Executor, emit?: (e: RunEvent) => void,
    opts?: { inputs?: Record<string, unknown>; signal?: AbortSignal }): Promise<RunResult>

  // walk.ts
  children(branch) = [...Object.values(b.cases).flat(), ...(b.else ?? [])]; children(map) = b.body; children(call) = []
  ```

**Behaviour:**
- **Scope.** Replace the closure variables `outputs`, `iteration` and `claimed` with `type Scope = { outputs: Outputs; iteration: number; key: string; claimed: Set<string>; signal?: AbortSignal }`. It is passed as the last argument of `seq`, `block`, `step`, `gate`, `loop`, `parallel`, `branch`, `map`, `call` and `verdict`. `usd` stays one run-wide tally.
  - The top scope is `{ outputs: { ...opts.inputs }, iteration: 0, key: '', claimed: new Set(), signal: opts.signal }`.
  - A loop runs its body in `{ ...scope, iteration: i }`, sharing `outputs` and `claimed` by reference.
  - `step` passes `key` and `signal` to `exec.step`. Every event a block emits carries `item: scope.key` when the key is non-empty.
  - `// ponytail: a loop's usd limit counts all spend in the run, so concurrent items can trip it early; per-scope tallies if that bites.`
- **Cancellation.** The internal `Signal` gains `'cancelled'`.
  - `seq` returns `'cancelled'` before starting a block when `scope.signal?.aborted`.
  - When `exec.step` returns or throws while `scope.signal?.aborted`, the step emits state `'cancelled'`, still counts any `usd`, and returns `'cancelled'`.
  - `'cancelled'` never leaves a join. At the top level it maps to `'failed'`, which cannot happen without an outer signal.
- **Container states.** Branch, parallel, map and call each emit `step` `running` when they start, and on finishing emit the state for their signal: ok gives `done`, `limit` gives `limit`, `waiting` gives `waiting`, `paused` gives `paused`, and `failed` gives `failed`. `retry` emits nothing, because the enclosing loop is going round again.
- **Branch.**
  1. The key comes from `on`:
     - when `on` is a string: `v = resolve(on, scope.outputs)`, and the key is `v === undefined ? undefined : String(v)`;
     - otherwise: `(await verdict(b.id, on, scope)).pass ? 'pass' : 'fail'`.
  2. The blocks are `cases[key]` when that key exists, else `b.else`.
  3. Emit `route` with `case`: the key, `'else'`, or `null`; and `value`: the key.
  4. If there are no blocks to run:
     - a **value** branch emits `exit` `failed` with `no case for <JSON value> at <on>, and no else`, and returns `'failed'`;
     - a **condition** branch returns `'ok'`, since a missing `fail` case is the if-then idiom.
  5. Otherwise it returns `seq(blocks, scope)`.
- **Map.**
  1. `list = resolve(m.over, scope.outputs)`.
     - If it is not an array: `exit` `failed` with `<over> is not a list (got <typeof>)`, and return `'failed'`.
     - If `list.length > m.max`: `exit` `limit` with `<over> has <n> items, over its max of <max>`, and return `'limit'`. No item runs (open question 1).
  2. Item `i` runs `seq(m.body, itemScope)`, where `itemScope = { outputs: { ...scope.outputs, [m.as]: list[i] }, iteration: scope.iteration, key: \`${scope.key}${m.id}[${i}]/\`, claimed: new Set(), signal }`. Emit `item` `{ map, index: i, of: list.length }` as each item starts. The item is bound with a cast, since it may be a primitive.
  3. Candidate `i`'s result is `itemScope.outputs[lastId]`, where `lastId` is the body's last block id, or `null` if it is unset or the item did not end `ok`.
  4. The join is `settle(..., m.concurrency ?? 1, m.join ?? 'all')`.
- **Parallel.** Candidate `i` runs `seq(p.branches[i], { ...scope, signal })`, sharing `outputs`, because the ids in fixed branches are unique. Its result is `scope.outputs[last id of branch i]`. Concurrency is `p.branches.length`.
- **Settling a join.** One helper serves map and parallel, so neither re-implements the pool:
  ```ts
  async function settle(n: number, concurrency: number, rule: Join, run: (i: number, signal: AbortSignal) => Promise<Signal>, parent?: AbortSignal) {
    const ctrl = new AbortController()
    const signal = parent ? AbortSignal.any([parent, ctrl.signal]) : ctrl.signal
    const results: Signal[] = Array(n).fill('cancelled')   // never started reads as cancelled
    let next = 0
    let winner: number | undefined
    const worker = async () => {
      while (next < n && !signal.aborted) {
        const i = next++
        results[i] = await run(i, signal)
        if (rule === 'first' && results[i] === 'ok' && winner === undefined) { winner = i; ctrl.abort() }
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, n) }, worker))
    return { results, winner }
  }
  ```
  Then the join's signal:
  1. Any `'waiting'` or `'paused'` result, taken in candidate order, is returned as is (decision 7).
  2. `ok` is the list of indices that returned `'ok'`.
  3. By rule:
     - **`all`:** every candidate is ok, else the first non-ok signal (phase 1 behaviour);
     - **`any`:** at least one is ok, else the first non-ok;
     - **`first`:** `winner` as settled, else the first non-ok;
     - **`best`:** for each ok `i`, take `v = await verdict(at, rule.best, { ...scope, outputs: { ...scope.outputs, candidate: result_i } })`. Of those that pass, the winner has the highest `v.score ?? 0`, and ties keep the lowest index. If none pass: `exit` `failed`, `no candidate passed <describe(best)>`.
  4. Always set `outputs[at] = { results, ok: ok.length, winner?, result: results[winner] }` (a `JoinOutput`) and emit `join`.
- **Call.**
  - With no `exec.call`: `exit` `failed`, `this executor cannot run a call`.
  - Otherwise, `inputs = Object.fromEntries(Object.entries(c.with ?? {}).map(([k, ref]) => [k, resolve(ref, scope.outputs)]))`. Await `exec.call(c, { inputs, signal: scope.signal, started: (run) => emit({ type: 'call', at: c.id, run, item }) })`.
  - Then add `res.usd` to the tally and set `outputs[c.id] = res.outputs`. The signal is `'ok'` for `done`, else `res.state`.
  - A throw is handled like a failed step: count the `usd` on the error, then emit `step` `failed` and `exit` `failed`.
- **Scores** in `conditions.ts`:
  - a judge sets `score` to its score;
  - a `check` sets `score` to the resolved value when it is a number;
  - other leaves, `all` and `any` set none.

- [ ] **Step 1: Write the failing tests** in `core.test.ts`, calling `run()` directly. The validator still rejects these blocks until Task B. Each fake records the calls it receives.
  ```ts
  test('a branch on a value runs the matching case and logs the route')   // on 'triage.kind' = 'fix' → only the 'fix' case's step ran; route {case:'fix', value:'fix'}
  test('a value with no case and no else fails the run naming the value')  // 'Fix' → state 'failed'; exit reason /no case for "Fix" at triage.kind/
  test('a branch on a condition takes pass or fail, and a missing case is skipped')  // check fails, only a 'pass' case → ok, nothing ran
  test('a map binds each item and keeps item outputs apart')            // over ['a','b','c'], as 'topic', concurrency 3; step echoes its input → results deepEqual [{t:'a'},{t:'b'},{t:'c'}]
  test('a map over a value that is not a list fails before any item runs')  // over 'plan.topics' = 'x' → failed; exec.step never called
  test('a list over max is flagged as limit and runs nothing')          // 4 items, max 3 → state 'limit'; exit reason /4 items, over its max of 3/
  test('map concurrency caps the items running at once')                // concurrency 2, 5 items, fake tracks peak in-flight → 2
  test('item keys reach the executor and the step events')              // ctx.key 'fan[1]/'; step events carry item 'fan[1]/'
  test('any succeeds when one candidate does')                          // parallel join 'any', one branch fails → ok; join {ok:1, of:2}
  test('first cancels the other candidates and logs them cancelled')    // branch b resolves at once, a waits on ctx.signal → a step event 'cancelled'; winner 1; result is b's output
  test('best picks the highest scoring passing candidate, ties to the earliest')  // best check('candidate.n','>=',1) over n 2,5,5 → winner 1, result {n:5}
  test('best with no passing candidate fails the join')
  test('a paused candidate pauses the join whatever the rule')          // fake escalate → undefined in one candidate, join 'any' → state 'paused'
  test('a call passes its inputs and exposes the child outputs')        // exec.call gets inputs {topic:'x'}; outputs.c deepEquals child outputs; call event names the run; usd counted
  test('a call whose child hits its limit flags the parent limit')
  test('a call with no call effect fails with a named reason')
  test('run starts from its inputs')                                    // run(r, exec, emit, {inputs:{topic:'x'}}) → a step with in ['topic'] receives it
  ```
- [ ] **Step 2: Run `npm test`.** Expected: the new tests fail, and every existing test still passes.
- [ ] **Step 3: Implement** in `model.ts`, `walk.ts`, `run.ts` and `conditions.ts`. Make the compatibility edits listed under Files.
- [ ] **Step 4: Verify.** `npm test`, `npm run lint` and `npm run build` exit 0. `npm run dev` still animates the demo (`?demo` once App Shell Task E lands, or `/` before it), checked by an isolated-browser screenshot.
- [ ] **Step 5: Report to the Lead,** including the proposed `CONTEXT.md` entries. The Lead commits.

### Task B: The validator and the cost ceiling cover the new blocks (worktree)

**Skills:** mattpocock-skills:tdd, superpowers:using-git-worktrees, codebase-design, superpowers:verification-before-completion, ponytail

**Files:**
- Modify: `src/core/validate.ts`, `src/core/shape.ts`, `src/core/shape.test.ts`, `src/core/ceiling.ts`, `src/core/ceiling.test.ts`, `src/core/core.test.ts` (and `src/core/edit.test.ts`: update the `not-yet` / `phase 6` assertions superseded by lifting `branch`, `map`, `call`, `join` and rewording `to: { routine }`).
- Create: `src/core/validate.test.ts`, for the new rules only. The existing validator tests stay in `core.test.ts`.
- No compatibility edits outside tests: `ceiling`'s new parameter is optional, so `gw.ts` and `projects.ts` compile unchanged.

**Interfaces:**
- Consumes: Task A's `walk.children`, `Routine.inputs` and `Join`; `shapeIssues` and `FIELDS` in `src/core/shape.ts` (D5).
- Produces:
  ```ts
  export function ceiling(r: Routine, judgeUsd: number, calls?: Record<string, Routine>): { usd: number | null; unbounded: string[] }
  // calls is keyed by path.normalize(call.routine); Task F supplies it
  // shape.ts: FIELDS.routine gains 'inputs'; required shapes added for r.inputs, branch.on, map.over/as, join ({ best }) and call.with
  ```

**Validator:**
- **Shape (`shape.ts`):** add `'inputs'` to `FIELDS.routine`, and require `r.inputs` (when present) to be `string[]`, `branch.on` to be a condition or string, `map.over` and `map.as` to be strings, `join` (when present on `parallel` or `map`) to be `'all' | 'any' | 'first'` or `{ best: Condition }`, and `call.with` (when present) to be an object of strings, so `validate` never crashes on malformed JSON.
- **Lift `not-yet`** for branch, map, call and every join. Keep `to: { routine }` rejected, reworded to "escalating to a routine arrives when a routine needs it" (D5, open question 3). Also check `noApp` (`inspects: ['app']`) on condition `branch.on` and `{ best }` joins, alongside `loop.until` and `gate.pass`.
- **Known refs:**
  - `Routine.inputs` names count as defined before every block.
  - Inside a map body, the map's `as` counts as defined.
  - A `best` condition's refs must start with `candidate.`.
  - A branch's string `on`, a map's `over` and every `with` ref must resolve to a step that runs earlier, like any other ref.
- **Regions.** Each block gets the chain of regions it sits in: `map:<id>` for a map body, and `case:<branchId>:<key>` for a branch case (`else` counts as a key). A ref from block X to block Y is then judged by the regions Y is in that X is not:
  - a `map:` region gives the error **`map-ref`**: "<ref> is inside map <id>; read <id>.results or <id>.result instead";
  - a `case:` region gives the warning **`branch-ref`**: "<ref> is set only when case <key> of <branch> runs".
- **New rules:**

  | Rule | Level | When |
  |---|---|---|
  | `branch-cases` | error | no cases and no `else`; or a condition branch with a case key other than `pass` or `fail` |
  | `branch-else` | warning | a value branch has no `else`: "a value no case lists fails the run; add else" |
  | `map-max` | error | `max` is not an integer of at least 1 |
  | `map-concurrency` | error | `concurrency` is not an integer from 1 to `max` |
  | `map-as` | error | `as` fails the id format, equals a block id or an input name, or is `candidate` |
  | `input-name` | error | a `Routine.inputs` name fails the id format or equals a block id |
  | `join-best` | error | a `best` ref doesn't start with `candidate.`, or a candidate's last block isn't a step with `out` |
  | `call-routine` | error | `routine` is empty, absolute, or contains `..` (paths are relative to the repo root) |
  | `parallel-writers` | warning | two or more non-readonly agent steps can run at once: a parallel with at least 2 branches that each hold one, or a map with `concurrency > 1` whose body holds one. "writers share one working tree and can collide; make all but one readonly, or set concurrency 1" (open question 2) |

**Ceiling:**
- **branch:** the judges in `on`, plus the **max** over its cases and `else`.
- **map:** `max × sum(body)`, plus `max × judges(best)` when the join is `best`.
- **parallel:** the sum of its branches, plus `branches.length × judges(best)` when the join is `best`.
- **call:** `ceiling(calls[path.normalize(routine)], judgeUsd, calls)`, recursing.
  - The callee's unbounded step ids are reported as `<callId>><stepId>`.
  - A callee missing from `calls` makes the ceiling unbounded, reported as the call's id.
  - Cycles are refused before this runs (Task F).
- `first` and `any` do not lower the worst case: a cancelled loser has already spent.

- [ ] **Step 1: Write the failing tests:**
  ```ts
  // validate.test.ts
  test('branch, map and call validate; escalating to a routine is still not yet')
  test('a value branch without else warns')                       // 'warning:branch-else:<id>'
  test('a condition branch with an unknown case key is an error')  // cases {maybe:[…]} → 'error:branch-cases:<id>'
  test('refs into a map body from outside are errors')            // step after map reads 'build.diff' → 'error:map-ref:<step>'
  test('refs into a branch case from outside warn')               // 'warning:branch-ref:<step>'
  test('the map as name and routine inputs resolve')              // in ['topic'] inside body; in ['issue'] with inputs ['issue'] → no unknown-ref
  test('a best condition must read candidate')                    // best check('build.n',…) → 'error:join-best:<id>'
  test('max, concurrency and as are checked')                     // max 0, concurrency 5 > max 3, as 'candidate'
  test('call paths may not climb out of the repo')                // '../x.ts', '/abs.ts' → 'error:call-routine:<id>'
  test('two writers that can run at once warn')                   // 'warning:parallel-writers:<id>'; a readonly second branch → no warning
  // ceiling.test.ts
  test('a branch costs its most expensive case')                  // cases $1 and $3 → 3
  test('a map costs max times its body, plus a best judge per item')  // max 4, body $0.5, best judge → 4*0.5 + 4*0.25
  test('parallel best adds a judge per branch')
  test('a call adds its callee ceiling, and an unbounded callee step is named')  // 'c>work'
  test('a call to an unknown routine is unbounded')
  ```
- [ ] **Step 2: Run `npm test`.** Expected: the new tests fail.
- [ ] **Step 3: Implement.** The region chains come from one walk that carries a `string[]` of region tokens. Extend `walk` only if a second caller needs it; otherwise keep the recursion local to `validate.ts`.
- [ ] **Step 4: Verify.** `npm test`, `npm run lint` and `npm run build` exit 0, and `node src/node/gw.ts validate .gw/routines/smoke.ts` still exits 0.
- [ ] **Step 5: Report to the Lead** with the worktree path.

### Task C: An abort kills the session (worktree)

**Skills:** mattpocock-skills:tdd, superpowers:using-git-worktrees, superpowers:verification-before-completion, ponytail

**Files:**
- Modify: `src/node/host-claude.ts`, `src/node/host-claude.test.ts`, `src/node/host-agy.ts`, `src/node/host-agy.test.ts`.
- Modify `src/node/fixtures/fake-claude.mjs` or `fake-agy.mjs` only if their existing `sleep` scenarios can't be used.
- No compatibility edits: the executor maps any ended value other than `success` to its error text.

**Interfaces:**
- Consumes: D7 (`SessionSpec`, `SessionOutcome` and `Host` across `host-claude.ts` and `host-agy.ts`).
- Produces: `SessionSpec += { signal?: AbortSignal }`, and `SessionOutcome['ended'] += 'cancelled'`.

**Behaviour:**
- If the signal is already aborted, return `{ session: '', ended: 'cancelled', usd: 0, turns: 0, error: 'cancelled' }` without spawning.
- Otherwise, on abort: `child.kill('SIGTERM')`, then resolve on `close` with `ended: 'cancelled'` and `error: 'cancelled'`, keeping whatever `session` and `usd` were already read.
- Remove the listener on `close`. Follow the existing timeout pattern (a `cancelled` flag checked in `close`).

- [ ] **Step 1: Write the failing tests:**
  ```ts
  test('an abort kills the session and it ends cancelled')   // scenario sleep, abort after 100 ms → ended 'cancelled', resolves in < 2 s
  test('an aborted signal never spawns')                      // AbortSignal.abort() → ended 'cancelled'; bin that would throw is never run
  ```
- [ ] **Step 2: Run `node --test src/node/host-claude.test.ts src/node/host-agy.test.ts`.** Expected: it fails.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Verify.** `npm test`, `npm run lint` and `npm run build` exit 0.
- [ ] **Step 5: Report to the Lead** with the worktree path.

### Task D: The canvas draws the new blocks (worktree)

**Skills:** superpowers:using-git-worktrees, codebase-design, superpowers:verification-before-completion, ponytail

**Files:**
- Modify: `src/graph.ts`, `src/layout.ts`, `src/nodes.tsx`, `src/canvas.tsx`, `src/demo.ts` (`Live` and `reduce`, replacing Task A's stub cases), `src/live.test.ts`.
- Create: `src/node/fixtures/blocks-run/routine.json` and `log.jsonl`, a hand-written run that uses all four blocks and all four joins, for screenshots and tests.

**Interfaces:**
- Consumes: Task A's `RunEvent` variants, `JoinOutput` and `RunState` `'cancelled'`; D9 and D12 (`Canvas` and `describeBlock` in `src/canvas.tsx`, `toActions` in `src/live.ts`, `reduce` and `Live` in `src/demo.ts`).
- Produces:
  ```ts
  // graph.ts
  GraphNode['kind'] += 'join'                     // id `${parallelOrMapId}:join`
  Graph += { maps: MapBlock[] }                   // containers, like loops
  export const joinId = (id: string) => `${id}:join`
  // demo.ts
  Live += { routes: Record<string, string | null>; items: Record<string, { index: number; of: number }>;
            joins: Record<string, { join: string; ok: number; of: number; winner?: number }>; calls: Record<string, string> }
  ```

**Drawing.** Order is the edge (as now). `seq` takes a list of entry ids, plus an optional label for the first edge, and returns its tail ids:
- **branch:** a block node. Each case, then `else`, is laid out by `seq(blocks, parent, [branch.id], label = key)` in the branch's own container, with no frame. The branch's tails are every case's tail. A case that is empty, or a missing `else` on a value branch, or a missing case on a condition branch, adds the branch node itself as a tail. So the branch fans out into its cases, labelled with their keys, and they merge into the next block.
- **parallel:** a block node. Each branch is `seq(branch, parent, [p.id])`. Every branch's tail feeds a join node `p.id:join`, which becomes the only tail. Phase 1 drew no parallel branches at all; now they're drawn.
- **map:** a container (`LoopNode`, with `LoopData.icon: 'map'`), whose body is `seq(body, m.id)`, and whose last child is a join node `m.id:join`. `layout.ts` treats every id in `g.loops` or `g.maps` as a container.
- **call:** a block node. Its meta is the routine path.

**Live state:**
- A branch node's `result` reads `took <case>`, or `no case for <value>`.
- A map frame's round reads `item <index + 1> of <of>`, or `up to <max> items` before it starts.
- A join node shows `Join: all | any | first | best by <describe>`, then `<ok> of <of> ok`, then `winner #<winner + 1>`.
- A call node's result is a link `run <id>` to `?run=<id>`: `StepData` gains `link?: { href: string; text: string }`, rendered as an `<a className="nodrag">`.
- `cancelled` uses the `idle` styling with the label "Cancelled".
- Steps inside a map body show the latest item's state; that is the last writer. `// ponytail: one card per body step, not per item; per-item rows if people need them.`

- [ ] **Step 1: Write the failing tests** in `src/live.test.ts`:
  ```ts
  test('route, item, join and call events reach the canvas state')   // fold blocks-run/log.jsonl through toActions + reduce → routes, items, joins, calls set
  test('a cancelled step shows as cancelled, not failed')
  test('toGraph draws cases, parallel branches and map joins')       // edges: branch→first of each case labelled by key; each case tail→next; p→each branch; branch tails→p:join; map contains m:join
  ```
- [ ] **Step 2: Run `node --test src/live.test.ts`.** Expected: it fails.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Verify.** `npm test`, `npm run lint` and `npm run build` exit 0.
  - Copy `src/node/fixtures/blocks-run/` to `.gw/runs/fixture-blocks/`, run `npm run dev`, and take isolated-browser screenshots of `?run=fixture-blocks`, at its end and mid-run with `grow-log.mjs`.
  - The screenshots must show: the cases fanning out and merging; the parallel join with its winner; the map frame with its item count and join; a cancelled candidate; the call link.
  - The demo (`?demo` once App Shell Task E lands, or `/` before it) is unchanged.
- [ ] **Step 5: Report to the Lead** with the screenshots and the worktree path.

### Task E: Items, cancellation and child runs in the executor

**Skills:** mattpocock-skills:tdd, codebase-design, superpowers:verification-before-completion, ponytail

**Files:**
- Modify: `src/node/executor.ts`, `src/node/executor.test.ts`.
- No compatibility edits: `ExecutorDeps.calls` and `kits` are optional, so `gw.ts` compiles unchanged until Task F.

**Interfaces:**
- Consumes: Task A's `Executor.call`, `CallOutcome` and step context `key` and `signal`; Task A's `run(…, opts)`; Task C's `SessionSpec.signal`; `createRun`; D6 (`snapshotRoles`, `RoleKit`, `referencedRoles`, `assemble`, `pin`).
- Produces:
  ```ts
  ExecutorDeps += {
    calls?: Record<string, Routine>      // every routine reachable by call, keyed by path.normalize(call.routine); Task F loads it
    kits?: Record<string, RoleKit>       // given: reuse these role kits instead of snapshotting (child runs)
  }
  ```

**Behaviour:**
- **Items.**
  - Sessions are keyed by `` `${ctx.key ?? ''}${s.id}` ``, so `resume` never crosses items.
  - `assemble` already receives the attempt `dir` and writes `<dir>/result.json` into the contract on `main` (D6); thread `ctx.signal` into `assemble` → `read` → `command` as well, and keep the concurrent-item test pinning both result paths and sessions.
  - The manifest gains `item: ctx.key || undefined`.
  - Attempt numbers stay per step across the whole run, so folders never collide.
- **Roles across callees and new conditions.** `referencedRoles(r)` also collects judge roles from condition `branch.on` and `{ best }` joins; when `d.kits` is omitted, `createExecutor` snapshots roles across `[d.routine, ...Object.values(d.calls ?? {})]` so child runs reusing parent `kits` have every callee role (D6).
- **Cancellation.**
  - Agent steps pass `ctx.signal` to the host. A `cancelled` outcome throws `step <id> attempt <n>: cancelled`, carrying `usd`.
  - Command steps and command sources pass it to `exec(cmd, { signal })`.
  - Judges and human questions are not cancelled. The runner stops the candidate at its next block. `// ponytail: in-flight judges finish; pass the signal to Effects.judge if a slow judge matters.`
- **`call(c, ctx)`.**
  1. Look up `callee = d.calls?.[path.normalize(c.routine)]`. If it is missing, throw `call <id>: routine <path> was not loaded`.
  2. `child = createRun(path.dirname(d.run.dir), callee)`, which puts it in the same `.gw/runs/`. Write `<child.dir>/parent.json`: `{ run: <parent id>, at: c.id }`.
  3. Call `ctx.started(child.id)`.
  4. `childExec = createExecutor({ ...d, run: child, routine: callee, kits })`, where `kits` is the parent's kits, so the child never re-reads `.gw/roles/` mid-run (D6).
  5. `res = await run(callee, childExec, child.append, { inputs: ctx.inputs, signal: ctx.signal })`.
  6. Return `{ run: child.id, state: res.state, outputs: res.outputs, usd: res.usd }`.
- **Snapshot.** When `d.calls` is non-empty, `createExecutor` writes `<run>/calls.json` (the map, as given), and `pin` adds that file to its keys.

- [ ] **Step 1: Write the failing tests:**
  ```ts
  test('concurrent items of one step get their own result path and session')  // two step() calls in flight, keys 'm[0]/' 'm[1]/', session 'resume' → instructions name different dirs; 2nd attempt of item 0 resumes item 0's session only
  test('a cancelled session throws cancelled and keeps its spend')
  test('an aborted command step stops its process')                            // command 'sleep 5' aborted at 100 ms → settles < 2 s
  test('a call runs the callee as a child run linked to its parent')          // child folder has routine.json = callee, parent.json; log ends 'end'; outputs returned; started() got the id
  test('a child run reuses the parent role kits')                             // edit .gw/roles mid-run → child attempt instructions unchanged
  test('calls are snapshotted and pinned')                                    // calls.json exists; pin keys include it
  test('a call to a routine that was not loaded fails with a named reason')
  ```
- [ ] **Step 2: Run `node --test src/node/executor.test.ts`.** Expected: the new tests fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Verify.** The phase 1 and phase 2 executor tests still pass. `npm test`, `npm run lint` and `npm run build` exit 0.
- [ ] **Step 5: Report to the Lead.**

### Task F: Loading callees, the CLI and the README

**Skills:** mattpocock-skills:tdd, codebase-design, superpowers:verification-before-completion, ponytail

**Files:**
- Create: `src/node/routines.ts` and `src/node/routines.test.ts`.
- Create fixtures: `src/node/fixtures/blocks-parent.ts`, `blocks-child.ts`, `blocks-cycle-a.ts` and `blocks-cycle-b.ts`.
- Create the acceptance routines: `.gw/routines/blocks-map.ts`, `blocks-first.ts`, `blocks-call.ts` and `blocks-child.ts`.
- Modify: `src/node/gw.ts`, whose `load` moves to `routines.ts` (that is its call-site update); `src/node/gw.test.ts`; `README.md`.

**Interfaces:**
- Consumes: Task B's `ceiling(r, judgeUsd, calls)` and validator; Task E's `ExecutorDeps.calls` and widened `referencedRoles`; D8 (`gw.ts`: `.json` + `.ts` `load`, `roleIssues`, and Phase 7 Task D's `projectOf(file)`).
- Produces:
  ```ts
  export function loadRoutine(file: string): Promise<Routine>                 // moved from gw.ts (.json and .ts), same errors
  export function loadCalls(r: Routine, repo: string): Promise<{ calls: Record<string, Routine>; issues: Issue[] }>
  ```

**Behaviour:**
- **`loadCalls`** walks every `call` block, recursively, through callees (`repo` is the project folder from `projectOf(file)` in `gw.ts`, never `process.cwd()`).
  - Each callee is loaded from `path.resolve(repo, c.routine)` once, keyed by `path.normalize(c.routine)`.
  - It checks the following, each reported as an `Issue` at the call's id:

    | Rule | Problem |
    |---|---|
    | `call-missing` | the file can't be loaded (the message carries the load error) |
    | `call-cycle` | the path is already on the current call stack (the message lists the chain) |
    | `call-inputs` | a `with` key isn't in the callee's `inputs`, or a callee input has no `with` key |
    | `call-invalid` | the callee's own `validate()` errors, prefixed with its path |
- **`gw validate`** reports the routine's issues, `loadCalls` issues, and `roleIssues` across `routine` and `Object.values(calls)`, exiting 1 on any error. `--json` prints `{ ok, issues, ceiling }`, where `ceiling` is `ceiling(routine, JUDGE_USD, calls)`, so an agent sees a design's worst case without running it. Plain output prints `Cost ceiling: …` as its last line.
- **`gw run`** refuses on the same errors, before the cost prompt. It passes `calls` to `ceiling` and to `createExecutor`.
- **README:** add branch, map, call and the joins to "The model", one short paragraph each, using the same words as the validator messages. Note the `parallel-writers` warning, and that child runs appear as their own `?run=`.

- [ ] **Step 1: Write the failing tests:**
  ```ts
  test('gw validate reports a call cycle')                     // blocks-cycle-a.ts → exit 1, rule 'call-cycle', message names a → b → a
  test('gw validate reports a missing callee')                 // rule 'call-missing'
  test('with keys must match the callee inputs')               // rule 'call-inputs'
  test('gw validate --json reports the ceiling with callees')  // blocks-parent.ts → ceiling.usd = parent caps + child caps
  test('gw run runs a call as a linked child run')             // fake agent; parent log has a 'call' event whose run folder exists and ends 'done'
  ```
- [ ] **Step 2: Run `node --test src/node/routines.test.ts src/node/gw.test.ts`.** Expected: the new tests fail.
- [ ] **Step 3: Implement,** and write the acceptance routines described below.
- [ ] **Step 4: Update `README.md`.**
- [ ] **Step 5: Verify.** `npm test`, `npm run lint` and `npm run build` exit 0.
- [ ] **Step 6: Report to the Lead.**

---

## Phase acceptance test (small Haiku runs; no sign-off needed)

Every agent step uses `model: 'haiku'`, `effort: 'low'` and `budget: { usd: 0.10, turns: 4, minutes: 2 }`. The total expected spend is under $1. Run `npm run dev` with the canvas open on each `?run=` URL in the isolated browser.

1. **Map, best and branch:** `.gw/routines/blocks-map.ts`.
   - Setup:
     - A readonly `plan` step writes `topics`, a list of three short topics.
     - A map runs over `plan.topics` as `topic`, with `max: 3`, `concurrency: 3` and `join: { best: check('candidate.words', '>', 0) }`. Its body is one readonly `write` step, `in: ['topic']` and `out: ['sentence', 'words']`.
     - A branch on `check('fan.ok', '==', 3)` has a `pass` case running the command `echo all three`, and an `else` running `echo some failed`.
   - [ ] `gw validate --json` shows the ceiling: 4 steps × $0.10 = **$0.40**.
   - [ ] The log has three `item` events, three `write` attempts with distinct `item` keys and result paths, a `join` naming the winner (the most words), and a `route` with `case: 'pass'`.
   - [ ] The canvas shows the map frame with "3 of 3 ok", the winner, and the branch's taken case.
2. **First, with cancellation:** `.gw/routines/blocks-first.ts`.
   - Setup: a parallel with `join: 'first'`.
     - Branch `slow` is an agent step told to "run `sleep 20` with Bash, then write your result".
     - Branch `fast` is the command `echo fast`.
   - [ ] The run ends `done` in under 15 s. `fast` wins (`winner: 1`), and `slow` logs `cancelled`.
   - [ ] `slow`'s manifest shows `ended: 'cancelled'`, and no `claude` process outlives the run (`pgrep -f "claude -p"` finds none).
3. **Call:** `.gw/routines/blocks-call.ts`.
   - Setup: one readonly step writes `topic`. Then a call to `.gw/routines/blocks-child.ts` passes `with: { topic: 'pick.topic' }`. The child declares `inputs: ['topic']` and has one readonly step with `in: ['topic']` and `out: ['line']`.
   - [ ] The parent's log has a `call` event naming a child run. The child folder has `parent.json` and ends `done`. The parent's outputs hold `call.<step>.line`.
   - [ ] `calls.json` is in the parent folder. The canvas's call node links to the child run, which renders.
4. **Refusals, free:**
   - [ ] `gw validate src/node/fixtures/blocks-cycle-a.ts` exits 1 with `call-cycle`.
   - [ ] A routine with two writer branches warns `parallel-writers`.

## Decisions (approved 2026-12-06; were open questions)

1. **A list longer than `max` — Decided (a):** refuse before running any item, flag `limit`, spending $0.
2. **Concurrent writers and `best` over code changes — Decided:** ship the `parallel-writers` warning and default `concurrency: 1` now (`best`/`first` target outputs like plans, reviews, designs). Per-candidate `git worktree` isolation is a small follow-up when needed.
3. **Escalating to a routine — Decided:** keep rejected ("arrives when a routine needs it") until Phase 4's on-call steps define how a routine returns an `Answer`.
4. **A called routine runs as its own child run — Decided:** own run folder, log, `parent.json`, and `?run=` link.
5. **`Routine.inputs` — Decided:** declared on called routines so the validator checks both sides of `with`.

**Settled as defaults (default, review):**
6. **Branch fallbacks.** A **value** branch with no matching case and no `else` fails the run, naming the value, and the validator warns at design time. A **condition** branch with a missing case skips (the if-then idiom).
7. **A `waiting` or `paused` candidate** stops the join whatever its rule, because a person is needed. Other failures follow the rule.
8. **`best` ranks by `Verdict.score`**: a judge's score, or a `check`'s numeric value. It ranks only candidates that pass, and ties go to the earliest. Phase 2's citation rule still applies to a `best` judge.
9. **A candidate's result is its last step's output.** Joins publish `{ results, ok, winner?, result? }` at the block's id, so `fan.result.diff` reads the winner.
10. **Call paths are relative to the repo root**, like `.gw/routines/x.ts`, and may not climb out of it.
11. **`cancelled` is a new `RunState`,** so a loser never reads as failed on the canvas.

**Cut by ponytail:**
- per-item cards on the canvas (the last item's state shows);
- cancelling in-flight judges and person questions;
- per-scope usd tallies for loops inside concurrent items;
- a `gw` command to list child runs (the `call` event and `parent.json` link them);
- worktree isolation (open question 2);
- a dedicated objective or score primitive (the Discussion settled it: map, score, join best by).

## Open questions for the Lead

1. **Child-run link on `call` nodes inside the App Shell (Task D, D12):** Task D sets a call node's link to `?run=<child>`, which hits legacy `/.gw/runs/<child>/` in this repo and fails for any other registered project (or under `gw ui`, which serves `dist/`). Should `Canvas` build `?project=<p>&view=runs&run=<child>` whenever `project` is in `location.search` (falling back to `?run=<child>` on the legacy route)?
2. **CLI editing for `branch` cases and `gw show` tree output (Tasks B & F, D13):** Phase 7's status line deferred `Place.case?: string` in `src/core/edit.ts` to Phase 6; today `add --in <branch>` refuses and `set` blocks `cases`/`else`, so CLI / prompt-bar agents cannot add blocks into an existing `branch` (and `gw show` in Phase 7 Task D only formats `loop` and `parallel`, not `branch` cases/`else` or `map` bodies). Should Task B add `Place.case` (say how `else` is addressed: `--case else` vs `--else`) and Task F add `--case` + `branch`/`map` formatting in `gw show` (and `loadCalls` in `gw show`)?
3. **App Shell `readRoutine` and child runs in `listRuns` (`src/node/projects.ts`, D14):**
   - `readRoutine(project, file)` computes `issues` and `ceiling(r, JUDGE_USD)` without `loadCalls`, so in Design view any routine with `call` shows "No ceiling" and misses `call-*` errors unless Task F wires `loadCalls` into `projects.ts` too.
   - Child runs share `<project>/.gw/runs/`, so `listRuns` lists them alongside parent runs, and while a child run is active it has no `<child>/pid` file, so `listRuns` marks it `stopped` until `end` is written (copying or writing `process.pid` when the parent has a `pid` fixes the live status). Should Task E/F do both?
4. **App Shell Stop (`SIGTERM`) on an active child run (`src/node/gw.ts`, D8):** App Shell Task C's `SIGTERM` handler writes `exit`/`end` `'failed'` to the parent log and kills the process group, leaving an in-flight child run's `log.jsonl` without an `end` line (`stopped`). Keep that, or wire `SIGTERM` through `AbortController` into `run(..., { signal })`?

**Lead answers (2026-12-06; default, review):**
1. Yes. A call node links to `?project=<p>&view=runs&run=<child>` when the URL carries `project`, else `?run=<child>`. Task D.
2. Yes. Task B adds `Place.case?: string`, where `--case else` addresses the else list (one flag, no `--else`). Task F adds `gw add --case <name>` and makes `gw show` print branch cases (`<indent>  [case <name>]`, `[else]`) and map bodies like loop bodies.
3. Yes to both, in Task F: `readRoutine` passes `loadCalls` results to `validate` and `ceiling`; a child run writes the parent's pid to `<child>/pid`, and `listRuns` hides runs that have a `parent.json` (the parent's call node links to them).
4. Wire it through the signal. Task A's `run(…, { signal })` and Task C's session abort already exist for cancellation, so on SIGTERM `gw run --inbox` aborts the controller, the runner ends children `cancelled`, and the handler then writes the parent's stop lines. Task F owns the `gw.ts` change.
