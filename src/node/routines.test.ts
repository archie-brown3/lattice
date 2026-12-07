import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { Routine } from '../core/model.ts'
import { loadCalls, loadRoutine } from './routines.ts'

const project = () => mkdtempSync(path.join(tmpdir(), 'lattice-routines-'))
const put = (dir: string, rel: string, r: unknown) => {
  const file = path.join(dir, rel)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, rel.endsWith('.json') ? JSON.stringify(r) : `export default ${JSON.stringify(r)}\n`)
  return file
}
const step = (id: string, extra: object = {}) => ({ kind: 'step', id, run: { kind: 'command', command: 'true' }, ...extra })
const routine = (name: string, blocks: unknown[], extra: object = {}) => ({ name, trigger: { kind: 'manual' }, blocks, ...extra }) as Routine
const call = (id: string, to: string, extra: object = {}) => ({ kind: 'call', id, routine: to, ...extra })

test('loadRoutine reads json and ts, and names a file with no routine', async () => {
  const dir = project()
  const r = routine('x', [step('s')])
  assert.equal((await loadRoutine(put(dir, 'a.json', r))).name, 'x')
  assert.equal((await loadRoutine(put(dir, 'a.ts', r))).name, 'x')
  writeFileSync(path.join(dir, 'arr.json'), '[]')
  await assert.rejects(loadRoutine(path.join(dir, 'arr.json')), /must contain a JSON Routine object/)
  writeFileSync(path.join(dir, 'none.ts'), 'export const x = 1\n')
  await assert.rejects(loadRoutine(path.join(dir, 'none.ts')), /no default export/)
})

test('loadCalls loads every callee once, keyed by its normalised path, through callees of callees', async () => {
  const dir = project()
  put(dir, 'r/leaf.json', routine('leaf', [step('s')]))
  put(dir, 'r/mid.json', routine('mid', [call('down', 'r/leaf.json')]))
  const top = routine('top', [call('a', 'r/mid.json'), call('b', './r/leaf.json')])
  const { calls, issues } = await loadCalls(top, dir)
  assert.deepEqual(issues, [])
  assert.deepEqual(Object.keys(calls).sort(), ['r/leaf.json', 'r/mid.json'])
  assert.equal(calls['r/mid.json']!.name, 'mid')
})

test('loadCalls loads calls inside map bodies and branch cases', async () => {
  const dir = project()
  put(dir, 'x.json', routine('x', [step('s')]))
  const top = routine('top', [
    { kind: 'map', id: 'm', over: 'in.list', as: 'i', max: 2, body: [call('inmap', 'x.json')] },
    { kind: 'branch', id: 'b', on: 'in.k', cases: { a: [call('incase', 'x.json')] } },
  ])
  const { calls } = await loadCalls(top, dir)
  assert.deepEqual(Object.keys(calls), ['x.json'])
})

test('a missing callee is reported at the call, with the load error', async () => {
  const { calls, issues } = await loadCalls(routine('top', [call('c', 'nope.json')]), project())
  assert.deepEqual(calls, {})
  assert.equal(issues.length, 1)
  assert.partialDeepStrictEqual(issues[0], { level: 'error', rule: 'call-missing', at: 'c' })
  assert.match(issues[0]!.message, /nope\.json/)
})

test('a cycle is reported with its chain, naming the root through self', async () => {
  const dir = project()
  put(dir, 'a.json', routine('a', [call('to-b', 'b.json')]))
  put(dir, 'b.json', routine('b', [call('to-a', 'a.json')]))
  const a = await loadRoutine(path.join(dir, 'a.json'))
  const { issues } = await loadCalls(a, dir, 'a.json')
  const cycle = issues.filter((i) => i.rule === 'call-cycle')
  assert.equal(cycle.length, 1)
  assert.equal(cycle[0]!.at, 'to-a')
  assert.match(cycle[0]!.message, /a\.json → b\.json → a\.json/)
})

test('with keys must match the callee inputs, both ways', async () => {
  const dir = project()
  put(dir, 'k.json', routine('k', [step('s', { in: ['topic'] })], { inputs: ['topic', 'depth'] }))
  const { issues } = await loadCalls(routine('top', [step('t', { out: ['x'] }), call('c', 'k.json', { with: { topic: 't.x', extra: 't.x' } })]), dir)
  const msgs = issues.filter((i) => i.rule === 'call-inputs').map((i) => i.message)
  assert.equal(msgs.length, 2)
  assert.ok(msgs.some((m) => /extra/.test(m)), 'a with key the callee does not take')
  assert.ok(msgs.some((m) => /depth/.test(m)), 'a callee input nobody passes')
})

test('a callee that fails its own validation is reported with its path', async () => {
  const dir = project()
  put(dir, 'bad.json', routine('bad', [{ kind: 'loop', id: 'l', body: [], until: { kind: 'iterations', n: 1 }, limits: { iterations: 0 } }]))
  const { issues } = await loadCalls(routine('top', [call('c', 'bad.json')]), dir)
  const bad = issues.find((i) => i.rule === 'call-invalid')
  assert.ok(bad)
  assert.match(bad.message, /^bad\.json: /)
  assert.equal(bad.at, 'c')
})

test('a path that climbs out of the project is not loaded', async () => {
  const { calls, issues } = await loadCalls(routine('top', [call('c', '../outside.json')]), project())
  assert.deepEqual(calls, {})
  assert.equal(issues[0]?.rule, 'call-missing')
})
