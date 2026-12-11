import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Gate, Step } from '../core/model.ts'
import { fresh, reduce } from '../demo.ts'
import { inspect, loadFailure, manifestView, maxTurnsNoLimit, money, reconcileStep, resumeCommand, shapeErrors, stepHarnessOptions, stepSettings, toggleMaxTurnsNoLimit, withModel } from './inspect.ts'

const agent: Step = { kind: 'step', id: 'work', run: { kind: 'agent', role: 'builder', model: 'haiku', budget: { usd: 0.1, turns: 3 }, prompt: 'Write notes.md' }, in: ['plan'], out: ['file'] }
const gate: Gate = { kind: 'gate', id: 'review', pass: { kind: 'tests', command: 'npm test' } }

test('a step summarises role and state, and never calls claimed work verified', () => {
  const live = { ...fresh(), states: { work: 'claimed' as const } }
  const { summary } = inspect(agent, live)
  assert.equal(summary.kind, 'Agent')
  assert.equal(summary.state, 'claimed')
  assert.match(summary.line!, /Claimed, not verified/)
  assert.doesNotMatch(summary.line!, /^Verified/)
  assert.equal(inspect(agent).summary.line, 'builder') // at rest: its role
})

test('a verified verdict says what it inspected', () => {
  const live = { ...fresh(), verdicts: { review: { pass: true, authority: 'deterministic' as const, detail: 'exit 0', inspects: ['files' as const] } } }
  assert.match(inspect(gate, live).summary.line!, /Verified.*files/)
  // A model's pass is a claim, not a verification, and says what it saw.
  const judged = { ...fresh(), verdicts: { review: { pass: true, authority: 'llm' as const, detail: '0.9', inspects: ['transcript' as const] } } }
  assert.match(inspect(gate, judged).summary.line!, /not verified.*transcript/)
  assert.doesNotMatch(inspect(gate, judged).summary.line!, /^Verified/)
})

test('details list the definition fields', () => {
  const rows = Object.fromEntries(inspect(agent).details)
  assert.equal(rows.Role, 'builder')
  assert.equal(rows.Model, 'haiku')
  assert.equal(rows.Budget, '$0.10, 3 turns')
  assert.equal(rows.Prompt, 'Write notes.md')
  assert.equal(rows.Reads, 'plan')
  assert.equal(rows.Writes, 'file')
  assert.equal('Effort' in rows, true)
})

test('engineering lists attempts with cost and how they ended, and only this block\'s issues', () => {
  const live = { ...fresh(), attempts: { work: { n: 2, session: 's-2', usd: 0.0123, dir: 'work/2', ended: 'success' } } }
  const issues = [{ level: 'error' as const, at: 'work', rule: 'r', message: 'm' }, { level: 'warning' as const, at: 'other', rule: 'r', message: 'm' }]
  const { engineering } = inspect(agent, live, issues)
  assert.deepEqual(engineering.attempts, [{ n: 1 }, { n: 2, usd: 0.0123, ended: 'success', session: 's-2' }])
  assert.equal(engineering.issues.length, 1)
})

test('money always has two decimals', () => {
  const rows = Object.fromEntries(inspect({ ...agent, run: { ...agent.run, budget: { usd: 0.1 } } as Step['run'] }).details)
  assert.equal(rows.Budget, '$0.10')
  assert.equal(money(0.4), '$0.40')
  assert.equal(money(5), '$5.00')
})

test('shape errors are the issues that keep a routine off the canvas', () => {
  const shape = { level: 'error' as const, at: 'routine', rule: 'shape', message: 'routine: blocks must be an array of blocks' }
  const other = { level: 'error' as const, at: 'x', rule: 'unknown-ref', message: 'x' }
  assert.deepEqual(shapeErrors([other, shape]), [shape])
  assert.deepEqual(shapeErrors([other]), [])
})

test('a judge gate or loop lists its judge sessions in engineering under judges/<n>', () => {
  const judgeGate: Gate = { kind: 'gate', id: 'check', pass: { kind: 'judge', criteria: ['good'], inspects: ['files'] } }
  let live = fresh()
  live = reduce(live, { type: 'verdict', at: 'check', verdict: { pass: false, authority: 'llm', detail: 'no', judge: { n: 1, usd: 0.0015, session: 'j-1', ended: 'success' } } })
  live = reduce(live, { type: 'verdict', at: 'check', verdict: { pass: true, authority: 'llm', detail: 'ok', judge: { n: 2, usd: 0.0018, session: 'j-2', ended: 'success' } } })
  assert.deepEqual(inspect(judgeGate, live).engineering.attempts, [
    { n: 1, dir: 'judges', usd: 0.0015, ended: 'success', session: 'j-1' },
    { n: 2, dir: 'judges', usd: 0.0018, ended: 'success', session: 'j-2' },
  ])
})

test('a manifest keeps the role\'s plugin apart from the person\'s own setup', () => {
  const m = {
    settings: 'isolated', role: 'builder',
    loaded: { model: 'm', tools: ['Bash', 'Read'], plugins: [{ name: 'lattice-role-builder' }, { name: 'stripe' }], mcp_servers: [{ name: 'mem0', status: 'connected' }] },
  }
  assert.deepEqual(manifestView(m), {
    model: 'm', rolePlugin: 'lattice-role-builder', plugins: ['stripe'], servers: ['mem0'], tools: ['Bash', 'Read'],
    heading: 'Your Claude Code setup (1 plugin, 2 tools)',
    note: "Sessions load your setup plus the role's skills; your personal CLAUDE.md stays out.",
  })
})

test('the setup note never claims what the session did not do', () => {
  const loaded = { tools: ['Read'], plugins: [{ name: 'stripe' }] }
  // A judge runs in safe mode: Claude Code still lists installed plugins, but loads none, so they are not counted.
  const judge = manifestView({ settings: 'safe', loaded })!
  assert.deepEqual([judge.heading, judge.note, judge.plugins], ['Judge session setup (1 tool)', 'Judges run in safe mode, without your setup.', []])
  assert.equal(manifestView({ settings: 'inherit', loaded })!.note, 'This session inherited your whole setup, your personal CLAUDE.md included.')
  assert.equal(manifestView(undefined), undefined)
  assert.equal(manifestView({ loaded: 3 }), undefined)
})

test('manifestView and resumeCommand adapt to pi and agy harnesses', () => {
  const pi = manifestView({ harness: 'pi', settings: 'isolated', loaded: { model: 'openai/gpt-5.4', tools: ['read', 'bash'], plugins: [], mcp_servers: [] } })
  assert.match(pi?.heading ?? '', /pi setup/)
  assert.equal(resumeCommand({ harness: 'pi', session: 's-pi' }), 'pi --session s-pi')
  assert.equal(resumeCommand({ harness: 'agy', session: 's-agy' }), 'agy --resume s-agy')
  assert.equal(resumeCommand({ harness: 'claude', session: 's-cl' }), 'claude --resume s-cl')
  assert.equal(resumeCommand(undefined, 's-fallback'), 'claude --resume s-fallback')
})

test('a load failure names the file once', () => {
  assert.equal(loadFailure('a.json', 'Unexpected end of JSON input'), 'a.json: Unexpected end of JSON input')
  assert.equal(loadFailure('a.ts', 'a.ts has no default export: export default a Routine'), 'a.ts has no default export: export default a Routine')
})

test('a failed judge verdict still names what it inspected', () => {
  const g: Gate = { kind: 'gate', id: 'check', pass: { kind: 'judge', criteria: ['good'], inspects: ['files'] } }
  const live = { ...fresh(), states: { check: 'failed' as const }, verdicts: { check: { pass: false, authority: 'llm' as const, detail: 'scored 0.10', inspects: ['files' as const] } } }
  assert.equal(inspect(g, live).summary.line, 'Failed: scored 0.10 · inspected files')
  // A gate that stops the run logs the verdict's own detail as the reason: said once.
  const stopped = { ...live, exits: { check: { state: 'failed', reason: 'scored 0.10' } } }
  assert.equal(inspect(g, stopped).summary.reason, undefined)
})

test('a failed step shows its reason in the summary', () => {
  const live = { ...fresh(), states: { work: 'failed' as const }, exits: { work: { state: 'failed', reason: 'Error: step work attempt 1: hit its turn budget' } } }
  assert.equal(inspect(agent, live).summary.reason, 'hit its turn budget')
  assert.equal(inspect(agent, live).summary.line, undefined) // not the bare role name under the reason
})

test('details show step harness or run default, and stepHarnessOptions follows the chosen harness', () => {
  assert.equal(Object.fromEntries(inspect(agent).details).Harness, 'run default')
  const piStep: Step = { ...agent, run: { ...agent.run, harness: 'pi' } as Step['run'] }
  assert.equal(Object.fromEntries(inspect(piStep).details).Harness, 'pi')

  const harnesses = [
    { id: 'claude' as const, label: 'Claude', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] as const, models: [{ id: 'haiku', label: 'Haiku' }] },
    { id: 'pi' as const, label: 'pi', efforts: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const, models: [{ id: 'opencode-go/deepseek-v4.1-flash', label: 'deepseek-v4.1-flash', provider: 'opencode-go' }] },
  ]
  const forPi = stepHarnessOptions('pi', harnesses as never)
  assert.deepEqual(forPi.models.map((m) => m.id), ['opencode-go/deepseek-v4.1-flash'])
  assert.ok(forPi.efforts.includes('off'))

  const forClaude = stepHarnessOptions('claude', harnesses as never)
  assert.deepEqual(forClaude.models.map((m) => m.id), ['haiku'])
  assert.ok(!forClaude.efforts.includes('off'))

  const forDefault = stepHarnessOptions(undefined, harnesses as never)
  assert.deepEqual(forDefault.models.map((m) => m.id), ['haiku', 'opencode-go/deepseek-v4.1-flash'])
  assert.ok(forDefault.efforts.includes('off'))
})

test('Max turns "No limit" toggle starts on when unset and unsets budget.turns when switched on', () => {
  assert.equal(maxTurnsNoLimit(undefined, false), true)
  assert.equal(maxTurnsNoLimit(undefined, true), false)
  assert.equal(maxTurnsNoLimit(10, false), false)

  // Turning off from unset lets the user type a number without saving yet
  assert.deepEqual(toggleMaxTurnsNoLimit(undefined, false), { editingCustom: true, unset: false })
  // Turning back on while editing with no saved value returns to No limit on without a redundant save
  assert.deepEqual(toggleMaxTurnsNoLimit(undefined, true), { editingCustom: false, unset: false })
  // Turning on when a turn cap is set unsets budget.turns
  assert.deepEqual(toggleMaxTurnsNoLimit(10, false), { editingCustom: false, unset: true })
})

const twoHarnesses = [
  { id: 'claude' as const, label: 'Claude', efforts: ['low', 'medium', 'high'] as const, models: [{ id: 'haiku', label: 'Haiku' }, { id: 'sonnet', label: 'Sonnet' }] },
  { id: 'pi' as const, label: 'pi', efforts: ['off', 'minimal', 'low', 'medium', 'high'] as const, models: [{ id: 'opencode-go/deepseek-v4.1-flash', label: 'deepseek-v4.1-flash', provider: 'opencode-go' }] },
]

test('a step keeps only a model and reasoning level its new harness offers', () => {
  const pi = { model: 'opencode-go/deepseek-v4.1-flash', effort: 'off' as const }
  // Same harness: nothing is dropped.
  assert.deepEqual(reconcileStep(pi, 'pi', twoHarnesses as never), pi)
  // claude lists neither the model nor `off`.
  assert.deepEqual(reconcileStep(pi, 'claude', twoHarnesses as never), {})
  // The level survives where both harnesses offer it.
  assert.deepEqual(reconcileStep({ model: 'haiku', effort: 'high' }, 'pi', twoHarnesses as never), { effort: 'high' })
  // Back to the run default, every harness is in play, so both stay.
  assert.deepEqual(reconcileStep(pi, undefined, twoHarnesses as never), pi)
  // Without a harness list there is nothing to check against.
  assert.deepEqual(reconcileStep(pi, 'claude'), pi)
})

test('a model list keeps a step value the harness no longer lists, last', () => {
  const models = [{ id: 'haiku', label: 'Haiku' }]
  assert.deepEqual(withModel(models, 'haiku'), models)
  assert.deepEqual(withModel(models, 'gone'), [{ id: 'haiku', label: 'Haiku' }, { id: 'gone', label: 'gone' }])
  assert.deepEqual(withModel(models, undefined), models)
})

test('the canvas line names what a step set for itself, and says nothing when all of it is a run default', () => {
  const run = (extra: Record<string, unknown>) => ({ kind: 'agent' as const, role: 'builder', ...extra })
  assert.equal(stepSettings(run({})), undefined)
  assert.equal(stepSettings(run({ harness: 'pi' })), 'pi')
  // The model reads as its label, in the words the Inspector and Preflight use.
  assert.equal(stepSettings(run({ harness: 'pi', model: 'opencode-go/deepseek-v4.1-flash', effort: 'high' }), twoHarnesses as never), 'pi · deepseek-v4.1-flash · High')
  // A model no harness lists still shows, as its id.
  assert.equal(stepSettings(run({ model: 'custom-1' }), twoHarnesses as never), 'custom-1')
  assert.equal(stepSettings(run({ effort: 'xhigh' })), 'Extra high')
})
