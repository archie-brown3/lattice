import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { start, resume, type SessionSpec } from './host-claude.ts'

const fake = new URL('./fixtures/fake-claude.mjs', import.meta.url).pathname

function setup(scenario: string, over: Partial<SessionSpec> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'gw-host-'))
  process.env.FAKE_SCENARIO = scenario
  process.env.FAKE_ARGV = join(dir, 'argv.json')
  const spec: SessionSpec = {
    cwd: dir, prompt: 'do the work', instructionsFile: join(dir, 'instructions.md'),
    settings: 'isolated', transcript: join(dir, 'transcript.jsonl'), bin: fake, ...over,
  }
  const argv = () => JSON.parse(readFileSync(join(dir, 'argv.json'), 'utf8')) as string[]
  return { dir, spec, argv }
}

test('a success session reports its id, cost and what loaded', async () => {
  const { spec, argv } = setup('success')
  const out = await start(spec)
  const a = argv()
  assert.equal(out.ended, 'success')
  assert.equal(out.session, a[a.indexOf('--session-id') + 1])
  assert.equal(out.usd, 0.0123)
  assert.equal(out.turns, 2)
  assert.ok(out.loaded?.tools.includes('Read'))
  assert.equal(out.loaded?.model, 'claude-fake-1')
})

test('the transcript is stdout byte for byte', async () => {
  const { spec } = setup('success')
  const out = await start(spec)
  const stdout = execFileSync(fake, ['--session-id', out.session], { cwd: spec.cwd, env: { ...process.env, FAKE_ARGV: '' } })
  assert.deepEqual(readFileSync(spec.transcript), stdout)
})

/** argv as a set of flag → value pairs (a bare flag maps to true), so order does not matter. */
function pairs(argv: string[]): Record<string, string | true> {
  const out: Record<string, string | true> = {}
  for (let i = 0; i < argv.length; i++) {
    const next = argv[i + 1]
    if (next !== undefined && !next.startsWith('--')) { out[argv[i]] = next; i++ } else out[argv[i]] = true
  }
  return out
}

test('start passes the full flag set', async () => {
  const schema = { type: 'object' }
  const { spec, argv } = setup('success', {
    model: 'haiku', effort: 'low', budget: { turns: 3, usd: 0.1, minutes: 2 },
    jsonSchema: schema, tools: ['Read', 'Grep'],
  })
  await start(spec)
  const a = pairs(argv())
  assert.match(String(a['--session-id']), /^[0-9a-f-]{36}$/)
  assert.deepEqual(a, {
    '-p': 'do the work', '--output-format': 'stream-json', '--verbose': true,
    '--append-system-prompt-file': spec.instructionsFile, '--dangerously-skip-permissions': true,
    '--setting-sources': 'project,local', '--strict-mcp-config': true,
    '--session-id': a['--session-id'],
    '--model': 'haiku', '--effort': 'low', '--max-turns': '3', '--max-budget-usd': '0.1',
    '--json-schema': JSON.stringify(schema), '--tools': 'Read,Grep',
  })
})

test('resume passes --resume and no --session-id', async () => {
  const { spec, argv } = setup('success')
  const out = await resume('abc-123', spec)
  const a = pairs(argv())
  assert.equal(a['--resume'], 'abc-123')
  assert.equal(a['--session-id'], undefined)
  assert.equal(out.session, 'abc-123')
})

test('isolated drops user settings, inherit keeps them', async () => {
  const iso = setup('success')
  await start(iso.spec)
  assert.equal(pairs(iso.argv())['--setting-sources'], 'project,local')
  assert.equal(pairs(iso.argv())['--strict-mcp-config'], true)
  const inh = setup('success', { settings: 'inherit' })
  await start(inh.spec)
  assert.ok(!inh.argv().includes('--setting-sources'))
  assert.ok(!inh.argv().includes('--strict-mcp-config'))
})

test('turn and budget caps map to ended', async () => {
  assert.equal((await start(setup('max_turns').spec)).ended, 'max_turns')
  assert.equal((await start(setup('max_budget').spec)).ended, 'max_budget')
})

test('a crash with no result line ends as error with stderr', async () => {
  const out = await start(setup('crash').spec)
  assert.equal(out.ended, 'error')
  assert.match(out.error ?? '', /fake-claude: boom/)
})

test('a missing binary ends as error, not a throw', async () => {
  const out = await start(setup('success', { bin: '/nonexistent' }).spec)
  assert.equal(out.ended, 'error')
  assert.match(out.error ?? '', /ENOENT/)
})

test('a result flagged is_error ends as error with Claude\'s own text', async () => {
  const out = await start(setup('not_logged_in').spec)
  assert.equal(out.ended, 'error')
  assert.match(out.error ?? '', /Not logged in/)
})

test('a minute budget kills the session', async () => {
  const { dir, spec } = setup('sleep', { budget: { minutes: 0.001 } })
  process.env.FAKE_PID = join(dir, 'pid')
  const t0 = Date.now()
  const out = await start(spec)
  delete process.env.FAKE_PID
  assert.equal(out.ended, 'timeout')
  assert.ok(Date.now() - t0 < 1000, `took ${Date.now() - t0} ms`)
  const pid = Number(readFileSync(join(dir, 'pid'), 'utf8'))
  assert.throws(() => process.kill(pid, 0), /ESRCH/)
})

test('a json schema result returns structured output', async () => {
  const out = await start(setup('success', { jsonSchema: { type: 'object' } }).spec)
  assert.deepEqual(out.structured, { score: 0.9, reason: 'ok' })
})

test('an unwritable transcript ends as error, not a throw', async () => {
  const { dir, spec } = setup('success')
  const out = await start({ ...spec, transcript: join(dir, 'missing', 'transcript.jsonl') })
  assert.equal(out.ended, 'error')
  assert.match(out.error ?? '', /ENOENT/)
})
