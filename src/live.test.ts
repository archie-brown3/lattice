import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fresh, reduce } from './demo.ts'
import { callHref, joinId, roundLabel, toGraph } from './graph.ts'
import type { Routine } from './core/model.ts'
import { follow, legacyBase, markWaiting, parseLog, runStatus, toActions, type LogLine } from './live.ts'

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
  assert.equal(legacyBase('a b'), '/.lattice/runs/a%20b/')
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

const fixture = (f: string) => readFileSync(new URL(`./node/fixtures/blocks-run/${f}`, import.meta.url), 'utf8')
const blocksRoutine = JSON.parse(fixture('routine.json')) as Routine
const blocksLive = () => toActions(parseLog(fixture('log.jsonl')), -1).reduce(reduce, fresh())

test('route, item, join and call events reach the canvas state', () => {
  const live = blocksLive()
  assert.equal(live.routes.triage, 'feature')
  assert.deepEqual(live.items.tasks, { index: 2, of: 3 })
  assert.deepEqual(live.joins.designs, { join: 'best', ok: 3, of: 3, winner: 1 })
  assert.deepEqual(live.joins.sources, { join: 'any', ok: 1, of: 2 })
  assert.equal(live.calls.release, 'fixture-blocks-release')
  assert.equal(live.finished, 'done')
})

test('a branch that found no case keeps the value it looked for', () => {
  const l: LogLine[] = [{ seq: 0, at, event: { type: 'route', at: 'triage', case: null, value: 'Fix' } }]
  const live = toActions(l, -1).reduce(reduce, fresh())
  assert.equal(live.routes.triage, null)
  assert.equal(live.routeValues.triage, 'Fix')
})

test('a cancelled step shows as cancelled, not failed', () => {
  const live = blocksLive()
  assert.equal(live.states.slow, 'cancelled')
  assert.equal(live.states.slower, 'cancelled')
  assert.equal(live.states.web, 'failed')
  assert.equal(live.states.race, 'done')
})

test('toGraph draws cases, parallel branches and map joins', () => {
  const g = toGraph(blocksRoutine)
  const edge = (source: string, target: string) => g.edges.find((e) => e.source === source && e.target === target)
  // branch fans out into its cases, labelled by key, and every case tail merges into the next block
  assert.equal(edge('triage', 'fix')?.label, 'fix')
  assert.equal(edge('triage', 'build')?.label, 'feature')
  assert.equal(edge('triage', 'ask')?.label, 'else')
  assert.ok(edge('build', 'smoke'))
  for (const tail of ['fix', 'smoke', 'ask']) assert.ok(edge(tail, 'lint'), `${tail} → lint`)
  assert.equal(edge('build', 'lint'), undefined)
  // a parallel feeds each branch, each branch tail feeds its join, and the join is what follows
  assert.ok(edge('lint', 'lint-ts') && edge('lint', 'lint-css'))
  assert.ok(edge('lint-ts', joinId('lint')) && edge('lint-css', joinId('lint')))
  assert.ok(edge(joinId('lint'), 'sources'))
  assert.equal(edge('lint', 'sources'), undefined)
  assert.equal(g.nodes.find((n) => n.id === joinId('lint'))?.kind, 'join')
  // a map is a container whose last child is its join
  assert.deepEqual(g.maps.map((m) => m.id), ['tasks'])
  assert.equal(g.parentOf[joinId('tasks')], 'tasks')
  assert.equal(g.parentOf.implement, 'tasks')
  assert.ok(edge('implement', 'verify') && edge('verify', joinId('tasks')))
  assert.ok(edge('tasks', 'release'))
  assert.equal(g.nodes.filter((n) => n.kind === 'join').length, 5)
})

test('every id the fixture log mentions is drawn', () => {
  const g = toGraph(blocksRoutine)
  const drawn = new Set(g.order)
  for (const l of parseLog(fixture('log.jsonl'))) {
    const e = l.event
    const id = e.type === 'step' ? e.id : e.type === 'attempt' ? e.step : e.type === 'route' || e.type === 'join' || e.type === 'call' ? e.at : e.type === 'item' ? e.map : undefined
    if (id) assert.ok(drawn.has(id), `${id} is not on the canvas`)
  }
})

test('a called run links inside the project and environment when the page is in one, else by run id', () => {
  assert.equal(callHref('?project=p1&view=runs&run=parent&node=release', 'child 2'), '?project=p1&view=runs&run=child%202')
  assert.equal(callHref('?run=parent', 'child'), '?run=child')
  assert.equal(callHref('', 'child'), '?run=child')
  // The child runs on the same server as its parent, so a remote page keeps its environment.
  assert.equal(callHref('?env=vps-lon1&project=p1&view=runs&run=parent', 'child'), '?env=vps-lon1&project=p1&view=runs&run=child')
  assert.equal(callHref('?env=vps%20lon1&run=parent', 'child'), '?env=vps%20lon1&run=child')
  // `env=local` is the default and stays out of the address.
  assert.equal(callHref('?env=local&project=p1&view=runs&run=parent', 'child'), '?project=p1&view=runs&run=child')
})

test('when a run ends, a step still running reads cancelled: the log ended without it finishing', () => {
  let s = fresh()
  for (const a of [{ type: 'step', id: 'a', state: 'verified' }, { type: 'step', id: 'b', state: 'running' }, { type: 'step', id: 'c', state: 'waiting' }, { type: 'end', state: 'failed' }] as const) s = reduce(s, a)
  assert.deepEqual(s.states, { a: 'verified', b: 'cancelled', c: 'waiting' })
})

test('a run stopped from the app reads Stopped, not "Run stopped: failed"', () => {
  let s = fresh()
  s = reduce(s, { type: 'exit', at: 'loop', state: 'failed', reason: 'stopped from the app' })
  s = reduce(s, { type: 'end', state: 'failed' })
  assert.deepEqual(runStatus(s, { runId: 'r' }, 5), { text: 'Stopped', state: 'idle' })
  const failed = reduce(reduce(fresh(), { type: 'exit', at: 'loop', state: 'failed', reason: 'tests failed' }), { type: 'end', state: 'failed' })
  assert.equal(runStatus(failed, { runId: 'r' }, 5).text, 'Run stopped: failed')
})

test('a gate with an open approval question shows waiting, and the run says it is waiting', () => {
  const live = reduce(fresh(), { type: 'step', id: 'gate', state: 'running' })
  assert.equal(markWaiting(live, 'gate').states.gate, 'waiting')
  assert.equal(markWaiting(live, undefined), live)
  const done = reduce(fresh(), { type: 'step', id: 'gate', state: 'done' })
  assert.equal(markWaiting(done, 'gate').states.gate, 'done') // only a running block waits
  assert.deepEqual(runStatus(live, { runId: 'r', waitingOn: 'gate' }, 30), { text: 'Waiting on your review', state: 'waiting' })
})

test('a loop whose exit held says so in its header', () => {
  assert.equal(roundLabel(undefined, 3), 'up to 3 rounds')
  assert.equal(roundLabel(1, 3), 'round 1 of 3')
  assert.equal(roundLabel(1, 3, 'done'), 'Done · round 1 of 3')
  assert.equal(roundLabel(3, 3, 'limit'), 'Hit limit · round 3 of 3')
})
