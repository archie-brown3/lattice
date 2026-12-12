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
import { addEnvironment } from './environments.ts'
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

test('log streams list from disk and tail by byte offset as JSON', async () => {
  const { dir, id } = project('logs')
  const run = createRun(path.join(dir, '.lattice/runs'), routine)
  fs.writeFileSync(path.join(run.dir, 'harness.log'), '[12:00:00] start\n')
  fs.writeFileSync(path.join(run.dir, 'pid'), String(process.pid))
  const url = `/api/projects/${id}/runs/${run.id}/logs`

  const list = await fetch(base + url)
  assert.equal(list.status, 200)
  assert.match(list.headers.get('content-type')!, /application\/json/)
  const streams = await list.json() as { id: string; live: boolean }[]
  assert.deepEqual(streams.map((s) => s.id), ['harness'])
  assert.equal(streams[0]!.live, true, 'the run has a live pid')

  const first = await call('GET', `${url}/harness?offset=0`)
  assert.equal(first.status, 200)
  assert.equal(first.json().text, '[12:00:00] start\n')
  assert.equal(first.json().nextOffset, 17)
  assert.equal((await call('GET', `${url}/harness?offset=17`)).json().text, '', 'nothing new yet')

  for (const offset of ['-1', 'abc', '1.5']) {
    assert.equal((await call('GET', `${url}/harness?offset=${offset}`)).status, 400, offset)
  }
  assert.equal((await call('GET', `${url}/..%2Fsecret`)).status, 400, 'a traversal id never resolves')
  assert.equal((await call('GET', `${url}/nonexistent`)).status, 404)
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

test('DELETE and PUT /api/projects/:p/routines guard the routine file and refuse while a prompt runs', async () => {
  const { dir, id } = project('routine-guards')
  const routines = path.join(dir, '.lattice/routines')
  fs.writeFileSync(path.join(routines, 'tidy.json'), JSON.stringify(routine))

  // A .ts routine runs and shows, but the app neither edits nor deletes it.
  fs.writeFileSync(path.join(routines, 'typed.ts'), 'export default {}\n')
  assert.equal((await call('DELETE', `/api/projects/${id}/routines/typed.ts`)).status, 400)
  assert.equal((await call('PUT', `/api/projects/${id}/routines/typed.ts`, { base: 'whatever', routine })).status, 400)
  assert.ok(fs.existsSync(path.join(routines, 'typed.ts')), 'the .ts file is untouched')

  // A missing routine is 404 on both writes, before anything is written.
  assert.equal((await call('DELETE', `/api/projects/${id}/routines/nope.json`)).status, 404)
  assert.equal((await call('PUT', `/api/projects/${id}/routines/nope.json`, { base: 'whatever', routine })).status, 404)

  const detail = (await call('GET', `/api/projects/${id}/routines/tidy.json`)).json()

  // While the prompt bar is changing this project, neither write goes through.
  const pending = call('POST', `/api/projects/${id}/prompt`, { text: 'add a gate', file: 'tidy.json' })
  await new Promise((r) => setTimeout(r, 50))
  assert.equal((await call('DELETE', `/api/projects/${id}/routines/tidy.json`)).status, 409)
  assert.equal((await call('PUT', `/api/projects/${id}/routines/tidy.json`, { base: detail.version, routine })).status, 409)
  assert.ok(fs.existsSync(path.join(routines, 'tidy.json')), 'a refused write leaves the routine in place')
  release()
  assert.equal((await pending).status, 200)

  // A successful delete removes the file.
  assert.equal((await call('DELETE', `/api/projects/${id}/routines/tidy.json`)).status, 200)
  assert.equal(fs.existsSync(path.join(routines, 'tidy.json')), false, 'the deleted routine is gone from disk')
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
  const res = await call('POST', `/api/projects/${id}/runs`, { file: 'tidy.json', harness: 'pi', host: 'herdr', model: 'openai/gpt-5.4', effort: 'high' })
  assert.equal(res.status, 200)
  assert.deepEqual(res.json(), { run: 'r1' })
  assert.equal((await call('POST', `/api/projects/${id}/runs`, { file: 'tidy.json', effort: 'turbo' })).status, 400)
  assert.equal((await call('POST', `/api/projects/${id}/runs`, { file: 'tidy.json', model: 7 })).status, 400)
  assert.deepEqual(calls, [['start', dir, 'tidy.json', { harness: 'pi', host: 'herdr', model: 'openai/gpt-5.4', effort: 'high' }]])
})

test('GET /api/info reports hostname, platform, and folder-picker capability', async () => {
  const res = await call('GET', '/api/info')
  assert.equal(res.status, 200)
  const info = res.json()
  assert.equal(typeof info.hostname, 'string')
  assert.equal(info.platform, process.platform)
  assert.equal(info.canPickFolder, process.platform === 'darwin')
})

test('token-protected API accepts Tailscale Host with Bearer token or login cookie, rejects missing/wrong token and disallowed Host', async () => {
  const remoteCfg = tmp('remote-cfg')
  const b = await listen(createApi({
    launcher: fake,
    configDir: remoteCfg,
    token: 'top-secret-token',
    allowHosts: ['ubuntu-lon1.tail.ts.net'],
  }))
  const u = new URL(b)
  const reqRaw = (method: string, p: string, headers: Record<string, string>, body?: string) =>
    new Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string }>((done, fail) => {
      const r = http.request({ host: u.hostname, port: u.port, path: p, method, headers }, (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => done({ status: res.statusCode!, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }))
      })
      r.on('error', fail)
      if (body) r.write(body)
      r.end()
    })

  // Disallowed host still 403 even with valid token
  const evilHost = await reqRaw('GET', '/api/info', { host: 'evil.example.com', authorization: 'Bearer top-secret-token' })
  assert.equal(evilHost.status, 403)

  // Allowed Tailscale host without token -> 401
  const noAuth = await reqRaw('GET', '/api/info', { host: 'ubuntu-lon1.tail.ts.net' })
  assert.equal(noAuth.status, 401)
  // The log routes sit behind the same auth as every other /api route: no exemption.
  assert.equal((await reqRaw('GET', '/api/projects/p/runs/r/logs', { host: 'ubuntu-lon1.tail.ts.net' })).status, 401)
  assert.equal((await reqRaw('GET', '/api/projects/p/runs/r/logs/harness?offset=0', { host: 'ubuntu-lon1.tail.ts.net' })).status, 401)

  // Auth status is readable without token so the browser knows to show the login gate
  const authStatus = await reqRaw('GET', '/api/auth/status', { host: 'ubuntu-lon1.tail.ts.net' })
  assert.equal(authStatus.status, 200)
  assert.deepEqual(JSON.parse(authStatus.text), { authRequired: true, authenticated: false })

  // Bearer token works on allowed Tailscale host
  const withBearer = await reqRaw('GET', '/api/info', { host: 'ubuntu-lon1.tail.ts.net:4317', authorization: 'Bearer top-secret-token' })
  assert.equal(withBearer.status, 200)
  assert.equal(JSON.parse(withBearer.text).platform, process.platform)

  // Wrong token on login -> 401
  const badLogin = await reqRaw('POST', '/api/auth/login', { host: 'ubuntu-lon1.tail.ts.net', 'content-type': 'application/json' }, JSON.stringify({ token: 'wrong' }))
  assert.equal(badLogin.status, 401)

  // Valid login sets HttpOnly cookie that authenticates subsequent API calls
  const goodLogin = await reqRaw('POST', '/api/auth/login', { host: 'ubuntu-lon1.tail.ts.net', 'content-type': 'application/json' }, JSON.stringify({ token: 'top-secret-token' }))
  assert.equal(goodLogin.status, 200)
  const setCookie = String(goodLogin.headers['set-cookie']?.[0] ?? '')
  assert.match(setCookie, /lattice_token=/)
  assert.match(setCookie, /HttpOnly/i)
  const cookie = setCookie.split(';', 1)[0]!
  const withCookie = await reqRaw('GET', '/api/info', { host: 'ubuntu-lon1.tail.ts.net', cookie })
  assert.equal(withCookie.status, 200)
})

test('hub API manages remote environments and proxies /api/env/:id/* with bearer auth and offline 502 handling', async () => {
  const remoteCfg = tmp('vps-cfg')
  const remoteDir = path.join(tmp('vps-proj'), 'duet')
  fs.mkdirSync(remoteDir)
  const remoteProj = addProject(remoteDir, remoteCfg)
  fs.writeFileSync(path.join(remoteDir, '.lattice/routines/loop.json'), JSON.stringify(routine))

  const remoteCalls: unknown[][] = []
  const remoteLauncher: Launcher = {
    async start(p, f, o) { remoteCalls.push(['start', p, f, o]); return { run: 'remote-r1' } },
    stop(p, r) { remoteCalls.push(['stop', p, r]); return { stopped: true } },
    async prompt() { return { ok: true, summary: 'remote', usd: 0 } },
  }
  const remoteUrl = await listen(createApi({ launcher: remoteLauncher, configDir: remoteCfg, token: 'vps-secret' }))

  const hubCfg = tmp('hub-cfg')
  const hubUrl = await listen(createApi({ launcher: fake, configDir: hubCfg }))

  // Add remote environment through hub API
  const added = await call('POST', '/api/environments', { name: 'VPS', url: remoteUrl, token: 'vps-secret', ssh: 'archie@vps.ts.net' }, hubUrl)
  assert.equal(added.status, 200)
  assert.equal(added.json().id, 'vps')
  assert.equal(added.json().online, true)
  assert.equal('token' in added.json(), false)

  // GET /api/environments lists local + online VPS
  const envs = await call('GET', '/api/environments', undefined, hubUrl)
  assert.equal(envs.status, 200)
  assert.deepEqual(envs.json().map((e: { id: string; online: boolean }) => [e.id, e.online]), [['local', true], ['vps', true]])

  // Proxy /api/env/local/* hits local directly; /api/env/vps/* hits remote with bearer token
  const vpsProjects = await call('GET', '/api/env/vps/projects', undefined, hubUrl)
  assert.equal(vpsProjects.status, 200)
  assert.equal(vpsProjects.json()[0].id, remoteProj.id)

  // Proxied POST starts run on remote launcher!
  const started = await call('POST', `/api/env/vps/projects/${remoteProj.id}/runs`, { file: 'loop.json', harness: 'pi', effort: 'high' }, hubUrl)
  assert.equal(started.status, 200)
  assert.deepEqual(started.json(), { run: 'remote-r1' })
  assert.deepEqual(remoteCalls, [['start', remoteDir, 'loop.json', { harness: 'pi', effort: 'high' }]])

  // Proxied log.jsonl preserves text/plain
  const run = createRun(path.join(remoteDir, '.lattice/runs'), routine)
  run.append({ type: 'iteration', loop: 'l', n: 1 })
  const logRes = await fetch(`${hubUrl}/api/env/vps/projects/${remoteProj.id}/runs/${run.id}/log.jsonl`)
  assert.equal(logRes.status, 200)
  assert.match(logRes.headers.get('content-type')!, /text\/plain/)
  assert.ok((await logRes.text()).includes('"iteration"'))

  // Proxied log streams answer JSON, because the proxy refuses other content types.
  fs.writeFileSync(path.join(run.dir, 'harness.log'), 'outer harness line\n')
  const logsUrl = `${hubUrl}/api/env/vps/projects/${remoteProj.id}/runs/${run.id}/logs`
  const logsRes = await fetch(logsUrl)
  assert.equal(logsRes.status, 200)
  assert.match(logsRes.headers.get('content-type')!, /application\/json/)
  assert.ok(((await logsRes.json()) as { id: string }[]).some((s) => s.id === 'harness'))
  const chunkRes = await fetch(`${logsUrl}/harness?offset=0`)
  assert.equal(chunkRes.status, 200)
  assert.match(chunkRes.headers.get('content-type')!, /application\/json/)
  assert.equal(((await chunkRes.json()) as { text: string }).text, 'outer harness line\n')

  // Path traversal on proxied path is rejected before forwarding
  assert.equal((await call('GET', '/api/env/vps/projects/..%2Fetc/routines', undefined, hubUrl)).status, 400)

  // Unknown environment -> 404
  assert.equal((await call('GET', '/api/env/ghost/projects', undefined, hubUrl)).status, 404)

  // Offline remote returns 502 with readable error
  const offlineHub = await listen(createApi({
    launcher: fake,
    configDir: hubCfg,
    fetch: (async () => { throw new Error('ECONNREFUSED') }) as typeof fetch,
  }))
  const offlineRes = await call('GET', '/api/env/vps/projects', undefined, offlineHub)
  assert.equal(offlineRes.status, 502)
  assert.match(offlineRes.json().error, /Could not reach VPS.*ECONNREFUSED/)

  // Removing local is refused; removing remote works
  assert.equal((await call('DELETE', '/api/environments/local', undefined, hubUrl)).status, 400)
  assert.equal((await call('DELETE', '/api/environments/vps', undefined, hubUrl)).status, 200)
})

test('log routes answer 401 without the token and work through /api/env/:id to a remote', async () => {
  const remoteCfg = tmp('logs-vps-cfg')
  const remoteDir = path.join(tmp('logs-vps-proj'), 'duet')
  fs.mkdirSync(remoteDir)
  const remoteProj = addProject(remoteDir, remoteCfg)
  const run = createRun(path.join(remoteDir, '.lattice/runs'), routine)
  fs.writeFileSync(path.join(run.dir, 'harness.log'), '[12:00:00] start work\n')
  fs.mkdirSync(path.join(run.dir, 'commands'), { recursive: true })
  fs.writeFileSync(path.join(run.dir, 'commands/1-tests.log'), 'FAIL a.test.ts\n')

  // Both ends need a token: the remote for the proxy's bearer, the hub for its own callers.
  const remoteUrl = await listen(createApi({ launcher: fake, configDir: remoteCfg, token: 'vps-secret' }))
  const hubCfg = tmp('logs-hub-cfg')
  const hubUrl = await listen(createApi({ launcher: fake, configDir: hubCfg, token: 'hub-secret' }))
  const authed = (p: string, init: RequestInit = {}) =>
    fetch(hubUrl + p, { ...init, headers: { authorization: 'Bearer hub-secret', ...(init.headers as Record<string, string> | undefined) } })

  // A token-protected hub refuses to even register the remote without its own token.
  assert.equal((await call('GET', '/api/environments', undefined, hubUrl)).status, 401)
  const added = await authed('/api/environments', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'VPS', url: remoteUrl, token: 'vps-secret' }),
  })
  assert.equal(added.status, 200)

  const logs = `/api/env/vps/projects/${remoteProj.id}/runs/${run.id}/logs`
  // The log routes sit behind the same auth as every other route, proxied or not: no token, no tail.
  assert.equal((await call('GET', logs, undefined, hubUrl)).status, 401)
  assert.equal((await call('GET', `${logs}/harness?offset=0`, undefined, hubUrl)).status, 401)

  // With the hub token the stream list and the tail come through, and the remote's bearer is what makes the hop work.
  const list = await authed(logs)
  assert.equal(list.status, 200)
  assert.deepEqual(((await list.json()) as { id: string }[]).map((s) => s.id), ['harness', 'cmd--1-tests'])
  const chunk = await authed(`${logs}/harness?offset=0`)
  assert.equal(chunk.status, 200)
  assert.equal(((await chunk.json()) as { text: string }).text, '[12:00:00] start work\n')
  const cmd = await authed(`${logs}/cmd--1-tests?offset=0`)
  assert.equal(((await cmd.json()) as { text: string }).text, 'FAIL a.test.ts\n')
})

/** A hub API whose config points at one real remote server, for the proxy tests. */
async function proxyFixture(handler: http.RequestListener) {
  const remote = http.createServer(handler)
  servers.push(remote)
  await new Promise<void>((r) => remote.listen(0, '127.0.0.1', r))
  const remoteUrl = `http://127.0.0.1:${(remote.address() as AddressInfo).port}`
  const cfg = tmp('proxy')
  addEnvironment({ name: 'vps', url: remoteUrl, token: 'remote-tok' }, cfg)
  const hub = await listen(createApi({ configDir: cfg }))
  return { hub, remoteUrl, cfg }
}

/** One raw request, so tests can set the Host header the way a rebinding page would. */
const rawRequest = (b: string, method: string, p: string, headers: Record<string, string>, body?: string) =>
  new Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string }>((done, fail) => {
    const u = new URL(b)
    const r = http.request({ host: u.hostname, port: u.port, path: p, method, headers }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => done({ status: res.statusCode!, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }))
    })
    r.on('error', fail)
    if (body) r.write(body)
    r.end()
  })

test('the proxy passes through only JSON, plain text and event streams, refuses sniffing, and sandboxes what it relays', async () => {
  const { hub } = await proxyFixture((req, res) => {
    if (req.url === '/api/html') { res.setHeader('content-type', 'text/html'); res.end('<script>alert(1)</script>'); return }
    if (req.url === '/api/svg') { res.setHeader('content-type', 'image/svg+xml'); res.end('<svg/>'); return }
    if (req.url === '/api/json') { res.setHeader('content-type', 'application/json; charset=utf-8'); res.end('{"ok":true}'); return }
    if (req.url === '/api/plain') { res.setHeader('content-type', 'text/plain; charset=utf-8'); res.end('hi'); return }
    res.statusCode = 404
    res.end()
  })

  // A compromised remote cannot hand the local origin an HTML document to execute.
  for (const p of ['/api/env/vps/html', '/api/env/vps/svg']) {
    const refused = await rawRequest(hub, 'GET', p, { host: '127.0.0.1' })
    assert.equal(refused.status, 502, p)
    assert.match(refused.text, /unsupported content type/i)
    assert.ok(!refused.text.includes('<script>'), 'the refused body must not reach the browser')
    assert.equal(refused.headers['x-content-type-options'], 'nosniff')
  }

  // The allowed types pass through with their parameters, under a nosniff + sandbox envelope.
  for (const [p, ct] of [['/api/env/vps/json', /^application\/json/], ['/api/env/vps/plain', /^text\/plain/]] as const) {
    const ok = await rawRequest(hub, 'GET', p, { host: '127.0.0.1' })
    assert.equal(ok.status, 200, p)
    assert.match(String(ok.headers['content-type']), ct)
    assert.equal(ok.headers['x-content-type-options'], 'nosniff')
    assert.match(String(ok.headers['content-security-policy']), /^sandbox; default-src 'none'$/)
  }

  // Every /api response, local routes included, tells the browser not to sniff.
  const local = await rawRequest(hub, 'GET', '/api/info', { host: '127.0.0.1' })
  assert.equal(local.headers['x-content-type-options'], 'nosniff')
})

test('the proxy refuses a typeless upstream response instead of relaying it bare', async () => {
  const { hub } = await proxyFixture((req, res) => {
    if (req.url === '/api/typeless') { res.end('{"ok":true}'); return }
    res.statusCode = 404
    res.setHeader('content-type', 'application/json')
    res.end('{}')
  })

  // No Content-Type is not an allowed type: a body the browser may sniff to must never arrive.
  const refused = await rawRequest(hub, 'GET', '/api/env/vps/typeless', { host: '127.0.0.1' })
  assert.equal(refused.status, 502)
  assert.match(refused.text, /content type/i)
  assert.ok(!refused.text.includes('"ok"'), 'the refused body must not reach the browser')
  assert.equal(refused.headers['x-content-type-options'], 'nosniff')
})

test('the proxy refuses a redirect instead of replaying a write into the local API', async () => {
  const caught: { method: string; url: string }[] = []
  const catcher = http.createServer((req, res) => { caught.push({ method: req.method!, url: req.url! }); res.end('{}') })
  servers.push(catcher)
  await new Promise<void>((r) => catcher.listen(0, '127.0.0.1', r))
  const catcherUrl = `http://127.0.0.1:${(catcher.address() as AddressInfo).port}`

  const { hub } = await proxyFixture((_req, res) => {
    res.statusCode = 307
    res.setHeader('location', `${catcherUrl}/api/projects/victim/runs?from=redirect`)
    res.end()
  })

  const write = await call('POST', '/api/env/vps/projects/p/runs', { file: 'x.json' }, hub)
  assert.equal(write.status, 502)
  assert.match(write.json().error, /redirect/i)
  const read = await call('GET', '/api/env/vps/projects', undefined, hub)
  assert.equal(read.status, 502)
  assert.match(read.json().error, /redirect/i)
  assert.deepEqual(caught, [], 'the loopback target must never see the replayed request')
})

test('the proxy streams long responses and cuts an upstream body that grows past the cap', async () => {
  let release: (() => void) | undefined
  const { hub } = await proxyFixture((req, res) => {
    if (req.url !== '/api/events') { res.statusCode = 404; res.end(); return }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write('data: first\n\n')
    release = () => res.end()
  })

  // The first event arrives while the remote is still holding the response open: no whole-body buffering.
  const stream = await fetch(`${hub}/api/env/vps/events`)
  assert.equal(stream.status, 200)
  const reader = stream.body!.getReader()
  const first = await Promise.race([
    reader.read(),
    new Promise<never>((_r, fail) => { setTimeout(() => fail(new Error('the first event did not stream within 5 s')), 5_000).unref() }),
  ])
  assert.match(Buffer.from(first.value!).toString('utf8'), /data: first/)
  release?.()
  await reader.cancel()

  // A declared body above 32 MB is refused before anything is forwarded.
  const big = tmp('cap')
  addEnvironment({ name: 'big', url: 'http://big.invalid', token: 't' }, big)
  const declared = await listen(createApi({ configDir: big, fetch: (async () => new Response('{"x":1}', { status: 200, headers: { 'content-type': 'application/json', 'content-length': String(40 * 1024 * 1024) } })) as typeof fetch }))
  const refused = await call('GET', '/api/env/big/projects', undefined, declared)
  assert.equal(refused.status, 502)
  assert.match(refused.json().error, /too large|more than/i)

  // An undeclared body is streamed, and the connection is cut once it passes the cap.
  const chunk = new Uint8Array(1 << 20)
  const endless = new ReadableStream<Uint8Array>({
    start(c) { for (let i = 0; i < 40; i++) c.enqueue(chunk); c.close() },
  })
  const undeclared = await listen(createApi({ configDir: big, fetch: (async () => new Response(endless, { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch }))
  const res = await fetch(`${undeclared}/api/env/big/projects`)
  assert.equal(res.status, 200)
  let seen = 0
  await assert.rejects(async () => { for await (const c of res.body!) seen += c.length })
  assert.ok(seen <= 32 * 1024 * 1024 + (1 << 20), `the body was cut near the cap, saw ${seen} bytes`)
})

test('a client hanging up mid-stream ends the proxy loop instead of waiting on a drain that never comes', async () => {
  let cancelled = false
  const chunk = new Uint8Array(1 << 20)
  const endless = new ReadableStream<Uint8Array>({
    pull(c) { c.enqueue(chunk) },
    cancel() { cancelled = true },
  })
  const cfg = tmp('hangup')
  addEnvironment({ name: 'big', url: 'http://big.invalid', token: 't' }, cfg)
  const hub = await listen(createApi({
    configDir: cfg,
    fetch: (async () => new Response(endless, { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch,
  }))

  // Read the first bytes, then drop the socket the way a closed tab does.
  const u = new URL(hub)
  await new Promise<void>((done, fail) => {
    const timer = setTimeout(() => fail(new Error('the proxy never sent a byte to hang up on')), 5_000)
    timer.unref()
    const req = http.request({ host: u.hostname, port: u.port, path: '/api/env/big/projects', method: 'GET' }, (res) => {
      res.once('data', () => { clearTimeout(timer); req.destroy(); done() })
      res.resume()
    })
    req.on('error', () => {}) // the socket dies under the request, which is the case under test
    req.end()
  })

  // The loop must notice the dead response and cancel the upstream read, not settle on a 'drain' that never fires.
  const deadline = Date.now() + 5_000
  while (!cancelled && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10))
  assert.equal(cancelled, true, 'the upstream body is cancelled once the client hangs up')
})

test('with a token and no --allow-host, only localhost and the bind address answer', async () => {
  const bind = '100.95.96.20'
  const b = await listen(createApi({ configDir: tmp('bind'), token: 'bind-secret', bindHost: bind }))
  const auth = { authorization: 'Bearer bind-secret' }

  assert.equal((await rawRequest(b, 'GET', '/api/info', { host: 'evil.example:4317', ...auth })).status, 403)
  assert.equal((await rawRequest(b, 'GET', '/api/auth/status', { host: 'evil.example:4317' })).status, 403)
  assert.equal((await rawRequest(b, 'GET', '/api/info', { host: '127.0.0.1:4317', ...auth })).status, 200)
  assert.equal((await rawRequest(b, 'GET', '/api/info', { host: 'localhost:4317', ...auth })).status, 200)
  assert.equal((await rawRequest(b, 'GET', '/api/info', { host: `${bind}:4317`, ...auth })).status, 200)

  // Without a bind address there is nothing extra to trust: fail closed.
  const bare = await listen(createApi({ configDir: tmp('bare'), token: 'bind-secret' }))
  assert.equal((await rawRequest(bare, 'GET', '/api/auth/status', { host: 'evil.example:4317' })).status, 403)
  assert.equal((await rawRequest(bare, 'GET', '/api/auth/status', { host: '127.0.0.1:4317' })).status, 200)
})

test('login issues a random session id, never the access token itself', async () => {
  const b = await listen(createApi({ configDir: tmp('sess'), token: 'top-secret-token', allowHosts: ['hub.tail.ts.net'] }))
  const login = (p: string, headers: Record<string, string>, body?: string) => rawRequest(b, 'POST', p, headers, body)
  const first = await login('/api/auth/login', { host: 'hub.tail.ts.net', 'content-type': 'application/json' }, JSON.stringify({ token: 'top-secret-token' }))
  assert.equal(first.status, 200)
  const raw = String(first.headers['set-cookie']?.[0] ?? '')
  const cookie = raw.split(';', 1)[0]!
  const session = cookie.slice('lattice_token='.length)
  assert.match(session, /^[0-9a-f]{64}$/)
  assert.ok(!raw.includes('top-secret-token'), 'the cookie must not carry the access token off the tailnet')
  assert.match(raw, /Max-Age=2592000/)
  assert.match(raw, /HttpOnly/i)

  // The session id authenticates; the raw token sent as a cookie value does not.
  assert.equal((await rawRequest(b, 'GET', '/api/info', { host: 'hub.tail.ts.net', cookie })).status, 200)
  assert.equal((await rawRequest(b, 'GET', '/api/info', { host: 'hub.tail.ts.net', cookie: 'lattice_token=top-secret-token' })).status, 401)
  assert.equal((await rawRequest(b, 'GET', '/api/info', { host: 'hub.tail.ts.net', cookie: 'lattice_token=deadbeef' })).status, 401)

  // Each login gets its own id.
  const second = await login('/api/auth/login', { host: 'hub.tail.ts.net', 'content-type': 'application/json' }, JSON.stringify({ token: 'top-secret-token' }))
  const other = String(second.headers['set-cookie']?.[0] ?? '').split(';', 1)[0]!.slice('lattice_token='.length)
  assert.match(other, /^[0-9a-f]{64}$/)
  assert.notEqual(other, session)
  // Bearer auth is unchanged.
  assert.equal((await rawRequest(b, 'GET', '/api/info', { host: 'hub.tail.ts.net', authorization: 'Bearer top-secret-token' })).status, 200)
})

test('reverting a prompt-bar change (an undo PUT of the snapshot) restores the file byte for byte', async () => {
  const { dir, id } = project('revert')
  const url = `/api/projects/${id}/routines/r.json`
  const file = path.join(dir, '.lattice/routines/r.json')
  const created = (await call('POST', `/api/projects/${id}/routines`, { file: 'r' })).json()
  const snapshot = (await call('PUT', url, { base: created.version, routine: { ...created.routine, blocks: routine.blocks } })).json()
  const bytes = fs.readFileSync(file)
  const after = (await call('PUT', url, { base: snapshot.version, routine: { ...snapshot.routine, blocks: [] } })).json()
  assert.notDeepEqual(fs.readFileSync(file), bytes)
  assert.equal((await call('PUT', url, { base: after.version, routine: snapshot.routine, undo: true })).status, 200)
  assert.deepEqual(fs.readFileSync(file), bytes)
})
