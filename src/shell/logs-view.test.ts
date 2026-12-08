import assert from 'node:assert/strict'
import test from 'node:test'
import { groupStreams, renderLogLines } from './logs-view.ts'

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
    { id: 'cmd--1-tests', label: '1-tests', kind: 'command', size: 200, live: false },
  ])
  assert.deepEqual(groups.map((g) => g.title), ['Commands', 'Judges'])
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
