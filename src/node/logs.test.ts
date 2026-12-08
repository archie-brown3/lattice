import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { Routine } from '../core/model.ts'
import { run } from '../core/run.ts'
import { createExecutor } from './executor.ts'
import type { Host, SessionOutcome } from './host-claude.ts'
import { listLogStreams, readLogChunk } from './logs.ts'
import { createRun } from './run-folder.ts'

test('listLogStreams discovers harness, active agent transcript/stderr, commands, and judges', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lattice-logs-'))
  writeFileSync(path.join(dir, 'harness.log'), '[12:00:00] start\n')
  mkdirSync(path.join(dir, 'diagnose', '1'), { recursive: true })
  writeFileSync(path.join(dir, 'diagnose', '1', 'transcript.jsonl'), '{"type":"assistant"}\n')
  writeFileSync(path.join(dir, 'diagnose', '1', 'stderr.log'), 'warn: slow\n')
  mkdirSync(path.join(dir, 'commands'), { recursive: true })
  writeFileSync(path.join(dir, 'commands', '1-tests.log'), 'ok\n')

  const streams = listLogStreams(dir, true)
  const ids = streams.map((s) => s.id)
  assert.ok(ids.includes('harness'))
  assert.ok(ids.includes('agent--diagnose--1'))
  assert.ok(ids.includes('stderr--diagnose--1'))
  assert.ok(ids.includes('cmd--1-tests'))
  assert.equal(streams.find((s) => s.id === 'stderr--diagnose--1')?.error, true)
  assert.equal(streams.find((s) => s.id === 'agent--diagnose--1')?.live, true)
})

test('readLogChunk supports incremental offset tailing and 256 KB initial cap aligned to newline', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lattice-tail-'))
  const file = path.join(dir, 'harness.log')
  const big = Array.from({ length: 5000 }, (_, i) => `line-${String(i).padStart(5, '0')}-payload-xxxxxxxxxxxxxxxx`).join('\n') + '\n'
  writeFileSync(file, big)

  const initial = readLogChunk(dir, 'harness', { maxBytes: 1024 })
  assert.ok(initial)
  assert.equal(initial.truncated, true)
  assert.ok(initial.text.startsWith('line-'))
  assert.equal(initial.nextOffset, Buffer.byteLength(big))

  // Incremental poll returns empty when no new bytes
  const empty = readLogChunk(dir, 'harness', { offset: initial.nextOffset })
  assert.equal(empty?.text, '')
  assert.equal(empty?.nextOffset, initial.nextOffset)

  // Appended bytes arrive cleanly on next offset read
  writeFileSync(file, big + 'tail-new-line\n')
  const next = readLogChunk(dir, 'harness', { offset: initial.nextOffset })
  assert.equal(next?.text, 'tail-new-line\n')
  assert.equal(next?.truncated, false)
})

test('readLogChunk rejects unknown or traversal stream IDs with null', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lattice-safe-'))
  writeFileSync(path.join(dir, 'harness.log'), 'ok\n')
  assert.equal(readLogChunk(dir, '../etc/passwd'), null)
  assert.equal(readLogChunk(dir, 'agent--..--1'), null)
  assert.equal(readLogChunk(dir, 'does-not-exist'), null)
})

test('judge streams come from judges/<n>/transcript.jsonl and stderr.log', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lattice-judges-'))
  mkdirSync(path.join(dir, 'judges', '1'), { recursive: true })
  writeFileSync(path.join(dir, 'judges', '1', 'transcript.jsonl'), '{"type":"assistant"}\n')
  writeFileSync(path.join(dir, 'judges', '1', 'stderr.log'), 'oops\n')

  const byId = Object.fromEntries(listLogStreams(dir, false).map((s) => [s.id, s]))
  assert.deepEqual(Object.keys(byId).sort(), ['harness', 'judge--1', 'judge-stderr--1'])
  assert.equal(byId['judge--1']!.kind, 'judge')
  assert.equal(byId['judge-stderr--1']!.error, true)
  assert.equal(byId['judge--1']!.live, false)
})

test('an attempt stops being live once its attempt event is logged, and stream ids match the executor', async () => {
  const repo = mkdtempSync(path.join(tmpdir(), 'lattice-logs-exec-'))
  mkdirSync(path.join(repo, '.lattice', 'roles'), { recursive: true })
  writeFileSync(path.join(repo, '.lattice', 'roles', 'builder.md'), 'Build carefully.\n')
  const routine: Routine = {
    name: 'logs',
    trigger: { kind: 'manual' },
    blocks: [{ kind: 'step', id: 'work', out: [], run: { kind: 'agent', role: 'builder', prompt: 'Go.' } }],
  }
  const folder = createRun(path.join(repo, '.lattice', 'runs'), routine)
  const host: Host = {
    start: async (spec): Promise<SessionOutcome> => {
      writeFileSync(spec.transcript, '{"type":"assistant","text":"hi"}\n')
      writeFileSync(spec.stderrFile!, 'careful\n')
      writeFileSync(path.join(path.dirname(spec.instructionsFile), 'result.json'), JSON.stringify({ status: 'done', summary: 'ok', outputs: {} }))
      return { session: 'S1', ended: 'success', usd: 0, turns: 1 }
    },
    resume: async () => { throw new Error('unused') },
  }
  const exec = createExecutor({ repo, run: folder, routine, host, judgeUsd: 0.25, ask: async () => false })
  await run(routine, exec, (e) => folder.append(e))
  await exec.command('echo hi', undefined, { at: 'gate', label: 'tests' })

  // The same ids the executor names its streams after, derived here from the files it left on disk.
  const ids = listLogStreams(folder.dir, false).map((s) => s.id).sort()
  assert.deepEqual(ids, ['agent--work--1', 'cmd--1-tests', 'harness', 'stderr--work--1'])

  // Mid-run, before the attempt's `attempt` event, the transcript is live; afterwards it is not.
  const log = path.join(folder.dir, 'log.jsonl')
  const full = readFileSync(log, 'utf8')
  // A JSON `attempt` event, not `attempt-start`: the step's `attempt` field is an object only once it finished.
  const withoutAttempt = full.split('\n').filter((l) => !/"type":"attempt",/.test(l)).join('\n')
  writeFileSync(log, withoutAttempt)
  assert.equal(listLogStreams(folder.dir, true).find((s) => s.id === 'agent--work--1')?.live, true)
  writeFileSync(log, full)
  assert.equal(listLogStreams(folder.dir, true).find((s) => s.id === 'agent--work--1')?.live, false)
})
