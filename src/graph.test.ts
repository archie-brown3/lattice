import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Condition, Routine, Verdict } from './core/model.ts'
import { fresh } from './demo.ts'
import { failureReason, judgeText, keyOpens, pinHelp } from './graph.ts'

test('the pinned count explains itself and lists the globs', () => {
  assert.deepEqual(pinHelp(['tests/**', 'package.json']), {
    text: "Files the agent can't change without stopping the loop",
    globs: ['tests/**', 'package.json'],
    always: "Always: the run's copy of the routine and its roles",
  })
  assert.deepEqual(pinHelp(undefined).globs, [])
})

const judge: Condition = { kind: 'judge', criteria: ['good'], inspects: ['files'] }

test('a judge verdict names what it inspected, pass or fail, inside a composite too', () => {
  const failed: Verdict = { pass: false, authority: 'llm', detail: 'no', inspects: ['files'] }
  assert.equal(judgeText(failed, judge), 'Judge failed · inspected files')
  assert.equal(judgeText({ ...failed, pass: true, inspects: ['files', 'transcript'] }, judge), 'Judge passed · inspected files, transcript')
  const both: Verdict = { pass: false, authority: 'llm', detail: 'all of 2', children: [{ pass: true, authority: 'deterministic', detail: 'ok' }, failed] }
  assert.equal(judgeText(both, { kind: 'all', of: [{ kind: 'tests', command: 't' }, judge] }), 'Judge failed · inspected files')
})

test('a judge with nothing to judge yet names what it is set to inspect; other verdicts get no judge text', () => {
  assert.equal(judgeText({ pass: false, authority: 'llm', detail: 'insufficient evidence' }, judge), 'Judge failed · inspects files')
  assert.equal(judgeText({ pass: true, authority: 'deterministic', detail: 'ok' }, { kind: 'tests', command: 't' }), undefined)
  assert.equal(judgeText(undefined, judge), undefined)
})

test('a failed block says why, without the runner\'s prefixes', () => {
  const live = { ...fresh(), states: { work: 'failed' as const }, exits: { work: { state: 'failed', reason: 'Error: step work attempt 1: hit its turn budget' } } }
  assert.equal(failureReason(live, 'work'), 'hit its turn budget')
  assert.equal(failureReason({ ...live, states: { work: 'claimed' as const } }, 'work'), undefined)
  assert.equal(failureReason(fresh(), 'work'), undefined)
})

test('Enter and Space on a focused block open it; nothing else does', () => {
  const r: Routine = { name: 'r', trigger: { kind: 'manual' }, blocks: [{ kind: 'step', id: 'work', run: { kind: 'command', command: 'true' } }] }
  assert.equal(keyOpens(r, 'Enter', 'work'), 'work')
  assert.equal(keyOpens(r, ' ', 'work'), 'work')
  assert.equal(keyOpens(r, 'Tab', 'work'), undefined)
  assert.equal(keyOpens(r, 'Enter', 'trigger'), undefined)
  assert.equal(keyOpens(r, 'Enter', undefined), undefined)
})
