import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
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
  assert.deepEqual(ids, ['agent--work--1', 'cmd--1-tests', 'harness', 'instructions--work--1', 'prompt--work--1', 'result--work--1', 'stderr--work--1'])
  // The attempt's prompt, rules and report read back through the same allowlisted reader.
  assert.match(readLogChunk(folder.dir, 'prompt--work--1')!.text, /Go\./)
  assert.match(readLogChunk(folder.dir, 'result--work--1')!.text, /"status": ?"done"/)
  assert.match(readLogChunk(folder.dir, 'instructions--work--1')!.text, /Build carefully/)
  assert.equal(readLogChunk(folder.dir, 'prompt--../1'), null)
  assert.equal(readLogChunk(folder.dir, 'prompt--nope--1'), null)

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

// ── follow-up: minors 1, 2, 3 ──

test('a capped incremental read backs off to a whole UTF-8 character', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lattice-utf8-'))
  const file = path.join(dir, 'harness.log')
  const text = `${'a'.repeat(11)}—${'b'.repeat(40)}\n`
  writeFileSync(file, text)

  const chunk = readLogChunk(dir, 'harness', { offset: 0, maxBytes: 12 })
  assert.ok(chunk)
  assert.equal(chunk.text, 'a'.repeat(11), 'the split dash is left for the next read')
  assert.equal(chunk.nextOffset, 11)
  assert.equal(chunk.truncated, false)

  const rest = readLogChunk(dir, 'harness', { offset: chunk.nextOffset })
  assert.equal(chunk.text + rest!.text, text, 'nothing is lost and nothing is doubled')
  assert.ok(!rest!.text.includes('\uFFFD'))
})

test('a truncated initial window never starts or ends mid-character', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lattice-utf8-window-'))
  // The last 10 bytes start on the final byte of a dash and end on a whole dash: only the lead-skip matters.
  writeFileSync(path.join(dir, 'harness.log'), `${'x'.repeat(5)}${'—'.repeat(10)}`)
  const chunk = readLogChunk(dir, 'harness', { maxBytes: 10 })
  assert.ok(chunk)
  assert.equal(chunk.truncated, true)
  assert.equal(chunk.text, '———', 'three whole dashes, no replacement character')
  assert.equal(chunk.nextOffset, Buffer.byteLength(`${'x'.repeat(5)}${'—'.repeat(10)}`))
})

test('a stream whose writer is mid-character returns only the whole characters written so far', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lattice-utf8-partial-'))
  const file = path.join(dir, 'harness.log')
  const whole = Buffer.from('ab—', 'utf8')
  writeFileSync(file, whole.subarray(0, 3)) // 'ab' plus the first byte of the dash

  const first = readLogChunk(dir, 'harness')
  assert.equal(first?.text, 'ab')
  assert.equal(first?.nextOffset, 2, 'the incomplete character is not consumed')

  writeFileSync(file, whole)
  assert.equal(readLogChunk(dir, 'harness', { offset: first!.nextOffset })?.text, '—')
})

test('reading one stream neither parses log.jsonl nor walks the rest of the run folder', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lattice-one-stream-'))
  writeFileSync(path.join(dir, 'harness.log'), 'ok\n')
  // Parsing log.jsonl would throw EISDIR; walking the folder would throw on the dangling symlink.
  mkdirSync(path.join(dir, 'log.jsonl'))
  symlinkSync(path.join(dir, 'missing'), path.join(dir, 'dangling'))

  assert.equal(readLogChunk(dir, 'harness')?.text, 'ok\n')
  assert.deepEqual(listLogStreams(dir, false).map((s) => s.id), ['harness'])
})

test('symlinked streams are refused, so no log read escapes the run folder', () => {
  const outside = mkdtempSync(path.join(tmpdir(), 'lattice-outside-'))
  writeFileSync(path.join(outside, 'secret.txt'), 'TOP SECRET\n')
  mkdirSync(path.join(outside, '1'), { recursive: true })
  writeFileSync(path.join(outside, '1', 'transcript.jsonl'), '{"type":"assistant"}\n')

  const dir = mkdtempSync(path.join(tmpdir(), 'lattice-symlink-'))
  writeFileSync(path.join(dir, 'harness.log'), 'ok\n')
  mkdirSync(path.join(dir, 'work', '1'), { recursive: true })
  writeFileSync(path.join(dir, 'work', '1', 'transcript.jsonl'), '{"type":"assistant"}\n')
  mkdirSync(path.join(dir, 'commands'), { recursive: true })
  symlinkSync(path.join(outside, 'secret.txt'), path.join(dir, 'commands', 'leak.log'))
  symlinkSync(path.join(outside, 'secret.txt'), path.join(dir, 'work', '1', 'stderr.log'))
  symlinkSync(outside, path.join(dir, 'evil')) // a step folder pointing outside
  symlinkSync(path.join(outside, 'missing'), path.join(dir, 'dangling'))

  const streams = listLogStreams(dir, true)
  assert.deepEqual(streams.map((s) => s.id).sort(), ['agent--work--1', 'harness'])
  for (const id of ['cmd--leak', 'stderr--work--1', 'agent--evil--1']) {
    assert.equal(readLogChunk(dir, id), null, id)
  }
})

test('a symlinked harness.log reads as the log.jsonl fallback, never the linked file', () => {
  const outside = mkdtempSync(path.join(tmpdir(), 'lattice-outside-harness-'))
  writeFileSync(path.join(outside, 'secret.txt'), 'TOP SECRET\n')
  const dir = mkdtempSync(path.join(tmpdir(), 'lattice-symlink-harness-'))
  symlinkSync(path.join(outside, 'secret.txt'), path.join(dir, 'harness.log'))

  const chunk = readLogChunk(dir, 'harness')
  assert.ok(chunk)
  assert.equal(chunk.text, '', 'no log.jsonl to synthesise from')
  assert.ok(!JSON.stringify(listLogStreams(dir, true)).includes('TOP SECRET'))
})
