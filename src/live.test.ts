import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fresh, reduce } from './demo.ts'
import { callHref, joinId, roundLabel, toGraph } from './graph.ts'
import type { Routine } from './core/model.ts'
import { follow, legacyBase, markWaiting, parseLog, runFailure, runStatus, toActions, type LogLine } from './live.ts'
import type { FailureInfo } from './core/failures.ts'
import type { RunSummary } from './api-types.ts'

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
    { type: 'attempt', step: 'actuator', attempt, ts: Date.parse(at) },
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

// ── The error banner's failure: only a run that ended failed has one ──

const authFailure = (): FailureInfo => ({
  code: 'harness-auth', source: 'inner-harness', summary: 'Authentication failed for claude', rawError: '401 Unauthorized',
})
/** A summary as the runs list serves it; only the fields the banner reads matter here. */
const summary = (status: RunSummary['status'], failure?: FailureInfo): RunSummary => ({
  id: 'r1', routine: 'tidy', status, started: at, usd: 0, questions: 0, ...(failure ? { failure } : {}),
})

test('a failed run shows the failure it reported', () => {
  const live = { ...fresh(), finished: 'failed', failures: [authFailure()] }
  assert.deepEqual(runFailure(live, summary('failed')), authFailure())
})

test('a run that ended done shows no banner, even when a block inside it failed', () => {
  // A `parallel`/`map` join can fail one candidate and still succeed; a loop iteration can fail a gate and retry.
  const live = {
    ...fresh(), finished: 'done', failures: [authFailure()],
    exits: { candidate: { state: 'failed', reason: 'Authentication failed for claude' } },
  }
  assert.equal(runFailure(live, summary('done')), undefined)
  assert.equal(runFailure(live, summary('done', authFailure())), undefined)
})

test('a limit, paused or stopped end never turns into an error banner', () => {
  const failures = { failures: [authFailure()] }
  assert.equal(runFailure({ ...fresh(), finished: 'limit', ...failures }, summary('limit')), undefined)
  assert.equal(runFailure({ ...fresh(), finished: 'paused', ...failures }, summary('paused')), undefined)
  // A Stop ends the log failed, and its cancelled session reports a failure; it is still a stop, not an error.
  const stopped = {
    ...fresh(), finished: 'failed', ...failures,
    exits: { work: { state: 'failed', reason: 'stopped from the app' } },
  }
  assert.equal(runFailure(stopped, summary('stopped')), undefined)
  // Even when the summary has not caught up, the log's own stop lines are enough.
  assert.equal(runFailure(stopped, summary('failed')), undefined)
})

test('a cold-opened failed run reads its failure from the summary', () => {
  // No log polled yet: the end line is missing, so the summary is what says how the run ended.
  assert.deepEqual(runFailure(fresh(), summary('failed', authFailure())), authFailure())
})

test('a running run shows no banner until it ends', () => {
  const live = { ...fresh(), failures: [authFailure()] }
  assert.equal(runFailure(live, summary('running')), undefined)
  assert.equal(runFailure(live), undefined)
})

test('an old failed run with no reported failure still gets a readable one from its failed exit', () => {
  const live = { ...fresh(), finished: 'failed', exits: { work: { state: 'failed', reason: 'claude exited with code 1' } } }
  assert.deepEqual(runFailure(live, summary('failed')), {
    code: 'runner-crash', source: 'outer-harness', at: 'work',
    summary: 'Step "work" did not finish', rawError: 'claude exited with code 1',
    hint: 'Open the logs to see what the step reported before it stopped.',
  })
})

test('the fold files each attempt under the loop iteration it ran in, and what the check said', () => {
  const ev = (event: LogLine['event'], seq = 0): LogLine => ({ seq, at, event })
  const log = [
    ev({ type: 'attempt-start', step: 'preflight', n: 1, dir: 'preflight/1' }),
    ev({ type: 'iteration', loop: 'build', n: 1 }),
    ev({ type: 'attempt-start', step: 'implement', n: 1, dir: 'implement/1' }),
    ev({ type: 'attempt', step: 'implement', attempt: { n: 1, usd: 0, dir: 'implement/1', ended: 'success' } }),
    ev({ type: 'attempt-start', step: 'verify', n: 1, dir: 'verify/1' }),
    ev({ type: 'attempt', step: 'verify', attempt: { n: 1, usd: 0, dir: 'verify/1', ended: 'error' } }),
    ev({ type: 'verdict', at: 'build', verdict: { pass: false, authority: 'deterministic', detail: 'not yet' } }),
    ev({ type: 'iteration', loop: 'build', n: 2 }),
    ev({ type: 'attempt-start', step: 'implement', n: 2, dir: 'implement/2' }),
    ev({ type: 'verdict', at: 'build', verdict: { pass: true, authority: 'deterministic', detail: 'done' } }),
    ev({ type: 'attempt-start', step: 'summarize', n: 1, dir: 'summarize/1' }),
  ]
  const s = toActions(log, -1).reduce(reduce, fresh())
  assert.deepEqual(s.rounds, [
    { loop: 'build', n: 1, attempts: [{ step: 'implement', n: 1, ended: 'success' }, { step: 'verify', n: 1, ended: 'error' }], check: { pass: false, detail: 'not yet' }, closed: true },
    // A passing check closes the loop (all its iterations): the step after it, and the one before the first iteration, belong to no iteration.
    { loop: 'build', n: 2, attempts: [{ step: 'implement', n: 2 }], check: { pass: true, detail: 'done' }, closed: true },
  ])
})

test('an attempt whose session exited cleanly but carries a failure counts as failed in its iteration', () => {
  const failure: FailureInfo = { code: 'result-missing', source: 'agent-contract', at: 'verify', summary: 'no result', rawError: '', hint: '' }
  const log: LogLine[] = [
    { seq: 0, at, event: { type: 'iteration', loop: 'build', n: 1 } },
    { seq: 1, at, event: { type: 'attempt-start', step: 'verify', n: 1, dir: 'verify/1' } },
    { seq: 2, at, event: { type: 'attempt', step: 'verify', attempt: { n: 1, usd: 0, dir: 'verify/1', ended: 'success', failure } } },
  ]
  assert.equal(toActions(log, -1).reduce(reduce, fresh()).rounds[0]!.attempts[0]!.ended, 'error')
})

test('attempt timing: start and end come from the log line times, cost from the attempt', () => {
  const lines = [
    { seq: 0, at: '2026-12-09T10:00:00.000Z', event: { type: 'attempt-start' as const, step: 'build', n: 1, dir: 'build/1' } },
    { seq: 1, at: '2026-12-09T10:01:12.000Z', event: { type: 'attempt' as const, step: 'build', attempt: { n: 1, usd: 0.5, dir: 'build/1', ended: 'success' } } },
  ]
  const live = toActions(lines, -1).reduce(reduce, fresh())
  assert.deepEqual(live.timing['build#1'], { start: Date.parse(lines[0]!.at), end: Date.parse(lines[1]!.at), usd: 0.5, ended: 'success' })
})

test('every attempt keeps its own cost, ending and failure, not only the latest', () => {
  const failure: FailureInfo = { code: 'result-missing', source: 'agent-contract', summary: 'no result', rawError: 'x' }
  const live = [
    { type: 'attempt' as const, step: 'v', attempt: { n: 1, usd: 0.1, dir: 'v/1', ended: 'success', failure } },
    { type: 'attempt' as const, step: 'v', attempt: { n: 2, usd: 0.2, dir: 'v/2', ended: 'success' } },
  ].reduce(reduce, fresh())
  assert.deepEqual(live.timing['v#1'], { usd: 0.1, ended: 'error', failure })
  assert.deepEqual(live.timing['v#2'], { usd: 0.2, ended: 'success' })
})
