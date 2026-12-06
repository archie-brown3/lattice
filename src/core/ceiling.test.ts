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
