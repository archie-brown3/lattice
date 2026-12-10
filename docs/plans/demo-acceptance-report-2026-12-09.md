# Demo acceptance report, 2026-12-09

**Commit checked:** `fb4062b807c5eadb200ef5187a14ca01bca30bf1` (origin/main HEAD), fresh clone, `npm ci`.

**Result: 51 PASS, 2 FAIL (S2, R10) of 53.** **Spend: about $0.89** of the $4 cap.

## Conditions and deviations

- Isolated `LATTICE_CONFIG_DIR`, temp project folders, headless Chrome with a temp profile. Dev server on port 5391 (5173 was held by another process), `graph ui` on 4317.
- Stale names applied as the brief says: `gw` → `graph`, `GW_CONFIG_DIR` → `LATTICE_CONFIG_DIR`, `.gw/` → `.lattice/` (C1, C3, A2, A8, M2, S2).
- Besides the checklist and README, I read the plan sections that C1, C2, A2, A12, A13 and R11 cannot be run without: `phase-7-cli-editing.md`, `app-shell-mvp.md`, and the findings in `phase-6-task-a-review.md`. No earlier acceptance report, `tmp/` file or commit message was opened. The session did load the repo `CLAUDE.md` and recalled memories automatically.
- The K3 to K5 designing agents ran on **Sonnet** (as §2's budget paragraph assumes, although no K criterion names it). Their Lattice runs were Haiku. No real `pi` or `agy` run.
- After the finding under R10, a fix was built in a separate worktree, against the brief's "change no source". The Lead has since said to leave it for review. **Every verdict here is for `fb4062b`, without the fix.**

Screenshots are in `/private/tmp/claude-501/s/647952888108/scratchpad/shots/` (temporary folder; a reboot can clear it).

## Criteria

| ID | Verdict | Evidence |
|---|---|---|
| G1 | PASS | `npm test` 565/565, `npm run lint` and `npm run build` exit 0 |
| G2 | PASS | `dependencies`: `@xyflow/react`, `elkjs`, `react`, `react-dom` |
| G3 | PASS | Trap `claude`/`agy` (exit 99, writes marker) first on PATH: 565/565, no marker |
| G4 | PASS | No `from 'node:` in non-test `src/core` |
| G5 | PASS | No UI import of `src/node`; `.lattice/` paths only in comments and the legacy loader (`live.ts` `legacyBase`) |
| S1 | PASS | Bare URL shows the shell, no console errors (`s1-bare-url.png`). Port 5391, not 5173 |
| S2 | **FAIL** | The click works: six routines listed, copy under the config folder (`s2-example.png`). But after `npm install`, `git status` in the clone shows `M package-lock.json` (the lockfile still says `graph-wizard-prototype` and has no `bin`). The click itself changed nothing in the repo |
| S3 | PASS | Run `…19-06-15-745Z-280b`: approved in the strip, log ends `end done`, `usd` 0.0109 ≤ 0.40, `node --test tests/` 4/4 (`s3-question.png`, `s3-done.png`) |
| S4 | PASS | Summary, Settings, Engineering; manifest and copied `claude --resume 69040c09-…` match the manifest's session (`s4-l1.png`, `s4-l3.png`, `s4-resume.png`) |
| S5 | PASS | Built app on `127.0.0.1:4317` lists the example project (`s5-ui.png`) |
| S6 | PASS | `?demo` advances (`s6-demo-1.png`, `s6-demo-2.png`); `?run=` shows the finished map run (`s6-legacy-run.png`) |
| M1 | PASS | All seven blocks in R1 to R8. R1 to R9 never use joins `all` or `any`, so two scratch runs covered all four joins on both `parallel` and `map` (command steps, free) |
| M2 | PASS | `not-yet`, exit 1: channels (phase 4), workers (phase 4), `to: {step}` escalation (phase 4), routine escalation and `inspects: ['app']` ("when a routine needs it") |
| M3 | PASS | `loop-exit`, `loop-limit` (missing and `{}` limits), exit 1 |
| M4 | PASS | `pin-tests` warning |
| M5 | PASS | `parallel-writers` warning |
| M6 | PASS | `blocks-cycle-a.ts`: `call-cycle`, exit 1 |
| M7 | PASS | `blocks-map` ceiling $0.40; uncapped step and a $6 step both ask, refuse on closed stdin, create no run |
| M8 | PASS | `--json` parses for validate, show, new, add, set, rm, wrap, run; exit 0 (S3), 1 (M2), 2 (R1), 4 (R2) |
| R1 | PASS | `smoke.ts` exit 2, `exit loop limit`, `work/1` and `work/2` complete, Haiku, $0.0083 each |
| R2 | PASS | Exit 4; `pin-changed pinned/check.test.mjs`, then `exit fix paused` |
| R3 | PASS | Judge `inspects: ['files']`, `rejected: []`, quote "The answer is 42." in `notes.md`, judge $0.0015 |
| R4 | PASS | `escalation` then `answer`; `work/2/instructions.md` has "Your escalation was answered by owner: notes.md" |
| R5 | PASS | `log-start` hook output "log-start hook ran", outcome success; `check-skill` loaded. Probe: `isolated` → null, `inherit` → "Never take over Archie's screen." |
| R6 | PASS | Three `item` events, items `fan[0..2]`, `join` winner 1 (25 words of 19, 25, 21), `route pass`; canvas "3 of 3 ok", "winner #2", "took pass" (`runs-blocks-map.png`) |
| R7 | PASS | 11 s, `winner: 1`, `slow` cancelled, no process left. Its cost logged as $0 (see R10) |
| R8 | PASS | `call` → child `…19-07-56-582Z-510c` with `parent.json`, `done`; link opens it (`r8-child.png`). `call.write.line` read by a gate in a fake-agent run |
| R9 | PASS | S3 log: `claimed`, verdict, `verified`. Claimed and Verified look different (`runs-smoke.png`, `s3-done.png`). S3's claimed state lasts about 100 ms, so its shot is from R1 |
| R10 | **FAIL** | The written check passes (R1 and R3: `end.usd` equals the manifest sum). The criterion, "every spend counts", does not hold: a cancelled Claude session is recorded as $0. See below |
| R11 | PASS | Scratch tests of findings 1 to 4 and 6 against `run()` with a fake executor: 9/9, then deleted |
| C1 | PASS | Haiku built `probe-built` for $0.0103; validate 0, `editable: true`, loop `fix`/`build`, gate `review`; only `graph` wrote it, `show` between edits; fake-agent run ends `limit` |
| C2 | PASS | Bad `add` refused, hash unchanged, message gives the next step; `--force` writes; malformed block refused with `--force` |
| C3 | PASS | `smoke.ts` `editable: false`; `set` exit 1, "Start one with graph new <name>.json", file unchanged |
| C4 | PASS | All seven kinds with `new`, `add` (`--in`, `--case bug`, `--case else`), `wrap`, `set`, `rm`; validate 0, `show` prints cases, else, map body |
| A1 | PASS | Git repo and plain folder registered by Paste path (native dialog not opened), `.lattice/` created; moved folder "missing"; Remove left it on disk (`a1-missing.png`) |
| A2 | PASS | Prompt bar wrote `tidy.json` (loop and gate), validate 0, $0.09. It used role `writer`, as the project had no `example` (`a2-after.png`) |
| A3 | PASS | Live canvas (`a3-mid-1.png`, `a3-mid-2.png`), approval in strip, `end done` |
| A4 | PASS | Continue with "use notes.md" is the `answer` in the log |
| A5 | PASS | Stop plus its confirm during attempt 1: `exit failed stopped from the app`, `end failed`, listed Stopped, no process |
| A6 | PASS | Three levels; Engineering shows Haiku model, tools list, result and transcript path. The result is shown as fields, not raw JSON (`a6-l3.png`) |
| A7 | PASS | Dev server killed while waiting, restarted, answered; run ended `done` (`a7-after-restart.png`, `a4-done.png`) |
| A8 | PASS | `..` ids 400, `text/plain` POST 415, `Host: evil.example` 403 (dev server and `graph ui`) |
| A9 | PASS | List shows "1 error", Design shows the JSON parse message (`a9-broken.png`) |
| A10 | PASS | Map frame, cancelled branch, call link, "Judge passed · inspected files" (`runs-*.png`) |
| A11 | PASS | Runs list "Done · $0.01"; S3 `end.usd` 0.0109 |
| A12 | PASS | 46 of 46 controls reached by Tab; focus ring on controls and canvas cards (`a12-node-focus.png`); three `<nav>` with `aria-current`; every dot has text |
| A13 | PASS | `--s0` `#1b1c1e`, `-apple-system`, no font requests, no emoji, one accent token. Note: state hues also colour kind icons, text and borders, beyond the plan's "square dots only" |
| K1 | PASS | `.claude/skills/lattice` → `../../skills/lattice`; usage names `SKILL.md`; skill loaded in K3 to K5 |
| K2 | PASS | `cli.test.ts` validates every starter routine the skill names; all six exit 0 |
| K3 | PASS | Judge loop (`inspects: ['files']`, 3, $0.30) and approval gate, built with `graph` only; real run reached the gate (`q1` asked), $0.011. The process ended with the agent's session, so the log has no `end` |
| K4 | PASS | All five answers carry the required facts |
| K5 | PASS | Contract written first; pinned script plus judge as the exit; 1 round, usd limit; fake then Haiku run `done`, $0.011. It listed `src/node/fixtures` once; the skill already gives that path. No `src/` file read, no guessed field refused |
| H1 | PASS | Fake `agy`: exit 0, manifest `harness: agy` |

## FAILs and causes

| ID | Cause | What is wrong |
|---|---|---|
| R10 | **repo code** | Cancelled or timed-out Claude sessions are recorded as `usd: 0`. `host-claude.ts` sends SIGTERM, so `claude` writes no `result` line, the only place it reports cost. Stop (`launch.ts`) also signals the whole group. Run totals and dollar limits undercount. Seen in R7 and A5 |
| S2 | **repo code** | Stale `package-lock.json` is rewritten by `npm install`, so a clean clone is dirty before any use |

**R10 fix, unreviewed:** uncommitted in `/Users/archiebrown/dev/worktrees/graph-wizard-prototype/cancelled-session-cost` (branch `fix/cancelled-session-cost`). It sends SIGINT first and has Stop signal the runner first. In that worktree: 567/567 tests, lint and build pass; real Haiku race and Stop each recorded $0.0068. `agy` was not checked.

## Not criteria, worth a look

- An unknown escalation target such as `{"to": {"agent": "x"}}` validates with no issue.

## Spend

| What | USD |
|---|---|
| Lattice runs on real agents (from manifests, fix checks included) | 0.203 |
| K3, K4, K5 agent sessions (Sonnet) | 0.574 |
| A2 prompt bar (Sonnet) | 0.090 |
| C1 builder (Haiku) | 0.010 |
| Signal experiment (one reported result; the other reports none) | about 0.003 |
| Cancelled sessions logged as $0 (estimate) | about 0.01 |
| **Total** | **about 0.89** |

This excludes the verifier's own session.

## Follow-up (2026-12-10)

- **R10** fixed in `d26cfd5`: the host interrupts a Claude session (SIGINT) before killing it, so its result line and spend are recorded; Stop signals the runner first. A cancelled `agy` session still records $0 (agy reports cost only in its final result).
- **S2** fixed in `46cd0b2`: `package-lock.json` regenerated (name and `bin` only).
