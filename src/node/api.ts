// The app's thin local HTTP JSON API (ADR 0002): one handler over `projects.ts`, serving exactly `src/api-types.ts`.
// It never imports a launcher; start, stop and prompt go through the one passed in. Anything it reads lives under a
// project's `.lattice/`, and every path segment of a request must be a safe name before any route sees it.
import { execFile } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, rmSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { HARNESSES, type Harness, type HarnessInfo, type ApiError, type Launcher, type Reply } from '../api-types.ts'
import { EFFORTS, type Effort, type Routine } from '../core/model.ts'
import { newFile, saveFile } from './edit-file.ts'
import { listHarnesses } from './harnesses.ts'
import {
  addExample, addProject, attempt, listProjects, listRoutines, listRuns, projectPath, questions, readRoutine, removeProject, safe, seedRoles,
} from './projects.ts'

class HttpError extends Error {
  status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}

type Ctx = { params: Record<string, string>; body: unknown; res: ServerResponse; project: () => string; run: () => string }
type Route = [method: string, pattern: string[], handler: (c: Ctx) => unknown | Promise<unknown>]

const MAX_BODY = 1_000_000
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((done, fail) => {
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > MAX_BODY) { fail(new HttpError(413, 'body too large')); req.destroy() } else chunks.push(c)
    })
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8')
      if (!text) return done(undefined)
      try { done(JSON.parse(text)) } catch { fail(new HttpError(400, 'body is not valid JSON')) }
    })
    req.on('error', fail)
  })
}

/** The request path as sent. `new URL` would resolve `..` away before the safe-name check could refuse it. */
const rawPath = (req: IncomingMessage) => (req.url ?? '/').split(/[?#]/, 1)[0]!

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

export function createApi(o: { launcher?: Launcher; configDir?: string; pickFolder?: FolderPicker; harnesses?: () => Promise<HarnessInfo[]> } = {}): (req: IncomingMessage, res: ServerResponse, next?: () => void) => void {
  const { launcher, configDir, pickFolder = nativePickFolder } = o
  const getHarnesses = o.harnesses ?? (() => listHarnesses())
  const prompting = new Set<string>()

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
    ['GET', ['projects', ':p', 'runs', ':run', 'routine.json'], ({ run, res }) => textFile(res, path.join(run(), 'routine.json'), 'application/json')],
    ['GET', ['projects', ':p', 'runs', ':run', 'log.jsonl'], ({ run, res }) => textFile(res, path.join(run(), 'log.jsonl'), 'text/plain; charset=utf-8')],
    ['GET', ['projects', ':p', 'runs', ':run', 'questions'], ({ project, run, params }) => { run(); return questions(project(), params.run!) }],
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
      return l.start(dir, file, { harness: harness as Harness, ...(model ? { model } : {}), ...(effort ? { effort } : {}) })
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

  async function handle(req: IncomingMessage, res: ServerResponse) {
    // A web page can reach this port from the browser. Host stops DNS rebinding; JSON-only writes stop a cross-site form or text/plain POST.
    if (!LOCAL_HOST.test(req.headers.host ?? '')) throw new HttpError(403, 'this API answers only on localhost')
    if ((req.method === 'POST' || req.method === 'PUT' || req.method === 'DELETE') && !/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) {
      throw new HttpError(415, 'writes must be sent as application/json')
    }
    const pathname = rawPath(req)
    // Decode each segment on its own, so an encoded slash stays inside one segment and is then refused as unsafe.
    const segments = pathname.split('/').filter(Boolean).slice(1).map((s) => {
      try { return decodeURIComponent(s) } catch { throw bad('malformed URL') }
    })
    for (const s of segments) { try { safe(s) } catch { throw bad(`"${s}" is not a safe name`) } }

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
    const out = await route[2]({ params, body, res, project, run })
    if (!res.headersSent && !res.writableEnded) send(res, 200, out)
  }

  return (req, res, next) => {
    const pathname = rawPath(req)
    if (pathname !== '/api' && !pathname.startsWith('/api/')) {
      if (next) return next()
      return send(res, 404, { error: 'not found' } satisfies ApiError)
    }
    handle(req, res).catch((e: unknown) => {
      const message = (e as Error).message
      // projects.ts speaks in messages: an unsafe name is the caller's mistake, a missing folder is a missing resource.
      const status = e instanceof HttpError ? e.status : /not a safe/.test(message) ? 400 : /does not exist/.test(message) ? 404 : 500
      send(res, status, { error: message } satisfies ApiError)
    })
  }
}
