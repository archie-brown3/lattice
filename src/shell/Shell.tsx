import { Component, useEffect, useRef, useState, type ReactNode } from 'react'
import type { RunSummary } from '../api-types.ts'
import { Canvas } from '../canvas.tsx'
import { find } from '../core/walk.ts'
import { fresh, type Live } from '../demo.ts'
import { fetchRoutine, markWaiting, runStatus, useRunLog } from '../live.ts'
import type { Routine, RunState } from '../core/model.ts'
import type { Issue } from '../core/validate.ts'
import { api, firstOpenable, runBase, useRoute, type Route } from './client.ts'
import { shapeErrors } from './inspect.ts'
import { Inspector } from './Inspector.tsx'
import { PromptBar } from './PromptBar.tsx'
import { Questions } from './Questions.tsx'
import { Sidebar } from './Sidebar.tsx'
import { DesignBar, RunBar } from './Toolbar.tsx'

const SLOW_MS = 10_000
const LIVE_MS = 2_000
const LIVE = new Set(['running', 'waiting-on-you'])

/** Loads on a timer and keeps the last good answer through a failed poll. `key` names what is loaded; a new key never shows the old data. */
function usePoll<T>(key: string | undefined, load: () => Promise<T>, every: number | ((data?: T) => number)) {
  const [got, setGot] = useState<{ key?: string; data?: T; error?: string }>({})
  const [tick, setTick] = useState(0)
  const latest = useRef({ load, every })
  useEffect(() => { latest.current = { load, every } })
  useEffect(() => {
    if (key === undefined) return
    let alive = true
    let timer: ReturnType<typeof setTimeout>
    let last: T | undefined
    const go = async () => {
      try { last = await latest.current.load(); if (alive) setGot({ key, data: last }) } catch (e) {
        if (alive) setGot((g) => ({ key, data: g.key === key ? g.data : undefined, error: (e as Error).message }))
      }
      const { every: e } = latest.current
      if (alive) timer = setTimeout(go, typeof e === 'function' ? e(last) : e)
    }
    void go()
    return () => { alive = false; clearTimeout(timer) }
  }, [key, tick])
  const now = got.key === key ? got : {}
  return { data: now.data, error: now.error, reload: () => setTick((t) => t + 1) }
}

const useNow = (ms: number) => {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(id) }, [ms])
  return now
}

/** A short stable key for a routine's content: a changed or reloaded routine remounts the canvas, which only seeds itself once. */
const revision = (r: Routine) => {
  let h = 5381
  for (const c of JSON.stringify(r)) h = ((h << 5) + h + c.charCodeAt(0)) | 0
  return (h >>> 0).toString(36)
}

class Boundary extends Component<{ children: ReactNode }, { error?: string }> {
  state: { error?: string } = {}
  static getDerivedStateFromError(e: Error) { return { error: e.message } }
  render() { return this.state.error ? <Note mono bad>This routine could not be drawn: {this.state.error}</Note> : this.props.children }
}

/** One line in the work area. `bar` adds an empty toolbar above it, for the states that have no view of their own. */
function Note({ children, mono, bad, bar }: { children: ReactNode; mono?: boolean; bad?: boolean; bar?: boolean }) {
  return <>{bar && <header className="bar" />}<div className="stage"><p className="stage-note" data-mono={mono || undefined} data-bad={bad || undefined}>{children}</p></div></>
}

export default function Shell() {
  const [route, go] = useRoute()
  const projects = usePoll('projects', api.projects, SLOW_MS)
  const list = projects.data
  const picked = list?.find((p) => p.id === route.project) ?? (route.project ? undefined : list?.find((p) => !p.missing))
  const project = picked && !picked.missing ? picked.id : undefined

  const routines = usePoll(project && `routines:${project}`, () => api.routines(project!), SLOW_MS)
  const runs = usePoll(project && `runs:${project}`, () => api.runs(project!), (d) => (d?.some((r) => LIVE.has(r.status)) ? LIVE_MS : SLOW_MS))

  const file = route.routine ?? firstOpenable(routines.data)?.file
  const nav = (next: Partial<Route>) => go({ project, routine: undefined, run: undefined, node: undefined, view: 'design', ...next })

  /** The prompt bar finished: reload the list, and open the routine it named. */
  const changed = (f?: string) => { routines.reload(); if (f) go({ project, routine: f, run: undefined, node: undefined, view: 'design' }) }

  const stage = (() => {
    if (!list) return <Note bar>{projects.error ?? 'Loading…'}</Note>
    if (list.length === 0) return <Note bar>Add a folder to start. Any folder works; git is optional.<br />
      <button type="button" className="btn note-action" onClick={async () => { const p = await api.addExample(); projects.reload(); go({ project: p.id, routine: undefined, run: undefined, node: undefined, view: 'design' }) }}>Add the example project</button></Note>
    if (!picked) return <Note bar>That project is not in the list.</Note>
    if (picked.missing) return <Note bar mono>{picked.path} is missing. Remove it from the list, or put the folder back.</Note>
    if (route.view === 'runs') {
      if (!route.run) return <Note bar>Pick a run from the list.</Note>
      const base = runBase(picked.id, route.run)
      return <RunView key={base} project={picked.id} run={route.run} summary={runs.data?.find((r) => r.id === route.run)} selected={route.node} onSelect={(id) => go({ node: id ?? undefined })} onChanged={runs.reload} />
    }
    if (routines.data?.length === 0) return <><Note bar>No routines yet. Describe one in the prompt bar, or run <code>gw new</code>.</Note><PromptBar project={picked.id} onDone={changed} /></>
    if (!file) return <Note bar>{routines.error ?? 'Loading…'}</Note>
    return <DesignView key={`${picked.id}/${file}`} project={picked.id} file={file} selected={route.node} onSelect={(id) => go({ node: id ?? undefined })} onEdited={changed}
      onStarted={(run) => { runs.reload(); go({ view: 'runs', run, routine: undefined, node: undefined }) }} />
  })()

  return (
    <div className="shell">
      <Sidebar
        projects={list ?? []} project={project} routines={routines.data} runs={runs.data} route={{ ...route, routine: file }}
        onProject={(id) => go({ project: id, routine: undefined, run: undefined, node: undefined, view: 'design' })}
        onRoutine={(f) => nav({ routine: f })}
        onRun={(id) => go({ view: 'runs', run: id, node: undefined })}
        onAdd={async (path) => { const added = await api.addProject(path); projects.reload(); go({ project: added.id, routine: undefined, run: undefined, node: undefined, view: 'design' }) }}
        onRemove={async (id) => { await api.removeProject(id); projects.reload(); if (id === route.project) go({ project: undefined, routine: undefined, run: undefined, node: undefined, view: 'design' }) }}
      />
      <main className="main">{stage}</main>
    </div>
  )
}

function DesignView({ project, file, selected, onSelect, onStarted, onEdited }: {
  project: string; file: string; selected?: string; onSelect: (id: string | null) => void; onStarted: (run: string) => void; onEdited: (file?: string) => void
}) {
  const detail = usePoll(`${project}/${file}`, () => api.routine(project, file), 5000)
  const d = detail.data
  const [live] = useState(fresh) // a routine at rest: every block idle
  const badShape = d ? shapeErrors(d.issues) : []
  return (
    <>
      <DesignBar name={d?.routine?.name ?? d?.name ?? file} detail={d} onStart={async (harness) => onStarted((await api.start(project, file, harness)).run)} />
      {!d ? <Note mono={!!detail.error} bad={!!detail.error}>{detail.error ?? 'Loading…'}</Note>
        : d.loadError ? <Note mono bad>{d.loadError}</Note>
        : badShape.length > 0 ? <Note mono bad>{d.issues.map((i) => `${i.level} [${i.rule}] ${i.message}`).join('\n')}</Note>
        : d.routine ? <div className="stage"><Boundary key={revision(d.routine)}><Canvas key={`${file}:${revision(d.routine)}`} routine={d.routine} source={{ live }} selected={selected} onSelect={onSelect} /></Boundary>
          <Panel routine={d.routine} id={selected} live={live} issues={d.issues} project={project} onClose={() => onSelect(null)} /></div>
        : null}
      <PromptBar project={project} file={d?.editable ? file : undefined} onDone={(f) => { detail.reload(); onEdited(f) }} />
    </>
  )
}

function RunView({ project, run, summary, selected, onSelect, onChanged }: {
  project: string; run: string; summary?: RunSummary; selected?: string; onSelect: (id: string | null) => void; onChanged: () => void
}) {
  const base = runBase(project, run)
  const rawLive = useRunLog(base)
  const [waitingOn, setWaitingOn] = useState<string>()
  const live = markWaiting(rawLive, waitingOn)
  const [found, setFound] = useState<{ routine: Routine } | { error: string }>()
  useEffect(() => {
    fetchRoutine(base).then(
      // A missing run answers with a JSON error, which `fetchRoutine` passes through as if it were a routine.
      (r) => setFound(Array.isArray(r?.blocks) ? { routine: r } : { error: (r as unknown as { error?: string })?.error ?? `no run ${run}` }),
      (e: Error) => setFound({ error: e.message }),
    )
  }, [base, run])
  const now = useNow(1000)

  const running = summary ? LIVE.has(summary.status) : !live.finished
  const source = { live, runId: run, waitingOn: running ? waitingOn : undefined }
  const stopped = summary?.status === 'stopped' && !live.finished // its process died without ending the log
  const status: { text: string; state: RunState } = stopped ? { text: 'Stopped', state: 'idle' } : runStatus(live, source, Math.max(0, ((summary?.ended ? Date.parse(summary.ended) : now) - (summary ? Date.parse(summary.started) : live.started)) / 1000))
  const name = summary?.routine ?? (found && 'routine' in found ? found.routine.name : run)

  return (
    <>
      <RunBar routine={name} runId={run} status={status} live={running} usd={Math.max(summary?.usd ?? 0, live.usd)} onStop={async () => {
        try { const r = await api.stop(project, run); onChanged(); return r.stopped ? undefined : 'Not running' } catch (e) { return (e as Error).message }
      }} />
      <Questions project={project} run={run} live={running} moved={JSON.stringify([rawLive.states, rawLive.finished, Object.keys(rawLive.verdicts), rawLive.usd])} onChange={onChanged} onOpen={setWaitingOn} />
      {!found ? <Note>Loading run…</Note>
        : 'error' in found ? <Note mono bad>{found.error}</Note>
        : <div className="stage"><Boundary><Canvas routine={found.routine} source={source} selected={selected} onSelect={onSelect} /></Boundary>
          <Panel routine={found.routine} id={selected} live={live} project={project} run={run} onClose={() => onSelect(null)} /></div>}
    </>
  )
}

/** The inspector for the selected node, or nothing when none is selected or the id is not in the routine. */
function Panel({ routine, id, ...rest }: { routine: Routine; id?: string; live: Live; issues?: Issue[]; project: string; run?: string; onClose: () => void }) {
  const block = id ? find(routine, id) : undefined
  return block ? <Inspector key={block.id} block={block} {...rest} /> : null
}
