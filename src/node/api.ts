// The app's thin local HTTP JSON API (ADR 0002): one handler over `projects.ts`, serving exactly `src/api-types.ts`.
// It never imports a launcher; start, stop and prompt go through the one passed in. Anything it reads lives under a
// project's `.lattice/`, and every path segment of a request must be a safe name before any route sees it.
import { execFile } from 'node:child_process'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync, rmSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { HARNESSES, type ApiError, type AuthStatus, type Harness, type HarnessInfo, type Launcher, type Reply } from '../api-types.ts'
import { EFFORTS, type Effort, type Routine } from '../core/model.ts'
import { newFile, saveFile } from './edit-file.ts'
import {
  addEnvironment, getEnvironment, listEnvironmentStatuses, localServerInfo, normalizeEnvUrl, pingEnvironment, removeEnvironment,
} from './environments.ts'
import { listHarnesses } from './harnesses.ts'
import { listLogStreams, readLogChunk } from './logs.ts'
import {
  addExample, addProject, attempt, blockRuns, isRunAlive, listProjects, listRoutines, listRuns, projectPath, questions, readRoutine, removeProject, safe, seedRoles,
} from './projects.ts'

class HttpError extends Error {
  status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}

type Ctx = { params: Record<string, string>; body: unknown; res: ServerResponse; url: string; project: () => string; run: () => string }
type Route = [method: string, pattern: string[], handler: (c: Ctx) => unknown | Promise<unknown>]

const MAX_BODY = 1_000_000
const PROXY_TIMEOUT_MS = 180_000
/** Larger upstream bodies are cut (a remote must not be able to grow this process past its own size). */
const PROXY_MAX_BYTES = 32 * 1024 * 1024
/** The only types the proxy relays: a remote cannot hand the local origin a document it would execute. */
const PROXY_TYPES = /^(application\/json|text\/plain|text\/event-stream)\s*(;|$)/i
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i
const AUTH_COOKIE = 'lattice_token'
const SESSION_MAX_AGE_S = 2_592_000

function hostNameOf(header: string): string {
  const trimmed = header.trim().toLowerCase()
  if (trimmed.startsWith('[')) {
    const end = trimmed.indexOf(']')
    return end >= 0 ? trimmed.slice(0, end + 1) : trimmed
  }
  return trimmed.split(':', 1)[0] ?? ''
}

function tokenMatches(candidate: string | undefined, expected: string): boolean {
  if (!candidate) return false
  const a = Buffer.from(candidate, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}

function cookieValue(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined
  for (const part of header.split(';')) {
    const eq = part.indexOf('=')
    if (eq < 0) continue
    if (part.slice(0, eq).trim() === name) {
      try { return decodeURIComponent(part.slice(eq + 1).trim()) } catch { return undefined }
    }
  }
  return undefined
}

function bearerToken(header: string | undefined): string | undefined {
  if (!header) return undefined
  const m = header.match(/^Bearer\s+(.+)$/i)
  return m?.[1]?.trim()
}

function readRawBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((done, fail) => {
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > MAX_BODY) { fail(new HttpError(413, 'body too large')); req.destroy() } else chunks.push(c)
    })
    req.on('end', () => done(Buffer.concat(chunks)))
    req.on('error', fail)
  })
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const buf = await readRawBody(req)
  const text = buf.toString('utf8')
  if (!text) return undefined
  try { return JSON.parse(text) } catch { throw new HttpError(400, 'body is not valid JSON') }
}

/** The request path as sent. `new URL` would resolve `..` away before the safe-name check could refuse it. */
const rawPath = (req: IncomingMessage) => (req.url ?? '/').split(/[?#]/, 1)[0]!
const rawQuery = (req: IncomingMessage) => {
  const i = (req.url ?? '').indexOf('?')
  return i >= 0 ? (req.url ?? '').slice(i) : ''
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const field = (body: unknown, key: string): unknown => (isObj(body) ? body[key] : undefined)
const bad = (message: string) => new HttpError(400, message)

function textFile(res: ServerResponse, file: string, type: string) {
  res.statusCode = 200
  res.setHeader('content-type', type)
  res.end(existsSync(file) ? readFileSync(file) : '')
}

export type FolderPicker = () => Promise<{ path: string } | { cancelled: true }>

/** Opens a native folder dialog on macOS without blocking the server. */
function nativePickFolder(): Promise<{ path: string } | { cancelled: true }> {
  if (process.platform !== 'darwin') {
    return Promise.reject(new HttpError(501, 'native folder picker is only supported on macOS; paste a path instead'))
  }
  return new Promise((done, fail) => {
    execFile('osascript', ['-e', 'POSIX path of (choose folder with prompt "Choose a project folder")'], { encoding: 'utf8' }, (err, stdout, stderr) => {
      if (err) {
        if (/User canceled|-128/i.test(stderr || err.message)) return done({ cancelled: true })
        return fail(new HttpError(501, 'native folder picker is unavailable here; paste a path instead'))
      }
      const picked = stdout.trim().replace(/\/+$/, '') || '/'
      done({ path: picked })
    })
  })
}

export type ApiOptions = {
  launcher?: Launcher
  configDir?: string
  pickFolder?: FolderPicker
  harnesses?: () => Promise<HarnessInfo[]>
  /** Bearer/cookie token required when exposing the API over Tailscale or another non-localhost interface. */
  token?: string
  /** Optional explicit list of allowed Host header hostnames (e.g. Tailscale MagicDNS name) alongside localhost. */
  allowHosts?: string[]
  /** The address the server binds to (`--host`), trusted alongside localhost when no `allowHosts` are given. */
  bindHost?: string
  /** Injectable fetch for proxying to remote environments (tests use fakes). */
  fetch?: typeof fetch
}

export function createApi(o: ApiOptions = {}): (req: IncomingMessage, res: ServerResponse, next?: () => void) => void {
  const { launcher, configDir, pickFolder = nativePickFolder, token } = o
  const fetcher = o.fetch ?? fetch
  const allowedHosts = new Set((o.allowHosts ?? []).map((h) => hostNameOf(h)).filter(Boolean))
  const bindHost = o.bindHost ? hostNameOf(o.bindHost) : ''
  const getHarnesses = o.harnesses ?? (() => listHarnesses())
  const prompting = new Set<string>()
  // Logins hand out a random session id, so the access token never leaves in a cookie a sibling service could read.
  const sessions = new Set<string>()

  const isAuthenticated = (req: IncomingMessage): boolean => {
    if (!token) return true
    if (tokenMatches(bearerToken(req.headers.authorization), token)) return true
    const session = cookieValue(req.headers.cookie, AUTH_COOKIE)
    return session !== undefined && sessions.has(session)
  }

  const hostAllowed = (req: IncomingMessage): boolean => {
    const host = req.headers.host ?? ''
    if (LOCAL_HOST.test(host)) return true
    if (!token) return false
    const name = hostNameOf(host)
    if (allowedHosts.has(name)) return true
    // No explicit list: trust only the address this server was told to listen on (the VPS's tailnet IP).
    return Boolean(bindHost) && name === bindHost
  }

  const needLauncher = (): Launcher => {
    if (!launcher) throw new HttpError(501, 'start, stop and prompt need a launcher')
    return launcher
  }
  const runPath = (project: string, run: string) => {
    const dir = path.join(project, '.lattice', 'runs', run)
    if (!existsSync(dir)) throw new HttpError(404, `no run ${run} in ${project}`)
    return dir
  }

  // Segments are literals, or `:name` captures. Order matters only between a literal and a capture at the same place.
  const routes: Route[] = [
    ['GET', ['info'], () => localServerInfo()],
    ['GET', ['environments'], () => listEnvironmentStatuses(configDir, fetcher)],
    ['POST', ['environments'], async ({ body }) => {
      const name = field(body, 'name')
      const url = field(body, 'url')
      const envToken = field(body, 'token')
      const ssh = field(body, 'ssh')
      const force = field(body, 'force') === true
      if (typeof name !== 'string' || !name.trim()) throw bad('name is required')
      if (typeof url !== 'string' || !url.trim()) throw bad('url is required')
      if (envToken !== undefined && typeof envToken !== 'string') throw bad('token must be a string')
      if (ssh !== undefined && typeof ssh !== 'string') throw bad('ssh must be a string')
      let normalizedUrl: string
      try { normalizedUrl = normalizeEnvUrl(url) } catch (e) { throw bad((e as Error).message) }
      const ping = await pingEnvironment({ url: normalizedUrl, token: envToken?.trim() || undefined }, fetcher)
      if (!ping.online && !force) throw bad(`Could not reach ${normalizedUrl}: ${ping.error ?? 'unreachable'}`)
      const summary = addEnvironment({ name, url: normalizedUrl, token: envToken, ssh }, configDir)
      return { ...summary, online: ping.online, ...(ping.info ?? {}), ...(ping.error ? { error: ping.error } : {}) }
    }],
    ['DELETE', ['environments', ':id'], ({ params }) => {
      try { removeEnvironment(params.id!, configDir); return {} } catch (e) {
        const msg = (e as Error).message
        throw new HttpError(/no environment/.test(msg) ? 404 : 400, msg)
      }
    }],
    ['GET', ['harnesses'], () => getHarnesses()],
    ['GET', ['projects'], () => listProjects(configDir)],
    ['POST', ['projects'], ({ body }) => {
      const p = field(body, 'path')
      if (typeof p !== 'string' || !p) throw bad('path is required')
      try { return addProject(p, configDir) } catch (e) { throw bad((e as Error).message) }
    }],
    ['POST', ['projects', 'example'], () => addExample(configDir)],
    ['POST', ['pick-folder'], () => pickFolder()],
    ['DELETE', ['projects', ':p'], ({ params }) => { removeProject(params.p!, configDir); return {} }],
    ['GET', ['projects', ':p', 'routines'], ({ project }) => listRoutines(project())],
    ['POST', ['projects', ':p', 'routines'], ({ project, body }) => {
      const raw = field(body, 'file')
      if (typeof raw !== 'string' || !raw.trim()) throw bad('file is required')
      const file = raw.trim().endsWith('.json') ? raw.trim() : `${raw.trim()}.json`
      safe(file)
      const dir = project()
      const full = path.join(dir, '.lattice', 'routines', file)
      if (existsSync(full)) throw new HttpError(409, `${file} already exists`)
      const out = newFile(full)
      if (!out.written) throw bad(out.error ?? 'could not create routine')
      seedRoles(dir, configDir)
      return readRoutine(dir, file)
    }],
    ['GET', ['projects', ':p', 'routines', ':file'], ({ project, params }) => {
      const dir = project()
      if (!existsSync(path.join(dir, '.lattice', 'routines', params.file!))) throw new HttpError(404, `no routine ${params.file} in ${dir}`)
      return readRoutine(dir, params.file!)
    }],
    ['PUT', ['projects', ':p', 'routines', ':file'], ({ project, params, body }) => {
      const dir = project()
      const full = path.join(dir, '.lattice', 'routines', params.file!)
      if (!existsSync(full)) throw new HttpError(404, `no routine ${params.file} in ${dir}`)
      if (prompting.has(params.p!)) throw new HttpError(409, 'the prompt bar is changing this routine; try again once it finishes')
      const base = field(body, 'base')
      const routine = field(body, 'routine')
      const undo = field(body, 'undo') === true
      if (typeof base !== 'string' || !base) throw bad('base version is required')
      if (!isObj(routine)) throw bad('routine object is required')
      const out = saveFile(full, routine as Routine, { base, undo })
      if (!out.written) throw new HttpError(out.conflict ? 409 : 400, out.error ?? 'could not save routine')
      return readRoutine(dir, params.file!)
    }],
    ['DELETE', ['projects', ':p', 'routines', ':file'], ({ project, params }) => {
      const dir = project()
      const file = params.file!
      if (!file.endsWith('.json')) throw bad('only .json routines can be deleted from the app')
      if (prompting.has(params.p!)) throw new HttpError(409, 'the prompt bar is changing this project; try again once it finishes')
      const full = path.join(dir, '.lattice', 'routines', file)
      if (!existsSync(full)) throw new HttpError(404, `no routine ${file} in ${dir}`)
      rmSync(full)
      return {}
    }],
    ['GET', ['projects', ':p', 'runs'], ({ project }) => listRuns(project())],
    // Before the per-run routes: a block may be called `logs` or `questions`.
    ['GET', ['projects', ':p', 'runs', 'blocks', ':block'], ({ project, params, url }) => blockRuns(project(), params.block!, new URL(url, 'http://localhost').searchParams.get('routine') ?? '')],
    ['GET', ['projects', ':p', 'runs', ':run', 'routine.json'], ({ run, res }) => textFile(res, path.join(run(), 'routine.json'), 'application/json')],
    ['GET', ['projects', ':p', 'runs', ':run', 'log.jsonl'], ({ run, res }) => textFile(res, path.join(run(), 'log.jsonl'), 'text/plain; charset=utf-8')],
    ['GET', ['projects', ':p', 'runs', ':run', 'questions'], ({ project, run, params }) => { run(); return questions(project(), params.run!) }],
    ['GET', ['projects', ':p', 'runs', ':run', 'logs'], ({ run }) => listLogStreams(run(), isRunAlive(run()))],
    ['GET', ['projects', ':p', 'runs', ':run', 'logs', ':stream'], ({ run, params, url }) => {
      const raw = new URL(url, 'http://localhost').searchParams.get('offset')
      const offset = raw === null ? undefined : Number(raw)
      if (offset !== undefined && (!Number.isInteger(offset) || offset < 0)) throw bad('offset must be a non-negative integer')
      const chunk = readLogChunk(run(), params.stream!, { offset })
      if (!chunk) throw new HttpError(404, `no log stream ${params.stream}`)
      return chunk
    }],
    ['POST', ['projects', ':p', 'runs', ':run', 'answers'], ({ project, run, params, body }) => {
      const dir = run()
      const reply = replyOf(body)
      const open = questions(project(), params.run!).find((q) => q.id === reply.id)
      if (!open) throw new HttpError(409, `question ${reply.id} is not open: already answered, or never asked`)
      if (open.kind !== reply.kind) throw bad(`question ${reply.id} is an ${open.kind}, not an ${reply.kind}`)
      appendFileSync(path.join(dir, 'answers.jsonl'), JSON.stringify(reply) + '\n')
      return {}
    }],
    ['GET', ['projects', ':p', 'runs', ':run', 'attempts', ':step', ':n'], ({ project, run, params }) => {
      run()
      const n = Number(params.n)
      if (!Number.isInteger(n) || n < 1) throw bad(`"${params.n}" is not an attempt number`)
      return attempt(project(), params.run!, params.step!, n)
    }],
    ['POST', ['projects', ':p', 'runs'], ({ project, body }) => {
      const l = needLauncher()
      const file = field(body, 'file')
      const harness = field(body, 'harness') ?? 'claude'
      const rawModel = field(body, 'model')
      const host = field(body, 'host')
      if (host !== undefined && host !== 'headless' && host !== 'herdr') throw bad('host must be headless or herdr')
      const rawEffort = field(body, 'effort')
      if (typeof file !== 'string') throw bad('file is required')
      if (typeof harness !== 'string' || !(HARNESSES as readonly string[]).includes(harness)) {
        throw bad(`harness must be ${HARNESSES.join(', ')}`)
      }
      if (rawModel !== undefined && typeof rawModel !== 'string') throw bad('model must be a string')
      if (rawEffort !== undefined && (typeof rawEffort !== 'string' || !(EFFORTS as readonly string[]).includes(rawEffort))) {
        throw bad(`effort must be one of ${EFFORTS.join(', ')}`)
      }
      const model = rawModel?.trim() || undefined
      const effort = rawEffort as Effort | undefined
      const dir = project()
      safe(file)
      if (!existsSync(path.join(dir, '.lattice', 'routines', file))) throw new HttpError(404, `no routine ${file} in ${dir}`)
      return l.start(dir, file, { harness: harness as Harness, ...(host ? { host } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}) })
    }],
    ['POST', ['projects', ':p', 'runs', ':run', 'stop'], ({ project, run, params }) => {
      const l = needLauncher()
      run()
      return l.stop(project(), params.run!)
    }],
    ['POST', ['projects', ':p', 'prompt'], async ({ project, params, body }) => {
      const l = needLauncher()
      const text = field(body, 'text')
      const file = field(body, 'file')
      if (typeof text !== 'string' || !text.trim()) throw bad('text is required')
      if (file !== undefined && typeof file !== 'string') throw bad('file must be a string')
      if (file !== undefined) safe(file)
      const dir = project()
      if (prompting.has(params.p!)) throw new HttpError(409, 'a prompt is already running for this project')
      prompting.add(params.p!)
      try { return await l.prompt(dir, text, file) } finally { prompting.delete(params.p!) }
    }],
  ]

  /** Checks a reply's shape. The question it answers is checked against the run's open questions. */
  function replyOf(body: unknown): Reply {
    const id = field(body, 'id')
    if (typeof id !== 'string' || !id) throw bad('id is required')
    if (field(body, 'kind') === 'approve') {
      const approved = field(body, 'approved')
      if (typeof approved !== 'boolean') throw bad('approved must be true or false')
      return { id, kind: 'approve', approved }
    }
    if (field(body, 'kind') === 'escalation') {
      const decision = field(body, 'decision')
      const by = field(body, 'by')
      const note = field(body, 'note')
      if (decision !== 'continue' && decision !== 'stop' && decision !== 'later') throw bad('decision must be continue, stop or later')
      if (typeof by !== 'string' || !by) throw bad('by is required')
      if (note !== undefined && typeof note !== 'string') throw bad('note must be a string')
      return { id, kind: 'escalation', decision, by, ...(note === undefined ? {} : { note }) }
    }
    throw bad('kind must be approve or escalation')
  }

  const send = (res: ServerResponse, status: number, body: unknown) => {
    if (res.headersSent) return res.end()
    res.statusCode = status
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(body))
  }

  async function proxyRemote(envId: string, rest: string[], req: IncomingMessage, res: ServerResponse) {
    /** Ends the upstream response before refusing, so a refused body does not hold a socket open. */
    const refuse = async (message: string, upstream?: Response): Promise<never> => {
      await upstream?.body?.cancel().catch(() => {})
      throw new HttpError(502, message)
    }
    const env = getEnvironment(envId, configDir)
    if (!env) throw new HttpError(404, `no environment ${envId}`)
    const targetUrl = `${env.url}/api/${rest.map(encodeURIComponent).join('/')}${rawQuery(req)}`
    const method = req.method ?? 'GET'
    const rawBody = method === 'POST' || method === 'PUT' ? await readRawBody(req) : undefined
    const headers: Record<string, string> = {}
    if (env.token) headers.authorization = `Bearer ${env.token}`
    if (method === 'POST' || method === 'PUT' || method === 'DELETE') headers['content-type'] = 'application/json'

    // A redirect would replay this request (body included) anywhere the remote names, this API's loopback included.
    const hangUp = new AbortController()
    const onClose = () => hangUp.abort()
    res.once('close', onClose)
    let upstream: Response
    try {
      upstream = await fetcher(targetUrl, {
        method,
        headers,
        redirect: 'manual',
        ...(rawBody && rawBody.length > 0 ? { body: new Uint8Array(rawBody) } : {}),
        signal: AbortSignal.any([AbortSignal.timeout(PROXY_TIMEOUT_MS), hangUp.signal]),
      })
      if (upstream.status >= 300 && upstream.status < 400) await refuse('remote redirected; refusing', upstream)
      const type = upstream.headers.get('content-type')
      // A typeless body is refused like a disallowed one: nothing relayed here should rely on CSP alone to be inert.
      if (!type) return refuse('remote returned no content type; refusing', upstream)
      if (!PROXY_TYPES.test(type)) return refuse('remote returned an unsupported content type', upstream)
      const declared = Number(upstream.headers.get('content-length') ?? NaN)
      if (Number.isFinite(declared) && declared > PROXY_MAX_BYTES) await refuse(`remote returned more than ${PROXY_MAX_BYTES} bytes`, upstream)
      res.statusCode = upstream.status
      res.setHeader('content-type', type)
      res.setHeader('content-security-policy', "sandbox; default-src 'none'")
      if (!upstream.body) return res.end()
      // Stream, so a long response or an event stream arrives as it happens instead of after it ends.
      const reader = upstream.body.getReader()
      let sent = 0
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        sent += value.length
        if (sent > PROXY_MAX_BYTES) { await reader.cancel().catch(() => {}); return res.destroy() }
        if (!res.write(value)) {
          // A client that hangs up never drains: unblock on 'close' as well, or this loop waits forever.
          await new Promise<void>((flushed) => {
            const unblock = () => { res.off('drain', unblock); res.off('close', unblock); flushed() }
            res.once('drain', unblock)
            res.once('close', unblock)
          })
        }
        if (res.destroyed) { await reader.cancel().catch(() => {}); return }
      }
      if (res.destroyed) return
      res.end()
    } catch (e) {
      if (e instanceof HttpError) throw e
      if (res.destroyed || res.writableEnded) return
      throw new HttpError(502, `Could not reach ${env.name}: ${(e as Error).message}`)
    } finally {
      res.off('close', onClose)
    }
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    // A web page can reach this port from the browser. Host stops DNS rebinding; JSON-only writes stop a cross-site form or text/plain POST.
    if (!hostAllowed(req)) throw new HttpError(403, token ? 'host is not allowed' : 'this API answers only on localhost')
    if ((req.method === 'POST' || req.method === 'PUT' || req.method === 'DELETE') && !/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) {
      throw new HttpError(415, 'writes must be sent as application/json')
    }
    const pathname = rawPath(req)
    // Decode each segment on its own, so an encoded slash stays inside one segment and is then refused as unsafe.
    const rawSegments = pathname.split('/').filter(Boolean).slice(1).map((s) => {
      try { return decodeURIComponent(s) } catch { throw bad('malformed URL') }
    })
    for (const s of rawSegments) { try { safe(s) } catch { throw bad(`"${s}" is not a safe name`) } }

    // Auth status & login endpoints stay accessible before authentication so browsers on Tailscale can establish an HttpOnly session cookie.
    if (req.method === 'GET' && rawSegments.length === 2 && rawSegments[0] === 'auth' && rawSegments[1] === 'status') {
      send(res, 200, { authRequired: Boolean(token), authenticated: isAuthenticated(req) } satisfies AuthStatus)
      return
    }
    if (req.method === 'POST' && rawSegments.length === 2 && rawSegments[0] === 'auth' && rawSegments[1] === 'login') {
      const body = await readBody(req)
      const supplied = field(body, 'token')
      if (!token) { send(res, 200, { ok: true }); return }
      if (typeof supplied !== 'string' || !tokenMatches(supplied, token)) throw new HttpError(401, 'invalid access token')
      const secure = String(req.headers['x-forwarded-proto'] ?? '').toLowerCase() === 'https' ? '; Secure' : ''
      const session = randomBytes(32).toString('hex')
      sessions.add(session)
      res.setHeader('set-cookie', `${AUTH_COOKIE}=${session}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MAX_AGE_S}${secure}`)
      send(res, 200, { ok: true })
      return
    }
    if (!isAuthenticated(req)) throw new HttpError(401, 'unauthorized: access token required')

    // Environment-scoped routes: `/api/env/local/...` dispatches locally; `/api/env/<remote>/...` proxies over HTTP with bearer auth.
    let segments = rawSegments
    if (segments[0] === 'env' && segments.length >= 3) {
      const envId = segments[1]!
      const rest = segments.slice(2)
      if (envId !== 'local') {
        await proxyRemote(envId, rest, req, res)
        return
      }
      segments = rest
    }

    const route = routes.find(([m, pattern]) => m === req.method && pattern.length === segments.length && pattern.every((p, i) => p.startsWith(':') || p === segments[i]))
    if (!route) throw new HttpError(404, `no route for ${req.method} ${pathname}`)
    const params: Record<string, string> = {}
    route[1].forEach((p, i) => { if (p.startsWith(':')) params[p.slice(1)] = segments[i]! })

    const project = () => {
      const dir = projectPath(params.p!, configDir)
      if (!dir) throw new HttpError(404, `no project ${params.p}`)
      if (!existsSync(dir)) throw new HttpError(404, `project folder ${dir} is missing`)
      return dir
    }
    const run = () => runPath(project(), params.run!)
    const body = req.method === 'POST' || req.method === 'PUT' ? await readBody(req) : undefined
    const out = await route[2]({ params, body, res, url: req.url ?? '/', project, run })
    if (!res.headersSent && !res.writableEnded) send(res, 200, out)
  }

  return (req, res, next) => {
    const pathname = rawPath(req)
    if (pathname !== '/api' && !pathname.startsWith('/api/')) {
      if (next) return next()
      return send(res, 404, { error: 'not found' } satisfies ApiError)
    }
    // Nothing this API serves should ever be sniffed into something a browser will execute.
    res.setHeader('x-content-type-options', 'nosniff')
    handle(req, res).catch((e: unknown) => {
      const message = (e as Error).message
      // projects.ts speaks in messages: an unsafe name is the caller's mistake, a missing folder is a missing resource.
      const status = e instanceof HttpError ? e.status : /not a safe/.test(message) ? 400 : /does not exist/.test(message) ? 404 : 500
      send(res, status, { error: message } satisfies ApiError)
    })
  }
}
