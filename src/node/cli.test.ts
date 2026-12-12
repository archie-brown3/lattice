import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { projectOf, recordRunnerCrash } from './cli.ts'
import { createRun, readLog } from './run-folder.ts'

const here = (p: string) => new URL(p, import.meta.url).pathname
const cli = here('./cli.ts')
const fakeAgent = here('./fixtures/fake-agent.mjs')
const fixture = (name: string) => here(`./fixtures/${name}.ts`)

/** A temp repo with the example role, and `graph` run inside it as a real process. */
function repo() {
  const dir = mkdtempSync(path.join(tmpdir(), 'lattice-cli-'))
  mkdirSync(path.join(dir, '.lattice/roles'), { recursive: true })
  copyFileSync(here('../../.lattice/roles/example.md'), path.join(dir, '.lattice/roles/example.md'))
  const cliRun = (args: string[], over: { input?: string; env?: Record<string, string> } = {}) => {
    const r = spawnSync('node', [cli, ...args], { cwd: dir, encoding: 'utf8', input: over.input ?? '', env: { ...process.env, FAKE_SCENARIO: 'success', ...over.env } })
    return { code: r.status, stdout: r.stdout, stderr: r.stderr }
  }
  const runDir = (stdout: string) => JSON.parse(stdout).dir as string
  return { dir, cliRun, runDir }
}
const withFake = ['--claude-bin', fakeAgent]

test('graph run with the fake exits 0 and writes a run folder', () => {
  const t = repo()
  const r = t.cliRun(['run', fixture('one-step'), '--yes', '--json', ...withFake])
  assert.equal(r.code, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.equal(out.state, 'done')
  assert.equal(out.ceiling.usd, null)
  assert.ok(out.dir.startsWith(path.join(realpathSync(t.dir), '.lattice/runs')))
  assert.ok(existsSync(path.join(out.dir, 'routine.json')))
  assert.ok(existsSync(path.join(out.dir, 'work/1/manifest.json')))
  const log = readLog(out.dir).map((l) => l.event)
  // A swapped-in agent binary makes it a dry run, and the log says so first.
  assert.deepEqual(log[0], { type: 'start', dry: true })
  assert.deepEqual(log[1], { type: 'step', id: 'work', state: 'running' })
  assert.ok(log.some((e) => e.type === 'attempt'))
  assert.partialDeepStrictEqual(log.at(-1), { type: 'end', state: 'done' })
})

test('a loop that hits its limit exits 2 and logs it', () => {
  const t = repo()
  const r = t.cliRun(['run', fixture('limit-loop'), '--json', ...withFake], { env: { FAKE_RESULT: JSON.stringify({ status: 'done', summary: 'no', outputs: { done: false } }) } })
  assert.equal(r.code, 2, r.stderr)
  assert.equal(JSON.parse(r.stdout).state, 'limit')
  const log = readLog(t.runDir(r.stdout)).map((l) => l.event)
  const exit = log.filter((e) => e.type === 'exit').at(-1)
  assert.equal(exit?.type === 'exit' && exit.state, 'limit')
  assert.equal(exit?.type === 'exit' && exit.at, 'loop')
  assert.partialDeepStrictEqual(log.at(-1), { type: 'end', state: 'limit' })
})

test('the cost prompt shows before a run over the threshold, and declining exits 1 with no run', () => {
  const t = repo()
  const r = t.cliRun(['run', fixture('one-step'), ...withFake], { input: 'n\n' })
  assert.equal(r.code, 1)
  assert.match(r.stderr, /cost ceiling/i)
  assert.match(r.stderr, /unbounded/)
  assert.ok(!existsSync(path.join(t.dir, '.lattice/runs')))
  // Answering y runs it.
  assert.equal(t.cliRun(['run', fixture('one-step'), ...withFake], { input: 'y\n' }).code, 0)
  // A closed stdin is a no.
  assert.equal(t.cliRun(['run', fixture('one-step'), ...withFake]).code, 1)
})

test('a bounded run under the threshold does not ask', () => {
  const t = repo()
  const r = t.cliRun(['run', fixture('limit-loop'), ...withFake])
  assert.doesNotMatch(r.stderr, /cost ceiling/i)
  assert.match(r.stdout, /http:\/\/localhost:5173\/\?run=/)
  assert.match(r.stdout, /\.lattice\/runs\//)
})

const bad = (t: ReturnType<typeof repo>) => {
  const file = path.join(t.dir, 'bad.ts')
  writeFileSync(file, `export default { name: 'bad', trigger: { kind: 'manual' }, blocks: [{ kind: 'loop', id: 'l', body: [], until: { kind: 'iterations', n: 1 }, limits: { iterations: 0 } }] }\n`)
  return file
}

test('a validation error exits 1 for validate and run, and run creates nothing', () => {
  const t = repo()
  const file = bad(t)
  const v = t.cliRun(['validate', file])
  assert.equal(v.code, 1)
  assert.match(v.stdout, /loop-limit/)
  const r = t.cliRun(['run', file, '--yes', ...withFake])
  assert.equal(r.code, 1)
  assert.ok(!existsSync(path.join(t.dir, '.lattice/runs')))
  assert.equal(t.cliRun(['validate', fixture('limit-loop')]).code, 0)
})

test('validate --json prints the issues as JSON', () => {
  const t = repo()
  const r = t.cliRun(['validate', bad(t), '--json'])
  assert.equal(r.code, 1)
  const out = JSON.parse(r.stdout)
  assert.equal(out.ok, false)
  assert.equal(out.issues[0].rule, 'loop-limit')
  assert.equal(JSON.parse(t.cliRun(['validate', fixture('limit-loop'), '--json']).stdout).ok, true)
})

test('bad usage and an unloadable routine exit 1 without a stack trace', () => {
  const t = repo()
  for (const args of [[], ['frobnicate'], ['run'], ['validate', '/no/such/file.ts'], ['run', fixture('one-step'), '--nope']]) {
    const r = t.cliRun(args)
    assert.equal(r.code, 1, args.join(' '))
    assert.doesNotMatch(r.stderr, /\n\s+at /)
  }
})

test('a human step asks through stdin', () => {
  const t = repo()
  const file = path.join(t.dir, 'human.ts')
  writeFileSync(file, `export default { name: 'h', trigger: { kind: 'manual' }, blocks: [{ kind: 'step', id: 'ask', run: { kind: 'human', who: '@a', ask: 'ship it?' }, out: ['approved'] }] }\n`)
  const r = t.cliRun(['run', file, '--json'], { input: 'y\n' })
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stderr, /ship it\?/)
  assert.equal(JSON.parse(r.stdout).state, 'done')
})

// ── Phase 2 Task F + agy harness + JSON routine loading ───────────

test('an unanswered escalation ends the run paused with exit 4', () => {
  const t = repo()
  const esc = JSON.stringify({ status: 'escalate', summary: 'need answer', escalate: { reason: 'which db?' } })
  const r = t.cliRun(['run', fixture('guardrails-escalate'), '--json', ...withFake], { env: { FAKE_RESULT: esc } })
  assert.equal(r.code, 4, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.equal(out.state, 'paused')
  assert.deepEqual(out.paused, { at: 'work', reason: 'which db?' })
  const log = readLog(out.dir).map((l) => l.event)
  assert.partialDeepStrictEqual(log.at(-1), { type: 'end', state: 'paused' })
})

test('answering y with a note continues and logs the answer', () => {
  const t = repo()
  const esc = JSON.stringify({ status: 'escalate', summary: 'need answer', escalate: { reason: 'which db?' } })
  const r = t.cliRun(['run', fixture('guardrails-escalate'), '--json', ...withFake], { input: 'y use sqlite\n', env: { FAKE_RESULT: esc } })
  assert.equal(r.code, 0, r.stderr)
  const log = readLog(t.runDir(r.stdout)).map((l) => l.event)
  const ans = log.find((e) => e.type === 'answer')
  assert.ok(ans && ans.type === 'answer')
  assert.deepEqual(ans.answer, { decision: 'continue', note: 'use sqlite', by: 'owner' })
})

test('a pinned change with answer n stops the run', () => {
  const t = repo()
  mkdirSync(path.join(t.dir, 'pinned'), { recursive: true })
  const pinnedFile = path.join(t.dir, 'pinned/check.txt')
  writeFileSync(pinnedFile, 'original\n')
  const r = t.cliRun(['run', fixture('guardrails-pin'), '--json', ...withFake], { input: 'n\n', env: { FAKE_TOUCH: pinnedFile } })
  assert.equal(r.code, 1, r.stderr)
  const log = readLog(t.runDir(r.stdout)).map((l) => l.event)
  assert.ok(log.some((e) => e.type === 'pin-changed'))
  assert.partialDeepStrictEqual(log.at(-1), { type: 'end', state: 'failed' })
})

test('graph validate reports a missing role skill', () => {
  const t = repo()
  writeFileSync(path.join(t.dir, '.lattice/roles/broken.md'), '---\nskills: [nope]\n---\nRules.\n')
  const file = path.join(t.dir, 'broken.json')
  writeFileSync(file, JSON.stringify({
    name: 'broken', trigger: { kind: 'manual' },
    blocks: [{ kind: 'step', id: 's', run: { kind: 'agent', role: 'broken', budget: { usd: 0.1 } } }],
  }))
  const r = t.cliRun(['validate', file, '--json'])
  assert.equal(r.code, 1)
  const out = JSON.parse(r.stdout)
  assert.equal(out.ok, false)
  assert.ok(out.issues.some((i: { rule: string }) => i.rule === 'role-missing'))
})

test('graph run supports plain JSON routines and --harness agy', () => {
  const t = repo()
  const fakeAgyAgent = here('./fixtures/fake-agy-agent.mjs')
  const file = path.join(t.dir, 'plain.json')
  writeFileSync(file, JSON.stringify({
    name: 'plain', trigger: { kind: 'manual' },
    blocks: [{ kind: 'step', id: 'work', out: ['done'], run: { kind: 'agent', role: 'example', prompt: 'hi', budget: { usd: 0.1 } } }],
  }))
  const r = t.cliRun(['run', file, '--json', '--harness', 'agy', '--agy-bin', fakeAgyAgent])
  assert.equal(r.code, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.equal(out.state, 'done')
  assert.equal(out.harness, 'agy')
})

test('graph run supports --harness pi, --model, and --effort', () => {
  const fakePiAgent = here('./fixtures/fake-pi-agent.mjs')
  chmodSync(fakePiAgent, 0o755)
  const t = repo()
  mkdirSync(path.join(t.dir, '.lattice/routines'), { recursive: true })
  const file = path.join(t.dir, '.lattice/routines/pi-test.json')
  writeFileSync(file, JSON.stringify({
    name: 'pi-test', trigger: { kind: 'manual' },
    blocks: [{ id: 'work', kind: 'step', run: { kind: 'agent', role: 'example', prompt: 'hi', budget: { usd: 0.1 } }, out: ['done'] }],
  }))
  const r = t.cliRun(['run', file, '--json', '--harness', 'pi', '--pi-bin', fakePiAgent, '--model', 'openai/gpt-5.4', '--effort', 'high'])
  assert.equal(r.code, 0, r.stderr)
  const out = JSON.parse(r.stdout.trim())
  assert.equal(out.harness, 'pi')
  assert.equal(out.state, 'done')
  const manifest = JSON.parse(readFileSync(path.join(out.dir, 'work/1/manifest.json'), 'utf8'))
  assert.equal(manifest.harness, 'pi')
  assert.equal(manifest.model, 'openai/gpt-5.4')
  assert.equal(manifest.effort, 'high')

  const badEffort = t.cliRun(['run', file, '--effort', 'turbo'])
  assert.equal(badEffort.code, 1)
  assert.match(badEffort.stderr, /unknown effort/)

  const badHarness = t.cliRun(['run', file, '--harness', 'nope'])
  assert.equal(badHarness.code, 1)
  assert.match(badHarness.stderr, /unknown harness/)
})

test('graph set run.harness sets/unsets and mixed-harness routines route each step to its own host', () => {
  const fakeClaude = here('./fixtures/fake-agent.mjs')
  const fakePi = here('./fixtures/fake-pi-agent.mjs')
  const t = repo()
  mkdirSync(path.join(t.dir, '.lattice/routines'), { recursive: true })
  const file = path.join(t.dir, '.lattice/routines/mixed.json')
  writeFileSync(file, JSON.stringify({
    name: 'mixed',
    trigger: { kind: 'manual' },
    blocks: [
      { id: 'draft', kind: 'step', out: ['done'], run: { kind: 'agent', role: 'example', model: 'opencode-go/deepseek-v4.1-flash', effort: 'medium', prompt: 'hi', budget: { usd: 0.1 } } },
      { id: 'check', kind: 'step', out: ['done'], run: { kind: 'agent', role: 'example', model: 'haiku', prompt: 'hi', budget: { usd: 0.1 } } },
    ],
  }))

  // graph set run.harness works, rejects invalid values, and --unset clears it
  assert.equal(t.cliRun(['set', file, 'draft', 'run.harness', 'pi']).code, 0)
  assert.equal(t.cliRun(['set', file, 'check', 'run.harness', 'claude']).code, 0)
  const bad = t.cliRun(['set', file, 'check', 'run.harness', 'bogus'])
  assert.equal(bad.code, 1)
  assert.match(bad.stdout + bad.stderr, /run\.harness/)
  assert.equal(t.cliRun(['set', file, 'check', 'run.harness', '--unset']).code, 0)
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).blocks[1].run.harness, undefined)
  assert.equal(t.cliRun(['set', file, 'check', 'run.harness', 'claude']).code, 0)

  // Run with NO --harness flag: draft routes to pi, check routes to claude, and step models win over run default --model
  const r = t.cliRun([
    'run', file, '--yes', '--claude-bin', fakeClaude, '--pi-bin', fakePi, '--model', 'sonnet', '--effort', 'high',
  ])
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stdout, /start draft #1 \[pi\/opencode-go\/deepseek-v4\.1-flash\]/)
  assert.match(r.stdout, /start check #1 \[claude\/haiku\]/)

  const dir = folderOf(r.stdout)
  const draftManifest = JSON.parse(readFileSync(path.join(dir, 'draft/1/manifest.json'), 'utf8'))
  const checkManifest = JSON.parse(readFileSync(path.join(dir, 'check/1/manifest.json'), 'utf8'))
  assert.equal(draftManifest.harness, 'pi')
  assert.equal(draftManifest.model, 'opencode-go/deepseek-v4.1-flash')
  assert.equal(draftManifest.effort, 'medium')
  assert.equal(checkManifest.harness, 'claude')
  assert.equal(checkManifest.model, 'haiku')
  assert.equal(checkManifest.effort, 'high', 'step omitted effort so it inherited the run default')
})

test('pi: step manifests record the model that loaded, and a dropped Claude alias is warned about once per run', () => {
  const fakePi = here('./fixtures/fake-pi-agent.mjs')
  chmodSync(fakePi, 0o755)
  const t = repo()
  const file = path.join(t.dir, 'aliases.json')
  const step = (id: string) => ({ id, kind: 'step', out: ['done'], run: { kind: 'agent', role: 'example', model: 'sonnet', prompt: 'hi', budget: { usd: 0.1 } } })
  writeFileSync(file, JSON.stringify({ name: 'aliases', trigger: { kind: 'manual' }, blocks: [step('draft'), step('check')] }))
  const r = t.cliRun(['run', file, '--yes', '--json', '--harness', 'pi', '--pi-bin', fakePi])
  assert.equal(r.code, 0, r.stderr)
  const manifest = JSON.parse(readFileSync(path.join(t.runDir(r.stdout), 'draft/1/manifest.json'), 'utf8'))
  assert.equal(manifest.model, 'sonnet')
  assert.equal(manifest.loadedModel, 'anthropic/claude-sonnet-4-6')
  assert.deepEqual(r.stderr.split('\n').filter((l) => l.includes('ignores')), ["pi ignores the Claude model 'sonnet'; using pi's default"])
})

// A judge's built-in `haiku` default is nobody's choice, so dropping it says nothing.
test('pi: no alias warning when no one asked for a Claude model', () => {
  const fakePi = here('./fixtures/fake-pi-agent.mjs')
  const t = repo()
  const file = path.join(t.dir, 'judged.json')
  writeFileSync(file, JSON.stringify({
    name: 'judged', trigger: { kind: 'manual' },
    blocks: [
      { id: 'work', kind: 'step', out: ['done'], run: { kind: 'agent', role: 'example', prompt: 'hi', budget: { usd: 0.1 } } },
      { id: 'gate', kind: 'gate', pass: { kind: 'judge', criteria: ['good'], inspects: ['files'] }, onFail: 'stop' },
    ],
  }))
  const r = t.cliRun(['run', file, '--yes', '--json', '--harness', 'pi', '--pi-bin', fakePi])
  assert.ok(existsSync(path.join(t.runDir(r.stdout), 'judges/1/manifest.json')), r.stderr)
  assert.doesNotMatch(r.stderr, /ignores/)
})

// ── App Shell Task C: --inbox, the pid file, stopping ─────────────

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until<T>(fn: () => T | undefined | false, ms = 15_000): Promise<T> {
  for (const end = Date.now() + ms; Date.now() < end; await wait(25)) { const v = fn(); if (v) return v }
  throw new Error('timed out waiting')
}

/** `graph run --inbox` as a live process the test can talk to through the run folder. `detached` makes it a process group leader, as the app's launcher does. */
function inboxRun(t: ReturnType<typeof repo>, file: string, env: Record<string, string> = {}, detached = false) {
  const child = spawn('node', [cli, 'run', file, '--yes', '--json', '--inbox', ...withFake], {
    cwd: t.dir, detached, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, FAKE_SCENARIO: 'success', ...env },
  })
  let out = ''
  child.stdout.on('data', (d) => { out += d })
  const exited = new Promise<number | null>((r) => child.on('close', (c) => r(c)))
  const started = () => until(() => out.includes('\n') && (JSON.parse(out.split('\n')[0]) as { started: string; dir: string }))
  const lines = (name: string) => {
    const f = path.join(started_dir, name)
    return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
  }
  let started_dir = ''
  const ready = async () => { started_dir = (await started()).dir; return started_dir }
  const reply = (r: object) => appendFileSync(path.join(started_dir, 'answers.jsonl'), JSON.stringify(r) + '\n')
  return { child, exited, out: () => out, ready, lines, reply }
}

const humanRoutine = (t: ReturnType<typeof repo>) => {
  const file = path.join(t.dir, 'human.json')
  writeFileSync(file, JSON.stringify({ name: 'h', trigger: { kind: 'manual' }, blocks: [{ kind: 'step', id: 'ask', run: { kind: 'human', who: '@a', ask: 'ship it?' }, out: ['approved'] }] }))
  return file
}
const escalate = JSON.stringify({ status: 'escalate', summary: 'need answer', escalate: { reason: 'which db?' } })

test('--inbox prints the run id first and writes the pid', async () => {
  const t = repo()
  const r = inboxRun(t, humanRoutine(t))
  const dir = await r.ready()
  const first = JSON.parse(r.out().split('\n')[0])
  assert.equal(path.basename(dir), first.started)
  assert.equal(readFileSync(path.join(dir, 'pid'), 'utf8').trim(), String(r.child.pid))
  r.child.kill('SIGTERM')
  await r.exited
})

test('an approval is asked through the inbox and answered by a reply line', async () => {
  const t = repo()
  const r = inboxRun(t, humanRoutine(t))
  try {
    await r.ready()
    const q = await until(() => r.lines('questions.jsonl')[0])
    assert.deepEqual({ ...q, text: undefined }, { id: 'q1', kind: 'approve', at: 'ask', text: undefined })
    assert.match(q.text, /ship it\?/)
    r.reply({ id: 'q1', kind: 'approve', approved: true })
    assert.equal(await r.exited, 0)
    const out = JSON.parse(r.out().trim().split('\n').at(-1) as string)
    assert.equal(out.state, 'done')
  } finally {
    r.child.kill('SIGTERM')
  }
})

test('a gate approval question carries the gate id and title, and SIGTERM keeps spend so far', async () => {
  const t = repo()
  const file = jsonRoutine(t, 'g.json', {
    name: 'g', ...manual, blocks: [
      agentStep('work', { out: ['done'] }),
      { kind: 'gate', id: 'approve', title: 'You approve the fix', pass: { kind: 'approval', who: 'you' } },
    ],
  })
  const r = inboxRun(t, file, { FAKE_RESULT: JSON.stringify({ status: 'done', summary: 'fixed', outputs: { done: true } }) })
  try {
    const dir = await r.ready()
    const q = await until(() => r.lines('questions.jsonl')[0])
    assert.equal(q.at, 'approve')
    assert.match(q.text, /You approve the fix — you, do you approve\?/)
    r.child.kill('SIGTERM')
    assert.equal(await r.exited, 1)
    const end = readLog(dir).map((l) => l.event).at(-1) as { type: string; usd?: number }
    assert.equal(end.type, 'end')
    assert.ok((end.usd ?? 0) > 0, `expected spend on end, got ${JSON.stringify(end)}`)
  } finally {
    r.child.kill('SIGTERM')
  }
})

test('an answer written after the asker starts is read', async () => {
  const t = repo()
  const r = inboxRun(t, fixture('guardrails-escalate'), { FAKE_RESULT: escalate })
  await r.ready()
  const q = await until(() => r.lines('questions.jsonl')[0])
  assert.deepEqual(q, { id: 'q1', kind: 'escalation', at: 'work', reason: 'which db?', to: { person: 'owner' } })
  await wait(1000)
  r.reply({ id: 'q1', kind: 'escalation', decision: 'continue', note: 'sqlite', by: 'owner' })
  assert.equal(await r.exited, 0)
  const ans = readLog(await r.ready()).map((l) => l.event).find((e) => e.type === 'answer')
  assert.deepEqual(ans && ans.type === 'answer' && ans.answer, { decision: 'continue', note: 'sqlite', by: 'owner' })
})

test('a later reply pauses the run', async () => {
  const t = repo()
  const r = inboxRun(t, fixture('guardrails-escalate'), { FAKE_RESULT: escalate })
  await r.ready()
  await until(() => r.lines('questions.jsonl')[0])
  r.reply({ id: 'q1', kind: 'escalation', decision: 'later', by: 'owner' })
  assert.equal(await r.exited, 4)
})

test('SIGTERM logs a stop and ends failed', async () => {
  const t = repo()
  const pidFile = path.join(t.dir, 'agent.pid')
  const r = inboxRun(t, fixture('one-step'), { FAKE_SCENARIO: 'sleep', FAKE_PID: pidFile }, true)
  const dir = await r.ready()
  const agent = Number(await until(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8')))
  r.child.kill('SIGTERM')
  assert.equal(await r.exited, 1)
  const log = readLog(dir).map((l) => l.event)
  assert.deepEqual(log.at(-2), { type: 'exit', at: 'one-step', state: 'failed', reason: 'stopped from the app' })
  // Stop interrupts the session rather than killing it outright, so its spend is still in the run's total.
  assert.partialDeepStrictEqual(log.at(-1), { type: 'end', state: 'failed', usd: 0.0123 })
  // Its session process went with it.
  await until(() => { try { process.kill(agent, 0); return false } catch { return true } })
})

test('without --inbox the output is unchanged, and the run still records its pid for the app', () => {
  const t = repo()
  const r = t.cliRun(['run', fixture('limit-loop'), '--json', ...withFake])
  assert.equal(r.stdout.trim().split('\n').length, 1)
  const dir = t.runDir(r.stdout)
  assert.ok(existsSync(path.join(dir, 'pid')) && !existsSync(path.join(dir, 'questions.jsonl')))
})

// ── Phase 7 Task D: CLI editing commands and projectOf ────────────

test('an agent can build a runnable loop with new, add and set', () => {
  const t = repo()
  const file = '.lattice/routines/r.json'
  const loop = JSON.stringify({
    kind: 'loop', id: 'loop', body: [],
    until: { kind: 'check', ref: 'work.done', op: '==', value: true },
    limits: { iterations: 2 },
  })
  const step = JSON.stringify({ kind: 'step', id: 'work', out: ['done'], run: { kind: 'agent', role: 'example' } })

  const c1 = t.cliRun(['new', file, '--json'])
  assert.equal(c1.code, 0, c1.stderr)
  assert.equal(JSON.parse(c1.stdout).written, true)

  // Empty loop checks work.done before `work` exists: refused without --force, written with --force.
  const refused = t.cliRun(['add', file, loop, '--json'])
  assert.equal(refused.code, 1)
  assert.equal(JSON.parse(refused.stdout).written, false)

  const c2 = t.cliRun(['add', file, loop, '--force', '--json'])
  assert.equal(c2.code, 0, c2.stderr)
  assert.equal(JSON.parse(c2.stdout).written, true)

  const c3 = t.cliRun(['add', file, step, '--in', 'loop', '--json'])
  assert.equal(c3.code, 0, c3.stderr)
  assert.equal(JSON.parse(c3.stdout).written, true)
  assert.equal(JSON.parse(c3.stdout).ok, true)

  const c4 = t.cliRun(['set', file, 'work', 'run.budget.usd', '0.1', '--json'])
  assert.equal(c4.code, 0, c4.stderr)
  assert.equal(JSON.parse(c4.stdout).written, true)

  assert.equal(t.cliRun(['validate', file]).code, 0)

  const r = t.cliRun(['run', file, '--json', ...withFake], {
    env: { FAKE_RESULT: JSON.stringify({ status: 'done', summary: 'no', outputs: { done: false } }) },
  })
  assert.equal(r.code, 2, r.stderr)
  assert.equal(JSON.parse(r.stdout).state, 'limit')
})

test('show lists every block id and says the file is editable', () => {
  const t = repo()
  const file = '.lattice/routines/r.json'
  t.cliRun(['new', file])
  t.cliRun(['add', file, JSON.stringify({
    kind: 'loop', id: 'loop',
    body: [{ kind: 'step', id: 'work', run: { kind: 'agent', role: 'example' } }],
    until: { kind: 'iterations', n: 2 }, limits: { iterations: 2 },
  })])
  t.cliRun(['add', file, JSON.stringify({
    kind: 'gate', id: 'review', title: 'Final approval', pass: { kind: 'approval', who: '@archie' },
  })])

  const j = t.cliRun(['show', file, '--json'])
  assert.equal(j.code, 0, j.stderr)
  const out = JSON.parse(j.stdout)
  assert.equal(out.editable, true)
  assert.equal(out.routine.blocks[0].body[0].id, 'work')

  const txt = t.cliRun(['show', file])
  assert.equal(txt.code, 0, txt.stderr)
  assert.match(txt.stdout, /^loop loop$/m)
  assert.match(txt.stdout, /^  step work$/m)
  assert.match(txt.stdout, /^gate review — Final approval$/m)
})

test('a malformed block is refused and the file is unchanged', () => {
  const t = repo()
  const file = path.join(t.dir, '.lattice/routines/r.json')
  assert.equal(t.cliRun(['new', file]).code, 0)
  const before = readFileSync(file)

  const r = t.cliRun(['add', file, '{"kind":"step","id":"x"}', '--json'])
  assert.equal(r.code, 1)
  const out = JSON.parse(r.stdout)
  assert.equal(out.written, false)
  assert.ok(out.introduced.some((i: { rule: string }) => i.rule === 'shape'))
  assert.ok(out.issues.some((i: { rule: string }) => i.rule === 'shape'))
  assert.deepEqual(readFileSync(file), before)
})

test('edits refuse a .ts routine and show still reads it', () => {
  const t = repo()
  mkdirSync(path.join(t.dir, '.lattice/routines'), { recursive: true })
  symlinkSync(here('..'), path.join(t.dir, 'src'))
  const file = path.join(t.dir, '.lattice/routines/smoke.ts')
  copyFileSync(here('../../.lattice/routines/smoke.ts'), file)
  const before = readFileSync(file)

  const add = t.cliRun(['add', file, '{"kind":"step","id":"x","run":{"kind":"command","command":"true"}}'])
  assert.equal(add.code, 1)
  assert.match(add.stdout, /not a \.json routine/)
  assert.match(add.stdout, /graph new/)
  assert.deepEqual(readFileSync(file), before)

  const show = t.cliRun(['show', file, '--json'])
  assert.equal(show.code, 0, show.stderr)
  const out = JSON.parse(show.stdout)
  assert.equal(out.editable, false)
  assert.equal(out.routine.name, 'smoke')
})

test('a block read from stdin keeps quotes and newlines', () => {
  const t = repo()
  const file = '.lattice/routines/r.json'
  t.cliRun(['new', file])
  const prompt = 'it\'s "x"\nnext'
  const block = JSON.stringify({ kind: 'step', id: 's', run: { kind: 'agent', role: 'example', prompt } })

  const add = t.cliRun(['add', file, '-'], { input: block })
  assert.equal(add.code, 0, add.stderr)

  const show = t.cliRun(['show', file, '--json'])
  assert.equal(show.code, 0, show.stderr)
  assert.deepEqual(JSON.parse(show.stdout).routine.blocks[0].run.prompt, prompt)
})

test('a routine in another project uses that project, not the cwd', () => {
  const proj = mkdtempSync(path.join(tmpdir(), 'lattice-proj-'))
  mkdirSync(path.join(proj, '.lattice/roles'), { recursive: true })
  copyFileSync(here('../../.lattice/roles/example.md'), path.join(proj, '.lattice/roles/example.md'))
  const otherCwd = mkdtempSync(path.join(tmpdir(), 'lattice-other-cwd-'))
  const file = path.join(proj, '.lattice/routines/r.json')

  const runFromOther = (args: string[]) =>
    spawnSync('node', [cli, ...args], { cwd: otherCwd, encoding: 'utf8', input: '', env: { ...process.env, FAKE_SCENARIO: 'success' } })

  assert.equal(runFromOther(['new', file]).status, 0)
  const step = JSON.stringify({ kind: 'step', id: 'work', out: ['done'], run: { kind: 'agent', role: 'example', budget: { usd: 0.1 } } })
  assert.equal(runFromOther(['add', file, step]).status, 0)

  const val = runFromOther(['validate', file])
  assert.equal(val.status, 0, val.stdout + val.stderr)

  const r = runFromOther(['run', file, '--json', ...withFake])
  assert.equal(r.status, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.ok(out.dir.startsWith(path.join(proj, '.lattice/runs')) || out.dir.startsWith(path.join(realpathSync(proj), '.lattice/runs')))
  assert.ok(existsSync(path.join(out.dir, 'log.jsonl')))
  assert.ok(!existsSync(path.join(otherCwd, '.lattice/runs')))
})

test('projectOf finds the folder above .lattice, else the cwd', () => {
  assert.equal(projectOf('/a/b/.lattice/routines/x.json'), '/a/b')
  assert.equal(projectOf('src/node/fixtures/one-step.ts'), process.cwd())
})

test('wrap and rm through the CLI', () => {
  const t = repo()
  const file = '.lattice/routines/r.json'
  t.cliRun(['new', file])
  t.cliRun(['add', file, '{"kind":"step","id":"a","run":{"kind":"command","command":"true"}}'])
  t.cliRun(['add', file, '{"kind":"step","id":"b","run":{"kind":"command","command":"true"}}'])

  const w = t.cliRun(['wrap', file, 'a,b', '{"kind":"loop","id":"L","until":{"kind":"iterations","n":2},"limits":{"iterations":2}}'])
  assert.equal(w.code, 0, w.stderr)

  const shown = t.cliRun(['show', file])
  assert.equal(shown.code, 0)
  assert.match(shown.stdout, /^loop L\n  step a\n  step b/m)

  const rm = t.cliRun(['rm', file, 'L'])
  assert.equal(rm.code, 0, rm.stderr)
  assert.deepEqual(JSON.parse(t.cliRun(['show', file, '--json']).stdout).routine.blocks, [])
})

test('set takes plain words as a string and --unset deletes', () => {
  const t = repo()
  const file = '.lattice/routines/r.json'
  t.cliRun(['new', file])
  t.cliRun(['add', file, '{"kind":"step","id":"build","run":{"kind":"agent","role":"example"}}'])

  assert.equal(t.cliRun(['set', file, 'build', 'run.prompt', 'Fix', 'the', 'tests']).code, 0)
  assert.equal(t.cliRun(['set', file, 'build', 'title', 'Build', 'step']).code, 0)
  let shown = JSON.parse(t.cliRun(['show', file, '--json']).stdout)
  assert.equal(shown.routine.blocks[0].run.prompt, 'Fix the tests')
  assert.equal(shown.routine.blocks[0].title, 'Build step')

  assert.equal(t.cliRun(['set', file, 'build', 'title', '--unset']).code, 0)
  shown = JSON.parse(t.cliRun(['show', file, '--json']).stdout)
  assert.equal('title' in shown.routine.blocks[0], false)

  // Giving both a value and --unset is an error.
  assert.equal(t.cliRun(['set', file, 'build', 'title', 'nope', '--unset']).code, 1)
})

// ── Phase 6 Task F: calls, branch cases, and Stop through the signal ──

const root = path.resolve(here('../..'))
/** `graph` from the worktree root, where the fixtures' call paths (src/node/fixtures/...) resolve. */
const fromRoot = (args: string[]) => {
  const r = spawnSync('node', [cli, ...args], { cwd: root, encoding: 'utf8', input: '' })
  return { code: r.status, stdout: r.stdout, stderr: r.stderr }
}
const issuesOf = (stdout: string) => JSON.parse(stdout).issues as { level: string; rule: string; at: string; message: string }[]
const jsonRoutine = (t: ReturnType<typeof repo>, name: string, r: object) => {
  const file = path.join(t.dir, '.lattice/routines', name)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(r))
  return file
}
const manual = { trigger: { kind: 'manual' } }
const agentStep = (id: string, extra: object = {}) => ({ kind: 'step', id, run: { kind: 'agent', role: 'example', budget: { usd: 0.1, turns: 3 } }, ...extra })
/** A temp project holding the parent and child fixtures where their call path points. */
function callRepo() {
  const t = repo()
  mkdirSync(path.join(t.dir, 'src/node/fixtures'), { recursive: true })
  for (const f of ['blocks-parent.ts', 'blocks-child.ts']) copyFileSync(fixture(f.replace('.ts', '')), path.join(t.dir, 'src/node/fixtures', f))
  return { ...t, parent: path.join(t.dir, 'src/node/fixtures/blocks-parent.ts') }
}
const topicAndLine = JSON.stringify({ status: 'done', summary: 'ok', outputs: { topic: 'cats', line: 'cats purr' } })

test('graph validate reports a call cycle', () => {
  const r = fromRoot(['validate', fixture('blocks-cycle-a'), '--json'])
  assert.equal(r.code, 1, r.stdout)
  const cycle = issuesOf(r.stdout).find((i) => i.rule === 'call-cycle')
  assert.ok(cycle, r.stdout)
  assert.match(cycle.message, /blocks-cycle-a\.ts → .*blocks-cycle-b\.ts → .*blocks-cycle-a\.ts/)
})

test('graph validate reports a missing callee', () => {
  const t = repo()
  const file = jsonRoutine(t, 'm.json', { name: 'm', ...manual, blocks: [{ kind: 'call', id: 'c', routine: '.lattice/routines/ghost.json' }] })
  const r = t.cliRun(['validate', file, '--json'])
  assert.equal(r.code, 1)
  assert.ok(issuesOf(r.stdout).some((i) => i.rule === 'call-missing' && i.at === 'c'))
})

test('with keys must match the callee inputs', () => {
  const t = repo()
  jsonRoutine(t, 'kid.json', { name: 'kid', ...manual, inputs: ['topic'], blocks: [agentStep('s', { in: ['topic'] })] })
  const file = jsonRoutine(t, 'p.json', { name: 'p', ...manual, blocks: [agentStep('pick', { out: ['x'] }), { kind: 'call', id: 'c', routine: '.lattice/routines/kid.json', with: { wrong: 'pick.x' } }] })
  const r = t.cliRun(['validate', file, '--json'])
  assert.equal(r.code, 1)
  assert.equal(issuesOf(r.stdout).filter((i) => i.rule === 'call-inputs').length, 2) // "wrong" is not taken; "topic" is not passed
})

test('graph validate --json reports the ceiling with callees', () => {
  const r = fromRoot(['validate', fixture('blocks-parent'), '--json'])
  assert.equal(r.code, 0, r.stdout + r.stderr)
  const out = JSON.parse(r.stdout)
  assert.deepEqual(out.ok, true)
  assert.ok(Math.abs(out.ceiling.usd - 0.3) < 1e-9, `0.10 + 0.20, got ${out.ceiling.usd}`)
  assert.deepEqual(out.ceiling.unbounded, [])
  assert.match(fromRoot(['validate', fixture('blocks-parent')]).stdout, /Cost ceiling: \$0\.3\d*\s*$/)
})

test('graph run refuses a call error before the cost prompt and creates nothing', () => {
  const t = repo()
  const file = jsonRoutine(t, 'm.json', { name: 'm', ...manual, blocks: [{ kind: 'call', id: 'c', routine: '.lattice/routines/ghost.json' }] })
  const r = t.cliRun(['run', file, '--yes', ...withFake])
  assert.equal(r.code, 1)
  assert.match(r.stdout, /call-missing/)
  assert.ok(!existsSync(path.join(t.dir, '.lattice/runs')))
})

test('graph run runs a call as a linked child run', () => {
  const t = callRepo()
  const r = t.cliRun(['run', t.parent, '--yes', '--json', ...withFake], { env: { FAKE_RESULT: topicAndLine } })
  assert.equal(r.code, 0, r.stderr + r.stdout)
  const out = JSON.parse(r.stdout)
  assert.equal(out.state, 'done')
  const call = readLog(out.dir).map((l) => l.event).find((e) => e.type === 'call')
  assert.ok(call && call.type === 'call')
  const child = path.join(path.dirname(out.dir), call.run)
  assert.ok(existsSync(path.join(child, 'parent.json')))
  assert.partialDeepStrictEqual(readLog(child).at(-1)!.event, { type: 'end', state: 'done' })
  assert.ok(existsSync(path.join(out.dir, 'calls.json')), 'the callee is part of the parent snapshot')
})

test('graph add --case puts a block in a branch case, and --case else in its else list', () => {
  const t = repo()
  const file = '.lattice/routines/r.json'
  t.cliRun(['new', file])
  assert.equal(t.cliRun(['add', file, JSON.stringify({ kind: 'branch', id: 'b', on: { kind: 'check', ref: 'x.ok', op: '==', value: true }, cases: {} }), '--force']).code, 0) // an empty branch is invalid until it has a case
  const cmd = (id: string) => JSON.stringify({ kind: 'step', id, run: { kind: 'command', command: 'true' } })
  const a = t.cliRun(['add', file, cmd('yes'), '--in', 'b', '--case', 'pass', '--force', '--json'])
  assert.equal(a.code, 0, a.stdout + a.stderr)
  assert.equal(t.cliRun(['add', file, cmd('no'), '--in', 'b', '--case', 'else', '--force']).code, 0)
  const b = JSON.parse(t.cliRun(['show', file, '--json']).stdout).routine.blocks[0]
  assert.deepEqual(b.cases.pass.map((x: { id: string }) => x.id), ['yes'])
  assert.deepEqual(b.else.map((x: { id: string }) => x.id), ['no'])
  assert.equal(t.cliRun(['add', file, cmd('z'), '--case', 'pass']).code, 1) // --case needs --in
})

test('graph show prints branch cases, else and map bodies', () => {
  const t = repo()
  const file = jsonRoutine(t, 's.json', { name: 's', ...manual, blocks: [
    agentStep('plan', { out: ['list', 'kind'] }),
    { kind: 'branch', id: 'b', on: 'plan.kind', cases: { fix: [{ kind: 'step', id: 'f', run: { kind: 'command', command: 'true' } }] }, else: [{ kind: 'step', id: 'e', run: { kind: 'command', command: 'true' } }] },
    { kind: 'map', id: 'm', over: 'plan.list', as: 'item', max: 2, body: [{ kind: 'step', id: 'w', run: { kind: 'command', command: 'true' } }] },
  ] })
  const out = t.cliRun(['show', file]).stdout
  assert.match(out, /^branch b$\n^  \[case fix\]$\n^    step f$\n^  \[else\]$\n^    step e$/m)
  assert.match(out, /^map m$\n^  step w$/m)
})

/** A parent that only calls a child whose one step sleeps, run under --inbox in its own process group. */
function sleepingChild() {
  const t = repo()
  jsonRoutine(t, 'kid.json', { name: 'kid', ...manual, blocks: [agentStep('nap')] })
  const file = jsonRoutine(t, 'dad.json', { name: 'dad', ...manual, blocks: [{ kind: 'call', id: 'c', routine: '.lattice/routines/kid.json' }] })
  const pidFile = path.join(t.dir, 'agent.pid')
  const r = inboxRun(t, file, { FAKE_SCENARIO: 'sleep', FAKE_PID: pidFile }, true)
  const childDir = async () => {
    const dir = await r.ready()
    const call = await until(() => readLog(dir).map((l) => l.event).find((e) => e.type === 'call'))
    return { dir, child: path.join(path.dirname(dir), (call as { run: string }).run), agent: Number(await until(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8'))) }
  }
  return { r, childDir }
}

test('a child run carries the parent pid, so the app sees it as running', async () => {
  const { r, childDir } = sleepingChild()
  const { dir, child } = await childDir()
  assert.equal(readFileSync(path.join(child, 'pid'), 'utf8'), readFileSync(path.join(dir, 'pid'), 'utf8'))
  r.child.kill('SIGTERM')
  await r.exited
})

test('SIGTERM cancels the child run through the signal, then logs the parent stop', async () => {
  const { r, childDir } = sleepingChild()
  const { dir, child, agent } = await childDir()
  r.child.kill('SIGTERM')
  assert.equal(await r.exited, 1)
  const kid = readLog(child).map((l) => l.event)
  assert.ok(kid.some((e) => e.type === 'step' && e.id === 'nap' && e.state === 'cancelled'), 'the child step ends cancelled, not failed by a kill')
  assert.partialDeepStrictEqual(kid.at(-1), { type: 'end', state: 'failed' })
  const log = readLog(dir).map((l) => l.event)
  assert.deepEqual(log.at(-2), { type: 'exit', at: 'dad', state: 'failed', reason: 'stopped from the app' })
  assert.partialDeepStrictEqual(log.at(-1), { type: 'end', state: 'failed' })
  assert.equal(log.filter((e) => e.type === 'end').length, 1)
  await until(() => { try { process.kill(agent, 0); return false } catch { return true } })
})

test('validate reports a loop with no until as an error, without crashing', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lattice-noexit-'))
  const file = path.join(dir, 'r.json')
  writeFileSync(file, JSON.stringify({ name: 'x', trigger: { kind: 'manual' }, blocks: [{ kind: 'loop', id: 'l', limits: { iterations: 2 }, body: [{ kind: 'step', id: 's', run: { kind: 'command', command: 'true' } }] }] }))
  const r = spawnSync('node', [cli, 'validate', file, '--json'], { cwd: dir, encoding: 'utf8' })
  assert.equal(r.status, 1, r.stderr)
  assert.ok(JSON.parse(r.stdout).issues.some((i: { rule: string }) => i.rule === 'loop-exit'))
})

test('graph new in a folder with no roles seeds the starter roles, never overwriting', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lattice-newroles-'))
  const cfg = mkdtempSync(path.join(tmpdir(), 'lattice-newroles-cfg-'))
  const file = path.join(dir, '.lattice', 'routines', 'r.json')
  const r = spawnSync('node', [cli, 'new', file], { cwd: dir, encoding: 'utf8', env: { ...process.env, LATTICE_CONFIG_DIR: cfg } })
  assert.equal(r.status, 0, r.stderr)
  for (const role of ['builder', 'writer', 'judge']) assert.ok(existsSync(path.join(dir, '.lattice', 'roles', `${role}.md`)), role)
  writeFileSync(path.join(dir, '.lattice', 'roles', 'builder.md'), 'mine\n')
  spawnSync('node', [cli, 'new', path.join(dir, '.lattice', 'routines', 's.json')], { cwd: dir, encoding: 'utf8', env: { ...process.env, LATTICE_CONFIG_DIR: cfg } })
  assert.equal(readFileSync(path.join(dir, '.lattice', 'roles', 'builder.md'), 'utf8'), 'mine\n')
})

test('graph usage points at the lattice skill, and every routine the skill names validates', () => {
  const root = here('../..')
  const skillFile = path.join(root, 'skills/lattice/SKILL.md')
  const patternsFile = path.join(root, 'skills/lattice/patterns.md')
  assert.ok(existsSync(skillFile), 'SKILL.md exists')
  assert.ok(existsSync(patternsFile), 'patterns.md exists')
  assert.ok(existsSync(path.join(root, '.claude/skills/lattice/SKILL.md')), '.claude symlink resolves')
  assert.ok(existsSync(path.join(root, '.agents/skills/lattice/SKILL.md')), '.agents symlink resolves')

  const usage = spawnSync('node', [cli], { cwd: root, encoding: 'utf8' })
  assert.equal(usage.status, 1)
  assert.ok(usage.stderr.includes(skillFile), `usage must name ${skillFile}`)

  const text = readFileSync(skillFile, 'utf8') + '\n' + readFileSync(patternsFile, 'utf8')
  const refs = [...new Set([...text.matchAll(/examples\/starter\/\.lattice\/routines\/[a-z0-9-]+\.json/g)].map((m) => m[0]))]
  assert.ok(refs.length >= 6, `expected starter routine refs in skill, found ${refs.length}`)
  for (const rel of refs) {
    const file = path.join(root, rel)
    assert.ok(existsSync(file), `${rel} exists`)
    const r = spawnSync('node', [cli, 'validate', file, '--json'], { cwd: root, encoding: 'utf8' })
    assert.equal(r.status, 0, `${rel} failed validate: ${r.stdout} ${r.stderr}`)
    assert.equal(JSON.parse(r.stdout).ok, true, `${rel} ok`)
  }
})

test('graph project add, list, rm and routine ls, delete provide full CRUD', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lattice-crud-'))
  const cfg = mkdtempSync(path.join(tmpdir(), 'lattice-crud-cfg-'))
  const env = { ...process.env, LATTICE_CONFIG_DIR: cfg }
  const run = (args: string[]) => spawnSync('node', [cli, ...args], { cwd: dir, encoding: 'utf8', env })

  // Register current folder
  const added = run(['project', 'add', '--json'])
  assert.equal(added.status, 0, added.stderr)
  const proj = JSON.parse(added.stdout) as { id: string; path: string }
  assert.equal(proj.path, realpathSync(dir))

  // List projects
  const listed = run(['project', 'list', '--json'])
  assert.equal(listed.status, 0, listed.stderr)
  assert.equal(JSON.parse(listed.stdout).length, 1)

  // Create routine, list by project id, then delete it
  const file = path.join(dir, '.lattice', 'routines', 'demo.json')
  assert.equal(run(['new', file]).status, 0)
  const ls = run(['ls', proj.id, '--json'])
  assert.equal(ls.status, 0, ls.stderr)
  assert.equal(JSON.parse(ls.stdout)[0].file, 'demo.json')

  const del = run(['delete', file, '--json'])
  assert.equal(del.status, 0, del.stderr)
  assert.equal(existsSync(file), false)
  assert.equal(run(['delete', file]).status, 1)
  assert.equal(run(['delete', path.join(dir, 'x.ts')]).status, 1)

  // Remove project (folder stays on disk)
  const rm = run(['project', 'rm', proj.id, '--json'])
  assert.equal(rm.status, 0, rm.stderr)
  assert.equal(JSON.parse(run(['project', 'list', '--json']).stdout).length, 0)
  assert.equal(existsSync(dir), true)
  assert.equal(run(['project', 'rm', proj.id]).status, 1)
})

test('graph delete only removes an editable .json routine under a .lattice/routines folder', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lattice-delete-guard-'))
  const cfg = mkdtempSync(path.join(tmpdir(), 'lattice-delete-guard-cfg-'))
  const env = { ...process.env, LATTICE_CONFIG_DIR: cfg }
  const run = (args: string[]) => spawnSync('node', [cli, ...args], { cwd: dir, encoding: 'utf8', env })

  // A .json outside .lattice/routines is never a routine, whatever it holds.
  const pkg = path.join(dir, 'package.json')
  writeFileSync(pkg, '{"name":"not-a-routine"}\n')
  const refused = run(['delete', pkg])
  assert.equal(refused.status, 1)
  assert.match(refused.stderr, /routine/)
  assert.ok(existsSync(pkg), 'a refused delete must leave the file in place')
  assert.equal(readFileSync(pkg, 'utf8'), '{"name":"not-a-routine"}\n')

  // A registry file is not a routine either.
  writeFileSync(path.join(cfg, 'projects.json'), '{"projects":[]}\n')
  assert.equal(run(['delete', path.join(cfg, 'projects.json')]).status, 1)
  assert.ok(existsSync(path.join(cfg, 'projects.json')))

  // Inside .lattice/routines, a .json that is not one routine object is still refused.
  const routines = path.join(dir, '.lattice', 'routines')
  mkdirSync(routines, { recursive: true })
  const notRoutine = path.join(routines, 'broken.json')
  writeFileSync(notRoutine, '[1, 2]\n')
  assert.equal(run(['delete', notRoutine]).status, 1)
  assert.ok(existsSync(notRoutine))

  // The routine case still works.
  const routine = path.join(routines, 'demo.json')
  assert.equal(run(['new', routine]).status, 0)
  const deleted = run(['delete', routine, '--json'])
  assert.equal(deleted.status, 0, deleted.stderr)
  assert.deepEqual(JSON.parse(deleted.stdout), { deleted: routine })
  assert.equal(existsSync(routine), false)
})

test('graph env add, list, rm manages remote environments and ui refuses remote bind without a token', () => {
  const cfg = mkdtempSync(path.join(tmpdir(), 'lattice-env-cli-'))
  const env = { ...process.env, LATTICE_CONFIG_DIR: cfg }
  const run = (args: string[]) => spawnSync('node', [cli, ...args], { cwd: cfg, encoding: 'utf8', env })

  // Starts with local only
  const init = run(['env', 'list', '--json'])
  assert.equal(init.status, 0, init.stderr)
  assert.deepEqual(JSON.parse(init.stdout).map((e: { id: string }) => e.id), ['local'])

  // Add remote environment
  const added = run(['env', 'add', 'VPS (lon1)', 'https://vps.tail.ts.net/', '--token', 'tok123', '--ssh', 'archie@vps.tail.ts.net', '--json'])
  assert.equal(added.status, 0, added.stderr)
  const item = JSON.parse(added.stdout)
  assert.equal(item.id, 'vps-lon1')
  assert.equal(item.url, 'https://vps.tail.ts.net')
  assert.equal(item.hasToken, true)
  assert.equal('token' in item, false)

  // Cannot remove local; can remove remote
  assert.equal(run(['env', 'rm', 'local']).status, 1)
  assert.equal(run(['env', 'rm', 'vps-lon1', '--json']).status, 0)
  assert.deepEqual(JSON.parse(run(['env', 'list', '--json']).stdout).map((e: { id: string }) => e.id), ['local'])

  // Safety gate: graph ui refuses non-loopback --host or --allow-host without a token
  const noTokHost = run(['ui', '--host', '0.0.0.0'])
  assert.equal(noTokHost.status, 1)
  assert.match(noTokHost.stderr, /token/i)
  const noTokAllow = run(['ui', '--allow-host', 'vps.tail.ts.net'])
  assert.equal(noTokAllow.status, 1)
  assert.match(noTokAllow.stderr, /token/i)
})

// ── Live logs Task 3: live progress, --verbose streaming, harness.log, crashes ──

const folderOf = (stdout: string) => /^Folder (.+)$/m.exec(stdout)?.[1] ?? ''

/** Every line of a run folder's harness.log. */
const harnessLines = (dir: string) => readFileSync(path.join(dir, 'harness.log'), 'utf8').split('\n').filter(Boolean)

test('graph run prints formatted progress lines and keeps them in harness.log', () => {
  const t = repo()
  const r = t.cliRun(['run', fixture('one-step'), '--yes', ...withFake])
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stdout, /^\[\d{2}:\d{2}:\d{2}\] start work #1 \[claude\]$/m)
  assert.match(r.stdout, /^\[\d{2}:\d{2}:\d{2}\] step work → running$/m)
  assert.match(r.stdout, /^\[\d{2}:\d{2}:\d{2}\] run ended: done \(\$0\.\d{4}\)$/m)
  // Without --verbose the inner-harness transcript stays out of the terminal.
  assert.doesNotMatch(r.stdout, /working/)

  const lines = harnessLines(folderOf(r.stdout))
  assert.ok(lines.length >= 4, `harness.log has the run's events: ${lines.join(' | ')}`)
  for (const line of lines) assert.match(line, /^\[\d{2}:\d{2}:\d{2}\] /, line)
  assert.ok(lines.some((l) => /start work #1/.test(l)))
  assert.ok(lines.some((l) => /step work → running/.test(l)))
  assert.ok(lines.some((l) => /attempt work #1 ended=success/.test(l)))
  assert.ok(lines.some((l) => /run ended: done/.test(l)))
})

test('--verbose (and -v) stream formatted inner-harness transcript lines', () => {
  const t = repo()
  const r = t.cliRun(['run', fixture('one-step'), '--yes', '--verbose', ...withFake])
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stdout, /^\[work #1\] init model=claude-fake-1/m)
  assert.match(r.stdout, /^\[work #1\] working$/m)
  assert.match(r.stdout, /^\[work #1\] result \(success\): done$/m)

  const short = t.cliRun(['run', fixture('one-step'), '--yes', '-v', ...withFake])
  assert.equal(short.code, 0, short.stderr)
  assert.match(short.stdout, /^\[work #1\] working$/m)

  // --json keeps stdout to one line, verbose or not: the app parses it.
  const json = t.cliRun(['run', fixture('one-step'), '--yes', '--json', '--verbose', ...withFake])
  assert.equal(json.code, 0, json.stderr)
  assert.equal(json.stdout.trim().split('\n').length, 1)
  assert.equal(JSON.parse(json.stdout).state, 'done')

  // Rich transcripts stream thinking and tool result lines under --verbose across claude, agy, and pi.
  const claudeRich = t.cliRun(['run', fixture('one-step'), '--yes', '--verbose', ...withFake], { env: { FAKE_SCENARIO: 'rich' } })
  assert.equal(claudeRich.code, 0, claudeRich.stderr)
  assert.match(claudeRich.stdout, /^\[work #1\] thinking: Checking src\/slugify\.js/m)
  assert.match(claudeRich.stdout, /^\[work #1\] tool result: export function slugify/m)

  const piRich = t.cliRun(['run', fixture('one-step'), '--yes', '--verbose', '--harness', 'pi', '--pi-bin', here('./fixtures/fake-pi-agent.mjs')], { env: { FAKE_SCENARIO: 'rich' } })
  assert.equal(piRich.code, 0, piRich.stderr)
  assert.match(piRich.stdout, /^\[work #1\] thinking: Inspecting failing tests in pi\./m)
  assert.match(piRich.stdout, /^\[work #1\] tool bash done: ok 4\/4 tests passed$/m)

  const agyRich = t.cliRun(['run', fixture('one-step'), '--yes', '--verbose', '--harness', 'agy', '--agy-bin', here('./fixtures/fake-agy-agent.mjs')], { env: { FAKE_SCENARIO: 'rich' } })
  assert.equal(agyRich.code, 0, agyRich.stderr)
  assert.match(agyRich.stdout, /^\[work #1\] thinking: Planning file read in agy\.$/m)
  assert.match(agyRich.stdout, /^\[work #1\] tool view_file done: export function slugify/m)
})

test('a classified failure prints the copyable report and logs it', () => {
  const t = repo()
  const r = t.cliRun(['run', fixture('one-step'), '--yes', ...withFake], { env: { FAKE_SCENARIO: 'not_logged_in' } })
  assert.equal(r.code, 1)
  assert.match(r.stderr, /^Failure: harness-auth \(inner-harness\)$/m)
  assert.match(r.stderr, /^Summary: Authentication failed for claude$/m)
  assert.match(r.stderr, /^Hint: Sign in to "claude"/m)
  assert.match(r.stderr, /^Folder: .*\.lattice\/runs\//m)
  assert.match(r.stderr, /^Error:/m)
  const lines = harnessLines(folderOf(r.stdout))
  assert.ok(lines.some((l) => /exit work state=failed \[harness-auth\]/.test(l)), lines.join(' | '))
})

test('a crashed outer harness leaves system, exit and end lines for the app to show', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lattice-crash-'))
  const folder = createRun(path.join(dir, '.lattice/runs'), { name: 'crashy', trigger: { kind: 'manual' }, blocks: [] })
  recordRunnerCrash(folder, new Error('boom'))

  const log = readLog(folder.dir).map((l) => l.event)
  assert.equal(log.length, 3)
  assert.partialDeepStrictEqual(log[0], { type: 'system', level: 'error', code: 'runner-crash', message: 'The outer harness crashed' })
  assert.partialDeepStrictEqual(log[1], {
    type: 'exit', at: 'run', state: 'failed',
    failure: { code: 'runner-crash', source: 'outer-harness', summary: 'Outer harness crashed' },
  })
  const exit = log[1]
  assert.ok(exit?.type === 'exit' && exit.failure?.rawError.includes('boom'))
  assert.partialDeepStrictEqual(log[2], { type: 'end', state: 'failed' })

  const lines = harnessLines(folder.dir)
  assert.equal(lines.length, 3)
  assert.match(lines[0] ?? '', /ERROR \[runner-crash\]: The outer harness crashed/)
  assert.match(lines[1] ?? '', /exit run state=failed \[runner-crash\]: Outer harness crashed/)
  assert.match(lines[2] ?? '', /run ended: failed/)
})

test('--verbose prints command output verbatim under its label, including JSON-shaped lines', () => {
  const t = repo()
  const file = jsonRoutine(t, 'noise.json', {
    name: 'noise', ...manual,
    blocks: [{ kind: 'step', id: 'noise', run: { kind: 'command', command: `printf 'plain line\\n{"type":"result","x":1}\\n'` } }],
  })
  const r = t.cliRun(['run', file, '--yes', '--verbose'])
  assert.equal(r.code, 0, r.stderr)
  const lines = r.stdout.split('\n')
  // A command's output is the user's own text: shown as written under the command's label, neither dropped nor
  // relabelled as a harness result.
  assert.equal(lines.filter((l) => l === '[noise] plain line').length, 1)
  assert.equal(lines.filter((l) => l === '[noise] {"type":"result","x":1}').length, 1)
  assert.doesNotMatch(r.stdout, /result \(/)
})

test('--verbose formats a pi session without printing its raw JSONL noise', () => {
  const t = repo()
  const fakePiAgent = here('./fixtures/fake-pi-agent.mjs')
  chmodSync(fakePiAgent, 0o755)
  const file = jsonRoutine(t, 'pi-verbose.json', {
    name: 'pi-verbose', ...manual,
    blocks: [{ kind: 'step', id: 'work', out: ['done'], run: { kind: 'agent', role: 'example', prompt: 'hi', budget: { usd: 0.1, turns: 3 } } }],
  })
  const r = t.cliRun(['run', file, '--yes', '--verbose', '--harness', 'pi', '--pi-bin', fakePiAgent])
  assert.equal(r.code, 0, r.stderr)
  // `agent_start`, `turn_start`, `turn_end` and `agent_settled` are skipped rather than echoed as JSONL.
  for (const line of r.stdout.split('\n')) assert.doesNotMatch(line, /^\{/, line)
  // The events the formatter keeps are still shown, formatted.
  assert.match(r.stdout, /^\[work #1\] session pi id=/m)
  assert.match(r.stdout, /^\[work #1\] done$/m)
})

// ── Live logs Task 6: end-to-end failure modes and verbose streaming ──

/** A stand-in harness living beside the temp repo: executable by shebang, so spawn runs it by absolute path. */
const scriptBin = (t: ReturnType<typeof repo>, name: string, body: string) => {
  const file = path.join(t.dir, name)
  writeFileSync(file, `#!/usr/bin/env node\n${body}\n`, { mode: 0o755 })
  return file
}
/** The events of a finished run, in order. */
const eventsOf = (dir: string) => readLog(dir).map((l) => l.event)
const exitOf = (dir: string) => eventsOf(dir).find((e) => e.type === 'exit')
const attemptOf = (dir: string) => eventsOf(dir).find((e) => e.type === 'attempt')
const manifestOf = (dir: string, step = 'work', n = 1) => JSON.parse(readFileSync(path.join(dir, step, String(n), 'manifest.json'), 'utf8'))

test('a missing inner-harness binary fails as harness-not-found for agy and pi', () => {
  for (const [harness, flag] of [['agy', '--agy-bin'], ['pi', '--pi-bin']] as const) {
    const t = repo()
    const r = t.cliRun(['run', fixture('one-step'), '--yes', '--harness', harness, flag, `/nonexistent/${harness}`])
    assert.equal(r.code, 1, r.stderr)
    assert.match(r.stderr, /^Failure: harness-not-found \(inner-harness\)$/m, harness)
    assert.ok(r.stderr.includes(`Hint: Ensure "${harness}" is installed and on PATH, or pass ${flag}.`), r.stderr)

    const dir = folderOf(r.stdout)
    // The outer harness wrote its own log for the app to tail, and it names the failure code.
    assert.ok(existsSync(path.join(dir, 'harness.log')))
    assert.ok(harnessLines(dir).some((l) => /exit work state=failed \[harness-not-found\]/.test(l)), harnessLines(dir).join(' | '))

    const exit = exitOf(dir)
    assert.equal(exit?.type === 'exit' && exit.failure?.code, 'harness-not-found')
    assert.equal(exit?.type === 'exit' && exit.failure?.source, 'inner-harness')
    assert.match(exit?.type === 'exit' ? exit.failure?.rawError ?? '' : '', /ENOENT/)
    // The attempt's manifest carries the same failure, so the step inspector can explain it cold.
    const manifest = manifestOf(dir)
    assert.equal(manifest.failure.code, 'harness-not-found')
    assert.equal(manifest.ended, 'error')
    assert.equal(manifest.harness, harness)
    // The attempt folder explains itself too: the stderr log exists even though the binary never ran,
    // so the Logs tab's stream list has the stream the failure points at.
    assert.ok(existsSync(path.join(dir, 'work/1/stderr.log')), 'stderr.log is opened before the spawn failure')
    assert.equal(readFileSync(path.join(dir, 'work/1/stderr.log'), 'utf8').trim(), '', 'a spawn error writes nothing to the child stderr')
    assert.equal(exit?.type === 'exit' && exit.failure?.logStream, 'stderr--work--1')
  }
})

test('a 401 on the inner harness stderr is classified harness-auth and kept in stderr.log', () => {
  const t = repo()
  const bin = scriptBin(t, 'unauthorized.mjs', `process.stderr.write('error: 401 Unauthorized\\n'); process.exit(1)`)
  const r = t.cliRun(['run', fixture('one-step'), '--yes', '--claude-bin', bin])
  assert.equal(r.code, 1, r.stderr)
  assert.match(r.stderr, /^Failure: harness-auth \(inner-harness\)$/m)
  assert.ok(r.stderr.includes('Hint: Sign in to "claude"'), r.stderr)

  const dir = folderOf(r.stdout)
  // The harness's own words survive on disk, where the Logs tab reads them.
  assert.equal(readFileSync(path.join(dir, 'work/1/stderr.log'), 'utf8').trim(), 'error: 401 Unauthorized')
  const attempt = attemptOf(dir)
  assert.equal(attempt?.type === 'attempt' && attempt.attempt.failure?.code, 'harness-auth', 'a failed attempt is still an attempt event')
  assert.equal(attempt?.type === 'attempt' && attempt.attempt.stderrPath, 'work/1/stderr.log')
  const exit = exitOf(dir)
  assert.equal(exit?.type === 'exit' && exit.failure?.code, 'harness-auth')
  assert.equal(exit?.type === 'exit' && exit.failure?.stderrTail, 'error: 401 Unauthorized')
  assert.ok(harnessLines(dir).some((l) => /exit work state=failed \[harness-auth\]/.test(l)), harnessLines(dir).join(' | '))
})

test('an agent that exits 0 without result.json fails as result-missing with a transcript hint', () => {
  const t = repo()
  const bin = scriptBin(t, 'no-result.mjs', [
    `process.stdout.write(JSON.stringify({ type: 'assistant', session_id: 's1', message: { content: [{ type: 'text', text: 'I will wait for the tests.' }] } }) + '\\n')`,
    `process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', session_id: 's1', total_cost_usd: 0.01, num_turns: 1, result: 'done' }) + '\\n')`,
    'process.exit(0)',
  ].join('\n'))
  const r = t.cliRun(['run', fixture('one-step'), '--yes', '--claude-bin', bin])
  assert.equal(r.code, 1, r.stderr)
  assert.match(r.stderr, /^Failure: result-missing \(agent-contract\)$/m)
  assert.ok(r.stderr.includes('Hint: It ended its turn early; read its last message.'), r.stderr)
  assert.match(r.stderr, /^Last message:\nI will wait for the tests\.$/m)
  assert.match(r.stderr, /^Error:\nthe agent wrote no result\.json$/m)

  const dir = folderOf(r.stdout)
  const exit = exitOf(dir)
  assert.equal(exit?.type === 'exit' && exit.failure?.code, 'result-missing')
  assert.equal(exit?.type === 'exit' && exit.failure?.source, 'agent-contract')
  const manifest = manifestOf(dir)
  assert.equal(manifest.failure.code, 'result-missing')
  assert.equal(manifest.ended, 'success', 'the session itself succeeded; only the contract was broken')
  assert.ok(!existsSync(path.join(dir, 'work/1/result.json')))
})

test('a failing tests command logs its output and hands the failing lines to the next iteration', () => {
  const t = repo()
  const argvFile = path.join(t.dir, 'agent-argv.json')
  // The check passes on its second run, so the loop can end on iteration 2 and iteration 1's failure is readable.
  const check = 'if [ -f ./tests-passed ]; then echo "all tests passed"; else : > ./tests-passed; echo "FAIL src/sum.test.ts"; echo "  expected 1 to be 2"; exit 1; fi'
  const file = jsonRoutine(t, 'feedback.json', {
    name: 'feedback', ...manual,
    blocks: [{
      kind: 'loop', id: 'fix', limits: { iterations: 3 },
      until: { kind: 'tests', command: check, label: 'tests' },
      body: [agentStep('work', { in: ['fix.feedback'], out: ['done'] })],
    }],
  })
  const r = t.cliRun(['run', file, '--yes', '--json', ...withFake], { env: { FAKE_ARGV: argvFile } })
  assert.equal(r.code, 0, r.stderr)
  assert.equal(JSON.parse(r.stdout.trim()).state, 'done')

  const dir = t.runDir(r.stdout)
  const events = eventsOf(dir)
  assert.deepEqual(events.flatMap((e) => (e.type === 'iteration' ? [e.n] : [])), [1, 2])
  // Each run of the check has its own log, streamed live and pickable from the Logs tab.
  const commandLogs = readdirSync(path.join(dir, 'commands')).sort()
  assert.equal(commandLogs.length, 2, commandLogs.join(', '))
  const failing = readFileSync(path.join(dir, 'commands', commandLogs[0]!), 'utf8')
  assert.match(failing, /FAIL src\/sum\.test\.ts/)
  assert.match(failing, /expected 1 to be 2/)
  assert.match(readFileSync(path.join(dir, 'commands', commandLogs[1]!), 'utf8'), /all tests passed/)
  assert.ok(events.some((e) => e.type === 'command-log' && e.stream === `cmd--${commandLogs[0]!.slice(0, -4)}`))

  // The failed verdict names the real lines, and that verdict is what reaches the agent on iteration 2.
  const verdicts = events.filter((e) => e.type === 'verdict' && e.at === 'fix')
  assert.equal(verdicts.length, 2)
  assert.equal(verdicts[0]?.type === 'verdict' && verdicts[0].verdict.pass, false)
  assert.match(verdicts[0]?.type === 'verdict' ? verdicts[0].verdict.detail : '', /FAIL src\/sum\.test\.ts\n {2}expected 1 to be 2/)
  assert.equal(verdicts[1]?.type === 'verdict' && verdicts[1].verdict.pass, true)
  const prompt = JSON.parse(readFileSync(argvFile, 'utf8')).join('\n')
  assert.match(prompt, /FAIL src\/sum\.test\.ts/)
  assert.match(prompt, /expected 1 to be 2/)
})

test('--verbose streams live prefixed lines for every command and agent step', () => {
  const t = repo()
  const file = jsonRoutine(t, 'verbose.json', {
    name: 'verbose', ...manual,
    blocks: [
      { kind: 'step', id: 'check', run: { kind: 'command', command: `printf 'lint clean\\n{"ok":true}\\n'` } },
      agentStep('work', { out: ['done'] }),
    ],
  })
  const r = t.cliRun(['run', file, '--yes', '--verbose', ...withFake])
  assert.equal(r.code, 0, r.stderr)
  const lines = r.stdout.split('\n')
  assert.ok(lines.includes('[check] lint clean'), r.stdout)
  // A command's JSON-shaped line is its own text, not a harness result to hide.
  assert.ok(lines.includes('[check] {"ok":true}'), r.stdout)
  assert.ok(lines.includes('[work #1] working'), r.stdout)
  assert.ok(lines.indexOf('[check] lint clean') < lines.indexOf('[work #1] working'), 'lines arrive in the order the run made them')
  assert.doesNotMatch(r.stdout, /\[check\] result \(/)
})

test('--verbose with pi keeps step prefixes and prints no raw JSONL', () => {
  const t = repo()
  const fakePiAgent = here('./fixtures/fake-pi-agent.mjs')
  chmodSync(fakePiAgent, 0o755)
  const file = jsonRoutine(t, 'verbose-pi.json', {
    name: 'verbose-pi', ...manual,
    blocks: [
      { kind: 'step', id: 'check', run: { kind: 'command', command: `echo 'pi cmd output'` } },
      agentStep('work', { out: ['done'] }),
    ],
  })
  const r = t.cliRun(['run', file, '--yes', '--verbose', '--harness', 'pi', '--pi-bin', fakePiAgent])
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stdout, /^\[check\] pi cmd output$/m)
  assert.match(r.stdout, /^\[work #1\] session pi id=/m)
  for (const line of r.stdout.split('\n')) assert.doesNotMatch(line, /^\{/, line)
})

test('Stop keeps the command output already written to its log', async () => {
  const t = repo()
  // The command says one line, marks that it started, then hangs: Stop must not lose the line it already printed,
  // even though the abort lands with the output still in flight.
  const marker = path.join(t.dir, 'cmd-started')
  const file = jsonRoutine(t, 'slow-cmd.json', {
    name: 'slow-cmd', ...manual,
    blocks: [{ kind: 'step', id: 'slow', run: { kind: 'command', command: `printf 'before abort\\n'; : > ./cmd-started; sleep 30` } }],
  })
  const r = inboxRun(t, file, {}, true)
  try {
    const dir = await r.ready()
    await until(() => existsSync(marker))
    r.child.kill('SIGTERM')
    assert.equal(await r.exited, 1)

    // The abort flushed the log and did not truncate it: what the command printed before Stop is all there.
    const commands = path.join(dir, 'commands')
    assert.deepEqual(readdirSync(commands), ['1-slow.log'])
    assert.equal(readFileSync(path.join(commands, '1-slow.log'), 'utf8'), 'before abort\n')
    const events = eventsOf(dir)
    const stop = events.filter((e) => e.type === 'exit').at(-1)
    assert.equal(stop?.type === 'exit' && stop.reason, 'stopped from the app')
    assert.equal(stop?.type === 'exit' && stop.state, 'failed')
  } finally {
    r.child.kill('SIGTERM')
  }
})

test('a run with no agent binary swapped in is not a dry run', () => {
  const t = repo()
  const file = path.join(t.dir, 'cmd.ts')
  writeFileSync(file, `export default { name: 'cmd', trigger: { kind: 'manual' }, blocks: [{ kind: 'step', id: 'work', run: { kind: 'command', command: 'true' } }] }\n`)
  const r = t.cliRun(['run', file, '--yes', '--json'])
  assert.equal(r.code, 0, r.stderr)
  assert.deepEqual(readLog(t.runDir(r.stdout))[0]!.event, { type: 'start', dry: false })
})

test('a missing result blames the turns cap only when the session reached it', () => {
  const t = repo()
  const bin = scriptBin(t, 'quiet.mjs', [
    `process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', session_id: 's1', total_cost_usd: 0.01, num_turns: 3, result: 'done' }) + '\\n')`,
    'process.exit(0)',
  ].join('\n'))
  const hintFor = (turns: number) => {
    const file = jsonRoutine(t, `turns-${turns}.json`, {
      name: 'turns', ...manual,
      blocks: [{ kind: 'step', id: 'work', run: { kind: 'agent', role: 'example', prompt: 'go', budget: { turns } } }],
    })
    const r = t.cliRun(['run', file, '--yes', '--claude-bin', bin])
    return /^Hint: (.*)$/m.exec(r.stderr)?.[1] ?? r.stderr
  }
  assert.doesNotMatch(hintFor(40), /budget\.turns/)
  assert.match(hintFor(3), /budget\.turns cap of 3/)
})

const fakeHerdr = here('./fixtures/fake-herdr.mjs')
test('Codex uses an interactive Herdr pane and the regular result file contract', () => {
  const t = repo()
  const log = path.join(t.dir, 'calls')
  const r = t.cliRun(['run', fixture('one-step'), '--yes', '--json', '--harness', 'codex', '--host', 'herdr', '--herdr-bin', fakeHerdr, '--model', 'test-model', '--effort', 'high'], { env: { FAKE_HERDR_LOG: log } })
  assert.equal(r.code, 0, r.stderr + r.stdout)
  const calls = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.ok(calls[0].includes('--no-focus'))
  assert.deepEqual(calls[1].slice(3), ['--kind', 'codex', '--pane', 'w9:p91', '--', '--yolo', '-m', 'test-model', '-c', 'model_reasoning_effort=high'])
  assert.equal(calls[2][2], calls[1][2])
  assert.equal(calls[2].at(-1), '--wait')
  assert.deepEqual(calls.at(-1), ['pane', 'close', 'w9:p91'])
  assert.deepEqual(readLog(t.runDir(r.stdout))[0]!.event, { type: 'start', dry: true })
  const manifest = JSON.parse(readFileSync(path.join(t.runDir(r.stdout), 'work/1/manifest.json'), 'utf8'))
  assert.equal(manifest.permissionMode, 'yolo')
  assert.equal(manifest.session, 'fixture-id')
  assert.match(readFileSync(path.join(t.runDir(r.stdout), 'work/1/transcript.jsonl'), 'utf8'), /fixture output/)
  assert.equal(manifest.host, 'herdr')
  assert.equal(manifest.harness, 'codex')
})

test('an idle Codex pane without a result, or a blocked pane, fails and closes', () => {
  for (const state of ['idle', 'blocked', 'unknown']) {
    const t = repo()
    const log = path.join(t.dir, 'calls')
    const r = t.cliRun(['run', fixture('one-step'), '--yes', '--json', '--harness', 'codex', '--host', 'herdr', '--herdr-bin', fakeHerdr], { env: { FAKE_HERDR_LOG: log, FAKE_HERDR_STATE: state } })
    assert.equal(r.code, 1)
    assert.match(readFileSync(log, 'utf8'), /"pane","close","w9:p91"/)
  }
})

test('Codex outside Herdr refuses before starting the run', () => {
  const t = repo()
  const r = t.cliRun(['run', fixture('one-step'), '--yes', '--harness', 'codex', '--host', 'herdr'], { env: { HERDR_ENV: '' } })
  assert.equal(r.code, 1)
  assert.match(r.stderr, /inside a Herdr workspace/)
  assert.equal(existsSync(path.join(t.dir, '.lattice/runs')), false)
})

test('Stop cancels the waiting prompt and closes its Herdr pane', async () => {
  const t = repo()
  const log = path.join(t.dir, 'calls')
  const child = spawn('node', [cli, 'run', fixture('one-step'), '--yes', '--harness', 'codex', '--host', 'herdr', '--herdr-bin', fakeHerdr], {
    cwd: t.dir, env: { ...process.env, FAKE_HERDR_LOG: log, FAKE_HERDR_STATE: 'hang' },
  })
  const exit = new Promise(resolve => child.once('exit', resolve))
  for (let n = 0; n < 200; n++) {
    if (existsSync(log) && readFileSync(log, 'utf8').includes('"prompt"')) break
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  child.kill('SIGTERM')
  assert.equal(await exit, 1)
  assert.match(readFileSync(log, 'utf8'), /"prompt".*\n\["pane","close","w9:p91"\]/)
})

test('all harnesses can run in Herdr, preserving the harness and its model flag', () => {
  for (const harness of ['claude', 'agy', 'pi', 'codex']) {
    const t = repo()
    const log = path.join(t.dir, 'calls')
    const r = t.cliRun(['run', fixture('one-step'), '--yes', '--json', '--host', 'herdr', '--harness', harness,
      '--herdr-bin', fakeHerdr, '--model', 'test-model', '--effort', 'medium'], { env: { FAKE_HERDR_LOG: log } })
    assert.equal(r.code, 0, r.stderr)
    const args = JSON.parse(readFileSync(log, 'utf8').split('\n')[1]!)
    assert.equal(args[args.indexOf('--kind') + 1], harness)
    assert.equal(args[args.indexOf(harness === 'codex' ? '-m' : '--model') + 1], 'test-model')
    assert.ok(args.includes(harness === 'pi' ? '--thinking' : harness === 'codex' ? '-c' : '--effort'))
  }
})

test('Codex defaults to headless and steps can override either host independently', () => {
  const t = repo()
  const file = path.join(t.dir, 'mixed.json')
  writeFileSync(file, JSON.stringify({ name: 'mixed', trigger: { kind: 'manual' }, blocks: [
    { kind: 'step', id: 'work', run: { kind: 'agent', role: 'example', host: 'headless' } },
    { kind: 'step', id: 'check', run: { kind: 'agent', role: 'example', host: 'herdr', harness: 'pi' } },
  ] }))
  const argv = path.join(t.dir, 'argv')
  const flags = ['--yes', '--json', '--harness', 'codex', '--codex-bin', here('./fixtures/fake-codex.mjs'), '--herdr-bin', fakeHerdr]
  for (const args of [[fixture('one-step')], [file, '--host', 'herdr'], [file, '--host', 'headless']]) {
    const r = t.cliRun(['run', ...args, ...flags], { env: { FAKE_ARGV: argv } })
    assert.equal(r.code, 0, r.stderr + r.stdout)
    const manifest = (id: string) => JSON.parse(readFileSync(path.join(t.runDir(r.stdout), id, '1/manifest.json'), 'utf8'))
    assert.equal(manifest('work').host, 'headless')
    assert.equal(manifest('work').session, 'thread-1')
    assert.deepEqual(JSON.parse(readFileSync(argv, 'utf8')), ['exec', '--json', '--skip-git-repo-check', '--yolo', '-'])
    if (args[0] === file) {
      assert.equal(manifest('check').host, 'herdr')
      assert.equal(manifest('check').harness, 'pi')
    }
  }
})
