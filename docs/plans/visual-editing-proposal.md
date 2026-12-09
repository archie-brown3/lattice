# In-app visual editing: architecture proposal

**Status: Option A approved & core shipped on 2026-12-07 (`f35a214`, `1d30dc7`, `53edce6`).** Built: `PUT`/`POST` routine write path with canonical-JSON base hash + Undo (Task A), viewport-preserving canvas without remounting (Task B), collapsible Blocks palette with semantic drop zones into loops/maps and between blocks, distinct block silhouettes per kind, plain-English Inspector field/condition/branch-case editing & Delete (Tasks D/E), native macOS folder picker, and in-app New routine/loop empty state. Task C (prompt-bar diff marks and Revert) landed 2026-12-09; nothing remains from this proposal. Originally written 2026-12-06 against `629a2ee`.

**Read first:** `CONTEXT.md` (Edit, Snapshot, Routine), `docs/adr/0002` (plain JSON, HTTP API boundary), `docs/plans/phase-7-cli-editing.md` (the edit engine; its approved decision 2 says visual editing "layers on top of `tryEdit` + `editFile` (with a base hash)"), and `docs/plans/app-shell-mvp.md`.

## 1. The real problem

The stated task is "visual editing on the canvas". The real one is narrower: **a non-technical person can get the routine they meant, and trust it, without a terminal.**

Today they can almost do that already. The prompt bar builds and changes routines in plain words through `gw`. What stops them trusting it:

| Gap | Today | Cost to the person |
|---|---|---|
| No record of what changed | The prompt bar writes the file; the canvas reloads and refits | They can't see what the agent did, so they can't check it |
| No way back | Nothing to undo a prompt-bar change | A bad change means describing the old routine again |
| Small tweaks are expensive | Fixing a typo in a prompt or a $0.10 budget costs a Sonnet session: up to $0.50 and 20–60 s, and it isn't deterministic | They stop tweaking, or pay for every tweak |
| The canvas jumps | Any content change remounts the canvas (`Shell.tsx` keys it by `revision(routine)`), so it re-lays out and re-fits | They lose their place after every change |

Research and intent agree on where this should land:
- **Files stay the source of truth. The GUI renders them, and the CLI edits them** (Pillar 1, Design principles; Pillar 3, Requirement 1).
- **Agent edits need diffs and a way back** (Pillar 1, Summary and "Routine versioning": "edits to routines … need diffs, lineage and rollback in the UI, especially edits made by agents", from mem0 and Mistele).
- **Plain words are the main way to design a loop:** "they can use their agents to describe the loop they want and then it's built via the CLI" (Discussion, Archie's replies). The canvas is "for seeing and steering runs" (Discussion, Emerging shape).
- **Not chat-first** (Pillar 1, Non-goals), so the prompt bar stays single-shot.
- **Don't rebuild canvas mechanics** (Pillar 1, Non-goals).

**Who edits, and how:**

| Who | Surface | Edits |
|---|---|---|
| Non-technical person | The app: the prompt bar to describe a change, the inspector to tweak it | `.json` routines |
| Engineer | The CLI (`gw add/wrap/set/rm`), a text editor, or the app | `.json`; `.ts` by hand only |
| Agent | The CLI, and the prompt bar's agent through `gw` | `.json` |

All three write the same file. Edits never touch a run in progress, because a run reads only its own snapshot (CONTEXT.md, Snapshot).

## 2. Approaches

Two choices sit on different axes: what goes over the wire, and where the person edits.

### Wire: what the app sends

**W1. Whole-routine PUT with a base version (recommended).**
- `PUT /api/projects/:p/routines/:file` takes `{ base, routine }`.
- The client makes each change with the same pure `apply`/`tryEdit` the CLI uses (`src/core/edit.ts`). It therefore shows errors before anything is sent, then sends the result.
- The server is the authority, so it trusts nothing from the client:
  - it returns 409 if `base` is stale;
  - it re-runs `validate` and refuses introduced errors, by the same rule as `editFile`;
  - it writes atomically.
- Undo, revert, move (`rm` then `add`) and any batch are all "send an earlier or a computed routine". That is one route and one server function.

**W2. PATCH with Edit ops** (`{ base, edits: Edit[] }`). The server applies the ops.
- For: the wire carries intent, so a log could say "set fix.run.prompt"; a daemon could rebase ops onto a newer file.
- Against:
  - undo needs either inverse ops (an inverse `rm` needs its old place; an inverse `wrap` needs `unwrap`, which phase 7 cut) or a whole-routine write anyway, which makes two routes;
  - rebasing a `set` onto a file someone else changed silently overwrites them, and refusing is safer;
  - the CLI is already the scriptable surface for agents (Pillar 3, Requirement 9), so the HTTP route doesn't need to be a second one.

**W3. No new write route: the prompt bar stays the only editor.** It is honest, and costs nothing to build. But every tweak costs money and time, and there is still no way back. Rejected as the end state, though the council's strongest point survives from it: fix the prompt bar's trust gaps first (§4, Task C).

### Surface: where the person edits

**S1. Inspector forms (recommended).** The inspector's existing **Details** level becomes editable fields. Deterministic and free, it reuses `inspect.ts`, which already lists exactly those fields. Structural changes (add, remove, move) are buttons in the inspector, not canvas gestures.

**S2. On-canvas drag and drop (n8n-style):** a palette, dragging blocks between edges and into loops. This fights the model:
- edges are derived from order and never stored (`graph.ts`);
- ELK lays everything out, and no positions are stored;
- nested drop targets across loop, parallel, branch and map containers are the hardest canvas mechanics there are, which is what Pillar 1 says not to rebuild.

It would need either stored positions (a layout sidecar, a second source of truth) or a custom drop-target system on top of auto-layout. Deferred.

**S3. A raw JSON editor** (a textarea over the whole routine, or per field). An engineer can already use their own editor and the CLI. A non-technical person can't use it, and it invites shape errors. Cut (council: Executor and Contrarian).

### Confirmation: when a change counts

**Server-confirmed (recommended).** The local round trip takes milliseconds. The client checks with `tryEdit` before sending, so the person sees an error instantly, and the server's answer is what the canvas shows.

**Optimistic** would add rollback paths for no visible gain on localhost. Revisit with a remote daemon.

## 3. Attacking the favourite (W1 + S1 + server-confirmed)

| Attack | What happens | Answer |
|---|---|---|
| **The CLI edits while the app is open** | The app's `base` goes stale | `base` is a hash of the routine's **canonical JSON** (`JSON.stringify(parsed)`), not of the file bytes, so a whitespace-only reformat doesn't count as a change (Contrarian). A real change gets a 409. The app reloads and says: "This routine changed while you were editing (from the prompt bar or `gw`). It's reloaded; make your change again." No auto-rebase. The 5 s poll already shows outside changes when nothing is pending |
| **The prompt bar is working while someone types in the inspector** | The prompt bar's agent writes through `gw`, bypassing the app's base | The server refuses a PUT while that project's prompt is running (409, reusing `api.ts`'s existing `prompting` set), so the guard isn't client-only (peer review). The inspector shows "The prompt bar is changing this routine…" and is read-only until it finishes |
| **An invalid intermediate state** (iterations 0, an empty role) | `tryEdit` reports introduced errors | Not sent. The field keeps the typed value, shows the validator's message under it, and Esc restores the saved value. The app never offers "save anyway"; the CLI keeps `--force`. New blocks come from templates that are **valid by construction**, and a test pins that each one, added to an empty routine and inside a loop, introduces no error |
| **Autosave on blur of half-typed text** | Saving on every blur could save garbage | Save on Enter, or on blur only when the value changed and passes `tryEdit`. Long text (a prompt) saves on blur or ⌘Enter. A free-text prompt is always valid |
| **Undo** | The last routine before the change, sent back | One level, not a stack (council). Undo is a PUT of the previous routine with `base` set to the current version, so **the hash is never bypassed** (this answers the Contrarian's "undo overwrites concurrent changes"). It may restore an error the change had fixed, so it skips the introduced-error check, but never past a `shape` error. The slot empties when the file changes outside the app, because undoing past someone else's change would erase it. The same slot serves prompt-bar changes (shown as **Revert**) and inspector changes (⌘Z) |
| **A `.ts` routine** | `editable: false` | Read-only. The inspector shows "Written in TypeScript: edit the file in your editor." No editable-copy button (cut: it forks silently and drifts, peer review 4) |
| **A run in progress** | The run reads its snapshot | Edits apply from the next run. Design view shows one line while a run of this routine is live: "A run is in progress. Changes apply from the next run." Runs view stays read-only. It shows `runs/<id>/routine.json`, not the file |
| **The localhost trust boundary** | Any web page could try to PUT a routine, and routines run Claude Code | `api.ts` already refuses non-localhost `Host` headers (DNS rebinding) and any write that isn't `application/json` (no cross-site simple request). **PUT must join that gate:** today the check names only POST and DELETE, and `readBody` runs only for POST. Task A pins it with a test |
| **The client and server validators disagree** (a future daemon) | The client's check passes and the server refuses | The server always decides. The client's check only makes the error appear sooner. A refusal shows the server's message in the same field |
| **Semantic intent is lost on the wire** | The server sees blobs | Lineage comes from comparing `before` and `after` (Task C's `changes()`), which works the same for prompt-bar and inspector edits. Phase 5 proposals can still carry `Edit[]` in core |

## 4. Recommendation: the smallest version

**W1 + S1 + server-confirmed, built in this order:**
1. **A, the write path.**
2. **B, a canvas that keeps its place.**
3. **C, trust in the prompt bar:** see what changed, and revert it.
4. **Then a cold-user test** (open question 1).
   - One non-technical person gets one task: "Make a loop that fixes the tests, and asks me before it finishes."
   - They use the prompt bar and Revert only.
   - Pass: they finish unaided in 10 minutes and can say what the routine will do.
5. **D, field edits, Delete and Undo** in the inspector. Build it unless the test shows the prompt bar alone is enough. Free tweaks pay for themselves either way: a prompt fix shouldn't cost a Sonnet session.
6. **E, structure buttons.** Build them only if the test shows people reach for add or move and the prompt bar fails them.

With A to D, a non-technical person:
- builds a loop by describing it;
- sees exactly what was built;
- reverts it if it's wrong;
- tweaks instructions, budgets and limits for free.

That is "build a loop without the CLI" with no canvas gestures.

**Ponytail ladder, element by element:**

| Element | Rung | Result |
|---|---|---|
| Drag-and-drop canvas editing | 1 (YAGNI) | Cut; add when a user test shows people reach for the canvas |
| PATCH ops route | 1 | Cut; PUT covers undo, move and batches |
| Raw JSON field editor | 1 | Cut; engineers have the file and `gw` |
| `.ts` "editable copy" | 1 | Cut; it forks and drifts |
| Undo stack and redo | 1 | Cut to one level (council); add a stack when someone undoes twice |
| API schema version field | 1 | Cut (the chairman wanted one); add it when a second implementation exists |
| Editing conditions in forms | 1 | Cut; conditions are trees, so they change through the prompt bar |
| Editing ids, trigger and routine name | 1 | Cut; titles are editable, and ids come from the title at creation |
| Auto-rebase on conflict | 1 | Cut; reload and say so |
| On-disk edit history | 1 / 2 | Cut; git covers it where present, and Phase 5 brings lineage |
| Apply, validate, introduced errors | 2 (reuse) | `apply`, `validate`, and the introduced-error rule from `tryEdit`, extracted as `introduced(before, after)` |
| Atomic write, read refusal | 2 | `edit-file.ts`'s `read` and `write`; `newFile` for "New routine" |
| Field list | 2 | `inspect.ts`'s `detailsOf` gains a path and an input type per row |
| Prompt-running lock | 2 | `api.ts`'s `prompting` set |
| Hash | 3 (stdlib) | `node:crypto` `createHash('sha256')` |
| Inputs | 4 (native) | `<input>`, `<textarea>`, `<select>`; `<details>` stays |
| Undo | 7 | One `{ routine }` slot in the Design view's state |
| "What changed" | 7 | `changes(before, after)`: block ids added, removed and changed, compared by JSON; about 15 lines, pure |

### What each task delivers

**Task A: the write path** (server; worktree)
- `readRoutine` returns `version`, the sha256 of the canonical JSON, for `.json` routines. `RoutineDetail` gains `version?: string` and `roles: string[]`, which are the `.gw/roles/*.md` basenames, so the role field can be a select.
- `PUT /api/projects/:p/routines/:file` takes `{ base: string; routine: Routine; undo?: boolean }` and answers with a `RoutineDetail`:
  - 404 if there's no such file;
  - 409 `{ error, version }` if `base` is stale or a prompt is running;
  - 400 if it refuses: introduced errors (skipped when `undo`, but never past a `shape` error), or a `.ts` file.
- `POST /api/projects/:p/routines` takes `{ file }` and creates the file through `newFile`; 409 if it exists.
- PUT goes through the JSON content-type gate and `readBody`.
- `edit-file.ts` gains `saveFile(file, routine, { base, undo })` and `versionOf(routine)`. `core/edit.ts` exports `introduced(before, after)`, and `tryEdit` uses it.
- Tests: stale base → 409, file untouched; introduced error → 400, untouched; undo restores an error but never a shape error; `.ts` → 400; PUT without `application/json` → 415; PUT while prompting → 409; whitespace-only reformat → same version.

**Task B: the canvas keeps its place** (canvas; worktree, parallel with A)
- The canvas is keyed by **structure** (block ids and parents), not content. A field edit re-renders in place. A structural edit relays out but doesn't re-fit after the first fit, so the viewport stays.
- A `changed?: string[]` prop marks blocks with `data-changed`: a hairline accent ring that fades after a few seconds, honouring `prefers-reduced-motion`.
- Check by screenshots before and after a field edit and an added block: same viewport, and the marked node visible.

**Task C: trust in the prompt bar** (after A and B)
- Before sending a prompt, the Design view keeps `{ routine, version }`.
- When the prompt finishes, it reloads, computes `changes(before, after)`, marks the changed blocks on the canvas, and replaces the bar's summary line with "Changed: added review · changed fix · removed old" and a **Revert** button. Revert is an undo PUT of `before`.
- The inspector shows the read-only line while a prompt runs.
- A new routine made by the prompt bar has nothing to revert to, so Revert doesn't show.
- Tests: `changes()` (pure); Revert restores the file exactly. Screenshot of a prompt-bar change with its marks and Revert.

**Task D: field edits, Delete and Undo** (after C and the test; open question 1)
- `inspect.ts`: `details` rows gain `{ path, input: 'text' | 'long' | 'number' | 'select' | 'list', options? }`. Rows without a path stay read-only, which covers complex conditions and `branch`/`map`/`call` internals; they're edited through the prompt bar.
- Editable fields: **every row `inspect.ts` already shows that maps to one scalar path, and nothing else.**
  - **Step:** title, role (a select from `roles`), model, instructions, spending cap, turns, minutes, command, who/ask.
  - **Loop:** title, max rounds, minutes, spending cap.
  - **Gate:** title, on fail.
  - Conditions (`until`, `pass`) stay read-only: they are trees, and change through the prompt bar.
- Labels in plain words, each with a one-line hint for the jargon:
  - "Instructions" (prompt);
  - "Spending cap" (budget usd);
  - "Max rounds" (iterations);
  - "Done when" (until).
- `src/shell/editor.ts`: a `useEditor(project, file, detail)` hook.
  - `edit(e: Edit)` runs `tryEdit` locally, then PUTs, then replaces the detail.
  - It returns per-field errors.
  - It handles 409 by reloading with the message.
  - It keeps the previous routine in the one undo slot.
- **Delete** (a button, or ⌫ on a selected node) is `rm`. **Undo** (⌘Z and a toolbar button) restores the slot. There's no confirm, because undo covers it.
- **New routine** (a sidebar button) prompts for a name, then POSTs `{ file }`.
- Tests: each field row's path round-trips through `apply` (pure). Screenshots of an inspector field error, Delete then Undo, and the 409 message after a `gw set` from a terminal.

**Task E: structure buttons** (held; open question 1)
- **"Add after"** in the inspector, with a menu in plain words:
  - "An agent does a task";
  - "Run a command";
  - "Ask a person";
  - "Repeat until done": a loop holding one agent step, `until` tests, 3 rounds;
  - "Check before going on": a gate needing approval.
- **"Add inside"** for loops, and **Move up/down** within the block's list (`rm` and `add` locally, one PUT).
- **"Repeat this until done"**: `wrap` on one block into a loop.
- An "Add the first block" button on an empty routine.
- Templates live in `src/shell/blocks.ts` with `nextId(routine, title)`. Each is tested valid by construction.

### Files

| File | Task | Change |
|---|---|---|
| `src/core/edit.ts` (+ test) | A | Export `introduced(before, after)`; `tryEdit` uses it |
| `src/node/edit-file.ts` (+ test) | A | `saveFile`, `versionOf` |
| `src/node/projects.ts` (+ test) | A | `readRoutine` adds `version` and `roles` |
| `src/node/api.ts` (+ test) | A | `PUT …/routines/:file`, `POST …/routines`; PUT in the JSON gate and `readBody` |
| `src/api-types.ts` | A | `RoutineDetail.version`, `.roles`; `SaveRoutine`, `Conflict` |
| `src/canvas.tsx`, `src/nodes.tsx`, `src/index.css` | B | Viewport kept; `changed` marks |
| `src/shell/Shell.tsx` | B, C, D | Key by structure; snapshot and revert; editor wiring; live-run line |
| `src/shell/changes.ts` (+ test, new) | C | `changes(before, after)` |
| `src/shell/PromptBar.tsx` | C | "Changed: …" and Revert |
| `src/shell/client.ts` | A (client half), D | `api.save`, `api.create` |
| `src/shell/editor.ts` (new), `src/shell/inspect.ts` (+ test), `src/shell/Inspector.tsx`, `src/shell/Toolbar.tsx`, `src/shell/Sidebar.tsx`, `src/shell/shell.css` | D | Editable fields, Delete, Undo, New routine |
| `src/shell/blocks.ts` (+ test, new), `src/shell/Inspector.tsx` | E | Templates and structure buttons |
| `README.md`, `CONTEXT.md` | D | "The app" section: editing. The `Edit` entry already names the canvas, so no change |

No new dependencies. No ADR: it follows ADR 0002's boundary and phase 7's approved base-hash note.

**Order:**
- A and B run in parallel (no shared files), each in a worktree.
- C next, then the cold-user test, then D. C and D are each a Sonnet task of about 150–300 lines, with tests and screenshots.
- E waits for the test (open question 1).

**Acceptance (no model spend beyond one Sonnet prompt, ≤ $0.50):**
1. In `/tmp/gw-notes`, the prompt bar makes a routine. Its blocks are marked, and Revert restores the file byte for byte.
2. In the inspector, change the step's instructions, budget and the loop's max rounds. `gw validate` exits 0, and the viewport didn't move.
3. Set max rounds to 0: the field shows the error, and the file is unchanged.
4. Delete the gate, then press ⌘Z: the gate is back.
5. With the inspector open, run `gw set` from a terminal, then edit in the app: the conflict message shows, and the terminal's change survives.
6. Start a run, then edit: the live-run line shows, and the run's `routine.json` is unchanged.

## 5. Open questions for Archie

1. **A cold-user test after Task C gates D and E. Who runs it, and with whom?**
   - Recommend: **yes, gate them on the test.** You pick one non-technical person; the test is the §4 task and pass mark.
   - If you'd rather not wait, build D straight after C (it is cheap and free to use), and keep only E gated.
2. **Undo depth.**
   - Recommend: **one level** (the council's call): Revert for the last prompt-bar change, ⌘Z for the last inspector change, both through the base hash.
   - The alternative is a stack per Design view: same code shape, more state to clear.
   - Durable history waits for git, or for Phase 5's lineage.
3. **Does the app ever save a routine with errors?**
   - Recommend: **no.** The field shows the error and the file is untouched. `--force` stays CLI-only.
   - The exception is undo, which may restore an error the edit had fixed.
4. **Read-only while the prompt bar works?**
   - Recommend: **yes.** The server refuses PUTs during that project's prompt.
   - The prompt bar is single-shot and capped at about a minute, so the wait is short. The inspector says why it's read-only.
5. **Wire contract for the future daemon.**
   - Recommend: **`{ base, routine }` in the JSON body** (one style with the rest of `api-types.ts`), not `If-Match`/`ETag` headers.
   - No API version field until a second implementation exists. The chairman wanted one now; one implementation makes it YAGNI.

## 6. Council verdict

Five advisors (Contrarian, First Principles, Expansionist, Outsider, Executor) answered independently, on Sonnet. Five anonymous peer reviews followed, then a chairman. The draft they judged was broader than this one: an undo stack, a raw JSON fallback, condition forms, structure buttons in v1, and a `.ts` copy. This proposal already takes in the verdict.

**Verdict: keep the spine, cut the editor in half, and fix the prompt bar first.**
- **Agreed:**
  - server-confirmed saves;
  - a base hash with 409 and no auto-rebase;
  - client-side `apply`/`tryEdit`, with the server deciding;
  - the prompt bar as the main route for a non-technical person. Its gaps (no diff, no undo, the wait, the jumping canvas) are trust problems, and fixing them comes before any new editing surface;
  - the raw JSON fallback, the structure palette and the `.ts` copy are over-built for the audience.
- **The wire:** the reviewers sided with whole-routine PUT over PATCH, because undo, move and batch need whole-routine writes anyway.
- **Blind spots the reviews caught, all now in §3:**
  - undo that skipped the hash;
  - a raw-bytes hash that would 409 on a reformat;
  - a "read-only while the prompt bar works" guard enforced only in the client;
  - PUT missing from the localhost and JSON-only gate;
  - autosave of half-typed text;
  - jargon in labels and conflict messages;
  - the silent fork from a `.ts` copy.
- **The first thing to do:** build the prompt-bar snapshot, its diff and Revert, then put one cold user in front of it before any more editor code.
- **One unsolved point:** trust ultimately comes from seeing a routine behave, through a dry run or a preview, not only from editing it. That is out of scope here, and noted for the Runs work.

**Where I differ from the chairman:**
- **No API schema version field yet** (YAGNI with one implementation).
- **D is gated more softly.** It may proceed straight after C (open question 1), because free tweaks are worth having whatever the test shows.

**Strongest dissent (First Principles, with the Contrarian):** whole-routine PUT puts the edit engine in the browser and settles on a coarse blob contract before any cloud use proves it. A semantic `PATCH { base, edits }` would be the safer long-term wire, carrying intent for lineage and conflicts at the level of one edit. The answer:
- the server re-validates everything, so nothing client-side is trusted;
- lineage comes from `changes(before, after)`;
- a PATCH route can be added beside PUT later, without breaking it, if a daemon needs op-level merging.
