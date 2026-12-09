import { useEffect, useRef, useState, type FormEvent } from 'react'
import { money } from '../graph.ts'
import { forEnv } from './client.ts'

export type Done = { ok: boolean; summary: string; usd: number }

/** What the prompt bar did to the open routine, and the way back. */
export type Review = { line: string; revert: () => void }

/**
 * One shot, no history: describe a routine or a change, and an agent carries it out with `graph`. Sonnet, 40 turns, $0.50 a prompt.
 * The caller keeps the last result: opening the routine it named remounts this bar.
 */
export function PromptBar({ env, project, file, done, setDone, since, setSince, onSend, review, onDone }: {
  env?: string; project: string; file?: string; done?: Done; setDone: (done?: Done) => void
  /** When the running prompt was sent. Kept by the caller, so it outlives a switch of routine. */
  since?: number; setSince: (since?: number) => void
  /** Runs before the prompt is sent; what it returns runs when the prompt finishes, however it went. */
  onSend?: () => Promise<(file?: string) => Promise<void>>
  review?: Review
  onDone: (file?: string) => void
}) {
  const [text, setText] = useState('')
  const [secs, setSecs] = useState(0)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => {
    if (since === undefined) return
    const id = setInterval(() => setSecs(Math.floor((Date.now() - since) / 1000)), 500)
    return () => clearInterval(id)
  }, [since])

  const busy = since !== undefined
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const t = text.trim()
    if (!t || busy) return
    setDone(undefined); setSecs(0); setSince(Date.now())
    const finished = await onSend?.()
    let result: Done & { file?: string }
    try { result = await forEnv(env).prompt(project, t, file) } catch (err) { result = { ok: false, summary: (err as Error).message, usd: 0 } }
    setDone(result) // kept even if the person has moved on: they paid for it
    // A prompt that failed part way may still have edited the file, so this runs either way.
    if (mounted.current) await finished?.(result.file)
    setSince(undefined)
    if (!mounted.current) return
    if (result.ok) { setText(''); onDone(result.file) }
  }

  return (
    <form className="prompt" onSubmit={submit}>
      {done && (
        <p className="prompt-done" data-bad={!done.ok || undefined} role="status">
          {/* The agent's own summary gives way to what the file shows, except to say why it failed. */}
          <span>{!done.ok || !review ? done.summary.split('\n')[0] : review.line}{!done.ok && review && <span className="prompt-changed">{review.line}</span>}</span>
          {done.usd > 0 && <code>{money(done.usd)}</code>}
          {review && <button type="button" className="btn" onClick={review.revert}>Revert</button>}
        </p>
      )}
      <div className="prompt-row">
        <input value={busy ? '' : text} onChange={(e) => setText(e.target.value)} disabled={busy} aria-label="Describe a routine, or a change to this one"
          placeholder={busy ? `Editing with graph… ${secs}s` : 'Describe a routine, or a change to this one'} autoComplete="off" spellCheck />
        <button className="btn accent" type="submit" disabled={busy || !text.trim()}>{busy ? 'Working…' : 'Send'}</button>
      </div>
      <p className="hint">Sonnet edits your routines with graph. At most $0.50 a prompt. One request at a time, no history.</p>
    </form>
  )
}
