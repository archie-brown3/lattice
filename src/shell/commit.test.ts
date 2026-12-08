import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { RoutineDetail } from '../api-types.ts'
import type { Routine } from '../core/model.ts'
import { createCommits, type Save } from './commit.ts'

const routine = (name: string): Routine => ({ name, trigger: { kind: 'manual' }, blocks: [] })
const base = (version: string, name = 'a') => ({ version, routine: routine(name) })
/** What the PUT answers with: the file as it now reads. */
const detail = (version: string, saved: Routine): RoutineDetail => ({ file: 'a.json', name: saved.name, editable: true, errors: 0, warnings: 0, issues: [], version, routine: saved })

/** A server that records every PUT and answers with the version read back. */
function server(versions = ['v2', 'v3', 'v4']) {
  const puts: { base: string; name: string; undo?: boolean }[] = []
  let n = 0
  const save: Save = async (from, next, o) => {
    puts.push({ base: from, name: next.name, ...(o.undo ? { undo: true } : {}) })
    await new Promise((r) => setTimeout(r, 1)) // a real round trip: the queue must be what orders these
    return detail(versions[n++] ?? `v${n + 1}`, next)
  }
  return { save, puts }
}

const rename = (suffix: string) => (r: Routine) => ({ routine: { ...r, name: r.name + suffix } })

test('two back-to-back edits both land: the second starts from the version the first saved', async () => {
  const { save, puts } = server()
  const commits = createCommits(save)
  commits.setBase(base('v1'))

  // No waiting between them: both are queued off the same render, as a blur-save and a Remove are.
  const first = commits.apply(rename('!'))
  const second = commits.apply(rename('?'))
  const [a, b] = await Promise.all([first, second])

  assert.equal(a.ok, true)
  assert.equal(b.ok, true)
  assert.deepEqual(puts, [{ base: 'v1', name: 'a!' }, { base: 'v2', name: 'a!?' }])
  assert.equal(commits.current()?.version, 'v3')
  assert.equal(commits.current()?.routine.name, 'a!?')
})

test('an edit is judged against the newest routine, not the one the click came from', async () => {
  const { save } = server()
  const commits = createCommits(save)
  commits.setBase(base('v1'))
  // Each job appends to whatever the routine is when it runs: with a stale closure the second would drop the first.
  const seen: string[] = []
  const note = (tag: string) => (r: Routine) => { seen.push(`${tag}:${r.name}`); return { routine: { ...r, name: `${r.name}${tag}` } } }
  await Promise.all([commits.apply(note('A')), commits.apply(note('B'))])
  assert.deepEqual(seen, ['A:a', 'B:aA'])
})

test('a refused save does not stall the queue, and the next edit starts from the reloaded version', async () => {
  let call = 0
  const save: Save = async (_from, next) => {
    call += 1
    if (call === 1) throw new Error('This routine changed while you were editing. It has been reloaded.')
    return detail('v9', next)
  }
  const commits = createCommits(save)
  commits.setBase(base('v1'))

  const failed = commits.apply(rename('!'))
  // What a reload does while the first job is in flight: the base moves on, and the queued edit must follow it.
  commits.setBase(base('v9', 'reloaded'))
  const next = commits.apply(rename('?'))
  const [a, b] = await Promise.all([failed, next])

  assert.deepEqual([a.ok, a.error], [false, 'This routine changed while you were editing. It has been reloaded.'])
  assert.equal(b.ok, true)
  assert.equal(commits.current()?.routine.name, 'reloaded?')
})

test('an edit that would introduce an error never reaches the server', async () => {
  const { save, puts } = server()
  const commits = createCommits(save)
  commits.setBase(base('v1'))
  const res = await commits.apply(() => ({ error: 'A step needs a name' }))
  assert.deepEqual([res.ok, res.error], [false, 'A step needs a name'])
  assert.equal(puts.length, 0)
  assert.equal(commits.current()?.version, 'v1')
})

test('with nothing to save onto, an edit is refused without a message and without a request', async () => {
  const { save, puts } = server()
  const commits = createCommits(save)
  commits.setBase(undefined)
  const res = await commits.apply(rename('!'))
  assert.deepEqual([res.ok, res.error], [false, undefined])
  assert.equal(puts.length, 0)
})

test('an undo is sent as the old routine on top of the newest version, flagged as an undo', async () => {
  const { save, puts } = server()
  const commits = createCommits(save)
  commits.setBase(base('v1'))
  const res = await commits.apply(() => ({ routine: routine('restored') }), { undo: true })
  assert.equal(res.ok, true)
  assert.deepEqual(puts, [{ base: 'v1', name: 'restored', undo: true }])
  assert.equal(res.before?.routine.name, 'a')
})
