/// <reference lib="dom" />
// The shell's one door to the server: the HTTP contract in src/api-types.ts, and the URL as the app's state.
import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { HARNESSES } from '../api-types.ts'
import type {
  ApiError, AttemptDetail, AuthStatus, BlockRun, EnvironmentStatus, Harness, HarnessInfo, LogChunk, LogStream, ProjectSummary, QuestionItem, Reply, RoutineDetail, RoutineSummary, RunSummary, ServerInfo, StartOptions,
} from '../api-types.ts'
import type { Routine } from '../core/model.ts'
import { money } from '../graph.ts'
import { clock } from '../live.ts'

const seg = encodeURIComponent
export const envPrefix = (env?: string) => (!env || env === 'local' ? '/api' : `/api/env/${seg(env)}`)
const root = (p: string, env?: string) => `${envPrefix(env)}/projects/${seg(p)}`

/** The run's URL prefix, the base `useRunLog` and `fetchRoutine` poll. */
export const runBase = (p: string, run: string, env?: string) => `${root(p, env)}/runs/${seg(run)}/`

async function call<T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown): Promise<T> {
  // The server refuses any write that is not application/json (a web page cannot send that cross-site), body or no body.
  const res = await fetch(url, { method, cache: 'no-store', ...(method === 'GET' ? {} : { headers: { 'content-type': 'application/json' } }), ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  const text = await res.text()
  let json: unknown
  try { json = JSON.parse(text) } catch { /* not JSON: report it below */ }
  if (!res.ok) throw new Error((json as ApiError | undefined)?.error ?? `${method} ${url} answered ${res.status}`)
  return json as T
}

export function forEnv(env?: string) {
  const pre = envPrefix(env)
  return {
    info: () => call<ServerInfo>('GET', `${pre}/info`),
    harnesses: () => call<HarnessInfo[]>('GET', `${pre}/harnesses`),
    projects: () => call<ProjectSummary[]>('GET', `${pre}/projects`),
    addProject: (path: string) => call<ProjectSummary>('POST', `${pre}/projects`, { path }),
    pickFolder: () => call<{ path?: string; cancelled?: boolean }>('POST', `${pre}/pick-folder`),
    addExample: () => call<ProjectSummary>('POST', `${pre}/projects/example`),
    removeProject: (id: string) => call<void>('DELETE', root(id, env)),
    routines: (p: string) => call<RoutineSummary[]>('GET', `${root(p, env)}/routines`),
    createRoutine: (p: string, file: string) => call<RoutineDetail>('POST', `${root(p, env)}/routines`, { file }),
    routine: (p: string, file: string) => call<RoutineDetail>('GET', `${root(p, env)}/routines/${seg(file)}`),
    saveRoutine: (p: string, file: string, body: { base: string; routine: Routine; undo?: boolean }) => call<RoutineDetail>('PUT', `${root(p, env)}/routines/${seg(file)}`, body),
    deleteRoutine: (p: string, file: string) => call<void>('DELETE', `${root(p, env)}/routines/${seg(file)}`),
    runs: (p: string) => call<RunSummary[]>('GET', `${root(p, env)}/runs`),
    start: (p: string, file: string, o: StartOptions | Harness = { harness: 'claude' }) => {
      const opts = typeof o === 'string' ? { harness: o } : o
      return call<{ run: string }>('POST', `${root(p, env)}/runs`, {
        file, harness: opts.harness,
        ...(opts.model ? { model: opts.model } : {}),
        ...(opts.effort ? { effort: opts.effort } : {}),
      })
    },
    stop: (p: string, run: string) => call<{ stopped: boolean; reason?: string }>('POST', `${runBase(p, run, env)}stop`),
    questions: (p: string, run: string) => call<QuestionItem[]>('GET', `${runBase(p, run, env)}questions`),
    answer: (p: string, run: string, r: Reply) => call<void>('POST', `${runBase(p, run, env)}answers`, r),
    attempt: (p: string, run: string, step: string, n: number) => call<AttemptDetail>('GET', `${runBase(p, run, env)}attempts/${seg(step)}/${n}`),
    logs: (p: string, run: string) => call<LogStream[]>('GET', `${runBase(p, run, env)}logs`),
    blockRuns: (p: string, block: string, routine: string) => call<BlockRun[]>('GET', `${root(p, env)}/runs/blocks/${seg(block)}?routine=${encodeURIComponent(routine)}`),
    logChunk: (p: string, run: string, stream: string, offset?: number) =>
      call<LogChunk>('GET', `${runBase(p, run, env)}logs/${seg(stream)}${offset === undefined ? '' : `?offset=${offset}`}`),
    prompt: (p: string, text: string, file?: string) => call<{ ok: boolean; summary: string; file?: string; usd: number }>('POST', `${root(p, env)}/prompt`, { text, ...(file ? { file } : {}) }),
  }
}

export const api = {
  ...forEnv('local'),
  authStatus: () => call<AuthStatus>('GET', '/api/auth/status'),
  login: (token: string) => call<{ ok: boolean }>('POST', '/api/auth/login', { token }),
  environments: () => call<EnvironmentStatus[]>('GET', '/api/environments'),
  addEnvironment: (body: { name: string; url: string; token?: string; ssh?: string; force?: boolean }) => call<EnvironmentStatus>('POST', '/api/environments', body),
  removeEnvironment: (id: string) => call<void>('DELETE', `/api/environments/${seg(id)}`),
}

// ── URL state: ?env=&project=&view=design|runs&routine=&run=&node=&tab=canvas|logs&stream= ──

export type Route = {
  env?: string; project?: string; view: 'design' | 'runs'; routine?: string; run?: string; node?: string
  /** The run's tab: the canvas (default) or its logs. */
  tab?: 'canvas' | 'logs'
  /** Which log stream the Logs tab shows. */
  stream?: string
}
const KEYS = ['project', 'routine', 'run', 'node', 'stream'] as const

export function parseRoute(search: string): Route {
  const q = new URLSearchParams(search)
  const route: Route = { view: q.get('view') === 'runs' ? 'runs' : 'design' }
  const env = q.get('env')
  if (env && env !== 'local') route.env = env
  const tab = q.get('tab')
  if (tab === 'logs' || tab === 'canvas') route.tab = tab
  for (const k of KEYS) { const v = q.get(k); if (v) route[k] = v }
  return route
}

/** `''` for the bare route; the default view, default `local` env and default canvas tab are left out. */
export function routeSearch(r: Route): string {
  const q = new URLSearchParams()
  if (r.env && r.env !== 'local') q.set('env', r.env)
  if (r.project) q.set('project', r.project)
  if (r.view === 'runs') q.set('view', 'runs')
  for (const k of KEYS) if (r[k]) q.set(k, r[k])
  if (r.tab && r.tab !== 'canvas') q.set('tab', r.tab)
  const s = q.toString()
  return s ? `?${s}` : ''
}

const listeners = new Set<() => void>()
const subscribe = (fn: () => void) => {
  listeners.add(fn)
  addEventListener('popstate', fn)
  return () => { listeners.delete(fn); removeEventListener('popstate', fn) }
}

/** The route, and a setter that merges a change in and pushes a history entry. `undefined` clears a key. */
export function useRoute(): [Route, (next: Partial<Route>) => void] {
  const search = useSyncExternalStore(subscribe, () => location.search)
  const route = useMemo(() => parseRoute(search), [search])
  const set = useCallback((next: Partial<Route>) => {
    const to = routeSearch({ ...parseRoute(location.search), ...next })
    if (to === location.search) return
    history.pushState(null, '', location.pathname + to)
    listeners.forEach((fn) => fn())
  }, [])
  return [route, set]
}

/** Switching harness clears the previous harness's model and drops any reasoning level the new harness does not support. */
export function reconcileStart(prev: StartOptions, nextHarness: Harness, harnesses?: HarnessInfo[]): StartOptions {
  if (prev.harness === nextHarness) return prev
  const info = harnesses?.find((h) => h.id === nextHarness)
  const keepEffort = prev.effort && (!info || info.efforts.includes(prev.effort)) ? prev.effort : undefined
  return { harness: nextHarness, ...(keepEffort ? { effort: keepEffort } : {}) }
}

const HARNESS_LABELS: Record<Harness, string> = { claude: 'Claude', agy: 'agy', pi: 'pi' }

/** The harness picker's choices: every harness while the target has not said, else its list with the rest shown as unavailable. */
export function harnessOptions(harnesses?: HarnessInfo[]): { id: Harness; label: string; available: boolean }[] {
  const known = harnesses?.length ? harnesses : undefined // an empty list is no answer, not "none"
  return HARNESSES.map((id) => ({ id, label: HARNESS_LABELS[id], available: !known || known.some((h) => h.id === id) }))
}

/** Switching the run environment: keep the harness when the target offers it, and only a model and reasoning level that target advertises. */
export function reconcileTarget(prev: StartOptions, harnesses?: HarnessInfo[]): StartOptions {
  const offers = harnessOptions(harnesses).filter((h) => h.available).map((h) => h.id)
  const harness = offers.includes(prev.harness) ? prev.harness : offers[0] ?? prev.harness
  const info = harnesses?.find((h) => h.id === harness)
  const keepModel = harness === prev.harness && prev.model && (!info || info.models.some((m) => m.id === prev.model)) ? prev.model : undefined
  const keepEffort = prev.effort && (!info || info.efforts.includes(prev.effort)) ? prev.effort : undefined
  return { harness, ...(keepModel ? { model: keepModel } : {}), ...(keepEffort ? { effort: keepEffort } : {}) }
}

/** A routine's file name without its extension: what the prompt bar and `graph` call it. */
export const stem = (file: string) => file.replace(/\.(json|ts)$/, '')

/** The routine a project opens on: the first that loads and has no errors, else the first. */
export const firstOpenable = (list?: RoutineSummary[]) => list?.find((r) => !r.loadError && r.errors === 0) ?? list?.[0]

/** The file a run's routine came from. A run records only the routine's name, so two files with it and neither named after it is no answer. */
export function routineFile(list: RoutineSummary[] | undefined, name: string): string | undefined {
  const named = list?.filter((r) => r.name === name) ?? []
  return (named.length === 1 ? named[0] : named.find((r) => stem(r.file) === name))?.file
}

const CONFIRM_ABOVE_USD = 5 // graph's rule: confirm when the ceiling is unbounded or above this

/** Whether a routine can start, and what to ask first. One rule for Start run and Run again. */
export function startRules(d?: RoutineDetail): { canStart: boolean; confirm?: string } {
  const canStart = !!d?.routine && !d.issues.some((i) => i.level === 'error')
  const usd = d?.ceiling?.usd
  if (usd == null) return { canStart, confirm: 'This run has no spending ceiling. Start?' }
  return usd > CONFIRM_ABOVE_USD ? { canStart, confirm: `This run could spend up to ${money(usd)}. Start?` } : { canStart }
}

/** How long an ended run took, as m:ss. */
export const duration = (started: string, ended?: string) =>
  ended ? clock(Math.max(0, (Date.parse(ended) - Date.parse(started)) / 1000)) : undefined

/** "3m ago": how long since an ISO time. */
export function ago(iso: string, now = Date.now()): string {
  const s = Math.max(0, (now - Date.parse(iso)) / 1000)
  if (Number.isNaN(s)) return ''
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  if (s < 86400 * 14) return `${Math.floor(s / 86400)}d ago`
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

/**
 * Finds the matching project on another environment: the same normalized git remote first (the only identity), then the same folder
 * name when the two checkouts have no conflicting remote. A name-only match says so, so the shell can ask before a run starts in it.
 */
export function matchProjectOnTarget(source: ProjectSummary, targetProjects: ProjectSummary[] | undefined): { project: ProjectSummary; byName: boolean } | undefined {
  if (!targetProjects) return undefined
  const present = targetProjects.filter((p) => !p.missing)
  const srcRemote = source.gitInfo?.remote
  if (srcRemote) {
    const byRemote = present.find((p) => p.gitInfo?.remote === srcRemote)
    if (byRemote) return { project: byRemote, byName: false }
  }
  // A name is a weaker claim than a remote: accept it only when the two checkouts cannot contradict each other.
  const byName = present.find((p) => p.name === source.name && (!srcRemote || !p.gitInfo?.remote))
  return byName ? { project: byName, byName: true } : undefined
}

const gitLabel = (p: ProjectSummary) => {
  const g = p.gitInfo
  if (!g?.head) return undefined
  return g.branch ? `${g.branch}@${g.head}` : g.head
}

/** Plain-English warning when starting a run on a different environment whose checkout differs from the one you are viewing. */
export function gitMismatchWarning(source: ProjectSummary, target: ProjectSummary, targetName: string): string | undefined {
  // Nothing to compare is itself worth saying: a run starting in a folder nobody matched is what the reader needs to check.
  if (!source.gitInfo || !target.gitInfo) return `Can't compare checkouts: one side has no git history. Verify the folder on ${targetName}.`
  const parts: string[] = []
  if (source.gitInfo.dirty) parts.push(`Current checkout has uncommitted changes that won't be on ${targetName}.`)
  if (target.gitInfo.dirty) parts.push(`${targetName} has uncommitted changes the run will work on top of.`)
  if (source.gitInfo.head && target.gitInfo.head && source.gitInfo.head !== target.gitInfo.head) {
    parts.push(`Current is ${gitLabel(source)}; ${targetName} is ${gitLabel(target)}.`)
  }
  return parts.length > 0 ? parts.join(' ') : undefined
}

const shellQuote = (s: string) => (/^[A-Za-z0-9_./:@-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`)

/** Wraps a local resume command in `ssh <target> -t 'cd <path> && ...'` when viewing a remote environment with SSH configured. */
export function remoteResumeCommand(base: string, ssh?: string, projectPath?: string): string {
  if (!ssh) return base
  const inner = projectPath ? `cd ${shellQuote(projectPath)} && ${base}` : base
  return `ssh ${shellQuote(ssh)} -t '${inner.replace(/'/g, "'\\''")}'`
}
