import { test } from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Routine } from '../core/model.ts'
import { editable, editFile, newFile } from './edit-file.ts'

/** A routine with a step another block reads: renaming `build` breaks the gate. */
const routine: Routine = {
  name: 'r', trigger: { kind: 'manual' },
  blocks: [
    { kind: 'step', id: 'build', run: { kind: 'agent', role: 'builder' }, out: ['ok'] },
    { kind: 'gate', id: 'gate', pass: { kind: 'check', ref: 'build.ok', op: '==', value: true } },
  ],
}
const dir = () => mkdtempSync(join(tmpdir(), 'lattice-edit-file-'))
const pretty = (r: unknown) => JSON.stringify(r, null, 2) + '\n'
/** A routine file in a fresh folder. */
const fixture = (r: unknown = routine, name = 'r.json') => {
  const file = join(dir(), name)
  writeFileSync(file, pretty(r))
  return file
}

test('an edit that introduces an error is refused unless forced', () => {
  const file = fixture()
  const rename = { op: 'set', target: 'build', path: 'id', value: 'b2' } as const
  const refused = editFile(file, rename)
  assert.equal(refused.written, false)
  assert.ok(refused.introduced.some((i) => i.rule === 'unknown-ref' && i.at === 'gate'))
  assert.match(refused.error!, /the edit adds 1 error\(s\); fix them in the same edit, or pass --force/)
  assert.equal(readFileSync(file, 'utf8'), pretty(routine))
  const forced = editFile(file, rename, { force: true })
  assert.equal(forced.written, true)
  assert.equal(forced.ok, false, 'the file is written but still has the error')
  assert.equal(forced.error, undefined)
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).blocks[0].id, 'b2')
})

test('force never writes a shape error', () => {
  const file = fixture()
  const got = editFile(file, { op: 'add', block: { kind: 'step', id: 'x' } as never }, { force: true })
  assert.equal(got.written, false)
  assert.ok(got.introduced.some((i) => i.rule === 'shape' && i.at === 'x'))
  assert.match(got.error!, /shape/)
  assert.equal(readFileSync(file, 'utf8'), pretty(routine))
})

test('a refused edit leaves the file byte-for-byte unchanged', () => {
  const file = fixture()
  const before = readFileSync(file)
  const bad = [
    { op: 'rm', id: 'nope' },
    { op: 'add', block: 'text' },
    { op: 'set', target: 'build', path: 'body', value: [] },
    { op: 'set', target: 'build', path: 'id', value: 'b2' },
  ] as never[]
  for (const e of bad) assert.equal(editFile(file, e).written, false, JSON.stringify(e))
  assert.deepEqual(readFileSync(file), before)
  assert.deepEqual(readdirSync(join(file, '..')), ['r.json'])
})

test('an edit apply cannot make is refused with its message', () => {
  const got = editFile(fixture(), { op: 'rm', id: 'nope' })
  assert.equal(got.written, false)
  assert.equal(got.ok, false)
  assert.match(got.error!, /no block "nope"; run graph show <file> to list ids/)
})

test('a written edit is pretty JSON and leaves no temp file', () => {
  const file = fixture()
  const step = { kind: 'step', id: 'review', run: { kind: 'human', who: '@me', ask: 'ok?' } } as const
  const got = editFile(file, { op: 'add', block: step, at: { after: 'build' } })
  assert.equal(got.written, true)
  assert.equal(got.ok, true)
  assert.deepEqual(got.introduced, [])
  assert.equal(readFileSync(file, 'utf8'), pretty({ ...routine, blocks: [routine.blocks[0], step, routine.blocks[1]] }))
  assert.deepEqual(readdirSync(join(file, '..')), ['r.json'])
})

test('a .ts routine is refused untouched', () => {
  const file = join(dir(), 'smoke.ts')
  copyFileSync(new URL('../../.lattice/routines/smoke.ts', import.meta.url), file)
  const before = readFileSync(file)
  const got = editFile(file, { op: 'rm', id: 'a' })
  assert.equal(got.written, false)
  assert.match(got.error!, /not a \.json routine/)
  assert.match(got.error!, /graph new/)
  assert.deepEqual(readFileSync(file), before)
  assert.equal(editable(file), false)
})

test('invalid JSON is refused with the parse message', () => {
  const file = join(dir(), 'broken.json')
  writeFileSync(file, '{ "name": ')
  const got = editFile(file, { op: 'rm', id: 'a' })
  assert.equal(got.written, false)
  assert.match(got.error!, /is not valid JSON \(.+\); fix it by hand or start again with graph new/)
  assert.equal(readFileSync(file, 'utf8'), '{ "name": ')
  assert.equal(editable(file), false)
  writeFileSync(file, '[1]')
  assert.equal(editable(file), false, 'a list is not a routine')
  assert.equal(editFile(file, { op: 'rm', id: 'a' }).written, false)
})

test('a missing file is refused with the next step', () => {
  const got = editFile(join(dir(), 'none.json'), { op: 'rm', id: 'a' })
  assert.equal(got.written, false)
  assert.match(got.error!, /does not exist; start it with graph new/)
})

test('newFile writes an editable empty routine, making folders, and refuses to overwrite or a non-.json name', () => {
  const file = join(dir(), 'notes', '.lattice', 'routines', 'a.json')
  const got = newFile(file)
  assert.equal(got.written, true)
  assert.equal(got.ok, true)
  assert.equal(readFileSync(file, 'utf8'), pretty({ name: 'a', trigger: { kind: 'manual' }, blocks: [] }))
  assert.equal(editable(file), true)
  assert.equal(editFile(file, { op: 'add', block: { kind: 'step', id: 's', run: { kind: 'command', command: 'true' } } }).written, true)

  const again = newFile(file, 'other')
  assert.equal(again.written, false)
  assert.match(again.error!, /already exists; edit it with graph add, or pick another name/)
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).name, 'a', 'the existing file is untouched')

  const ts = join(dir(), 'a.ts')
  assert.match(newFile(ts).error!, /must end in \.json/)
  assert.equal(existsSync(ts), false)
  const named = join(dir(), 'b.json')
  newFile(named, 'Named')
  assert.equal(JSON.parse(readFileSync(named, 'utf8')).name, 'Named')
})
