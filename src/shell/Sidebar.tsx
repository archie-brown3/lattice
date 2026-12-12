import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { EnvironmentStatus, ProjectSummary, RoutineSummary, RunStatus, RunSummary } from '../api-types.ts'
import { money } from '../graph.ts'
import { ago, forEnv, stem, type Route } from './client.ts'

const WORD: Record<RunStatus, string> = {
  running: 'Running', 'waiting-on-you': 'Needs you', done: 'Done', limit: 'Hit its limit', failed: 'Failed', waiting: 'Waiting', paused: 'Paused', stopped: 'Stopped',
}
// The canvas's state dots: one status mark everywhere.
const DOT: Record<RunStatus, string> = {
  running: 'running', 'waiting-on-you': 'waiting', done: 'done', limit: 'limit', failed: 'failed', waiting: 'waiting', paused: 'paused', stopped: 'idle',
}
const SHOWN = 20

type Props = {
  environments: EnvironmentStatus[]; env: string
  onEnv: (id: string) => void
  onAddEnv: (input: { name: string; url: string; token?: string; ssh?: string }) => Promise<void>
  onRemoveEnv: (id: string) => Promise<void>
  canPickFolder: boolean
  projects: ProjectSummary[]; project?: string; routines?: RoutineSummary[]; runs?: RunSummary[]; route: Route
  onProject: (id: string) => void; onRoutine: (file: string) => void; onRun: (id: string) => void
  onAdd: (path: string) => Promise<void>; onRemove: (id: string) => Promise<void>
  onNewRoutine?: (name: string) => Promise<void>; onDeleteRoutine?: (file: string) => Promise<void>
}

export function Sidebar(p: Props) {
  const [all, setAll] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState<string>()
  const [removeError, setRemoveError] = useState<string>()
  const removeProject = async (id: string) => {
    setRemoveError(undefined)
    try { await p.onRemove(id) } catch (e) { setRemoveError((e as Error).message) }
  }
  const runs = [...(p.runs ?? [])].sort((a, b) => b.started.localeCompare(a.started))
  const shown = all ? runs : runs.slice(0, SHOWN)
  const inRuns = p.route.view === 'runs'
  return (
    <aside className="side">
      <div className="side-top"><span className="brand"><span className="mark" aria-hidden="true" />Lattice</span></div>
      <EnvSwitcher environments={p.environments} current={p.env} onSelect={p.onEnv} onAdd={p.onAddEnv} onRemove={p.onRemoveEnv} />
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
                  <button className="row-act" onClick={() => void removeProject(pr.id)} title="Remove from Lattice. The folder stays." aria-label={`Remove ${pr.name}`}>Remove</button>
                </li>
              ))}
            </ul>
          </nav>
          {removeError && <p className="hint bad" role="alert">{removeError}</p>}
          <AddFolder env={p.env} canPickFolder={p.canPickFolder} onAdd={p.onAdd} />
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
                        {r.status === 'waiting-on-you' || r.questions > 0 ? <span className="needs">Needs you{r.questions > 1 ? ` (${r.questions})` : ''}</span> : WORD[r.status]} · {ago(r.started)} · {r.partialSpend ? r.usd ? `${money(r.usd)} reported` : 'Spend unavailable' : money(r.usd)}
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

function EnvSwitcher({ environments, current, onSelect, onAdd, onRemove }: {
  environments: EnvironmentStatus[]; current: string
  onSelect: (id: string) => void
  onAdd: (input: { name: string; url: string; token?: string; ssh?: string }) => Promise<void>
  onRemove: (id: string) => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [token, setToken] = useState('')
  const [ssh, setSsh] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [confirmRemove, setConfirmRemove] = useState<string>()
  const [removeError, setRemoveError] = useState<string>()
  const nameRef = useRef<HTMLInputElement>(null)
  useEffect(() => { if (adding) nameRef.current?.focus() }, [adding])

  const active = environments.find((e) => e.id === current) ?? environments[0] ?? { id: 'local', name: 'This machine', local: true, online: true }
  const resetForm = () => { setAdding(false); setName(''); setUrl(''); setToken(''); setSsh(''); setError(undefined); setBusy(false); setConfirmRemove(undefined); setRemoveError(undefined) }

  // Removing an environment also removes its stored token, so it takes a second click and reports what went wrong.
  const remove = async (id: string) => {
    setConfirmRemove(undefined); setRemoveError(undefined)
    try { await onRemove(id) } catch (err) { setRemoveError((err as Error).message) }
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!name.trim() || !url.trim() || busy) return
    setBusy(true); setError(undefined)
    try {
      await onAdd({ name: name.trim(), url: url.trim(), ...(token.trim() ? { token: token.trim() } : {}), ...(ssh.trim() ? { ssh: ssh.trim() } : {}) })
      resetForm()
      setOpen(false)
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <div className="env-wrap" onKeyDown={(e) => { if (e.key === 'Escape') { resetForm(); setOpen(false) } }}>
      <button
        type="button"
        className="env-btn"
        aria-expanded={open}
        aria-label={`Environment: ${active.name}`}
        onClick={() => { setOpen((o) => !o); if (open) resetForm() }}
      >
        <span className="dot" data-state={active.online ? 'done' : 'failed'} aria-hidden="true" />
        <span className="env-name">{active.name}</span>
        {!active.local && <span className="tag">{active.online ? 'remote' : 'offline'}</span>}
        <svg className="env-chev" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 4.5L6 7.5L9 4.5" />
        </svg>
      </button>

      {open && (
        <div className="env-menu" role="region" aria-label="Environments">
          <ul>
            {environments.map((e) => (
              <li key={e.id} className="row" onMouseLeave={() => { if (confirmRemove === e.id) setConfirmRemove(undefined) }}>
                <button
                  type="button"
                  className="row-main"
                  aria-current={e.id === active.id ? 'true' : undefined}
                  onClick={() => { onSelect(e.id); setOpen(false); resetForm() }}
                  title={e.error ?? e.url ?? e.hostname}
                >
                  <span className="dot" data-state={e.online ? 'done' : 'failed'} aria-hidden="true" />
                  <span className="row-name">{e.name}</span>
                  {!e.online && <span className="tag bad">offline</span>}
                  {e.online && !e.local && <span className="tag">{e.hostname ?? 'remote'}</span>}
                </button>
                {!e.local && (
                  <button
                    type="button"
                    className={confirmRemove === e.id ? 'row-act danger' : 'row-act'}
                    onClick={() => { if (confirmRemove === e.id) void remove(e.id); else setConfirmRemove(e.id) }}
                    onBlur={() => { if (confirmRemove === e.id) setConfirmRemove(undefined) }}
                    title={confirmRemove === e.id ? `Click again to remove ${e.name} and its token` : `Remove ${e.name}`}
                    aria-label={confirmRemove === e.id ? `Confirm remove ${e.name}` : `Remove ${e.name}`}
                  >
                    {confirmRemove === e.id ? 'Remove?' : 'Remove'}
                  </button>
                )}
              </li>
            ))}
          </ul>
          {removeError && <p className="hint bad" role="alert">{removeError}</p>}

          {!adding ? (
            <button type="button" className="link" onClick={() => setAdding(true)}>+ Add environment</button>
          ) : (
            <form className="add env-form" onSubmit={submit}>
              <input ref={nameRef} value={name} onChange={(e) => { setName(e.target.value); setError(undefined) }} placeholder="VPS (lon1)" aria-label="Environment name" autoComplete="off" />
              <input value={url} onChange={(e) => { setUrl(e.target.value); setError(undefined) }} placeholder="https://host.tail.ts.net" aria-label="Environment URL" spellCheck={false} autoComplete="off" />
              <input type="password" value={token} onChange={(e) => { setToken(e.target.value); setError(undefined) }} placeholder="Access token" aria-label="Access token" autoComplete="off" />
              <input value={ssh} onChange={(e) => setSsh(e.target.value)} placeholder="SSH target (optional, for resume)" aria-label="SSH target" spellCheck={false} autoComplete="off" />
              {error && <p className="hint bad" role="alert">{error}</p>}
              <div className="add-actions">
                <button className="btn accent" type="submit" disabled={busy || !name.trim() || !url.trim()}>{busy ? 'Connecting…' : 'Connect'}</button>
                <button className="btn" type="button" onClick={resetForm}>Cancel</button>
              </div>
            </form>
          )}
        </div>
      )}
    </div>
  )
}

function AddFolder({ env, canPickFolder, onAdd }: { env: string; canPickFolder: boolean; onAdd: (path: string) => Promise<void> }) {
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
    if (!canPickFolder) { setOpen(true); return }
    setPicking(true)
    setError(undefined)
    try {
      const res = await forEnv(env).pickFolder()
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
      {canPickFolder && <button className="link subtle" onClick={() => setOpen(true)} aria-label="Paste a folder path">Paste path</button>}
    </div>
  )
  return (
    <form className="add" onSubmit={submit} onKeyDown={(e) => { if (e.key === 'Escape') close() }}>
      <input ref={input} value={path} onChange={(e) => { setPath(e.target.value); setError(undefined) }} placeholder={canPickFolder ? '/Users/you/project' : '/home/archie/dev/projects/duet'} aria-label="Folder path" spellCheck={false} autoComplete="off" />
      {canPickFolder && <p className="hint">Paste a folder's path (⌥⌘C in Finder copies it)</p>}
      {error && <p className="hint bad" role="alert">{error}</p>}
      <div className="add-actions">
        <button className="btn accent" type="submit" disabled={!path.trim()}>Add</button>
        <button className="btn" type="button" onClick={close}>Cancel</button>
      </div>
    </form>
  )
}
