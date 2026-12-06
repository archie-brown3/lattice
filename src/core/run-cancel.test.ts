// Regression tests for the review of phase 6 Task A's runner: cancellation, throws, item keys, claims, spend.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Answer, Block, Routine, Step } from './model.ts'
import { check, iterations, judge, tests, type Effects } from './conditions.ts'
import { run, type Executor, type RunEvent } from './run.ts'

type StepFn = Executor['step']
const routine = (blocks: Block[], extra: Partial<Routine> = {}): Routine => ({ name: 'x', trigger: { kind: 'manual' }, blocks, ...extra })
const reader = (id: string, extra: Partial<Step> = {}): Step => ({ kind: 'step', id, run: { kind: 'agent', role: 'r', readonly: true }, ...extra })
const builder = (id: string): Step => ({ kind: 'step', id, run: { kind: 'agent', role: 'b' } })
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const person = { person: 'owner' }
const cont: Answer = { decision: 'continue', by: 'owner' }

function sandbox(step: StepFn, over: Partial<Executor> = {}) {
  const events: RunEvent[] = []
  const asked: { at: string; key?: string }[] = []
  const exec: Executor = {
    command: async () => ({ code: 0, output: '' }),
    judge: async () => ({ score: 1, reason: 'fine', citations: [{ source: 'file', path: 'n.md', quote: 'q' }] }),
    approve: async () => true,
    pin: async () => ({}),
    escalate: async (e) => { asked.push({ at: e.at, key: e.key }); return undefined },
    step,
    ...over,
  }
  return { exec, events, asked, emit: (e: RunEvent) => events.push(e), of: <T extends RunEvent['type']>(t: T) => events.filter((e): e is Extract<RunEvent, { type: T }> => e.type === t) }
}
const ok: StepFn = async () => ({ output: {} })
const slowFail: Partial<Effects> = { command: async () => { await sleep(30); return { code: 1, output: '' } } }
/** Branch `a` is slow to fail; branch `w` wins at once under `first`. */
const race = (a: Block[]) => routine([{ kind: 'parallel', id: 'p', join: 'first', branches: [a, [reader('w')]] }])

// ── finding 1: a cancelled candidate never escalates, exits or counts as needing a person ──
test('a cancelled candidate whose gate fails never escalates', async () => {
  const sb = sandbox(ok, slowFail)
  const res = await run(race([reader('a'), { kind: 'gate', id: 'g', pass: tests('t'), onFail: { to: person } }]), sb.exec, sb.emit)
  assert.equal(res.state, 'done')
  assert.deepEqual(sb.asked, [])
  assert.equal(sb.of('escalation').length, 0)
})

test('a cancelled candidate whose gate fails with stop emits no exit', async () => {
  const sb = sandbox(ok, slowFail)
  const res = await run(race([reader('a'), { kind: 'gate', id: 'g', pass: tests('t'), onFail: 'stop' }]), sb.exec, sb.emit)
  assert.equal(res.state, 'done')
  assert.equal(sb.of('exit').length, 0)
})

test('a cancelled candidate stops at its loop exit check and its branch condition', async () => {
  const loop: Block = { kind: 'loop', id: 'l', body: [reader('a')], until: tests('t'), limits: { iterations: 1 } }
  const sb = sandbox(ok, slowFail)
  assert.equal((await run(race([loop]), sb.exec, sb.emit)).state, 'done')
  assert.equal(sb.of('exit').length, 0, 'no limit exit from a cancelled loop')
  const sb2 = sandbox(ok, slowFail)
  await run(race([{ kind: 'branch', id: 'b', on: tests('t'), cases: { fail: [reader('x')] } }]), sb2.exec, sb2.emit)
  assert.equal(sb2.of('route').length, 0)
})

test('the signal reaches command and judge, and aborts when the winner is known', async () => {
  const seen: Record<string, AbortSignal | undefined> = {}
  const sb = sandbox(ok, {
    command: async (_c, signal) => { seen.command = signal; await sleep(30); return { code: 0, output: '' } },
    judge: async (_c, _seen, signal) => { seen.judge = signal; await sleep(30); return { score: 1, reason: '', citations: [] } },
  })
  await run(race([reader('a'), { kind: 'gate', id: 'g', pass: tests('t') }]), sb.exec, sb.emit)
  assert.equal(seen.command?.aborted, true)
  await run(race([reader('a'), { kind: 'gate', id: 'j', pass: judge(['c'], ['files']) }]), sb.exec, sb.emit)
  assert.equal(seen.judge?.aborted, true)
})

test('under first, a winner outranks a loser that already paused', async () => {
  const sb = sandbox(async (s) => (s.id === 'a' ? { escalate: { reason: 'stuck', to: person } } : (await sleep(20), { output: {} })))
  const r = routine([{ kind: 'parallel', id: 'p', join: 'first', branches: [[reader('a')], [reader('w')]] }])
  const res = await run(r, sb.exec, sb.emit)
  assert.equal(res.state, 'done')
  assert.equal((res.outputs.p as { winner: number }).winner, 1)
})

// ── finding 2: a throw fails its candidate, aborts the siblings, and the log always ends ──
test('a throw in one candidate fails it, cancels its sibling and ends the log', async () => {
  const sb = sandbox(async (s, ctx) => {
    if (s.id === 'slow') { await new Promise<void>((r) => ctx.signal?.addEventListener('abort', () => r())); return { output: {} } }
    return { output: {} }
  }, { command: async () => { throw new Error('boom') } })
  const r = routine([{ kind: 'parallel', id: 'p', branches: [[reader('slow')], [reader('b'), { kind: 'gate', id: 'g', pass: tests('t') }]] }])
  const res = await run(r, sb.exec, sb.emit)
  assert.equal(res.state, 'failed')
  assert.match(sb.of('exit').find((e) => e.state === 'failed')?.reason ?? '', /boom/)
  assert.ok(sb.of('step').some((e) => e.id === 'slow' && e.state === 'cancelled'))
  assert.deepEqual(sb.events.at(-1), { type: 'end', state: 'failed', usd: 0 })
})

test('a throw outside any candidate still ends the log', async () => {
  const sb = sandbox(ok, { pin: async () => { throw new Error('no disk') } })
  const r = routine([{ kind: 'loop', id: 'l', body: [reader('a')], until: tests('t'), limits: { iterations: 1 } }])
  const res = await run(r, sb.exec, sb.emit)
  assert.equal(res.state, 'failed')
  assert.match(sb.of('exit')[0].reason, /no disk/)
  assert.equal(sb.events.at(-1)?.type, 'end')
})

// ── finding 3: events and escalations inside a map item carry the item key ──
const gated = (id = 'g'): Block => ({ kind: 'gate', id, pass: tests('t'), onFail: { to: person } })
const fanOf = (body: Block[], extra: object = {}): Routine => routine([{ kind: 'map', id: 'fan', over: 'items', as: 'x', max: 5, concurrency: 5, body, ...extra } as Block])

test('escalations, answers and iterations inside map items carry the item key', async () => {
  const sb = sandbox(ok, { command: async () => ({ code: 1, output: '' }), escalate: async (e) => { sb.asked.push({ at: e.at, key: e.key }); return cont } })
  await run(fanOf([reader('w'), gated()]), sb.exec, sb.emit, { inputs: { items: [1, 2] } })
  assert.deepEqual(sb.asked.map((a) => a.key).sort(), ['fan[0]/', 'fan[1]/'])
  assert.deepEqual(sb.of('escalation').map((e) => e.item).sort(), ['fan[0]/', 'fan[1]/'])
  assert.deepEqual(sb.of('answer').map((e) => e.item).sort(), ['fan[0]/', 'fan[1]/'])
})

test('a top-level escalation has no key, and a nested map item carries its outer key', async () => {
  const sb = sandbox(ok, { command: async () => ({ code: 1, output: '' }) })
  await run(routine([reader('a'), gated()]), sb.exec, sb.emit)
  assert.equal(sb.asked[0].key, undefined)
  const inner: Block = { kind: 'map', id: 'in', over: 'x', as: 'y', max: 5, body: [reader('w')] }
  const sb2 = sandbox(ok)
  await run(fanOf([inner]), sb2.exec, sb2.emit, { inputs: { items: [[1], [2]] } })
  assert.deepEqual(sb2.of('item').filter((e) => e.map === 'in').map((e) => e.item).sort(), ['fan[0]/', 'fan[1]/'])
})

test('loop events inside a map item carry the item key', async () => {
  const loop: Block = { kind: 'loop', id: 'l', body: [reader('w')], until: iterations(1), limits: { iterations: 2 } }
  const sb = sandbox(ok)
  await run(fanOf([loop]), sb.exec, sb.emit, { inputs: { items: [1, 2] } })
  assert.deepEqual(sb.of('iteration').map((e) => e.item).sort(), ['fan[0]/', 'fan[1]/'])
  assert.deepEqual(sb.of('pinned').map((e) => e.item).sort(), ['fan[0]/', 'fan[1]/'])
})

// ── findings 4 and 5: who verifies what ──
const verified = (sb: ReturnType<typeof sandbox>) => sb.of('step').filter((e) => e.state === 'verified').map((e) => `${e.item ?? ''}${e.id}`)

test('a gate in one parallel branch does not verify another branch', async () => {
  const sb = sandbox(ok)
  await run(routine([{ kind: 'parallel', id: 'p', branches: [[builder('b')], [builder('a'), { kind: 'gate', id: 'g', pass: tests('t') }]] }]), sb.exec, sb.emit)
  assert.deepEqual(verified(sb), ['a'])
})

test('a branch hands its unverified claims back, so a gate after the parallel verifies them', async () => {
  const sb = sandbox(ok)
  await run(routine([{ kind: 'parallel', id: 'p', branches: [[builder('b')], [builder('a')]] }, { kind: 'gate', id: 'g', pass: tests('t') }]), sb.exec, sb.emit)
  assert.deepEqual(verified(sb).sort(), ['a', 'b'])
})

test('a gate after a map verifies the items\' claims with their item keys', async () => {
  const sb = sandbox(ok)
  await run(routine([{ kind: 'map', id: 'fan', over: 'items', as: 'x', max: 5, concurrency: 5, body: [builder('build')] }, { kind: 'gate', id: 'g', pass: tests('t') }]), sb.exec, sb.emit, { inputs: { items: [1, 2] } })
  assert.deepEqual(verified(sb).sort(), ['fan[0]/build', 'fan[1]/build'])
})

test('a gate inside a map item verifies only that item', async () => {
  const sb = sandbox(ok, { command: async () => ({ code: 0, output: '' }) })
  await run(fanOf([builder('build'), { kind: 'gate', id: 'g', pass: tests('t') }]), sb.exec, sb.emit, { inputs: { items: [1, 2] } })
  assert.deepEqual(verified(sb).sort(), ['fan[0]/build', 'fan[1]/build'])
})

test('ranking a best join verifies nothing on the enclosing scope', async () => {
  const sb = sandbox(async (_s, ctx) => ({ output: { n: ctx.outputs.x ?? 1 } }))
  const r = routine([builder('pre'), { kind: 'map', id: 'fan', over: 'items', as: 'x', max: 5, join: { best: check('candidate.n', '>=', 1) }, body: [reader('w')] }])
  await run(r, sb.exec, sb.emit, { inputs: { items: [1, 2] } })
  assert.deepEqual(verified(sb), [])
  assert.ok(sb.of('verdict').length >= 2, 'the ranking verdicts are still logged')
})

// ── finding 6: a join that fails always says why ──
test('any over an empty list fails with a reason; all over an empty list is ok', async () => {
  const sb = sandbox(ok)
  const res = await run(fanOf([reader('w')], { join: 'any' }), sb.exec, sb.emit, { inputs: { items: [] } })
  assert.equal(res.state, 'failed')
  assert.match(sb.of('exit').find((e) => e.at === 'fan')?.reason ?? '', /no candidate succeeded \(any of 0\)/)
  const sb2 = sandbox(ok)
  assert.equal((await run(fanOf([reader('w')]), sb2.exec, sb2.emit, { inputs: { items: [] } })).state, 'done')
})

test('a map with concurrency 0 fails with a reason', async () => {
  const sb = sandbox(ok)
  const res = await run(fanOf([reader('w')], { concurrency: 0 }), sb.exec, sb.emit, { inputs: { items: [1] } })
  assert.equal(res.state, 'failed')
  assert.match(sb.of('exit').find((e) => e.at === 'fan')?.reason ?? '', /no candidate succeeded/)
})

// ── finding 7: a loop's usd limit counts only its own scope ──
test('concurrent items do not trip each other\'s usd limit', async () => {
  const sb = sandbox(async () => { await sleep(5); return { output: {}, usd: 1 } })
  const loop: Block = { kind: 'loop', id: 'l', body: [reader('w')], until: iterations(2), limits: { iterations: 3, usd: 1.5 } }
  const res = await run(fanOf([loop]), sb.exec, sb.emit, { inputs: { items: [1, 2, 3] } })
  assert.equal(res.state, 'done')
  assert.equal(res.usd, 6)
  assert.ok(!sb.of('exit').some((e) => /spending limit/.test(e.reason)))
})

test('a loop after a map still limits on its own spend only', async () => {
  const sb = sandbox(async () => ({ output: {}, usd: 1 }))
  const loop: Block = { kind: 'loop', id: 'l', body: [reader('w2')], until: iterations(2), limits: { iterations: 3, usd: 1.5 } }
  const r = routine([{ kind: 'map', id: 'fan', over: 'items', as: 'x', max: 5, body: [reader('w')] }, loop])
  const res = await run(r, sb.exec, sb.emit, { inputs: { items: [1, 2, 3] } })
  assert.equal(res.state, 'done', 'the map\'s $3 is not the loop\'s')
})

// ── finding 8: a judge that spent and then threw is still counted ──
test('judge spend is counted when the judge throws', async () => {
  const sb = sandbox(ok, { judge: async () => { throw Object.assign(new Error('timeout'), { usd: 0.5 }) } })
  const res = await run(routine([reader('a'), { kind: 'gate', id: 'g', pass: judge(['c'], ['files']) }]), sb.exec, sb.emit)
  assert.equal(res.state, 'failed')
  assert.equal(res.usd, 0.5)
})

// ── finding 9: a retry from a candidate is a failure, with the gate's detail ──
test('a retry gate in a map item fails the item with the gate\'s detail', async () => {
  const sb = sandbox(ok, { command: async () => ({ code: 1, output: '' }) })
  const res = await run(fanOf([{ kind: 'gate', id: 'g', pass: tests('t') }]), sb.exec, sb.emit, { inputs: { items: [1, 2] } })
  assert.equal(res.state, 'failed')
  assert.ok(sb.of('exit').some((e) => e.at === 'g' && /failed \(exit 1\)/.test(e.reason)))
})
