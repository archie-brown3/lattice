import assert from 'node:assert/strict'
import test from 'node:test'
import { groupStreams, isLongLine, mergeChunk, renderLogLines, toggleExpanded } from './logs-view.ts'

test('groupStreams organizes streams into Harness, Agents, Commands, and Judges', () => {
  const groups = groupStreams([
    { id: 'harness', label: 'Outer harness', kind: 'harness', size: 100, live: true },
    { id: 'agent--diagnose--1', label: 'diagnose #1', kind: 'agent', step: 'diagnose', attempt: 1, size: 500, live: true },
    { id: 'stderr--diagnose--1', label: 'diagnose #1 (stderr)', kind: 'stderr', step: 'diagnose', attempt: 1, size: 42, live: true, error: true },
    { id: 'cmd--1-tests', label: '1-tests', kind: 'command', size: 200, live: false },
  ])
  assert.deepEqual(groups.map((g) => g.title), ['Harness', 'Agents', 'Commands'])
  assert.equal(groups[1]!.items.length, 2)
})

test('groupStreams keeps judges in their own section, in reading order, and drops empty ones', () => {
  const groups = groupStreams([
    { id: 'judge--1', label: 'judge #1', kind: 'judge', attempt: 1, size: 10, live: false },
    { id: 'judge-stderr--1', label: 'judge #1 (stderr)', kind: 'stderr', attempt: 1, size: 4, live: false, error: true },
    { id: 'cmd--1-tests', label: '1-tests', kind: 'command', size: 200, live: false },
  ])
  assert.deepEqual(groups.map((g) => g.title), ['Commands', 'Judges'])
  assert.deepEqual(groups[1]!.items.map((s) => s.id), ['judge--1', 'judge-stderr--1'])
})

test('renderLogLines formats agent JSONL when formatted=true and filters errorsOnly', () => {
  const raw = [
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Checking files' }] } }),
    JSON.stringify({ type: 'result', is_error: true, result: '401 Unauthorized' }),
  ].join('\n')
  const formatted = renderLogLines(raw, { kind: 'agent', formatted: true, errorsOnly: false })
  assert.equal(formatted.length, 2)
  assert.equal(formatted[0]!.text, 'Checking files')
  assert.equal(formatted[1]!.kind, 'error')

  const errs = renderLogLines(raw, { kind: 'agent', formatted: true, errorsOnly: true })
  assert.equal(errs.length, 1)
  assert.match(errs[0]!.text, /401 Unauthorized/)

  const rawLines = renderLogLines(raw, { kind: 'agent', formatted: false, errorsOnly: false })
  assert.equal(rawLines[0]!.kind, 'raw')
  assert.ok(rawLines[0]!.text.startsWith('{'))
})

test('renderLogLines leaves command and stderr text verbatim even when formatted=true', () => {
  const raw = `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Checking files' }] } })}\nerror: boom`
  const lines = renderLogLines(raw, { kind: 'stderr', formatted: true, errorsOnly: false })
  assert.equal(lines.length, 2)
  assert.equal(lines[0]!.kind, 'raw')
  assert.ok(lines[0]!.text.startsWith('{'))
  assert.equal(lines[1]!.text, 'error: boom')
})

test('renderLogLines keeps only the last 5000 lines', () => {
  const raw = Array.from({ length: 5200 }, (_, i) => `line ${i}`).join('\n')
  const lines = renderLogLines(raw, { kind: 'harness', formatted: false, errorsOnly: false })
  assert.equal(lines.length, 5000)
  assert.equal(lines[0]!.text, 'line 200')
  assert.equal(lines.at(-1)!.text, 'line 5199')
})

test('mergeChunk appends an incremental poll and never duplicates a fresh read', () => {
  const first = mergeChunk({ text: '' }, 'harness', { text: 'one\ntwo\n' })
  assert.deepEqual(first, { id: 'harness', text: 'one\ntwo\n' })

  const next = mergeChunk(first, 'harness', { from: 8, text: 'three\n' })
  assert.equal(next.text, 'one\ntwo\nthree\n')

  // A poller that restarts (the run's live flag flips) rereads from the top: the buffer is replaced, not doubled.
  const restarted = mergeChunk(next, 'harness', { text: 'one\ntwo\nthree\n' })
  assert.equal(restarted.text, 'one\ntwo\nthree\n')

  // A read for another stream starts again instead of mixing the two.
  assert.deepEqual(mergeChunk(next, 'agent--work--1', { text: 'other\n' }), { id: 'agent--work--1', text: 'other\n' })

  // A resumed poller (offset kept across the flip) fetches only what is new, so nothing is shown twice.
  const resumed = mergeChunk(restarted, 'harness', { from: 14, text: 'four\n' })
  assert.equal(resumed.text, 'one\ntwo\nthree\nfour\n')
})

test('renderLogLines expands multi-block transcript events without truncation', () => {
  const longText = 'detail-'.repeat(80)
  const raw = [
    JSON.stringify({
      type: 'assistant',
      message: {
        content: [
          { type: 'thinking', thinking: `Reasoning: ${longText}` },
          { type: 'text', text: 'Calling Read' },
          { type: 'tool_use', name: 'Read', input: { path: 'a.ts', extra: longText } },
        ],
      },
    }),
    JSON.stringify({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: '1', content: `file-body:\n${longText}` }] },
    }),
  ].join('\n')

  const lines = renderLogLines(raw, { kind: 'agent', formatted: true, errorsOnly: false })
  assert.equal(lines.length, 4)
  assert.deepEqual(lines.map((l) => l.kind), ['thinking', 'text', 'tool', 'result'])
  assert.ok(lines[0]!.text.includes(longText))
  assert.ok(lines[2]!.text.includes(longText))
  assert.ok(lines[3]!.text.includes(longText))
})

test('isLongLine and toggleExpanded drive clamp/expand across every stream', () => {
  assert.equal(isLongLine('short single line'), false)
  assert.equal(isLongLine('a\nb\nc\nd'), false)
  assert.equal(isLongLine('a\nb\nc\nd\n'), false, 'trailing newline on a 4-line snippet does not clamp')
  assert.equal(isLongLine('a\nb\nc\nd\ne'), true, 'more than 4 lines is clamped')
  assert.equal(isLongLine('x'.repeat(321)), true, 'over 320 chars is clamped')

  const empty = new Set<number>()
  const opened = toggleExpanded(empty, 3)
  assert.equal(empty.has(3), false, 'does not mutate input set')
  assert.equal(opened.has(3), true)
  const closed = toggleExpanded(opened, 3)
  assert.equal(closed.has(3), false)
})

test('a document stream is one row, and a tool result joins its call row', () => {
  const doc = renderLogLines('line one\nline two\n', { kind: 'document', formatted: true, errorsOnly: false })
  assert.deepEqual(doc, [{ kind: 'raw', text: 'line one\nline two' }])

  const claude = [
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu_1', name: 'Read', input: { file: 'a.ts' } }] } }),
    JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: 'file body' }] } }),
  ].join('\n')
  const paired = renderLogLines(claude, { kind: 'agent', formatted: true, errorsOnly: false })
  assert.equal(paired.length, 1)
  assert.equal(paired[0]!.kind, 'tool')
  assert.match(paired[0]!.text, /^tool Read[\s\S]*\n→ tool result: file body$/)

  const pi = [
    JSON.stringify({ type: 'tool_execution_start', toolCallId: 'c', toolName: 'bash', args: { command: 'ls' } }),
    JSON.stringify({ type: 'tool_execution_end', toolCallId: 'c', toolName: 'bash', result: 'boom', isError: true }),
  ].join('\n')
  const failed = renderLogLines(pi, { kind: 'agent', formatted: true, errorsOnly: false })
  assert.equal(failed.length, 1)
  assert.equal(failed[0]!.kind, 'error')
})
