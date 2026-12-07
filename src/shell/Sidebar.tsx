import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { ProjectSummary, RoutineSummary, RunStatus, RunSummary } from '../api-types.ts'
import { money } from '../graph.ts'
import { ago, api, stem, type Route } from './client.ts'

const WORD: Record<RunStatus, string> = {
  running: 'Running', 'waiting-on-you': 'Needs you', done: 'Done', limit: 'Hit its limit', failed: 'Failed', waiting: 'Waiting', paused: 'Paused', stopped: 'Stopped',
}
// The canvas's state dots: one status mark everywhere.
const DOT: Record<RunStatus, string> = {
  running: 'running', 'waiting-on-you': 'waiting', done: 'done', limit: 'limit', failed: 'failed', waiting: 'waiting', paused: 'paused', stopped: 'idle',
}
const SHOWN = 20

type Props = {
  projects: ProjectSummary[]; project?: string; routines?: RoutineSummary[]; runs?: RunSummary[]; route: Route
  onProject: (id: string) => void; onRoutine: (file: string) => void; onRun: (id: string) => void
  onAdd: (path: string) => Promise<void>; onRemove: (id: string) => void
  onNewRoutine?: (name: string) => Promise<void>; onDeleteRoutine?: (file: string) => Promise<void>
}

export function Sidebar(p: Props) {
  const [all, setAll] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState<string>()
  const runs = [...(p.runs ?? [])].sort((a, b) => b.started.localeCompare(a.started))
  const shown = all ? runs : runs.slice(0, SHOWN)
  const inRuns = p.route.view === 'runs'
  return (
    <aside className="side">
      <div className="side-top"><span className="brand"><span className="mark" aria-hidden="true" />Lattice</span></div>
      <div className="side-scroll">
        <section>
          <h2>Projects</h2>
          <nav aria-label="Projects">
            <ul>
              {p.projects.map((pr) => (
                <li key={pr.id} className="row" data-missing={pr.missing || undefined}>
                  <button className="row-main" aria-current={pr.id === p.project ? 'true' : undefined} disabled={pr.missing} onClick={() => p.onProject(pr.id)} title={pr.path}>
                    <span className="row-name">{pr.name}</span>
                    {pr.missing && <span className="tag">missing</span>}
                  </button>
                  <button className="row-act" onClick={() => p.onRemove(pr.id)} title="Remove from Lattice. The folder stays." aria-label={`Remove ${pr.name}`}>Remove</button>
                </li>
              ))}
            </ul>
          </nav>
          <AddFolder onAdd={p.onAdd} />
        </section>

        {p.project && (
          <section>
            <h2>Routines</h2>
            <nav aria-label="Routines">
              <ul>
                {p.routines?.map((r) => (
                  <li key={r.file} className="row" onMouseLeave={() => { if (confirmDelete === r.file) setConfirmDelete(undefined) }}>
                    <button className="row-main" aria-current={!inRuns && r.file === p.route.routine ? 'true' : undefined} onClick={() => p.onRoutine(r.file)} title={r.name}>
                      <span className="row-name">{stem(r.file)}</span>
                      {/* A .ts routine lists with no errors until it is opened, so a count is only ever shown, never a clean bill. */}
                      {r.errors > 0 && <span className="tag bad">{r.errors} error{r.errors > 1 ? 's' : ''}</span>}
                      <span className="tag mono">{r.file.endsWith('.ts') ? 'ts' : 'json'}</span>
                    </button>
                    {r.editable && p.onDeleteRoutine && (
                      <button
                        className={confirmDelete === r.file ? 'row-act danger' : 'row-act'}
                        onClick={() => {
                          if (confirmDelete === r.file) { setConfirmDelete(undefined); void p.onDeleteRoutine!(r.file) }
                          else setConfirmDelete(r.file)
                        }}
                        onBlur={() => { if (confirmDelete === r.file) setConfirmDelete(undefined) }}
                        title={confirmDelete === r.file ? `Click again to delete ${r.file}` : `Delete ${r.file}`}
                        aria-label={confirmDelete === r.file ? `Confirm delete ${stem(r.file)}` : `Delete ${stem(r.file)}`}
                      >
                        {confirmDelete === r.file ? 'Delete?' : 'Delete'}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </nav>
            {p.routines?.length === 0 && <p className="empty">No routines yet.</p>}
            {p.onNewRoutine && <NewRoutine onCreate={p.onNewRoutine} />}
          </section>
        )}

        {p.project && (
          <section>
            <h2>Runs</h2>
            <nav aria-label="Runs">
              <ul>
                {shown.map((r) => (
                  <li key={r.id} className="row">
                    <button className="row-main run" aria-current={inRuns && r.id === p.route.run ? 'true' : undefined} onClick={() => p.onRun(r.id)} data-state={DOT[r.status]}>
                      <span className="run-top"><span className="dot" aria-hidden="true" /><span className="row-name">{r.routine}</span></span>
                      <span className="run-meta">
                        {r.status === 'waiting-on-you' || r.questions > 0 ? <span className="needs">Needs you{r.questions > 1 ? ` (${r.questions})` : ''}</span> : WORD[r.status]} · {ago(r.started)} · {money(r.usd)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </nav>
            {runs.length === 0 && p.runs && <p className="empty">No runs yet.</p>}
            {runs.length > SHOWN && <button className="link" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${runs.length}`}</button>}
          </section>
        )}
      </div>
    </aside>
  )
}

function NewRoutine({ onCreate }: { onCreate: (name: string) => Promise<void> }) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [error, setError] = useState<string>()
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => { if (open) input.current?.focus() }, [open])
  const close = () => { setOpen(false); setName(''); setError(undefined) }
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!name.trim()) return
    try { await onCreate(name.trim()); close() } catch (err) { setError((err as Error).message) }
  }
  if (!open) return <button className="link" onClick={() => setOpen(true)}>+ New routine</button>
  return (
    <form className="add" onSubmit={submit} onKeyDown={(e) => { if (e.key === 'Escape') close() }}>
      <input ref={input} value={name} onChange={(e) => { setName(e.target.value); setError(undefined) }} placeholder="my-loop" aria-label="Routine name" spellCheck={false} autoComplete="off" />
      {error && <p className="hint bad" role="alert">{error}</p>}
      <div className="add-actions">
        <button className="btn accent" type="submit" disabled={!name.trim()}>Create</button>
        <button className="btn" type="button" onClick={close}>Cancel</button>
      </div>
    </form>
  )
}

function AddFolder({ onAdd }: { onAdd: (path: string) => Promise<void> }) {
  const [open, setOpen] = useState(false)
  const [picking, setPicking] = useState(false)
  const [path, setPath] = useState('')
  const [error, setError] = useState<string>()
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => { if (open) input.current?.focus() }, [open])
  const close = () => { setOpen(false); setPath(''); setError(undefined) }
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!path.trim()) return
    try { await onAdd(path.trim()); close() } catch (err) { setError((err as Error).message) }
  }
  const pick = async () => {
    setPicking(true)
    setError(undefined)
    try {
      const res = await api.pickFolder()
      if (res.path) await onAdd(res.path)
    } catch (err) {
      setOpen(true)
      setError((err as Error).message)
    } finally {
      setPicking(false)
    }
  }
  if (!open) return (
    <div className="add-row">
      <button className="link" onClick={() => void pick()} disabled={picking}>{picking ? 'Choosing folder…' : 'Add a folder…'}</button>
      <button className="link subtle" onClick={() => setOpen(true)} aria-label="Paste a folder path">Paste path</button>
    </div>
  )
  return (
    <form className="add" onSubmit={submit} onKeyDown={(e) => { if (e.key === 'Escape') close() }}>
      <input ref={input} value={path} onChange={(e) => { setPath(e.target.value); setError(undefined) }} placeholder="/Users/you/project" aria-label="Folder path" spellCheck={false} autoComplete="off" />
      <p className="hint">Paste a folder's path (⌥⌘C in Finder copies it)</p>
      {error && <p className="hint bad" role="alert">{error}</p>}
      <div className="add-actions">
        <button className="btn accent" type="submit" disabled={!path.trim()}>Add</button>
        <button className="btn" type="button" onClick={close}>Cancel</button>
      </div>
    </form>
  )
}
