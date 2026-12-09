# Lattice Live Logs, Run-Mode Logs Tab & Failure Handling Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add structured failure modes, system messages, live terminal log streaming (CLI `--verbose` + default progress/errors), persistent inner-harness `stderr.log` and command logs, and a live-tailing `Canvas | Logs` tab with one-click copyable error banners in Lattice's Run mode.

**Architecture:** Keep `log.jsonl` compact as the single-writer event log while persisting raw live streams in flat append-only files inside `<runDir>/` (`harness.log`, `<step>/<n>/transcript.jsonl`, `<step>/<n>/stderr.log`, `judges/<n>/stderr.log`, `commands/<n>-<label>.log`). Add a pure failure taxonomy (`src/core/failures.ts`) and pure log formatter (`src/core/log-format.ts`) shared between CLI and GUI, expose streams over a stateless byte-offset tail HTTP API (`GET /api/projects/:p/runs/:run/logs` and `/logs/:stream?offset=`), and render them in a new `Logs` tab and copyable `ErrorBanner` in `RunView`.

**Tech Stack:** TypeScript (Node 26 native TS, `erasableSyntaxOnly`), React 19, `node:test` + `node:assert/strict`, zero new npm dependencies.

**Spec:** Archie's requirements (2026-12-07): Option B approved — verbose logs in CLI and GUI, new `Logs` tab in Run mode tailing each headless agent + outer harness live, copyable harness & inner-harness error messages, defined failure modes, and system messages alongside full logging. See also `CLAUDE.md`, `CONTEXT.md`, and `docs/adr/0002-json-editable-routines-and-app-api-boundary.md`.

## Global Constraints

- Node 26 runs `.ts` directly and `tsconfig` sets `erasableSyntaxOnly`: use `as const` tuples and union types, never TypeScript `enum`, `namespace`, or constructor parameter properties.
- No UI module (`src/*.tsx`, `src/shell/*`) may import `src/node/*`; all server communication goes through `src/api-types.ts` and `src/shell/client.ts`.
- Zero new npm dependencies.
- `log.jsonl` has one writer: the runner (`run.ts` → `RunFolder.append`). All live streams use separate append-only files under `<runDir>/`.
- Tests never invoke real `claude`, `agy`, or `pi` binaries; all host and CLI tests use fakes or injected runners.
- UI simplicity (standing rule, 2026-12-07): plain-English failure badges and hints on the surface, formatted readable log lines by default with a `Raw` toggle on drill-in, and one-click `Copy error` / `Copy log`.
- **Branch note:** Coordinate with `feat/pi-harness` (`4174277`) — if `feat/pi-harness` has merged before execution, apply the same 5-line `stderrFile` / `onOutput` addition to `src/node/host-pi.ts` in Task 2 (snippet included in Task 2).

## Review Focus

1. **Inner harness binary missing (`ENOENT`) or exiting immediately with stderr only and zero `transcript.jsonl` bytes:** `stderr.log` and `manifest.json` (with `failure`) must still be written, `classifyHostFailure` must classify `harness-not-found` or `harness-crash` with the stderr tail, and both CLI and GUI must display and copy the full error cleanly. Pinned in Tasks 1, 2, and 6.
2. **Noisy stderr or multi-megabyte `transcript.jsonl` / `commands/*.log`:** In-memory stderr tail must cap at 32 KB (never OOM), `readLogChunk` without `offset` must read only the last 256 KB aligned to a newline boundary (`truncated: true`), and subsequent polls must fetch only `offset -> EOF`. Pinned in Tasks 2 and 4.
3. **Path traversal or forged stream IDs on `GET /api/projects/:p/runs/:run/logs/:stream` (`..`, `%2F`, unknown stream):** Must refuse with `400`/`404` and resolve stream files strictly against an allowlist of files discovered inside the run folder. Pinned in Task 4.
4. **Active agent mid-step (before `result.json` or `manifest.json` exist):** `attempt-start` must emit before spawning the inner harness, and `listLogStreams` must discover the active `transcript.jsonl` and `stderr.log` with `live: true` so the user can watch output in real time while the agent runs. Pinned in Tasks 2 and 4.
5. **Command step or `tests` check aborted via Stop or failing with multi-line output:** Streaming `spawn` must kill the process on `AbortSignal`, flush partial output to `commands/*.log`, and on non-zero exit attach the last lines of output to `Verdict['detail']` so `<loop>.feedback` carries the actual error rather than just `(exit 1)`. Pinned in Task 2.

---

## File Structure

- **Create `src/core/failures.ts`** — Pure failure taxonomy (`FAILURE_CODES`, `FailureCode`, `FailureSource`, `FailureInfo`, `SystemLevel`), classifiers (`classifyHostFailure`, `classifyContractFailure`, `classifyCommandFailure`), and `formatFailureForCopy`.
- **Create `src/core/failures.test.ts`** — Unit tests covering every failure code, stderr tail truncation, and clipboard diagnostic formatting.
- **Create `src/core/log-format.ts`** — Pure line formatters shared by CLI and GUI (`formatTranscriptLine` for Claude/agy/pi JSONL + raw lines, `formatRunEventLine` for `log.jsonl` events).
- **Create `src/core/log-format.test.ts`** — Unit tests for Claude, agy, pi, raw text, malformed JSON, and every `RunEvent` variant.
- **Modify `src/core/run.ts`** — Extend `Attempt`, `RunEvent` (`attempt-start`, `system`, `command-log`, `exit.failure`), pass `emit` hook to `Executor['step']` and `Effects['command']`, and emit failed `attempt` + `system` + `exit.failure` cleanly on step exceptions.
- **Modify `src/core/conditions.ts`** — Include bounded command output tail in failing `tests` verdicts.
- **Modify `src/demo.ts`** — Track `failures`, `system`, `runningAttempts`, and `commandLogs` in `Live` and `reduce()`.
- **Modify `src/node/run-folder.ts`** — Add `harnessLog`, `appendHarnessLog`, and `commandLog(id, n)` helper.
- **Modify `src/node/host-claude.ts` & `src/node/host-agy.ts`** *(and `src/node/host-pi.ts` if present)* — Add `stderrFile` and `onOutput` to `SessionSpec`, `exitCode` and capped `stderr` to `SessionOutcome`, and live-pipe `child.stderr` to `stderr.log`.
- **Modify `src/node/executor.ts`** — Switch `command()` to streaming `spawn` writing `commands/<n>-<label>.log`, emit `attempt-start` before spawning agents, classify all agent/contract/command failures into `FailureInfo`, persist `failure` in `manifest.json`, and pass `stderrFile` on agent and judge sessions.
- **Modify `src/node/cli.ts`** — Add `--verbose` / `-v` flag, persist formatted events & crash traces to `harness.log`, stream live status/errors (and live agent/command lines under `--verbose`) to terminal, and handle unhandled runner crashes by writing `system` + `exit` + `end` events.
- **Modify `src/node/launch.ts`** — Surface fuller startup error tails (up to 20 lines) on spawn/startup failure.
- **Modify `src/api-types.ts`** — Export `LogStreamKind`, `LogStream`, `LogChunk`, and optional `RunSummary['failure']`.
- **Create `src/node/logs.ts` & `src/node/logs.test.ts`** — Allowlisted stream discovery (`listLogStreams`) and safe byte-offset tail reader (`readLogChunk`, 256 KB initial cap aligned to newline boundary).
- **Modify `src/node/projects.ts`** — Populate `RunSummary['failure']` from the last failed `exit` in `log.jsonl`.
- **Modify `src/node/api.ts`** — Add `GET /api/projects/:p/runs/:run/logs` and `GET /api/projects/:p/runs/:run/logs/:stream?offset=`.
- **Modify `src/shell/client.ts`** — Add `api.logs`, `api.logChunk`, and `tab` + `stream` URL route fields.
- **Create `src/shell/ErrorBanner.tsx`** — Copyable failure banner with category badge, plain-English summary, hint, expandable raw error + stderr tail, `Copy error`, and `View in Logs`.
- **Create `src/shell/LogsView.tsx` & `src/shell/logs-view.ts` & `src/shell/logs-view.test.ts`** — Live-tailing terminal Logs tab (stream list, byte-offset poller, `Formatted`/`Raw` toggle, `All`/`Errors` filter, auto-scroll lock, `Copy log`).
- **Modify `src/shell/Toolbar.tsx`, `src/shell/Shell.tsx`, `src/shell/shell.css`** — Add `Canvas | Logs` segmented switch in `RunBar`, copyable startup errors in `Start`, mount `<ErrorBanner>` and `<LogsView>` in `RunView`.

---

### Task 1: Failure Taxonomy, Classifiers, and `RunEvent` Extensions

**Files:**
- Create: `src/core/failures.ts`
- Create: `src/core/failures.test.ts`
- Modify: `src/core/run.ts:1-66,161-210`
- Modify: `src/demo.ts:9-100`
- Test: `src/core/failures.test.ts`, `src/core/core.test.ts`

**Interfaces:**
- Produces in `src/core/failures.ts`:
  - `export const FAILURE_CODES = ['startup-failed', 'runner-crash', 'role-missing', 'pin-changed', 'limit-reached', 'harness-not-found', 'harness-auth', 'harness-rate-limit', 'harness-budget', 'harness-crash', 'harness-cancelled', 'result-missing', 'result-invalid', 'agent-blocked', 'command-failed'] as const`
  - `export type FailureCode = (typeof FAILURE_CODES)[number]`
  - `export const FAILURE_SOURCES = ['outer-harness', 'inner-harness', 'agent-contract', 'command', 'guardrail'] as const`
  - `export type FailureSource = (typeof FAILURE_SOURCES)[number]`
  - `export type SystemLevel = 'info' | 'warn' | 'error'`
  - `export type FailureInfo = { code: FailureCode; source: FailureSource; summary: string; rawError: string; hint?: string; at?: string; attempt?: number; harness?: string; exitCode?: number | null; stderrTail?: string; logStream?: string }`
  - `export function classifyHostFailure(o: { ended: string; error?: string; stderr?: string; exitCode?: number | null; harness: string; at: string; attempt: number; logStream?: string }): FailureInfo`
  - `export function classifyContractFailure(o: { reason: string; at: string; attempt?: number; harness?: string; blocked?: boolean; missingRole?: boolean; logStream?: string }): FailureInfo`
  - `export function classifyCommandFailure(o: { label: string; code: number; output: string; at?: string; logStream?: string }): FailureInfo`
  - `export function formatFailureForCopy(f: FailureInfo, meta?: { runId?: string; runDir?: string }): string`
- Produces in `src/core/run.ts`:
  - `Attempt` gains optional `error?: string; failure?: FailureInfo; stderrPath?: string`
  - `RunEvent` gains:
    - `{ type: 'attempt-start'; step: string; n: number; dir: string; harness?: string; model?: string; item?: string }`
    - `{ type: 'system'; level: SystemLevel; message: string; code?: FailureCode; detail?: string; at?: string; item?: string }`
    - `{ type: 'command-log'; id: string; label: string; stream: string; exitCode?: number; item?: string }`
    - `exit` gains optional `failure?: FailureInfo`
  - `Executor['step']` `ctx` gains optional `emit?: (e: RunEvent) => void`
  - `Effects['command']` (in `src/core/conditions.ts`) gains optional third arg `meta?: { at?: string; label?: string }` and returns `Promise<{ code: number; output: string; logStream?: string }>`
  - `Executor['command']` (in `src/core/run.ts`, overriding `Effects['command']`) accepts `meta?: { at?: string; label?: string; emit?: (e: RunEvent) => void }` so `run.ts` injects `emit` inside `effectsFor`

- [ ] **Step 1: Write failing unit tests in `src/core/failures.test.ts`**

```ts
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  classifyCommandFailure,
  classifyContractFailure,
  classifyHostFailure,
  formatFailureForCopy,
} from './failures.ts'

test('classifyHostFailure detects ENOENT as harness-not-found', () => {
  const f = classifyHostFailure({
    ended: 'error',
    error: 'spawn agy ENOENT',
    harness: 'agy',
    at: 'diagnose',
    attempt: 1,
  })
  assert.equal(f.code, 'harness-not-found')
  assert.equal(f.source, 'inner-harness')
  assert.match(f.summary, /agy/)
  assert.match(f.hint ?? '', /PATH/)
})

test('classifyHostFailure detects auth and rate-limit errors from stderr or error text', () => {
  const auth = classifyHostFailure({
    ended: 'error',
    error: 'Not logged in · Please run /login',
    stderr: '401 Unauthorized',
    harness: 'claude',
    at: 'build',
    attempt: 2,
    logStream: 'stderr--build--2',
  })
  assert.equal(auth.code, 'harness-auth')
  assert.equal(auth.source, 'inner-harness')
  assert.equal(auth.logStream, 'stderr--build--2')

  const rate = classifyHostFailure({
    ended: 'error',
    error: 'HTTP 429 rate limit exceeded',
    harness: 'agy',
    at: 'build',
    attempt: 1,
  })
  assert.equal(rate.code, 'harness-rate-limit')
})

test('classifyHostFailure maps budget, cancelled, and generic crashes', () => {
  assert.equal(
    classifyHostFailure({ ended: 'max_turns', harness: 'claude', at: 's', attempt: 1 }).code,
    'harness-budget',
  )
  assert.equal(
    classifyHostFailure({ ended: 'timeout', harness: 'agy', at: 's', attempt: 1 }).code,
    'harness-budget',
  )
  assert.equal(
    classifyHostFailure({ ended: 'cancelled', harness: 'claude', at: 's', attempt: 1 }).code,
    'harness-cancelled',
  )
  const crash = classifyHostFailure({
    ended: 'error',
    exitCode: 137,
    stderr: 'line1\nKilled: 9',
    harness: 'agy',
    at: 's',
    attempt: 1,
  })
  assert.equal(crash.code, 'harness-crash')
  assert.equal(crash.exitCode, 137)
  assert.match(crash.stderrTail ?? '', /Killed: 9/)
})

test('classifyContractFailure separates missing role, missing result, invalid result, and blocked', () => {
  assert.equal(
    classifyContractFailure({ reason: 'role "x" was not snapshotted', at: 's', missingRole: true }).code,
    'role-missing',
  )
  assert.equal(
    classifyContractFailure({ reason: 'the agent wrote no result.json', at: 's', attempt: 1 }).code,
    'result-missing',
  )
  assert.equal(
    classifyContractFailure({ reason: 'result.json outputs lacks summary', at: 's', attempt: 1 }).code,
    'result-invalid',
  )
  assert.equal(
    classifyContractFailure({ reason: 'reported blocked: waiting on key', at: 's', attempt: 1, blocked: true }).code,
    'agent-blocked',
  )
})

test('classifyCommandFailure captures exit code and output tail', () => {
  const output = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`).join('\n')
  const f = classifyCommandFailure({ label: 'offline tests', code: 1, output, at: 'fix', logStream: 'cmd--1' })
  assert.equal(f.code, 'command-failed')
  assert.equal(f.source, 'command')
  assert.equal(f.exitCode, 1)
  assert.ok(f.rawError.includes('line 60'))
  assert.ok(!f.rawError.includes('line 1\n'))
})

test('formatFailureForCopy outputs structured clipboard diagnostic block', () => {
  const text = formatFailureForCopy(
    {
      code: 'harness-crash',
      source: 'inner-harness',
      summary: 'agy exited with code 1',
      rawError: 'fatal: unexpected EOF',
      hint: 'Check stderr.log for stack trace.',
      at: 'diagnose',
      attempt: 1,
      harness: 'agy',
      exitCode: 1,
      stderrTail: 'Traceback: boom',
      logStream: 'stderr--diagnose--1',
    },
    { runId: '2026-12-07-abc', runDir: '/tmp/run' },
  )
  assert.match(text, /Failure: harness-crash \(inner-harness\)/)
  assert.match(text, /Step: diagnose \(attempt 1\)/)
  assert.match(text, /Harness: agy/)
  assert.match(text, /fatal: unexpected EOF/)
  assert.match(text, /Traceback: boom/)
  assert.match(text, /Run: 2026-12-07-abc/)
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test src/core/failures.test.ts`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `./failures.ts`.

- [ ] **Step 3: Implement `src/core/failures.ts`**

```ts
// Pure failure taxonomy and classifiers shared by the runner, CLI, API, and GUI.
// No Node I/O imports: runs identically in browser and Node 26.

export const FAILURE_CODES = [
  'startup-failed',
  'runner-crash',
  'role-missing',
  'pin-changed',
  'limit-reached',
  'harness-not-found',
  'harness-auth',
  'harness-rate-limit',
  'harness-budget',
  'harness-crash',
  'harness-cancelled',
  'result-missing',
  'result-invalid',
  'agent-blocked',
  'command-failed',
] as const

export type FailureCode = (typeof FAILURE_CODES)[number]

export const FAILURE_SOURCES = [
  'outer-harness',
  'inner-harness',
  'agent-contract',
  'command',
  'guardrail',
] as const

export type FailureSource = (typeof FAILURE_SOURCES)[number]
export type SystemLevel = 'info' | 'warn' | 'error'

export type FailureInfo = {
  code: FailureCode
  source: FailureSource
  summary: string
  rawError: string
  hint?: string
  at?: string
  attempt?: number
  harness?: string
  exitCode?: number | null
  stderrTail?: string
  logStream?: string
}

const MAX_TAIL_LINES = 40
const MAX_TAIL_CHARS = 4000

export function tailText(text: string | undefined, lines = MAX_TAIL_LINES, maxChars = MAX_TAIL_CHARS): string | undefined {
  if (!text) return undefined
  const trimmed = text.trim()
  if (!trimmed) return undefined
  const sliced = trimmed.split('\n').slice(-lines).join('\n')
  return sliced.length > maxChars ? sliced.slice(-maxChars) : sliced
}

const AUTH_RE = /not logged in|please run \/login|unauthenticated|unauthorized|invalid api key|authentication failed|401\b/i
const RATE_RE = /rate[- ]?limit|too many requests|quota exceeded|resource_exhausted|429\b/i
const ENOENT_RE = /\bENOENT\b|command not found|not found/i

const BUDGET_LABEL: Record<string, string> = {
  max_turns: 'turn budget',
  max_budget: 'dollar budget',
  timeout: 'minute budget',
}

export function classifyHostFailure(o: {
  ended: string
  error?: string
  stderr?: string
  exitCode?: number | null
  harness: string
  at: string
  attempt: number
  logStream?: string
}): FailureInfo {
  const stderrTail = tailText(o.stderr)
  const combined = `${o.error ?? ''}\n${stderrTail ?? ''}`.trim()
  const rawError = o.error?.trim() || stderrTail || `${o.harness} ended with ${o.ended}`
  const base = {
    source: 'inner-harness' as const,
    at: o.at,
    attempt: o.attempt,
    harness: o.harness,
    ...(o.exitCode !== undefined ? { exitCode: o.exitCode } : {}),
    ...(stderrTail ? { stderrTail } : {}),
    ...(o.logStream ? { logStream: o.logStream } : {}),
  }

  if (o.ended === 'cancelled') {
    return { ...base, code: 'harness-cancelled', summary: `${o.harness} session was cancelled`, rawError }
  }
  if (o.ended in BUDGET_LABEL) {
    const which = BUDGET_LABEL[o.ended]!
    return {
      ...base,
      code: 'harness-budget',
      summary: `${o.harness} hit its ${which} on ${o.at}`,
      rawError,
      hint: `Raise budget.${o.ended === 'max_turns' ? 'turns' : o.ended === 'max_budget' ? 'usd' : 'minutes'} on step "${o.at}" or narrow its prompt.`,
    }
  }
  if (ENOENT_RE.test(combined) && (!o.exitCode || o.exitCode === 127)) {
    return {
      ...base,
      code: 'harness-not-found',
      summary: `Inner harness "${o.harness}" could not be launched`,
      rawError,
      hint: `Ensure "${o.harness}" is installed and on PATH, or pass --${o.harness}-bin.`,
    }
  }
  if (AUTH_RE.test(combined)) {
    return {
      ...base,
      code: 'harness-auth',
      summary: `Authentication failed for ${o.harness}`,
      rawError,
      hint: `Sign in to "${o.harness}" in your terminal and retry the run.`,
    }
  }
  if (RATE_RE.test(combined)) {
    return {
      ...base,
      code: 'harness-rate-limit',
      summary: `${o.harness} hit a rate or quota limit`,
      rawError,
      hint: 'Wait briefly, switch models, or check provider quota before retrying.',
    }
  }
  return {
    ...base,
    code: 'harness-crash',
    summary: o.exitCode != null ? `${o.harness} exited with code ${o.exitCode}` : `${o.harness} session failed`,
    rawError,
    hint: 'Open the step stderr and transcript in the Logs tab for the full inner-harness output.',
  }
}

export function classifyContractFailure(o: {
  reason: string
  at: string
  attempt?: number
  harness?: string
  blocked?: boolean
  missingRole?: boolean
  logStream?: string
}): FailureInfo {
  const base = {
    at: o.at,
    ...(o.attempt !== undefined ? { attempt: o.attempt } : {}),
    ...(o.harness ? { harness: o.harness } : {}),
    ...(o.logStream ? { logStream: o.logStream } : {}),
    rawError: o.reason,
  }
  if (o.missingRole) {
    return {
      ...base,
      code: 'role-missing',
      source: 'outer-harness',
      summary: `Missing role for step "${o.at}"`,
      hint: 'Create the missing .lattice/roles/<name>.md file or update the step role.',
    }
  }
  if (o.blocked) {
    return {
      ...base,
      code: 'agent-blocked',
      source: 'agent-contract',
      summary: `Agent reported blocked on "${o.at}"`,
      hint: 'Inspect the agent summary and transcript to unblock the step.',
    }
  }
  if (/no result\.json/i.test(o.reason)) {
    return {
      ...base,
      code: 'result-missing',
      source: 'agent-contract',
      summary: `Agent finished "${o.at}" without writing result.json`,
      hint: 'Check budget.turns (>= 6) and the step transcript to see why the agent stopped early.',
    }
  }
  return {
    ...base,
    code: 'result-invalid',
    source: 'agent-contract',
    summary: `Invalid result.json from "${o.at}"`,
    hint: 'Ensure the step prompt lists every required key declared in "out".',
  }
}

export function classifyCommandFailure(o: {
  label: string
  code: number
  output: string
  at?: string
  logStream?: string
}): FailureInfo {
  const rawError = tailText(o.output) ?? `Command exited with code ${o.code} and produced no output.`
  return {
    code: 'command-failed',
    source: 'command',
    summary: `${o.label} failed (exit ${o.code})`,
    rawError,
    exitCode: o.code,
    ...(o.at ? { at: o.at } : {}),
    ...(o.logStream ? { logStream: o.logStream } : {}),
    hint: 'Inspect the command output in the Logs tab.',
  }
}

export function formatFailureForCopy(f: FailureInfo, meta?: { runId?: string; runDir?: string }): string {
  const lines = [
    `Failure: ${f.code} (${f.source})`,
    `Summary: ${f.summary}`,
  ]
  if (f.at) lines.push(`Step: ${f.at}${f.attempt !== undefined ? ` (attempt ${f.attempt})` : ''}`)
  if (f.harness) lines.push(`Harness: ${f.harness}`)
  if (f.exitCode !== undefined && f.exitCode !== null) lines.push(`Exit code: ${f.exitCode}`)
  if (meta?.runId) lines.push(`Run: ${meta.runId}`)
  if (meta?.runDir) lines.push(`Folder: ${meta.runDir}`)
  if (f.logStream) lines.push(`Log stream: ${f.logStream}`)
  if (f.hint) lines.push(`Hint: ${f.hint}`)
  lines.push('', 'Error:', f.rawError)
  if (f.stderrTail && f.stderrTail !== f.rawError) {
    lines.push('', 'Stderr tail:', f.stderrTail)
  }
  return lines.join('\n')
}
```

- [ ] **Step 4: Run `failures.test.ts` to verify it passes**

Run: `node --test src/core/failures.test.ts`
Expected: PASS (5/5 tests pass).

- [ ] **Step 5: Extend `src/core/run.ts` and `src/demo.ts` for `attempt-start`, `system`, `command-log`, and `exit.failure`**

In `src/core/run.ts`:
1. Import `type { FailureCode, FailureInfo, SystemLevel } from './failures.ts'`.
2. Update `Attempt`:
```ts
export type Attempt = {
  n: number; session?: string; usd: number; dir: string; ended: string
  status?: Result['status']; error?: string; failure?: FailureInfo; stderrPath?: string
}
```
3. Update `Executor['step']` signature to add optional `emit?: (e: RunEvent) => void` on `ctx`, and update `RunEvent`:
```ts
export type RunEvent =
  | { type: 'iteration'; loop: string; n: number; item?: string }
  | { type: 'step'; id: string; state: RunState; item?: string }
  | { type: 'attempt-start'; step: string; n: number; dir: string; harness?: string; model?: string; item?: string }
  | { type: 'attempt'; step: string; attempt: Attempt; item?: string }
  | { type: 'command-log'; id: string; label: string; stream: string; exitCode?: number; item?: string }
  | { type: 'system'; level: SystemLevel; message: string; code?: FailureCode; detail?: string; at?: string; item?: string }
  | { type: 'verdict'; at: string; verdict: Verdict; item?: string }
  | { type: 'exit'; at: string; state: EndState; reason: string; failure?: FailureInfo; item?: string }
  | { type: 'route'; at: string; case: string | null; value?: string; item?: string }
  | { type: 'item'; map: string; index: number; of: number; item?: string }
  | { type: 'join'; at: string; join: 'all' | 'any' | 'first' | 'best'; ok: number; of: number; winner?: number; item?: string }
  | { type: 'call'; at: string; run: string; item?: string }
  | { type: 'pinned'; loop: string; files: string[]; missing: string[]; item?: string }
  | { type: 'pin-changed'; loop: string; changed: string[]; item?: string }
  | { type: 'escalation'; at: string; reason: string; to: Escalation['to']; item?: string }
  | { type: 'answer'; at: string; answer: Answer | null; item?: string }
  | { type: 'end'; state: EndState; usd?: number }
```
4. Add `attempt-start`, `command-log`, and `system` to `ITEMED` set at the bottom of `src/core/run.ts`.
5. Add helpers `const failureOf = (e: unknown): FailureInfo | undefined => (e as { failure?: FailureInfo })?.failure` and `const attemptOf = (e: unknown): Attempt | undefined => (e as { attempt?: Attempt })?.attempt`.
6. In `effectsFor`, pass `{ at: at?.id, label: at?.title, emit: (e) => out(sc, e) }` as optional third arg to `exec.command(c, sc.signal, meta)`.
7. In `step(s, sc)`: pass `emit: (e) => out(sc, e)` in `ctx`; in the `catch (e)` block:
```ts
    } catch (e) {
      spend(sc, usdOf(e))
      const failedAttempt = attemptOf(e)
      if (failedAttempt) out(sc, { type: 'attempt', step: s.id, attempt: failedAttempt })
      if (sc.signal?.aborted) { out(sc, { type: 'step', id: s.id, state: 'cancelled' }); return 'cancelled' }
      const failure = failureOf(e)
      const reason = failure?.summary ?? String(e)
      out(sc, { type: 'step', id: s.id, state: 'failed' })
      out(sc, {
        type: 'system',
        level: 'error',
        at: s.id,
        message: reason,
        ...(failure ? { code: failure.code, detail: failure.rawError } : {}),
      })
      out(sc, { type: 'exit', at: s.id, state: 'failed', reason, ...(failure ? { failure } : {}) })
      return 'failed'
    }
```
8. In `src/demo.ts`: add `failures: FailureInfo[]`, `system: { level: SystemLevel; message: string; code?: FailureCode; detail?: string; at?: string }[]`, `runningAttempts: Record<string, { n: number; dir: string; harness?: string; model?: string }>`, and `commandLogs: { id: string; label: string; stream: string; exitCode?: number }[]` to `Live`, initialize them in `fresh()`, and handle `attempt-start`, `system`, `command-log`, and `exit.failure` in `reduce()`.

- [ ] **Step 6: Run core tests & typecheck**

Run: `node --test src/core/failures.test.ts src/core/core.test.ts && npx tsc -b`
Expected: PASS, 0 TypeScript errors.

- [ ] **Step 7: Commit**

```bash
git add src/core/failures.ts src/core/failures.test.ts src/core/run.ts src/demo.ts
git commit -m "feat(core): add failure taxonomy, classifiers, and system/attempt-start run events"
```

---

### Task 2: Live `stderr.log` Capture on Inner Harnesses & Streaming Command Logs

**Files:**
- Modify: `src/node/run-folder.ts:1-62`
- Modify: `src/node/host-claude.ts:13-35,78-132`
- Modify: `src/node/host-agy.ts:38-96`
- Modify: `src/core/conditions.ts:12-20,51-57`
- Modify: `src/node/executor.ts:17-28,123-224,260-335`
- Test: `src/node/host-claude.test.ts`, `src/node/host-agy.test.ts`, `src/node/executor.test.ts`, `src/node/run-folder.test.ts`

**Interfaces:**
- Consumes: `classifyHostFailure`, `classifyContractFailure`, `classifyCommandFailure` from `src/core/failures.ts`
- Produces in `src/node/run-folder.ts`:
  - `RunFolder` gains `harnessLog: string`, `appendHarnessLog: (line: string) => void`, `commandLog: (id: string, n: number) => { stream: string; file: string }`
- Produces in `src/node/host-claude.ts`:
  - `SessionSpec` gains `stderrFile?: string; onOutput?: (stream: 'stdout' | 'stderr', chunk: string) => void`
  - `SessionOutcome` gains `exitCode?: number | null; stderr?: string`
- Produces in `src/node/executor.ts`:
  - `ExecutorDeps` gains `onStream?: (e: { stream: string; label: string; kind: 'stdout' | 'stderr' | 'command'; chunk: string }) => void`

- [ ] **Step 1: Write failing tests for `stderr.log` persistence, 32 KB stderr cap, `attempt-start`, and streaming command logs**

Add to `src/node/host-claude.test.ts`:
```ts
test('claude pipes stderr live to stderrFile and populates exitCode and stderr tail', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lattice-claude-err-'))
  const bin = path.join(dir, 'fail-claude.mjs')
  writeFileSync(bin, '#!/usr/bin/env node\nprocess.stderr.write("401 Unauthorized: bad token\\n"); process.exit(2)\n')
  chmodSync(bin, 0o755)
  const stderrFile = path.join(dir, 'stderr.log')
  const chunks: string[] = []
  const out = await start({
    cwd: dir, prompt: 'hi', instructionsFile: path.join(dir, 'i.md'), settings: 'safe',
    transcript: path.join(dir, 'transcript.jsonl'), stderrFile, bin,
    onOutput: (s, c) => { if (s === 'stderr') chunks.push(c) },
  })
  assert.equal(out.ended, 'error')
  assert.equal(out.exitCode, 2)
  assert.match(out.stderr ?? '', /401 Unauthorized/)
  assert.match(readFileSync(stderrFile, 'utf8'), /401 Unauthorized/)
  assert.match(chunks.join(''), /401 Unauthorized/)
})
```

Add to `src/node/host-agy.test.ts`:
```ts
test('agy pipes stderr live to stderrFile and reports ENOENT cleanly', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lattice-agy-err-'))
  const stderrFile = path.join(dir, 'stderr.log')
  const out = await start({
    cwd: dir, prompt: 'hi', instructionsFile: path.join(dir, 'i.md'), settings: 'isolated',
    transcript: path.join(dir, 'transcript.jsonl'), stderrFile, bin: '/nonexistent/agy-bin',
  })
  assert.equal(out.ended, 'error')
  assert.match(out.error ?? '', /ENOENT/)
})
```

Add to `src/node/executor.test.ts`:
```ts
test('executor emits attempt-start before host finishes, classifies inner-harness failure, and writes failure to manifest', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lattice-exec-fail-'))
  mkdirSync(path.join(dir, '.lattice', 'roles'), { recursive: true })
  writeFileSync(path.join(dir, '.lattice', 'roles', 'builder.md'), 'Be careful.\n')
  const routine: Routine = {
    name: 'fail-test',
    trigger: { kind: 'manual' },
    blocks: [{ kind: 'step', id: 'work', out: ['done'], run: { kind: 'agent', role: 'builder', prompt: 'Go.' } }],
  }
  const folder = createRun(path.join(dir, '.lattice', 'runs'), routine)
  const events: RunEvent[] = []
  let sawStartWhileRunning = false
  const host: Host = {
    start: async (spec) => {
      sawStartWhileRunning = events.some((e) => e.type === 'attempt-start' && e.step === 'work')
      if (spec.stderrFile) writeFileSync(spec.stderrFile, '401 Unauthorized\n')
      return { session: '', ended: 'error', usd: 0.01, turns: 0, exitCode: 1, stderr: '401 Unauthorized', error: '401 Unauthorized' }
    },
    resume: async () => { throw new Error('unused') },
  }
  const exec = createExecutor({ repo: dir, run: folder, routine, host, harness: 'agy', judgeUsd: 0.25, ask: async () => false })
  const res = await run(routine, exec, (e) => { events.push(e); folder.append(e) })
  assert.equal(res.state, 'failed')
  assert.equal(sawStartWhileRunning, true)
  const failedAttempt = events.find((e) => e.type === 'attempt' && e.step === 'work')
  assert.ok(failedAttempt && failedAttempt.type === 'attempt')
  assert.equal(failedAttempt.attempt.failure?.code, 'harness-auth')
  const exitEv = events.find((e) => e.type === 'exit')
  assert.ok(exitEv && exitEv.type === 'exit')
  assert.equal(exitEv.failure?.code, 'harness-auth')
  const manifest = JSON.parse(readFileSync(path.join(folder.dir, 'work', '1', 'manifest.json'), 'utf8'))
  assert.equal(manifest.failure.code, 'harness-auth')
})

test('executor streams command output to commands/*.log and includes tail in failing tests verdict', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lattice-exec-cmd-'))
  const routine: Routine = {
    name: 'cmd-test',
    trigger: { kind: 'manual' },
    blocks: [{
      kind: 'loop', id: 'fix',
      until: { kind: 'tests', command: 'echo "FAIL: expected 2 got 3"; exit 1', label: 'unit tests' },
      limits: { iterations: 1 },
      body: [{ kind: 'step', id: 'noop', run: { kind: 'command', command: 'echo ran' } }],
    }],
  }
  const folder = createRun(path.join(dir, '.lattice', 'runs'), routine)
  const events: RunEvent[] = []
  const host: Host = { start: async () => { throw new Error('unused') }, resume: async () => { throw new Error('unused') } }
  const exec = createExecutor({ repo: dir, run: folder, routine, host, judgeUsd: 0.25, ask: async () => false })
  const res = await run(routine, exec, (e) => { events.push(e); folder.append(e) })
  assert.equal(res.state, 'limit')
  const cmdFiles = readdirSync(path.join(folder.dir, 'commands'))
  assert.ok(cmdFiles.length >= 2)
  const combined = cmdFiles.map((f) => readFileSync(path.join(folder.dir, 'commands', f), 'utf8')).join('\n')
  assert.match(combined, /FAIL: expected 2 got 3/)
  const v = events.find((e) => e.type === 'verdict' && e.at === 'fix')
  assert.ok(v && v.type === 'verdict')
  assert.match(v.verdict.detail, /FAIL: expected 2 got 3/)
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node --test src/node/host-claude.test.ts src/node/host-agy.test.ts src/node/executor.test.ts`
Expected: FAIL (`stderrFile` ignored, `exitCode` missing, `commands/` not created).

- [ ] **Step 3: Update `src/node/run-folder.ts`**

Add `harnessLog`, `appendHarnessLog`, and `commandLog`:
```ts
export type RunFolder = {
  id: string
  dir: string
  harnessLog: string
  append: (e: RunEvent) => void
  appendHarnessLog: (line: string) => void
  attemptDir: (step: string, n: number) => string
  commandLog: (id: string, n: number) => { stream: string; file: string }
}
```
Implementation in `createRun`:
```ts
  const harnessLog = path.join(dir, 'harness.log')
  const appendHarnessLog = (line: string) => {
    appendFileSync(harnessLog, line.endsWith('\n') ? line : line + '\n')
  }
  const commandLog = (rawId: string, n: number) => {
    const slug = rawId.replace(/[^A-Za-z0-9_.-]+/g, '-').replace(/^-+|-+$/g, '') || 'cmd'
    const name = `${n}-${slug}`
    const cdir = path.join(dir, 'commands')
    mkdirSync(cdir, { recursive: true })
    return { stream: `cmd--${name}`, file: path.join(cdir, `${name}.log`) }
  }
```

- [ ] **Step 4: Update `src/node/host-claude.ts` and `src/node/host-agy.ts` (plus `host-pi.ts` if merged)**

In `src/node/host-claude.ts`:
- Add `stderrFile?: string; onOutput?: (stream: 'stdout' | 'stderr', chunk: string) => void` to `SessionSpec`.
- Add `exitCode?: number | null; stderr?: string` to `SessionOutcome`.
- Add `const MAX_STDERR = 32_768` and `const appendCapped = (cur: string, chunk: string) => { const next = cur + chunk; return next.length > MAX_STDERR ? next.slice(-MAX_STDERR) : next }`.
- Pipe `child.stderr` live to `stderrStream = spec.stderrFile ? createWriteStream(spec.stderrFile) : undefined`, attach `child.stdout.on('data', (d) => spec.onOutput?.('stdout', String(d)))`, `child.stderr.on('data', (d) => { const s = String(d); stderr = appendCapped(stderr, s); stderrStream?.write(s); spec.onOutput?.('stderr', s) })`.
- On `child.on('error')` and `child.on('close')`: close `stderrStream` (`stderrStream?.end(); await finished(stderrStream).catch(() => {})`), set `out.exitCode = code`, `out.stderr = stderr.trim() || undefined`.
- Apply the exact same `stderrFile`, `onOutput`, `MAX_STDERR`, `exitCode`, and `stderr` plumbing in `src/node/host-agy.ts` (and `src/node/host-pi.ts` if present).

- [ ] **Step 5: Update `src/core/conditions.ts` and `src/node/executor.ts`**

In `src/core/conditions.ts`:
- Update `Effects['command']`: `command: (command: string, signal?: AbortSignal, meta?: { at?: string; label?: string }) => Promise<{ code: number; output: string; logStream?: string }>`
- In `decide` for `case 'tests'`:
```ts
    case 'tests': {
      const label = describe(c)
      const r = await ctx.effects.command(c.command, undefined, { label })
      if (r.code === 0) return { pass: true, authority: 'deterministic', detail: `${label} passed` }
      const tail = r.output.trim().split('\n').slice(-12).join('\n').slice(-800)
      const detail = tail ? `${label} failed (exit ${r.code}):\n${tail}` : `${label} failed (exit ${r.code})`
      return { pass: false, authority: 'deterministic', detail }
    }
```

In `src/node/executor.ts`:
- Replace `exec` with streaming `spawn('sh', ['-c', `(${cmd}) 2>&1`], { cwd: d.repo, detached: process.platform !== 'win32' })`:
  - Increment `cmdSeq++`, allocate `{ stream, file } = d.run.commandLog(meta?.label ?? meta?.at ?? 'cmd', cmdSeq)`.
  - Emit `{ type: 'command-log', id: meta?.at ?? stream, label: meta?.label ?? cmd, stream }` via `meta?.emit`.
  - Stream every stdout chunk to `createWriteStream(file)`, `d.onStream?.({ stream, label: meta?.label ?? cmd, kind: 'command', chunk })`, and a 128 KB rolling tail buffer `output`.
  - On `signal` abort, send `SIGTERM` to `-child.pid` (fallback `child.pid`).
  - On close, emit `{ type: 'command-log', id: meta?.at ?? stream, label: meta?.label ?? cmd, stream, exitCode: code }` and resolve `{ code, output, logStream: stream }`.
- In `agent()`:
  - Emit `{ type: 'attempt-start', step: s.id, n, dir: path.relative(d.run.dir, dir), harness, ...(a.model ? { model: a.model } : {}) }` via `ctx.emit` BEFORE `d.host.start`/`resume`.
  - Pass `stderrFile: path.join(dir, 'stderr.log')` and `onOutput` forwarding to `d.onStream`.
  - When failing (missing role, `out.ended !== 'success'`, `readResult` error, or `status === 'blocked'`):
    - Build `failure` via `classifyHostFailure` or `classifyContractFailure` with `logStream: `stderr--${s.id}--${n}`` (or `agent--${s.id}--${n}`).
    - Write `error: failure.rawError, failure` into `manifest.json`.
    - Build failed `attempt: Attempt = { n, session: out.session || undefined, usd: out.usd, dir: path.relative(d.run.dir, dir), ended: out.ended, error: failure.summary, failure, stderrPath: rel('stderr.log') }`.
    - Throw `Object.assign(new Error(failure.summary), { usd: spent, failure, attempt })`.
- In `judge()`: also pass `stderrFile: path.join(dir, 'stderr.log')` and persist `error: out.error` in judge `manifest.json` on failure.

- [ ] **Step 6: Run tests & typecheck**

Run: `node --test src/node/run-folder.test.ts src/node/host-claude.test.ts src/node/host-agy.test.ts src/node/executor.test.ts src/core/core.test.ts && npx tsc -b`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/core/conditions.ts src/node/run-folder.ts src/node/host-claude.ts src/node/host-agy.ts src/node/executor.ts src/node/host-claude.test.ts src/node/host-agy.test.ts src/node/executor.test.ts
git commit -m "feat(runtime): persist inner-harness stderr, stream command logs, and classify step failures"
```

---

### Task 3: Pure Log Formatter, CLI `--verbose` Streaming, `harness.log`, and Crash Handling

**Files:**
- Create: `src/core/log-format.ts`
- Create: `src/core/log-format.test.ts`
- Modify: `src/node/cli.ts:29-46,160-180,450-516`
- Modify: `src/node/launch.ts:14-53`
- Test: `src/core/log-format.test.ts`, `src/node/cli.test.ts`, `src/node/launch.test.ts`

**Interfaces:**
- Consumes: `RunEvent` from `src/core/run.ts`, `formatFailureForCopy` from `src/core/failures.ts`
- Produces in `src/core/log-format.ts`:
  - `export type FormattedLine = { kind: 'text' | 'tool' | 'result' | 'error' | 'system' | 'raw'; text: string }`
  - `export function formatTranscriptLine(rawLine: string): FormattedLine | null`
  - `export function formatRunEventLine(entry: { at: string; event: RunEvent }): { level: 'info' | 'warn' | 'error'; text: string }`

- [ ] **Step 1: Write failing tests in `src/core/log-format.test.ts`**

```ts
import assert from 'node:assert/strict'
import test from 'node:test'
import { formatRunEventLine, formatTranscriptLine } from './log-format.ts'

test('formatTranscriptLine formats claude, agy, pi, and raw lines', () => {
  // Claude assistant tool_use & text
  assert.deepEqual(
    formatTranscriptLine(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: 'src/a.ts' } }] } })),
    { kind: 'tool', text: 'tool Read {"file_path":"src/a.ts"}' },
  )
  // Claude result error
  const claudeErr = formatTranscriptLine(JSON.stringify({ type: 'result', is_error: true, result: 'Not logged in' }))
  assert.equal(claudeErr?.kind, 'error')
  assert.match(claudeErr?.text ?? '', /Not logged in/)
  // agy result
  const agyRes = formatTranscriptLine(JSON.stringify({ event: 'result', result: { status: 'ERROR', error: 'quota exceeded' } }))
  assert.equal(agyRes?.kind, 'error')
  assert.match(agyRes?.text ?? '', /quota exceeded/)
  // pi assistant message_end
  const piMsg = formatTranscriptLine(JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'Fixed test.' }] } }))
  assert.deepEqual(piMsg, { kind: 'text', text: 'Fixed test.' })
  // Non-JSON raw stderr/plain line
  assert.deepEqual(formatTranscriptLine('plain stderr error'), { kind: 'raw', text: 'plain stderr error' })
})

test('formatRunEventLine formats system, attempt-start, verdict, and failed exit events', () => {
  const start = formatRunEventLine({
    at: '2026-12-07T17:29:19.000Z',
    event: { type: 'attempt-start', step: 'diagnose', n: 1, dir: 'diagnose/1', harness: 'agy', model: 'gemini' },
  })
  assert.equal(start.level, 'info')
  assert.match(start.text, /diagnose #1/)
  assert.match(start.text, /agy/)

  const fail = formatRunEventLine({
    at: '2026-12-07T17:29:22.000Z',
    event: {
      type: 'exit', at: 'diagnose', state: 'failed', reason: 'Auth failed',
      failure: { code: 'harness-auth', source: 'inner-harness', summary: 'Authentication failed for agy', rawError: '401' },
    },
  })
  assert.equal(fail.level, 'error')
  assert.match(fail.text, /harness-auth/)
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test src/core/log-format.test.ts`
Expected: FAIL with `ERR_MODULE_NOT_FOUND`.

- [ ] **Step 3: Implement `src/core/log-format.ts`**

```ts
// Pure formatters for inner-harness transcripts (Claude, agy, pi) and outer-harness RunEvents.
// Shared by CLI verbose output and the GUI Logs tab (zero Node imports).
import type { RunEvent } from './run.ts'

export type FormattedLine = {
  kind: 'text' | 'tool' | 'result' | 'error' | 'system' | 'raw'
  text: string
}

const shortJson = (v: unknown, max = 140): string => {
  const s = typeof v === 'string' ? v : JSON.stringify(v)
  return s && s.length > max ? `${s.slice(0, max - 1)}…` : (s ?? '')
}

function contentSummary(content: unknown): FormattedLine | null {
  if (typeof content === 'string') return content.trim() ? { kind: 'text', text: content.trim() } : null
  if (!Array.isArray(content)) return null
  const parts: FormattedLine[] = []
  for (const b of content) {
    if (!b || typeof b !== 'object') continue
    const block = b as Record<string, unknown>
    if (block.type === 'tool_use' && typeof block.name === 'string') {
      parts.push({ kind: 'tool', text: `tool ${block.name} ${shortJson(block.input ?? {})}` })
    } else if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
      parts.push({ kind: 'text', text: block.text.trim() })
    }
  }
  if (!parts.length) return null
  const hasTool = parts.some((p) => p.kind === 'tool')
  return { kind: hasTool ? 'tool' : 'text', text: parts.map((p) => p.text).join(' | ') }
}

export function formatTranscriptLine(rawLine: string): FormattedLine | null {
  const trimmed = rawLine.trim()
  if (!trimmed) return null
  let m: Record<string, unknown>
  try {
    const parsed = JSON.parse(trimmed)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { kind: 'raw', text: trimmed }
    m = parsed as Record<string, unknown>
  } catch {
    return { kind: 'raw', text: trimmed }
  }

  // Claude Code stream-json
  if (m.type === 'system' && m.subtype === 'init') {
    return { kind: 'system', text: `init model=${String(m.model ?? 'default')} permission=${String(m.permissionMode ?? '')}` }
  }
  if (m.type === 'assistant' && m.message && typeof m.message === 'object') {
    return contentSummary((m.message as Record<string, unknown>).content)
  }
  if (m.type === 'result') {
    const isErr = Boolean(m.is_error) || (typeof m.subtype === 'string' && m.subtype !== 'success')
    const msg = typeof m.result === 'string' ? m.result : Array.isArray(m.errors) ? m.errors.join('; ') : String(m.subtype ?? 'done')
    return { kind: isErr ? 'error' : 'result', text: `result (${String(m.subtype ?? 'done')}): ${shortJson(msg, 240)}` }
  }

  // agy stream-json
  if (m.event === 'init' && m.init && typeof m.init === 'object') {
    const init = m.init as Record<string, unknown>
    return { kind: 'system', text: `init agy model=${String(init.model ?? 'default')}` }
  }
  if (m.event === 'tool_use') {
    return { kind: 'tool', text: `tool ${String(m.tool ?? m.name ?? 'call')} ${shortJson(m.input ?? m.args ?? {})}` }
  }
  if (m.event === 'message' && typeof m.text === 'string' && m.text.trim()) {
    return { kind: 'text', text: m.text.trim() }
  }
  if (m.event === 'error') {
    return { kind: 'error', text: `error: ${shortJson(m.error ?? m.message ?? m, 240)}` }
  }
  if (m.event === 'result' && m.result && typeof m.result === 'object') {
    const r = m.result as Record<string, unknown>
    const ok = r.status === 'SUCCESS'
    return { kind: ok ? 'result' : 'error', text: `result (${String(r.status ?? 'unknown')}): ${shortJson(r.error ?? r.response ?? '', 240)}` }
  }

  // pi --mode json
  if (m.type === 'session') return { kind: 'system', text: `session pi id=${String(m.id ?? '')}` }
  if (m.type === 'tool_execution_start') return { kind: 'tool', text: `tool ${String(m.toolName ?? 'call')} ${shortJson(m.args ?? {})}` }
  if (m.type === 'message_end' && m.message && typeof m.message === 'object') {
    const msg = m.message as Record<string, unknown>
    if (msg.role === 'assistant') {
      if (typeof msg.errorMessage === 'string' && msg.errorMessage) return { kind: 'error', text: msg.errorMessage }
      return contentSummary(msg.content)
    }
  }
  if (m.type === 'agent_end') return { kind: 'result', text: 'agent finished' }

  return null
}

const hhmmss = (iso: string) => {
  const m = /T(\d{2}:\d{2}:\d{2})/.exec(iso)
  return m ? m[1]! : iso
}

export function formatRunEventLine(entry: { at: string; event: RunEvent }): { level: 'info' | 'warn' | 'error'; text: string } {
  const t = `[${hhmmss(entry.at)}]`
  const e = entry.event
  const tag = 'item' in e && e.item ? ` (${e.item})` : ''
  switch (e.type) {
    case 'step':
      return { level: e.state === 'failed' ? 'error' : 'info', text: `${t} step ${e.id}${tag} → ${e.state}` }
    case 'attempt-start':
      return { level: 'info', text: `${t} start ${e.step} #${e.n}${tag}${e.harness ? ` [${e.harness}${e.model ? `/${e.model}` : ''}]` : ''}` }
    case 'attempt':
      return {
        level: e.attempt.failure ? 'error' : 'info',
        text: `${t} attempt ${e.step} #${e.attempt.n}${tag} ended=${e.attempt.ended} ($${e.attempt.usd.toFixed(4)})${e.attempt.failure ? ` [${e.attempt.failure.code}] ${e.attempt.failure.summary}` : ''}`,
      }
    case 'command-log':
      return {
        level: e.exitCode !== undefined && e.exitCode !== 0 ? 'warn' : 'info',
        text: `${t} cmd ${e.label}${tag} stream=${e.stream}${e.exitCode !== undefined ? ` exit=${e.exitCode}` : ' started'}`,
      }
    case 'system':
      return { level: e.level, text: `${t} ${e.level.toUpperCase()}${e.code ? ` [${e.code}]` : ''}${e.at ? ` (${e.at})` : ''}: ${e.message}` }
    case 'iteration':
      return { level: 'info', text: `${t} loop ${e.loop}${tag} iteration #${e.n}` }
    case 'verdict':
      return { level: e.verdict.pass ? 'info' : 'warn', text: `${t} verdict ${e.at}${tag} ${e.verdict.pass ? 'PASS' : 'FAIL'}: ${e.verdict.detail.split('\n')[0]}` }
    case 'pinned':
      return { level: e.missing.length ? 'warn' : 'info', text: `${t} pin ${e.loop}: ${e.files.length} files${e.missing.length ? ` (${e.missing.length} missing)` : ''}` }
    case 'pin-changed':
      return { level: 'error', text: `${t} PIN CHANGED in ${e.loop}: ${e.changed.join(', ')}` }
    case 'escalation':
      return { level: 'warn', text: `${t} escalation at ${e.at}${tag}: ${e.reason}` }
    case 'answer':
      return { level: 'info', text: `${t} answer at ${e.at}${tag}: ${e.answer ? `${e.answer.decision} (${e.answer.by})` : 'unanswered'}` }
    case 'route':
      return { level: 'info', text: `${t} branch ${e.at}${tag} → ${e.case ?? 'none'}` }
    case 'item':
      return { level: 'info', text: `${t} map ${e.map} item ${e.index + 1}/${e.of}` }
    case 'join':
      return { level: 'info', text: `${t} join ${e.at} (${e.join}): ${e.ok}/${e.of} ok` }
    case 'call':
      return { level: 'info', text: `${t} call ${e.at} → child run ${e.run}` }
    case 'exit':
      return {
        level: e.state === 'failed' ? 'error' : e.state === 'limit' ? 'warn' : 'info',
        text: `${t} exit ${e.at}${tag} state=${e.state}${e.failure ? ` [${e.failure.code}]` : ''}: ${e.reason}`,
      }
    case 'end':
      return { level: e.state === 'failed' ? 'error' : 'info', text: `${t} run ended: ${e.state}${e.usd !== undefined ? ` ($${e.usd.toFixed(4)})` : ''}` }
  }
}
```

- [ ] **Step 4: Wire `harness.log`, `--verbose` (`-v`), and graceful crash logging in `src/node/cli.ts` and `src/node/launch.ts`**

In `src/node/cli.ts`:
1. Add `'verbose': { type: 'boolean', short: 'v' }` to `parseArgs` options for `graph run`; update `USAGE`.
2. In `emit(e)`:
   - Always format via `formatRunEventLine({ at: new Date().toISOString(), event: e })` and append to `folder.appendHarnessLog(...)`.
   - When `!json`: print formatted line live to `process.stdout` (errors to `process.stderr`); if `e.type === 'exit' && e.failure`, also print `formatFailureForCopy(e.failure, { runId: folder.id, runDir: folder.dir })`!
3. Pass `onStream` to `createExecutor`:
   - When `verbose && !json`: split incoming chunks on `\n`, format agent stdout through `formatTranscriptLine`, and print `[${streamLabel}] ${line}` live!
4. In the `catch (e)` block of `cmdRun`:
   - Build a `FailureInfo` (`code: 'runner-crash', source: 'outer-harness', summary: 'Outer harness crashed', rawError: (e as Error).stack || String(e)`).
   - Append `system` (error), `exit` (failed + `failure`), and `end` (failed) to `folder.append(...)` and `folder.appendHarnessLog(...)` before returning `1`, so the GUI immediately shows the crash banner instead of a stuck `stopped` run!

In `src/node/launch.ts`:
- Increase `tail` from last 5 lines to last 20 lines so GUI startup errors preserve the full error message for copying.

- [ ] **Step 5: Run tests & typecheck**

Run: `node --test src/core/log-format.test.ts src/node/cli.test.ts src/node/launch.test.ts && npx tsc -b`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/core/log-format.ts src/core/log-format.test.ts src/node/cli.ts src/node/launch.ts src/node/cli.test.ts
git commit -m "feat(cli): stream verbose run logs, persist harness.log, and log runner crashes"
```

---

### Task 4: Safe Log Discovery & Byte-Offset Tail HTTP API

**Files:**
- Modify: `src/api-types.ts:1-31`
- Create: `src/node/logs.ts`
- Create: `src/node/logs.test.ts`
- Modify: `src/node/projects.ts:222-242`
- Modify: `src/node/api.ts:143-165`
- Modify: `src/shell/client.ts:25-86`
- Test: `src/node/logs.test.ts`, `src/node/api.test.ts`, `src/shell/client.test.ts`

**Interfaces:**
- Produces in `src/api-types.ts`:
  - `export type LogStreamKind = 'harness' | 'agent' | 'stderr' | 'command' | 'judge'`
  - `export type LogStream = { id: string; label: string; kind: LogStreamKind; step?: string; attempt?: number; size: number; live: boolean; error?: boolean }`
  - `export type LogChunk = { id: string; offset: number; nextOffset: number; size: number; text: string; truncated: boolean }`
  - `RunSummary` gains optional `failure?: FailureInfo`
- Produces in `src/node/logs.ts`:
  - `export function listLogStreams(runDir: string, runLive: boolean): LogStream[]`
  - `export function readLogChunk(runDir: string, streamId: string, opts?: { offset?: number; maxBytes?: number }): LogChunk | null`
- Produces in `src/shell/client.ts`:
  - `api.logs(p: string, run: string): Promise<LogStream[]>`
  - `api.logChunk(p: string, run: string, stream: string, offset?: number): Promise<LogChunk>`
  - `Route` gains optional `tab?: 'canvas' | 'logs'; stream?: string`

- [ ] **Step 1: Write failing tests in `src/node/logs.test.ts` and `src/node/api.test.ts`**

Create `src/node/logs.test.ts`:
```ts
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { listLogStreams, readLogChunk } from './logs.ts'

test('listLogStreams discovers harness, active agent transcript/stderr, commands, and judges', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lattice-logs-'))
  writeFileSync(path.join(dir, 'harness.log'), '[12:00:00] start\n')
  mkdirSync(path.join(dir, 'diagnose', '1'), { recursive: true })
  writeFileSync(path.join(dir, 'diagnose', '1', 'transcript.jsonl'), '{"type":"assistant"}\n')
  writeFileSync(path.join(dir, 'diagnose', '1', 'stderr.log'), 'warn: slow\n')
  mkdirSync(path.join(dir, 'commands'), { recursive: true })
  writeFileSync(path.join(dir, 'commands', '1-tests.log'), 'ok\n')

  const streams = listLogStreams(dir, true)
  const ids = streams.map((s) => s.id)
  assert.ok(ids.includes('harness'))
  assert.ok(ids.includes('agent--diagnose--1'))
  assert.ok(ids.includes('stderr--diagnose--1'))
  assert.ok(ids.includes('cmd--1-tests'))
  assert.equal(streams.find((s) => s.id === 'stderr--diagnose--1')?.error, true)
  assert.equal(streams.find((s) => s.id === 'agent--diagnose--1')?.live, true)
})

test('readLogChunk supports incremental offset tailing and 256 KB initial cap aligned to newline', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lattice-tail-'))
  const file = path.join(dir, 'harness.log')
  const big = Array.from({ length: 5000 }, (_, i) => `line-${String(i).padStart(5, '0')}-payload-xxxxxxxxxxxxxxxx`).join('\n') + '\n'
  writeFileSync(file, big)

  const initial = readLogChunk(dir, 'harness', { maxBytes: 1024 })
  assert.ok(initial)
  assert.equal(initial.truncated, true)
  assert.ok(initial.text.startsWith('line-'))
  assert.equal(initial.nextOffset, Buffer.byteLength(big))

  // Incremental poll returns empty when no new bytes
  const empty = readLogChunk(dir, 'harness', { offset: initial.nextOffset })
  assert.equal(empty?.text, '')
  assert.equal(empty?.nextOffset, initial.nextOffset)

  // Appended bytes arrive cleanly on next offset read
  writeFileSync(file, big + 'tail-new-line\n')
  const next = readLogChunk(dir, 'harness', { offset: initial.nextOffset })
  assert.equal(next?.text, 'tail-new-line\n')
  assert.equal(next?.truncated, false)
})

test('readLogChunk rejects unknown or traversal stream IDs with null', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lattice-safe-'))
  writeFileSync(path.join(dir, 'harness.log'), 'ok\n')
  assert.equal(readLogChunk(dir, '../etc/passwd'), null)
  assert.equal(readLogChunk(dir, 'agent--..--1'), null)
  assert.equal(readLogChunk(dir, 'does-not-exist'), null)
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test src/node/logs.test.ts`
Expected: FAIL (`./logs.ts` missing).

- [ ] **Step 3: Implement `src/api-types.ts`, `src/node/logs.ts`, `src/node/projects.ts`, `src/node/api.ts`, and `src/shell/client.ts`**

1. In `src/api-types.ts`: export `LogStreamKind`, `LogStream`, `LogChunk`; add `failure?: FailureInfo` to `RunSummary`.
2. Create `src/node/logs.ts`:
```ts
// Allowlisted log stream discovery and byte-offset tail reader for a run folder.
// Never constructs a file path directly from user input: streamId must exist in resolveStreams(runDir).
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs'
import path from 'node:path'
import type { LogChunk, LogStream } from '../api-types.ts'
import { formatRunEventLine } from '../core/log-format.ts'
import { readLog } from './run-folder.ts'

const SAFE = /^[A-Za-z0-9][\w.-]*$/
const DEFAULT_MAX_BYTES = 256 * 1024
const RESERVED_DIRS = new Set(['roles', 'judges', 'commands'])

type Resolved = { meta: LogStream; file: string }

function fileSize(file: string): number {
  try { return statSync(file).size } catch { return 0 }
}

function activeAttempts(runDir: string, runLive: boolean): Set<string> {
  const active = new Set<string>()
  if (!runLive) return active
  for (const { event } of readLog(runDir)) {
    if (event.type === 'attempt-start') active.add(`${event.step}/${event.n}`)
    else if (event.type === 'attempt') active.delete(`${event.step}/${event.attempt.n}`)
    else if (event.type === 'end') active.clear()
  }
  return active
}

function resolveStreams(runDir: string, runLive: boolean): Map<string, Resolved> {
  const map = new Map<string, Resolved>()
  const active = activeAttempts(runDir, runLive)

  const harnessFile = path.join(runDir, 'harness.log')
  map.set('harness', {
    meta: { id: 'harness', label: 'Outer harness', kind: 'harness', size: fileSize(harnessFile), live: runLive },
    file: harnessFile,
  })

  if (!existsSync(runDir)) return map
  for (const entry of readdirSync(runDir).sort()) {
    if (!SAFE.test(entry) || RESERVED_DIRS.has(entry)) continue
    const stepDir = path.join(runDir, entry)
    if (!statSync(stepDir).isDirectory()) continue
    for (const num of readdirSync(stepDir).sort((a, b) => Number(a) - Number(b))) {
      if (!/^\d+$/.test(num)) continue
      const attemptDir = path.join(stepDir, num)
      if (!statSync(attemptDir).isDirectory()) continue
      const n = Number(num)
      const isLive = active.has(`${entry}/${n}`)
      const transcript = path.join(attemptDir, 'transcript.jsonl')
      if (existsSync(transcript) || isLive) {
        const id = `agent--${entry}--${n}`
        map.set(id, {
          meta: { id, label: `${entry} #${n}`, kind: 'agent', step: entry, attempt: n, size: fileSize(transcript), live: isLive },
          file: transcript,
        })
      }
      const stderr = path.join(attemptDir, 'stderr.log')
      if (existsSync(stderr)) {
        const size = fileSize(stderr)
        const id = `stderr--${entry}--${n}`
        map.set(id, {
          meta: { id, label: `${entry} #${n} (stderr)`, kind: 'stderr', step: entry, attempt: n, size, live: isLive, error: size > 0 },
          file: stderr,
        })
      }
    }
  }

  const cmdDir = path.join(runDir, 'commands')
  if (existsSync(cmdDir)) {
    for (const f of readdirSync(cmdDir).filter((x) => x.endsWith('.log') && SAFE.test(x)).sort()) {
      const stem = f.slice(0, -4)
      const id = `cmd--${stem}`
      const full = path.join(cmdDir, f)
      map.set(id, {
        meta: { id, label: stem, kind: 'command', size: fileSize(full), live: false },
        file: full,
      })
    }
  }

  const judgesDir = path.join(runDir, 'judges')
  if (existsSync(judgesDir)) {
    for (const num of readdirSync(judgesDir).sort((a, b) => Number(a) - Number(b))) {
      if (!/^\d+$/.test(num)) continue
      const jdir = path.join(judgesDir, num)
      const n = Number(num)
      const transcript = path.join(jdir, 'transcript.jsonl')
      if (existsSync(transcript)) {
        const id = `judge--${n}`
        map.set(id, { meta: { id, label: `judge #${n}`, kind: 'judge', attempt: n, size: fileSize(transcript), live: false }, file: transcript })
      }
      const stderr = path.join(jdir, 'stderr.log')
      if (existsSync(stderr)) {
        const size = fileSize(stderr)
        const id = `judge-stderr--${n}`
        map.set(id, { meta: { id, label: `judge #${n} (stderr)`, kind: 'stderr', attempt: n, size, live: false, error: size > 0 }, file: stderr })
      }
    }
  }

  return map
}

export function listLogStreams(runDir: string, runLive: boolean): LogStream[] {
  return [...resolveStreams(runDir, runLive).values()].map((v) => v.meta)
}

export function readLogChunk(
  runDir: string,
  streamId: string,
  opts: { offset?: number; maxBytes?: number } = {},
): LogChunk | null {
  const resolved = resolveStreams(runDir, true).get(streamId)
  if (!resolved) return null
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES

  // Fallback for runs created before harness.log existed: synthesize lines from log.jsonl.
  if (streamId === 'harness' && !existsSync(resolved.file)) {
    const synth = readLog(runDir).map((l) => formatRunEventLine(l).text).join('\n')
    const buf = Buffer.from(synth ? synth + '\n' : '', 'utf8')
    const start = opts.offset !== undefined ? Math.min(opts.offset, buf.length) : Math.max(0, buf.length - maxBytes)
    const slice = buf.subarray(start)
    return { id: streamId, offset: start, nextOffset: buf.length, size: buf.length, text: slice.toString('utf8'), truncated: opts.offset === undefined && start > 0 }
  }

  if (!existsSync(resolved.file)) {
    return { id: streamId, offset: 0, nextOffset: 0, size: 0, text: '', truncated: false }
  }

  const size = fileSize(resolved.file)
  let start: number
  let truncated = false
  if (opts.offset === undefined) {
    if (size > maxBytes) { start = size - maxBytes; truncated = true }
    else start = 0
  } else {
    start = Math.min(opts.offset, size)
  }

  const toRead = Math.min(size - start, maxBytes)
  if (toRead <= 0) {
    return { id: streamId, offset: start, nextOffset: start, size, text: '', truncated: false }
  }

  const buf = Buffer.allocUnsafe(toRead)
  const fd = openSync(resolved.file, 'r')
  let bytesRead = 0
  try { bytesRead = readSync(fd, buf, 0, toRead, start) } finally { closeSync(fd) }

  let text = buf.subarray(0, bytesRead).toString('utf8')
  let effectiveStart = start
  if (truncated) {
    const nl = text.indexOf('\n')
    if (nl >= 0) {
      effectiveStart += Buffer.byteLength(text.slice(0, nl + 1), 'utf8')
      text = text.slice(nl + 1)
    }
  }
  return { id: streamId, offset: effectiveStart, nextOffset: start + bytesRead, size, text, truncated }
}
```
3. In `src/node/projects.ts`: in `summariseRun`, find the last `exit` with `failure` and attach `...(lastFailure ? { failure: lastFailure } : {})` to `RunSummary`. Export `isRunAlive(dir)` so `api.ts` can pass `runLive` to `listLogStreams`.
4. In `src/node/api.ts`:
   - Add `url: string` (set to `req.url ?? '/'`) to `Ctx` in `api.ts` so handlers can parse query parameters cleanly without widening `Ctx` to the full `IncomingMessage`.
   - Add `['GET', ['projects', ':p', 'runs', ':run', 'logs'], ({ run }) => listLogStreams(run(), isRunAlive(run()))]`.
   - Add `['GET', ['projects', ':p', 'runs', ':run', 'logs', ':stream'], ({ run, params, url }) => { const raw = new URL(url, 'http://localhost').searchParams.get('offset'); const offset = raw === null ? undefined : Number(raw); if (offset !== undefined && (!Number.isInteger(offset) || offset < 0)) throw bad('offset must be a non-negative integer'); const chunk = readLogChunk(run(), params.stream!, { offset }); if (!chunk) throw new HttpError(404, `no log stream ${params.stream}`); return chunk }]`.
5. In `src/shell/client.ts`:
   - Add `logs` and `logChunk` to `api`.
   - Extend `Route` with `tab?: 'canvas' | 'logs'` and `stream?: string` in `parseRoute` and `routeSearch`.

- [ ] **Step 4: Add HTTP API route tests to `src/node/api.test.ts` and route tests to `src/shell/client.test.ts`**

Test:
- `GET /api/projects/:p/runs/:run/logs` returns `200` with discovered streams.
- `GET /api/projects/:p/runs/:run/logs/harness?offset=0` returns `200` with `text` and `nextOffset`.
- `GET /api/projects/:p/runs/:run/logs/..%2Fsecret` returns `400`.
- `GET /api/projects/:p/runs/:run/logs/nonexistent` returns `404`.
- `parseRoute('?project=p&view=runs&run=r1&tab=logs&stream=harness')` round-trips cleanly through `routeSearch`.

- [ ] **Step 5: Run tests & typecheck**

Run: `node --test src/node/logs.test.ts src/node/api.test.ts src/node/projects.test.ts src/shell/client.test.ts && npx tsc -b`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/api-types.ts src/node/logs.ts src/node/logs.test.ts src/node/projects.ts src/node/api.ts src/node/api.test.ts src/shell/client.ts src/shell/client.test.ts
git commit -m "feat(api): add allowlisted log stream discovery and byte-offset tail endpoints"
```

---

### Task 5: Run-Mode `Canvas | Logs` Tab & Copyable Error Banner in GUI

**Files:**
- Create: `src/shell/logs-view.ts`
- Create: `src/shell/logs-view.test.ts`
- Create: `src/shell/ErrorBanner.tsx`
- Create: `src/shell/LogsView.tsx`
- Modify: `src/shell/Toolbar.tsx:9-101`
- Modify: `src/shell/Shell.tsx:239-280`
- Modify: `src/shell/shell.css:57-195`
- Test: `src/shell/logs-view.test.ts`

**Interfaces:**
- Consumes: `LogStream`, `LogChunk`, `api.logs`, `api.logChunk`, `formatTranscriptLine`, `formatFailureForCopy`, `FailureInfo`
- Produces in `src/shell/logs-view.ts`:
  - `export function groupStreams(streams: LogStream[]): { title: string; items: LogStream[] }[]`
  - `export function renderLogLines(raw: string, opts: { kind: LogStream['kind']; formatted: boolean; errorsOnly: boolean }): { kind: string; text: string }[]`
  - `export function copyText(text: string): Promise<boolean>`
- Produces in `src/shell/ErrorBanner.tsx`:
  - `export function ErrorBanner(props: { failure: FailureInfo; runId?: string; onOpenLog?: (streamId: string) => void }): JSX.Element`
- Produces in `src/shell/LogsView.tsx`:
  - `export function LogsView(props: { project: string; run: string; live: boolean; selectedStream?: string; onSelectStream: (id: string) => void; system: Live['system'] }): JSX.Element`

- [ ] **Step 1: Write failing unit tests in `src/shell/logs-view.test.ts`**

```ts
import assert from 'node:assert/strict'
import test from 'node:test'
import { groupStreams, renderLogLines } from './logs-view.ts'

test('groupStreams organizes streams into Harness, Agents, Commands, and Judges', () => {
  const groups = groupStreams([
    { id: 'harness', label: 'Outer harness', kind: 'harness', size: 100, live: true },
    { id: 'agent--diagnose--1', label: 'diagnose #1', kind: 'agent', step: 'diagnose', attempt: 1, size: 500, live: true },
    { id: 'stderr--diagnose--1', label: 'diagnose #1 (stderr)', kind: 'stderr', step: 'diagnose', attempt: 1, size: 42, live: true, error: true },
    { id: 'cmd--1-tests', label: '1-tests', kind: 'command', size: 200, live: false },
  ])
  assert.deepEqual(groups.map((g) => g.title), ['Harness', 'Agents', 'Commands'])
  assert.equal(groups[1]!.items.length, 2)
})

test('renderLogLines formats agent JSONL when formatted=true and filters errorsOnly', () => {
  const raw = [
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Checking files' }] } }),
    JSON.stringify({ type: 'result', is_error: true, result: '401 Unauthorized' }),
  ].join('\n')
  const formatted = renderLogLines(raw, { kind: 'agent', formatted: true, errorsOnly: false })
  assert.equal(formatted.length, 2)
  assert.equal(formatted[0]!.text, 'Checking files')
  assert.equal(formatted[1]!.kind, 'error')

  const errs = renderLogLines(raw, { kind: 'agent', formatted: true, errorsOnly: true })
  assert.equal(errs.length, 1)
  assert.match(errs[0]!.text, /401 Unauthorized/)

  const rawLines = renderLogLines(raw, { kind: 'agent', formatted: false, errorsOnly: false })
  assert.equal(rawLines[0]!.kind, 'raw')
  assert.ok(rawLines[0]!.text.startsWith('{'))
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test src/shell/logs-view.test.ts`
Expected: FAIL (`./logs-view.ts` missing).

- [ ] **Step 3: Implement `src/shell/logs-view.ts`, `src/shell/ErrorBanner.tsx`, and `src/shell/LogsView.tsx`**

1. `src/shell/logs-view.ts`:
   - `groupStreams`: groups `harness`, `agent`/`stderr`, `command`, `judge` into non-empty sections.
   - `renderLogLines`: splits `raw` on `\n`, keeps last `5000` lines, formats `agent`/`judge` JSONL lines via `formatTranscriptLine` when `formatted: true`, keeps raw lines when `formatted: false`, filters to `kind === 'error'` or error/warn regex when `errorsOnly: true`.
   - `copyText`: uses `navigator.clipboard.writeText(text)` with a hidden `<textarea>` + `document.execCommand('copy')` fallback so copying works even on non-HTTPS localhost setups.
2. `src/shell/ErrorBanner.tsx`:
   - Renders a compact, high-contrast failure strip with:
     - Source + code pill (`Inner harness · harness-auth`)
     - Plain-English `failure.summary` and optional `failure.hint`
     - `Copy error` button (copies `formatFailureForCopy(failure, { runId })`, toggles label to `Copied` for 1.5s)
     - `Open log` button (when `failure.logStream` is set, calls `onOpenLog(failure.logStream)` to switch directly to the `Logs` tab on that stream!)
     - Expandable `<details>` showing verbatim `failure.rawError` and `failure.stderrTail`.
3. `src/shell/LogsView.tsx`:
   - Polls `api.logs(project, run)` every `1000ms` while `live` (`10_000ms` when ended); defaults active stream to `selectedStream || 'harness'`.
   - Polls `api.logChunk(project, run, activeStream, nextOffsetRef.current)` every `500ms` while `live`, appending chunks and capping retained buffer at 1 MB so long runs stay responsive.
   - Auto-scrolls terminal container to bottom when `pinnedToBottom` is true; scrolling up disables auto-scroll and shows a `Jump to live` button.
   - Header toolbar offers `Formatted` / `Raw` toggle (for `agent`/`judge`), `All` / `Errors` filter, and `Copy log` button.

- [ ] **Step 4: Wire `Canvas | Logs` tab and `<ErrorBanner>` into `Toolbar.tsx`, `Shell.tsx`, and `shell.css`**

1. `src/shell/Toolbar.tsx`:
   - Add `tab: 'canvas' | 'logs'`, `onTab: (tab: 'canvas' | 'logs') => void`, and `errorCount?: number` props to `RunBar`, rendering a clean segmented tab control (`Canvas` | `Logs` with red badge when `errorCount > 0`).
   - In `Start`: when `error` is set (startup failure), show the error text plus a `Copy` button (`copyText(error)`) instead of silently clipping with `text-overflow: ellipsis`.
2. `src/shell/Shell.tsx`:
   - Pass `tab={route.tab ?? 'canvas'}`, `stream={route.stream}`, `onTab={(tab) => go({ tab: tab === 'canvas' ? undefined : tab })}`, and `onStream={(stream) => go({ tab: 'logs', stream })}` into `RunView`.
   - Derive `latestFailure` from `live.failures.at(-1) ?? summary?.failure` (and fall back to synthesizing a `FailureInfo` from `live.exits` for older runs).
   - Render `<ErrorBanner>` above the stage whenever `latestFailure` exists, with `onOpenLog={(stream) => onStream(stream)}`.
   - Render `<LogsView>` when `tab === 'logs'`, else `<Canvas>` + `<Panel>`.
3. `src/shell/shell.css`:
   - Add clean styles for `.tabs` / `.tab[aria-selected]`, `.err-banner` (tinted `--bad` border, expandable monospace `<pre>`, compact copy button), and `.logs-layout` (220px left stream list + flex monospace terminal viewer using `--s0`, `--t1`, `--bad`, `--accent`, `--mono`).

- [ ] **Step 5: Run tests, typecheck, lint, and production build**

Run: `node --test src/shell/logs-view.test.ts && npm test && npx tsc -b && npm run lint && npm run build`
Expected: PASS, zero lint/TS errors, clean Vite build.

- [ ] **Step 6: Commit**

```bash
git add src/shell/logs-view.ts src/shell/logs-view.test.ts src/shell/ErrorBanner.tsx src/shell/LogsView.tsx src/shell/Toolbar.tsx src/shell/Shell.tsx src/shell/shell.css
git commit -m "feat(ui): add Run-mode Logs tab with live tailing and copyable error banner"
```

---

### Task 6: End-to-End Failure-Mode & Verbose CLI Integration Verification

**Files:**
- Modify: `src/node/cli.test.ts`
- Modify: `src/node/api.test.ts`

**Interfaces:**
- Consumes: all components from Tasks 1–5.

- [ ] **Step 1: Add end-to-end tests in `src/node/cli.test.ts` covering all 5 Review Focus failure modes**

Add integration tests covering:
1. Missing inner harness binary (`--agy-bin /nonexistent/agy`): `graph run` exits `1`, prints `Failure: harness-not-found`, writes `harness.log`, writes `exit.failure.code === 'harness-not-found'` to `log.jsonl`, and writes `failure` into `manifest.json`.
2. Inner harness exits non-zero with `401 Unauthorized` on stderr: `stderr.log` contains `401 Unauthorized`, classified as `harness-auth`, `attempt` event emitted on failure.
3. Agent exits `0` without writing `result.json`: classified as `result-missing` with actionable hint.
4. Failing `tests` command inside loop: streams output to `commands/*.log`, passes actual failing output lines in `verdict.detail` to iteration 2's `<loop>.feedback`.
5. `graph run --verbose` emits live prefixed `[step#1]` and `[cmd:...]` lines to stdout/stderr.

- [ ] **Step 2: Run the entire test suite, typecheck, lint, and build**

Run: `npm test && npx tsc -b && npm run lint && npm run build`
Expected: ALL tests pass, 0 type errors, 0 lint warnings/errors, clean production build.

- [ ] **Step 3: Smoke-test live in `graph ui` against our `eval-loop` dry-run**

1. Start `graph ui --port 4317`.
2. Run a fake-agent run in `/Users/archiebrown/dev/worktrees/duet/eval-loop` with `--verbose` and inspect:
   - Terminal live output shows prefixed `[diagnose#1]` and `[cmd:...]` lines + failure diagnostic block.
   - `GET /api/projects/eval-loop/runs/<id>/logs` returns `harness`, `agent--*`, `stderr--*`, and `cmd--*`.
   - `GET /api/projects/eval-loop/runs/<id>/logs/harness` returns the live `harness.log`.
   - Verify rendered UI visually (headless/isolated screenshot check, never opening windows on Archie's screen).

- [ ] **Step 4: Commit**

```bash
git add src/node/cli.test.ts src/node/api.test.ts
git commit -m "test: pin end-to-end failure classifications, stderr persistence, and verbose streaming"
```
