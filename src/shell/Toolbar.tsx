import { useState } from 'react'
import type { RoutineDetail } from '../api-types.ts'
import type { RunState } from '../core/model.ts'
import { money } from '../graph.ts'

const CONFIRM_ABOVE_USD = 5 // gw's rule: confirm when the ceiling is unbounded or above this

type Harness = 'claude' | 'agy'

/** The toolbar over a routine: what it is, whether it is sound, what a run may cost, and Start. */
export function DesignBar({ name, detail, onStart }: { name: string; detail?: RoutineDetail; onStart: (harness: Harness) => Promise<void> }) {
  const [harness, setHarness] = useState<Harness>('claude')
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()

  const errors = detail?.issues.filter((i) => i.level === 'error').length ?? 0
  const warnings = (detail?.issues.length ?? 0) - errors
  // A routine is only called valid once the server has opened and checked it; until then nothing is claimed.
  const valid = !detail ? undefined : detail.loadError ? 'Could not load' : errors ? `${errors} error${errors > 1 ? 's' : ''}` : warnings ? `${warnings} warning${warnings > 1 ? 's' : ''}` : 'Valid routine'
  const cost = detail?.ceiling
  const needsConfirm = !cost || cost.usd === null || cost.usd > CONFIRM_ABOVE_USD
  const canStart = !!detail?.routine && errors === 0 && !busy

  const start = async () => {
    setConfirming(false); setBusy(true); setError(undefined)
    try { await onStart(harness) } catch (e) { setError((e as Error).message); setBusy(false) }
  }

  return (
    <header className="bar">
      <span className="crumb">Routines <span>/</span> <b>{name}</b></span>
      {valid && <span className="valid" data-bad={errors > 0 || !!detail?.loadError || undefined} title={detail?.issues.map((i) => `${i.level}: ${i.message}`).join('\n')}>{valid}</span>}
      <span className="grow" />
      {error && <span className="note" data-bad role="alert">{error}</span>}
      {detail?.routine && <span className="ceiling">{cost ? (cost.usd === null ? 'No ceiling' : `Ceiling ${money(cost.usd)}`) : ''}</span>}
      {confirming ? (
        <>
          <span className="note">{cost?.usd == null ? 'This run has no spending ceiling. Start?' : `This run could spend up to ${money(cost.usd)}. Start?`}</span>
          <button className="btn accent" onClick={start}>Start</button>
          <button className="btn" onClick={() => setConfirming(false)}>Cancel</button>
        </>
      ) : (
        <>
          <select className="btn" aria-label="Harness" value={harness} onChange={(e) => setHarness(e.target.value as Harness)}>
            <option value="claude">Claude</option>
            <option value="agy">agy</option>
          </select>
          <button className="btn accent" disabled={!canStart} onClick={() => (needsConfirm ? setConfirming(true) : void start())}>{busy ? 'Starting…' : 'Start run'}</button>
        </>
      )}
    </header>
  )
}

/** The toolbar over a run: where it is, and Stop while it is live. */
export function RunBar({ routine, runId, status, live, usd, onStop }: {
  routine: string; runId: string; status: { text: string; state: RunState }; live: boolean; usd: number; onStop: () => Promise<string | undefined>
}) {
  const [confirming, setConfirming] = useState(false)
  const [note, setNote] = useState<string>()
  const stop = async () => { setConfirming(false); setNote(await onStop()) }
  return (
    <header className="bar">
      <span className="crumb">Runs <span>/</span> <b>{routine}</b> <span>/</span> <code>{runId}</code></span>
      <span className="status" data-state={status.state}><span className="dot" aria-hidden="true" />{status.text}</span>
      <span className="grow" />
      <span className="ceiling" title="Spent so far, judges included once the run ends">Spent {money(usd)}</span>
      {note && <span className="note" role="status">{note}</span>}
      {live && (confirming ? (
        <>
          <span className="note">Stop this run? Agents stop mid-step.</span>
          <button className="btn danger" onClick={stop}>Stop run</button>
          <button className="btn" onClick={() => setConfirming(false)}>Keep running</button>
        </>
      ) : <button className="btn" onClick={() => setConfirming(true)}>Stop</button>)}
    </header>
  )
}
