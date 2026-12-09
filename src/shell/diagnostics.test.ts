import assert from 'node:assert/strict'
import test from 'node:test'
import type { BlockRun } from '../api-types.ts'
import { reduce, fresh, type Action } from '../demo.ts'
import type { RunState } from '../core/model.ts'
import { attemptRows, attemptStats, historyOf, nowText, resultWords, wholeLines, shownRows, stateLine } from './diagnostics.ts'

const failure = { code: 'result-missing' as const, source: 'agent-contract' as const, summary: 'no result', rawError: 'x' }
const start = (n: number, ts: number): Action => ({ type: 'attempt-start', step: 'v', n, dir: `v/${n}`, ts })
const end = (n: number, ts: number, usd: number, failed = false): Action => ({ type: 'attempt', step: 'v', attempt: { n, usd, dir: `v/${n}`, ended: 'success', ...(failed ? { failure } : {}) }, ts })
const live = (...a: Action[]) => a.reduce(reduce, fresh())

test('attempt rows carry iteration, time, cost and failure; stats and the usual time count finished ones', () => {
  const l = live({ type: 'iteration', loop: 'b', n: 1 }, start(1, 1000), end(1, 61_000, 0.1), { type: 'iteration', loop: 'b', n: 2 }, start(2, 70_000), end(2, 80_000, 0.2, true), start(3, 90_000))
  const rows = attemptRows(l, 'v', true, 100_000)
  assert.deepEqual(rows.map((r) => [r.n, r.iteration, r.state, r.ms]), [[1, 1, 'done', 60_000], [2, 2, 'failed', 10_000], [3, 2, 'running', 10_000]])
  assert.deepEqual(attemptStats(rows), { attempts: 3, finished: 1, usd: 0.30000000000000004, ms: 80_000, usual: 60_000 })
  assert.equal(stateLine(rows, 'running'), 'Running · attempt 3 · 10s so far, usually 1m 00s')
  // A run that is no longer going has no running attempt, only one that never finished.
  assert.equal(attemptRows(l, 'v', false, 100_000)[2]!.state, 'stopped')
})

test('the state line says which attempt failed, and claimed is not verified', () => {
  const rows = attemptRows(live(start(1, 0), end(1, 1000, 0, true)), 'v', false, 0)
  assert.equal(stateLine(rows, 'failed'), 'Failed on attempt 1 of 1')
  assert.equal(stateLine([], 'claimed'), 'Claimed, not verified')
})

test('a long loop shows the latest three attempts and every earlier failure, newest first', () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({ n: i + 1, state: i === 1 ? 'failed' as const : 'done' as const }))
  assert.deepEqual(shownRows(rows).map((r) => r.n), [10, 9, 8, 2])
  assert.deepEqual(shownRows(rows.slice(0, 3)).map((r) => r.n), [3, 2, 1])
})

test('only runs marked real count across runs; dry and unmarked ones are reported, not counted', () => {
  const row = (state: RunState, dry?: boolean): BlockRun => ({ run: state + dry, started: '', state, attempts: 1, failed: 0, ...(dry === undefined ? {} : { dry }) })
  const h = historyOf([row('claimed', false), row('failed', false), row('running', false), row('idle', false), row('verified', true), row('verified')])
  assert.deepEqual([h.finished, h.ended, h.dry, h.unmarked], [1, 2, 1, 1])
  assert.deepEqual(h.runs.map((r) => r.state), ['claimed', 'failed', 'running'])
})

test('a result reads as words, never JSON', () => {
  assert.deepEqual(resultWords({ status: 'done', summary: 'Did it', outputs: { task: 3, commits: ['a', 'b'], more: { ok: true } } }),
    { summary: 'Did it', outputs: [['task', '3'], ['commits', 'a, b'], ['more', 'ok: true']] })
  assert.equal(resultWords(undefined), undefined)
})

test('the Now line names the tool and what it is on, never raw JSON', () => {
  assert.equal(nowText({ kind: 'tool', text: 'tool bash {"command":"npm test -- a.test.ts","timeout":60}' }), 'bash: npm test -- a.test.ts')
  assert.equal(nowText({ kind: 'tool', text: 'tool read {\n  "path": "src/a.ts",\n  "limit": 5\n}' }), 'read: src/a.ts')
  assert.equal(nowText({ kind: 'tool', text: 'tool bash {"command":"cd /a/b && npm run build"}' }), 'bash: npm run build')
  assert.equal(nowText({ kind: 'tool', text: 'tool todo {"items":[]}' }), 'todo')
  assert.equal(nowText({ kind: 'thinking', text: 'thinking: check the\nfixtures' }), 'thinking: check the fixtures')
})

test('a stopped session is not a failure', () => {
  const cancelled = { ...failure, code: 'harness-cancelled' as const }
  const l = live(start(1, 0), { type: 'attempt', step: 'v', attempt: { n: 1, usd: 0, dir: 'v/1', ended: 'cancelled', failure: cancelled }, ts: 1000 })
  const [row] = attemptRows(l, 'v', false, 0)
  assert.deepEqual([row!.state, row!.failure], ['stopped', undefined])
})

test('a transcript line split across two polls is read whole, never as a fragment', () => {
  const line = '{"type":"message_end","message":{"role":"assistant","content":[]}}\n'
  const first = wholeLines('', `{"type":"turn_start"}\n${line.slice(0, 20)}`)
  assert.deepEqual(first, { text: '{"type":"turn_start"}\n', rest: line.slice(0, 20) })
  assert.deepEqual(wholeLines(first.rest, line.slice(20)), { text: line, rest: '' })
  assert.deepEqual(wholeLines('{"a":', '1'), { text: '', rest: '{"a":1' })
})
