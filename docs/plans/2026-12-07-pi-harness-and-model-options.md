# Pi Harness Provider, Model & Reasoning Level Selection Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add `pi` (`pi -p --mode json`) as a third inner harness provider alongside `claude` and `agy`, and add model and reasoning-level (`effort`) selection across the CLI, HTTP API, Toolbar run launcher, and Node Inspector.

**Architecture:** `pi` plugs into the existing `Host` seam (`src/node/host-pi.ts`) with LF-only JSONL framing, `--model` / `--thinking`, `--append-system-prompt`, `--skill`, read-only `--tools`, and JSON-schema extraction for judges. A thin `src/node/harnesses.ts` module discovers models (`pi --list-models`, `agy models`, static `claude` aliases) behind a cached `GET /api/harnesses` endpoint, while run-level `model` and `effort` overrides flow through `StartOptions` (`cli.ts` → `executor.ts`, `Toolbar.tsx` → `api.ts` → `launch.ts`) and per-step `effort` + model suggestions land in `Inspector.tsx`.

**Tech Stack:** TypeScript (Node 26 native TS, `erasableSyntaxOnly`), React 19, `node:test` + `node:assert/strict`, zero new npm dependencies.

**Spec:** User request ("add pi as a harness provider, with options to select models and reasoning levels too"), `CONTEXT.md`, `AGENTS.md`, `docs/adr/0002-json-editable-routines-and-app-api-boundary.md`, and `pi` 1.6.0 CLI/JSON stream docs.

## Global Constraints

- Node 26 runs `.ts` directly and `tsconfig` sets `erasableSyntaxOnly`: use union types and `as const` arrays, never TypeScript `enum`, `namespace`, or constructor parameter properties.
- No UI module (`src/*.tsx`, `src/shell/*`) may import `src/node/*`; all server communication goes through `src/api-types.ts` and `src/shell/client.ts`.
- Keep `model.ts` free of a `harness` field (`AGENTS.md`: runtime switch only).
- Tests never invoke real `claude`, `agy`, or `pi` binaries; all host and discovery tests use fakes or injected runners.
- Zero new npm dependencies.
- UI simplicity: plain-English labels, zero raw JSON on the surface, native `<select>` / `<datalist>` controls.

## Review Focus

1. **Unicode line/paragraph separators (`\u2028`, `\u2029`) inside `pi` JSONL events:** `pi` docs explicitly warn that Node's `readline` breaks on U+2028/U+2029; `host-pi.ts` must split strictly on `\n` (stripping optional `\r`). Pinned in Task 2.
2. **Missing or failing `pi` / `agy` CLI during model discovery:** `GET /api/harnesses` must never 500 or hang when a binary is absent, exits non-zero, or times out — it returns all three harnesses with `models: []` for unavailable ones. Pinned in Task 3.
3. **`effort: 'off'` or `'minimal'` passed to `claude` or `agy`:** Neither `claude` nor `agy` accepts `off` or `minimal`; running a `pi`-authored routine on `claude` or `agy` must safely omit `--effort` for `'off'` and clamp `'minimal'` to `'low'`. Pinned in Task 1.
4. **Switching harness in the Toolbar with an incompatible model/effort selected:** Picking a `pi` model + `off` then switching to `Claude` must reset `model` to default and clear unsupported `effort` so `POST /api/projects/:p/runs` never sends invalid combinations. Pinned in Task 5.
5. **Judge running under `pi` with a run-level `--model` override and fenced JSON output:** `pi` drops the Claude `haiku` alias, so a `pi` (or `agy`) run with a run-level `--model` gives judges that model instead of the `haiku` default; a judge's own `model` always wins, and judges never take the run-level effort. `host-pi.ts` must extract `out.structured` even when the model wraps JSON in ```` ```json ... ``` ```` fences. Pinned in Tasks 2 and 4.

---

## File Structure

- `src/core/model.ts` — Export `Effort` union (`'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'`) and `EFFORTS` tuple; use `Effort` on `AgentRun['effort']`.
- `src/api-types.ts` — Export `Harness`, `HARNESSES`, `ModelOption`, `HarnessInfo`, `StartOptions`; update `Launcher['start']`.
- `src/node/host-claude.ts` & `src/node/host-agy.ts` — Normalize `Effort` (`'off'` omitted, `'minimal'` → `'low'`).
- `src/node/host-pi.ts` — New headless `pi -p --mode json` host adapter implementing `Host`.
- `src/node/fixtures/fake-pi.mjs` & `src/node/fixtures/fake-pi-agent.mjs` — Fake `pi` CLI binaries for unit and CLI integration tests.
- `src/node/host-pi.test.ts` — Unit tests for `host-pi.ts`.
- `src/node/harnesses.ts` & `src/node/harnesses.test.ts` — Model & effort catalog + parsers for `pi --list-models` and `agy models`, with TTL cache.
- `src/node/executor.ts` — Accept `harness?: Harness`, `model?: string`, `effort?: Effort` in `ExecutorDeps` and apply them to agent steps; a judge takes the run-level model only where the harness cannot use `haiku`, and never the run-level effort.
- `src/node/cli.ts` — Add `--harness pi`, `--pi-bin`, `--model`, `--effort` to `graph run`.
- `src/node/launch.ts` — Forward `harness`, `model`, `effort`, and optional `agyBin`/`piBin` to `graph run`.
- `src/node/api.ts` — Add `GET /api/harnesses`; validate `harness`, `model`, `effort` on `POST /api/projects/:p/runs`.
- `src/shell/client.ts` — Add `api.harnesses()`, update `api.start(p, file, opts)`, export `reconcileStart(prev, nextHarness, harnesses)` helper.
- `src/shell/Toolbar.tsx` & `src/shell/shell.css` — Add `pi` option, Model `<select>` (with provider `<optgroup>`), and Reasoning `<select>` to `Start`.
- `src/shell/Shell.tsx` — Fetch `api.harnesses()` and pass to `DesignBar`, `RunBar`, and `Inspector`.
- `src/shell/Inspector.tsx` & `src/shell/inspect.ts` — Add `Reasoning` select + `Model` `<datalist>` in `EditFields`, judge `Model` field, harness-aware `manifestView` heading/note, and harness-aware resume command (`pi --session`, `agy --resume`, `claude --resume`).

---

### Task 1: Shared `Effort` and `Harness` Types + Safe Effort Mapping on Claude/agy Hosts

**Files:**
- Modify: `src/core/model.ts:37-45`
- Modify: `src/api-types.ts:1-31`
- Modify: `src/node/host-claude.ts:69-76`
- Modify: `src/node/host-agy.ts:33-37`
- Test: `src/node/host-claude.test.ts`, `src/node/host-agy.test.ts`

**Interfaces:**
- Produces in `src/core/model.ts`:
  - `export const EFFORTS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const`
  - `export type Effort = (typeof EFFORTS)[number]`
- Produces in `src/api-types.ts`:
  - `export const HARNESSES = ['claude', 'agy', 'pi'] as const`
  - `export type Harness = (typeof HARNESSES)[number]`
  - `export type ModelOption = { id: string; label: string; provider?: string; thinking?: boolean }`
  - `export type HarnessInfo = { id: Harness; label: string; efforts: Effort[]; models: ModelOption[] }`
  - `export type StartOptions = { harness: Harness; model?: string; effort?: Effort }`
  - `Launcher['start'](project: string, file: string, o: StartOptions): Promise<{ run: string }>`

- [ ] **Step 1: Write failing tests for `'off'` and `'minimal'` effort handling in `host-claude.test.ts` and `host-agy.test.ts`**

Add to the end of `src/node/host-claude.test.ts`:
```ts
test('claude omits --effort for off and clamps minimal to low', async () => {
  const off = setup('success', { effort: 'off' })
  await start(off.spec)
  assert.ok(!off.argv().includes('--effort'))

  const min = setup('success', { effort: 'minimal' })
  await start(min.spec)
  assert.equal(min.argv()[min.argv().indexOf('--effort') + 1], 'low')
})
```

Add to the end of `src/node/host-agy.test.ts`:
```ts
test('agy omits --effort for off and clamps minimal to low', async () => {
  const off = setup('success', { effort: 'off' })
  await start(off.spec)
  assert.ok(!off.argv().includes('--effort'))

  const min = setup('success', { effort: 'minimal' })
  await start(min.spec)
  assert.equal(min.argv()[min.argv().indexOf('--effort') + 1], 'low')
})
```

- [ ] **Step 2: Run the two host tests to verify they fail**

Run: `node --test src/node/host-claude.test.ts src/node/host-agy.test.ts`
Expected: FAIL (both pass `--effort off` and `--effort minimal` verbatim).

- [ ] **Step 3: Export `Effort`/`EFFORTS` in `src/core/model.ts` and `Harness`/`HarnessInfo`/`StartOptions` in `src/api-types.ts`**

In `src/core/model.ts`, before `export type AgentRun`:
```ts
export const EFFORTS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type Effort = (typeof EFFORTS)[number]
```
And update `AgentRun`:
```ts
  effort?: Effort
```

In `src/api-types.ts`:
```ts
import type { Effort, Escalation, Routine } from './core/model.ts'
```
And replace the `Launcher` section at the bottom with:
```ts
export const HARNESSES = ['claude', 'agy', 'pi'] as const
export type Harness = (typeof HARNESSES)[number]
export type ModelOption = { id: string; label: string; provider?: string; thinking?: boolean }
export type HarnessInfo = { id: Harness; label: string; efforts: Effort[]; models: ModelOption[] }
export type StartOptions = { harness: Harness; model?: string; effort?: Effort }

/** What the server needs to start, stop and prompt. Server-side only; here so the handler and the launcher share it without importing each other. */
export type Launcher = {
  start(project: string, file: string, o: StartOptions): Promise<{ run: string }>
  stop(project: string, run: string): { stopped: boolean; reason?: string }
  prompt(project: string, text: string, file?: string): Promise<{ ok: boolean; summary: string; file?: string; usd: number }>
}
```

- [ ] **Step 4: Normalize `effort` in `src/node/host-claude.ts` and `src/node/host-agy.ts`**

In `src/node/host-claude.ts`, replace `if (spec.effort) args.push('--effort', spec.effort)` with:
```ts
  const effort = spec.effort === 'off' ? undefined : spec.effort === 'minimal' ? 'low' : spec.effort
  if (effort) args.push('--effort', effort)
```

In `src/node/host-agy.ts`, replace `if (spec.effort) args.push('--effort', spec.effort)` with:
```ts
  const effort = spec.effort === 'off' ? undefined : spec.effort === 'minimal' ? 'low' : spec.effort
  if (effort) args.push('--effort', effort)
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `node --test src/node/host-claude.test.ts src/node/host-agy.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/core/model.ts src/api-types.ts src/node/host-claude.ts src/node/host-agy.ts src/node/host-claude.test.ts src/node/host-agy.test.ts
git commit -m "feat: expand Effort and Harness types and clamp off/minimal on claude and agy hosts"
```

---

### Task 2: Headless `pi` Host Adapter (`src/node/host-pi.ts`) and Test Fixtures

**Files:**
- Create: `src/node/host-pi.ts`
- Create: `src/node/fixtures/fake-pi.mjs`
- Create: `src/node/fixtures/fake-pi-agent.mjs`
- Create: `src/node/host-pi.test.ts`

**Interfaces:**
- Consumes: `Host`, `SessionOutcome`, `SessionSpec` from `./host-claude.ts`
- Produces: `export function start(spec: SessionSpec): Promise<SessionOutcome>` and `export function resume(id: string, spec: SessionSpec): Promise<SessionOutcome>` in `src/node/host-pi.ts`

- [ ] **Step 1: Create `src/node/fixtures/fake-pi.mjs` and `src/node/fixtures/fake-pi-agent.mjs`**

Create `src/node/fixtures/fake-pi.mjs`:
```js
#!/usr/bin/env node
// A stand-in for `pi -p --mode json`. Writes argv to $FAKE_ARGV and pid to $FAKE_PID,
// then plays $FAKE_SCENARIO: success, error, crash, sleep, unicode, fenced-json, retry-then-ok, or multi-turn.
import { writeFileSync } from 'node:fs'

const argv = process.argv.slice(2)
if (process.env.FAKE_ARGV) writeFileSync(process.env.FAKE_ARGV, JSON.stringify(argv))
if (process.env.FAKE_PID) writeFileSync(process.env.FAKE_PID, String(process.pid))

const flag = (name) => {
  const i = argv.indexOf(name)
  return i === -1 ? undefined : argv[i + 1]
}
const sessionId = flag('--session') ?? flag('--session-id') ?? '22222222-2222-4222-8222-222222222222'
const rawModel = flag('--model') ?? 'anthropic/claude-sonnet-4-6'
const [provider, model] = rawModel.includes('/') ? rawModel.split('/', 2) : ['anthropic', rawModel]
const thinkingLevel = flag('--thinking') ?? 'medium'
const line = (o) => process.stdout.write(JSON.stringify(o) + '\n')

const scenario = process.env.FAKE_SCENARIO ?? 'success'
if (scenario === 'crash') {
  process.stderr.write('fake-pi: boom\n')
  process.exit(1)
}

line({ type: 'session', version: 3, id: sessionId, timestamp: '2026-12-07T00:00:00.000Z', cwd: process.cwd() })
line({ type: 'agent_start' })

const assistant = (text, cost = 0.012, extra = {}) => ({
  role: 'assistant',
  content: [{ type: 'text', text }],
  provider,
  model,
  thinkingLevel,
  usage: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 120, cost: { input: cost / 2, output: cost / 2, cacheRead: 0, cacheWrite: 0, total: cost } },
  stopReason: 'stop',
  ...extra,
})

if (scenario === 'success') {
  const msg = assistant('done', 0.015)
  line({ type: 'turn_start' })
  line({ type: 'message_end', message: msg })
  line({ type: 'turn_end', message: msg, toolResults: [] })
  line({ type: 'agent_end', messages: [msg], willRetry: false })
  line({ type: 'agent_settled', aborted: false })
} else if (scenario === 'fenced-json') {
  const msg = assistant('```json\n{"score":0.92,"reason":"solid","citations":[]}\n```', 0.008)
  line({ type: 'turn_start' })
  line({ type: 'message_end', message: msg })
  line({ type: 'turn_end', message: msg, toolResults: [] })
  line({ type: 'agent_end', messages: [msg], willRetry: false })
  line({ type: 'agent_settled', aborted: false })
} else if (scenario === 'unicode') {
  // Raw U+2028 line separator inside a JSON string: readline would split this and corrupt JSON.parse.
  const msg = assistant('line1\u2028line2', 0.01)
  line({ type: 'turn_start' })
  process.stdout.write(JSON.stringify({ type: 'message_end', message: msg }).replace('\\u2028', '\u2028') + '\n')
  line({ type: 'turn_end', message: msg, toolResults: [] })
  line({ type: 'agent_end', messages: [msg], willRetry: false })
  line({ type: 'agent_settled', aborted: false })
} else if (scenario === 'retry-then-ok') {
  const errMsg = assistant('', 0, { stopReason: 'error', errorMessage: 'transient rate limit' })
  const okMsg = assistant('recovered', 0.02)
  line({ type: 'turn_start' })
  line({ type: 'message_end', message: errMsg })
  line({ type: 'turn_end', message: errMsg, toolResults: [] })
  line({ type: 'agent_end', messages: [errMsg], willRetry: true })
  line({ type: 'agent_start' })
  line({ type: 'turn_start' })
  line({ type: 'message_end', message: okMsg })
  line({ type: 'turn_end', message: okMsg, toolResults: [] })
  line({ type: 'agent_end', messages: [okMsg], willRetry: false })
  line({ type: 'agent_settled', aborted: false })
} else if (scenario === 'multi-turn') {
  const m1 = assistant('step 1', 0.05)
  const m2 = assistant('step 2', 0.06)
  line({ type: 'turn_start' })
  line({ type: 'message_end', message: m1 })
  line({ type: 'turn_end', message: m1, toolResults: [] })
  setTimeout(() => {
    line({ type: 'turn_start' })
    line({ type: 'message_end', message: m2 })
    line({ type: 'turn_end', message: m2, toolResults: [] })
    line({ type: 'agent_end', messages: [m1, m2], willRetry: false })
    line({ type: 'agent_settled', aborted: false })
  }, 50)
} else if (scenario === 'error') {
  const errMsg = assistant('', 0, { stopReason: 'error', errorMessage: 'OAuth refresh failed' })
  line({ type: 'turn_start' })
  line({ type: 'message_end', message: errMsg })
  line({ type: 'turn_end', message: errMsg, toolResults: [] })
  line({ type: 'agent_end', messages: [errMsg], willRetry: false })
  line({ type: 'agent_settled', aborted: false })
} else if (scenario === 'sleep') {
  setTimeout(() => {
    line({ type: 'agent_end', messages: [], willRetry: false })
    line({ type: 'agent_settled', aborted: false })
  }, 60_000)
}
```

Create `src/node/fixtures/fake-pi-agent.mjs`:
```js
#!/usr/bin/env node
// fake-pi.mjs for whole-run tests: writes result.json from the --append-system-prompt file.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

const argv = process.argv.slice(2)
const i = argv.indexOf('--append-system-prompt')
const inst = i !== -1 && existsSync(argv[i + 1]) ? readFileSync(argv[i + 1], 'utf8') : ''
const target = inst.match(/write a JSON file to (\S+result\.json)/)?.[1]
if (target) writeFileSync(target, process.env.FAKE_RESULT ?? JSON.stringify({ status: 'done', summary: 'ok', outputs: { done: true } }))
await import('./fake-pi.mjs')
```

- [ ] **Step 2: Write the failing test suite `src/node/host-pi.test.ts`**

Create `src/node/host-pi.test.ts`:
```ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SessionSpec } from './host-claude.ts'
import { resume, start } from './host-pi.ts'

const fake = new URL('./fixtures/fake-pi.mjs', import.meta.url).pathname
chmodSync(fake, 0o755)

function setup(scenario: string, over: Partial<SessionSpec> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'lattice-pi-'))
  process.env.FAKE_SCENARIO = scenario
  process.env.FAKE_ARGV = join(dir, 'argv.json')
  const instructionsFile = join(dir, 'instructions.md')
  writeFileSync(instructionsFile, 'Follow the role rules.\n')
  const spec: SessionSpec = {
    cwd: dir, prompt: 'do the work', instructionsFile,
    settings: 'isolated', transcript: join(dir, 'transcript.jsonl'), bin: fake, ...over,
  }
  const argv = () => JSON.parse(readFileSync(join(dir, 'argv.json'), 'utf8')) as string[]
  return { dir, spec, argv }
}

test('pi start passes flags, parses session/cost/turns/loaded, and records transcript', async () => {
  const { dir, spec, argv } = setup('success', { model: 'openai/gpt-5.4', effort: 'high' })
  const pluginDir = join(dir, 'plugin')
  mkdirSync(join(pluginDir, 'skills', 's1'), { recursive: true })
  const out = await start({ ...spec, pluginDir })
  const a = argv()
  assert.equal(out.ended, 'success')
  assert.ok(out.session.length > 0)
  assert.equal(out.turns, 1)
  assert.equal(out.usd, 0.015)
  assert.equal(out.loaded?.model, 'openai/gpt-5.4')
  assert.equal(out.loaded?.claude_code_version, 'pi')
  assert.ok(a.includes('-p'))
  assert.equal(a[a.indexOf('--mode') + 1], 'json')
  assert.equal(a[a.indexOf('--append-system-prompt') + 1], spec.instructionsFile)
  assert.equal(a[a.indexOf('--model') + 1], 'openai/gpt-5.4')
  assert.equal(a[a.indexOf('--thinking') + 1], 'high')
  assert.ok(a.includes('--no-context-files'))
  assert.equal(a[a.indexOf('--skill') + 1], join(pluginDir, 'skills'))
  assert.equal(a.at(-2), '--')
  assert.equal(a.at(-1), 'do the work')
  assert.ok(readFileSync(spec.transcript, 'utf8').includes('"type":"agent_settled"'))
})

test('pi safe + readonly judge uses read-only tools, isolation flags, and extracts fenced JSON structured output', async () => {
  const { spec, argv } = setup('fenced-json', {
    settings: 'safe',
    readonly: { deny: ['Read(./.lattice/runs/**)'] },
    addDirs: ['/tmp/ev'],
    jsonSchema: { type: 'object', required: ['score'] },
    effort: 'off',
  })
  const out = await start(spec)
  const a = argv()
  assert.equal(out.ended, 'success')
  assert.ok(a.includes('--no-extensions'))
  assert.ok(a.includes('--no-mcp'))
  assert.ok(a.includes('--no-skills'))
  assert.ok(a.includes('--no-context-files'))
  assert.ok(a.includes('--no-approve'))
  assert.equal(a[a.indexOf('--tools') + 1], 'read,grep,find,ls')
  assert.equal(a[a.indexOf('--thinking') + 1], 'off')
  assert.match(a.at(-1) ?? '', /Additional readable directories: \/tmp\/ev/)
  assert.match(a.at(-1) ?? '', /JSON object matching this schema/)
  assert.deepEqual(out.structured, { score: 0.92, reason: 'solid', citations: [] })
})

test('pi resume passes --session and preserves session id', async () => {
  const { spec, argv } = setup('success')
  const out = await resume('sess-42', spec)
  assert.equal(argv()[argv().indexOf('--session') + 1], 'sess-42')
  assert.ok(!argv().includes('--session-id'))
  assert.equal(out.session, 'sess-42')
})

test('pi splits JSONL strictly on LF so U+2028 inside strings does not corrupt events', async () => {
  const { spec } = setup('unicode')
  const out = await start(spec)
  assert.equal(out.ended, 'success')
  assert.equal(out.usd, 0.01)
  assert.equal(out.turns, 1)
})

test('pi waits through willRetry and succeeds when the retry succeeds', async () => {
  const { spec } = setup('retry-then-ok')
  const out = await start(spec)
  assert.equal(out.ended, 'success')
  assert.equal(out.usd, 0.02)
  assert.equal(out.turns, 2)
})

test('pi enforces max_turns and max_budget caps in-host', async () => {
  const t = await start(setup('multi-turn', { budget: { turns: 1 } }).spec)
  assert.equal(t.ended, 'max_turns')

  const b = await start(setup('multi-turn', { budget: { usd: 0.04 } }).spec)
  assert.equal(b.ended, 'max_budget')
})

test('pi error, crash, missing binary and timeout return error/timeout outcomes', async () => {
  const err = await start(setup('error').spec)
  assert.equal(err.ended, 'error')
  assert.match(err.error ?? '', /OAuth refresh failed/)

  const crash = await start(setup('crash').spec)
  assert.equal(crash.ended, 'error')
  assert.match(crash.error ?? '', /fake-pi: boom/)

  const missing = await start(setup('success', { bin: '/nonexistent-pi' }).spec)
  assert.equal(missing.ended, 'error')
  assert.match(missing.error ?? '', /ENOENT/)

  const { dir, spec } = setup('sleep', { budget: { minutes: 0.001 } })
  process.env.FAKE_PID = join(dir, 'pid')
  const out = await start(spec)
  delete process.env.FAKE_PID
  assert.equal(out.ended, 'timeout')
  const pid = Number(readFileSync(join(dir, 'pid'), 'utf8'))
  assert.throws(() => process.kill(pid, 0), /ESRCH/)
})

test('pi abort kills the session and aborted signal never spawns', async () => {
  const { spec } = setup('sleep')
  const ac = new AbortController()
  setTimeout(() => ac.abort(), 100)
  const out = await start({ ...spec, signal: ac.signal })
  assert.equal(out.ended, 'cancelled')
  assert.equal(out.error, 'cancelled')

  const pre = await start({ ...setup('success', { bin: '/nonexistent-bin' }).spec, signal: AbortSignal.abort() })
  assert.deepEqual(pre, { session: '', ended: 'cancelled', usd: 0, turns: 0, error: 'cancelled' })
})
```

- [ ] **Step 3: Run test to verify it fails**

Run: `node --test src/node/host-pi.test.ts`
Expected: FAIL with `Cannot find module './host-pi.ts'`.

- [ ] **Step 4: Implement `src/node/host-pi.ts`**

Create `src/node/host-pi.ts`:
```ts
// Headless Pi CLI (`pi -p --mode json`) host adapter.
// Implements the same Host seam as host-claude.ts using pi's native JSON event stream and LF-only framing.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createWriteStream, existsSync } from 'node:fs'
import path from 'node:path'
import { finished } from 'node:stream/promises'
import { StringDecoder } from 'node:string_decoder'
import type { SessionOutcome, SessionSpec } from './host-claude.ts'

const READONLY_TOOLS = 'read,grep,find,ls'

export function start(spec: SessionSpec): Promise<SessionOutcome> {
  return session(spec, ['--session-id', randomUUID()])
}

export function resume(id: string, spec: SessionSpec): Promise<SessionOutcome> {
  return session(spec, ['--session', id])
}

function buildPrompt(spec: SessionSpec): string {
  const extra: string[] = []
  if (spec.addDirs?.length) extra.push(`Additional readable directories: ${spec.addDirs.join(', ')}`)
  if (spec.jsonSchema) {
    extra.push(`Respond with ONLY a single valid JSON object matching this schema (no markdown fences, no extra prose):\n${JSON.stringify(spec.jsonSchema)}`)
  }
  return extra.length ? `${spec.prompt}\n\n${extra.join('\n\n')}` : spec.prompt
}

function extractText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((b): b is { type?: unknown; text?: unknown } => typeof b === 'object' && b !== null)
    .filter((b) => b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text as string)
    .join('\n')
}

function parseStructured(text: string): unknown {
  const trimmed = text.trim()
  if (!trimmed) return undefined
  const fenced = trimmed.match(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i)
  const candidate = fenced ? fenced[1]!.trim() : trimmed
  try { return JSON.parse(candidate) } catch { return undefined }
}

function session(spec: SessionSpec, which: string[]): Promise<SessionOutcome> {
  const args = ['-p', '--mode', 'json', ...which]
  if (existsSync(spec.instructionsFile)) args.push('--append-system-prompt', spec.instructionsFile)

  if (spec.settings === 'safe') {
    args.push('--no-extensions', '--no-mcp', '--no-skills', '--no-prompt-templates', '--no-context-files', '--no-approve')
  } else if (spec.settings === 'isolated') {
    args.push('--no-context-files')
    const skillsDir = spec.pluginDir ? path.join(spec.pluginDir, 'skills') : undefined
    if (skillsDir && existsSync(skillsDir)) args.push('--skill', skillsDir)
  }

  if (spec.readonly) {
    args.push('--tools', READONLY_TOOLS)
    if (spec.settings !== 'safe') args.push('--exclude-tools', 'mcp__*')
  }
  if (spec.model) args.push('--model', spec.model)
  if (spec.effort) args.push('--thinking', spec.effort)
  args.push('--', buildPrompt(spec))

  if (spec.signal?.aborted) return Promise.resolve({ session: '', ended: 'cancelled', usd: 0, turns: 0, error: 'cancelled' })
  return new Promise((done) => {
    const out: SessionOutcome = { session: '', ended: 'error', usd: 0, turns: 0, hooks: [] }
    let seenSettled = false
    let seenEnd = false
    let timedOut = false
    let cancelled = false
    let hitMaxTurns = false
    let hitMaxBudget = false
    let failed: string | undefined
    let stderr = ''
    let lastAssistant: { stopReason?: string; errorMessage?: string; text: string } | undefined

    const child = spawn(spec.bin ?? 'pi', args, { cwd: spec.cwd })
    const transcript = child.stdout.pipe(createWriteStream(spec.transcript))
    transcript.on('error', (e) => { failed = e.message; child.kill('SIGTERM') })
    child.stderr.on('data', (d) => { stderr += d })

    const handleLine = (line: string) => {
      const text = line.endsWith('\r') ? line.slice(0, -1) : line
      if (!text) return
      let m: any
      try { m = JSON.parse(text) } catch { return }
      if (m.type === 'session' && typeof m.id === 'string') {
        out.session = m.id
      } else if (m.type === 'turn_start') {
        if (spec.budget?.turns !== undefined && out.turns >= spec.budget.turns) {
          hitMaxTurns = true
          child.kill('SIGTERM')
        }
      } else if (m.type === 'turn_end') {
        out.turns += 1
      } else if (m.type === 'message_end' && m.message?.role === 'assistant') {
        const msg = m.message
        const cost = msg.usage?.cost?.total
        if (typeof cost === 'number') out.usd = Math.round((out.usd + cost) * 1e9) / 1e9
        const modelName = msg.provider && msg.model ? `${msg.provider}/${msg.model}` : String(msg.model ?? '')
        out.loaded = {
          model: modelName,
          tools: spec.readonly ? READONLY_TOOLS.split(',') : ['read', 'bash', 'edit', 'write'],
          mcp_servers: [],
          skills: [],
          plugins: [],
          claude_code_version: 'pi',
          permissionMode: spec.readonly ? 'readonly' : 'default',
        }
        lastAssistant = {
          stopReason: typeof msg.stopReason === 'string' ? msg.stopReason : undefined,
          errorMessage: typeof msg.errorMessage === 'string' ? msg.errorMessage : undefined,
          text: extractText(msg.content),
        }
        if (spec.budget?.usd !== undefined && out.usd >= spec.budget.usd) {
          hitMaxBudget = true
          child.kill('SIGTERM')
        }
      } else if (m.type === 'agent_end') {
        seenEnd = !m.willRetry
      } else if (m.type === 'agent_settled') {
        seenSettled = true
      }
    }

    // Strict LF-only framing per pi docs: Node's readline splits on U+2028/U+2029 inside JSON strings.
    const decoder = new StringDecoder('utf8')
    let buf = ''
    child.stdout.on('data', (chunk: Buffer) => {
      buf += decoder.write(chunk)
      for (let nl = buf.indexOf('\n'); nl !== -1; nl = buf.indexOf('\n')) {
        handleLine(buf.slice(0, nl))
        buf = buf.slice(nl + 1)
      }
    })
    child.stdout.on('end', () => {
      buf += decoder.end()
      if (buf) handleLine(buf)
    })

    const timer = spec.budget?.minutes === undefined ? undefined
      : setTimeout(() => { timedOut = true; child.kill('SIGTERM') }, spec.budget.minutes * 60_000)

    const onAbort = () => { cancelled = true; child.kill('SIGTERM') }
    spec.signal?.addEventListener('abort', onAbort, { once: true })

    child.on('error', (e) => { clearTimeout(timer); spec.signal?.removeEventListener('abort', onAbort); done({ ...out, ended: 'error', error: e.message }) })
    child.on('close', async (code) => {
      clearTimeout(timer)
      spec.signal?.removeEventListener('abort', onAbort)
      await finished(transcript).catch(() => {})
      if (failed) done({ ...out, ended: 'error', error: failed })
      else if (cancelled) done({ ...out, ended: 'cancelled', error: 'cancelled' })
      else if (timedOut) done({ ...out, ended: 'timeout', error: `hit its ${spec.budget?.minutes} minute budget` })
      else if (hitMaxTurns) done({ ...out, ended: 'max_turns' })
      else if (hitMaxBudget) done({ ...out, ended: 'max_budget' })
      else if (lastAssistant?.stopReason === 'error' || lastAssistant?.stopReason === 'aborted') {
        done({ ...out, ended: 'error', error: lastAssistant.errorMessage || lastAssistant.stopReason })
      } else if (!seenEnd && !seenSettled) {
        done({ ...out, ended: 'error', error: stderr.trim() || `pi exited with code ${code} and no result` })
      } else {
        if (spec.jsonSchema && lastAssistant) out.structured = parseStructured(lastAssistant.text)
        done({ ...out, ended: 'success' })
      }
    })
  })
}
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `node --test src/node/host-pi.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/node/host-pi.ts src/node/fixtures/fake-pi.mjs src/node/fixtures/fake-pi-agent.mjs src/node/host-pi.test.ts
git commit -m "feat: add headless pi host adapter with LF-only JSONL framing and tests"
```

---

### Task 3: Harness Model & Reasoning Discovery (`src/node/harnesses.ts`)

**Files:**
- Create: `src/node/harnesses.ts`
- Create: `src/node/harnesses.test.ts`

**Interfaces:**
- Consumes: `HarnessInfo`, `ModelOption` from `../api-types.ts`; `Effort` from `../core/model.ts`
- Produces:
  - `export function parsePiModels(stdout: string): ModelOption[]`
  - `export function parseAgyModels(stdout: string): ModelOption[]`
  - `export function listHarnesses(o?: { exec?: (bin: string, args: string[]) => Promise<string>; now?: () => number; ttlMs?: number; bypassCache?: boolean }): Promise<HarnessInfo[]>`

- [ ] **Step 1: Write the failing test `src/node/harnesses.test.ts`**

Create `src/node/harnesses.test.ts`:
```ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { listHarnesses, parseAgyModels, parsePiModels } from './harnesses.ts'

test('parsePiModels parses tabular pi --list-models output', () => {
  const out = [
    'provider      model                      context  max-out  thinking  images',
    'anthropic     claude-sonnet-4-6          1M       128K     yes       yes   ',
    'openai        gpt-4o                     128K     16.4K    no        yes   ',
    'ollama        qwen3.8:27b                128K     16.4K    yes       yes   ',
  ].join('\n')
  assert.deepEqual(parsePiModels(out), [
    { id: 'anthropic/claude-sonnet-4-6', label: 'claude-sonnet-4-6', provider: 'anthropic', thinking: true },
    { id: 'openai/gpt-4o', label: 'gpt-4o', provider: 'openai', thinking: false },
    { id: 'ollama/qwen3.8:27b', label: 'qwen3.8:27b', provider: 'ollama', thinking: true },
  ])
})

test('parseAgyModels parses tab-separated agy models output and skips header lines', () => {
  const out = [
    'Fetching available models...',
    'gemini-4-neon-high\tGemini 4 Neon (High)',
    'claude-sonnet-5-5-medium\tClaude Sonnet 5.5 (Medium)',
  ].join('\n')
  assert.deepEqual(parseAgyModels(out), [
    { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
    { id: 'claude-sonnet-5-5-medium', label: 'Claude Sonnet 5.5 (Medium)' },
  ])
})

test('listHarnesses returns all three harnesses and tolerates missing/failing CLIs', async () => {
  const calls: string[] = []
  const list = await listHarnesses({
    bypassCache: true,
    exec: async (bin) => {
      calls.push(bin)
      if (bin === 'pi') return 'provider model context max-out thinking images\nopenai gpt-5.4 272K 128K yes yes\n'
      throw new Error('ENOENT')
    },
  })
  assert.deepEqual(list.map((h) => h.id), ['claude', 'agy', 'pi'])
  assert.deepEqual(list[0]!.models.map((m) => m.id), ['haiku', 'sonnet', 'opus'])
  assert.deepEqual(list[1]!.models, [])
  assert.deepEqual(list[2]!.models, [{ id: 'openai/gpt-5.4', label: 'gpt-5.4', provider: 'openai', thinking: true }])
  assert.ok(list[2]!.efforts.includes('off'))
  assert.ok(!list[0]!.efforts.includes('off'))
  assert.equal(calls.length, 2)
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test src/node/harnesses.test.ts`
Expected: FAIL with `Cannot find module './harnesses.ts'`.

- [ ] **Step 3: Implement `src/node/harnesses.ts`**

Create `src/node/harnesses.ts`:
```ts
// Discovers available models and supported reasoning levels for each inner harness.
// Missing or slow CLIs degrade to an empty model list so the UI never blocks or 500s.
import { execFile } from 'node:child_process'
import type { HarnessInfo, ModelOption } from '../api-types.ts'
import type { Effort } from '../core/model.ts'

const CLAUDE_MODELS: ModelOption[] = [
  { id: 'haiku', label: 'Haiku' },
  { id: 'sonnet', label: 'Sonnet' },
  { id: 'opus', label: 'Opus' },
]
const STANDARD_EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max']
const PI_EFFORTS: Effort[] = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const DEFAULT_TTL_MS = 5 * 60_000
const CLI_TIMEOUT_MS = 5_000

export function parsePiModels(stdout: string): ModelOption[] {
  const models: ModelOption[] = []
  for (const raw of stdout.split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('provider ')) continue
    const cols = line.split(/\s+/)
    if (cols.length < 2) continue
    const [provider, model, , , thinking] = cols
    if (!provider || !model) continue
    models.push({
      id: `${provider}/${model}`,
      label: model,
      provider,
      ...(thinking === 'yes' || thinking === 'no' ? { thinking: thinking === 'yes' } : {}),
    })
  }
  return models
}

export function parseAgyModels(stdout: string): ModelOption[] {
  const models: ModelOption[] = []
  for (const raw of stdout.split('\n')) {
    const tab = raw.indexOf('\t')
    if (tab === -1) continue
    const id = raw.slice(0, tab).trim()
    const label = raw.slice(tab + 1).trim()
    if (id && label) models.push({ id, label })
  }
  return models
}

function runCli(bin: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { encoding: 'utf8', timeout: CLI_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      if (err) reject(err)
      else resolve(stdout)
    })
  })
}

let cached: { at: number; value: HarnessInfo[] } | undefined

export async function listHarnesses(o: {
  exec?: (bin: string, args: string[]) => Promise<string>
  now?: () => number
  ttlMs?: number
  bypassCache?: boolean
} = {}): Promise<HarnessInfo[]> {
  const now = o.now ?? Date.now
  const ttlMs = o.ttlMs ?? DEFAULT_TTL_MS
  if (!o.bypassCache && cached && now() - cached.at < ttlMs) return cached.value

  const exec = o.exec ?? runCli
  const [agyModels, piModels] = await Promise.all([
    exec('agy', ['models']).then(parseAgyModels).catch(() => [] as ModelOption[]),
    exec('pi', ['--list-models']).then(parsePiModels).catch(() => [] as ModelOption[]),
  ])

  const value: HarnessInfo[] = [
    { id: 'claude', label: 'Claude', efforts: STANDARD_EFFORTS, models: CLAUDE_MODELS },
    { id: 'agy', label: 'agy', efforts: STANDARD_EFFORTS, models: agyModels },
    { id: 'pi', label: 'pi', efforts: PI_EFFORTS, models: piModels },
  ]
  if (!o.bypassCache) cached = { at: now(), value }
  return value
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test src/node/harnesses.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/node/harnesses.ts src/node/harnesses.test.ts
git commit -m "feat: add harness model and reasoning-level discovery with parsers and cache"
```

---

### Task 4: Wire `pi`, `--model`, and `--effort` Through Executor, CLI, Launcher, and HTTP API

**Files:**
- Modify: `src/node/executor.ts:10-28,183-207,288-307`
- Modify: `src/node/cli.ts:19-46,169-184,348-385`
- Modify: `src/node/launch.ts:16-24`
- Modify: `src/node/api.ts:8-14,75-95,152-163`
- Test: `src/node/executor.test.ts`, `src/node/cli.test.ts`, `src/node/launch.test.ts`, `src/node/api.test.ts`

**Interfaces:**
- Consumes: `Harness`, `HARNESSES`, `HarnessInfo`, `StartOptions` from `../api-types.ts`; `Effort`, `EFFORTS` from `../core/model.ts`; `piHost` from `./host-pi.ts`; `listHarnesses` from `./harnesses.ts`.
- Produces:
  - `ExecutorDeps`: adds `harness?: Harness; model?: string; effort?: Effort`.
  - CLI: `graph run <file> [--harness claude|agy|pi] [--pi-bin <path>] [--model <model>] [--effort <level>]`.
  - HTTP API: `GET /api/harnesses` → `HarnessInfo[]`; `POST /api/projects/:p/runs` accepts `{ file, harness?, model?, effort? }`.

- [ ] **Step 1: Write failing tests across `executor.test.ts`, `cli.test.ts`, `launch.test.ts`, and `api.test.ts`**

Add to `src/node/executor.test.ts`:
```ts
test('run-level model and effort overrides apply to agent steps; judges keep their own model and no effort', async () => {
  const seen: SessionSpec[] = []
  const host: Host = {
    start: async (spec) => {
      seen.push(spec)
      if (!spec.jsonSchema) {
        const m = readFileSync(spec.instructionsFile, 'utf8').match(/write a JSON file to (\S+result\.json)/)
        if (m) writeFileSync(m[1]!, JSON.stringify({ status: 'done', summary: 'ok' }))
        return { session: 's1', ended: 'success', usd: 0.01, turns: 1 }
      }
      return { session: 'j1', ended: 'success', usd: 0.01, turns: 1, structured: { score: 1, reason: 'ok', citations: [] } }
    },
    resume: async () => ({ session: 's1', ended: 'success', usd: 0, turns: 1 }),
  }
  const routine: Routine = {
    name: 'override', trigger: { kind: 'manual' },
    blocks: [
      { id: 'work', kind: 'step', run: { kind: 'agent', role: 'builder', model: 'haiku', effort: 'low', prompt: 'go' } },
      { id: 'check', kind: 'gate', pass: { kind: 'judge', criteria: ['good'], inspects: ['files'], threshold: 0.5 } },
    ],
  }
  const { repo, folder } = makeRun(routine)
  const ex = createExecutor({ repo, run: folder, routine, host, ask: async () => true, harness: 'pi', model: 'openai/gpt-5.4', effort: 'xhigh', judgeUsd: 0.25 })
  await ex.step(routine.blocks[0] as Step, { outputs: {} })
  await ex.judge((routine.blocks[1] as Gate).pass as Extract<Condition, { kind: 'judge' }>, {})
  assert.equal(seen[0]!.model, 'openai/gpt-5.4')
  assert.equal(seen[0]!.effort, 'xhigh')
  assert.equal(seen[1]!.model, 'openai/gpt-5.4', 'pi drops the Claude `haiku` alias, so the run-level model replaces it')
  assert.equal(seen[1]!.effort, undefined, 'a judge never inherits the run-level effort')
})
```
Also pin, in the same file: a claude run with `--model opus` keeps judges on `haiku` with no effort, and a judge's own `model` always wins over the run-level model.
*(Note: use the existing helper in `executor.test.ts` that sets up a temp repo + `.lattice/roles/builder.md` + `createRun` — inspect `executor.test.ts` top lines when implementing.)*

Add to `src/node/cli.test.ts`:
```ts
test('graph run supports --harness pi, --model, and --effort', () => {
  const fakePiAgent = new URL('./fixtures/fake-pi-agent.mjs', import.meta.url).pathname
  chmodSync(fakePiAgent, 0o755)
  const t = setupRepo()
  const file = path.join(t.repo, '.lattice/routines/pi-test.json')
  writeFileSync(file, JSON.stringify({
    name: 'pi-test', trigger: { kind: 'manual' },
    blocks: [{ id: 'work', kind: 'step', run: { kind: 'agent', role: 'builder', prompt: 'hi', budget: { usd: 0.1 } }, out: ['done'] }],
  }))
  const r = t.cliRun(['run', file, '--json', '--harness', 'pi', '--pi-bin', fakePiAgent, '--model', 'openai/gpt-5.4', '--effort', 'high'])
  assert.equal(r.status, 0, r.stderr)
  const out = JSON.parse(r.stdout.trim())
  assert.equal(out.harness, 'pi')
  assert.equal(out.state, 'done')
  const manifest = JSON.parse(readFileSync(path.join(out.dir, 'work/1/manifest.json'), 'utf8'))
  assert.equal(manifest.harness, 'pi')
  assert.equal(manifest.model, 'openai/gpt-5.4')
  assert.equal(manifest.effort, 'high')

  const badEffort = t.cliRun(['run', file, '--effort', 'turbo'])
  assert.equal(badEffort.status, 1)
  assert.match(badEffort.stderr, /unknown effort/)
})
```

Add to `src/node/api.test.ts`:
- Test `GET /api/harnesses` returns the injected harness list.
- Test `POST /api/projects/:p/runs` accepts `{ file: 'tidy.json', harness: 'pi', model: 'openai/gpt-5.4', effort: 'high' }`, forwards `{ harness: 'pi', model: 'openai/gpt-5.4', effort: 'high' }` to `launcher.start`, and returns `400` on invalid `effort` (`'turbo'`) or non-string `model`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node --test src/node/executor.test.ts src/node/cli.test.ts src/node/launch.test.ts src/node/api.test.ts`
Expected: FAIL.

- [ ] **Step 3: Update `src/node/executor.ts`**

Import `Harness` from `../api-types.ts` and `Effort` from `../core/model.ts`.
In `ExecutorDeps`:
```ts
  harness?: Harness
  model?: string
  effort?: Effort
```
In `agent(...)`:
```ts
    const model = d.model ?? a.model
    const effort = d.effort ?? a.effort
    const spec: SessionSpec = {
      cwd: d.repo, prompt, instructionsFile, settings,
      pluginDir: settings === 'isolated' ? kit.pluginDir : undefined,
      hooks: settings === 'isolated' && Object.keys(kit.hooksJson).length > 0 ? kit.hooksJson : undefined,
      model, effort, budget: a.budget, transcript: path.join(dir, 'transcript.jsonl'), signal: ctx.signal,
    }
```
And in `baseManifest`, record `model, effort` instead of `a.model, a.effort`.

In `judge(...)`:
```ts
    // A judge's own model wins. Otherwise only a harness that cannot take the Claude `haiku` alias (pi drops it)
    // runs the run-level model. The run-level effort is never a judge's: reasoning level is the author's per-judge choice.
    const judgeModel = cond.model ?? ((harness === 'pi' || harness === 'agy' ? d.model : undefined) ?? JUDGE_MODEL)
    const out = await d.host.start({
      cwd, prompt, instructionsFile, settings: 'safe', model: judgeModel,
      pluginDir: cond.role && kits[cond.role] ? kits[cond.role].pluginDir : undefined,
      hooks: cond.role && kits[cond.role] && Object.keys(kits[cond.role].hooksJson).length > 0 ? kits[cond.role].hooksJson : undefined,
      addDirs, readonly: { deny },
      budget: { usd: d.judgeUsd }, jsonSchema: JUDGE_SCHEMA, tools: JUDGE_TOOLS,
      transcript: path.join(dir, 'transcript.jsonl'), signal,
    })
```
And in the judge manifest, record `model: judgeModel` plus `...(out.loaded?.model ? { loadedModel: out.loaded.model } : {})`, so the model the host really ran is visible beside the one requested. No `effort` key.

- [ ] **Step 4: Update `src/node/cli.ts`**

Import `* as piHost from './host-pi.ts'`, `HARNESSES, type Harness` from `../api-types.ts`, and `EFFORTS, type Effort` from `../core/model.ts`.
Update `USAGE`:
```ts
  '       graph run <file> [--yes] [--json] [--inbox] [--harness claude|agy|pi] [--model <model>] [--effort off|minimal|low|medium|high|xhigh|max] [--claude-bin <path>] [--agy-bin <path>] [--pi-bin <path>]\n' +
```
Add options to `parseArgs`:
```ts
        model: { type: 'string' },
        effort: { type: 'string' },
        'pi-bin': { type: 'string' },
```
Update `pickHost`:
```ts
function pickHost(harness: Harness, bins: { claude?: string; agy?: string; pi?: string }): Host {
  const base = harness === 'agy' ? agyHost : harness === 'pi' ? piHost : claudeHost
  const bin = bins[harness]
  return bin
    ? { start: (spec) => base.start({ ...spec, bin }), resume: (id, spec) => base.resume(id, { ...spec, bin }) }
    : base
}
```
Validate `harness` against `HARNESSES` and optional `effort` against `EFFORTS`:
```ts
  const rawHarness = args.values.harness ?? 'claude'
  if (!(HARNESSES as readonly string[]).includes(rawHarness)) {
    warn(`graph: unknown harness "${rawHarness}" (expected ${HARNESSES.join(', ')})\n${USAGE}`)
    return 1
  }
  const harness = rawHarness as Harness
  const rawEffort = args.values.effort
  if (rawEffort !== undefined && !(EFFORTS as readonly string[]).includes(rawEffort)) {
    warn(`graph: unknown effort "${rawEffort}" (expected ${EFFORTS.join(', ')})\n${USAGE}`)
    return 1
  }
  const effort = rawEffort as Effort | undefined
  const model = args.values.model?.trim() || undefined
```
Pass `bins` to `pickHost` and `model, effort` to `createExecutor`.

- [ ] **Step 5: Update `src/node/launch.ts` and `src/node/api.ts`**

In `src/node/launch.ts`:
```ts
export function createLauncher(o: { claudeBin?: string; agyBin?: string; piBin?: string } = {}): Launcher {
  const claude = o.claudeBin ?? 'claude'
  return {
    start(project, file, { harness, model, effort }) {
      if (!SAFE.test(file)) return Promise.reject(new Error(`"${file}" is not a routine file name`))
      const args = [
        CLI, 'run', path.join(project, '.lattice/routines', file), '--yes', '--json', '--inbox', '--harness', harness,
        ...(model ? ['--model', model] : []),
        ...(effort ? ['--effort', effort] : []),
        ...(o.claudeBin ? ['--claude-bin', o.claudeBin] : []),
        ...(o.agyBin ? ['--agy-bin', o.agyBin] : []),
        ...(o.piBin ? ['--pi-bin', o.piBin] : []),
      ]
```

In `src/node/api.ts`:
- Import `HARNESSES, type Harness, type HarnessInfo` from `../api-types.ts`, `EFFORTS, type Effort` from `../core/model.ts`, and `listHarnesses` from `./harnesses.ts`.
- Accept `harnesses?: () => Promise<HarnessInfo[]>` in `createApi` options (defaulting to `() => listHarnesses()`).
- Add route: `['GET', ['harnesses'], () => getHarnesses()]`.
- In `POST /api/projects/:p/runs`:
```ts
    ['POST', ['projects', ':p', 'runs'], ({ project, body }) => {
      const l = needLauncher()
      const file = field(body, 'file')
      const harness = field(body, 'harness') ?? 'claude'
      const rawModel = field(body, 'model')
      const rawEffort = field(body, 'effort')
      if (typeof file !== 'string') throw bad('file is required')
      if (typeof harness !== 'string' || !(HARNESSES as readonly string[]).includes(harness)) {
        throw bad(`harness must be ${HARNESSES.join(', ')}`)
      }
      if (rawModel !== undefined && typeof rawModel !== 'string') throw bad('model must be a string')
      if (rawEffort !== undefined && (typeof rawEffort !== 'string' || !(EFFORTS as readonly string[]).includes(rawEffort))) {
        throw bad(`effort must be one of ${EFFORTS.join(', ')}`)
      }
      const model = rawModel?.trim() || undefined
      const effort = rawEffort as Effort | undefined
      const dir = project()
      safe(file)
      if (!existsSync(path.join(dir, '.lattice', 'routines', file))) throw new HttpError(404, `no routine ${file} in ${dir}`)
      return l.start(dir, file, { harness: harness as Harness, ...(model ? { model } : {}), ...(effort ? { effort } : {}) })
    }],
```

- [ ] **Step 6: Run tests to verify they pass**

Run: `node --test src/node/executor.test.ts src/node/cli.test.ts src/node/launch.test.ts src/node/api.test.ts`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/node/executor.ts src/node/cli.ts src/node/launch.ts src/node/api.ts src/node/executor.test.ts src/node/cli.test.ts src/node/launch.test.ts src/node/api.test.ts
git commit -m "feat: wire pi harness, model, and effort overrides through CLI, executor, launcher, and API"
```

---

### Task 5: App Client & Toolbar (`pi` Harness, Model Picker, Reasoning Picker)

**Files:**
- Modify: `src/shell/client.ts:4,25-43`
- Modify: `src/shell/Toolbar.tsx:1-101`
- Modify: `src/shell/Shell.tsx:71-140,180-200,248-265`
- Modify: `src/shell/shell.css:56-68`
- Test: `src/shell/client.test.ts`

**Interfaces:**
- Consumes: `Harness`, `HarnessInfo`, `StartOptions` from `../api-types.ts`; `Effort` from `../core/model.ts`.
- Produces:
  - `api.harnesses(): Promise<HarnessInfo[]>`
  - `api.start(p: string, file: string, o: StartOptions | Harness = { harness: 'claude' }): Promise<{ run: string }>`
  - `reconcileStart(prev: StartOptions, nextHarness: Harness, harnesses?: HarnessInfo[]): StartOptions`

- [ ] **Step 1: Write failing tests in `src/shell/client.test.ts`**

Add to `src/shell/client.test.ts`:
```ts
test('api.harnesses fetches /api/harnesses and api.start sends model and effort when set', async () => {
  const f = stubFetch({ body: [] })
  try {
    await api.harnesses()
    await api.start('p', 'a.json', { harness: 'pi', model: 'openai/gpt-5.4', effort: 'high' })
    await api.start('p', 'a.json', { harness: 'pi' })
    assert.equal(f.sent[0]!.url, '/api/harnesses')
    assert.deepEqual(JSON.parse(f.sent[1]!.init.body as string), { file: 'a.json', harness: 'pi', model: 'openai/gpt-5.4', effort: 'high' })
    assert.deepEqual(JSON.parse(f.sent[2]!.init.body as string), { file: 'a.json', harness: 'pi' })
  } finally { f.restore() }
})

test('reconcileStart resets model on harness switch and drops unsupported effort', () => {
  const harnesses = [
    { id: 'claude' as const, label: 'Claude', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] as const, models: [{ id: 'sonnet', label: 'Sonnet' }] },
    { id: 'pi' as const, label: 'pi', efforts: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const, models: [{ id: 'openai/gpt-5.4', label: 'gpt-5.4', provider: 'openai' }] },
  ]
  assert.deepEqual(
    reconcileStart({ harness: 'pi', model: 'openai/gpt-5.4', effort: 'off' }, 'claude', harnesses as any),
    { harness: 'claude' },
  )
  assert.deepEqual(
    reconcileStart({ harness: 'pi', model: 'openai/gpt-5.4', effort: 'high' }, 'claude', harnesses as any),
    { harness: 'claude', effort: 'high' },
  )
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test src/shell/client.test.ts`
Expected: FAIL.

- [ ] **Step 3: Update `src/shell/client.ts`**

Import `Harness, HarnessInfo, StartOptions` from `../api-types.ts`.
Add `harnesses` and update `start`:
```ts
  harnesses: () => call<HarnessInfo[]>('GET', '/api/harnesses'),
  start: (p: string, file: string, o: StartOptions | Harness = { harness: 'claude' }) => {
    const opts = typeof o === 'string' ? { harness: o } : o
    return call<{ run: string }>('POST', `${root(p)}/runs`, {
      file, harness: opts.harness,
      ...(opts.model ? { model: opts.model } : {}),
      ...(opts.effort ? { effort: opts.effort } : {}),
    })
  },
```
Export `reconcileStart`:
```ts
/** Switching harness clears the previous harness's model and drops any reasoning level the new harness does not support. */
export function reconcileStart(prev: StartOptions, nextHarness: Harness, harnesses?: HarnessInfo[]): StartOptions {
  if (prev.harness === nextHarness) return prev
  const info = harnesses?.find((h) => h.id === nextHarness)
  const keepEffort = prev.effort && (!info || info.efforts.includes(prev.effort)) ? prev.effort : undefined
  return { harness: nextHarness, ...(keepEffort ? { effort: keepEffort } : {}) }
}
```

- [ ] **Step 4: Update `src/shell/Toolbar.tsx`, `src/shell/Shell.tsx`, and `src/shell/shell.css`**

In `src/shell/Toolbar.tsx`:
- Update `Start` to accept `harnesses?: HarnessInfo[]` and `onStart: (o: StartOptions) => Promise<void>`.
- Maintain `opts: StartOptions` state (`{ harness: 'claude' }`).
- On harness change: `setOpts((prev) => reconcileStart(prev, e.target.value as Harness, harnesses))`.
- Render three compact `<select className="btn">` controls:
  1. `aria-label="Harness"`: `Claude`, `agy`, `pi`.
  2. `aria-label="Model"`: `<option value="">Model: default</option>`, then options from the selected harness's `models` (grouped into `<optgroup label={provider}>` when models have a `provider` field, e.g. `pi`).
  3. `aria-label="Reasoning"`: `<option value="">Reasoning: default</option>`, then each `effort` in the selected harness's `efforts` (falling back to `['low', 'medium', 'high', 'xhigh', 'max']` before `harnesses` loads).
- Pass `harnesses` through `DesignBar` and `Again` / `RunBar`.

In `src/shell/Shell.tsx`:
- Fetch `harnesses` once in `Shell()` (`const [harnesses, setHarnesses] = useState<HarnessInfo[]>()` + `useEffect(() => { api.harnesses().then(setHarnesses).catch(() => {}) }, [])`).
- Pass `harnesses` to `DesignView`, `RunView`, `DesignBar`, `RunBar`, and `Inspector`.
- Update `onStart` calls to pass `opts` (`StartOptions`) directly to `api.start(project, file, opts)`.

In `src/shell/shell.css`:
- Add `max-width: 170px;` on `select.btn.model-pick` so long provider/model names stay compact on one toolbar row.

- [ ] **Step 5: Run tests and typecheck/build**

Run: `node --test src/shell/client.test.ts && npm run build`
Expected: PASS and clean Vite/TS build.

- [ ] **Step 6: Commit**

```bash
git add src/shell/client.ts src/shell/client.test.ts src/shell/Toolbar.tsx src/shell/Shell.tsx src/shell/shell.css
git commit -m "feat: add pi, model, and reasoning-level pickers to app toolbar"
```

---

### Task 6: Node Inspector Reasoning Selector, Model Suggestions, and Harness-Aware Manifest/Resume

**Files:**
- Modify: `src/shell/inspect.ts:90-113`
- Modify: `src/shell/Inspector.tsx:14-18,99-123,255-283,322-365`
- Test: `src/shell/inspector.test.ts`

**Interfaces:**
- Consumes: `HarnessInfo` from `../api-types.ts`; `EFFORTS` from `../core/model.ts`.
- Produces:
  - `resumeCommand(manifest: unknown, session?: string): string | undefined` exported from `src/shell/inspect.ts`
  - Harness-aware `manifestView(manifest)` heading/note in `src/shell/inspect.ts`
  - `Inspector` accepts optional `harnesses?: HarnessInfo[]` and renders `Reasoning` select + `<datalist>` on `Model` in `EditFields` and judge `ConditionEditor`.

- [ ] **Step 1: Write failing tests in `src/shell/inspector.test.ts`**

Add to `src/shell/inspector.test.ts`:
```ts
test('manifestView and resumeCommand adapt to pi and agy harnesses', () => {
  const pi = manifestView({ harness: 'pi', settings: 'isolated', loaded: { model: 'openai/gpt-5.4', tools: ['read', 'bash'], plugins: [], mcp_servers: [] } })
  assert.match(pi?.heading ?? '', /pi setup/)
  assert.equal(resumeCommand({ harness: 'pi', session: 's-pi' }), 'pi --session s-pi')
  assert.equal(resumeCommand({ harness: 'agy', session: 's-agy' }), 'agy --resume s-agy')
  assert.equal(resumeCommand({ harness: 'claude', session: 's-cl' }), 'claude --resume s-cl')
  assert.equal(resumeCommand(undefined, 's-fallback'), 'claude --resume s-fallback')
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test src/shell/inspector.test.ts`
Expected: FAIL.

- [ ] **Step 3: Update `src/shell/inspect.ts`**

In `src/shell/inspect.ts`:
- Read `harness` from `manifest` (`const harness = m?.harness === 'pi' ? 'pi' : m?.harness === 'agy' ? 'agy' : 'claude'`).
- Compute `heading`:
  - `safe`: `Judge session setup (${count(tools.length, 'tool')})`
  - `harness === 'pi'`: `Your pi setup (${count(tools.length, 'tool')})`
  - `harness === 'agy'`: `Your agy setup (${count(tools.length, 'tool')})`
  - default (`claude`): `Your Claude Code setup (${count(plugins.length, 'plugin')}, ${count(tools.length, 'tool')})`
- Export `resumeCommand`:
```ts
export function resumeCommand(manifest: unknown, session?: string): string | undefined {
  const m = manifest as { harness?: unknown; session?: unknown } | null | undefined
  const sid = session ?? (typeof m?.session === 'string' ? m.session : undefined)
  if (!sid) return undefined
  if (m?.harness === 'pi') return `pi --session ${sid}`
  if (m?.harness === 'agy') return `agy --resume ${sid}`
  return `claude --resume ${sid}`
}
```

- [ ] **Step 4: Update `src/shell/Inspector.tsx`**

- Pass optional `harnesses?: HarnessInfo[]` into `Inspector` → `EditFields` → `ConditionEditor`.
- Collect unique model options from `harnesses` into `<datalist id="lattice-models">`.
- In `TextField`, support an optional `list?: string` prop forwarded to `<input list={list} ... />`.
- In `EditFields` for `agent` steps:
  - Keep `Role` and `Model` (`list="lattice-models"`).
  - Add a `Reasoning` `<select>` bound to `block.run.effort ?? ''`:
    ```tsx
    <label className="insp-field">
      <span>Reasoning</span>
      <select value={block.run.effort ?? ''} onChange={(e) => set('run.effort', e.target.value || undefined)}>
        <option value="">Default</option>
        {EFFORTS.map((level) => <option key={level} value={level}>{level}</option>)}
      </select>
    </label>
    ```
- In `ConditionEditor` for `kind === 'judge'`:
  - Add `<TextField label="Model" value={value.model ?? ''} mono list="lattice-models" onSave={(m) => onChange({ ...value, model: m.trim() || undefined })} />`.
- In `AttemptView`:
  - Replace `const command = sid ? \`claude --resume ${sid}\` : undefined` with `const command = resumeCommand(manifest, session)`.

- [ ] **Step 5: Run full test suite and build**

Run: `npm test && npm run build`
Expected: All tests PASS (383+ tests) and `npm run build` succeeds with zero errors.

- [ ] **Step 6: Commit**

```bash
git add src/shell/inspect.ts src/shell/Inspector.tsx src/shell/inspector.test.ts src/shell/Shell.tsx
git commit -m "feat: add reasoning selector, model suggestions, and harness-aware inspector details"
```
