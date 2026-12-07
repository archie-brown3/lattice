import { useEffect, useState } from 'react'
import type { AttemptDetail } from '../api-types.ts'
import type { Block } from '../core/model.ts'
import type { Issue } from '../core/validate.ts'
import type { Live } from '../demo.ts'
import { api } from './client.ts'
import type { Editor } from './editor.ts'
import { inspect, manifestView, money } from './inspect.ts'

const WORD = { idle: 'Not started', running: 'Running', waiting: 'Waiting on you', claimed: 'Claimed', verified: 'Verified', done: 'Done', limit: 'Hit its limit', failed: 'Failed', paused: 'Paused', cancelled: 'Cancelled' } as const

/** The Node Inspector: three levels of one block, over the canvas's right edge. Summary always; Details open in Design; Engineering closed. */
export function Inspector({ block, live, issues, project, run, editor, onClose }: {
  block: Block; live?: Live; issues?: Issue[]; project: string; run?: string; editor?: Editor; onClose: () => void
}) {
  const { summary, details, engineering } = inspect(block, live, issues)
  const problems = engineering.issues
  const canEdit = Boolean(editor?.editable && !run)
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    addEventListener('keydown', esc)
    return () => removeEventListener('keydown', esc)
  }, [onClose])

  return (
    <aside className="inspector" aria-label={`Inspector: ${summary.title}`}>
      <header className="insp-head">
        <div className="insp-kind"><span>{summary.kind}</span><code>{block.id}</code></div>
        <button className="icon-btn" onClick={onClose} aria-label="Close inspector"><svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M2 2l8 8M10 2l-8 8" /></svg></button>
      </header>
      <div className="insp-body">
        <section className="insp-summary" data-state={summary.state ?? 'idle'}>
          <h2>{summary.title}</h2>
          <p className="insp-state"><span className="dot" aria-hidden="true" />{WORD[summary.state ?? 'idle']}</p>
          {summary.reason && <p className="insp-line">{summary.reason}</p>}
          {summary.line && <p className="insp-line">{summary.line}</p>}
        </section>

        <details className="insp-level" open={!run}>
          <summary>Details{problems.length > 0 && <span className="tag bad">{problems.length} issue{problems.length > 1 ? 's' : ''}</span>}</summary>
          {canEdit && editor
            ? <EditFields key={block.id} block={block} editor={editor} onRemoved={onClose} />
            : <dl>{details.map(([k, v]) => <div key={k}><dt>{k}</dt><dd data-mono={k === 'Command' || k === 'Reads' || k === 'Writes' || undefined}>{v}</dd></div>)}</dl>}
          {problems.map((i, n) => <p key={n} className="insp-issue" data-level={i.level}><b>{i.level}</b> {i.message}</p>)}
        </details>

        <details className="insp-level">
          <summary>Engineering{engineering.attempts.length > 0 && <span className="tag mono">{engineering.attempts.length} attempt{engineering.attempts.length > 1 ? 's' : ''}</span>}</summary>
          {engineering.attempts.length === 0
            ? <p className="empty">{run ? 'No attempts yet.' : 'Attempts appear once the routine has run.'}</p>
            : <Attempts key={block.id} step={block.id} attempts={engineering.attempts} project={project} run={run} />}
        </details>
      </div>
    </aside>
  )
}

function TextField({ label, value, mono, multi, onSave }: {
  label: string; value: string; mono?: boolean; multi?: boolean; onSave: (v: string) => void
}) {
  const [edit, setEdit] = useState<{ base: string; draft: string }>({ base: value, draft: value })
  const draft = edit.base === value ? edit.draft : value
  const setDraft = (next: string) => setEdit({ base: value, draft: next })
  const commit = () => { if (draft !== value) onSave(draft) }
  return (
    <label className="insp-field">
      <span>{label}</span>
      {multi
        ? <textarea value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.currentTarget.blur() } }} />
        : <input data-mono={mono || undefined} value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setDraft(value); e.currentTarget.blur() } }} />}
    </label>
  )
}

function NumberField({ label, value, step, min, onSave }: {
  label: string; value: number | undefined; step?: number; min?: number; onSave: (v: number | undefined) => void
}) {
  const str = value === undefined ? '' : String(value)
  const [edit, setEdit] = useState<{ base: string; draft: string }>({ base: str, draft: str })
  const draft = edit.base === str ? edit.draft : str
  const setDraft = (next: string) => setEdit({ base: str, draft: next })
  const commit = () => {
    if (draft === str) return
    const trimmed = draft.trim()
    if (!trimmed) { onSave(undefined); return }
    const n = Number(trimmed)
    if (!Number.isNaN(n)) onSave(n)
  }
  return (
    <label className="insp-field">
      <span>{label}</span>
      <input type="number" step={step} min={min} value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setDraft(str); e.currentTarget.blur() } }} />
    </label>
  )
}

function EditFields({ block, editor, onRemoved }: { block: Block; editor: Editor; onRemoved: () => void }) {
  const set = (path: string, value: unknown) => { void editor.setField(block.id, path, value) }
  return (
    <div className="insp-form">
      <TextField label="Name" value={block.title ?? ''} onSave={(v) => set('title', v.trim() || undefined)} />

      {block.kind === 'step' && block.run.kind === 'agent' && (
        <>
          <div className="insp-row">
            <label className="insp-field">
              <span>Role</span>
              <select value={block.run.role} onChange={(e) => set('run.role', e.target.value)}>
                {[...new Set([block.run.role, ...editor.roles])].map((r) => <option key={r} value={r}>{r}</option>)}
              </select>
            </label>
            <TextField label="Model" value={block.run.model ?? ''} mono onSave={(v) => set('run.model', v.trim() || undefined)} />
          </div>
          <div className="insp-row">
            <NumberField label="Spending cap ($)" value={block.run.budget?.usd} step={0.05} min={0.01} onSave={(v) => set('run.budget.usd', v)} />
            <NumberField label="Max turns" value={block.run.budget?.turns} step={1} min={1} onSave={(v) => set('run.budget.turns', v)} />
          </div>
          <TextField label="Instructions" value={block.run.prompt ?? ''} multi onSave={(v) => set('run.prompt', v)} />
        </>
      )}

      {block.kind === 'step' && block.run.kind === 'command' && (
        <TextField label="Command" value={block.run.command} mono onSave={(v) => set('run.command', v)} />
      )}

      {block.kind === 'step' && block.run.kind === 'human' && (
        <>
          <TextField label="Who" value={block.run.who} onSave={(v) => set('run.who', v)} />
          <TextField label="Question" value={block.run.ask} multi onSave={(v) => set('run.ask', v)} />
        </>
      )}

      {block.kind === 'loop' && (
        <div className="insp-row">
          <NumberField label="Max rounds" value={block.limits.iterations} step={1} min={1} onSave={(v) => { if (v !== undefined) set('limits.iterations', Math.round(v)) }} />
          <NumberField label="Spending cap ($)" value={block.limits.usd} step={0.1} min={0.05} onSave={(v) => set('limits.usd', v)} />
        </div>
      )}

      {block.kind === 'gate' && (
        <label className="insp-field">
          <span>On fail</span>
          <select value={typeof block.onFail === 'string' ? block.onFail : 'retry'} onChange={(e) => set('onFail', e.target.value)}>
            <option value="retry">Go round again</option>
            <option value="stop">Stop the run</option>
          </select>
        </label>
      )}

      {editor.error && <p className="insp-issue" data-level="error" role="alert">{editor.error}</p>}

      <div className="insp-actions">
        <button className="btn danger" disabled={editor.saving} onClick={async () => { if (await editor.removeBlock(block.id)) onRemoved() }}>
          Remove block
        </button>
      </div>
    </div>
  )
}

function Attempts({ step, attempts, project, run }: { step: string; attempts: ReturnType<typeof inspect>['engineering']['attempts']; project: string; run?: string }) {
  const [open, setOpen] = useState<string>()
  return (
    <>
      <ul className="attempts">
        {attempts.map((a) => {
          const key = `${a.dir ?? step}/${a.n}`
          return (
          <li key={key}>
            <button className="attempt" aria-expanded={open === key} disabled={!run} onClick={() => setOpen(open === key ? undefined : key)}>
              <span className="mono">{a.dir === 'judges' ? `judge #${a.n}` : `#${a.n}`}</span>
              <span className="grow">{a.ended ?? ''}</span>
              <span className="mono" title={a.usd === undefined ? undefined : `$${a.usd.toFixed(4)}`}>{a.usd === undefined ? '' : money(a.usd)}</span>
            </button>
            {open === key && run && <AttemptView project={project} run={run} step={a.dir ?? step} n={a.n} session={a.session} />}
          </li>
          )
        })}
      </ul>
    </>
  )
}

function AttemptView({ project, run, step, n, session }: { project: string; run: string; step: string; n: number; session?: string }) {
  const [got, setGot] = useState<{ detail?: AttemptDetail; error?: string }>()
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    let alive = true
    api.attempt(project, run, step, n).then((detail) => alive && setGot({ detail }), (e: Error) => alive && setGot({ error: e.message }))
    return () => { alive = false }
  }, [project, run, step, n])
  if (!got) return <p className="empty">Loading…</p>
  if (got.error || !got.detail) return <p className="insp-issue" data-level="error">{got.error}</p>
  const { manifest, result, transcriptPath } = got.detail
  const loaded = manifestView(manifest)
  const sid = session ?? (manifest as { session?: string } | undefined)?.session
  const command = sid ? `claude --resume ${sid}` : undefined
  return (
    <div className="attempt-detail">
      {loaded ? (
        <>
          <dl>
            {loaded.model && <div><dt>Model</dt><dd data-mono>{loaded.model}</dd></div>}
            {loaded.rolePlugin && <div><dt>Role plugin</dt><dd data-mono>{loaded.rolePlugin}</dd></div>}
          </dl>
          <details className="setup">
            <summary>{loaded.heading}</summary>
            <p>{loaded.note}</p>
            <dl>
              <div><dt>Plugins</dt><dd data-mono>{loaded.plugins.join(', ') || 'none'}</dd></div>
              <div><dt>MCP servers</dt><dd data-mono>{loaded.servers.join(', ') || 'none'}</dd></div>
              <div><dt>Tools</dt><dd data-mono data-scroll>{loaded.tools.join(', ') || 'none reported'}</dd></div>
            </dl>
          </details>
        </>
      ) :<p className="empty">No manifest recorded for this attempt.</p>}
      {result !== undefined && <><h3>Result</h3><pre>{JSON.stringify(result, null, 2)}</pre></>}
      <h3>Transcript</h3>
      <p className="path">{transcriptPath}</p>
      {command && (
        <button className="btn" onClick={() => { void navigator.clipboard.writeText(command).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) }) }}>
          {copied ? 'Copied' : 'Copy resume command'}
        </button>
      )}
    </div>
  )
}
