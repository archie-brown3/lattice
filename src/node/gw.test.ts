import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { readLog } from './run-folder.ts'

const here = (p: string) => new URL(p, import.meta.url).pathname
const gw = here('./gw.ts')
const fakeAgent = here('./fixtures/fake-agent.mjs')
const fixture = (name: string) => here(`./fixtures/${name}.ts`)

/** A temp repo with the example role, and `gw` run inside it as a real process. */
function repo() {
  const dir = mkdtempSync(path.join(tmpdir(), 'gw-cli-'))
  mkdirSync(path.join(dir, '.gw/roles'), { recursive: true })
  copyFileSync(here('../../.gw/roles/example.md'), path.join(dir, '.gw/roles/example.md'))
  const gwRun = (args: string[], over: { input?: string; env?: Record<string, string> } = {}) => {
    const r = spawnSync('node', [gw, ...args], { cwd: dir, encoding: 'utf8', input: over.input ?? '', env: { ...process.env, FAKE_SCENARIO: 'success', ...over.env } })
    return { code: r.status, stdout: r.stdout, stderr: r.stderr }
  }
  const runDir = (stdout: string) => JSON.parse(stdout).dir as string
  return { dir, gwRun, runDir }
}
const withFake = ['--claude-bin', fakeAgent]

test('gw run with the fake exits 0 and writes a run folder', () => {
  const t = repo()
  const r = t.gwRun(['run', fixture('one-step'), '--yes', '--json', ...withFake])
  assert.equal(r.code, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.equal(out.state, 'done')
  assert.equal(out.ceiling.usd, null)
  assert.ok(out.dir.startsWith(path.join(realpathSync(t.dir), '.gw/runs')))
  assert.ok(existsSync(path.join(out.dir, 'routine.json')))
  assert.ok(existsSync(path.join(out.dir, 'work/1/manifest.json')))
  const log = readLog(out.dir).map((l) => l.event)
  assert.deepEqual(log[0], { type: 'step', id: 'work', state: 'running' })
  assert.ok(log.some((e) => e.type === 'attempt'))
  assert.deepEqual(log.at(-1), { type: 'end', state: 'done' })
})

test('a loop that hits its limit exits 2 and logs it', () => {
  const t = repo()
  const r = t.gwRun(['run', fixture('limit-loop'), '--json', ...withFake], { env: { FAKE_RESULT: JSON.stringify({ status: 'done', summary: 'no', outputs: { done: false } }) } })
  assert.equal(r.code, 2, r.stderr)
  assert.equal(JSON.parse(r.stdout).state, 'limit')
  const log = readLog(t.runDir(r.stdout)).map((l) => l.event)
  const exit = log.filter((e) => e.type === 'exit').at(-1)
  assert.equal(exit?.type === 'exit' && exit.state, 'limit')
  assert.equal(exit?.type === 'exit' && exit.at, 'loop')
  assert.deepEqual(log.at(-1), { type: 'end', state: 'limit' })
})

test('the cost prompt shows before a run over the threshold, and declining exits 1 with no run', () => {
  const t = repo()
  const r = t.gwRun(['run', fixture('one-step'), ...withFake], { input: 'n\n' })
  assert.equal(r.code, 1)
  assert.match(r.stderr, /cost ceiling/i)
  assert.match(r.stderr, /unbounded/)
  assert.ok(!existsSync(path.join(t.dir, '.gw/runs')))
  // Answering y runs it.
  assert.equal(t.gwRun(['run', fixture('one-step'), ...withFake], { input: 'y\n' }).code, 0)
  // A closed stdin is a no.
  assert.equal(t.gwRun(['run', fixture('one-step'), ...withFake]).code, 1)
})

test('a bounded run under the threshold does not ask', () => {
  const t = repo()
  const r = t.gwRun(['run', fixture('limit-loop'), ...withFake])
  assert.doesNotMatch(r.stderr, /cost ceiling/i)
  assert.match(r.stdout, /http:\/\/localhost:5173\/\?run=/)
  assert.match(r.stdout, /\.gw\/runs\//)
})

const bad = (t: ReturnType<typeof repo>) => {
  const file = path.join(t.dir, 'bad.ts')
  writeFileSync(file, `export default { name: 'bad', trigger: { kind: 'manual' }, blocks: [{ kind: 'loop', id: 'l', body: [], until: { kind: 'iterations', n: 1 }, limits: { iterations: 0 } }] }\n`)
  return file
}

test('a validation error exits 1 for validate and run, and run creates nothing', () => {
  const t = repo()
  const file = bad(t)
  const v = t.gwRun(['validate', file])
  assert.equal(v.code, 1)
  assert.match(v.stdout, /loop-limit/)
  const r = t.gwRun(['run', file, '--yes', ...withFake])
  assert.equal(r.code, 1)
  assert.ok(!existsSync(path.join(t.dir, '.gw/runs')))
  assert.equal(t.gwRun(['validate', fixture('limit-loop')]).code, 0)
})

test('validate --json prints the issues as JSON', () => {
  const t = repo()
  const r = t.gwRun(['validate', bad(t), '--json'])
  assert.equal(r.code, 1)
  const out = JSON.parse(r.stdout)
  assert.equal(out.ok, false)
  assert.equal(out.issues[0].rule, 'loop-limit')
  assert.equal(JSON.parse(t.gwRun(['validate', fixture('limit-loop'), '--json']).stdout).ok, true)
})

test('bad usage and an unloadable routine exit 1 without a stack trace', () => {
  const t = repo()
  for (const args of [[], ['frobnicate'], ['run'], ['validate', '/no/such/file.ts'], ['run', fixture('one-step'), '--nope']]) {
    const r = t.gwRun(args)
    assert.equal(r.code, 1, args.join(' '))
    assert.doesNotMatch(r.stderr, /\n\s+at /)
  }
})

test('a human step asks through stdin', () => {
  const t = repo()
  const file = path.join(t.dir, 'human.ts')
  writeFileSync(file, `export default { name: 'h', trigger: { kind: 'manual' }, blocks: [{ kind: 'step', id: 'ask', run: { kind: 'human', who: '@a', ask: 'ship it?' }, out: ['approved'] }] }\n`)
  const r = t.gwRun(['run', file, '--json'], { input: 'y\n' })
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stderr, /ship it\?/)
  assert.equal(JSON.parse(r.stdout).state, 'done')
})

// ── Phase 2 Task F + agy harness + JSON routine loading ───────────

test('an unanswered escalation ends the run paused with exit 4', () => {
  const t = repo()
  const esc = JSON.stringify({ status: 'escalate', summary: 'need answer', escalate: { reason: 'which db?' } })
  const r = t.gwRun(['run', fixture('guardrails-escalate'), '--json', ...withFake], { env: { FAKE_RESULT: esc } })
  assert.equal(r.code, 4, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.equal(out.state, 'paused')
  assert.deepEqual(out.paused, { at: 'work', reason: 'which db?' })
  const log = readLog(out.dir).map((l) => l.event)
  assert.deepEqual(log.at(-1), { type: 'end', state: 'paused' })
})

test('answering y with a note continues and logs the answer', () => {
  const t = repo()
  const esc = JSON.stringify({ status: 'escalate', summary: 'need answer', escalate: { reason: 'which db?' } })
  const r = t.gwRun(['run', fixture('guardrails-escalate'), '--json', ...withFake], { input: 'y use sqlite\n', env: { FAKE_RESULT: esc } })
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
  const r = t.gwRun(['run', fixture('guardrails-pin'), '--json', ...withFake], { input: 'n\n', env: { FAKE_TOUCH: pinnedFile } })
  assert.equal(r.code, 1, r.stderr)
  const log = readLog(t.runDir(r.stdout)).map((l) => l.event)
  assert.ok(log.some((e) => e.type === 'pin-changed'))
  assert.deepEqual(log.at(-1), { type: 'end', state: 'failed' })
})

test('gw validate reports a missing role skill', () => {
  const t = repo()
  writeFileSync(path.join(t.dir, '.gw/roles/broken.md'), '---\nskills: [nope]\n---\nRules.\n')
  const file = path.join(t.dir, 'broken.json')
  writeFileSync(file, JSON.stringify({
    name: 'broken', trigger: { kind: 'manual' },
    blocks: [{ kind: 'step', id: 's', run: { kind: 'agent', role: 'broken', budget: { usd: 0.1 } } }],
  }))
  const r = t.gwRun(['validate', file, '--json'])
  assert.equal(r.code, 1)
  const out = JSON.parse(r.stdout)
  assert.equal(out.ok, false)
  assert.ok(out.issues.some((i: { rule: string }) => i.rule === 'role-missing'))
})

test('gw run supports plain JSON routines and --harness agy', () => {
  const t = repo()
  const fakeAgyAgent = here('./fixtures/fake-agy-agent.mjs')
  const file = path.join(t.dir, 'plain.json')
  writeFileSync(file, JSON.stringify({
    name: 'plain', trigger: { kind: 'manual' },
    blocks: [{ kind: 'step', id: 'work', out: ['done'], run: { kind: 'agent', role: 'example', prompt: 'hi', budget: { usd: 0.1 } } }],
  }))
  const r = t.gwRun(['run', file, '--json', '--harness', 'agy', '--agy-bin', fakeAgyAgent])
  assert.equal(r.code, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.equal(out.state, 'done')
  assert.equal(out.harness, 'agy')
})

// ── App Shell Task C: --inbox, the pid file, stopping ─────────────

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until<T>(fn: () => T | undefined | false, ms = 15_000): Promise<T> {
  for (const end = Date.now() + ms; Date.now() < end; await wait(25)) { const v = fn(); if (v) return v }
  throw new Error('timed out waiting')
}

/** `gw run --inbox` as a live process the test can talk to through the run folder. `detached` makes it a process group leader, as the app's launcher does. */
function inboxRun(t: ReturnType<typeof repo>, file: string, env: Record<string, string> = {}, detached = false) {
  const child = spawn('node', [gw, 'run', file, '--yes', '--json', '--inbox', ...withFake], {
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
  await r.ready()
  const q = await until(() => r.lines('questions.jsonl')[0])
  assert.deepEqual({ ...q, text: undefined }, { id: 'q1', kind: 'approve', at: 'run', text: undefined })
  assert.match(q.text, /ship it\?/)
  r.reply({ id: 'q1', kind: 'approve', approved: true })
  assert.equal(await r.exited, 0)
  const out = JSON.parse(r.out().trim().split('\n').at(-1) as string)
  assert.equal(out.state, 'done')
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
  assert.deepEqual(log.at(-1), { type: 'end', state: 'failed' })
  // Its session process went with it.
  await until(() => { try { process.kill(agent, 0); return false } catch { return true } })
})

test('without --inbox nothing changes', () => {
  const t = repo()
  const r = t.gwRun(['run', fixture('limit-loop'), '--json', ...withFake])
  assert.equal(r.stdout.trim().split('\n').length, 1)
  const dir = t.runDir(r.stdout)
  assert.ok(!existsSync(path.join(dir, 'pid')) && !existsSync(path.join(dir, 'questions.jsonl')))
})
