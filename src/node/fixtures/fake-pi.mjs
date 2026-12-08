#!/usr/bin/env node
// A stand-in for `pi -p --mode json`. Writes argv to $FAKE_ARGV and pid to $FAKE_PID,
// then plays $FAKE_SCENARIO: success, error, crash, sleep, unicode, fenced-json, retry-then-ok, or multi-turn.
import { writeFileSync } from 'node:fs'

const argv = process.argv.slice(2)
if (process.env.FAKE_ARGV) writeFileSync(process.env.FAKE_ARGV, JSON.stringify(argv))
if (process.env.FAKE_PID) writeFileSync(process.env.FAKE_PID, String(process.pid))

// Real `pi -p --mode json` reads stdin when it is a pipe and waits for EOF before it does anything, so a parent
// that leaves stdin open hangs forever. Fixtures must behave the same, or the host's stdio choice goes untested.
if (!process.stdin.isTTY) {
  await new Promise((resolve) => {
    process.stdin.on('data', () => {})
    process.stdin.on('end', resolve)
    process.stdin.on('close', resolve)
    process.stdin.on('error', resolve)
    process.stdin.resume()
  })
}

const flag = (name) => {
  const i = argv.indexOf(name)
  return i === -1 ? undefined : argv[i + 1]
}
const sessionId = flag('--session') ?? flag('--session-id') ?? '22222222-2222-4222-8222-222222222222'
const rawModel = flag('--model') ?? 'anthropic/claude-sonnet-4-6'
const [provider, model] = rawModel.includes('/') ? rawModel.split('/', 2) : ['anthropic', rawModel]
const thinkingLevel = flag('--thinking') ?? 'medium'
const line = (o) => process.stdout.write(JSON.stringify(o) + '\n')

const scenario = process.env.FAKE_SCENARIO ?? 'success'
if (scenario === 'crash') {
  process.stderr.write('fake-pi: boom\n')
  process.exit(1)
}

line({ type: 'session', version: 3, id: sessionId, timestamp: '2026-12-07T00:00:00.000Z', cwd: process.cwd() })
line({ type: 'agent_start' })

const assistant = (text, cost = 0.012, extra = {}) => ({
  role: 'assistant',
  content: [{ type: 'text', text }],
  provider,
  model,
  thinkingLevel,
  usage: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 120, cost: { input: cost / 2, output: cost / 2, cacheRead: 0, cacheWrite: 0, total: cost } },
  stopReason: 'stop',
  ...extra,
})

if (scenario === 'success') {
  const msg = assistant('done', 0.015)
  line({ type: 'turn_start' })
  line({ type: 'message_end', message: msg })
  line({ type: 'turn_end', message: msg, toolResults: [] })
  line({ type: 'agent_end', messages: [msg], willRetry: false })
  line({ type: 'agent_settled', aborted: false })
} else if (scenario === 'rich') {
  const msg = {
    ...assistant('', 0.015),
    content: [
      { type: 'thinking', thinking: 'Inspecting failing tests in pi.' },
      { type: 'text', text: 'Running node --test now.' },
      { type: 'toolCall', id: 'tc_1', name: 'bash', arguments: { command: 'node --test' } },
    ],
  }
  line({ type: 'turn_start' })
  line({ type: 'message_end', message: msg })
  line({ type: 'tool_execution_start', toolCallId: 'tc_1', toolName: 'bash', args: { command: 'node --test' } })
  line({ type: 'tool_execution_end', toolCallId: 'tc_1', toolName: 'bash', result: { content: [{ type: 'text', text: 'ok 4/4 tests passed' }] }, isError: false })
  line({ type: 'turn_end', message: msg, toolResults: [] })
  line({ type: 'agent_end', messages: [msg], willRetry: false })
  line({ type: 'agent_settled', aborted: false })
} else if (scenario === 'fenced-json') {
  const msg = assistant('```json\n{"score":0.92,"reason":"solid","citations":[]}\n```', 0.008)
  line({ type: 'turn_start' })
  line({ type: 'message_end', message: msg })
  line({ type: 'turn_end', message: msg, toolResults: [] })
  line({ type: 'agent_end', messages: [msg], willRetry: false })
  line({ type: 'agent_settled', aborted: false })
} else if (scenario === 'unicode') {
  // Raw U+2028 line separator inside a JSON string: readline would split this and corrupt JSON.parse.
  const msg = assistant('line1\u2028line2', 0.01)
  line({ type: 'turn_start' })
  process.stdout.write(JSON.stringify({ type: 'message_end', message: msg }).replace('\\u2028', '\u2028') + '\n')
  line({ type: 'turn_end', message: msg, toolResults: [] })
  line({ type: 'agent_end', messages: [msg], willRetry: false })
  line({ type: 'agent_settled', aborted: false })
} else if (scenario === 'retry-then-ok') {
  const errMsg = assistant('', 0, { stopReason: 'error', errorMessage: 'transient rate limit' })
  const okMsg = assistant('recovered', 0.02)
  line({ type: 'turn_start' })
  line({ type: 'message_end', message: errMsg })
  line({ type: 'turn_end', message: errMsg, toolResults: [] })
  line({ type: 'agent_end', messages: [errMsg], willRetry: true })
  line({ type: 'agent_start' })
  line({ type: 'turn_start' })
  line({ type: 'message_end', message: okMsg })
  line({ type: 'turn_end', message: okMsg, toolResults: [] })
  line({ type: 'agent_end', messages: [okMsg], willRetry: false })
  line({ type: 'agent_settled', aborted: false })
} else if (scenario === 'multi-turn') {
  const m1 = assistant('step 1', 0.05)
  const m2 = assistant('step 2', 0.06)
  line({ type: 'turn_start' })
  line({ type: 'message_end', message: m1 })
  line({ type: 'turn_end', message: m1, toolResults: [] })
  setTimeout(() => {
    line({ type: 'turn_start' })
    line({ type: 'message_end', message: m2 })
    line({ type: 'turn_end', message: m2, toolResults: [] })
    line({ type: 'agent_end', messages: [m1, m2], willRetry: false })
    line({ type: 'agent_settled', aborted: false })
  }, 50)
} else if (scenario === 'error') {
  const errMsg = assistant('', 0, { stopReason: 'error', errorMessage: 'OAuth refresh failed' })
  line({ type: 'turn_start' })
  line({ type: 'message_end', message: errMsg })
  line({ type: 'turn_end', message: errMsg, toolResults: [] })
  line({ type: 'agent_end', messages: [errMsg], willRetry: false })
  line({ type: 'agent_settled', aborted: false })
} else if (scenario === 'sleep') {
  setTimeout(() => {
    line({ type: 'agent_end', messages: [], willRetry: false })
    line({ type: 'agent_settled', aborted: false })
  }, 60_000)
}
