# Graph Wizard

Graph Wizard (working name) is an open-source framework for building agent loops, called routines. It has three parts:

- a visual editor that shows what each agent is doing and what it produced;
- modular parts whose settings you edit in place;
- a CLI so agents can create and edit routines themselves.

This repository is the first prototype: the core routine model and a live canvas that runs on it.

## Current state

Early prototype, December 2026. Nothing here is stable.

| Part | State |
| --- | --- |
| Core model (`src/core`) | Built and tested. Routines, the four block types, condition objects, a validator, a loop runner and a software factory template. |
| Canvas (`src/App.tsx`, `src/nodes.tsx`) | Working. Draws a routine from the model, lays it out automatically and animates a run of the real runner against a scripted demo world. |
| CLI (`gw`) | Not started. |
| Routine files (YAML) | Not started. Routines are TypeScript objects in `src/core/examples.ts` for now. |
| Running real agents | Not started. The runner takes an injected executor; only the demo executor exists. |

### The model

A routine is a structured program, not a free-form graph. Four block types nest, and order inside a block is the edge:

- `step` runs an agent, a command or a person.
- `loop` repeats a body until a condition holds, within hard limits.
- `gate` checks a condition mid-flow; failing sends the work round again or stops the run.
- `parallel` fans out.

A loop's `until` is a condition object it is judged against, never the agent's own say-so:

| Condition | Holds when | Decided by |
| --- | --- | --- |
| `tests(command)` | the command exits 0 | deterministic |
| `check(ref, op, value)` | an earlier step's output compares true, e.g. `sensor.count == 0` | deterministic |
| `judge(criteria, sees)` | an LLM scores the named outputs above a threshold | LLM |
| `turns(n)` | the loop has run n times | count |
| `approval(who)` | a person approves | human |
| `all(...)`, `any(...)` | every one or any one holds, evaluated cheapest first | strongest child |

The runner enforces the loop's contract:

- **Exit.** A loop ends only when its `until` holds. Hitting a limit is flagged as such, never reported as done.
- **Feedback.** A failing exit's reason is handed to the next round as `<loop>.feedback`.
- **Claimed versus verified.** An agent's work stays claimed until a test, a check or a person verifies it.

The software factory template (`softwareFactory` in `src/core/factory.ts`) follows the pipeline described by Dex Horthy and Zach Lloyd: intake, plan, build until checks pass, human review, ship, learn. The validator turns its seven principles into warnings.

## Run it

```bash
npm install
npm run dev     # the canvas at http://localhost:5173
npm test        # core tests, Node's built-in runner (Node 22.18+ for TypeScript)
npm run build
```

## Layout

```
src/core/      routine model, conditions, validator, runner, factory template, examples, tests
src/graph.ts   routine tree → canvas nodes and edges (edges are derived, never stored)
src/layout.ts  ELK layout; each loop is laid out on its own and grows with its contents
src/demo.ts    scripted world that drives the real runner for the canvas
src/nodes.tsx  step, loop and exit nodes
```

## Research and planning docs

Research and planning live in Archie's Obsidian vault (`brain`), not in this repo. All paths are under `Projects/graph-wizard/`:

| Vault path | What it holds |
| --- | --- |
| `README.md` | Project overview, interface direction, decisions, links to prototypes |
| `research/aie-talks/` | Ten AI Engineer talks on loops, harnesses and software factories: edited write-ups and full transcripts, indexed in its `README.md` |
| `research/synthesis/` | A cited overview synthesis and four pillar notes: Interface, Runtime, Routines as Code and CLI, Review and Evals |

The vault's `Sources/agent-tooling/` folder holds 17 saved posts on loop engineering that the synthesis also draws on. The syntheses are generated from all 27 sources by `~/dev/tools/vault-synthesis`.

Published prototypes (private claude.ai artifacts):

- [Loop graph](https://claude.ai/artifact/8DNYduewyPpyd1JxWarbUm), built from this repo.
- [List-style canvas](https://claude.ai/artifact/UZJ2D9LoL5hf8CRSchqS6g), an earlier alternative view.

## Next

- The `gw` CLI on top of `src/core`: `new`, `add`, `wrap`, `set`, `validate`, `run`, `watch`, `propose`, `approve`, all with JSON output.
- YAML routine files as the source of truth.
- Real executors for Claude Code and Codex, and an append-only run log.
- Folding loop frames on the canvas, and settings edits that write back to the routine.
