import assert from 'node:assert/strict'
import test from 'node:test'
import {
  classifyCommandFailure,
  classifyContractFailure,
  classifyHostFailure,
  formatFailureForCopy,
} from './failures.ts'

test('classifyHostFailure detects ENOENT as harness-not-found', () => {
  const f = classifyHostFailure({
    ended: 'error',
    error: 'spawn agy ENOENT',
    harness: 'agy',
    at: 'diagnose',
    attempt: 1,
  })
  assert.equal(f.code, 'harness-not-found')
  assert.equal(f.source, 'inner-harness')
  assert.match(f.summary, /agy/)
  assert.match(f.hint ?? '', /PATH/)
})

test('classifyHostFailure detects auth and rate-limit errors from stderr or error text', () => {
  const auth = classifyHostFailure({
    ended: 'error',
    error: 'Not logged in · Please run /login',
    stderr: '401 Unauthorized',
    harness: 'claude',
    at: 'build',
    attempt: 2,
    logStream: 'stderr--build--2',
  })
  assert.equal(auth.code, 'harness-auth')
  assert.equal(auth.source, 'inner-harness')
  assert.equal(auth.logStream, 'stderr--build--2')

  const rate = classifyHostFailure({
    ended: 'error',
    error: 'HTTP 429 rate limit exceeded',
    harness: 'agy',
    at: 'build',
    attempt: 1,
  })
  assert.equal(rate.code, 'harness-rate-limit')
})

test('classifyHostFailure maps budget, cancelled, and generic crashes', () => {
  assert.equal(
    classifyHostFailure({ ended: 'max_turns', harness: 'claude', at: 's', attempt: 1 }).code,
    'harness-budget',
  )
  assert.equal(
    classifyHostFailure({ ended: 'timeout', harness: 'agy', at: 's', attempt: 1 }).code,
    'harness-budget',
  )
  assert.equal(
    classifyHostFailure({ ended: 'cancelled', harness: 'claude', at: 's', attempt: 1 }).code,
    'harness-cancelled',
  )
  const crash = classifyHostFailure({
    ended: 'error',
    exitCode: 137,
    stderr: 'line1\nKilled: 9',
    harness: 'agy',
    at: 's',
    attempt: 1,
  })
  assert.equal(crash.code, 'harness-crash')
  assert.equal(crash.exitCode, 137)
  assert.match(crash.stderrTail ?? '', /Killed: 9/)
})

test('classifyContractFailure separates missing role, missing result, invalid result, and blocked', () => {
  assert.equal(
    classifyContractFailure({ reason: 'role "x" was not snapshotted', at: 's', missingRole: true }).code,
    'role-missing',
  )
  assert.equal(
    classifyContractFailure({ reason: 'the agent wrote no result.json', at: 's', attempt: 1 }).code,
    'result-missing',
  )
  assert.equal(
    classifyContractFailure({ reason: 'result.json outputs lacks summary', at: 's', attempt: 1 }).code,
    'result-invalid',
  )
  assert.equal(
    classifyContractFailure({ reason: 'reported blocked: waiting on key', at: 's', attempt: 1, blocked: true }).code,
    'agent-blocked',
  )
})

test('a missing result hints at a turns cap only when the step set one, and keeps the end of the last message', () => {
  const o = { reason: 'the agent wrote no result.json', at: 'verify' }
  const plain = classifyContractFailure({ ...o, lastMessage: `${'a'.repeat(700)} then I will wait` })
  assert.match(plain.hint!, /ended its turn early; read its last message/)
  assert.doesNotMatch(plain.hint!, /budget\.turns/)
  assert.equal(plain.lastMessage!.length, 600)
  assert.ok(plain.lastMessage!.startsWith('…') && plain.lastMessage!.endsWith('then I will wait'))
  assert.match(classifyContractFailure({ ...o, turns: 6 }).hint!, /budget\.turns cap of 6/)
  assert.match(classifyContractFailure(o).hint!, /open the transcript/i)
  assert.equal(classifyContractFailure({ reason: 'result.json outputs lacks x', at: 's', lastMessage: ' done ' }).lastMessage, 'done')
  assert.match(formatFailureForCopy(plain), /Last message:\n…a+/)
})

test('classifyCommandFailure captures exit code and output tail', () => {
  const output = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`).join('\n')
  const f = classifyCommandFailure({ label: 'offline tests', code: 1, output, at: 'fix', logStream: 'cmd--1' })
  assert.equal(f.code, 'command-failed')
  assert.equal(f.source, 'command')
  assert.equal(f.exitCode, 1)
  assert.ok(f.rawError.includes('line 60'))
  assert.ok(!f.rawError.includes('line 1\n'))
})

test('formatFailureForCopy outputs structured clipboard diagnostic block', () => {
  const text = formatFailureForCopy(
    {
      code: 'harness-crash',
      source: 'inner-harness',
      summary: 'agy exited with code 1',
      rawError: 'fatal: unexpected EOF',
      hint: 'Check stderr.log for stack trace.',
      at: 'diagnose',
      attempt: 1,
      harness: 'agy',
      exitCode: 1,
      stderrTail: 'Traceback: boom',
      logStream: 'stderr--diagnose--1',
    },
    { runId: '2026-12-07-abc', runDir: '/tmp/run' },
  )
  assert.match(text, /Failure: harness-crash \(inner-harness\)/)
  assert.match(text, /Step: diagnose \(attempt 1\)/)
  assert.match(text, /Harness: agy/)
  assert.match(text, /fatal: unexpected EOF/)
  assert.match(text, /Traceback: boom/)
  assert.match(text, /Run: 2026-12-07-abc/)
})
