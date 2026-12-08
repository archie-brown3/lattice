# Full Agent Logs, Per-Node Harness, and Max Turns "No limit"

Short design doc for branch `feat/full-logs-node-harness`.

## A. Full agent logs (native transcript, readable, nothing cut)

- **Formatter (`src/core/log-format.ts`)**:
  - Add `'thinking'` to `FormattedLine['kind']`.
  - Add `formatTranscriptEntries(rawLine: string): FormattedLine[]` for the GUI Logs tab: returns every readable block from one transcript JSONL line in its original order, with **zero truncation**:
    - **Claude (`stream-json`)**: `system/init`, `assistant` content blocks (`thinking`, `text`, `tool_use` with full input), `user` `tool_result` blocks (full content text, `error` kind when `is_error`), and `result` (full text/error).
    - **agy (`stream-json`)**: `init`, `thinking`, `tool_use` (full input), `tool_result` (full output, `error` kind on failure), `message` (full text, plus `thinking` if present), `error`, and `result`.
    - **pi (`-p --mode json`)**: `session`, `message_end` (`role: 'assistant'` `thinking` and `text` blocks — skipping `toolCall` because pi emits `tool_execution_start` 1:1 right after; skipping `message_end` `role: 'toolResult'` because `tool_execution_end` emits it), `tool_execution_start` (full `args`), `tool_execution_end` (full readable text extracted from `result.content[].text` when present, falling back to JSON), `agent_end`.
    - Pure streaming deltas (`message_update`, `tool_execution_update`) and bookkeeping (`agent_start`, `turn_start`, `turn_end`, `message_start`, `agent_settled`) still return `[]`.
  - Keep `formatTranscriptLine(rawLine: string): FormattedLine | null` for CLI `--verbose`: one compact shortened line per event, now including `thinking` and tool result summaries (default, review).
  - Format large JSON tool inputs (>120 chars compact) with 2-space indentation in `formatTranscriptEntries`, keeping short inputs on one line (default, review).
- **Buffer caps (`src/node/logs.ts`, `src/shell/logs-view.ts`)**:
  - Real pi transcripts easily reach ~600 KB (system prompt + `agent_end` alone take ~350 KB), so the old 256 KB initial tail cut off the first half of a single attempt. Raise `DEFAULT_MAX_BYTES` to 2 MB and `MAX_CHARS` to 4,000,000 so full attempts load from the first event without silent head-truncation (default, review).
- **Clamp and expand (`src/shell/logs-view.ts`, `src/shell/LogsView.tsx`, `src/shell/shell.css`)**:
  - `renderLogLines` uses `formatTranscriptEntries` when `formatted` is true on agent/judge streams; Raw toggle and Errors filter continue to work identically.
  - Pure `isLongLine(text)` (`> 4` lines or `> 320` chars) and `toggleLineExpanded(set, index)` in `logs-view.ts` (default, review).
  - Applies uniformly to **every** stream (harness, agents, stderr, commands, judges). Long lines clamp visually via `-webkit-line-clamp: 4`; clicking the clamped body or the `Show more` / `Show less` button toggles full text in place. Expanded state is keyed by stream id. Copy log always copies full untruncated text.

## B. Harness per node & run-level defaults

- **Model & validation (`src/core/model.ts`, `src/api-types.ts`, `src/core/shape.ts`)**:
  - Move `HARNESSES = ['claude', 'agy', 'pi'] as const` and `Harness` union to `src/core/model.ts` (re-exported from `src/api-types.ts`).
  - Add optional `harness?: Harness` to `AgentRun`.
  - Add `'harness'` to `FIELDS['run.agent']` in `src/core/shape.ts` and reject any non-valid `run.harness` value as a `shape` error (so `validate` and `graph set` both reject unknown harnesses).
- **Precedence & host routing (`src/node/executor.ts`, `src/node/cli.ts`)**:
  - Resolution per agent step:
    1. `step.run.harness` → `d.harness` → `'claude'`
    2. `step.run.model` → `d.model` → host/step default
    3. `step.run.effort` → `d.effort` → host default
  - Add optional `hosts?: Partial<Record<Harness, Host>>` to `ExecutorDeps`, falling back to `d.host` (preserves all single-fake tests). `cli.ts` builds all three hosts (`claude`, `agy`, `pi`) with their respective `--*-bin` overrides and passes `hosts` to `createExecutor`.
  - Per-harness model and effort rules stay in each host (`host-pi.ts` and `host-agy.ts` drop Claude aliases; `host-claude.ts` and `host-agy.ts` drop `off` and clamp `minimal` to `low`).
  - `attempt-start`, `manifest.json`, and failure classification all record the step's resolved `harness`.
  - Judges keep their existing rules (run-level harness, judge model or run-level model on pi/agy else `haiku`, never run-level effort).
- **UI (`src/shell/inspect.ts`, `src/shell/Inspector.tsx`, `src/shell/Toolbar.tsx`)**:
  - `Inspector.tsx`: add **Harness** select (`""` = "Run default", `claude`, `agy`, `pi`) beside **Model** on agent steps. Add pure `stepHarnessOptions(harness, harnesses)` in `inspect.ts` so Model `<datalist>` suggestions and Reasoning options follow the step's chosen harness from `GET /api/harnesses` (falling back to all models / `EFFORTS` when blank). Show `Harness` in read-only Details too.
  - `Toolbar.tsx`: label run-level pickers as `Default harness`, `Default model`, `Default reasoning` (inline and in the Run again popover), leaving `reconcileTarget` / `reconcileStart` intact.
- **Docs**: update `README.md`, `CLAUDE.md`, and `skills/lattice/SKILL.md` for the new default precedence and `run.harness`.

## C. "No limit" on Max turns

- In `Inspector.tsx` (agent steps only), render a `MaxTurnsField` with the number input and a **"No limit"** toggle button (`aria-pressed`) beside it.
- When `budget.turns` is unset, "No limit" is on and the number input is disabled.
- Turning "No limit" off enables and focuses the input so a number can be typed; turning it back on (or clearing the input) unsets `run.budget.turns` and disables the input again.

## File Plan

- `docs/plans/2026-12-08-full-logs-and-node-harness.md` (this doc)
- `src/core/model.ts`, `src/api-types.ts`, `src/core/shape.ts`, `src/core/shape.test.ts`
- `src/core/log-format.ts`, `src/core/log-format.test.ts`
- `src/node/logs.ts`, `src/node/executor.ts`, `src/node/executor.test.ts`, `src/node/cli.ts`, `src/node/cli.test.ts`
- `src/node/fixtures/fake-claude.mjs`, `src/node/fixtures/fake-agy.mjs`, `src/node/fixtures/fake-pi.mjs`
- `src/shell/logs-view.ts`, `src/shell/logs-view.test.ts`, `src/shell/LogsView.tsx`
- `src/shell/inspect.ts`, `src/shell/inspector.test.ts`, `src/shell/Inspector.tsx`, `src/shell/Toolbar.tsx`, `src/shell/shell.css`
- `README.md`, `CLAUDE.md`, `skills/lattice/SKILL.md`
