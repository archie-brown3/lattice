# Review of b875010 (phase 6 Task A)

Loaded: superpowers:requesting-code-review and ponytail-review. I reviewed inline because the task is read-only and the output is this file.
Probes were scratch tests in `src/core/zz-probe.test.ts`. I ran them and deleted the file. `npm test` was not changed.
All line numbers are in `src/core/run.ts` unless a file is named.

Verdict: the happy paths and the plan's named tests are covered. The core model (a scope per map item, `settle`, `join`) is sound.
There are 4 real bugs, all in cancellation and failure paths. They sit where the plan's Review Focus pointed, and none has a test.

## Ranked findings

### 1. [bug] A cancelled candidate can still escalate, and that pauses the whole join. CONFIRMED
- **Where:** `gate()` 169-185, `loop()` exitHolds 220-232, `branch()` 256, `join()` 293-294.
- **Cause:** only `seq` (108) and `step` (147, 158) check `sc.signal.aborted`. A gate's `verdict()` is awaited with no abort check afterwards. `Effects` has no signal, so a `tests` command or judge keeps running after the winner is known.
- **Failure scenario:**
  - `parallel` with `join: 'first'`. Branch `a` is `[reader, gate(tests, onFail:{to})]` and branch `w` is `[reader]`.
  - `w` wins and `ctrl.abort()` fires. `a`'s slow `tests` then returns exit 1.
  - `gate()` calls `exec.escalate`, which asks a person on behalf of a cancelled candidate, and sets `ended = true`.
  - `a` returns `'paused'`. `join` takes `needsPerson` first, so the run ends `paused` even though `w` won.
  - Probe P3 result: `state paused, asked 1, join {ok:1, winner:1}`.
  - A failing gate with `onFail:'stop'` has the same leak. It emits `exit failed` after the winner.
- **Fix:**
  - After every `await verdict` and `evaluate`, in `gate`, `exitHolds` and `branch`: `if (sc.signal?.aborted) return 'cancelled'`.
  - Do the same before `escalate()`.
  - Pass the signal into `Effects.command` and `Effects.judge`, so a cancelled judge stops spending. Today its cost still lands in `usd`.
  - `join` should also let a winner under `first` outrank a paused loser. A `waiting` or `paused` candidate that was cancelled should not count as `needsPerson`.

### 2. [bug] A throw inside any candidate orphans its siblings and leaves the log with no `end`. CONFIRMED
- **Where:** `settle` 274-281.
- **Cause:** `Promise.all` rejects at the first throw. `step()` catches executor errors, but these are not caught:
  - `evaluate` (`effects.command` or `effects.judge` throwing, in a gate, a branch or a loop `until`);
  - `exec.pin`;
  - `exec.escalate`.
- **Failure scenario:**
  - Probe P2: `command` throws in branch 2. `run()` rejects with "boom". Branch 1's slow step keeps running and finishes later.
  - No `end` event is ever emitted. The runner has "one writer" per log, and that writer can no longer close the log.
  - Before this commit a throw simply ended the run. Concurrency makes it leak work and spend.
- **Fix:**
  - In `worker`, wrap `runOne` in try/catch.
  - On a throw: emit `exit failed` with the reason, set `results[i] = 'failed'`, and `ctrl.abort()` the siblings.
  - Best of all, add a catch at the top of `run()` that emits `end failed`.

### 3. [bug] Escalations, answers and approvals inside map items cannot be told apart. CONFIRMED
- **Where:** `escalate()` 95-97, `Executor.escalate` type 22, `ITEMED` 378, `item` event 341.
- **Cause:** `escalation`, `answer`, `iteration`, `pinned`, `pin-changed` and `item` are emitted with raw `emit`, not `out`. They carry no item key, and `exec.escalate({at, reason, to})` has none either.
- **Failure scenario:**
  - Probe P4: a map over 2 items, each with a gate that has `onFail:{to}`. Two `escalation` events both say `at:'g'`, and `exec.escalate` is called twice with `at:'g'`.
  - The reducer (`demo.ts` `escalations[a.at]`) and the inbox keyed by `at` (App Shell) collide. Answering one answers both, or only one shows.
  - Nested maps: the inner `item` event does not carry the outer key, so the UI cannot place item 2 of item 1.
  - `approve(who)` and `command()` get no key either, so concurrent items asking the same person cannot be told apart.
- **Fix:**
  - Add `key` to `exec.escalate({ at, key, ... })`.
  - Add `escalation`, `answer`, `iteration`, `pinned`, `pin-changed` and `item` to `ITEMED`, and emit them with `out(sc, …)`.
  - Task E must then key the inbox file by `key + at`. Flag this in the Task E brief: the Review Focus lists concurrent items only for sessions.

### 4. [bug/spec] `claimed` in parallel branches is shared, so a sibling's gate verifies another branch's work. CONFIRMED (answers the implementer's question, part 1)
- **Where:** 321 (`{ ...sc, signal }` shares the `claimed` Set by reference), `record` 77-83.
- **Failure scenario:**
  - Probe P1: `parallel [[agent b], [agent a, gate(tests)]]`. The log shows `b:claimed a:claimed b:verified a:verified`.
  - `b` has no gate of its own. It is marked verified by a different branch's passing test. That breaks "agents only claim; something else verifies".
- **Fix:** give each parallel branch its own scope: `{ ...sc, signal, claimed: new Set() }`. Merge each branch's leftover claims back into `sc.claimed` when it ends ok (see finding 5).

### 5. [spec] `claimed` per map item: steps inside a map are never verified by a gate after the map. PLAUSIBLE (answers part 2)
- **Where:** 339 (`claimed: new Set()`), `record` 80.
- **Answer to the implementer's question:** no. A verdict outside the map does not verify steps inside it, and per-item scoping is right for verdicts inside an item, because item 1's gate must not verify item 2's step.
- **Failure scenario:** `map(items: [agent build])` followed by `gate(tests)` passes. Every `build` item stays `claimed` for the rest of the run. The canvas shows "claimed", never "verified", under a green run.
- **Fix:**
  - When an item ends `ok`, move its unverified claims to the parent as key-qualified entries, e.g. `{id, key}`, so that `record` emits `step verified` with the right `item`.
  - Or keep per-item scoping and have Task B warn "agent step in a map body has no gate in the body".
  - Recommendation: the merge, because the second option only warns about a state the user can't fix. If the merge is too much for now, document the rule in CONTEXT.md under **Scope**.
- **Related, findings 4 and 5:** `best` ranking (301) calls `verdict` with `{...sc}`, so a passing deterministic candidate check runs `record` on the enclosing scope. Probe P6: `pre:claimed pre:verified`, where an earlier step is verified by a ranking check. Fix: rank with `evaluate(...)` directly and emit the `verdict` event only, without `record`.

### 6. [spec] An empty or short list under `any`, `first` or `best` fails silently. CONFIRMED
- **Where:** `join()` 296-297, 306; `map()` 336.
- **Failure scenario:**
  - Probe P5: `map` over `[]` with `join:'any'` gives state `failed` and zero `exit` events. The run is "failed" with no reason.
  - Likewise `concurrency: 0` (no workers start, all candidates read `cancelled`, `join` coerces to `failed` at 310 with no reason), and every `sig` that comes from `firstBad` defaulting to `'failed'` at 289.
  - It is a known quiet failure: the user sees red with nothing to read.
- **Fix:**
  - When `sig !== 'ok'` and no candidate emitted an exit, emit `exit` with a reason, e.g. `no candidate succeeded (any of 0)`.
  - Decide what `any` over an empty list means. Recommendation: `ok` for `all`, `failed` with a reason for the others.
  - The validator (Task B) should require `concurrency >= 1`.

### 7. [spec, acknowledged] The usd limit counts sibling spend. CONFIRMED
- **Where:** 66, 189, 211. This is the `// ponytail` comment the plan prescribes.
- **Failure scenario:**
  - Probe P7: 3 concurrent items, each with a loop `{usd: 1.5}`, each spending 1 per iteration. All three hit "spending limit" at the second iteration, on a run total of $3, even though each loop spent $1.
  - The result is flagged `limit`, not silent.
- **Fix:** put a `spent` counter on `Scope` (add to the item's and the parent's), and make `loop` read `sc.spent`. About 4 lines. It is cheap now and expensive once `map` is the main fan-out. Also, a loop outside the map still sees the sum.

### 8. [nit] Judge usd is lost when the judge throws. PLAUSIBLE
- **Where:** 70. `usd += j.usd` runs only on success, but `step` reads `e.usd` from the error (157). A judge that spent and then threw (a timeout) leaves its cost out of the tally.
- **Fix:** copy the catch in `step` into the effects wrapper.

### 9. [nit] A `retry` signal passing through a join re-runs the whole map. PLAUSIBLE
- **Where:** 295-297. A gate with `onFail:'retry'` inside a map item (no loop inside the item) returns `'retry'`.
- **Failure scenario:** `join: all` returns `'retry'`, and the enclosing loop re-runs every item, including the ones that passed. At the top level with no loop, `run()` maps `retry` to `failed` with no reason (372).
- **Fix:** treat `'retry'` from a candidate as `failed` with the gate's detail, or have the validator ban a `retry` gate that isn't inside its own loop in a candidate.

### 10. [nit] `ended` is run-wide state. PLAUSIBLE
- **Where:** 72, 100, 235.
- **Failure scenario:** candidate A's unanswered escalation sets `ended`. Candidate B, still running, can ask a second escalation, and the comment "nothing asks about the same run twice" is false. B's loop failure then skips `guardExit` (235) because `ended` is true.
- **Fix:** none needed now. Note it for Task F, and consider aborting siblings when a candidate ends the run (`ended`), the same way `first` does.

### 11. [nit] A candidate's result is only the last block id's output. PLAUSIBLE
- **Where:** 322, 344.
- **Failure scenario:** if the last block of a body is a gate, a branch, or a loop, `outputs[id]` is undefined and the result is `null`. A loop writes `{feedback, iteration}`. A body ending in a gate gives every candidate `null`, so `best` ranks `{}`. This matches the plan text ("last step"), but nothing validates it.
- **Fix:** Task B should require the last block to be a step (or call), or define result as the last block that wrote an output.

### 12. [nit] A run cancelled from outside ends `failed` with no exit line. PLAUSIBLE
- **Where:** 372. This follows the plan ("cancelled maps to failed"), but the log has no exit reason. Task F's SIGTERM handler is told to "write the parent's stop lines", so check it does.

## Over-engineering (ponytail-review)
- `run.ts:337,340,344`: delete: the `items: Scope[]` array exists only to read each item's last output later. Have `runOne` write `produced[i]` when `seq` returns `ok`, and drop the array.
- `run.ts:268 / 202`: shrink: the outer `settle` (join pool) is shadowed by the local `settle` const in `loop()`. Rename one (`pool`) so a reader doesn't trace the wrong one. This adds no lines.
- `run.ts:287`: delete: `named` can be `typeof rule === 'string' ? rule : 'best'` inline. It is used once.
- `run.ts:135`: shrink: the `state` map is rebuilt on every `container()` call. Hoist it to a module const.
- `conditions.ts` score on `check` and `JoinOutput.results/ok`: justified, no cut.
- Tests: 19 good tests, no excess.
net: -6 lines possible.

## Not found (checked)
- Item outputs overwriting each other: no. Each item copies `outputs` (339).
- Winner race under `first`: `winner` is assigned synchronously after `await runOne`, so only one candidate can take it. Two candidates can both end `ok`, so `join.ok` may be 2 under `first`. This is cosmetic.
- Cancelled `step` / `call`: both still count `usd` and drop the output.
- Parallel branches share `outputs`. The plan accepts this because ids in fixed branches are unique, but a cancelled branch's earlier outputs remain in the shared outputs. Harmless.
