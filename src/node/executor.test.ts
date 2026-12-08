import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AgentRun, Answer, Condition, Effort, Escalation, Loop, Routine, Step } from '../core/model.ts'
import type { FailureInfo } from '../core/failures.ts'
import type { Attempt } from '../core/run.ts'
import type { Harness } from '../api-types.ts'
import { run, type RunEvent } from '../core/run.ts'
import { evaluate, iterations, judge } from '../core/conditions.ts'
import { createRun } from './run-folder.ts'
import type { SessionOutcome, SessionSpec } from './host-claude.ts'
import { createExecutor, DEFAULT_CONTEXT_TOKENS, referencedRoles } from './executor.ts'
import type { Host } from './host-claude.ts'
import type { Call as CallBlock } from '../core/model.ts'

type Call = { kind: 'start' | 'resume'; id?: string; spec: SessionSpec }
/** What the scripted host does for one session: the result.json to write (raw text or an object) and the outcome. */
type Script = { result?: unknown; outcome?: Partial<SessionOutcome> }

const ok = (outputs: Record<string, unknown> = {}) => ({ status: 'done', summary: 'did it', outputs })

function setup(opts: {
  script?: (n: number, c: Call) => Script
  routine?: Partial<Routine>
  agent?: Partial<AgentRun>
  stepOut?: string[]
  judgeUsd?: number
  answer?: (q: { at: string; reason: string; to: Escalation['to'] }) => Promise<Answer | undefined>
  beforeCreate?: (repo: string) => void
  calls?: Record<string, Routine>
  deps?: { harness?: Harness; model?: string; effort?: Effort }
} = {}) {
  const repo = mkdtempSync(path.join(tmpdir(), 'lattice-exec-'))
  const home = mkdtempSync(path.join(tmpdir(), 'lattice-home-'))
  mkdirSync(path.join(repo, '.lattice/roles'), { recursive: true })
  mkdirSync(path.join(repo, '.lattice/skills/tdd'), { recursive: true })
  mkdirSync(path.join(repo, '.lattice/skills/review'), { recursive: true })
  mkdirSync(path.join(repo, '.lattice/hooks'), { recursive: true })
  writeFileSync(path.join(repo, '.lattice/skills/tdd/SKILL.md'), '# tdd\n')
  writeFileSync(path.join(repo, '.lattice/skills/review/SKILL.md'), '# review\n')
  writeFileSync(path.join(repo, '.lattice/hooks/lint.json'), JSON.stringify({ SessionStart: [{ hooks: [{ type: 'command', command: 'echo lint' }] }] }))
  writeFileSync(path.join(repo, '.lattice/roles/work.md'), '---\nname: work\nskills: [tdd, review]\nhooks: [lint]\n---\nROLE-RULES do the work well.\n')
  opts.beforeCreate?.(repo)
  const work: Step = {
    kind: 'step', id: 'work', out: opts.stepOut ?? ['done'],
    run: { kind: 'agent', role: 'work', prompt: 'build it', ...opts.agent },
  }
  const routine: Routine = {
    name: 't', trigger: { kind: 'manual' },
    blocks: [{ kind: 'loop', id: 'loop', until: iterations(2), limits: { iterations: 5 }, body: [work] }],
    ...opts.routine,
  }
  const folder = createRun(path.join(repo, '.lattice/runs'), routine)
  const calls: Call[] = []
  const play = async (kind: Call['kind'], spec: SessionSpec, id?: string): Promise<SessionOutcome> => {
    const call: Call = { kind, id, spec }
    calls.push(call)
    writeFileSync(spec.transcript, `{"type":"assistant","text":"transcript-${calls.length}"}\n`)
    const s = (opts.script ?? ((): Script => ({ result: ok({ done: true }) })))(calls.length, call)
    // A judge asks for structured output; an agent writes result.json beside its instructions.
    if (s.result !== undefined && !spec.jsonSchema) {
      writeFileSync(path.join(path.dirname(spec.instructionsFile), 'result.json'), typeof s.result === 'string' ? s.result : JSON.stringify(s.result))
    }
    return {
      session: `S${calls.length}`, ended: 'success', usd: 0.5, turns: 2, hooks: [],
      loaded: { model: 'claude-fake', tools: ['Read'], mcp_servers: [], skills: [], plugins: [{ name: 'lattice-role-work', path: '/p' }], claude_code_version: '0', permissionMode: 'x' },
      ...s.outcome,
    }
  }
  const host = { start: (spec: SessionSpec) => play('start', spec), resume: (id: string, spec: SessionSpec) => play('resume', spec, id) }
  const exec = createExecutor({ repo, home, run: folder, routine, host, ask: async () => true, answer: opts.answer ?? (async () => undefined), judgeUsd: opts.judgeUsd ?? 0.2, calls: opts.calls, ...opts.deps })
  const events: RunEvent[] = []
  const go = () => run(routine, exec, (e) => { events.push(e); folder.append(e) })
  const read = (...p: string[]) => readFileSync(path.join(folder.dir, ...p), 'utf8')
  return { repo, home, folder, calls, exec, events, go, read, work }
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
  assert.deepEqual(m.skills.map((s: { name: string }) => s.name), ['tdd', 'review'])
  assert.deepEqual(m.hooks.map((h: { name: string }) => h.name), ['lint'])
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

test('the instructions name the project folder for work files, and only result.json goes elsewhere', async () => {
  const t = setup({ agent: { context: { maxTokens: 1, sources: [] } } })
  await t.go()
  const text = t.read('work', '1', 'instructions.md')
  assert.ok(text.includes(`The project folder is ${t.repo}. It is your working directory`), 'names the project, absolute, even when context is cut')
  assert.match(text, /relative paths? resolves? there/i)
  assert.match(text, /only result\.json/i)
  assert.equal(t.calls[0].spec.cwd, t.repo)
})

test('each attempt records the prompt it was given, an escalation answer included', async () => {
  const t = setup({
    agent: { context: { maxTokens: 1, sources: [] } },
    answer: async () => ({ by: 'sam', decision: 'continue', note: 'use notes.md' }),
    script: (n) => ({ result: n === 1 ? { status: 'escalate', summary: 's', escalate: { reason: 'which file?', to: { person: 'sam' } } } : ok({ done: true }) }),
  })
  await t.go()
  assert.equal(t.read('work', '1', 'prompt.md'), t.calls[0].spec.prompt)
  assert.equal(t.read('work', '2', 'prompt.md'), t.calls[1].spec.prompt)
  assert.match(t.read('work', '2', 'prompt.md'), /Your escalation was answered by sam: use notes\.md/)
  // Phase 2 acceptance 3: the instructions carry it too, outside the context cap.
  assert.match(t.read('work', '2', 'instructions.md'), /Your escalation was answered by sam: use notes\.md/)
  assert.doesNotMatch(t.read('work', '1', 'instructions.md'), /Your escalation was answered/)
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
  const ev = exit?.type === 'exit' ? exit : undefined
  const system = t.events.find((e) => e.type === 'system' && e.level === 'error')
  return { r, reason: ev?.reason ?? '', code: ev?.failure?.code, detail: system?.type === 'system' ? system.detail ?? '' : '' }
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
    const { r, code } = await failure(t)
    assert.equal(r.state, 'failed')
    assert.equal(code, 'result-invalid')
  }
  const t = setup({ script: () => ({ result: { status: 'finished', summary: 's' } }) })
  const last = await failure(t)
  assert.match(last.detail, /status/, 'the specific reason survives as the failure detail')
})

test('a missing result.json fails with a named reason, and still leaves a manifest', async () => {
  const t = setup({ script: () => ({}) })
  const { reason, code, detail } = await failure(t)
  assert.equal(code, 'result-missing')
  assert.match(reason, /without writing result\.json/)
  assert.match(detail, /no result\.json/)
  assert.equal(JSON.parse(t.read('work', '1', 'manifest.json')).ended, 'success')
  assert.equal(JSON.parse(t.read('work', '1', 'manifest.json')).failure.code, 'result-missing')
})

test('a blocked result fails the run with its summary', async () => {
  const t = setup({ script: () => ({ result: { status: 'blocked', summary: 'no network access' } }) })
  const { r, code, detail } = await failure(t)
  assert.equal(r.state, 'failed')
  assert.equal(code, 'agent-blocked')
  assert.match(detail, /blocked.*no network access/)
})

test('a turn cap hit fails the step with the budget named', async () => {
  const t = setup({ script: () => ({ outcome: { ended: 'max_turns' } }) })
  const { reason, code } = await failure(t)
  assert.equal(code, 'harness-budget')
  assert.match(reason, /turn budget/)
  assert.equal((await t.go()).usd, 0.5, 'the failed attempt still counts as spend')
  assert.equal(JSON.parse(t.read('work', '1', 'manifest.json')).ended, 'max_turns')
})

test('dollar and minute caps are named too, and a harness error keeps its own text', async () => {
  assert.match((await failure(setup({ script: () => ({ outcome: { ended: 'max_budget' } }) }))).reason, /dollar budget/)
  assert.match((await failure(setup({ script: () => ({ outcome: { ended: 'timeout' } }) }))).reason, /minute budget/)
  const e = await failure(setup({ script: () => ({ outcome: { ended: 'error', error: 'Not logged in · Please run /login' } }) }))
  assert.equal(e.code, 'harness-auth')
  assert.match(e.detail, /Not logged in · Please run \/login/)
})

const asJudge = (c: Condition) => c as Extract<Condition, { kind: 'judge' }>

test('a judge scores through a read-only structured session', async () => {
  const t = setup({
    routine: { blocks: [{ kind: 'step', id: 'work', run: { kind: 'agent', role: 'work' } }] },
    beforeCreate: (repo) => writeFileSync(path.join(repo, 'notes.md'), 'The answer is 42.\n'),
    script: () => ({
      outcome: {
        structured: {
          score: 0.9, reason: 'looks right',
          citations: [{ source: 'file', path: 'notes.md', quote: 'answer is 42' }],
        },
      },
    }),
  })
  const cond = judge(['is correct'], ['files'], ['work'])
  const v = await evaluate(cond, { iteration: 1, outputs: { work: { a: 1 } }, effects: t.exec })
  assert.equal(v.pass, true)
  assert.equal(v.citations?.length, 1)
  assert.equal((await t.exec.judge(asJudge(cond), {})).usd, 0.5, 'the judge reports its spend')
  const spec = t.calls[0].spec
  assert.deepEqual(spec.tools, ['Read', 'Grep', 'Glob'])
  assert.equal(spec.budget?.usd, 0.2)
  assert.equal(spec.cwd, t.repo)
  assert.ok(spec.readonly?.deny.includes('Read(./.lattice/runs/**)'))
  assert.ok(spec.jsonSchema)
  assert.equal(spec.settings, 'safe', 'a judge loads none of the personal setup: only what it inspects')
  assert.equal(spec.model, 'haiku', 'a judge with no model runs on Haiku, not the CLI default')
  assert.ok(spec.instructionsFile.startsWith(path.join(t.folder.dir, 'judges', '1')))
  assert.ok(existsSync(path.join(t.folder.dir, 'judges', '1', 'manifest.json')))
})

test('a judge manifest records what it inspects', async () => {
  const cond = judge(['is correct'], ['files', 'transcript'], ['work'])
  const t = setup({
    routine: { blocks: [{ kind: 'loop', id: 'l', until: cond, limits: { iterations: 1 }, body: [] }] },
    script: () => ({ outcome: { structured: { score: 0.1, reason: 'no', citations: [] } } }),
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

// ── Phase 2 Task E: guardrails in the executor ────────────────────

test('attempts read the role from the snapshot, not .lattice/roles', async () => {
  const t = setup({
    script: (n) => {
      if (n === 1) writeFileSync(path.join(t.repo, '.lattice/roles/work.md'), 'MUTATED-MID-RUN\n')
      return { result: ok({ done: true }) }
    },
  })
  await t.go()
  assert.ok(t.read('work', '2', 'instructions.md').includes('ROLE-RULES'))
  assert.ok(!t.read('work', '2', 'instructions.md').includes('MUTATED-MID-RUN'))
})

test('pin hashes the snapshot and pinned globs', async () => {
  const t = setup({
    beforeCreate: (repo) => {
      mkdirSync(path.join(repo, 'tests'), { recursive: true })
      writeFileSync(path.join(repo, 'tests/a.test.ts'), 'ok\n')
    },
  })
  const loop: Loop = { kind: 'loop', id: 'loop', body: [], until: iterations(1), limits: { iterations: 1 }, pin: ['tests/**'] }
  const map = await t.exec.pin(loop)
  assert.ok('routine.json' in map)
  assert.ok(Object.keys(map).some((k) => k.startsWith('roles/work/')))
  assert.ok('tests/a.test.ts' in map)
})

test("pin hashes the glob's matches, so a new match changes it", async () => {
  const t = setup({
    beforeCreate: (repo) => {
      mkdirSync(path.join(repo, 'tests'), { recursive: true })
      writeFileSync(path.join(repo, 'tests/a.test.ts'), 'a\n')
    },
  })
  const loop: Loop = { kind: 'loop', id: 'loop', body: [], until: iterations(1), limits: { iterations: 1 }, pin: ['tests/**'] }
  const first = await t.exec.pin(loop)
  writeFileSync(path.join(t.repo, 'tests/b.test.ts'), 'b\n')
  const second = await t.exec.pin(loop)
  assert.ok(!('tests/b.test.ts' in first))
  assert.ok('tests/b.test.ts' in second)
})

test('an unmatched pattern hashes as absent', async () => {
  const t = setup()
  const loop: Loop = { kind: 'loop', id: 'loop', body: [], until: iterations(1), limits: { iterations: 1 }, pin: ['nope/**'] }
  const map = await t.exec.pin(loop)
  assert.equal(map['nope/**'], 'absent')
})

test('an escalate result is returned, not thrown, and the answer reaches the next attempt', async () => {
  const t = setup({
    routine: {
      escalation: { to: { person: 'owner' } },
      blocks: [{ kind: 'loop', id: 'loop', until: iterations(2), limits: { iterations: 3 }, body: [{ kind: 'step', id: 'work', out: ['done'], run: { kind: 'agent', role: 'work', prompt: 'build it' } }] }],
    },
    answer: async () => ({ decision: 'continue', note: 'use sqlite', by: 'owner' }),
    script: (n) => (n === 1 ? { result: { status: 'escalate', summary: 'need db', escalate: { reason: 'which db?' } } } : { result: ok({ done: true }) }),
  })
  const res = await t.go()
  assert.equal(res.state, 'done')
  assert.equal(t.calls.length, 2)
  assert.match(t.calls[1].spec.prompt, /Your escalation was answered by owner: use sqlite/)
})

test('isolated sessions get the role plugin and the repo CLAUDE.md as context', async () => {
  const t = setup({
    beforeCreate: (repo) => writeFileSync(path.join(repo, 'CLAUDE.md'), 'REPO-CLAUDE-RULES\n'),
  })
  await t.go()
  assert.equal(t.calls[0].spec.pluginDir, path.join(t.folder.dir, 'roles/work/plugin'))
  assert.ok(t.calls[0].spec.hooks && 'SessionStart' in (t.calls[0].spec.hooks as Record<string, unknown>))
  assert.ok(t.read('work', '1', 'instructions.md').includes('REPO-CLAUDE-RULES'))
})

test('an unexpected plugin is recorded, not fatal', async () => {
  const t = setup({
    script: () => ({
      result: ok({ done: true }),
      outcome: {
        loaded: { model: 'claude-fake', tools: ['Read'], mcp_servers: [{ name: 'rogue', status: 'connected' }], skills: [], plugins: [{ name: 'lattice-role-work', path: '/p' }, { name: 'other', path: '/o' }], claude_code_version: '0', permissionMode: 'x' },
      },
    }),
  })
  const r = await t.go()
  assert.equal(r.state, 'done')
  const m = JSON.parse(t.read('work', '1', 'manifest.json'))
  assert.deepEqual(m.unexpected, ['plugin:other', 'mcp:rogue'])
})

test('a files judge runs in the repo with transcripts denied', async () => {
  const t = setup({
    beforeCreate: (repo) => writeFileSync(path.join(repo, 'notes.md'), 'hello world\n'),
    script: () => ({ outcome: { structured: { score: 0.9, reason: 'ok', citations: [{ source: 'file', path: 'notes.md', quote: 'hello world' }] } } }),
  })
  await t.exec.judge(asJudge(judge(['ok'], ['files'], ['work'])), {})
  const spec = t.calls[0].spec
  assert.equal(spec.cwd, t.repo)
  assert.deepEqual(spec.readonly?.deny, ['Read(./.lattice/runs/**)', 'Grep(./.lattice/runs/**)', 'Glob(./.lattice/runs/**)'])
})

test('a transcript judge sees only copies of the transcripts it names', async () => {
  const t = setup({
    script: (_n, c) => (c.spec.jsonSchema
      ? { outcome: { structured: { score: 0.9, reason: 'ok', citations: [{ source: 'transcript', path: 'work-2.jsonl', quote: 'transcript-2' }] } } }
      : { result: ok({ done: true }) }),
  })
  await t.go() // runs 2 attempts of work, writing transcripts 1 and 2
  const res = await t.exec.judge(asJudge(judge(['ok'], ['transcript'], ['work'])), {})
  const spec = t.calls.at(-1)!.spec
  assert.ok(spec.cwd.startsWith(path.join(t.folder.dir, 'judges', '1', 'evidence')))
  assert.ok(existsSync(path.join(spec.cwd, 'work-2.jsonl')))
  assert.ok(!existsSync(path.join(spec.cwd, 'work-1.jsonl')))
  assert.equal(res.citations.length, 1)
})

test("citations outside the judge's scope are rejected", async () => {
  const t = setup({
    beforeCreate: (repo) => writeFileSync(path.join(repo, 'notes.md'), 'good line\n'),
    script: () => ({
      outcome: {
        structured: {
          score: 0.95, reason: 'ok',
          citations: [
            { source: 'file', path: '../outside.txt', quote: 'x' },
            { source: 'file', path: '/etc/hosts', quote: 'localhost' },
            { source: 'file', path: '.lattice/runs/secret.jsonl', quote: 'x' },
            { source: 'transcript', path: 'work-1.jsonl', quote: 'x' },
          ],
        },
      },
    }),
  })
  const r = await t.exec.judge(asJudge(judge(['ok'], ['files'])), {})
  assert.deepEqual(r.citations, [])
  const m = JSON.parse(t.read('judges', '1', 'manifest.json'))
  assert.equal(m.rejected.length, 4)
})

test('a citation whose quote is not in the file is rejected', async () => {
  const t = setup({
    beforeCreate: (repo) => writeFileSync(path.join(repo, 'notes.md'), 'actual text here\n'),
    script: () => ({
      outcome: {
        structured: {
          score: 0.95, reason: 'ok',
          citations: [{ source: 'file', path: 'notes.md', quote: 'invented quote' }],
        },
      },
    }),
  })
  const r = await t.exec.judge(asJudge(judge(['ok'], ['files'])), {})
  assert.deepEqual(r.citations, [])
  const m = JSON.parse(t.read('judges', '1', 'manifest.json'))
  assert.equal(m.rejected.length, 1)
})

// ── Phase 6 Task E: items, cancellation and child runs ────────────

test('concurrent items of one step get their own result path and session', async () => {
  const t = setup({ agent: { session: 'resume' } })
  const ctx = (key: string) => ({ iteration: 0, outputs: {}, key })
  await Promise.all([t.exec.step(t.work, ctx('m[0]/')), t.exec.step(t.work, ctx('m[1]/'))])
  assert.notEqual(t.read('work', '1', 'instructions.md'), t.read('work', '2', 'instructions.md'))
  assert.ok(t.read('work', '1', 'instructions.md').includes(path.join('work', '1', 'result.json')))
  assert.ok(t.read('work', '2', 'instructions.md').includes(path.join('work', '2', 'result.json')))
  assert.equal(JSON.parse(t.read('work', '1', 'manifest.json')).item, 'm[0]/')
  await t.exec.step(t.work, ctx('m[0]/'))
  await t.exec.step(t.work, ctx('m[1]/'))
  assert.deepEqual(t.calls.slice(2).map((c) => [c.kind, c.id]), [['resume', 'S1'], ['resume', 'S2']])
})

test('a cancelled session throws cancelled, keeps its spend and was given the signal', async () => {
  const t = setup({ script: () => ({ outcome: { ended: 'cancelled', error: 'cancelled', usd: 0.3 } }) })
  const signal = new AbortController().signal
  await assert.rejects(t.exec.step(t.work, { iteration: 0, outputs: {}, signal }), (e: Error & { usd?: number; failure?: FailureInfo; attempt?: Attempt }) => {
    assert.match(e.message, /cancelled/)
    assert.equal(e.failure?.code, 'harness-cancelled')
    assert.equal(e.attempt?.ended, 'cancelled')
    assert.equal(e.usd, 0.3)
    return true
  })
  assert.equal(t.calls[0].spec.signal, signal)
})

test('an aborted command step stops its process', async () => {
  const t = setup()
  const ctrl = new AbortController()
  setTimeout(() => ctrl.abort(), 100)
  const began = Date.now()
  const step: Step = { kind: 'step', id: 'slow', run: { kind: 'command', command: 'sleep 5' } }
  await t.exec.step(step, { iteration: 0, outputs: {}, signal: ctrl.signal })
  assert.ok(Date.now() - began < 2000, `took ${Date.now() - began} ms`)
})

test('a command gets no stdin, so one that reads it ends instead of waiting forever', async () => {
  const t = setup()
  // `cat` copies stdin to stdout: with an open pipe it waits until something closes it, and commands have no timeout.
  // The abort is only a backstop so a regression fails in seconds instead of hanging the suite; the fix ends cat at once.
  const ctrl = new AbortController()
  const backstop = setTimeout(() => ctrl.abort(), 3000)
  const began = Date.now()
  const r = await t.exec.command('cat', ctrl.signal)
  clearTimeout(backstop)
  assert.equal(r.code, 0, 'cat saw EOF on stdin')
  assert.equal(r.output, '')
  assert.ok(Date.now() - began < 2000, `took ${Date.now() - began} ms`)
})

const callee = (): Routine => ({
  name: 'child', trigger: { kind: 'manual' }, inputs: ['topic'],
  blocks: [{ kind: 'step', id: 'work', in: ['topic'], out: ['line'], run: { kind: 'agent', role: 'work', prompt: 'write a line' } }],
})
const CALLEE = '.lattice/routines/child.json'
const callBlock: CallBlock = { kind: 'call', id: 'c', routine: CALLEE, with: { topic: 'pick.topic' } }

test('a call runs the callee as a child run linked to its parent', async () => {
  const t = setup({ calls: { [CALLEE]: callee() }, script: () => ({ result: ok({ line: 'hi' }) }) })
  let started = ''
  const res = await t.exec.call!(callBlock, { inputs: { topic: 'x' }, started: (id) => { started = id } })
  assert.equal(res.state, 'done')
  assert.deepEqual(res.outputs.work, { line: 'hi' })
  assert.equal(res.run, started)
  assert.notEqual(res.run, t.folder.id)
  const dir = path.join(path.dirname(t.folder.dir), res.run)
  assert.deepEqual(JSON.parse(readFileSync(path.join(dir, 'routine.json'), 'utf8')), callee())
  assert.deepEqual(JSON.parse(readFileSync(path.join(dir, 'parent.json'), 'utf8')), { run: t.folder.id, at: 'c' })
  const log = readFileSync(path.join(dir, 'log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).event)
  assert.equal(log.at(-1).type, 'end')
  assert.match(t.calls[0].spec.prompt, /"topic": "x"/)
})

test('a child run reuses the parent role kits', async () => {
  const t = setup({ calls: { [CALLEE]: callee() }, script: () => ({ result: ok({ line: 'hi' }) }) })
  writeFileSync(path.join(t.repo, '.lattice/roles/work.md'), 'MUTATED-MID-RUN\n')
  const res = await t.exec.call!(callBlock, { inputs: { topic: 'x' }, started: () => {} })
  const text = readFileSync(path.join(path.dirname(t.folder.dir), res.run, 'work', '1', 'instructions.md'), 'utf8')
  assert.ok(text.includes('ROLE-RULES'))
  assert.ok(!text.includes('MUTATED-MID-RUN'))
})

test('calls are snapshotted and pinned, and callee roles are snapshotted too', async () => {
  const other = callee()
  ;(other.blocks[0] as Step).run = { kind: 'agent', role: 'helper' }
  const t = setup({
    calls: { [CALLEE]: other },
    beforeCreate: (repo) => writeFileSync(path.join(repo, '.lattice/roles/helper.md'), '---\nname: helper\n---\nHELP\n'),
  })
  assert.deepEqual(JSON.parse(t.read('calls.json')), { [CALLEE]: other })
  assert.ok(existsSync(path.join(t.folder.dir, 'roles', 'helper')))
  const keys = await t.exec.pin({ kind: 'loop', id: 'l', body: [], until: iterations(1), limits: { iterations: 1 } })
  assert.ok('calls.json' in keys)
})

test('a call to a routine that was not loaded fails with a named reason', async () => {
  const t = setup()
  await assert.rejects(t.exec.call!(callBlock, { inputs: {}, started: () => {} }), /call c: routine \.lattice\/routines\/child\.json was not loaded/)
})

test('referencedRoles reads judge roles on branch.on and best joins', () => {
  const judgeOf = (role: string): Condition => ({ kind: 'judge', role, criteria: ['c'], inspects: ['files'] })
  const r: Routine = {
    name: 'r', trigger: { kind: 'manual' },
    blocks: [
      { kind: 'branch', id: 'b', on: judgeOf('j1'), cases: {} },
      { kind: 'parallel', id: 'p', branches: [], join: { best: judgeOf('j2') } },
      { kind: 'map', id: 'm', over: 'x', as: 'i', max: 1, body: [], join: { best: judgeOf('j3') } },
    ],
  }
  assert.deepEqual(referencedRoles(r).sort(), ['j1', 'j2', 'j3'])
})

test('an escalation question carries the map item that asked', async () => {
  const asked: unknown[] = []
  const t = setup({ answer: async (q) => { asked.push(q); return undefined } })
  await t.exec.escalate({ at: 'g', key: 'm[1]/', reason: 'why', to: { person: 'sam' } })
  assert.equal((asked[0] as { key?: string }).key, 'm[1]/')
})

test('referencedRoles survives a loop with no until, so validate can report it', () => {
  // Agent-written JSON can leave out a loop's exit; the validator's loop-exit error must be what the user sees, not a crash.
  const r = { name: 'x', trigger: { kind: 'manual' }, blocks: [{ kind: 'loop', id: 'l', body: [{ kind: 'step', id: 's', run: { kind: 'agent', role: 'r' } }] }] } as unknown as Routine
  assert.deepEqual(referencedRoles(r), ['r'])
})

test('a citation by absolute path inside the project counts, kept relative', async () => {
  // The instructions name the project's absolute path, so judges quote files by it; only a path outside the scope is refused.
  let repoDir = ''
  const t = setup({
    beforeCreate: (repo) => { repoDir = repo; writeFileSync(path.join(repo, 'hello.txt'), 'hello there\n') },
    script: () => ({ outcome: { structured: { score: 0.9, reason: 'ok', citations: [{ source: 'file', path: path.join(repoDir, 'hello.txt'), quote: 'hello there' }] } } }),
  })
  const r = await t.exec.judge(asJudge(judge(['ok'], ['files'])), {})
  assert.deepEqual(r.citations.map((c) => c.path), ['hello.txt'])
})

test('step harness, model and effort win over run-level defaults; run-level fills in when unset; judges keep their rules', async () => {
  const custom: Step = {
    kind: 'step', id: 'custom', out: ['done'],
    run: { kind: 'agent', role: 'work', harness: 'claude', model: 'haiku', effort: 'low', prompt: 'go' },
  }
  const fallback: Step = {
    kind: 'step', id: 'fallback', out: ['done'],
    run: { kind: 'agent', role: 'work', prompt: 'go' },
  }
  const cond = judge(['good'], ['files'], ['custom'])
  const routed: string[] = []
  const makeHost = (name: Harness): Host => ({
    start: async (spec) => {
      routed.push(`${name}:${spec.model ?? ''}:${spec.effort ?? ''}`)
      writeFileSync(spec.transcript, '{"type":"assistant","text":"ok"}\n')
      if (!spec.jsonSchema) writeFileSync(path.join(path.dirname(spec.instructionsFile), 'result.json'), JSON.stringify(ok({ done: true })))
      return { session: `${name}-1`, ended: 'success', usd: 0.01, turns: 1, structured: spec.jsonSchema ? { score: 1, reason: 'ok', citations: [] } : undefined }
    },
    resume: async () => { throw new Error('unused') },
  })
  const repo = mkdtempSync(path.join(tmpdir(), 'lattice-exec-prec-'))
  mkdirSync(path.join(repo, '.lattice/roles'), { recursive: true })
  writeFileSync(path.join(repo, '.lattice/roles/work.md'), 'Work well.\n')
  const routine: Routine = { name: 'prec', trigger: { kind: 'manual' }, blocks: [custom, fallback] }
  const folder = createRun(path.join(repo, '.lattice/runs'), routine)
  const starts: Array<{ step: string; harness?: string; model?: string }> = []
  const exec = createExecutor({
    repo, run: folder, routine,
    host: makeHost('pi'),
    hosts: { claude: makeHost('claude'), agy: makeHost('agy'), pi: makeHost('pi') },
    harness: 'pi', model: 'openai/gpt-5.4', effort: 'xhigh',
    judgeUsd: 0.25, ask: async () => true,
  })
  const emit = (e: { type: string; step?: string; harness?: string; model?: string }) => {
    if (e.type === 'attempt-start') starts.push({ step: e.step!, harness: e.harness, model: e.model })
  }
  await exec.step(custom, { iteration: 1, outputs: {}, emit: emit as never })
  await exec.step(fallback, { iteration: 1, outputs: {}, emit: emit as never })
  await exec.judge(asJudge(cond), {})

  assert.deepEqual(routed, [
    'claude:haiku:low',
    'pi:openai/gpt-5.4:xhigh',
    'pi:openai/gpt-5.4:',
  ])
  assert.deepEqual(starts, [
    { step: 'custom', harness: 'claude', model: 'haiku' },
    { step: 'fallback', harness: 'pi', model: 'openai/gpt-5.4' },
  ])

  const customManifest = JSON.parse(readFileSync(path.join(folder.dir, 'custom', '1', 'manifest.json'), 'utf8'))
  assert.equal(customManifest.harness, 'claude')
  assert.equal(customManifest.model, 'haiku')
  assert.equal(customManifest.effort, 'low')

  const fallbackManifest = JSON.parse(readFileSync(path.join(folder.dir, 'fallback', '1', 'manifest.json'), 'utf8'))
  assert.equal(fallbackManifest.harness, 'pi')
  assert.equal(fallbackManifest.model, 'openai/gpt-5.4')
  assert.equal(fallbackManifest.effort, 'xhigh')

  const judgeManifest = JSON.parse(readFileSync(path.join(folder.dir, 'judges', '1', 'manifest.json'), 'utf8'))
  assert.equal(judgeManifest.harness, 'pi')
  assert.equal(judgeManifest.model, 'openai/gpt-5.4')
  assert.equal(judgeManifest.effort, undefined)
})

test('a claude run with --model keeps judges on haiku with no effort', async () => {
  const cond = judge(['good'], ['files'])
  const t = setup({
    deps: { harness: 'claude', model: 'opus', effort: 'max' },
    script: () => ({ outcome: { structured: { score: 1, reason: 'ok', citations: [] } } }),
  })
  await t.exec.judge(asJudge(cond), {})

  assert.equal(t.calls[0].spec.model, 'haiku', 'claude still honours the deliberate Haiku-judge default')
  assert.equal(t.calls[0].spec.effort, undefined, 'the run-level effort is not a judge knob')
  const m = JSON.parse(t.read('judges', '1', 'manifest.json'))
  assert.equal(m.model, 'haiku')
  assert.equal(m.effort, undefined)
})

test("a judge's own model always wins over the run-level model", async () => {
  const cond = { ...judge(['good'], ['files']), model: 'claude/haiku-4-5' }
  const t = setup({
    deps: { harness: 'pi', model: 'openai/gpt-5.4' },
    script: () => ({ outcome: { structured: { score: 1, reason: 'ok', citations: [] } } }),
  })
  await t.exec.judge(asJudge(cond), {})

  assert.equal(t.calls[0].spec.model, 'claude/haiku-4-5')
  assert.equal(JSON.parse(t.read('judges', '1', 'manifest.json')).model, 'claude/haiku-4-5')
})

test('a judge manifest records the model requested and the model the host actually ran', async () => {
  const cond = judge(['good'], ['files'])
  const t = setup({
    deps: { harness: 'pi', model: 'openai/gpt-5.4' },
    script: () => ({ outcome: { structured: { score: 1, reason: 'ok', citations: [] }, loaded: { model: 'pi-default-model', tools: [], mcp_servers: [], skills: [], plugins: [], claude_code_version: '0', permissionMode: 'x' } } }),
  })
  await t.exec.judge(asJudge(cond), {})

  const m = JSON.parse(t.read('judges', '1', 'manifest.json'))
  assert.equal(m.model, 'openai/gpt-5.4', 'the model actually requested')
  assert.equal(m.loadedModel, 'pi-default-model', 'the model the host reported running, so a dropped alias is visible')
})

// ── live logs: stderr, attempt-start and streamed command logs ────

test('executor emits attempt-start before host finishes, classifies inner-harness failure, and writes failure to manifest', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lattice-exec-fail-'))
  mkdirSync(path.join(dir, '.lattice', 'roles'), { recursive: true })
  writeFileSync(path.join(dir, '.lattice', 'roles', 'builder.md'), 'Be careful.\n')
  const routine: Routine = {
    name: 'fail-test',
    trigger: { kind: 'manual' },
    blocks: [{ kind: 'step', id: 'work', out: ['done'], run: { kind: 'agent', role: 'builder', prompt: 'Go.' } }],
  }
  const folder = createRun(path.join(dir, '.lattice', 'runs'), routine)
  const events: RunEvent[] = []
  let sawStartWhileRunning = false
  const host: Host = {
    start: async (spec) => {
      sawStartWhileRunning = events.some((e) => e.type === 'attempt-start' && e.step === 'work')
      if (spec.stderrFile) writeFileSync(spec.stderrFile, '401 Unauthorized\n')
      return { session: '', ended: 'error', usd: 0.01, turns: 0, exitCode: 1, stderr: '401 Unauthorized', error: '401 Unauthorized' }
    },
    resume: async () => { throw new Error('unused') },
  }
  const exec = createExecutor({ repo: dir, run: folder, routine, host, harness: 'agy', judgeUsd: 0.25, ask: async () => false })
  const res = await run(routine, exec, (e) => { events.push(e); folder.append(e) })
  assert.equal(res.state, 'failed')
  assert.equal(sawStartWhileRunning, true)
  const failedAttempt = events.find((e) => e.type === 'attempt' && e.step === 'work')
  assert.ok(failedAttempt && failedAttempt.type === 'attempt')
  assert.equal(failedAttempt.attempt.failure?.code, 'harness-auth')
  const exitEv = events.find((e) => e.type === 'exit')
  assert.ok(exitEv && exitEv.type === 'exit')
  assert.equal(exitEv.failure?.code, 'harness-auth')
  const manifest = JSON.parse(readFileSync(path.join(folder.dir, 'work', '1', 'manifest.json'), 'utf8'))
  assert.equal(manifest.failure.code, 'harness-auth')
  const start = events.find((e) => e.type === 'attempt-start')
  assert.ok(start && start.type === 'attempt-start')
  assert.equal(start.dir, path.join('work', '1'))
  assert.equal(start.harness, 'agy')
})

test('executor streams command output to commands/*.log and includes tail in failing tests verdict', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lattice-exec-cmd-'))
  const routine: Routine = {
    name: 'cmd-test',
    trigger: { kind: 'manual' },
    blocks: [{
      kind: 'loop', id: 'fix',
      until: { kind: 'tests', command: 'echo "FAIL: expected 2 got 3"; exit 1', label: 'unit tests' },
      limits: { iterations: 1 },
      body: [{ kind: 'step', id: 'noop', run: { kind: 'command', command: 'echo ran' } }],
    }],
  }
  const folder = createRun(path.join(dir, '.lattice', 'runs'), routine)
  const events: RunEvent[] = []
  const host: Host = { start: async () => { throw new Error('unused') }, resume: async () => { throw new Error('unused') } }
  const exec = createExecutor({ repo: dir, run: folder, routine, host, judgeUsd: 0.25, ask: async () => false })
  const res = await run(routine, exec, (e) => { events.push(e); folder.append(e) })
  assert.equal(res.state, 'limit')
  const cmdFiles = readdirSync(path.join(folder.dir, 'commands'))
  assert.ok(cmdFiles.length >= 2)
  const combined = cmdFiles.map((f) => readFileSync(path.join(folder.dir, 'commands', f), 'utf8')).join('\n')
  assert.match(combined, /FAIL: expected 2 got 3/)
  const v = events.find((e) => e.type === 'verdict' && e.at === 'fix')
  assert.ok(v && v.type === 'verdict')
  assert.match(v.verdict.detail, /FAIL: expected 2 got 3/)
})

test('a command files a command-log event naming its stream, and reports its exit code on close', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lattice-exec-cmdlog-'))
  const routine: Routine = { name: 'c', trigger: { kind: 'manual' }, blocks: [{ kind: 'step', id: 'work', run: { kind: 'command', command: 'true' } }] }
  const folder = createRun(path.join(dir, '.lattice', 'runs'), routine)
  const host: Host = { start: async () => { throw new Error('unused') }, resume: async () => { throw new Error('unused') } }
  const exec = createExecutor({ repo: dir, run: folder, routine, host, judgeUsd: 0.25, ask: async () => false })
  const emitted: RunEvent[] = []
  const r = await exec.command('echo out; exit 2', undefined, { at: 'gate', label: 'Tests pass', emit: (e) => emitted.push(e) })
  assert.equal(r.code, 2)
  assert.match(r.output, /out/)
  assert.equal(r.logStream, 'cmd--1-Tests-pass')
  assert.deepEqual(emitted, [
    { type: 'command-log', id: 'gate', label: 'Tests pass', stream: 'cmd--1-Tests-pass' },
    { type: 'command-log', id: 'gate', label: 'Tests pass', stream: 'cmd--1-Tests-pass', exitCode: 2 },
  ])
  assert.equal(readFileSync(path.join(folder.dir, 'commands', '1-Tests-pass.log'), 'utf8'), 'out\n')
})

test('onStream hears inner-harness and command chunks, named after the log streams they belong to', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lattice-exec-stream-'))
  mkdirSync(path.join(dir, '.lattice', 'roles'), { recursive: true })
  writeFileSync(path.join(dir, '.lattice', 'roles', 'builder.md'), 'Be careful.\n')
  const routine: Routine = {
    name: 'stream-test',
    trigger: { kind: 'manual' },
    blocks: [{ kind: 'step', id: 'work', out: [], run: { kind: 'agent', role: 'builder', prompt: 'Go.' } }],
  }
  const folder = createRun(path.join(dir, '.lattice', 'runs'), routine)
  const seen: { stream: string; label: string; kind: string; chunk: string }[] = []
  const host: Host = {
    start: async (spec) => {
      spec.onOutput?.('stdout', 'hello\n')
      spec.onOutput?.('stderr', 'careful\n')
      writeFileSync(path.join(path.dirname(spec.instructionsFile), 'result.json'), JSON.stringify({ status: 'done', summary: 'ok', outputs: {} }))
      return { session: 'S1', ended: 'success', usd: 0, turns: 1 }
    },
    resume: async () => { throw new Error('unused') },
  }
  const exec = createExecutor({ repo: dir, run: folder, routine, host, judgeUsd: 0.25, ask: async () => false, onStream: (e) => seen.push(e) })
  await run(routine, exec, () => {})
  await exec.command('echo hi', undefined, { at: 'gate', label: 'tests' })
  assert.deepEqual(seen.slice(0, 2), [
    { stream: 'agent--work--1', label: 'work #1', kind: 'stdout', chunk: 'hello\n' },
    { stream: 'stderr--work--1', label: 'work #1 (stderr)', kind: 'stderr', chunk: 'careful\n' },
  ])
  assert.deepEqual(seen.at(-1), { stream: 'cmd--1-tests', label: 'tests', kind: 'command', chunk: 'hi\n' })
})

/** Polls until `check` holds, so a test never races a process starting or dying. */
async function until(check: () => boolean, ms = 5000) {
  const t0 = Date.now()
  while (!check()) {
    if (Date.now() - t0 > ms) throw new Error(`timed out after ${ms} ms`)
    await new Promise((r) => setTimeout(r, 25))
  }
}

const alive = (pid: number) => {
  try { process.kill(pid, 0); return true } catch { return false }
}

test('killing the run takes a running command and its grandchildren with it', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lattice-exec-orphan-'))
  const pidFile = path.join(dir, 'grandchild.pid')
  const victim = new URL('./fixtures/command-victim.mjs', import.meta.url).pathname
  const child = spawn('node', [victim, pidFile], { stdio: ['ignore', 'pipe', 'pipe'] })
  try {
    await until(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8').trim() !== '')
    const grandchild = Number(readFileSync(pidFile, 'utf8'))
    assert.ok(alive(grandchild), 'the command and its child are running before the kill')
    child.kill('SIGINT') // Ctrl-C: a detached command would otherwise outlive the run
    await until(() => !alive(grandchild), 5000)
  } finally {
    child.kill('SIGKILL')
  }
})

test('a command log keeps a multi-byte character split across two writes', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lattice-exec-utf8-'))
  const routine: Routine = { name: 'u', trigger: { kind: 'manual' }, blocks: [] }
  const folder = createRun(path.join(dir, '.lattice', 'runs'), routine)
  const host: Host = { start: async () => { throw new Error('unused') }, resume: async () => { throw new Error('unused') } }
  const exec = createExecutor({ repo: dir, run: folder, routine, host, judgeUsd: 0.25, ask: async () => false })
  // One ✔ (e2 9c 94) written as two chunks: the decoder must carry the partial character over.
  const r = await exec.command(
    'node -e "process.stdout.write(Buffer.from([0xe2,0x9c])); setTimeout(() => process.stdout.write(Buffer.from([0x94])), 120)"',
    undefined,
    { at: 'glyph', label: 'glyph check' },
  )
  assert.equal(r.code, 0)
  assert.equal(r.output, '✔', 'the tail the verdict sees is whole')
  assert.equal(readFileSync(path.join(folder.dir, 'commands', '1-glyph-check.log'), 'utf8'), '✔', 'and so is the log on disk')
})
