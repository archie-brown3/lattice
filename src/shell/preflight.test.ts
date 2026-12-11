import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { HarnessInfo } from '../api-types.ts'
import type { AgentRun, Block, Condition, Loop, Routine } from '../core/model.ts'
import type { Live } from '../demo.ts'
import { preflightRows, progress, roundsLine, type ModelCell, type PreflightRow } from './preflight.ts'

const harnesses: HarnessInfo[] = [
  { id: 'claude', label: 'Claude', efforts: ['low', 'high'], models: [{ id: 'sonnet', label: 'Sonnet' }, { id: 'opus', label: 'Opus' }, { id: 'haiku', label: 'Haiku' }] },
  { id: 'pi', label: 'pi', efforts: ['off'], models: [{ id: 'kimi', label: 'Kimi K2', provider: 'moonshot' }] },
]

const routine = (...blocks: Block[]): Routine => ({ name: 'r', trigger: { kind: 'manual' }, blocks })
const agent = (id: string, extra: Partial<AgentRun> = {}): Block => ({ kind: 'step', id, title: `T ${id}`, run: { kind: 'agent', role: 'builder', ...extra } })
const command = (id: string): Block => ({ kind: 'step', id, run: { kind: 'command', command: 'true' } })
const tests: Condition = { kind: 'tests', command: 'true' }
const judge = (model?: string): Condition => ({ kind: 'judge', criteria: ['ok'], inspects: ['files'], ...(model ? { model } : {}) })
const loop = (id: string, n: number, body: Block[], until: Condition = tests): Loop => ({ kind: 'loop', id, until, limits: { iterations: n }, body })

const cell = (rows: PreflightRow[], id: string): ModelCell => {
  const right = rows.find((r) => r.id === id)?.right
  assert.equal(right?.kind, 'model')
  return right as ModelCell
}

test('one row per step in walk order, with its sub-line and right side', () => {
  const rows = preflightRows(
    routine(
      command('check'),
      loop('again', 3, [agent('fix', { effort: 'high', harness: 'pi' })]),
      { kind: 'step', id: 'ask', title: 'Ask', run: { kind: 'human', who: 'archie', ask: 'ok?' } },
      { kind: 'call', id: 'sub', routine: 'other.json' },
      { kind: 'gate', id: 'plain', pass: tests },
    ),
    { harness: 'claude' }, harnesses,
  )
  assert.deepEqual(rows.map((r) => [r.id, r.icon, r.title, r.sub]), [
    ['check', 'command', 'check', 'shell'],
    ['fix', 'agent', 'T fix', 'builder · High · on pi'],
    ['ask', 'person', 'Ask', 'archie'],
    ['sub', 'call', 'sub', 'calls another routine'],
  ])
  assert.deepEqual(rows[0].right, { kind: 'note', text: 'no model' })
  assert.deepEqual(rows[2].right, { kind: 'note', text: 'waits for you' })
  assert.deepEqual(rows[3].right, { kind: 'note', text: 'other.json' })
})

test('no model anywhere: the harness default', () => {
  const c = cell(preflightRows(routine(agent('a')), { harness: 'claude' }, harnesses), 'a')
  assert.deepEqual([c.value, c.label, c.defaultLabel, c.warning], ['', 'Default · Claude default', 'Default · Claude default', undefined])
  assert.deepEqual(c.options.map((m) => m.id), ['sonnet', 'opus', 'haiku'])
})

test('a run model is shown by its label', () => {
  const c = cell(preflightRows(routine(agent('a')), { harness: 'claude', model: 'sonnet' }, harnesses), 'a')
  assert.equal(c.label, 'Default · Sonnet')
  assert.equal(c.warning, undefined)
})

test('pi and agy drop a Claude alias run model', () => {
  for (const harness of ['pi', 'agy'] as const) {
    for (const model of ['haiku', 'sonnet', 'opus']) {
      const c = cell(preflightRows(routine(agent('a', { harness })), { harness: 'claude', model }, harnesses), 'a')
      assert.equal(c.label, `Default · ${harness} default`)
      assert.equal(c.warning, undefined)
    }
  }
})

test('a run model the step harness does not list is shown with a warning', () => {
  const c = cell(preflightRows(routine(agent('a', { harness: 'pi' })), { harness: 'claude', model: 'claude-x' }, harnesses), 'a')
  assert.equal(c.label, 'Default · claude-x')
  assert.equal(c.warning, 'T a would get claude-x, which pi does not list.')
})

test('an unanswered harness list gives no options and no warning', () => {
  const c = cell(preflightRows(routine(agent('a')), { harness: 'claude', model: 'sonnet' }), 'a')
  assert.deepEqual([c.label, c.options, c.warning], ['Default · sonnet', [], undefined])
})

test("a step's own model wins, and one the list lacks is added as an option", () => {
  const rows = preflightRows(routine(agent('a', { model: 'opus' }), agent('b', { model: 'mine' })), { harness: 'claude', model: 'sonnet' }, harnesses)
  assert.deepEqual([cell(rows, 'a').value, cell(rows, 'a').label, cell(rows, 'a').defaultLabel], ['opus', 'Opus', 'Default · Sonnet'])
  assert.equal(cell(rows, 'b').label, 'mine')
  assert.deepEqual(cell(rows, 'b').options.map((m) => m.id), ['sonnet', 'opus', 'haiku', 'mine'])
})

test('judge rows: gate, loop exit after its body, and their models', () => {
  const r = routine(loop('l', 2, [command('c')], { kind: 'all', of: [tests, judge()] }), { kind: 'gate', id: 'g', title: 'Gate', pass: judge('opus') })
  const rows = (start: Parameters<typeof preflightRows>[1]) => preflightRows(r, start, harnesses).filter((x) => x.sub === 'judge')
  assert.deepEqual(preflightRows(r, { harness: 'claude' }).map((x) => x.id), ['c', 'l:judge', 'g:judge'])
  assert.deepEqual(rows({ harness: 'claude', model: 'sonnet' }).map((x) => [x.icon, x.title, x.right]), [
    ['checkpoint', 'l', { kind: 'judge', model: 'Haiku' }],
    ['checkpoint', 'Gate', { kind: 'judge', model: 'Opus' }],
  ])
  for (const harness of ['pi', 'agy'] as const) assert.deepEqual(rows({ harness, model: 'kimi' })[0].right, { kind: 'judge', model: harness === 'pi' ? 'Kimi K2' : 'kimi' })
  assert.deepEqual(rows({ harness: 'pi' })[0].right, { kind: 'judge', model: 'Haiku' })
})

test('rounds with 0, 1 and 2 loops', () => {
  assert.equal(roundsLine(routine(command('c'))), undefined)
  assert.equal(roundsLine(routine(loop('a', 5, []))), '5 rounds')
  assert.equal(roundsLine(routine(loop('a', 5, [loop('b', 3, [])]))), '5, 3 rounds')
  assert.equal(roundsLine(routine(loop('a', 1, []))), '1 round')
})

test('progress counts finished steps and names the running one with its round', () => {
  const r = routine(command('first'), loop('l', 4, [command('second'), command('third')]), agent('last'))
  const live = (states: Live['states'], iterations: Live['iterations'] = {}) => ({ states, iterations })
  assert.deepEqual(progress(r, live({})), { states: ['idle', 'idle', 'idle', 'idle'], done: 0, total: 4 })
  assert.deepEqual(progress(r, live({ first: 'done', l: 'running', second: 'verified', third: 'running' }, { l: 2 })), {
    states: ['done', 'verified', 'running', 'idle'], done: 2, total: 4, running: 'third · round 2 of 4',
  })
  assert.equal(progress(r, live({ first: 'running' })).running, 'first')
  assert.equal(progress(r, live({ last: 'claimed' })).done, 1)
  assert.equal(progress(r, live({ last: 'failed' })).done, 0)
})
