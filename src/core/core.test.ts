import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Routine, Step } from './model.ts'
import { all, approval, check, evaluate, judge, tests, turns, type Effects } from './conditions.ts'
import { validate } from './validate.ts'
import { run, type Executor, type RunEvent } from './run.ts'
import { effectMigration, featureFactory } from './examples.ts'

const effects = (over: Partial<Effects> = {}): Effects => ({
  command: async () => ({ code: 0, output: '' }),
  judge: async () => ({ score: 1, reason: 'fine' }),
  approve: async () => true,
  ...over,
})
const agent = (id: string, extra: Partial<Step> = {}): Step => ({ kind: 'step', id, run: { kind: 'agent', runner: 'claude-code' }, ...extra })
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
  const loop = (until: ReturnType<typeof turns>, body: Step[] = [agent('a')]): Routine =>
    ({ name: 'x', trigger: { kind: 'manual' }, blocks: [{ kind: 'loop', id: 'l', body, until, limits: { iterations: 3 } }] })
  assert.ok(rules(loop(judge(['good'], ['a']))).includes('warning:judge-only:l'))
  assert.ok(rules(loop(turns(3))).includes('warning:count-only:l'))
  assert.ok(rules(loop(turns(3))).includes('warning:back-pressure:l'))
  assert.ok(rules(loop(all(tests('t'), approval('@me')))).includes('warning:flow-control:l'))
  assert.ok(!rules(loop(all(tests('t'), judge(['good'], ['a'])))).some((r) => r.startsWith('warning')))
})

test('all() checks the cheapest authority first and stops at the first failure', async () => {
  let judged = false
  const v = await evaluate(all(judge(['good'], ['a']), tests('pnpm test')), {
    iteration: 1, outputs: { a: { diff: 'x' } },
    effects: effects({ command: async () => ({ code: 1, output: '' }), judge: async () => { judged = true; return { score: 1, reason: '' } } }),
  })
  assert.equal(v.pass, false)
  assert.equal(judged, false, 'a failing test should not cost a judge call')
  assert.equal(v.children?.[0].label, '`pnpm test` passes')
})

test('a judge with nothing to look at reports insufficient evidence', async () => {
  const v = await evaluate(judge(['good'], ['a.diff']), { iteration: 1, outputs: {}, effects: effects() })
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
    { kind: 'loop', id: 'fix', body: [agent('build')], until: judge(['good'], ['build.diff']), limits: { iterations: 2 } },
  ] }
  await run(r, w.exec, w.emit)
  assert.ok(!w.events.some((e) => e.type === 'step' && e.state === 'verified'))
})

test('turns stops after a set number of iterations', async () => {
  const w = world()
  const r: Routine = { name: 'x', trigger: { kind: 'manual' }, blocks: [
    { kind: 'loop', id: 'l', body: [agent('build')], until: turns(3), limits: { iterations: 10 } },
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
