import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SessionSpec } from './host-claude.ts'
import { resume, start } from './host-agy.ts'

const fake = new URL('./fixtures/fake-agy.mjs', import.meta.url).pathname
chmodSync(fake, 0o755)

function setup(scenario: string, over: Partial<SessionSpec> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'lattice-agy-'))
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

test('agy start parses init and result events, prepends instructions, and records transcript', async () => {
  const { spec, argv } = setup('success', { model: 'gemini-4-carbon-low', effort: 'low', addDirs: ['/tmp/ev'] })
  const out = await start(spec)
  const a = argv()
  assert.equal(out.ended, 'success')
  assert.equal(out.session, '11111111-1111-4111-8111-111111111111')
  assert.equal(out.turns, 2)
  assert.equal(out.loaded?.model, 'gemini-4-carbon-low')
  assert.ok(out.loaded?.tools.includes('view_file'))
  const prompt = a[a.indexOf('-p') + 1]
  assert.match(prompt, /Follow the role rules\./)
  assert.match(prompt, /do the work/)
  assert.ok(a.includes('--dangerously-skip-permissions'))
  assert.ok(a.includes('--disable-slash-commands'))
  assert.equal(a[a.indexOf('--add-dir') + 1], '/tmp/ev')
  assert.ok(readFileSync(spec.transcript, 'utf8').includes('"event":"result"'))
})

test('agy skips Claude-only model aliases when overriding harness', async () => {
  const { spec, argv } = setup('success', { model: 'haiku' })
  await start(spec)
  assert.ok(!argv().includes('--model'))
})

test('agy readonly uses --mode plan without skipping permissions or disabling slash commands', async () => {
  const { spec, argv } = setup('success', { readonly: { deny: ['Read(./.lattice/runs/**)'] }, jsonSchema: { type: 'object' } })
  const out = await start(spec)
  const a = argv()
  assert.ok(!a.includes('--dangerously-skip-permissions'))
  assert.ok(!a.includes('--disable-slash-commands'))
  assert.equal(a[a.indexOf('--mode') + 1], 'plan')
  assert.deepEqual(out.structured, { score: 0.9, reason: 'ok', citations: [] })
})

test('agy resume passes --resume and keeps conversation id', async () => {
  const { spec, argv } = setup('success')
  const out = await resume('conv-99', spec)
  assert.equal(argv()[argv().indexOf('--resume') + 1], 'conv-99')
  assert.equal(out.session, 'conv-99')
})

test('agy error, crash, missing binary and timeout return error/timeout outcomes', async () => {
  const err = await start(setup('error').spec)
  assert.equal(err.ended, 'error')
  assert.match(err.error ?? '', /quota exceeded/)

  const crash = await start(setup('crash').spec)
  assert.equal(crash.ended, 'error')
  assert.match(crash.error ?? '', /fake-agy: boom/)

  const missing = await start(setup('success', { bin: '/nonexistent-agy' }).spec)
  assert.equal(missing.ended, 'error')
  assert.match(missing.error ?? '', /ENOENT/)

  const { dir, spec } = setup('sleep', { budget: { minutes: 0.001 } })
  process.env.FAKE_PID = join(dir, 'pid')
  const out = await start(spec)
  delete process.env.FAKE_PID
  assert.equal(out.ended, 'timeout')
  const pid = Number(readFileSync(join(dir, 'pid'), 'utf8'))
  assert.throws(() => process.kill(pid, 0), /ESRCH/)
})

test('an abort kills the session and it ends cancelled', async () => {
  const { spec } = setup('sleep')
  const ac = new AbortController()
  setTimeout(() => ac.abort(), 100)
  const t0 = Date.now()
  const out = await start({ ...spec, signal: ac.signal })
  assert.equal(out.ended, 'cancelled')
  assert.equal(out.error, 'cancelled')
  assert.ok(Date.now() - t0 < 2000)
})

test('an aborted signal never spawns', async () => {
  const { spec } = setup('success', { bin: '/nonexistent-bin' })
  const out = await start({ ...spec, signal: AbortSignal.abort() })
  assert.deepEqual(out, { session: '', ended: 'cancelled', usd: 0, turns: 0, error: 'cancelled' })
})

test('agy pipes stderr live to stderrFile and reports ENOENT cleanly', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lattice-agy-err-'))
  const stderrFile = join(dir, 'stderr.log')
  const out = await start({
    cwd: dir, prompt: 'hi', instructionsFile: join(dir, 'i.md'), settings: 'isolated',
    transcript: join(dir, 'transcript.jsonl'), stderrFile, bin: '/nonexistent/agy-bin',
  })
  assert.equal(out.ended, 'error')
  assert.match(out.error ?? '', /ENOENT/)
})

test('agy omits --effort for off and clamps minimal to low', async () => {
  const off = setup('success', { effort: 'off' })
  await start(off.spec)
  assert.ok(!off.argv().includes('--effort'))

  const min = setup('success', { effort: 'minimal' })
  await start(min.spec)
  assert.equal(min.argv()[min.argv().indexOf('--effort') + 1], 'low')
})
