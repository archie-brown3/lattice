import assert from 'node:assert/strict'
import test from 'node:test'
import { formatRunEventLine, formatTranscriptLine } from './log-format.ts'
import type { RunEvent } from './run.ts'

test('formatTranscriptLine formats claude, agy, pi, and raw lines', () => {
  // Claude assistant tool_use & text
  assert.deepEqual(
    formatTranscriptLine(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: 'src/a.ts' } }] } })),
    { kind: 'tool', text: 'tool Read {"file_path":"src/a.ts"}' },
  )
  // Claude result error
  const claudeErr = formatTranscriptLine(JSON.stringify({ type: 'result', is_error: true, result: 'Not logged in' }))
  assert.equal(claudeErr?.kind, 'error')
  assert.match(claudeErr?.text ?? '', /Not logged in/)
  // agy result
  const agyRes = formatTranscriptLine(JSON.stringify({ event: 'result', result: { status: 'ERROR', error: 'quota exceeded' } }))
  assert.equal(agyRes?.kind, 'error')
  assert.match(agyRes?.text ?? '', /quota exceeded/)
  // pi assistant message_end
  const piMsg = formatTranscriptLine(JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'Fixed test.' }] } }))
  assert.deepEqual(piMsg, { kind: 'text', text: 'Fixed test.' })
  // Non-JSON raw stderr/plain line
  assert.deepEqual(formatTranscriptLine('plain stderr error'), { kind: 'raw', text: 'plain stderr error' })
})

test('claude stream-json: init, mixed content, and the non-success result subtypes', () => {
  assert.deepEqual(
    formatTranscriptLine(JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-fake-1', permissionMode: 'bypassPermissions' })),
    { kind: 'system', text: 'init model=claude-fake-1 permission=bypassPermissions' },
  )
  const mixed = formatTranscriptLine(JSON.stringify({
    type: 'assistant',
    message: { content: [{ type: 'text', text: 'Reading a.ts' }, { type: 'tool_use', name: 'Read', input: { file_path: 'a.ts' } }] },
  }))
  assert.deepEqual(mixed, { kind: 'tool', text: 'Reading a.ts | tool Read {"file_path":"a.ts"}' })
  // A success subtype flagged as an error is still an error (Not logged in).
  const notLoggedIn = formatTranscriptLine(JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login' }))
  assert.equal(notLoggedIn?.kind, 'error')
  // A budget subtype is a result with a status a reader can see, not a crash.
  const maxTurns = formatTranscriptLine(JSON.stringify({ type: 'result', subtype: 'error_max_turns', is_error: true }))
  assert.equal(maxTurns?.kind, 'error')
  assert.match(maxTurns?.text ?? '', /error_max_turns/)
  // An empty assistant message (a tool-only turn) formats to nothing.
  assert.equal(formatTranscriptLine(JSON.stringify({ type: 'assistant', message: { content: [] } })), null)
})

test('agy stream-json: init, tool_use, message, error, and both result statuses', () => {
  assert.deepEqual(
    formatTranscriptLine(JSON.stringify({ event: 'init', init: { model: 'gemini-3-pro' } })),
    { kind: 'system', text: 'init agy model=gemini-3-pro' },
  )
  assert.deepEqual(
    formatTranscriptLine(JSON.stringify({ event: 'tool_use', tool: 'read_file', input: { path: 'a.ts' } })),
    { kind: 'tool', text: 'tool read_file {"path":"a.ts"}' },
  )
  assert.deepEqual(formatTranscriptLine(JSON.stringify({ event: 'message', text: 'Fixed it.' })), { kind: 'text', text: 'Fixed it.' })
  const failed = formatTranscriptLine(JSON.stringify({ event: 'error', error: { message: 'quota exceeded' } }))
  assert.equal(failed?.kind, 'error')
  assert.match(failed?.text ?? '', /quota exceeded/)
  assert.deepEqual(
    formatTranscriptLine(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'done' } })),
    { kind: 'result', text: 'result (SUCCESS): done' },
  )
})

test('pi jsonl: session, turns, messages, tools, and settlement', () => {
  // The shapes the real `pi -p --mode json` stream and fixtures/fake-pi.mjs write.
  assert.deepEqual(
    formatTranscriptLine(JSON.stringify({ type: 'session', version: 3, id: 'abc' })),
    { kind: 'system', text: 'session pi id=abc' },
  )
  assert.deepEqual(
    formatTranscriptLine(JSON.stringify({ type: 'tool_execution_start', toolCallId: 't1', toolName: 'bash', args: { command: 'ls' } })),
    { kind: 'tool', text: 'tool bash {"command":"ls"}' },
  )
  const toolEnd = formatTranscriptLine(JSON.stringify({ type: 'tool_execution_end', toolCallId: 't1', toolName: 'bash', result: { ok: true }, isError: false }))
  assert.equal(toolEnd?.kind, 'result')
  assert.match(toolEnd?.text ?? '', /bash/)
  const toolFailed = formatTranscriptLine(JSON.stringify({ type: 'tool_execution_end', toolCallId: 't1', toolName: 'bash', result: 'exit 1', isError: true }))
  assert.equal(toolFailed?.kind, 'error')
  // A failed assistant message carries its error instead of empty content.
  assert.deepEqual(
    formatTranscriptLine(JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [], stopReason: 'error', errorMessage: 'OAuth refresh failed' } })),
    { kind: 'error', text: 'OAuth refresh failed' },
  )
  assert.deepEqual(
    formatTranscriptLine(JSON.stringify({ type: 'turn_end', message: { role: 'assistant' } })),
    null,
  )
  assert.deepEqual(formatTranscriptLine(JSON.stringify({ type: 'agent_end', messages: [], willRetry: false })), { kind: 'result', text: 'agent finished' })
  // Streaming noise is skipped rather than dumped into the terminal.
  for (const type of ['agent_start', 'turn_start', 'message_start', 'message_update', 'tool_execution_update', 'agent_settled']) {
    assert.equal(formatTranscriptLine(JSON.stringify({ type })), null, type)
  }
})

test('formatTranscriptLine skips blanks, tolerates arrays and truncated JSON, and shortens long payloads', () => {
  assert.equal(formatTranscriptLine('   '), null)
  assert.deepEqual(formatTranscriptLine('[1,2]'), { kind: 'raw', text: '[1,2]' })
  assert.deepEqual(formatTranscriptLine('{"type":"assistant"'), { kind: 'raw', text: '{"type":"assistant"' })
  // Stream-json frames are trimmed first, so a CR from a pty does not become part of the raw line.
  assert.deepEqual(formatTranscriptLine('plain\r'), { kind: 'raw', text: 'plain' })
  const long = formatTranscriptLine(JSON.stringify({ type: 'tool_execution_start', toolName: 'bash', args: { command: 'x'.repeat(400) } }))
  assert.ok((long?.text.length ?? 0) < 200, `shortened: ${long?.text.length}`)
  assert.match(long?.text ?? '', /…$/)
})

test('formatRunEventLine formats system, attempt-start, verdict, and failed exit events', () => {
  const start = formatRunEventLine({
    at: '2026-12-07T17:29:19.000Z',
    event: { type: 'attempt-start', step: 'diagnose', n: 1, dir: 'diagnose/1', harness: 'agy', model: 'gemini' },
  })
  assert.equal(start.level, 'info')
  assert.match(start.text, /diagnose #1/)
  assert.match(start.text, /agy/)

  const fail = formatRunEventLine({
    at: '2026-12-07T17:29:22.000Z',
    event: {
      type: 'exit', at: 'diagnose', state: 'failed', reason: 'Auth failed',
      failure: { code: 'harness-auth', source: 'inner-harness', summary: 'Authentication failed for agy', rawError: '401' },
    },
  })
  assert.equal(fail.level, 'error')
  assert.match(fail.text, /harness-auth/)
})

test('every RunEvent variant formats to one readable line with the right level', () => {
  const cases: [RunEvent, 'info' | 'warn' | 'error', RegExp][] = [
    [{ type: 'iteration', loop: 'fix', n: 2 }, 'info', /^\[17:29:19\] loop fix iteration #2$/],
    [{ type: 'step', id: 'work', state: 'running' }, 'info', / step work → running$/],
    [{ type: 'step', id: 'work', state: 'failed' }, 'error', / step work → failed$/],
    [{ type: 'attempt-start', step: 'work', n: 1, dir: 'work/1' }, 'info', /start work #1$/],
    [{ type: 'attempt', step: 'work', attempt: { n: 1, usd: 0.25, dir: 'work/1', ended: 'success' } }, 'info', /attempt work #1 ended=success \(\$0\.2500\)$/],
    [{ type: 'attempt', step: 'work', attempt: { n: 2, usd: 0, dir: 'work/2', ended: 'error', failure: { code: 'harness-auth', source: 'inner-harness', summary: 'Authentication failed for claude', rawError: '401' } } }, 'error', /harness-auth\] Authentication failed for claude$/],
    [{ type: 'system', level: 'warn', message: 'Retrying', code: 'harness-rate-limit', at: 'work' }, 'warn', /WARN \[harness-rate-limit\] \(work\): Retrying$/],
    [{ type: 'system', level: 'info', message: 'Queued' }, 'info', /INFO: Queued$/],
    [{ type: 'command-log', id: 'c', label: 'unit tests', stream: 'cmd--1-unit-tests' }, 'info', /cmd unit tests stream=cmd--1-unit-tests started$/],
    [{ type: 'command-log', id: 'c', label: 'unit tests', stream: 'cmd--1-unit-tests', exitCode: 1 }, 'warn', /stream=cmd--1-unit-tests exit=1$/],
    [{ type: 'verdict', at: 'gate', verdict: { pass: true, authority: 'deterministic', detail: 'all good' } }, 'info', /verdict gate PASS: all good$/],
    [{ type: 'verdict', at: 'gate', verdict: { pass: false, authority: 'llm', detail: 'missing test\nsecond line' } }, 'warn', /verdict gate FAIL: missing test$/],
    [{ type: 'exit', at: 'loop', state: 'limit', reason: 'hit its 2 iterations' }, 'warn', /exit loop state=limit: hit its 2 iterations$/],
    [{ type: 'route', at: 'b', case: 'pass', value: 'pass' }, 'info', /branch b → pass$/],
    [{ type: 'route', at: 'b', case: null }, 'info', /branch b → none$/],
    [{ type: 'item', map: 'fan', index: 1, of: 3 }, 'info', /map fan item 2\/3$/],
    [{ type: 'join', at: 'fan', join: 'all', ok: 2, of: 3 }, 'info', /join fan \(all\): 2\/3 ok$/],
    [{ type: 'call', at: 'c', run: '2026-12-07-run' }, 'info', /call c → child run 2026-12-07-run$/],
    [{ type: 'pinned', loop: 'fix', files: ['a.ts', 'b.ts'], missing: [] }, 'info', /pin fix: 2 files$/],
    [{ type: 'pinned', loop: 'fix', files: [], missing: ['typo.ts'] }, 'warn', /pin fix: 0 files \(1 missing\)$/],
    [{ type: 'pin-changed', loop: 'fix', changed: ['a.ts'] }, 'error', /PIN CHANGED in fix: a\.ts$/],
    [{ type: 'escalation', at: 'work', reason: 'which db?', to: { person: 'owner' } }, 'warn', /escalation at work: which db\?$/],
    [{ type: 'answer', at: 'work', answer: { decision: 'continue', by: 'owner' } }, 'info', /answer at work: continue \(owner\)$/],
    [{ type: 'answer', at: 'work', answer: null }, 'info', /answer at work: unanswered$/],
    [{ type: 'end', state: 'done', usd: 0.5 }, 'info', /run ended: done \(\$0\.5000\)$/],
    [{ type: 'end', state: 'failed' }, 'error', /run ended: failed$/],
  ]
  for (const [event, level, text] of cases) {
    const line = formatRunEventLine({ at: '2026-12-07T17:29:19.000Z', event })
    assert.equal(line.level, level, event.type)
    assert.match(line.text, text, event.type)
  }
})

test('a map item tags the line it happened in', () => {
  const line = formatRunEventLine({
    at: '2026-12-07T17:29:19.000Z',
    event: { type: 'step', id: 'work', state: 'running', item: 'fan[0]/' },
  })
  assert.match(line.text, /step work \(fan\[0\]\/\) → running/)
})
