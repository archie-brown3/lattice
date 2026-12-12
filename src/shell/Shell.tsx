import { Component, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import type {
  AuthStatus, EnvironmentStatus, HarnessInfo, ProjectSummary, QuestionItem, RoutineDetail, RoutineSummary, RunSummary, StartOptions,
} from '../api-types.ts'
import { Canvas } from '../canvas.tsx'
import type { Place } from '../core/edit.ts'
import { find } from '../core/walk.ts'
import { fresh, type Live } from '../demo.ts'
import { fetchRoutine, markWaiting, runFailure, runStatus, useRunLog } from '../live.ts'
import type { Routine, RunState } from '../core/model.ts'
import type { Issue } from '../core/validate.ts'
import { makeBlock, PALETTE_ITEMS, type PaletteKind } from './blocks.ts'
import { changedLine, changes, type Changes } from './changes.ts'
import {
  api, duration, firstOpenable, forEnv, gitMismatchWarning, matchProjectOnTarget, routineFile, runBase, useRoute, type Route,
} from './client.ts'
import { useEditor, type Editor } from './editor.ts'
import { ErrorBanner } from './ErrorBanner.tsx'
import { loadFailure, shapeErrors } from './inspect.ts'
import { Inspector } from './Inspector.tsx'
import { LogsView } from './LogsView.tsx'
import { PromptBar, type Done } from './PromptBar.tsx'
import { Questions } from './Questions.tsx'
import { Sidebar } from './Sidebar.tsx'
import { Toast } from './Toast.tsx'
import { progress } from './preflight.ts'
import { DesignBar, RunBar, type RunTargetOption } from './Toolbar.tsx'

const SLOW_MS = 10_000
const ENV_MS = 15_000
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

/** Sign-in card shown when opening a token-protected Lattice server directly in a browser (e.g. over Tailscale Serve). */
function AuthGate({ onAuthenticated }: { onAuthenticated: () => void }) {
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!token.trim() || busy) return
    setBusy(true); setError(undefined)
    try { await api.login(token.trim()); onAuthenticated() } catch (err) { setError((err as Error).message); setBusy(false) }
  }
  return (
    <div className="auth-page">
      <form className="empty-card" onSubmit={submit}>
        <span className="brand"><span className="mark" aria-hidden="true" />Lattice</span>
        <h2>Sign in</h2>
        <p>Enter the access token for this Lattice server.</p>
        <div className="empty-form">
          <input type="password" value={token} onChange={(e) => { setToken(e.target.value); setError(undefined) }} placeholder="Access token" aria-label="Access token" autoFocus autoComplete="current-password" />
          <button type="submit" className="btn accent" disabled={busy || !token.trim()}>{busy ? 'Checking…' : 'Sign in'}</button>
        </div>
        {error && <p className="hint bad" role="alert">{error}</p>}
      </form>
    </div>
  )
}

export default function Shell() {
  const [auth, setAuth] = useState<AuthStatus>()
  useEffect(() => {
    api.authStatus().then(setAuth, () => setAuth({ authRequired: false, authenticated: true }))
  }, [])
  if (!auth) return <div className="auth-page"><p className="stage-note">Connecting…</p></div>
  if (auth.authRequired && !auth.authenticated) return <AuthGate onAuthenticated={() => setAuth({ authRequired: true, authenticated: true })} />
  return <AuthedShell />
}

type RemotePeer = {
  reachable?: boolean // false once a fetch failed: what we knew about it is cleared rather than kept
  projects?: ProjectSummary[]
  harnesses?: HarnessInfo[]
  routines?: Record<string, RoutineSummary[] | undefined> // undefined: the fetch failed, so presence is unknown
}

function AuthedShell() {
  const [route, go] = useRoute()
  const environments = usePoll('environments', api.environments, ENV_MS)
  const envList = useMemo<EnvironmentStatus[]>(
    () => environments.data ?? [{ id: 'local', name: 'This machine', local: true, online: true, canPickFolder: true }],
    [environments.data],
  )
  // `?env=` may name an environment that has since been removed: fall back to this machine, and say so.
  const staleEnv = environments.data && route.env && !environments.data.some((e) => e.id === route.env) ? route.env : undefined
  const env = staleEnv ? 'local' : route.env ?? 'local'
  const activeEnv = envList.find((e) => e.id === env) ?? envList[0]!
  const client = useMemo(() => forEnv(env), [env])
  const notice = staleEnv ? `${staleEnv} is no longer an environment. Showing this machine.` : undefined

  // Harnesses available on the active environment.
  const harnesses = usePoll(`harnesses:${env}`, () => client.harnesses(), 60_000)
  const projects = usePoll(`projects:${env}`, () => client.projects(), SLOW_MS)
  const list = projects.data
  const picked = list?.find((p) => p.id === route.project) ?? (route.project ? undefined : list?.find((p) => !p.missing))
  const project = picked && !picked.missing ? picked.id : undefined

  const routines = usePoll(project && `routines:${env}:${project}`, () => client.routines(project!), SLOW_MS)
  const runs = usePoll(project && `runs:${env}:${project}`, () => client.runs(project!), (d) => (d?.some((r) => LIVE.has(r.status)) ? LIVE_MS : SLOW_MS))

  const file = route.routine ?? firstOpenable(routines.data)?.file
  const nav = (next: Partial<Route>) => go({ env: env === 'local' ? undefined : env, project, routine: undefined, run: undefined, node: undefined, view: 'design', ...next })

  // Peer environment metadata for the per-run "On: <env>" selector (only queried when multiple environments exist).
  const [peers, setPeers] = useState<Record<string, RemotePeer>>({})
  const peerKey = envList.map((e) => `${e.id}:${e.online}`).join(',')
  useEffect(() => {
    const others = envList.filter((e) => e.id !== env && e.online)
    if (others.length === 0) return
    let alive = true
    for (const other of others) {
      const c = forEnv(other.id)
      void Promise.allSettled([c.projects(), c.harnesses()]).then(([pr, hr]) => {
        if (!alive) return
        // A failed fetch forgets that environment rather than keeping its last good answer: a stale project list would offer a target
        // that no longer answers, and a stale routine list would claim a routine is there when nobody can say.
        setPeers((prev) => ({
          ...prev,
          [other.id]: pr.status === 'fulfilled' && hr.status === 'fulfilled'
            ? { reachable: true, projects: pr.value, harnesses: hr.value, routines: prev[other.id]?.routines }
            : { reachable: false },
        }))
      })
    }
    return () => { alive = false }
  }, [env, peerKey, envList])

  // Check whether the active project's matched peer projects have the current routine file.
  const matchedPeers = useMemo(() => {
    if (!picked) return [] as { env: EnvironmentStatus; project: ProjectSummary }[]
    return envList
      .filter((e) => e.id !== env && e.online && peers[e.id]?.reachable !== false)
      .map((e) => ({ env: e, project: matchProjectOnTarget(picked, peers[e.id]?.projects)?.project }))
      .filter((x): x is { env: EnvironmentStatus; project: ProjectSummary } => Boolean(x.project))
  }, [env, envList, peers, picked])

  const matchedKey = matchedPeers.map((m) => `${m.env.id}:${m.project.id}`).join(',')
  useEffect(() => {
    if (matchedPeers.length === 0) return
    let alive = true
    for (const { env: e, project: mp } of matchedPeers) {
      void forEnv(e.id).routines(mp.id).then((rs) => {
        if (!alive) return
        setPeers((prev) => ({
          ...prev,
          [e.id]: { ...prev[e.id], routines: { ...prev[e.id]?.routines, [mp.id]: rs } },
        }))
      }, () => {
        // Unknown, not empty: Start waits for an answer instead of guessing the routine is there.
        if (!alive) return
        setPeers((prev) => ({
          ...prev,
          [e.id]: { ...prev[e.id], routines: { ...prev[e.id]?.routines, [mp.id]: undefined } },
        }))
      })
    }
    return () => { alive = false }
  }, [matchedKey, matchedPeers])

  const buildTargets = (routineFileName?: string): RunTargetOption[] | undefined => {
    if (envList.length <= 1 || !picked) return undefined
    return envList.map((e) => {
      if (e.id === env) {
        return { id: e.id, name: e.name, online: e.online, projectId: picked.id, hasRoutine: true, harnesses: harnesses.data }
      }
      const peer = peers[e.id]
      const reachable = e.online && peer?.reachable !== false
      const matched = reachable ? matchProjectOnTarget(picked, peer?.projects) : undefined
      const peerRoutines = matched ? peer?.routines?.[matched.project.id] : undefined
      const hasRoutine = !routineFileName || !peerRoutines ? undefined : peerRoutines.some((r) => r.file === routineFileName)
      const warning = matched ? gitMismatchWarning(picked, matched.project, e.name) : undefined
      return {
        id: e.id, name: e.name, online: reachable,
        projectId: matched?.project.id, nameOnly: matched?.byName, warning, hasRoutine, harnesses: peer?.harnesses,
      }
    })
  }

  // Each project's last prompt result, keyed by `${env}:${project}`.
  const [results, setResults] = useState<Record<string, Done | undefined>>({})
  // When each project's running prompt was sent, under the same key.
  const [sent, setSent] = useState<Record<string, number | undefined>>({})
  const prompt = (id: string) => {
    const k = `${env}:${id}`
    return {
      env, project: id, done: results[k], setDone: (done?: Done) => setResults((r) => ({ ...r, [k]: done })),
      since: sent[k], setSince: (since?: number) => setSent((s) => ({ ...s, [k]: since })),
    }
  }

  /** The prompt bar finished: reload the list, and open the routine it named. */
  const changed = (f?: string) => { routines.reload(); if (f) nav({ routine: f }) }

  const startOn = async (routineFileName: string, o: StartOptions, targetEnv: string, targetProject?: string) => {
    const projId = targetProject ?? project
    if (!projId) throw new Error('no project selected')
    const { run } = await forEnv(targetEnv).start(projId, routineFileName, o)
    if (targetEnv === env) runs.reload()
    go({
      env: targetEnv === 'local' ? undefined : targetEnv,
      project: projId,
      view: 'runs',
      run,
      routine: undefined,
      node: undefined,
      tab: undefined,
      stream: undefined,
    })
  }

  const stage = (() => {
    if (env !== 'local' && !activeEnv.online) {
      return <Note bar bad>Could not reach {activeEnv.name}{activeEnv.error ? `: ${activeEnv.error}` : ''}.<br />
        <button type="button" className="btn note-action" onClick={() => go({ env: undefined, project: undefined, routine: undefined, run: undefined, node: undefined, view: 'design' })}>Switch to local</button></Note>
    }
    if (!list) return <Note bar>{projects.error ?? 'Loading…'}</Note>
    if (list.length === 0) return <Note bar>Add a folder on {activeEnv.name} to start. Any folder works; git is optional.<br />
      <button type="button" className="btn note-action" onClick={async () => { const p = await client.addExample(); projects.reload(); go({ env: env === 'local' ? undefined : env, project: p.id, routine: undefined, run: undefined, node: undefined, view: 'design' }) }}>Add the example project</button></Note>
    if (!picked) return <Note bar>That project is not in the list.</Note>
    if (picked.missing) return <Note bar mono>{picked.path} is missing. Remove it from the list, or put the folder back.</Note>
    if (route.view === 'runs') {
      if (!route.run) return <Note bar>Pick a run from the list.</Note>
      const base = runBase(picked.id, route.run, env)
      const summary = runs.data?.find((r) => r.id === route.run)
      const runRoutineFile = summary && routineFile(routines.data, summary.routine)
      return <RunView key={base} env={env} ssh={activeEnv.ssh} projectPath={picked.path} project={picked.id} run={route.run} summary={summary} file={runRoutineFile} harnesses={harnesses.data} targets={buildTargets(runRoutineFile)}
        tab={route.tab ?? 'canvas'} stream={route.stream}
        onTab={(next) => go({ tab: next === 'canvas' ? undefined : next })}
        onStream={(stream) => go({ tab: 'logs', stream })}
        selected={route.node} onSelect={(id) => go({ node: id ?? undefined })} onChanged={runs.reload} onDesign={(f) => nav({ routine: f })} onStart={startOn} />
    }
    if (routines.data?.length === 0) return (
      <>
        <EmptyRoutines
          onCreate={async (name, withLoop) => {
            const created = await client.createRoutine(picked.id, name)
            if (withLoop && created.routine && created.version) {
              const loop = makeBlock('loop', created.routine, created.roles?.[0] ?? 'builder')
              await client.saveRoutine(picked.id, created.file, { base: created.version, routine: { ...created.routine, blocks: [loop] } })
            }
            routines.reload()
            nav({ routine: created.file })
          }}
        />
        <PromptBar {...prompt(picked.id)} onDone={changed} />
      </>
    )
    if (!file) return <Note bar>{routines.error ?? 'Loading…'}</Note>
    return <DesignView key={`${env}/${picked.id}/${file}`} env={env} ssh={activeEnv.ssh} projectPath={picked.path} file={file} bar={prompt(picked.id)} harnesses={harnesses.data} targets={buildTargets(file)} selected={route.node} onSelect={(id) => go({ node: id ?? undefined })} onEdited={changed} onStart={startOn} />
  })()

  return (
    <div className="shell">
      <Sidebar
        environments={envList}
        env={env}
        canPickFolder={activeEnv.canPickFolder ?? activeEnv.local}
        onEnv={(id) => go({ env: id === 'local' ? undefined : id, project: undefined, routine: undefined, run: undefined, node: undefined, view: 'design' })}
        onAddEnv={async (input) => {
          const added = await api.addEnvironment(input)
          environments.reload()
          go({ env: added.id, project: undefined, routine: undefined, run: undefined, node: undefined, view: 'design' })
        }}
        onRemoveEnv={async (id) => {
          await api.removeEnvironment(id)
          environments.reload()
          if (id === env) go({ env: undefined, project: undefined, routine: undefined, run: undefined, node: undefined, view: 'design' })
        }}
        projects={list ?? []} project={project} routines={routines.data} runs={runs.data} route={{ ...route, routine: file }}
        onProject={(id) => go({ env: env === 'local' ? undefined : env, project: id, routine: undefined, run: undefined, node: undefined, view: 'design' })}
        onRoutine={(f) => nav({ routine: f })}
        onRun={(id) => go({ env: env === 'local' ? undefined : env, view: 'runs', run: id, node: undefined })}
        onAdd={async (p) => { const added = await client.addProject(p); projects.reload(); go({ env: env === 'local' ? undefined : env, project: added.id, routine: undefined, run: undefined, node: undefined, view: 'design' }) }}
        onRemove={async (id) => {
          await client.removeProject(id)
          if (list) projects.replace(list.filter((p) => p.id !== id))
          projects.reload()
          if (id === route.project || id === project) go({ env: env === 'local' ? undefined : env, project: undefined, routine: undefined, run: undefined, node: undefined, view: 'design' })
        }}
        onNewRoutine={project ? async (name) => { const created = await client.createRoutine(project, name); routines.reload(); nav({ routine: created.file }) } : undefined}
        onDeleteRoutine={project ? async (f) => {
          try {
            await client.deleteRoutine(project, f)
            if (routines.data) routines.replace(routines.data.filter((r) => r.file !== f))
            routines.reload()
            if (f === file) nav({ routine: undefined })
          } catch (e) { console.error('deleteRoutine failed', e) }
        } : undefined}
      />
      <main className="main">
        {notice && (
          <p className="notice" role="status">
            <span>{notice}</span>
            <button type="button" className="link" onClick={() => go({ env: undefined, project: undefined, routine: undefined, run: undefined, node: undefined, view: 'design' })}>Dismiss</button>
          </p>
        )}
        {stage}
      </main>
    </div>
  )
}

function DesignView({ env, ssh, projectPath, file, bar, harnesses, targets, selected, onSelect, onStart, onEdited }: {
  env: string; ssh?: string; projectPath?: string; file: string
  bar: { env: string; project: string; done?: Done; setDone: (done?: Done) => void; since?: number; setSince: (since?: number) => void }
  harnesses?: HarnessInfo[]; targets?: RunTargetOption[]
  selected?: string; onSelect: (id: string | null) => void
  onStart: (file: string, o: StartOptions, targetEnv: string, targetProject?: string) => Promise<void>
  onEdited: (file?: string) => void
}) {
  const { project } = bar
  const detail = usePoll<RoutineDetail>(`${env}/${project}/${file}`, () => forEnv(env).routine(project, file), 5000)
  const d = detail.data
  const [live] = useState(fresh) // a routine at rest: every block idle
  // What the last prompt did to this routine. It holds only while the file is as the prompt left it.
  const [reviewed, setReviewed] = useState<{ before: Routine; version: string; changes: Changes }>()
  const review = reviewed && d?.version === reviewed.version ? reviewed : undefined
  const marked = useMemo(() => review && [...review.changes.added, ...review.changes.changed].map((m) => m.id), [review])
  const running = bar.since !== undefined
  // A save made here ends the review: the marks and Revert were about the prompt's change.
  const editor = useEditor(project, file, d, (next) => { setReviewed(undefined); detail.replace(next); onEdited() }, detail.reload, env)
  const badShape = d ? shapeErrors(d.issues) : []
  const canUndo = editor.canUndo && !running

  /** Snapshots the open routine before a prompt, and afterwards says what became of it. */
  const watch = async () => {
    const read = () => forEnv(env).routine(project, file).catch(() => undefined)
    await editor.settled() // a field saved on the way to Send belongs to the snapshot, not to the prompt
    const before = editor.editable ? await read() : undefined
    setReviewed(undefined)
    return async (made?: string) => {
      // A routine the prompt created has nothing to go back to.
      if (!before?.routine || (made && made !== file)) return
      const after = await read()
      if (!after) return
      detail.replace(after)
      detail.reload() // drops a poll that began before the prompt finished
      if (!after.routine || !after.version || after.version === before.version) return
      const found = changes(before.routine, after.routine)
      if (changedLine(found)) setReviewed({ before: before.routine, version: after.version, changes: found })
    }
  }

  // ⌘Z / Ctrl+Z triggers Undo when focus is not inside a text input.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && canUndo) {
        const tag = (e.target as HTMLElement | null)?.tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
        e.preventDefault()
        void editor.undo()
      }
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [editor, canUndo])

  const pickAt = (): Place => {
    if (!d?.routine || !selected) return {}
    const sel = find(d.routine, selected)
    if (!sel) return {}
    if (sel.kind === 'loop' || sel.kind === 'map') return { in: sel.id }
    return { after: sel.id }
  }
  const [toast, setToast] = useState<{ text: string; n: number }>()
  const insert = async (kind: PaletteKind, at: Place) => {
    const id = await editor.addBlock(kind, at)
    if (id) onSelect(id)
    const label = PALETTE_ITEMS.find((i) => i.kind === kind)?.label
    if (id) setToast((t) => ({ text: `${label} added`, n: (t?.n ?? 0) + 1 }))
    return id
  }

  return (
    <>
      <DesignBar
        name={d?.routine?.name ?? d?.name ?? file}
        file={file}
        edit={editor.editable ? { setModel: (id, m) => editor.setField(id, 'run.model', m), error: editor.error } : undefined}
        detail={d}
        harnesses={harnesses}
        activeEnv={env}
        targets={targets}
        canUndo={canUndo}
        onUndo={() => void editor.undo()}
        note={!selected ? editor.error : undefined}
        saving={editor.saving}
        onStart={(o, targetEnv, targetProject) => onStart(file, o, targetEnv, targetProject)}
      />
      {!d ? <Note mono={!!detail.error} bad={!!detail.error}>{detail.error ?? 'Loading…'}</Note>
        // The prompt bar's agent only runs graph, which refuses a file it cannot load, so the hint does not send anyone there.
        : d.loadError ? <Note mono bad>{loadFailure(file, d.loadError)}<span className="stage-hint">Fix the file in your editor; it reloads here.</span></Note>
        : badShape.length > 0 ? <Note mono bad>{d.issues.map((i) => `${i.level} [${i.rule}] ${i.message}`).join('\n')}</Note>
        : d.routine ? (
          <div className="stage">
            <Boundary key={file} resetKey={d.version}>
              <Canvas
                key={file}
                routine={d.routine}
                source={{ live }}
                selected={selected}
                onSelect={onSelect}
                changed={marked}
                harnesses={harnesses}
                onInsert={editor.editable && !running && !editor.saving ? insert : undefined}
                insertError={editor.error}
                slashAt={pickAt}
              >
                {toast && editor.canUndo && <Toast key={toast.n} text={toast.text} onUndo={() => void editor.undo()} onClose={() => setToast(undefined)} />}
              </Canvas>
            </Boundary>
            <Panel routine={d.routine} id={selected} live={live} issues={d.issues} env={env} ssh={ssh} projectPath={projectPath} project={project} editor={editor} locked={running} harnesses={harnesses} onClose={() => onSelect(null)} />
          </div>
        )
        : null}
      <PromptBar {...bar} file={d?.editable ? file : undefined} onSend={watch} onDone={(f) => { detail.reload(); onEdited(f) }}
        review={review && { line: changedLine(review.changes), revert: () => { void editor.revert(review.before).then((ok) => { if (ok) bar.setDone(undefined) }) } }} />
    </>
  )
}

function RunView({ env, ssh, projectPath, project, run, summary, file, harnesses, targets, tab, stream, onTab, onStream, selected, onSelect, onChanged, onDesign, onStart }: {
  env: string; ssh?: string; projectPath?: string; project: string; run: string
  summary?: RunSummary; file?: string; harnesses?: HarnessInfo[]; targets?: RunTargetOption[]
  tab: 'canvas' | 'logs'; stream?: string; onTab: (tab: 'canvas' | 'logs') => void; onStream: (stream: string) => void
  selected?: string; onSelect: (id: string | null) => void
  onChanged: () => void; onDesign: (file: string) => void
  onStart: (file: string, o: StartOptions, targetEnv: string, targetProject?: string) => Promise<void>
}) {
  const base = runBase(project, run, env)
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
  const latestFailure = runFailure(live, summary)
  // The routine as it is now, which is what Run again starts: not the run's snapshot.
  const current = usePoll(file ? `${env}/${project}/${file}` : undefined, () => forEnv(env).routine(project, file!), SLOW_MS)
  // Settings edited with a run selected change that file, never the run's own copy, so they take effect on the next run.
  const editor = useEditor(project, file ?? '', current.data, current.replace, current.reload, env)

  return (
    <>
      <RunBar excludesCodex={summary?.excludesCodex} routine={name} runId={run} status={status} live={running} usd={Math.max(summary?.usd ?? 0, live.usd)} took={summary && !running ? duration(summary.started, summary.ended) : undefined}
        steps={found && 'routine' in found ? progress(found.routine, live) : undefined} ceilingUsd={current.data?.ceiling?.usd}
        tab={tab} onTab={onTab} errorCount={latestFailure ? Math.max(live.failures.length, 1) : 0}
        harnesses={harnesses}
        activeEnv={env}
        again={file ? { file, detail: current.data, targets, onOpen: () => onDesign(file), onStart: (o, targetEnv, targetProject) => onStart(file, o, targetEnv, targetProject) } : undefined}
        onStop={open.kind === 'escalation' ? undefined : async () => {
          try { const r = await forEnv(env).stop(project, run); onChanged(); return r.stopped ? undefined : 'Not running' } catch (e) { return (e as Error).message }
        }} />
      <Questions env={env} project={project} run={run} live={running} moved={JSON.stringify([rawLive.states, rawLive.finished, Object.keys(rawLive.verdicts), rawLive.usd])} onChange={onChanged} onOpen={(at, kind) => setOpen({ at, kind })} />
      {latestFailure && <ErrorBanner failure={latestFailure} runId={run} onOpenLog={onStream} />}
      {tab === 'logs' ? <LogsView env={env} project={project} run={run} live={running} selectedStream={stream} onSelectStream={onStream} system={live.system} commandLogs={live.commandLogs} rounds={live.rounds} attempts={live.attempts} timing={live.timing} />
        : !found ? <Note>Loading run…</Note>
        : 'error' in found ? <Note mono bad>{found.error}</Note>
        : <div className="stage"><Boundary><Canvas routine={found.routine} source={source} selected={selected} onSelect={onSelect} harnesses={harnesses} /></Boundary>
          <Panel routine={found.routine} editRoutine={current.data?.routine} id={selected} live={live} env={env} ssh={ssh} projectPath={projectPath} project={project} run={run} running={running} now={now} onOpenLog={onStream} harnesses={harnesses} editor={editor} locked={running} onClose={() => onSelect(null)} /></div>}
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
function Panel({ routine, editRoutine, id, ...rest }: {
  routine: Routine; id?: string; editRoutine?: Routine; live: Live; issues?: Issue[]; env?: string; ssh?: string; projectPath?: string
  project: string; run?: string; running?: boolean; now?: number; onOpenLog?: (stream: string) => void
  editor?: Editor; locked?: boolean; harnesses?: HarnessInfo[]; onClose: () => void
}) {
  const block = id ? find(routine, id) : undefined
  // With a run selected the canvas draws the run's snapshot; the form edits the file's block of the same kind, when it still has one.
  const inFile = id && editRoutine ? find(editRoutine, id) : undefined
  const editBlock = inFile && block && inFile.kind === block.kind ? inFile : undefined
  return block ? <Inspector key={block.id} block={block} editBlock={editBlock} routine={routine.name} {...rest} /> : null
}
