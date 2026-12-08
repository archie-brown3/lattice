import { useEffect, useRef, useState, type FormEvent } from 'react'
import { money } from '../graph.ts'
import { forEnv } from './client.ts'

export type Done = { ok: boolean; summary: string; usd: number }

/**
 * One shot, no history: describe a routine or a change, and an agent carries it out with `graph`. Sonnet, 40 turns, $0.50 a prompt.
 * The caller keeps the last result: opening the routine it named remounts this bar.
 */
export function PromptBar({ env, project, file, done, setDone, onDone }: {
  env?: string; project: string; file?: string; done?: Done; setDone: (done?: Done) => void; onDone: (file?: string) => void
}) {
  const [text, setText] = useState('')
  const [since, setSince] = useState<number>()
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
    let result: Done & { file?: string }
    try { result = await forEnv(env).prompt(project, t, file) } catch (err) { result = { ok: false, summary: (err as Error).message, usd: 0 } }
    setDone(result) // kept even if the person has moved on: they paid for it
    if (!mounted.current) return
    setSince(undefined)
    if (result.ok) { setText(''); onDone(result.file) }
  }

  return (
    <form className="prompt" onSubmit={submit}>
      {done && <p className="prompt-done" data-bad={!done.ok || undefined} role="status"><span>{done.summary.split('\n')[0]}</span>{done.usd > 0 && <code>{money(done.usd)}</code>}</p>}
      <div className="prompt-row">
        <input value={busy ? '' : text} onChange={(e) => setText(e.target.value)} disabled={busy} aria-label="Describe a routine, or a change to this one"
          placeholder={busy ? `Editing with graph… ${secs}s` : 'Describe a routine, or a change to this one'} autoComplete="off" spellCheck />
        <button className="btn accent" type="submit" disabled={busy || !text.trim()}>{busy ? 'Working…' : 'Send'}</button>
      </div>
      <p className="hint">Sonnet edits your routines with graph. At most $0.50 a prompt. One request at a time, no history.</p>
    </form>
  )
}
