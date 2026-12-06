import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseLog, toActions, type LogLine } from './live.ts'

const at = '2026-12-06T10:00:00.000Z'
const attempt = { n: 2, session: 's1', usd: 0.42, dir: 'work/2', ended: at }
const lines: LogLine[] = [
  { seq: 0, at, event: { type: 'step', id: 'actuator', state: 'running' } },
  { seq: 1, at, event: { type: 'attempt', step: 'actuator', attempt } },
  { seq: 2, at, event: { type: 'step', id: 'actuator', state: 'claimed' } },
  { seq: 3, at, event: { type: 'exit', at: 'loop-review', state: 'limit', reason: 'hit its limit of 5 iterations' } },
  { seq: 4, at, event: { type: 'end', state: 'limit' } },
]

test('log lines map to the demo actions', () => {
  assert.deepEqual(toActions(lines, -1), [
    { type: 'step', id: 'actuator', state: 'running' },
    { type: 'attempt', step: 'actuator', attempt },
    { type: 'step', id: 'actuator', state: 'claimed' },
    { type: 'exit', at: 'loop-review', state: 'limit', reason: 'hit its limit of 5 iterations' },
    // The runner's own last line tells the canvas the run is over.
    { type: 'end', state: 'limit' },
  ])
})

test('only the end line ends the run, not a loop that exits', () => {
  const l: LogLine[] = [{ seq: 0, at, event: { type: 'exit', at: 'loop-review', state: 'limit', reason: 'x' } }]
  assert.deepEqual(toActions(l, -1).map((a) => a.type), ['exit'])
})

test('lines already seen are skipped', () => {
  assert.deepEqual(toActions(lines, 1).map((a) => a.type), ['step', 'exit', 'end'])
})

test('a torn last line is not read yet', () => {
  const text = lines.slice(0, 2).map((l) => JSON.stringify(l)).join('\n') + '\n{"seq":2,"at":'
  assert.deepEqual(parseLog(text).map((l) => l.seq), [0, 1])
})

test('a page that is not a log (the dev server fallback) reads as no lines', () => {
  assert.deepEqual(parseLog('<!doctype html>\n<html></html>'), [])
})
