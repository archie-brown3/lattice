import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Block, Routine, Step } from '../core/model.ts'
import { changedLine, changes } from './changes.ts'

const step = (id: string, command = 'true'): Step => ({ kind: 'step', id, run: { kind: 'command', command } })
const loop = (id: string, body: Block[], iterations = 3): Block => ({ kind: 'loop', id, body, until: { kind: 'iterations', n: 1 }, limits: { iterations } })
const routine = (...blocks: Block[]): Routine => ({ name: 'r', trigger: { kind: 'manual' }, blocks })
const ids = (c: ReturnType<typeof changes>) => ({ added: c.added.map((m) => m.id), changed: c.changed.map((m) => m.id), removed: c.removed.map((m) => m.id) })
const none = { added: [], changed: [], removed: [] }

test('the same routine has no changes, whatever order its keys are written in', () => {
  const a = routine(loop('fix', [step('run')]))
  const b: Routine = { blocks: [{ limits: { iterations: 3 }, until: { n: 1, kind: 'iterations' }, body: [step('run')], id: 'fix', kind: 'loop' }], trigger: { kind: 'manual' }, name: 'r' }
  assert.deepEqual(ids(changes(a, b)), none)
  assert.equal(changedLine(changes(a, b)), '')
})

test('added, changed and removed blocks are named by their titles', () => {
  const before = routine(step('fix'), step('old'))
  const after = routine(step('fix', 'npm test'), { ...step('review'), title: 'Review it' })
  const c = changes(before, after)
  assert.deepEqual(ids(c), { added: ['review'], changed: ['fix'], removed: ['old'] })
  assert.equal(changedLine(c), 'Changed: added Review it · changed fix · removed old')
})

test('a change inside a loop marks that block, not the loop around it', () => {
  const c = changes(routine(loop('fix', [step('run')])), routine(loop('fix', [step('run', 'false'), step('check')])))
  assert.deepEqual(ids(c), { added: ['check'], changed: ['run'], removed: [] })
  assert.deepEqual(ids(changes(routine(loop('fix', [step('run')])), routine(loop('fix', [step('run')], 5)))), { ...none, changed: ['fix'] })
})

test('blocks inside branches, parallels and maps are compared too', () => {
  const nest = (a: string, b: string, d: string): Routine => routine(
    { kind: 'branch', id: 'which', on: 'x', cases: { yes: [step('a', a)] } },
    { kind: 'parallel', id: 'both', branches: [[step('b', b)]] },
    { kind: 'map', id: 'each', over: 'x.items', as: 'item', max: 2, body: [step('d', d)] },
  )
  assert.deepEqual(ids(changes(nest('1', '1', '1'), nest('2', '2', '2'))), { ...none, changed: ['a', 'b', 'd'] })
})

test('a block that moved is changed; the ones it moved past are not', () => {
  assert.deepEqual(ids(changes(routine(step('a'), step('b'), step('c')), routine(step('c'), step('a'), step('b')))), { ...none, changed: ['c'] })
  // Wrapped into a new loop: the loop is added and the step it took in is changed.
  assert.deepEqual(ids(changes(routine(step('a')), routine(loop('l', [step('a')])))), { added: ['l'], changed: ['a'], removed: [] })
})

test('a change to the routine itself, not to any block, is still reported', () => {
  const c = changes(routine(step('a')), { ...routine(step('a')), trigger: { kind: 'cron', schedule: '0 9 * * *' } })
  assert.deepEqual(ids(c), none)
  assert.equal(changedLine(c), 'Changed: routine settings')
})
