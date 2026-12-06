# App Shell MVP, Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking. In this repo the Lead dispatches each task to an agent in Herdr. Agents never commit: the Lead reviews each task and commits it.

**Status: Approved by Archie 2026-12-06, except decision 5's mechanism (stepping into a live run), which waits on his pick; see Decisions.** It builds alongside phase 7 (CLI editing), as item 2 of CLAUDE.md's build order. Tasks D to F use phase 7's commands (see **Depends on**).

**Goal:** one local app where a person can:
- pick a **project** (any folder, git optional);
- see its **routines** on the canvas (**Design**), and its **runs**, past and live (**Runs**);
- **start** and **stop** a run, and **approve** or answer an **escalation** without a terminal;
- drill into any node through a **Node Inspector** that discloses detail in three levels;
- describe a change in plain words in a **prompt bar**, which an agent carries out with `gw`.

Everything goes through a thin local HTTP JSON API (ADR 0002), so a cloud daemon can serve the same UI later.

**Architecture:**
- **The contract.** A types-only module, `src/api-types.ts`, is the HTTP JSON contract that both sides import.
- **The server.** `src/node/api.ts` is one `node:http`-style handler over two node modules: `projects.ts` (the registry, plus listings read off disk) and `launch.ts` (spawning `gw run` and the prompt agent, and stopping runs). The handler is mounted twice: as Vite middleware in development (`vite.config.ts`), and by a new `gw ui` command that also serves the built app. There is no daemon: a run is still one `gw run` process, started detached so it outlives the server.
- **Human answers.** A run started from the app asks its questions (approvals and escalations) through two files in its run folder, `questions.jsonl` and `answers.jsonl`, rather than stdin. An answer therefore survives a server restart, and a future daemon reads the same files.
- **The UI.** A shell (sidebar, toolbar, inspector, prompt bar) wraps the existing canvas, which is lifted out of `App.tsx` unchanged in look.

**Tech Stack:** as in phases 1 and 2, with no new dependencies. Server side: `node:http`, `node:fs`, `node:child_process`, `node:os` and `node:path`. Client side: React 19, `@xyflow/react` 13 and `fetch`. Routing is the URL's search params, with no router library.

**Spec and sources:**
- `CLAUDE.md` (build order item 2), `docs/adr/0002`, and `CONTEXT.md` (Project, Run, Run log, Escalation, Verdict, Manifest, Attempt).
- The vault note `research/synthesis/Pillar 1 — Interface.md`, read from `~/brain/Projects/graph-wizard/`: its Summary, Component catalogue and Implications. The CLI answered "Vault not found" on 2026-12-06, so read the file directly, read-only.
- The vault note `Architecture — trial run.md`, Interfaces.
- `docs/plans/phase-7-cli-editing.md` (the `gw` editing commands the prompt bar drives).

## Depends on

| # | Interface | Where | Used by | Status |
|---|---|---|---|---|
| D1 | `Canvas({ routine, source })`, `Source = { live, runId?, paused?, waitingOn?, togglePause?, approve?, restart? }`, `useDemoRun`, `RunLoader`, `fetchRoutine`, `useRunLog(runId)`, and `follow(runId, onAction)` polling `/.gw/runs/<id>/log.jsonl` every 500 ms | `src/App.tsx`, `src/live.ts`, `src/demo.ts` at `43d1924` | D | **Landed** |
| D2 | `RunEvent` including `escalation`, `answer`, `pinned`, `pin-changed`, `end`; `Live` with `finished`, `attempts`, `verdicts`, `pins`, `escalations` | `src/core/run.ts`, `src/demo.ts` at `43d1924` | B, D, F | **Landed** |
| D3 | `gw.ts`: `terminal()` giving `ask(question) → boolean` and `answer({ at, reason, to }) → Answer \| undefined`; `EXIT`; `--json` run output `{ id, dir, state, usd, harness, ceiling, paused? }`; `pickHost`; `roleIssues`; `load` reading `.json` and `.ts` | `src/node/gw.ts` at `43d1924` | C | **Landed** |
| D4 | `projectOf(file)`; `gw new`, `show --json`, `add`, `wrap`, `set`, `rm`; `editable(file)` | phase 7 Tasks C and D | A, C, F | **Not landed.** A and C use `projectOf` only through the project path they're given. F's prompt bar needs the commands: **F starts after phase 7 Task D is committed** |
| D5 | `validate`, `ceiling`, and phase 7 Task A's shape pass | `src/core` | A, E | `validate` and `ceiling` landed; shape lands with phase 7 Task A |

## Global Constraints

- Everything in the earlier phases' Global Constraints applies: no new dependencies, types that erase, a pure `src/core`, `log.jsonl` written only by the runner, `CONTEXT.md` terms, no test calling the real `claude`, and small Haiku experiments without sign-off.
- **`main` builds and passes after every task.** A task that changes an interface later tasks consume makes the minimal compatibility edits, and lists them in its **Files**.
- **The UI talks only to the HTTP contract** in `src/api-types.ts` (ADR 0002). No UI module imports `src/node/*` or reads `.gw/` by path. The one exception is the legacy `?run=` and demo routes, which keep working unchanged.
- **Never assume a project is `process.cwd()` or a git repo** (ADR 0002). Every server function takes the project's path.
- **The canvas is the primary live surface. Claimed and verified stay distinct, and every verdict shows what it inspected** (Pillar 1, Implications: "Graph is the primary live surface"; "Verified and claimed states are distinct").
- **Not chat-first** (Pillar 1, Non-goals). The prompt bar edits routines. It is not a conversation with a run.
- **Direction** (Archie, from memory and the `taste` pins): native macOS feel, simple yet informative, don't go crazy.
  - Fixed sidebar ~248 px, like the Claude desktop app's. The inspector overlays the canvas and doesn't push it. No visible drag grips.
  - One accent, plus the existing state hues used only as square dots. Hairline rules, monospace for ids, numbers and paths. Sentence case. No emoji, no gradients, no card stacks.
  - `transition` on named properties only, ≤ 200 ms, honouring `prefers-reduced-motion`.
  - This follows the Swiss technical-editorial pins: hairline-ruled tables, monospace data rows, a single spot colour.
- **Accessibility floor:** every control is a real `<button>`, `<input>` or `<a>`, has a visible focus ring, and is reachable by keyboard. The sidebar lists are `<nav>` with `aria-current`. Status is never shown by colour alone: a dot always has text beside it.

## Review Focus

1. **A project folder is moved or deleted after it was registered.** The sidebar shows it as missing with a "Remove" action, and nothing throws. Pinned in Task A: `a missing project folder lists as missing`. Pinned in Task B: `routes for a missing project return 404 with the path`.
2. **The server restarts while a run waits on a question.** The run keeps waiting, and an answer sent after the restart reaches it. Pinned in Task C: `an answer written after the asker starts is read`. Pinned in Task B: `answers append to the run's answers file`.
3. **Stop is pressed on a run whose `gw` process has already died** (a crash). Stop reports "not running", and the run lists as stopped. Pinned in Task C: `stop on a dead pid reports not running`. Pinned in Task A: `a run with no end and a dead pid lists as stopped`.
4. **A path with `..`, or an id that isn't one,** in a URL (`/api/projects/x/runs/../../etc`). The server answers 400 and never reads outside the project's `.gw/`. Pinned in Task B: `ids that are not safe folder names are rejected`.
5. **A routine file that isn't valid JSON, or fails the shape check.** The routine list shows it with its error, and the Design view shows the message instead of a blank canvas. Pinned in Task A: `a broken routine lists with its error`. Pinned in Task E: `a routine that does not load shows its error`.

## Domain model changes (proposed, for the Lead to apply with Task C)

```markdown
**Question**:
A decision a run is waiting on from a person: an approval, or an escalation's answer. It waits in the run's folder until it is answered, or until the run is stopped or paused.
_Avoid_: prompt (reserve for what an agent is told), notification
```

UI words (Design view, Runs view, Node Inspector, prompt bar) stay out of `CONTEXT.md`: they are interface, not domain.

## File structure

| File | Task | Responsibility |
|---|---|---|
| `src/api-types.ts` (create), `src/node/projects.ts` (+ test, create) | A | The HTTP contract types; the project registry; listing routines and runs off disk |
| `src/canvas.tsx` (create), `src/App.tsx`, `src/live.ts`, `src/live.test.ts` | D | Lift `Canvas` out of `App.tsx`, with selection and no header of its own; `follow` takes a base URL |
| `src/node/api.ts` (+ test, create), `vite.config.ts` | B | The HTTP handler and its routes, mounted in Vite |
| `src/node/gw.ts`, `src/node/gw.test.ts`, `src/node/launch.ts` (+ test, create) | C | `gw run --inbox`, the start line, the pid file, stopping on SIGTERM, `gw ui`; spawning and stopping runs; the prompt agent |
| `src/shell/Shell.tsx`, `Sidebar.tsx`, `Toolbar.tsx`, `client.ts`, `shell.css` (create), `src/App.tsx` (route), `src/main.tsx` (stylesheet), `vite.config.ts` (launcher) | E | The frame, the sidebar, the Design and Runs views, start and stop |
| `src/shell/Inspector.tsx`, `Questions.tsx`, `PromptBar.tsx` (create), `src/shell/Shell.tsx` (mount them) | F | The Node Inspector, answering questions, the prompt bar |

**Order:**
- Wave 1: A and D in parallel, each in its own worktree at `~/dev/worktrees/graph-wizard-prototype/<task>`.
- Wave 2: B and C in parallel, also in worktrees. C's `gw ui` step uses B's `createApi`, so the Lead commits B before C's final step.
- Then E, then F.

No two parallel tasks share a file. `App.tsx` is touched by D, then by E, in sequence.

---

### Task A: The contract and the project registry (worktree)

**Skills:** mattpocock-skills:tdd, superpowers:using-git-worktrees, codebase-design, superpowers:verification-before-completion, ponytail

**Files:**
- Create: `src/api-types.ts`, `src/node/projects.ts`, `src/node/projects.test.ts`.
- Compatibility edits: none (new modules).

**Interfaces:**
- Consumes: `Routine`, `Issue` and `validate` (D5); `readLog` and `LogLine` (`run-folder.ts`); `RunEvent`.
- Produces:
  ```ts
  // src/api-types.ts: the HTTP JSON contract (types only). A future daemon implements exactly this.
  export type ProjectSummary = { id: string; name: string; path: string; missing: boolean; git: boolean }
  export type RoutineSummary = { file: string; name: string; editable: boolean; errors: number; warnings: number; loadError?: string }
  export type RoutineDetail = RoutineSummary & { routine?: Routine; issues: Issue[]; ceiling?: { usd: number | null; unbounded: string[] } }
  export type RunStatus = 'running' | 'waiting-on-you' | 'done' | 'limit' | 'failed' | 'waiting' | 'paused' | 'stopped'
  export type RunSummary = { id: string; routine: string; status: RunStatus; started: string; ended?: string; usd: number; questions: number }
  export type QuestionItem =
    | { id: string; kind: 'approve'; at: string; text: string }
    | { id: string; kind: 'escalation'; at: string; reason: string; to: Escalation['to'] }
  export type Reply =
    | { id: string; kind: 'approve'; approved: boolean }
    | { id: string; kind: 'escalation'; decision: 'continue' | 'stop' | 'later'; note?: string; by: string }   // 'later': no answer, so the run pauses
  export type AttemptDetail = { step: string; n: number; manifest?: unknown; result?: unknown; transcriptPath: string }
  export type ApiError = { error: string }
  /** What the server needs to start, stop and prompt. Server-side only; here so Tasks B and C share it without importing each other. */
  export type Launcher = {
    start(project: string, file: string, o: { harness: 'claude' | 'agy' }): Promise<{ run: string }>
    stop(project: string, run: string): { stopped: boolean; reason?: string }
    prompt(project: string, text: string, file?: string): Promise<{ ok: boolean; summary: string; file?: string; usd: number }>
  }

  // src/node/projects.ts
  export function configDir(): string                                        // $GW_CONFIG_DIR, else ~/.config/gw
  export function listProjects(dir?: string): ProjectSummary[]
  export function addProject(path: string, dir?: string): ProjectSummary    // creates <path>/.gw/{routines,roles,runs}; copies <dir>/roles/* in if present; refuses a missing folder
  export function removeProject(id: string, dir?: string): void
  export function projectPath(id: string, dir?: string): string | undefined
  export function listRoutines(project: string): RoutineSummary[]           // .gw/routines/*.json and *.ts; .ts are editable: false
  export function readRoutine(project: string, file: string): Promise<RoutineDetail>
  export function listRuns(project: string): RunSummary[]                   // newest first
  export function questions(project: string, run: string): QuestionItem[]   // in questions.jsonl, not in answers.jsonl
  export function attempt(project: string, run: string, step: string, n: number): AttemptDetail
  ```

**Behaviour:**
- **Registry.** `projects.json` is `{ "projects": [{ "id", "path", "name" }] }`. The `id` is the folder's basename, slugged (`[a-z0-9-]`), with `-2`, `-3` and so on added on a clash. `addProject` of a path that's already registered returns the existing entry.
- **`readRoutine`** loads the file the way `gw` does (`.json` through `JSON.parse`, `.ts` through `import()`). A `.ts` routine is read-only. Issues are `validate` plus phase 2's `roleIssues` (import it from `gw.ts`, which exports it). `ceiling` uses `JUDGE_USD` 0.25, as in `gw`.
- **Run status:**
  - from the log's last `end` (done, limit, failed, waiting, paused);
  - else `running` if `<run>/pid` names a live process (`process.kill(pid, 0)`), and `waiting-on-you` when that run has unanswered questions;
  - else `stopped`.

  `usd` is the sum of `attempt.usd` plus each verdict's judge spend, where the events carry it.

- [ ] **Step 1: Write the failing tests** (every test uses `GW_CONFIG_DIR` set to a temp dir, and temp project folders):
  ```ts
  test('adding a folder registers it and creates .gw')                 // listProjects → 1, id 'notes', git false; .gw/routines exists
  test('ids are unique and adding twice returns the same project')
  test('a missing project folder lists as missing')                    // rm the folder → missing true, no throw
  test('routines list json as editable and ts as read-only')
  test('a broken routine lists with its error')                        // routines/bad.json 'not json' → loadError /JSON/, errors 1
  test('runs report status from end, pid or neither')                  // end done → 'done'; no end + own pid → 'running'; no end + pid 999999 → 'stopped'
  test('a run with no end and a dead pid lists as stopped')
  test('questions are those not yet answered')                         // 2 questions, 1 answer → 1
  test('attempt reads manifest and result when present')
  ```
- [ ] **Step 2: Run `node --test src/node/projects.test.ts`.** Expected: it fails.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Verify.** `npm test`, `npm run lint` and `npm run build` exit 0.
- [ ] **Step 5: Report to the Lead.**

### Task D: Lift the canvas out of `App.tsx` (worktree)

**Skills:** codebase-design, superpowers:using-git-worktrees, superpowers:verification-before-completion, ponytail

**Files:**
- Create: `src/canvas.tsx`.
- Modify: `src/App.tsx`, `src/live.ts`, `src/live.test.ts`.
- **Compatibility edits:** `App.tsx` keeps the demo and `?run=` routes, rendering the same header bar it has today *around* the new `Canvas`, so the published Loop graph artifact and `?run=` don't change.

**Interfaces:**
- Consumes: D1 and D2.
- Produces:
  ```ts
  // src/canvas.tsx
  export type Source = { live: Live; runId?: string; paused?: boolean; waitingOn?: string | null; togglePause?: () => void; approve?: () => void; restart?: () => void }
  export function Canvas(p: { routine: Routine; source: Source; selected?: string; onSelect?: (id: string | null) => void }): JSX.Element
  /** The header's status words and state, so the app shell's toolbar shows the same thing the legacy header does. */
  export function runStatus(live: Live, source: Source, elapsedSeconds: number): { text: string; state: RunState }
  // src/live.ts
  export function follow(base: string, onAction: (a: Action) => void): () => void   // base: the run's URL prefix; polls `${base}log.jsonl`
  export function useRunLog(base: string): Live
  export function fetchRoutine(base: string): Promise<Routine>                       // `${base}routine.json`
  export const legacyBase = (runId: string) => `/.gw/runs/${encodeURIComponent(runId)}/`
  ```

**Behaviour:**
- Move `Canvas`, `describeBlock`, `summary` and the layout effect into `canvas.tsx` unchanged, except that the `<header className="bar">` moves out to `App.tsx`'s legacy wrapper.
- Clicking a step, gate or loop calls `onSelect(id)`, and clicking the background calls `onSelect(null)`. Keep `elementsSelectable={false}` and use React Flow's `onNodeClick` and `onPaneClick`. The selected node gets `data-selected`, styled as a 1 px accent outline in `index.css`.

- [ ] **Step 1: Update `src/live.test.ts`** so `follow` and `useRunLog` take a base. Add `test('follow polls the given base')`, where a stubbed `fetch` records the URL as `/api/projects/p/runs/r/log.jsonl`.
- [ ] **Step 2: Run `node --test src/live.test.ts`.** Expected: it fails.
- [ ] **Step 3: Implement the move.**
- [ ] **Step 4: Verify.** `npm test`, `npm run lint` and `npm run build` exit 0. Headless Chrome screenshots of `http://localhost:5173/` (the demo) and of `?run=<an accepted phase 1 run id>` are pixel-identical to screenshots taken before the change, allowing for the run clock.
- [ ] **Step 5: Report to the Lead** with the before and after screenshots.

### Task B: The HTTP API (worktree)

**Skills:** mattpocock-skills:tdd, superpowers:using-git-worktrees, codebase-design, superpowers:verification-before-completion, ponytail

**Files:**
- Create: `src/node/api.ts`, `src/node/api.test.ts`.
- Modify: `vite.config.ts`, adding a plugin whose `configureServer` mounts `createApi()` at `/api`, with no launcher yet.
- Compatibility edits: none. The legacy static `/.gw/runs/` paths keep being served by Vite.

**Interfaces:**
- Consumes: Task A's `projects.ts` and `api-types.ts`.
- Produces:
  ```ts
  export function createApi(o?: { launcher?: Launcher; configDir?: string }): (req: IncomingMessage, res: ServerResponse, next?: () => void) => void   // Launcher from api-types.ts
  ```
  With no launcher, the start, stop and prompt routes answer 501 `{ error: 'start, stop and prompt need a launcher' }`. `api.ts` never imports `launch.ts`. Task C passes the real launcher in `gw ui`, and Task E passes it in `vite.config.ts`.

**Routes.** Every body is JSON. Errors are `ApiError` with the status shown. `:p` is a project id, `:run` a run id, `:step` a step id and `:file` a routine file name, and each must match `^[A-Za-z0-9][\w.-]*$` without `..`, else 400.

| Method and path | Returns | Notes |
|---|---|---|
| `GET /api/projects` | `ProjectSummary[]` | |
| `POST /api/projects` `{ path }` | `ProjectSummary` | 400 if the folder doesn't exist |
| `DELETE /api/projects/:p` | `{}` | Unregisters only; deletes nothing on disk |
| `GET /api/projects/:p/routines` | `RoutineSummary[]` | 404 for an unknown or missing project, with its path |
| `GET /api/projects/:p/routines/:file` | `RoutineDetail` | |
| `GET /api/projects/:p/runs` | `RunSummary[]` | |
| `GET /api/projects/:p/runs/:run/routine.json` | the snapshot | Same bytes as the file |
| `GET /api/projects/:p/runs/:run/log.jsonl` | `text/plain` | Same bytes as the file, so `follow(base)` works unchanged |
| `GET /api/projects/:p/runs/:run/questions` | `QuestionItem[]` | |
| `POST /api/projects/:p/runs/:run/answers` `Reply` | `{}` | Appends one line to `answers.jsonl`; 409 if that question is already answered |
| `GET /api/projects/:p/runs/:run/attempts/:step/:n` | `AttemptDetail` | |
| `POST /api/projects/:p/runs` `{ file, harness? }` | `{ run }` | `launcher.start` |
| `POST /api/projects/:p/runs/:run/stop` | `{ stopped, reason? }` | `launcher.stop` |
| `POST /api/projects/:p/prompt` `{ text, file? }` | `{ ok, summary, file?, usd }` | `launcher.prompt`; one at a time per project, else 409 |

Anything else under `/api` is 404. Outside `/api`, the handler calls `next()`.

- [ ] **Step 1: Write the failing tests.** Start `http.createServer(createApi({ launcher: fake, configDir: tmp }))` on port 0, then use `fetch`:
  ```ts
  test('projects can be added, listed and removed')
  test('routes for a missing project return 404 with the path')
  test('ids that are not safe folder names are rejected')                // runs/..%2F..%2Fetc → 400; never reads outside
  test('the log route serves the file byte for byte')
  test('answers append to the run\'s answers file')                      // POST twice for the same id → 409 the second time
  test('start, stop and prompt go through the launcher')                 // fake records calls; stop returns {stopped:false, reason:'not running'}
  test('without a launcher, start, stop and prompt answer 501')
  test('a second prompt while one runs is refused')
  ```
- [ ] **Step 2: Run `node --test src/node/api.test.ts`.** Expected: it fails.
- [ ] **Step 3: Implement** with a small table of `[method, RegExp, handler]`, using no framework.
- [ ] **Step 4: Verify.** `npm test`, `npm run lint` and `npm run build` exit 0. With `npm run dev` running, `curl -s localhost:5173/api/projects` returns `[]` under a temp `GW_CONFIG_DIR`.
- [ ] **Step 5: Report to the Lead.**

### Task C: Runs started from the app: `--inbox`, stop, `gw ui`, and the launcher (worktree)

**Skills:** mattpocock-skills:tdd, superpowers:using-git-worktrees, codebase-design, superpowers:verification-before-completion, ponytail

**Files:**
- Modify: `src/node/gw.ts`, `src/node/gw.test.ts`.
- Create: `src/node/launch.ts`, `src/node/launch.test.ts`.
- **Compatibility edits:** `gw run` without `--inbox` behaves exactly as now, with the terminal prompts and the same output. The new flags are additive. `USAGE` gains them.

**Interfaces:**
- Consumes: D3; Task A's `QuestionItem`, `Reply`, `Launcher` and `projectPath`; Task B's `createApi` (for `gw ui`; C starts after B is committed if it reaches that step first, or the Lead lands B first).
- Produces:
  ```ts
  // gw.ts
  gw run <file> --inbox       // questions go to <run>/questions.jsonl; answers are read from <run>/answers.jsonl (polled every 500 ms)
                              // prints one line {"started":"<run id>","dir":"…"} as soon as the run folder exists; writes <run>/pid
                              // on SIGTERM: appends exit {at: routine name, state:'failed', reason:'stopped from the app'} and end failed, kills its session processes, exits 1
  gw ui [--port 4317]         // serves dist/ and /api (createApi) on 127.0.0.1; prints the URL
  // launch.ts
  export const launcher: Launcher
  ```

**Behaviour:**
- **The inbox prompter** replaces `terminal()` when `--inbox` is given, keeping the same `ask` and `answer` shapes.
  - `ask(text)` appends `{ id, kind: 'approve', at, text }` and waits for a reply with the same `id`, returning `approved`.
  - `answer(q)` appends an escalation question and waits. `continue` and `stop` map to `Answer`; `later` maps to `undefined`, so phase 2's fallback (pause) applies.
  - `id` is `q<n>`, counted in this run. `at` comes from the question's context when there is one, else `run`.
- **`launcher.start`** spawns `process.execPath src/node/gw.ts run <project>/.gw/routines/<file> --yes --json --inbox --harness <h>` with `{ cwd: project, detached: true, stdio: ['ignore', 'pipe', 'pipe'] }`, then `unref()`s it. It resolves with the run id from the first stdout line, or rejects after 10 s with the stderr tail. `gw` is found from `import.meta.url`.
- **Cost:** the app shows the ceiling and confirms before calling start (Task E), so start passes `--yes`.
- **`launcher.stop`** reads `<run>/pid`. A live pid gets `process.kill(-pid, 'SIGTERM')`, which stops the process group, including Claude sessions. A missing or dead pid gives `{ stopped: false, reason: 'not running' }`.
- **`launcher.prompt`** runs one headless agent in the project folder: `claude -p <text and the brief below> --model sonnet --safe-mode --max-turns 40 --max-budget-usd 0.50 --allowedTools "Bash(node <gw> *)" --output-format json` (model: decision 6).
  - The brief says: edit routines only through `node <gw> new|show|add|wrap|set|rm` under `.gw/routines/`, the file `<file>` when one is given, and run `show` after each edit. Finish with one sentence on what changed, and the file name on its own last line.
  - It returns `{ ok, summary: result text, file: the last line if it names a .json routine, usd: total_cost_usd }`.

- [ ] **Step 1: Write the failing tests** (fake binaries, temp projects):
  ```ts
  // gw.test.ts
  test('--inbox prints the run id first and writes the pid')
  test('an approval is asked through the inbox and answered by a reply line')       // fixture gate approval; append reply after the question appears → exit 0
  test('an answer written after the asker starts is read')                          // reply appended 1 s after the question line
  test('a later reply pauses the run')                                              // escalation fixture, reply decision 'later' → exit 4
  test('SIGTERM logs a stop and ends failed')                                       // kill mid-run → log ends exit failed 'stopped from the app', end failed; exit 1
  test('without --inbox nothing changes')                                           // existing terminal tests still pass unchanged
  // launch.test.ts
  test('start resolves with the run id and leaves the run going')
  test('stop on a dead pid reports not running')
  test('prompt passes only gw to the agent and returns its summary')                // fake claude echoes argv; assert --allowedTools and --safe-mode; summary from fake result
  ```
- [ ] **Step 2: Run the two test files.** Expected: they fail.
- [ ] **Step 3: Implement.** `gw ui` uses `http.createServer`. It serves `dist/` with a 6-entry MIME map (html, js, css, svg, json, woff2) and falls back to `index.html`, and sends `/api` to `createApi()`. It refuses to start if `dist/` is missing, with "run npm run build first".
- [ ] **Step 4: Verify.** `npm test`, `npm run lint` and `npm run build` exit 0. Then `npm run build && npm run gw -- ui` serves the app, and `curl 127.0.0.1:4317/api/projects` answers.
- [ ] **Step 5: Report to the Lead,** with the domain model change above.

### Task E: The shell: sidebar, Design and Runs, start and stop

**Skills:** ui-craft, codebase-design, superpowers:verification-before-completion, ponytail

**Files:**
- Create: `src/shell/Shell.tsx`, `src/shell/Sidebar.tsx`, `src/shell/Toolbar.tsx`, `src/shell/client.ts`, `src/shell/shell.css`, `src/shell/client.test.ts`.
- Modify: `src/App.tsx`, `src/main.tsx` (import `shell.css`), `vite.config.ts` (pass `launcher` from `launch.ts` to `createApi`), `src/index.css` (graphite tokens and the system font stack, decisions 1 and 2), and `index.html` (remove the Google Fonts `<link>`).
- **Compatibility edits:** in `App.tsx`, `?run=<id>` and `?demo` keep the legacy views. Everything else opens the shell. The bare root used to play the demo, so the README line for it changes in Task F.

**Interfaces:**
- Consumes: Task D's `Canvas`, `Source`, `runStatus`, `useRunLog(base)` and `fetchRoutine(base)`; Task A's types; Task B's routes; `ceiling` (pure, client side).
- Produces:
  ```ts
  // client.ts: the only module that calls fetch for the shell
  export const api: {
    projects(): Promise<ProjectSummary[]>; addProject(path: string): Promise<ProjectSummary>; removeProject(id: string): Promise<void>
    routines(p: string): Promise<RoutineSummary[]>; routine(p: string, file: string): Promise<RoutineDetail>
    runs(p: string): Promise<RunSummary[]>; start(p: string, file: string, harness?: 'claude' | 'agy'): Promise<{ run: string }>
    stop(p: string, run: string): Promise<{ stopped: boolean; reason?: string }>
    questions(p: string, run: string): Promise<QuestionItem[]>; answer(p: string, run: string, r: Reply): Promise<void>
    attempt(p: string, run: string, step: string, n: number): Promise<AttemptDetail>
    prompt(p: string, text: string, file?: string): Promise<{ ok: boolean; summary: string; file?: string; usd: number }>
  }
  export const runBase = (p: string, run: string) => `/api/projects/${encodeURIComponent(p)}/runs/${encodeURIComponent(run)}/`
  /** URL state: ?project=&view=design|runs&routine=&run=&node= */
  export function useRoute(): [Route, (next: Partial<Route>) => void]
  ```

**Layout and behaviour** (Craft Read: *product app shell for engineers and non-technical teams, product language, graphite-dark tokens shared with the canvas, with its one orange accent, variance 3; signature bet: the canvas's square state dot is the one status mark everywhere, in the sidebar, the toolbar and the inspector*):
- **Frame.** CSS grid: `248px 1fr`, full height. The sidebar uses the `--s1` tint and a hairline right border, and never collapses or moves in the MVP. The toolbar is the existing `.bar`, 52 px high.
- **Sidebar**, top to bottom:
  - **Projects:** a list. Each row shows its name, plus a muted "missing" for a missing project with "Remove" on hover and focus. "Add a folder…" opens an inline path field with the hint "Paste a folder's path (⌥⌘C in Finder copies it)" (decision 3).
  - **Routines**, for the selected project: name, plus `json` or `ts` in mono at 11 px, plus an error count when there is one.
  - **Runs**, newest first, up to 20: dot, routine, relative start time and `$` cost in mono, plus "Needs you" in the accent when it has questions. "Show all" expands the list.

  Each list is a `<nav>` with `aria-current`.
- **Design view** (a routine selected): the toolbar shows the routine name, the validity text the legacy header shows, the ceiling (`Ceiling $0.42`, or "No ceiling"), and **Start run**. The canvas shows the routine with no live state. A routine that doesn't load shows its error, in mono, in the canvas area.
- **Start run.** If the ceiling is unbounded or above $5 (`gw`'s rule), an inline confirm in the toolbar says "This run could spend up to $X. Start?". A harness select (Claude or agy) sits beside Start, defaulting to Claude. On success, the view switches to the new run.
- **Runs view** (a run selected): the canvas from `useRunLog(runBase(p, run))`, and the toolbar status from `runStatus`. **Stop** shows while the status is `running` or `waiting-on-you`, and asks for confirmation inline ("Stop this run? Agents stop mid-step."). The run list refreshes every 2 s while any run is live, and every 10 s otherwise.
- **Empty states**, in one line of copy each: no projects ("Add a folder to start. Any folder works; git is optional."); a project with no routines ("No routines yet. Describe one in the prompt bar, or run gw new."); no runs ("No runs yet.").

- [ ] **Step 1: Write the failing tests** for the pure parts in `src/shell/client.test.ts`: `test('useRoute reads and writes the search params')` (the parse and serialise functions behind it), and `test('runBase encodes ids')`.
- [ ] **Step 2: Run the test file.** Expected: it fails.
- [ ] **Step 3: Implement the shell.**
- [ ] **Step 4: Verify.** `npm test`, `npm run lint` and `npm run build` exit 0. Run `npm run dev` with a temp `GW_CONFIG_DIR`, register this repo, then take headless Chrome screenshots of:
  1. no projects;
  2. this repo's routines;
  3. `smoke.ts` in Design;
  4. a past run in Runs;
  5. `test('a routine that does not load shows its error')`, done by eye: a `bad.json` shows its message.

  Keyboard: Tab reaches every sidebar row and toolbar button, with a visible focus ring.
- [ ] **Step 5: Report to the Lead** with the screenshots.

### Task F: The Node Inspector, answering questions, and the prompt bar

**Skills:** ui-craft, codebase-design, superpowers:verification-before-completion, ponytail

**Starts after phase 7 Task D is committed** (D4).

**Files:**
- Create: `src/shell/Inspector.tsx`, `src/shell/Questions.tsx`, `src/shell/PromptBar.tsx`, `src/shell/inspector.test.ts`.
- Modify: `src/shell/Shell.tsx` (mount the three), `src/shell/shell.css`, `README.md`.
- Compatibility edits: none.

**Interfaces:**
- Consumes: Task E's `api`, `useRoute` and frame; Task D's `onSelect`; `Live` (D2).
- Produces:
  ```ts
  /** The three disclosure levels for one block, as data, so they can be tested without rendering. */
  export function inspect(block: Block, live?: Live, issues?: Issue[]): {
    summary: { kind: string; title: string; state?: RunState; line?: string }   // line: last verdict or the step's role or command
    details: [label: string, value: string][]                                    // definition: role, model, budget, prompt, in and out, until, limits
    engineering: { attempts: { n: number; usd: number; ended: string; session?: string }[]; issues: Issue[] }
  }
  ```

**Behaviour:**
- **The Inspector** opens when a node is selected (`?node=`) as a 340 px panel over the canvas's right edge. It has a hairline left border and a layered shadow, and doesn't resize the canvas. `Esc` or a close button closes it. It has three levels:
  1. **Summary,** always shown: the kind, the id in mono, the state dot with its word, and one line. Verdicts read "Verified by tests" or "Claimed, not verified", and say what they inspected (Pillar 1: claimed and verified distinct; verdicts label what they inspected).
  2. **Details,** a `<details>` disclosure, open by default in Design: the definition fields, and this block's validator issues.
  3. **Engineering,** a `<details>`, closed by default: attempts with cost, how each ended, and session ids. Choosing an attempt fetches `AttemptDetail` and shows `manifest.loaded` (model, tools, plugins), the `result.json` as formatted JSON, the transcript path, and a "Copy resume command" button for `claude --resume <session>`.
- **Questions.** While the run has questions (polled every 2 s), a strip under the toolbar shows the first one, with a count when there are more:
  - an approval: its text, with **Approve** and **Reject**;
  - an escalation: its reason and target, a one-line note field, and **Continue**, **Stop run** and **Pause run**, which send `decision: 'later'`.

  After sending, the strip shows "Sent" until the run's log moves on. The sidebar's "Needs you" uses the same count.
- **The prompt bar,** in Design and in a project with no routines: one input at the bottom of the canvas area, "Describe a routine, or a change to this one", with Enter to send.
  - While it's working, the input is disabled and shows "Editing with gw…" with the elapsed seconds.
  - When it's done, it shows the summary line and the cost, and reloads the routine list and the routine, selecting `file` when one came back.
  - On failure, it shows the summary as an error, in one line.

  It's a single shot, with no conversation history (Pillar 1 non-goal: not chat-first).
- **README:** a new section, "The app": `npm run dev`, or `npm run build && npm run gw -- ui`; projects; the views; the prompt bar's model and cost cap; the legacy `?demo` and `?run=` routes.

- [ ] **Step 1: Write the failing tests** in `src/shell/inspector.test.ts`:
  ```ts
  test('a step summarises role and state, and never calls claimed work verified')   // live state 'claimed' → summary.line /Claimed, not verified/
  test('a verified verdict says what it inspected')                                 // verdict inspects ['files'], deterministic pass → /Verified/ and /files/
  test('details list the definition fields')                                        // agent step → Role, Model, Budget, Prompt rows
  test('engineering lists attempts with cost and how they ended')
  ```
- [ ] **Step 2: Run the test file.** Expected: it fails.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Verify.** `npm test`, `npm run lint` and `npm run build` exit 0. Take headless Chrome screenshots of the Inspector at each level, a question strip, and the prompt bar working and done. Keyboard: Esc closes the Inspector, and Tab reaches the note field and every answer button.
- [ ] **Step 5: Report to the Lead** with the screenshots.

---

## Acceptance test (small Haiku and Sonnet runs; no sign-off needed)

Use a temp `GW_CONFIG_DIR`, with `npm run dev` running. Watch in headless Chrome and screenshot each check.

1. **Projects.** Register this repo and a fresh non-git folder `/tmp/gw-notes`.
   - [ ] Both list. `/tmp/gw-notes/.gw/` exists, and the repo's routines list `json` and `ts` correctly.
2. **Prompt bar** (Sonnet, ≤ $0.50). In `/tmp/gw-notes`, send "A routine called tidy: a loop of at most 2 iterations, $0.30, where an agent step with role example on haiku, $0.10 and 3 turns, writes notes/summary.md, exiting when `test -f notes/summary.md` passes. Then a gate that needs approval from me."
   - [ ] `tidy.json` appears in the sidebar, the Design view shows the loop and the gate, and `gw validate` on it exits 0.
3. **Start and approve** (Haiku, ≤ $0.30). Copy `.gw/roles/example.md` into `/tmp/gw-notes` first. Start `tidy`.
   - [ ] The ceiling confirm shows if it's needed. The run appears as running and the canvas moves live.
   - [ ] At the gate, the question strip shows the approval. **Approve** sends it, and the run ends `done`.
4. **Escalate.** Start this repo's `guardrails-escalate.ts`.
   - [ ] The escalation shows in the strip. **Continue** with a note gets the note logged as the `answer`.
5. **Stop.** Start `smoke.ts` and press **Stop** during attempt 1.
   - [ ] The log ends with `exit failed 'stopped from the app'` and `end failed`, the run lists as `failed`, and no `claude` process from it is left (`pgrep -f <run id>` finds nothing).
6. **Inspector.** On the finished `tidy` run, select the step.
   - [ ] Summary, then Details, then Engineering: attempt 1's manifest shows Haiku and its tools, and the result JSON shows.
7. **Server restart.** Start `guardrails-escalate.ts`, stop `npm run dev` while the question waits, restart it, and answer.
   - [ ] The run continues.

## Decisions (Archie, 2026-12-06)

1. **Theme: graphite dark, for the whole shell and the canvas.** Changed from the draft's warm dark. Task E swaps the neutrals in `src/index.css` for cool greys (default, review: `--s0 #1b1c1e`, `--s1 #222326`, `--s2 #2a2b2e`, `--s3 #333438`, `--line #333438`, `--line-2 #404145`, `--t1 #e6e7e9`, `--t2 #a4a6ab`, `--t3 #82858b`), keeping the one orange accent and the two status hues. Task E screenshots the legacy `?demo` canvas to confirm it still reads.
2. **Fonts: the system stack** (`-apple-system, system-ui` and `ui-monospace`: SF Pro and SF Mono). The Google Fonts `<link>` goes.
3. **Adding a folder: an inline path field.** The draft's hint ("drag a folder from Finder into this field") is dropped: browsers don't expose a dropped folder's path. The hint reads "Paste a folder's path (⌥⌘C in Finder copies it)". Task E checks a real paste.
4. **Questions reach a run through files:** `questions.jsonl` and `answers.jsonl`, polled.
5. **"Escalate" covers answering escalations and stepping into a live run.** Changed from the draft. Answering is as specified in Task F. Stepping in needs a mechanism Archie hasn't picked yet; a Task G gets written once he picks:
   - (a) **Stop and take over:** one **Step in** button that stops the run and copies `claude --resume <session>` for its current attempt. No new mechanism, but the run ends and cannot be handed back (resuming a run is phase 3, deferred).
   - (b) **Pause at the next attempt, then hand back** (recommended): **Step in** appends a request to the run's inbox. Before its next attempt the runner raises a question ("Stepped in at <step>"), and `gw run` stays alive waiting, as for an approval. The person resumes the session in a terminal (the copied command), works, then presses **Continue**, and the next attempt resumes that session with the person's turns in it, or **Stop**. It reuses decision 4's files. It costs one new check between attempts in `src/core/run.ts`, one log event, and a `stepIn` launcher method: about a task's worth (Task G, after F). The current attempt finishes first, so the UI says "Stepping in after this attempt".
6. **Prompt bar: Sonnet, 40 turns, $0.50 a prompt,** shown under the bar.
7. **Harness: a select beside Start, defaulting to Claude,** until routines carry a harness field.
8. **The bare URL opens the shell.** The demo moves to `?demo`, and `?run=` keeps working.

**Cut by ponytail:**
- a router library, state library or component library;
- WebSockets or SSE (the canvas already polls; the API serves the same bytes);
- a daemon (ADR 0002);
- editing nodes on the canvas (build order item 4);
- a separate trace viewer (the Engineering level links the transcript);
- multi-turn chat in the prompt bar;
- run analytics beyond cost per run (Pillar 1 lists them; later);
- notifications;
- a collapsible sidebar;
- light mode (decision 1 chose graphite dark).
