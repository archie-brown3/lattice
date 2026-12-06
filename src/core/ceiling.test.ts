import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Block, Condition, Routine } from './model.ts'
import { check, judge, tests } from './conditions.ts'
import { ceiling } from './ceiling.ts'

const agent = (id: string, usd?: number): Block => ({ kind: 'step', id, run: { kind: 'agent', role: 'r', budget: usd === undefined ? undefined : { usd } } })
const loop = (id: string, iterations: number, body: Block[], extra: { usd?: number; until?: Condition } = {}): Block =>
  ({ kind: 'loop', id, body, until: extra.until ?? tests('t'), limits: { iterations, usd: extra.usd } })
const routine = (...blocks: Block[]): Routine => ({ name: 'x', trigger: { kind: 'manual' }, blocks })

test('ceiling multiplies step budgets by enclosing iterations', () => {
  assert.deepEqual(ceiling(routine(loop('outer', 2, [loop('inner', 3, [agent('work', 1)])])), 0.25), { usd: 6, unbounded: [] })
})

test('a loop usd limit caps its contribution', () => {
  // Limits are checked between iterations, so one more iteration can overshoot: limit + one iteration.
  assert.equal(ceiling(routine(loop('l', 10, [agent('work', 1)], { usd: 2 })), 0.25).usd, 3)
  assert.equal(ceiling(routine(loop('l', 2, [agent('work', 1)], { usd: 50 })), 0.25).usd, 2, 'the iteration cap wins when it is lower')
  // The overshoot is a whole iteration of the body, not its largest step.
  assert.equal(ceiling(routine(loop('l', 10, [agent('a', 1), agent('b', 1)], { usd: 2 })), 0.25).usd, 4)
})

test('a step without a dollar cap makes the ceiling unbounded', () => {
  assert.deepEqual(ceiling(routine(loop('l', 2, [agent('work')])), 0.25), { usd: null, unbounded: ['work'] })
  assert.deepEqual(ceiling(routine(loop('l', 2, [agent('work')], { usd: 1 })), 0.25).usd, null, 'a loop usd limit cannot bound a step with no cap')
})

test('each judge leaf adds the judge budget for every iteration that reaches it', () => {
  const until = judge(['good'], ['files'])
  assert.equal(ceiling(routine(loop('l', 4, [agent('work', 1)], { until })), 0.25).usd, 4 * (1 + 0.25))
  assert.equal(ceiling(routine({ kind: 'gate', id: 'g', pass: judge(['a'], ['files']) }), 0.25).usd, 0.25)
})

test('parallel adds up its branches, and command and human steps are free', () => {
  const p: Block = { kind: 'parallel', id: 'p', branches: [[agent('a', 1)], [agent('b', 2), { kind: 'step', id: 'c', run: { kind: 'command', command: 'x' } }]] }
  assert.equal(ceiling(routine(p), 0.25).usd, 3)
})

test('a check-only loop around a bounded step has no judge cost', () => {
  assert.equal(ceiling(routine(loop('l', 2, [agent('work', 0.1)], { until: check('work.done', '==', true) })), 0.25).usd, 0.2)
})

const branch = (id: string, on: Condition | string, cases: Record<string, Block[]>, other?: Block[]): Block => ({ kind: 'branch', id, on, cases, else: other })
const map = (id: string, body: Block[], max: number, join?: object): Block =>
  ({ kind: 'map', id, over: 'x.list', as: 'item', body, max, join }) as Block

test('a branch costs its most expensive case', () => {
  assert.equal(ceiling(routine(branch('b', 'x.k', { a: [agent('s1', 1)], b: [agent('s2', 3)] }, [agent('s3', 2)])), 0.25).usd, 3)
  assert.equal(ceiling(routine(branch('b', 'x.k', { a: [agent('s1', 1)] }, [agent('s3', 2)])), 0.25).usd, 2, 'else counts')
})

test('a branch on a judge adds the judge once', () => {
  assert.equal(ceiling(routine(branch('b', judge(['c'], ['files']), { pass: [agent('s1', 1)] })), 0.25).usd, 1.25)
})

test('a map costs max times its body, plus a best judge per item', () => {
  assert.equal(ceiling(routine(map('m', [agent('w', 0.5)], 4)), 0.25).usd, 2)
  assert.equal(ceiling(routine(map('m', [agent('w', 0.5)], 4, { best: judge(['c'], ['files']) })), 0.25).usd, 4 * 0.5 + 4 * 0.25)
  assert.equal(ceiling(routine(map('m', [agent('w', 0.5)], 4, { best: check('candidate.n', '>', 0) })), 0.25).usd, 2, 'a check is free')
  assert.deepEqual(ceiling(routine(map('m', [agent('w')], 4)), 0.25), { usd: null, unbounded: ['w'] })
})

test('parallel best adds a judge per branch', () => {
  const p: Block = { kind: 'parallel', id: 'p', branches: [[agent('a', 1)], [agent('b', 1)], [agent('c', 1)]], join: { best: judge(['c'], ['files']) } }
  assert.equal(ceiling(routine(p), 0.25).usd, 3 + 3 * 0.25)
  assert.equal(ceiling(routine({ ...p, join: 'first' } as Block), 0.25).usd, 3, 'first does not lower the worst case')
})

test('a call adds its callee ceiling, and an unbounded callee step is named', () => {
  const call: Block = { kind: 'call', id: 'c', routine: './sub/child.ts' }
  const child = routine(agent('work', 2))
  assert.equal(ceiling(routine(agent('a', 1), call), 0.25, { 'sub/child.ts': child }).usd, 3, 'keyed by the normalised path')
  assert.deepEqual(ceiling(routine(call), 0.25, { 'sub/child.ts': routine(agent('work')) }), { usd: null, unbounded: ['c>work'] })
  const grand = routine({ kind: 'call', id: 'g', routine: 'leaf.ts' } as Block)
  assert.deepEqual(ceiling(routine(call), 0.25, { 'sub/child.ts': grand, 'leaf.ts': routine(agent('deep')) }), { usd: null, unbounded: ['c>g>deep'] })
})

test('a call to an unknown routine is unbounded', () => {
  assert.deepEqual(ceiling(routine({ kind: 'call', id: 'c', routine: 'nope.ts' }), 0.25), { usd: null, unbounded: ['c'] })
})

test('a call cycle is unbounded, not a stack overflow', () => {
  const a = routine({ kind: 'call', id: 'ca', routine: 'b.ts' } as Block)
  const b = routine({ kind: 'call', id: 'cb', routine: 'a.ts' } as Block)
  assert.equal(ceiling(a, 0.25, { 'a.ts': a, 'b.ts': b }).usd, null)
})
