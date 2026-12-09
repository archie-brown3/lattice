# Lattice

An outer harness: routines of agent sessions built from seven blocks, run headless through inner harnesses (Claude Code, `agy` CLI, `pi -p --mode json`), and managed and watched in a progressive-disclosure workspace app (simple enough for non-technical teams on the surface, full engineering controls on drill-in and CLI).

## Where the truth lives

- **Language**: `CONTEXT.md`. Use its terms in code, comments and plans; when a term settles or shifts, update it there.
- **Decisions**: `docs/adr/`. Read before changing structure; add one only for a decision that is hard to reverse and surprising without context.
- **Design**: the vault note `Projects/graph-wizard/Architecture — trial run.md` holds v3, the system design, the typed `model.ts` for v3 and the six-phase build order. It is the spec every plan answers to.
- **Plans**: `docs/plans/`, one file per phase.
- **Principles**: the research in the same vault folder is the source of truth for how agent loops should work. Before settling any open decision, look it up there and cite what you find:
  - `research/synthesis/Synthesis — Agent Loops and Harnesses.md` is the overview;
  - pillar notes by area: `Pillar 1 — Interface` (canvas, live view, review surfaces), `Pillar 2 — Runtime` (blocks, stop conditions, budgets, context, orchestration), `Pillar 3 — Routines as Code and CLI` (format, storage, the `graph` CLI), `Pillar 4 — Review and Evals` (gates, judges, cost, self-improvement);
  - `research/aie-talks/` holds the talk transcripts every synthesis claim cites; go there when a claim needs its full context.
- **Archie's intent**: `Discussion — architecture review.md` (his answers, verbatim) and `Vision notes — trial run and beyond.md`. Where research and intent disagree, raise it with Archie.
- **Deferred**: `Herdr in the architecture.md`, the second session host.

Read and write the vault only through the Obsidian CLI with `vault=brain` (the vault is `/Users/archiebrown/brain`; `~/brain-vault` is a stale copy). Load the `brain` skill for CLI patterns.

## Repo shape

- `src/core/`: pure. Model, validator, conditions, walk, runner. Everything outside the process reaches it through the `Executor` type in `run.ts`, the one seam; tests drive it with a fake.
- `src/node/`: the I/O shell (CLI `graph`, executor, headless hosts `host-claude.ts`, `host-agy.ts` and `host-pi.ts`, role snapshot, run folder, the local HTTP API `api.ts`, and `environments.ts`, which registers other machines' `graph ui` for proxying).
- `src/*.tsx`, `src/graph.ts`, `src/layout.ts`: the app/canvas UI. Talks only to run files / the thin local HTTP JSON contract (no direct disk coupling, so a future cloud/VPS daemon can implement the same API).
- `<project>/.lattice/` (any folder, git optional) holds `routines/` (`.json` for CLI/UI-editable routines, `.ts` also runnable), `roles/` and `runs/<id>/`; `log.jsonl` has one writer, the runner. `~/.config/lattice/projects.json` indexes registered projects.
- `skills/lattice/`: shipped user-facing agent skill (`SKILL.md`, `patterns.md`) for designing, dry-running, and explaining Lattice routines via `graph`; symlinked at `.agents/skills/lattice` and `.claude/skills/lattice`.
- `.agents/skills/lead/`: the internal Lead role for multi-agent work in Herdr.

## Current build order (agreed 2026-12-06)

1. **Phase 2 (Guardrails) + lean `agy` and `pi` CLI hosts** (per-step `run.harness` in `model.ts`, plus `--harness claude|agy|pi`, `--model` and `--effort` run-level defaults and `--claude-bin`/`--agy-bin`/`--pi-bin`).
2. **CLI editing (`graph new/show/add/wrap/set/rm` on plain JSON) + App Shell MVP** (Projects sidebar, Routines Design view, Runs history/live view, Start/Stop/Approve/Escalate controls, progressive-disclosure Node Inspector, and a minimal in-app NL prompt bar backed by `graph`).
3. **Phase 6 (Remaining blocks: `branch`, `map`, `call`, joins)** landing directly into the app and CLI.
4. **In-app visual editing** on top of the shared pure `edit` engine — Option A landed (2026-12-07): `PUT`/`POST` routine API with base-hash conflict checks, collapsible Blocks palette with semantic drag-and-drop into loops/maps and between blocks, distinct block silhouettes, plain-English Inspector + Condition & Branch-case editors + one-level Undo, native macOS folder picker, and in-app empty-state routine creator. Task C (prompt-bar change marks and Revert) landed 2026-12-09.
5. **Deferred:** Phase 3 (Memory / `--resume`), Phase 4 (Orchestration), Phase 5 (Self-improvement / proposals), and a persistent daemon for cloud/VPS execution (respected via the HTTP API boundary).
6. **Guardrails backlog** (after a basic loop is proven with default agents; Archie, 2026-12-06): v1 sessions run with Archie's plugins, hooks and MCP plus the role's skills, with no `--safe-mode`; `settings: 'isolated'` (default) keeps his `~/.claude/CLAUDE.md` out via `claudeMdExcludes` (its rules are for interactive sessions), `'inherit'` lets it in. Later: isolation as per-part switches (`--setting-sources project,local`, `--strict-mcp-config`, `claudeMdExcludes`; all checked to work on 2.1.337), blocking MCP apps that act (Slack, Stripe, calendar, deploys) for unattended builder steps, and the `pi` gaps: role hooks and `readonly.deny` have no `pi` equivalent yet, so a `pi` judge can read `.lattice/runs/**`.

## Gotchas

- Node 26 runs `.ts` directly and `tsconfig` sets `erasableSyntaxOnly`: write types that erase (unions over enums, no namespaces or parameter properties).
- `@xyflow/react` 13 differs from v12: use `useNodesState` and `useViewport`; nodes measure themselves; non-draggable nodes get `pointer-events: none`.
- `claude -p` accepts `--append-system-prompt-file` and `--max-turns` though `--help` omits them.
- Claude Code 2.1.337 (checked 2026-12-06): `--setting-sources project,local` drops `~/.claude/CLAUDE.md`, user plugins and user hooks (an earlier version still loaded the CLAUDE.md), and `--plugin-dir` skills and `--settings` hooks still load; auto-memory stays on. `--safe-mode` drops every customization, the role's `--plugin-dir` skills and `--settings` hooks included, and keeps the login. `--bare` also drops them but needs an API key. `CLAUDE_CONFIG_DIR` loses the login ("Not logged in").
- The remote environment proxy (`src/node/api.ts`) trusts no remote: it relays only `application/json`, `text/plain` and `text/event-stream` under `nosniff` and a sandbox CSP, refuses any 3xx instead of following it, and cuts a body past 32 MB. Login sets a random session id, never the access token, as the cookie; with a token and no `--allow-host`, only localhost and the `--host` bind address answer.
- Small Haiku experiments (cents) need no sign-off; tests never call the real `claude`.
- `graph run --harness pi --model <model> --effort <level>` sets run-level defaults for agent steps that omit their own `run.harness`, `run.model` or `run.effort` (a step's own fields win, and each step routes to its resolved host). Judges keep their own rules: run-level harness, their own model (falling back to the run-level model on `pi`/`agy` or `haiku` on `claude`), never the run-level effort. `pi` and `agy` drop Claude aliases (`haiku`, `sonnet`, `opus`), and `claude`/`agy` drop `off` and clamp `minimal` to `low`, applied per step with its own harness. Free dry run: `--pi-bin "$(pwd)/src/node/fixtures/fake-pi-agent.mjs"` (absolute path; sessions spawn in the attempt folder).

## Working with Archie

Archie decides the what: product, scope, design. Build what an approved plan covers; bring new structure, new dependencies or scope changes to him first, with a recommendation. Any library proposed needs 5,000+ stars or 1M+ weekly downloads, a recognised maintainer, a commit in the last 3 months and an OSI licence, with the numbers stated.

- **UI simplicity & UX (standing rule, 2026-12-07):** The UI should focus on simplicity and effortless user experience. Eliminate manual friction like pasting raw file paths when a native system dialog or direct interaction is easier, never expose raw JSON on the surface when the graph or plain-English controls express it, and continuously spot and smooth out rough edges across the app.
