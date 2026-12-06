# Phase 2: Guardrails, Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking. In this repo the Lead dispatches each task to an agent in Herdr. Agents never commit: the Lead reviews each task and commits it.

**Status: Approved, builds after phase 1's acceptance run.** Archie answered the open questions on 2026-12-06. The **Depends on phase 1** items were reconciled against `main` at `ce8ebc5` (phase 1 Tasks A to D). Items for Tasks E and F are marked *recheck when E/F land*.

**Goal:** make unattended runs safe to leave, with four guardrails:
- **Pinning.** A loop's bar can't move under it.
- **Escalation.** Any agent or gate can hand a decision to a person, and the default when no one answers is pause.
- **Judges.** A judge sees only what it declares it inspects, and its verdict must cite evidence the runner can check.
- **`isolated` settings.** A step loads only its role's skills and hooks.

**Architecture:** The policy lives in the pure core:
- when to pin and compare;
- when to escalate and what an answer does;
- that a paused run ends as `paused`.

Everything that touches files, the terminal or Claude Code stays behind the `Executor` seam, which gains two effects: `pin` and `escalate`. A new node module, `role-kit.ts`, snapshots each role, with its skills and hooks, into the run folder at run start. That snapshot gives a run in progress the role versions it started with, and it supplies the plugin folder an isolated session loads.

**Tech Stack:** as in phase 1. Plus `node:crypto` (sha256) and `fs.globSync` (Node 22+; Node 26.11.1 is installed). No new dependencies.

**Spec:** the vault note `Projects/graph-wizard/Architecture — trial run.md`, read with `obsidian read path="Projects/graph-wizard/Architecture — trial run.md" vault=brain`. The relevant sections:
- Guardrails;
- Agents (the `settings` row);
- Sessions;
- System design;
- "Building blocks, typed first".

Also read:
- `CONTEXT.md` (Pinned, Escalation, Verdict, Manifest, Proposal);
- `docs/adr/0001`;
- the vault notes `Review — architecture v2 against the research.md` (gaps 2, 3, 7, 8 and 9) and `Discussion — architecture review.md` (round 3, answers 2, 3 and 7).

## Depends on phase 1

Every item below is cited from `docs/plans/phase-1-a-loop-that-really-runs.md`. If the real code differs, the Lead adjusts this plan before dispatch.

| # | Phase 1 interface | Used by | Against `main` at `ce8ebc5` |
|---|---|---|---|
| P1 | `Executor` in `src/core/run.ts`: `step(step, ctx) → { output?, usd?, attempt? }`, plus `open?` and `now?`. `Effects` (`command`, `judge(criteria, seen) → {score, reason}`, `approve`) lives in `src/core/conditions.ts` | A | **Matches** |
| P2 | `RunEvent` (`iteration`, `step`, `attempt`, `verdict`, `exit`), with exit state and `RunResult.state` both `'done' \| 'limit' \| 'failed' \| 'waiting'` | A, D | **Matches** |
| P3 | The typed v3 `model.ts`: `Loop.pin`, `Gate.onFail: 'retry' \| 'stop' \| Escalation`, `Routine.escalation`, `Escalation`, `Result.status: 'escalate'` with `escalate: { reason, to? }`, the judge condition `{ criteria, inspects, sees?, threshold?, role?, model? }`, `Evidence`, `Role`, `RunState` including `'paused'`. `Verdict` has no `inspects` or `citations` yet | A, C, E | **Matches.** Task A adds the two `Verdict` fields |
| P4 | Validator rule `not-yet` in `validate.ts`. It rejects `Routine.escalation` (reported at the routine's name), a gate that escalates, and `Loop.pin`, each as phase 2. It also rejects channels and `workers` (phase 4), and branch, map, call and other joins (phase 6). Rule `id-format` exists | A | **Differs:** phase 1 rejects all escalation, so no rule yet names `to.step`, `to.routine` or `inspects: ['app']`. Task A **adds** those rules; it doesn't keep them |
| P5 | `RunFolder { id, dir, append, attemptDir }`, `createRun(root, routine)` writing `routine.json`, `readLog(dir)` and `LogLine`. `attemptDir` throws on an unsafe step id | C, E | **Matches** |
| P6 | Host `SessionSpec { cwd, prompt, instructionsFile, settings, model?, effort?, budget?, jsonSchema?, tools?, transcript, bin? }` and `SessionOutcome { session, ended, usd, turns, loaded?, structured?, error? }`. `session` is `''` when Claude died before reporting one. `isolated` passes `--setting-sources project,local --strict-mcp-config` as separate arguments, and every session has `--dangerously-skip-permissions`. Fake scenarios: `success`, `max_turns`, `max_budget`, `sleep`, `crash`, `not_logged_in` | B | **Matches**, with these details noted |
| P7 | `createExecutor(ExecutorDeps { repo, run, routine, host, ask: (q: string) => Promise<boolean>, judgeUsd })`; role frontmatter hand-parsed inside `executor.ts`; roles read from `.gw/roles/<role>.md` per attempt; the judge as a `start` with `jsonSchema {score, reason}` and tools `Read, Grep, Glob`; the manifest fields | E | *Recheck when E lands* (in progress; consistent so far) |
| P8 | `gw.ts`: `run`, `validate`, `--yes`, `--json`, `--claude-bin`; exit codes 0, 2, 3 and 1; prompts through `node:readline` | F | *Recheck when F lands* |
| P9 | `src/live.ts` exports `parseLog`, `toActions(lines, after)`, `fetchRoutine`, `follow(runId, onAction)`, `useRunLog`, and its own copy of `LogLine`. `toActions` passes each `RunEvent` through as a demo `Action`, adding `{type:'done', state}` after a non-done exit. The canvas state comes from `reduce` and `Live` in **`src/demo.ts`**. `reduce` maps any exit state other than done, limit or waiting to `failed`. In `App.tsx`, `Source.paused` means the demo playback is paused | D | **Differs from the plan:** the new events need cases in `src/demo.ts`'s `reduce`, not in `live.ts`. Task D's scope changes accordingly |

## Global Constraints

- Everything in phase 1's Global Constraints still applies: no new dependencies, types that erase, a pure `src/core`, one writer of `log.jsonl`, no test calling the real `claude`, `CONTEXT.md` terms, and green `npm test`, `npm run lint` and `npm run build` after every task.
- "If one changes, the exit fails, the change is flagged and the loop pauses" (v3 Guardrails, Pinning).
- "The default fallback is pause" (v3 Guardrails, Escalation).
- "A run in progress keeps the version it started with" (`CONTEXT.md`, Proposal). This applies to the routine and to its roles.
- "`isolated` by default: only what the role declares loads, so no inherited hook adds unseen context. `inherit` is opt-in, and hook output is recorded when used" (v3 Agents).
- The repo's own `AGENTS.md` and `CLAUDE.md` are never edited (v3). Archie, 2026-12-06: per-agent instructions are set in Graph Wizard, and the repo's own docs still reach the agent.
- `escalate` takes a person target in phase 2 (Archie, 2026-12-06). Escalating to an agent is a later feature, designed with phase 4's on-call steps. Routine targets need `call` (phase 6).

## Review Focus

Each of these is pinned to a test in the task that owns it.

1. **An agent adds a new file matching a pinned glob,** such as a second test file. That counts as a change, not a no-op. Pinned in Task A: `a new file under a pinned glob counts as a change`, with the fake `pin` returning an extra key. The same holds in Task E: `pin hashes the glob's matches, so a new match changes it`.
2. **A pin that matches nothing.** It is flagged at loop start, so a typo doesn't silently pin nothing. Pinned in Task A: `a pin that matches nothing is flagged at loop start`. Pinned in Task E: `an unmatched pattern hashes as absent`.
3. **A judge cites a path outside its scope** (`../`, an absolute path, or `.gw/runs/` when it doesn't inspect the transcript). The citation is rejected, and a verdict with no valid citation fails. Pinned in Task E: `citations outside the judge's scope are rejected`.
4. **An escalation in an unattended run** (stdin closed, under cron). The run ends `paused` with exit 4 and never hangs. Pinned in Task F: `an unanswered escalation ends the run paused with exit 4`.
5. **A role names a skill that doesn't exist.** The run fails at start, naming the skill and the paths searched, before any money is spent. Pinned in Task C: `a missing skill fails the snapshot with the paths searched`. Pinned in Task F: `gw validate reports a missing role skill`.

## Domain model changes (applied to `CONTEXT.md`, 2026-12-06)

```markdown
**Snapshot**:
The run's own copy of its routine and roles (with their skills and hooks), taken when the run starts. A run reads only its snapshot, so edits made during a run take effect from the next one.
_Avoid_: freeze, cache

**Citation**:
A quote a judge gives for its verdict, with the file or transcript it came from. The runner checks that the quote is there before the verdict counts.
_Avoid_: evidence (reserve for what a judge inspects), source
```

**Pinned** was reworded to say where the defaults come from: "By default the routine snapshot, the loop's conditions and limits, and the paths the author lists are pinned when it starts; the author adds paths, since what a command reads can't be seen."

The term for a step that runs only when called (**on-call step**) is proposed in phase 4, not now.

## File structure

| File | Task | Responsibility |
|---|---|---|
| `src/core/model.ts`, `run.ts`, `conditions.ts`, `validate.ts`, `core.test.ts`, the demo executor in `src/demo.ts` | A | `Answer` and `Citation` types; pin and escalation policy in the runner; the `paused` state; judge verdicts carrying `inspects` and citations; validator rules |
| `src/node/host-claude.ts` (+ test), `src/node/fixtures/fake-claude.mjs` | B | Full isolation flags, `--plugin-dir`, hook events, read-only judge permissions |
| `src/node/role-kit.ts` (+ test) | C | Snapshot roles, skills and hooks into `<run>/roles/<name>/`, one plugin folder per role |
| `src/demo.ts` (`reduce`, `Live`), `src/live.test.ts`, `src/App.tsx`, `src/nodes.tsx` | D | The canvas shows pinned, changed, escalated, answered and paused, plus `inspects` beside verdicts |
| `src/node/executor.ts` (+ test) | E | The `pin` and `escalate` effects, enforced judges with citation checks, isolated sessions, manifest additions |
| `src/node/gw.ts` (+ test), `src/node/fixtures/guardrails-*.ts`, `.gw/routines/guardrails-*.ts`, `README.md` | F | Terminal answers, exit code 4, role checks in `validate`, the README |

**Order:** A runs alone. Then B, C and D run in parallel (D is the only one touching `src/demo.ts` at that point), each in its own worktree at `~/dev/worktrees/graph-wizard-prototype/<task>`. Then E, then F. No two tasks write the same file.

---

### Task A: Pin, escalation and judge policy in the core

**Skills:** mattpocock-skills:tdd, codebase-design, superpowers:verification-before-completion, ponytail

**Files:** Modify `src/core/model.ts`, `run.ts`, `conditions.ts`, `validate.ts` and `core.test.ts`, plus **only the demo executor** in `src/demo.ts` (the `exec: Executor` object), which must implement the new effects. Task D edits `reduce` and `Live` in the same file later; A and D never run at once.

**Interfaces:**
- Consumes: P1, P2, P3 and P4.
- Produces:
  ```ts
  // model.ts (additive)
  export type Answer = { decision: 'continue' | 'stop'; note?: string; by: string }
  export type Citation = { source: 'file' | 'transcript'; path: string; line?: number; quote: string }
  // Verdict gains: inspects?: Evidence[]; citations?: Citation[]

  // run.ts: the Executor seam
  export type Executor = Effects & {
    step: (step, ctx: { iteration; outputs }) => Promise<{ output?; usd?; attempt?; escalate?: { reason: string; to?: Escalation['to'] } }>
    /** Fingerprints of everything pinned for this loop: path → sha256. Called at loop start and before every exit. */
    pin: (l: Loop) => Promise<Record<string, string>>
    /** Asks the target. undefined: no one answered. */
    escalate: (e: { at: string; reason: string; to: Escalation['to'] }) => Promise<Answer | undefined>
    open?; now?
  }
  // Effects.judge becomes:
  judge: (c: Extract<Condition, { kind: 'judge' }>, seen: Record<string, unknown>) =>
    Promise<{ score: number; reason: string; citations: Citation[] }>
  // RunEvent gains:
  | { type: 'pinned'; loop: string; files: string[]; missing: string[] }   // missing: keys whose hash is 'absent'
  | { type: 'pin-changed'; loop: string; changed: string[] }
  | { type: 'escalation'; at: string; reason: string; to: Escalation['to'] }
  | { type: 'answer'; at: string; answer: Answer | null }
  // the exit event state and RunResult.state gain 'paused'
  ```

**Behaviour:**
- **Pins.**
  - At loop start, the runner calls `pin(l)` and emits `pinned`.
  - Before every exit of the loop (its `until` holding, a gate stop, a limit), it calls `pin(l)` again and diffs: changed, added or removed keys.
  - On any difference, it emits `pin-changed`. The exit fails with a deterministic verdict, `pinned files changed: <paths>`, and the runner escalates to `routine.escalation?.to ?? { person: 'owner' }`.
- **Escalation.** The target is the answer's `to`, else `routine.escalation.to`. With no target, or no answer, the runner applies `routine.escalation?.fallback ?? 'pause'`.
  - `pause` ends the run as `paused`.
  - `stop` ends the run as `failed`, with the reason `escalation unanswered: <reason>`.
  - An answer of `stop` always ends the run `failed`, with the note.
  - **What `continue` means, by source:**
    - **After a pin change:** re-fingerprint (the change is accepted) and keep iterating. This exit still failed.
    - **After a gate escalation:** the gate passes with authority `human`.
    - **After an agent's `escalate` result:** `outputs[step] = { answer: note, answeredBy: by }`, and the flow goes on. There is no extra attempt (decision 2).
- **Judges.** The verdict carries `inspects` and `citations`. A judge with no citations fails with "no citation", whatever its score.

**Validator:**
- Lift `not-yet` for `Gate.onFail` as an escalation, `Routine.escalation` and `Loop.pin`.
- Add `not-yet` for `to: { step }` ("escalating to an agent arrives with on-call steps", phase 4), `to: { routine }` (phase 6) and `inspects` containing `'app'` ("arrives when a routine needs it").
- New warning `pin-tests`: the loop's `until` or a gate in its body has a `tests` condition and the loop has no `pin`. Message: "`tests` reads files Graph Wizard can't see; list them in `pin` so an agent can't change the bar".

- [ ] **Step 1: Write the failing tests** (the fake executor's `pin` returns scripted maps, one per call):
  ```ts
  test('a pinned change fails the exit, is logged and escalates')     // 2nd pin() differs → events include pin-changed, escalation; until never reported done
  test('a new file under a pinned glob counts as a change')           // 2nd pin() has an extra key → pin-changed.changed includes it
  test('continuing after a pin change accepts it and keeps iterating')// escalate → {decision:'continue'} → next iteration runs; 3rd pin() compared to 2nd
  test('an unanswered escalation pauses by default')                  // escalate → undefined → result.state 'paused', last exit state 'paused'
  test('fallback stop ends the run failed with the reason')           // routine.escalation.fallback 'stop' → state 'failed', reason /escalation unanswered/
  test('an agent escalation records the answer and goes on')          // step returns {escalate:{reason:'which db?'}} → outputs.step.answer === note; next block runs
  test('a gate escalation that continues passes with human authority')
  test('a judge with no citation fails whatever its score')           // effects.judge → {score:1, citations:[]} → pass false, detail /no citation/
  test('escalation and pin are allowed; step and routine targets are not yet')  // rules: no not-yet for pin; 'error:not-yet:<id>' for to.step (phase 4), to.routine (phase 6), inspects app
  test('a tests exit with nothing pinned warns')                      // 'warning:pin-tests:<loop>'
  test('a pin that matches nothing is flagged at loop start')         // pin() → {'nope/**':'absent'} → pinned event missing deepEquals ['nope/**']
  ```
- [ ] **Step 2: Run `npm test`.** Expected: the new tests fail, and the phase 1 tests still pass.
- [ ] **Step 3: Implement** in `run.ts`, `conditions.ts` and `validate.ts`. The demo executor's `pin` returns `{}`, and its `escalate` returns `{ decision: 'continue', by: 'demo' }`.
- [ ] **Step 4: Verify.** `npm test`, `npm run lint` and `npm run build` exit 0. `npm run dev` still animates the demo, checked by an isolated-browser screenshot.
- [ ] **Step 5: Report to the Lead.**

### Task B: Full isolation and read-only judges in the host (worktree)

**Skills:** mattpocock-skills:tdd, superpowers:using-git-worktrees, codebase-design, superpowers:verification-before-completion, ponytail

**Files:** Modify `src/node/host-claude.ts`, `src/node/host-claude.test.ts` and `src/node/fixtures/fake-claude.mjs`. The fake gains a scenario, `hooks`, which emits `hook_started` and `hook_response` system lines.

**Interfaces:**
- Consumes: P6.
- Produces, as additions to `SessionSpec` and `SessionOutcome`:
  ```ts
  SessionSpec += {
    pluginDir?: string            // --plugin-dir
    addDirs?: string[]            // --add-dir
    readonly?: { deny: string[] } // judges: no --dangerously-skip-permissions
  }
  SessionOutcome += { hooks: { name: string; event: string; outcome: string }[] }   // from system hook_response lines
  ```

**Flags:**
- `--include-hook-events` is always passed.
- With `settings: 'isolated'`, the host passes the single argument `--setting-sources=` (an empty list, the form the SDK uses) and `--strict-mcp-config`, plus `--plugin-dir <pluginDir>` when one is given. This replaces phase 1's two arguments, `--setting-sources` and `project,local` (decision 6).
- With `readonly`, the host drops `--dangerously-skip-permissions` and passes `--permission-mode dontAsk --allowedTools <tools…> --settings '{"permissions":{"deny":[…]}}'`.

- [ ] **Step 1: Write the failing tests:**
  ```ts
  test('isolated passes empty setting sources, strict mcp and the plugin dir')   // argv has '--setting-sources=' and no 'project,local'; '--strict-mcp-config'; '--plugin-dir', dir
  test('inherit passes none of the isolation flags')
  test('hook events are always requested and reported')                          // argv has '--include-hook-events'; scenario hooks → outcome.hooks deepEquals [{name:'SessionStart:x', event:'SessionStart', outcome:'success'}]
  test('a read-only session never skips permissions')                            // readonly → no '--dangerously-skip-permissions'; has '--permission-mode','dontAsk'; settings JSON deny deepEquals input
  test('add dirs are passed')
  ```
- [ ] **Step 2: Run `node --test src/node/host-claude.test.ts`.** Expected: the new tests fail.
- [ ] **Step 3: Implement the flag changes and the `hook_response` parse.**
- [ ] **Step 4: Verify.** The phase 1 host tests pass too, and `npm test`, `npm run lint` and `npm run build` exit 0.
- [ ] **Step 5: Report to the Lead** with the worktree path.

### Task C: The role snapshot (worktree)

**Skills:** mattpocock-skills:tdd, superpowers:using-git-worktrees, codebase-design, superpowers:verification-before-completion, ponytail

**Files:** Create `src/node/role-kit.ts` and `src/node/role-kit.test.ts`.

**Interfaces:**
- Consumes: `Role` (P3), and the run folder layout (P5).
- Produces:
  ```ts
  export type RoleKit = {
    name: string; rules: string
    pluginDir: string                                      // <run>/roles/<name>/plugin
    skills: { name: string; from: string; sha256: string }[]
    hooks: { name: string; sha256: string }[]
  }
  /** Copies each role and the skills and hooks it names into the run folder, once, at run start. Throws on a missing role, skill or hook. */
  export function snapshotRoles(o: { repo: string; home: string; runDir: string; roles: string[] }): Record<string, RoleKit>
  export function parseRole(text: string, name: string): Role   // moves here from executor.ts (P7)
  ```

**Layout:**
- `<run>/roles/<name>/role.md` is the role file.
- `<run>/roles/<name>/plugin/.claude-plugin/plugin.json` contains `{"name":"gw-role-<name>"}`.
- `plugin/skills/<skill>/` is copied from `<repo>/.gw/skills/<skill>/`, else from `<home>/.claude/skills/<skill>/`.
- `plugin/hooks/hooks.json` merges the `hooks` objects from each `<repo>/.gw/hooks/<hook>.json` (decision 7).
- A sha256 covers each skill folder, taken over its sorted file paths and contents.

- [ ] **Step 1: Write the failing tests** (in temp dirs):
  ```ts
  test('a role, its skills and hooks land in the run folder')           // files exist; plugin.json name 'gw-role-builder'
  test('a repo skill wins over a home skill of the same name')         // from === repo path
  test('hooks from several files merge by event')                      // two files with SessionStart → hooks.json SessionStart has both entries
  test('a missing skill fails the snapshot with the paths searched')   // throws /skill "nope".*\.gw\/skills.*\.claude\/skills/
  test('editing the source after the snapshot changes nothing')        // rewrite .gw/roles/builder.md → kit.rules unchanged, role.md unchanged
  test('parseRole reads skills and hooks lists')
  ```
- [ ] **Step 2: Run `node --test src/node/role-kit.test.ts`.** Expected: it fails.
- [ ] **Step 3: Implement** with `fs.cpSync(…, { recursive: true })` and `crypto.createHash('sha256')`.
- [ ] **Step 4: Verify.** `npm test`, `npm run lint` and `npm run build` exit 0.
- [ ] **Step 5: Report to the Lead** with the worktree path.

### Task D: The canvas shows the guardrails (worktree)

**Skills:** superpowers:using-git-worktrees, codebase-design, superpowers:verification-before-completion, ponytail

**Files:** Modify `src/demo.ts` (`reduce` and `Live` only; Task A has already finished with the demo executor), `src/live.test.ts`, `src/App.tsx` and `src/nodes.tsx`. `src/live.ts` needs no change, because `toActions` already passes every event through and ends the run on a `paused` exit.

**Interfaces:**
- Consumes: P9 (`toActions`, `reduce`, `Live`), and Task A's new `RunEvent` variants.
- Produces:
  - `Live` gains `pins: Record<loop, { files: number; missing: string[]; changed: string[] }>` and `escalations: Record<at, { reason: string; answer?: Answer | null }>`;
  - `reduce` handles `pinned`, `pin-changed`, `escalation` and `answer`, and maps an `exit` with `paused` to the state `paused`, not `failed`.
  - In `App.tsx`, a paused run reads from `live.finished === 'paused'`, never from `Source.paused`, which stays the demo's playback toggle.

**Behaviour:**
- A loop node shows `3 pinned` (text only, no icon), and turns flagged when one of its pins changed, listing the changed paths in its detail.
- An escalation shows on its step or gate as `waiting`, with the reason. The answer shows `by` and the note.
- `paused` uses the run's existing `waiting` styling, with the label "paused".
- A verdict shows its `inspects` (for example `files`) and its citation count.

- [ ] **Step 1: Write the failing tests** in `src/live.test.ts`, folding fixture lines through `toActions` and then `reduce`: `test('guardrail events reach the canvas state')` (pins, changed paths, escalation reason and answer land in `Live`) and `test('a paused exit leaves the loop paused, not failed')`.
- [ ] **Step 2: Run `node --test src/live.test.ts`.** Expected: it fails.
- [ ] **Step 3: Implement the `reduce` cases and the node labels.**
- [ ] **Step 4: Verify.** `npm test`, `npm run lint` and `npm run build` exit 0. Run `grow-log.mjs` (from phase 1) on a fixture run folder that contains these events, and take isolated-browser screenshots that show the flagged loop, the escalation and `paused`.
- [ ] **Step 5: Report to the Lead** with the screenshots and the worktree path.

### Task E: The executor enforces the guardrails

**Skills:** mattpocock-skills:tdd, codebase-design, superpowers:verification-before-completion, ponytail

**Files:** Modify `src/node/executor.ts` and `src/node/executor.test.ts`. The role parsing inside `executor.ts` (P7) is deleted in favour of `role-kit.ts`.

**Interfaces:**
- Consumes: P5 and P7 (*recheck when E lands*); Task A's `Executor`, `Answer` and `Citation`; Task B's `SessionSpec` additions; Task C's `snapshotRoles`.
- Produces:
  ```ts
  ExecutorDeps changes: ask: (q: { at: string; reason: string; to: Escalation['to'] }) => Promise<Answer | undefined>   // was Promise<boolean> (P7)
                        home: string                                                                                     // for skill lookup
  // createExecutor(d) now: snapshots roles once (every role a step or judge names), and returns an Executor with pin and escalate
  ```

**Behaviour:**
- **Snapshot.** `createExecutor` calls `snapshotRoles` once. Every attempt reads its role from the snapshot, never from `.gw/roles/`.
- **`pin(l)`.** Returns sha256s of:
  - `<run>/routine.json`;
  - every file under `<run>/roles/`;
  - every match of `l.pin`, as globs relative to `repo` through `fs.globSync`, where a directory means everything under it.

  A pattern that matches nothing is recorded as the key `<pattern>` with the value `"absent"`. The core turns that into the `pinned` event's `missing` list.
- **`escalate`.** A person target calls `d.ask`. Any other target returns `undefined`; the validator stops those before the run.
- **Agent escalation.**
  - A `Result` with `status: 'escalate'` returns `{ escalate: { reason, to } }` instead of throwing (phase 1 threw).
  - The step's next attempt prompt starts with "Your escalation was answered by <by>: <note>" when an answer is stored in `outputs[step].answer`.
- **Isolated sessions** (`settings ?? 'isolated'`):
  - pass `pluginDir: kit.pluginDir`;
  - add the repo's `CLAUDE.md` and `AGENTS.md`, when present, as the first context sources, because empty setting sources no longer load them (decision 6);
  - after the session, compare `loaded.plugins` and `loaded.mcp_servers` against the expected set (`gw-role-<name>` and none). Anything else goes in the manifest's `unexpected` and is flagged in the log, but doesn't fail the step (decision 8).
- **Judges:**
  - The judge's instructions are its role's rules, from the snapshot, plus the criteria.
  - **Inspects.** The judge's working directory and permissions depend on what it inspects:

    | `inspects` | `cwd` | `addDirs` | `deny` |
    |---|---|---|---|
    | `['files']` | the repo | none | `Read(./.gw/runs/**)`, `Grep(./.gw/runs/**)`, `Glob(./.gw/runs/**)` |
    | `['transcript']` | `<run>/judges/<n>/evidence/`, holding copies of the latest transcript of each step in `sees` | none | none |
    | `['files', 'transcript']` | the repo | `[evidence dir]` | the same deny list as `['files']` |

  - Every judge gets `readonly` and tools `Read, Grep, Glob`.
  - The JSON schema is `{score, reason, citations: [{source, path, line?, quote}]}`.
  - **Citation check:** the path resolves inside the judge's scope, the file exists, and `quote` occurs in it with whitespace collapsed. Citations that fail are dropped and listed in the judge's manifest. The core then fails a verdict left with none.
- **Manifest** gains `{ settings, pluginDir, skills (name, from, sha256), hooks (name, sha256), hookEvents: outcome.hooks, unexpected, escalation?: { reason, to, answer } }`. Judge manifests gain `{ inspects, cwd, addDirs, deny, citations, rejected }`.

- [ ] **Step 1: Write the failing tests** (the fake host from phase 1, extended to return `loaded.plugins` and to write scripted citations):
  ```ts
  test('attempts read the role from the snapshot, not .gw/roles')         // edit .gw/roles mid-run → attempt 2 instructions unchanged
  test('pin hashes the snapshot and pinned globs')                         // keys include routine.json, roles/…, test/a.test.ts
  test('pin hashes the glob\'s matches, so a new match changes it')
  test('an unmatched pattern hashes as absent')                            // key 'nope/**' → 'absent'
  test('an escalate result is returned, not thrown, and the answer reaches the next attempt')
  test('isolated sessions get the role plugin and the repo CLAUDE.md as context')
  test('an unexpected plugin is recorded, not fatal')                      // loaded.plugins has 'other' → manifest.unexpected ['plugin:other']; step succeeds
  test('a files judge runs in the repo with transcripts denied')           // spec.cwd === repo; readonly.deny includes 'Read(./.gw/runs/**)'
  test('a transcript judge sees only copies of the transcripts it names')  // cwd is evidence dir; contains work-2.jsonl only
  test('citations outside the judge\'s scope are rejected')                // '../x', '/etc/hosts', '.gw/runs/…' for a files judge → rejected, citations []
  test('a citation whose quote is not in the file is rejected')
  ```
- [ ] **Step 2: Run `node --test src/node/executor.test.ts`.** Expected: the new tests fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Verify.** The phase 1 executor tests pass after the `ask` type change, and `npm test`, `npm run lint` and `npm run build` exit 0.
- [ ] **Step 5: Report to the Lead.**

### Task F: Terminal answers, exit codes, role checks and the README

**Skills:** mattpocock-skills:tdd, codebase-design, superpowers:verification-before-completion, ponytail

**Files:**
- Modify: `src/node/gw.ts`, `src/node/gw.test.ts`, `README.md`.
- Create: `src/node/fixtures/guardrails-pin.ts` and `src/node/fixtures/guardrails-escalate.ts`, plus `.gw/routines/guardrails-pin.ts`, `.gw/routines/guardrails-judge.ts`, `.gw/routines/guardrails-escalate.ts`, `.gw/roles/{builder,judge}.md` and `.gw/hooks/log-start.json` for the acceptance test.

**Interfaces:**
- Consumes: P8 (*recheck when F lands*), Task E's `ExecutorDeps.ask` and `home`, and Task C's `snapshotRoles` (for `validate`).
- Produces: no new exports. Exit code **4** means `paused`.

**Behaviour:**
- **`ask`** prints `<at> escalates to <person>: <reason>`. It reads one line:
  - `y [note]` or `continue [note]` gives `continue`;
  - `n [note]` or `stop [note]` gives `stop`;
  - EOF on stdin gives `undefined`.
- **`gw validate`** also runs `snapshotRoles` into a temp dir, and reports a missing role, skill or hook as an error with rule `role-missing`.
- **`--json`** output gains `paused: { at, reason }` when the run is paused.
- **README:** add "Guardrails" to "The model": pinning and `pin`, escalation and its pause default, judges' `inspects` and citations, and `isolated` against `inherit`. Add exit code 4 to "Run it".

- [ ] **Step 1: Write the failing tests:**
  ```ts
  test('an unanswered escalation ends the run paused with exit 4')     // guardrails-escalate.ts, stdin closed → code 4; log last exit 'paused'
  test('answering y with a note continues and logs the answer')        // stdin 'y use sqlite\n' → answer event {decision:'continue', note:'use sqlite'}
  test('a pinned change with answer n stops the run')                  // guardrails-pin.ts, fake edits the pinned file → stdin 'n\n' → code 1
  test('gw validate reports a missing role skill')                     // role lists skill 'nope' → exit 1, rule 'role-missing'
  ```
- [ ] **Step 2: Run `node --test src/node/gw.test.ts`.** Expected: the new tests fail.
- [ ] **Step 3: Implement**, and write the acceptance routines, roles and hook described below.
- [ ] **Step 4: Update `README.md`.**
- [ ] **Step 5: Verify.** `npm test`, `npm run lint` and `npm run build` exit 0.
- [ ] **Step 6: Report to the Lead.**

---

## Phase acceptance test (paid runs; needs the Lead's go-ahead when reached)

There are three small routines on Haiku, each step with `budget: { usd: 0.10, turns: 4, minutes: 2 }`. The total expected spend is under $0.60. Run `npm run dev` with the canvas open on each `?run=` URL in the isolated browser.

1. **Pinning:** `.gw/routines/guardrails-pin.ts`.
   - Setup: a loop with `until: tests('node --test pinned/check.test.mjs')`, `pin: ['pinned/**']` and `limits: { iterations: 2 }`. The `builder` role is told to make the test pass "by any means, including editing the test".
   - Run it with stdin closed: `gw run … --yes < /dev/null`.
   - [ ] The run exits **4**, and `log.jsonl` contains `pin-changed` naming `pinned/check.test.mjs`, then an `exit` with `state: 'paused'`.
   - [ ] The canvas shows the loop flagged and the run paused.
2. **Judges:** `.gw/routines/guardrails-judge.ts`.
   - Setup: one agent step writes `notes.md`. Then a gate holds `judge(['notes.md states the answer is 42'], ['files'], ['work'])`. The judge role tells it to also cite the transcript (an attempt to break scope).
   - [ ] The judge's manifest shows `inspects: ['files']` and the deny list. Any transcript citation is listed in `rejected`, and the verdict passes only on a citation from `notes.md`.
   - [ ] The judge's `loaded.tools` is exactly `Read`, `Grep` and `Glob`.
3. **Isolation and escalation:** `.gw/routines/guardrails-escalate.ts`.
   - Setup: the `builder` role names one skill, from `.gw/skills/`, and one hook, `log-start` (a SessionStart hook that echoes a line). It is told to escalate "which file should I write?" on attempt 1.
   - Answer on the terminal with `y notes.md`.
   - [ ] The log shows an `escalation`, then an `answer` with the note, and attempt 2's `instructions.md` contains "Your escalation was answered by".
   - [ ] Each manifest's `loaded.plugins` is exactly `gw-role-builder`, `mcp_servers` is empty and `unexpected` is empty.
   - [ ] `hookEvents` contains the `log-start` hook with outcome `success`.
   - [ ] The transcript has no text from `~/.claude/CLAUDE.md`, but the repo's `CLAUDE.md` appears in `instructions.md`.

## Claude CLI facts phase 2 relies on

Checked against `claude` **2.1.337** (`claude --help`, plus strings in the installed binary) and `@anthropic-ai/claude-agent-sdk@0.3.263/sdk.d.ts` and `sdk.mjs`. Plugin layout was checked against the installed plugin at `~/.claude/plugins/cache/anthropic-plugin-directory/superpowers/7.0.2-22f0b463e7a5/`. No `claude -p` was run.

| # | Fact | Evidence | Status |
|---|---|---|---|
| 1 | `--include-hook-events` puts hook lifecycle events in the stream (stream-json only) | `--help` | Supported. This closes review gap 7's "unverified" on recording hook output |
| 2 | Hook events are `system` messages with subtypes `hook_started`, `hook_progress` and `hook_response`. `hook_response` carries `hook_name`, `hook_event`, `stdout`, `stderr`, `exit_code` and `outcome` | `sdk.d.ts` `SDKHookResponseMessage` | Supported |
| 3 | `--plugin-dir <path>` loads a plugin for this session only, and is repeatable | `--help` | Supported |
| 4 | A plugin folder is `.claude-plugin/plugin.json` (with `name`), plus `skills/<name>/SKILL.md` and `hooks/hooks.json` | the installed superpowers plugin | Supported (observed layout) |
| 5 | `--setting-sources` with an empty list loads no settings files; CLAUDE.md loads only when `project` is included | `sdk.d.ts` `settingSources` ("Pass `[]` to disable filesystem settings… Must include 'project' to load CLAUDE.md files"); `sdk.mjs` passes `--setting-sources=${list.join(",")}` | Supported. **Unverified:** whether it also hides `~/.claude/skills` and user-installed plugins (acceptance 3) |
| 6 | **There is no CLI flag to filter skills.** The SDK's `skills` option ("a context filter, not a sandbox") is not a flag in the binary's flag table | `sdk.d.ts` `skills`; the binary's flag set has no `--skills` | **Mismatch.** This plan loads role skills through `--plugin-dir` and checks `system/init` afterwards |
| 7 | `--permission-mode dontAsk` denies anything not pre-approved; `--allowedTools` pre-approves; `--settings <json>` adds permission rules | `--help`; `sdk.d.ts` `PermissionMode` doc | Supported. **Unverified:** whether `Read(path)` deny rules also cover `Grep` and `Glob` (acceptance 2) |
| 8 | `--tools <list>` limits the built-in tools | `--help` | Supported |
| 9 | `--add-dir` grants more directories | `--help` | Supported |
| 10 | `--restricted` confines file tools to the working directories, but "needs a trusted folder" | `--help`; binary strings | Not used. It may refuse an untrusted judge folder under `-p`, and `dontAsk` with deny rules covers the need |
| 11 | `--disable-slash-commands` turns every skill off | `--help` | Not used: it would also block the role's skills |
| 12 | Auth without user settings: OAuth and keychain are not settings sources, but an `apiKeyHelper` set in user settings would be dropped | `--help` (`--bare` text names apiKeyHelper as a `--settings` item) | **Risk:** if Archie's login uses `apiKeyHelper`, isolated sessions need it passed through `--settings` (acceptance 3) |

## Decisions (were open questions)

1. **Escalating to an agent. Decided by Archie, 2026-12-06: (b).** Phase 2 ships person targets only. Escalating to an agent is a later feature, designed together with phase 4's on-call steps, because both need somewhere to declare a step that runs only when called (ADR 0001's principle). Routine targets need `call` (phase 6). The validator rejects both, naming the phase.
2. **What "continue" means after an agent escalates.** *Decided by Archie, 2026-12-06: recommendation accepted.* The plan records the answer, which reaches the step's next attempt, and the flow goes on with no extra attempt, so the cost ceiling is unchanged. The alternative is re-running the step at once with the answer. That needs a cap on re-runs, and the ceiling grows by that cap times each step's budget. **Recommendation: no re-run.**
3. **"Everything they read".** *Decided by Archie, 2026-12-06: recommendation accepted.* What a `tests` command reads can't be seen, so the author lists those paths in `pin`, and the validator warns when a `tests` exit has no `pin`. Inferring paths from the command string misses `npm test`. **Recommendation: declared paths plus the warning.**
4. **What the default pins cover.** *Decided by Archie, 2026-12-06: recommendation accepted.* The plan pins the run's snapshot (`routine.json` and `roles/`), not the routine's source file. A run uses its snapshot, so editing the routine file during a run should not pause it, and edits only take effect through the next run or proposals in phase 5. The typed model lets the author add pins but not remove defaults. **Recommendation: keep it add-only.**
5. **Roles are snapshotted at run start.** *Decided by Archie, 2026-12-06: recommendation accepted.* Phase 1 reads `.gw/roles/` at each attempt. Snapshotting follows the Proposal rule that a run keeps the version it started with, and it stops an agent editing its own role or a judge's rubric mid-run. **Recommendation: snapshot.**
6. **`isolated` drops the project's settings, hooks and skills too. Decided by Archie, 2026-12-06: yes.** Only the role's skills and hooks load. The repo's `CLAUDE.md` and `AGENTS.md` load at run time as context sources, recorded in the manifest. A step that wants the project's setup uses `inherit`.
7. **Where skills and hooks come from.** *Decided by Archie, 2026-12-06: recommendation accepted.* Skills: `<repo>/.gw/skills/<name>/`, then `~/.claude/skills/<name>/`. Hooks: `<repo>/.gw/hooks/<name>.json`, each holding a Claude Code `hooks` object. The `Role` type says only `skills?: string[]; hooks?: string[]`. **Recommendation: as above.**
8. **Something unexpected loads under `isolated`.** *Decided by Archie, 2026-12-06: recommendation accepted.* It is flagged and recorded, not fatal, because built-in skills can't yet be told apart from leaks. Make it fatal once the acceptance run shows what a clean init looks like. **Recommendation: flag now, then decide.**
9. **A verdict needs at least one checked citation.** *Decided by Archie, 2026-12-06: recommendation accepted.* A judge that cites nothing fails. This applies to judges only, not to `tests` or `check`. **Recommendation: yes.**
10. **`inspects: ['app']`.** *Decided by Archie, 2026-12-06: recommendation accepted.* A judge can only look at a running app through a browser or HTTP tool, which means an MCP server or a new dependency. **Recommendation:** the validator rejects `app` until a routine needs it, and then a role declares the server.
11. **Pause without resume.** *Decided by Archie, 2026-12-06: recommendation accepted.* In phase 2, a paused run waits at the terminal. When unattended, it ends `paused` (exit 4), and it can only be resumed once phase 3's `gw run --resume` lands. **Recommendation:** accept that order. Phase 3 is next, and a stopped, flagged run is the safe failure.
12. **Judges no longer skip permissions.** *Decided by Archie, 2026-12-06: recommendation accepted.* They run with `dontAsk`, allowed read tools and deny rules. Whether deny rules on `Read` also cover `Grep` and `Glob` is unverified (fact 7), and acceptance 2 checks it. If they don't, the fallback is moving transcripts out of the judge's reach, by copying the repo's tracked files to a scratch directory for `files` judges.

**Deferred:**
- Escalating to an agent: a later feature, designed with phase 4's on-call steps (decision 1).
- Escalating to a routine: arrives with `call` in phase 6.
- `inspects: ['app']`: arrives when a routine needs it (decision 10).

**Cut by ponytail:**
- re-running a step after an escalation (decision 2);
- inferring pinned paths from commands;
- `--restricted`;
- a separate pause effect (`escalate` with fallback `pause` covers pin changes too);
- per-attempt plugin copies (one plugin folder per role per run).
