import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Block, Routine, Step } from './model.ts'
import { apply, tryEdit, ROUTINE, type Edit } from './edit.ts'

const step = (id: string, extra: Partial<Step> = {}): Step => ({ kind: 'step', id, run: { kind: 'agent', role: 'builder' }, ...extra })
const until = { kind: 'iterations', n: 2 } as const
const loop = (id: string, body: Block[]): Block => ({ kind: 'loop', id, body, until, limits: { iterations: 2 } })
const par = (id: string, ...branches: Block[][]): Block => ({ kind: 'parallel', id, branches })
const routine = (...blocks: Block[]): Routine => ({ name: 'x', trigger: { kind: 'manual' }, blocks })

/** The ids of a block list as one line: loops and maps as id(...), parallels as id[a b|c], branches as id{case: ...}. */
const tree = (bs: Block[]): string =>
  bs.map((b) => {
    if (b.kind === 'loop' || b.kind === 'map') return `${b.id}(${tree(b.body)})`
    if (b.kind === 'parallel') return `${b.id}[${b.branches.map(tree).join('|')}]`
    if (b.kind === 'branch') return `${b.id}{${Object.entries(b.cases).map(([k, v]) => `${k}: ${tree(v)}`).concat(b.else ? [`else: ${tree(b.else)}`] : []).join('; ')}}`
    return b.id
  }).join(' ')
const refuses = (f: () => unknown, message: RegExp) => assert.throws(f, (e: Error) => message.test(e.message))

test('add appends to the routine, a loop, or a parallel branch', () => {
  const r = routine(step('a'), loop('L', [step('b')]), par('P', [step('c')], [step('d')]))
  let got = apply(r, { op: 'add', block: step('x') })
  assert.equal(tree(got.blocks), 'a L(b) P[c|d] x')
  got = apply(r, { op: 'add', block: step('x'), at: { in: 'L' } })
  assert.equal(tree(got.blocks), 'a L(b x) P[c|d]')
  got = apply(r, { op: 'add', block: step('x'), at: { in: 'P', branch: 1 } })
  assert.equal(tree(got.blocks), 'a L(b) P[c|d x]')
  got = apply(r, { op: 'add', block: step('x'), at: { in: 'P', branch: 2 } })
  assert.equal(tree(got.blocks), 'a L(b) P[c|d|x]')
})

test('add after and before place next to a sibling inside a loop', () => {
  const r = routine(step('a'), loop('L', [step('b'), step('c')]))
  assert.equal(tree(apply(r, { op: 'add', block: step('x'), at: { after: 'b' } }).blocks), 'a L(b x c)')
  assert.equal(tree(apply(r, { op: 'add', block: step('x'), at: { before: 'b' } }).blocks), 'a L(x b c)')
  assert.equal(tree(apply(r, { op: 'add', block: step('x'), at: { before: 'a' } }).blocks), 'x a L(b c)')
})

test('add refuses a bad place with the next step', () => {
  const r = routine(step('a'), par('P', [step('c')]))
  const add = (at: object, block: unknown = step('x')) => () => apply(r, { op: 'add', block: block as Block, at })
  refuses(add({ after: 'nope' }), /no block "nope"; run graph show <file> to list ids/)
  refuses(add({ in: 'a' }), /"a" is a step; only loop, map, parallel and branch hold blocks/)
  refuses(add({ in: 'P' }), /"P" is a parallel: add --branch <0\.\.1>, where 1 makes a new branch/)
  refuses(add({ in: 'P', branch: 5 }), /--branch <0\.\.1>/)
  refuses(add({ in: 'P', branch: 0, after: 'a' }), /use one of --in, --after and --before/)
  refuses(add({}, 'text'), /the block must be a JSON object with a kind and an id/)
  refuses(add({}, { kind: 'step' }), /the block must be a JSON object with a kind and an id/)
  refuses(add({}, null), /the block must be a JSON object with a kind and an id/)
})

test('wrap puts neighbours in a loop body, in document order', () => {
  const r = routine(step('a'), step('b'), step('c'))
  const got = apply(r, { op: 'wrap', ids: ['b', 'a'], into: { kind: 'loop', id: 'L', until, limits: { iterations: 2 } } as unknown as Block })
  assert.equal(tree(got.blocks), 'L(a b) c')
})

test('wrap into a parallel makes one branch per block', () => {
  const r = routine(step('z'), loop('L', [step('a'), step('b'), step('c')]))
  const got = apply(r, { op: 'wrap', ids: ['b', 'c'], into: { kind: 'parallel', id: 'P' } as unknown as Block })
  assert.equal(tree(got.blocks), 'z L(a P[b|c])')
})

test('wrap refuses blocks that are not neighbours', () => {
  const r = routine(step('a'), step('b'), step('c'), loop('L', [step('x')]))
  const wrap = (ids: string[], into: unknown = { kind: 'loop', id: 'W' }) => () => apply(r, { op: 'wrap', ids, into: into as Block })
  refuses(wrap(['a', 'c']), /"a" and "c" are not side by side in the same list; wrap only neighbours/)
  refuses(wrap(['a', 'x']), /"a" and "x" are not side by side in the same list; wrap only neighbours/)
  refuses(wrap(['nope']), /no block "nope"; run graph show <file> to list ids/)
  refuses(wrap(['a'], { kind: 'step', id: 'W' }), /only a loop or a parallel can wrap blocks/)
  refuses(wrap(['a'], { kind: 'loop', id: 'W', body: [] }), /leave out body and branches: wrap fills them with the blocks it wraps/)
  refuses(wrap(['a'], { kind: 'parallel', id: 'W', branches: [] }), /leave out body and branches/)
  refuses(wrap(['a'], 'text'), /the block must be a JSON object with a kind and an id/)
  refuses(wrap([]), /name at least one block to wrap/)
})

const run = (r: Routine, id: string) => (r.blocks.find((b) => b.id === id) as Step).run

test('set writes a nested path, creating objects on the way', () => {
  const r = routine(step('build'))
  const got = apply(r, { op: 'set', target: 'build', path: 'run.budget.usd', value: 0.5 })
  assert.deepEqual(run(got, 'build'), { kind: 'agent', role: 'builder', budget: { usd: 0.5 } })
  assert.equal(apply(got, { op: 'set', target: 'build', path: 'in.0', value: 'a.b' }).blocks[0].id, 'build')
})

test('set indexes into arrays and reaches blocks inside a loop', () => {
  const r = routine(loop('L', [step('b', { in: ['x', 'y'] })]))
  const got = apply(r, { op: 'set', target: 'b', path: 'in.1', value: 'z' })
  assert.deepEqual(((got.blocks[0] as { body: Step[] }).body[0]).in, ['x', 'z'])
})

test('set with no value deletes the field', () => {
  const r = routine(step('build', { in: ['a', 'b'], title: 'T' }))
  const got = apply(r, { op: 'set', target: 'build', path: 'title' })
  assert.ok(!('title' in got.blocks[0]))
  assert.deepEqual((apply(r, { op: 'set', target: 'build', path: 'in.0' }).blocks[0] as Step).in, ['b'])
  assert.deepEqual(apply(r, { op: 'set', target: 'build', path: 'run.budget.usd' }), r, 'deleting what is not there changes nothing and creates nothing')
})

test('set on @routine changes the trigger and the name', () => {
  const r = routine(step('a'))
  assert.deepEqual(apply(r, { op: 'set', target: ROUTINE, path: 'trigger', value: { kind: 'cron', schedule: '0 9 * * 1' } }).trigger, { kind: 'cron', schedule: '0 9 * * 1' })
  assert.equal(apply(r, { op: 'set', target: ROUTINE, path: 'name', value: 'y' }).name, 'y')
})

test('set refuses structural paths', () => {
  const r = routine(step('a'), loop('L', [step('b')]))
  const set = (target: string, path: string) => () => apply(r, { op: 'set', target, path, value: [] })
  for (const path of ['kind', 'body', 'branches', 'cases', 'else', 'body.0.id', 'cases.x']) refuses(set('L', path), new RegExp(`"${path.replace('.', '\\.')}" changes structure; use graph add, wrap or rm`))
  refuses(set(ROUTINE, 'blocks'), /"blocks" changes structure; use graph add, wrap or rm/)
  refuses(set(ROUTINE, 'blocks.0.id'), /changes structure; use graph add, wrap or rm/)
  assert.doesNotThrow(set('a', 'blocks'), 'blocks is only structural on the routine')
})

test('set refuses a path through something that is not an object, and paths that are not paths', () => {
  const r = routine(step('a', { title: 'T' }))
  const set = (path: string, target = 'a') => () => apply(r, { op: 'set', target, path, value: 1 })
  refuses(set('title.x'), /"title" in "title\.x" is not an object/)
  refuses(set('run.role.x'), /"role" in "run\.role\.x" is not an object/)
  refuses(set('nope', 'nope'), /no block "nope"; run graph show <file> to list ids/)
  refuses(set(''), /"" is not a path/)
  refuses(set('run..role'), /"run\.\.role" is not a path/)
  refuses(set('__proto__.polluted'), /is not a path/)
  refuses(set('run.constructor.prototype.x'), /is not a path/)
  assert.equal(({} as Record<string, unknown>).polluted, undefined)
})

test('rm removes a block and everything inside it', () => {
  const r = routine(step('a'), loop('L', [step('b'), step('c')]))
  assert.equal(tree(apply(r, { op: 'rm', id: 'L' }).blocks), 'a')
  assert.equal(tree(apply(r, { op: 'rm', id: 'b' }).blocks), 'a L(c)')
  assert.deepEqual(apply(routine(step('a')), { op: 'rm', id: 'a' }).blocks, [])
  refuses(() => apply(r, { op: 'rm', id: 'nope' }), /no block "nope"; run graph show <file> to list ids/)
})

test('rm drops a parallel branch it empties, and keeps the others', () => {
  const r = routine(par('P', [step('c')], [step('d'), step('e')]))
  assert.equal(tree(apply(r, { op: 'rm', id: 'c' }).blocks), 'P[d e]')
  assert.equal(tree(apply(r, { op: 'rm', id: 'd' }).blocks), 'P[c|e]')
})

test('lookups search map bodies and branch cases and else', () => {
  const r = routine({ kind: 'map', id: 'M', over: 'x.items', as: 'it', max: 2, body: [step('m1')] }, {
    kind: 'branch', id: 'B', on: 'x.kind', cases: { yes: [step('y1')] }, else: [step('e1')],
  })
  assert.equal(tree(apply(r, { op: 'rm', id: 'm1' }).blocks), 'M() B{yes: y1; else: e1}')
  assert.equal(tree(apply(r, { op: 'rm', id: 'y1' }).blocks), 'M(m1) B{yes: ; else: e1}')
  assert.equal(tree(apply(r, { op: 'add', block: step('x'), at: { after: 'e1' } }).blocks), 'M(m1) B{yes: y1; else: e1 x}')
  assert.equal(tree(apply(r, { op: 'add', block: step('x'), at: { in: 'M' } }).blocks), 'M(m1 x) B{yes: y1; else: e1}')
  refuses(() => apply(r, { op: 'add', block: step('x'), at: { in: 'B' } }), /"B" is a branch: add --case <name>/)
  assert.equal(apply(r, { op: 'set', target: 'e1', path: 'title', value: 'T' }).blocks.length, 2)
})

test('apply never mutates its input', () => {
  const r = routine(step('a'), step('b'), loop('L', [step('c')]), par('P', [step('d')]))
  const before = structuredClone(r)
  const block = step('x')
  const into = { kind: 'loop', id: 'W', until, limits: { iterations: 1 } } as unknown as Block
  const edits: Edit[] = [
    { op: 'add', block, at: { in: 'L' } }, { op: 'add', block, at: { in: 'P', branch: 1 } }, { op: 'add', block },
    { op: 'wrap', ids: ['a', 'b'], into }, { op: 'wrap', ids: ['c'], into },
    { op: 'set', target: 'a', path: 'run.budget.usd', value: 1 }, { op: 'set', target: ROUTINE, path: 'name', value: 'y' }, { op: 'set', target: 'a', path: 'run' },
    { op: 'rm', id: 'L' }, { op: 'rm', id: 'd' },
  ]
  for (const e of edits) {
    apply(r, e)
    assert.deepEqual(r, before, JSON.stringify(e))
  }
  assert.deepEqual(block, step('x'), 'the block passed in is not changed or shared')
  const added = apply(r, { op: 'add', block }).blocks.at(-1)
  assert.notEqual(added, block)
})

test('tryEdit lists only the errors the edit introduced', () => {
  const r = routine(step('a', { in: ['later.out'] }))
  const branch = { kind: 'branch', id: 'br', on: 'a.k', cases: {} } as unknown as Block
  const got = tryEdit(r, { op: 'add', block: branch })
  assert.ok(got.issues.some((i) => i.rule === 'unknown-ref' && i.at === 'a'), 'the old error is still reported')
  assert.deepEqual(got.introduced.map((i) => `${i.rule}:${i.at}`), ['branch-cases:br'])
  assert.equal(tree(got.routine.blocks), 'a br{}')
  assert.deepEqual(tryEdit(r, { op: 'set', target: 'a', path: 'title', value: 'T' }).introduced, [], 'a harmless edit introduces nothing')
  assert.deepEqual(tryEdit(r, { op: 'rm', id: 'a' }).introduced, [], 'removing the broken block introduces nothing')
  refuses(() => tryEdit(r, { op: 'rm', id: 'nope' }), /no block "nope"/)
})

test('add refuses --branch when the target block is not a parallel', () => {
  const r = routine(
    step('s'),
    loop('L', [step('b')]),
    { kind: 'map', id: 'M', over: 's.items', as: 'it', max: 2, body: [step('m1')] },
  )
  refuses(() => apply(r, { op: 'add', block: step('x'), at: { in: 'L', branch: 0 } }), /"L" is a loop; --branch is only for a parallel/)
  refuses(() => apply(r, { op: 'add', block: step('x'), at: { in: 'M', branch: 0 } }), /"M" is a map; --branch is only for a parallel/)
  refuses(() => apply(r, { op: 'add', block: step('x'), at: { in: 's', branch: 0 } }), /"s" is a step; --branch is only for a parallel/)
})

test('set appends at array length and refuses indices past the end of a list', () => {
  const r = routine(loop('L', [step('b', { in: ['x', 'y'] })]))
  const appended = apply(r, { op: 'set', target: 'b', path: 'in.2', value: 'z' })
  assert.deepEqual(((appended.blocks[0] as { body: Step[] }).body[0]).in, ['x', 'y', 'z'])
  refuses(
    () => apply(r, { op: 'set', target: 'b', path: 'in.3', value: 'z' }),
    /"3" in "in\.3" is past the end of the list \(length 2\)/,
  )
  const compound: Routine = routine({
    kind: 'loop', id: 'C', body: [step('b')], limits: { iterations: 2 },
    until: { kind: 'all', of: [{ kind: 'tests', command: 'npm test' }] },
  })
  refuses(
    () => apply(compound, { op: 'set', target: 'C', path: 'until.of.2.command', value: 'true' }),
    /"2" in "until\.of\.2\.command" is past the end of the list \(length 1\)/,
  )
})

test('add --in a branch takes --case, and --case else is the else list', () => {
  const r = routine({ kind: 'branch', id: 'B', on: 'x.kind', cases: { yes: [step('y1')] }, else: [step('e1')] }, step('s'))
  assert.equal(tree(apply(r, { op: 'add', block: step('x'), at: { in: 'B', case: 'yes' } }).blocks), 'B{yes: y1 x; else: e1} s')
  assert.equal(tree(apply(r, { op: 'add', block: step('x'), at: { in: 'B', case: 'else' } }).blocks), 'B{yes: y1; else: e1 x} s')
  assert.equal(tree(apply(r, { op: 'add', block: step('x'), at: { in: 'B', case: 'no' } }).blocks), 'B{yes: y1; no: x; else: e1} s', 'a new case is made')
  const bare = routine({ kind: 'branch', id: 'B', on: 'x.kind', cases: {} }, step('s'))
  assert.equal(tree(apply(bare, { op: 'add', block: step('x'), at: { in: 'B', case: 'else' } }).blocks), 'B{else: x} s', 'a new else is made')
  assert.equal(r.blocks[0].kind === 'branch' && r.blocks[0].else?.length, 1, 'the input is not changed')
})

test('add refuses --case anywhere but in a branch, and --branch in a branch', () => {
  const r = routine({ kind: 'branch', id: 'B', on: 'x.kind', cases: {} }, loop('L', []), par('P', [step('c')]), step('s'))
  refuses(() => apply(r, { op: 'add', block: step('x'), at: { in: 'L', case: 'a' } }), /"L" is a loop; --case is only for a branch/)
  refuses(() => apply(r, { op: 'add', block: step('x'), at: { in: 'P', branch: 0, case: 'a' } }), /"P" is a parallel; --case is only for a branch/)
  refuses(() => apply(r, { op: 'add', block: step('x'), at: { in: 's', case: 'a' } }), /"s" is a step; --case is only for a branch/)
  refuses(() => apply(r, { op: 'add', block: step('x'), at: { in: 'B', branch: 0 } }), /"B" is a branch; use --case <name>, not --branch/)
  refuses(() => apply(r, { op: 'add', block: step('x'), at: { case: 'a' } }), /--case requires --in <id>/)
  refuses(() => apply(r, { op: 'add', block: step('x'), at: { in: 'B', case: 'a', after: 's' } }), /use one of --in, --after and --before/)
  refuses(() => apply(r, { op: 'add', block: step('x'), at: { in: 'B', case: '__proto__' } }), /"__proto__" is not a case name/)
})
