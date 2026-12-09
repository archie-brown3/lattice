import assert from 'node:assert/strict'
import test from 'node:test'
import type { LogStream } from '../api-types.ts'
import type { Round } from '../demo.ts'
import { buildTree, checkText, durationText, timingText, mergeChunk, readableResult, renderLogLines } from './logs-view.ts'

const file = (id: string, kind: LogStream['kind'], step: string | undefined, attempt: number | undefined, extra: Partial<LogStream> = {}): LogStream =>
  ({ id, label: id, kind, ...(step ? { step } : {}), ...(attempt !== undefined ? { attempt } : {}), size: 10, live: false, ...extra })
const attemptFiles = (step: string, n: number, extra: Partial<LogStream> = {}): LogStream[] => [
  file(`agent--${step}--${n}`, 'agent', step, n, extra),
  file(`prompt--${step}--${n}`, 'document', step, n),
  file(`instructions--${step}--${n}`, 'document', step, n),
  file(`result--${step}--${n}`, 'document', step, n),
  file(`stderr--${step}--${n}`, 'stderr', step, n, { error: true }),
]

test('buildTree turns an attempt\'s five files into one unit with tabs in reading order', () => {
  const tree = buildTree([...attemptFiles('implement', 1)].reverse(), [], () => 'success')
  assert.equal(tree.steps.length, 1)
  assert.deepEqual(tree.steps[0]!.files.map((f) => f.tab), ['transcript', 'prompt', 'instructions', 'result', 'stderr'])
  // A warning on stderr does not make a successful attempt look failed.
  assert.equal(tree.steps[0]!.state, 'done')
})

test('buildTree places attempts under the iteration they ran in and the rest under Steps', () => {
  const streams = [file('harness', 'harness', undefined, undefined), ...attemptFiles('implement', 1), ...attemptFiles('verify', 1), ...attemptFiles('implement', 2), ...attemptFiles('summarize', 1), file('cmd--1-preflight', 'command', undefined, undefined)]
  const rounds: Round[] = [
    { loop: 'build', n: 1, attempts: [{ step: 'implement', n: 1, ended: 'success' }, { step: 'verify', n: 1, ended: 'error' }], check: { pass: false, detail: 'x' } },
    { loop: 'build', n: 2, attempts: [{ step: 'implement', n: 2 }] },
  ]
  const ended = (step: string, n: number) => rounds.flatMap((r) => r.attempts).find((a) => a.step === step && a.n === n)?.ended
  const tree = buildTree(streams, rounds, ended)
  assert.deepEqual(tree.rounds.map((r) => r.units.map((u) => u.key)), [['implement#1', 'verify#1'], ['implement#2']])
  assert.deepEqual(tree.rounds[0]!.units.map((u) => u.state), ['done', 'failed'])
  assert.deepEqual(tree.steps.map((u) => u.key), ['summarize#1'])
  assert.deepEqual(tree.commands.map((c) => c.id), ['cmd--1-preflight'])
  assert.equal(tree.harness?.id, 'harness')
})

test('buildTree marks the attempt that is writing now as running, whatever else it knows', () => {
  const tree = buildTree(attemptFiles('verify', 2, { live: true }), [{ loop: 'build', n: 2, attempts: [{ step: 'verify', n: 2 }] }], () => undefined)
  assert.equal(tree.rounds[0]!.units[0]!.state, 'running')
})

test('buildTree gives each judge one unit of its own, with its stderr as a tab', () => {
  const tree = buildTree([
    file('judge--1', 'judge', undefined, 1), file('judge-prompt--1', 'document', undefined, 1), file('judge-stderr--1', 'stderr', undefined, 1, { error: true }),
  ], [], () => undefined)
  assert.equal(tree.steps.length, 0)
  assert.deepEqual(tree.judges.map((u) => [u.label, u.files.map((f) => f.tab)]), [['judge 1', ['transcript', 'prompt', 'stderr']]])
})

test('checkText keeps the value a check saw, not the whole sentence', () => {
  assert.equal(checkText({ pass: false, detail: 'verify.findings is "Task 1 verified. Next: task 2.", needs == "VERIFIED"' }), 'Task 1 verified. Next: task 2.')
  assert.equal(checkText({ pass: true, detail: 'preflight.code is 0, needs == 0' }), '0')
  assert.equal(checkText({ pass: false, detail: 'tests are still red' }), 'tests are still red')
})

test('readableResult shows a result file as its summary and outputs, and leaves other text alone', () => {
  const body = JSON.stringify({ status: 'done', summary: 'Task 1 is committed.', outputs: { task: 1, commits: ['ef508d74'], note: 'ok' }, escalate: { reason: '' } })
  assert.equal(readableResult(body), 'Task 1 is committed.\n\ntask: 1\ncommits: ["ef508d74"]\nnote: ok')
  assert.equal(readableResult('# A prompt\nDo the thing.'), '# A prompt\nDo the thing.')
  assert.equal(readableResult('{"not":"a result"}'), '{"not":"a result"}')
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

test('durationText and timingText: time taken, elapsed while running, cost once finished', () => {
  assert.equal(durationText(42_000), '42s')
  assert.equal(durationText(185_000), '3m 05s')
  assert.equal(durationText(3_720_000), '1h 02m')
  assert.equal(timingText({ start: 1000, end: 73_000, usd: 0.2149 }, false, 0), '1m 12s · $0.21')
  assert.equal(timingText({ start: 1000, usd: 0 }, true, 31_000), '30s')
  assert.equal(timingText({ start: 1000, end: 2000, usd: 0.001 }, false, 0), '1s · <$0.01')
  assert.equal(timingText(undefined, false, 0), '')
})
