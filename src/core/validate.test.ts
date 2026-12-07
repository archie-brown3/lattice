import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Block, Routine, Step } from './model.ts'
import { check, judge, tests } from './conditions.ts'
import { validate } from './validate.ts'

const agent = (id: string, extra: Partial<Step> = {}): Step => ({ kind: 'step', id, run: { kind: 'agent', role: 'builder' }, ...extra })
const routine = (blocks: Block[], extra: Partial<Routine> = {}): Routine => ({ name: 'r', trigger: { kind: 'manual' }, ...extra, blocks })
const rules = (r: Routine) => validate(r).map((i) => `${i.level}:${i.rule}:${i.at}`)
const map = (id: string, body: Block[], extra: object = {}): Block => ({ kind: 'map', id, over: 'plan.topics', as: 'topic', body, max: 3, ...extra }) as Block
const plan = agent('plan', { out: ['topics'] })

test('branch, map and call validate; escalating to a routine is still not yet', () => {
  const r = routine([
    plan,
    { kind: 'branch', id: 'br', on: tests('t'), cases: { pass: [agent('a')] }, else: [agent('b')] },
    map('fan', [agent('w', { in: ['topic'], out: ['x'] })], { join: 'any' }),
    { kind: 'call', id: 'c', routine: '.lattice/routines/x.ts' },
    { kind: 'parallel', id: 'p', branches: [[agent('p1')], [agent('p2')]], join: 'first' },
  ])
  assert.deepEqual(validate(r).filter((i) => i.level === 'error'), [])
  const esc = validate(routine([{ kind: 'gate', id: 'g', pass: tests('t'), onFail: { to: { routine: 'o.ts' } } }]))
  assert.deepEqual(esc.map((i) => `${i.rule}:${i.at}`), ['not-yet:g'])
  assert.match(esc[0].message, /escalating to a routine arrives when a routine needs it/)
})

test('a judge that inspects the app is still not yet, on a branch and on a best join', () => {
  const app = judge(['c'], ['app'])
  assert.ok(rules(routine([plan, { kind: 'branch', id: 'br', on: app, cases: { pass: [] } }])).includes('error:not-yet:br'))
  assert.ok(rules(routine([plan, map('fan', [agent('w', { out: ['x'] })], { join: { best: app } })])).includes('error:not-yet:fan'))
})

test('a value branch without else warns', () => {
  const r = routine([plan, { kind: 'branch', id: 'br', on: 'plan.kind', cases: { fix: [agent('a')] } }])
  assert.ok(rules(r).includes('warning:branch-else:br'))
  assert.ok(!rules(routine([plan, { kind: 'branch', id: 'br', on: 'plan.kind', cases: { fix: [] }, else: [] }])).includes('warning:branch-else:br'))
  assert.ok(!rules(routine([{ kind: 'branch', id: 'br', on: tests('t'), cases: { pass: [] } }])).includes('warning:branch-else:br'), 'a condition branch may skip')
})

test('a condition branch with an unknown case key is an error', () => {
  assert.ok(rules(routine([{ kind: 'branch', id: 'br', on: tests('t'), cases: { maybe: [] } }])).includes('error:branch-cases:br'))
  assert.ok(rules(routine([{ kind: 'branch', id: 'br', on: tests('t'), cases: {} }])).includes('error:branch-cases:br'), 'no cases and no else')
  assert.ok(!rules(routine([{ kind: 'branch', id: 'br', on: tests('t'), cases: {}, else: [] }])).includes('error:branch-cases:br'))
})

test('refs into a map body from outside are errors', () => {
  const r = routine([plan, map('fan', [agent('build', { out: ['diff'] })]), agent('after', { in: ['build.diff'] })])
  const got = validate(r).find((i) => i.rule === 'map-ref')
  assert.equal(`${got?.level}:${got?.at}`, 'error:after')
  assert.match(got?.message ?? '', /build\.diff is inside map fan; read fan\.results or fan\.result instead/)
  assert.ok(!rules(routine([plan, map('fan', [agent('build', { out: ['diff'] })]), agent('after', { in: ['fan.results'] })])).some((x) => x.includes('map-ref')))
  assert.ok(!rules(routine([plan, map('fan', [agent('build', { out: ['d'] }), agent('next', { in: ['build.d'] })])])).some((x) => x.includes('map-ref')), 'inside the body is fine')
})

test('refs into a branch case from outside warn', () => {
  const br: Block = { kind: 'branch', id: 'br', on: 'plan.kind', cases: { fix: [agent('fixer', { out: ['p'] })] }, else: [] }
  const got = validate(routine([plan, br, agent('after', { in: ['fixer.p'] })])).find((i) => i.rule === 'branch-ref')
  assert.equal(`${got?.level}:${got?.at}`, 'warning:after')
  assert.match(got?.message ?? '', /fixer\.p is set only when case fix of br runs/)
})

test('the map as name and routine inputs resolve', () => {
  const r = routine([plan, map('fan', [agent('w', { in: ['topic'], out: ['x'] })]), agent('late', { in: ['issue'] })], { inputs: ['issue'] })
  assert.deepEqual(validate(r).filter((i) => i.rule === 'unknown-ref'), [])
  assert.ok(rules(routine([plan, map('fan', [agent('w', { in: ['topic'] })]), agent('late', { in: ['topic'] })])).includes('error:unknown-ref:late'), 'as is only defined inside the body')
})

test('a map over, a value branch and call with refs must resolve like any other ref', () => {
  assert.ok(rules(routine([map('fan', [agent('w', { out: ['x'] })], { over: 'nope.list' })])).includes('error:unknown-ref:fan'))
  assert.ok(rules(routine([{ kind: 'branch', id: 'br', on: 'nope.kind', cases: {}, else: [] }])).includes('error:unknown-ref:br'))
  assert.ok(rules(routine([{ kind: 'call', id: 'c', routine: 'x.ts', with: { a: 'nope.x' } }])).includes('error:unknown-ref:c'))
  assert.ok(!rules(routine([plan, { kind: 'call', id: 'c', routine: 'x.ts', with: { a: 'plan.topics' } }])).includes('error:unknown-ref:c'))
})

test('a best condition must read candidate', () => {
  const body = [agent('w', { out: ['n'] })]
  assert.ok(rules(routine([plan, map('fan', body, { join: { best: check('build.n', '>', 0) } })])).includes('error:join-best:fan'))
  assert.ok(!rules(routine([plan, map('fan', body, { join: { best: check('candidate.n', '>', 0) } })])).some((x) => x.includes('join-best') || x.includes('unknown-ref')))
  const p: Block = { kind: 'parallel', id: 'p', branches: [[agent('a', { out: ['n'] })], [agent('b', { out: ['n'] })]], join: { best: check('a.n', '>', 0) } }
  assert.ok(rules(routine([p])).includes('error:join-best:p'))
})

test('a best candidate must end in a step with out', () => {
  const best = { best: check('candidate.n', '>', 0) }
  assert.ok(rules(routine([plan, map('fan', [agent('w')], { join: best })])).includes('error:join-best:fan'), 'no out')
  assert.ok(rules(routine([plan, map('fan', [agent('w', { out: ['n'] }), { kind: 'gate', id: 'g', pass: tests('t') }], { join: best })])).includes('error:join-best:fan'), 'last is not a step')
  const p: Block = { kind: 'parallel', id: 'p', branches: [[agent('a', { out: ['n'] })], []], join: best }
  assert.ok(rules(routine([p])).includes('error:join-best:p'), 'an empty branch')
})

test('max, concurrency and as are checked', () => {
  const body = [agent('w', { out: ['x'] })]
  assert.ok(rules(routine([plan, map('f', body, { max: 0 })])).includes('error:map-max:f'))
  assert.ok(rules(routine([plan, map('f', body, { max: 2.5 })])).includes('error:map-max:f'))
  assert.ok(rules(routine([plan, map('f', body, { concurrency: 5 })])).includes('error:map-concurrency:f'))
  assert.ok(rules(routine([plan, map('f', body, { concurrency: 0 })])).includes('error:map-concurrency:f'))
  assert.ok(!rules(routine([plan, map('f', body, { concurrency: 3 })])).some((x) => x.includes('map-')))
  assert.ok(rules(routine([plan, map('f', body, { as: 'candidate' })])).includes('error:map-as:f'))
  assert.ok(rules(routine([plan, map('f', body, { as: 'plan' })])).includes('error:map-as:f'), 'equals a block id')
  assert.ok(rules(routine([plan, map('f', body, { as: 'issue' })], { inputs: ['issue'] })).includes('error:map-as:f'), 'equals an input')
  assert.ok(rules(routine([plan, map('f', body, { as: 'a b' })])).includes('error:map-as:f'), 'fails the id format')
})

test('input names are ids that no block uses', () => {
  assert.ok(rules(routine([plan], { inputs: ['plan'] })).includes('error:input-name:r'))
  assert.ok(rules(routine([plan], { inputs: ['a/b'] })).includes('error:input-name:r'))
  assert.ok(!rules(routine([plan], { inputs: ['topic'] })).some((x) => x.includes('input-name')))
})

test('call paths may not climb out of the repo', () => {
  const call = (p: string) => rules(routine([{ kind: 'call', id: 'c', routine: p }]))
  for (const bad of ['../x.ts', '/abs.ts', 'a/../../x.ts', '']) assert.ok(call(bad).includes('error:call-routine:c'), bad)
  assert.ok(!call('.lattice/routines/x.ts').includes('error:call-routine:c'))
})

test('two writers that can run at once warn', () => {
  const ro = (id: string) => agent(id, { run: { kind: 'agent', role: 'r', readonly: true } })
  const par = (a: Block, b: Block) => routine([{ kind: 'parallel', id: 'p', branches: [[a], [b]] }])
  assert.ok(rules(par(agent('a'), agent('b'))).includes('warning:parallel-writers:p'))
  assert.ok(!rules(par(agent('a'), ro('b'))).includes('warning:parallel-writers:p'))
  assert.ok(rules(routine([plan, map('f', [agent('w')], { concurrency: 2 })])).includes('warning:parallel-writers:f'))
  assert.ok(!rules(routine([plan, map('f', [agent('w')])])).includes('warning:parallel-writers:f'), 'concurrency 1')
  assert.ok(!rules(routine([plan, map('f', [ro('w')], { concurrency: 2 })])).includes('warning:parallel-writers:f'))
})
