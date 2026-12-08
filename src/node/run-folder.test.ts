import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Routine } from '../core/model.ts'
import type { RunEvent } from '../core/run.ts'
import { createRun, readLog } from './run-folder.ts'

const routine: Routine = {
  name: 'demo',
  trigger: { kind: 'manual' },
  blocks: [{ kind: 'step', id: 'work', run: { kind: 'agent', role: 'builder' } }],
}
const root = () => fs.mkdtempSync(path.join(os.tmpdir(), 'lattice-run-folder-'))
const event = (n: number): RunEvent => ({ type: 'iteration', loop: 'l', n })

test('routine.json is the routine', () => {
  const run = createRun(root(), routine)
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(run.dir, 'routine.json'), 'utf8')), routine)
})

test('appends read back in order', () => {
  const run = createRun(root(), routine)
  for (let i = 0; i < 100; i++) run.append(event(i))
  const log = readLog(run.dir)
  assert.deepEqual(log.map((l) => l.seq), Array.from({ length: 100 }, (_, i) => i))
  assert.deepEqual(log[7]?.event, event(7))
  assert.ok(!Number.isNaN(Date.parse(log[0]!.at)))
})

test('a torn last line is skipped', () => {
  const run = createRun(root(), routine)
  run.append(event(0))
  run.append(event(1))
  fs.appendFileSync(path.join(run.dir, 'log.jsonl'), '{"seq":2,')
  assert.equal(readLog(run.dir).length, 2)
})

test('a run with no log yet reads as empty', () => {
  assert.deepEqual(readLog(createRun(root(), routine).dir), [])
})

test('two runs in the same millisecond get different ids', () => {
  const r = root()
  const ids = new Set(Array.from({ length: 50 }, () => createRun(r, routine).id))
  assert.equal(ids.size, 50)
})

test('attemptDir creates <dir>/<step>/<n>/', () => {
  const run = createRun(root(), routine)
  const dir = run.attemptDir('work', 1)
  assert.ok(fs.existsSync(dir))
  assert.ok(dir.endsWith(path.join('work', '1')))
  assert.equal(path.relative(run.dir, dir), path.join('work', '1'))
})

test('harnessLog appends one line per call, newline-normalised', () => {
  const run = createRun(root(), routine)
  assert.equal(run.harnessLog, path.join(run.dir, 'harness.log'))
  run.appendHarnessLog('one')
  run.appendHarnessLog('two\n')
  assert.equal(fs.readFileSync(run.harnessLog, 'utf8'), 'one\ntwo\n')
})

test('commandLog names a log after its sequence and a safe slug', () => {
  const run = createRun(root(), routine)
  const one = run.commandLog('pnpm test:unit', 1)
  assert.equal(one.stream, 'cmd--1-pnpm-test-unit')
  assert.equal(one.file, path.join(run.dir, 'commands', '1-pnpm-test-unit.log'))
  assert.ok(fs.existsSync(path.join(run.dir, 'commands')), 'the commands folder is created on demand')
  assert.equal(run.commandLog('a/b', 2).stream, 'cmd--2-a-b')
  assert.equal(run.commandLog('!!!', 3).stream, 'cmd--3-cmd', 'a slug with nothing safe in it falls back')
})

test('a very long command label gets a name the filesystem accepts', () => {
  const run = createRun(root(), routine)
  // An unlabelled `tests` check is slugged from "`<command>` passes": a real check is easily past the name limit.
  const label = `\`${'if [ -f ./marker ]; then echo pass; else exit 1; fi; '.repeat(8)}\` passes`
  const { stream, file } = run.commandLog(label, 1)
  assert.ok(path.basename(file).length <= 70, path.basename(file))
  assert.ok(stream.length <= 70, stream)
  fs.writeFileSync(file, 'output') // what the log sink does; ENAMETOOLONG would throw here
  assert.equal(fs.readFileSync(file, 'utf8'), 'output')
})

test('attemptDir refuses a step id that would leave the run folder', () => {
  const run = createRun(root(), routine)
  for (const id of ['..', 'a/b', '../x', '']) assert.throws(() => run.attemptDir(id, 1), /step id/)
})
