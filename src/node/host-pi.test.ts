import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SessionSpec } from './host-claude.ts'
import { parseStructured, resume, start } from './host-pi.ts'

const fake = new URL('./fixtures/fake-pi.mjs', import.meta.url).pathname
chmodSync(fake, 0o755)

function setup(scenario: string, over: Partial<SessionSpec> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'lattice-pi-'))
  process.env.FAKE_SCENARIO = scenario
  process.env.FAKE_ARGV = join(dir, 'argv.json')
  const instructionsFile = join(dir, 'instructions.md')
  writeFileSync(instructionsFile, 'Follow the role rules.\n')
  const spec: SessionSpec = {
    cwd: dir, prompt: 'do the work', instructionsFile,
    settings: 'isolated', transcript: join(dir, 'transcript.jsonl'), bin: fake, ...over,
  }
  const argv = () => JSON.parse(readFileSync(join(dir, 'argv.json'), 'utf8')) as string[]
  return { dir, spec, argv }
}

test('pi start passes flags, parses session/cost/turns/loaded, and records transcript', { timeout: 5000 }, async () => {
  const { dir, spec, argv } = setup('success', { model: 'openai/gpt-5.4', effort: 'high' })
  const pluginDir = join(dir, 'plugin')
  mkdirSync(join(pluginDir, 'skills', 's1'), { recursive: true })
  const out = await start({ ...spec, pluginDir })
  const a = argv()
  assert.equal(out.ended, 'success')
  assert.ok(out.session.length > 0)
  assert.equal(out.turns, 1)
  assert.equal(out.usd, 0.015)
  assert.equal(out.loaded?.model, 'openai/gpt-5.4')
  assert.equal(out.loaded?.claude_code_version, 'pi')
  assert.ok(out.lastMessage, 'the last thing the agent said is kept')
  assert.ok(a.includes('-p'))
  assert.equal(a[a.indexOf('--mode') + 1], 'json')
  assert.equal(a[a.indexOf('--append-system-prompt') + 1], spec.instructionsFile)
  assert.equal(a[a.indexOf('--model') + 1], 'openai/gpt-5.4')
  assert.equal(a[a.indexOf('--thinking') + 1], 'high')
  assert.ok(a.includes('--no-context-files'))
  assert.equal(a[a.indexOf('--skill') + 1], join(pluginDir, 'skills'))
  // Headless: a background job would never report back, so its tools are off.
  assert.equal(a[a.indexOf('--exclude-tools') + 1], 'bg_*')
  assert.equal(a.at(-2), '--')
  assert.equal(a.at(-1), 'do the work')
  assert.ok(readFileSync(spec.transcript, 'utf8').includes('"type":"agent_settled"'))
})

test('pi safe + readonly judge uses read-only tools, isolation flags, and extracts fenced JSON structured output', { timeout: 5000 }, async () => {
  const { spec, argv } = setup('fenced-json', {
    settings: 'safe',
    readonly: { deny: ['Read(./.lattice/runs/**)'] },
    addDirs: ['/tmp/ev'],
    jsonSchema: { type: 'object', required: ['score'] },
    effort: 'off',
  })
  const out = await start(spec)
  const a = argv()
  assert.equal(out.ended, 'success')
  assert.ok(a.includes('--no-extensions'))
  assert.ok(a.includes('--no-mcp'))
  assert.ok(a.includes('--no-skills'))
  assert.ok(a.includes('--no-context-files'))
  assert.ok(a.includes('--no-approve'))
  assert.equal(a[a.indexOf('--tools') + 1], 'read,grep,find,ls')
  assert.equal(a[a.indexOf('--thinking') + 1], 'off')
  assert.match(a.at(-1) ?? '', /Additional readable directories: \/tmp\/ev/)
  assert.match(a.at(-1) ?? '', /JSON object matching this schema/)
  assert.deepEqual(out.structured, { score: 0.92, reason: 'solid', citations: [] })
})

test('pi resume passes --session and preserves session id', { timeout: 5000 }, async () => {
  const { spec, argv } = setup('success')
  const out = await resume('sess-42', spec)
  assert.equal(argv()[argv().indexOf('--session') + 1], 'sess-42')
  assert.ok(!argv().includes('--session-id'))
  assert.equal(out.session, 'sess-42')
})

test('pi splits JSONL strictly on LF so U+2028 inside strings does not corrupt events', { timeout: 5000 }, async () => {
  const { spec } = setup('unicode')
  const out = await start(spec)
  assert.equal(out.ended, 'success')
  assert.equal(out.usd, 0.01)
  assert.equal(out.turns, 1)
})

test('pi waits through willRetry and succeeds when the retry succeeds', { timeout: 5000 }, async () => {
  const { spec } = setup('retry-then-ok')
  const out = await start(spec)
  assert.equal(out.ended, 'success')
  assert.equal(out.usd, 0.02)
  assert.equal(out.turns, 2)
})

test('pi enforces max_turns and max_budget caps in-host', { timeout: 5000 }, async () => {
  const t = await start(setup('multi-turn', { budget: { turns: 1 } }).spec)
  assert.equal(t.ended, 'max_turns')

  const b = await start(setup('multi-turn', { budget: { usd: 0.04 } }).spec)
  assert.equal(b.ended, 'max_budget')
})

test('pi error, crash, missing binary and timeout return error/timeout outcomes', { timeout: 5000 }, async () => {
  const err = await start(setup('error').spec)
  assert.equal(err.ended, 'error')
  assert.match(err.error ?? '', /OAuth refresh failed/)

  const crash = await start(setup('crash').spec)
  assert.equal(crash.ended, 'error')
  assert.match(crash.error ?? '', /fake-pi: boom/)

  const missing = await start(setup('success', { bin: '/nonexistent-pi' }).spec)
  assert.equal(missing.ended, 'error')
  assert.match(missing.error ?? '', /ENOENT/)

  // 300 ms, not 60: the fixture must have time to write its pid before the budget kills it, or a loaded
  // machine races the assertion below (a 40 ms Node start left 20 ms of margin).
  const { dir, spec } = setup('sleep', { budget: { minutes: 0.005 } })
  process.env.FAKE_PID = join(dir, 'pid')
  const out = await start(spec)
  delete process.env.FAKE_PID
  assert.equal(out.ended, 'timeout')
  const pid = Number(readFileSync(join(dir, 'pid'), 'utf8'))
  assert.throws(() => process.kill(pid, 0), /ESRCH/)
})

test('pi abort kills the session and aborted signal never spawns', { timeout: 5000 }, async () => {
  const { spec } = setup('sleep')
  const ac = new AbortController()
  setTimeout(() => ac.abort(), 100)
  const out = await start({ ...spec, signal: ac.signal })
  assert.equal(out.ended, 'cancelled')
  assert.equal(out.error, 'cancelled')

  const pre = await start({ ...setup('success', { bin: '/nonexistent-bin' }).spec, signal: AbortSignal.abort() })
  assert.deepEqual(pre, { session: '', ended: 'cancelled', usd: 0, turns: 0, error: 'cancelled' })
})

test('pi pipes stderr live to stderrFile and populates exitCode and stderr tail', { timeout: 5000 }, async () => {
  const { dir, spec } = setup('crash')
  const stderrFile = join(dir, 'stderr.log')
  const chunks: string[] = []
  const out = await start({ ...spec, stderrFile, onOutput: (s, c) => { if (s === 'stderr') chunks.push(c) } })
  assert.equal(out.ended, 'error')
  assert.equal(out.exitCode, 1)
  assert.match(out.stderr ?? '', /fake-pi: boom/)
  assert.match(readFileSync(stderrFile, 'utf8'), /fake-pi: boom/)
  assert.match(chunks.join(''), /fake-pi: boom/)
})

test('pi skips --model for Claude aliases so it falls back to its own default', { timeout: 5000 }, async () => {
  const alias = setup('success', { model: 'haiku' })
  await start(alias.spec)
  assert.ok(!alias.argv().includes('--model'), 'a Claude alias must not reach pi as a model id')

  const real = setup('success', { model: 'openai/gpt-5.4' })
  await start(real.spec)
  assert.equal(real.argv()[real.argv().indexOf('--model') + 1], 'openai/gpt-5.4')
})

test('pi structured output: a fenced block after a prose preamble, a fence alone, bare JSON, and a trailing object', () => {
  const verdict = { score: 0.5, reason: 'a {brace} and a ``` fence', citations: [] }
  const json = JSON.stringify(verdict)
  assert.deepEqual(parseStructured(`I checked the files; it's mostly there.\n\n\`\`\`json\n${json}\n\`\`\`\nDone.`), verdict)
  assert.deepEqual(parseStructured(`\`\`\`json\n${json}\n\`\`\``), verdict)
  assert.deepEqual(parseStructured(json), verdict)
  assert.deepEqual(parseStructured(`A { stray brace, then {"score":0} and finally ${json} thanks`), verdict)
  assert.equal(parseStructured('no verdict here {'), undefined)
})
