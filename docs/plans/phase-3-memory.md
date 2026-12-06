# Phase 3: Memory (minimum viable), Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking. In this repo the Lead dispatches each task to an agent in Herdr. Agents never commit: the Lead reviews each task and commits it.

**Status: Draft, pending Archie's approval.** This is deliberately the smallest real version. Archie plans a deeper design session on memory later, so everything here is built to be replaced from the inside: each part sits behind one function.

**Goal:** long tasks outlive one context window and one process:
- a fresh attempt starts from a **handoff**: the runner's facts plus the last session's own note, labelled as its claim;
- the **handoff threshold** moves a session that has filled too much of its context window to a fresh session;
- `gw run --resume <run>` continues a run that crashed or paused, rebuilding its state from the run log.

**Architecture:**
- **Run resume** is replay in the pure core: `run(routine, executor, emit, prior?)` takes the run's earlier events and serves recorded step outputs, verdicts and answers from them instead of calling the executor, until it reaches the first effect the log doesn't hold. From there it runs live.
- **Handoffs and the threshold** live in the executor and the host. The host stops a session when its context passes a token mark. The executor asks the finished session for its note through a one-off resume with structured output. It then assembles the handoff from that note and from facts it reads in the run log and the previous manifest, and starts the next session fresh.
- **Budgets and the ceiling are unchanged.** Every extra session, including the note session, spends from the attempt's own budget.

**Tech Stack:** as in phases 1 and 2, with no new dependencies. `git status --porcelain` lists changed files, through `node:child_process`.

**Spec:** the vault note `Projects/graph-wizard/Architecture — trial run.md`, read with `obsidian read path="Projects/graph-wizard/Architecture — trial run.md" vault=brain`. The relevant sections are "Sessions, handoffs and orchestrators", "Guardrails" (durable runs), "Build order" (phase 3) and "System design" (`run(routine, executor, emit, prior?)`, "Durable resume replays the log"). Also `CONTEXT.md` (Attempt, Session, Handoff, Handoff threshold, Run log), and the vault note `Discussion — architecture review.md`, round 3, answers 1 and 6.

## Depends on phase 2

Phase 2 is being built now. Every item below is cited from `docs/plans/phase-2-guardrails.md` at `7117080`, and is ***recheck when phase 2 lands***.

| # | Phase 2 interface | Used by |
|---|---|---|
| Q1 | `Executor` gains `pin(l) → Record<path, sha256>` and `escalate({ at, reason, to }) → Answer \| undefined`. `step` may return `{ escalate, usd, attempt }` | A |
| Q2 | `RunEvent` gains `pinned { loop, files, missing }`, `pin-changed`, `escalation`, `answer { at, answer }`, and `paused` on `exit`, `end` and `RunResult.state` | A |
| Q3 | `Effects.judge(condition, seen) → { score, reason, citations, usd? }` (the Lead passed the `usd?` correction to Task A) | A |
| Q4 | `ExecutorDeps` gains `answer` and `home`. `createExecutor` snapshots roles once into `<run>/roles/`, through `snapshotRoles` in `role-kit.ts` | D |
| Q5 | Host: `settings: 'isolated'` means `--safe-mode`, plus `pluginDir`, `hooks`, `addDirs` and `readonly`. `SessionOutcome.hooks`. `--include-hook-events` is always passed | B, D |
| Q6 | `gw.ts`: `EXIT.paused = 4`; `terminal()` provides both the yes/no `ask` and the escalation `answer` | E |
| Q7 | Manifest fields after phase 2: those in phase 1's P7, plus `pluginDir`, `skills`, `hooks`, `hookEvents`, `unexpected` and `escalation` | D |

Phase 1 interfaces still in use are as reconciled in phase 2's P1 to P9: `RunFolder` and `readLog`, `SessionSpec` and `SessionOutcome`, `DEFAULT_CONTEXT_TOKENS`, `ceiling`, and `EXIT`.

## Global Constraints

- Everything in phases 1 and 2's Global Constraints applies: no new dependencies, types that erase, a pure `src/core`, one writer of `log.jsonl`, no test calling the real `claude`, `CONTEXT.md` terms, and green `npm test`, `npm run lint` and `npm run build` after every task. Small Haiku experiments need no sign-off.
- "A handoff combines the runner's facts (verdict, changed files, failing output) with the agent's own note" (v3). The note is always labelled as the agent's claim (`CONTEXT.md`, Handoff).
- `session: 'fresh'` with a handoff is the default. `resume` gets no handoff, because it keeps its context (`CONTEXT.md`, Attempt).
- "The handoff threshold (on by default) hands a session off when its context passes a share of its window. The runner reads usage from each response" (v3).
- "The event log is the run's checkpoint, and `gw run --resume <run>` rebuilds state from it after a crash" (v3). A resumed run uses its snapshot (`routine.json`, `roles/`), never the source files (`CONTEXT.md`, Snapshot).
- **`main` builds and passes after every task** (Lead, 2026-12-06). A task that changes an interface later tasks consume also makes the minimal compatibility edits: call-site updates, or stubs marked `// <task> replaces this`. That keeps `npm test`, `npm run lint` and `npm run build` green. Each task lists those edits under **Files**.
- The cost ceiling stays true. Note sessions and threshold sessions spend from the attempt's own `budget`, so `ceiling()` doesn't change.

## Review Focus

1. **A crash mid-attempt** leaves an attempt folder but no `output` event. Resume starts the next attempt, and its handoff says the previous one did not finish. It never reuses the folder. Pinned in Task A: `a step with no recorded output runs live on resume`. Pinned in Task D: `a crashed attempt is followed by a new attempt with an unfinished-attempt fact`.
2. **Resuming a finished run** (its log ends `end done`, `failed` or `limit`) is refused with the run's state and exit 1, and nothing is appended. Pinned in Task E: `a finished run cannot be resumed`.
3. **One API response spans several stream lines** that repeat the same usage. The threshold counts each `message.id` once, so it doesn't fire early. Pinned in Task B: `repeated usage lines for one message count once`.
4. **The note session fails** (over budget, an error, or a session that died before it had an id). The handoff goes ahead with the runner's facts and the line "No note: <reason>", and the step continues. Pinned in Task D: `a failed note leaves a facts-only handoff`.
5. **The routine source is edited between the crash and the resume.** The resumed run uses `routine.json` from the run folder. Pinned in Task E: `resume runs the snapshot, not the edited source`.

## Domain model changes (proposed, for the Lead to apply with Task A)

Two definitions in `CONTEXT.md` need widening, because the threshold hands a session on *within* an attempt:

```markdown
**Session**:
One conversation with an inner harness, with a recorded id. An attempt runs in one session, or in several when the handoff threshold hands it on; a resumed attempt continues the previous one.
_Avoid_: agent (for the running thing), thread, chat

**Handoff**:
What one session of a step passes to the next fresh session of that step: between attempts, or within an attempt when the handoff threshold is crossed. It holds the runner's facts (verdict, changed files, failing output) and the agent's own note, labelled as its claim.
_Avoid_: summary (too general), memory (reserve for knowledge that outlives a run)
```

New term:

```markdown
**Resumed run**:
A run continued from its run log after it stopped (a crash, or a pause no one answered). The runner replays the log to rebuild its state, then carries on, appending to the same log.
_Avoid_: restart, rerun, retry (those start again)
```

## File structure

| File | Task | Responsibility |
|---|---|---|
| `src/core/model.ts`, `run.ts`, `conditions.ts`, `core.test.ts`; `src/demo.ts` (`reduce` only) | A | `AgentRun.handoff`; `output` and `resumed` events; failing output on `tests` verdicts; replay through `prior` |
| `src/node/host-claude.ts` (+ test), `src/node/fixtures/fake-claude.mjs`, `src/node/probes/handoff.ts` | B | Context tokens per response, deduped by message id; stopping at `handoffAt`; the context window from the result; a Haiku probe |
| `src/node/run-folder.ts` (+ test) | C | `openRun(dir)`: continue an existing run folder's log |
| `src/node/executor.ts` (+ test) | D | Handoffs (facts and note), sessions within an attempt, changed files, and picking up an existing run folder |
| `src/node/gw.ts` (+ test), `.gw/routines/memory-*.ts`, `README.md` | E | `gw run --resume <id>`, refusing finished runs, the README |

**Order:** A runs alone. Then B and C run in parallel, each in its own worktree at `~/dev/worktrees/graph-wizard-prototype/<task>`. Then D, then E. No two tasks write the same file at the same time.

---

### Task A: Replay and the handoff setting in the core

**Skills:** mattpocock-skills:tdd, codebase-design, superpowers:verification-before-completion, ponytail

**Files:**
- Modify: `src/core/model.ts`, `run.ts`, `conditions.ts`, `core.test.ts`.
- **Compatibility edits:** in `src/demo.ts`, make `usd` optional on the demo's own `output` action, and add `reduce` cases for the logged `output` and `resumed` events. Without them the `Action` union stops compiling. `run()` gains only an optional parameter, and the new fields are optional, so `executor.ts`, `gw.ts` and `live.ts` need no edit.

**Interfaces:**
- Consumes: Q1, Q2 and Q3; the phase 1 `Executor` and `run`.
- Produces:
  ```ts
  // model.ts
  AgentRun += { /** Share of the context window at which a session is handed on to a fresh one. false turns it off. Default 0.6. */
                handoff?: number | false }
  Verdict  += { /** tests only: the tail of the command's output when it failed, at most 4,000 characters. */
                output?: string }

  // run.ts
  export type RunEvent = …
    | { type: 'output'; id: string; output: Record<string, unknown> }   // after every step that succeeds, before claimed/done
    | { type: 'resumed'; after: number }                               // the first line a resumed run appends: the last seq it replayed
  // the verdict event gains usd?: number (the judge's spend, so a replayed verdict still counts it)
  export async function run(r: Routine, exec: Executor, emit?: (e: RunEvent) => void, prior?: RunEvent[]): Promise<RunResult>
  ```

**Replay rules**, in `run()`:
- Recorded inputs are keyed by **what** and **which occurrence**:

  | Key | Recorded as |
  |---|---|
  | `output:<step>#<k>` | the `output` event |
  | `verdict:<at>#<k>` | the `verdict` event, with its `usd` |
  | `answer:<at>#<k>` | phase 2's `answer` event |

  Here `k` counts that step's (or that `at`'s) calls during this run, from 1. Keys make replay independent of the interleaving of `parallel` branches.
- `step(s)`: if `output:<s.id>#<k>` is recorded, use its output, and add the `usd` of the `attempt` events for that step up to that occurrence. Don't call `exec.step`. Otherwise call the executor live.
- `verdict(at, c)`: if recorded, use it, adding its `usd`. Don't evaluate. Recorded `answer`s are served to `escalate` the same way.
- `pin(l)` is always called live. Pins are re-taken on resume (decision 4).
- **Emitting.** While replaying, `emit` is suppressed. At the first live effect, emit `{ type: 'resumed', after: <last prior seq> }` once, then emit normally. Recorded `exit` and `end` events are outputs, never inputs: a run paused at an escalation replays up to that escalation and asks again.
- `ponytail:` with `parallel`, a branch that is still replaying after another has gone live may emit duplicate `step` and `iteration` lines. The canvas tolerates them. Fix this if a real run shows it matters.

**Also:**
- A `tests` verdict that fails carries `output`, the tail of the command's output.
- `demo.ts`'s `reduce` treats a logged `output` event like the demo's own `output` action. Make `usd` optional in the demo's `output` action, so the two share one case. `resumed` adds a line to `log`, "resumed after line <n>".

- [ ] **Step 1: Write the failing tests:**
  ```ts
  test('a successful step logs its output')                               // events include {type:'output', id:'a', output:{x:1}} before 'claimed'
  test('replay serves recorded outputs and verdicts without calling the executor')
  // record a run of loop(a, until check a.done==true) whose 1st iteration fails; truncate prior after the 1st verdict;
  // run again with prior → exec.step called once (iteration 2 only); result deepEquals the uninterrupted run's result
  test('replayed spend counts toward totals and limits')                  // prior attempts usd 0.4 + verdict usd 0.1 → result.usd includes 0.5
  test('nothing is emitted while replaying, then resumed once')           // emitted events start with {type:'resumed', after: <last seq>}; no duplicate 'output'
  test('a step with no recorded output runs live on resume')              // prior has 'attempt' for a#1 but no 'output' → exec.step called for a
  test('a paused escalation asks again on resume')                        // prior ends escalation, exit paused, end paused → escalate called once
  test('a failing tests verdict carries the output tail')                 // command output 'x'.repeat(5000)+'END' → verdict.output length 4000, ends 'END'
  ```
- [ ] **Step 2: Run `npm test`.** Expected: the new tests fail.
- [ ] **Step 3: Implement.** Use one occurrence counter per key prefix. Build the lookup with `prior.filter` into Maps of arrays, shifting from each as it is used.
- [ ] **Step 4: Verify.** All phase 1 and 2 core tests pass, and `npm test`, `npm run lint` and `npm run build` exit 0. `npm run dev` still animates the demo, checked by a headless Chrome screenshot.
- [ ] **Step 5: Report to the Lead,** with the domain model changes above.

### Task B: Context usage and the threshold stop in the host (worktree)

**Skills:** mattpocock-skills:tdd, superpowers:using-git-worktrees, codebase-design, superpowers:verification-before-completion, ponytail

**Files:**
- Modify: `src/node/host-claude.ts`, `src/node/host-claude.test.ts`, `src/node/fixtures/fake-claude.mjs`.
- **Compatibility edits: none.** The new `SessionOutcome` fields are optional, so the fake hosts in `executor.test.ts` and `gw.test.ts` still type-check. The new `ended` value `'handoff'` falls into the executor's existing non-success branch until Task D handles it.

The fake gains a scenario, `grow`, which emits assistant lines whose `message.usage` grows, with each `message.id` repeated on 2 or 3 lines, then a result whose `modelUsage` holds a `contextWindow`.
- Create: `src/node/probes/handoff.ts`, a Haiku probe run by hand.

**Interfaces:**
- Consumes: Q5, and phase 1's `SessionSpec` and `SessionOutcome`.
- Produces:
  ```ts
  SessionSpec    += { handoffAt?: number }   // tokens; stop the session once one response's context reaches it
  SessionOutcome += {
    contextTokens?: number                   // the largest context of any response: input + cache_read + cache_creation input tokens
    contextWindow?: number                   // the largest modelUsage[*].contextWindow on the result line
  }
  SessionOutcome['ended'] gains 'handoff'    // stopped at handoffAt; usd is whatever was reported, maybe 0
  ```

**Behaviour:**
- Track `contextTokens` from every `assistant` line with `message.usage`, keeping only the first line per `message.id`.
- When `contextTokens >= handoffAt`, send SIGTERM, the same way phase 1 enforces the minute budget, and end as `handoff`.
- With no result line after a threshold stop, `usd` is unknown. Report `usd: 0` and `error: 'stopped at the handoff threshold before a result'`. The cost is then made up by the attempt's budget accounting in Task D (decision 6).

- [ ] **Step 1: Write the failing tests:**
  ```ts
  test('context tokens are the largest response, each message counted once')   // grow scenario → contextTokens === expected max, not a sum
  test('repeated usage lines for one message count once')                     // id repeated 3× with usage 50k → contextTokens 50k
  test('crossing handoffAt stops the session as handoff')                     // handoffAt 60k, grow to 90k → ended 'handoff', process gone
  test('the context window comes from the result')                            // contextWindow === 200000
  ```
- [ ] **Step 2: Run `node --test src/node/host-claude.test.ts`.** Expected: the new tests fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Verify.** `npm test`, `npm run lint` and `npm run build` exit 0.
- [ ] **Step 5: Run the handoff probe** on Haiku (a few cents; no sign-off needed). `src/node/probes/handoff.ts` calls `start` and `resume` directly, in a temp dir, with `settings: 'isolated'`, `model: 'haiku'`, `effort: 'low'` and a budget of `{ usd: 0.10, turns: 6, minutes: 2 }`.

  | Check | Setup | Pass when |
  |---|---|---|
  | **usage** | a session that reads three files | `contextTokens > 0`, `contextWindow` is set, and the transcript's assistant lines carry `message.usage` |
  | **stop** | the same session with `handoffAt` set just above the first response's context | `ended === 'handoff'`, and the session id is known |
  | **note** | `resume(id)` of the stopped session, with `jsonSchema { note: string, suggestedSkills: string[] }` and the handoff prompt from Task D | `structured.note` names the files read. Resuming a session stopped mid-turn works under `--safe-mode` |

  If **note** fails because the stopped session can't be resumed, record that. Task D's fallback for a threshold stop is then a facts-only handoff (decision 3).
- [ ] **Step 6: Report to the Lead** with the worktree path and the probe output.

### Task C: Reopen a run folder (worktree)

**Skills:** mattpocock-skills:tdd, superpowers:using-git-worktrees, codebase-design, superpowers:verification-before-completion, ponytail

**Files:** Modify `src/node/run-folder.ts` and `src/node/run-folder.test.ts`. **Compatibility edits: none** (`openRun` is a new export; `createRun` is unchanged).

**Interfaces:**
- Consumes: phase 1's `RunFolder`, `createRun` and `readLog`.
- Produces:
  ```ts
  /** An existing run folder, whose append continues after the log's last seq. Throws if dir has no routine.json. */
  export function openRun(dir: string): RunFolder & { routine: Routine; log: LogLine[] }
  ```

- [ ] **Step 1: Write the failing tests:**
  ```ts
  test('openRun continues the log after its last seq')     // create, 3 appends, openRun, 1 append → seqs [0,1,2,3]
  test('openRun after a torn line continues from the last whole one')   // torn 4th line → next seq 3, and the torn text stays (append-only)
  test('openRun returns the snapshot routine')
  test('openRun refuses a folder with no routine.json')
  ```
- [ ] **Step 2: Run the test file.** Expected: it fails.
- [ ] **Step 3: Implement.** Share the `append` and `attemptDir` code with `createRun`; don't copy it.

  `ponytail:` the torn text stays in the file, and `readLog` already skips it. Write the new line on a fresh line: if the file doesn't end in `\n`, prefix one.
- [ ] **Step 4: Verify.** `npm test`, `npm run lint` and `npm run build` exit 0.
- [ ] **Step 5: Report to the Lead** with the worktree path.

### Task D: Handoffs, sessions within an attempt, and picking up a run

**Skills:** mattpocock-skills:tdd, codebase-design, superpowers:verification-before-completion, ponytail

**Files:** Modify `src/node/executor.ts` and `src/node/executor.test.ts`. **Compatibility edits: none.** `ExecutorDeps` and the `Executor` it returns are unchanged, so `gw.ts` keeps working. Existing tests whose fake hosts return a second session must add `contextTokens` where they assert on it.

**Interfaces:**
- Consumes: Task A's `AgentRun.handoff` and `Verdict.output`; Task B's `handoffAt`, `contextTokens`, `contextWindow` and `'handoff'`; Task C's `openRun` (the executor gets a `RunFolder` either way); `readLog` (phase 1); Q4, Q5 and Q7.
- Produces:
  ```ts
  export const DEFAULT_HANDOFF = 0.6           // share of the window; default, review
  export const DEFAULT_WINDOW = 200_000        // tokens, until a result reports the model's window
  export const MAX_SESSIONS = 3                // per attempt; default, review
  export const NOTE_USD = 0.10                 // cap on one note session, taken from the attempt's remaining budget
  // createExecutor(d) also works on a reopened run folder: it continues attempt numbers and session ids from the manifests already there
  ```

**Behaviour:**
- **Picking up a run.** `createExecutor` scans `<run>/<step>/<n>/manifest.json` to seed the per-step attempt counters and the last session id. It reuses `<run>/roles/` if present, and doesn't snapshot again (Q4). An attempt folder with no `result.json` and a manifest whose `ended` isn't `success`, or with no manifest at all, is an **unfinished attempt**.
- **Changed files.** At the end of every session, run `git status --porcelain` in `repo` and record the paths as `changed` in the manifest. If the folder isn't a git repo, record `changed: null`.
- **When a handoff is built.** A handoff is built when an agent attempt starts with `session` other than `'resume'` and this step has an earlier attempt. It is also built when a session ends as `handoff` (the threshold) and the attempt has a session left.
- **The facts** are read from the run log (`readLog(d.run.dir)`) and the previous manifest, never from terminal text. All are under "## Facts (checked by the runner)":
  - the previous attempt's number, how it ended, and its result `status` (or "did not finish: the run stopped" for an unfinished attempt);
  - every `verdict` event after the previous attempt's `attempt` event: its label, pass or fail, detail, and `output` tail;
  - the previous session's `changed` files.
- **The note:**
  1. Call `host.resume(previousSession, { … settings as the step, jsonSchema: { type: 'object', properties: { note: { type: 'string' }, suggestedSkills: { type: 'array', items: { type: 'string' } } }, required: ['note'] }, budget: { usd: min(NOTE_USD, remaining), turns: 3, minutes: 2 }, transcript: <prev dir>/handoff-transcript.jsonl })`.
  2. The prompt is the **handoff text** (decision 1): the body of `~/.claude/skills/handoff/SKILL.md`, read once at `createExecutor`, without its frontmatter. Then: "Return the document in the `note` field and the skills in `suggestedSkills`, instead of saving a file. The next session is attempt <n> of step <id>." If the skill is missing, use a built-in copy of its four rules: summarise for a fresh agent; name suggested skills; reference artifacts by path rather than repeat them; redact secrets.
  3. Write the note to `<prev dir>/handoff-note.md`. Put it under "## Note from session <id> (its own claim, not checked)", with the suggested skills listed below.
  4. On any failure, write "No note: <reason>" instead.
- **Where the handoff goes.** The assembled handoff is written to `<attempt dir>/handoff.md`. It is added to `instructions.md` as a section, "## Handoff", after the context sources and before the result contract, and counts toward the context cap.
- **The threshold.** `handoffAt = (a.handoff ?? DEFAULT_HANDOFF) × (last contextWindow seen for this model ?? DEFAULT_WINDOW)`. With `handoff: false` it isn't set.
  - When a session ends as `handoff`: get the note (above), build the handoff, then start a **fresh** session in the **same attempt**, with the budget left. That is `usd − spent`, `turns − used` and `minutes − elapsed`; the note's spend counts as spent.
  - Each session's transcript is `transcript-<k>.jsonl`. The first stays `transcript.jsonl`, for phase 1 compatibility.
  - After `MAX_SESSIONS` sessions, the attempt fails with "handed off <MAX_SESSIONS> times without finishing".
  - Spend from a threshold stop that reported `usd: 0` counts its cost as unknown. The manifest records `usdUnknown: true` for that session, and the attempt's remaining usd budget is reduced by `NOTE_USD` as a conservative stand-in (decision 6).
- **Manifest** gains `sessions: [{ session, ended, usd, turns, contextTokens, contextWindow, changed, transcript, usdUnknown? }]` (the existing top-level fields describe the last session), plus `handoff: 'handoff.md' | null` and `note: { session, ok, usd } | null`.

- [ ] **Step 1: Write the failing tests** (fake host; the fake `start` and `resume` script `ended`, `contextTokens` and `structured`):
  ```ts
  test('a fresh retry gets a handoff with facts and the agent note')     // attempt 2 instructions contain '## Facts (checked by the runner)', the failing verdict detail and its output tail, and '(its own claim, not checked)'
  test('resume attempts get no handoff')                                  // session 'resume' → no '## Handoff' in instructions
  test('the note comes from resuming the finished session once')         // host.resume called with attempt 1's session and a jsonSchema with 'note'
  test('a failed note leaves a facts-only handoff')                       // resume → ended 'error' → handoff contains 'No note: '
  test('changed files are recorded, or null outside git')
  test('crossing the threshold continues the attempt in a fresh session')  // start#1 ended 'handoff' → note → start#2 → result read; one attempt, manifest.sessions length 2
  test('later sessions get only the budget left')                         // budget usd 1; session 1 spent 0.7, note 0.05 → session 2 budget.usd 0.25
  test('handoff false never sets handoffAt')
  test('after MAX_SESSIONS handoffs the attempt fails')
  test('a reopened run continues attempt numbers and sessions')           // run folder with a/1 and a/2 manifests → next attempt dir a/3; resume uses a/2's session
  test('a crashed attempt is followed by a new attempt with an unfinished-attempt fact')   // a/2 has instructions only → a/3 handoff says attempt 2 did not finish
  ```
- [ ] **Step 2: Run `node --test src/node/executor.test.ts`.** Expected: the new tests fail.
- [ ] **Step 3: Implement.** Keep the handoff in one function, `handoffFor(step, prev): Promise<{ text: string; noteUsd: number }>`. That is the seam Archie's later memory design replaces.
- [ ] **Step 4: Verify.** All phase 1 and 2 executor tests pass, and `npm test`, `npm run lint` and `npm run build` exit 0.
- [ ] **Step 5: Report to the Lead.**

### Task E: `gw run --resume`, and the README

**Skills:** mattpocock-skills:tdd, codebase-design, superpowers:verification-before-completion, ponytail

**Files:**
- Modify: `src/node/gw.ts`, `src/node/gw.test.ts`, `README.md`.
- Create: `.gw/routines/memory-retry.ts` and `.gw/routines/memory-threshold.ts` for the acceptance test.
- **Compatibility edits: none** (the last task).

**Interfaces:**
- Consumes: Task A's `run(…, prior)`, Task C's `openRun`, Task D's `createExecutor` on a reopened folder, and Q6.
- Produces: the CLI form `gw run --resume <run-id> [--yes] [--json] [--claude-bin <path>]`, with no file argument.

**Behaviour:**
- `--resume` opens `.gw/runs/<id>/` with `openRun`. If the log's last `end` is `done`, `failed` or `limit`, it refuses, saying "run <id> already ended <state>", exits 1, and appends nothing. It goes ahead if the log has no `end` (a crash), or ends `paused` or `waiting`.
- It validates the **snapshot** routine, and shows the ceiling and the spend so far (the sum of `usd` from logged `attempt` and `verdict` events). It asks for confirmation by the same rule as a new run.
- It calls `run(routine, executor, folder.append, log.map((l) => l.event))`, and exits by `EXIT` as usual.
- **README:** under "The model", describe handoffs, the threshold (`handoff`, default 0.6, `false` turns it off) and resumed runs. Under "Run it", add `gw run --resume <id>`.

- [ ] **Step 1: Write the failing tests** (fake binary, temp repo):
  ```ts
  test('a crashed run resumes and finishes')               // log with a/1 output then nothing → --resume runs the rest; log has 'resumed' then 'end'
  test('a paused run resumes and asks again')              // stdin 'y\n' → answer logged after 'resumed'; exit 0
  test('a finished run cannot be resumed')                 // end done → exit 1, log line count unchanged
  test('resume runs the snapshot, not the edited source')  // edit the source routine file → resumed run follows routine.json
  test('an unknown run id exits 1 with the runs folder named')
  ```
- [ ] **Step 2: Run `node --test src/node/gw.test.ts`.** Expected: the new tests fail.
- [ ] **Step 3: Implement,** and write the two acceptance routines.
- [ ] **Step 4: Update `README.md`.**
- [ ] **Step 5: Verify.** `npm test`, `npm run lint` and `npm run build` exit 0.
- [ ] **Step 6: Report to the Lead.**

---

## Phase acceptance test (small Haiku runs; no sign-off needed)

Use `model: 'haiku'`, `effort: 'low'` and `budget: { usd: 0.15, turns: 6, minutes: 3 }`. The total is about $0.50. Watch each run on the canvas at its `?run=` URL.

1. **Handoff on a retry:** `.gw/routines/memory-retry.ts`.
   - Setup: a loop, `limits: { iterations: 2 }`, `until: tests('node --test memory/check.test.mjs')`, `pin: ['memory/check.test.mjs']`. The test needs `memory/answer.txt` to contain `42`. The prompt says to write the answer, but only the failing test output gives it.
   - [ ] Attempt 2's `handoff.md` holds the facts: the failing verdict and its output tail mentioning `42`, and `changed` listing `memory/answer.txt`. It also holds a note headed "(its own claim, not checked)", which came from resuming session 1.
   - [ ] The loop exits done on iteration 2. The manifest shows `handoff: 'handoff.md'` and `note.ok: true`.
2. **The threshold:** `.gw/routines/memory-threshold.ts`.
   - Setup: one step with `handoff: 0.12`, so the threshold falls just above the start of a Haiku safe-mode session (the exact share comes from Task B's probe), and a prompt to read five repo files one by one, then write a summary.
   - [ ] The manifest has two or more `sessions`, the first `ended: 'handoff'`. `transcript-2.jsonl` exists, and the second session's instructions hold a `## Handoff` section.
   - [ ] The step finishes in one attempt.
3. **Run resume:** start `memory-retry.ts` and kill `gw` with `kill -9 <pid>` while attempt 1 runs.
   - Then `gw run --resume <id> --yes`.
   - [ ] The log has `resumed` and then `end`. Attempt 2's handoff says "attempt 1 did not finish". The canvas shows the resumed run through to the end.
   - [ ] Running `gw run --resume <id>` again is refused, with exit 1.

## Claude CLI facts phase 3 relies on

Checked against `claude` **2.1.337** and `@anthropic-ai/claude-agent-sdk@0.3.263/sdk.d.ts`, as in phase 1. Task B's probe confirms the unverified rows.

| # | Fact | Evidence | Status |
|---|---|---|---|
| 1 | Every `assistant` stream line carries `message.usage` (input, cache creation, cache read and output tokens). One response spans several lines that repeat the same usage | phase 1 fact 9; a local transcript had 26 lines over 14 `message.id`s | Supported. Dedupe by `message.id` |
| 2 | A response's context is its `input_tokens + cache_read_input_tokens + cache_creation_input_tokens` | `sdk.d.ts` `BetaMessage.usage` | Supported (by the API's definition of input) |
| 3 | `result.modelUsage[model].contextWindow` gives the window | `sdk.d.ts` `ModelUsage.contextWindow` | Supported. Known only after the first result, hence `DEFAULT_WINDOW` |
| 4 | `--resume <id>` continues a session; `--json-schema` returns `structured_output` | phase 1 facts 4 and 5; phase 1 runs | Supported. **Unverified:** resuming a session killed mid-turn, under `--safe-mode` (probe check **note**) |
| 5 | `--autocompact <auto\|tokens>` sets the auto-compact window | `--help` | Not used. The threshold (0.6) is meant to fire before Claude Code's own compaction. **Unverified** where `auto` compacts |
| 6 | `--system-prompt-snapshot` is on by default, so a resumed session keeps its first instructions | phase 1 fact 16 | The note session sees the attempt's own instructions, which is what's wanted |

## Open questions (for Archie, each with a recommendation)

1. **The agent's note: Archie's `handoff` skill, or a plain instruction?** The skill exists (`~/.claude/skills/handoff` links to `~/.agents/skills/handoff/SKILL.md`, 15 lines). It is set to `disable-model-invocation: true`, so only a person can call it. It saves to the OS temp directory, and safe mode wouldn't load it anyway. Loading it as a real skill would mean a plugin, a `/handoff` invocation and a file-path override.
   **Recommendation:** use the skill's *text* as the note prompt, read once per run, with the save location replaced by structured output. It's still his skill, so edits to it flow through, with none of the loading machinery. There's a built-in copy for machines without it.
2. **Where the threshold is set.** The typed model has no field for it. The plan adds `AgentRun.handoff?: number | false`, per step, defaulting to 0.6 of the window, and leaves a routine-wide default for later. **Recommendation:** per step now; 0.6 is a default for review.
3. **What a threshold stop costs.** A session killed at the threshold may have reported no cost. The plan subtracts `NOTE_USD` as a stand-in and marks `usdUnknown`. The alternative is reading the token counts and pricing them, which needs a price table (the CLI owns pricing). **Recommendation:** the stand-in now; revisit if the probe shows the result line usually arrives before the process exits.
4. **Pins on a resumed run.** `pinned` events carry file names, not hashes, so a resume re-takes the loop's pins. A change made while the run was down would go unseen. Adding hashes to the event fixes that. It would touch phase 2's Task A, so it isn't proposed now. **Recommendation:** re-pin and log it (`resumed` precedes it); add hashes in the deeper design session.
5. **Minute limits on a resumed run.** A loop's minute limit counts from its own start, which on replay is the resume time. The time the run was down doesn't count. **Recommendation:** accept for the minimum version.
6. **The note's spend comes from the next session's budget,** so the cost ceiling holds unchanged. The cost is that a note can squeeze a small budget. **Recommendation:** yes; `NOTE_USD` is 0.10.

**Deferred to Archie's memory design session:**
- memory that outlives a run (lessons, a wiki);
- handoffs between different steps;
- the orchestrator deciding when to hand off (phase 4);
- smarter facts (diff content, the test names that failed);
- pin hashes for resumed runs.

**Cut by ponytail:**
- a separate handoff module (one function in the executor is the seam);
- loading the handoff skill as a skill;
- a price table for unknown cost;
- exact replay of minute limits;
- dedupe of replayed lines in `parallel`.
