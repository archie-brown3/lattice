import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Routine, Step } from './model.ts'
import { all, approval, check, evaluate, iterations, judge, tests, type Effects } from './conditions.ts'
import { validate } from './validate.ts'
import { run, type Executor, type RunEvent } from './run.ts'
import { effectMigration, featureFactory } from './examples.ts'

const effects = (over: Partial<Effects> = {}): Effects => ({
  command: async () => ({ code: 0, output: '' }),
  judge: async () => ({ score: 1, reason: 'fine' }),
  approve: async () => true,
  ...over,
})
const agent = (id: string, extra: Partial<Step> = {}): Step => ({ kind: 'step', id, run: { kind: 'agent', role: 'builder' }, ...extra })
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
  const loop = (until: ReturnType<typeof iterations>, body: Step[] = [agent('a')]): Routine =>
    ({ name: 'x', trigger: { kind: 'manual' }, blocks: [{ kind: 'loop', id: 'l', body, until, limits: { iterations: 3 } }] })
  assert.ok(rules(loop(judge(['good'], ['files'], ['a']))).includes('warning:judge-only:l'))
  assert.ok(rules(loop(iterations(3))).includes('warning:count-only:l'))
  assert.ok(rules(loop(iterations(3))).includes('warning:back-pressure:l'))
  assert.ok(rules(loop(all(tests('t'), approval('@me')))).includes('warning:flow-control:l'))
  assert.ok(!rules(loop(all(tests('t'), judge(['good'], ['files'], ['a'])))).some((r) => r.startsWith('warning')))
})

test('all() checks the cheapest authority first and stops at the first failure', async () => {
  let judged = false
  const v = await evaluate(all(judge(['good'], ['files'], ['a']), tests('pnpm test')), {
    iteration: 1, outputs: { a: { diff: 'x' } },
    effects: effects({ command: async () => ({ code: 1, output: '' }), judge: async () => { judged = true; return { score: 1, reason: '' } } }),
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
      judge: async () => ({ score: scores.shift() ?? 1, reason: 'scripted' }),
    }),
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
    ...effects(),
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

test('blocks phase 1 cannot run are rejected with their phase', () => {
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
  for (const id of ['br', 'mp', 'cl', 'pa']) assert.deepEqual(phase(id), ['6'], id)
  for (const id of ['ga', 'lo']) assert.deepEqual(phase(id), ['2'], id)
  assert.deepEqual(phase('a2'), ['4'])
  assert.deepEqual(phase('r').sort(), ['2', '4'])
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
    ...effects({ command: async () => ({ code: 1, output: '' }) }),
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
  const exec: Executor = { ...effects(), step: async () => ({ output: {}, usd: 0.2, attempt }) }
  await run({ name: 'x', trigger: { kind: 'manual' }, blocks: [agent('build')] }, exec, (e) => events.push(e))
  const forBuild = events.flatMap((e) => (e.type === 'step' && e.id === 'build' ? [e.state] : e.type === 'attempt' && e.step === 'build' ? ['attempt'] : []))
  assert.deepEqual(forBuild, ['running', 'attempt', 'claimed'])
  assert.deepEqual(events.find((e) => e.type === 'attempt'), { type: 'attempt', step: 'build', attempt })
})

test('judge spend and failed-attempt spend count toward a loop usd limit', async () => {
  let builds = 0
  const exec: Executor = {
    ...effects({ command: async () => ({ code: 1, output: '' }), judge: async () => ({ score: 0, reason: 'no', usd: 0.6 }) }),
    step: async () => { builds++; return { output: {}, usd: 0 } },
  }
  const r: Routine = { name: 'x', trigger: { kind: 'manual' }, blocks: [
    { kind: 'loop', id: 'fix', body: [agent('build')], until: judge(['good'], ['files']), limits: { iterations: 5, usd: 1 } },
  ] }
  const res = await run(r, exec)
  assert.equal(res.state, 'limit')
  assert.equal(builds, 2, 'two judge calls of $0.6 reach the $1 limit')
  assert.equal(res.usd, 1.2)

  const failing: Executor = { ...effects(), step: async () => { throw Object.assign(new Error('hit its turn budget'), { usd: 0.7 }) } }
  const lost = await run({ name: 'x', trigger: { kind: 'manual' }, blocks: [agent('build')] }, failing)
  assert.equal(lost.state, 'failed')
  assert.equal(lost.usd, 0.7, 'a failed attempt still spent money')
})

test('the run log ends with an explicit end event, whatever the outcome', async () => {
  const states: [Routine, string][] = [
    [{ name: 'x', trigger: { kind: 'manual' }, blocks: [agent('build')] }, 'done'],
    [{ name: 'x', trigger: { kind: 'manual' }, blocks: [{ kind: 'loop', id: 'l', body: [agent('build')], until: tests('t'), limits: { iterations: 1 } }] }, 'limit'],
  ]
  for (const [r, state] of states) {
    const events: RunEvent[] = []
    await run(r, { ...effects({ command: async () => ({ code: 1, output: '' }) }), step: async () => ({ output: {} }) }, (e) => events.push(e))
    assert.deepEqual(events.at(-1), { type: 'end', state })
    assert.equal(events.filter((e) => e.type === 'end').length, 1)
  }
  const events: RunEvent[] = []
  await run({ name: 'x', trigger: { kind: 'manual' }, blocks: [agent('build')] }, { ...effects(), step: async () => { throw new Error('x') } }, (e) => events.push(e))
  assert.deepEqual(events.at(-1), { type: 'end', state: 'failed' })
})
