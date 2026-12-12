import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Routine } from './model.ts'
import { all, tests } from './conditions.ts'
import { validate } from './validate.ts'
import { shapeIssues } from './shape.ts'
import { effectMigration, featureFactory } from './examples.ts'

const routine = (blocks: unknown): Routine => ({ name: 'x', trigger: { kind: 'manual' }, blocks }) as unknown as Routine
const agent = { kind: 'step', id: 'a', run: { kind: 'agent', role: 'builder' } }

test('malformed blocks give shape errors, never a throw', () => {
  const bad: unknown[] = [
    [{ kind: 'step', id: 's' }],
    [{ kind: 'stp', id: 's' }],
    [{ kind: 'loop', id: 'l', body: {}, until: tests('t'), limits: { iterations: 3 } }],
    [{ kind: 'gate', id: 'g', pass: {} }],
    [{ kind: 'parallel', id: 'p', branches: [{}] }],
    'x',
    [null],
  ]
  for (const blocks of bad) {
    const issues = validate(routine(blocks))
    assert.ok(issues.length > 0, JSON.stringify(blocks))
    assert.ok(issues.every((i) => i.level === 'error' && i.rule === 'shape'), JSON.stringify(blocks))
  }
})

test('the error names the block and the field', () => {
  const issues = validate(routine([{ kind: 'step', id: 'build', run: { kind: 'agent' } }]))
  assert.equal(issues[0].at, 'build')
  assert.match(issues[0].message, /run\.role/)
})

test('a block with no id is located by its path', () => {
  const r = routine([{ kind: 'loop', id: 'l', until: tests('t'), limits: { iterations: 3 }, body: [agent, { kind: 'step' }] }])
  assert.ok(shapeIssues(r).some((i) => i.at === 'blocks.0.body.1'))
})

test('an unknown key warns and the rest still validates', () => {
  const r = routine([
    { kind: 'step', id: 'a', run: { kind: 'agent', role: 'builder', budjet: { usd: 1 } } },
    { kind: 'loop', id: 'l', until: tests('t'), limits: { iterations: 0 }, body: [] },
  ])
  const issues = validate(r)
  assert.ok(issues.some((i) => i.level === 'warning' && i.rule === 'unknown-field' && i.at === 'a' && /budjet/.test(i.message)))
  assert.ok(issues.some((i) => i.level === 'error' && i.rule === 'loop-limit'))
})

test('conditions nested in all and any are checked', () => {
  const r = routine([{ kind: 'loop', id: 'l', body: [agent], limits: { iterations: 3 }, until: all(tests('t'), { kind: 'nope' } as never) }])
  const issues = validate(r)
  assert.equal(issues.length, 1)
  assert.equal(issues[0].at, 'l')
  assert.match(issues[0].message, /until\.of\.1\.kind/)
})

test('the shipped examples and fixtures have no shape issues', () => {
  for (const r of [effectMigration, featureFactory]) assert.deepEqual(shapeIssues(r), [], r.name)
})

test('the routine itself is checked: name, trigger, blocks', () => {
  const at = (r: unknown) => shapeIssues(r).map((i) => `${i.rule}:${i.at}`)
  assert.deepEqual(at(null), ['shape:routine'])
  assert.ok(at({ trigger: { kind: 'manual' }, blocks: [] }).includes('shape:routine'))
  assert.ok(shapeIssues({ name: 'x', trigger: { kind: 'bell' }, blocks: [] }).some((i) => /trigger\.kind/.test(i.message)))
  assert.ok(shapeIssues({ name: 'x', trigger: { kind: 'manual' } }).some((i) => i.at === 'x' && /blocks/.test(i.message)))
})

test('each block kind reports its own required fields', () => {
  const msgs = (b: unknown) => shapeIssues(routine([b])).map((i) => i.message).join('|')
  assert.match(msgs({ kind: 'step', id: 's', run: { kind: 'command' } }), /run\.command/)
  assert.match(msgs({ kind: 'step', id: 's', run: { kind: 'human', who: 'a' } }), /run\.ask/)
  assert.match(msgs({ kind: 'step', id: 's', run: { kind: 'agent', role: 'r' }, in: 'x' }), /in must be an array/)
  assert.match(msgs({ kind: 'branch', id: 'b', cases: [] }), /cases/)
  assert.match(msgs({ kind: 'map', id: 'm' }), /body/)
  assert.match(msgs({ kind: 'call', id: 'c' }), /routine/)
  assert.match(msgs({ kind: 'gate', id: 'g', pass: { kind: 'judge', criteria: ['x'] } }), /inspects/)
  assert.match(msgs({ kind: 'gate', id: 'g', pass: { kind: 'check', ref: 'a', op: '==' } }), /value/)
  assert.match(msgs({ kind: 'loop', id: 'l', body: [], limits: 3 }), /limits/)
})

test('run.harness accepts claude, agy, pi, codex and rejects any other value', () => {
  for (const harness of ['claude', 'agy', 'pi', 'codex']) {
    const r = routine([{ kind: 'step', id: 's', run: { kind: 'agent', role: 'builder', harness } }])
    assert.deepEqual(validate(r), [], harness)
  }
  for (const bad of ['unknown', '', 42, null]) {
    const r = routine([{ kind: 'step', id: 's', run: { kind: 'agent', role: 'builder', harness: bad } }])
    const issues = validate(r)
    assert.equal(issues.length, 1, String(bad))
    assert.equal(issues[0]!.level, 'error')
    assert.equal(issues[0]!.rule, 'shape')
    assert.equal(issues[0]!.at, 's')
    assert.match(issues[0]!.message, /run\.harness/)
  }
})

test('children of parallel, branch and map are checked recursively', () => {
  const bad = { kind: 'step', id: 'bad' }
  assert.ok(shapeIssues(routine([{ kind: 'parallel', id: 'p', branches: [[agent], [bad]] }])).some((i) => i.at === 'bad'))
  assert.ok(shapeIssues(routine([{ kind: 'branch', id: 'b', on: 'a.x', cases: { yes: [bad] }, else: [bad] }])).length >= 2)
  assert.ok(shapeIssues(routine([{ kind: 'map', id: 'm', over: 'a.x', as: 'i', max: 3, body: [bad] }])).some((i) => i.at === 'bad'))
})

test('inputs, branch on, map over and as, joins and call with are shape-checked', () => {
  const msgs = (b: unknown, extra: object = {}) => shapeIssues({ ...routine([b]), ...extra }).filter((i) => i.level === 'error').map((i) => i.message).join('|')
  const m = (extra: object) => ({ kind: 'map', id: 'm', over: 'a.x', as: 'i', max: 3, body: [], ...extra })
  assert.match(msgs(agent, { inputs: 'x' }), /inputs must be an array of strings/)
  assert.match(msgs(agent, { inputs: [1] }), /inputs must be an array of strings/)
  assert.equal(msgs(agent, { inputs: ['x'] }), '')
  assert.deepEqual(shapeIssues({ ...routine([agent]), inputs: ['x'] }), [], 'inputs is a known field')
  assert.match(msgs({ kind: 'branch', id: 'b', cases: {} }), /on must be a condition or a string/)
  assert.match(msgs({ kind: 'branch', id: 'b', on: 3, cases: {} }), /on must be a condition or a string/)
  assert.match(msgs({ kind: 'branch', id: 'b', on: { kind: 'tests' }, cases: {} }), /on\.command/)
  assert.equal(msgs({ kind: 'branch', id: 'b', on: 'a.x', cases: {} }), '')
  assert.match(msgs(m({ over: undefined })), /over must be a string/)
  assert.match(msgs(m({ as: 3 })), /as must be a string/)
  assert.match(msgs(m({ join: 'best' })), /join must be 'all', 'any', 'first' or \{ best: condition \}/)
  assert.match(msgs(m({ join: { best: 'x' } })), /join\.best must be a condition object/)
  assert.match(msgs({ kind: 'parallel', id: 'p', branches: [], join: 5 }), /join must be/)
  assert.equal(msgs(m({ join: { best: tests('t') } })), '')
  for (const j of ['all', 'any', 'first']) assert.equal(msgs(m({ join: j })), '')
  assert.match(msgs({ kind: 'call', id: 'c', routine: 'x.ts', with: 'a' }), /with must be an object of strings/)
  assert.match(msgs({ kind: 'call', id: 'c', routine: 'x.ts', with: { a: 1 } }), /with must be an object of strings/)
  assert.equal(msgs({ kind: 'call', id: 'c', routine: 'x.ts', with: { a: 'p.x' } }), '')
})

test('validate does not crash on the malformed new blocks', () => {
  for (const b of [{ kind: 'branch', id: 'b' }, { kind: 'map', id: 'm', body: [] }, { kind: 'call', id: 'c', routine: 'x', with: [] }, { kind: 'map', id: 'm', over: 'a', as: 'i', body: [], join: { best: null } }]) {
    assert.ok(validate(routine([b])).some((i) => i.rule === 'shape'), JSON.stringify(b))
  }
})
