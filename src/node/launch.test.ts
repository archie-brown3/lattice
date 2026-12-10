import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createLauncher } from './launch.ts'

const here = (p: string) => new URL(p, import.meta.url).pathname
const fakeAgent = here('./fixtures/fake-agent.mjs')

/** A temp project holding the example role and a routine whose only step asks a person, so a started run waits on the inbox. */
function project() {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'lattice-launch-')))
  mkdirSync(path.join(dir, '.lattice/roles'), { recursive: true })
  mkdirSync(path.join(dir, '.lattice/routines'), { recursive: true })
  copyFileSync(here('../../.lattice/roles/example.md'), path.join(dir, '.lattice/roles/example.md'))
  writeFileSync(path.join(dir, '.lattice/routines/h.json'), JSON.stringify({
    name: 'h', trigger: { kind: 'manual' },
    blocks: [{ kind: 'step', id: 'ask', run: { kind: 'human', who: '@a', ask: 'ship it?' }, out: ['approved'] }],
  }))
  return dir
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
const gone = async (pid: number) => { for (let i = 0; i < 200 && alive(pid); i++) await new Promise((r) => setTimeout(r, 25)); return !alive(pid) }

test('start resolves with the run id and leaves the run going', async () => {
  const dir = project()
  const launcher = createLauncher({ claudeBin: fakeAgent })
  const { run } = await launcher.start(dir, 'h.json', { harness: 'claude' })
  const runDir = path.join(dir, '.lattice/runs', run)
  assert.ok(existsSync(path.join(runDir, 'routine.json')))
  const pid = Number(readFileSync(path.join(runDir, 'pid'), 'utf8'))
  assert.ok(alive(pid), 'the run outlives start')
  assert.deepEqual(launcher.stop(dir, run), { stopped: true })
  assert.ok(await gone(pid))
})

test('stop counts what the interrupted claude session had spent', { timeout: 20_000 }, async () => {
  const dir = project()
  writeFileSync(path.join(dir, '.lattice/routines/a.json'), JSON.stringify({
    name: 'a', trigger: { kind: 'manual' },
    blocks: [{ kind: 'step', id: 'work', run: { kind: 'agent', role: 'example', budget: { usd: 0.1 } } }],
  }))
  process.env.FAKE_SCENARIO = 'sleep'
  const launcher = createLauncher({ claudeBin: here('./fixtures/fake-claude.mjs') })
  const { run } = await launcher.start(dir, 'a.json', { harness: 'claude' })
  delete process.env.FAKE_SCENARIO
  const runDir = path.join(dir, '.lattice/runs', run)
  const transcript = path.join(runDir, 'work/1/transcript.jsonl')
  for (let i = 0; i < 200 && !(existsSync(transcript) && readFileSync(transcript, 'utf8')); i++) await new Promise((r) => setTimeout(r, 25))
  const pid = Number(readFileSync(path.join(runDir, 'pid'), 'utf8'))
  assert.deepEqual(launcher.stop(dir, run), { stopped: true })
  assert.ok(await gone(pid))
  const end = JSON.parse(readFileSync(path.join(runDir, 'log.jsonl'), 'utf8').trim().split('\n').at(-1) as string).event
  assert.deepEqual([end.type, end.usd], ['end', 0.0123])
})

test('stop takes an agy and a pi session with it, since only the runner is signalled', { timeout: 30_000 }, async () => {
  // The group signal is the fallback now, so each host has to interrupt its own child through the abort signal.
  const pidFile = (dir: string) => path.join(dir, 'agent.pid')
  const cases = [
    { harness: 'agy' as const, launcher: (bin: string) => createLauncher({ agyBin: bin }), bin: here('./fixtures/fake-agy.mjs') },
    { harness: 'pi' as const, launcher: (bin: string) => createLauncher({ piBin: bin }), bin: here('./fixtures/fake-pi.mjs') },
  ]
  for (const c of cases) {
    const dir = project()
    writeFileSync(path.join(dir, '.lattice/routines/a.json'), JSON.stringify({
      name: 'a', trigger: { kind: 'manual' },
      blocks: [{ kind: 'step', id: 'work', run: { kind: 'agent', role: 'example', budget: { usd: 0.1 } } }],
    }))
    process.env.FAKE_SCENARIO = 'sleep'
    process.env.FAKE_PID = pidFile(dir)
    const launcher = c.launcher(c.bin)
    let run: string
    try { run = (await launcher.start(dir, 'a.json', { harness: c.harness })).run }
    finally { delete process.env.FAKE_SCENARIO }
    const runDir = path.join(dir, '.lattice/runs', run)
    const transcript = path.join(runDir, 'work/1/transcript.jsonl')
    for (let i = 0; i < 400 && !(existsSync(transcript) && readFileSync(transcript, 'utf8')); i++) await new Promise((r) => setTimeout(r, 25))
    const agent = Number(readFileSync(pidFile(dir), 'utf8'))
    delete process.env.FAKE_PID
    const t0 = Date.now()
    assert.deepEqual(launcher.stop(dir, run), { stopped: true })
    assert.ok(await gone(Number(readFileSync(path.join(runDir, 'pid'), 'utf8'))), `${c.harness}: the runner exited`)
    assert.ok(await gone(agent), `${c.harness}: the session went with the run`)
    // Under the CLI's 2 s stop grace: only a host that aborts its own child ends the run this promptly.
    const ms = Date.now() - t0
    assert.ok(ms < 1500, `${c.harness}: took ${ms} ms to stop`)
    const log = readFileSync(path.join(runDir, 'log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).event)
    assert.partialDeepStrictEqual(log.at(-1), { type: 'end', state: 'failed' }, `${c.harness}: the run still says it ended`)
    assert.ok(log.some((e) => e.type === 'step' && e.id === 'work' && e.state === 'cancelled'), `${c.harness}: the step ended cancelled, not killed`)
  }
})

test('start rejects with the reason when the routine does not load', async () => {
  const dir = project()
  await assert.rejects(createLauncher().start(dir, 'nope.json', { harness: 'claude' }), /nope\.json/)
})

test('stop on a dead pid reports not running', async () => {
  const dir = project()
  const dead = spawnSync('node', ['-e', '0'])
  const run = 'r1'
  mkdirSync(path.join(dir, '.lattice/runs', run), { recursive: true })
  writeFileSync(path.join(dir, '.lattice/runs', run, 'pid'), String(dead.pid))
  const launcher = createLauncher()
  assert.deepEqual(launcher.stop(dir, run), { stopped: false, reason: 'not running' })
  assert.deepEqual(launcher.stop(dir, 'no-such-run'), { stopped: false, reason: 'not running' })
  assert.deepEqual(launcher.stop(dir, '../..'), { stopped: false, reason: 'not running' })
})

test('prompt passes only graph to the agent and returns its summary', async () => {
  const dir = project()
  const argvFile = path.join(dir, 'argv.json')
  const bin = path.join(dir, 'fake-claude')
  writeFileSync(bin, `#!/usr/bin/env node
require('node:fs').writeFileSync(${JSON.stringify(argvFile)}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() }))
process.stdout.write(JSON.stringify({ type: 'result', is_error: false, result: 'Added a gate.\\nh.json', total_cost_usd: 0.12 }))
`)
  chmodSync(bin, 0o755)
  const out = await createLauncher({ claudeBin: bin }).prompt(dir, 'add a gate', 'h.json')
  assert.deepEqual(out, { ok: true, summary: 'Added a gate.', file: 'h.json', usd: 0.12 })
  const { argv, cwd } = JSON.parse(readFileSync(argvFile, 'utf8'))
  assert.equal(cwd, dir)
  const flag = (f: string) => argv[argv.indexOf(f) + 1]
  assert.ok(argv.includes('--safe-mode'))
  assert.equal(flag('--allowedTools'), `Bash(node ${here('./cli.ts')} *)`)
  assert.equal(flag('--model'), 'sonnet')
  assert.equal(flag('--max-turns'), '40')
  assert.equal(flag('--max-budget-usd'), '0.50')
  assert.equal(flag('--output-format'), 'json')
  const brief = argv[argv.indexOf('-p') + 1]
  assert.match(brief, /add a gate/)
  assert.match(brief, /\.lattice\/routines\/h\.json/)
})

test('prompt takes the file name from a path or backticks on the last line', async () => {
  const dir = project()
  const bin = path.join(dir, 'fake-claude')
  writeFileSync(bin, `#!/usr/bin/env node
process.stdout.write(JSON.stringify({ type: 'result', is_error: false, result: 'Made it.\\n\`.lattice/routines/tidy.json\`', total_cost_usd: 0.06 }))
`)
  chmodSync(bin, 0o755)
  assert.deepEqual(await createLauncher({ claudeBin: bin }).prompt(dir, 'make tidy'), { ok: true, summary: 'Made it.', file: 'tidy.json', usd: 0.06 })
})

test('the prompt brief makes a whole routine a new file, and gives every agent step and loop a ceiling', async () => {
  const dir = project()
  const argvFile = path.join(dir, 'argv.json')
  const bin = path.join(dir, 'fake-claude')
  writeFileSync(bin, `#!/usr/bin/env node
require('node:fs').writeFileSync(${JSON.stringify(argvFile)}, JSON.stringify({ argv: process.argv.slice(2) }))
process.stdout.write(JSON.stringify({ type: 'result', is_error: false, result: 'ok\\nx.json', total_cost_usd: 0 }))
`)
  chmodSync(bin, 0o755)
  await createLauncher({ claudeBin: bin }).prompt(dir, 'a loop that fixes tests', 'h.json')
  const { argv } = JSON.parse(readFileSync(argvFile, 'utf8'))
  const brief: string = argv[argv.indexOf('-p') + 1]
  assert.match(brief, /whole routine[^.]*new file/i)
  assert.match(brief, /never overwrit[^.]*h\.json|never overwrit[^.]*open/i)
  assert.match(brief, /usd 0\.10/)
  assert.match(brief, /turns 6/)
  assert.match(brief, /minutes 5/)
  assert.match(brief, /limits\.iterations/)
  assert.match(brief, /limits\.usd/)
  assert.ok(brief.length < 1400, `brief stays short (${brief.length})`)
})

test('the prompt brief names the roles the project has, so the agent uses one', async () => {
  const dir = project()
  writeFileSync(path.join(dir, '.lattice/roles/writer.md'), 'write\n')
  writeFileSync(path.join(dir, '.lattice/roles/notes.txt'), 'not a role\n')
  const argvFile = path.join(dir, 'argv.json')
  const bin = path.join(dir, 'fake-claude')
  writeFileSync(bin, `#!/usr/bin/env node
require('node:fs').writeFileSync(${JSON.stringify(argvFile)}, JSON.stringify({ argv: process.argv.slice(2) }))
process.stdout.write(JSON.stringify({ type: 'result', is_error: false, result: 'ok\\nx.json', total_cost_usd: 0 }))
`)
  chmodSync(bin, 0o755)
  await createLauncher({ claudeBin: bin }).prompt(dir, 'make tidy')
  const { argv } = JSON.parse(readFileSync(argvFile, 'utf8'))
  const brief: string = argv[argv.indexOf('-p') + 1]
  assert.match(brief, /role[^.:]*: example, writer\./)
})

test('start forwards the harness, model and effort to graph run', async () => {
  const dir = project()
  writeFileSync(path.join(dir, '.lattice/routines/a.json'), JSON.stringify({
    name: 'a', trigger: { kind: 'manual' },
    blocks: [{ kind: 'step', id: 'work', run: { kind: 'agent', role: 'example', prompt: 'hi', budget: { usd: 0.05 } }, out: ['done'] }],
  }))
  const pi = here('./fixtures/fake-pi-agent.mjs')
  chmodSync(pi, 0o755)
  const argvFile = path.join(dir, 'argv.json')
  const old = { argv: process.env.FAKE_ARGV, scenario: process.env.FAKE_SCENARIO, path: process.env.PATH }
  process.env.FAKE_ARGV = argvFile
  process.env.FAKE_SCENARIO = 'success'
  // A real `pi` must never be reachable: PATH holds only node, so a missing --pi-bin fails instead of running pi.
  const binDir = path.join(dir, 'bin')
  mkdirSync(binDir)
  symlinkSync(process.execPath, path.join(binDir, 'node'))
  process.env.PATH = binDir
  try {
    const { run } = await createLauncher({ piBin: pi }).start(dir, 'a.json', { harness: 'pi', model: 'openai/gpt-5.4', effort: 'high' })
    const log = path.join(dir, '.lattice/runs', run, 'log.jsonl')
    for (let i = 0; i < 400 && !(existsSync(log) && readFileSync(log, 'utf8').includes('"type":"end"')); i++) await new Promise((r) => setTimeout(r, 25))
    const argv = JSON.parse(readFileSync(argvFile, 'utf8')) as string[]
    assert.equal(argv[argv.indexOf('--model') + 1], 'openai/gpt-5.4')
    assert.equal(argv[argv.indexOf('--thinking') + 1], 'high')
    const manifest = JSON.parse(readFileSync(path.join(dir, '.lattice/runs', run, 'work/1/manifest.json'), 'utf8'))
    assert.equal(manifest.harness, 'pi')
    assert.equal(manifest.model, 'openai/gpt-5.4')
    assert.equal(manifest.effort, 'high')
  } finally {
    if (old.argv === undefined) delete process.env.FAKE_ARGV; else process.env.FAKE_ARGV = old.argv
    if (old.scenario === undefined) delete process.env.FAKE_SCENARIO; else process.env.FAKE_SCENARIO = old.scenario
    process.env.PATH = old.path
  }
})

test('prompt keeps the last 20 lines of a failure, so a whole startup error can be copied', async () => {
  const dir = project()
  const bin = path.join(dir, 'fake-claude')
  writeFileSync(bin, `#!/usr/bin/env node
for (let i = 1; i <= 25; i++) process.stderr.write('error-line-' + String(i).padStart(2, '0') + '\\n')
`)
  chmodSync(bin, 0o755)
  const out = await createLauncher({ claudeBin: bin }).prompt(dir, 'x')
  assert.equal(out.ok, false)
  const lines = out.summary.split('\n')
  assert.equal(lines.length, 20)
  assert.equal(lines[0], 'error-line-06')
  assert.equal(lines.at(-1), 'error-line-25')
})
