import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pinHelp } from './graph.ts'

test('the pinned count explains itself and lists the globs', () => {
  assert.deepEqual(pinHelp(['tests/**', 'package.json']), {
    text: "Files the agent can't change without stopping the loop",
    globs: ['tests/**', 'package.json'],
    always: "Always: the run's copy of the routine and its roles",
  })
  assert.deepEqual(pinHelp(undefined).globs, [])
})
