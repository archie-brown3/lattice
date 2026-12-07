import { Component, useEffect, useRef, useState, type ReactNode } from 'react'
import type { HarnessInfo, QuestionItem, RoutineDetail, RunSummary, StartOptions } from '../api-types.ts'
import { Canvas } from '../canvas.tsx'
import type { Place } from '../core/edit.ts'
import { find } from '../core/walk.ts'
import { fresh, type Live } from '../demo.ts'
import { fetchRoutine, markWaiting, runStatus, useRunLog } from '../live.ts'
import type { Routine, RunState } from '../core/model.ts'
import type { Issue } from '../core/validate.ts'
import { makeBlock, type PaletteKind } from './blocks.ts'
import { api, duration, firstOpenable, routineFile, runBase, useRoute, type Route } from './client.ts'
import { useEditor, type Editor } from './editor.ts'
import { loadFailure, shapeErrors } from './inspect.ts'
import { Inspector } from './Inspector.tsx'
import { Palette } from './Palette.tsx'
import { PromptBar, type Done } from './PromptBar.tsx'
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
  const replace = (data: T) => { if (key !== undefined) setGot({ key, data }) }
  return { data: now.data, error: now.error, reload: () => setTick((t) => t + 1), replace }
}

const useNow = (ms: number) => {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(id) }, [ms])
  return now
}

class Boundary extends Component<{ resetKey?: string; children: ReactNode }, { error?: string; resetKey?: string }> {
  state: { error?: string; resetKey?: string } = {}
  static getDerivedStateFromError(e: Error) { return { error: e.message } }
  static getDerivedStateFromProps(props: { resetKey?: string }, state: { error?: string; resetKey?: string }) {
    return state.error && props.resetKey !== state.resetKey ? { error: undefined, resetKey: props.resetKey } : { resetKey: props.resetKey }
  }
  render() { return this.state.error ? <Note mono bad>This routine could not be drawn: {this.state.error}</Note> : this.props.children }
}

/** One line in the work area. `bar` adds an empty toolbar above it, for the states that have no view of their own. */
function Note({ children, mono, bad, bar }: { children: ReactNode; mono?: boolean; bad?: boolean; bar?: boolean }) {
  return <>{bar && <header className="bar" />}<div className="stage"><p className="stage-note" data-mono={mono || undefined} data-bad={bad || undefined}>{children}</p></div></>
}

export default function Shell() {
  const [route, go] = useRoute()
  // What each harness offers, fetched once: the pickers fall back to a plain default until it arrives.
  const [harnesses, setHarnesses] = useState<HarnessInfo[]>()
  useEffect(() => { api.harnesses().then(setHarnesses).catch(() => {}) }, [])
  const projects = usePoll('projects', api.projects, SLOW_MS)
  const list = projects.data
  const picked = list?.find((p) => p.id === route.project) ?? (route.project ? undefined : list?.find((p) => !p.missing))
  const project = picked && !picked.missing ? picked.id : undefined

  const routines = usePoll(project && `routines:${project}`, () => api.routines(project!), SLOW_MS)
  const runs = usePoll(project && `runs:${project}`, () => api.runs(project!), (d) => (d?.some((r) => LIVE.has(r.status)) ? LIVE_MS : SLOW_MS))

  const file = route.routine ?? firstOpenable(routines.data)?.file
  const nav = (next: Partial<Route>) => go({ project, routine: undefined, run: undefined, node: undefined, view: 'design', ...next })

  // Each project's last prompt result, shown until its next prompt.
  const [results, setResults] = useState<Record<string, Done | undefined>>({})
  const prompt = (id: string) => ({ project: id, done: results[id], setDone: (done?: Done) => setResults((r) => ({ ...r, [id]: done })) })

  /** The prompt bar finished: reload the list, and open the routine it named. */
  const changed = (f?: string) => { routines.reload(); if (f) go({ project, routine: f, run: undefined, node: undefined, view: 'design' }) }

  const started = (run: string) => { runs.reload(); go({ view: 'runs', run, routine: undefined, node: undefined }) }

  const stage = (() => {
    if (!list) return <Note bar>{projects.error ?? 'Loading…'}</Note>
    if (list.length === 0) return <Note bar>Add a folder to start. Any folder works; git is optional.<br />
      <button type="button" className="btn note-action" onClick={async () => { const p = await api.addExample(); projects.reload(); go({ project: p.id, routine: undefined, run: undefined, node: undefined, view: 'design' }) }}>Add the example project</button></Note>
    if (!picked) return <Note bar>That project is not in the list.</Note>
    if (picked.missing) return <Note bar mono>{picked.path} is missing. Remove it from the list, or put the folder back.</Note>
    if (route.view === 'runs') {
      if (!route.run) return <Note bar>Pick a run from the list.</Note>
      const base = runBase(picked.id, route.run)
      const summary = runs.data?.find((r) => r.id === route.run)
      return <RunView key={base} project={picked.id} run={route.run} summary={summary} file={summary && routineFile(routines.data, summary.routine)} harnesses={harnesses}
        selected={route.node} onSelect={(id) => go({ node: id ?? undefined })} onChanged={runs.reload} onDesign={(f) => nav({ routine: f })} onStarted={started} />
    }
    if (routines.data?.length === 0) return (
      <>
        <EmptyRoutines
          onCreate={async (name, withLoop) => {
            const created = await api.createRoutine(picked.id, name)
            if (withLoop && created.routine && created.version) {
              const loop = makeBlock('loop', created.routine, created.roles?.[0] ?? 'builder')
              await api.saveRoutine(picked.id, created.file, { base: created.version, routine: { ...created.routine, blocks: [loop] } })
            }
            routines.reload()
            nav({ routine: created.file })
          }}
        />
        <PromptBar {...prompt(picked.id)} onDone={changed} />
      </>
    )
    if (!file) return <Note bar>{routines.error ?? 'Loading…'}</Note>
    return <DesignView key={`${picked.id}/${file}`} file={file} bar={prompt(picked.id)} harnesses={harnesses} selected={route.node} onSelect={(id) => go({ node: id ?? undefined })} onEdited={changed} onStarted={started} />
  })()

  return (
    <div className="shell">
      <Sidebar
        projects={list ?? []} project={project} routines={routines.data} runs={runs.data} route={{ ...route, routine: file }}
        onProject={(id) => go({ project: id, routine: undefined, run: undefined, node: undefined, view: 'design' })}
        onRoutine={(f) => nav({ routine: f })}
        onRun={(id) => go({ view: 'runs', run: id, node: undefined })}
        onAdd={async (path) => { const added = await api.addProject(path); projects.reload(); go({ project: added.id, routine: undefined, run: undefined, node: undefined, view: 'design' }) }}
        onRemove={async (id) => {
          try {
            await api.removeProject(id)
            if (list) projects.replace(list.filter((p) => p.id !== id))
            projects.reload()
            if (id === route.project || id === project) go({ project: undefined, routine: undefined, run: undefined, node: undefined, view: 'design' })
          } catch (e) { console.error('removeProject failed', e) }
        }}
        onNewRoutine={project ? async (name) => { const created = await api.createRoutine(project, name); routines.reload(); nav({ routine: created.file }) } : undefined}
        onDeleteRoutine={project ? async (f) => {
          try {
            await api.deleteRoutine(project, f)
            if (routines.data) routines.replace(routines.data.filter((r) => r.file !== f))
            routines.reload()
            if (f === file) nav({ routine: undefined })
          } catch (e) { console.error('deleteRoutine failed', e) }
        } : undefined}
      />
      <main className="main">{stage}</main>
    </div>
  )
}

function DesignView({ file, bar, harnesses, selected, onSelect, onStarted, onEdited }: {
  file: string; bar: { project: string; done?: Done; setDone: (done?: Done) => void }; harnesses?: HarnessInfo[]
  selected?: string; onSelect: (id: string | null) => void; onStarted: (run: string) => void; onEdited: (file?: string) => void
}) {
  const { project } = bar
  const detail = usePoll<RoutineDetail>(`${project}/${file}`, () => api.routine(project, file), 5000)
  const d = detail.data
  const [live] = useState(fresh) // a routine at rest: every block idle
  const [dragging, setDragging] = useState<PaletteKind | null>(null)
  const editor = useEditor(project, file, d, (next) => { detail.replace(next); onEdited() }, detail.reload)
  const badShape = d ? shapeErrors(d.issues) : []

  // ⌘Z / Ctrl+Z triggers Undo when focus is not inside a text input.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && editor.canUndo) {
        const tag = (e.target as HTMLElement | null)?.tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
        e.preventDefault()
        void editor.undo()
      }
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [editor])

  const pickAt = (): Place => {
    if (!d?.routine || !selected) return {}
    const sel = find(d.routine, selected)
    if (!sel) return {}
    if (sel.kind === 'loop' || sel.kind === 'map') return { in: sel.id }
    return { after: sel.id }
  }
  const dropBlock = async (kind: PaletteKind, at: Place) => {
    setDragging(null)
    const id = await editor.addBlock(kind, at)
    if (id) onSelect(id)
  }

  return (
    <>
      <DesignBar
        name={d?.routine?.name ?? d?.name ?? file}
        detail={d}
        harnesses={harnesses}
        canUndo={editor.canUndo}
        onUndo={() => void editor.undo()}
        note={!selected ? editor.error : undefined}
        onStart={async (o: StartOptions) => onStarted((await api.start(project, file, o)).run)}
      />
      {!d ? <Note mono={!!detail.error} bad={!!detail.error}>{detail.error ?? 'Loading…'}</Note>
        // The prompt bar's agent only runs graph, which refuses a file it cannot load, so the hint does not send anyone there.
        : d.loadError ? <Note mono bad>{loadFailure(file, d.loadError)}<span className="stage-hint">Fix the file in your editor; it reloads here.</span></Note>
        : badShape.length > 0 ? <Note mono bad>{d.issues.map((i) => `${i.level} [${i.rule}] ${i.message}`).join('\n')}</Note>
        : d.routine ? (
          <div className="stage">
            {editor.editable && (
              <Palette
                disabled={editor.saving}
                onDragChange={setDragging}
                onPick={(kind) => void dropBlock(kind, pickAt())}
              />
            )}
            <Boundary key={file} resetKey={d.version}>
              <Canvas
                key={file}
                routine={d.routine}
                source={{ live }}
                selected={selected}
                onSelect={onSelect}
                dragging={dragging}
                onDropBlock={editor.editable ? (k, at) => void dropBlock(k, at) : undefined}
              />
            </Boundary>
            <Panel routine={d.routine} id={selected} live={live} issues={d.issues} project={project} editor={editor} harnesses={harnesses} onClose={() => onSelect(null)} />
          </div>
        )
        : null}
      <PromptBar {...bar} file={d?.editable ? file : undefined} onDone={(f) => { detail.reload(); onEdited(f) }} />
    </>
  )
}

function RunView({ project, run, summary, file, harnesses, selected, onSelect, onChanged, onDesign, onStarted }: {
  project: string; run: string; summary?: RunSummary; file?: string; harnesses?: HarnessInfo[]; selected?: string; onSelect: (id: string | null) => void
  onChanged: () => void; onDesign: (file: string) => void; onStarted: (run: string) => void
}) {
  const base = runBase(project, run)
  const rawLive = useRunLog(base)
  const [open, setOpen] = useState<{ at?: string; kind?: QuestionItem['kind'] }>({})
  const waitingOn = open.at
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
  const stopped = summary?.status === 'stopped' // the server's word: a Stop from the app (either control), or a process that died without ending the log
  const status: { text: string; state: RunState } = stopped ? { text: 'Stopped', state: 'idle' } : runStatus(live, source, Math.max(0, ((summary?.ended ? Date.parse(summary.ended) : now) - (summary ? Date.parse(summary.started) : live.started)) / 1000))
  const name = summary?.routine ?? (found && 'routine' in found ? found.routine.name : run)
  // The routine as it is now, which is what Run again starts: not the run's snapshot.
  const current = usePoll(!running && file ? `${project}/${file}` : undefined, () => api.routine(project, file!), SLOW_MS)

  return (
    <>
      <RunBar routine={name} runId={run} status={status} live={running} usd={Math.max(summary?.usd ?? 0, live.usd)} took={summary && !running ? duration(summary.started, summary.ended) : undefined}
        harnesses={harnesses}
        again={file ? { detail: current.data, onOpen: () => onDesign(file), onStart: async (o: StartOptions) => onStarted((await api.start(project, file, o)).run) } : undefined}
        onStop={open.kind === 'escalation' ? undefined : async () => {
          try { const r = await api.stop(project, run); onChanged(); return r.stopped ? undefined : 'Not running' } catch (e) { return (e as Error).message }
        }} />
      <Questions project={project} run={run} live={running} moved={JSON.stringify([rawLive.states, rawLive.finished, Object.keys(rawLive.verdicts), rawLive.usd])} onChange={onChanged} onOpen={(at, kind) => setOpen({ at, kind })} />
      {!found ? <Note>Loading run…</Note>
        : 'error' in found ? <Note mono bad>{found.error}</Note>
        : <div className="stage"><Boundary><Canvas routine={found.routine} source={source} selected={selected} onSelect={onSelect} /></Boundary>
          <Panel routine={found.routine} id={selected} live={live} project={project} run={run} harnesses={harnesses} onClose={() => onSelect(null)} /></div>}
    </>
  )
}

/** Empty state for a project with no routines yet: create a routine directly without touching the terminal. */
function EmptyRoutines({ onCreate }: { onCreate: (name: string, withLoop: boolean) => Promise<void> }) {
  const [name, setName] = useState('my-loop')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const create = async (withLoop: boolean) => {
    const clean = name.trim() || 'my-loop'
    setBusy(true); setError(undefined)
    try { await onCreate(clean, withLoop) } catch (e) { setError((e as Error).message); setBusy(false) }
  }
  return (
    <>
      <header className="bar" />
      <div className="stage">
        <div className="empty-card">
          <h2>Create your first routine</h2>
          <p>Name a routine to open the visual editor and building blocks, or describe one in the prompt bar below.</p>
          <div className="empty-form">
            <input
              value={name}
              onChange={(e) => { setName(e.target.value); setError(undefined) }}
              onKeyDown={(e) => { if (e.key === 'Enter' && !busy) void create(true) }}
              placeholder="my-loop"
              aria-label="New routine name"
              spellCheck={false}
              autoComplete="off"
            />
            <button type="button" className="btn accent" disabled={busy || !name.trim()} onClick={() => void create(true)}>
              {busy ? 'Creating…' : 'New loop'}
            </button>
            <button type="button" className="btn" disabled={busy || !name.trim()} onClick={() => void create(false)}>
              Blank routine
            </button>
          </div>
          {error && <p className="hint bad" role="alert">{error}</p>}
        </div>
      </div>
    </>
  )
}

/** The inspector for the selected node, or nothing when none is selected or the id is not in the routine. */
function Panel({ routine, id, ...rest }: { routine: Routine; id?: string; live: Live; issues?: Issue[]; project: string; run?: string; editor?: Editor; harnesses?: HarnessInfo[]; onClose: () => void }) {
  const block = id ? find(routine, id) : undefined
  return block ? <Inspector key={block.id} block={block} {...rest} /> : null
}
