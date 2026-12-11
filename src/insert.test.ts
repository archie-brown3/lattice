import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Block, Routine } from './core/model.ts'
import { tryEdit, type Place } from './core/edit.ts'
import { toGraph } from './graph.ts'
import { emptyCases, insertPoints, pointFor, type Rect } from './insert.ts'

const cmd = (id: string): Block => ({ kind: 'step', id, run: { kind: 'command', command: 'true' } })
const routine = (...blocks: Block[]): Routine => ({ name: 'r', trigger: { kind: 'manual' }, blocks })
const loop = (id: string, body: Block[]): Block => ({ kind: 'loop', id, until: { kind: 'tests', command: 'true' }, limits: { iterations: 2 }, body })

const rect = (x: number, y: number, width = 100, height = 40): Rect => ({ x, y, width, height })
/** Every node of the graph, frames included, at the origin unless placed. */
function rects(r: Routine, at: Record<string, Rect> = {}) {
  const g = toGraph(r)
  const out: Record<string, Rect> = {}
  for (const id of g.order) out[id] = at[id] ?? rect(0, 0)
  return { g, out }
}
const points = (r: Routine, at?: Record<string, Rect>) => {
  const { g, out } = rects(r, at)
  return insertPoints(r, g, out)
}

/** The ids of the list that holds `id`, after the edit. */
function listOf(list: Block[], id: string): string[] | undefined {
  if (list.some((b) => b.id === id)) return list.map((b) => b.id)
  for (const b of list) {
    const lists = b.kind === 'loop' || b.kind === 'map' ? [b.body] : b.kind === 'parallel' ? b.branches
      : b.kind === 'branch' ? [...Object.values(b.cases), b.else ?? []] : []
    for (const l of lists) {
      const hit = listOf(l, id)
      if (hit) return hit
    }
  }
}

/** Every place applies cleanly and puts the new block in the expected list. */
function lands(r: Routine, places: Place[], lists: string[][]) {
  places.forEach((at, i) => {
    const { routine: next, introduced } = tryEdit(r, { op: 'add', block: cmd('new'), at })
    assert.deepEqual(introduced, [], JSON.stringify(at))
    assert.deepEqual(listOf(next.blocks, 'new'), lists[i], JSON.stringify(at))
  })
}
const places = (r: Routine) => points(r).map((p) => p.place)

test('a flat list: before each block, then the end', () => {
  const r = routine(cmd('a'), cmd('b'))
  assert.deepEqual(places(r), [{ before: 'a' }, { before: 'b' }, { after: 'b' }])
  lands(r, places(r), [['new', 'a', 'b'], ['a', 'new', 'b'], ['a', 'b', 'new']])
})

test('a loop: before the frame, inside it, to the exit, and the end', () => {
  const r = routine(loop('l', [cmd('a'), cmd('b')]))
  assert.deepEqual(places(r), [{ before: 'l' }, { before: 'a' }, { before: 'b' }, { after: 'b' }, { after: 'l' }])
  lands(r, places(r), [['new', 'l'], ['new', 'a', 'b'], ['a', 'new', 'b'], ['a', 'b', 'new'], ['l', 'new']])
})

test('a parallel: each branch has a before and an after', () => {
  const r = routine({ kind: 'parallel', id: 'p', branches: [[cmd('a')], [cmd('b')]] })
  assert.deepEqual(places(r), [{ before: 'p' }, { before: 'a' }, { after: 'a' }, { before: 'b' }, { after: 'b' }, { after: 'p' }])
  lands(r, places(r), [['new', 'p'], ['new', 'a'], ['a', 'new'], ['new', 'b'], ['b', 'new'], ['p', 'new']])
})

test('a branch with an empty case: nothing for the empty case on the canvas', () => {
  const r = routine({ kind: 'branch', id: 'br', on: { kind: 'tests', command: 'true' }, cases: { pass: [cmd('a')], fail: [] } }, cmd('z'))
  assert.deepEqual(places(r), [{ before: 'br' }, { before: 'a' }, { after: 'a' }, { before: 'z' }, { after: 'z' }])
  lands(r, places(r), [['new', 'br', 'z'], ['new', 'a'], ['a', 'new'], ['br', 'new', 'z'], ['br', 'z', 'new']])
})

test('an empty routine: one point below the trigger', () => {
  const r = routine()
  assert.deepEqual(points(r, { trigger: rect(0, 0) }), [{ id: 'end', place: {}, x: 50, y: 64, label: 'Add a block to r' }])
  lands(r, [{}], [['new']])
})

test('an empty loop body: one point beside the exit', () => {
  const r = routine(loop('l', []))
  const p = points(r, { 'l:exit': rect(30, 100) }).find((x) => x.place.in === 'l')
  assert.deepEqual(p, { id: 'in:l', place: { in: 'l' }, x: 20, y: 120, label: 'Add a block to l' })
})

test('flow down: half a layer gap above a block, the end below the lowest node', () => {
  const r = routine({ ...cmd('a'), title: 'First' }, cmd('b'))
  assert.deepEqual(points(r, { trigger: rect(0, 0), a: rect(0, 100), b: rect(0, 200) }).map((p) => [p.x, p.y, p.label]), [
    [50, 76, 'Add a block before First'],
    [50, 176, 'Add a block before b'],
    [50, 264, 'Add a block after b'],
  ])
})

test('flow right in a frame: 10px before the first block, 36px elsewhere', () => {
  const r = routine(loop('l', [cmd('a'), cmd('b')]))
  const got = points(r, { l: rect(0, 100, 400, 140), a: rect(20, 180), b: rect(192, 180), 'l:exit': rect(364, 180) })
  assert.deepEqual(got.filter((p) => p.id.endsWith(':a') || p.id.endsWith(':b')).map((p) => [p.x, p.y]), [[10, 200], [156, 200], [328, 200]])
})

test('after a case: 12px past it, and the next block\'s point moves to 14px', () => {
  const r = routine({ kind: 'branch', id: 'br', on: { kind: 'tests', command: 'true' }, cases: { pass: [cmd('a')], fail: [] } }, cmd('z'))
  const got = points(r, { br: rect(0, 100), a: rect(0, 188), z: rect(0, 276) })
  assert.equal(got.find((p) => p.id === 'after:a')!.y, 240)
  assert.equal(got.find((p) => p.id === 'before:z')!.y, 262)
})

test('a branch that ends the routine: the end point clears the case point', () => {
  const r = routine({ kind: 'branch', id: 'br', on: { kind: 'tests', command: 'true' }, cases: { pass: [cmd('a')], fail: [] } })
  const got = points(r, { br: rect(0, 100), a: rect(0, 188) })
  const [afterA, end] = ['after:a', 'after:br'].map((id) => got.find((p) => p.id === id)!)
  assert.ok(end.y - afterA.y >= 22)
})

test('a node not yet measured has no point', () => {
  const r = routine(cmd('a'))
  assert.deepEqual(insertPoints(r, toGraph(r), {}), [])
})

test('"/" opens at the end of a loop body, after the selected block, or at the end', () => {
  const r = routine(cmd('a'), loop('l', [cmd('x'), cmd('y')]), loop('e', []), cmd('z'))
  const all = points(r)
  const at = (p: Place) => pointFor(r, all, p)?.id
  assert.equal(at({ in: 'l' }), 'after:y')
  assert.equal(at({ in: 'e' }), 'in:e')
  assert.equal(at({ after: 'a' }), 'before:l') // not last: the next block's point inserts in the same place
  assert.equal(at({ after: 'x' }), 'before:y')
  assert.equal(at({ after: 'y' }), 'after:y')
  assert.equal(at({}), 'after:z')
})

test('only the empty cases of a branch get a "+" on their chip', () => {
  const b: Block = { kind: 'branch', id: 'b', on: 'k', cases: { pass: [cmd('p')], fail: [] }, else: [] }
  assert.deepEqual(emptyCases(b), ['fail', 'else'])
  assert.deepEqual(emptyCases(cmd('a')), [])
  const added = tryEdit(routine(b), { op: 'add', block: cmd('n'), at: { in: 'b', case: 'else' } })
  assert.ok('routine' in added)
})
