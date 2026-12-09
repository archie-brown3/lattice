import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EFFORTS } from '../core/model.ts'
import { EFFORT_LABELS } from './inspect.ts'

test('every reasoning level reads as plain English', () => {
  assert.deepEqual(EFFORTS.map((e) => EFFORT_LABELS[e]), ['Off', 'Minimal', 'Low', 'Medium', 'High', 'Extra high', 'Max'])
})
