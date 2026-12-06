import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ago, api, firstOpenable, parseRoute, routeSearch, runBase, stem } from './client.ts'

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
