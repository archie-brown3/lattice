# Demo acceptance re-check: R3, R4, A2, A3, A10, A12, B1

**Commit checked:** `2d8def0fbbbf5e5af929dc6a5f812db93f16ae1b` (2026-12-07), from a fresh clone.

**Result: 4 PASS (R3, A2, A10, A12), 3 FAIL (R4, A3, B1). Spend: about $0.35 of the $1.50 cap.**

Setup: fresh `GW_CONFIG_DIR`, dev server on `127.0.0.1:5391` (`--bypass-lock`), headless Chrome over DevTools with a temp profile. No source changed. At the same commit `npm test` (375/375), `npm run lint` and `npm run build` exit 0.

`S` = `/private/tmp/claude-501/s/621860529074/scratchpad` (logs and screenshots; a reboot can clear it). Run ids below are shortened to their last four characters.

| ID | Verdict | Evidence | Cause of FAIL |
|---|---|---|---|
| R3 | **PASS** | `gw run guardrails-judge.ts --yes`, run `…8b4d`: `end done`; judge manifest `inspects ['files']`, `rejected []`, $0.0005; verdict cites `notes.md` line 1 "The answer is 42.". Repeat `…8265` the same. The first try, `…5eeb`, `failed` with "hit its minute budget" before the judge: the model's first reply took about 118 s of the 2-minute budget. `S/logs/r3.txt`, `r3b.txt` | |
| R4 | **FAIL** | As written, answered `y notes.md` on a terminal (`expect`). Run `…4e1e`: Haiku never escalated; both attempts reported `done` ("the target path was already specified"), so no `escalation` or `answer`. Of three more runs: `…c402` met the whole criterion (attempt 2's `instructions.md` line 58 "Your escalation was answered by owner: notes.md"); `…8f1b` escalated on attempt 2, the last, so the answer reached no attempt and the run ended `done`; `…a224` also escalated on attempt 2 (I stopped it: my script's bug). `S/logs/r4*.txt` | **Repo code**, not the wording: the fixture `.gw/routines/guardrails-escalate.ts` leaves Haiku to decide whether to escalate. Separately, `src/core/run.ts:170` adds no attempt after an answer, so an escalation on a loop's last round is dropped and the step ends `claimed`. |
| A2 | **PASS** | [SH]'s `tidy` prompt typed into the prompt bar of a non-git folder: `tidy.json` in the sidebar, Design shows the loop and the gate, `gw validate` exit 0 (warning `pin-tests`), $0.08, no console errors. Sonnet used role `writer` and said why: a new folder has no `example` role. `S/shots/a2-after.png` | |
| A3 | **FAIL** | `example.md` copied in, **Start run** in the app: 6 of 6 runs of `tidy` `failed`, "step write attempt 1: hit its turn budget", so no approval (`…996d`, `…0bd8`, `…bb7d`, `…05e5`, `…25ca`, `…eedc`). The canvas updated live. Diagnostic, same routine with `turns: 6` and a README in the folder, `…d818`: strip shows the approval, **Approve** ends it `done` (`S/shots/a3-r6-strip.png`, `a3-r6-done.png`) | **Draft wording**: the prompt fixes 3 turns; the README says 6 or more. Raising turns alone is not enough in an empty folder: `…b50c` reported `blocked`, nothing to summarise. |
| A10 | **PASS** | Runs view: map frame, "3 of 3 ok", "winner #1", "took pass"; `slow` Cancelled; call node links to the child, which renders; judge gate reads "Judge passed · inspected files". A failing judge also reads "Judge failed · inspected files". `S/shots/a10-{map,first,call,child,judge,judge-failed}.png` | |
| A12 | **PASS** | Tabbed through seven states (design, run, inspector open, approval strip, escalation strip, add folder, missing project with prompt bar): 24 to 41 stops each, 0 controls unreached, 0 without a ring; sidebar lists are `<nav>` with `aria-current`; no dot without text beside it. Enter and Space on a canvas node open the Inspector; 0 edge tab stops. `S/logs/a12.json`, `S/shots/a12-*.png` | |
| B1 | **FAIL** | Haiku `claude -p`, no user settings or MCP, clone without `CLAUDE.md`, `AGENTS.md`, `docs/`, `.agents/` (also `tmp/`, `.claude/`). Outcome good: valid routine in a non-git folder, `end done` in 2 rounds, run $0.019, builder $0.012, 9 turns. **Reads of `src/`: 1** (a Bash `grep` that returned 9 lines of `src/node/projects.ts`), plus one `ls src/node`; no `Read` tool use. It was looking for how a new folder gets starter roles. `S/logs/b1.jsonl`, `S/b1/prompt.txt` | **Docs gap**: the README does not say how a folder made from the CLI gets roles. The wording is also loose: "without reading `src/`" fails here, while "no `Read` of `src/` files" would pass. |

## Stuck points in B1

| Stuck point | Does the README answer it? |
|---|---|
| Where starter roles come from for a folder made from the CLI | No. This is the FAIL |
| Ceiling $0.63 against a $0.30 limit | Yes (Cost ceiling) |
| `judge-only` and `back-pressure` warnings, what "scans" means | Judgement calls, not gaps |

## Notes on this check

- **B1 is no longer in the draft** (§4 Q8: group K replaced it). I used its original wording, taken from an earlier session transcript. That search also showed me the earlier B1 verdict before I had mine. I read the rest of the earlier report after all seven verdicts.
- **The draft's header** says §5's `/goal` was accepted on 2026-12-07; my brief called the draft not agreed. Worth settling which is true.
- **Checks added after reading the earlier report:** the failing-judge screenshot, Enter and Space on a node, and one R3 repeat. No verdict changed.
- **My own setup error:** I first ran A3 in a folder named `notes`, which made `notes/summary.md` ambiguous. The last four A3 runs and the diagnostic used `gw-notes`, as [SH] does, with the `tidy.json` A2 produced.
- **B1 prompt:** it told the builder to approve on my behalf, since nobody was at the keyboard.

## Spend

| What | USD |
|---|---|
| Haiku sessions and judges (all run manifests, retries and diagnostics included) | 0.26 |
| A2 prompt bar (Sonnet, as the app reported it) | 0.08 |
| B1 builder (Haiku) | 0.01 |
| **Total** | **0.35** |
