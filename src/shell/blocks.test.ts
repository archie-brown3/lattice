import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tryEdit } from '../core/edit.ts'
import type { Routine } from '../core/model.ts'
import { blockIdForNode, exitId, joinId, keyOpens } from '../graph.ts'
import { asPaletteKind, makeBlock, PALETTE_ITEMS } from './blocks.ts'

const empty = (): Routine => ({ name: 'scratch', trigger: { kind: 'manual' }, blocks: [] })

test('every palette block template is valid when added to an empty routine', () => {
  for (const item of PALETTE_ITEMS) {
    const r = empty()
    const block = makeBlock(item.kind, r, 'builder')
    const out = tryEdit(r, { op: 'add', block })
    assert.deepEqual(out.introduced, [], `${item.kind} introduced errors: ${JSON.stringify(out.introduced)}`)
  }
})

test('every palette block template is valid when added inside a loop', () => {
  const base = empty()
  const loop = makeBlock('loop', base, 'builder')
  const withLoop = tryEdit(base, { op: 'add', block: loop }).routine
  for (const item of PALETTE_ITEMS) {
    const block = makeBlock(item.kind, withLoop, 'builder')
    const out = tryEdit(withLoop, { op: 'add', block, at: { in: loop.id } })
    assert.deepEqual(out.introduced, [], `${item.kind} inside loop introduced errors: ${JSON.stringify(out.introduced)}`)
  }
})

test('deleting the last block leaves an empty routine that accepts new blocks cleanly', () => {
  const loop = makeBlock('loop', empty(), 'builder')
  const withLoop = tryEdit(empty(), { op: 'add', block: loop }).routine
  const cleared = tryEdit(withLoop, { op: 'rm', id: loop.id })
  assert.deepEqual(cleared.introduced, [])
  assert.equal(cleared.routine.blocks.length, 0)
  const branch = makeBlock('branch', cleared.routine, 'builder')
  const added = tryEdit(cleared.routine, { op: 'add', block: branch })
  assert.deepEqual(added.introduced, [])
  assert.equal(added.routine.blocks.length, 1)
  // Adding a block into a branch case works and validates cleanly
  const step = makeBlock('command', added.routine, 'builder')
  const inCase = tryEdit(added.routine, { op: 'add', block: step, at: { in: branch.id, case: 'fail' } })
  assert.deepEqual(inCase.introduced, [])
})

test('exit and join canvas node ids resolve to their owning block', () => {
  const loop = makeBlock('loop', empty(), 'builder')
  const par = makeBlock('parallel', tryEdit(empty(), { op: 'add', block: loop }).routine, 'builder')
  const r = tryEdit(tryEdit(empty(), { op: 'add', block: loop }).routine, { op: 'add', block: par }).routine
  assert.equal(blockIdForNode(r, exitId(loop.id)), loop.id)
  assert.equal(blockIdForNode(r, joinId(par.id)), par.id)
  assert.equal(keyOpens(r, 'Enter', exitId(loop.id)), loop.id)
  assert.equal(blockIdForNode(r, 'trigger'), undefined)
})

test('only a palette kind dropped on the canvas adds a block', () => {
  assert.equal(asPaletteKind('loop'), 'loop')
  assert.equal(asPaletteKind('  gate '), 'gate') // a browser may pad text/plain
  // Text dragged in from somewhere else is not a block: the canvas drops it rather than adding nonsense.
  for (const raw of ['', 'hello world', 'json', 'undefined', 'null', 'assets/logo.png', undefined]) assert.equal(asPaletteKind(raw), undefined)
  // Every kind the palette offers is accepted, so the guard cannot drift from the palette.
  for (const item of PALETTE_ITEMS) assert.equal(asPaletteKind(item.kind), item.kind)
})
