import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ago, api, duration, firstOpenable, forEnv, gitMismatchWarning, harnessOptions, matchProjectOnTarget, parseRoute, reconcileStart, reconcileTarget, remoteResumeCommand, routeSearch, routineFile, runBase, startRules, stem,
} from './client.ts'

test('useRoute reads and writes the search params', () => {
  assert.deepEqual(parseRoute(''), { view: 'design' })
  assert.deepEqual(parseRoute('?project=p1&view=runs&run=r1&node=work'), { project: 'p1', view: 'runs', run: 'r1', node: 'work' })
  assert.deepEqual(parseRoute('?view=nonsense'), { view: 'design' })
  assert.equal(routeSearch({ project: 'p1', view: 'design', routine: 'a b.json' }), '?project=p1&routine=a+b.json')
  assert.equal(routeSearch({ view: 'runs', project: 'p1', run: 'r1' }), '?project=p1&view=runs&run=r1')
  assert.equal(routeSearch({ view: 'design' }), '')
  const r = { project: 'p', view: 'runs', run: 'x', node: 'n' } as const
  assert.deepEqual(parseRoute(routeSearch(r)), r)
})

test('runBase encodes ids', () => {
  assert.equal(runBase('p 1', 'a/b'), '/api/projects/p%201/runs/a%2Fb/')
})

/** Records what the client sends. */
function stubFetch(reply: { status?: number; body?: unknown } = {}) {
  const sent: { url: string; init: RequestInit }[] = []
  const real = globalThis.fetch
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    sent.push({ url: String(url), init })
    return new Response(JSON.stringify(reply.body ?? {}), { status: reply.status ?? 200 })
  }) as typeof fetch
  return { sent, restore: () => { globalThis.fetch = real } }
}
const header = (init: RequestInit, name: string) => new Headers(init.headers).get(name)

test('writes always send application/json, even without a body', async () => {
  const f = stubFetch()
  try {
    await api.stop('p', 'r')
    await api.removeProject('p')
    await api.start('p', 'a.json', 'agy')
    for (const s of f.sent) assert.equal(header(s.init, 'content-type'), 'application/json', `${s.init.method} ${s.url}`)
    assert.equal(f.sent[0]!.url, '/api/projects/p/runs/r/stop')
    assert.deepEqual(JSON.parse(f.sent[2]!.init.body as string), { file: 'a.json', harness: 'agy' })
  } finally { f.restore() }
})

test('api.harnesses fetches /api/harnesses and api.start sends model and effort when set', async () => {
  const f = stubFetch({ body: [] })
  try {
    await api.harnesses()
    await api.start('p', 'a.json', { harness: 'pi', model: 'openai/gpt-5.4', effort: 'high' })
    await api.start('p', 'a.json', { harness: 'pi' })
    assert.equal(f.sent[0]!.url, '/api/harnesses')
    assert.deepEqual(JSON.parse(f.sent[1]!.init.body as string), { file: 'a.json', harness: 'pi', model: 'openai/gpt-5.4', effort: 'high' })
    assert.deepEqual(JSON.parse(f.sent[2]!.init.body as string), { file: 'a.json', harness: 'pi' })
  } finally { f.restore() }
})

test('reconcileStart resets model on harness switch and drops unsupported effort', () => {
  const harnesses = [
    { id: 'claude' as const, label: 'Claude', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] as const, models: [{ id: 'sonnet', label: 'Sonnet' }] },
    { id: 'pi' as const, label: 'pi', efforts: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const, models: [{ id: 'openai/gpt-5.4', label: 'gpt-5.4', provider: 'openai' }] },
  ]
  assert.deepEqual(
    reconcileStart({ harness: 'pi', model: 'openai/gpt-5.4', effort: 'off' }, 'claude', harnesses as any),
    { harness: 'claude' },
  )
  assert.deepEqual(
    reconcileStart({ harness: 'pi', model: 'openai/gpt-5.4', effort: 'high' }, 'claude', harnesses as any),
    { harness: 'claude', effort: 'high' },
  )
})

test('harnessOptions offers every harness until the target says which it has', () => {
  assert.deepEqual(harnessOptions(undefined).map((h) => [h.id, h.available]), [['claude', true], ['agy', true], ['pi', true]])
  // An empty answer says nothing, so nothing is ruled out.
  assert.deepEqual(harnessOptions([]).map((h) => h.available), [true, true, true])
  const vps = [{ id: 'claude', label: 'Claude', efforts: [], models: [] }, { id: 'pi', label: 'pi', efforts: [], models: [] }]
  assert.deepEqual(harnessOptions(vps as any).map((h) => [h.id, h.available]), [['claude', true], ['agy', false], ['pi', true]])
})

test('reconcileTarget keeps a model the new environment advertises and drops one it never listed', () => {
  const claude = (models: string[]) => [{ id: 'claude', label: 'Claude', efforts: ['low', 'medium', 'high'], models: models.map((id) => ({ id, label: id })) }]
  const here = claude(['sonnet', 'opus'])
  const vps = claude(['haiku'])
  // Same harness, model advertised there too: everything stays.
  assert.deepEqual(reconcileTarget({ harness: 'claude', model: 'sonnet', effort: 'high' }, here as any), { harness: 'claude', model: 'sonnet', effort: 'high' })
  // Same harness, model the target never advertised: the model goes, the reasoning level it takes stays.
  assert.deepEqual(reconcileTarget({ harness: 'claude', model: 'sonnet', effort: 'high' }, vps as any), { harness: 'claude', effort: 'high' })
  // A harness the target does not have: fall back to one it does, and drop the model that belonged to the other harness.
  assert.deepEqual(reconcileTarget({ harness: 'pi', model: 'openai/gpt-5.4', effort: 'off' }, vps as any), { harness: 'claude' })
  // Nothing known yet: nothing is dropped on a guess.
  assert.deepEqual(reconcileTarget({ harness: 'pi', model: 'openai/gpt-5.4', effort: 'off' }, undefined), { harness: 'pi', model: 'openai/gpt-5.4', effort: 'off' })
})

test('a model kept while the target is unknown is dropped once its list arrives', () => {
  // The first render after picking "On: VPS" may be before the peer has answered: nothing is guessed then.
  const unknown = reconcileTarget({ harness: 'pi', model: 'openai/gpt-5.4', effort: 'high' }, undefined)
  assert.deepEqual(unknown, { harness: 'pi', model: 'openai/gpt-5.4', effort: 'high' })
  // When the target's list lands, the same reconcile — run again on submit — drops what it never advertised.
  const vps = [{ id: 'pi', label: 'pi', efforts: ['high'], models: [{ id: 'anthropic/claude-haiku', label: 'haiku' }] }]
  assert.deepEqual(reconcileTarget(unknown, vps as any), { harness: 'pi', effort: 'high' })
  // Reconciling twice is the same as doing it once: submitting cannot quietly change a lawful choice.
  const twice = reconcileTarget(reconcileTarget({ harness: 'pi', model: 'anthropic/claude-haiku', effort: 'high' }, vps as any), vps as any)
  assert.deepEqual(twice, { harness: 'pi', model: 'anthropic/claude-haiku', effort: 'high' })
})

test('a failed call throws the server\'s message', async () => {
  const f = stubFetch({ status: 404, body: { error: 'no project p' } })
  try { await assert.rejects(api.routines('p'), /no project p/) } finally { f.restore() }
})

test('ago says how long ago in coarse units', () => {
  const now = Date.parse('2026-12-06T12:00:00Z')
  const at = (s: number) => new Date(now - s * 1000).toISOString()
  assert.equal(ago(at(5), now), 'just now')
  assert.equal(ago(at(180), now), '3m ago')
  assert.equal(ago(at(7200), now), '2h ago')
  assert.equal(ago(at(3 * 86400), now), '3d ago')
  assert.equal(ago('not a date', now), '')
})

test('routines list by file name without the extension', () => {
  assert.equal(stem('fix-the-tests.json'), 'fix-the-tests')
  assert.equal(stem('a.b.ts'), 'a.b')
})

test('a project opens on the first routine that loads and has no errors, else the first', () => {
  const r = (file: string, errors = 0, loadError?: string) => ({ file, name: file, editable: true, errors, warnings: 0, ...(loadError ? { loadError } : {}) })
  assert.equal(firstOpenable([r('a.json', 0, 'bad json'), r('b.json', 2), r('c.json')])?.file, 'c.json')
  assert.equal(firstOpenable([r('a.json', 1), r('b.json', 2)])?.file, 'a.json')
  assert.equal(firstOpenable([]), undefined)
})

test('a run finds the routine file it came from by name, and says nothing when it cannot tell', () => {
  const r = (file: string, name: string) => ({ file, name, editable: true, errors: 0, warnings: 0 })
  assert.equal(routineFile([r('a.json', 'alpha'), r('b.json', 'beta')], 'beta'), 'b.json')
  assert.equal(routineFile([r('copy.json', 'alpha'), r('alpha.json', 'alpha')], 'alpha'), 'alpha.json')
  assert.equal(routineFile([r('x.json', 'alpha'), r('y.json', 'alpha')], 'alpha'), undefined)
  assert.equal(routineFile([r('a.json', 'alpha')], 'gone'), undefined)
  assert.equal(routineFile(undefined, 'alpha'), undefined)
})

test('starting confirms when the ceiling is unknown, unbounded or above $5, and not below', () => {
  const d = (usd: number | null | undefined, errors = 0) => ({
    file: 'a.json', name: 'a', editable: true, errors, warnings: 0, routine: { name: 'a', trigger: { kind: 'manual' as const }, blocks: [] },
    issues: errors ? [{ level: 'error' as const, at: 'x', rule: 'r', message: 'm' }] : [],
    ...(usd === undefined ? {} : { ceiling: { usd, unbounded: [] } }),
  })
  assert.deepEqual(startRules(d(0.3)), { canStart: true })
  assert.deepEqual(startRules(d(5)), { canStart: true })
  assert.deepEqual(startRules(d(7)), { canStart: true, confirm: 'This run could spend up to $7.00. Start?' })
  assert.deepEqual(startRules(d(null)), { canStart: true, confirm: 'This run has no spending ceiling. Start?' })
  assert.equal(startRules(d(undefined)).confirm, 'This run has no spending ceiling. Start?')
  assert.equal(startRules(d(0.3, 1)).canStart, false)
  assert.equal(startRules(undefined).canStart, false)
})

test('a run\'s duration is known only once it has ended', () => {
  assert.equal(duration('2026-12-06T12:00:00Z', '2026-12-06T12:01:05Z'), '1:05')
  assert.equal(duration('2026-12-06T12:00:00Z', undefined), undefined)
})

test('route encodes non-local env and drops default local env', () => {
  assert.deepEqual(parseRoute('?env=vps&project=duet&view=runs&run=r1'), { env: 'vps', project: 'duet', view: 'runs', run: 'r1' })
  assert.deepEqual(parseRoute('?env=local&project=duet'), { project: 'duet', view: 'design' })
  assert.equal(routeSearch({ env: 'local', project: 'duet', view: 'design' }), '?project=duet')
  assert.equal(routeSearch({ env: 'vps', project: 'duet', view: 'design' }), '?env=vps&project=duet')
})

test('route carries the log tab and chosen stream', () => {
  const r = { project: 'p', view: 'runs', run: 'r1', tab: 'logs', stream: 'harness' } as const
  assert.deepEqual(parseRoute('?project=p&view=runs&run=r1&tab=logs&stream=harness'), r)
  assert.deepEqual(parseRoute(routeSearch(r)), r)
  assert.equal(routeSearch({ project: 'p', view: 'runs', run: 'r1' }), '?project=p&view=runs&run=r1', 'the canvas tab is the default')
  assert.deepEqual(parseRoute('?tab=nonsense'), { view: 'design' })
})

test('forEnv and runBase prefix remote environment calls under /api/env/:id', async () => {
  assert.equal(runBase('p 1', 'a/b', 'local'), '/api/projects/p%201/runs/a%2Fb/')
  assert.equal(runBase('p 1', 'a/b', 'vps'), '/api/env/vps/projects/p%201/runs/a%2Fb/')
  const f = stubFetch({ body: [] })
  try {
    await forEnv('local').projects()
    await forEnv('vps').projects()
    await forEnv('vps').start('duet', 'loop.json', { harness: 'pi' })
    await forEnv('vps').harnesses()
    assert.equal(f.sent[0]!.url, '/api/projects')
    assert.equal(f.sent[1]!.url, '/api/env/vps/projects')
    assert.equal(f.sent[2]!.url, '/api/env/vps/projects/duet/runs')
    assert.equal(f.sent[3]!.url, '/api/env/vps/harnesses')
  } finally { f.restore() }
})

test('log calls use the same environment-aware base as every other call', async () => {
  const f = stubFetch({ body: [] })
  try {
    await forEnv('vps').logs('duet', 'r1')
    await forEnv('vps').logChunk('duet', 'r1', 'harness', 0)
    await forEnv('vps').logChunk('duet', 'r1', 'stderr--work--2')
    await api.logs('duet', 'r1')
    assert.equal(f.sent[0]!.url, '/api/env/vps/projects/duet/runs/r1/logs')
    assert.equal(f.sent[1]!.url, '/api/env/vps/projects/duet/runs/r1/logs/harness?offset=0')
    assert.equal(f.sent[2]!.url, '/api/env/vps/projects/duet/runs/r1/logs/stderr--work--2')
    assert.equal(f.sent[3]!.url, '/api/projects/duet/runs/r1/logs', 'local stays unprefixed')
  } finally { f.restore() }
})

test('matchProjectOnTarget matches by git remote across different folder names, then by name as a flagged guess', () => {
  const localLattice = { id: 'graph-wizard-prototype', name: 'graph-wizard-prototype', path: '/mac/gw', missing: false, git: true, gitInfo: { remote: 'github.com/archie-brown3/lattice', head: '75f3fbd', branch: 'main', dirty: false } }
  const vpsLattice = { id: 'lattice', name: 'lattice', path: '/home/archie/dev/projects/lattice', missing: false, git: true, gitInfo: { remote: 'github.com/archie-brown3/lattice', head: '59b0945', branch: 'main', dirty: false } }
  const vpsOther = { id: 'graph-wizard-prototype', name: 'graph-wizard-prototype', path: '/home/archie/other', missing: false, git: true, gitInfo: { remote: 'github.com/someone/other' } }
  // The remote is the identity, so it wins over a same-name folder.
  assert.deepEqual(matchProjectOnTarget(localLattice, [vpsOther, vpsLattice]), { project: vpsLattice, byName: false })
  // A same-name folder with a different remote is another project, not this one.
  assert.equal(matchProjectOnTarget(localLattice, [vpsOther]), undefined)
  // A same-name folder whose remote cannot confirm it is offered, and marked as a guess.
  const noGitSameName = { id: 'graph-wizard-prototype', name: 'graph-wizard-prototype', path: '/home/archie/scratch/graph-wizard-prototype', missing: false, git: false }
  assert.deepEqual(matchProjectOnTarget(localLattice, [noGitSameName]), { project: noGitSameName, byName: true })

  const plainLocal = { id: 'notes', name: 'notes', path: '/mac/notes', missing: false, git: false }
  const plainVps = { id: 'notes', name: 'notes', path: '/vps/notes', missing: false, git: false }
  assert.deepEqual(matchProjectOnTarget(plainLocal, [plainVps]), { project: plainVps, byName: true })
  assert.equal(matchProjectOnTarget(plainLocal, [{ ...plainVps, missing: true }]), undefined)
  assert.equal(matchProjectOnTarget(plainLocal, undefined), undefined)
})

test('gitMismatchWarning flags dirty trees on either side, differing commits, and checkouts it cannot compare', () => {
  const base = { id: 'duet', name: 'duet', path: '/p', missing: false, git: true, gitInfo: { remote: 'github.com/a/duet', branch: 'main', head: '0148032', dirty: false } }
  assert.equal(gitMismatchWarning(base, { ...base }, 'VPS'), undefined)
  assert.match(gitMismatchWarning({ ...base, gitInfo: { ...base.gitInfo, dirty: true } }, base, 'VPS') ?? '', /uncommitted/i)
  // The target's own uncommitted work changes what the run reads, even when this side is clean.
  assert.match(gitMismatchWarning(base, { ...base, gitInfo: { ...base.gitInfo, dirty: true } }, 'VPS') ?? '', /VPS has uncommitted/i)
  assert.match(gitMismatchWarning(base, { ...base, gitInfo: { ...base.gitInfo, head: '9f4e924' } }, 'VPS') ?? '', /0148032.*9f4e924/)
  // No git history on one side: nothing can be compared, which is said rather than passed over in silence.
  assert.match(gitMismatchWarning({ ...base, git: false, gitInfo: undefined }, base, 'VPS') ?? '', /Can't compare checkouts.*VPS/)
  assert.match(gitMismatchWarning(base, { ...base, git: false, gitInfo: undefined }, 'VPS') ?? '', /Can't compare checkouts.*VPS/)
})

test('remoteResumeCommand wraps command in ssh when an environment ssh target is provided', () => {
  assert.equal(remoteResumeCommand('claude --resume abc', undefined, '/p'), 'claude --resume abc')
  assert.equal(
    remoteResumeCommand('claude --resume abc', 'archie@vps.ts.net', '/home/archie/dev/projects/duet'),
    "ssh archie@vps.ts.net -t 'cd /home/archie/dev/projects/duet && claude --resume abc'",
  )
  // The ssh target is the user's own text: quoted like the path, so a space or a flag cannot restart the line.
  assert.equal(remoteResumeCommand('claude --resume abc', 'archie@host one', undefined), "ssh 'archie@host one' -t 'claude --resume abc'")
  assert.equal(remoteResumeCommand('claude --resume abc', '-oProxyCommand=rm -rf /', undefined), `ssh '-oProxyCommand=rm -rf /' -t 'claude --resume abc'`)
})
