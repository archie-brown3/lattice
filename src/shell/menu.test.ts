import { test } from 'node:test'
import assert from 'node:assert/strict'
import { matchingBlocks } from './blocks.ts'

const names = (q: string) => matchingBlocks(q).map((i) => i.label)

test('the insert menu lists all seven blocks in the table order', () => {
  assert.deepEqual(names(''), ['Agent', 'Command', 'Person', 'Checkpoint', 'Loop', 'Branch', 'Parallel'])
})

test('the filter matches name or description, ignoring case', () => {
  assert.deepEqual(names('LOO'), ['Loop'])
  assert.deepEqual(names('shell'), ['Command'])
  assert.deepEqual(names('zzz'), [])
})
