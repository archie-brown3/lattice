import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Answer, Citation, Parallel, Routine, Step } from './model.ts'
import { all, approval, check, evaluate, iterations, judge, tests, type Effects } from './conditions.ts'
import { validate } from './validate.ts'
import { run, type Attempt, type Executor, type RunEvent } from './run.ts'
import type { FailureInfo } from './failures.ts'
import { fresh, reduce, type Action } from '../demo.ts'
import { effectMigration, featureFactory } from './examples.ts'

const cite: Citation = { source: 'file', path: 'notes.md', quote: 'fine' }
const effects = (over: Partial<Effects> = {}): Effects => ({
  command: async () => ({ code: 0, output: '' }),
  judge: async () => ({ score: 1, reason: 'fine', citations: [cite] }),
  approve: async () => true,
  ...over,
})
const agent = (id: string, extra: Partial<Step> = {}): Step => ({ kind: 'step', id, run: { kind: 'agent', role: 'builder' }, ...extra })
/** Pin and escalate for tests that don't care: nothing pinned, no one answers. */
const idle = { pin: async () => ({}), escalate: async () => undefined }
const rules = (r: Routine) => validate(r).map((i) => `${i.level}:${i.rule}:${i.at}`)

test('the shipped examples have no errors', () => {
  for (const r of [effectMigration, featureFactory]) {
    assert.deepEqual(validate(r).filter((i) => i.level === 'error'), [], r.name)
  }
})

test('a loop needs an exit and a hard limit', () => {
  const r = { name: 'x', trigger: { kind: 'manual' }, blocks: [{ kind: 'loop', id: 'l', body: [agent('a')], limits: { iterations: 0 } }] } as unknown as Routine
  assert.ok(rules(r).includes('error:loop-exit:l'))
  assert.ok(rules(r).includes('error:loop-limit:l'))
})

test('references must name an earlier step, and ids are unique', () => {
  const r: Routine = { name: 'x', trigger: { kind: 'manual' }, blocks: [
    agent('a', { in: ['later.out'] }),
    { kind: 'gate', id: 'a', pass: check('nowhere.n', '==', 1) },
  ] }
  const got = rules(r)
  assert.ok(got.includes('error:unknown-ref:a'))
  assert.ok(got.includes('error:unique-id:a'))
})

test('factory principles show up as warnings', () => {
  const loop = (until: ReturnType<typeof iterations>, body: Step[] = [agent('a')], pin?: string[]): Routine =>
    ({ name: 'x', trigger: { kind: 'manual' }, blocks: [{ kind: 'loop', id: 'l', body, until, limits: { iterations: 3 }, pin }] })
  assert.ok(rules(loop(judge(['good'], ['files'], ['a']))).includes('warning:judge-only:l'))
  assert.ok(rules(loop(iterations(3))).includes('warning:count-only:l'))
  assert.ok(rules(loop(iterations(3))).includes('warning:back-pressure:l'))
  assert.ok(rules(loop(all(tests('t'), approval('@me')))).includes('warning:flow-control:l'))
  assert.ok(!rules(loop(all(tests('t'), judge(['good'], ['files'], ['a'])), [agent('a')], ['t/**'])).some((r) => r.startsWith('warning')))
})

test('all() checks the cheapest authority first and stops at the first failure', async () => {
  let judged = false
  const v = await evaluate(all(judge(['good'], ['files'], ['a']), tests('pnpm test')), {
    iteration: 1, outputs: { a: { diff: 'x' } },
    effects: effects({ command: async () => ({ code: 1, output: '' }), judge: async () => { judged = true; return { score: 1, reason: '', citations: [cite] } } }),
  })
  assert.equal(v.pass, false)
  assert.equal(judged, false, 'a failing test should not cost a judge call')
  assert.equal(v.children?.[0].label, '`pnpm test` passes')
})

test('a judge with nothing to look at reports insufficient evidence', async () => {
  const v = await evaluate(judge(['good'], ['files'], ['a.diff']), { iteration: 1, outputs: {}, effects: effects() })
  assert.equal(v.pass, false)
  assert.match(v.detail, /insufficient evidence/)
})

// A tiny scripted world for the runner.
function world(script: { tests?: number[]; judge?: number[]; items?: number } = {}) {
  const testCodes = [...(script.tests ?? [])]
  const scores = [...(script.judge ?? [])]
  let left = script.items ?? 0
  const events: RunEvent[] = []
  const seenInputs: Record<string, unknown>[] = []
  const exec: Executor = {
    ...effects({
      command: async () => ({ code: testCodes.shift() ?? 0, output: '' }),
      judge: async () => ({ score: scores.shift() ?? 1, reason: 'scripted', citations: [cite] }),
    }),
    pin: async () => ({}),
    escalate: async () => undefined,
    step: async (s, ctx) => {
      seenInputs.push({ id: s.id, feedback: (ctx.outputs['fix'] as Record<string, unknown> | undefined)?.feedback })
      if (s.id === 'sensor') return { output: { count: left } }
      if (s.id === 'act') { left--; return { output: { diff: `round ${ctx.iteration}` }, usd: 0.5 } }
      return { output: { diff: `round ${ctx.iteration}` }, usd: 0.5 }
    },
  }
  return { exec, events, seenInputs, emit: (e: RunEvent) => events.push(e) }
}

test('a loop exits when its until holds, hands failures back as feedback, and verifies claimed work', async () => {
  const w = world({ tests: [1, 0] })
  const r: Routine = { name: 'x', trigger: { kind: 'manual' }, blocks: [
    { kind: 'loop', id: 'fix', body: [agent('build', { in: ['fix.feedback'] })], until: tests('pnpm test'), limits: { iterations: 5 } },
  ] }
  const res = await run(r, w.exec, w.emit)
  assert.equal(res.state, 'done')
  assert.equal(w.events.filter((e) => e.type === 'iteration').length, 2)
  assert.match(String(w.seenInputs[1].feedback), /failed \(exit 1\)/, 'round 2 sees why round 1 failed')
  const states = w.events.flatMap((e) => (e.type === 'step' && e.id === 'build' ? [e.state] : []))
  assert.deepEqual(states.slice(-2), ['claimed', 'verified'])
})

test('hitting a limit is flagged, not reported as done', async () => {
  const w = world({ tests: [1, 1, 1] })
  const r: Routine = { name: 'x', trigger: { kind: 'manual' }, blocks: [
    { kind: 'loop', id: 'fix', body: [agent('build')], until: tests('pnpm test'), limits: { iterations: 3 } },
  ] }
  const res = await run(r, w.exec, w.emit)
  assert.equal(res.state, 'limit')
  const exit = w.events.find((e) => e.type === 'exit')
  assert.ok(exit && exit.type === 'exit' && exit.state === 'limit' && /3 iterations/.test(exit.reason))
})

test('a judge alone never verifies an agent: its work stays claimed', async () => {
  const w = world()
  const r: Routine = { name: 'x', trigger: { kind: 'manual' }, blocks: [
    { kind: 'loop', id: 'fix', body: [agent('build')], until: judge(['good'], ['files'], ['build.diff']), limits: { iterations: 2 } },
  ] }
  await run(r, w.exec, w.emit)
  assert.ok(!w.events.some((e) => e.type === 'step' && e.state === 'verified'))
})

test('iterations stops after a set number of iterations', async () => {
  const w = world()
  const r: Routine = { name: 'x', trigger: { kind: 'manual' }, blocks: [
    { kind: 'loop', id: 'l', body: [agent('build')], until: iterations(3), limits: { iterations: 10 } },
  ] }
  assert.equal((await run(r, w.exec, w.emit)).state, 'done')
  assert.equal(w.events.filter((e) => e.type === 'iteration').length, 3)
})

test('a failing gate sends the work round again; checkAfter exits mid-body', async () => {
  const w = world({ items: 2, tests: [1, 0, 0] })
  const r: Routine = { name: 'x', trigger: { kind: 'manual' }, blocks: [
    { kind: 'loop', id: 'main', checkAfter: 'sensor', until: check('sensor.count', '==', 0), limits: { iterations: 10 }, body: [
      { kind: 'step', id: 'sensor', run: { kind: 'command', command: 'scan' }, out: ['count'] },
      agent('act'),
      { kind: 'gate', id: 'ci', pass: tests('ci'), onFail: 'retry' },
    ] },
  ] }
  const res = await run(r, w.exec, w.emit)
  assert.equal(res.state, 'done')
  // Round 1 fails CI (retry), rounds 2 and 3 work the two items... and round 3's sensor sees 0 and exits before acting.
  assert.equal(w.events.filter((e) => e.type === 'iteration').length, 3)
  assert.equal(w.seenInputs.filter((s) => s.id === 'act').length, 2)
})

test('a spending limit stops the loop', async () => {
  const w = world({ tests: [1, 1, 1, 1] })
  const r: Routine = { name: 'x', trigger: { kind: 'manual' }, blocks: [
    { kind: 'loop', id: 'fix', body: [agent('build')], until: tests('t'), limits: { iterations: 10, usd: 1 } },
  ] }
  const res = await run(r, w.exec, w.emit)
  assert.equal(res.state, 'limit')
  assert.equal(res.usd, 1)
})

test('the migration example runs end to end with a scripted world', async () => {
  const events: RunEvent[] = []
  let left = 2
  const exec: Executor = {
    ...effects(), pin: async () => ({}), escalate: async () => undefined,
    step: async (s) => {
      if (s.id === 'sensor') return { output: { count: left, violations: [] } }
      if (s.id === 'controller') return { output: { item: 'users.getProfile' } }
      if (s.id === 'actuator') { left--; return { output: { diff: '+42 -31' }, usd: 0.4 } }
      return {}
    },
  }
  const res = await run(effectMigration, exec, (e) => events.push(e))
  assert.equal(res.state, 'done')
  assert.ok(events.some((e) => e.type === 'exit' && e.at === 'loop-main' && e.state === 'done'))
})

test('what still waits for a later phase is rejected with its phase', () => {
  const r = {
    name: 'r', trigger: { kind: 'manual' },
    escalation: { to: { person: '@me' } },
    channels: 'mesh',
    blocks: [
      { kind: 'branch', id: 'br', on: tests('t'), cases: { pass: [] } },
      { kind: 'map', id: 'mp', over: 'x', as: 'item', body: [], max: 3 },
      { kind: 'call', id: 'cl', routine: 'other.ts' },
      { kind: 'parallel', id: 'pa', branches: [[agent('a1')]], join: 'any' },
      { kind: 'gate', id: 'ga', pass: tests('t'), onFail: { to: { person: '@me' } } },
      { kind: 'loop', id: 'lo', body: [agent('a2', { run: { kind: 'agent', role: 'lead', workers: ['a1'] } })], until: tests('t'), limits: { iterations: 2 }, pin: ['x.md'] },
    ],
  } as unknown as Routine
  const issues = validate(r).filter((i) => i.rule === 'not-yet')
  const phase = (at: string) => issues.filter((i) => i.at === at).map((i) => i.message.match(/arrives in phase (\d)/)?.[1])
  for (const id of ['br', 'mp', 'cl', 'pa']) assert.deepEqual(phase(id), [], `${id} runs since phase 6`)
  assert.deepEqual(phase('a2'), ['4'])
  assert.deepEqual(phase('r'), ['4'], 'a routine escalation to a person is allowed since phase 2')
  assert.deepEqual([...issues.filter((i) => i.at === 'ga' || i.at === 'lo')], [], 'gate escalation and pin are allowed since phase 2')
  assert.ok(issues.every((i) => i.level === 'error'))
})

test('ids must be safe folder names', () => {
  const r: Routine = { name: 'x', trigger: { kind: 'manual' }, blocks: [agent('a/b'), agent('..'), agent('a..b'), agent('build-1')] }
  const got = rules(r).filter((x) => x.includes(':id-format:'))
  assert.deepEqual(got, ['error:id-format:a/b', 'error:id-format:..', 'error:id-format:a..b'])
})

test('a loop usd limit counts only spend since the loop started', async () => {
  const ran: string[] = []
  const exec: Executor = {
    ...effects({ command: async () => ({ code: 1, output: '' }) }), ...idle,
    step: async (s) => { ran.push(s.id); return { output: {}, usd: s.id === 'big' ? 5 : 0.6 } },
  }
  const r: Routine = { name: 'x', trigger: { kind: 'manual' }, blocks: [
    agent('big'),
    { kind: 'loop', id: 'fix', body: [agent('build')], until: tests('t'), limits: { iterations: 2, usd: 1 } },
  ] }
  const res = await run(r, exec)
  assert.equal(res.state, 'limit')
  assert.deepEqual(ran, ['big', 'build', 'build'], 'the loop spends its own $1, not the $5 spent before it')
})

test('an attempt the executor reports is logged between running and claimed', async () => {
  const events: RunEvent[] = []
  const attempt = { n: 1, session: 's-1', usd: 0.2, dir: 'build/1', ended: '2026-12-06T00:00:00Z', status: 'done' as const }
  const exec: Executor = { ...effects(), ...idle, step: async () => ({ output: {}, usd: 0.2, attempt }) }
  await run({ name: 'x', trigger: { kind: 'manual' }, blocks: [agent('build')] }, exec, (e) => events.push(e))
  const forBuild = events.flatMap((e) => (e.type === 'step' && e.id === 'build' ? [e.state] : e.type === 'attempt' && e.step === 'build' ? ['attempt'] : []))
  assert.deepEqual(forBuild, ['running', 'attempt', 'claimed'])
  assert.deepEqual(events.find((e) => e.type === 'attempt'), { type: 'attempt', step: 'build', attempt })
})

test('judge spend and failed-attempt spend count toward a loop usd limit', async () => {
  let builds = 0
  const exec: Executor = {
    ...effects({ command: async () => ({ code: 1, output: '' }), judge: async () => ({ score: 0, reason: 'no', usd: 0.6, citations: [cite] }) }), ...idle,
    step: async () => { builds++; return { output: {}, usd: 0 } },
  }
  const r: Routine = { name: 'x', trigger: { kind: 'manual' }, blocks: [
    { kind: 'loop', id: 'fix', body: [agent('build')], until: judge(['good'], ['files']), limits: { iterations: 5, usd: 1 } },
  ] }
  const res = await run(r, exec)
  assert.equal(res.state, 'limit')
  assert.equal(builds, 2, 'two judge calls of $0.6 reach the $1 limit')
  assert.equal(res.usd, 1.2)

  const failing: Executor = { ...effects(), ...idle, step: async () => { throw Object.assign(new Error('hit its turn budget'), { usd: 0.7 }) } }
  const lost = await run({ name: 'x', trigger: { kind: 'manual' }, blocks: [agent('build')] }, failing)
  assert.equal(lost.state, 'failed')
  assert.equal(lost.usd, 0.7, 'a failed attempt still spent money')

  const events: RunEvent[] = []
  await run(r, exec, (e) => events.push(e))
  assert.deepEqual(events.at(-1), { type: 'end', state: 'limit', usd: 1.2 }, 'the end event carries the whole spend, judges included')
})

test('the run log ends with an explicit end event, whatever the outcome', async () => {
  const states: [Routine, string][] = [
    [{ name: 'x', trigger: { kind: 'manual' }, blocks: [agent('build')] }, 'done'],
    [{ name: 'x', trigger: { kind: 'manual' }, blocks: [{ kind: 'loop', id: 'l', body: [agent('build')], until: tests('t'), limits: { iterations: 1 } }] }, 'limit'],
  ]
  for (const [r, state] of states) {
    const events: RunEvent[] = []
    await run(r, { ...effects({ command: async () => ({ code: 1, output: '' }) }), ...idle, step: async () => ({ output: {} }) }, (e) => events.push(e))
    assert.partialDeepStrictEqual(events.at(-1), { type: 'end', state })
    assert.equal(events.filter((e) => e.type === 'end').length, 1)
  }
  const events: RunEvent[] = []
  await run({ name: 'x', trigger: { kind: 'manual' }, blocks: [agent('build')] }, { ...effects(), ...idle, step: async () => { throw new Error('x') } }, (e) => events.push(e))
  assert.partialDeepStrictEqual(events.at(-1), { type: 'end', state: 'failed' })
})

// ── phase 2: pin, escalation and judge policy ─────────────────────
const person: Answer['by'] = '@archie'
const go = (note?: string): Answer => ({ decision: 'continue', note, by: person })
const halt = (note?: string): Answer => ({ decision: 'stop', note, by: person })

/** pins and answers are scripted one per call; the last pin repeats once they run out. */
function guarded(o: { pins?: Record<string, string>[]; answers?: (Answer | undefined)[]; tests?: number[]; step?: Executor['step']; judge?: Effects['judge'] } = {}) {
  const pins = [...(o.pins ?? [{}])]
  const answers = [...(o.answers ?? [])]
  const codes = [...(o.tests ?? [])]
  const events: RunEvent[] = []
  const asked: Parameters<Executor['escalate']>[0][] = []
  const ran: string[] = []
  const exec: Executor = {
    ...effects({ command: async () => ({ code: codes.shift() ?? 0, output: '' }), ...(o.judge ? { judge: o.judge } : {}) }),
    step: async (s, ctx) => { ran.push(s.id); return o.step ? o.step(s, ctx) : { output: {} } },
    pin: async () => (pins.length > 1 ? pins.shift()! : pins[0]),
    escalate: async (e) => { asked.push(e); return answers.shift() },
  }
  return { exec, events, asked, ran, emit: (e: RunEvent) => events.push(e) }
}
const fixLoop = (extra: Partial<Routine> = {}, until = tests('t'), onLimit?: 'fail'): Routine => ({
  name: 'x', trigger: { kind: 'manual' }, ...extra,
  blocks: [{ kind: 'loop', id: 'fix', body: [agent('build')], until, limits: { iterations: 3 }, pin: ['t/**'], onLimit }],
})
const A = { 't/a.test.ts': 'h1' }
const types = (events: RunEvent[]) => events.map((e) => e.type)

test('a pinned change fails the exit, is logged and escalates', async () => {
  const w = guarded({ pins: [A, { 't/a.test.ts': 'h2' }], answers: [undefined] })
  const res = await run(fixLoop(), w.exec, w.emit)
  const changed = w.events.find((e) => e.type === 'pin-changed')
  assert.deepEqual(changed, { type: 'pin-changed', loop: 'fix', changed: ['t/a.test.ts'] })
  assert.deepEqual(w.asked, [{ at: 'fix', reason: 'pinned files changed: t/a.test.ts', to: { person: 'owner' } }])
  const verdicts = w.events.flatMap((e) => (e.type === 'verdict' ? [e.verdict] : []))
  assert.deepEqual(verdicts.map((v) => [v.pass, v.authority, v.detail]), [[false, 'deterministic', 'pinned files changed: t/a.test.ts']])
  assert.ok(!w.events.some((e) => e.type === 'exit' && e.state === 'done'), 'the until never reports done')
  assert.ok(!w.events.some((e) => e.type === 'step' && e.state === 'verified'), 'claimed work is not verified')
  assert.equal(res.state, 'paused')
})

test('a pinned change escalates to the routine target when it has one', async () => {
  const w = guarded({ pins: [A, {}], answers: [halt('no')] })
  await run(fixLoop({ escalation: { to: { person: '@boss' } } }), w.exec, w.emit)
  assert.deepEqual(w.asked[0].to, { person: '@boss' })
})

test('the pinned event lists what is pinned and what matched nothing', async () => {
  const w = guarded({ pins: [{ 'nope/**': 'absent', 't/a.test.ts': 'h1' }] })
  await run(fixLoop(), w.exec, w.emit)
  assert.deepEqual(w.events.find((e) => e.type === 'pinned'), { type: 'pinned', loop: 'fix', files: ['t/a.test.ts'], missing: ['nope/**'] })
})

test('a pin that matches nothing is flagged at loop start', async () => {
  const w = guarded({ pins: [{ 'nope/**': 'absent' }] })
  await run(fixLoop(), w.exec, w.emit)
  const pinned = w.events.find((e) => e.type === 'pinned')
  assert.ok(pinned && pinned.type === 'pinned')
  assert.deepEqual(pinned.missing, ['nope/**'])
  assert.equal(types(w.events)[0], 'pinned', 'flagged before the first iteration')
})

test('a new file under a pinned glob counts as a change', async () => {
  const w = guarded({ pins: [A, { ...A, 't/b.test.ts': 'h9' }], answers: [undefined] })
  await run(fixLoop(), w.exec, w.emit)
  assert.deepEqual(w.events.find((e) => e.type === 'pin-changed'), { type: 'pin-changed', loop: 'fix', changed: ['t/b.test.ts'] })
})

test('a removed pinned file counts as a change', async () => {
  const w = guarded({ pins: [A, {}], answers: [undefined] })
  await run(fixLoop(), w.exec, w.emit)
  assert.deepEqual(w.events.find((e) => e.type === 'pin-changed'), { type: 'pin-changed', loop: 'fix', changed: ['t/a.test.ts'] })
})

test('continuing after a pin change accepts it and keeps iterating', async () => {
  // Round 1: until holds but the pin moved; the person accepts. Round 2: until holds, and the pin equals the accepted one.
  const w = guarded({ pins: [A, { 't/a.test.ts': 'h2' }, { 't/a.test.ts': 'h2' }], answers: [go()] })
  const res = await run(fixLoop(), w.exec, w.emit)
  assert.equal(res.state, 'done')
  assert.equal(w.events.filter((e) => e.type === 'iteration').length, 2)
  assert.equal(w.events.filter((e) => e.type === 'pin-changed').length, 1, 'the 3rd pin() is compared with the 2nd, not the 1st')
  assert.equal(w.asked.length, 1)
})

test('a pin change at a limit exit escalates before the limit is reported', async () => {
  const w = guarded({ pins: [A, { 't/a.test.ts': 'h2' }], tests: [1, 1, 1], answers: [undefined] })
  const res = await run(fixLoop(), w.exec, w.emit)
  assert.equal(res.state, 'paused')
  assert.ok(!w.events.some((e) => e.type === 'exit' && e.state === 'limit'))
  const ok = guarded({ pins: [A, { 't/a.test.ts': 'h2' }], tests: [1, 1, 1], answers: [go()] })
  assert.equal((await run(fixLoop(), ok.exec, ok.emit)).state, 'limit', 'accepting the change leaves the limit flagged as before')
})

test('an unchanged pin leaves a run as it was', async () => {
  const w = guarded({ pins: [A], tests: [1, 0] })
  const res = await run(fixLoop(), w.exec, w.emit)
  assert.equal(res.state, 'done')
  assert.deepEqual(w.asked, [])
  assert.ok(!w.events.some((e) => e.type === 'pin-changed' || e.type === 'escalation'))
})

test('an unanswered escalation pauses by default', async () => {
  const w = guarded({ pins: [A, {}], answers: [undefined] })
  const res = await run(fixLoop(), w.exec, w.emit)
  assert.equal(res.state, 'paused')
  const exit = w.events.filter((e) => e.type === 'exit').at(-1)
  assert.ok(exit && exit.type === 'exit' && exit.state === 'paused' && /escalation unanswered/.test(exit.reason))
  assert.partialDeepStrictEqual(w.events.at(-1), { type: 'end', state: 'paused' })
  assert.deepEqual(w.events.find((e) => e.type === 'answer'), { type: 'answer', at: 'fix', answer: null })
})

test('fallback stop ends the run failed with the reason', async () => {
  const w = guarded({ pins: [A, {}], answers: [undefined] })
  const res = await run(fixLoop({ escalation: { to: { person: '@me' }, fallback: 'stop' } }), w.exec, w.emit)
  assert.equal(res.state, 'failed')
  const exit = w.events.filter((e) => e.type === 'exit').at(-1)
  assert.ok(exit && exit.type === 'exit' && exit.state === 'failed' && /escalation unanswered: pinned files changed/.test(exit.reason))
})

test('an answer of stop always ends the run failed, with the note', async () => {
  const w = guarded({ pins: [A, {}], answers: [halt('tampered')] })
  const res = await run(fixLoop({ escalation: { to: { person: '@me' }, fallback: 'pause' } }), w.exec, w.emit)
  assert.equal(res.state, 'failed')
  const exit = w.events.filter((e) => e.type === 'exit').at(-1)
  assert.ok(exit && exit.type === 'exit' && /tampered/.test(exit.reason))
  assert.deepEqual(w.events.find((e) => e.type === 'answer'), { type: 'answer', at: 'fix', answer: halt('tampered') })
})

test('an agent escalation records the answer and goes on', async () => {
  const w = guarded({
    answers: [go('use sqlite')],
    step: async (s) => (s.id === 'ask' ? { output: { ignored: 1 }, escalate: { reason: 'which db?' } } : { output: {} }),
  })
  const r: Routine = { name: 'x', trigger: { kind: 'manual' }, escalation: { to: { person: '@me' } }, blocks: [agent('ask'), agent('next')] }
  const res = await run(r, w.exec, w.emit)
  assert.equal(res.state, 'done')
  assert.deepEqual(res.outputs.ask, { answer: 'use sqlite', answeredBy: person })
  assert.deepEqual(w.ran, ['ask', 'next'], 'no extra attempt: the step runs once')
  assert.deepEqual(w.asked, [{ at: 'ask', reason: 'which db?', to: { person: '@me' } }])
})

test('an agent escalation names its own target, and with none anywhere the fallback applies', async () => {
  const w = guarded({ answers: [go()], step: async () => ({ escalate: { reason: 'r', to: { person: '@dba' } } }) })
  await run({ name: 'x', trigger: { kind: 'manual' }, blocks: [agent('ask')] }, w.exec, w.emit)
  assert.deepEqual(w.asked[0].to, { person: '@dba' })

  const none = guarded({ step: async () => ({ escalate: { reason: 'r' } }) })
  const res = await run({ name: 'x', trigger: { kind: 'manual' }, blocks: [agent('ask')] }, none.exec, none.emit)
  assert.equal(res.state, 'paused')
  assert.deepEqual(none.asked, [], 'no target, so no one is asked')
})

test('a gate escalation that continues passes with human authority', async () => {
  const w = guarded({ tests: [1], answers: [go('fine by me')] })
  const r: Routine = { name: 'x', trigger: { kind: 'manual' }, blocks: [
    agent('build'),
    { kind: 'gate', id: 'ci', pass: tests('ci'), onFail: { to: { person: '@me' } } },
    agent('after'),
  ] }
  const res = await run(r, w.exec, w.emit)
  assert.equal(res.state, 'done')
  assert.deepEqual(w.ran, ['build', 'after'])
  const last = w.events.flatMap((e) => (e.type === 'verdict' && e.at === 'ci' ? [e.verdict] : [])).at(-1)
  assert.ok(last && last.pass && last.authority === 'human')
  assert.ok(w.events.some((e) => e.type === 'step' && e.id === 'build' && e.state === 'verified'), 'a human pass verifies claimed work')
})

test('a gate escalation that is stopped or unanswered ends the run', async () => {
  const r = (onFail: Routine['escalation'] & object): Routine => ({ name: 'x', trigger: { kind: 'manual' }, blocks: [agent('build'), { kind: 'gate', id: 'ci', pass: tests('ci'), onFail }] })
  const stopped = guarded({ tests: [1], answers: [halt()] })
  assert.equal((await run(r({ to: { person: '@me' } }), stopped.exec, stopped.emit)).state, 'failed')
  const silent = guarded({ tests: [1], answers: [undefined] })
  assert.equal((await run(r({ to: { person: '@me' } }), silent.exec, silent.emit)).state, 'paused')
  const gateStop = guarded({ tests: [1], answers: [undefined] })
  assert.equal((await run(r({ to: { person: '@me' }, fallback: 'stop' }), gateStop.exec, gateStop.emit)).state, 'failed', "the gate's own fallback applies")
})

test('a judge with no citation fails whatever its score', async () => {
  const v = await evaluate(judge(['good'], ['files'], ['a']), {
    iteration: 1, outputs: { a: { diff: 'x' } },
    effects: effects({ judge: async () => ({ score: 1, reason: 'trust me', citations: [] }) }),
  })
  assert.equal(v.pass, false)
  assert.match(v.detail, /no citation/)
  assert.equal(v.authority, 'llm')
})

test('a judge verdict carries what it inspected and its citations', async () => {
  const v = await evaluate(judge(['good'], ['files', 'transcript'], ['a']), { iteration: 1, outputs: { a: { diff: 'x' } }, effects: effects() })
  assert.equal(v.pass, true)
  assert.deepEqual(v.inspects, ['files', 'transcript'])
  assert.deepEqual(v.citations, [cite])
})

test('the judge effect receives its whole condition, so it knows what it may inspect', async () => {
  let got: unknown
  const c = judge(['good'], ['transcript'], ['a'], 0.5)
  await evaluate(c, { iteration: 1, outputs: { a: { diff: 'x' } }, effects: effects({ judge: async (cond, seen) => { got = [cond, seen]; return { score: 1, reason: '', citations: [cite] } } }) })
  assert.deepEqual(got, [c, { a: { diff: 'x' } }])
})

test('escalation and pin are allowed; step and routine targets are not yet', () => {
  const base = (over: Partial<Routine>, blocks: Routine['blocks']): Routine => ({ name: 'r', trigger: { kind: 'manual' }, ...over, blocks })
  const loop = (id: string, extra: object = {}) => ({ kind: 'loop', id, body: [agent(`${id}-a`)], until: tests('t'), limits: { iterations: 2 }, pin: ['t/**'], ...extra }) as unknown as Routine['blocks'][number]
  const notYet = (r: Routine) => rules(r).filter((x) => x.startsWith('error:not-yet'))

  assert.deepEqual(notYet(base({ escalation: { to: { person: '@me' } } }, [loop('l'), { kind: 'gate', id: 'g', pass: tests('t'), onFail: { to: { person: '@me' } } }])), [])
  const step = notYet(base({ escalation: { to: { step: 'helper' } } }, []))
  assert.deepEqual(step, ['error:not-yet:r'])
  const phase = (r: Routine) => validate(r).find((i) => i.rule === 'not-yet')?.message.match(/phase (\d)/)?.[1]
  assert.equal(phase(base({ escalation: { to: { step: 'helper' } } }, [])), '4')
  assert.equal(phase(base({}, [{ kind: 'gate', id: 'g', pass: tests('t'), onFail: { to: { routine: 'other.ts' } } }])), undefined, 'a routine target waits for no phase')
  assert.match(validate(base({}, [{ kind: 'gate', id: 'g', pass: tests('t'), onFail: { to: { routine: 'other.ts' } } }]))[0].message, /arrives when a routine needs it/)
  assert.deepEqual(notYet(base({}, [{ kind: 'gate', id: 'g', pass: tests('t'), onFail: { to: { routine: 'other.ts' } } }])), ['error:not-yet:g'])
  assert.deepEqual(notYet(base({}, [{ kind: 'gate', id: 'g', pass: judge(['c'], ['files', 'app']), onFail: 'stop' }])), ['error:not-yet:g'])
  assert.deepEqual(notYet(base({}, [loop('l', { until: judge(['c'], ['app']) })])), ['error:not-yet:l'])
  assert.deepEqual(notYet(base({}, [loop('l', { until: all(tests('t'), judge(['c'], ['files'])) })])), [], 'files and transcript are fine')
})

test('a tests exit with nothing pinned warns', () => {
  const loop = (until: ReturnType<typeof iterations>, extra: object = {}, body: Routine['blocks'] = [agent('a')]): Routine =>
    ({ name: 'x', trigger: { kind: 'manual' }, blocks: [{ kind: 'loop', id: 'l', body, until, limits: { iterations: 3 }, ...extra } as Routine['blocks'][number]] })
  assert.ok(rules(loop(tests('t'))).includes('warning:pin-tests:l'))
  assert.ok(rules(loop(all(tests('t'), judge(['c'], ['files'])))).includes('warning:pin-tests:l'))
  assert.ok(rules(loop(check('a.n', '==', 1), {}, [agent('a'), { kind: 'gate', id: 'g', pass: tests('t') }])).includes('warning:pin-tests:l'), 'a gate in the body counts')
  assert.ok(!rules(loop(tests('t'), { pin: ['t/**'] })).includes('warning:pin-tests:l'))
  assert.ok(!rules(loop(iterations(3))).includes('warning:pin-tests:l'), 'nothing reads files Lattice cannot see')
  assert.match(validate(loop(tests('t'))).find((i) => i.rule === 'pin-tests')?.message ?? '', /list them in `pin`/)
})

// ── phase 6 Task A: branch, map, call and the joins ──────────────────────────────
type StepFn = (s: Step, ctx: Parameters<Executor['step']>[1]) => ReturnType<Executor['step']>
const routine = (blocks: Routine['blocks'], extra: Partial<Routine> = {}): Routine => ({ name: 'x', trigger: { kind: 'manual' }, blocks, ...extra })
const cmd = (id: string): Step => ({ kind: 'step', id, run: { kind: 'command', command: 'true' } })
const reader = (id: string, extra: Partial<Step> = {}): Step => ({ kind: 'step', id, run: { kind: 'agent', role: 'r', readonly: true }, ...extra })
function sandbox(step: StepFn, over: Partial<Executor> = {}) {
  const events: RunEvent[] = []
  const exec: Executor = { ...effects(), ...idle, step, ...over }
  return { exec, events, emit: (e: RunEvent) => events.push(e), of: <T extends RunEvent['type']>(t: T) => events.filter((e): e is Extract<RunEvent, { type: T }> => e.type === t) }
}

test('a branch on a value runs the matching case and logs the route', async () => {
  const ran: string[] = []
  const sb = sandbox(async (s) => { ran.push(s.id); return { output: s.id === 'triage' ? { kind: 'fix' } : {} } })
  const r = routine([reader('triage'), { kind: 'branch', id: 'b', on: 'triage.kind', cases: { fix: [cmd('fixit')], feature: [cmd('build')] } }])
  const res = await run(r, sb.exec, sb.emit)
  assert.equal(res.state, 'done')
  assert.deepEqual(ran, ['triage', 'fixit'])
  assert.deepEqual(sb.of('route'), [{ type: 'route', at: 'b', case: 'fix', value: 'fix' }])
})

test('a value with no case and no else fails the run naming the value', async () => {
  const sb = sandbox(async (s) => ({ output: s.id === 'triage' ? { kind: 'Fix' } : {} }))
  const r = routine([reader('triage'), { kind: 'branch', id: 'b', on: 'triage.kind', cases: { fix: [cmd('fixit')] } }])
  const res = await run(r, sb.exec, sb.emit)
  assert.equal(res.state, 'failed')
  assert.match(sb.of('exit').find((e) => e.at === 'b')?.reason ?? '', /no case for "Fix" at triage\.kind/)
  assert.equal(sb.of('route')[0].case, null)
})

test('a value no case lists falls to else', async () => {
  const ran: string[] = []
  const sb = sandbox(async (s) => { ran.push(s.id); return { output: { kind: 'other' } } })
  const r = routine([reader('triage'), { kind: 'branch', id: 'b', on: 'triage.kind', cases: { fix: [cmd('fixit')] }, else: [cmd('other')] }])
  assert.equal((await run(r, sb.exec, sb.emit)).state, 'done')
  assert.deepEqual(ran, ['triage', 'other'])
  assert.equal(sb.of('route')[0].case, 'else')
})

test('a branch on a condition takes pass or fail, and a missing case is skipped', async () => {
  const ran: string[] = []
  const sb = sandbox(async (s) => { ran.push(s.id); return { output: { n: 1 } } })
  const r = routine([reader('a'), { kind: 'branch', id: 'b', on: check('a.n', '==', 2), cases: { pass: [cmd('yes')] } }])
  const res = await run(r, sb.exec, sb.emit)
  assert.equal(res.state, 'done')
  assert.deepEqual(ran, ['a'])
  assert.equal(sb.of('route')[0].case, null)
  const r2 = routine([reader('a'), { kind: 'branch', id: 'b', on: check('a.n', '==', 1), cases: { pass: [cmd('yes')], fail: [cmd('no')] } }])
  const ran2: string[] = []
  const sb2 = sandbox(async (s) => { ran2.push(s.id); return { output: { n: 1 } } })
  await run(r2, sb2.exec, sb2.emit)
  assert.deepEqual(ran2, ['a', 'yes'])
  assert.equal(sb2.of('route')[0].case, 'pass')
})

const fan = (over: Partial<Extract<Routine['blocks'][number], { kind: 'map' }>> = {}, body = [reader('w', { in: ['topic'] })]): Routine => routine([
  reader('plan'),
  { kind: 'map', id: 'fan', over: 'plan.topics', as: 'topic', max: 3, concurrency: 3, body, ...over },
])
const planThen = (topics: unknown, work: StepFn = async (_s, ctx) => ({ output: { t: ctx.outputs.topic } })): StepFn =>
  async (s, ctx) => (s.id === 'plan' ? { output: { topics } } : work(s, ctx))

test('a map binds each item and keeps item outputs apart', async () => {
  const sb = sandbox(planThen(['a', 'b', 'c']))
  const res = await run(fan(), sb.exec, sb.emit)
  assert.equal(res.state, 'done')
  assert.deepEqual((res.outputs.fan as { results: unknown }).results, [{ t: 'a' }, { t: 'b' }, { t: 'c' }])
  assert.equal((res.outputs.fan as { ok: number }).ok, 3)
  assert.deepEqual(sb.of('item').map((e) => e.index), [0, 1, 2])
  assert.deepEqual(sb.of('item')[0], { type: 'item', map: 'fan', index: 0, of: 3 })
})

test('a map over a value that is not a list fails before any item runs', async () => {
  const called: string[] = []
  const sb = sandbox(planThen('x', async (s) => { called.push(s.id); return {} }))
  const res = await run(fan(), sb.exec, sb.emit)
  assert.equal(res.state, 'failed')
  assert.deepEqual(called, [])
  assert.match(sb.of('exit').find((e) => e.at === 'fan')?.reason ?? '', /plan\.topics is not a list \(got string\)/)
})

test('a list over max is flagged as limit and runs nothing', async () => {
  const called: string[] = []
  const sb = sandbox(planThen(['a', 'b', 'c', 'd'], async (s) => { called.push(s.id); return {} }))
  const res = await run(fan(), sb.exec, sb.emit)
  assert.equal(res.state, 'limit')
  assert.deepEqual(called, [])
  assert.match(sb.of('exit').find((e) => e.at === 'fan')?.reason ?? '', /4 items, over its max of 3/)
})

test('map concurrency caps the items running at once', async () => {
  let live = 0
  let peak = 0
  const sb = sandbox(planThen([1, 2, 3, 4, 5], async () => {
    peak = Math.max(peak, ++live)
    await new Promise((r) => setTimeout(r, 10))
    live--
    return { output: {} }
  }))
  const res = await run(fan({ max: 5, concurrency: 2 }), sb.exec, sb.emit)
  assert.equal(res.state, 'done')
  assert.equal(peak, 2)
})

test('item keys reach the executor and the step events', async () => {
  const keys: (string | undefined)[] = []
  const sb = sandbox(planThen(['a', 'b'], async (_s, ctx) => { keys.push(ctx.key); return { output: {} } }))
  await run(fan({ max: 2 }), sb.exec, sb.emit)
  assert.deepEqual(keys.sort(), ['fan[0]/', 'fan[1]/'])
  assert.ok(sb.of('step').some((e) => e.id === 'w' && e.item === 'fan[1]/' && e.state === 'done'))
  assert.ok(sb.of('step').filter((e) => e.id === 'plan').every((e) => e.item === undefined))
})

const par = (join: Parallel['join'], ...branches: Step[][]): Routine => routine([{ kind: 'parallel', id: 'p', branches, join }])

test('any succeeds when one candidate does', async () => {
  const sb = sandbox(async (s) => { if (s.id === 'bad') throw new Error('boom'); return { output: { v: s.id } } })
  const res = await run(par('any', [reader('bad')], [reader('good')]), sb.exec, sb.emit)
  assert.equal(res.state, 'done')
  assert.deepEqual(sb.of('join')[0], { type: 'join', at: 'p', join: 'any', ok: 1, of: 2 })
})

test('all still fails when one candidate does', async () => {
  const sb = sandbox(async (s) => { if (s.id === 'bad') throw new Error('boom'); return { output: {} } })
  assert.equal((await run(par(undefined, [reader('bad')], [reader('good')]), sb.exec, sb.emit)).state, 'failed')
})

test('first cancels the other candidates and logs them cancelled', async () => {
  const sb = sandbox(async (s, ctx) => {
    if (s.id === 'a') { await new Promise<void>((r) => ctx.signal?.addEventListener('abort', () => r())); return { output: { late: true } } }
    return { output: { v: 'b' } }
  })
  const res = await run(par('first', [reader('a')], [reader('b')]), sb.exec, sb.emit)
  assert.equal(res.state, 'done')
  assert.ok(sb.of('step').some((e) => e.id === 'a' && e.state === 'cancelled'))
  const j = res.outputs.p as { winner: number; result: unknown }
  assert.equal(j.winner, 1)
  assert.deepEqual(j.result, { v: 'b' })
})

const best = (c = check('candidate.n', '>=', 1)): Routine =>
  routine([{ kind: 'map', id: 'fan', over: 'items', as: 'x', max: 5, concurrency: 5, join: { best: c }, body: [reader('w')] }])
const bestStep: StepFn = async (_s, ctx) => ({ output: { n: ctx.outputs.x } })

test('best picks the highest scoring passing candidate, ties to the earliest', async () => {
  const sb = sandbox(bestStep)
  const res = await run(best(), sb.exec, sb.emit, { inputs: { items: [2, 5, 5] } })
  assert.equal(res.state, 'done')
  const j = res.outputs.fan as { winner: number; result: unknown; ok: number }
  assert.equal(j.winner, 1)
  assert.deepEqual(j.result, { n: 5 })
  assert.equal(j.ok, 3)
})

test('best with no passing candidate fails the join', async () => {
  const sb = sandbox(bestStep)
  const res = await run(best(check('candidate.n', '>', 10)), sb.exec, sb.emit, { inputs: { items: [2, 5] } })
  assert.equal(res.state, 'failed')
  assert.match(sb.of('exit').find((e) => e.at === 'fan')?.reason ?? '', /no candidate passed candidate\.n > 10/)
})

test('a paused candidate pauses the join whatever the rule', async () => {
  const sb = sandbox(async (s) => (s.id === 'ask' ? { escalate: { reason: 'need a person' } } : { output: {} }))
  const r = { ...par('any', [reader('ask')], [reader('fine')]), escalation: { to: { person: 'me' } } } as Routine
  const res = await run(r, sb.exec, sb.emit)
  assert.equal(res.state, 'paused')
})

test('a call passes its inputs and exposes the child outputs', async () => {
  let got: Record<string, unknown> | undefined
  const sb = sandbox(planThen('x'), {
    call: async (_c, ctx) => { got = ctx.inputs; ctx.started('child-1'); return { run: 'child-1', state: 'done', outputs: { s: { line: 'hi' } }, usd: 0.25 } },
  })
  const r = routine([reader('plan'), { kind: 'call', id: 'c', routine: '.lattice/routines/child.ts', with: { topic: 'plan.topics' } }])
  const res = await run(r, sb.exec, sb.emit)
  assert.equal(res.state, 'done')
  assert.deepEqual(got, { topic: 'x' })
  assert.deepEqual(res.outputs.c, { s: { line: 'hi' } })
  assert.deepEqual(sb.of('call')[0], { type: 'call', at: 'c', run: 'child-1' })
  assert.equal(res.usd, 0.25)
})

test('a call whose child hits its limit flags the parent limit', async () => {
  const sb = sandbox(async () => ({}), { call: async () => ({ run: 'c1', state: 'limit', outputs: {}, usd: 1 }) })
  const res = await run(routine([{ kind: 'call', id: 'c', routine: 'x.ts' }]), sb.exec, sb.emit)
  assert.equal(res.state, 'limit')
})

test('a call with no call effect fails with a named reason', async () => {
  const sb = sandbox(async () => ({}))
  const res = await run(routine([{ kind: 'call', id: 'c', routine: 'x.ts' }]), sb.exec, sb.emit)
  assert.equal(res.state, 'failed')
  assert.match(sb.of('exit')[0].reason, /this executor cannot run a call/)
})

test('run starts from its inputs', async () => {
  let seen: unknown
  const sb = sandbox(async (_s, ctx) => { seen = ctx.outputs.topic; return { output: {} } })
  await run(routine([reader('a', { in: ['topic'] })]), sb.exec, sb.emit, { inputs: { topic: 'x' } })
  assert.equal(seen, 'x')
})

// ── live logs: failure taxonomy and the events that carry it ───────
test('a failed step reports its failure on the attempt, system and exit events', async () => {
  const failure: FailureInfo = {
    code: 'harness-auth', source: 'inner-harness', summary: 'Authentication failed for claude',
    rawError: 'Not logged in', at: 'build', attempt: 1, harness: 'claude',
  }
  const attempt: Attempt = { n: 1, usd: 0.2, dir: 'build/1', ended: 'error', error: 'Not logged in', failure, stderrPath: 'build/1/stderr.log' }
  const sb = sandbox(async () => { throw Object.assign(new Error(failure.summary), { usd: 0.2, attempt, failure }) })
  const res = await run({ name: 'x', trigger: { kind: 'manual' }, blocks: [agent('build')] }, sb.exec, sb.emit)
  assert.equal(res.state, 'failed')
  assert.equal(res.usd, 0.2, 'a failed attempt still spent money')
  const seen = sb.events.map((e) => e.type)
  assert.deepEqual(seen.slice(seen.indexOf('attempt')), ['attempt', 'step', 'system', 'exit', 'end'])
  assert.deepEqual(sb.of('attempt'), [{ type: 'attempt', step: 'build', attempt }])
  assert.deepEqual(sb.of('system'), [
    { type: 'system', level: 'error', at: 'build', message: failure.summary, code: 'harness-auth', detail: 'Not logged in' },
  ])
  assert.deepEqual(sb.of('exit'), [{ type: 'exit', at: 'build', state: 'failed', reason: failure.summary, failure }])
})

test('a step can emit events, and a command gets the asking block and its own emit hook', async () => {
  const asked: { at?: string; label?: string; hasEmit: boolean }[] = []
  const sb = sandbox(async (_s, ctx) => {
    ctx.emit?.({ type: 'step', id: 'inner', state: 'done' })
    return { output: {} }
  }, {
    command: async (_c, _signal, meta) => {
      asked.push({ at: meta?.at, label: meta?.label, hasEmit: typeof meta?.emit === 'function' })
      meta?.emit?.({ type: 'system', level: 'info', message: 'tests started' })
      return { code: 0, output: '' }
    },
  })
  const r: Routine = { name: 'x', trigger: { kind: 'manual' }, blocks: [agent('build'), { kind: 'gate', id: 'ga', title: 'Tests pass', pass: tests('t') }] }
  const res = await run(r, sb.exec, sb.emit)
  assert.equal(res.state, 'done')
  assert.deepEqual(asked, [{ at: 'ga', label: 'Tests pass', hasEmit: true }])
  assert.deepEqual(sb.of('system'), [{ type: 'system', level: 'info', message: 'tests started' }])
  assert.deepEqual(sb.of('step').filter((e) => e.id === 'inner'), [{ type: 'step', id: 'inner', state: 'done' }])
})

test('the demo tracks running attempts, command logs, system messages and failures', () => {
  const failure: FailureInfo = { code: 'command-failed', source: 'command', summary: 'pnpm test failed (exit 1)', rawError: 'boom', exitCode: 1 }
  const actions: Action[] = [
    { type: 'attempt-start', step: 'build', n: 2, dir: 'build/2', harness: 'agy', model: 'flash' },
    { type: 'command-log', id: 'cmd-1', label: 'pnpm test', stream: 'commands/1-pnpm-test.log' },
    { type: 'command-log', id: 'cmd-1', label: 'pnpm test', stream: 'commands/1-pnpm-test.log', exitCode: 1 },
    { type: 'system', level: 'warn', message: 'retrying', code: 'harness-rate-limit', at: 'build' },
    { type: 'exit', at: 'build', state: 'failed', reason: failure.summary, failure },
  ]
  const live = actions.reduce(reduce, fresh())
  assert.deepEqual(live.runningAttempts.build, { n: 2, dir: 'build/2', harness: 'agy', model: 'flash' })
  assert.deepEqual(live.commandLogs, [{ id: 'cmd-1', label: 'pnpm test', stream: 'commands/1-pnpm-test.log', exitCode: 1 }])
  assert.deepEqual(live.system, [{ level: 'warn', message: 'retrying', code: 'harness-rate-limit', at: 'build' }])
  assert.deepEqual(live.failures, [failure])
  const done = reduce(live, { type: 'attempt', step: 'build', attempt: { n: 2, usd: 0.2, dir: 'build/2', ended: 'error' } })
  assert.deepEqual(done.runningAttempts, {}, 'the attempt arriving means nothing is running any more')
})
