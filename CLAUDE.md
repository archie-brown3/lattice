# Graph Wizard

An outer harness: routines of agent sessions built from seven blocks, run headless through Claude Code, watched on a canvas.

## Where the truth lives

- **Language**: `CONTEXT.md`. Use its terms in code, comments and plans; when a term settles or shifts, update it there.
- **Decisions**: `docs/adr/`. Read before changing structure; add one only for a decision that is hard to reverse and surprising without context.
- **Design**: the vault note `Projects/graph-wizard/Architecture — trial run.md` holds v3, the system design, the typed `model.ts` for v3 and the six-phase build order. It is the spec every plan answers to.
- **Plans**: `docs/plans/`, one file per phase.
- **Principles**: the research in the same vault folder is the source of truth for how agent loops should work. Before settling any open decision, look it up there and cite what you find:
  - `research/synthesis/Synthesis — Agent Loops and Harnesses.md` is the overview;
  - pillar notes by area: `Pillar 1 — Interface` (canvas, live view, review surfaces), `Pillar 2 — Runtime` (blocks, stop conditions, budgets, context, orchestration), `Pillar 3 — Routines as Code and CLI` (format, storage, the `gw` CLI), `Pillar 4 — Review and Evals` (gates, judges, cost, self-improvement);
  - `research/aie-talks/` holds the talk transcripts every synthesis claim cites; go there when a claim needs its full context.
- **Archie's intent**: `Discussion — architecture review.md` (his answers, verbatim) and `Vision notes — trial run and beyond.md`. Where research and intent disagree, raise it with Archie.
- **Deferred**: `Herdr in the architecture.md`, the second session host.

Read and write the vault only through the Obsidian CLI with `vault=brain` (the vault is `/Users/archiebrown/brain`; `~/brain-vault` is a stale copy). Load the `brain` skill for CLI patterns.

## Repo shape

- `src/core/`: pure. Model, validator, conditions, walk, runner. Everything outside the process reaches it through the `Executor` type in `run.ts`, the one seam; tests drive it with a fake.
- `src/node/`: the I/O shell (CLI `gw`, executor, Claude Code host, run folder). Phase 1 creates it.
- `src/*.tsx`, `src/graph.ts`, `src/layout.ts`: the canvas. It only reads a run's files.
- `.gw/runs/<id>/` in a target repo is the run's database; `log.jsonl` has one writer, the runner.
- `.agents/skills/lead/`: the Lead role for multi-agent work in Herdr.

## Gotchas

- Node 26 runs `.ts` directly and `tsconfig` sets `erasableSyntaxOnly`: write types that erase (unions over enums, no namespaces or parameter properties).
- `@xyflow/react` 13 differs from v12: use `useNodesState` and `useViewport`; nodes measure themselves; non-draggable nodes get `pointer-events: none`.
- `claude -p` accepts `--append-system-prompt-file` and `--max-turns` though `--help` omits them.
- `--setting-sources project,local` does not stop `~/.claude/CLAUDE.md` loading; `--safe-mode` drops every customization (both `CLAUDE.md` files included) and keeps the login. `--bare` also drops them but needs an API key.
- Small Haiku experiments (cents) need no sign-off; tests never call the real `claude`.

## Working with Archie

Archie decides the what: product, scope, design. Build what an approved plan covers; bring new structure, new dependencies or scope changes to him first, with a recommendation. Any library proposed needs 5,000+ stars or 1M+ weekly downloads, a recognised maintainer, a commit in the last 3 months and an OSI licence, with the numbers stated.
