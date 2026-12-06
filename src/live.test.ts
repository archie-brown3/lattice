import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fresh, reduce } from './demo.ts'
import { follow, legacyBase, parseLog, toActions, type LogLine } from './live.ts'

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

test('guardrail events reach the canvas state', () => {
  const gLines: LogLine[] = [
    { seq: 0, at, event: { type: 'pinned', loop: 'fix', files: ['routine.json', 'tests/a.test.ts'], missing: ['nope/**'] } },
    { seq: 1, at, event: { type: 'pin-changed', loop: 'fix', changed: ['tests/a.test.ts'] } },
    { seq: 2, at, event: { type: 'escalation', at: 'work', reason: 'which db?', to: { person: 'owner' } } },
    { seq: 3, at, event: { type: 'answer', at: 'work', answer: { decision: 'continue', note: 'sqlite', by: 'owner' } } },
  ]
  const live = toActions(gLines, -1).reduce(reduce, fresh())
  assert.deepEqual(live.pins.fix, { files: 2, missing: ['nope/**'], changed: ['tests/a.test.ts'] })
  assert.deepEqual(live.escalations.work, { reason: 'which db?', answer: { decision: 'continue', note: 'sqlite', by: 'owner' } })
  assert.equal(live.states.work, 'waiting')
})

test('a paused exit leaves the loop paused, not failed, and end finishes the run paused', () => {
  const pLines: LogLine[] = [
    { seq: 0, at, event: { type: 'exit', at: 'fix', state: 'paused', reason: 'escalation unanswered' } },
    { seq: 1, at, event: { type: 'end', state: 'paused' } },
  ]
  const live = toActions(pLines, -1).reduce(reduce, fresh())
  assert.equal(live.states.fix, 'paused')
  assert.equal(live.exits.fix.state, 'paused')
  assert.equal(live.finished, 'paused')
})

test('follow polls the given base', async () => {
  const urls: string[] = []
  const real = globalThis.fetch
  globalThis.fetch = (async (u: string) => { urls.push(String(u)); return new Response('') }) as typeof fetch
  try {
    const stop = follow('/api/projects/p/runs/r/', () => {})
    await new Promise((r) => setTimeout(r, 20))
    stop()
  } finally { globalThis.fetch = real }
  assert.equal(urls[0], '/api/projects/p/runs/r/log.jsonl')
})

test('legacyBase is the run folder served by the dev server', () => {
  assert.equal(legacyBase('a b'), '/.gw/runs/a%20b/')
})

test('follow handles a 200k-line log without overflowing the call stack', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const count = 200_000
  const chunk = Array.from({ length: count }, (_, seq) =>
    `{"seq":${seq},"at":"${at}","event":{"type":"step","id":"s","state":"running"}}`,
  ).join('\n')
  const nextLine = `\n{"seq":${count},"at":"${at}","event":{"type":"end","state":"done"}}`
  let polls = 0
  let seen = 0
  const real = globalThis.fetch
  globalThis.fetch = (async () => {
    const n = ++polls
    return { text: async () => (n === 1 ? chunk : chunk + nextLine) } as Response
  }) as typeof fetch
  try {
    const stop = follow('/api/projects/p/runs/r/', () => { seen++ })
    await new Promise((r) => setImmediate(r))
    t.mock.timers.tick(500)
    await new Promise((r) => setImmediate(r))
    stop()
  } finally { globalThis.fetch = real }
  assert.equal(polls, 2)
  assert.equal(seen, count + 1)
})
