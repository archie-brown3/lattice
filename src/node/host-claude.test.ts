import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { start, resume, type SessionSpec } from './host-claude.ts'

const fake = new URL('./fixtures/fake-claude.mjs', import.meta.url).pathname
const keepOut = { claudeMdExcludes: [join(homedir(), '.claude', 'CLAUDE.md')] }

function setup(scenario: string, over: Partial<SessionSpec> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'lattice-host-'))
  process.env.FAKE_SCENARIO = scenario
  process.env.FAKE_ARGV = join(dir, 'argv.json')
  const spec: SessionSpec = {
    cwd: dir, prompt: 'do the work', instructionsFile: join(dir, 'instructions.md'),
    settings: 'isolated', transcript: join(dir, 'transcript.jsonl'), bin: fake, ...over,
  }
  const argv = () => JSON.parse(readFileSync(join(dir, 'argv.json'), 'utf8')) as string[]
  return { dir, spec, argv }
}

test('a success session reports its id, cost and what loaded', { timeout: 10_000 }, async () => {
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

test('a claude session gets no stdin pipe, so the real binary never waits on one', async () => {
  // The stand-in reports what fd 0 is, then answers like a session. With spawn's default stdio it is a pipe, which
  // real claude waits 3 s on and then warns about on stderr: every attempt's stderr.log would look like an error.
  const dir = mkdtempSync(join(tmpdir(), 'lattice-host-stdin-'))
  const report = join(dir, 'stdin.txt')
  const bin = join(dir, 'report-stdin.mjs')
  writeFileSync(bin, `#!/usr/bin/env node
import { fstatSync, writeFileSync } from 'node:fs'
const st = fstatSync(0); writeFileSync(${JSON.stringify(report)}, st.isFIFO() || st.isSocket() ? 'pipe' : 'not-a-pipe')
process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', session_id: 's', total_cost_usd: 0, num_turns: 1, result: 'done' }) + '\\n')
`)
  chmodSync(bin, 0o755)
  const out = await start({
    cwd: dir, prompt: 'p', instructionsFile: join(dir, 'instructions.md'), settings: 'isolated',
    transcript: join(dir, 'transcript.jsonl'), stderrFile: join(dir, 'stderr.log'), bin,
  })
  assert.equal(out.ended, 'success')
  assert.equal(readFileSync(report, 'utf8'), 'not-a-pipe', 'stdin must be /dev/null, never a pipe the harness has to wait on')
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
    jsonSchema: schema, tools: ['Read', 'Grep'], pluginDir: '/tmp/plug',
  })
  await start(spec)
  const a = pairs(argv())
  assert.match(String(a['--session-id']), /^[0-9a-f-]{36}$/)
  assert.deepEqual(a, {
    '-p': 'do the work', '--output-format': 'stream-json', '--verbose': true, '--include-hook-events': true,
    '--append-system-prompt-file': spec.instructionsFile, '--dangerously-skip-permissions': true,
    '--plugin-dir': '/tmp/plug', '--settings': JSON.stringify(keepOut),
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

test('isolated adds the role plugin to the full setup, without safe mode', async () => {
  const iso = setup('success', { pluginDir: '/tmp/role-plugin' })
  await start(iso.spec)
  const a = iso.argv()
  assert.ok(!a.includes('--safe-mode'))
  assert.equal(pairs(a)['--plugin-dir'], '/tmp/role-plugin')
  assert.ok(!a.includes('--setting-sources'))
  assert.ok(!a.includes('project,local'))
  assert.ok(!a.includes('--strict-mcp-config'))
})

test('safe runs in safe mode with no personal setup, keeping deny rules', async () => {
  const safe = setup('success', { settings: 'safe', pluginDir: '/tmp/role-plugin', readonly: { deny: ['Read(./x/**)'] } })
  await start(safe.spec)
  const a = safe.argv()
  assert.ok(a.includes('--safe-mode'))
  assert.ok(!a.includes('--plugin-dir'))
  assert.deepEqual(JSON.parse(String(pairs(a)['--settings'])), { permissions: { deny: ['Read(./x/**)'] } })
})

test('inherit passes none of the isolation flags', async () => {
  const inh = setup('success', { settings: 'inherit', pluginDir: '/tmp/role-plugin' })
  await start(inh.spec)
  const a = inh.argv()
  assert.ok(!a.includes('--safe-mode'))
  assert.ok(!a.includes('--plugin-dir'))
  assert.ok(!a.includes('--settings')) // the personal CLAUDE.md loads
})

test('hooks and deny rules share one settings JSON', async () => {
  const hooks = { SessionStart: [{ hooks: [{ type: 'command', command: 'echo hi' }] }] }
  const { spec, argv } = setup('success', { hooks, readonly: { deny: ['Read(./x/**)'] }, tools: ['Read'] })
  await start(spec)
  const raw = pairs(argv())['--settings']
  assert.equal(typeof raw, 'string')
  assert.deepEqual(JSON.parse(raw as string), { hooks, permissions: { deny: ['Read(./x/**)'] }, ...keepOut })
})

test('hook events are always requested and reported', async () => {
  const { spec, argv } = setup('hooks')
  const out = await start(spec)
  assert.ok(argv().includes('--include-hook-events'))
  assert.deepEqual(out.hooks, [{ name: 'SessionStart:x', event: 'SessionStart', outcome: 'success' }])
})

test('a read-only session never skips permissions', async () => {
  const { spec, argv } = setup('success', { readonly: { deny: ['Read(./.lattice/runs/**)'] }, tools: ['Read', 'Grep', 'Glob'] })
  await start(spec)
  const a = argv()
  assert.ok(!a.includes('--dangerously-skip-permissions'))
  assert.equal(pairs(a)['--permission-mode'], 'dontAsk')
  const i = a.indexOf('--allowedTools')
  assert.ok(i !== -1)
  assert.deepEqual(a.slice(i + 1, i + 4), ['Read', 'Grep', 'Glob'])
})

test('add dirs are passed', async () => {
  const { spec, argv } = setup('success', { addDirs: ['/tmp/ev1', '/tmp/ev2'] })
  await start(spec)
  const a = argv()
  const dirs = a.flatMap((v, i) => (v === '--add-dir' ? [a[i + 1]] : []))
  assert.deepEqual(dirs, ['/tmp/ev1', '/tmp/ev2'])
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
  // 300 ms, not 60: the fixture must have time to write its pid before the budget kills it, or a loaded
  // machine races the assertion below (a 40 ms Node start left 20 ms of margin).
  const { dir, spec } = setup('sleep', { budget: { minutes: 0.005 } })
  process.env.FAKE_PID = join(dir, 'pid')
  const t0 = Date.now()
  const out = await start(spec)
  delete process.env.FAKE_PID
  assert.equal(out.ended, 'timeout')
  assert.equal(out.usd, 0.0123) // interrupted, so its spend is still counted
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

// Aborts once the fixture has written its pid, which it does after installing its SIGINT handler: a fixed delay
// races the fixture's start on a loaded machine, and a signal that lands first reads as a session with no spend.
const abortWhenStarted = (pidFile: string, ac: AbortController) => {
  const tick = () => existsSync(pidFile) ? ac.abort() : setTimeout(tick, 10)
  tick()
}

test('an abort kills the session and it ends cancelled', async () => {
  const { dir, spec } = setup('sleep')
  const ac = new AbortController()
  process.env.FAKE_PID = join(dir, 'pid')
  abortWhenStarted(process.env.FAKE_PID, ac)
  const t0 = Date.now()
  const out = await start({ ...spec, signal: ac.signal })
  delete process.env.FAKE_PID
  assert.equal(out.ended, 'cancelled')
  assert.equal(out.error, 'cancelled')
  assert.equal(out.usd, 0.0123)
  assert.ok(Date.now() - t0 < 2000)
})

test('a session that ignores the interrupt is still killed', { timeout: 10_000 }, async () => {
  const { dir, spec } = setup('deaf')
  const ac = new AbortController()
  process.env.FAKE_PID = join(dir, 'pid')
  abortWhenStarted(process.env.FAKE_PID, ac)
  const t0 = Date.now()
  const out = await start({ ...spec, signal: ac.signal })
  delete process.env.FAKE_PID
  assert.equal(out.ended, 'cancelled')
  // Only the SIGTERM fallback can end it, so it dies at INTERRUPT_MS (1.5 s), inside the CLI's 2 s stop grace.
  assert.ok(Date.now() - t0 >= 1000, `took ${Date.now() - t0} ms`)
})

test('an aborted signal never spawns', async () => {
  const { spec } = setup('success', { bin: '/nonexistent-bin' })
  const out = await start({ ...spec, signal: AbortSignal.abort() })
  assert.deepEqual(out, { session: '', ended: 'cancelled', usd: 0, turns: 0, error: 'cancelled' })
})

test('claude pipes stderr live to stderrFile and populates exitCode and stderr tail', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lattice-claude-err-'))
  const bin = join(dir, 'fail-claude.mjs')
  writeFileSync(bin, '#!/usr/bin/env node\nprocess.stderr.write("401 Unauthorized: bad token\\n"); process.exit(2)\n')
  chmodSync(bin, 0o755)
  const stderrFile = join(dir, 'stderr.log')
  const chunks: string[] = []
  const out = await start({
    cwd: dir, prompt: 'hi', instructionsFile: join(dir, 'i.md'), settings: 'safe',
    transcript: join(dir, 'transcript.jsonl'), stderrFile, bin,
    onOutput: (s, c) => { if (s === 'stderr') chunks.push(c) },
  })
  assert.equal(out.ended, 'error')
  assert.equal(out.exitCode, 2)
  assert.match(out.stderr ?? '', /401 Unauthorized/)
  assert.match(readFileSync(stderrFile, 'utf8'), /401 Unauthorized/)
  assert.match(chunks.join(''), /401 Unauthorized/)
})

test('claude keeps the whole stderr on disk but caps the reported tail at 32 KB', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lattice-claude-cap-'))
  const bin = join(dir, 'loud-claude.mjs')
  writeFileSync(bin, '#!/usr/bin/env node\nimport { writeSync } from "node:fs"\nwriteSync(2, "x".repeat(100000))\nprocess.exit(1)\n')
  chmodSync(bin, 0o755)
  const stderrFile = join(dir, 'stderr.log')
  const out = await start({
    cwd: dir, prompt: 'hi', instructionsFile: join(dir, 'i.md'), settings: 'safe',
    transcript: join(dir, 'transcript.jsonl'), stderrFile, bin,
  })
  assert.equal(out.ended, 'error')
  assert.equal(out.exitCode, 1)
  assert.equal(out.stderr?.length, 32_768, 'the reported tail is capped so a chatty harness cannot flood the run log')
  assert.equal(readFileSync(stderrFile, 'utf8').length, 100_000, 'the file keeps everything')
})

test('claude decodes a multi-byte character split across two stderr and stdout chunks', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lattice-claude-utf8-'))
  const bin = join(dir, 'split-claude.mjs')
  writeFileSync(bin, '#!/usr/bin/env node\nimport { writeSync } from "node:fs"\n' +
    'writeSync(2, Buffer.from([0xe2, 0x9c]))\nwriteSync(1, Buffer.from([0xe2, 0x9c]))\n' +
    'setTimeout(() => { writeSync(2, Buffer.from([0x94])); writeSync(1, Buffer.from([0x94])); process.exit(3) }, 120)\n')
  chmodSync(bin, 0o755)
  const stderrFile = join(dir, 'stderr.log')
  const stdout: string[] = []
  const out = await start({
    cwd: dir, prompt: 'hi', instructionsFile: join(dir, 'i.md'), settings: 'safe',
    transcript: join(dir, 'transcript.jsonl'), stderrFile, bin,
    onOutput: (s, c) => { if (s === 'stdout') stdout.push(c) },
  })
  assert.equal(out.ended, 'error')
  assert.equal(out.exitCode, 3)
  assert.equal(out.stderr, '✔', 'the reported tail is whole, not two replacement characters')
  assert.equal(readFileSync(stderrFile, 'utf8'), '✔', 'and so is the stderr on disk')
  assert.equal(stdout.join(''), '✔', 'the live view sees it whole too')
})

test('claude omits --effort for off and clamps minimal to low', async () => {
  const off = setup('success', { effort: 'off' })
  await start(off.spec)
  assert.ok(!off.argv().includes('--effort'))

  const min = setup('success', { effort: 'minimal' })
  await start(min.spec)
  assert.equal(min.argv()[min.argv().indexOf('--effort') + 1], 'low')
})
