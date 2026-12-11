# Insert where you point, and Preflight

Archie chose Blocks option **B** and Top bar option **C** on 2026-12-11. This file is the spec for both.

**Changed after review (Archie, 2026-12-11):** the Blocks palette and drag-and-drop are removed; the `+` points and `/` are the only way to add a block. Edges carry branch-case names only, not data references. Where this file says otherwise, this paragraph wins.

**Who builds it (Archie):** `pi` workers on `openrouter/~anthropic/claude-sonnet-latest` at **medium** effort, for building and verifying (rounds 1-7 on 2026-12-11 ran on Claude Sonnet on the Mac; the loop moved to the VPS at task 7). All work happens in the worktree `~/dev/worktrees/graph-wizard-prototype/insert-preflight`, branch `feat/insert-and-preflight`.

**References.** PNG exports of the boards are in `design/exports/`; read them with the read tool. The source is `design/design.pen` in the main checkout (pages `Blocks exploration` and `Top bar exploration`; read-only). Where a PNG and this text differ, **this text wins**: the PNGs use sample data and Inter / Roboto Mono. The app uses `var(--sans)` and `var(--mono)`.

| Board | File |
| --- | --- |
| B1 resting | `design/exports/b1-resting.png` |
| B2 point at a connection | `design/exports/b2-point-at-a-connection.png` |
| B3 menu opening | `design/exports/b3-opening.png` |
| B4 choose | `design/exports/b4-choose.png` |
| B5 placed | `design/exports/b5-placed.png` |
| C1 resting | `design/exports/c1-resting.png` |
| C2 review | `design/exports/c2-review.png` |
| C3 change a step | `design/exports/c3-change-a-step.png` |
| C4 running | `design/exports/c4-running.png` |

No new dependencies. No change to `src/core/model.ts`, `src/core/run.ts`, `src/api-types.ts` or any server route. `src/core/edit.ts` already does every insert.

## Decisions made while writing (default, review)

1. **Inside a loop** (blocks side by side) a `+` sits on every connector between neighbours, one in the frame's left padding before the first block, and one on the connector to the exit node. Same rule everywhere (see "Insert points"), so there is no special case.
2. **The Blocks palette and drag-and-drop stay** (Archie, 2026-12-11). The `+` points and `/` are a second way to add a block, beside the palette. Where the B board shows no palette, the palette stays as it is today.
3. **The app still switches to the run view** when a run starts, as today. C4's step segments go into the existing run bar. Merging design and run into one screen is not part of this work.
4. **The Preflight sheet has Harness and Model rows** that the board lacks. Without them the app would lose the run-level default harness and model.
5. **Model and Reasoning are native selects**, not the board's segmented controls: `pi` lists hundreds of models and up to seven reasoning levels.
6. **Preflight in the run view ("Run again") is read-only per step.** "Open in Design" is where steps are edited.
7. **Preflight replaces the old "Start / Cancel" confirm step.** The sheet is the confirmation.

---

## B. Insert where you point

### Screens and states

| State | What shows |
| --- | --- |
| Resting (B1) | The Blocks palette as today. One `+` below the last top-level block, joined to it by a 1px `--line-2` line 13px long. |
| Pointing (B2) | The `+` for the pointed connector fades in, filled accent. The edge into the target block turns `--accent`. |
| Menu open (B3, B4) | The `+` stays filled. Menu beside it. |
| Placed (B5) | New block in place, selected (existing `[data-selected]` outline), inspector open, toast at the bottom of the canvas. |
| Empty routine | Trigger card, and the end `+` below it. |
| Not editable (`.ts` routine) | No `+`, no `/`, no toast. |
| Prompt bar running, or a save in flight | `+` hidden, `/` ignored, open menu closes. |
| Run view and `?demo` | No `+` at all. |
| Load error or shape errors | Existing note replaces the canvas; unchanged. |

### The `+` button

- 20×20 circle on screen at any zoom (counter-scale by `1/zoom`). Hit area 40×40.
- At rest: background `--s2`, border 1px `--line-3`, icon 12px plus `--t2`.
- Hover, focus-visible or menu open: background and border `--accent`, icon `#1b1c1e` (as `.btn.accent`).
- Focus ring: `2px solid var(--t1)`, offset 2px.
- Mid-flow `+` buttons are `opacity: 0` until their hit area is hovered or they have focus. They stay in the tab order. The end `+` is always visible.
- `aria-label`: `Add a block before <title>`, `Add a block after <title>`, or `Add a block to <title>` (empty list).

### Insert points (pure function, `src/insert.ts`)

For every list of blocks (`routine.blocks`, loop body, map body, each parallel branch, each branch case, `else`):

| Slot | `Place` passed to `editor.addBlock` | Position |
| --- | --- | --- |
| Before block `b` | `{ before: b.id }` | On `b`'s incoming side, half a layer gap out: 24px above it (flow down) or 36px left of it (flow right; 10px if `b` is first in its frame), centred on the other axis. |
| After the last block `z` of a loop, map or parallel branch | `{ after: z.id }` | 24px below or 36px right of `z`. |
| After the last block `z` of a branch case or `else` | `{ after: z.id }` | 12px past `z`. The following block's "before" slot then moves to 14px out, so the two circles do not overlap. |
| After the last top-level block `z` | `{ after: z.id }` | 24px below the lowest top-level node, centred on `z`. This is the always-visible end `+`. |
| Empty top level | `{}` | 24px below the trigger. |
| Empty branch case (the model allows it) | `{ in: branch.id, case: key }` | No canvas `+`. The case chip on the branch card gets a 14px `+` after it, `aria-label` `Add a block to case <key>`. |

Nothing goes before the trigger. Adding a new parallel branch or a new case is not offered (it is not offered today).
Flow direction per container is `edgeAxis` in `src/layout.ts`. An edge label (`output`, `briefPath`) may sit under a visible `+`; that is accepted.

Draw the buttons in `<ViewportPortal>` from `@xyflow/react`, using each node's absolute position and measured size, so they pan and zoom with the graph. Do not use custom edges: a slot before a frame's first block has no edge.

### The menu (`src/InsertMenu.tsx`)

264px wide, padding 6, rows 2px apart, radius 12, background `--s1`, border 1px `--line-2`, shadow `0 14px 34px rgb(0 0 0 / 0.45)`. Opens to the lower right of the `+`; flips left or up to stay inside the visible canvas, including when the 340px inspector covers its right edge. It does not scale with zoom.

- **Search field:** 32px high, radius 8, background `--s0`, border `--line-2` (`--accent` once there is a query), 13px search icon `--t3`. Placeholder `Add a block`.
- **Rows:** 34px, padding 0 10, gap 10, radius 8; icon 15px, name 13px `--t1` in a 76px column, description 12px `--t3`. Highlighted row `--s3`.

| Name | Description | Icon colour |
| --- | --- | --- |
| `Agent` | `AI does a task` | `--accent` |
| `Command` | `Run a shell script` | `--ok` |
| `Person` | `Ask a human` | `--wait` |
| `Checkpoint` | `Approve or verify` | `--claim` |
| `Loop` | `Repeat until done` | `--accent` |
| `Branch` | `Route by outcome` | `--wait` |
| `Parallel` | `Run side by side` | `--t2` |

The list is `PALETTE_ITEMS` from `src/shell/blocks.ts`. The icons are the SVGs in `src/shell/Palette.tsx`; export them from there and share them, do not copy them.

- **Filter:** case-insensitive substring of name or description. No match: one 12px `--t3` row `No block matches “<query>”`.
- **Error:** if the edit is refused, the menu stays open and shows `editor.error` under the list, 12px `--bad`, wrapping, `role="alert"`.
- **Adding:** while the save runs, rows are disabled (opacity 0.45).

### Interactions

| Input | Result |
| --- | --- |
| Click `+` | Menu opens there; search is focused; first row highlighted. |
| `/` (no ⌘, Ctrl or Alt; focus not in input, textarea, select or contenteditable) | Menu opens at: end of the selected loop or map body; else after the selected block; else the end `+`. `preventDefault`. No animation. |
| `↑` `↓` | Move the highlight, wrapping. |
| `Enter` | Add the highlighted block. |
| Typing | Filters; highlight returns to the first match. |
| `Escape` | Close, focus returns to the `+`. `stopPropagation`, so the inspector does not also close. |
| `Tab`, click outside, pan or zoom | Close. |
| Hover a row | Highlights it. |
| `⌘Z` / `Ctrl+Z` | Existing undo; unchanged. |

After a successful add: close the menu, `onSelect(newId)` (as today), show the toast.

### Toast

Bottom centre of the canvas area, 19px above the prompt bar. Background `--s3`, border 1px `--line-3`, radius 10, padding 10 14, gap 16, 13px. Text `<Name> added` (for example `Agent added`) and a button `Undo` (`--accent`, weight 500) that calls `editor.undo()` and closes it. Leaves after 6s; the timer pauses on hover or focus. One at a time. Hidden once `editor.canUndo` is false. `role="status"`.

### Transitions (use `var(--ease)`)

| What | Motion |
| --- | --- |
| `+` appears | opacity 0→1, scale 0.9→1, 125ms. Edge colour 125ms. |
| Menu opens by pointer | opacity 0→1, scale 0.96→1 from the corner at the `+`, 160ms. |
| Menu opens by `/` | none. |
| Menu closes | opacity →0, 120ms. |
| New block | existing 240ms node fade and 320ms layout glide. |
| Toast | in: opacity and 8px rise, 160ms; out: opacity 120ms. |

`prefers-reduced-motion`: opacity only.

### Code changes for B

| File | Change |
| --- | --- |
| `src/insert.ts` (new) | `insertPoints(routine, graph, rects)` → `{ id, place, x, y, label }[]`, pure. `rects` = absolute position and size per node id. |
| `src/InsertMenu.tsx` (new) | Menu, search, keyboard. |
| `src/canvas.tsx` | Keep `dragging` and `onDropBlock`; add `onInsert?: (kind, place) => Promise<string \| undefined>`. Render insert points and menu; mark edges whose target is the hovered slot with class `hot`; keep `onDragOver`, `onDrop` and `DRAG_MIME`. |
| `src/nodes.tsx` | Keep the drag-and-drop code as it is. Add the empty-case `+`. |
| `src/shell/Shell.tsx` | Keep `<Palette>` and `dragging`. Keep `pickAt` (it now serves `/`) and `dropBlock` (the `+` menu and `/` call it too). Pass `onInsert` only when `editor.editable && !running && !editor.saving`. Render the toast. |
| `src/shell/Palette.tsx` | Keep; export the block icons for the menu. |
| `src/index.css` | Add insert, menu, toast styles and `.react-flow__edge.hot .react-flow__edge-path { stroke: var(--accent) }`. |
| `src/shell/shell.css` | No palette changes. |

---

## C. Preflight

### Design bar (C1)

`[routine name] [validity dot]  ……  [Undo]  [▷ Start run]`

52px, padding 0 12, gap 10, background `--s1`, bottom border `--line`.

- Name: 14px, weight 600, `--t1`. The `Routines /` prefix goes.
- Valid: 8×8 square, radius 2, `--ok`, `title` and `aria-label` `Valid routine`.
- Warnings or errors: the existing text instead of the dot: `1 warning`, `2 errors`, `Could not load`.
- `Undo`: unchanged, only when available.
- `Start run`: `.btn.accent`, 30px, 13px play icon, weight 600. While open: 1px `--t1` border. Disabled when the routine has not loaded or has errors; `title` `Fix the errors before starting` when it has errors.
- Removed from the bar: the ceiling text and the four pickers.

### The sheet (C2, C3)

Anchored under the button: top at the bar's bottom edge minus 2px, right 12px. Width `min(448px, 100vw - 272px)`, max height `calc(100vh - 72px)`, only the step list scrolls. Radius 12, background `--s1`, border 1px `--line-2`, shadow `0 14px 34px rgb(0 0 0 / 0.45)`. `role="dialog"`, `aria-label="Review run"`. It overlays; it never resizes the canvas.

**Header block:** padding 14, rows 10px apart, bottom border `--line`. Row label 12px `--t3`, 72px wide, gap 12.

| Row | Control | Values |
| --- | --- | --- |
| `Run on` | segmented | Environment names. Row only when more than one environment exists. Offline: disabled with suffix ` (offline)`; no matching project: ` (project not here)`. |
| `Harness` | segmented | `Claude`, `agy`, `pi`. Unavailable: disabled, `title` `<name> (not on <environment>)`. |
| `Model` | select | `Harness default`, then the harness's models (grouped by provider when `pi` gives one). |
| `Reasoning` | select | `Harness default`, then the harness's `efforts` with `EFFORT_LABELS`. |

Below them, 11px `--t3`: `Applies to steps that don't set their own.`

Segmented: container padding 2, gap 2, radius 7, background `--s0`, border `--line-2`; item 24px, radius 5, 12px; selected `--s3` and `--t1`, others `--t3`. It is a `radiogroup`; `←` `→` change the choice.

Options come from `GET /api/harnesses` of the chosen environment, through the existing `reconcileStart` and `reconcileTarget`. Defaults as today: harness `claude`, no model, no effort. The choice lasts while the bar stays mounted.

**Step list:** padding 4 14. One row per entry in walk order, 44px, gap 10, 1px `--line` between rows. Icon 14px, title 12.5px (ellipsis), sub-line 11px `--t3`, control or note on the right.

| Block | Icon | Sub-line | Right side |
| --- | --- | --- | --- |
| Agent step | agent, `--accent` | `<role>`, then ` · <Effort>` if the step sets one, ` · on <harness>` if the step sets one | model select |
| Command step | command, `--ok` | `shell` | `no model` (mono 11px `--t3`) |
| Person step | person, `--wait` | `<who>` | `waits for you` |
| Gate or loop exit with a judge | checkpoint, `--claim` | `judge` | judge model, read-only mono |
| Call | `--t2` | `calls another routine` | the routine path |

Gates, loops, branches and parallels without a judge have no row of their own; their steps do.

**Model select** (26px, padding 0 8, radius 6, `--s2`, border `--line-2`, mono 11.5px). It must show what the runner will really use (`src/node/executor.ts`: `a.model ?? run model`, harness `a.harness ?? run harness`):

- Step has no model, no run model: `Default · <Harness> default`.
- Step has no model, run model set: `Default · <model label>`. If the step's harness is `pi` or `agy` and the run model is `haiku`, `sonnet` or `opus`, those hosts drop it: show `Default · <Harness> default`.
- Step has no model, run model not in the step harness's list (and not dropped): show it, plus the warning `<title> would get <model>, which <Harness> does not list.`
- Step has its own model: that model. One the list lacks is added as an option.

Judge model: its own; else the run model when the run harness is `pi` or `agy`; else `Haiku`.

**Changing a step's model** calls `editor.setField(id, 'run.model', value || undefined)`. It saves to the routine file, is undone by `⌘Z`, and refreshes the ceiling. The control gets an `--accent` border for the rest of the sheet's life. A refused save shows `editor.error` in the footer. For a `.ts` routine, a remote environment or "Run again", the value is read-only mono text.

**Footer:** padding 10 14, gap 10, background `--s2`.

- Line 1, mono 13px `--t1`: `At most $5.00`, from `RoutineDetail.ceiling.usd` with `money()`. `null`: `No spending ceiling` in `--bad`, and line 2 `No cap on: <step ids>`.
- Line 2, 11px `--t3`: `<n> rounds`, the loops' `limits.iterations`, joined by commas for several loops (`5, 3 rounds`). No loops: omit.
- Ceiling above $5: add `Above $5.00. Check before starting.` in `--accent`.
- `Cancel` (no fill, no border) and `Start  ⌘↩` (`.btn.accent`, 30px).

**A remote environment runs its own copy of the routine.** When `Run on` is not the environment on screen, take the step list and ceiling from `forEnv(target).routine(targetProject, file)`, not from the local detail.

### Sheet states

| State | Shows | Start |
| --- | --- | --- |
| Harness list not answered | selects hold `Harness default` only | enabled |
| Checking the target | `Checking <env> for this routine…` | disabled |
| Routine missing there | `Routine not on <env> yet` (`--bad`) | disabled |
| Target offline or project not there | disabled segment | disabled |
| Name-only project match | `Matched by name only: check the folder on <env>.` | enabled |
| Checkouts differ | the string from `gitMismatchWarning`, unchanged | enabled |
| Save in flight | — | disabled |
| Starting | button reads `Starting…`, all controls disabled | disabled |
| Start failed | the error (`--bad`, `role="alert"`, wraps) with `Copy`, which reads `Copied` for 1.5s | enabled |
| No ceiling | as above | enabled |

Warnings sit in the footer above the buttons, 11.5px `--t2`, full width.

### Keyboard, focus, motion

- `⌘↩` / `Ctrl+↩`: sheet closed → open it; open → start, if enabled. Ignored when focus is in an input or textarea. No animation when opened this way.
- Opening by pointer or keyboard focuses the sheet itself (`tabIndex={-1}`), not Start, so a plain `Enter` cannot spend money.
- Tab order: Run on, Harness, Model, Reasoning, step selects, Cancel, Start.
- `Escape`, `Cancel`, click outside, or the button again: close and focus `Start run`. `stopPropagation` on Escape.
- Open: opacity 0→1 and scale 0.96→1 from the top right, 200ms `var(--ease)`. Close: opacity, 140ms. Reduced motion: opacity only.

### Run again (run view)

The existing `Run again ▾` button opens the same sheet (per-step read-only), titled by the same `aria-label`. Its button label stays `Run again`; the footer button reads `Start  ⌘↩`. The routine is the file as it is now, as today. The `<details class="run-opts">` popover and its CSS go.

### Running (C4, run view bar)

While `live` is true, add after the status:

- **Segments:** one 20×6 bar, radius 2, gap 4, per `step` block in walk order. `done` and `verified` `--ok`; `claimed` `--claim`; `running` `--accent`; `waiting` and `paused` `--wait`; `failed` and `limit` `--bad`; otherwise `--s3`. Container `aria-label` `<k> of <n> steps finished`. More than 24 steps, or a bar narrower than 900px: hide the segments.
- **Where it is:** 12px `--t2`, `<running step title> · round <i> of <max>` (drop the round outside a loop; drop the whole text when nothing is running).
- **Spend:** mono 12px, `$0.04 of $5.00` when the ceiling is known, else the existing `Spent $0.04`.
- Canvas/Logs tabs, `Stop` and its confirm, and the finished-run bar are unchanged.

### Code changes for C

| File | Change |
| --- | --- |
| `src/shell/preflight.ts` (new) | Pure: `preflightRows(routine, start, harnesses)`, `roundsLine(routine)`, `progress(routine, live)`. |
| `src/shell/Preflight.tsx` (new) | The sheet. |
| `src/shell/Toolbar.tsx` | `Start` keeps its state, target and error logic and renders the button plus `<Preflight>`; the inline pickers, `confirming` flow and `inPopover` go. New `DesignBar` layout. `RunBar` gains segments. |
| `src/shell/Shell.tsx` | Pass `editor` to `DesignBar`; give `Start` a way to read the target's routine detail; pass `live`, routine and ceiling to `RunBar`. |
| `src/shell/client.ts` | `startRules` returns only `canStart`; update `client.test.ts`. |
| `src/shell/shell.css` | Add sheet, segmented and progress styles; delete `.run-opts*`, `.model-pick`, `.env-pick`. |

---

## Tasks

Take them in order. Each ends with `npm test`, `npx tsc -b` and `npm run lint` passing and one commit. Run `npm ci` first if `node_modules` is missing.

1. **Insert points.** `src/insert.ts`, `src/insert.test.ts`. Proof: tests give the exact `place` list for a flat list, a loop, a parallel, a branch with an empty case and an empty routine, and each `place` applied with `tryEdit` introduces no error and lands in the expected list and index.
2. **Insert menu and `+` on the canvas.** `src/InsertMenu.tsx`, `src/canvas.tsx`, `src/index.css`, `src/shell/Shell.tsx`. Proof: acceptance B1–B5.
3. **`/`, toast and empty-case `+`.** `src/shell/Shell.tsx`, `src/nodes.tsx`, `src/index.css`. Proof: B6–B8.
4. **Palette and `+` together.** `src/shell/Palette.tsx` (export icons only), `src/shell/Shell.tsx`. Proof: dragging a block from the palette between two blocks and into a loop still works exactly as before (existing tests pass, and the verifier drags one in the browser); the menu shows the same icons as the palette.
5. **Preflight rules.** `src/shell/preflight.ts`, `src/shell/preflight.test.ts`. Proof: tests cover every model-label rule above, judge model, rounds with 0, 1 and 2 loops, and progress counts.
6. **The sheet and new design bar.** `src/shell/Preflight.tsx`, `src/shell/Toolbar.tsx`, `src/shell/Shell.tsx`, `src/shell/client.ts`, `src/shell/client.test.ts`, `src/shell/shell.css`. Proof: C1–C4, C8.
7. **Per-step model edit and remote target.** Same files. Proof: C5, C6.
8. **Run bar progress.** `src/shell/Toolbar.tsx`, `src/shell/Shell.tsx`, `src/shell/shell.css`. Proof: C7.
9. **Words.** `CONTEXT.md` gains **Preflight** (the review shown before a run starts: where it runs, what each step runs on, and the cost ceiling); `README.md` and `skills/lattice/` describe the `+` points and `/` beside the palette. Proof: `grep -n "Blocks palette" README.md` still matches, and README names the `+` and `/`.

## Acceptance checks

**Server.** `http://localhost:5173` normally serves the **main checkout**, which does not have this work. Start the worktree's own server (`npx vite --port 5174 --strictPort`), use `APP=http://localhost:5174`, and stop it afterwards (default, review). After merge the same checks run against `http://localhost:5173`. Use Cua Driver's isolated browser only.

**Money.** Pressing Start runs real agents. On `eval-loop`, open the sheet and **Cancel**. Start only the command-only scratch routine below.

```sh
d=$(mktemp -d)/pf-accept; mkdir -p "$d"
node src/node/cli.ts project add "$d"
r="$d/.lattice/routines/flow.json"; node src/node/cli.ts new "$r"
node src/node/cli.ts add "$r" '{"kind":"step","id":"first","title":"First","run":{"kind":"command","command":"sleep 5"}}'
node src/node/cli.ts add "$r" '{"kind":"loop","id":"again","title":"Try again","until":{"kind":"tests","command":"true","label":"tests pass"},"limits":{"iterations":2},"body":[{"kind":"step","id":"second","title":"Second","run":{"kind":"command","command":"sleep 5"}}]}'
node src/node/cli.ts add "$r" '{"kind":"branch","id":"route","title":"Route","on":{"kind":"tests","command":"true","label":"check"},"cases":{"pass":[{"kind":"step","id":"yes","title":"Yes","run":{"kind":"command","command":"true"}}],"fail":[]}}'
r2="$d/.lattice/routines/agent.json"; node src/node/cli.ts new "$r2"
node src/node/cli.ts add "$r2" '{"kind":"step","id":"think","title":"Think","run":{"kind":"agent","role":"builder","budget":{"usd":0.1},"prompt":"say done"},"out":["done"]}'
# open $APP/?project=pf-accept&routine=flow.json ; afterwards: node src/node/cli.ts project rm pf-accept
```

A `pin-tests` warning on `flow.json` is expected, so its bar shows `1 warning` where the dot would be.

| # | Do | Expect |
| --- | --- | --- |
| B1 | Open `flow.json` | Palette as today; one visible `+` under the last block. |
| B2 | Hover between `First` and the loop | An accent `+` appears and that edge turns accent. |
| B3 | Click it | Menu with `Add a block` and seven rows in the table's order. |
| B4 | Type `loo` | Only `Loop`. `Escape` closes it; focus is on the `+`. |
| B5 | Add `Command` there | New block between the two, selected, inspector open, toast `Command added`. `Undo` removes it. |
| B6 | Select the loop, press `/`, `Enter` | A block is added at the end of the loop body. `/` typed in the prompt bar types a slash. |
| B7 | Inside the loop, use the `+` before `Second` | New block lands before `Second` inside the loop. |
| B8 | Click the `+` beside the `fail` case chip, add `Command` | It appears in the `fail` case. |
| B9 | Open any run, then `?demo` | No `+` anywhere; `/` does nothing. |
| C1 | `?project=eval-loop&routine=eval-loop.json` | Bar shows `eval-loop`, a green square and `Start run`; no pickers, no ceiling. |
| C2 | Click `Start run` | Sheet with `At most $5.00`, `5 rounds`, rows for the 5 steps; command rows say `no model`; agent sub-lines `orchestrator · High`, `worker · Medium`, `orchestrator · High`. `Cancel`; no new run appears in the sidebar. |
| C3 | Open again; set Harness `pi`, then `Claude` and Model `Sonnet` | With `pi` the model list changes; with `Sonnet` each agent row reads `Default · Sonnet`. |
| C4 | `⌘↩` from the canvas, then `Escape` | Sheet opens without animation, then closes; focus on `Start run`; no run started. |
| C5 | `agent.json`: open the sheet, set `Think` to `Opus`; close; `⌘Z` | `node src/node/cli.ts show "$r2" --json` has `run.model: "opus"`, then does not. **Do not start.** |
| C6 | `Run on` = `VPS (lon1)` for `flow.json` | `Routine not on VPS (lon1) yet` or `(project not here)`; Start disabled. |
| C7 | `flow.json`: `Start run`, then `Start` | Run view opens; segments, `First · …`, spend and `Stop` show; segments turn green. Costs $0. |
| C8 | `Run again` on that run | The same sheet, read-only rows, no `run-opts` popover. `Cancel`. |

For every B and C check, screenshot and compare with the board PNG named above: sizes, spacing, colours and copy.
