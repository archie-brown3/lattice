#!/usr/bin/env node
// A stand-in for `claude -p --output-format stream-json`. Writes its argv to $FAKE_ARGV,
// and its pid to $FAKE_PID when set, then plays $FAKE_SCENARIO: success, max_turns, max_budget, sleep, deaf, crash, not_logged_in or hooks.
import { writeFileSync } from 'node:fs'

const argv = process.argv.slice(2)
if (process.env.FAKE_ARGV) writeFileSync(process.env.FAKE_ARGV, JSON.stringify(argv))

const flag = (name) => {
  const i = argv.indexOf(name)
  return i === -1 ? undefined : argv[i + 1]
}
const session = flag('--session-id') ?? flag('--resume') ?? '00000000-0000-4000-8000-000000000000'
const line = (o) => process.stdout.write(JSON.stringify(o) + '\n')
const result = (subtype, extra = {}) =>
  line({ type: 'result', subtype, is_error: subtype !== 'success', session_id: session,
         total_cost_usd: 0.0123, num_turns: 2, ...extra })

const scenario = process.env.FAKE_SCENARIO ?? 'success'
// Real claude handles a signal from its first moment, and the pid goes last: a test that waits for the pid, or for
// the transcript, can stop the session without racing the fixture's own setup.
// The interrupt clears the sleep and lets the loop drain instead of calling process.exit: a result written to a pipe
// and lost to an exit is not what claude does, and it looks exactly like a session that reported no spend.
let nap
if (scenario === 'sleep') process.on('SIGINT', () => { clearTimeout(nap); result('error_during_execution') })
if (scenario === 'deaf') process.on('SIGINT', () => {})
if (process.env.FAKE_PID) writeFileSync(process.env.FAKE_PID, String(process.pid))

// Real `claude -p` reads stdin when it is a pipe: left open, it waits 3 s and warns on stderr, which the Logs tab
// flags as an error. Fixtures must behave the same, or the host's stdio choice goes untested: with an open pipe,
// draining never reaches EOF, so a regression hangs the run instead of passing with a warning nobody sees.
if (!process.stdin.isTTY) {
  await new Promise((resolve) => {
    process.stdin.on('data', () => {})
    process.stdin.on('end', resolve)
    process.stdin.on('close', resolve)
    process.stdin.on('error', resolve)
    process.stdin.resume()
  })
}

if (scenario === 'crash') {
  process.stderr.write('fake-claude: boom\n')
  process.exit(1)
}

line({ type: 'system', subtype: 'init', session_id: session, cwd: process.cwd(),
       model: 'claude-fake-1', tools: ['Read', 'Write', 'Bash'],
       mcp_servers: [{ name: 'fake', status: 'connected' }], skills: ['tdd'],
       plugins: [{ name: 'fake-plugin', path: '/fake' }],
       claude_code_version: '2.1.337', permissionMode: 'bypassPermissions' })
line({ type: 'assistant', session_id: session,
       message: { id: 'msg_1', role: 'assistant', content: [{ type: 'text', text: 'working' }] } })

if (scenario === 'success') {
  result('success', flag('--json-schema') ? { structured_output: { score: 0.9, reason: 'ok' } } : { result: 'done' })
} else if (scenario === 'rich') {
  line({
    type: 'assistant',
    session_id: session,
    message: {
      id: 'msg_2',
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'Checking src/slugify.js before editing.' },
        { type: 'tool_use', id: 'tu_1', name: 'Read', input: { file_path: 'src/slugify.js' } },
      ],
    },
  })
  line({
    type: 'user',
    session_id: session,
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: 'export function slugify(s) { return s }' }],
    },
  })
  result('success', { result: 'done' })
} else if (scenario === 'hooks') {
  line({ type: 'system', subtype: 'hook_started', session_id: session, hook_name: 'SessionStart:x', hook_event: 'SessionStart' })
  line({ type: 'system', subtype: 'hook_response', session_id: session, hook_name: 'SessionStart:x', hook_event: 'SessionStart', stdout: 'hi', stderr: '', exit_code: 0, outcome: 'success' })
  result('success', { result: 'done' })
} else if (scenario === 'max_turns') {
  result('error_max_turns')
} else if (scenario === 'max_budget') {
  result('error_max_budget_usd')
} else if (scenario === 'not_logged_in') {
  // What Claude Code prints when it has no login: a success subtype flagged as an error.
  line({ type: 'result', subtype: 'success', is_error: true, session_id: session,
         total_cost_usd: 0, num_turns: 1, result: 'Not logged in · Please run /login' })
} else if (scenario === 'sleep') {
  // Real claude (2.1.340) answers SIGINT with a result that carries the spend so far; SIGTERM just kills it.
  nap = setTimeout(() => result('success'), 60_000)
} else if (scenario === 'deaf') {
  setTimeout(() => result('success'), 60_000)
}
