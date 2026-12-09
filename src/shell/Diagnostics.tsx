// "How is this block doing?": what the Inspector shows for a block while a run is selected. Files stay in Logs.
import { useEffect, useRef, useState } from 'react'
import type { BlockRun } from '../api-types.ts'
import { CODE_LABELS, formatFailureForCopy, type FailureInfo } from '../core/failures.ts'
import type { RunState } from '../core/model.ts'
import { money } from '../graph.ts'
import { forEnv } from './client.ts'
import { attemptStats, historyOf, nowText, resultWords, wholeLines, shownRows, STATE_WORD, type AttemptRow } from './diagnostics.ts'
import { copyText, durationText, renderLogLines } from './logs-view.ts'

const NOW_MS = 2_000
/** An output longer than this reads as prose, under its name. */
const LONG = 40

export type RunSource = {
  env?: string; project: string; run: string
  /** Whether the run is still going. */
  running: boolean
  onOpenLog: (stream: string) => void
}

const streamOf = (step: string, n: number) => `agent--${step}--${n}`
const stats = (r: AttemptRow) => [r.ms === undefined ? '' : durationText(r.ms), r.usd === undefined ? '' : money(r.usd)].filter(Boolean).join(' · ')

/** The result words of finished attempts, fetched once each. */
function useResults({ env, project, run }: RunSource, step: string, ns: number[]) {
  const [got, setGot] = useState<Record<number, ReturnType<typeof resultWords>>>({})
  const key = ns.join(',')
  // A finished attempt's result does not change, so each is asked for once; the Inspector remounts per block and run.
  const asked = useRef(new Set<number>())
  useEffect(() => {
    for (const n of key ? key.split(',').map(Number) : []) {
      if (asked.current.has(n)) continue
      asked.current.add(n)
      // A result that cannot be read leaves the row without its summary, and is asked for again next time.
      forEnv(env).attempt(project, run, step, n).then((d) => setGot((g) => ({ ...g, [n]: resultWords(d.result) })), () => asked.current.delete(n))
    }
  }, [env, project, run, step, key])
  return got
}

/** The newest thing the running attempt did, from the end of its transcript. */
function NowLine({ source: { env, project, run }, stream }: { source: RunSource; stream: string }) {
  const [line, setLine] = useState<string>()
  useEffect(() => {
    let alive = true
    let busy = false
    let offset: number | undefined
    let carry = ''
    const load = async () => {
      if (busy) return
      busy = true
      try {
        const got = await forEnv(env).logChunk(project, run, stream, offset)
        offset = got.nextOffset
        const { text, rest } = wholeLines(carry, got.text)
        carry = rest
        const last = renderLogLines(text, { kind: 'agent', formatted: true, errorsOnly: false }).at(-1)
        if (alive && last) setLine(nowText(last))
      } catch { /* no transcript yet: try again */ }
      busy = false
    }
    void load()
    const timer = setInterval(load, NOW_MS)
    return () => { alive = false; clearInterval(timer) }
  }, [env, project, run, stream])
  return line ? <p className="diag-now">Now: {line}</p> : null
}

function FailureCard({ failure, row, usual, hint, source }: { failure: FailureInfo; row?: AttemptRow; usual?: number; hint?: boolean; source: RunSource }) {
  const [copied, setCopied] = useState(false)
  const short = row?.ms !== undefined && usual !== undefined && row.ms < usual / 2
  const meta = row ? [`#${row.n}`, row.iteration === undefined ? '' : `iteration ${row.iteration}`, row.ms === undefined ? '' : `${durationText(row.ms)}${short ? ` (others took ~${durationText(usual!)})` : ''}`].filter(Boolean).join(' · ') : ''
  const stream = failure.logStream
  return (
    <section className="diag-card" data-bad aria-label="Failure">
      <div className="diag-head"><span className="tag bad">{CODE_LABELS[failure.code]}</span><span className="diag-meta">{meta}</span></div>
      <p>{failure.summary}</p>
      {failure.lastMessage && <blockquote className="diag-quote"><small>Its last message</small>{failure.lastMessage}</blockquote>}
      {hint && failure.hint && <p className="diag-hint">{failure.hint}</p>}
      <div className="diag-actions">
        {stream && <button type="button" className="btn" onClick={() => source.onOpenLog(stream)}>{row ? `Open attempt ${row.n} in Logs` : 'Open in Logs'}</button>}
        <button type="button" className="btn" onClick={() => void copyText(formatFailureForCopy(failure, { runId: source.run })).then((ok) => { if (ok) setCopied(true) })}>{copied ? 'Copied' : 'Copy error'}</button>
      </div>
    </section>
  )
}

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const dot = (state: RunState) => <span className="dot" data-state={state} aria-hidden="true" />
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

/** The block's record in this routine's other runs. Read only once opened. */
function AcrossRuns({ source: { env, project, run }, block, routine, state }: { source: RunSource; block: string; routine: string; state: RunState }) {
  const [open, setOpen] = useState(false)
  const [got, setGot] = useState<{ runs?: BlockRun[]; error?: string }>({})
  useEffect(() => {
    if (!open) return
    let alive = true
    forEnv(env).blockRuns(project, block, routine).then((runs) => alive && setGot({ runs }), (e: Error) => alive && setGot({ error: e.message }))
    return () => { alive = false }
  }, [open, env, project, block, routine, state])
  const h = got.runs && historyOf(got.runs)
  const only = h?.runs.length === 1 && h.runs[0]!.run === run
  return (
    <details className="insp-level" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Across runs{h && h.ended > 0 && <span className="diag-meta">{only ? 'only this run so far' : `finished in ${h.finished} of ${plural(h.ended, 'run')}`}</span>}</summary>
      <div className="diag-history">
        {got.error && <p className="insp-issue" data-level="error">{got.error}</p>}
        {!h && !got.error && <p className="empty">Loading…</p>}
        {h && (
          <>
            {h.runs.length === 0 ? <p className="diag-hint">No real runs to count yet.</p> : (
              <>
                {h.runs.length > 1 && <div className="diag-strip" aria-hidden="true">{h.runs.map((r) => <span key={r.run} className="dot" data-state={r.state} title={`${when(r.started)}: ${STATE_WORD[r.state]}`} />)}</div>}
                <ul className="diag-rows">
                  {h.runs.slice(0, 6).map((r) => (
                    <li key={r.run} className="diag-row">
                      {dot(r.state)}
                      <span className="diag-name">{r.run === run ? 'This run' : when(r.started)}<span className="diag-meta">{r.attempts ? plural(r.attempts, 'attempt') : ''}{r.failed ? `, ${r.failed} failed` : ''}</span></span>
                      <span className="diag-nums">{STATE_WORD[r.state]}</span>
                      {r.failure && (r.state === 'failed' || r.state === 'limit') && <span className="diag-sum">{CODE_LABELS[r.failure.code]}</span>}
                    </li>
                  ))}
                </ul>
              </>
            )}
            {h.dry > 0 && <p className="diag-hint">{plural(h.dry, 'dry run')} left out.</p>}
            {h.unmarked > 0 && <p className="diag-hint">{plural(h.unmarked, 'older run')} left out: made before dry runs were marked, so they may not be real.</p>}
          </>
        )}
      </div>
    </details>
  )
}

/** Between the Inspector's heading and its settings: numbers, the failure or latest result, the attempts, the record. */
export function RunReport({ source, block, routine, state, rows, failure }: {
  source: RunSource; block: string; routine: string; state: RunState; rows: AttemptRow[]
  /** A failure the run reported for a block that has no attempts of its own. */
  failure?: FailureInfo
}) {
  const s = attemptStats(rows)
  const shown = shownRows(rows)
  const results = useResults(source, block, shown.filter((r) => r.state === 'done').map((r) => r.n))
  const failed = rows.findLast((r) => r.failure)
  const blockFailed = state === 'failed' || state === 'limit'
  const latest = rows.findLast((r) => r.state === 'done')
  const result = latest && results[latest.n]
  const current = rows.at(-1)?.state === 'running' ? rows.at(-1) : undefined
  const card = (hint: boolean) => failed?.failure && <FailureCard failure={failed.failure} row={failed} usual={s.usual} hint={hint} source={source} />
  return (
    <>
      <div className="diag">
        {current && <NowLine key={current.n} source={source} stream={streamOf(block, current.n)} />}
        {rows.length > 0 && (
          <dl className="diag-stats">
            <div><dt>Attempts</dt><dd>{s.attempts}</dd></div>
            <div><dt>Finished</dt><dd>{s.finished}</dd></div>
            <div><dt>Spent</dt><dd>{money(s.usd)}</dd></div>
            <div><dt>Time</dt><dd>{durationText(s.ms)}</dd></div>
          </dl>
        )}
        {blockFailed && failed ? card(true)
          : blockFailed && failure ? <FailureCard failure={failure} hint source={source} />
          : result && (result.summary || result.outputs.length > 0) && (
            <section className="diag-card" aria-label="Latest result">
              <div className="diag-head"><span className="diag-meta">Latest result · #{latest.n}</span></div>
              {result.summary && <p>{result.summary}</p>}
              {result.outputs.length > 0 && <dl className="diag-kv">{result.outputs.map(([k, v]) => <div key={k} data-long={v.length > LONG || undefined}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>}
            </section>
          )}
        {rows.length > 0 && (
          <>
            <h3>Attempts in this run</h3>
            {rows.length > shown.length && <div className="diag-strip" aria-hidden="true">{rows.map((r) => <span key={r.n} className="dot" data-state={r.state === 'stopped' ? 'cancelled' : r.state} title={`#${r.n}`} />)}</div>}
            <ul className="diag-rows">
              {shown.map((r) => (
                <li key={r.n}>
                  <button type="button" className="diag-row" title="Open in Logs" onClick={() => source.onOpenLog(streamOf(block, r.n))}>
                    <span className="dot" data-state={r.state === 'stopped' ? 'cancelled' : r.state} aria-hidden="true" />
                    <span className="diag-name">
                      {r.iteration === undefined ? 'Attempt' : `Iteration ${r.iteration}`}<span className="diag-meta">#{r.n}</span>
                      {r.state !== 'done' && <span className="diag-word" data-s={r.state}>{r.failure ? CODE_LABELS[r.failure.code] : r.state}</span>}
                    </span>
                    <span className="diag-nums">{stats(r)}</span>
                    {r.state === 'done' && results[r.n]?.summary && <span className="diag-sum">{results[r.n]!.summary}</span>}
                  </button>
                </li>
              ))}
            </ul>
            {rows.length > shown.length && <button type="button" className="btn" onClick={() => source.onOpenLog(streamOf(block, rows.at(-1)!.n))}>All {rows.length} in Logs</button>}
          </>
        )}
        {!blockFailed && failed && <><h3>Earlier failure</h3>{card(false)}</>}
      </div>
      <AcrossRuns source={source} block={block} routine={routine} state={state} />
    </>
  )
}
