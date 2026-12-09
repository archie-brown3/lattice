# Demo acceptance: the finish line for the Lattice prototype

**Status: §5's `/goal` accepted by Archie, 2026-12-07 ("Sure, propose that goal"); §4's recommendations taken as default, review. Group K (the Lattice skill) landed in `370bb52`; verifier draft nits folded in below.** Written against `54f03e8`, updated at `370bb52`. Nothing here is built or changed by this file.

**Why it exists.** The Lead's goal, "a high quality, working demo that I can jump in, use and start building my own loops according to the spec" (`tmp/lead-goal.md`), has no testable finish line. Every criterion below comes from a doc passage, cited in brackets, and an agent can check it without asking Archie. Where the docs disagree or say nothing, the item is a question in §4, not a criterion.

**Sources and their keys.**

| Key | Source |
|---|---|
| A | vault `Projects/graph-wizard/Architecture — trial run.md` (v3, Interfaces, Build order, Built, System design) |
| D | vault `Discussion — architecture review.md` (Archie's replies, rounds 1 to 3) |
| V | vault `Vision notes — trial run and beyond.md` |
| S, P1 to P4 | vault `research/synthesis/` overview and Pillar notes, "Implications for the project" |
| CL | repo `CLAUDE.md` (build order agreed 2026-12-06) |
| CX | repo `CONTEXT.md` |
| ADR1, ADR2 | repo `docs/adr/0001`, `0002` |
| PL1, PL2, PL3, PL6, PL6R, PL7, SH, VE | repo `docs/plans/`: phase 1, 2, 3, 6, the phase 6 Task A review, phase 7, `app-shell-mvp.md`, `visual-editing-proposal.md` |
| RM | repo `README.md` |

## 1. How the verifier runs

- **A fresh agent** with no memory of the build. It reads this file and `README.md`, and nothing the builders wrote about their own work (no `tmp/`, no status lines) until after its verdicts.
- **It changes no source.** It may write scratch tests in its scratchpad and delete them, and its own report.
- **Isolation.** `LATTICE_CONFIG_DIR` points at a new temp folder. Projects it creates live in temp folders. The repo's `git status` is the same before and after, apart from the report and git-ignored `.lattice/runs/`.
- **Browser.** Headless Chrome (`--headless=new --user-data-dir=<tmp>`) over DevTools, never Archie's windows (`~/.claude/CLAUDE.md`, Desktop work; Cua Driver's isolated browser showed on Archie's screen on 2026-12-06). Every UI check saves a screenshot path in the report.
- **Spend.** Haiku for every agent step unless a criterion names Sonnet. Cap for the whole pass: **$4** (§4, Q6). It stops and reports if the cap would be passed.
- **Report.** `docs/plans/demo-acceptance-report.md`: the commit checked, then one row per criterion with PASS or FAIL, the evidence (command and output tail, log lines, file paths, screenshot), and the spend.
- **Pinned.** This file is the bar. A builder agent may not edit it; only Archie changes it ([A] Guardrails: pinning "is how 'done' is fixed before the build (review gap 2)").

## 2. In scope: the finish line

Built per the agreed build order items 1 to 3 ([CL] Current build order; [A] Revised build order). Each criterion: what must hold, then **Check**.

### G. Health

| ID | Criterion | Source | Check |
|---|---|---|---|
| G1 | `npm test`, `npm run lint` and `npm run build` pass | [PL1] Global Constraints: "Every task ends green on `npm test`, `npm run lint` and `npm run build`" | Run all three; each exits 0 |
| G2 | No new runtime dependencies beyond `@xyflow/react`, `elkjs`, `react`, `react-dom` | [PL1] Global Constraints: "No new dependencies"; [CL] Working with Archie | `node -e` reads `package.json` `dependencies`; the key set equals those four |
| G3 | No test runs the real `claude` | [CL] Gotchas: "tests never call the real `claude`" | Run `npm test` with `PATH` set so `claude` and `agy` resolve to a script that exits 99 and writes a marker file; no marker file afterwards |
| G4 | `src/core` stays pure | [PL1] Global Constraints: "`src/core` stays pure: no `node:` imports" | `grep -rn "from 'node:" src/core --include=*.ts` excluding `*.test.ts` finds nothing |
| G5 | The UI reaches disk only through the HTTP contract | [SH] Global Constraints: "No UI module imports `src/node/*` or reads `.lattice/` by path", except the legacy routes; [ADR2] 3 | `grep -rn "node/" src/shell src/*.tsx` finds no import of `src/node`; any `.lattice/` path is in the legacy `?run=` loader only |

### S. Start here (the first ten minutes)

| ID | Criterion | Source | Check |
|---|---|---|---|
| S1 | From a clean clone, `npm install` and `npm run dev` serve the app at `http://localhost:5173`, and the bare URL opens the shell | [RM] Start here; [SH] decision 8 | Clone `HEAD` into a temp folder, run both, load the URL; screenshot shows the sidebar; browser console has no errors |
| S2 | **Add the example project** copies `examples/starter` into the lattice config folder and lists its six routines; the repo is untouched | [RM] Start here 1; [A] Built: "starter example project (one click, copied into the gw config folder)" | Click it; `$LATTICE_CONFIG_DIR` holds the copy with `fix-the-tests`, `write-and-check`, `ask-when-unsure`, `judge-review`, `explore-and-pick`, `triage-and-route`; `git status` in the clone is clean |
| S3 | `fix-the-tests` runs end to end from the app: the agent fixes `src/slugify.js`, the pinned tests pass, the run asks for approval, **Approve** ends it `done` | [RM] Start here 2 ("About a cent") | Start it, approve in the question strip; the run's `log.jsonl` ends `end done`; `node --test tests/` passes in the project copy; the run's spend is ≤ its ceiling |
| S4 | The Node Inspector opens on a block and shows its summary, its settings, and per attempt the cost, manifest and a `claude --resume` command | [RM] Start here 3; [SH] Task F | Click the `build` step of S3's run; screenshot each level; the resume command's session id equals the manifest's |
| S5 | `npm run build && npm run graph -- ui` serves the same app on `127.0.0.1:4317` | [RM] The app | Load it; S2's project lists |
| S6 | The legacy routes still work: `?demo` plays the scripted demo, `?run=<id>` opens a run in this repo | [RM] The app, Legacy routes; [PL1] question 7 | Load both; screenshots show the canvas advancing (demo) and a finished run |

### M. The model and the validator

| ID | Criterion | Source | Check |
|---|---|---|---|
| M1 | All seven blocks run: step, loop, gate, branch, parallel, map, call, with the joins all, any, first and best | [A] Building blocks; [D] round 2, 5; [PL6] Goal | R1 to R9 below cover each block and join at least once; the verifier ticks a block×join matrix from their logs |
| M2 | What the build order defers is refused with the phase it arrives in, not silently ignored: message channels, orchestrator workers, escalation to an agent (phase 4); escalation to a routine; a judge that inspects `app` | [A] typed model comment: "the validator rejects the rest with 'arrives in phase N'"; [PL2] decisions 1 and 10; [PL6] decision 3 | `graph validate --json` on five one-block scratch routines; each has a `not-yet` error naming the phase or "when a routine needs it", and exits 1 |
| M3 | Every loop needs an exit and an iteration limit | [A] Guardrails, Limits: "Every loop needs an exit and an iteration limit"; [S] Requirement 2 | Scratch routines without `until` and without `limits.iterations` get `loop-exit` and `loop-limit` errors, exit 1 |
| M4 | A `tests` exit with no `pin` warns | [PL2] decision 3 | `pin-tests` warning on a scratch routine |
| M5 | Two writer steps that can run at once warn `parallel-writers` | [PL6] decision 2, acceptance 4 | Scratch routine; the warning appears |
| M6 | A call cycle is refused | [PL6] acceptance 4 | `graph validate src/node/fixtures/blocks-cycle-a.ts` exits 1 with `call-cycle` |
| M7 | The cost ceiling is the sum of every cap and is shown before a run; above $5 or unbounded, the run asks first | [A] Guardrails, Cost ceiling; [CX] Cost ceiling; [PL1] question 5 | `graph validate .lattice/routines/blocks-map.ts --json` shows `ceiling` $0.40; a scratch routine with an uncapped step makes `graph run` (no `--yes`, stdin closed) refuse without starting a session |
| M8 | `validate` and every editing command take `--json`, and `graph run` uses the labelled exit codes 0, 1, 2, 3, 4 | [P3] Requirement 8; [RM] Run it | Checked across R1 (2), R2 (4), S3 (0), M2 (1); `--json` output parses for `validate`, `show`, `new`, `add`, `set`, `rm`, `wrap`, `run` |

### R. Real runs (phases 1, 2 and 6 acceptance, re-run at `HEAD`)

| ID | Criterion | Source | Check |
|---|---|---|---|
| R1 | A loop that can't finish stops flagged at its limit, never reported done; each attempt has its files | [CX] Limit; [PL1] Phase acceptance | `graph run .lattice/routines/smoke.ts --yes` exits 2; the last `exit` is `{ at: <loop>, state: 'limit' }`; `work/1/` and `work/2/` each hold `instructions.md`, `manifest.json`, `result.json` and a non-empty `transcript.jsonl`; each manifest shows a Haiku model id and `0 < usd ≤ 0.10` |
| R2 | A pinned file that changes pauses the run | [A] Guardrails, Pinning; [D] round 3, 7; [PL2] acceptance 1 | Seed a failing `pinned/check.test.mjs` in the temp project copy, then `graph run .lattice/routines/guardrails-pin.ts --yes < /dev/null` exits 4; the log has `pin-changed` naming `pinned/check.test.mjs`, then `exit` `paused` |
| R3 | A judge sees only what it inspects and must cite it | [A] Building blocks ("Judges declare what they inspect"); [CX] Citation; [PL2] acceptance 2 and decision 9 | `guardrails-judge.ts`: the judge manifest shows `inspects: ['files']`; any transcript citation is in `rejected`; the verdict passes only on a quote found in `notes.md`; judge spend ≤ $0.05 ([A] Built: "the same check now costs $0.0015") |
| R4 | An escalation reaches a person, and the answer reaches the next attempt | [A] Guardrails, Escalation; [PL2] acceptance 3, decision 2 | `guardrails-escalate.ts` answered `y notes.md` on the terminal: the log has `escalation` then `answer`; attempt 2's `instructions.md` contains "Your escalation was answered by" |
| R5 | `isolated` keeps `~/.claude/CLAUDE.md` out and loads the role's skill and hook; `inherit` lets the file in | [CL] build order item 6; [A] Agents, `settings` row | In R4's run, the role's `log-start` hook is in `hookEvents` with outcome `success`; a scratch step asked to quote a phrase unique to `~/.claude/CLAUDE.md` returns null under `isolated` and the phrase under `inherit` |
| R6 | Map, best and branch | [PL6] acceptance 1 | `blocks-map.ts`: three `item` events, three `write` attempts with distinct `item` keys, a `join` naming the winner (most words), a `route` with `case: 'pass'`; the canvas shows "3 of 3 ok", the winner and the taken case |
| R7 | `first` cancels the losers and kills their sessions | [PL6] acceptance 2; [CX] Cancelled | `blocks-first.ts` ends `done` in under 15 s, `winner: 1`, `slow` logs `cancelled` and its manifest `ended: 'cancelled'`; `pgrep -f "claude -p"` finds none from this run afterwards |
| R8 | Call runs a child run | [PL6] acceptance 3, decision 4 | `blocks-call.ts`: a `call` event names a child run whose folder has `parent.json` and ends `done`; parent outputs hold `call.<step>.line`; the call node links to the child, which renders in the app |
| R9 | Claimed and verified stay distinct | [CX] Verdict, Result; [P1], [P4], [S] Requirement 3; [RM] "An agent's work stays claimed until a test, a check or a person verifies it" | In S3's log, the `build` step goes `claimed` before the tests verdict and `verified` only after it passes; the canvas shows both states differently (screenshots before and after) |
| R10 | Every spend counts: failed attempts and judges count toward a loop's dollar limit, and the `end` event carries the run's total | [RM] Limits ("All spend counts"); [P4] Cost metering; [PL2] status (`end` carries usd) | In R1 and R3, `end.usd` equals the sum of the attempt and judge manifests' `usd` to the cent |
| R11 | The phase 6 Task A review's confirmed bugs stay fixed | [PL6R] findings 1 to 4 and 6 | For each, write the review's failure scenario as a scratch test against `run()` with a fake executor; each gives the fixed outcome (e.g. finding 1: the run ends `done` with the winner, no person asked) |

### C. Building loops through the CLI (phase 7)

| ID | Criterion | Source | Check |
|---|---|---|---|
| C1 | An agent builds a routine from plain words using only `graph` | [D] "they can use their agents to describe the loop they want and then it's built via the CLI"; [A] Interfaces, CLI; [PL7] Goal and acceptance | Re-run [PL7]'s acceptance (Haiku, ≤ $0.30) into a temp project: `validate` exits 0; `show --json` has `editable: true`, loop `fix` with step `build`, gate `review` after it; the transcript shows only `npm run graph` (or `graph`) writing the file and at least one `show` between edits |
| C2 | An edit that adds a validator error is refused and the file is unchanged; `--force` writes it, except a `shape` error | [PL7] decision 1; [CX] Edit | Scratch: hash the file, make a bad `add`, hash again (same, exit 1, the error names the next step); `--force` changes it; a malformed block with `--force` is still refused |
| C3 | `.ts` routines run and show but refuse edits | [ADR2] 1; [PL7] The file format | `graph show .lattice/routines/smoke.ts --json` has `editable: false`; `graph set` on it exits 1 with a message that names the next step ([PL7] The file format) |
| C4 | Every block kind can be added through `graph`, including into a branch case, its else and a map body | [PL6] Lead answer 2; [RM] Editing a routine | In a temp project, build one routine holding all seven kinds with `new`, `add` (`--in`, `--case <name>`, `--case else`), `wrap`, `set`, `rm`; `validate` exits 0 and `show` prints `[case …]`, `[else]` and the map body |

### A. The app (App Shell acceptance, review focus and constraints)

| ID | Criterion | Source | Check |
|---|---|---|---|
| A1 | Projects: a git repo and a non-git folder both register; `.lattice/` is created; a moved folder lists as missing with Remove, and Remove never touches the folder | [ADR2] 2; [SH] acceptance 1, Review Focus 1 | Register a temp git repo and `mktemp -d`; rename one; screenshot; Remove; the renamed folder still exists |
| A2 | The prompt bar builds a routine from plain words | [SH] acceptance 2, decision 6 (Sonnet, 40 turns, $0.50) | [SH]'s `tidy` prompt in the non-git project: `tidy.json` appears in the sidebar, Design shows the loop and the gate, `graph validate` exits 0; spend ≤ $0.50 |
| A3 | Start and approve from the app | [SH] acceptance 3 | In the non-git project (seeded with a short `README.md` to summarise, and `tidy`'s step `turns` ≥ 6 per [RM]), start `tidy`; the canvas moves live (two screenshots differ mid-run); the approval shows in the strip; Approve ends it `done` |
| A4 | Answer an escalation from the app | [SH] acceptance 4 | Copy `guardrails-escalate.ts` and its role and hook into a temp project; Continue with a note; the note is the `answer` in the log |
| A5 | Stop ends a run and leaves no session behind | [SH] acceptance 5 | Start `smoke.ts`, press Stop in attempt 1: the log ends with `exit` reason `stopped from the app` and an `end` line; the runs list shows it stopped (§4, Q5); `pgrep -f <run id>` finds nothing |
| A6 | The Inspector discloses in three levels | [SH] Goal, acceptance 6; [P1] Node inspector | On `tidy`'s step: Summary, Details, Engineering; Engineering shows attempt 1's Haiku manifest, tools and result JSON |
| A7 | A waiting question survives a server restart | [SH] acceptance 7, Review Focus 2 | Start the escalate routine, kill the dev server while it waits, restart, answer; the run continues to `end` |
| A8 | The API refuses unsafe requests | [SH] Review Focus 4; `tmp/lead-goal.md` Blockers (CSRF and Host) | `curl` a `..` id → 400 and nothing read; a `text/plain` POST → 415; a POST with `Host: evil.example` → 403 |
| A9 | A broken routine shows its error, not a blank canvas | [SH] Review Focus 5 | Write invalid JSON into a routine file; the list and Design view show the message |
| A10 | The canvas draws every block live, with a verdict's inspected evidence named | [P1] "Graph is the primary live surface", "Each verdict labels what was inspected"; [SH] Global Constraints | Screenshots of R6, R7, R8 and R3 in the Runs view: map frame, cancelled branch, call link, judge verdict naming `files` |
| A11 | Cost per run is shown | [SH] Cut by ponytail ("run analytics beyond cost per run … later", so cost per run is in); [P4] Cost metering | The runs list or run summary shows S3's spend, equal to its `end.usd` |
| A12 | Accessibility floor | [SH] Global Constraints, Accessibility floor | Tab through the shell: every control is reachable and shows a focus ring; the sidebar lists are `<nav>` with `aria-current`; every status dot has text beside it (DOM check in the browser) |
| A13 | Direction | [SH] Global Constraints, Direction; decisions 1 and 2 | Computed styles: `--s0` is `#1b1c1e`, body font starts `-apple-system`; no web-font request in the network log; no emoji in UI text; one accent hue |

### K. An agent that designs loops (the goal itself)

Added 2026-12-07 from Archie: "build a skill and documentation for the CLI so that an agent has enough context to build a loop to a spec, explain how to use the system, and design systems autonomously". Also [D] "they can use their agents to describe the loop they want and then it's built via the CLI"; [P3] Requirement 9 ("Expose the editor itself to agents"). Each K run is a fresh agent in a new non-git folder whose only Lattice context is the skill (no `src/` reads, checked in its transcript).

| ID | Criterion | Source | Check |
|---|---|---|---|
| K1 | The skill is findable: it loads in a session in this repo, and `graph` with no arguments names its path | Archie, 2026-12-07; [P3] Requirement 8 ("Error messages should state the next step") | `readlink .claude/skills/lattice` resolves to the skill folder; `npm run graph` output contains the path to its `SKILL.md` |
| K2 | Every routine the skill shows as an example validates | [P3] Design principle "One way to do each thing", so agent output is predictable | `npm test` includes a test that runs `validate` on every example routine the skill names; `graph validate` on each exits 0 |
| K3 | **Build to a spec.** Given a written spec, the agent builds the routine through `graph` alone and runs it | Lead goal ("start building my own loops"); [RM] Start here 4 | Spec: "A loop that writes `haiku.txt` with a three-line poem until a judge that inspects files says it scans; at most 3 iterations and $0.30; then a gate that needs my approval." Pass: `validate` exits 0; `show --json` has that loop, a judge `until` with `inspects: ['files']`, those limits and the gate; the file was written only by `graph`; one real Haiku run ends `waiting` or `done` or `limit`, not `failed` |
| K4 | **Explain the system.** The agent answers questions about Lattice correctly from the skill | Archie, 2026-12-07 ("explain how to use the system") | Five fixed questions, each with facts the answer must state: how a loop is kept from grading itself (`pin`, the run pauses, exit 4); what the cost ceiling is (sum of every cap, shown before a run, asks above $5); how to try a routine without spending (`--claude-bin src/node/fixtures/fake-agent.mjs`); where a run's evidence is (`.lattice/runs/<id>/`, `log.jsonl`, each attempt's `manifest.json` and `result.json`); how a person answers a question (the app's question strip, or the terminal). A fact missing or wrong is a FAIL |
| K5 | **Design from a vague intent.** The agent turns a one-line wish into a written contract, roles and a routine, checks it free, then runs it once on Haiku | Archie, 2026-12-07 ("design systems autonomously"); [V] Thoroughness; [P4] "Deterministic first", "Contracts before execution" | Intent: "I want something that keeps a project's README in step with its code." Pass: the agent writes the contract (goal, what counts as done, where a person approves, budget) before building; the routine has an exit a step can't grade itself (a `tests` or `check`, or a judge, with what it reads pinned), an iteration limit and a usd limit; it runs once with the fake agent and once on Haiku (≤ $0.30); it reports the run's state and spend from the log. Record every point where it needed `src/` or guessed a field name: each one is a FAIL to fix in the skill |

### H. Harness switch

| ID | Criterion | Source | Check |
|---|---|---|---|
| H1 | `--harness agy` selects the `agy` host | [CL] build order item 1; [ADR2] Consequences | `graph run` on `src/node/fixtures/one-step.ts` with `--harness agy --agy-bin src/node/fixtures/fake-agy-agent.mjs --yes` exits 0 and its manifest names the agy harness. No real `agy` run (§4, Q4) |

**In scope: 53 criteria** (G 5, S 6, M 8, R 11, C 4, A 13, K 5, H 1). Expected paid spend: about $2 on Haiku plus $0.50 on Sonnet (R1 to R8 ≈ $0.90 from the plans' budgets, C1 $0.30, A2 $0.50, A3/A4 ≈ $0.10, K3 and K5 ≤ $0.60 plus the designing agents' own tokens on Sonnet, about $1). The $3 cap in §1 becomes $4.

## 3. Described but deferred: not part of the finish line

| Item | Where the docs describe it | Why deferred |
|---|---|---|
| Handoffs, the handoff threshold, `graph run --resume` | [A] Sessions, handoffs; Guardrails (Durable runs); [PL3] (draft, pending approval) | [CL] build order item 5 |
| Orchestrators, workers, message channels, live messages, escalation to an agent | [A] Sessions…; [ADR1]; [PL2] decision 1 | [CL] item 5 (phase 4) |
| Proposals, approver routines, the learn template, the proposal queue | [A] Proposals; [D] round 3, 12 | [CL] item 5 (phase 5) |
| In-app visual editing (write path, a canvas that keeps its place, prompt-bar diff and revert, field edits, structure buttons) | [VE] §4 | [CL] item 4; [VE] status "awaiting Archie's approval. No code until approved" |
| Step in to a live run | [SH] decision 5 | Deferred by Archie, 2026-12-06 |
| Isolation as per-part switches; blocking MCP apps that act | [CL] item 6 | Backlog, after a basic loop is proven |
| Persistent daemon, VPS and cloud runs | [ADR2] 3; [D] round 1, location | [CL] item 5 |
| Escalation to a routine; `inspects: ['app']` | [PL6] decision 3; [PL2] decision 10 | "arrives when a routine needs it" |
| Per-candidate worktrees for concurrent writers | [PL6] decision 2 | Follow-up when needed |
| Cron and event triggers, missed-run detection | [A] model `Trigger`; [P2] Req 5; [P4] | Typed only; no plan schedules them |
| Research requirements no plan schedules: run overview with tokens and elapsed time per node, analytics and pass rates, routine versioning with diff and rollback, replay against two routine versions, enforced backpressure, autonomy tiers, typed handoff schemas, templates for every loop type | [P1], [P2] Req 8 and 11, [P3] Req 12, 13 and 15, [P4] | Not in [CL]'s build order; the research is the principle source, not the scope ([CL] "Where the truth lives") |
| The trial run on a worktree of this repo | [V] The trial run | [D] round 3, 11: "do not include this eval/demo as part of the spec/plan for the build" |
| A cold-user test with a non-technical person | [VE] §5, Q1 | Gates visual editing D and E, which are deferred |

## 4. Where the docs disagree or are silent

1. **Is phase 3 (memory) in the finish line?** [CL] defers it. A saved memory (2026-12-06) says Archie wanted "minimum viable implementations" of phases 3 and 4 to build on, and [D] round 1 calls memory "critical". [PL3] is still a draft. *Recommendation:* keep it out. The build order is the later, live decision, and the demo is usable without it. Approve [PL3] separately if you want it next.
2. **Visual editing.** The goal says "use"; [VE] finds the prompt bar has no diff and no undo, which is a trust gap for a non-technical user. *Recommendation:* out of the finish line. If you approve [VE], add its Task C (prompt-bar diff and Revert) as criterion A14, since the council called it "the first thing to do".
3. **"High quality" and "amazing" have no doc source.** *Recommendation:* hold them to the checkable proxies above (A12, A13, zero console errors in S1, group K's cold starts). Add a taste review (the `taste` skill against screenshots) as advisory, reported but not pass/fail, because no doc defines a bar for it.
4. **`agy`.** It is in build order item 1, but you said "Claude only now: no agy" (`tmp/lead-goal.md`, 21:10). *Recommendation:* H1 against the fake binary only.
5. **What Stop leaves.** [SH] acceptance 5 says the run "lists as `failed`"; commit `be755ea` made it list as `stopped`, and `projects.test.ts` asserts that. *Recommendation:* `stopped` is right ([CX] Limit's spirit: a stop is not a failure of the work). Update [SH] to match; A5 already checks `stopped`.
6. **The verification budget.** Silent. [CL] says cents need no sign-off; this pass is about $3.50 with group K. *Recommendation:* cap it at $4 and require sign-off above that.
7. **Phase 1's isolation check is stale.** [PL1] acceptance wants no user plugins in `loaded`; [PL2]'s status says those checks "were dropped, not fixed" when you chose the full setup for v1. *Recommendation:* R5 replaces it (CLAUDE.md out under `isolated`, role skill and hook in).
8. **Group K replaces the README-only cold start (was B1).** K3 to K5 test the goal as a whole. *Recommendation:* keep the three briefs as written; if you want your own wording (or your own loop as K5's intent), swap it in before the goal starts.
9. **What Lattice is not** ([A] open decision 2) is still unanswered. It doesn't block the finish line; noted for completeness.

## 5. Proposed `/goal`

```
/goal Every in-scope criterion (§2) in docs/plans/demo-acceptance.md passes at the current HEAD, as recorded in docs/plans/demo-acceptance-report.md by a fresh verifier agent that followed §1 (no source edits, isolated LATTICE_CONFIG_DIR and browser, ≤ $4), with the report's checked commit equal to HEAD and this file unchanged since Archie agreed it.
```

Why this shape rather than the plain version: binding the report to `HEAD` stops a stale pass from counting after later commits, and pinning this file stops the builder moving the bar, which is the system's own rule ([A] Guardrails, Pinning). A FAIL goes back to the Lead as work; the verifier never fixes what it checks ([CX] Proposal: "approved by someone outside the routine it changes").
