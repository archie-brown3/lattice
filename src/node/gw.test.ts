import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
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
