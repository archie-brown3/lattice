import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tryEdit } from '../core/edit.ts'
import type { Routine } from '../core/model.ts'
import { makeBlock, PALETTE_ITEMS } from './blocks.ts'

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
