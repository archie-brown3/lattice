#!/usr/bin/env node
// A stand-in for `agy -p --output-format stream-json`. Writes argv to $FAKE_ARGV and pid to $FAKE_PID,
// then plays $FAKE_SCENARIO: success, error, sleep or crash.
import { writeFileSync } from 'node:fs'

const argv = process.argv.slice(2)
if (process.env.FAKE_ARGV) writeFileSync(process.env.FAKE_ARGV, JSON.stringify(argv))
if (process.env.FAKE_PID) writeFileSync(process.env.FAKE_PID, String(process.pid))

// Real `agy -p` reads stdin when it is a pipe, so a host that leaves one open would hang it. Fixtures drain stdin
// to EOF, as fake-pi.mjs does: a host that hands the child a pipe instead of /dev/null hangs the test rather
// than passing quietly.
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
const conv = flag('--resume') ?? '11111111-1111-4111-8111-111111111111'
const line = (o) => process.stdout.write(JSON.stringify(o) + '\n')

const scenario = process.env.FAKE_SCENARIO ?? 'success'
if (scenario === 'crash') {
  process.stderr.write('fake-agy: boom\n')
  process.exit(1)
}

line({
  event: 'init',
  conversation_id: conv,
  init: {
    model: flag('--model') ?? 'gemini-4-carbon-low',
    cwd: process.cwd(),
    tools: ['view_file', 'grep_search', 'run_command'],
    permission_mode: argv.includes('--mode') ? flag('--mode') : 'always-proceed',
  },
})

if (scenario === 'success') {
  line({
    event: 'result',
    result: {
      conversation_id: conv,
      status: 'SUCCESS',
      response: 'done',
      num_turns: 2,
      ...(flag('--json-schema') ? { structured_output: { score: 0.9, reason: 'ok', citations: [] } } : {}),
    },
  })
} else if (scenario === 'rich') {
  line({ event: 'thinking', conversation_id: conv, text: 'Planning file read in agy.' })
  line({ event: 'tool_use', conversation_id: conv, tool: 'view_file', input: { path: 'src/slugify.js' } })
  line({ event: 'tool_result', conversation_id: conv, tool: 'view_file', output: 'export function slugify(s) { return s }', is_error: false })
  line({ event: 'message', conversation_id: conv, text: 'Updated slugify.' })
  line({ event: 'result', result: { conversation_id: conv, status: 'SUCCESS', response: 'done', num_turns: 2 } })
} else if (scenario === 'error') {
  line({
    event: 'result',
    result: { conversation_id: conv, status: 'ERROR', error: 'quota exceeded', num_turns: 1 },
  })
} else if (scenario === 'sleep') {
  setTimeout(() => line({ event: 'result', result: { conversation_id: conv, status: 'SUCCESS', num_turns: 1 } }), 60_000)
}
