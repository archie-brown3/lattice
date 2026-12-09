// The project registry and what the app lists off disk. Every function takes the project's path: a project is any
// folder, git optional, never assumed to be cwd (ADR 0002). Nothing here writes a run's files; `log.jsonl` is the runner's.
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { ceiling } from '../core/ceiling.ts'
import type { Routine, RunState } from '../core/model.ts'
import type { RunEvent } from '../core/run.ts'
import { validate, type Issue } from '../core/validate.ts'
import { find } from '../core/walk.ts'
import type {
  AttemptDetail, BlockRun, GitInfo, ProjectSummary, QuestionItem, Reply, RoutineDetail, RoutineSummary, RunStatus, RunSummary,
} from '../api-types.ts'
import { checkRoutine, roleIssues } from './cli.ts'
import { versionOf } from './edit-file.ts'
import { readLog } from './run-folder.ts'

const JUDGE_USD = 0.25 // default, review: matches `graph`'s cap on one judge session
const SAFE_ID = /^[A-Za-z0-9][\w.-]*$/

/** Ids and file names that reach the disk must be one safe path segment, so a URL can never climb out of `.lattice/`. */
export function safe(id: string): string {
  if (!SAFE_ID.test(id) || id.includes('..')) throw new Error(`"${id}" is not a safe name`)
  return id
}

// ── registry ──────────────────────────────────────────────────────

type Entry = { id: string; path: string; name: string }

export function configDir(): string {
  return process.env.LATTICE_CONFIG_DIR || path.join(homedir(), '.config', 'lattice')
}

function readRegistry(dir: string): Entry[] {
  const file = path.join(dir, 'projects.json')
  if (!existsSync(file)) return []
  // A corrupt registry throws rather than reading as empty: the next write would erase every registered project.
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as { projects?: Entry[] } | null
  return Array.isArray(parsed?.projects) ? parsed.projects : []
}

function writeRegistry(dir: string, projects: Entry[]) {
  mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'projects.json')
  writeFileSync(file + '.tmp', JSON.stringify({ projects }, null, 2))
  renameSync(file + '.tmp', file)
}

/** Normalizes HTTPS and SSH git remote URLs to a canonical lowercase `host/owner/repo` key for matching repos across machines. */
export function normalizeGitRemote(raw: string): string | undefined {
  const s = raw.trim()
  if (!s) return undefined
  let hostPath: string | undefined
  const scp = s.match(/^(?:[^@]+@)?([^:/\s]+):(.+)$/)
  if (scp && !/^[a-z]+:\/\//i.test(s)) {
    hostPath = `${scp[1]}/${scp[2]}`
  } else {
    try {
      const u = new URL(s)
      hostPath = `${u.hostname}${u.pathname}`
    } catch { return undefined }
  }
  const clean = hostPath.replace(/\/+$/, '').replace(/\.git$/i, '').replace(/\/+$/, '').toLowerCase()
  return clean || undefined
}

function gitOut(dir: string, args: string[]): string | undefined {
  try {
    return execFileSync('git', args, { cwd: dir, encoding: 'utf8', timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch { return undefined }
}

/** Reads lightweight git metadata for matching projects across environments and warning on unpushed/dirty state. */
function readGitInfo(dir: string): GitInfo | undefined {
  const remoteRaw = gitOut(dir, ['remote', 'get-url', 'origin'])
  const head = gitOut(dir, ['rev-parse', '--short', 'HEAD'])
  const branch = gitOut(dir, ['symbolic-ref', '--short', 'HEAD'])
  const status = gitOut(dir, ['status', '--porcelain'])
  const remote = remoteRaw ? normalizeGitRemote(remoteRaw) : undefined
  if (!remote && !head && !branch && status === undefined) return undefined
  return {
    ...(remote ? { remote } : {}),
    ...(head ? { head } : {}),
    ...(branch ? { branch } : {}),
    ...(status !== undefined ? { dirty: status.length > 0 } : {}),
  }
}

const summary = (e: Entry): ProjectSummary => {
  const missing = !existsSync(e.path)
  const git = !missing && existsSync(path.join(e.path, '.git'))
  const gitInfo = git ? readGitInfo(e.path) : undefined
  return { id: e.id, name: e.name, path: e.path, missing, git, ...(gitInfo ? { gitInfo } : {}) }
}

export function listProjects(dir = configDir()): ProjectSummary[] {
  return readRegistry(dir).map(summary)
}

export function projectPath(id: string, dir = configDir()): string | undefined {
  return readRegistry(dir).find((e) => e.id === id)?.path
}

const STARTER = fileURLToPath(new URL('../../examples/starter', import.meta.url))

/** Registers a folder and creates its `.lattice/`. Shared roles in `<dir>/roles` copy in without overwriting the project's own;
 *  a folder that had no roles also gets the starter ones, so a routine can start in it. */
export function addProject(folder: string, dir = configDir()): ProjectSummary {
  const full = path.resolve(folder)
  if (!existsSync(full) || !statSync(full).isDirectory()) throw new Error(`${full} does not exist or is not a folder`)
  const projects = readRegistry(dir)
  const known = projects.find((e) => e.path === full)
  if (known) return summary(known)

  const name = path.basename(full)
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'project'
  let id = slug
  for (let n = 2; projects.some((e) => e.id === id); n++) id = `${slug}-${n}`

  for (const d of ['routines', 'roles', 'runs']) mkdirSync(path.join(full, '.lattice', d), { recursive: true })
  seedRoles(full, dir)

  const entry = { id, path: full, name }
  writeRegistry(dir, [...projects, entry])
  return summary(entry)
}

/** Gives a project roles to start from (ADR 0002): the shared roles in the config folder, then, if it has none of its
 *  own, the starter roles. Nothing is overwritten, so a shared role wins over a starter of the same name. */
export function seedRoles(project: string, dir = configDir()) {
  const roles = path.join(project, '.lattice', 'roles')
  mkdirSync(roles, { recursive: true })
  const bare = !readdirSync(roles).some((f) => f.endsWith('.md'))
  for (const from of [path.join(dir, 'roles'), ...(bare ? [path.join(STARTER, '.lattice', 'roles')] : [])]) {
    if (existsSync(from)) cpSync(from, roles, { recursive: true, force: false })
  }
}

/** Copies the starter example into the config folder (once; a copy that exists is never overwritten) and registers it.
 *  A copy, so running its routines never touches this repo. */
export function addExample(dir = configDir()): ProjectSummary {
  const dest = path.join(dir, 'example')
  if (!existsSync(dest)) cpSync(STARTER, dest, { recursive: true, filter: (src) => !src.includes(`${path.sep}.lattice${path.sep}runs`) })
  return addProject(dest, dir)
}

/** Unregisters only; nothing on disk is deleted. */
export function removeProject(id: string, dir = configDir()) {
  writeRegistry(dir, readRegistry(dir).filter((e) => e.id !== id))
}

// ── routines ──────────────────────────────────────────────────────

const routinesDir = (project: string) => path.join(project, '.lattice', 'routines')
const errorsOf = (issues: Issue[]) => issues.filter((i) => i.level === 'error').length
const warningsOf = (issues: Issue[]) => issues.length - errorsOf(issues)

/** What `graph validate` reports: the validator (shape pass included), then, when that holds, the roles the routine names. */
function issuesOf(project: string, r: Routine): Issue[] {
  const issues = validate(r)
  return errorsOf(issues) > 0 ? issues : [...issues, ...roleIssues(project, r)]
}

function parseJson(file: string): { routine?: Routine; loadError?: string } {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return { loadError: 'not a routine: expected a JSON object' }
    }
    return { routine: parsed as Routine }
  } catch (e) { return { loadError: (e as Error).message } }
}

async function loadTs(file: string): Promise<{ routine?: Routine; loadError?: string }> {
  try {
    // The mtime in the query makes an edited file re-import instead of hitting the module cache.
    const mod = await import(pathToFileURL(file).href + `?t=${statSync(file).mtimeMs}`)
    if (!mod.default || typeof mod.default !== 'object') return { loadError: `${path.basename(file)} has no default export: export default a Routine` }
    return { routine: mod.default as Routine }
  } catch (e) { return { loadError: (e as Error).message } }
}

function summarise(file: string, editable: boolean, loaded: { routine?: Routine; loadError?: string }, issues: Issue[]): RoutineSummary {
  const base = file.replace(/\.[^.]+$/, '')
  const name = typeof loaded.routine?.name === 'string' ? loaded.routine.name : base
  return {
    file, name, editable,
    errors: errorsOf(issues) + (loaded.loadError ? 1 : 0), warnings: warningsOf(issues),
    ...(loaded.loadError ? { loadError: loaded.loadError } : {}),
  }
}

/** `.json` routines are validated here; `.ts` ones need an async import, so they list by file name until `readRoutine` opens them. */
export function listRoutines(project: string): RoutineSummary[] {
  const dir = routinesDir(project)
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter((f) => /\.(json|ts)$/.test(f)).sort().map((file) => {
    if (file.endsWith('.ts')) return summarise(file, false, {}, [])
    const loaded = parseJson(path.join(dir, file))
    return summarise(file, true, loaded, loaded.routine ? issuesOf(project, loaded.routine) : [])
  })
}

/** Role names available in `<project>/.lattice/roles/*.md`. */
export function listRoles(project: string): string[] {
  const dir = path.join(project, '.lattice', 'roles')
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)).sort()
}

export async function readRoutine(project: string, file: string): Promise<RoutineDetail> {
  const full = path.join(routinesDir(project), safe(file))
  if (!file.endsWith('.json') && !file.endsWith('.ts')) throw new Error(`"${file}" is not a routine file`)
  const editable = file.endsWith('.json')
  const loaded = editable ? parseJson(full) : await loadTs(full)
  const roles = listRoles(project)
  // The callees are loaded so a `call` shows its callee's issues and cost, as `graph validate` does.
  const { issues, calls } = loaded.routine ? await checkRoutine(project, loaded.routine, path.join('.lattice', 'routines', file)) : { issues: [], calls: {} }
  const detail = summarise(file, editable, loaded, issues)
  if (!loaded.routine) return { ...detail, issues, roles }
  // A routine that fails its checks has no meaningful ceiling.
  const sound = errorsOf(issues) === 0
  return {
    ...detail, routine: loaded.routine, issues, roles,
    ...(editable ? { version: versionOf(loaded.routine) } : {}),
    ...(sound ? { ceiling: ceiling(loaded.routine, JUDGE_USD, calls) } : {}),
  }
}

// ── runs ──────────────────────────────────────────────────────────

const runDir = (project: string, run: string) => path.join(project, '.lattice', 'runs', safe(run))

function jsonl<T>(file: string): T[] {
  if (!existsSync(file)) return []
  const out: T[] = []
  for (const text of readFileSync(file, 'utf8').split('\n')) {
    if (!text) continue
    try { out.push(JSON.parse(text) as T) } catch { /* torn line */ }
  }
  return out
}

/** The questions in `questions.jsonl` that `answers.jsonl` has no reply for. */
export function questions(project: string, run: string): QuestionItem[] {
  const dir = runDir(project, run)
  const answered = new Set(jsonl<Reply>(path.join(dir, 'answers.jsonl')).map((a) => a.id))
  return jsonl<QuestionItem>(path.join(dir, 'questions.jsonl')).filter((q) => !answered.has(q.id))
}

/** Whether a run's `pid` names a process that is still there: the app tails a live run's logs and stops polling an ended one. */
export function isRunAlive(dir: string): boolean {
  try {
    const text = readFileSync(path.join(dir, 'pid'), 'utf8').trim()
    const pid = Number(text)
    if (!Number.isInteger(pid) || pid <= 0) return false
    process.kill(pid, 0)
    return true
  } catch (e) {
    // EPERM means the process exists but is not ours to signal; a missing pid file or a dead pid means it is gone.
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function summariseRun(project: string, id: string): RunSummary {
  const dir = runDir(project, id)
  const log = readLog(dir)
  const events = log.map((l) => l.event)
  const end = events.findLast((e): e is Extract<RunEvent, { type: 'end' }> => e.type === 'end')
  const open = questions(project, id).length
  // Only a run that ended failed shows a failure: a block may exit failed inside a run that still ends done.
  const lastFailure = end?.state === 'failed'
    ? events.findLast((e): e is Extract<RunEvent, { type: 'exit' }> => e.type === 'exit' && e.failure !== undefined)?.failure
    : undefined
  // A Stop from the app (the toolbar, or answering stop to an escalation) ends the log `failed`; it reads as stopped, not as a failure.
  const stoppedByApp = end?.state === 'failed' && events.some((e) => (e.type === 'exit' && e.reason === 'stopped from the app') || (e.type === 'answer' && e.answer?.decision === 'stop'))
  const status: RunStatus = stoppedByApp ? 'stopped' : end ? end.state : isRunAlive(dir) ? (open > 0 ? 'waiting-on-you' : 'running') : 'stopped'
  const routine = (() => {
    try { return (JSON.parse(readFileSync(path.join(dir, 'routine.json'), 'utf8')) as Routine).name } catch { return id }
  })()
  // The end event carries the runner's total, judges included; a run still going (or killed) sums its attempts so far.
  const usd = end?.usd ?? events.reduce((sum, e) => sum + (e.type === 'attempt' ? e.attempt.usd : 0), 0)
  return { // an ended run waits on no one, whatever questions.jsonl still holds
    id, routine, status, questions: end ? 0 : open, usd: Math.round(usd * 1e6) / 1e6,
    started: log[0]?.at ?? statSync(dir).birthtime.toISOString(),
    ...(end ? { ended: log.at(-1)!.at } : {}),
    ...(lastFailure ? { failure: lastFailure } : {}),
  }
}

/** Newest first, without child runs: a parent's `call` node links to its own. Run ids start with their timestamp, so the id sorts by start. */
export function listRuns(project: string): RunSummary[] {
  const root = path.join(project, '.lattice', 'runs')
  if (!existsSync(root)) return []
  return readdirSync(root).filter((d) => SAFE_ID.test(d) && !existsSync(path.join(root, d, 'parent.json'))).sort().reverse().map((id) => summariseRun(project, id))
}

const EXIT_STATE: Partial<Record<Extract<RunEvent, { type: 'exit' }>['state'], RunState>> = { done: 'done', limit: 'limit', failed: 'failed', waiting: 'waiting', paused: 'paused' }

/** How one block fared in every run of `routine` that had it, newest first. Read on demand, not on the runs poll. */
export function blockRuns(project: string, block: string, routine: string): BlockRun[] {
  return listRuns(project).flatMap(({ id, routine: name, started }) => {
    const dir = runDir(project, id)
    const snapshot = readJson(path.join(dir, 'routine.json')) as Routine | undefined
    if (name !== routine || !Array.isArray(snapshot?.blocks) || !find(snapshot, block)) return []
    const row: BlockRun = { run: id, started, state: 'idle', attempts: 0, failed: 0, usd: 0, ms: 0 }
    let began = 0
    let ended = false
    for (const { at, event: e } of readLog(dir)) {
      if (e.type === 'start') row.dry = e.dry
      else if (e.type === 'end') ended = true
      else if (e.type === 'step' && e.id === block) row.state = e.state
      else if (e.type === 'exit' && e.at === block) {
        row.state = EXIT_STATE[e.state] ?? row.state
        if (e.failure) row.failure = e.failure
      } else if (e.type === 'attempt-start' && e.step === block) began = Date.parse(at)
      else if (e.type === 'attempt' && e.step === block) {
        row.attempts++
        row.usd = Math.round((row.usd + e.attempt.usd) * 1e6) / 1e6
        if (began) row.ms += Date.parse(at) - began
        if (e.attempt.failure && e.attempt.failure.code !== 'harness-cancelled') { row.failed++; row.failure = e.attempt.failure }
      }
    }
    // As the canvas reads it: a step still running when its run is over never finished.
    if (row.state === 'running' && (ended || !isRunAlive(dir))) row.state = 'cancelled'
    return [row]
  })
}

function readJson(file: string): unknown {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return undefined }
}

export function attempt(project: string, run: string, step: string, n: number): AttemptDetail {
  if (!Number.isInteger(n) || n < 1) throw new Error(`"${n}" is not a safe attempt number`)
  const dir = path.join(runDir(project, run), safe(step), String(n))
  const manifest = readJson(path.join(dir, 'manifest.json'))
  const result = readJson(path.join(dir, 'result.json'))
  return {
    step, n, transcriptPath: path.join(dir, 'transcript.jsonl'),
    ...(manifest === undefined ? {} : { manifest }), ...(result === undefined ? {} : { result }),
  }
}
