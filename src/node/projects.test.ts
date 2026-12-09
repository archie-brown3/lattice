import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Routine } from '../core/model.ts'
import type { RunEvent } from '../core/run.ts'
import { createRun } from './run-folder.ts'
import {
  addExample, addProject, attempt, blockRuns, configDir, listProjects, listRoutines, listRuns, normalizeGitRemote, projectPath, questions, readRoutine, removeProject,
} from './projects.ts'

const tmp = (what: string) => fs.mkdtempSync(path.join(os.tmpdir(), `lattice-projects-${what}-`))
const folder = (name: string) => { const d = path.join(tmp('folder'), name); fs.mkdirSync(d); return d }
const routine: Routine = {
  name: 'tidy',
  trigger: { kind: 'manual' },
  blocks: [{ kind: 'step', id: 'work', run: { kind: 'command', command: 'true' } }],
}
const write = (project: string, rel: string, text: string) => {
  const file = path.join(project, '.lattice', rel)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}
const runIn = (project: string, events: RunEvent[] = []) => {
  const r = createRun(path.join(project, '.lattice', 'runs'), routine)
  for (const e of events) r.append(e)
  return r
}
const lines = (file: string, items: object[]) => fs.writeFileSync(file, items.map((i) => JSON.stringify(i) + '\n').join(''))

test('adding a folder registers it and creates .lattice', () => {
  const cfg = tmp('cfg')
  const dir = folder('notes')
  const p = addProject(dir, cfg)
  assert.equal(listProjects(cfg).length, 1)
  assert.deepEqual(listProjects(cfg)[0], { id: 'notes', name: 'notes', path: dir, missing: false, git: false })
  assert.deepEqual(p, listProjects(cfg)[0])
  for (const d of ['routines', 'roles', 'runs']) assert.ok(fs.existsSync(path.join(dir, '.lattice', d)))
  fs.mkdirSync(path.join(dir, '.git'))
  assert.equal(listProjects(cfg)[0]!.git, true)
})

test('adding refuses a folder that does not exist', () => {
  assert.throws(() => addProject(path.join(tmp('x'), 'nope'), tmp('cfg')), /does not exist/)
})

test('shared roles copy into a new project, never over its own', () => {
  const cfg = tmp('cfg')
  fs.mkdirSync(path.join(cfg, 'roles'))
  fs.writeFileSync(path.join(cfg, 'roles', 'a.md'), 'from config')
  const dir = folder('p')
  write(dir, 'roles/b.md', 'mine')
  fs.writeFileSync(path.join(cfg, 'roles', 'b.md'), 'from config')
  addProject(dir, cfg)
  assert.equal(fs.readFileSync(path.join(dir, '.lattice/roles/a.md'), 'utf8'), 'from config')
  assert.equal(fs.readFileSync(path.join(dir, '.lattice/roles/b.md'), 'utf8'), 'mine')
})

test('a folder with no roles is seeded with the starter roles', () => {
  const dir = folder('fresh')
  addProject(dir, tmp('cfg'))
  assert.deepEqual(fs.readdirSync(path.join(dir, '.lattice/roles')).sort(), ['builder.md', 'judge.md', 'writer.md'])
})

test('a folder with its own roles gets no starter roles', () => {
  const dir = folder('own')
  write(dir, 'roles/builder.md', 'mine')
  addProject(dir, tmp('cfg'))
  assert.deepEqual(fs.readdirSync(path.join(dir, '.lattice/roles')), ['builder.md'])
  assert.equal(fs.readFileSync(path.join(dir, '.lattice/roles/builder.md'), 'utf8'), 'mine')
})

test('a shared role wins over the starter role of the same name', () => {
  const cfg = tmp('cfg')
  fs.mkdirSync(path.join(cfg, 'roles'))
  fs.writeFileSync(path.join(cfg, 'roles', 'builder.md'), 'from config')
  const dir = folder('shared')
  addProject(dir, cfg)
  assert.equal(fs.readFileSync(path.join(dir, '.lattice/roles/builder.md'), 'utf8'), 'from config')
  assert.ok(fs.existsSync(path.join(dir, '.lattice/roles/writer.md')))
})

test('ids are unique and adding twice returns the same project', () => {
  const cfg = tmp('cfg')
  const a = folder('Notes')
  const b = folder('Notes')
  const first = addProject(a, cfg)
  const second = addProject(b, cfg)
  assert.equal(first.id, 'notes')
  assert.equal(second.id, 'notes-2')
  assert.deepEqual(addProject(a, cfg), first)
  assert.equal(listProjects(cfg).length, 2)
  assert.equal(projectPath('notes-2', cfg), b)
  assert.equal(projectPath('nope', cfg), undefined)
  removeProject('notes', cfg)
  assert.deepEqual(listProjects(cfg).map((p) => p.id), ['notes-2'])
  assert.ok(fs.existsSync(a), 'removing unregisters only')
})

test('configDir honours LATTICE_CONFIG_DIR', () => {
  const was = process.env.LATTICE_CONFIG_DIR
  process.env.LATTICE_CONFIG_DIR = '/somewhere'
  try { assert.equal(configDir(), '/somewhere') } finally {
    if (was === undefined) delete process.env.LATTICE_CONFIG_DIR; else process.env.LATTICE_CONFIG_DIR = was
  }
})

test('a missing project folder lists as missing', () => {
  const cfg = tmp('cfg')
  const dir = folder('gone')
  addProject(dir, cfg)
  fs.rmSync(dir, { recursive: true })
  assert.equal(listProjects(cfg)[0]!.missing, true)
  assert.deepEqual(listRoutines(dir), [])
  assert.deepEqual(listRuns(dir), [])
})

test('routines list json as editable and ts as read-only', async () => {
  const dir = folder('p')
  write(dir, 'routines/tidy.json', JSON.stringify(routine))
  write(dir, 'routines/hand.ts', `export default ${JSON.stringify({ ...routine, name: 'hand' })}`)
  write(dir, 'routines/notes.txt', 'ignored')
  const list = listRoutines(dir)
  assert.deepEqual(list.map((r) => [r.file, r.name, r.editable]), [['hand.ts', 'hand', false], ['tidy.json', 'tidy', true]])
  const detail = await readRoutine(dir, 'hand.ts')
  assert.equal(detail.routine?.name, 'hand')
  assert.equal(detail.editable, false)
  assert.deepEqual(detail.ceiling, { usd: 0, unbounded: [] })
})

test('a broken routine lists with its error', async () => {
  const dir = folder('p')
  write(dir, 'routines/bad.json', 'not json')
  write(dir, 'routines/shape.json', JSON.stringify({ name: 'x' }))
  const [bad, shape] = listRoutines(dir)
  assert.match(bad!.loadError!, /JSON/)
  assert.equal(bad!.errors, 1)
  assert.equal(bad!.name, 'bad')
  assert.ok(shape!.errors > 0, 'a shape error counts')
  const detail = await readRoutine(dir, 'bad.json')
  assert.equal(detail.routine, undefined)
  assert.match(detail.loadError!, /JSON/)
  await assert.rejects(readRoutine(dir, '../x.json'), /not a safe/)
})

test('a routine with a missing role reports it', async () => {
  const dir = folder('p')
  write(dir, 'routines/r.json', JSON.stringify({ ...routine, blocks: [{ kind: 'step', id: 's', run: { kind: 'agent', role: 'ghost-role-xyz' } }] }))
  const detail = await readRoutine(dir, 'r.json')
  assert.ok(detail.issues.some((i) => i.rule === 'role-missing'))
  assert.equal(detail.errors, detail.issues.filter((i) => i.level === 'error').length)
})

test('a run summary carries the last failure, but only on a run that ended failed', () => {
  const dir = folder('p')
  const failure = { code: 'harness-auth' as const, source: 'inner-harness' as const, summary: 'Authentication failed for claude', rawError: 'Not logged in', hint: 'Sign in.' }
  const failed = runIn(dir, [
    { type: 'exit', at: 'work', state: 'failed', reason: 'first', failure: { ...failure, code: 'harness-crash', summary: 'first try' } },
    { type: 'exit', at: 'work', state: 'failed', reason: 'second', failure },
    { type: 'end', state: 'failed' },
  ])
  // A block can exit failed inside a run that still ends done (a tolerated map item, a race, a branch).
  const tolerated = runIn(dir, [
    { type: 'exit', at: 'work', state: 'failed', reason: 'tolerated', failure },
    { type: 'end', state: 'done' },
  ])
  const plain = runIn(dir, [{ type: 'end', state: 'done' }])
  const byId = Object.fromEntries(listRuns(dir).map((r) => [r.id, r]))
  assert.deepEqual(byId[failed.id]!.failure, failure)
  assert.equal(byId[tolerated.id]!.failure, undefined, 'a green run shows no failure banner')
  assert.equal(byId[plain.id]!.failure, undefined)
})

test('runs report status from end, pid or neither', () => {
  const dir = folder('p')
  const done = runIn(dir, [{ type: 'end', state: 'done' }])
  const running = runIn(dir, [{ type: 'step', id: 'work', state: 'running' }])
  fs.writeFileSync(path.join(running.dir, 'pid'), String(process.pid))
  const dead = runIn(dir, [{ type: 'step', id: 'work', state: 'running' }])
  fs.writeFileSync(path.join(dead.dir, 'pid'), '999999')
  const nopid = runIn(dir)
  const byId = Object.fromEntries(listRuns(dir).map((r) => [r.id, r]))
  assert.equal(byId[done.id]!.status, 'done')
  assert.equal(byId[running.id]!.status, 'running')
  assert.equal(byId[dead.id]!.status, 'stopped')
  assert.equal(byId[nopid.id]!.status, 'stopped')
  assert.equal(byId[done.id]!.routine, 'tidy')
  assert.ok(byId[done.id]!.ended)
})

test('a run with no end and a dead pid lists as stopped', () => {
  const dir = folder('p')
  const r = runIn(dir, [{ type: 'step', id: 'work', state: 'running' }])
  fs.writeFileSync(path.join(r.dir, 'pid'), '999999')
  fs.writeFileSync(path.join(r.dir, 'questions.jsonl'), JSON.stringify({ id: 'q1', kind: 'approve', at: 'g', text: 'ok?' }) + '\n')
  assert.equal(listRuns(dir)[0]!.status, 'stopped')
})

test('a live run with a question waiting is waiting-on-you', () => {
  const dir = folder('p')
  const r = runIn(dir)
  fs.writeFileSync(path.join(r.dir, 'pid'), String(process.pid))
  lines(path.join(r.dir, 'questions.jsonl'), [{ id: 'q1', kind: 'approve', at: 'g', text: 'ok?' }])
  assert.equal(listRuns(dir)[0]!.status, 'waiting-on-you')
  assert.equal(listRuns(dir)[0]!.questions, 1)
})

test('run cost sums the attempts, and runs list newest first', () => {
  const dir = folder('p')
  const first = runIn(dir, [])
  const attemptEv = (n: number, usd: number): RunEvent => ({ type: 'attempt', step: 'work', attempt: { n, usd, dir: `work/${n}`, ended: 'success' } })
  const second = runIn(dir, [attemptEv(1, 0.1), attemptEv(2, 0.05)])
  const list = listRuns(dir)
  assert.deepEqual(list.map((r) => r.id), [second.id, first.id].sort().reverse())
  assert.equal(list.find((r) => r.id === second.id)!.usd, 0.15)
  assert.ok(!Number.isNaN(Date.parse(list[0]!.started)))
})

test('a finished run costs what its end event says, judges included', () => {
  const dir = folder('p')
  const attemptEv: RunEvent = { type: 'attempt', step: 'work', attempt: { n: 1, usd: 0.01, dir: 'work/1', ended: 'success' } }
  const r = runIn(dir, [attemptEv, { type: 'end', state: 'failed', usd: 1.74 }])
  assert.equal(listRuns(dir).find((x) => x.id === r.id)!.usd, 1.74)
})

test('questions are those not yet answered', () => {
  const dir = folder('p')
  const r = runIn(dir)
  assert.deepEqual(questions(dir, r.id), [])
  lines(path.join(r.dir, 'questions.jsonl'), [
    { id: 'q1', kind: 'approve', at: 'g', text: 'ok?' },
    { id: 'q2', kind: 'escalation', at: 's', reason: 'stuck', to: { person: 'archie' } },
  ])
  assert.equal(questions(dir, r.id).length, 2)
  lines(path.join(r.dir, 'answers.jsonl'), [{ id: 'q1', kind: 'approve', approved: true }])
  assert.deepEqual(questions(dir, r.id).map((q) => q.id), ['q2'])
  assert.throws(() => questions(dir, '../x'), /not a safe/)
})

test('attempt reads manifest and result when present', () => {
  const dir = folder('p')
  const r = runIn(dir)
  const d = r.attemptDir('work', 1)
  fs.writeFileSync(path.join(d, 'manifest.json'), JSON.stringify({ model: 'haiku' }))
  fs.writeFileSync(path.join(d, 'result.json'), JSON.stringify({ status: 'done', summary: 's' }))
  assert.deepEqual(attempt(dir, r.id, 'work', 1), {
    step: 'work', n: 1, manifest: { model: 'haiku' }, result: { status: 'done', summary: 's' }, transcriptPath: path.join(d, 'transcript.jsonl'),
  })
  r.attemptDir('work', 2)
  const bare = attempt(dir, r.id, 'work', 2)
  assert.equal(bare.manifest, undefined)
  assert.equal(bare.result, undefined)
  assert.throws(() => attempt(dir, r.id, '..', 1), /not a safe/)
})

test('a json routine that is not a plain object lists and reads as a load error', async () => {
  const dir = folder('p')
  for (const [name, raw] of [['null.json', 'null'], ['arr.json', '[]'], ['num.json', '3']] as const) {
    write(dir, `routines/${name}`, raw)
  }
  const list = listRoutines(dir)
  assert.equal(list.length, 3)
  for (const r of list) {
    assert.equal(r.loadError, 'not a routine: expected a JSON object')
    assert.equal(r.errors, 1)
  }
  for (const name of ['null.json', 'arr.json', 'num.json']) {
    const detail = await readRoutine(dir, name)
    assert.equal(detail.routine, undefined)
    assert.equal(detail.loadError, 'not a routine: expected a JSON object')
    assert.equal(detail.errors, 1)
  }
})

test('an empty, torn, zero or negative pid file reads as stopped', () => {
  const dir = folder('p')
  const ids = ['', '   \n', '0', '-1', String(-process.pid), '12x', '12.5'].map((raw) => {
    const r = runIn(dir, [{ type: 'step', id: 'work', state: 'running' }])
    fs.writeFileSync(path.join(r.dir, 'pid'), raw)
    return r.id
  })
  const byId = Object.fromEntries(listRuns(dir).map((r) => [r.id, r.status]))
  for (const id of ids) assert.equal(byId[id], 'stopped')
})

test('readRoutine refuses files that are not .json or .ts without importing them', async () => {
  const dir = folder('p')
  const marker = path.join(dir, 'imported')
  write(dir, 'routines/notes.txt', 'hello')
  write(dir, 'routines/side.mjs', `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(marker)}, '1'); export default {}\n`)
  await assert.rejects(readRoutine(dir, 'notes.txt'), /is not a routine file/)
  await assert.rejects(readRoutine(dir, 'side.mjs'), /is not a routine file/)
  assert.equal(fs.existsSync(marker), false)
})

test('a registry without a projects array reads as empty, while invalid JSON throws', () => {
  const cfg = tmp('cfg')
  fs.writeFileSync(path.join(cfg, 'projects.json'), '{}')
  assert.deepEqual(listProjects(cfg), [])
  const dir = folder('notes')
  assert.equal(addProject(dir, cfg).id, 'notes')
  fs.writeFileSync(path.join(cfg, 'projects.json'), '{not json')
  assert.throws(() => listProjects(cfg), /JSON/)
  assert.throws(() => addProject(dir, cfg), /JSON/)
})

test('the example project copies the starter into the config folder once, and registers it', () => {
  const cfg = tmp('cfg')
  const p = addExample(cfg)
  assert.equal(p.path, path.join(cfg, 'example'))
  assert.equal(p.name, 'example')
  assert.ok(fs.existsSync(path.join(p.path, '.lattice', 'routines', 'fix-the-tests.json')))
  assert.ok(fs.existsSync(path.join(p.path, 'src', 'slugify.js')))
  assert.ok(!fs.existsSync(path.join(p.path, '.lattice', 'runs', 'x')))
  fs.writeFileSync(path.join(p.path, 'mine.txt'), 'kept')
  const again = addExample(cfg)
  assert.equal(again.id, p.id)
  assert.equal(fs.readFileSync(path.join(p.path, 'mine.txt'), 'utf8'), 'kept', 'a second add never overwrites the copy')
  assert.equal(listProjects(cfg).length, 1)
})

// ── Phase 6 Task F: callees in the app ────────────────────────────

const agent = (id: string, usd: number, extra: object = {}) => ({ kind: 'step', id, run: { kind: 'agent', role: 'example', budget: { usd, turns: 2 } }, ...extra })

test('readRoutine counts a callee in the ceiling and reports a missing one', async () => {
  const dir = folder('p')
  write(dir, 'roles/example.md', '---\nname: example\nskills: []\nhooks: []\n---\nrules\n')
  write(dir, 'routines/kid.json', JSON.stringify({ ...routine, name: 'kid', inputs: ['t'], blocks: [agent('k', 0.2, { in: ['t'] })] }))
  write(dir, 'routines/dad.json', JSON.stringify({ ...routine, name: 'dad', blocks: [agent('d', 0.1, { out: ['x'] }), { kind: 'call', id: 'c', routine: '.lattice/routines/kid.json', with: { t: 'd.x' } }] }))
  const ok = await readRoutine(dir, 'dad.json')
  assert.equal(ok.errors, 0, JSON.stringify(ok.issues))
  assert.ok(Math.abs(ok.ceiling!.usd! - 0.3) < 1e-9, `got ${ok.ceiling?.usd}`)

  write(dir, 'routines/lost.json', JSON.stringify({ ...routine, name: 'lost', blocks: [{ kind: 'call', id: 'c', routine: '.lattice/routines/ghost.json' }] }))
  const lost = await readRoutine(dir, 'lost.json')
  assert.ok(lost.issues.some((i) => i.rule === 'call-missing'))
  assert.equal(lost.errors, lost.issues.filter((i) => i.level === 'error').length)
  assert.equal(lost.ceiling, undefined)
})

test('listRuns hides a child run, which its parent links to', () => {
  const dir = folder('p')
  const parent = runIn(dir, [{ type: 'end', state: 'done' }])
  const child = runIn(dir, [{ type: 'end', state: 'done' }])
  fs.writeFileSync(path.join(child.dir, 'parent.json'), JSON.stringify({ run: parent.id, at: 'c' }))
  assert.deepEqual(listRuns(dir).map((r) => r.id), [parent.id])
})

test('a run stopped from the app summarises as stopped and keeps its spend', () => {
  const dir = folder('p')
  const attemptEv: RunEvent = { type: 'attempt', step: 'work', attempt: { n: 1, usd: 0.07, dir: 'work/1', ended: 'success' } }
  const r = runIn(dir, [attemptEv, { type: 'exit', at: 'tidy', state: 'failed', reason: 'stopped from the app' }, { type: 'end', state: 'failed', usd: 0.07 }])
  const got = listRuns(dir).find((x) => x.id === r.id)!
  assert.equal(got.status, 'stopped')
  assert.equal(got.usd, 0.07)
})

test('an ended run asks nothing, even with a question left unanswered', () => {
  const dir = folder('p')
  const r = runIn(dir, [{ type: 'exit', at: 'x', state: 'failed', reason: 'stopped from the app' }, { type: 'end', state: 'failed', usd: 0.01 }])
  lines(path.join(r.dir, 'questions.jsonl'), [{ id: 'q1', kind: 'approve', at: 'g', text: 'ok?' }])
  const s = listRuns(dir).find((x) => x.id === r.id)!
  assert.equal(s.status, 'stopped')
  assert.equal(s.questions, 0)
})

test('a run stopped by answering stop to an escalation lists as stopped', () => {
  const dir = folder('p')
  const r = runIn(dir, [
    { type: 'answer', at: 'ask', answer: { decision: 'stop', by: 'you' } },
    { type: 'exit', at: 'ask', state: 'failed', reason: 'you stopped the run' },
    { type: 'end', state: 'failed', usd: 0.01 },
  ])
  assert.equal(listRuns(dir).find((x) => x.id === r.id)!.status, 'stopped')
})

test('normalizeGitRemote normalizes HTTPS and SSH GitHub URLs identically', () => {
  assert.equal(normalizeGitRemote('https://github.com/archie-brown3/duet.git'), 'github.com/archie-brown3/duet')
  assert.equal(normalizeGitRemote('git@github.com:archie-brown3/duet.git'), 'github.com/archie-brown3/duet')
  assert.equal(normalizeGitRemote('ssh://git@github.com/Archie-Brown3/Duet/'), 'github.com/archie-brown3/duet')
  assert.equal(normalizeGitRemote(''), undefined)
})

test('listProjects includes gitInfo (remote, branch, head, dirty) for git repos and omits it for plain folders', () => {
  const cfg = tmp('git-cfg')
  const plain = folder('plain')
  addProject(plain, cfg)
  const repo = folder('repo')
  execFileSync('git', ['init', '-b', 'main'], { cwd: repo })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo })
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/archie-brown3/duet.git'], { cwd: repo })
  fs.writeFileSync(path.join(repo, 'README.md'), 'hi\n')
  execFileSync('git', ['add', 'README.md'], { cwd: repo })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repo })
  addProject(repo, cfg)

  const list = listProjects(cfg)
  const plainSummary = list.find((p) => p.name === 'plain')!
  assert.equal(plainSummary.git, false)
  assert.equal(plainSummary.gitInfo, undefined)

  const repoSummary = list.find((p) => p.name === 'repo')!
  assert.equal(repoSummary.git, true)
  assert.equal(repoSummary.gitInfo?.remote, 'github.com/archie-brown3/duet')
  assert.equal(repoSummary.gitInfo?.branch, 'main')
  assert.match(repoSummary.gitInfo?.head ?? '', /^[0-9a-f]{7,}$/)
  // Note: addProject created untracked .lattice/, which makes git status dirty unless gitignored
  fs.writeFileSync(path.join(repo, '.gitignore'), '.lattice/\n')
  execFileSync('git', ['add', '.gitignore'], { cwd: repo })
  execFileSync('git', ['commit', '-m', 'ignore lattice'], { cwd: repo })
  const clean = listProjects(cfg).find((p) => p.name === 'repo')!
  assert.equal(clean.gitInfo?.dirty, false)
  fs.writeFileSync(path.join(repo, 'README.md'), 'changed\n')
  const dirty = listProjects(cfg).find((p) => p.name === 'repo')!
  assert.equal(dirty.gitInfo?.dirty, true)
})

test('a block across runs: its state, attempts and cost per run, newest first, with the dry mark', async () => {
  const dir = folder('across')
  const failure = { code: 'result-missing' as const, source: 'agent-contract' as const, summary: 'no result', rawError: 'x' }
  const real = runIn(dir, [
    { type: 'start', dry: false },
    { type: 'attempt', step: 'work', attempt: { n: 1, usd: 0.1, dir: 'work/1', ended: 'success' } },
    { type: 'attempt', step: 'work', attempt: { n: 2, usd: 0.2, dir: 'work/2', ended: 'success', failure } },
    { type: 'attempt', step: 'work', attempt: { n: 3, usd: 0, dir: 'work/3', ended: 'cancelled', failure: { ...failure, code: 'harness-cancelled' } } },
    { type: 'step', id: 'work', state: 'failed' },
    { type: 'end', state: 'failed' },
  ])
  await new Promise((r) => setTimeout(r, 5))
  // Unmarked (older) and dead mid-step: neither dry nor real, and not still running.
  const old = runIn(dir, [{ type: 'step', id: 'work', state: 'running' }])
  const got = blockRuns(dir, 'work', 'tidy')
  assert.deepEqual(got.map((r) => r.run), [old.id, real.id])
  assert.equal(got[0]!.state, 'cancelled')
  assert.equal(got[0]!.dry, undefined)
  assert.partialDeepStrictEqual(got[1], { state: 'failed', attempts: 3, failed: 1, usd: 0.3, dry: false, failure })
  assert.deepEqual(blockRuns(dir, 'other', 'tidy'), [])
  assert.deepEqual(blockRuns(dir, 'work', 'another-routine'), [])
})
