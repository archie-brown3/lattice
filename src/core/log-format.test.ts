import assert from 'node:assert/strict'
import test from 'node:test'
import { formatRunEventLine, formatTranscriptEntries, formatTranscriptLine } from './log-format.ts'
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

test('formatTranscriptEntries emits full untruncated thinking, text, tool calls, and tool results for claude, pi, and agy', () => {
  const big = 'payload-'.repeat(60) // 480 chars, well past old 140/160/240 limits

  // Claude assistant with thinking + text + tool_use
  const claudeAssistant = formatTranscriptEntries(JSON.stringify({
    type: 'assistant',
    message: {
      content: [
        { type: 'thinking', thinking: `Plan:\n${big}` },
        { type: 'text', text: `Running check: ${big}` },
        { type: 'tool_use', name: 'Read', input: { file_path: 'src/slugify.js', note: big } },
      ],
    },
  }))
  assert.equal(claudeAssistant.length, 3)
  assert.equal(claudeAssistant[0]!.kind, 'thinking')
  assert.ok(claudeAssistant[0]!.text.includes(big), 'thinking is not truncated')
  assert.equal(claudeAssistant[1]!.kind, 'text')
  assert.ok(claudeAssistant[1]!.text.includes(big), 'text is not truncated')
  assert.equal(claudeAssistant[2]!.kind, 'tool')
  assert.ok(claudeAssistant[2]!.text.includes(big), 'tool input is not truncated')

  // Claude user message carrying tool_result blocks (string, content array, and error)
  const claudeResults = formatTranscriptEntries(JSON.stringify({
    type: 'user',
    message: {
      content: [
        { type: 'tool_result', tool_use_id: 't1', content: `output:\n${big}` },
        { type: 'tool_result', tool_use_id: 't2', content: [{ type: 'text', text: `err:\n${big}` }], is_error: true },
      ],
    },
  }))
  assert.equal(claudeResults.length, 2)
  assert.equal(claudeResults[0]!.kind, 'result')
  assert.ok(claudeResults[0]!.text.includes(big), 'tool_result string is not truncated')
  assert.equal(claudeResults[1]!.kind, 'error')
  assert.ok(claudeResults[1]!.text.includes(big), 'tool_result error content array is not truncated')
  // Plain Claude user prompt without tool_result is skipped
  assert.deepEqual(formatTranscriptEntries(JSON.stringify({ type: 'user', message: { content: 'Fix tests' } })), [])

  // pi assistant message_end emits thinking and text, skips toolCall (emitted by tool_execution_start)
  const piAssistant = formatTranscriptEntries(JSON.stringify({
    type: 'message_end',
    message: {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: `Pi thought:\n${big}` },
        { type: 'text', text: `Pi says: ${big}` },
        { type: 'toolCall', id: 'c1', name: 'bash', arguments: { command: 'ls' } },
      ],
    },
  }))
  assert.equal(piAssistant.length, 2)
  assert.equal(piAssistant[0]!.kind, 'thinking')
  assert.ok(piAssistant[0]!.text.includes(big))
  assert.equal(piAssistant[1]!.kind, 'text')
  assert.ok(piAssistant[1]!.text.includes(big))

  // pi tool_execution_start and tool_execution_end are untruncated; pi content[].text is unwrapped cleanly
  const piToolStart = formatTranscriptEntries(JSON.stringify({
    type: 'tool_execution_start', toolCallId: 'c1', toolName: 'bash', args: { command: big },
  }))
  assert.equal(piToolStart.length, 1)
  assert.equal(piToolStart[0]!.kind, 'tool')
  assert.ok(piToolStart[0]!.text.includes(big))

  const piToolEnd = formatTranscriptEntries(JSON.stringify({
    type: 'tool_execution_end',
    toolCallId: 'c1',
    toolName: 'bash',
    result: { content: [{ type: 'text', text: `line1\n${big}` }], structuredContent: { output: `line1\n${big}` } },
    isError: false,
  }))
  assert.equal(piToolEnd.length, 1)
  assert.equal(piToolEnd[0]!.kind, 'result')
  assert.ok(piToolEnd[0]!.text.includes(`line1\n${big}`), 'pi tool result unwraps content text with real newlines and no truncation')
  assert.ok(!piToolEnd[0]!.text.includes('structuredContent'), 'does not duplicate structuredContent JSON')

  // pi message_end for system/user/toolResult is skipped to avoid noise and duplication
  assert.deepEqual(formatTranscriptEntries(JSON.stringify({ type: 'message_end', message: { role: 'toolResult', content: [{ type: 'text', text: 'dup' }] } })), [])
  assert.deepEqual(formatTranscriptEntries(JSON.stringify({ type: 'message_end', message: { role: 'system', content: 'huge' } })), [])

  // agy thinking, tool_use, and tool_result are untruncated
  const agyThink = formatTranscriptEntries(JSON.stringify({ event: 'thinking', text: `Agy thought: ${big}` }))
  assert.equal(agyThink.length, 1)
  assert.equal(agyThink[0]!.kind, 'thinking')
  assert.ok(agyThink[0]!.text.includes(big))

  const agyToolUse = formatTranscriptEntries(JSON.stringify({ event: 'tool_use', tool: 'run_command', input: { command: big } }))
  assert.equal(agyToolUse.length, 1)
  assert.ok(agyToolUse[0]!.text.includes(big))

  const agyToolRes = formatTranscriptEntries(JSON.stringify({ event: 'tool_result', tool: 'run_command', output: `out:\n${big}`, is_error: false }))
  assert.equal(agyToolRes.length, 1)
  assert.equal(agyToolRes[0]!.kind, 'result')
  assert.ok(agyToolRes[0]!.text.includes(big))
})

test('formatTranscriptLine stays one compact line per event and adds thinking lines', () => {
  const big = 'thought '.repeat(50)
  const piThink = formatTranscriptLine(JSON.stringify({
    type: 'message_end',
    message: { role: 'assistant', content: [{ type: 'thinking', thinking: `Line 1\n${big}` }] },
  }))
  assert.equal(piThink?.kind, 'thinking')
  assert.ok(!piThink?.text.includes('\n'), 'stays single line for terminal')
  assert.match(piThink?.text ?? '', /^thinking: Line 1/)
  assert.match(piThink?.text ?? '', /…$/)

  const claudeThinkAndText = formatTranscriptLine(JSON.stringify({
    type: 'assistant',
    message: { content: [{ type: 'thinking', thinking: 'Check slugify' }, { type: 'text', text: 'Fixing it now.' }] },
  }))
  assert.equal(claudeThinkAndText?.kind, 'text')
  assert.equal(claudeThinkAndText?.text, 'thinking: Check slugify | Fixing it now.')

  const agyThink = formatTranscriptLine(JSON.stringify({ event: 'thinking', text: 'Inspecting files' }))
  assert.deepEqual(agyThink, { kind: 'thinking', text: 'thinking: Inspecting files' })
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

test('Herdr hides changing Codex status lines but keeps messages about models', () => {
  const entries = (message: string) => formatTranscriptEntries(JSON.stringify({ type: 'herdr', message }))
  assert.deepEqual(entries('GPT-6-Luna medium · ~/.local/share/lattice/herdr-smoke-tests · Read and follow…'), [])
  assert.deepEqual(entries('GPT-6-Sol low · /private/tmp/smoke · Complete verification task'), [])
  for (const text of ['GPT-6-Luna medium passed', '• Compare GPT-6-Luna medium · /tmp/test', 'M1 Inventory']) {
    assert.deepEqual(entries(text), [{ kind: 'system', text }])
  }
})
