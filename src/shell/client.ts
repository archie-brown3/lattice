/// <reference lib="dom" />
// The shell's one door to the server: the HTTP contract in src/api-types.ts, and the URL as the app's state.
import { useCallback, useMemo, useSyncExternalStore } from 'react'
import type { ApiError, AttemptDetail, Harness, HarnessInfo, ProjectSummary, QuestionItem, Reply, RoutineDetail, RoutineSummary, RunSummary, StartOptions } from '../api-types.ts'
import type { Routine } from '../core/model.ts'
import { money } from '../graph.ts'
import { clock } from '../live.ts'

const seg = encodeURIComponent
const root = (p: string) => `/api/projects/${seg(p)}`

/** The run's URL prefix, the base `useRunLog` and `fetchRoutine` poll. */
export const runBase = (p: string, run: string) => `${root(p)}/runs/${seg(run)}/`

async function call<T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown): Promise<T> {
  // The server refuses any write that is not application/json (a web page cannot send that cross-site), body or no body.
  const res = await fetch(url, { method, cache: 'no-store', ...(method === 'GET' ? {} : { headers: { 'content-type': 'application/json' } }), ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  const text = await res.text()
  let json: unknown
  try { json = JSON.parse(text) } catch { /* not JSON: report it below */ }
  if (!res.ok) throw new Error((json as ApiError | undefined)?.error ?? `${method} ${url} answered ${res.status}`)
  return json as T
}

export const api = {
  harnesses: () => call<HarnessInfo[]>('GET', '/api/harnesses'),
  projects: () => call<ProjectSummary[]>('GET', '/api/projects'),
  addProject: (path: string) => call<ProjectSummary>('POST', '/api/projects', { path }),
  pickFolder: () => call<{ path?: string; cancelled?: boolean }>('POST', '/api/pick-folder'),
  addExample: () => call<ProjectSummary>('POST', '/api/projects/example'),
  removeProject: (id: string) => call<void>('DELETE', root(id)),
  routines: (p: string) => call<RoutineSummary[]>('GET', `${root(p)}/routines`),
  createRoutine: (p: string, file: string) => call<RoutineDetail>('POST', `${root(p)}/routines`, { file }),
  routine: (p: string, file: string) => call<RoutineDetail>('GET', `${root(p)}/routines/${seg(file)}`),
  saveRoutine: (p: string, file: string, body: { base: string; routine: Routine; undo?: boolean }) => call<RoutineDetail>('PUT', `${root(p)}/routines/${seg(file)}`, body),
  deleteRoutine: (p: string, file: string) => call<void>('DELETE', `${root(p)}/routines/${seg(file)}`),
  runs: (p: string) => call<RunSummary[]>('GET', `${root(p)}/runs`),
  start: (p: string, file: string, o: StartOptions | Harness = { harness: 'claude' }) => {
    const opts = typeof o === 'string' ? { harness: o } : o
    return call<{ run: string }>('POST', `${root(p)}/runs`, {
      file, harness: opts.harness,
      ...(opts.model ? { model: opts.model } : {}),
      ...(opts.effort ? { effort: opts.effort } : {}),
    })
  },
  stop: (p: string, run: string) => call<{ stopped: boolean; reason?: string }>('POST', `${runBase(p, run)}stop`),
  questions: (p: string, run: string) => call<QuestionItem[]>('GET', `${runBase(p, run)}questions`),
  answer: (p: string, run: string, r: Reply) => call<void>('POST', `${runBase(p, run)}answers`, r),
  attempt: (p: string, run: string, step: string, n: number) => call<AttemptDetail>('GET', `${runBase(p, run)}attempts/${seg(step)}/${n}`),
  prompt: (p: string, text: string, file?: string) => call<{ ok: boolean; summary: string; file?: string; usd: number }>('POST', `${root(p)}/prompt`, { text, ...(file ? { file } : {}) }),
}

// ── URL state: ?project=&view=design|runs&routine=&run=&node= ──────

export type Route = { project?: string; view: 'design' | 'runs'; routine?: string; run?: string; node?: string }
const KEYS = ['project', 'routine', 'run', 'node'] as const

export function parseRoute(search: string): Route {
  const q = new URLSearchParams(search)
  const route: Route = { view: q.get('view') === 'runs' ? 'runs' : 'design' }
  for (const k of KEYS) { const v = q.get(k); if (v) route[k] = v }
  return route
}

/** `''` for the bare route; the default view is left out. */
export function routeSearch(r: Route): string {
  const q = new URLSearchParams()
  if (r.project) q.set('project', r.project)
  if (r.view === 'runs') q.set('view', 'runs')
  for (const k of ['routine', 'run', 'node'] as const) if (r[k]) q.set(k, r[k])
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
