import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Gate, Step } from '../core/model.ts'
import { fresh, reduce } from '../demo.ts'
import { inspect, loadedOf, money, shapeErrors } from './inspect.ts'

const agent: Step = { kind: 'step', id: 'work', run: { kind: 'agent', role: 'builder', model: 'haiku', budget: { usd: 0.1, turns: 3 }, prompt: 'Write notes.md' }, in: ['plan'], out: ['file'] }
const gate: Gate = { kind: 'gate', id: 'review', pass: { kind: 'tests', command: 'npm test' } }

test('a step summarises role and state, and never calls claimed work verified', () => {
  const live = { ...fresh(), states: { work: 'claimed' as const } }
  const { summary } = inspect(agent, live)
  assert.equal(summary.kind, 'Agent')
  assert.equal(summary.state, 'claimed')
  assert.match(summary.line!, /Claimed, not verified/)
  assert.doesNotMatch(summary.line!, /^Verified/)
  assert.equal(inspect(agent).summary.line, 'builder') // at rest: its role
})

test('a verified verdict says what it inspected', () => {
  const live = { ...fresh(), verdicts: { review: { pass: true, authority: 'deterministic' as const, detail: 'exit 0', inspects: ['files' as const] } } }
  assert.match(inspect(gate, live).summary.line!, /Verified.*files/)
  // A model's pass is a claim, not a verification, and says what it saw.
  const judged = { ...fresh(), verdicts: { review: { pass: true, authority: 'llm' as const, detail: '0.9', inspects: ['transcript' as const] } } }
  assert.match(inspect(gate, judged).summary.line!, /not verified.*transcript/)
  assert.doesNotMatch(inspect(gate, judged).summary.line!, /^Verified/)
})

test('details list the definition fields', () => {
  const rows = Object.fromEntries(inspect(agent).details)
  assert.equal(rows.Role, 'builder')
  assert.equal(rows.Model, 'haiku')
  assert.equal(rows.Budget, '$0.10, 3 turns')
  assert.equal(rows.Prompt, 'Write notes.md')
  assert.equal(rows.Reads, 'plan')
  assert.equal(rows.Writes, 'file')
  assert.equal('Effort' in rows, true)
})

test('engineering lists attempts with cost and how they ended, and only this block\'s issues', () => {
  const live = { ...fresh(), attempts: { work: { n: 2, session: 's-2', usd: 0.0123, dir: 'work/2', ended: 'success' } } }
  const issues = [{ level: 'error' as const, at: 'work', rule: 'r', message: 'm' }, { level: 'warning' as const, at: 'other', rule: 'r', message: 'm' }]
  const { engineering } = inspect(agent, live, issues)
  assert.deepEqual(engineering.attempts, [{ n: 1 }, { n: 2, usd: 0.0123, ended: 'success', session: 's-2' }])
  assert.equal(engineering.issues.length, 1)
})

test('the manifest\'s loaded block is read defensively', () => {
  assert.deepEqual(loadedOf({ loaded: { model: 'm', tools: ['Bash'], plugins: [{ name: 'p' }] } }), { model: 'm', tools: ['Bash'], plugins: ['p'] })
  assert.equal(loadedOf(undefined), undefined)
  assert.equal(loadedOf({ loaded: 3 }), undefined)
})

test('money always has two decimals', () => {
  const rows = Object.fromEntries(inspect({ ...agent, run: { ...agent.run, budget: { usd: 0.1 } } as Step['run'] }).details)
  assert.equal(rows.Budget, '$0.10')
  assert.equal(money(0.4), '$0.40')
  assert.equal(money(5), '$5.00')
})

test('shape errors are the issues that keep a routine off the canvas', () => {
  const shape = { level: 'error' as const, at: 'routine', rule: 'shape', message: 'routine: blocks must be an array of blocks' }
  const other = { level: 'error' as const, at: 'x', rule: 'unknown-ref', message: 'x' }
  assert.deepEqual(shapeErrors([other, shape]), [shape])
  assert.deepEqual(shapeErrors([other]), [])
})

test('a judge gate or loop lists its judge sessions in engineering under judges/<n>', () => {
  const judgeGate: Gate = { kind: 'gate', id: 'check', pass: { kind: 'judge', criteria: ['good'], inspects: ['files'] } }
  let live = fresh()
  live = reduce(live, { type: 'verdict', at: 'check', verdict: { pass: false, authority: 'llm', detail: 'no', judge: { n: 1, usd: 0.0015, session: 'j-1', ended: 'success' } } })
  live = reduce(live, { type: 'verdict', at: 'check', verdict: { pass: true, authority: 'llm', detail: 'ok', judge: { n: 2, usd: 0.0018, session: 'j-2', ended: 'success' } } })
  assert.deepEqual(inspect(judgeGate, live).engineering.attempts, [
    { n: 1, dir: 'judges', usd: 0.0015, ended: 'success', session: 'j-1' },
    { n: 2, dir: 'judges', usd: 0.0018, ended: 'success', session: 'j-2' },
  ])
})
