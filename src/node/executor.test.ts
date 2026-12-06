import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AgentRun, Condition, Routine, Step } from '../core/model.ts'
import { run, type RunEvent } from '../core/run.ts'
import { evaluate, iterations, judge } from '../core/conditions.ts'
import { createRun } from './run-folder.ts'
import type { SessionOutcome, SessionSpec } from './host-claude.ts'
import { createExecutor, DEFAULT_CONTEXT_TOKENS } from './executor.ts'

type Call = { kind: 'start' | 'resume'; id?: string; spec: SessionSpec }
/** What the scripted host does for one session: the result.json to write (raw text or an object) and the outcome. */
type Script = { result?: unknown; outcome?: Partial<SessionOutcome> }

const ok = (outputs: Record<string, unknown> = {}) => ({ status: 'done', summary: 'did it', outputs })

function setup(opts: { script?: (n: number, c: Call) => Script; routine?: Partial<Routine>; agent?: Partial<AgentRun>; stepOut?: string[]; judgeUsd?: number } = {}) {
  const repo = mkdtempSync(path.join(tmpdir(), 'gw-exec-'))
  mkdirSync(path.join(repo, '.gw/roles'), { recursive: true })
  writeFileSync(path.join(repo, '.gw/roles/work.md'), '---\nname: work\nskills: [tdd, review]\nhooks: [lint]\n---\nROLE-RULES do the work well.\n')
  const work: Step = {
    kind: 'step', id: 'work', out: opts.stepOut ?? ['done'],
    run: { kind: 'agent', role: 'work', prompt: 'build it', ...opts.agent },
  }
  const routine: Routine = {
    name: 't', trigger: { kind: 'manual' },
    blocks: [{ kind: 'loop', id: 'loop', until: iterations(2), limits: { iterations: 5 }, body: [work] }],
    ...opts.routine,
  }
  const folder = createRun(path.join(repo, '.gw/runs'), routine)
  const calls: Call[] = []
  const play = async (kind: Call['kind'], spec: SessionSpec, id?: string): Promise<SessionOutcome> => {
    const call: Call = { kind, id, spec }
    calls.push(call)
    const s = (opts.script ?? ((): Script => ({ result: ok({ done: true }) })))(calls.length, call)
    // A judge asks for structured output; an agent writes result.json beside its instructions.
    if (s.result !== undefined && !spec.jsonSchema) {
      writeFileSync(path.join(path.dirname(spec.instructionsFile), 'result.json'), typeof s.result === 'string' ? s.result : JSON.stringify(s.result))
    }
    return { session: `S${calls.length}`, ended: 'success', usd: 0.5, turns: 2, loaded: { model: 'claude-fake', tools: ['Read'], mcp_servers: [], skills: [], plugins: [], claude_code_version: '0', permissionMode: 'x' }, ...s.outcome }
  }
  const host = { start: (spec: SessionSpec) => play('start', spec), resume: (id: string, spec: SessionSpec) => play('resume', spec, id) }
  const exec = createExecutor({ repo, run: folder, routine, host, ask: async () => true, judgeUsd: opts.judgeUsd ?? 0.2 })
  const events: RunEvent[] = []
  const go = () => run(routine, exec, (e) => { events.push(e); folder.append(e) })
  const read = (...p: string[]) => readFileSync(path.join(folder.dir, ...p), 'utf8')
  return { repo, folder, calls, exec, events, go, read, work }
}

test('each attempt gets its own folder with instructions, manifest and result', async () => {
  const t = setup()
  const r = await t.go()
  assert.equal(r.state, 'done')
  for (const n of ['1', '2']) {
    for (const f of ['instructions.md', 'manifest.json', 'result.json']) assert.ok(existsSync(path.join(t.folder.dir, 'work', n, f)), `work/${n}/${f}`)
  }
  assert.equal(t.calls.length, 2)
  const m = JSON.parse(t.read('work', '2', 'manifest.json'))
  assert.equal(m.attempt, 2)
  assert.equal(m.step, 'work')
  assert.equal(m.ended, 'success')
  assert.equal(m.usd, 0.5)
  assert.equal(m.role, 'work')
  assert.deepEqual(m.skills, ['tdd', 'review'])
  assert.deepEqual(m.hooks, ['lint'])
  assert.equal(m.settings, 'isolated')
  assert.equal(t.calls[0].spec.settings, 'isolated')
  assert.equal(m.loaded.model, 'claude-fake')
  const attempts = t.events.filter((e) => e.type === 'attempt')
  assert.deepEqual(attempts.map((e) => e.attempt.n), [1, 2])
  assert.equal(attempts[0].attempt.dir, path.join('work', '1'))
})

test('session resume continues the earlier session', async () => {
  const t = setup({ agent: { session: 'resume' } })
  await t.go()
  assert.deepEqual(t.calls.map((c) => c.kind), ['start', 'resume'])
  assert.equal(t.calls[1].id, 'S1')
  assert.equal(JSON.parse(t.read('work', '2', 'manifest.json')).resumed, true)
  assert.equal(JSON.parse(t.read('work', '1', 'manifest.json')).resumed, false)
})

test('resume falls back to start when there is no earlier session', async () => {
  const t = setup({ agent: { session: 'resume' }, script: (n) => ({ result: ok({ done: true }), outcome: n === 1 ? { session: '' } : {} }) })
  await t.go()
  assert.deepEqual(t.calls.map((c) => c.kind), ['start', 'start'])
  assert.equal(JSON.parse(t.read('work', '2', 'manifest.json')).resumed, false)
})

test('instructions are role, then global layer, then context', async () => {
  const t = setup({
    routine: { global: { instructions: 'GLOBAL-LAYER', context: { sources: [{ kind: 'file', path: 'g.txt' }] } } },
    agent: { context: { sources: [{ kind: 'file', path: 's.txt' }, { kind: 'command', command: 'echo FROM-COMMAND' }] } },
  })
  writeFileSync(path.join(t.repo, 'g.txt'), 'GLOBAL-SOURCE')
  writeFileSync(path.join(t.repo, 's.txt'), 'STEP-SOURCE')
  await t.go()
  const text = t.read('work', '1', 'instructions.md')
  const at = ['ROLE-RULES', 'GLOBAL-LAYER', 'GLOBAL-SOURCE', 'STEP-SOURCE', 'FROM-COMMAND', 'result.json'].map((s) => text.indexOf(s))
  assert.ok(at.every((i) => i >= 0), `all present: ${at}`)
  assert.deepEqual([...at].sort((a, b) => a - b), at)
  assert.ok(text.includes(path.join(t.folder.dir, 'work', '1', 'result.json')), 'contract names the result path')
  assert.ok(text.includes('done'), 'contract names the out keys')
})

test('the prompt is the step prompt plus its in refs as JSON', async () => {
  const t = setup()
  const r = t.exec.step({ ...t.work, in: ['other.x'] }, { iteration: 1, outputs: { other: { x: 42 } } })
  await r
  const p = t.calls[0].spec.prompt
  assert.ok(p.startsWith('build it'))
  assert.ok(p.includes('"other.x": 42'))
})

test('context is cut to the default cap when maxTokens is unset', async () => {
  const t = setup({ agent: { context: { sources: [{ kind: 'file', path: 'big.txt' }] } } })
  writeFileSync(path.join(t.repo, 'big.txt'), 'x'.repeat(200_000))
  await t.go()
  const text = t.read('work', '1', 'instructions.md')
  assert.ok(text.length <= DEFAULT_CONTEXT_TOKENS * 4 + 2_000, `instructions are ${text.length} chars`)
  assert.ok(text.includes('result.json'), 'the contract survives the cut')
  const m = JSON.parse(t.read('work', '1', 'manifest.json'))
  assert.equal(m.cut.length, 1)
  assert.match(m.cut[0].source, /big\.txt/)
  assert.equal(m.cut[0].of, 200_000)
})

test('a maxTokens on the step raises the cap', async () => {
  const t = setup({ agent: { context: { maxTokens: 100_000, sources: [{ kind: 'file', path: 'big.txt' }] } } })
  writeFileSync(path.join(t.repo, 'big.txt'), 'x'.repeat(200_000))
  await t.go()
  const m = JSON.parse(t.read('work', '1', 'manifest.json'))
  assert.equal(m.cut.length, 0)
  assert.ok(t.read('work', '1', 'instructions.md').length > 200_000)
})

async function failure(t: ReturnType<typeof setup>) {
  const r = await t.go()
  const exit = t.events.find((e) => e.type === 'exit' && e.state === 'failed')
  return { r, reason: exit && exit.type === 'exit' ? exit.reason : '' }
}

test('a malformed result fails with a named reason', async () => {
  const bad: unknown[] = [
    { status: 'finished', summary: 's', outputs: { done: true } },
    { status: 'done', summary: 's', outputs: 'nope' },
    '{not json',
    { status: 'done', summary: 's', outputs: {} },
  ]
  for (const result of bad) {
    const t = setup({ script: () => ({ result }) })
    const { r, reason } = await failure(t)
    assert.equal(r.state, 'failed')
    assert.match(reason, /step work attempt 1: /)
  }
  const t = setup({ script: () => ({ result: { status: 'finished', summary: 's' } }) })
  assert.match((await failure(t)).reason, /step work attempt 1: .*status/)
})

test('a missing result.json fails with a named reason, and still leaves a manifest', async () => {
  const t = setup({ script: () => ({}) })
  const { reason } = await failure(t)
  assert.match(reason, /step work attempt 1: .*result\.json/)
  assert.equal(JSON.parse(t.read('work', '1', 'manifest.json')).ended, 'success')
})

test('a blocked result fails the run with its summary', async () => {
  const t = setup({ script: () => ({ result: { status: 'blocked', summary: 'no network access' } }) })
  const { r, reason } = await failure(t)
  assert.equal(r.state, 'failed')
  assert.match(reason, /step work attempt 1: .*blocked.*no network access/)
})

test('a turn cap hit fails the step with the budget named', async () => {
  const t = setup({ script: () => ({ outcome: { ended: 'max_turns' } }) })
  const { reason } = await failure(t)
  assert.match(reason, /step work attempt 1: hit its turn budget/)
  assert.equal((await t.go()).usd, 0.5, 'the failed attempt still counts as spend')
  assert.equal(JSON.parse(t.read('work', '1', 'manifest.json')).ended, 'max_turns')
})

test('dollar and minute caps are named too, and a harness error keeps its own text', async () => {
  assert.match((await failure(setup({ script: () => ({ outcome: { ended: 'max_budget' } }) }))).reason, /hit its dollar budget/)
  assert.match((await failure(setup({ script: () => ({ outcome: { ended: 'timeout' } }) }))).reason, /hit its minute budget/)
  const e = await failure(setup({ script: () => ({ outcome: { ended: 'error', error: 'Not logged in · Please run /login' } }) }))
  assert.match(e.reason, /step work attempt 1: Not logged in · Please run \/login/)
})

const asJudge = (c: Condition) => c as Extract<Condition, { kind: 'judge' }>

test('a judge scores through a read-only structured session', async () => {
  const t = setup({
    routine: { blocks: [{ kind: 'step', id: 'work', run: { kind: 'agent', role: 'work' } }] },
    script: () => ({ outcome: { structured: { score: 0.9, reason: 'looks right' } } }),
  })
  const cond = judge(['is correct'], ['files'], ['work'])
  const v = await evaluate(cond, { iteration: 1, outputs: { work: { a: 1 } }, effects: t.exec })
  // phase 2 Task E: the executor will cite evidence; until then the core fails a judge that cites nothing, whatever it scored.
  assert.equal(v.pass, false)
  assert.match(v.detail, /no citation.*0\.90/)
  assert.equal((await t.exec.judge(asJudge(cond), {})).usd, 0.5, 'the judge reports its spend')
  const spec = t.calls[0].spec
  assert.deepEqual(spec.tools, ['Read', 'Grep', 'Glob'])
  assert.equal(spec.budget?.usd, 0.2)
  assert.equal(spec.cwd, t.repo)
  assert.ok(spec.jsonSchema)
  assert.ok(spec.instructionsFile.startsWith(path.join(t.folder.dir, 'judges', '1')))
  assert.ok(existsSync(path.join(t.folder.dir, 'judges', '1', 'manifest.json')))
})

test('a judge manifest records what it inspects', async () => {
  const cond = judge(['is correct'], ['files', 'transcript'], ['work'])
  const t = setup({
    routine: { blocks: [{ kind: 'loop', id: 'l', until: cond, limits: { iterations: 1 }, body: [] }] },
    script: () => ({ outcome: { structured: { score: 0.1, reason: 'no' } } }),
  })
  const v = await evaluate(cond, { iteration: 1, outputs: { work: { a: 1 } }, effects: t.exec })
  assert.equal(v.pass, false)
  assert.deepEqual(JSON.parse(t.read('judges', '1', 'manifest.json')).inspects, ['files', 'transcript'])
})

test('a judge session that fails is a failing verdict, not a throw', async () => {
  const t = setup({ script: () => ({ outcome: { ended: 'error', error: 'boom' } }) })
  const r = await t.exec.judge(asJudge(judge(['c'], ['files'])), {})
  assert.equal(r.score, 0)
  assert.match(r.reason, /boom/)
  const bad = setup({ script: () => ({ outcome: { structured: { score: 'high' } } }) })
  assert.equal((await bad.exec.judge(asJudge(judge(['c'], ['files'])), {})).score, 0)
})

test('command, human and approval steps use the injected effects', async () => {
  const t = setup()
  const cmd = await t.exec.command('echo out; echo err >&2; exit 3')
  assert.equal(cmd.code, 3)
  assert.match(cmd.output, /out/)
  assert.match(cmd.output, /err/)
  const step = await t.exec.step({ kind: 'step', id: 'c', run: { kind: 'command', command: 'echo hi' } }, { iteration: 1, outputs: {} })
  assert.deepEqual(step.output, { code: 0, output: 'hi\n' })
  const human = await t.exec.step({ kind: 'step', id: 'h', run: { kind: 'human', who: '@a', ask: 'ok?' } }, { iteration: 1, outputs: {} })
  assert.deepEqual(human.output, { approved: true })
  assert.equal(await t.exec.approve('@a'), true)
})
