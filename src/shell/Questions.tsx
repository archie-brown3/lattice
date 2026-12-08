import { useEffect, useRef, useState } from 'react'
import type { QuestionItem } from '../api-types.ts'
import { forEnv } from './client.ts'

const POLL_MS = 2_000
const target = (to: Extract<QuestionItem, { kind: 'escalation' }>['to']) => 'person' in to ? to.person : 'step' in to ? `step ${to.step}` : `routine ${to.routine}`

/**
 * The strip under a run's toolbar: the first open question, with a count when there are more.
 * `moved` changes whenever the run's log moves on; after a reply the strip says "Sent" until then.
 */
export function Questions({ env, project, run, live, moved, onChange, onOpen }: {
  env?: string; project: string; run: string; live: boolean; moved: string; onChange: () => void; onOpen?: (at?: string, kind?: QuestionItem['kind']) => void
}) {
  const [items, setItems] = useState<QuestionItem[]>([])
  const [sent, setSent] = useState<{ id: string; at: string }>()
  const [note, setNote] = useState('')
  const [error, setError] = useState<string>()
  const last = useRef('')
  const changed = useRef(onChange)
  useEffect(() => { changed.current = onChange })
  useEffect(() => {
    if (!live) return
    let alive = true
    const load = () => forEnv(env).questions(project, run).then((q) => {
      if (!alive) return
      const key = JSON.stringify(q)
      if (key !== last.current) { last.current = key; setItems(q); changed.current() }
    }, () => { /* keep the last answer through a failed poll */ })
    void load()
    const id = setInterval(load, POLL_MS)
    return () => { alive = false; clearInterval(id) }
  }, [env, project, run, live])

  const shown = sent && sent.at === moved ? undefined : items[0]
  const waiting = sent && sent.at === moved
  const openRef = useRef(onOpen)
  useEffect(() => { openRef.current = onOpen })
  const openAt = live ? shown?.at : undefined
  const openKind = live ? shown?.kind : undefined
  useEffect(() => {
    openRef.current?.(openAt, openKind)
    return () => openRef.current?.()
  }, [openAt, openKind])
  if (!shown && !waiting) return null
  const q = shown
  const reply = async (r: Parameters<ReturnType<typeof forEnv>['answer']>[2]) => {
    setError(undefined)
    try { await forEnv(env).answer(project, run, r); setSent({ id: r.id, at: moved }); setNote(''); setItems((l) => l.filter((x) => x.id !== r.id)) } catch (e) { setError((e as Error).message) }
  }

  return (
    <section className="strip" aria-live="polite" aria-label="Needs you">
      {waiting ? <p className="strip-text">Sent. Waiting for the run to carry on…</p> : q && (
        <>
          <div className="strip-text">
            <span className="needs">Needs you{items.length > 1 ? ` · 1 of ${items.length}` : ''}</span>
            <span className="strip-q">{q.kind === 'approve' ? q.text : q.reason}</span>
            <code className="strip-at">{q.at}{q.kind === 'escalation' ? ` → ${target(q.to)}` : ''}</code>
          </div>
          {q.kind === 'approve' ? (
            <div className="strip-actions">
              <button className="btn accent" onClick={() => reply({ id: q.id, kind: 'approve', approved: true })}>Approve</button>
              <button className="btn" onClick={() => reply({ id: q.id, kind: 'approve', approved: false })}>Reject</button>
            </div>
          ) : (
            <div className="strip-actions">
              <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add a note (optional)" aria-label="Note for the run" maxLength={200} autoComplete="off" />
              <button className="btn accent" onClick={() => reply({ id: q.id, kind: 'escalation', decision: 'continue', ...(note.trim() ? { note: note.trim() } : {}), by: 'you' })}>Continue</button>
              <button className="btn danger" onClick={() => reply({ id: q.id, kind: 'escalation', decision: 'stop', ...(note.trim() ? { note: note.trim() } : {}), by: 'you' })}>Stop run</button>
              <button className="btn" title="Leave it unanswered: the run pauses" onClick={() => reply({ id: q.id, kind: 'escalation', decision: 'later', by: 'you' })}>Pause run</button>
            </div>
          )}
        </>
      )}
      {error && <p className="note" data-bad role="alert">{error}</p>}
    </section>
  )
}
