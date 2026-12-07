import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { HarnessInfo, Launcher } from '../api-types.ts'
import type { Routine } from '../core/model.ts'
import { createApi } from './api.ts'
import { addProject } from './projects.ts'
import { createRun } from './run-folder.ts'

const tmp = (what: string) => fs.mkdtempSync(path.join(os.tmpdir(), `lattice-api-${what}-`))
const routine: Routine = { name: 'tidy', trigger: { kind: 'manual' }, blocks: [{ kind: 'step', id: 'work', run: { kind: 'command', command: 'true' } }] }

const cfg = tmp('cfg')
const calls: unknown[][] = []
const releases: (() => void)[] = []
const release = () => releases.shift()!() // resolves the oldest pending prompt
const fake: Launcher = {
  async start(project, file, o) { calls.push(['start', project, file, o]); return { run: 'r1' } },
  stop(project, run) { calls.push(['stop', project, run]); return { stopped: false, reason: 'not running' } },
  prompt(project, text, file) {
    calls.push(['prompt', project, text, file])
    return new Promise((done) => { releases.push(() => done({ ok: true, summary: 'did it', file: 'tidy.json', usd: 0.1 })) })
  },
}

const servers: http.Server[] = []
const listen = async (api: ReturnType<typeof createApi>) => {
  const s = http.createServer((req, res) => api(req, res, () => { res.statusCode = 200; res.end('next') }))
  servers.push(s)
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r))
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`
}
let base = ''
before(async () => { base = await listen(createApi({ launcher: fake, configDir: cfg })) })
after(() => { for (const s of servers) s.close() })

const call = async (method: string, url: string, body?: unknown, b = base) => {
  // Writes always say they are JSON, even without a body: the server refuses anything a web page could send cross-site.
  const write = method === 'POST' || method === 'PUT' || method === 'DELETE'
  const res = await fetch(b + url, { method, ...(write ? { headers: { 'content-type': 'application/json' } } : {}), ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  const text = await res.text()
  return { status: res.status, text, json: () => JSON.parse(text) }
}
/** Sends the path exactly as given: fetch normalises `..` away, the server must still refuse it. */
const raw = (p: string) => new Promise<number>((done, fail) => {
  const u = new URL(base)
  http.get({ host: u.hostname, port: u.port, path: p }, (res) => { res.resume(); done(res.statusCode!) }).on('error', fail)
})
const project = (name: string) => {
  const dir = path.join(tmp('p'), name)
  fs.mkdirSync(dir)
  return { dir, id: addProject(dir, cfg).id }
}

test('projects can be added, listed and removed', async () => {
  const dir = path.join(tmp('p'), 'notes')
  fs.mkdirSync(dir)
  const added = await call('POST', '/api/projects', { path: dir })
  assert.equal(added.status, 200)
  const id = added.json().id
  assert.ok((await call('GET', '/api/projects')).json().some((p: { id: string }) => p.id === id))
  assert.equal((await call('POST', '/api/projects', { path: path.join(dir, 'nope') })).status, 400)
  assert.equal((await call('POST', '/api/projects', {})).status, 400)
  assert.equal((await call('DELETE', `/api/projects/${id}`)).status, 200)
  assert.ok(!(await call('GET', '/api/projects')).json().some((p: { id: string }) => p.id === id))
  assert.ok(fs.existsSync(dir), 'removing unregisters only')
})

test('the example project is one call away', async () => {
  const r = await call('POST', '/api/projects/example')
  assert.equal(r.status, 200)
  assert.equal(r.json().name, 'example')
  assert.ok(fs.existsSync(path.join(r.json().path, '.lattice', 'routines')))
})

test('routes for a missing project return 404 with the path', async () => {
  const { dir, id } = project('gone')
  fs.rmSync(dir, { recursive: true })
  for (const r of ['routines', 'runs']) {
    const res = await call('GET', `/api/projects/${id}/${r}`)
    assert.equal(res.status, 404)
    assert.ok(res.json().error.includes(dir))
  }
  assert.equal((await call('GET', '/api/projects/nobody/routines')).status, 404)
  assert.equal((await call('GET', `/api/projects/${project('ok').id}/runs/nope/log.jsonl`)).status, 404)
})

test('routines list and open, and a missing file is 404', async () => {
  const { dir, id } = project('r')
  fs.writeFileSync(path.join(dir, '.lattice/routines/tidy.json'), JSON.stringify(routine))
  assert.deepEqual((await call('GET', `/api/projects/${id}/routines`)).json().map((r: { file: string }) => r.file), ['tidy.json'])
  assert.equal((await call('GET', `/api/projects/${id}/routines/tidy.json`)).json().routine.name, 'tidy')
  assert.equal((await call('GET', `/api/projects/${id}/routines/nope.json`)).status, 404)
})

test('ids that are not safe folder names are rejected', async () => {
  const { dir, id } = project('safe')
  fs.writeFileSync(path.join(path.dirname(dir), 'secret.json'), '{"secret":true}')
  for (const p of [
    `/api/projects/${id}/runs/..%2F..%2Fetc/log.jsonl`,
    `/api/projects/${id}/runs/..%2F..%2F..%2Fsecret.json/routine.json`,
    `/api/projects/${id}/routines/..%2F..%2F..%2Fsecret.json`,
    `/api/projects/${id}/runs/x/attempts/..%2F..%2F/1`,
    `/api/projects/${id}/runs/%E0%A4%A/log.jsonl`,
  ]) {
    const res = await call('GET', p)
    assert.equal(res.status, 400, p)
    assert.ok(!res.text.includes('secret":true'))
  }
  assert.equal(await raw(`/api/projects/${id}/runs/../../etc`), 400)
  assert.equal(await raw(`/api/projects/../x`), 400)
})

test('the log route serves the file byte for byte', async () => {
  const { dir, id } = project('log')
  const run = createRun(path.join(dir, '.lattice/runs'), routine)
  run.append({ type: 'iteration', loop: 'l', n: 1 })
  fs.appendFileSync(path.join(run.dir, 'log.jsonl'), '{"seq":1,') // a torn line stays as it is
  const res = await fetch(`${base}/api/projects/${id}/runs/${run.id}/log.jsonl`)
  assert.match(res.headers.get('content-type')!, /text\/plain/)
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), fs.readFileSync(path.join(run.dir, 'log.jsonl')))
  const snap = await call('GET', `/api/projects/${id}/runs/${run.id}/routine.json`)
  assert.equal(snap.text, fs.readFileSync(path.join(run.dir, 'routine.json'), 'utf8'))
  assert.equal((await call('GET', `/api/projects/${id}/runs`)).json()[0].id, run.id)
})

test('answers append to the run\'s answers file', async () => {
  const { dir, id } = project('ans')
  const run = createRun(path.join(dir, '.lattice/runs'), routine)
  fs.writeFileSync(path.join(run.dir, 'questions.jsonl'), JSON.stringify({ id: 'q1', kind: 'approve', at: 'g', text: 'ok?' }) + '\n')
  const url = `/api/projects/${id}/runs/${run.id}`
  assert.equal((await call('GET', `${url}/questions`)).json().length, 1)
  assert.equal((await call('POST', `${url}/answers`, { id: 'q1', kind: 'approve' })).status, 400)
  assert.equal((await call('POST', `${url}/answers`, { id: 'q1', kind: 'escalation', decision: 'continue', by: 'a' })).status, 400, 'kind must match the question')
  const reply = { id: 'q1', kind: 'approve', approved: true }
  assert.equal((await call('POST', `${url}/answers`, reply)).status, 200)
  assert.deepEqual(fs.readFileSync(path.join(run.dir, 'answers.jsonl'), 'utf8'), JSON.stringify(reply) + '\n')
  assert.equal((await call('POST', `${url}/answers`, reply)).status, 409)
  assert.equal(fs.readFileSync(path.join(run.dir, 'answers.jsonl'), 'utf8').split('\n').length, 2, 'the second post wrote nothing')
  assert.equal((await call('GET', `${url}/questions`)).json().length, 0)
})

test('attempts read through the API', async () => {
  const { dir, id } = project('att')
  const run = createRun(path.join(dir, '.lattice/runs'), routine)
  fs.writeFileSync(path.join(run.attemptDir('work', 1), 'result.json'), '{"status":"done","summary":"s"}')
  const res = await call('GET', `/api/projects/${id}/runs/${run.id}/attempts/work/1`)
  assert.equal(res.json().result.summary, 's')
  assert.equal((await call('GET', `/api/projects/${id}/runs/${run.id}/attempts/work/x`)).status, 400)
})

test('start, stop and prompt go through the launcher', async () => {
  const { dir, id } = project('launch')
  fs.writeFileSync(path.join(dir, '.lattice/routines/tidy.json'), JSON.stringify(routine))
  const run = createRun(path.join(dir, '.lattice/runs'), routine)
  calls.length = 0
  assert.deepEqual((await call('POST', `/api/projects/${id}/runs`, { file: 'tidy.json' })).json(), { run: 'r1' })
  await call('POST', `/api/projects/${id}/runs`, { file: 'tidy.json', harness: 'agy' })
  assert.equal((await call('POST', `/api/projects/${id}/runs`, { file: 'tidy.json', harness: 'gpt' })).status, 400)
  assert.equal((await call('POST', `/api/projects/${id}/runs`, { file: 'nope.json' })).status, 404)
  assert.deepEqual((await call('POST', `/api/projects/${id}/runs/${run.id}/stop`)).json(), { stopped: false, reason: 'not running' })
  assert.deepEqual(calls, [
    ['start', dir, 'tidy.json', { harness: 'claude' }],
    ['start', dir, 'tidy.json', { harness: 'agy' }],
    ['stop', dir, run.id],
  ])
  const pending = call('POST', `/api/projects/${id}/prompt`, { text: 'add a gate', file: 'tidy.json' })
  await new Promise((r) => setTimeout(r, 50))
  release()
  assert.deepEqual((await pending).json(), { ok: true, summary: 'did it', file: 'tidy.json', usd: 0.1 })
  assert.deepEqual(calls.at(-1), ['prompt', dir, 'add a gate', 'tidy.json'])
  assert.equal((await call('POST', `/api/projects/${id}/prompt`, { text: '' })).status, 400)
})

test('without a launcher, start, stop and prompt answer 501', async () => {
  const b = await listen(createApi({ configDir: cfg }))
  const id = project('nolauncher').id
  for (const [url, body] of [[`/api/projects/${id}/runs`, { file: 'a.json' }], [`/api/projects/${id}/runs/r/stop`, {}], [`/api/projects/${id}/prompt`, { text: 'x' }]] as const) {
    const res = await call('POST', url, body, b)
    assert.equal(res.status, 501)
    assert.equal(res.json().error, 'start, stop and prompt need a launcher')
  }
})

test('a second prompt while one runs is refused', async () => {
  const { id } = project('busy')
  const first = call('POST', `/api/projects/${id}/prompt`, { text: 'one' })
  await new Promise((r) => setTimeout(r, 50))
  assert.equal((await call('POST', `/api/projects/${id}/prompt`, { text: 'two' })).status, 409)
  const other = project('other').id
  const second = call('POST', `/api/projects/${other}/prompt`, { text: 'elsewhere' })
  await new Promise((r) => setTimeout(r, 50))
  release() // the oldest pending prompt, 'one'
  assert.equal((await first).status, 200)
  release() // 'elsewhere': a different project was never blocked
  assert.equal((await second).status, 200)
  const third = call('POST', `/api/projects/${id}/prompt`, { text: 'three' })
  await new Promise((r) => setTimeout(r, 50))
  release()
  assert.equal((await third).status, 200, 'free again once done')
})

test('anything else under /api is 404, and outside /api goes to next', async () => {
  assert.equal((await call('GET', '/api/nope')).status, 404)
  assert.equal((await call('PUT', '/api/projects')).status, 404)
  assert.equal((await call('GET', '/index.html')).text, 'next')
})

/** Sends a request with exactly these headers; fetch will not let a test choose Host. */
const send = (method: string, p: string, headers: Record<string, string>, body = '') => new Promise<number>((done, fail) => {
  const u = new URL(base)
  const req = http.request({ host: u.hostname, port: u.port, path: p, method, headers }, (res) => { res.resume(); done(res.statusCode!) })
  req.on('error', fail)
  req.end(body)
})

test('a POST or DELETE that is not application/json is refused with 415', async () => {
  const { id } = project('csrf')
  const start = JSON.stringify({ file: 'tidy.json' })
  const launched = calls.length
  // What a web page can send cross-site without a preflight.
  for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x']) {
    assert.equal(await send('POST', `/api/projects/${id}/runs`, { 'content-type': type }, start), 415, type)
  }
  assert.equal(await send('POST', `/api/projects/${id}/runs`, {}, start), 415, 'no content-type')
  assert.equal(await send('DELETE', `/api/projects/${id}`, { 'content-type': 'text/plain' }), 415)
  assert.equal(calls.length, launched, 'nothing reached the launcher')
  // JSON, with a charset, still goes through.
  assert.equal(await send('POST', `/api/projects/${id}/runs/x/stop`, { 'content-type': 'application/json; charset=utf-8' }), 404)
})

test('a Host that is not the local machine is refused with 403 (DNS rebinding)', async () => {
  const json = { 'content-type': 'application/json' }
  for (const host of ['evil.example', 'evil.example:4317', 'localhost.evil.example', '127.0.0.1.evil.example', '10.0.0.5:4317']) {
    assert.equal(await send('GET', '/api/projects', { host }), 403, host)
    assert.equal(await send('POST', '/api/projects', { host, ...json }, '{}'), 403, host)
  }
  for (const host of ['localhost', 'localhost:4317', '127.0.0.1:5173', '[::1]', '[::1]:8080', 'LOCALHOST:1']) {
    assert.equal(await send('GET', '/api/projects', { host }), 200, host)
  }
})

test('POST /api/pick-folder returns a picked path or cancelled, behind the JSON gate', async () => {
  let reply: { path: string } | { cancelled: true } = { path: '/tmp/picked-project' }
  const b = await listen(createApi({ configDir: cfg, pickFolder: async () => reply }))
  const ok = await call('POST', '/api/pick-folder', {}, b)
  assert.equal(ok.status, 200)
  assert.deepEqual(ok.json(), { path: '/tmp/picked-project' })
  reply = { cancelled: true }
  const cancel = await call('POST', '/api/pick-folder', {}, b)
  assert.equal(cancel.status, 200)
  assert.deepEqual(cancel.json(), { cancelled: true })
  // Still gated against non-JSON cross-site POSTs.
  const u = new URL(b)
  const status = await new Promise<number>((done, fail) => {
    const req = http.request({ host: u.hostname, port: u.port, path: '/api/pick-folder', method: 'POST', headers: { 'content-type': 'text/plain' } }, (res) => { res.resume(); done(res.statusCode!) })
    req.on('error', fail)
    req.end()
  })
  assert.equal(status, 415)
})

test('POST and PUT /api/projects/:p/routines create, save, detect conflicts, and refuse errors', async () => {
  const { id } = project('edit-api')
  const created = await call('POST', `/api/projects/${id}/routines`, { file: 'my-loop' })
  assert.equal(created.status, 200)
  const detail = created.json()
  assert.equal(detail.file, 'my-loop.json')
  assert.ok(detail.version)
  assert.ok(detail.roles.includes('builder'))
  assert.equal((await call('POST', `/api/projects/${id}/routines`, { file: 'my-loop' })).status, 409)

  // Save a valid routine update
  const next = { ...detail.routine, blocks: [{ kind: 'step', id: 's1', title: 'Check', run: { kind: 'command', command: 'echo ok' } }] }
  const saved = await call('PUT', `/api/projects/${id}/routines/my-loop.json`, { base: detail.version, routine: next })
  assert.equal(saved.status, 200)
  const savedDetail = saved.json()
  assert.equal(savedDetail.routine.blocks.length, 1)
  assert.notEqual(savedDetail.version, detail.version)

  // Stale base -> 409
  const stale = await call('PUT', `/api/projects/${id}/routines/my-loop.json`, { base: detail.version, routine: next })
  assert.equal(stale.status, 409)

  // Introduced validator error -> 400
  const badLoop = { ...savedDetail.routine, blocks: [{ kind: 'loop', id: 'l1', body: [], until: { kind: 'iterations', n: 1 }, limits: { iterations: 0 } }] }
  const refused = await call('PUT', `/api/projects/${id}/routines/my-loop.json`, { base: savedDetail.version, routine: badLoop })
  assert.equal(refused.status, 400)

  // Undo restores previous routine through the base hash
  const undone = await call('PUT', `/api/projects/${id}/routines/my-loop.json`, { base: savedDetail.version, routine: detail.routine, undo: true })
  assert.equal(undone.status, 200)
  assert.equal(undone.json().routine.blocks.length, 0)

  // PUT without application/json -> 415
  assert.equal(await send('PUT', `/api/projects/${id}/routines/my-loop.json`, { 'content-type': 'text/plain' }, '{}'), 415)

  // DELETE routine
  assert.equal((await call('DELETE', `/api/projects/${id}/routines/my-loop.json`)).status, 200)
  assert.equal((await call('DELETE', `/api/projects/${id}/routines/my-loop.json`)).status, 404)
  assert.equal((await call('DELETE', `/api/projects/${id}/routines/foo.ts`)).status, 400)
})

test('GET /api/harnesses returns the injected harness list', async () => {
  const list: HarnessInfo[] = [
    { id: 'claude', label: 'Claude', efforts: ['low', 'medium', 'high'], models: [{ id: 'sonnet', label: 'Sonnet' }] },
    { id: 'pi', label: 'pi', efforts: ['off', 'high'], models: [{ id: 'openai/gpt-5.4', label: 'gpt-5.4', provider: 'openai' }] },
  ]
  const b = await listen(createApi({ configDir: cfg, harnesses: async () => list }))
  const res = await call('GET', '/api/harnesses', undefined, b)
  assert.equal(res.status, 200)
  assert.deepEqual(res.json(), list)
})

test('a run can start on pi with a model and reasoning level', async () => {
  const { dir, id } = project('options')
  fs.writeFileSync(path.join(dir, '.lattice/routines/tidy.json'), JSON.stringify(routine))
  calls.length = 0
  const res = await call('POST', `/api/projects/${id}/runs`, { file: 'tidy.json', harness: 'pi', model: 'openai/gpt-5.4', effort: 'high' })
  assert.equal(res.status, 200)
  assert.deepEqual(res.json(), { run: 'r1' })
  assert.equal((await call('POST', `/api/projects/${id}/runs`, { file: 'tidy.json', effort: 'turbo' })).status, 400)
  assert.equal((await call('POST', `/api/projects/${id}/runs`, { file: 'tidy.json', model: 7 })).status, 400)
  assert.deepEqual(calls, [['start', dir, 'tidy.json', { harness: 'pi', model: 'openai/gpt-5.4', effort: 'high' }]])
})
