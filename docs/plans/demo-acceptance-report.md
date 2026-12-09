# Demo acceptance report (dry run against the unagreed draft)

**Commit checked:** `ef4a474b5baa0336c8776f7b8fe68c5e4b7d2122` (2026-12-07). The draft says it was written against `54f03e8`.

**Result: 42 PASS, 7 FAIL, 0 N/A** of 49. **Spend: about $0.42** of the $3 cap (42 step and judge sessions $0.29, Sonnet prompt bar $0.10, C1 builder $0.006, B1 builder $0.017). Stopped and cancelled sessions record $0, so the true figure is slightly higher.

**How it was run**

- Every run happened in temp clones or temp folders under the scratchpad, with a fresh `GW_CONFIG_DIR`. The repo's `git status` is unchanged apart from this report.
- Browser: headless Chrome over DevTools. S1 used port 5173 (it was free) from a temp clone; S6 used a second server on 5174 with `--bypass-lock`.
- B1's second agent was a headless Haiku `claude -p` with `--setting-sources project,local`, in a clone with `CLAUDE.md`, `AGENTS.md`, `docs/` and `.agents/` removed.
- Screenshots and logs are in the session scratchpad, which a reboot can clear.

## G. Health

| ID | Verdict | Evidence |
|---|---|---|
| G1 | PASS | `npm test` exit 0 (362 pass, 0 fail), `npm run lint` exit 0, `npm run build` exit 0 |
| G2 | PASS | `dependencies` = `@xyflow/react`, `elkjs`, `react`, `react-dom` |
| G3 | PASS | `npm test` with fake `claude`/`agy` first on `PATH`: 362 pass, no marker file |
| G4 | PASS | No `node:` import in non-test `src/core` (the one `node:` hit is a comment, `ceiling.ts:4`) |
| G5 | PASS | No `src/node` import in `src/shell` or `src/*.tsx`; `.gw/` paths only in the legacy loader (`src/live.ts`) |

## S. Start here

| ID | Verdict | Evidence |
|---|---|---|
| S1 | PASS | Clean clone, `npm install`, `npm run dev`; bare URL opens the shell; no console errors. `/private/tmp/claude-501/s/437349826990/scratchpad/shots/s1-bare.png` |
| S2 | PASS | `$GW_CONFIG_DIR/example` holds the three routines; clone `git status` clean. `/private/tmp/claude-501/s/437349826990/scratchpad/shots/s2-added.png` |
| S3 | PASS | Run `…6ff5`: Approve, then `end done`, `usd 0.0099` under the $0.30 ceiling; `node --test tests/` 4/4. `/private/tmp/claude-501/s/437349826990/scratchpad/shots/s3-approval.png` |
| S4 | PASS | Summary, Details, Engineering; copied command `claude --resume 5eac09fa-…` equals the manifest's session. `/private/tmp/claude-501/s/437349826990/scratchpad/shots/s4-engineering-attempt.png` |
| S5 | PASS | `gw ui` on 127.0.0.1:4317 lists the example project. `/private/tmp/claude-501/s/437349826990/scratchpad/shots/s5-ui.png` |
| S6 | PASS | `?demo` advances ($0.00 to $0.42, round 2); `?run=…3d3c` shows a finished run. `/private/tmp/claude-501/s/437349826990/scratchpad/shots/s6-demo-2.png`, `/private/tmp/claude-501/s/437349826990/scratchpad/shots/s6-legacy-run.png` |

## M. Model and validator

| ID | Verdict | Evidence |
|---|---|---|
| M1 | PASS | step and loop (R1), gate (R3), parallel+first (R7), map+best and branch (R6), call (R8). R1 to R9 never use `all` or `any`, so I ran both with command steps (join events logged) |
| M2 | PASS | Five scratch routines: each exit 1 with `not-yet` ("arrives in phase 4" or "when a routine needs it") |
| M3 | PASS | `loop-exit` and `loop-limit`, exit 1 |
| M4 | PASS | `pin-tests` warning |
| M5 | PASS | `parallel-writers` warning |
| M6 | PASS | `blocks-cycle-a.ts` exit 1, `call-cycle` |
| M7 | PASS | `blocks-map` ceiling 0.4; uncapped routine with closed stdin: "Run with no spending ceiling? Not run.", exit 1, no session |
| M8 | PASS | Exit 0 (R6), 1 (M2), 2 (R1), 4 (R2); `--json` parses for validate, show, new, add, set, rm, wrap, run |

## R. Real runs

| ID | Verdict | Evidence |
|---|---|---|
| R1 | PASS | Run `…09f4` exit 2, `exit loop limit`; `work/1`, `work/2` each have the four files; Haiku, $0.0079 each |
| R2 | PASS (with setup) | `pinned/check.test.mjs` is not in the repo: on a clean checkout the run exits **1** ("hit its turn budget", `…fa03`). With a failing test file created first, `…62c7` exits 4 with `pin-changed ["pinned/check.test.mjs"]`, then `exit paused` |
| R3 | **FAIL** | 3 of 3 runs `failed` (`…d8f4`, `…4460`, `…58b2`). The agent wrote `notes.md` into `work/1/`, not the project folder, so the judge found nothing. Judge scope held: `inspects ['files']`, tools Read/Grep/Glob, $0.001; no passing verdict was ever seen here |
| R4 | **FAIL** | `escalation` then `answer` (note `notes.md`) logged, and attempt 2's result says it got the answer. But attempt 2's `instructions.md` does not contain "Your escalation was answered by": the text goes into the `-p` prompt (`executor.ts:365`), which no file in the run folder records (`…d6a9`) |
| R5 | PASS | `isolated` returned `null`; `inherit` returned "Never take over Archie's screen." Role skill `gw-role-builder:check-skill` loaded; "log-start hook ran" is in the transcript (`hookEvents` names it only `SessionStart:startup`) |
| R6 | PASS | `…3d3c`: 3 `item` events, 3 `write` attempts keyed `fan[0..2]/`, `join best winner 1`, `route pass`; canvas "3 of 3 ok · winner #2 · took pass" |
| R7 | PASS | `…51fb` done in 10.7 s, `winner 1`, `slow` cancelled, manifest `ended: cancelled`, no process left |
| R8 | PASS | `…bf17` calls `…ea0f` (`parent.json`, `end done`); a gate on `call.write.line` passed in `…4421`; the node link opens the child |
| R9 | PASS | S3 log: `claimed` (seq 4), verdict (5), `verified` (6). Canvas draws Claimed (amber, `/private/tmp/claude-501/s/437349826990/scratchpad/shots/a10-judge.png`) and Verified (green, `/private/tmp/claude-501/s/437349826990/scratchpad/shots/s3-approval.png`) differently; the claimed shot is from another run, as S3's lasted 0.1 s |
| R10 | PASS | `end.usd` equals the manifest sum: R1 0.01570926, R3 0.00965595 |
| R11 | PASS | My probes for findings 1, 2, 3, 4, 6: 5/5 (`/private/tmp/claude-501/s/437349826990/scratchpad/r11.test.ts`) |

## C. CLI

| ID | Verdict | Evidence |
|---|---|---|
| C1 | PASS | Haiku, 9 turns, $0.006: only `npm run gw` wrote the file, `show` between edits; `validate` exit 0; `editable: true`, loop `fix` > `build`, gate `review` |
| C2 | PASS | Refused edit: same hash, exit 1, "fix them in the same edit, or pass --force"; `--force` wrote; a shape error stayed refused |
| C3 | PASS | `editable: false`; `set` exit 1, "Start one with gw new <name>.json" |
| C4 | PASS | All seven kinds with `new`/`add`/`--in`/`--case`/`wrap`/`set`/`rm`; `validate` exit 0; `show` prints `[case bug]`, `[else]`, map body |

## A. App

| ID | Verdict | Evidence |
|---|---|---|
| A1 | PASS | Git and non-git folders register with `.gw/`; renamed one shows "missing"; Remove left the folder. `/private/tmp/claude-501/s/437349826990/scratchpad/shots/a1-missing.png` |
| A2 | **FAIL** | Sonnet ($0.10) built the right loop and gate, but `gw validate` exits 1: `role-missing` (a new folder has no `.gw/roles/`). The bar's reply was only "I've added the loop and the approval gate, and I'm reporting the result now." Start run is disabled; the reason is in a hover tooltip. `/private/tmp/claude-501/s/437349826990/scratchpad/shots/a2-done.png` |
| A3 | **FAIL** | With the role copied in: 2 of 2 runs `failed`, "hit its turn budget" at the prompt's 3 turns. At 6 turns: attempt 1 wrote `.gw/notes/summary.md` (wrong place), attempt 2 reported blocked. Live canvas worked; Approve never reached (it does work in S3). `/private/tmp/claude-501/s/437349826990/scratchpad/shots/a3-live-1.png` |
| A4 | PASS | Continue with a note; log `answer` has "write notes.md please". The copied `.ts` could not load until I repointed its `../../src/core/` import. `/private/tmp/claude-501/s/437349826990/scratchpad/shots/a4-done.png` |
| A5 | PASS | `exit … "stopped from the app"`, `end`, listed Stopped, `pgrep` empty (`…ae65`). `/private/tmp/claude-501/s/437349826990/scratchpad/shots/a5-stopped.png` |
| A6 | PASS | Three levels; Haiku manifest, tool list, result JSON (on a failed `tidy` run). `/private/tmp/claude-501/s/437349826990/scratchpad/shots/a6-engineering.png` |
| A7 | PASS | Dev server killed while waiting, restarted, answered: `answer "after restart"`, `end done` (`…6a53`) |
| A8 | PASS | Both servers: `..` ids 400, `text/plain` 415, `Host: evil.example` 403 |
| A9 | PASS | "broken.json: Expected double-quoted property name…" in Design, "1 error" in the list. `/private/tmp/claude-501/s/437349826990/scratchpad/shots/a9-broken.png` |
| A10 | **FAIL** | Map frame, cancelled branch and call link are right. The R3 judge gate names `files` nowhere: not on the canvas, and not in the inspector for a failed verdict (`inspect.ts` `verdictLine` drops it). A passing gate names it in the inspector only. `/private/tmp/claude-501/s/437349826990/scratchpad/shots/a10-judge.png`, `/private/tmp/claude-501/s/437349826990/scratchpad/shots/a10-wc-gate.png` |
| A11 | PASS | Runs list "$0.01" matches `end.usd` 0.0099 |
| A12 | **FAIL** | All buttons and fields reachable with a ring, navs have `aria-current`, status dots have text. But a focused canvas node ignores Enter and Space, so the Inspector can't be opened from the keyboard. Canvas edges are also tab stops with no ring. `/private/tmp/claude-501/s/437349826990/scratchpad/shots/a12-focus-signoff.png` |
| A13 | PASS | `--s0 #1b1c1e`, font starts `-apple-system`, no web-font or external request, no emoji, one accent `#f2662e` |

## B and H

| ID | Verdict | Evidence |
|---|---|---|
| B1 | **FAIL** | The outcome worked: valid routine in a non-git folder, `end done` in 2 rounds, $0.019, 14 turns. But the transcript reads `src/` 7 times through Bash (`model.ts`, `gw.ts`, `ceiling.ts`). Stuck points the README doesn't answer: block JSON shapes (it points to `src/core/model.ts`), role file format, answering an approval from the CLI, and why the ceiling is $0.63 against a $0.30 limit. `/private/tmp/claude-501/s/437349826990/scratchpad/logs/b1.jsonl` |
| H1 | PASS (other fixture) | The named `fake-agy.mjs` writes no `result.json`, so it exits 1. With `fake-agy-agent.mjs`: exit 0, manifest `harness: agy` |

## FAILs, ranked by harm to a first-time user

1. **A2:** a routine built in your own folder can't start, and the app doesn't plainly say why.
2. **R3:** agents write files under `.gw/` instead of the project (also seen in A3), so correct routines fail. Likely cause, not proven: the only absolute path in the instructions is the result file's.
3. **A3:** the documented `tidy` loop did not finish in 3 tries. The app shows "Failed" with no reason.
4. **B1:** building your own loop needs the source code.
5. **A12:** keyboard users can't open the Inspector.
6. **A10:** you can't see from the canvas what a judge looked at.
7. **R4:** audit gap only; the answer does reach the agent.

## Seen on the way (not criteria)

- A failed step shows no reason anywhere in the app ("hit its turn budget" appears only in `log.jsonl`).
- Running out of turns fails the whole run, even inside a loop with rounds left.
- A command step that exits non-zero still shows Done and counts as ok in an `all` join.
- Stopped and cancelled sessions record `usd: 0`.
- The `write-and-check` starter passed. `ask-when-unsure` was not run.

## Fix in the draft before agreeing it

- **R2:** commit `pinned/check.test.mjs`, or say to create it.
- **R4:** decide where the answer must be recorded.
- **H1:** name `fake-agy-agent.mjs`.
- **A4:** say how a copied `.ts` routine resolves its imports.
- **M1:** add `all` and `any` runs.
- **B1:** "no read of `src/`" clashes with the README sending readers to `src/core/model.ts`; also say who answers the approval.
- **§1:** still names Cua Driver.
